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
  Product,
  ProductFormula,
  ProductFormulaItem,
  UnitConversion,
} from '../../types';
import { UnifiedModal, ErpButton } from '../ui/UnifiedErpUi';
import SearchableSelect from '../SearchableSelect';
import {
  buildCopiedIngredientsFromSource,
  detectWipCycle,
  evaluateFormulaItem,
  hasMultiStageConfig,
  resolveFormulaMaterial,
  type CopyFormulaScope,
  type CopyWipMode,
} from '../../utils/multiStageCogsEngine';
import { doesFormulaMatchProduct, formatWithCommas, toPersianDigits } from '../../utils/persianUtils';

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
  onApply: (result: {
    copiedItems: ProductFormulaItem[];
    copiedPackagingItems: ProductFormulaItem[];
    sourceProductName: string;
    copiedStageName?: string;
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
  onApply,
}) => {
  const [sourceProductId, setSourceProductId] = useState('');
  const [scope, setScope] = useState<CopyFormulaScope>('full_formula');
  const [selectedStageId, setSelectedStageId] = useState('');
  const [scaleMode, setScaleMode] = useState<'multiplier' | 'weight'>('multiplier');
  const [scaleFactor, setScaleFactor] = useState<string>('1');
  const [targetWeightGrams, setTargetWeightGrams] = useState<string>('');
  const [wipMode, setWipMode] = useState<CopyWipMode>('link_live');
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
    setScaleMode('multiplier');
    setScaleFactor('1');
    setTargetWeightGrams('');
    setWipMode('link_live');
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
    if (sourceProduct?.isWip) {
      setWipMode('link_live');
    }
  }, [sourceProductId, isSourceMulti, sourceStages, sourceProduct?.isWip]);

  // Does source itself or any item inside selected scope involve a semi-finished (WIP) product?
  const containsWip = useMemo(() => {
    if (!sourceProduct) return false;
    if (sourceProduct.isWip) return true;
    const list: ProductFormulaItem[] =
      scope === 'single_stage' && isSourceMulti
        ? sourceStages.find((s) => s.id === selectedStageId)?.ingredients || []
        : isSourceMulti
          ? sourceStages.flatMap((s) => s.ingredients || [])
          : sourceFormula?.ingredients || [];
    return list.some((it) => resolveFormulaMaterial(it.rawMaterialId, items, periodProducts).isWip);
  }, [sourceProduct, sourceFormula, sourceStages, scope, selectedStageId, isSourceMulti, items, periodProducts]);

  // Cycle check when linking a WIP product live
  const liveCycleCheck = useMemo(() => {
    if (!sourceProduct || wipMode !== 'link_live' || !targetProductId) {
      return { hasCycle: false, cyclePath: [] as string[] };
    }
    if (sourceProduct.isWip && scope === 'full_formula') {
      return detectWipCycle(targetProductId, sourceProduct.id, periodFormulas, periodProducts, periodId);
    }
    return { hasCycle: false, cyclePath: [] as string[] };
  }, [sourceProduct, wipMode, targetProductId, scope, periodFormulas, periodProducts, periodId]);

  const toggleExclude = (key: string) => {
    setExcludedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Checklist rows shown to user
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
            item,
            evalInfo: evaluateFormulaItem(item, items, periodProducts, conversions),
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
          item,
          evalInfo: evaluateFormulaItem(item, items, periodProducts, conversions),
        })),
      }));
    }
    return [
      {
        id: 'flat',
        name: sourceFormula.name || 'مواد فرمول مبدأ',
        items: (sourceFormula.ingredients || []).map((item, idx) => ({
          key: `flat::${idx}`,
          item,
          evalInfo: evaluateFormulaItem(item, items, periodProducts, conversions),
        })),
      },
    ];
  }, [sourceFormula, scope, isSourceMulti, sourceStages, selectedStageId, items, periodProducts, conversions]);

  const parsedFactor = Number(scaleFactor);
  const parsedTargetWeight = Number(targetWeightGrams);

  const previewResult = useMemo(() => {
    if (!sourceProduct) return null;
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
    selectedStageId,
    scaleMode,
    parsedFactor,
    parsedTargetWeight,
    wipMode,
    excludedKeys,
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
    });
    onClose();
  };

  const canApply = Boolean(
    sourceProduct &&
      previewResult?.ok &&
      (previewResult.copiedItems.length > 0 || previewResult.copiedPackagingItems.length > 0) &&
      !liveCycleCheck.hasCycle
  );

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

            {/* Step 3: Scaling */}
            <div className="space-y-2">
              <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Scale className="w-3.5 h-3.5 text-slate-500" />
                <span>۳. مقیاس‌پذیری خودکار مقدار مواد</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 dark:bg-slate-800/40 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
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
                    className="w-20 h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-center tabular-nums text-xs disabled:opacity-50"
                  />
                  <span>برابر</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-700 dark:text-slate-300">
                  <input
                    type="radio"
                    name="scaleMode"
                    checked={scaleMode === 'weight'}
                    onChange={() => setScaleMode('weight')}
                    className="text-rose-600 focus:ring-rose-500"
                  />
                  <span>وزن مورد نیاز:</span>
                  <input
                    type="number"
                    min="1"
                    placeholder="مثلاً 600"
                    value={targetWeightGrams}
                    disabled={scaleMode !== 'weight'}
                    onChange={(e) => setTargetWeightGrams(e.target.value)}
                    className="w-24 h-8 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-center tabular-nums text-xs disabled:opacity-50"
                  />
                  <span>گرم</span>
                </label>
              </div>
              {previewResult && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  ضریب مؤثر محاسبه‌شده: <strong>{toPersianDigits(Number(previewResult.effectiveScaleFactor.toFixed(3)))}×</strong>
                  {previewResult.sourceReferenceWeightGrams > 0 && (
                    <> (وزن مبنای مبدأ: {formatWithCommas(Math.round(previewResult.sourceReferenceWeightGrams))} گرم)</>
                  )}
                </p>
              )}
            </div>

            {/* Step 4: WIP Mode (only shown if source is or contains semi-finished) */}
            {containsWip && (
              <div className="space-y-2">
                <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200">
                  ۴. روش افزودن پایه مشترک / نیمه‌ساخته
                </label>
                <div className="space-y-2">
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
                        <span>خود نیمه‌ساخته را اضافه کن (لینک زنده)</span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400">
                        اگر قیمت مواد یا فرمول پایه مشترک تغییر کند، بهای این محصول هم خودکار به‌روز می‌شود.
                      </p>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                      wipMode === 'flatten_ingredients'
                        ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                    }`}
                  >
                    <input
                      type="radio"
                      name="wipMode"
                      checked={wipMode === 'flatten_ingredients'}
                      onChange={() => setWipMode('flatten_ingredients')}
                      className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                    />
                    <div className="space-y-0.5">
                      <div className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                        <Unlink className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span>مواد اولیه داخل آن را منتقل کن (کپی مستقل و قابل ویرایش)</span>
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400">
                        مواد خام داخل نیمه‌ساخته باز شده و مستقیم در فرمول جدید قرار می‌گیرند؛ بدون هیچ تغییری روی فرمول مبدأ.
                      </p>
                    </div>
                  </label>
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

            {/* Checklist (only when copying individual items / flattened / non-single-live-WIP) */}
            {!(sourceProduct.isWip && wipMode === 'link_live' && scope === 'full_formula') &&
              checklistSections.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-extrabold text-slate-700 dark:text-slate-200">
                    انتخاب اقلام جهت انتقال (برای حذف مثلاً «تزیین» تیک آن را بردارید):
                  </div>
                  <div className="space-y-2 max-h-56 overflow-y-auto pl-1">
                    {checklistSections.map((sec) => {
                      const stageKey = `stage::${sec.id}`;
                      const stageExcluded = excludedKeys.has(stageKey);
                      return (
                        <div
                          key={sec.id}
                          className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40 p-2.5 space-y-1.5"
                        >
                          {isSourceMulti && scope === 'full_formula' && (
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
                          )}
                          {!stageExcluded && (
                            <div className="space-y-1 pr-2">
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
                                      </span>
                                    </span>
                                    <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                                      {toPersianDigits(previewQty)} {row.evalInfo.consumptionUnit}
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
