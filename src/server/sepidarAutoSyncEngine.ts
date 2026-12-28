/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automatic, Formula-Safe Sepidar POS -> Operational ERP Synchronization Engine
 *
 * HARD GUARANTEES:
 * 1. NEVER creates `stockMovements` or `accountingVouchers` (strictly operational sync only).
 * 2. NEVER mutates `accountId`, `id`, `unit`, `isWip`, `productSupplyType`, `cogsPrice`,
 *    or `productFormulas` on matched existing ERP products (preserves BOM / COGS integrity
 *    even when Sepidar codes have leading zeros like `0102` vs ERP `102`).
 * 3. Stamps every created or synced ERP record with `sourceSystem: 'sepidar'`,
 *    `sourceLabel: 'سپیدار'`, `sepidarSourceId`, and `sepidarSourceCode`.
 * 4. Skips customers/parties with zero balance AND zero turnover in the active period
 *    (when `onlyActiveOrNonZeroBalanceCustomers` is enabled), keeping them in staging and
 *    auto-importing them immediately when their first document arrives.
 * 5. Converts multi-channel Sepidar POS.Receipts 1-to-1 into composite `TreasuryReceipt`
 *    records with `paymentLines` (cash + POS terminals + bank transfers + cheque).
 * 6. Guards against double-counting months that already have non-Sepidar (Excel) sales.
 * 7. Propagates subsequent edits & cancellations idempotently via deterministic IDs.
 */

import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  getPgPoolAsync,
  loadCollectionsFromPg,
  syncCollectionsDeltaToPg,
  type PgUserPublic,
} from './pgDb.ts';
import { broadcastBranchUpdate } from './realtimeHub.ts';
import { appendProductSalePriceHistory } from '../shared/productSalePriceHistory.ts';
import {
  DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG,
  analyzeSepidarItemPayload,
  extractJalaliDateInfo,
  extractReceiptChannelBreakdown,
  extractSepidarItemGroupInfo,
  extractSepidarItemSalePriceRial,
  normalizeSyncStartDate,
  resolveSepidarItemUnit,
  toRialInteger,
  type SepidarAutoSyncConfig,
  type SepidarAutoSyncEntityStats,
  type SepidarAutoSyncRunResult,
  type SepidarEntityType,
  type SepidarMappedStatusMeaning,
} from '../shared/sepidarPos.ts';
import { derivePrimaryPaymentMethod } from '../shared/treasuryReceipt.ts';
import type { PosInvoiceLine } from '../shared/erpOperations.ts';
import {
  extractSepidarReceiptSaleRefCandidates,
  rebuildSalesProjectionsFromPosInvoices,
  reconcileSepidarPosInvoiceReceiptLinks,
  upsertExternalPosInvoicesBulk,
  type UpsertExternalPosInvoiceInput,
} from './erpOperationsRepo.ts';
import {
  allocateFormattedDocumentNumber,
  allocateFormattedDocumentNumbersBatch,
} from './erpSuiteRepo.ts';
import type {
  BankAccount,
  CashDrawer,
  CounterpartySettlement,
  Customer,
  PosTerminal,
  Product,
  ProductCategory,
  ProductSale,
  PurchaseInvoice,
  SalesTransaction,
  Supplier,
  TreasuryPayment,
  TreasuryReceipt,
  TreasuryReceiptPaymentLine,
} from '../types.ts';

const AUTO_SYNC_SETTINGS_DDL = `
CREATE TABLE IF NOT EXISTS sepidar_auto_sync_settings (
  branch_id TEXT PRIMARY KEY,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS sepidar_auto_sync_jobs (
  branch_id TEXT PRIMARY KEY,
  job_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const AUTO_SYNC_STAGING_INDEX_DDLS = [
  `CREATE INDEX IF NOT EXISTS idx_sepidar_staging_branch_type_jalali
     ON sepidar_staging_records (branch_id, entity_type, jalali_date, id)`,
  `CREATE INDEX IF NOT EXISTS idx_sepidar_staging_branch_pending
     ON sepidar_staging_records (branch_id, entity_type, jalali_date, id)
     WHERE match_status <> 'transferred'`,
  `CREATE INDEX IF NOT EXISTS idx_sepidar_staging_sale_party_phone
     ON sepidar_staging_records (branch_id, jalali_date)
     WHERE entity_type = 'sale_invoice' AND COALESCE(payload_json->>'PartyPhone', '') <> ''`,
];

const SEPIDAR_PROCESS_INSTANCE_ID = `pid_${process.pid}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
const ensuredSettingsBranches = new Set<string>();
const activeAutoSyncLocks = new Set<string>();
const ingestDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingIngestResyncBranches = new Set<string>();
const lastJobPersistMsByBranch = new Map<string, number>();
const INGEST_DEBOUNCE_MS = 5_000;
const JOB_PERSIST_THROTTLE_MS = 2_000;

/** Yields control back to the Node.js event loop so concurrent HTTP requests never stall or 504. */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export interface SepidarAutoSyncJobState {
  jobId: string;
  branchId: string;
  mode?: 'ingest_hook' | 'manual_incremental' | 'manual_full';
  status: 'idle' | 'running' | 'completed' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  heartbeatAt?: string | null;
  processInstanceId?: string;
  progressLabel: string;
  result: SepidarAutoSyncRunResult | null;
  error: string | null;
}

const branchAutoSyncJobs = new Map<string, SepidarAutoSyncJobState>();

async function persistAutoSyncJobState(
  branchId: string,
  job: SepidarAutoSyncJobState,
  force = false
): Promise<void> {
  const now = Date.now();
  const last = lastJobPersistMsByBranch.get(branchId) || 0;
  if (!force && now - last < JOB_PERSIST_THROTTLE_MS) return;
  lastJobPersistMsByBranch.set(branchId, now);
  try {
    const pool = await getPgPoolAsync(branchId);
    if (!pool) return;
    await ensureAutoSyncSettingsTable(pool, branchId);
    await pool.query(
      `INSERT INTO sepidar_auto_sync_jobs (branch_id, job_json, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (branch_id) DO UPDATE SET
         job_json = EXCLUDED.job_json,
         updated_at = NOW()`,
      [branchId, JSON.stringify(job)]
    );
  } catch {
    // Non-fatal: in-memory state remains authoritative for this process
  }
}

/**
 * Coalesces rapid Sepidar Windows Agent ingest batches into a single lightweight
 * incremental auto-sync pass after 5 seconds of quiet time.
 * If an auto-sync is already running for the branch, marks it for one follow-up pass.
 */
