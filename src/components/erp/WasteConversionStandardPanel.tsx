/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Standard Waste Conversion Ratio & Allowed Disposition Policy Panel
 * («استاندارد ضریب تبدیل به ضایعات»)
 *
 * - Weight-based products (کیلوگرم/گرم): captures source weight & converted weight -> computes factor automatically.
 * - Count-based products (عدد/بسته/...): captures converted weight per 1 unit -> computes factor automatically.
 * - Per-product allowed disposition policy (unsellable waste / sellable waste / convert to product / restock)
 *   to prevent operator errors during daily disposition.
 */

import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Edit3,
  Plus,
  Save,
  Scale,
  Search,
  Trash2,
} from 'lucide-react';
import type { AppDatabase, WasteConversionStandardRule } from '../../types';
import { GENERAL_WAREHOUSE_ID, GENERAL_WAREHOUSE_NAME } from '../../shared/erpSuite';
import { nextSimpleId } from '../../utils/simpleId';
import { formatWithCommas, toEnglishDigits, toPersianDigits } from '../../utils/persianUtils';
import { ErpButton } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  currentUserName?: string;
}

export function isProductWeightUnit(unit?: string): boolean {
  const u = String(unit || '').trim().toLowerCase();
  return (
    u.includes('کیلو') ||
    u.includes('گرم') ||
    u === 'kg' ||
    u === 'g' ||
    u === 'gr' ||
    u === 'gram' ||
    u === 'kilogram'
  );
}

