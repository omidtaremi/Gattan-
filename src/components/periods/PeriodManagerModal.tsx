/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Calendar,
  CheckCircle2,
  Copy,
  FolderKanban,
  Lock,
  LockOpen,
  Plus,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { AppDatabase, Period, User } from '../../types';
import {
  createBlankPeriod,
  findOverlappingPeriods,
  getPeriodRecordCounts,
  inspectPeriodIntegrity,
  repairPeriodIntegrity,
  setDefaultPeriod,
} from '../../utils/periodIsolation';
import {
  executeFullPeriodCopy,
  getPeriodRecordSummary,
  type FullPeriodCopyScope,
} from '../../utils/periodCopyEngine';
import { toEnglishDigits, toPersianDigits } from '../../utils/persianUtils';
import { isAdminUser } from '../../shared/rbac';
import {
  lockPeriodApi,
  setDefaultPeriodApi,
  unlockPeriodApi,
} from '../../services/periodApiService';
import { useErpFeedback } from '../ui/ToastContext';
import { OpeningPeriodWizard } from './OpeningPeriodWizard';

interface PeriodManagerModalProps {
  isOpen: boolean;
  initialTab?: 'periods' | 'opening' | 'full_copy' | 'integrity';
  db: AppDatabase;
  activePeriodId: string;
  currentUser: User;
  serverMode: 'postgres' | 'local';
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onSelectPeriod: (periodId: string) => void;
  onOpenCleanupModal: (period: Period) => void;
  renderShamsiDatePicker: (
    id: string,
    label: string,
    value: string,
    onChange: (val: string) => void
  ) => React.ReactNode;
  onClose: () => void;
}

