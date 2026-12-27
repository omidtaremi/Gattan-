/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * مدیریت کالا و زیرکالا (Item & Sub-Item Management):
 * - Aggregated Parent / Sub-Item stock & weighted-average cost hierarchy
 * - Multi-Item Grouping into a New Parent Item (strictly matching primary unit, quick ERP COA coding,
 *   auto-calculated read-only purchase price with Recalculate, recipe/waste defaults from Sub-Item #1,
 *   no Saman code needed on Parent)
 * - Parent-to-Parent Merge (flattens sub-items under target parent, re-points formulas, deletes old parent)
 * - Exact Formula Backup & Rollback (`formulaBackupRefs`) when detaching a sub-item back to standalone
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RialInput } from '../ui/RialInput';
import SearchableSelect from '../SearchableSelect';
import {
  AlertTriangle,
  ArrowLeftRight,
  Calculator,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  Edit2,
  GitBranch,
  History,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Square,
  Undo2,
} from 'lucide-react';
import type {
  AppDatabase,
  Item,
  ItemConversionAuditRecord,
  ItemConversionMode,
  ItemFormulaBackupRef,
  ItemRecipeConsumptionUnit,
} from '../../types';
import type { InventoryBalanceRow } from '../../shared/erpOperations';
import type { AccAccount, AccountCategory, AccountLevel, AccountNature } from '../../shared/accounting';
import {
  aggregateParentItemBalances,
  computeItemConversionImpact,
  getFormulaEligibleItems,
  getSubItemsOf,
  isSubItem,
} from '../../shared/itemHierarchy';
import {
  fetchInventoryBalances,
  fetchItemConversionAudits,
  recordItemConversionAuditApi,
} from '../../services/erpOperationsService';
import { fetchAccounts, saveAccount } from '../../services/accountingService';
import { nextSimpleId } from '../../utils/simpleId';
import {
  formatWithCommas,
  matchPersianString,
  toEnglishDigits,
  toPersianDigits,
} from '../../utils/persianUtils';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activeBranchId: string;
  activePeriodId: string;
  currentUserName?: string;
}

const RECIPE_UNIT_OPTIONS: ItemRecipeConsumptionUnit[] = ['کیلو', 'گرم', 'لیتر', 'عدد'];

function normalizePrimaryUnit(u?: string): string {
  return String(u || 'کیلویی').trim();
}

function generateNextErpAccountCode(items: Item[], coaAccounts: AccAccount[] = [], fallbackPrefix = '1301'): string {
  const nums = [
    ...(items || []).map((i) => Number(toEnglishDigits(String(i.accountId || '')).replace(/\D/g, ''))),
    ...(coaAccounts || []).map((a) => Number(toEnglishDigits(String(a.code || '')).replace(/\D/g, ''))),
  ].filter((n) => Number.isFinite(n) && n > 0);
  if (nums.length === 0) return `${fallbackPrefix}001`;
  return String(Math.max(...nums) + 1);
}

function computeAveragePriceFromSubItems(
  subItems: Item[],
  balanceByItemId: Map<string, InventoryBalanceRow>
): { priceRial: number; basis: 'weighted_stock' | 'simple_avg' } {
  if (subItems.length === 0) return { priceRial: 0, basis: 'simple_avg' };
  let totalQty = 0;
  let totalVal = 0;
  for (const s of subItems) {
    const b = balanceByItemId.get(`item:${s.id}`);
    if (b && Number(b.endingQty || 0) > 0.0001 && Number(b.endingValueRial || 0) > 0) {
      totalQty += Number(b.endingQty || 0);
      totalVal += Number(b.endingValueRial || 0);
    }
  }
  if (totalQty > 0.0001 && totalVal > 0) {
    return { priceRial: Math.round(totalVal / totalQty), basis: 'weighted_stock' };
  }
  const positivePrices = subItems.map((s) => Math.max(0, Number(s.price || 0))).filter((p) => p > 0);
  if (positivePrices.length > 0) {
    const avg = positivePrices.reduce((acc, p) => acc + p, 0) / positivePrices.length;
    return { priceRial: Math.round(avg), basis: 'simple_avg' };
  }
  return { priceRial: 0, basis: 'simple_avg' };
}

