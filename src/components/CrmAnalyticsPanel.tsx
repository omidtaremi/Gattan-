/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unified CRM & Customer Analytics Panel (Tab 'crm' inside CustomerManagement)
 * Combines ERP in-store customers/sales + custom production orders + online store orders
 * with zero duplicate customer lists, RFM segmentation, 360-degree profile & follow-up/complaint log.
 */

import React, { useEffect, useMemo, useState, useCallback } from 'react';
import {
  Users,
  TrendingUp,
  RefreshCw,
  Search,
  Download,
  Tag,
  MessageSquare,
  CheckCircle2,
  Plus,
  X,
  Save,
  AlertCircle,
  HeartHandshake,
  ShoppingBag,
  Store,
  ChefHat,
} from 'lucide-react';
import type { AppDatabase } from '../types';
import { formatMoneyFa, toFaDigits } from '../shared/currency';
import {
  type CrmAnalyticsSummary,
  type CrmFollowupRecord,
  type CrmRfmSegment,
  type UnifiedCrmCustomerProfile,
} from '../shared/onlineStore';
import {
  createCrmFollowupApi,
  fetchUnifiedCrmOverview,
  logCrmExportAuditApi,
  saveCrmCustomerExtensionApi,
  updateCrmFollowupApi,
} from '../services/onlineStoreService';
import { downloadCSV } from '../utils/persianUtils';
import { ErpButton, UnifiedToolbar } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';

interface CrmAnalyticsPanelProps {
  db: AppDatabase;
  activePeriodId: string;
}

