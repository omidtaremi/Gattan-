/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Customer Mobile Phone Directory, Multi-Channel Report, Bulk SMS Sender & Excel Exporter
 * (Tab 'phone_directory' inside CustomerManagement).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  FileSpreadsheet,
  Filter,
  MessageSquareText,
  Phone,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import type { AppDatabase } from '../types';
import {
  ALL_CUSTOMER_PHONE_CHANNELS,
  CUSTOMER_PHONE_CHANNEL_LABELS_FA,
  aggregateCustomerPhoneDirectory,
  computeSmsPartsInfo,
  normalizeJalaliDateKey,
  toEnglishDigits,
  type CustomerPhoneChannel,
  type CustomerPhoneDirectoryEntry,
  type CustomerPhoneDirectoryResponse,
} from '../shared/customerPhoneDirectory';
import {
  fetchCustomerPhoneDirectoryAdmin,
  runSmsCampaignAdmin,
} from '../services/onlineStoreService';
import { formatWithCommas, matchPersianString, toPersianDigits } from '../utils/persianUtils';
import { ErpButton } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';

interface CustomerPhoneDirectoryPanelProps {
  db: AppDatabase;
  activePeriodId: string;
}

const CHANNEL_BADGE_STYLE: Record<CustomerPhoneChannel, string> = {
  customer_master:
    'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  erp_pos:
    'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-500/30',
  sepidar_invoice:
    'bg-cyan-50 text-cyan-800 border-cyan-200 dark:bg-cyan-950/40 dark:text-cyan-300 dark:border-cyan-500/30',
  sepidar_walkin:
    'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-500/30',
  online_store:
    'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-500/30',
  production_order:
    'bg-fuchsia-50 text-fuchsia-800 border-fuchsia-200 dark:bg-fuchsia-950/40 dark:text-fuchsia-300 dark:border-fuchsia-500/30',
};

const PAGE_SIZE = 50;

function formatRialInput(raw: string): string {
  const digits = toEnglishDigits(raw).replace(/\D/g, '');
  if (!digits) return '';
  return Number(digits).toLocaleString('en-US');
}

function parseRialInput(raw: string): number {
  const digits = toEnglishDigits(raw).replace(/\D/g, '');
  return digits ? Number(digits) : 0;
}

