/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Package,
  Plus,
  Printer,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppDatabase,
  MaintenanceUrgency,
  MaintenanceWorkOrder,
  MaintenanceWorkOrderSource,
  MaintenanceWorkOrderStatus,
} from '../../types';
import {
  URGENCY_LABELS,
  WO_SOURCE_LABELS,
  WO_STATUS_LABELS,
  applyPartMovementToDatabase,
  calculateMinutesBetween,
  checkAssetWarranty,
  computeWorkOrderTotals,
  formatMinutesAsHoursFa,
  getPeriodMaintenanceSlice,
} from '../../utils/maintenanceEngine';
import { createSimpleIdGenerator } from '../../utils/simpleId';
import { formatWithCommas, getTodayJalali, matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import { useErpFeedback } from '../ui/ToastContext';
import type { MaintenancePrintJob } from './MaintenancePrintViews';

interface WorkOrdersViewProps {
  db: AppDatabase;
  periodId: string;
  currentUser: any;
  isPeriodLocked: boolean;
  canApprove: boolean;
  selectedWorkOrderId?: string;
  onClearSelectedWorkOrder?: () => void;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onPrint: (job: MaintenancePrintJob) => void;
}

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

  useEffect(() => {
    if (!selectedWorkOrderId) return;
    const found = slice.workOrders.find((w) => w.id === selectedWorkOrderId);
    if (found) setActiveWO(found);
  }, [selectedWorkOrderId, slice.workOrders]);

  // Keep activeWO fresh after db update
  useEffect(() => {
    if (!activeWO) return;
    const latest = slice.workOrders.find((w) => w.id === activeWO.id);
    if (latest) setActiveWO(latest);
  }, [slice.workOrders]);

  const assetById = (id: string) => slice.assets.find((a) => a.id === id);
  const deptName = (id?: string) => slice.departments.find((d) => d.id === id)?.name || '—';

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

  const handleCreateWO = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPeriodLocked || !newAssetId || !newTitle.trim()) return;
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
      createdBy: currentUser?.fullName || currentUser?.username,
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
        createdBy: currentUser?.fullName || currentUser?.username,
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

  const handleSupervisorApprove = () => {
    if (!activeWO || isPeriodLocked || !canApprove) return;
    patchActiveWO({
      approvedBySupervisor: true,
      supervisorApprovedBy: currentUser?.fullName || currentUser?.name || currentUser?.username,
      supervisorApprovedAt: getTodayJalali(),
      status: 'closed',
      completedAt: activeWO.completedAt || new Date().toISOString(),
    });
    toast.success('دستور کار توسط سرپرست تأیید و بسته شد.');
  };

  const handlePhotoUpload = (field: 'beforePhotoUrl' | 'afterPhotoUrl', file: File | null) => {
    if (!file || isPeriodLocked) return;
    if (file.size > 1.5 * 1024 * 1024) {
      toast.warning('حجم تصویر نباید بیشتر از ۱.۵ مگابایت باشد.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => patchActiveWO({ [field]: String(reader.result || '') });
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
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="h-4 w-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجوی شماره، تجهیز یا تکنسین..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
          >
            <option value="">همه وضعیت‌ها</option>
            {(Object.keys(WO_STATUS_LABELS) as MaintenanceWorkOrderStatus[]).map((st) => (
              <option key={st} value={st}>{WO_STATUS_LABELS[st]}</option>
            ))}
          </select>
        </div>
        <button
          type="button"
          disabled={isPeriodLocked}
          onClick={() => setShowCreateModal(true)}
          className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          <span>دستور کار جدید</span>
        </button>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead>
              <tr className="border-b border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/50 text-slate-600 dark:text-zinc-400">
                <th className="py-3 px-3 font-bold">شماره</th>
                <th className="py-3 px-3 font-bold">عنوان / تجهیز</th>
                <th className="py-3 px-3 font-bold">نوع</th>
                <th className="py-3 px-3 font-bold">وضعیت</th>
                <th className="py-3 px-3 font-bold">مسئول</th>
                <th className="py-3 px-3 font-bold">هزینه کل (ریال)</th>
                <th className="py-3 px-3 font-bold text-left">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
              {filteredWOs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500">دستور کاری در این دوره ثبت نشده است.</td>
                </tr>
              ) : filteredWOs.map((wo) => {
                const asset = assetById(wo.assetId);
                return (
                  <tr
                    key={wo.id}
                    onClick={() => setActiveWO(wo)}
                    className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/40 cursor-pointer"
                  >
                    <td className="py-3 px-3 font-black tabular-nums whitespace-nowrap">
                      {toPersianDigits(wo.workOrderNumber || wo.id)}
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-bold text-slate-900 dark:text-zinc-100">{wo.title}</div>
                      <div className="text-[11px] text-slate-500">{asset?.name || '—'} · {deptName(wo.departmentId || asset?.departmentId)}</div>
                    </td>
                    <td className="py-3 px-3 text-slate-600 dark:text-zinc-300">{WO_SOURCE_LABELS[wo.source]}</td>
                    <td className="py-3 px-3 font-bold">
                      <span className={
                        wo.status === 'closed'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : wo.status === 'waiting_parts'
                            ? 'text-amber-700 dark:text-amber-400'
                            : wo.status === 'awaiting_approval'
                              ? 'text-sky-700 dark:text-sky-400'
                              : 'text-slate-700 dark:text-zinc-200'
                      }>
                        {WO_STATUS_LABELS[wo.status]}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-slate-600 dark:text-zinc-300">{wo.assignedTechnicianName || wo.vendorName || '—'}</td>
                    <td className="py-3 px-3 tabular-nums font-bold">{formatWithCommas(wo.totalCost)}</td>
                    <td className="py-3 px-3" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => onPrint({ type: 'work_order', workOrder: wo })}
                          className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300 cursor-pointer"
                          title="چاپ برگه دستور کار"
                        >
                          <Printer className="h-4 w-4" />
                        </button>
                        {!isPeriodLocked && (
                          <button
                            type="button"
                            onClick={() => handleDeleteWO(wo)}
                            className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 cursor-pointer"
                            title="حذف"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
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

      {/* Create WO Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleCreateWO} className="w-full max-w-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-zinc-800">
              <h3 className="text-sm font-black">ثبت دستور کار جدید</h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="text-slate-400 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold mb-1">تجهیز *</label>
                <select required value={newAssetId} onChange={(e) => setNewAssetId(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                  <option value="">انتخاب کنید...</option>
                  {slice.assets.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.assetCode})</option>)}
                </select>
              </div>
              {newAssetId && checkAssetWarranty(assetById(newAssetId)).isActive && (
                <div className="p-2.5 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-center gap-2 text-[11px]">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>تجهیز دارای گارانتی معتبر است — هماهنگی با نمایندگی توصیه می‌شود.</span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold mb-1">منبع</label>
                  <select value={newSource} onChange={(e) => setNewSource(e.target.value as MaintenanceWorkOrderSource)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                    {Object.entries(WO_SOURCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-bold mb-1">فوریت</label>
                  <select value={newUrgency} onChange={(e) => setNewUrgency(e.target.value as MaintenanceUrgency)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                    {Object.entries(URGENCY_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-bold mb-1">عنوان دستور کار *</label>
                <input required value={newTitle} onChange={(e) => setNewTitle(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
              <div>
                <label className="block font-bold mb-1">شرح ایراد / کار</label>
                <textarea rows={2} value={newDesc} onChange={(e) => setNewDesc(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold mb-1">تکنسین داخلی</label>
                  <input value={newTechName} onChange={(e) => setNewTechName(e.target.value)} placeholder="نام مسئول نت" className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
                </div>
                <div>
                  <label className="block font-bold mb-1">پیمانکار بیرونی</label>
                  <select value={newVendorId} onChange={(e) => setNewVendorId(e.target.value)} className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                    <option value="">ندارد</option>
                    {slice.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select>
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-200 dark:border-zinc-800">
              <button type="button" onClick={() => setShowCreateModal(false)} className="px-4 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 text-xs font-bold cursor-pointer">انصراف</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer">ایجاد دستور کار</button>
            </div>
          </form>
        </div>
      )}

      {/* Work Order Detail Modal */}
      {activeWO && (() => {
        const asset = assetById(activeWO.assetId);
        const warranty = checkAssetWarranty(asset);
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <div className="w-full max-w-3xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-zinc-100">
                    {toPersianDigits(activeWO.workOrderNumber || activeWO.id)} — {activeWO.title}
                  </h3>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {asset?.name || '—'} · {WO_SOURCE_LABELS[activeWO.source]} · {URGENCY_LABELS[activeWO.urgency]}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onPrint({ type: 'work_order', workOrder: activeWO })}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-zinc-700 text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    <span>چاپ</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveWO(null);
                      onClearSelectedWorkOrder?.();
                    }}
                    className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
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
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 font-bold"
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
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-500 mb-1">پیمانکار بیرونی</label>
                    <select
                      disabled={isPeriodLocked}
                      value={activeWO.vendorId || ''}
                      onChange={(e) => {
                        const v = slice.vendors.find((x) => x.id === e.target.value);
                        patchActiveWO({ vendorId: v?.id || undefined, vendorName: v?.name || undefined });
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    >
                      <option value="">ندارد (تعمیر داخلی)</option>
                      {slice.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                    </select>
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
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </div>

                {/* Checklist if PM WO */}
                {Array.isArray(activeWO.checklistItems) && activeWO.checklistItems.length > 0 && (
                  <div className="border border-slate-200 dark:border-zinc-800 rounded-xl p-3 space-y-2">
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
                          className="accent-emerald-600"
                        />
                        <span className={it.checked ? 'line-through text-slate-400' : ''}>{it.title}</span>
                      </label>
                    ))}
                  </div>
                )}

                {/* Spare Parts Consumption */}
                <div className="border border-slate-200 dark:border-zinc-800 rounded-xl p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-black flex items-center gap-1.5">
                      <Package className="h-4 w-4 text-emerald-600" />
                      قطعات یدکی مصرف‌شده (کسر خودکار از موجودی دوره)
                    </span>
                    <span className="tabular-nums font-bold text-slate-600 dark:text-zinc-300">
                      جمع قطعات: {formatWithCommas(activeWO.partsCost)} ریال
                    </span>
                  </div>

                  {!isPeriodLocked && (
                    <div className="flex flex-wrap gap-2">
                      <select
                        value={partIdToAdd}
                        onChange={(e) => setPartIdToAdd(e.target.value)}
                        className="flex-1 min-w-[180px] px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                      >
                        <option value="">انتخاب قطعه یدکی...</option>
                        {slice.spareParts.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} — موجودی: {p.currentStock} {p.unit} ({formatWithCommas(p.unitCost)} ریال)
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min="0.1"
                        step="any"
                        value={partQtyToAdd}
                        onChange={(e) => setPartQtyToAdd(e.target.value)}
                        className="w-24 px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={handleConsumePart}
                        className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer"
                      >
                        ثبت مصرف
                      </button>
                    </div>
                  )}

                  {activeWO.consumedParts.length > 0 && (
                    <div className="divide-y divide-slate-100 dark:divide-zinc-800">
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
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-500 mb-1">دستمزد داخلی (ریال)</label>
                    <input
                      type="number"
                      min="0"
                      disabled={isPeriodLocked}
                      value={activeWO.laborCost || 0}
                      onChange={(e) => patchActiveWO({ laborCost: Math.max(0, Number(e.target.value) || 0) })}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-500 mb-1">هزینه پیمانکار (ریال)</label>
                    <input
                      type="number"
                      min="0"
                      disabled={isPeriodLocked}
                      value={activeWO.vendorCost || 0}
                      onChange={(e) => patchActiveWO({ vendorCost: Math.max(0, Number(e.target.value) || 0) })}
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                  </div>
                  <div className="bg-slate-50 dark:bg-zinc-950/60 border border-slate-200 dark:border-zinc-800 rounded-lg p-2 flex flex-col justify-center">
                    <span className="text-[10px] text-slate-500">جمع کل هزینه</span>
                    <span className="text-sm font-black text-emerald-700 dark:text-emerald-400">
                      {formatWithCommas(activeWO.totalCost)} ریال
                    </span>
                  </div>
                </div>

                <div className="text-[11px] text-slate-500 tabular-nums">
                  مدت تعمیر محاسبه‌شده: {toPersianDigits(formatMinutesAsHoursFa(activeWO.repairDurationMinutes))}
                </div>

                {/* Before / After Photos */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="border border-slate-200 dark:border-zinc-800 rounded-xl p-3 space-y-2">
                    <div className="font-bold text-[11px]">عکس قبل از تعمیر</div>
                    {!isPeriodLocked && (
                      <input type="file" accept="image/*" onChange={(e) => handlePhotoUpload('beforePhotoUrl', e.target.files?.[0] || null)} className="text-[10.5px]" />
                    )}
                    {activeWO.beforePhotoUrl && <img src={activeWO.beforePhotoUrl} alt="قبل" className="h-28 w-full object-cover rounded-lg" />}
                  </div>
                  <div className="border border-slate-200 dark:border-zinc-800 rounded-xl p-3 space-y-2">
                    <div className="font-bold text-[11px]">عکس بعد از تعمیر</div>
                    {!isPeriodLocked && (
                      <input type="file" accept="image/*" onChange={(e) => handlePhotoUpload('afterPhotoUrl', e.target.files?.[0] || null)} className="text-[10.5px]" />
                    )}
                    {activeWO.afterPhotoUrl && <img src={activeWO.afterPhotoUrl} alt="بعد" className="h-28 w-full object-cover rounded-lg" />}
                  </div>
                </div>
              </div>

              <div className="px-5 py-3 border-t border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/40 flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-slate-500">
                  {activeWO.approvedBySupervisor
                    ? `تأیید نهایی شده توسط ${activeWO.supervisorApprovedBy} (${toPersianDigits(activeWO.supervisorApprovedAt || '')})`
                    : 'هنوز توسط سرپرست بخش تأیید نهایی نشده است.'}
                </div>
                {canApprove && !isPeriodLocked && !activeWO.approvedBySupervisor && (
                  <button
                    type="button"
                    onClick={handleSupervisorApprove}
                    className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    <span>تأیید نهایی سرپرست و بستن</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
