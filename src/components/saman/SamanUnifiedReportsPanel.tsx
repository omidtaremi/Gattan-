/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * گزارش‌های مالی و تحلیلی یکپارچه سامان (۷ گزارش بر اساس اسناد دائم و نگاشت سرفصل‌های کل):
 * ۱. خرید مستقیم (مواد اولیه / محصول نهایی)
 * ۲. فروش
 * ۳. هزینه‌ها (حقوق و دستمزد / سایر هزینه‌ها)
 * ۴. تأمین‌کنندگان
 * ۵. مشتریان
 * ۶. بانک (دریافت و پرداخت)
 * ۷. صندوق (دریافت و پرداخت)
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Landmark,
  Receipt,
  RefreshCw,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  TrendingUp,
  Users,
  Wallet,
  AlertTriangle,
} from 'lucide-react';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { toPersianDigits } from '../../utils/persianUtils';
import {
  fetchSamanLedgerDocumentDetail,
  fetchSamanUnifiedReport,
} from '../../services/samanService';
import {
  SAMAN_REF_CATEGORY_META,
  type SamanLedgerDocumentDetail,
  type SamanUnifiedReportResponse,
  type SamanUnifiedReportType,
} from '../../shared/samanAccounting';

interface SamanUnifiedReportsPanelProps {
  activeBranchId: string;
  activePeriodId: string;
  onOpenMappingSettings: () => void;
}

const REPORT_DEFS: Array<{
  id: SamanUnifiedReportType;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  subFilters: Array<{ id: string; label: string }>;
  hasEntitySummary: boolean;
  isTreasury?: boolean;
  hasQtyPrice?: boolean;
}> = [
  {
    id: 'purchases',
    label: 'خرید مستقیم',
    icon: ShoppingCart,
    subFilters: [
      { id: 'all', label: 'همه خریدها' },
      { id: 'raw_material', label: 'مواد اولیه' },
      { id: 'finished_product', label: 'محصول نهایی' },
    ],
    hasEntitySummary: false,
    hasQtyPrice: true,
  },
  {
    id: 'sales',
    label: 'فروش',
    icon: TrendingUp,
    subFilters: [
      { id: 'all', label: 'همه ردیف‌ها' },
      { id: 'sale', label: 'فروش' },
      { id: 'return', label: 'برگشت / اصلاح' },
    ],
    hasEntitySummary: false,
    hasQtyPrice: true,
  },
  {
    id: 'expenses',
    label: 'هزینه‌ها',
    icon: Receipt,
    subFilters: [
      { id: 'all', label: 'همه هزینه‌ها' },
      { id: 'payroll', label: 'حقوق و دستمزد' },
      { id: 'other', label: 'سایر هزینه‌ها' },
    ],
    hasEntitySummary: false,
  },
  {
    id: 'suppliers',
    label: 'تأمین‌کنندگان',
    icon: Building2,
    subFilters: [
      { id: 'all', label: 'همه گردش‌ها' },
      { id: 'credit', label: 'بستانکار (خرید/بدهی)' },
      { id: 'debit', label: 'بدهکار (پرداخت/تسویه)' },
    ],
    hasEntitySummary: true,
  },
  {
    id: 'customers',
    label: 'مشتریان',
    icon: Users,
    subFilters: [
      { id: 'all', label: 'همه گردش‌ها' },
      { id: 'debit', label: 'بدهکار (فروش/طلب)' },
      { id: 'credit', label: 'بستانکار (دریافت/تسویه)' },
    ],
    hasEntitySummary: true,
  },
  {
    id: 'bank',
    label: 'بانک (دریافت و پرداخت)',
    icon: Landmark,
    subFilters: [
      { id: 'all', label: 'همه گردش‌های بانکی' },
      { id: 'in', label: 'فقط دریافت (بدهکار)' },
      { id: 'out', label: 'فقط پرداخت (بستانکار)' },
    ],
    hasEntitySummary: true,
    isTreasury: true,
  },
  {
    id: 'cash',
    label: 'صندوق (دریافت و پرداخت)',
    icon: Wallet,
    subFilters: [
      { id: 'all', label: 'همه گردش‌های صندوق' },
      { id: 'in', label: 'فقط دریافت (بدهکار)' },
      { id: 'out', label: 'فقط پرداخت (بستانکار)' },
    ],
    hasEntitySummary: true,
    isTreasury: true,
  },
];

function formatRial(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  return `${sign}${toPersianDigits(Math.round(Math.abs(value)).toLocaleString('en-US'))}`;
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
}

