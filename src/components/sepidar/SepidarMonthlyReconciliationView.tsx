/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Subsection 9: Monthly Sales Reconciliation & Control Report (Purely Rials).
 * Supports comparing Sepidar staging sums with user-entered POS control figures
 * without mutating POS or ERP records, plus real Excel (.xlsx) and CSV export.
 */

import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Save } from 'lucide-react';
import type {
  SepidarMonthlyControlFigures,
  SepidarMonthlyReconciliationReport,
} from '../../shared/sepidarPos';
import {
  fetchSepidarMonthlyReconciliation,
  saveSepidarMonthlyControlFiguresApi,
  type SepidarDateFilterParams,
} from '../../services/sepidarPosService';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { RialInput } from '../ui/RialInput';

interface Props {
  branchId: string;
  dateFilter?: SepidarDateFilterParams & { label?: string };
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

function fmtRial(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  return `${Math.round(v).toLocaleString('fa-IR')} ریال`;
}

function fmtDiff(v: number | null | undefined, isCurrency = true): React.ReactNode {
  if (v === null || v === undefined) return <span className="text-slate-400">ثبت نشده</span>;
  const zero = v === 0;
  const cls = zero
    ? 'text-emerald-600 dark:text-emerald-400 font-bold'
    : 'text-rose-600 dark:text-rose-400 font-black';
  const sign = v > 0 ? '+' : '';
  return (
    <span className={`font-mono tabular-nums ${cls}`}>
      {zero ? 'بدون اختلاف (۰)' : `${sign}${Math.round(v).toLocaleString('fa-IR')}${isCurrency ? ' ریال' : ''}`}
    </span>
  );
}

export const SepidarMonthlyReconciliationView: React.FC<Props> = ({
  branchId,
  dateFilter,
  onNotify,
}) => {
  const [selectedMonth, setSelectedMonth] = useState<string>('');
  const [report, setReport] = useState<SepidarMonthlyReconciliationReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [form, setForm] = useState<Record<string, string>>({});
  const hasActiveDateFilter = Boolean(dateFilter?.jalaliDate || dateFilter?.dateFrom || dateFilter?.dateTo);

  const loadReport = async (month?: string) => {
    setLoading(true);
    try {
      const res = await fetchSepidarMonthlyReconciliation(month, branchId, dateFilter);
      setReport(res.report);
      setSelectedMonth(res.report.jalaliYearMonth);
      const cf = res.report.controlFigures;
      setForm({
        posInvoiceCount: cf?.posInvoiceCount != null ? String(cf.posInvoiceCount) : '',
        posGrossSalesRial: cf?.posGrossSalesRial != null ? String(cf.posGrossSalesRial) : '',
        posDiscountRial: cf?.posDiscountRial != null ? String(cf.posDiscountRial) : '',
        posTaxDutyRial: cf?.posTaxDutyRial != null ? String(cf.posTaxDutyRial) : '',
        posNetSalesRial: cf?.posNetSalesRial != null ? String(cf.posNetSalesRial) : '',
        posReturnsRial: cf?.posReturnsRial != null ? String(cf.posReturnsRial) : '',
        posCashReceiptsRial: cf?.posCashReceiptsRial != null ? String(cf.posCashReceiptsRial) : '',
        posCardReceiptsRial: cf?.posCardReceiptsRial != null ? String(cf.posCardReceiptsRial) : '',
        posBankReceiptsRial: cf?.posBankReceiptsRial != null ? String(cf.posBankReceiptsRial) : '',
        notes: cf?.notes || '',
      });
    } catch (err: any) {
      onNotify(err?.message || 'خطا در بارگذاری گزارش ماهانه تطبیق فروش', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReport(selectedMonth || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, dateFilter?.jalaliDate, dateFilter?.dateFrom, dateFilter?.dateTo]);

  const handleSaveControl = async () => {
    if (!report) return;
    setSaving(true);
    try {
      const toNumOrNull = (s: string) => (s.trim() === '' ? null : Number(s.replace(/,/g, '')));
      const figures: Partial<SepidarMonthlyControlFigures> = {
        posInvoiceCount: toNumOrNull(form.posInvoiceCount || ''),
        posGrossSalesRial: toNumOrNull(form.posGrossSalesRial || ''),
        posDiscountRial: toNumOrNull(form.posDiscountRial || ''),
        posTaxDutyRial: toNumOrNull(form.posTaxDutyRial || ''),
        posNetSalesRial: toNumOrNull(form.posNetSalesRial || ''),
        posReturnsRial: toNumOrNull(form.posReturnsRial || ''),
        posCashReceiptsRial: toNumOrNull(form.posCashReceiptsRial || ''),
        posCardReceiptsRial: toNumOrNull(form.posCardReceiptsRial || ''),
        posBankReceiptsRial: toNumOrNull(form.posBankReceiptsRial || ''),
        notes: form.notes || '',
      };
      const res = await saveSepidarMonthlyControlFiguresApi({
        jalaliYearMonth: report.jalaliYearMonth,
        figures,
        branchId,
      });
      setReport(res.report);
      onNotify('ارقام کنترلی ماهانه ذخیره شد و اختلاف‌ها محاسبه گردید.');
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ذخیره ارقام کنترلی', 'error');
    } finally {
      setSaving(false);
    }
  };

  const buildExportRows = () => {
    if (!report) return [];
    const c = report.computed;
    const cf = report.controlFigures;
    const v = report.variances;
    return [
      {
        شاخص: 'تعداد فاکتورهای فروش تاییدشده',
        'جمع دریافتی از صندوق (ERP Staging)': c.confirmedInvoiceCount,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': cf?.posInvoiceCount ?? '',
        'اختلاف': v.invoiceCountDiff ?? '',
        واحد: 'عدد',
      },
      {
        شاخص: 'فروش ناخالص',
        'جمع دریافتی از صندوق (ERP Staging)': c.grossSalesRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': cf?.posGrossSalesRial ?? '',
        'اختلاف': v.grossSalesDiffRial ?? '',
        واحد: 'ریال',
      },
      {
        شاخص: 'جمع تخفیفات (عادی + وفاداری)',
        'جمع دریافتی از صندوق (ERP Staging)': c.discountRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': cf?.posDiscountRial ?? '',
        'اختلاف': v.discountDiffRial ?? '',
        واحد: 'ریال',
      },
      {
        شاخص: 'مالیات و عوارض',
        'جمع دریافتی از صندوق (ERP Staging)': c.taxAndDutyRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': cf?.posTaxDutyRial ?? '',
        'اختلاف': v.taxDutyDiffRial ?? '',
        واحد: 'ریال',
      },
      {
        شاخص: 'فروش خالص',
        'جمع دریافتی از صندوق (ERP Staging)': c.netSalesRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': cf?.posNetSalesRial ?? '',
        'اختلاف': v.netSalesDiffRial ?? '',
        واحد: 'ریال',
      },
      {
        شاخص: 'مرجوعی فروش',
        'جمع دریافتی از صندوق (ERP Staging)': c.returnsRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': cf?.posReturnsRial ?? '',
        'اختلاف': v.returnsDiffRial ?? '',
        واحد: 'ریال',
      },
      {
        شاخص: 'دریافت نقدی (Cash)',
        'جمع دریافتی از صندوق (ERP Staging)': c.cashReceiptsRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': cf?.posCashReceiptsRial ?? '',
        'اختلاف': v.cashReceiptsDiffRial ?? '',
        واحد: 'ریال',
      },
      {
        شاخص: 'دریافت کارت‌خوان (POS)',
        'جمع دریافتی از صندوق (ERP Staging)': c.posCardReceiptsRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': cf?.posCardReceiptsRial ?? '',
        'اختلاف': v.cardReceiptsDiffRial ?? '',
        واحد: 'ریال',
      },
      {
        شاخص: 'دریافت بانکی / حواله',
        'جمع دریافتی از صندوق (ERP Staging)': c.bankReceiptsRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': cf?.posBankReceiptsRial ?? '',
        'اختلاف': v.bankReceiptsDiffRial ?? '',
        واحد: 'ریال',
      },
      {
        شاخص: 'مانده تسویه‌نشده فاکتورها',
        'جمع دریافتی از صندوق (ERP Staging)': c.remainingUnsettledRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': '',
        'اختلاف': '',
        واحد: 'ریال',
      },
      {
        شاخص: 'اسناد نیازمند بررسی / نگاشت‌نشده',
        'جمع دریافتی از صندوق (ERP Staging)': c.needsReviewAmountRial,
        'عدد کنترلی گزارش صندوق (ورودی کاربر)': `${c.needsReviewCount} سند`,
        'اختلاف': '',
        واحد: 'ریال',
      },
    ];
  };

  const handleExport = async (format: 'xlsx' | 'csv') => {
    if (!report) return;
    const XLSX = await import('xlsx');
    const rows = buildExportRows();
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `Reconcile_${report.jalaliYearMonth}`);
    const fname = `sepidar-monthly-reconciliation-${report.branchId}-${report.jalaliYearMonth}.${format}`;
    XLSX.writeFile(wb, fname, { bookType: format });
  };

  const rowsConfig: Array<{
    key: string;
    label: string;
    computedVal: number;
    diffVal: number | null;
    isCurrency: boolean;
  }> = report
    ? [
        {
          key: 'posInvoiceCount',
          label: 'تعداد فاکتورهای فروش تاییدشده',
          computedVal: report.computed.confirmedInvoiceCount,
          diffVal: report.variances.invoiceCountDiff,
          isCurrency: false,
        },
        {
          key: 'posGrossSalesRial',
          label: 'جمع فروش ناخالص',
          computedVal: report.computed.grossSalesRial,
          diffVal: report.variances.grossSalesDiffRial,
          isCurrency: true,
        },
        {
          key: 'posDiscountRial',
          label: 'جمع تخفیفات (عادی + وفاداری)',
          computedVal: report.computed.discountRial,
          diffVal: report.variances.discountDiffRial,
          isCurrency: true,
        },
        {
          key: 'posTaxDutyRial',
          label: 'جمع مالیات و عوارض',
          computedVal: report.computed.taxAndDutyRial,
          diffVal: report.variances.taxDutyDiffRial,
          isCurrency: true,
        },
        {
          key: 'posNetSalesRial',
          label: 'جمع فروش خالص',
          computedVal: report.computed.netSalesRial,
          diffVal: report.variances.netSalesDiffRial,
          isCurrency: true,
        },
        {
          key: 'posReturnsRial',
          label: `جمع مرجوعی فروش (${report.computed.returnsCount.toLocaleString('fa-IR')} سند)`,
          computedVal: report.computed.returnsRial,
          diffVal: report.variances.returnsDiffRial,
          isCurrency: true,
        },
        {
          key: 'posCashReceiptsRial',
          label: 'جمع دریافت نقدی (Cash)',
          computedVal: report.computed.cashReceiptsRial,
          diffVal: report.variances.cashReceiptsDiffRial,
          isCurrency: true,
        },
        {
          key: 'posCardReceiptsRial',
          label: 'جمع دریافت کارت‌خوان (POS)',
          computedVal: report.computed.posCardReceiptsRial,
          diffVal: report.variances.cardReceiptsDiffRial,
          isCurrency: true,
        },
        {
          key: 'posBankReceiptsRial',
          label: 'جمع دریافت بانکی / فیش',
          computedVal: report.computed.bankReceiptsRial,
          diffVal: report.variances.bankReceiptsDiffRial,
          isCurrency: true,
        },
      ]
    : [];

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
            گزارش ماهانه تطبیق فروش (صرفاً کنترلی — واحد ریال)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            این گزارش برای کنترل و تطبیق مبالغ صندوق با داده‌های دریافت‌شده است و هیچ تغییری در اسناد صندوق یا ERP ایجاد نمی‌کند.
            {hasActiveDateFilter && (
              <span className="mr-1.5 font-bold text-cyan-700 dark:text-cyan-400">
                · بازه فیلتر فعال: {dateFilter?.label || dateFilter?.jalaliDate || `${dateFilter?.dateFrom || ''} تا ${dateFilter?.dateTo || ''}`}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedMonth}
            disabled={hasActiveDateFilter}
            title={hasActiveDateFilter ? 'برای انتخاب ماه دیگر، فیلتر تاریخ یا دوره بالای صفحه را به «همه زمان‌ها» تغییر دهید.' : undefined}
            onChange={(e) => {
              setSelectedMonth(e.target.value);
              loadReport(e.target.value);
            }}
            className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold disabled:opacity-50"
          >
            {(report?.availableMonths || [selectedMonth || '1405-01']).map((m) => (
              <option key={m} value={m}>
                ماه {m}
              </option>
            ))}
          </select>
          <ErpButton
            size="sm"
            variant="secondary"
            icon={<FileSpreadsheet className="w-3.5 h-3.5" />}
            disabled={!report}
            onClick={() => handleExport('xlsx')}
          >
            خروجی اکسل
          </ErpButton>
          <ErpButton
            size="sm"
            variant="secondary"
            icon={<Download className="w-3.5 h-3.5" />}
            disabled={!report}
            onClick={() => handleExport('csv')}
          >
            خروجی CSV
          </ErpButton>
        </div>
      </div>

      {report && (
        <>
          <KpiStrip
            items={[
              {
                label: 'فروش خالص (ریال)',
                value: fmtRial(report.computed.netSalesRial),
                sublabel: `${report.computed.confirmedInvoiceCount.toLocaleString('fa-IR')} فاکتور`,
                tone: 'success',
                isAmount: true,
              },
              {
                label: 'جمع دریافت‌ها (نقد + کارت + بانک)',
                value: fmtRial(
                  report.computed.cashReceiptsRial +
                    report.computed.posCardReceiptsRial +
                    report.computed.bankReceiptsRial
                ),
                tone: 'info',
                isAmount: true,
              },
              {
                label: 'مانده تسویه‌نشده',
                value: fmtRial(report.computed.remainingUnsettledRial),
                tone: report.computed.remainingUnsettledRial > 0 ? 'warning' : 'default',
                isAmount: true,
              },
              {
                label: 'نیازمند بررسی / نگاشت‌نشده',
                value: `${report.computed.needsReviewCount.toLocaleString('fa-IR')} سند`,
                sublabel: fmtRial(report.computed.needsReviewAmountRial),
                tone: report.computed.needsReviewCount > 0 ? 'danger' : 'default',
              },
            ]}
          />

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="py-3 px-3.5 font-bold">شاخص تطبیق ماهانه</th>
                    <th className="py-3 px-3.5 font-bold">جمع دریافت‌شده از سپیدار (ریال)</th>
                    <th className="py-3 px-3.5 font-bold w-56">رقم کنترلی گزارش صندوق (ورودی کاربر)</th>
                    <th className="py-3 px-3.5 font-bold">اختلاف (دریافتی − کنترلی)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rowsConfig.map((row) => (
                    <tr key={row.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="py-2.5 px-3.5 font-bold text-slate-800 dark:text-slate-200">{row.label}</td>
                      <td className="py-2.5 px-3.5 font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                        {row.isCurrency ? fmtRial(row.computedVal) : row.computedVal.toLocaleString('fa-IR')}
                      </td>
                      <td className="py-2 px-3.5">
                        {row.isCurrency ? (
                          <RialInput
                            allowNegative
                            value={form[row.key] ?? ''}
                            onRawChange={(raw) => setForm((prev) => ({ ...prev, [row.key]: raw }))}
                            placeholder="مبلغ به ریال..."
                            className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                          />
                        ) : (
                          <input
                            type="number"
                            value={form[row.key] ?? ''}
                            onChange={(e) => setForm((prev) => ({ ...prev, [row.key]: e.target.value }))}
                            placeholder="تعداد..."
                            className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs"
                          />
                        )}
                      </td>
                      <td className="py-2.5 px-3.5">{fmtDiff(row.diffVal, row.isCurrency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <input
                type="text"
                value={form.notes || ''}
                onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
                placeholder="توضیحات تطبیق ماهانه (اختیاری)..."
                className="flex-1 h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <ErpButton
                variant="primary"
                disabled={saving || loading}
                icon={<Save className="w-4 h-4" />}
                onClick={handleSaveControl}
              >
                {saving ? 'در حال ذخیره...' : 'ذخیره ارقام کنترلی و محاسبه اختلاف'}
              </ErpButton>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