export const ItemHierarchyAndConversionPanel: React.FC<Props> = ({
  db,
  onUpdateDb,
  activeBranchId,
  activePeriodId,
  currentUserName = 'کاربر سیستم',
}) => {
  const feedback = useErpFeedback();
  const [subView, setSubView] = useState<'hierarchy' | 'group_wizard' | 'conversion'>('hierarchy');
  const [loading, setLoading] = useState(false);
  const [balances, setBalances] = useState<InventoryBalanceRow[]>([]);
  const [serverAudits, setServerAudits] = useState<ItemConversionAuditRecord[]>([]);
  const [coaAccounts, setCoaAccounts] = useState<AccAccount[]>([]);
  const [expandedParents, setExpandedParents] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');

  // Quick ERP Account Creator (shared between Group Wizard & Wrapper Parent modal)
  const [showQuickCoaForm, setShowQuickCoaForm] = useState(false);
  const [quickCoaParentId, setQuickCoaParentId] = useState('');
  const [quickCoaCode, setQuickCoaCode] = useState('');
  const [quickCoaTitle, setQuickCoaTitle] = useState('');
  const [quickCoaSaving, setQuickCoaSaving] = useState(false);

  // ==================== TAB 2: MULTI-ITEM GROUPING WIZARD STATE ====================
  const [groupSearch, setGroupSearch] = useState('');
  const [selectedGroupItemIds, setSelectedGroupItemIds] = useState<string[]>([]);
  const [grpParentTitle, setGrpParentTitle] = useState('');
  const [grpParentCode, setGrpParentCode] = useState('');
  const [grpAccountId, setGrpAccountId] = useState('');
  const [grpReorderThreshold, setGrpReorderThreshold] = useState('0');
  const [grpTechnicalSpecs, setGrpTechnicalSpecs] = useState('');
  const [grpStandardWastePercent, setGrpStandardWastePercent] = useState('0');
  const [grpRecipeUnit, setGrpRecipeUnit] = useState<ItemRecipeConsumptionUnit>('کیلو');
  const [grpRecipeFactor, setGrpRecipeFactor] = useState('1');
  const [grpPriceOverrideNonce, setGrpPriceOverrideNonce] = useState(0);
  const [grpBusy, setGrpBusy] = useState(false);

  // ==================== SUB-ITEM CREATE / EDIT MODAL STATE ====================
  const [showSubItemModal, setShowSubItemModal] = useState(false);
  const [editingSubItem, setEditingSubItem] = useState<Item | null>(null);
  const [subParentId, setSubParentId] = useState('');
  const [wrapperParentTitle, setWrapperParentTitle] = useState('');
  const [wrapperParentCode, setWrapperParentCode] = useState('');
  const [wrapperParentAccountId, setWrapperParentAccountId] = useState('');
  const [wrapperReorderThreshold, setWrapperReorderThreshold] = useState('0');
  const [wrapperTechnicalSpecs, setWrapperTechnicalSpecs] = useState('');
  const [wrapperWastePercent, setWrapperWastePercent] = useState('0');
  const [wrapperRecipeUnit, setWrapperRecipeUnit] = useState<ItemRecipeConsumptionUnit>('کیلو');
  const [wrapperRecipeFactor, setWrapperRecipeFactor] = useState('1');
  const [subName, setSubName] = useState('');
  const [subCode, setSubCode] = useState('');
  const [subUnit, setSubUnit] = useState('کیلویی');
  const [subPurchaseUnit, setSubPurchaseUnit] = useState('گونی');
  const [subConvFactor, setSubConvFactor] = useState('25');
  const [subSupplierId, setSubSupplierId] = useState('');
  const [subBarcode, setSubBarcode] = useState('');
  const [subSamanCode, setSubSamanCode] = useState('');
  const [subAccountId, setSubAccountId] = useState('');
  const [subPrice, setSubPrice] = useState('0');

  // ==================== TAB 3: CONVERSION & PARENT-MERGE WIZARD STATE ====================
  const [convItemId, setConvItemId] = useState('');
  const [convMode, setConvMode] = useState<ItemConversionMode>('to_sub_item');
  const [convTargetParentId, setConvTargetParentId] = useState('');
  const [convStrategy, setConvStrategy] = useState<
    'keep_history_on_self' | 'repoint_formulas_to_parent' | 'detach_sub_items' | 'transfer_stock_to_target'
  >('repoint_formulas_to_parent');
  const [convNotes, setConvNotes] = useState('');
  const [convBusy, setConvBusy] = useState(false);

  const periodItems = useMemo(
    () => (db.items || []).filter((i) => !i.periodId || i.periodId === activePeriodId),
    [db.items, activePeriodId]
  );

  const periodSuppliers = useMemo(
    () => (db.suppliers || []).filter((s) => !s.periodId || s.periodId === activePeriodId),
    [db.suppliers, activePeriodId]
  );

  const supplierMap = useMemo(
    () => new Map(periodSuppliers.map((s) => [s.id, s.name])),
    [periodSuppliers]
  );

  const parentEligibleItems = useMemo(
    () => getFormulaEligibleItems(periodItems),
    [periodItems]
  );

  const subItemCount = useMemo(
    () => periodItems.filter((i) => isSubItem(i)).length,
    [periodItems]
  );

  const sortedCoaAccounts = useMemo(
    () =>
      [...coaAccounts]
        .filter((a) => a.isActive !== false)
        .sort((a, b) => String(a.code || '').localeCompare(String(b.code || ''))),
    [coaAccounts]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [balRes, auditRes, accRes] = await Promise.all([
        fetchInventoryBalances(activePeriodId, activeBranchId),
        fetchItemConversionAudits(activePeriodId, activeBranchId).catch(() => ({ ok: true as const, audits: [] })),
        fetchAccounts(activeBranchId).catch(() => ({ ok: true as const, accounts: [] })),
      ]);
      setBalances(balRes.rows || []);
      setServerAudits(auditRes.audits || []);
      setCoaAccounts(accRes.accounts || []);
    } catch {
      // keep existing state gracefully
    } finally {
      setLoading(false);
    }
  }, [activePeriodId, activeBranchId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Suggest default parent account in ERP COA for quick account creation (prefer inventory / 13xx / asset)
  useEffect(() => {
    if (!quickCoaParentId && sortedCoaAccounts.length > 0) {
      const invParent =
        sortedCoaAccounts.find((a) => a.code.startsWith('13') && a.level <= 3) ||
        sortedCoaAccounts.find((a) => a.category === 'asset' && a.level <= 3) ||
        sortedCoaAccounts[0];
      if (invParent) setQuickCoaParentId(invParent.id);
    }
  }, [sortedCoaAccounts, quickCoaParentId]);

  const aggregatedParents = useMemo(
    () => aggregateParentItemBalances(periodItems, balances),
    [periodItems, balances]
  );

  const filteredParents = useMemo(() => {
    const q = search.trim();
    if (!q) return aggregatedParents;
    return aggregatedParents.filter((p) => {
      if (
        matchPersianString(p.parentItemName, q) ||
        matchPersianString(p.parentItemCode, q) ||
        matchPersianString(p.controlAccountId, q)
      ) {
        return true;
      }
      return p.breakdown.some(
        (b) =>
          matchPersianString(b.itemName, q) ||
          matchPersianString(b.itemCode, q) ||
          matchPersianString(b.samanAccountingCode, q)
      );
    });
  }, [aggregatedParents, search]);

  const totalAggValueRial = useMemo(
    () => aggregatedParents.reduce((s, p) => s + p.totalValueRial, 0),
    [aggregatedParents]
  );

  const balanceByItemId = useMemo(() => {
    const m = new Map<string, InventoryBalanceRow>();
    for (const b of balances) {
      const key = `${b.itemKind}:${b.itemId}`;
      const prev = m.get(key);
      if (!prev) {
        m.set(key, { ...b });
      } else {
        const nextQty = Number((prev.endingQty + b.endingQty).toFixed(4));
        const nextVal = Math.round(prev.endingValueRial + b.endingValueRial);
        m.set(key, {
          ...prev,
          endingQty: nextQty,
          endingValueRial: nextVal,
          weightedAvgUnitCostRial: nextQty > 0.0001 ? Math.round(nextVal / nextQty) : prev.weightedAvgUnitCostRial,
        });
      }
    }
    return m;
  }, [balances]);

  // ==================== FORMULA REPOINT + EXACT BACKUP & RESTORE HELPERS ====================
  const repointFormulasWithBackup = useCallback(
    (
      formulas: AppDatabase['productFormulas'],
      fromItem: Item,
      toParent: Item
    ): {
      updatedFormulas: AppDatabase['productFormulas'];
      affectedCount: number;
      backupRefs: ItemFormulaBackupRef[];
    } => {
      const matchesFrom = (rawId: string) =>
        rawId === fromItem.id || Boolean(fromItem.accountId && rawId === fromItem.accountId);
      const targetFormulaKey = toParent.accountId || toParent.id;
      const nowIso = new Date().toISOString();
      const backupRefs: ItemFormulaBackupRef[] = [];

      const remapList = (
        formulaId: string,
        productId: string,
        location: 'ingredients' | 'batchSpec',
        list: Array<{ rawMaterialId: string; quantity: number }>
      ) => {
        const merged = new Map<string, number>();
        let touched = false;
        list.forEach((fi, idx) => {
          if (matchesFrom(fi.rawMaterialId)) {
            touched = true;
            backupRefs.push({
              formulaId,
              productId,
              location,
              index: idx,
              originalMaterialKey: fi.rawMaterialId,
              replacedWithParentId: toParent.id,
              savedAt: nowIso,
            });
          }
          const mappedId = matchesFrom(fi.rawMaterialId) ? targetFormulaKey : fi.rawMaterialId;
          merged.set(mappedId, Number(((merged.get(mappedId) || 0) + Number(fi.quantity || 0)).toFixed(6)));
        });
        return {
          touched,
          items: Array.from(merged.entries()).map(([rawMaterialId, quantity]) => ({
            rawMaterialId,
            quantity,
          })),
        };
      };

      let affectedCount = 0;
      const updatedFormulas = (formulas || []).map((f) => {
        if (f.periodId && f.periodId !== activePeriodId) return f;
        const mainRes = remapList(f.id, f.productId, 'ingredients', f.ingredients || []);
        const batchRes = f.batchSpec?.ingredients
          ? remapList(f.id, f.productId, 'batchSpec', f.batchSpec.ingredients)
          : null;
        if (!mainRes.touched && !batchRes?.touched) return f;
        affectedCount += 1;
        return {
          ...f,
          ingredients: mainRes.items,
          batchSpec:
            f.batchSpec && batchRes
              ? { ...f.batchSpec, ingredients: batchRes.items }
              : f.batchSpec,
        };
      });
      return { updatedFormulas, affectedCount, backupRefs };
    },
    [activePeriodId]
  );

  const restoreFormulasFromBackup = useCallback(
    (
      formulas: AppDatabase['productFormulas'],
      subItem: Item,
      oldParent: Item | null
    ): { updatedFormulas: AppDatabase['productFormulas']; restoredCount: number } => {
      const refs = subItem.formulaBackupRefs || [];
      if (refs.length === 0) return { updatedFormulas: formulas, restoredCount: 0 };

      const parentKeys = new Set<string>(
        [
          oldParent?.id,
          oldParent?.accountId,
          ...refs.map((r) => r.replacedWithParentId),
        ].filter(Boolean) as string[]
      );

      let restoredCount = 0;
      const refsByFormula = new Map<string, ItemFormulaBackupRef[]>();
      for (const r of refs) {
        const list = refsByFormula.get(r.formulaId) || [];
        list.push(r);
        refsByFormula.set(r.formulaId, list);
      }

      const updatedFormulas = (formulas || []).map((f) => {
        const fRefs = refsByFormula.get(f.id);
        if (!fRefs || fRefs.length === 0) return f;

        let touched = false;
        const restoreList = (
          loc: 'ingredients' | 'batchSpec',
          list: Array<{ rawMaterialId: string; quantity: number }>
        ) => {
          const locRefs = fRefs.filter((r) => r.location === loc);
          if (locRefs.length === 0) return list;
          const next = [...list];
          for (const ref of locRefs) {
            const targetKey = ref.originalMaterialKey || subItem.accountId || subItem.id;
            // First try the original index if it still points to parent; otherwise first row pointing to parent
            if (next[ref.index] && parentKeys.has(next[ref.index].rawMaterialId)) {
              next[ref.index] = { ...next[ref.index], rawMaterialId: targetKey };
              touched = true;
            } else {
              const foundIdx = next.findIndex((row) => parentKeys.has(row.rawMaterialId));
              if (foundIdx >= 0) {
                next[foundIdx] = { ...next[foundIdx], rawMaterialId: targetKey };
                touched = true;
              }
            }
          }
          return next;
        };

        const nextMain = restoreList('ingredients', f.ingredients || []);
        const nextBatch = f.batchSpec?.ingredients
          ? restoreList('batchSpec', f.batchSpec.ingredients)
          : null;

        if (!touched) return f;
        restoredCount += 1;
        return {
          ...f,
          ingredients: nextMain,
          batchSpec:
            f.batchSpec && nextBatch
              ? { ...f.batchSpec, ingredients: nextBatch }
              : f.batchSpec,
        };
      });

      return { updatedFormulas, restoredCount };
    },
    []
  );

  // ==================== QUICK ERP ACCOUNT CREATION HANDLER ====================
  const handleCreateQuickErpAccount = async (targetField: 'group' | 'wrapper') => {
    const code = toEnglishDigits(quickCoaCode).trim();
    const title = quickCoaTitle.trim();
    if (!code || !title) {
      feedback.error('کد و عنوان حساب جدید برای ثبت در کدینگ حسابداری ERP الزامی است.');
      return;
    }
    const parentAcc = sortedCoaAccounts.find((a) => a.id === quickCoaParentId) || null;
    const nextLevel: AccountLevel = parentAcc
      ? (Math.min(4, parentAcc.level + 1) as AccountLevel)
      : 3;
    const category: AccountCategory = parentAcc?.category || 'asset';
    const nature: AccountNature = parentAcc?.nature || 'debit';

    setQuickCoaSaving(true);
    try {
      const res = await saveAccount(
        {
          code,
          title,
          level: nextLevel,
          parentId: parentAcc?.id || null,
          category,
          nature,
          isPostable: nextLevel >= 3,
          requiresSubledger: false,
          isActive: true,
          description: 'ایجاد سریع از بخش مدیریت کالا و زیرکالا',
        },
        activeBranchId
      );
      if (res.account) {
        setCoaAccounts((prev) => {
          const exists = prev.some((a) => a.id === res.account.id);
          return exists ? prev.map((a) => (a.id === res.account.id ? res.account : a)) : [...prev, res.account];
        });
        if (targetField === 'group') setGrpAccountId(res.account.code);
        else setWrapperParentAccountId(res.account.code);
        setShowQuickCoaForm(false);
        setQuickCoaCode('');
        setQuickCoaTitle('');
        feedback.success(`حساب «${res.account.title}» (${toPersianDigits(res.account.code)}) در کدینگ حسابداری ERP ثبت و انتخاب شد.`);
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت حساب جدید در کدینگ حسابداری ERP');
    } finally {
      setQuickCoaSaving(false);
    }
  };

  // ==================== RECALCULATE PARENT PRICE IN HIERARCHY TABLE ====================
  const handleRecalculateParentPrice = (parentId: string) => {
    const parent = periodItems.find((i) => i.id === parentId);
    if (!parent) return;
    const children = getSubItemsOf(periodItems, parentId);
    if (children.length === 0) {
      feedback.info('این کالا زیرکالایی برای محاسبه میانگین ندارد.');
      return;
    }
    const { priceRial, basis } = computeAveragePriceFromSubItems(children, balanceByItemId);
    const nextItems = (db.items || []).map((it) =>
      it.id === parentId ? { ...it, price: priceRial } : it
    );
    onUpdateDb({ ...db, items: nextItems });
    feedback.success(
      `قیمت خرید «${parent.name}» بر اساس ${
        basis === 'weighted_stock' ? 'میانگین موزون موجودی زیرکالاها' : 'میانگین ساده زیرکالاها'
      } به ${toPersianDigits(formatWithCommas(priceRial))} ریال بروزرسانی شد.`
    );
  };

  // ==================== TAB 2: MULTI-ITEM GROUPING DERIVED VALUES ====================
  const groupEligibleList = useMemo(() => {
    const q = groupSearch.trim();
    return parentEligibleItems.filter((it) => {
      if (!q) return true;
      return (
        matchPersianString(it.name, q) ||
        matchPersianString(it.code, q) ||
        matchPersianString(it.accountId, q) ||
        matchPersianString(normalizePrimaryUnit(it.unit), q)
      );
    });
  }, [parentEligibleItems, groupSearch]);

  const selectedGroupItems = useMemo(
    () =>
      selectedGroupItemIds
        .map((id) => periodItems.find((it) => it.id === id))
        .filter(Boolean) as Item[],
    [selectedGroupItemIds, periodItems]
  );

  // All leaf sub-items that will end up under the new grouped parent (flattens any selected parent's sub-items!)
  const resolvedGroupLeafSubItems = useMemo(() => {
    const leaves: Item[] = [];
    for (const sel of selectedGroupItems) {
      const kids = getSubItemsOf(periodItems, sel.id);
      if (kids.length > 0) {
        leaves.push(...kids);
      } else {
        leaves.push(sel);
      }
    }
    return leaves;
  }, [selectedGroupItems, periodItems]);

  const lockedGroupUnit = useMemo(() => {
    if (selectedGroupItems.length === 0) return '';
    return normalizePrimaryUnit(selectedGroupItems[0].unit);
  }, [selectedGroupItems]);

  const firstGroupSubItem = resolvedGroupLeafSubItems[0] || selectedGroupItems[0] || null;

  const computedGroupAvgPrice = useMemo(
    () => {
      void grpPriceOverrideNonce;
      return computeAveragePriceFromSubItems(resolvedGroupLeafSubItems, balanceByItemId);
    },
    [resolvedGroupLeafSubItems, balanceByItemId, grpPriceOverrideNonce]
  );

  const toggleGroupItemSelection = (item: Item) => {
    const isSelected = selectedGroupItemIds.includes(item.id);
    if (isSelected) {
      const next = selectedGroupItemIds.filter((id) => id !== item.id);
      setSelectedGroupItemIds(next);
      return;
    }
    const itemUnit = normalizePrimaryUnit(item.unit);
    if (lockedGroupUnit && itemUnit !== lockedGroupUnit) {
      feedback.error(
        `فقط کالاهای با واحد اصلی یکسان (${lockedGroupUnit}) می‌توانند در یک کالای اصلی تجمیع شوند. واحد این کالا «${itemUnit}» است.`
      );
      return;
    }
    const next = [...selectedGroupItemIds, item.id];
    setSelectedGroupItemIds(next);

    // When picking the VERY FIRST item, auto-populate Parent defaults from Sub-Item #1
    if (selectedGroupItemIds.length === 0) {
      const kids = getSubItemsOf(periodItems, item.id);
      const refItem = kids[0] || item;
      setGrpParentTitle(item.name);
      setGrpParentCode(`${item.code}-P`);
      setGrpAccountId(generateNextErpAccountCode(periodItems, coaAccounts));
      setGrpReorderThreshold(String(refItem.reorderThreshold ?? 0));
      setGrpTechnicalSpecs(refItem.technicalSpecs || '');
      setGrpStandardWastePercent(String(refItem.standardWastePercent ?? 0));
      setGrpRecipeUnit(refItem.recipeConsumptionUnit || 'کیلو');
      setGrpRecipeFactor(String(refItem.recipeConsumptionFactor ?? 1));
    }
  };

  const handleExecuteMultiGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedGroupItems.length === 0) {
      feedback.error('حداقل یک کالا را برای تجمیع در کالای اصلی جدید انتخاب کنید.');
      return;
    }
    if (!grpParentTitle.trim()) {
      feedback.error('عنوان کالای اصلی جدید الزامی است.');
      return;
    }
    const unitMismatch = selectedGroupItems.some(
      (it) => normalizePrimaryUnit(it.unit) !== lockedGroupUnit
    );
    if (unitMismatch) {
      feedback.error('تمامی کالاهای انتخاب‌شده باید دارای واحد سنجش اصلی یکسان باشند.');
      return;
    }
    const finalAccountId = grpAccountId.trim();
    if (!finalAccountId) {
      feedback.error('انتخاب یا تعریف کد حسابداری ERP برای کالای اصلی جدید الزامی است.');
      return;
    }

    setGrpBusy(true);
    try {
      let nextItems = [...(db.items || [])];
      let nextFormulas = [...(db.productFormulas || [])];
      let nextAudits = [...(db.itemConversionAudits || [])];

      const refSub = firstGroupSubItem || selectedGroupItems[0];
      const newParentId = nextSimpleId(nextItems, 'items');
      const { priceRial } = computeAveragePriceFromSubItems(resolvedGroupLeafSubItems, balanceByItemId);

      const newParent: Item = {
        id: newParentId,
        periodId: activePeriodId,
        parentItemId: null,
        isParentItem: true,
        code: grpParentCode.trim() || `${refSub.code}-P`,
        accountId: finalAccountId,
        controlAccountId: finalAccountId,
        samanAccountingCode: undefined, // کالای اصلی جدید نیازی به کد معین سامان ندارد
        name: grpParentTitle.trim(),
        categoryId: refSub.categoryId,
        unit: lockedGroupUnit,
        purchaseUnit: refSub.purchaseUnit || refSub.packageType || 'بسته',
        purchaseConversionFactor: refSub.purchaseConversionFactor || 1,
        barcode: '',
        packageType: refSub.packageType || 'بسته',
        qtyPerPackage: refSub.qtyPerPackage || 1,
        weightPerPackage: refSub.weightPerPackage || 1,
        packWeight: refSub.packWeight || 1,
        reorderThreshold: Math.max(0, Number(toEnglishDigits(grpReorderThreshold || '0')) || 0),
        price: priceRial,
        isActive: true,
        warehouse: refSub.warehouse,
        technicalSpecs: grpTechnicalSpecs.trim() || undefined,
        usableInRecipe: true,
        standardWastePercent: Math.max(0, Math.min(100, Number(toEnglishDigits(grpStandardWastePercent || '0')) || 0)),
        recipeConsumptionUnit: grpRecipeUnit,
        recipeConsumptionFactor: Math.max(0.0001, Number(toEnglishDigits(grpRecipeFactor || '1')) || 1),
        vatStatus: refSub.vatStatus || 'exempt',
        vatSpecialRatePercent: refSub.vatSpecialRatePercent,
      };

      const parentsToDelete = new Set<string>();
      const movedSubItemIds = new Set<string>();
      const backupRefsByItemId = new Map<string, ItemFormulaBackupRef[]>();
      let totalFormulasAffected = 0;

      for (const sel of selectedGroupItems) {
        const existingKids = getSubItemsOf(periodItems, sel.id);
        // Repoint any formulas currently pointing to `sel` -> `newParent`
        const repointRes = repointFormulasWithBackup(nextFormulas, sel, newParent);
        nextFormulas = repointRes.updatedFormulas;
        totalFormulasAffected += repointRes.affectedCount;

        if (existingKids.length > 0) {
          // Selected item is ALREADY a parent with sub-items:
          // 1) Move all its sub-items flat under `newParent`
          // 2) Update any existing formulaBackupRefs on those sub-items so they reference `newParent.id`
          // 3) Delete the old parent item `sel`!
          parentsToDelete.add(sel.id);
          for (const kid of existingKids) {
            movedSubItemIds.add(kid.id);
            const updatedOldRefs = (kid.formulaBackupRefs || []).map((r) =>
              r.replacedWithParentId === sel.id ? { ...r, replacedWithParentId: newParentId } : r
            );
            backupRefsByItemId.set(kid.id, updatedOldRefs);
          }
        } else {
          // Selected item is a standalone item -> attach as sub-item untouched (preserving ID, code, ERP & Saman codes, barcode, stock!)
          movedSubItemIds.add(sel.id);
          const mergedRefs = [...(sel.formulaBackupRefs || []), ...repointRes.backupRefs];
          backupRefsByItemId.set(sel.id, mergedRefs);
        }
      }

      // Apply item updates + delete merged old parents + add newParent
      nextItems = nextItems
        .filter((it) => !parentsToDelete.has(it.id))
        .map((it) => {
          if (!movedSubItemIds.has(it.id)) return it;
          return {
            ...it,
            parentItemId: newParentId,
            isParentItem: false,
            controlAccountId: newParent.controlAccountId,
            usableInRecipe: false,
            formulaBackupRefs: backupRefsByItemId.get(it.id) || it.formulaBackupRefs,
          };
        });

      nextItems.push(newParent);

      // Record conversion audit entry
      const auditPayload: Omit<ItemConversionAuditRecord, 'id' | 'periodId' | 'performedBy' | 'performedAt'> = {
        itemId: newParent.id,
        itemCode: newParent.code,
        itemName: newParent.name,
        mode: 'to_sub_item',
        fromParentItemId: null,
        toParentItemId: newParent.id,
        mergeStrategy: 'repoint_formulas_to_parent',
        impactSummary: {
          affectedFormulaCount: totalFormulasAffected,
          affectedPurchaseCount: 0,
          affectedStockCountRows: 0,
          affectedSubItemCount: movedSubItemIds.size,
          hadBarcode: false,
          hadSamanCode: false,
        },
        notes: `تجمیع ${movedSubItemIds.size} زیرکالا در کالای اصلی جدید «${newParent.name}» (کد حسابداری ERP: ${newParent.accountId})${
          parentsToDelete.size > 0 ? ` — حذف ${parentsToDelete.size} کالای اصلی قبلی پس از انتقال زیرکالاها` : ''
        }`,
      };

      let savedAudit: ItemConversionAuditRecord = {
        ...auditPayload,
        id: nextSimpleId(nextAudits, 'itemConversionAudits'),
        periodId: activePeriodId,
        performedBy: currentUserName,
        performedAt: new Date().toISOString(),
      };
      try {
        const res = await recordItemConversionAuditApi(activePeriodId, auditPayload, activeBranchId);
        if (res.audit) {
          savedAudit = res.audit;
          setServerAudits((prev) => [res.audit, ...prev]);
        }
      } catch {
        // non-blocking
      }
      nextAudits = [savedAudit, ...nextAudits];

      onUpdateDb({
        ...db,
        items: nextItems,
        productFormulas: nextFormulas,
        itemConversionAudits: nextAudits,
      });

      setExpandedParents((prev) => new Set(prev).add(newParentId));
      setSelectedGroupItemIds([]);
      setGrpParentTitle('');
      setGrpParentCode('');
      setGrpAccountId('');
      setGrpTechnicalSpecs('');
      setSubView('hierarchy');
      feedback.success(
        `کالای اصلی «${newParent.name}» با ${toPersianDigits(movedSubItemIds.size)} زیرکالا ایجاد شد (${toPersianDigits(
          totalFormulasAffected
        )} فرمول منتقل و پشتیبان‌گیری شد${
          parentsToDelete.size > 0 ? `؛ ${toPersianDigits(parentsToDelete.size)} کالای اصلی قبلی حذف شد` : ''
        }).`
      );
    } finally {
      setGrpBusy(false);
    }
  };

  // ==================== SUB-ITEM CREATE / EDIT MODAL HANDLERS ====================
  const selectedSubTarget = useMemo(
    () => periodItems.find((i) => i.id === subParentId) || null,
    [periodItems, subParentId]
  );

  const willAutoPromoteNewParent = useMemo(() => {
    if (editingSubItem || !selectedSubTarget) return false;
    const existingChildren = getSubItemsOf(periodItems, selectedSubTarget.id);
    if (existingChildren.length > 0 || selectedSubTarget.isParentItem) return false;
    return true;
  }, [editingSubItem, selectedSubTarget, periodItems]);

  const openCreateSubItem = (parentId: string) => {
    const target = periodItems.find((i) => i.id === parentId);
    const existingCount = getSubItemsOf(periodItems, parentId).length;
    const isStandalonePromote = Boolean(target && existingCount === 0 && !target.isParentItem);
    const nextParentAcc = generateNextErpAccountCode(periodItems, coaAccounts);
    const nextSubAcc = String((Number(nextParentAcc) || 1301001) + (isStandalonePromote ? 1 : 0));

    setEditingSubItem(null);
    setSubParentId(parentId);
    setWrapperParentTitle(isStandalonePromote && target ? target.name : '');
    setWrapperParentCode(isStandalonePromote && target ? `${target.code}-P` : '');
    setWrapperParentAccountId(isStandalonePromote ? nextParentAcc : '');
    setWrapperReorderThreshold(String(target?.reorderThreshold ?? 0));
    setWrapperTechnicalSpecs(target?.technicalSpecs || '');
    setWrapperWastePercent(String(target?.standardWastePercent ?? 0));
    setWrapperRecipeUnit(target?.recipeConsumptionUnit || 'کیلو');
    setWrapperRecipeFactor(String(target?.recipeConsumptionFactor ?? 1));
    setSubName(target ? `${target.name} — ` : '');
    setSubCode(target ? `${target.code}-${isStandalonePromote ? 2 : existingCount + 1}` : '');
    setSubUnit(normalizePrimaryUnit(target?.unit));
    setSubPurchaseUnit(target?.purchaseUnit || target?.packageType || 'گونی');
    setSubConvFactor(String(target?.purchaseConversionFactor || target?.weightPerPackage || 1));
    setSubSupplierId('');
    setSubBarcode('');
    setSubSamanCode('');
    setSubAccountId(nextSubAcc);
    setSubPrice(String(target?.price || 0));
    setShowQuickCoaForm(false);
    setShowSubItemModal(true);
  };

  const openEditSubItem = (item: Item) => {
    setEditingSubItem(item);
    setSubParentId(String(item.parentItemId || ''));
    setWrapperParentTitle('');
    setWrapperParentCode('');
    setWrapperParentAccountId('');
    setSubName(item.name);
    setSubCode(item.code);
    setSubUnit(normalizePrimaryUnit(item.unit));
    setSubPurchaseUnit(item.purchaseUnit || item.packageType || 'گونی');
    setSubConvFactor(String(item.purchaseConversionFactor || item.weightPerPackage || 1));
    setSubSupplierId(item.defaultSupplierId || '');
    setSubBarcode(item.barcode || '');
    setSubSamanCode(item.samanAccountingCode || '');
    setSubAccountId(item.accountId || '');
    setSubPrice(String(item.price || 0));
    setShowQuickCoaForm(false);
    setShowSubItemModal(true);
  };

  const handleSaveSubItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subParentId) {
      feedback.error('انتخاب کالای مبنا / اصلی الزامی است.');
      return;
    }
    const target = periodItems.find((i) => i.id === subParentId);
    if (!target) {
      feedback.error('کالای انتخاب‌شده یافت نشد.');
      return;
    }
    if (!subName.trim()) {
      feedback.error('نام زیرکالا الزامی است.');
      return;
    }
    const targetUnit = normalizePrimaryUnit(target.unit);
    const factor = Math.max(0.0001, Number(toEnglishDigits(subConvFactor || '1')) || 1);
    const priceNum = Math.max(0, Math.round(Number(toEnglishDigits(subPrice || '0')) || 0));

    let nextItems = [...(db.items || [])];
    let nextFormulas = [...(db.productFormulas || [])];
    let nextAudits = [...(db.itemConversionAudits || [])];

    if (editingSubItem) {
      nextItems = nextItems.map((it) =>
        it.id === editingSubItem.id
          ? {
              ...it,
              parentItemId: target.id,
              isParentItem: false,
              name: subName.trim(),
              code: subCode.trim() || it.code,
              unit: targetUnit, // Enforce identical primary unit with Parent
              purchaseUnit: subPurchaseUnit.trim() || 'بسته',
              packageType: subPurchaseUnit.trim() || 'بسته',
              purchaseConversionFactor: factor,
              weightPerPackage: factor,
              qtyPerPackage: factor,
              packWeight: factor,
              defaultSupplierId: subSupplierId || undefined,
              barcode: subBarcode.trim(),
              samanAccountingCode: subSamanCode.trim() || undefined,
              accountId: subAccountId.trim() || it.accountId || '',
              price: priceNum,
            }
          : it
      );
      // Auto-refresh parent average price
      const updatedKids = nextItems.filter((x) => x.parentItemId === target.id);
      const { priceRial } = computeAveragePriceFromSubItems(updatedKids, balanceByItemId);
      nextItems = nextItems.map((it) => (it.id === target.id ? { ...it, price: priceRial } : it));
      onUpdateDb({ ...db, items: nextItems });
      feedback.success(`زیرکالا «${subName.trim()}» بروزرسانی و قیمت میانگین کالای اصلی محاسبه شد.`);
      setShowSubItemModal(false);
      return;
    }

    if (willAutoPromoteNewParent) {
      if (!wrapperParentTitle.trim()) {
        feedback.error('عنوان «کالای اصلی جدید» الزامی است.');
        return;
      }

      const newParentId = nextSimpleId(nextItems, 'items');
      const parentErpAccountId =
        wrapperParentAccountId.trim() || generateNextErpAccountCode(nextItems, coaAccounts);

      const newSubId = nextSimpleId([...nextItems, { id: newParentId } as Item], 'items');
      const newSubAccountId =
        subAccountId.trim() || generateNextErpAccountCode(nextItems, coaAccounts);

      const newSub: Item = {
        id: newSubId,
        periodId: activePeriodId,
        parentItemId: newParentId,
        isParentItem: false,
        code: subCode.trim() || `${wrapperParentCode.trim() || `${target.code}-P`}-2`,
        accountId: newSubAccountId,
        controlAccountId: parentErpAccountId,
        name: subName.trim(),
        categoryId: target.categoryId,
        unit: targetUnit,
        purchaseUnit: subPurchaseUnit.trim() || 'بسته',
        purchaseConversionFactor: factor,
        barcode: subBarcode.trim(),
        packageType: subPurchaseUnit.trim() || 'بسته',
        qtyPerPackage: factor,
        weightPerPackage: factor,
        packWeight: factor,
        reorderThreshold: 0,
        price: priceNum,
        isActive: true,
        warehouse: target.warehouse,
        defaultSupplierId: subSupplierId || undefined,
        samanAccountingCode: subSamanCode.trim() || undefined,
        usableInRecipe: false,
        vatStatus: target.vatStatus || 'exempt',
        vatSpecialRatePercent: target.vatSpecialRatePercent,
      };

      const { priceRial: initialParentPrice } = computeAveragePriceFromSubItems(
        [target, newSub],
        balanceByItemId
      );

      const newParent: Item = {
        id: newParentId,
        periodId: activePeriodId,
        parentItemId: null,
        isParentItem: true,
        code: wrapperParentCode.trim() || `${target.code}-P`,
        accountId: parentErpAccountId,
        controlAccountId: parentErpAccountId,
        samanAccountingCode: undefined, // کالای اصلی نیازی به کد سامان ندارد
        name: wrapperParentTitle.trim(),
        categoryId: target.categoryId,
        unit: targetUnit,
        purchaseUnit: target.purchaseUnit || target.packageType || 'بسته',
        purchaseConversionFactor: target.purchaseConversionFactor || 1,
        barcode: '',
        packageType: target.packageType || 'بسته',
        qtyPerPackage: target.qtyPerPackage || 1,
        weightPerPackage: target.weightPerPackage || 1,
        packWeight: target.packWeight || 1,
        reorderThreshold: Math.max(0, Number(toEnglishDigits(wrapperReorderThreshold || '0')) || 0),
        price: initialParentPrice,
        isActive: true,
        warehouse: target.warehouse,
        technicalSpecs: wrapperTechnicalSpecs.trim() || undefined,
        usableInRecipe: true,
        recipeConsumptionUnit: wrapperRecipeUnit,
        recipeConsumptionFactor: Math.max(0.0001, Number(toEnglishDigits(wrapperRecipeFactor || '1')) || 1),
        standardWastePercent: Math.max(0, Math.min(100, Number(toEnglishDigits(wrapperWastePercent || '0')) || 0)),
        vatStatus: target.vatStatus || 'exempt',
        vatSpecialRatePercent: target.vatSpecialRatePercent,
      };

      // Repoint formulas from `target` -> `newParent` AND store exact backup refs on `target`!
      const { updatedFormulas, affectedCount, backupRefs } = repointFormulasWithBackup(
        nextFormulas,
        target,
        newParent
      );
      nextFormulas = updatedFormulas;

      nextItems = nextItems.map((it) =>
        it.id === target.id
          ? {
              ...it,
              parentItemId: newParentId,
              isParentItem: false,
              controlAccountId: newParent.controlAccountId,
              usableInRecipe: false,
              formulaBackupRefs: [...(it.formulaBackupRefs || []), ...backupRefs],
            }
          : it
      );
      nextItems.push(newParent, newSub);

      const auditPayload: Omit<ItemConversionAuditRecord, 'id' | 'periodId' | 'performedBy' | 'performedAt'> = {
        itemId: target.id,
        itemCode: target.code,
        itemName: target.name,
        mode: 'to_sub_item',
        fromParentItemId: null,
        toParentItemId: newParentId,
        mergeStrategy: 'repoint_formulas_to_parent',
        impactSummary: {
          affectedFormulaCount: affectedCount,
          affectedPurchaseCount: 0,
          affectedStockCountRows: 0,
          affectedSubItemCount: 2,
          hadBarcode: Boolean(target.barcode),
          hadSamanCode: Boolean(target.samanAccountingCode),
        },
        notes: `ایجاد کالای اصلی جدید «${newParent.name}» (کد ERP: ${newParent.accountId}) و اتصال کالای قبلی و زیرکالای «${newSub.name}» با ذخیره پشتیبان فرمول‌ها`,
      };

      let savedAudit: ItemConversionAuditRecord = {
        ...auditPayload,
        id: nextSimpleId(nextAudits, 'itemConversionAudits'),
        periodId: activePeriodId,
        performedBy: currentUserName,
        performedAt: new Date().toISOString(),
      };
      try {
        const res = await recordItemConversionAuditApi(activePeriodId, auditPayload, activeBranchId);
        if (res.audit) {
          savedAudit = res.audit;
          setServerAudits((prev) => [res.audit, ...prev]);
        }
      } catch {
        // non-blocking
      }
      nextAudits = [savedAudit, ...nextAudits];

      onUpdateDb({
        ...db,
        items: nextItems,
        productFormulas: nextFormulas,
        itemConversionAudits: nextAudits,
      });

      setExpandedParents((prev) => new Set(prev).add(newParentId));
      feedback.success(
        `کالای اصلی جدید «${newParent.name}» ایجاد شد؛ کالای «${target.name}» و زیرکالای «${newSub.name}» زیر آن قرار گرفتند و ${toPersianDigits(affectedCount)} فرمول منتقل و پشتیبان‌گیری شد.`
      );
      setShowSubItemModal(false);
      return;
    }

    // Target is already a clean Parent Item -> directly append new sub-item with matching primary unit
    const newId = nextSimpleId(nextItems, 'items');
    const newSub: Item = {
      id: newId,
      periodId: activePeriodId,
      parentItemId: target.id,
      isParentItem: false,
      code: subCode.trim() || `${target.code}-${getSubItemsOf(periodItems, target.id).length + 1}`,
      accountId: subAccountId.trim() || generateNextErpAccountCode(nextItems, coaAccounts),
      controlAccountId: target.controlAccountId || target.accountId || '',
      name: subName.trim(),
      categoryId: target.categoryId,
      unit: targetUnit,
      purchaseUnit: subPurchaseUnit.trim() || 'بسته',
      purchaseConversionFactor: factor,
      barcode: subBarcode.trim(),
      packageType: subPurchaseUnit.trim() || 'بسته',
      qtyPerPackage: factor,
      weightPerPackage: factor,
      packWeight: factor,
      reorderThreshold: 0,
      price: priceNum,
      isActive: true,
      warehouse: target.warehouse,
      defaultSupplierId: subSupplierId || undefined,
      samanAccountingCode: subSamanCode.trim() || undefined,
      usableInRecipe: false,
      vatStatus: target.vatStatus || 'exempt',
      vatSpecialRatePercent: target.vatSpecialRatePercent,
    };
    nextItems.push(newSub);
    const updatedKids = nextItems.filter((x) => x.parentItemId === target.id);
    const { priceRial } = computeAveragePriceFromSubItems(updatedKids, balanceByItemId);
    nextItems = nextItems.map((it) =>
      it.id === target.id
        ? { ...it, isParentItem: true, controlAccountId: it.controlAccountId || it.accountId, price: priceRial }
        : it
    );
    onUpdateDb({ ...db, items: nextItems });
    setExpandedParents((prev) => new Set(prev).add(target.id));
    feedback.success(`زیرکالا «${newSub.name}» زیرمجموعه «${target.name}» ثبت و قیمت میانگین کالای اصلی بروزرسانی شد.`);
    setShowSubItemModal(false);
  };

  // ==================== TAB 3: CONVERSION, PARENT-MERGE & FORMULA ROLLBACK ====================
  const conversionImpact = useMemo(() => {
    if (!convItemId) return null;
    const bal = balanceByItemId.get(`item:${convItemId}`) || null;
    return computeItemConversionImpact(
      db,
      activePeriodId,
      convItemId,
      convMode,
      convMode === 'to_sub_item' ? convTargetParentId : null,
      bal
    );
  }, [db, activePeriodId, convItemId, convMode, convTargetParentId, balanceByItemId]);

  const selectedConvItem = useMemo(
    () => periodItems.find((i) => i.id === convItemId) || null,
    [periodItems, convItemId]
  );

  const handleExecuteConversion = async () => {
    if (!conversionImpact) return;
    if (conversionImpact.blockingReasons.length > 0) {
      feedback.error(conversionImpact.blockingReasons[0]);
      return;
    }

    const item = conversionImpact.item;
    setConvBusy(true);
    try {
      let nextItems = [...(db.items || [])];
      let nextFormulas = [...(db.productFormulas || [])];
      let extraSuccessNote = '';

      if (convMode === 'to_sub_item' && conversionImpact.targetParentItem) {
        const targetParent = conversionImpact.targetParentItem;
        const existingKids = conversionImpact.existingSubItems;

        // Re-point any formulas referencing `item` -> `targetParent` and capture backup refs
        let repointedCount = 0;
        let capturedBackupRefs: ItemFormulaBackupRef[] = [];
        if (conversionImpact.affectedFormulas.length > 0 && convStrategy === 'repoint_formulas_to_parent') {
          const r = repointFormulasWithBackup(nextFormulas, item, targetParent);
          nextFormulas = r.updatedFormulas;
          repointedCount = r.affectedCount;
          capturedBackupRefs = r.backupRefs;
        }

        if (existingKids.length > 0) {
          // Merging a Parent Item that ALREADY has sub-items into `targetParent`:
          // 1) Move all its sub-items flat under `targetParent` (updating their backup refs to point to `targetParent.id`)
          // 2) Delete the old source Parent Item `item` cleanly!
          const kidIds = new Set(existingKids.map((k) => k.id));
          nextItems = nextItems
            .filter((it) => it.id !== item.id)
            .map((it) => {
              if (kidIds.has(it.id)) {
                const updatedOldRefs = (it.formulaBackupRefs || []).map((r) =>
                  r.replacedWithParentId === item.id
                    ? { ...r, replacedWithParentId: targetParent.id }
                    : r
                );
                return {
                  ...it,
                  parentItemId: targetParent.id,
                  isParentItem: false,
                  controlAccountId: targetParent.controlAccountId || targetParent.accountId || '',
                  usableInRecipe: false,
                  formulaBackupRefs: updatedOldRefs,
                };
              }
              return it;
            });
          extraSuccessNote = ` (${toPersianDigits(existingKids.length)} زیرکالا منتقل و کالای اصلی قبلی «${item.name}» حذف شد)`;
        } else {
          // Attaching a standalone item under `targetParent`
          nextItems = nextItems.map((it) => {
            if (it.id === item.id) {
              return {
                ...it,
                parentItemId: targetParent.id,
                isParentItem: false,
                controlAccountId: targetParent.controlAccountId || targetParent.accountId || '',
                usableInRecipe: false,
                formulaBackupRefs: [...(it.formulaBackupRefs || []), ...capturedBackupRefs],
              };
            }
            return it;
          });
          if (repointedCount > 0) {
            extraSuccessNote = ` (${toPersianDigits(repointedCount)} فرمول منتقل و پشتیبان‌گیری شد)`;
          }
        }

        // Recalculate targetParent average price and ensure isParentItem = true
        const finalTargetKids = nextItems.filter((x) => x.parentItemId === targetParent.id);
        const { priceRial } = computeAveragePriceFromSubItems(finalTargetKids, balanceByItemId);
        nextItems = nextItems.map((it) =>
          it.id === targetParent.id
            ? {
                ...it,
                isParentItem: true,
                controlAccountId: it.controlAccountId || it.accountId,
                price: priceRial,
              }
            : it
        );
      } else if (convMode === 'to_standalone') {
        const oldParentId = item.parentItemId || null;
        const oldParent = oldParentId ? periodItems.find((p) => p.id === oldParentId) || null : null;

        // Restore any backed-up formula rows back to this item automatically!
        const { updatedFormulas, restoredCount } = restoreFormulasFromBackup(
          nextFormulas,
          item,
          oldParent
        );
        nextFormulas = updatedFormulas;

        nextItems = nextItems.map((it) =>
          it.id === item.id
            ? {
                ...it,
                parentItemId: null,
                isParentItem: false,
                usableInRecipe: true,
                formulaBackupRefs: undefined,
              }
            : it
        );

        // Recalculate old parent's average price from remaining sub-items
        if (oldParentId) {
          const remainingKids = nextItems.filter((x) => x.parentItemId === oldParentId);
          if (remainingKids.length > 0) {
            const { priceRial } = computeAveragePriceFromSubItems(remainingKids, balanceByItemId);
            nextItems = nextItems.map((it) => (it.id === oldParentId ? { ...it, price: priceRial } : it));
          }
        }
        if (restoredCount > 0) {
          extraSuccessNote = ` (${toPersianDigits(restoredCount)} فرمول بهای تمام‌شده به وضعیت قبلی بازگردانده شد)`;
        }
      }

      const auditPayload: Omit<ItemConversionAuditRecord, 'id' | 'periodId' | 'performedBy' | 'performedAt'> = {
        itemId: item.id,
        itemCode: item.code,
        itemName: item.name,
        mode: convMode,
        fromParentItemId: item.parentItemId || null,
        toParentItemId: convMode === 'to_sub_item' ? convTargetParentId || null : null,
        mergeStrategy: convStrategy,
        impactSummary: {
          affectedFormulaCount: conversionImpact.affectedFormulas.length,
          affectedPurchaseCount: conversionImpact.affectedPurchaseInvoiceCount,
          affectedStockCountRows: conversionImpact.affectedStockCountRows,
          affectedSubItemCount: conversionImpact.existingSubItems.length,
          hadBarcode: conversionImpact.hasBarcode,
          hadSamanCode: conversionImpact.hasSamanCode,
        },
        notes:
          convNotes.trim() ||
          (conversionImpact.existingSubItems.length > 0 && convMode === 'to_sub_item'
            ? `ادغام کالای اصلی و انتقال ${conversionImpact.existingSubItems.length} زیرکالا با حذف کالای اصلی قبلی`
            : undefined),
      };

      let savedAudit: ItemConversionAuditRecord = {
        ...auditPayload,
        id: nextSimpleId(db.itemConversionAudits || [], 'itemConversionAudits'),
        periodId: activePeriodId,
        performedBy: currentUserName,
        performedAt: new Date().toISOString(),
      };

      try {
        const res = await recordItemConversionAuditApi(activePeriodId, auditPayload, activeBranchId);
        if (res.audit) savedAudit = res.audit;
      } catch {
        // local db log still records it
      }

      onUpdateDb({
        ...db,
        items: nextItems,
        productFormulas: nextFormulas,
        itemConversionAudits: [savedAudit, ...(db.itemConversionAudits || [])],
      });

      setServerAudits((prev) => [savedAudit, ...prev]);
      setConvItemId('');
      setConvTargetParentId('');
      setConvNotes('');
      feedback.success(
        convMode === 'to_sub_item'
          ? `عملیات انتقال/ادغام «${item.name}» با موفقیت انجام شد${extraSuccessNote}.`
          : `زیرکالای «${item.name}» با حفظ کامل سوابق به کالای مستقل بازگردانده شد${extraSuccessNote}.`
      );
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تبدیل کالا');
    } finally {
      setConvBusy(false);
    }
  };

  const combinedConversionAudits = useMemo(() => {
    const map = new Map<string, ItemConversionAuditRecord>();
    for (const a of serverAudits) map.set(a.id, a);
    for (const a of db.itemConversionAudits || []) {
      if (!a.periodId || a.periodId === activePeriodId) {
        if (!map.has(a.id)) map.set(a.id, a);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.performedAt.localeCompare(a.performedAt));
  }, [serverAudits, db.itemConversionAudits, activePeriodId]);

  const quickOpenDetach = (subItem: Item) => {
    setConvMode('to_standalone');
    setConvItemId(subItem.id);
    setConvTargetParentId('');
    setSubView('conversion');
  };

  const quickOpenMergeIntoParent = (item: Item) => {
    setConvMode('to_sub_item');
    setConvItemId(item.id);
    setConvTargetParentId('');
    setSubView('conversion');
  };

  // Helper UI block for ERP Account Picker + Quick Create in ERP Chart of Accounts
  const renderErpAccountSelector = (
    value: string,
    onChange: (val: string) => void,
    targetField: 'group' | 'wrapper'
  ) => (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-200">
          کد حسابداری ERP (کدینگ حسابداری) *
        </label>
        <button
          type="button"
          onClick={() => {
            setShowQuickCoaForm((v) => !v);
            if (!quickCoaCode) {
              setQuickCoaCode(value || generateNextErpAccountCode(periodItems, coaAccounts));
            }
            if (!quickCoaTitle) {
              setQuickCoaTitle(targetField === 'group' ? grpParentTitle : wrapperParentTitle);
            }
          }}
          className="text-[11px] font-bold text-emerald-500 hover:text-emerald-400 flex items-center gap-1 cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          {showQuickCoaForm ? 'بستن فرم تعریف سریع' : 'تعریف سریع حساب در کدینگ ERP'}
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <SearchableSelect
          value={sortedCoaAccounts.some((a) => a.code === value) ? value : ''}
          onChange={(val) => {
            if (val) onChange(val);
          }}
          placeholder="-- انتخاب از کدینگ حسابداری ERP --"
          searchPlaceholder="جستجوی کد یا عنوان حساب..."
          options={[
            { value: '', label: '-- انتخاب از کدینگ حسابداری ERP --' },
            ...sortedCoaAccounts.map((acc) => ({
              value: acc.code,
              label: `${toPersianDigits(acc.code)} — ${acc.title}`,
              searchText: `${acc.code} ${acc.title}`,
            })),
          ]}
        />
        <input
          type="text"
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="یا ورود دستی کد حسابداری ERP..."
          className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
        />
      </div>

      {showQuickCoaForm && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-3 space-y-2.5 text-xs">
          <div className="font-bold text-emerald-300">
            تعریف سریع حساب جدید مستقیم در کدینگ حسابداری ERP
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <div>
              <label className="block text-[10px] text-slate-300 mb-1">حساب والد (گروه / کل / معین)</label>
              <SearchableSelect
                variant="dark"
                value={quickCoaParentId}
                onChange={setQuickCoaParentId}
                placeholder="بدون والد (حساب مستقل)"
                searchPlaceholder="جستجوی کد یا عنوان حساب..."
                options={[
                  { value: '', label: 'بدون والد (حساب مستقل)' },
                  ...sortedCoaAccounts
                    .filter((a) => a.level <= 3)
                    .map((a) => ({
                      value: a.id,
                      label: `${toPersianDigits(a.code)} — ${a.title}`,
                      searchText: `${a.code} ${a.title}`,
                    })),
                ]}
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-300 mb-1">کد حساب جدید *</label>
              <input
                type="text"
                value={quickCoaCode}
                onChange={(e) => setQuickCoaCode(e.target.value)}
                placeholder="مثلاً 1301015"
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-700 bg-slate-950 text-slate-100 font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-300 mb-1">عنوان حساب جدید *</label>
              <input
                type="text"
                value={quickCoaTitle}
                onChange={(e) => setQuickCoaTitle(e.target.value)}
                placeholder="مثلاً موجودی آرد نول ۲۲٪"
                className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-700 bg-slate-950 text-slate-100"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <ErpButton
              type="button"
              variant="primary"
              size="sm"
              disabled={quickCoaSaving}
              onClick={() => handleCreateQuickErpAccount(targetField)}
              icon={<Save className="h-3.5 w-3.5" />}
            >
              {quickCoaSaving ? 'در حال ثبت در کدینگ...' : 'ثبت در کدینگ ERP و انتصاب'}
            </ErpButton>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <KpiStrip
        items={[
          {
            label: 'کالاهای اصلی (سطح فرمول و کنترل)',
            value: toPersianDigits(parentEligibleItems.length),
            sublabel: `${toPersianDigits(aggregatedParents.filter((p) => p.hasSubItems).length)} کالا دارای زیرکالا`,
            tone: 'default',
          },
          {
            label: 'زیرکالاهای خرید و انبارگردانی',
            value: toPersianDigits(subItemCount),
            sublabel: 'تأمین‌کننده، بسته‌بندی و کد سامان مجزا',
            tone: 'info',
          },
          {
            label: 'ارزش تجمیعی موجودی مواد',
            value: `${toPersianDigits(formatWithCommas(totalAggValueRial))} ریال`,
            sublabel: 'تجمیع بدون دوباره‌شماری (کل زیرکالاها)',
            tone: 'success',
          },
          {
            label: 'سوابق ممیزی و پشتیبان فرمول',
            value: toPersianDigits(combinedConversionAudits.length),
            sublabel: `${toPersianDigits(periodItems.filter((i) => (i.formulaBackupRefs || []).length > 0).length)} زیرکالا دارای پشتیبان بازگشت فرمول`,
            tone: 'warning',
          },
        ]}
      />

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/60 border border-slate-800 rounded-2xl p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubView('hierarchy')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition cursor-pointer ${
              subView === 'hierarchy'
                ? 'bg-emerald-600 text-white shadow'
                : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            <GitBranch className="h-4 w-4" />
            ساختار کالا و زیرکالا
          </button>
          <button
            type="button"
            onClick={() => setSubView('group_wizard')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition cursor-pointer ${
              subView === 'group_wizard'
                ? 'bg-indigo-600 text-white shadow'
                : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Layers className="h-4 w-4" />
            تجمیع کالاها در کالای اصلی جدید
            {selectedGroupItemIds.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-white/20 text-[10px]">
                {toPersianDigits(selectedGroupItemIds.length)}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSubView('conversion')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition cursor-pointer ${
              subView === 'conversion'
                ? 'bg-sky-600 text-white shadow'
                : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            <ArrowLeftRight className="h-4 w-4" />
            ادغام / تبدیل و بازگشت زیرکالا
          </button>
        </div>

        <ErpButton
          type="button"
          variant="secondary"
          size="sm"
          onClick={loadData}
          disabled={loading}
          icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
        >
          بروزرسانی موجودی و کدینگ
        </ErpButton>
      </div>

      {/* ==================== VIEW 1: HIERARCHY & AGGREGATED REPORT ==================== */}
      {subView === 'hierarchy' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[240px] max-w-md">
              <Search className="h-4 w-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="جستجو کالا اصلی، زیرکالا، کد حسابداری یا کد سامان..."
                className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-700 bg-slate-950 text-slate-100"
              />
            </div>
            <ErpButton
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setSubView('group_wizard')}
              icon={<Layers className="h-3.5 w-3.5" />}
            >
              انتخاب و تجمیع چند کالا در کالای اصلی جدید
            </ErpButton>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60">
            <table className="w-full text-xs">
              <thead className="bg-slate-900 text-slate-300 border-b border-slate-800">
                <tr>
                  <th className="px-3 py-2.5 text-right font-bold">کالا اصلی / کد</th>
                  <th className="px-3 py-2.5 text-right font-bold">کد حسابداری ERP</th>
                  <th className="px-3 py-2.5 text-center font-bold">تعداد زیرکالا</th>
                  <th className="px-3 py-2.5 text-left font-bold">موجودی تجمیعی</th>
                  <th className="px-3 py-2.5 text-left font-bold">قیمت میانگین (ریال)</th>
                  <th className="px-3 py-2.5 text-left font-bold">ارزش تجمیعی (ریال)</th>
                  <th className="px-3 py-2.5 text-center font-bold">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {filteredParents.map((p) => {
                  const isOpen = expandedParents.has(p.parentItemId);
                  const parentObj = periodItems.find((i) => i.id === p.parentItemId);
                  const children = getSubItemsOf(periodItems, p.parentItemId);
                  return (
                    <React.Fragment key={p.parentItemId}>
                      <tr className="hover:bg-slate-900/80 transition">
                        <td className="px-3 py-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedParents((prev) => {
                                const next = new Set(prev);
                                if (next.has(p.parentItemId)) next.delete(p.parentItemId);
                                else next.add(p.parentItemId);
                                return next;
                              })
                            }
                            className="flex items-center gap-2 text-right font-bold text-slate-100 cursor-pointer"
                          >
                            {isOpen ? (
                              <ChevronDown className="h-4 w-4 text-emerald-400 shrink-0" />
                            ) : (
                              <ChevronLeft className="h-4 w-4 text-slate-400 shrink-0" />
                            )}
                            <span>{p.parentItemName}</span>
                            <span className="font-mono text-[11px] text-slate-400">
                              ({toPersianDigits(p.parentItemCode)})
                            </span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-normal">
                              {p.unit}
                            </span>
                          </button>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-300">
                          {p.controlAccountId ? toPersianDigits(p.controlAccountId) : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-md text-[11px] font-bold ${
                              p.hasSubItems
                                ? 'bg-sky-950/80 text-sky-300 border border-sky-800'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {toPersianDigits(p.subItemCount)} زیرکالا
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-left font-bold tabular-nums text-emerald-300">
                          {toPersianDigits(formatWithCommas(p.totalQty))} {p.unit}
                        </td>
                        <td className="px-3 py-2.5 text-left tabular-nums text-slate-200">
                          <div className="flex items-center justify-end gap-1.5">
                            <span>
                              {toPersianDigits(
                                formatWithCommas(
                                  p.weightedAvgUnitCostRial > 0
                                    ? p.weightedAvgUnitCostRial
                                    : Number(parentObj?.price || 0)
                                )
                              )}
                            </span>
                            {p.hasSubItems && (
                              <button
                                type="button"
                                onClick={() => handleRecalculateParentPrice(p.parentItemId)}
                                className="p-1 rounded-md text-amber-400 hover:bg-slate-800 cursor-pointer"
                                title="محاسبه مجدد قیمت خرید کالای اصلی از میانگین زیرکالاها"
                              >
                                <Calculator className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-left font-bold tabular-nums text-white">
                          {toPersianDigits(formatWithCommas(p.totalValueRial))}
                        </td>
                        <td className="px-3 py-2.5 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <ErpButton
                              type="button"
                              variant="primary"
                              size="sm"
                              onClick={() => openCreateSubItem(p.parentItemId)}
                              icon={<Plus className="h-3.5 w-3.5" />}
                            >
                              زیرکالا
                            </ErpButton>
                            {parentObj && (
                              <button
                                type="button"
                                onClick={() => quickOpenMergeIntoParent(parentObj)}
                                className="p-1.5 rounded-lg border border-slate-700 text-sky-400 hover:bg-slate-800 cursor-pointer"
                                title={
                                  p.hasSubItems
                                    ? 'ادغام در کالای اصلی دیگر (انتقال زیرکالاها و حذف این والد)'
                                    : 'افزودن به‌عنوان زیرکالا به یک کالای اصلی دیگر'
                                }
                              >
                                <ArrowLeftRight className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {isOpen && (
                        <tr className="bg-slate-900/50">
                          <td colSpan={7} className="px-4 py-3">
                            {p.breakdown.length === 0 && children.length === 0 ? (
                              <div className="text-xs text-slate-400 py-2">
                                هنوز زیرکالایی برای این کالا تعریف نشده است. می‌توانید با دکمه «زیرکالا» یا از بخش «تجمیع کالاها در کالای اصلی جدید» زیرکالاهای هم‌واحد را تعریف یا مجتمع کنید.
                              </div>
                            ) : (
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-bold text-slate-400 mb-2">
                                  تفکیک موجودی و زیرکالاهای «{p.parentItemName}» (واحد مشترک: {p.unit}):
                                </div>
                                <div className="grid grid-cols-1 gap-1.5">
                                  {p.breakdown.map((b) => {
                                    const subObj = periodItems.find((x) => x.id === b.itemId);
                                    const supName = b.supplierId ? supplierMap.get(b.supplierId) : null;
                                    const backupCount = subObj?.formulaBackupRefs?.length || 0;
                                    return (
                                      <div
                                        key={b.itemId}
                                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/90 px-3 py-2 text-[11px]"
                                      >
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span
                                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                              b.isLegacyParent
                                                ? 'bg-amber-950 text-amber-300 border border-amber-800'
                                                : 'bg-sky-950 text-sky-300 border border-sky-800'
                                            }`}
                                          >
                                            {b.isLegacyParent ? 'مانده قبلی' : 'زیرکالا'}
                                          </span>
                                          <strong className="text-slate-100">{b.itemName}</strong>
                                          <span className="font-mono text-slate-400">
                                            [{toPersianDigits(b.itemCode)}]
                                          </span>
                                          {subObj && !b.isLegacyParent && (
                                            <span className="text-slate-400">
                                              بسته: {subObj.purchaseUnit || subObj.packageType} (ضریب{' '}
                                              {toPersianDigits(subObj.purchaseConversionFactor || subObj.weightPerPackage || 1)}{' '}
                                              {b.unit})
                                            </span>
                                          )}
                                          {supName && (
                                            <span className="text-emerald-400">تأمین‌کننده: {supName}</span>
                                          )}
                                          {b.samanAccountingCode && (
                                            <span className="font-mono text-indigo-300">
                                              کد سامان: {toPersianDigits(b.samanAccountingCode)}
                                            </span>
                                          )}
                                          {backupCount > 0 && (
                                            <span className="px-1.5 py-0.5 rounded bg-emerald-950/80 border border-emerald-700/60 text-emerald-300 text-[10px]">
                                              پشتیبان {toPersianDigits(backupCount)} ردیف فرمول
                                            </span>
                                          )}
                                        </div>
                                        <div className="flex items-center gap-3">
                                          <span className="tabular-nums text-emerald-300 font-bold">
                                            {toPersianDigits(formatWithCommas(b.qty))} {b.unit}
                                          </span>
                                          <span className="tabular-nums text-slate-400">
                                            میانگین: {toPersianDigits(formatWithCommas(b.weightedAvgUnitCostRial || Number(subObj?.price || 0)))} ریال
                                          </span>
                                          <span className="tabular-nums font-bold text-white">
                                            ارزش: {toPersianDigits(formatWithCommas(b.valueRial))} ریال
                                          </span>
                                          {subObj && !b.isLegacyParent && (
                                            <div className="flex items-center gap-1">
                                              <button
                                                type="button"
                                                onClick={() => openEditSubItem(subObj)}
                                                className="p-1.5 rounded-lg text-sky-400 hover:bg-slate-800 cursor-pointer"
                                                title="ویرایش زیرکالا"
                                              >
                                                <Edit2 className="h-3.5 w-3.5" />
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => quickOpenDetach(subObj)}
                                                className="p-1.5 rounded-lg text-amber-400 hover:bg-slate-800 cursor-pointer"
                                                title="بازگشت از حالت زیرکالا به کالای مستقل (با بازیابی فرمول‌ها)"
                                              >
                                                <Undo2 className="h-3.5 w-3.5" />
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== VIEW 2: MULTI-ITEM GROUPING INTO NEW PARENT ITEM ==================== */}
      {subView === 'group_wizard' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left/Right Step 1: Select Same-Unit Items */}
          <div className="lg:col-span-6 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-black text-white">
                  ۱. انتخاب کالاها جهت تجمیع در یک کالای اصلی جدید
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  فقط کالاهای دارای <strong className="text-emerald-400">واحد سنجش اصلی یکسان</strong> امکان گروه‌بندی در یک کالای اصلی را دارند.
                </p>
              </div>
              {selectedGroupItemIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedGroupItemIds([])}
                  className="text-[11px] text-rose-400 hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  پاک کردن انتخاب ({toPersianDigits(selectedGroupItemIds.length)})
                </button>
              )}
            </div>

            {lockedGroupUnit && (
              <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/30 px-3 py-2 text-xs text-indigo-200 flex items-center justify-between">
                <span>
                  واحد اصلی قفل‌شده برای این تجمیع: <strong className="text-white">{lockedGroupUnit}</strong>
                </span>
                <span className="text-[11px] text-indigo-300">
                  مجموع زیرکالاهای نهایی: {toPersianDigits(resolvedGroupLeafSubItems.length)} مورد
                </span>
              </div>
            )}

            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={groupSearch}
                onChange={(e) => setGroupSearch(e.target.value)}
                placeholder="جستجو کالا برای افزودن به گروه..."
                className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-700 bg-slate-900 text-slate-100"
              />
            </div>

            <div className="max-h-[460px] overflow-y-auto space-y-1.5 pr-0.5">
              {groupEligibleList.map((it) => {
                const isSelected = selectedGroupItemIds.includes(it.id);
                const itemUnit = normalizePrimaryUnit(it.unit);
                const unitBlocked = Boolean(lockedGroupUnit && itemUnit !== lockedGroupUnit);
                const existingKids = getSubItemsOf(periodItems, it.id);
                const bal = balanceByItemId.get(`item:${it.id}`);
                return (
                  <button
                    key={it.id}
                    type="button"
                    disabled={unitBlocked}
                    onClick={() => toggleGroupItemSelection(it)}
                    className={`w-full text-right rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2 transition ${
                      isSelected
                        ? 'border-indigo-500 bg-indigo-950/40 text-white'
                        : unitBlocked
                          ? 'border-slate-800/60 bg-slate-950/30 text-slate-500 opacity-50 cursor-not-allowed'
                          : 'border-slate-800 bg-slate-900/60 hover:bg-slate-800/80 text-slate-200 cursor-pointer'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      {isSelected ? (
                        <CheckSquare className="h-4 w-4 text-indigo-400 shrink-0 mt-0.5" />
                      ) : (
                        <Square className="h-4 w-4 text-slate-500 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-bold truncate">
                          {it.name}{' '}
                          <span className="font-mono text-[10px] text-slate-400">
                            ({toPersianDigits(it.code)})
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400 mt-0.5">
                          <span>واحد اصلی: <strong className="text-slate-200">{itemUnit}</strong></span>
                          <span>قیمت: {toPersianDigits(formatWithCommas(Number(it.price || 0)))} ریال</span>
                          {bal && Number(bal.endingQty || 0) > 0 && (
                            <span className="text-emerald-400">
                              موجودی: {toPersianDigits(formatWithCommas(bal.endingQty))}
                            </span>
                          )}
                          {existingKids.length > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-800">
                              دارای {toPersianDigits(existingKids.length)} زیرکالا (منتقل و والد قبلی حذف می‌شود)
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    {unitBlocked && (
                      <span className="text-[10px] text-rose-400 shrink-0">واحد متفاوت</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step 2: New Parent Item Details Form */}
          <form
            onSubmit={handleExecuteMultiGroup}
            className="lg:col-span-6 rounded-2xl border border-slate-800 bg-slate-950/70 p-4 space-y-4"
          >
            <div>
              <h3 className="text-sm font-black text-white">
                ۲. مشخصات کالای اصلی جدید
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                کد سامان برای کالای اصلی نیاز نیست و کدهای سامان، بارکد، موجودی و سوابق هر زیرکالا بدون تغییر حفظ می‌شود. پشتیبان فرمول بهای تمام‌شده جهت بازگشت ذخیره می‌گردد.
              </p>
            </div>

            {selectedGroupItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-700 p-8 text-center text-xs text-slate-400">
                ابتدا از لیست سمت راست، کالاهای هم‌واحدی که می‌خواهید در یک کالای اصلی مجتمع شوند را انتخاب کنید.
              </div>
            ) : (
              <div className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-bold text-slate-200 mb-1">
                      عنوان کالای اصلی جدید *
                    </label>
                    <input
                      type="text"
                      required
                      value={grpParentTitle}
                      onChange={(e) => setGrpParentTitle(e.target.value)}
                      placeholder="مثلاً: آرد نول ۲۲٪"
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-700 bg-slate-900 text-white font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-200 mb-1">
                      کد داخلی کالا
                    </label>
                    <input
                      type="text"
                      value={grpParentCode}
                      onChange={(e) => setGrpParentCode(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-700 bg-slate-900 text-white font-mono"
                    />
                  </div>
                </div>

                {/* ERP Chart of Accounts Selector + Quick Account Creator */}
                {renderErpAccountSelector(grpAccountId, setGrpAccountId, 'group')}

                {/* Read-only Primary Unit & Auto-Calculated Purchase Price with Recalculate */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">
                      واحد سنجش اصلی (مشترک زیرکالاها — غیرقابل ویرایش)
                    </label>
                    <input
                      type="text"
                      readOnly
                      disabled
                      value={lockedGroupUnit}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-800 bg-slate-900/60 text-emerald-300 font-bold cursor-not-allowed"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-[11px] font-bold text-slate-300">
                        قیمت خرید میانگین (ریال — غیرقابل ویرایش)
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setGrpPriceOverrideNonce((n) => n + 1);
                          feedback.info('قیمت میانگین از روی زیرکالاهای انتخابی مجدداً محاسبه شد.');
                        }}
                        className="text-[10px] font-bold text-amber-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
                      >
                        <Calculator className="h-3 w-3" />
                        محاسبه مجدد
                      </button>
                    </div>
                    <input
                      type="text"
                      readOnly
                      disabled
                      value={`${toPersianDigits(formatWithCommas(computedGroupAvgPrice.priceRial))} ریال (${
                        computedGroupAvgPrice.basis === 'weighted_stock' ? 'میانگین موزون موجودی' : 'میانگین ساده زیرکالاها'
                      })`}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-800 bg-slate-900/60 text-amber-300 font-bold cursor-not-allowed"
                    />
                  </div>
                </div>

                {/* Defaults from Sub-Item #1: Reorder Threshold, Waste %, Recipe Unit, Recipe Factor */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">
                      حد هشدار کمبود
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={grpReorderThreshold}
                      onChange={(e) => setGrpReorderThreshold(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-700 bg-slate-900 text-white tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">
                      ضریب پرت استاندارد (%)
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      value={grpStandardWastePercent}
                      onChange={(e) => setGrpStandardWastePercent(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-700 bg-slate-900 text-white tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">
                      واحد مصرف در دستور
                    </label>
                    <select
                      value={grpRecipeUnit}
                      onChange={(e) => setGrpRecipeUnit(e.target.value as ItemRecipeConsumptionUnit)}
                      className="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-700 bg-slate-900 text-white"
                    >
                      {RECIPE_UNIT_OPTIONS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">
                      ضریب مصرف
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0.0001"
                      value={grpRecipeFactor}
                      onChange={(e) => setGrpRecipeFactor(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded-xl border border-slate-700 bg-slate-900 text-white tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">
                    مشخصات فنی (اختیاری)
                  </label>
                  <textarea
                    rows={2}
                    value={grpTechnicalSpecs}
                    onChange={(e) => setGrpTechnicalSpecs(e.target.value)}
                    placeholder="مشخصات فنی، استاندارد کیفیت یا توضیحات تخصصی کالای اصلی..."
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-700 bg-slate-900 text-white"
                  />
                </div>

                <div className="rounded-xl border border-emerald-800/60 bg-emerald-950/25 p-3 text-[11px] text-emerald-200 space-y-1">
                  <div className="font-bold">خلاصه عملیات تجمیع:</div>
                  <div>
                    • تعداد <strong>{toPersianDigits(resolvedGroupLeafSubItems.length)} زیرکالا</strong> با واحد مشترک{' '}
                    <strong>{lockedGroupUnit}</strong> بدون تغییر کد سامان، بارکد، موجودی و سابقه خرید زیر «{grpParentTitle || 'کالای اصلی جدید'}» قرار می‌گیرند.
                  </div>
                  <div>
                    • ارجاع فرمول‌های بهای تمام‌شده خودکار به کالای اصلی جدید منتقل و نسخه پشتیبان برای بازگشت روی هر زیرکالا ذخیره می‌شود.
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <ErpButton
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={grpBusy}
                    icon={<CheckCircle2 className="h-4 w-4" />}
                  >
                    {grpBusy
                      ? 'در حال تجمیع و ایجاد کالای اصلی...'
                      : `ایجاد کالای اصلی جدید و تجمیع ${toPersianDigits(resolvedGroupLeafSubItems.length)} زیرکالا`}
                  </ErpButton>
                </div>
              </div>
            )}
          </form>
        </div>
      )}

      {/* ==================== VIEW 3: CONVERSION, PARENT-MERGE & FORMULA ROLLBACK ==================== */}
      {subView === 'conversion' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4 space-y-4">
            <div>
              <h3 className="text-sm font-black text-white">
                ادغام کالای اصلی در کالای اصلی دیگر، تبدیل به زیرکالا یا بازگشت زیرکالا به حالت مستقل
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                امکان افزودن یک کالا یا یک کالای اصلیِ دارای زیرکالا به کالای اصلی هم‌واحد دیگر (با انتقال زیرکالاها و حذف کالای اصلی قبلی) و همچنین بازگشت زیرکالا به حالت مستقل با بازیابی خودکار فرمول‌های بهای تمام‌شده.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">نوع عملیات *</label>
                <select
                  value={convMode}
                  onChange={(e) => {
                    setConvMode(e.target.value as ItemConversionMode);
                    setConvItemId('');
                    setConvTargetParentId('');
                  }}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-700 bg-slate-900 text-slate-100"
                >
                  <option value="to_sub_item">افزودن / ادغام کالا یا کالای اصلی ← در کالای اصلی مقصد</option>
                  <option value="to_standalone">بازگشت زیرکالا ← کالای مستقل (با بازیابی فرمول‌ها)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-300 mb-1">انتخاب کالا *</label>
                <SearchableSelect
                  variant="dark"
                  value={convItemId}
                  onChange={(val) => {
                    setConvItemId(val);
                    setConvTargetParentId('');
                  }}
                  placeholder="-- انتخاب کالا --"
                  searchPlaceholder="جستجوی نام یا کد کالا..."
                  options={[
                    { value: '', label: '-- انتخاب کالا --' },
                    ...periodItems
                      .filter((i) => (convMode === 'to_sub_item' ? !isSubItem(i) : isSubItem(i)))
                      .map((i) => {
                        const kidCount = getSubItemsOf(periodItems, i.id).length;
                        return {
                          value: i.id,
                          label: `${i.name} (${toPersianDigits(i.code)}) — ${normalizePrimaryUnit(i.unit)}${kidCount > 0 ? ` [${toPersianDigits(kidCount)} زیرکالا]` : ''}`,
                          searchText: `${i.name} ${i.code}`,
                        };
                      }),
                  ]}
                />
              </div>

              {convMode === 'to_sub_item' && (
                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">
                    کالای اصلی مقصد (فقط هم‌واحد) *
                  </label>
                  <SearchableSelect
                    variant="dark"
                    value={convTargetParentId}
                    onChange={setConvTargetParentId}
                    placeholder="-- انتخاب کالای اصلی مقصد --"
                    searchPlaceholder="جستجوی نام یا کد کالای اصلی..."
                    options={[
                      { value: '', label: '-- انتخاب کالای اصلی مقصد --' },
                      ...parentEligibleItems
                        .filter((p) => {
                          if (p.id === convItemId) return false;
                          if (selectedConvItem && normalizePrimaryUnit(p.unit) !== normalizePrimaryUnit(selectedConvItem.unit)) {
                            return false;
                          }
                          return true;
                        })
                        .map((p) => {
                          const kidCount = getSubItemsOf(periodItems, p.id).length;
                          return {
                            value: p.id,
                            label: `${p.name} (${toPersianDigits(p.code)}) — ${normalizePrimaryUnit(p.unit)}${kidCount > 0 ? ` (${toPersianDigits(kidCount)} زیرکالا)` : ''}`,
                            searchText: `${p.name} ${p.code}`,
                          };
                        }),
                    ]}
                  />
                </div>
              )}
            </div>

            {/* Live Impact Preview */}
            {conversionImpact && (
              <div className="rounded-xl border border-slate-700 bg-slate-900/90 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-black text-sky-300 flex items-center gap-1.5">
                    <Layers className="h-4 w-4" />
                    پیش‌نمایش اثر عملیات روی بخش‌های سیستم
                  </h4>
                  <span className="text-[11px] text-slate-400">
                    واحد اصلی: {normalizePrimaryUnit(conversionImpact.item.unit)} | کد سامان:{' '}
                    {conversionImpact.hasSamanCode ? toPersianDigits(conversionImpact.item.samanAccountingCode || '') : 'ندارد'}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-2.5">
                    <div className="text-[10px] text-slate-400">
                      {convMode === 'to_standalone' ? 'فرمول‌های قابل بازیابی' : 'فرمول‌های متصل'}
                    </div>
                    <div className="font-black text-amber-300 mt-0.5">
                      {toPersianDigits(
                        convMode === 'to_standalone'
                          ? (conversionImpact.item.formulaBackupRefs || []).length
                          : conversionImpact.affectedFormulas.length
                      )}{' '}
                      ردیف
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-2.5">
                    <div className="text-[10px] text-slate-400">سوابق خرید حفظ‌شده</div>
                    <div className="font-black text-emerald-300 mt-0.5">
                      {toPersianDigits(conversionImpact.affectedPurchaseInvoiceCount)} سند
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-2.5">
                    <div className="text-[10px] text-slate-400">ردیف‌های انبارگردانی</div>
                    <div className="font-black text-sky-300 mt-0.5">
                      {toPersianDigits(conversionImpact.affectedStockCountRows)} ردیف
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-2.5">
                    <div className="text-[10px] text-slate-400">موجودی فعلی (حفظ‌شده)</div>
                    <div className="font-black text-white mt-0.5 tabular-nums">
                      {toPersianDigits(formatWithCommas(conversionImpact.currentStockQty))} {conversionImpact.item.unit}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 border border-slate-800 p-2.5">
                    <div className="text-[10px] text-slate-400">زیرکالاهای فعلی</div>
                    <div className="font-black text-rose-300 mt-0.5">
                      {toPersianDigits(conversionImpact.existingSubItems.length)} زیرکالا
                    </div>
                  </div>
                </div>

                {conversionImpact.blockingReasons.length > 0 && (
                  <div className="rounded-xl bg-rose-950/60 border border-rose-800 p-3 text-xs text-rose-200 space-y-1">
                    {conversionImpact.blockingReasons.map((r, i) => (
                      <div key={i} className="flex items-center gap-1.5">
                        <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
                        <span>{r}</span>
                      </div>
                    ))}
                  </div>
                )}

                {conversionImpact.warnings.length > 0 && (
                  <div className="rounded-xl bg-amber-950/40 border border-amber-800/70 p-3 text-xs text-amber-200 space-y-1">
                    {conversionImpact.warnings.map((w, i) => (
                      <div key={i}>• {w}</div>
                    ))}
                  </div>
                )}

                {convMode === 'to_standalone' && (conversionImpact.item.formulaBackupRefs || []).length > 0 && (
                  <div className="rounded-xl bg-emerald-950/40 border border-emerald-700/60 p-3 text-xs text-emerald-200">
                    • این زیرکالا دارای پشتیبان{' '}
                    <strong>{toPersianDigits((conversionImpact.item.formulaBackupRefs || []).length)} ردیف فرمول</strong> است؛ پس از بازگشت به حالت مستقل، ارجاع آن فرمول‌ها خودکار به این کالا بازگردانده می‌شود.
                  </div>
                )}

                {conversionImpact.blockingReasons.length === 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {conversionImpact.requiresStrategyChoice && (
                      <div>
                        <label className="block text-xs font-bold text-slate-300 mb-1">
                          نحوه برخورد با فرمول‌ها / سوابق *
                        </label>
                        <select
                          value={convStrategy}
                          onChange={(e) => setConvStrategy(e.target.value as any)}
                          className="w-full px-3 py-2 text-xs rounded-xl border border-slate-700 bg-slate-950 text-slate-100"
                        >
                          {convMode === 'to_sub_item' ? (
                            <>
                              <option value="repoint_formulas_to_parent">
                                انتقال ارجاع فرمول‌ها به کالای اصلی مقصد + ذخیره پشتیبان بازگشت
                              </option>
                              <option value="keep_history_on_self">
                                حفظ کامل سوابق روی خود زیرکالا بدون تغییر دستی فرمول
                              </option>
                            </>
                          ) : (
                            <>
                              <option value="keep_history_on_self">
                                بازیابی خودکار فرمول‌های پشتیبان + حفظ کامل سوابق خرید و انبار
                              </option>
                              <option value="transfer_stock_to_target">
                                استقلال کالا با ثبت یادداشت در ممیزی
                              </option>
                            </>
                          )}
                        </select>
                      </div>
                    )}
                    <div className={conversionImpact.requiresStrategyChoice ? '' : 'md:col-span-2'}>
                      <label className="block text-xs font-bold text-slate-300 mb-1">توضیحات ممیزی</label>
                      <input
                        type="text"
                        value={convNotes}
                        onChange={(e) => setConvNotes(e.target.value)}
                        placeholder="علت انتقال، ادغام یا بازگشت جهت ثبت در سابقه..."
                        className="w-full px-3 py-2 text-xs rounded-xl border border-slate-700 bg-slate-950 text-slate-100"
                      />
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <ErpButton
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={convBusy || conversionImpact.blockingReasons.length > 0}
                    onClick={handleExecuteConversion}
                    icon={<CheckCircle2 className="h-4 w-4" />}
                  >
                    {convBusy
                      ? 'در حال اجرا...'
                      : convMode === 'to_sub_item' && conversionImpact.existingSubItems.length > 0
                        ? 'تأیید انتقال زیرکالاها و حذف کالای اصلی قبلی'
                        : convMode === 'to_standalone'
                          ? 'تأیید بازگشت به کالای مستقل و بازیابی فرمول‌ها'
                          : 'تأیید و اجرای تبدیل ایمن کالا'}
                  </ErpButton>
                </div>
              </div>
            )}
          </div>

          {/* Audit Trail Table */}
          <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
            <h4 className="text-xs font-black text-slate-200 flex items-center gap-1.5">
              <History className="h-4 w-4 text-sky-400" />
              سابقه تبدیل و ادغام کالاها (کاربر، زمان و جزئیات اثر)
            </h4>
            {combinedConversionAudits.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center">
                هنوز تبدیلی در این دوره مالی ثبت نشده است.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-900 text-slate-400">
                    <tr>
                      <th className="px-3 py-2 text-right">کالا</th>
                      <th className="px-3 py-2 text-right">نوع عملیات</th>
                      <th className="px-3 py-2 text-right">خلاصه اثر و توضیحات</th>
                      <th className="px-3 py-2 text-right">کاربر</th>
                      <th className="px-3 py-2 text-left">زمان</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {combinedConversionAudits.map((a) => (
                      <tr key={a.id}>
                        <td className="px-3 py-2 font-bold text-slate-100">
                          {a.itemName} ({toPersianDigits(a.itemCode)})
                        </td>
                        <td className="px-3 py-2">
                          {a.mode === 'to_sub_item' ? 'تجمیع / تبدیل به زیرکالا' : 'بازگشت به کالای مستقل'}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-slate-400">
                          <div>
                            فرمول: {toPersianDigits(a.impactSummary?.affectedFormulaCount || 0)} | زیرکالا:{' '}
                            {toPersianDigits(a.impactSummary?.affectedSubItemCount || 0)} | خرید:{' '}
                            {toPersianDigits(a.impactSummary?.affectedPurchaseCount || 0)}
                          </div>
                          {a.notes && <div className="text-slate-300 mt-0.5">{a.notes}</div>}
                        </td>
                        <td className="px-3 py-2 text-emerald-300">{a.performedBy}</td>
                        <td className="px-3 py-2 text-left font-mono text-[11px] text-slate-400">
                          {new Date(a.performedAt).toLocaleString('fa-IR')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Sub-Item Create / Edit Modal (with Auto-Promotion Wrapper Parent creation when adding to standalone item) */}
      {showSubItemModal && (
        <UnifiedModal
          isOpen={showSubItemModal}
          onClose={() => setShowSubItemModal(false)}
          title={
            editingSubItem
              ? 'ویرایش زیرکالا'
              : willAutoPromoteNewParent
                ? 'ساخت کالای اصلی جدید + اتصال کالای فعلی و زیرکالای جدید'
                : 'تعریف زیرکالا (قابل خرید، شمارش و اتصال به سامان)'
          }
          size="lg"
        >
          <form onSubmit={handleSaveSubItem} className="space-y-4 text-right" dir="rtl">
            {willAutoPromoteNewParent && selectedSubTarget && (
              <div className="rounded-2xl border border-emerald-300 dark:border-emerald-700/60 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 space-y-3 text-xs">
                <div className="flex items-start gap-2 text-emerald-900 dark:text-emerald-200 leading-6">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-1" />
                  <div>
                    <strong>ساخت خودکار کالای اصلی جدید (بدون تغییر سوابق قبلی):</strong>{' '}
                    کالای فعلی <strong>«{selectedSubTarget.name}»</strong> با حفظ کد سامان، بارکد، موجودی و خریدها به‌عنوان{' '}
                    <strong>زیرکالای اول</strong> و زیرکالای جدید به‌عنوان <strong>زیرکالای دوم</strong> زیر کالای اصلی جدید قرار می‌گیرند. کالای اصلی نیازی به کد سامان ندارد و پشتیبان فرمول‌ها برای بازگشت ذخیره می‌شود.
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <div className="md:col-span-2">
                    <label className="block text-[11px] font-bold text-emerald-900 dark:text-emerald-200 mb-1">
                      عنوان کالای اصلی جدید *
                    </label>
                    <input
                      type="text"
                      required
                      value={wrapperParentTitle}
                      onChange={(e) => setWrapperParentTitle(e.target.value)}
                      placeholder="مثلاً: آرد نول ۲۲٪"
                      className="w-full px-3 py-2 text-xs rounded-xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-950 font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-emerald-900 dark:text-emerald-200 mb-1">
                      کد داخلی کالای اصلی
                    </label>
                    <input
                      type="text"
                      value={wrapperParentCode}
                      onChange={(e) => setWrapperParentCode(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-950 font-mono"
                    />
                  </div>
                </div>

                {renderErpAccountSelector(wrapperParentAccountId, setWrapperParentAccountId, 'wrapper')}

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold mb-1">حد هشدار کمبود</label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={wrapperReorderThreshold}
                      onChange={(e) => setWrapperReorderThreshold(e.target.value)}
                      className="w-full px-2 py-1.5 text-xs rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-950 tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold mb-1">ضریب پرت (%)</label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      value={wrapperWastePercent}
                      onChange={(e) => setWrapperWastePercent(e.target.value)}
                      className="w-full px-2 py-1.5 text-xs rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-950 tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold mb-1">واحد مصرف دستور</label>
                    <select
                      value={wrapperRecipeUnit}
                      onChange={(e) => setWrapperRecipeUnit(e.target.value as ItemRecipeConsumptionUnit)}
                      className="w-full px-2 py-1.5 text-xs rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-950"
                    >
                      {RECIPE_UNIT_OPTIONS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold mb-1">ضریب مصرف</label>
                    <input
                      type="number"
                      step="any"
                      min="0.0001"
                      value={wrapperRecipeFactor}
                      onChange={(e) => setWrapperRecipeFactor(e.target.value)}
                      className="w-full px-2 py-1.5 text-xs rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-950 tabular-nums"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] font-bold mb-1">مشخصات فنی کالای اصلی (اختیاری)</label>
                  <input
                    type="text"
                    value={wrapperTechnicalSpecs}
                    onChange={(e) => setWrapperTechnicalSpecs(e.target.value)}
                    placeholder="مشخصات فنی اختیاری..."
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-950"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  {willAutoPromoteNewParent
                    ? 'کالای فعلی (تبدیل خودکار به زیرکالای اول بدون تغییر سوابق) *'
                    : 'کالای اصلی (مرجع فرمول و حساب کنترل) *'}
                </label>
                <SearchableSelect
                  value={subParentId}
                  onChange={(val) => {
                    setSubParentId(val);
                    const picked = periodItems.find((p) => p.id === val);
                    if (picked) setSubUnit(normalizePrimaryUnit(picked.unit));
                  }}
                  placeholder="-- انتخاب کالای اصلی --"
                  searchPlaceholder="جستجوی نام یا کد کالای اصلی..."
                  options={[
                    { value: '', label: '-- انتخاب کالای اصلی --' },
                    ...parentEligibleItems.map((p) => ({
                      value: p.id,
                      label: `${p.name} (${toPersianDigits(p.code)}) — واحد اصلی: ${normalizePrimaryUnit(p.unit)}`,
                      searchText: `${p.name} ${p.code}`,
                    })),
                  ]}
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  نام زیرکالا (مثلاً: آرد نول ۲۲٪ شرکت الف، کیسه ۲۵ کیلویی) *
                </label>
                <input
                  type="text"
                  required
                  value={subName}
                  onChange={(e) => setSubName(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  کد داخلی زیرکالا *
                </label>
                <input
                  type="text"
                  value={subCode}
                  onChange={(e) => setSubCode(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-indigo-700 dark:text-indigo-300 mb-1">
                  کد حسابداری سامان زیرکالا (جهت نگاشت خرید)
                </label>
                <input
                  type="text"
                  value={subSamanCode}
                  onChange={(e) => setSubSamanCode(e.target.value)}
                  placeholder="کد تفصیلی / حسابداری در سامان..."
                  className="w-full px-3 py-2 text-xs rounded-xl border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  تأمین‌کننده پیش‌فرض
                </label>
                <SearchableSelect
                  value={subSupplierId}
                  onChange={setSubSupplierId}
                  placeholder="-- انتخاب تأمین‌کننده --"
                  searchPlaceholder="جستجوی نام تأمین‌کننده..."
                  options={[
                    { value: '', label: '-- انتخاب تأمین‌کننده --' },
                    ...periodSuppliers.map((s) => ({
                      value: s.id,
                      label: s.name,
                    })),
                  ]}
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  بارکد زیرکالا
                </label>
                <input
                  type="text"
                  value={subBarcode}
                  onChange={(e) => setSubBarcode(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  واحد اصلی مشترک (هم‌واحد با کالای اصلی — غیرقابل ویرایش)
                </label>
                <input
                  type="text"
                  readOnly
                  disabled
                  value={selectedSubTarget ? normalizePrimaryUnit(selectedSubTarget.unit) : subUnit}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-800 bg-slate-100 dark:bg-slate-900/60 text-emerald-700 dark:text-emerald-300 font-bold cursor-not-allowed"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    واحد بسته / خرید
                  </label>
                  <input
                    type="text"
                    value={subPurchaseUnit}
                    onChange={(e) => setSubPurchaseUnit(e.target.value)}
                    placeholder="کیسه / کارتن"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    ضریب تبدیل (وزن بسته)
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    value={subConvFactor}
                    onChange={(e) => setSubConvFactor(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  کد حسابداری داخلی ERP زیرکالا
                </label>
                <input
                  type="text"
                  value={subAccountId}
                  onChange={(e) => setSubAccountId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  قیمت خرید راهنما (ریال)
                </label>
                <RialInput
                  value={subPrice}
                  onRawChange={setSubPrice}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <ErpButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowSubItemModal(false)}
              >
                انصراف
              </ErpButton>
              <ErpButton type="submit" variant="primary" size="sm" icon={<Save className="h-4 w-4" />}>
                {editingSubItem ? 'ذخیره تغییرات زیرکالا' : 'ثبت زیرکالا'}
              </ErpButton>
            </div>
          </form>
        </UnifiedModal>
      )}
    </div>
  );
};

export default ItemHierarchyAndConversionPanel;
