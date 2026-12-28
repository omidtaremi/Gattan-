/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo } from 'react';
import { Download, Printer } from 'lucide-react';
import type { AppDatabase } from '../../types';
import { computeMaintenanceKpis } from '../../utils/maintenanceEngine';
import { downloadCSV, formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import type { MaintenancePrintJob } from './MaintenancePrintViews';

interface MaintenanceDashboardProps {
  db: AppDatabase;
  periodId: string;
  periodName: string;
  onPrint: (job: MaintenancePrintJob) => void;
}

export const MaintenanceDashboard: React.FC<MaintenanceDashboardProps> = ({
  db,
  periodId,
  periodName,
  onPrint,
}) => {
  const kpi = useMemo(() => computeMaintenanceKpis(db, periodId), [db, periodId]);

  const handleExportCsv = () => {
    downloadCSV(
      `Gatan_CMMS_KPI_${periodId}`,
      ['بخش', 'تعداد دستور کار', 'زمان توقف (ساعت)', 'هزینه قطعات (ریال)', 'دستمزد داخلی (ریال)', 'هزینه پیمانکار (ریال)', 'جمع کل (ریال)'],
      kpi.byDepartment.map((d) => [
        d.departmentName,
        d.workOrderCount,
        d.downtimeHours,
        d.partsCost,
        d.laborCost,
        d.vendorCost,
        d.totalCost,
      ])
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-slate-600 dark:text-zinc-400">
          خلاصه شاخص‌های کلیدی تعمیرات و نگهداری (نت) — دوره «{periodName}»
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>خروجی اکسل (CSV)</span>
          </button>
          <button
            type="button"
            onClick={() => onPrint({ type: 'management_kpi_report' })}
            className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5" />
            <span>گزارش مدیریتی چاپی</span>
          </button>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] font-bold text-slate-500">درخواست / کار باز</div>
          <div className="text-2xl font-black text-slate-900 dark:text-zinc-100 mt-1">
            {toPersianDigits(kpi.openWorkOrdersCount)}
          </div>
          <div className="text-[11px] text-rose-600 dark:text-rose-400 mt-1">
            {toPersianDigits(kpi.criticalOpenRequestsCount)} خرابی بحرانی · {toPersianDigits(kpi.waitingPartsCount)} منتظر قطعه
          </div>
        </div>

        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] font-bold text-slate-500">انطباق نگهداری پیشگیرانه (PM)</div>
          <div className="text-2xl font-black text-emerald-700 dark:text-emerald-400 mt-1">
            {toPersianDigits(kpi.pmCompliancePercent)}٪
          </div>
          <div className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
            {toPersianDigits(kpi.overduePmCount)} عقب‌افتاده · {toPersianDigits(kpi.dueSoonPmCount)} سررسید نزدیک
          </div>
        </div>

        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] font-bold text-slate-500">مجموع زمان توقف دوره</div>
          <div className="text-2xl font-black text-slate-900 dark:text-zinc-100 mt-1">
            {toPersianDigits(kpi.totalDowntimeHours)} <span className="text-xs font-bold text-slate-500">ساعت</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            {toPersianDigits(kpi.outOfServiceAssets)} تجهیز از کار افتاده · {toPersianDigits(kpi.lowStockPartsCount)} قطعه کمبود
          </div>
        </div>

        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] font-bold text-slate-500">هزینه کل تعمیرات دوره</div>
          <div className="text-xl font-black text-slate-900 dark:text-zinc-100 mt-1">
            {formatWithCommas(kpi.totalCost)} <span className="text-[11px] font-bold text-slate-500">ریال</span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            قطعه: {formatWithCommas(kpi.totalPartsCost)} · پیمانکار: {formatWithCommas(kpi.totalVendorCost)}
          </div>
        </div>
      </div>

      {/* Cost & Downtime by Department */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-zinc-800 text-xs font-black">
          هزینه و توقف به تفکیک بخش (دپارتمان)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right tabular-nums">
            <thead>
              <tr className="bg-slate-50/70 dark:bg-zinc-950/50 border-b border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400">
                <th className="py-2.5 px-3 font-bold">بخش</th>
                <th className="py-2.5 px-3 font-bold">دستورات کار</th>
                <th className="py-2.5 px-3 font-bold">توقف (ساعت)</th>
                <th className="py-2.5 px-3 font-bold">قطعات</th>
                <th className="py-2.5 px-3 font-bold">پیمانکار</th>
                <th className="py-2.5 px-3 font-bold">جمع کل (ریال)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {kpi.byDepartment.length === 0 ? (
                <tr><td colSpan={6} className="py-8 text-center text-slate-500">داده‌ای در این دوره ثبت نشده است.</td></tr>
              ) : kpi.byDepartment.map((d) => (
                <tr key={d.departmentId}>
                  <td className="py-2.5 px-3 font-bold">{d.departmentName}</td>
                  <td className="py-2.5 px-3">{toPersianDigits(d.workOrderCount)}</td>
                  <td className="py-2.5 px-3">{toPersianDigits(d.downtimeHours)}</td>
                  <td className="py-2.5 px-3">{formatWithCommas(d.partsCost)}</td>
                  <td className="py-2.5 px-3">{formatWithCommas(d.vendorCost)}</td>
                  <td className="py-2.5 px-3 font-black">{formatWithCommas(d.totalCost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Top Expensive & Failure-Prone Assets */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-2.5">
          <div className="text-xs font-black">پرهزینه‌ترین تجهیزات دوره</div>
          {kpi.topAssetsByCost.length === 0 ? (
            <div className="text-xs text-slate-500 py-4 text-center">موردی ثبت نشده است.</div>
          ) : kpi.topAssetsByCost.map((a) => (
            <div key={a.assetId} className="flex items-center justify-between text-xs border-b border-slate-100 dark:border-zinc-800 pb-2 last:border-b-0 tabular-nums">
              <div>
                <div className="font-bold">{a.assetName}</div>
                <div className="text-[11px] text-slate-500">{toPersianDigits(a.assetCode)} · {a.departmentName}</div>
              </div>
              <div className="text-left font-black text-emerald-700 dark:text-emerald-400">
                {formatWithCommas(a.totalCost)} ریال
              </div>
            </div>
          ))}
        </div>

        <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-2.5">
          <div className="text-xs font-black">پرتکرارترین تجهیزات خراب‌شده</div>
          {kpi.topAssetsByFailures.length === 0 ? (
            <div className="text-xs text-slate-500 py-4 text-center">خرابی ثبت نشده است.</div>
          ) : kpi.topAssetsByFailures.map((a) => (
            <div key={a.assetId} className="flex items-center justify-between text-xs border-b border-slate-100 dark:border-zinc-800 pb-2 last:border-b-0 tabular-nums">
              <div>
                <div className="font-bold">{a.assetName}</div>
                <div className="text-[11px] text-slate-500">{toPersianDigits(a.assetCode)} · {a.departmentName}</div>
              </div>
              <div className="text-left">
                <div className="font-black text-rose-600 dark:text-rose-400">{toPersianDigits(a.failureCount)} بار خرابی</div>
                <div className="text-[11px] text-slate-500">{toPersianDigits(a.downtimeHours)} ساعت توقف</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
