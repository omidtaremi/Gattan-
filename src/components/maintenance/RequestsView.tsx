/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightCircle,
  CheckCircle2,
  Siren,
  Trash2,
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
import {
  EmptyPeriodState,
  ErpButton,
  StatusText,
  UNIFIED_FILTER_LABEL_CLASS,
  UNIFIED_FILTER_SELECT_CLASS,
  UnifiedFilterBar,
  UnifiedModal,
  UnifiedToolbar,
  type StatusTone,
} from '../ui/UnifiedErpUi';
import { SearchableSelect } from '../SearchableSelect';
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

const REQ_STATUS_TONE: Record<MaintenanceRequest['status'], StatusTone> = {
  new: 'warning',
  converted: 'info',
  resolved: 'success',
  rejected: 'danger',
};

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

  const deptName = (id?: string) => slice.departments.find((d) => d.id === id)?.name || '—';
  const assetName = (id: string) => {
    const a = slice.assets.find((x) => x.id === id);
    return a ? `${a.name} (${toPersianDigits(a.assetCode)})` : '—';
  };

  const assetOptions = useMemo(
    () =>
      slice.assets.map((a) => ({
        value: a.id,
        label: a.name,
        subLabel: `${toPersianDigits(a.assetCode)} · ${deptName(a.departmentId)}`,
      })),
    [slice.assets, slice.departments]
  );

  const selectedAsset = slice.assets.find((a) => a.id === assetId);
  const warrantyInfo = checkAssetWarranty(selectedAsset);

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

  const handleSubmit = () => {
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
      <UnifiedToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="جستجو در درخواست‌های خرابی..."
        hasActiveFilters={Boolean(search || statusFilter)}
        onClearFilters={() => {
          setSearch('');
          setStatusFilter('');
        }}
        onAdd={!isPeriodLocked ? () => setShowForm(true) : undefined}
        addLabel="گزارش خرابی جدید"
      />

      <UnifiedFilterBar columnsClass="grid-cols-1 sm:grid-cols-2">
        <div>
          <label className={UNIFIED_FILTER_LABEL_CLASS}>وضعیت درخواست</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={UNIFIED_FILTER_SELECT_CLASS}
          >
            <option value="">همه وضعیت‌ها</option>
            {Object.entries(REQUEST_STATUS_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
      </UnifiedFilterBar>

      {filteredRequests.length === 0 ? (
        <EmptyPeriodState
          icon={Siren}
          title="درخواست خرابی در این دوره ثبت نشده است"
          description="با ثبت گزارش خرابی، تجهیز برای تیم نت ارسال می‌شود و می‌توان آن را به دستور کار تبدیل کرد."
          onAdd={!isPeriodLocked ? () => setShowForm(true) : undefined}
          addLabel="گزارش خرابی جدید"
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredRequests.map((req) => {
            const asset = slice.assets.find((a) => a.id === req.assetId);
            const isWarranty = checkAssetWarranty(asset).isActive;
            const urgencyBorder =
              req.urgency === 'critical'
                ? 'border-r-4 border-r-rose-500'
                : req.urgency === 'urgent'
                  ? 'border-r-4 border-r-amber-500'
                  : 'border-r-4 border-r-cyan-500';
            return (
              <div
                key={req.id}
                className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 shadow-xs ${urgencyBorder}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-black text-slate-900 dark:text-slate-100">
                      {assetName(req.assetId)}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      {toPersianDigits(req.requestNumber || req.id)} · {deptName(req.departmentId)} · {URGENCY_LABELS[req.urgency]}
                    </div>
                  </div>
                  <StatusText tone={REQ_STATUS_TONE[req.status]}>
                    {REQUEST_STATUS_LABELS[req.status]}
                  </StatusText>
                </div>

                {isWarranty && (
                  <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>تجهیز دارای گارانتی معتبر است</span>
                  </div>
                )}

                <p className="text-xs text-slate-700 dark:text-slate-300 leading-5 whitespace-pre-wrap">
                  {req.description}
                </p>

                {req.photoUrl && (
                  <img
                    src={req.photoUrl}
                    alt="خرابی"
                    className="h-28 w-full object-cover rounded-xl border border-slate-200 dark:border-slate-700"
                  />
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="tabular-nums">
                    گزارش‌دهنده: {req.reportedBy || '—'} · {toPersianDigits(req.reportedAt)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {canConvertToWorkOrder && !req.workOrderId && !isPeriodLocked && req.status === 'new' && (
                      <ErpButton
                        variant="primary"
                        size="sm"
                        icon={<ArrowRightCircle className="w-3.5 h-3.5" />}
                        onClick={() => handleConvertToWorkOrder(req)}
                      >
                        تبدیل به دستور کار
                      </ErpButton>
                    )}
                    {req.workOrderId && onOpenWorkOrder && (
                      <ErpButton
                        variant="secondary"
                        size="sm"
                        icon={<CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                        onClick={() => onOpenWorkOrder(req.workOrderId!)}
                      >
                        مشاهده دستور کار
                      </ErpButton>
                    )}
                    {!isPeriodLocked && req.status === 'new' && (
                      <button
                        type="button"
                        onClick={() => handleDelete(req)}
                        className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer"
                        title="حذف"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Quick Breakdown Report Modal */}
      <UnifiedModal
        open={showForm}
        onClose={() => {
          setShowForm(false);
          onClearInitialAsset?.();
        }}
        title="ثبت سریع درخواست خرابی"
        icon={Siren}
        maxWidth="md"
        onSave={handleSubmit}
        saveLabel="ثبت درخواست"
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="block font-bold text-slate-600 dark:text-slate-400 mb-1">انتخاب تجهیز *</label>
            <SearchableSelect
              options={assetOptions}
              value={assetId}
              onChange={setAssetId}
              placeholder="انتخاب تجهیز..."
              searchPlaceholder="جستجوی نام یا کد اموال..."
            />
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
            <label className="block font-bold text-slate-600 dark:text-slate-400 mb-1">درجه فوریت</label>
            <div className="grid grid-cols-3 gap-2">
              {(['critical', 'urgent', 'normal'] as MaintenanceUrgency[]).map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => setUrgency(u)}
                  className={`py-2.5 rounded-xl border text-[11px] font-bold cursor-pointer transition-colors ${
                    urgency === u
                      ? u === 'critical'
                        ? 'bg-rose-600 text-white border-rose-600'
                        : u === 'urgent'
                          ? 'bg-amber-500 text-white border-amber-500'
                          : 'bg-cyan-600 text-white border-cyan-600'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {u === 'critical' ? 'بحرانی' : u === 'urgent' ? 'فوری' : 'معمولی'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block font-bold text-slate-600 dark:text-slate-400 mb-1">شرح ایراد و خرابی *</label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="مثلاً دمای فر بالا نمی‌رود / نشتی آب زیر دستگاه اسپرسو..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-600 dark:text-slate-400 mb-1">زمان شروع توقف (اختیاری)</label>
            <input
              value={downtimeStart}
              onChange={(e) => setDowntimeStart(e.target.value)}
              placeholder="مثلاً 1404/02/10 08:30"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-600 dark:text-slate-400 mb-1">عکس خرابی (اختیاری)</label>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => handlePhotoUpload(e.target.files?.[0] || null)}
              className="text-[11px]"
            />
            {photoUrl && <img src={photoUrl} alt="preview" className="mt-2 h-24 rounded-lg object-cover border border-slate-200 dark:border-slate-700" />}
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};
