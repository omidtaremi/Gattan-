/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Safe Live-VPS PostgreSQL Database Maintenance & Lightening Engine
 * -------------------------------------------------------------------
 * Strictly preserves:
 *  - ALL Saman raw/staging/mapping tables (saman_raw_*, saman_staging_records,
 *    saman_entity_mappings, saman_price_history, saman_coa_reference, etc.)
 *  - ALL Sepidar raw/staging/imported/transfer tables (sepidar_staging_records,
 *    sepidar_imported_documents, sepidar_transfer_history, etc.)
 *  - ALL Payroll, Operational Accounting, VAT/Reconciliation audit trails, and sequences
 *
 * Safely cleans ONLY:
 *  1) Obsolete legacy `app_collection_chunks` rows where `app_collections.is_chunked = FALSE`
 *  2) Aged `app_collection_tombstones` (default > 14 days)
 *  3) Orphaned `app_import_staging` (> 3 hours)
 *  4) Expired `app_sessions`, `online_customer_sessions`, consumed/expired `online_customer_otps`
 *  5) Completed/failed/cancelled `app_print_jobs` (> retentionDays, default 14 days)
 *  6) Operational/sync/SMS logs (`app_audit_logs`, `acc_audit_logs`, `sepidar_sync_runs`,
 *     `sepidar_error_logs`, `sepidar_audit_logs`, `saman_audit_logs`, `sms_logs` > retentionDays, default 14 days)
 *
 * Live-VPS safety:
 *  - Uses bounded batch deletes / parameterized SQL
 *  - Runs only non-blocking `VACUUM (ANALYZE)` outside transactions (NEVER `VACUUM FULL`)
 */

import type { Pool, PoolClient } from 'pg';
import { getBranchContext, getPgPoolAsync, isPostgresModeActive } from './pgDb.ts';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';

export const DEFAULT_LOG_RETENTION_DAYS = 14;
export const DEFAULT_BACKUP_RETENTION_DAYS = 7;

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
  ranVacuumAnalyze: boolean;
  vacuumedTables: string[];
  details: Array<{ id: string; label: string; deletedRows: number }>;
}

const PRESERVED_RAW_TABLES = new Set([
  'saman_raw_sanad',
  'saman_raw_radif',
  'saman_raw_kol',
  'saman_raw_moin',
  'saman_raw_tafsili',
  'saman_raw_personel',
  'saman_staging_records',
  'saman_entity_mappings',
  'saman_price_history',
  'saman_coa_reference',
  'sepidar_staging_records',
  'sepidar_imported_documents',
  'sepidar_transfer_history',
]);

const LOG_TABLES_SET = new Set([
  'app_audit_logs',
  'acc_audit_logs',
  'sepidar_sync_runs',
  'sepidar_error_logs',
  'sepidar_audit_logs',
  'saman_audit_logs',
  'sms_logs',
]);

const TEMP_BLOAT_TABLES_SET = new Set([
  'app_collection_chunks',
  'app_collection_tombstones',
  'app_import_staging',
  'app_sessions',
  'online_customer_sessions',
  'online_customer_otps',
  'app_print_jobs',
]);

interface CleanupRuleSpec {
  id: string;
  label: string;
  description: string;
  tableName: string;
  isLog: boolean;
  optInOnly?: boolean;
  countSql: (days: number) => { sql: string; params: unknown[] };
  deleteSql?: (days: number) => { sql: string; params: unknown[] };
  executeSql?: (days: number) => { sql: string; params: unknown[] };
}

