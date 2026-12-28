/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Professional A4 Printable Blank COGS & Recipe Data-Collection Form
 * tailored for Bakery & Pastry production (weight-based & unit-based items,
 * baking weight loss / moisture evaporation, yield calculation, packaging,
 * and workshop labor timing).
 */

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X, FileText } from 'lucide-react';
import type { Department, Product, ProductCategory } from '../../types';
import { getTodayJalali, toPersianDigits } from '../../utils/persianUtils';

export type BlankFormProductMode = 'general' | 'weighted' | 'unit';
export type BlankFormLayoutMode = 'two_page' | 'compact_one_page';

export interface CogsBlankFormulationPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  periodName?: string;
  branchName?: string;
  departments?: Department[];
  selectedProduct?: Product | null;
  selectedProductCategory?: ProductCategory | null;
}

const LABOR_STAGES: ReadonlyArray<{ title: string; hint: string }> = [
  { title: 'توزین و آماده‌سازی مواد اولیه', hint: 'الک، ذوب، جداسازی تخم‌مرغ و توزین دقیق' },
  { title: 'خمیرگیری، میکس و استراحت / تخمیر', hint: 'میکسر، خمیرگیر، اتاق تخمیر یا استراحت یخچالی' },
  { title: 'چانه‌گیری، پهن‌کردن و فرم‌دهی', hint: 'برش، قالب‌زدن، مغزی‌گذاری و چیدمان در سینی' },
  { title: 'پخت در فر و کنترل حرارت', hint: 'بارگذاری، بخاردهی، چرخش سینی و تخلیه' },
  { title: 'تزیین، کرم‌کشی، روکش و تکمیل', hint: 'گاناش، فیلینگ پس از پخت، شربت یا رومال' },
  { title: 'خنک‌سازی، برش و بسته‌بندی نهایی', hint: 'ترازو، سلفون، جعبه‌گذاری و لیبل‌زنی' },
];

