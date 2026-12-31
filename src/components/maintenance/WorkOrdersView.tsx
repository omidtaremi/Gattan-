/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Package,
  Plus,
  Receipt,
  Trash2,
} from 'lucide-react';
import type {
  AppDatabase,
  MaintenancePurchaseSource,
  MaintenanceUrgency,
  MaintenanceWorkOrder,
  MaintenanceWorkOrderSource,
  MaintenanceWorkOrderStatus,
} from '../../types';
import {
  DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL,
  PURCHASE_SOURCE_LABELS,
  URGENCY_LABELS,
  WO_SOURCE_LABELS,
  WO_STATUS_LABELS,
  applyPartMovementToDatabase,
  calculateMinutesBetween,
  checkAssetWarranty,
  computeWorkOrderTotals,
  formatMinutesAsHoursFa,
  getPeriodMaintenanceSlice,
  recordDirectMaintenancePurchase,
} from '../../utils/maintenanceEngine';
import { createSimpleIdGenerator } from '../../utils/simpleId';
import { formatWithCommas, getTodayJalali, matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import {
  EmptyPeriodState,
  ErpButton,
  RowActions,
  StatusText,
  UNIFIED_FILTER_LABEL_CLASS,
  UNIFIED_FILTER_SELECT_CLASS,
  UnifiedFilterBar,
  UnifiedModal,
  UnifiedToolbar,
  type StatusTone,
} from '../ui/UnifiedErpUi';
import { SearchableSelect } from '../SearchableSelect';
import { RialInput } from '../ui/RialInput';
import { useErpFeedback } from '../ui/ToastContext';
import type { MaintenancePrintJob } from './MaintenancePrintViews';

interface WorkOrdersViewProps {
  db: AppDatabase;
  periodId: string;
  currentUser: any;
  isPeriodLocked: boolean;
  canApprove: boolean;
  canApproveManager?: boolean;
  selectedWorkOrderId?: string;
  onClearSelectedWorkOrder?: () => void;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onPrint: (job: MaintenancePrintJob) => void;
}

const WO_STATUS_TONE: Record<MaintenanceWorkOrderStatus, StatusTone> = {
  open: 'neutral',
  reviewing: 'info',
  waiting_parts: 'warning',
  in_progress: 'info',
  awaiting_approval: 'warning',
  closed: 'success',
  cancelled: 'danger',
};

interface QuickPurchaseDraftLine {
  key: string;
  sparePartId: string;
  quantity: string;
  totalCost: number;
  consumeImmediately: boolean;
}

const makeQpLine = (key: string, sparePartId = ''): QuickPurchaseDraftLine => ({
  key,
  sparePartId,
  quantity: '1',
  totalCost: 0,
  consumeImmediately: true,
});

export const WorkOrdersView: React.FC<WorkOrdersViewProps> = ({
  db,
  periodId,
  currentUser,
  isPeriodLocked,
  canApprove,
  selectedWorkOrderId,
  onClearSelectedWorkOrder,
  onUpdateDatabase,
  onPrint,
}) => {
  const toast = useErpFeedback();
  const slice = useMemo(() => getPeriodMaintenanceSlice(db, periodId), [db, periodId]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [activeWO, setActiveWO] = useState<MaintenanceWorkOrder | null>(null);

  // Create new WO modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newAssetId, setNewAssetId] = useState('');
  const [newSource, setNewSource] = useState<MaintenanceWorkOrderSource>('breakdown');
  const [newUrgency, setNewUrgency] = useState<MaintenanceUrgency>('urgent');
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newTechName, setNewTechName] = useState('');
  const [newVendorId, setNewVendorId] = useState('');

  // Add part inside detail modal
  const [partIdToAdd, setPartIdToAdd] = useState('');
  const [partQtyToAdd, setPartQtyToAdd] = useState('1');

  // Quick Direct Purchase & Consume modal inside WO (Header + Lines[])
  const [showQuickPurchase, setShowQuickPurchase] = useState(false);
  const [qpLines, setQpLines] = useState<QuickPurchaseDraftLine[]>([makeQpLine('qp-1')]);
  const [qpExtraAmount, setQpExtraAmount] = useState(0);
  const [qpDiscountAmount, setQpDiscountAmount] = useState(0);
  const [qpSource, setQpSource] = useState<MaintenancePurchaseSource>('petty_cash');
  const [qpVendorName, setQpVendorName] = useState('');
  const [qpInvoiceNo, setQpInvoiceNo] = useState('');
  const [qpInvoiceImg, setQpInvoiceImg] = useState('');
  const [qpPartImg, setQpPartImg] = useState('');
  const [qpSubmitAcc, setQpSubmitAcc] = useState(false);

  const actorName = currentUser?.fullName || currentUser?.name || currentUser?.username || 'فنی‌کار';

  useEffect(() => {
    if (!selectedWorkOrderId) return;
    const found = slice.workOrders.find((w) => w.id === selectedWorkOrderId);
    if (found) setActiveWO(found);
  }, [selectedWorkOrderId, slice.workOrders]);

  useEffect(() => {
    if (!activeWO) return;
    const latest = slice.workOrders.find((w) => w.id === activeWO.id);
    if (latest) setActiveWO(latest);
  }, [slice.workOrders]);

  const assetById = (id: string) => slice.assets.find((a) => a.id === id);
  const deptName = (id?: string) => slice.departments.find((d) => d.id === id)?.name || '—';

  const assetOptions = useMemo(
    () =>
      slice.assets.map((a) => ({
        value: a.id,
        label: a.name,
        subLabel: `${toPersianDigits(a.assetCode)} · ${deptName(a.departmentId)}`,
      })),
    [slice.assets, slice.departments]
  );

  const vendorOptions = useMemo(
    () => [
      { value: '', label: 'ندارد (تعمیر داخلی)' },
      ...slice.vendors.map((v) => ({
        value: v.id,
        label: v.name,
        subLabel: v.specialty,
      })),
    ],
    [slice.vendors]
  );

  const partOptions = useMemo(
    () =>
      slice.spareParts.map((p) => ({
        value: p.id,
        label: p.name,
        subLabel: `موجودی: ${toPersianDigits(p.currentStock)} ${p.unit} · ${formatWithCommas(p.unitCost)} ریال`,
      })),
    [slice.spareParts]
  );

  const filteredWOs = useMemo(() => {
    return [...slice.workOrders]
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .filter((w) => {
        if (statusFilter && w.status !== statusFilter) return false;
        if (search.trim()) {
          const asset = assetById(w.assetId);
          const hay = `${w.workOrderNumber || ''} ${w.title} ${asset?.name || ''} ${asset?.assetCode || ''} ${w.assignedTechnicianName || ''} ${w.vendorName || ''}`;
          if (!matchPersianString(hay, search)) return false;
        }
        return true;
      });
  }, [slice.workOrders, statusFilter, search]);

  const handleCreateWO = () => {
    if (isPeriodLocked || !newAssetId || !newTitle.trim()) {
      toast.warning('انتخاب تجهیز و عنوان دستور کار الزامی است.');
      return;
    }
    const allWOs = Array.isArray(db.maintenanceWorkOrders) ? [...db.maintenanceWorkOrders] : [];
    const woId = createSimpleIdGenerator(allWOs, 'mwo')();
    const woNum = `WO-${String(slice.workOrders.length + 1).padStart(3, '0')}`;
    const asset = assetById(newAssetId);
    const vendor = slice.vendors.find((v) => v.id === newVendorId);
    const nowIso = new Date().toISOString();

    const wo: MaintenanceWorkOrder = {
      id: woId,
      periodId,
      workOrderNumber: woNum,
      source: newSource,
      status: 'open',
      urgency: newUrgency,
      assetId: newAssetId,
      departmentId: asset?.departmentId,
      title: newTitle.trim(),
      problemDescription: newDesc.trim(),
      assignedTechnicianName: newTechName.trim() || undefined,
      vendorId: vendor?.id,
      vendorName: vendor?.name,
      scheduledDate: getTodayJalali(),
      consumedParts: [],
      partsCost: 0,
      laborCost: 0,
      vendorCost: 0,
      totalCost: 0,
      createdBy: actorName,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    onUpdateDatabase({
      ...db,
      maintenanceWorkOrders: [...allWOs, wo],
    });
    toast.success(`دستور کار ${woNum} ثبت شد.`);
    setShowCreateModal(false);
    setNewTitle('');
    setNewDesc('');
    setNewAssetId('');
    setNewVendorId('');
    setActiveWO(wo);
  };

  const patchActiveWO = (patch: Partial<MaintenanceWorkOrder>) => {
    if (!activeWO || isPeriodLocked) return;
    const merged: MaintenanceWorkOrder = {
      ...activeWO,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    const totals = computeWorkOrderTotals(merged);
    merged.partsCost = totals.partsCost;
    merged.laborCost = totals.laborCost;
    merged.vendorCost = totals.vendorCost;
    merged.totalCost = totals.totalCost;

    if (merged.startedAt && merged.completedAt) {
      merged.repairDurationMinutes = calculateMinutesBetween(merged.startedAt, merged.completedAt);
    }

    const nextWOs = (db.maintenanceWorkOrders || []).map((w) => (w.id === merged.id ? merged : w));
    let nextAssets = db.maintenanceAssets || [];
    if (patch.status === 'in_progress') {
      nextAssets = nextAssets.map((a) => (a.id === merged.assetId ? { ...a, status: 'in_repair' as const } : a));
    } else if (patch.status === 'closed') {
      nextAssets = nextAssets.map((a) => (a.id === merged.assetId ? { ...a, status: 'healthy' as const } : a));
    }

    setActiveWO(merged);
    onUpdateDatabase({
      ...db,
      maintenanceWorkOrders: nextWOs,
      maintenanceAssets: nextAssets,
    });
  };

  const handleConsumePart = () => {
    if (!activeWO || isPeriodLocked || !partIdToAdd) return;
    const qty = Number(partQtyToAdd);
    if (!qty || qty <= 0) {
      toast.warning('مقدار باید بزرگ‌تر از صفر باشد.');
      return;
    }
    try {
      const { updatedDb, movement, updatedPart } = applyPartMovementToDatabase(db, {
        periodId,
        sparePartId: partIdToAdd,
        type: 'work_order',
        quantity: qty,
        workOrderId: activeWO.id,
        date: getTodayJalali(),
        notes: `مصرف در دستور کار ${activeWO.workOrderNumber || activeWO.id}`,
        createdBy: actorName,
      });

      const newLine = {
        id: `ln-${Date.now()}`,
        sparePartId: updatedPart.id,
        partCode: updatedPart.code,
        partName: updatedPart.name,
        unit: updatedPart.unit,
        quantity: qty,
        unitCost: movement.unitCost,
        totalCost: movement.totalCost,
        movementId: movement.id,
      };
      const nextParts = [...activeWO.consumedParts, newLine];
      const totals = computeWorkOrderTotals({
        consumedParts: nextParts,
        laborCost: activeWO.laborCost,
        vendorCost: activeWO.vendorCost,
      });
      const nextWO: MaintenanceWorkOrder = {
        ...activeWO,
        consumedParts: nextParts,
        partsCost: totals.partsCost,
        totalCost: totals.totalCost,
        updatedAt: new Date().toISOString(),
      };
      const nextWOs = (updatedDb.maintenanceWorkOrders || []).map((w) => (w.id === nextWO.id ? nextWO : w));
      onUpdateDatabase({ ...updatedDb, maintenanceWorkOrders: nextWOs });
      setActiveWO(nextWO);
      setPartIdToAdd('');
      setPartQtyToAdd('1');
      toast.success(`«${updatedPart.name}» از موجودی کسر و در دستور کار ثبت شد.`);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در کسر قطعه یدکی.');
    }
  };

  const addQpLine = () => {
    const usedIds = new Set(qpLines.map((l) => l.sparePartId));
    const suggested = slice.spareParts.find((p) => !usedIds.has(p.id))?.id || '';
    setQpLines((prev) => [...prev, makeQpLine(`qp-${Date.now()}-${prev.length}`, suggested)]);
  };

  const updateQpLine = (key: string, patch: Partial<QuickPurchaseDraftLine>) => {
    setQpLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const removeQpLine = (key: string) => {
    setQpLines((prev) => (prev.length <= 1 ? prev : prev.filter((line) => line.key !== key)));
  };

  const qpSubtotal = qpLines.reduce((sum, l) => sum + Math.max(0, Math.round(l.totalCost || 0)), 0);
  const qpAdjustment = Math.round(qpExtraAmount || 0) - Math.round(qpDiscountAmount || 0);
  const qpGrandTotal = Math.max(0, qpSubtotal + qpAdjustment);
  const qpExceedsLimit = qpGrandTotal > DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL;

  const handleQuickDirectPurchase = () => {
    if (!activeWO || isPeriodLocked) return;
    if (qpLines.length === 0 || qpLines.some((l) => !l.sparePartId)) {
      toast.warning('انتخاب قطعه یدکی برای تمام ردیف‌ها الزامی است.');
      return;
    }
    try {
      const res = recordDirectMaintenancePurchase(db, {
        periodId,
        items: qpLines.map((l) => ({
          sparePartId: l.sparePartId,
          quantity: Number(l.quantity),
          totalCost: Math.round(l.totalCost || 0),
          workOrderId: activeWO.id,
          consumeImmediately: l.consumeImmediately,
        })),
        adjustmentAmount: qpAdjustment,
        purchaseSource: qpSource,
        vendorName: qpVendorName,
        invoiceNo: qpInvoiceNo,
        invoiceDate: getTodayJalali(),
        invoiceImageUrl: qpInvoiceImg,
        partPhotoUrl: qpPartImg,
        workOrderId: activeWO.id,
        submitForAccounting: qpSubmitAcc,
        requestedBy: actorName,
      });
      onUpdateDatabase(res.updatedDb);
      if (res.updatedWorkOrder) setActiveWO(res.updatedWorkOrder);
      if (res.requiresManagerApproval) {
        toast.warning('جمع کل فاکتور از سقف مجاز خرید اضطراری بیشتر است و برای تأیید مدیر ثبت شد.');
      } else {
        toast.success(
          `فاکتور (${toPersianDigits(res.inboundMovements.length)} ردیف) ثبت شد؛ ${toPersianDigits(res.outboundMovements.length)} ردیف در همین دستور کار مصرف گردید.`
        );
      }
      setShowQuickPurchase(false);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ثبت خرید مستقیم و مصرف فوری.');
    }
  };

  const handleSupervisorApprove = () => {
    if (!activeWO || isPeriodLocked || !canApprove) return;
    patchActiveWO({
      approvedBySupervisor: true,
      supervisorApprovedBy: actorName,
      supervisorApprovedAt: getTodayJalali(),
      status: 'closed',
      completedAt: activeWO.completedAt || new Date().toISOString(),
    });
    toast.success('دستور کار توسط سرپرست تأیید و بسته شد (بدون صدور خودکار سند حسابداری).');
  };

  const readPhoto = (file: File | null, onDone: (val: string) => void) => {
    if (!file || isPeriodLocked) return;
    if (file.size > 1.5 * 1024 * 1024) {
      toast.warning('حجم تصویر نباید بیشتر از ۱.۵ مگابایت باشد.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => onDone(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const handleDeleteWO = async (wo: MaintenanceWorkOrder) => {
    if (isPeriodLocked) return;
    const ok = await toast.confirm({
      title: 'حذف دستور کار',
      message: `آیا دستور کار «${wo.workOrderNumber || wo.id}» حذف شود؟`,
      confirmLabel: 'حذف',
      cancelLabel: 'انصراف',
      variant: 'danger',
    });
    if (!ok) return;
    onUpdateDatabase({
      ...db,
      maintenanceWorkOrders: (db.maintenanceWorkOrders || []).filter((w) => w.id !== wo.id),
    });
    if (activeWO?.id === wo.id) setActiveWO(null);
    toast.success('دستور کار حذف شد.');
  };

  return (
    <div className="space-y-4">
      <UnifiedToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="جستجوی شماره، تجهیز، تکنسین یا پیمانکار..."
        hasActiveFilters={Boolean(search || statusFilter)}
        onClearFilters={() => {
          setSearch('');
          setStatusFilter('');
        }}
        onAdd={!isPeriodLocked ? () => setShowCreateModal(true) : undefined}
        addLabel="دستور کار جدید"
      />

      <UnifiedFilterBar columnsClass="grid-cols-1 sm:grid-cols-2">
        <div>
          <label className={UNIFIED_FILTER_LABEL_CLASS}>وضعیت دستور کار</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={UNIFIED_FILTER_SELECT_CLASS}
          >
            <option value="">همه وضعیت‌ها</option>
            {(Object.keys(WO_STATUS_LABELS) as MaintenanceWorkOrderStatus[]).map((st) => (
              <option key={st} value={st}>{WO_STATUS_LABELS[st]}</option>
            ))}
          </select>
        </div>
      </UnifiedFilterBar>

      {filteredWOs.length === 0 ? (
        <EmptyPeriodState
          icon={ClipboardList}
          title="دستور کاری در این دوره ثبت نشده است"
          description="می‌توانید یک دستور کار جدید ایجاد کنید یا درخواست‌های خرابی را به دستور کار تبدیل نمایید."
          onAdd={!isPeriodLocked ? () => setShowCreateModal(true) : undefined}
          addLabel="دستور کار جدید"
        />
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 text-slate-600 dark:text-slate-400">
                  <th className="py-3 px-3 font-bold">شماره</th>
                  <th className="py-3 px-3 font-bold">عنوان / تجهیز</th>
                  <th className="py-3 px-3 font-bold">نوع</th>
                  <th className="py-3 px-3 font-bold">وضعیت</th>
                  <th className="py-3 px-3 font-bold">مسئول</th>
                  <th className="py-3 px-3 font-bold">هزینه کل (ریال)</th>
                  <th className="py-3 px-3 font-bold text-left">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredWOs.map((wo) => {
                  const asset = assetById(wo.assetId);
                  return (
                    <tr
                      key={wo.id}
                      onClick={() => setActiveWO(wo)}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 cursor-pointer"
                    >
                      <td className="py-3 px-3 font-black tabular-nums whitespace-nowrap">
                        {toPersianDigits(wo.workOrderNumber || wo.id)}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-bold text-slate-900 dark:text-slate-100">{wo.title}</div>
                        <div className="text-[11px] text-slate-500">{asset?.name || '—'} · {deptName(wo.departmentId || asset?.departmentId)}</div>
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300">{WO_SOURCE_LABELS[wo.source]}</td>
                      <td className="py-3 px-3">
                        <StatusText tone={WO_STATUS_TONE[wo.status]}>{WO_STATUS_LABELS[wo.status]}</StatusText>
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300">{wo.assignedTechnicianName || wo.vendorName || '—'}</td>
                      <td className="py-3 px-3 tabular-nums font-bold">{formatWithCommas(wo.totalCost)}</td>
                      <td className="py-3 px-3 text-left" onClick={(e) => e.stopPropagation()}>
                        <RowActions
                          onDetails={() => setActiveWO(wo)}
                          onPrint={() => onPrint({ type: 'work_order', workOrder: wo })}
                          onDelete={!isPeriodLocked ? () => handleDeleteWO(wo) : undefined}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create WO Modal */}
      <UnifiedModal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="ثبت دستور کار جدید"
        icon={ClipboardList}
        maxWidth="lg"
        onSave={handleCreateWO}
        saveLabel="ایجاد دستور کار"
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block font-bold mb-1">تجهیز *</label>
            <SearchableSelect
              options={assetOptions}
              value={newAssetId}
              onChange={setNewAssetId}
              placeholder="انتخاب تجهیز..."
              searchPlaceholder="جستجوی نام یا کد اموال..."
            />
          </div>
          {newAssetId && checkAssetWarranty(assetById(newAssetId)).isActive && (
            <div className="p-2.5 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-center gap-2 text-[11px]">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>تجهیز دارای گارانتی معتبر است — هماهنگی با نمایندگی توصیه می‌شود.</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold mb-1">منبع</label>
              <select value={newSource} onChange={(e) => setNewSource(e.target.value as MaintenanceWorkOrderSource)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                {Object.entries(WO_SOURCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">فوریت</label>
              <select value={newUrgency} onChange={(e) => setNewUrgency(e.target.value as MaintenanceUrgency)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                {Object.entries(URGENCY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="block font-bold mb-1">عنوان دستور کار *</label>
            <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
          <div>
            <label className="block font-bold mb-1">شرح ایراد / کار</label>
            <textarea rows={2} value={newDesc} onChange={(e) => setNewDesc(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-bold mb-1">تکنسین داخلی</label>
              <input value={newTechName} onChange={(e) => setNewTechName(e.target.value)} placeholder="نام مسئول نت" className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div>
              <label className="block font-bold mb-1">پیمانکار بیرونی</label>
              <SearchableSelect
                options={vendorOptions}
                value={newVendorId}
                onChange={setNewVendorId}
                placeholder="انتخاب پیمانکار..."
                searchPlaceholder="جستجوی نام یا تخصص..."
              />
            </div>
          </div>
        </div>
      </UnifiedModal>

      {/* Work Order Detail Modal */}
      {activeWO && (() => {
        const asset = assetById(activeWO.assetId);
        const warranty = checkAssetWarranty(asset);
        return (
          <UnifiedModal
            open={Boolean(activeWO)}
            onClose={() => {
              setActiveWO(null);
              onClearSelectedWorkOrder?.();
            }}
            title={`${toPersianDigits(activeWO.workOrderNumber || activeWO.id)} — ${activeWO.title}`}
            subtitle={`${asset?.name || '—'} · ${WO_SOURCE_LABELS[activeWO.source]} · ${URGENCY_LABELS[activeWO.urgency]}`}
            icon={ClipboardList}
            maxWidth="3xl"
            footer={
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <div className="text-[11px] text-slate-500">
                  {activeWO.approvedBySupervisor
                    ? `تأیید نهایی شده توسط ${activeWO.supervisorApprovedBy} (${toPersianDigits(activeWO.supervisorApprovedAt || '')})`
                    : 'بستن دستور کار هیچ سند حسابداری قطعی به‌صورت خودکار صادر نمی‌کند.'}
                </div>
                <div className="flex items-center gap-2">
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    onClick={() => onPrint({ type: 'work_order', workOrder: activeWO })}
                  >
                    چاپ برگه
                  </ErpButton>
                  {canApprove && !isPeriodLocked && !activeWO.approvedBySupervisor && (
                    <ErpButton
                      variant="primary"
                      size="sm"
                      icon={<CheckCircle2 className="w-4 h-4" />}
                      onClick={handleSupervisorApprove}
                    >
                      تأیید نهایی سرپرست و بستن
                    </ErpButton>
                  )}
                </div>
              </div>
            }
          >
            <div className="space-y-4 text-xs">
              {warranty.isActive && (
                <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>تجهیز دارای گارانتی معتبر است (تا {toPersianDigits(warranty.warrantyEndDate || '')}).</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-bold text-slate-500 mb-1">وضعیت دستور کار</label>
                  <select
                    disabled={isPeriodLocked}
                    value={activeWO.status}
                    onChange={(e) => patchActiveWO({ status: e.target.value as MaintenanceWorkOrderStatus })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-bold"
                  >
                    {(Object.keys(WO_STATUS_LABELS) as MaintenanceWorkOrderStatus[]).map((st) => (
                      <option key={st} value={st}>{WO_STATUS_LABELS[st]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-500 mb-1">تکنسین مسئول</label>
                  <input
                    disabled={isPeriodLocked}
                    value={activeWO.assignedTechnicianName || ''}
                    onChange={(e) => patchActiveWO({ assignedTechnicianName: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-500 mb-1">پیمانکار بیرونی</label>
                  <SearchableSelect
                    disabled={isPeriodLocked}
                    options={vendorOptions}
                    value={activeWO.vendorId || ''}
                    onChange={(val) => {
                      const v = slice.vendors.find((x) => x.id === val);
                      patchActiveWO({ vendorId: v?.id || undefined, vendorName: v?.name || undefined });
                    }}
                    placeholder="تعمیر داخلی"
                    searchPlaceholder="جستجوی پیمانکار..."
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-500 mb-1">گزارش اقدامات انجام‌شده</label>
                <textarea
                  disabled={isPeriodLocked}
                  rows={3}
                  value={activeWO.actionTaken || ''}
                  onChange={(e) => patchActiveWO({ actionTaken: e.target.value })}
                  placeholder="اقدامات فنی، تعویض قطعات و نتیجه تست را بنویسید..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              {Array.isArray(activeWO.checklistItems) && activeWO.checklistItems.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="font-black">چک‌لیست نگهداری پیشگیرانه</div>
                  {activeWO.checklistItems.map((it) => (
                    <label key={it.id} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={isPeriodLocked}
                        checked={it.checked}
                        onChange={(e) => {
                          const next = (activeWO.checklistItems || []).map((x) =>
                            x.id === it.id ? { ...x, checked: e.target.checked } : x
                          );
                          patchActiveWO({ checklistItems: next });
                        }}
                        className="accent-rose-600"
                      />
                      <span className={it.checked ? 'line-through text-slate-400' : ''}>{it.title}</span>
                    </label>
                  ))}
                </div>
              )}

              {/* Spare Parts Consumption + Quick Direct Purchase */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-black flex items-center gap-1.5">
                    <Package className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                    قطعات یدکی مصرف‌شده
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums font-bold text-slate-600 dark:text-slate-300">
                      جمع قطعات: {formatWithCommas(activeWO.partsCost)} ریال
                    </span>
                    {!isPeriodLocked && slice.spareParts.length > 0 && (
                      <ErpButton
                        variant="secondary"
                        size="sm"
                        icon={<Receipt className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />}
                        onClick={() => {
                          setQpLines([makeQpLine(`qp-${Date.now()}`, slice.spareParts[0]?.id || '')]);
                          setQpExtraAmount(0);
                          setQpDiscountAmount(0);
                          setQpSource('petty_cash');
                          setQpVendorName('');
                          setQpInvoiceNo('');
                          setQpInvoiceImg('');
                          setQpPartImg('');
                          setQpSubmitAcc(false);
                          setShowQuickPurchase(true);
                        }}
                      >
                        خرید مستقیم و مصرف فوری
                      </ErpButton>
                    )}
                  </div>
                </div>

                {!isPeriodLocked && (
                  <div className="flex flex-wrap gap-2 items-center">
                    <div className="flex-1 min-w-[200px]">
                      <SearchableSelect
                        options={partOptions}
                        value={partIdToAdd}
                        onChange={setPartIdToAdd}
                        placeholder="انتخاب قطعه از انبار نت..."
                        searchPlaceholder="جستجوی قطعه..."
                      />
                    </div>
                    <input
                      type="number"
                      min="0.1"
                      step="any"
                      value={partQtyToAdd}
                      onChange={(e) => setPartQtyToAdd(e.target.value)}
                      className="w-24 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                    />
                    <ErpButton variant="primary" size="sm" onClick={handleConsumePart}>
                      ثبت مصرف
                    </ErpButton>
                  </div>
                )}

                {activeWO.consumedParts.length > 0 && (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {activeWO.consumedParts.map((line) => (
                      <div key={line.id} className="flex items-center justify-between py-1.5 text-[11px] tabular-nums">
                        <span>{line.partName} ({toPersianDigits(line.quantity)} {line.unit})</span>
                        <span className="font-bold">{formatWithCommas(line.totalCost)} ریال</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Times & Costs */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
                <div>
                  <label className="block font-bold text-slate-500 mb-1">مدت توقف (دقیقه)</label>
                  <input
                    type="number"
                    min="0"
                    disabled={isPeriodLocked}
                    value={activeWO.downtimeMinutes || 0}
                    onChange={(e) => patchActiveWO({ downtimeMinutes: Math.max(0, Number(e.target.value) || 0) })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-500 mb-1">دستمزد داخلی (ریال)</label>
                  <RialInput
                    disabled={isPeriodLocked}
                    value={activeWO.laborCost || 0}
                    onValueChange={(num) => patchActiveWO({ laborCost: num })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-500 mb-1">هزینه پیمانکار (ریال)</label>
                  <RialInput
                    disabled={isPeriodLocked}
                    value={activeWO.vendorCost || 0}
                    onValueChange={(num) => patchActiveWO({ vendorCost: num })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div className="bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 flex flex-col justify-center">
                  <span className="text-[10px] text-slate-500">جمع کل هزینه</span>
                  <span className="text-sm font-black text-rose-600 dark:text-rose-400">
                    {formatWithCommas(activeWO.totalCost)} ریال
                  </span>
                </div>
              </div>

              <div className="text-[11px] text-slate-500 tabular-nums">
                مدت تعمیر محاسبه‌شده: {toPersianDigits(formatMinutesAsHoursFa(activeWO.repairDurationMinutes))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="font-bold text-[11px]">عکس قبل از تعمیر</div>
                  {!isPeriodLocked && (
                    <input type="file" accept="image/*" onChange={(e) => readPhoto(e.target.files?.[0] || null, (url) => patchActiveWO({ beforePhotoUrl: url }))} className="text-[10.5px]" />
                  )}
                  {activeWO.beforePhotoUrl && <img src={activeWO.beforePhotoUrl} alt="قبل" className="h-28 w-full object-cover rounded-lg" />}
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="font-bold text-[11px]">عکس بعد از تعمیر</div>
                  {!isPeriodLocked && (
                    <input type="file" accept="image/*" onChange={(e) => readPhoto(e.target.files?.[0] || null, (url) => patchActiveWO({ afterPhotoUrl: url }))} className="text-[10.5px]" />
                  )}
                  {activeWO.afterPhotoUrl && <img src={activeWO.afterPhotoUrl} alt="بعد" className="h-28 w-full object-cover rounded-lg" />}
                </div>
              </div>
            </div>
          </UnifiedModal>
        );
      })()}

      {/* Quick Direct Purchase & Consume Modal (Header + Multi-Line Items) */}
      <UnifiedModal
        open={showQuickPurchase}
        onClose={() => setShowQuickPurchase(false)}
        title="خرید مستقیم و مصرف فوری در همین دستور کار"
        subtitle={`پشتیبانی از فاکتور چندردیفی · سقف اضطراری کل فاکتور: ${formatWithCommas(DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL)} ریال`}
        icon={Receipt}
        maxWidth="3xl"
        onSave={handleQuickDirectPurchase}
        saveLabel={qpExceedsLimit ? 'ثبت و ارسال برای تأیید مدیر' : 'ثبت فاکتور خرید و مصرف'}
      >
        <div className="space-y-3.5 text-xs">
          {qpExceedsLimit && (
            <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                جمع کل فاکتور ({formatWithCommas(qpGrandTotal)} ریال) از سقف مجاز خرید اضطراری بیشتر است و بدون ثبت گردش انبار برای تأیید مدیر ارسال می‌شود.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40">
            <div>
              <label className="block font-bold mb-1">منبع خرید</label>
              <select value={qpSource} onChange={(e) => setQpSource(e.target.value as MaintenancePurchaseSource)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-bold">
                <option value="petty_cash">{PURCHASE_SOURCE_LABELS.petty_cash}</option>
                <option value="personal_reimbursement">{PURCHASE_SOURCE_LABELS.personal_reimbursement}</option>
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">نام فروشگاه</label>
              <input value={qpVendorName} onChange={(e) => setQpVendorName(e.target.value)} placeholder="فروشگاه / تأمین‌کننده" className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
            <div>
              <label className="block font-bold mb-1">شماره فاکتور</label>
              <input value={qpInvoiceNo} onChange={(e) => setQpInvoiceNo(e.target.value)} placeholder="شماره فاکتور" className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-black text-slate-800 dark:text-slate-100">
                ردیف‌های قطعات فاکتور ({toPersianDigits(qpLines.length)} قلم)
              </span>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={addQpLine}
              >
                افزودن ردیف قطعه
              </ErpButton>
            </div>

            {qpLines.map((line, idx) => {
              const qtyNum = Number(line.quantity || 0);
              const unitCostEst = qtyNum > 0 && line.totalCost > 0 ? Math.round(line.totalCost / qtyNum) : 0;
              const selectedPart = slice.spareParts.find((p) => p.id === line.sparePartId);
              return (
                <div key={line.key} className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
                    <div className="md:col-span-5">
                      <label className="block text-[10.5px] font-bold text-slate-500 mb-1">
                        ردیف {toPersianDigits(idx + 1)} — قطعه یدکی *
                      </label>
                      <SearchableSelect
                        options={partOptions}
                        value={line.sparePartId}
                        onChange={(val) => updateQpLine(line.key, { sparePartId: val })}
                        placeholder="انتخاب قطعه..."
                        searchPlaceholder="جستجوی قطعه..."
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
                        onChange={(e) => updateQpLine(line.key, { quantity: e.target.value })}
                        className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
                      />
                    </div>
                    <div className="md:col-span-4">
                      <label className="block text-[10.5px] font-bold text-slate-500 mb-1">مبلغ کل ردیف (ریال) *</label>
                      <RialInput
                        value={line.totalCost}
                        onValueChange={(num) => updateQpLine(line.key, { totalCost: num })}
                        className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums font-bold"
                      />
                    </div>
                    <div className="md:col-span-1 flex justify-end">
                      <button
                        type="button"
                        disabled={qpLines.length <= 1}
                        onClick={() => removeQpLine(line.key)}
                        title="حذف ردیف"
                        className="w-9 h-9 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/70">
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-bold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={line.consumeImmediately}
                        onChange={(e) => updateQpLine(line.key, { consumeImmediately: e.target.checked })}
                        className="accent-rose-600"
                      />
                      <span className={line.consumeImmediately ? 'text-cyan-700 dark:text-cyan-400' : 'text-slate-500'}>
                        مصرف فوری در همین دستور کار (اگر تیک برداشته شود، در موجودی انبار نت می‌ماند)
                      </span>
                    </label>
                    <span className="text-[10.5px] text-slate-500 tabular-nums">
                      {unitCostEst > 0 ? `نرخ واحد: ${formatWithCommas(unitCostEst)} ریال` : '—'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 tabular-nums">
            <div>
              <label className="block text-[10.5px] font-bold text-slate-500 mb-1">کرایه حمل / مالیات (ریال)</label>
              <RialInput
                value={qpExtraAmount}
                onValueChange={(num) => setQpExtraAmount(num)}
                placeholder="۰"
                className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[10.5px] font-bold text-slate-500 mb-1">تخفیف فاکتور (ریال)</label>
              <RialInput
                value={qpDiscountAmount}
                onValueChange={(num) => setQpDiscountAmount(num)}
                placeholder="۰"
                className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className={`rounded-xl border p-2.5 flex flex-col justify-center ${qpExceedsLimit ? 'border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30' : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'}`}>
              <div className="flex items-center justify-between text-[10.5px] text-slate-500">
                <span>جمع کل فاکتور</span>
                <span>ردیف‌ها: {formatWithCommas(qpSubtotal)}</span>
              </div>
              <div className={`text-sm font-black mt-0.5 ${qpExceedsLimit ? 'text-amber-700 dark:text-amber-300' : 'text-rose-600 dark:text-rose-400'}`}>
                {formatWithCommas(qpGrandTotal)} ریال
              </div>
            </div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer font-bold">
            <input type="checkbox" checked={qpSubmitAcc} onChange={(e) => setQpSubmitAcc(e.target.checked)} className="accent-rose-600" />
            <span>ارسال همزمان کل فاکتور به صف بررسی حسابداری (نیازمند تصویر فاکتور)</span>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 space-y-1.5">
              <div className="font-bold">تصویر فاکتور (یک‌بار برای کل فاکتور) {qpSubmitAcc && !qpExceedsLimit ? '*' : ''}</div>
              <input type="file" accept="image/*" onChange={(e) => readPhoto(e.target.files?.[0] || null, setQpInvoiceImg)} className="text-[10.5px]" />
              {qpInvoiceImg && <img src={qpInvoiceImg} alt="فاکتور" className="h-20 w-full object-cover rounded-lg" />}
            </div>
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 space-y-1.5">
              <div className="font-bold">تصویر قطعه / داغی</div>
              <input type="file" accept="image/*" onChange={(e) => readPhoto(e.target.files?.[0] || null, setQpPartImg)} className="text-[10.5px]" />
              {qpPartImg && <img src={qpPartImg} alt="قطعه" className="h-20 w-full object-cover rounded-lg" />}
            </div>
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};
