/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * گزارش اسناد حسابداری سامان (فقط اسناد دائم `temporary = 0`) + مودال جزئیات ردیف‌های سند (`radif`)
 * تفکیک اسناد بر اساس تنظیمات نگاشت اسناد (ref) اعمال می‌شود.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { toPersianDigits } from '../../utils/persianUtils';
import {
  fetchSamanLedgerDocumentDetail,
  fetchSamanLedgerDocuments,
  resyncSamanCategoryApi,
  setSamanDocumentDisabledApi,
} from '../../services/samanService';
import {
  SAMAN_REF_CATEGORY_META,
  type SamanLedgerDocumentDetail,
  type SamanLedgerDocumentsReportResponse,
  type SamanRefCategory,
} from '../../shared/samanAccounting';

interface SamanDocumentsReportPanelProps {
  activeBranchId: string;
  activePeriodId: string;
  canManageDisabled?: boolean;
  onOpenMappingSettings?: () => void;
}

const REF_CATEGORIES: Array<{ id: SamanRefCategory | 'all'; label: string; hint?: string }> = [
  { id: 'all', label: 'همه اسناد دائم' },
  { id: 'purchase', label: 'اسناد خرید', hint: '-خ' },
  { id: 'sale', label: 'اسناد فروش', hint: '-ف' },
  { id: 'sale_return', label: 'برگشت از فروش', hint: 'ب ف-' },
  { id: 'purchase_return', label: 'برگشت از خرید', hint: 'ب خ-' },
  { id: 'warehouse_in', label: 'ورود به انبار' },
  { id: 'warehouse_out', label: 'خروج از انبار' },
  { id: 'payroll', label: 'حقوق و دستمزد', hint: 'پ_' },
  { id: 'general', label: 'سند عمومی' },
];

const CATEGORY_BADGE_CLASS: Record<SamanRefCategory, string> = {
  purchase: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  sale: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  sale_return: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  purchase_return: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35',
  warehouse_in: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30',
  warehouse_out: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30',
  payroll: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30',
  general: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
};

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

