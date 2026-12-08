/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent GL Readiness & Saman CoA Discovery/Mapping Panel inside SamanManagement.
 *
 * Design invariants:
 * - Strictly preserves independence of Saman module from the ERP GL engine:
 *   NEVER auto-posts or posts GL vouchers from here.
 * - Saman production accounts/records (Gorooh = 3) are explicitly excluded.
 * - Allows accountants to map discovered Saman (Gorooh/Kol/Moin/Tafsili) codes directly
 *   to postable ERP Chart of Accounts (`acc_external_account_mappings`), and inspect
 *   voucher balance, mapping completeness, and post-posting drift visibility.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Link2,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { formatWithCommas, toPersianDigits } from '../utils/persianUtils';
import { fetchSamanDiscoveredAccounts } from '../services/samanService';
import type { SamanDiscoveredAccountSummary } from '../shared/samanAccounting';
import {
  fetchAccounts,
  fetchExternalAccountMappings,
  fetchSamanBridgePreview,
  saveExternalAccountMappingApi,
} from '../services/accountingService';
import type { AccAccount, AccExternalAccountMapping } from '../shared/accounting';
import { SearchableSelect, type SearchableSelectOption } from './SearchableSelect';
import { ErpButton } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  voucherLinesCount?: number;
}

const formatRial = (n: number) => `${toPersianDigits(formatWithCommas(Math.round(n || 0)))} ریال`;