export function scheduleSepidarAutoSyncAfterIngest(branchId: string): void {
  if (!branchId) return;
  if (activeAutoSyncLocks.has(branchId)) {
    pendingIngestResyncBranches.add(branchId);
    return;
  }
  const existingTimer = ingestDebounceTimers.get(branchId);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }
  const timer = setTimeout(() => {
    ingestDebounceTimers.delete(branchId);
    if (activeAutoSyncLocks.has(branchId)) {
      pendingIngestResyncBranches.add(branchId);
      return;
    }
    const nowIso = new Date().toISOString();
    const bgJob: SepidarAutoSyncJobState = {
      jobId: `sync_ingest_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      branchId,
      mode: 'ingest_hook',
      status: 'running',
      startedAt: nowIso,
      finishedAt: null,
      heartbeatAt: nowIso,
      processInstanceId: SEPIDAR_PROCESS_INSTANCE_ID,
      progressLabel: 'همگام‌سازی خودکار پس‌زمینه پس از دریافت داده سپیدار...',
      result: null,
      error: null,
    };
    branchAutoSyncJobs.set(branchId, bgJob);
    void persistAutoSyncJobState(branchId, bgJob, true);

    void runSepidarAutoSyncForBranch({
      branchId,
      mode: 'ingest_hook',
      onProgress: (label) => {
        const cur = branchAutoSyncJobs.get(branchId);
        if (cur && cur.jobId === bgJob.jobId && cur.status === 'running') {
          cur.progressLabel = label;
          cur.heartbeatAt = new Date().toISOString();
          void persistAutoSyncJobState(branchId, cur, false);
        }
      },
    })
      .then((result) => {
        const doneJob: SepidarAutoSyncJobState = {
          ...bgJob,
          status: 'completed',
          finishedAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
          progressLabel: result.message || 'همگام‌سازی خودکار پس‌زمینه تکمیل شد.',
          result,
          error: null,
        };
        branchAutoSyncJobs.set(branchId, doneJob);
        void persistAutoSyncJobState(branchId, doneJob, true);
      })
      .catch((err) => {
        console.warn('[SepidarAutoSync] Background ingest_hook warning:', err?.message || err);
        const failJob: SepidarAutoSyncJobState = {
          ...bgJob,
          status: 'failed',
          finishedAt: new Date().toISOString(),
          heartbeatAt: new Date().toISOString(),
          progressLabel: 'خطا در همگام‌سازی خودکار پس‌زمینه',
          result: null,
          error: err?.message || 'خطا در همگام‌سازی خودکار سپیدار',
        };
        branchAutoSyncJobs.set(branchId, failJob);
        void persistAutoSyncJobState(branchId, failJob, true);
      });
  }, INGEST_DEBOUNCE_MS);
  if (typeof (timer as any).unref === 'function') {
    (timer as any).unref();
  }
  ingestDebounceTimers.set(branchId, timer);
}

export async function getSepidarAutoSyncJobStatus(branchId: string): Promise<SepidarAutoSyncJobState> {
  const existing = branchAutoSyncJobs.get(branchId);
  if (existing) return existing;

  // Fallback to PostgreSQL persisted state (survives server restarts & multi-worker polls)
  try {
    const pool = await getPgPoolAsync(branchId);
    if (pool) {
      await ensureAutoSyncSettingsTable(pool, branchId);
      const res = await pool.query(
        `SELECT job_json, updated_at FROM sepidar_auto_sync_jobs WHERE branch_id = $1 LIMIT 1`,
        [branchId]
      );
      if (res.rows.length > 0 && res.rows[0].job_json && typeof res.rows[0].job_json === 'object') {
        const persisted = res.rows[0].job_json as SepidarAutoSyncJobState;
        const updatedMs =
          res.rows[0].updated_at instanceof Date
            ? res.rows[0].updated_at.getTime()
            : Date.parse(String(res.rows[0].updated_at || '')) || 0;
        const ageMs = Date.now() - updatedMs;

        if (
          persisted.status === 'running' &&
          !activeAutoSyncLocks.has(branchId) &&
          persisted.processInstanceId !== SEPIDAR_PROCESS_INSTANCE_ID &&
          ageMs > 15_000
        ) {
          const recovered: SepidarAutoSyncJobState = {
            ...persisted,
            status: 'failed',
            finishedAt: new Date().toISOString(),
            progressLabel: 'فرآیند سرور در میانه همگام‌سازی ری‌استارت شد.',
            error: 'فرآیند سرور در میانه همگام‌سازی خودکار ری‌استارت شد. لطفاً مجدداً تلاش کنید.',
          };
          branchAutoSyncJobs.set(branchId, recovered);
          void persistAutoSyncJobState(branchId, recovered, true);
          return recovered;
        }
        if (persisted.status === 'completed' || persisted.status === 'failed') {
          branchAutoSyncJobs.set(branchId, persisted);
        }
        return persisted;
      }
    }
  } catch {
    // Non-fatal fallback to lock/idle status
  }

  return {
    jobId: '',
    branchId,
    status: activeAutoSyncLocks.has(branchId) ? 'running' : 'idle',
    startedAt: null,
    finishedAt: null,
    progressLabel: activeAutoSyncLocks.has(branchId) ? 'همگام‌سازی خودکار در حال اجراست...' : '',
    result: null,
    error: null,
  };
}

export function startSepidarAutoSyncJob(params: {
  branchId: string;
  actor: PgUserPublic;
  ipAddress?: string;
  fullResync?: boolean;
  onComplete?: (result: SepidarAutoSyncRunResult) => Promise<void> | void;
}): { started: boolean; job: SepidarAutoSyncJobState } {
  const { branchId, actor, ipAddress, onComplete } = params;
  const runMode: 'manual_incremental' | 'manual_full' = params.fullResync ? 'manual_full' : 'manual_incremental';
  const current = branchAutoSyncJobs.get(branchId);
  if ((current && current.status === 'running') || activeAutoSyncLocks.has(branchId)) {
    if (current && current.status === 'running') {
      return { started: false, job: current };
    }
    const attachedJob: SepidarAutoSyncJobState = {
      jobId: `sync_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      branchId,
      mode: runMode,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      heartbeatAt: new Date().toISOString(),
      processInstanceId: SEPIDAR_PROCESS_INSTANCE_ID,
      progressLabel: 'همگام‌سازی خودکار هم‌اکنون در حال اجراست...',
      result: null,
      error: null,
    };
    branchAutoSyncJobs.set(branchId, attachedJob);
    void persistAutoSyncJobState(branchId, attachedJob, true);
    return { started: false, job: attachedJob };
  }

  const nowIso = new Date().toISOString();
  const job: SepidarAutoSyncJobState = {
    jobId: `sync_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    branchId,
    mode: runMode,
    status: 'running',
    startedAt: nowIso,
    finishedAt: null,
    heartbeatAt: nowIso,
    processInstanceId: SEPIDAR_PROCESS_INSTANCE_ID,
    progressLabel:
      runMode === 'manual_full'
        ? 'در حال آماده‌سازی بازهمگام‌سازی کامل دوره فعال...'
        : 'در حال بررسی رکوردهای جدید و تغییریافته دوره فعال...',
    result: null,
    error: null,
  };
  branchAutoSyncJobs.set(branchId, job);
  void persistAutoSyncJobState(branchId, job, true);

  void (async () => {
    try {
      const result = await runSepidarAutoSyncForBranch({
        branchId,
        actor,
        mode: runMode,
        ipAddress,
        onProgress: (label) => {
          const j = branchAutoSyncJobs.get(branchId);
          if (j && j.jobId === job.jobId && j.status === 'running') {
            j.progressLabel = label;
            j.heartbeatAt = new Date().toISOString();
            void persistAutoSyncJobState(branchId, j, false);
          }
        },
      });
      const finishedJob: SepidarAutoSyncJobState = {
        ...job,
        status: 'completed',
        finishedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
        progressLabel: result.message || 'همگام‌سازی خودکار با موفقیت تکمیل شد.',
        result,
        error: null,
      };
      branchAutoSyncJobs.set(branchId, finishedJob);
      await persistAutoSyncJobState(branchId, finishedJob, true);
      if (onComplete) {
        try {
          await onComplete(result);
        } catch (cbErr) {
          console.warn('[SepidarAutoSync] Post-complete callback warning:', (cbErr as any)?.message || cbErr);
        }
      }
    } catch (err: any) {
      const failedJob: SepidarAutoSyncJobState = {
        ...job,
        status: 'failed',
        finishedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
        progressLabel: 'خطا در اجرای همگام‌سازی خودکار',
        result: null,
        error: err?.message || 'خطا در اجرای همگام‌سازی خودکار سپیدار',
      };
      branchAutoSyncJobs.set(branchId, failedJob);
      await persistAutoSyncJobState(branchId, failedJob, true);
    }
  })();

  return { started: true, job };
}

export function extractSepidarPartyPhone(
  payload: Record<string, any> | null | undefined,
  fallbackPhone?: string | null
): string | null {
  const candidates = [payload?.PartyPhone, fallbackPhone];
  for (const raw of candidates) {
    if (raw === undefined || raw === null) continue;
    const normalized = String(raw)
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .trim();
    if (!normalized) continue;
    const digitsOnly = normalized.replace(/[^0-9]/g, '');
    if (digitsOnly.length < 4 || /^0+$/.test(digitsOnly)) continue;
    return normalized;
  }
  return null;
}

const SEPIDAR_TAG_BASE = {
  sourceSystem: 'sepidar' as const,
  sourceLabel: 'سپیدار',
};

const WEEKDAYS_FA = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه', 'شنبه'];

function emptyEntityStats(): SepidarAutoSyncEntityStats {
  return {
    created: 0,
    linked: 0,
    updated: 0,
    skipped: 0,
    needsReview: 0,
    cancelled: 0,
  };
}

export function normalizeCodeSafe(val: unknown): string {
  return String(val ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .trim()
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function stripLeadingZerosSafe(normCode: string): string {
  if (!normCode) return '';
  return normCode.replace(/^0+(?=\d)/, '');
}

export function codesMatchIgnoringLeadingZeros(a: unknown, b: unknown): boolean {
  const na = normalizeCodeSafe(a);
  const nb = normalizeCodeSafe(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const sa = stripLeadingZerosSafe(na);
  const sb = stripLeadingZerosSafe(nb);
  return Boolean(sa && sb && sa === sb);
}

export function normalizeTitleSafe(val: unknown): string {
  return String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ');
}

export function normalizeIranPhoneSafe(raw: unknown): string {
  const digits = String(raw ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0098') && digits.length >= 14) return `0${digits.slice(4)}`;
  if (digits.startsWith('98') && digits.length >= 12) return `0${digits.slice(2)}`;
  if (digits.startsWith('9') && digits.length === 10) return `0${digits}`;
  return digits;
}

function parseJalaliYmd(jalaliDate: string | null | undefined): { year: number; month: number; day: number } | null {
  const s = normalizeAsciiTimeDigits(jalaliDate);
  const m = s.match(/^(1[34]\d{2})[/-](\d{1,2})[/-](\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function normalizeAsciiTimeDigits(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

function parseClockComponents(
  raw: unknown,
  opts?: { allowStandaloneTime?: boolean }
): { hour: number; minute: number; second: number; time: string; shortTime: string; isExactMidnight: boolean } | null {
  const s = normalizeAsciiTimeDigits(raw);
  if (!s) return null;

  const pattern = opts?.allowStandaloneTime
    ? /(?:^|[T ])(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/
    : /[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/;
  const m = s.match(pattern);
  if (!m) return null;

  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = m[3] !== undefined ? Number(m[3]) : 0;
  if (
    !Number.isFinite(hour) ||
    !Number.isFinite(minute) ||
    !Number.isFinite(second) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const ss = String(second).padStart(2, '0');
  return {
    hour,
    minute,
    second,
    time: `${hh}:${mm}:${ss}`,
    shortTime: `${hh}:${mm}`,
    isExactMidnight: hour === 0 && minute === 0 && second === 0,
  };
}

/**
 * Pure helper: Extracts exact local Iran time (`HH:MM:SS` and `HH:MM`), `hour` (0..23),
 * and Persian `weekday` from a Sepidar document.
 *
 * Priority for clock time:
 *   1. Explicit time column (`Time`, `CreationTime`, `InvoiceTime`) if non-midnight
 *   2. `docDate` (`Date`) if it carries a non-midnight time component
 *   3. `creationDate` (`CreationDate`) — primary invoice registration timestamp in Sepidar POS
 *   4. `lastModDate` (`LastModificationDate` / `sourceModDate`) — fallback for older staged rows
 *   5. Default `12:00:00` / `12` only when no time source is available
 *
 * Weekday is always computed from the business `docDate` (never from `lastModDate`).
 */
export function extractSepidarDocTimeAndHour(params: {
  docDate?: unknown;
  creationDate?: unknown;
  explicitTime?: unknown;
  lastModDate?: unknown;
}): { time: string; shortTime: string; hour: number; weekday: string } {
  const candidates = [
    parseClockComponents(params.explicitTime, { allowStandaloneTime: true }),
    parseClockComponents(params.docDate, { allowStandaloneTime: false }),
    parseClockComponents(params.creationDate, { allowStandaloneTime: false }),
    parseClockComponents(params.lastModDate, { allowStandaloneTime: false }),
  ];

  const picked = candidates.find((c) => c !== null && !c.isExactMidnight) || null;

  let weekday = '';
  const dateIso = extractIsoDateOnly(params.docDate);
  if (dateIso) {
    const dt = new Date(`${dateIso}T12:00:00Z`);
    if (!Number.isNaN(dt.getTime())) {
      weekday = WEEKDAYS_FA[dt.getUTCDay()] || '';
    }
  } else {
    const rawDoc = String(params.docDate || '').trim();
    if (rawDoc) {
      const dt = new Date(rawDoc);
      if (!Number.isNaN(dt.getTime())) {
        weekday = WEEKDAYS_FA[dt.getUTCDay()] || '';
      }
    }
  }

  if (!picked) {
    return { time: '12:00:00', shortTime: '12:00', hour: 12, weekday };
  }

  return {
    time: picked.time,
    shortTime: picked.shortTime,
    hour: picked.hour,
    weekday,
  };
}

function extractIsoDateOnly(rawDate: unknown): string | null {
  const s = normalizeAsciiTimeDigits(rawDate);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  try {
    return normalizeSyncStartDate(s);
  } catch {
    return null;
  }
}

export interface EffectiveSqlDateBounds {
  minJalali: string | null;
  maxJalali: string | null;
  minIso: string | null;
  maxIso: string | null;
}

function normalizeJalaliYmdPadded(raw: string | null | undefined): string | null {
  const parsed = parseJalaliYmd(raw);
  if (!parsed) return null;
  return `${parsed.year}/${String(parsed.month).padStart(2, '0')}/${String(parsed.day).padStart(2, '0')}`;
}

/**
 * Pure helper: Computes canonical SQL filter bounds (`jalali_date` and Gregorian `doc_date`)
 * by intersecting the active fiscal period `[periodStartJalali, periodEndJalali]` with
 * `config.autoSyncStartDate` so PostgreSQL never scans historical years into Node.js RAM.
 */
export function computeEffectiveSqlDateBounds(params: {
  autoSyncStartDate?: string | null;
  periodStartJalali?: string | null;
  periodEndJalali?: string | null;
}): EffectiveSqlDateBounds {
  const pStartJ = normalizeJalaliYmdPadded(params.periodStartJalali);
  const pEndJ = normalizeJalaliYmdPadded(params.periodEndJalali);

  let startIsoFromConfig: string | null = null;
  let startJalaliFromConfig: string | null = null;
  if (params.autoSyncStartDate) {
    startIsoFromConfig = extractIsoDateOnly(params.autoSyncStartDate);
    if (startIsoFromConfig) {
      startJalaliFromConfig = normalizeJalaliYmdPadded(extractJalaliDateInfo(startIsoFromConfig).jalaliDate);
    } else {
      startJalaliFromConfig = normalizeJalaliYmdPadded(params.autoSyncStartDate);
      if (startJalaliFromConfig) {
        startIsoFromConfig = extractIsoDateOnly(startJalaliFromConfig);
      }
    }
  }

  let minJalali: string | null = pStartJ;
  if (startJalaliFromConfig) {
    minJalali = !minJalali || startJalaliFromConfig > minJalali ? startJalaliFromConfig : minJalali;
  }
  const maxJalali: string | null = pEndJ;

  const pStartIso = pStartJ ? extractIsoDateOnly(pStartJ) : null;
  const pEndIso = pEndJ ? extractIsoDateOnly(pEndJ) : null;
  let minIso: string | null = pStartIso;
  if (startIsoFromConfig) {
    minIso = !minIso || startIsoFromConfig > minIso ? startIsoFromConfig : minIso;
  }
  const maxIso: string | null = pEndIso;

  return { minJalali, maxJalali, minIso, maxIso };
}

function isDocWithinDateBounds(
  docDateRaw: unknown,
  jalaliDateRaw: string | null | undefined,
  autoSyncStartDate: string | null | undefined,
  periodStartJalali?: string,
  periodEndJalali?: string
): boolean {
  const docIso = extractIsoDateOnly(docDateRaw) || (jalaliDateRaw ? extractIsoDateOnly(jalaliDateRaw) : null);
  if (autoSyncStartDate && docIso && docIso < autoSyncStartDate) {
    return false;
  }
  const normJalali = jalaliDateRaw ? jalaliDateRaw.replace(/-/g, '/') : null;
  if (normJalali && periodStartJalali) {
    const pStart = periodStartJalali.replace(/-/g, '/');
    if (normJalali < pStart) return false;
  }
  if (normJalali && periodEndJalali) {
    const pEnd = periodEndJalali.replace(/-/g, '/');
    if (normJalali > pEnd) return false;
  }
  return true;
}

export interface StagingRowLite {
  id: string;
  entityType: SepidarEntityType;
  sourceId: string;
  sourceDbName?: string;
  agentId?: string;
  docDate: string | null;
  sourceModDate?: string | null;
  jalaliDate: string | null;
  jalaliYearMonth: string | null;
  docNumber: string | null;
  rawStateCode: string | null;
  isReturn: boolean;
  isActiveInSource: boolean | null;
  totalAmountRial: number;
  netAmountRial: number;
  payload: Record<string, any>;
  matchStatus: string;
  erpEntityType: string | null;
  erpRecordId: string | null;
}

/**
 * Pure helper: Computes the set of Sepidar Party source IDs that have
 * either a non-zero account balance/credit OR at least one active-period
 * financial document (sale, purchase, receipt, payment, or offsetting).
 */
export function computeActiveSepidarPartyIds(params: {
  parties: StagingRowLite[];
  documents: StagingRowLite[];
  statusMap: Map<string, SepidarMappedStatusMeaning>;
  autoSyncStartDate: string | null;
  periodStartJalali?: string;
  periodEndJalali?: string;
}): Set<string> {
  const activePartyIds = new Set<string>();

  // 1) Parties with non-zero reported balance / customer credit
  for (const pt of params.parties) {
    const p = pt.payload || {};
    const credit = toRialInteger(p.CustomerCredit ?? p.Balance ?? p.OpeningBalance ?? 0);
    if (credit !== 0) {
      activePartyIds.add(String(pt.sourceId));
    }
  }

  // Build invoice -> party lookup for receipts/payments missing direct PartyRef
  const salePartyById = new Map<string, string>();
  const purchasePartyById = new Map<string, string>();
  for (const d of params.documents) {
    if (d.entityType === 'sale_invoice' && d.payload?.PartyRef !== undefined && d.payload?.PartyRef !== null) {
      salePartyById.set(String(d.sourceId), String(d.payload.PartyRef).trim());
    } else if (
      d.entityType === 'purchase_invoice' &&
      d.payload?.PartyRef !== undefined &&
      d.payload?.PartyRef !== null
    ) {
      purchasePartyById.set(String(d.sourceId), String(d.payload.PartyRef).trim());
    }
  }

  // 2) Parties with turnover / documents in the active period
  for (const doc of params.documents) {
    const stateMeaning = resolveDocumentStatusMeaning(doc, params.statusMap);
    if (stateMeaning === 'cancelled' || stateMeaning === 'ignored' || stateMeaning === 'draft') {
      continue;
    }
    if (
      !isDocWithinDateBounds(
        doc.docDate,
        doc.jalaliDate,
        params.autoSyncStartDate,
        params.periodStartJalali,
        params.periodEndJalali
      )
    ) {
      continue;
    }
    const p = doc.payload || {};
    const addParty = (raw: unknown) => {
      const s = String(raw ?? '').trim();
      if (s && s !== '0' && s !== 'null' && s !== 'undefined') activePartyIds.add(s);
    };

    if (doc.entityType === 'sale_invoice' || doc.entityType === 'purchase_invoice') {
      addParty(p.PartyRef);
    } else if (doc.entityType === 'receipt' || doc.entityType === 'payment') {
      addParty(p.PartyRef);
      if (p.SaleInvoiceRef) addParty(salePartyById.get(String(p.SaleInvoiceRef).trim()));
      if (p.PurchaseInvoiceRef) addParty(purchasePartyById.get(String(p.PurchaseInvoiceRef).trim()));
      if (Array.isArray(p.Settlements)) {
        for (const st of p.Settlements) {
          addParty(st?.PartyRef);
          if (st?.SaleInvoiceRef) addParty(salePartyById.get(String(st.SaleInvoiceRef).trim()));
          if (st?.PurchaseInvoiceRef) addParty(purchasePartyById.get(String(st.PurchaseInvoiceRef).trim()));
          if (Array.isArray(st?.Items)) {
            for (const si of st.Items) {
              addParty(si?.PartyRef);
              if (si?.SaleInvoiceRef) addParty(salePartyById.get(String(si.SaleInvoiceRef).trim()));
              if (si?.PurchaseInvoiceRef) addParty(purchasePartyById.get(String(si.PurchaseInvoiceRef).trim()));
            }
          }
        }
      }
    } else if (doc.entityType === 'offsetting') {
      addParty(p.DebitPartyRef);
      addParty(p.CreditPartyRef);
    }
  }

  return activePartyIds;
}

export function resolveDocumentStatusMeaning(
  doc: Pick<StagingRowLite, 'entityType' | 'rawStateCode' | 'isReturn'>,
  statusMap: Map<string, SepidarMappedStatusMeaning>
): SepidarMappedStatusMeaning {
  const codeGroup =
    doc.entityType === 'sale_invoice'
      ? 'sale_state'
      : doc.entityType === 'purchase_invoice'
      ? 'purchase_state'
      : doc.entityType === 'receipt'
      ? 'receipt_state'
      : doc.entityType === 'payment'
      ? 'payment_state'
      : doc.entityType === 'offsetting'
      ? 'offsetting_state'
      : '';
  const raw = doc.rawStateCode !== null && doc.rawStateCode !== undefined ? String(doc.rawStateCode).trim() : '';
  if (!raw) {
    // Sepidar OffSetting often has no State column -> confirmed
    return doc.isReturn ? 'returned' : 'confirmed';
  }
  const mapped = statusMap.get(`${codeGroup}:${raw}`);
  if (mapped && mapped !== 'unmapped') return mapped;
  // Standard Sepidar defaults if status table hasn't been manually mapped yet:
  // State 1 = confirmed (or returned if IsReturn=true); State 2/3/0 may vary, treat 1 as confirmed safely.
  if (raw === '1') return doc.isReturn ? 'returned' : 'confirmed';
  if (raw === '0') return 'draft';
  if (raw === '3' || raw === '4') return 'cancelled';
  return 'unmapped';
}

/**
 * Pure helper: Formula-safe matching & sync of a single Sepidar `item` into ERP `products`.
 * NEVER mutates `accountId`, `id`, `unit`, `isWip`, `productSupplyType`, `cogsPrice`, or `productFormulas`
 * on an existing ERP product!
 */
export function syncSepidarItemFormulaSafe(params: {
  rec: StagingRowLite;
  products: Product[];
  productCategories: ProductCategory[];
  activePeriodId: string;
  config: SepidarAutoSyncConfig;
}): {
  outcome: 'created' | 'linked' | 'updated' | 'needs_review' | 'skipped';
  erpProductId: string | null;
  erpLabel: string | null;
  note: string;
  mutatedProducts: boolean;
  mutatedCategories: boolean;
} {
  const { rec, products, productCategories, activePeriodId, config } = params;
  const p = rec.payload || {};
  const itemInfo = analyzeSepidarItemPayload(p);
  const sepCode = itemInfo.code || String(p.Code || '').trim();
  const sepSalePrice = extractSepidarItemSalePriceRial(p);
  const sepBarcode = itemInfo.effectiveBarcode || '';

  const periodProducts = products.filter((x) => String(x?.periodId || '') === activePeriodId);

  // Layer 1: previously linked by erpRecordId or sepidarSourceId
  let matched: Product | undefined = undefined;
  if (rec.erpRecordId) {
    matched = periodProducts.find((x) => String(x.id) === String(rec.erpRecordId));
  }
  if (!matched) {
    matched = periodProducts.find((x) => String(x.sepidarSourceId || '') === String(rec.sourceId));
  }

  // Layer 2: Exact normalized accountId match
  if (!matched && sepCode) {
    const normSep = normalizeCodeSafe(sepCode);
    const exactMatches = periodProducts.filter((x) => normalizeCodeSafe(x.accountId) === normSep);
    if (exactMatches.length === 1) {
      matched = exactMatches[0];
    } else if (exactMatches.length > 1) {
      return {
        outcome: 'needs_review',
        erpProductId: null,
        erpLabel: null,
        note: `چند محصول در ERP دارای کد حسابداری یکسان (${sepCode}) هستند — نیازمند تطبیق دستی.`,
        mutatedProducts: false,
        mutatedCategories: false,
      };
    }
  }

  // Layer 3: Leading-zero-insensitive accountId match (e.g. Sepidar "0102" === ERP "102")
  if (!matched && sepCode) {
    const zeroMatches = periodProducts.filter((x) => codesMatchIgnoringLeadingZeros(x.accountId, sepCode));
    if (zeroMatches.length === 1) {
      matched = zeroMatches[0];
    } else if (zeroMatches.length > 1) {
      return {
        outcome: 'needs_review',
        erpProductId: null,
        erpLabel: null,
        note: `چند محصول در ERP با نادیده‌گرفتن صفر ابتدایی کد (${sepCode}) مطابقت دارند — نیازمند بررسی دستی.`,
        mutatedProducts: false,
        mutatedCategories: false,
      };
    }
  }

  // Layer 4: Unique valid barcode match
  if (!matched && sepBarcode && sepBarcode.length >= 4) {
    const normBar = normalizeCodeSafe(sepBarcode);
    const barMatches = periodProducts.filter((x) => normalizeCodeSafe(x.barcode) === normBar);
    if (barMatches.length === 1) {
      matched = barMatches[0];
    }
  }

  if (matched) {
    const idx = products.findIndex((x) => x.id === matched!.id);
    if (idx < 0) {
      return {
        outcome: 'skipped',
        erpProductId: null,
        erpLabel: null,
        note: 'محصول تطبیق‌شده در آرایه یافت نشد.',
        mutatedProducts: false,
        mutatedCategories: false,
      };
    }
    const cur = products[idx];
    const next: Product = { ...cur };
    let changed = false;

    // Stamp Sepidar tag & original code WITHOUT touching ERP `accountId`, `unit`, `isWip`, `productSupplyType`, `cogsPrice`!
    if (next.sourceSystem !== 'sepidar') {
      next.sourceSystem = 'sepidar';
      changed = true;
    }
    if (next.sourceLabel !== 'سپیدار') {
      next.sourceLabel = 'سپیدار';
      changed = true;
    }
    if (next.sepidarSourceId !== rec.sourceId) {
      next.sepidarSourceId = rec.sourceId;
      changed = true;
    }
    if (sepCode && next.sepidarSourceCode !== sepCode) {
      next.sepidarSourceCode = sepCode;
      changed = true;
    }

    // Safe commercial updates only
    if (config.updateExistingProductPrices && sepSalePrice > 0 && next.salePrice !== sepSalePrice) {
      next.salePriceHistory = appendProductSalePriceHistory({
        existingHistory: next.salePriceHistory,
        previousPrice: next.salePrice,
        newPrice: sepSalePrice,
        source: 'sepidar_sync',
        changedBy: 'همگام‌سازی خودکار سپیدار',
        note: `بروزرسانی خودکار قیمت از سپیدار (کد ${sepCode || rec.sourceId})`,
      });
      next.salePrice = sepSalePrice;
      changed = true;
    }
    if (sepBarcode && !next.barcode) {
      next.barcode = sepBarcode;
      changed = true;
    }
    if (
      config.updateExistingProductTitles &&
      !itemInfo.titleIsBarcode &&
      itemInfo.cleanTitle &&
      next.name !== itemInfo.cleanTitle
    ) {
      next.name = itemInfo.cleanTitle;
      changed = true;
    }

    if (changed) {
      products[idx] = next;
    }

    const erpLabel = `${next.name} (کد ERP: ${next.accountId || next.code})`;
    const alreadyLinked = rec.erpRecordId === next.id && rec.matchStatus === 'transferred';
    return {
      outcome: alreadyLinked ? (changed ? 'updated' : 'skipped') : changed ? 'updated' : 'linked',
      erpProductId: next.id,
      erpLabel,
      note:
        sepCode && normalizeCodeSafe(sepCode) !== normalizeCodeSafe(next.accountId)
          ? `اتصال خودکار امن (کد سپیدار ${sepCode} ↔ کد ERP ${next.accountId} بدون تغییر فرمولاسیون)`
          : `همگام‌سازی خودکار امن با محصول ERP (${erpLabel})`,
      mutatedProducts: changed,
      mutatedCategories: false,
    };
  }

  // Unmatched -> Create new ERP Final Product with Sepidar badge (never auto-published to online store)
  let mutatedCategories = false;
  const activeCats = productCategories.filter((c) => String(c.periodId || '') === activePeriodId);
  let categoryId = activeCats[0]?.id || productCategories[0]?.id || 'cat-1';
  const grpInfo = extractSepidarItemGroupInfo(p);
  if (grpInfo.groupTitle) {
    const normGrp = normalizeTitleSafe(grpInfo.groupTitle);
    const existingCat = activeCats.find((c) => normalizeTitleSafe(c.name) === normGrp);
    if (existingCat) {
      categoryId = existingCat.id;
    } else {
      const newCatId = `cat-sep-${crypto.createHash('md5').update(normGrp).digest('hex').slice(0, 8)}`;
      productCategories.push({
        id: newCatId,
        periodId: activePeriodId,
        name: grpInfo.groupTitle,
        defaultSupplyType: 'produced',
        isPurchased: false,
      });
      categoryId = newCatId;
      mutatedCategories = true;
    }
  }

  const prodName =
    itemInfo.cleanTitle ||
    (itemInfo.titleIsBarcode
      ? `کالای سپیدار ${sepCode || rec.sourceId}`
      : String(p.Title || `کالای سپیدار ${rec.sourceId}`).trim());
  const resolvedUnit = resolveSepidarItemUnit(p, 'عدد').unit;
  const newProdId = `sep-prod-${rec.sourceId}`;

  const newProduct: Product = {
    id: newProdId,
    periodId: activePeriodId,
    code: sepCode || `SEP-${rec.sourceId}`,
    accountId: sepCode || `SEP-${rec.sourceId}`,
    name: prodName,
    categoryId,
    unit: resolvedUnit,
    barcode: sepBarcode,
    packageType: 'سلفون',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: sepSalePrice,
    salePriceHistory: appendProductSalePriceHistory({
      newPrice: sepSalePrice,
      source: 'sepidar_sync',
      changedBy: 'همگام‌سازی خودکار سپیدار',
      note: `ثبت اولیه قیمت از سپیدار (کد ${sepCode || rec.sourceId})`,
      isInitialCreate: true,
    }),
    cogsPrice: 0,
    productSupplyType: 'produced',
    isPurchased: false,
    ...SEPIDAR_TAG_BASE,
    sepidarSourceId: rec.sourceId,
    sepidarSourceCode: sepCode || undefined,
  };

  products.push(newProduct);
  return {
    outcome: 'created',
    erpProductId: newProdId,
    erpLabel: `${prodName} (کد: ${newProduct.accountId})`,
    note: `ایجاد خودکار محصول جدید از سپیدار با برچسب سپیدار (${prodName})`,
    mutatedProducts: true,
    mutatedCategories,
  };
}

/**
 * Pure helper: Builds a composite 1-to-1 ERP TreasuryReceipt from a Sepidar POS.Receipt staging record.
 */
export function buildCompositeTreasuryReceiptFromSepidar(params: {
  rec: StagingRowLite;
  activePeriodId: string;
  counterpartyId?: string;
  counterpartyName: string;
  counterpartyType: 'customer' | 'supplier' | 'other';
  cashDrawerIdBySepidarId: Map<string, string>;
  posTerminalBySepidarId: Map<string, { id: string; bankAccountId?: string }>;
  bankAccountIdBySepidarId: Map<string, string>;
  fallbackCashDrawerId?: string;
  status: 'confirmed' | 'cancelled';
  existing?: TreasuryReceipt;
  allocatedReceiptNo?: string;
}): TreasuryReceipt {
  const {
    rec,
    activePeriodId,
    counterpartyId,
    counterpartyName,
    counterpartyType,
    cashDrawerIdBySepidarId,
    posTerminalBySepidarId,
    bankAccountIdBySepidarId,
    fallbackCashDrawerId,
    status,
    existing,
    allocatedReceiptNo,
  } = params;
  const p = rec.payload || {};
  const breakdown = extractReceiptChannelBreakdown(p);
  const lines: TreasuryReceiptPaymentLine[] = [];

  const resolvedCashDrawerId =
    (p.CashRef !== undefined && p.CashRef !== null
      ? cashDrawerIdBySepidarId.get(String(p.CashRef).trim())
      : undefined) || fallbackCashDrawerId;

  // 1) Cash channel
  if (breakdown.cashRial > 0) {
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-cash`,
      method: 'cash',
      amount: breakdown.cashRial,
      cashDrawerId: resolvedCashDrawerId,
    });
  }

  // 2) POS items (preserves multiple POS swipes & tracking numbers!)
  const posItems = Array.isArray(p.PosItems) ? p.PosItems : [];
  if (posItems.length > 0) {
    posItems.forEach((pi: any, idx: number) => {
      const amt = toRialInteger(pi?.Amount);
      if (amt <= 0) return;
      const posRef = pi?.POSRef !== undefined && pi?.POSRef !== null ? String(pi.POSRef).trim() : '';
      const mappedPos = posRef ? posTerminalBySepidarId.get(posRef) : undefined;
      lines.push({
        id: `sep-rcpt-${rec.sourceId}-pos-${pi?.ReceiptPOSItemID ?? idx + 1}`,
        method: 'pos',
        amount: amt,
        posTerminalId: mappedPos?.id,
        bankAccountId: mappedPos?.bankAccountId,
        posTrackingNo: pi?.TransactionNumber ? String(pi.TransactionNumber).trim() : undefined,
      });
    });
  } else if (breakdown.posCardRial > 0) {
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-pos-1`,
      method: 'pos',
      amount: breakdown.posCardRial,
    });
  }

  // 3) Bank transfer / bank receipt items
  const bankItems = Array.isArray(p.BankReceiptItems) ? p.BankReceiptItems : [];
  if (bankItems.length > 0) {
    bankItems.forEach((bi: any, idx: number) => {
      const amt = toRialInteger(bi?.Amount);
      if (amt <= 0) return;
      const bRef = bi?.BankAccountRef !== undefined && bi?.BankAccountRef !== null ? String(bi.BankAccountRef).trim() : '';
      const mappedBankId = bRef ? bankAccountIdBySepidarId.get(bRef) : undefined;
      lines.push({
        id: `sep-rcpt-${rec.sourceId}-bank-${bi?.ReceiptBankReceiptItemID ?? idx + 1}`,
        method: 'bank_transfer',
        amount: amt,
        bankAccountId: mappedBankId,
        bankTransferRef: bi?.Number ? String(bi.Number).trim() : undefined,
      });
    });
  } else if (breakdown.bankTransferRial > 0) {
    const bRef = p.BankAccountRef !== undefined && p.BankAccountRef !== null ? String(p.BankAccountRef).trim() : '';
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-bank-1`,
      method: 'bank_transfer',
      amount: breakdown.bankTransferRial,
      bankAccountId: bRef ? bankAccountIdBySepidarId.get(bRef) : undefined,
    });
  }

  // 4) Other / cheque part
  if (breakdown.otherIdentifiedRial > 0) {
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-other`,
      method: 'cheque',
      amount: breakdown.otherIdentifiedRial,
      description: 'سایر اقلام دریافت سپیدار',
    });
  }

  const netAmt = Math.max(0, toRialInteger(rec.netAmountRial || rec.totalAmountRial || 0));
  if (lines.length === 0 && netAmt > 0) {
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-fallback`,
      method: 'cash',
      amount: netAmt,
      cashDrawerId: resolvedCashDrawerId,
    });
  }

  const linesTotal = lines.reduce((s, l) => s + l.amount, 0);
  const totalAmount = linesTotal > 0 ? linesTotal : netAmt;
  const primaryMethod = derivePrimaryPaymentMethod(lines);
  const firstCash = lines.find((l) => l.method === 'cash');
  const firstPos = lines.find((l) => l.method === 'pos');
  const firstBank = lines.find((l) => l.method === 'bank_transfer' || l.method === 'pos');

  const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
  const { shortTime: time } = extractSepidarDocTimeAndHour({
    docDate: rec.docDate || p.Date,
    creationDate: p.CreationDate,
    explicitTime: p.Time ?? p.CreationTime,
    lastModDate: p.LastModificationDate || rec.sourceModDate,
  });

  return {
    ...(existing || {}),
    id: existing?.id || `sep-rcpt-${rec.sourceId}`,
    periodId: activePeriodId,
    receiptNo:
      existing?.receiptNo ||
      allocatedReceiptNo ||
      (rec.docNumber ? `SEP-RCV-${rec.docNumber}` : `SEP-RCV-${rec.sourceId}`),
    date: jalali,
    time,
    counterpartyType,
    counterpartyId,
    counterpartyName,
    paymentMethod: primaryMethod,
    paymentLines: lines,
    amount: totalAmount,
    cashDrawerId: firstCash?.cashDrawerId,
    posTerminalId: firstPos?.posTerminalId,
    posTrackingNo: firstPos?.posTrackingNo,
    bankAccountId: firstBank?.bankAccountId,
    bankTransferRef: firstBank?.bankTransferRef,
    category: 'تسویه فاکتور فروش',
    description: String(p.Description || '').trim() || `دریافت خودکار از صندوق سپیدار (شماره ${rec.docNumber || rec.sourceId})`,
    registeredBy: 'همگام‌سازی خودکار سپیدار',
    status,
    createdAt: existing?.createdAt || new Date().toISOString(),
    ...SEPIDAR_TAG_BASE,
    sepidarSourceId: rec.sourceId,
    sepidarSourceCode: rec.docNumber || rec.sourceId,
  };
}

