/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckSquare,
  Plus,
  Printer,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppDatabase,
  MaintenancePmCadence,
  MaintenancePmPlan,
  MaintenanceWorkOrder,
} from '../../types';
import {
  GATTAN_PM_STARTER_TEMPLATES,
  PM_CADENCE_LABELS,
  buildPmCycleKey,
  getPeriodMaintenanceSlice,
  getPmDueState,
  hasExistingPmWorkOrder,
} from '../../utils/maintenanceEngine';
import { createSimpleIdGenerator } from '../../utils/simpleId';
import { getTodayJalali, toPersianDigits } from '../../utils/persianUtils';
import { useErpFeedback } from '../ui/ToastContext';
import type { MaintenancePrintJob } from './MaintenancePrintViews';

interface PmPlansViewProps {
  db: AppDatabase;
  periodId: string;
  currentUser: any;
  isPeriodLocked: boolean;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onPrint: (job: MaintenancePrintJob) => void;
  onOpenWorkOrder?: (workOrderId: string) => void;
}

export const PmPlansView: React.FC<PmPlansViewProps> = ({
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

  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [code, setCode] = useState('');
  const [assetId, setAssetId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [cadence, setCadence] = useState<MaintenancePmCadence>('monthly');
  const [nextDueDate, setNextDueDate] = useState(today);
  const [estimatedMinutes, setEstimatedMinutes] = useState('30');
  const [assignedTechnicianName, setAssignedTechnicianName] = useState('');
  const [checklistText, setChecklistText] = useState('');

  const assetById = (id?: string) => slice.assets.find((a) => a.id === id);
  const catName = (id?: string) => slice.categories.find((c) => c.id === id)?.name || '—';

  const handleLoadStarterTemplates = () => {
    if (isPeriodLocked) return;
    const existingCodes = new Set(slice.pmPlans.map((p) => p.code.toLowerCase()));
    const allPlans = Array.isArray(db.maintenancePmPlans) ? [...db.maintenancePmPlans] : [];
    const nextId = createSimpleIdGenerator(allPlans, 'mpm');
    const nowIso = new Date().toISOString();
    let added = 0;

    for (const tpl of GATTAN_PM_STARTER_TEMPLATES) {
      if (existingCodes.has(tpl.code.toLowerCase())) continue;
      allPlans.push({
        id: nextId(),
        periodId,
        code: tpl.code,
        title: tpl.title,
        cadence: tpl.cadence,
        nextDueDate: today,
        estimatedMinutes: tpl.estimatedMinutes,
        checklist: tpl.checklist.map((item, idx) => ({
          id: `chk-${idx + 1}`,
          title: item.title,
          isCritical: item.isCritical,
        })),
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      added += 1;
    }

    if (added === 0) {
      toast.info('تمام الگوهای پیشنهادی قبلاً در این دوره اضافه شده‌اند.');
      return;
    }
    onUpdateDatabase({ ...db, maintenancePmPlans: allPlans });
    toast.success(`${toPersianDigits(added)} برنامه PM استاندارد گاتان اضافه شد.`);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (isPeriodLocked || !title.trim()) return;
    const allPlans = Array.isArray(db.maintenancePmPlans) ? [...db.maintenancePmPlans] : [];
    const nextId = createSimpleIdGenerator(allPlans, 'mpm')();
    const lines = checklistText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const nowIso = new Date().toISOString();
    const asset = assetById(assetId);

    const plan: MaintenancePmPlan = {
      id: nextId,
      periodId,
      code: code.trim() || `PM-${String(slice.pmPlans.length + 1).padStart(3, '0')}`,
      title: title.trim(),
      assetId: assetId || undefined,
      categoryId: categoryId || asset?.categoryId || undefined,
      departmentId: asset?.departmentId || undefined,
      cadence,
      nextDueDate: nextDueDate.trim() || today,
      estimatedMinutes: Math.max(5, Number(estimatedMinutes) || 30),
      assignedTechnicianName: assignedTechnicianName.trim() || undefined,
      checklist: lines.map((l, idx) => ({ id: `chk-${idx + 1}`, title: l })),
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    onUpdateDatabase({ ...db, maintenancePmPlans: [...allPlans, plan] });
    toast.success(`برنامه PM «${plan.title}» ثبت شد.`);
    setShowForm(false);
    setTitle('');
    setCode('');
    setAssetId('');
    setCategoryId('');
    setChecklistText('');
  };

  const handleCreateWoFromPm = (plan: MaintenancePmPlan) => {
    if (isPeriodLocked) return;
    const existing = hasExistingPmWorkOrder(slice.workOrders, plan);
    if (existing) {
      toast.warning(`برای این نوبت (${plan.nextDueDate}) قبلاً دستور کار ${existing.workOrderNumber || existing.id} ساخته شده است.`);
      onOpenWorkOrder?.(existing.id);
      return;
    }

    const allWOs = Array.isArray(db.maintenanceWorkOrders) ? [...db.maintenanceWorkOrders] : [];
    const woId = createSimpleIdGenerator(allWOs, 'mwo')();
    const woNum = `PM-WO-${String(slice.workOrders.length + 1).padStart(3, '0')}`;
    const asset = assetById(plan.assetId);
    const nowIso = new Date().toISOString();

    const wo: MaintenanceWorkOrder = {
      id: woId,
      periodId,
      workOrderNumber: woNum,
      source: 'pm',
      status: 'open',
      urgency: 'normal',
      assetId: plan.assetId || '',
      departmentId: plan.departmentId || asset?.departmentId,
      pmPlanId: plan.id,
      pmCycleKey: buildPmCycleKey(plan),
      title: `PM: ${plan.title}`,
      problemDescription: `سرویس دوره‌ای (${PM_CADENCE_LABELS[plan.cadence]})`,
      assignedTechnicianName: plan.assignedTechnicianName,
      scheduledDate: plan.nextDueDate,
      checklistItems: plan.checklist.map((item) => ({
        id: item.id,
        title: item.title,
        checked: false,
      })),
      consumedParts: [],
      partsCost: 0,
      laborCost: 0,
      vendorCost: 0,
      totalCost: 0,
      createdBy: currentUser?.fullName || currentUser?.username,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    onUpdateDatabase({ ...db, maintenanceWorkOrders: [...allWOs, wo] });
    toast.success(`دستور کار ${woNum} از برنامه PM ساخته شد.`);
    onOpenWorkOrder?.(woId);
  };

  const handleDelete = async (plan: MaintenancePmPlan) => {
    if (isPeriodLocked) return;
    const ok = await toast.confirm({
      title: 'حذف برنامه PM',
      message: `آیا «${plan.title}» حذف شود؟`,
      confirmLabel: 'حذف',
      cancelLabel: 'انصراف',
      variant: 'danger',
    });
    if (!ok) return;
    onUpdateDatabase({
      ...db,
      maintenancePmPlans: (db.maintenancePmPlans || []).filter((p) => p.id !== plan.id),
    });
    toast.success('برنامه PM حذف شد.');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-slate-600 dark:text-zinc-400">
          {toPersianDigits(slice.pmPlans.length)} برنامه نگهداری پیشگیرانه در دوره جاری
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isPeriodLocked}
            onClick={handleLoadStarterTemplates}
            className="px-3 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 text-xs font-bold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>افزودن الگوهای استاندارد گاتان</span>
          </button>
          <button
            type="button"
            disabled={isPeriodLocked}
            onClick={() => setShowForm(true)}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>برنامه PM جدید</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {slice.pmPlans.length === 0 ? (
          <div className="md:col-span-2 bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-xl py-12 text-center text-xs text-slate-500 space-y-2">
            <div>برنامه نگهداری پیشگیرانه در این دوره تعریف نشده است.</div>
            <div className="text-[11px]">می‌توانید الگوهای آماده (اسپرسو، هود، کندانسور، فر، میکسر و ترازوی دیبال) را با یک کلیک بارگذاری کنید.</div>
          </div>
        ) : slice.pmPlans.map((plan) => {
          const due = getPmDueState(plan, today);
          const existingWo = hasExistingPmWorkOrder(slice.workOrders, plan);
          const asset = assetById(plan.assetId);
          return (
            <div
              key={plan.id}
              className={`bg-white dark:bg-zinc-900 border rounded-xl p-4 space-y-2.5 ${
                due.state === 'overdue'
                  ? 'border-rose-300 dark:border-rose-800'
                  : due.state === 'due_soon'
                    ? 'border-amber-300 dark:border-amber-800'
                    : 'border-slate-200 dark:border-zinc-800'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-black text-slate-900 dark:text-zinc-100">{plan.title}</div>
                  <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                    {plan.code} · {PM_CADENCE_LABELS[plan.cadence]} · {asset ? asset.name : catName(plan.categoryId)}
                  </div>
                </div>
                <div className={`text-[11px] font-bold tabular-nums flex items-center gap-1 whitespace-nowrap ${
                  due.state === 'overdue'
                    ? 'text-rose-600 dark:text-rose-400'
                    : due.state === 'due_soon'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                }`}>
                  {due.state === 'overdue' ? <AlertTriangle className="h-3.5 w-3.5" /> : <CalendarClock className="h-3.5 w-3.5" />}
                  <span>
                    {due.state === 'overdue'
                      ? `عقب‌افتاده (${toPersianDigits(Math.abs(due.daysUntilDue))} روز)`
                      : due.state === 'due_soon'
                        ? `سررسید نزدیک (${toPersianDigits(plan.nextDueDate)})`
                        : toPersianDigits(plan.nextDueDate)}
                  </span>
                </div>
              </div>

              <div className="space-y-1 text-[11px] text-slate-600 dark:text-zinc-300">
                {plan.checklist.slice(0, 4).map((item) => (
                  <div key={item.id} className="flex items-center gap-1.5">
                    <CheckSquare className="h-3 w-3 text-slate-400 shrink-0" />
                    <span className="truncate">{item.title}</span>
                  </div>
                ))}
                {plan.checklist.length > 4 && (
                  <div className="text-slate-400">+ {toPersianDigits(plan.checklist.length - 4)} آیتم دیگر...</div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-zinc-800">
                <button
                  type="button"
                  disabled={isPeriodLocked}
                  onClick={() => handleCreateWoFromPm(plan)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-bold cursor-pointer"
                >
                  {existingWo ? `مشاهده دستور کار (${existingWo.workOrderNumber || 'باز'})` : 'ایجاد دستور کار از برنامه PM'}
                </button>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onPrint({ type: 'pm_checklist', plan })}
                    className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-600 dark:text-zinc-300 cursor-pointer"
                    title="چاپ چک‌لیست"
                  >
                    <Printer className="h-4 w-4" />
                  </button>
                  {!isPeriodLocked && (
                    <button
                      type="button"
                      onClick={() => handleDelete(plan)}
                      className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 cursor-pointer"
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

      {/* Create PM Modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleSave} className="w-full max-w-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-zinc-800">
              <h3 className="text-sm font-black">تعریف برنامه نگهداری پیشگیرانه (PM)</h3>
              <button type="button" onClick={() => setShowForm(false)} className="text-slate-400 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 space-y-3 text-xs max-h-[75vh] overflow-y-auto">
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-bold mb-1">کد برنامه</label>
                  <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="PM-001" className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
                </div>
                <div className="col-span-2">
                  <label className="block font-bold mb-1">عنوان برنامه *</label>
                  <input required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="مثلاً رسوب‌زدایی اسپرسو" className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold mb-1">تجهیز مشخص (اختیاری)</label>
                  <select value={assetId} onChange={(e) => setAssetId(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                    <option value="">همه / بر اساس دسته</option>
                    {slice.assets.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.assetCode})</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-bold mb-1">دسته‌بندی (اختیاری)</label>
                  <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                    <option value="">انتخاب...</option>
                    {slice.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-bold mb-1">تناوب</label>
                  <select value={cadence} onChange={(e) => setCadence(e.target.value as MaintenancePmCadence)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                    {Object.entries(PM_CADENCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-bold mb-1">تاریخ سررسید</label>
                  <input value={nextDueDate} onChange={(e) => setNextDueDate(e.target.value)} placeholder="1404/01/15" className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
                </div>
                <div>
                  <label className="block font-bold mb-1">زمان (دقیقه)</label>
                  <input type="number" min="5" value={estimatedMinutes} onChange={(e) => setEstimatedMinutes(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 tabular-nums" />
                </div>
              </div>
              <div>
                <label className="block font-bold mb-1">مسئول پیش‌فرض</label>
                <input value={assignedTechnicianName} onChange={(e) => setAssignedTechnicianName(e.target.value)} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
              <div>
                <label className="block font-bold mb-1">آیتم‌های چک‌لیست (هر آیتم در یک خط)</label>
                <textarea rows={4} value={checklistText} onChange={(e) => setChecklistText(e.target.value)} placeholder={'تمیز کردن فیلتر\nبررسی نشتی\nتست عملکرد'} className="w-full px-2.5 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950" />
              </div>
            </div>
            <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-200 dark:border-zinc-800">
              <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 rounded-lg border border-slate-300 dark:border-zinc-700 text-xs font-bold cursor-pointer">انصراف</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold cursor-pointer">ذخیره برنامه</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
