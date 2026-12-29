/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  CalendarCheck2,
  CheckSquare,
  Printer,
  Sparkles,
  Trash2,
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
import { getTodayJalali, matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import {
  EmptyPeriodState,
  ErpButton,
  StatusText,
  UnifiedModal,
  UnifiedToolbar,
} from '../ui/UnifiedErpUi';
import { SearchableSelect } from '../SearchableSelect';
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

  const [search, setSearch] = useState('');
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

  const assetOptions = useMemo(
    () => [
      { value: '', label: 'همه تجهیزات / بر اساس دسته‌بندی' },
      ...slice.assets.map((a) => ({
        value: a.id,
        label: a.name,
        subLabel: toPersianDigits(a.assetCode),
      })),
    ],
    [slice.assets]
  );

  const categoryOptions = useMemo(
    () => [
      { value: '', label: 'بدون دسته‌بندی مشخص' },
      ...slice.categories.map((c) => ({ value: c.id, label: c.name, subLabel: c.code })),
    ],
    [slice.categories]
  );

  const filteredPlans = useMemo(() => {
    if (!search.trim()) return slice.pmPlans;
    return slice.pmPlans.filter((p) =>
      matchPersianString(`${p.code} ${p.title} ${assetById(p.assetId)?.name || ''} ${catName(p.categoryId)}`, search)
    );
  }, [slice.pmPlans, search]);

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

  const handleSave = () => {
    if (isPeriodLocked || !title.trim()) {
      toast.warning('عنوان برنامه PM الزامی است.');
      return;
    }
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
      <UnifiedToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="جستجوی کد، عنوان برنامه یا تجهیز..."
        extraSecondaryActions={
          !isPeriodLocked ? (
            <ErpButton
              variant="secondary"
              size="md"
              icon={<Sparkles className="w-4 h-4 text-rose-600 dark:text-rose-400" />}
              onClick={handleLoadStarterTemplates}
            >
              افزودن الگوهای استاندارد گاتان
            </ErpButton>
          ) : undefined
        }
        onAdd={!isPeriodLocked ? () => setShowForm(true) : undefined}
        addLabel="برنامه PM جدید"
      />

      {filteredPlans.length === 0 ? (
        <EmptyPeriodState
          icon={CalendarCheck2}
          title="برنامه نگهداری پیشگیرانه در این دوره تعریف نشده است"
          description="می‌توانید برنامه جدید ثبت کنید یا الگوهای آماده (اسپرسو، هود، کندانسور، فر، میکسر و ترازوی دیبال) را با یک کلیک بارگذاری نمایید."
          onAdd={!isPeriodLocked ? () => setShowForm(true) : undefined}
          addLabel="برنامه PM جدید"
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredPlans.map((plan) => {
            const due = getPmDueState(plan, today);
            const existingWo = hasExistingPmWorkOrder(slice.workOrders, plan);
            const asset = assetById(plan.assetId);
            return (
              <div
                key={plan.id}
                className={`bg-white dark:bg-slate-900 border rounded-2xl p-4 space-y-2.5 shadow-xs ${
                  due.state === 'overdue'
                    ? 'border-rose-300 dark:border-rose-800'
                    : due.state === 'due_soon'
                      ? 'border-amber-300 dark:border-amber-800'
                      : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-black text-slate-900 dark:text-slate-100">{plan.title}</div>
                    <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                      {plan.code} · {PM_CADENCE_LABELS[plan.cadence]} · {asset ? asset.name : catName(plan.categoryId)}
                    </div>
                  </div>
                  <StatusText
                    tone={due.state === 'overdue' ? 'danger' : due.state === 'due_soon' ? 'warning' : 'success'}
                  >
                    {due.state === 'overdue'
                      ? `عقب‌افتاده (${toPersianDigits(Math.abs(due.daysUntilDue))} روز)`
                      : due.state === 'due_soon'
                        ? `نزدیک (${toPersianDigits(plan.nextDueDate)})`
                        : toPersianDigits(plan.nextDueDate)}
                  </StatusText>
                </div>

                <div className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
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

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <ErpButton
                    variant={existingWo ? 'secondary' : 'primary'}
                    size="sm"
                    disabled={isPeriodLocked}
                    onClick={() => handleCreateWoFromPm(plan)}
                  >
                    {existingWo ? `مشاهده دستور کار (${existingWo.workOrderNumber || 'باز'})` : 'ایجاد دستور کار از برنامه PM'}
                  </ErpButton>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onPrint({ type: 'pm_checklist', plan })}
                      className="w-8 h-8 inline-flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                      title="چاپ چک‌لیست"
                    >
                      <Printer className="h-4 w-4" />
                    </button>
                    {!isPeriodLocked && (
                      <button
                        type="button"
                        onClick={() => handleDelete(plan)}
                        className="w-8 h-8 inline-flex items-center justify-center rounded-lg hover:bg-rose-50 dark:hover:bg-rose-500/10 text-rose-500 cursor-pointer"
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

      {/* Create PM Modal */}
      <UnifiedModal
        open={showForm}
        onClose={() => setShowForm(false)}
        title="تعریف برنامه نگهداری پیشگیرانه (PM)"
        icon={CalendarCheck2}
        maxWidth="lg"
        onSave={handleSave}
        saveLabel="ذخیره برنامه"
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block font-bold mb-1">کد برنامه</label>
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="PM-001" className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
            </div>
            <div className="col-span-2">
              <label className="block font-bold mb-1">عنوان برنامه *</label>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="مثلاً رسوب‌زدایی اسپرسو" className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-bold mb-1">تجهیز مشخص (اختیاری)</label>
              <SearchableSelect
                options={assetOptions}
                value={assetId}
                onChange={setAssetId}
                placeholder="انتخاب تجهیز..."
                searchPlaceholder="جستجوی تجهیز..."
              />
            </div>
            <div>
              <label className="block font-bold mb-1">دسته‌بندی (اختیاری)</label>
              <SearchableSelect
                options={categoryOptions}
                value={categoryId}
                onChange={setCategoryId}
                placeholder="انتخاب دسته‌بندی..."
                searchPlaceholder="جستجوی دسته‌بندی..."
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block font-bold mb-1">تناوب</label>
              <select value={cadence} onChange={(e) => setCadence(e.target.value as MaintenancePmCadence)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                {Object.entries(PM_CADENCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">تاریخ سررسید</label>
              <input value={nextDueDate} onChange={(e) => setNextDueDate(e.target.value)} placeholder="1404/01/15" className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
            </div>
            <div>
              <label className="block font-bold mb-1">زمان (دقیقه)</label>
              <input type="number" min="5" value={estimatedMinutes} onChange={(e) => setEstimatedMinutes(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 tabular-nums" />
            </div>
          </div>
          <div>
            <label className="block font-bold mb-1">مسئول پیش‌فرض</label>
            <input value={assignedTechnicianName} onChange={(e) => setAssignedTechnicianName(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
          <div>
            <label className="block font-bold mb-1">آیتم‌های چک‌لیست (هر آیتم در یک خط)</label>
            <textarea rows={4} value={checklistText} onChange={(e) => setChecklistText(e.target.value)} placeholder={'تمیز کردن فیلتر\nبررسی نشتی\nتست عملکرد'} className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950" />
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};
