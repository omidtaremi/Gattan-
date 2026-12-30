/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modal: "+ افزودن از فرمول یا مرحله دیگر"
 * Allows copying a full formula or a single stage from another product in the same period,
 * scaling quantities automatically, unchecking unwanted items (e.g., decoration),
 * and choosing between Live Link (with cycle detection) vs. Flattening raw ingredients
 * when the source is or contains a semi-finished (WIP) item.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Copy, Layers, AlertTriangle, CheckSquare, Square, Link2, Unlink, Scale } from 'lucide-react';
import type {
  Item,
  LinkedFormulaPriceBasis,
  Product,
  ProductFormula,
  ProductFormulaItem,
  UnitConversion,
} from '../../types';
import { UnifiedModal, ErpButton } from '../ui/UnifiedErpUi';
import SearchableSelect from '../SearchableSelect';
import {
  buildCopiedIngredientsFromSource,
  buildLinkedSubItemKey,
  detectWipCycle,
  evaluateFormulaItem,
  hasMultiStageConfig,
  resolveLinkedProductPricePerMainUnit,
  type CopyFormulaScope,
  type CopyWipMode,
} from '../../utils/multiStageCogsEngine';
import {
  doesFormulaMatchProduct,
  formatWithCommas,
  getProductFormulaKey,
  toPersianDigits,
} from '../../utils/persianUtils';

export interface CopyFormulaOrStageModalProps {
  open: boolean;
  onClose: () => void;
  periodId: string;
  targetProductId: string;
  targetProductName?: string;
  products: Product[];
  formulas: ProductFormula[];
  items: Item[];
  conversions: UnitConversion[];
  resolveRawPrice?: (rawItem: Item) => number;
  wipCostMap?: Record<string, number>;
  wipMaterialCostMap?: Record<string, number>;
  onApply: (result: {
    copiedItems: ProductFormulaItem[];
    copiedPackagingItems: ProductFormulaItem[];
    sourceProductName: string;
    copiedStageName?: string;
    isLiveLinked?: boolean;
  }) => void;
}

