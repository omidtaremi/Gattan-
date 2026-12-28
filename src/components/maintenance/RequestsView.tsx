/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightCircle,
  CheckCircle2,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppDatabase,
  MaintenanceRequest,
  MaintenanceUrgency,
  MaintenanceWorkOrder,
} from '../../types';
import {
  REQUEST_STATUS_LABELS,
  URGENCY_LABELS,
  checkAssetWarranty,
  getPeriodMaintenanceSlice,
} from '../../utils/maintenanceEngine';
import { createSimpleIdGenerator } from '../../utils/simpleId';
import { getTodayJalali, matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import { useErpFeedback } from '../ui/ToastContext';

interface RequestsViewProps {
  db: AppDatabase;
  periodId: string;
  currentUser: any;
  isPeriodLocked: boolean;
  canConvertToWorkOrder: boolean;
  initialAssetId?: string;
  onClearInitialAsset?: () => void;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onOpenWorkOrder?: (workOrderId: string) => void;
}

export const RequestsView: React.FC<RequestsViewProps> = ({
  db,
  periodId,
  currentUser,
  isPeriodLocked,
  canConvertToWorkOrder,
  initialAssetId,
  onClearInitialAsset,
  onUpdateDatabase,
  onOpenWorkOrder,
}) => {
  const toast = useErpFeedback();
  const slice = useMemo(() => getPeriodMaintenanceSlice(db, periodId), [db, periodId]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [showForm, setShowForm] = useState(Boolean(initialAssetId));

  const [assetId, setAssetId] = useState(initialAssetId || '');
  const [description, setDescription] = useState('');
  const [urgency, setUrgency] = useState<MaintenanceUrgency>('urgent');
  const [downtimeStart, setDowntimeStart] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');

  useEffect(() => {
    if (initialAssetId) {
      setAssetId(initialAssetId);
      setShowForm(true);
    }
  }, [initialAssetId]);

  const selectedAsset = slice.assets.find((a) => a.id === assetId);
  const warrantyInfo = checkAssetWarranty(selectedAsset);

  const assetName = (id: string) => {
    const a = slice.assets.find((x) => x.id === id);
    return a ? `${a.name} (${toPersianDigits(a.assetCode)})` : '—';
  };
  const deptName = (id?: string) => slice.departments.find((d) => d.id === id)?.name || '—';

  const filteredRequests = useMemo(() => {
    return [...slice.requests]
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .filter((r) => {
        if (statusFilter && r.status !== statusFilter) return false;
        if (search.trim()) {
          const hay = `${r.requestNumber || ''} ${r.description} ${assetName(r.assetId)} ${r.reportedBy || ''}`;
          if (!matchPersianString(hay, search)) return false;
        }
        return true;
      });
  }, [slice.requests, statusFilter, search]);

  const handlePhotoUpload = (file: File | null) => {
    if (!file) return;
    if (file.size > 1.5 * 1024 * 1024) {
      toast.warning('حجم عکس نباید بیشتر از ۱.۵ مگابایت باشد.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setPhotoUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPeriodLocked) {
      toast.error('دوره مالی قفل است.');
      return;
    }
    if (!assetId || !description.trim()) {
      toast.warning('انتخاب تجهیز و شرح خرابی الزامی است.');
      return;
    }
    const allReqs = Array.isArray(db.maintenanceRequests) ? [...db.maintenanceRequests] : [];
    const nextId = createSimpleIdGenerator(allReqs, 'mreq')();
    const asset = slice.assets.find((a) => a.id === assetId);
    const reqNumber = `REQ-${String(slice.requests.length + 1).padStart(3, '0')}`;
    const nowIso = new Date().toISOString();

    const newReq: MaintenanceRequest = {
      id: nextId,
      periodId,
      requestNumber: reqNumber,
      assetId,
      departmentId: asset?.departmentId,
      description: description.trim(),
      photoUrl: photoUrl || undefined,
      urgency,
      downtimeStart: downtimeStart.trim() || undefined,
      reportedBy: currentUser?.fullName || currentUser?.name || currentUser?.username || 'سرپرست بخش',
      reportedByUserId: currentUser?.id,
      reportedAt: getTodayJalali(),
      status: 'new',
      warrantyWarningAccepted: warrantyInfo.isActive ? true : undefined,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    // Flag asset status when critical
    const nextAssets = (db.maintenanceAssets || []).map((a) =>
      a.id === assetId && urgency === 'critical'
        ? { ...a, status: 'out_of_service' as const, updatedAt: nowIso }
        : a.id === assetId && a.status === 'healthy'
          ? { ...a, status: 'needs_check' as const, updatedAt: nowIso }
          : a
    );

    onUpdateDatabase({
      ...db,
      maintenanceRequests: [...allReqs, newReq],
      maintenanceAssets: nextAssets,
    });
    toast.success(`درخواست خرابی ${reqNumber} ثبت شد.`);
    setAssetId('');
    setDescription('');
    setDowntimeStart('');
    setPhotoUrl('');
    setShowForm(false);
    onClearInitialAsset?.();
  };

  const handleConvertToWorkOrder = (req: MaintenanceRequest) => {
    if (isPeriodLocked || !canConvertToWorkOrder) return;
    if (req.workOrderId) {
      onOpenWorkOrder?.(req.workOrderId);
      return;
    }
    const allWOs = Array.isArray(db.maintenanceWorkOrders) ? [...db.maintenanceWorkOrders] : [];
    const woId = createSimpleIdGenerator(allWOs, 'mwo')();
    const woNum = `WO-${String(slice.workOrders.length + 1).padStart(3, '0')}`;
    const asset = slice.assets.find((a) => a.id === req.assetId);
    const nowIso = new Date().toISOString();

    const newWO: MaintenanceWorkOrder = {
      id: woId,
      periodId,
      workOrderNumber: woNum,
      source: 'breakdown',
      status: 'open',
      urgency: req.urgency,
      assetId: req.assetId,
      departmentId: req.departmentId || asset?.departmentId,
      requestId: req.id,
      title: `رفع خرابی: ${asset?.name || 'تجهیز'}`,
      problemDescription: req.description,
      scheduledDate: getTodayJalali(),
      beforePhotoUrl: req.photoUrl,
      consumedParts: [],
      partsCost: 0,
      laborCost: 0,
      vendorCost: 0,
      totalCost: 0,
      createdBy: currentUser?.fullName || currentUser?.username,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const nextReqs = (db.maintenanceRequests || []).map((r) =>
      r.id === req.id ? { ...r, status: 'converted' as const, workOrderId: woId, updatedAt: nowIso } : r
    );

    onUpdateDatabase({
      ...db,
      maintenanceRequests: nextReqs,
      maintenanceWorkOrders: [...allWOs, newWO],
    });
    toast.success(`دستور کار ${woNum} از این درخواست ایجاد شد.`);
    onOpenWorkOrder?.(woId);
  };

  const handleDelete = async (req: MaintenanceRequest) => {
    if (isPeriodLocked) return;
    const ok = await toast.confirm({
      title: 'حذف درخواست خرابی',
      message: `آیا درخواست «${req.requestNumber || req.id}» حذف شود؟`,
      confirmLabel: 'حذف',
      cancelLabel: 'انصراف',
      variant: 'danger',
    });
    if (!ok) return;
    onUpdateDatabase({
      ...db,
      maintenanceRequests: (db.maintenanceRequests || []).filter((r) => r.id !== req.id),
    });
    toast.success('درخواست حذف شد.');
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
              placeholder="جستجو در درخواست‌های خرابی..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900"
          >
            <option value="">همه وضعیت‌ها</option>
            {Object.entries(REQUEST_STATUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        <button
          type="button"
          disabled={isPeriodLocked}
          onClick={() => setShowForm(true)}
          className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          <span>گزارش خرابی جدید</span>
        </button>
      </div>

      {/* Fast Mobile-First Cards List */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {filteredRequests.length === 0 ? (
          <div className="md:col-span-2 bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl py-12 text-center text-xs text-slate-500">
            درخواست خرابی در این دوره ثبت نشده است.
          </div>
        ) : (
          filteredRequests.map((req) => {
            const asset = slice.assets.find((a) => a.id === req.assetId);
            const isWarranty = checkAssetWarranty(asset).isActive;
            const urgencyColor =
              req.urgency === 'critical'
                ? 'border-r-4 border-r-rose-500'
                : req.urgency === 'urgent'
                  ? 'border-r-4 border-r-amber-500'
                  : 'border-r-4 border-r-sky-500';
            return (
              <div
                key={req.id}
                className={`bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl p-4 space-y-2.5 ${urgencyColor}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-black text-slate-900 dark:text-zinc-100">
                      {assetName(req.assetId)}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums mt-0.5">
                      {toPersianDigits(req.requestNumber || req.id)} · {deptName(req.departmentId)} · {URGENCY_LABELS[req.urgency]}
                    </div>
                  </div>
                  <span className="text-[11px] font-bold text-slate-600 dark:text-zinc-300 whitespace-nowrap">
                    {REQUEST_STATUS_LABELS[req.status]}
                  </span>
                </div>

                {isWarranty && (
                  <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>تجهیز دارای گارانتی معتبر است</span>
                  </div>
                )}

                <p className="text-xs text-slate-700 dark:text-zinc-300 leading-5 whitespace-pre-wrap">
                  {req.description}
                </p>

                {req.photoUrl && (
                  <img
                    src={req.photoUrl}
                    alt="خرابی"
                    className="h-28 w-full object-cover rounded-lg border border-slate-200 dark:border-zinc-700"
                  />
                )}

                <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-zinc-800 text-[11px] text-slate-500 dark:text-zinc-400">
                  <span className="tabular-nums">
                    گزارش‌دهنده: {req.reportedBy || '—'} · {toPersianDigits(req.reportedAt)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {canConvertToWorkOrder && !req.workOrderId && !isPeriodLocked && req.status === 'new' && (
                      <button
                        type="button"
                        onClick={() => handleConvertToWorkOrder(req)}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <ArrowRightCircle className="h-3.5 w-3.5" />
                        <span>تبدیل به دستور کار</span>
                      </button>
                    )}
                    {req.workOrderId && onOpenWorkOrder && (
                      <button
                        type="button"
                        onClick={() => onOpenWorkOrder(req.workOrderId!)}
                        className="px-2.5 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-400 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>مشاهده دستور کار</span>
                      </button>
                    )}
                    {!isPeriodLocked && req.status === 'new' && (
                      <button
                        type="button"
                        onClick={() => handleDelete(req)}
                        className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        title="حذف"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Quick Breakdown Report Modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmit}
            className="w-full max-w-md bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-zinc-800">
              <h3 className="text-sm font-black">ثبت سریع درخواست خرابی</h3>
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  onClearInitialAsset?.();
                }}
                className="text-slate-400 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">انتخاب تجهیز *</label>
                <select
                  required
                  value={assetId}
                  onChange={(e) => setAssetId(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                >
                  <option value="">انتخاب کنید...</option>
                  {slice.assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.assetCode}) — {deptName(a.departmentId)}
                    </option>
                  ))}
                </select>
              </div>

              {warrantyInfo.isActive && (
                <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-black">تجهیز دارای گارانتی معتبر است</div>
                    <div className="text-[11px] opacity-90">
                      تا تاریخ {toPersianDigits(warrantyInfo.warrantyEndDate || '')} ({toPersianDigits(warrantyInfo.remainingDays)} روز باقی‌مانده). پیش از دستکاری دستگاه با نمایندگی ({selectedAsset?.vendorName || 'فروشنده'}) هماهنگ کنید.
                    </div>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">درجه فوریت</label>
                <div className="grid grid-cols-3 gap-2">
                  {(['critical', 'urgent', 'normal'] as MaintenanceUrgency[]).map((u) => (
                    <button
                      key={u}
                      type="button"
                      onClick={() => setUrgency(u)}
                      className={`py-2.5 rounded-lg border text-[11px] font-bold cursor-pointer ${
                        urgency === u
                          ? u === 'critical'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : u === 'urgent'
                              ? 'bg-amber-500 text-white border-amber-500'
                              : 'bg-sky-600 text-white border-sky-600'
                          : 'border-slate-300 dark:border-zinc-700 text-slate-600 dark:text-zinc-300'
                      }`}
                    >
                      {u === 'critical' ? 'بحرانی' : u === 'urgent' ? 'فوری' : 'معمولی'}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">شرح ایراد و خرابی *</label>
                <textarea
                  required
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="مثلاً دمای فر بالا نمی‌رود / نشتی آب زیر دستگاه اسپرسو..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">زمان شروع توقف (اختیاری)</label>
                <input
                  value={downtimeStart}
                  onChange={(e) => setDowntimeStart(e.target.value)}
                  placeholder="مثلاً 1404/02/10 08:30"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 dark:text-zinc-400 mb-1">عکس خرابی (اختیاری)</label>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => handlePhotoUpload(e.target.files?.[0] || null)}
                  className="text-[11px]"
                />
                {photoUrl && <img src={photoUrl} alt="preview" className="mt-2 h-24 rounded-lg object-cover border" />}
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-200 dark:border-zinc-800">
              <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 text-xs font-bold cursor-pointer">
                انصراف
              </button>
              <button type="submit" className="px-5 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold cursor-pointer">
                ثبت درخواست
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
