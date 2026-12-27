/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Monthly Depreciation Calculation/Posting, Run History with Reversal Modal,
 * and 12-Month Annual Depreciation Schedule Matrix.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  CalendarRange,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react';
import type { AccAssetCostScope, AccDepreciationRun } from '../../../shared/accounting';
import type { Department } from '../../../types';
import {
  fetchAnnualDepreciationSchedule,
  fetchDepreciationData,
  postMonthlyDepreciationApi,
  reverseDepreciationVoucherApi,
} from '../../../services/accountingService';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../../utils/persianUtils';
import ShamsiDatePicker from '../../ShamsiDatePicker';
import { ErpButton, UnifiedModal } from '../../ui/UnifiedErpUi';
import { useErpFeedback } from '../../ui/ToastContext';
import {
  buildJalaliDateForYearMonth,
  formatCostCenterKeyLabel,
  getMethodLabel,
  inferCurrentJalaliMonth,
  inferCurrentJalaliYear,
  PERSIAN_MONTHS,
} from './fixedAssetUiUtils';

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  departments: Department[];
  canApprove: boolean;
  onChanged: () => Promise<void>;
}

export const FixedAssetDepreciationTab: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  departments,
  canApprove,
  onChanged,
}) => {
  const feedback = useErpFeedback();
  const [jalaliYear, setJalaliYear] = useState<number>(() => inferCurrentJalaliYear(activePeriodId));
  const [jalaliMonth, setJalaliMonth] = useState<number>(() => inferCurrentJalaliMonth());
  const [voucherDate, setVoucherDate] = useState<string>(() =>
    buildJalaliDateForYearMonth(inferCurrentJalaliYear(activePeriodId), inferCurrentJalaliMonth(), 29)
  );
  const [loading, setLoading] = useState(false);
  const [posting, setPosting] = useState(false);

  const [preview, setPreview] = useState<any[]>([]);
  const [runs, setRuns] = useState<AccDepreciationRun[]>([]);
  const [schedule, setSchedule] = useState<{
    year: number;
    rows: Array<{
      assetId: string;
      assetTag: string;
      title: string;
      category: string;
      depreciationMethod: string;
      acquisitionDate: string;
      costScope: AccAssetCostScope;
      departmentId: string | null;
      acquisitionCost: number;
      accumulatedDepreciation: number;
      netBookValue: number;
      months: Array<{ month: number; amount: number; isActual: boolean; voucherNo?: string | null }>;
      annualTotal: number;
    }>;
    monthlyTotals: number[];
    grandTotal: number;
  } | null>(null);

  // Reversal modal (replaces window.confirm/prompt)
  const [reverseTarget, setReverseTarget] = useState<{
    voucherId: string;
    voucherNo: string;
    month: number;
  } | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [depRes, schRes] = await Promise.all([
        fetchDepreciationData(activePeriodId, jalaliMonth, activeBranchId, jalaliYear),
        fetchAnnualDepreciationSchedule(activePeriodId, activeBranchId, jalaliYear),
      ]);
      setPreview(depRes.preview || []);
      setRuns(depRes.runs || []);
      setSchedule(schRes);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در محاسبه استهلاک');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, jalaliMonth, jalaliYear, feedback]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleMonthChange = (m: number) => {
    setJalaliMonth(m);
    setVoucherDate(buildJalaliDateForYearMonth(jalaliYear, m, 29));
  };

  const handleYearChange = (y: number) => {
    setJalaliYear(y);
    if (y >= 1390 && y <= 1450) {
      setVoucherDate(buildJalaliDateForYearMonth(y, jalaliMonth, 29));
    }
  };

  const voucherDateMonthMatch = useMemo(() => {
    const m = String(voucherDate || '').match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
    if (!m) return false;
    return Number(m[2]) === jalaliMonth;
  }, [voucherDate, jalaliMonth]);

  const eligibleItems = useMemo(
    () => preview.filter((p) => p.eligible && !p.alreadyPosted && p.monthlyAmount > 0),
    [preview]
  );

  const eligibleTotal = useMemo(
    () => eligibleItems.reduce((s, p) => s + Number(p.monthlyAmount || 0), 0),
    [eligibleItems]
  );

  const handlePost = async () => {
    if (!voucherDateMonthMatch) {
      feedback.warning(`ماه تاریخ سند باید با ماه انتخابی (${PERSIAN_MONTHS[jalaliMonth - 1]}) مطابقت داشته باشد.`);
      return;
    }
    if (eligibleItems.length === 0) {
      feedback.warning('دارایی واجد شرایط و ثبت‌نشده‌ای برای این ماه وجود ندارد.');
      return;
    }
    setPosting(true);
    try {
      const res = await postMonthlyDepreciationApi(
        activePeriodId,
        jalaliMonth,
        voucherDate,
        activeBranchId,
        jalaliYear
      );
      feedback.success(
        `سند استهلاک شماره ${toPersianDigits(res.journalVoucherNo)} برای ${toPersianDigits(res.postedAssets)} قلم دارایی به مبلغ ${formatWithCommas(res.totalAmount)} ریال صادر شد.`
      );
      await loadData();
      await onChanged();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت سند استهلاک');
    } finally {
      setPosting(false);
    }
  };

  // Unique posted vouchers for reversal controls
  const groupedRuns = useMemo(() => {
    const map = new Map<
      string,
      {
        voucherId: string;
        voucherNo: string;
        jalaliYear: number;
        jalaliMonth: number;
        totalAmount: number;
        assetCount: number;
        postedBy: string;
        postedAt: string;
      }
    >();
    for (const r of runs) {
      const key = r.journalVoucherId || r.id;
      const prev = map.get(key);
      if (prev) {
        prev.totalAmount += r.depreciationAmount;
        prev.assetCount += 1;
      } else {
        map.set(key, {
          voucherId: r.journalVoucherId || '',
          voucherNo: r.journalVoucherNo || '—',
          jalaliYear: r.jalaliYear || jalaliYear,
          jalaliMonth: r.jalaliMonth,
          totalAmount: r.depreciationAmount,
          assetCount: 1,
          postedBy: r.postedBy,
          postedAt: r.postedAt,
        });
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => b.jalaliYear - a.jalaliYear || b.jalaliMonth - a.jalaliMonth
    );
  }, [runs, jalaliYear]);

  const handleConfirmReverse = async () => {
    if (!reverseTarget) return;
    if (reverseReason.trim().length < 5) {
      feedback.warning('لطفاً علت برگشت سند استهلاک را حداقل در ۵ کاراکتر وارد کنید.');
      return;
    }
    setReversing(true);
    try {
      await reverseDepreciationVoucherApi(
        activePeriodId,
        reverseTarget.voucherId,
        reverseReason.trim(),
        getTodayJalali(),
        activeBranchId
      );
      feedback.success(
        `سند استهلاک شماره ${toPersianDigits(reverseTarget.voucherNo)} برگشت خورد و استهلاک انباشته اصلاح شد.`
      );
      setReverseTarget(null);
      setReverseReason('');
      await loadData();
      await onChanged();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در برگشت سند استهلاک');
    } finally {
      setReversing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Monthly Calculation & Posting Box */}
      <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 flex-1">
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">سال شمسی</label>
              <input
                type="number"
                dir="ltr"
                value={jalaliYear}
                onChange={(e) => handleYearChange(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">ماه استهلاک</label>
              <select
                value={jalaliMonth}
                onChange={(e) => handleMonthChange(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white text-xs"
              >
                {PERSIAN_MONTHS.map((m, idx) => (
                  <option key={m} value={idx + 1}>
                    {toPersianDigits(idx + 1)} — {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">تاریخ سند استهلاک</label>
              <ShamsiDatePicker value={voucherDate} onChange={setVoucherDate} />
            </div>
          </div>

          {canApprove && (
            <ErpButton
              variant="primary"
              size="sm"
              icon={<Calculator className="w-4 h-4" />}
              onClick={handlePost}
              disabled={posting || loading || eligibleItems.length === 0 || !voucherDateMonthMatch}
            >
              {posting
                ? 'در حال صدور سند...'
                : `صدور سند استهلاک (${toPersianDigits(eligibleItems.length)} قلم | ${formatWithCommas(eligibleTotal)})`}
            </ErpButton>
          )}
        </div>

        {!voucherDateMonthMatch && (
          <div className="flex items-center gap-2 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              ماه تاریخ سند انتخاب‌شده ({voucherDate}) با ماه استهلاک ({PERSIAN_MONTHS[jalaliMonth - 1]}) مطابقت ندارد.
            </span>
          </div>
        )}

        {/* Preview Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right border-collapse">
            <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="p-2.5">کد پلاک</th>
                <th className="p-2.5">عنوان دارایی</th>
                <th className="p-2.5">روش</th>
                <th className="p-2.5">تاریخ خرید</th>
                <th className="p-2.5">تسهیم هزینه (ریال)</th>
                <th className="p-2.5">مانده استهلاک‌پذیر</th>
                <th className="p-2.5">استهلاک این ماه</th>
                <th className="p-2.5">وضعیت</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {preview.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-6 text-center text-slate-500">
                    {loading ? 'در حال محاسبه...' : 'دارایی فعالی برای محاسبه استهلاک وجود ندارد.'}
                  </td>
                </tr>
              ) : (
                preview.map((p) => (
                  <tr key={p.assetId} className="hover:bg-slate-900/50">
                    <td className="p-2.5 font-mono font-bold text-sky-300 whitespace-nowrap" dir="ltr">
                      {p.assetTag || p.assetCode}
                    </td>
                    <td className="p-2.5 font-bold text-slate-100">{p.assetTitle}</td>
                    <td className="p-2.5 text-slate-400 whitespace-nowrap">
                      {getMethodLabel(p.depreciationMethod)}
                    </td>
                    <td className="p-2.5 font-mono text-slate-300 whitespace-nowrap" dir="ltr">
                      {toPersianDigits(p.acquisitionDate)}
                    </td>
                    <td className="p-2.5 text-slate-300 text-[11px]">
                      {(p.allocations || []).map((al: any, i: number) => (
                        <div key={i}>
                          {formatCostCenterKeyLabel(al.costCenter, al.scope, al.departmentId, departments)}:{' '}
                          <span className="font-mono text-sky-300" dir="ltr">
                            {formatWithCommas(al.amountRial)}
                          </span>
                        </div>
                      ))}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-slate-300 whitespace-nowrap" dir="ltr">
                      {formatWithCommas(p.remainingDepreciable)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-emerald-300 font-bold whitespace-nowrap" dir="ltr">
                      {formatWithCommas(p.monthlyAmount)}
                    </td>
                    <td className="p-2.5 whitespace-nowrap">
                      {p.alreadyPosted ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[11px] font-bold">
                          <CheckCircle2 className="w-3 h-3" />
                          ثبت‌شده
                        </span>
                      ) : p.eligible ? (
                        <span className="px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold">
                          آماده ثبت
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-lg bg-slate-700/40 text-slate-400 border border-slate-600/40 text-[11px]">
                          {p.skipReason || 'غیرمشمول'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Posted Runs History & Safe Reversal */}
      <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
        <h3 className="text-sm font-black text-white">
          سوابق اسناد استهلاک صادرشده در دوره ({toPersianDigits(groupedRuns.length)} سند)
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right border-collapse">
            <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="p-2.5">سال / ماه</th>
                <th className="p-2.5">شماره سند</th>
                <th className="p-2.5 text-center">تعداد دارایی</th>
                <th className="p-2.5">جمع مبلغ (ریال)</th>
                <th className="p-2.5">صادرکننده</th>
                {canApprove && <th className="p-2.5 text-center">برگشت سند</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {groupedRuns.length === 0 ? (
                <tr>
                  <td colSpan={canApprove ? 6 : 5} className="p-5 text-center text-slate-500">
                    هنوز سند استهلاکی در این دوره صادر نشده است.
                  </td>
                </tr>
              ) : (
                groupedRuns.map((g) => (
                  <tr key={g.voucherId || `${g.jalaliYear}-${g.jalaliMonth}`}>
                    <td className="p-2.5 font-bold text-slate-200">
                      {PERSIAN_MONTHS[g.jalaliMonth - 1]} {toPersianDigits(g.jalaliYear)}
                    </td>
                    <td className="p-2.5 font-mono font-bold text-sky-300" dir="ltr">
                      {toPersianDigits(g.voucherNo)}
                    </td>
                    <td className="p-2.5 text-center tabular-nums text-slate-300">
                      {toPersianDigits(g.assetCount)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-amber-300 font-bold" dir="ltr">
                      {formatWithCommas(g.totalAmount)}
                    </td>
                    <td className="p-2.5 text-slate-400">{g.postedBy}</td>
                    {canApprove && (
                      <td className="p-2.5 text-center">
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          icon={<RotateCcw className="w-3.5 h-3.5" />}
                          disabled={!g.voucherId}
                          onClick={() => {
                            setReverseTarget({
                              voucherId: g.voucherId,
                              voucherNo: g.voucherNo,
                              month: g.jalaliMonth,
                            });
                            setReverseReason('');
                          }}
                        >
                          برگشت
                        </ErpButton>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 12-Month Annual Schedule Matrix */}
      <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <CalendarRange className="w-4 h-4 text-sky-400" />
            جدول یکپارچه استهلاک ۱۲ ماهه سال {toPersianDigits(schedule?.year || jalaliYear)}
          </h3>
          <div className="flex items-center gap-3 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded bg-emerald-500/40 border border-emerald-400" />
              قطعی / ثبت‌شده
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded bg-slate-800 border border-slate-600" />
              پیش‌بینی
            </span>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] text-right border-collapse">
            <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="p-2 sticky right-0 bg-slate-900 z-10 min-w-[160px]">دارایی</th>
                {PERSIAN_MONTHS.map((m) => (
                  <th key={m} className="p-2 text-center whitespace-nowrap">
                    {m}
                  </th>
                ))}
                <th className="p-2 text-center whitespace-nowrap text-emerald-300">جمع سال</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {!schedule || schedule.rows.length === 0 ? (
                <tr>
                  <td colSpan={14} className="p-6 text-center text-slate-500">
                    دارایی فعالی برای نمایش جدول سالانه وجود ندارد.
                  </td>
                </tr>
              ) : (
                schedule.rows.map((row) => (
                  <tr key={row.assetId} className="hover:bg-slate-900/50">
                    <td className="p-2 sticky right-0 bg-slate-950/95 border-l border-slate-800 min-w-[160px]">
                      <div className="font-mono text-[10px] text-sky-300" dir="ltr">
                        {row.assetTag}
                      </div>
                      <div className="font-bold text-slate-200 truncate max-w-[160px]">
                        {row.title}
                      </div>
                    </td>
                    {row.months.map((cell) => (
                      <td
                        key={cell.month}
                        className={`p-2 font-mono tabular-nums text-center whitespace-nowrap ${
                          cell.isActual
                            ? 'bg-emerald-500/10 text-emerald-300 font-bold'
                            : cell.amount > 0
                              ? 'text-slate-300'
                              : 'text-slate-600'
                        }`}
                        dir="ltr"
                        title={cell.isActual ? `سند ${cell.voucherNo}` : 'پیش‌بینی'}
                      >
                        {cell.amount > 0 ? formatWithCommas(cell.amount) : '—'}
                      </td>
                    ))}
                    <td
                      className="p-2 font-mono tabular-nums font-black text-emerald-300 text-center whitespace-nowrap bg-slate-900/50"
                      dir="ltr"
                    >
                      {formatWithCommas(row.annualTotal)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {schedule && schedule.rows.length > 0 && (
              <tfoot className="bg-slate-900 border-t border-slate-700 font-black">
                <tr>
                  <td className="p-2 sticky right-0 bg-slate-900 text-slate-200">جمع کل ماهانه</td>
                  {schedule.monthlyTotals.map((t, idx) => (
                    <td key={idx} className="p-2 font-mono tabular-nums text-center text-white" dir="ltr">
                      {t > 0 ? formatWithCommas(t) : '—'}
                    </td>
                  ))}
                  <td className="p-2 font-mono tabular-nums text-center text-emerald-300" dir="ltr">
                    {formatWithCommas(schedule.grandTotal)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* Safe Reversal Modal */}
      <UnifiedModal
        open={Boolean(reverseTarget)}
        onClose={() => setReverseTarget(null)}
        title="برگشت سند استهلاک ماهانه"
        subtitle={
          reverseTarget
            ? `سند شماره ${toPersianDigits(reverseTarget.voucherNo)} — ${PERSIAN_MONTHS[reverseTarget.month - 1]}`
            : ''
        }
        icon={<RotateCcw className="w-5 h-5" />}
        maxWidth="md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setReverseTarget(null)}>
              انصراف
            </ErpButton>
            <ErpButton
              variant="danger"
              size="sm"
              onClick={handleConfirmReverse}
              disabled={reversing}
            >
              {reversing ? 'در حال برگشت...' : 'تایید و صدور سند برگشتی'}
            </ErpButton>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-slate-300 leading-relaxed">
            با برگشت این سند، یک سند معکوس قطعی در دفترکل صادر شده، سوابق اجرای استهلاک این ماه حذف و استهلاک انباشته دارایی‌ها به صورت خودکار اصلاح و در تاریخچه رویدادها ثبت می‌شود.
          </p>
          <div>
            <label className="block font-bold text-slate-300 mb-1">علت برگشت سند (حداقل ۵ کاراکتر) *</label>
            <textarea
              rows={2}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="مثال: اصلاح تاریخ خرید یا نرخ استهلاک دارایی..."
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-white resize-none focus:border-rose-500 focus:outline-none"
            />
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};