export const PeriodManagerModal: React.FC<PeriodManagerModalProps> = ({
  isOpen,
  initialTab = 'periods',
  db,
  activePeriodId,
  currentUser,
  serverMode,
  onUpdateDatabase,
  onSelectPeriod,
  onOpenCleanupModal,
  renderShamsiDatePicker,
  onClose,
}) => {
  const toast = useErpFeedback();
  const isAdmin = isAdminUser(currentUser);
  const [activeTab, setActiveTab] = useState<'periods' | 'opening' | 'full_copy' | 'integrity'>(initialTab);

  // Create period form state
  const [newPeriodName, setNewPeriodName] = useState('');
  const [newPeriodStartDate, setNewPeriodStartDate] = useState('1405/01/01');
  const [newPeriodEndDate, setNewPeriodEndDate] = useState('1405/12/29');
  const [makeNewDefault, setMakeNewDefault] = useState(false);
  const [switchMeToNew, setSwitchMeToNew] = useState(false);

  // Edit period state
  const [editingPeriod, setEditingPeriod] = useState<Period | null>(null);
  const [editPeriodName, setEditPeriodName] = useState('');
  const [editPeriodStartDate, setEditPeriodStartDate] = useState('');
  const [editPeriodEndDate, setEditPeriodEndDate] = useState('');

  // Lock / Unlock modal state
  const [lockActionTarget, setLockActionTarget] = useState<{
    period: Period;
    mode: 'lock' | 'unlock';
  } | null>(null);
  const [lockReasonInput, setLockReasonInput] = useState('');
  const [busyPeriodId, setBusyPeriodId] = useState<string | null>(null);

  // Full copy state
  const [fullCopySourceId, setFullCopySourceId] = useState<string>(activePeriodId || db.periods[0]?.id || '');
  const [fullCopyTargetId, setFullCopyTargetId] = useState<string>(
    db.periods.find((p) => p.id !== (activePeriodId || db.periods[0]?.id) && !p.isLocked)?.id || ''
  );
  const [fullCopyScope, setFullCopyScope] = useState<FullPeriodCopyScope>('all');
  const [fullCopyMode, setFullCopyMode] = useState<'replace' | 'append'>('append');
  const [fullCopyConfirmText, setFullCopyConfirmText] = useState('');

  // Integrity repair target
  const openPeriods = useMemo(() => (db.periods || []).filter((p) => !p.isLocked), [db.periods]);
  const [repairTargetPeriodId, setRepairTargetPeriodId] = useState<string>(
    openPeriods.find((p) => p.isDefault)?.id || openPeriods[0]?.id || ''
  );

  const newOverlappingPeriods = useMemo(
    () => findOverlappingPeriods(db.periods, newPeriodStartDate, newPeriodEndDate),
    [db.periods, newPeriodStartDate, newPeriodEndDate]
  );

  const editOverlappingPeriods = useMemo(
    () =>
      editingPeriod
        ? findOverlappingPeriods(db.periods, editPeriodStartDate, editPeriodEndDate, editingPeriod.id)
        : [],
    [db.periods, editingPeriod, editPeriodStartDate, editPeriodEndDate]
  );

  const integrityReport = useMemo(() => inspectPeriodIntegrity(db), [db]);

  if (!isOpen) return null;

  const handleCreatePeriod = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) {
      toast.warning('فقط مدیر ارشد مجاز به ایجاد دوره مالی جدید است.');
      return;
    }
    if (!newPeriodName.trim()) return;

    const { updatedDb, period: newPeriod } = createBlankPeriod(db, {
      name: newPeriodName.trim(),
      startDate: toEnglishDigits(newPeriodStartDate).trim() || '1405/01/01',
      endDate: toEnglishDigits(newPeriodEndDate).trim() || '1405/12/29',
      isDefault: makeNewDefault,
    });

    onUpdateDatabase(updatedDb);
    setNewPeriodName('');
    setMakeNewDefault(false);

    if (switchMeToNew) {
      onSelectPeriod(newPeriod.id);
    }

    toast.success(
      `دوره مالی «${newPeriod.name}» ایجاد شد (دوره فعال سایر کاربران بدون تغییر باقی ماند).`
    );
  };

  const handleSaveEditPeriod = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPeriod || !editPeriodName.trim()) return;
    if (editingPeriod.isLocked) {
      toast.error('این دوره قفل شده است؛ برای ویرایش ابتدا باید آن را بازگشایی کنید.');
      return;
    }

    const updatedPeriods = db.periods.map((p) =>
      p.id === editingPeriod.id
        ? {
            ...p,
            name: editPeriodName.trim(),
            startDate: toEnglishDigits(editPeriodStartDate).trim() || p.startDate,
            endDate: toEnglishDigits(editPeriodEndDate).trim() || p.endDate,
          }
        : p
    );
    onUpdateDatabase({ ...db, periods: updatedPeriods });
    setEditingPeriod(null);
    toast.success('مشخصات دوره مالی با موفقیت به‌روزرسانی شد.');
  };

  const handleSetDefault = async (period: Period) => {
    if (!isAdmin) {
      toast.warning('فقط مدیر ارشد مجاز به تعیین دوره پیش‌فرض سیستم است.');
      return;
    }
    setBusyPeriodId(period.id);
    try {
      if (serverMode === 'postgres') {
        const res = await setDefaultPeriodApi(period.id);
        if (!res.ok) {
          toast.error(res.error || 'خطا در تعیین دوره پیش‌فرض سیستم.');
          return;
        }
        if (res.periods) {
          onUpdateDatabase({ ...db, periods: res.periods });
        } else {
          onUpdateDatabase(setDefaultPeriod(db, period.id));
        }
      } else {
        onUpdateDatabase(setDefaultPeriod(db, period.id));
      }
      toast.success(`«${period.name}» به‌عنوان دوره پیش‌فرض سیستم ثبت شد.`);
    } finally {
      setBusyPeriodId(null);
    }
  };

  const handleConfirmLockUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lockActionTarget || !isAdmin) return;
    const { period, mode } = lockActionTarget;
    const cleanReason = lockReasonInput.trim();
    if (mode === 'unlock' && !cleanReason) {
      toast.warning('ثبت علت بازگشایی دوره مالی در گزارش ممیزی (Audit Log) الزامی است.');
      return;
    }

    setBusyPeriodId(period.id);
    try {
      const nowIso = new Date().toISOString();
      const actorName = currentUser.fullName || currentUser.name || currentUser.username;

      if (serverMode === 'postgres') {
        const res =
          mode === 'lock'
            ? await lockPeriodApi(period.id, cleanReason || 'قفل دوره توسط مدیر سیستم')
            : await unlockPeriodApi(period.id, cleanReason);
        if (!res.ok) {
          toast.error(res.error || 'عملیات قفل/بازگشایی دوره ناموفق بود.');
          return;
        }
        if (res.periods) {
          onUpdateDatabase({ ...db, periods: res.periods });
        }
      } else {
        const nextPeriods = db.periods.map((p) => {
          if (p.id !== period.id) return p;
          if (mode === 'lock') {
            return {
              ...p,
              isLocked: true,
              lockedAt: nowIso,
              lockedBy: actorName,
              lockReason: cleanReason || 'قفل دوره توسط مدیر سیستم',
            };
          }
          return {
            ...p,
            isLocked: false,
            unlockedAt: nowIso,
            unlockedBy: actorName,
            lockReason: cleanReason,
          };
        });
        onUpdateDatabase({ ...db, periods: nextPeriods });
      }

      toast.success(
        mode === 'lock'
          ? `دوره مالی «${period.name}» قفل شد و اکنون در حالت فقط-خواندنی قرار دارد.`
          : `دوره مالی «${period.name}» با ثبت علت در گزارش ممیزی بازگشایی شد.`
      );
      setLockActionTarget(null);
      setLockReasonInput('');
    } finally {
      setBusyPeriodId(null);
    }
  };

  const handleExecuteFullCopy = (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullCopySourceId || !fullCopyTargetId || fullCopySourceId === fullCopyTargetId) {
      toast.warning('دوره مبدأ و مقصد باید معتبر و متفاوت باشند.');
      return;
    }
    const tgt = db.periods.find((p) => p.id === fullCopyTargetId);
    if (!tgt || tgt.isLocked) {
      toast.error('دوره مقصد قفل شده است؛ امکان کپی اطلاعات به دوره قفل وجود ندارد.');
      return;
    }
    const tgtSummary = getPeriodRecordSummary(db, fullCopyTargetId);
    const needsConfirm = fullCopyMode === 'replace' && tgtSummary.totalRecords > 0;
    if (needsConfirm && fullCopyConfirmText.trim() !== 'کپی کامل') {
      toast.warning('برای تأیید جایگزینی کامل، عبارت «کپی کامل» را وارد کنید.');
      return;
    }
    const res = executeFullPeriodCopy(db, {
      sourcePeriodId: fullCopySourceId,
      targetPeriodId: fullCopyTargetId,
      scope: fullCopyScope,
      mode: fullCopyMode,
    });
    onUpdateDatabase(res.updatedDb);
    setFullCopyConfirmText('');
    toast.success(
      `کپی کامل انجام شد: ${toPersianDigits(res.totalCopiedCount)} رکورد در ${toPersianDigits(res.sectionsCopiedCount)} بخش منتقل گردید.`
    );
  };

  const handleRepairIntegrity = (action: 'reassign' | 'purge') => {
    if (!isAdmin) return;
    const res = repairPeriodIntegrity(db, {
      action,
      targetPeriodId: action === 'reassign' ? repairTargetPeriodId : undefined,
      repairCapabilities: true,
    });
    onUpdateDatabase(res.updatedDb);
    toast.success(
      `اصلاح انجام شد: ${toPersianDigits(res.affectedRecords)} رکورد نامعتبر و ${toPersianDigits(res.repairedCapabilities)} ردیف ماتریس توانمندی همگام‌سازی گردید.`
    );
  };

  return (
    <div
      className="fixed inset-0 overflow-y-auto bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 z-50 font-sans"
      dir="rtl"
    >
      <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-2xl bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 shadow-2xl text-slate-900 dark:text-zinc-100">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-zinc-800">
          <div>
            <h3 className="text-sm font-black flex items-center gap-2 text-slate-900 dark:text-white">
              <FolderKanban className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
              <span>مدیریت دوره‌های مالی، قفل سراسری و عملیات اول دوره</span>
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
              تفکیک کامل دوره‌ها، تعیین دوره پیش‌فرض سیستم، قفل/بازگشایی هماهنگ با حسابداری و صدور سند افتتاحیه مالی و انبار
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
            title="بستن"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-1 px-5 pt-2 border-b border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/40">
          <button
            type="button"
            onClick={() => setActiveTab('periods')}
            className={`px-3.5 py-2.5 text-xs font-bold border-b-2 flex items-center gap-1.5 cursor-pointer transition-colors ${
              activeTab === 'periods'
                ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400'
                : 'border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Calendar className="h-3.5 w-3.5" />
            <span>دوره‌ها، پیش‌فرض و قفل ({toPersianDigits(db.periods.length)})</span>
          </button>

          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('opening')}
              className={`px-3.5 py-2.5 text-xs font-bold border-b-2 flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'opening'
                  ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400'
                  : 'border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              <span>عملیات اول دوره (سند افتتاحیه)</span>
            </button>
          )}

          {isAdmin && db.periods.length >= 2 && (
            <button
              type="button"
              onClick={() => setActiveTab('full_copy')}
              className={`px-3.5 py-2.5 text-xs font-bold border-b-2 flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'full_copy'
                  ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400'
                  : 'border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              <Copy className="h-3.5 w-3.5" />
              <span>کپی کامل دوره به دوره</span>
            </button>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('integrity')}
              className={`px-3.5 py-2.5 text-xs font-bold border-b-2 flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'integrity'
                  ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400'
                  : 'border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              {integrityReport.isHealthy ? (
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
              )}
              <span>
                سلامت دوره‌ها
                {!integrityReport.isHealthy && ` (${toPersianDigits(integrityReport.totalInvalidRecords + integrityReport.capabilityIssues.length)})`}
              </span>
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-5 space-y-5">
          {/* TAB 1: Periods List, Default, Lock/Unlock & Create */}
          {activeTab === 'periods' && (
            <div className="space-y-5">
              {/* Lock / Unlock Confirmation Box */}
              {lockActionTarget && (
                <form
                  onSubmit={handleConfirmLockUnlock}
                  className={`p-4 rounded-2xl border space-y-3 ${
                    lockActionTarget.mode === 'lock'
                      ? 'border-rose-300 dark:border-rose-700/60 bg-rose-50/70 dark:bg-rose-950/30'
                      : 'border-amber-300 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/30'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-black flex items-center gap-2 text-slate-900 dark:text-white">
                      {lockActionTarget.mode === 'lock' ? (
                        <Lock className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                      ) : (
                        <LockOpen className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                      )}
                      <span>
                        {lockActionTarget.mode === 'lock'
                          ? `قفل کردن دوره مالی «${lockActionTarget.period.name}»`
                          : `بازگشایی دوره مالی قفل‌شده «${lockActionTarget.period.name}»`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setLockActionTarget(null);
                        setLockReasonInput('');
                      }}
                      className="text-[11px] font-bold text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      انصراف
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-700 dark:text-zinc-300 leading-5">
                    {lockActionTarget.mode === 'lock'
                      ? 'با قفل کردن این دوره، دسترسی تمام کاربران (حتی مدیر ارشد) و همچنین همگام‌سازی‌های خودکار سپیدار، سامان و ایجنت چاپ به حالت فقط-خواندنی (Read-Only) تغییر می‌یابد و با کنترل دوره حسابداری همگام می‌شود.'
                      : 'برای بازگشایی دوره قفل‌شده، ثبت علت الزامی است و این اقدام با نام شما و زمان دقیق در گزارش ممیزی (Audit Log) ثبت خواهد شد.'}
                  </p>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">
                      {lockActionTarget.mode === 'lock' ? 'توضیح / علت قفل کردن دوره (اختیاری)' : 'علت بازگشایی دوره (الزامی برای Audit Log) *'}
                    </label>
                    <input
                      type="text"
                      required={lockActionTarget.mode === 'unlock'}
                      value={lockReasonInput}
                      onChange={(e) => setLockReasonInput(e.target.value)}
                      placeholder={
                        lockActionTarget.mode === 'lock'
                          ? 'مثال: اتمام سال مالی ۱۴۰۴ و تأیید نهایی حسابداری'
                          : 'مثال: اصلاح فاکتور خرید شماره ۱۰۴۵ پس از بررسی حسابرس'
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={busyPeriodId === lockActionTarget.period.id}
                      className={`px-4 py-2 rounded-xl text-white text-xs font-black cursor-pointer disabled:opacity-50 ${
                        lockActionTarget.mode === 'lock'
                          ? 'bg-rose-600 hover:bg-rose-500'
                          : 'bg-amber-600 hover:bg-amber-500'
                      }`}
                    >
                      {lockActionTarget.mode === 'lock' ? 'تأیید و قفل سراسری دوره' : 'تأیید بازگشایی و ثبت در Audit Log'}
                    </button>
                  </div>
                </form>
              )}

              {/* Edit Period Form */}
              {editingPeriod && (
                <form
                  onSubmit={handleSaveEditPeriod}
                  className="p-4 rounded-2xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/40 dark:bg-zinc-900/50 space-y-3"
                >
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-zinc-800 pb-2">
                    <span className="text-xs font-black text-indigo-700 dark:text-indigo-300">
                      ویرایش دوره: {editingPeriod.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingPeriod(null)}
                      className="text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      انصراف
                    </button>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-zinc-400 mb-1">نام دوره مالی</label>
                    <input
                      type="text"
                      required
                      value={editPeriodName}
                      onChange={(e) => setEditPeriodName(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs font-bold"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {renderShamsiDatePicker('pm-edit-start', 'تاریخ شروع دوره', editPeriodStartDate, setEditPeriodStartDate)}
                    {renderShamsiDatePicker('pm-edit-end', 'تاریخ پایان دوره', editPeriodEndDate, setEditPeriodEndDate)}
                  </div>
                  {editOverlappingPeriods.length > 0 && (
                    <div className="p-2.5 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300 flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      <span>
                        هشدار هم‌پوشانی تاریخ با دوره: {editOverlappingPeriods.map((p) => `«${p.name}»`).join('، ')}
                      </span>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
                    >
                      ذخیره تغییرات
                    </button>
                  </div>
                </form>
              )}

              {/* Existing Periods Table */}
              <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800 text-[11px]">
                    <tr>
                      <th className="py-2.5 px-3 font-bold">نام دوره مالی</th>
                      <th className="py-2.5 px-3 font-bold">بازه تاریخ (شمسی)</th>
                      <th className="py-2.5 px-3 font-bold">وضعیت</th>
                      <th className="py-2.5 px-3 font-bold text-center">تعداد رکورد</th>
                      <th className="py-2.5 px-3 font-bold text-left">عملیات مدیریت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/80">
                    {db.periods.map((p) => {
                      const counts = getPeriodRecordCounts(db, p.id);
                      const isCurrent = p.id === activePeriodId;
                      return (
                        <tr
                          key={p.id}
                          className={`hover:bg-slate-50/80 dark:hover:bg-zinc-900/40 ${
                            isCurrent ? 'bg-emerald-50/40 dark:bg-emerald-950/15' : ''
                          }`}
                        >
                          <td className="py-2.5 px-3">
                            <div className="font-black text-slate-900 dark:text-zinc-100 flex items-center gap-1.5">
                              <span>{p.name}</span>
                              {isCurrent && (
                                <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">(فعال در این مرورگر)</span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-400 dark:text-zinc-500 font-mono mt-0.5">
                              شناسه: {p.id}
                              {p.lockedBy && p.isLocked ? ` · قفل توسط ${p.lockedBy}` : ''}
                              {p.openingImportMeta ? ` · افتتاحیه از ${p.openingImportMeta.sourcePeriodName || p.openingImportMeta.sourcePeriodId}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 tabular-nums text-[11px] font-bold text-slate-700 dark:text-zinc-300 whitespace-nowrap">
                            {toPersianDigits(p.startDate || '—')} تا {toPersianDigits(p.endDate || '—')}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap text-[11px] font-bold">
                            <div className="flex items-center gap-2">
                              {p.isLocked ? (
                                <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-400">
                                  <Lock className="h-3.5 w-3.5" />
                                  <span>قفل‌شده</span>
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                                  <LockOpen className="h-3.5 w-3.5" />
                                  <span>باز</span>
                                </span>
                              )}
                              {p.isDefault && (
                                <>
                                  <span className="text-slate-300 dark:text-zinc-700">·</span>
                                  <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                                    <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-500" />
                                    <span>پیش‌فرض سیستم</span>
                                  </span>
                                </>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-center tabular-nums font-bold text-slate-700 dark:text-zinc-300">
                            {toPersianDigits(counts.total)}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex items-center justify-end gap-1">
                              {!isCurrent && (
                                <button
                                  type="button"
                                  onClick={() => onSelectPeriod(p.id)}
                                  className="px-2 py-1 rounded-lg border border-slate-300 dark:border-zinc-700 text-[10.5px] font-bold text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                                >
                                  انتخاب
                                </button>
                              )}
                              {isAdmin && !p.isDefault && (
                                <button
                                  type="button"
                                  disabled={busyPeriodId === p.id}
                                  onClick={() => handleSetDefault(p)}
                                  className="px-2 py-1 rounded-lg border border-amber-300 dark:border-amber-700/60 text-[10.5px] font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer disabled:opacity-40"
                                  title="تعیین به‌عنوان دوره پیش‌فرض برای کاربران جدید"
                                >
                                  پیش‌فرض
                                </button>
                              )}
                              {isAdmin && (
                                <button
                                  type="button"
                                  disabled={busyPeriodId === p.id}
                                  onClick={() => {
                                    setLockActionTarget({
                                      period: p,
                                      mode: p.isLocked ? 'unlock' : 'lock',
                                    });
                                    setLockReasonInput('');
                                  }}
                                  className={`px-2 py-1 rounded-lg border text-[10.5px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                                    p.isLocked
                                      ? 'border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                                      : 'border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                                  }`}
                                >
                                  {p.isLocked ? <LockOpen className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                                  <span>{p.isLocked ? 'بازگشایی' : 'قفل'}</span>
                                </button>
                              )}
                              {isAdmin && !p.isLocked && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingPeriod(p);
                                    setEditPeriodName(p.name);
                                    setEditPeriodStartDate(p.startDate || '1405/01/01');
                                    setEditPeriodEndDate(p.endDate || '1405/12/29');
                                  }}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                                  title="ویرایش دوره"
                                >
                                  <Settings className="h-3.5 w-3.5" />
                                </button>
                              )}
                              {isAdmin && !p.isLocked && db.periods.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => onOpenCleanupModal(p)}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
                                  title="پاکسازی و حذف دوره"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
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

              {/* Create New Period Form (Admin-only) */}
              {isAdmin && !editingPeriod && (
                <form
                  onSubmit={handleCreatePeriod}
                  className="p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-900/40 space-y-3.5"
                >
                  <div className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Plus className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    <span>تعریف دوره مالی جدید (کاملاً ایزوله و بدون تغییر دوره سایر کاربران)</span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 dark:text-zinc-400 mb-1">
                        نام دوره مالی جدید *
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="مثال: سال مالی ۱۴۰۶"
                        value={newPeriodName}
                        onChange={(e) => setNewPeriodName(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs font-bold text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div>
                      {renderShamsiDatePicker('pm-new-start', 'تاریخ شروع دوره', newPeriodStartDate, setNewPeriodStartDate)}
                    </div>
                    <div>
                      {renderShamsiDatePicker('pm-new-end', 'تاریخ پایان دوره', newPeriodEndDate, setNewPeriodEndDate)}
                    </div>
                  </div>

                  {newOverlappingPeriods.length > 0 && (
                    <div className="p-2.5 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/35 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      <span>
                        <strong>هشدار هم‌پوشانی بازه تاریخ:</strong> تاریخ انتخاب‌شده با{' '}
                        {newOverlappingPeriods
                          .map(
                            (p) =>
                              `«${p.name}» (${toPersianDigits(p.startDate || '')} تا ${toPersianDigits(p.endDate || '')})`
                          )
                          .join(' و ')}{' '}
                        هم‌پوشانی دارد. لطفاً پیش از ایجاد، بازه تاریخ را بررسی کنید.
                      </span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-4 text-[11px] font-bold text-slate-700 dark:text-zinc-300">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={makeNewDefault}
                          onChange={(e) => setMakeNewDefault(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        <span>تعیین به‌عنوان دوره پیش‌فرض سیستم</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={switchMeToNew}
                          onChange={(e) => setSwitchMeToNew(e.target.checked)}
                          className="accent-emerald-600"
                        />
                        <span>ورود مرورگر من به دوره جدید پس از ساخت</span>
                      </label>
                    </div>
                    <button
                      type="submit"
                      className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black cursor-pointer shadow"
                    >
                      ایجاد دوره جدید
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* TAB 2: Opening Period Wizard */}
          {activeTab === 'opening' && isAdmin && (
            <OpeningPeriodWizard
              db={db}
              activePeriodId={activePeriodId}
              currentUser={currentUser}
              serverMode={serverMode}
              onUpdateDatabase={onUpdateDatabase}
              onSelectPeriod={onSelectPeriod}
              onClose={onClose}
            />
          )}

          {/* TAB 3: Full Period Copy (Backward-Compatible) */}
          {activeTab === 'full_copy' && isAdmin && (
            <form onSubmit={handleExecuteFullCopy} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">از دوره (مبدأ)</label>
                  <select
                    value={fullCopySourceId}
                    onChange={(e) => setFullCopySourceId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs font-bold"
                  >
                    {db.periods.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">به دوره (مقصد — فقط باز)</label>
                  <select
                    value={fullCopyTargetId}
                    onChange={(e) => setFullCopyTargetId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs font-bold"
                  >
                    <option value="">-- انتخاب دوره باز --</option>
                    {openPeriods
                      .filter((p) => p.id !== fullCopySourceId)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">دامنه کپی</label>
                  <select
                    value={fullCopyScope}
                    onChange={(e) => setFullCopyScope(e.target.value as FullPeriodCopyScope)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs"
                  >
                    <option value="master_only">فقط اطلاعات پایه و تنظیمات (توصیه‌شده)</option>
                    <option value="all">کپی کامل تمام اطلاعات عملیاتی و پایه</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300 mb-1">نحوه اعمال</label>
                  <select
                    value={fullCopyMode}
                    onChange={(e) => setFullCopyMode(e.target.value as 'replace' | 'append')}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs"
                  >
                    <option value="append">ادغام (افزودن موارد جدید بدون حذف)</option>
                    <option value="replace">جایگزینی کامل دوره مقصد</option>
                  </select>
                </div>
              </div>

              {fullCopyMode === 'replace' && fullCopyTargetId && getPeriodRecordSummary(db, fullCopyTargetId).totalRecords > 0 && (
                <div className="p-3 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 space-y-2 text-[11px] text-rose-800 dark:text-rose-200">
                  <div className="font-bold">برای تأیید جایگزینی کامل، عبارت «کپی کامل» را وارد کنید:</div>
                  <input
                    type="text"
                    value={fullCopyConfirmText}
                    onChange={(e) => setFullCopyConfirmText(e.target.value)}
                    placeholder="کپی کامل"
                    className="w-full px-3 py-1.5 rounded-lg border border-rose-400 bg-white dark:bg-zinc-950 text-xs font-bold"
                  />
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-black cursor-pointer"
                >
                  اجرای کپی کامل
                </button>
              </div>
            </form>
          )}

          {/* TAB 4: Period Isolation Integrity Inspector & Cleaner */}
          {activeTab === 'integrity' && isAdmin && (
            <div className="space-y-4">
              {integrityReport.isHealthy ? (
                <div className="p-4 rounded-2xl border border-emerald-300 dark:border-emerald-800/60 bg-emerald-50 dark:bg-emerald-950/25 flex items-center gap-3">
                  <CheckCircle2 className="h-6 w-6 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <div>
                    <div className="text-xs font-black text-emerald-900 dark:text-emerald-200">
                      ایزوله‌سازی تمامی کالکشن‌ها و ماتریس توانمندی سالم است
                    </div>
                    <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80 mt-0.5">
                      هیچ رکوردی با شناسه دوره نامعتبر (مانند 1405-01 یا خالی) و هیچ مغایرتی در personnelCapabilitiesByPeriod شناسایی نشد.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="p-3.5 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <strong>مغایرت ایزوله‌سازی شناسایی شد:</strong>{' '}
                      {toPersianDigits(integrityReport.totalInvalidRecords)} رکورد با شناسه دوره نامعتبر/خالی،{' '}
                      {toPersianDigits(integrityReport.orphanMapKeys.length)} کلید تنظیمات بدون دوره، و{' '}
                      {toPersianDigits(integrityReport.capabilityIssues.length)} دوره نیازمند همگام‌سازی ماتریس توانمندی.
                    </div>
                  </div>

                  {integrityReport.invalidCollectionIssues.length > 0 && (
                    <div className="rounded-xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
                      <table className="w-full text-[11px] text-right">
                        <thead className="bg-slate-50 dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 border-b border-slate-200 dark:border-zinc-800">
                          <tr>
                            <th className="py-2 px-3 font-bold">کالکشن</th>
                            <th className="py-2 px-3 font-bold">شناسه دوره نامعتبر</th>
                            <th className="py-2 px-3 font-bold text-center">تعداد رکورد</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                          {integrityReport.invalidCollectionIssues.map((iss, idx) => (
                            <tr key={`${iss.collection}-${iss.periodId}-${idx}`}>
                              <td className="py-2 px-3 font-mono text-slate-800 dark:text-zinc-200">{iss.collection}</td>
                              <td className="py-2 px-3 font-mono text-rose-600 dark:text-rose-400">{iss.periodId}</td>
                              <td className="py-2 px-3 text-center tabular-nums font-bold">{toPersianDigits(iss.count)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {integrityReport.capabilityIssues.length > 0 && (
                    <div className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/40 space-y-1.5 text-[11px]">
                      <div className="font-black text-slate-800 dark:text-zinc-200">مغایرت‌های ماتریس توانمندی پرسنل:</div>
                      {integrityReport.capabilityIssues.map((ci) => (
                        <div key={ci.periodId} className="text-slate-600 dark:text-zinc-400">
                          • دوره «{ci.periodName}»: {toPersianDigits(ci.missingInMapCount)} پرسنل نیازمند بازیابی در نقشه دوره،{' '}
                          {toPersianDigits(ci.staleSectionRefsCount)} ارجاع بخش تولید نیازمند نگاشت.
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="p-4 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex flex-wrap items-end justify-between gap-3">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300">
                        انتساب رکوردهای نامعتبر به دوره باز:
                      </label>
                      <select
                        value={repairTargetPeriodId}
                        onChange={(e) => setRepairTargetPeriodId(e.target.value)}
                        className="px-3 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs font-bold"
                      >
                        {openPeriods.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!repairTargetPeriodId}
                        onClick={() => handleRepairIntegrity('reassign')}
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Wrench className="h-3.5 w-3.5" />
                        <span>انتساب به دوره منتخب و ترمیم توانمندی</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRepairIntegrity('purge')}
                        className="px-3.5 py-2 rounded-xl border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-bold cursor-pointer"
                      >
                        پاکسازی رکوردهای نامعتبر
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
