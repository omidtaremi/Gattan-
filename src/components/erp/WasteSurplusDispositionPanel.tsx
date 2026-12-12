/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Daily Waste, Surplus, Sales Returns & Accidental Production Waste Disposition Panel.
 * Mounted inside «مازاد و ضایعات روزانه» (`DailyWasteSurplusManagement.tsx`).
 *
 * Features:
 * - Pending Disposition Queue for End-of-Day Surplus, POS Sales Returns (`customer_return_waste`),
 *   and Accidental In-Production Waste (`accidental_production_waste`)
 * - Strictly enforces per-product allowed dispositions & conversion factors from
 *   «استاندارد ضریب تبدیل به ضایعات» (`db.wasteConversionStandards`)
 * - Full support for:
 *   1) حذف به صورت ضایعات با قابلیت فروش -> Warehouse conversion transfer using standard conversion factor (Option B full cost transfer)
 *   2) حذف به صورت ضایعات بدون فروش -> Inventory issue + GL Waste Expense voucher (with full Reversal & Edit)
 *   3) تبدیل به محصول دیگر -> Destination product & user-entered quantity + Warehouse conversion transfer (Option B)
 *   4) بازگشت قابل‌استفاده به انبار / کسری تولید
 * - Full Ledger Table with «برگشت سند و اصلاح» (Reversal) + Expandable Daily Tree Report (CSV + Print)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ClipboardCheck,
  Download,
  Layers,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { AppDatabase, EndOfDaySurplusRecord, WasteConversionStandardRule } from '../../types';
import {
  WASTE_SURPLUS_CATEGORY_LABELS_FA,
  WASTE_SURPLUS_DISPOSITION_LABELS_FA,
  type AccWasteSurplusEntry,
  type WasteSurplusCategory,
  type WasteSurplusDisposition,
} from '../../shared/erpOperations';
import {
  GENERAL_WAREHOUSE_ID,
  GENERAL_WAREHOUSE_NAME,
  type DailyWasteSurplusDayRow,
} from '../../shared/erpSuite';
import {
  approveWasteSurplusApi,
  createWasteSurplusApi,
  fetchWasteSurplusData,
  reverseWasteSurplusApi,
} from '../../services/erpOperationsService';
import { fetchDailyWasteSurplusTree } from '../../services/erpSuiteService';
import {
  downloadCSV,
  formatWithCommas,
  getTodayJalali,
  printElement,
  toPersianDigits,
} from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

const ALL_DISPOSITIONS: WasteSurplusDisposition[] = [
  'dispose_sellable_waste',
  'dispose_waste',
  'convert_to_product',
  'restock_usable',
  'shortage_writeoff',
];

function getAllowedDispositionsForRule(
  rule?: WasteConversionStandardRule | null
): WasteSurplusDisposition[] {
  if (!rule) return ALL_DISPOSITIONS;
  const list: WasteSurplusDisposition[] = [];
  if (rule.allowDisposeSellable) list.push('dispose_sellable_waste');
  if (rule.allowDisposeUnsellable) list.push('dispose_waste');
  if (rule.allowConvertToProduct) list.push('convert_to_product');
  if (rule.allowRestockUsable !== false) list.push('restock_usable');
  return list.length > 0 ? list : ALL_DISPOSITIONS;
}

function pickDefaultDisposition(
  cat: WasteSurplusCategory,
  rule?: WasteConversionStandardRule | null
): WasteSurplusDisposition {
  const allowed = getAllowedDispositionsForRule(rule);
  let preferred: WasteSurplusDisposition;
  if (cat === 'production_shortage') {
    preferred = 'shortage_writeoff';
  } else if (cat === 'eod_surplus' || cat === 'return_to_production') {
    preferred = rule?.allowDisposeSellable ? 'dispose_sellable_waste' : 'restock_usable';
  } else {
    preferred = rule?.allowDisposeSellable ? 'dispose_sellable_waste' : 'dispose_waste';
  }
  if (allowed.includes(preferred)) return preferred;
  return allowed[0] || 'dispose_waste';
}

interface Props {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activeBranchId: string;
  activePeriodId: string;
  currentUserName?: string;
  canApprove: boolean;
  onNavigateToStandards?: () => void;
}

interface RowDraft {
  category: WasteSurplusCategory;
  disposition: WasteSurplusDisposition;
  warehouseId: string;
  unitCostRial: number;
  reason: string;
  targetItemKind: 'product' | 'item';
  targetItemId: string;
  targetWarehouseId: string;
  targetQtyInput: string;
}

