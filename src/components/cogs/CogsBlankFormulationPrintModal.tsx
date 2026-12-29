/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Simplified Workshop A4 Printable Blank Formulation Sheet
 * Zero manual percentage or yield math for bakery/pastry staff.
 * Supports 3 templates:
 * 1) تک‌مرحله‌ای وزنی
 * 2) تک‌مرحله‌ای عددی (مثل نان)
 * 3) چندمرحله‌ای (مثل شیرینی آلمانی: پخت پایه ← مربا/شکلات ← تزیین)
 */

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X, FileText } from 'lucide-react';
import type { Department, Product, ProductCategory, ProductionSection } from '../../types';
import { getTodayJalali, toPersianDigits } from '../../utils/persianUtils';

export type BlankFormTemplateMode = 'single_weighted' | 'single_unit' | 'multi_stage';

export interface CogsBlankFormulationPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  periodName?: string;
  branchName?: string;
  departments?: Department[];
  productionSections?: ProductionSection[];
  selectedProduct?: Product | null;
  selectedProductCategory?: ProductCategory | null;
}

interface PrintStageDef {
  title: string;
  subtitle: string;
  rowCount: number;
  showCount: boolean;
}

export const CogsBlankFormulationPrintModal: React.FC<CogsBlankFormulationPrintModalProps> = ({
  isOpen,
  onClose,
  periodName,
  branchName,
  departments = [],
  productionSections = [],
  selectedProduct,
  selectedProductCategory,
}) => {
  const [templateMode, setTemplateMode] = useState<BlankFormTemplateMode>('single_weighted');
  const [prefillSelectedProduct, setPrefillSelectedProduct] = useState<boolean>(false);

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

  const todayJalali = useMemo(() => toPersianDigits(getTodayJalali()), []);

  const prefilledDeptName = useMemo(() => {
    if (!prefillSelectedProduct || !selectedProductCategory?.departmentId) return '';
    return departments.find((d) => d.id === selectedProductCategory.departmentId)?.name || '';
  }, [prefillSelectedProduct, selectedProductCategory, departments]);

  const sectionHint = useMemo(() => {
    const names = productionSections
      .map((s) => String(s.name || '').trim())
      .filter(Boolean)
      .slice(0, 4);
    return names.length > 0 ? names.join(' / ') : 'مثلاً خشک‌کاری، ترکاری، نانوایی';
  }, [productionSections]);

  const stages: PrintStageDef[] = useMemo(() => {
    if (templateMode === 'multi_stage') {
      return [
        {
          title: 'مرحله ۱: پخت پایه (مثلاً بیسکویت یا خمیر)',
          subtitle: 'مواد مصرفی تا خروج از فر',
          rowCount: 6,
          showCount: false,
        },
        {
          title: 'مرحله ۲: فیلینگ / مربا / شکلات',
          subtitle: 'مواد اضافه‌شده پس از پخت پایه',
          rowCount: 4,
          showCount: false,
        },
        {
          title: 'مرحله ۳: تزیین و روکش نهایی',
          subtitle: 'پودر پسته، کنجد، گاناش یا شربت',
          rowCount: 4,
          showCount: false,
        },
      ];
    }
    if (templateMode === 'single_unit') {
      return [
        {
          title: 'مواد اولیه و خروجی یک بچ (محصول عددی مثل نان)',
          subtitle: 'تمامی مواد دقیقاً با ترازوی دیجیتال نوشته شود',
          rowCount: 10,
          showCount: true,
        },
      ];
    }
    return [
      {
        title: 'مواد اولیه و خروجی یک بچ (محصول وزنی)',
        subtitle: 'تمامی مواد دقیقاً با ترازوی دیجیتال نوشته شود',
        rowCount: 12,
        showCount: false,
      },
    ];
  }, [templateMode]);

  if (!isOpen) return null;

  const templateTitle =
    templateMode === 'multi_stage'
      ? 'چندمرحله‌ای (پخت پایه ← مربا/شکلات ← تزیین)'
      : templateMode === 'single_unit'
        ? 'تک‌مرحله‌ای عددی (مثل نان)'
        : 'تک‌مرحله‌ای وزنی';

  const modalContent = (
    <div
      id="cogs-blank-form-print-portal"
      className="fixed inset-0 z-[120] bg-slate-950/85 backdrop-blur-sm flex flex-col overflow-hidden"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-label="چاپ فرم ساده کارگاهی فرمولاسیون"
    >
      {/* Top Bar (hidden on print) */}
      <div className="print:hidden shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
            <FileText className="w-4.5 h-4.5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-black text-slate-900 dark:text-slate-100 truncate">
              فرم ساده کارگاهی فرمولاسیون (قطع A4 — بدون نیاز به محاسبه دستی)
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              پرسنل فقط اعداد واقعی ترازو را یادداشت می‌کنند؛ محاسبه افت پخت و قیمت تمام‌شده در سیستم انجام می‌شود.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-4 h-4" />
            <span>چاپ فرم (A4)</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
            <span>بستن</span>
          </button>
        </div>
      </div>

      {/* Template Selector Bar (hidden on print) */}
      <div className="print:hidden shrink-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-2.5 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-slate-600 dark:text-slate-400 whitespace-nowrap">قالب برگه کارگاهی:</span>
          <div className="inline-flex flex-wrap items-center p-0.5 rounded-lg bg-slate-200/80 dark:bg-slate-900 border border-slate-300/70 dark:border-slate-800">
            {(
              [
                { id: 'single_weighted', label: 'تک‌مرحله‌ای وزنی' },
                { id: 'single_unit', label: 'تک‌مرحله‌ای عددی (مثل نان)' },
                { id: 'multi_stage', label: 'چندمرحله‌ای (شیرینی آلمانی)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTemplateMode(opt.id)}
                className={`px-3 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                  templateMode === opt.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {selectedProduct && (
          <label className="inline-flex items-center gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={prefillSelectedProduct}
              onChange={(e) => setPrefillSelectedProduct(e.target.checked)}
              className="rounded border-slate-400 text-rose-600 focus:ring-rose-500"
            />
            <span>درج نام محصول فعلی در سربرگ ({selectedProduct.name})</span>
          </label>
        )}
      </div>

      {/* Printable A4 Sheet */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-200/90 dark:bg-slate-950/90">
        <div id="cogs-blank-form-document" className="mx-auto w-full max-w-[210mm]">
          <section className="cogs-print-page bg-white text-black border border-slate-300 shadow-xl print:shadow-none print:border-none rounded-sm p-[9mm] sm:p-[10mm] print:p-0 space-y-3">
            {/* Simple Header */}
            <header className="grid grid-cols-[1fr_1.7fr_0.9fr] items-stretch border-2 border-black">
              <div className="p-2 border-l border-black flex flex-col justify-center">
                <div className="text-[11px] font-black text-black">برگه ثبت فرمول کارگاهی</div>
                <div className="text-[9px] font-bold text-slate-700 mt-0.5">
                  {branchName ? `شعبه: ${branchName}` : 'کارگاه تولید'}
                </div>
                {periodName && <div className="text-[8.5px] text-slate-600">دوره: {periodName}</div>}
              </div>

              <div className="p-2 border-l border-black flex flex-col items-center justify-center text-center bg-slate-50">
                <h1 className="text-[13px] font-black text-black">{templateTitle}</h1>
                <div className="text-[9px] text-slate-700 mt-0.5">
                  فقط مقدار مواد و وزن واقعی سالم پس از فر را بنویسید (نیازی به محاسبه درصد نیست)
                </div>
              </div>

              <div className="p-2 text-[9px] flex flex-col justify-center space-y-1 tabular-nums">
                <div className="flex justify-between">
                  <span className="font-bold">تاریخ:</span>
                  <span>۱۴۰.. / .. / ..</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-bold">شیفت:</span>
                  <span>☐ صبح ☐ عصر</span>
                </div>
              </div>
            </header>

            {/* Product & Team Info */}
            <table className="w-full border-collapse border border-black text-[9.5px]">
              <tbody>
                <tr>
                  <td className="border border-black bg-slate-50 font-bold px-2 py-1.5 w-[16%]">نام محصول:</td>
                  <td className="border border-black px-2 py-1.5 w-[34%] font-bold">
                    {prefillSelectedProduct && selectedProduct ? selectedProduct.name : ''}
                  </td>
                  <td className="border border-black bg-slate-50 font-bold px-2 py-1.5 w-[16%]">دپارتمان:</td>
                  <td className="border border-black px-2 py-1.5 w-[34%]">{prefilledDeptName}</td>
                </tr>
                <tr>
                  <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">زیربخش تولید:</td>
                  <td className="border border-black px-2 py-1.5 text-[8.5px] text-slate-500">
                    ({sectionHint})
                  </td>
                  <td className="border border-black bg-slate-50 font-bold px-2 py-1.5">زمان و نفرات:</td>
                  <td className="border border-black px-2 py-1.5 tabular-nums">
                    تعداد نفرات: ........ نفر &nbsp;|&nbsp; مدت زمان: ........ دقیقه
                  </td>
                </tr>
              </tbody>
            </table>

            {/* Stages Tables */}
            {stages.map((st, sIdx) => (
              <div key={sIdx} className="space-y-0">
                <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1 flex items-center justify-between">
                  <h2 className="text-[10.5px] font-black text-black">{st.title}</h2>
                  <span className="text-[8.5px] text-slate-700 font-bold">{st.subtitle}</span>
                </div>

                <table className="w-full border-collapse border border-black text-[9px] tabular-nums">
                  <thead>
                    <tr className="bg-slate-50 font-black">
                      <th className="border border-black px-1 py-1 w-[6%] text-center">ردیف</th>
                      <th className="border border-black px-2 py-1 w-[50%] text-right">
                        نام ماده اولیه یا پایه مشترک (نیمه‌ساخته)
                      </th>
                      <th className="border border-black px-2 py-1 w-[24%] text-center">مقدار (گرم / عدد)</th>
                      <th className="border border-black px-2 py-1 w-[20%] text-right">توضیحات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Array.from({ length: st.rowCount }).map((_, rIdx) => (
                      <tr key={rIdx} className={templateMode === 'multi_stage' ? 'h-[6.2mm]' : 'h-[7.2mm]'}>
                        <td className="border border-black text-center font-bold text-slate-600">
                          {toPersianDigits(rIdx + 1)}
                        </td>
                        <td className="border border-black px-2"></td>
                        <td className="border border-black px-2"></td>
                        <td className="border border-black px-2"></td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {/* Simple output & optional scrap box (NO math!) */}
                <table className="w-full border-collapse border border-black border-t-0 text-[9.5px] tabular-nums bg-slate-50/70">
                  <tbody>
                    <tr>
                      <td className="border border-black border-t-0 px-2 py-1.5 font-black w-[55%]">
                        {st.showCount
                          ? 'تعداد سالم خروجی از فر: ................. عدد  |  وزن کل سالم (اختیاری): ................. گرم'
                          : 'وزن واقعی سالم پس از فر / این مرحله: ............................ گرم'}
                      </td>
                      <td className="border border-black border-t-0 px-2 py-1.5 font-bold text-slate-700 w-[45%]">
                        خراب‌شده / شکسته (اختیاری):{' '}
                        {st.showCount ? '........... عدد / ........... گرم' : '................. گرم'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ))}

            {/* Small Packaging Box */}
            <div>
              <div className="bg-slate-100 border border-black border-b-0 px-2.5 py-1 flex items-center justify-between">
                <h2 className="text-[10px] font-black text-black">
                  بسته‌بندی مصرف‌شده در همین بچ (جعبه، سلفون، لیبل، زیرکیکی)
                </h2>
                <span className="text-[8.5px] text-slate-600 font-bold">فقط جهت هزینه بسته‌بندی</span>
              </div>
              <table className="w-full border-collapse border border-black text-[9px] tabular-nums">
                <thead>
                  <tr className="bg-slate-50 font-black">
                    <th className="border border-black px-2 py-1 w-[56%] text-right">نام قلم بسته‌بندی</th>
                    <th className="border border-black px-2 py-1 w-[24%] text-center">مقدار / تعداد</th>
                    <th className="border border-black px-2 py-1 w-[20%] text-right">توضیحات</th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: 4 }).map((_, idx) => (
                    <tr key={idx} className="h-[6mm]">
                      <td className="border border-black px-2"></td>
                      <td className="border border-black px-2"></td>
                      <td className="border border-black px-2"></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Footer & Signatures */}
            <div className="grid grid-cols-2 border-2 border-black text-[9px]">
              <div className="p-2 border-l border-black min-h-[16mm] flex flex-col justify-between">
                <div className="font-black">نام و امضای استادکار / تکمیل‌کننده:</div>
                <div className="text-slate-600">نام: .................................... &nbsp; امضا:</div>
              </div>
              <div className="p-2 min-h-[16mm] flex flex-col justify-between">
                <div className="font-black">تأیید سرپرست / مدیر تولید:</div>
                <div className="text-slate-600">نام: .................................... &nbsp; امضا:</div>
              </div>
            </div>

            <footer className="pt-1 border-t border-slate-300 flex items-center justify-between text-[8px] text-slate-600 tabular-nums">
              <span>فرم ساده ثبت کارگاهی — محاسبه افت پخت، ضایعات و بهای تمام‌شده به‌صورت خودکار در سیستم انجام می‌شود.</span>
              <span>تاریخ چاپ: {todayJalali}</span>
            </footer>
          </section>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};

export default CogsBlankFormulationPrintModal;