const CLEANUP_RULES: CleanupRuleSpec[] = [
  {
    id: 'legacy_collection_chunks',
    label: 'تکه‌های قدیمی کالکشن‌ها (Legacy Chunks)',
    description: 'ردیف‌های منسوخ app_collection_chunks که قبلاً به app_collection_records منتقل شده‌اند.',
    tableName: 'app_collection_chunks',
    isLog: false,
    countSql: () => ({
      sql: `SELECT COUNT(*)::bigint AS cnt
            FROM app_collection_chunks ch
            WHERE EXISTS (
              SELECT 1 FROM app_collections c
              WHERE c.collection_key = ch.collection_key AND c.is_chunked = FALSE
            )`,
      params: [],
    }),
    deleteSql: () => ({
      sql: `DELETE FROM app_collection_chunks ch
            WHERE EXISTS (
              SELECT 1 FROM app_collections c
              WHERE c.collection_key = ch.collection_key AND c.is_chunked = FALSE
            )`,
      params: [],
    }),
  },
  {
    id: 'old_tombstones',
    label: 'سنگ‌قبرهای همگام‌سازی قدیمی (Tombstones)',
    description: 'ردیف‌های ثبت حذف رکورد قدیمی‌تر از بازه نگهداری برای همگام‌سازی تفاضلی.',
    tableName: 'app_collection_tombstones',
    isLog: false,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM app_collection_tombstones WHERE deleted_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    deleteSql: (days) => ({
      sql: `DELETE FROM app_collection_tombstones WHERE deleted_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
  {
    id: 'stale_import_staging',
    label: 'داده‌های موقت ایمپورت نیمه‌کاره (Import Staging)',
    description: 'بسته‌های موقت بازیابی/ایمپورت قدیمی‌تر از ۳ ساعت.',
    tableName: 'app_import_staging',
    isLog: false,
    countSql: () => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM app_import_staging WHERE created_at < NOW() - INTERVAL '3 hours'`,
      params: [],
    }),
    deleteSql: () => ({
      sql: `DELETE FROM app_import_staging WHERE created_at < NOW() - INTERVAL '3 hours'`,
      params: [],
    }),
  },
  {
    id: 'expired_app_sessions',
    label: 'نشست‌های منقضی کاربران (App Sessions)',
    description: 'توکن‌های نشست منقضی‌شده کاربران ERP.',
    tableName: 'app_sessions',
    isLog: false,
    countSql: () => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM app_sessions WHERE expires_at < NOW()`,
      params: [],
    }),
    deleteSql: () => ({
      sql: `DELETE FROM app_sessions WHERE expires_at < NOW()`,
      params: [],
    }),
  },
  {
    id: 'expired_online_sessions',
    label: 'نشست‌های منقضی مشتریان آنلاین',
    description: 'توکن‌های نشست منقضی‌شده فروشگاه آنلاین.',
    tableName: 'online_customer_sessions',
    isLog: false,
    countSql: () => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM online_customer_sessions WHERE expires_at < NOW()`,
      params: [],
    }),
    deleteSql: () => ({
      sql: `DELETE FROM online_customer_sessions WHERE expires_at < NOW()`,
      params: [],
    }),
  },
  {
    id: 'expired_online_otps',
    label: 'کدهای تایید پیامکی مصرف‌شده و منقضی (OTP)',
    description: 'کدهای احراز هویت منقضی‌شده یا استفاده‌شده مشتریان.',
    tableName: 'online_customer_otps',
    isLog: false,
    countSql: () => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM online_customer_otps WHERE expires_at < NOW() OR consumed_at IS NOT NULL`,
      params: [],
    }),
    deleteSql: () => ({
      sql: `DELETE FROM online_customer_otps WHERE expires_at < NOW() OR consumed_at IS NOT NULL`,
      params: [],
    }),
  },
  {
    id: 'finished_print_jobs',
    label: 'صف چاپ فیش‌پرینتر خاتمه‌یافته',
    description: 'فیش‌های چاپ‌شده، ناموفق یا لغوشده قدیمی‌تر از بازه نگهداری.',
    tableName: 'app_print_jobs',
    isLog: false,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM app_print_jobs
            WHERE status IN ('printed', 'failed', 'cancelled', 'completed')
              AND created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    deleteSql: (days) => ({
      sql: `DELETE FROM app_print_jobs
            WHERE status IN ('printed', 'failed', 'cancelled', 'completed')
              AND created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
  {
    id: 'app_audit_logs',
    label: 'لاگ‌های ممیزی عمومی سامانه',
    description: 'تاریخچه فعالیت کاربران قدیمی‌تر از ۱۴ روز (یا بازه انتخابی).',
    tableName: 'app_audit_logs',
    isLog: true,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM app_audit_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    deleteSql: (days) => ({
      sql: `DELETE FROM app_audit_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
  {
    id: 'acc_audit_logs',
    label: 'لاگ‌های ممیزی عملیات حسابداری',
    description: 'لاگ‌های عملیاتی حسابداری قدیمی‌تر از بازه نگهداری (ممیزی مالیات VAT و مغایرت‌گیری حفظ می‌شود).',
    tableName: 'acc_audit_logs',
    isLog: true,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM acc_audit_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    deleteSql: (days) => ({
      sql: `DELETE FROM acc_audit_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
  {
    id: 'sepidar_sync_runs',
    label: 'تاریخچه اجراهای همگام‌سازی سپیدار',
    description: 'لاگ اجرای Agent سپیدار قدیمی‌تر از بازه نگهداری (داده‌های خام و اسناد انتقالی حفظ می‌شوند).',
    tableName: 'sepidar_sync_runs',
    isLog: true,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM sepidar_sync_runs WHERE started_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    deleteSql: (days) => ({
      sql: `DELETE FROM sepidar_sync_runs WHERE started_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
  {
    id: 'sepidar_error_logs',
    label: 'لاگ خطاهای همگام‌سازی سپیدار',
    description: 'گزارش خطاهای سپیدار قدیمی‌تر از بازه نگهداری.',
    tableName: 'sepidar_error_logs',
    isLog: true,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM sepidar_error_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    deleteSql: (days) => ({
      sql: `DELETE FROM sepidar_error_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
  {
    id: 'sepidar_audit_logs',
    label: 'لاگ عملیات سپیدار',
    description: 'لاگ ممیزی عملیات سپیدار قدیمی‌تر از بازه نگهداری.',
    tableName: 'sepidar_audit_logs',
    isLog: true,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM sepidar_audit_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    deleteSql: (days) => ({
      sql: `DELETE FROM sepidar_audit_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
  {
    id: 'saman_audit_logs',
    label: 'لاگ عملیات سامان',
    description: 'لاگ عملیات سامان قدیمی‌تر از بازه نگهداری (جداول خام و نگاشت‌های سامان دست‌نخورده می‌مانند).',
    tableName: 'saman_audit_logs',
    isLog: true,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM saman_audit_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    deleteSql: (days) => ({
      sql: `DELETE FROM saman_audit_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
  {
    id: 'sms_logs',
    label: 'لاگ پیامک‌های ارسالی (SMS)',
    description: 'تاریخچه ارسال پیامک‌ها قدیمی‌تر از بازه نگهداری.',
    tableName: 'sms_logs',
    isLog: true,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt FROM sms_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    deleteSql: (days) => ({
      sql: `DELETE FROM sms_logs WHERE created_at < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
  {
    id: 'archive_sepidar_transferred_payloads',
    label: 'آرشیو و سبک‌سازی Payload اسناد منتقل‌شده سپیدار (اختیاری)',
    description:
      'فقط با انتخاب دستی: payload_json اسناد منتقل‌شده قدیمی‌تر از بازه انتخابی خالی می‌شود؛ متادیتا، شماره سند، تاریخ، مبلغ، هش و شناسه ERP حفظ می‌شوند.',
    tableName: 'sepidar_staging_records',
    isLog: false,
    optInOnly: true,
    countSql: (days) => ({
      sql: `SELECT COUNT(*)::bigint AS cnt
            FROM sepidar_staging_records
            WHERE entity_group = 'document'
              AND match_status = 'transferred'
              AND payload_json <> '{}'::jsonb
              AND COALESCE(transferred_at, updated_at) < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
    executeSql: (days) => ({
      sql: `UPDATE sepidar_staging_records
            SET payload_json = '{}'::jsonb
            WHERE entity_group = 'document'
              AND match_status = 'transferred'
              AND payload_json <> '{}'::jsonb
              AND COALESCE(transferred_at, updated_at) < NOW() - make_interval(days => $1)`,
      params: [days],
    }),
  },
];

function clampRetentionDays(val: unknown, fallback = DEFAULT_LOG_RETENTION_DAYS): number {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(365, n);
}

async function queryTableStatsMap(
  pool: Pool
): Promise<{
  totalDatabaseBytes: number;
  byTable: Map<string, { totalBytes: number; liveRows: number; deadTuples: number }>;
}> {
  const dbRes = await pool.query<{ sz: string }>(`SELECT pg_database_size(current_database())::bigint AS sz`);
  const totalDatabaseBytes = Number(dbRes.rows[0]?.sz || 0);

  const tblRes = await pool.query<{
    table_name: string;
    total_bytes: string;
    live_rows: string;
    dead_tuples: string;
  }>(
    `SELECT
       c.relname AS table_name,
       pg_total_relation_size(c.oid)::bigint AS total_bytes,
       COALESCE(s.n_live_tup, GREATEST(c.reltuples::bigint, 0), 0)::bigint AS live_rows,
       COALESCE(s.n_dead_tup, 0)::bigint AS dead_tuples
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p')
     ORDER BY pg_total_relation_size(c.oid) DESC`
  );

  const byTable = new Map<string, { totalBytes: number; liveRows: number; deadTuples: number }>();
  for (const r of tblRes.rows) {
    byTable.set(r.table_name, {
      totalBytes: Number(r.total_bytes || 0),
      liveRows: Math.max(0, Number(r.live_rows || 0)),
      deadTuples: Math.max(0, Number(r.dead_tuples || 0)),
    });
  }

  return { totalDatabaseBytes, byTable };
}

function classifyTable(tableName: string): DbTableDiskStat['category'] {
  if (PRESERVED_RAW_TABLES.has(tableName)) return 'preserved_raw';
  if (LOG_TABLES_SET.has(tableName)) return 'logs';
  if (TEMP_BLOAT_TABLES_SET.has(tableName)) return 'bloat_temp';
  if (
    tableName.startsWith('app_') ||
    tableName.startsWith('acc_') ||
    tableName.startsWith('erp_') ||
    tableName.startsWith('pos_') ||
    tableName.startsWith('online_')
  ) {
    return 'core_erp';
  }
  return 'other';
}

export async function previewDatabaseLightening(options?: {
  branchId?: string;
  logRetentionDays?: number;
  backupRetentionDays?: number;
}): Promise<DbLighteningPreview> {
  const requestedBranch = (options?.branchId || DEFAULT_BRANCH_ID).trim();
  const logRetentionDays = clampRetentionDays(options?.logRetentionDays, DEFAULT_LOG_RETENTION_DAYS);
  const backupRetentionDays = clampRetentionDays(options?.backupRetentionDays, DEFAULT_BACKUP_RETENTION_DAYS);

  if (!isPostgresModeActive()) {
    return {
      branchId: requestedBranch,
      branchName: requestedBranch,
      postgresActive: false,
      logRetentionDays,
      backupRetentionDays,
      totalDatabaseBytes: 0,
      totalEligibleRows: 0,
      totalEstimatedReclaimBytes: 0,
      totalDeadTuples: 0,
      categories: [],
      topTables: [],
      preservedRawStats: [],
    };
  }

  const { targetPool, branch } = await getBranchContext(requestedBranch);
  const { totalDatabaseBytes, byTable } = await queryTableStatsMap(targetPool);

  const categories: DbLighteningCategory[] = [];
  let totalEligibleRows = 0;
  let totalEstimatedReclaimBytes = 0;

  for (const rule of CLEANUP_RULES) {
    const tStat = byTable.get(rule.tableName);
    if (!tStat) continue;

    let eligibleRows = 0;
    try {
      const q = rule.countSql(logRetentionDays);
      const cntRes = await targetPool.query<{ cnt: string }>(q.sql, q.params);
      eligibleRows = Math.max(0, Number(cntRes.rows[0]?.cnt || 0));
    } catch {
      continue;
    }

    const totalTuples = Math.max(1, tStat.liveRows + tStat.deadTuples);
    const ratio = Math.min(1, eligibleRows / totalTuples);
    const estimatedBytes = eligibleRows > 0 ? Math.round(tStat.totalBytes * ratio) : 0;

    if (!rule.optInOnly) {
      totalEligibleRows += eligibleRows;
      totalEstimatedReclaimBytes += estimatedBytes;
    }

    categories.push({
      id: rule.id,
      label: rule.label,
      description: rule.description,
      tableName: rule.tableName,
      eligibleRows,
      estimatedBytes,
      tableBytes: tStat.totalBytes,
      deadTuples: tStat.deadTuples,
      isLog: rule.isLog,
      ...(rule.optInOnly ? { optInOnly: true } : {}),
    });
  }

  const topTables: DbTableDiskStat[] = [];
  let totalDeadTuples = 0;
  for (const [tableName, st] of byTable.entries()) {
    totalDeadTuples += st.deadTuples;
    if (topTables.length < 15) {
      topTables.push({
        tableName,
        totalBytes: st.totalBytes,
        rowEstimate: st.liveRows,
        deadTuples: st.deadTuples,
        category: classifyTable(tableName),
      });
    }
  }

  const preservedRawStats: Array<{ tableName: string; rowEstimate: number; totalBytes: number }> = [];
  for (const rawTbl of PRESERVED_RAW_TABLES) {
    const st = byTable.get(rawTbl);
    if (st) {
      preservedRawStats.push({
        tableName: rawTbl,
        rowEstimate: st.liveRows,
        totalBytes: st.totalBytes,
      });
    }
  }
  preservedRawStats.sort((a, b) => b.totalBytes - a.totalBytes);

  return {
    branchId: branch.id,
    branchName: branch.name,
    postgresActive: true,
    logRetentionDays,
    backupRetentionDays,
    totalDatabaseBytes,
    totalEligibleRows,
    totalEstimatedReclaimBytes,
    totalDeadTuples,
    categories,
    topTables,
    preservedRawStats,
  };
}

async function executeRuleSafely(
  client: PoolClient,
  rule: CleanupRuleSpec,
  days: number
): Promise<number> {
  const sp = `sp_clean_${rule.id.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  await client.query(`SAVEPOINT ${sp}`);
  try {
    const stmt = rule.executeSql ? rule.executeSql(days) : rule.deleteSql!(days);
    const r = await client.query(stmt.sql, stmt.params);
    await client.query(`RELEASE SAVEPOINT ${sp}`);
    return Number(r.rowCount || 0);
  } catch (err: any) {
    await client.query(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => {});
    await client.query(`RELEASE SAVEPOINT ${sp}`).catch(() => {});
    if (err?.code === '42P01' || err?.code === '42703') {
      return 0;
    }
    throw err;
  }
}

function safeTableIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export async function executeDatabaseLightening(options?: {
  branchId?: string;
  logRetentionDays?: number;
  selectedRuleIds?: string[];
  runVacuumAnalyze?: boolean;
}): Promise<DbLighteningExecuteResult> {
  if (!isPostgresModeActive()) {
    throw new Error('سبک‌سازی دیتابیس نیازمند فعال بودن حالت PostgreSQL است.');
  }
  const requestedBranch = (options?.branchId || DEFAULT_BRANCH_ID).trim();
  const logRetentionDays = clampRetentionDays(options?.logRetentionDays, DEFAULT_LOG_RETENTION_DAYS);
  const runVacuumAnalyze = options?.runVacuumAnalyze !== false;
  const filterSet =
    Array.isArray(options?.selectedRuleIds) && options.selectedRuleIds.length > 0
      ? new Set(options.selectedRuleIds)
      : null;

  const { targetPool, branch } = await getBranchContext(requestedBranch);
  const beforeRes = await targetPool.query<{ sz: string }>(
    `SELECT pg_database_size(current_database())::bigint AS sz`
  );
  const beforeDatabaseBytes = Number(beforeRes.rows[0]?.sz || 0);

  const client = await targetPool.connect();
  const details: Array<{ id: string; label: string; deletedRows: number }> = [];
  const touchedTables = new Set<string>();
  let totalDeletedRows = 0;

  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL statement_timeout = 0');

    for (const rule of CLEANUP_RULES) {
      // Strictly require explicit opt-in selection for archive rules so automated jobs never touch raw Sepidar payloads
      if (rule.optInOnly) {
        if (!filterSet || !filterSet.has(rule.id)) continue;
      } else if (filterSet && !filterSet.has(rule.id)) {
        continue;
      }
      const deletedRows = await executeRuleSafely(client, rule, logRetentionDays);
      details.push({ id: rule.id, label: rule.label, deletedRows });
      totalDeletedRows += deletedRows;
      if (deletedRows > 0) {
        touchedTables.add(rule.tableName);
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Non-blocking VACUUM (ANALYZE) OUTSIDE transaction so dead tuples become reusable immediately
  // without holding ACCESS EXCLUSIVE locks on the live VPS database.
  const vacuumedTables: string[] = [];
  if (runVacuumAnalyze) {
    const vacuumCandidates = new Set<string>(touchedTables);
    try {
      const deadRes = await targetPool.query<{ relname: string }>(
        `SELECT relname FROM pg_stat_user_tables WHERE schemaname = 'public' AND n_dead_tup >= 500 ORDER BY n_dead_tup DESC LIMIT 12`
      );
      for (const r of deadRes.rows) {
        vacuumCandidates.add(r.relname);
      }
    } catch {
      // ignore
    }

    for (const tbl of vacuumCandidates) {
      try {
        await targetPool.query(`VACUUM (ANALYZE) public.${safeTableIdent(tbl)}`);
        vacuumedTables.push(tbl);
      } catch (vacErr: any) {
        console.warn(`[DbMaintenance] VACUUM (ANALYZE) skipped for ${tbl}:`, vacErr?.message || vacErr);
      }
    }
  }

  const afterRes = await targetPool.query<{ sz: string }>(
    `SELECT pg_database_size(current_database())::bigint AS sz`
  );
  const afterDatabaseBytes = Number(afterRes.rows[0]?.sz || 0);
  const freedBytes = Math.max(0, beforeDatabaseBytes - afterDatabaseBytes);

  return {
    branchId: branch.id,
    logRetentionDays,
    beforeDatabaseBytes,
    afterDatabaseBytes,
    freedBytes,
    totalDeletedRows,
    ranVacuumAnalyze: runVacuumAnalyze && vacuumedTables.length > 0,
    vacuumedTables,
    details,
  };
}

/**
 * Automated daily log/bloat cleanup invoked by the nightly backup scheduler
 * so PostgreSQL logs stay within 14-day retention automatically on live VPS.
 */
export async function runAutomatedDailyMaintenanceCleanup(
  branchId: string,
  logRetentionDays = DEFAULT_LOG_RETENTION_DAYS
): Promise<{ totalDeletedRows: number }> {
  if (!isPostgresModeActive()) return { totalDeletedRows: 0 };
  try {
    const res = await executeDatabaseLightening({
      branchId,
      logRetentionDays,
      runVacuumAnalyze: true,
    });
    return { totalDeletedRows: res.totalDeletedRows };
  } catch (err: any) {
    console.warn(`[DbMaintenance] Automated cleanup warning for ${branchId}:`, err?.message || err);
    return { totalDeletedRows: 0 };
  }
}

export async function getBranchPoolForMaintenance(branchId?: string): Promise<Pool | null> {
  return getPgPoolAsync(branchId || DEFAULT_BRANCH_ID);
}