export const WasteConversionStandardPanel: React.FC<Props> = ({
  db,
  onUpdateDb,
  activePeriodId,
  currentUserName,
}) => {
  const feedback = useErpFeedback();
  const [viewMode, setViewMode] = useState<'table' | 'form'>('table');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  // Form state
  const [sourceProductId, setSourceProductId] = useState('');
  const [sourceWeightInput, setSourceWeightInput] = useState('1');
  const [convertedWeightInput, setConvertedWeightInput] = useState('');
  const [defaultTargetKind, setDefaultTargetKind] = useState<'product' | 'item'>('product');
  const [defaultTargetId, setDefaultTargetId] = useState('');
  const [defaultTargetWarehouseId, setDefaultTargetWarehouseId] = useState(GENERAL_WAREHOUSE_ID);
  const [allowDisposeUnsellable, setAllowDisposeUnsellable] = useState(true);
  const [allowDisposeSellable, setAllowDisposeSellable] = useState(true);
  const [allowConvertToProduct, setAllowConvertToProduct] = useState(false);
  const [allowRestockUsable, setAllowRestockUsable] = useState(true);
  const [notes, setNotes] = useState('');

  const periodProducts = useMemo(
    () =>
      (db.products || [])
        .filter((p) => p && (!p.periodId || p.periodId === activePeriodId))
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'fa')),
    [db.products, activePeriodId]
  );

  const periodItems = useMemo(
    () =>
      (db.items || [])
        .filter((it) => it && (!it.periodId || it.periodId === activePeriodId))
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'fa')),
    [db.items, activePeriodId]
  );

  const warehouses = useMemo(() => {
    const raw = (db.warehouses || []).filter((w) => w && (!w.periodId || w.periodId === activePeriodId));
    const hasGeneral = raw.some((w) => String(w.id) === GENERAL_WAREHOUSE_ID || String(w.code) === '0');
    const list = raw.map((w) => ({ id: w.id, name: w.name }));
    if (!hasGeneral) list.unshift({ id: GENERAL_WAREHOUSE_ID, name: GENERAL_WAREHOUSE_NAME });
    return list;
  }, [db.warehouses, activePeriodId]);

  const rules = useMemo(
    () =>
      (db.wasteConversionStandards || []).filter(
        (r) => r && (!r.periodId || r.periodId === activePeriodId)
      ),
    [db.wasteConversionStandards, activePeriodId]
  );

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        String(r.sourceProductName || '').toLowerCase().includes(q) ||
        String(r.sourceProductCode || '').toLowerCase().includes(q) ||
        String(r.defaultTargetName || '').toLowerCase().includes(q)
    );
  }, [rules, search]);

  const selectedSourceProduct = useMemo(
    () => periodProducts.find((p) => p.id === sourceProductId) || null,
    [periodProducts, sourceProductId]
  );

  const isWeightBased = useMemo(
    () => isProductWeightUnit(selectedSourceProduct?.unit),
    [selectedSourceProduct]
  );

  const parsedSourceWeight = Number(toEnglishDigits(sourceWeightInput || '0')) || 0;
  const parsedConvertedWeight = Number(toEnglishDigits(convertedWeightInput || '0')) || 0;

  const computedFactor = useMemo(() => {
    if (parsedConvertedWeight <= 0) return 0;
    if (isWeightBased) {
      if (parsedSourceWeight <= 0) return 0;
      return Number((parsedConvertedWeight / parsedSourceWeight).toFixed(6));
    }
    return Number(parsedConvertedWeight.toFixed(6));
  }, [isWeightBased, parsedSourceWeight, parsedConvertedWeight]);

  const resetForm = () => {
    setEditingId(null);
    setSourceProductId('');
    setSourceWeightInput('1');
    setConvertedWeightInput('');
    setDefaultTargetKind('product');
    setDefaultTargetId('');
    setDefaultTargetWarehouseId(GENERAL_WAREHOUSE_ID);
    setAllowDisposeUnsellable(true);
    setAllowDisposeSellable(true);
    setAllowConvertToProduct(false);
    setAllowRestockUsable(true);
    setNotes('');
  };

  const openAddForm = () => {
    resetForm();
    setViewMode('form');
  };

  const openEditForm = (rule: WasteConversionStandardRule) => {
    setEditingId(rule.id);
    setSourceProductId(rule.sourceProductId);
    setSourceWeightInput(String(rule.sourceWeightKg || 1));
    setConvertedWeightInput(String(rule.convertedWeightKg || ''));
    setDefaultTargetKind(rule.defaultTargetKind || 'product');
    setDefaultTargetId(rule.defaultTargetId || '');
    setDefaultTargetWarehouseId(rule.defaultTargetWarehouseId || GENERAL_WAREHOUSE_ID);
    setAllowDisposeUnsellable(rule.allowDisposeUnsellable !== false);
    setAllowDisposeSellable(rule.allowDisposeSellable !== false);
    setAllowConvertToProduct(Boolean(rule.allowConvertToProduct));
    setAllowRestockUsable(rule.allowRestockUsable !== false);
    setNotes(rule.notes || '');
    setViewMode('form');
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSourceProduct) {
      feedback.error('لطفاً محصول مبدا را انتخاب کنید.');
      return;
    }
    if (!allowDisposeUnsellable && !allowDisposeSellable && !allowConvertToProduct && !allowRestockUsable) {
      feedback.error('حداقل یک وضعیت مجاز تعیین تکلیف باید انتخاب شود.');
      return;
    }
    if (allowDisposeSellable) {
      if (isWeightBased && parsedSourceWeight <= 0) {
        feedback.error('برای محصول وزنی، وزن مبدا باید بزرگ‌تر از صفر باشد.');
        return;
      }
      if (parsedConvertedWeight <= 0 || computedFactor <= 0) {
        feedback.error('برای ضایعات با قابلیت فروش، وزن پس از تبدیل باید بزرگ‌تر از صفر وارد شود.');
        return;
      }
    }

    const dup = rules.find(
      (r) => r.sourceProductId === selectedSourceProduct.id && r.id !== editingId
    );
    if (dup) {
      feedback.error(`برای محصول «${selectedSourceProduct.name}» قبلاً استاندارد تعریف شده است. آن را ویرایش کنید.`);
      return;
    }

    const targetObj =
      defaultTargetKind === 'product'
        ? periodProducts.find((p) => p.id === defaultTargetId)
        : periodItems.find((it) => it.id === defaultTargetId);

    const allRules = [...(db.wasteConversionStandards || [])];
    const nowIso = new Date().toISOString();
    const record: WasteConversionStandardRule = {
      id: editingId || nextSimpleId(allRules, 'wasteConversionStandards'),
      periodId: activePeriodId,
      sourceProductId: selectedSourceProduct.id,
      sourceProductCode: selectedSourceProduct.code || '',
      sourceProductName: selectedSourceProduct.name,
      sourceUnit: selectedSourceProduct.unit || 'عدد',
      isWeightBased,
      sourceWeightKg: isWeightBased ? parsedSourceWeight : 1,
      convertedWeightKg: parsedConvertedWeight > 0 ? parsedConvertedWeight : 0,
      conversionFactor: computedFactor > 0 ? computedFactor : 0,
      defaultTargetKind: targetObj ? defaultTargetKind : undefined,
      defaultTargetId: targetObj ? targetObj.id : undefined,
      defaultTargetCode: targetObj ? String((targetObj as any).code || '') : undefined,
      defaultTargetName: targetObj ? targetObj.name : undefined,
      defaultTargetUnit: targetObj
        ? String((targetObj as any).unit || (targetObj as any).baseUnit || 'کیلوگرم')
        : 'کیلوگرم',
      defaultTargetWarehouseId: defaultTargetWarehouseId || GENERAL_WAREHOUSE_ID,
      allowDisposeUnsellable,
      allowDisposeSellable,
      allowConvertToProduct,
      allowRestockUsable,
      notes: notes.trim() || undefined,
      updatedBy: currentUserName || 'کاربر سامانه',
      updatedAt: nowIso,
    };

    const nextList = editingId
      ? allRules.map((r) => (r.id === editingId ? record : r))
      : [record, ...allRules];

    onUpdateDb({ ...db, wasteConversionStandards: nextList });
    feedback.success(
      editingId
        ? `استاندارد تبدیل «${record.sourceProductName}» ویرایش شد.`
        : `استاندارد ضریب تبدیل «${record.sourceProductName}» با موفقیت ثبت شد.`
    );
    resetForm();
    setViewMode('table');
  };

  const handleDelete = (rule: WasteConversionStandardRule) => {
    const nextList = (db.wasteConversionStandards || []).filter((r) => r.id !== rule.id);
    onUpdateDb({ ...db, wasteConversionStandards: nextList });
    feedback.success(`استاندارد «${rule.sourceProductName}» حذف شد.`);
  };

  if (viewMode === 'form') {
    return (
      <form
        onSubmit={handleSave}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5"
        dir="rtl"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Scale className="w-5 h-5 text-emerald-600" />
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                {editingId ? 'ویرایش استاندارد ضریب تبدیل به ضایعات' : 'تعریف استاندارد ضریب تبدیل به ضایعات'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                تعیین ضریب تبدیل دقیق (وزنی/تعدادی) و محدود کردن وضعیت‌های مجاز تعیین تکلیف برای جلوگیری از خطای کاربر
              </p>
            </div>
          </div>
          <ErpButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              resetForm();
              setViewMode('table');
            }}
            icon={<ArrowRight className="w-4 h-4" />}
          >
            بازگشت به جدول
          </ErpButton>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-6 space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300">محصول مبدا *</label>
            <select
              value={sourceProductId}
              onChange={(e) => setSourceProductId(e.target.value)}
              required
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
            >
              <option value="">-- انتخاب محصول دوره فعال --</option>
              {periodProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} {p.code ? `(${p.code})` : ''} — واحد: {p.unit || 'عدد'}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-6 space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300">واحد و مبنای محاسبه</label>
            <div className="px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-bold text-slate-700 dark:text-slate-300">
              {selectedSourceProduct
                ? isWeightBased
                  ? `واحد وزنی (${selectedSourceProduct.unit}) — ورود وزن مبدا و وزن پس از تبدیل`
                  : `واحد تعدادی (${selectedSourceProduct.unit || 'عدد'}) — ورود وزن پس از تبدیل به ازای هر ۱ ${selectedSourceProduct.unit || 'عدد'}`
                : 'ابتدا محصول مبدا را انتخاب کنید'}
            </div>
          </div>
        </div>

        {/* Weight/Count Conversion Calculation */}
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-3">
          <div className="text-xs font-black text-slate-800 dark:text-slate-100">
            محاسبه ضریب تبدیل به ضایعات با قابلیت فروش
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            {isWeightBased && (
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  وزن محصول مبدا ({selectedSourceProduct?.unit || 'کیلوگرم'})
                </label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={sourceWeightInput}
                  onChange={(e) => setSourceWeightInput(e.target.value)}
                  placeholder="مثلاً 10"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono tabular-nums"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
                {isWeightBased
                  ? 'وزن پس از تبدیل (مثلاً وزن خشک‌شده / آرد سوخاری)'
                  : `وزن پس از تبدیل به ازای هر ۱ ${selectedSourceProduct?.unit || 'عدد'} (کیلوگرم)`}
              </label>
              <input
                type="number"
                step="any"
                min="0"
                value={convertedWeightInput}
                onChange={(e) => setConvertedWeightInput(e.target.value)}
                placeholder={isWeightBased ? 'مثلاً 6' : 'مثلاً 0.12'}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-500">ضریب تبدیل محاسبه‌شده (خودکار)</label>
              <div className="px-3 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 text-sm font-black font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                {computedFactor > 0 ? toPersianDigits(String(computedFactor)) : '—'}
              </div>
            </div>
          </div>
          {computedFactor > 0 && selectedSourceProduct && (
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              فرمول اعمال‌شده:{' '}
              <span className="font-bold text-slate-900 dark:text-white">
                هر ۱ {selectedSourceProduct.unit || 'واحد'} «{selectedSourceProduct.name}» ={' '}
                {toPersianDigits(String(computedFactor))} واحد کالای مقصد
              </span>
            </div>
          )}
        </div>

        {/* Default Destination Item & Warehouse */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300">نوع کالای مقصد پیش‌فرض</label>
            <select
              value={defaultTargetKind}
              onChange={(e) => {
                setDefaultTargetKind(e.target.value as 'product' | 'item');
                setDefaultTargetId('');
              }}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
            >
              <option value="product">محصول (مثل آرد سوخاری / ضایعات فروش)</option>
              <option value="item">کالا / ماده اولیه انبار</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300">
              کالا / محصول مقصد پیش‌فرض (اختیاری)
            </label>
            <select
              value={defaultTargetId}
              onChange={(e) => setDefaultTargetId(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
            >
              <option value="">-- انتخاب هنگام تعیین تکلیف --</option>
              {(defaultTargetKind === 'product' ? periodProducts : periodItems).map((it: any) => (
                <option key={it.id} value={it.id}>
                  {it.name} ({it.unit || it.baseUnit || 'کیلوگرم'})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300">انبار مقصد پیش‌فرض</label>
            <select
              value={defaultTargetWarehouseId}
              onChange={(e) => setDefaultTargetWarehouseId(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Allowed Dispositions Policy */}
        <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="text-xs font-black text-slate-900 dark:text-white">
            وضعیت‌های مجاز تعیین تکلیف برای این محصول (جلوگیری از خطای کاربر)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60">
              <input
                type="checkbox"
                checked={allowDisposeUnsellable}
                onChange={(e) => setAllowDisposeUnsellable(e.target.checked)}
                className="w-4 h-4 accent-rose-600"
              />
              <span className="font-bold">ضایعات بدون فروش (هزینه)</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60">
              <input
                type="checkbox"
                checked={allowDisposeSellable}
                onChange={(e) => setAllowDisposeSellable(e.target.checked)}
                className="w-4 h-4 accent-amber-600"
              />
              <span className="font-bold">ضایعات با قابلیت فروش</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60">
              <input
                type="checkbox"
                checked={allowConvertToProduct}
                onChange={(e) => setAllowConvertToProduct(e.target.checked)}
                className="w-4 h-4 accent-sky-600"
              />
              <span className="font-bold">تبدیل به محصول دیگر</span>
            </label>
            <label className="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60">
              <input
                type="checkbox"
                checked={allowRestockUsable}
                onChange={(e) => setAllowRestockUsable(e.target.checked)}
                className="w-4 h-4 accent-emerald-600"
              />
              <span className="font-bold">بازگشت قابل‌فروش به انبار</span>
            </label>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-bold text-slate-700 dark:text-slate-300">توضیحات تکمیلی (اختیاری)</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="مثلاً نان ساندویچی پس از خشک شدن و آسیاب به آرد سوخاری تبدیل می‌شود"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <ErpButton
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              resetForm();
              setViewMode('table');
            }}
          >
            انصراف
          </ErpButton>
          <ErpButton type="submit" variant="primary" size="sm" icon={<Save className="w-4 h-4" />}>
            {editingId ? 'ذخیره تغییرات' : 'ثبت استاندارد تبدیل'}
          </ErpButton>
        </div>
      </form>
    );
  }

  return (
    <div
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden"
      dir="rtl"
    >
      <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
            <Scale className="w-4 h-4 text-emerald-600" />
            استاندارد ضریب تبدیل به ضایعات و قوانین مجاز تعیین تکلیف
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            ضریب تبدیل محصولات به ضایعات قابل فروش و تعیین گزینه‌های مجاز برای هر محصول جهت جلوگیری از خطای کاربر
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجوی محصول..."
              className="pr-8 pl-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs w-48"
            />
          </div>
          <ErpButton variant="primary" size="sm" onClick={openAddForm} icon={<Plus className="w-4 h-4" />}>
            افزودن استاندارد جدید
          </ErpButton>
        </div>
      </div>

      {filteredRules.length === 0 ? (
        <div className="p-10 text-center space-y-2">
          <div className="text-sm font-bold text-slate-700 dark:text-slate-200">
            هنوز استاندارد ضریب تبدیلی ثبت نشده است
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            با تعریف ضریب تبدیل هر محصول (وزنی یا تعدادی) و تعیین گزینه‌های مجاز تعیین تکلیف، انتقال به ضایعات قابل فروش به‌صورت خودکار و بدون خطا محاسبه می‌شود.
          </p>
          <div className="pt-2">
            <ErpButton variant="primary" size="sm" onClick={openAddForm} icon={<Plus className="w-4 h-4" />}>
              افزودن اولین استاندارد
            </ErpButton>
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
              <tr>
                <th className="py-3 px-3">محصول مبدا</th>
                <th className="py-3 px-3">مبنای تبدیل</th>
                <th className="py-3 px-3 text-center">ضریب تبدیل</th>
                <th className="py-3 px-3">کالای مقصد پیش‌فرض</th>
                <th className="py-3 px-3">وضعیت‌های مجاز تعیین تکلیف</th>
                <th className="py-3 px-3 text-center">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredRules.map((rule) => {
                const allowedLabels: string[] = [];
                if (rule.allowDisposeUnsellable) allowedLabels.push('ضایعات بدون فروش');
                if (rule.allowDisposeSellable) allowedLabels.push('ضایعات قابل فروش');
                if (rule.allowConvertToProduct) allowedLabels.push('تبدیل به محصول');
                if (rule.allowRestockUsable !== false) allowedLabels.push('بازگشت قابل فروش');

                return (
                  <tr key={rule.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3">
                      <div className="font-bold text-slate-900 dark:text-white">{rule.sourceProductName}</div>
                      <div className="text-[11px] text-slate-500">
                        واحد: {rule.sourceUnit}
                        {rule.sourceProductCode ? ` · کد ${toPersianDigits(rule.sourceProductCode)}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 tabular-nums">
                      {rule.isWeightBased
                        ? `${toPersianDigits(formatWithCommas(rule.sourceWeightKg || 1))} ${rule.sourceUnit} ← ${toPersianDigits(formatWithCommas(rule.convertedWeightKg))} کیلوگرم`
                        : `هر ۱ ${rule.sourceUnit} ← ${toPersianDigits(String(rule.convertedWeightKg))} کیلوگرم`}
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono font-black tabular-nums text-emerald-700 dark:text-emerald-300">
                      {rule.conversionFactor > 0 ? toPersianDigits(String(rule.conversionFactor)) : '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        {rule.defaultTargetName || 'انتخاب هنگام تعیین تکلیف'}
                      </div>
                      {rule.defaultTargetUnit && (
                        <div className="text-[11px] text-slate-500">واحد مقصد: {rule.defaultTargetUnit}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-[11px] text-slate-600 dark:text-slate-300">
                      {allowedLabels.join(' · ')}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditForm(rule)}
                          className="p-1.5 rounded-lg text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-900/30 cursor-pointer"
                          title="ویرایش"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(rule)}
                          className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/30 cursor-pointer"
                          title="حذف"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default WasteConversionStandardPanel;
