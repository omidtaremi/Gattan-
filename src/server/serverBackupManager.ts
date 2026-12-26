/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Enterprise Server-Side PostgreSQL Backup, Restore & Tehran Scheduler Engine
 * - Full-fidelity branch backups: JSON collections + ALL relational PostgreSQL tables
 * - Gzip compression (.json.gz) + SHA-256 integrity checksum + backward-compat legacy .json unwrap
 * - Atomic pre-restore safety snapshot + topologically ordered transactional restore (no superuser needed)
 * - Tehran-timezone (Asia/Tehran) automated schedulers:
 *     1) Daily 06:00 AM full backup (30-day retention)
 *     2) Daily 23:59 (11:59 PM) full backup (30-day retention)
 *     3) Change-triggered 30-minute backup (3-day / 72-hour retention)
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import readline from 'node:readline';
import type { Pool } from 'pg';
import {
  getPgPoolAsync,
  getPublicBranchesFromPg,
  importStreamedCollectionsToPg,
  isPostgresModeActive,
  streamExportBranchCollectionsFromPg,
} from './pgDb.ts';
import {
  streamSplitBackupFile,
  type StreamedTableFile,
} from './streamingBackupParser.ts';
import {
  DEFAULT_BACKUP_RETENTION_DAYS,
  DEFAULT_LOG_RETENTION_DAYS,
  runAutomatedDailyMaintenanceCleanup,
} from './dbMaintenanceRepo.ts';
import type { AuthUserLike } from '../shared/rbac.ts';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';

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

export interface ServerBackupMetaEntry {
  filename: string;
  kind: ServerBackupKind;
  branchId: string;
  branchName: string;
  sizeBytes: number;
  createdAt: string;
  createdBy: string;
  compressed: boolean;
  includesRawSyncTables?: boolean;
  sha256?: string;
  changeFingerprint?: string;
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
    backup?: ServerBackupMetaEntry;
    safetyBackupFilename?: string;
    tablesRestored?: number;
    rowsRestored?: number;
  };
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

interface StoredSchedulerState {
  config: ServerBackupScheduleConfig;
  retentionConfiguredByUser?: boolean;
  logRetentionConfiguredByUser?: boolean;
  lastDate0600?: string;
  lastDate2359?: string;
  lastSlot30m?: string;
  lastRun0600?: string | null;
  lastRun2359?: string | null;
  lastRun30m?: string | null;
  last30mResult?: string | null;
  lastFingerprintByBranch?: Record<string, string>;
}

const BACKUPS_DIR = path.join(process.cwd(), 'backups');
const JOBS_DIR = path.join(BACKUPS_DIR, '_jobs');
const INDEX_FILE = path.join(BACKUPS_DIR, '_backups_index.json');
const SCHEDULER_STATE_FILE = path.join(BACKUPS_DIR, '_scheduler_state.json');
const SAFE_JOB_ID_RE = /^[a-zA-Z0-9_-]{6,80}$/;

const SYSTEM_EXCLUDED_TABLES = new Set([
  'app_collections',
  'app_collection_records',
  'app_collection_chunks',
  'app_collection_tombstones',
  'app_import_staging',
  'app_metadata',
  'app_users',
  'app_roles',
  'app_sessions',
  'app_branches',
  'app_audit_logs',
  'schema_migrations',
  'erp_schema_migrations',
]);

/**
 * Large re-syncable raw mirror/staging/log tables from Sepidar POS & Saman Accounting Windows agents.
 * User-authored decisions (reconciliations, cash entries, mappings, disabled permanent docs, price history,
 * agent bindings) are NOT in this set and are ALWAYS included in every backup.
 */
const RAW_SYNC_MIRROR_TABLES = new Set([
  'saman_raw_sanad',
  'saman_raw_radif',
  'saman_raw_kol',
  'saman_raw_moin',
  'saman_raw_tafsili',
  'saman_raw_personel',
  'saman_staging_records',
  'saman_audit_logs',
  'sepidar_staging_records',
  'sepidar_imported_documents',
  'sepidar_audit_logs',
  'sepidar_error_logs',
  'sepidar_transfer_history',
]);

const DEFAULT_SCHEDULE_CONFIG: ServerBackupScheduleConfig = {
  enabled0600: true,
  enabled2359: true,
  enabled30mOnChange: true,
  retentionDailyDays: DEFAULT_BACKUP_RETENTION_DAYS,
  retention30mDays: 3,
  logRetentionDays: DEFAULT_LOG_RETENTION_DAYS,
  allActiveBranches: true,
  includeRawSyncTables: false,
};

type PersistedServerBackupJob = ServerBackupJobStatus & {
  workerPid?: number;
  updatedAt?: string;
};

let backupOpLock = false;
let schedulerTimer: NodeJS.Timeout | null = null;
const activeJobs = new Map<string, PersistedServerBackupJob>();

function ensureJobsDir(): void {
  ensureBackupsDir();
  if (!fs.existsSync(JOBS_DIR)) {
    fs.mkdirSync(JOBS_DIR, { recursive: true });
  }
}

function getJobFilePath(jobId: string): string | null {
  const cleanId = String(jobId || '').trim();
  if (!SAFE_JOB_ID_RE.test(cleanId)) return null;
  return path.join(JOBS_DIR, `${cleanId}.json`);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    // EPERM means process exists but belongs to another user; ESRCH means dead
    return err?.code === 'EPERM';
  }
}

