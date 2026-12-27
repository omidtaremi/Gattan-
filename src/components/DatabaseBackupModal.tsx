/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import { AppDatabase, User } from '../types';
import {
  Database,
  Download,
  Upload,
  CheckCircle,
  FolderOpen,
  CalendarClock,
  RotateCcw,
  Trash2,
  HardDrive,
  FileJson,
  FolderCheck,
  X,
  RefreshCw,
  AlertTriangle,
  Server,
  CloudUpload,
  FileSpreadsheet,
  ShieldCheck,
  Clock,
  Sparkles,
} from 'lucide-react';
import { isAdminUser } from '../shared/rbac';
import { toPersianDigits } from '../utils/persianUtils';
import { ErpButton, UnifiedModal } from './ui/UnifiedErpUi';
import {
  type DailyBackupSettings,
  type DailyBackupMetadata,
  DEFAULT_DAILY_BACKUP_SETTINGS,
  getDailyBackupSettings,
  listDailyBackupsMeta,
  getDailyBackupRecordById,
  deleteDailyBackupById,
  pickBackupDirectory,
  clearBackupDirectory,
  isFileSystemAccessSupported,
  performDatabaseBackup,
  triggerBackupDownload,
  parseAndValidateBackupJson,
  fetchServerBackups,
  createServerBackup,
  uploadServerBackupFile,
  restoreServerBackup,
  downloadServerBackup,
  deleteServerBackup,
  updateServerBackupSchedule,
  pruneExpiredServerBackupsApi,
  previewDatabaseLighteningApi,
  executeDatabaseLighteningApi,
  type DbLighteningPreview,
  type ServerBackupItem,
  type ServerBackupJobStatus,
  type ServerBackupKind,
  type ServerBackupScheduleConfig,
  type ServerBackupSchedulerStatus,
} from '../services/backupService';
import { clearBranchCacheForReload } from '../utils/idbStorage';
import { getSyncBranchId } from '../services/postgresSyncService';

interface DatabaseBackupModalProps {
  isOpen: boolean;
  onClose: () => void;
  db: AppDatabase;
  currentUser: User;
  serverMode: 'postgres' | 'local';
  backupRevision: number;
  onRestoreDatabase: (restoredDb: AppDatabase, sourceLabel: string) => Promise<boolean>;
  onExportExcelBackup: () => void;
  onImportExcelBackup: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onExportDibalExcelBackup: () => void;
  onImportDibalExcelBackup: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onPurgeAllDatabase: () => void;
  askConfirm: (title: string, message: string, onConfirm: () => void) => void;
}

const BACKUP_KIND_META: Record<
  ServerBackupKind,
  { label: string; badgeClass: string }
> = {
  manual: {
    label: 'بکاپ دستی',
    badgeClass: 'bg-sky-100 dark:bg-sky-500/20 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30',
  },
  scheduled_0600: {
    label: 'خودکار ۰۶:۰۰ صبح',
    badgeClass: 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/30',
  },
  scheduled_2359: {
    label: 'خودکار ۲۳:۵۹ شب',
    badgeClass: 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-500/30',
  },
  incremental_30m: {
    label: 'تغییرات ۳۰ دقیقه‌ای',
    badgeClass: 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30',
  },
  pre_restore: {
    label: 'ایمنی پیش از بازیابی',
    badgeClass: 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30',
  },
  uploaded: {
    label: 'آپلود دستی',
    badgeClass: 'bg-violet-100 dark:bg-violet-500/20 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-500/30',
  },
};

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '۰ بایت';
  if (bytes < 1024) return `${toPersianDigits(bytes)} بایت`;
  if (bytes < 1024 * 1024) return `${toPersianDigits((bytes / 1024).toFixed(1))} KB`;
  return `${toPersianDigits((bytes / (1024 * 1024)).toFixed(2))} MB`;
}