/**
 * Pure helper: Rebuilds Sepidar-originated monthly `ProductSale` aggregates deterministically
 * from Sepidar `SalesTransaction` rows, without touching non-Sepidar (Excel/manual) ProductSale rows.
 */
export function rebuildSepidarProductSales(params: {
  existingProductSales: ProductSale[];
  salesTransactions: SalesTransaction[];
  activePeriodId: string;
}): ProductSale[] {
  const { existingProductSales, salesTransactions, activePeriodId } = params;
  // Keep all non-Sepidar records and other-period records intact
  const preserved = existingProductSales.filter(
    (ps) =>
      String(ps.periodId || '') !== activePeriodId ||
      (ps.sourceSystem !== 'sepidar' && !String(ps.id || '').startsWith('sep-ps-'))
  );

  const grouped = new Map<
    string,
    {
      year: number;
      month: number;
      productId: string;
      qtySold: number;
      discount: number;
      preDiscountAmount: number;
      netSalesAmount: number;
    }
  >();

  for (const tx of salesTransactions) {
    if (String(tx.periodId || '') !== activePeriodId) continue;
    if (tx.sourceSystem !== 'sepidar' && !String(tx.id || '').startsWith('sep-stx-')) continue;
    if (!tx.productId || !tx.year || !tx.month) continue;
    const key = `${tx.year}-${String(tx.month).padStart(2, '0')}:${tx.productId}`;
    const cur = grouped.get(key) || {
      year: tx.year,
      month: tx.month,
      productId: tx.productId,
      qtySold: 0,
      discount: 0,
      preDiscountAmount: 0,
      netSalesAmount: 0,
    };
    const qty = Number(tx.qtySold || 0);
    const disc = toRialInteger(tx.discount || 0);
    const net = toRialInteger(tx.salesAmount || 0);
    cur.qtySold = Math.round((cur.qtySold + qty) * 10000) / 10000;
    cur.discount += disc;
    cur.netSalesAmount += net;
    cur.preDiscountAmount += net + disc;
    grouped.set(key, cur);
  }

  const rebuilt: ProductSale[] = [];
  for (const [, g] of grouped.entries()) {
    if (g.qtySold === 0 && g.netSalesAmount === 0) continue;
    const ym = `${g.year}-${String(g.month).padStart(2, '0')}`;
    rebuilt.push({
      id: `sep-ps-${activePeriodId}-${ym}-${g.productId}`,
      salesPeriodId: `sp-${ym}`,
      periodId: activePeriodId,
      productId: g.productId,
      qtySold: g.qtySold,
      discount: g.discount,
      preDiscountAmount: g.preDiscountAmount,
      netSalesAmount: g.netSalesAmount,
      month: g.month,
      year: g.year,
      ...SEPIDAR_TAG_BASE,
      sepidarSourceId: `agg:${ym}:${g.productId}`,
    });
  }

  return [...preserved, ...rebuilt];
}

async function ensureAutoSyncSettingsTable(pool: Pool, branchId: string): Promise<void> {
  if (ensuredSettingsBranches.has(branchId)) return;
  await pool.query(AUTO_SYNC_SETTINGS_DDL);
  for (const idxSql of AUTO_SYNC_STAGING_INDEX_DDLS) {
    try {
      await pool.query(idxSql);
    } catch {
      // Non-fatal if sepidar_staging_records doesn't exist yet in minimal test DB
    }
  }
  ensuredSettingsBranches.add(branchId);
}

export async function getSepidarAutoSyncConfig(branchId: string): Promise<SepidarAutoSyncConfig> {
  const pool = await getPgPoolAsync(branchId);
  if (!pool) return { ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG };
  await ensureAutoSyncSettingsTable(pool, branchId);
  const res = await pool.query(
    `SELECT config_json, updated_by, updated_at
     FROM sepidar_auto_sync_settings
     WHERE branch_id = $1`,
    [branchId]
  );
  if (res.rows.length === 0) {
    return { ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG };
  }
  const row = res.rows[0];
  const raw = row.config_json && typeof row.config_json === 'object' ? row.config_json : {};
  return {
    ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG,
    ...raw,
    updatedBy: row.updated_by ? String(row.updated_by) : null,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : row.updated_at
        ? String(row.updated_at)
        : null,
  };
}