function persistJobToDisk(job: PersistedServerBackupJob): void {
  try {
    ensureJobsDir();
    const jobPath = getJobFilePath(job.jobId);
    if (!jobPath) return;
    job.updatedAt = new Date().toISOString();
    const tmpPath = `${jobPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(job), 'utf-8');
    fs.renameSync(tmpPath, jobPath);
  } catch {
    // non-fatal; in-memory map still serves current worker
  }
}

function readJobFromDisk(jobId: string): PersistedServerBackupJob | null {
  try {
    const jobPath = getJobFilePath(jobId);
    if (!jobPath || !fs.existsSync(jobPath)) return null;
    const raw = fs.readFileSync(jobPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && typeof parsed.jobId === 'string') {
      return parsed as PersistedServerBackupJob;
    }
  } catch {
    // ignore partially written or corrupt job file
  }
  return null;
}

function pruneOldJobs(): void {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, job] of activeJobs.entries()) {
    const ts = new Date(job.finishedAt || job.updatedAt || job.startedAt).getTime();
    if (Number.isFinite(ts) && ts < cutoff && (job.status === 'completed' || job.status === 'failed')) {
      activeJobs.delete(id);
    }
  }
  try {
    if (!fs.existsSync(JOBS_DIR)) return;
    for (const file of fs.readdirSync(JOBS_DIR)) {
      if (!file.endsWith('.json') && !file.endsWith('.tmp')) continue;
      const fullPath = path.join(JOBS_DIR, file);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(fullPath);
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

export function getServerBackupJob(jobId: string): ServerBackupJobStatus | null {
  pruneOldJobs();
  const cleanId = String(jobId || '').trim();
  if (!SAFE_JOB_ID_RE.test(cleanId)) return null;

  const memJob = activeJobs.get(cleanId);
  if (memJob) return memJob;

  // Fallback to disk-backed job file (supports PM2 cluster workers & survives server restarts)
  const diskJob = readJobFromDisk(cleanId);
  if (!diskJob) return null;

  if (diskJob.status === 'running' || diskJob.status === 'queued') {
    const lastBeatMs = new Date(diskJob.updatedAt || diskJob.startedAt).getTime();
    const isStale = Number.isFinite(lastBeatMs) && Date.now() - lastBeatMs > 10 * 60 * 1000;
    const ownerDead =
      typeof diskJob.workerPid === 'number' &&
      diskJob.workerPid !== process.pid &&
      !isProcessAlive(diskJob.workerPid);

    if (ownerDead || isStale) {
      diskJob.status = 'failed';
      diskJob.finishedAt = new Date().toISOString();
      diskJob.error = `فرآیند سرور در میانه مرحله «${diskJob.stage}» متوقف یا ری‌استارت شد (احتمالاً به‌دلیل محدودیت حافظه RAM یا ری‌استارت سرویس). لطفاً مجدداً تلاش کنید.`;
      persistJobToDisk(diskJob);
    }
  }

  return diskJob;
}

function writeStreamChunk(stream: NodeJS.WritableStream, chunk: string | Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const onErr = (err: Error) => {
      stream.removeListener('drain', onDrain);
      reject(err);
    };
    const onDrain = () => {
      stream.removeListener('error', onErr);
      resolve();
    };
    const ok = stream.write(chunk);
    if (ok) {
      resolve();
    } else {
      stream.once('error', onErr);
      stream.once('drain', onDrain);
    }
  });
}

const MAX_BACKUP_GUNZIP_BYTES = 500 * 1024 * 1024;

function gunzipAsync(buf: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.gunzip(buf, { maxOutputLength: MAX_BACKUP_GUNZIP_BYTES }, (err, out) => {
      if (err) reject(err);
      else resolve(out);
    });
  });
}

function gzipAsync(buf: Buffer, level = 4): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zlib.gzip(buf, { level }, (err, out) => {
      if (err) reject(err);
      else resolve(out);
    });
  });
}

function ensureBackupsDir(): void {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) {
      fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    }
  } catch (err: any) {
    console.warn('[ServerBackup] Unable to initialize backups directory:', err?.message || err);
  }
}

function getTehranClockParts(date = new Date()): {
  dateStr: string;
  hour: number;
  minute: number;
  second: number;
  timeStr: string;
  fullLabel: string;
} {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  let h = Number(get('hour'));
  if (h === 24) h = 0;
  const min = Number(get('minute'));
  const sec = Number(get('second'));
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    dateStr: `${y}-${m}-${d}`,
    hour: h,
    minute: min,
    second: sec,
    timeStr: `${pad(h)}-${pad(min)}-${pad(sec)}`,
    fullLabel: `${y}-${m}-${d} ${pad(h)}:${pad(min)}:${pad(sec)}`,
  };
}

function readSchedulerState(): StoredSchedulerState {
  ensureBackupsDir();
  try {
    if (fs.existsSync(SCHEDULER_STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SCHEDULER_STATE_FILE, 'utf-8'));
      const rawCfg = parsed?.config || {};
      const retentionConfiguredByUser = Boolean(parsed?.retentionConfiguredByUser);
      const logRetentionConfiguredByUser = Boolean(parsed?.logRetentionConfiguredByUser);

      // Migrate legacy 30-day default to new 7-day policy unless explicitly overridden by user
      const migratedRetentionDailyDays =
        !retentionConfiguredByUser && Number(rawCfg.retentionDailyDays) === 30
          ? DEFAULT_BACKUP_RETENTION_DAYS
          : Number(rawCfg.retentionDailyDays ?? DEFAULT_BACKUP_RETENTION_DAYS);

      const migratedLogRetentionDays =
        !logRetentionConfiguredByUser && rawCfg.logRetentionDays === undefined
          ? DEFAULT_LOG_RETENTION_DAYS
          : Number(rawCfg.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS);

      return {
        config: {
          ...DEFAULT_SCHEDULE_CONFIG,
          ...rawCfg,
          retentionDailyDays: Math.min(365, Math.max(1, Math.round(migratedRetentionDailyDays || DEFAULT_BACKUP_RETENTION_DAYS))),
          logRetentionDays: Math.min(365, Math.max(1, Math.round(migratedLogRetentionDays || DEFAULT_LOG_RETENTION_DAYS))),
        },
        retentionConfiguredByUser,
        logRetentionConfiguredByUser,
        lastDate0600: parsed?.lastDate0600,
        lastDate2359: parsed?.lastDate2359,
        lastSlot30m: parsed?.lastSlot30m,
        lastRun0600: parsed?.lastRun0600 ?? null,
        lastRun2359: parsed?.lastRun2359 ?? null,
        lastRun30m: parsed?.lastRun30m ?? null,
        last30mResult: parsed?.last30mResult ?? null,
        lastFingerprintByBranch: parsed?.lastFingerprintByBranch || {},
      };
    }
  } catch {
    // fallback to default
  }
  return {
    config: { ...DEFAULT_SCHEDULE_CONFIG },
    lastFingerprintByBranch: {},
  };
}

function writeSchedulerState(state: StoredSchedulerState): void {
  ensureBackupsDir();
  fs.writeFileSync(SCHEDULER_STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
}

function readIndexMap(): Record<string, ServerBackupMetaEntry> {
  ensureBackupsDir();
  try {
    if (fs.existsSync(INDEX_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf-8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore corrupt index and rebuild on scan
  }
  return {};
}

function writeIndexMap(map: Record<string, ServerBackupMetaEntry>): void {
  ensureBackupsDir();
  fs.writeFileSync(INDEX_FILE, JSON.stringify(map, null, 2), 'utf-8');
}

function quoteIdent(ident: string): string {
  return `"${String(ident).replace(/"/g, '""')}"`;
}

function inferBackupKindFromFilename(filename: string): ServerBackupKind {
  const lower = filename.toLowerCase();
  if (lower.includes('_0600_') || lower.includes('_scheduled_0600_')) return 'scheduled_0600';
  if (lower.includes('_2359_') || lower.includes('_scheduled_2359_')) return 'scheduled_2359';
  if (lower.includes('_30m_') || lower.includes('_incremental_30m_')) return 'incremental_30m';
  if (lower.includes('_prerestore_') || lower.includes('_pre_restore_')) return 'pre_restore';
  if (lower.includes('_uploaded_')) return 'uploaded';
  return 'manual';
}

function inferBranchIdFromFilename(filename: string): string {
  const m = filename.match(/__br_([a-zA-Z0-9_-]+)__/);
  return m?.[1] || DEFAULT_BRANCH_ID;
}

/**
 * Computes a fast, deterministic fingerprint of all branch data (app_collections versions + relational table stats)
 * so the 30-minute incremental backup only creates a snapshot when user changes actually occurred.
 */
async function computeBranchChangeFingerprint(pool: Pool): Promise<string> {
  const parts: string[] = [];
  try {
    const colRes = await pool.query<{ collection_key: string; version: string; updated_at: string }>(
      `SELECT collection_key, version::text AS version, COALESCE(updated_at::text, '') AS updated_at
       FROM app_collections
       ORDER BY collection_key ASC`
    );
    for (const r of colRes.rows) {
      parts.push(`c:${r.collection_key}:${r.version}:${r.updated_at}`);
    }
  } catch {
    // ignore if table absent
  }

  try {
    const tblRes = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name ASC`
    );
    for (const { table_name } of tblRes.rows) {
      if (SYSTEM_EXCLUDED_TABLES.has(table_name) || RAW_SYNC_MIRROR_TABLES.has(table_name)) continue;
      try {
        const statsRes = await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM public.${quoteIdent(table_name)}`
        );
        // Check if table has updated_at or created_at to detect in-place edits as well as inserts/deletes
        const colsRes = await pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = $1
             AND column_name IN ('updated_at', 'created_at', 'last_value')`,
          [table_name]
        );
        const colNames = colsRes.rows.map((c) => c.column_name);
        let extra = '';
        if (colNames.includes('updated_at')) {
          const r = await pool.query<{ m: string }>(`SELECT COALESCE(MAX(updated_at)::text, '') AS m FROM public.${quoteIdent(table_name)}`);
          extra = r.rows[0]?.m || '';
        } else if (colNames.includes('created_at')) {
          const r = await pool.query<{ m: string }>(`SELECT COALESCE(MAX(created_at)::text, '') AS m FROM public.${quoteIdent(table_name)}`);
          extra = r.rows[0]?.m || '';
        } else if (colNames.includes('last_value')) {
          const r = await pool.query<{ m: string }>(`SELECT COALESCE(SUM(last_value)::text, '0') AS m FROM public.${quoteIdent(table_name)}`);
          extra = r.rows[0]?.m || '';
        }
        parts.push(`t:${table_name}:${statsRes.rows[0]?.cnt || '0'}:${extra}`);
      } catch {
        // skip inaccessible table
      }
    }
  } catch {
    // ignore
  }

  return crypto.createHash('sha256').update(parts.join('|')).digest('hex');
}

async function exportBranchRelationalTables(
  pool: Pool
): Promise<{ tables: Record<string, Array<Record<string, unknown>>>; totalRows: number }> {
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  let totalRows = 0;

  const { rows: tblRows } = await pool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name ASC`
  );

  for (const { table_name } of tblRows) {
    if (SYSTEM_EXCLUDED_TABLES.has(table_name)) continue;
    try {
      const { rows } = await pool.query(`SELECT * FROM public.${quoteIdent(table_name)}`);
      tables[table_name] = rows;
      totalRows += rows.length;
    } catch (err: any) {
      console.warn(`[ServerBackup] Skipping relational table ${table_name}:`, err?.message || err);
    }
  }

  return { tables, totalRows };
}

