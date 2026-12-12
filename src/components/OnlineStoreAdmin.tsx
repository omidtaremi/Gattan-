/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ERP Module: Online Storefront Management (فروشگاه آنلاین و سفارش‌ها)
 * Sub-tabs (RBAC-aware):
 *  - orders: Live orders inbox, courier dispatch, POS-on-delivery confirmation, thermal print & production link
 *  - inventory: Per-branch daily sales cap & online sellable stock on top of existing ERP products
 *  - delivery: Branch store settings, working hours, delivery zones & fees, time slots
 *  - payments: Iranian gateway configs (Zarinpal v4 / IDPay v1.1) & payment transactions ledger
 */

import React, { useEffect, useMemo, useState, useCallback } from 'react';
import {
  ShoppingBag,
  Truck,
  Package,
  CreditCard,
  RefreshCw,
  Printer,
  CheckCircle2,
  XCircle,
  ExternalLink,
  Copy,
  Check,
  Search,
  Plus,
  Trash2,
  Save,
  RotateCcw,
  ChefHat,
  ShieldCheck,
  AlertTriangle,
  Clock,
  Store,
  X,
  Bike,
  MapPin,
  BarChart3,
  Download,
  Tag,
  MessageSquare,
  Receipt,
  Lock,
} from 'lucide-react';
import { OnlinePromoCodesAdminPanel, OnlineReviewsAdminPanel } from './OnlineStoreEngagementAdminPanel';
import type { AppDatabase } from '../types';
import { exportRowsToExcel } from '../utils/tableIoUtils';
import { formatMoneyFa, toFaDigits } from '../shared/currency';
import { matchPersianString, printThermalReceipt } from '../utils/persianUtils';
import SearchableSelect from './SearchableSelect';
import {
  ALLOWED_ORDER_TRANSITIONS,
  COURIER_AVAILABILITY_LABELS,
  DELIVERY_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  calculateAutoDeliveryQuote,
  calculateCourierTripWage,
  formatBaseQtyFa,
  getActiveSaleTypes,
  roundBaseQty,
  type DeliveryDistanceTier,
  type DeliveryPricingMode,
  type OnlineBranchSettings,
  type OnlineCourierRecord,
  type OnlineOrderRecord,
  type OnlineOrderStatus,
  type OnlinePaymentTxRecord,
  type OnlineProductInventoryRecord,
  type PaymentGatewayProvider,
  type PaymentGatewayPublicConfig,
} from '../shared/onlineStore';
import {
  assignOnlineDeliveryApi,
  confirmPosPaymentApi,
  deleteOnlineOrderAdminApi,
  enqueueOnlineOrderPrintApi,
  fetchCourierFinanceOverviewApi,
  fetchOnlineInventory,
  fetchOnlineOrderDetailAdmin,
  fetchOnlineOrdersAdmin,
  fetchOnlineStoreSettings,
  fetchPaymentGatewaysAdmin,
  linkOrderToProductionApi,
  resetDailyInventoryApi,
  saveOnlineProductInventory,
  saveOnlineStoreSettings,
  savePaymentGatewayAdmin,
  updateOnlineOrderStatusApi,
} from '../services/onlineStoreService';
import {
  resolveLiveErpPriceRials,
  isProductEnabledForChannel,
  resolveDigitalMenuPeriod,
} from '../shared/digitalMenu';
import { ModuleHeader, ModulePrimaryTabs, UnifiedToolbar, ErpButton } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';
import { CourierManagementPanel } from './CourierManagementPanel';
import { LocationMapPicker } from './LocationMapPicker';

interface OnlineStoreAdminProps {
  db: AppDatabase;
  activePeriodId: string;
  activeBranchId: string;
  activeBranchSlug?: string;
  onOpenPublicShop?: (branchSlug?: string) => void;
  refreshTrigger?: number;
  /** When embedded inside unified OnlineChannelsHub, renders only the selected section without outer header/tabs */
  embeddedSection?: 'orders' | 'couriers' | 'inventory' | 'store_settings';
}

type AdminSubTab = 'orders' | 'couriers' | 'inventory' | 'delivery' | 'payments' | 'promos' | 'reviews';

const STATUS_BADGE_CLASS: Record<OnlineOrderStatus, string> = {
  pending_payment: 'bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-300',
  new: 'bg-sky-100 text-sky-900 dark:bg-sky-900/30 dark:text-sky-300',
  confirmed: 'bg-indigo-100 text-indigo-900 dark:bg-indigo-900/30 dark:text-indigo-300',
  preparing: 'bg-violet-100 text-violet-900 dark:bg-violet-900/30 dark:text-violet-300',
  ready: 'bg-teal-100 text-teal-900 dark:bg-teal-900/30 dark:text-teal-300',
  out_for_delivery: 'bg-orange-100 text-orange-900 dark:bg-orange-900/30 dark:text-orange-300',
  delivered: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-300',
  completed: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-300',
  cancelled: 'bg-rose-100 text-rose-900 dark:bg-rose-900/30 dark:text-rose-300',
};

