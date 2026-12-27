/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ERP Admin Panel: Customer Cashback Campaigns, Customer Wallet Directory,
 * Immutable Wallet Ledger Inspector, and Cashier POS Wallet Desk (No OTP).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Edit2,
  Gift,
  History,
  Pause,
  Play,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  Square,
  Store,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import type { AppDatabase, Product, User } from '../types';
import { canDeleteCustomerCashback, type AuthUserLike } from '../shared/rbac';
import { formatMoneyFa, toFaDigits } from '../shared/currency';
import {
  CASHBACK_CAMPAIGN_STATUS_LABELS_FA,
  CASHBACK_CHANNEL_LABELS_FA,
  WALLET_LEDGER_TYPE_LABELS_FA,
  WALLET_SOURCE_CHANNEL_LABELS_FA,
  formatIranJalaliDateOnly,
  formatIranJalaliDateTime,
  formatIsoToIranJalaliDateAndTime,
  parseJalaliDateTimeToIso,
  type AdminCashbackGrantDirectoryItem,
  type AdminWalletDirectoryItem,
  type CashbackAdminOverview,
  type CashbackCampaignRecord,
  type CashbackCampaignStatus,
  type CashbackChannelScope,
  type CustomerWalletSummaryPayload,
  type UpsertCashbackCampaignInput,
  type WalletGrantStatus,
  type WalletSaleDetails,
} from '../shared/cashbackWallet';
import {
  consumeWalletAtPosDeskApi,
  deleteCashbackCampaignAdminApi,
  deleteCustomerCashbackGrantApi,
  deleteCustomerWalletAllCashbackApi,
  fetchAdminCashbackGrantsApi,
  fetchAdminWalletDirectoryApi,
  fetchCashbackCampaignsAdminApi,
  fetchCashbackOverviewAdminApi,
  fetchCustomerWalletDetailAdminApi,
  lookupWalletForPosDeskApi,
  releasePosDeskReservationApi,
  reserveWalletForPosDeskApi,
  saveCashbackCampaignAdminApi,
  updateCashbackCampaignStatusAdminApi,
} from '../services/cashbackWalletService';
import { matchPersianString, toEnglishDigits } from '../utils/persianUtils';
import ShamsiDatePicker from './ShamsiDatePicker';
import { RialInput } from './ui/RialInput';
import { useErpFeedback } from './ui/ToastContext';

interface CashbackCampaignAdminPanelProps {
  db: AppDatabase;
  activePeriodId: string;
  currentUser?: User | AuthUserLike | null;
}

const STATUS_BADGE_CLASS: Record<CashbackCampaignStatus, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
  paused: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  ended: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
};

const GRANT_STATUS_LABEL_FA: Record<WalletGrantStatus, string> = {
  active: 'فعال',
  exhausted: 'مصرف‌شده',
  expired: 'منقضی‌شده',
};

const GRANT_STATUS_BADGE_CLASS: Record<WalletGrantStatus, string> = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
  exhausted: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  expired: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
};

function getSaleChannelLabelFa(channel: WalletSaleDetails['sourceChannel']): string {
  if (channel === 'pos_desk') return 'میز صندوق حضوری';
  return WALLET_SOURCE_CHANNEL_LABELS_FA[channel] || channel;
}