/**
 * Topologically sorts relational tables so parent tables (referenced by FKs) are inserted before child tables.
 */
async function sortTablesByForeignKeys(pool: Pool, tableNames: string[]): Promise<string[]> {
  const tableSet = new Set(tableNames);
  const deps = new Map<string, Set<string>>();
  for (const t of tableNames) deps.set(t, new Set());

  try {
    const { rows } = await pool.query<{ child_table: string; parent_table: string }>(
      `SELECT
         tc.table_name AS child_table,
         ccu.table_name AS parent_table
       FROM information_schema.table_constraints AS tc
       JOIN information_schema.constraint_column_usage AS ccu
         ON ccu.constraint_name = tc.constraint_name
        AND ccu.table_schema = tc.table_schema
       WHERE tc.constraint_type = 'FOREIGN KEY'
         AND tc.table_schema = 'public'`
    );
    for (const r of rows) {
      if (
        tableSet.has(r.child_table) &&
        tableSet.has(r.parent_table) &&
        r.child_table !== r.parent_table
      ) {
        deps.get(r.child_table)!.add(r.parent_table);
      }
    }
  } catch {
    return [...tableNames].sort();
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: string[] = [];

  const visit = (t: string) => {
    if (visited.has(t) || visiting.has(t)) return;
    visiting.add(t);
    for (const parent of deps.get(t) || []) {
      visit(parent);
    }
    visiting.delete(t);
    visited.add(t);
    ordered.push(t);
  };

  for (const t of [...tableNames].sort()) {
    visit(t);
  }
  return ordered;
}

async function restoreBranchRelationalTablesFromDisk(
  pool: Pool,
  tableFiles: StreamedTableFile[],
  onProgress?: (progress: { stage: string; percent: number; detail?: string }) => void
): Promise<{ tablesRestored: number; rowsRestored: number }> {
  const existingRes = await pool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
  );
  const existingSet = new Set(existingRes.rows.map((r) => r.table_name));
  const tableFileMap = new Map<string, StreamedTableFile>();
  for (const tf of tableFiles) {
    if (existingSet.has(tf.tableName) && !SYSTEM_EXCLUDED_TABLES.has(tf.tableName)) {
      tableFileMap.set(tf.tableName, tf);
    }
  }
  const targetTables = Array.from(tableFileMap.keys());
  if (targetTables.length === 0) {
    return { tablesRestored: 0, rowsRestored: 0 };
  }

  const orderedTables = await sortTablesByForeignKeys(pool, targetTables);
  const colMetaMap = new Map<string, Map<string, { dataType: string; udtName: string }>>();

  for (const t of orderedTables) {
    const colRes = await pool.query<{ column_name: string; data_type: string; udt_name: string }>(
      `SELECT column_name, data_type, udt_name
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1`,
      [t]
    );
    const m = new Map<string, { dataType: string; udtName: string }>();
    for (const c of colRes.rows) {
      m.set(c.column_name, { dataType: c.data_type, udtName: c.udt_name });
    }
    colMetaMap.set(t, m);
  }

  // Detect self-referencing foreign keys (e.g., acc_accounts.parent_id -> acc_accounts.id)
  const selfFkMap = new Map<string, Array<{ childCol: string; parentCol: string }>>();
  try {
    const selfFkRes = await pool.query<{
      table_name: string;
      child_col: string;
      parent_col: string;
    }>(
      `SELECT
         tc.table_name,
         kcu.column_name AS child_col,
         ccu.column_name AS parent_col
       FROM information_schema.table_constraints AS tc
       JOIN information_schema.key_column_usage AS kcu
         ON kcu.constraint_name = tc.constraint_name
        AND kcu.table_schema = tc.table_schema
       JOIN information_schema.constraint_column_usage AS ccu
         ON ccu.constraint_name = tc.constraint_name
        AND ccu.table_schema = tc.table_schema
       WHERE tc.constraint_type = 'FOREIGN KEY'
         AND tc.table_schema = 'public'
         AND tc.table_name = ccu.table_name`
    );
    for (const r of selfFkRes.rows) {
      if (!selfFkMap.has(r.table_name)) selfFkMap.set(r.table_name, []);
      selfFkMap.get(r.table_name)!.push({ childCol: r.child_col, parentCol: r.parent_col });
    }
  } catch {
    // non-fatal
  }

  const orderRowsForSelfFk = (
    tableName: string,
    rows: Array<Record<string, unknown>>
  ): Array<Record<string, unknown>> => {
    const fks = selfFkMap.get(tableName);
    if (!fks || fks.length === 0 || rows.length <= 1) return rows;

    const fk = fks[0];
    const byKey = new Map<string, number>();
    for (let i = 0; i < rows.length; i++) {
      const pkVal = rows[i]?.[fk.parentCol];
      if (pkVal !== null && pkVal !== undefined && String(pkVal) !== '') {
        byKey.set(String(pkVal), i);
      }
    }

    const visited = new Uint8Array(rows.length);
    const ordered: Array<Record<string, unknown>> = [];

    const visitIdx = (idx: number) => {
      if (visited[idx] !== 0) return;
      visited[idx] = 1;
      const parentVal = rows[idx]?.[fk.childCol];
      if (parentVal !== null && parentVal !== undefined && String(parentVal) !== '') {
        const parentIdx = byKey.get(String(parentVal));
        if (parentIdx !== undefined && parentIdx !== idx && visited[parentIdx] === 0) {
          visitIdx(parentIdx);
        }
      }
      visited[idx] = 2;
      ordered.push(rows[idx]);
    };

    for (let i = 0; i < rows.length; i++) {
      visitIdx(i);
    }
    return ordered;
  };

  const client = await pool.connect();
  let rowsRestored = 0;

  const insertRowBatch = async (
    tableName: string,
    colMeta: Map<string, { dataType: string; udtName: string }>,
    batch: Array<Record<string, unknown>>
  ): Promise<number> => {
    if (batch.length === 0) return 0;
    const validColSet = new Set<string>();
    for (const row of batch) {
      for (const col of Object.keys(row)) {
        if (colMeta.has(col)) validColSet.add(col);
      }
    }
    const validCols = Array.from(validColSet);
    if (validCols.length === 0) return 0;

    const colList = validCols.map(quoteIdent).join(', ');
    const maxChunk = Math.max(1, Math.min(250, Math.floor(45000 / validCols.length)));
    let inserted = 0;

    for (let start = 0; start < batch.length; start += maxChunk) {
      const sub = batch.slice(start, start + maxChunk);
      const valueTuples: string[] = [];
      const values: unknown[] = [];
      let paramIdx = 1;

      for (const row of sub) {
        const placeholders: string[] = [];
        for (const col of validCols) {
          const meta = colMeta.get(col)!;
          const rawVal = row[col];
          if (meta.dataType === 'jsonb' || meta.dataType === 'json') {
            placeholders.push(`$${paramIdx++}::${meta.dataType}`);
            values.push(rawVal === null || rawVal === undefined ? null : JSON.stringify(rawVal));
          } else {
            placeholders.push(`$${paramIdx++}`);
            values.push(rawVal === undefined ? null : rawVal);
          }
        }
        valueTuples.push(`(${placeholders.join(', ')})`);
      }

      if (valueTuples.length > 0) {
        await client.query(
          `INSERT INTO public.${quoteIdent(tableName)} (${colList}) VALUES ${valueTuples.join(', ')} ON CONFLICT DO NOTHING`,
          values
        );
        inserted += valueTuples.length;
      }
    }
    return inserted;
  };

  try {
    await client.query('BEGIN');
    const truncateList = orderedTables.map((t) => `public.${quoteIdent(t)}`).join(', ');
    await client.query(`TRUNCATE TABLE ${truncateList} RESTART IDENTITY CASCADE`);

    for (let tIdx = 0; tIdx < orderedTables.length; tIdx++) {
      const tableName = orderedTables[tIdx];
      const tf = tableFileMap.get(tableName)!;
      if (tf.rowCount === 0 || !fs.existsSync(tf.filePath)) continue;
      const colMeta = colMetaMap.get(tableName)!;
      const isSelfFk = (selfFkMap.get(tableName)?.length || 0) > 0;

      onProgress?.({
        stage: 'در حال بازیابی جداول رابطه‌ای',
        percent: 62 + Math.round(((tIdx + 1) / Math.max(1, orderedTables.length)) * 32),
        detail: `${tableName} (${tf.rowCount.toLocaleString('fa-IR')} ردیف)`,
      });

      if (isSelfFk) {
        const allRows: Array<Record<string, unknown>> = [];
        const rl = readline.createInterface({
          input: fs.createReadStream(tf.filePath, { encoding: 'utf8' }),
          crlfDelay: Infinity,
        });
        for await (const line of rl) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const parsedRow = JSON.parse(trimmed);
          if (parsedRow && typeof parsedRow === 'object' && !Array.isArray(parsedRow)) {
            allRows.push(parsedRow);
          }
        }
        const sortedRows = orderRowsForSelfFk(tableName, allRows);
        for (const row of sortedRows) {
          rowsRestored += await insertRowBatch(tableName, colMeta, [row]);
        }
      } else {
        const batch: Array<Record<string, unknown>> = [];
        const rl = readline.createInterface({
          input: fs.createReadStream(tf.filePath, { encoding: 'utf8' }),
          crlfDelay: Infinity,
        });
        for await (const line of rl) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const parsedRow = JSON.parse(trimmed);
          if (parsedRow && typeof parsedRow === 'object' && !Array.isArray(parsedRow)) {
            batch.push(parsedRow);
            if (batch.length >= 250) {
              rowsRestored += await insertRowBatch(tableName, colMeta, batch);
              batch.length = 0;
            }
          }
        }
        if (batch.length > 0) {
          rowsRestored += await insertRowBatch(tableName, colMeta, batch);
          batch.length = 0;
        }
      }

      // Sync serial/identity sequence on `id` if present so future inserts don't collide
      if (colMeta.has('id')) {
        const idType = colMeta.get('id')!.dataType;
        if (idType === 'bigint' || idType === 'integer' || idType === 'smallint') {
          await client.query(
            `SELECT setval(
               pg_get_serial_sequence($1, 'id'),
               COALESCE((SELECT MAX(id) FROM public.${quoteIdent(tableName)}), 1),
               TRUE
             ) WHERE pg_get_serial_sequence($1, 'id') IS NOT NULL`,
            [`public.${tableName}`]
          ).catch(() => {});
        }
      }

      // Remove processed NDJSON temp file right away
      await fs.promises.unlink(tf.filePath).catch(() => {});
    }

    await client.query('COMMIT');
    return { tablesRestored: orderedTables.length, rowsRestored };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Unwraps both v3.0 backups, standard v2.x backups, AND legacy double-wrapped server backups (`database.database`).
 */
