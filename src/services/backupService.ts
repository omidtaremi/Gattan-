/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AppDatabase, User } from '../types';
import { sanitizeAndMergeDatabase } from '../db';
import {
  BACKUP_CONFIG_STORE,
  DAILY_BACKUPS_STORE,
  getGatanIDB,
} from '../utils/idbStorage';
import {
  fetchFullBackupFromPostgres,
  getAuthToken,
  getSyncBranchId,
} from './postgresSyncService';

const SETTINGS_KEY = 'daily_backup_settings';
const DIR_HANDLE_KEY = 'daily_backup_dir_handle';
const LS_LAST_AUTO_BACKUP_DATE = 'gatan_last_auto_backup_date';

export interface DailyBackupSettings {
  autoBackupEnabled: boolean;
  autoDownloadFile: boolean;
  scheduledHour: number; // 0..23 (0 = اولین ورود در هر روز)
  retentionDays: number; // e.g. 30
  lastBackupDate: string; // YYYY-MM-DD (local)
  lastBackupTime: string; // ISO timestamp
  lastBackupStatus?: 'success' | 'needs_folder_permission' | 'error';
  lastBackupMethod?: 'folder' | 'download' | 'vault';
  lastBackupError?: string;
  directoryName?: string;
}

export interface BackupStatsSummary {
  periods: number;
  items: number;
  products: number;
  personnel: number;
  salesTransactions: number;
  users: number;
  roles: number;
}

export interface GatanBackupEnvelope {
  format: 'gatan-db-backup';
  version: 1;
  createdAt: string;
  dateKey: string;
  jalaliDate: string;
  sourceMode: 'postgres' | 'local';
  createdBy: string;
  stats: BackupStatsSummary;
  database: AppDatabase;
}

export interface DailyBackupRecord {
  id: string;
  dateKey: string;
  jalaliDate: string;
  createdAt: string;
  sizeBytes: number;
  sourceMode: 'postgres' | 'local';
  method: 'folder' | 'download' | 'vault';
  trigger: 'auto' | 'manual';
  createdBy: string;
  stats: BackupStatsSummary;
  payloadJson: string;
}

export type DailyBackupMetadata = Omit<DailyBackupRecord, 'payloadJson'>;

export const DEFAULT_DAILY_BACKUP_SETTINGS: DailyBackupSettings = {
  autoBackupEnabled: true,
  autoDownloadFile: true,
  scheduledHour: 0,
  retentionDays: 7,
  lastBackupDate: '',
  lastBackupTime: '',
};

let backupExecutionInFlight: Promise<BackupRunResult> | null = null;

export function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getJalaliDateLabel(date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return getLocalDateKey(date);
  }
}

export function isFileSystemAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as any).showDirectoryPicker === 'function'
  );
}

function computeBackupStats(database: Partial<AppDatabase>): BackupStatsSummary {
  return {
    periods: Array.isArray(database.periods) ? database.periods.length : 0,
    items: Array.isArray(database.items) ? database.items.length : 0,
    products: Array.isArray(database.products) ? database.products.length : 0,
    personnel: Array.isArray(database.personnel) ? database.personnel.length : 0,
    salesTransactions: Array.isArray(database.salesTransactions) ? database.salesTransactions.length : 0,
    users: Array.isArray(database.users) ? database.users.length : 0,
    roles: Array.isArray(database.roles) ? database.roles.length : 0,
  };
}

export async function getDailyBackupSettings(): Promise<DailyBackupSettings> {
  try {
    const db = await getGatanIDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(BACKUP_CONFIG_STORE, 'readonly');
      const store = tx.objectStore(BACKUP_CONFIG_STORE);
      const req = store.get(SETTINGS_KEY);
      req.onsuccess = () => {
        const val = req.result;
        if (val && typeof val === 'object') {
          resolve({ ...DEFAULT_DAILY_BACKUP_SETTINGS, ...val });
        } else {
          resolve({ ...DEFAULT_DAILY_BACKUP_SETTINGS });
        }
      };
      req.onerror = () => resolve({ ...DEFAULT_DAILY_BACKUP_SETTINGS });
      tx.onabort = () => resolve({ ...DEFAULT_DAILY_BACKUP_SETTINGS });
    });
  } catch {
    return { ...DEFAULT_DAILY_BACKUP_SETTINGS };
  }
}

