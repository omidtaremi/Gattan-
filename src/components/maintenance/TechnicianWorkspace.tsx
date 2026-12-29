/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  HardHat,
  PauseCircle,
  Play,
  Printer,
} from 'lucide-react';
import type { AppDatabase, MaintenanceWorkOrder } from '../../types';
import {
  URGENCY_LABELS,
  WO_SOURCE_LABELS,
  WO_STATUS_LABELS,
  calculateMinutesBetween,
  getPeriodMaintenanceSlice,
  getPmDueState,
  sortWorkOrdersByPriority,
} from '../../utils/maintenanceEngine';
import { getTodayJalali, toPersianDigits } from '../../utils/persianUtils';
import { EmptyPeriodState, ErpButton, StatusText } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import type { MaintenancePrintJob } from './MaintenancePrintViews';

interface TechnicianWorkspaceProps {
  db: AppDatabase;
  periodId: string;
  currentUser: any;
  isPeriodLocked: boolean;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onPrint: (job: MaintenancePrintJob) => void;
  onOpenWorkOrder?: (workOrderId: string) => void;
}

export const TechnicianWorkspace: React.FC<TechnicianWorkspaceProps> = ({
  db,
  periodId,
  currentUser,
  isPeriodLocked,
  onUpdateDatabase,
  onPrint,
  onOpenWorkOrder,
}) => {
  const toast = useErpFeedback();
  const slice = useMemo(() => getPeriodMaintenanceSlice(db, periodId), [db, periodId]);
  const today = getTodayJalali();
  const myName = (currentUser?.fullName || currentUser?.name || currentUser?.username || '').trim();

  const [reportNoteByWo, setReportNoteByWo] = useState<Record<string, string>>({});

  const openJobs = useMemo(() => {
    const active = slice.workOrders.filter(
      (w) => w.status !== 'closed' && w.status !== 'cancelled' && w.status !== 'awaiting_approval'
    );
    return sortWorkOrdersByPriority(active);
  }, [slice.workOrders]);

  const overduePms = useMemo(
    () => slice.pmPlans.filter((p) => p.isActive !== false && getPmDueState(p, today).state === 'overdue'),
    [slice.pmPlans, today]
  );

  const assetById = (id: string) => slice.assets.find((a) => a.id === id);
  const deptName = (id?: string) => slice.departments.find((d) => d.id === id)?.name || '—';

  const updateJob = (wo: MaintenanceWorkOrder, patch: Partial<MaintenanceWorkOrder>, message: string) => {
    if (isPeriodLocked) return;
    const nowIso = new Date().toISOString();
    const merged: MaintenanceWorkOrder = { ...wo, ...patch, updatedAt: nowIso };
    if (merged.startedAt && merged.completedAt) {
      merged.repairDurationMinutes = calculateMinutesBetween(merged.startedAt, merged.completedAt);
    }
    const nextWOs = (db.maintenanceWorkOrders || []).map((w) => (w.id === wo.id ? merged : w));
    let nextAssets = db.maintenanceAssets || [];
    if (patch.status === 'in_progress') {
      nextAssets = nextAssets.map((a) => (a.id === wo.assetId ? { ...a, status: 'in_repair' as const } : a));
    }
    onUpdateDatabase({ ...db, maintenanceWorkOrders: nextWOs, maintenanceAssets: nextAssets });
    toast.success(message);
  };

  const handlePhotoUpload = (wo: MaintenanceWorkOrder, file: File | null) => {
    if (!file || isPeriodLocked) return;
    if (file.size > 1.5 * 1024 * 1024) {
      toast.warning('حجم عکس حداکثر ۱.۵ مگابایت است.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      updateJob(wo, { afterPhotoUrl: String(reader.result || '') }, 'عکس گزارش ثبت شد.');
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="space-y-4 max-w-2xl mx-auto">
      <div className="flex items-center justify-between bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-xs">
        <div>
          <div className="text-sm font-black text-slate-900 dark:text-slate-100">
            کارتابل روزانه مسئول نت
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {myName || 'مسئول نت'} · {toPersianDigits(today)} · {toPersianDigits(openJobs.length)} کار باز
          </div>
        </div>
        <ErpButton
          variant="secondary"
          size="sm"
          icon={<Printer className="w-4 h-4" />}
          onClick={() => onPrint({ type: 'daily_technician', technicianName: myName, date: today })}
        >
          چاپ برگه روزانه
        </ErpButton>
      </div>

      {overduePms.length > 0 && (
        <div className="p-3.5 rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs space-y-1">
          <div className="font-black flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4" />
            <span>{toPersianDigits(overduePms.length)} برنامه نگهداری پیشگیرانه (PM) عقب‌افتاده دارید</span>
          </div>
          <div className="text-[11px] opacity-90">
            {overduePms.slice(0, 3).map((p) => p.title).join(' · ')}
          </div>
        </div>
      )}

      {openJobs.length === 0 ? (
        <EmptyPeriodState
          icon={HardHat}
          title="در حال حاضر کار باز یا فوری برای انجام وجود ندارد"
          description="تمامی دستورات کار فعال این دوره انجام شده‌اند یا منتظر تأیید سرپرست بخش هستند."
        />
      ) : (
        <div className="space-y-3">
          {openJobs.map((wo) => {
            const asset = assetById(wo.assetId);
            const noteVal = reportNoteByWo[wo.id] ?? wo.actionTaken ?? '';
            return (
              <div
                key={wo.id}
                className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-xs ${
                  wo.urgency === 'critical'
                    ? 'border-r-4 border-r-rose-500'
                    : wo.urgency === 'urgent'
                      ? 'border-r-4 border-r-amber-500'
                      : 'border-r-4 border-r-cyan-500'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-black text-slate-900 dark:text-slate-100">{wo.title}</div>
                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {asset ? `${asset.name} (${toPersianDigits(asset.assetCode)})` : '—'} · {deptName(wo.departmentId || asset?.departmentId)}
                    </div>
                  </div>
                  <div className="text-left text-[11px] space-y-0.5">
                    <StatusText tone={wo.urgency === 'critical' ? 'danger' : wo.urgency === 'urgent' ? 'warning' : 'info'}>
                      {URGENCY_LABELS[wo.urgency]}
                    </StatusText>
                    <div className="text-slate-400">{WO_SOURCE_LABELS[wo.source]} · {WO_STATUS_LABELS[wo.status]}</div>
                  </div>
                </div>

                {wo.problemDescription && (
                  <p className="text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950/60 p-2.5 rounded-xl border border-slate-200/70 dark:border-slate-800">
                    {wo.problemDescription}
                  </p>
                )}

                {!isPeriodLocked && (
                  <div className="space-y-2.5">
                    <textarea
                      rows={2}
                      value={noteVal}
                      onChange={(e) => setReportNoteByWo((prev) => ({ ...prev, [wo.id]: e.target.value }))}
                      placeholder="یادداشت و گزارش انجام کار..."
                      className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />

                    <div className="grid grid-cols-2 gap-2">
                      {wo.status !== 'in_progress' && (
                        <button
                          type="button"
                          onClick={() =>
                            updateJob(
                              wo,
                              {
                                status: 'in_progress',
                                startedAt: wo.startedAt || new Date().toISOString(),
                                assignedTechnicianName: wo.assignedTechnicianName || myName,
                              },
                              'کار شروع شد.'
                            )
                          }
                          className="min-h-[44px] rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Play className="h-4 w-4" />
                          <span>شروع کار</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          updateJob(
                            wo,
                            { status: 'waiting_parts', actionTaken: noteVal },
                            'وضعیت به «منتظر قطعه» تغییر کرد.'
                          )
                        }
                        className="min-h-[44px] rounded-xl bg-amber-500 hover:bg-amber-400 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <PauseCircle className="h-4 w-4" />
                        <span>توقف (منتظر قطعه)</span>
                      </button>

                      <label className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer">
                        <Camera className="h-4 w-4" />
                        <span>ثبت عکس گزارش</span>
                        <input
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="hidden"
                          onChange={(e) => handlePhotoUpload(wo, e.target.files?.[0] || null)}
                        />
                      </label>

                      <button
                        type="button"
                        onClick={() =>
                          updateJob(
                            wo,
                            {
                              status: 'awaiting_approval',
                              actionTaken: noteVal,
                              completedAt: new Date().toISOString(),
                            },
                            'کار تکمیل شد و برای تأیید سرپرست بخش ارسال گردید (بدون صدور سند خودکار).'
                          )
                        }
                        className="min-h-[44px] rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>اتمام کار</span>
                      </button>
                    </div>
                  </div>
                )}

                {onOpenWorkOrder && (
                  <button
                    type="button"
                    onClick={() => onOpenWorkOrder(wo.id)}
                    className="w-full py-2 text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                  >
                    باز کردن جزئیات کامل، مصرف قطعه یا خرید مستقیم ←
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
