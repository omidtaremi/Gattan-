/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Complete Courier Fleet Management & Courier Financial Accounting Panel
 * for Gatan ERP (Online Store module).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RialInput } from './ui/RialInput';
import SearchableSelect from './SearchableSelect';
import {
  AlertTriangle,
  Bike,
  Car,
  CheckCircle2,
  CreditCard,
  Download,
  Edit3,
  ExternalLink,
  Loader2,
  MapPin,
  Phone,
  Plus,
  RefreshCw,
  Trash2,
  Truck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  COURIER_AVAILABILITY_LABELS,
  COURIER_EMPLOYMENT_LABELS,
  COURIER_PAY_MODEL_LABELS,
  COURIER_SETTLEMENT_TYPE_LABELS,
  COURIER_VEHICLE_LABELS,
  ORDER_STATUS_LABELS,
  type CourierAvailability,
  type CourierEmploymentType,
  type CourierFinanceSummary,
  type CourierPayModel,
  type CourierSettlementRecord,
  type CourierSettlementType,
  type CourierVehicleType,
  type OnlineCourierRecord,
} from '../shared/onlineStore';
import {
  formatMoneyFa as formatMoney,
  type CurrencyDisplayMode as CurrencyMode,
} from '../shared/currency';
import {
  createCourierSettlementApi,
  deleteCourierAdminApi,
  deleteOnlineOrderAdminApi,
  fetchCourierFinanceOverviewApi,
  saveCourierAdminApi,
  updateCourierAvailabilityApi,
  updateDeliveryFinancialsApi,
  type CourierDeliveryLedgerRow,
} from '../services/onlineStoreService';

interface CourierManagementPanelProps {
  currencyMode?: CurrencyMode;
  onRefreshParent?: () => void;
}

const EMPTY_COURIER_FORM: Partial<OnlineCourierRecord> = {
  fullName: '',
  mobile: '',
  nationalId: '',
  vehicleType: 'motor',
  vehiclePlate: '',
  employmentType: 'inhouse_commission',
  payModel: 'percent_of_fee',
  fixedTripWageRial: 350_000,
  commissionPercent: 80,
  perKmWageRial: 80_000,
  baseMonthlySalaryRial: 0,
  bankName: '',
  bankCardNo: '',
  bankIban: '',
  availability: 'available',
  isActive: true,
  notes: '',
};

