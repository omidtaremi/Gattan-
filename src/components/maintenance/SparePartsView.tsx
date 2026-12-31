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
  ChevronDown,
  ChevronUp,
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
  getPurchaseRequestLines,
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

interface DirectPurchaseDraftLine {
  key: string;
  sparePartId: string;
  quantity: string;
  totalCost: number;
  consumeImmediately: boolean;
  workOrderId: string; // empty = inherit header workOrderId
}

const makeDraftLine = (key: string, sparePartId = '', consumeImmediately = false): DirectPurchaseDraftLine => ({
  key,
  sparePartId,
  quantity: '1',
  totalCost: 0,
  consumeImmediately,
  workOrderId: '',
});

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

  // Direct technician purchase modal (Header + Lines[], strictly separate from Procurement_Orders)
  const [showDirectPurchase, setShowDirectPurchase] = useState(false);
  const [dpLines, setDpLines] = useState<DirectPurchaseDraftLine[]>([makeDraftLine('ln-1')]);
  const [dpExtraAmount, setDpExtraAmount] = useState(0); // کرایه حمل / مالیات / سایر اضافات
  const [dpDiscountAmount, setDpDiscountAmount] = useState(0); // تخفیف کل فاکتور
  const [dpSource, setDpSource] = useState<MaintenancePurchaseSource>('petty_cash');
  const [dpVendorName, setDpVendorName] = useState('');
  const [dpInvoiceNo, setDpInvoiceNo] = useState('');
  const [dpInvoiceDate, setDpInvoiceDate] = useState(getTodayJalali());
  const [dpInvoiceImageUrl, setDpInvoiceImageUrl] = useState('');
  const [dpPartPhotoUrl, setDpPartPhotoUrl] = useState('');
  const [dpWorkOrderId, setDpWorkOrderId] = useState('');
  const [dpSubmitForAccounting, setDpSubmitForAccounting] = useState(true);
  const [dpNotes, setDpNotes] = useState('');
  const [expandedPrId, setExpandedPrId] = useState<string | null>(null);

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
    return rev.filter((pr) => {
      const linesHay = (pr.items || []).map((l) => `${l.partName} ${l.partCode || ''}`).join(' ');
      return matchPersianString(
        `${pr.partName} ${linesHay} ${pr.vendorName || ''} ${pr.invoiceNo || ''} ${pr.reason || ''}`,
        search
      );
    });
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
    setDpLines([makeDraftLine(`ln-${Date.now()}`, presetPartId || slice.spareParts[0]?.id || '', false)]);
    setDpExtraAmount(0);
    setDpDiscountAmount(0);
    setDpSource('petty_cash');
    setDpVendorName('');
    setDpInvoiceNo('');
    setDpInvoiceDate(getTodayJalali());
    setDpInvoiceImageUrl('');
    setDpPartPhotoUrl('');
    setDpWorkOrderId('');
    setDpSubmitForAccounting(true);
    setDpNotes('');
    setShowDirectPurchase(true);
  };

  const addDpLine = () => {
    const usedIds = new Set(dpLines.map((l) => l.sparePartId));
    const suggested = slice.spareParts.find((p) => !usedIds.has(p.id))?.id || '';
    setDpLines((prev) => [
      ...prev,
      makeDraftLine(`ln-${Date.now()}-${prev.length}`, suggested, Boolean(dpWorkOrderId)),
    ]);
  };

  const updateDpLine = (key: string, patch: Partial<DirectPurchaseDraftLine>) => {
    setDpLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const removeDpLine = (key: string) => {
    setDpLines((prev) => (prev.length <= 1 ? prev : prev.filter((line) => line.key !== key)));
  };

  const handleSaveDirectPurchase = () => {
    if (isPeriodLocked) return;
    if (dpLines.length === 0 || dpLines.some((l) => !l.sparePartId)) {
      toast.warning('انتخاب قطعه یدکی برای تمام ردیف‌های فاکتور الزامی است.');
      return;
    }
    try {
      const adjustmentAmount = Math.round(dpExtraAmount || 0) - Math.round(dpDiscountAmount || 0);
      const result = recordDirectMaintenancePurchase(db, {
        periodId,
        items: dpLines.map((l) => ({
          sparePartId: l.sparePartId,
          quantity: Number(l.quantity),
          totalCost: Math.round(l.totalCost || 0),
          workOrderId: l.workOrderId || undefined,
          consumeImmediately: Boolean(l.consumeImmediately && (l.workOrderId || dpWorkOrderId)),
        })),
        adjustmentAmount,
        purchaseSource: dpSource,
        vendorName: dpVendorName,
        invoiceNo: dpInvoiceNo,
        invoiceDate: dpInvoiceDate,
        invoiceImageUrl: dpInvoiceImageUrl,
        partPhotoUrl: dpPartPhotoUrl,
        workOrderId: dpWorkOrderId || undefined,
        submitForAccounting: dpSubmitForAccounting,
        notes: dpNotes,
        requestedBy: actorName,
        preApprovedByManager: false,
      });
      onUpdateDatabase(result.updatedDb);
      if (result.requiresManagerApproval) {
        toast.warning('جمع کل فاکتور از سقف مجاز خرید اضطراری بیشتر است و برای تأیید مدیر ارسال شد.');
      } else if (result.outboundMovements.length > 0) {
        toast.success(
          `فاکتور خرید مستقیم (${toPersianDigits(result.inboundMovements.length)} ردیف) ثبت و مصرف فوری ردیف‌های مرتبط اعمال شد.`
        );
      } else if (result.purchaseRequest.status === 'pending_accounting') {
        toast.success('خرید مستقیم ثبت شد و در صف بررسی مالی حسابداری قرار گرفت (بدون صدور سند خودکار).');
      } else {
        toast.success('خرید مستقیم ثبت و موجودی قطعات در انبار نت به‌روز شد.');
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
  const dpSubtotal = dpLines.reduce((sum, l) => sum + Math.max(0, Math.round(l.totalCost || 0)), 0);
  const dpAdjustment = Math.round(dpExtraAmount || 0) - Math.round(dpDiscountAmount || 0);
  const dpGrandTotal = Math.max(0, dpSubtotal + dpAdjustment);
  const exceedsLimit =
    dpSource !== 'company_procurement' && dpGrandTotal > DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL;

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
                  const lines = getPurchaseRequestLines(pr);
                  const isMultiLine = lines.length > 1;
                  const isExpanded = expandedPrId === pr.id;
                  const amount = pr.actualAmount ?? Math.round((pr.requestedQty || 0) * (pr.estimatedUnitCost || 0));
                  return (
                    <React.Fragment key={pr.id}>
                      <tr className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                        <td className="py-2.5 px-3 tabular-nums">
                          <div>{toPersianDigits((pr.invoiceDate || pr.requestedAt || '').slice(0, 10))}</div>
                          <div className="text-[10.5px] text-slate-500">{pr.requestedBy || '—'}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-bold text-slate-900 dark:text-slate-100 flex flex-wrap items-center gap-1.5">
                            <span>{pr.partName}</span>
                            {isMultiLine ? (
                              <button
                                type="button"
                                onClick={() => setExpandedPrId(isExpanded ? null : pr.id)}
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10.5px] font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer tabular-nums"
                              >
                                {toPersianDigits(lines.length)} قلم
                                {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                              </button>
                            ) : (
                              <span className="font-normal text-slate-500 tabular-nums">
                                ({toPersianDigits(pr.requestedQty)} {pr.unit || ''})
                              </span>
                            )}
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
                        <td className="py-2.5 px-3 tabular-nums font-bold">
                          <div>{formatWithCommas(amount)}</div>
                          {Boolean(pr.adjustmentAmount) && (
                            <div className="text-[10px] font-normal text-slate-500">
                              {pr.adjustmentAmount! > 0 ? `+${formatWithCommas(pr.adjustmentAmount!)} اضافات` : `${formatWithCommas(pr.adjustmentAmount!)} تخفیف`}
                            </div>
                          )}
                        </td>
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
                      {isMultiLine && isExpanded && (
                        <tr className="bg-slate-50/90 dark:bg-slate-950/60">
                          <td colSpan={6} className="px-4 py-2.5">
                            <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
                              <table className="w-full text-[11px] text-right">
                                <thead>
                                  <tr className="bg-slate-100/80 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400">
                                    <th className="py-1.5 px-2.5 font-bold">#</th>
                                    <th className="py-1.5 px-2.5 font-bold">قطعه یدکی</th>
                                    <th className="py-1.5 px-2.5 font-bold">تعداد</th>
                                    <th className="py-1.5 px-2.5 font-bold">فی واحد (ریال)</th>
                                    <th className="py-1.5 px-2.5 font-bold">مبلغ کل ردیف (ریال)</th>
                                    <th className="py-1.5 px-2.5 font-bold">مسیر مصرف</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                                  {lines.map((ln, idx) => {
                                    const lnWo = slice.workOrders.find((w) => w.id === (ln.workOrderId || pr.workOrderId));
                                    return (
                                      <tr key={ln.id}>
                                        <td className="py-1.5 px-2.5 text-slate-400">{toPersianDigits(idx + 1)}</td>
                                        <td className="py-1.5 px-2.5 font-bold text-slate-800 dark:text-slate-200">
                                          {ln.partName}
                                          {ln.partCode && <span className="text-[10px] text-slate-400 mr-1 font-normal">({ln.partCode})</span>}
                                        </td>
                                        <td className="py-1.5 px-2.5">{toPersianDigits(ln.quantity)} {ln.unit || ''}</td>
                                        <td className="py-1.5 px-2.5">{formatWithCommas(ln.unitCost)}</td>
                                        <td className="py-1.5 px-2.5 font-bold">{formatWithCommas(ln.totalCost)}</td>
                                        <td className="py-1.5 px-2.5">
                                          {ln.consumeImmediately && lnWo ? (
                                            <span className="text-cyan-700 dark:text-cyan-400 font-bold">
                                              مصرف فوری ({toPersianDigits(lnWo.workOrderNumber || lnWo.id)})
                                            </span>
                                          ) : (
                                            <span className="text-slate-500">ورود به انبار نت</span>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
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

      {/* Direct Technician Purchase Modal (Header + Multi-Line Items) */}
      <UnifiedModal
        open={showDirectPurchase}
        onClose={() => setShowDirectPurchase(false)}
        title="ثبت خرید مستقیم فنی‌کار (جدا از سفارش کالای تدارکات)"
        subtitle={`یک فاکتور با یک یا چند ردیف قطعه · سقف خرید اضطراری: ${formatWithCommas(DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL)} ریال`}
        icon={Receipt}
        maxWidth="3xl"
        onSave={handleSaveDirectPurchase}
        saveLabel={exceedsLimit ? 'ثبت و ارسال برای تأیید مدیر' : 'ثبت فاکتور خرید مستقیم'}
      >
        <div className="space-y-4 text-xs">
          {exceedsLimit && (
            <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                جمع کل فاکتور ({formatWithCommas(dpGrandTotal)} ریال) از سقف مجاز خرید اضطراری ({formatWithCommas(DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL)} ریال) بیشتر است؛ حتی اگر هر ردیف جداگانه زیر سقف باشد، کل فاکتور به‌صورت «در انتظار تأیید مدیر» ثبت می‌شود و پس از تأیید، گردش انبار اعمال خواهد شد.
              </span>
            </div>
          )}

          {/* Invoice Header */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40">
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
              <label className="block font-bold mb-1">نام فروشگاه / تأمین‌کننده</label>
              <input
                value={dpVendorName}
                onChange={(e) => setDpVendorName(e.target.value)}
                placeholder="مثلاً فروشگاه ابزار صنعتی..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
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
            <div className="sm:col-span-2 lg:col-span-4">
              <label className="block font-bold mb-1">دستور کار پیش‌فرض فاکتور (اختیاری)</label>
              <SearchableSelect
                options={workOrderOptions}
                value={dpWorkOrderId}
                onChange={(val) => {
                  setDpWorkOrderId(val);
                  if (!val) {
                    setDpLines((prev) =>
                      prev.map((l) => (l.workOrderId ? l : { ...l, consumeImmediately: false }))
                    );
                  }
                }}
                placeholder="انتخاب دستور کار مرتبط..."
                searchPlaceholder="جستجوی شماره یا عنوان دستور کار..."
              />
            </div>
          </div>

          {/* Dynamic Invoice Lines */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-black text-slate-800 dark:text-slate-100">
                ردیف‌های قطعات فاکتور ({toPersianDigits(dpLines.length)} قلم)
              </span>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={addDpLine}
              >
                افزودن ردیف قطعه
              </ErpButton>
            </div>

            <div className="space-y-2">
              {dpLines.map((line, idx) => {
                const qtyNum = Number(line.quantity || 0);
                const unitCostEst = qtyNum > 0 && line.totalCost > 0 ? Math.round(line.totalCost / qtyNum) : 0;
                const effectiveWoId = line.workOrderId || dpWorkOrderId;
                const selectedPart = slice.spareParts.find((p) => p.id === line.sparePartId);
                return (
                  <div
                    key={line.key}
                    className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2"
                  >
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
                      <div className="md:col-span-5">
                        <label className="block text-[10.5px] font-bold text-slate-500 mb-1">
                          ردیف {toPersianDigits(idx + 1)} — قطعه یدکی *
                        </label>
                        <SearchableSelect
                          options={partOptions}
                          value={line.sparePartId}
                          onChange={(val) => updateDpLine(line.key, { sparePartId: val })}
                          placeholder="انتخاب قطعه یدکی..."
                          searchPlaceholder="جستجوی نام یا کد قطعه..."
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[10.5px] font-bold text-slate-500 mb-1">
                          تعداد {selectedPart?.unit ? `(${selectedPart.unit})` : ''} *
                        </label>
                        <input
                          type="number"
                          min="0.1"
                          step="any"
                          value={line.quantity}
                          onChange={(e) => updateDpLine(line.key, { quantity: e.target.value })}
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                        />
                      </div>
                      <div className="md:col-span-4">
                        <label className="block text-[10.5px] font-bold text-slate-500 mb-1">
                          مبلغ کل ردیف (ریال) *
                        </label>
                        <RialInput
                          value={line.totalCost}
                          onValueChange={(num) => updateDpLine(line.key, { totalCost: num })}
                          placeholder="مثلاً 1,500,000"
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums font-bold"
                        />
                      </div>
                      <div className="md:col-span-1 flex justify-end">
                        <button
                          type="button"
                          disabled={dpLines.length <= 1}
                          onClick={() => removeDpLine(line.key)}
                          title="حذف ردیف"
                          className="w-9 h-9 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/70">
                      <div className="flex flex-wrap items-center gap-3">
                        <label className="inline-flex items-center gap-1.5 text-[11px] font-bold cursor-pointer">
                          <input
                            type="checkbox"
                            disabled={!effectiveWoId}
                            checked={line.consumeImmediately && Boolean(effectiveWoId)}
                            onChange={(e) => updateDpLine(line.key, { consumeImmediately: e.target.checked })}
                            className="accent-rose-600"
                          />
                          <span className={!effectiveWoId ? 'opacity-45' : 'text-cyan-700 dark:text-cyan-400'}>
                            مصرف فوری در دستور کار
                          </span>
                        </label>
                        {slice.workOrders.some((w) => w.status !== 'cancelled') && (
                          <select
                            value={line.workOrderId}
                            onChange={(e) =>
                              updateDpLine(line.key, {
                                workOrderId: e.target.value,
                                consumeImmediately: e.target.value ? line.consumeImmediately : Boolean(dpWorkOrderId) && line.consumeImmediately,
                              })
                            }
                            className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-[10.5px]"
                          >
                            <option value="">
                              {dpWorkOrderId ? 'ارث‌بری از دستور کار سربرگ' : 'بدون دستور کار اختصاصی'}
                            </option>
                            {slice.workOrders
                              .filter((w) => w.status !== 'cancelled')
                              .map((w) => (
                                <option key={w.id} value={w.id}>
                                  {toPersianDigits(w.workOrderNumber || w.id)} — {w.title}
                                </option>
                              ))}
                          </select>
                        )}
                      </div>
                      <span className="text-[10.5px] text-slate-500 tabular-nums">
                        {unitCostEst > 0 ? `نرخ واحد: ${formatWithCommas(unitCostEst)} ریال` : '—'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Adjustments & Grand Total Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 tabular-nums">
            <div>
              <label className="block text-[10.5px] font-bold text-slate-500 mb-1">کرایه حمل / مالیات / اضافات (ریال)</label>
              <RialInput
                value={dpExtraAmount}
                onValueChange={(num) => setDpExtraAmount(num)}
                placeholder="۰"
                className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[10.5px] font-bold text-slate-500 mb-1">تخفیف فاکتور (ریال)</label>
              <RialInput
                value={dpDiscountAmount}
                onValueChange={(num) => setDpDiscountAmount(num)}
                placeholder="۰"
                className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className={`rounded-xl border p-2.5 flex flex-col justify-center ${exceedsLimit ? 'border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30' : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'}`}>
              <div className="flex items-center justify-between text-[10.5px] text-slate-500">
                <span>جمع کل فاکتور</span>
                <span>ردیف‌ها: {formatWithCommas(dpSubtotal)}</span>
              </div>
              <div className={`text-sm font-black mt-0.5 ${exceedsLimit ? 'text-amber-700 dark:text-amber-300' : 'text-rose-600 dark:text-rose-400'}`}>
                {formatWithCommas(dpGrandTotal)} ریال
              </div>
            </div>
          </div>

          <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-2">
            <label className="flex items-center gap-2 cursor-pointer font-bold">
              <input
                type="checkbox"
                checked={dpSubmitForAccounting}
                onChange={(e) => setDpSubmitForAccounting(e.target.checked)}
                className="accent-rose-600"
              />
              <span>ارسال همزمان کل فاکتور به صف بررسی مالی حسابداری (تصویر فاکتور الزامی است)</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
              <div className="font-bold">تصویر فاکتور (یک‌بار برای کل فاکتور) {dpSubmitForAccounting && !exceedsLimit ? '*' : ''}</div>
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
            <label className="block font-bold mb-1">یادداشت فاکتور</label>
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
