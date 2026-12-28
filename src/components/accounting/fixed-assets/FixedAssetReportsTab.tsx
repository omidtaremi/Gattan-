/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Fixed Assets Register Report (دفتر دارایی‌های ثابت) & Cost Allocation Summary with RTL Excel Export.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { FileSpreadsheet, Printer, RefreshCw } from 'lucide-react';
import type { AccAssetCostScope, AccFixedAsset } from '../../../shared/accounting';
import type { Department } from '../../../types';
import { fetchFixedAssetsRegisterReport } from '../../../services/accountingService';
import { formatWithCommas, toPersianDigits } from '../../../utils/persianUtils';
import { exportRowsToExcel } from '../../../utils/tableIoUtils';
import { ErpButton } from '../../ui/UnifiedErpUi';
import { useErpFeedback } from '../../ui/ToastContext';
import {
  formatAllocationsSummary,
  formatCostCenterKeyLabel,
  getMethodLabel,
  getStatusBadgeClass,
  getStatusLabel,
  inferCurrentJalaliYear,
} from './fixedAssetUiUtils';

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  departments: Department[];
  refreshKey?: number;
}

export const FixedAssetReportsTab: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  departments,
  refreshKey,
}) => {
  const feedback = useErpFeedback();
  const [year, setYear] = useState<number>(() => inferCurrentJalaliYear(activePeriodId));
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<{
    year: number;
    kpis: {
      totalAssets: number;
      activeAssets: number;
      totalAcquisitionCost: number;
      totalAccumulatedDepreciation: number;
      totalNetBookValue: number;
      periodPostedDepreciation: number;
    };
    assets: Array<
      AccFixedAsset & {
        depreciableBase: number;
        netBookValue: number;
        remainingDepreciable: number;
      }
    >;
    costAllocationSummary: Array<{
      costCenter: string;
      scope: AccAssetCostScope;
      departmentId: string | null;
      assetCount: number;
      acquisitionCost: number;
      accumulatedDepreciation: number;
      netBookValue: number;
      postedPeriodDepreciation: number;
      projectedMonthlyDepreciation: number;
    }>;
  } | null>(null);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchFixedAssetsRegisterReport(activePeriodId, activeBranchId, year);
      setReport(res);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تهیه دفتر دارایی‌های ثابت');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, year, feedback]);

  useEffect(() => {
    void loadReport();
  }, [loadReport, refreshKey]);

  const handleExportRegisterExcel = async () => {
    if (!report || report.assets.length === 0) {
      feedback.warning('داده‌ای برای خروجی اکسل وجود ندارد.');
      return;
    }
    try {
      const rows = report.assets.map((a) => ({
        'کد پلاک': a.assetTag || a.assetCode,
        'عنوان دارایی': a.title,
        'طبقه': a.category,
        'تاریخ خرید': a.acquisitionDate,
        'روش استهلاک': getMethodLabel(a.depreciationMethod),
        'عمر مفید (ماه)': a.usefulLifeMonths || 0,
        'تخصیص هزینه': formatAllocationsSummary(a, departments),
        'بهای تمام‌شده (ریال)': a.acquisitionCost,
        'ارزش اسقاط (ریال)': a.salvageValue,
        'مبنای استهلاک‌پذیر (ریال)': a.depreciableBase,
        'استهلاک انباشته (ریال)': a.accumulatedDepreciation,
        'ارزش دفتری خالص NBV (ریال)': a.netBookValue,
        'مانده استهلاک‌پذیر (ریال)': a.remainingDepreciable,
        'وضعیت': getStatusLabel(a.status),
        'سریال': a.serialNumber || '',
        'برند/مدل': a.brandModel || '',
        'محل استقرار': a.locationText || a.location || '',
      }));
      await exportRowsToExcel(
        rows,
        'دفتر دارایی‌های ثابت',
        `fixed_assets_register_${activeBranchId}_${report.year}.xlsx`
      );
      feedback.success('خروجی اکسل راست‌به‌چپ دفتر دارایی‌های ثابت آماده شد.');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تولید فایل اکسل');
    }
  };

  const handleExportCostCenterExcel = async () => {
    if (!report || report.costAllocationSummary.length === 0) {
      feedback.warning('داده‌ای برای خروجی مراکز هزینه وجود ندارد.');
      return;
    }
    try {
      const rows = report.costAllocationSummary.map((s) => ({
        'مرکز هزینه': formatCostCenterKeyLabel(s.costCenter, s.scope, s.departmentId, departments),
        'کد فنی مرکز': s.costCenter,
        'تعداد سهم دارایی': s.assetCount,
        'سهم بهای تمام‌شده (ریال)': s.acquisitionCost,
        'سهم استهلاک انباشته (ریال)': s.accumulatedDepreciation,
        'سهم ارزش دفتری خالص (ریال)': s.netBookValue,
        'استهلاک ثبت‌شده دوره (ریال)': s.postedPeriodDepreciation,
        'استهلاک برآوردی ماه جاری (ریال)': s.projectedMonthlyDepreciation,
      }));
      await exportRowsToExcel(
        rows,
        'استهلاک به تفکیک مرکز هزینه',
        `fixed_assets_cost_centers_${activeBranchId}_${report.year}.xlsx`
      );
      feedback.success('خروجی اکسل خلاصه مراکز هزینه آماده شد.');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تولید فایل اکسل');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex items-center gap-2">
          <label className="text-xs font-bold text-slate-300">سال مبنای گزارش:</label>
          <input
            type="number"
            dir="ltr"
            value={year}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (n >= 1390 && n <= 1450) setYear(n);
            }}
            className="w-24 px-2.5 py-1.5 rounded-xl bg-slate-950 border border-slate-700 text-white text-xs font-mono focus:border-emerald-500 focus:outline-none"
          />
          {refreshKey === undefined && (
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onClick={() => void loadReport()}
            >
              بروزرسانی
            </ErpButton>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<FileSpreadsheet className="w-4 h-4" />}
            onClick={handleExportCostCenterExcel}
          >
            اکسل مراکز هزینه
          </ErpButton>
          <ErpButton
            variant="primary"
            size="sm"
            icon={<FileSpreadsheet className="w-4 h-4" />}
            onClick={handleExportRegisterExcel}
          >
            اکسل دفتر دارایی‌ها (RTL)
          </ErpButton>
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<Printer className="w-4 h-4" />}
            onClick={() => window.print()}
          >
            چاپ
          </ErpButton>
        </div>
      </div>

      {/* Cost Center Depreciation Summary (COGS feed) */}
      <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-black text-white">
            خلاصه بهای تمام‌شده و استهلاک به تفکیک مرکز هزینه (دپارتمان / تولیدی مشترک / اداری)
          </h3>
          <span className="text-[11px] text-slate-400">مبنای تفکیک سربار و بهای تمام‌شده</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right border-collapse">
            <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="p-2.5">مرکز هزینه</th>
                <th className="p-2.5 text-center">تعداد سهم</th>
                <th className="p-2.5">سهم بهای تمام‌شده</th>
                <th className="p-2.5">استهلاک انباشته</th>
                <th className="p-2.5">ارزش دفتری (NBV)</th>
                <th className="p-2.5">استهلاک ثبت‌شده دوره</th>
                <th className="p-2.5">استهلاک ماه جاری</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {!report || report.costAllocationSummary.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-slate-500">
                    داده‌ای برای نمایش خلاصه مراکز هزینه وجود ندارد.
                  </td>
                </tr>
              ) : (
                report.costAllocationSummary.map((row) => (
                  <tr key={row.costCenter} className="hover:bg-slate-900/50">
                    <td className="p-2.5 font-bold text-slate-100">
                      {formatCostCenterKeyLabel(row.costCenter, row.scope, row.departmentId, departments)}
                    </td>
                    <td className="p-2.5 text-center tabular-nums text-slate-300">
                      {toPersianDigits(row.assetCount)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-slate-200" dir="ltr">
                      {formatWithCommas(row.acquisitionCost)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-amber-300" dir="ltr">
                      {formatWithCommas(row.accumulatedDepreciation)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-emerald-300 font-bold" dir="ltr">
                      {formatWithCommas(row.netBookValue)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-sky-300" dir="ltr">
                      {formatWithCommas(row.postedPeriodDepreciation)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-violet-300" dir="ltr">
                      {formatWithCommas(row.projectedMonthlyDepreciation)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Full Fixed Assets Register Table */}
      <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-black text-white">
            دفتر کامل دارایی‌های ثابت ({toPersianDigits(report?.assets.length || 0)} قلم)
          </h3>
          <span className="text-[11px] text-slate-400">مبالغ به ریال صحیح</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right border-collapse">
            <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="p-2.5">کد پلاک</th>
                <th className="p-2.5">عنوان دارایی</th>
                <th className="p-2.5">طبقه</th>
                <th className="p-2.5">تاریخ خرید</th>
                <th className="p-2.5">مرکز هزینه / سهم</th>
                <th className="p-2.5">بهای تمام‌شده</th>
                <th className="p-2.5">اسقاط</th>
                <th className="p-2.5">استهلاک انباشته</th>
                <th className="p-2.5">ارزش دفتری (NBV)</th>
                <th className="p-2.5">وضعیت</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {!report || report.assets.length === 0 ? (
                <tr>
                  <td colSpan={10} className="p-6 text-center text-slate-500">
                    هیچ دارایی ثابتی ثبت نشده است.
                  </td>
                </tr>
              ) : (
                report.assets.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-900/50">
                    <td className="p-2.5 font-mono font-bold text-sky-300 whitespace-nowrap" dir="ltr">
                      {a.assetTag || a.assetCode}
                    </td>
                    <td className="p-2.5 font-bold text-slate-100">{a.title}</td>
                    <td className="p-2.5 text-slate-300">{a.category}</td>
                    <td className="p-2.5 font-mono text-slate-300 whitespace-nowrap" dir="ltr">
                      {toPersianDigits(a.acquisitionDate)}
                    </td>
                    <td className="p-2.5 text-slate-300 max-w-[200px] truncate">
                      {formatAllocationsSummary(a, departments)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-slate-200 whitespace-nowrap" dir="ltr">
                      {formatWithCommas(a.acquisitionCost)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-slate-400 whitespace-nowrap" dir="ltr">
                      {formatWithCommas(a.salvageValue)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-amber-300 whitespace-nowrap" dir="ltr">
                      {formatWithCommas(a.accumulatedDepreciation)}
                    </td>
                    <td className="p-2.5 font-mono tabular-nums text-emerald-300 font-bold whitespace-nowrap" dir="ltr">
                      {formatWithCommas(a.netBookValue)}
                    </td>
                    <td className="p-2.5 whitespace-nowrap">
                      <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${getStatusBadgeClass(a.status)}`}>
                        {getStatusLabel(a.status)}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {report && report.assets.length > 0 && (
              <tfoot className="bg-slate-900/90 border-t border-slate-700 font-black">
                <tr>
                  <td colSpan={5} className="p-2.5 text-slate-200">
                    جمع اقلام فعال (بدون واگذار / اسقاط‌شده)
                  </td>
                  <td className="p-2.5 font-mono tabular-nums text-white" dir="ltr">
                    {formatWithCommas(report.kpis.totalAcquisitionCost)}
                  </td>
                  <td className="p-2.5 text-slate-500">—</td>
                  <td className="p-2.5 font-mono tabular-nums text-amber-300" dir="ltr">
                    {formatWithCommas(report.kpis.totalAccumulatedDepreciation)}
                  </td>
                  <td className="p-2.5 font-mono tabular-nums text-emerald-300" dir="ltr">
                    {formatWithCommas(report.kpis.totalNetBookValue)}
                  </td>
                  <td className="p-2.5" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
};