export const SamanAccountingReadinessPanel: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  voucherLinesCount = 0,
}) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [discovered, setDiscovered] = useState<SamanDiscoveredAccountSummary[]>([]);
  const [erpAccounts, setErpAccounts] = useState<AccAccount[]>([]);
  const [mappings, setMappings] = useState<AccExternalAccountMapping[]>([]);
  const [bridgePreview, setBridgePreview] = useState<{
    excludedProductionCount: number;
    ownershipRuleStatus: string;
    vouchers: any[];
  } | null>(null);
  const [accountingUnavailable, setAccountingUnavailable] = useState(false);

  const [filterMode, setFilterMode] = useState<'all' | 'unmapped' | 'mapped'>('all');
  const [searchText, setSearchText] = useState('');
  const [draftSelection, setDraftSelection] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setAccountingUnavailable(false);
    try {
      const discAccounts = await fetchSamanDiscoveredAccounts(activePeriodId, activeBranchId);
      setDiscovered(Array.isArray(discAccounts) ? discAccounts : []);
    } catch (err: any) {
      feedback.error(err?.message || 'بارگذاری کدینگ سامان ناموفق بود.');
    }

    try {
      const [accRes, mapRes, prevRes] = await Promise.all([
        fetchAccounts(activeBranchId),
        fetchExternalAccountMappings('saman', activeBranchId),
        fetchSamanBridgePreview(activePeriodId, activeBranchId),
      ]);
      setErpAccounts(accRes.accounts || []);
      setMappings(mapRes.mappings || []);
      setBridgePreview({
        excludedProductionCount: prevRes.excludedProductionCount || 0,
        ownershipRuleStatus: prevRes.ownershipRuleStatus || 'staging_only',
        vouchers: prevRes.vouchers || [],
      });
    } catch {
      // User may have Saman access without Accounting Core permission — keep read-only discovery working
      setAccountingUnavailable(true);
      setErpAccounts([]);
      setMappings([]);
      setBridgePreview(null);
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const postableOptions: SearchableSelectOption[] = useMemo(
    () =>
      erpAccounts
        .filter((a) => a.isPostable && a.isActive)
        .map((a) => ({
          value: a.id,
          label: `${a.code} — ${a.title}`,
        })),
    [erpAccounts]
  );

  const accountById = useMemo(
    () => new Map(erpAccounts.map((a) => [a.id, a])),
    [erpAccounts]
  );

  const mappingLookup = useMemo(() => {
    const map = new Map<string, AccExternalAccountMapping>();
    for (const m of mappings) {
      if (m.mappingStatus !== 'approved' || !m.erpAccountId) continue;
      const exactKey = `${m.externalKolCode || ''}/${m.externalMoinCode || ''}/${m.externalTafsiliCode || ''}`;
      const moinKey = `${m.externalKolCode || ''}/${m.externalMoinCode || ''}/`;
      const kolKey = `${m.externalKolCode || ''}//`;
      if (!map.has(exactKey)) map.set(exactKey, m);
      if (!m.externalTafsiliCode && !map.has(moinKey)) map.set(moinKey, m);
      if (!m.externalMoinCode && !m.externalTafsiliCode && !map.has(kolKey)) map.set(kolKey, m);
    }
    return map;
  }, [mappings]);

  const enrichedAccounts = useMemo(() => {
    return discovered.map((acc) => {
      const kol = acc.kol != null ? String(acc.kol) : '';
      const moin = acc.moin != null ? String(acc.moin) : '';
      const taf = acc.tafsiliCode || '';
      const matchedMapping =
        mappingLookup.get(`${kol}/${moin}/${taf}`) ||
        mappingLookup.get(`${kol}/${moin}/`) ||
        mappingLookup.get(`${kol}//`) ||
        null;
      const erpAccount = matchedMapping?.erpAccountId ? accountById.get(matchedMapping.erpAccountId) : undefined;
      return {
        ...acc,
        matchedMapping,
        erpAccount,
        isMapped: Boolean(erpAccount && erpAccount.isPostable),
      };
    });
  }, [discovered, mappingLookup, accountById]);

  const filteredAccounts = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return enrichedAccounts.filter((item) => {
      if (filterMode === 'mapped' && !item.isMapped) return false;
      if (filterMode === 'unmapped' && item.isMapped) return false;
      if (!q) return true;
      return (
        item.accountKey.toLowerCase().includes(q) ||
        item.sampleTitle.toLowerCase().includes(q) ||
        String(item.kol ?? '').includes(q) ||
        String(item.moin ?? '').includes(q) ||
        String(item.tafsiliCode ?? '').toLowerCase().includes(q) ||
        (item.erpAccount?.title || '').toLowerCase().includes(q) ||
        (item.erpAccount?.code || '').includes(q)
      );
    });
  }, [enrichedAccounts, filterMode, searchText]);

  const stats = useMemo(() => {
    const totalAccounts = enrichedAccounts.length;
    const mappedAccounts = enrichedAccounts.filter((a) => a.isMapped).length;
    const unmappedAccounts = totalAccounts - mappedAccounts;
    const vouchers = bridgePreview?.vouchers || [];
    const readyVouchers = vouchers.filter((v) => v.postingStatus === 'ready').length;
    const postedVouchers = vouchers.filter((v) => v.postingStatus === 'posted').length;
    const balancedVouchers = vouchers.filter((v) => v.isBalanced).length;
    const driftVouchers = vouchers.filter((v) => v.postingStatus === 'drift_detected').length;
    return {
      totalAccounts,
      mappedAccounts,
      unmappedAccounts,
      totalVouchers: vouchers.length,
      readyVouchers,
      postedVouchers,
      balancedVouchers,
      driftVouchers,
    };
  }, [enrichedAccounts, bridgePreview]);

  const handleSaveMapping = async (item: (typeof enrichedAccounts)[number]) => {
    const chosenErpId = draftSelection[item.accountKey] || item.matchedMapping?.erpAccountId || '';
    if (!chosenErpId) {
      feedback.warning('ابتدا یک حساب معین/تفصیلی قابل‌ثبت از کدینگ دفترکل ERP انتخاب کنید.');
      return;
    }

    setSavingKey(item.accountKey);
    try {
      await saveExternalAccountMappingApi(
        {
          id: item.matchedMapping?.id,
          sourceSystem: 'saman',
          externalGroupCode: item.gorooh != null ? String(item.gorooh) : null,
          externalKolCode: item.kol != null ? String(item.kol) : null,
          externalMoinCode: item.moin != null ? String(item.moin) : null,
          externalTafsiliCode: item.tafsiliCode || null,
          externalTitle: item.sampleTitle || item.accountKey,
          erpAccountId: chosenErpId,
          mappingStatus: 'approved',
          notes: `نگاشت مستقیم از پنل آمادگی دفترکل سامان (${item.accountKey})`,
          reason: 'تأیید نگاشت کدینگ سامان به دفترکل ERP',
        },
        activeBranchId
      );
      feedback.success(`حساب سامان ${item.accountKey} به کدینگ دفترکل ERP متصل شد.`);
      await loadData();
    } catch (err: any) {
      feedback.error(
        err?.message || 'ممکن است دسترسی تأییدکننده حسابداری برای ذخیره نگاشت لازم باشد.'
      );
    } finally {
      setSavingKey(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Independence & Production Exclusion Notice */}
      <div className="bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/60 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-xs text-sky-900 dark:text-sky-200 leading-6">
          <ShieldCheck className="w-5 h-5 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-black">
              استقلال کامل مدیریت سامان از دفترکل ERP + حذف کامل اسناد تولید سامان (گروه ۳)
            </div>
            <p className="text-[11px] opacity-90">
              در این بخش می‌توانید تمام حساب‌های کشف‌شده اسناد خرید، هزینه و ردیف‌های متقابل تراز سند (بدون گروه ۳ تولید) را به کدینگ دفترکل ERP نگاشت کنید و وضعیت تراز اسناد را بررسی نمایید. ثبت قطعی سند در دفترکل هرگز از این صفحه خودکار انجام نمی‌شود و صرفاً با تأیید حسابدار از ماژول «حسابداری دوبل و دفترکل ← پل‌های انتقال سند» اجرا می‌گردد.
            </p>
          </div>
        </div>
        <ErpButton
          variant="secondary"
          size="sm"
          icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
          onClick={() => void loadData()}
          disabled={loading}
        >
          بروزرسانی وضعیت دفترکل
        </ErpButton>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-500">حساب‌های کشف‌شده سامان (غیرتولیدی)</div>
          <div className="text-xl font-black mt-1 text-slate-900 dark:text-slate-100">
            {toPersianDigits(String(stats.totalAccounts))} حساب
          </div>
          <div className="text-[11px] mt-1 flex items-center gap-2">
            <span className="text-emerald-600 dark:text-emerald-400 font-bold">
              نگاشت‌شده: {toPersianDigits(String(stats.mappedAccounts))}
            </span>
            <span className="text-amber-600 dark:text-amber-400 font-bold">
              باقی‌مانده: {toPersianDigits(String(stats.unmappedAccounts))}
            </span>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-500">ردیف‌های متقابل تراز سند (voucher_line)</div>
          <div className="text-xl font-black mt-1 text-indigo-600 dark:text-indigo-400">
            {toPersianDigits(String(voucherLinesCount))} ردیف
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            طرف مقابل اسناد خرید و هزینه برای تراز ۱۰۰٪ دوبل
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-500">اسناد تراز در پیش‌نمایش دفترکل</div>
          <div className="text-xl font-black mt-1 text-emerald-600 dark:text-emerald-400">
            {toPersianDigits(String(stats.balancedVouchers))} / {toPersianDigits(String(stats.totalVouchers))}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            آماده ثبت: {toPersianDigits(String(stats.readyVouchers))} | ثبت‌شده: {toPersianDigits(String(stats.postedVouchers))}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
          <div className="text-[11px] text-slate-500">مرجعیت فاز صفر / تغییر پس از ثبت</div>
          <div className="text-sm font-black mt-1.5 text-slate-900 dark:text-slate-100">
            {bridgePreview?.ownershipRuleStatus === 'approved' ? (
              <span className="text-emerald-600 dark:text-emerald-400">مجاز در پل دفترکل</span>
            ) : (
              <span className="text-amber-600 dark:text-amber-400">Staging Only (پیش‌فرض امن)</span>
            )}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Drift: {toPersianDigits(String(stats.driftVouchers))} | تولید حذف‌شده:{' '}
            {toPersianDigits(String(bridgePreview?.excludedProductionCount || 0))}
          </div>
        </div>
      </div>

      {/* Discovered Saman CoA -> ERP CoA Mapping Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Link2 className="w-4 h-4 text-indigo-500" />
            کدینگ کشف‌شده از Staging سامان و نگاشت یک‌کلیک به کدینگ دفترکل ERP
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="جستجوی کل / معین / تفصیلی / عنوان..."
                className="pr-8 pl-3 py-1.5 text-xs rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100 w-56"
              />
            </div>
            {(['all', 'unmapped', 'mapped'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setFilterMode(m)}
                className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition ${
                  filterMode === m
                    ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-700 dark:text-indigo-300'
                    : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                }`}
              >
                {m === 'all' ? 'همه' : m === 'unmapped' ? 'نگاشت‌نشده' : 'نگاشت‌شده'}
              </button>
            ))}
          </div>
        </div>

        {accountingUnavailable && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              حساب کاربری شما دسترسی مشاهده کدینگ دفترکل ERP ندارد؛ فهرست حساب‌های کشف‌شده سامان صرفاً به صورت خواندنی نمایش داده می‌شود.
            </span>
          </div>
        )}

        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-[11px] text-right border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
              <tr>
                <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">گروه / کل / معین / تفصیلی</th>
                <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">عنوان نمونه در سامان</th>
                <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">تعداد سند / ردیف</th>
                <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">گردش بدهکار / بستانکار</th>
                <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 min-w-[240px]">حساب مقصد در دفترکل ERP</th>
                <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-center">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredAccounts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="text-center py-8 text-slate-500">
                    هیچ حساب غیرتولیدی در Staging سامان برای این فیلتر یافت نشد.
                  </td>
                </tr>
              ) : (
                filteredAccounts.map((item) => {
                  const selectedId =
                    draftSelection[item.accountKey] ?? item.matchedMapping?.erpAccountId ?? '';
                  return (
                    <tr key={item.accountKey} className="hover:bg-slate-50 dark:hover:bg-slate-950/40">
                      <td className="px-3 py-2 font-mono font-bold whitespace-nowrap">
                        <div className="text-slate-900 dark:text-slate-100">
                          {toPersianDigits(item.accountKey)}
                        </div>
                        <div className="text-[10px] text-slate-500 font-sans">
                          گروه: {item.gorooh != null ? toPersianDigits(String(item.gorooh)) : '—'}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-bold text-slate-800 dark:text-slate-200">{item.sampleTitle}</div>
                        <div className="text-[10px] text-slate-500">
                          {item.entityTypes.join('، ')}
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap font-mono">
                        {toPersianDigits(String(item.voucherCount))} سند / {toPersianDigits(String(item.rowCount))} ردیف
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap font-mono">
                        <div className="text-emerald-600 dark:text-emerald-400">
                          بد: {formatRial(item.totalDebitRial)}
                        </div>
                        <div className="text-rose-600 dark:text-rose-400">
                          بس: {formatRial(item.totalCreditRial)}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        {accountingUnavailable ? (
                          <span className="text-slate-400">—</span>
                        ) : (
                          <div className="space-y-1">
                            <SearchableSelect
                              options={postableOptions}
                              value={selectedId}
                              onChange={(val) =>
                                setDraftSelection((prev) => ({ ...prev, [item.accountKey]: val }))
                              }
                              placeholder="انتخاب حساب دفترکل ERP..."
                            />
                            {item.isMapped && item.erpAccount && (
                              <div className="text-[10px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3" />
                                <span>
                                  متصل به: {item.erpAccount.code} — {item.erpAccount.title}
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center whitespace-nowrap">
                        {!accountingUnavailable && (
                          <ErpButton
                            variant={item.isMapped ? 'secondary' : 'primary'}
                            size="sm"
                            icon={<Save className="w-3.5 h-3.5" />}
                            disabled={savingKey === item.accountKey || !selectedId}
                            onClick={() => void handleSaveMapping(item)}
                          >
                            {item.isMapped ? 'بروزرسانی' : 'ذخیره نگاشت'}
                          </ErpButton>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Voucher Balance & Readiness Summary (Read-Only Visibility) */}
      {!accountingUnavailable && bridgePreview && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-emerald-500" />
              گزارش تراز و آمادگی اسناد سامان برای انتقال به دفترکل ({toPersianDigits(String(bridgePreview.vouchers.length))} سند)
            </h3>
            <span className="text-[11px] text-slate-500">
              فقط مشاهده و پایش — ثبت نهایی از ماژول «حسابداری دوبل و دفترکل»
            </span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-[11px] text-right border-collapse">
              <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
                <tr>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">کد سند</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">تاریخ</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">تعداد ردیف</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">بدهکار / بستانکار</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">تراز</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">وضعیت دفترکل و موانع</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {bridgePreview.vouchers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-6 text-slate-500">
                      هنوز سند غیرتولیدی در Staging سامان برای این دوره ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  bridgePreview.vouchers.slice(0, 30).map((v: any) => (
                    <tr key={v.sanadCode} className="hover:bg-slate-50 dark:hover:bg-slate-950/40">
                      <td className="px-3 py-2 font-mono font-bold">
                        {toPersianDigits(String(v.sanadCode))}
                        {v.postedVoucherNo && (
                          <div className="text-[10px] text-emerald-600 dark:text-emerald-400">
                            سند ERP: {toPersianDigits(String(v.postedVoucherNo))}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono">{toPersianDigits(v.jalaliDate || '—')}</td>
                      <td className="px-3 py-2 font-mono">{toPersianDigits(String(v.lineCount))}</td>
                      <td className="px-3 py-2 font-mono whitespace-nowrap">
                        <div className="text-emerald-600 dark:text-emerald-400">بد: {formatRial(v.totalDebit)}</div>
                        <div className="text-rose-600 dark:text-rose-400">بس: {formatRial(v.totalCredit)}</div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {v.isBalanced ? (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold">
                            تراز
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold">
                            نامتوازن
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 space-y-0.5">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-bold ${
                            v.postingStatus === 'posted'
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : v.postingStatus === 'ready'
                                ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                : v.postingStatus === 'drift_detected'
                                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {v.postingStatus === 'posted'
                            ? 'ثبت‌شده در دفترکل'
                            : v.postingStatus === 'ready'
                              ? 'آماده ثبت در دفترکل'
                              : v.postingStatus === 'drift_detected'
                                ? 'تغییر پس از ثبت (Drift)'
                                : 'متوقف (دارای مانع)'}
                        </span>
                        {v.blockReasons?.length > 0 && (
                          <div className="text-[10px] text-rose-600 dark:text-rose-400">
                            {v.blockReasons.join(' • ')}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