export const SamanDocumentsReportPanel: React.FC<SamanDocumentsReportPanelProps> = ({
  activeBranchId,
  activePeriodId,
  canManageDisabled = true,
  onOpenMappingSettings,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<SamanLedgerDocumentsReportResponse | null>(null);
  const [refCategory, setRefCategory] = useState<SamanRefCategory | 'all'>('all');
  const [balanceStatus, setBalanceStatus] = useState<'all' | 'balanced' | 'error'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [includeAllPeriods, setIncludeAllPeriods] = useState(false);
  const [includeTemporary, setIncludeTemporary] = useState(false);
  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);

  const [detailLoading, setDetailLoading] = useState(false);
  const [selectedDoc, setSelectedDoc] = useState<SamanLedgerDocumentDetail | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const [toggleTarget, setToggleTarget] = useState<{ sanadCode: string; nextDisabled: boolean } | null>(null);
  const [toggleReason, setToggleReason] = useState('');
  const [togglingStatus, setTogglingStatus] = useState(false);

  const [resyncModalOpen, setResyncModalOpen] = useState(false);
  const [resyncTargetCategory, setResyncTargetCategory] = useState<SamanRefCategory>('payroll');
  const [resyncingCategory, setResyncingCategory] = useState(false);

  // Reset to page 1 whenever filters or scope change
  useEffect(() => {
    setPage(1);
  }, [activeBranchId, activePeriodId, includeAllPeriods, includeTemporary, activeFilter, refCategory, balanceStatus, dateFrom, dateTo, search, pageSize]);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSamanLedgerDocuments(
        {
          periodId: activePeriodId,
          includeAllPeriods,
          includeTemporary,
          activeFilter,
          refCategory,
          balanceStatus,
          dateFrom: dateFrom.trim() || undefined,
          dateTo: dateTo.trim() || undefined,
          search: search.trim() || undefined,
          page,
          pageSize,
        },
        activeBranchId
      );
      setData(res);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت گزارش اسناد حسابداری سامان.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, includeAllPeriods, includeTemporary, activeFilter, refCategory, balanceStatus, dateFrom, dateTo, search, page, pageSize, feedback]);

  useEffect(() => {
    void loadDocuments();
  }, [loadDocuments]);

  const handleOpenDocument = async (sanadCode: string) => {
    setModalOpen(true);
    setDetailLoading(true);
    setSelectedDoc(null);
    try {
      const detail = await fetchSamanLedgerDocumentDetail(
        sanadCode,
        activePeriodId,
        activeBranchId,
        includeAllPeriods
      );
      setSelectedDoc(detail);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری ردیف‌های سند.');
      setModalOpen(false);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleConfirmToggleDocument = async () => {
    if (!toggleTarget) return;
    setTogglingStatus(true);
    try {
      await setSamanDocumentDisabledApi({
        sanadCode: toggleTarget.sanadCode,
        disabled: toggleTarget.nextDisabled,
        reason: toggleTarget.nextDisabled ? toggleReason.trim() : '',
        periodId: activePeriodId,
        includeAllPeriods,
        branchId: activeBranchId,
      });
      feedback.success(
        toggleTarget.nextDisabled
          ? `سند شماره ${toPersianDigits(toggleTarget.sanadCode)} غیرفعال شد و از محاسبات گزارش‌ها کنار گذاشته شد.`
          : `سند شماره ${toPersianDigits(toggleTarget.sanadCode)} مجدداً فعال شد.`
      );
      const changedCode = toggleTarget.sanadCode;
      setToggleTarget(null);
      setToggleReason('');
      await loadDocuments();
      if (modalOpen && selectedDoc?.sanadCode === changedCode) {
        const refreshed = await fetchSamanLedgerDocumentDetail(
          changedCode,
          activePeriodId,
          activeBranchId,
          includeAllPeriods
        );
        setSelectedDoc(refreshed);
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تغییر وضعیت سند.');
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleExportCsv = () => {
    const docs = data?.documents || [];
    if (docs.length === 0) {
      feedback.warning('سندی برای خروجی وجود ندارد.');
      return;
    }
    downloadCsv(
      `saman-documents-${activeBranchId}-${activePeriodId || 'all'}.csv`,
      ['شماره سند', 'وضعیت سند', 'تاریخ سند', 'دسته‌بندی مرجع', 'مرجع خام', 'تعداد ردیف', 'جمع بدهکار (ریال)', 'جمع بستانکار (ریال)', 'وضعیت تراز', 'اختلاف (ریال)'],
      docs.map((d) => [
        d.sanadCode,
        d.statusLabelFa,
        d.docDateJalali || d.docDateRaw || '',
        d.refCategoryLabelFa,
        d.refRaw || '',
        d.lineCount,
        d.totalDebitRial,
        d.totalCreditRial,
        d.balanceLabelFa,
        d.diffRial,
      ])
    );
  };

  const counts = data?.counts;
  const docs = data?.documents || [];
  const pagination = data?.pagination;
  const currentPage = pagination?.page ?? page;
  const totalPages = pagination?.totalPages ?? 1;
  const totalFiltered = pagination?.totalFiltered ?? docs.length;
  const rangeStart = totalFiltered === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const rangeEnd = Math.min(totalFiltered, currentPage * pageSize);
  const sampleUnmappedRefs = data?.diagnostics?.sampleUnmappedRefs || [];

  return (
    <div className="space-y-4">
      <KpiStrip
        items={[
          {
            label: 'اسناد دائم فعال',
            value: toPersianDigits(String(counts?.totalPermanent ?? 0)),
            sublabel: [
              counts?.disabledCount ? `${toPersianDigits(String(counts.disabledCount))} غیرفعال` : null,
              counts?.temporaryHiddenCount ? `${toPersianDigits(String(counts.temporaryHiddenCount))} موقت مخفی` : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'فقط اسناد دائم فعال',
            tone: 'info',
          },
          {
            label: 'اسناد تراز',
            value: toPersianDigits(String(counts?.balancedCount ?? 0)),
            tone: 'success',
          },
          {
            label: 'اسناد دارای خطای تراز',
            value: toPersianDigits(String(counts?.unbalancedCount ?? 0)),
            tone: (counts?.unbalancedCount || 0) > 0 ? 'danger' : 'default',
          },
          {
            label: 'جمع بدهکار فیلترشده',
            value: formatRial(data?.totals.totalDebitRial ?? 0),
            sublabel: `بستانکار: ${formatRial(data?.totals.totalCreditRial ?? 0)}`,
            tone: 'default',
            isAmount: true,
          },
        ]}
      />

      {/* Category Breakdown Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
              گزارش همه اسناد دائم و تفکیک بر اساس تنظیمات نگاشت (ref)
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              در تب «همه اسناد دائم» تمامی اسناد دائم بدون محدودیت مرجع نمایش داده می‌شوند · اسناد بدون مرجع به‌صورت خودکار در «سند عمومی» قرار می‌گیرند · برای مشاهده ردیف‌های سند کلیک کنید.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenMappingSettings && (
              <ErpButton variant="secondary" size="sm" onClick={onOpenMappingSettings}>
                <SlidersHorizontal className="w-3.5 h-3.5" />
                تنظیمات نگاشت اسناد
              </ErpButton>
            )}
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setIncludeTemporary(false)}
                className={`px-2.5 py-1.5 transition-colors cursor-pointer ${
                  !includeTemporary
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                فقط دائم
              </button>
              <button
                type="button"
                onClick={() => setIncludeTemporary(true)}
                className={`px-2.5 py-1.5 transition-colors cursor-pointer ${
                  includeTemporary
                    ? 'bg-amber-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                دائم + موقت
              </button>
            </div>
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px] font-bold">
              {(
                [
                  { id: 'all', label: 'همه' },
                  { id: 'active', label: 'فعال' },
                  { id: 'disabled', label: `غیرفعال (${toPersianDigits(String(counts?.disabledCount ?? 0))})` },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setActiveFilter(opt.id)}
                  className={`px-2.5 py-1.5 transition-colors cursor-pointer ${
                    activeFilter === opt.id
                      ? opt.id === 'disabled'
                        ? 'bg-rose-600 text-white'
                        : 'bg-emerald-600 text-white'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setIncludeAllPeriods(false)}
                className={`px-2.5 py-1.5 transition-colors cursor-pointer ${
                  !includeAllPeriods
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                فقط دوره فعال
              </button>
              <button
                type="button"
                onClick={() => setIncludeAllPeriods(true)}
                className={`px-2.5 py-1.5 transition-colors cursor-pointer ${
                  includeAllPeriods
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                همه دوره‌های شعبه
              </button>
            </div>
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => {
                setResyncTargetCategory(refCategory !== 'all' ? refCategory : 'payroll');
                setResyncModalOpen(true);
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {refCategory !== 'all'
                ? `فراخوانی مجدد ${SAMAN_REF_CATEGORY_META[refCategory].shortFa}`
                : 'فراخوانی مجدد بر اساس نوع سند'}
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={handleExportCsv}>
              <Download className="w-3.5 h-3.5" />
              خروجی CSV
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={() => void loadDocuments()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        {data?.diagnostics?.hintFa && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50/80 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>{data.diagnostics.hintFa}</span>
            </div>
            <div className="flex items-center gap-1.5">
              {!includeTemporary && (data.diagnostics.temporaryByCategory?.sale || 0) > 0 && (
                <ErpButton variant="primary" size="sm" onClick={() => setIncludeTemporary(true)}>
                  نمایش اسناد موقت ({toPersianDigits(String(data.diagnostics.temporaryByCategory?.sale || 0))} فروش)
                </ErpButton>
              )}
              {!includeAllPeriods && (data.diagnostics.otherPeriodsCount || 0) > 0 && (
                <ErpButton variant="primary" size="sm" onClick={() => setIncludeAllPeriods(true)}>
                  نمایش همه دوره‌ها ({toPersianDigits(String(data.diagnostics.otherPeriodsCount))} سند)
                </ErpButton>
              )}
            </div>
          </div>
        )}

        {sampleUnmappedRefs.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-[11px] text-slate-600 dark:text-slate-300">
            <div>
              نمونه مقادیر <span className="font-mono font-bold">sanad.ref</span> نگاشت‌نشده (در دسته «سند عمومی»):{' '}
              <span className="font-mono" dir="ltr">
                {sampleUnmappedRefs.join(' , ')}
              </span>
            </div>
            {onOpenMappingSettings && (
              <button
                type="button"
                onClick={onOpenMappingSettings}
                className="text-emerald-700 dark:text-emerald-400 font-bold hover:underline cursor-pointer shrink-0"
              >
                نگاشت دسته‌ای این مراجع ←
              </button>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-1.5">
          {REF_CATEGORIES.map((cat) => {
            const countVal =
              cat.id === 'all' ? counts?.totalPermanent ?? 0 : counts?.byCategory?.[cat.id] ?? 0;
            const active = refCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setRefCategory(cat.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors flex items-center gap-1.5 cursor-pointer ${
                  active
                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                    : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <span>{cat.label}</span>
                {cat.hint && (
                  <span className={`text-[10px] font-mono ${active ? 'text-emerald-100' : 'text-slate-400'}`}>
                    ({cat.hint})
                  </span>
                )}
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] tabular-nums ${
                    active ? 'bg-white/20 text-white' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {toPersianDigits(String(countVal))}
                </span>
              </button>
            );
          })}
        </div>

        {/* Search & Date Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 pt-1">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجو بر اساس شماره سند، مرجع، تاریخ..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          <input
            type="text"
            dir="ltr"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            placeholder="از تاریخ (1405/01/01)"
            className="px-3 py-2 text-xs font-mono text-left rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
          <input
            type="text"
            dir="ltr"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            placeholder="تا تاریخ (1405/12/29)"
            className="px-3 py-2 text-xs font-mono text-left rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
          <select
            value={balanceStatus}
            onChange={(e) => setBalanceStatus(e.target.value as 'all' | 'balanced' | 'error')}
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            <option value="all">همه وضعیت‌های تراز</option>
            <option value="balanced">فقط اسناد تراز</option>
            <option value="error">فقط اسناد خطادار (عدم تراز)</option>
          </select>
        </div>
      </div>

      {/* Documents Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <th className="py-2.5 px-3 text-right font-black">شماره سند</th>
                <th className="py-2.5 px-3 text-right font-black">وضعیت</th>
                <th className="py-2.5 px-3 text-right font-black">تاریخ سند</th>
                <th className="py-2.5 px-3 text-right font-black">نوع مرجع</th>
                <th className="py-2.5 px-3 text-right font-black">مرجع (ref)</th>
                <th className="py-2.5 px-3 text-center font-black">ردیف‌ها</th>
                <th className="py-2.5 px-3 text-left font-black">جمع بدهکار (ریال)</th>
                <th className="py-2.5 px-3 text-left font-black">جمع بستانکار (ریال)</th>
                <th className="py-2.5 px-3 text-center font-black">وضعیت تراز</th>
                <th className="py-2.5 px-3 text-center font-black">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {loading && docs.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-400">
                    در حال بارگذاری اسناد حسابداری سامان...
                  </td>
                </tr>
              ) : docs.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-400">
                    سند دائمی با این فیلتر یافت نشد. پس از همگام‌سازی جداول خام از سرویس ویندوزی نسخه ۱.۴.۲، اسناد اینجا نمایش داده می‌شوند.
                  </td>
                </tr>
              ) : (
                docs.map((doc) => (
                  <tr
                    key={doc.sanadCode}
                    onClick={() => void handleOpenDocument(doc.sanadCode)}
                    className={`cursor-pointer transition-colors ${
                      doc.isDisabled
                        ? 'bg-rose-50/40 dark:bg-rose-950/15 opacity-75 hover:bg-rose-50/70 dark:hover:bg-rose-950/25'
                        : 'hover:bg-emerald-50/50 dark:hover:bg-emerald-950/20'
                    }`}
                  >
                    <td className="py-2.5 px-3 font-mono font-black text-slate-900 dark:text-slate-100">
                      <span className={doc.isDisabled ? 'line-through text-rose-700 dark:text-rose-300' : ''}>
                        {toPersianDigits(doc.sanadCode)}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                            doc.isDisabled
                              ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35'
                              : doc.isTemporary
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                              : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                          }`}
                        >
                          {doc.isDisabled ? 'غیرفعال' : doc.statusLabelFa}
                        </span>
                      </div>
                      {doc.isDisabled && doc.disabledReason && (
                        <div className="text-[10px] text-rose-600 dark:text-rose-400 mt-0.5 truncate max-w-[140px]" title={doc.disabledReason}>
                          {doc.disabledReason}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300">
                      {doc.docDateJalali ? toPersianDigits(doc.docDateJalali) : doc.docDateRaw || '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                          CATEGORY_BADGE_CLASS[doc.refCategory]
                        }`}
                      >
                        {doc.refCategoryLabelFa}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-200">
                      {doc.refRaw ? toPersianDigits(doc.refRaw) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-center tabular-nums text-slate-600 dark:text-slate-300">
                      {toPersianDigits(String(doc.lineCount))}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums text-slate-800 dark:text-slate-100">
                      {formatRial(doc.totalDebitRial)}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums text-slate-800 dark:text-slate-100">
                      {formatRial(doc.totalCreditRial)}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      {doc.isBalanced ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                          <CheckCircle2 className="w-3 h-3" />
                          تراز
                        </span>
                      ) : (
                        <span
                          title={`اختلاف: ${formatRial(doc.diffRial)} ریال`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/35"
                        >
                          <XCircle className="w-3 h-3" />
                          خطا ({formatRial(Math.abs(doc.diffRial))})
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleOpenDocument(doc.sanadCode);
                          }}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-500/10 cursor-pointer"
                          title="مشاهده ردیف‌های سند"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        {canManageDisabled && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setToggleReason('');
                              setToggleTarget({ sanadCode: doc.sanadCode, nextDisabled: !doc.isDisabled });
                            }}
                            className={`p-1.5 rounded-lg cursor-pointer ${
                              doc.isDisabled
                                ? 'text-emerald-600 hover:bg-emerald-500/10'
                                : 'text-rose-600 hover:bg-rose-500/10'
                            }`}
                            title={doc.isDisabled ? 'فعال‌سازی مجدد سند' : 'غیرفعال کردن سند'}
                          >
                            {doc.isDisabled ? <RotateCcw className="w-4 h-4" /> : <Ban className="w-4 h-4" />}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="text-slate-600 dark:text-slate-400">
            نمایش{' '}
            <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
              {toPersianDigits(String(rangeStart))} تا {toPersianDigits(String(rangeEnd))}
            </strong>{' '}
            از{' '}
            <strong className="text-slate-900 dark:text-slate-100 tabular-nums">
              {toPersianDigits(String(totalFiltered))}
            </strong>{' '}
            سند
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>تعداد در صفحه:</span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value) || 100)}
                className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-800 dark:text-slate-100"
              >
                {[50, 100, 200, 500].map((sz) => (
                  <option key={sz} value={sz}>
                    {toPersianDigits(String(sz))}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={loading || currentPage <= 1}
                onClick={() => setPage(1)}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              >
                اول
              </button>
              <button
                type="button"
                disabled={loading || currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              >
                قبلی
              </button>
              <span className="px-2.5 py-1 font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                صفحه {toPersianDigits(String(currentPage))} از {toPersianDigits(String(totalPages))}
              </span>
              <button
                type="button"
                disabled={loading || currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              >
                بعدی
              </button>
              <button
                type="button"
                disabled={loading || currentPage >= totalPages}
                onClick={() => setPage(totalPages)}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              >
                آخر
              </button>
            </div>
          </div>
        </div>
      </div>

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
            ? `${selectedDoc.refCategoryLabelFa}${selectedDoc.refRaw ? ` (${toPersianDigits(selectedDoc.refRaw)})` : ''} · تاریخ ${
                selectedDoc.docDateJalali ? toPersianDigits(selectedDoc.docDateJalali) : selectedDoc.docDateRaw || '—'
              }`
            : ''
        }
        icon={<FileText className="w-5 h-5" />}
        maxWidthClass="max-w-5xl"
      >
        {detailLoading ? (
          <div className="py-12 text-center text-xs text-slate-400">در حال بارگذاری ردیف‌های سند...</div>
        ) : !selectedDoc ? (
          <div className="py-12 text-center text-xs text-rose-500">اطلاعات سند یافت نشد.</div>
        ) : (
          <div className="space-y-4 text-xs">
            {/* Top Header Info */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">شماره سند (sanad.code)</div>
                <div className="font-mono font-black text-sm mt-0.5 text-slate-900 dark:text-slate-100">
                  {toPersianDigits(selectedDoc.sanadCode)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">وضعیت سند</div>
                <div
                  className={`font-black mt-0.5 ${
                    selectedDoc.isDisabled
                      ? 'text-rose-700 dark:text-rose-300'
                      : 'text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {selectedDoc.isDisabled ? 'غیرفعال (خارج از گزارش‌ها)' : selectedDoc.statusLabelFa}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">تاریخ سند (اولین radif)</div>
                <div className="font-mono font-black mt-0.5 text-slate-900 dark:text-slate-100">
                  {selectedDoc.docDateJalali ? toPersianDigits(selectedDoc.docDateJalali) : selectedDoc.docDateRaw || '—'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">مرجع (sanad.ref)</div>
                <div className="font-bold mt-0.5 flex items-center gap-1.5 flex-wrap">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] border ${
                      CATEGORY_BADGE_CLASS[selectedDoc.refCategory]
                    }`}
                  >
                    {SAMAN_REF_CATEGORY_META[selectedDoc.refCategory].labelFa}
                  </span>
                  <span className="font-mono text-slate-700 dark:text-slate-200">
                    {selectedDoc.refRaw ? toPersianDigits(selectedDoc.refRaw) : '—'}
                  </span>
                </div>
              </div>
              <div
                className={`p-3 rounded-xl border ${
                  selectedDoc.isBalanced
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
                    : 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60'
                }`}
              >
                <div className="text-[10px] text-slate-500">وضعیت تراز سند</div>
                <div
                  className={`font-black mt-0.5 flex items-center gap-1 ${
                    selectedDoc.isBalanced
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {selectedDoc.isBalanced ? (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      تراز
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5" />
                      خطا (اختلاف {formatRial(Math.abs(selectedDoc.diffRial))} ریال)
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
              <div className="text-[11px] text-slate-600 dark:text-slate-300">
                {selectedDoc.isDisabled
                  ? `این سند غیرفعال است${selectedDoc.disabledBy ? ` (توسط ${selectedDoc.disabledBy})` : ''}${selectedDoc.disabledReason ? ` · علت: ${selectedDoc.disabledReason}` : ''}`
                  : 'این سند در وضعیت فعال است و در گزارش‌های مالی و قیمت‌گذاری محاسبه می‌شود.'}
              </div>
              {canManageDisabled && (
                <ErpButton
                  size="sm"
                  variant={selectedDoc.isDisabled ? 'primary' : 'danger'}
                  onClick={() => {
                    setToggleReason(selectedDoc.disabledReason || '');
                    setToggleTarget({ sanadCode: selectedDoc.sanadCode, nextDisabled: !selectedDoc.isDisabled });
                  }}
                >
                  {selectedDoc.isDisabled ? (
                    <>
                      <RotateCcw className="w-3.5 h-3.5" />
                      فعال‌سازی مجدد سند
                    </>
                  ) : (
                    <>
                      <Ban className="w-3.5 h-3.5" />
                      غیرفعال کردن این سند
                    </>
                  )}
                </ErpButton>
              )}
            </div>

            {/* Bottom Lines Table (radif) */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="overflow-x-auto max-h-[55vh]">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="py-2 px-2.5 text-center font-black">#</th>
                      <th className="py-2 px-2.5 text-right font-black">کد حساب (radif.id)</th>
                      <th className="py-2 px-2.5 text-right font-black">عنوان حساب (tafsili)</th>
                      <th className="py-2 px-2.5 text-right font-black">شرح (sharh)</th>
                      <th className="py-2 px-2.5 text-center font-black">مقدار</th>
                      <th className="py-2 px-2.5 text-center font-black">واحد (خام)</th>
                      <th className="py-2 px-2.5 text-left font-black">بدهکار (ریال)</th>
                      <th className="py-2 px-2.5 text-left font-black">بستانکار (ریال)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {selectedDoc.lines.map((line, idx) => (
                      <tr key={line.radifSerial || idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2 px-2.5 text-center font-mono text-slate-400">
                          {toPersianDigits(String(idx + 1))}
                        </td>
                        <td className="py-2 px-2.5 font-mono text-slate-700 dark:text-slate-300">
                          <div>{line.radifId ? toPersianDigits(line.radifId) : '—'}</div>
                          {(line.kolCode || line.moinCode) && (
                            <div className="text-[10px] text-slate-400">
                              کل {toPersianDigits(line.kolCode || '—')} / معین {toPersianDigits(line.moinCode || '—')}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2.5 font-bold text-slate-900 dark:text-slate-100">
                          {line.accountTitle}
                        </td>
                        <td className="py-2 px-2.5 text-slate-700 dark:text-slate-300 max-w-xs">
                          {line.sharh || '—'}
                        </td>
                        <td className="py-2 px-2.5 text-center font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {line.qtyCount !== null && line.qtyCount !== undefined
                            ? toPersianDigits(String(line.qtyCount))
                            : '—'}
                        </td>
                        <td className="py-2 px-2.5 text-center font-mono text-slate-600 dark:text-slate-400">
                          {line.unitRaw ? toPersianDigits(line.unitRaw) : '—'}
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
                      <td colSpan={6} className="py-2.5 px-3 text-right text-slate-800 dark:text-slate-100">
                        جمع سند ({toPersianDigits(String(selectedDoc.lines.length))} ردیف) —{' '}
                        <span
                          className={
                            selectedDoc.isBalanced
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-rose-700 dark:text-rose-300'
                          }
                        >
                          وضعیت: {selectedDoc.balanceLabelFa}
                          {!selectedDoc.isBalanced
                            ? ` (اختلاف: ${formatRial(Math.abs(selectedDoc.diffRial))} ریال)`
                            : ''}
                        </span>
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

      {/* Deactivate / Reactivate Permanent Document Modal */}
      <UnifiedModal
        open={Boolean(toggleTarget)}
        onClose={() => {
          if (!togglingStatus) setToggleTarget(null);
        }}
        title={
          toggleTarget?.nextDisabled
            ? `غیرفعال کردن سند دائم شماره ${toPersianDigits(toggleTarget.sanadCode)}`
            : `فعال‌سازی مجدد سند شماره ${toPersianDigits(toggleTarget?.sanadCode || '')}`
        }
        subtitle={
          toggleTarget?.nextDisabled
            ? 'سند غیرفعال‌شده از گزارش‌های مالی و قیمت‌گذاری حذف می‌شود ولی اطلاعات خام آن پاک نمی‌شود و هر زمان قابل بازگشت است.'
            : 'با فعال‌سازی مجدد، این سند دوباره در گزارش‌های مالی و محاسبات لحاظ خواهد شد.'
        }
        icon={toggleTarget?.nextDisabled ? <Ban className="w-5 h-5" /> : <RotateCcw className="w-5 h-5" />}
        maxWidthClass="max-w-lg"
        footer={
          <div className="flex items-center justify-end gap-2">
            <ErpButton
              size="sm"
              variant="secondary"
              disabled={togglingStatus}
              onClick={() => setToggleTarget(null)}
            >
              انصراف
            </ErpButton>
            <ErpButton
              size="sm"
              variant={toggleTarget?.nextDisabled ? 'danger' : 'primary'}
              disabled={togglingStatus}
              onClick={() => void handleConfirmToggleDocument()}
            >
              {togglingStatus
                ? 'در حال اعمال...'
                : toggleTarget?.nextDisabled
                ? 'تایید و غیرفعال کردن سند'
                : 'تایید و فعال‌سازی مجدد'}
            </ErpButton>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          {toggleTarget?.nextDisabled && (
            <div className="space-y-1.5">
              <label className="block font-bold text-slate-700 dark:text-slate-200">
                علت غیرفعال کردن سند (اختیاری)
              </label>
              <input
                type="text"
                value={toggleReason}
                onChange={(e) => setToggleReason(e.target.value)}
                placeholder="مثلاً: سند تکراری، اصلاحی یا خارج از گزارش مدیریتی..."
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>
          )}
          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-300">
            وضعیت غیرفعال در جدول جداگانه ذخیره می‌شود و با همگام‌سازی‌های بعدی سرویس ویندوزی پاک یا بازنویسی نخواهد شد.
          </div>
        </div>
      </UnifiedModal>

      {/* Selective Re-fetch by Document Category Modal */}
      <UnifiedModal
        open={resyncModalOpen}
        onClose={() => !resyncingCategory && setResyncModalOpen(false)}
        title="فراخوانی مجدد اسناد بر اساس نوع سند"
        subtitle="پاکسازی و دریافت مجدد فقط دسته انتخاب‌شده بدون تغییر سایر اسناد"
        icon={<RotateCcw className="w-5 h-5" />}
        maxWidthClass="max-w-lg"
        footer={
          <div className="flex items-center justify-end gap-2">
            <ErpButton
              variant="secondary"
              size="sm"
              disabled={resyncingCategory}
              onClick={() => setResyncModalOpen(false)}
            >
              انصراف
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              disabled={resyncingCategory}
              onClick={async () => {
                setResyncingCategory(true);
                try {
                  const res = await resyncSamanCategoryApi(
                    {
                      category: resyncTargetCategory,
                      periodId: activePeriodId,
                      includeAllPeriods,
                    },
                    activeBranchId
                  );
                  setResyncModalOpen(false);
                  if (res.queuedAgentsCount > 0) {
                    feedback.success(
                      `دسته «${res.categoryLabelFa}»: ${toPersianDigits(String(res.deletedSanadCount))} سند قبلی پاکسازی و فرمان بازخوانی روی ${toPersianDigits(String(res.queuedAgentsCount))} سرویس ویندوزی ثبت شد.`
                    );
                  } else {
                    feedback.warning(
                      `دسته «${res.categoryLabelFa}»: ${toPersianDigits(String(res.deletedSanadCount))} سند قبلی پاکسازی شد، اما سرویس ویندوزی فعال و تأییدشده‌ای برای این دوره یافت نشد.`
                    );
                  }
                  await loadDocuments();
                } catch (err: any) {
                  feedback.error(err?.message || 'خطا در ثبت فرمان فراخوانی مجدد نوع سند.');
                } finally {
                  setResyncingCategory(false);
                }
              }}
            >
              <RotateCcw className={`w-3.5 h-3.5 ${resyncingCategory ? 'animate-spin' : ''}`} />
              {resyncingCategory ? 'در حال ثبت فرمان...' : 'تأیید و فراخوانی مجدد'}
            </ErpButton>
          </div>
        }
      >
        <div className="space-y-3 text-xs leading-6">
          <div className="space-y-1.5">
            <label className="block font-bold text-slate-700 dark:text-slate-200">
              نوع سند موردنظر برای فراخوانی مجدد از سامان
            </label>
            <select
              value={resyncTargetCategory}
              onChange={(e) => setResyncTargetCategory(e.target.value as SamanRefCategory)}
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-slate-100"
            >
              {REF_CATEGORIES.filter((c) => c.id !== 'all').map((cat) => {
                const cVal = counts?.byCategory?.[cat.id as SamanRefCategory] ?? 0;
                return (
                  <option key={cat.id} value={cat.id}>
                    {cat.label} ({toPersianDigits(String(cVal))} سند فعلی)
                  </option>
                );
              })}
            </select>
          </div>
          <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200 text-[11px]">
            با تأیید این عملیات، فقط اسناد دسته <strong>«{SAMAN_REF_CATEGORY_META[resyncTargetCategory].labelFa}»</strong> پاکسازی و مجدداً از فایل سامان دریافت می‌شوند. سایر دسته‌ها، نگاشت‌ها، وضعیت اسناد غیرفعال، تاریخچه قیمت‌ها و نقطه همگام‌سازی افزایشی دست‌نخورده باقی می‌مانند.
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};

export default SamanDocumentsReportPanel;
