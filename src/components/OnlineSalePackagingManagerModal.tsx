/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Admin Management Modal for Online Store Product Sale Types & Allowed Packaging:
 *  - Mode 'product': Dedicated per-product editor for sale types + nested packaging options
 *  - Mode 'bulk': Bulk apply to selected products or a category, plus Copy from one product to others
 *  - Live preview of affected products & automatic preservation of custom per-product overrides
 */

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Box,
  Check,
  CheckCircle2,
  Copy,
  Layers,
  Package,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  calculateSaleTypeLinePricing,
  computeBaseEquivalentQty,
  formatBaseQtyFa,
  resolveLiveErpPriceRials,
  sanitizeProductSaleTypes,
  type DigitalMenuCategory,
  type DigitalMenuProductSetting,
  type ErpProductLike,
  type PackagingCapacityUnit,
  type ProductPackagingOption,
  type ProductSaleTypeConfig,
  type ProductSaleTypeMode,
  type ProductSaleUnit,
} from '../shared/digitalMenu';
import { formatMoneyFa, type CurrencyDisplayMode } from '../shared/currency';

export interface CatalogProductEntry {
  product: ErpProductLike;
  setting: DigitalMenuProductSetting;
}

interface OnlineSalePackagingManagerModalProps {
  open: boolean;
  mode: 'product' | 'bulk';
  currencyMode: CurrencyDisplayMode;
  targetEntry?: CatalogProductEntry | null;
  allEntries: CatalogProductEntry[];
  categories: DigitalMenuCategory[];
  initialSelectedProductIds?: string[];
  onClose: () => void;
  onSaveProductSaleTypes: (
    productId: string,
    saleTypes: ProductSaleTypeConfig[],
    hasCustomOnlineSaleTypes: boolean
  ) => void;
  onBulkApplySaleTypes: (
    updates: Record<string, { onlineSaleTypes: ProductSaleTypeConfig[]; hasCustomOnlineSaleTypes: boolean }>,
    summaryMessage: string
  ) => void;
}

const makeId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function cloneWithFreshIds(saleTypes: ProductSaleTypeConfig[]): ProductSaleTypeConfig[] {
  return saleTypes.map((st, idx) => ({
    ...st,
    id: makeId(`st${idx}`),
    packagingOptions: (st.packagingOptions || []).map((p, pi) => ({
      ...p,
      id: makeId(`pkg${pi}`),
    })),
  }));
}

function buildWeightPreset(
  title: string,
  saleQuantity: number,
  saleUnit: 'گرم' | 'کیلو',
  baseUnit: string,
  defaultPkgTitle: string,
  defaultPkgFeeRial: number
): ProductSaleTypeConfig {
  return {
    id: makeId('st'),
    title,
    mode: 'weight',
    saleUnit,
    saleQuantity,
    baseEquivalentQty: computeBaseEquivalentQty(baseUnit, 'weight', saleUnit, saleQuantity),
    isActive: true,
    isDefault: false,
    displayOrder: 10,
    packagingOptions: [
      {
        id: makeId('pkg'),
        title: defaultPkgTitle,
        feeRial: defaultPkgFeeRial,
        isActive: true,
        isDefault: true,
        capacityValue: saleQuantity,
        capacityUnit: saleUnit,
        displayOrder: 10,
      },
    ],
  };
}

function buildCountPreset(
  title: string,
  saleQuantity: number,
  saleUnit: 'عدد' | 'بسته' | 'پرس',
  baseEquivalentQty: number,
  mode: ProductSaleTypeMode,
  defaultPkgTitle: string,
  defaultPkgFeeRial: number
): ProductSaleTypeConfig {
  return {
    id: makeId('st'),
    title,
    mode,
    saleUnit,
    saleQuantity,
    baseEquivalentQty,
    isActive: true,
    isDefault: false,
    displayOrder: 10,
    packagingOptions: [
      {
        id: makeId('pkg'),
        title: defaultPkgTitle,
        feeRial: defaultPkgFeeRial,
        isActive: true,
        isDefault: true,
        capacityValue: baseEquivalentQty,
        capacityUnit: saleUnit === 'پرس' ? 'پرس' : 'عدد',
        displayOrder: 10,
      },
    ],
  };
}

const PACKAGING_QUICK_PRESETS: Array<{ title: string; feeRial: number }> = [
  { title: 'جعبه کوچک', feeRial: 250_000 },
  { title: 'جعبه بزرگ', feeRial: 400_000 },
  { title: 'بسته‌بندی نایلونی', feeRial: 0 },
  { title: 'ظرف مخصوص ارسال', feeRial: 300_000 },
  { title: 'پاکت کرافت', feeRial: 150_000 },
];