export function parseServerBackupEnvelope(rawText: string): {
  database: Record<string, unknown>;
  relationalTables?: Record<string, Array<Record<string, unknown>>>;
  branchId?: string;
  branchName?: string;
  createdAt?: string;
  kind?: ServerBackupKind;
  sha256Expected?: string;
} {
  const parsed = JSON.parse(rawText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('ساختار فایل پشتیبان نامعتبر است.');
  }

  let dbCandidate: any = parsed.database || parsed;
  // Handle legacy bug where exportFullDatabaseFromPg's return object was wrapped inside `database`
  if (
    dbCandidate &&
    typeof dbCandidate === 'object' &&
    dbCandidate.database &&
    typeof dbCandidate.database === 'object' &&
    !Array.isArray(dbCandidate.database) &&
    ('exportedAt' in dbCandidate || 'branchId' in dbCandidate)
  ) {
    dbCandidate = dbCandidate.database;
  }

  if (!dbCandidate || typeof dbCandidate !== 'object' || Array.isArray(dbCandidate)) {
    throw new Error('محتوای دیتابیس داخل فایل پشتیبان یافت نشد.');
  }

  const relationalTables =
    parsed.relationalTables && typeof parsed.relationalTables === 'object' && !Array.isArray(parsed.relationalTables)
      ? (parsed.relationalTables as Record<string, Array<Record<string, unknown>>>)
      : undefined;

  return {
    database: dbCandidate,
    relationalTables,
    branchId: parsed.branchId || parsed.database?.branchId,
    branchName: parsed.branchName || parsed.database?.branchName,
    createdAt: parsed.createdAt || parsed.exportedAt,
    kind: parsed.kind,
    sha256Expected: typeof parsed.payloadSha256 === 'string' ? parsed.payloadSha256 : undefined,
  };
}

