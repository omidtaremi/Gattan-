/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  Scale,
  ShieldAlert,
} from 'lucide-react';
import type { AppDatabase, User } from '../../types';
import { COPY_SECTION_META, type CopySectionKey } from '../../utils/periodCopyEngine';
import {
  ALL_OPENING_MASTER_SECTIONS,
  OPENING_MASTER_GROUPS,
  applyOperationalOpeningImport,
  buildOpeningPeriodPreview,
  type ExistingOpeningInfo,
  type OpeningFinancialRow,
  type OpeningInventoryRow,
} from '../../utils/periodOpeningEngine';
import { formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import {
  executeOpeningPeriodApi,
  previewOpeningPeriodApi,
} from '../../services/periodApiService';
import { useErpFeedback } from '../ui/ToastContext';

interface OpeningPeriodWizardProps {
  db: AppDatabase;
  activePeriodId: string;
  currentUser: User;
  serverMode: 'postgres' | 'local';
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onSelectPeriod: (periodId: string) => void;
  onClose: () => void;
}

type WizardStep = 1 | 2 | 3 | 4;

export const OpeningPeriodWizard: React.FC<OpeningPeriodWizardProps> = ({
  db,
  activePeriodId,
  currentUser,
  serverMode,
  onUpdateDatabase,
  onSelectPeriod,
  onClose,
}) => {
  const toast = useErpFeedback();
  const periods = db.periods || [];
  const openPeriods = useMemo(() => periods.filter((p) => !p.isLocked), [periods]);

  const initialTargetId = useMemo(() => {
    const activeOpen = openPeriods.find((p) => p.id === activePeriodId);
    if (activeOpen) return activeOpen.id;
    return openPeriods[openPeriods.length - 1]?.id || '';
  }, [openPeriods, activePeriodId]);

  const initialSourceId = useMemo(() => {
    const other = periods.find((p) => p.id !== initialTargetId);
    return other?.id || '';
  }, [periods, initialTargetId]);

  const [step, setStep] = useState<WizardStep>(1);
  const [sourcePeriodId, setSourcePeriodId] = useState<string>(initialSourceId);
  const [targetPeriodId, setTargetPeriodId] = useState<string>(initialTargetId);

  const [selectedMasterSections, setSelectedMasterSections] = useState<CopySectionKey[]>(
    () => [...ALL_OPENING_MASTER_SECTIONS]
  );
  const [includeFinancialOpening, setIncludeFinancialOpening] = useState<boolean>(true);
  const [includeInventoryOpening, setIncludeInventoryOpening] = useState<boolean>(true);
  const [includeOpenMaintenanceWork, setIncludeOpenMaintenanceWork] = useState<boolean>(false);

  const [loadingServerPreview, setLoadingServerPreview] = useState<boolean>(false);
  const [serverFinancialRows, setServerFinancialRows] = useState<OpeningFinancialRow[] | undefined>(undefined);
  const [serverInventoryRows, setServerInventoryRows] = useState<OpeningInventoryRow[] | undefined>(undefined);
  const [serverExistingOpening, setServerExistingOpening] = useState<Partial<ExistingOpeningInfo> | undefined>(undefined);
  const [previewSubTab, setPreviewSubTab] = useState<'master' | 'financial' | 'inventory'>('master');
  const [confirmReplaceExisting, setConfirmReplaceExisting] = useState<boolean>(false);
  const [executing, setExecuting] = useState<boolean>(false);

  const [executionResult, setExecutionResult] = useState<{
    copiedMasterCount: number;
    skippedDuplicateCount: number;
    financialAccountsUpdated: number;
    financialSettlementsCreated: number;
    financialVoucherNo?: string;
    inventoryRowsCreated: number;
    inventoryMovementCount: number;
    targetPeriodId: string;
    targetPeriodName: string;
  } | null>(null);

  const sourcePeriod = periods.find((p) => p.id === sourcePeriodId);
  const targetPeriod = periods.find((p) => p.id === targetPeriodId);

  // Fetch server-side GL + Inventory Ledger preview whenever entering step 3 (or changing periods on step 3)
  useEffect(() => {
    if (step !== 3 || !sourcePeriodId || !targetPeriodId || sourcePeriodId === targetPeriodId) return;
    if (serverMode !== 'postgres') {
      setServerFinancialRows(undefined);
      setServerInventoryRows(undefined);
      setServerExistingOpening(undefined);
      return;
    }
    let cancelled = false;
    setLoadingServerPreview(true);
    previewOpeningPeriodApi(sourcePeriodId, targetPeriodId)
      .then((res) => {
        if (cancelled) return;
        if (res.ok) {
          setServerFinancialRows(res.serverFinancialRows);
          setServerInventoryRows(res.serverInventoryRows);
          setServerExistingOpening(res.serverExistingOpening);
        } else {
          setServerFinancialRows(undefined);
          setServerInventoryRows(undefined);
          setServerExistingOpening(undefined);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setServerFinancialRows(undefined);
          setServerInventoryRows(undefined);
          setServerExistingOpening(undefined);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingServerPreview(false);
      });
    return () => {
      cancelled = true;
    };
  }, [step, sourcePeriodId, targetPeriodId, serverMode]);

  const preview = useMemo(() => {
    if (!sourcePeriodId || !targetPeriodId || sourcePeriodId === targetPeriodId) return null;
    return buildOpeningPeriodPreview(db, {
      sourcePeriodId,
      targetPeriodId,
      selectedMasterSections,
      serverFinancialRows,
      serverInventoryRows,
      serverExistingOpening,
    });
  }, [
    db,
    sourcePeriodId,
    targetPeriodId,
    selectedMasterSections,
    serverFinancialRows,
    serverInventoryRows,
    serverExistingOpening,
  ]);

  const hasExistingOpeningConflict = Boolean(
    preview &&
      ((includeFinancialOpening && preview.existingOpening.hasFinancialOpening) ||
        (includeInventoryOpening && preview.existingOpening.hasInventoryOpening))
  );

  const toggleSection = (sec: CopySectionKey) => {
    setSelectedMasterSections((prev) =>
      prev.includes(sec) ? prev.filter((x) => x !== sec) : [...prev, sec]
    );
  };

  const toggleGroup = (sections: CopySectionKey[]) => {
    const allSelected = sections.every((s) => selectedMasterSections.includes(s));
    if (allSelected) {
      setSelectedMasterSections((prev) => prev.filter((s) => !sections.includes(s)));
    } else {
      setSelectedMasterSections((prev) => Array.from(new Set([...prev, ...sections])));
    }
  };

  const handleExecute = async () => {
    if (!preview || !targetPeriod || targetPeriod.isLocked) {
      toast.error('دوره مقصد باید باز باشد.');
      return;
    }
    if (hasExistingOpeningConflict && !confirmReplaceExisting) {
      toast.warning('در دوره مقصد سند افتتاحیه قبلی وجود دارد؛ ابتدا تأیید صریح جایگزینی را فعال کنید.');
      return;
    }

    setExecuting(true);
    try {
      let serverVoucherMeta:
        | { financialVoucherId?: string; financialVoucherNo?: string; inventoryMovementCount?: number }
        | undefined;

      // 1) Post to PostgreSQL GL & Inventory Ledger if connected and financial/inventory opening selected
      if (
        serverMode === 'postgres' &&
        ((includeFinancialOpening && preview.financialRows.length > 0) ||
          (includeInventoryOpening && preview.inventoryRows.length > 0))
      ) {
        const apiRes = await executeOpeningPeriodApi({
          sourcePeriodId,
          targetPeriodId,
          targetStartDate: targetPeriod.startDate || '1405/01/01',
          includeFinancialOpening,
          includeInventoryOpening,
          financialRows: preview.financialRows,
          inventoryRows: preview.inventoryRows,
          replaceExistingOpening: confirmReplaceExisting,
        });
        if (!apiRes.ok) {
          toast.error(apiRes.error || 'خطا در ثبت سند افتتاحیه در سرور.');
          setExecuting(false);
          return;
        }
        serverVoucherMeta = {
          financialVoucherId: apiRes.financialVoucherId,
          financialVoucherNo: apiRes.financialVoucherNo,
          inventoryMovementCount: apiRes.inventoryMovementCount,
        };
      }

      // 2) Apply simultaneously to Operational AppDatabase layer (Excel-compatible)
      const opResult = applyOperationalOpeningImport(db, {
        sourcePeriodId,
        targetPeriodId,
        selectedMasterSections,
        includeFinancialOpening,
        includeInventoryOpening,
        includeOpenMaintenanceWork,
        financialRows: preview.financialRows,
        inventoryRows: preview.inventoryRows,
        replaceExistingOpening: confirmReplaceExisting,
        actorName: currentUser.fullName || currentUser.name || currentUser.username,
        serverVoucherMeta,
      });

      onUpdateDatabase(opResult.updatedDb);

      setExecutionResult({
        copiedMasterCount: opResult.copiedMasterCount,
        skippedDuplicateCount: opResult.skippedDuplicateCount,
        financialAccountsUpdated: opResult.financialAccountsUpdated,
        financialSettlementsCreated: opResult.financialSettlementsCreated,
        financialVoucherNo: serverVoucherMeta?.financialVoucherNo,
        inventoryRowsCreated: opResult.inventoryRowsCreated,
        inventoryMovementCount: serverVoucherMeta?.inventoryMovementCount ?? opResult.inventoryRowsCreated,
        targetPeriodId,
        targetPeriodName: targetPeriod.name,
      });
      setStep(4);
      toast.success(`عملیات اول دوره برای «${targetPeriod.name}» با موفقیت ثبت شد.`);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در اجرای عملیات اول دوره.');
    } finally {
      setExecuting(false);
    }
  };

  if (periods.length < 2) {
    return (
      <div className="p-6 text-center space-y-3 border border-slate-200 dark:border-zinc-800 rounded-2xl bg-slate-50 dark:bg-zinc-900/40">
        <AlertTriangle className="h-7 w-7 text-amber-500 mx-auto" />
        <p className="text-xs font-bold text-slate-800 dark:text-zinc-200">
          برای اجرای عملیات اول دوره، حداقل دو دوره مالی (دوره مبدأ و دوره مقصد) باید تعریف شده باشد.
        </p>
      </div>
    );
  }

  if (openPeriods.length === 0) {
    return (
      <div className="p-6 text-center space-y-3 border border-rose-300 dark:border-rose-800/60 rounded-2xl bg-rose-50 dark:bg-rose-950/30">
        <ShieldAlert className="h-7 w-7 text-rose-500 mx-auto" />
        <p className="text-xs font-bold text-rose-800 dark:text-rose-200">
          تمامی دوره‌های مالی فعلی قفل هستند. عملیات اول دوره فقط روی دوره مقصدِ باز قابل اجراست.
        </p>
      </div>
    );
  }

  const stepsMeta: Array<{ num: WizardStep; label: string }> = [
    { num: 1, label: 'انتخاب دوره‌ها' },
    { num: 2, label: 'انتخاب بخش‌ها' },
    { num: 3, label: 'پیش‌نمایش و تراز' },
    { num: 4, label: 'گزارش ثبت' },
  ];

  return (
    <div className="space-y-4">
      {/* Step indicator bar */}
      <div className="grid grid-cols-4 gap-2 border-b border-slate-200 dark:border-zinc-800 pb-3">
        {stepsMeta.map((s) => {
          const active = step === s.num;
          const done = step > s.num;
          return (
            <div
              key={s.num}
              className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border text-[11px] font-bold transition-colors ${
                active
                  ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                  : done
                  ? 'border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/50 text-emerald-700 dark:text-emerald-400'
                  : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-slate-400 dark:text-zinc-500'
              }`}
            >
              <span
                className={`h-5 w-5 rounded-lg flex items-center justify-center text-[10px] font-black tabular-nums shrink-0 ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : done
                    ? 'bg-emerald-600/20 text-emerald-700 dark:text-emerald-300'
                    : 'bg-slate-200 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400'
                }`}
              >
                {toPersianDigits(s.num)}
              </span>
              <span className="truncate">{s.label}</span>
            </div>
          );
        })}
      </div>

      {/* STEP 1: Period Selection */}
      {step === 1 && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300">
                دوره مبدأ (دوره قبلی) *
              </label>
              <select
                value={sourcePeriodId}
                onChange={(e) => {
                  const val = e.target.value;
                  setSourcePeriodId(val);
                  if (val === targetPeriodId) {
                    const otherOpen = openPeriods.find((p) => p.id !== val);
                    setTargetPeriodId(otherOpen?.id || '');
                  }
                  setConfirmReplaceExisting(false);
                }}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs font-bold text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500"
              >
                <option value="">-- انتخاب دوره مبدأ --</option>
                {periods.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({toPersianDigits(p.startDate || '')} تا {toPersianDigits(p.endDate || '')}){p.isLocked ? ' — قفل‌شده' : ''}
                  </option>
                ))}
              </select>
              {sourcePeriod && (
                <p className="text-[10.5px] text-slate-500 dark:text-zinc-400 tabular-nums">
                  بازه مبدأ: {toPersianDigits(sourcePeriod.startDate || '—')} تا {toPersianDigits(sourcePeriod.endDate || '—')}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-bold text-slate-700 dark:text-zinc-300">
                دوره مقصد (فقط دوره‌های باز) *
              </label>
              <select
                value={targetPeriodId}
                onChange={(e) => {
                  setTargetPeriodId(e.target.value);
                  setConfirmReplaceExisting(false);
                }}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-xs font-bold text-slate-900 dark:text-zinc-100 outline-none focus:border-emerald-500"
              >
                <option value="">-- انتخاب دوره مقصد باز --</option>
                {openPeriods
                  .filter((p) => p.id !== sourcePeriodId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({toPersianDigits(p.startDate || '')} تا {toPersianDigits(p.endDate || '')})
                    </option>
                  ))}
              </select>
              {targetPeriod && (
                <p className="text-[10.5px] text-emerald-700 dark:text-emerald-400 tabular-nums">
                  تاریخ صدور اسناد افتتاحیه: {toPersianDigits(targetPeriod.startDate || '1405/01/01')}
                </p>
              )}
            </div>
          </div>

          {targetPeriod?.openingImportMeta && (
            <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-black">در این دوره قبلاً عملیات اول دوره ثبت شده است</div>
                <div className="opacity-90">
                  آخرین انتقال از «{targetPeriod.openingImportMeta.sourcePeriodName || targetPeriod.openingImportMeta.sourcePeriodId}»
                  {targetPeriod.openingImportMeta.financialVoucherNo
                    ? ` · شماره سند افتتاحیه: ${toPersianDigits(targetPeriod.openingImportMeta.financialVoucherNo)}`
                    : ''}
                  . در گام پیش‌نمایش، جلوی ثبت مجدد بدون تأیید صریح جایگزینی گرفته می‌شود.
                </div>
              </div>
            </div>
          )}

          <div className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-900/40 text-[11px] text-slate-600 dark:text-zinc-400 leading-5">
            در این فرآیند، اطلاعات پایه منتخب با تشخیص هوشمند تکراری‌ها (کد، نام نرمال‌شده فارسی و شماره تماس) منتقل شده و مانده‌های پایانی مالی (بانک، صندوق، مشتریان و تأمین‌کنندگان) و موجودی پایانی انبار به‌صورت همزمان در لایه عملیاتی و دفترکل حسابداری به تاریخ شروع دوره مقصد ثبت می‌گردند.
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={!sourcePeriodId || !targetPeriodId || sourcePeriodId === targetPeriodId}
              onClick={() => setStep(2)}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <span>مرحله بعد: انتخاب بخش‌ها</span>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 2: Section Selection */}
      {step === 2 && (
        <div className="space-y-4">
          {/* Opening Vouchers Toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-emerald-300 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/25 cursor-pointer">
              <input
                type="checkbox"
                checked={includeFinancialOpening}
                onChange={(e) => setIncludeFinancialOpening(e.target.checked)}
                className="mt-1 accent-emerald-600"
              />
              <div>
                <div className="text-xs font-black text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                  <Scale className="h-3.5 w-3.5" />
                  <span>سند افتتاحیه مالی (خزانه + طرف‌حساب + دفترکل)</span>
                </div>
                <p className="text-[10.5px] text-emerald-800/80 dark:text-emerald-300/80 mt-0.5 leading-4">
                  انتقال مانده پایانی حساب‌های بانکی، صندوق‌ها، بدهکار/بستانکار مشتریان و تأمین‌کنندگان و حساب‌های ترازنامه‌ای با اولویت دفترکل و جایگزینی خودکار خزانه.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-sky-300 dark:border-sky-800/60 bg-sky-50/70 dark:bg-sky-950/25 cursor-pointer">
              <input
                type="checkbox"
                checked={includeInventoryOpening}
                onChange={(e) => setIncludeInventoryOpening(e.target.checked)}
                className="mt-1 accent-sky-600"
              />
              <div>
                <div className="text-xs font-black text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
                  <Package className="h-3.5 w-3.5" />
                  <span>سند افتتاحیه انبار (مواد اولیه و محصولات)</span>
                </div>
                <p className="text-[10.5px] text-sky-800/80 dark:text-sky-300/80 mt-0.5 leading-4">
                  انتقال موجودی پایانی به تفکیک انبار همراه با مقدار و بهای میانگین/واحد به عنوان سند افتتاحیه انبار و گردش اول دوره.
                </p>
              </div>
            </label>
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl border border-amber-300 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/20 cursor-pointer">
            <input
              type="checkbox"
              checked={includeOpenMaintenanceWork}
              onChange={(e) => setIncludeOpenMaintenanceWork(e.target.checked)}
              className="mt-1 accent-amber-600"
            />
            <div>
              <div className="text-xs font-black text-amber-900 dark:text-amber-200">
                انتقال درخواست‌های خرابی و دستورات کار باز/ناتمام نت (اختیاری - ادمین)
              </div>
              <p className="text-[10.5px] text-amber-800/80 dark:text-amber-300/80 mt-0.5 leading-4">
                درخواست‌های برطرف‌شده و دستورات کار بسته‌شده هرگز منتقل نمی‌شوند. فقط در صورت فعال بودن این گزینه، کارهای ناتمام دوره مبدأ به دوره جدید منتقل می‌گردند.
              </p>
            </div>
          </label>

          {/* Master Data Groups */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-black text-slate-700 dark:text-zinc-300 flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-emerald-600" />
                اطلاعات پایه قابل انتقال ({toPersianDigits(selectedMasterSections.length)} از {toPersianDigits(ALL_OPENING_MASTER_SECTIONS.length)} بخش)
              </span>
              <div className="flex items-center gap-2 text-[10.5px]">
                <button
                  type="button"
                  onClick={() => setSelectedMasterSections([...ALL_OPENING_MASTER_SECTIONS])}
                  className="text-emerald-700 dark:text-emerald-400 font-bold hover:underline cursor-pointer"
                >
                  انتخاب همه
                </button>
                <span className="text-slate-300 dark:text-zinc-700">·</span>
                <button
                  type="button"
                  onClick={() => setSelectedMasterSections([])}
                  className="text-slate-500 dark:text-zinc-400 font-bold hover:underline cursor-pointer"
                >
                  حذف همه
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-[300px] overflow-y-auto pr-0.5">
              {OPENING_MASTER_GROUPS.map((grp) => {
                const selectedInGrp = grp.sections.filter((s) => selectedMasterSections.includes(s)).length;
                const allInGrp = selectedInGrp === grp.sections.length;
                return (
                  <div
                    key={grp.id}
                    className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950/60 space-y-2"
                  >
                    <div className="flex items-center justify-between border-b border-slate-100 dark:border-zinc-800 pb-1.5">
                      <label className="flex items-center gap-2 text-[11px] font-black text-slate-800 dark:text-zinc-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={allInGrp}
                          onChange={() => toggleGroup(grp.sections)}
                          className="accent-emerald-600"
                        />
                        <span>{grp.title}</span>
                      </label>
                      <span className="text-[10px] text-slate-500 dark:text-zinc-400 tabular-nums">
                        {toPersianDigits(selectedInGrp)}/{toPersianDigits(grp.sections.length)}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                      {grp.sections.map((sec) => (
                        <label
                          key={sec}
                          className="inline-flex items-center gap-1.5 text-[10.5px] text-slate-700 dark:text-zinc-300 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={selectedMasterSections.includes(sec)}
                            onChange={() => toggleSection(sec)}
                            className="accent-emerald-600"
                          />
                          <span>{COPY_SECTION_META[sec]?.title || sec}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800"
            >
              <ArrowRight className="h-3.5 w-3.5" />
              <span>مرحله قبل</span>
            </button>
            <button
              type="button"
              disabled={selectedMasterSections.length === 0 && !includeFinancialOpening && !includeInventoryOpening}
              onClick={() => {
                setConfirmReplaceExisting(false);
                setStep(3);
              }}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <span>مرحله بعد: پیش‌نمایش و کنترل تکراری‌ها</span>
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: Preview, Deduplication & Opening Balance Verification */}
      {step === 3 && preview && (
        <div className="space-y-3.5">
          {loadingServerPreview && (
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/50 text-[11px] font-bold text-sky-800 dark:text-sky-300">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>در حال استعلام مانده‌های قطعی دفترکل و گردش انبار از سرور...</span>
            </div>
          )}

          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
              <div className="text-[10px] text-slate-500 dark:text-zinc-400 font-bold">اطلاعات پایه جدید</div>
              <div className="text-base font-black text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">
                {toPersianDigits(preview.totalMasterNew)} <span className="text-[10px] font-bold">رکورد</span>
              </div>
              <div className="text-[10px] text-amber-600 dark:text-amber-400 tabular-nums mt-0.5">
                {toPersianDigits(preview.totalMasterDuplicates)} تکراری رد می‌شود
              </div>
            </div>

            <div className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
              <div className="text-[10px] text-slate-500 dark:text-zinc-400 font-bold">جمع سند افتتاحیه مالی</div>
              <div className="text-sm font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                {includeFinancialOpening ? `${formatWithCommas(preview.financialSummary.balancedTotal)} ریال` : 'غیرفعال'}
              </div>
              <div className="text-[10px] text-emerald-700 dark:text-emerald-400 mt-0.5">
                {includeFinancialOpening
                  ? `${toPersianDigits(preview.financialRows.length)} ردیف · تراز ۱۰۰٪`
                  : 'انتخاب نشده'}
              </div>
            </div>

            <div className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
              <div className="text-[10px] text-slate-500 dark:text-zinc-400 font-bold">ارزش افتتاحیه انبار</div>
              <div className="text-sm font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                {includeInventoryOpening ? `${formatWithCommas(preview.inventorySummary.totalValue)} ریال` : 'غیرفعال'}
              </div>
              <div className="text-[10px] text-sky-700 dark:text-sky-400 tabular-nums mt-0.5">
                {includeInventoryOpening
                  ? `${toPersianDigits(preview.inventoryRows.length)} ردیف در ${toPersianDigits(preview.inventorySummary.warehouseCount)} انبار`
                  : 'انتخاب نشده'}
              </div>
            </div>

            <div className="p-3 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
              <div className="text-[10px] text-slate-500 dark:text-zinc-400 font-bold">منبع محاسبه مالی</div>
              <div className="text-[11px] font-black text-slate-800 dark:text-zinc-200 mt-1 tabular-nums">
                دفترکل: {toPersianDigits(preview.financialSummary.glRowCount)} ردیف
              </div>
              <div className="text-[10px] text-slate-500 dark:text-zinc-400 tabular-nums mt-0.5">
                خزانه/عملیاتی: {toPersianDigits(preview.financialSummary.operationalRowCount)} ردیف
              </div>
            </div>
          </div>

          {/* Preview Sub-Tabs */}
          <div className="flex items-center gap-1 border-b border-slate-200 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setPreviewSubTab('master')}
              className={`px-3 py-2 text-[11px] font-bold border-b-2 cursor-pointer transition-colors ${
                previewSubTab === 'master'
                  ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400'
                  : 'border-transparent text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
              }`}
            >
              اطلاعات پایه و تکراری‌ها ({toPersianDigits(preview.masterSections.length)})
            </button>
            <button
              type="button"
              onClick={() => setPreviewSubTab('financial')}
              className={`px-3 py-2 text-[11px] font-bold border-b-2 cursor-pointer transition-colors ${
                previewSubTab === 'financial'
                  ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400'
                  : 'border-transparent text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
              }`}
            >
              سند افتتاحیه مالی ({toPersianDigits(preview.financialRows.length)})
            </button>
            <button
              type="button"
              onClick={() => setPreviewSubTab('inventory')}
              className={`px-3 py-2 text-[11px] font-bold border-b-2 cursor-pointer transition-colors ${
                previewSubTab === 'inventory'
                  ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400'
                  : 'border-transparent text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
              }`}
            >
              سند افتتاحیه انبار ({toPersianDigits(preview.inventoryRows.length)})
            </button>
          </div>

          {/* Table View */}
          <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
            {previewSubTab === 'master' && (
              <table className="w-full text-[11px] text-right">
                <thead className="bg-slate-50 dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 sticky top-0 border-b border-slate-200 dark:border-zinc-800">
                  <tr>
                    <th className="py-2 px-3 font-bold">بخش اطلاعات پایه</th>
                    <th className="py-2 px-3 font-bold text-center">موجود در مبدأ</th>
                    <th className="py-2 px-3 font-bold text-center">جدید قابل انتقال</th>
                    <th className="py-2 px-3 font-bold text-center">تکراری شناسایی‌شده</th>
                    <th className="py-2 px-3 font-bold">نمونه تطبیق تکراری</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/70">
                  {preview.masterSections.map((m) => (
                    <tr key={m.section} className="hover:bg-slate-50/70 dark:hover:bg-zinc-900/40">
                      <td className="py-2 px-3 font-bold text-slate-800 dark:text-zinc-200">{m.title}</td>
                      <td className="py-2 px-3 text-center tabular-nums text-slate-600 dark:text-zinc-400">
                        {toPersianDigits(m.totalSource)}
                      </td>
                      <td className="py-2 px-3 text-center tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
                        {toPersianDigits(m.newCount)}
                      </td>
                      <td className="py-2 px-3 text-center tabular-nums font-bold text-amber-600 dark:text-amber-400">
                        {toPersianDigits(m.duplicateCount)}
                      </td>
                      <td className="py-2 px-3 text-[10px] text-slate-500 dark:text-zinc-400">
                        {m.duplicates.length > 0
                          ? `${m.duplicates[0].sourceTitle} (${m.duplicates[0].matchedBy})${
                              m.duplicates.length > 1 ? ` و ${toPersianDigits(m.duplicates.length - 1)} مورد دیگر` : ''
                            }`
                          : '—'}
                      </td>
                    </tr>
                  ))}
                  {preview.masterSections.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400 dark:text-zinc-500">
                        هیچ بخش اطلاعات پایه‌ای انتخاب نشده است.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {previewSubTab === 'financial' && (
              <table className="w-full text-[11px] text-right">
                <thead className="bg-slate-50 dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 sticky top-0 border-b border-slate-200 dark:border-zinc-800">
                  <tr>
                    <th className="py-2 px-3 font-bold">کد حساب</th>
                    <th className="py-2 px-3 font-bold">عنوان / تفصیلی</th>
                    <th className="py-2 px-3 font-bold">منبع</th>
                    <th className="py-2 px-3 font-bold text-left">بدهکار (ریال)</th>
                    <th className="py-2 px-3 font-bold text-left">بستانکار (ریال)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/70">
                  {preview.financialRows.map((row) => (
                    <tr key={row.rowKey} className="hover:bg-slate-50/70 dark:hover:bg-zinc-900/40">
                      <td className="py-2 px-3 font-mono text-slate-600 dark:text-zinc-400 tabular-nums">
                        {toPersianDigits(row.accountCode)}
                      </td>
                      <td className="py-2 px-3 font-bold text-slate-800 dark:text-zinc-200">
                        {row.subledgerName || row.accountTitle}
                      </td>
                      <td className="py-2 px-3 text-[10px] font-bold">
                        <span className={row.source === 'gl' ? 'text-emerald-700 dark:text-emerald-400' : 'text-sky-700 dark:text-sky-400'}>
                          {row.source === 'gl' ? 'دفترکل' : 'خزانه/عملیاتی'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-left tabular-nums font-bold text-slate-900 dark:text-zinc-100">
                        {row.debit > 0 ? formatWithCommas(row.debit) : '—'}
                      </td>
                      <td className="py-2 px-3 text-left tabular-nums font-bold text-slate-900 dark:text-zinc-100">
                        {row.credit > 0 ? formatWithCommas(row.credit) : '—'}
                      </td>
                    </tr>
                  ))}
                  {preview.financialRows.length > 0 &&
                    (preview.financialSummary.contraEquityDebit > 0 || preview.financialSummary.contraEquityCredit > 0) && (
                      <tr className="bg-emerald-50/60 dark:bg-emerald-950/25 font-bold">
                        <td className="py-2 px-3 font-mono tabular-nums text-emerald-700 dark:text-emerald-400">۳۱۰۱</td>
                        <td className="py-2 px-3 text-emerald-900 dark:text-emerald-200">
                          حساب مقابل تراز افتتاحیه / سرمایه (تراز خودکار)
                        </td>
                        <td className="py-2 px-3 text-[10px] text-emerald-700 dark:text-emerald-400">تراز خودکار</td>
                        <td className="py-2 px-3 text-left tabular-nums text-emerald-800 dark:text-emerald-300">
                          {preview.financialSummary.contraEquityDebit > 0
                            ? formatWithCommas(preview.financialSummary.contraEquityDebit)
                            : '—'}
                        </td>
                        <td className="py-2 px-3 text-left tabular-nums text-emerald-800 dark:text-emerald-300">
                          {preview.financialSummary.contraEquityCredit > 0
                            ? formatWithCommas(preview.financialSummary.contraEquityCredit)
                            : '—'}
                        </td>
                      </tr>
                    )}
                  {preview.financialRows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400 dark:text-zinc-500">
                        مانده مالی غیرصفری در دوره مبدأ یافت نشد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {previewSubTab === 'inventory' && (
              <table className="w-full text-[11px] text-right">
                <thead className="bg-slate-50 dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 sticky top-0 border-b border-slate-200 dark:border-zinc-800">
                  <tr>
                    <th className="py-2 px-3 font-bold">کد / نام کالا یا محصول</th>
                    <th className="py-2 px-3 font-bold">انبار</th>
                    <th className="py-2 px-3 font-bold text-center">مقدار</th>
                    <th className="py-2 px-3 font-bold text-left">بهای واحد (ریال)</th>
                    <th className="py-2 px-3 font-bold text-left">ارزش کل (ریال)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/70">
                  {preview.inventoryRows.map((row) => (
                    <tr key={row.rowKey} className="hover:bg-slate-50/70 dark:hover:bg-zinc-900/40">
                      <td className="py-2 px-3 font-bold text-slate-800 dark:text-zinc-200">
                        <span>{row.name}</span>
                        <span className="text-[10px] text-slate-400 dark:text-zinc-500 mr-1.5">
                          ({row.entityKind === 'product' ? 'محصول' : 'ماده اولیه'} · {toPersianDigits(row.code)})
                        </span>
                      </td>
                      <td className="py-2 px-3 text-slate-600 dark:text-zinc-400">{row.warehouseName}</td>
                      <td className="py-2 px-3 text-center tabular-nums font-bold text-slate-800 dark:text-zinc-200">
                        {toPersianDigits(row.quantity)} {row.unit}
                      </td>
                      <td className="py-2 px-3 text-left tabular-nums text-slate-600 dark:text-zinc-400">
                        {formatWithCommas(row.unitCost)}
                      </td>
                      <td className="py-2 px-3 text-left tabular-nums font-bold text-slate-900 dark:text-zinc-100">
                        {formatWithCommas(row.totalValue)}
                      </td>
                    </tr>
                  ))}
                  {preview.inventoryRows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400 dark:text-zinc-500">
                        موجودی پایانی غیرصفری برای انتقال در دوره مبدأ یافت نشد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          {/* Duplicate Opening Guard Banner */}
          {hasExistingOpeningConflict && (
            <div className="p-3 rounded-xl border border-rose-300 dark:border-rose-700/60 bg-rose-50 dark:bg-rose-950/35 space-y-2 text-[11px] text-rose-900 dark:text-rose-200">
              <div className="flex items-start gap-2 font-black">
                <ShieldAlert className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <span>
                  هشدار جلوگیری از دوباره‌ثبتی: در دوره مقصد قبلاً سند افتتاحیه ثبت شده است
                  {preview.existingOpening.financialVoucherNo
                    ? ` (سند مالی شماره ${toPersianDigits(preview.existingOpening.financialVoucherNo)})`
                    : ''}
                  .
                </span>
              </div>
              <label className="flex items-center gap-2 font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmReplaceExisting}
                  onChange={(e) => setConfirmReplaceExisting(e.target.checked)}
                  className="accent-rose-600"
                />
                <span>
                  تأیید صریح می‌کنم سند افتتاحیه قبلی در دوره مقصد ابطال/برگشت شده و سند افتتاحیه جدید جایگزین آن گردد.
                </span>
              </label>
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-zinc-800">
            <button
              type="button"
              disabled={executing}
              onClick={() => setStep(2)}
              className="px-3.5 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 text-xs font-bold flex items-center gap-1.5 cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800"
            >
              <ArrowRight className="h-3.5 w-3.5" />
              <span>مرحله قبل</span>
            </button>
            <button
              type="button"
              disabled={executing || loadingServerPreview || (hasExistingOpeningConflict && !confirmReplaceExisting)}
              onClick={handleExecute}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-black flex items-center gap-2 cursor-pointer shadow"
            >
              {executing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>در حال ثبت عملیات اول دوره...</span>
                </>
              ) : (
                <>
                  <Database className="h-4 w-4" />
                  <span>تأیید و ثبت نهایی عملیات اول دوره</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* STEP 4: Result Summary */}
      {step === 4 && executionResult && (
        <div className="space-y-4">
          <div className="p-4 rounded-2xl border border-emerald-300 dark:border-emerald-700/60 bg-emerald-50 dark:bg-emerald-950/30 space-y-3">
            <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-black text-sm">
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <span>عملیات اول دوره برای «{executionResult.targetPeriodName}» با موفقیت انجام شد</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px]">
              <div className="p-3 rounded-xl bg-white/80 dark:bg-zinc-950/70 border border-emerald-200 dark:border-emerald-800/50">
                <div className="text-slate-500 dark:text-zinc-400 font-bold">اطلاعات پایه</div>
                <div className="font-black text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
                  {toPersianDigits(executionResult.copiedMasterCount)} رکورد جدید منتقل شد
                </div>
                <div className="text-[10px] text-slate-500 dark:text-zinc-400 tabular-nums mt-0.5">
                  {toPersianDigits(executionResult.skippedDuplicateCount)} تکراری بدون دوباره‌ثبتی رد شد
                </div>
              </div>

              <div className="p-3 rounded-xl bg-white/80 dark:bg-zinc-950/70 border border-emerald-200 dark:border-emerald-800/50">
                <div className="text-slate-500 dark:text-zinc-400 font-bold">سند افتتاحیه مالی</div>
                <div className="font-black text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
                  {executionResult.financialVoucherNo
                    ? `سند دفترکل شماره ${toPersianDigits(executionResult.financialVoucherNo)}`
                    : `${toPersianDigits(executionResult.financialAccountsUpdated + executionResult.financialSettlementsCreated)} ردیف عملیاتی ثبت شد`}
                </div>
                <div className="text-[10px] text-slate-500 dark:text-zinc-400 tabular-nums mt-0.5">
                  بانک/صندوق: {toPersianDigits(executionResult.financialAccountsUpdated)} · طرف‌حساب: {toPersianDigits(executionResult.financialSettlementsCreated)}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-white/80 dark:bg-zinc-950/70 border border-emerald-200 dark:border-emerald-800/50">
                <div className="text-slate-500 dark:text-zinc-400 font-bold">سند افتتاحیه انبار</div>
                <div className="font-black text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
                  {toPersianDigits(executionResult.inventoryRowsCreated)} ردیف موجودی ثبت شد
                </div>
                <div className="text-[10px] text-slate-500 dark:text-zinc-400 tabular-nums mt-0.5">
                  گردش انبار دفترکل: {toPersianDigits(executionResult.inventoryMovementCount)} ردیف
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            {activePeriodId !== executionResult.targetPeriodId && (
              <button
                type="button"
                onClick={() => {
                  onSelectPeriod(executionResult.targetPeriodId);
                  onClose();
                }}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>ورود به دوره «{executionResult.targetPeriodName}»</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 dark:border-zinc-700 text-slate-700 dark:text-zinc-300 text-xs font-bold cursor-pointer hover:bg-slate-100 dark:hover:bg-zinc-800"
            >
              بستن
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