export const OnlineSalePackagingManagerModal: React.FC<OnlineSalePackagingManagerModalProps> = ({
  open,
  mode,
  currencyMode,
  targetEntry,
  allEntries,
  categories,
  initialSelectedProductIds = [],
  onClose,
  onSaveProductSaleTypes,
  onBulkApplySaleTypes,
}) => {
  // Single-product editor state
  const [draftSaleTypes, setDraftSaleTypes] = useState<ProductSaleTypeConfig[]>([]);
  const [markAsCustom, setMarkAsCustom] = useState<boolean>(true);

  // Bulk / Copy modal state
  const [bulkTab, setBulkTab] = useState<'bulk' | 'copy'>('bulk');
  const [bulkOperation, setBulkOperation] = useState<'replace_all' | 'append_packaging'>('replace_all');
  const [bulkScope, setBulkScope] = useState<'selected' | 'category'>('selected');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('');
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [targetSearch, setTargetSearch] = useState<string>('');
  const [preserveCustom, setPreserveCustom] = useState<boolean>(true);
  const [bulkTemplateBaseUnit, setBulkTemplateBaseUnit] = useState<'کیلو' | 'عدد'>('کیلو');
  const [bulkTemplateSaleTypes, setBulkTemplateSaleTypes] = useState<ProductSaleTypeConfig[]>([]);
  const [bulkPkgDraft, setBulkPkgDraft] = useState<{
    title: string;
    feeRial: number;
    capacityValue: string;
    capacityUnit: PackagingCapacityUnit;
    isDefault: boolean;
  }>({
    title: 'جعبه کوچک',
    feeRial: 250_000,
    capacityValue: '',
    capacityUnit: 'گرم',
    isDefault: false,
  });

  // Copy tab state
  const [copySourceProductId, setCopySourceProductId] = useState<string>('');

  const configuredSourceEntries = useMemo(
    () => allEntries.filter((e) => (e.setting.onlineSaleTypes || []).length > 0),
    [allEntries]
  );

  // Reset state whenever modal opens or target changes
  useEffect(() => {
    if (!open) return;
    if (mode === 'product' && targetEntry) {
      const existing = sanitizeProductSaleTypes(
        targetEntry.setting.onlineSaleTypes || [],
        targetEntry.product.unit || 'عدد'
      );
      setDraftSaleTypes(existing);
      setMarkAsCustom(
        existing.length > 0 ? targetEntry.setting.hasCustomOnlineSaleTypes !== false : false
      );
    } else if (mode === 'bulk') {
      setBulkTab('bulk');
      setBulkOperation('replace_all');
      setSelectedProductIds(initialSelectedProductIds);
      setBulkScope(initialSelectedProductIds.length > 0 ? 'selected' : 'category');
      setSelectedCategoryId(categories[0]?.id || '');
      setPreserveCustom(true);
      setTargetSearch('');
      setBulkTemplateBaseUnit('کیلو');
      setBulkTemplateSaleTypes([
        {
          ...buildWeightPreset('۲۵۰ گرم', 250, 'گرم', 'کیلو', 'جعبه کوچک', 250_000),
          isDefault: true,
          displayOrder: 10,
        },
        {
          ...buildWeightPreset('۵۰۰ گرم', 500, 'گرم', 'کیلو', 'جعبه متوسط', 350_000),
          displayOrder: 20,
        },
      ]);
      setCopySourceProductId(configuredSourceEntries[0]?.product.id || '');
    }
  }, [open, mode, targetEntry, initialSelectedProductIds, categories, configuredSourceEntries]);

  const activeBaseUnit =
    mode === 'product'
      ? targetEntry?.product.unit === 'کیلو'
        ? 'کیلو'
        : 'عدد'
      : bulkTemplateBaseUnit;

  const activeLivePriceRial =
    mode === 'product' && targetEntry ? resolveLiveErpPriceRials(targetEntry.product) : 0;

  // Generic SaleType list mutators (works for both Product mode and Bulk Template mode)
  const updateSaleTypeList = (
    updater: (prev: ProductSaleTypeConfig[]) => ProductSaleTypeConfig[]
  ) => {
    if (mode === 'product') {
      setDraftSaleTypes((prev) => updater(prev));
    } else {
      setBulkTemplateSaleTypes((prev) => updater(prev));
    }
  };

  const currentList = mode === 'product' ? draftSaleTypes : bulkTemplateSaleTypes;

  const handleAddSaleType = (preset?: ProductSaleTypeConfig) => {
    updateSaleTypeList((prev) => {
      const nextOrder = (prev.length + 1) * 10;
      const item: ProductSaleTypeConfig = preset
        ? { ...preset, displayOrder: nextOrder, isDefault: prev.length === 0 }
        : {
            id: makeId('st'),
            title: activeBaseUnit === 'کیلو' ? '۵۰۰ گرم' : '۱ عدد',
            mode: activeBaseUnit === 'کیلو' ? 'weight' : 'count',
            saleUnit: activeBaseUnit === 'کیلو' ? 'گرم' : 'عدد',
            saleQuantity: activeBaseUnit === 'کیلو' ? 500 : 1,
            baseEquivalentQty: activeBaseUnit === 'کیلو' ? 0.5 : 1,
            isActive: true,
            isDefault: prev.length === 0,
            displayOrder: nextOrder,
            packagingOptions: [
              {
                id: makeId('pkg'),
                title: 'بسته‌بندی استاندارد',
                feeRial: 0,
                isActive: true,
                isDefault: true,
                displayOrder: 10,
              },
            ],
          };
      return [...prev, item];
    });
  };

  const handlePatchSaleType = (
    stId: string,
    patch: Partial<ProductSaleTypeConfig>,
    recomputeBase = false
  ) => {
    updateSaleTypeList((prev) =>
      prev.map((st) => {
        if (st.id !== stId) {
          if (patch.isDefault) return { ...st, isDefault: false };
          return st;
        }
        const merged = { ...st, ...patch };
        if (recomputeBase) {
          merged.baseEquivalentQty = computeBaseEquivalentQty(
            activeBaseUnit,
            merged.mode,
            merged.saleUnit,
            merged.saleQuantity,
            merged.saleUnit === 'بسته' || merged.saleUnit === 'پرس' || merged.saleUnit === 'سایر'
              ? merged.baseEquivalentQty
              : undefined
          );
        }
        return merged;
      })
    );
  };

  const handleDeleteSaleType = (stId: string) => {
    updateSaleTypeList((prev) => {
      const next = prev.filter((s) => s.id !== stId);
      if (next.length > 0 && !next.some((s) => s.isDefault && s.isActive)) {
        const firstActive = next.find((s) => s.isActive) || next[0];
        firstActive.isDefault = true;
      }
      return next;
    });
  };

  const handleMoveSaleType = (idx: number, dir: -1 | 1) => {
    updateSaleTypeList((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return copy.map((s, i) => ({ ...s, displayOrder: (i + 1) * 10 }));
    });
  };

  const handleAddPackaging = (stId: string, preset?: { title: string; feeRial: number }) => {
    updateSaleTypeList((prev) =>
      prev.map((st) => {
        if (st.id !== stId) return st;
        const nextOrder = (st.packagingOptions.length + 1) * 10;
        const pkg: ProductPackagingOption = {
          id: makeId('pkg'),
          title: preset?.title || 'جعبه جدید',
          feeRial: preset?.feeRial ?? 0,
          isActive: true,
          isDefault: st.packagingOptions.length === 0,
          displayOrder: nextOrder,
        };
        return { ...st, packagingOptions: [...st.packagingOptions, pkg] };
      })
    );
  };

  const handlePatchPackaging = (
    stId: string,
    pkgId: string,
    patch: Partial<ProductPackagingOption>
  ) => {
    updateSaleTypeList((prev) =>
      prev.map((st) => {
        if (st.id !== stId) return st;
        return {
          ...st,
          packagingOptions: st.packagingOptions.map((pkg) => {
            if (pkg.id !== pkgId) {
              if (patch.isDefault) return { ...pkg, isDefault: false };
              return pkg;
            }
            return { ...pkg, ...patch };
          }),
        };
      })
    );
  };

  const handleDeletePackaging = (stId: string, pkgId: string) => {
    updateSaleTypeList((prev) =>
      prev.map((st) => {
        if (st.id !== stId) return st;
        const next = st.packagingOptions.filter((p) => p.id !== pkgId);
        if (next.length > 0 && !next.some((p) => p.isDefault && p.isActive)) {
          const firstActive = next.find((p) => p.isActive) || next[0];
          firstActive.isDefault = true;
        }
        return { ...st, packagingOptions: next };
      })
    );
  };

  // Resolve target entries for Bulk Apply or Copy preview
  const targetEntriesPreview = useMemo(() => {
    let candidates: CatalogProductEntry[] = [];
    if (bulkScope === 'category') {
      candidates = selectedCategoryId
        ? allEntries.filter(
            (e) =>
              e.setting.menuCategoryId === selectedCategoryId ||
              e.setting.menuSubcategoryId === selectedCategoryId
          )
        : [];
    } else {
      const idSet = new Set(selectedProductIds);
      candidates = allEntries.filter((e) => idSet.has(e.product.id));
    }

    if (bulkTab === 'copy' && copySourceProductId) {
      candidates = candidates.filter((e) => e.product.id !== copySourceProductId);
    }

    const sourceEntry =
      bulkTab === 'copy'
        ? allEntries.find((e) => e.product.id === copySourceProductId) || null
        : null;
    const expectedBaseUnit =
      bulkTab === 'copy'
        ? sourceEntry?.product.unit === 'کیلو'
          ? 'کیلو'
          : 'عدد'
        : bulkOperation === 'replace_all'
        ? bulkTemplateBaseUnit
        : null;

    return candidates.map((entry) => {
      const hasCustom = Boolean(
        entry.setting.hasCustomOnlineSaleTypes && (entry.setting.onlineSaleTypes || []).length > 0
      );
      const skippedDueToCustom = preserveCustom && hasCustom;
      const entryUnit = entry.product.unit === 'کیلو' ? 'کیلو' : 'عدد';
      const unitMismatch = Boolean(expectedBaseUnit && entryUnit !== expectedBaseUnit);
      return {
        entry,
        hasCustom,
        skippedDueToCustom,
        unitMismatch,
        willApply: !skippedDueToCustom,
      };
    });
  }, [
    allEntries,
    bulkScope,
    selectedCategoryId,
    selectedProductIds,
    bulkTab,
    copySourceProductId,
    bulkOperation,
    bulkTemplateBaseUnit,
    preserveCustom,
  ]);

  const filteredPickerEntries = useMemo(() => {
    const q = targetSearch.trim().toLowerCase();
    return allEntries.filter((e) => {
      if (bulkTab === 'copy' && e.product.id === copySourceProductId) return false;
      if (!q) return true;
      return (
        (e.setting.nameFaOverride || e.product.name).toLowerCase().includes(q) ||
        String(e.product.code || '').toLowerCase().includes(q)
      );
    });
  }, [allEntries, targetSearch, bulkTab, copySourceProductId]);

  const applicableCount = targetEntriesPreview.filter((x) => x.willApply).length;
  const skippedCustomCount = targetEntriesPreview.filter((x) => x.skippedDueToCustom).length;

  const handleConfirmSingleProductSave = () => {
    if (!targetEntry) return;
    const sanitized = sanitizeProductSaleTypes(
      draftSaleTypes,
      targetEntry.product.unit || 'عدد'
    );
    onSaveProductSaleTypes(
      targetEntry.product.id,
      sanitized,
      sanitized.length > 0 ? markAsCustom : false
    );
    onClose();
  };

  const handleConfirmBulkApply = () => {
    const updates: Record<
      string,
      { onlineSaleTypes: ProductSaleTypeConfig[]; hasCustomOnlineSaleTypes: boolean }
    > = {};

    if (bulkTab === 'copy') {
      const sourceEntry = allEntries.find((e) => e.product.id === copySourceProductId);
      if (!sourceEntry || (sourceEntry.setting.onlineSaleTypes || []).length === 0) return;

      for (const row of targetEntriesPreview) {
        if (!row.willApply) continue;
        const cloned = sanitizeProductSaleTypes(
          cloneWithFreshIds(sourceEntry.setting.onlineSaleTypes || []),
          row.entry.product.unit || 'عدد'
        );
        updates[row.entry.product.id] = {
          onlineSaleTypes: cloned,
          hasCustomOnlineSaleTypes: false,
        };
      }
      const count = Object.keys(updates).length;
      if (count === 0) return;
      onBulkApplySaleTypes(
        updates,
        `انواع فروش و بسته‌بندی از «${sourceEntry.setting.nameFaOverride || sourceEntry.product.name}» روی ${count} محصول کپی شد${skippedCustomCount > 0 ? ` (${skippedCustomCount} محصول با تنظیم اختصاصی حفظ شد)` : ''}.`
      );
      onClose();
      return;
    }

    // Bulk Tab
    if (bulkOperation === 'replace_all') {
      const sanitizedTemplate = sanitizeProductSaleTypes(bulkTemplateSaleTypes, bulkTemplateBaseUnit);
      for (const row of targetEntriesPreview) {
        if (!row.willApply) continue;
        const cloned = sanitizeProductSaleTypes(
          cloneWithFreshIds(sanitizedTemplate),
          row.entry.product.unit || 'عدد'
        );
        updates[row.entry.product.id] = {
          onlineSaleTypes: cloned,
          hasCustomOnlineSaleTypes: false,
        };
      }
      const count = Object.keys(updates).length;
      if (count === 0) return;
      onBulkApplySaleTypes(
        updates,
        `تنظیمات انواع فروش و بسته‌بندی روی ${count} محصول اعمال شد${skippedCustomCount > 0 ? ` (${skippedCustomCount} محصول با تنظیم اختصاصی حفظ شد)` : ''}.`
      );
      onClose();
      return;
    }

    // Operation: append_packaging to existing sale types of target products
    const pkgTitle = bulkPkgDraft.title.trim();
    if (!pkgTitle) return;
    const capValNum = Number(bulkPkgDraft.capacityValue || 0);
    for (const row of targetEntriesPreview) {
      if (!row.willApply) continue;
      const existing = sanitizeProductSaleTypes(
        row.entry.setting.onlineSaleTypes || [],
        row.entry.product.unit || 'عدد'
      );
      const baseUnit = row.entry.product.unit === 'کیلو' ? 'کیلو' : 'عدد';
      const baseList: ProductSaleTypeConfig[] =
        existing.length > 0
          ? existing
          : [
              {
                id: makeId('st'),
                title: baseUnit === 'کیلو' ? '۱ کیلوگرم' : '۱ عدد',
                mode: baseUnit === 'کیلو' ? 'weight' : 'count',
                saleUnit: baseUnit === 'کیلو' ? 'کیلو' : 'عدد',
                saleQuantity: 1,
                baseEquivalentQty: 1,
                isActive: true,
                isDefault: true,
                displayOrder: 10,
                packagingOptions: [],
              },
            ];

      const nextList = baseList.map((st) => {
        const existingIdx = st.packagingOptions.findIndex(
          (p) => p.title.trim() === pkgTitle
        );
        const newPkg: ProductPackagingOption = {
          id: existingIdx >= 0 ? st.packagingOptions[existingIdx].id : makeId('pkg'),
          title: pkgTitle,
          feeRial: Math.max(0, Math.round(Number(bulkPkgDraft.feeRial || 0))),
          isActive: true,
          isDefault: bulkPkgDraft.isDefault || st.packagingOptions.length === 0,
          capacityValue: Number.isFinite(capValNum) && capValNum > 0 ? capValNum : undefined,
          capacityUnit: Number.isFinite(capValNum) && capValNum > 0 ? bulkPkgDraft.capacityUnit : undefined,
          displayOrder:
            existingIdx >= 0
              ? st.packagingOptions[existingIdx].displayOrder
              : (st.packagingOptions.length + 1) * 10,
        };
        const updatedPkgs =
          existingIdx >= 0
            ? st.packagingOptions.map((p, i) =>
                i === existingIdx
                  ? newPkg
                  : bulkPkgDraft.isDefault
                  ? { ...p, isDefault: false }
                  : p
              )
            : [
                ...st.packagingOptions.map((p) =>
                  bulkPkgDraft.isDefault ? { ...p, isDefault: false } : p
                ),
                newPkg,
              ];
        return { ...st, packagingOptions: updatedPkgs };
      });

      updates[row.entry.product.id] = {
        onlineSaleTypes: sanitizeProductSaleTypes(nextList, baseUnit),
        hasCustomOnlineSaleTypes: Boolean(row.entry.setting.hasCustomOnlineSaleTypes),
      };
    }

    const count = Object.keys(updates).length;
    if (count === 0) return;
    onBulkApplySaleTypes(
      updates,
      `بسته‌بندی «${pkgTitle}» روی ${count} محصول اعمال شد${skippedCustomCount > 0 ? ` (${skippedCustomCount} محصول با تنظیم اختصاصی حفظ شد)` : ''}.`
    );
    onClose();
  };

  // Lock background scroll & allow Escape to close while modal is open
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const renderSaleTypesEditor = () => (
    <div className="space-y-4">
      {/* Quick Presets Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/50 p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-bold text-slate-600 dark:text-zinc-300 flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-amber-500" />
            <span>افزودن سریع نوع فروش استاندارد ({activeBaseUnit === 'کیلو' ? 'محصول وزنی / کیلویی' : 'محصول عددی / پرسی'}):</span>
          </div>
          <button
            type="button"
            onClick={() => handleAddSaleType()}
            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>نوع فروش دلخواه</span>
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {activeBaseUnit === 'کیلو' ? (
            <>
              <button
                type="button"
                onClick={() =>
                  handleAddSaleType(buildWeightPreset('۲۵۰ گرم', 250, 'گرم', 'کیلو', 'جعبه کوچک', 250_000))
                }
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-amber-500 text-[11px] font-bold cursor-pointer"
              >
                + ۲۵۰ گرم (۰٫۲۵ کیلو)
              </button>
              <button
                type="button"
                onClick={() =>
                  handleAddSaleType(buildWeightPreset('۵۰۰ گرم', 500, 'گرم', 'کیلو', 'جعبه متوسط', 350_000))
                }
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-amber-500 text-[11px] font-bold cursor-pointer"
              >
                + ۵۰۰ گرم (۰٫۵ کیلو)
              </button>
              <button
                type="button"
                onClick={() =>
                  handleAddSaleType(buildWeightPreset('۱ کیلوگرم', 1, 'کیلو', 'کیلو', 'جعبه بزرگ', 450_000))
                }
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-amber-500 text-[11px] font-bold cursor-pointer"
              >
                + ۱ کیلوگرم
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() =>
                  handleAddSaleType(buildCountPreset('۱ عدد', 1, 'عدد', 1, 'count', 'بسته‌بندی نایلونی', 0))
                }
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-amber-500 text-[11px] font-bold cursor-pointer"
              >
                + ۱ عدد
              </button>
              <button
                type="button"
                onClick={() =>
                  handleAddSaleType(buildCountPreset('بسته‌ی ۴تایی', 4, 'عدد', 4, 'count', 'بسته‌بندی نایلونی', 0))
                }
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-amber-500 text-[11px] font-bold cursor-pointer"
              >
                + بسته‌ی ۴تایی (۴ عدد)
              </button>
              <button
                type="button"
                onClick={() =>
                  handleAddSaleType(buildCountPreset('بسته‌ی ۶تایی', 6, 'عدد', 6, 'count', 'جعبه مخصوص', 300_000))
                }
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-amber-500 text-[11px] font-bold cursor-pointer"
              >
                + بسته‌ی ۶تایی (۶ عدد)
              </button>
              <button
                type="button"
                onClick={() =>
                  handleAddSaleType(buildCountPreset('یک پرس', 1, 'پرس', 1, 'unit', 'ظرف مخصوص ارسال', 300_000))
                }
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-amber-500 text-[11px] font-bold cursor-pointer"
              >
                + یک پرس (ظرف ارسال)
              </button>
            </>
          )}
        </div>
      </div>

      {/* Sale Types List */}
      {currentList.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 dark:border-zinc-700 p-6 text-center space-y-2">
          <p className="text-xs font-bold text-slate-700 dark:text-zinc-200">
            هیچ نوع فروش اضافه‌ای تعریف نشده است
          </p>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            محصولاتی که نوع فروش اضافه ندارند، دقیقاً مثل قبل به‌صورت عادی (تک‌واحد پایه) در فروشگاه آنلاین فروخته می‌شوند.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {currentList.map((st, idx) => {
            const samplePricing =
              mode === 'product'
                ? calculateSaleTypeLinePricing({
                    baseUnitPriceRial: activeLivePriceRial,
                    saleType: st,
                    packagingOption: null,
                    quantity: 1,
                  })
                : null;

            return (
              <div
                key={st.id}
                className={`rounded-2xl border p-3.5 space-y-3 transition-colors ${
                  st.isActive
                    ? 'border-slate-200 dark:border-zinc-700 bg-white dark:bg-[#141720]'
                    : 'border-slate-200/70 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/40 opacity-70'
                }`}
              >
                {/* Header row */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-zinc-800">
                  <div className="flex items-center gap-2">
                    <span className="h-6 w-6 rounded-lg bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-xs font-black flex items-center justify-center">
                      {idx + 1}
                    </span>
                    <span className="text-xs font-black text-slate-900 dark:text-white">
                      {st.title || 'نوع فروش جدید'}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-zinc-800 text-[10.5px] font-bold text-slate-600 dark:text-zinc-300">
                      معادل پایه: {formatBaseQtyFa(st.baseEquivalentQty, activeBaseUnit)}
                    </span>
                    {samplePricing && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300">
                        قیمت پایه خودکار: {formatMoneyFa(samplePricing.saleTypeBasePriceRial, currencyMode)}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handlePatchSaleType(st.id, { isDefault: true, isActive: true })}
                      className={`px-2 py-1 rounded-lg text-[10.5px] font-bold border cursor-pointer ${
                        st.isDefault
                          ? 'bg-amber-500 text-white border-amber-500'
                          : 'border-slate-200 dark:border-zinc-700 text-slate-500 dark:text-zinc-400'
                      }`}
                    >
                      {st.isDefault ? 'پیش‌فرض' : 'تنظیم پیش‌فرض'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePatchSaleType(st.id, { isActive: !st.isActive })}
                      className={`px-2 py-1 rounded-lg text-[10.5px] font-bold border cursor-pointer ${
                        st.isActive
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-700/50'
                          : 'bg-slate-100 dark:bg-zinc-800 text-slate-500 border-slate-200 dark:border-zinc-700'
                      }`}
                    >
                      {st.isActive ? 'فعال' : 'غیرفعال'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveSaleType(idx, -1)}
                      disabled={idx === 0}
                      className="p-1 rounded-lg border border-slate-200 dark:border-zinc-700 disabled:opacity-30 cursor-pointer"
                      title="انتقال به بالا"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveSaleType(idx, 1)}
                      disabled={idx === currentList.length - 1}
                      className="p-1 rounded-lg border border-slate-200 dark:border-zinc-700 disabled:opacity-30 cursor-pointer"
                      title="انتقال به پایین"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteSaleType(st.id)}
                      className="p-1 rounded-lg border border-rose-200 dark:border-rose-900/50 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                      title="حذف نوع فروش"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Sale Type fields */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
                  <div className="lg:col-span-2">
                    <label className="block text-[10.5px] font-bold text-slate-500 dark:text-zinc-400 mb-1">
                      عنوان نوع فروش (نمایش برای مشتری)
                    </label>
                    <input
                      type="text"
                      value={st.title}
                      onChange={(e) => handlePatchSaleType(st.id, { title: e.target.value })}
                      placeholder="مثلاً: ۵۰۰ گرم، بسته‌ی ۴تایی، یک پرس"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-[10.5px] font-bold text-slate-500 dark:text-zinc-400 mb-1">
                      نوع ساختار
                    </label>
                    <select
                      value={st.mode}
                      onChange={(e) => {
                        const nextMode = e.target.value as ProductSaleTypeMode;
                        const nextUnit: ProductSaleUnit =
                          nextMode === 'weight'
                            ? 'گرم'
                            : nextMode === 'unit'
                            ? 'پرس'
                            : 'عدد';
                        handlePatchSaleType(st.id, { mode: nextMode, saleUnit: nextUnit }, true);
                      }}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                    >
                      <option value="weight">وزنی</option>
                      <option value="count">عددی / بسته‌ای</option>
                      <option value="unit">واحد دیگر (پرس و...)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10.5px] font-bold text-slate-500 dark:text-zinc-400 mb-1">
                      مقدار و واحد فروش
                    </label>
                    <div className="flex gap-1">
                      <input
                        type="number"
                        min={0.001}
                        step="any"
                        value={st.saleQuantity}
                        onChange={(e) =>
                          handlePatchSaleType(
                            st.id,
                            { saleQuantity: Math.max(0.001, Number(e.target.value) || 0) },
                            true
                          )
                        }
                        className="w-20 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-mono text-center"
                      />
                      <select
                        value={st.saleUnit}
                        onChange={(e) =>
                          handlePatchSaleType(
                            st.id,
                            { saleUnit: e.target.value as ProductSaleUnit },
                            true
                          )
                        }
                        className="flex-1 px-1.5 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                      >
                        <option value="گرم">گرم</option>
                        <option value="کیلو">کیلو</option>
                        <option value="عدد">عدد</option>
                        <option value="بسته">بسته</option>
                        <option value="پرس">پرس</option>
                        <option value="سایر">سایر</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[10.5px] font-bold text-slate-500 dark:text-zinc-400 mb-1">
                      معادل واحد پایه ({activeBaseUnit})
                    </label>
                    <input
                      type="number"
                      min={0.001}
                      step="any"
                      value={st.baseEquivalentQty}
                      onChange={(e) =>
                        handlePatchSaleType(st.id, {
                          baseEquivalentQty: Math.max(0.001, Number(e.target.value) || 0.001),
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700/60 bg-emerald-50/40 dark:bg-emerald-950/20 text-xs font-mono font-bold text-center"
                    />
                  </div>
                </div>

                {/* Packaging Options Nested Section */}
                <div className="rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/60 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px] font-black text-slate-700 dark:text-zinc-200 flex items-center gap-1.5">
                      <Package className="h-3.5 w-3.5 text-amber-600" />
                      <span>بسته‌بندی‌های مجاز برای «{st.title || 'این نوع فروش'}» ({st.packagingOptions.length})</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {PACKAGING_QUICK_PRESETS.map((preset) => (
                        <button
                          key={preset.title}
                          type="button"
                          onClick={() => handleAddPackaging(st.id, preset)}
                          className="px-2 py-0.5 rounded-md border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-amber-500 text-[10px] font-bold cursor-pointer"
                        >
                          + {preset.title}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => handleAddPackaging(st.id)}
                        className="px-2 py-0.5 rounded-md bg-slate-800 dark:bg-zinc-700 text-white text-[10px] font-bold cursor-pointer"
                      >
                        + بسته‌بندی جدید
                      </button>
                    </div>
                  </div>

                  {st.packagingOptions.length === 0 ? (
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                      بسته‌بندی خاصی تعریف نشده است (بدون هزینه بسته‌بندی اضافه).
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {st.packagingOptions.map((pkg) => {
                        const finalPreview =
                          mode === 'product'
                            ? calculateSaleTypeLinePricing({
                                baseUnitPriceRial: activeLivePriceRial,
                                saleType: st,
                                packagingOption: pkg,
                                quantity: 1,
                              })
                            : null;

                        return (
                          <div
                            key={pkg.id}
                            className={`rounded-xl border p-2.5 grid grid-cols-1 md:grid-cols-12 gap-2 items-center ${
                              pkg.isActive
                                ? 'border-slate-200 dark:border-zinc-700 bg-white dark:bg-[#141720]'
                                : 'border-slate-200/60 dark:border-zinc-800 bg-slate-100/70 dark:bg-zinc-900 opacity-65'
                            }`}
                          >
                            <div className="md:col-span-3">
                              <label className="block text-[10px] text-slate-400 mb-0.5">نام بسته‌بندی</label>
                              <input
                                type="text"
                                value={pkg.title}
                                onChange={(e) =>
                                  handlePatchPackaging(st.id, pkg.id, { title: e.target.value })
                                }
                                placeholder="مثلاً: جعبه کوچک"
                                className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                              />
                            </div>

                            <div className="md:col-span-3">
                              <label className="block text-[10px] text-slate-400 mb-0.5">
                                هزینه بسته‌بندی (ریال)
                              </label>
                              <input
                                type="number"
                                min={0}
                                step={10000}
                                value={pkg.feeRial}
                                onChange={(e) =>
                                  handlePatchPackaging(st.id, pkg.id, {
                                    feeRial: Math.max(0, Math.round(Number(e.target.value) || 0)),
                                  })
                                }
                                className="w-full px-2 py-1 rounded-lg border border-amber-300 dark:border-amber-700/60 bg-white dark:bg-zinc-900 text-xs font-mono font-bold text-center"
                              />
                            </div>

                            <div className="md:col-span-3">
                              <label className="block text-[10px] text-slate-400 mb-0.5">
                                ظرفیت (اختیاری)
                              </label>
                              <div className="flex gap-1">
                                <input
                                  type="number"
                                  min={0}
                                  step="any"
                                  placeholder="مثلاً 500"
                                  value={pkg.capacityValue ?? ''}
                                  onChange={(e) => {
                                    const val = Number(e.target.value);
                                    handlePatchPackaging(st.id, pkg.id, {
                                      capacityValue: Number.isFinite(val) && val > 0 ? val : undefined,
                                      capacityUnit:
                                        Number.isFinite(val) && val > 0
                                          ? pkg.capacityUnit || (activeBaseUnit === 'کیلو' ? 'گرم' : 'عدد')
                                          : undefined,
                                    });
                                  }}
                                  className="w-20 px-2 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-mono text-center"
                                />
                                <select
                                  value={pkg.capacityUnit || (activeBaseUnit === 'کیلو' ? 'گرم' : 'عدد')}
                                  onChange={(e) =>
                                    handlePatchPackaging(st.id, pkg.id, {
                                      capacityUnit: e.target.value as PackagingCapacityUnit,
                                    })
                                  }
                                  className="flex-1 px-1 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px]"
                                >
                                  <option value="گرم">گرم</option>
                                  <option value="کیلو">کیلو</option>
                                  <option value="عدد">عدد</option>
                                  <option value="پرس">پرس</option>
                                </select>
                              </div>
                            </div>

                            <div className="md:col-span-3 flex flex-wrap items-center justify-end gap-1.5">
                              {finalPreview && (
                                <span
                                  className="text-[10.5px] font-bold text-emerald-700 dark:text-emerald-400 tabular-nums"
                                  title="قیمت نهایی (قیمت پایه + هزینه بسته‌بندی)"
                                >
                                  نهایی: {formatMoneyFa(finalPreview.unitFinalPriceRial, currencyMode)}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  handlePatchPackaging(st.id, pkg.id, { isDefault: true, isActive: true })
                                }
                                className={`px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer ${
                                  pkg.isDefault
                                    ? 'bg-amber-500 text-white border-amber-500'
                                    : 'border-slate-200 dark:border-zinc-700 text-slate-500'
                                }`}
                              >
                                {pkg.isDefault ? 'پیش‌فرض' : 'پیش‌فرض؟'}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handlePatchPackaging(st.id, pkg.id, { isActive: !pkg.isActive })
                                }
                                className={`px-2 py-1 rounded-lg text-[10px] font-bold border cursor-pointer ${
                                  pkg.isActive
                                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200'
                                    : 'bg-slate-100 dark:bg-zinc-800 text-slate-500 border-slate-200'
                                }`}
                              >
                                {pkg.isActive ? 'فعال' : 'غیرفعال'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeletePackaging(st.id, pkg.id)}
                                className="p-1 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                                title="حذف بسته‌بندی"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const modalContent = (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/65 backdrop-blur-xs p-2 sm:p-4 overflow-y-auto"
      dir="rtl"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="bg-white dark:bg-[#0f1117] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl w-full max-w-5xl max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-2.5rem)] flex flex-col overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-[#131620] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              {mode === 'product' ? <Box className="h-5 w-5" /> : <Layers className="h-5 w-5" />}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">
                {mode === 'product' && targetEntry
                  ? `انواع فروش و بسته‌بندی: ${targetEntry.setting.nameFaOverride || targetEntry.product.name}`
                  : 'اعمال دسته‌جمعی و کپی انواع فروش و بسته‌بندی'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                {mode === 'product' && targetEntry
                  ? `واحد پایه ERP: ${activeBaseUnit} • قیمت پایه زنده: ${formatMoneyFa(activeLivePriceRial, currencyMode)} (قیمت انواع فروش خودکار از این مبلغ محاسبه می‌شود)`
                  : 'تنظیمات انواع فروش و بسته‌بندی را روی چند محصول یا یک دسته‌بندی اعمال یا از محصول دیگری کپی کنید.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-slate-200/70 dark:hover:bg-zinc-800 text-slate-500 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {mode === 'product' && targetEntry ? (
            <>
              {renderSaleTypesEditor()}

              <div className="rounded-xl border border-sky-200 dark:border-sky-800/50 bg-sky-50/60 dark:bg-sky-950/20 p-3 flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs font-bold text-sky-900 dark:text-sky-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={markAsCustom}
                    onChange={(e) => setMarkAsCustom(e.target.checked)}
                    className="rounded"
                  />
                  <ShieldCheck className="h-4 w-4 text-sky-600 shrink-0" />
                  <span>محافظت به‌عنوان تنظیم اختصاصی (در اعمال دسته‌جمعی بعدی بازنویسی نشود)</span>
                </label>
                <span className="text-[11px] text-sky-700 dark:text-sky-300">
                  اگر فقط ۱ بسته‌بندی فعال برای هر نوع فروش باشد، در فروشگاه خودکار انتخاب می‌شود.
                </span>
              </div>
            </>
          ) : (
            /* BULK APPLY & COPY MODE */
            <div className="space-y-4">
              {/* Top Mode Switcher */}
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => setBulkTab('bulk')}
                  className={`py-2 px-3 rounded-lg text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    bulkTab === 'bulk'
                      ? 'bg-white dark:bg-[#191d28] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 dark:text-zinc-400'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>اعمال دسته‌جمعی الگو</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBulkTab('copy')}
                  className={`py-2 px-3 rounded-lg text-xs font-black flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    bulkTab === 'copy'
                      ? 'bg-white dark:bg-[#191d28] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500 dark:text-zinc-400'
                  }`}
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>کپی از یک محصول به محصولات دیگر</span>
                </button>
              </div>

              {/* STEP 1: Source / Template Definition */}
              {bulkTab === 'bulk' ? (
                <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-black text-slate-800 dark:text-white">
                        ۱) نوع عملیات دسته‌جمعی:
                      </span>
                      <button
                        type="button"
                        onClick={() => setBulkOperation('replace_all')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                          bulkOperation === 'replace_all'
                            ? 'bg-amber-600 text-white border-amber-600'
                            : 'border-slate-300 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'
                        }`}
                      >
                        اعمال کامل انواع فروش و بسته‌بندی
                      </button>
                      <button
                        type="button"
                        onClick={() => setBulkOperation('append_packaging')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                          bulkOperation === 'append_packaging'
                            ? 'bg-amber-600 text-white border-amber-600'
                            : 'border-slate-300 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'
                        }`}
                      >
                        افزودن/ویرایش یک بسته‌بندی روی محصولات
                      </button>
                    </div>

                    {bulkOperation === 'replace_all' && (
                      <div className="flex items-center gap-1.5 text-xs">
                        <span className="text-slate-500 dark:text-zinc-400 font-bold">واحد پایه الگو:</span>
                        <select
                          value={bulkTemplateBaseUnit}
                          onChange={(e) => {
                            const nextUnit = e.target.value as 'کیلو' | 'عدد';
                            setBulkTemplateBaseUnit(nextUnit);
                            setBulkTemplateSaleTypes(
                              nextUnit === 'کیلو'
                                ? [
                                    {
                                      ...buildWeightPreset('۲۵۰ گرم', 250, 'گرم', 'کیلو', 'جعبه کوچک', 250_000),
                                      isDefault: true,
                                      displayOrder: 10,
                                    },
                                    {
                                      ...buildWeightPreset('۵۰۰ گرم', 500, 'گرم', 'کیلو', 'جعبه متوسط', 350_000),
                                      displayOrder: 20,
                                    },
                                  ]
                                : [
                                    {
                                      ...buildCountPreset('بسته‌ی ۴تایی', 4, 'عدد', 4, 'count', 'بسته‌بندی نایلونی', 0),
                                      isDefault: true,
                                      displayOrder: 10,
                                    },
                                  ]
                            );
                          }}
                          className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 font-bold"
                        >
                          <option value="کیلو">محصولات کیلویی (کیلو)</option>
                          <option value="عدد">محصولات عددی / پرسی (عدد)</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {bulkOperation === 'replace_all' ? (
                    renderSaleTypesEditor()
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-500 mb-1">
                          نام بسته‌بندی
                        </label>
                        <input
                          type="text"
                          value={bulkPkgDraft.title}
                          onChange={(e) => setBulkPkgDraft((p) => ({ ...p, title: e.target.value }))}
                          placeholder="مثلاً: جعبه کادویی"
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-500 mb-1">
                          هزینه بسته‌بندی (ریال)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={10000}
                          value={bulkPkgDraft.feeRial}
                          onChange={(e) =>
                            setBulkPkgDraft((p) => ({
                              ...p,
                              feeRial: Math.max(0, Math.round(Number(e.target.value) || 0)),
                            }))
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-mono font-bold text-center"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-500 mb-1">
                          ظرفیت (اختیاری)
                        </label>
                        <div className="flex gap-1">
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={bulkPkgDraft.capacityValue}
                            onChange={(e) =>
                              setBulkPkgDraft((p) => ({ ...p, capacityValue: e.target.value }))
                            }
                            placeholder="مثلاً 500"
                            className="w-20 px-2 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-mono text-center"
                          />
                          <select
                            value={bulkPkgDraft.capacityUnit}
                            onChange={(e) =>
                              setBulkPkgDraft((p) => ({
                                ...p,
                                capacityUnit: e.target.value as PackagingCapacityUnit,
                              }))
                            }
                            className="flex-1 px-2 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                          >
                            <option value="گرم">گرم</option>
                            <option value="کیلو">کیلو</option>
                            <option value="عدد">عدد</option>
                            <option value="پرس">پرس</option>
                          </select>
                        </div>
                      </div>
                      <div className="flex items-end">
                        <label className="flex items-center gap-2 text-xs font-bold cursor-pointer py-2">
                          <input
                            type="checkbox"
                            checked={bulkPkgDraft.isDefault}
                            onChange={(e) =>
                              setBulkPkgDraft((p) => ({ ...p, isDefault: e.target.checked }))
                            }
                          />
                          <span>تنظیم به‌عنوان پیش‌فرض</span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                /* COPY SOURCE PICKER */
                <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
                  <div className="text-xs font-black text-slate-800 dark:text-white">
                    ۱) انتخاب محصول مبدا (دارای تنظیم انواع فروش و بسته‌بندی):
                  </div>
                  {configuredSourceEntries.length === 0 ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-300">
                      هنوز برای هیچ محصولی نوع فروش تعریف نشده است. ابتدا برای یک محصول نمونه تنظیم کنید یا از تب «اعمال دسته‌جمعی الگو» استفاده نمایید.
                    </div>
                  ) : (
                    <>
                      <select
                        value={copySourceProductId}
                        onChange={(e) => setCopySourceProductId(e.target.value)}
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                      >
                        {configuredSourceEntries.map((e) => (
                          <option key={e.product.id} value={e.product.id}>
                            {e.setting.nameFaOverride || e.product.name} ({e.product.unit || 'عدد'}) —{' '}
                            {(e.setting.onlineSaleTypes || []).length} نوع فروش
                          </option>
                        ))}
                      </select>
                      {copySourceProductId && (() => {
                        const src = configuredSourceEntries.find(
                          (e) => e.product.id === copySourceProductId
                        );
                        if (!src) return null;
                        return (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {(src.setting.onlineSaleTypes || []).map((st) => (
                              <span
                                key={st.id}
                                className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-zinc-800 text-[11px] font-bold text-slate-700 dark:text-zinc-200"
                              >
                                {st.title} ({st.packagingOptions.length} بسته‌بندی)
                              </span>
                            ))}
                          </div>
                        );
                      })()}
                    </>
                  )}
                </div>
              )}

              {/* STEP 2: Target Products or Category Selection */}
              <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-black text-slate-800 dark:text-white">
                    ۲) انتخاب محصولات مقصد:
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setBulkScope('selected')}
                      className={`px-3 py-1 rounded-lg text-xs font-bold border cursor-pointer ${
                        bulkScope === 'selected'
                          ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                          : 'border-slate-300 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'
                      }`}
                    >
                      محصولات انتخابی ({selectedProductIds.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setBulkScope('category')}
                      className={`px-3 py-1 rounded-lg text-xs font-bold border cursor-pointer ${
                        bulkScope === 'category'
                          ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-slate-900 dark:border-white'
                          : 'border-slate-300 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'
                      }`}
                    >
                      کل یک دسته‌بندی
                    </button>
                  </div>
                </div>

                {bulkScope === 'category' ? (
                  <select
                    value={selectedCategoryId}
                    onChange={(e) => setSelectedCategoryId(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold"
                  >
                    <option value="">-- انتخاب دسته‌بندی --</option>
                    {categories.map((cat) => {
                      const isSub = Boolean(cat.parentId);
                      const parent = isSub
                        ? categories.find((c) => c.id === cat.parentId)
                        : null;
                      const cnt = allEntries.filter((e) =>
                        isSub
                          ? e.setting.menuSubcategoryId === cat.id
                          : e.setting.menuCategoryId === cat.id
                      ).length;
                      return (
                        <option key={cat.id} value={cat.id}>
                          {isSub ? `↳ ${parent ? `${parent.nameFa} › ` : ''}${cat.nameFa}` : cat.nameFa} ({cnt} محصول)
                        </option>
                      );
                    })}
                  </select>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="h-3.5 w-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={targetSearch}
                          onChange={(e) => setTargetSearch(e.target.value)}
                          placeholder="جستجوی محصول..."
                          className="w-full pr-8 pl-3 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedProductIds(filteredPickerEntries.map((e) => e.product.id))
                        }
                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 text-[11px] font-bold cursor-pointer"
                      >
                        انتخاب همه
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedProductIds([])}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 text-[11px] font-bold cursor-pointer"
                      >
                        پاک کردن
                      </button>
                    </div>
                    <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 p-1">
                      {filteredPickerEntries.map((e) => {
                        const checked = selectedProductIds.includes(e.product.id);
                        return (
                          <button
                            key={e.product.id}
                            type="button"
                            onClick={() =>
                              setSelectedProductIds((prev) =>
                                checked
                                  ? prev.filter((id) => id !== e.product.id)
                                  : [...prev, e.product.id]
                              )
                            }
                            className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-right text-[11px] cursor-pointer transition-colors ${
                              checked
                                ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 font-bold'
                                : 'border-slate-200 dark:border-zinc-800 hover:bg-slate-50 dark:hover:bg-zinc-900'
                            }`}
                          >
                            <span className="truncate">
                              {e.setting.nameFaOverride || e.product.name}
                            </span>
                            <span className="text-[10px] text-slate-400 shrink-0">
                              {e.product.unit || 'عدد'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-zinc-200 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preserveCustom}
                    onChange={(e) => setPreserveCustom(e.target.checked)}
                    className="rounded"
                  />
                  <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
                  <span>حفظ تنظیم اختصاصی محصولاتی که قبلاً تنظیم جداگانه دارند (توصیه‌شده)</span>
                </label>
              </div>

              {/* STEP 3: Live Affected Products Preview */}
              <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-black text-slate-800 dark:text-white">
                    ۳) پیش‌نمایش محصولاتی که تنظیم روی آن‌ها اعمال می‌شود ({targetEntriesPreview.length} محصول هدف):
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-bold">
                    <span className="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300">
                      اعمال می‌شود: {applicableCount}
                    </span>
                    {skippedCustomCount > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300">
                        تنظیم اختصاصی حفظ می‌شود: {skippedCustomCount}
                      </span>
                    )}
                  </div>
                </div>

                {targetEntriesPreview.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-zinc-400 py-3 text-center">
                    هنوز محصول یا دسته‌بندی مقصدی انتخاب نشده است.
                  </p>
                ) : (
                  <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-zinc-800/80 border border-slate-100 dark:border-zinc-800 rounded-xl">
                    {targetEntriesPreview.map((row) => (
                      <div
                        key={row.entry.product.id}
                        className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {row.willApply ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <ShieldCheck className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                          )}
                          <span className="font-bold text-slate-800 dark:text-zinc-100 truncate">
                            {row.entry.setting.nameFaOverride || row.entry.product.name}
                          </span>
                          <span className="text-[10.5px] text-slate-400">
                            ({row.entry.product.unit || 'عدد'})
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[10.5px]">
                          {row.unitMismatch && row.willApply && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-bold">
                              <AlertTriangle className="h-3 w-3" />
                              تفاوت واحد پایه
                            </span>
                          )}
                          {row.skippedDueToCustom ? (
                            <span className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 font-bold">
                              تنظیم اختصاصی حفظ می‌شود
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-bold">
                              اعمال می‌شود
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-[#131620] flex flex-wrap items-center justify-between gap-3">
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">
            پس از تأیید، روی دکمه «ذخیره تغییرات کاتالوگ» در بالای صفحه کلیک کنید تا در سرور ثبت شود.
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 text-xs font-bold text-slate-700 dark:text-zinc-200 cursor-pointer"
            >
              انصراف
            </button>
            {mode === 'product' ? (
              <button
                type="button"
                onClick={handleConfirmSingleProductSave}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="h-4 w-4" />
                <span>ثبت تنظیمات این محصول</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={
                  applicableCount === 0 ||
                  (bulkTab === 'copy' && !copySourceProductId) ||
                  (bulkTab === 'bulk' &&
                    bulkOperation === 'append_packaging' &&
                    !bulkPkgDraft.title.trim())
                }
                onClick={handleConfirmBulkApply}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-black flex items-center gap-1.5 cursor-pointer"
              >
                <Check className="h-4 w-4" />
                <span>
                  {bulkTab === 'copy'
                    ? `کپی روی ${applicableCount} محصول`
                    : `اعمال روی ${applicableCount} محصول`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};