const SEGMENT_META: Record<CrmRfmSegment, { label: string; cls: string }> = {
  vip: { label: 'VIP (ارزشمند)', cls: 'bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-300' },
  loyal: { label: 'وفادار', cls: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-300' },
  new: { label: 'جدید', cls: 'bg-sky-100 text-sky-900 dark:bg-sky-900/30 dark:text-sky-300' },
  at_risk: { label: 'در خطر ریزش', cls: 'bg-rose-100 text-rose-900 dark:bg-rose-900/30 dark:text-rose-300' },
  inactive: { label: 'بدون خرید ثبت‌شده', cls: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-400' },
};

const CHANNEL_LABELS: Record<string, string> = {
  in_store: 'فروشگاه حضوری',
  online_shop: 'فروشگاه آنلاین',
  digital_menu: 'منوی دیجیتال QR',
  instagram: 'اینستاگرام',
  referral: 'معرفی دوستان',
  other: 'سایر',
};

const CUSTOMER_SOURCE_META: Record<
  'in_store' | 'online_store' | 'both',
  { label: string; cls: string }
> = {
  in_store: {
    label: 'حضوری فروشگاه',
    cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-700/40',
  },
  online_store: {
    label: 'فروشگاه آنلاین',
    cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300 border border-amber-200 dark:border-amber-700/40',
  },
  both: {
    label: 'حضوری و آنلاین',
    cls: 'bg-sky-100 text-sky-800 dark:bg-sky-900/30 dark:text-sky-300 border border-sky-200 dark:border-sky-700/40',
  },
};

function resolveProfileSource(p: UnifiedCrmCustomerProfile): 'in_store' | 'online_store' | 'both' {
  if (p.customerSource === 'in_store' || p.customerSource === 'online_store' || p.customerSource === 'both') {
    return p.customerSource;
  }
  const hasOnline = Boolean(
    p.hasOnlineAccount || p.onlineOrdersCount > 0 || p.extension.acquisitionChannel === 'online_shop'
  );
  const hasInStore = Boolean(
    p.inStoreSalesCount > 0 || p.productionOrdersCount > 0 || (!hasOnline && p.extension.acquisitionChannel === 'in_store')
  );
  if (hasOnline && hasInStore) return 'both';
  if (hasOnline) return 'online_store';
  return 'in_store';
}

export default function CrmAnalyticsPanel({ db, activePeriodId }: CrmAnalyticsPanelProps) {
  const toast = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<CrmAnalyticsSummary | null>(null);
  const [profiles, setProfiles] = useState<UnifiedCrmCustomerProfile[]>([]);
  const [followups, setFollowups] = useState<CrmFollowupRecord[]>([]);

  const [segmentFilter, setSegmentFilter] = useState<'all' | CrmRfmSegment>('all');
  const [channelSourceFilter, setChannelSourceFilter] = useState<'all' | 'online_store' | 'in_store' | 'both'>('all');
  const [optInOnly, setOptInOnly] = useState(false);
  const [search, setSearch] = useState('');

  // Selected 360 profile drawer
  const [selected, setSelected] = useState<UnifiedCrmCustomerProfile | null>(null);
  const [editTagsText, setEditTagsText] = useState('');
  const [editBirthday, setEditBirthday] = useState('');
  const [editChannel, setEditChannel] = useState<UnifiedCrmCustomerProfile['extension']['acquisitionChannel']>('in_store');
  const [editOptIn, setEditOptIn] = useState(false);
  const [editNotes, setEditNotes] = useState('');
  const [savingExt, setSavingExt] = useState(false);

  // New follow-up/complaint form
  const [fuType, setFuType] = useState<'followup' | 'complaint' | 'vip_note'>('followup');
  const [fuSummary, setFuSummary] = useState('');
  const [savingFu, setSavingFu] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const fallbackErpData = {
        customers: (db.customers || []).filter((c) => !activePeriodId || c.periodId === activePeriodId),
        salesTransactions: (db.salesTransactions || []).filter((s) => !activePeriodId || s.periodId === activePeriodId),
        customerProductionOrders: (db.customerProductionOrders || []).filter(
          (o) => !activePeriodId || o.periodId === activePeriodId
        ),
      };
      const res = await fetchUnifiedCrmOverview(fallbackErpData);
      setSummary(res.summary);
      setProfiles(res.profiles || []);
      setFollowups(res.followups || []);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در بارگذاری اطلاعات CRM');
    } finally {
      setLoading(false);
    }
  }, [db.customers, db.salesTransactions, db.customerProductionOrders, activePeriodId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filteredProfiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return profiles.filter((p) => {
      if (segmentFilter !== 'all' && p.rfmSegment !== segmentFilter) return false;
      if (channelSourceFilter !== 'all') {
        const src = resolveProfileSource(p);
        if (channelSourceFilter === 'online_store' && src !== 'online_store' && src !== 'both') return false;
        if (channelSourceFilter === 'in_store' && src !== 'in_store' && src !== 'both') return false;
        if (channelSourceFilter === 'both' && src !== 'both') return false;
      }
      if (optInOnly && !p.extension.marketingSmsOptIn) return false;
      if (q) {
        const hay = `${p.name} ${p.mobile} ${p.code || ''} ${p.extension.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [profiles, segmentFilter, channelSourceFilter, optInOnly, search]);

  const openProfile = (p: UnifiedCrmCustomerProfile) => {
    setSelected(p);
    setEditTagsText((p.extension.tags || []).join('، '));
    setEditBirthday(p.extension.birthdayJalali || '');
    setEditChannel(p.extension.acquisitionChannel || 'in_store');
    setEditOptIn(Boolean(p.extension.marketingSmsOptIn));
    setEditNotes(p.extension.notes || '');
    setFuSummary('');
  };

  const handleSaveExtension = async () => {
    if (!selected?.mobile) {
      toast.error('برای ذخیره پروفایل CRM، شماره موبایل مشتری الزامی است.');
      return;
    }
    setSavingExt(true);
    try {
      const tags = editTagsText
        .split(/[،,]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await saveCrmCustomerExtensionApi(selected.mobile, {
        customerId: selected.customerId,
        tags,
        birthdayJalali: editBirthday,
        acquisitionChannel: editChannel,
        marketingSmsOptIn: editOptIn,
        notes: editNotes,
      });
      setSelected({ ...selected, extension: res.extension });
      toast.success('اطلاعات CRM مشتری با موفقیت ذخیره شد.');
      loadData();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ذخیره پروفایل CRM');
    } finally {
      setSavingExt(false);
    }
  };

  const handleAddFollowup = async () => {
    if (!selected || !fuSummary.trim()) return;
    setSavingFu(true);
    try {
      await createCrmFollowupApi({
        customerMobile: selected.mobile || selected.key,
        customerName: selected.name,
        type: fuType,
        summary: fuSummary.trim(),
      });
      setFuSummary('');
      toast.success('پیگیری / شکایت در پرونده مشتری ثبت شد.');
      loadData();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ثبت پیگیری');
    } finally {
      setSavingFu(false);
    }
  };

  const handleResolveFollowup = async (id: string) => {
    try {
      await updateCrmFollowupApi(id, 'resolved');
      toast.success('وضعیت پیگیری به «بسته‌شده» تغییر یافت.');
      loadData();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در به‌روزرسانی پیگیری');
    }
  };

  const handleExportCsv = async () => {
    const headers = [
      'نام مشتری',
      'موبایل',
      'تاریخ تولد',
      'نوع مشتری (حضوری/آنلاین)',
      'سگمنت RFM',
      'تعداد سفارش آنلاین',
      'جمع خرید کل (ریال)',
      'رضایت پیامک تبلیغاتی',
      'کانال جذب',
      'تگ‌ها',
    ];
    const rows = filteredProfiles.map((p) => [
      p.name,
      p.mobile || '-',
      p.extension.birthdayJalali || '-',
      CUSTOMER_SOURCE_META[resolveProfileSource(p)].label,
      SEGMENT_META[p.rfmSegment].label,
      String(p.onlineOrdersCount),
      String(p.totalSpentRial),
      p.extension.marketingSmsOptIn ? 'بله' : 'خیر',
      CHANNEL_LABELS[p.extension.acquisitionChannel] || p.extension.acquisitionChannel,
      p.extension.tags.join(' | '),
    ]);
    await logCrmExportAuditApi(rows.length, segmentFilter);
    downloadCSV(`gatan-crm-${segmentFilter}.csv`, headers, rows);
    toast.success(`خروجی CSV برای ${toFaDigits(rows.length)} مشتری دانلود شد.`);
  };

  return (
    <div className="space-y-4">
      {/* KPI Summary */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 flex items-center gap-1">
              <Users className="w-3.5 h-3.5" /> کل مشتریان یکپارچه
            </div>
            <div className="text-xl font-bold mt-1 tabular-nums">{toFaDigits(summary.totalCustomers)}</div>
          </div>
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 flex items-center gap-1">
              <ShoppingBag className="w-3.5 h-3.5 text-amber-600" /> خریداران آنلاین
            </div>
            <div className="text-xl font-bold mt-1 text-amber-600 tabular-nums">
              {toFaDigits(summary.onlineBuyersCount)}
            </div>
          </div>
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 flex items-center gap-1">
              <TrendingUp className="w-3.5 h-3.5 text-emerald-600" /> نرخ بازگشت مشتری
            </div>
            <div className="text-xl font-bold mt-1 text-emerald-600 tabular-nums">
              ٪{toFaDigits(summary.repeatRatePercent)}
            </div>
          </div>
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500">میانگین سبد آنلاین</div>
            <div className="text-base font-bold mt-1 tabular-nums">
              {formatMoneyFa(summary.averageOnlineBasketRial, 'toman')}
            </div>
          </div>
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 flex items-center gap-1">
              <HeartHandshake className="w-3.5 h-3.5 text-sky-600" /> رضایت پیامک تبلیغاتی
            </div>
            <div className="text-xl font-bold mt-1 text-sky-600 tabular-nums">
              {toFaDigits(summary.marketingOptInCount)}
            </div>
          </div>
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3.5">
            <div className="text-[11px] text-zinc-500 flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 text-rose-600" /> شکایات باز
            </div>
            <div className="text-xl font-bold mt-1 text-rose-600 tabular-nums">
              {toFaDigits(summary.openComplaintsCount)}
            </div>
          </div>
        </div>
      )}

      {/* RFM Segment Filter Bar */}
      {summary && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setSegmentFilter('all')}
            className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
              segmentFilter === 'all'
                ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 border-transparent font-bold'
                : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800'
            }`}
          >
            همه ({toFaDigits(summary.totalCustomers)})
          </button>
          {(Object.keys(SEGMENT_META) as CrmRfmSegment[]).map((seg) => (
            <button
              key={seg}
              type="button"
              onClick={() => setSegmentFilter(seg)}
              className={`px-3 py-1.5 rounded-lg border cursor-pointer ${
                segmentFilter === seg
                  ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 border-transparent font-bold'
                  : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800'
              }`}
            >
              {SEGMENT_META[seg].label} ({toFaDigits(summary.segmentCounts[seg] || 0)})
            </button>
          ))}
        </div>
      )}

      <UnifiedToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="جستجو با نام، موبایل، کد مشتری یا تگ..."
        hasActiveFilters={optInOnly || segmentFilter !== 'all' || channelSourceFilter !== 'all' || Boolean(search)}
        onClearFilters={() => {
          setSearch('');
          setOptInOnly(false);
          setSegmentFilter('all');
          setChannelSourceFilter('all');
        }}
        filters={
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={channelSourceFilter}
              onChange={(e) => setChannelSourceFilter(e.target.value as any)}
              className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-bold cursor-pointer"
            >
              <option value="all">همه کانال‌ها (حضوری و آنلاین)</option>
              <option value="online_store">فقط مشتریان فروشگاه آنلاین</option>
              <option value="in_store">فقط مشتریان حضوری فروشگاه</option>
              <option value="both">مشتریان مشترک (حضوری + آنلاین)</option>
            </select>
            <label className="flex items-center gap-1.5 text-xs cursor-pointer select-none px-1">
              <input type="checkbox" checked={optInOnly} onChange={(e) => setOptInOnly(e.target.checked)} />
              <span>فقط دارای رضایت پیامک تبلیغاتی</span>
            </label>
          </div>
        }
        extraSecondaryActions={
          <ErpButton variant="secondary" size="sm" onClick={handleExportCsv}>
            <Download className="w-4 h-4" />
            <span>خروجی CSV</span>
          </ErpButton>
        }
        onRefresh={loadData}
      />

      {/* Unified Customers Table */}
      <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-zinc-50 dark:bg-zinc-800/70 border-b border-zinc-200 dark:border-zinc-800">
              <tr>
                <th className="py-2.5 px-3 text-right">مشتری</th>
                <th className="py-2.5 px-3 text-right">سگمنت RFM</th>
                <th className="py-2.5 px-3 text-center">سفارش (آنلاین / تولید / حضوری)</th>
                <th className="py-2.5 px-3 text-right">جمع خرید ترکیبی</th>
                <th className="py-2.5 px-3 text-center">رضایت پیامک</th>
                <th className="py-2.5 px-3 text-right">تگ‌ها</th>
                <th className="py-2.5 px-3 text-center">پرونده ۳۶۰°</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {filteredProfiles.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-zinc-400">
                    مشتری منطبق با فیلتر یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredProfiles.map((p) => (
                  <tr
                    key={p.key}
                    onClick={() => openProfile(p)}
                    className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40 cursor-pointer"
                  >
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold">{p.name}</span>
                        {(() => {
                          const src = resolveProfileSource(p);
                          const meta = CUSTOMER_SOURCE_META[src];
                          return (
                            <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${meta.cls}`}>
                              {src === 'online_store' ? (
                                <ShoppingBag className="w-2.5 h-2.5" />
                              ) : (
                                <Store className="w-2.5 h-2.5" />
                              )}
                              <span>{meta.label}</span>
                            </span>
                          );
                        })()}
                      </div>
                      <div className="text-[11px] text-zinc-500 mt-0.5" dir="ltr">
                        {p.mobile || 'بدون موبایل'} {p.code ? `• ${p.code}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${SEGMENT_META[p.rfmSegment].cls}`}>
                        {SEGMENT_META[p.rfmSegment].label}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-center tabular-nums">
                      <span title="آنلاین">{toFaDigits(p.onlineOrdersCount)}</span> /{' '}
                      <span title="تولیدی سفارشی">{toFaDigits(p.productionOrdersCount)}</span> /{' '}
                      <span title="حضوری">{toFaDigits(p.inStoreSalesCount)}</span>
                    </td>
                    <td className="py-2.5 px-3 font-bold tabular-nums">
                      {formatMoneyFa(p.totalSpentRial, 'toman')}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      {p.extension.marketingSmsOptIn ? (
                        <span className="text-emerald-600 font-bold">دارد</span>
                      ) : (
                        <span className="text-zinc-400">ندارد</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap gap-1">
                        {p.extension.tags.slice(0, 3).map((t) => (
                          <span key={t} className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-[10px]">
                            {t}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span className="text-emerald-600 font-medium">مشاهده</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 360 Customer Profile Modal */}
      {selected && (
        <div
          className="fixed inset-0 overflow-y-auto z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
          onClick={() => setSelected(null)}
        >
          <div
            className="bg-white dark:bg-zinc-900 w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-zinc-200 dark:border-zinc-800 p-5 space-y-5 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold">{selected.name}</h3>
                  {(() => {
                    const src = resolveProfileSource(selected);
                    const meta = CUSTOMER_SOURCE_META[src];
                    return (
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold ${meta.cls}`}>
                        {src === 'online_store' ? (
                          <ShoppingBag className="w-3 h-3" />
                        ) : (
                          <Store className="w-3 h-3" />
                        )}
                        <span>{meta.label}</span>
                      </span>
                    );
                  })()}
                </div>
                <div className="text-zinc-500 mt-0.5" dir="ltr">
                  {selected.mobile || 'شماره موبایل ثبت نشده'} {selected.code ? `• ${selected.code}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Channel Breakdown */}
            <div className="grid grid-cols-3 gap-2.5">
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/70">
                <div className="text-[11px] flex items-center gap-1 text-amber-800 dark:text-amber-300">
                  <ShoppingBag className="w-3.5 h-3.5" /> آنلاین ({toFaDigits(selected.onlineOrdersCount)})
                </div>
                <div className="font-bold mt-1">{formatMoneyFa(selected.onlineSpentRial, 'toman')}</div>
              </div>
              <div className="p-3 rounded-xl bg-violet-50 dark:bg-violet-950/30 border border-violet-200/70">
                <div className="text-[11px] flex items-center gap-1 text-violet-800 dark:text-violet-300">
                  <ChefHat className="w-3.5 h-3.5" /> سفارشی کارگاه ({toFaDigits(selected.productionOrdersCount)})
                </div>
                <div className="font-bold mt-1">{formatMoneyFa(selected.productionSpentRial, 'toman')}</div>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200/70">
                <div className="text-[11px] flex items-center gap-1 text-emerald-800 dark:text-emerald-300">
                  <Store className="w-3.5 h-3.5" /> حضوری ({toFaDigits(selected.inStoreSalesCount)})
                </div>
                <div className="font-bold mt-1">{formatMoneyFa(selected.inStoreSpentRial, 'toman')}</div>
              </div>
            </div>

            {/* CRM Extension Form */}
            <div className="space-y-3 p-4 rounded-xl bg-zinc-50 dark:bg-zinc-800/50 border border-zinc-200 dark:border-zinc-800">
              <div className="font-bold flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5" /> اطلاعات تکمیلی و رضایت پیامکی CRM
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block mb-1 text-zinc-500">تگ‌ها (با ویرگول جدا کنید)</label>
                  <input
                    type="text"
                    value={editTagsText}
                    onChange={(e) => setEditTagsText(e.target.value)}
                    placeholder="مثلاً علاقه‌مند کیک شکلاتی، سازمانی"
                    className="w-full px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">کانال جذب</label>
                  <select
                    value={editChannel}
                    onChange={(e) => setEditChannel(e.target.value as any)}
                    className="w-full px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                  >
                    {Object.entries(CHANNEL_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">تاریخ تولد (شمسی)</label>
                  <input
                    type="text"
                    value={editBirthday}
                    onChange={(e) => setEditBirthday(e.target.value)}
                    placeholder="مثلاً 1372/05/14"
                    className="w-full px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                  />
                </div>
                <div className="flex items-end">
                  <label className="flex items-center gap-2 cursor-pointer py-1.5">
                    <input type="checkbox" checked={editOptIn} onChange={(e) => setEditOptIn(e.target.checked)} />
                    <span>رضایت دریافت پیامک تبلیغاتی</span>
                  </label>
                </div>
              </div>
              <div>
                <label className="block mb-1 text-zinc-500">یادداشت CRM</label>
                <textarea
                  rows={2}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
                />
              </div>
              <ErpButton variant="primary" size="sm" disabled={savingExt} onClick={handleSaveExtension}>
                <Save className="w-3.5 h-3.5" />
                <span>ذخیره پروفایل CRM</span>
              </ErpButton>
            </div>

            {/* Follow-ups & Complaints */}
            <div className="space-y-3">
              <div className="font-bold flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5" /> ثبت و پیگیری تماس‌ها / شکایات
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <select
                  value={fuType}
                  onChange={(e) => setFuType(e.target.value as any)}
                  className="px-2.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                >
                  <option value="followup">پیگیری</option>
                  <option value="complaint">شکایت</option>
                  <option value="vip_note">یادداشت ویژه</option>
                </select>
                <input
                  type="text"
                  value={fuSummary}
                  onChange={(e) => setFuSummary(e.target.value)}
                  placeholder="شرح تماس، بازخورد یا شکایت مشتری..."
                  className="flex-1 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                />
                <ErpButton variant="primary" size="sm" disabled={savingFu} onClick={handleAddFollowup}>
                  <Plus className="w-3.5 h-3.5" />
                  <span>ثبت</span>
                </ErpButton>
              </div>

              <div className="space-y-2">
                {followups
                  .filter((f) => f.customerMobile === (selected.mobile || selected.key))
                  .map((f) => (
                    <div
                      key={f.id}
                      className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="font-medium">
                          [{f.type === 'complaint' ? 'شکایت' : f.type === 'vip_note' ? 'ویژه' : 'پیگیری'}]{' '}
                          {f.summary}
                        </div>
                        <div className="text-[11px] text-zinc-500">
                          ثبت توسط {f.createdBy} • {new Date(f.createdAt).toLocaleString('fa-IR')}
                        </div>
                      </div>
                      {f.status !== 'resolved' ? (
                        <ErpButton variant="secondary" size="sm" onClick={() => handleResolveFollowup(f.id)}>
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                          <span>بستن</span>
                        </ErpButton>
                      ) : (
                        <span className="text-emerald-600 font-bold text-[11px]">بسته‌شده</span>
                      )}
                    </div>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