export const WasteSurplusDispositionPanel: React.FC<Props> = ({
  db,
  onUpdateDb,
  activeBranchId,
  activePeriodId,
  currentUserName,
  canApprove,
  onNavigateToStandards,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  // Server ledger + daily tree
  const [wasteEntries, setWasteEntries] = useState<AccWasteSurplusEntry[]>([]);
  const [wasteRecon, setWasteRecon] = useState<any>(null);
  const [dailyTree, setDailyTree] = useState<DailyWasteSurplusDayRow[]>([]);
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());
  const [treeDateFrom, setTreeDateFrom] = useState('');
  const [treeDateTo, setTreeDateTo] = useState('');
  const [treeCategoryFilter, setTreeCategoryFilter] = useState('');
  const [treeOnlyApproved, setTreeOnlyApproved] = useState(false);

  // Disposition queue UI state
  const [showDisposedHistory, setShowDisposedHistory] = useState(false);
  const [selectedEodIds, setSelectedEodIds] = useState<Set<string>>(new Set());
  const [rowDrafts, setRowDrafts] = useState<Record<string, RowDraft>>({});
  const [autoApproveOnDispose, setAutoApproveOnDispose] = useState<boolean>(canApprove);

  // Reversal Modal state
  const [reverseTarget, setReverseTarget] = useState<AccWasteSurplusEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // Direct manual entry form state
  const [showManualForm, setShowManualForm] = useState(false);
  const [wsCategory, setWsCategory] = useState<WasteSurplusCategory>('accidental_production_waste');
  const [wsDisposition, setWsDisposition] = useState<WasteSurplusDisposition>('dispose_waste');
  const [wsItemId, setWsItemId] = useState('');
  const [wsWarehouseId, setWsWarehouseId] = useState(GENERAL_WAREHOUSE_ID);
  const [wsQty, setWsQty] = useState('1');
  const [wsUnitCost, setWsUnitCost] = useState('0');
  const [wsDate, setWsDate] = useState(getTodayJalali());
  const [wsDept, setWsDept] = useState('');
  const [wsReason, setWsReason] = useState('');
  const [wsTargetKind, setWsTargetKind] = useState<'product' | 'item'>('product');
  const [wsTargetId, setWsTargetId] = useState('');
  const [wsTargetWarehouseId, setWsTargetWarehouseId] = useState(GENERAL_WAREHOUSE_ID);
  const [wsTargetQty, setWsTargetQty] = useState('');

  // Active period master data
  const periodProducts = useMemo(
    () =>
      (db.products || [])
        .filter((p) => !p.periodId || p.periodId === activePeriodId)
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'fa')),
    [db.products, activePeriodId]
  );

  const periodItems = useMemo(
    () =>
      (db.items || [])
        .filter((it) => !it.periodId || it.periodId === activePeriodId)
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'fa')),
    [db.items, activePeriodId]
  );

  const productsById = useMemo(() => {
    const map = new Map<string, (typeof periodProducts)[number]>();
    for (const p of periodProducts) map.set(p.id, p);
    for (const p of db.products || []) {
      if (!map.has(p.id)) map.set(p.id, p);
    }
    return map;
  }, [periodProducts, db.products]);

  const itemsById = useMemo(() => {
    const map = new Map<string, (typeof periodItems)[number]>();
    for (const it of periodItems) map.set(it.id, it);
    for (const it of db.items || []) {
      if (!map.has(it.id)) map.set(it.id, it);
    }
    return map;
  }, [periodItems, db.items]);

  const conversionRulesByProductId = useMemo(() => {
    const map = new Map<string, WasteConversionStandardRule>();
    for (const r of db.wasteConversionStandards || []) {
      if (!r || (r.periodId && r.periodId !== activePeriodId)) continue;
      map.set(r.sourceProductId, r);
    }
    return map;
  }, [db.wasteConversionStandards, activePeriodId]);

  const warehouses = useMemo(() => {
    const raw = (db.warehouses || []).filter((w) => !w.periodId || w.periodId === activePeriodId);
    const hasGeneral = raw.some((w) => String(w.id) === GENERAL_WAREHOUSE_ID || String(w.code) === '0');
    const list = raw.map((w) => ({ id: w.id, name: w.name }));
    if (!hasGeneral) {
      list.unshift({ id: GENERAL_WAREHOUSE_ID, name: GENERAL_WAREHOUSE_NAME });
    }
    return list;
  }, [db.warehouses, activePeriodId]);

  const resolveProductUnitCost = useCallback(
    (productId: string, fallbackRecCost?: number): number => {
      if (fallbackRecCost && fallbackRecCost > 0) return Math.round(fallbackRecCost);
      const p = productsById.get(productId);
      if (!p) return 0;
      const cogs = Number(p.cogsPrice || 0);
      if (cogs > 0) return Math.round(cogs);
      const purchase = Number(p.purchaseCost || 0);
      if (purchase > 0) return Math.round(purchase);
      const sale = Number(p.approvedPrice || p.salePrice || 0);
      return sale > 0 ? Math.round(sale) : 0;
    },
    [productsById]
  );

  // Period queue records (EOD surplus + POS returns + Accidental production waste)
  const periodEodRecords = useMemo(
    () =>
      (db.endOfDaySurplusRecords || [])
        .filter((r) => (!r.periodId || r.periodId === activePeriodId) && r.status !== 'rejected')
        .sort((a, b) => `${b.productionDate}|${b.recordedAt}`.localeCompare(`${a.productionDate}|${a.recordedAt}`)),
    [db.endOfDaySurplusRecords, activePeriodId]
  );

  const pendingEodRecords = useMemo(
    () => periodEodRecords.filter((r) => r.dispositionStatus !== 'disposed'),
    [periodEodRecords]
  );

  const disposedEodRecords = useMemo(
    () => periodEodRecords.filter((r) => r.dispositionStatus === 'disposed'),
    [periodEodRecords]
  );

  const getRowDraft = useCallback(
    (rec: EndOfDaySurplusRecord): RowDraft => {
      const existing = rowDrafts[rec.id];
      if (existing) return existing;
      const rule = conversionRulesByProductId.get(rec.productId);
      const defaultCat: WasteSurplusCategory =
        rec.wasteSurplusCategory ||
        (rec.sourceType === 'pos_return'
          ? 'customer_return_waste'
          : rec.sourceType === 'accidental_production_waste'
            ? 'accidental_production_waste'
            : 'eod_surplus');
      const qty = Number(rec.approvedQty ?? rec.recordedQty ?? 0);
      const autoTargetQty =
        rule && rule.conversionFactor > 0 && qty > 0
          ? String(Number((qty * rule.conversionFactor).toFixed(4)))
          : '';
      return {
        category: defaultCat,
        disposition: rec.wasteSurplusDisposition || pickDefaultDisposition(defaultCat, rule),
        warehouseId: GENERAL_WAREHOUSE_ID,
        unitCostRial: resolveProductUnitCost(rec.productId, rec.unitCostRial),
        reason:
          rec.notes?.trim() ||
          `تعیین تکلیف ${WASTE_SURPLUS_CATEGORY_LABELS_FA[defaultCat]} (${rec.productionDate})`,
        targetItemKind: rule?.defaultTargetKind || 'product',
        targetItemId: rule?.defaultTargetId || '',
        targetWarehouseId: rule?.defaultTargetWarehouseId || GENERAL_WAREHOUSE_ID,
        targetQtyInput: autoTargetQty,
      };
    },
    [rowDrafts, conversionRulesByProductId, resolveProductUnitCost]
  );

  const updateRowDraft = (rec: EndOfDaySurplusRecord, patch: Partial<RowDraft>) => {
    setRowDrafts((prev) => {
      const base = prev[rec.id] || getRowDraft(rec);
      const next = { ...base, ...patch };
      if (patch.disposition === 'dispose_sellable_waste') {
        const rule = conversionRulesByProductId.get(rec.productId);
        const qty = Number(rec.approvedQty ?? rec.recordedQty ?? 0);
        if (rule) {
          if (!next.targetItemId && rule.defaultTargetId) {
            next.targetItemKind = rule.defaultTargetKind || 'product';
            next.targetItemId = rule.defaultTargetId;
          }
          if (rule.defaultTargetWarehouseId) {
            next.targetWarehouseId = rule.defaultTargetWarehouseId;
          }
          if (rule.conversionFactor > 0 && qty > 0) {
            next.targetQtyInput = String(Number((qty * rule.conversionFactor).toFixed(4)));
          }
        }
      }
      return { ...prev, [rec.id]: next };
    });
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [wasteRes, treeRes] = await Promise.all([
        fetchWasteSurplusData(activePeriodId, activeBranchId).catch(() => null),
        fetchDailyWasteSurplusTree(
          activePeriodId,
          {
            dateFrom: treeDateFrom || undefined,
            dateTo: treeDateTo || undefined,
            category: (treeCategoryFilter as WasteSurplusCategory) || undefined,
            status: treeOnlyApproved ? 'approved' : undefined,
          },
          activeBranchId
        ).catch(() => null),
      ]);
      if (wasteRes?.ok) {
        setWasteEntries(wasteRes.entries || []);
        setWasteRecon(wasteRes.reconciliation || null);
      }
      if (treeRes?.ok && treeRes.report) {
        setDailyTree(treeRes.report.days || []);
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری دفتر مازاد و ضایعات');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, treeDateFrom, treeDateTo, treeCategoryFilter, treeOnlyApproved, feedback]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const resolveTargetObject = (kind: 'product' | 'item', id: string) => {
    if (!id) return null;
    if (kind === 'item') {
      const it = itemsById.get(id);
      if (!it) return null;
      return {
        kind: 'item' as const,
        id: it.id,
        code: String((it as any).code || it.id),
        name: it.name,
        unit: String((it as any).unit || (it as any).baseUnit || 'کیلوگرم'),
      };
    }
    const p = productsById.get(id);
    if (!p) return null;
    return {
      kind: 'product' as const,
      id: p.id,
      code: String(p.code || p.id),
      name: p.name,
      unit: String(p.unit || 'کیلوگرم'),
    };
  };

  // Dispose EOD / Returned / Accidental records
  const disposeRecords = async (
    targets: Array<{ rec: EndOfDaySurplusRecord; draft: RowDraft }>
  ) => {
    if (targets.length === 0) return;
    setBusy(true);
    try {
      const nowIso = new Date().toISOString();
      const updatedMap = new Map<
        string,
        {
          category: WasteSurplusCategory;
          disposition: WasteSurplusDisposition;
          entryId: string;
          docNo: string;
        }
      >();
      let okCount = 0;
      let approvedCount = 0;
      const errors: string[] = [];

      for (const { rec, draft } of targets) {
        const qty = Number(rec.approvedQty ?? rec.recordedQty ?? 0);
        if (qty <= 0) {
          errors.push(`${rec.productName}: مقدار نامعتبر است.`);
          continue;
        }
        const rule = conversionRulesByProductId.get(rec.productId);
        const allowed = getAllowedDispositionsForRule(rule);
        if (!allowed.includes(draft.disposition)) {
          errors.push(
            `${rec.productName}: وضعیت «${WASTE_SURPLUS_DISPOSITION_LABELS_FA[draft.disposition]}» در استاندارد تبدیل این محصول مجاز نیست.`
          );
          continue;
        }

        const isConversion =
          draft.disposition === 'dispose_sellable_waste' || draft.disposition === 'convert_to_product';
        let targetPayload: Record<string, unknown> = {};
        if (isConversion) {
          const targetObj = resolveTargetObject(draft.targetItemKind, draft.targetItemId);
          if (!targetObj) {
            errors.push(`${rec.productName}: انتخاب کالای/محصول مقصد الزامی است.`);
            continue;
          }
          let computedTargetQty = Number(draft.targetQtyInput || 0);
          let factor = 0;
          if (draft.disposition === 'dispose_sellable_waste') {
            if (!rule || rule.conversionFactor <= 0) {
              errors.push(
                `${rec.productName}: ابتدا ضریب تبدیل استاندارد این محصول را در تب «استاندارد ضریب تبدیل به ضایعات» ثبت کنید.`
              );
              continue;
            }
            factor = rule.conversionFactor;
            computedTargetQty = Number((qty * factor).toFixed(4));
          } else {
            if (computedTargetQty <= 0) {
              errors.push(`${rec.productName}: مقدار تبدیل‌شده به واحد کالای مقصد را وارد کنید.`);
              continue;
            }
            factor = Number((computedTargetQty / qty).toFixed(6));
          }
          targetPayload = {
            targetItemKind: targetObj.kind,
            targetItemId: targetObj.id,
            targetItemCode: targetObj.code,
            targetItemName: targetObj.name,
            targetWarehouseId: draft.targetWarehouseId || GENERAL_WAREHOUSE_ID,
            targetQty: computedTargetQty,
            targetUnit: targetObj.unit,
            conversionFactor: factor,
          };
        }

        try {
          const createRes = await createWasteSurplusApi(
            activePeriodId,
            {
              category: draft.category,
              disposition: draft.disposition,
              itemKind: 'product',
              itemId: rec.productId,
              itemCode: rec.productCode || rec.productId,
              itemName: rec.productName,
              warehouseId: draft.warehouseId || GENERAL_WAREHOUSE_ID,
              qty,
              unit: rec.unit || 'عدد',
              effectiveDate: rec.productionDate || rec.recordedDate || getTodayJalali(),
              departmentId: rec.departmentId || undefined,
              departmentName: rec.departmentName || undefined,
              reason:
                draft.reason.trim() ||
                `تعیین تکلیف ${WASTE_SURPLUS_CATEGORY_LABELS_FA[draft.category]} (${rec.productionDate})`,
              unitCostRial: Math.max(0, Number(draft.unitCostRial || 0)),
              sourceKey: `eod_surplus_disp:${activePeriodId}:${rec.id}:${Date.now()}`,
              ...targetPayload,
            },
            activeBranchId
          );

          let finalEntry = createRes.entry;
          if (autoApproveOnDispose && canApprove && finalEntry?.id && finalEntry.status !== 'approved' && !createRes.queuedOffline) {
            try {
              const appRes = await approveWasteSurplusApi(activePeriodId, finalEntry.id, activeBranchId);
              if (appRes?.entry) {
                finalEntry = appRes.entry;
                approvedCount++;
              }
            } catch (appErr: any) {
              errors.push(`${rec.productName} (تأیید خودکار): ${appErr?.message || 'خطا'}`);
            }
          }

          updatedMap.set(rec.id, {
            category: draft.category,
            disposition: draft.disposition,
            entryId: finalEntry?.id || rec.id,
            docNo: finalEntry?.docNo || 'ثبت‌شده',
          });
          okCount++;
        } catch (err: any) {
          errors.push(`${rec.productName}: ${err?.message || 'خطا در ثبت'}`);
        }
      }

      if (updatedMap.size > 0) {
        const nextEodList = (db.endOfDaySurplusRecords || []).map((r) => {
          const info = updatedMap.get(r.id);
          if (!info) return r;
          return {
            ...r,
            wasteSurplusCategory: info.category,
            wasteSurplusDisposition: info.disposition,
            dispositionStatus: 'disposed' as const,
            dispositionEntryId: info.entryId,
            dispositionDocNo: info.docNo,
            disposedAt: nowIso,
            disposedBy: currentUserName || 'کاربر سیستم',
          };
        });
        onUpdateDb({ ...db, endOfDaySurplusRecords: nextEodList });
        setSelectedEodIds((prev) => {
          const next = new Set(prev);
          updatedMap.forEach((_, id) => next.delete(id));
          return next;
        });
      }

      if (okCount > 0) {
        feedback.success(
          `${toPersianDigits(okCount)} قلم تعیین تکلیف و ثبت شد${
            approvedCount > 0 ? ` (${toPersianDigits(approvedCount)} سند/انتقال نهایی صادر گردید)` : ''
          }.`
        );
      }
      if (errors.length > 0) {
        feedback.error(errors.slice(0, 2).join(' | '));
      }
      await loadData();
    } finally {
      setBusy(false);
    }
  };

  const handleDisposeSingle = async (rec: EndOfDaySurplusRecord) => {
    await disposeRecords([{ rec, draft: getRowDraft(rec) }]);
  };

  const handleBatchDispose = async () => {
    const selected = pendingEodRecords.filter((r) => selectedEodIds.has(r.id));
    if (selected.length === 0) {
      feedback.error('لطفاً حداقل یک قلم را از فهرست انتخاب کنید.');
      return;
    }
    const targets = selected.map((rec) => ({ rec, draft: getRowDraft(rec) }));
    await disposeRecords(targets);
  };

  const manualRule = useMemo(
    () => (wsItemId ? conversionRulesByProductId.get(wsItemId) || null : null),
    [wsItemId, conversionRulesByProductId]
  );

  const manualAllowedDispositions = useMemo(
    () => getAllowedDispositionsForRule(manualRule),
    [manualRule]
  );

  const handleSelectManualProduct = (prodId: string) => {
    setWsItemId(prodId);
    const cost = resolveProductUnitCost(prodId);
    setWsUnitCost(String(cost));
    const rule = conversionRulesByProductId.get(prodId);
    const allowed = getAllowedDispositionsForRule(rule);
    const nextDisp = allowed.includes(wsDisposition) ? wsDisposition : allowed[0] || 'dispose_waste';
    setWsDisposition(nextDisp);
    if (rule) {
      if (rule.defaultTargetId) {
        setWsTargetKind(rule.defaultTargetKind || 'product');
        setWsTargetId(rule.defaultTargetId);
      }
      if (rule.defaultTargetWarehouseId) {
        setWsTargetWarehouseId(rule.defaultTargetWarehouseId);
      }
      const q = Number(wsQty || 0);
      if (rule.conversionFactor > 0 && q > 0) {
        setWsTargetQty(String(Number((q * rule.conversionFactor).toFixed(4))));
      }
    }
  };

  const handleCreateManualWaste = async () => {
    const prod = productsById.get(wsItemId);
    if (!prod) {
      feedback.error('لطفاً محصول را انتخاب کنید.');
      return;
    }
    if (!wsReason.trim()) {
      feedback.error('درج علت ثبت الزامی است.');
      return;
    }
    const qtyNum = Number(wsQty);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      feedback.error('مقدار باید عددی مثبت باشد.');
      return;
    }
    if (!manualAllowedDispositions.includes(wsDisposition)) {
      feedback.error('وضعیت تعیین تکلیف انتخاب‌شده در استاندارد این محصول مجاز نیست.');
      return;
    }

    const isConversion =
      wsDisposition === 'dispose_sellable_waste' || wsDisposition === 'convert_to_product';
    let targetPayload: Record<string, unknown> = {};
    if (isConversion) {
      const targetObj = resolveTargetObject(wsTargetKind, wsTargetId);
      if (!targetObj) {
        feedback.error('انتخاب کالای/محصول مقصد الزامی است.');
        return;
      }
      let targetQtyNum = Number(wsTargetQty || 0);
      let factor = 0;
      if (wsDisposition === 'dispose_sellable_waste') {
        if (!manualRule || manualRule.conversionFactor <= 0) {
          feedback.error('ابتدا ضریب تبدیل استاندارد این محصول را در تب «استاندارد ضریب تبدیل به ضایعات» تعریف کنید.');
          return;
        }
        factor = manualRule.conversionFactor;
        targetQtyNum = Number((qtyNum * factor).toFixed(4));
      } else {
        if (targetQtyNum <= 0) {
          feedback.error('مقدار تبدیل‌شده به واحد کالای مقصد را وارد کنید.');
          return;
        }
        factor = Number((targetQtyNum / qtyNum).toFixed(6));
      }
      targetPayload = {
        targetItemKind: targetObj.kind,
        targetItemId: targetObj.id,
        targetItemCode: targetObj.code,
        targetItemName: targetObj.name,
        targetWarehouseId: wsTargetWarehouseId || GENERAL_WAREHOUSE_ID,
        targetQty: targetQtyNum,
        targetUnit: targetObj.unit,
        conversionFactor: factor,
      };
    }

    setBusy(true);
    try {
      const fallbackCost = resolveProductUnitCost(prod.id);
      const res = await createWasteSurplusApi(
        activePeriodId,
        {
          category: wsCategory,
          disposition: wsDisposition,
          itemKind: 'product',
          itemId: prod.id,
          itemCode: prod.code || prod.id,
          itemName: prod.name,
          warehouseId: wsWarehouseId || GENERAL_WAREHOUSE_ID,
          qty: qtyNum,
          unit: prod.unit || 'عدد',
          effectiveDate: wsDate,
          departmentName: wsDept || undefined,
          reason: wsReason.trim(),
          unitCostRial: Number(wsUnitCost) > 0 ? Number(wsUnitCost) : fallbackCost,
          ...targetPayload,
        },
        activeBranchId
      );
      feedback.success(
        res.queuedOffline
          ? `در صف آفلاین با شماره موقت ${res.entry.docNo} ثبت شد.`
          : `رکورد با شماره ${res.entry.docNo} ثبت شد و آماده تأیید نهایی است.`
      );
      setWsReason('');
      setShowManualForm(false);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت مازاد/ضایعات');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveWaste = async (id: string) => {
    setBusy(true);
    try {
      const res = await approveWasteSurplusApi(activePeriodId, id, activeBranchId);
      feedback.success(
        res.entry.journalVoucherNo
          ? `تأیید و سند حسابداری ${res.entry.journalVoucherNo} صادر شد.`
          : res.entry.transferInMovementId
            ? `تأیید و برگ انتقال تبدیل انبار برای ${res.entry.targetItemName} صادر شد.`
            : 'تأیید و در گردش انبار ثبت شد.'
      );
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تأیید مازاد/ضایعات');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReverse = async () => {
    if (!reverseTarget) return;
    if (!reverseReason.trim()) {
      feedback.error('لطفاً علت برگشت سند را وارد کنید.');
      return;
    }
    setBusy(true);
    try {
      const res = await reverseWasteSurplusApi(
        activePeriodId,
        reverseTarget.id,
        reverseReason.trim(),
        activeBranchId
      );
      // Restore linked EndOfDaySurplusRecord back to pending_disposition so user can correct & re-dispose
      const nowIso = new Date().toISOString();
      const linked = (db.endOfDaySurplusRecords || []).some(
        (r) => r.dispositionEntryId === reverseTarget.id
      );
      if (linked) {
        const nextEod = (db.endOfDaySurplusRecords || []).map((r) =>
          r.dispositionEntryId === reverseTarget.id
            ? {
                ...r,
                dispositionStatus: 'pending_disposition' as const,
                dispositionEntryId: undefined,
                dispositionDocNo: undefined,
                dispositionReversedAt: nowIso,
                dispositionReversedBy: currentUserName || 'کاربر سیستم',
                dispositionReversalReason: reverseReason.trim(),
              }
            : r
        );
        onUpdateDb({ ...db, endOfDaySurplusRecords: nextEod });
      }
      feedback.success(
        res.entry.reversalJournalVoucherNo
          ? `سند ${reverseTarget.docNo} با سند معکوس ${res.entry.reversalJournalVoucherNo} برگشت خورد و جهت اصلاح باز شد.`
          : `سند ${reverseTarget.docNo} با موفقیت برگشت خورد و جهت اصلاح باز شد.`
      );
      setReverseTarget(null);
      setReverseReason('');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در برگشت سند ضایعات');
    } finally {
      setBusy(false);
    }
  };

  const handleExportDailyTreeCsv = () => {
    const header = [
      'تاریخ',
      'مازاد پایان روز (مقدار)',
      'مازاد پایان روز (ریال)',
      'برگشت به تولید (مقدار)',
      'برگشت به تولید (ریال)',
      'ضایعات کارگاهی (مقدار)',
      'ضایعات کارگاهی (ریال)',
      'برگشتی فروش (مقدار)',
      'برگشتی فروش (ریال)',
      'کسری تولید (مقدار)',
      'کسری تولید (ریال)',
      'جمع کل ریال',
    ];
    const rows = dailyTree.map((d) => [
      d.date,
      d.eodSurplus?.qty ?? 0,
      d.eodSurplus?.valueRial ?? 0,
      d.returnToProduction?.qty ?? 0,
      d.returnToProduction?.valueRial ?? 0,
      d.workshopWaste?.qty ?? 0,
      d.workshopWaste?.valueRial ?? 0,
      d.customerReturnWaste?.qty ?? 0,
      d.customerReturnWaste?.valueRial ?? 0,
      d.productionShortage?.qty ?? 0,
      d.productionShortage?.valueRial ?? 0,
      d.totalValueRial ?? 0,
    ]);
    downloadCSV(`daily-waste-surplus-${activePeriodId}.csv`, header, rows);
  };

  const handlePrintDailyTree = () => {
    const html = `
      <div dir="rtl" style="font-family:Vazirmatn,Tahoma,sans-serif;padding:16px">
        <h2 style="margin:0 0 8px 0">گزارش روزانه تفکیکی مازاد، برگشتی، ضایعات و کسری تولید</h2>
        <div style="font-size:12px;color:#475569;margin-bottom:12px">دوره مالی: ${activePeriodId} | تعداد روز: ${toPersianDigits(dailyTree.length)}</div>
        <table border="1" cellspacing="0" cellpadding="6" style="width:100%;border-collapse:collapse;font-size:11px;text-align:right">
          <thead>
            <tr style="background:#f1f5f9">
              <th>تاریخ</th>
              <th>تعداد سند</th>
              <th>مازاد پایان روز</th>
              <th>برگشت تولید</th>
              <th>ضایعات کارگاه</th>
              <th>برگشتی مشتری</th>
              <th>کسری تولید</th>
              <th>جمع ارزش (ریال)</th>
            </tr>
          </thead>
          <tbody>
            ${dailyTree
              .map(
                (d) => `
              <tr>
                <td>${toPersianDigits(d.date)}</td>
                <td>${toPersianDigits(d.entryCount ?? 0)}</td>
                <td>${toPersianDigits(formatWithCommas(d.eodSurplus?.valueRial ?? 0))}</td>
                <td>${toPersianDigits(formatWithCommas(d.returnToProduction?.valueRial ?? 0))}</td>
                <td>${toPersianDigits(formatWithCommas(d.workshopWaste?.valueRial ?? 0))}</td>
                <td>${toPersianDigits(formatWithCommas(d.customerReturnWaste?.valueRial ?? 0))}</td>
                <td>${toPersianDigits(formatWithCommas(d.productionShortage?.valueRial ?? 0))}</td>
                <td><strong>${toPersianDigits(formatWithCommas(d.totalValueRial ?? 0))}</strong></td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    printElement('گزارش روزانه تفکیکی مازاد و ضایعات', html);
  };

  const allPendingSelected =
    pendingEodRecords.length > 0 && pendingEodRecords.every((r) => selectedEodIds.has(r.id));

  const toggleSelectAllPending = () => {
    if (allPendingSelected) {
      setSelectedEodIds(new Set());
    } else {
      setSelectedEodIds(new Set(pendingEodRecords.map((r) => r.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedEodIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const kpiPendingValue = useMemo(
    () =>
      pendingEodRecords.reduce((sum, r) => {
        const q = Number(r.approvedQty ?? r.recordedQty ?? 0);
        return sum + Math.round(q * resolveProductUnitCost(r.productId, r.unitCostRial));
      }, 0),
    [pendingEodRecords, resolveProductUnitCost]
  );

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <KpiStrip
        columns={4}
        items={[
          {
            label: 'در انتظار تعیین تکلیف',
            value: toPersianDigits(pendingEodRecords.length),
            sublabel: `${toPersianDigits(formatWithCommas(kpiPendingValue))} ریال`,
            tone: pendingEodRecords.length > 0 ? 'warning' : 'success',
          },
          {
            label: 'تعیین تکلیف‌شده',
            value: toPersianDigits(disposedEodRecords.length),
            sublabel: 'متصل به سند / انتقال انبار',
            tone: 'success',
          },
          {
            label: 'کل ارزش مازاد و برگشت',
            value: toPersianDigits(
              formatWithCommas(
                (wasteRecon?.byCategory?.eod_surplus?.valueRial || 0) +
                  (wasteRecon?.byCategory?.return_to_production?.valueRial || 0)
              )
            ),
            sublabel: 'ریال (تأییدشده)',
            tone: 'default',
          },
          {
            label: 'کل ضایعات و کسری ثبت‌شده',
            value: toPersianDigits(
              formatWithCommas(
                (wasteRecon?.byCategory?.workshop_waste?.valueRial || 0) +
                  (wasteRecon?.byCategory?.customer_return_waste?.valueRial || 0) +
                  (wasteRecon?.byCategory?.accidental_production_waste?.valueRial || 0) +
                  (wasteRecon?.byCategory?.production_shortage?.valueRial || 0)
              )
            ),
            sublabel: 'ریال (تأییدشده)',
            tone: 'danger',
          },
        ]}
      />

      {/* SECTION 1: PENDING DISPOSITION QUEUE */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <ClipboardCheck className="w-4 h-4 text-emerald-600" />
              صف تعیین تکلیف مازاد پایان روز، برگشت از فروش و ضایعات اتفاقی تولید
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              گزینه‌های هر محصول بر اساس «استاندارد ضریب تبدیل به ضایعات» کنترل می‌شود. تبدیل به ضایعات قابل فروش یا محصول دیگر، برگ انتقال انبار با انتقال کامل بها صادر می‌کند.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onNavigateToStandards && (
              <ErpButton variant="secondary" size="sm" onClick={onNavigateToStandards} icon={<ArrowLeftRight className="w-3.5 h-3.5" />}>
                مدیریت ضریب تبدیل استاندارد
              </ErpButton>
            )}
            <button
              type="button"
              onClick={() => setShowDisposedHistory((v) => !v)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {showDisposedHistory
                ? 'بازگشت به اقلام در انتظار'
                : `سوابق تعیین‌تکلیف‌شده (${toPersianDigits(disposedEodRecords.length)})`}
            </button>
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => void loadData()}
              disabled={loading}
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            >
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        {!showDisposedHistory ? (
          pendingEodRecords.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 p-6 text-center text-xs text-slate-500">
              همه اقلام مازاد پایان روز، برگشت از فروش و ضایعات اتفاقی این دوره تعیین تکلیف شده‌اند.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 text-xs">
                <label className="flex items-center gap-2 font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allPendingSelected}
                    onChange={toggleSelectAllPending}
                    className="w-4 h-4 accent-emerald-600"
                  />
                  انتخاب همه ({toPersianDigits(selectedEodIds.size)} از {toPersianDigits(pendingEodRecords.length)})
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  {canApprove && (
                    <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={autoApproveOnDispose}
                        onChange={(e) => setAutoApproveOnDispose(e.target.checked)}
                        className="accent-emerald-600"
                      />
                      تأیید و صدور فوری سند/برگ انتقال
                    </label>
                  )}
                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={busy || selectedEodIds.size === 0}
                    onClick={handleBatchDispose}
                    icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                  >
                    تعیین تکلیف گروهی ({toPersianDigits(selectedEodIds.size)})
                  </ErpButton>
                </div>
              </div>

              <div className="space-y-2.5">
                {pendingEodRecords.map((rec) => {
                  const draft = getRowDraft(rec);
                  const rule = conversionRulesByProductId.get(rec.productId);
                  const allowedDisps = getAllowedDispositionsForRule(rule);
                  const qty = Number(rec.approvedQty ?? rec.recordedQty ?? 0);
                  const rowTotal = Math.round(qty * (draft.unitCostRial || 0));
                  const isChecked = selectedEodIds.has(rec.id);
                  const isSellable = draft.disposition === 'dispose_sellable_waste';
                  const isConvert = draft.disposition === 'convert_to_product';
                  const autoSellableTargetQty =
                    rule && rule.conversionFactor > 0 ? Number((qty * rule.conversionFactor).toFixed(4)) : 0;
                  const effectiveTargetQty = isSellable
                    ? autoSellableTargetQty
                    : Number(draft.targetQtyInput || 0);
                  const previewDestUnitCost =
                    effectiveTargetQty > 0 ? Math.round(rowTotal / effectiveTargetQty) : 0;
                  const targetList = draft.targetItemKind === 'item' ? periodItems : periodProducts;
                  const sourceLabel =
                    rec.sourceType === 'pos_return'
                      ? `برگشت از فروش${rec.sourceRefNo ? ` (${rec.sourceRefNo})` : ''}`
                      : rec.sourceType === 'accidental_production_waste'
                        ? 'ضایعات اتفاقی حین تولید'
                        : 'مازاد پایان روز';

                  return (
                    <div
                      key={rec.id}
                      className={`p-3.5 rounded-xl border transition-colors ${
                        isChecked
                          ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/30 dark:bg-emerald-950/20'
                          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3 pb-2.5 border-b border-slate-100 dark:border-slate-800">
                        <div className="flex items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelectOne(rec.id)}
                            className="w-4 h-4 mt-1 accent-emerald-600"
                          />
                          <div>
                            <div className="text-xs font-black text-slate-900 dark:text-white">
                              {rec.productName}
                              <span className="font-normal text-slate-500 mr-2 tabular-nums">
                                ({toPersianDigits(formatWithCommas(qty))} {rec.unit || 'عدد'})
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2">
                              <span>{sourceLabel}</span>
                              <span>·</span>
                              <span>تاریخ {toPersianDigits(rec.productionDate)}</span>
                              <span>·</span>
                              <span>{rec.departmentName || 'عمومی'}</span>
                              <span>·</span>
                              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                ارزش مبدا: {toPersianDigits(formatWithCommas(rowTotal))} ریال
                              </span>
                            </div>
                          </div>
                        </div>

                        <ErpButton
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={() => void handleDisposeSingle(rec)}
                        >
                          ثبت تعیین تکلیف
                        </ErpButton>
                      </div>

                      {/* Controls Grid */}
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 pt-2.5 text-xs">
                        <div className="md:col-span-3 space-y-1">
                          <label className="text-[10.5px] font-bold text-slate-500">دسته‌بندی</label>
                          <select
                            value={draft.category}
                            onChange={(e) => {
                              const nextCat = e.target.value as WasteSurplusCategory;
                              updateRowDraft(rec, {
                                category: nextCat,
                                disposition: pickDefaultDisposition(nextCat, rule),
                              });
                            }}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
                          >
                            {(Object.keys(WASTE_SURPLUS_CATEGORY_LABELS_FA) as WasteSurplusCategory[]).map((cat) => (
                              <option key={cat} value={cat}>
                                {WASTE_SURPLUS_CATEGORY_LABELS_FA[cat]}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="md:col-span-4 space-y-1">
                          <label className="text-[10.5px] font-bold text-slate-500">
                            وضعیت تعیین تکلیف {rule ? '(محدود به استاندارد محصول)' : ''}
                          </label>
                          <select
                            value={draft.disposition}
                            onChange={(e) =>
                              updateRowDraft(rec, { disposition: e.target.value as WasteSurplusDisposition })
                            }
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
                          >
                            {allowedDisps.map((d) => (
                              <option key={d} value={d}>
                                {WASTE_SURPLUS_DISPOSITION_LABELS_FA[d]}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="md:col-span-3 space-y-1">
                          <label className="text-[10.5px] font-bold text-slate-500">انبار مبدا</label>
                          <select
                            value={draft.warehouseId}
                            onChange={(e) => updateRowDraft(rec, { warehouseId: e.target.value })}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                          >
                            {warehouses.map((w) => (
                              <option key={w.id} value={w.id}>
                                {w.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="md:col-span-2 space-y-1">
                          <label className="text-[10.5px] font-bold text-slate-500">بهای واحد مبدا (ریال)</label>
                          <input
                            type="number"
                            value={draft.unitCostRial}
                            onChange={(e) =>
                              updateRowDraft(rec, { unitCostRial: Math.max(0, Number(e.target.value || 0)) })
                            }
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono tabular-nums"
                          />
                        </div>
                      </div>

                      {/* Destination Conversion Row for Sellable Waste OR Convert to Product */}
                      {(isSellable || isConvert) && (
                        <div className="mt-2.5 p-3 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 text-xs items-end">
                            <div className="md:col-span-2 space-y-1">
                              <label className="text-[10.5px] font-bold text-slate-500">نوع مقصد</label>
                              <select
                                value={draft.targetItemKind}
                                onChange={(e) =>
                                  updateRowDraft(rec, {
                                    targetItemKind: e.target.value as 'product' | 'item',
                                    targetItemId: '',
                                  })
                                }
                                className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                              >
                                <option value="product">محصول</option>
                                <option value="item">کالا / ماده</option>
                              </select>
                            </div>

                            <div className="md:col-span-4 space-y-1">
                              <label className="text-[10.5px] font-bold text-slate-500">
                                {isSellable ? 'محصول/کالای ضایعاتی مقصد *' : 'محصول مقصد تبدیل *'}
                              </label>
                              <select
                                value={draft.targetItemId}
                                onChange={(e) => updateRowDraft(rec, { targetItemId: e.target.value })}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold"
                              >
                                <option value="">-- انتخاب کالا/محصول مقصد --</option>
                                {targetList.map((it: any) => (
                                  <option key={it.id} value={it.id}>
                                    {it.name} ({it.unit || it.baseUnit || 'کیلوگرم'})
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="md:col-span-3 space-y-1">
                              <label className="text-[10.5px] font-bold text-slate-500">انبار مقصد *</label>
                              <select
                                value={draft.targetWarehouseId}
                                onChange={(e) => updateRowDraft(rec, { targetWarehouseId: e.target.value })}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                              >
                                {warehouses.map((w) => (
                                  <option key={w.id} value={w.id}>
                                    {w.name}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="md:col-span-3 space-y-1">
                              <label className="text-[10.5px] font-bold text-slate-500">
                                {isSellable
                                  ? 'مقدار خروجی (بر اساس ضریب استاندارد)'
                                  : 'مقدار/تعداد تبدیل‌شده (واحد مقصد) *'}
                              </label>
                              {isSellable ? (
                                <div className="px-2.5 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40 font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-300">
                                  {rule && rule.conversionFactor > 0
                                    ? `${toPersianDigits(formatWithCommas(autoSellableTargetQty))} (ضریب ${toPersianDigits(String(rule.conversionFactor))})`
                                    : 'ضریب استاندارد تعریف نشده!'}
                                </div>
                              ) : (
                                <input
                                  type="number"
                                  step="any"
                                  min="0"
                                  value={draft.targetQtyInput}
                                  onChange={(e) => updateRowDraft(rec, { targetQtyInput: e.target.value })}
                                  placeholder="مقدار مقصد..."
                                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono tabular-nums"
                                />
                              )}
                            </div>
                          </div>

                          {effectiveTargetQty > 0 && (
                            <div className="text-[11px] text-slate-600 dark:text-slate-400 flex flex-wrap items-center gap-x-3">
                              <span>
                                بهای واحد کالای مقصد (انتقال کامل بها):{' '}
                                <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                                  {toPersianDigits(formatWithCommas(previewDestUnitCost))} ریال
                                </strong>
                              </span>
                              <span>·</span>
                              <span>صدور خودکار برگ انتقال بین انبارها (خروج مبدا / ورود مقصد)</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="p-2.5">تاریخ</th>
                  <th className="p-2.5">محصول</th>
                  <th className="p-2.5">مقدار</th>
                  <th className="p-2.5">دسته</th>
                  <th className="p-2.5">وضعیت تعیین تکلیف</th>
                  <th className="p-2.5">شماره سند</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {disposedEodRecords.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-6 text-center text-slate-400">
                      هنوز رکوردی تعیین تکلیف نشده است.
                    </td>
                  </tr>
                ) : (
                  disposedEodRecords.map((rec) => (
                    <tr key={rec.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="p-2.5 font-mono tabular-nums">{toPersianDigits(rec.productionDate)}</td>
                      <td className="p-2.5 font-bold">{rec.productName}</td>
                      <td className="p-2.5 font-mono tabular-nums">
                        {toPersianDigits(formatWithCommas(Number(rec.approvedQty ?? rec.recordedQty ?? 0)))} {rec.unit}
                      </td>
                      <td className="p-2.5 text-[11px]">
                        {rec.wasteSurplusCategory
                          ? WASTE_SURPLUS_CATEGORY_LABELS_FA[rec.wasteSurplusCategory]
                          : 'محصول اضافه پایان روز'}
                      </td>
                      <td className="p-2.5 text-[11px]">
                        {rec.wasteSurplusDisposition
                          ? WASTE_SURPLUS_DISPOSITION_LABELS_FA[rec.wasteSurplusDisposition]
                          : '—'}
                      </td>
                      <td className="p-2.5 font-mono font-bold text-emerald-700 dark:text-emerald-300">
                        {rec.dispositionDocNo || 'ثبت‌شده'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* SECTION 2: MANUAL DIRECT ENTRY + LEDGER WITH REVERSAL */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <Trash2 className="w-4 h-4 text-rose-500" />
              دفتر ثبت اسناد مازاد، برگشتی، ضایعات و کسری تولید
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              امکان ثبت مستقیم، تأیید نهایی و برگشت سند جهت اصلاح (با صدور خودکار سند معکوس حسابداری و انبار)
            </p>
          </div>
          <ErpButton
            variant={showManualForm ? 'secondary' : 'primary'}
            size="sm"
            onClick={() => setShowManualForm((v) => !v)}
            icon={<Plus className="w-4 h-4" />}
          >
            {showManualForm ? 'بستن فرم ثبت مستقیم' : 'ثبت مستقیم ضایعات / مازاد'}
          </ErpButton>
        </div>

        {showManualForm && (
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300">دسته</label>
                <select
                  value={wsCategory}
                  onChange={(e) => setWsCategory(e.target.value as WasteSurplusCategory)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold"
                >
                  {(Object.keys(WASTE_SURPLUS_CATEGORY_LABELS_FA) as WasteSurplusCategory[]).map((cat) => (
                    <option key={cat} value={cat}>
                      {WASTE_SURPLUS_CATEGORY_LABELS_FA[cat]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300">محصول (دوره فعال)</label>
                <select
                  value={wsItemId}
                  onChange={(e) => handleSelectManualProduct(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold"
                >
                  <option value="">-- انتخاب محصول --</option>
                  {periodProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.unit || 'عدد'})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300">وضعیت تعیین تکلیف</label>
                <select
                  value={wsDisposition}
                  onChange={(e) => setWsDisposition(e.target.value as WasteSurplusDisposition)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold"
                >
                  {manualAllowedDispositions.map((d) => (
                    <option key={d} value={d}>
                      {WASTE_SURPLUS_DISPOSITION_LABELS_FA[d]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300">انبار مبدا</label>
                <select
                  value={wsWarehouseId}
                  onChange={(e) => setWsWarehouseId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300">مقدار</label>
                <input
                  type="number"
                  step="any"
                  value={wsQty}
                  onChange={(e) => {
                    setWsQty(e.target.value);
                    if (manualRule && manualRule.conversionFactor > 0) {
                      const q = Number(e.target.value || 0);
                      if (q > 0) setWsTargetQty(String(Number((q * manualRule.conversionFactor).toFixed(4))));
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300">بهای واحد (ریال)</label>
                <input
                  type="number"
                  value={wsUnitCost}
                  onChange={(e) => setWsUnitCost(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300">تاریخ مؤثر</label>
                <ShamsiDatePicker value={wsDate} onChange={setWsDate} />
              </div>
              <div className="space-y-1">
                <label className="font-bold text-slate-600 dark:text-slate-300">بخش / دپارتمان</label>
                <input
                  type="text"
                  value={wsDept}
                  onChange={(e) => setWsDept(e.target.value)}
                  placeholder="مثلاً نانوایی"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                />
              </div>
            </div>

            {(wsDisposition === 'dispose_sellable_waste' || wsDisposition === 'convert_to_product') && (
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="space-y-1">
                  <label className="font-bold text-slate-600 dark:text-slate-300">نوع مقصد</label>
                  <select
                    value={wsTargetKind}
                    onChange={(e) => {
                      setWsTargetKind(e.target.value as 'product' | 'item');
                      setWsTargetId('');
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="product">محصول</option>
                    <option value="item">کالا / ماده</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="font-bold text-slate-600 dark:text-slate-300">کالای مقصد *</label>
                  <select
                    value={wsTargetId}
                    onChange={(e) => setWsTargetId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold"
                  >
                    <option value="">-- انتخاب --</option>
                    {(wsTargetKind === 'item' ? periodItems : periodProducts).map((it: any) => (
                      <option key={it.id} value={it.id}>
                        {it.name} ({it.unit || it.baseUnit || 'کیلوگرم'})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="font-bold text-slate-600 dark:text-slate-300">انبار مقصد *</label>
                  <select
                    value={wsTargetWarehouseId}
                    onChange={(e) => setWsTargetWarehouseId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="font-bold text-slate-600 dark:text-slate-300">
                    {wsDisposition === 'dispose_sellable_waste' ? 'مقدار خروجی (ضریب استاندارد)' : 'مقدار تبدیل مقصد *'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    readOnly={wsDisposition === 'dispose_sellable_waste'}
                    value={wsTargetQty}
                    onChange={(e) => setWsTargetQty(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={wsReason}
                onChange={(e) => setWsReason(e.target.value)}
                placeholder="علت الزامی (مثلاً سوختگی حین پخت، تبدیل به آرد سوخاری...)"
                className="flex-1 min-w-[240px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <ErpButton variant="primary" size="sm" disabled={busy} onClick={() => void handleCreateManualWaste()}>
                ثبت در دفتر
              </ErpButton>
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
              <tr>
                <th className="p-2.5">شماره سند</th>
                <th className="p-2.5">تاریخ</th>
                <th className="p-2.5">دسته</th>
                <th className="p-2.5">محصول و تبدیل</th>
                <th className="p-2.5">مقدار مبدا</th>
                <th className="p-2.5">ارزش (ریال)</th>
                <th className="p-2.5">وضعیت / سند</th>
                <th className="p-2.5 text-center">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {wasteEntries.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-6 text-center text-slate-400">
                    سندی در دفتر مازاد و ضایعات ثبت نشده است.
                  </td>
                </tr>
              ) : (
                wasteEntries.map((w) => (
                  <tr key={w.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="p-2.5 font-mono font-bold">{w.docNo}</td>
                    <td className="p-2.5 font-mono tabular-nums">{toPersianDigits(w.effectiveDate)}</td>
                    <td className="p-2.5">
                      <div className="font-bold text-slate-800 dark:text-slate-200">
                        {WASTE_SURPLUS_CATEGORY_LABELS_FA[w.category] || w.category}
                      </div>
                      <div className="text-[10.5px] text-slate-500">
                        {WASTE_SURPLUS_DISPOSITION_LABELS_FA[w.disposition] || w.disposition}
                      </div>
                    </td>
                    <td className="p-2.5">
                      <div className="font-bold text-slate-900 dark:text-white">{w.itemName}</div>
                      {w.targetItemName && w.targetQty ? (
                        <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                          ← {toPersianDigits(formatWithCommas(w.targetQty))} {w.targetUnit || ''} {w.targetItemName}
                          {w.targetUnitCostRial
                            ? ` (فی ${toPersianDigits(formatWithCommas(w.targetUnitCostRial))} ریال)`
                            : ''}
                        </div>
                      ) : (
                        <div className="text-[10.5px] text-slate-500 truncate max-w-[240px]">{w.reason}</div>
                      )}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums">
                      {toPersianDigits(formatWithCommas(w.qty))} {w.unit}
                    </td>
                    <td className="p-2.5 font-mono font-bold tabular-nums">
                      {toPersianDigits(formatWithCommas(w.totalValueRial))}
                    </td>
                    <td className="p-2.5 text-[11px]">
                      {w.status === 'approved' ? (
                        <span className="font-bold text-emerald-700 dark:text-emerald-300">
                          تأییدشده{w.journalVoucherNo ? ` · سند ${w.journalVoucherNo}` : ''}
                        </span>
                      ) : w.status === 'reversed' ? (
                        <span className="font-bold text-rose-600 dark:text-rose-400">
                          برگشت‌خورده{w.reversalJournalVoucherNo ? ` · معکوس ${w.reversalJournalVoucherNo}` : ''}
                        </span>
                      ) : (
                        <span className="font-bold text-amber-600 dark:text-amber-400">در انتظار تأیید</span>
                      )}
                    </td>
                    <td className="p-2.5 text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        {w.status === 'pending_approval' && canApprove && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleApproveWaste(w.id)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold hover:bg-emerald-700 cursor-pointer"
                          >
                            تأیید و ثبت
                          </button>
                        )}
                        {w.status === 'approved' && canApprove && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setReverseTarget(w);
                              setReverseReason('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[11px] font-bold cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            برگشت و اصلاح
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* SECTION 3: EXPANDABLE DAILY TREE REPORT */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-sky-600" />
              گزارش روزانه درختی تفکیکی مازاد، برگشتی و ضایعات
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ErpButton variant="secondary" size="sm" onClick={handleExportDailyTreeCsv} icon={<Download className="w-3.5 h-3.5" />}>
              خروجی CSV
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={handlePrintDailyTree} icon={<Printer className="w-3.5 h-3.5" />}>
              چاپ
            </ErpButton>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
          <ShamsiDatePicker value={treeDateFrom} onChange={setTreeDateFrom} placeholder="از تاریخ..." />
          <ShamsiDatePicker value={treeDateTo} onChange={setTreeDateTo} placeholder="تا تاریخ..." />
          <select
            value={treeCategoryFilter}
            onChange={(e) => setTreeCategoryFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
          >
            <option value="">همه دسته‌ها</option>
            {(Object.keys(WASTE_SURPLUS_CATEGORY_LABELS_FA) as WasteSurplusCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {WASTE_SURPLUS_CATEGORY_LABELS_FA[cat]}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 cursor-pointer">
            <input
              type="checkbox"
              checked={treeOnlyApproved}
              onChange={(e) => setTreeOnlyApproved(e.target.checked)}
              className="accent-emerald-600"
            />
            <span className="font-bold">فقط اسناد تأییدشده</span>
          </label>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {dailyTree.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              داده‌ای برای گزارش روزانه در این بازه یافت نشد.
            </div>
          ) : (
            dailyTree.map((day) => {
              const isOpen = expandedDays.has(day.date);
              return (
                <div key={day.date}>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedDays((prev) => {
                        const next = new Set(prev);
                        if (next.has(day.date)) next.delete(day.date);
                        else next.add(day.date);
                        return next;
                      })
                    }
                    className="w-full px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer"
                  >
                    <div className="flex items-center gap-2 font-black text-slate-900 dark:text-white">
                      {isOpen ? <ChevronDown className="w-4 h-4 text-sky-600" /> : <ChevronLeft className="w-4 h-4 text-slate-400" />}
                      <span className="font-mono tabular-nums">{toPersianDigits(day.date)}</span>
                      <span className="text-[11px] font-normal text-slate-500">
                        ({toPersianDigits(day.entryCount ?? 0)} سند)
                      </span>
                    </div>
                    <div className="font-mono font-black tabular-nums text-slate-800 dark:text-slate-100">
                      {toPersianDigits(formatWithCommas(day.totalValueRial ?? 0))} ریال
                    </div>
                  </button>
                  {isOpen && (
                    <div className="bg-slate-50/60 dark:bg-slate-950/60 px-4 py-2 space-y-1.5 text-xs">
                      {day.entries.map((e) => (
                        <div
                          key={e.id}
                          className="flex flex-wrap items-center justify-between gap-2 py-1 border-b border-slate-200/60 dark:border-slate-800 last:border-0"
                        >
                          <div>
                            <span className="font-mono font-bold ml-2">{e.docNo}</span>
                            <span className="font-bold">{e.itemName}</span>
                            <span className="text-slate-500 mr-2">
                              · {WASTE_SURPLUS_CATEGORY_LABELS_FA[e.category] || e.category}
                            </span>
                          </div>
                          <div className="font-mono tabular-nums">
                            {toPersianDigits(formatWithCommas(e.qty))} {e.unit} —{' '}
                            <strong>{toPersianDigits(formatWithCommas(e.totalValueRial))} ریال</strong>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* REVERSAL CONFIRMATION MODAL */}
      <UnifiedModal
        isOpen={Boolean(reverseTarget)}
        onClose={() => {
          setReverseTarget(null);
          setReverseReason('');
        }}
        title={`برگشت سند ${reverseTarget?.docNo || ''} جهت اصلاح`}
        maxWidth="max-w-md"
      >
        <div className="space-y-4 text-xs" dir="rtl">
          <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
            با تأیید این عملیات، سند حسابداری مرتبط (در صورت وجود) به‌صورت رسمی معکوس شده، گردش‌های انبار جبران می‌شوند و رکورد دوباره جهت تعیین تکلیف و اصلاح در صف باز می‌شود.
          </p>
          <div className="space-y-1.5">
            <label className="font-bold text-slate-700 dark:text-slate-200">علت برگشت سند *</label>
            <input
              type="text"
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="مثلاً انتخاب اشتباه محصول مقصد یا مقدار..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => {
                setReverseTarget(null);
                setReverseReason('');
              }}
            >
              انصراف
            </ErpButton>
            <ErpButton
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => void handleConfirmReverse()}
              icon={<RotateCcw className="w-3.5 h-3.5" />}
            >
              تأیید برگشت سند
            </ErpButton>
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};

export default WasteSurplusDispositionPanel;
