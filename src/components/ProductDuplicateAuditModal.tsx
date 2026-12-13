/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Interactive Final Product Duplicate Audit & Safe Unification Modal.
 * Scoped strictly to the active financial period.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { RialInput } from './ui/RialInput';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  Copy,
  Filter,
  GitMerge,
  Info,
  Layers,
  ListOrdered,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { AppDatabase, Product, ProductSupplyType } from '../types';
import {
  applyProductCodeRenumberingInDb,
  buildDefaultMergedProduct,
  DEFAULT_PRODUCT_CODE_RENUMBER_OPTIONS,
  detectDuplicateProducts,
  formatSequentialProductCode,
  mergeDuplicateProductsInDb,
  previewProductCodeRenumbering,
  type DuplicateMatchReason,
  type DuplicateProductGroup,
  type ProductCodeRenumberOptions,
  type ProductCodeRenumberSummary,
  type ProductCodeSortOrder,
  type ProductMergeSummary,
} from '../utils/productDuplicateEngine';
import {
  formatWithCommas,
  matchPersianString,
  toEnglishDigits,
  toPersianDigits,
} from '../utils/persianUtils';
import { PRODUCT_SUPPLY_TYPE_LABELS } from '../shared/itemSpecs';
import { getPeriodBarcodeSettings } from '../utils/periodIsolation';
import { ErpButton, StatusText, UnifiedModal } from './ui/UnifiedErpUi';

export interface ProductDuplicateAuditMergeResult {
  sepidarRemappedCount?: number;
  sepidarRefreshedCount?: number;
  sepidarSkippedReason?: string;
}

interface ProductDuplicateAuditModalProps {
  open: boolean;
  onClose: () => void;
  db: AppDatabase;
  activePeriodId: string;
  onApplyMerge: (
    updatedDb: AppDatabase,
    summary: ProductMergeSummary,
    mergedProduct: Product
  ) => Promise<ProductDuplicateAuditMergeResult | void>;
  onApplyRenumber?: (
    updatedDb: AppDatabase,
    summary: ProductCodeRenumberSummary
  ) => void;
}

type ReasonFilter = 'all' | DuplicateMatchReason;

interface FieldDescriptor {
  key: keyof Product;
  label: string;
  inputType: 'text' | 'number' | 'select' | 'boolean';
  isRial?: boolean;
  hint?: string;
  mono?: boolean;
}

const AUDIT_FIELDS: FieldDescriptor[] = [
  {
    key: 'accountId',
    label: 'کد حسابداری (سپیدار)',
    inputType: 'text',
    hint: 'پیش‌فرض: حفظ کد دارای صفر ابتدایی مطابق سپیدار',
    mono: true,
  },
  { key: 'code', label: 'کد داخلی کالا', inputType: 'text', mono: true },
  { key: 'name', label: 'نام محصول نهایی', inputType: 'text' },
  { key: 'categoryId', label: 'گروه محصول', inputType: 'select' },
  { key: 'unit', label: 'واحد سنجش', inputType: 'select' },
  { key: 'barcode', label: 'بارکد', inputType: 'text', mono: true },
  { key: 'barcodeType', label: 'نوع / الگوی بارکد', inputType: 'select' },
  { key: 'itemIdentifierCode', label: 'شناسه کالا (مالیاتی)', inputType: 'text', mono: true },
  { key: 'dibalPluCode', label: 'کد PLU دیبال', inputType: 'number', mono: true },
  { key: 'sku', label: 'کد SKU', inputType: 'text', mono: true },
  { key: 'salePrice', label: 'قیمت فروش (ریال)', inputType: 'number', isRial: true, mono: true },
  { key: 'cogsPrice', label: 'بهای تمام‌شده (ریال)', inputType: 'number', isRial: true, mono: true },
  { key: 'purchaseCost', label: 'قیمت خرید (ریال)', inputType: 'number', isRial: true, mono: true },
  { key: 'approvedPrice', label: 'قیمت مصوب (ریال)', inputType: 'number', isRial: true, mono: true },
  { key: 'consumerPrice', label: 'قیمت مصرف‌کننده (ریال)', inputType: 'number', isRial: true, mono: true },
  { key: 'packageType', label: 'نوع بسته‌بندی', inputType: 'select' },
  { key: 'qtyPerPackage', label: 'تعداد در بسته', inputType: 'number', mono: true },
  { key: 'weightPerPackage', label: 'وزن هر بسته', inputType: 'number', mono: true },
  { key: 'packWeight', label: 'وزن بسته‌بندی', inputType: 'number', mono: true },
  { key: 'weight', label: 'وزن خالص', inputType: 'number', mono: true },
  { key: 'productSupplyType', label: 'نحوه تأمین محصول', inputType: 'select' },
  { key: 'isWip', label: 'محصول نیمه‌ساخته (WIP)', inputType: 'boolean' },
  { key: 'isPurchased', label: 'کالای خریداری / بازرگانی', inputType: 'boolean' },
  { key: 'linkedItemId', label: 'کالای متصل در انبار', inputType: 'select' },
];

const REASON_LABELS: Record<DuplicateMatchReason, string> = {
  leading_zero_code: 'تفاوت صفر ابتدایی کد',
  exact_code: 'کد حسابداری یکسان',
  duplicate_name: 'عنوان تکراری',
};

const UNIT_OPTIONS: Array<Product['unit']> = ['کیلو', 'عدد'];

const DEFAULT_PACKAGE_OPTIONS = ['سلفون', 'کارتن', 'جعبه', 'ظرف یکبار مصرف', 'پاکت', 'فله'];