function fmtFaDateTime(iso?: string | null): string {
  if (!iso) return 'هنوز اجرا نشده';
  try {
    return toPersianDigits(
      new Date(iso).toLocaleString('fa-IR', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    );
  } catch {
    return String(iso);
  }
}

export default function DatabaseBackupModal({
  isOpen,
  onClose,
  db,
  currentUser,
  serverMode,
  backupRevision,
  onRestoreDatabase,
  onExportExcelBackup,
  onImportExcelBackup,
  onExportDibalExcelBackup,
  onImportDibalExcelBackup,
  askConfirm,
}: DatabaseBackupModalProps) {
  const isAdmin = isAdminUser(currentUser);
  const fsSupported = isFileSystemAccessSupported();

  const [activeTab, setActiveTab] = useState<'server' | 'maintenance' | 'local' | 'excel'>(
    serverMode === 'postgres' ? 'server' : 'local'
  );
  const [settings, setSettings] = useState<DailyBackupSettings>(DEFAULT_DAILY_BACKUP_SETTINGS);
  const [history, setHistory] = useState<DailyBackupMetadata[]>([]);
  const [serverBackups, setServerBackups] = useState<ServerBackupItem[]>([]);
  const [scheduler, setScheduler] = useState<ServerBackupSchedulerStatus | null>(null);
  const [backupScope, setBackupScope] = useState<'branch' | 'all'>('branch');
  const [kindFilter, setKindFilter] = useState<ServerBackupKind | 'all'>('all');
  const [manualNote, setManualNote] = useState('');
  const [includeRawSyncTables, setIncludeRawSyncTables] = useState(false);
  const [activeJob, setActiveJob] = useState<ServerBackupJobStatus | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Live-VPS PostgreSQL Database Lightening state
  const [dbPreview, setDbPreview] = useState<DbLighteningPreview | null>(null);
  const [dbLogRetentionDays, setDbLogRetentionDays] = useState<number>(14);
  const [selectedRuleIds, setSelectedRuleIds] = useState<string[]>([]);
  const [pruneBackupsDuringClean, setPruneBackupsDuringClean] = useState<boolean>(true);
  const [runVacuumDuringClean, setRunVacuumDuringClean] = useState<boolean>(true);
  const [dbMaintLoading, setDbMaintLoading] = useState<boolean>(false);

  const loadDbMaintenancePreview = async (daysOverride?: number) => {
    if (!isAdmin || serverMode !== 'postgres') return;
    setDbMaintLoading(true);
    try {
      const res = await previewDatabaseLighteningApi(daysOverride ?? dbLogRetentionDays);
      if (res.ok && res.preview) {
        setDbPreview(res.preview);
        setSelectedRuleIds(
          res.preview.categories.filter((c) => c.eligibleRows > 0 && !c.optInOnly).map((c) => c.id)
        );
        if (res.scheduler) setScheduler(res.scheduler);
      } else if (res.error) {
        setStatusBanner({ type: 'error', text: res.error });
      }
    } finally {
      setDbMaintLoading(false);
    }
  };

  const loadBackupState = async (scopeOverride?: 'branch' | 'all') => {
    if (!isAdmin) return;
    setIsBusy(true);
    try {
      const targetScope = scopeOverride ?? backupScope;
      const [s, h, srv] = await Promise.all([
        getDailyBackupSettings(),
        listDailyBackupsMeta(),
        fetchServerBackups(targetScope),
      ]);
      setSettings(s);
      setHistory(h);
      if (srv.ok) {
        setServerBackups(srv.backups);
        if (srv.scheduler) {
          setScheduler(srv.scheduler);
          if (srv.scheduler.config.logRetentionDays) {
            setDbLogRetentionDays(srv.scheduler.config.logRetentionDays);
          }
        }
      } else if (srv.error && serverMode === 'postgres') {
        setStatusBanner({ type: 'error', text: srv.error });
      }
    } finally {
      setIsBusy(false);
    }
  };

  useEffect(() => {
    if (isOpen && isAdmin) {
      void loadBackupState();
      if (serverMode === 'postgres') {
        void loadDbMaintenancePreview();
      }
    }
  }, [isOpen, isAdmin, backupRevision]);

  const filteredServerBackups = useMemo(() => {
    if (kindFilter === 'all') return serverBackups;
    return serverBackups.filter((b) => b.kind === kindFilter);
  }, [serverBackups, kindFilter]);

  if (!isOpen) return null;

  const handleScopeChange = async (nextScope: 'branch' | 'all') => {
    setBackupScope(nextScope);
    await loadBackupState(nextScope);
  };

  const handleUpdateSchedule = async (patch: Partial<ServerBackupScheduleConfig>) => {
    setSavingSchedule(true);
    setStatusBanner(null);
    try {
      const res = await updateServerBackupSchedule(patch);
      if (!res.ok) {
        setStatusBanner({ type: 'error', text: res.error || 'خطا در ذخیره تنظیمات زمان‌بندی' });
        return;
      }
      if (res.scheduler) setScheduler(res.scheduler);
      setStatusBanner({ type: 'success', text: 'تنظیمات زمان‌بندی پشتیبان‌گیری خودکار روی سرور ذخیره شد.' });
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleCreateServerBackup = async (opts?: { kind?: ServerBackupKind; onlyIfChanged?: boolean }) => {
    if (!isAdmin) return;
    setIsBusy(true);
    setStatusBanner(null);
    setActiveJob({
      jobId: 'pending',
      type: 'backup',
      status: 'running',
      branchId: '',
      stage: 'ارسال درخواست پشتیبان‌گیری به سرور...',
      percent: 5,
      startedAt: new Date().toISOString(),
    });
    try {
      const res = await createServerBackup({
        kind: opts?.kind || 'manual',
        onlyIfChanged: opts?.onlyIfChanged,
        includeRawSyncTables,
        note: manualNote.trim() || undefined,
        onProgress: (job) => setActiveJob(job),
      });
      if (!res.ok) {
        setStatusBanner({ type: 'error', text: res.error || 'خطا در ایجاد پشتیبان روی سرور' });
        return;
      }
      setManualNote('');
      await loadBackupState();
      setStatusBanner({
        type: res.skipped ? 'info' : 'success',
        text: res.message || 'نسخه پشتیبان جامع روی سرور ذخیره شد.',
      });
    } finally {
      setActiveJob(null);
      setIsBusy(false);
    }
  };

  const handleUploadServerBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !isAdmin) return;
    setIsBusy(true);
    setStatusBanner(null);
    setActiveJob({
      jobId: 'upload',
      type: 'backup',
      status: 'running',
      branchId: '',
      stage: 'در حال ارسال و اعتبارسنجی فایل پشتیبان روی سرور...',
      detail: file.name,
      percent: 45,
      startedAt: new Date().toISOString(),
    });
    try {
      const res = await uploadServerBackupFile(file);
      if (!res.ok) {
        setStatusBanner({ type: 'error', text: res.error || 'فایل پشتیبان نامعتبر است.' });
        return;
      }
      await loadBackupState();
      setStatusBanner({
        type: 'success',
        text: 'فایل پشتیبان روی سرور آپلود و تأیید شد. اکنون می‌توانید از لیست زیر آن را بازیابی کنید.',
      });
    } finally {
      setActiveJob(null);
      setIsBusy(false);
    }
  };

  const handleDownloadServerBackupItem = async (item: ServerBackupItem) => {
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await downloadServerBackup(item.filename);
      if (!res.ok) {
        setStatusBanner({ type: 'error', text: res.error || 'خطا در دانلود فایل پشتیبان' });
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleRestoreServerBackupItem = async (item: ServerBackupItem) => {
    if (!isAdmin) return;
    const currentActiveBranchId = getSyncBranchId();
    if (item.branchId && currentActiveBranchId && item.branchId !== currentActiveBranchId) {
      setStatusBanner({
        type: 'error',
        text: `این نسخه پشتیبان متعلق به شعبه «${item.branchName || item.branchId}» است. برای جلوگیری از تداخل اطلاعات شعبه‌ها، لطفاً ابتدا از نوار بالای صفحه وارد شعبه «${item.branchName || item.branchId}» شوید و سپس بازیابی را انجام دهید.`,
      });
      return;
    }
    askConfirm(
      'بازیابی جامع دیتابیس از سرور',
      `هشدار مهم: با بازیابی فایل «${item.filename}»، تمام اطلاعات شعبه فعلی (${item.branchName || currentActiveBranchId}) به این نسخه بازگردانده می‌شود. پیش از بازیابی، یک بکاپ ایمنی خودکار از وضعیت فعلی ذخیره خواهد شد. آیا ادامه می‌دهید؟`,
      async () => {
        setIsBusy(true);
        setStatusBanner(null);
        let reloadScheduled = false;
        setActiveJob({
          jobId: 'pending',
          type: 'restore',
          status: 'running',
          branchId: '',
          stage: 'ارسال درخواست بازیابی به سرور...',
          detail: item.filename,
          percent: 5,
          startedAt: new Date().toISOString(),
        });
        try {
          const res = await restoreServerBackup(item.filename, {
            onProgress: (job) => setActiveJob(job),
          });
          if (!res.ok) {
            setStatusBanner({ type: 'error', text: res.error || 'خطا در بازیابی پشتیبان سرور' });
            return;
          }
          setActiveJob({
            jobId: 'reloading',
            type: 'restore',
            status: 'running',
            branchId: '',
            stage: 'پاکسازی حافظه کش مرورگر و بارگذاری مجدد داده‌های بازیابی‌شده...',
            detail: res.message,
            percent: 99,
            startedAt: new Date().toISOString(),
          });
          // Wipe stale IndexedDB cache, sync versions, and offline outbox so reload reads fresh PostgreSQL data
          const activeBranch = getSyncBranchId();
          await clearBranchCacheForReload(activeBranch);
          if (item.branchId && item.branchId !== activeBranch) {
            await clearBranchCacheForReload(item.branchId);
          }
          setStatusBanner({
            type: 'success',
            text: `${res.message || 'بازیابی با موفقیت انجام شد.'} صفحه در حال بروزرسانی است...`,
          });
          reloadScheduled = true;
          setTimeout(() => window.location.reload(), 900);
        } finally {
          if (!reloadScheduled) {
            setActiveJob(null);
            setIsBusy(false);
          }
        }
      }
    );
  };

  const handleDeleteServerBackupItem = async (item: ServerBackupItem) => {
    askConfirm(
      'حذف نسخه پشتیبان سرور',
      `آیا از حذف دائمی فایل ${item.filename} از دیسک سرور مطمئن هستید؟`,
      async () => {
        setIsBusy(true);
        try {
          const res = await deleteServerBackup(item.filename);
          if (!res.ok) {
            setStatusBanner({ type: 'error', text: res.error || 'خطا در حذف فایل پشتیبان' });
          } else {
            await loadBackupState();
            setStatusBanner({ type: 'info', text: 'فایل پشتیبان از سرور حذف شد.' });
          }
        } finally {
          setIsBusy(false);
        }
      }
    );
  };

  const handlePruneExpired = async () => {
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await pruneExpiredServerBackupsApi();
      if (!res.ok) {
        setStatusBanner({ type: 'error', text: res.error || 'خطا در پاکسازی فایل‌های منقضی' });
        return;
      }
      await loadBackupState();
      setStatusBanner({ type: 'info', text: res.message || 'پاکسازی انجام شد.' });
    } finally {
      setIsBusy(false);
    }
  };

  const handleExecuteDbLightening = () => {
    if (!isAdmin || serverMode !== 'postgres') return;
    const includesSepidarArchive = selectedRuleIds.includes('archive_sepidar_transferred_payloads');
    askConfirm(
      'پاکسازی و سبک‌سازی ایمن دیتابیس VPS',
      `داده‌های منقضی (لاگ‌های قدیمی‌تر از ${toPersianDigits(dbLogRetentionDays)} روز، تکه‌های منسوخ قدیمی، نشست‌های منقضی و سنگ‌قبرهای قدیمی) بدون قفل‌شدن دیتابیس حذف می‌شوند. ${
        includesSepidarArchive
          ? 'هشدار: طبق انتخاب دستی شما، payload_json اسناد منتقل‌شده سپیدار قدیمی‌تر از بازه انتخابی خالی می‌شود (متادیتا، شماره سند، تاریخ، مبلغ، هش و شناسه ERP حفظ می‌شوند). '
          : 'تمامی داده‌های خام سپیدار و سامان، حقوق و دستمزد و اسناد حسابداری دست‌نخورده باقی می‌مانند. '
      }ادامه می‌دهید؟`,
      async () => {
        setDbMaintLoading(true);
        setStatusBanner(null);
        try {
          // Persist configured logRetentionDays to scheduler config too
          await updateServerBackupSchedule({ logRetentionDays: dbLogRetentionDays }).catch(() => undefined);
          const res = await executeDatabaseLighteningApi({
            logRetentionDays: dbLogRetentionDays,
            selectedRuleIds,
            pruneExpiredBackups: pruneBackupsDuringClean,
            runVacuumAnalyze: runVacuumDuringClean,
          });
          if (!res.ok || !res.result) {
            setStatusBanner({ type: 'error', text: res.error || 'خطا در اجرای سبک‌سازی دیتابیس' });
            return;
          }
          const r = res.result;
          await Promise.all([loadBackupState(), loadDbMaintenancePreview(dbLogRetentionDays)]);
          setStatusBanner({
            type: 'success',
            text: `سبک‌سازی با موفقیت انجام شد: ${toPersianDigits(r.totalDeletedRows)} رکورد منقضی${r.prunedBackupsRemoved > 0 ? ` و ${toPersianDigits(r.prunedBackupsRemoved)} بکاپ قدیمی` : ''} حذف و فضای دیتابیس به ${formatBytes(r.afterDatabaseBytes)} بهینه‌سازی شد (داده‌های خام سپیدار/سامان حفظ شدند).`,
          });
        } finally {
          setDbMaintLoading(false);
        }
      }
    );
  };

  const handlePickFolder = async () => {
    setStatusBanner(null);
    const res = await pickBackupDirectory();
    if (res.cancelled) return;
    if (!res.ok) {
      setStatusBanner({ type: 'error', text: res.error || 'خطا در انتخاب پوشه پشتیبان‌گیری' });
      return;
    }
    await loadBackupState();
    setStatusBanner({
      type: 'success',
      text: `پوشه «${res.directoryName}» با موفقیت برای پشتیبان‌گیری متصل شد.`,
    });
  };

  const handleDisconnectFolder = async () => {
    await clearBackupDirectory();
    await loadBackupState();
    setStatusBanner({ type: 'info', text: 'اتصال پوشه سیستم قطع شد.' });
  };

  const handleRunManualLocalBackup = async (forceDownload = false) => {
    if (!isAdmin) return;
    setIsBusy(true);
    setStatusBanner(null);
    try {
      const res = await performDatabaseBackup({
        trigger: 'manual',
        serverMode,
        currentDb: db,
        currentUser,
        interactiveFolderPrompt: true,
        forceDownload,
      });
      if (!res.ok) {
        setStatusBanner({ type: 'error', text: res.error || 'خطا در تهیه نسخه پشتیبان' });
        return;
      }
      await loadBackupState();
      setStatusBanner({
        type: 'success',
        text: 'نسخه پشتیبان محلی با موفقیت ایجاد و در تاریخچه مرورگر ثبت گردید.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownloadVaultItem = async (item: DailyBackupMetadata) => {
    setIsBusy(true);
    try {
      const full = await getDailyBackupRecordById(item.id);
      if (!full || !full.payloadJson) {
        setStatusBanner({ type: 'error', text: 'محتوای این نسخه پشتیبان یافت نشد.' });
        return;
      }
      triggerBackupDownload(`Gatan_DB_Backup_${item.dateKey}.json`, full.payloadJson);
    } finally {
      setIsBusy(false);
    }
  };

  const handleRestoreVaultItem = async (item: DailyBackupMetadata) => {
    if (!isAdmin) return;
    const full = await getDailyBackupRecordById(item.id);
    if (!full || !full.payloadJson) {
      setStatusBanner({ type: 'error', text: 'محتوای این نسخه پشتیبان یافت نشد.' });
      return;
    }
    const validation = parseAndValidateBackupJson(full.payloadJson);
    if (!validation.ok || !validation.database) {
      setStatusBanner({ type: 'error', text: validation.error || 'ساختار نسخه پشتیبان معتبر نیست.' });
      return;
    }
    askConfirm(
      `بازیابی دیتابیس از تاریخ ${item.jalaliDate}`,
      'هشدار مهم: تمامی اطلاعات فعلی با این نسخه پشتیبان جایگزین خواهد شد. آیا مطمئن هستید؟',
      async () => {
        setIsBusy(true);
        setActiveJob({
          jobId: 'vault-restore',
          type: 'restore',
          status: 'running',
          branchId: '',
          stage: 'در حال بازیابی دیتابیس و همگام‌سازی اطلاعات...',
          detail: `نسخه ${item.jalaliDate}`,
          percent: 55,
          startedAt: new Date().toISOString(),
        });
        try {
          const ok = await onRestoreDatabase(validation.database!, `بازیابی از تاریخ ${item.jalaliDate}`);
          if (ok) {
            setStatusBanner({ type: 'success', text: 'دیتابیس با موفقیت بازیابی شد.' });
          }
        } finally {
          setActiveJob(null);
          setIsBusy(false);
        }
      }
    );
  };

  const handleDeleteVaultItem = async (item: DailyBackupMetadata) => {
    askConfirm('حذف نسخه پشتیبان', 'آیا از حذف این مورد از تاریخچه مطمئن هستید؟', async () => {
      await deleteDailyBackupById(item.id);
      await loadBackupState();
    });
  };

  const handleImportJsonBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!isAdmin) {
      setStatusBanner({ type: 'error', text: 'فقط مدیر ارشد مجاز به بازیابی است.' });
      return;
    }

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target?.result as string;
        const validation = parseAndValidateBackupJson(text);
        if (!validation.ok || !validation.database) {
          setStatusBanner({ type: 'error', text: validation.error || 'فایل پشتیبان نامعتبر است.' });
          return;
        }
        askConfirm(
          'بازیابی از فایل JSON',
          'هشدار: تمامی داده‌های فعلی سامانه با داده‌های این فایل جایگزین خواهد شد. آیا ادامه می‌دهید؟',
          async () => {
            setIsBusy(true);
            setActiveJob({
              jobId: 'json-restore',
              type: 'restore',
              status: 'running',
              branchId: '',
              stage: 'در حال بازیابی دیتابیس از فایل JSON و همگام‌سازی...',
              detail: file.name,
              percent: 55,
              startedAt: new Date().toISOString(),
            });
            try {
              const ok = await onRestoreDatabase(validation.database!, 'بازیابی از فایل انتخابی');
              if (ok) {
                setStatusBanner({ type: 'success', text: 'دیتابیس با موفقیت از فایل بارگذاری و بازیابی شد.' });
              }
            } finally {
              setActiveJob(null);
              setIsBusy(false);
            }
          }
        );
      } catch (err: any) {
        setStatusBanner({ type: 'error', text: err?.message || 'خطا در خواندن فایل' });
      }
    };
    reader.readAsText(file);
  };

  const schedCfg = scheduler?.config;

  return (
    <UnifiedModal
      open={isOpen}
      onClose={() => {
        if (!activeJob) onClose();
      }}
      title="مرکز حرفه‌ای پشتیبان‌گیری، زمان‌بندی خودکار و بازیابی دیتابیس"
      subtitle="پشتیبان جامع PostgreSQL (کالکشن‌ها + جداول حسابداری، انبار و فروش)، فشرده‌سازی Gzip و بازیابی امن با نسخه ایمنی"
      icon={<Database className="w-5 h-5 text-emerald-500" />}
      maxWidthClass="max-w-5xl"
    >
      <div className="space-y-5 text-right" dir="rtl">
        {/* Status Banner */}
        {statusBanner && (
          <div
            className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 font-medium ${
              statusBanner.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-700/50 text-emerald-800 dark:text-emerald-200'
                : statusBanner.type === 'error'
                  ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-700/50 text-rose-800 dark:text-rose-200'
                  : 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-700/50 text-sky-800 dark:text-sky-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {statusBanner.type === 'success' ? (
                <CheckCircle className="w-4 h-4 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              )}
              <span>{statusBanner.text}</span>
            </div>
            <button type="button" onClick={() => setStatusBanner(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Unified Primary Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('server')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
                activeTab === 'server'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Server className="w-4 h-4" />
              <span>پشتیبان‌گیری روی سرور و زمان‌بندی</span>
              {serverBackups.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-md bg-black/15 text-[10px] font-mono">
                  {toPersianDigits(serverBackups.length)}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('maintenance');
                if (serverMode === 'postgres' && !dbPreview) {
                  void loadDbMaintenancePreview();
                }
              }}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
                activeTab === 'maintenance'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Sparkles className="w-4 h-4" />
              <span>سبک‌سازی دیتابیس و لاگ‌ها</span>
              {dbPreview && dbPreview.totalEligibleRows > 0 && (
                <span className="px-1.5 py-0.5 rounded-md bg-black/15 text-[10px] font-mono">
                  {toPersianDigits(dbPreview.totalEligibleRows)}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('local')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
                activeTab === 'local'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <HardDrive className="w-4 h-4" />
              <span>پشتیبان محلی و پوشه سیستم</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('excel')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
                activeTab === 'excel'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>اکسل و ترازو</span>
            </button>
          </div>
          <ErpButton
            variant="secondary"
            size="sm"
            disabled={isBusy}
            icon={<RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />}
            onClick={() => void loadBackupState()}
          >
            بروزرسانی
          </ErpButton>
        </div>

        {/* TAB 1: PROFESSIONAL SERVER BACKUP, RESTORE & TEHRAN SCHEDULERS */}
        {activeTab === 'server' && (
          <div className="space-y-4">
            {/* Manual Backup + Upload Bar */}
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-black text-sm">
                  <ShieldCheck className="w-5 h-5" />
                  <span>پشتیبان‌گیری جامع PostgreSQL روی سرور (Gzip + SHA-256)</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  {scheduler && (
                    <>
                      <span>زمان تهران: <strong className="font-mono text-slate-700 dark:text-slate-200">{toPersianDigits(scheduler.tehranNow)}</strong></span>
                      <span>·</span>
                      <span>حجم کل سرور: <strong className="font-mono text-slate-700 dark:text-slate-200">{formatBytes(scheduler.totalSizeBytes)}</strong></span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  type="text"
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  placeholder="توضیح اختیاری برای این نسخه پشتیبان (مثلاً: قبل از بستن ماه یا تغییر کدینگ)..."
                  className="flex-1 h-9 px-3 rounded-xl bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 outline-none focus:border-emerald-500"
                />
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={isBusy || serverMode !== 'postgres'}
                    onClick={() => void handleCreateServerBackup({ kind: 'manual' })}
                    icon={<CloudUpload className="w-4 h-4" />}
                  >
                    تهیه بکاپ جامع فوری
                  </ErpButton>
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    disabled={isBusy || serverMode !== 'postgres'}
                    onClick={() => void handleCreateServerBackup({ kind: 'incremental_30m', onlyIfChanged: true })}
                    icon={<Sparkles className="w-3.5 h-3.5" />}
                  >
                    بررسی تغییرات و بکاپ سریع
                  </ErpButton>
                  <label className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer transition-colors">
                    <Upload className="w-3.5 h-3.5" />
                    <span>آپلود فایل روی سرور</span>
                    <input type="file" accept=".json,.gz,.json.gz" onChange={handleUploadServerBackup} className="hidden" />
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="inline-flex items-center gap-2 text-[11.5px] font-bold text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    disabled={isBusy}
                    checked={includeRawSyncTables}
                    onChange={(e) => setIncludeRawSyncTables(e.target.checked)}
                    className="w-4 h-4 accent-emerald-600 rounded cursor-pointer"
                  />
                  <span>شامل داده‌های خام همگام‌سازی سپیدار و سامان (حجیم‌تر)</span>
                </label>
                <span className="text-[10.5px] text-slate-500 dark:text-slate-400">
                  تطبیق‌ها، مغایرت‌های روزانه و اسناد غیرفعال همیشه به‌طور خودکار در بکاپ ذخیره می‌شوند.
                </span>
              </div>

              {activeJob && (
                <div className="p-3 rounded-xl bg-white dark:bg-slate-950 border border-emerald-200 dark:border-emerald-800/60 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                    <span>
                      {activeJob.type === 'restore' ? 'در حال بازیابی روی سرور:' : 'در حال پشتیبان‌گیری روی سرور:'}{' '}
                      {activeJob.stage}
                      {activeJob.detail ? ` — ${activeJob.detail}` : ''}
                    </span>
                    <span className="font-mono tabular-nums">{toPersianDigits(Math.round(activeJob.percent))}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-emerald-600 transition-all duration-300"
                      style={{ width: `${Math.max(4, Math.min(100, activeJob.percent))}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Automated Tehran Scheduler Control Grid */}
            {schedCfg && (
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-black text-xs sm:text-sm text-slate-800 dark:text-slate-100">
                    <Clock className="w-4 h-4 text-sky-500" />
                    <span>زمان‌بندی پشتیبان‌گیری خودکار روی سرور (به وقت تهران)</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                      <span>نگهداری بکاپ روزانه (روز):</span>
                      <input
                        type="number"
                        min={1}
                        max={365}
                        disabled={savingSchedule}
                        value={schedCfg.retentionDailyDays}
                        onChange={(e) => {
                          const v = Math.max(1, Math.min(365, Math.round(Number(e.target.value || 7))));
                          void handleUpdateSchedule({ retentionDailyDays: v });
                        }}
                        className="w-14 h-7 px-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                      <span>نگهداری لاگ (روز):</span>
                      <input
                        type="number"
                        min={1}
                        max={365}
                        disabled={savingSchedule}
                        value={schedCfg.logRetentionDays ?? 14}
                        onChange={(e) => {
                          const v = Math.max(1, Math.min(365, Math.round(Number(e.target.value || 14))));
                          setDbLogRetentionDays(v);
                          void handleUpdateSchedule({ logRetentionDays: v });
                        }}
                        className="w-14 h-7 px-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={savingSchedule}
                        checked={schedCfg.allActiveBranches}
                        onChange={(e) => void handleUpdateSchedule({ allActiveBranches: e.target.checked })}
                      />
                      <span>پوشش همه شعب فعال</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={savingSchedule}
                        checked={Boolean(schedCfg.includeRawSyncTables)}
                        onChange={(e) => void handleUpdateSchedule({ includeRawSyncTables: e.target.checked })}
                      />
                      <span>شامل خام سپیدار/سامان</span>
                    </label>
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handlePruneExpired()}
                    >
                      پاکسازی منقضی‌ها
                    </ErpButton>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  {/* 06:00 AM Schedule */}
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-black text-amber-700 dark:text-amber-300">بکاپ روزانه ۰۶:۰۰ صبح</span>
                      <input
                        type="checkbox"
                        disabled={savingSchedule}
                        checked={schedCfg.enabled0600}
                        onChange={(e) => void handleUpdateSchedule({ enabled0600: e.target.checked })}
                        className="w-4 h-4 accent-emerald-600 cursor-pointer"
                      />
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      بکاپ کامل اول صبح پیش از شروع شیفت (نگهداری {toPersianDigits(schedCfg.retentionDailyDays)} روز).
                    </p>
                    <div className="text-[10.5px] text-slate-500 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                      آخرین اجرا: <strong className="text-slate-700 dark:text-slate-200">{fmtFaDateTime(scheduler?.lastRun0600)}</strong>
                    </div>
                  </div>

                  {/* 23:59 PM Schedule */}
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-black text-indigo-700 dark:text-indigo-300">بکاپ روزانه ۲۳:۵۹ شب</span>
                      <input
                        type="checkbox"
                        disabled={savingSchedule}
                        checked={schedCfg.enabled2359}
                        onChange={(e) => void handleUpdateSchedule({ enabled2359: e.target.checked })}
                        className="w-4 h-4 accent-emerald-600 cursor-pointer"
                      />
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      بکاپ کامل پایان روز در ساعت ۱۱:۵۹ شب (نگهداری {toPersianDigits(schedCfg.retentionDailyDays)} روز).
                    </p>
                    <div className="text-[10.5px] text-slate-500 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                      آخرین اجرا: <strong className="text-slate-700 dark:text-slate-200">{fmtFaDateTime(scheduler?.lastRun2359)}</strong>
                    </div>
                  </div>

                  {/* 30-Minute Change-Triggered Schedule */}
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-black text-emerald-700 dark:text-emerald-300">بکاپ تغییرات هر ۳۰ دقیقه</span>
                      <input
                        type="checkbox"
                        disabled={savingSchedule}
                        checked={schedCfg.enabled30mOnChange}
                        onChange={(e) => void handleUpdateSchedule({ enabled30mOnChange: e.target.checked })}
                        className="w-4 h-4 accent-emerald-600 cursor-pointer"
                      />
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      در صورت ثبت تغییر توسط کاربران، هر ۳۰ دقیقه ذخیره و تا <strong>{toPersianDigits(schedCfg.retention30mDays)} روز</strong> نگهداری می‌شود.
                    </p>
                    <div className="text-[10.5px] text-slate-500 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                      آخرین بررسی: <strong className="text-slate-700 dark:text-slate-200">{fmtFaDateTime(scheduler?.lastRun30m)}</strong>
                      {scheduler?.last30mResult && (
                        <div className="text-[10px] text-emerald-600 dark:text-emerald-400 mt-0.5">{scheduler.last30mResult}</div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Filter Bar + Server Backups List */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {(
                    [
                      ['all', 'همه نسخه‌ها'],
                      ['manual', 'دستی'],
                      ['scheduled_0600', '۰۶:۰۰ صبح'],
                      ['scheduled_2359', '۲۳:۵۹ شب'],
                      ['incremental_30m', '۳۰ دقیقه‌ای'],
                      ['pre_restore', 'ایمنی بازیابی'],
                    ] as Array<[ServerBackupKind | 'all', string]>
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setKindFilter(k)}
                      className={`px-2.5 py-1 rounded-lg font-bold transition-colors cursor-pointer ${
                        kindFilter === k
                          ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-900 p-0.5 rounded-lg border border-slate-200 dark:border-slate-800 text-[11px]">
                  <button
                    type="button"
                    onClick={() => void handleScopeChange('branch')}
                    className={`px-2.5 py-1 rounded-md font-bold cursor-pointer ${
                      backupScope === 'branch'
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500'
                    }`}
                  >
                    شعبه فعال
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleScopeChange('all')}
                    className={`px-2.5 py-1 rounded-md font-bold cursor-pointer ${
                      backupScope === 'all'
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500'
                    }`}
                  >
                    همه شعب
                  </button>
                </div>
              </div>

              {filteredServerBackups.length === 0 ? (
                <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-xs">
                  نسخه پشتیبانی با این فیلتر روی سرور یافت نشد.
                </div>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pl-1">
                  {filteredServerBackups.map((item) => {
                    const meta = BACKUP_KIND_META[item.kind] || BACKUP_KIND_META.manual;
                    return (
                      <div
                        key={item.filename}
                        className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <FileJson className="w-4 h-4 text-emerald-500 shrink-0" />
                            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${meta.badgeClass}`}>
                              {meta.label}
                            </span>
                            <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                              {item.branchName || item.branchId}
                            </span>
                            <span className="text-[10px] px-2 py-0.5 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-mono">
                              {formatBytes(item.sizeBytes)}
                            </span>
                            {item.compressed && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono">
                                GZIP
                              </span>
                            )}
                            {item.includesRawSyncTables && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-sky-100 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 font-bold">
                                شامل خام سپیدار/سامان
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                            <span>تاریخ: {fmtFaDateTime(item.createdAt)}</span>
                            {item.stats && (
                              <span>
                                {toPersianDigits(item.stats.collectionsCount)} کالکشن ·{' '}
                                {toPersianDigits(item.stats.relationalTablesCount)} جدول SQL (
                                {toPersianDigits(item.stats.relationalRowsCount)} رکورد)
                              </span>
                            )}
                            {item.note && <span className="text-sky-600 dark:text-sky-400">یادداشت: {item.note}</span>}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDownloadServerBackupItem(item)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>دانلود</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy || serverMode !== 'postgres'}
                            onClick={() => void handleRestoreServerBackupItem(item)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>بازیابی</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteServerBackupItem(item)}
                            title="حذف از سرور"
                            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2 (MAINTENANCE): SAFE LIVE-VPS POSTGRESQL LIGHTENING & LOG RETENTION */}
        {activeTab === 'maintenance' && (
          <div className="space-y-4 text-xs">
            <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-black text-emerald-900 dark:text-emerald-200">
                    سیاست ایمن سرور زنده VPS: داده‌های خام سپیدار و سامان، حقوق و دستمزد و اسناد مالی دست‌نخورده حفظ می‌شوند
                  </div>
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-300 leading-relaxed">
                    بکاپ‌های سرور به‌طور خودکار <strong>{toPersianDigits(schedCfg?.retentionDailyDays ?? 7)} روز</strong> و لاگ‌های عملیاتی/همگام‌سازی <strong>{toPersianDigits(dbLogRetentionDays)} روز</strong> نگهداری می‌شوند. پاکسازی بدون قفل انحصاری جدول (Non-blocking <code className="font-mono">VACUUM (ANALYZE)</code>) انجام می‌شود تا ERP در حال اجرا دچار وقفه نشود.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700">
                  <span>نگهداری لاگ (روز):</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={dbLogRetentionDays}
                    onChange={(e) => {
                      const v = Math.max(1, Math.min(365, Math.round(Number(e.target.value || 14))));
                      setDbLogRetentionDays(v);
                    }}
                    className="w-14 h-6 px-1.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-center"
                  />
                </label>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  disabled={dbMaintLoading || serverMode !== 'postgres'}
                  onClick={() => void loadDbMaintenancePreview(dbLogRetentionDays)}
                  icon={<RefreshCw className={`w-3.5 h-3.5 ${dbMaintLoading ? 'animate-spin' : ''}`} />}
                >
                  تحلیل مجدد
                </ErpButton>
              </div>
            </div>

            {serverMode !== 'postgres' ? (
              <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-800 text-slate-500">
                ابزار سبک‌سازی پایگاه داده فقط در حالت اتصال به PostgreSQL در دسترس است.
              </div>
            ) : !dbPreview ? (
              <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-500">
                در حال اسکن حجم جداول و شمارش رکوردهای قابل پاکسازی...
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-[11px] text-slate-500">حجم فعلی کل دیتابیس</div>
                    <div className="text-sm font-black font-mono text-slate-800 dark:text-slate-100 mt-1">
                      {formatBytes(dbPreview.totalDatabaseBytes)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50">
                    <div className="text-[11px] text-amber-700 dark:text-amber-300">رکورد قابل پاکسازی</div>
                    <div className="text-sm font-black font-mono text-amber-800 dark:text-amber-200 mt-1">
                      {toPersianDigits(dbPreview.totalEligibleRows)} ردیف
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/50">
                    <div className="text-[11px] text-sky-700 dark:text-sky-300">برآورد فضای آزادشدنی</div>
                    <div className="text-sm font-black font-mono text-sky-800 dark:text-sky-200 mt-1">
                      {formatBytes(dbPreview.totalEstimatedReclaimBytes)}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="text-[11px] text-slate-500">ردیف‌های مرده (Dead Tuples)</div>
                    <div className="text-sm font-black font-mono text-slate-800 dark:text-slate-100 mt-1">
                      {toPersianDigits(dbPreview.totalDeadTuples)}
                    </div>
                  </div>
                </div>

                {/* Cleanable Categories List */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-black text-slate-800 dark:text-slate-100">
                      موارد ایمن قابل پاکسازی و سبک‌سازی
                    </span>
                    <div className="flex flex-wrap items-center gap-3 text-[11px]">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer font-bold text-slate-600 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={pruneBackupsDuringClean}
                          onChange={(e) => setPruneBackupsDuringClean(e.target.checked)}
                        />
                        <span>پاکسازی بکاپ‌های منقضی ({toPersianDigits(schedCfg?.retentionDailyDays ?? 7)} روزه)</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer font-bold text-slate-600 dark:text-slate-300">
                        <input
                          type="checkbox"
                          checked={runVacuumDuringClean}
                          onChange={(e) => setRunVacuumDuringClean(e.target.checked)}
                        />
                        <span>اجرای غیرمسدودکننده VACUUM (ANALYZE)</span>
                      </label>
                    </div>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
                    {dbPreview.categories.map((cat) => {
                      const checked = selectedRuleIds.includes(cat.id);
                      return (
                        <label
                          key={cat.id}
                          className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 cursor-pointer"
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setSelectedRuleIds((prev) =>
                                  e.target.checked ? [...prev, cat.id] : prev.filter((id) => id !== cat.id)
                                );
                              }}
                              className="mt-1 rounded accent-amber-600"
                            />
                            <div className="min-w-0">
                              <div className="font-bold text-slate-800 dark:text-slate-100 flex flex-wrap items-center gap-2">
                                <span>{cat.label}</span>
                                <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                                  {cat.tableName}
                                </span>
                                {cat.optInOnly && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 font-bold">
                                    اختیاری / دستی
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">{cat.description}</div>
                            </div>
                          </div>
                          <div className="text-left shrink-0 font-mono">
                            <div
                              className={`font-bold ${
                                cat.eligibleRows > 0
                                  ? 'text-amber-700 dark:text-amber-300'
                                  : 'text-slate-400'
                              }`}
                            >
                              {toPersianDigits(cat.eligibleRows)} ردیف
                            </div>
                            <div className="text-[10.5px] text-slate-500">
                              کل جدول: {formatBytes(cat.tableBytes)}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Action Footer + Preserved Raw Summary */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    جداول خام سپیدار و سامان ({toPersianDigits(dbPreview.preservedRawStats.length)} جدول فعال، مجموع{' '}
                    <strong className="font-mono text-slate-700 dark:text-slate-200">
                      {formatBytes(dbPreview.preservedRawStats.reduce((s, r) => s + r.totalBytes, 0))}
                    </strong>
                    ) کاملاً حفظ می‌شوند.
                  </div>
                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={
                      dbMaintLoading ||
                      (selectedRuleIds.length === 0 && !pruneBackupsDuringClean && !runVacuumDuringClean)
                    }
                    onClick={handleExecuteDbLightening}
                    icon={<Sparkles className="w-4 h-4" />}
                  >
                    {dbMaintLoading ? 'در حال سبک‌سازی...' : 'اجرای پاکسازی و سبک‌سازی ایمن دیتابیس'}
                  </ErpButton>
                </div>

                {/* Top Database Tables by Disk Size */}
                {dbPreview.topTables.length > 0 && (
                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                    <div className="px-4 py-2 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 font-bold text-slate-700 dark:text-slate-200">
                      حجیم‌ترین جداول پایگاه داده فعلی
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-3 bg-white dark:bg-slate-950">
                      {dbPreview.topTables.slice(0, 9).map((tbl) => (
                        <div
                          key={tbl.tableName}
                          className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-[11px] font-bold text-slate-800 dark:text-slate-100 truncate">
                              {tbl.tableName}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              ~{toPersianDigits(tbl.rowEstimate)} ردیف
                              {tbl.category === 'preserved_raw' ? ' · خام حفظ‌شده' : ''}
                            </div>
                          </div>
                          <span className="font-mono text-[11px] font-bold text-slate-700 dark:text-slate-200 shrink-0">
                            {formatBytes(tbl.totalBytes)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 3: LOCAL & BROWSER */}
        {activeTab === 'local' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-bold text-sm">
                  <Download className="w-5 h-5" />
                  <span>ایجاد نسخه پشتیبان فوری (محلی)</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  یک فایل JSON شامل اطلاعات دیتابیس دانلود و در تاریخچه مرورگر ذخیره کنید.
                </p>
                <div className="pt-1">
                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleRunManualLocalBackup(true)}
                    icon={<Download className="w-4 h-4" />}
                  >
                    دانلود فایل پشتیبان (JSON)
                  </ErpButton>
                </div>
              </div>

              <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center gap-2 text-sky-600 dark:text-sky-400 font-bold text-sm">
                  <Upload className="w-5 h-5" />
                  <span>بازیابی دیتابیس از فایل محلی</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  فایل پشتیبان قبلی JSON خود را انتخاب کنید تا داده‌های سامانه همگام‌سازی و جایگزین شود.
                </p>
                <div className="pt-1">
                  <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold cursor-pointer transition-colors shadow-sm">
                    <Upload className="w-4 h-4" />
                    <span>انتخاب فایل و بازیابی</span>
                    <input type="file" accept=".json" onChange={handleImportJsonBackup} className="hidden" />
                  </label>
                </div>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100">اتصال به پوشه سیستم برای ذخیره خودکار</h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    ذخیره مستقیم فایل‌های پشتیبان روزانه در پوشه انتخابی روی کامپیوتر شما
                  </p>
                </div>
                {fsSupported && (
                  <div className="flex items-center gap-2">
                    {settings.directoryName ? (
                      <ErpButton variant="danger" size="sm" onClick={() => void handleDisconnectFolder()}>
                        قطع اتصال پوشه
                      </ErpButton>
                    ) : (
                      <ErpButton variant="primary" size="sm" onClick={() => void handlePickFolder()} icon={<FolderOpen className="w-4 h-4" />}>
                        انتخاب پوشه
                      </ErpButton>
                    )}
                  </div>
                )}
              </div>
              {settings.directoryName && (
                <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400 font-medium bg-emerald-50 dark:bg-emerald-950/30 p-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800">
                  <FolderCheck className="w-4 h-4 shrink-0" />
                  <span>پوشه متصل: <strong>{settings.directoryName}</strong></span>
                </div>
              )}
            </div>

            <div className="space-y-2.5">
              <h4 className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-emerald-500" />
                <span>تاریخچه نسخه‌های پشتیبان در حافظه مرورگر</span>
              </h4>
              {history.length === 0 ? (
                <div className="p-8 text-center rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 text-xs">
                  هیچ سابقه پشتیبانی در مرورگر ثبت نشده است.
                </div>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto pl-1">
                  {history.map((item) => (
                    <div
                      key={item.id}
                      className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="space-y-1">
                        <div className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                          <span>{item.jalaliDate}</span>
                          <span className="text-[10px] px-2 py-0.5 rounded-md bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-mono">
                            {formatBytes(item.sizeBytes)}
                          </span>
                        </div>
                        <div className="text-slate-500 dark:text-slate-400 flex items-center gap-3">
                          <span>مواد اولیه: {toPersianDigits(item.stats.items)}</span>
                          <span>محصولات: {toPersianDigits(item.stats.products)}</span>
                          <span>پرسنل: {toPersianDigits(item.stats.personnel)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleDownloadVaultItem(item)}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>دانلود</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRestoreVaultItem(item)}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>بازیابی</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteVaultItem(item)}
                          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: EXCEL & DIBAL */}
        {activeTab === 'excel' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-300/60 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/25 px-4 py-3 text-xs leading-6 text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-1" />
              <span>
                پشتیبان اکسل فقط مجموعه‌های <span className="font-mono font-bold">AppDatabase</span> (اطلاعات پایه، کالا، پرسنل، انبار، خزانه و تنظیمات دوره) را پوشش می‌دهد. برای پشتیبان‌گیری کامل جداول رابطه‌ای PostgreSQL (شامل فاکتورهای صندوق، اسناد دفترکل، سفارش‌های آنلاین، داده‌های سپیدار و سامان) حتماً از تب{' '}
                <strong>پشتیبان‌گیری روی سرور</strong> (<span className="font-mono" dir="ltr">/api/server-backups</span>) استفاده نمایید.
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-bold text-sm">
                <FileSpreadsheet className="w-5 h-5" />
                <span>پشتیبان‌گیری اکسل اطلاعات</span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                خروجی و ورود اطلاعات پایه، انبار و فروش در قالب فایل‌های اکسل استاندارد.
              </p>
              <div className="pt-2 flex flex-wrap gap-2">
                <ErpButton variant="primary" size="sm" onClick={onExportExcelBackup} icon={<Download className="w-4 h-4" />}>
                  خروجی اکسل کل اطلاعات
                </ErpButton>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer transition-colors">
                  <Upload className="w-4 h-4" />
                  <span>بارگذاری اکسل</span>
                  <input type="file" accept=".xlsx, .xls, .csv" onChange={onImportExcelBackup} className="hidden" />
                </label>
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-2 text-purple-600 dark:text-purple-400 font-bold text-sm">
                <Database className="w-5 h-5" />
                <span>پشتیبان‌گیری ترازوهای دیبال</span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                مدیریت و پشتیبان‌گیری کدهای PLU و تنظیمات ترازوهای فروشگاهی دیبال.
              </p>
              <div className="pt-2 flex flex-wrap gap-2">
                <ErpButton variant="secondary" size="sm" onClick={onExportDibalExcelBackup} icon={<Download className="w-4 h-4" />}>
                  خروجی اکسل دیبال
                </ErpButton>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer transition-colors">
                  <Upload className="w-4 h-4" />
                  <span>بارگذاری اکسل</span>
                  <input type="file" accept=".xlsx, .xls, .csv" onChange={onImportDibalExcelBackup} className="hidden" />
                </label>
              </div>
            </div>
            </div>
          </div>
        )}
        {/* Blocking Centered Loading Overlay for Backup & Restore Operations */}
        {activeJob && (
          <div
            className="fixed inset-0 overflow-y-auto z-[260] flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4 font-sans text-right"
            dir="rtl"
          >
            <div className="w-full max-w-md rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                  <RefreshCw className="w-5 h-5 text-emerald-600 dark:text-emerald-400 animate-spin" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-black text-slate-900 dark:text-white truncate">
                    {activeJob.type === 'restore'
                      ? 'در حال بازیابی دیتابیس...'
                      : 'در حال پشتیبان‌گیری روی سرور...'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    {activeJob.stage}
                  </p>
                </div>
              </div>
              {activeJob.detail && (
                <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/80 px-3 py-1.5 rounded-xl truncate">
                  {activeJob.detail}
                </div>
              )}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold text-emerald-700 dark:text-emerald-400">
                  <span>پیشرفت عملیات</span>
                  <span className="font-mono tabular-nums">
                    {toPersianDigits(Math.round(activeJob.percent))}%
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 transition-all duration-300"
                    style={{ width: `${Math.max(4, Math.min(100, activeJob.percent))}%` }}
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center">
                لطفاً تا پایان عملیات پنجره را نبندید یا صفحه را بروزرسانی نکنید.
              </p>
            </div>
          </div>
        )}
      </div>
    </UnifiedModal>
  );
}