export async function createServerBackupOnDisk(options: {
  actor: AuthUserLike;
  ipAddress?: string;
  branchId?: string;
  kind: ServerBackupKind;
  note?: string;
  onlyIfChanged?: boolean;
  includeRawSyncTables?: boolean;
  onProgress?: (progress: { stage: string; percent: number; detail?: string }) => void;
}): Promise<{ created: boolean; skipped?: boolean; reason?: string; backup?: ServerBackupMetaEntry }> {
  if (!isPostgresModeActive()) {
    throw new Error('پشتیبان‌گیری روی سرور نیازمند فعال بودن حالت PostgreSQL است.');
  }
  ensureBackupsDir();

  const branchId = (options.branchId || DEFAULT_BRANCH_ID).trim();
  const branchPool = await getPgPoolAsync(branchId);
  if (!branchPool) {
    throw new Error(`اتصال پایگاه داده شعبه (${branchId}) در دسترس نیست.`);
  }

  const includeRawSyncTables = Boolean(options.includeRawSyncTables);

  options.onProgress?.({ stage: 'بررسی تغییرات پایگاه داده', percent: 5 });
  const fingerprint = await computeBranchChangeFingerprint(branchPool);
  if (options.onlyIfChanged) {
    const state = readSchedulerState();
    const prevFp = state.lastFingerprintByBranch?.[branchId];
    if (prevFp && prevFp === fingerprint) {
      return { created: false, skipped: true, reason: 'بدون تغییر جدید نسبت به آخرین بکاپ' };
    }
  }

  // Resolve branch name cleanly before opening the output stream
  const branchesList = await getPublicBranchesFromPg().catch(() => []);
  const matchedBranch = branchesList.find((b) => b.id === branchId);
  const resolvedBranchName = matchedBranch?.name || branchId;

  const { rows: tblRows } = await branchPool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name ASC`
  );
  const targetRelationalTables = tblRows
    .map((r) => r.table_name)
    .filter((t) => !SYSTEM_EXCLUDED_TABLES.has(t) && (includeRawSyncTables || !RAW_SYNC_MIRROR_TABLES.has(t)));

  const now = new Date();
  const tehran = getTehranClockParts(now);
  const safeBranchSlug = branchId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const kindTagMap: Record<ServerBackupKind, string> = {
    manual: 'manual',
    scheduled_0600: '0600',
    scheduled_2359: '2359',
    incremental_30m: '30m',
    pre_restore: 'prerestore',
    uploaded: 'uploaded',
  };
  const filename = `Gatan_Backup_${kindTagMap[options.kind]}__br_${safeBranchSlug}__${tehran.dateStr}_${tehran.timeStr}.json.gz`;
  const filePath = path.join(BACKUPS_DIR, filename);
  const tmpPath = `${filePath}.tmp`;

  const gzip = zlib.createGzip({ level: includeRawSyncTables ? 3 : 4 });
  const outStream = fs.createWriteStream(tmpPath);
  const shaHash = crypto.createHash('sha256');

  const streamDone = new Promise<void>((resolve, reject) => {
    outStream.once('finish', resolve);
    outStream.once('error', reject);
    gzip.once('error', reject);
  });
  gzip.pipe(outStream);

  const writeJsonText = async (text: string): Promise<void> => {
    shaHash.update(text, 'utf-8');
    await writeStreamChunk(gzip, text);
  };

  let relationalTablesCount = 0;
  let relationalRowsCount = 0;
  let streamedMeta = {
    branchId,
    branchName: resolvedBranchName,
    collectionsCount: 0,
    itemsCount: 0,
    productsCount: 0,
    personnelCount: 0,
  };

  try {
    // 1) Stream envelope header + collections object key-by-key via PostgreSQL server-side cursors (O(1) RAM)
    const headerMeta = {
      format: 'gatan-db-backup',
      version: '3.1',
      kind: options.kind,
      branchId,
      branchName: resolvedBranchName,
      createdAt: now.toISOString(),
      tehranTime: tehran.fullLabel,
      createdBy: options.actor.username || 'system',
      includesRawSyncTables: includeRawSyncTables,
      note: options.note || undefined,
      changeFingerprint: fingerprint,
    };
    const headerJson = JSON.stringify(headerMeta);
    await writeJsonText(`${headerJson.slice(0, -1)},"database":{`);

    options.onProgress?.({ stage: 'استخراج جریانی کالکشن‌های اصلی ERP', percent: 10 });
    streamedMeta = await streamExportBranchCollectionsFromPg({
      actor: options.actor,
      ipAddress: options.ipAddress,
      branchId,
      writeJsonText,
      onProgress: ({ index, total, collectionKey, rowsWritten }) => {
        const pct = 10 + Math.round((index / Math.max(1, total)) * 15);
        options.onProgress?.({
          stage: 'استخراج جریانی کالکشن‌های اصلی ERP',
          percent: Math.min(24, pct),
          detail: rowsWritten
            ? `${collectionKey} (${rowsWritten.toLocaleString('fa-IR')} رکورد · ${index}/${total})`
            : `${collectionKey} (${index}/${total})`,
        });
      },
    });
    await writeJsonText('},"relationalTables":{');

    // 2) Stream each relational table directly into gzip using a PostgreSQL server-side cursor
    //    (250 rows per FETCH) so massive JSONB tables like sepidar_staging_records / saman_* never OOM Node.js RAM.
    const CURSOR_FETCH_BATCH = 250;
    for (let tIdx = 0; tIdx < targetRelationalTables.length; tIdx++) {
      const tableName = targetRelationalTables[tIdx];
      const basePercent = 25 + Math.round((tIdx / Math.max(1, targetRelationalTables.length)) * 68);
      const endPercent = 25 + Math.round(((tIdx + 1) / Math.max(1, targetRelationalTables.length)) * 68);
      options.onProgress?.({
        stage: 'فشرده‌سازی جریانی جداول SQL',
        percent: basePercent,
        detail: `${tableName} (${tIdx + 1}/${targetRelationalTables.length})`,
      });

      const cursorClient = await branchPool.connect();
      let txStarted = false;
      let cursorOpened = false;
      let tableHeaderWritten = false;
      let tableRowsWritten = 0;
      try {
        await cursorClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        txStarted = true;
        await cursorClient.query('SET LOCAL statement_timeout = 0');
        await cursorClient.query(
          `DECLARE gatan_bkp_cur NO SCROLL CURSOR FOR SELECT * FROM public.${quoteIdent(tableName)}`
        );
        cursorOpened = true;

        const tblPrefix = relationalTablesCount === 0 ? '' : ',';
        await writeJsonText(`${tblPrefix}${JSON.stringify(tableName)}:[`);
        tableHeaderWritten = true;

        while (true) {
          const fetchRes = await cursorClient.query(`FETCH ${CURSOR_FETCH_BATCH} FROM gatan_bkp_cur`);
          const batchRows = fetchRes.rows;
          if (!batchRows || batchRows.length === 0) break;

          const serializedParts: string[] = new Array(batchRows.length);
          for (let i = 0; i < batchRows.length; i++) {
            const rPrefix = tableRowsWritten === 0 ? '' : ',';
            serializedParts[i] = `${rPrefix}${JSON.stringify(batchRows[i])}`;
            tableRowsWritten++;
          }
          await writeJsonText(serializedParts.join(''));

          if (tableRowsWritten % 2500 === 0) {
            options.onProgress?.({
              stage: 'فشرده‌سازی جریانی جداول SQL',
              percent: Math.min(endPercent, basePercent + Math.max(1, Math.floor((endPercent - basePercent) / 2))),
              detail: `${tableName} (${tableRowsWritten.toLocaleString('fa-IR')} ردیف · جدول ${tIdx + 1}/${targetRelationalTables.length})`,
            });
          }
        }

        await writeJsonText(']');
        relationalTablesCount++;
        relationalRowsCount += tableRowsWritten;

        await cursorClient.query('CLOSE gatan_bkp_cur');
        cursorOpened = false;
        await cursorClient.query('COMMIT');
        txStarted = false;
      } catch (err: any) {
        if (cursorOpened) {
          await cursorClient.query('CLOSE gatan_bkp_cur').catch(() => {});
        }
        if (txStarted) {
          await cursorClient.query('ROLLBACK').catch(() => {});
        }
        if (tableHeaderWritten) {
          // Stream already emitted partial JSON array for this table; abort cleanly so tmp file is discarded
          throw err;
        }
        console.warn(`[ServerBackup] Skipping relational table ${tableName}:`, err?.message || err);
      } finally {
        cursorClient.release();
      }
    }

    const stats = {
      collectionsCount: streamedMeta.collectionsCount,
      relationalTablesCount,
      relationalRowsCount,
      items: streamedMeta.itemsCount,
      products: streamedMeta.productsCount,
      personnel: streamedMeta.personnelCount,
    };

    await writeJsonText(`},"stats":${JSON.stringify(stats)}}`);
    options.onProgress?.({ stage: 'نهایی‌سازی و ثبت فایل روی دیسک', percent: 96 });
    gzip.end();
    await streamDone;
    fs.renameSync(tmpPath, filePath);

    const finalStat = fs.statSync(filePath);
    const streamSha256 = shaHash.digest('hex');

    const meta: ServerBackupMetaEntry = {
      filename,
      kind: options.kind,
      branchId: streamedMeta.branchId,
      branchName: streamedMeta.branchName,
      sizeBytes: finalStat.size,
      createdAt: now.toISOString(),
      createdBy: options.actor.username || 'system',
      compressed: true,
      includesRawSyncTables: includeRawSyncTables,
      sha256: streamSha256,
      changeFingerprint: fingerprint,
      note: options.note,
      stats,
    };

    const indexMap = readIndexMap();
    indexMap[filename] = meta;
    writeIndexMap(indexMap);

    const state = readSchedulerState();
    state.lastFingerprintByBranch = {
      ...(state.lastFingerprintByBranch || {}),
      [streamedMeta.branchId]: fingerprint,
    };
    writeSchedulerState(state);

    options.onProgress?.({ stage: 'تکمیل شد', percent: 100 });
    return { created: true, backup: meta };
  } catch (err) {
    try {
      gzip.destroy();
      outStream.destroy();
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function listServerBackupsOnDisk(branchId?: string): ServerBackupMetaEntry[] {
  ensureBackupsDir();
  const files = fs
    .readdirSync(BACKUPS_DIR)
    .filter((f) => (f.endsWith('.json') || f.endsWith('.json.gz')) && !f.startsWith('_'));

  const indexMap = readIndexMap();
  let indexDirty = false;
  const list: ServerBackupMetaEntry[] = [];

  for (const filename of files) {
    const filePath = path.join(BACKUPS_DIR, filename);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }

    let entry = indexMap[filename];
    if (!entry) {
      entry = {
        filename,
        kind: inferBackupKindFromFilename(filename),
        branchId: inferBranchIdFromFilename(filename),
        branchName: inferBranchIdFromFilename(filename),
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
        createdBy: filename.includes('_0600_') || filename.includes('_2359_') || filename.includes('_30m_') ? 'system_auto' : 'admin',
        compressed: filename.endsWith('.gz'),
      };
      indexMap[filename] = entry;
      indexDirty = true;
    } else if (entry.sizeBytes !== stat.size) {
      entry.sizeBytes = stat.size;
      indexDirty = true;
    }

    if (!branchId || branchId === 'all' || entry.branchId === branchId) {
      list.push(entry);
    }
  }

  // Clean orphaned index entries
  const fileSet = new Set(files);
  for (const key of Object.keys(indexMap)) {
    if (!fileSet.has(key)) {
      delete indexMap[key];
      indexDirty = true;
    }
  }
  if (indexDirty) writeIndexMap(indexMap);

  return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export async function restoreServerBackupFromDisk(options: {
  filename: string;
  actor: AuthUserLike;
  ipAddress?: string;
  branchId?: string;
  onProgress?: (progress: { stage: string; percent: number; detail?: string }) => void;
}): Promise<{
  ok: boolean;
  safetyBackupFilename?: string;
  tablesRestored: number;
  rowsRestored: number;
  message: string;
}> {
  if (!isPostgresModeActive()) {
    throw new Error('بازیابی روی سرور نیازمند فعال بودن حالت PostgreSQL است.');
  }

  const safeName = path.basename(options.filename || '');
  const filePath = path.join(BACKUPS_DIR, safeName);
  if (!safeName || !fs.existsSync(filePath)) {
    throw new Error('فایل پشتیبان مورد نظر روی سرور یافت نشد.');
  }

  const indexEntry = readIndexMap()[safeName];
  const requestedBranchId = (options.branchId || '').trim();
  const knownBackupBranchId = (indexEntry?.branchId || inferBranchIdFromFilename(safeName) || '').trim();
  if (requestedBranchId && knownBackupBranchId && requestedBranchId !== knownBackupBranchId) {
    throw new Error(
      `عدم تطابق شعبه: این نسخه پشتیبان متعلق به شعبه «${indexEntry?.branchName || knownBackupBranchId}» است و نمی‌توان آن را روی شعبه فعال «${requestedBranchId}» بازیابی کرد. لطفاً ابتدا به شعبه مربوطه تغییر وضعیت دهید.`
    );
  }
  const initialBranchId = (requestedBranchId || knownBackupBranchId || DEFAULT_BRANCH_ID).trim();

  // 1) Automatic pre-restore safety snapshot FIRST
  options.onProgress?.({ stage: 'تهیه نسخه ایمنی خودکار پیش از بازیابی', percent: 10, detail: safeName });
  let safetyFilename: string | undefined;
  try {
    const safety = await createServerBackupOnDisk({
      actor: options.actor,
      ipAddress: options.ipAddress,
      branchId: initialBranchId,
      kind: 'pre_restore',
      includeRawSyncTables: false,
      note: `بکاپ ایمنی خودکار پیش از بازیابی ${safeName}`,
    });
    safetyFilename = safety.backup?.filename;
  } catch (safetyErr: any) {
    console.warn('[ServerBackup] Pre-restore safety snapshot warning:', safetyErr?.message || safetyErr);
  }

  const tmpDir = path.join(BACKUPS_DIR, `_restore_tmp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`);

  try {
    // 2) Constant-memory streaming split of .json / .json.gz backup into per-collection JSON & per-table NDJSON files
    //    (skips legacy excluded tables like app_collection_records at token level with O(1) RAM)
    options.onProgress?.({
      stage: 'بازگشایی و تفکیک جریانی فایل پشتیبان',
      percent: 18,
      detail: safeName,
    });

    const split = await streamSplitBackupFile({
      filePath,
      tmpDir,
      excludedTables: SYSTEM_EXCLUDED_TABLES,
      onProgress: ({ bytesRead, totalBytes, label }) => {
        const ratio = totalBytes > 0 ? Math.min(1, bytesRead / totalBytes) : 0;
        options.onProgress?.({
          stage: 'بازگشایی و تفکیک جریانی فایل پشتیبان',
          percent: 18 + Math.round(ratio * 24),
          detail: label ? `${label} (${Math.round(ratio * 100)}%)` : safeName,
        });
      },
    });

    if (split.collections.length === 0) {
      throw new Error('محتوای دیتابیس داخل فایل پشتیبان یافت نشد یا خالی است.');
    }

    // Always verify stream SHA-256 checksum when index metadata supplies one
    if (indexEntry?.sha256 && indexEntry.sha256 !== split.sha256) {
      throw new Error('امضای سلامت فایل پشتیبان (SHA-256) معتبر نیست. فایل ممکن است آسیب دیده باشد.');
    }

    const headerBranchId = (split.header.branchId || '').trim();
    if (requestedBranchId && headerBranchId && requestedBranchId !== headerBranchId) {
      throw new Error(
        `عدم تطابق شعبه داخل فایل پشتیبان: این فایل متعلق به شعبه «${split.header.branchName || headerBranchId}» است و نمی‌توان آن را روی شعبه «${requestedBranchId}» بازیابی کرد.`
      );
    }
    const targetBranchId = (requestedBranchId || headerBranchId || DEFAULT_BRANCH_ID).trim();

    // 3) Restore JSON collections (+ users/roles) ONE FILE AT A TIME inside a single PG transaction
    options.onProgress?.({ stage: 'بازیابی کالکشن‌های اصلی ERP', percent: 44 });
    await importStreamedCollectionsToPg(
      options.actor,
      split.collections,
      `بازیابی سرور: ${safeName}`,
      options.ipAddress,
      targetBranchId,
      ({ index, total, key }) => {
        options.onProgress?.({
          stage: 'بازیابی کالکشن‌های اصلی ERP',
          percent: 44 + Math.round((index / Math.max(1, total)) * 16),
          detail: `${key} (${index}/${total})`,
        });
      }
    );

    // 4) Restore relational PostgreSQL tables via line-by-line NDJSON streaming in 250-row batches
    let tablesRestored = 0;
    let rowsRestored = 0;
    if (split.tables.length > 0) {
      const branchPool = await getPgPoolAsync(targetBranchId);
      if (branchPool) {
        const relRes = await restoreBranchRelationalTablesFromDisk(
          branchPool,
          split.tables,
          options.onProgress
        );
        tablesRestored = relRes.tablesRestored;
        rowsRestored = relRes.rowsRestored;
      }
    }

    // Refresh branch fingerprint so 30m scheduler starts cleanly after restore
    options.onProgress?.({ stage: 'بروزرسانی وضعیت شعبه و پایان بازیابی', percent: 96 });
    try {
      const branchPool = await getPgPoolAsync(targetBranchId);
      if (branchPool) {
        const fp = await computeBranchChangeFingerprint(branchPool);
        const state = readSchedulerState();
        state.lastFingerprintByBranch = {
          ...(state.lastFingerprintByBranch || {}),
          [targetBranchId]: fp,
        };
        writeSchedulerState(state);
      }
    } catch {
      // non-fatal
    }

    options.onProgress?.({ stage: 'تکمیل شد', percent: 100 });
    return {
      ok: true,
      safetyBackupFilename: safetyFilename,
      tablesRestored,
      rowsRestored,
      message:
        tablesRestored > 0
          ? `دیتابیس با موفقیت از ${safeName} بازیابی شد (${tablesRestored} جدول رابطه‌ای و ${rowsRestored} رکورد بازیابی گردید).`
          : `دیتابیس با موفقیت از ${safeName} بازیابی شد.`,
    };
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function startServerBackupJob(options: {
  actor: AuthUserLike;
  ipAddress?: string;
  branchId?: string;
  kind: ServerBackupKind;
  note?: string;
  onlyIfChanged?: boolean;
  includeRawSyncTables?: boolean;
}): ServerBackupJobStatus {
  pruneOldJobs();
  const branchId = (options.branchId || DEFAULT_BRANCH_ID).trim();
  const jobId = `bkp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const job: PersistedServerBackupJob = {
    jobId,
    type: 'backup',
    status: 'running',
    branchId,
    stage: 'آماده‌سازی پشتیبان‌گیری...',
    percent: 2,
    startedAt: new Date().toISOString(),
    workerPid: process.pid,
  };
  activeJobs.set(jobId, job);
  persistJobToDisk(job);

  setImmediate(async () => {
    try {
      const res = await createServerBackupOnDisk({
        ...options,
        branchId,
        onProgress: (p) => {
          job.stage = p.stage;
          job.percent = p.percent;
          job.detail = p.detail;
          persistJobToDisk(job);
        },
      });
      job.status = 'completed';
      job.percent = 100;
      job.finishedAt = new Date().toISOString();
      job.result = res.skipped
        ? {
            ok: true,
            skipped: true,
            message: res.reason || 'تغییر جدیدی نسبت به آخرین بکاپ وجود ندارد.',
          }
        : {
            ok: true,
            message: options.includeRawSyncTables
              ? 'نسخه پشتیبان جامع (شامل داده‌های خام سپیدار و سامان) با موفقیت روی سرور ذخیره شد.'
              : 'نسخه پشتیبان جامع ERP (کالکشن‌ها + جداول حسابداری، انبار، فروش و تطبیق‌ها) با موفقیت روی سرور ذخیره شد.',
            backup: res.backup,
          };
      persistJobToDisk(job);
    } catch (err: any) {
      job.status = 'failed';
      job.finishedAt = new Date().toISOString();
      job.error = err?.message || 'خطا در ایجاد پشتیبان روی سرور';
      persistJobToDisk(job);
      console.error('[ServerBackupJob] Failed:', err);
    }
  });

  return job;
}

