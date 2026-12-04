/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Online Store Registered Customers Management Tab
 * Displays all customers registered through the Online Store directly inside
 * the Online Store module, with multi-address editing, profile management,
 * order summaries, and instant ERP customer synchronization.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Users,
  Search,
  RefreshCw,
  MapPin,
  Phone,
  ShoppingBag,
  Edit3,
  Trash2,
  Eye,
  Plus,
  Star,
  CheckCircle2,
  Calendar,
  MessageSquare,
  Link2,
  Save,
  X,
  AlertTriangle,
} from 'lucide-react';
import type { ShopCustomerAddress } from '../shared/onlineStore';
import {
  fetchOnlineStoreCustomersApi,
  updateOnlineStoreCustomerApi,
  deleteOnlineStoreCustomerApi,
  syncOnlineStoreCustomersToErpApi,
  type OnlineStoreAdminCustomerRecord,
} from '../services/onlineStoreService';
import {
  formatWithCommas,
  matchPersianString,
  toEnglishDigits,
  toPersianDigits,
} from '../utils/persianUtils';
import { ErpButton, KpiStrip, UnifiedModal } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';

interface OnlineStoreCustomersTabProps {
  activeBranchId: string;
  activePeriodId: string;
  refreshTrigger?: number;
}

type CustomerFilterMode = 'all' | 'with_orders' | 'without_orders' | 'with_addresses';

function formatRialToTomanFa(rial: number): string {
  const toman = Math.round((Number(rial) || 0) / 10);
  return `${toPersianDigits(formatWithCommas(toman))} تومان`;
}

function formatIsoDateFa(iso?: string | null): string {
  if (!iso) return '—';
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return toPersianDigits(iso);
    return dt.toLocaleDateString('fa-IR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return '—';
  }
}