export const CogsBlankFormulationPrintModal: React.FC<CogsBlankFormulationPrintModalProps> = ({
  isOpen,
  onClose,
  periodName,
  branchName,
  departments = [],
  selectedProduct,
  selectedProductCategory,
}) => {
  const [productMode, setProductMode] = useState<BlankFormProductMode>('general');
  const [layoutMode, setLayoutMode] = useState<BlankFormLayoutMode>('two_page');
  const [ingredientRowCount, setIngredientRowCount] = useState<number>(14);
  const [prefillSelectedProduct, setPrefillSelectedProduct] = useState<boolean>(false);

  // Sync body print class cleanly so @media print isolates only this portal
  useEffect(() => {
    if (!isOpen) return;
    document.body.classList.add('cogs-blank-form-print-active');
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.classList.remove('cogs-blank-form-print-active');
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  const effectiveIngredientRows = useMemo(() => {
    if (layoutMode === 'compact_one_page') return 10;
    return ingredientRowCount;
  }, [layoutMode, ingredientRowCount]);

  const effectivePackagingRows = layoutMode === 'compact_one_page' ? 4 : 6;
  const todayJalali = useMemo(() => toPersianDigits(getTodayJalali()), []);

  const departmentLabels = useMemo(() => {
    const names = departments
      .map((d) => String(d.name || '').trim())
      .filter(Boolean)
      .slice(0, 5);
    return names.length > 0 ? names : ['قنادی', 'نانوایی', 'کافه', 'فینگرفود'];
  }, [departments]);

  const prefilledDeptName = useMemo(() => {
    if (!prefillSelectedProduct || !selectedProductCategory?.departmentId) return '';
    return departments.find((d) => d.id === selectedProductCategory.departmentId)?.name || '';
  }, [prefillSelectedProduct, selectedProductCategory, departments]);

  if (!isOpen) return null;

  const showUnitFields = productMode === 'general' || productMode === 'unit';
  const showWeightedHint = productMode === 'general' || productMode === 'weighted';
  const isCompact = layoutMode === 'compact_one_page';

  const modeTitleSuffix =
    productMode === 'weighted'
      ? 'محصولات وزنی (کیلویی)'
      : productMode === 'unit'
        ? 'محصولات عددی (تعدادی / چانه‌ای)'
        : 'محصولات وزنی و عددی';

  const handlePrint = () => {
    window.print();
  };

  const modalContent = (
    <div
      id="cogs-blank-form-print-portal"
      className="fixed inset-0 z-[120] bg-slate-950/85 backdrop-blur-sm flex flex-col overflow-hidden"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-label="پیش‌نمایش و چاپ فرم خام فرمولاسیون و بهای تمام‌شده"
    >
      {/* Interactive Top Control Bar (hidden on print) */}
      <div className="print:hidden shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
            <FileText className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-black text-slate-900 dark:text-slate-100 truncate">
              فرم خام گردآوری اطلاعات فرمولاسیون و بهای تمام‌شده (نان و شیرینی)
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              آماده چاپ در قطع A4 برای تکمیل دستی توسط مدیر تولید و استادکار کارگاه — شامل کنترل افت وزن پخت و بازده
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          >
            <Printer className="w-4 h-4 shrink-0" />
            <span>چاپ فرم (A4)</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <X className="w-4 h-4 shrink-0" />
            <span>بستن</span>
          </button>
        </div>
      </div>

      {/* Print Configuration Bar (hidden on print) */}
      <div className="print:hidden shrink-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
        {/* Product Unit Mode */}
        <div className="flex items-center gap-2">
          <span className="font-bold text-slate-600 dark:text-slate-400 whitespace-nowrap">نوع محصول:</span>
          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/80 dark:bg-slate-900 border border-slate-300/70 dark:border-slate-800">
            {(
              [
                { id: 'general', label: 'عمومی (وزنی و عددی)' },
                { id: 'weighted', label: 'فقط وزنی (کیلو)' },
                { id: 'unit', label: 'فقط عددی (تعدادی)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setProductMode(opt.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  productMode === opt.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Layout Mode */}
        <div className="flex items-center gap-2">
          <span className="font-bold text-slate-600 dark:text-slate-400 whitespace-nowrap">چیدمان چاپ:</span>
          <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/80 dark:bg-slate-900 border border-slate-300/70 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setLayoutMode('two_page')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                layoutMode === 'two_page'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              ۲ صفحه‌ای کامل (جای دست‌خط استاندارد)
            </button>
            <button
              type="button"
              onClick={() => setLayoutMode('compact_one_page')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                layoutMode === 'compact_one_page'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              ۱ صفحه‌ای فشرده کارگاهی
            </button>
          </div>
        </div>

        {/* Ingredient Rows selector (only in 2-page mode) */}
        {!isCompact && (
          <div className="flex items-center gap-2">
            <span className="font-bold text-slate-600 dark:text-slate-400 whitespace-nowrap">ردیف مواد اولیه:</span>
            <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-200/80 dark:bg-slate-900 border border-slate-300/70 dark:border-slate-800">
              {[12, 14, 18].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setIngredientRowCount(n)}
                  className={`px-2 py-1 rounded-md text-[11px] font-bold tabular-nums transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    ingredientRowCount === n
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {toPersianDigits(n)} ردیف
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Optional pre-fill header from currently selected product */}
        {selectedProduct && (
          <label className="inline-flex items-center gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={prefillSelectedProduct}
              onChange={(e) => setPrefillSelectedProduct(e.target.checked)}
              className="rounded border-slate-400 text-rose-600 focus:ring-rose-500"
            />
            <span>درج نام کالای فعلی در سربرگ ({selectedProduct.name})</span>
          </label>
        )}
      </div>

      {/* Scrollable A4 Preview Area */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-200/90 dark:bg-slate-950/90">
        <div
          id="cogs-blank-form-document"
          className="mx-auto w-full max-w-[210mm] space-y-6 print:space-y-0"
        >
          {/* ================= PAGE 1 ================= */}
          <section className="cogs-print-page bg-white text-black border border-slate-300 shadow-xl print:shadow-none print:border-none rounded-sm p-[9mm] sm:p-[10mm] print:p-0">
            {/* Official Engineering Header */}
            <header className="grid grid-cols-[1fr_1.6fr_1fr] items-stretch border-2 border-black mb-3">
              <div className="p-2 border-l border-black flex flex-col justify-center">
                <div className="text-[11px] font-black text-black">واحد تولید و بهای تمام‌شده</div>
                <div className="text-[9.5px] font-bold text-slate-700 mt-0.5">
                  {branchName ? `شعبه / کارگاه: ${branchName}` : 'کارگاه تولید نان و شیرینی'}
                </div>
                {periodName && (
                  <div className="text-[9px] text-slate-600 mt-0.5">
                    دوره مالی: {periodName}
                  </div>
                )}
              </div>

              <div className="p-2 border-l border-black flex flex-col items-center justify-center text-center bg-slate-50">
                <h1 className="text-[13px] font-black text-black leading-snug">
                  فرم گردآوری اطلاعات فرمولاسیون و بهای تمام‌شده محصول
                </h1>
                <div className="text-[9.5px] font-bold text-slate-700 mt-0.5">
                  ویژه فرآورده‌های نان و شیرینی ({modeTitleSuffix}) — کنترل افت وزن پخت
                </div>
              </div>

              <div className="p-1.5 text-[9px] leading-relaxed flex flex-col justify-center space-y-0.5 tabular-nums">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold">کد فرم:</span>
                  <span className="font-mono font-bold" dir="ltr">FRM-COGS-01</span>
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold">شماره پرونده:</span>
                  <span>....................</span>
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold">تاریخ تکمیل:</span>
                  <span>۱۴۰... / .... / ....</span>
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold">صفحه:</span>
                  <span className="font-bold">{isCompact ? '۱ از ۱' : '۱ از ۲'}</span>
                </div>
              </div>
            </header>

            {/* Section 1: Product Identification */}
            <div className="mb-3">
              <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1 flex items-center justify-between">
                <h2 className="text-[10.5px] font-black text-black">
                  ۱. شناسنامه محصول، دپارتمان تولید و مبنای فروش
                </h2>
                <span className="text-[8.5px] font-bold text-slate-700">
                  تکمیل دقیق این بخش برای تعریف محصول و تسهیم حقوق مستقیم الزامی است
                </span>
              </div>

              <table className="w-full border-collapse border border-black text-[9.5px]">
                <tbody>
                  <tr>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5 w-[16%]">نام کامل محصول:</td>
                    <td className="border border-black px-2 py-1.5 w-[34%] font-bold">
                      {prefillSelectedProduct && selectedProduct ? selectedProduct.name : ''}
                    </td>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5 w-[18%]">کد کالا / حسابداری:</td>
                    <td className="border border-black px-2 py-1.5 w-[32%] font-mono" dir="ltr">
                      {prefillSelectedProduct && selectedProduct ? (selectedProduct.accountId || selectedProduct.code || '') : ''}
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">گروه / دسته‌بندی:</td>
                    <td className="border border-black px-2 py-1.5">
                      {prefillSelectedProduct && selectedProductCategory ? selectedProductCategory.name : ''}
                    </td>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">نوع فرآورده:</td>
                    <td className="border border-black px-2 py-1.5">
                      <span className="inline-flex items-center gap-3 flex-wrap">
                        <span>{prefillSelectedProduct && selectedProduct && !selectedProduct.isWip ? '☑' : '☐'} محصول نهایی (آماده فروش)</span>
                        <span>{prefillSelectedProduct && selectedProduct?.isWip ? '☑' : '☐'} نیمه‌ساخته (WIP / خمیر یا کرم پایه)</span>
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">دپارتمان / خط تولید:</td>
                    <td className="border border-black px-2 py-1.5" colSpan={3}>
                      <div className="flex items-center flex-wrap gap-x-4 gap-y-1">
                        {departmentLabels.map((dep) => (
                          <span key={dep}>
                            {prefilledDeptName === dep ? '☑' : '☐'} {dep}
                          </span>
                        ))}
                        <span>☐ سایر: .......................</span>
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">واحد فروش در فروشگاه:</td>
                    <td className="border border-black px-2 py-1.5" colSpan={3}>
                      <div className="flex items-center flex-wrap gap-x-4 gap-y-1">
                        {showWeightedHint && (
                          <span>
                            {productMode === 'weighted' || (prefillSelectedProduct && selectedProduct?.unit === 'کیلو') ? '☑' : '☐'}{' '}
                            <strong>وزنی (کیلوگرم)</strong>
                          </span>
                        )}
                        {showUnitFields && (
                          <span>
                            {productMode === 'unit' || (prefillSelectedProduct && selectedProduct?.unit === 'عدد') ? '☑' : '☐'}{' '}
                            <strong>عددی (تعدادی)</strong>
                          </span>
                        )}
                        <span>
                          ☐ بسته‌ای / جعبه‌ای — تعداد در بسته: ......... عدد &nbsp;|&nbsp; وزن خالص هر بسته: ............. گرم
                        </span>
                      </div>
                    </td>
                  </tr>
                  <tr>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">استادکار / سرپرست پخت:</td>
                    <td className="border border-black px-2 py-1.5"></td>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">تاریخ و نوبت تست پخت:</td>
                    <td className="border border-black px-2 py-1.5">تاریخ: ............... &nbsp;|&nbsp; شیفت: ☐ صبح ☐ عصر ☐ شب</td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Section 2: Raw Materials & Sub-recipes (BOM) */}
            <div className="mb-3">
              <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1 flex items-center justify-between">
                <h2 className="text-[10.5px] font-black text-black">
                  ۲. جدول مواد اولیه و نیمه‌ساخته مصرفی در یک بچ تولید (Recipe / BOM)
                </h2>
                <span className="text-[8.5px] font-bold text-slate-700">
                  تمامی مقادیر دقیقاً با ترازوی دیجیتال برای یک بچ استاندارد (خمیر + مغزی + روکش) ثبت شود
                </span>
              </div>

              <table className="w-full border-collapse border border-black text-[9px] tabular-nums">
                <thead>
                  <tr className="bg-slate-100 text-black font-black">
                    <th className="border border-black px-1 py-1.5 w-[5%] text-center">ردیف</th>
                    <th className="border border-black px-2 py-1.5 w-[28%] text-right">نام ماده اولیه یا نیمه‌ساخته (خمیر / کرم / مغزی)</th>
                    <th className="border border-black px-1.5 py-1.5 w-[10%] text-center">کد کالا</th>
                    <th className="border border-black px-1.5 py-1.5 w-[14%] text-center">مرحله مصرف</th>
                    <th className="border border-black px-1.5 py-1.5 w-[9%] text-center">واحد</th>
                    <th className="border border-black px-1.5 py-1.5 w-[13%] text-center">مقدار در یک بچ</th>
                    <th className="border border-black px-1 py-1.5 w-[9%] text-center">وزن‌دار؟</th>
                    <th className="border border-black px-1.5 py-1.5 w-[12%] text-right">برند / توضیحات</th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: effectiveIngredientRows }).map((_, idx) => (
                    <tr key={idx} className={isCompact ? 'h-[5.4mm]' : 'h-[6.4mm]'}>
                      <td className="border border-black text-center font-bold text-slate-700">
                        {toPersianDigits(idx + 1)}
                      </td>
                      <td className="border border-black px-1.5"></td>
                      <td className="border border-black px-1"></td>
                      <td className="border border-black px-1 text-center text-[8px] text-slate-500">
                        خمیر / مغزی / روکش
                      </td>
                      <td className="border border-black px-1 text-center text-[8px] text-slate-500">
                        گرم / عدد
                      </td>
                      <td className="border border-black px-1"></td>
                      <td className="border border-black px-1 text-center text-[8px]">
                        ☐ بله ☐ خیر
                      </td>
                      <td className="border border-black px-1"></td>
                    </tr>
                  ))}
                  <tr className="bg-slate-100 font-black">
                    <td className="border border-black px-2 py-1.5 text-right" colSpan={5}>
                      جمع کل وزن مواد خام ورودی در یک بچ (فقط اقلام وزن‌دار — شاخص A):
                    </td>
                    <td className="border border-black px-2 py-1.5 text-center" colSpan={3}>
                      ........................ گرم &nbsp;&nbsp;(= .................... کیلوگرم)
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Section 3: Baking Process, Pre/Post-Bake Weighing & Baking Loss */}
            <div className={isCompact ? 'mb-2.5' : 'mb-1'}>
              <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1 flex items-center justify-between">
                <h2 className="text-[10.5px] font-black text-black">
                  ۳. ترازو‌کشی قبل و بعد از پخت، محاسبه افت وزن (Baking Loss) و بازده خالص بچ
                </h2>
                <span className="text-[8.5px] font-bold text-slate-700">
                  مبنای دقیق تبدیل وزن بچ به بهای تمام‌شده هر کیلوگرم یا هر عدد
                </span>
              </div>

              <table className="w-full border-collapse border border-black text-[9px] tabular-nums">
                <tbody>
                  <tr>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5 w-[27%]">
                      وزن کل مواد خام بچ (شاخص A):
                    </td>
                    <td className="border border-black px-2 py-1.5 w-[23%]">........................ گرم</td>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5 w-[27%]">
                      پرت آماده‌سازی / خمیر چسبیده و دورریز قبل از فر (B):
                    </td>
                    <td className="border border-black px-2 py-1.5 w-[23%]">........................ گرم</td>
                  </tr>

                  <tr>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">
                      وزن خالص خمیر آماده پخت قبل از ورود به فر (C = A − B):
                    </td>
                    <td className="border border-black px-2 py-1.5">........................ گرم</td>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">
                      وزن کل محصول سالم پس از پخت و خنک‌شدن کامل (D):
                    </td>
                    <td className="border border-black px-2 py-1.5">........................ گرم</td>
                  </tr>

                  {showUnitFields && (
                    <tr className="bg-slate-50/60">
                      <td className="border border-black font-bold px-2 py-1.5">
                        بخش محصولات عددی / چانه‌گیری:
                      </td>
                      <td className="border border-black px-2 py-1.5" colSpan={3}>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[8.8px]">
                          <div>وزن هر چانه خام: <strong>........... گرم</strong></div>
                          <div>تعداد خام ورودی فر: <strong>........ عدد</strong></div>
                          <div>تعداد ضایعات پخت: <strong>........ عدد</strong></div>
                          <div>تعداد سالم خروجی: <strong>........ عدد</strong></div>
                        </div>
                      </td>
                    </tr>
                  )}

                  <tr>
                    <td className="border border-black bg-slate-100 font-black px-2 py-1.5">
                      افت وزن پخت / تبخیر رطوبت (E = C − D):
                    </td>
                    <td className="border border-black px-2 py-1.5 font-bold">
                      ................ گرم &nbsp;|&nbsp; درصد افت پخت: ......... ٪
                    </td>
                    <td className="border border-black bg-slate-100 font-black px-2 py-1.5">
                      بازده خالص کل بچ (Yield = D ÷ A × ۱۰۰):
                    </td>
                    <td className="border border-black px-2 py-1.5 font-bold">
                      افت کل (A − D): ............ گرم &nbsp;|&nbsp; بازده: ......... ٪
                    </td>
                  </tr>

                  <tr>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">
                      {productMode === 'weighted'
                        ? 'وزن خالص قابل فروش در یک بچ (مبنای قیمت هر کیلو):'
                        : 'وزن نهایی هر عدد پس از پخت (D ÷ تعداد سالم):'}
                    </td>
                    <td className="border border-black px-2 py-1.5">
                      {productMode === 'weighted'
                        ? '........................ کیلوگرم (D ÷ ۱۰۰۰)'
                        : '.................. گرم &nbsp;|&nbsp; (در کالای وزنی: ......... کیلوگرم)'}
                    </td>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">
                      مواد افزودنی پس از پخت (شربت/کرم/روکش اضافه):
                    </td>
                    <td className="border border-black px-2 py-1.5">
                      ☐ ندارد &nbsp; ☐ دارد — وزن افزوده: .............. گرم
                    </td>
                  </tr>

                  <tr>
                    <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">
                      پارامترهای فنی پخت (جهت یکسان‌سازی کیفیت):
                    </td>
                    <td className="border border-black px-2 py-1.5" colSpan={3}>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[8.8px]">
                        <span>دمای فر: ........ °C</span>
                        <span>مدت پخت: ........ دقیقه</span>
                        <span>تخمیر/استراحت: ........ دقیقه</span>
                        <span>بخار فر: ☐ دارد ☐ ندارد</span>
                        <span>نوع فر: ☐ طبقه‌ای ☐ گردان ☐ کانوکشن</span>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Compact Single-Page Mode renders condensed Sections 4, 5, Signatures right here */}
            {isCompact && (
              <>
                <div className="mb-2.5">
                  <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1 flex items-center justify-between">
                    <h2 className="text-[10px] font-black text-black">
                      ۴. بسته‌بندی (غیرمؤثر در وزن بچ) و زمان‌سنجی کارگاه
                    </h2>
                    <span className="text-[8px] font-bold text-slate-700">
                      مبنای اقلام صرفاً ریالی و تسهیم دستمزد
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <table className="w-full border-collapse border border-black text-[8.5px] tabular-nums">
                      <thead>
                        <tr className="bg-slate-100 font-black">
                          <th className="border border-black px-1 py-1 text-right">قلم بسته‌بندی (جعبه/سلفون/لیبل)</th>
                          <th className="border border-black px-1 py-1 w-[22%] text-center">مقدار</th>
                          <th className="border border-black px-1 py-1 w-[28%] text-center">مبنا (عدد/کیلو/بچ)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Array.from({ length: effectivePackagingRows }).map((_, idx) => (
                          <tr key={idx} className="h-[5.2mm]">
                            <td className="border border-black px-1.5"></td>
                            <td className="border border-black px-1"></td>
                            <td className="border border-black px-1"></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>

                    <table className="w-full border-collapse border border-black text-[8.5px] tabular-nums">
                      <tbody>
                        <tr>
                          <td className="border border-black bg-slate-50 font-bold px-2 py-1">تعداد نفرات درگیر در بچ:</td>
                          <td className="border border-black px-2 py-1">........... نفر</td>
                        </tr>
                        <tr>
                          <td className="border border-black bg-slate-50 font-bold px-2 py-1">مدت کل تولید بچ (دقیقه):</td>
                          <td className="border border-black px-2 py-1">........... دقیقه (نفر-دقیقه: ...........)</td>
                        </tr>
                        <tr>
                          <td className="border border-black bg-slate-50 font-bold px-2 py-1">ظرفیت سینی / هر بار فر:</td>
                          <td className="border border-black px-2 py-1">هر سینی: ...... | کل سینی بچ: ......</td>
                        </tr>
                        <tr>
                          <td className="border border-black bg-slate-50 font-bold px-2 py-1">نگهداری و ماندگاری:</td>
                          <td className="border border-black px-2 py-1">☐ محیط ☐ یخچال ☐ فریزر | ..... روز</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Compact Signatures */}
                <div className="grid grid-cols-3 border border-black text-[8.5px] mt-2">
                  <div className="p-2 border-l border-black min-h-[18mm] flex flex-col justify-between">
                    <div className="font-black">۱. تکمیل‌کننده / استادکار بخش:</div>
                    <div className="text-slate-600">نام و امضا: ............................ تاریخ: ...........</div>
                  </div>
                  <div className="p-2 border-l border-black min-h-[18mm] flex flex-col justify-between">
                    <div className="font-black">۲. تأیید فنی مدیر تولید:</div>
                    <div className="text-slate-600">نام و امضا: ............................ تاریخ: ...........</div>
                  </div>
                  <div className="p-2 min-h-[18mm] flex flex-col justify-between">
                    <div className="font-black">۳. ثبت در واحد بهای تمام‌شده (COGS):</div>
                    <div className="text-slate-600">نام و امضا: ............................ تاریخ: ...........</div>
                  </div>
                </div>
              </>
            )}

            {/* Page 1 Footer */}
            <footer className="mt-2.5 pt-1.5 border-t border-slate-300 flex items-center justify-between text-[8px] text-slate-600 tabular-nums">
              <span>فرمول یادآور: درصد افت پخت = (وزن قبل پخت − وزن بعد پخت) ÷ وزن قبل پخت × ۱۰۰</span>
              <span>تاریخ چاپ فرم: {todayJalali}</span>
            </footer>
          </section>

          {/* ================= PAGE 2 (Standard Two-Page Mode) ================= */}
          {!isCompact && (
            <section className="cogs-print-page cogs-print-page-break bg-white text-black border border-slate-300 shadow-xl print:shadow-none print:border-none rounded-sm p-[9mm] sm:p-[10mm] print:p-0">
              {/* Compact Continuation Header for Page 2 */}
              <header className="flex items-center justify-between border-2 border-black bg-slate-50 px-3 py-2 mb-3.5 text-[9.5px]">
                <div className="font-black text-black">
                  ادامه فرم گردآوری اطلاعات فرمولاسیون و بهای تمام‌شده محصول (نان و شیرینی)
                </div>
                <div className="flex items-center gap-4 tabular-nums">
                  <span>
                    نام محصول:{' '}
                    <strong>
                      {prefillSelectedProduct && selectedProduct
                        ? selectedProduct.name
                        : '..........................................'}
                    </strong>
                  </span>
                  <span className="font-black">صفحه ۲ از ۲</span>
                </div>
              </header>

              {/* Section 4: Packaging & Non-Weight Materials */}
              <div className="mb-4">
                <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1 flex items-center justify-between">
                  <h2 className="text-[10.5px] font-black text-black">
                    ۴. اقلام بسته‌بندی و ملزومات غیرمؤثر در وزن بچ (Packaging / Non-Weight BOM)
                  </h2>
                  <span className="text-[8.5px] font-bold text-slate-700">
                    در سیستم با گزینه «عدم تأثیر در وزن بچ (صرفاً ریالی)» ثبت می‌شود تا درصد افت پخت تغییر نکند
                  </span>
                </div>

                <table className="w-full border-collapse border border-black text-[9px] tabular-nums">
                  <thead>
                    <tr className="bg-slate-100 font-black">
                      <th className="border border-black px-1 py-1.5 w-[5%] text-center">ردیف</th>
                      <th className="border border-black px-2 py-1.5 w-[31%] text-right">
                        نام قلم بسته‌بندی (جعبه، سلفون، زیرکیکی، کاغذ روغنی، لیبل، روبان، ظرف)
                      </th>
                      <th className="border border-black px-1.5 py-1.5 w-[11%] text-center">کد کالا</th>
                      <th className="border border-black px-1.5 py-1.5 w-[9%] text-center">واحد</th>
                      <th className="border border-black px-1.5 py-1.5 w-[13%] text-center">مقدار مصرف</th>
                      <th className="border border-black px-1.5 py-1.5 w-[17%] text-center">مبنای مصرف</th>
                      <th className="border border-black px-1.5 py-1.5 w-[14%] text-right">توضیحات / سایز</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: effectivePackagingRows }).map((_, idx) => (
                      <tr key={idx} className="h-[6.8mm]">
                        <td className="border border-black text-center font-bold text-slate-700">
                          {toPersianDigits(idx + 1)}
                        </td>
                        <td className="border border-black px-1.5"></td>
                        <td className="border border-black px-1"></td>
                        <td className="border border-black px-1 text-center text-[8px] text-slate-500">
                          عدد / گرم / متر
                        </td>
                        <td className="border border-black px-1"></td>
                        <td className="border border-black px-1 text-center text-[8px]">
                          ☐ عدد ☐ کیلو ☐ بسته ☐ بچ
                        </td>
                        <td className="border border-black px-1"></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Section 5: Workshop Labor & Time Study (Matches Time-Based COGS Allocation) */}
              <div className="mb-4">
                <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1 flex items-center justify-between">
                  <h2 className="text-[10.5px] font-black text-black">
                    ۵. زمان‌سنجی مراحل تولید و نیروی انسانی (مبنای تسهیم دستمزد زمان‌محور)
                  </h2>
                  <span className="text-[8.5px] font-bold text-slate-700">
                    زمان واقعی کار پرسنل برای تولید یک بچ کامل (منطبق با بخش تولید زمان‌محور سیستم)
                  </span>
                </div>

                <table className="w-full border-collapse border border-black text-[9px] tabular-nums">
                  <thead>
                    <tr className="bg-slate-100 font-black">
                      <th className="border border-black px-1 py-1.5 w-[5%] text-center">ردیف</th>
                      <th className="border border-black px-2 py-1.5 w-[35%] text-right">مرحله کارگاهی</th>
                      <th className="border border-black px-1.5 py-1.5 w-[12%] text-center">تعداد نفرات</th>
                      <th className="border border-black px-1.5 py-1.5 w-[15%] text-center">مدت زمان (دقیقه)</th>
                      <th className="border border-black px-1.5 py-1.5 w-[15%] text-center">مجموع نفر-دقیقه</th>
                      <th className="border border-black px-1.5 py-1.5 w-[18%] text-right">تجهیزات / رده مهارت</th>
                    </tr>
                  </thead>
                  <tbody>
                    {LABOR_STAGES.map((stage, idx) => (
                      <tr key={stage.title} className="h-[7.2mm]">
                        <td className="border border-black text-center font-bold text-slate-700">
                          {toPersianDigits(idx + 1)}
                        </td>
                        <td className="border border-black px-2 py-1">
                          <div className="font-bold text-black">{stage.title}</div>
                          <div className="text-[7.8px] text-slate-600">{stage.hint}</div>
                        </td>
                        <td className="border border-black px-1"></td>
                        <td className="border border-black px-1"></td>
                        <td className="border border-black px-1"></td>
                        <td className="border border-black px-1"></td>
                      </tr>
                    ))}
                    <tr className="bg-slate-100 font-black">
                      <td className="border border-black px-2 py-1.5 text-right" colSpan={2}>
                        جمع کل زمان و نیروی انسانی یک بچ تولید:
                      </td>
                      <td className="border border-black px-1.5 py-1.5 text-center">....... نفر</td>
                      <td className="border border-black px-1.5 py-1.5 text-center">........... دقیقه</td>
                      <td className="border border-black px-1.5 py-1.5 text-center">........... نفر-دقیقه</td>
                      <td className="border border-black px-1.5 py-1.5 text-right text-[8.3px]">
                        زمان هر واحد/کیلو: ........ دقیقه
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Section 6: Capacity, Trays, Shelf-Life & Sales Waste */}
              <div className="mb-4">
                <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1 flex items-center justify-between">
                  <h2 className="text-[10.5px] font-black text-black">
                    ۶. ظرفیت سینی و فر، شرایط نگهداری، ماندگاری و ضایعات پیش‌بینی‌شده فروش
                  </h2>
                  <span className="text-[8.5px] font-bold text-slate-700">
                    جهت تنظیمات برنامه‌ریزی تولید و کنترل ضایعات روزانه
                  </span>
                </div>

                <table className="w-full border-collapse border border-black text-[9px] tabular-nums">
                  <tbody>
                    <tr>
                      <td className="border border-black bg-slate-50 font-bold px-2 py-1.5 w-[22%]">ظرفیت هر سینی:</td>
                      <td className="border border-black px-2 py-1.5 w-[28%]">........... عدد / ........... گرم</td>
                      <td className="border border-black bg-slate-50 font-bold px-2 py-1.5 w-[22%]">تعداد سینی در هر بچ:</td>
                      <td className="border border-black px-2 py-1.5 w-[28%]">........... سینی (هر بار فر: ....... سینی)</td>
                    </tr>
                    <tr>
                      <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">حداقل بچ اقتصادی:</td>
                      <td className="border border-black px-2 py-1.5">.................... کیلو / عدد</td>
                      <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">ظرفیت تولید در یک شیفت:</td>
                      <td className="border border-black px-2 py-1.5">.................... کیلو / عدد</td>
                    </tr>
                    <tr>
                      <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">شرایط نگهداری:</td>
                      <td className="border border-black px-2 py-1.5">
                        ☐ دمای محیط &nbsp; ☐ یخچال (۲ تا ۴°) &nbsp; ☐ فریزر (−۱۸°)
                      </td>
                      <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">ماندگاری و ضایعات فروش:</td>
                      <td className="border border-black px-2 py-1.5">
                        ماندگاری: ........ روز/ساعت &nbsp;|&nbsp; ضایعات مجاز: ...... ٪
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Section 7: Technical Notes & Substitutions */}
              <div className="mb-4">
                <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1">
                  <h2 className="text-[10.5px] font-black text-black">
                    ۷. ملاحظات فنی، مواد جایگزین مجاز و نکات کنترل کیفیت مدیر تولید
                  </h2>
                </div>
                <div className="border border-black px-3 py-2 space-y-4">
                  <div className="border-b border-dashed border-slate-400 h-4" />
                  <div className="border-b border-dashed border-slate-400 h-4" />
                  <div className="border-b border-dashed border-slate-400 h-4" />
                  <div className="border-b border-dashed border-slate-400 h-4" />
                </div>
              </div>

              {/* Section 8: Quick Calculation Reference & Approval Signatures */}
              <div className="border border-black bg-slate-50 px-3 py-1.5 mb-3 text-[8.5px] leading-relaxed">
                <strong className="text-black">راهنمای محاسبه سریع جهت ورود در بخش بهای تمام‌شده سامانه:</strong>{' '}
                ۱) درصد افت پخت = <code>(وزن خمیر آماده پخت C − وزن پخته‌شده سالم D) ÷ C × ۱۰۰</code> &nbsp;·&nbsp;
                ۲) در محصولات عددی، بهای مواد هر عدد = کل بهای مواد بچ ÷ تعداد سالم خروجی از فر &nbsp;·&nbsp;
                ۳) در محصولات وزنی، بهای مواد هر کیلوگرم = کل بهای مواد بچ ÷ (وزن سالم پس از پخت D به کیلوگرم).
              </div>

              <div className="grid grid-cols-3 border-2 border-black text-[9px]">
                <div className="p-2.5 border-l border-black min-h-[26mm] flex flex-col justify-between">
                  <div>
                    <div className="font-black text-black">۱. تکمیل‌کننده / استادکار بخش</div>
                    <div className="text-[8px] text-slate-600 mt-0.5">تأیید صحت توزین مواد، افت پخت و زمان تولید</div>
                  </div>
                  <div className="space-y-1 text-[8.5px] text-slate-800">
                    <div>نام و نام خانوادگی: ................................</div>
                    <div>تاریخ: ۱۴۰../..../.... &nbsp;&nbsp; امضا:</div>
                  </div>
                </div>

                <div className="p-2.5 border-l border-black min-h-[26mm] flex flex-col justify-between">
                  <div>
                    <div className="font-black text-black">۲. تأیید فنی مدیر تولید</div>
                    <div className="text-[8px] text-slate-600 mt-0.5">تأیید فرمول استاندارد، بازده و ظرفیت پخت</div>
                  </div>
                  <div className="space-y-1 text-[8.5px] text-slate-800">
                    <div>نام و نام خانوادگی: ................................</div>
                    <div>تاریخ: ۱۴۰../..../.... &nbsp;&nbsp; امضا:</div>
                  </div>
                </div>

                <div className="p-2.5 min-h-[26mm] flex flex-col justify-between">
                  <div>
                    <div className="font-black text-black">۳. کنترل و ثبت در واحد بهای تمام‌شده</div>
                    <div className="text-[8px] text-slate-600 mt-0.5">ثبت BOM، ضریب تبدیل و زمان‌سنجی در ERP</div>
                  </div>
                  <div className="space-y-1 text-[8.5px] text-slate-800">
                    <div>نام مسئول ثبت: ....................................</div>
                    <div>تاریخ ثبت: ۱۴۰../..../.... &nbsp;&nbsp; امضا:</div>
                  </div>
                </div>
              </div>

              <footer className="mt-2.5 pt-1.5 border-t border-slate-300 flex items-center justify-between text-[8px] text-slate-600 tabular-nums">
                <span>کد سند: FRM-COGS-01 — فرم رسمی گردآوری اطلاعات بهای تمام‌شده نان و شیرینی</span>
                <span>تاریخ چاپ فرم: {todayJalali}</span>
              </footer>
            </section>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};

export default CogsBlankFormulationPrintModal;