export default function OnlineStoreAdmin({
  db,
  activePeriodId,
  activeBranchId,
  activeBranchSlug,
  onOpenPublicShop,
  refreshTrigger = 0,
  embeddedSection,
}: OnlineStoreAdminProps) {
  const toast = useErpFeedback();
  const [activeTab, setActiveTab] = useState<AdminSubTab>(() => {
    if (embeddedSection === 'store_settings') return 'delivery';
    if (embeddedSection) return embeddedSection;
    return 'orders';
  });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!embeddedSection) return;
    if (embeddedSection === 'store_settings') {
      setActiveTab((prev) =>
        prev === 'delivery' || prev === 'payments' || prev === 'promos' || prev === 'reviews'
          ? prev
          : 'delivery'
      );
    } else {
      setActiveTab(embeddedSection);
    }
  }, [embeddedSection]);

  // Orders state
  const [orders, setOrders] = useState<OnlineOrderRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [paymentFilter, setPaymentFilter] = useState('all');
  const [orderSearch, setOrderSearch] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<OnlineOrderRecord | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [orderPendingDelete, setOrderPendingDelete] = useState<OnlineOrderRecord | null>(null);
  const [deletingOrder, setDeletingOrder] = useState(false);

  // Registered couriers & dispatch form inside detail modal
  const [registeredCouriers, setRegisteredCouriers] = useState<OnlineCourierRecord[]>([]);
  const [selectedCourierId, setSelectedCourierId] = useState('');
  const [courierName, setCourierName] = useState('');
  const [courierPhone, setCourierPhone] = useState('');
  const [courierWageRial, setCourierWageRial] = useState<string>('');
  const [courierTipRial, setCourierTipRial] = useState<string>('0');
  const [courierNote, setCourierNote] = useState('');

  // POS confirmation form inside detail modal
  const [posModalOpen, setPosModalOpen] = useState(false);
  const [posChannel, setPosChannel] = useState<'pos' | 'cash'>('pos');
  const [posTerminalId, setPosTerminalId] = useState('');
  const [posRrn, setPosRrn] = useState('');
  const [posNote, setPosNote] = useState('');

  // Settings state
  const [settings, setSettings] = useState<OnlineBranchSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [copiedShopLink, setCopiedShopLink] = useState(false);

  // Inventory state
  const [inventoryMap, setInventoryMap] = useState<Record<string, OnlineProductInventoryRecord>>({});
  const [invSearch, setInvSearch] = useState('');
  const [savingProdId, setSavingProdId] = useState<string | null>(null);

  // Payments / Gateways state
  const [gateways, setGateways] = useState<PaymentGatewayPublicConfig[]>([]);
  const [transactions, setTransactions] = useState<OnlinePaymentTxRecord[]>([]);
  const [gwForms, setGwForms] = useState<
    Record<
      PaymentGatewayProvider,
      { enabled: boolean; sandbox: boolean; secret: string; callbackBaseUrl: string; currency: 'IRR' | 'IRT' }
    >
  >({
    zarinpal: { enabled: false, sandbox: true, secret: '', callbackBaseUrl: '', currency: 'IRR' },
    idpay: { enabled: false, sandbox: true, secret: '', callbackBaseUrl: '', currency: 'IRR' },
  });
  const [savingGw, setSavingGw] = useState<PaymentGatewayProvider | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ordRes, setRes, invRes, gwRes, courRes] = await Promise.all([
        fetchOnlineOrdersAdmin({ status: statusFilter, paymentStatus: paymentFilter, search: orderSearch }),
        fetchOnlineStoreSettings(),
        fetchOnlineInventory(),
        fetchPaymentGatewaysAdmin(),
        fetchCourierFinanceOverviewApi().catch(() => ({ couriers: [] as OnlineCourierRecord[] })),
      ]);
      setOrders(ordRes.orders || []);
      setSettings(setRes.settings);
      setRegisteredCouriers(courRes.couriers || []);
      const map: Record<string, OnlineProductInventoryRecord> = {};
      for (const item of invRes.items || []) map[item.productId] = item;
      setInventoryMap(map);
      setGateways(gwRes.gateways || []);
      setTransactions(gwRes.transactions || []);
      setGwForms((prev) => {
        const next = { ...prev };
        for (const g of gwRes.gateways || []) {
          next[g.provider] = {
            enabled: g.enabled,
            sandbox: g.sandbox,
            secret: '',
            callbackBaseUrl: g.callbackBaseUrl || '',
            currency: g.currency || 'IRR',
          };
        }
        return next;
      });
    } catch (err: any) {
      toast.error(err?.message || 'خطا در بارگذاری اطلاعات فروشگاه آنلاین');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, paymentFilter, orderSearch, activeBranchId]);

  useEffect(() => {
    loadAll();
  }, [loadAll, refreshTrigger]);

  // Designated period for Online Menu & Online Sales (Single Source of Truth + cross-period lock)
  const savedDesignatedPeriodId = db.digitalMenu?.appearance?.sourcePeriodId || '';
  const designatedPeriod = useMemo(
    () =>
      resolveDigitalMenuPeriod(
        db.periods || [],
        db.products || [],
        savedDesignatedPeriodId || activePeriodId
      ),
    [db.periods, db.products, savedDesignatedPeriodId, activePeriodId]
  );
  const effectiveStorePeriodId = designatedPeriod.id || activePeriodId;
  const isPeriodLockedForStore = Boolean(
    savedDesignatedPeriodId && activePeriodId && savedDesignatedPeriodId !== activePeriodId
  );
  const designatedPeriodName =
    (db.periods || []).find((p) => p.id === savedDesignatedPeriodId)?.name ||
    designatedPeriod.name ||
    savedDesignatedPeriodId;
  const activePeriodName =
    (db.periods || []).find((p) => p.id === activePeriodId)?.name || activePeriodId;

  // Active ERP products & shared catalog channel settings strictly from the designated period
  const erpProducts = useMemo(() => {
    const dmProducts = db.digitalMenu?.products || {};
    return (db.products || [])
      .filter((p) => p && !p.isWip && (!effectiveStorePeriodId || p.periodId === effectiveStorePeriodId))
      .map((p) => {
        const setting = dmProducts[p.id];
        const inOnlineStore = Boolean(setting && isProductEnabledForChannel(setting, 'online'));
        const inCafeMenu = Boolean(setting && isProductEnabledForChannel(setting, 'cafe'));
        const itemPackagingFeeRial = Math.max(0, Math.round(Number(setting?.onlinePackagingFeeRial) || 0));
        return {
          product: p,
          inOnlineStore,
          inCafeMenu,
          itemPackagingFeeRial,
          livePriceRial: resolveLiveErpPriceRials(p),
          inv: inventoryMap[p.id] || {
            branchId: activeBranchId,
            productId: p.id,
            onlineEnabled: true,
            trackInventory: false,
            dailyCap: 0,
            availableQty: 0,
            reservedQty: 0,
            prepMinutes: settings?.defaultPrepMinutes || 20,
            maxPerOrder: 20,
            isCustomOrder: false,
            options: [],
          },
        };
      })
      .filter((row) => {
        if (!invSearch.trim()) return true;
        const q = invSearch.trim();
        return (
          matchPersianString(row.product.name, q) ||
          matchPersianString(String(row.product.code || ''), q)
        );
      })
      .sort(
        (a, b) =>
          Number(b.inOnlineStore) - Number(a.inOnlineStore) ||
          Number(b.inCafeMenu) - Number(a.inCafeMenu)
      );
  }, [db.products, db.digitalMenu, effectiveStorePeriodId, inventoryMap, activeBranchId, settings?.defaultPrepMinutes, invSearch]);

  const activePosTerminals = useMemo(() => {
    return (db.posTerminals || []).filter((t) => t && t.isActive !== false);
  }, [db.posTerminals]);

  // Order KPIs
  const orderStats = useMemo(() => {
    const newCount = orders.filter((o) => o.orderStatus === 'new' || o.orderStatus === 'pending_payment').length;
    const prepCount = orders.filter((o) => o.orderStatus === 'confirmed' || o.orderStatus === 'preparing' || o.orderStatus === 'ready').length;
    const deliveryCount = orders.filter((o) => o.orderStatus === 'out_for_delivery').length;
    const paidRevenueRial = orders
      .filter((o) => o.orderStatus !== 'cancelled' && o.paymentStatus === 'paid')
      .reduce((s, o) => s + o.totalRial, 0);
    return { newCount, prepCount, deliveryCount, paidRevenueRial };
  }, [orders]);

  const currencyMode = settings?.currencyMode || 'toman';

  const openOrderDetail = async (order: OnlineOrderRecord) => {
    setSelectedOrder(order);
    setSelectedCourierId(order.delivery?.courierId || '');
    setCourierName(order.delivery?.courierName || '');
    setCourierPhone(order.delivery?.courierPhone || '');
    setCourierWageRial(
      order.delivery?.courierWageRial ? String(order.delivery.courierWageRial) : ''
    );
    setCourierTipRial(String(order.delivery?.courierTipRial || 0));
    setCourierNote(order.delivery?.deliveryNote || '');
    setPosModalOpen(false);
    setPosRrn('');
    setPosNote('');
    if (activePosTerminals[0]) setPosTerminalId(activePosTerminals[0].id);
    try {
      const full = await fetchOnlineOrderDetailAdmin(order.id);
      setSelectedOrder(full.order);
      if (full.order.delivery) {
        setSelectedCourierId(full.order.delivery.courierId || '');
        setCourierName(full.order.delivery.courierName || '');
        setCourierPhone(full.order.delivery.courierPhone || '');
        setCourierWageRial(
          full.order.delivery.courierWageRial ? String(full.order.delivery.courierWageRial) : ''
        );
        setCourierTipRial(String(full.order.delivery.courierTipRial || 0));
        setCourierNote(full.order.delivery.deliveryNote || '');
      }
    } catch {
      // keep summary
    }
  };

  const handleStatusChange = async (orderId: string, nextStatus: OnlineOrderStatus) => {
    setActionBusy(true);
    try {
      const res = await updateOnlineOrderStatusApi(orderId, nextStatus);
      setSelectedOrder(res.order);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? res.order : o)));
      toast.success(`وضعیت سفارش به «${ORDER_STATUS_LABELS[nextStatus]}» تغییر یافت.`);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در تغییر وضعیت');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSelectRegisteredCourier = (courierId: string) => {
    setSelectedCourierId(courierId);
    const found = registeredCouriers.find((c) => c.id === courierId);
    if (!found || !selectedOrder) return;
    setCourierName(found.fullName);
    setCourierPhone(found.mobile);
    const computedWage = calculateCourierTripWage(
      found,
      selectedOrder.deliveryFeeRial,
      selectedOrder.deliveryDistanceKm ?? 3
    );
    setCourierWageRial(String(computedWage));
  };

  const handleAssignCourier = async (markOutForDelivery: boolean) => {
    if (!selectedOrder) return;
    setActionBusy(true);
    try {
      const parsedWage = courierWageRial.trim() !== '' ? Number(courierWageRial) : undefined;
      const parsedTip = courierTipRial.trim() !== '' ? Number(courierTipRial) : 0;
      const res = await assignOnlineDeliveryApi(selectedOrder.id, {
        courierId: selectedCourierId || undefined,
        courierName,
        courierPhone,
        courierWageRial: Number.isFinite(parsedWage) ? parsedWage : undefined,
        courierTipRial: Number.isFinite(parsedTip) ? parsedTip : 0,
        deliveryNote: courierNote,
        markOutForDelivery,
      });
      setSelectedOrder(res.order);
      setOrders((prev) => prev.map((o) => (o.id === selectedOrder.id ? res.order : o)));
      toast.success(markOutForDelivery ? 'پیک تخصیص یافت و سفارش ارسال شد.' : 'اطلاعات پیک ذخیره شد.');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در تخصیص پیک');
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmPosPayment = async () => {
    if (!selectedOrder) return;
    setActionBusy(true);
    try {
      const term = activePosTerminals.find((t) => t.id === posTerminalId);
      const res = await confirmPosPaymentApi(selectedOrder.id, {
        posTerminalId: posChannel === 'pos' ? term?.id : undefined,
        posTerminalName: posChannel === 'pos' ? `${term?.pspName || ''} ${term?.model || ''}`.trim() : undefined,
        posRrn: posChannel === 'pos' ? posRrn : undefined,
        paymentChannel: posChannel,
        note: posNote || undefined,
      });
      setSelectedOrder(res.order);
      setOrders((prev) => prev.map((o) => (o.id === selectedOrder.id ? res.order : o)));
      setPosModalOpen(false);
      toast.success('پرداخت با موفقیت تأیید و سند خزانه‌داری مرتبط ثبت شد.');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در تأیید پرداخت');
    } finally {
      setActionBusy(false);
    }
  };

  const handlePrintOrder = async (
    orderId: string,
    kind: 'receipt' | 'workshop' | 'courier',
    mode: 'enqueue' | 'direct' = 'enqueue'
  ) => {
    try {
      const res = await enqueueOnlineOrderPrintApi(orderId, kind, mode);
      if (mode === 'direct') {
        printThermalReceipt(res.title || 'فیش سفارش آنلاین', res.bodyHtml, 80);
        return;
      }
      toast.success(
        kind === 'workshop'
          ? 'تیکت آماده‌سازی به صف چاپ صندوق ارسال شد.'
          : kind === 'courier'
          ? 'فیش ارسال پیک به صف چاپ صندوق ارسال شد.'
          : 'رسید مشتری به صف چاپ صندوق ارسال شد.'
      );
    } catch (err: any) {
      toast.error(err?.message || 'خطا در آماده‌سازی چاپ فیش');
    }
  };

  const handleLinkProduction = async (orderId: string) => {
    setActionBusy(true);
    try {
      const res = await linkOrderToProductionApi(orderId);
      setSelectedOrder(res.order);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? res.order : o)));
      toast.success('سفارش با موفقیت به کارگاه تولید (ثبت سفارش تولید) ارجاع شد.');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ارجاع به تولید');
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmDeleteOrder = async () => {
    if (!orderPendingDelete) return;
    setDeletingOrder(true);
    try {
      const target = orderPendingDelete;
      const res = await deleteOnlineOrderAdminApi(target.id);
      setOrders((prev) => prev.filter((o) => o.id !== target.id));
      if (selectedOrder?.id === target.id) {
        setSelectedOrder(null);
      }
      setOrderPendingDelete(null);
      toast.success(
        res.deleted.restoredStock
          ? `سفارش ${res.deleted.publicOrderCode} حذف شد و موجودی رزروشده به انبار آنلاین بازگشت.`
          : `سفارش ${res.deleted.publicOrderCode} با موفقیت حذف شد.`
      );
      await loadAll();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در حذف سفارش آنلاین');
    } finally {
      setDeletingOrder(false);
    }
  };

  const handleSaveInventoryRow = async (
    productId: string,
    patch: Partial<OnlineProductInventoryRecord>
  ) => {
    if (isPeriodLockedForStore) {
      toast.error(`قفل دوره: ویرایش موجودی آنلاین فقط در دوره مرجع «${designatedPeriodName}» مجاز است.`);
      return;
    }
    const current = inventoryMap[productId] || {
      branchId: activeBranchId,
      productId,
      onlineEnabled: true,
      trackInventory: false,
      dailyCap: 0,
      availableQty: 0,
      reservedQty: 0,
      prepMinutes: settings?.defaultPrepMinutes || 20,
      maxPerOrder: 20,
      isCustomOrder: false,
      options: [],
    };
    const merged = { ...current, ...patch };
    setInventoryMap((prev) => ({ ...prev, [productId]: merged }));
    setSavingProdId(productId);
    try {
      const res = await saveOnlineProductInventory(productId, merged);
      setInventoryMap((prev) => ({ ...prev, [productId]: res.item }));
      toast.success('تنظیمات موجودی آنلاین محصول ذخیره شد.');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ذخیره موجودی محصول');
    } finally {
      setSavingProdId(null);
    }
  };

  const handleResetDailyCap = async () => {
    if (isPeriodLockedForStore) {
      toast.error(`قفل دوره: بازنشانی سقف فروش فقط در دوره مرجع «${designatedPeriodName}» مجاز است.`);
      return;
    }
    try {
      const res = await resetDailyInventoryApi();
      toast.success(`سقف فروش روزانه برای ${toFaDigits(res.updatedCount)} محصول بازنشانی شد.`);
      loadAll();
    } catch (err: any) {
      toast.error(err?.message || 'خطا در بازنشانی سقف روزانه');
    }
  };

  const handleSaveSettings = async () => {
    if (isPeriodLockedForStore) {
      toast.error(`قفل دوره: ویرایش تنظیمات فروشگاه آنلاین فقط در دوره مرجع «${designatedPeriodName}» مجاز است.`);
      return;
    }
    if (!settings) return;
    setSavingSettings(true);
    try {
      const res = await saveOnlineStoreSettings(settings);
      setSettings(res.settings);
      toast.success('تنظیمات شعبه و محدوده‌های پیک ذخیره شد.');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ذخیره تنظیمات');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveGateway = async (provider: PaymentGatewayProvider) => {
    if (isPeriodLockedForStore) {
      toast.error(`قفل دوره: ویرایش درگاه پرداخت فقط در دوره مرجع «${designatedPeriodName}» مجاز است.`);
      return;
    }
    const form = gwForms[provider];
    setSavingGw(provider);
    try {
      const res = await savePaymentGatewayAdmin({
        provider,
        enabled: form.enabled,
        sandbox: form.sandbox,
        merchantId: provider === 'zarinpal' && form.secret.trim() ? form.secret.trim() : undefined,
        apiKey: provider === 'idpay' && form.secret.trim() ? form.secret.trim() : undefined,
        callbackBaseUrl: form.callbackBaseUrl,
        currency: form.currency,
      });
      setGateways(res.gateways);
      setGwForms((prev) => ({
        ...prev,
        [provider]: { ...prev[provider], secret: '' },
      }));
      toast.success(`تنظیمات درگاه ${provider === 'zarinpal' ? 'زرین‌پال' : 'آیدی‌پی'} ذخیره شد.`);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ذخیره تنظیمات درگاه');
    } finally {
      setSavingGw(null);
    }
  };

  const publicShopUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${activeBranchSlug ? `/?branch=${encodeURIComponent(activeBranchSlug)}` : '/'}`
      : '/';

  return (
    <div className="space-y-4">
      {!embeddedSection && (
        <>
          <ModuleHeader
            title="فروشگاه آنلاین و مدیریت سفارش‌ها"
            subtitle="مدیریت یکپارچه سفارش‌های وب‌سایت، موجودی روزانه آنلاین شعبه، پیک، کارت‌خوان در محل و درگاه‌های پرداخت ایران"
            icon={ShoppingBag}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <ErpButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(publicShopUrl).catch(() => {});
                    setCopiedShopLink(true);
                    setTimeout(() => setCopiedShopLink(false), 2000);
                    toast.success('لینک فروشگاه آنلاین کپی شد.');
                  }}
                >
                  {copiedShopLink ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                  <span>کپی لینک فروشگاه</span>
                </ErpButton>
                <ErpButton
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    if (onOpenPublicShop) onOpenPublicShop(activeBranchSlug);
                    else if (typeof window !== 'undefined') window.location.href = publicShopUrl;
                  }}
                >
                  <ExternalLink className="w-4 h-4" />
                  <span>مشاهده فروشگاه</span>
                </ErpButton>
              </div>
            }
          />

          <ModulePrimaryTabs
            activeTab={activeTab}
            onChange={(id) => setActiveTab(id as AdminSubTab)}
            tabs={[
              { id: 'orders', label: 'سفارش‌های آنلاین و پیک', icon: ShoppingBag, count: orderStats.newCount || undefined },
              { id: 'couriers', label: 'مدیریت پیک و مالی پیک‌ها', icon: Bike, count: registeredCouriers.filter((c) => c.isActive).length || undefined },
              { id: 'inventory', label: 'موجودی و سقف فروش روزانه', icon: Package },
              { id: 'delivery', label: 'موقعیت شعبه و تعرفه خودکار پیک', icon: Truck },
              { id: 'payments', label: 'درگاه‌های پرداخت و تراکنش‌ها', icon: CreditCard },
              { id: 'promos', label: 'کدهای تخفیف', icon: Tag },
              { id: 'reviews', label: 'دیدگاه مشتریان', icon: MessageSquare },
            ]}
          />
        </>
      )}

      {embeddedSection === 'store_settings' && (
        <div className="flex flex-wrap items-center gap-2 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-2">
          <button
            type="button"
            onClick={() => setActiveTab('delivery')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              activeTab === 'delivery'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            <Truck className="w-3.5 h-3.5" />
            <span>ساعات، موقعیت شعبه و تعرفه پیک</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('payments')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              activeTab === 'payments'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>درگاه‌های پرداخت و تراکنش‌ها</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('promos')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              activeTab === 'promos'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            <Tag className="w-3.5 h-3.5" />
            <span>کدهای تخفیف</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('reviews')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
              activeTab === 'reviews'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>دیدگاه مشتریان</span>
          </button>
        </div>
      )}

      {isPeriodLockedForStore ? (
        <div className="p-3.5 rounded-2xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/35 text-amber-900 dark:text-amber-100 flex items-start gap-2.5 text-xs">
          <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-black">
              قفل دوره در فروشگاه آنلاین: دوره مرجع «{designatedPeriodName}» است
            </div>
            <p className="opacity-90">
              محصولات و قیمت‌های آنلاین از دوره «{designatedPeriodName}» خوانده می‌شوند. در دوره فعلی ({activePeriodName}) امکان تغییر موجودی آنلاین، تنظیمات شعبه یا درگاه پرداخت وجود ندارد؛ برای ویرایش به دوره «{designatedPeriodName}» بروید.
            </p>
          </div>
        </div>
      ) : savedDesignatedPeriodId ? (
        <div className="px-3.5 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800/50 bg-emerald-50/70 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-200 flex items-center gap-2 text-xs font-bold">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>دوره مرجع فعال منوی آنلاین و فروشگاه آنلاین: {designatedPeriodName}</span>
        </div>
      ) : null}

      {activeTab === 'promos' && (
        <OnlinePromoCodesAdminPanel currencyMode={currencyMode} />
      )}

      {activeTab === 'reviews' && (
        <OnlineReviewsAdminPanel />
      )}

      {/* ===================== TAB 1B: COURIERS & COURIER FINANCE ===================== */}
      {activeTab === 'couriers' && (
        <CourierManagementPanel currencyMode={currencyMode} onRefreshParent={loadAll} />
      )}

      {/* ===================== TAB 1: ORDERS ===================== */}
      {activeTab === 'orders' && (
        <div className="space-y-4">
          {/* KPI Row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-xs text-zinc-500">سفارش‌های جدید / منتظر</div>
              <div className="text-2xl font-bold text-sky-600 mt-1 tabular-nums">
                {toFaDigits(orderStats.newCount)}
              </div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-xs text-zinc-500">در حال آماده‌سازی</div>
              <div className="text-2xl font-bold text-violet-600 mt-1 tabular-nums">
                {toFaDigits(orderStats.prepCount)}
              </div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-xs text-zinc-500">در مسیر ارسال (پیک)</div>
              <div className="text-2xl font-bold text-orange-600 mt-1 tabular-nums">
                {toFaDigits(orderStats.deliveryCount)}
              </div>
            </div>
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-4">
              <div className="text-xs text-zinc-500">فروش آنلاین تسویه‌شده</div>
              <div className="text-lg font-bold text-emerald-600 mt-1 tabular-nums">
                {formatMoneyFa(orderStats.paidRevenueRial, currencyMode)}
              </div>
            </div>
          </div>

          <UnifiedToolbar
            searchValue={orderSearch}
            onSearchChange={setOrderSearch}
            searchPlaceholder="جستجو با کد سفارش، نام مشتری یا موبایل..."
            hasActiveFilters={statusFilter !== 'all' || paymentFilter !== 'all' || Boolean(orderSearch)}
            onClearFilters={() => {
              setOrderSearch('');
              setStatusFilter('all');
              setPaymentFilter('all');
            }}
            filters={
              <>
                <div className="min-w-[175px]">
                  <SearchableSelect
                    value={statusFilter}
                    onChange={setStatusFilter}
                    options={[
                      { value: 'all', label: 'همه وضعیت‌های سفارش', searchText: 'همه وضعیت سفارش' },
                      ...Object.entries(ORDER_STATUS_LABELS).map(([k, v]) => ({
                        value: k,
                        label: v,
                        searchText: `${v} ${k}`,
                      })),
                    ]}
                    placeholder="همه وضعیت‌های سفارش"
                    searchPlaceholder="جستجوی وضعیت سفارش..."
                    emptyText="وضعیتی یافت نشد."
                  />
                </div>
                <div className="min-w-[175px]">
                  <SearchableSelect
                    value={paymentFilter}
                    onChange={setPaymentFilter}
                    options={[
                      { value: 'all', label: 'همه وضعیت‌های پرداخت', searchText: 'همه وضعیت پرداخت' },
                      ...Object.entries(PAYMENT_STATUS_LABELS).map(([k, v]) => ({
                        value: k,
                        label: v,
                        searchText: `${v} ${k}`,
                      })),
                    ]}
                    placeholder="همه وضعیت‌های پرداخت"
                    searchPlaceholder="جستجوی وضعیت پرداخت..."
                    emptyText="وضعیتی یافت نشد."
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const rows = orders
                      .filter((o) => o.orderStatus !== 'cancelled')
                      .flatMap((o) =>
                        o.items.map((it) => {
                          const baseTotal = roundBaseQty(Number(it.baseEquivalentTotal ?? it.quantity), 3);
                          const baseSub =
                            it.lineBaseTotalRial ??
                            Math.max(0, it.lineTotalRial - (it.packagingTotalRial || 0));
                          return {
                            'کد سفارش': o.publicOrderCode,
                            'مشتری': o.customerName,
                            'محصول': it.productName,
                            'نوع فروش': it.saleTypeTitle || 'فروش عادی',
                            'تعداد خرید': it.quantity,
                            'معادل واحد پایه': `${baseTotal} ${it.unit}`,
                            'بسته‌بندی': it.packagingTitle || (it.packagingTotalRial ? 'بسته‌بندی استاندارد' : 'بدون بسته‌بندی'),
                            'مبلغ پایه (ریال)': baseSub,
                            'هزینه بسته‌بندی (ریال)': it.packagingTotalRial || 0,
                            'جمع نهایی ردیف (ریال)': it.lineTotalRial,
                          };
                        })
                      );
                    if (rows.length === 0) {
                      toast.info('سفارش فعالی برای خروجی گزارش وجود ندارد.');
                      return;
                    }
                    exportRowsToExcel(rows, 'online-sales-packaging-report', 'فروش و بسته‌بندی آنلاین');
                    toast.success('فایل اکسل گزارش تفکیکی فروش، بسته‌بندی و معادل پایه دانلود شد.');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl border border-emerald-300 dark:border-emerald-700/60 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>خروجی اکسل تفکیکی فروش و بسته‌بندی</span>
                </button>
              </>
            }
            onRefresh={loadAll}
          />

          {/* Compact Sale Types, Packaging & Base Equivalent Summary Strip */}
          {(() => {
            const validOrders = orders.filter((o) => o.orderStatus !== 'cancelled');
            if (validOrders.length === 0) return null;
            const byProductBase = new Map<string, { name: string; unit: string; baseQty: number; soldUnits: number; packagingTotalRial: number; baseSalesRial: number }>();
            let totalPkgRial = 0;
            for (const o of validOrders) {
              totalPkgRial += o.packagingFeeRial || 0;
              for (const it of o.items) {
                const prev = byProductBase.get(it.productId) || {
                  name: it.productName,
                  unit: it.unit,
                  baseQty: 0,
                  soldUnits: 0,
                  packagingTotalRial: 0,
                  baseSalesRial: 0,
                };
                prev.baseQty = roundBaseQty(prev.baseQty + Number(it.baseEquivalentTotal ?? it.quantity), 3);
                prev.soldUnits += it.quantity;
                prev.packagingTotalRial += it.packagingTotalRial || 0;
                prev.baseSalesRial += it.lineBaseTotalRial ?? Math.max(0, it.lineTotalRial - (it.packagingTotalRial || 0));
                byProductBase.set(it.productId, prev);
              }
            }
            const topItems = Array.from(byProductBase.values()).slice(0, 6);
            return (
              <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-3.5 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-zinc-800 dark:text-zinc-100 flex items-center gap-1.5">
                    <BarChart3 className="w-4 h-4 text-amber-600" />
                    <span>خلاصه مصرف پایه و بسته‌بندی سفارش‌های فیلترشده ({toFaDigits(validOrders.length)} سفارش فعال)</span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] font-bold">
                    <span className="text-amber-700 dark:text-amber-300">
                      جمع هزینه بسته‌بندی: {formatMoneyFa(totalPkgRial, currencyMode)}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {topItems.map((row) => (
                    <div
                      key={row.name}
                      className="px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-zinc-800/70 border border-zinc-200/80 dark:border-zinc-700 text-[11px] flex items-center gap-1.5"
                    >
                      <span className="font-bold text-zinc-800 dark:text-zinc-100">{row.name}:</span>
                      <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                        {formatBaseQtyFa(row.baseQty, row.unit)}
                      </span>
                      <span className="text-zinc-400">({toFaDigits(row.soldUnits)} بسته/عدد)</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-zinc-50 dark:bg-zinc-800/70 text-zinc-600 dark:text-zinc-400 border-b border-zinc-200 dark:border-zinc-800">
                  <tr>
                    <th className="py-3 px-3 text-right">کد سفارش</th>
                    <th className="py-3 px-3 text-right">مشتری</th>
                    <th className="py-3 px-3 text-right">تحویل / زمان</th>
                    <th className="py-3 px-3 text-right">پرداخت</th>
                    <th className="py-3 px-3 text-right">مبلغ کل</th>
                    <th className="py-3 px-3 text-right">وضعیت</th>
                    <th className="py-3 px-3 text-center">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {orders.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-zinc-400">
                        هنوز سفارش آنلاینی با این فیلتر ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    orders.map((ord) => (
                      <tr
                        key={ord.id}
                        className="hover:bg-zinc-50 dark:hover:bg-zinc-800/40 cursor-pointer"
                        onClick={() => openOrderDetail(ord)}
                      >
                        <td className="py-3 px-3 font-mono font-bold" dir="ltr">
                          {ord.publicOrderCode}
                        </td>
                        <td className="py-3 px-3">
                          <div className="font-semibold">{ord.customerName}</div>
                          <div className="text-[11px] text-zinc-500" dir="ltr">
                            {ord.customerMobile}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1">
                            {ord.fulfillmentType === 'delivery' ? (
                              <Truck className="w-3.5 h-3.5 text-amber-600" />
                            ) : (
                              <Store className="w-3.5 h-3.5 text-teal-600" />
                            )}
                            <span>{ord.fulfillmentType === 'delivery' ? 'پیک' : 'حضوری'}</span>
                          </div>
                          {ord.requestedSlot && <div className="text-[11px] text-zinc-500">{ord.requestedSlot}</div>}
                        </td>
                        <td className="py-3 px-3">
                          <div>{PAYMENT_METHOD_LABELS[ord.paymentMethod]}</div>
                          <div
                            className={`text-[11px] font-semibold ${
                              ord.paymentStatus === 'paid'
                                ? 'text-emerald-600'
                                : ord.paymentStatus === 'failed'
                                ? 'text-rose-600'
                                : 'text-amber-600'
                            }`}
                          >
                            {PAYMENT_STATUS_LABELS[ord.paymentStatus]}
                          </div>
                        </td>
                        <td className="py-3 px-3 font-bold tabular-nums">
                          {formatMoneyFa(ord.totalRial, currencyMode)}
                        </td>
                        <td className="py-3 px-3">
                          <span className={`px-2 py-1 rounded-md text-[11px] font-bold ${STATUS_BADGE_CLASS[ord.orderStatus]}`}>
                            {ORDER_STATUS_LABELS[ord.orderStatus]}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openOrderDetail(ord)}
                              className="px-2.5 py-1 rounded bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 text-[11px] font-medium cursor-pointer"
                            >
                              مدیریت
                            </button>
                            <button
                              type="button"
                              title="چاپ فیش مشتری"
                              onClick={() => handlePrintOrder(ord.id, 'receipt')}
                              className="p-1.5 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                            >
                              <Printer className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              title="حذف سفارش آنلاین"
                              onClick={() => setOrderPendingDelete(ord)}
                              className="p-1.5 rounded text-zinc-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 2: INVENTORY ===================== */}
      {activeTab === 'inventory' && (
        <div className="space-y-4">
          <UnifiedToolbar
            searchValue={invSearch}
            onSearchChange={setInvSearch}
            searchPlaceholder="جستجو در محصولات ERP (متصل به منوی دیجیتال)..."
            extraSecondaryActions={
              <ErpButton variant="secondary" size="sm" onClick={handleResetDailyCap}>
                <RotateCcw className="w-4 h-4" />
                <span>بازنشانی موجودی امروز به سقف روزانه</span>
              </ErpButton>
            }
          />

          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
            <strong>منبع واحد کاتالوگ:</strong> انتشار هر محصول در «منوی کافه» یا «فروشگاه آنلاین» و هزینه بسته‌بندی اختصاصی آن در تب <strong>کاتالوگ و دسته‌بندی مشترک</strong> تعیین می‌شود. در این جدول می‌توانید سقف فروش روزانه، موجودی لحظه‌ای و حالت سفارش اختصاصی (کیک سفارشی) را در این شعبه کنترل کنید.
          </div>

          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-zinc-50 dark:bg-zinc-800/70 border-b border-zinc-200 dark:border-zinc-800">
                  <tr>
                    <th className="py-2.5 px-3 text-right">محصول</th>
                    <th className="py-2.5 px-3 text-right">قیمت پایه ERP</th>
                    <th className="py-2.5 px-3 text-center">فروش آنلاین</th>
                    <th className="py-2.5 px-3 text-center">کنترل موجودی</th>
                    <th className="py-2.5 px-3 text-center">سقف روزانه</th>
                    <th className="py-2.5 px-3 text-center">موجودی فعلی</th>
                    <th className="py-2.5 px-3 text-center">کیک سفارشی</th>
                    <th className="py-2.5 px-3 text-center">ذخیره</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {erpProducts.map(({ product, inOnlineStore, inCafeMenu, itemPackagingFeeRial, livePriceRial, inv }) => {
                    const setting = db.digitalMenu?.products?.[product.id];
                    const activeSaleTypes = getActiveSaleTypes(setting?.onlineSaleTypes);
                    const isKilo = product.unit === 'کیلو';
                    const unitLabel = isKilo ? 'کیلو' : 'عدد';
                    return (
                    <tr key={product.id}>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold">{product.name}</div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px]">
                          {inOnlineStore ? (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 font-bold">
                              فروشگاه آنلاین
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                              خارج از فروشگاه
                            </span>
                          )}
                          {inCafeMenu && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 font-bold">
                              منوی کافه
                            </span>
                          )}
                          {activeSaleTypes.length > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300 font-bold">
                              {toFaDigits(activeSaleTypes.length)} نوع فروش
                            </span>
                          )}
                          <span className="text-zinc-400">واحد پایه: {unitLabel} · کد {product.code || '-'}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 tabular-nums font-medium">
                        <div>{formatMoneyFa(livePriceRial, currencyMode)} / {unitLabel}</div>
                        {activeSaleTypes.length === 0 && itemPackagingFeeRial > 0 && (
                          <div className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                            + {formatMoneyFa(itemPackagingFeeRial, currencyMode)} بسته‌بندی
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <input
                          type="checkbox"
                          checked={inv.onlineEnabled}
                          onChange={(e) =>
                            setInventoryMap((prev) => ({
                              ...prev,
                              [product.id]: { ...inv, onlineEnabled: e.target.checked },
                            }))
                          }
                        />
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <input
                          type="checkbox"
                          checked={inv.trackInventory}
                          onChange={(e) =>
                            setInventoryMap((prev) => ({
                              ...prev,
                              [product.id]: { ...inv, trackInventory: e.target.checked },
                            }))
                          }
                        />
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <div className="inline-flex items-center gap-1">
                          <input
                            type="number"
                            min={0}
                            step={isKilo ? '0.25' : '1'}
                            disabled={!inv.trackInventory}
                            value={inv.dailyCap}
                            onChange={(e) =>
                              setInventoryMap((prev) => ({
                                ...prev,
                                [product.id]: { ...inv, dailyCap: roundBaseQty(Number(e.target.value || 0), 3) },
                              }))
                            }
                            className="w-20 px-2 py-1 text-center rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 disabled:opacity-40"
                          />
                          <span className="text-[10px] text-zinc-400">{unitLabel}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <div className="inline-flex items-center gap-1">
                          <input
                            type="number"
                            min={0}
                            step={isKilo ? '0.25' : '1'}
                            disabled={!inv.trackInventory}
                            value={inv.availableQty}
                            onChange={(e) =>
                              setInventoryMap((prev) => ({
                                ...prev,
                                [product.id]: { ...inv, availableQty: roundBaseQty(Number(e.target.value || 0), 3) },
                              }))
                            }
                            className="w-20 px-2 py-1 text-center rounded border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 disabled:opacity-40"
                          />
                          <span className="text-[10px] text-zinc-400">{unitLabel}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <input
                          type="checkbox"
                          checked={inv.isCustomOrder}
                          onChange={(e) =>
                            setInventoryMap((prev) => ({
                              ...prev,
                              [product.id]: { ...inv, isCustomOrder: e.target.checked },
                            }))
                          }
                        />
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <ErpButton
                          variant="primary"
                          size="sm"
                          disabled={isPeriodLockedForStore || savingProdId === product.id}
                          onClick={() => handleSaveInventoryRow(product.id, inv)}
                        >
                          {isPeriodLockedForStore ? <Lock className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                        </ErpButton>
                      </td>
                    </tr>
                  );})}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 3: BRANCH & DELIVERY SETTINGS ===================== */}
      {activeTab === 'delivery' && settings && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5 space-y-4">
              <h3 className="font-bold text-sm">تنظیمات عمومی سفارش‌گیری شعبه</h3>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.enabled}
                    onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
                  />
                  <span>فروشگاه آنلاین فعال است</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.acceptingOrders}
                    onChange={(e) => setSettings({ ...settings, acceptingOrders: e.target.checked })}
                  />
                  <span>پذیرش سفارش جدید باز است</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.allowDelivery}
                    onChange={(e) => setSettings({ ...settings, allowDelivery: e.target.checked })}
                  />
                  <span>ارسال با پیک</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.allowPickup}
                    onChange={(e) => setSettings({ ...settings, allowPickup: e.target.checked })}
                  />
                  <span>تحویل حضوری در شعبه</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.allowPosOnDelivery}
                    onChange={(e) => setSettings({ ...settings, allowPosOnDelivery: e.target.checked })}
                  />
                  <span>پرداخت با کارت‌خوان در محل</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.allowCashPickup}
                    onChange={(e) => setSettings({ ...settings, allowCashPickup: e.target.checked })}
                  />
                  <span>پرداخت حضوری در صندوق شعبه</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.allowOnlineGateway}
                    onChange={(e) => setSettings({ ...settings, allowOnlineGateway: e.target.checked })}
                  />
                  <span>پرداخت آنلاین (درگاه بانکی)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer col-span-2 text-emerald-700 dark:text-emerald-400 font-semibold">
                  <input
                    type="checkbox"
                    checked={settings.requireCustomerLogin !== false}
                    onChange={(e) => setSettings({ ...settings, requireCustomerLogin: e.target.checked })}
                  />
                  <span>الزام ورود و تأیید پیامکی موبایل مشتری برای ثبت سفارش آنلاین</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer col-span-2 text-amber-700 dark:text-amber-400 font-semibold">
                  <input
                    type="checkbox"
                    checked={settings.allowPromoCodes !== false}
                    onChange={(e) => setSettings({ ...settings, allowPromoCodes: e.target.checked })}
                  />
                  <span>فعال بودن استفاده از کد تخفیف در فروشگاه آنلاین (در صورت غیرفعال‌سازی، کادر کد تخفیف نمایش داده نمی‌شود)</span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block mb-1 text-zinc-500">ساعت شروع سفارش‌گیری</label>
                  <input
                    type="time"
                    value={settings.openHour}
                    onChange={(e) => setSettings({ ...settings, openHour: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">ساعت پایان سفارش‌گیری</label>
                  <input
                    type="time"
                    value={settings.closeHour}
                    onChange={(e) => setSettings({ ...settings, closeHour: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                  />
                </div>
                <div className="col-span-2 text-[11px] text-zinc-400 -mt-1">
                  برای پذیرش سفارش در تمام ساعات شبانه‌روز، هر دو فیلد ساعت را برابر (مثلاً 00:00) قرار دهید.
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">حداقل سبد خرید (ریال)</label>
                  <input
                    type="number"
                    value={settings.minOrderRial}
                    onChange={(e) => setSettings({ ...settings, minOrderRial: Number(e.target.value || 0) })}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                  />
                  <div className="text-[10px] text-zinc-400 mt-0.5">
                    معادل: {formatMoneyFa(settings.minOrderRial, 'toman')}
                  </div>
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">هزینه بسته‌بندی (ریال)</label>
                  <input
                    type="number"
                    value={settings.packagingFeeRial}
                    onChange={(e) => setSettings({ ...settings, packagingFeeRial: Number(e.target.value || 0) })}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">نمایش واحد پول در فروشگاه</label>
                  <select
                    value={settings.currencyMode}
                    onChange={(e) =>
                      setSettings({ ...settings, currencyMode: e.target.value === 'rial' ? 'rial' : 'toman' })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                  >
                    <option value="toman">تومان (ذخیره سرور: ریال)</option>
                    <option value="rial">ریال</option>
                  </select>
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">تلفن پشتیبانی شعبه</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={settings.supportPhone}
                    onChange={(e) => setSettings({ ...settings, supportPhone: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                  />
                </div>
              </div>

              <div className="text-xs">
                <label className="block mb-1 text-zinc-500">آدرس تحویل حضوری شعبه</label>
                <input
                  type="text"
                  value={settings.pickupAddressFa}
                  onChange={(e) => setSettings({ ...settings, pickupAddressFa: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                />
              </div>

              <div className="text-xs">
                <label className="block mb-1 text-zinc-500">پیام اطلاع‌رسانی بالای فروشگاه</label>
                <textarea
                  rows={2}
                  value={settings.storeNoticeFa}
                  onChange={(e) => setSettings({ ...settings, storeNoticeFa: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                />
              </div>
            </div>

            {/* Branch Coordinates & Automatic Delivery Pricing Engine */}
            <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5 space-y-4 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sm flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-emerald-500" />
                  <span>موقعیت شعبه روی نقشه و محاسبه خودکار کرایه پیک</span>
                </h3>
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold">
                  محاسبه خودکار بدون نیاز به انتخاب مشتری
                </span>
              </div>

              <LocationMapPicker
                theme="erp"
                lat={settings.branchLat ?? 35.7219}
                lng={settings.branchLng ?? 51.3347}
                heightClass="h-52"
                maxRadiusKm={settings.deliveryMaxRadiusKm || 15}
                autoReverseGeocode={false}
                helperText="پین را دقیقاً روی موقعیت فیزیکی این شعبه قرار دهید تا فاصله و نزدیک‌ترین شعبه دقیق محاسبه شود."
                onSelect={({ lat, lng }) =>
                  setSettings({ ...settings, branchLat: lat, branchLng: lng })
                }
              />

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block mb-1 text-zinc-500">حالت محاسبه کرایه</label>
                  <select
                    value={settings.deliveryPricingMode || 'distance'}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        deliveryPricingMode: e.target.value as DeliveryPricingMode,
                      })
                    }
                    className="w-full"
                  >
                    <option value="distance">فرمول هوشمند مسافت (کیلومتری)</option>
                    <option value="tiered">تعرفه پله‌ای بر اساس مسافت</option>
                  </select>
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">حداکثر شعاع ارسال (کیلومتر)</label>
                  <input
                    type="number"
                    min={1}
                    max={80}
                    step={0.5}
                    value={settings.deliveryMaxRadiusKm ?? 15}
                    onChange={(e) =>
                      setSettings({ ...settings, deliveryMaxRadiusKm: Number(e.target.value || 15) })
                    }
                    className="w-full"
                  />
                </div>
                <div>
                  <label className="block mb-1 text-zinc-500">ارسال رایگان بالای (ریال)</label>
                  <input
                    type="number"
                    min={0}
                    step={100000}
                    value={settings.deliveryFreeAboveRial ?? 0}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        deliveryFreeAboveRial: Number(e.target.value || 0),
                      })
                    }
                    className="w-full"
                  />
                </div>
              </div>

              {(settings.deliveryPricingMode || 'distance') === 'distance' ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-200 dark:border-zinc-800">
                  <div>
                    <label className="block mb-1 text-zinc-500">کرایه پایه (ریال)</label>
                    <input
                      type="number"
                      min={0}
                      step={50000}
                      value={settings.deliveryBaseFeeRial ?? 350000}
                      onChange={(e) =>
                        setSettings({ ...settings, deliveryBaseFeeRial: Number(e.target.value || 0) })
                      }
                      className="w-full"
                    />
                    <div className="text-[10px] text-zinc-400 mt-0.5">
                      {formatMoneyFa(settings.deliveryBaseFeeRial ?? 350000, 'toman')}
                    </div>
                  </div>
                  <div>
                    <label className="block mb-1 text-zinc-500">مسافت مشمول پایه (km)</label>
                    <input
                      type="number"
                      min={0}
                      max={20}
                      step={0.5}
                      value={settings.deliveryIncludedKm ?? 2}
                      onChange={(e) =>
                        setSettings({ ...settings, deliveryIncludedKm: Number(e.target.value || 0) })
                      }
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-zinc-500">نرخ هر کیلومتر مازاد (ریال)</label>
                    <input
                      type="number"
                      min={0}
                      step={10000}
                      value={settings.deliveryPerKmFeeRial ?? 120000}
                      onChange={(e) =>
                        setSettings({ ...settings, deliveryPerKmFeeRial: Number(e.target.value || 0) })
                      }
                      className="w-full"
                    />
                    <div className="text-[10px] text-zinc-400 mt-0.5">
                      {formatMoneyFa(settings.deliveryPerKmFeeRial ?? 120000, 'toman')} / km
                    </div>
                  </div>
                  <div>
                    <label className="block mb-1 text-zinc-500">ضریب مسیر شهری</label>
                    <input
                      type="number"
                      min={1}
                      max={2.5}
                      step={0.05}
                      value={settings.deliveryRoadFactor ?? 1.3}
                      onChange={(e) =>
                        setSettings({ ...settings, deliveryRoadFactor: Number(e.target.value || 1.3) })
                      }
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-zinc-500">رُندسازی مبلغ (ریال)</label>
                    <input
                      type="number"
                      min={0}
                      step={10000}
                      value={settings.deliveryRoundingStepRial ?? 50000}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          deliveryRoundingStepRial: Number(e.target.value || 0),
                        })
                      }
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 text-zinc-500">ضریب اوج ترافیک / بارندگی</label>
                    <input
                      type="number"
                      min={1}
                      max={3}
                      step={0.1}
                      value={settings.deliveryPeakMultiplier ?? 1}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          deliveryPeakMultiplier: Number(e.target.value || 1),
                        })
                      }
                      className="w-full"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-2 p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-200 dark:border-zinc-800">
                  <div className="flex items-center justify-between">
                    <span className="font-bold">پله‌های مسافتی ارسال</span>
                    <button
                      type="button"
                      onClick={() => {
                        const prevTiers = settings.deliveryTiers || [];
                        const lastMax = prevTiers[prevTiers.length - 1]?.maxKm || 3;
                        const nextMax = lastMax + 3;
                        const nextTier: DeliveryDistanceTier = {
                          id: `tier-${Date.now()}`,
                          label: `شعاع ${lastMax} تا ${nextMax} کیلومتر`,
                          maxKm: nextMax,
                          feeRial: 500_000,
                          freeAboveRial: settings.deliveryFreeAboveRial || 0,
                          estimatedMinutes: 40,
                        };
                        setSettings({
                          ...settings,
                          deliveryTiers: [...prevTiers, nextTier],
                        });
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600/20 text-emerald-500 px-2.5 py-1 text-[11px] font-bold cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      پله جدید
                    </button>
                  </div>
                  {(settings.deliveryTiers || []).map((t, idx) => (
                    <div key={t.id} className="grid grid-cols-4 gap-2 items-end">
                      <div>
                        <label className="text-[10px] text-zinc-500">تا مسافت (km)</label>
                        <input
                          type="number"
                          step={0.5}
                          value={t.maxKm}
                          onChange={(e) => {
                            const next = [...(settings.deliveryTiers || [])];
                            const val = Number(e.target.value || 1);
                            next[idx] = { ...t, maxKm: val, label: `شعاع تا ${val} کیلومتر` };
                            setSettings({ ...settings, deliveryTiers: next });
                          }}
                          className="w-full"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-zinc-500">کرایه (ریال)</label>
                        <input
                          type="number"
                          step={50000}
                          value={t.feeRial}
                          onChange={(e) => {
                            const next = [...(settings.deliveryTiers || [])];
                            next[idx] = { ...t, feeRial: Number(e.target.value || 0) };
                            setSettings({ ...settings, deliveryTiers: next });
                          }}
                          className="w-full"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-zinc-500">زمان (دقیقه)</label>
                        <input
                          type="number"
                          value={t.estimatedMinutes}
                          onChange={(e) => {
                            const next = [...(settings.deliveryTiers || [])];
                            next[idx] = { ...t, estimatedMinutes: Number(e.target.value || 30) };
                            setSettings({ ...settings, deliveryTiers: next });
                          }}
                          className="w-full"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setSettings({
                            ...settings,
                            deliveryTiers: (settings.deliveryTiers || []).filter(
                              (_, i) => i !== idx
                            ),
                          })
                        }
                        className="p-2 text-rose-500 hover:bg-rose-500/10 rounded-lg justify-self-center cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Live Formula Preview */}
              {(() => {
                const bLat = settings.branchLat ?? 35.7219;
                const bLng = settings.branchLng ?? 51.3347;
                const sample3 = calculateAutoDeliveryQuote({
                  settings,
                  customerLat: bLat + 0.02,
                  customerLng: bLng + 0.01,
                  subtotalRial: 1_000_000,
                });
                const sample7 = calculateAutoDeliveryQuote({
                  settings,
                  customerLat: bLat + 0.045,
                  customerLng: bLng + 0.03,
                  subtotalRial: 1_000_000,
                });
                return (
                  <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 px-3 py-2.5 text-[11px] flex flex-wrap items-center justify-between gap-2 text-emerald-700 dark:text-emerald-300">
                    <span>
                      پیش‌نمایش کرایه خودکار: ~{sample3.roadDistanceKm} km ←{' '}
                      <strong>{formatMoneyFa(sample3.feeRial, currencyMode)}</strong>
                    </span>
                    <span>
                      ~{sample7.roadDistanceKm} km ←{' '}
                      <strong>{formatMoneyFa(sample7.feeRial, currencyMode)}</strong>
                    </span>
                  </div>
                );
              })()}

              <div className="pt-1">
                <ErpButton variant="primary" onClick={handleSaveSettings} disabled={isPeriodLockedForStore || savingSettings}>
                  {isPeriodLockedForStore ? <Lock className="w-4 h-4" /> : <Save className="w-4 h-4" />}
                  <span>
                    {isPeriodLockedForStore
                      ? 'قفل (فقط در دوره مرجع)'
                      : savingSettings
                        ? 'در حال ذخیره...'
                        : 'ذخیره تنظیمات شعبه و تعرفه خودکار پیک'}
                  </span>
                </ErpButton>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== TAB 4: IRANIAN PAYMENT GATEWAYS & TRANSACTIONS ===================== */}
      {activeTab === 'payments' && (
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 text-xs text-sky-900 dark:text-sky-200 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <strong>امنیت کلیدهای درگاه پرداخت:</strong> کلیدهای زرین‌پال و آیدی‌پی صرفاً در سرور نگهداری می‌شوند و هرگز به مرورگر برگردانده نمی‌شوند. در محیط عملیاتی اوبونتو توصیه می‌شود کلیدها را در فایل <code dir="ltr">.env</code> قرار دهید. تا زمان ثبت کلید واقعی، درگاه به‌صورت ایمن غیرفعال می‌ماند.
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {gateways.map((gw) => {
              const form = gwForms[gw.provider];
              return (
                <div
                  key={gw.provider}
                  className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl p-5 space-y-4 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-bold text-sm">{gw.labelFa}</h3>
                      <div className="text-[11px] text-zinc-500 mt-0.5">
                        {gw.hasCredentials
                          ? `کلید ثبت‌شده: ${gw.merchantIdMasked} ${gw.configuredViaEnv ? '(از .env)' : '(دیتابیس سرور)'}`
                          : 'کلید درگاه هنوز پیکربندی نشده است'}
                      </div>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${
                        gw.enabled && gw.hasCredentials
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                      }`}
                    >
                      {gw.enabled && gw.hasCredentials ? 'فعال' : 'غیرفعال'}
                    </span>
                  </div>

                  <div className="flex items-center gap-5">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.enabled}
                        onChange={(e) =>
                          setGwForms((prev) => ({
                            ...prev,
                            [gw.provider]: { ...form, enabled: e.target.checked },
                          }))
                        }
                      />
                      <span>فعال‌سازی در فروشگاه</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={form.sandbox}
                        onChange={(e) =>
                          setGwForms((prev) => ({
                            ...prev,
                            [gw.provider]: { ...form, sandbox: e.target.checked },
                          }))
                        }
                      />
                      <span>حالت آزمایشی (Sandbox)</span>
                    </label>
                  </div>

                  <div>
                    <label className="block mb-1 text-zinc-500">
                      {gw.provider === 'zarinpal' ? 'Merchant ID جدید (اختیاری)' : 'API Key جدید (اختیاری)'}
                    </label>
                    <input
                      type="password"
                      dir="ltr"
                      value={form.secret}
                      disabled={gw.configuredViaEnv}
                      onChange={(e) =>
                        setGwForms((prev) => ({
                          ...prev,
                          [gw.provider]: { ...form, secret: e.target.value },
                        }))
                      }
                      placeholder={
                        gw.configuredViaEnv
                          ? 'تنظیم‌شده از طریق متغیر محیطی .env'
                          : 'برای تغییر کلید، مقدار جدید را وارد کنید'
                      }
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 disabled:opacity-50"
                    />
                  </div>

                  <div>
                    <label className="block mb-1 text-zinc-500">آدرس عمومی دامنه جهت بازگشت درگاه (HTTPS)</label>
                    <input
                      type="url"
                      dir="ltr"
                      value={form.callbackBaseUrl}
                      onChange={(e) =>
                        setGwForms((prev) => ({
                          ...prev,
                          [gw.provider]: { ...form, callbackBaseUrl: e.target.value },
                        }))
                      }
                      placeholder="https://shop.gatan.ir"
                      className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                    />
                  </div>

                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={isPeriodLockedForStore || savingGw === gw.provider}
                    onClick={() => handleSaveGateway(gw.provider)}
                  >
                    {isPeriodLockedForStore ? <Lock className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                    <span>
                      {isPeriodLockedForStore
                        ? 'قفل (فقط در دوره مرجع)'
                        : `ذخیره تنظیمات ${gw.provider === 'zarinpal' ? 'زرین‌پال' : 'آیدی‌پی'}`}
                    </span>
                  </ErpButton>
                </div>
              );
            })}
          </div>

          {/* Payment Ledger */}
          <div className="bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 font-bold text-xs">
              گزارش تراکنش‌های پرداخت آنلاین و کارت‌خوان در محل
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-zinc-50 dark:bg-zinc-800/70">
                  <tr>
                    <th className="py-2.5 px-3 text-right">تاریخ</th>
                    <th className="py-2.5 px-3 text-right">روش پرداخت</th>
                    <th className="py-2.5 px-3 text-right">مبلغ</th>
                    <th className="py-2.5 px-3 text-right">وضعیت</th>
                    <th className="py-2.5 px-3 text-right">کد پیگیری / RRN</th>
                    <th className="py-2.5 px-3 text-right">تأییدکننده / خزانه</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {transactions.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-zinc-400">
                        تراکنشی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    transactions.map((tx) => (
                      <tr key={tx.id}>
                        <td className="py-2.5 px-3">{new Date(tx.createdAt).toLocaleString('fa-IR')}</td>
                        <td className="py-2.5 px-3">{PAYMENT_METHOD_LABELS[tx.method]}</td>
                        <td className="py-2.5 px-3 font-bold tabular-nums">
                          {formatMoneyFa(tx.amountRial, currencyMode)}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                              tx.status === 'verified'
                                ? 'bg-emerald-100 text-emerald-800'
                                : tx.status === 'failed'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {tx.status === 'verified' ? 'تأییدشده' : tx.status === 'failed' ? 'ناموفق' : tx.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono" dir="ltr">
                          {tx.refId || tx.posRrn || tx.authority || '-'}
                        </td>
                        <td className="py-2.5 px-3">
                          <div>{tx.confirmedBy || (tx.gatewayProvider ? `درگاه ${tx.gatewayProvider}` : '-')}</div>
                          {tx.treasuryReceiptId && (
                            <div className="text-[10px] text-emerald-600">سند خزانه ثبت شد</div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ===================== ORDER DETAIL & OPERATIONS MODAL ===================== */}
      {selectedOrder && (
        <div
          className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
          onClick={() => setSelectedOrder(null)}
        >
          <div
            className="bg-white dark:bg-zinc-900 w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-2xl p-5 space-y-5 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-base font-bold" dir="ltr">
                    {selectedOrder.publicOrderCode}
                  </span>
                  <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${STATUS_BADGE_CLASS[selectedOrder.orderStatus]}`}>
                    {ORDER_STATUS_LABELS[selectedOrder.orderStatus]}
                  </span>
                </div>
                <div className="text-zinc-500 mt-1">
                  {selectedOrder.customerName} • <span dir="ltr">{selectedOrder.customerMobile}</span> • ثبت:{' '}
                  {new Date(selectedOrder.createdAt).toLocaleString('fa-IR')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Professional 80mm Thermal Print Panel (Direct Browser Print + POS Queue) */}
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-zinc-800/50 border border-slate-200 dark:border-zinc-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-black text-slate-700 dark:text-zinc-200 flex items-center gap-1.5">
                  <Receipt className="w-3.5 h-3.5 text-emerald-600" />
                  <span>چاپ حرفه‌ای فیش‌پرینتر (۸۰ میلیمتر)</span>
                </span>
                <span className="text-[10.5px] text-slate-500 dark:text-zinc-400">
                  چاپ مستقیم مرورگر یا ارسال خودکار به صف چاپ صندوق
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <ErpButton
                  variant="primary"
                  size="sm"
                  onClick={() => handlePrintOrder(selectedOrder.id, 'receipt', 'direct')}
                  title="چاپ مستقیم رسید مشتری با QR کد پیگیری روی فیش‌پرینتر ۸۰ میلیمتری"
                >
                  <Receipt className="w-3.5 h-3.5" />
                  <span>چاپ فیش مشتری (۸۰mm)</span>
                </ErpButton>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  onClick={() => handlePrintOrder(selectedOrder.id, 'workshop', 'direct')}
                  title="چاپ مستقیم تیکت آماده‌سازی کارگاه"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>چاپ تیکت آماده‌سازی</span>
                </ErpButton>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  onClick={() => handlePrintOrder(selectedOrder.id, 'courier', 'direct')}
                  title="چاپ مستقیم فیش ارسال پیک با آدرس درشت و QR لوکیشن"
                >
                  <Bike className="w-3.5 h-3.5" />
                  <span>چاپ فیش ارسال پیک</span>
                </ErpButton>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-200/80 dark:border-zinc-700/70">
                <span className="text-[10.5px] font-bold text-slate-500 dark:text-zinc-400 ml-1">
                  ارسال به صف چاپ صندوق:
                </span>
                <button
                  type="button"
                  onClick={() => handlePrintOrder(selectedOrder.id, 'receipt', 'enqueue')}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-bold text-slate-700 dark:text-zinc-200 hover:border-emerald-500 cursor-pointer"
                >
                  صف رسید مشتری
                </button>
                <button
                  type="button"
                  onClick={() => handlePrintOrder(selectedOrder.id, 'workshop', 'enqueue')}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-bold text-slate-700 dark:text-zinc-200 hover:border-emerald-500 cursor-pointer"
                >
                  صف تیکت کارگاه
                </button>
                <button
                  type="button"
                  onClick={() => handlePrintOrder(selectedOrder.id, 'courier', 'enqueue')}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-bold text-slate-700 dark:text-zinc-200 hover:border-emerald-500 cursor-pointer"
                >
                  صف فیش پیک
                </button>
              </div>
            </div>

            {/* Quick Action Bar: Production Link, POS Confirm & Delete */}
            <div className="flex flex-wrap items-center gap-2">
              {!selectedOrder.linkedProductionOrderId ? (
                <ErpButton
                  variant="secondary"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => handleLinkProduction(selectedOrder.id)}
                >
                  <ChefHat className="w-3.5 h-3.5" />
                  <span>ارجاع به کارگاه تولید (کیک/سفارشی)</span>
                </ErpButton>
              ) : (
                <span className="px-2.5 py-1 rounded bg-emerald-50 text-emerald-800 text-[11px] font-medium">
                  متصل به سفارش تولید کارگاه
                </span>
              )}
              {selectedOrder.paymentStatus !== 'paid' && selectedOrder.orderStatus !== 'cancelled' && (
                <ErpButton variant="primary" size="sm" onClick={() => setPosModalOpen((v) => !v)}>
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>تأیید پرداخت کارت‌خوان / حضوری</span>
                </ErpButton>
              )}
              <button
                type="button"
                disabled={actionBusy || deletingOrder}
                onClick={() => setOrderPendingDelete(selectedOrder)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>حذف سفارش</span>
              </button>
            </div>

            {/* POS Payment Confirmation Inline Panel */}
            {posModalOpen && (
              <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-3">
                <div className="font-bold text-emerald-900 dark:text-emerald-200">
                  تأیید رسمی پرداخت و ثبت سند خزانه‌داری
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <select
                    value={posChannel}
                    onChange={(e) => setPosChannel(e.target.value === 'cash' ? 'cash' : 'pos')}
                    className="px-2.5 py-2 rounded-lg border border-emerald-300 bg-white dark:bg-zinc-900"
                  >
                    <option value="pos">کارت‌خوان (POS)</option>
                    <option value="cash">نقدی / صندوق شعبه</option>
                  </select>
                  {posChannel === 'pos' && (
                    <>
                      <SearchableSelect
                        value={posTerminalId}
                        onChange={setPosTerminalId}
                        options={[
                          { value: '', label: 'انتخاب دستگاه کارت‌خوان...' },
                          ...activePosTerminals.map((t) => ({
                            value: t.id,
                            label: `${t.pspName} — ${t.model} (${t.terminalId})`,
                            searchText: `${t.pspName} ${t.model} ${t.terminalId}`,
                          })),
                        ]}
                        placeholder="انتخاب دستگاه کارت‌خوان..."
                        searchPlaceholder="جستجوی کارت‌خوان..."
                        emptyText="دستگاهی یافت نشد."
                        usePortal
                      />
                      <input
                        type="text"
                        dir="ltr"
                        value={posRrn}
                        onChange={(e) => setPosRrn(e.target.value)}
                        placeholder="شماره پیگیری / RRN *"
                        className="px-2.5 py-2 rounded-lg border border-emerald-300 bg-white dark:bg-zinc-900"
                      />
                    </>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={posNote}
                    onChange={(e) => setPosNote(e.target.value)}
                    placeholder="توضیح تکمیلی (اختیاری)"
                    className="flex-1 px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-white dark:bg-zinc-900"
                  />
                  <ErpButton variant="primary" size="sm" disabled={actionBusy} onClick={handleConfirmPosPayment}>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>ثبت تأیید پرداخت</span>
                  </ErpButton>
                </div>
              </div>
            )}

            {/* Status Transitions */}
            {(ALLOWED_ORDER_TRANSITIONS[selectedOrder.orderStatus] || []).length > 0 && (
              <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200 dark:border-zinc-700 space-y-2">
                <div className="font-bold">تغییر وضعیت سفارش:</div>
                <div className="flex flex-wrap gap-2">
                  {ALLOWED_ORDER_TRANSITIONS[selectedOrder.orderStatus].map((nextSt) => (
                    <ErpButton
                      key={nextSt}
                      variant={nextSt === 'cancelled' ? 'danger' : 'secondary'}
                      size="sm"
                      disabled={actionBusy}
                      onClick={() => handleStatusChange(selectedOrder.id, nextSt)}
                    >
                      {nextSt === 'cancelled' ? <XCircle className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                      <span>{ORDER_STATUS_LABELS[nextSt]}</span>
                    </ErpButton>
                  ))}
                </div>
              </div>
            )}

            {/* Delivery & Courier Assignment */}
            {selectedOrder.fulfillmentType === 'delivery' && (
              <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 space-y-3">
                <div className="font-bold flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <Truck className="w-4 h-4 text-amber-600" />
                    <span>ارسال با پیک — {DELIVERY_STATUS_LABELS[selectedOrder.deliveryStatus]}</span>
                  </span>
                  <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                    {selectedOrder.deliveryDistanceKm ? (
                      <span>مسافت: {toFaDigits(selectedOrder.deliveryDistanceKm)} کیلومتر</span>
                    ) : null}
                    {selectedOrder.deliveryZoneName && <span>{selectedOrder.deliveryZoneName}</span>}
                  </div>
                </div>
                <div className="text-zinc-600 dark:text-zinc-400 space-y-1.5">
                  <div>
                    آدرس: {selectedOrder.deliveryAddress}
                    {selectedOrder.deliveryNotes ? ` (${selectedOrder.deliveryNotes})` : ''}
                  </div>
                  {selectedOrder.customerLat && selectedOrder.customerLng && (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <a
                        href={`https://nshn.ir/?lat=${selectedOrder.customerLat}&lng=${selectedOrder.customerLng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 px-2.5 py-1 text-[11px] font-bold hover:underline"
                      >
                        <MapPin className="w-3 h-3" />
                        مسیریابی نشان
                      </a>
                      <a
                        href={`https://balad.ir/location?latitude=${selectedOrder.customerLat}&longitude=${selectedOrder.customerLng}&zoom=16`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 px-2.5 py-1 text-[11px] font-bold hover:underline"
                      >
                        مسیریابی بلد
                      </a>
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${selectedOrder.customerLat},${selectedOrder.customerLng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-2.5 py-1 text-[11px] font-bold hover:underline"
                      >
                        گوگل‌مپ
                      </a>
                    </div>
                  )}
                </div>

                {selectedOrder.orderStatus !== 'cancelled' && selectedOrder.orderStatus !== 'completed' && (
                  <div className="space-y-2 pt-1 border-t border-zinc-200 dark:border-zinc-800">
                    {registeredCouriers.filter((c) => c.isActive).length > 0 && (
                      <div>
                        <label className="block text-[11px] text-zinc-500 mb-1">
                          انتخاب سریع از ناوگان پیک‌های ثبت‌شده (محاسبه خودکار دستمزد)
                        </label>
                        <SearchableSelect
                          value={selectedCourierId}
                          onChange={handleSelectRegisteredCourier}
                          options={[
                            { value: '', label: 'انتخاب پیک ثبت‌شده یا ورود دستی...' },
                            ...registeredCouriers
                              .filter((c) => c.isActive)
                              .map((c) => ({
                                value: c.id,
                                label: `${c.fullName} — ${COURIER_AVAILABILITY_LABELS[c.availability]} (${toFaDigits(c.mobile)})`,
                                searchText: `${c.fullName} ${c.mobile} ${COURIER_AVAILABILITY_LABELS[c.availability]}`,
                              })),
                          ]}
                          placeholder="انتخاب پیک ثبت‌شده یا ورود دستی..."
                          searchPlaceholder="جستجوی نام یا موبایل پیک..."
                          emptyText="پیکی یافت نشد."
                          usePortal
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                      <input
                        type="text"
                        value={courierName}
                        onChange={(e) => setCourierName(e.target.value)}
                        placeholder="نام پیک *"
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                      />
                      <input
                        type="tel"
                        dir="ltr"
                        value={courierPhone}
                        onChange={(e) => setCourierPhone(e.target.value)}
                        placeholder="موبایل پیک"
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                      />
                      <input
                        type="number"
                        min={0}
                        value={courierWageRial}
                        onChange={(e) => setCourierWageRial(e.target.value)}
                        placeholder="دستمزد پیک (ریال)"
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                      />
                      <input
                        type="number"
                        min={0}
                        value={courierTipRial}
                        onChange={(e) => setCourierTipRial(e.target.value)}
                        placeholder="انعام / پاداش (ریال)"
                        className="px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        type="text"
                        value={courierNote}
                        onChange={(e) => setCourierNote(e.target.value)}
                        placeholder="یادداشت اعزام (اختیاری)"
                        className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800"
                      />
                      <div className="flex gap-1.5">
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          disabled={actionBusy}
                          onClick={() => handleAssignCourier(false)}
                        >
                          ذخیره پیک
                        </ErpButton>
                        <ErpButton
                          variant="primary"
                          size="sm"
                          disabled={actionBusy}
                          onClick={() => handleAssignCourier(true)}
                        >
                          اعزام و ارسال شد
                        </ErpButton>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Items & Totals */}
            <div className="border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-zinc-50 dark:bg-zinc-800/60">
                  <tr>
                    <th className="py-2 px-3 text-right">محصول / نوع فروش و بسته‌بندی</th>
                    <th className="py-2 px-3 text-center">تعداد</th>
                    <th className="py-2 px-3 text-center">معادل پایه</th>
                    <th className="py-2 px-3 text-left">مبلغ ردیف</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {selectedOrder.items.map((it) => {
                    const baseTotal = roundBaseQty(Number(it.baseEquivalentTotal ?? it.quantity), 3);
                    const lineBase =
                      it.lineBaseTotalRial ?? Math.max(0, it.lineTotalRial - (it.packagingTotalRial || 0));
                    return (
                      <tr key={it.id}>
                        <td className="py-2.5 px-3 space-y-1">
                          <div className="font-semibold flex flex-wrap items-center gap-1.5">
                            <span>{it.productName}</span>
                            {it.saleTypeTitle && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200 text-[10.5px] font-bold">
                                {it.saleTypeTitle}
                              </span>
                            )}
                          </div>
                          {(it.packagingTitle || (it.packagingTotalRial || 0) > 0) && (
                            <div className="text-[11px] text-zinc-600 dark:text-zinc-300 flex flex-wrap items-center gap-1.5">
                              <span>بسته‌بندی: <strong>{it.packagingTitle || 'استاندارد'}</strong></span>
                              {(it.packagingTotalRial || 0) > 0 ? (
                                <span className="text-amber-700 dark:text-amber-400">
                                  ({formatMoneyFa(it.packagingTotalRial || 0, currencyMode)})
                                </span>
                              ) : (
                                <span className="text-emerald-600">(رایگان)</span>
                              )}
                            </div>
                          )}
                          {it.selectedOptions.length > 0 && (
                            <div className="text-[11px] text-zinc-500">
                              {it.selectedOptions.map((o) => `${o.groupTitle}: ${o.choiceLabel}`).join(' • ')}
                            </div>
                          )}
                          {it.itemNote && <div className="text-[11px] text-amber-700">توضیح: {it.itemNote}</div>}
                        </td>
                        <td className="py-2.5 px-3 text-center tabular-nums font-bold">
                          {toFaDigits(it.quantity)}
                        </td>
                        <td className="py-2.5 px-3 text-center tabular-nums">
                          <span className="px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 font-bold text-[11px]">
                            {formatBaseQtyFa(baseTotal, it.unit)}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-left tabular-nums">
                          <div className="font-semibold">
                            {formatMoneyFa(it.lineTotalRial, currencyMode)}
                          </div>
                          {(it.packagingTotalRial || 0) > 0 && (
                            <div className="text-[10px] text-zinc-500">
                              پایه: {formatMoneyFa(lineBase, currencyMode)} + بسته‌بندی:{' '}
                              {formatMoneyFa(it.packagingTotalRial || 0, currencyMode)}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="p-3 bg-zinc-50 dark:bg-zinc-800/40 border-t border-zinc-200 dark:border-zinc-800 space-y-1.5">
                <div className="flex flex-wrap justify-between gap-2 text-[11px] text-zinc-600 dark:text-zinc-300">
                  <span>جمع پایه اقلام: {formatMoneyFa(selectedOrder.subtotalRial, currencyMode)}</span>
                  {selectedOrder.packagingFeeRial > 0 && (
                    <span>جمع بسته‌بندی: {formatMoneyFa(selectedOrder.packagingFeeRial, currencyMode)}</span>
                  )}
                  {selectedOrder.deliveryFeeRial > 0 && (
                    <span>ارسال پیک: {formatMoneyFa(selectedOrder.deliveryFeeRial, currencyMode)}</span>
                  )}
                </div>
                <div className="flex flex-wrap justify-between gap-2 font-bold pt-1 border-t border-zinc-200/70 dark:border-zinc-700/70">
                  <span>
                    پرداخت: {PAYMENT_METHOD_LABELS[selectedOrder.paymentMethod]} (
                    {PAYMENT_STATUS_LABELS[selectedOrder.paymentStatus]})
                  </span>
                  <span className="tabular-nums">جمع کل: {formatMoneyFa(selectedOrder.totalRial, currencyMode)}</span>
                </div>
              </div>
            </div>

            {selectedOrder.orderStatus === 'pending_payment' && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>این سفارش در انتظار تکمیل پرداخت درگاه آنلاین است و تا زمان تأیید وریفای بانکی پرداخت‌شده محسوب نمی‌شود.</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================== DELETE ORDER CONFIRMATION MODAL ===================== */}
      {orderPendingDelete && (
        <div
          className="fixed inset-0 z-[70] bg-black/55 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => {
            if (!deletingOrder) setOrderPendingDelete(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-5 space-y-4 shadow-2xl text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                  حذف سفارش آنلاین{' '}
                  <span className="font-mono" dir="ltr">
                    {orderPendingDelete.publicOrderCode}
                  </span>
                </h3>
                <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed">
                  آیا از حذف کامل سفارش مشتری «{orderPendingDelete.customerName}» به مبلغ{' '}
                  <strong>{formatMoneyFa(orderPendingDelete.totalRial, currencyMode)}</strong> اطمینان دارید؟
                </p>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-800/60 border border-zinc-200 dark:border-zinc-700 text-[11px] text-zinc-600 dark:text-zinc-300 space-y-1">
              <div>• این عملیات غیرقابل بازگشت است و اطلاعات سفر پیک مرتبط با این سفارش نیز حذف می‌شود.</div>
              {orderPendingDelete.stockReserved && (
                <div>• موجودی رزروشده این سفارش به‌صورت خودکار به موجودی آنلاین شعبه بازگردانده می‌شود.</div>
              )}
              {orderPendingDelete.paymentStatus === 'paid' && (
                <div className="text-rose-600 dark:text-rose-400 font-semibold">
                  • توجه: این سفارش دارای پرداخت تأییدشده است؛ سند خزانه‌داری ثبت‌شده به‌صورت خودکار حذف نمی‌شود و در صورت نیاز باید از بخش خزانه‌داری بررسی گردد.
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
              <ErpButton
                variant="secondary"
                size="sm"
                disabled={deletingOrder}
                onClick={() => setOrderPendingDelete(null)}
              >
                انصراف
              </ErpButton>
              <button
                type="button"
                disabled={deletingOrder}
                onClick={handleConfirmDeleteOrder}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{deletingOrder ? 'در حال حذف...' : 'تأیید و حذف سفارش'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
