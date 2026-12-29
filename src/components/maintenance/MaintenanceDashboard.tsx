/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo } from 'react';
import type { AppDatabase } from '../../types';
import { computeMaintenanceKpis } from '../../utils/maintenanceEngine';
import { downloadCSV, formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import { KpiStrip, UnifiedToolbar } from '../ui/UnifiedErpUi';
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
      <UnifiedToolbar
        onExportExcel={handleExportCsv}
        onPrint={() => onPrint({ type: 'management_kpi_report' })}
      />

      <KpiStrip
        items={[
          {
            label: 'درخواست / کار باز',
            value: toPersianDigits(kpi.openWorkOrdersCount),
            sublabel: `${toPersianDigits(kpi.criticalOpenRequestsCount)} بحرانی · ${toPersianDigits(kpi.waitingPartsCount)} منتظر قطعه`,
            tone: kpi.criticalOpenRequestsCount > 0 ? 'danger' : 'default',
          },
          {
            label: 'انطباق نگهداری پیشگیرانه (PM)',
            value: `${toPersianDigits(kpi.pmCompliancePercent)}٪`,
            sublabel: `${toPersianDigits(kpi.overduePmCount)} عقب‌افتاده · ${toPersianDigits(kpi.dueSoonPmCount)} نزدیک`,
            tone: kpi.overduePmCount > 0 ? 'warning' : 'success',
          },
          {
            label: 'مجموع زمان توقف دوره',
            value: `${toPersianDigits(kpi.totalDowntimeHours)} ساعت`,
            sublabel: `${toPersianDigits(kpi.outOfServiceAssets)} از کار افتاده · ${toPersianDigits(kpi.lowStockPartsCount)} قطعه کمبود`,
            tone: kpi.outOfServiceAssets > 0 ? 'danger' : 'info',
          },
          {
            label: 'هزینه کل تعمیرات دوره',
            value: `${formatWithCommas(kpi.totalCost)} ریال`,
            sublabel: `قطعه: ${formatWithCommas(kpi.totalPartsCost)} · پیمانکار: ${formatWithCommas(kpi.totalVendorCost)}`,
            tone: 'default',
            isAmount: true,
          },
        ]}
      />

      {/* Cost & Downtime by Department */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-black text-slate-800 dark:text-slate-100">
          هزینه و توقف به تفکیک بخش (دپارتمان)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right tabular-nums">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
                <th className="py-2.5 px-3 font-bold">بخش</th>
                <th className="py-2.5 px-3 font-bold">دستورات کار</th>
                <th className="py-2.5 px-3 font-bold">توقف (ساعت)</th>
                <th className="py-2.5 px-3 font-bold">قطعات</th>
                <th className="py-2.5 px-3 font-bold">پیمانکار</th>
                <th className="py-2.5 px-3 font-bold">جمع کل (ریال)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {kpi.byDepartment.length === 0 ? (
                <tr><td colSpan={6} className="py-8 text-center text-slate-500">داده‌ای در این دوره ثبت نشده است.</td></tr>
              ) : kpi.byDepartment.map((d) => (
                <tr key={d.departmentId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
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
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 shadow-xs">
          <div className="text-xs font-black text-slate-800 dark:text-slate-100">پرهزینه‌ترین تجهیزات دوره</div>
          {kpi.topAssetsByCost.length === 0 ? (
            <div className="text-xs text-slate-500 py-4 text-center">موردی ثبت نشده است.</div>
          ) : kpi.topAssetsByCost.map((a) => (
            <div key={a.assetId} className="flex items-center justify-between text-xs border-b border-slate-100 dark:border-slate-800 pb-2 last:border-b-0 tabular-nums">
              <div>
                <div className="font-bold">{a.assetName}</div>
                <div className="text-[11px] text-slate-500">{toPersianDigits(a.assetCode)} · {a.departmentName}</div>
              </div>
              <div className="text-left font-black text-rose-600 dark:text-rose-400">
                {formatWithCommas(a.totalCost)} ریال
              </div>
            </div>
          ))}
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 shadow-xs">
          <div className="text-xs font-black text-slate-800 dark:text-slate-100">پرتکرارترین تجهیزات خراب‌شده</div>
          {kpi.topAssetsByFailures.length === 0 ? (
            <div className="text-xs text-slate-500 py-4 text-center">خرابی ثبت نشده است.</div>
          ) : kpi.topAssetsByFailures.map((a) => (
            <div key={a.assetId} className="flex items-center justify-between text-xs border-b border-slate-100 dark:border-slate-800 pb-2 last:border-b-0 tabular-nums">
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