export default function CustomerPhoneDirectoryPanel({
  db,
  activePeriodId,
}: CustomerPhoneDirectoryPanelProps) {
  const toast = useErpFeedback();

  // Default: ALL fiscal periods ('all'), with option to narrow to active or any period
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>('all');
  const [directory, setDirectory] = useState<CustomerPhoneDirectoryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [channelFilter, setChannelFilter] = useState<'all' | CustomerPhoneChannel>('all');
  const [walkInOnly, setWalkInOnly] = useState<boolean>(false);
  const [excludeOptOutInView, setExcludeOptOutInView] = useState<boolean>(false);
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [minInvoices, setMinInvoices] = useState<string>('');
  const [minPurchaseRialStr, setMinPurchaseRialStr] = useState<string>('');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);

  // Selection for targeted bulk SMS / export
  const [selectedMobiles, setSelectedMobiles] = useState<Set<string>>(() => new Set());

  // Bulk SMS modal
  const [smsModalOpen, setSmsModalOpen] = useState<boolean>(false);
  const [smsTitle, setSmsTitle] = useState<string>('');
  const [smsBody, setSmsBody] = useState<string>('');
  const [smsExcludeOptOut, setSmsExcludeOptOut] = useState<boolean>(true);
  const [sendingSms, setSendingSms] = useState<boolean>(false);
  const [lastSmsSummary, setLastSmsSummary] = useState<{
    title: string;
    targetCount: number;
    sentCount: number;
    failedCount: number;
    skippedCount: number;
    status: string;
  } | null>(null);

  const buildLocalFallbackDirectory = useCallback(
    (periodId: string): CustomerPhoneDirectoryResponse => {
      const period = periodId !== 'all' ? (db.periods || []).find((p) => p.id === periodId) : undefined;
      return aggregateCustomerPhoneDirectory({
        customers: db.customers || [],
        productionOrders: db.customerProductionOrders || [],
        periodId,
        periodStartJalali: period?.startDate || null,
        periodEndJalali: period?.endDate || null,
      });
    },
    [db.customers, db.customerProductionOrders, db.periods]
  );

  const loadDirectory = useCallback(
    async (periodId: string) => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await fetchCustomerPhoneDirectoryAdmin(periodId);
        if (res && Array.isArray(res.entries) && res.entries.length > 0) {
          setDirectory(res);
        } else {
          // Fallback to client-side aggregation if server returned empty in local preview mode
          const localRes = buildLocalFallbackDirectory(periodId);
          setDirectory(localRes.entries.length > 0 ? localRes : res);
        }
      } catch (err: any) {
        const localRes = buildLocalFallbackDirectory(periodId);
        if (localRes.entries.length > 0) {
          setDirectory(localRes);
        } else {
          setLoadError(err?.message || 'خطا در دریافت گزارش بانک شماره‌های مشتریان');
        }
      } finally {
        setLoading(false);
      }
    },
    [buildLocalFallbackDirectory]
  );

  useEffect(() => {
    void loadDirectory(selectedPeriodId);
  }, [selectedPeriodId, loadDirectory]);

  const entries = directory?.entries || [];

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim();
    const normFrom = normalizeJalaliDateKey(dateFrom);
    const normTo = normalizeJalaliDateKey(dateTo);
    const minInvNum = Number(toEnglishDigits(minInvoices).replace(/\D/g, '')) || 0;
    const minPurchNum = parseRialInput(minPurchaseRialStr);

    return entries.filter((row) => {
      if (channelFilter !== 'all' && !row.channels.includes(channelFilter)) return false;
      if (walkInOnly && row.hasCustomerProfile) return false;
      if (excludeOptOutInView && row.smsOptOut) return false;
      if (minInvNum > 0 && row.invoiceCount < minInvNum) return false;
      if (minPurchNum > 0 && row.totalPurchaseRial < minPurchNum) return false;
      if (normFrom && (!row.lastActivityDate || row.lastActivityDate < normFrom)) return false;
      if (normTo && (!row.lastActivityDate || row.lastActivityDate > normTo)) return false;

      if (q) {
        const qEn = toEnglishDigits(q).replace(/\s+/g, '');
        const matchMobile = row.mobile.includes(qEn);
        const matchName = matchPersianString(row.name, q);
        const matchCode = row.customerCode ? matchPersianString(row.customerCode, q) : false;
        if (!matchMobile && !matchName && !matchCode) return false;
      }
      return true;
    });
  }, [
    entries,
    searchQuery,
    channelFilter,
    walkInOnly,
    excludeOptOutInView,
    dateFrom,
    dateTo,
    minInvoices,
    minPurchaseRialStr,
  ]);

  useEffect(() => {
    setPage(1);
  }, [
    searchQuery,
    channelFilter,
    walkInOnly,
    excludeOptOutInView,
    dateFrom,
    dateTo,
    minInvoices,
    minPurchaseRialStr,
    selectedPeriodId,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedEntries = useMemo(
    () => filteredEntries.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
    [filteredEntries, safePage]
  );

  // Determine active target list for Export / Bulk SMS:
  // If user checked specific rows, use those; otherwise use all filtered rows!
  const targetEntries = useMemo<CustomerPhoneDirectoryEntry[]>(() => {
    if (selectedMobiles.size === 0) return filteredEntries;
    return filteredEntries.filter((e) => selectedMobiles.has(e.mobile));
  }, [filteredEntries, selectedMobiles]);

  const smsEligibleTargets = useMemo(() => {
    return smsExcludeOptOut ? targetEntries.filter((e) => !e.smsOptOut) : targetEntries;
  }, [targetEntries, smsExcludeOptOut]);

  const smsExcludedOptOutCount = useMemo(() => {
    if (!smsExcludeOptOut) return 0;
    return targetEntries.filter((e) => e.smsOptOut).length;
  }, [targetEntries, smsExcludeOptOut]);

  const allPageSelected =
    pagedEntries.length > 0 && pagedEntries.every((r) => selectedMobiles.has(r.mobile));
  const allFilteredSelected =
    filteredEntries.length > 0 && filteredEntries.every((r) => selectedMobiles.has(r.mobile));

  const toggleOne = (mobile: string) => {
    setSelectedMobiles((prev) => {
      const next = new Set(prev);
      if (next.has(mobile)) next.delete(mobile);
      else next.add(mobile);
      return next;
    });
  };

  const togglePage = () => {
    setSelectedMobiles((prev) => {
      const next = new Set(prev);
      if (allPageSelected) {
        for (const r of pagedEntries) next.delete(r.mobile);
      } else {
        for (const r of pagedEntries) next.add(r.mobile);
      }
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelectedMobiles(new Set(filteredEntries.map((r) => r.mobile)));
  };

  const clearSelection = () => {
    setSelectedMobiles(new Set());
  };

  // KPI metrics (computed cleanly on current dataset)
  const kpi = useMemo(() => {
    const posAndSepidarSet = new Set<string>();
    const onlineAndProdSet = new Set<string>();
    let sepidarWalkInCount = 0;
    let eligibleCount = 0;

    for (const r of entries) {
      if (!r.smsOptOut) eligibleCount++;
      if (r.channels.includes('erp_pos') || r.channels.includes('sepidar_invoice') || r.channels.includes('sepidar_walkin')) {
        posAndSepidarSet.add(r.mobile);
      }
      if (r.channels.includes('online_store') || r.channels.includes('production_order')) {
        onlineAndProdSet.add(r.mobile);
      }
      if (r.channels.includes('sepidar_walkin')) {
        sepidarWalkInCount++;
      }
    }

    return {
      totalUnique: entries.length,
      eligibleCount,
      optedOutCount: entries.length - eligibleCount,
      posAndSepidarCount: posAndSepidarSet.size,
      sepidarWalkInCount,
      onlineAndProdCount: onlineAndProdSet.size,
      targetCount: targetEntries.length,
    };
  }, [entries, targetEntries.length]);

  const channelCounts = useMemo(() => {
    const counts: Record<CustomerPhoneChannel, number> = {
      customer_master: 0,
      erp_pos: 0,
      sepidar_invoice: 0,
      sepidar_walkin: 0,
      online_store: 0,
      production_order: 0,
    };
    for (const r of entries) {
      for (const ch of r.channels) counts[ch] += 1;
    }
    return counts;
  }, [entries]);

  // Export 1: Clean SMS-Panel-Ready Excel (strictly 1 column of text-formatted `09xxxxxxxxx` mobiles, zero headers)
  const handleExportSmsPanelExcel = () => {
    const rowsToExport = targetEntries.filter((e) => !e.smsOptOut);
    if (rowsToExport.length === 0) {
      toast.warning('هیچ شماره موبایل مجازی برای خروجی پنل پیامکی وجود ندارد.');
      return;
    }

    const aoa: string[][] = rowsToExport.map((r) => [r.mobile]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    // Force every cell to explicit string type so Excel never strips leading '0'
    for (let idx = 0; idx < rowsToExport.length; idx++) {
      const ref = XLSX.utils.encode_cell({ r: idx, c: 0 });
      if (ws[ref]) {
        ws[ref].t = 's';
        ws[ref].z = '@';
      }
    }
    ws['!cols'] = [{ wch: 16 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'SMS_Numbers');
    const dateStamp = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `sms-panel-mobiles-${rowsToExport.length}-${dateStamp}.xlsx`);
    toast.success(`فایل اکسل پنل پیامکی با ${toPersianDigits(rowsToExport.length)} شماره یکتا دانلود شد.`);
  };

  // Export 2: Full Professional Report Excel (2 sheets: full detailed report + SMS panel numbers)
  const handleExportFullExcel = () => {
    if (targetEntries.length === 0) {
      toast.warning('هیچ رکوردی برای خروجی اکسل وجود ندارد.');
      return;
    }

    const headers = [
      'ردیف',
      'شماره موبایل',
      'نام مشتری',
      'کد مشتری',
      'کانال‌ها',
      'نوع مشتری',
      'تعداد فاکتور/سفارش',
      'جمع خرید (ریال)',
      'تاریخ آخرین فعالیت',
      'وضعیت پیامک',
    ];

    const bodyRows = targetEntries.map((r, idx) => [
      idx + 1,
      r.mobile,
      r.name,
      r.customerCode || '—',
      r.channels.map((ch) => CUSTOMER_PHONE_CHANNEL_LABELS_FA[ch]).join('، '),
      r.hasCustomerProfile ? 'دارای پرونده' : 'متفرقه (ثبت‌شده در فاکتور)',
      r.invoiceCount,
      r.totalPurchaseRial,
      r.lastActivityDate || '—',
      r.smsOptOut ? 'لغو عضویت پیامکی' : 'مجاز برای ارسال',
    ]);

    const wsFull = XLSX.utils.aoa_to_sheet([headers, ...bodyRows]);
    // Ensure mobile column (col index 1) stays string so leading 0 is preserved
    for (let r = 1; r <= bodyRows.length; r++) {
      const cellRef = XLSX.utils.encode_cell({ r, c: 1 });
      if (wsFull[cellRef]) {
        wsFull[cellRef].t = 's';
        wsFull[cellRef].z = '@';
      }
    }
    wsFull['!cols'] = [
      { wch: 8 },
      { wch: 16 },
      { wch: 24 },
      { wch: 14 },
      { wch: 36 },
      { wch: 24 },
      { wch: 16 },
      { wch: 18 },
      { wch: 16 },
      { wch: 18 },
    ];
    wsFull['!views'] = [{ RTL: true }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, wsFull, 'گزارش کامل شماره‌ها');

    // Sheet 2: Direct clean numbers ready for SMS panels
    const smsRows = targetEntries.filter((e) => !e.smsOptOut).map((r) => [r.mobile]);
    if (smsRows.length > 0) {
      const wsSms = XLSX.utils.aoa_to_sheet(smsRows);
      for (let i = 0; i < smsRows.length; i++) {
        const ref = XLSX.utils.encode_cell({ r: i, c: 0 });
        if (wsSms[ref]) {
          wsSms[ref].t = 's';
          wsSms[ref].z = '@';
        }
      }
      wsSms['!cols'] = [{ wch: 16 }];
      XLSX.utils.book_append_sheet(wb, wsSms, 'شماره‌های پنل پیامکی');
    }

    const dateStamp = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `customer-mobiles-report-${targetEntries.length}-${dateStamp}.xlsx`);
    toast.success(`گزارش کامل اکسل (${toPersianDigits(targetEntries.length)} شماره یکتا) دانلود شد.`);
  };

  const handleCopyMobiles = async () => {
    const nums = targetEntries.filter((e) => !e.smsOptOut).map((e) => e.mobile);
    if (nums.length === 0) {
      toast.warning('هیچ شماره مجازی برای کپی وجود ندارد.');
      return;
    }
    try {
      await navigator.clipboard.writeText(nums.join('\n'));
      toast.success(`${toPersianDigits(nums.length)} شماره موبایل یکتا در حافظه کپی شد.`);
    } catch {
      toast.error('دسترسی به کلیپ‌بورد مسدود است؛ لطفاً از خروجی اکسل استفاده کنید.');
    }
  };

  const openSmsModal = () => {
    if (targetEntries.length === 0) {
      toast.warning('هیچ شماره‌ای برای ارسال پیامک گروهی در لیست فعلی وجود ندارد.');
      return;
    }
    const chLabel =
      channelFilter === 'all' ? 'همه کانال‌ها' : CUSTOMER_PHONE_CHANNEL_LABELS_FA[channelFilter];
    setSmsTitle((prev) => prev || `ارسال گروهی (${chLabel})`);
    setLastSmsSummary(null);
    setSmsModalOpen(true);
  };

  const handleSendBulkSms = async () => {
    if (!smsTitle.trim() || !smsBody.trim()) {
      toast.warning('عنوان کمپین و متن پیامک الزامی است.');
      return;
    }
    if (smsEligibleTargets.length === 0) {
      toast.warning('هیچ مخاطب مجازی برای ارسال پیامک باقی نمانده است.');
      return;
    }

    setSendingSms(true);
    try {
      const res = await runSmsCampaignAdmin({
        title: smsTitle.trim(),
        segment: 'custom_list',
        messageBody: smsBody.trim(),
        customRecipients: smsEligibleTargets.map((e) => ({
          mobile: e.mobile,
          name: e.name,
        })),
        excludeOptedOut: smsExcludeOptOut,
      });
      const cmp = res.campaign;
      setLastSmsSummary({
        title: cmp.title,
        targetCount: cmp.targetCount,
        sentCount: cmp.sentCount,
        failedCount: cmp.failedCount,
        skippedCount: cmp.skippedCount,
        status: cmp.status,
      });
      if (cmp.status === 'unconfigured') {
        toast.warning('پنل پیامک هنوز پیکربندی یا فعال نشده است (از تب «پنل مدیریت پیامک» تنظیمات را بررسی کنید).');
      } else if (cmp.sentCount > 0) {
        toast.success(
          `پیامک گروهی به ${toPersianDigits(cmp.sentCount)} از ${toPersianDigits(cmp.targetCount)} مخاطب ارسال شد.`
        );
      } else {
        toast.error('ارسال پیامک ناموفق بود؛ گزارش خطا را در تب «پنل مدیریت پیامک» بررسی کنید.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ارسال پیامک گروهی');
    } finally {
      setSendingSms(false);
    }
  };

  const smsParts = useMemo(() => computeSmsPartsInfo(smsBody), [smsBody]);

  const activePeriodObj = useMemo(
    () => (db.periods || []).find((p) => p.id === activePeriodId),
    [db.periods, activePeriodId]
  );

  return (
    <div className="space-y-5 font-sans text-right" dir="rtl">
      {/* 4 SUMMARY KPI CARDS */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 mb-1.5">
            <span className="truncate">کل موبایل‌های یکتا</span>
            <Phone className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
          <div dir="ltr" className="text-xl sm:text-2xl font-black text-slate-900 dark:text-slate-100 tabular-nums text-right">
            {toPersianDigits(formatWithCommas(kpi.totalUnique))}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 break-words">
            {toPersianDigits(formatWithCommas(kpi.eligibleCount))} مجاز پیامک
            {kpi.optedOutCount > 0 && ` · ${toPersianDigits(kpi.optedOutCount)} لغو عضویت`}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 mb-1.5">
            <span className="truncate">صندوق فروش و سپیدار</span>
            <Users className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" />
          </div>
          <div dir="ltr" className="text-xl sm:text-2xl font-black text-slate-900 dark:text-slate-100 tabular-nums text-right">
            {toPersianDigits(formatWithCommas(kpi.posAndSepidarCount))}
          </div>
          <div className="text-[11px] text-amber-700 dark:text-amber-300 mt-1 font-medium break-words">
            شامل {toPersianDigits(formatWithCommas(kpi.sepidarWalkInCount))} مشتری متفرقه سپیدار
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 mb-1.5">
            <span className="truncate">فروشگاه آنلاین و سفارش تولید</span>
            <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
          </div>
          <div dir="ltr" className="text-xl sm:text-2xl font-black text-slate-900 dark:text-slate-100 tabular-nums text-right">
            {toPersianDigits(formatWithCommas(kpi.onlineAndProdCount))}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 break-words">
            آنلاین: {toPersianDigits(formatWithCommas(channelCounts.online_store))} · تولیدی:{' '}
            {toPersianDigits(formatWithCommas(channelCounts.production_order))}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-500/30 rounded-2xl p-4 shadow-sm min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs text-emerald-700 dark:text-emerald-300 font-bold mb-1.5">
            <span className="truncate">
              {selectedMobiles.size > 0 ? 'مخاطبان انتخاب‌شده' : 'مخاطبان فیلتر فعلی'}
            </span>
            <MessageSquareText className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
          <div dir="ltr" className="text-xl sm:text-2xl font-black text-emerald-700 dark:text-emerald-300 tabular-nums text-right">
            {toPersianDigits(formatWithCommas(kpi.targetCount))}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 truncate">
            آماده ارسال پیامک یا خروجی اکسل
          </div>
        </div>
      </div>

      {/* MAIN CARD: FILTERS, ACTIONS & TABLE */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm p-4 sm:p-5 space-y-4">
        {/* TOP HEADER & ACTION BUTTONS */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Phone className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              <span>بانک یکپارچه شماره‌های موبایل مشتریان و ارسال گروهی</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              تجمیع خودکار و بدون تکرار تمامی موبایل‌های معتبر از پرونده مشتریان، فاکتورهای صندوق، فاکتورهای سپیدار (شامل مشتریان متفرقه)، فروشگاه آنلاین و سفارش‌های تولیدی.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <ErpButton
              size="sm"
              variant="primary"
              disabled={loading || targetEntries.length === 0}
              icon={<Send className="w-3.5 h-3.5" />}
              onClick={openSmsModal}
            >
              ارسال پیامک گروهی ({toPersianDigits(targetEntries.length)})
            </ErpButton>
            <ErpButton
              size="sm"
              variant="secondary"
              disabled={loading || targetEntries.length === 0}
              icon={<FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />}
              onClick={handleExportSmsPanelExcel}
            >
              اکسل پنل پیامکی
            </ErpButton>
            <ErpButton
              size="sm"
              variant="secondary"
              disabled={loading || targetEntries.length === 0}
              icon={<Download className="w-3.5 h-3.5" />}
              onClick={handleExportFullExcel}
            >
              اکسل گزارش کامل
            </ErpButton>
            <ErpButton
              size="sm"
              variant="ghost"
              disabled={loading || targetEntries.length === 0}
              icon={<Copy className="w-3.5 h-3.5" />}
              onClick={handleCopyMobiles}
            >
              کپی شماره‌ها
            </ErpButton>
            <ErpButton
              size="sm"
              variant="ghost"
              disabled={loading}
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onClick={() => void loadDirectory(selectedPeriodId)}
            >
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        {/* PRIMARY FILTER ROW */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Search */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجوی نام، موبایل یا کد مشتری..."
              className="w-full h-10 pr-9 pl-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500"
            />
          </div>

          {/* Fiscal Period Selector (Defaults to ALL periods) */}
          <select
            value={selectedPeriodId}
            onChange={(e) => {
              setSelectedPeriodId(e.target.value);
              clearSelection();
            }}
            className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
          >
            <option value="all">همه دوره‌های مالی (کل تاریخچه شعبه)</option>
            {activePeriodObj && (
              <option value={activePeriodObj.id}>
                فقط دوره فعال: {activePeriodObj.name}
              </option>
            )}
            {(db.periods || [])
              .filter((p) => p.id !== activePeriodId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  دوره مالی: {p.name}
                </option>
              ))}
          </select>

          {/* Walk-in & Opt-out quick switches */}
          <div className="flex items-center gap-3 px-3 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer select-none text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={walkInOnly}
                onChange={(e) => setWalkInOnly(e.target.checked)}
                className="w-3.5 h-3.5 rounded accent-emerald-600 cursor-pointer"
              />
              <span>فقط متفرقه (بدون پرونده)</span>
            </label>
          </div>

          {/* Advanced filter toggle + opt-out toggle */}
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 cursor-pointer select-none text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={excludeOptOutInView}
                onChange={(e) => setExcludeOptOutInView(e.target.checked)}
                className="w-3.5 h-3.5 rounded accent-emerald-600 cursor-pointer"
              />
              <span>حذف لغو عضویت‌ها</span>
            </label>
            <button
              type="button"
              onClick={() => setShowAdvancedFilters((v) => !v)}
              className={`h-9 px-3 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                showAdvancedFilters || dateFrom || dateTo || minInvoices || minPurchaseRialStr
                  ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>فیلتر پیشرفته</span>
            </button>
          </div>
        </div>

        {/* CHANNEL SEGMENT BAR */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setChannelFilter('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
              channelFilter === 'all'
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-emerald-600 dark:border-emerald-600'
                : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            همه کانال‌ها ({toPersianDigits(entries.length)})
          </button>
          {ALL_CUSTOMER_PHONE_CHANNELS.map((ch) => {
            const active = channelFilter === ch;
            return (
              <button
                key={ch}
                type="button"
                onClick={() => setChannelFilter(ch)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-emerald-600 dark:border-emerald-600'
                    : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {CUSTOMER_PHONE_CHANNEL_LABELS_FA[ch]} ({toPersianDigits(channelCounts[ch])})
              </button>
            );
          })}
        </div>

        {/* ADVANCED FILTERS PANEL */}
        {showAdvancedFilters && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                از تاریخ آخرین خرید (شمسی)
              </label>
              <input
                type="text"
                dir="ltr"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                placeholder="1404/01/01"
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-left text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                تا تاریخ آخرین خرید (شمسی)
              </label>
              <input
                type="text"
                dir="ltr"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                placeholder="1405/12/29"
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-left text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                حداقل تعداد فاکتور
              </label>
              <input
                type="text"
                inputMode="numeric"
                dir="ltr"
                value={minInvoices}
                onChange={(e) => setMinInvoices(toEnglishDigits(e.target.value).replace(/\D/g, ''))}
                placeholder="مثلاً 2"
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-left text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                حداقل مبلغ خرید (ریال)
              </label>
              <input
                type="text"
                inputMode="numeric"
                dir="ltr"
                value={minPurchaseRialStr}
                onChange={(e) => setMinPurchaseRialStr(formatRialInput(e.target.value))}
                placeholder="5,000,000"
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-left text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                  setMinInvoices('');
                  setMinPurchaseRialStr('');
                  setWalkInOnly(false);
                  setExcludeOptOutInView(false);
                  setChannelFilter('all');
                  setSearchQuery('');
                }}
                className="w-full h-9 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                پاک کردن فیلترها
              </button>
            </div>
          </div>
        )}

        {/* SELECTION BANNER */}
        {(selectedMobiles.size > 0 || filteredEntries.length > PAGE_SIZE) && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 text-xs">
            <div className="text-slate-700 dark:text-slate-300">
              {selectedMobiles.size > 0 ? (
                <span>
                  <strong className="text-emerald-700 dark:text-emerald-400">
                    {toPersianDigits(selectedMobiles.size)}
                  </strong>{' '}
                  شماره انتخاب شده است (عملیات پیامک و اکسل روی شماره‌های انتخاب‌شده انجام می‌شود).
                </span>
              ) : (
                <span>
                  نمایش <strong>{toPersianDigits(filteredEntries.length)}</strong> شماره موبایل یکتا (در صورت انتخاب نکردن، عملیات روی کل لیست فیلترشده اعمال می‌شود).
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              {!allFilteredSelected && filteredEntries.length > 0 && (
                <button
                  type="button"
                  onClick={selectAllFiltered}
                  className="text-xs font-bold text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer"
                >
                  انتخاب همه {toPersianDigits(filteredEntries.length)} شماره
                </button>
              )}
              {selectedMobiles.size > 0 && (
                <button
                  type="button"
                  onClick={clearSelection}
                  className="text-xs font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                >
                  لغو انتخاب
                </button>
              )}
            </div>
          </div>
        )}

        {loadError && (
          <div className="rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </div>
        )}

        {/* DATA TABLE */}
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-3 px-3 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={togglePage}
                    title="انتخاب این صفحه"
                    className="w-4 h-4 rounded accent-emerald-600 cursor-pointer"
                  />
                </th>
                <th className="py-3 px-2.5 w-12 font-bold">ردیف</th>
                <th className="py-3 px-3 font-bold">شماره موبایل</th>
                <th className="py-3 px-3 font-bold">نام مشتری</th>
                <th className="py-3 px-3 font-bold">کانال‌های ارتباطی</th>
                <th className="py-3 px-3 font-bold text-center">تعداد فاکتور</th>
                <th className="py-3 px-3 font-bold">جمع خرید (ریال)</th>
                <th className="py-3 px-3 font-bold">آخرین فعالیت</th>
                <th className="py-3 px-3 font-bold text-center">پیامک</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {loading && entries.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-500 dark:text-slate-400">
                    <div className="inline-flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 animate-spin text-emerald-600" />
                      <span>در حال تجمیع شماره‌های مشتریان از تمامی کانال‌ها...</span>
                    </div>
                  </td>
                </tr>
              ) : pagedEntries.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-500 dark:text-slate-400">
                    هیچ شماره موبایل معتبری با فیلترهای انتخاب‌شده یافت نشد.
                  </td>
                </tr>
              ) : (
                pagedEntries.map((row, idx) => {
                  const isChecked = selectedMobiles.has(row.mobile);
                  const rowNum = (safePage - 1) * PAGE_SIZE + idx + 1;
                  return (
                    <tr
                      key={row.mobile}
                      className={`transition-colors ${
                        isChecked
                          ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2.5 px-3 text-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleOne(row.mobile)}
                          className="w-4 h-4 rounded accent-emerald-600 cursor-pointer"
                        />
                      </td>
                      <td className="py-2.5 px-2.5 text-slate-400 tabular-nums">
                        {toPersianDigits(rowNum)}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-slate-900 dark:text-slate-100" dir="ltr">
                        {row.mobile}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-slate-800 dark:text-slate-100">{row.name}</span>
                          {!row.hasCustomerProfile && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
                              متفرقه
                            </span>
                          )}
                          {row.customerCode && (
                            <span className="text-[10px] font-mono text-slate-400">#{row.customerCode}</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap gap-1">
                          {row.channels.map((ch) => (
                            <span
                              key={ch}
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${CHANNEL_BADGE_STYLE[ch]}`}
                            >
                              {CUSTOMER_PHONE_CHANNEL_LABELS_FA[ch]}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center font-bold tabular-nums text-slate-700 dark:text-slate-200">
                        {row.invoiceCount > 0 ? toPersianDigits(row.invoiceCount) : '—'}
                      </td>
                      <td className="py-2.5 px-3 font-bold tabular-nums text-slate-800 dark:text-slate-100">
                        {row.totalPurchaseRial > 0 ? toPersianDigits(formatWithCommas(row.totalPurchaseRial)) : '—'}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-300">
                        {row.lastActivityDate ? toPersianDigits(row.lastActivityDate) : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {row.smsOptOut ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
                            لغو عضویت
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30">
                            مجاز
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* PAGINATION FOOTER */}
        {filteredEntries.length > PAGE_SIZE && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-slate-600 dark:text-slate-400">
            <div>
              نمایش {toPersianDigits((safePage - 1) * PAGE_SIZE + 1)} تا{' '}
              {toPersianDigits(Math.min(safePage * PAGE_SIZE, filteredEntries.length))} از{' '}
              <strong>{toPersianDigits(formatWithCommas(filteredEntries.length))}</strong> شماره موبایل یکتا
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                قبلی
              </button>
              <span className="px-2.5 font-bold text-slate-800 dark:text-slate-200">
                صفحه {toPersianDigits(safePage)} از {toPersianDigits(totalPages)}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
              >
                بعدی
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* BULK SMS COMPOSER MODAL */}
      {smsModalOpen && (
        <div
          className="fixed inset-0 overflow-y-auto z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-3 sm:p-4"
          onClick={() => !sendingSms && setSmsModalOpen(false)}
        >
          <div
            className="w-full max-w-xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden max-h-[90vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
              <div className="flex items-center gap-2">
                <Send className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  ارسال پیامک گروهی به مخاطبان گزارش
                </h3>
              </div>
              <button
                type="button"
                disabled={sendingSms}
                onClick={() => setSmsModalOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="rounded-xl border border-cyan-200 dark:border-cyan-500/30 bg-cyan-50/70 dark:bg-cyan-950/25 p-3 flex flex-wrap items-center justify-between gap-2 text-cyan-900 dark:text-cyan-200">
                <div>
                  تعداد گیرندگان نهایی:{' '}
                  <strong className="text-sm font-black">
                    {toPersianDigits(formatWithCommas(smsEligibleTargets.length))}
                  </strong>{' '}
                  شماره موبایل یکتا
                  {selectedMobiles.size > 0 ? ' (انتخاب‌شده)' : ' (لیست فیلترشده)'}
                </div>
                {smsExcludedOptOutCount > 0 && (
                  <span className="text-[11px] text-amber-700 dark:text-amber-300 font-bold">
                    {toPersianDigits(smsExcludedOptOutCount)} شماره لغو عضویت حذف شد
                  </span>
                )}
              </div>

              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                  عنوان کمپین پیامکی
                </label>
                <input
                  type="text"
                  value={smsTitle}
                  onChange={(e) => setSmsTitle(e.target.value)}
                  placeholder="مثلاً: اطلاع‌رسانی تخفیف ویژه مشتریان"
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="font-bold text-slate-700 dark:text-slate-300">متن پیامک</label>
                  <button
                    type="button"
                    onClick={() => setSmsBody((prev) => `${prev}${prev ? ' ' : ''}{name}`)}
                    className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                  >
                    + درج نام مشتری ({'{name}'})
                  </button>
                </div>
                <textarea
                  rows={4}
                  value={smsBody}
                  onChange={(e) => setSmsBody(e.target.value)}
                  maxLength={500}
                  placeholder="سلام {name} عزیز، ..."
                  className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 leading-relaxed"
                />
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  <span>
                    طول متن: {toPersianDigits(smsParts.length)} کاراکتر ({smsParts.isUnicode ? 'فارسی' : 'لاتین'})
                  </span>
                  <span>
                    تعداد پارت پیامک: <strong>{toPersianDigits(smsParts.segments)}</strong> پیامک به ازای هر مخاطب
                  </span>
                </div>
              </div>

              <label className="flex items-center gap-2 cursor-pointer text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={smsExcludeOptOut}
                  onChange={(e) => setSmsExcludeOptOut(e.target.checked)}
                  className="w-4 h-4 rounded accent-emerald-600 cursor-pointer"
                />
                <span>حذف خودکار مشتریانی که «عدم دریافت پیامک تبلیغاتی» ثبت کرده‌اند</span>
              </label>

              {lastSmsSummary && (
                <div
                  className={`rounded-xl border p-3 flex items-start gap-2 ${
                    lastSmsSummary.sentCount > 0
                      ? 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/70 dark:bg-emerald-950/25 text-emerald-800 dark:text-emerald-200'
                      : 'border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/25 text-amber-800 dark:text-amber-200'
                  }`}
                >
                  {lastSmsSummary.sentCount > 0 ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-0.5">
                    <div className="font-bold">نتیجه ارسال کمپین «{lastSmsSummary.title}»:</div>
                    <div>
                      ارسال موفق: <strong>{toPersianDigits(lastSmsSummary.sentCount)}</strong> · ناموفق:{' '}
                      <strong>{toPersianDigits(lastSmsSummary.failedCount)}</strong> · تنظیم‌نشده:{' '}
                      <strong>{toPersianDigits(lastSmsSummary.skippedCount)}</strong> (از کل{' '}
                      {toPersianDigits(lastSmsSummary.targetCount)} مخاطب)
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
              <ErpButton
                size="sm"
                variant="ghost"
                disabled={sendingSms}
                onClick={() => setSmsModalOpen(false)}
              >
                بستن
              </ErpButton>
              <ErpButton
                size="sm"
                variant="primary"
                disabled={sendingSms || smsEligibleTargets.length === 0 || !smsTitle.trim() || !smsBody.trim()}
                icon={sendingSms ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                onClick={() => void handleSendBulkSms()}
              >
                {sendingSms
                  ? 'در حال ارسال پیامک‌ها...'
                  : `ارسال به ${toPersianDigits(smsEligibleTargets.length)} مخاطب`}
              </ErpButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
