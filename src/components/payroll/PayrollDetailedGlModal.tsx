/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Modal for Previewing, Posting, and Reversing the Detailed Double-Entry Payroll GL Voucher
 * directly from the «وضعیت حقوق ماه» toolbar inside PayrollManagement.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type { PayrollItem, PayrollPeriod, Personnel } from '../../types';
import { UnifiedModal, ErpButton } from '../ui/UnifiedErpUi';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { useErpFeedback } from '../ui/ToastContext';
import { formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import {
  postDetailedPayrollGlApi,
  previewDetailedPayrollGlApi,
  reverseDetailedPayrollGlApi,
} from '../../services/erpOperationsService';

interface PayrollDetailedGlModalProps {
  open: boolean;
  onClose: () => void;
  activePeriodId: string;
  payrollPeriod: PayrollPeriod | null;
  payrollItems: PayrollItem[];
  personnel: Personnel[];
  monthName: string;
  year: number;
}

export const PayrollDetailedGlModal: React.FC<PayrollDetailedGlModalProps> = ({
  open,
  onClose,
  activePeriodId,
  payrollPeriod,
  payrollItems,
  personnel,
  monthName,
  year,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [posting, setPosting] = useState(false);
  const [reversing, setReversing] = useState(false);
  const [preview, setPreview] = useState<any | null>(null);
  const [voucherDate, setVoucherDate] = useState('');
  const [reverseReason, setReverseReason] = useState('');
  const [showReverseBox, setShowReverseBox] = useState(false);

  const buildPayload = useCallback(() => {
    const employeeDirectory = (personnel || []).map((p) => ({
      id: p.id,
      code: p.employeeCode,
      fullName: p.fullName,
      name: p.fullName,
    }));
    return {
      payrollPeriod,
      payrollItems,
      employeeDirectory,
      voucherDate: voucherDate || undefined,
    };
  }, [payrollPeriod, payrollItems, personnel, voucherDate]);

  const loadPreview = useCallback(async () => {
    if (!open || !payrollPeriod) return;
    setLoading(true);
    try {
      const res = await previewDetailedPayrollGlApi(activePeriodId, buildPayload());
      setPreview(res.preview);
      if (!voucherDate && res.preview?.voucherDate) {
        setVoucherDate(res.preview.voucherDate);
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تهیه پیش‌نمایش سند حسابداری تفکیکی حقوق.');
    } finally {
      setLoading(false);
    }
  }, [open, payrollPeriod, activePeriodId, buildPayload, voucherDate, feedback]);

  useEffect(() => {
    if (open) {
      setShowReverseBox(false);
      setReverseReason('');
      void loadPreview();
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const handlePost = async () => {
    if (!payrollPeriod) return;
    setPosting(true);
    try {
      const res = await postDetailedPayrollGlApi(activePeriodId, buildPayload());
      feedback.success(
        `سند حسابداری تفکیکی حقوق شماره ${toPersianDigits(res.link.journalVoucherNo)} با موفقیت ثبت و قطعی شد.`
      );
      await loadPreview();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در صدور سند حسابداری تفکیکی حقوق.');
    } finally {
      setPosting(false);
    }
  };

  const handleReverse = async () => {
    const activeLink = preview?.alreadyPostedVoucher;
    if (!activeLink) return;
    if (!reverseReason.trim()) {
      feedback.warning('ذکر علت مستند برای صدور سند برگشتی الزامی است.');
      return;
    }
    setReversing(true);
    try {
      await reverseDetailedPayrollGlApi(activePeriodId, activeLink.id, {
        reason: reverseReason.trim(),
        reversalDate: voucherDate || undefined,
      });
      feedback.success('سند برگشتی معکوس با موفقیت صادر شد و امکان صدور مجدد فعال گردید.');
      setShowReverseBox(false);
      setReverseReason('');
      await loadPreview();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در برگشت سند حقوق.');
    } finally {
      setReversing(false);
    }
  };

  const activePosted = preview?.alreadyPostedVoucher || null;
  const lines: any[] = preview?.lines || [];
  const blockers: string[] = preview?.blockers || [];
  const summary = preview?.summary;

  return (
    <UnifiedModal
      open={open}
      onClose={onClose}
      title={`ثبت سند حسابداری تفکیکی حقوق — ${monthName} ${toPersianDigits(year)}`}
      subtitle="صدور سند متوازن دفترکل به تفکیک خالص حقوق هر پرسنل، بیمه سهم کارمند/کارفرما، مالیات و سایر کسورات"
      icon={<BookOpen className="w-5 h-5" />}
      maxWidthClass="max-w-5xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <ErpButton variant="secondary" size="sm" onClick={onClose}>
            بستن
          </ErpButton>
          <div className="flex items-center gap-2">
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onClick={() => void loadPreview()}
              disabled={loading}
            >
              بازبینی پیش‌نمایش
            </ErpButton>
            {!activePosted && (
              <ErpButton
                variant="primary"
                size="sm"
                icon={<CheckCircle2 className="w-4 h-4" />}
                onClick={() => void handlePost()}
                disabled={loading || posting || !preview?.canPost}
              >
                {posting ? 'در حال ثبت سند...' : 'تأیید و ثبت سند حسابداری تفکیکی'}
              </ErpButton>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-4 text-right text-xs" dir="rtl">
        {/* Date & Active Status */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end bg-slate-900/70 border border-slate-800 rounded-2xl p-3.5">
          <div>
            <label className="block text-[11px] font-bold text-slate-400 mb-1">تاریخ سند حسابداری</label>
            <ShamsiDatePicker value={voucherDate} onChange={setVoucherDate} />
          </div>
          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2">
            {activePosted ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-black">
                  <ShieldCheck className="w-4 h-4" />
                  سند فعال ثبت‌شده: شماره {toPersianDigits(activePosted.journalVoucherNo)} (تاریخ:{' '}
                  {toPersianDigits(activePosted.voucherDate)})
                </span>
                <ErpButton
                  variant="danger-subtle"
                  size="sm"
                  icon={<RotateCcw className="w-3.5 h-3.5" />}
                  onClick={() => setShowReverseBox((v) => !v)}
                >
                  صدور سند برگشتی (معکوس)
                </ErpButton>
              </div>
            ) : (
              <span className="text-[11px] text-slate-400">
                فقط یک سند فعال برای این ماه در دوره مالی مجاز است. تسویه‌های خزانه‌داری بعدی فقط بدهی‌ها را تسویه می‌کنند.
              </span>
            )}
          </div>
        </div>

        {/* Reversal Box */}
        {activePosted && showReverseBox && (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-950/30 p-3.5 space-y-2.5">
            <div className="font-black text-rose-300">برگشت مستند سند حقوق شماره {toPersianDigits(activePosted.journalVoucherNo)}</div>
            <input
              type="text"
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="علت صدور سند برگشتی را وارد کنید (الزامی)..."
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-rose-500/40 text-white text-xs"
            />
            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowReverseBox(false)}>
                انصراف
              </ErpButton>
              <ErpButton
                variant="danger"
                size="sm"
                onClick={() => void handleReverse()}
                disabled={reversing}
              >
                {reversing ? 'در حال ثبت سند معکوس...' : 'ثبت سند معکوس'}
              </ErpButton>
            </div>
          </div>
        )}

        {/* Blockers */}
        {blockers.length > 0 && !activePosted && (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-950/30 p-3.5 space-y-1.5">
            <div className="font-black text-rose-300 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              صدور سند تا رفع موارد زیر متوقف است:
            </div>
            <ul className="list-disc pr-5 space-y-1 text-rose-200 leading-5">
              {blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Summary Cards */}
        {summary && (
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 min-w-0">
              <div className="text-[10px] text-slate-400 truncate">حقوق ناخالص ({toPersianDigits(summary.employeeCount)} نفر)</div>
              <div dir="ltr" className="text-xs sm:text-sm font-black font-mono tabular-nums break-words text-white mt-1 text-right">{formatWithCommas(summary.grossTotal)}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 min-w-0">
              <div className="text-[10px] text-slate-400 truncate">بیمه ۲۳٪ کارفرما</div>
              <div dir="ltr" className="text-xs sm:text-sm font-black font-mono tabular-nums break-words text-sky-400 mt-1 text-right">{formatWithCommas(summary.employerInsurance23)}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 min-w-0">
              <div className="text-[10px] text-slate-400 truncate">خالص پرداختنی پرسنل</div>
              <div dir="ltr" className="text-xs sm:text-sm font-black font-mono tabular-nums break-words text-emerald-400 mt-1 text-right">{formatWithCommas(summary.netPayable)}</div>
            </div>
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 min-w-0">
              <div className="text-[10px] text-slate-400 truncate">بیمه ۷٪ + مالیات + سایر</div>
              <div dir="ltr" className="text-xs sm:text-sm font-black font-mono tabular-nums break-words text-amber-400 mt-1 text-right">
                {formatWithCommas(summary.workerInsurance7 + summary.payrollTax + summary.otherDeductions)}
              </div>
            </div>
            <div className="col-span-2 lg:col-span-1 p-3 rounded-xl bg-slate-900 border border-slate-800 min-w-0">
              <div className="text-[10px] text-slate-400 truncate">وضعیت تراز سند</div>
              <div className={`text-xs sm:text-sm font-black mt-1 break-words ${summary.isBalanced ? 'text-emerald-400' : 'text-rose-400'}`}>
                {summary.isBalanced ? (
                  'تراز کامل (ریال به ریال)'
                ) : (
                  <span>
                    اختلاف:{' '}
                    <span dir="ltr" className="font-mono tabular-nums inline-block">
                      {formatWithCommas(summary.balanceDiff)}
                    </span>
                  </span>
                )}
              </div>
            </div>
            {(summary.insuranceOnlyReceivableTotal || 0) > 0 && (
              <div className="col-span-2 lg:col-span-5 p-2.5 px-3.5 rounded-xl bg-cyan-950/35 border border-cyan-500/35 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-cyan-200">
                  جمع طلب بیمه ۳۰٪ بازیافتی از پرسنل «صرفاً بیمه» (بدون هزینه حقوق و بدون اثر روی COGS):
                </span>
                <span dir="ltr" className="text-xs sm:text-sm font-black font-mono tabular-nums text-cyan-300">
                  {formatWithCommas(summary.insuranceOnlyReceivableTotal)} ریال
                </span>
              </div>
            )}
          </div>
        )}

        {/* Preview Voucher Lines Table */}
        <div className="overflow-x-auto max-h-[360px] overflow-y-auto rounded-2xl border border-slate-800">
          <table className="w-full text-[11px] text-right border-collapse">
            <thead className="sticky top-0 bg-slate-950 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="p-2.5">#</th>
                <th className="p-2.5">حساب معین</th>
                <th className="p-2.5">تفصیلی</th>
                <th className="p-2.5">شرح ردیف سند</th>
                <th className="p-2.5 text-left">بدهکار (ریال)</th>
                <th className="p-2.5 text-left">بستانکار (ریال)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-slate-400">
                    در حال کنترل تراز پرسنلی و تهیه پیش‌نمایش سند...
                  </td>
                </tr>
              ) : lines.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-slate-500">
                    ردیف سندی برای نمایش وجود ندارد.
                  </td>
                </tr>
              ) : (
                lines.map((ln, idx) => (
                  <tr key={idx} className="hover:bg-slate-900/60">
                    <td className="p-2 font-mono text-slate-500">{toPersianDigits(idx + 1)}</td>
                    <td className="p-2 font-bold text-slate-200 whitespace-nowrap">
                      <span className="font-mono text-sky-400 ml-1">{toPersianDigits(ln.accountCode)}</span>
                      {ln.accountTitle}
                    </td>
                    <td className="p-2 text-slate-300 whitespace-nowrap">
                      {ln.subledgerTitle ? (
                        <span>
                          {ln.subledgerTitle}{' '}
                          <span className="font-mono text-[10px] text-slate-500">({ln.subledgerCode})</span>
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="p-2 text-slate-300">{ln.description}</td>
                    <td className="p-2 text-left font-mono font-bold text-emerald-400 tabular-nums">
                      {ln.side === 'debit' ? formatWithCommas(ln.amountRial) : '۰'}
                    </td>
                    <td className="p-2 text-left font-mono font-bold text-rose-400 tabular-nums">
                      {ln.side === 'credit' ? formatWithCommas(ln.amountRial) : '۰'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {preview && lines.length > 0 && (
              <tfoot className="bg-slate-950 border-t-2 border-slate-700 font-black">
                <tr>
                  <td colSpan={4} className="p-2.5 text-slate-200">
                    جمع کل سند تفکیکی حقوق (ریال)
                  </td>
                  <td className="p-2.5 text-left font-mono text-emerald-400 tabular-nums">
                    {formatWithCommas(preview.totalDebit || 0)}
                  </td>
                  <td className="p-2.5 text-left font-mono text-rose-400 tabular-nums">
                    {formatWithCommas(preview.totalCredit || 0)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </UnifiedModal>
  );
};
