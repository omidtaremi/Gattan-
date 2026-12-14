/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Subsection 1: Windows Agent Connection, Branch Binding, Pause/Resume,
 * Manual Sync, Historical Backfill, Key Rotation & Checkpoints.
 */

import React, { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  Check,
  Clock,
  Copy,
  Database,
  Download,
  DownloadCloud,
  History,
  KeyRound,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import type { BranchDefinition } from '../../types';
import {
  SEPIDAR_DEFAULT_DB_NAME,
  SEPIDAR_DEFAULT_SQL_HOST,
  SEPIDAR_DEFAULT_SQL_INSTANCE,
  SEPIDAR_DOCUMENT_ENTITY_TYPES,
  SEPIDAR_ENTITY_LABELS_FA,
  formatSyncStartDateDualFa,
  normalizeSyncStartDate,
  type SepidarAgentReleaseInfo,
  type SepidarAgentSummary,
  type SepidarCheckpointSummary,
  type SepidarDocumentEntityType,
} from '../../shared/sepidarPos';
import {
  createSepidarAgentApi,
  deleteSepidarAgentApi,
  downloadSepidarAgentPackageZipApi,
  purgeAndResyncSepidarAgentApi,
  rotateSepidarAgentKeyApi,
  updateSepidarAgentApi,
} from '../../services/sepidarPosService';
import { ErpButton, StatusText, UnifiedModal } from '../ui/UnifiedErpUi';

interface Props {
  branchId: string;
  branches: BranchDefinition[];
  isAdmin: boolean;
  agents: SepidarAgentSummary[];
  checkpoints: SepidarCheckpointSummary[];
  serverAgentRelease?: SepidarAgentReleaseInfo | null;
  onChanged: () => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

function formatDateTimeFa(iso?: string | null): string {
  if (!iso) return 'ثبت نشده';
  try {
    return new Date(iso).toLocaleString('fa-IR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

export const SepidarAgentsAndSettingsView: React.FC<Props> = ({
  branchId,
  branches,
  isAdmin,
  agents,
  checkpoints,
  serverAgentRelease,
  onChanged,
  onNotify,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [downloadingPkg, setDownloadingPkg] = useState(false);

  // Create Agent modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newBranchId, setNewBranchId] = useState(branchId);
  const [newSourceDbName, setNewSourceDbName] = useState<string>(SEPIDAR_DEFAULT_DB_NAME);
  const [newIntervalSec, setNewIntervalSec] = useState(120);
  const [newStartDateInput, setNewStartDateInput] = useState('');
  const [newEndDateInput, setNewEndDateInput] = useState('');

  // Date window (Start/End) settings modal
  const [startDateModalAgent, setStartDateModalAgent] = useState<SepidarAgentSummary | null>(null);
  const [editStartDateInput, setEditStartDateInput] = useState('');
  const [editEndDateInput, setEditEndDateInput] = useState('');
  const [resetCheckpointsOnDateChange, setResetCheckpointsOnDateChange] = useState(true);

  // One-time plain secret display modal
  const [revealedKey, setRevealedKey] = useState<{
    agentId: string;
    agentName: string;
    plainApiKey: string;
    title: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Admin branch change modal
  const [branchModalAgent, setBranchModalAgent] = useState<SepidarAgentSummary | null>(null);
  const [targetBranchId, setTargetBranchId] = useState('');
  const [confirmBranchChecked, setConfirmBranchChecked] = useState(false);

  // Historical Backfill modal
  const [backfillAgent, setBackfillAgent] = useState<SepidarAgentSummary | null>(null);
  const [bfFromDate, setBfFromDate] = useState('');
  const [bfToDate, setBfToDate] = useState('');
  const [bfEntities, setBfEntities] = useState<SepidarDocumentEntityType[]>([
    'sale_invoice',
    'purchase_invoice',
    'receipt',
    'payment',
  ]);
  const [deleteAgentTarget, setDeleteAgentTarget] = useState<SepidarAgentSummary | null>(null);
  const [purgeAgentTarget, setPurgeAgentTarget] = useState<SepidarAgentSummary | null>(null);
  const [purgeIncludeMasterData, setPurgeIncludeMasterData] = useState(false);
  const [purgeIncludeImportedDocs, setPurgeIncludeImportedDocs] = useState(false);
  const [purgeConfirmChecked, setPurgeConfirmChecked] = useState(false);
  const [purgeConfirmImportedChecked, setPurgeConfirmImportedChecked] = useState(false);
  const [intervalDrafts, setIntervalDrafts] = useState<Record<string, number>>({});

  const tryParseDatePreview = (raw: string): { iso: string | null; dual: { jalali: string; gregorian: string } | null; error?: string } => {
    if (!raw.trim()) return { iso: null, dual: null };
    try {
      const iso = normalizeSyncStartDate(raw);
      return { iso, dual: formatSyncStartDateDualFa(iso) };
    } catch (e: any) {
      return { iso: null, dual: null, error: e?.message || 'فرمت تاریخ نامعتبر است.' };
    }
  };

  const newStartPreview = tryParseDatePreview(newStartDateInput);
  const newEndPreview = tryParseDatePreview(newEndDateInput);
  const editStartPreview = tryParseDatePreview(editStartDateInput);
  const editEndPreview = tryParseDatePreview(editEndDateInput);

  const newRangeError =
    newStartPreview.iso && newEndPreview.iso && newStartPreview.iso > newEndPreview.iso
      ? 'تاریخ شروع انتقال نمی‌تواند بعد از تاریخ پایان باشد.'
      : undefined;
  const editRangeError =
    editStartPreview.iso && editEndPreview.iso && editStartPreview.iso > editEndPreview.iso
      ? 'تاریخ شروع انتقال نمی‌تواند بعد از تاریخ پایان باشد.'
      : undefined;

  const handleCopy = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      onNotify('امکان کپی خودکار نبود؛ متن را دستی انتخاب کنید.', 'error');
    }
  };

  const handleCreateAgent = async () => {
    if (newStartPreview.error) {
      onNotify(newStartPreview.error, 'error');
      return;
    }
    if (newEndPreview.error) {
      onNotify(newEndPreview.error, 'error');
      return;
    }
    if (newRangeError) {
      onNotify(newRangeError, 'error');
      return;
    }
    setBusyId('create');
    try {
      const res = await createSepidarAgentApi({
        agentName: newName.trim() || `صندوق سپیدار (${branches.find((b) => b.id === newBranchId)?.name || newBranchId})`,
        branchId: newBranchId || branchId,
        branchConfirmed: false,
        sourceDbName: newSourceDbName.trim() || SEPIDAR_DEFAULT_DB_NAME,
        syncIntervalSec: newIntervalSec,
        syncStartDate: newStartPreview.iso,
        syncEndDate: newEndPreview.iso,
      });
      setCreateOpen(false);
      setNewName('');
      setNewSourceDbName(SEPIDAR_DEFAULT_DB_NAME);
      setNewStartDateInput('');
      setNewEndDateInput('');
      setRevealedKey({
        agentId: res.agent.agentId,
        agentName: res.agent.agentName,
        plainApiKey: res.plainApiKey,
        title: 'عامل ویندوزی جدید ایجاد شد (فقط یک‌بار نمایش داده می‌شود)',
      });
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ایجاد عامل جدید', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRotateKey = async (agent: SepidarAgentSummary) => {
    setBusyId(agent.agentId);
    try {
      const res = await rotateSepidarAgentKeyApi(agent.agentId, branchId);
      setRevealedKey({
        agentId: res.agent.agentId,
        agentName: res.agent.agentName,
        plainApiKey: res.plainApiKey,
        title: 'کلید امنیتی عامل چرخش یافت (کلید قبلی فوری باطل شد)',
      });
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در چرخش کلید', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDeleteAgent = async () => {
    if (!deleteAgentTarget) return;
    setBusyId(deleteAgentTarget.agentId);
    try {
      await deleteSepidarAgentApi(deleteAgentTarget.agentId, branchId);
      onNotify(`عامل ویندوزی «${deleteAgentTarget.agentName}» با موفقیت حذف شد.`);
      setDeleteAgentTarget(null);
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در حذف عامل ویندوزی', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleTogglePause = async (agent: SepidarAgentSummary) => {
    setBusyId(agent.agentId);
    try {
      const nextStatus = agent.status === 'paused' ? 'active' : 'paused';
      await updateSepidarAgentApi(agent.agentId, { status: nextStatus }, branchId);
      onNotify(nextStatus === 'paused' ? 'دریافت خودکار عامل متوقف شد.' : 'دریافت خودکار عامل فعال شد.');
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در تغییر وضعیت عامل', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleManualSync = async (agent: SepidarAgentSummary) => {
    setBusyId(agent.agentId);
    try {
      await updateSepidarAgentApi(agent.agentId, { requestManualSync: true }, branchId);
      onNotify('درخواست دریافت دستی ثبت شد؛ عامل در ضربان بعدی اجرا می‌کند.');
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ثبت دریافت دستی', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleResyncAllParties = async (agent: SepidarAgentSummary) => {
    setBusyId(agent.agentId);
    try {
      await updateSepidarAgentApi(
        agent.agentId,
        { resetPartyCheckpoint: true, requestManualSync: true },
        branchId
      );
      onNotify(
        'چک‌پوینت مشتریان ریست شد؛ سرویس ویندوزی در ضربان بعدی تمام جدول مشتریان (POS.Party) را از ابتدا بدون محدودیت دوره منتقل می‌کند.'
      );
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ثبت بازخوانی کامل مشتریان', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleResyncConfiguredRange = async (agent: SepidarAgentSummary) => {
    setBusyId(agent.agentId);
    try {
      await updateSepidarAgentApi(
        agent.agentId,
        { resetAllCheckpoints: true, requestManualSync: true },
        branchId
      );
      const dStart = formatSyncStartDateDualFa(agent.syncStartDate);
      const dEnd = formatSyncStartDateDualFa(agent.syncEndDate);
      const rangeText =
        !dStart && !dEnd
          ? 'کل بازه (بدون محدودیت تاریخ)'
          : `بازه ${dStart ? dStart.jalali : 'ابتدا'} تا ${dEnd ? dEnd.jalali : 'اکنون'}`;
      onNotify(
        `درخواست بازخوانی مجدد اطلاعات برای «${agent.agentName}» ثبت شد؛ سرویس ویندوزی در ضربان بعدی اطلاعات را طبق ${rangeText} مجدداً بازخوانی می‌کند.`
      );
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ثبت بازخوانی مجدد اطلاعات', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmPurgeAndResync = async () => {
    if (!purgeAgentTarget || !purgeConfirmChecked) return;
    if (purgeIncludeImportedDocs && !purgeConfirmImportedChecked) return;
    setBusyId(purgeAgentTarget.agentId);
    try {
      const res = await purgeAndResyncSepidarAgentApi(
        purgeAgentTarget.agentId,
        {
          includeMasterData: purgeIncludeMasterData,
          includeImportedDocuments: purgeIncludeImportedDocs,
          confirmPurge: true,
          confirmImportedDocuments: purgeIncludeImportedDocs ? purgeConfirmImportedChecked : false,
        },
        branchId
      );
      const dStart = formatSyncStartDateDualFa(purgeAgentTarget.syncStartDate);
      const dEnd = formatSyncStartDateDualFa(purgeAgentTarget.syncEndDate);
      const rangeText =
        !dStart && !dEnd
          ? 'کل بازه بدون محدودیت تاریخ'
          : `از ${dStart ? dStart.jalali : 'ابتدا'} تا ${dEnd ? dEnd.jalali : 'اکنون'}`;
      const c = res.deletedCounts;
      const parts: string[] = [
        `${c.stagingDocuments.toLocaleString('fa-IR')} سند استیجینگ`,
      ];
      if (purgeIncludeMasterData) {
        parts.push(`${c.stagingMasters.toLocaleString('fa-IR')} رکورد اطلاعات پایه`);
      }
      if (purgeIncludeImportedDocs) {
        parts.push(`${c.importedDocuments.toLocaleString('fa-IR')} سند آرشیو منتقل‌شده`);
      }
      const pausedNote =
        purgeAgentTarget.status === 'paused'
          ? ' (توجه: عامل در وضعیت «توقف موقت» است؛ برای شروع دریافت دکمه «ادامه دریافت» را بزنید.)'
          : '';
      onNotify(
        `پاکسازی انجام شد (${parts.join('، ')}) و دریافت مجدد از ابتدای دوره (${rangeText}) در صف اجرای سرویس ویندوزی قرار گرفت.${pausedNote}`
      );
      setPurgeAgentTarget(null);
      setPurgeIncludeMasterData(false);
      setPurgeIncludeImportedDocs(false);
      setPurgeConfirmChecked(false);
      setPurgeConfirmImportedChecked(false);
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در پاکسازی و ثبت درخواست دریافت مجدد اطلاعات', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveSyncInterval = async (agent: SepidarAgentSummary) => {
    const rawVal = Math.round(Number(intervalDrafts[agent.agentId] ?? agent.syncIntervalSec ?? 120));
    if (!Number.isFinite(rawVal) || rawVal < 30 || rawVal > 86400) {
      onNotify('بازه همگام‌سازی باید بین ۳۰ تا ۸۶۴۰۰ ثانیه (۲۴ ساعت) باشد.', 'error');
      return;
    }
    setBusyId(agent.agentId);
    try {
      await updateSepidarAgentApi(agent.agentId, { syncIntervalSec: rawVal }, branchId);
      setIntervalDrafts((prev) => {
        const next = { ...prev };
        delete next[agent.agentId];
        return next;
      });
      onNotify(`بازه همگام‌سازی سرویس صندوق به هر ${rawVal} ثانیه ذخیره شد.`);
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ذخیره بازه همگام‌سازی سرویس صندوق', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleAutoUpdate = async (agent: SepidarAgentSummary) => {
    setBusyId(agent.agentId);
    try {
      const nextEnabled = !agent.autoUpdateEnabled;
      await updateSepidarAgentApi(agent.agentId, { autoUpdateEnabled: nextEnabled }, branchId);
      onNotify(
        nextEnabled
          ? 'آپدیت خودکار سرویس صندوق فعال شد؛ هر تغییر جدید روی سرور به صورت امن با SHA-256 دریافت و اعمال می‌شود.'
          : 'آپدیت خودکار سرویس صندوق غیرفعال شد (به‌روزرسانی فقط با دکمه دستی انجام می‌شود).'
      );
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در تغییر وضعیت آپدیت خودکار', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleTriggerSelfUpdate = async (agent: SepidarAgentSummary) => {
    setBusyId(agent.agentId);
    try {
      await updateSepidarAgentApi(agent.agentId, { requestSelfUpdate: true }, branchId);
      onNotify(
        'فرمان به‌روزرسانی سرویس صندوق ثبت شد؛ در ضربان بعدی فایل‌ها با امضای SHA-256 دریافت، بررسی و سرویس خودکار ری‌استارت می‌شود.'
      );
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ثبت فرمان به‌روزرسانی سرویس', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadAgentPackage = async () => {
    setDownloadingPkg(true);
    try {
      const { filename } = await downloadSepidarAgentPackageZipApi(branchId);
      onNotify(
        `بسته سرویس ویندوزی (${filename}) دانلود شد. فایل را روی سیستم صندوق استخراج کنید (در صورت نصب قبلی، فایل‌های جدید را بدون حذف config.json و secrets.dpapi.json جایگزین نمایید).`
      );
    } catch (err: any) {
      onNotify(err?.message || 'خطا در دانلود بسته سرویس ویندوزی', 'error');
    } finally {
      setDownloadingPkg(false);
    }
  };

  const handleSaveBranchChange = async () => {
    if (!branchModalAgent || !targetBranchId || !confirmBranchChecked) return;
    setBusyId(branchModalAgent.agentId);
    try {
      await updateSepidarAgentApi(
        branchModalAgent.agentId,
        { branchId: targetBranchId, confirmBranchChange: true },
        branchId
      );
      setBranchModalAgent(null);
      setConfirmBranchChecked(false);
      onNotify('شعبه متصل به عامل با تایید مدیر تغییر یافت و در گزارش ممیزی ثبت شد.');
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در تغییر شعبه عامل', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRequestBackfill = async () => {
    if (!backfillAgent || !bfFromDate || !bfToDate || bfEntities.length === 0) return;
    setBusyId(backfillAgent.agentId);
    try {
      await updateSepidarAgentApi(
        backfillAgent.agentId,
        {
          backfillRequest: {
            fromDate: bfFromDate,
            toDate: bfToDate,
            entityTypes: bfEntities,
          },
        },
        branchId
      );
      setBackfillAgent(null);
      onNotify('درخواست دریافت تاریخی (Backfill) به صف staging ثبت شد.');
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ثبت درخواست دریافت تاریخی', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveStartDate = async () => {
    if (!startDateModalAgent) return;
    if (editStartPreview.error) {
      onNotify(editStartPreview.error, 'error');
      return;
    }
    if (editEndPreview.error) {
      onNotify(editEndPreview.error, 'error');
      return;
    }
    if (editRangeError) {
      onNotify(editRangeError, 'error');
      return;
    }
    setBusyId(startDateModalAgent.agentId);
    try {
      await updateSepidarAgentApi(
        startDateModalAgent.agentId,
        {
          syncStartDate: editStartPreview.iso,
          syncEndDate: editEndPreview.iso,
          resetDocumentCheckpoints: resetCheckpointsOnDateChange,
        },
        branchId
      );
      setStartDateModalAgent(null);
      onNotify(
        editStartPreview.dual || editEndPreview.dual
          ? `بازه تاریخی دریافت اسناد تنظیم شد (${editStartPreview.dual ? `از ${editStartPreview.dual.jalali}` : 'بدون شروع'} تا ${editEndPreview.dual ? editEndPreview.dual.jalali : 'نامحدود'}).`
          : 'محدودیت بازه تاریخی دریافت اسناد برداشته شد.'
      );
      await onChanged();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ذخیره بازه تاریخی دریافت', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Architecture & Security Guarantee Banner */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
              معماری ایزوله و فقط‌خواندنی صندوق سپیدار ({SEPIDAR_DEFAULT_SQL_HOST}\{SEPIDAR_DEFAULT_SQL_INSTANCE} — {SEPIDAR_DEFAULT_DB_NAME})
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-5">
              سرویس ویندوزی صرفاً ستون‌های مجاز را از SQL Server خوانده و از طریق HTTPS به جداول موقت (staging) همین شعبه ارسال می‌کند. تا پیش از انتخاب و تأیید شعبه داده‌ای پذیرفته نمی‌شود و هیچ تغییری در اطلاعات عملیاتی ERP بدون تأیید صریح کاربر رخ نمی‌دهد.
            </p>
            {serverAgentRelease && (
              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                نسخه بسته آماده روی سرور ERP:{' '}
                <strong className="text-slate-800 dark:text-slate-200">
                  v{serverAgentRelease.version} (#{serverAgentRelease.buildHash})
                </strong>{' '}
                — شامل {serverAgentRelease.files.length} فایل مجاز با تأیید SHA-256 و بازگشت خودکار در صورت خطا
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <ErpButton
            variant="secondary"
            disabled={downloadingPkg}
            icon={<Download className="w-4 h-4" />}
            onClick={handleDownloadAgentPackage}
          >
            {downloadingPkg ? 'در حال آماده‌سازی ZIP...' : 'دانلود فایل سرویس ویندوزی (.zip)'}
          </ErpButton>
          {isAdmin && (
            <ErpButton
              variant="primary"
              icon={<Plus className="w-4 h-4" />}
              onClick={() => {
                setNewBranchId(branchId);
                setCreateOpen(true);
              }}
            >
              ایجاد عامل ویندوزی جدید
            </ErpButton>
          )}
        </div>
      </div>

      {/* Agents List */}
      {agents.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-3 bg-white dark:bg-slate-900/50">
          <Server className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-bold text-slate-800 dark:text-slate-200">
            هنوز هیچ نصب سرویس ویندوزی صندوق سپیدار برای این شعبه ثبت نشده است
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto leading-5">
            ابتدا با دکمه «ایجاد عامل ویندوزی جدید» یک شناسه و کلید امنیتی بسازید، سپس پوشه{' '}
            <span className="font-mono text-slate-700 dark:text-slate-300">sepidar-agent-windows</span>{' '}
            را روی سیستم صندوق اجرا و ویزارد راه‌اندازی را تکمیل کنید.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {agents.map((agent) => (
            <div
              key={agent.agentId}
              className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4"
            >
              {/* Top Row */}
              <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-3.5 border-b border-slate-100 dark:border-slate-800">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h4 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100">
                      {agent.agentName}
                    </h4>
                    <StatusText tone={agent.online ? 'success' : 'neutral'}>
                      {agent.online ? 'آنلاین' : 'آفلاین'}
                    </StatusText>
                    <StatusText
                      tone={
                        agent.status === 'active'
                          ? 'success'
                          : agent.status === 'paused'
                          ? 'warning'
                          : agent.status === 'revoked'
                          ? 'danger'
                          : 'info'
                      }
                    >
                      {agent.status === 'active'
                        ? 'فعال'
                        : agent.status === 'paused'
                        ? 'متوقف موقت'
                        : agent.status === 'revoked'
                        ? 'لغوشده'
                        : 'در انتظار تایید شعبه'}
                    </StatusText>
                    {!agent.branchConfirmed && (
                      <StatusText tone="danger">شعبه تایید نشده (ارسال مسدود)</StatusText>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                    <span>Agent ID: {agent.agentId}</span>
                    <span>Key Prefix: {agent.apiKeyPrefix}…</span>
                    {agent.hostname && <span>Host: {agent.hostname}</span>}
                    {agent.agentVersion && (
                      <span>
                        v{agent.agentVersion}
                        {agent.agentBuildHash ? ` (#${agent.agentBuildHash})` : ''}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <ErpButton
                    size="sm"
                    variant="primary"
                    disabled={busyId === agent.agentId || !agent.branchConfirmed || agent.status === 'revoked'}
                    icon={<RefreshCw className={`w-3.5 h-3.5 ${busyId === agent.agentId ? 'animate-spin' : ''}`} />}
                    onClick={() => handleResyncConfiguredRange(agent)}
                  >
                    بازخوانی مجدد اطلاعات
                  </ErpButton>
                  <ErpButton
                    size="sm"
                    variant="secondary"
                    disabled={busyId === agent.agentId || !agent.branchConfirmed || agent.status === 'revoked'}
                    icon={<RefreshCw className="w-3.5 h-3.5" />}
                    onClick={() => handleManualSync(agent)}
                  >
                    دریافت دستی فوری
                  </ErpButton>
                  <ErpButton
                    size="sm"
                    variant="secondary"
                    disabled={busyId === agent.agentId || agent.status === 'revoked'}
                    icon={<Calendar className="w-3.5 h-3.5" />}
                    onClick={() => {
                      const dualStart = formatSyncStartDateDualFa(agent.syncStartDate);
                      const dualEnd = formatSyncStartDateDualFa(agent.syncEndDate);
                      setStartDateModalAgent(agent);
                      setEditStartDateInput(dualStart ? dualStart.jalali : '');
                      setEditEndDateInput(dualEnd ? dualEnd.jalali : '');
                      setResetCheckpointsOnDateChange(true);
                    }}
                  >
                    بازه تاریخ دریافت
                  </ErpButton>
                  <ErpButton
                    size="sm"
                    variant="secondary"
                    disabled={busyId === agent.agentId || agent.status === 'revoked'}
                    icon={agent.status === 'paused' ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                    onClick={() => handleTogglePause(agent)}
                  >
                    {agent.status === 'paused' ? 'ادامه دریافت' : 'توقف موقت'}
                  </ErpButton>
                  <ErpButton
                    size="sm"
                    variant="secondary"
                    disabled={busyId === agent.agentId || !agent.branchConfirmed}
                    icon={<History className="w-3.5 h-3.5" />}
                    onClick={() => {
                      setBackfillAgent(agent);
                      const today = new Date().toISOString().slice(0, 10);
                      const lastMonth = new Date(Date.now() - 30 * 86400 * 1000).toISOString().slice(0, 10);
                      setBfFromDate(lastMonth);
                      setBfToDate(today);
                    }}
                  >
                    دریافت تاریخی (Backfill)
                  </ErpButton>
                  <ErpButton
                    size="sm"
                    variant="secondary"
                    disabled={busyId === agent.agentId || !agent.branchConfirmed}
                    icon={<Users className="w-3.5 h-3.5" />}
                    onClick={() => handleResyncAllParties(agent)}
                  >
                    بازخوانی کامل مشتریان از ابتدا
                  </ErpButton>
                  {isAdmin && (
                    <>
                      <ErpButton
                        size="sm"
                        variant="secondary"
                        disabled={busyId === agent.agentId}
                        icon={<Building2 className="w-3.5 h-3.5" />}
                        onClick={() => {
                          setBranchModalAgent(agent);
                          setTargetBranchId(agent.branchId);
                          setConfirmBranchChecked(false);
                        }}
                      >
                        تغییر شعبه
                      </ErpButton>
                      <ErpButton
                        size="sm"
                        variant="danger-subtle"
                        disabled={busyId === agent.agentId || !agent.branchConfirmed || agent.status === 'revoked'}
                        icon={<RotateCcw className="w-3.5 h-3.5" />}
                        onClick={() => {
                          setPurgeAgentTarget(agent);
                          setPurgeIncludeMasterData(false);
                          setPurgeIncludeImportedDocs(false);
                          setPurgeConfirmChecked(false);
                          setPurgeConfirmImportedChecked(false);
                        }}
                      >
                        پاکسازی و دریافت مجدد دوره
                      </ErpButton>
                      <ErpButton
                        size="sm"
                        variant="danger-subtle"
                        disabled={busyId === agent.agentId}
                        icon={<KeyRound className="w-3.5 h-3.5" />}
                        onClick={() => handleRotateKey(agent)}
                      >
                        چرخش کلید
                      </ErpButton>
                      <ErpButton
                        size="sm"
                        variant="danger-subtle"
                        disabled={busyId === agent.agentId}
                        icon={<Trash2 className="w-3.5 h-3.5" />}
                        onClick={() => setDeleteAgentTarget(agent)}
                      >
                        حذف عامل
                      </ErpButton>
                    </>
                  )}
                </div>
              </div>

              {/* Mandatory Info Grid per Spec Section 2 */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <span className="text-[11px] font-bold text-slate-500">اتصال SQL Server / مبدأ</span>
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{agent.sourceDbName}</span>
                    <StatusText
                      tone={
                        agent.sqlServerStatus === 'connected'
                          ? 'success'
                          : agent.sqlServerStatus === 'error'
                          ? 'danger'
                          : 'neutral'
                      }
                    >
                      {agent.sqlServerStatus === 'connected'
                        ? 'متصل'
                        : agent.sqlServerStatus === 'error'
                        ? 'خطا'
                        : 'نامشخص'}
                    </StatusText>
                  </div>
                  {agent.sqlServerMessage && (
                    <p className="text-[11px] text-slate-500 truncate" title={agent.sqlServerMessage}>
                      {agent.sqlServerMessage}
                    </p>
                  )}
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <span className="text-[11px] font-bold text-slate-500">شعبه متصل‌شده ERP</span>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {agent.branchName || agent.branchId}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">
                    Branch ID: {agent.branchId} {agent.branchConfirmed ? '(تایید شده)' : '(منتظر تایید)'}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <span className="text-[11px] font-bold text-slate-500">Stock و Cash نگاشت‌شده</span>
                  <div className="text-[11px] text-slate-700 dark:text-slate-300">
                    انبار مبدأ:{' '}
                    {agent.mappedStocks.length > 0
                      ? agent.mappedStocks.map((s) => `${s.title} (#${s.stockId})`).join('، ')
                      : 'همه انبارها'}
                  </div>
                  <div className="text-[11px] text-slate-700 dark:text-slate-300">
                    صندوق مبدأ:{' '}
                    {agent.mappedCashes.length > 0
                      ? agent.mappedCashes.map((c) => `${c.title} (#${c.cashId})`).join('، ')
                      : 'همه صندوق‌ها'}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800 space-y-1">
                  <span className="text-[11px] font-bold text-slate-500">آخرین اتصال و بازه تاریخ دریافت</span>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                    <Clock className="w-3.5 h-3.5 text-slate-400" />
                    <span>ضربان: {formatDateTimeFa(agent.lastSeenAt)}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300">
                    <Database className="w-3.5 h-3.5 text-emerald-500" />
                    <span>دریافت: {formatDateTimeFa(agent.lastSuccessfulSyncAt)}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] text-cyan-700 dark:text-cyan-400 font-bold pt-0.5">
                    <Calendar className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {(() => {
                        const dStart = formatSyncStartDateDualFa(agent.syncStartDate);
                        const dEnd = formatSyncStartDateDualFa(agent.syncEndDate);
                        if (!dStart && !dEnd) return 'بازه اسناد: بدون محدودیت';
                        return `از ${dStart ? dStart.jalali : 'ابتدا'} تا ${dEnd ? dEnd.jalali : 'اکنون'}`;
                      })()}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400">
                    بازه همگام‌سازی: <strong className="font-mono">هر {agent.syncIntervalSec || 120} ثانیه</strong>
                  </div>
                </div>
              </div>

              {/* Remote Secure Auto-Update Strip */}
              {(() => {
                const serverHash = serverAgentRelease?.buildHash || null;
                const agentHash = agent.agentBuildHash || null;
                const isUpToDate = Boolean(serverHash && agentHash && serverHash === agentHash);
                const needsUpdate = Boolean(serverHash && (!agentHash || serverHash !== agentHash));
                const updateTone =
                  agent.lastUpdateStatus === 'updated'
                    ? 'success'
                    : agent.lastUpdateStatus === 'failed' || agent.lastUpdateStatus === 'rolled_back'
                    ? 'danger'
                    : agent.lastUpdateStatus === 'restarting' || agent.lastUpdateStatus === 'downloading'
                    ? 'info'
                    : 'neutral';
                const updateLabelFa =
                  agent.lastUpdateStatus === 'updated'
                    ? 'به‌روزرسانی موفق'
                    : agent.lastUpdateStatus === 'restarting'
                    ? 'در حال راه‌اندازی مجدد'
                    : agent.lastUpdateStatus === 'downloading'
                    ? 'در حال دریافت بسته'
                    : agent.lastUpdateStatus === 'rolled_back'
                    ? 'بازگشت خودکار (Rollback)'
                    : agent.lastUpdateStatus === 'failed'
                    ? 'خطا در به‌روزرسانی'
                    : null;

                return (
                  <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 text-xs">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <DownloadCloud className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" />
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          به‌روزرسانی از راه دور سرویس ویندوزی:
                        </span>
                        {isUpToDate ? (
                          <StatusText tone="success">همگام با آخرین نسخه سرور</StatusText>
                        ) : needsUpdate ? (
                          <StatusText tone="warning">
                            نسخه جدید روی سرور آماده است ({serverAgentRelease?.version} · #{serverHash})
                          </StatusText>
                        ) : (
                          <StatusText tone="neutral">در انتظار گزارش نسخه عامل</StatusText>
                        )}
                        <StatusText tone={agent.autoUpdateEnabled ? 'success' : 'neutral'}>
                          {agent.autoUpdateEnabled ? 'آپدیت خودکار: فعال' : 'آپدیت خودکار: غیرفعال'}
                        </StatusText>
                        {agent.forceUpdateRequestedAt && (
                          <StatusText tone="info">فرمان به‌روزرسانی در صف ضربان بعدی</StatusText>
                        )}
                        {updateLabelFa && <StatusText tone={updateTone}>{updateLabelFa}</StatusText>}
                      </div>
                      {(agent.lastUpdateMessage || agent.lastUpdatedAt) && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {agent.lastUpdateMessage || 'آخرین وضعیت به‌روزرسانی ثبت شد.'}
                          {agent.lastUpdatedAt ? ` (${formatDateTimeFa(agent.lastUpdatedAt)})` : ''}
                        </p>
                      )}
                    </div>

                    {isAdmin && agent.status !== 'revoked' && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <ErpButton
                          size="sm"
                          variant="secondary"
                          disabled={busyId === agent.agentId}
                          onClick={() => handleToggleAutoUpdate(agent)}
                        >
                          {agent.autoUpdateEnabled ? 'غیرفعال‌سازی آپدیت خودکار' : 'فعال‌سازی آپدیت خودکار'}
                        </ErpButton>
                        <ErpButton
                          size="sm"
                          variant={needsUpdate ? 'primary' : 'secondary'}
                          disabled={busyId === agent.agentId || !serverAgentRelease}
                          icon={<DownloadCloud className="w-3.5 h-3.5" />}
                          onClick={() => handleTriggerSelfUpdate(agent)}
                        >
                          به‌روزرسانی سرویس صندوق
                        </ErpButton>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Direct Editable Sync Interval Strip */}
              {(() => {
                const currentSec = agent.syncIntervalSec || 120;
                const draftSec = intervalDrafts[agent.agentId] ?? currentSec;
                const isIntervalDirty = Number(draftSec) !== Number(currentSec);
                const presets = [
                  { sec: 60, label: '۱ دقیقه' },
                  { sec: 120, label: '۲ دقیقه' },
                  { sec: 300, label: '۵ دقیقه' },
                  { sec: 900, label: '۱۵ دقیقه' },
                  { sec: 1800, label: '۳۰ دقیقه' },
                  { sec: 3600, label: '۱ ساعت' },
                ];
                return (
                  <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 text-xs">
                    <div className="space-y-1">
                      <div className="font-bold text-slate-800 dark:text-slate-200">
                        بازه همگام‌سازی خودکار سرویس صندوق (سپیدار)
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {presets.map((p) => (
                          <button
                            key={p.sec}
                            type="button"
                            onClick={() =>
                              setIntervalDrafts((prev) => ({ ...prev, [agent.agentId]: p.sec }))
                            }
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border cursor-pointer transition-colors ${
                              Number(draftSec) === p.sec
                                ? 'bg-cyan-600 text-white border-cyan-600'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        <span>ثانیه:</span>
                        <input
                          type="number"
                          min={30}
                          max={86400}
                          dir="ltr"
                          value={draftSec}
                          onChange={(e) =>
                            setIntervalDrafts((prev) => ({
                              ...prev,
                              [agent.agentId]: Number(e.target.value) || 0,
                            }))
                          }
                          className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-left text-slate-900 dark:text-slate-100"
                        />
                      </label>
                      <ErpButton
                        size="sm"
                        variant={isIntervalDirty ? 'primary' : 'secondary'}
                        disabled={busyId === agent.agentId}
                        onClick={() => handleSaveSyncInterval(agent)}
                      >
                        ذخیره بازه همگام‌سازی
                      </ErpButton>
                    </div>
                  </div>
                );
              })()}

              {/* Active Backfill Status */}
              {agent.backfillRequest && (
                <div className="p-3 rounded-xl border border-cyan-200 dark:border-cyan-500/30 bg-cyan-50/70 dark:bg-cyan-950/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-bold text-cyan-900 dark:text-cyan-200">
                      دریافت تاریخی (Backfill): {agent.backfillRequest.fromDate} تا {agent.backfillRequest.toDate}
                    </span>
                    {agent.backfillRequest.message && (
                      <span className="text-cyan-700 dark:text-cyan-300 mr-2">
                        — {agent.backfillRequest.message}
                      </span>
                    )}
                  </div>
                  <StatusText
                    tone={
                      agent.backfillRequest.status === 'completed'
                        ? 'success'
                        : agent.backfillRequest.status === 'failed'
                        ? 'danger'
                        : 'info'
                    }
                  >
                    {agent.backfillRequest.status}
                  </StatusText>
                </div>
              )}

              {agent.lastError && (
                <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-950/30 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>آخرین خطا: {agent.lastError}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Checkpoints Table */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
            وضعیت Checkpoint همگام‌سازی افزایشی جدول‌های صندوق
          </h4>
          <span className="text-[11px] text-slate-500">{checkpoints.length} جدول ثبت‌شده</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 dark:bg-slate-950/80 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3 font-bold">موجودیت صندوق</th>
                <th className="py-2.5 px-3 font-bold">شناسه عامل</th>
                <th className="py-2.5 px-3 font-bold">آخرین تاریخ تغییر مبدأ</th>
                <th className="py-2.5 px-3 font-bold">آخرین شناسه (ID)</th>
                <th className="py-2.5 px-3 font-bold">تعداد دریافت‌شده</th>
                <th className="py-2.5 px-3 font-bold">زمان آخرین دریافت</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {checkpoints.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-400">
                    هنوز هیچ بسته داده‌ای از سرویس ویندوزی دریافت نشده است.
                  </td>
                </tr>
              ) : (
                checkpoints.map((cp) => (
                  <tr key={`${cp.agentId}-${cp.entityType}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-3 font-bold text-slate-800 dark:text-slate-200">
                      {SEPIDAR_ENTITY_LABELS_FA[cp.entityType] || cp.entityType}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-500">{cp.agentId}</td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-300">
                      {cp.lastModDate ? cp.lastModDate.slice(0, 19).replace('T', ' ') : '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-300">
                      {cp.lastSourceId || '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold tabular-nums">
                      {cp.totalReceived.toLocaleString('fa-IR')}
                    </td>
                    <td className="py-2.5 px-3 text-slate-500">{formatDateTimeFa(cp.lastSyncedAt)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Agent Modal */}
      <UnifiedModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="ایجاد عامل ویندوزی جدید صندوق سپیدار"
        subtitle="پس از ایجاد، شناسه و کلید امنیتی را در ویزارد نصب ویندوز وارد کنید."
        icon={<Server className="w-5 h-5" />}
        onSave={handleCreateAgent}
        saveLabel="ایجاد عامل و صدور کلید"
        saveDisabled={busyId === 'create'}
      >
        <div className="space-y-4 text-xs">
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              نام توصیفی نصب صندوق
            </label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="مثال: صندوق سپیدار شعبه مرکزی - سیستم صندوق ۱"
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                شعبه هدف اولیه (تایید نهایی در ویزارد ویندوز)
              </label>
              <select
                value={newBranchId}
                onChange={(e) => setNewBranchId(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.id})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                بازه همگام‌سازی خودکار (ثانیه)
              </label>
              <input
                type="number"
                min={30}
                max={3600}
                value={newIntervalSec}
                onChange={(e) => setNewIntervalSec(Number(e.target.value) || 120)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="block font-bold text-slate-700 dark:text-slate-300">
              تاریخ شروع انتقال اسناد از صندوق (اختیاری — شمسی یا میلادی)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                dir="ltr"
                value={newStartDateInput}
                onChange={(e) => setNewStartDateInput(e.target.value)}
                placeholder="شمسی: 1405/01/01 یا میلادی: 2026-03-21"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
              />
              <input
                type="date"
                value={newStartPreview.iso || ''}
                onChange={(e) => {
                  const dual = formatSyncStartDateDualFa(e.target.value);
                  setNewStartDateInput(dual ? dual.jalali : e.target.value);
                }}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
            {newStartPreview.error ? (
              <p className="text-[11px] font-bold text-rose-600">{newStartPreview.error}</p>
            ) : newStartPreview.dual ? (
              <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                شروع اسناد از {newStartPreview.dual.jalali} (میلادی {newStartPreview.dual.gregorian})
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <label className="block font-bold text-slate-700 dark:text-slate-300">
              تاریخ پایان انتقال اسناد از صندوق (اختیاری — برای محدودسازی دوره)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                dir="ltr"
                value={newEndDateInput}
                onChange={(e) => setNewEndDateInput(e.target.value)}
                placeholder="شمسی: 1405/12/29 یا میلادی: 2027-03-20"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
              />
              <input
                type="date"
                value={newEndPreview.iso || ''}
                onChange={(e) => {
                  const dual = formatSyncStartDateDualFa(e.target.value);
                  setNewEndDateInput(dual ? dual.jalali : e.target.value);
                }}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
              />
            </div>
            {newEndPreview.error || newRangeError ? (
              <p className="text-[11px] font-bold text-rose-600">{newEndPreview.error || newRangeError}</p>
            ) : newEndPreview.dual ? (
              <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                پایان اسناد تا {newEndPreview.dual.jalali} (میلادی {newEndPreview.dual.gregorian})
              </p>
            ) : (
              <p className="text-[11px] text-slate-500">
                در صورت خالی گذاشتن، سقف زمانی اعمال نمی‌شود. اطلاعات پایه همواره بدون محدودیت تاریخی خوانده می‌شوند.
              </p>
            )}
          </div>
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
              نام دیتابیس مبدأ در SQL Server (پیش‌فرض سرور {SEPIDAR_DEFAULT_SQL_HOST}\{SEPIDAR_DEFAULT_SQL_INSTANCE})
            </label>
            <input
              type="text"
              dir="ltr"
              value={newSourceDbName}
              onChange={(e) => setNewSourceDbName(e.target.value)}
              placeholder={SEPIDAR_DEFAULT_DB_NAME}
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono"
            />
          </div>
          <p className="text-[11px] text-slate-500 leading-5">
            سرور پیش‌فرض سرویس ویندوزی <span className="font-mono font-bold" dir="ltr">{SEPIDAR_DEFAULT_SQL_HOST}\{SEPIDAR_DEFAULT_SQL_INSTANCE}</span> و دیتابیس <span className="font-mono font-bold">{newSourceDbName.trim() || SEPIDAR_DEFAULT_DB_NAME}</span> است و تا پیش از تایید شعبه در راه‌اندازی اولیه، هیچ داده‌ای دریافت نخواهد شد.
          </p>
        </div>
      </UnifiedModal>

      {/* Configure Sync Date Window Modal (Start & End) */}
      <UnifiedModal
        open={Boolean(startDateModalAgent)}
        onClose={() => setStartDateModalAgent(null)}
        title="تنظیم بازه تاریخ انتقال اطلاعات از سپیدار"
        subtitle={startDateModalAgent ? `${startDateModalAgent.agentName} (${startDateModalAgent.agentId})` : ''}
        icon={<Calendar className="w-5 h-5" />}
        onSave={handleSaveStartDate}
        saveLabel="ذخیره بازه تاریخی"
        saveDisabled={
          Boolean(editStartPreview.error) ||
          Boolean(editEndPreview.error) ||
          Boolean(editRangeError) ||
          busyId === startDateModalAgent?.agentId
        }
      >
        <div className="space-y-4 text-xs">
          <p className="text-slate-600 dark:text-slate-300 leading-5">
            با تعیین تاریخ شروع و پایان، سرویس ویندوزی و سرور ERP صرفاً اسناد فروش، خرید، دریافت و پرداخت داخل همین بازه را از دیتابیس <span className="font-mono font-bold">{startDateModalAgent?.sourceDbName || SEPIDAR_DEFAULT_DB_NAME}</span> دریافت می‌کنند.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                تاریخ شروع (شمسی یا میلادی)
              </label>
              <input
                type="text"
                dir="ltr"
                value={editStartDateInput}
                onChange={(e) => setEditStartDateInput(e.target.value)}
                placeholder="مثال شمسی: 1405/01/01"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                انتخاب تقویم شروع (میلادی SQL)
              </label>
              <input
                type="date"
                value={editStartPreview.iso || ''}
                onChange={(e) => {
                  const dual = formatSyncStartDateDualFa(e.target.value);
                  setEditStartDateInput(dual ? dual.jalali : e.target.value);
                }}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                تاریخ پایان (اختیاری — شمسی یا میلادی)
              </label>
              <input
                type="text"
                dir="ltr"
                value={editEndDateInput}
                onChange={(e) => setEditEndDateInput(e.target.value)}
                placeholder="مثال شمسی: 1405/12/29"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                انتخاب تقویم پایان (میلادی SQL)
              </label>
              <input
                type="date"
                value={editEndPreview.iso || ''}
                onChange={(e) => {
                  const dual = formatSyncStartDateDualFa(e.target.value);
                  setEditEndDateInput(dual ? dual.jalali : e.target.value);
                }}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
          </div>

          {editStartPreview.error || editEndPreview.error || editRangeError ? (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 font-bold">
              {editStartPreview.error || editEndPreview.error || editRangeError}
            </div>
          ) : editStartPreview.dual || editEndPreview.dual ? (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
              <span>
                بازه انتقال:{' '}
                <strong>{editStartPreview.dual ? editStartPreview.dual.jalali : 'بدون شروع'}</strong> تا{' '}
                <strong>{editEndPreview.dual ? editEndPreview.dual.jalali : 'نامحدود'}</strong>
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditStartDateInput('');
                  setEditEndDateInput('');
                }}
                className="text-[11px] underline text-slate-600 dark:text-slate-300 shrink-0 cursor-pointer"
              >
                حذف محدودیت‌ها
              </button>
            </div>
          ) : (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400">
              بدون محدودیت تاریخی — همه اسناد موجود در صندوق خوانده می‌شوند.
            </div>
          )}

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-cyan-50/70 dark:bg-cyan-950/30 border border-cyan-200 dark:border-cyan-500/30 cursor-pointer">
            <input
              type="checkbox"
              checked={resetCheckpointsOnDateChange}
              onChange={(e) => setResetCheckpointsOnDateChange(e.target.checked)}
              className="mt-0.5"
            />
            <span className="text-cyan-900 dark:text-cyan-200 leading-5">
              بازنشانی Checkpoint اسناد (فروش، خرید، دریافت، پرداخت) تا عامل ویندوزی بلافاصله دریافت را از همین تاریخ شروع کند (بدون حذف رکوردهای قبلی staging و بدون تغییر در اطلاعات پایه).
            </span>
          </label>
        </div>
      </UnifiedModal>

      {/* One-time Secret Key Modal */}
      <UnifiedModal
        open={Boolean(revealedKey)}
        onClose={() => setRevealedKey(null)}
        title={revealedKey?.title || 'کلید امنیتی عامل'}
        icon={<KeyRound className="w-5 h-5" />}
        footer={
          <ErpButton variant="primary" onClick={() => setRevealedKey(null)}>
            ذخیره کردم، بستن پنجره
          </ErpButton>
        }
      >
        {revealedKey && (
          <div className="space-y-4 text-xs">
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 leading-5">
              این کلید به صورت هش‌شده (SHA-256) در سرور ذخیره می‌شود و پس از بستن این پنجره دیگر قابل مشاهده نیست. در صورت مفقود شدن می‌توانید کلید جدید صادر کنید.
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div>
                  <span className="block text-[10px] text-slate-500">Agent ID</span>
                  <span className="font-mono font-bold text-slate-900 dark:text-slate-100">{revealedKey.agentId}</span>
                </div>
                <ErpButton
                  size="sm"
                  variant="secondary"
                  icon={copiedField === 'id' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  onClick={() => handleCopy(revealedKey.agentId, 'id')}
                >
                  {copiedField === 'id' ? 'کپی شد' : 'کپی'}
                </ErpButton>
              </div>
              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 gap-2">
                <div className="min-w-0">
                  <span className="block text-[10px] text-slate-500">Agent API Key (محرمانه)</span>
                  <span className="font-mono font-bold text-rose-700 dark:text-rose-400 break-all">
                    {revealedKey.plainApiKey}
                  </span>
                </div>
                <ErpButton
                  size="sm"
                  variant="secondary"
                  icon={copiedField === 'key' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  onClick={() => handleCopy(revealedKey.plainApiKey, 'key')}
                >
                  {copiedField === 'key' ? 'کپی شد' : 'کپی'}
                </ErpButton>
              </div>
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* Admin Branch Change Modal */}
      <UnifiedModal
        open={Boolean(branchModalAgent)}
        onClose={() => setBranchModalAgent(null)}
        title="تغییر شعبه متصل به عامل صندوق (عملیات مدیریتی)"
        icon={<ShieldAlert className="w-5 h-5" />}
        onSave={handleSaveBranchChange}
        saveLabel="تایید و تغییر شعبه"
        saveDisabled={!confirmBranchChecked || !targetBranchId || targetBranchId === branchModalAgent?.branchId}
      >
        {branchModalAgent && (
          <div className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300 leading-5">
              عامل <span className="font-mono font-bold">{branchModalAgent.agentId}</span> هم‌اکنون به شعبه{' '}
              <span className="font-bold">{branchModalAgent.branchName || branchModalAgent.branchId}</span> متصل است.
              تغییر شعبه در سابقه عملیات ممیزی ثبت می‌شود.
            </p>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">شعبه جدید ERP</label>
              <select
                value={targetBranchId}
                onChange={(e) => setTargetBranchId(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.id})
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmBranchChecked}
                onChange={(e) => setConfirmBranchChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span className="text-amber-900 dark:text-amber-200 leading-5">
                تایید می‌کنم که این نصب صندوق سپیدار متعلق به شعبه انتخاب‌شده است و داده‌های بعدی صرفاً در staging همین شعبه ذخیره شوند.
              </span>
            </label>
          </div>
        )}
      </UnifiedModal>

      {/* Historical Backfill Modal */}
      <UnifiedModal
        open={Boolean(backfillAgent)}
        onClose={() => setBackfillAgent(null)}
        title="دریافت تاریخی اسناد بر اساس بازه تاریخ (Backfill)"
        subtitle="اسناد تاریخی فقط وارد staging می‌شوند و با داده‌های فروش اکسل قبلی مقایسه تکراری خواهند شد."
        icon={<History className="w-5 h-5" />}
        onSave={handleRequestBackfill}
        saveLabel="ثبت درخواست دریافت تاریخی"
        saveDisabled={!bfFromDate || !bfToDate || bfEntities.length === 0}
      >
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">از تاریخ (میلادی SQL)</label>
              <input
                type="date"
                value={bfFromDate}
                onChange={(e) => setBfFromDate(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1.5">تا تاریخ (میلادی SQL)</label>
              <input
                type="date"
                value={bfToDate}
                onChange={(e) => setBfToDate(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
          </div>
          <div>
            <label className="block font-bold text-slate-700 dark:text-slate-300 mb-2">انواع اسناد جهت دریافت</label>
            <div className="grid grid-cols-2 gap-2">
              {SEPIDAR_DOCUMENT_ENTITY_TYPES.map((et) => {
                const checked = bfEntities.includes(et);
                return (
                  <label
                    key={et}
                    className="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setBfEntities((prev) =>
                          prev.includes(et) ? prev.filter((x) => x !== et) : [...prev, et]
                        )
                      }
                    />
                    <span>{SEPIDAR_ENTITY_LABELS_FA[et]}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      </UnifiedModal>

      {/* Delete Sepidar Windows Agent Confirmation Modal */}
      <UnifiedModal
        open={Boolean(deleteAgentTarget)}
        onClose={() => setDeleteAgentTarget(null)}
        title="حذف عامل ویندوزی صندوق سپیدار"
        subtitle={deleteAgentTarget ? `${deleteAgentTarget.agentName} (${deleteAgentTarget.agentId})` : ''}
        icon={<Trash2 className="w-5 h-5" />}
        onSave={handleConfirmDeleteAgent}
        saveLabel="تأیید و حذف عامل"
        saveDisabled={busyId === deleteAgentTarget?.agentId}
      >
        <div className="space-y-3 text-xs leading-6 text-slate-700 dark:text-slate-300">
          <p className="font-bold text-rose-700 dark:text-rose-300">
            آیا از حذف کامل عامل ویندوزی «{deleteAgentTarget?.agentName}» مطمئن هستید؟
          </p>
          <ul className="list-disc pr-5 space-y-1 text-slate-600 dark:text-slate-400">
            <li>کلید API و دسترسی این نصب فوری باطل می‌شود و دیگر قادر به ارسال داده نخواهد بود.</li>
            <li>داده‌های Staging، فاکتورهای فروش و گزارش‌های ثبت‌شده قبلی در ERP حفظ می‌شوند و حذف نخواهند شد.</li>
            <li>در صورت نیاز روی سیستم ویندوز صندوق، فایل <span className="font-mono">uninstall-service.bat</span> را نیز اجرا کنید.</li>
          </ul>
        </div>
      </UnifiedModal>

      {/* Purge & Re-sync from Configured Period Start Modal (Admin Only) */}
      <UnifiedModal
        open={Boolean(purgeAgentTarget)}
        onClose={() => setPurgeAgentTarget(null)}
        title="پاکسازی داده‌های دریافت‌شده و دریافت مجدد از ابتدای دوره"
        subtitle={
          purgeAgentTarget
            ? `${purgeAgentTarget.agentName} — شعبه ${purgeAgentTarget.branchName || purgeAgentTarget.branchId}`
            : ''
        }
        icon={<RotateCcw className="w-5 h-5" />}
        onSave={handleConfirmPurgeAndResync}
        saveLabel={busyId === purgeAgentTarget?.agentId ? 'در حال پاکسازی...' : 'تأیید، پاکسازی و دریافت مجدد'}
        saveDisabled={
          !purgeConfirmChecked ||
          (purgeIncludeImportedDocs && !purgeConfirmImportedChecked) ||
          busyId === purgeAgentTarget?.agentId
        }
      >
        {purgeAgentTarget && (
          <div className="space-y-4 text-xs leading-6">
            {/* Active Configured Date Window */}
            <div className="p-3 rounded-xl bg-cyan-50/70 dark:bg-cyan-950/30 border border-cyan-200 dark:border-cyan-500/30 text-cyan-900 dark:text-cyan-200">
              <div className="font-black mb-0.5">بازه دوره تنظیم‌شده برای دریافت مجدد:</div>
              <div>
                {(() => {
                  const dStart = formatSyncStartDateDualFa(purgeAgentTarget.syncStartDate);
                  const dEnd = formatSyncStartDateDualFa(purgeAgentTarget.syncEndDate);
                  if (!dStart && !dEnd) {
                    return 'بدون محدودیت تاریخ (کل اسناد موجود در پایگاه داده صندوق از ابتدا خوانده می‌شود)';
                  }
                  return `از ${dStart ? `${dStart.jalali} (${dStart.gregorian})` : 'ابتدا'} تا ${
                    dEnd ? `${dEnd.jalali} (${dEnd.gregorian})` : 'اکنون'
                  }`;
                })()}
              </div>
            </div>

            {/* Default Action & Protected Data Guarantee */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/25 border border-rose-200 dark:border-rose-500/30 space-y-1">
                <div className="font-black text-rose-800 dark:text-rose-300">مواردی که پاک و مجدداً دریافت می‌شوند:</div>
                <ul className="list-disc pr-4 text-[11px] text-rose-900/90 dark:text-rose-200/90 space-y-0.5">
                  <li>تمام اسناد و گردش‌های موقت (فاکتور فروش، خرید، رسید دریافت و برگه پرداخت) در جدول Staging این شعبه</li>
                  <li>بازنشانی Checkpoint اسناد و ثبت فرمان دریافت فوری از ابتدای دوره</li>
                </ul>
              </div>
              <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-500/30 space-y-1">
                <div className="font-black text-emerald-800 dark:text-emerald-300">مواردی که کاملاً حفظ می‌شوند:</div>
                <ul className="list-disc pr-4 text-[11px] text-emerald-900/90 dark:text-emerald-200/90 space-y-0.5">
                  <li>تنظیمات عامل، کلید امنیتی، نگاشت کدهای وضعیت و گزارش ممیزی</li>
                  <li>مانده اول دوره صندوق، تطبیق‌های روزانه قفل‌شده و ارقام کنترلی ماهانه</li>
                  <li>اطلاعات عملیاتی ERP و لینک کالاها/مشتریان (در حالت پیش‌فرض)</li>
                </ul>
              </div>
            </div>

            {/* Optional Scopes */}
            <div className="space-y-2.5">
              <label className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={purgeIncludeMasterData}
                  onChange={(e) => setPurgeIncludeMasterData(e.target.checked)}
                  className="mt-1 shrink-0"
                />
                <div className="space-y-0.5">
                  <div className="font-bold text-slate-800 dark:text-slate-200">
                    پاکسازی و بازخوانی مجدد اطلاعات پایه (کالاها، مشتریان، انبارها، صندوق‌ها، بانک‌ها و کارتخوان‌ها)
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    اختیاری — در صورت انتخاب، رکوردهای پایه استیجینگ پاک و از نو دریافت می‌شوند و تطبیق خودکار بر اساس کد و عنوان مجدداً اجرا می‌شود (اطلاعات ثبت‌شده در ERP حذف نمی‌شوند).
                  </p>
                </div>
              </label>

              <div className="rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/60 dark:bg-amber-950/20 p-3 space-y-2.5">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={purgeIncludeImportedDocs}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setPurgeIncludeImportedDocs(next);
                      if (!next) setPurgeConfirmImportedChecked(false);
                    }}
                    className="mt-1 shrink-0"
                  />
                  <div className="space-y-0.5">
                    <div className="font-bold text-amber-900 dark:text-amber-200">
                      پاکسازی آرشیو اسناد قبلاً تأیید و منتقل‌شده این شعبه (برای بازسازی کامل از صفر)
                    </div>
                    <p className="text-[11px] text-amber-800/90 dark:text-amber-300/80">
                      پیش‌فرض غیرفعال است. فقط زمانی انتخاب کنید که بخواهید سابقه اسناد منتقل‌شده در آرشیو سپیدار هم پاک شود تا تمام اسناد پس از دریافت مجدد دوباره قابل تأیید باشند.
                    </p>
                  </div>
                </label>

                {purgeIncludeImportedDocs && (
                  <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-rose-100/80 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-500/40 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={purgeConfirmImportedChecked}
                      onChange={(e) => setPurgeConfirmImportedChecked(e.target.checked)}
                      className="mt-1 shrink-0"
                    />
                    <span className="text-[11px] font-bold text-rose-800 dark:text-rose-200">
                      تأیید دوم: مطلع هستم که آرشیو اسناد منتقل‌شده سپیدار و تاریخچه انتقال اسناد این شعبه پاک خواهد شد.
                    </span>
                  </label>
                )}
              </div>
            </div>

            {/* Mandatory Final Confirmation */}
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-500/40 cursor-pointer">
              <input
                type="checkbox"
                checked={purgeConfirmChecked}
                onChange={(e) => setPurgeConfirmChecked(e.target.checked)}
                className="mt-1 shrink-0"
              />
              <span className="font-bold text-rose-900 dark:text-rose-200">
                تأیید می‌کنم داده‌های انتخاب‌شده در همین شعبه پاکسازی شوند و سرویس ویندوزی بلافاصله دریافت را از ابتدای بازه دوره تنظیم‌شده آغاز کند.
              </span>
            </label>
          </div>
        )}
      </UnifiedModal>
    </div>
  );
};
