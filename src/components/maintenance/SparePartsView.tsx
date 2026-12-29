/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  Boxes,
  CheckCircle2,
  Plus,
  Receipt,
  Send,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import type {
  AppDatabase,
  MaintenancePartMovement,
  MaintenancePurchaseRequest,
  MaintenancePurchaseRequestStatus,
  MaintenancePurchaseSource,
  MaintenanceSparePart,
  MaintenanceUrgency,
} from '../../types';
import {
  DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL,
  PART_MOVEMENT_LABELS,
  PURCHASE_SOURCE_LABELS,
  PURCHASE_STATUS_LABELS,
  applyPartMovementToDatabase,
  approveMaintenancePurchaseByManager,
  getLowStockSpareParts,
  getPeriodMaintenanceSlice,
  recordDirectMaintenancePurchase,
  submitMaintenancePurchaseForAccounting,
} from '../../utils/maintenanceEngine';
import { createSimpleIdGenerator } from '../../utils/simpleId';
import { formatWithCommas, getTodayJalali, matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import {
  EmptyPeriodState,
  ErpButton,
  ModuleSubTabs,
  RowActions,
  StatusText,
  UnifiedModal,
  UnifiedToolbar,
  type StatusTone,
} from '../ui/UnifiedErpUi';
import { SearchableSelect } from '../SearchableSelect';
import { RialInput } from '../ui/RialInput';
import { useErpFeedback } from '../ui/ToastContext';
import type { MaintenancePrintJob } from './MaintenancePrintViews';

interface SparePartsViewProps {
  db: AppDatabase;
  periodId: string;
  currentUser: any;
  isPeriodLocked: boolean;
  canApproveManager?: boolean;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onPrint: (job: MaintenancePrintJob) => void;
  onOpenWorkOrder?: (workOrderId: string) => void;
}

const PR_STATUS_TONE: Record<MaintenancePurchaseRequestStatus, StatusTone> = {
  requested: 'neutral',
  pending_manager_approval: 'warning',
  purchased: 'info',
  pending_accounting: 'warning',
  accounting_approved: 'info',
  rejected: 'danger',
  settled: 'success',
  approved: 'info',
  ordered: 'info',
  received: 'success',
  cancelled: 'neutral',
};

export const SparePartsView: React.FC<SparePartsViewProps> = ({
  db,
  periodId,
  currentUser,
  isPeriodLocked,
  canApproveManager = false,
  onUpdateDatabase,
  onPrint,
  onOpenWorkOrder,
}) => {
  const toast = useErpFeedback();
  const slice = useMemo(() => getPeriodMaintenanceSlice(db, periodId), [db, periodId]);
  const lowStockParts = useMemo(() => getLowStockSpareParts(slice.spareParts), [slice.spareParts]);

  const [subView, setSubView] = useState<'stock' | 'movements' | 'purchase_requests'>('stock');
  const [search, setSearch] = useState('');

  // Create spare part modal
  const [showPartForm, setShowPartForm] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('عدد');
  const [category, setCategory] = useState('');
  const [initialQty, setInitialQty] = useState('0');
  const [reorderPoint, setReorderPoint] = useState('2');
  const [unitCostNum, setUnitCostNum] = useState(0);
  const [location, setLocation] = useState('');

  // Movement modal
  const [movePart, setMovePart] = useState<MaintenanceSparePart | null>(null);
  const [moveType, setMoveType] = useState<MaintenancePartMovement['type']>('purchase');
  const [moveQty, setMoveQty] = useState('1');
  const [moveCostNum, setMoveCostNum] = useState(0);
  const [moveNote, setMoveNote] = useState('');

  // Purchase request modal (simple request)
  const [reqPart, setReqPart] = useState<MaintenanceSparePart | null>(null);
  const [reqQty, setReqQty] = useState('2');
  const [reqUrgency, setReqUrgency] = useState<MaintenanceUrgency>('urgent');
  const [reqReason, setReqReason] = useState('');

  // Direct technician purchase modal (strictly separate from Procurement_Orders)
  const [showDirectPurchase, setShowDirectPurchase] = useState(false);
  const [dpPartId, setDpPartId] = useState('');
  const [dpQty, setDpQty] = useState('1');
  const [dpSource, setDpSource] = useState<MaintenancePurchaseSource>('petty_cash');
  const [dpVendorName, setDpVendorName] = useState('');
  const [dpInvoiceNo, setDpInvoiceNo] = useState('');
  const [dpInvoiceDate, setDpInvoiceDate] = useState(getTodayJalali());
  const [dpActualAmount, setDpActualAmount] = useState(0);
  const [dpInvoiceImageUrl, setDpInvoiceImageUrl] = useState('');
  const [dpPartPhotoUrl, setDpPartPhotoUrl] = useState('');
  const [dpWorkOrderId, setDpWorkOrderId] = useState('');
  const [dpConsumeNow, setDpConsumeNow] = useState(false);
  const [dpSubmitForAccounting, setDpSubmitForAccounting] = useState(true);
  const [dpNotes, setDpNotes] = useState('');

  // Submit existing purchase for accounting modal
  const [submitAccPr, setSubmitAccPr] = useState<MaintenancePurchaseRequest | null>(null);
  const [accInvoiceImg, setAccInvoiceImg] = useState('');
  const [accPartImg, setAccPartImg] = useState('');
  const [accInvoiceNo, setAccInvoiceNo] = useState('');
  const [accActualAmount, setAccActualAmount] = useState(0);
  const [accVendorName, setAccVendorName] = useState('');

  const actorName = currentUser?.fullName || currentUser?.name || currentUser?.username || 'فنی‌کار';

  const partOptions = useMemo(
    () =>
      slice.spareParts.map((p) => ({
        value: p.id,
        label: p.name,
        subLabel: `${p.code} · موجودی: ${toPersianDigits(p.currentStock)} ${p.unit}`,
      })),
    [slice.spareParts]
  );

  const workOrderOptions = useMemo(
    () => [
      { value: '', label: 'بدون دستور کار (ورود به انبار نت)' },
      ...slice.workOrders
        .filter((w) => w.status !== 'cancelled')
        .map((w) => ({
          value: w.id,
          label: `${toPersianDigits(w.workOrderNumber || w.id)} — ${w.title}`,
          subLabel: slice.assets.find((a) => a.id === w.assetId)?.name,
        })),
    ],
    [slice.workOrders, slice.assets]
  );

  const filteredParts = useMemo(() => {
    if (!search.trim()) return slice.spareParts;
    return slice.spareParts.filter((p) =>
      matchPersianString(`${p.code} ${p.name} ${p.category || ''} ${p.location || ''}`, search)
    );
  }, [slice.spareParts, search]);

  const filteredMovements = useMemo(() => {
    const rev = [...slice.partMovements].reverse();
    if (!search.trim()) return rev;
    return rev.filter((m) => {
      const pn = slice.spareParts.find((p) => p.id === m.sparePartId)?.name || '';
      return matchPersianString(`${pn} ${PART_MOVEMENT_LABELS[m.type]} ${m.notes || ''} ${m.referenceNo || ''}`, search);
    });
  }, [slice.partMovements, slice.spareParts, search]);

  const filteredPRs = useMemo(() => {
    const rev = [...slice.purchaseRequests].reverse();
    if (!search.trim()) return rev;
    return rev.filter((pr) =>
      matchPersianString(`${pr.partName} ${pr.vendorName || ''} ${pr.invoiceNo || ''} ${pr.reason || ''}`, search)
    );
  }, [slice.purchaseRequests, search]);

  const readFileAsDataUrl = (file: File | null, onDone: (url: string) => void) => {
    if (!file) return;
    if (file.size > 1.5 * 1024 * 1024) {
      toast.warning('حجم تصویر نباید بیشتر از ۱.۵ مگابایت باشد.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => onDone(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const handleSavePart = () => {
    if (isPeriodLocked || !name.trim()) {
      toast.warning('نام قطعه یدکی الزامی است.');
      return;
    }
    const allParts = Array.isArray(db.maintenanceSpareParts) ? [...db.maintenanceSpareParts] : [];
    const partCode = code.trim() || `SP-${String(slice.spareParts.length + 1).padStart(3, '0')}`;
    if (slice.spareParts.some((p) => p.code.toLowerCase() === partCode.toLowerCase())) {
      toast.warning(`کد قطعه «${partCode}» تکراری است.`);
      return;
    }

    const partId = createSimpleIdGenerator(allParts, 'msp')();
    const startQty = Math.max(0, Number(initialQty) || 0);
    const startCost = Math.max(0, Math.round(unitCostNum || 0));
    const nowIso = new Date().toISOString();

    const part: MaintenanceSparePart = {
      id: partId,
      periodId,
      code: partCode,
      name: name.trim(),
      unit: unit.trim() || 'عدد',
      category: category.trim() || undefined,
      currentStock: 0,
      reorderPoint: Math.max(0, Number(reorderPoint) || 0),
      unitCost: startCost,
      location: location.trim() || undefined,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    let workingDb: AppDatabase = {
      ...db,
      maintenanceSpareParts: [...allParts, part],
    };

    if (startQty > 0) {
      workingDb = applyPartMovementToDatabase(workingDb, {
        periodId,
        sparePartId: partId,
        type: 'opening',
        quantity: startQty,
        unitCost: startCost,
        date: getTodayJalali(),
        notes: 'موجودی اولیه هنگام تعریف قطعه',
        createdBy: actorName,
      }).updatedDb;
    }

    onUpdateDatabase(workingDb);
    toast.success(`قطعه «${part.name}» ثبت شد.`);
    setShowPartForm(false);
    setCode('');
    setName('');
    setCategory('');
    setInitialQty('0');
    setUnitCostNum(0);
    setLocation('');
  };

  const handleSaveMovement = () => {
    if (!movePart || isPeriodLocked) return;
    try {
      const { updatedDb } = applyPartMovementToDatabase(db, {
        periodId,
        sparePartId: movePart.id,
        type: moveType,
        quantity: Number(moveQty),
        unitCost: moveCostNum > 0 ? moveCostNum : undefined,
        date: getTodayJalali(),
        notes: moveNote.trim() || undefined,
        createdBy: actorName,
      });
      onUpdateDatabase(updatedDb);
      toast.success('گردش انبار قطعه یدکی ثبت شد.');
      setMovePart(null);
      setMoveQty('1');
      setMoveCostNum(0);
      setMoveNote('');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ثبت گردش انبار.');
    }
  };

  const handleCreatePurchaseRequest = () => {
    if (!reqPart || isPeriodLocked) return;
    const allPRs = Array.isArray(db.maintenancePurchaseRequests) ? [...db.maintenancePurchaseRequests] : [];
    const prId = createSimpleIdGenerator(allPRs, 'mpr')();
    const nowIso = new Date().toISOString();

    const newPr: MaintenancePurchaseRequest = {
      id: prId,
      periodId,
      sparePartId: reqPart.id,
      partName: reqPart.name,
      unit: reqPart.unit,
      requestedQty: Math.max(1, Number(reqQty) || 1),
      estimatedUnitCost: reqPart.unitCost,
      urgency: reqUrgency,
      reason: reqReason.trim() || `موجودی زیر نقطه سفارش (${reqPart.currentStock} <= ${reqPart.reorderPoint})`,
      requestedBy: actorName,
      requestedAt: getTodayJalali(),
      status: 'requested',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    onUpdateDatabase({
      ...db,
      maintenancePurchaseRequests: [...allPRs, newPr],
    });
    toast.success(`درخواست خرید برای «${reqPart.name}» ثبت شد.`);
    setReqPart(null);
    setReqReason('');
    setSubView('purchase_requests');
  };

  const openDirectPurchaseModal = (presetPartId?: string) => {
    setDpPartId(presetPartId || slice.spareParts[0]?.id || '');
    setDpQty('1');
    setDpSource('petty_cash');
    setDpVendorName('');
    setDpInvoiceNo('');
    setDpInvoiceDate(getTodayJalali());
    setDpActualAmount(0);
    setDpInvoiceImageUrl('');
    setDpPartPhotoUrl('');
    setDpWorkOrderId('');
    setDpConsumeNow(false);
    setDpSubmitForAccounting(true);
    setDpNotes('');
    setShowDirectPurchase(true);
  };

  const handleSaveDirectPurchase = () => {
    if (isPeriodLocked) return;
    if (!dpPartId) {
      toast.warning('انتخاب قطعه یدکی الزامی است.');
      return;
    }
    try {
      const result = recordDirectMaintenancePurchase(db, {
        periodId,
        sparePartId: dpPartId,
        quantity: Number(dpQty),
        actualAmount: dpActualAmount,
        purchaseSource: dpSource,
        vendorName: dpVendorName,
        invoiceNo: dpInvoiceNo,
        invoiceDate: dpInvoiceDate,
        invoiceImageUrl: dpInvoiceImageUrl,
        partPhotoUrl: dpPartPhotoUrl,
        workOrderId: dpWorkOrderId || undefined,
        consumeImmediately: Boolean(dpConsumeNow && dpWorkOrderId),
        submitForAccounting: dpSubmitForAccounting,
        requestedBy: actorName,
        preApprovedByManager: false,
      });
      onUpdateDatabase(result.updatedDb);
      if (result.requiresManagerApproval) {
        toast.warning('مبلغ خرید از سقف مجاز خرید اضطراری بیشتر است و برای تأیید مدیر ارسال شد.');
      } else if (result.outboundMovement) {
        toast.success('خرید مستقیم ثبت شد و به‌صورت اتمیک ورود و مصرف در دستور کار انجام گرفت.');
      } else if (result.purchaseRequest.status === 'pending_accounting') {
        toast.success('خرید مستقیم ثبت شد و در صف بررسی مالی حسابداری قرار گرفت (بدون صدور سند خودکار).');
      } else {
        toast.success('خرید مستقیم قطعه ثبت و موجودی انبار نت به‌روز شد.');
      }
      setShowDirectPurchase(false);
      setSubView('purchase_requests');
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ثبت خرید مستقیم فنی‌کار.');
    }
  };

  const handleSubmitForAccounting = () => {
    if (!submitAccPr || isPeriodLocked) return;
    try {
      const updatedDb = submitMaintenancePurchaseForAccounting(db, {
        periodId,
        purchaseRequestId: submitAccPr.id,
        invoiceImageUrl: accInvoiceImg,
        partPhotoUrl: accPartImg,
        invoiceNo: accInvoiceNo,
        actualAmount: accActualAmount > 0 ? accActualAmount : undefined,
        vendorName: accVendorName,
      });
      onUpdateDatabase(updatedDb);
      toast.success('مدارک با موفقیت برای صف بررسی مالی حسابداری ارسال شد.');
      setSubmitAccPr(null);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ارسال به حسابداری.');
    }
  };

  const handleQuickManagerApprove = (pr: MaintenancePurchaseRequest) => {
    if (isPeriodLocked || !canApproveManager) return;
    try {
      const updatedDb = approveMaintenancePurchaseByManager(db, {
        periodId,
        purchaseRequestId: pr.id,
        approvedBy: actorName,
        markPurchasedWithMovements: true,
      });
      onUpdateDatabase(updatedDb);
      toast.success(`خرید «${pr.partName}» توسط مدیر تأیید شد.`);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در تأیید مدیر.');
    }
  };

  const handleDeletePart = async (part: MaintenanceSparePart) => {
    if (isPeriodLocked) return;
    const ok = await toast.confirm({
      title: 'حذف قطعه یدکی',
      message: `آیا قطعه «${part.name}» حذف شود؟`,
      confirmLabel: 'حذف',
      cancelLabel: 'انصراف',
      variant: 'danger',
    });
    if (!ok) return;
    onUpdateDatabase({
      ...db,
      maintenanceSpareParts: (db.maintenanceSpareParts || []).filter((p) => p.id !== part.id),
    });
    toast.success('قطعه حذف شد.');
  };

  const partName = (id: string) => slice.spareParts.find((p) => p.id === id)?.name || id;
  const exceedsLimit =
    dpSource !== 'company_procurement' && dpActualAmount > DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL;

  return (
    <div className="space-y-4">
      {lowStockParts.length > 0 && (
        <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{toPersianDigits(lowStockParts.length)} قلم قطعه یدکی به نقطه سفارش یا زیر آن رسیده‌اند.</span>
          </div>
          <span className="text-[11px] opacity-85">
            {lowStockParts.slice(0, 3).map((p) => p.name).join('، ')}
            {lowStockParts.length > 3 ? ' و...' : ''}
          </span>
        </div>
      )}

      <ModuleSubTabs
        activeTab={subView}
        onChange={setSubView}
        tabs={[
          { id: 'stock', label: 'موجودی قطعات', count: slice.spareParts.length },
          { id: 'movements', label: 'گردش انبار نت', count: slice.partMovements.length },
          { id: 'purchase_requests', label: 'خرید مستقیم و درخواست‌ها', count: slice.purchaseRequests.length },
        ]}
      />

      <UnifiedToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="جستجوی کد، نام قطعه، فروشگاه یا شماره فاکتور..."
        onPrint={() => onPrint({ type: 'spare_parts_report' })}
        extraSecondaryActions={
          !isPeriodLocked ? (
            <ErpButton
              variant="secondary"
              size="md"
              icon={<Receipt className="w-4 h-4 text-rose-600 dark:text-rose-400" />}
              onClick={() => openDirectPurchaseModal()}
            >
              ثبت خرید مستقیم فنی‌کار
            </ErpButton>
          ) : undefined
        }
        onAdd={!isPeriodLocked ? () => setShowPartForm(true) : undefined}
        addLabel="تعریف قطعه یدکی"
      />

      {subView === 'stock' && (
        filteredParts.length === 0 ? (
          <EmptyPeriodState
            icon={Boxes}
            title="قطعه یدکی در این دوره ثبت نشده است"
            description="برای شروع قطعه یدکی جدید تعریف کنید یا از عملیات ابتدای دوره موجودی قطعات دوره قبل را منتقل نمایید."
            onAdd={!isPeriodLocked ? () => setShowPartForm(true) : undefined}
            addLabel="تعریف قطعه یدکی"
          />
        ) : (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 text-slate-600 dark:text-slate-400">
                    <th className="py-3 px-3 font-bold">کد</th>
                    <th className="py-3 px-3 font-bold">نام قطعه / محل</th>
                    <th className="py-3 px-3 font-bold">موجودی فعلی</th>
                    <th className="py-3 px-3 font-bold">نقطه سفارش</th>
                    <th className="py-3 px-3 font-bold">میانگین بهای واحد</th>
                    <th className="py-3 px-3 font-bold">ارزش کل (ریال)</th>
                    <th className="py-3 px-3 font-bold text-left">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {filteredParts.map((part) => {
                    const isLow = Number(part.currentStock) <= Number(part.reorderPoint);
                    return (
                      <tr key={part.id} className={isLow ? 'bg-amber-50/40 dark:bg-amber-950/10' : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/30'}>
                        <td className="py-3 px-3 font-bold tabular-nums">{part.code}</td>
                        <td className="py-3 px-3">
                          <div className="font-bold text-slate-900 dark:text-slate-100">{part.name}</div>
                          <div className="text-[11px] text-slate-500">{[part.category, part.location].filter(Boolean).join(' · ') || '—'}</div>
                        </td>
                        <td className="py-3 px-3 tabular-nums">
                          <StatusText tone={isLow ? 'danger' : 'success'}>
                            {toPersianDigits(part.currentStock)} {part.unit}
                          </StatusText>
                        </td>
                        <td className="py-3 px-3 tabular-nums text-slate-600 dark:text-slate-300">{toPersianDigits(part.reorderPoint)} {part.unit}</td>
                        <td className="py-3 px-3 tabular-nums">{formatWithCommas(part.unitCost)}</td>
                        <td className="py-3 px-3 tabular-nums font-bold">{formatWithCommas(Math.round(part.currentStock * part.unitCost))}</td>
                        <td className="py-3 px-3 text-left">
                          {!isPeriodLocked && (
                            <RowActions
                              onDelete={() => handleDeletePart(part)}
                              extra={
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openDirectPurchaseModal(part.id)}
                                    title="خرید مستقیم تنخواه / پرداخت شخصی"
                                    className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer"
                                  >
                                    <Receipt className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setMovePart(part);
                                      setMoveType('purchase');
                                      setMoveCostNum(part.unitCost || 0);
                                    }}
                                    title="ورود / خرید انبار"
                                    className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                                  >
                                    <ArrowDownCircle className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setMovePart(part);
                                      setMoveType('adjustment_out');
                                      setMoveCostNum(0);
                                    }}
                                    title="خروج / تعدیل کاهشی"
                                    className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                  >
                                    <ArrowUpCircle className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReqPart(part);
                                      setReqQty(String(Math.max(1, part.reorderPoint - part.currentStock + 2)));
                                    }}
                                    title="ثبت درخواست خرید ساده"
                                    className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                                  >
                                    <ShoppingCart className="h-4 w-4" />
                                  </button>
                                </>
                              }
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )
      )}

      {subView === 'movements' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 text-slate-600 dark:text-slate-400">
                  <th className="py-3 px-3 font-bold">تاریخ</th>
                  <th className="py-3 px-3 font-bold">قطعه</th>
                  <th className="py-3 px-3 font-bold">نوع حرکت</th>
                  <th className="py-3 px-3 font-bold">مقدار</th>
                  <th className="py-3 px-3 font-bold">مبلغ کل (ریال)</th>
                  <th className="py-3 px-3 font-bold">شرح / شماره فاکتور</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredMovements.length === 0 ? (
                  <tr><td colSpan={6} className="py-10 text-center text-slate-500">گردش انباری ثبت نشده است.</td></tr>
                ) : filteredMovements.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2.5 px-3 tabular-nums">{toPersianDigits(m.date)}</td>
                    <td className="py-2.5 px-3 font-bold">{partName(m.sparePartId)}</td>
                    <td className="py-2.5 px-3">
                      <StatusText tone={m.type === 'work_order' || m.type === 'adjustment_out' ? 'warning' : 'success'}>
                        {PART_MOVEMENT_LABELS[m.type]}
                      </StatusText>
                    </td>
                    <td className="py-2.5 px-3 tabular-nums font-bold">{toPersianDigits(m.quantity)}</td>
                    <td className="py-2.5 px-3 tabular-nums">{formatWithCommas(m.totalCost)}</td>
                    <td className="py-2.5 px-3 text-slate-500">
                      {m.referenceNo ? <span className="tabular-nums font-bold ml-1.5">[{toPersianDigits(m.referenceNo)}]</span> : null}
                      {m.notes || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subView === 'purchase_requests' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 text-slate-600 dark:text-slate-400">
                  <th className="py-3 px-3 font-bold">تاریخ / فنی‌کار</th>
                  <th className="py-3 px-3 font-bold">قطعه / دستور کار</th>
                  <th className="py-3 px-3 font-bold">منبع / فروشگاه</th>
                  <th className="py-3 px-3 font-bold">مبلغ واقعی (ریال)</th>
                  <th className="py-3 px-3 font-bold">وضعیت مالی</th>
                  <th className="py-3 px-3 font-bold text-left">اقدام</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredPRs.length === 0 ? (
                  <tr><td colSpan={6} className="py-10 text-center text-slate-500">خرید مستقیم یا درخواست خرید قطعه‌ای ثبت نشده است.</td></tr>
                ) : filteredPRs.map((pr) => {
                  const wo = slice.workOrders.find((w) => w.id === pr.workOrderId);
                  const amount = pr.actualAmount ?? Math.round((pr.requestedQty || 0) * (pr.estimatedUnitCost || 0));
                  return (
                    <tr key={pr.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="py-2.5 px-3 tabular-nums">
                        <div>{toPersianDigits((pr.invoiceDate || pr.requestedAt || '').slice(0, 10))}</div>
                        <div className="text-[10.5px] text-slate-500">{pr.requestedBy || '—'}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {pr.partName} <span className="font-normal text-slate-500">({toPersianDigits(pr.requestedQty)} {pr.unit || ''})</span>
                        </div>
                        <div className="text-[10.5px] text-slate-500 tabular-nums">
                          {wo && onOpenWorkOrder ? (
                            <button
                              type="button"
                              onClick={() => onOpenWorkOrder(wo.id)}
                              className="text-rose-600 dark:text-rose-400 hover:underline font-bold cursor-pointer"
                            >
                              {toPersianDigits(wo.workOrderNumber || wo.id)}
                            </button>
                          ) : pr.reason || '—'}
                          {pr.consumeImmediately && <span className="mr-1.5 text-cyan-700 dark:text-cyan-400 font-bold">· مصرف فوری</span>}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-bold">{pr.purchaseSource ? PURCHASE_SOURCE_LABELS[pr.purchaseSource] : 'درخواست ساده'}</div>
                        <div className="text-[10.5px] text-slate-500 tabular-nums">
                          {pr.vendorName || '—'} {pr.invoiceNo ? `· ف: ${toPersianDigits(pr.invoiceNo)}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 tabular-nums font-bold">{formatWithCommas(amount)}</td>
                      <td className="py-2.5 px-3">
                        <StatusText tone={PR_STATUS_TONE[pr.status] || 'neutral'}>
                          {PURCHASE_STATUS_LABELS[pr.status] || pr.status}
                        </StatusText>
                        {pr.rejectionReason && (
                          <div className="text-[10.5px] text-rose-600 dark:text-rose-400 mt-0.5">
                            علت: {pr.rejectionReason}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-left">
                        <div className="inline-flex items-center gap-1.5">
                          {!isPeriodLocked && pr.status === 'pending_manager_approval' && canApproveManager && (
                            <ErpButton
                              variant="primary"
                              size="sm"
                              icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                              onClick={() => handleQuickManagerApprove(pr)}
                            >
                              تأیید مدیر
                            </ErpButton>
                          )}
                          {!isPeriodLocked && (pr.status === 'purchased' || pr.status === 'rejected') && (
                            <ErpButton
                              variant="secondary"
                              size="sm"
                              icon={<Send className="w-3.5 h-3.5" />}
                              onClick={() => {
                                setSubmitAccPr(pr);
                                setAccInvoiceImg(pr.invoiceImageUrl || '');
                                setAccPartImg(pr.partPhotoUrl || '');
                                setAccInvoiceNo(pr.invoiceNo || '');
                                setAccActualAmount(pr.actualAmount || 0);
                                setAccVendorName(pr.vendorName || '');
                              }}
                            >
                              ارسال به حسابداری
                            </ErpButton>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* New Spare Part Modal */}
      <UnifiedModal
        open={showPartForm}
        onClose={() => setShowPartForm(false)}
        title="تعریف قطعه یدکی جدید"
        icon={Boxes}
        maxWidth="md"
        onSave={handleSavePart}
        saveLabel="ذخیره قطعه"
      >
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block font-bold mb-1">کد قطعه</label>
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="SP-001" className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
          </div>
          <div>
            <label className="block font-bold mb-1">واحد</label>
            <input value={unit} onChange={(e) => setUnit(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
          <div className="col-span-2">
            <label className="block font-bold mb-1">نام قطعه یدکی *</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="مثلاً واشر هدگروپ اسپرسو / ترموکوپل فر" className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
          <div>
            <label className="block font-bold mb-1">موجودی اولیه</label>
            <input type="number" min="0" step="any" value={initialQty} onChange={(e) => setInitialQty(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
          </div>
          <div>
            <label className="block font-bold mb-1">نقطه سفارش</label>
            <input type="number" min="0" step="any" value={reorderPoint} onChange={(e) => setReorderPoint(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
          </div>
          <div>
            <label className="block font-bold mb-1">بهای واحد (ریال)</label>
            <RialInput
              value={unitCostNum}
              onValueChange={(num) => setUnitCostNum(num)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
            />
          </div>
          <div>
            <label className="block font-bold mb-1">محل نگهداری</label>
            <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="قفسه A2" className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
        </div>
      </UnifiedModal>

      {/* Movement Modal */}
      <UnifiedModal
        open={Boolean(movePart)}
        onClose={() => setMovePart(null)}
        title={movePart ? `ثبت گردش انبار: ${movePart.name}` : 'ثبت گردش'}
        maxWidth="sm"
        onSave={handleSaveMovement}
        saveLabel="ثبت گردش"
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block font-bold mb-1">نوع حرکت</label>
            <select value={moveType} onChange={(e) => setMoveType(e.target.value as MaintenancePartMovement['type'])} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
              <option value="purchase">خرید / ورود به انبار</option>
              <option value="adjustment_in">تعدیل افزایشی</option>
              <option value="adjustment_out">تعدیل کاهشی</option>
            </select>
          </div>
          <div>
            <label className="block font-bold mb-1">مقدار ({movePart?.unit})</label>
            <input type="number" min="0.1" step="any" value={moveQty} onChange={(e) => setMoveQty(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
          </div>
          {(moveType === 'purchase' || moveType === 'adjustment_in') && (
            <div>
              <label className="block font-bold mb-1">بهای خرید واحد (ریال)</label>
              <RialInput
                value={moveCostNum}
                onValueChange={(num) => setMoveCostNum(num)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
            </div>
          )}
          <div>
            <label className="block font-bold mb-1">توضیحات</label>
            <input value={moveNote} onChange={(e) => setMoveNote(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
        </div>
      </UnifiedModal>

      {/* Simple Purchase Request Modal */}
      <UnifiedModal
        open={Boolean(reqPart)}
        onClose={() => setReqPart(null)}
        title={reqPart ? `درخواست خرید قطعه: ${reqPart.name}` : 'درخواست خرید'}
        maxWidth="sm"
        onSave={handleCreatePurchaseRequest}
        saveLabel="ثبت درخواست"
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block font-bold mb-1">تعداد درخواستی ({reqPart?.unit})</label>
            <input type="number" min="1" value={reqQty} onChange={(e) => setReqQty(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
          </div>
          <div>
            <label className="block font-bold mb-1">فوریت</label>
            <select value={reqUrgency} onChange={(e) => setReqUrgency(e.target.value as MaintenanceUrgency)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
              <option value="critical">بحرانی</option>
              <option value="urgent">فوری</option>
              <option value="normal">معمولی</option>
            </select>
          </div>
          <div>
            <label className="block font-bold mb-1">توضیح</label>
            <input value={reqReason} onChange={(e) => setReqReason(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
        </div>
      </UnifiedModal>

      {/* Direct Technician Purchase Modal */}
      <UnifiedModal
        open={showDirectPurchase}
        onClose={() => setShowDirectPurchase(false)}
        title="ثبت خرید مستقیم فنی‌کار (جدا از سفارش کالای تدارکات)"
        subtitle={`سقف خرید اضطراری بدون تأیید قبلی مدیر: ${formatWithCommas(DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL)} ریال`}
        icon={Receipt}
        maxWidth="2xl"
        onSave={handleSaveDirectPurchase}
        saveLabel={exceedsLimit ? 'ثبت و ارسال برای تأیید مدیر' : 'ثبت خرید مستقیم'}
      >
        <div className="space-y-3.5 text-xs">
          {exceedsLimit && (
            <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                مبلغ فاکتور از سقف مجاز خرید اضطراری ({formatWithCommas(DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL)} ریال) بیشتر است؛ وضعیت به‌صورت خودکار «در انتظار تأیید مدیر» ثبت می‌شود و پس از تأیید، گردش انبار اعمال خواهد شد.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold mb-1">قطعه یدکی *</label>
              <SearchableSelect
                options={partOptions}
                value={dpPartId}
                onChange={setDpPartId}
                placeholder="انتخاب قطعه یدکی..."
                searchPlaceholder="جستجوی نام یا کد قطعه..."
              />
            </div>
            <div>
              <label className="block font-bold mb-1">منبع پرداخت *</label>
              <select
                value={dpSource}
                onChange={(e) => setDpSource(e.target.value as MaintenancePurchaseSource)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-bold"
              >
                <option value="petty_cash">{PURCHASE_SOURCE_LABELS.petty_cash}</option>
                <option value="personal_reimbursement">{PURCHASE_SOURCE_LABELS.personal_reimbursement}</option>
                <option value="company_procurement">{PURCHASE_SOURCE_LABELS.company_procurement}</option>
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">تعداد / مقدار *</label>
              <input
                type="number"
                min="0.1"
                step="any"
                value={dpQty}
                onChange={(e) => setDpQty(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">مبلغ کل واقعی فاکتور (ریال) *</label>
              <RialInput
                value={dpActualAmount}
                onValueChange={(num) => setDpActualAmount(num)}
                placeholder="مثلاً 4,500,000"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums font-bold"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">نام فروشگاه / تأمین‌کننده</label>
              <input
                value={dpVendorName}
                onChange={(e) => setDpVendorName(e.target.value)}
                placeholder="مثلاً فروشگاه ابزار صنعتی..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-bold mb-1">شماره فاکتور</label>
                <input
                  value={dpInvoiceNo}
                  onChange={(e) => setDpInvoiceNo(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">تاریخ خرید</label>
                <input
                  value={dpInvoiceDate}
                  onChange={(e) => setDpInvoiceDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                />
              </div>
            </div>
            <div className="sm:col-span-2">
              <label className="block font-bold mb-1">دستور کار مرتبط (اختیاری)</label>
              <SearchableSelect
                options={workOrderOptions}
                value={dpWorkOrderId}
                onChange={(val) => {
                  setDpWorkOrderId(val);
                  if (!val) setDpConsumeNow(false);
                }}
                placeholder="انتخاب دستور کار مرتبط..."
                searchPlaceholder="جستجوی شماره یا عنوان دستور کار..."
              />
            </div>
          </div>

          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-2">
            <label className="flex items-center gap-2 cursor-pointer font-bold">
              <input
                type="checkbox"
                disabled={!dpWorkOrderId}
                checked={dpConsumeNow && Boolean(dpWorkOrderId)}
                onChange={(e) => setDpConsumeNow(e.target.checked)}
                className="accent-rose-600"
              />
              <span className={!dpWorkOrderId ? 'opacity-50' : ''}>
                خرید و مصرف فوری در همین دستور کار (ثبت همزمان ورود + خروج در گردش انبار نت)
              </span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer font-bold">
              <input
                type="checkbox"
                checked={dpSubmitForAccounting}
                onChange={(e) => setDpSubmitForAccounting(e.target.checked)}
                className="accent-rose-600"
              />
              <span>ارسال همزمان برای صف بررسی مالی حسابداری (تصویر فاکتور الزامی است)</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
              <div className="font-bold">تصویر فاکتور {dpSubmitForAccounting && !exceedsLimit ? '*' : ''}</div>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => readFileAsDataUrl(e.target.files?.[0] || null, setDpInvoiceImageUrl)}
                className="text-[11px]"
              />
              {dpInvoiceImageUrl && (
                <img src={dpInvoiceImageUrl} alt="فاکتور" className="h-24 w-full object-cover rounded-lg border border-slate-200 dark:border-slate-700" />
              )}
            </div>
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
              <div className="font-bold">تصویر قطعه جدید / قطعه خراب (داغی)</div>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => readFileAsDataUrl(e.target.files?.[0] || null, setDpPartPhotoUrl)}
                className="text-[11px]"
              />
              {dpPartPhotoUrl && (
                <img src={dpPartPhotoUrl} alt="قطعه" className="h-24 w-full object-cover rounded-lg border border-slate-200 dark:border-slate-700" />
              )}
            </div>
          </div>

          <div>
            <label className="block font-bold mb-1">یادداشت</label>
            <input
              value={dpNotes}
              onChange={(e) => setDpNotes(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
        </div>
      </UnifiedModal>

      {/* Submit Existing Purchase for Accounting Review Modal */}
      <UnifiedModal
        open={Boolean(submitAccPr)}
        onClose={() => setSubmitAccPr(null)}
        title={submitAccPr ? `ارسال مدارک به حسابداری: ${submitAccPr.partName}` : 'ارسال به حسابداری'}
        subtitle="بارگذاری تصویر فاکتور برای ورود به صف بررسی مالی و تسویه الزامی است."
        maxWidth="lg"
        onSave={handleSubmitForAccounting}
        saveLabel="ارسال به صف حسابداری"
      >
        <div className="space-y-3 text-xs">
          {submitAccPr?.rejectionReason && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300">
              علت برگشت قبلی: <strong>{submitAccPr.rejectionReason}</strong>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold mb-1">فروشگاه</label>
              <input value={accVendorName} onChange={(e) => setAccVendorName(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div>
              <label className="block font-bold mb-1">شماره فاکتور</label>
              <input value={accInvoiceNo} onChange={(e) => setAccInvoiceNo(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
            </div>
            <div className="col-span-2">
              <label className="block font-bold mb-1">مبلغ واقعی فاکتور (ریال)</label>
              <RialInput
                value={accActualAmount}
                onValueChange={(num) => setAccActualAmount(num)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums font-bold"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
              <div className="font-bold">تصویر فاکتور *</div>
              <input type="file" accept="image/*" onChange={(e) => readFileAsDataUrl(e.target.files?.[0] || null, setAccInvoiceImg)} className="text-[11px]" />
              {accInvoiceImg && <img src={accInvoiceImg} alt="فاکتور" className="h-24 w-full object-cover rounded-lg border" />}
            </div>
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
              <div className="font-bold">تصویر قطعه / داغی</div>
              <input type="file" accept="image/*" onChange={(e) => readFileAsDataUrl(e.target.files?.[0] || null, setAccPartImg)} className="text-[11px]" />
              {accPartImg && <img src={accPartImg} alt="قطعه" className="h-24 w-full object-cover rounded-lg border" />}
            </div>
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};