export const CopyFormulaOrStageModal: React.FC<CopyFormulaOrStageModalProps> = ({
  open,
  onClose,
  periodId,
  targetProductId,
  targetProductName,
  products,
  formulas,
  items,
  conversions,
  resolveRawPrice,
  wipCostMap,
  wipMaterialCostMap,
  onApply,
}) => {
  const [sourceProductId, setSourceProductId] = useState('');
  const [scope, setScope] = useState<CopyFormulaScope>('full_formula');
  const [selectedStageId, setSelectedStageId] = useState('');
  const [scaleMode, setScaleMode] = useState<'multiplier' | 'weight'>('weight');
  const [scaleFactor, setScaleFactor] = useState<string>('1');
  const [targetWeightGrams, setTargetWeightGrams] = useState<string>('');
  const [wipMode, setWipMode] = useState<CopyWipMode>('link_live');
  const [priceBasis, setPriceBasis] = useState<LinkedFormulaPriceBasis>('material_only');
  const [excludedKeys, setExcludedKeys] = useState<Set<string>>(new Set());

  const periodProducts = useMemo(
    () => products.filter((p) => p.periodId === periodId),
    [products, periodId]
  );
  const periodFormulas = useMemo(
    () => formulas.filter((f) => f.periodId === periodId),
    [formulas, periodId]
  );

  // Eligible sources: all products in the period that have a formula OR are marked as isWip
  const sourceOptions = useMemo(() => {
    return periodProducts
      .filter((p) => {
        if (p.id === targetProductId) return false;
        const hasFormula = periodFormulas.some((f) => doesFormulaMatchProduct(f.productId, p));
        return hasFormula || Boolean(p.isWip);
      })
      .map((p) => {
        const f =
          periodFormulas.find((x) => doesFormulaMatchProduct(x.productId, p) && x.isActive) ||
          periodFormulas.find((x) => doesFormulaMatchProduct(x.productId, p));
        const stageCount = f && hasMultiStageConfig(f) ? f.stages!.length : 0;
        const subParts: string[] = [];
        if (p.isWip) subParts.push('پایه مشترک / نیمه‌ساخته');
        if (stageCount > 0) subParts.push(`${toPersianDigits(stageCount)} مرحله`);
        else if (f) subParts.push(`${toPersianDigits(f.ingredients?.length || 0)} ماده`);
        return {
          value: p.id,
          label: p.name,
          subLabel: subParts.join(' · ') || p.unit,
          searchText: `${p.name} ${p.code || ''} ${p.accountId || ''}`,
        };
      });
  }, [periodProducts, periodFormulas, targetProductId]);

  const sourceProduct = useMemo(
    () => periodProducts.find((p) => p.id === sourceProductId),
    [periodProducts, sourceProductId]
  );

  const sourceFormula = useMemo(() => {
    if (!sourceProduct) return undefined;
    return (
      periodFormulas.find((f) => doesFormulaMatchProduct(f.productId, sourceProduct) && f.isActive) ||
      periodFormulas.find((f) => doesFormulaMatchProduct(f.productId, sourceProduct))
    );
  }, [sourceProduct, periodFormulas]);

  const isSourceMulti = hasMultiStageConfig(sourceFormula);
  const sourceStages = useMemo(
    () => (isSourceMulti ? sourceFormula?.stages || [] : []),
    [isSourceMulti, sourceFormula]
  );

  // Reset state cleanly when modal opens or source changes
  useEffect(() => {
    if (!open) return;
    setSourceProductId('');
    setScope('full_formula');
    setSelectedStageId('');
    setScaleMode('weight');
    setScaleFactor('1');
    setTargetWeightGrams('');
    setWipMode('link_live');
    setPriceBasis('material_only');
    setExcludedKeys(new Set());
  }, [open]);

  useEffect(() => {
    setExcludedKeys(new Set());
    if (isSourceMulti && sourceStages.length > 0) {
      setSelectedStageId(sourceStages[0].id);
    } else {
      setScope('full_formula');
      setSelectedStageId('');
    }
    setWipMode('link_live');
    setPriceBasis('material_only');
  }, [sourceProductId, isSourceMulti, sourceStages]);

  const evalOptions = useMemo(
    () => ({
      resolveRawPrice,
      wipCostMap,
      wipMaterialCostMap,
      formulas: periodFormulas,
      periodId,
    }),
    [resolveRawPrice, wipCostMap, wipMaterialCostMap, periodFormulas, periodId]
  );

  // Cycle check when linking ANY product live (prevents A -> B -> A)
  const liveCycleCheck = useMemo(() => {
    if (!sourceProduct || wipMode !== 'link_live' || !targetProductId) {
      return { hasCycle: false, cyclePath: [] as string[] };
    }
    return detectWipCycle(targetProductId, sourceProduct.id, periodFormulas, periodProducts, periodId);
  }, [sourceProduct, wipMode, targetProductId, periodFormulas, periodProducts, periodId]);

  const toggleExclude = (key: string) => {
    setExcludedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Checklist rows shown to user (read-only tree preview in link_live mode, interactive checkboxes in flatten mode)
  const checklistSections = useMemo(() => {
    if (!sourceFormula) return [];
    if (scope === 'single_stage' && isSourceMulti) {
      const st = sourceStages.find((s) => s.id === selectedStageId);
      if (!st) return [];
      return [
        {
          id: st.id,
          name: st.name,
          items: (st.ingredients || []).map((item, idx) => ({
            key: `${st.id}::${idx}`,
            linkedSubKey: buildLinkedSubItemKey(st.id, item.rawMaterialId, idx),
            item,
            evalInfo: evaluateFormulaItem(item, items, periodProducts, conversions, evalOptions),
          })),
        },
      ];
    }
    if (isSourceMulti) {
      return sourceStages.map((st) => ({
        id: st.id,
        name: st.name,
        items: (st.ingredients || []).map((item, idx) => ({
          key: `${st.id}::${idx}`,
          linkedSubKey: buildLinkedSubItemKey(st.id, item.rawMaterialId, idx),
          item,
          evalInfo: evaluateFormulaItem(item, items, periodProducts, conversions, evalOptions),
        })),
      }));
    }
    return [
      {
        id: 'flat',
        name: sourceFormula.name || 'مواد فرمول مبدأ',
        items: (sourceFormula.ingredients || []).map((item, idx) => ({
          key: `flat::${idx}`,
          linkedSubKey: buildLinkedSubItemKey('flat', item.rawMaterialId, idx),
          item,
          evalInfo: evaluateFormulaItem(item, items, periodProducts, conversions, evalOptions),
        })),
      },
    ];
  }, [sourceFormula, scope, isSourceMulti, sourceStages, selectedStageId, items, periodProducts, conversions, evalOptions]);

  const parsedFactor = Number(scaleFactor);
  const parsedTargetWeight = Number(targetWeightGrams);

  const sourceIsUnitBased = sourceProduct?.unit === 'عدد';
  const sourceRefWeightOrQty = useMemo(() => {
    if (!sourceProduct || !sourceFormula) return sourceIsUnitBased ? 1 : 1000;
    if (scope === 'single_stage' && isSourceMulti) {
      const st = sourceStages.find((s) => s.id === selectedStageId);
      if (!st) return sourceIsUnitBased ? 1 : 1000;
      if (sourceIsUnitBased && st.outputQty && st.outputQty > 0) return st.outputQty;
      if (st.outputWeight && st.outputWeight > 0) return st.outputWeight;
      const wSum = (st.ingredients || []).reduce(
        (s, it) => s + evaluateFormulaItem(it, items, periodProducts, conversions, evalOptions).weightGrams,
        0
      );
      return wSum > 0 ? wSum : 1000;
    }
    if (isSourceMulti) {
      const sumOut = sourceStages.reduce((s, st) => {
        if (st.outputWeight && st.outputWeight > 0) return s + st.outputWeight;
        const wSum = (st.ingredients || []).reduce(
          (ws, it) => ws + evaluateFormulaItem(it, items, periodProducts, conversions, evalOptions).weightGrams,
          0
        );
        return s + Math.max(0, wSum - Math.max(0, st.scrapWeight || 0));
      }, 0);
      if (sourceIsUnitBased) {
        const lastOutQty = sourceStages[sourceStages.length - 1]?.outputQty || 0;
        if (lastOutQty > 0) return lastOutQty;
      }
      return sumOut > 0 ? sumOut : sourceIsUnitBased ? 1 : 1000;
    }
    if (sourceIsUnitBased) return 1;
    if (sourceFormula.batchSpec?.outputWeight && sourceFormula.batchSpec.outputWeight > 0) {
      return sourceFormula.batchSpec.outputWeight;
    }
    if (sourceFormula.batchSpec?.targetWeight && sourceFormula.batchSpec.targetWeight > 0) {
      return sourceFormula.batchSpec.targetWeight;
    }
    const flatW = (sourceFormula.ingredients || []).reduce(
      (s, it) => s + evaluateFormulaItem(it, items, periodProducts, conversions, evalOptions).weightGrams,
      0
    );
    return flatW > 0 ? flatW : 1000;
  }, [sourceProduct, sourceFormula, sourceIsUnitBased, scope, isSourceMulti, sourceStages, selectedStageId, items, periodProducts, conversions, evalOptions]);

  const liveExcludedLinkedKeys = useMemo(() => {
    if (wipMode !== 'link_live') return [] as string[];
    const keys: string[] = [];
    for (const sec of checklistSections) {
      for (const row of sec.items) {
        if (excludedKeys.has(row.key)) {
          keys.push(row.linkedSubKey);
        }
      }
    }
    return keys;
  }, [wipMode, checklistSections, excludedKeys]);

  const linkedPreviewPrices = useMemo(() => {
    if (!sourceProduct) {
      return { material_only: 0, full_cogs: 0, sale_price: 0 };
    }
    const stageIdArg = scope === 'single_stage' && selectedStageId ? selectedStageId : undefined;
    const exArg = liveExcludedLinkedKeys.length > 0 ? liveExcludedLinkedKeys : undefined;
    return {
      material_only: resolveLinkedProductPricePerMainUnit(
        sourceProduct,
        'material_only',
        items,
        periodProducts,
        conversions,
        evalOptions,
        stageIdArg,
        exArg
      ),
      full_cogs: resolveLinkedProductPricePerMainUnit(
        sourceProduct,
        'full_cogs',
        items,
        periodProducts,
        conversions,
        evalOptions,
        stageIdArg,
        exArg
      ),
      sale_price: resolveLinkedProductPricePerMainUnit(
        sourceProduct,
        'sale_price',
        items,
        periodProducts,
        conversions,
        evalOptions,
        stageIdArg,
        exArg
      ),
    };
  }, [sourceProduct, scope, selectedStageId, items, periodProducts, conversions, evalOptions, liveExcludedLinkedKeys]);

  const liveLinkedQuantity = useMemo(() => {
    if (scaleMode === 'weight' && parsedTargetWeight > 0) {
      return parsedTargetWeight;
    }
    if (scaleMode === 'multiplier' && parsedFactor > 0) {
      return Number((sourceRefWeightOrQty * parsedFactor).toFixed(2));
    }
    return sourceRefWeightOrQty > 0 ? Number(sourceRefWeightOrQty.toFixed(2)) : sourceIsUnitBased ? 1 : 1000;
  }, [scaleMode, parsedTargetWeight, parsedFactor, sourceRefWeightOrQty, sourceIsUnitBased]);

  const previewResult = useMemo(() => {
    if (!sourceProduct) return null;
    if (wipMode === 'link_live') {
      const linkedStageName =
        scope === 'single_stage' && isSourceMulti
          ? sourceStages.find((s) => s.id === selectedStageId)?.name
          : undefined;
      const singleLinkedItem: ProductFormulaItem = {
        rawMaterialId: getProductFormulaKey(sourceProduct),
        quantity: liveLinkedQuantity,
        linkedPriceBasis: priceBasis,
        ...(scope === 'single_stage' && selectedStageId ? { linkedSourceStageId: selectedStageId } : {}),
        ...(liveExcludedLinkedKeys.length > 0 ? { excludedLinkedKeys: liveExcludedLinkedKeys } : {}),
      };
      return {
        ok: true,
        copiedItems: [singleLinkedItem],
        copiedPackagingItems: [] as ProductFormulaItem[],
        effectiveScaleFactor:
          sourceRefWeightOrQty > 0 ? liveLinkedQuantity / sourceRefWeightOrQty : 1,
        sourceReferenceWeightGrams: sourceIsUnitBased ? 0 : sourceRefWeightOrQty,
        copiedStageName: linkedStageName,
        error: undefined as string | undefined,
      };
    }
    return buildCopiedIngredientsFromSource({
      sourceProduct,
      sourceFormula,
      targetProductId,
      scope,
      stageId: selectedStageId || undefined,
      scaleFactor: scaleMode === 'multiplier' && parsedFactor > 0 ? parsedFactor : 1,
      targetWeightGrams: scaleMode === 'weight' && parsedTargetWeight > 0 ? parsedTargetWeight : undefined,
      wipMode,
      excludedItemKeys: Array.from(excludedKeys),
      items,
      products: periodProducts,
      formulas: periodFormulas,
      conversions,
      periodId,
    });
  }, [
    sourceProduct,
    sourceFormula,
    targetProductId,
    scope,
    isSourceMulti,
    sourceStages,
    selectedStageId,
    scaleMode,
    parsedFactor,
    parsedTargetWeight,
    wipMode,
    priceBasis,
    liveLinkedQuantity,
    sourceRefWeightOrQty,
    sourceIsUnitBased,
    excludedKeys,
    liveExcludedLinkedKeys,
    items,
    periodProducts,
    periodFormulas,
    conversions,
    periodId,
  ]);

  const handleConfirm = () => {
    if (!sourceProduct || !previewResult || !previewResult.ok) return;
    if (previewResult.copiedItems.length === 0 && previewResult.copiedPackagingItems.length === 0) return;
    onApply({
      copiedItems: previewResult.copiedItems,
      copiedPackagingItems: previewResult.copiedPackagingItems,
      sourceProductName: sourceProduct.name,
      copiedStageName: previewResult.copiedStageName,
      isLiveLinked: wipMode === 'link_live',
    });
    onClose();
  };

  const canApply = Boolean(
    sourceProduct &&
      previewResult?.ok &&
      (previewResult.copiedItems.length > 0 || previewResult.copiedPackagingItems.length > 0) &&
      !liveCycleCheck.hasCycle
  );

  // Check if the product has any WIP or can be flattened
  const canFlatten = Boolean(sourceFormula && (sourceFormula.ingredients?.length || 0) + (sourceStages.reduce((s, st) => s + (st.ingredients?.length || 0), 0)) > 0);

  return (
    <UnifiedModal
      open={open}
      onClose={onClose}
      title="افزودن از فرمول یا یک مرحله محصول دیگر"
      subtitle={
        targetProductName
          ? `در حال افزودن مواد به «${targetProductName}» (بدون هیچ تغییری روی محصول مبدأ)`
          : 'انتخاب محصول مبدأ، مقیاس‌پذیری و گزینش اقلام مورد نیاز'
      }
      icon={<Copy className="w-5 h-5" />}
      maxWidth="2xl"
      footer={
        <>
          <ErpButton variant="secondary" onClick={onClose}>
            انصراف
          </ErpButton>
          <ErpButton variant="primary" onClick={handleConfirm} disabled={!canApply}>
            افزودن به فرم
          </ErpButton>
        </>
      }
    >
      <div className="space-y-5 text-right" dir="rtl">
        {/* Step 1: Source Product */}
        <div className="space-y-2">
          <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200">
            ۱. انتخاب محصول مبدأ (دارای فرمول یا پایه مشترک / نیمه‌ساخته)
          </label>
          <SearchableSelect
            options={sourceOptions}
            value={sourceProductId}
            onChange={setSourceProductId}
            placeholder="نام یا کد محصول مبدأ را جستجو کنید..."
            emptyText="محصول دارای فرمول یا نیمه‌ساخته در این دوره یافت نشد."
          />
        </div>

        {sourceProduct && (
          <>
            {/* Step 2: Scope */}
            <div className="space-y-2">
              <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200">
                ۲. کدام بخش اضافه شود؟
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setScope('full_formula')}
                  className={`p-3 rounded-xl border text-right transition-all cursor-pointer ${
                    scope === 'full_formula'
                      ? 'border-rose-500 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <div className="text-xs font-black flex items-center gap-1.5">
                    <Layers className="w-4 h-4" />
                    <span>کل فرمول محصول</span>
                  </div>
                  <div className="text-[11px] opacity-80 mt-1">
                    می‌توانید قبل از افزودن، تیک هر مرحله یا قلمی (مثل تزیین) را بردارید.
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!isSourceMulti || sourceStages.length === 0}
                  onClick={() => setScope('single_stage')}
                  className={`p-3 rounded-xl border text-right transition-all ${
                    !isSourceMulti || sourceStages.length === 0
                      ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 text-slate-400'
                      : scope === 'single_stage'
                        ? 'cursor-pointer border-rose-500 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200'
                        : 'cursor-pointer border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/40 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <div className="text-xs font-black flex items-center gap-1.5">
                    <Copy className="w-4 h-4" />
                    <span>فقط یک مرحله مشخص</span>
                  </div>
                  <div className="text-[11px] opacity-80 mt-1">
                    {isSourceMulti
                      ? 'مثلاً کپی فقط «تزیین و روکش» بدون آوردن خمیر پایه.'
                      : 'فرمول مبدأ تک‌مرحله‌ای است.'}
                  </div>
                </button>
              </div>

              {scope === 'single_stage' && isSourceMulti && (
                <div className="pt-1">
                  <select
                    value={selectedStageId}
                    onChange={(e) => {
                      setSelectedStageId(e.target.value);
                      setExcludedKeys(new Set());
                    }}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100"
                  >
                    {sourceStages.map((st, idx) => (
                      <option key={st.id} value={st.id}>
                        مرحله {toPersianDigits(idx + 1)}: {st.name} ({toPersianDigits(st.ingredients?.length || 0)} قلم)
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Step 3: Quantity / Weight */}
            <div className="space-y-2">
              <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Scale className="w-3.5 h-3.5 text-slate-500" />
                <span>۳. مقدار مصرف / مقیاس‌پذیری</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 dark:bg-slate-800/40 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
                <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-700 dark:text-slate-300">
                  <input
                    type="radio"
                    name="scaleMode"
                    checked={scaleMode === 'weight'}
                    onChange={() => setScaleMode('weight')}
                    className="text-rose-600 focus:ring-rose-500"
                  />
                  <span>{sourceIsUnitBased ? 'تعداد مصرف:' : 'وزن مورد نیاز:'}</span>
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    placeholder={
                      sourceRefWeightOrQty > 0
                        ? `مثلاً ${Math.round(sourceRefWeightOrQty)}`
                        : sourceIsUnitBased
                          ? 'مثلاً 2'
                          : 'مثلاً 500'
                    }
                    value={targetWeightGrams}
                    disabled={scaleMode !== 'weight'}
                    onChange={(e) => setTargetWeightGrams(e.target.value)}
                    className="w-28 h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-center tabular-nums text-xs font-bold disabled:opacity-50"
                  />
                  <span>{sourceIsUnitBased ? 'عدد' : 'گرم'}</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-700 dark:text-slate-300">
                  <input
                    type="radio"
                    name="scaleMode"
                    checked={scaleMode === 'multiplier'}
                    onChange={() => setScaleMode('multiplier')}
                    className="text-rose-600 focus:ring-rose-500"
                  />
                  <span>ضریب مستقیم:</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0.01"
                    value={scaleFactor}
                    disabled={scaleMode !== 'multiplier'}
                    onChange={(e) => setScaleFactor(e.target.value)}
                    className="w-24 h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-center tabular-nums text-xs font-bold disabled:opacity-50"
                  />
                  <span>برابر</span>
                </label>
              </div>
              {previewResult && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  مقدار درج‌شده در فرمول:{' '}
                  <strong className="text-slate-800 dark:text-slate-100">
                    {formatWithCommas(liveLinkedQuantity)} {sourceIsUnitBased ? 'عدد' : 'گرم'}
                  </strong>{' '}
                  · ضریب مؤثر:{' '}
                  <strong>{toPersianDigits(Number(previewResult.effectiveScaleFactor.toFixed(3)))}×</strong>
                  {!sourceIsUnitBased && sourceRefWeightOrQty > 0 && (
                    <> (وزن مبنای مبدأ: {formatWithCommas(Math.round(sourceRefWeightOrQty))} گرم)</>
                  )}
                </p>
              )}
            </div>

            {/* Step 4: Link Mode (Live Tree Default) */}
            <div className="space-y-2">
              <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200">
                ۴. روش افزودن به جدول مواد
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label
                  className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                    wipMode === 'link_live'
                      ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/30'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                  }`}
                >
                  <input
                    type="radio"
                    name="wipMode"
                    checked={wipMode === 'link_live'}
                    onChange={() => setWipMode('link_live')}
                    className="mt-0.5 text-indigo-600 focus:ring-indigo-500"
                  />
                  <div className="space-y-0.5">
                    <div className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <Link2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>لینک زنده و نمایش درختی (پیشنهادی)</span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      فقط نام «{sourceProduct.name}» اضافه می‌شود و زیرفرمول آن به‌صورت درختی و فقط‌خواندنی زیر آن نمایش داده می‌شود.
                    </p>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-2.5 p-3 rounded-xl border transition-all ${
                    !canFlatten
                      ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900/40'
                      : wipMode === 'flatten_ingredients'
                        ? 'cursor-pointer border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                        : 'cursor-pointer border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                  }`}
                >
                  <input
                    type="radio"
                    name="wipMode"
                    disabled={!canFlatten}
                    checked={wipMode === 'flatten_ingredients'}
                    onChange={() => setWipMode('flatten_ingredients')}
                    className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                  />
                  <div className="space-y-0.5">
                    <div className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                      <Unlink className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>کپی مستقل مواد خام</span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      مواد خام مبدأ به‌صورت ردیف‌های مجزا و قابل ویرایش در همین مرحله کپی می‌شوند.
                    </p>
                  </div>
                </label>
              </div>
            </div>

            {/* Step 5: 3-tier Price Basis (shown when linking live) */}
            {wipMode === 'link_live' && (
              <div className="space-y-2">
                <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200">
                  ۵. مبنای محاسبه قیمت «{sourceProduct.name}»
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 tabular-nums">
                  {(
                    [
                      {
                        id: 'material_only' as const,
                        title: 'صرفاً قیمت مواد اولیه',
                        desc: 'بدون دستمزد و سربار (پیش‌فرض)',
                        price: linkedPreviewPrices.material_only,
                      },
                      {
                        id: 'full_cogs' as const,
                        title: 'مواد + حقوق و سربار',
                        desc: 'بهای تمام‌شده کامل مبدأ',
                        price: linkedPreviewPrices.full_cogs,
                      },
                      {
                        id: 'sale_price' as const,
                        title: 'قیمت فروش محصول',
                        desc: 'بر اساس قیمت فروش فعال',
                        price: linkedPreviewPrices.sale_price,
                      },
                    ]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPriceBasis(opt.id)}
                      className={`p-2.5 rounded-xl border text-right transition-all cursor-pointer ${
                        priceBasis === opt.id
                          ? 'border-rose-500 bg-rose-50/80 dark:bg-rose-950/35 text-rose-900 dark:text-rose-100 ring-1 ring-rose-500/30'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <div className="text-[11px] font-black">{opt.title}</div>
                      <div className="text-[10px] opacity-75 mt-0.5">{opt.desc}</div>
                      <div className="text-xs font-black text-emerald-700 dark:text-emerald-400 mt-1.5">
                        {formatWithCommas(Math.round(opt.price))} ریال / {sourceIsUnitBased ? 'عدد' : 'کیلو'}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Cycle or validation error */}
            {(liveCycleCheck.hasCycle || (previewResult && !previewResult.ok)) && (
              <div className="p-3 rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-xs font-bold flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {liveCycleCheck.hasCycle
                    ? `حلقه وابستگی مجاز نیست: ${liveCycleCheck.cyclePath.join(' ← ')}`
                    : previewResult?.error}
                </span>
              </div>
            )}

            {/* Tree Preview (read-only in link_live mode, selectable checklist in flatten mode) */}
            {checklistSections.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200">
                  {wipMode === 'link_live'
                    ? 'پیش‌نمایش درختی (با برداشتن تیک می‌توانید هر ردیف را فقط در همین فرمول حذف کنید):'
                    : 'انتخاب اقلام جهت انتقال (برای حذف مثلاً «تزیین» تیک آن را بردارید):'}
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto pl-1">
                  {checklistSections.map((sec) => {
                    const stageKey = `stage::${sec.id}`;
                    const stageExcluded = wipMode === 'flatten_ingredients' && excludedKeys.has(stageKey);
                    return (
                      <div
                        key={sec.id}
                        className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40 p-2.5 space-y-1.5"
                      >
                        {isSourceMulti && scope === 'full_formula' && (
                          wipMode === 'link_live' ? (
                            <div className="text-xs font-black text-indigo-800 dark:text-indigo-200">
                              مرحله: {sec.name}
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => toggleExclude(stageKey)}
                              className="w-full flex items-center gap-2 text-right text-xs font-black text-slate-800 dark:text-slate-100 cursor-pointer"
                            >
                              {stageExcluded ? (
                                <Square className="w-4 h-4 text-slate-400 shrink-0" />
                              ) : (
                                <CheckSquare className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                              )}
                              <span className={stageExcluded ? 'line-through text-slate-400' : ''}>
                                مرحله: {sec.name}
                              </span>
                            </button>
                          )
                        )}
                        {!stageExcluded && (
                          <div className="space-y-1 pr-3 border-r-2 border-indigo-200 dark:border-indigo-800/70">
                            {sec.items.map((row) => {
                              const rowOff = excludedKeys.has(row.key);
                              const mult = previewResult?.effectiveScaleFactor || 1;
                              const previewQty = Number((row.item.quantity * mult).toFixed(2));
                              return (
                                <button
                                  key={row.key}
                                  type="button"
                                  onClick={() => toggleExclude(row.key)}
                                  className="w-full flex items-center justify-between gap-2 px-2 py-1 rounded-lg hover:bg-white dark:hover:bg-slate-900/70 text-xs transition-colors cursor-pointer"
                                >
                                  <span className="flex items-center gap-2 min-w-0">
                                    {rowOff ? (
                                      <Square className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                    ) : (
                                      <CheckSquare className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                    )}
                                    <span
                                      className={`truncate ${
                                        rowOff
                                          ? 'line-through text-slate-400'
                                          : 'text-slate-700 dark:text-slate-200 font-medium'
                                      }`}
                                    >
                                      {row.evalInfo.label}
                                      {row.evalInfo.isWip && (
                                        <span className="mr-1.5 text-[10px] text-indigo-600 dark:text-indigo-400 font-bold">
                                          (پایه مشترک)
                                        </span>
                                      )}
                                      {rowOff && wipMode === 'link_live' && (
                                        <span className="mr-1.5 text-[10px] text-rose-500 font-bold">
                                          (حذف‌شده فقط در این فرمول)
                                        </span>
                                      )}
                                    </span>
                                  </span>
                                  <span className={`text-[11px] font-bold tabular-nums shrink-0 ${rowOff ? 'line-through text-slate-400' : 'text-slate-500 dark:text-slate-400'}`}>
                                    {formatWithCommas(previewQty)} {row.evalInfo.consumptionUnit}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </UnifiedModal>
  );
};

export default CopyFormulaOrStageModal;