export const SamanUnifiedReportsPanel: React.FC<SamanUnifiedReportsPanelProps> = ({
  activeBranchId,
  activePeriodId,
  onOpenMappingSettings,
}) => {
  const feedback = useErpFeedback();
  const [reportType, setReportType] = useState<SamanUnifiedReportType>('purchases');
  const [subFilter, setSubFilter] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'rows' | 'summary'>('rows');
  const [includeAllPeriods, setIncludeAllPeriods] = useState(false);
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<SamanUnifiedReportResponse | null>(null);

  // Document modal
  const [modalOpen, setModalOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedDoc, setSelectedDoc] = useState<SamanLedgerDocumentDetail | null>(null);

  const activeDef = REPORT_DEFS.find((d) => d.id === reportType) || REPORT_DEFS[0];

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSamanUnifiedReport(
        {
          reportType,
          periodId: activePeriodId,
          includeAllPeriods,
          subFilter,
          dateFrom: dateFrom.trim() || undefined,
          dateTo: dateTo.trim() || undefined,
          search: search.trim() || undefined,
          limit: 1500,
        },
        activeBranchId
      );
      setData(res);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت گزارش مالی سامان.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, reportType, includeAllPeriods, subFilter, dateFrom, dateTo, search, feedback]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const handleSelectReport = (next: SamanUnifiedReportType) => {
    setReportType(next);
    setSubFilter('all');
    setViewMode('rows');
  };

  const handleOpenDocument = async (sanadCode: string) => {
    setModalOpen(true);
    setDetailLoading(true);
    setSelectedDoc(null);
    try {
      const doc = await fetchSamanLedgerDocumentDetail(
        sanadCode,
        activePeriodId,
        activeBranchId,
        includeAllPeriods
      );
      setSelectedDoc(doc);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری جزئیات سند.');
      setModalOpen(false);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleExportCsv = () => {
    if (!data) return;
    if (viewMode === 'summary' && activeDef.hasEntitySummary) {
      if (data.entitySummaries.length === 0) {
        feedback.warning('داده‌ای برای خروجی وجود ندارد.');
        return;
      }
      downloadCsv(
        `saman-${reportType}-summary-${activeBranchId}.csv`,
        ['کد حساب', 'عنوان حساب', 'تعداد گردش', 'جمع بدهکار (ریال)', 'جمع بستانکار (ریال)', 'مانده خالص (ریال)'],
        data.entitySummaries.map((s) => [
          s.accountCode,
          s.accountTitle,
          s.rowCount,
          s.totalDebitRial,
          s.totalCreditRial,
          s.netBalanceRial,
        ])
      );
      return;
    }

    if (data.rows.length === 0) {
      feedback.warning('داده‌ای برای خروجی وجود ندارد.');
      return;
    }
    downloadCsv(
      `saman-${reportType}-${activeBranchId}.csv`,
      [
        'تاریخ',
        'شماره سند',
        'مرجع',
        'دسته',
        'کد حساب',
        'عنوان حساب',
        'کد طرف مقابل',
        'عنوان طرف مقابل',
        'مقدار',
        'واحد',
        'فی (ریال)',
        'بدهکار (ریال)',
        'بستانکار (ریال)',
        'مبلغ (ریال)',
        'شرح',
      ],
      data.rows.map((r) => [
        r.dateJalali || '',
        r.sanadCode,
        r.refRaw || '',
        r.subCategoryFa,
        r.accountCode,
        r.accountTitle,
        r.counterpartyCode || '',
        r.counterpartyTitle || '',
        r.quantity ?? '',
        r.unitRaw || '',
        r.unitPriceRial ?? '',
        r.debitRial,
        r.creditRial,
        r.amountRial,
        r.sharh || '',
      ])
    );
  };

  const totals = data?.totals;

  return (
    <div className="space-y-4">
      {/* 7 Report Selector Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {REPORT_DEFS.map((rep) => {
            const Icon = rep.icon;
            const active = reportType === rep.id;
            return (
              <button
                key={rep.id}
                type="button"
                onClick={() => handleSelectReport(rep.id)}
                className={`px-3 py-2 rounded-xl text-xs font-black border transition-colors flex items-center gap-1.5 cursor-pointer ${
                  active
                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                    : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{rep.label}</span>
              </button>
            );
          })}
        </div>

        {/* Sub-filters, Scope, View Toggle & Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5">
            {activeDef.subFilters.map((sf) => (
              <button
                key={sf.id}
                type="button"
                onClick={() => setSubFilter(sf.id)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer transition-colors ${
                  subFilter === sf.id
                    ? 'bg-slate-900 dark:bg-emerald-500/20 text-white dark:text-emerald-200 border-slate-900 dark:border-emerald-500/40'
                    : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                {sf.label}
              </button>
            ))}

            {activeDef.hasEntitySummary && (
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px] font-bold mr-1">
                <button
                  type="button"
                  onClick={() => setViewMode('rows')}
                  className={`px-2.5 py-1.5 cursor-pointer ${
                    viewMode === 'rows'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  ریز گردش ردیف‌ها
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('summary')}
                  className={`px-2.5 py-1.5 cursor-pointer ${
                    viewMode === 'summary'
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  خلاصه تفکیکی حساب‌ها ({toPersianDigits(String(data?.entitySummaries?.length ?? 0))})
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setIncludeAllPeriods(false)}
                className={`px-2.5 py-1.5 cursor-pointer ${
                  !includeAllPeriods
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                دوره فعال
              </button>
              <button
                type="button"
                onClick={() => setIncludeAllPeriods(true)}
                className={`px-2.5 py-1.5 cursor-pointer ${
                  includeAllPeriods
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                همه دوره‌های شعبه
              </button>
            </div>
            <ErpButton variant="secondary" size="sm" onClick={handleExportCsv}>
              <Download className="w-3.5 h-3.5" />
              خروجی CSV
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={() => void loadReport()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        {/* Search & Date Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجو در کد/عنوان حساب، طرف مقابل، شماره سند، مرجع، شرح..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          <input
            type="text"
            dir="ltr"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            placeholder="از تاریخ (1405/01/01)"
            className="px-3 py-2 text-xs font-mono text-left rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          />
          <input
            type="text"
            dir="ltr"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            placeholder="تا تاریخ (1405/12/29)"
            className="px-3 py-2 text-xs font-mono text-left rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          />
        </div>
      </div>

      {/* Missing Kol Mapping Setup Callout */}
      {data?.needsMappingSetup ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-amber-300 dark:border-amber-800/70 p-6 text-center space-y-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
            <SlidersHorizontal className="w-5 h-5" />
          </div>
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
            سرفصل کل برای گزارش «{activeDef.label}» هنوز نگاشت نشده است
          </h3>
          <p className="text-xs text-slate-500 max-w-lg mx-auto leading-6">
            برای مشاهده این گزارش بر اساس اسناد دائم سامان، ابتدا در بخش «تنظیمات نگاشت اسناد و سرفصل‌ها» حساب‌های کل مرتبط را انتخاب و ذخیره کنید.
          </p>
          <div className="pt-1">
            <ErpButton variant="primary" size="sm" onClick={onOpenMappingSettings}>
              <SlidersHorizontal className="w-3.5 h-3.5" />
              ورود به تنظیمات نگاشت سرفصل‌های کل
            </ErpButton>
          </div>
        </div>
      ) : (
        <>
          {/* KPI Strip */}
          {activeDef.isTreasury ? (
            <KpiStrip
              items={[
                {
                  label: 'جمع دریافت (بدهکار)',
                  value: formatRial(totals?.totalInRial ?? 0),
                  sublabel: `${toPersianDigits(String(totals?.subBucketA.rowCount ?? 0))} ردیف دریافت`,
                  tone: 'success',
                  isAmount: true,
                },
                {
                  label: 'جمع پرداخت (بستانکار)',
                  value: formatRial(totals?.totalOutRial ?? 0),
                  sublabel: `${toPersianDigits(String(totals?.subBucketB.rowCount ?? 0))} ردیف پرداخت`,
                  tone: 'danger',
                  isAmount: true,
                },
                {
                  label: 'خالص جریان نقد (دریافت − پرداخت)',
                  value: formatRial((totals?.totalInRial ?? 0) - (totals?.totalOutRial ?? 0)),
                  tone: (totals?.totalInRial ?? 0) >= (totals?.totalOutRial ?? 0) ? 'info' : 'warning',
                  isAmount: true,
                },
                {
                  label: 'تعداد سند / گردش',
                  value: `${toPersianDigits(String(totals?.docCount ?? 0))} سند`,
                  sublabel: `${toPersianDigits(String(totals?.rowCount ?? 0))} ردیف · کل‌های متصل: ${(data?.configuredKolCodes || []).map(toPersianDigits).join('، ')}`,
                  tone: 'default',
                },
              ]}
            />
          ) : (
            <KpiStrip
              items={[
                {
                  label: `جمع کل ${activeDef.label}`,
                  value: formatRial(totals?.totalAmountRial ?? 0),
                  sublabel: `کل‌های متصل: ${(data?.configuredKolCodes || []).map(toPersianDigits).join('، ')}`,
                  tone: 'info',
                  isAmount: true,
                },
                {
                  label: totals?.subBucketA.labelFa || 'بخش اول',
                  value: formatRial(totals?.subBucketA.amountRial ?? 0),
                  sublabel: `${toPersianDigits(String(totals?.subBucketA.rowCount ?? 0))} ردیف`,
                  tone: 'success',
                  isAmount: true,
                },
                {
                  label: totals?.subBucketB.labelFa || 'بخش دوم',
                  value: formatRial(totals?.subBucketB.amountRial ?? 0),
                  sublabel: `${toPersianDigits(String(totals?.subBucketB.rowCount ?? 0))} ردیف`,
                  tone: 'warning',
                  isAmount: true,
                },
                {
                  label: 'تعداد سند / ردیف',
                  value: `${toPersianDigits(String(totals?.docCount ?? 0))} سند`,
                  sublabel: `${toPersianDigits(String(totals?.rowCount ?? 0))} ردیف در اسناد دائم`,
                  tone: 'default',
                },
              ]}
            />
          )}

          {/* View Mode: Entity Summary Table */}
          {viewMode === 'summary' && activeDef.hasEntitySummary ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                      <th className="py-2.5 px-3 text-right font-black">کد حساب</th>
                      <th className="py-2.5 px-3 text-right font-black">عنوان حساب</th>
                      <th className="py-2.5 px-3 text-center font-black">تعداد گردش</th>
                      <th className="py-2.5 px-3 text-left font-black">
                        {activeDef.isTreasury ? 'جمع دریافت / بدهکار (ریال)' : 'جمع بدهکار (ریال)'}
                      </th>
                      <th className="py-2.5 px-3 text-left font-black">
                        {activeDef.isTreasury ? 'جمع پرداخت / بستانکار (ریال)' : 'جمع بستانکار (ریال)'}
                      </th>
                      <th className="py-2.5 px-3 text-left font-black">مانده خالص (ریال)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {loading && (data?.entitySummaries || []).length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-slate-400">
                          در حال محاسبه خلاصه حساب‌ها...
                        </td>
                      </tr>
                    ) : (data?.entitySummaries || []).length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-slate-400">
                          گردشی برای این گزارش یافت نشد.
                        </td>
                      </tr>
                    ) : (
                      (data?.entitySummaries || []).map((ent) => (
                        <tr key={`${ent.accountCode}-${ent.accountTitle}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-700 dark:text-slate-300">
                            {toPersianDigits(ent.accountCode)}
                          </td>
                          <td className="py-2.5 px-3 font-black text-slate-900 dark:text-slate-100">
                            {ent.accountTitle}
                          </td>
                          <td className="py-2.5 px-3 text-center font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {toPersianDigits(String(ent.rowCount))}
                          </td>
                          <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-300">
                            {formatRial(ent.totalDebitRial)}
                          </td>
                          <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-rose-700 dark:text-rose-300">
                            {formatRial(ent.totalCreditRial)}
                          </td>
                          <td className="py-2.5 px-3 text-left font-mono tabular-nums font-black text-slate-900 dark:text-slate-100">
                            {formatRial(ent.netBalanceRial)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            /* View Mode: Detailed Rows Table */
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                      <th className="py-2.5 px-3 text-right font-black">تاریخ</th>
                      <th className="py-2.5 px-3 text-right font-black">سند / مرجع</th>
                      <th className="py-2.5 px-3 text-right font-black">دسته</th>
                      <th className="py-2.5 px-3 text-right font-black">حساب (کد و عنوان)</th>
                      <th className="py-2.5 px-3 text-right font-black">طرف مقابل (کد و عنوان)</th>
                      {activeDef.hasQtyPrice && (
                        <>
                          <th className="py-2.5 px-3 text-center font-black">مقدار / واحد</th>
                          <th className="py-2.5 px-3 text-left font-black">فی واحد (ریال)</th>
                        </>
                      )}
                      {activeDef.isTreasury || reportType === 'suppliers' || reportType === 'customers' ? (
                        <>
                          <th className="py-2.5 px-3 text-left font-black">
                            {activeDef.isTreasury ? 'دریافت (ریال)' : 'بدهکار (ریال)'}
                          </th>
                          <th className="py-2.5 px-3 text-left font-black">
                            {activeDef.isTreasury ? 'پرداخت (ریال)' : 'بستانکار (ریال)'}
                          </th>
                        </>
                      ) : (
                        <th className="py-2.5 px-3 text-left font-black">مبلغ (ریال)</th>
                      )}
                      <th className="py-2.5 px-3 text-right font-black">شرح</th>
                      <th className="py-2.5 px-3 text-center font-black">سند</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {loading && (data?.rows || []).length === 0 ? (
                      <tr>
                        <td colSpan={12} className="py-10 text-center text-slate-400">
                          در حال بارگذاری ردیف‌های گزارش...
                        </td>
                      </tr>
                    ) : (data?.rows || []).length === 0 ? (
                      <tr>
                        <td colSpan={12} className="py-10 text-center text-slate-400">
                          ردیفی با این فیلتر در اسناد دائم یافت نشد.
                        </td>
                      </tr>
                    ) : (
                      (data?.rows || []).map((row) => (
                        <tr
                          key={`${row.sanadCode}-${row.radifSerial}`}
                          onClick={() => void handleOpenDocument(row.sanadCode)}
                          className="cursor-pointer hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20 transition-colors"
                        >
                          <td className="py-2.5 px-3 font-mono whitespace-nowrap text-slate-700 dark:text-slate-300">
                            {row.dateJalali ? toPersianDigits(row.dateJalali) : '—'}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="font-mono font-black text-slate-900 dark:text-slate-100">
                              سند {toPersianDigits(row.sanadCode)}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500">
                              {row.refRaw ? toPersianDigits(row.refRaw) : row.refCategoryLabelFa}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {activeDef.isTreasury ? (
                              row.direction === 'in' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                                  <ArrowDownLeft className="w-3 h-3" />
                                  دریافت
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                                  <ArrowUpRight className="w-3 h-3" />
                                  پرداخت
                                </span>
                              )
                            ) : (
                              <span className="inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                                {row.subCategoryFa}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-bold text-slate-900 dark:text-slate-100">{row.accountTitle}</div>
                            <div className="text-[10px] font-mono text-slate-500">
                              کد: {toPersianDigits(row.accountCode)} · کل {toPersianDigits(row.kolCode || '—')}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            {row.counterpartyTitle || row.counterpartyCode ? (
                              <div>
                                <div className="font-bold text-slate-800 dark:text-slate-200">
                                  {row.counterpartyTitle || '—'}
                                </div>
                                {row.counterpartyCode && (
                                  <div className="text-[10px] font-mono text-slate-500">
                                    کد: {toPersianDigits(row.counterpartyCode)}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          {activeDef.hasQtyPrice && (
                            <>
                              <td className="py-2.5 px-3 text-center font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                                {row.quantity !== null && row.quantity !== undefined
                                  ? toPersianDigits(String(row.quantity))
                                  : '—'}
                                {row.unitRaw ? (
                                  <span className="text-[10px] text-slate-400 mr-1">({toPersianDigits(row.unitRaw)})</span>
                                ) : null}
                              </td>
                              <td className="py-2.5 px-3 text-left font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-200">
                                {formatRial(row.unitPriceRial)}
                              </td>
                            </>
                          )}
                          {activeDef.isTreasury || reportType === 'suppliers' || reportType === 'customers' ? (
                            <>
                              <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-300">
                                {row.debitRial > 0 ? formatRial(row.debitRial) : '—'}
                              </td>
                              <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-rose-700 dark:text-rose-300">
                                {row.creditRial > 0 ? formatRial(row.creditRial) : '—'}
                              </td>
                            </>
                          ) : (
                            <td
                              className={`py-2.5 px-3 text-left font-mono tabular-nums font-black ${
                                row.amountRial < 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {formatRial(row.amountRial)}
                            </td>
                          )}
                          <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 max-w-xs truncate" title={row.sharh || ''}>
                            {row.sharh || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleOpenDocument(row.sanadCode);
                              }}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-500/10 cursor-pointer"
                              title="مشاهده برگه سند"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Document Detail Modal */}
      <UnifiedModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={
          selectedDoc
            ? `برگه سند حسابداری سامان · شماره ${toPersianDigits(selectedDoc.sanadCode)}`
            : 'در حال بارگذاری سند حسابداری...'
        }
        subtitle={
          selectedDoc
            ? `${SAMAN_REF_CATEGORY_META[selectedDoc.refCategory].labelFa}${
                selectedDoc.refRaw ? ` (${toPersianDigits(selectedDoc.refRaw)})` : ''
              } · تاریخ ${selectedDoc.docDateJalali ? toPersianDigits(selectedDoc.docDateJalali) : selectedDoc.docDateRaw || '—'}`
            : ''
        }
        icon={<FileText className="w-5 h-5" />}
        maxWidthClass="max-w-5xl"
      >
        {detailLoading ? (
          <div className="py-10 text-center text-xs text-slate-400">در حال بارگذاری ردیف‌های سند...</div>
        ) : !selectedDoc ? (
          <div className="py-10 text-center text-xs text-rose-500">اطلاعات سند یافت نشد.</div>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-4">
                <span>
                  شماره سند: <strong className="font-mono">{toPersianDigits(selectedDoc.sanadCode)}</strong>
                </span>
                <span>
                  تاریخ: <strong className="font-mono">{selectedDoc.docDateJalali ? toPersianDigits(selectedDoc.docDateJalali) : '—'}</strong>
                </span>
                <span>
                  مرجع: <strong className="font-mono">{selectedDoc.refRaw ? toPersianDigits(selectedDoc.refRaw) : '—'}</strong>
                </span>
              </div>
              <span
                className={`inline-flex items-center gap-1 font-black ${
                  selectedDoc.isBalanced ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {selectedDoc.isBalanced ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                {selectedDoc.balanceLabelFa}
              </span>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="overflow-x-auto max-h-[55vh]">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="py-2 px-2.5 text-center font-black">#</th>
                      <th className="py-2 px-2.5 text-right font-black">کد حساب</th>
                      <th className="py-2 px-2.5 text-right font-black">عنوان حساب</th>
                      <th className="py-2 px-2.5 text-right font-black">شرح</th>
                      <th className="py-2 px-2.5 text-center font-black">مقدار</th>
                      <th className="py-2 px-2.5 text-left font-black">بدهکار (ریال)</th>
                      <th className="py-2 px-2.5 text-left font-black">بستانکار (ریال)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {selectedDoc.lines.map((line, idx) => (
                      <tr key={line.radifSerial || idx}>
                        <td className="py-2 px-2.5 text-center font-mono text-slate-400">
                          {toPersianDigits(String(idx + 1))}
                        </td>
                        <td className="py-2 px-2.5 font-mono text-slate-600 dark:text-slate-300">
                          {line.radifId ? toPersianDigits(line.radifId) : '—'}
                          <div className="text-[10px] text-slate-400">
                            کل {toPersianDigits(line.kolCode || '—')} / معین {toPersianDigits(line.moinCode || '—')}
                          </div>
                        </td>
                        <td className="py-2 px-2.5 font-bold text-slate-900 dark:text-slate-100">
                          {line.accountTitle}
                        </td>
                        <td className="py-2 px-2.5 text-slate-600 dark:text-slate-300 max-w-xs">
                          {line.sharh || '—'}
                        </td>
                        <td className="py-2 px-2.5 text-center font-mono tabular-nums">
                          {line.qtyCount !== null && line.qtyCount !== undefined ? toPersianDigits(String(line.qtyCount)) : '—'}
                        </td>
                        <td className="py-2 px-2.5 text-left font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-300">
                          {formatRial(line.debitRial)}
                        </td>
                        <td className="py-2 px-2.5 text-left font-mono tabular-nums font-bold text-rose-700 dark:text-rose-300">
                          {formatRial(line.creditRial)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-100 dark:bg-slate-800/90 border-t-2 border-slate-300 dark:border-slate-700 font-black">
                    <tr>
                      <td colSpan={5} className="py-2.5 px-3 text-right">
                        جمع سند ({toPersianDigits(String(selectedDoc.lines.length))} ردیف)
                      </td>
                      <td className="py-2.5 px-2.5 text-left font-mono tabular-nums text-emerald-800 dark:text-emerald-200">
                        {formatRial(selectedDoc.totalDebitRial)}
                      </td>
                      <td className="py-2.5 px-2.5 text-left font-mono tabular-nums text-rose-800 dark:text-rose-200">
                        {formatRial(selectedDoc.totalCreditRial)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </div>
        )}
      </UnifiedModal>
    </div>
  );
};

export default SamanUnifiedReportsPanel;