export async function saveSepidarAutoSyncConfig(params: {
  branchId: string;
  patch: Partial<SepidarAutoSyncConfig>;
  actor: PgUserPublic;
}): Promise<SepidarAutoSyncConfig> {
  const pool = await getPgPoolAsync(params.branchId);
  if (!pool) throw new Error('پایگاه داده PostgreSQL در دسترس نیست.');
  await ensureAutoSyncSettingsTable(pool, params.branchId);

  const current = await getSepidarAutoSyncConfig(params.branchId);
  let nextStartDate = current.autoSyncStartDate;
  if (params.patch.autoSyncStartDate !== undefined) {
    nextStartDate = params.patch.autoSyncStartDate
      ? normalizeSyncStartDate(params.patch.autoSyncStartDate)
      : null;
  }

  const merged: SepidarAutoSyncConfig = {
    enabled: typeof params.patch.enabled === 'boolean' ? params.patch.enabled : current.enabled,
    syncProducts: typeof params.patch.syncProducts === 'boolean' ? params.patch.syncProducts : current.syncProducts,
    updateExistingProductPrices:
      typeof params.patch.updateExistingProductPrices === 'boolean'
        ? params.patch.updateExistingProductPrices
        : current.updateExistingProductPrices,
    updateExistingProductTitles:
      typeof params.patch.updateExistingProductTitles === 'boolean'
        ? params.patch.updateExistingProductTitles
        : current.updateExistingProductTitles,
    syncCustomers:
      typeof params.patch.syncCustomers === 'boolean' ? params.patch.syncCustomers : current.syncCustomers,
    onlyActiveOrNonZeroBalanceCustomers:
      typeof params.patch.onlyActiveOrNonZeroBalanceCustomers === 'boolean'
        ? params.patch.onlyActiveOrNonZeroBalanceCustomers
        : current.onlyActiveOrNonZeroBalanceCustomers,
    syncTreasuryMasters:
      typeof params.patch.syncTreasuryMasters === 'boolean'
        ? params.patch.syncTreasuryMasters
        : current.syncTreasuryMasters,
    syncSaleInvoices:
      typeof params.patch.syncSaleInvoices === 'boolean' ? params.patch.syncSaleInvoices : current.syncSaleInvoices,
    syncReceipts: typeof params.patch.syncReceipts === 'boolean' ? params.patch.syncReceipts : current.syncReceipts,
    syncPayments: typeof params.patch.syncPayments === 'boolean' ? params.patch.syncPayments : current.syncPayments,
    syncPurchaseInvoices:
      typeof params.patch.syncPurchaseInvoices === 'boolean'
        ? params.patch.syncPurchaseInvoices
        : current.syncPurchaseInvoices,
    syncOffsettings:
      typeof params.patch.syncOffsettings === 'boolean' ? params.patch.syncOffsettings : current.syncOffsettings,
    autoSyncStartDate: nextStartDate,
    skipMonthsWithExistingNonSepidarSales:
      typeof params.patch.skipMonthsWithExistingNonSepidarSales === 'boolean'
        ? params.patch.skipMonthsWithExistingNonSepidarSales
        : current.skipMonthsWithExistingNonSepidarSales,
    updatedBy: params.actor.username,
    updatedAt: new Date().toISOString(),
  };

  await pool.query(
    `INSERT INTO sepidar_auto_sync_settings (branch_id, config_json, updated_by, updated_at)
     VALUES ($1, $2::jsonb, $3, NOW())
     ON CONFLICT (branch_id)
     DO UPDATE SET
       config_json = EXCLUDED.config_json,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [params.branchId, JSON.stringify(merged), params.actor.username]
  );

  return merged;
}

function buildSystemAutoSyncActor(username = 'sepidar-autosync'): PgUserPublic {
  return {
    id: 'system-sepidar-autosync',
    username,
    fullName: 'همگام‌سازی خودکار صندوق سپیدار',
    name: 'همگام‌سازی خودکار صندوق سپیدار',
    role: 'admin',
    permissions: ['*'],
    allowedBranches: ['*'],
    is2FA: false,
    isActive: true,
  };
}

/**
 * Main streaming, memory-bounded Sepidar Auto-Sync runner for a branch.
 * - Resolves the active fiscal period FIRST and computes SQL date bounds (including Persian-digit
 *   period dates) so historical years are NEVER scanned into Node.js RAM.
 * - Streams staging records per entity type in keyset-paginated 2,000-row batches with ZERO
 *   spread-push calls (`arr.push(...large)`), O(1) Map lookups, and periodic `setImmediate` yields:
 *   prevents `Maximum call stack size exceeded`, OOM HTTP 502, and event-loop HTTP 504 even on
 *   hundreds of thousands of records.
 * - Commits `pos_invoices`, staging status updates, and ERP collection deltas incrementally per
 *   batch so progress is persisted and live-reported smoothly.
 * - STRICTLY NEVER writes `stockMovements` or `accountingVouchers`.
 */
export async function runSepidarAutoSyncForBranch(params: {
  branchId: string;
  actor?: PgUserPublic;
  mode: 'ingest_hook' | 'manual_incremental' | 'manual_full';
  ipAddress?: string;
  onProgress?: (label: string) => void;
}): Promise<SepidarAutoSyncRunResult> {
  const { branchId, mode } = params;
  const startedAt = new Date().toISOString();
  const actor = params.actor || buildSystemAutoSyncActor();
  const incrementalOnly = mode !== 'manual_full';

  if (activeAutoSyncLocks.has(branchId)) {
    throw new Error('عملیات همگام‌سازی خودکار سپیدار برای این شعبه هم‌اکنون در حال اجرا است.');
  }
  activeAutoSyncLocks.add(branchId);

  const emptyAllStats = (): SepidarAutoSyncRunResult['stats'] => ({
    item: emptyEntityStats(),
    party: emptyEntityStats(),
    bank_account: emptyEntityStats(),
    pos: emptyEntityStats(),
    cash: emptyEntityStats(),
    sale_invoice: emptyEntityStats(),
    receipt: emptyEntityStats(),
    payment: emptyEntityStats(),
    purchase_invoice: emptyEntityStats(),
    offsetting: emptyEntityStats(),
  });

  try {
    const pool = await getPgPoolAsync(branchId);
    if (!pool) throw new Error('پایگاه داده PostgreSQL در دسترس نیست.');
    await ensureAutoSyncSettingsTable(pool, branchId);

    const config = await getSepidarAutoSyncConfig(branchId);
    if (mode === 'ingest_hook' && !config.enabled) {
      return {
        branchId,
        activePeriodId: '',
        activePeriodName: '',
        mode,
        affectsInventory: false,
        affectsAccounting: false,
        startedAt,
        finishedAt: new Date().toISOString(),
        stats: emptyAllStats(),
        skippedInactivePartiesCount: 0,
        skippedExcelOverlapMonths: [],
        touchedCollections: [],
        warnings: [],
        message: 'همگام‌سازی خودکار برای این شعبه غیرفعال است.',
      };
    }

    // 1) Resolve active fiscal period FIRST (tiny query) + status mappings
    params.onProgress?.('خواندن اطلاعات دوره مالی فعال و نگاشت وضعیت‌ها...');
    const [periodLoad, statusRes] = await Promise.all([
      loadCollectionsFromPg(actor, ['periods'], branchId),
      pool.query(
        `SELECT code_group, raw_code, mapped_meaning, is_confirmed
         FROM sepidar_status_mappings
         WHERE branch_id = $1`,
        [branchId]
      ),
    ]);

    const periods = Array.isArray(periodLoad.collections.periods) ? (periodLoad.collections.periods as any[]) : [];
    const { getUnifiedPeriodLockStatus, writePeriodAuditLog } = await import('./periodLockGuard.ts');
    const activePeriod =
      periods.find((p) => p?.isDefault && !p?.isLocked) ||
      periods.find((p) => p?.isActive !== false && !p?.isLocked) ||
      periods.find((p) => !p?.isLocked) ||
      periods.find((p) => p?.isDefault) ||
      periods.find((p) => p?.isActive) ||
      periods[0];
    const activePeriodId = String(activePeriod?.id || 'p-1');
    const activePeriodName = String(activePeriod?.name || activePeriodId);

    const lockStatus = await getUnifiedPeriodLockStatus(branchId, activePeriodId);
    if (lockStatus.locked) {
      const blockedMsg = `دوره مالی «${activePeriodName}» قفل شده است؛ همگام‌سازی خودکار سپیدار جهت جلوگیری از ورود داده به دوره بسته متوقف شد.`;
      await writePeriodAuditLog({
        branchId,
        periodId: activePeriodId,
        action: 'sepidar_autosync_blocked_locked_period',
        actor,
        collectionKey: 'sepidar_auto_sync',
        details: {
          periodName: activePeriodName,
          lockReason: lockStatus.lockReason || null,
          mode: params.mode,
        },
      });
      return {
        branchId,
        activePeriodId,
        activePeriodName,
        mode: params.mode,
        affectsInventory: false,
        affectsAccounting: false,
        startedAt,
        finishedAt: new Date().toISOString(),
        stats: emptyAllStats(),
        skippedInactivePartiesCount: 0,
        skippedExcelOverlapMonths: [],
        touchedCollections: [],
        warnings: [blockedMsg],
        message: blockedMsg,
      };
    }

    const periodStartJalali: string | undefined = activePeriod?.startDate
      ? normalizeJalaliYmdPadded(activePeriod.startDate) || String(activePeriod.startDate)
      : undefined;
    const periodEndJalali: string | undefined = activePeriod?.endDate
      ? normalizeJalaliYmdPadded(activePeriod.endDate) || String(activePeriod.endDate)
      : undefined;
    const sqlBounds = computeEffectiveSqlDateBounds({
      autoSyncStartDate: config.autoSyncStartDate,
      periodStartJalali,
      periodEndJalali,
    });

    const statusMap = new Map<string, SepidarMappedStatusMeaning>();
    for (const r of statusRes.rows) {
      if (r.is_confirmed && r.mapped_meaning) {
        statusMap.set(
          `${String(r.code_group)}:${String(r.raw_code).trim()}`,
          r.mapped_meaning as SepidarMappedStatusMeaning
        );
      }
    }

    const toIsoOrString = (val: unknown): string | null => {
      if (val === null || val === undefined) return null;
      if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
      const s = String(val).trim();
      return s || null;
    };

    const mapStagingRow = (r: any): StagingRowLite => ({
      id: String(r.id),
      entityType: r.entity_type as SepidarEntityType,
      sourceId: String(r.source_id),
      sourceDbName: r.source_db_name ? String(r.source_db_name) : 'Sepidar01',
      agentId: r.agent_id ? String(r.agent_id) : 'autosync',
      docDate: toIsoOrString(r.doc_date),
      sourceModDate: toIsoOrString(r.source_mod_date),
      jalaliDate: r.jalali_date ? String(r.jalali_date) : null,
      jalaliYearMonth: r.jalali_year_month ? String(r.jalali_year_month) : null,
      docNumber: r.doc_number ? String(r.doc_number) : null,
      rawStateCode: r.raw_state_code !== null && r.raw_state_code !== undefined ? String(r.raw_state_code) : null,
      isReturn: Boolean(r.is_return),
      isActiveInSource:
        r.is_active_in_source === null || r.is_active_in_source === undefined
          ? null
          : Boolean(r.is_active_in_source),
      totalAmountRial: Number(r.total_amount_rial || 0),
      netAmountRial: Number(r.net_amount_rial || 0),
      payload: r.payload_json && typeof r.payload_json === 'object' ? r.payload_json : {},
      matchStatus: String(r.match_status || 'new'),
      erpEntityType: r.erp_entity_type ? String(r.erp_entity_type) : null,
      erpRecordId: r.erp_record_id ? String(r.erp_record_id) : null,
    });

    const buildDocWhereClause = (entityType: SepidarEntityType): { whereSql: string; params: unknown[] } => {
      const qParams: unknown[] = [branchId, entityType];
      const conds: string[] = ['branch_id = $1', 'entity_type = $2'];
      if (incrementalOnly) {
        conds.push(`match_status <> 'transferred'`);
      }
      const jalaliBoundsConds: string[] = [`jalali_date IS NOT NULL`, `jalali_date <> ''`];
      if (sqlBounds.minJalali) {
        qParams.push(sqlBounds.minJalali);
        jalaliBoundsConds.push(`jalali_date >= $${qParams.length}`);
      }
      if (sqlBounds.maxJalali) {
        qParams.push(sqlBounds.maxJalali);
        jalaliBoundsConds.push(`jalali_date <= $${qParams.length}`);
      }
      const isoFallbackConds: string[] = [`(jalali_date IS NULL OR jalali_date = '')`];
      if (sqlBounds.minIso) {
        qParams.push(sqlBounds.minIso);
        isoFallbackConds.push(`LEFT(COALESCE(doc_date::text, ''), 10) >= $${qParams.length}`);
      }
      if (sqlBounds.maxIso) {
        qParams.push(sqlBounds.maxIso);
        isoFallbackConds.push(`LEFT(COALESCE(doc_date::text, ''), 10) <= $${qParams.length}`);
      }
      if (sqlBounds.minJalali || sqlBounds.maxJalali || sqlBounds.minIso || sqlBounds.maxIso) {
        conds.push(`((${jalaliBoundsConds.join(' AND ')}) OR (${isoFallbackConds.join(' AND ')}))`);
      }
      return { whereSql: conds.join(' AND '), params: qParams };
    };

    const forEachStagingBatch = async (
      whereSql: string,
      baseParams: unknown[],
      batchSize: number,
      handler: (batch: StagingRowLite[]) => Promise<void>
    ): Promise<number> => {
      let lastId = '';
      let total = 0;
      while (true) {
        const nextIdx = baseParams.length + 1;
        const limitIdx = baseParams.length + 2;
        const res = await pool.query(
          `SELECT id, entity_type, source_id, source_db_name, agent_id, doc_date, source_mod_date, jalali_date,
                  jalali_year_month, doc_number, raw_state_code, is_return, is_active_in_source,
                  total_amount_rial, net_amount_rial, payload_json, match_status, erp_entity_type, erp_record_id
           FROM sepidar_staging_records
           WHERE ${whereSql}
             AND id > $${nextIdx}
           ORDER BY id ASC
           LIMIT $${limitIdx}`,
          [...baseParams, lastId, batchSize]
        );
        if (res.rows.length === 0) break;
        const batch: StagingRowLite[] = new Array(res.rows.length);
        for (let i = 0; i < res.rows.length; i++) {
          batch[i] = mapStagingRow(res.rows[i]);
        }
        lastId = batch[batch.length - 1].id;
        total += batch.length;
        await handler(batch);
        await yieldToEventLoop();
        if (res.rows.length < batchSize) break;
      }
      return total;
    };

    // Quick existence pre-check in incremental mode so idle runs finish in ~15ms without loading ERP collections
    if (incrementalOnly) {
      const enabledAllTypes: SepidarEntityType[] = [];
      if (config.syncTreasuryMasters) enabledAllTypes.push('bank_account', 'cash', 'pos');
      if (config.syncProducts) enabledAllTypes.push('item');
      if (config.syncCustomers) enabledAllTypes.push('party');
      if (config.syncSaleInvoices) enabledAllTypes.push('sale_invoice');
      if (config.syncReceipts) enabledAllTypes.push('receipt');
      if (config.syncPayments) enabledAllTypes.push('payment');
      if (config.syncPurchaseInvoices) enabledAllTypes.push('purchase_invoice');
      if (config.syncOffsettings) enabledAllTypes.push('offsetting');

      if (enabledAllTypes.length === 0) {
        return {
          branchId,
          activePeriodId,
          activePeriodName,
          mode,
          affectsInventory: false,
          affectsAccounting: false,
          startedAt,
          finishedAt: new Date().toISOString(),
          stats: emptyAllStats(),
          skippedInactivePartiesCount: 0,
          skippedExcelOverlapMonths: [],
          touchedCollections: [],
          warnings: [],
          message: 'هیچ ماژولی برای همگام‌سازی خودکار فعال نشده است.',
        };
      }

      const pendingCheck = await pool.query(
        `SELECT 1 FROM sepidar_staging_records
         WHERE branch_id = $1 AND entity_type = ANY($2::text[]) AND match_status <> 'transferred'
         LIMIT 1`,
        [branchId, enabledAllTypes]
      );
      if (pendingCheck.rows.length === 0) {
        return {
          branchId,
          activePeriodId,
          activePeriodName,
          mode,
          affectsInventory: false,
          affectsAccounting: false,
          startedAt,
          finishedAt: new Date().toISOString(),
          stats: emptyAllStats(),
          skippedInactivePartiesCount: 0,
          skippedExcelOverlapMonths: [],
          touchedCollections: [],
          warnings: [],
          message: `همگام‌سازی خودکار سپیدار: هیچ رکورد جدید یا تغییریافته‌ای در دوره «${activePeriodName}» یافت نشد.`,
        };
      }
    }

    // 2) Load ERP operational collections ONCE (NEVER salesTransactions/productSales/treasuryReceipts!)
    const collectionKeysToLoad: string[] = [];
    if (config.syncTreasuryMasters || config.syncReceipts || config.syncPayments) {
      collectionKeysToLoad.push('bankAccounts', 'cashDrawers', 'posTerminals');
    }
    if (config.syncProducts || config.syncSaleInvoices || config.syncPurchaseInvoices) {
      collectionKeysToLoad.push('productCategories', 'products');
    }
    if (
      config.syncCustomers ||
      config.syncSaleInvoices ||
      config.syncReceipts ||
      config.syncPayments ||
      config.syncPurchaseInvoices ||
      config.syncOffsettings
    ) {
      collectionKeysToLoad.push('customers', 'suppliers');
    }
    if (config.syncPayments) collectionKeysToLoad.push('treasuryPayments');
    if (config.syncPurchaseInvoices) collectionKeysToLoad.push('purchaseInvoices');
    if (config.syncOffsettings) collectionKeysToLoad.push('counterpartySettlements');

    params.onProgress?.(`بارگذاری جداول عملیاتی ERP برای دوره «${activePeriodName}»...`);
    const loadedErp =
      collectionKeysToLoad.length > 0
        ? await loadCollectionsFromPg(actor, collectionKeysToLoad, branchId)
        : { collections: {} as Record<string, unknown>, versions: {} as Record<string, number> };

    const versions: Record<string, number> = { ...(loadedErp.versions || {}) };
    if (config.syncReceipts) {
      const rcptVerRes = await pool.query<{ version: string }>(
        `SELECT version::text AS version FROM app_collections WHERE collection_key = 'treasuryReceipts' LIMIT 1`
      );
      if (rcptVerRes.rows[0]?.version !== undefined) {
        versions.treasuryReceipts = Number(rcptVerRes.rows[0].version || 0);
      }
    }
    const productCategories: ProductCategory[] = Array.isArray(loadedErp.collections.productCategories)
      ? (loadedErp.collections.productCategories as ProductCategory[]).slice()
      : [];
    const products: Product[] = Array.isArray(loadedErp.collections.products)
      ? (loadedErp.collections.products as Product[]).slice()
      : [];
    const customers: Customer[] = Array.isArray(loadedErp.collections.customers)
      ? (loadedErp.collections.customers as Customer[]).slice()
      : [];
    const suppliers: Supplier[] = Array.isArray(loadedErp.collections.suppliers)
      ? (loadedErp.collections.suppliers as Supplier[]).slice()
      : [];
    const bankAccounts: BankAccount[] = Array.isArray(loadedErp.collections.bankAccounts)
      ? (loadedErp.collections.bankAccounts as BankAccount[]).slice()
      : [];
    const cashDrawers: CashDrawer[] = Array.isArray(loadedErp.collections.cashDrawers)
      ? (loadedErp.collections.cashDrawers as CashDrawer[]).slice()
      : [];
    const posTerminals: PosTerminal[] = Array.isArray(loadedErp.collections.posTerminals)
      ? (loadedErp.collections.posTerminals as PosTerminal[]).slice()
      : [];
    const treasuryPayments: TreasuryPayment[] = Array.isArray(loadedErp.collections.treasuryPayments)
      ? (loadedErp.collections.treasuryPayments as TreasuryPayment[]).slice()
      : [];
    const purchaseInvoices: PurchaseInvoice[] = Array.isArray(loadedErp.collections.purchaseInvoices)
      ? (loadedErp.collections.purchaseInvoices as PurchaseInvoice[]).slice()
      : [];
    const counterpartySettlements: CounterpartySettlement[] = Array.isArray(
      loadedErp.collections.counterpartySettlements
    )
      ? (loadedErp.collections.counterpartySettlements as CounterpartySettlement[]).slice()
      : [];

    const collectionRefs: Record<string, unknown> = {
      productCategories,
      products,
      customers,
      suppliers,
      bankAccounts,
      cashDrawers,
      posTerminals,
      treasuryPayments,
      purchaseInvoices,
      counterpartySettlements,
    };

    const stats = emptyAllStats();
    const warnings: string[] = [];
    const skippedExcelOverlapMonthsSet = new Set<string>();
    let skippedInactivePartiesCount = 0;
    const touchedCollectionsSet = new Set<string>();
    const dirtyFullCollections = new Set<string>();
    const pendingRecordUpserts = new Map<string, Map<string, Record<string, unknown>>>();
    const pendingRecordDeletes = new Map<string, Set<string>>();
    const transferBatchId = `auto-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;

    const markRecordUpsert = (collectionKey: string, recObj: { id?: string } | null | undefined) => {
      const recId = recObj && typeof recObj.id === 'string' ? recObj.id.trim() : '';
      if (!recId) {
        dirtyFullCollections.add(collectionKey);
        return;
      }
      let map = pendingRecordUpserts.get(collectionKey);
      if (!map) {
        map = new Map<string, Record<string, unknown>>();
        pendingRecordUpserts.set(collectionKey, map);
      }
      map.set(recId, recObj as Record<string, unknown>);
      const delSet = pendingRecordDeletes.get(collectionKey);
      if (delSet) delSet.delete(recId);
    };

    const markRecordDelete = (collectionKey: string, recordId: string) => {
      const cleanId = String(recordId || '').trim();
      if (!cleanId) return;
      let delSet = pendingRecordDeletes.get(collectionKey);
      if (!delSet) {
        delSet = new Set<string>();
        pendingRecordDeletes.set(collectionKey, delSet);
      }
      delSet.add(cleanId);
      const upMap = pendingRecordUpserts.get(collectionKey);
      if (upMap) upMap.delete(cleanId);
    };

    const safePgJson = (val: unknown): string => {
      const raw = JSON.stringify(val === undefined ? null : val);
      return raw ? raw.replace(/\\u0000/g, '') : 'null';
    };

    const toSafeBigIntNum = (val: unknown): number => {
      const n = Number(val);
      if (!Number.isFinite(n)) return 0;
      const rounded = Math.round(n);
      if (rounded > 9_000_000_000_000_000) return 9_000_000_000_000_000;
      if (rounded < -9_000_000_000_000_000) return -9_000_000_000_000_000;
      return rounded;
    };

    const flushDirtyCollections = async () => {
      const patchKeySet = new Set<string>();
      for (const [k, m] of pendingRecordUpserts.entries()) {
        if (m.size > 0) patchKeySet.add(k);
      }
      for (const [k, s] of pendingRecordDeletes.entries()) {
        if (s.size > 0) patchKeySet.add(k);
      }
      const fullKeys = Array.from(dirtyFullCollections).filter((k) => !patchKeySet.has(k));
      const allKeys = Array.from(new Set([...fullKeys, ...patchKeySet]));
      if (allKeys.length === 0) return;

      for (let attempt = 1; attempt <= 3; attempt++) {
        const deltaPayload: Record<string, unknown> = {};
        const deltaVersions: Record<string, number> = {};
        const recordPatches: Record<string, { upserts?: Array<{ id: string; data: Record<string, unknown> }>; deletes?: string[] }> = {};

        for (const k of fullKeys) {
          deltaPayload[k] = collectionRefs[k];
          deltaVersions[k] = versions[k] || 0;
        }
        for (const k of patchKeySet) {
          const upMap = pendingRecordUpserts.get(k);
          const delSet = pendingRecordDeletes.get(k);
          const upserts = upMap && upMap.size > 0
            ? Array.from(upMap.entries()).map(([id, data]) => ({ id, data }))
            : undefined;
          const deletes = delSet && delSet.size > 0 ? Array.from(delSet) : undefined;
          if (upserts || deletes) {
            recordPatches[k] = { upserts, deletes };
            deltaVersions[k] = versions[k] || 0;
          }
        }

        const syncRes = await syncCollectionsDeltaToPg(
          actor,
          deltaPayload,
          deltaVersions,
          params.ipAddress,
          Object.keys(recordPatches).length > 0 ? recordPatches : undefined,
          branchId
        );
        if (syncRes.ok) {
          if (syncRes.versions) {
            for (const [k, v] of Object.entries(syncRes.versions)) {
              versions[k] = Number(v || 0);
            }
          }
          for (const k of allKeys) touchedCollectionsSet.add(k);
          dirtyFullCollections.clear();
          pendingRecordUpserts.clear();
          pendingRecordDeletes.clear();
          broadcastBranchUpdate(branchId, {
            type: 'db_update',
            keys: allKeys,
            versions: syncRes.versions,
            actorUsername: actor.username,
          });
          return;
        }
        if (syncRes.conflicts && syncRes.conflicts.length > 0 && attempt < 3) {
          // Read only version integers from app_collections metadata (NEVER load huge JSONB payloads on conflict!)
          const verRes = await pool.query<{ collection_key: string; version: string }>(
            `SELECT collection_key, version::text AS version
             FROM app_collections
             WHERE collection_key = ANY($1::text[])`,
            [syncRes.conflicts]
          );
          for (const row of verRes.rows) {
            versions[String(row.collection_key)] = Number(row.version || 0);
          }
          continue;
        }
        throw new Error(syncRes.error || 'خطا در ذخیره دسته‌ای اطلاعات همگام‌سازی خودکار سپیدار در ERP');
      }
    };

    type StagingUpdateItem = {
      id: string;
      matchStatus: string;
      erpEntityType: string | null;
      erpRecordId: string | null;
      suggestedErpLabel: string | null;
      transferResult: string;
    };
    type ImportedDocUpsertItem = {
      rec: StagingRowLite;
      mappedStatus: string;
      resolvedRefs: Record<string, any>;
    };

    const flushStagingAndArchive = async (
      updates: StagingUpdateItem[],
      importedDocs: ImportedDocUpsertItem[]
    ) => {
      if (updates.length === 0 && importedDocs.length === 0) return;

      // Deduplicate staging updates by id (preserving latest status per record)
      const dedupedUpdatesMap = new Map<string, StagingUpdateItem>();
      for (const u of updates) {
        if (u.id) dedupedUpdatesMap.set(u.id, u);
      }
      const uniqueUpdates = Array.from(dedupedUpdatesMap.values());

      // Deduplicate imported archive rows by the EXACT 5-column UNIQUE key:
      // (branch_id, source_system='sepidar', source_db_name, doc_type, source_id)
      const dedupedImportedDocs = new Map<string, ImportedDocUpsertItem>();
      for (const item of importedDocs) {
        const dbName = item.rec.sourceDbName || 'Sepidar01';
        dedupedImportedDocs.set(`${dbName}:${item.rec.entityType}:${item.rec.sourceId}`, item);
      }
      const uniqueImportedDocs = Array.from(dedupedImportedDocs.values());

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const chunkSize = 200;
        for (let i = 0; i < uniqueUpdates.length; i += chunkSize) {
          const chunk = uniqueUpdates.slice(i, i + chunkSize);
          await client.query(
            `UPDATE sepidar_staging_records AS s
             SET match_status = v.match_status,
                 erp_entity_type = COALESCE(v.erp_entity_type, s.erp_entity_type),
                 erp_record_id = COALESCE(v.erp_record_id, s.erp_record_id),
                 suggested_erp_id = COALESCE(v.erp_record_id, s.suggested_erp_id),
                 suggested_erp_label = COALESCE(v.suggested_erp_label, s.suggested_erp_label),
                 approved_at = CASE WHEN v.match_status = 'transferred' THEN COALESCE(s.approved_at, NOW()) ELSE s.approved_at END,
                 approved_by = CASE WHEN v.match_status = 'transferred' THEN COALESCE(s.approved_by, $7) ELSE s.approved_by END,
                 transferred_at = CASE WHEN v.match_status = 'transferred' THEN NOW() ELSE s.transferred_at END,
                 transferred_by = CASE WHEN v.match_status = 'transferred' THEN $7 ELSE s.transferred_by END,
                 transfer_result = v.transfer_result,
                 updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
               AS v(id, match_status, erp_entity_type, erp_record_id, suggested_erp_label, transfer_result)
             WHERE s.id = v.id AND s.branch_id = $8`,
            [
              chunk.map((x) => x.id),
              chunk.map((x) => x.matchStatus),
              chunk.map((x) => x.erpEntityType),
              chunk.map((x) => x.erpRecordId),
              chunk.map((x) => x.suggestedErpLabel),
              chunk.map((x) => x.transferResult),
              actor.username,
              branchId,
            ]
          );
          await yieldToEventLoop();
        }

        for (let i = 0; i < uniqueImportedDocs.length; i += chunkSize) {
          const chunk = uniqueImportedDocs.slice(i, i + chunkSize);
          await client.query(
            `INSERT INTO sepidar_imported_documents
              (id, staging_record_id, branch_id, agent_id, source_system, source_db_name, doc_type,
               source_id, doc_number, doc_date, jalali_date, jalali_year_month, is_return,
               mapped_status, raw_state_code, total_amount_rial, net_amount_rial,
               resolved_refs_json, document_snapshot_json, affects_inventory, affects_treasury,
               approved_by, approved_at, transfer_batch_id)
             SELECT
               v.id, v.staging_record_id, $17, v.agent_id, 'sepidar', v.source_db_name, v.doc_type,
               v.source_id, v.doc_number, v.doc_date, v.jalali_date, v.jalali_year_month, v.is_return,
               v.mapped_status, v.raw_state_code, v.total_amount_rial, v.net_amount_rial,
               v.resolved_refs_json::jsonb, v.document_snapshot_json::jsonb, FALSE, FALSE,
               $18, NOW(), $19
             FROM UNNEST(
               $1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
               $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
               $11::boolean[], $12::text[], $13::text[], $14::bigint[], $15::bigint[],
               $16::text[], $20::text[]
             ) AS v(
               id, staging_record_id, agent_id, source_db_name, doc_type,
               source_id, doc_number, doc_date, jalali_date, jalali_year_month,
               is_return, mapped_status, raw_state_code, total_amount_rial, net_amount_rial,
               resolved_refs_json, document_snapshot_json
             )
             ON CONFLICT (branch_id, source_system, source_db_name, doc_type, source_id)
             DO UPDATE SET
               staging_record_id = EXCLUDED.staging_record_id,
               doc_number = EXCLUDED.doc_number,
               doc_date = EXCLUDED.doc_date,
               jalali_date = EXCLUDED.jalali_date,
               jalali_year_month = EXCLUDED.jalali_year_month,
               is_return = EXCLUDED.is_return,
               mapped_status = EXCLUDED.mapped_status,
               raw_state_code = EXCLUDED.raw_state_code,
               total_amount_rial = EXCLUDED.total_amount_rial,
               net_amount_rial = EXCLUDED.net_amount_rial,
               resolved_refs_json = EXCLUDED.resolved_refs_json,
               document_snapshot_json = EXCLUDED.document_snapshot_json,
               approved_by = EXCLUDED.approved_by,
               approved_at = NOW(),
               transfer_batch_id = EXCLUDED.transfer_batch_id`,
            [
              chunk.map((item) => {
                const dbName = item.rec.sourceDbName || 'Sepidar01';
                const dbPart = dbName === 'Sepidar01' ? '' : `_${dbName.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`;
                return `imp_${branchId}${dbPart}_${item.rec.entityType}_${item.rec.sourceId}`.slice(0, 180);
              }),
              chunk.map((item) => item.rec.id),
              chunk.map((item) => item.rec.agentId || 'autosync'),
              chunk.map((item) => item.rec.sourceDbName || 'Sepidar01'),
              chunk.map((item) => item.rec.entityType),
              chunk.map((item) => item.rec.sourceId),
              chunk.map((item) => item.rec.docNumber),
              chunk.map((item) => item.rec.docDate),
              chunk.map((item) => item.rec.jalaliDate),
              chunk.map((item) => item.rec.jalaliYearMonth),
              chunk.map((item) => Boolean(item.rec.isReturn)),
              chunk.map((item) => item.mappedStatus),
              chunk.map((item) => item.rec.rawStateCode),
              chunk.map((item) => toSafeBigIntNum(item.rec.totalAmountRial)),
              chunk.map((item) => toSafeBigIntNum(item.rec.netAmountRial)),
              chunk.map((item) => safePgJson(item.resolvedRefs || {})),
              branchId,
              actor.username,
              transferBatchId,
              chunk.map((item) => safePgJson(item.rec.payload || {})),
            ]
          );
          await yieldToEventLoop();
        }
        await client.query('COMMIT');
      } catch (dbErr) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw dbErr;
      } finally {
        client.release();
      }
      updates.length = 0;
      importedDocs.length = 0;
    };

    const queueStagingUpdate = (
      target: StagingUpdateItem[],
      rec: StagingRowLite,
      next: Omit<StagingUpdateItem, 'id'>,
      force = false
    ) => {
      if (
        force ||
        rec.matchStatus !== next.matchStatus ||
        (rec.erpRecordId || null) !== (next.erpRecordId || null) ||
        (rec.erpEntityType || null) !== (next.erpEntityType || null)
      ) {
        target.push({ id: rec.id, ...next });
      }
    };

    // ================================================================
    // O(1) PRE-BUILT INDEX MAPS
    // ================================================================
    const bankIdxById = new Map<string, number>();
    const bankIdxBySepId = new Map<string, number>();
    const bankIdxByNormAcc = new Map<string, number>();
    const bankAccountIdBySepidarId = new Map<string, string>();
    let firstPeriodBankId = '';
    for (let i = 0; i < bankAccounts.length; i++) {
      const b = bankAccounts[i];
      if (String(b.periodId || '') !== activePeriodId) continue;
      if (!firstPeriodBankId) firstPeriodBankId = b.id;
      bankIdxById.set(b.id, i);
      if (b.sepidarSourceId) {
        bankIdxBySepId.set(b.sepidarSourceId, i);
        bankAccountIdBySepidarId.set(b.sepidarSourceId, b.id);
      }
      const na = normalizeCodeSafe(b.accountNo);
      if (na && !bankIdxByNormAcc.has(na)) bankIdxByNormAcc.set(na, i);
    }

    const cashIdxById = new Map<string, number>();
    const cashIdxBySepId = new Map<string, number>();
    const cashIdxsByNormTitle = new Map<string, number[]>();
    const cashDrawerIdBySepidarId = new Map<string, string>();
    let fallbackCashDrawerId: string | undefined = undefined;
    for (let i = 0; i < cashDrawers.length; i++) {
      const d = cashDrawers[i];
      if (String(d.periodId || '') !== activePeriodId) continue;
      if (!fallbackCashDrawerId) fallbackCashDrawerId = d.id;
      cashIdxById.set(d.id, i);
      if (d.sepidarSourceId) {
        cashIdxBySepId.set(d.sepidarSourceId, i);
        cashDrawerIdBySepidarId.set(d.sepidarSourceId, d.id);
      }
      const nt = normalizeTitleSafe(d.name);
      if (nt) {
        const arr = cashIdxsByNormTitle.get(nt) || [];
        arr.push(i);
        cashIdxsByNormTitle.set(nt, arr);
      }
    }

    const posIdxById = new Map<string, number>();
    const posIdxBySepId = new Map<string, number>();
    const posIdxsByStrippedTerm = new Map<string, number[]>();
    const posTerminalBySepidarId = new Map<string, { id: string; bankAccountId?: string }>();
    for (let i = 0; i < posTerminals.length; i++) {
      const t = posTerminals[i];
      if (String(t.periodId || '') !== activePeriodId) continue;
      posIdxById.set(t.id, i);
      if (t.sepidarSourceId) {
        posIdxBySepId.set(t.sepidarSourceId, i);
        posTerminalBySepidarId.set(t.sepidarSourceId, { id: t.id, bankAccountId: t.bankAccountId });
      }
      const st = stripLeadingZerosSafe(normalizeCodeSafe(t.terminalId));
      if (st) {
        const arr = posIdxsByStrippedTerm.get(st) || [];
        arr.push(i);
        posIdxsByStrippedTerm.set(st, arr);
      }
    }

    const productById = new Map<string, Product>();
    const productBySepidarId = new Map<string, Product>();
    const productBySepidarIdAnyPeriod = new Map<string, Product>();
    const stagingItemMetaBySourceId = new Map<
      string,
      { title: string; code: string; erpRecordId: string | null; unit: string }
    >();
    for (const pr of products) {
      productById.set(pr.id, pr);
      if (pr.sepidarSourceId) {
        if (!productBySepidarIdAnyPeriod.has(pr.sepidarSourceId) || pr.periodId === activePeriodId) {
          productBySepidarIdAnyPeriod.set(pr.sepidarSourceId, pr);
        }
        if (pr.periodId === activePeriodId) {
          productBySepidarId.set(pr.sepidarSourceId, pr);
        }
      }
    }

    const supplierIdxById = new Map<string, number>();
    const supplierIdxBySepId = new Map<string, number>();
    const supplierIdxByStrippedCode = new Map<string, number>();
    const supplierBySepidarId = new Map<string, Supplier>();
    for (let i = 0; i < suppliers.length; i++) {
      const su = suppliers[i];
      if (String(su.periodId || '') !== activePeriodId) continue;
      supplierIdxById.set(su.id, i);
      if (su.sepidarSourceId) {
        supplierIdxBySepId.set(su.sepidarSourceId, i);
        supplierBySepidarId.set(su.sepidarSourceId, su);
      }
      const sc1 = stripLeadingZerosSafe(normalizeCodeSafe(su.code));
      const sc2 = stripLeadingZerosSafe(normalizeCodeSafe(su.accountingCode));
      const sc3 = stripLeadingZerosSafe(normalizeCodeSafe(su.sepidarSourceCode));
      if (sc1 && !supplierIdxByStrippedCode.has(sc1)) supplierIdxByStrippedCode.set(sc1, i);
      if (sc2 && !supplierIdxByStrippedCode.has(sc2)) supplierIdxByStrippedCode.set(sc2, i);
      if (sc3 && !supplierIdxByStrippedCode.has(sc3)) supplierIdxByStrippedCode.set(sc3, i);
    }

    const customerIdxById = new Map<string, number>();
    const customerIdxBySepId = new Map<string, number>();
    const customerIdxsByStrippedCode = new Map<string, number[]>();
    const customerIdxsByPhone = new Map<string, number[]>();
    const customerBySepidarId = new Map<string, Customer>();
    const indexCustomerAt = (cu: Customer, idx: number) => {
      customerIdxById.set(cu.id, idx);
      if (cu.sepidarSourceId) {
        customerIdxBySepId.set(cu.sepidarSourceId, idx);
        customerBySepidarId.set(cu.sepidarSourceId, cu);
      }
      const sc1 = stripLeadingZerosSafe(normalizeCodeSafe(cu.code));
      const sc2 = stripLeadingZerosSafe(normalizeCodeSafe(cu.accountingCode));
      const sc3 = stripLeadingZerosSafe(normalizeCodeSafe(cu.sepidarSourceCode));
      for (const sc of [sc1, sc2, sc3]) {
        if (!sc) continue;
        const arr = customerIdxsByStrippedCode.get(sc) || [];
        if (!arr.includes(idx)) arr.push(idx);
        customerIdxsByStrippedCode.set(sc, arr);
      }
      const phoneCandidates = [
        cu.phone,
        cu.tel,
        ...(Array.isArray(cu.additionalPhones) ? cu.additionalPhones : []),
      ];
      for (const rawPh of phoneCandidates) {
        const ph = normalizeIranPhoneSafe(rawPh);
        if (ph && ph.length >= 10) {
          const arr = customerIdxsByPhone.get(ph) || [];
          if (!arr.includes(idx)) arr.push(idx);
          customerIdxsByPhone.set(ph, arr);
        }
      }
    };
    for (let i = 0; i < customers.length; i++) {
      if (String(customers[i].periodId || '') !== activePeriodId) continue;
      indexCustomerAt(customers[i], i);
    }

    // Existing treasuryReceipts are queried per-batch via primary key in PHASE B1 to stay constant-memory (<20 MB)

    const paymentIdxBySepId = new Map<string, number>();
    const paymentIdxById = new Map<string, number>();
    for (let i = 0; i < treasuryPayments.length; i++) {
      const x = treasuryPayments[i];
      if (x.periodId !== activePeriodId) continue;
      paymentIdxById.set(x.id, i);
      if (x.sepidarSourceId) paymentIdxBySepId.set(x.sepidarSourceId, i);
    }

    const purchaseIdxBySepId = new Map<string, number>();
    const purchaseIdxById = new Map<string, number>();
    for (let i = 0; i < purchaseInvoices.length; i++) {
      const x = purchaseInvoices[i];
      if (x.periodId !== activePeriodId) continue;
      purchaseIdxById.set(x.id, i);
      if (x.sepidarSourceId) purchaseIdxBySepId.set(x.sepidarSourceId, i);
    }

    const settlementIdxBySepId = new Map<string, number>();
    const settlementIdxById = new Map<string, number>();
    for (let i = 0; i < counterpartySettlements.length; i++) {
      const x = counterpartySettlements[i];
      if (x.periodId !== activePeriodId) continue;
      settlementIdxById.set(x.id, i);
      if (x.sepidarSourceId) settlementIdxBySepId.set(x.sepidarSourceId, i);
    }

    const syncedPartySourceIdsInRun = new Set<string>();

    const syncSinglePartyRow = async (rec: StagingRowLite, batchUpdates: StagingUpdateItem[]) => {
      if (syncedPartySourceIdsInRun.has(rec.sourceId)) return;
      syncedPartySourceIdsInRun.add(rec.sourceId);

      const p = rec.payload || {};
      const fullName =
        [p.Title, p.Name || p.FirstName, p.LastName]
          .map((x) => String(x || '').trim())
          .filter(Boolean)
          .join(' ') || `طرف‌حساب سپیدار ${rec.sourceId}`;
      const sepCode = String(p.Code || '').trim();
      const strippedSepCode = stripLeadingZerosSafe(normalizeCodeSafe(sepCode));
      const phones = Array.isArray(p.Phones) ? p.Phones : [];
      const mainPhoneRaw = phones.find((ph: any) => ph?.IsMain)?.Phone || phones[0]?.Phone || '';
      const normPhone = normalizeIranPhoneSafe(mainPhoneRaw);
      const isVendorOnly = Boolean(p.IsVendor) && !Boolean(p.IsCustomer);

      if (isVendorOnly) {
        let idx: number | undefined =
          (rec.erpRecordId ? supplierIdxById.get(rec.erpRecordId) : undefined) ??
          supplierIdxBySepId.get(rec.sourceId);
        if (idx === undefined && strippedSepCode) {
          idx = supplierIdxByStrippedCode.get(strippedSepCode);
        }

        if (idx !== undefined) {
          const cur = suppliers[idx];
          const next: Supplier = {
            ...cur,
            name: fullName || cur.name,
            phone: normPhone || cur.phone,
            address: p.Address ? String(p.Address).trim() : cur.address,
            isActive: p.IsActive !== undefined ? Boolean(p.IsActive) : cur.isActive,
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: sepCode || rec.sourceId,
          };
          const changed = JSON.stringify(cur) !== JSON.stringify(next);
          if (changed) {
            suppliers[idx] = next;
            markRecordUpsert('suppliers', next);
            stats.party.updated++;
          } else {
            stats.party.linked++;
          }
          supplierBySepidarId.set(rec.sourceId, next);
          supplierIdxBySepId.set(rec.sourceId, idx);
          queueStagingUpdate(
            batchUpdates,
            rec,
            {
              matchStatus: 'transferred',
              erpEntityType: 'supplier',
              erpRecordId: next.id,
              suggestedErpLabel: `${next.name} (تأمین‌کننده)`,
              transferResult: `همگام‌سازی خودکار تأمین‌کننده با برچسب سپیدار`,
            },
            changed
          );
        } else {
          const newId = `sep-sup-${rec.sourceId}`;
          let allocatedSupCode = sepCode || `SEP-SUP-${rec.sourceId}`;
          try {
            const alloc = await allocateFormattedDocumentNumber(branchId, activePeriodId, 'supplier_profile');
            if (alloc?.docNo) allocatedSupCode = alloc.docNo;
          } catch {
            // fallback to default
          }
          const created: Supplier = {
            id: newId,
            periodId: activePeriodId,
            code: allocatedSupCode,
            accountingCode: sepCode || undefined,
            name: fullName,
            phone: normPhone,
            address: String(p.Address || '').trim(),
            bankAccounts: [],
            isActive: p.IsActive !== false,
            suppliedItemIds: [],
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: sepCode || rec.sourceId,
          };
          const newIdx = suppliers.push(created) - 1;
          supplierIdxById.set(newId, newIdx);
          supplierIdxBySepId.set(rec.sourceId, newIdx);
          if (strippedSepCode && !supplierIdxByStrippedCode.has(strippedSepCode)) {
            supplierIdxByStrippedCode.set(strippedSepCode, newIdx);
          }
          supplierBySepidarId.set(rec.sourceId, created);
          markRecordUpsert('suppliers', created);
          stats.party.created++;
          queueStagingUpdate(
            batchUpdates,
            rec,
            {
              matchStatus: 'transferred',
              erpEntityType: 'supplier',
              erpRecordId: newId,
              suggestedErpLabel: `${created.name} (تأمین‌کننده)`,
              transferResult: `ایجاد خودکار تأمین‌کننده فعال از سپیدار`,
            },
            true
          );
        }
      } else {
        let idx: number | undefined =
          (rec.erpRecordId ? customerIdxById.get(rec.erpRecordId) : undefined) ??
          customerIdxBySepId.get(rec.sourceId);
        if (idx === undefined && strippedSepCode) {
          const codeMatches = customerIdxsByStrippedCode.get(strippedSepCode);
          if (codeMatches && codeMatches.length === 1) idx = codeMatches[0];
        }
        if (idx === undefined && normPhone && normPhone.length >= 10) {
          const phoneMatches = customerIdxsByPhone.get(normPhone);
          if (phoneMatches && phoneMatches.length === 1) idx = phoneMatches[0];
        }

        if (idx !== undefined) {
          const cur = customers[idx];
          const primaryPhone = normPhone || cur.phone;
          const normPrimary = normalizeIranPhoneSafe(primaryPhone);
          const extraPhonePool = new Set<string>();
          for (const phObj of phones) {
            const np = normalizeIranPhoneSafe(phObj?.Phone);
            if (np && np !== normPrimary) extraPhonePool.add(np);
          }
          for (const existingExtra of [
            cur.phone,
            ...(Array.isArray(cur.additionalPhones) ? cur.additionalPhones : []),
          ]) {
            const np = normalizeIranPhoneSafe(existingExtra);
            if (np && np !== normPrimary) extraPhonePool.add(np);
          }
          const mergedAdditionalPhones = Array.from(extraPhonePool);
          const candidateNoTs: Customer = {
            ...cur,
            name: fullName || cur.name,
            phone: primaryPhone,
            ...(mergedAdditionalPhones.length > 0 ? { additionalPhones: mergedAdditionalPhones } : {}),
            economicCode: p.EconomicCode ? String(p.EconomicCode).trim() : cur.economicCode,
            nationalId:
              p.NationalCode || p.IdentificationCode
                ? String(p.NationalCode || p.IdentificationCode).trim()
                : cur.nationalId,
            email: p.Email ? String(p.Email).trim() : cur.email,
            address: p.Address ? String(p.Address).trim() : cur.address,
            isActive: p.IsActive !== undefined ? Boolean(p.IsActive) : cur.isActive,
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: sepCode || rec.sourceId,
          };
          const changed = JSON.stringify(cur) !== JSON.stringify(candidateNoTs);
          const next: Customer = changed ? { ...candidateNoTs, updatedAt: new Date().toISOString() } : cur;
          if (changed) {
            customers[idx] = next;
            markRecordUpsert('customers', next);
            stats.party.updated++;
          } else {
            stats.party.linked++;
          }
          indexCustomerAt(next, idx);
          queueStagingUpdate(
            batchUpdates,
            rec,
            {
              matchStatus: 'transferred',
              erpEntityType: 'customer',
              erpRecordId: next.id,
              suggestedErpLabel: `${next.name} (${next.code})`,
              transferResult: `همگام‌سازی خودکار مشتری با برچسب سپیدار`,
            },
            changed
          );
        } else {
          const newId = `sep-cust-${rec.sourceId}`;
          let allocatedCustCode = sepCode || `SEP-C-${rec.sourceId}`;
          try {
            const alloc = await allocateFormattedDocumentNumber(branchId, activePeriodId, 'customer_profile');
            if (alloc?.docNo) allocatedCustCode = alloc.docNo;
          } catch {
            // fallback to default
          }
          const created: Customer = {
            id: newId,
            periodId: activePeriodId,
            code: allocatedCustCode,
            accountingCode: sepCode || undefined,
            name: fullName,
            type: 'حقیقی',
            customerSource: 'in_store',
            phone: normPhone,
            nationalId:
              p.NationalCode || p.IdentificationCode
                ? String(p.NationalCode || p.IdentificationCode).trim()
                : undefined,
            economicCode: p.EconomicCode ? String(p.EconomicCode).trim() : undefined,
            email: p.Email ? String(p.Email).trim() : undefined,
            address: String(p.Address || '').trim(),
            creditLimit: toRialInteger(p.CustomerCredit || 0) || undefined,
            isActive: p.IsActive !== false,
            status: p.IsActive === false ? 'inactive' : 'active',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: sepCode || rec.sourceId,
          };
          const newIdx = customers.push(created) - 1;
          indexCustomerAt(created, newIdx);
          markRecordUpsert('customers', created);
          stats.party.created++;
          queueStagingUpdate(
            batchUpdates,
            rec,
            {
              matchStatus: 'transferred',
              erpEntityType: 'customer',
              erpRecordId: newId,
              suggestedErpLabel: `${created.name} (${created.code})`,
              transferResult: `ایجاد خودکار مشتری دارای گردش/مانده از سپیدار`,
            },
            true
          );
        }
      }
    };

    const ensureReferencedPartiesSynced = async (
      partyRefs: Set<string>,
      batchUpdates: StagingUpdateItem[]
    ) => {
      if (!config.syncCustomers || partyRefs.size === 0) return;
      const toFetch: string[] = [];
      for (const ref of partyRefs) {
        if (!ref || syncedPartySourceIdsInRun.has(ref)) continue;
        if (incrementalOnly && (customerBySepidarId.has(ref) || supplierBySepidarId.has(ref))) continue;
        toFetch.push(ref);
      }
      if (toFetch.length === 0) return;
      for (let i = 0; i < toFetch.length; i += 400) {
        const chunk = toFetch.slice(i, i + 400);
        const res = await pool.query(
          `SELECT id, entity_type, source_id, source_db_name, agent_id, doc_date, source_mod_date, jalali_date,
                  jalali_year_month, doc_number, raw_state_code, is_return, is_active_in_source,
                  total_amount_rial, net_amount_rial, payload_json, match_status, erp_entity_type, erp_record_id
           FROM sepidar_staging_records
           WHERE branch_id = $1 AND entity_type = 'party' AND source_id = ANY($2::text[])`,
          [branchId, chunk]
        );
        for (const r of res.rows) {
          await syncSinglePartyRow(mapStagingRow(r), batchUpdates);
        }
      }
    };

    const resolvePartyFromRef = (
      partyRefRaw: unknown,
      fallbackName: string,
      preferSupplier = false
    ): { type: 'customer' | 'supplier' | 'other'; id?: string; name: string; code?: string; phone?: string } => {
      const ref = String(partyRefRaw ?? '').trim();
      if (ref) {
        if (preferSupplier) {
          const sup = supplierBySepidarId.get(ref);
          if (sup) return { type: 'supplier', id: sup.id, name: sup.name, code: sup.code, phone: sup.phone };
          const cust = customerBySepidarId.get(ref);
          if (cust) return { type: 'customer', id: cust.id, name: cust.name, code: cust.code, phone: cust.phone };
        } else {
          const cust = customerBySepidarId.get(ref);
          if (cust) return { type: 'customer', id: cust.id, name: cust.name, code: cust.code, phone: cust.phone };
          const sup = supplierBySepidarId.get(ref);
          if (sup) return { type: 'supplier', id: sup.id, name: sup.name, code: sup.code, phone: sup.phone };
        }
      }
      return { type: 'other', name: fallbackName };
    };

    // ================================================================
    // PHASE A1: TREASURY MASTERS (bank_account -> cash -> pos)
    // ================================================================
    if (config.syncTreasuryMasters) {
      params.onProgress?.('همگام‌سازی حساب‌های بانکی، صندوق‌ها و کارت‌خوان‌ها...');
      const masterUpdates: StagingUpdateItem[] = [];
      const treasuryTypes: SepidarEntityType[] = ['bank_account', 'cash', 'pos'];
      for (const mType of treasuryTypes) {
        const conds = ['branch_id = $1', 'entity_type = $2'];
        if (incrementalOnly) conds.push(`match_status <> 'transferred'`);
        await forEachStagingBatch(conds.join(' AND '), [branchId, mType], 1000, async (batch) => {
          for (const rec of batch) {
            const p = rec.payload || {};
            if (mType === 'bank_account') {
              let idx: number | undefined =
                (rec.erpRecordId ? bankIdxById.get(rec.erpRecordId) : undefined) ??
                bankIdxBySepId.get(rec.sourceId);
              if (idx === undefined && p.AccountNumberMasked) {
                idx = bankIdxByNormAcc.get(normalizeCodeSafe(p.AccountNumberMasked));
              }
              if (idx !== undefined) {
                const cur = bankAccounts[idx];
                const next: BankAccount = {
                  ...cur,
                  branchName: p.BankBranchTitle ? String(p.BankBranchTitle).trim() : cur.branchName,
                  branchCode: p.BankBranchCode ? String(p.BankBranchCode).trim() : cur.branchCode,
                  accountHolder: p.Owner ? String(p.Owner).trim() : cur.accountHolder,
                  isActive: p.Active !== undefined ? Boolean(p.Active) : cur.isActive,
                  ...SEPIDAR_TAG_BASE,
                  sepidarSourceId: rec.sourceId,
                  sepidarSourceCode: p.AccountNumberMasked ? String(p.AccountNumberMasked) : rec.sourceId,
                };
                const changed = JSON.stringify(cur) !== JSON.stringify(next);
                if (changed) {
                  bankAccounts[idx] = next;
                  markRecordUpsert('bankAccounts', next);
                  stats.bank_account.updated++;
                } else {
                  stats.bank_account.linked++;
                }
                bankAccountIdBySepidarId.set(rec.sourceId, next.id);
                bankIdxBySepId.set(rec.sourceId, idx);
                queueStagingUpdate(
                  masterUpdates,
                  rec,
                  {
                    matchStatus: 'transferred',
                    erpEntityType: 'bankAccount',
                    erpRecordId: next.id,
                    suggestedErpLabel: `${next.bankName} - ${next.accountNo}`,
                    transferResult: `همگام‌سازی خودکار حساب بانکی با برچسب سپیدار`,
                  },
                  changed
                );
              } else {
                const newId = `sep-bank-${rec.sourceId}`;
                const created: BankAccount = {
                  id: newId,
                  periodId: activePeriodId,
                  bankName: String(p.BankBranchTitle || p.Owner || 'بانک سپیدار').trim(),
                  branchName: String(p.BankBranchTitle || 'مرکزی').trim(),
                  branchCode: p.BankBranchCode ? String(p.BankBranchCode).trim() : undefined,
                  accountNo: String(p.AccountNumberMasked || `SEP-BNK-${rec.sourceId}`).trim(),
                  shaba: '',
                  accountType: 'جاری',
                  accountHolder: String(p.Owner || 'حساب متصل به سپیدار').trim(),
                  initialBalance: 0,
                  isActive: p.Active !== false,
                  notes: `منتقل‌شده خودکار از سپیدار (شناسه ${rec.sourceId})`,
                  createdAt: new Date().toISOString(),
                  ...SEPIDAR_TAG_BASE,
                  sepidarSourceId: rec.sourceId,
                  sepidarSourceCode: p.AccountNumberMasked ? String(p.AccountNumberMasked) : rec.sourceId,
                };
                const newIdx = bankAccounts.push(created) - 1;
                if (!firstPeriodBankId) firstPeriodBankId = newId;
                bankIdxById.set(newId, newIdx);
                bankIdxBySepId.set(rec.sourceId, newIdx);
                bankAccountIdBySepidarId.set(rec.sourceId, newId);
                markRecordUpsert('bankAccounts', created);
                stats.bank_account.created++;
                queueStagingUpdate(
                  masterUpdates,
                  rec,
                  {
                    matchStatus: 'transferred',
                    erpEntityType: 'bankAccount',
                    erpRecordId: newId,
                    suggestedErpLabel: `${created.bankName} - ${created.accountNo}`,
                    transferResult: `ایجاد خودکار حساب بانکی از سپیدار`,
                  },
                  true
                );
              }
            } else if (mType === 'cash') {
              const title = String(p.Title || `صندوق سپیدار ${rec.sourceId}`).trim();
              let idx: number | undefined =
                (rec.erpRecordId ? cashIdxById.get(rec.erpRecordId) : undefined) ??
                cashIdxBySepId.get(rec.sourceId);
              if (idx === undefined) {
                const nameMatches = cashIdxsByNormTitle.get(normalizeTitleSafe(title));
                if (nameMatches && nameMatches.length === 1) idx = nameMatches[0];
              }
              if (idx !== undefined) {
                const cur = cashDrawers[idx];
                const next: CashDrawer = {
                  ...cur,
                  name: title || cur.name,
                  isActive: p.IsActive !== undefined ? Boolean(p.IsActive) : cur.isActive,
                  ...SEPIDAR_TAG_BASE,
                  sepidarSourceId: rec.sourceId,
                  sepidarSourceCode: rec.sourceId,
                };
                const changed = JSON.stringify(cur) !== JSON.stringify(next);
                if (changed) {
                  cashDrawers[idx] = next;
                  markRecordUpsert('cashDrawers', next);
                  stats.cash.updated++;
                } else {
                  stats.cash.linked++;
                }
                cashDrawerIdBySepidarId.set(rec.sourceId, next.id);
                cashIdxBySepId.set(rec.sourceId, idx);
                queueStagingUpdate(
                  masterUpdates,
                  rec,
                  {
                    matchStatus: 'transferred',
                    erpEntityType: 'cashDrawer',
                    erpRecordId: next.id,
                    suggestedErpLabel: next.name,
                    transferResult: `همگام‌سازی خودکار صندوق نقدی با برچسب سپیدار`,
                  },
                  changed
                );
              } else {
                const newId = `sep-cash-${rec.sourceId}`;
                let allocatedCashCode = `SEP-CSH-${rec.sourceId}`;
                try {
                  const alloc = await allocateFormattedDocumentNumber(branchId, activePeriodId, 'treasury_cash_drawer');
                  if (alloc?.docNo) allocatedCashCode = alloc.docNo;
                } catch {
                  // fallback
                }
                const created: CashDrawer = {
                  id: newId,
                  periodId: activePeriodId,
                  code: allocatedCashCode,
                  name: title,
                  location: 'صندوق فروشگاه (سپیدار)',
                  initialBalance: 0,
                  isActive: p.IsActive !== false,
                  notes: `منتقل‌شده خودکار از سپیدار (شناسه ${rec.sourceId})`,
                  createdAt: new Date().toISOString(),
                  ...SEPIDAR_TAG_BASE,
                  sepidarSourceId: rec.sourceId,
                  sepidarSourceCode: rec.sourceId,
                };
                const newIdx = cashDrawers.push(created) - 1;
                if (!fallbackCashDrawerId) fallbackCashDrawerId = newId;
                cashIdxById.set(newId, newIdx);
                cashIdxBySepId.set(rec.sourceId, newIdx);
                cashDrawerIdBySepidarId.set(rec.sourceId, newId);
                markRecordUpsert('cashDrawers', created);
                stats.cash.created++;
                queueStagingUpdate(
                  masterUpdates,
                  rec,
                  {
                    matchStatus: 'transferred',
                    erpEntityType: 'cashDrawer',
                    erpRecordId: newId,
                    suggestedErpLabel: created.name,
                    transferResult: `ایجاد خودکار صندوق نقدی از سپیدار`,
                  },
                  true
                );
              }
            } else {
              const termNo = String(p.TerminalNumber || `SEP-POS-${rec.sourceId}`).trim();
              const linkedBankId =
                (p.BankAccountRef !== undefined && p.BankAccountRef !== null
                  ? bankAccountIdBySepidarId.get(String(p.BankAccountRef).trim())
                  : undefined) ||
                firstPeriodBankId ||
                '';
              let idx: number | undefined =
                (rec.erpRecordId ? posIdxById.get(rec.erpRecordId) : undefined) ??
                posIdxBySepId.get(rec.sourceId);
              if (idx === undefined && p.TerminalNumber) {
                const termMatches = posIdxsByStrippedTerm.get(stripLeadingZerosSafe(normalizeCodeSafe(termNo)));
                if (termMatches && termMatches.length === 1) idx = termMatches[0];
              }
              if (idx !== undefined) {
                const cur = posTerminals[idx];
                const next: PosTerminal = {
                  ...cur,
                  terminalId: termNo || cur.terminalId,
                  merchantId: p.AcceptorNumber ? String(p.AcceptorNumber).trim() : cur.merchantId,
                  serialNo: p.SerialNumber ? String(p.SerialNumber).trim() : cur.serialNo,
                  bankAccountId: linkedBankId || cur.bankAccountId,
                  isActive: p.Active !== undefined ? Boolean(p.Active) : cur.isActive,
                  ...SEPIDAR_TAG_BASE,
                  sepidarSourceId: rec.sourceId,
                  sepidarSourceCode: termNo,
                };
                const changed = JSON.stringify(cur) !== JSON.stringify(next);
                if (changed) {
                  posTerminals[idx] = next;
                  markRecordUpsert('posTerminals', next);
                  stats.pos.updated++;
                } else {
                  stats.pos.linked++;
                }
                posTerminalBySepidarId.set(rec.sourceId, { id: next.id, bankAccountId: next.bankAccountId });
                posIdxBySepId.set(rec.sourceId, idx);
                queueStagingUpdate(
                  masterUpdates,
                  rec,
                  {
                    matchStatus: 'transferred',
                    erpEntityType: 'posTerminal',
                    erpRecordId: next.id,
                    suggestedErpLabel: `${next.pspName || 'POS'} - ${next.terminalId}`,
                    transferResult: `همگام‌سازی خودکار کارت‌خوان با برچسب سپیدار`,
                  },
                  changed
                );
              } else {
                const newId = `sep-pos-${rec.sourceId}`;
                const created: PosTerminal = {
                  id: newId,
                  periodId: activePeriodId,
                  terminalId: termNo,
                  merchantId: String(p.AcceptorNumber || '').trim(),
                  model: 'کارت‌خوان متصل به سپیدار',
                  pspName: 'پوز سپیدار',
                  bankAccountId: linkedBankId,
                  serialNo: p.SerialNumber ? String(p.SerialNumber).trim() : undefined,
                  connectionType: 'LAN',
                  isActive: p.Active !== false,
                  notes: `منتقل‌شده خودکار از سپیدار (POSId: ${rec.sourceId})`,
                  createdAt: new Date().toISOString(),
                  ...SEPIDAR_TAG_BASE,
                  sepidarSourceId: rec.sourceId,
                  sepidarSourceCode: termNo,
                };
                const newIdx = posTerminals.push(created) - 1;
                posIdxById.set(newId, newIdx);
                posIdxBySepId.set(rec.sourceId, newIdx);
                posTerminalBySepidarId.set(rec.sourceId, { id: newId, bankAccountId: linkedBankId });
                markRecordUpsert('posTerminals', created);
                stats.pos.created++;
                queueStagingUpdate(
                  masterUpdates,
                  rec,
                  {
                    matchStatus: 'transferred',
                    erpEntityType: 'posTerminal',
                    erpRecordId: newId,
                    suggestedErpLabel: `${created.pspName} - ${created.terminalId}`,
                    transferResult: `ایجاد خودکار دستگاه کارت‌خوان از سپیدار`,
                  },
                  true
                );
              }
            }
          }
          await flushStagingAndArchive(masterUpdates, []);
        });
      }
      await flushDirtyCollections();
    }

    // ================================================================
    // PHASE A2: PRODUCTS (`item` -> `products`, 100% Formula-Safe!)
    // ================================================================
    if (config.syncProducts) {
      params.onProgress?.('همگام‌سازی کالاها و قیمت فروش سپیدار...');
      const itemUpdates: StagingUpdateItem[] = [];
      const itemConds = ['branch_id = $1', `entity_type = 'item'`];
      if (incrementalOnly) itemConds.push(`match_status <> 'transferred'`);
      await forEachStagingBatch(itemConds.join(' AND '), [branchId], 1000, async (batch) => {
        for (let i = 0; i < batch.length; i++) {
          if (i > 0 && i % 150 === 0) await yieldToEventLoop();
          const rec = batch[i];
          const res = syncSepidarItemFormulaSafe({
            rec,
            products,
            productCategories,
            activePeriodId,
            config,
          });
          if (res.mutatedCategories) dirtyFullCollections.add('productCategories');

          if (res.outcome === 'created') stats.item.created++;
          else if (res.outcome === 'linked') stats.item.linked++;
          else if (res.outcome === 'updated') stats.item.updated++;
          else if (res.outcome === 'needs_review') stats.item.needsReview++;
          else stats.item.skipped++;

          if (res.erpProductId) {
            let prod = productById.get(res.erpProductId);
            if (!prod) {
              prod =
                products[products.length - 1]?.id === res.erpProductId
                  ? products[products.length - 1]
                  : products.find((x) => x.id === res.erpProductId);
              if (prod) productById.set(prod.id, prod);
            }
            if (prod) {
              productBySepidarId.set(rec.sourceId, prod);
              productBySepidarIdAnyPeriod.set(rec.sourceId, prod);
              if (res.mutatedProducts) markRecordUpsert('products', prod);
            } else if (res.mutatedProducts) {
              dirtyFullCollections.add('products');
            }
          } else if (res.mutatedProducts) {
            dirtyFullCollections.add('products');
          }

          queueStagingUpdate(
            itemUpdates,
            rec,
            {
              matchStatus: res.outcome === 'needs_review' ? 'needs_review' : 'transferred',
              erpEntityType: res.erpProductId ? 'product' : null,
              erpRecordId: res.erpProductId,
              suggestedErpLabel: res.erpLabel,
              transferResult: res.note,
            },
            res.mutatedProducts || res.outcome === 'needs_review'
          );
        }
        await flushStagingAndArchive(itemUpdates, []);
      });
      await flushDirtyCollections();
    }

    // ================================================================
    // PHASE A3: STANDALONE ACTIVE / UPDATED PARTIES (non-zero balance or updated)
    // ================================================================
    if (config.syncCustomers) {
      params.onProgress?.('بررسی مشتریان و تأمین‌کنندگان دارای مانده یا ویرایش‌شده...');
      const partyUpdates: StagingUpdateItem[] = [];
      const pConds: string[] = ['branch_id = $1', `entity_type = 'party'`];
      if (incrementalOnly) pConds.push(`match_status <> 'transferred'`);
      if (config.onlyActiveOrNonZeroBalanceCustomers) {
        pConds.push(`(
          match_status = 'updated_after_transfer'
          OR (match_status = 'transferred' AND erp_record_id IS NOT NULL)
          OR (payload_json->>'CustomerCredit' IS NOT NULL AND TRIM(payload_json->>'CustomerCredit') NOT IN ('', '0', '0.0', '0.00'))
          OR (payload_json->>'Balance' IS NOT NULL AND TRIM(payload_json->>'Balance') NOT IN ('', '0', '0.0', '0.00'))
          OR (payload_json->>'OpeningBalance' IS NOT NULL AND TRIM(payload_json->>'OpeningBalance') NOT IN ('', '0', '0.0', '0.00'))
        )`);
      }
      await forEachStagingBatch(pConds.join(' AND '), [branchId], 1000, async (batch) => {
        for (let i = 0; i < batch.length; i++) {
          if (i > 0 && i % 200 === 0) await yieldToEventLoop();
          const rec = batch[i];
          const p = rec.payload || {};
          const credit = toRialInteger(p.CustomerCredit ?? p.Balance ?? p.OpeningBalance ?? 0);
          const alreadyTransferred = rec.matchStatus === 'transferred' && Boolean(rec.erpRecordId);
          if (
            config.onlyActiveOrNonZeroBalanceCustomers &&
            credit === 0 &&
            !alreadyTransferred &&
            rec.matchStatus !== 'updated_after_transfer'
          ) {
            skippedInactivePartiesCount++;
            stats.party.skipped++;
            continue;
          }
          await syncSinglePartyRow(rec, partyUpdates);
        }
        await flushStagingAndArchive(partyUpdates, []);
      });
      await flushDirtyCollections();
    }

    // Cross-document lightweight reference maps (strings only, ~50 bytes/entry)
    const sepidarReceiptBySaleInvoiceRef = new Map<string, { id: string; receiptNo: string }>();
    const purchasePartyMap = new Map<string, string>();
    const DOC_BATCH_SIZE = 2000;
    let totalPosInvoicesMutated = 0;
    let totalDocsStreamed = 0;

    // ================================================================
    // PHASE B1: RECEIPTS FIRST -> Composite `treasuryReceipts` (streams 2,000/batch)
    // Populates `sepidarReceiptBySaleInvoiceRef` for automatic sale_invoice linking!
    // ================================================================
    if (config.syncReceipts) {
      let receiptProcessed = 0;
      const rcptQuery = buildDocWhereClause('receipt');
      await forEachStagingBatch(rcptQuery.whereSql, rcptQuery.params, DOC_BATCH_SIZE, async (batch) => {
        const batchUpdates: StagingUpdateItem[] = [];
        const batchImported: ImportedDocUpsertItem[] = [];

        // Targeted lookup of SaleInvoiceRef -> PartyRef ONLY for receipts in this batch missing direct PartyRef
        const missingSaleRefs = new Set<string>();
        for (const rec of batch) {
          const p = rec.payload || {};
          if (!p.PartyRef) {
            const refs = extractSepidarReceiptSaleRefCandidates(p);
            for (const r of refs.directSaleRefs) missingSaleRefs.add(r);
            for (const r of refs.voucherRefs) missingSaleRefs.add(r);
          }
        }
        const batchSalePartyMap = new Map<string, string>();
        if (missingSaleRefs.size > 0) {
          const refArr = Array.from(missingSaleRefs);
          for (let i = 0; i < refArr.length; i += 500) {
            const chunk = refArr.slice(i, i + 500);
            const refRes = await pool.query(
              `SELECT source_id, payload_json->>'PartyRef' AS party_ref
               FROM sepidar_staging_records
               WHERE branch_id = $1 AND entity_type = 'sale_invoice' AND source_id = ANY($2::text[])`,
              [branchId, chunk]
            );
            for (const r of refRes.rows) {
              if (r.party_ref) batchSalePartyMap.set(String(r.source_id), String(r.party_ref).trim());
            }
          }
        }

        // Sync any newly active parties referenced by this receipt batch
        const batchPartyRefs = new Set<string>();
        for (const rec of batch) {
          const p = rec.payload || {};
          if (p.PartyRef) batchPartyRefs.add(String(p.PartyRef).trim());
          const refs = extractSepidarReceiptSaleRefCandidates(p);
          for (const sRef of [...refs.directSaleRefs, ...refs.voucherRefs]) {
            if (batchSalePartyMap.has(sRef)) batchPartyRefs.add(batchSalePartyMap.get(sRef)!);
          }
          if (Array.isArray(p.Settlements)) {
            for (const st of p.Settlements) {
              if (st?.PartyRef) batchPartyRefs.add(String(st.PartyRef).trim());
              if (Array.isArray(st?.Items)) {
                for (const si of st.Items) {
                  if (si?.PartyRef) batchPartyRefs.add(String(si.PartyRef).trim());
                }
              }
            }
          }
        }
        await ensureReferencedPartiesSynced(batchPartyRefs, batchUpdates);

        // Constant-memory lookup of ONLY existing treasuryReceipts matching this batch via PK (collection_key, record_id)
        const batchRcptIds = Array.from(new Set(batch.map((rec) => `sep-rcpt-${rec.sourceId}`)));
        const existingReceiptById = new Map<string, TreasuryReceipt>();
        const existingReceiptBySepId = new Map<string, TreasuryReceipt>();
        if (batchRcptIds.length > 0) {
          const existingRes = await pool.query<{ record_id: string; data: TreasuryReceipt }>(
            `SELECT record_id, data
             FROM app_collection_records
             WHERE collection_key = 'treasuryReceipts'
               AND record_id = ANY($1::text[])`,
            [batchRcptIds]
          );
          for (const row of existingRes.rows) {
            const r = row.data;
            if (!r || typeof r !== 'object') continue;
            if (r.periodId && r.periodId !== activePeriodId) continue;
            existingReceiptById.set(String(row.record_id), r);
            if (r.sepidarSourceId) existingReceiptBySepId.set(String(r.sepidarSourceId), r);
          }
        }

        // Pre-allocate unique ERP receipt numbers in ONE batch for newly created confirmed receipts
        let newReceiptsInBatchCount = 0;
        for (let idxPre = 0; idxPre < batch.length; idxPre++) {
          const rec = batch[idxPre];
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            continue;
          }
          if (resolveDocumentStatusMeaning(rec, statusMap) !== 'confirmed') continue;
          const deterministicRcptId = `sep-rcpt-${rec.sourceId}`;
          const existingPre =
            existingReceiptBySepId.get(rec.sourceId) ?? existingReceiptById.get(deterministicRcptId);
          if (!existingPre || !existingPre.receiptNo) {
            newReceiptsInBatchCount++;
          }
        }
        let allocatedReceiptNos: string[] = [];
        if (newReceiptsInBatchCount > 0) {
          try {
            const batchAlloc = await allocateFormattedDocumentNumbersBatch(
              branchId,
              activePeriodId,
              'treasury_receipt',
              newReceiptsInBatchCount
            );
            allocatedReceiptNos = batchAlloc.docNos;
          } catch (seqErr: any) {
            console.warn('[SepidarAutoSync] Receipt sequence batch fallback:', seqErr?.message || seqErr);
          }
        }
        let allocatedReceiptCursor = 0;

        const batchConfirmedSaleLinks = new Map<string, { receiptId: string; receiptNo: string }>();

        for (let idxR = 0; idxR < batch.length; idxR++) {
          if (idxR > 0 && idxR % 200 === 0) await yieldToEventLoop();
          const rec = batch[idxR];
          const rp = rec.payload || {};
          const deterministicRcptId = `sep-rcpt-${rec.sourceId}`;
          const existingRecPre =
            existingReceiptBySepId.get(rec.sourceId) ?? existingReceiptById.get(deterministicRcptId);
          const fallbackRcptNo =
            existingRecPre?.receiptNo ||
            (rec.docNumber ? `SEP-RCV-${rec.docNumber}` : `SEP-RCV-${rec.sourceId}`);
          const rcptRefs = extractSepidarReceiptSaleRefCandidates(rp);
          const allRcptSaleRefs =
            rcptRefs.directSaleRefs.length > 0
              ? [...rcptRefs.directSaleRefs, ...rcptRefs.voucherRefs]
              : rcptRefs.voucherRefs;

          const registerReceiptSaleLinks = (resolvedId: string, resolvedNo: string, isConfirmed: boolean) => {
            for (const saleRef of allRcptSaleRefs) {
              sepidarReceiptBySaleInvoiceRef.set(saleRef, {
                id: resolvedId,
                receiptNo: resolvedNo,
              });
              if (isConfirmed) {
                batchConfirmedSaleLinks.set(saleRef, { receiptId: resolvedId, receiptNo: resolvedNo });
              }
            }
          };

          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            registerReceiptSaleLinks(deterministicRcptId, fallbackRcptNo, false);
            stats.receipt.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const existingRec =
            existingReceiptBySepId.get(rec.sourceId) ?? existingReceiptById.get(deterministicRcptId);

          if (meaning === 'cancelled') {
            let changed = false;
            if (existingRec && existingRec.status !== 'cancelled') {
              const cancelledRec: TreasuryReceipt = { ...existingRec, status: 'cancelled' };
              existingReceiptById.set(cancelledRec.id, cancelledRec);
              if (cancelledRec.sepidarSourceId) {
                existingReceiptBySepId.set(cancelledRec.sepidarSourceId, cancelledRec);
              }
              markRecordUpsert('treasuryReceipts', cancelledRec);
              changed = true;
            }
            stats.receipt.cancelled++;
            queueStagingUpdate(
              batchUpdates,
              rec,
              {
                matchStatus: 'transferred',
                erpEntityType: 'treasuryReceipt',
                erpRecordId: deterministicRcptId,
                suggestedErpLabel: `دریافت ابطالی ${rec.docNumber || rec.sourceId}`,
                transferResult: 'سند دریافت در سپیدار ابطال شد — وضعیت در خزانه ERP به لغو‌شده تغییر یافت.',
              },
              changed
            );
            continue;
          }

          if (meaning !== 'confirmed') {
            registerReceiptSaleLinks(deterministicRcptId, fallbackRcptNo, false);
            stats.receipt.skipped++;
            continue;
          }

          let partyRef = rp.PartyRef ? String(rp.PartyRef).trim() : '';
          if (!partyRef) {
            for (const sRef of allRcptSaleRefs) {
              if (batchSalePartyMap.has(sRef)) {
                partyRef = batchSalePartyMap.get(sRef) || '';
                if (partyRef) break;
              }
            }
          }
          if (!partyRef && Array.isArray(rp.Settlements)) {
            for (const st of rp.Settlements) {
              if (st?.PartyRef) {
                partyRef = String(st.PartyRef).trim();
                break;
              }
              if (Array.isArray(st?.Items)) {
                for (const si of st.Items) {
                  if (si?.PartyRef) {
                    partyRef = String(si.PartyRef).trim();
                    break;
                  }
                }
                if (partyRef) break;
              }
            }
          }

          const partyInfo = resolvePartyFromRef(
            partyRef,
            String(rp.PartyRealName || rp.OtherPartyName || '').trim() || 'مشتری صندوق سپیدار',
            false
          );

          const allocatedReceiptNo =
            existingRec?.receiptNo ? undefined : allocatedReceiptNos[allocatedReceiptCursor++];

          const built = buildCompositeTreasuryReceiptFromSepidar({
            rec,
            activePeriodId,
            counterpartyId: partyInfo.id,
            counterpartyName: partyInfo.name,
            counterpartyType: partyInfo.type,
            cashDrawerIdBySepidarId,
            posTerminalBySepidarId,
            bankAccountIdBySepidarId,
            fallbackCashDrawerId,
            status: 'confirmed',
            existing: existingRec,
            allocatedReceiptNo,
          });

          registerReceiptSaleLinks(built.id, built.receiptNo, true);

          let mutated = false;
          if (existingRec) {
            if (JSON.stringify(existingRec) !== JSON.stringify(built)) {
              existingReceiptById.set(built.id, built);
              existingReceiptBySepId.set(rec.sourceId, built);
              markRecordUpsert('treasuryReceipts', built);
              stats.receipt.updated++;
              mutated = true;
            } else {
              stats.receipt.skipped++;
            }
          } else {
            existingReceiptById.set(built.id, built);
            existingReceiptBySepId.set(rec.sourceId, built);
            markRecordUpsert('treasuryReceipts', built);
            stats.receipt.created++;
            mutated = true;
          }

          if (mutated || rec.matchStatus !== 'transferred') {
            batchImported.push({
              rec,
              mappedStatus: meaning,
              resolvedRefs: { erpReceiptId: built.id, paymentMethod: built.paymentMethod },
            });
          }
          queueStagingUpdate(
            batchUpdates,
            rec,
            {
              matchStatus: 'transferred',
              erpEntityType: 'treasuryReceipt',
              erpRecordId: built.id,
              suggestedErpLabel: built.receiptNo,
              transferResult: `انتقال خودکار سند دریافت به خزانه‌داری ERP (${built.paymentMethod === 'composite' ? 'ترکیبی چندکاناله' : built.paymentMethod})`,
            },
            mutated
          );
        }

        receiptProcessed += batch.length;
        totalDocsStreamed += batch.length;
        params.onProgress?.(`همگام‌سازی دریافت‌های صندوق: ${receiptProcessed.toLocaleString('fa-IR')} سند...`);
        await flushDirtyCollections();
        await flushStagingAndArchive(batchUpdates, batchImported);

        // Immediately back-link any already-existing `pos_invoices` matched by receipts in this batch
        if (batchConfirmedSaleLinks.size > 0) {
          const linkEntries = Array.from(batchConfirmedSaleLinks.entries());
          for (let iL = 0; iL < linkEntries.length; iL += 500) {
            const slice = linkEntries.slice(iL, iL + 500);
            try {
              await pool.query(
                `UPDATE pos_invoices AS p
                 SET linked_treasury_receipt_id = COALESCE(p.linked_treasury_receipt_id, v.rcpt_id),
                     linked_treasury_receipt_no = COALESCE(p.linked_treasury_receipt_no, v.rcpt_no),
                     paid_total = CASE WHEN NOT p.is_return_doc AND p.status <> 'voided' THEN GREATEST(p.paid_total, p.net_total) ELSE p.paid_total END,
                     credit_balance_rial = CASE WHEN NOT p.is_return_doc AND p.status <> 'voided' THEN 0 ELSE p.credit_balance_rial END,
                     updated_at = NOW()
                 FROM UNNEST($3::text[], $4::text[], $5::text[]) AS v(sale_ref, rcpt_id, rcpt_no)
                 WHERE p.branch_id = $1
                   AND p.period_id = $2
                   AND p.source_system = 'sepidar'
                   AND p.external_source_id = v.sale_ref
                   AND p.status <> 'voided'
                   AND (p.linked_treasury_receipt_id IS NULL OR (NOT p.is_return_doc AND p.credit_balance_rial > 0))`,
                [
                  branchId,
                  activePeriodId,
                  slice.map(([saleRef]) => saleRef),
                  slice.map(([, v]) => v.receiptId),
                  slice.map(([, v]) => v.receiptNo),
                ]
              );
            } catch (backLinkErr: any) {
              console.warn('[SepidarAutoSync] Non-fatal receipt back-link warning:', backLinkErr?.message || backLinkErr);
            }
          }
        }
      });
    }

    // ================================================================
    // PHASE B2: SALE INVOICES -> Unified `pos_invoices` (streams 2,000/batch)
    // ZERO auto-posting of accounting vouchers or warehouse exits!
    // ================================================================
    if (config.syncSaleInvoices) {
      let saleProcessed = 0;
      const saleQuery = buildDocWhereClause('sale_invoice');
      await forEachStagingBatch(saleQuery.whereSql, saleQuery.params, DOC_BATCH_SIZE, async (batch) => {
        const batchUpdates: StagingUpdateItem[] = [];
        const batchImported: ImportedDocUpsertItem[] = [];
        const pendingPosInvoiceUpserts: UpsertExternalPosInvoiceInput[] = [];
        const pendingSaleStagingMeta: Array<{
          rec: StagingRowLite;
          meaning: SepidarMappedStatusMeaning;
          isCancelled: boolean;
          partyId: string | null;
          lineCount: number;
          linkedReceiptId: string | null;
          linkedReceiptNo: string | null;
        }> = [];

        const batchPartyRefs = new Set<string>();
        const batchMissingItemRefs = new Set<string>();
        for (const rec of batch) {
          if (rec.payload?.PartyRef) batchPartyRefs.add(String(rec.payload.PartyRef).trim());
          const rawItems = Array.isArray(rec.payload?.Items) ? rec.payload.Items : [];
          for (const it of rawItems) {
            const ref = String(it?.ItemRef ?? '').trim();
            if (!ref) continue;
            if (!productBySepidarId.has(ref) && !stagingItemMetaBySourceId.has(ref)) {
              batchMissingItemRefs.add(ref);
            }
          }
        }
        await ensureReferencedPartiesSynced(batchPartyRefs, batchUpdates);

        if (batchMissingItemRefs.size > 0) {
          try {
            const refArr = Array.from(batchMissingItemRefs);
            const itemMetaRes = await pool.query<{
              source_id: string;
              erp_record_id: string | null;
              title: string | null;
              name: string | null;
              code: string | null;
              unit_title: string | null;
            }>(
              `SELECT
                 source_id,
                 erp_record_id,
                 NULLIF(TRIM(COALESCE(payload_json->>'Title', '')), '') AS title,
                 NULLIF(TRIM(COALESCE(payload_json->>'Name', '')), '') AS name,
                 NULLIF(TRIM(COALESCE(payload_json->>'Code', '')), '') AS code,
                 NULLIF(TRIM(COALESCE(payload_json->>'UnitTitle', '')), '') AS unit_title
               FROM sepidar_staging_records
               WHERE branch_id = $1 AND entity_type = 'item' AND source_id = ANY($2::text[])`,
              [branchId, refArr]
            );
            for (const r of itemMetaRes.rows) {
              const sid = String(r.source_id || '').trim();
              if (!sid) continue;
              stagingItemMetaBySourceId.set(sid, {
                title: String(r.title || r.name || '').trim(),
                code: String(r.code || '').trim(),
                erpRecordId: r.erp_record_id ? String(r.erp_record_id).trim() : null,
                unit: String(r.unit_title || '').trim(),
              });
            }
          } catch (itemMetaErr: any) {
            console.warn('[SepidarAutoSync] Non-fatal item metadata lookup warning:', itemMetaErr?.message || itemMetaErr);
          }
        }

        for (let idxSale = 0; idxSale < batch.length; idxSale++) {
          if (idxSale > 0 && idxSale % 200 === 0) await yieldToEventLoop();
          const rec = batch[idxSale];
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            stats.sale_invoice.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
          const p = rec.payload || {};
          const itemsArr = Array.isArray(p.Items) ? p.Items : [];
          const partyInfo = resolvePartyFromRef(
            p.PartyRef,
            String(p.PartyRealName || p.OtherPartyName || '').trim() || 'مشتری نقدی صندوق (سپیدار)',
            false
          );
          const customerPhone = extractSepidarPartyPhone(p, partyInfo.phone);
          const { time } = extractSepidarDocTimeAndHour({
            docDate: rec.docDate || p.Date,
            creationDate: p.CreationDate,
            explicitTime: p.Time ?? p.CreationTime ?? p.InvoiceTime,
            lastModDate: p.LastModificationDate || rec.sourceModDate,
          });
          const sepDocNo = rec.docNumber ? `SEP-${rec.docNumber}` : `SEP-${rec.sourceId}`;
          const linkedRcpt = sepidarReceiptBySaleInvoiceRef.get(rec.sourceId) || null;

          if (meaning === 'cancelled') {
            pendingPosInvoiceUpserts.push({
              sourceSystem: 'sepidar',
              sourceLabel: 'سپیدار',
              externalSourceId: rec.sourceId,
              externalSourceCode: rec.docNumber || rec.sourceId,
              invoiceNo: sepDocNo,
              status: 'voided',
              isReturnDoc: Boolean(rec.isReturn),
              saleDate: jalali || periodStartJalali || '1404/01/01',
              saleTime: time,
              customerId: partyInfo.id || null,
              customerCode: partyInfo.code || null,
              customerName: partyInfo.name,
              customerPhone,
              cashierName: 'صندوق سپیدار',
              lines: [],
              payments: [],
              grossTotal: 0,
              discountTotal: 0,
              taxableTotal: 0,
              exemptTotal: 0,
              vatTotal: 0,
              netTotal: 0,
              paidTotal: 0,
              creditBalanceRial: 0,
              notes: 'فاکتور ابطال‌شده در سپیدار',
              linkedTreasuryReceiptId: linkedRcpt?.id || null,
              linkedTreasuryReceiptNo: linkedRcpt?.receiptNo || null,
              useDocSequence: true,
            });
            pendingSaleStagingMeta.push({
              rec,
              meaning,
              isCancelled: true,
              partyId: partyInfo.id || null,
              lineCount: 0,
              linkedReceiptId: linkedRcpt?.id || null,
              linkedReceiptNo: linkedRcpt?.receiptNo || null,
            });
            stats.sale_invoice.cancelled++;
            continue;
          }

          if (meaning !== 'confirmed' && meaning !== 'returned') {
            stats.sale_invoice.skipped++;
            continue;
          }

          if (itemsArr.length === 0) {
            stats.sale_invoice.skipped++;
            continue;
          }

          const isReturnDoc = Boolean(rec.isReturn || meaning === 'returned');
          const posLines: PosInvoiceLine[] = [];
          let grossTotal = 0;
          let discountTotal = 0;
          let vatTotal = 0;
          let netTotal = 0;

          for (let idx = 0; idx < itemsArr.length; idx++) {
            const it = itemsArr[idx];
            const itemRef = String(it?.ItemRef ?? '').trim();
            const stagingItem = itemRef ? stagingItemMetaBySourceId.get(itemRef) : undefined;
            const prod =
              (itemRef ? productBySepidarId.get(itemRef) : undefined) ||
              (stagingItem?.erpRecordId ? productById.get(stagingItem.erpRecordId) : undefined) ||
              (itemRef ? productBySepidarIdAnyPeriod.get(itemRef) : undefined);
            const inlineTitle = String(it?.ItemTitle || it?.ItemName || it?.Title || '').trim();
            const cleanProdName = prod?.name && !prod.name.startsWith('کالای سپیدار') ? prod.name : '';
            const resolvedProductName =
              cleanProdName || inlineTitle || stagingItem?.title || prod?.name || `کالای سپیدار ${itemRef}`;
            const resolvedProductCode =
              prod?.accountId || prod?.code || String(it?.ItemCode || '').trim() || stagingItem?.code || itemRef || 'SEP';
            const resolvedUnit = prod?.unit || String(it?.UnitTitle || '').trim() || stagingItem?.unit || 'عدد';
            const rawQty = Math.abs(Number(it?.Quantity ?? it?.ScaleQuantity ?? 0));
            const qty = Math.round(rawQty * 10000) / 10000;
            const unitPrice = toRialInteger(it?.Fee || 0);
            const lineDiscount = toRialInteger(Math.abs(Number(it?.Discount || 0) + Number(it?.LoyaltyDiscount || 0)));
            const lineVat = toRialInteger(Math.abs(Number(it?.Tax || 0) + Number(it?.Duty || 0)));
            const lineNet = toRialInteger(Math.abs(Number(it?.NetPrice ?? it?.Price ?? 0)));
            const lineGross = toRialInteger(Math.abs(Number(it?.Price ?? qty * unitPrice)));
            if (qty === 0 && lineNet === 0) continue;

            grossTotal += lineGross;
            discountTotal += lineDiscount;
            vatTotal += lineVat;
            netTotal += lineNet;

            posLines.push({
              lineId: `sep-ln-${it?.SaleInvoiceItemID ?? idx + 1}`,
              productId: prod?.id || stagingItem?.erpRecordId || `sep-item-${itemRef || idx + 1}`,
              productCode: resolvedProductCode,
              productName: resolvedProductName,
              saleMode: 'unit',
              unit: resolvedUnit,
              qty,
              baseStockQty: qty,
              unitPrice,
              packagingCost: 0,
              lineGross,
              lineDiscount,
              allocatedInvoiceDiscount: 0,
              totalLineDiscount: lineDiscount,
              vatStatus: lineVat > 0 ? 'taxable' : 'exempt',
              vatRatePercent: lineVat > 0 && lineNet > lineVat ? Math.round((lineVat / (lineNet - lineVat)) * 100) : 0,
              taxableBase: lineVat > 0 ? Math.max(0, lineNet - lineVat) : 0,
              exemptBase: lineVat > 0 ? 0 : lineNet,
              vatAmount: lineVat,
              lineNet,
              unitCogsRial: 0,
              lineCogsRial: 0,
            });
          }

          if (posLines.length > 0) {
            const taxableTotal = posLines.reduce((s, l) => s + l.taxableBase, 0);
            const exemptTotal = posLines.reduce((s, l) => s + l.exemptBase, 0);
            const hasRemainingPrice =
              p.RemainingPrice !== undefined &&
              p.RemainingPrice !== null &&
              String(p.RemainingPrice).trim() !== '' &&
              Number.isFinite(Number(p.RemainingPrice));
            const computedCreditRial = isReturnDoc
              ? 0
              : linkedRcpt
              ? 0
              : hasRemainingPrice
              ? Math.max(0, Math.min(netTotal, toRialInteger(p.RemainingPrice)))
              : netTotal;
            const computedPaidRial = isReturnDoc ? 0 : Math.max(0, netTotal - computedCreditRial);
            pendingPosInvoiceUpserts.push({
              sourceSystem: 'sepidar',
              sourceLabel: 'سپیدار',
              externalSourceId: rec.sourceId,
              externalSourceCode: rec.docNumber || rec.sourceId,
              invoiceNo: sepDocNo,
              status: 'finalized',
              isReturnDoc,
              saleDate: jalali || periodStartJalali || '1404/01/01',
              saleTime: time,
              customerId: partyInfo.id || null,
              customerCode: partyInfo.code || null,
              customerName: partyInfo.name,
              customerPhone,
              cashierName: 'صندوق سپیدار',
              lines: posLines,
              payments: [],
              grossTotal,
              discountTotal,
              taxableTotal,
              exemptTotal,
              vatTotal,
              netTotal,
              paidTotal: computedPaidRial,
              creditBalanceRial: computedCreditRial,
              notes:
                String(p.Description || p.Descriptoin || '').trim() ||
                `فاکتور همگام‌سازی‌شده از سپیدار (شماره ${rec.docNumber || rec.sourceId})`,
              linkedTreasuryReceiptId: linkedRcpt?.id || null,
              linkedTreasuryReceiptNo: linkedRcpt?.receiptNo || null,
              useDocSequence: true,
            });
            pendingSaleStagingMeta.push({
              rec,
              meaning,
              isCancelled: false,
              partyId: partyInfo.id || null,
              lineCount: posLines.length,
              linkedReceiptId: linkedRcpt?.id || null,
              linkedReceiptNo: linkedRcpt?.receiptNo || null,
            });
          }
        }

        if (pendingPosInvoiceUpserts.length > 0) {
          const bulkRes = await upsertExternalPosInvoicesBulk(branchId, activePeriodId, pendingPosInvoiceUpserts, actor);
          const nonCancelledCount = pendingSaleStagingMeta.filter((m) => !m.isCancelled).length;
          const createdNonCancelled = Math.min(bulkRes.createdCount, nonCancelledCount);
          stats.sale_invoice.created += createdNonCancelled;
          stats.sale_invoice.updated += Math.max(0, nonCancelledCount - createdNonCancelled);
          totalPosInvoicesMutated += bulkRes.createdCount + bulkRes.updatedCount;

          for (let iMeta = 0; iMeta < pendingSaleStagingMeta.length; iMeta++) {
            if (iMeta > 0 && iMeta % 300 === 0) await yieldToEventLoop();
            const meta = pendingSaleStagingMeta[iMeta];
            const resolvedId =
              bulkRes.idByExternalSourceId.get(meta.rec.sourceId) ||
              `sep-posinv-${activePeriodId}-${meta.rec.sourceId}`.slice(0, 120);
            const resolvedInvNo =
              bulkRes.invoiceNoByExternalSourceId.get(meta.rec.sourceId) ||
              meta.rec.docNumber ||
              meta.rec.sourceId;
            if (meta.isCancelled) {
              queueStagingUpdate(
                batchUpdates,
                meta.rec,
                {
                  matchStatus: 'transferred',
                  erpEntityType: 'posInvoice',
                  erpRecordId: resolvedId,
                  suggestedErpLabel: `فاکتور ابطالی ${resolvedInvNo}`,
                  transferResult: 'فاکتور فروش ابطالی در سپیدار — در جدول فاکتورها با وضعیت ابطال‌شده ثبت شد.',
                },
                true
              );
            } else {
              if (meta.rec.matchStatus !== 'transferred' || !incrementalOnly) {
                batchImported.push({
                  rec: meta.rec,
                  mappedStatus: meta.meaning,
                  resolvedRefs: {
                    erpCustomerId: meta.partyId,
                    posInvoiceId: resolvedId,
                    lineCount: meta.lineCount,
                    linkedTreasuryReceiptId: meta.linkedReceiptId,
                  },
                });
              }
              queueStagingUpdate(
                batchUpdates,
                meta.rec,
                {
                  matchStatus: 'transferred',
                  erpEntityType: 'posInvoice',
                  erpRecordId: resolvedId,
                  suggestedErpLabel: `فاکتور ${resolvedInvNo}`,
                  transferResult: `انتقال یکپارچه به فاکتورهای فروش ERP (${meta.lineCount} ردیف — بدون سند و بدون خروج انبار خودکار${meta.linkedReceiptNo ? ` · متصل به دریافت ${meta.linkedReceiptNo}` : ''})`,
                },
                meta.rec.matchStatus !== 'transferred'
              );
            }
          }
        }

        saleProcessed += batch.length;
        totalDocsStreamed += batch.length;
        params.onProgress?.(`همگام‌سازی فاکتورهای فروش: ${saleProcessed.toLocaleString('fa-IR')} فاکتور...`);
        await flushDirtyCollections();
        await flushStagingAndArchive(batchUpdates, batchImported);
      });
    }

    // ================================================================
    // PHASE B3: PURCHASE INVOICES -> `purchaseInvoices` (NO stock movement!)
    // ================================================================
    if (config.syncPurchaseInvoices) {
      let purProcessed = 0;
      const purQuery = buildDocWhereClause('purchase_invoice');
      await forEachStagingBatch(purQuery.whereSql, purQuery.params, DOC_BATCH_SIZE, async (batch) => {
        const batchUpdates: StagingUpdateItem[] = [];
        const batchImported: ImportedDocUpsertItem[] = [];
        const batchPartyRefs = new Set<string>();
        for (const rec of batch) {
          if (rec.payload?.PartyRef) {
            const ref = String(rec.payload.PartyRef).trim();
            if (ref) {
              purchasePartyMap.set(rec.sourceId, ref);
              batchPartyRefs.add(ref);
            }
          }
        }
        await ensureReferencedPartiesSynced(batchPartyRefs, batchUpdates);

        // Pre-allocate unique purchase_invoice numbers in ONE batch for new confirmed purchases
        let newPurchasesCount = 0;
        for (let idxPre = 0; idxPre < batch.length; idxPre++) {
          const rec = batch[idxPre];
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            continue;
          }
          if (resolveDocumentStatusMeaning(rec, statusMap) !== 'confirmed') continue;
          const deterministicPurId = `sep-pinv-${rec.sourceId}`;
          const existingIdx =
            purchaseIdxBySepId.get(rec.sourceId) ?? purchaseIdxById.get(deterministicPurId) ?? -1;
          if (existingIdx < 0 || !purchaseInvoices[existingIdx]?.invoiceNumber) {
            newPurchasesCount++;
          }
        }
        let allocatedPurchaseNos: string[] = [];
        if (newPurchasesCount > 0) {
          try {
            const batchAlloc = await allocateFormattedDocumentNumbersBatch(
              branchId,
              activePeriodId,
              'purchase_invoice',
              newPurchasesCount
            );
            allocatedPurchaseNos = batchAlloc.docNos;
          } catch (seqErr: any) {
            console.warn('[SepidarAutoSync] Purchase sequence batch fallback:', seqErr?.message || seqErr);
          }
        }
        let allocatedPurchaseCursor = 0;

        const cancelledPurchaseIndices = new Set<number>();
        for (let idxPu = 0; idxPu < batch.length; idxPu++) {
          if (idxPu > 0 && idxPu % 200 === 0) await yieldToEventLoop();
          const rec = batch[idxPu];
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            stats.purchase_invoice.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const deterministicPurId = `sep-pinv-${rec.sourceId}`;
          const existingIdx =
            purchaseIdxBySepId.get(rec.sourceId) ?? purchaseIdxById.get(deterministicPurId) ?? -1;

          if (meaning === 'cancelled') {
            if (existingIdx >= 0) {
              cancelledPurchaseIndices.add(existingIdx);
              markRecordDelete('purchaseInvoices', purchaseInvoices[existingIdx].id);
            }
            stats.purchase_invoice.cancelled++;
            queueStagingUpdate(batchUpdates, rec, {
              matchStatus: 'transferred',
              erpEntityType: 'purchaseInvoice',
              erpRecordId: deterministicPurId,
              suggestedErpLabel: `فاکتور خرید ابطالی ${rec.docNumber || rec.sourceId}`,
              transferResult: 'فاکتور خرید در سپیدار ابطال شد.',
            });
            continue;
          }
          if (meaning !== 'confirmed') {
            stats.purchase_invoice.skipped++;
            continue;
          }

          const p = rec.payload || {};
          const itemsArr = Array.isArray(p.Items) ? p.Items : [];
          const partyInfo = resolvePartyFromRef(
            p.PartyRef,
            String(p.PartyRealName || '').trim() || 'تأمین‌کننده سپیدار',
            true
          );
          const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
          const existing = existingIdx >= 0 ? purchaseInvoices[existingIdx] : undefined;
          const allocatedPurchaseNo =
            existing?.invoiceNumber ||
            allocatedPurchaseNos[allocatedPurchaseCursor++] ||
            (rec.docNumber ? `SEP-PUR-${rec.docNumber}` : `SEP-PUR-${rec.sourceId}`);

          const built: PurchaseInvoice = {
            ...(existing || {}),
            id: existing?.id || deterministicPurId,
            periodId: activePeriodId,
            supplierId: partyInfo.id || `sep-sup-${String(p.PartyRef || 'unknown')}`,
            supplierName: partyInfo.name,
            date: jalali,
            invoiceNumber: allocatedPurchaseNo,
            totalAmount: Math.max(0, toRialInteger(rec.netAmountRial || rec.totalAmountRial || 0)),
            items: itemsArr.map((it: any) => {
              const itemRef = String(it?.ItemRef ?? '').trim();
              const prod =
                (itemRef ? productBySepidarId.get(itemRef) : undefined) ||
                (itemRef ? productBySepidarIdAnyPeriod.get(itemRef) : undefined);
              return {
                itemId: prod?.id || `sep-prod-${itemRef}`,
                qty: Math.abs(Number(it?.Quantity || 0)),
                price: toRialInteger(it?.Fee ?? it?.MainUnitFee ?? 0),
                packageCount: 1,
              };
            }),
            notes:
              String(p.Description || '').trim() ||
              `فاکتور خرید خودکار از سپیدار (بدون حرکت انبار و بدون سند حسابداری)`,
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: rec.docNumber || rec.sourceId,
          };

          let mutated = false;
          if (existingIdx >= 0) {
            if (JSON.stringify(purchaseInvoices[existingIdx]) !== JSON.stringify(built)) {
              purchaseInvoices[existingIdx] = built;
              markRecordUpsert('purchaseInvoices', built);
              stats.purchase_invoice.updated++;
              mutated = true;
            } else {
              stats.purchase_invoice.skipped++;
            }
          } else {
            const newIdx = purchaseInvoices.push(built) - 1;
            purchaseIdxById.set(built.id, newIdx);
            purchaseIdxBySepId.set(rec.sourceId, newIdx);
            markRecordUpsert('purchaseInvoices', built);
            stats.purchase_invoice.created++;
            mutated = true;
          }

          if (mutated || rec.matchStatus !== 'transferred') {
            batchImported.push({
              rec,
              mappedStatus: meaning,
              resolvedRefs: { erpPurchaseInvoiceId: built.id },
            });
          }
          queueStagingUpdate(
            batchUpdates,
            rec,
            {
              matchStatus: 'transferred',
              erpEntityType: 'purchaseInvoice',
              erpRecordId: built.id,
              suggestedErpLabel: built.invoiceNumber,
              transferResult: 'انتقال خودکار فاکتور خرید به ERP با برچسب سپیدار (بدون انبار و بدون سند)',
            },
            mutated
          );
        }

        if (cancelledPurchaseIndices.size > 0) {
          const kept = purchaseInvoices.filter((_, idx) => !cancelledPurchaseIndices.has(idx));
          purchaseInvoices.length = 0;
          purchaseIdxById.clear();
          purchaseIdxBySepId.clear();
          for (let k = 0; k < kept.length; k++) {
            const item = kept[k];
            purchaseInvoices.push(item);
            if (item.periodId === activePeriodId) {
              purchaseIdxById.set(item.id, k);
              if (item.sepidarSourceId) purchaseIdxBySepId.set(item.sepidarSourceId, k);
            }
          }
        }

        purProcessed += batch.length;
        totalDocsStreamed += batch.length;
        params.onProgress?.(`همگام‌سازی فاکتورهای خرید: ${purProcessed.toLocaleString('fa-IR')} سند...`);
        await flushDirtyCollections();
        await flushStagingAndArchive(batchUpdates, batchImported);
      });
    }

    // ================================================================
    // PHASE B4: PAYMENTS -> `treasuryPayments`
    // ================================================================
    if (config.syncPayments) {
      let payProcessed = 0;
      const payQuery = buildDocWhereClause('payment');
      await forEachStagingBatch(payQuery.whereSql, payQuery.params, DOC_BATCH_SIZE, async (batch) => {
        const batchUpdates: StagingUpdateItem[] = [];
        const batchImported: ImportedDocUpsertItem[] = [];

        const missingPurchaseRefs = new Set<string>();
        for (const rec of batch) {
          const p = rec.payload || {};
          if (!p.PartyRef && p.PurchaseInvoiceRef) {
            const ref = String(p.PurchaseInvoiceRef).trim();
            if (ref && !purchasePartyMap.has(ref)) missingPurchaseRefs.add(ref);
          }
        }
        if (missingPurchaseRefs.size > 0) {
          const refArr = Array.from(missingPurchaseRefs);
          for (let i = 0; i < refArr.length; i += 500) {
            const chunk = refArr.slice(i, i + 500);
            const refRes = await pool.query(
              `SELECT source_id, payload_json->>'PartyRef' AS party_ref
               FROM sepidar_staging_records
               WHERE branch_id = $1 AND entity_type = 'purchase_invoice' AND source_id = ANY($2::text[])`,
              [branchId, chunk]
            );
            for (const r of refRes.rows) {
              if (r.party_ref) purchasePartyMap.set(String(r.source_id), String(r.party_ref).trim());
            }
          }
        }

        const batchPartyRefs = new Set<string>();
        for (const rec of batch) {
          const p = rec.payload || {};
          if (p.PartyRef) batchPartyRefs.add(String(p.PartyRef).trim());
          if (p.PurchaseInvoiceRef && purchasePartyMap.has(String(p.PurchaseInvoiceRef).trim())) {
            batchPartyRefs.add(purchasePartyMap.get(String(p.PurchaseInvoiceRef).trim())!);
          }
        }
        await ensureReferencedPartiesSynced(batchPartyRefs, batchUpdates);

        // Pre-allocate unique treasury_payment numbers in ONE batch for new confirmed payments
        let newPaymentsCount = 0;
        for (let idxPre = 0; idxPre < batch.length; idxPre++) {
          const rec = batch[idxPre];
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            continue;
          }
          if (resolveDocumentStatusMeaning(rec, statusMap) !== 'confirmed') continue;
          const deterministicPayId = `sep-pay-${rec.sourceId}`;
          const existingIdx =
            paymentIdxBySepId.get(rec.sourceId) ?? paymentIdxById.get(deterministicPayId) ?? -1;
          if (existingIdx < 0 || !treasuryPayments[existingIdx]?.paymentNo) {
            newPaymentsCount++;
          }
        }
        let allocatedPaymentNos: string[] = [];
        if (newPaymentsCount > 0) {
          try {
            const batchAlloc = await allocateFormattedDocumentNumbersBatch(
              branchId,
              activePeriodId,
              'treasury_payment',
              newPaymentsCount
            );
            allocatedPaymentNos = batchAlloc.docNos;
          } catch (seqErr: any) {
            console.warn('[SepidarAutoSync] Payment sequence batch fallback:', seqErr?.message || seqErr);
          }
        }
        let allocatedPaymentCursor = 0;

        for (let idxP = 0; idxP < batch.length; idxP++) {
          if (idxP > 0 && idxP % 200 === 0) await yieldToEventLoop();
          const rec = batch[idxP];
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            stats.payment.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const deterministicPayId = `sep-pay-${rec.sourceId}`;
          const existingIdx =
            paymentIdxBySepId.get(rec.sourceId) ?? paymentIdxById.get(deterministicPayId) ?? -1;

          if (meaning === 'cancelled') {
            if (existingIdx >= 0 && treasuryPayments[existingIdx].status !== 'cancelled') {
              treasuryPayments[existingIdx] = { ...treasuryPayments[existingIdx], status: 'cancelled' };
              markRecordUpsert('treasuryPayments', treasuryPayments[existingIdx]);
            }
            stats.payment.cancelled++;
            queueStagingUpdate(batchUpdates, rec, {
              matchStatus: 'transferred',
              erpEntityType: 'treasuryPayment',
              erpRecordId: deterministicPayId,
              suggestedErpLabel: `پرداخت ابطالی ${rec.docNumber || rec.sourceId}`,
              transferResult: 'سند پرداخت در سپیدار ابطال شد.',
            });
            continue;
          }
          if (meaning !== 'confirmed') {
            stats.payment.skipped++;
            continue;
          }

          const p = rec.payload || {};
          let partyRef = p.PartyRef ? String(p.PartyRef).trim() : '';
          if (!partyRef && p.PurchaseInvoiceRef) {
            partyRef = purchasePartyMap.get(String(p.PurchaseInvoiceRef).trim()) || '';
          }
          const partyInfo = resolvePartyFromRef(
            partyRef,
            String(p.PartyRealName || p.OtherPartyName || '').trim() || 'ذینفع پرداخت سپیدار',
            true
          );

          const cashAmt = toRialInteger(p.Cash ?? p.CashAmount ?? 0);
          const draftAmt = toRialInteger(p.DraftAmount ?? 0);
          const chequeAmt = toRialInteger(p.ChequeAmount ?? 0);
          const method: TreasuryPayment['paymentMethod'] =
            chequeAmt > 0 && chequeAmt >= cashAmt && chequeAmt >= draftAmt
              ? 'cheque'
              : draftAmt > 0 && draftAmt >= cashAmt
              ? 'bank_transfer'
              : 'cash';

          const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
          const { shortTime: time } = extractSepidarDocTimeAndHour({
            docDate: rec.docDate || p.Date,
            creationDate: p.CreationDate,
            explicitTime: p.Time ?? p.CreationTime,
            lastModDate: p.LastModificationDate || rec.sourceModDate,
          });
          const existing = existingIdx >= 0 ? treasuryPayments[existingIdx] : undefined;
          const allocatedPaymentNo =
            existing?.paymentNo ||
            allocatedPaymentNos[allocatedPaymentCursor++] ||
            (rec.docNumber ? `SEP-PAY-${rec.docNumber}` : `SEP-PAY-${rec.sourceId}`);

          const built: TreasuryPayment = {
            ...(existing || {}),
            id: existing?.id || deterministicPayId,
            periodId: activePeriodId,
            paymentNo: allocatedPaymentNo,
            date: jalali,
            time,
            beneficiaryType:
              partyInfo.type === 'supplier' ? 'supplier' : partyInfo.type === 'customer' ? 'customer' : 'other',
            beneficiaryId: partyInfo.id,
            beneficiaryName: partyInfo.name,
            paymentMethod: method,
            amount: Math.max(0, toRialInteger(rec.netAmountRial || rec.totalAmountRial || 0)),
            cashDrawerId:
              method === 'cash'
                ? (p.CashRef ? cashDrawerIdBySepidarId.get(String(p.CashRef).trim()) : undefined) || fallbackCashDrawerId
                : undefined,
            bankAccountId:
              method === 'bank_transfer'
                ? p.BankAccountRef
                  ? bankAccountIdBySepidarId.get(String(p.BankAccountRef).trim())
                  : undefined
                : undefined,
            category: 'پرداخت صندوق سپیدار',
            description:
              String(p.Description || '').trim() || `پرداخت خودکار از سپیدار (شماره ${rec.docNumber || rec.sourceId})`,
            registeredBy: 'همگام‌سازی خودکار سپیدار',
            status: 'confirmed',
            createdAt: existing?.createdAt || new Date().toISOString(),
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: rec.docNumber || rec.sourceId,
          };

          let mutated = false;
          if (existingIdx >= 0) {
            if (JSON.stringify(treasuryPayments[existingIdx]) !== JSON.stringify(built)) {
              treasuryPayments[existingIdx] = built;
              markRecordUpsert('treasuryPayments', built);
              stats.payment.updated++;
              mutated = true;
            } else {
              stats.payment.skipped++;
            }
          } else {
            const newIdx = treasuryPayments.push(built) - 1;
            paymentIdxById.set(built.id, newIdx);
            paymentIdxBySepId.set(rec.sourceId, newIdx);
            markRecordUpsert('treasuryPayments', built);
            stats.payment.created++;
            mutated = true;
          }

          if (mutated || rec.matchStatus !== 'transferred') {
            batchImported.push({
              rec,
              mappedStatus: meaning,
              resolvedRefs: { erpPaymentId: built.id },
            });
          }
          queueStagingUpdate(
            batchUpdates,
            rec,
            {
              matchStatus: 'transferred',
              erpEntityType: 'treasuryPayment',
              erpRecordId: built.id,
              suggestedErpLabel: built.paymentNo,
              transferResult: 'انتقال خودکار سند پرداخت به خزانه‌داری ERP با برچسب سپیدار',
            },
            mutated
          );
        }

        payProcessed += batch.length;
        totalDocsStreamed += batch.length;
        params.onProgress?.(`همگام‌سازی پرداخت‌های خزانه: ${payProcessed.toLocaleString('fa-IR')} سند...`);
        await flushDirtyCollections();
        await flushStagingAndArchive(batchUpdates, batchImported);
      });
    }

    // ================================================================
    // PHASE B5: OFFSETTINGS -> `counterpartySettlements`
    // ================================================================
    if (config.syncOffsettings) {
      let offProcessed = 0;
      const offQuery = buildDocWhereClause('offsetting');
      await forEachStagingBatch(offQuery.whereSql, offQuery.params, DOC_BATCH_SIZE, async (batch) => {
        const batchUpdates: StagingUpdateItem[] = [];
        const batchImported: ImportedDocUpsertItem[] = [];
        const batchPartyRefs = new Set<string>();
        for (const rec of batch) {
          if (rec.payload?.DebitPartyRef) batchPartyRefs.add(String(rec.payload.DebitPartyRef).trim());
          if (rec.payload?.CreditPartyRef) batchPartyRefs.add(String(rec.payload.CreditPartyRef).trim());
        }
        await ensureReferencedPartiesSynced(batchPartyRefs, batchUpdates);

        // Pre-allocate unique treasury_settlement numbers in ONE batch for new confirmed offsettings
        let newSettlementsCount = 0;
        for (let idxPre = 0; idxPre < batch.length; idxPre++) {
          const rec = batch[idxPre];
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            continue;
          }
          if (resolveDocumentStatusMeaning(rec, statusMap) !== 'confirmed') continue;
          const deterministicSetId = `sep-set-${rec.sourceId}`;
          const existingIdx =
            settlementIdxBySepId.get(rec.sourceId) ?? settlementIdxById.get(deterministicSetId) ?? -1;
          if (existingIdx < 0 || !counterpartySettlements[existingIdx]?.settlementNo) {
            newSettlementsCount++;
          }
        }
        let allocatedSettlementNos: string[] = [];
        if (newSettlementsCount > 0) {
          try {
            const batchAlloc = await allocateFormattedDocumentNumbersBatch(
              branchId,
              activePeriodId,
              'treasury_settlement',
              newSettlementsCount
            );
            allocatedSettlementNos = batchAlloc.docNos;
          } catch (seqErr: any) {
            console.warn('[SepidarAutoSync] Settlement sequence batch fallback:', seqErr?.message || seqErr);
          }
        }
        let allocatedSettlementCursor = 0;

        for (let idxO = 0; idxO < batch.length; idxO++) {
          if (idxO > 0 && idxO % 200 === 0) await yieldToEventLoop();
          const rec = batch[idxO];
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            stats.offsetting.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const deterministicSetId = `sep-set-${rec.sourceId}`;
          const existingIdx =
            settlementIdxBySepId.get(rec.sourceId) ?? settlementIdxById.get(deterministicSetId) ?? -1;

          if (meaning === 'cancelled') {
            if (existingIdx >= 0 && counterpartySettlements[existingIdx].status !== 'cancelled') {
              counterpartySettlements[existingIdx] = { ...counterpartySettlements[existingIdx], status: 'cancelled' };
              markRecordUpsert('counterpartySettlements', counterpartySettlements[existingIdx]);
            }
            stats.offsetting.cancelled++;
            queueStagingUpdate(batchUpdates, rec, {
              matchStatus: 'transferred',
              erpEntityType: 'counterpartySettlement',
              erpRecordId: deterministicSetId,
              suggestedErpLabel: `تهاتر ابطالی ${rec.docNumber || rec.sourceId}`,
              transferResult: 'سند تهاتر در سپیدار ابطال شد.',
            });
            continue;
          }
          if (meaning !== 'confirmed') {
            stats.offsetting.skipped++;
            continue;
          }

          const p = rec.payload || {};
          const partyInfo = resolvePartyFromRef(
            p.DebitPartyRef || p.CreditPartyRef,
            'طرف‌حساب تهاتر سپیدار',
            false
          );
          const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
          const existing = existingIdx >= 0 ? counterpartySettlements[existingIdx] : undefined;
          const amt = Math.max(0, toRialInteger(rec.netAmountRial || rec.totalAmountRial || p.Amount || 0));
          const allocatedSettlementNo =
            existing?.settlementNo ||
            allocatedSettlementNos[allocatedSettlementCursor++] ||
            (rec.docNumber ? `SEP-SET-${rec.docNumber}` : `SEP-SET-${rec.sourceId}`);

          const built: CounterpartySettlement = {
            ...(existing || {}),
            id: existing?.id || deterministicSetId,
            periodId: activePeriodId,
            settlementNo: allocatedSettlementNo,
            date: jalali,
            partyType: partyInfo.type === 'supplier' ? 'supplier' : 'customer',
            partyId: partyInfo.id || `sep-party-${String(p.DebitPartyRef || p.CreditPartyRef || rec.sourceId)}`,
            partyName: partyInfo.name,
            totalSettledAmount: amt,
            barterAmount: amt,
            notes:
              String(p.Description || p.Descriptoin || '').trim() ||
              `سند تهاتر/تسویه خودکار از سپیدار (شماره ${rec.docNumber || rec.sourceId})`,
            registeredBy: 'همگام‌سازی خودکار سپیدار',
            status: 'completed',
            createdAt: existing?.createdAt || new Date().toISOString(),
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: rec.docNumber || rec.sourceId,
          };

          let mutated = false;
          if (existingIdx >= 0) {
            if (JSON.stringify(counterpartySettlements[existingIdx]) !== JSON.stringify(built)) {
              counterpartySettlements[existingIdx] = built;
              markRecordUpsert('counterpartySettlements', built);
              stats.offsetting.updated++;
              mutated = true;
            } else {
              stats.offsetting.skipped++;
            }
          } else {
            const newIdx = counterpartySettlements.push(built) - 1;
            settlementIdxById.set(built.id, newIdx);
            settlementIdxBySepId.set(rec.sourceId, newIdx);
            markRecordUpsert('counterpartySettlements', built);
            stats.offsetting.created++;
            mutated = true;
          }

          if (mutated || rec.matchStatus !== 'transferred') {
            batchImported.push({
              rec,
              mappedStatus: meaning,
              resolvedRefs: { erpSettlementId: built.id },
            });
          }
          queueStagingUpdate(
            batchUpdates,
            rec,
            {
              matchStatus: 'transferred',
              erpEntityType: 'counterpartySettlement',
              erpRecordId: built.id,
              suggestedErpLabel: built.settlementNo,
              transferResult: 'انتقال خودکار سند تسویه/تهاتر به خزانه‌داری ERP با برچسب سپیدار',
            },
            mutated
          );
        }

        offProcessed += batch.length;
        totalDocsStreamed += batch.length;
        params.onProgress?.(`همگام‌سازی تهاترها: ${offProcessed.toLocaleString('fa-IR')} سند...`);
        await flushDirtyCollections();
        await flushStagingAndArchive(batchUpdates, batchImported);
      });
    }

    // Final flush, receipt-link reconciliation & ONCE-ONLY streaming sales projection rebuild
    await flushDirtyCollections();
    if (totalPosInvoicesMutated > 0) {
      params.onProgress?.('اتصال دریافت‌ها و بازسازی گزارش‌های یکپارچه فروش و بهای تمام‌شده...');
      await rebuildSalesProjectionsFromPosInvoices(branchId, activePeriodId, actor).catch((err) => {
        console.warn('[SepidarAutoSync] Non-fatal unified sales projection rebuild warning:', err?.message || err);
      });
      touchedCollectionsSet.add('salesTransactions');
      touchedCollectionsSet.add('productSales');
    } else if (config.syncReceipts || config.syncSaleInvoices) {
      await reconcileSepidarPosInvoiceReceiptLinks(branchId, activePeriodId).catch((err) => {
        console.warn('[SepidarAutoSync] Non-fatal receipt link reconciliation warning:', err?.message || err);
      });
    }

    const touchedCollections = Array.from(touchedCollectionsSet);
    const skippedExcelOverlapMonths = Array.from(skippedExcelOverlapMonthsSet).sort();
    if (skippedExcelOverlapMonths.length > 0) {
      warnings.push(
        `ماه(های) ${skippedExcelOverlapMonths.join('، ')} به دلیل وجود فروش غیرسپیداری (اکسل) برای جلوگیری از دوباره‌شماری رد شدند.`
      );
    }

    const totalCreated = Object.values(stats).reduce((s, x) => s + x.created, 0);
    const totalUpdated = Object.values(stats).reduce((s, x) => s + x.updated, 0);
    const totalLinked = Object.values(stats).reduce((s, x) => s + x.linked, 0);

    const modeTitleFa =
      mode === 'manual_full'
        ? `بازهمگام‌سازی کامل دوره «${activePeriodName}»`
        : `همگام‌سازی خودکار سپیدار (${activePeriodName})`;

    const message =
      totalCreated === 0 && totalUpdated === 0 && totalLinked === 0 && totalDocsStreamed === 0
        ? incrementalOnly
          ? `همگام‌سازی خودکار سپیدار: هیچ رکورد جدید یا تغییریافته‌ای در دوره «${activePeriodName}» یافت نشد.`
          : `${modeTitleFa} تکمیل شد: هیچ تغییری در بازه این دوره ثبت نشد.`
        : `${modeTitleFa} تکمیل شد: ${totalCreated} ایجاد جدید، ${totalUpdated} بروزرسانی، ${totalLinked} اتصال خودکار${
            skippedInactivePartiesCount > 0 ? ` (${skippedInactivePartiesCount} مشتری بدون مانده و گردش رد شد)` : ''
          }.`;

    return {
      branchId,
      activePeriodId,
      activePeriodName,
      mode,
      affectsInventory: false,
      affectsAccounting: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      stats,
      skippedInactivePartiesCount,
      skippedExcelOverlapMonths,
      touchedCollections,
      warnings,
      message,
    };
  } finally {
    activeAutoSyncLocks.delete(branchId);
    if (pendingIngestResyncBranches.has(branchId)) {
      pendingIngestResyncBranches.delete(branchId);
      scheduleSepidarAutoSyncAfterIngest(branchId);
    }
  }
}
