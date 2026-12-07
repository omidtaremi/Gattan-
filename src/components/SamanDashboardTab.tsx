/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Analytical Dashboard Tab for Saman Accounting (.sda) Module.
 * Brings Sepidar POS dashboard-level analytical clarity to Saman purchases (112/114),
 * isolated expenses (Group 12), and counterpart groups (6 Suppliers, 0 Cash/Bank, 13 Receivables).
 */

import React, { useMemo } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Building2,
  Calendar,
  CheckCircle2,
  Landmark,
  Package,
  Receipt,
  RefreshCw,
  ShoppingCart,
  TrendingUp,
  Users,
} from 'lucide-react';
import { ErpButton } from './ui/UnifiedErpUi';
import { toPersianDigits } from '../utils/persianUtils';
import type { SamanDashboardSummary } from '../shared/samanAccounting';

const JALALI_MONTH_NAMES = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];

function formatRial(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  return `${sign}${toPersianDigits(Math.round(Math.abs(value)).toLocaleString('en-US'))} ریال`;
}

function formatCompactRial(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000_000) {
    return `${sign}${toPersianDigits((abs / 1_000_000_000).toFixed(1))} میلیارد`;
  }
  if (abs >= 1_000_000) {
    return `${sign}${toPersianDigits((abs / 1_000_000).toFixed(1))} میلیون`;
  }
  return `${sign}${toPersianDigits(Math.round(abs).toLocaleString('en-US'))}`;
}

interface SamanDashboardTabProps {
  dashboard: SamanDashboardSummary | null;
  loading: boolean;
  monthFilter: number;
  dateFrom: string;
  dateTo: string;
  onChangeMonth: (month: number) => void;
  onChangeDateFrom: (val: string) => void;
  onChangeDateTo: (val: string) => void;
  onApplyFilter: () => void;
  onResetFilter: () => void;
  onNavigateTab: (tab: 'matching' | 'purchases' | 'price_approval' | 'expenses' | 'price_history') => void;
}