export function startServerRestoreJob(options: {
  filename: string;
  actor: AuthUserLike;
  ipAddress?: string;
  branchId?: string;
  onCompleted?: () => void;
}): ServerBackupJobStatus {
  pruneOldJobs();
  const branchId = (options.branchId || DEFAULT_BRANCH_ID).trim();
  const jobId = `rst_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const job: PersistedServerBackupJob = {
    jobId,
    type: 'restore',
    status: 'running',
    branchId,
    stage: 'شروع فرآیند بازیابی...',
    percent: 2,
    startedAt: new Date().toISOString(),
    workerPid: process.pid,
  };
  activeJobs.set(jobId, job);
  persistJobToDisk(job);

  setImmediate(async () => {
    try {
      const res = await restoreServerBackupFromDisk({
        filename: options.filename,
        actor: options.actor,
        ipAddress: options.ipAddress,
        branchId,
        onProgress: (p) => {
          job.stage = p.stage;
          job.percent = p.percent;
          job.detail = p.detail;
          persistJobToDisk(job);
        },
      });
      job.status = 'completed';
      job.percent = 100;
      job.finishedAt = new Date().toISOString();
      job.result = {
        ok: true,
        message: res.message,
        safetyBackupFilename: res.safetyBackupFilename,
        tablesRestored: res.tablesRestored,
        rowsRestored: res.rowsRestored,
      };
      persistJobToDisk(job);
      try {
        options.onCompleted?.();
      } catch {
        // non-fatal
      }
    } catch (err: any) {
      job.status = 'failed';
      job.finishedAt = new Date().toISOString();
      job.error = err?.message || 'خطا در بازیابی پشتیبان سرور';
      persistJobToDisk(job);
      console.error('[ServerRestoreJob] Failed:', err);
    }
  });

  return job;
}

export async function saveUploadedBackupToServer(options: {
  rawBuffer: Buffer;
  originalFilename: string;
  actor: AuthUserLike;
  branchId?: string;
}): Promise<ServerBackupMetaEntry> {
  ensureBackupsDir();
  const isGz = options.originalFilename.toLowerCase().endsWith('.gz');
  const rawBuf = isGz ? await gunzipAsync(options.rawBuffer) : options.rawBuffer;
  const rawText = rawBuf.toString('utf-8');

  // Validate before saving to disk
  const parsed = parseServerBackupEnvelope(rawText);
  const now = new Date();
  const tehran = getTehranClockParts(now);
  const branchId = (options.branchId || parsed.branchId || DEFAULT_BRANCH_ID).trim();
  const safeBranchSlug = branchId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `Gatan_Backup_uploaded__br_${safeBranchSlug}__${tehran.dateStr}_${tehran.timeStr}.json.gz`;
  const filePath = path.join(BACKUPS_DIR, filename);

  const gzBuf = isGz ? options.rawBuffer : await gzipAsync(rawBuf, 4);
  await fs.promises.writeFile(filePath, gzBuf);

  const meta: ServerBackupMetaEntry = {
    filename,
    kind: 'uploaded',
    branchId,
    branchName: parsed.branchName || branchId,
    sizeBytes: gzBuf.length,
    createdAt: now.toISOString(),
    createdBy: options.actor.username || 'admin',
    compressed: true,
    note: `آپلود دستی از فایل ${path.basename(options.originalFilename || 'backup')}`,
    stats: {
      collectionsCount: Object.keys(parsed.database || {}).length,
      relationalTablesCount: parsed.relationalTables ? Object.keys(parsed.relationalTables).length : 0,
      relationalRowsCount: parsed.relationalTables
        ? Object.values(parsed.relationalTables).reduce((s, r) => s + (Array.isArray(r) ? r.length : 0), 0)
        : 0,
    },
  };

  const indexMap = readIndexMap();
  indexMap[filename] = meta;
  writeIndexMap(indexMap);
  return meta;
}

export function deleteServerBackupFromDisk(filename: string): boolean {
  const safeName = path.basename(filename || '');
  if (!safeName || safeName.startsWith('_')) return false;
  const filePath = path.join(BACKUPS_DIR, safeName);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
  const indexMap = readIndexMap();
  if (indexMap[safeName]) {
    delete indexMap[safeName];
    writeIndexMap(indexMap);
  }
  return true;
}

export function resolveServerBackupDownloadPath(filename: string): string | null {
  const safeName = path.basename(filename || '');
  if (!safeName || safeName.startsWith('_')) return null;
  const filePath = path.join(BACKUPS_DIR, safeName);
  return fs.existsSync(filePath) ? filePath : null;
}

export function pruneExpiredServerBackups(configOverride?: ServerBackupScheduleConfig): number {
  const state = readSchedulerState();
  const cfg = configOverride || state.config;
  const nowMs = Date.now();
  const maxAge30mMs = Math.max(1, cfg.retention30mDays) * 24 * 60 * 60 * 1000;
  const maxAgeDailyMs = Math.max(1, cfg.retentionDailyDays) * 24 * 60 * 60 * 1000;
  const maxAgePreRestoreMs = Math.max(1, cfg.retentionDailyDays) * 24 * 60 * 60 * 1000;

  const all = listServerBackupsOnDisk('all');
  let removed = 0;

  // Keep up to 3 latest pre_restore files as emergency rollback insurance
  const preRestoreFiles = all.filter((b) => b.kind === 'pre_restore');
  const keepPreRestore = new Set(preRestoreFiles.slice(0, 3).map((b) => b.filename));

  for (const item of all) {
    const ageMs = nowMs - new Date(item.createdAt).getTime();
    if (!Number.isFinite(ageMs) || ageMs < 0) continue;

    if (item.kind === 'incremental_30m' && ageMs > maxAge30mMs) {
      if (deleteServerBackupFromDisk(item.filename)) removed++;
    } else if ((item.kind === 'scheduled_0600' || item.kind === 'scheduled_2359') && ageMs > maxAgeDailyMs) {
      if (deleteServerBackupFromDisk(item.filename)) removed++;
    } else if (item.kind === 'pre_restore' && ageMs > maxAgePreRestoreMs && !keepPreRestore.has(item.filename)) {
      if (deleteServerBackupFromDisk(item.filename)) removed++;
    }
  }

  return removed;
}

export function getServerBackupSchedulerStatus(): ServerBackupSchedulerStatus {
  const state = readSchedulerState();
  const all = listServerBackupsOnDisk('all');
  return {
    config: state.config,
    tehranNow: getTehranClockParts().fullLabel,
    lastRun0600: state.lastRun0600 ?? null,
    lastRun2359: state.lastRun2359 ?? null,
    lastRun30m: state.lastRun30m ?? null,
    last30mResult: state.last30mResult ?? null,
    totalFilesCount: all.length,
    totalSizeBytes: all.reduce((s, b) => s + (b.sizeBytes || 0), 0),
    postgresActive: isPostgresModeActive(),
  };
}

export function updateServerBackupScheduleConfig(
  patch: Partial<ServerBackupScheduleConfig>
): ServerBackupScheduleConfig {
  const state = readSchedulerState();
  const next: ServerBackupScheduleConfig = {
    enabled0600: typeof patch.enabled0600 === 'boolean' ? patch.enabled0600 : state.config.enabled0600,
    enabled2359: typeof patch.enabled2359 === 'boolean' ? patch.enabled2359 : state.config.enabled2359,
    enabled30mOnChange:
      typeof patch.enabled30mOnChange === 'boolean' ? patch.enabled30mOnChange : state.config.enabled30mOnChange,
    retentionDailyDays:
      patch.retentionDailyDays !== undefined
        ? Math.min(365, Math.max(1, Math.round(Number(patch.retentionDailyDays))))
        : state.config.retentionDailyDays,
    retention30mDays:
      patch.retention30mDays !== undefined
        ? Math.min(30, Math.max(1, Math.round(Number(patch.retention30mDays))))
        : state.config.retention30mDays,
    logRetentionDays:
      patch.logRetentionDays !== undefined
        ? Math.min(365, Math.max(1, Math.round(Number(patch.logRetentionDays))))
        : (state.config.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS),
    allActiveBranches:
      typeof patch.allActiveBranches === 'boolean' ? patch.allActiveBranches : state.config.allActiveBranches,
    includeRawSyncTables:
      typeof patch.includeRawSyncTables === 'boolean'
        ? patch.includeRawSyncTables
        : Boolean(state.config.includeRawSyncTables),
  };
  if (patch.retentionDailyDays !== undefined) state.retentionConfiguredByUser = true;
  if (patch.logRetentionDays !== undefined) state.logRetentionConfiguredByUser = true;
  state.config = next;
  writeSchedulerState(state);
  return next;
}

async function resolveTargetBranchIds(allActiveBranches: boolean): Promise<string[]> {
  if (!allActiveBranches) return [DEFAULT_BRANCH_ID];
  try {
    const branches = await getPublicBranchesFromPg();
    const ids = branches.filter((b) => b.isActive).map((b) => b.id);
    return ids.length > 0 ? ids : [DEFAULT_BRANCH_ID];
  } catch {
    return [DEFAULT_BRANCH_ID];
  }
}

async function runScheduledBatch(kind: 'scheduled_0600' | 'scheduled_2359' | 'incremental_30m'): Promise<void> {
  if (!isPostgresModeActive() || backupOpLock) return;
  backupOpLock = true;
  try {
    const state = readSchedulerState();
    const actor: AuthUserLike = {
      id: 'system',
      username: 'system_auto_backup',
      fullName: 'زمان‌بند خودکار سرور',
      role: 'مدیر ارشد',
      permissions: ['*'],
    };
    const branchIds = await resolveTargetBranchIds(state.config.allActiveBranches);
    let createdCount = 0;
    let skippedCount = 0;

    for (const branchId of branchIds) {
      try {
        const res = await createServerBackupOnDisk({
          actor,
          ipAddress: '127.0.0.1',
          branchId,
          kind,
          onlyIfChanged: kind === 'incremental_30m',
          includeRawSyncTables: Boolean(state.config.includeRawSyncTables),
          note:
            kind === 'scheduled_0600'
              ? 'پشتیبان‌گیری خودکار ساعت ۶:۰۰ صبح (تهران)'
              : kind === 'scheduled_2359'
                ? 'پشتیبان‌گیری خودکار ساعت ۲۳:۵۹ شب (تهران)'
                : 'پشتیبان‌گیری خودکار تغییرات ۳۰ دقیقه‌ای',
        });
        if (res.created) createdCount++;
        else if (res.skipped) skippedCount++;
      } catch (err: any) {
        console.error(`[ServerBackupScheduler] ${kind} failed for branch ${branchId}:`, err?.message || err);
      }
    }

    const pruned = pruneExpiredServerBackups(state.config);
    // Once nightly at 23:59, also prune expired operational logs/sessions/tombstones (14-day default)
    if (kind === 'scheduled_2359') {
      const logDays = state.config.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS;
      for (const branchId of branchIds) {
        await runAutomatedDailyMaintenanceCleanup(branchId, logDays);
      }
    }
    const refreshed = readSchedulerState();
    const nowIso = new Date().toISOString();
    if (kind === 'scheduled_0600') refreshed.lastRun0600 = nowIso;
    if (kind === 'scheduled_2359') refreshed.lastRun2359 = nowIso;
    if (kind === 'incremental_30m') {
      refreshed.lastRun30m = nowIso;
      refreshed.last30mResult =
        createdCount > 0
          ? `${createdCount} بکاپ جدید ایجاد شد`
          : `بدون تغییر جدید (${skippedCount} شعبه بررسی شد)`;
    }
    writeSchedulerState(refreshed);

    if (createdCount > 0 || pruned > 0) {
      console.log(
        `[ServerBackupScheduler] ${kind}: created=${createdCount}, skipped=${skippedCount}, pruned=${pruned}`
      );
    }
  } finally {
    backupOpLock = false;
  }
}

async function schedulerTick(): Promise<void> {
  if (!isPostgresModeActive() || backupOpLock) return;
  const state = readSchedulerState();
  const cfg = state.config;
  const tehran = getTehranClockParts();

  // 1) Daily 06:00 AM Tehran full backup (window 06:00..06:04)
  if (cfg.enabled0600 && tehran.hour === 6 && tehran.minute <= 4 && state.lastDate0600 !== tehran.dateStr) {
    state.lastDate0600 = tehran.dateStr;
    writeSchedulerState(state);
    await runScheduledBatch('scheduled_0600');
    return;
  }

  // 2) Daily 23:59 PM Tehran full backup
  if (cfg.enabled2359 && tehran.hour === 23 && tehran.minute === 59 && state.lastDate2359 !== tehran.dateStr) {
    state.lastDate2359 = tehran.dateStr;
    writeSchedulerState(state);
    await runScheduledBatch('scheduled_2359');
    return;
  }

  // 3) Every 30 minutes change-triggered backup (minute 00 or 30; skips if no changes; keeps 3 days)
  if (cfg.enabled30mOnChange && (tehran.minute === 0 || tehran.minute === 30)) {
    const slotKey = `${tehran.dateStr}_${String(tehran.hour).padStart(2, '0')}-${String(tehran.minute).padStart(2, '0')}`;
    if (state.lastSlot30m !== slotKey) {
      state.lastSlot30m = slotKey;
      writeSchedulerState(state);
      await runScheduledBatch('incremental_30m');
    }
  }
}

export function startServerBackupSchedulers(): void {
  ensureBackupsDir();
  if (schedulerTimer) return;
  // Prune any expired files shortly after server boot, then tick every 30s for precise 06:00 / 23:59 / 30m triggers
  setTimeout(() => {
    try {
      pruneExpiredServerBackups();
    } catch {
      // ignore
    }
  }, 10000);

  schedulerTimer = setInterval(() => {
    void schedulerTick();
  }, 30 * 1000);
}