function SaleDetailsInlineCard({
  sale,
  compact = false,
}: {
  sale: WalletSaleDetails;
  compact?: boolean;
}) {
  const dateLabel =
    sale.saleJalaliDate || (sale.saleDate ? formatIranJalaliDateTime(sale.saleDate) : '—');
  const docCode = sale.invoiceNumber || sale.sourceOrderCode || sale.sourceOrderId;

  return (
    <div
      className={`rounded-xl border border-sky-200/80 dark:border-sky-900/60 bg-sky-50/60 dark:bg-sky-950/25 ${
        compact ? 'p-2 mt-1.5' : 'p-2.5 mt-2'
      } space-y-1.5 text-[11px]`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 font-black text-sky-800 dark:text-sky-200">
            <Receipt className="w-3.5 h-3.5" />
            فاکتور / سفارش: <span dir="ltr" className="font-mono">{docCode}</span>
          </span>
          <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-800 border border-sky-200 dark:border-slate-700 text-[10px] font-bold text-slate-600 dark:text-slate-300">
            {getSaleChannelLabelFa(sale.sourceChannel)}
          </span>
          {sale.paymentMethod && (
            <span className="text-[10px] text-slate-500 dark:text-slate-400">
              ({sale.paymentMethod})
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-600 dark:text-slate-300">
          <span>تاریخ فروش: {dateLabel}</span>
          <span className="font-black text-slate-900 dark:text-white">
            مبلغ خالص فروش: {formatMoneyFa(sale.netTotalRial, 'toman')}
          </span>
          {typeof sale.discountRial === 'number' && sale.discountRial > 0 && (
            <span className="text-amber-700 dark:text-amber-300">
              تخفیف: {formatMoneyFa(sale.discountRial, 'toman')}
            </span>
          )}
          {typeof sale.walletUsedRial === 'number' && sale.walletUsedRial > 0 && (
            <span className="text-indigo-600 dark:text-indigo-300">
              پرداخت با کیف پول: {formatMoneyFa(sale.walletUsedRial, 'toman')}
            </span>
          )}
        </div>
      </div>

      {sale.items && sale.items.length > 0 && (
        <div className="pt-1 border-t border-sky-200/60 dark:border-sky-900/50">
          <div className="flex flex-wrap gap-1.5">
            {sale.items.map((it, idx) => (
              <span
                key={`${it.productId || it.productCode || it.productName}-${idx}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10px] text-slate-700 dark:text-slate-200"
              >
                <ShoppingBag className="w-3 h-3 text-emerald-600 shrink-0" />
                <span className="font-bold">{it.productName}</span>
                <span className="text-slate-500">
                  × {toFaDigits(it.quantity)}
                  {it.unit ? ` ${it.unit}` : ''}
                </span>
                {it.lineTotalRial > 0 && (
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    ({formatMoneyFa(it.lineTotalRial, 'toman')})
                  </span>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function defaultStartEndJalali(): {
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
} {
  const now = new Date();
  const nextMonth = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const start = formatIsoToIranJalaliDateAndTime(now.toISOString());
  const end = formatIsoToIranJalaliDateAndTime(nextMonth.toISOString());
  return {
    startDate: start.jalaliDate,
    startTime: '00:00',
    endDate: end.jalaliDate,
    endTime: '23:59',
  };
}

function sanitizeTimeTyping(raw: string): string {
  const ascii = toEnglishDigits(raw).replace(/[^0-9:]/g, '');
  const parts = ascii.split(':');
  if (parts.length > 2) {
    return `${parts[0].slice(0, 2)}:${parts.slice(1).join('').slice(0, 2)}`;
  }
  if (parts.length === 2) {
    return `${parts[0].slice(0, 2)}:${parts[1].slice(0, 2)}`;
  }
  return ascii.slice(0, 5);
}

function normalizeTimeOnBlur(raw: string, fallback: string): string {
  const ascii = toEnglishDigits(raw).trim();
  if (!ascii) return fallback;
  const m = ascii.match(/^(\d{1,2})(?::?(\d{1,2}))?$/);
  if (!m) return fallback;
  const hh = Math.min(23, Math.max(0, Number(m[1])));
  const mi = m[2] !== undefined ? Math.min(59, Math.max(0, Number(m[2]))) : 0;
  return `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

function sanitizeDecimalInput(raw: string): string {
  const ascii = toEnglishDigits(raw).replace(/[٫/]/g, '.').replace(/[^0-9.]/g, '');
  const dotIdx = ascii.indexOf('.');
  if (dotIdx === -1) return ascii;
  return `${ascii.slice(0, dotIdx + 1)}${ascii.slice(dotIdx + 1).replace(/\./g, '')}`;
}

function sanitizeIntegerInput(raw: string, allowNegative = false): string {
  const ascii = toEnglishDigits(raw).trim();
  const isNeg = allowNegative && ascii.startsWith('-');
  const digits = ascii.replace(/[^0-9]/g, '');
  return isNeg ? `-${digits}` : digits;
}

export default function CashbackCampaignAdminPanel({
  db,
  activePeriodId,
  currentUser,
}: CashbackCampaignAdminPanelProps) {
  const { toast } = useErpFeedback();
  const canDeleteCashback = useMemo(() => canDeleteCustomerCashback(currentUser), [currentUser]);
  const [innerTab, setInnerTab] = useState<'campaigns' | 'grants' | 'pos_desk' | 'wallets'>('campaigns');

  const [loading, setLoading] = useState(false);
  const [overview, setOverview] = useState<CashbackAdminOverview | null>(null);
  const [campaigns, setCampaigns] = useState<CashbackCampaignRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState<CashbackCampaignStatus | 'all'>('all');
  const [searchText, setSearchText] = useState('');

  // Campaign create/edit modal state
  const [showModal, setShowModal] = useState(false);
  const [savingCampaign, setSavingCampaign] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formProductIds, setFormProductIds] = useState<string[]>([]);
  const [productSearch, setProductSearch] = useState('');
  const [formStartDate, setFormStartDate] = useState('');
  const [formStartTime, setFormStartTime] = useState('00:00');
  const [formEndDate, setFormEndDate] = useState('');
  const [formEndTime, setFormEndTime] = useState('23:59');
  const [formPercent, setFormPercent] = useState('10');
  const [formMaxRewardRial, setFormMaxRewardRial] = useState<number>(2_000_000);
  const [formValidityDays, setFormValidityDays] = useState('30');
  const [formStatus, setFormStatus] = useState<CashbackCampaignStatus>('active');
  const [formChannelScope, setFormChannelScope] = useState<CashbackChannelScope>('both');
  const [formAutoSepidar, setFormAutoSepidar] = useState(true);
  const [formPriority, setFormPriority] = useState('0');

  // Wallets Directory & Grants Table state
  const [wallets, setWallets] = useState<AdminWalletDirectoryItem[]>([]);
  const [walletSearch, setWalletSearch] = useState('');
  const [grants, setGrants] = useState<AdminCashbackGrantDirectoryItem[]>([]);
  const [grantSearch, setGrantSearch] = useState('');
  const [grantStatusFilter, setGrantStatusFilter] = useState<string>('all');
  const [grantChannelFilter, setGrantChannelFilter] = useState<string>('all');
  const [expandedGrantSaleId, setExpandedGrantSaleId] = useState<string | null>(null);
  const [inspectedWallet, setInspectedWallet] = useState<CustomerWalletSummaryPayload | null>(null);
  const [inspectBusy, setInspectBusy] = useState(false);
  const [deleteBusyKey, setDeleteBusyKey] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<
    | {
        kind: 'grant';
        grantId: string;
        campaignName: string;
        customerMobile: string;
        customerName?: string;
        sourceOrderCode: string;
        remainingRial: number;
        consumedRial: number;
      }
    | {
        kind: 'wallet';
        customerMobile: string;
        customerName?: string;
        availableRial: number;
      }
    | null
  >(null);

  // Cashier POS Desk state (No OTP)
  const [posMobile, setPosMobile] = useState('');
  const [posLookupBusy, setPosLookupBusy] = useState(false);
  const [posWallet, setPosWallet] = useState<CustomerWalletSummaryPayload | null>(null);
  const [posInvoiceAmountRial, setPosInvoiceAmountRial] = useState<number>(0);
  const [posCustomCreditRial, setPosCustomCreditRial] = useState<number>(0);
  const [posInvoiceNumber, setPosInvoiceNumber] = useState('');
  const [posNote, setPosNote] = useState('');
  const [posActionBusy, setPosActionBusy] = useState(false);
  const [lastPosReceipt, setLastPosReceipt] = useState<{
    consumedRial: number;
    payableAfterRial?: number;
    receiptCode: string;
    mobile: string;
    invoiceNumber?: string | null;
  } | null>(null);
  const [copiedReceipt, setCopiedReceipt] = useState(false);

  // Available ERP products in active period (fallback to all products if period empty)
  const periodProducts: Product[] = useMemo(() => {
    const all = db.products || [];
    const scoped = all.filter((p) => !p.periodId || p.periodId === activePeriodId);
    const list = scoped.length > 0 ? scoped : all;
    return [...list].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'fa'));
  }, [db.products, activePeriodId]);

  const productNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of db.products || []) {
      m.set(p.id, p.name);
    }
    return m;
  }, [db.products]);

  const customerNameByMobile = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of db.customers || []) {
      const digits = String(c.phone || c.tel || '')
        .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
        .replace(/\D/g, '')
        .replace(/^98/, '0');
      if (digits && c.name && !m.has(digits)) {
        m.set(digits, c.name);
      }
    }
    return m;
  }, [db.customers]);

  const filteredProductsForPicker = useMemo(() => {
    const q = productSearch.trim();
    if (!q) return periodProducts;
    return periodProducts.filter(
      (p) =>
        matchPersianString(p.name, q) ||
        matchPersianString(p.code, q) ||
        matchPersianString(p.accountId, q) ||
        matchPersianString(p.barcode, q) ||
        matchPersianString(p.sepidarSourceCode, q)
    );
  }, [periodProducts, productSearch]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, camps, wals, grs] = await Promise.all([
        fetchCashbackOverviewAdminApi(),
        fetchCashbackCampaignsAdminApi({ status: statusFilter, search: searchText.trim() || undefined }),
        fetchAdminWalletDirectoryApi(walletSearch.trim() || undefined),
        fetchAdminCashbackGrantsApi({
          search: grantSearch.trim() || undefined,
          status: grantStatusFilter,
          channel: grantChannelFilter,
        }),
      ]);
      setOverview(ov);
      setCampaigns(camps);
      setWallets(wals);
      setGrants(grs);
    } catch (err: any) {
      toast(err?.message || 'خطا در بارگذاری اطلاعات کش‌بک و کیف پول', 'error');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchText, walletSearch, grantSearch, grantStatusFilter, grantChannelFilter, toast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openCreateModal = () => {
    const defDates = defaultStartEndJalali();
    setEditingId(undefined);
    setFormName('');
    setFormDesc('');
    setFormProductIds([]);
    setProductSearch('');
    setFormStartDate(defDates.startDate);
    setFormStartTime(defDates.startTime);
    setFormEndDate(defDates.endDate);
    setFormEndTime(defDates.endTime);
    setFormPercent('10');
    setFormMaxRewardRial(2_000_000);
    setFormValidityDays('30');
    setFormStatus('active');
    setFormChannelScope('both');
    setFormAutoSepidar(true);
    setFormPriority('0');
    setShowModal(true);
  };

  const openEditModal = (c: CashbackCampaignRecord) => {
    const s = formatIsoToIranJalaliDateAndTime(c.startsAt);
    const e = formatIsoToIranJalaliDateAndTime(c.endsAt);
    setEditingId(c.id);
    setFormName(c.name);
    setFormDesc(c.description);
    setFormProductIds([...c.productIds]);
    setProductSearch('');
    setFormStartDate(s.jalaliDate);
    setFormStartTime(s.time);
    setFormEndDate(e.jalaliDate);
    setFormEndTime(e.time);
    setFormPercent(String(c.cashbackPercent));
    setFormMaxRewardRial(c.maxRewardRial);
    setFormValidityDays(String(c.validityDays));
    setFormStatus(c.status);
    setFormChannelScope(c.channelScope);
    setFormAutoSepidar(c.autoAwardOnSepidarIngest);
    setFormPriority(String(c.priority));
    setShowModal(true);
  };

  const toggleProductSelection = (productId: string) => {
    setFormProductIds((prev) =>
      prev.includes(productId) ? prev.filter((id) => id !== productId) : [...prev, productId]
    );
  };

  const selectAllFilteredProducts = () => {
    const ids = filteredProductsForPicker.map((p) => p.id);
    setFormProductIds((prev) => Array.from(new Set([...prev, ...ids])));
  };

  const handleSaveCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanStartTime = normalizeTimeOnBlur(formStartTime, '00:00');
    const cleanEndTime = normalizeTimeOnBlur(formEndTime, '23:59');
    const startsAtIso = parseJalaliDateTimeToIso(formStartDate, cleanStartTime);
    const endsAtIso = parseJalaliDateTimeToIso(formEndDate, cleanEndTime);
    if (!startsAtIso || !endsAtIso) {
      toast('تاریخ شمسی و ساعت شروع و پایان کمپین را به‌صورت معتبر وارد کنید.', 'error');
      return;
    }

    setSavingCampaign(true);
    try {
      const payload: UpsertCashbackCampaignInput = {
        id: editingId,
        name: formName.trim(),
        description: formDesc.trim(),
        productIds: formProductIds,
        startsAt: startsAtIso,
        endsAt: endsAtIso,
        cashbackPercent: Number(sanitizeDecimalInput(formPercent)),
        maxRewardRial: formMaxRewardRial,
        validityDays: Math.round(Number(sanitizeIntegerInput(formValidityDays))),
        status: formStatus,
        channelScope: formChannelScope,
        autoAwardOnSepidarIngest: formAutoSepidar,
        priority: Math.round(Number(sanitizeIntegerInput(formPriority, true)) || 0),
      };
      await saveCashbackCampaignAdminApi(payload);
      toast(editingId ? 'کمپین کش‌بک با موفقیت ویرایش شد.' : 'کمپین کش‌بک جدید با موفقیت ایجاد شد.', 'success');
      setShowModal(false);
      await loadAll();
    } catch (err: any) {
      toast(err?.message || 'خطا در ذخیره کمپین کش‌بک', 'error');
    } finally {
      setSavingCampaign(false);
    }
  };

  const handleChangeStatus = async (c: CashbackCampaignRecord, next: CashbackCampaignStatus) => {
    try {
      await updateCashbackCampaignStatusAdminApi(c.id, next);
      toast(`وضعیت کمپین «${c.name}» به «${CASHBACK_CAMPAIGN_STATUS_LABELS_FA[next]}» تغییر یافت.`, 'success');
      await loadAll();
    } catch (err: any) {
      toast(err?.message || 'خطا در تغییر وضعیت کمپین', 'error');
    }
  };

  const handleDeleteCampaign = async (c: CashbackCampaignRecord) => {
    try {
      await deleteCashbackCampaignAdminApi(c.id);
      toast(`کمپین «${c.name}» حذف شد.`, 'success');
      await loadAll();
    } catch (err: any) {
      toast(err?.message || 'امکان حذف کمپین وجود ندارد.', 'error');
    }
  };

  const handleInspectWallet = async (mobile: string) => {
    setInspectBusy(true);
    try {
      const detail = await fetchCustomerWalletDetailAdminApi(mobile);
      setInspectedWallet({
        ...detail,
        customerName: detail.customerName || customerNameByMobile.get(detail.customerMobile),
      });
    } catch (err: any) {
      toast(err?.message || 'خطا در دریافت جزئیات کیف پول', 'error');
    } finally {
      setInspectBusy(false);
    }
  };

  const handleConfirmDeleteCashback = async () => {
    if (!confirmDeleteTarget) return;
    if (!canDeleteCashback) {
      toast('شما مجوز حذف کش‌بک مشتری را ندارید.', 'error');
      return;
    }
    const target = confirmDeleteTarget;
    const reason = deleteReason.trim() || undefined;
    const busyKey = target.kind === 'grant' ? target.grantId : `wallet:${target.customerMobile}`;
    setDeleteBusyKey(busyKey);
    try {
      if (target.kind === 'grant') {
        const res = await deleteCustomerCashbackGrantApi(target.grantId, reason);
        toast(
          res.mode === 'deleted'
            ? `کش‌بک «${target.campaignName}» به مبلغ ${formatMoneyFa(res.removedRial, 'toman')} به‌طور کامل حذف شد.`
            : `مانده مصرف‌نشده کش‌بک به مبلغ ${formatMoneyFa(res.removedRial, 'toman')} حذف و ابطال شد.`,
          'success'
        );
      } else {
        const res = await deleteCustomerWalletAllCashbackApi(target.customerMobile, reason);
        toast(
          `تعداد ${toFaDigits(res.deletedCount + res.voidedRemainingCount)} کش‌بک مشتری (${formatMoneyFa(res.removedRial, 'toman')}) حذف شد.`,
          'success'
        );
      }
      setConfirmDeleteTarget(null);
      setDeleteReason('');
      await loadAll();
      if (inspectedWallet && inspectedWallet.customerMobile === target.customerMobile) {
        const refreshed = await fetchCustomerWalletDetailAdminApi(target.customerMobile);
        setInspectedWallet({
          ...refreshed,
          customerName: refreshed.customerName || customerNameByMobile.get(refreshed.customerMobile),
        });
      }
    } catch (err: any) {
      toast(err?.message || 'خطا در حذف کش‌بک مشتری', 'error');
    } finally {
      setDeleteBusyKey(null);
    }
  };

  // POS Cashier Desk handlers (No OTP)
  const handlePosLookup = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!posMobile.trim()) {
      toast('شماره موبایل مشتری را وارد کنید.', 'error');
      return;
    }
    setPosLookupBusy(true);
    setLastPosReceipt(null);
    try {
      const w = await lookupWalletForPosDeskApi(posMobile.trim());
      setPosWallet({
        ...w,
        customerName: w.customerName || customerNameByMobile.get(w.customerMobile),
      });
      setPosCustomCreditRial(0);
    } catch (err: any) {
      toast(err?.message || 'خطا در استعلام کیف پول مشتری', 'error');
      setPosWallet(null);
    } finally {
      setPosLookupBusy(false);
    }
  };

  const effectivePosCreditToUse = useMemo(() => {
    if (!posWallet) return 0;
    const maxAllowed = Math.min(posWallet.availableRial, posInvoiceAmountRial || 0);
    if (posCustomCreditRial > 0) return Math.min(posCustomCreditRial, maxAllowed);
    return maxAllowed;
  }, [posWallet, posInvoiceAmountRial, posCustomCreditRial]);

  const handlePosDirectConsume = async () => {
    if (!posWallet) return;
    if (posInvoiceAmountRial <= 0) {
      toast('مبلغ کل فاکتور صندوق را وارد کنید.', 'error');
      return;
    }
    if (effectivePosCreditToUse <= 0) {
      toast('مشتری اعتبار قابل‌استفاده‌ای برای این فاکتور ندارد.', 'error');
      return;
    }
    setPosActionBusy(true);
    try {
      const res = await consumeWalletAtPosDeskApi({
        customerMobile: posWallet.customerMobile,
        invoiceAmountRial: posInvoiceAmountRial,
        requestedAmountRial: effectivePosCreditToUse,
        posInvoiceNumber: posInvoiceNumber.trim() || undefined,
        note: posNote.trim() || undefined,
      });
      setLastPosReceipt({
        consumedRial: res.consumedRial,
        payableAfterRial: res.payableAfterWalletRial,
        receiptCode: res.reservation.posReceiptCode || res.reservation.orderCode,
        mobile: posWallet.customerMobile,
        invoiceNumber: res.reservation.posInvoiceNumber,
      });
      toast(
        `مبلغ ${formatMoneyFa(res.consumedRial, 'toman')} از کیف پول مشتری کسر شد. همان مبلغ را به‌عنوان تخفیف در سپیدار اعمال کنید.`,
        'success'
      );
      const refreshed = await lookupWalletForPosDeskApi(posWallet.customerMobile);
      setPosWallet({
        ...refreshed,
        customerName: refreshed.customerName || customerNameByMobile.get(refreshed.customerMobile),
      });
      setPosInvoiceAmountRial(0);
      setPosCustomCreditRial(0);
      setPosInvoiceNumber('');
      setPosNote('');
      loadAll().catch(() => {});
    } catch (err: any) {
      toast(err?.message || 'خطا در مصرف اعتبار کیف پول', 'error');
    } finally {
      setPosActionBusy(false);
    }
  };

  const handlePosReserveOnly = async () => {
    if (!posWallet) return;
    if (posInvoiceAmountRial <= 0) {
      toast('مبلغ کل فاکتور صندوق را وارد کنید.', 'error');
      return;
    }
    setPosActionBusy(true);
    try {
      const res = await reserveWalletForPosDeskApi({
        customerMobile: posWallet.customerMobile,
        invoiceAmountRial: posInvoiceAmountRial,
        requestedAmountRial: effectivePosCreditToUse > 0 ? effectivePosCreditToUse : undefined,
        posInvoiceNumber: posInvoiceNumber.trim() || undefined,
        ttlMinutes: 15,
      });
      toast(
        `مبلغ ${formatMoneyFa(res.reservedRial, 'toman')} به مدت ۱۵ دقیقه رزرو شد (کد: ${res.reservation.posReceiptCode || res.reservation.orderCode}).`,
        'success'
      );
      const refreshed = await lookupWalletForPosDeskApi(posWallet.customerMobile);
      setPosWallet({
        ...refreshed,
        customerName: refreshed.customerName || customerNameByMobile.get(refreshed.customerMobile),
      });
    } catch (err: any) {
      toast(err?.message || 'خطا در رزرو اعتبار کیف پول', 'error');
    } finally {
      setPosActionBusy(false);
    }
  };

  const handlePosConfirmReservation = async (reservationId: string) => {
    if (!posWallet) return;
    setPosActionBusy(true);
    try {
      const res = await consumeWalletAtPosDeskApi({
        reservationId,
        posInvoiceNumber: posInvoiceNumber.trim() || undefined,
      });
      setLastPosReceipt({
        consumedRial: res.consumedRial,
        receiptCode: res.reservation.posReceiptCode || res.reservation.orderCode,
        mobile: posWallet.customerMobile,
        invoiceNumber: res.reservation.posInvoiceNumber,
      });
      toast(`رزرو به مبلغ ${formatMoneyFa(res.consumedRial, 'toman')} با موفقیت مصرف قطعی شد.`, 'success');
      const refreshed = await lookupWalletForPosDeskApi(posWallet.customerMobile);
      setPosWallet({
        ...refreshed,
        customerName: refreshed.customerName || customerNameByMobile.get(refreshed.customerMobile),
      });
      loadAll().catch(() => {});
    } catch (err: any) {
      toast(err?.message || 'خطا در نهایی‌سازی رزرو', 'error');
    } finally {
      setPosActionBusy(false);
    }
  };

  const handlePosReleaseReservation = async (reservationId: string) => {
    if (!posWallet) return;
    setPosActionBusy(true);
    try {
      const res = await releasePosDeskReservationApi(reservationId);
      toast(`مبلغ ${formatMoneyFa(res.releasedRial, 'toman')} به کیف پول مشتری بازگردانده شد.`, 'success');
      const refreshed = await lookupWalletForPosDeskApi(posWallet.customerMobile);
      setPosWallet({
        ...refreshed,
        customerName: refreshed.customerName || customerNameByMobile.get(refreshed.customerMobile),
      });
      loadAll().catch(() => {});
    } catch (err: any) {
      toast(err?.message || 'خطا در آزادسازی رزرو', 'error');
    } finally {
      setPosActionBusy(false);
    }
  };

  return (
    <div className="space-y-5" dir="rtl">
      {/* Header & KPI Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <Gift className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-base font-black text-slate-900 dark:text-white">
              کمپین‌های کش‌بک و کیف پول یکپارچه مشتریان
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              تعریف کمپین‌های پاداش خرید (فروشگاه آنلاین و صندوق سپیدار)، مصرف اعتبار پای صندوق و دفترکل دقیق کیف پول
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadAll}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            بروزرسانی
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors"
          >
            <Plus className="w-4 h-4" />
            ایجاد کمپین جدید
          </button>
        </div>
      </div>

      {/* Overview Cards */}
      {overview && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">کمپین‌های فعال</p>
            <p className="text-xl font-black text-emerald-600 dark:text-emerald-400 mt-1">
              {toFaDigits(overview.activeCampaigns)}
              <span className="text-xs font-medium text-slate-400 mr-1">
                از {toFaDigits(overview.totalCampaigns)}
              </span>
            </p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">کل پاداش تخصیص‌یافته</p>
            <p className="text-base font-black text-slate-900 dark:text-white mt-1">
              {formatMoneyFa(overview.totalGrantedRial, 'toman')}
            </p>
            <p className="text-[10px] text-slate-400 mt-0.5">
              آنلاین: {formatMoneyFa(overview.onlineGrantedRial, 'toman')} · سپیدار:{' '}
              {formatMoneyFa(overview.sepidarGrantedRial, 'toman')}
            </p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">اعتبار قابل‌مصرف فعلی</p>
            <p className="text-base font-black text-sky-600 dark:text-sky-400 mt-1">
              {formatMoneyFa(overview.totalAvailableRial, 'toman')}
            </p>
            <p className="text-[10px] text-slate-400 mt-0.5">
              {toFaDigits(overview.activeWalletCustomers)} مشتری دارای اعتبار · رزرو:{' '}
              {formatMoneyFa(overview.totalReservedRial, 'toman')}
            </p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">کل اعتبار مصرف‌شده</p>
            <p className="text-base font-black text-indigo-600 dark:text-indigo-400 mt-1">
              {formatMoneyFa(overview.totalConsumedRial, 'toman')}
            </p>
            <p className="text-[10px] text-slate-400 mt-0.5">
              آنلاین: {formatMoneyFa(overview.onlineConsumedRial, 'toman')} · صندوق:{' '}
              {formatMoneyFa(overview.posDeskConsumedRial, 'toman')}
            </p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">اعتبار منقضی‌شده</p>
            <p className="text-base font-black text-rose-600 dark:text-rose-400 mt-1">
              {formatMoneyFa(overview.totalExpiredRial, 'toman')}
            </p>
          </div>
        </div>
      )}

      {/* Inner Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        <button
          type="button"
          onClick={() => setInnerTab('campaigns')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
            innerTab === 'campaigns'
              ? 'bg-emerald-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
          }`}
        >
          <Gift className="w-4 h-4" />
          کمپین‌های کش‌بک ({toFaDigits(campaigns.length)})
        </button>
        <button
          type="button"
          onClick={() => setInnerTab('grants')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
            innerTab === 'grants'
              ? 'bg-sky-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
          }`}
        >
          <Receipt className="w-4 h-4" />
          جدول کش‌بک مشتریان ({toFaDigits(grants.length)})
        </button>
        <button
          type="button"
          onClick={() => setInnerTab('pos_desk')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
            innerTab === 'pos_desk'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
          }`}
        >
          <Store className="w-4 h-4" />
          میز مصرف اعتبار صندوق (سپیدار)
        </button>
        <button
          type="button"
          onClick={() => setInnerTab('wallets')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
            innerTab === 'wallets'
              ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
          }`}
        >
          <Wallet className="w-4 h-4" />
          کیف پول مشتریان و دفترکل ({toFaDigits(wallets.length)})
        </button>
      </div>

      {/* TAB 1: Campaigns Management */}
      {innerTab === 'campaigns' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="جستجو در نام یا توضیحات کمپین..."
                className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100"
              />
            </div>
            <div className="flex items-center gap-1.5">
              {(['all', 'active', 'draft', 'paused', 'ended'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                    statusFilter === st
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {st === 'all' ? 'همه' : CASHBACK_CAMPAIGN_STATUS_LABELS_FA[st]}
                </button>
              ))}
            </div>
          </div>

          {campaigns.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-10 text-center">
              <Gift className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                هنوز کمپین کش‌بکی تعریف نشده است
              </p>
              <p className="text-xs text-slate-500 mt-1">
                با دکمه «ایجاد کمپین جدید»، محصولات مشمول، درصد کش‌بک، سقف پاداش و مدت اعتبار را مشخص کنید.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {campaigns.map((c) => (
                <div
                  key={c.id}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-col justify-between gap-4 shadow-sm"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-black text-slate-900 dark:text-white">{c.name}</h3>
                          <span
                            className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${STATUS_BADGE_CLASS[c.status]}`}
                          >
                            {CASHBACK_CAMPAIGN_STATUS_LABELS_FA[c.status]}
                          </span>
                        </div>
                        {c.description && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{c.description}</p>
                        )}
                      </div>
                      <div className="text-left shrink-0 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-xl px-3 py-1.5">
                        <div className="text-lg font-black text-emerald-700 dark:text-emerald-300">
                          {toFaDigits(c.cashbackPercent)}٪
                        </div>
                        <div className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80">
                          سقف: {formatMoneyFa(c.maxRewardRial, 'toman')}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] bg-slate-50 dark:bg-slate-800/60 rounded-xl p-3">
                      <div>
                        <span className="text-slate-400 block">تاریخ شروع</span>
                        <span className="font-bold text-slate-700 dark:text-slate-200">
                          {formatIranJalaliDateTime(c.startsAt)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">تاریخ پایان</span>
                        <span className="font-bold text-slate-700 dark:text-slate-200">
                          {formatIranJalaliDateTime(c.endsAt)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">اعتبار پاداش پس از تخصیص</span>
                        <span className="font-bold text-slate-700 dark:text-slate-200">
                          {toFaDigits(c.validityDays)} روز
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">کانال اجرا</span>
                        <span className="font-bold text-slate-700 dark:text-slate-200">
                          {CASHBACK_CHANNEL_LABELS_FA[c.channelScope]}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">محصولات مشمول</span>
                        <span className="font-bold text-slate-700 dark:text-slate-200">
                          {toFaDigits(c.productIds.length)} محصول
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">عملکرد تاکنون</span>
                        <span className="font-bold text-emerald-700 dark:text-emerald-400">
                          {toFaDigits(c.stats?.grantsCount || 0)} سفارش ·{' '}
                          {formatMoneyFa(c.stats?.totalGrantedRial || 0, 'toman')}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {c.productIds.slice(0, 6).map((pid) => (
                        <span
                          key={pid}
                          className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                        >
                          {productNameMap.get(pid) || pid}
                        </span>
                      ))}
                      {c.productIds.length > 6 && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-slate-700 text-slate-600 dark:text-slate-200">
                          +{toFaDigits(c.productIds.length - 6)} محصول دیگر
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-1.5">
                      {c.status !== 'active' && c.status !== 'ended' && (
                        <button
                          type="button"
                          onClick={() => handleChangeStatus(c, 'active')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold"
                        >
                          <Play className="w-3.5 h-3.5" />
                          فعال‌سازی
                        </button>
                      )}
                      {c.status === 'active' && (
                        <button
                          type="button"
                          onClick={() => handleChangeStatus(c, 'paused')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          توقف موقت
                        </button>
                      )}
                      {c.status !== 'ended' && (
                        <button
                          type="button"
                          onClick={() => handleChangeStatus(c, 'ended')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-[11px] font-bold hover:bg-rose-100"
                        >
                          <Square className="w-3 h-3" />
                          پایان کمپین
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditModal(c)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        ویرایش
                      </button>
                      {(c.stats?.grantsCount || 0) === 0 && (
                        <button
                          type="button"
                          onClick={() => handleDeleteCampaign(c)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 text-[11px] font-bold hover:bg-rose-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          حذف
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Cashier POS Wallet Desk (No OTP) */}
      {innerTab === 'pos_desk' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <Store className="w-4 h-4 text-indigo-600" />
                  استعلام و مصرف اعتبار مشتری پای صندوق سپیدار
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  شماره موبایل مشتری را وارد کنید؛ بدون نیاز به پیامک OTP می‌توانید اعتبار قابل‌استفاده را کسر کرده و همان مبلغ را به‌عنوان تخفیف در صندوق سپیدار اعمال کنید.
                </p>
              </div>

              <form onSubmit={handlePosLookup} className="flex gap-2">
                <input
                  type="tel"
                  dir="ltr"
                  value={posMobile}
                  onChange={(e) => setPosMobile(e.target.value)}
                  placeholder="09123456789"
                  className="flex-1 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-bold text-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  disabled={posLookupBusy}
                  className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shrink-0"
                >
                  {posLookupBusy ? 'در حال استعلام...' : 'استعلام کیف پول'}
                </button>
              </form>

              {lastPosReceipt && (
                <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-700 rounded-2xl p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-black text-emerald-800 dark:text-emerald-200">
                      <CheckCircle2 className="w-4 h-4" />
                      اعتبار با موفقیت کسر شد
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(lastPosReceipt.receiptCode).catch(() => {});
                        setCopiedReceipt(true);
                        setTimeout(() => setCopiedReceipt(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 text-[11px] font-bold text-emerald-700"
                    >
                      {copiedReceipt ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {lastPosReceipt.receiptCode}
                    </button>
                  </div>
                  <p className="text-xs text-emerald-900 dark:text-emerald-100">
                    مبلغ تخفیف جهت ثبت در صندوق سپیدار:{' '}
                    <strong className="text-sm font-black">
                      {formatMoneyFa(lastPosReceipt.consumedRial, 'toman')}
                    </strong>{' '}
                    ({toFaDigits(lastPosReceipt.consumedRial.toLocaleString('en-US'))} ریال)
                  </p>
                  {lastPosReceipt.payableAfterRial !== undefined && (
                    <p className="text-xs text-emerald-800 dark:text-emerald-200">
                      مانده قابل‌پرداخت مشتری در صندوق:{' '}
                      <strong>{formatMoneyFa(lastPosReceipt.payableAfterRial, 'toman')}</strong>
                    </p>
                  )}
                </div>
              )}

              {posWallet && (
                <div className="space-y-4 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 rounded-xl p-3.5">
                    <div>
                      <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                        {posWallet.customerName || 'مشتری'} ·{' '}
                        <span dir="ltr" className="font-mono">
                          {posWallet.customerMobile}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        موجودی قابل‌استفاده (بر اساس نزدیک‌ترین انقضا کسر می‌شود):
                      </p>
                    </div>
                    <div className="text-left">
                      <p className="text-lg font-black text-indigo-700 dark:text-indigo-300">
                        {formatMoneyFa(posWallet.availableRial, 'toman')}
                      </p>
                      {posWallet.reservedRial > 0 && (
                        <p className="text-[10px] text-amber-600 font-bold">
                          در حال رزرو: {formatMoneyFa(posWallet.reservedRial, 'toman')}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                        مبلغ کل فاکتور صندوق (به ریال)
                      </label>
                      <RialInput
                        value={posInvoiceAmountRial}
                        onValueChange={setPosInvoiceAmountRial}
                        hideZero
                        placeholder="مثلاً 5,000,000"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-bold font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                          مبلغ اعتبار دلخواه (خالی = حداکثر مجاز)
                        </label>
                        <RialInput
                          value={posCustomCreditRial}
                          onValueChange={setPosCustomCreditRial}
                          hideZero
                          placeholder="حداکثر ممکن"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-mono text-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                          شماره فاکتور سپیدار (اختیاری)
                        </label>
                        <input
                          type="text"
                          value={posInvoiceNumber}
                          onChange={(e) => setPosInvoiceNumber(e.target.value)}
                          placeholder="مثلاً 140300542"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                        توضیح صندوقدار (اختیاری)
                      </label>
                      <input
                        type="text"
                        value={posNote}
                        onChange={(e) => setPosNote(e.target.value)}
                        placeholder="توضیحات تکمیلی..."
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                      />
                    </div>

                    {posInvoiceAmountRial > 0 && (
                      <div className="bg-slate-50 dark:bg-slate-800/70 rounded-xl p-3 text-xs space-y-1">
                        <div className="flex justify-between">
                          <span className="text-slate-500">اعتبار قابل کسر از کیف پول:</span>
                          <span className="font-black text-emerald-600">
                            {formatMoneyFa(effectivePosCreditToUse, 'toman')}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-500">مبلغ قابل‌پرداخت نهایی در صندوق:</span>
                          <span className="font-black text-slate-900 dark:text-white">
                            {formatMoneyFa(Math.max(0, posInvoiceAmountRial - effectivePosCreditToUse), 'toman')}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={posActionBusy || effectivePosCreditToUse <= 0}
                        onClick={handlePosDirectConsume}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        کسر فوری اعتبار و صدور کد تخفیف
                      </button>
                      <button
                        type="button"
                        disabled={posActionBusy || effectivePosCreditToUse <= 0}
                        onClick={handlePosReserveOnly}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-50 text-amber-800 text-xs font-bold"
                      >
                        <Clock className="w-4 h-4" />
                        رزرو موقت (۱۵ دقیقه)
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right side: Active Grants + Active POS Reservations */}
          <div className="lg:col-span-7 space-y-4">
            {posWallet ? (
              <>
                {posWallet.activeReservations.length > 0 && (
                  <div className="bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-2xl p-4 space-y-3">
                    <h4 className="text-xs font-black text-amber-900 dark:text-amber-200">
                      رزروهای فعال این مشتری ({toFaDigits(posWallet.activeReservations.length)})
                    </h4>
                    <div className="space-y-2">
                      {posWallet.activeReservations.map((r) => (
                        <div
                          key={r.id}
                          className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900 rounded-xl p-3 border border-amber-200/80 dark:border-amber-800"
                        >
                          <div className="text-xs">
                            <p className="font-black text-slate-900 dark:text-white">
                              {formatMoneyFa(r.totalReservedRial, 'toman')}{' '}
                              <span className="text-[11px] font-mono text-slate-500">
                                ({r.posReceiptCode || r.orderCode})
                              </span>
                            </p>
                            <p className="text-[11px] text-slate-500">
                              کانال: {r.channel === 'pos_desk' ? 'میز صندوق' : 'سفارش آنلاین'} · ثبت:{' '}
                              {formatIranJalaliDateTime(r.createdAt)}
                            </p>
                          </div>
                          {r.channel === 'pos_desk' && (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={posActionBusy}
                                onClick={() => handlePosConfirmReservation(r.id)}
                                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-[11px] font-bold"
                              >
                                مصرف قطعی
                              </button>
                              <button
                                type="button"
                                disabled={posActionBusy}
                                onClick={() => handlePosReleaseReservation(r.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 text-rose-600 text-[11px] font-bold"
                              >
                                <RotateCcw className="w-3 h-3" />
                                آزادسازی
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
                  <h4 className="text-xs font-black text-slate-900 dark:text-white">
                    اعتبارهای فعال مشتری (به ترتیب اولویت مصرف FEFO — نزدیک‌ترین انقضا اول)
                  </h4>
                  {posWallet.activeGrants.length === 0 ? (
                    <p className="text-xs text-slate-400 py-4 text-center">
                      اعتبار فعالی برای این شماره ثبت نشده است.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {posWallet.activeGrants.map((g, idx) => (
                        <div
                          key={g.id}
                          className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700"
                        >
                          <div>
                            <p className="text-xs font-bold text-slate-900 dark:text-white">
                              {toFaDigits(idx + 1)}. {g.campaignName}
                              <span className="text-[10px] font-normal text-slate-500 mr-2">
                                ({WALLET_SOURCE_CHANNEL_LABELS_FA[g.sourceChannel]})
                              </span>
                            </p>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              انقضا:{' '}
                              <strong className="text-rose-600 dark:text-rose-400">
                                {formatIranJalaliDateTime(g.expiresAt)}
                              </strong>{' '}
                              · سفارش: {g.sourceOrderCode}
                            </p>
                          </div>
                          <div className="text-left">
                            <p className="text-sm font-black text-emerald-600 dark:text-emerald-400">
                              {formatMoneyFa(g.remainingRial, 'toman')}
                            </p>
                            <p className="text-[10px] text-slate-400">
                              از {formatMoneyFa(g.initialRial, 'toman')}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-12 text-center">
                <Wallet className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
                <p className="text-sm font-bold text-slate-600 dark:text-slate-300">
                  شماره موبایل مشتری را در سمت راست جستجو کنید
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  موجودی قابل‌استفاده، تاریخ انقضای هر پاداش و رزروهای فعال به‌صورت لحظه‌ای نمایش داده می‌شوند.
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2b: Customer Cashback Grants Table (with Source Sale Details) */}
      {innerTab === 'grants' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={grantSearch}
                onChange={(e) => setGrantSearch(e.target.value)}
                placeholder="جستجو با موبایل، نام کمپین یا شماره سفارش/فاکتور..."
                className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
            </div>
            <select
              value={grantStatusFilter}
              onChange={(e) => setGrantStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold"
            >
              <option value="all">همه وضعیت‌ها</option>
              <option value="active">فعال</option>
              <option value="exhausted">مصرف‌شده</option>
              <option value="expired">منقضی‌شده</option>
            </select>
            <select
              value={grantChannelFilter}
              onChange={(e) => setGrantChannelFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold"
            >
              <option value="all">همه کانال‌ها</option>
              <option value="online">فروشگاه آنلاین</option>
              <option value="pos_sepidar">صندوق حضوری سپیدار</option>
              <option value="pos_erp">فروش حضوری ERP</option>
              <option value="manual">تخصیص سیستمی</option>
            </select>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 font-bold border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-3 px-4">مشتری / موبایل</th>
                    <th className="py-3 px-4">کمپین کش‌بک</th>
                    <th className="py-3 px-4">اطلاعات فروش مبدأ</th>
                    <th className="py-3 px-4">مبلغ کش‌بک (اولیه / مانده)</th>
                    <th className="py-3 px-4">وضعیت / انقضا</th>
                    <th className="py-3 px-4">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {grants.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        موردی در جدول کش‌بک مشتریان یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    grants.map((g) => {
                      const sale = g.saleDetails;
                      const displayName =
                        g.customerName ||
                        customerNameByMobile.get(g.customerMobile) ||
                        sale?.customerName ||
                        'مشتری';
                      const isExpanded = expandedGrantSaleId === g.id;
                      const canDeleteThisGrant =
                        canDeleteCashback &&
                        g.reservedRial === 0 &&
                        (g.remainingRial > 0 || g.consumedRial === 0);

                      return (
                        <React.Fragment key={g.id}>
                          <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 align-top">
                            <td className="py-3 px-4">
                              <div className="font-bold text-slate-900 dark:text-white">{displayName}</div>
                              <div dir="ltr" className="text-[11px] font-mono text-slate-500 text-right">
                                {g.customerMobile}
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-bold text-slate-900 dark:text-white">{g.campaignName}</div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {toFaDigits(g.campaignSnapshot?.cashbackPercent || 0)}٪ ·{' '}
                                {WALLET_SOURCE_CHANNEL_LABELS_FA[g.sourceChannel] || g.sourceChannel}
                              </div>
                              <div className="text-[10px] text-slate-400 mt-0.5">
                                تخصیص: {formatIranJalaliDateTime(g.grantedAt)}
                              </div>
                            </td>
                            <td className="py-3 px-4 min-w-[260px]">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 font-mono text-[11px] font-bold text-sky-800 dark:text-sky-200">
                                  <Receipt className="w-3 h-3" />
                                  {sale?.invoiceNumber || sale?.sourceOrderCode || g.sourceOrderCode || g.sourceOrderId}
                                </span>
                                <span className="text-[11px] font-bold text-slate-800 dark:text-slate-100">
                                  {formatMoneyFa(sale?.netTotalRial ?? g.eligibleAmountRial, 'toman')}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-500 mt-1">
                                تاریخ فروش:{' '}
                                {sale?.saleJalaliDate ||
                                  (sale?.saleDate
                                    ? formatIranJalaliDateTime(sale.saleDate)
                                    : formatIranJalaliDateTime(g.grantedAt))}
                                {sale?.paymentMethod ? ` · ${sale.paymentMethod}` : ''}
                              </div>
                              {sale && sale.items && sale.items.length > 0 && (
                                <div className="mt-1 flex flex-wrap items-center gap-1">
                                  {sale.items.slice(0, 2).map((it, idx) => (
                                    <span
                                      key={`${g.id}-it-${idx}`}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] text-slate-700 dark:text-slate-300"
                                    >
                                      {it.productName} × {toFaDigits(it.quantity)}
                                    </span>
                                  ))}
                                  {sale.items.length > 2 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedGrantSaleId(isExpanded ? null : g.id)
                                      }
                                      className="text-[10px] font-bold text-sky-600 hover:underline px-1"
                                    >
                                      {isExpanded
                                        ? 'بستن جزئیات'
                                        : `+${toFaDigits(sale.items.length - 2)} قلم دیگر`}
                                    </button>
                                  )}
                                  {sale.items.length <= 2 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedGrantSaleId(isExpanded ? null : g.id)
                                      }
                                      className="text-[10px] font-bold text-sky-600 hover:underline px-1"
                                    >
                                      {isExpanded ? 'بستن جزئیات' : 'جزئیات فروش'}
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <div className="font-black text-emerald-600 dark:text-emerald-400">
                                مانده: {formatMoneyFa(g.remainingRial, 'toman')}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                اولیه: {formatMoneyFa(g.initialRial, 'toman')}
                              </div>
                              {g.consumedRial > 0 && (
                                <div className="text-[10px] text-indigo-600 dark:text-indigo-400">
                                  مصرف‌شده: {formatMoneyFa(g.consumedRial, 'toman')}
                                </div>
                              )}
                              {g.reservedRial > 0 && (
                                <div className="text-[10px] text-amber-600">
                                  رزروشده: {formatMoneyFa(g.reservedRial, 'toman')}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              <span
                                className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                                  GRANT_STATUS_BADGE_CLASS[g.status]
                                }`}
                              >
                                {GRANT_STATUS_LABEL_FA[g.status]}
                              </span>
                              <div className="text-[10px] text-slate-500 mt-1">
                                انقضا: {formatIranJalaliDateOnly(g.expiresAt)}
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={inspectBusy}
                                  onClick={() => handleInspectWallet(g.customerMobile)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 font-bold"
                                >
                                  <History className="w-3.5 h-3.5" />
                                  کیف پول
                                </button>
                                {canDeleteThisGrant && (
                                  <button
                                    type="button"
                                    disabled={deleteBusyKey === g.id}
                                    onClick={() => {
                                      setDeleteReason('');
                                      setConfirmDeleteTarget({
                                        kind: 'grant',
                                        grantId: g.id,
                                        campaignName: g.campaignName,
                                        customerMobile: g.customerMobile,
                                        customerName: displayName,
                                        sourceOrderCode:
                                          sale?.invoiceNumber ||
                                          sale?.sourceOrderCode ||
                                          g.sourceOrderCode ||
                                          g.sourceOrderId,
                                        remainingRial: g.remainingRial,
                                        consumedRial: g.consumedRial,
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 font-bold"
                                    title={
                                      g.consumedRial > 0
                                        ? 'حذف مانده مصرف‌نشده این کش‌بک'
                                        : 'حذف کامل کش‌بک مشتری'
                                    }
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    {g.consumedRial > 0 ? 'حذف مانده' : 'حذف کش‌بک'}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                          {isExpanded && sale && (
                            <tr className="bg-slate-50/70 dark:bg-slate-800/30">
                              <td colSpan={6} className="px-4 pb-3 pt-1">
                                <SaleDetailsInlineCard sale={sale} />
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Customer Wallets Directory & Ledger */}
      {innerTab === 'wallets' && (
        <div className="space-y-4">
          <div className="relative max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={walletSearch}
              onChange={(e) => setWalletSearch(e.target.value)}
              placeholder="جستجو با شماره موبایل مشتری..."
              className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            />
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 font-bold border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-3 px-4">مشتری / موبایل</th>
                    <th className="py-3 px-4">موجودی قابل‌مصرف</th>
                    <th className="py-3 px-4">رزروشده</th>
                    <th className="py-3 px-4">کل دریافتی</th>
                    <th className="py-3 px-4">کل مصرف‌شده</th>
                    <th className="py-3 px-4">منقضی‌شده</th>
                    <th className="py-3 px-4">نزدیک‌ترین انقضا</th>
                    <th className="py-3 px-4">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {wallets.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400">
                        هنوز هیچ تراکنش کیف پولی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    wallets.map((w) => {
                      const displayName = customerNameByMobile.get(w.customerMobile) || 'مشتری';
                      return (
                        <tr key={w.customerMobile} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900 dark:text-white">{displayName}</div>
                            <div dir="ltr" className="text-[11px] font-mono text-slate-500 text-right">
                              {w.customerMobile}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-black text-emerald-600 dark:text-emerald-400">
                            {formatMoneyFa(w.availableRial, 'toman')}
                          </td>
                          <td className="py-3 px-4 font-bold text-amber-600">
                            {formatMoneyFa(w.reservedRial, 'toman')}
                          </td>
                          <td className="py-3 px-4">{formatMoneyFa(w.totalEarnedRial, 'toman')}</td>
                          <td className="py-3 px-4">{formatMoneyFa(w.totalSpentRial, 'toman')}</td>
                          <td className="py-3 px-4 text-rose-500">{formatMoneyFa(w.totalExpiredRial, 'toman')}</td>
                          <td className="py-3 px-4 text-[11px] text-slate-500">
                            {w.nearestExpiryAt ? formatIranJalaliDateOnly(w.nearestExpiryAt) : '—'}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={inspectBusy}
                                onClick={() => handleInspectWallet(w.customerMobile)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 font-bold"
                              >
                                <History className="w-3.5 h-3.5" />
                                دفترکل و جزئیات
                              </button>
                              {canDeleteCashback && (w.availableRial > 0 || w.totalEarnedRial > 0) && (
                                <button
                                  type="button"
                                  disabled={deleteBusyKey === `wallet:${w.customerMobile}`}
                                  onClick={() => {
                                    setDeleteReason('');
                                    setConfirmDeleteTarget({
                                      kind: 'wallet',
                                      customerMobile: w.customerMobile,
                                      customerName: displayName,
                                      availableRial: w.availableRial,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 font-bold"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  حذف کش‌بک‌ها
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Campaign Modal */}
      {showModal && (
        <div className="fixed inset-0 overflow-y-auto z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                {editingId ? 'ویرایش کمپین کش‌بک' : 'ایجاد کمپین کش‌بک جدید'}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCampaign} className="overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    نام کمپین *
                  </label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="مثلاً کمپین کش‌بک ۱۰٪ کیک و شیرینی آخر هفته"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    توضیحات کمپین
                  </label>
                  <textarea
                    rows={2}
                    value={formDesc}
                    onChange={(e) => setFormDesc(e.target.value)}
                    placeholder="توضیحات کوتاه برای مدیریت و گزارش‌ها..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    تاریخ و ساعت شروع *
                  </label>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <ShamsiDatePicker
                        value={formStartDate}
                        onChange={setFormStartDate}
                        placeholder="انتخاب تاریخ شروع"
                        popoverAlign="right"
                        buttonClassName="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-white flex items-center justify-between gap-2 hover:border-emerald-500 transition-colors"
                      />
                    </div>
                    <input
                      type="text"
                      inputMode="numeric"
                      dir="ltr"
                      maxLength={5}
                      required
                      value={formStartTime}
                      onChange={(e) => setFormStartTime(sanitizeTimeTyping(e.target.value))}
                      onBlur={() => setFormStartTime((prev) => normalizeTimeOnBlur(prev, '00:00'))}
                      placeholder="00:00"
                      title="ساعت شروع (مثلاً 00:00)"
                      className="w-20 shrink-0 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono font-bold text-center text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    تاریخ و ساعت پایان *
                  </label>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <ShamsiDatePicker
                        value={formEndDate}
                        onChange={setFormEndDate}
                        placeholder="انتخاب تاریخ پایان"
                        popoverAlign="left"
                        minDate={formStartDate || undefined}
                        buttonClassName="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-white flex items-center justify-between gap-2 hover:border-emerald-500 transition-colors"
                      />
                    </div>
                    <input
                      type="text"
                      inputMode="numeric"
                      dir="ltr"
                      maxLength={5}
                      required
                      value={formEndTime}
                      onChange={(e) => setFormEndTime(sanitizeTimeTyping(e.target.value))}
                      onBlur={() => setFormEndTime((prev) => normalizeTimeOnBlur(prev, '23:59'))}
                      placeholder="23:59"
                      title="ساعت پایان (مثلاً 23:59)"
                      className="w-20 shrink-0 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono font-bold text-center text-slate-900 dark:text-white"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    درصد کش‌بک (۱ تا ۱۰۰) *
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    dir="ltr"
                    placeholder="مثلاً 10"
                    value={formPercent}
                    onChange={(e) => setFormPercent(sanitizeDecimalInput(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    سقف پاداش برای هر سفارش (ریال) *
                  </label>
                  <RialInput
                    value={formMaxRewardRial}
                    onValueChange={setFormMaxRewardRial}
                    placeholder="مثلاً 2,000,000"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                    معادل {formatMoneyFa(formMaxRewardRial, 'toman')}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    مدت اعتبار پاداش پس از تخصیص (روز) *
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    dir="ltr"
                    placeholder="مثلاً 30"
                    value={formValidityDays}
                    onChange={(e) => setFormValidityDays(sanitizeIntegerInput(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    وضعیت کمپین
                  </label>
                  <select
                    value={formStatus}
                    onChange={(e) => setFormStatus(e.target.value as CashbackCampaignStatus)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-white"
                  >
                    <option value="draft">پیش‌نویس</option>
                    <option value="active">فعال</option>
                    <option value="paused">متوقف‌شده</option>
                    <option value="ended">پایان‌یافته</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    کانال‌های مشمول
                  </label>
                  <select
                    value={formChannelScope}
                    onChange={(e) => setFormChannelScope(e.target.value as CashbackChannelScope)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-white"
                  >
                    <option value="both">همه‌کاناله (فروشگاه آنلاین + صندوق سپیدار)</option>
                    <option value="online">فقط فروشگاه آنلاین</option>
                    <option value="pos">فقط خرید حضوری (صندوق سپیدار)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    اولویت شکستن تساوی (عدد بزرگ‌تر)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    dir="ltr"
                    placeholder="0"
                    value={formPriority}
                    onChange={(e) => setFormPriority(sanitizeIntegerInput(e.target.value, true))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {formChannelScope !== 'online' && (
                <label className="flex items-center gap-2 p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formAutoSepidar}
                    onChange={(e) => setFormAutoSepidar(e.target.checked)}
                    className="rounded border-indigo-400"
                  />
                  <span className="font-bold text-indigo-900 dark:text-indigo-200">
                    تخصیص خودکار کش‌بک به محض ورود فاکتور قطعی و تسویه‌شده از Agent صندوق سپیدار
                  </span>
                </label>
              )}

              {/* Eligible Products Multi-Select */}
              <div className="space-y-2 border border-slate-200 dark:border-slate-700 rounded-xl p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-black text-slate-800 dark:text-slate-100">
                    محصولات مشمول کمپین ({toFaDigits(formProductIds.length)} مورد انتخاب‌شده) *
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={selectAllFilteredProducts}
                      className="text-[11px] font-bold text-emerald-600 hover:underline"
                    >
                      انتخاب همه نمایش‌داده‌شده‌ها
                    </button>
                    {formProductIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setFormProductIds([])}
                        className="text-[11px] font-bold text-rose-500 hover:underline"
                      >
                        پاک کردن همه
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="text"
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="جستجوی نام، کد یا بارکد محصول..."
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-white"
                />
                <div className="max-h-48 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                  {filteredProductsForPicker.length === 0 ? (
                    <div className="sm:col-span-2 py-4 text-center text-xs text-slate-400">
                      هیچ کالایی با عبارت «{productSearch}» یافت نشد.
                    </div>
                  ) : (
                    filteredProductsForPicker.map((p) => {
                      const checked = formProductIds.includes(p.id);
                      return (
                        <label
                          key={p.id}
                          className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                            checked
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-100 font-bold'
                              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleProductSelection(p.id)}
                            className="rounded"
                          />
                          <span className="truncate flex-1">{p.name}</span>
                          {p.code && (
                            <span className="text-[10px] font-mono text-slate-400 shrink-0">
                              {toFaDigits(p.code)}
                            </span>
                          )}
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={savingCampaign}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black"
                >
                  {savingCampaign ? 'در حال ذخیره...' : editingId ? 'ذخیره تغییرات' : 'ایجاد کمپین'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Wallet Ledger Inspector Modal */}
      {inspectedWallet && (
        <div className="fixed inset-0 overflow-y-auto z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl w-full max-w-4xl max-h-[88vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  کیف پول و دفترکل تراکنش‌ها — {inspectedWallet.customerName || 'مشتری'}
                </h3>
                <p dir="ltr" className="text-xs font-mono text-slate-500 text-right">
                  {inspectedWallet.customerMobile}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {canDeleteCashback &&
                  (inspectedWallet.availableRial > 0 ||
                    (inspectedWallet.allGrants || inspectedWallet.activeGrants).some(
                      (g) => g.reservedRial === 0 && (g.remainingRial > 0 || g.status !== 'exhausted')
                    )) && (
                    <button
                      type="button"
                      disabled={deleteBusyKey === `wallet:${inspectedWallet.customerMobile}`}
                      onClick={() => {
                        setDeleteReason('');
                        setConfirmDeleteTarget({
                          kind: 'wallet',
                          customerMobile: inspectedWallet.customerMobile,
                          customerName: inspectedWallet.customerName || 'مشتری',
                          availableRial: inspectedWallet.availableRial,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-xs font-bold"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      حذف کش‌بک‌های مشتری
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setInspectedWallet(null)}
                  className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="overflow-y-auto p-5 space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                  <span className="text-slate-500 block">قابل‌مصرف</span>
                  <strong className="text-sm font-black text-emerald-700 dark:text-emerald-300">
                    {formatMoneyFa(inspectedWallet.availableRial, 'toman')}
                  </strong>
                </div>
                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
                  <span className="text-slate-500 block">رزروشده</span>
                  <strong className="text-sm font-black text-amber-700 dark:text-amber-300">
                    {formatMoneyFa(inspectedWallet.reservedRial, 'toman')}
                  </strong>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <span className="text-slate-500 block">کل پاداش</span>
                  <strong className="text-sm font-black text-slate-900 dark:text-white">
                    {formatMoneyFa(inspectedWallet.totalEarnedRial, 'toman')}
                  </strong>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <span className="text-slate-500 block">کل مصرف‌شده</span>
                  <strong className="text-sm font-black text-indigo-600">
                    {formatMoneyFa(inspectedWallet.totalSpentRial, 'toman')}
                  </strong>
                </div>
              </div>

              <div>
                <h4 className="text-xs font-black text-slate-800 dark:text-slate-200 mb-2">
                  پاداش‌های کش‌بک مشتری و اطلاعات فروش مبدأ
                </h4>
                {(() => {
                  const modalGrants =
                    inspectedWallet.allGrants && inspectedWallet.allGrants.length > 0
                      ? inspectedWallet.allGrants
                      : inspectedWallet.activeGrants;
                  if (modalGrants.length === 0) {
                    return <p className="text-xs text-slate-400">پاداش کش‌بکی ثبت نشده است.</p>;
                  }
                  return (
                    <div className="space-y-2.5">
                      {modalGrants.map((g) => {
                        const consumedEst = Math.max(
                          0,
                          g.initialRial - g.remainingRial - g.reservedRial
                        );
                        const canDeleteGrant =
                          canDeleteCashback &&
                          g.reservedRial === 0 &&
                          (g.remainingRial > 0 || consumedEst === 0);
                        return (
                          <div
                            key={g.id}
                            className="text-xs p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/70"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-black text-slate-900 dark:text-white">
                                  {g.campaignName}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${
                                    GRANT_STATUS_BADGE_CLASS[g.status]
                                  }`}
                                >
                                  {GRANT_STATUS_LABEL_FA[g.status]}
                                </span>
                                <span className="text-[11px] text-slate-500">
                                  ({toFaDigits(g.campaignSnapshot?.cashbackPercent || 0)}٪) ·{' '}
                                  {WALLET_SOURCE_CHANNEL_LABELS_FA[g.sourceChannel] || g.sourceChannel}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <div className="text-left">
                                  <span className="font-black text-emerald-600 dark:text-emerald-400">
                                    مانده: {formatMoneyFa(g.remainingRial, 'toman')}
                                  </span>
                                  <span className="text-[10px] text-slate-400 mr-2">
                                    (اولیه: {formatMoneyFa(g.initialRial, 'toman')})
                                  </span>
                                </div>
                                {canDeleteGrant && (
                                  <button
                                    type="button"
                                    disabled={deleteBusyKey === g.id}
                                    onClick={() => {
                                      setDeleteReason('');
                                      setConfirmDeleteTarget({
                                        kind: 'grant',
                                        grantId: g.id,
                                        campaignName: g.campaignName,
                                        customerMobile: g.customerMobile,
                                        customerName: inspectedWallet.customerName || 'مشتری',
                                        sourceOrderCode:
                                          g.saleDetails?.invoiceNumber ||
                                          g.saleDetails?.sourceOrderCode ||
                                          g.sourceOrderCode ||
                                          g.sourceOrderId,
                                        remainingRial: g.remainingRial,
                                        consumedRial: consumedEst,
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-[11px] font-bold"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                    {consumedEst > 0 ? 'حذف مانده' : 'حذف'}
                                  </button>
                                )}
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-500 mt-1">
                              <span>تاریخ تخصیص: {formatIranJalaliDateTime(g.grantedAt)}</span>
                              <span>انقضا: {formatIranJalaliDateTime(g.expiresAt)}</span>
                            </div>
                            {g.saleDetails ? (
                              <SaleDetailsInlineCard sale={g.saleDetails} />
                            ) : (
                              <div className="mt-1.5 text-[11px] text-slate-500">
                                شماره سفارش/فاکتور مبدأ:{' '}
                                <span dir="ltr" className="font-mono font-bold">
                                  {g.sourceOrderCode || g.sourceOrderId}
                                </span>{' '}
                                · مبلغ مشمول: {formatMoneyFa(g.eligibleAmountRial, 'toman')}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>

              <div>
                <h4 className="text-xs font-black text-slate-800 dark:text-slate-200 mb-2">
                  دفترکل تراکنش‌های کیف پول (همراه با اطلاعات فروش مرتبط)
                </h4>
                <div className="space-y-2">
                  {inspectedWallet.recentLedger.map((l) => (
                    <div
                      key={l.id}
                      className="p-2.5 rounded-xl border border-slate-100 dark:border-slate-800 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-bold text-slate-900 dark:text-white">
                            {WALLET_LEDGER_TYPE_LABELS_FA[l.entryType]}
                          </span>
                          <p className="text-[11px] text-slate-500">{l.note}</p>
                          <p className="text-[10px] text-slate-400">
                            {formatIranJalaliDateTime(l.createdAt)} · عامل: {l.actorName}
                          </p>
                        </div>
                        <div className="text-left">
                          <span
                            className={`font-black ${
                              l.entryType === 'reward_grant' || l.entryType === 'release'
                                ? 'text-emerald-600'
                                : l.entryType === 'expire'
                                ? 'text-rose-500'
                                : 'text-indigo-600'
                            }`}
                          >
                            {l.entryType === 'reward_grant' || l.entryType === 'release' ? '+' : '-'}
                            {formatMoneyFa(l.amountRial, 'toman')}
                          </span>
                          <p className="text-[10px] text-slate-400">
                            مانده: {formatMoneyFa(l.availableAfterRial, 'toman')}
                          </p>
                        </div>
                      </div>
                      {l.saleDetails && <SaleDetailsInlineCard sale={l.saleDetails} compact />}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Customer Cashback Confirmation Modal */}
      {confirmDeleteTarget && (
        <div className="fixed inset-0 overflow-y-auto z-[70] bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden max-h-[90vh]">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-black text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <Trash2 className="w-4 h-4" />
                {confirmDeleteTarget.kind === 'grant'
                  ? 'تأیید حذف کش‌بک مشتری'
                  : 'تأیید حذف کش‌بک‌های مشتری'}
              </h3>
              <button
                type="button"
                onClick={() => setConfirmDeleteTarget(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              {confirmDeleteTarget.kind === 'grant' ? (
                <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                  آیا از حذف{' '}
                  {confirmDeleteTarget.consumedRial > 0 ? 'مانده مصرف‌نشده ' : ''}
                  کش‌بک «<strong>{confirmDeleteTarget.campaignName}</strong>» برای مشتری{' '}
                  <strong>{confirmDeleteTarget.customerName || confirmDeleteTarget.customerMobile}</strong>{' '}
                  (فاکتور/سفارش{' '}
                  <span dir="ltr" className="font-mono font-bold">
                    {confirmDeleteTarget.sourceOrderCode}
                  </span>
                  ) به مبلغ{' '}
                  <strong className="text-rose-600">
                    {formatMoneyFa(confirmDeleteTarget.remainingRial, 'toman')}
                  </strong>{' '}
                  اطمینان دارید؟
                </p>
              ) : (
                <p className="text-slate-700 dark:text-slate-200 leading-relaxed">
                  تمام کش‌بک‌های مصرف‌نشده و مانده قابل‌حذف مشتری{' '}
                  <strong>{confirmDeleteTarget.customerName || confirmDeleteTarget.customerMobile}</strong>{' '}
                  (موجودی قابل‌مصرف فعلی:{' '}
                  <strong className="text-rose-600">
                    {formatMoneyFa(confirmDeleteTarget.availableRial, 'toman')}
                  </strong>
                  ) حذف و موجودی کیف پول به‌روزرسانی می‌شود.
                </p>
              )}

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  دلیل حذف (اختیاری — ثبت در گزارش ممیزی)
                </label>
                <input
                  type="text"
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="مثلاً ابطال فاکتور، خطای ثبت یا اصلاح مانده..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteTarget(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-bold text-slate-600 dark:text-slate-300"
                >
                  انصراف
                </button>
                <button
                  type="button"
                  disabled={Boolean(deleteBusyKey)}
                  onClick={handleConfirmDeleteCashback}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-black"
                >
                  {deleteBusyKey ? 'در حال حذف...' : 'تأیید و حذف نهایی'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