export const SamanDashboardTab: React.FC<SamanDashboardTabProps> = ({
  dashboard,
  loading,
  monthFilter,
  dateFrom,
  dateTo,
  onChangeMonth,
  onChangeDateFrom,
  onChangeDateTo,
  onApplyFilter,
  onResetFilter,
  onNavigateTab,
}) => {
  const totals = dashboard?.totals;

  const matchRate = useMemo(() => {
    if (!totals || totals.totalPurchasesCount === 0) return 0;
    return Math.round((totals.matchedPurchaseCount / totals.totalPurchasesCount) * 100);
  }, [totals]);

  const approvalRate = useMemo(() => {
    if (!totals || totals.totalPurchasesCount === 0) return 0;
    return Math.round((totals.approvedPurchaseCount / totals.totalPurchasesCount) * 100);
  }, [totals]);

  const maxMonthlyVal = useMemo(() => {
    if (!dashboard?.monthlySeries) return 1;
    let m = 1;
    for (const pt of dashboard.monthlySeries) {
      const pTotal = Math.abs(pt.rawAmountRial) + Math.abs(pt.finishedAmountRial);
      const eTotal = Math.abs(pt.expenseAmountRial);
      if (pTotal > m) m = pTotal;
      if (eTotal > m) m = eTotal;
    }
    return m;
  }, [dashboard?.monthlySeries]);

  return (
    <div className="space-y-5">
      {/* Filter Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2.5">
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">ماه شمسی</label>
            <select
              value={monthFilter}
              onChange={(e) => onChangeMonth(Number(e.target.value))}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs min-w-[160px]"
            >
              <option value={0}>کل دوره فعال (۱۲ ماه)</option>
              {JALALI_MONTH_NAMES.map((m, idx) => (
                <option key={idx + 1} value={idx + 1}>
                  ماه {m}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">از تاریخ</label>
            <input
              type="text"
              value={dateFrom}
              onChange={(e) => onChangeDateFrom(e.target.value)}
              placeholder="1404/01/01"
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono w-[130px]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">تا تاریخ</label>
            <input
              type="text"
              value={dateTo}
              onChange={(e) => onChangeDateTo(e.target.value)}
              placeholder="1404/12/29"
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono w-[130px]"
            />
          </div>
          <ErpButton
            variant="primary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={onApplyFilter}
            disabled={loading}
          >
            اعمال فیلتر
          </ErpButton>
          {(monthFilter > 0 || dateFrom || dateTo) && (
            <ErpButton variant="secondary" size="sm" onClick={onResetFilter}>
              حذف فیلترها
            </ErpButton>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <ErpButton variant="secondary" size="sm" onClick={() => onNavigateTab('purchases')}>
            گزارش خریدها
          </ErpButton>
          <ErpButton variant="secondary" size="sm" onClick={() => onNavigateTab('price_approval')}>
            تأیید قیمت‌ها
          </ErpButton>
          <ErpButton variant="secondary" size="sm" onClick={() => onNavigateTab('price_history')}>
            تاریخچه قیمت‌ها
          </ErpButton>
        </div>
      </div>

      {/* Primary Financial KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-bold">خرید مواد اولیه (کل ۱۱۲)</span>
            <ShoppingCart className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-lg font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
            {formatRial(totals?.rawMaterialAmountRial || 0)}
          </div>
          <div className="text-[11px] text-slate-500">
            {toPersianDigits(String(totals?.rawMaterialCount || 0))} ردیف معتبر در بازه انتخابی
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-bold">خرید محصولات آماده (کل ۱۱۴)</span>
            <Package className="w-4 h-4 text-sky-500" />
          </div>
          <div className="text-lg font-black text-sky-700 dark:text-sky-400 tabular-nums">
            {formatRial(totals?.finishedProductAmountRial || 0)}
          </div>
          <div className="text-[11px] text-slate-500">
            {toPersianDigits(String(totals?.finishedProductCount || 0))} ردیف · جمع کل اسناد خرید:{' '}
            {toPersianDigits(String(totals?.distinctPurchaseSanads || 0))} سند
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-bold">هزینه‌های جداگانه (گروه ۱۲)</span>
            <Receipt className="w-4 h-4 text-rose-500" />
          </div>
          <div className="text-lg font-black text-rose-700 dark:text-rose-400 tabular-nums">
            {formatRial(totals?.expenseAmountRial || 0)}
          </div>
          <div className="text-[11px] text-slate-500">
            {toPersianDigits(String(totals?.expenseCount || 0))} ردیف در{' '}
            {toPersianDigits(String(totals?.distinctExpenseSanads || 0))} سند (مجزا از COGS)
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span className="font-bold">وضعیت تطبیق و تأیید</span>
            <CheckCircle2 className="w-4 h-4 text-indigo-500" />
          </div>
          <div className="flex items-baseline gap-3">
            <span className="text-lg font-black text-indigo-700 dark:text-indigo-400">
              {toPersianDigits(String(matchRate))}٪ تطبیق
            </span>
            <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
              {toPersianDigits(String(approvalRate))}٪ تأیید
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-indigo-500 transition-all"
              style={{ width: `${Math.min(100, Math.max(0, matchRate))}%` }}
            />
          </div>
          <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-1">
            <span>تطبیق‌نشده: {toPersianDigits(String(totals?.unmatchedPurchaseCount || 0))}</span>
            <span>تاریخچه قیمت: {toPersianDigits(String(totals?.priceHistoryCount || 0))}</span>
          </div>
        </div>
      </div>

      {/* Negative Total Amount Alert Banner (if any exist) */}
      {(totals?.negativePurchasesCount || 0) > 0 && (
        <div className="rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-amber-950 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              تعداد <strong>{toPersianDigits(String(totals?.negativePurchasesCount || 0))}</strong> ردیف خرید با{' '}
              <strong>مبلغ کل منفی</strong> ({formatRial(totals?.negativePurchasesAmountRial || 0)}) شناسایی شده است؛ این موارد بدون تأیید صریح دستی ثبت نمی‌شوند.
            </span>
          </div>
          <ErpButton variant="secondary" size="sm" onClick={() => onNavigateTab('purchases')}>
            بررسی در گزارش خرید
          </ErpButton>
        </div>
      )}

      {/* 12-Month Jalali Comparison Chart + Recent Daily Trend */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-indigo-500" />
              مقایسه ماهانه خرید مستقیم (۱۱۲ و ۱۱۴) در برابر هزینه‌ها (گروه ۱۲)
            </h3>
            <div className="flex items-center gap-3 text-[10px] font-bold">
              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" /> مواد اولیه (۱۱۲)
              </span>
              <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-400">
                <span className="w-2.5 h-2.5 rounded-sm bg-sky-500 inline-block" /> محصولات آماده (۱۱۴)
              </span>
              <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-400">
                <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" /> هزینه‌ها (۱۲)
              </span>
            </div>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-12 gap-2 items-end pt-2">
            {(dashboard?.monthlySeries || []).map((pt) => {
              const rawPct = Math.round((Math.abs(pt.rawAmountRial) / maxMonthlyVal) * 100);
              const finPct = Math.round((Math.abs(pt.finishedAmountRial) / maxMonthlyVal) * 100);
              const expPct = Math.round((Math.abs(pt.expenseAmountRial) / maxMonthlyVal) * 100);
              const isSelected = monthFilter === pt.month;
              const monthTotalPurchase = pt.rawAmountRial + pt.finishedAmountRial;
              return (
                <button
                  key={pt.month}
                  type="button"
                  onClick={() => onChangeMonth(isSelected ? 0 : pt.month)}
                  title={`${JALALI_MONTH_NAMES[pt.month - 1]} — خرید: ${formatRial(monthTotalPurchase)} | هزینه: ${formatRial(pt.expenseAmountRial)}`}
                  className={`flex flex-col items-center gap-1.5 p-1.5 rounded-xl border transition-all cursor-pointer ${
                    isSelected
                      ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                      : 'border-transparent hover:border-slate-200 dark:hover:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-950/40'
                  }`}
                >
                  <div className="w-full h-28 flex items-end justify-center gap-1">
                    <div className="w-2.5 h-full flex flex-col justify-end bg-slate-100 dark:bg-slate-800/70 rounded-t overflow-hidden">
                      {finPct > 0 && (
                        <div
                          className="w-full bg-sky-500 transition-all"
                          style={{ height: `${Math.max(4, Math.min(100, finPct))}%` }}
                        />
                      )}
                      {rawPct > 0 && (
                        <div
                          className="w-full bg-emerald-500 transition-all"
                          style={{ height: `${Math.max(4, Math.min(100, rawPct))}%` }}
                        />
                      )}
                    </div>
                    <div className="w-2.5 h-full flex flex-col justify-end bg-slate-100 dark:bg-slate-800/70 rounded-t overflow-hidden">
                      {expPct > 0 && (
                        <div
                          className="w-full bg-rose-500 transition-all"
                          style={{ height: `${Math.max(4, Math.min(100, expPct))}%` }}
                        />
                      )}
                    </div>
                  </div>
                  <div className="text-[10px] font-bold text-slate-700 dark:text-slate-300 truncate max-w-full">
                    {JALALI_MONTH_NAMES[pt.month - 1]}
                  </div>
                  <div className="text-[9px] text-slate-400 tabular-nums truncate max-w-full">
                    {monthTotalPurchase !== 0 ? formatCompactRial(monthTotalPurchase) : '—'}
                  </div>
                </button>
              );
            })}
          </div>
          <p className="text-[10px] text-slate-500">
            برای فیلتر کردن کل داشبورد بر اساس یک ماه مشخص، روی ستون آن ماه کلیک کنید (کلیک مجدد فیلتر را برمی‌دارد).
          </p>
        </div>

        {/* Recent Active Dates Trend */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Calendar className="w-4 h-4 text-emerald-500" />
            روند روزهای فعال اخیر
          </h3>
          {(!dashboard?.dailyTrend || dashboard.dailyTrend.length === 0) ? (
            <div className="text-xs text-slate-500 text-center py-8">داده‌ای برای بازه انتخاب‌شده موجود نیست.</div>
          ) : (
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80 text-[11px]">
              {[...dashboard.dailyTrend].reverse().map((d) => (
                <div key={d.jalaliDate} className="py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                      {toPersianDigits(d.jalaliDate)}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {toPersianDigits(String(d.purchaseCount))} خرید · {toPersianDigits(String(d.expenseCount))} هزینه
                    </div>
                  </div>
                  <div className="text-left tabular-nums">
                    <div className="font-bold text-emerald-700 dark:text-emerald-400">
                      {formatRial(d.purchasesAmountRial)}
                    </div>
                    {d.expenseAmountRial !== 0 && (
                      <div className="text-[10px] text-rose-600 dark:text-rose-400">
                        هزینه: {formatRial(d.expenseAmountRial)}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 3 Counterpart Breakdown Cards: Group 6 (Suppliers), Group 0 (Cash/Bank), Group 13 (Receivables) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Group 6: Suppliers */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Building2 className="w-4 h-4 text-amber-500" />
            برترین تأمین‌کنندگان (گروه ۶)
          </h3>
          {(!dashboard?.topSuppliers || dashboard.topSuppliers.length === 0) ? (
            <div className="text-xs text-slate-500 py-5 text-center">ردیف هم‌سند گروه ۶ یافت نشد.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-[11px] max-h-64 overflow-y-auto">
              {dashboard.topSuppliers.map((s, idx) => (
                <div key={`${s.code}-${idx}`} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 dark:text-slate-100 truncate">{s.name}</div>
                    <div className="text-[10px] text-slate-500 font-mono">
                      کد ۶: {toPersianDigits(s.code)} · {toPersianDigits(String(s.rowCount))} ردیف
                    </div>
                  </div>
                  <div className="font-black text-emerald-700 dark:text-emerald-400 whitespace-nowrap tabular-nums">
                    {formatRial(s.totalAmountRial)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Group 0: Cash & Bank */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Landmark className="w-4 h-4 text-sky-500" />
            نقد و بانک در خریدها (گروه ۰)
          </h3>
          {(!dashboard?.topCashBanks || dashboard.topCashBanks.length === 0) ? (
            <div className="text-xs text-slate-500 py-5 text-center">ردیف هم‌سند گروه ۰ یافت نشد.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-[11px] max-h-64 overflow-y-auto">
              {dashboard.topCashBanks.map((c, idx) => (
                <div key={`${c.code}-${idx}`} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 dark:text-slate-100 truncate">{c.name}</div>
                    <div className="text-[10px] text-sky-600 dark:text-sky-400 font-mono">
                      کد ۰: {toPersianDigits(c.code)} · {toPersianDigits(String(c.rowCount))} ردیف
                    </div>
                  </div>
                  <div className="font-black text-sky-700 dark:text-sky-400 whitespace-nowrap tabular-nums">
                    {formatRial(c.totalAmountRial)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Group 13: Receivables / Debtors */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <h3 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Users className="w-4 h-4 text-violet-500" />
            بدهکاران / دریافتنی در خریدها (گروه ۱۳)
          </h3>
          {(!dashboard?.topReceivables || dashboard.topReceivables.length === 0) ? (
            <div className="text-xs text-slate-500 py-5 text-center">ردیف هم‌سند گروه ۱۳ یافت نشد.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-[11px] max-h-64 overflow-y-auto">
              {dashboard.topReceivables.map((rc, idx) => (
                <div key={`${rc.code}-${idx}`} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 dark:text-slate-100 truncate">{rc.name}</div>
                    <div className="text-[10px] text-violet-600 dark:text-violet-400 font-mono">
                      کد ۱۳: {toPersianDigits(rc.code)} · {toPersianDigits(String(rc.rowCount))} ردیف
                    </div>
                  </div>
                  <div className="font-black text-violet-700 dark:text-violet-400 whitespace-nowrap tabular-nums">
                    {formatRial(rc.totalAmountRial)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Top Purchased Items (112/114) & Top Expense Accounts (12) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-emerald-500" />
            بیشترین اقلام خریداری‌شده (کل ۱۱۲ و ۱۱۴)
          </h3>
          {(!dashboard?.topPurchasedItems || dashboard.topPurchasedItems.length === 0) ? (
            <div className="text-xs text-slate-500 py-6 text-center">قلم خریداری‌شده‌ای در بازه انتخابی نیست.</div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-[11px] text-right border-collapse">
                <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
                  <tr>
                    <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">کالا / کد</th>
                    <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">مقدار کل</th>
                    <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">میانگین فی</th>
                    <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">جمع مبلغ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {dashboard.topPurchasedItems.map((it, idx) => (
                    <tr key={`${it.code}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-950/40">
                      <td className="px-2.5 py-2">
                        <div className="font-bold text-slate-900 dark:text-slate-100">{it.matchedErpName || it.name}</div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {it.entityType === 'purchase_raw_material' ? '۱۱۲' : '۱۱۴'} · {toPersianDigits(it.code)} ·{' '}
                          {toPersianDigits(String(it.rowCount))} ردیف
                        </div>
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        {toPersianDigits(String(it.totalQuantity))} {it.unitLabel ? `(${it.unitLabel})` : ''}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap tabular-nums text-slate-600 dark:text-slate-300">
                        {formatRial(it.avgUnitPriceRial)}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {formatRial(it.totalAmountRial)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Receipt className="w-4 h-4 text-rose-500" />
            بیشترین سرفصل‌های هزینه (گروه ۱۲)
          </h3>
          {(!dashboard?.topExpenseAccounts || dashboard.topExpenseAccounts.length === 0) ? (
            <div className="text-xs text-slate-500 py-6 text-center">هزینه‌ای در بازه انتخابی ثبت نشده است.</div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-[11px] text-right border-collapse">
                <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
                  <tr>
                    <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">سرفصل هزینه</th>
                    <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">حساب</th>
                    <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">تعداد</th>
                    <th className="px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">جمع مبلغ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {dashboard.topExpenseAccounts.map((ex, idx) => (
                    <tr key={`${ex.code}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-950/40">
                      <td className="px-2.5 py-2 font-bold text-slate-900 dark:text-slate-100">{ex.name}</td>
                      <td className="px-2.5 py-2 font-mono text-[10px] text-slate-500 whitespace-nowrap">
                        ۱۲/{toPersianDigits(String(ex.kol ?? '—'))}/{toPersianDigits(String(ex.moin ?? '—'))}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap">{toPersianDigits(String(ex.rowCount))}</td>
                      <td className="px-2.5 py-2 whitespace-nowrap font-black text-rose-700 dark:text-rose-400 tabular-nums">
                        {formatRial(ex.totalAmountRial)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default SamanDashboardTab;
