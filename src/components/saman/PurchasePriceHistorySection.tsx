/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable Purchase Price History Panel (Source: Saman Accounting `.sda`).
 * Embedded inside ERP Item (Raw Material) & Product (Purchased Finished Product) profiles.
 * Displays immutable approved purchase history strictly in Rials without altering ERP workflows.
 */

import React, { useEffect, useState } from 'react';
import { History, RefreshCw, AlertCircle, CheckCircle2, FileText } from 'lucide-react';
import { fetchSamanPriceHistory } from '../../services/samanService';
import type { SamanPriceHistoryRecord } from '../../shared/samanAccounting';
import { toPersianDigits } from '../../utils/persianUtils';

interface PurchasePriceHistorySectionProps {
  targetType: 'item' | 'product';
  targetId: string;
  targetName?: string;
  accountId?: string;
  linkedItemId?: string;
  periodId?: string;
  branchId?: string;
  compact?: boolean;
}

export const PurchasePriceHistorySection: React.FC<PurchasePriceHistorySectionProps> = ({
  targetType,
  targetId,
  targetName,
  accountId,
  linkedItemId,
  periodId,
  branchId,
  compact = false,
}) => {
  const [records, setRecords] = useState<SamanPriceHistoryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAllPeriods, setShowAllPeriods] = useState(true);

  const loadHistory = async () => {
    if (!targetId) return;
    setLoading(true);
    setError(null);
    try {
      const list = await fetchSamanPriceHistory(
        {
          erpTargetType: targetType,
          erpTargetId: targetId,
          erpAccountId: accountId || undefined,
          linkedItemId: linkedItemId || undefined,
          periodId: showAllPeriods ? undefined : periodId,
          limit: 200,
        },
        branchId
      );
      setRecords(list);
    } catch (err: any) {
      setError(err?.message || 'خطا در دریافت تاریخچه قیمت خرید Saman.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadHistory();
  }, [targetType, targetId, accountId, linkedItemId, periodId, branchId, showAllPeriods]);

  const formatRial = (val: number) => `${toPersianDigits(Math.round(val).toLocaleString('en-US'))} ریال`;

  return (
    <div
      className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/70 ${
        compact ? 'p-3' : 'p-4'
      } space-y-3 text-right`}
      dir="rtl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
            <History className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-black text-slate-800 dark:text-slate-100">
              تاریخچه قیمت خرید تأییدشده (حسابداری Saman)
            </h4>
            <p className="text-[10px] text-slate-500 dark:text-slate-400">
              {targetName ? `سوابق خرید مستقیم برای «${targetName}»` : 'سوابق خرید مستقیم تأییدشده'} · مبالغ به ریال
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {periodId && (
            <button
              type="button"
              onClick={() => setShowAllPeriods((prev) => !prev)}
              className="px-2.5 py-1 rounded-lg text-[10px] font-bold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {showAllPeriods ? 'نمایش: همه دوره‌ها' : 'نمایش: دوره فعال'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadHistory()}
            disabled={loading}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            بروزرسانی
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 text-xs text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-3 py-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!error && loading && records.length === 0 && (
        <div className="text-center py-6 text-xs text-slate-500 dark:text-slate-400">
          در حال بارگذاری تاریخچه قیمت خرید Saman...
        </div>
      )}

      {!error && !loading && records.length === 0 && (
        <div className="text-center py-5 text-xs text-slate-500 dark:text-slate-400 bg-white/60 dark:bg-slate-900/40 rounded-xl border border-dashed border-slate-300 dark:border-slate-800">
          هنوز سابقه قیمت خرید تأییدشده‌ای از حسابداری Saman برای این {targetType === 'item' ? 'کالا' : 'محصول'} ثبت نشده است.
        </div>
      )}

      {records.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-[11px] text-right border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300 font-bold">
              <tr>
                <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">تاریخ خرید</th>
                <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">قیمت واحد (ریال)</th>
                <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">مقدار / جمع مبلغ</th>
                <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">سند و فاکتور Saman</th>
                <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">تأمین‌کننده</th>
                <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">دوره / نوع</th>
                <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">وضعیت و تأییدکننده</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-950/60">
              {records.map((rec) => (
                <tr key={rec.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/50">
                  <td className="px-2.5 py-2 font-mono font-bold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                    {rec.purchaseDateJalali ? toPersianDigits(rec.purchaseDateJalali) : 'نامشخص'}
                  </td>
                  <td className="px-2.5 py-2 font-black text-emerald-700 dark:text-emerald-400 whitespace-nowrap tabular-nums">
                    {formatRial(rec.unitPriceRial)}
                  </td>
                  <td className="px-2.5 py-2 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    <div>
                      مقدار: <strong>{toPersianDigits(String(rec.quantity))}</strong>{' '}
                      {rec.unitLabel && <span className="text-[10px] text-slate-500">({rec.unitLabel})</span>}
                    </div>
                    <div className="text-[10px] text-slate-500 tabular-nums">جمع: {formatRial(rec.amountRial)}</div>
                  </td>
                  <td className="px-2.5 py-2 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    <div className="flex items-center gap-1 font-bold">
                      <FileText className="w-3 h-3 text-slate-400" />
                      <span>{rec.sanadRef || rec.purchaseNumber || '-'}</span>
                    </div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      سند {toPersianDigits(rec.sanadCode)} / ردیف {toPersianDigits(rec.radifSerial)}
                    </div>
                  </td>
                  <td className="px-2.5 py-2 text-slate-700 dark:text-slate-300">
                    <div className="font-bold">{rec.supplierName || 'ثبت نشده'}</div>
                    {rec.supplierCode && (
                      <div className="text-[10px] text-slate-500 font-mono">کد: {toPersianDigits(rec.supplierCode)}</div>
                    )}
                  </td>
                  <td className="px-2.5 py-2 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    <div className="text-[10px] font-bold">{rec.periodId}</div>
                    <div className="text-[10px]">
                      {rec.itemKind === 'raw_material' ? 'ماده اولیه (۱۱۲)' : 'محصول خریداری (۱۱۴)'}
                    </div>
                  </td>
                  <td className="px-2.5 py-2 whitespace-nowrap">
                    <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                      <CheckCircle2 className="w-3 h-3" />
                      {rec.appliedToCurrentPrice ? 'تأیید و اعمال در قیمت جاری' : 'ثبت در تاریخچه'}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      {rec.approvedBy} · {new Date(rec.approvedAt).toLocaleDateString('fa-IR')}
                    </div>
                    {rec.notes && <div className="text-[10px] text-amber-600 dark:text-amber-400 mt-0.5">{rec.notes}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