export async function saveDailyBackupSettings(
  next: Partial<DailyBackupSettings>
): Promise<DailyBackupSettings> {
  const current = await getDailyBackupSettings();
  const merged: DailyBackupSettings = {
    ...current,
    ...next,
    scheduledHour: Math.min(23, Math.max(0, Number(next.scheduledHour ?? current.scheduledHour) || 0)),
    retentionDays: Math.min(90, Math.max(1, Number(next.retentionDays ?? current.retentionDays) || 7)),
  };
  try {
    const db = await getGatanIDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(BACKUP_CONFIG_STORE, 'readwrite');
      tx.objectStore(BACKUP_CONFIG_STORE).put(merged, SETTINGS_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore storage restriction
  }
  return merged;
}

export async function getSavedBackupDirectoryHandle(): Promise<any | null> {
  try {
    const db = await getGatanIDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(BACKUP_CONFIG_STORE, 'readonly');
      const req = tx.objectStore(BACKUP_CONFIG_STORE).get(DIR_HANDLE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function pickBackupDirectory(): Promise<{
  ok: boolean;
  directoryName?: string;
  cancelled?: boolean;
  error?: string;
}> {
  if (!isFileSystemAccessSupported()) {
    return {
      ok: false,
      error: 'مرورگر فعلی یا آدرس غیر HTTPS از انتخاب مستقیم پوشه سیستم پشتیبانی نمی‌کند؛ فایل پشتیبان به‌صورت دانلود مستقیم روی سیستم ذخیره خواهد شد.',
    };
  }
  try {
    const handle = await (window as any).showDirectoryPicker({
      id: 'gatan-daily-backups',
      mode: 'readwrite',
    });
    if (!handle) {
      return { ok: false, cancelled: true };
    }
    const perm = await handle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      return {
        ok: false,
        error: 'مجوز نوشتن در پوشه انتخاب‌شده تایید نشد.',
      };
    }

    const db = await getGatanIDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(BACKUP_CONFIG_STORE, 'readwrite');
      tx.objectStore(BACKUP_CONFIG_STORE).put(handle, DIR_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    await saveDailyBackupSettings({ directoryName: String(handle.name || 'BackupFolder') });
    return { ok: true, directoryName: String(handle.name || 'BackupFolder') };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      error: 'مرورگر در این محیط امنیتی (iframe پیش‌نمایش) اجازه انتخاب پوشه محلی را نمی‌دهد (Cross-origin error). لطفاً از قابلیت «دانلود فایل پشتیبان (JSON)» یا «پشتیبان‌گیری روی سرور (VPS)» استفاده کنید.',
    };
  }
}

export async function clearBackupDirectory(): Promise<void> {
  try {
    const db = await getGatanIDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(BACKUP_CONFIG_STORE, 'readwrite');
      tx.objectStore(BACKUP_CONFIG_STORE).delete(DIR_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
  await saveDailyBackupSettings({ directoryName: undefined });
}

async function writeBackupToFolderHandle(
  handle: any,
  filename: string,
  jsonText: string,
  retentionDays: number,
  interactivePrompt: boolean
): Promise<'written' | 'needs_permission' | 'error'> {
  if (!handle) return 'error';
  try {
    let perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted' && interactivePrompt) {
      perm = await handle.requestPermission({ mode: 'readwrite' });
    }
    if (perm !== 'granted') {
      return 'needs_permission';
    }

    const fileHandle = await handle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(jsonText);
    await writable.close();

    // Prune older Gatan_DB_Backup_*.json files in the connected folder beyond retentionDays
    try {
      const backupFiles: string[] = [];
      for await (const [entryName, entry] of handle.entries()) {
        if (
          entry?.kind === 'file' &&
          /^Gatan_DB_Backup_\d{4}-\d{2}-\d{2}\.json$/i.test(entryName)
        ) {
          backupFiles.push(entryName);
        }
      }
      if (backupFiles.length > retentionDays) {
        backupFiles.sort(); // chronological YYYY-MM-DD
        const toRemove = backupFiles.slice(0, backupFiles.length - retentionDays);
        for (const oldName of toRemove) {
          await handle.removeEntry(oldName).catch(() => {});
        }
      }
    } catch {
      // ignore folder pruning error
    }

    return 'written';
  } catch {
    return 'error';
  }
}

export function triggerBackupDownload(filename: string, jsonText: string): void {
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function saveRecordInDailyVault(
  record: DailyBackupRecord,
  retentionDays: number
): Promise<void> {
  const db = await getGatanIDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DAILY_BACKUPS_STORE, 'readwrite');
    const store = tx.objectStore(DAILY_BACKUPS_STORE);
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(new Error('IndexedDB abort'));
  });

  // Prune old entries beyond retentionDays
  const all = await listDailyBackupsMeta();
  if (all.length > retentionDays) {
    const sorted = [...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const expired = sorted.slice(retentionDays);
    if (expired.length > 0) {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(DAILY_BACKUPS_STORE, 'readwrite');
        const store = tx.objectStore(DAILY_BACKUPS_STORE);
        for (const item of expired) {
          store.delete(item.id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
  }
}

export async function listDailyBackupsMeta(): Promise<DailyBackupMetadata[]> {
  try {
    const db = await getGatanIDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(DAILY_BACKUPS_STORE, 'readonly');
      const req = tx.objectStore(DAILY_BACKUPS_STORE).getAll();
      req.onsuccess = () => {
        const items: DailyBackupRecord[] = Array.isArray(req.result) ? req.result : [];
        const meta: DailyBackupMetadata[] = items
          .map(({ payloadJson: _ignored, ...rest }) => rest)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        resolve(meta);
      };
      req.onerror = () => resolve([]);
      tx.onabort = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function getDailyBackupRecordById(id: string): Promise<DailyBackupRecord | null> {
  try {
    const db = await getGatanIDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(DAILY_BACKUPS_STORE, 'readonly');
      const req = tx.objectStore(DAILY_BACKUPS_STORE).get(id);
      req.onsuccess = () => resolve((req.result as DailyBackupRecord) || null);
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function deleteDailyBackupById(id: string): Promise<void> {
  try {
    const db = await getGatanIDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(DAILY_BACKUPS_STORE, 'readwrite');
      tx.objectStore(DAILY_BACKUPS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export function buildBackupEnvelope(
  database: AppDatabase,
  sourceMode: 'postgres' | 'local',
  createdBy: string,
  now = new Date()
): GatanBackupEnvelope {
  const cleanDb: AppDatabase = {
    ...database,
    syncStatus: sourceMode === 'postgres' ? 'synced' : 'offline',
  };
  return {
    format: 'gatan-db-backup',
    version: 1,
    createdAt: now.toISOString(),
    dateKey: getLocalDateKey(now),
    jalaliDate: getJalaliDateLabel(now),
    sourceMode,
    createdBy,
    stats: computeBackupStats(cleanDb),
    database: cleanDb,
  };
}

export interface ParsedBackupValidation {
  ok: boolean;
  database?: AppDatabase;
  meta?: {
    createdAt?: string;
    dateKey?: string;
    jalaliDate?: string;
    sourceMode?: string;
    stats: BackupStatsSummary;
  };
  error?: string;
}

export function parseAndValidateBackupJson(rawText: string): ParsedBackupValidation {
  try {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) {
      return { ok: false, error: 'فایل پشتیبان خالی است.' };
    }
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'ساختار فایل پشتیبان JSON نامعتبر است.' };
    }

    let rawDb: any;
    let envelopeMeta: ParsedBackupValidation['meta'] | undefined;

    if (parsed.format === 'gatan-db-backup' && parsed.database && typeof parsed.database === 'object') {
      rawDb = parsed.database;
      envelopeMeta = {
        createdAt: parsed.createdAt,
        dateKey: parsed.dateKey,
        jalaliDate: parsed.jalaliDate,
        sourceMode: parsed.sourceMode,
        stats: computeBackupStats(rawDb),
      };
    } else if (
      Array.isArray(parsed.periods) ||
      Array.isArray(parsed.items) ||
      Array.isArray(parsed.products) ||
      Array.isArray(parsed.users)
    ) {
      rawDb = parsed;
      envelopeMeta = {
        stats: computeBackupStats(rawDb),
      };
    } else {
      return {
        ok: false,
        error: 'این فایل متعلق به نسخه پشتیبان سامانه گاتان نیست (فیلدهای پایه پایگاه داده یافت نشد).',
      };
    }

    const sanitized = sanitizeAndMergeDatabase(rawDb);
    return {
      ok: true,
      database: sanitized,
      meta: envelopeMeta,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: `خطا در خواندن یا تحلیل فایل JSON پشتیبان: ${err?.message || String(err)}`,
    };
  }
}

export interface BackupRunResult {
  ok: boolean;
  skipped?: boolean;
  needsFolderPermission?: boolean;
  method?: 'folder' | 'download' | 'vault';
  filename?: string;
  record?: DailyBackupMetadata;
  settings?: DailyBackupSettings;
  error?: string;
}

export async function performDatabaseBackup(params: {
  trigger: 'auto' | 'manual';
  serverMode: 'postgres' | 'local';
  currentDb: AppDatabase;
  currentUser: User | null;
  interactiveFolderPrompt?: boolean;
  forceDownload?: boolean;
}): Promise<BackupRunResult> {
  if (backupExecutionInFlight) {
    return backupExecutionInFlight;
  }

  const run = async (): Promise<BackupRunResult> => {
    const {
      trigger,
      serverMode,
      currentDb,
      currentUser,
      interactiveFolderPrompt = false,
      forceDownload = false,
    } = params;

    const now = new Date();
    const todayKey = getLocalDateKey(now);
    const settings = await getDailyBackupSettings();

    if (trigger === 'auto') {
      if (!settings.autoBackupEnabled) {
        return { ok: true, skipped: true, settings };
      }
      if (now.getHours() < (settings.scheduledHour ?? 0)) {
        return { ok: true, skipped: true, settings };
      }
      let lsDate = '';
      try {
        lsDate = localStorage.getItem(LS_LAST_AUTO_BACKUP_DATE) || '';
      } catch {
        // ignore
      }
      if (settings.lastBackupDate === todayKey || lsDate === todayKey) {
        return { ok: true, skipped: true, settings };
      }
      // Lock across tabs optimistically
      try {
        localStorage.setItem(LS_LAST_AUTO_BACKUP_DATE, todayKey);
      } catch {
        // ignore
      }
    }

    let sourceDb: AppDatabase = currentDb;
    if (serverMode === 'postgres') {
      const pgRes = await fetchFullBackupFromPostgres();
      if (!pgRes.ok || !pgRes.database) {
        if (trigger === 'auto') {
          try {
            localStorage.removeItem(LS_LAST_AUTO_BACKUP_DATE);
          } catch {
            // ignore
          }
        }
        const errMsg = pgRes.error || 'خطا در دریافت داده‌ها از PostgreSQL برای پشتیبان‌گیری';
        const nextSettings = await saveDailyBackupSettings({
          lastBackupStatus: 'error',
          lastBackupError: errMsg,
        });
        return { ok: false, error: errMsg, settings: nextSettings };
      }
      sourceDb = sanitizeAndMergeDatabase(pgRes.database);
    } else {
      sourceDb = sanitizeAndMergeDatabase(currentDb);
    }

    const createdBy = String(currentUser?.fullName || currentUser?.username || 'admin');
    const envelope = buildBackupEnvelope(sourceDb, serverMode, createdBy, now);
    const jsonText = JSON.stringify(envelope);
    const sizeBytes = new Blob([jsonText]).size;
    const filename =
      trigger === 'manual' && !forceDownload
        ? `Gatan_DB_Backup_${todayKey}_${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}.json`
        : `Gatan_DB_Backup_${todayKey}.json`;

    let method: 'folder' | 'download' | 'vault' = 'vault';
    let needsFolderPermission = false;

    const dirHandle = await getSavedBackupDirectoryHandle();
    if (dirHandle && !forceDownload) {
      const folderWrite = await writeBackupToFolderHandle(
        dirHandle,
        `Gatan_DB_Backup_${todayKey}.json`,
        jsonText,
        settings.retentionDays,
        interactiveFolderPrompt
      );
      if (folderWrite === 'written') {
        method = 'folder';
      } else if (folderWrite === 'needs_permission') {
        needsFolderPermission = true;
      }
    }

    if (method !== 'folder') {
      if (forceDownload || trigger === 'manual' || (trigger === 'auto' && settings.autoDownloadFile)) {
        triggerBackupDownload(filename, jsonText);
        method = 'download';
      }
    }

    const recordId =
      trigger === 'auto'
        ? `daily-${todayKey}`
        : `manual-${todayKey}-${now.getTime()}`;

    const fullRecord: DailyBackupRecord = {
      id: recordId,
      dateKey: todayKey,
      jalaliDate: envelope.jalaliDate,
      createdAt: envelope.createdAt,
      sizeBytes,
      sourceMode: serverMode,
      method,
      trigger,
      createdBy,
      stats: envelope.stats,
      payloadJson: jsonText,
    };

    await saveRecordInDailyVault(fullRecord, settings.retentionDays);

    const nextSettings = await saveDailyBackupSettings({
      lastBackupDate: todayKey,
      lastBackupTime: envelope.createdAt,
      lastBackupStatus: needsFolderPermission ? 'needs_folder_permission' : 'success',
      lastBackupMethod: method,
      lastBackupError: '',
    });

    const { payloadJson: _omit, ...metaRecord } = fullRecord;
    return {
      ok: true,
      needsFolderPermission,
      method,
      filename,
      record: metaRecord,
      settings: nextSettings,
    };
  };

  backupExecutionInFlight = run().finally(() => {
    backupExecutionInFlight = null;
  });
  return backupExecutionInFlight;
}

export type ServerBackupKind =
  | 'manual'
  | 'scheduled_0600'
  | 'scheduled_2359'
  | 'incremental_30m'
  | 'pre_restore'
  | 'uploaded';

export interface ServerBackupScheduleConfig {
  enabled0600: boolean;
  enabled2359: boolean;
  enabled30mOnChange: boolean;
  retentionDailyDays: number;
  retention30mDays: number;
  logRetentionDays?: number;
  allActiveBranches: boolean;
  includeRawSyncTables?: boolean;
}

export interface ServerBackupSchedulerStatus {
  config: ServerBackupScheduleConfig;
  tehranNow: string;
  lastRun0600?: string | null;
  lastRun2359?: string | null;
  lastRun30m?: string | null;
  last30mResult?: string | null;
  totalFilesCount: number;
  totalSizeBytes: number;
  postgresActive: boolean;
}

export interface ServerBackupItem {
  filename: string;
  kind: ServerBackupKind;
  branchId: string;
  branchName: string;
  sizeBytes: number;
  createdAt: string;
  createdBy?: string;
  compressed?: boolean;
  includesRawSyncTables?: boolean;
  sha256?: string;
  note?: string;
  stats?: {
    collectionsCount: number;
    relationalTablesCount: number;
    relationalRowsCount: number;
    items?: number;
    products?: number;
    personnel?: number;
  };
}

export interface ServerBackupJobStatus {
  jobId: string;
  type: 'backup' | 'restore';
  status: 'queued' | 'running' | 'completed' | 'failed';
  branchId: string;
  stage: string;
  percent: number;
  detail?: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  result?: {
    ok: boolean;
    skipped?: boolean;
    message?: string;
    backup?: ServerBackupItem;
    safetyBackupFilename?: string;
    tablesRestored?: number;
    rowsRestored?: number;
  };
}

function buildServerBackupHeaders(json = false): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Branch-Id': getSyncBranchId(),
  };
  if (json) headers['Content-Type'] = 'application/json';
  const token = getAuthToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

async function formatNonJsonServerError(res: Response, actionFa: string): Promise<string> {
  const status = res.status;
  if (status === 504) {
    return `${actionFa} با خطای انقضای زمان پروکسی (HTTP 504) مواجه شد. لطفاً مجدداً تلاش کنید یا تیک داده‌های خام سپیدار/سامان را غیرفعال بگذارید.`;
  }
  if (status === 502 || status === 503) {
    return `سرور موقتاً در دسترس نبود یا در حال راه‌اندازی مجدد است (HTTP ${status}). چند ثانیه بعد مجدداً تلاش کنید.`;
  }
  if (status === 413) {
    return 'حجم فایل ارسالی بیشتر از سقف مجاز وب‌سرور (HTTP 413) است.';
  }
  if (status === 404) {
    return `مسیر ${actionFa} روی سرور یافت نشد (HTTP 404). لطفاً از بروز بودن و راه‌اندازی مجدد سرویس سرور اطمینان حاصل کنید.`;
  }
  let snippet = '';
  try {
    const text = (await res.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (text) snippet = ` — ${text.slice(0, 140)}`;
  } catch {
    // ignore
  }
  return `پاسخ غیرمنتظره از سرور هنگام ${actionFa} (HTTP ${status})${snippet}`;
}

async function pollServerBackupJob(
  jobId: string,
  onProgress?: (job: ServerBackupJobStatus) => void
): Promise<{ ok: boolean; job?: ServerBackupJobStatus; scheduler?: ServerBackupSchedulerStatus; error?: string }> {
  const maxWaitMs = 15 * 60 * 1000;
  const startedAt = Date.now();
  let transientErrors = 0;

  while (Date.now() - startedAt < maxWaitMs) {
    await new Promise((r) => setTimeout(r, 1100));
    try {
      const res = await fetch(`/api/server-backups/jobs/${encodeURIComponent(jobId)}`, {
        headers: buildServerBackupHeaders(false),
        cache: 'no-store',
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        transientErrors++;
        if (transientErrors >= 6) {
          return { ok: false, error: await formatNonJsonServerError(res, 'پیگیری وضعیت عملیات') };
        }
        continue;
      }
      transientErrors = 0;
      const data = await res.json();
      if (!res.ok || !data.ok || !data.job) {
        return { ok: false, error: data.error || 'خطا در پیگیری وضعیت عملیات سرور' };
      }
      const job: ServerBackupJobStatus = data.job;
      onProgress?.(job);
      if (job.status === 'completed') {
        return { ok: true, job, scheduler: data.scheduler };
      }
      if (job.status === 'failed') {
        return { ok: false, job, error: job.error || 'عملیات روی سرور با خطا متوقف شد.' };
      }
    } catch (err: any) {
      transientErrors++;
      if (transientErrors >= 5) {
        return { ok: false, error: err?.message || 'ارتباط با سرور هنگام پیگیری عملیات قطع شد.' };
      }
    }
  }
  return { ok: false, error: 'زمان انتظار برای تکمیل عملیات سرور به پایان رسید. لطفاً دکمه بروزرسانی را بزنید.' };
}

export async function fetchServerBackups(scope: 'branch' | 'all' = 'branch'): Promise<{
  ok: boolean;
  backups: ServerBackupItem[];
  scheduler?: ServerBackupSchedulerStatus;
  error?: string;
}> {
  try {
    const query = scope === 'all' ? '?scope=all' : '';
    const res = await fetch(`/api/server-backups${query}`, {
      headers: buildServerBackupHeaders(false),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, backups: [], error: await formatNonJsonServerError(res, 'دریافت لیست پشتیبان‌ها') };
    }
    const data = await res.json();
    if (!res.ok || !data.ok) {
      return { ok: false, backups: [], error: data.error || 'خطا در دریافت لیست پشتیبان‌های سرور' };
    }
    return {
      ok: true,
      backups: Array.isArray(data.backups) ? data.backups : [],
      scheduler: data.scheduler,
    };
  } catch (err: any) {
    return { ok: false, backups: [], error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

export async function createServerBackup(options?: {
  kind?: ServerBackupKind;
  note?: string;
  onlyIfChanged?: boolean;
  includeRawSyncTables?: boolean;
  onProgress?: (job: ServerBackupJobStatus) => void;
}): Promise<{
  ok: boolean;
  skipped?: boolean;
  message?: string;
  error?: string;
  backup?: ServerBackupItem;
  scheduler?: ServerBackupSchedulerStatus;
}> {
  try {
    const res = await fetch('/api/server-backups', {
      method: 'POST',
      headers: buildServerBackupHeaders(true),
      body: JSON.stringify({
        kind: options?.kind || 'manual',
        note: options?.note || undefined,
        onlyIfChanged: Boolean(options?.onlyIfChanged),
        includeRawSyncTables: Boolean(options?.includeRawSyncTables),
        async: true,
      }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, error: await formatNonJsonServerError(res, 'ایجاد پشتیبان روی سرور') };
    }
    const data = await res.json();
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'خطا در ایجاد پشتیبان روی سرور' };
    }
    // Async background job flow (202 Accepted)
    if (data.async && data.job?.jobId) {
      options?.onProgress?.(data.job);
      const polled = await pollServerBackupJob(data.job.jobId, options?.onProgress);
      if (!polled.ok || !polled.job?.result) {
        return { ok: false, error: polled.error || 'خطا در ایجاد پشتیبان روی سرور' };
      }
      return {
        ...polled.job.result,
        scheduler: polled.scheduler,
      };
    }
    return data;
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

export async function uploadServerBackupFile(file: File): Promise<{
  ok: boolean;
  message?: string;
  error?: string;
  backup?: ServerBackupItem;
}> {
  try {
    const isGz = file.name.toLowerCase().endsWith('.gz');
    let bodyPayload: Record<string, string>;
    if (isGz) {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      bodyPayload = { filename: file.name, contentBase64: btoa(binary) };
    } else {
      const text = await file.text();
      bodyPayload = { filename: file.name, contentText: text };
    }

    const res = await fetch('/api/server-backups/upload', {
      method: 'POST',
      headers: buildServerBackupHeaders(true),
      body: JSON.stringify(bodyPayload),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, error: await formatNonJsonServerError(res, 'آپلود فایل پشتیبان') };
    }
    const data = await res.json().catch(() => ({}));
    return res.ok && data.ok ? data : { ok: false, error: data.error || 'خطا در آپلود فایل پشتیبان' };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در خواندن یا ارسال فایل پشتیبان' };
  }
}

export async function restoreServerBackup(
  filename: string,
  options?: { onProgress?: (job: ServerBackupJobStatus) => void }
): Promise<{
  ok: boolean;
  message?: string;
  safetyBackupFilename?: string;
  tablesRestored?: number;
  rowsRestored?: number;
  error?: string;
}> {
  try {
    const res = await fetch(`/api/server-backups/restore/${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: buildServerBackupHeaders(true),
      body: JSON.stringify({ async: true }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, error: await formatNonJsonServerError(res, 'بازیابی پشتیبان سرور') };
    }
    const data = await res.json();
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'خطا در بازیابی پشتیبان سرور' };
    }
    if (data.async && data.job?.jobId) {
      options?.onProgress?.(data.job);
      const polled = await pollServerBackupJob(data.job.jobId, options?.onProgress);
      if (!polled.ok || !polled.job?.result) {
        return { ok: false, error: polled.error || 'خطا در بازیابی پشتیبان سرور' };
      }
      return polled.job.result;
    }
    return data;
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

export async function downloadServerBackup(filename: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/server-backups/download/${encodeURIComponent(filename)}`, {
      method: 'GET',
      headers: buildServerBackupHeaders(false),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      return { ok: false, error: errData.error || 'خطا در دانلود فایل پشتیبان' };
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در دانلود فایل پشتیبان' };
  }
}

export async function deleteServerBackup(filename: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/server-backups/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
      headers: buildServerBackupHeaders(false),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.ok ? { ok: true } : { ok: false, error: data.error || 'خطا در حذف فایل پشتیبان' };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

export async function updateServerBackupSchedule(
  patch: Partial<ServerBackupScheduleConfig>
): Promise<{ ok: boolean; scheduler?: ServerBackupSchedulerStatus; error?: string }> {
  try {
    const res = await fetch('/api/server-backups/schedule', {
      method: 'PUT',
      headers: buildServerBackupHeaders(true),
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.ok ? data : { ok: false, error: data.error || 'خطا در ذخیره تنظیمات زمان‌بندی' };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

export async function pruneExpiredServerBackupsApi(): Promise<{
  ok: boolean;
  removed?: number;
  message?: string;
  scheduler?: ServerBackupSchedulerStatus;
  error?: string;
}> {
  try {
    const res = await fetch('/api/server-backups/prune', {
      method: 'POST',
      headers: buildServerBackupHeaders(true),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.ok ? data : { ok: false, error: data.error || 'خطا در پاکسازی پشتیبان‌های منقضی' };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

export interface DbLighteningCategory {
  id: string;
  label: string;
  description: string;
  tableName: string;
  eligibleRows: number;
  estimatedBytes: number;
  tableBytes: number;
  deadTuples: number;
  isLog: boolean;
  optInOnly?: boolean;
}

export interface DbTableDiskStat {
  tableName: string;
  totalBytes: number;
  rowEstimate: number;
  deadTuples: number;
  category: 'preserved_raw' | 'logs' | 'core_erp' | 'bloat_temp' | 'other';
}

export interface DbLighteningPreview {
  branchId: string;
  branchName: string;
  postgresActive: boolean;
  logRetentionDays: number;
  backupRetentionDays: number;
  totalDatabaseBytes: number;
  totalEligibleRows: number;
  totalEstimatedReclaimBytes: number;
  totalDeadTuples: number;
  categories: DbLighteningCategory[];
  topTables: DbTableDiskStat[];
  preservedRawStats: Array<{ tableName: string; rowEstimate: number; totalBytes: number }>;
}

export interface DbLighteningExecuteResult {
  branchId: string;
  logRetentionDays: number;
  beforeDatabaseBytes: number;
  afterDatabaseBytes: number;
  freedBytes: number;
  totalDeletedRows: number;
  prunedBackupsRemoved: number;
  ranVacuumAnalyze: boolean;
  vacuumedTables: string[];
  details: Array<{ id: string; label: string; deletedRows: number }>;
}

export async function previewDatabaseLighteningApi(
  logRetentionDays?: number
): Promise<{
  ok: boolean;
  preview?: DbLighteningPreview;
  scheduler?: ServerBackupSchedulerStatus;
  error?: string;
}> {
  try {
    const qs = logRetentionDays ? `?logRetentionDays=${encodeURIComponent(String(logRetentionDays))}` : '';
    const res = await fetch(`/api/server-backups/db-maintenance/preview${qs}`, {
      headers: buildServerBackupHeaders(false),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, error: await formatNonJsonServerError(res, 'بررسی وضعیت سبک‌سازی دیتابیس') };
    }
    const data = await res.json();
    return res.ok && data.ok ? data : { ok: false, error: data.error || 'خطا در بررسی وضعیت دیتابیس' };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

export async function executeDatabaseLighteningApi(options?: {
  logRetentionDays?: number;
  selectedRuleIds?: string[];
  pruneExpiredBackups?: boolean;
  runVacuumAnalyze?: boolean;
}): Promise<{
  ok: boolean;
  result?: DbLighteningExecuteResult;
  scheduler?: ServerBackupSchedulerStatus;
  error?: string;
}> {
  try {
    const res = await fetch('/api/server-backups/db-maintenance/execute', {
      method: 'POST',
      headers: buildServerBackupHeaders(true),
      body: JSON.stringify(options || {}),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return { ok: false, error: await formatNonJsonServerError(res, 'سبک‌سازی دیتابیس') };
    }
    const data = await res.json();
    return res.ok && data.ok ? data : { ok: false, error: data.error || 'خطا در اجرای سبک‌سازی دیتابیس' };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}