export const CourierManagementPanel: React.FC<CourierManagementPanelProps> = ({
  currencyMode = 'toman' as CurrencyMode,
  onRefreshParent,
}) => {
  const [subTab, setSubTab] = useState<'fleet' | 'deliveries' | 'settlements'>('fleet');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [summary, setSummary] = useState<CourierFinanceSummary | null>(null);
  const [couriers, setCouriers] = useState<OnlineCourierRecord[]>([]);
  const [deliveries, setDeliveries] = useState<CourierDeliveryLedgerRow[]>([]);
  const [settlements, setSettlements] = useState<CourierSettlementRecord[]>([]);

  const [ledgerCourierFilter, setLedgerCourierFilter] = useState<string>('all');
  const [ledgerOnlyUnsettled, setLedgerOnlyUnsettled] = useState(false);

  // Add/Edit Courier Modal
  const [courierModalOpen, setCourierModalOpen] = useState(false);
  const [courierForm, setCourierForm] = useState<Partial<OnlineCourierRecord>>(EMPTY_COURIER_FORM);
  const [savingCourier, setSavingCourier] = useState(false);

  // Settlement Modal
  const [settlementModalOpen, setSettlementModalOpen] = useState(false);
  const [settlementForm, setSettlementForm] = useState<{
    courierId: string;
    type: CourierSettlementType;
    amountRial: number;
    paymentMethod: 'bank_transfer' | 'cash' | 'pos' | 'offset';
    referenceNo: string;
    note: string;
    markAllUnsettledTrips: boolean;
    recordInTreasury: boolean;
  }>({
    courierId: '',
    type: 'wage_payout',
    amountRial: 0,
    paymentMethod: 'bank_transfer',
    referenceNo: '',
    note: '',
    markAllUnsettledTrips: true,
    recordInTreasury: true,
  });
  const [savingSettlement, setSavingSettlement] = useState(false);

  // Delivery Financial Edit Modal
  const [editingDelivery, setEditingDelivery] = useState<CourierDeliveryLedgerRow | null>(null);
  const [deliveryFinForm, setDeliveryFinForm] = useState({
    courierWageRial: 0,
    courierTipRial: 0,
    codCollectedRial: 0,
    codSettled: false,
    wageSettled: false,
    deliveryNote: '',
  });
  const [savingDeliveryFin, setSavingDeliveryFin] = useState(false);

  // Delete Online Order (and its delivery trip) confirmation modal
  const [deliveryPendingDelete, setDeliveryPendingDelete] = useState<CourierDeliveryLedgerRow | null>(null);
  const [deletingDeliveryOrder, setDeletingDeliveryOrder] = useState(false);

  // Delete Courier confirmation modal
  const [courierPendingDelete, setCourierPendingDelete] = useState<OnlineCourierRecord | null>(null);
  const [deletingCourier, setDeletingCourier] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3500);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchCourierFinanceOverviewApi();
      setSummary(data.summary);
      setCouriers(data.couriers);
      setDeliveries(data.deliveries);
      setSettlements(data.settlements);
    } catch (err: any) {
      setError(err?.message || 'خطا در دریافت اطلاعات ناوگان پیک');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredDeliveries = useMemo(() => {
    return deliveries.filter((d) => {
      if (ledgerCourierFilter !== 'all') {
        const matchCourier = couriers.find((c) => c.id === ledgerCourierFilter);
        if (
          d.courierId !== ledgerCourierFilter &&
          (!matchCourier || d.courierPhone !== matchCourier.mobile)
        ) {
          return false;
        }
      }
      if (ledgerOnlyUnsettled) {
        const hasOpenWage = !d.wageSettled && (d.courierWageRial > 0 || d.courierTipRial > 0);
        const hasOpenCod =
          !d.codSettled && (d.codCollectedRial > 0 || (d.codExpectedRial > 0 && d.paymentStatus !== 'paid'));
        return hasOpenWage || hasOpenCod;
      }
      return true;
    });
  }, [deliveries, ledgerCourierFilter, ledgerOnlyUnsettled, couriers]);

  const openAddCourier = () => {
    setCourierForm({ ...EMPTY_COURIER_FORM });
    setCourierModalOpen(true);
  };

  const openEditCourier = (c: OnlineCourierRecord) => {
    setCourierForm({ ...c });
    setCourierModalOpen(true);
  };

  const handleSaveCourier = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingCourier(true);
    setError(null);
    try {
      await saveCourierAdminApi(courierForm);
      setCourierModalOpen(false);
      showToast(courierForm.id ? 'اطلاعات پیک به‌روزرسانی شد.' : 'پیک جدید با موفقیت ثبت شد.');
      await loadData();
      onRefreshParent?.();
    } catch (err: any) {
      setError(err?.message || 'خطا در ذخیره پیک');
    } finally {
      setSavingCourier(false);
    }
  };

  const handleToggleAvailability = async (courier: OnlineCourierRecord, next: CourierAvailability) => {
    try {
      await updateCourierAvailabilityApi(courier.id, next);
      setCouriers((prev) => prev.map((c) => (c.id === courier.id ? { ...c, availability: next } : c)));
      showToast(`وضعیت ${courier.fullName} به «${COURIER_AVAILABILITY_LABELS[next]}» تغییر یافت.`);
    } catch (err: any) {
      setError(err?.message || 'خطا در تغییر وضعیت پیک');
    }
  };

  const handleDeleteCourier = (courier: OnlineCourierRecord) => {
    setCourierPendingDelete(courier);
  };

  const handleConfirmDeleteCourier = async () => {
    if (!courierPendingDelete) return;
    setDeletingCourier(true);
    try {
      await deleteCourierAdminApi(courierPendingDelete.id);
      setCourierPendingDelete(null);
      showToast('پیک حذف شد.');
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'خطا در حذف پیک');
    } finally {
      setDeletingCourier(false);
    }
  };

  const openQuickSettlement = (courier?: OnlineCourierRecord, defaultType: CourierSettlementType = 'wage_payout') => {
    const target = courier || couriers[0];
    const suggestedAmount =
      defaultType === 'cod_handover'
        ? target?.metrics?.unsettledCodRial || 0
        : target?.metrics?.unsettledWageRial || 0;

    setSettlementForm({
      courierId: target?.id || '',
      type: defaultType,
      amountRial: suggestedAmount,
      paymentMethod: defaultType === 'cod_handover' ? 'cash' : 'bank_transfer',
      referenceNo: '',
      note:
        defaultType === 'cod_handover'
          ? `تحویل وجوه دریافتی سفارش‌ها توسط ${target?.fullName || ''}`
          : `تسویه دستمزد سفرهای ${target?.fullName || ''}`,
      markAllUnsettledTrips: true,
      recordInTreasury: defaultType !== 'cod_handover',
    });
    setSettlementModalOpen(true);
  };

  const handleCreateSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settlementForm.courierId) {
      setError('لطفاً پیک مورد نظر را انتخاب کنید.');
      return;
    }
    setSavingSettlement(true);
    setError(null);
    try {
      const res = await createCourierSettlementApi(settlementForm);
      setSettlementModalOpen(false);
      showToast(
        res.settlement.linkedTreasuryId
          ? 'تسویه پیک ثبت شد و سند پرداخت در خزانه‌داری ERP ایجاد گردید.'
          : 'سند تسویه پیک با موفقیت ثبت شد.'
      );
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'خطا در ثبت تسویه حساب پیک');
    } finally {
      setSavingSettlement(false);
    }
  };

  const openEditDeliveryFin = (d: CourierDeliveryLedgerRow) => {
    setEditingDelivery(d);
    setDeliveryFinForm({
      courierWageRial: d.courierWageRial || 0,
      courierTipRial: d.courierTipRial || 0,
      codCollectedRial: d.codCollectedRial || d.codExpectedRial || 0,
      codSettled: Boolean(d.codSettled),
      wageSettled: Boolean(d.wageSettled),
      deliveryNote: d.deliveryNote || '',
    });
  };

  const handleSaveDeliveryFin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDelivery) return;
    setSavingDeliveryFin(true);
    try {
      await updateDeliveryFinancialsApi(editingDelivery.orderId, deliveryFinForm);
      setEditingDelivery(null);
      showToast('اطلاعات مالی سفر به‌روزرسانی شد.');
      await loadData();
    } catch (err: any) {
      setError(err?.message || 'خطا در ذخیره اطلاعات مالی سفر');
    } finally {
      setSavingDeliveryFin(false);
    }
  };

  const handleQuickToggleDeliveryFlag = async (
    d: CourierDeliveryLedgerRow,
    field: 'wageSettled' | 'codSettled'
  ) => {
    try {
      await updateDeliveryFinancialsApi(d.orderId, { [field]: !d[field] });
      await loadData();
      showToast('وضعیت تسویه سفر به‌روزرسانی شد.');
    } catch (err: any) {
      setError(err?.message || 'خطا در تغییر وضعیت');
    }
  };

  const handleConfirmDeleteDeliveryOrder = async () => {
    if (!deliveryPendingDelete) return;
    setDeletingDeliveryOrder(true);
    setError(null);
    try {
      const target = deliveryPendingDelete;
      const res = await deleteOnlineOrderAdminApi(target.orderId);
      setDeliveryPendingDelete(null);
      showToast(
        res.deleted.restoredStock
          ? `سفارش ${res.deleted.publicOrderCode} و سفر پیک مرتبط حذف شد و موجودی بازگشت.`
          : `سفارش ${res.deleted.publicOrderCode} و سفر پیک مرتبط با موفقیت حذف شد.`
      );
      await loadData();
      onRefreshParent?.();
    } catch (err: any) {
      setError(err?.message || 'خطا در حذف سفارش آنلاین');
    } finally {
      setDeletingDeliveryOrder(false);
    }
  };

  const handleExportDeliveriesExcel = async () => {
    const XLSX = await import('xlsx');
    const rows = filteredDeliveries.map((d) => ({
      'کد سفارش': d.publicOrderCode,
      'نام پیک': d.courierName || 'تعیین‌نشده',
      'موبایل پیک': d.courierPhone || '',
      'مشتری': d.customerName,
      'مسافت (کیلومتر)': d.distanceKm ?? '-',
      'کرایه دریافتی از مشتری (ریال)': d.feeRial,
      'دستمزد پیک (ریال)': d.courierWageRial,
      'انعام/پاداش (ریال)': d.courierTipRial,
      'سود/زیان حمل (ریال)': d.feeRial - (d.courierWageRial + d.courierTipRial),
      'COD موردانتظار (ریال)': d.codExpectedRial,
      'COD تحویل‌شده': d.codSettled ? 'بله' : 'خیر',
      'دستمزد تسویه‌شده': d.wageSettled ? 'بله' : 'خیر',
      'وضعیت سفارش': ORDER_STATUS_LABELS[d.orderStatus as keyof typeof ORDER_STATUS_LABELS] || d.orderStatus,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'گزارش سفرهای پیک');
    XLSX.writeFile(wb, `gatan-couriers-deliveries-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleExportSettlementsExcel = async () => {
    const XLSX = await import('xlsx');
    const rows = settlements.map((s) => ({
      'شناسه سند': s.id,
      'نام پیک': s.courierName,
      'نوع تراکنش': COURIER_SETTLEMENT_TYPE_LABELS[s.type],
      'مبلغ (ریال)': s.amountRial,
      'روش پرداخت': s.paymentMethod,
      'شماره پیگیری': s.referenceNo || '-',
      'سند خزانه‌داری': s.linkedTreasuryId || '-',
      'تعداد سفر تسویه‌شده': s.linkedOrderIds.length,
      'ثبت‌کننده': s.createdBy,
      'تاریخ': new Date(s.createdAt).toLocaleString('fa-IR'),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'تسویه‌حساب پیک‌ها');
    XLSX.writeFile(wb, `gatan-couriers-settlements-${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const renderVehicleIcon = (type: CourierVehicleType) => {
    if (type === 'car') return <Car className="w-4 h-4" />;
    if (type === 'agency') return <Truck className="w-4 h-4" />;
    return <Bike className="w-4 h-4" />;
  };

  return (
    <div className="space-y-5" dir="rtl">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-black text-slate-100 flex items-center gap-2">
            <Bike className="w-5 h-5 text-emerald-400" />
            مدیریت ناوگان پیک و حسابداری حمل‌ونقل
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            تعریف پیک‌ها، مدل دستمزد (درصدی/ثابت/کیلومتری)، کنترل وجه نقد و کارت‌خوان نزد پیک (COD) و تسویه متصل به خزانه‌داری
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            بروزرسانی
          </button>
          <button
            type="button"
            onClick={() => openQuickSettlement(couriers[0], 'wage_payout')}
            disabled={couriers.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
          >
            <Wallet className="w-3.5 h-3.5" />
            ثبت تسویه / پرداخت پیک
          </button>
          <button
            type="button"
            onClick={openAddCourier}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2 text-xs font-bold text-white cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            افزودن پیک جدید
          </button>
        </div>
      </div>

      {toast && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-4 py-2.5 text-xs font-bold text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{toast}</span>
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/15 px-4 py-2.5 text-xs font-bold text-rose-300 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Summary Cards */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-3.5">
            <div className="text-[11px] text-slate-400 flex items-center justify-between">
              <span>ناوگان فعال / آماده اعزام</span>
              <Users className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="mt-1.5 text-lg font-black text-slate-100">
              {summary.availableCouriers.toLocaleString('fa-IR')}{' '}
              <span className="text-xs font-normal text-slate-400">
                از {summary.activeCouriers.toLocaleString('fa-IR')} فعال
              </span>
            </div>
            <div className="text-[10px] text-slate-500 mt-1">
              کل پیک‌های ثبت‌شده: {summary.totalCouriers.toLocaleString('fa-IR')} نفر
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-3.5">
            <div className="text-[11px] text-slate-400 flex items-center justify-between">
              <span>سفرهای ارسال و مسافت</span>
              <MapPin className="w-4 h-4 text-sky-400" />
            </div>
            <div className="mt-1.5 text-lg font-black text-slate-100">
              {summary.deliveredTrips.toLocaleString('fa-IR')}{' '}
              <span className="text-xs font-normal text-slate-400">
                / {summary.totalTrips.toLocaleString('fa-IR')} سفر
              </span>
            </div>
            <div className="text-[10px] text-slate-400 mt-1">
              مسافت کل: {summary.totalDistanceKm.toLocaleString('fa-IR')} کیلومتر (میانگین {summary.avgDistanceKm})
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-3.5">
            <div className="text-[11px] text-slate-400 flex items-center justify-between">
              <span>تراز درآمد و هزینه پیک</span>
              <Truck className="w-4 h-4 text-indigo-400" />
            </div>
            <div
              className={`mt-1.5 text-lg font-black ${
                summary.deliveryProfitLossRial >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {summary.deliveryProfitLossRial >= 0 ? '+' : ''}
              {formatMoney(summary.deliveryProfitLossRial, currencyMode)}
            </div>
            <div className="text-[10px] text-slate-400 mt-1">
              کرایه: {formatMoney(summary.totalCustomerDeliveryFeesRial, currencyMode)} | دستمزد:{' '}
              {formatMoney(summary.totalCourierWagesRial + summary.totalCourierTipsRial, currencyMode)}
            </div>
          </div>

          <div className="rounded-2xl border border-amber-500/25 bg-amber-950/20 p-3.5">
            <div className="text-[11px] text-amber-300 flex items-center justify-between">
              <span>دستمزد تسویه‌نشده پیک‌ها</span>
              <Wallet className="w-4 h-4 text-amber-400" />
            </div>
            <div className="mt-1.5 text-lg font-black text-amber-300">
              {formatMoney(summary.totalUnsettledWagesRial, currencyMode)}
            </div>
            <div className="text-[10px] text-slate-400 mt-1">
              کل پرداختی ثبت‌شده: {formatMoney(summary.totalSettledPayoutsRial, currencyMode)}
            </div>
          </div>

          <div className="rounded-2xl border border-rose-500/25 bg-rose-950/20 p-3.5">
            <div className="text-[11px] text-rose-300 flex items-center justify-between">
              <span>مانده وجه نزد پیک‌ها (COD)</span>
              <CreditCard className="w-4 h-4 text-rose-400" />
            </div>
            <div className="mt-1.5 text-lg font-black text-rose-300">
              {formatMoney(summary.totalUnsettledCodRial, currencyMode)}
            </div>
            <div className="text-[10px] text-slate-400 mt-1">
              نیاز به تحویل به صندوق شعبه
            </div>
          </div>
        </div>
      )}

      {/* Inner Sub-Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 pb-3">
        {[
          { id: 'fleet', label: `ناوگان پیک‌ها (${couriers.length})` },
          { id: 'deliveries', label: `دفتر سفرها و COD (${deliveries.length})` },
          { id: 'settlements', label: `تسویه‌حساب‌ها و اسناد مالی (${settlements.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id as any)}
            className={`rounded-xl px-4 py-2 text-xs font-bold transition-all cursor-pointer ${
              subTab === t.id
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-900 border border-slate-800 text-slate-300 hover:bg-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="py-12 flex items-center justify-center gap-2 text-sm text-slate-400">
          <Loader2 className="w-5 h-5 animate-spin text-emerald-500" />
          <span>در حال بارگذاری اطلاعات پیک‌ها...</span>
        </div>
      ) : null}

      {/* SUB-TAB 1: COURIER FLEET */}
      {!loading && subTab === 'fleet' && (
        <div className="space-y-4">
          {couriers.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-10 text-center space-y-3">
              <Bike className="w-10 h-10 mx-auto text-slate-500" />
              <p className="text-sm font-bold text-slate-200">هنوز پیکی در این شعبه ثبت نشده است</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                پیک‌های اختصاصی یا پورسانتی مجموعه را اینجا تعریف کنید تا هنگام اعزام سفارش، دستمزد سفر، مانده COD و تسویه‌حساب آن‌ها به‌صورت خودکار محاسبه شود.
              </p>
              <button
                type="button"
                onClick={openAddCourier}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2 text-xs font-bold text-white cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                ثبت اولین پیک
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {couriers.map((c) => {
                const m = c.metrics;
                return (
                  <div
                    key={c.id}
                    className={`rounded-2xl border p-4 space-y-3.5 transition-all ${
                      c.isActive
                        ? 'border-slate-800 bg-slate-900/80'
                        : 'border-slate-800/60 bg-slate-950/60 opacity-65'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center shrink-0">
                          {renderVehicleIcon(c.vehicleType)}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="text-sm font-black text-slate-100">{c.fullName}</h4>
                            {!c.isActive && (
                              <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                غیرفعال
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5">
                            <span className="font-mono" dir="ltr">
                              {c.mobile}
                            </span>
                            <span>•</span>
                            <span>{COURIER_VEHICLE_LABELS[c.vehicleType]}</span>
                            {c.vehiclePlate && <span>({c.vehiclePlate})</span>}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditCourier(c)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                          title="ویرایش"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCourier(c)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                          title="حذف"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Availability Selector */}
                    <div className="grid grid-cols-3 gap-1.5 bg-slate-950/70 p-1 rounded-xl border border-slate-800/80">
                      {(['available', 'busy', 'off_duty'] as CourierAvailability[]).map((av) => {
                        const active = c.availability === av;
                        return (
                          <button
                            key={av}
                            type="button"
                            onClick={() => void handleToggleAvailability(c, av)}
                            className={`py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                              active
                                ? av === 'available'
                                  ? 'bg-emerald-600 text-white'
                                  : av === 'busy'
                                  ? 'bg-amber-600 text-white'
                                  : 'bg-slate-700 text-white'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {COURIER_AVAILABILITY_LABELS[av]}
                          </button>
                        );
                      })}
                    </div>

                    {/* Pay Model Info */}
                    <div className="rounded-xl bg-slate-950/60 border border-slate-800/70 px-3 py-2 text-[11px] text-slate-300 space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-400">همکاری:</span>
                        <span className="font-bold">{COURIER_EMPLOYMENT_LABELS[c.employmentType]}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">مدل دستمزد:</span>
                        <span className="font-bold text-emerald-400">
                          {COURIER_PAY_MODEL_LABELS[c.payModel]}
                          {c.payModel === 'percent_of_fee' && ` (${c.commissionPercent}٪)`}
                          {c.payModel === 'fixed_per_trip' &&
                            ` (${formatMoney(c.fixedTripWageRial, currencyMode)})`}
                          {c.payModel === 'per_km' &&
                            ` (${formatMoney(c.perKmWageRial, currencyMode)}/کیلومتر)`}
                        </span>
                      </div>
                      {c.bankCardNo && (
                        <div className="flex justify-between">
                          <span className="text-slate-400">شماره کارت:</span>
                          <span className="font-mono text-[10px]" dir="ltr">
                            {c.bankCardNo}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Financial Metrics */}
                    {m && (
                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div className="rounded-xl bg-slate-950/70 p-2.5 border border-slate-800/70">
                          <div className="text-[10px] text-slate-400">سفرها / مسافت</div>
                          <div className="font-black text-slate-100 mt-0.5">
                            {m.deliveredTrips} سفر{' '}
                            <span className="text-[10px] font-normal text-slate-400">
                              ({m.totalDistanceKm} km)
                            </span>
                          </div>
                        </div>
                        <div className="rounded-xl bg-amber-950/25 p-2.5 border border-amber-500/20">
                          <div className="text-[10px] text-amber-300">دستمزد تسویه‌نشده</div>
                          <div className="font-black text-amber-300 mt-0.5">
                            {formatMoney(m.unsettledWageRial, currencyMode)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-rose-950/25 p-2.5 border border-rose-500/20">
                          <div className="text-[10px] text-rose-300">وجه نزد پیک (COD)</div>
                          <div className="font-black text-rose-300 mt-0.5">
                            {formatMoney(m.unsettledCodRial, currencyMode)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-emerald-950/25 p-2.5 border border-emerald-500/20">
                          <div className="text-[10px] text-emerald-300">خالص قابل پرداخت</div>
                          <div className="font-black text-emerald-300 mt-0.5">
                            {formatMoney(m.netPayableRial, currencyMode)}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Action Buttons */}
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => openQuickSettlement(c, 'wage_payout')}
                        className="flex-1 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 py-2 text-[11px] font-bold text-emerald-300 cursor-pointer"
                      >
                        تسویه دستمزد
                      </button>
                      <button
                        type="button"
                        onClick={() => openQuickSettlement(c, 'cod_handover')}
                        className="flex-1 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/30 py-2 text-[11px] font-bold text-amber-300 cursor-pointer"
                      >
                        تحویل وجه COD
                      </button>
                      <a
                        href={`tel:${c.mobile}`}
                        className="p-2 rounded-xl border border-slate-700 bg-slate-800/70 text-slate-300 hover:text-white"
                        title="تماس با پیک"
                      >
                        <Phone className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: DELIVERIES & COD LEDGER */}
      {!loading && subTab === 'deliveries' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <SearchableSelect
                variant="dark"
                value={ledgerCourierFilter}
                onChange={(val) => setLedgerCourierFilter(val || 'all')}
                placeholder="همه پیک‌ها"
                searchPlaceholder="جستجوی نام یا موبایل پیک..."
                className="min-w-[200px]"
                options={[
                  { value: 'all', label: 'همه پیک‌ها' },
                  ...couriers.map((c) => ({
                    value: c.id,
                    label: `${c.fullName} (${c.mobile})`,
                    searchText: `${c.fullName} ${c.mobile}`,
                  })),
                ]}
              />
              <label className="inline-flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={ledgerOnlyUnsettled}
                  onChange={(e) => setLedgerOnlyUnsettled(e.target.checked)}
                />
                فقط سفرهای تسویه‌نشده
              </label>
            </div>

            <button
              type="button"
              onClick={handleExportDeliveriesExcel}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              خروجی اکسل سفرها
            </button>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="p-3">سفارش / مشتری</th>
                  <th className="p-3">پیک</th>
                  <th className="p-3">مسافت / مسیر</th>
                  <th className="p-3">کرایه مشتری</th>
                  <th className="p-3">دستمزد + انعام</th>
                  <th className="p-3">وجه COD</th>
                  <th className="p-3">وضعیت تسویه</th>
                  <th className="p-3">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredDeliveries.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-slate-500">
                      سفری برای نمایش وجود ندارد.
                    </td>
                  </tr>
                ) : (
                  filteredDeliveries.map((d) => (
                    <tr key={d.orderId} className="hover:bg-slate-800/30">
                      <td className="p-3">
                        <div className="font-mono font-bold text-slate-100">{d.publicOrderCode}</div>
                        <div className="text-[11px] text-slate-400">{d.customerName}</div>
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-slate-200">{d.courierName || 'تخصیص‌نیافته'}</div>
                        {d.courierPhone && (
                          <div className="text-[10px] font-mono text-slate-400" dir="ltr">
                            {d.courierPhone}
                          </div>
                        )}
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-slate-200">
                          {d.distanceKm !== null && d.distanceKm !== undefined ? `${d.distanceKm} km` : '—'}
                        </div>
                        {d.customerLat && d.customerLng && (
                          <div className="flex items-center gap-1.5 mt-1">
                            <a
                              href={`https://nshn.ir/?lat=${d.customerLat}&lng=${d.customerLng}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[10px] text-sky-400 hover:underline inline-flex items-center gap-0.5"
                            >
                              نشان
                              <ExternalLink className="w-2.5 h-2.5" />
                            </a>
                            <a
                              href={`https://www.google.com/maps/dir/?api=1&destination=${d.customerLat},${d.customerLng}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[10px] text-emerald-400 hover:underline inline-flex items-center gap-0.5"
                            >
                              گوگل‌مپ
                              <ExternalLink className="w-2.5 h-2.5" />
                            </a>
                          </div>
                        )}
                      </td>
                      <td className="p-3 font-bold text-slate-200">
                        {formatMoney(d.feeRial, currencyMode)}
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-amber-300">
                          {formatMoney(d.courierWageRial, currencyMode)}
                        </div>
                        {d.courierTipRial > 0 && (
                          <div className="text-[10px] text-emerald-400">
                            +{formatMoney(d.courierTipRial, currencyMode)} انعام
                          </div>
                        )}
                      </td>
                      <td className="p-3">
                        {d.codExpectedRial > 0 || d.codCollectedRial > 0 ? (
                          <div>
                            <div className="font-bold text-rose-300">
                              {formatMoney(d.codCollectedRial || d.codExpectedRial, currencyMode)}
                            </div>
                            <span
                              className={`text-[10px] ${
                                d.codSettled ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {d.codSettled ? 'تحویل صندوق شد' : 'نزد پیک'}
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-500">پرداخت آنلاین</span>
                        )}
                      </td>
                      <td className="p-3">
                        <div className="flex flex-col gap-1">
                          <button
                            type="button"
                            onClick={() => void handleQuickToggleDeliveryFlag(d, 'wageSettled')}
                            className={`rounded-lg px-2 py-1 text-[10px] font-bold cursor-pointer ${
                              d.wageSettled
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                            }`}
                          >
                            {d.wageSettled ? 'دستمزد تسویه‌شد' : 'دستمزد باز'}
                          </button>
                          {(d.codExpectedRial > 0 || d.codCollectedRial > 0) && (
                            <button
                              type="button"
                              onClick={() => void handleQuickToggleDeliveryFlag(d, 'codSettled')}
                              className={`rounded-lg px-2 py-1 text-[10px] font-bold cursor-pointer ${
                                d.codSettled
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                  : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                              }`}
                            >
                              {d.codSettled ? 'COD تحویل‌شد' : 'COD باز'}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="p-3">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditDeliveryFin(d)}
                            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-bold text-slate-200 hover:bg-slate-700 cursor-pointer"
                          >
                            ویرایش مالی
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeliveryPendingDelete(d)}
                            title="حذف سفارش آنلاین و سفر پیک"
                            className="p-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 hover:text-rose-300 cursor-pointer"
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
      )}

      {/* SUB-TAB 3: SETTLEMENTS */}
      {!loading && subTab === 'settlements' && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleExportSettlementsExcel}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              خروجی اکسل تسویه‌ها
            </button>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="p-3">پیک</th>
                  <th className="p-3">نوع سند</th>
                  <th className="p-3">مبلغ</th>
                  <th className="p-3">روش / پیگیری</th>
                  <th className="p-3">تعداد سفر بسته‌شده</th>
                  <th className="p-3">اتصال خزانه‌داری</th>
                  <th className="p-3">توضیحات / تاریخ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {settlements.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-500">
                      هنوز سند تسویه‌ای برای پیک‌ها ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  settlements.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-800/30">
                      <td className="p-3 font-bold text-slate-100">{s.courierName}</td>
                      <td className="p-3">
                        <span
                          className={`rounded-lg px-2 py-1 text-[11px] font-bold ${
                            s.type === 'wage_payout'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : s.type === 'cod_handover'
                              ? 'bg-sky-500/20 text-sky-300'
                              : s.type === 'deduction'
                              ? 'bg-rose-500/20 text-rose-300'
                              : 'bg-amber-500/20 text-amber-300'
                          }`}
                        >
                          {COURIER_SETTLEMENT_TYPE_LABELS[s.type]}
                        </span>
                      </td>
                      <td className="p-3 font-black text-slate-100">
                        {formatMoney(s.amountRial, currencyMode)}
                      </td>
                      <td className="p-3 text-slate-300">
                        <div>
                          {s.paymentMethod === 'bank_transfer'
                            ? 'کارت‌به‌کارت / شبا'
                            : s.paymentMethod === 'cash'
                            ? 'نقدی صندوق'
                            : s.paymentMethod === 'pos'
                            ? 'کارت‌خوان'
                            : 'تهاتر با COD'}
                        </div>
                        {s.referenceNo && (
                          <div className="text-[10px] font-mono text-slate-400">کد: {s.referenceNo}</div>
                        )}
                      </td>
                      <td className="p-3 font-bold text-slate-200">
                        {s.linkedOrderIds.length > 0 ? `${s.linkedOrderIds.length} سفر` : '—'}
                      </td>
                      <td className="p-3">
                        {s.linkedTreasuryId ? (
                          <span className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-mono text-emerald-300">
                            {s.linkedTreasuryId}
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="p-3">
                        <div className="text-slate-300">{s.note || '—'}</div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          {s.createdBy} • {new Date(s.createdAt).toLocaleString('fa-IR')}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL 1: ADD / EDIT COURIER */}
      {courierModalOpen && (
        <div className="fixed inset-0 overflow-y-auto z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4">
          <form
            onSubmit={handleSaveCourier}
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="text-sm font-black text-white">
                {courierForm.id ? 'ویرایش مشخصات پیک' : 'افزودن پیک جدید به ناوگان'}
              </h4>
              <button
                type="button"
                onClick={() => setCourierModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">نام و نام خانوادگی *</label>
                <input
                  type="text"
                  required
                  value={courierForm.fullName || ''}
                  onChange={(e) => setCourierForm((p) => ({ ...p, fullName: e.target.value }))}
                  className="w-full"
                  placeholder="مثلاً: رضا کریمی"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">شماره موبایل *</label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  value={courierForm.mobile || ''}
                  onChange={(e) => setCourierForm((p) => ({ ...p, mobile: e.target.value }))}
                  className="w-full text-left"
                  placeholder="09123456789"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">نوع وسیله نقلیه</label>
                <select
                  value={courierForm.vehicleType || 'motor'}
                  onChange={(e) =>
                    setCourierForm((p) => ({ ...p, vehicleType: e.target.value as CourierVehicleType }))
                  }
                  className="w-full"
                >
                  {Object.entries(COURIER_VEHICLE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">شماره پلاک / شناسه وسیله</label>
                <input
                  type="text"
                  value={courierForm.vehiclePlate || ''}
                  onChange={(e) => setCourierForm((p) => ({ ...p, vehiclePlate: e.target.value }))}
                  className="w-full"
                  placeholder="مثلاً: ایران ۱۱ - ۴۵۶۷۸"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">نوع همکاری</label>
                <select
                  value={courierForm.employmentType || 'inhouse_commission'}
                  onChange={(e) =>
                    setCourierForm((p) => ({
                      ...p,
                      employmentType: e.target.value as CourierEmploymentType,
                    }))
                  }
                  className="w-full"
                >
                  {Object.entries(COURIER_EMPLOYMENT_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">مدل محاسبه دستمزد هر سفر</label>
                <select
                  value={courierForm.payModel || 'percent_of_fee'}
                  onChange={(e) =>
                    setCourierForm((p) => ({ ...p, payModel: e.target.value as CourierPayModel }))
                  }
                  className="w-full"
                >
                  {Object.entries(COURIER_PAY_MODEL_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>

              {courierForm.payModel === 'percent_of_fee' && (
                <div>
                  <label className="block text-slate-400 mb-1">درصد سهم پیک از کرایه ارسال (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={courierForm.commissionPercent ?? 80}
                    onChange={(e) =>
                      setCourierForm((p) => ({ ...p, commissionPercent: Number(e.target.value) }))
                    }
                    className="w-full"
                  />
                </div>
              )}

              {(courierForm.payModel === 'fixed_per_trip' ||
                courierForm.payModel === 'base_plus_trip') && (
                <div>
                  <label className="block text-slate-400 mb-1">دستمزد ثابت هر سفر (ریال)</label>
                  <RialInput
                    value={courierForm.fixedTripWageRial ?? 350000}
                    onValueChange={(num) =>
                      setCourierForm((p) => ({ ...p, fixedTripWageRial: num }))
                    }
                    className="w-full font-mono"
                  />
                </div>
              )}

              {courierForm.payModel === 'per_km' && (
                <div>
                  <label className="block text-slate-400 mb-1">نرخ دستمزد هر کیلومتر (ریال)</label>
                  <RialInput
                    value={courierForm.perKmWageRial ?? 80000}
                    onValueChange={(num) =>
                      setCourierForm((p) => ({ ...p, perKmWageRial: num }))
                    }
                    className="w-full font-mono"
                  />
                </div>
              )}

              <div>
                <label className="block text-slate-400 mb-1">حقوق ثابت ماهانه (ریال - اختیاری)</label>
                <RialInput
                  value={courierForm.baseMonthlySalaryRial ?? 0}
                  onValueChange={(num) =>
                    setCourierForm((p) => ({ ...p, baseMonthlySalaryRial: num }))
                  }
                  className="w-full font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">شماره کارت بانکی</label>
                <input
                  type="text"
                  dir="ltr"
                  value={courierForm.bankCardNo || ''}
                  onChange={(e) => setCourierForm((p) => ({ ...p, bankCardNo: e.target.value }))}
                  className="w-full text-left"
                  placeholder="6037-9975-...."
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">شماره شبا (IBAN)</label>
                <input
                  type="text"
                  dir="ltr"
                  value={courierForm.bankIban || ''}
                  onChange={(e) => setCourierForm((p) => ({ ...p, bankIban: e.target.value }))}
                  className="w-full text-left"
                  placeholder="IR..."
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">کد ملی</label>
                <input
                  type="text"
                  dir="ltr"
                  value={courierForm.nationalId || ''}
                  onChange={(e) => setCourierForm((p) => ({ ...p, nationalId: e.target.value }))}
                  className="w-full text-left"
                />
              </div>
              <div className="flex items-center gap-2 pt-5">
                <input
                  id="courier-active-chk"
                  type="checkbox"
                  checked={courierForm.isActive !== false}
                  onChange={(e) => setCourierForm((p) => ({ ...p, isActive: e.target.checked }))}
                />
                <label htmlFor="courier-active-chk" className="text-slate-200 cursor-pointer">
                  پیک فعال و قابل انتخاب در اعزام سفارش‌ها باشد
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setCourierModalOpen(false)}
                className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-bold text-slate-300 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={savingCourier}
                className="rounded-xl bg-emerald-600 hover:bg-emerald-500 px-5 py-2 text-xs font-bold text-white flex items-center gap-2 cursor-pointer"
              >
                {savingCourier && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                ذخیره اطلاعات پیک
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 2: COURIER SETTLEMENT */}
      {settlementModalOpen && (
        <div className="fixed inset-0 overflow-y-auto z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4">
          <form
            onSubmit={handleCreateSettlement}
            className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl text-xs max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="text-sm font-black text-white">ثبت تسویه حساب / تراکنش مالی پیک</h4>
              <button
                type="button"
                onClick={() => setSettlementModalOpen(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-slate-400 mb-1">انتخاب پیک *</label>
                <SearchableSelect
                  variant="dark"
                  value={settlementForm.courierId}
                  onChange={(val) => {
                    const c = couriers.find((x) => x.id === val);
                    const amt =
                      settlementForm.type === 'cod_handover'
                        ? c?.metrics?.unsettledCodRial || 0
                        : c?.metrics?.unsettledWageRial || 0;
                    setSettlementForm((p) => ({
                      ...p,
                      courierId: val,
                      amountRial: amt || p.amountRial,
                    }));
                  }}
                  placeholder="انتخاب کنید..."
                  searchPlaceholder="جستجوی نام یا موبایل پیک..."
                  options={couriers.map((c) => ({
                    value: c.id,
                    label: `${c.fullName} (دستمزد باز: ${formatMoney(c.metrics?.unsettledWageRial || 0, currencyMode)} | COD: ${formatMoney(c.metrics?.unsettledCodRial || 0, currencyMode)})`,
                    searchText: `${c.fullName} ${c.mobile || ''}`,
                  }))}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">نوع تراکنش</label>
                  <select
                    value={settlementForm.type}
                    onChange={(e) => {
                      const nextType = e.target.value as CourierSettlementType;
                      const c = couriers.find((x) => x.id === settlementForm.courierId);
                      setSettlementForm((p) => ({
                        ...p,
                        type: nextType,
                        amountRial:
                          nextType === 'cod_handover'
                            ? c?.metrics?.unsettledCodRial || p.amountRial
                            : nextType === 'wage_payout'
                            ? c?.metrics?.unsettledWageRial || p.amountRial
                            : p.amountRial,
                        recordInTreasury:
                          nextType === 'wage_payout' || nextType === 'advance' || nextType === 'bonus',
                      }));
                    }}
                    className="w-full"
                  >
                    {Object.entries(COURIER_SETTLEMENT_TYPE_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-400 mb-1">مبلغ (ریال) *</label>
                  <RialInput
                    required
                    value={settlementForm.amountRial}
                    onValueChange={(num) =>
                      setSettlementForm((p) => ({ ...p, amountRial: num }))
                    }
                    className="w-full font-mono"
                  />
                  <div className="text-[10px] text-emerald-400 mt-0.5">
                    معادل {formatMoney(settlementForm.amountRial, currencyMode)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">روش پرداخت</label>
                  <select
                    value={settlementForm.paymentMethod}
                    onChange={(e) =>
                      setSettlementForm((p) => ({ ...p, paymentMethod: e.target.value as any }))
                    }
                    className="w-full"
                  >
                    <option value="bank_transfer">کارت‌به‌کارت / شبا</option>
                    <option value="cash">نقدی صندوق</option>
                    <option value="pos">کارت‌خوان</option>
                    <option value="offset">تهاتر با COD نزد پیک</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">شماره پیگیری / ارجاع</label>
                  <input
                    type="text"
                    value={settlementForm.referenceNo}
                    onChange={(e) => setSettlementForm((p) => ({ ...p, referenceNo: e.target.value }))}
                    className="w-full"
                    placeholder="اختیاری"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-400 mb-1">شرح سند</label>
                <input
                  type="text"
                  value={settlementForm.note}
                  onChange={(e) => setSettlementForm((p) => ({ ...p, note: e.target.value }))}
                  className="w-full"
                />
              </div>

              {(settlementForm.type === 'wage_payout' || settlementForm.type === 'cod_handover') && (
                <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settlementForm.markAllUnsettledTrips}
                    onChange={(e) =>
                      setSettlementForm((p) => ({ ...p, markAllUnsettledTrips: e.target.checked }))
                    }
                  />
                  <span>
                    {settlementForm.type === 'wage_payout'
                      ? 'بستن و تسویه‌زدن خودکار تمام سفرهای باز این پیک'
                      : 'تسویه‌زدن تمام وجوه COD باز نزد این پیک'}
                  </span>
                </label>
              )}

              {(settlementForm.type === 'wage_payout' ||
                settlementForm.type === 'advance' ||
                settlementForm.type === 'bonus') && (
                <label className="flex items-center gap-2 text-emerald-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settlementForm.recordInTreasury}
                    onChange={(e) =>
                      setSettlementForm((p) => ({ ...p, recordInTreasury: e.target.checked }))
                    }
                  />
                  <span>ثبت خودکار سند پرداخت هزینه حمل در خزانه‌داری ERP</span>
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setSettlementModalOpen(false)}
                className="rounded-xl border border-slate-700 px-4 py-2 font-bold text-slate-300 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={savingSettlement}
                className="rounded-xl bg-emerald-600 hover:bg-emerald-500 px-5 py-2 font-bold text-white flex items-center gap-2 cursor-pointer"
              >
                {savingSettlement && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                ثبت سند تسویه
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 3: EDIT DELIVERY FINANCIALS */}
      {editingDelivery && (
        <div className="fixed inset-0 overflow-y-auto z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4">
          <form
            onSubmit={handleSaveDeliveryFin}
            className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl text-xs max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h4 className="text-sm font-black text-white">
                ویرایش مالی سفر {editingDelivery.publicOrderCode}
              </h4>
              <button
                type="button"
                onClick={() => setEditingDelivery(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-slate-400 mb-1">دستمزد پیک (ریال)</label>
                <RialInput
                  value={deliveryFinForm.courierWageRial}
                  onValueChange={(num) =>
                    setDeliveryFinForm((p) => ({ ...p, courierWageRial: num }))
                  }
                  className="w-full font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">انعام / پاداش سفر (ریال)</label>
                <RialInput
                  value={deliveryFinForm.courierTipRial}
                  onValueChange={(num) =>
                    setDeliveryFinForm((p) => ({ ...p, courierTipRial: num }))
                  }
                  className="w-full font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">وجه COD دریافتی توسط پیک (ریال)</label>
                <RialInput
                  value={deliveryFinForm.codCollectedRial}
                  onValueChange={(num) =>
                    setDeliveryFinForm((p) => ({ ...p, codCollectedRial: num }))
                  }
                  className="w-full font-mono"
                />
              </div>
              <div className="flex flex-wrap gap-4 pt-1">
                <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deliveryFinForm.wageSettled}
                    onChange={(e) =>
                      setDeliveryFinForm((p) => ({ ...p, wageSettled: e.target.checked }))
                    }
                  />
                  دستمزد تسویه‌شده
                </label>
                <label className="inline-flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deliveryFinForm.codSettled}
                    onChange={(e) =>
                      setDeliveryFinForm((p) => ({ ...p, codSettled: e.target.checked }))
                    }
                  />
                  COD تحویل صندوق شد
                </label>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">یادداشت ارسال</label>
                <input
                  type="text"
                  value={deliveryFinForm.deliveryNote}
                  onChange={(e) =>
                    setDeliveryFinForm((p) => ({ ...p, deliveryNote: e.target.value }))
                  }
                  className="w-full"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setEditingDelivery(null)}
                className="rounded-xl border border-slate-700 px-4 py-2 font-bold text-slate-300 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={savingDeliveryFin}
                className="rounded-xl bg-emerald-600 hover:bg-emerald-500 px-5 py-2 font-bold text-white flex items-center gap-2 cursor-pointer"
              >
                {savingDeliveryFin && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                ذخیره تغییرات
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DELETE ONLINE ORDER / TRIP CONFIRMATION MODAL */}
      {deliveryPendingDelete && (
        <div
          className="fixed inset-0 overflow-y-auto z-[70] bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => {
            if (!deletingDeliveryOrder) setDeliveryPendingDelete(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-5 space-y-4 shadow-2xl text-xs max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-black text-slate-100">
                  حذف سفارش آنلاین{' '}
                  <span className="font-mono" dir="ltr">
                    {deliveryPendingDelete.publicOrderCode}
                  </span>
                </h4>
                <p className="text-slate-300 leading-relaxed">
                  آیا از حذف کامل سفارش مشتری «{deliveryPendingDelete.customerName}» و سفر پیک مرتبط با آن اطمینان دارید؟
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-[11px] text-slate-300 space-y-1">
              <div>• این عملیات غیرقابل بازگشت است و سفارش از بخش «سفارش‌های آنلاین» و «دفتر سفرهای پیک» حذف می‌شود.</div>
              {(deliveryPendingDelete.wageSettled || deliveryPendingDelete.codSettled || deliveryPendingDelete.paymentStatus === 'paid') && (
                <div className="text-rose-400 font-semibold">
                  • توجه: این سفارش دارای پرداخت یا تسویه مالی ثبت‌شده است؛ اسناد خزانه‌داری و تسویه قبلی به‌صورت خودکار حذف نمی‌شوند.
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                type="button"
                disabled={deletingDeliveryOrder}
                onClick={() => setDeliveryPendingDelete(null)}
                className="rounded-xl border border-slate-700 px-4 py-2 font-bold text-slate-300 hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={deletingDeliveryOrder}
                onClick={() => void handleConfirmDeleteDeliveryOrder()}
                className="rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2 font-bold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deletingDeliveryOrder ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>{deletingDeliveryOrder ? 'در حال حذف...' : 'تأیید و حذف سفارش'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {courierPendingDelete && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4"
          onClick={() => !deletingCourier && setCourierPendingDelete(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-4 text-xs"
            onClick={(e) => e.stopPropagation()}
            dir="rtl"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-500 dark:text-rose-400 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  حذف پیک از ناوگان
                </h4>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  آیا از حذف پیک «{courierPendingDelete.fullName}» اطمینان دارید؟
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                disabled={deletingCourier}
                onClick={() => setCourierPendingDelete(null)}
                className="rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={deletingCourier}
                onClick={() => void handleConfirmDeleteCourier()}
                className="rounded-xl bg-rose-600 hover:bg-rose-500 px-4 py-2 font-bold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deletingCourier ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>{deletingCourier ? 'در حال حذف...' : 'تأیید و حذف پیک'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