export const ProductDuplicateAuditModal: React.FC<ProductDuplicateAuditModalProps> = ({
  open,
  onClose,
  db,
  activePeriodId,
  onApplyMerge,
  onApplyRenumber,
}) => {
  const [activeModalTab, setActiveModalTab] = useState<'duplicates' | 'renumber'>('duplicates');
  const [reasonFilter, setReasonFilter] = useState<ReasonFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [onlyDifferingFields, setOnlyDifferingFields] = useState(false);

  const [survivorId, setSurvivorId] = useState<string>('');
  const [includedIds, setIncludedIds] = useState<string[]>([]);
  const [mergedDraft, setMergedDraft] = useState<Product | null>(null);

  const [renumberOptions, setRenumberOptions] = useState<ProductCodeRenumberOptions>(
    DEFAULT_PRODUCT_CODE_RENUMBER_OPTIONS
  );
  const [renumberSearch, setRenumberSearch] = useState('');
  const [onlyChangedCodes, setOnlyChangedCodes] = useState(false);

  const [isMerging, setIsMerging] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    title: string;
    details?: string[];
  } | null>(null);

  const allGroups = useMemo(
    () => (open ? detectDuplicateProducts(db, activePeriodId) : []),
    [open, db, activePeriodId]
  );

  const renumberPreviewRows = useMemo(
    () => (open ? previewProductCodeRenumbering(db, activePeriodId, renumberOptions) : []),
    [open, db, activePeriodId, renumberOptions]
  );

  const renumberStats = useMemo(() => {
    let changedCount = 0;
    let noBarcodeChangedCount = 0;
    for (const r of renumberPreviewRows) {
      if (r.changed) {
        changedCount++;
        if (r.hasNoBarcode) noBarcodeChangedCount++;
      }
    }
    return {
      totalCount: renumberPreviewRows.length,
      changedCount,
      noBarcodeChangedCount,
    };
  }, [renumberPreviewRows]);

  const filteredRenumberRows = useMemo(() => {
    const q = renumberSearch.trim();
    return renumberPreviewRows.filter((row) => {
      if (onlyChangedCodes && !row.changed) return false;
      if (!q) return true;
      return (
        matchPersianString(row.name, q) ||
        matchPersianString(row.categoryName, q) ||
        matchPersianString(row.oldCode, q) ||
        matchPersianString(row.newCode, q) ||
        matchPersianString(row.accountId, q)
      );
    });
  }, [renumberPreviewRows, renumberSearch, onlyChangedCodes]);

  const sampleRenumberCodes = useMemo(() => {
    return [0, 1, 2].map((i) => formatSequentialProductCode(i, renumberOptions));
  }, [renumberOptions]);

  const activePeriodName = useMemo(() => {
    const p = (db.periods || []).find((x) => x.id === activePeriodId);
    return p?.name || activePeriodId;
  }, [db.periods, activePeriodId]);

  const categories = useMemo(
    () => (db.productCategories || []).filter((c) => c.periodId === activePeriodId),
    [db.productCategories, activePeriodId]
  );

  const categoryNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) map.set(c.id, c.name);
    return map;
  }, [categories]);

  const inventoryItems = useMemo(
    () => (db.items || []).filter((it) => it.periodId === activePeriodId),
    [db.items, activePeriodId]
  );

  const inventoryItemNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const it of inventoryItems) {
      map.set(it.id, `${it.name}${it.code ? ` (${it.code})` : ''}`);
    }
    return map;
  }, [inventoryItems]);

  const packagingOptions = useMemo(() => {
    const names = new Set<string>(DEFAULT_PACKAGE_OPTIONS);
    for (const pt of db.packagingTypes || []) {
      if (pt.periodId === activePeriodId && pt.name) names.add(pt.name);
    }
    return Array.from(names);
  }, [db.packagingTypes, activePeriodId]);

  const barcodeProfileOptions = useMemo(() => {
    const settings = getPeriodBarcodeSettings(db, activePeriodId);
    const profiles = settings?.profiles || [];
    const list: Array<{ value: string; label: string }> = [
      { value: 'simple', label: 'ساده (تک‌بعدی / EAN)' },
    ];
    for (const pr of profiles) {
      if (pr?.id) {
        list.push({ value: pr.id, label: pr.name || pr.id });
      }
    }
    return list;
  }, [db, activePeriodId]);

  const barcodeLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of barcodeProfileOptions) map.set(opt.value, opt.label);
    return map;
  }, [barcodeProfileOptions]);

  const countsByReason = useMemo(() => {
    let leadingZero = 0;
    let exactCode = 0;
    let duplicateName = 0;
    for (const g of allGroups) {
      if (g.reasons.includes('leading_zero_code')) leadingZero++;
      if (g.reasons.includes('exact_code')) exactCode++;
      if (g.reasons.includes('duplicate_name')) duplicateName++;
    }
    return {
      total: allGroups.length,
      leadingZero,
      exactCode,
      duplicateName,
    };
  }, [allGroups]);

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim();
    return allGroups.filter((g) => {
      if (reasonFilter !== 'all' && !g.reasons.includes(reasonFilter)) {
        return false;
      }
      if (!q) return true;
      return g.products.some(
        (p) =>
          matchPersianString(p.name || '', q) ||
          matchPersianString(p.accountId || '', q) ||
          matchPersianString(p.code || '', q) ||
          matchPersianString(p.barcode || '', q)
      );
    });
  }, [allGroups, reasonFilter, searchQuery]);

  // Keep a valid selectedGroupId whenever filteredGroups changes
  useEffect(() => {
    if (!open) return;
    if (filteredGroups.length === 0) {
      setSelectedGroupId(null);
      return;
    }
    if (!selectedGroupId || !filteredGroups.some((g) => g.groupId === selectedGroupId)) {
      setSelectedGroupId(filteredGroups[0].groupId);
    }
  }, [open, filteredGroups, selectedGroupId]);

  const selectedGroup: DuplicateProductGroup | null = useMemo(
    () => filteredGroups.find((g) => g.groupId === selectedGroupId) || null,
    [filteredGroups, selectedGroupId]
  );

  // Reset survivor, includedIds, and draft when selectedGroup changes
  useEffect(() => {
    if (!selectedGroup) {
      setSurvivorId('');
      setIncludedIds([]);
      setMergedDraft(null);
      return;
    }
    const defaultSurv = selectedGroup.recommendedSurvivorId;
    const allIds = selectedGroup.products.map((p) => p.id);
    setSurvivorId(defaultSurv);
    setIncludedIds(allIds);
    setMergedDraft(buildDefaultMergedProduct(selectedGroup.products, defaultSurv));
  }, [selectedGroup?.groupId]);

  const includedProducts = useMemo(() => {
    if (!selectedGroup) return [];
    const set = new Set(includedIds);
    return selectedGroup.products.filter((p) => set.has(p.id));
  }, [selectedGroup, includedIds]);

  const duplicateProductsToRemove = useMemo(
    () => includedProducts.filter((p) => p.id !== survivorId),
    [includedProducts, survivorId]
  );

  const handleSelectSurvivor = (nextSurvivorId: string) => {
    if (!selectedGroup) return;
    setSurvivorId(nextSurvivorId);
    const nextIncluded = includedIds.includes(nextSurvivorId)
      ? includedIds
      : [...includedIds, nextSurvivorId];
    setIncludedIds(nextIncluded);
    const activeProds = selectedGroup.products.filter((p) => nextIncluded.includes(p.id));
    setMergedDraft(buildDefaultMergedProduct(activeProds, nextSurvivorId));
  };

  const handleToggleIncludeProduct = (productId: string) => {
    if (!selectedGroup || productId === survivorId) return;
    const isCurrentlyIncluded = includedIds.includes(productId);
    const nextIncluded = isCurrentlyIncluded
      ? includedIds.filter((id) => id !== productId)
      : [...includedIds, productId];
    setIncludedIds(nextIncluded);
    const activeProds = selectedGroup.products.filter((p) => nextIncluded.includes(p.id));
    if (activeProds.length >= 1) {
      setMergedDraft(buildDefaultMergedProduct(activeProds, survivorId));
    }
  };

  const handleResetDraftToRecommended = () => {
    if (!selectedGroup || !survivorId) return;
    const activeProds =
      includedProducts.length > 0 ? includedProducts : selectedGroup.products;
    setMergedDraft(buildDefaultMergedProduct(activeProds, survivorId));
  };

  const differingFieldSet = useMemo(() => {
    const diffs = new Set<string>();
    if (includedProducts.length < 2) return diffs;
    for (const f of AUDIT_FIELDS) {
      const vals = new Set(
        includedProducts.map((p) => {
          const v = p[f.key];
          if (v === undefined || v === null) return '';
          if (typeof v === 'string') return v.trim();
          return String(v);
        })
      );
      if (vals.size > 1) diffs.add(String(f.key));
    }
    return diffs;
  }, [includedProducts]);

  const visibleFields = useMemo(() => {
    if (!onlyDifferingFields) return AUDIT_FIELDS;
    // Always keep accountId & name visible for orientation plus all differing fields
    return AUDIT_FIELDS.filter(
      (f) => f.key === 'accountId' || f.key === 'name' || differingFieldSet.has(String(f.key))
    );
  }, [onlyDifferingFields, differingFieldSet]);

  const formatFieldDisplay = (field: FieldDescriptor, value: unknown): string => {
    if (value === undefined || value === null || value === '') return '—';
    if (field.inputType === 'boolean') return value ? 'بله' : 'خیر';
    if (field.key === 'categoryId') return categoryNameById.get(String(value)) || String(value);
    if (field.key === 'barcodeType') return barcodeLabelById.get(String(value)) || String(value);
    if (field.key === 'linkedItemId') {
      return inventoryItemNameById.get(String(value)) || String(value);
    }
    if (field.key === 'productSupplyType') {
      return PRODUCT_SUPPLY_TYPE_LABELS[value as ProductSupplyType] || String(value);
    }
    if (field.inputType === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n)) return '—';
      if (
        field.key === 'salePrice' ||
        field.key === 'cogsPrice' ||
        field.key === 'purchaseCost' ||
        field.key === 'approvedPrice' ||
        field.key === 'consumerPrice'
      ) {
        return toPersianDigits(formatWithCommas(n));
      }
      return toPersianDigits(String(n));
    }
    return String(value);
  };

  const updateDraftField = (key: keyof Product, value: unknown) => {
    setMergedDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const impactPreview = useMemo(() => {
    if (!selectedGroup) {
      return {
        removeCount: 0,
        salesToMerge: 0,
        txToRemap: 0,
        survivorHasFormula: false,
        duplicateHasFormula: false,
        productionToRemap: 0,
        dibalToRemap: 0,
        digitalMenuToRemap: 0,
      };
    }
    const survUsage = selectedGroup.usageByProductId[survivorId];
    let salesToMerge = 0;
    let txToRemap = 0;
    let duplicateHasFormula = false;
    let productionToRemap = 0;
    let dibalToRemap = 0;
    let digitalMenuToRemap = 0;

    for (const dup of duplicateProductsToRemove) {
      const u = selectedGroup.usageByProductId[dup.id];
      if (!u) continue;
      salesToMerge += u.salesCount;
      txToRemap += u.transactionsCount;
      if (u.formulasCount > 0) duplicateHasFormula = true;
      productionToRemap += u.productionRefsCount;
      dibalToRemap += u.dibalRefsCount;
      if (u.digitalMenuEnabled) digitalMenuToRemap++;
    }
    return {
      removeCount: duplicateProductsToRemove.length,
      salesToMerge,
      txToRemap,
      survivorHasFormula: (survUsage?.formulasCount || 0) > 0,
      duplicateHasFormula,
      productionToRemap,
      dibalToRemap,
      digitalMenuToRemap,
    };
  }, [selectedGroup, survivorId, duplicateProductsToRemove]);

  const handleConfirmMerge = async () => {
    if (!selectedGroup || !mergedDraft || duplicateProductsToRemove.length === 0) return;
    if (!String(mergedDraft.name || '').trim()) {
      setNotice({
        type: 'error',
        title: 'نام محصول نهایی نمی‌تواند خالی باشد.',
      });
      return;
    }

    setIsMerging(true);
    setNotice(null);
    try {
      const { updatedDb, summary } = mergeDuplicateProductsInDb(db, activePeriodId, {
        survivorId,
        duplicateIds: duplicateProductsToRemove.map((p) => p.id),
        mergedProduct: mergedDraft,
      });

      const extRes = await onApplyMerge(updatedDb, summary, mergedDraft);

      const detailLines: string[] = [
        `کالای اصلی حفظ‌شده: «${summary.survivorName}» با کد حسابداری ${summary.survivorAccountId || '—'}`,
        `تعداد کالای تکراری حذف‌شده: ${toPersianDigits(summary.removedProductIds.length)} مورد`,
      ];
      if (summary.mergedSalesRowsCount > 0) {
        detailLines.push(
          `فروش‌های ماهانه ادغام‌شده (جمع هم‌ماه): ${toPersianDigits(summary.mergedSalesRowsCount)} ردیف`
        );
      }
      if (summary.remappedTransactionsCount > 0) {
        detailLines.push(
          `تراکنش‌های فروش منتقل‌شده: ${toPersianDigits(summary.remappedTransactionsCount)} ردیف`
        );
      }
      if (summary.migratedFormulasCount > 0 || summary.updatedFormulaKeysCount > 0) {
        detailLines.push(
          `فرمول‌های تولید: ${toPersianDigits(summary.migratedFormulasCount)} انتقال و ${toPersianDigits(summary.updatedFormulaKeysCount)} بروزرسانی کلید`
        );
      }
      if (summary.remappedProductionRefsCount > 0) {
        detailLines.push(
          `سوابق تولید و برنامه‌ریزی منتقل‌شده: ${toPersianDigits(summary.remappedProductionRefsCount)} مورد`
        );
      }
      if (summary.remappedDibalRefsCount > 0) {
        detailLines.push(
          `رکوردهای ترازو دیبال منتقل‌شده: ${toPersianDigits(summary.remappedDibalRefsCount)} مورد`
        );
      }
      if (summary.remappedDigitalMenuCount > 0) {
        detailLines.push(
          `تنظیمات منوی دیجیتال منتقل‌شده: ${toPersianDigits(summary.remappedDigitalMenuCount)} مورد`
        );
      }
      if (extRes && typeof extRes.sepidarRemappedCount === 'number') {
        if (extRes.sepidarRemappedCount > 0 || (extRes.sepidarRefreshedCount || 0) > 0) {
          detailLines.push(
            `صندوق سپیدار: ${toPersianDigits(extRes.sepidarRemappedCount)} اتصال منتقل و ${toPersianDigits(extRes.sepidarRefreshedCount || 0)} رکورد بروزرسانی شد`
          );
        }
      } else if (extRes?.sepidarSkippedReason) {
        detailLines.push(`توجه سپیدار: ${extRes.sepidarSkippedReason}`);
      }

      setNotice({
        type: 'success',
        title: 'یکسان‌سازی و ادغام گروه با موفقیت انجام شد.',
        details: detailLines,
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        title: err?.message || 'خطا در یکسان‌سازی و ادغام کالاهای تکراری',
      });
    } finally {
      setIsMerging(false);
    }
  };

  const handleConfirmRenumber = () => {
    if (!onApplyRenumber || renumberStats.totalCount === 0) return;
    setNotice(null);
    try {
      const { updatedDb, summary } = applyProductCodeRenumberingInDb(
        db,
        activePeriodId,
        renumberOptions
      );
      onApplyRenumber(updatedDb, summary);

      const details: string[] = [
        `تعداد کل محصولات نهایی مرتب‌شده: ${toPersianDigits(summary.totalProducts)} کالا (بازه ${formatSequentialProductCode(0, renumberOptions)} تا ${formatSequentialProductCode(Math.max(0, summary.totalProducts - 1), renumberOptions)})`,
        `تعداد کد محصول تغییریافته: ${toPersianDigits(summary.changedProductsCount)} مورد`,
        'کد حسابداری (سپیدار)، فرمول‌های تولید و اتصال‌های صندوق سپیدار بدون تغییر حفظ شدند.',
      ];
      if (summary.updatedTransactionsCount > 0) {
        details.push(
          `کد محصول در ${toPersianDigits(summary.updatedTransactionsCount)} تراکنش فروش دوره فعال همگام شد.`
        );
      }
      if (summary.updatedDepartmentOrderItemsCount > 0) {
        details.push(
          `کد محصول در ${toPersianDigits(summary.updatedDepartmentOrderItemsCount)} ردیف سفارش روزانه بخش‌ها همگام شد.`
        );
      }
      if (summary.updatedSurplusRecordsCount > 0) {
        details.push(
          `کد محصول در ${toPersianDigits(summary.updatedSurplusRecordsCount)} رکورد مازاد پایان روز همگام شد.`
        );
      }

      setNotice({
        type: 'success',
        title: 'مرتب‌سازی و شماره‌گذاری پشت‌سرهم کد محصولات با موفقیت انجام شد.',
        details,
      });
    } catch (err: any) {
      setNotice({
        type: 'error',
        title: err?.message || 'خطا در مرتب‌سازی کد محصولات',
      });
    }
  };

  return (
    <UnifiedModal
      open={open}
      onClose={onClose}
      title="پایش کالاهای تکراری و مرتب‌سازی کد محصولات"
      subtitle={`محدود به دوره مالی فعال (${activePeriodName}) · یکسان‌سازی کالاهای تکراری و شماره‌گذاری منظم کد اختصاصی کالا`}
      icon={<GitMerge className="w-5 h-5" />}
      maxWidthClass="max-w-7xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3 w-full">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {activeModalTab === 'duplicates'
              ? allGroups.length > 0
                ? `${toPersianDigits(allGroups.length)} گروه تکراری باقی‌مانده در دوره مالی فعال`
                : 'کاتالوگ دوره مالی فعال بدون کالای تکراری است'
              : `${toPersianDigits(renumberStats.totalCount)} محصول در دوره فعال · ${toPersianDigits(renumberStats.changedCount)} مورد دارای تغییر کد`}
          </div>
          <div className="flex items-center gap-2">
            <ErpButton variant="secondary" onClick={onClose}>
              بستن
            </ErpButton>
            {activeModalTab === 'duplicates' && selectedGroup && mergedDraft && (
              <ErpButton
                variant="primary"
                onClick={handleConfirmMerge}
                disabled={isMerging || duplicateProductsToRemove.length === 0}
                icon={
                  isMerging ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <GitMerge className="w-4 h-4" />
                  )
                }
              >
                {isMerging
                  ? 'در حال یکسان‌سازی...'
                  : `یکسان‌سازی و حذف ${toPersianDigits(duplicateProductsToRemove.length)} کالای تکراری`}
              </ErpButton>
            )}
            {activeModalTab === 'renumber' && onApplyRenumber && (
              <ErpButton
                variant="primary"
                onClick={handleConfirmRenumber}
                disabled={renumberStats.totalCount === 0}
                icon={<ListOrdered className="w-4 h-4" />}
              >
                {renumberStats.changedCount > 0
                  ? `اعمال مرتب‌سازی کد محصولات (${toPersianDigits(renumberStats.changedCount)} تغییر)`
                  : 'اعمال ترتیب جدول محصولات'}
              </ErpButton>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4 text-right">
        {/* Mode Switcher Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <button
            type="button"
            onClick={() => {
              setActiveModalTab('duplicates');
              setNotice(null);
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-black border transition-all cursor-pointer flex items-center gap-2 ${
              activeModalTab === 'duplicates'
                ? 'bg-rose-600 text-white border-rose-500 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <GitMerge className="w-4 h-4" />
            <span>پایش و ادغام کالاهای تکراری</span>
            <span
              className={`px-1.5 py-0.5 rounded-md text-[10px] tabular-nums ${
                activeModalTab === 'duplicates'
                  ? 'bg-white/20 text-white'
                  : allGroups.length > 0
                  ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                  : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {toPersianDigits(allGroups.length)}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveModalTab('renumber');
              setNotice(null);
            }}
            className={`px-3.5 py-2 rounded-xl text-xs font-black border transition-all cursor-pointer flex items-center gap-2 ${
              activeModalTab === 'renumber'
                ? 'bg-rose-600 text-white border-rose-500 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
            }`}
          >
            <ListOrdered className="w-4 h-4" />
            <span>مرتب‌سازی پشت‌سرهم کد محصول (p1, p2, ...)</span>
            <span
              className={`px-1.5 py-0.5 rounded-md text-[10px] tabular-nums ${
                activeModalTab === 'renumber'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {toPersianDigits(renumberStats.totalCount)}
            </span>
          </button>
        </div>

        {/* Inline Result Notice */}
        {notice && (
          <div
            className={`rounded-xl border p-3.5 text-xs ${
              notice.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-500/35 text-emerald-900 dark:text-emerald-100'
                : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-500/40 text-rose-900 dark:text-rose-100'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                {notice.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1">
                  <div className="font-black">{notice.title}</div>
                  {notice.details && notice.details.length > 0 && (
                    <ul className="list-disc pr-4 space-y-0.5 text-[11px] opacity-90">
                      {notice.details.map((line, idx) => (
                        <li key={idx}>{line}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-[11px] font-bold opacity-70 hover:opacity-100 cursor-pointer"
              >
                بستن
              </button>
            </div>
          </div>
        )}

        {activeModalTab === 'duplicates' ? (
          <>
        {/* Top Filter & Summary Strip */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-center bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
          <div className="lg:col-span-5 relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجو بر اساس نام کالا، کد حسابداری یا بارکد..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
            />
          </div>
          <div className="lg:col-span-7 flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: 'همه گروه‌ها', count: countsByReason.total },
                {
                  key: 'leading_zero_code',
                  label: 'تفاوت صفر ابتدایی کد',
                  count: countsByReason.leadingZero,
                },
                { key: 'exact_code', label: 'کد یکسان', count: countsByReason.exactCode },
                {
                  key: 'duplicate_name',
                  label: 'عنوان تکراری',
                  count: countsByReason.duplicateName,
                },
              ] as Array<{ key: ReasonFilter; label: string; count: number }>
            ).map((tab) => {
              const active = reasonFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setReasonFilter(tab.key)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer flex items-center gap-1.5 ${
                    active
                      ? 'bg-rose-600 text-white border-rose-500'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {toPersianDigits(tab.count)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Empty State */}
        {allGroups.length === 0 ? (
          <div className="rounded-2xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/70 dark:bg-emerald-950/20 p-10 text-center space-y-2.5">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h4 className="text-sm font-black text-slate-900 dark:text-slate-100">
              هیچ محصول نهایی تکراری در دوره مالی فعال یافت نشد
            </h4>
            <p className="text-xs text-slate-600 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
              تمام محصولات نهایی دوره «{activePeriodName}» از نظر کد حسابداری (با و بدون صفر ابتدایی)، کد یکسان و عنوان تکراری بررسی شدند و تداخلی مشاهده نشد.
            </p>
          </div>
        ) : filteredGroups.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            گروهی با فیلتر یا عبارت جستجوی فعلی یافت نشد.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Right Column: Duplicate Groups List */}
            <div className="lg:col-span-4 space-y-2 max-h-[64vh] overflow-y-auto pl-1">
              {filteredGroups.map((group) => {
                const isSelected = group.groupId === selectedGroup?.groupId;
                const distinctCodes: string[] = Array.from(
                  new Set(group.products.map((p) => String(p.accountId || 'بدون کد')))
                );
                return (
                  <button
                    key={group.groupId}
                    type="button"
                    onClick={() => setSelectedGroupId(group.groupId)}
                    className={`w-full text-right rounded-xl border p-3 transition-all cursor-pointer space-y-2 ${
                      isSelected
                        ? 'bg-rose-50/80 dark:bg-rose-950/25 border-rose-400 dark:border-rose-500/70 shadow-sm'
                        : 'bg-white dark:bg-slate-900/80 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-black text-xs text-slate-900 dark:text-slate-100 line-clamp-1">
                        {group.products[0]?.name || 'بدون نام'}
                      </div>
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0 tabular-nums">
                        {toPersianDigits(group.products.length)} کالا
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1 text-[11px] font-mono text-slate-600 dark:text-slate-300" dir="ltr">
                      {distinctCodes.map((code, idx) => (
                        <span
                          key={idx}
                          className={`px-1.5 py-0.5 rounded border ${
                            /^0+\d+$/.test(toEnglishDigits(code))
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-bold'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          {code}
                        </span>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                      <div className="flex flex-wrap gap-1">
                        {group.reasons.map((r) => (
                          <StatusText
                            key={r}
                            tone={
                              r === 'leading_zero_code'
                                ? 'warning'
                                : r === 'exact_code'
                                ? 'danger'
                                : 'info'
                            }
                            className="text-[10px]"
                          >
                            {REASON_LABELS[r]}
                          </StatusText>
                        ))}
                      </div>
                      {group.differingFieldKeys.length > 0 && (
                        <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400">
                          {toPersianDigits(group.differingFieldKeys.length)} فیلد متفاوت
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Left Column: Selected Group Inspection & Unification */}
            {selectedGroup && mergedDraft && (
              <div className="lg:col-span-8 space-y-4 max-h-[64vh] overflow-y-auto pl-1">
                {/* Step 1: Survivor & Included Products */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-rose-500" />
                      <h4 className="text-xs font-black text-slate-900 dark:text-slate-100">
                        ۱. انتخاب کالای اصلی (باقی‌مانده) و کالاهای ادغامی
                      </h4>
                    </div>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      کالای اصلی حفظ می‌شود و سایر کالاهای تیک‌خورده در آن ادغام و حذف می‌شوند
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {selectedGroup.products.map((prod) => {
                      const usage = selectedGroup.usageByProductId[prod.id];
                      const isSurvivor = prod.id === survivorId;
                      const isIncluded = includedIds.includes(prod.id);
                      return (
                        <div
                          key={prod.id}
                          className={`rounded-xl border p-3 transition-all space-y-2 ${
                            isSurvivor
                              ? 'bg-emerald-50/70 dark:bg-emerald-950/25 border-emerald-400 dark:border-emerald-500/60'
                              : isIncluded
                              ? 'bg-rose-50/40 dark:bg-rose-950/15 border-rose-200 dark:border-rose-500/35'
                              : 'bg-slate-50/60 dark:bg-slate-950/40 border-slate-200 dark:border-slate-800 opacity-60'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <label className="flex items-start gap-2 cursor-pointer min-w-0">
                              <input
                                type="radio"
                                name="duplicate-survivor"
                                checked={isSurvivor}
                                onChange={() => handleSelectSurvivor(prod.id)}
                                className="mt-1 accent-emerald-600 cursor-pointer"
                              />
                              <div className="min-w-0">
                                <div className="text-xs font-black text-slate-900 dark:text-slate-100 truncate">
                                  {prod.name || 'بدون نام'}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]">
                                  <span className="font-mono font-bold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700">
                                    کد: {prod.accountId || 'ندارد'}
                                  </span>
                                  {usage?.hasLeadingZeroAccountId && (
                                    <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-100 dark:bg-emerald-500/20 px-1.5 py-0.5 rounded">
                                      صفر ابتدایی (سپیدار)
                                    </span>
                                  )}
                                </div>
                              </div>
                            </label>

                            {isSurvivor ? (
                              <span className="text-[10px] font-black px-2 py-1 rounded-lg bg-emerald-600 text-white shrink-0">
                                کالای اصلی
                              </span>
                            ) : selectedGroup.products.length > 2 ? (
                              <label className="flex items-center gap-1 text-[10px] font-bold text-rose-700 dark:text-rose-300 cursor-pointer shrink-0">
                                <input
                                  type="checkbox"
                                  checked={isIncluded}
                                  onChange={() => handleToggleIncludeProduct(prod.id)}
                                  className="accent-rose-600 cursor-pointer"
                                />
                                <span>ادغام و حذف</span>
                              </label>
                            ) : (
                              <span className="text-[10px] font-bold px-2 py-1 rounded-lg bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 shrink-0 flex items-center gap-1">
                                <Trash2 className="w-3 h-3" />
                                ادغام و حذف
                              </span>
                            )}
                          </div>

                          {/* Usage counters */}
                          {usage && (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2 border-t border-slate-200/70 dark:border-slate-800 text-[10px] text-slate-600 dark:text-slate-400">
                              <span>
                                فروش ماهانه:{' '}
                                <strong className="text-slate-800 dark:text-slate-200">
                                  {toPersianDigits(usage.salesCount)}
                                </strong>
                              </span>
                              <span>
                                تراکنش:{' '}
                                <strong className="text-slate-800 dark:text-slate-200">
                                  {toPersianDigits(usage.transactionsCount)}
                                </strong>
                              </span>
                              <span>
                                فرمول:{' '}
                                <strong className="text-slate-800 dark:text-slate-200">
                                  {toPersianDigits(usage.formulasCount)}
                                </strong>
                              </span>
                              <span>
                                تولید:{' '}
                                <strong className="text-slate-800 dark:text-slate-200">
                                  {toPersianDigits(usage.productionRefsCount)}
                                </strong>
                              </span>
                              <span>
                                دیبال:{' '}
                                <strong className="text-slate-800 dark:text-slate-200">
                                  {toPersianDigits(usage.dibalRefsCount)}
                                </strong>
                              </span>
                              {usage.digitalMenuEnabled && (
                                <span className="text-cyan-600 dark:text-cyan-400 font-bold">
                                  منوی دیجیتال ✓
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Step 2: Field-by-Field Comparison & Editable Unification Table */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
                    <div className="flex items-center gap-2">
                      <ArrowLeftRight className="w-4 h-4 text-amber-500" />
                      <h4 className="text-xs font-black text-slate-900 dark:text-slate-100">
                        ۲. مقایسه و یکسان‌سازی فیلدها
                      </h4>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        (با کلیک روی هر سلول، مقدار آن به ستون نهایی منتقل می‌شود)
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setOnlyDifferingFields((v) => !v)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer flex items-center gap-1 ${
                          onlyDifferingFields
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-400/50'
                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <Filter className="w-3 h-3" />
                        {onlyDifferingFields ? 'نمایش همه فیلدها' : 'فقط فیلدهای متفاوت'}
                      </button>
                      <button
                        type="button"
                        onClick={handleResetDraftToRecommended}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-bold border border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 transition-colors cursor-pointer flex items-center gap-1"
                        title="بازگردانی مقادیر پیشنهادی با حفظ کد دارای صفر ابتدایی و تکمیل فیلدهای خالی"
                      >
                        <Sparkles className="w-3 h-3" />
                        پیشنهاد خودکار
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-right border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-100/80 dark:bg-slate-950/70 text-[11px] text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                          <th className="py-2 px-3 font-black whitespace-nowrap w-44">فیلد کالا</th>
                          {includedProducts.map((p) => (
                            <th
                              key={p.id}
                              className="py-2 px-2.5 font-bold whitespace-nowrap min-w-[140px]"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${
                                    p.id === survivorId ? 'bg-emerald-500' : 'bg-rose-400'
                                  }`}
                                />
                                <span className="truncate max-w-[130px]">
                                  {p.id === survivorId ? 'اصلی' : 'تکراری'} ({p.accountId || '—'})
                                </span>
                              </div>
                            </th>
                          ))}
                          <th className="py-2 px-3 font-black whitespace-nowrap min-w-[210px] bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200">
                            مقدار نهایی یکسان‌شده
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {visibleFields.map((field) => {
                          const isDiff = differingFieldSet.has(String(field.key));
                          const draftVal = mergedDraft[field.key];
                          return (
                            <tr
                              key={String(field.key)}
                              className={
                                isDiff
                                  ? 'bg-amber-50/50 dark:bg-amber-950/15'
                                  : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/30'
                              }
                            >
                              <td className="py-2 px-3 align-middle">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-bold text-slate-800 dark:text-slate-200">
                                    {field.label}
                                  </span>
                                  {isDiff && (
                                    <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-700 dark:text-amber-300">
                                      متفاوت
                                    </span>
                                  )}
                                </div>
                                {field.hint && (
                                  <div className="text-[10px] text-slate-400 mt-0.5">
                                    {field.hint}
                                  </div>
                                )}
                              </td>

                              {includedProducts.map((p) => {
                                const rawVal = p[field.key];
                                const formatted = formatFieldDisplay(field, rawVal);
                                const isSameAsDraft =
                                  String(rawVal ?? '').trim() === String(draftVal ?? '').trim();
                                return (
                                  <td key={p.id} className="py-1.5 px-2.5 align-middle">
                                    <button
                                      type="button"
                                      onClick={() => updateDraftField(field.key, rawVal)}
                                      title="برای انتخاب این مقدار کلیک کنید"
                                      className={`w-full text-right px-2 py-1 rounded-lg border text-[11px] transition-colors cursor-pointer flex items-center justify-between gap-1 ${
                                        isSameAsDraft
                                          ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-300/70 dark:border-emerald-500/40 text-emerald-800 dark:text-emerald-200 font-bold'
                                          : 'bg-white/70 dark:bg-slate-900/70 border-slate-200/80 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-amber-400'
                                      } ${field.mono ? 'font-mono' : ''}`}
                                    >
                                      <span className="truncate">{formatted}</span>
                                      {isSameAsDraft ? (
                                        <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                                      ) : (
                                        <Copy className="w-3 h-3 opacity-40 shrink-0" />
                                      )}
                                    </button>
                                  </td>
                                );
                              })}

                              <td className="py-1.5 px-3 align-middle bg-emerald-50/30 dark:bg-emerald-950/15">
                                {field.inputType === 'boolean' ? (
                                  <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-700 dark:text-slate-200">
                                    <input
                                      type="checkbox"
                                      checked={Boolean(draftVal)}
                                      onChange={(e) =>
                                        updateDraftField(field.key, e.target.checked)
                                      }
                                      className="accent-emerald-600 cursor-pointer"
                                    />
                                    <span>{draftVal ? 'بله' : 'خیر'}</span>
                                  </label>
                                ) : field.inputType === 'select' ? (
                                  <select
                                    value={String(draftVal ?? '')}
                                    onChange={(e) =>
                                      updateDraftField(
                                        field.key,
                                        e.target.value || undefined
                                      )
                                    }
                                    className="w-full px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                                  >
                                    {field.key === 'categoryId' && (
                                      <>
                                        <option value="">— انتخاب گروه —</option>
                                        {categories.map((c) => (
                                          <option key={c.id} value={c.id}>
                                            {c.name}
                                          </option>
                                        ))}
                                      </>
                                    )}
                                    {field.key === 'unit' &&
                                      UNIT_OPTIONS.map((u) => (
                                        <option key={u} value={u}>
                                          {u}
                                        </option>
                                      ))}
                                    {field.key === 'barcodeType' &&
                                      barcodeProfileOptions.map((opt) => (
                                        <option key={opt.value} value={opt.value}>
                                          {opt.label}
                                        </option>
                                      ))}
                                    {field.key === 'packageType' &&
                                      packagingOptions.map((pk) => (
                                        <option key={pk} value={pk}>
                                          {pk}
                                        </option>
                                      ))}
                                    {field.key === 'productSupplyType' && (
                                      <>
                                        <option value="">پیش‌فرض گروه</option>
                                        {Object.entries(PRODUCT_SUPPLY_TYPE_LABELS).map(
                                          ([val, lbl]) => (
                                            <option key={val} value={val}>
                                              {lbl}
                                            </option>
                                          )
                                        )}
                                      </>
                                    )}
                                    {field.key === 'linkedItemId' && (
                                      <>
                                        <option value="">بدون اتصال به انبار</option>
                                        {inventoryItems.map((it) => (
                                          <option key={it.id} value={it.id}>
                                            {it.name} {it.code ? `(${it.code})` : ''}
                                          </option>
                                        ))}
                                      </>
                                    )}
                                  </select>
                                ) : field.inputType === 'number' && field.isRial ? (
                                  <RialInput
                                    value={
                                      draftVal === undefined || draftVal === null
                                        ? ''
                                        : Number(draftVal)
                                    }
                                    onNumericChange={(numOrNull) => {
                                      updateDraftField(
                                        field.key,
                                        numOrNull === null ? undefined : numOrNull
                                      );
                                    }}
                                    dir="ltr"
                                    className="w-full px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-mono text-left text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                                  />
                                ) : field.inputType === 'number' ? (
                                  <input
                                    type="number"
                                    value={
                                      draftVal === undefined || draftVal === null
                                        ? ''
                                        : Number(draftVal)
                                    }
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      updateDraftField(
                                        field.key,
                                        raw === '' ? undefined : Number(raw)
                                      );
                                    }}
                                    dir="ltr"
                                    className="w-full px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-mono text-left text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                                  />
                                ) : (
                                  <input
                                    type="text"
                                    value={String(draftVal ?? '')}
                                    onChange={(e) =>
                                      updateDraftField(field.key, e.target.value)
                                    }
                                    dir={field.mono ? 'ltr' : 'rtl'}
                                    className={`w-full px-2 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500 ${
                                      field.mono ? 'font-mono text-left' : ''
                                    }`}
                                  />
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Step 3: Impact Preview */}
                <div className="rounded-xl border border-cyan-200 dark:border-cyan-500/30 bg-cyan-50/60 dark:bg-cyan-950/20 p-3.5 space-y-2">
                  <div className="text-xs font-black text-cyan-900 dark:text-cyan-200 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                    <span>۳. پیش‌نمایش اثر یکسان‌سازی روی سایر بخش‌های سیستم (دوره فعال)</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                    <div>
                      • حذف{' '}
                      <strong className="text-rose-600 dark:text-rose-400">
                        {toPersianDigits(impactPreview.removeCount)}
                      </strong>{' '}
                      کالای تکراری و حفظ کد حسابداری{' '}
                      <strong className="font-mono text-emerald-700 dark:text-emerald-300">
                        {mergedDraft.accountId || '—'}
                      </strong>
                    </div>
                    <div>
                      • ادغام و جمع‌کردن فروش‌های ماهانه هم‌ماه:{' '}
                      <strong>{toPersianDigits(impactPreview.salesToMerge)} ردیف</strong>
                    </div>
                    <div>
                      • انتقال تراکنش‌های فروش:{' '}
                      <strong>{toPersianDigits(impactPreview.txToRemap)} تراکنش</strong>
                    </div>
                    <div>
                      • فرمول تولید:{' '}
                      <strong>
                        {impactPreview.survivorHasFormula
                          ? 'فرمول کالای اصلی حفظ و کلید آن بروزرسانی می‌شود'
                          : impactPreview.duplicateHasFormula
                          ? 'فرمول کالای تکراری به کالای اصلی منتقل می‌شود'
                          : 'فرمول ثبت‌شده‌ای وجود ندارد'}
                      </strong>
                    </div>
                    <div>
                      • ارجاعات تولید، دیبال و منوی دیجیتال:{' '}
                      <strong>
                        {toPersianDigits(
                          impactPreview.productionToRemap +
                            impactPreview.dibalToRemap +
                            impactPreview.digitalMenuToRemap
                        )}{' '}
                        مورد
                      </strong>
                    </div>
                    <div>
                      • ماژول صندوق سپیدار:{' '}
                      <strong>انتقال خودکار تمام کالاهای تطبیق‌یافته به کالای اصلی</strong>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
          </>
        ) : (
          <div className="space-y-4">
            {/* Gentle tip if duplicates remain */}
            {allGroups.length > 0 && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-500/35 bg-amber-50/70 dark:bg-amber-950/25 p-3 text-xs text-amber-900 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                  <span>
                    هنوز <strong>{toPersianDigits(allGroups.length)} گروه کالای تکراری</strong> در دوره فعال وجود دارد. پیشنهاد می‌شود ابتدا آن‌ها را ادغام کنید تا شماره‌گذاری کد محصولات پس از حذف موارد اضافه انجام شود.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveModalTab('duplicates')}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-800 dark:text-amber-200 font-bold text-[11px] cursor-pointer"
                >
                  رفتن به تب تکراری‌ها
                </button>
              </div>
            )}

            {/* Renumbering Controls */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    پیشوند کد محصول
                  </label>
                  <input
                    type="text"
                    value={renumberOptions.prefix}
                    onChange={(e) =>
                      setRenumberOptions((prev) => ({
                        ...prev,
                        prefix: e.target.value.slice(0, 20),
                      }))
                    }
                    dir="ltr"
                    placeholder="p"
                    className="w-full px-3 py-2 text-xs font-mono text-left rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
                  />
                </div>

                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    شماره شروع
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={renumberOptions.startNumber}
                    onChange={(e) =>
                      setRenumberOptions((prev) => ({
                        ...prev,
                        startNumber: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    dir="ltr"
                    className="w-full px-3 py-2 text-xs font-mono text-left rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
                  />
                </div>

                <div className="lg:col-span-3">
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    تعداد رقم (صفر ابتدایی)
                  </label>
                  <select
                    value={renumberOptions.padLength}
                    onChange={(e) =>
                      setRenumberOptions((prev) => ({
                        ...prev,
                        padLength: Number(e.target.value) || 0,
                      }))
                    }
                    className="w-full px-3 py-2 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
                  >
                    <option value={0}>بدون صفر اضافی (p1، p2، p3)</option>
                    <option value={2}>حداقل ۲ رقم (p01، p02)</option>
                    <option value={3}>حداقل ۳ رقم (p001، p002)</option>
                    <option value={4}>حداقل ۴ رقم (p0001، p0002)</option>
                  </select>
                </div>

                <div className="lg:col-span-5">
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    مبنای مرتب‌سازی کالاها
                  </label>
                  <select
                    value={renumberOptions.sortBy}
                    onChange={(e) =>
                      setRenumberOptions((prev) => ({
                        ...prev,
                        sortBy: e.target.value as ProductCodeSortOrder,
                      }))
                    }
                    className="w-full px-3 py-2 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
                  >
                    <option value="category_then_name">
                      ابتدا بر اساس گروه کالا، سپس حروف الفبای نام محصول (پیشنهادی)
                    </option>
                    <option value="name">بر اساس حروف الفبای نام محصول در کل کاتالوگ</option>
                    <option value="account_id">بر اساس کد حسابداری (سپیدار) به‌صورت صعودی</option>
                    <option value="current_order">حفظ ترتیب فعلی کالاها در جدول</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
                  <span className="font-bold">نمونه کدهای تولیدی:</span>
                  <div className="flex items-center gap-1.5 font-mono" dir="ltr">
                    {sampleRenumberCodes.map((code, idx) => (
                      <span
                        key={idx}
                        className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-bold text-[11px]"
                      >
                        {code}
                      </span>
                    ))}
                    <span className="text-slate-400">...</span>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-emerald-700 dark:text-emerald-300 font-bold">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>
                    فقط «کد محصول» تغییر می‌کند؛ کد حسابداری سپیدار، فرمول‌ها و اتصال‌های سپیدار دست‌نخورده می‌مانند.
                  </span>
                </div>
              </div>

              {renumberStats.noBarcodeChangedCount > 0 && (
                <div className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                  <Info className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    تعداد {toPersianDigits(renumberStats.noBarcodeChangedCount)} کالا بدون بارکد مجزا هستند؛ در صورت چاپ برچسب قفسه مبتنی بر کد محصول، پس از مرتب‌سازی برچسب آن‌ها را مجدد چاپ کنید.
                  </span>
                </div>
              )}
            </div>

            {/* Preview Search & Filter */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[220px] max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={renumberSearch}
                  onChange={(e) => setRenumberSearch(e.target.value)}
                  placeholder="جستجو در پیش‌نمایش (نام، گروه، کد فعلی، کد جدید، کد حسابداری)..."
                  className="w-full pr-9 pl-3 py-2 text-xs rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyChangedCodes}
                  onChange={(e) => setOnlyChangedCodes(e.target.checked)}
                  className="accent-rose-600 cursor-pointer"
                />
                <span>
                  فقط کالاهای دارای تغییر کد ({toPersianDigits(renumberStats.changedCount)})
                </span>
              </label>
            </div>

            {/* Before -> After Preview Table */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
              <div className="max-h-[46vh] overflow-auto">
                <table className="w-full text-right border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="py-2.5 px-3 font-black w-14 text-center">ردیف</th>
                      <th className="py-2.5 px-3 font-black">گروه کالا</th>
                      <th className="py-2.5 px-3 font-black">نام محصول نهایی</th>
                      <th className="py-2.5 px-3 font-black">کد حسابداری (ثابت)</th>
                      <th className="py-2.5 px-3 font-black">کد فعلی محصول</th>
                      <th className="py-2.5 px-3 font-black bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200">
                        کد جدید مرتب‌شده
                      </th>
                      <th className="py-2.5 px-3 font-black text-center">وضعیت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {filteredRenumberRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={7}
                          className="py-8 text-center text-xs text-slate-500 dark:text-slate-400"
                        >
                          محصولی مطابق فیلتر فعلی یافت نشد.
                        </td>
                      </tr>
                    ) : (
                      filteredRenumberRows.map((row, idx) => (
                        <tr
                          key={row.productId}
                          className={
                            row.changed
                              ? 'bg-amber-50/35 dark:bg-amber-950/10 hover:bg-amber-50/60 dark:hover:bg-amber-950/20'
                              : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/30'
                          }
                        >
                          <td className="py-2 px-3 text-center text-[11px] text-slate-400 tabular-nums">
                            {toPersianDigits(idx + 1)}
                          </td>
                          <td className="py-2 px-3 text-slate-600 dark:text-slate-300">
                            {row.categoryName}
                          </td>
                          <td className="py-2 px-3 font-bold text-slate-900 dark:text-slate-100">
                            {row.name}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-500 dark:text-slate-400" dir="ltr">
                            {row.accountId || '—'}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300" dir="ltr">
                            {row.oldCode || '—'}
                          </td>
                          <td
                            className="py-2 px-3 font-mono font-black text-emerald-700 dark:text-emerald-300 bg-emerald-50/30 dark:bg-emerald-950/15"
                            dir="ltr"
                          >
                            {row.newCode}
                          </td>
                          <td className="py-2 px-3 text-center">
                            {row.changed ? (
                              <StatusText tone="warning" className="text-[10px]">
                                تغییر کد
                              </StatusText>
                            ) : (
                              <StatusText tone="success" className="text-[10px]">
                                مرتب
                              </StatusText>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </UnifiedModal>
  );
};