export default function OnlineStoreCustomersTab({
  activeBranchId,
  activePeriodId,
  refreshTrigger = 0,
}: OnlineStoreCustomersTabProps) {
  const toast = useErpFeedback();
  const [customers, setCustomers] = useState<OnlineStoreAdminCustomerRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterMode, setFilterMode] = useState<CustomerFilterMode>('all');

  // Detail modal
  const [viewingCustomer, setViewingCustomer] = useState<OnlineStoreAdminCustomerRecord | null>(null);

  // Edit modal state
  const [editingCustomer, setEditingCustomer] = useState<OnlineStoreAdminCustomerRecord | null>(null);
  const [editFullName, setEditFullName] = useState<string>('');
  const [editBirthday, setEditBirthday] = useState<string>('');
  const [editSmsOptIn, setEditSmsOptIn] = useState<boolean>(true);
  const [editAddresses, setEditAddresses] = useState<ShopCustomerAddress[]>([]);
  const [savingEdit, setSavingEdit] = useState<boolean>(false);

  // Inline new-address builder inside Edit modal
  const [newAddrLabel, setNewAddrLabel] = useState<string>('منزل');
  const [newAddrText, setNewAddrText] = useState<string>('');
  const [newAddrPlaque, setNewAddrPlaque] = useState<string>('');
  const [newAddrUnit, setNewAddrUnit] = useState<string>('');
  const [newAddrFloor, setNewAddrFloor] = useState<string>('');

  // Delete confirmation modal
  const [deletingCustomer, setDeletingCustomer] = useState<OnlineStoreAdminCustomerRecord | null>(null);
  const [deletingInFlight, setDeletingInFlight] = useState<boolean>(false);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchOnlineStoreCustomersApi(undefined, activeBranchId);
      setCustomers(Array.isArray(res.customers) ? res.customers : []);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در دریافت فهرست مشتریان فروشگاه آنلاین.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, toast]);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers, refreshTrigger]);

  const handleSyncToErp = async () => {
    setSyncing(true);
    try {
      const res = await syncOnlineStoreCustomersToErpApi(activePeriodId, activeBranchId);
      setCustomers(Array.isArray(res.customers) ? res.customers : []);
      toast.success('همگام‌سازی مشتریان فروشگاه آنلاین با بخش مشتریان ERP با موفقیت انجام شد.');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در همگام‌سازی مشتریان با ERP.');
    } finally {
      setSyncing(false);
    }
  };

  const openEditModal = (c: OnlineStoreAdminCustomerRecord) => {
    setEditingCustomer(c);
    setEditFullName(c.fullName || '');
    setEditBirthday(c.birthdayJalali || '');
    setEditSmsOptIn(c.marketingSmsOptIn !== false);
    setEditAddresses(
      Array.isArray(c.savedAddresses)
        ? c.savedAddresses.map((a) => ({ ...a }))
        : []
    );
    setNewAddrLabel('منزل');
    setNewAddrText('');
    setNewAddrPlaque('');
    setNewAddrUnit('');
    setNewAddrFloor('');
  };

  const handleAddDraftAddress = () => {
    const cleanAddr = newAddrText.trim();
    if (!cleanAddr) {
      toast.warning('لطفاً متن آدرس را وارد کنید.');
      return;
    }
    const nextAddr: ShopCustomerAddress = {
      id: `addr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label: newAddrLabel.trim() || `آدرس ${toPersianDigits(editAddresses.length + 1)}`,
      address: cleanAddr,
      plaque: newAddrPlaque.trim() || undefined,
      unit: newAddrUnit.trim() || undefined,
      floor: newAddrFloor.trim() || undefined,
      lat: 0,
      lng: 0,
      isDefault: editAddresses.length === 0,
    };
    setEditAddresses((prev) => [...prev, nextAddr]);
    setNewAddrLabel('محل کار');
    setNewAddrText('');
    setNewAddrPlaque('');
    setNewAddrUnit('');
    setNewAddrFloor('');
  };

  const handleSetDefaultDraftAddress = (addrId: string) => {
    setEditAddresses((prev) =>
      prev.map((a) => ({
        ...a,
        isDefault: a.id === addrId,
      }))
    );
  };

  const handleRemoveDraftAddress = (addrId: string) => {
    setEditAddresses((prev) => {
      const next = prev.filter((a) => a.id !== addrId);
      if (next.length > 0 && !next.some((a) => a.isDefault)) {
        next[0] = { ...next[0], isDefault: true };
      }
      return next;
    });
  };

  const handleUpdateDraftAddressField = (
    addrId: string,
    field: keyof ShopCustomerAddress,
    value: string
  ) => {
    setEditAddresses((prev) =>
      prev.map((a) => (a.id === addrId ? { ...a, [field]: value } : a))
    );
  };

  const handleSaveEdit = async () => {
    if (!editingCustomer) return;
    setSavingEdit(true);
    try {
      await updateOnlineStoreCustomerApi(
        editingCustomer.id,
        {
          fullName: editFullName.trim(),
          birthdayJalali: toEnglishDigits(editBirthday).trim(),
          marketingSmsOptIn: editSmsOptIn,
          savedAddresses: editAddresses.filter((a) => a.address && a.address.trim()),
        },
        activeBranchId
      );
      toast.success('پروفایل و آدرس‌های مشتری آنلاین ذخیره و با ERP همگام شد.');
      setEditingCustomer(null);
      await loadCustomers();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ذخیره تغییرات مشتری آنلاین.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingCustomer) return;
    setDeletingInFlight(true);
    try {
      await deleteOnlineStoreCustomerApi(deletingCustomer.id, activeBranchId);
      toast.success(`حساب کاربری «${deletingCustomer.fullName || deletingCustomer.mobile}» حذف شد.`);
      setDeletingCustomer(null);
      if (viewingCustomer?.id === deletingCustomer.id) {
        setViewingCustomer(null);
      }
      await loadCustomers();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در حذف حساب مشتری آنلاین.');
    } finally {
      setDeletingInFlight(false);
    }
  };

  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim();
    return customers.filter((c) => {
      if (filterMode === 'with_orders' && (c.ordersCount || 0) <= 0) return false;
      if (filterMode === 'without_orders' && (c.ordersCount || 0) > 0) return false;
      if (filterMode === 'with_addresses' && (!c.savedAddresses || c.savedAddresses.length === 0)) {
        return false;
      }
      if (!q) return true;
      const addrText = (c.savedAddresses || [])
        .map((a) => `${a.label || ''} ${a.address || ''}`)
        .join(' ');
      return (
        matchPersianString(c.fullName || '', q) ||
        matchPersianString(c.mobile || '', q) ||
        matchPersianString(c.erpCustomerCode || '', q) ||
        matchPersianString(addrText, q)
      );
    });
  }, [customers, filterMode, searchQuery]);

  const kpis = useMemo(() => {
    const total = customers.length;
    const withOrders = customers.filter((c) => (c.ordersCount || 0) > 0).length;
    const totalAddresses = customers.reduce(
      (sum, c) => sum + (Array.isArray(c.savedAddresses) ? c.savedAddresses.length : 0),
      0
    );
    const smsOptIn = customers.filter((c) => c.marketingSmsOptIn !== false).length;
    const syncedToErp = customers.filter((c) => Boolean(c.erpCustomerId)).length;
    return { total, withOrders, totalAddresses, smsOptIn, syncedToErp };
  }, [customers]);

  return (
    <div
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm p-4 sm:p-6 space-y-5 font-sans text-right"
      dir="rtl"
    >
      {/* KPIs */}
      <KpiStrip
        items={[
          {
            label: 'کل مشتریان ثبت‌نامی آنلاین',
            value: toPersianDigits(kpis.total),
            sublabel: `${toPersianDigits(kpis.syncedToErp)} نفر همگام با ERP`,
            tone: 'default',
          },
          {
            label: 'مشتریان دارای سفارش آنلاین',
            value: toPersianDigits(kpis.withOrders),
            sublabel: `${toPersianDigits(kpis.total - kpis.withOrders)} نفر بدون سفارش`,
            tone: 'success',
          },
          {
            label: 'مجموع آدرس‌های ذخیره‌شده',
            value: toPersianDigits(kpis.totalAddresses),
            sublabel: 'پشتیبانی از چند آدرس برای هر مشتری',
            tone: 'info',
          },
          {
            label: 'عضو پیامک‌های اطلاع‌رسانی',
            value: toPersianDigits(kpis.smsOptIn),
            sublabel: 'مشتریان فعال باشگاه فروشگاه آنلاین',
            tone: 'warning',
          },
        ]}
      />

      {/* Toolbar */}
      <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجو بر اساس نام، شماره موبایل، آدرس یا کد مشتری ERP..."
              className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs sm:text-sm text-slate-900 dark:text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'همه' },
                { id: 'with_orders', label: 'دارای سفارش' },
                { id: 'without_orders', label: 'بدون سفارش' },
                { id: 'with_addresses', label: 'دارای آدرس' },
              ] as { id: CustomerFilterMode; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilterMode(opt.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                  filterMode === opt.id
                    ? 'bg-slate-900 dark:bg-emerald-600 text-white border-slate-900 dark:border-emerald-600'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <ErpButton
            variant="secondary"
            size="sm"
            onClick={loadCustomers}
            disabled={loading}
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
          >
            بروزرسانی
          </ErpButton>
          <ErpButton
            variant="primary"
            size="sm"
            onClick={handleSyncToErp}
            disabled={syncing}
            icon={<Link2 className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />}
          >
            {syncing ? 'در حال همگام‌سازی...' : 'همگام‌سازی با بخش مشتریان ERP'}
          </ErpButton>
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="py-12 text-center text-xs font-bold text-slate-400">
          در حال بارگذاری اطلاعات مشتریان فروشگاه آنلاین...
        </div>
      ) : filteredCustomers.length === 0 ? (
        <div className="py-12 px-4 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-800 text-center space-y-2">
          <Users className="w-9 h-9 text-slate-300 dark:text-slate-600 mx-auto" />
          <div className="text-sm font-black text-slate-700 dark:text-slate-200">
            مشتری آنلاینی مطابق با فیلتر انتخابی یافت نشد
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            به‌محض ثبت‌نام مشتری از طریق فروشگاه آنلاین (تأیید شماره موبایل)، پروفایل و آدرس‌های او بلافاصله در این فهرست و در بخش مشتریان ERP نمایش داده می‌شود.
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="py-3 px-3 text-right">نام مشتری و وضعیت ERP</th>
                    <th className="py-3 px-3 text-center">موبایل</th>
                    <th className="py-3 px-3 text-right">آدرس‌های ثبت‌شده</th>
                    <th className="py-3 px-3 text-center">سفارش / خرید کل</th>
                    <th className="py-3 px-3 text-center">تاریخ عضویت</th>
                    <th className="py-3 px-3 text-center">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredCustomers.map((c) => {
                    const addresses = Array.isArray(c.savedAddresses) ? c.savedAddresses : [];
                    const defaultAddr = addresses.find((a) => a.isDefault) || addresses[0];
                    return (
                      <tr
                        key={c.id}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                      >
                        <td className="py-3 px-3">
                          <div className="font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                            <span>{c.fullName || 'مشتری بدون نام'}</span>
                            {c.mobileVerified && (
                              <span
                                title="شماره موبایل تأییدشده"
                                className="inline-flex items-center text-emerald-600 dark:text-emerald-400"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            {c.erpCustomerCode ? (
                              <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 text-[10px] font-bold">
                                کد ERP: {toPersianDigits(c.erpCustomerCode)}
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 text-[10px] font-bold">
                                نیازمند همگام‌سازی ERP
                              </span>
                            )}
                            {c.birthdayJalali && (
                              <span className="text-[10px] text-slate-500 dark:text-slate-400">
                                تولد: {toPersianDigits(c.birthdayJalali)}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-3 text-center font-mono font-bold text-slate-800 dark:text-slate-200" dir="ltr">
                          {toPersianDigits(c.mobile)}
                        </td>

                        <td className="py-3 px-3 max-w-xs">
                          {addresses.length === 0 ? (
                            <span className="text-slate-400">آدرسی ثبت نشده</span>
                          ) : (
                            <div className="space-y-0.5">
                              <div className="text-slate-800 dark:text-slate-200 font-semibold truncate">
                                <span className="text-emerald-700 dark:text-emerald-400 font-black ml-1">
                                  [{defaultAddr?.label || 'آدرس'}]
                                </span>
                                {defaultAddr?.address}
                              </div>
                              {addresses.length > 1 && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 text-[10px] font-bold">
                                  <MapPin className="w-3 h-3" />
                                  +{toPersianDigits(addresses.length - 1)} آدرس دیگر (جمع {toPersianDigits(addresses.length)})
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <div className="font-black text-slate-900 dark:text-white tabular-nums">
                            {toPersianDigits(c.ordersCount || 0)} سفارش
                          </div>
                          <div className="text-[10.5px] text-emerald-700 dark:text-emerald-400 font-bold tabular-nums">
                            {formatRialToTomanFa(c.totalSpentRial || 0)}
                          </div>
                        </td>

                        <td className="py-3 px-3 text-center text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                          {formatIsoDateFa(c.createdAt)}
                        </td>

                        <td className="py-3 px-3">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => setViewingCustomer(c)}
                              title="مشاهده پروفایل و آدرس‌ها"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(c)}
                              title="ویرایش پروفایل و مدیریت آدرس‌ها"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeletingCustomer(c)}
                              title="حذف حساب آنلاین"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden space-y-3">
            {filteredCustomers.map((c) => {
              const addresses = Array.isArray(c.savedAddresses) ? c.savedAddresses : [];
              const defaultAddr = addresses.find((a) => a.isDefault) || addresses[0];
              return (
                <div
                  key={c.id}
                  className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                        <span>{c.fullName || 'مشتری بدون نام'}</span>
                        {c.mobileVerified && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />}
                      </div>
                      <div className="text-xs font-mono font-bold text-slate-600 dark:text-slate-300 mt-0.5" dir="ltr">
                        {toPersianDigits(c.mobile)}
                      </div>
                    </div>
                    {c.erpCustomerCode ? (
                      <span className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                        ERP: {toPersianDigits(c.erpCustomerCode)}
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                        همگام‌نشده
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-[11px] bg-slate-50 dark:bg-slate-800/50 rounded-xl px-3 py-2">
                    <span>
                      <ShoppingBag className="w-3.5 h-3.5 inline ml-1 text-slate-400" />
                      <strong>{toPersianDigits(c.ordersCount || 0)}</strong> سفارش
                    </span>
                    <strong className="text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {formatRialToTomanFa(c.totalSpentRial || 0)}
                    </strong>
                  </div>

                  {defaultAddr && (
                    <div className="text-[11px] text-slate-600 dark:text-slate-300 flex items-start gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-sky-500 shrink-0 mt-0.5" />
                      <span className="line-clamp-2">
                        <strong>{defaultAddr.label}:</strong> {defaultAddr.address}
                        {addresses.length > 1 && ` (+${toPersianDigits(addresses.length - 1)} آدرس دیگر)`}
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <ErpButton variant="secondary" size="sm" onClick={() => setViewingCustomer(c)}>
                      جزئیات
                    </ErpButton>
                    <ErpButton variant="secondary" size="sm" onClick={() => openEditModal(c)}>
                      ویرایش / آدرس‌ها
                    </ErpButton>
                    <ErpButton variant="danger" size="sm" onClick={() => setDeletingCustomer(c)}>
                      حذف
                    </ErpButton>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Detail Modal */}
      <UnifiedModal
        open={Boolean(viewingCustomer)}
        onClose={() => setViewingCustomer(null)}
        title={`پروفایل مشتری آنلاین — ${viewingCustomer?.fullName || viewingCustomer?.mobile || ''}`}
        subtitle="مشاهده اطلاعات کاربری، سوابق خرید و آدرس‌های ثبت‌شده"
        maxWidthClass="max-w-2xl"
        footer={
          viewingCustomer ? (
            <div className="flex items-center justify-between w-full gap-2">
              <ErpButton
                variant="primary"
                size="sm"
                onClick={() => {
                  const target = viewingCustomer;
                  setViewingCustomer(null);
                  openEditModal(target);
                }}
                icon={<Edit3 className="w-3.5 h-3.5" />}
              >
                ویرایش پروفایل و آدرس‌ها
              </ErpButton>
              <ErpButton variant="secondary" size="sm" onClick={() => setViewingCustomer(null)}>
                بستن
              </ErpButton>
            </div>
          ) : null
        }
      >
        {viewingCustomer && (
          <div className="space-y-4 text-right" dir="rtl">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
                <div className="text-[11px] text-slate-500">شماره موبایل</div>
                <div className="text-sm font-black font-mono text-slate-900 dark:text-white flex items-center gap-2" dir="ltr">
                  <Phone className="w-3.5 h-3.5 text-emerald-500" />
                  <span>{toPersianDigits(viewingCustomer.mobile)}</span>
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
                <div className="text-[11px] text-slate-500">وضعیت اتصال به بخش مشتریان ERP</div>
                <div className="text-sm font-black text-emerald-700 dark:text-emerald-400">
                  {viewingCustomer.erpCustomerCode
                    ? `متصل (کد مشتری: ${toPersianDigits(viewingCustomer.erpCustomerCode)})`
                    : 'هنوز کد ERP تخصیص نیافته — دکمه همگام‌سازی را بزنید'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
                <div className="text-[11px] text-slate-500">آمار سفارش‌های آنلاین</div>
                <div className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                  {toPersianDigits(viewingCustomer.ordersCount || 0)} سفارش ·{' '}
                  {formatRialToTomanFa(viewingCustomer.totalSpentRial || 0)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
                <div className="text-[11px] text-slate-500">تاریخ تولد و پیامک</div>
                <div className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-3">
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    {viewingCustomer.birthdayJalali
                      ? toPersianDigits(viewingCustomer.birthdayJalali)
                      : 'ثبت نشده'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
                    {viewingCustomer.marketingSmsOptIn !== false ? 'پیامک فعال' : 'پیامک غیرفعال'}
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                <MapPin className="w-4 h-4 text-sky-500" />
                <span>
                  آدرس‌های ذخیره‌شده ({toPersianDigits((viewingCustomer.savedAddresses || []).length)})
                </span>
              </div>
              {!viewingCustomer.savedAddresses || viewingCustomer.savedAddresses.length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-xs text-slate-400 text-center">
                  هنوز آدرسی برای این مشتری ثبت نشده است.
                </div>
              ) : (
                <div className="space-y-2">
                  {viewingCustomer.savedAddresses.map((addr) => (
                    <div
                      key={addr.id}
                      className={`p-3 rounded-xl border ${
                        addr.isDefault
                          ? 'border-emerald-300 dark:border-emerald-500/40 bg-emerald-50/40 dark:bg-emerald-950/20'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-sky-500" />
                          <span>{addr.label || 'آدرس'}</span>
                        </span>
                        {addr.isDefault && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-black">
                            آدرس پیش‌فرض
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                        {addr.address}
                      </div>
                      {(addr.plaque || addr.unit || addr.floor) && (
                        <div className="flex flex-wrap gap-3 mt-1.5 text-[11px] text-slate-500">
                          {addr.plaque && <span>پلاک: {toPersianDigits(addr.plaque)}</span>}
                          {addr.floor && <span>طبقه: {toPersianDigits(addr.floor)}</span>}
                          {addr.unit && <span>واحد: {toPersianDigits(addr.unit)}</span>}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* Edit Modal (Profile + Multi-Address CRUD) */}
      <UnifiedModal
        open={Boolean(editingCustomer)}
        onClose={() => !savingEdit && setEditingCustomer(null)}
        title={`ویرایش مشتری آنلاین — ${editingCustomer?.mobile ? toPersianDigits(editingCustomer.mobile) : ''}`}
        subtitle="تغییرات پروفایل و آدرس‌ها به‌صورت خودکار با بخش مشتریان ERP همگام‌سازی می‌شوند."
        maxWidthClass="max-w-3xl"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <ErpButton
              variant="secondary"
              size="sm"
              disabled={savingEdit}
              onClick={() => setEditingCustomer(null)}
            >
              انصراف
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              disabled={savingEdit}
              onClick={handleSaveEdit}
              icon={<Save className="w-3.5 h-3.5" />}
            >
              {savingEdit ? 'در حال ذخیره...' : 'ذخیره و همگام‌سازی با ERP'}
            </ErpButton>
          </div>
        }
      >
        <div className="space-y-5 text-right" dir="rtl">
          {/* Basic Profile */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2 space-y-1">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
                نام و نام خانوادگی
              </label>
              <input
                type="text"
                value={editFullName}
                onChange={(e) => setEditFullName(e.target.value)}
                placeholder="نام کامل مشتری..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-bold text-slate-900 dark:text-white outline-none focus:border-emerald-500"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-200">
                تاریخ تولد (شمسی)
              </label>
              <input
                type="text"
                dir="ltr"
                value={editBirthday}
                onChange={(e) => setEditBirthday(e.target.value)}
                placeholder="1370/05/12"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono text-left text-slate-900 dark:text-white outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={editSmsOptIn}
              onChange={(e) => setEditSmsOptIn(e.target.checked)}
              className="w-4 h-4 rounded accent-emerald-600"
            />
            <span>دریافت پیامک‌های اطلاع‌رسانی و تخفیف‌های باشگاه مشتریان</span>
          </label>

          {/* Saved Multi-Addresses */}
          <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
            <div className="text-xs font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <MapPin className="w-4 h-4 text-sky-500" />
              <span>مدیریت آدرس‌های مشتری ({toPersianDigits(editAddresses.length)})</span>
            </div>

            {editAddresses.length > 0 && (
              <div className="space-y-2.5">
                {editAddresses.map((addr) => (
                  <div
                    key={addr.id}
                    className={`p-3 rounded-xl border space-y-2 ${
                      addr.isDefault
                        ? 'border-emerald-300 dark:border-emerald-500/40 bg-emerald-50/30 dark:bg-emerald-950/15'
                        : 'border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-900/50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        type="text"
                        value={addr.label}
                        onChange={(e) =>
                          handleUpdateDraftAddressField(addr.id, 'label', e.target.value)
                        }
                        placeholder="عنوان آدرس (مثلاً منزل، محل کار)"
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-black text-slate-900 dark:text-white outline-none focus:border-emerald-500 w-44"
                      />

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleSetDefaultDraftAddress(addr.id)}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                            addr.isDefault
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          <Star className="w-3 h-3" />
                          <span>{addr.isDefault ? 'پیش‌فرض' : 'تنظیم پیش‌فرض'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveDraftAddress(addr.id)}
                          className="p-1 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                          title="حذف این آدرس"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <textarea
                      rows={2}
                      value={addr.address}
                      onChange={(e) =>
                        handleUpdateDraftAddressField(addr.id, 'address', e.target.value)
                      }
                      placeholder="نشانی کامل..."
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                    />

                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="text"
                        value={addr.plaque || ''}
                        onChange={(e) =>
                          handleUpdateDraftAddressField(addr.id, 'plaque', e.target.value)
                        }
                        placeholder="پلاک"
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none"
                      />
                      <input
                        type="text"
                        value={addr.floor || ''}
                        onChange={(e) =>
                          handleUpdateDraftAddressField(addr.id, 'floor', e.target.value)
                        }
                        placeholder="طبقه"
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none"
                      />
                      <input
                        type="text"
                        value={addr.unit || ''}
                        onChange={(e) =>
                          handleUpdateDraftAddressField(addr.id, 'unit', e.target.value)
                        }
                        placeholder="واحد"
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Add New Address Box */}
            <div className="p-3 rounded-xl border border-dashed border-sky-300 dark:border-sky-500/40 bg-sky-50/40 dark:bg-sky-950/15 space-y-2.5">
              <div className="text-[11px] font-black text-sky-800 dark:text-sky-300 flex items-center gap-1">
                <Plus className="w-3.5 h-3.5" />
                <span>افزودن آدرس جدید</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <input
                  type="text"
                  value={newAddrLabel}
                  onChange={(e) => setNewAddrLabel(e.target.value)}
                  placeholder="عنوان (منزل / محل کار)"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-white outline-none"
                />
                <input
                  type="text"
                  value={newAddrText}
                  onChange={(e) => setNewAddrText(e.target.value)}
                  placeholder="نشانی کامل خیابان، کوچه..."
                  className="sm:col-span-3 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none"
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-center">
                <input
                  type="text"
                  value={newAddrPlaque}
                  onChange={(e) => setNewAddrPlaque(e.target.value)}
                  placeholder="پلاک"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none"
                />
                <input
                  type="text"
                  value={newAddrFloor}
                  onChange={(e) => setNewAddrFloor(e.target.value)}
                  placeholder="طبقه"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none"
                />
                <input
                  type="text"
                  value={newAddrUnit}
                  onChange={(e) => setNewAddrUnit(e.target.value)}
                  placeholder="واحد"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none"
                />
                <ErpButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleAddDraftAddress}
                  icon={<Plus className="w-3.5 h-3.5" />}
                >
                  افزودن به لیست
                </ErpButton>
              </div>
            </div>
          </div>
        </div>
      </UnifiedModal>

      {/* Delete Confirmation Modal */}
      <UnifiedModal
        open={Boolean(deletingCustomer)}
        onClose={() => !deletingInFlight && setDeletingCustomer(null)}
        title="تأیید حذف حساب مشتری آنلاین"
        maxWidthClass="max-w-md"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <ErpButton
              variant="secondary"
              size="sm"
              disabled={deletingInFlight}
              onClick={() => setDeletingCustomer(null)}
            >
              انصراف
            </ErpButton>
            <ErpButton
              variant="danger"
              size="sm"
              disabled={deletingInFlight}
              onClick={handleConfirmDelete}
              icon={<Trash2 className="w-3.5 h-3.5" />}
            >
              {deletingInFlight ? 'در حال حذف...' : 'حذف حساب آنلاین'}
            </ErpButton>
          </div>
        }
      >
        <div className="space-y-3 text-right text-xs text-slate-700 dark:text-slate-300" dir="rtl">
          <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600 mt-0.5" />
            <div className="leading-relaxed">
              آیا از حذف حساب فروشگاه آنلاین{' '}
              <strong>{deletingCustomer?.fullName || deletingCustomer?.mobile}</strong> مطمئن هستید؟
              سوابق سفارش‌های قبلی و پرونده مشتری در بخش مشتریان ERP محفوظ خواهد ماند.
            </div>
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
}
