/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Sepidar POS (DbDasht_data) Isolated PostgreSQL Staging Repository,
 * Matching Engine, Controlled Master-Data Transfer, Isolated Document Archive,
 * Monthly Sales Reconciliation, and Audit Trail.
 *
 * STRICT GUARANTEES:
 * - Automatic ingestion ONLY writes to `sepidar_*` staging tables.
 * - Operational ERP collections (`app_collections`) are NEVER touched by sync.
 * - Master data changes in ERP happen ONLY after explicit user approval.
 * - Approved documents in v1 are committed into `sepidar_imported_documents`
 *   with `affects_inventory = false` and `affects_treasury = false`.
 * - Monetary unit is strictly Rials (BIGINT) with zero ÷10 or ×10 conversion.
 */

import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  getPgPool,
  getPgPoolAsync,
  isPostgresModeActive,
  loadCollectionsFromPg,
  resolveBranchRecord,
  syncCollectionsDeltaToPg,
  type PgUserPublic,
} from './pgDb.ts';
import { broadcastBranchUpdate } from './realtimeHub.ts';
import { normalizePersianSearchParam, pgNormalizePersianSql } from './sqlPersian.ts';
import { getSepidarAgentReleaseManifest } from './sepidarAgentRelease.ts';
import { clawbackCashbackForReturn, evaluateAndAwardSepidarSaleInvoiceCashback } from './cashbackWalletRepo.ts';
import {
  getSepidarAutoSyncConfig,
  saveSepidarAutoSyncConfig,
  runSepidarAutoSyncForBranch,
  scheduleSepidarAutoSyncAfterIngest,
} from './sepidarAutoSyncEngine.ts';
export { getSepidarAutoSyncConfig, saveSepidarAutoSyncConfig, runSepidarAutoSyncForBranch };
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';
import { appendProductSalePriceHistory } from '../shared/productSalePriceHistory.ts';
import {
  SEPIDAR_ALL_ENTITY_TYPES,
  SEPIDAR_DEFAULT_DB_NAME,
  SEPIDAR_DOCUMENT_ENTITY_TYPES,
  SEPIDAR_MASTER_ENTITY_TYPES,
  SEPIDAR_MAX_BATCH_SIZE,
  SEPIDAR_SOURCE_SYSTEM,
  analyzeSepidarItemPayload,
  extractJalaliDateInfo,
  extractReceiptChannelBreakdown,
  extractSearchAmountDigits,
  extractSepidarItemGroupInfo,
  extractSepidarItemSalePriceRial,
  getSepidarEntityGroup,
  isSepidarEntityType,
  maskSensitiveAccountNumber,
  normalizeSepidarSearchText,
  normalizeSyncStartDate,
  resolveSepidarItemUnit,
  sanitizeSepidarPayload,
  toRialInteger,
  type SepidarAccountReviewReport,
  type SepidarAccountReviewRow,
  type SepidarAgentCashMapping,
  type SepidarAgentReleaseInfo,
  type SepidarAgentStockMapping,
  type SepidarAgentSummary,
  type SepidarAgentUpdateStatus,
  type SepidarAuditLogItem,
  type SepidarBackfillRequest,
  type SepidarBatchCreateProductPreviewItem,
  type SepidarBatchCreateProductSkippedItem,
  type SepidarBatchCreateProductsResponse,
  type SepidarCashBoxSettingRecord,
  type SepidarCheckStatus,
  type SepidarCheckpointSummary,
  type SepidarCustomerOption,
  type SepidarCustomerStatementReport,
  type SepidarCustomerStatementRow,
  type SepidarDailyCashBoxLedger,
  type SepidarDailyCashEntryHistoryItem,
  type SepidarDailyControlCheck,
  type SepidarDailyControlCheckRecord,
  type SepidarDailyCreditDebtor,
  type SepidarDailyDashboardReport,
  type SepidarDailyPosActualEntry,
  type SepidarDailyReconciliationHistoryItem,
  type SepidarDailyReconciliationSummary,
  type SepidarDailyDrilldownDoc,
  type SepidarDailyHealthStatus,
  type SepidarDailyPosDeviceBreakdown,
  type SepidarDocumentEntityType,
  type SepidarDocumentTransferPreview,
  type SepidarDuplicateCandidate,
  type SepidarEntityGroup,
  type SepidarEntityType,
  type SepidarErrorLogItem,
  type SepidarFieldDiffItem,
  type SepidarImportedDocumentRecord,
  type SepidarMappedStatusMeaning,
  type SepidarMasterOverrideFields,
  type SepidarMatchStatus,
  type SepidarMissingDocumentItem,
  type SepidarMonthlyControlFigures,
  type SepidarMonthlyReconciliationReport,
  type SepidarPriceHistoryRecord,
  type SepidarProductPriceLinkStatus,
  type SepidarProductPricingProposal,
  type SepidarProductPricingWorkspaceResponse,
  type SepidarProductTitleSyncItem,
  type SepidarProductTitleSyncPreview,
  type SepidarProductTitleSyncSkippedItem,
  type SepidarStagingRecord,
  type SepidarStatusCodeGroup,
  type SepidarStatusMappingRecord,
  type SepidarSuggestedAction,
  type SepidarSyncRunSummary,
  type SepidarTransferHistoryItem,
} from '../shared/sepidarPos.ts';

const AGENT_ONLINE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const ensuredBranches = new Set<string>();
const activeIngestLocks = new Set<string>();

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    if (ba.length !== bb.length || ba.length === 0) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

function stableJsonHash(obj: unknown): string {
  const canonical = JSON.stringify(obj, (_k, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(v).sort()) {
        sorted[key] = (v as Record<string, unknown>)[key];
      }
      return sorted;
    }
    return v;
  });
  return sha256Hex(canonical || 'null');
}

function normalizeText(val: unknown): string {
  return String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\s+/g, ' ');
}

function normalizeCode(val: unknown): string {
  return String(val ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .trim()
    .replace(/\s+/g, '')
    .toLowerCase();
}

function stripLeadingZerosCode(normCode: string): string {
  if (!normCode) return '';
  return normCode.replace(/^0+(?=\d)/, '');
}

function codesEquivalentIgnoringLeadingZeros(a: unknown, b: unknown): boolean {
  const na = normalizeCode(a);
  const nb = normalizeCode(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const sa = stripLeadingZerosCode(na);
  const sb = stripLeadingZerosCode(nb);
  return Boolean(sa && sb && sa === sb);
}

function resolveDateFilterBounds(params?: {
  jalaliDate?: string;
  dateFrom?: string;
  dateTo?: string;
}): { fromIso: string | null; toIso: string | null; fromJalali: string | null; toJalali: string | null } {
  if (!params) return { fromIso: null, toIso: null, fromJalali: null, toJalali: null };
  const single = params.jalaliDate?.trim();
  if (single) {
    try {
      const iso = normalizeSyncStartDate(single);
      if (iso) {
        const j = extractJalaliDateInfo(iso).jalaliDate;
        return { fromIso: iso, toIso: iso, fromJalali: j, toJalali: j };
      }
    } catch {
      // ignore invalid date filter input
    }
  }
  let fromIso: string | null = null;
  let toIso: string | null = null;
  if (params.dateFrom?.trim()) {
    try {
      fromIso = normalizeSyncStartDate(params.dateFrom.trim());
    } catch {
      fromIso = null;
    }
  }
  if (params.dateTo?.trim()) {
    try {
      toIso = normalizeSyncStartDate(params.dateTo.trim());
    } catch {
      toIso = null;
    }
  }
  if (fromIso && toIso && fromIso > toIso) {
    const tmp = fromIso;
    fromIso = toIso;
    toIso = tmp;
  }
  const fromJalali = fromIso ? extractJalaliDateInfo(fromIso).jalaliDate : null;
  const toJalali = toIso ? extractJalaliDateInfo(toIso).jalaliDate : null;
  return { fromIso, toIso, fromJalali, toJalali };
}

function makeStagingId(branchId: string, entityType: SepidarEntityType, sourceId: string): string {
  return `sep_${branchId}_${entityType}_${sourceId}`.slice(0, 180);
}

const SEPIDAR_DDL_FALLBACK = `
CREATE TABLE IF NOT EXISTS sepidar_agents (
  agent_id TEXT PRIMARY KEY,
  agent_name TEXT NOT NULL DEFAULT 'صندوق سپیدار',
  branch_id TEXT NOT NULL,
  branch_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  source_system TEXT NOT NULL DEFAULT 'sepidar',
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  api_key_hash TEXT NOT NULL,
  api_key_prefix TEXT NOT NULL DEFAULT '',
  key_rotated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'active',
  mapped_stocks_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  mapped_cashes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sql_server_status TEXT NOT NULL DEFAULT 'unknown',
  sql_server_message TEXT NOT NULL DEFAULT '',
  erp_connection_status TEXT NOT NULL DEFAULT 'unknown',
  agent_version TEXT NOT NULL DEFAULT '',
  hostname TEXT NOT NULL DEFAULT '',
  sync_interval_sec INTEGER NOT NULL DEFAULT 120,
  sync_start_date TEXT,
  sync_end_date TEXT,
  last_seen_at TIMESTAMPTZ,
  last_successful_sync_at TIMESTAMPTZ,
  last_error TEXT,
  force_sync_requested_at TIMESTAMPTZ,
  backfill_request_json JSONB,
  created_by TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE sepidar_agents ADD COLUMN IF NOT EXISTS sync_start_date TEXT;
ALTER TABLE sepidar_agents ADD COLUMN IF NOT EXISTS sync_end_date TEXT;
ALTER TABLE sepidar_agents ADD COLUMN IF NOT EXISTS agent_build_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE sepidar_agents ADD COLUMN IF NOT EXISTS auto_update_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE sepidar_agents ADD COLUMN IF NOT EXISTS force_update_requested_at TIMESTAMPTZ;
ALTER TABLE sepidar_agents ADD COLUMN IF NOT EXISTS last_update_status TEXT;
ALTER TABLE sepidar_agents ADD COLUMN IF NOT EXISTS last_update_message TEXT;
ALTER TABLE sepidar_agents ADD COLUMN IF NOT EXISTS last_updated_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_sepidar_agents_branch ON sepidar_agents (branch_id, status);
CREATE TABLE IF NOT EXISTS sepidar_sync_checkpoints (
  agent_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  last_mod_date TEXT,
  last_source_id TEXT,
  last_doc_date TEXT,
  last_batch_id TEXT,
  total_received BIGINT NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (agent_id, branch_id, entity_type)
);
CREATE TABLE IF NOT EXISTS sepidar_sync_runs (
  run_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  entity_type TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'incremental',
  status TEXT NOT NULL DEFAULT 'completed',
  received_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  conflict_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_sepidar_sync_runs_branch_started ON sepidar_sync_runs (branch_id, started_at DESC);
CREATE TABLE IF NOT EXISTS sepidar_staging_records (
  id TEXT PRIMARY KEY,
  source_system TEXT NOT NULL DEFAULT 'sepidar',
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  agent_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  entity_group TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_parent_id TEXT,
  source_mod_date TEXT,
  doc_date TEXT,
  jalali_date TEXT,
  jalali_year_month TEXT,
  doc_number TEXT,
  raw_state_code TEXT,
  raw_type_code TEXT,
  raw_sale_type_code TEXT,
  raw_voucher_type_code TEXT,
  is_return BOOLEAN NOT NULL DEFAULT FALSE,
  is_active_in_source BOOLEAN,
  total_amount_rial BIGINT NOT NULL DEFAULT 0,
  net_amount_rial BIGINT NOT NULL DEFAULT 0,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload_hash TEXT NOT NULL,
  version_no INTEGER NOT NULL DEFAULT 1,
  change_history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  match_status TEXT NOT NULL DEFAULT 'new',
  match_reason TEXT,
  suggested_action TEXT,
  suggested_erp_id TEXT,
  suggested_erp_label TEXT,
  erp_entity_type TEXT,
  erp_record_id TEXT,
  diff_summary_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  validation_errors_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  duplicate_candidates_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ,
  approved_by TEXT,
  transferred_at TIMESTAMPTZ,
  transferred_by TEXT,
  transfer_result TEXT,
  rejected_reason TEXT,
  UNIQUE (branch_id, source_system, source_db_name, entity_type, source_id)
);
CREATE INDEX IF NOT EXISTS idx_sepidar_staging_branch_group_type ON sepidar_staging_records (branch_id, entity_group, entity_type, match_status);
CREATE INDEX IF NOT EXISTS idx_sepidar_staging_branch_doc_month ON sepidar_staging_records (branch_id, entity_type, jalali_year_month);
CREATE INDEX IF NOT EXISTS idx_sepidar_staging_updated ON sepidar_staging_records (branch_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS sepidar_status_mappings (
  branch_id TEXT NOT NULL,
  code_group TEXT NOT NULL,
  raw_code TEXT NOT NULL,
  mapped_meaning TEXT NOT NULL DEFAULT 'unmapped',
  label_fa TEXT NOT NULL DEFAULT '',
  is_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, code_group, raw_code)
);
CREATE TABLE IF NOT EXISTS sepidar_imported_documents (
  id TEXT PRIMARY KEY,
  staging_record_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  source_system TEXT NOT NULL DEFAULT 'sepidar',
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  doc_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  doc_number TEXT,
  doc_date TEXT,
  jalali_date TEXT,
  jalali_year_month TEXT,
  is_return BOOLEAN NOT NULL DEFAULT FALSE,
  mapped_status TEXT NOT NULL DEFAULT 'confirmed',
  raw_state_code TEXT,
  total_amount_rial BIGINT NOT NULL DEFAULT 0,
  net_amount_rial BIGINT NOT NULL DEFAULT 0,
  resolved_refs_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  document_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  affects_inventory BOOLEAN NOT NULL DEFAULT FALSE,
  affects_treasury BOOLEAN NOT NULL DEFAULT FALSE,
  approved_by TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  transfer_batch_id TEXT NOT NULL,
  UNIQUE (branch_id, source_system, source_db_name, doc_type, source_id)
);
CREATE INDEX IF NOT EXISTS idx_sepidar_imported_docs_branch_month ON sepidar_imported_documents (branch_id, doc_type, jalali_year_month);
CREATE TABLE IF NOT EXISTS sepidar_transfer_history (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  transfer_batch_id TEXT NOT NULL,
  transfer_scope TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  record_count INTEGER NOT NULL DEFAULT 0,
  total_amount_rial BIGINT NOT NULL DEFAULT 0,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  approved_by TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sepidar_transfer_history_branch ON sepidar_transfer_history (branch_id, approved_at DESC);
CREATE TABLE IF NOT EXISTS sepidar_price_history (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  staging_record_id TEXT NOT NULL,
  source_item_id TEXT NOT NULL,
  source_item_code TEXT,
  source_item_title TEXT NOT NULL,
  erp_product_id TEXT NOT NULL,
  erp_product_name TEXT NOT NULL,
  erp_account_id TEXT,
  previous_sale_price BIGINT NOT NULL DEFAULT 0,
  new_sale_price BIGINT NOT NULL DEFAULT 0,
  price_diff BIGINT NOT NULL DEFAULT 0,
  price_diff_percent DOUBLE PRECISION,
  approved_by TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  batch_id TEXT NOT NULL,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_sepidar_price_history_branch_at ON sepidar_price_history (branch_id, approved_at DESC);
CREATE INDEX IF NOT EXISTS idx_sepidar_price_history_staging ON sepidar_price_history (branch_id, staging_record_id);
CREATE TABLE IF NOT EXISTS sepidar_monthly_control_figures (
  branch_id TEXT NOT NULL,
  jalali_year_month TEXT NOT NULL,
  pos_invoice_count INTEGER,
  pos_gross_sales_rial BIGINT,
  pos_discount_rial BIGINT,
  pos_tax_duty_rial BIGINT,
  pos_net_sales_rial BIGINT,
  pos_returns_rial BIGINT,
  pos_cash_receipts_rial BIGINT,
  pos_card_receipts_rial BIGINT,
  pos_bank_receipts_rial BIGINT,
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, jalali_year_month)
);
CREATE TABLE IF NOT EXISTS sepidar_error_logs (
  id BIGSERIAL PRIMARY KEY,
  branch_id TEXT NOT NULL,
  agent_id TEXT,
  run_id TEXT,
  entity_type TEXT,
  source_id TEXT,
  severity TEXT NOT NULL DEFAULT 'error',
  error_code TEXT NOT NULL DEFAULT 'SYNC_ERROR',
  error_message TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sepidar_error_logs_branch ON sepidar_error_logs (branch_id, created_at DESC);
CREATE TABLE IF NOT EXISTS sepidar_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  branch_id TEXT NOT NULL,
  agent_id TEXT,
  actor_user_id TEXT,
  actor_username TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT,
  target_id TEXT,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sepidar_audit_logs_branch ON sepidar_audit_logs (branch_id, created_at DESC);
CREATE TABLE IF NOT EXISTS sepidar_cash_box_settings (
  branch_id TEXT NOT NULL,
  cash_source_id TEXT NOT NULL,
  cash_title TEXT NOT NULL DEFAULT '',
  opening_balance_rial BIGINT NOT NULL DEFAULT 0,
  opening_balance_date TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, cash_source_id)
);
CREATE TABLE IF NOT EXISTS sepidar_daily_cash_entries (
  branch_id TEXT NOT NULL,
  cash_source_id TEXT NOT NULL,
  entry_date TEXT NOT NULL,
  handed_over_rial BIGINT NOT NULL DEFAULT 0,
  actual_count_rial BIGINT,
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL,
  updated_by_name TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (branch_id, cash_source_id, entry_date)
);
CREATE INDEX IF NOT EXISTS idx_sepidar_daily_cash_entries_branch_date ON sepidar_daily_cash_entries (branch_id, entry_date DESC);
CREATE TABLE IF NOT EXISTS sepidar_daily_reconciliations (
  branch_id TEXT NOT NULL,
  entry_date TEXT NOT NULL,
  pos_actuals_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  bank_actual_rial BIGINT,
  notes TEXT NOT NULL DEFAULT '',
  is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  locked_by TEXT,
  locked_by_name TEXT,
  locked_at TIMESTAMPTZ,
  lock_notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (branch_id, entry_date)
);
CREATE INDEX IF NOT EXISTS idx_sepidar_daily_reconciliations_branch_date ON sepidar_daily_reconciliations (branch_id, entry_date DESC);
`;

async function ensureSepidarTables(pool: Pool, key: string): Promise<void> {
  if (ensuredBranches.has(key)) return;
  await pool.query(SEPIDAR_DDL_FALLBACK);
  ensuredBranches.add(key);
}

async function getPrimarySepidarPool(): Promise<Pool> {
  const p = getPgPool();
  if (!p) throw new Error('پایگاه داده PostgreSQL در سرور متصل نیست.');
  await ensureSepidarTables(p, '__primary__');
  return p;
}

async function getBranchSepidarPool(branchId: string): Promise<Pool> {
  const cleanBranch = String(branchId || '').trim() || DEFAULT_BRANCH_ID;
  const p = await getPgPoolAsync(cleanBranch);
  if (!p) throw new Error('پایگاه داده PostgreSQL شعبه در دسترس نیست.');
  await ensureSepidarTables(p, cleanBranch);
  return p;
}

function mapAgentRow(row: any, branchName?: string): SepidarAgentSummary {
  const lastSeenIso = row.last_seen_at instanceof Date ? row.last_seen_at.toISOString() : row.last_seen_at ? String(row.last_seen_at) : null;
  const online = Boolean(
    lastSeenIso &&
      row.status !== 'revoked' &&
      Date.now() - new Date(lastSeenIso).getTime() <= AGENT_ONLINE_WINDOW_MS
  );
  return {
    agentId: String(row.agent_id),
    agentName: String(row.agent_name || 'صندوق سپیدار'),
    branchId: String(row.branch_id),
    branchName,
    branchConfirmed: Boolean(row.branch_confirmed),
    sourceSystem: 'sepidar',
    sourceDbName: String(row.source_db_name || SEPIDAR_DEFAULT_DB_NAME),
    apiKeyPrefix: String(row.api_key_prefix || ''),
    keyRotatedAt: row.key_rotated_at instanceof Date ? row.key_rotated_at.toISOString() : String(row.key_rotated_at || ''),
    status: (row.status || 'active') as SepidarAgentSummary['status'],
    mappedStocks: Array.isArray(row.mapped_stocks_json) ? row.mapped_stocks_json : [],
    mappedCashes: Array.isArray(row.mapped_cashes_json) ? row.mapped_cashes_json : [],
    sqlServerStatus: (row.sql_server_status || 'unknown') as SepidarAgentSummary['sqlServerStatus'],
    sqlServerMessage: row.sql_server_message ? String(row.sql_server_message) : undefined,
    erpConnectionStatus: (row.erp_connection_status || 'unknown') as SepidarAgentSummary['erpConnectionStatus'],
    agentVersion: row.agent_version ? String(row.agent_version) : undefined,
    agentBuildHash: row.agent_build_hash ? String(row.agent_build_hash) : null,
    autoUpdateEnabled: row.auto_update_enabled === undefined ? true : Boolean(row.auto_update_enabled),
    forceUpdateRequestedAt:
      row.force_update_requested_at instanceof Date
        ? row.force_update_requested_at.toISOString()
        : row.force_update_requested_at
        ? String(row.force_update_requested_at)
        : null,
    lastUpdateStatus: row.last_update_status ? (String(row.last_update_status) as SepidarAgentUpdateStatus) : null,
    lastUpdateMessage: row.last_update_message ? String(row.last_update_message) : null,
    lastUpdatedAt:
      row.last_updated_at instanceof Date
        ? row.last_updated_at.toISOString()
        : row.last_updated_at
        ? String(row.last_updated_at)
        : null,
    hostname: row.hostname ? String(row.hostname) : undefined,
    syncIntervalSec: Number(row.sync_interval_sec || 120),
    syncStartDate: row.sync_start_date ? String(row.sync_start_date) : null,
    syncEndDate: row.sync_end_date ? String(row.sync_end_date) : null,
    online,
    lastSeenAt: lastSeenIso,
    lastSuccessfulSyncAt:
      row.last_successful_sync_at instanceof Date
        ? row.last_successful_sync_at.toISOString()
        : row.last_successful_sync_at
        ? String(row.last_successful_sync_at)
        : null,
    lastError: row.last_error ? String(row.last_error) : null,
    forceSyncRequestedAt:
      row.force_sync_requested_at instanceof Date
        ? row.force_sync_requested_at.toISOString()
        : row.force_sync_requested_at
        ? String(row.force_sync_requested_at)
        : null,
    backfillRequest: row.backfill_request_json || null,
    createdBy: String(row.created_by || 'admin'),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at || ''),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at || ''),
  };
}

function mapStagingRow(row: any): SepidarStagingRecord {
  const entityType = row.entity_type as SepidarEntityType;
  const sourceId = String(row.source_id);
  const docNumber = row.doc_number ? String(row.doc_number) : null;
  const payload: Record<string, any> =
    row.payload_json && typeof row.payload_json === 'object' ? row.payload_json : {};

  let displayTitle = '';
  let sourceCode: string | null = null;
  let sourceBarcode: string | null = null;
  let titleIsBarcode = false;
  let titleBarcodeWarning: string | null = null;

  if (entityType === 'item') {
    const info = analyzeSepidarItemPayload(payload);
    sourceCode = info.code || null;
    sourceBarcode = info.effectiveBarcode || null;
    titleIsBarcode = info.titleIsBarcode;
    titleBarcodeWarning = info.warningFa;
    displayTitle =
      info.cleanTitle ||
      (info.titleIsBarcode
        ? `کالای بدون عنوان متنی (بارکد در Title: ${info.effectiveBarcode})`
        : info.rawTitle || `کالا #${sourceId}`);
  } else if (entityType === 'party') {
    const fullName = [payload.Title, payload.Name || payload.FirstName, payload.LastName]
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .join(' ');
    displayTitle = fullName || `طرف‌حساب #${sourceId}`;
    sourceCode = payload.Code ? String(payload.Code).trim() : null;
  } else if (entityType === 'bank_account') {
    displayTitle =
      String(payload.Title || payload.BankBranchTitle || payload.Owner || '').trim() ||
      `حساب بانکی #${sourceId}`;
    sourceCode = payload.AccountNumberMasked ? String(payload.AccountNumberMasked).trim() : null;
  } else if (entityType === 'pos') {
    displayTitle =
      String(payload.Title || payload.TerminalNumber || payload.TerminalNo || '').trim() ||
      `کارت‌خوان #${sourceId}`;
    sourceCode = String(payload.Code || payload.TerminalNumber || payload.TerminalNo || '').trim() || null;
  } else if (
    entityType === 'bank' ||
    entityType === 'cash' ||
    entityType === 'stock' ||
    entityType === 'payment_type'
  ) {
    displayTitle = String(payload.Title || '').trim() || `#${sourceId}`;
    sourceCode = payload.Code ? String(payload.Code).trim() : null;
  } else {
    displayTitle = docNumber ? `سند شماره ${docNumber}` : `سند #${sourceId}`;
    sourceCode = docNumber;
  }

  return {
    id: String(row.id),
    sourceSystem: 'sepidar',
    sourceDbName: String(row.source_db_name || SEPIDAR_DEFAULT_DB_NAME),
    agentId: String(row.agent_id),
    branchId: String(row.branch_id),
    entityGroup: row.entity_group as SepidarEntityGroup,
    entityType,
    sourceId,
    sourceParentId: row.source_parent_id ? String(row.source_parent_id) : null,
    sourceModDate: row.source_mod_date ? String(row.source_mod_date) : null,
    docDate: row.doc_date ? String(row.doc_date) : null,
    jalaliDate: row.jalali_date ? String(row.jalali_date) : null,
    jalaliYearMonth: row.jalali_year_month ? String(row.jalali_year_month) : null,
    docNumber,
    rawStateCode: row.raw_state_code !== null && row.raw_state_code !== undefined ? String(row.raw_state_code) : null,
    rawTypeCode: row.raw_type_code !== null && row.raw_type_code !== undefined ? String(row.raw_type_code) : null,
    rawSaleTypeCode: row.raw_sale_type_code !== null && row.raw_sale_type_code !== undefined ? String(row.raw_sale_type_code) : null,
    rawVoucherTypeCode: row.raw_voucher_type_code !== null && row.raw_voucher_type_code !== undefined ? String(row.raw_voucher_type_code) : null,
    isReturn: Boolean(row.is_return),
    isActiveInSource: row.is_active_in_source === null || row.is_active_in_source === undefined ? null : Boolean(row.is_active_in_source),
    totalAmountRial: Number(row.total_amount_rial || 0),
    netAmountRial: Number(row.net_amount_rial || 0),
    payload,
    payloadHash: String(row.payload_hash || ''),
    versionNo: Number(row.version_no || 1),
    changeHistory: Array.isArray(row.change_history_json) ? row.change_history_json : [],
    matchStatus: (row.match_status || 'new') as SepidarMatchStatus,
    matchReason: row.match_reason ? String(row.match_reason) : null,
    suggestedAction: (row.suggested_action || null) as SepidarSuggestedAction | null,
    suggestedErpId: row.suggested_erp_id ? String(row.suggested_erp_id) : null,
    suggestedErpLabel: row.suggested_erp_label ? String(row.suggested_erp_label) : null,
    erpEntityType: row.erp_entity_type ? String(row.erp_entity_type) : null,
    erpRecordId: row.erp_record_id ? String(row.erp_record_id) : null,
    diffSummary: Array.isArray(row.diff_summary_json) ? row.diff_summary_json : [],
    validationErrors: Array.isArray(row.validation_errors_json) ? row.validation_errors_json : [],
    duplicateCandidates: Array.isArray(row.duplicate_candidates_json) ? row.duplicate_candidates_json : [],
    receivedAt: row.received_at instanceof Date ? row.received_at.toISOString() : String(row.received_at || ''),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at || ''),
    approvedAt: row.approved_at instanceof Date ? row.approved_at.toISOString() : row.approved_at ? String(row.approved_at) : null,
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    transferredAt: row.transferred_at instanceof Date ? row.transferred_at.toISOString() : row.transferred_at ? String(row.transferred_at) : null,
    transferredBy: row.transferred_by ? String(row.transferred_by) : null,
    transferResult: row.transfer_result ? String(row.transfer_result) : null,
    rejectedReason: row.rejected_reason ? String(row.rejected_reason) : null,
    displayTitle,
    sourceCode,
    sourceBarcode,
    titleIsBarcode,
    titleBarcodeWarning,
  };
}

export async function writeSepidarAuditLog(params: {
  branchId: string;
  agentId?: string | null;
  actorUserId?: string | null;
  actorUsername: string;
  action: string;
  entityType?: string | null;
  targetId?: string | null;
  details?: Record<string, unknown>;
  ipAddress?: string | null;
}): Promise<void> {
  if (!isPostgresModeActive()) return;
  try {
    const pool = await getBranchSepidarPool(params.branchId);
    // Strip any accidental sensitive key from audit details
    const safeDetails: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params.details || {})) {
      if (/pass|secret|key|token|accountnumber|cardno|shaba|iban/i.test(k)) continue;
      safeDetails[k] = v;
    }
    await pool.query(
      `INSERT INTO sepidar_audit_logs
        (branch_id, agent_id, actor_user_id, actor_username, action, entity_type, target_id, details_json, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        params.branchId,
        params.agentId || null,
        params.actorUserId || null,
        params.actorUsername,
        params.action,
        params.entityType || null,
        params.targetId || null,
        JSON.stringify(safeDetails),
        params.ipAddress || null,
      ]
    );
  } catch (err) {
    console.warn('[SepidarAudit] Notice:', (err as Error)?.message || err);
  }
}

export async function writeSepidarErrorLog(params: {
  branchId: string;
  agentId?: string | null;
  runId?: string | null;
  entityType?: string | null;
  sourceId?: string | null;
  severity?: 'info' | 'warning' | 'error';
  errorCode: string;
  errorMessage: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  if (!isPostgresModeActive()) return;
  try {
    const pool = await getBranchSepidarPool(params.branchId);
    const safeDetails: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params.details || {})) {
      if (/pass|secret|key|token|accountnumber|cardno|shaba|iban/i.test(k)) continue;
      safeDetails[k] = v;
    }
    await pool.query(
      `INSERT INTO sepidar_error_logs
        (branch_id, agent_id, run_id, entity_type, source_id, severity, error_code, error_message, details_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        params.branchId,
        params.agentId || null,
        params.runId || null,
        params.entityType || null,
        params.sourceId || null,
        params.severity || 'error',
        params.errorCode,
        params.errorMessage.slice(0, 1000),
        JSON.stringify(safeDetails),
      ]
    );
  } catch (err) {
    console.warn('[SepidarErrorLog] Notice:', (err as Error)?.message || err);
  }
}

/* ============================================================================
 * 1. AGENT REGISTRY, KEY MANAGEMENT & SERVER-SIDE BRANCH BINDING
 * ============================================================================ */

export async function createSepidarAgent(params: {
  agentName: string;
  branchId: string;
  branchConfirmed?: boolean;
  sourceDbName?: string;
  syncIntervalSec?: number;
  syncStartDate?: string | null;
  syncEndDate?: string | null;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{ agent: SepidarAgentSummary; plainApiKey: string }> {
  const primaryPool = await getPrimarySepidarPool();
  const branch = await resolveBranchRecord(params.branchId);
  const agentId = `sep-agt-${crypto.randomBytes(6).toString('hex')}`;
  const plainApiKey = `sep_live_${crypto.randomBytes(28).toString('hex')}`;
  const keyHash = sha256Hex(plainApiKey);
  const keyPrefix = plainApiKey.slice(0, 14);
  const sourceDbName = String(params.sourceDbName || SEPIDAR_DEFAULT_DB_NAME).trim() || SEPIDAR_DEFAULT_DB_NAME;
  const syncIntervalSec = Math.max(30, Math.min(86400, Math.floor(Number(params.syncIntervalSec || 120))));
  const syncStartDate = normalizeSyncStartDate(params.syncStartDate);
  const syncEndDate = normalizeSyncStartDate(params.syncEndDate);
  if (syncStartDate && syncEndDate && syncStartDate > syncEndDate) {
    throw new Error('تاریخ شروع انتقال نمی‌تواند از تاریخ پایان انتقال بزرگ‌تر باشد.');
  }
  const branchConfirmed = Boolean(params.branchConfirmed);
  const status = branchConfirmed ? 'active' : 'pending_branch';

  const { rows } = await primaryPool.query(
    `INSERT INTO sepidar_agents
      (agent_id, agent_name, branch_id, branch_confirmed, source_system, source_db_name,
       api_key_hash, api_key_prefix, status, sync_interval_sec, sync_start_date, sync_end_date, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING *`,
    [
      agentId,
      String(params.agentName || `صندوق سپیدار - ${branch.name}`).trim().slice(0, 120),
      branch.id,
      branchConfirmed,
      SEPIDAR_SOURCE_SYSTEM,
      sourceDbName,
      keyHash,
      keyPrefix,
      status,
      syncIntervalSec,
      syncStartDate,
      syncEndDate,
      params.actor.username,
    ]
  );

  await writeSepidarAuditLog({
    branchId: branch.id,
    agentId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'agent_created',
    entityType: 'agent',
    targetId: agentId,
    details: { branchId: branch.id, branchConfirmed, sourceDbName, syncIntervalSec, syncStartDate, syncEndDate },
    ipAddress: params.ipAddress,
  });

  return {
    agent: mapAgentRow(rows[0], branch.name),
    plainApiKey,
  };
}

export async function rotateSepidarAgentKey(params: {
  agentId: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{ agent: SepidarAgentSummary; plainApiKey: string }> {
  const primaryPool = await getPrimarySepidarPool();
  const plainApiKey = `sep_live_${crypto.randomBytes(28).toString('hex')}`;
  const keyHash = sha256Hex(plainApiKey);
  const keyPrefix = plainApiKey.slice(0, 14);

  const { rows } = await primaryPool.query(
    `UPDATE sepidar_agents
     SET api_key_hash = $2, api_key_prefix = $3, key_rotated_at = NOW(), updated_at = NOW()
     WHERE agent_id = $1
     RETURNING *`,
    [params.agentId, keyHash, keyPrefix]
  );
  if (rows.length === 0) {
    throw new Error('عامل ویندوزی با این شناسه یافت نشد.');
  }
  const branch = await resolveBranchRecord(rows[0].branch_id);

  await writeSepidarAuditLog({
    branchId: branch.id,
    agentId: params.agentId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'agent_key_rotated',
    entityType: 'agent',
    targetId: params.agentId,
    details: { keyPrefix },
    ipAddress: params.ipAddress,
  });

  return {
    agent: mapAgentRow(rows[0], branch.name),
    plainApiKey,
  };
}

export async function deleteSepidarAgent(params: {
  agentId: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{ deletedAgentId: string; agentName: string; branchId: string }> {
  const cleanId = String(params.agentId || '').trim();
  if (!cleanId) {
    throw new Error('شناسه عامل ویندوزی نامعتبر است.');
  }
  const primaryPool = await getPrimarySepidarPool();
  const { rows } = await primaryPool.query(
    `DELETE FROM sepidar_agents WHERE agent_id = $1 RETURNING agent_id, agent_name, branch_id`,
    [cleanId]
  );
  if (rows.length === 0) {
    throw new Error('عامل ویندوزی با این شناسه یافت نشد.');
  }
  const deleted = rows[0];
  const branchId = String(deleted.branch_id || DEFAULT_BRANCH_ID);
  const agentName = String(deleted.agent_name || cleanId);

  try {
    const branchPool = await getBranchSepidarPool(branchId);
    await branchPool.query(`DELETE FROM sepidar_checkpoints WHERE agent_id = $1`, [cleanId]);
  } catch {
    // non-fatal if branch checkpoint cleanup fails
  }

  await writeSepidarAuditLog({
    branchId,
    agentId: cleanId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'agent_deleted',
    entityType: 'agent',
    targetId: cleanId,
    details: { agentName },
    ipAddress: params.ipAddress,
  });

  return {
    deletedAgentId: cleanId,
    agentName,
    branchId,
  };
}

export async function authenticateSepidarAgent(
  agentId: string,
  providedKey: string
): Promise<{ ok: boolean; agent?: SepidarAgentSummary; error?: string }> {
  const cleanId = String(agentId || '').trim();
  const cleanKey = String(providedKey || '').trim();
  if (!cleanId || !cleanKey) {
    return { ok: false, error: 'شناسه عامل یا کلید احراز هویت ارسال نشده است.' };
  }
  const primaryPool = await getPrimarySepidarPool();
  const { rows } = await primaryPool.query(
    'SELECT * FROM sepidar_agents WHERE agent_id = $1 LIMIT 1',
    [cleanId]
  );
  if (rows.length === 0) {
    return { ok: false, error: 'عامل ویندوزی در سامانه ثبت نشده است.' };
  }
  const row = rows[0];
  if (row.status === 'revoked') {
    return { ok: false, error: 'دسترسی این عامل لغو شده است.' };
  }
  const expectedHash = String(row.api_key_hash || '');
  const providedHash = sha256Hex(cleanKey);
  if (!timingSafeHexEqual(expectedHash, providedHash)) {
    return { ok: false, error: 'کلید احراز هویت عامل نامعتبر است.' };
  }
  const branch = await resolveBranchRecord(row.branch_id);
  return { ok: true, agent: mapAgentRow(row, branch.name) };
}

export async function confirmAgentBranchFromSetup(params: {
  agentId: string;
  branchId: string;
  sourceDbName?: string;
  syncStartDate?: string | null;
  mappedStocks?: SepidarAgentStockMapping[];
  mappedCashes?: SepidarAgentCashMapping[];
  hostname?: string;
  agentVersion?: string;
  ipAddress?: string;
}): Promise<SepidarAgentSummary> {
  const primaryPool = await getPrimarySepidarPool();
  const existingRes = await primaryPool.query(
    'SELECT * FROM sepidar_agents WHERE agent_id = $1 LIMIT 1',
    [params.agentId]
  );
  if (existingRes.rows.length === 0) {
    throw new Error('عامل ویندوزی یافت نشد.');
  }
  const existing = existingRes.rows[0];
  const targetBranch = await resolveBranchRecord(params.branchId);
  if (!targetBranch || targetBranch.isActive === false) {
    throw new Error('شعبه انتخاب‌شده معتبر یا فعال نیست.');
  }

  // Once branch is confirmed, agent setup cannot silently switch branches — only ERP Admin can!
  if (existing.branch_confirmed && existing.branch_id !== targetBranch.id) {
    throw new Error(
      'شعبه این عامل قبلاً تایید و قفل شده است. تغییر شعبه فقط از پنل مدیریتی ERP با تایید مدیر مجاز است.'
    );
  }

  const cleanDbName = String(params.sourceDbName || existing.source_db_name || SEPIDAR_DEFAULT_DB_NAME).trim();
  if (!cleanDbName || !/^[A-Za-z0-9_.-]{1,128}$/.test(cleanDbName)) {
    throw new Error('نام دیتابیس مبدأ نامعتبر است.');
  }

  const hasSyncStartInput = params.syncStartDate !== undefined;
  const normalizedStartDate = hasSyncStartInput
    ? normalizeSyncStartDate(params.syncStartDate)
    : existing.sync_start_date || null;
  const hasSyncEndInput = (params as any).syncEndDate !== undefined;
  const normalizedEndDate = hasSyncEndInput
    ? normalizeSyncStartDate((params as any).syncEndDate)
    : existing.sync_end_date || null;
  if (normalizedStartDate && normalizedEndDate && normalizedStartDate > normalizedEndDate) {
    throw new Error('تاریخ شروع انتقال نمی‌تواند از تاریخ پایان انتقال بزرگ‌تر باشد.');
  }

  const nextStatus = existing.status === 'paused' ? 'paused' : 'active';
  const { rows } = await primaryPool.query(
    `UPDATE sepidar_agents
     SET branch_id = $2,
         branch_confirmed = TRUE,
         source_db_name = $3,
         status = $4,
         mapped_stocks_json = COALESCE($5::jsonb, mapped_stocks_json),
         mapped_cashes_json = COALESCE($6::jsonb, mapped_cashes_json),
         hostname = COALESCE(NULLIF($7, ''), hostname),
         agent_version = COALESCE(NULLIF($8, ''), agent_version),
         sync_start_date = $9,
         sync_end_date = $10,
         erp_connection_status = 'connected',
         last_seen_at = NOW(),
         updated_at = NOW()
     WHERE agent_id = $1
     RETURNING *`,
    [
      params.agentId,
      targetBranch.id,
      cleanDbName,
      nextStatus,
      params.mappedStocks ? JSON.stringify(params.mappedStocks) : null,
      params.mappedCashes ? JSON.stringify(params.mappedCashes) : null,
      String(params.hostname || '').slice(0, 120),
      String(params.agentVersion || '').slice(0, 40),
      normalizedStartDate,
      normalizedEndDate,
    ]
  );

  await writeSepidarAuditLog({
    branchId: targetBranch.id,
    agentId: params.agentId,
    actorUsername: `agent:${params.agentId}`,
    action: 'agent_branch_confirmed',
    entityType: 'agent',
    targetId: params.agentId,
    details: {
      branchId: targetBranch.id,
      branchName: targetBranch.name,
      syncStartDate: normalizedStartDate,
      syncEndDate: normalizedEndDate,
      mappedStocksCount: params.mappedStocks?.length || 0,
      mappedCashesCount: params.mappedCashes?.length || 0,
    },
    ipAddress: params.ipAddress,
  });

  return mapAgentRow(rows[0], targetBranch.name);
}

export async function updateSepidarAgentAdmin(params: {
  agentId: string;
  actor: PgUserPublic;
  isAdmin: boolean;
  agentName?: string;
  status?: 'active' | 'paused' | 'revoked';
  branchId?: string;
  confirmBranchChange?: boolean;
  syncIntervalSec?: number;
  syncStartDate?: string | null;
  syncEndDate?: string | null;
  resetDocumentCheckpoints?: boolean;
  resetPartyCheckpoint?: boolean;
  resetAllCheckpoints?: boolean;
  resetEntityTypes?: SepidarEntityType[];
  mappedStocks?: SepidarAgentStockMapping[];
  mappedCashes?: SepidarAgentCashMapping[];
  requestManualSync?: boolean;
  autoUpdateEnabled?: boolean;
  requestSelfUpdate?: boolean;
  backfillRequest?: Omit<SepidarBackfillRequest, 'requestedBy' | 'requestedAt' | 'status'> | null;
  ipAddress?: string;
}): Promise<SepidarAgentSummary> {
  const primaryPool = await getPrimarySepidarPool();
  const existingRes = await primaryPool.query(
    'SELECT * FROM sepidar_agents WHERE agent_id = $1 LIMIT 1',
    [params.agentId]
  );
  if (existingRes.rows.length === 0) {
    throw new Error('عامل ویندوزی یافت نشد.');
  }
  const existing = existingRes.rows[0];
  let nextBranchId = String(existing.branch_id);
  let nextBranchConfirmed = Boolean(existing.branch_confirmed);

  if (params.branchId && params.branchId !== existing.branch_id) {
    if (!params.isAdmin) {
      throw new Error('تغییر شعبه متصل به عامل فقط برای مدیر ارشد مجاز است.');
    }
    if (!params.confirmBranchChange) {
      throw new Error('برای تغییر شعبه عامل، تایید صریح کاربر الزامی است.');
    }
    const targetBranch = await resolveBranchRecord(params.branchId);
    if (!targetBranch || targetBranch.isActive === false) {
      throw new Error('شعبه مقصد معتبر یا فعال نیست.');
    }
    nextBranchId = targetBranch.id;
    nextBranchConfirmed = true;
  }

  if ((params.autoUpdateEnabled !== undefined || params.requestSelfUpdate) && !params.isAdmin) {
    throw new Error('مدیریت به‌روزرسانی خودکار سرویس ویندوزی فقط برای مدیر ارشد مجاز است.');
  }

  const nextStatus = params.status || existing.status;
  const nextAutoUpdateEnabled =
    params.autoUpdateEnabled !== undefined
      ? Boolean(params.autoUpdateEnabled)
      : existing.auto_update_enabled === undefined
      ? true
      : Boolean(existing.auto_update_enabled);
  const nextInterval =
    params.syncIntervalSec !== undefined
      ? Math.max(30, Math.min(86400, Math.floor(Number(params.syncIntervalSec))))
      : Number(existing.sync_interval_sec || 120);

  const prevSyncStartDate = existing.sync_start_date ? String(existing.sync_start_date) : null;
  const hasSyncStartUpdate = params.syncStartDate !== undefined;
  const nextSyncStartDate = hasSyncStartUpdate
    ? normalizeSyncStartDate(params.syncStartDate)
    : prevSyncStartDate;

  const prevSyncEndDate = existing.sync_end_date ? String(existing.sync_end_date) : null;
  const hasSyncEndUpdate = params.syncEndDate !== undefined;
  const nextSyncEndDate = hasSyncEndUpdate
    ? normalizeSyncStartDate(params.syncEndDate)
    : prevSyncEndDate;

  if (nextSyncStartDate && nextSyncEndDate && nextSyncStartDate > nextSyncEndDate) {
    throw new Error('تاریخ شروع انتقال نمی‌تواند از تاریخ پایان انتقال بزرگ‌تر باشد.');
  }

  // If the configured sync date window widened (start moved earlier/cleared or end moved later/cleared),
  // automatically reset document checkpoints so historical rows inside the expanded range are never skipped.
  const startExpanded =
    hasSyncStartUpdate &&
    prevSyncStartDate !== nextSyncStartDate &&
    ((prevSyncStartDate !== null && nextSyncStartDate === null) ||
      (prevSyncStartDate !== null && nextSyncStartDate !== null && nextSyncStartDate < prevSyncStartDate));
  const endExpanded =
    hasSyncEndUpdate &&
    prevSyncEndDate !== nextSyncEndDate &&
    ((prevSyncEndDate !== null && nextSyncEndDate === null) ||
      (prevSyncEndDate !== null && nextSyncEndDate !== null && nextSyncEndDate > prevSyncEndDate));
  const effectiveResetDocumentCheckpoints = Boolean(
    params.resetDocumentCheckpoints || startExpanded || endExpanded
  );

  const sanitizedResetEntityTypes: SepidarEntityType[] = Array.isArray(params.resetEntityTypes)
    ? Array.from(
        new Set(
          params.resetEntityTypes.filter((t): t is SepidarEntityType =>
            typeof t === 'string' && isSepidarEntityType(t)
          )
        )
      )
    : [];

  let nextBackfill: SepidarBackfillRequest | null | undefined = undefined;
  if (params.backfillRequest === null) {
    nextBackfill = null;
  } else if (params.backfillRequest) {
    const normalizedFrom = normalizeSyncStartDate(params.backfillRequest.fromDate);
    const normalizedTo = normalizeSyncStartDate(params.backfillRequest.toDate);
    if (!normalizedFrom || !normalizedTo) {
      throw new Error('برای دریافت تاریخی (Backfill)، وارد کردن هر دو تاریخ شروع و پایان الزامی است.');
    }
    if (normalizedFrom > normalizedTo) {
      throw new Error('تاریخ شروع دریافت تاریخی نمی‌تواند از تاریخ پایان بزرگ‌تر باشد.');
    }
    const entityTypes = (params.backfillRequest.entityTypes || SEPIDAR_DOCUMENT_ENTITY_TYPES).filter(
      (t): t is SepidarDocumentEntityType => (SEPIDAR_DOCUMENT_ENTITY_TYPES as string[]).includes(t)
    );
    if (entityTypes.length === 0) {
      throw new Error('حداقل یک نوع سند باید برای دریافت تاریخی انتخاب شود.');
    }
    nextBackfill = {
      fromDate: normalizedFrom,
      toDate: normalizedTo,
      entityTypes,
      requestedBy: params.actor.username,
      requestedAt: new Date().toISOString(),
      status: 'pending',
    };
  }

  const shouldTriggerManualSync = Boolean(
    params.requestManualSync ||
      effectiveResetDocumentCheckpoints ||
      params.resetPartyCheckpoint ||
      params.resetAllCheckpoints ||
      sanitizedResetEntityTypes.length > 0
  );

  const { rows } = await primaryPool.query(
    `UPDATE sepidar_agents
     SET agent_name = COALESCE(NULLIF($2, ''), agent_name),
         branch_id = $3,
         branch_confirmed = $4,
         status = $5,
         sync_interval_sec = $6,
         sync_start_date = $7,
         sync_end_date = $15,
         mapped_stocks_json = COALESCE($8::jsonb, mapped_stocks_json),
         mapped_cashes_json = COALESCE($9::jsonb, mapped_cashes_json),
         force_sync_requested_at = CASE WHEN $10::boolean THEN NOW() ELSE force_sync_requested_at END,
         backfill_request_json = CASE WHEN $11::boolean THEN $12::jsonb ELSE backfill_request_json END,
         auto_update_enabled = $13,
         force_update_requested_at = CASE WHEN $14::boolean THEN NOW() ELSE force_update_requested_at END,
         updated_at = NOW()
     WHERE agent_id = $1
     RETURNING *`,
    [
      params.agentId,
      params.agentName ? params.agentName.trim().slice(0, 120) : '',
      nextBranchId,
      nextBranchConfirmed,
      nextStatus,
      nextInterval,
      nextSyncStartDate,
      params.mappedStocks ? JSON.stringify(params.mappedStocks) : null,
      params.mappedCashes ? JSON.stringify(params.mappedCashes) : null,
      shouldTriggerManualSync,
      nextBackfill !== undefined,
      nextBackfill === null ? null : JSON.stringify(nextBackfill),
      nextAutoUpdateEnabled,
      Boolean(params.requestSelfUpdate),
      nextSyncEndDate,
    ]
  );

  // If user requested full re-read of data according to configured date range (resets all checkpoints)
  if (params.resetAllCheckpoints) {
    const branchPool = await getBranchSepidarPool(nextBranchId);
    await branchPool.query(
      `DELETE FROM sepidar_sync_checkpoints
       WHERE agent_id = $1 AND branch_id = $2`,
      [params.agentId, nextBranchId]
    );
  } else {
    const targetsToReset = new Set<SepidarEntityType>(sanitizedResetEntityTypes);
    if (effectiveResetDocumentCheckpoints) {
      for (const dt of SEPIDAR_DOCUMENT_ENTITY_TYPES) targetsToReset.add(dt);
    }
    if (params.resetPartyCheckpoint) {
      targetsToReset.add('party');
    }
    if (targetsToReset.size > 0) {
      const branchPool = await getBranchSepidarPool(nextBranchId);
      await branchPool.query(
        `DELETE FROM sepidar_sync_checkpoints
         WHERE agent_id = $1 AND branch_id = $2 AND entity_type = ANY($3::text[])`,
        [params.agentId, nextBranchId, Array.from(targetsToReset)]
      );
    }
  }

  const branch = await resolveBranchRecord(nextBranchId);
  await writeSepidarAuditLog({
    branchId: nextBranchId,
    agentId: params.agentId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action:
      params.branchId && params.branchId !== existing.branch_id
        ? 'agent_branch_changed'
        : params.resetAllCheckpoints || sanitizedResetEntityTypes.length > 0
        ? 'agent_resync_range_requested'
        : params.requestSelfUpdate
        ? 'agent_self_update_requested'
        : params.autoUpdateEnabled !== undefined
        ? 'agent_auto_update_toggled'
        : hasSyncStartUpdate || hasSyncEndUpdate
        ? 'agent_sync_start_date_updated'
        : params.requestManualSync
        ? 'agent_manual_sync_requested'
        : nextBackfill
        ? 'agent_backfill_requested'
        : 'agent_updated',
    entityType: 'agent',
    targetId: params.agentId,
    details: {
      previousBranchId: existing.branch_id,
      nextBranchId,
      previousSyncStartDate: prevSyncStartDate,
      nextSyncStartDate,
      previousSyncEndDate: prevSyncEndDate,
      nextSyncEndDate,
      resetAllCheckpoints: Boolean(params.resetAllCheckpoints),
      resetDocumentCheckpoints: effectiveResetDocumentCheckpoints,
      resetPartyCheckpoint: Boolean(params.resetPartyCheckpoint),
      resetEntityTypes: sanitizedResetEntityTypes.length > 0 ? sanitizedResetEntityTypes : undefined,
      autoResetForExpandedDateWindow: Boolean(startExpanded || endExpanded),
      status: nextStatus,
      syncIntervalSec: nextInterval,
      autoUpdateEnabled: nextAutoUpdateEnabled,
      requestSelfUpdate: Boolean(params.requestSelfUpdate),
      requestManualSync: shouldTriggerManualSync,
      backfillRange: nextBackfill ? `${nextBackfill.fromDate}..${nextBackfill.toDate}` : undefined,
    },
    ipAddress: params.ipAddress,
  });

  return mapAgentRow(rows[0], branch.name);
}

export async function purgeAndResyncSepidarAgentData(params: {
  agentId: string;
  expectedBranchId: string;
  includeMasterData: boolean;
  includeImportedDocuments: boolean;
  confirmPurge: boolean;
  confirmImportedDocuments?: boolean;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{
  agent: SepidarAgentSummary;
  deletedCounts: {
    stagingDocuments: number;
    stagingMasters: number;
    checkpoints: number;
    importedDocuments: number;
    transferHistory: number;
  };
}> {
  if (!params.confirmPurge) {
    throw new Error('تأیید صریح پاکسازی داده‌ها الزامی است.');
  }
  if (params.includeImportedDocuments && !params.confirmImportedDocuments) {
    throw new Error('برای پاکسازی آرشیو اسناد منتقل‌شده، تأیید جداگانه الزامی است.');
  }

  const primaryPool = await getPrimarySepidarPool();
  const existingRes = await primaryPool.query(
    `SELECT * FROM sepidar_agents WHERE agent_id = $1`,
    [params.agentId]
  );
  if (existingRes.rowCount === 0) {
    throw new Error('عامل ویندوزی صندوق سپیدار یافت نشد.');
  }
  const existing = existingRes.rows[0];
  const agentBranchId = String(existing.branch_id || '');
  if (!agentBranchId || agentBranchId !== params.expectedBranchId) {
    throw new Error('این عامل متعلق به شعبه فعال جاری نیست و مجاز به پاکسازی داده‌های آن نیستید.');
  }
  if (existing.status === 'revoked') {
    throw new Error('عامل لغوشده قابل بازخوانی مجدد نیست.');
  }

  const branchPool = await getBranchSepidarPool(agentBranchId);
  const client = await branchPool.connect();
  let stagingDocuments = 0;
  let stagingMasters = 0;
  let checkpoints = 0;
  let importedDocuments = 0;
  let transferHistory = 0;

  try {
    await client.query('BEGIN');

    // 1) Always purge staging documents for this branch so stale/out-of-range/deleted source rows are cleared
    const delDocsRes = await client.query(
      `DELETE FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_group = 'document'`,
      [agentBranchId]
    );
    stagingDocuments = delDocsRes.rowCount || 0;

    // 2) Optionally purge master-data staging records & reset corresponding checkpoints
    if (params.includeMasterData) {
      const delMasterRes = await client.query(
        `DELETE FROM sepidar_staging_records
         WHERE branch_id = $1 AND entity_group = 'master'`,
        [agentBranchId]
      );
      stagingMasters = delMasterRes.rowCount || 0;

      const delAllCpRes = await client.query(
        `DELETE FROM sepidar_sync_checkpoints
         WHERE agent_id = $1 AND branch_id = $2`,
        [params.agentId, agentBranchId]
      );
      checkpoints = delAllCpRes.rowCount || 0;
    } else {
      const delDocCpRes = await client.query(
        `DELETE FROM sepidar_sync_checkpoints
         WHERE agent_id = $1 AND branch_id = $2 AND entity_type = ANY($3::text[])`,
        [params.agentId, agentBranchId, SEPIDAR_DOCUMENT_ENTITY_TYPES]
      );
      checkpoints = delDocCpRes.rowCount || 0;
    }

    // 3) Optionally purge transferred document archive & document transfer history (never touches ERP operational collections)
    if (params.includeImportedDocuments) {
      const delImpRes = await client.query(
        `DELETE FROM sepidar_imported_documents
         WHERE branch_id = $1`,
        [agentBranchId]
      );
      importedDocuments = delImpRes.rowCount || 0;

      const delHistRes = await client.query(
        `DELETE FROM sepidar_transfer_history
         WHERE branch_id = $1 AND transfer_scope = 'document'`,
        [agentBranchId]
      );
      transferHistory = delHistRes.rowCount || 0;
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Request immediate fresh sync from the configured period window on the next agent heartbeat
  const updatedRes = await primaryPool.query(
    `UPDATE sepidar_agents
     SET force_sync_requested_at = NOW(),
         last_error = NULL,
         updated_at = NOW()
     WHERE agent_id = $1
     RETURNING *`,
    [params.agentId]
  );

  const branch = await resolveBranchRecord(agentBranchId);
  const deletedCounts = {
    stagingDocuments,
    stagingMasters,
    checkpoints,
    importedDocuments,
    transferHistory,
  };

  await writeSepidarAuditLog({
    branchId: agentBranchId,
    agentId: params.agentId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'agent_purge_and_resync_requested',
    entityType: 'agent',
    targetId: params.agentId,
    details: {
      branchId: agentBranchId,
      includeMasterData: Boolean(params.includeMasterData),
      includeImportedDocuments: Boolean(params.includeImportedDocuments),
      syncStartDate: existing.sync_start_date || null,
      syncEndDate: existing.sync_end_date || null,
      deletedCounts,
    },
    ipAddress: params.ipAddress,
  });

  return {
    agent: mapAgentRow(updatedRes.rows[0], branch.name),
    deletedCounts,
  };
}

export async function recordSepidarAgentHeartbeat(params: {
  agent: SepidarAgentSummary;
  sqlServerStatus: 'connected' | 'error' | 'unknown';
  sqlServerMessage?: string;
  hostname?: string;
  agentVersion?: string;
  agentBuildHash?: string;
  discoveredStocks?: SepidarAgentStockMapping[];
  discoveredCashes?: SepidarAgentCashMapping[];
  clearForceSync?: boolean;
  clearForceUpdate?: boolean;
  updateStatusReport?: { status: SepidarAgentUpdateStatus; message?: string };
  backfillStatusUpdate?: { status: 'running' | 'completed' | 'failed'; message?: string };
}): Promise<{
  agentId: string;
  branchId: string;
  branchName?: string;
  branchConfirmed: boolean;
  status: string;
  syncIntervalSec: number;
  syncStartDate: string | null;
  syncEndDate: string | null;
  forceSyncRequested: boolean;
  autoUpdateEnabled: boolean;
  forceUpdateRequested: boolean;
  latestRelease: { version: string; buildHash: string } | null;
  backfillRequest: SepidarBackfillRequest | null;
  mappedStocks: SepidarAgentStockMapping[];
  mappedCashes: SepidarAgentCashMapping[];
  checkpoints: SepidarCheckpointSummary[];
}> {
  const primaryPool = await getPrimarySepidarPool();
  let nextBackfillExpr: SepidarBackfillRequest | null | undefined = undefined;
  if (params.backfillStatusUpdate && params.agent.backfillRequest) {
    nextBackfillExpr = {
      ...params.agent.backfillRequest,
      status: params.backfillStatusUpdate.status,
      message: params.backfillStatusUpdate.message,
      completedAt:
        params.backfillStatusUpdate.status === 'completed' || params.backfillStatusUpdate.status === 'failed'
          ? new Date().toISOString()
          : undefined,
    };
  }

  const serverManifest = getSepidarAgentReleaseManifest();
  const incomingHash = String(params.agentBuildHash || '').trim();
  const prevUpdateStatus = params.agent.lastUpdateStatus;
  const staleRestartingResolved =
    !params.updateStatusReport &&
    (prevUpdateStatus === 'restarting' || prevUpdateStatus === 'downloading') &&
    Boolean(serverManifest?.buildHash && incomingHash && incomingHash === serverManifest.buildHash);

  const hasUpdateReport = Boolean(params.updateStatusReport) || staleRestartingResolved;
  const updateStatusVal =
    params.updateStatusReport?.status || (staleRestartingResolved ? 'updated' : null);
  const updateMsgVal = params.updateStatusReport?.message
    ? String(params.updateStatusReport.message).slice(0, 400)
    : staleRestartingResolved
    ? `سرویس روی نسخه v${params.agentVersion || serverManifest?.version || '?'} (#${incomingHash}) فعال و همگام است.`
    : null;
  const markUpdatedNow = updateStatusVal === 'updated' || updateStatusVal === 'rolled_back';

  const { rows } = await primaryPool.query(
    `UPDATE sepidar_agents
     SET sql_server_status = $2,
         sql_server_message = $3,
         erp_connection_status = 'connected',
         hostname = COALESCE(NULLIF($4, ''), hostname),
         agent_version = COALESCE(NULLIF($5, ''), agent_version),
         agent_build_hash = COALESCE(NULLIF($9, ''), agent_build_hash),
         last_seen_at = NOW(),
         last_error = CASE WHEN $2 = 'error' THEN $3 ELSE NULL END,
         force_sync_requested_at = CASE WHEN $6::boolean THEN NULL ELSE force_sync_requested_at END,
         backfill_request_json = CASE WHEN $7::boolean THEN $8::jsonb ELSE backfill_request_json END,
         force_update_requested_at = CASE WHEN ($10::boolean OR $14::boolean) THEN NULL ELSE force_update_requested_at END,
         last_update_status = CASE WHEN $11::boolean THEN $12 ELSE last_update_status END,
         last_update_message = CASE WHEN $11::boolean THEN $13 ELSE last_update_message END,
         last_updated_at = CASE WHEN $14::boolean THEN NOW() ELSE last_updated_at END,
         updated_at = NOW()
     WHERE agent_id = $1
     RETURNING *`,
    [
      params.agent.agentId,
      params.sqlServerStatus,
      String(params.sqlServerMessage || '').slice(0, 500),
      String(params.hostname || '').slice(0, 120),
      String(params.agentVersion || '').slice(0, 40),
      Boolean(params.clearForceSync),
      nextBackfillExpr !== undefined,
      nextBackfillExpr ? JSON.stringify(nextBackfillExpr) : null,
      incomingHash.slice(0, 32),
      Boolean(params.clearForceUpdate),
      hasUpdateReport,
      updateStatusVal,
      updateMsgVal,
      markUpdatedNow,
    ]
  );
  const updated = mapAgentRow(rows[0], params.agent.branchName);

  const branchPool = await getBranchSepidarPool(updated.branchId);
  const cpRes = await branchPool.query(
    `SELECT * FROM sepidar_sync_checkpoints WHERE agent_id = $1 AND branch_id = $2`,
    [updated.agentId, updated.branchId]
  );
  let checkpoints: SepidarCheckpointSummary[] = cpRes.rows.map((r) => ({
    agentId: String(r.agent_id),
    branchId: String(r.branch_id),
    entityType: r.entity_type as SepidarEntityType,
    lastModDate: r.last_mod_date ? String(r.last_mod_date) : null,
    lastSourceId: r.last_source_id ? String(r.last_source_id) : null,
    lastDocDate: r.last_doc_date ? String(r.last_doc_date) : null,
    lastBatchId: r.last_batch_id ? String(r.last_batch_id) : null,
    totalReceived: Number(r.total_received || 0),
    lastSyncedAt: r.last_synced_at instanceof Date ? r.last_synced_at.toISOString() : r.last_synced_at ? String(r.last_synced_at) : null,
  }));

  // One-time automatic backfill for POS.ItemSalePrice (v1.2.4+) and POS.Unit/POS.ItemGroup (v1.2.5+):
  // If staged `item` rows exist from older agent versions without the new enriched keys, clear ONLY
  // the `item` checkpoint so the agent performs a single fast full sweep of POS.Item.
  const versionParts = String(updated.agentVersion || '')
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((x) => Number.parseInt(x, 10));
  const versionAtLeast = (maj: number, min: number, pat: number): boolean =>
    versionParts.length >= 3 &&
    Number.isFinite(versionParts[0]) &&
    Number.isFinite(versionParts[1]) &&
    Number.isFinite(versionParts[2]) &&
    (versionParts[0] > maj ||
      (versionParts[0] === maj && versionParts[1] > min) ||
      (versionParts[0] === maj && versionParts[1] === min && versionParts[2] >= pat));
  const supportsItemSalePrice = versionAtLeast(1, 2, 4);
  const supportsItemUnitAndGroups = versionAtLeast(1, 2, 5);
  const itemCp = checkpoints.find((c) => c.entityType === 'item');
  if (supportsItemSalePrice && itemCp && itemCp.lastModDate) {
    try {
      const enrichCheckRes = await branchPool.query(
        `SELECT
           EXISTS(SELECT 1 FROM sepidar_staging_records WHERE branch_id = $1 AND entity_type = 'item') AS has_items,
           EXISTS(SELECT 1 FROM sepidar_staging_records WHERE branch_id = $1 AND entity_type = 'item' AND payload_json ? 'SalePrices') AS has_sale_prices,
           EXISTS(SELECT 1 FROM sepidar_staging_records WHERE branch_id = $1 AND entity_type = 'item' AND payload_json ? 'ItemGroups') AS has_item_groups`,
        [updated.branchId]
      );
      const row = enrichCheckRes.rows[0];
      const needsSalePriceSweep = Boolean(row?.has_items && !row?.has_sale_prices);
      const needsUnitGroupSweep = Boolean(supportsItemUnitAndGroups && row?.has_items && !row?.has_item_groups);
      if (needsSalePriceSweep || needsUnitGroupSweep) {
        await branchPool.query(
          `DELETE FROM sepidar_sync_checkpoints WHERE agent_id = $1 AND branch_id = $2 AND entity_type = 'item'`,
          [updated.agentId, updated.branchId]
        );
        checkpoints = checkpoints.filter((c) => c.entityType !== 'item');
      }
    } catch {
      // Non-fatal: keep existing checkpoints if check fails
    }
  }

  // One-time automatic backfill for POS.SaleInvoice.PartyPhone (v1.2.6+):
  // If staged `sale_invoice` rows exist from older agent versions without the `PartyPhone` key,
  // clear ONLY the `sale_invoice` checkpoint once so walk-in customer phone numbers are backfilled cleanly.
  const supportsSaleInvoicePartyPhone = versionAtLeast(1, 2, 6);
  const saleInvCp = checkpoints.find((c) => c.entityType === 'sale_invoice');
  if (supportsSaleInvoicePartyPhone && saleInvCp && saleInvCp.lastModDate) {
    try {
      const phoneCheckRes = await branchPool.query(
        `SELECT
           EXISTS(SELECT 1 FROM sepidar_staging_records WHERE branch_id = $1 AND entity_type = 'sale_invoice') AS has_invoices,
           EXISTS(SELECT 1 FROM sepidar_staging_records WHERE branch_id = $1 AND entity_type = 'sale_invoice' AND payload_json ? 'PartyPhone') AS has_party_phone`,
        [updated.branchId]
      );
      const pRow = phoneCheckRes.rows[0];
      if (pRow?.has_invoices && !pRow?.has_party_phone) {
        await branchPool.query(
          `DELETE FROM sepidar_sync_checkpoints WHERE agent_id = $1 AND branch_id = $2 AND entity_type = 'sale_invoice'`,
          [updated.agentId, updated.branchId]
        );
        checkpoints = checkpoints.filter((c) => c.entityType !== 'sale_invoice');
      }
    } catch {
      // Non-fatal: keep existing checkpoints if check fails
    }
  }

  return {
    agentId: updated.agentId,
    branchId: updated.branchId,
    branchName: updated.branchName,
    branchConfirmed: updated.branchConfirmed,
    status: updated.status,
    syncIntervalSec: updated.syncIntervalSec,
    syncStartDate: updated.syncStartDate || null,
    syncEndDate: updated.syncEndDate || null,
    forceSyncRequested: Boolean(updated.forceSyncRequestedAt),
    autoUpdateEnabled: updated.autoUpdateEnabled,
    forceUpdateRequested: Boolean(updated.forceUpdateRequestedAt),
    latestRelease: serverManifest
      ? { version: serverManifest.version, buildHash: serverManifest.buildHash }
      : null,
    backfillRequest: updated.backfillRequest || null,
    mappedStocks: updated.mappedStocks,
    mappedCashes: updated.mappedCashes,
    checkpoints,
  };
}

/* ============================================================================
 * 2. AUTOMATIC STAGING INGESTION (STRICTLY ISOLATED, IDEMPOTENT, NON-OPERATIONAL)
 * ============================================================================ */

async function registerObservedStatusCode(
  pool: Pool,
  branchId: string,
  codeGroup: SepidarStatusCodeGroup,
  rawCode: string | null | undefined
): Promise<void> {
  if (rawCode === null || rawCode === undefined || String(rawCode).trim() === '') return;
  await pool.query(
    `INSERT INTO sepidar_status_mappings (branch_id, code_group, raw_code, mapped_meaning, label_fa, is_confirmed)
     VALUES ($1, $2, $3, 'unmapped', '', FALSE)
     ON CONFLICT (branch_id, code_group, raw_code) DO NOTHING`,
    [branchId, codeGroup, String(rawCode).trim()]
  );
}

export async function ingestSepidarStagingBatch(params: {
  agent: SepidarAgentSummary;
  batchId: string;
  entityType: SepidarEntityType;
  mode?: 'incremental' | 'backfill' | 'manual';
  records: unknown[];
  checkpoint?: { lastModDate?: string | null; lastSourceId?: string | null; lastDocDate?: string | null };
  sourceDbName?: string;
}): Promise<{
  ok: boolean;
  idempotentReplay?: boolean;
  runId: string;
  receivedCount: number;
  insertedCount: number;
  updatedCount: number;
  duplicateCount: number;
  conflictCount: number;
  errorCount: number;
  errors: Array<{ index: number; sourceId?: string; reason: string }>;
}> {
  if (!params.agent.branchConfirmed) {
    throw new Error('شعبه این عامل ویندوزی هنوز انتخاب و تایید نشده است. دریافت داده مجاز نیست.');
  }
  if (params.agent.status === 'paused') {
    throw new Error('این عامل ویندوزی در حالت توقف موقت (Paused) قرار دارد.');
  }
  if (!isSepidarEntityType(params.entityType)) {
    throw new Error(`نوع موجودیت سپیدار نامعتبر است: ${params.entityType}`);
  }
  if (!Array.isArray(params.records) || params.records.length === 0) {
    throw new Error('بسته ارسالی فاقد رکورد است.');
  }
  if (params.records.length > SEPIDAR_MAX_BATCH_SIZE) {
    throw new Error(`حداکثر تعداد رکورد در هر بسته ${SEPIDAR_MAX_BATCH_SIZE} عدد است.`);
  }

  const branchId = params.agent.branchId;
  const sourceDbName = params.agent.sourceDbName || SEPIDAR_DEFAULT_DB_NAME;
  const lockKey = `${params.agent.agentId}:${branchId}:${params.entityType}`;
  if (activeIngestLocks.has(lockKey)) {
    throw new Error('یک عملیات همگام‌سازی هم‌زمان برای همین عامل و جدول در حال اجرا است.');
  }
  activeIngestLocks.add(lockKey);

  try {
    const branchPool = await getBranchSepidarPool(branchId);

    // Idempotency check by batchId
    const replayRes = await branchPool.query(
      'SELECT * FROM sepidar_sync_runs WHERE batch_id = $1 LIMIT 1',
      [params.batchId]
    );
    if (replayRes.rows.length > 0) {
      const r = replayRes.rows[0];
      return {
        ok: true,
        idempotentReplay: true,
        runId: String(r.run_id),
        receivedCount: Number(r.received_count || 0),
        insertedCount: Number(r.inserted_count || 0),
        updatedCount: Number(r.updated_count || 0),
        duplicateCount: Number(r.duplicate_count || 0),
        conflictCount: Number(r.conflict_count || 0),
        errorCount: Number(r.error_count || 0),
        errors: [],
      };
    }

    const runId = `seprun_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const entityGroup = getSepidarEntityGroup(params.entityType);
    const mode = params.mode || 'incremental';

    await branchPool.query(
      `INSERT INTO sepidar_sync_runs (run_id, batch_id, agent_id, branch_id, source_db_name, entity_type, mode, status, received_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'running', $8)`,
      [runId, params.batchId, params.agent.agentId, branchId, sourceDbName, params.entityType, mode, params.records.length]
    );

    let insertedCount = 0;
    let updatedCount = 0;
    let duplicateCount = 0;
    let conflictCount = 0;
    let errorCount = 0;
    const errors: Array<{ index: number; sourceId?: string; reason: string }> = [];

    for (let i = 0; i < params.records.length; i++) {
      try {
        const sanitized = sanitizeSepidarPayload(params.entityType, params.records[i]);
        if (!sanitized) {
          errorCount++;
          errors.push({ index: i, reason: 'ساختار رکورد یا شناسه مبدأ نامعتبر است.' });
          await writeSepidarErrorLog({
            branchId,
            agentId: params.agent.agentId,
            runId,
            entityType: params.entityType,
            severity: 'error',
            errorCode: 'INVALID_RECORD_PAYLOAD',
            errorMessage: `ردیف ${i + 1} فاقد شناسه معتبر مبدأ بود و رد شد.`,
          });
          continue;
        }

        // Defense-in-depth: if agent has syncStartDate / syncEndDate configured and this is not an explicit historical backfill,
        // skip documents outside the configured window (master data is always allowed so refs resolve cleanly).
        if (
          entityGroup === 'document' &&
          mode !== 'backfill' &&
          (params.agent.syncStartDate || params.agent.syncEndDate) &&
          sanitized.docDate
        ) {
          const docDay = String(sanitized.docDate).slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(docDay)) {
            if (params.agent.syncStartDate && docDay < params.agent.syncStartDate) {
              duplicateCount++;
              continue;
            }
            if (params.agent.syncEndDate && docDay > params.agent.syncEndDate) {
              duplicateCount++;
              continue;
            }
          }
        }

        const payloadHash = stableJsonHash(sanitized.payload);
        const { jalaliDate, jalaliYearMonth } = extractJalaliDateInfo(sanitized.docDate);
        const stagingId = makeStagingId(branchId, params.entityType, sanitized.sourceId);

        // Observe raw status/type codes so user can map them manually (never guessed!)
        if (params.entityType === 'sale_invoice') {
          await registerObservedStatusCode(branchPool, branchId, 'sale_state', sanitized.rawStateCode);
          await registerObservedStatusCode(branchPool, branchId, 'sale_type', sanitized.rawSaleTypeCode);
        } else if (params.entityType === 'purchase_invoice') {
          await registerObservedStatusCode(branchPool, branchId, 'purchase_state', sanitized.rawStateCode);
          await registerObservedStatusCode(branchPool, branchId, 'purchase_type', sanitized.rawTypeCode);
        } else if (params.entityType === 'receipt') {
          await registerObservedStatusCode(branchPool, branchId, 'receipt_state', sanitized.rawStateCode);
          await registerObservedStatusCode(branchPool, branchId, 'receipt_type', sanitized.rawTypeCode);
          await registerObservedStatusCode(branchPool, branchId, 'voucher_type', sanitized.rawVoucherTypeCode);
        } else if (params.entityType === 'payment') {
          await registerObservedStatusCode(branchPool, branchId, 'payment_state', sanitized.rawStateCode);
          await registerObservedStatusCode(branchPool, branchId, 'payment_type', sanitized.rawTypeCode);
        } else if (params.entityType === 'offsetting') {
          await registerObservedStatusCode(branchPool, branchId, 'offsetting_state', sanitized.rawStateCode);
        }

        // Check existing staging row
        const existingRes = await branchPool.query(
          `SELECT id, payload_hash, version_no, change_history_json, match_status, erp_record_id, erp_entity_type, transferred_at
           FROM sepidar_staging_records
           WHERE branch_id = $1 AND source_system = $2 AND source_db_name = $3 AND entity_type = $4 AND source_id = $5
           LIMIT 1`,
          [branchId, SEPIDAR_SOURCE_SYSTEM, sourceDbName, params.entityType, sanitized.sourceId]
        );

        if (existingRes.rows.length === 0) {
          const initialHistory = [
            {
              versionNo: 1,
              receivedAt: new Date().toISOString(),
              payloadHash,
              note: mode === 'backfill' ? 'دریافت سابقه تاریخی' : 'دریافت اولیه از صندوق',
            },
          ];
          await branchPool.query(
            `INSERT INTO sepidar_staging_records
              (id, source_system, source_db_name, agent_id, branch_id, entity_group, entity_type,
               source_id, source_mod_date, doc_date, jalali_date, jalali_year_month, doc_number,
               raw_state_code, raw_type_code, raw_sale_type_code, raw_voucher_type_code,
               is_return, is_active_in_source, total_amount_rial, net_amount_rial,
               payload_json, payload_hash, version_no, change_history_json, match_status)
             VALUES
              ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
               $18, $19, $20, $21, $22::jsonb, $23, 1, $24::jsonb, 'new')`,
            [
              stagingId,
              SEPIDAR_SOURCE_SYSTEM,
              sourceDbName,
              params.agent.agentId,
              branchId,
              entityGroup,
              params.entityType,
              sanitized.sourceId,
              sanitized.sourceModDate,
              sanitized.docDate,
              jalaliDate,
              jalaliYearMonth,
              sanitized.docNumber,
              sanitized.rawStateCode,
              sanitized.rawTypeCode,
              sanitized.rawSaleTypeCode,
              sanitized.rawVoucherTypeCode,
              sanitized.isReturn,
              sanitized.isActiveInSource,
              sanitized.totalAmountRial,
              sanitized.netAmountRial,
              JSON.stringify(sanitized.payload),
              payloadHash,
              JSON.stringify(initialHistory),
            ]
          );
          insertedCount++;
        } else {
          const ex = existingRes.rows[0];
          if (String(ex.payload_hash) === payloadHash) {
            duplicateCount++;
            continue;
          }

          // Changed payload!
          // Section 12 rule: If already transferred to ERP, NEVER auto-update ERP!
          // Mark as 'updated_after_transfer' for explicit review & re-approval.
          const wasTransferred = ex.match_status === 'transferred' || Boolean(ex.transferred_at);
          const nextMatchStatus: SepidarMatchStatus = wasTransferred
            ? 'updated_after_transfer'
            : ex.match_status === 'rejected'
            ? 'needs_review'
            : 'new';
          if (wasTransferred) {
            conflictCount++;
          }

          const nextVersion = Number(ex.version_no || 1) + 1;
          const prevHistory = Array.isArray(ex.change_history_json) ? ex.change_history_json : [];
          const nextHistory = [
            ...prevHistory.slice(-19),
            {
              versionNo: nextVersion,
              receivedAt: new Date().toISOString(),
              payloadHash,
              note: wasTransferred
                ? 'ویرایش جدید در صندوق پس از انتقال قبلی به ERP (نیازمند بررسی و تایید مجدد)'
                : 'به‌روزرسانی نسخه staging پیش از انتقال به ERP',
            },
          ];

          await branchPool.query(
            `UPDATE sepidar_staging_records
             SET agent_id = $2,
                 source_mod_date = $3,
                 doc_date = $4,
                 jalali_date = $5,
                 jalali_year_month = $6,
                 doc_number = $7,
                 raw_state_code = $8,
                 raw_type_code = $9,
                 raw_sale_type_code = $10,
                 raw_voucher_type_code = $11,
                 is_return = $12,
                 is_active_in_source = $13,
                 total_amount_rial = $14,
                 net_amount_rial = $15,
                 payload_json = $16::jsonb,
                 payload_hash = $17,
                 version_no = $18,
                 change_history_json = $19::jsonb,
                 match_status = $20,
                 match_reason = CASE WHEN $21::boolean THEN 'رکورد پس از انتقال به ERP در صندوق ویرایش شده و نیازمند بررسی مجدد است.' ELSE match_reason END,
                 updated_at = NOW()
             WHERE id = $1`,
            [
              ex.id,
              params.agent.agentId,
              sanitized.sourceModDate,
              sanitized.docDate,
              jalaliDate,
              jalaliYearMonth,
              sanitized.docNumber,
              sanitized.rawStateCode,
              sanitized.rawTypeCode,
              sanitized.rawSaleTypeCode,
              sanitized.rawVoucherTypeCode,
              sanitized.isReturn,
              sanitized.isActiveInSource,
              sanitized.totalAmountRial,
              sanitized.netAmountRial,
              JSON.stringify(sanitized.payload),
              payloadHash,
              nextVersion,
              JSON.stringify(nextHistory),
              nextMatchStatus,
              wasTransferred,
            ]
          );
          updatedCount++;
        }
      } catch (rowErr: any) {
        // Isolation rule (Section 13): one bad record MUST NOT fail valid records in the batch
        errorCount++;
        const reason = rowErr?.message || 'خطا در پردازش رکورد';
        errors.push({ index: i, reason });
        await writeSepidarErrorLog({
          branchId,
          agentId: params.agent.agentId,
          runId,
          entityType: params.entityType,
          severity: 'error',
          errorCode: 'RECORD_INGEST_ERROR',
          errorMessage: reason,
        });
      }
    }

    // Update watermark/checkpoint cleanly if checkpoint provided
    if (params.checkpoint && errorCount < params.records.length) {
      await branchPool.query(
        `INSERT INTO sepidar_sync_checkpoints
          (agent_id, branch_id, entity_type, last_mod_date, last_source_id, last_doc_date, last_batch_id, total_received, last_synced_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
         ON CONFLICT (agent_id, branch_id, entity_type)
         DO UPDATE SET
           last_mod_date = COALESCE(EXCLUDED.last_mod_date, sepidar_sync_checkpoints.last_mod_date),
           last_source_id = COALESCE(EXCLUDED.last_source_id, sepidar_sync_checkpoints.last_source_id),
           last_doc_date = COALESCE(EXCLUDED.last_doc_date, sepidar_sync_checkpoints.last_doc_date),
           last_batch_id = EXCLUDED.last_batch_id,
           total_received = sepidar_sync_checkpoints.total_received + EXCLUDED.total_received,
           last_synced_at = NOW(),
           updated_at = NOW()`,
        [
          params.agent.agentId,
          branchId,
          params.entityType,
          params.checkpoint.lastModDate || null,
          params.checkpoint.lastSourceId || null,
          params.checkpoint.lastDocDate || null,
          params.batchId,
          insertedCount + updatedCount,
        ]
      );
    }

    const finalStatus =
      errorCount === 0 ? 'completed' : errorCount < params.records.length ? 'partial' : 'failed';
    await branchPool.query(
      `UPDATE sepidar_sync_runs
       SET status = $2,
           inserted_count = $3,
           updated_count = $4,
           duplicate_count = $5,
           conflict_count = $6,
           error_count = $7,
           error_summary = $8,
           finished_at = NOW()
       WHERE run_id = $1`,
      [
        runId,
        finalStatus,
        insertedCount,
        updatedCount,
        duplicateCount,
        conflictCount,
        errorCount,
        errors.length > 0 ? errors.slice(0, 5).map((e) => e.reason).join(' | ') : null,
      ]
    );

    // Update agent last_successful_sync_at in primary registry
    const primaryPool = await getPrimarySepidarPool();
    await primaryPool.query(
      `UPDATE sepidar_agents
       SET last_seen_at = NOW(),
           last_successful_sync_at = CASE WHEN $2 <> 'failed' THEN NOW() ELSE last_successful_sync_at END,
           erp_connection_status = 'connected',
           updated_at = NOW()
       WHERE agent_id = $1`,
      [params.agent.agentId, finalStatus]
    );

    // Non-blocking automatic cashback evaluation for live confirmed+settled Sepidar POS sales (skip historical backfill)
    if (params.entityType === 'sale_invoice' && mode !== 'backfill' && (insertedCount > 0 || updatedCount > 0)) {
      const candidateSourceIds = params.records
        .map((r: any) => String(r?.SaleInvoiceID ?? r?.saleInvoiceId ?? r?.id ?? '').trim())
        .filter(Boolean);
      if (candidateSourceIds.length > 0) {
        triggerSepidarSalesCashbackBestEffort(
          branchPool,
          branchId,
          candidateSourceIds,
          'ingest',
          `sepidar-agent:${params.agent.agentId}`
        ).catch(() => {});
      }
    }

    // Non-blocking, debounced incremental operational ERP sync (only on live/incremental ingests,
    // never during historical backfill storms; strictly never creates stockMovements or accountingVouchers).
    if (mode !== 'backfill' && (insertedCount > 0 || updatedCount > 0)) {
      scheduleSepidarAutoSyncAfterIngest(branchId);
    }

    return {
      ok: true,
      runId,
      receivedCount: params.records.length,
      insertedCount,
      updatedCount,
      duplicateCount,
      conflictCount,
      errorCount,
      errors,
    };
  } finally {
    activeIngestLocks.delete(lockKey);
  }
}

/* ============================================================================
 * 3. MATCHING ENGINE (SECTION 5 & SECTION 17 RULES — READ-ONLY EVALUATION)
 * ============================================================================ */

interface ErpMasterSnapshot {
  activePeriodId: string;
  periods: any[];
  productCategories: any[];
  products: any[];
  items: any[];
  customers: any[];
  suppliers: any[];
  customBanks: string[];
  bankAccounts: any[];
  posTerminals: any[];
  cashDrawers: any[];
  warehouses: any[];
  salesTransactions: any[];
}

async function loadErpMasterSnapshot(actor: PgUserPublic, branchId: string): Promise<ErpMasterSnapshot> {
  const keys = [
    'periods',
    'productCategories',
    'products',
    'items',
    'customers',
    'suppliers',
    'customBanks',
    'bankAccounts',
    'posTerminals',
    'cashDrawers',
    'warehouses',
    'salesTransactions',
  ];
  const { collections } = await loadCollectionsFromPg(actor, keys, branchId);
  const periods = Array.isArray(collections.periods) ? (collections.periods as any[]) : [];
  const activePeriod = periods.find((p) => p?.isActive) || periods[0];
  return {
    activePeriodId: activePeriod?.id ? String(activePeriod.id) : 'p-1',
    periods,
    productCategories: Array.isArray(collections.productCategories) ? (collections.productCategories as any[]) : [],
    products: Array.isArray(collections.products) ? (collections.products as any[]) : [],
    items: Array.isArray(collections.items) ? (collections.items as any[]) : [],
    customers: Array.isArray(collections.customers) ? (collections.customers as any[]) : [],
    suppliers: Array.isArray(collections.suppliers) ? (collections.suppliers as any[]) : [],
    customBanks: Array.isArray(collections.customBanks) ? (collections.customBanks as string[]) : [],
    bankAccounts: Array.isArray(collections.bankAccounts) ? (collections.bankAccounts as any[]) : [],
    posTerminals: Array.isArray(collections.posTerminals) ? (collections.posTerminals as any[]) : [],
    cashDrawers: Array.isArray(collections.cashDrawers) ? (collections.cashDrawers as any[]) : [],
    warehouses: Array.isArray(collections.warehouses) ? (collections.warehouses as any[]) : [],
    salesTransactions: Array.isArray(collections.salesTransactions)
      ? (collections.salesTransactions as any[])
      : [],
  };
}

function filterRecordsByActivePeriod<T extends { periodId?: string }>(
  records: T[],
  activePeriodId: string
): T[] {
  return records.filter((x) => !x?.periodId || String(x.periodId) === activePeriodId);
}

function normalizeTitleForCompare(raw: unknown): string {
  return String(raw ?? '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\u200c\u200f\u200e]/g, ' ')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function buildItemDiffsAgainstProduct(
  itemInfo: ReturnType<typeof analyzeSepidarItemPayload>,
  prod: any
): SepidarFieldDiffItem[] {
  const diffs: SepidarFieldDiffItem[] = [];
  const erpTitle = String(prod?.name || '').trim();
  const sepidarTitle = itemInfo.cleanTitle || itemInfo.rawTitle;
  const codeNorm = normalizeCode(itemInfo.code);
  const barcodeNorm = normalizeCode(itemInfo.effectiveBarcode);

  if (itemInfo.titleIsBarcode) {
    if (itemInfo.cleanTitle) {
      if (erpTitle && normalizeTitleForCompare(itemInfo.cleanTitle) !== normalizeTitleForCompare(erpTitle)) {
        diffs.push({
          field: 'Title',
          labelFa: 'عنوان محصول نهایی',
          sourceValue: itemInfo.cleanTitle,
          erpValue: erpTitle,
        });
      }
    } else if (erpTitle) {
      diffs.push({
        field: 'Title',
        labelFa: 'عنوان محصول نهایی',
        sourceValue: `بارکد در Title: ${itemInfo.rawTitle}`,
        erpValue: erpTitle,
      });
    }
    if (itemInfo.warningFa) {
      diffs.push({
        field: 'TitleWarning',
        labelFa: 'هشدار فیلد Title در سپیدار',
        sourceValue: itemInfo.rawTitle,
        erpValue: erpTitle || 'عنوان محصول نهایی در ERP حفظ می‌شود',
      });
    }
  } else if (
    sepidarTitle &&
    erpTitle &&
    normalizeTitleForCompare(sepidarTitle) !== normalizeTitleForCompare(erpTitle)
  ) {
    diffs.push({
      field: 'Title',
      labelFa: 'عنوان محصول نهایی',
      sourceValue: sepidarTitle,
      erpValue: erpTitle,
    });
  }

  if (codeNorm && !codesEquivalentIgnoringLeadingZeros(prod?.accountId, itemInfo.code)) {
    diffs.push({
      field: 'Code',
      labelFa: 'کد حسابداری (accountId / Code)',
      sourceValue: itemInfo.code,
      erpValue: String(prod?.accountId || 'ندارد'),
    });
  }
  if (barcodeNorm && normalizeCode(prod?.barcode) && normalizeCode(prod?.barcode) !== barcodeNorm) {
    diffs.push({
      field: 'BarCode',
      labelFa: 'بارکد',
      sourceValue: itemInfo.effectiveBarcode,
      erpValue: String(prod?.barcode || 'ندارد'),
    });
  }

  return diffs;
}

function evaluateMasterStagingMatch(
  rec: SepidarStagingRecord,
  erp: ErpMasterSnapshot
): {
  matchStatus: SepidarMatchStatus;
  matchReason: string;
  suggestedAction: SepidarSuggestedAction;
  suggestedErpId: string | null;
  suggestedErpLabel: string | null;
  erpEntityType: string;
  diffSummary: SepidarFieldDiffItem[];
} {
  // Preserve explicit user decisions unless updated after transfer
  if (rec.matchStatus === 'transferred' || rec.matchStatus === 'rejected') {
    return {
      matchStatus: rec.matchStatus,
      matchReason: rec.matchReason || (rec.matchStatus === 'transferred' ? 'منتقل‌شده به ERP' : 'ردشده توسط کاربر'),
      suggestedAction: rec.matchStatus === 'transferred' ? 'link_existing' : 'reject',
      suggestedErpId: rec.erpRecordId || rec.suggestedErpId || null,
      suggestedErpLabel: rec.suggestedErpLabel || null,
      erpEntityType: rec.erpEntityType || rec.entityType,
      diffSummary: rec.diffSummary || [],
    };
  }

  const p = rec.payload || {};
  const diffs: SepidarFieldDiffItem[] = [];

  if (rec.entityType === 'item') {
    // STRICT BUSINESS RULE:
    // Sepidar POS items MUST match ONLY against Sales Final Products (`erp.products`)
    // within the ACTIVE FINANCIAL PERIOD (`erp.activePeriodId`),
    // via Final Product accounting code (`accountId`) === Sepidar `Code`.
    // NEVER match against inventory/warehouse `erp.items` or inactive financial periods.
    const itemInfo = analyzeSepidarItemPayload(p);
    const codeNorm = normalizeCode(itemInfo.code);
    const barcodeNorm = normalizeCode(itemInfo.effectiveBarcode);
    const titleStr = itemInfo.cleanTitle;

    const periodNameMap = new Map<string, string>(
      erp.periods.map((pr) => [String(pr?.id || ''), String(pr?.name || pr?.id || '')])
    );
    const activePeriodName = periodNameMap.get(erp.activePeriodId) || erp.activePeriodId;
    const formatProductLabel = (prod: any) => {
      const acc = String(prod?.accountId || '').trim();
      const periodName = prod?.periodId ? periodNameMap.get(String(prod.periodId)) : '';
      return `${prod?.name || 'بدون نام'} (کد حسابداری: ${acc || 'ندارد'}${periodName ? ` · ${periodName}` : ''})`;
    };

    // Strictly restrict candidate pool to Final Products in the ACTIVE financial period ONLY
    const activePeriodProducts = erp.products.filter(
      (x) => String(x?.periodId || '') === erp.activePeriodId
    );

    // 1) Previously linked ERP Final Product ID (ONLY if it is a valid active-period Final Product!)
    if (rec.erpRecordId && rec.erpEntityType === 'product') {
      const linked = activePeriodProducts.find((x) => String(x?.id) === rec.erpRecordId);
      if (linked) {
        const linkedDiffs = buildItemDiffsAgainstProduct(itemInfo, linked);
        const hasTitleMismatch = linkedDiffs.some((d) => d.field === 'Title' || d.field === 'TitleWarning');
        return {
          matchStatus: rec.matchStatus === 'updated_after_transfer' ? 'updated_after_transfer' : 'matched',
          matchReason: hasTitleMismatch
            ? `تطبیق با محصول نهایی دوره فعال (${activePeriodName}) — مغایرت عنوان بین صندوق و ERP`
            : `تطبیق بر اساس محصول نهایی متصل‌شده در دوره فعال (${activePeriodName})`,
          suggestedAction: linkedDiffs.length > 0 ? 'update_existing' : 'link_existing',
          suggestedErpId: String(linked.id),
          suggestedErpLabel: formatProductLabel(linked),
          erpEntityType: 'product',
          diffSummary: linkedDiffs,
        };
      }
    }

    // 2) Primary Match: Active-Period Final Product `accountId` === Sepidar `Code`
    //    First try exact normalized code; if not found, fall back to leading-zero-insensitive match (e.g. 0102 === 102)
    const exactByAccCode = codeNorm
      ? activePeriodProducts.filter((x) => normalizeCode(x?.accountId) === codeNorm)
      : [];
    const codeNoZero = stripLeadingZerosCode(codeNorm);
    const leadingZeroMatched =
      exactByAccCode.length === 0 && Boolean(codeNoZero)
        ? activePeriodProducts.filter((x) => {
            const prodAccNorm = normalizeCode(x?.accountId);
            return Boolean(prodAccNorm) && stripLeadingZerosCode(prodAccNorm) === codeNoZero;
          })
        : [];
    const byAccCode = exactByAccCode.length > 0 ? exactByAccCode : leadingZeroMatched;
    const matchedViaLeadingZero = exactByAccCode.length === 0 && leadingZeroMatched.length > 0;

    if (byAccCode.length === 1) {
      const m = byAccCode[0];
      const matchedDiffs = buildItemDiffsAgainstProduct(itemInfo, m);
      const hasTitleMismatch = matchedDiffs.some((d) => d.field === 'Title' || d.field === 'TitleWarning');
      const zeroNote = matchedViaLeadingZero ? ' (بدون حساسیت به صفر ابتدایی)' : '';
      return {
        matchStatus: 'matched',
        matchReason: hasTitleMismatch
          ? `تطبیق یکتا بین کد حسابداری دوره فعال (${activePeriodName}) و Code سپیدار${zeroNote} — مغایرت عنوان بین صندوق و ERP`
          : `تطبیق یکتا بین کد حسابداری محصول نهایی در دوره فعال (${activePeriodName}) و Code سپیدار${zeroNote}`,
        suggestedAction: 'link_existing',
        suggestedErpId: String(m.id),
        suggestedErpLabel: formatProductLabel(m),
        erpEntityType: 'product',
        diffSummary: matchedDiffs,
      };
    }
    if (byAccCode.length > 1) {
      return {
        matchStatus: 'needs_review',
        matchReason: `چند محصول نهایی در دوره فعال (${byAccCode.length} مورد) با کد حسابداری ${itemInfo.code}${matchedViaLeadingZero ? ' (پس از حذف صفر ابتدایی)' : ''} یافت شد؛ انتخاب دستی الزامی است.`,
        suggestedAction: 'manual_review',
        suggestedErpId: String(byAccCode[0].id),
        suggestedErpLabel: formatProductLabel(byAccCode[0]),
        erpEntityType: 'product',
        diffSummary: [],
      };
    }

    // 3) Secondary hint ONLY within Active-Period Final Products (never auto-merge without accountId match)
    const byBarcode = barcodeNorm
      ? activePeriodProducts.filter((x) => normalizeCode(x?.barcode) === barcodeNorm)
      : [];
    if (byBarcode.length === 1) {
      const m = byBarcode[0];
      const barcodeDiffs = buildItemDiffsAgainstProduct(itemInfo, m);
      if (!barcodeDiffs.some((d) => d.field === 'Code')) {
        barcodeDiffs.push({
          field: 'Code',
          labelFa: 'کد حسابداری (accountId / Code)',
          sourceValue: itemInfo.code || 'ندارد',
          erpValue: String(m.accountId || 'ندارد'),
        });
      }
      return {
        matchStatus: 'needs_review',
        matchReason: `کد حسابداری منطبق در دوره فعال (${activePeriodName}) یافت نشد، اما یک محصول نهایی با همین بارکد پیدا شد (بررسی و اتصال دستی).`,
        suggestedAction: 'manual_review',
        suggestedErpId: String(m.id),
        suggestedErpLabel: formatProductLabel(m),
        erpEntityType: 'product',
        diffSummary: barcodeDiffs,
      };
    }

    // 4) Name-only hint ONLY within Active-Period Final Products (never auto-merge)
    const nameOnly = titleStr
      ? activePeriodProducts.filter((x) => normalizeText(x?.name) === normalizeText(titleStr))
      : [];
    if (nameOnly.length > 0) {
      return {
        matchStatus: 'needs_review',
        matchReason: `کد حسابداری منطبق در دوره فعال (${activePeriodName}) یافت نشد؛ فقط عنوان مشابه در محصولات نهایی همین دوره وجود دارد (بررسی دستی الزامی است).`,
        suggestedAction: 'manual_review',
        suggestedErpId: String(nameOnly[0].id),
        suggestedErpLabel: formatProductLabel(nameOnly[0]),
        erpEntityType: 'product',
        diffSummary: [],
      };
    }

    return {
      matchStatus: 'new',
      matchReason: itemInfo.titleIsBarcode
        ? `محصول نهایی با این کد حسابداری در دوره فعال (${activePeriodName}) یافت نشد و در سپیدار نیز بارکد در فیلد Title ثبت شده است.`
        : `محصول نهایی با کد حسابداری منطبق با Code سپیدار در دوره فعال (${activePeriodName}) یافت نشد.`,
      suggestedAction: titleStr ? 'create_new' : 'manual_review',
      suggestedErpId: null,
      suggestedErpLabel: null,
      erpEntityType: 'product',
      diffSummary: [],
    };
  }

  if (rec.entityType === 'party') {
    const codeNorm = normalizeCode(p.Code);
    const rawPartyTitle = String(p.Title || '').trim();
    const rawNameParts = [p.Name || p.FirstName, p.LastName]
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .join(' ')
      .trim();
    const fullName = rawPartyTitle || rawNameParts;
    const isVendorOnly = Boolean(p.IsVendor) && !Boolean(p.IsCustomer);
    const targetKind = isVendorOnly ? 'supplier' : 'customer';
    const activeCustomers = filterRecordsByActivePeriod(erp.customers, erp.activePeriodId);
    const activeSuppliers = filterRecordsByActivePeriod(erp.suppliers, erp.activePeriodId);
    const targetList = isVendorOnly ? activeSuppliers : activeCustomers;

    if (rec.erpRecordId) {
      const preferredKind =
        rec.erpEntityType === 'supplier' || rec.erpEntityType === 'customer'
          ? rec.erpEntityType
          : targetKind;
      const primaryPool = preferredKind === 'supplier' ? activeSuppliers : activeCustomers;
      const secondaryPool = preferredKind === 'supplier' ? activeCustomers : activeSuppliers;
      const primaryHit = primaryPool.find((x) => String(x.id) === rec.erpRecordId);
      const secondaryHit = !primaryHit
        ? secondaryPool.find((x) => String(x.id) === rec.erpRecordId)
        : undefined;
      const linked = primaryHit || secondaryHit;
      const resolvedKind = primaryHit
        ? preferredKind
        : secondaryHit
        ? preferredKind === 'supplier'
          ? 'customer'
          : 'supplier'
        : targetKind;
      if (linked) {
        if (fullName && normalizeText(linked.name) !== normalizeText(fullName)) {
          diffs.push({ field: 'Name', labelFa: 'نام طرف حساب', sourceValue: fullName, erpValue: String(linked.name || '') });
        }
        return {
          matchStatus: rec.matchStatus === 'updated_after_transfer' ? 'updated_after_transfer' : 'matched',
          matchReason: 'تطبیق بر اساس شناسه مبدأ ذخیره‌شده',
          suggestedAction: diffs.length > 0 ? 'update_existing' : 'link_existing',
          suggestedErpId: String(linked.id),
          suggestedErpLabel: `${linked.name} (${linked.code || linked.id})`,
          erpEntityType: resolvedKind,
          diffSummary: diffs,
        };
      }
    }

    // Match by counterparty code within active financial period (exact first, then leading-zero-insensitive fallback)
    const partyCodeNoZero = stripLeadingZerosCode(codeNorm);
    const exactByCode =
      codeNorm && !isVendorOnly
        ? activeCustomers.filter(
            (c) => normalizeCode(c.code) === codeNorm || normalizeCode(c.accountingCode) === codeNorm
          )
        : codeNorm && isVendorOnly
        ? activeSuppliers.filter(
            (s) => normalizeCode(s.code) === codeNorm || normalizeCode(s.accountingCode) === codeNorm
          )
        : [];
    const leadingZeroByCode =
      exactByCode.length === 0 && Boolean(partyCodeNoZero)
        ? targetList.filter((c) => {
            const c1 = normalizeCode(c.code);
            const c2 = normalizeCode(c.accountingCode);
            return (
              (Boolean(c1) && stripLeadingZerosCode(c1) === partyCodeNoZero) ||
              (Boolean(c2) && stripLeadingZerosCode(c2) === partyCodeNoZero)
            );
          })
        : [];
    const byCode = exactByCode.length > 0 ? exactByCode : leadingZeroByCode;
    const partyMatchedViaLeadingZero = exactByCode.length === 0 && leadingZeroByCode.length > 0;

    if (byCode.length === 1) {
      const c = byCode[0];
      const ecoConflict =
        p.EconomicCode && c.economicCode && normalizeCode(p.EconomicCode) !== normalizeCode(c.economicCode);
      const nidConflict =
        p.IdentificationCode && c.nationalId && normalizeCode(p.IdentificationCode) !== normalizeCode(c.nationalId);
      if (ecoConflict || nidConflict) {
        if (ecoConflict) diffs.push({ field: 'EconomicCode', labelFa: 'کد اقتصادی', sourceValue: String(p.EconomicCode), erpValue: String(c.economicCode) });
        if (nidConflict) diffs.push({ field: 'IdentificationCode', labelFa: 'شناسه/کد ملی', sourceValue: String(p.IdentificationCode), erpValue: String(c.nationalId) });
        return {
          matchStatus: 'conflict',
          matchReason: 'کد طرف حساب یکسان است اما کد اقتصادی یا شناسه ملی با ERP تعارض دارد.',
          suggestedAction: 'manual_review',
          suggestedErpId: String(c.id),
          suggestedErpLabel: `${c.name} (${c.code || c.accountingCode || ''})`,
          erpEntityType: targetKind,
          diffSummary: diffs,
        };
      }
      return {
        matchStatus: 'matched',
        matchReason: partyMatchedViaLeadingZero
          ? 'تطبیق یکتا بر اساس کد طرف حساب در دوره فعال (بدون حساسیت به صفر ابتدایی)'
          : 'تطبیق یکتا بر اساس کد طرف حساب در دوره فعال',
        suggestedAction: 'link_existing',
        suggestedErpId: String(c.id),
        suggestedErpLabel: `${c.name} (${c.code || c.accountingCode || ''})`,
        erpEntityType: targetKind,
        diffSummary: diffs,
      };
    }
    if (byCode.length > 1) {
      return {
        matchStatus: 'needs_review',
        matchReason: `چند طرف‌حساب ERP در دوره فعال (${byCode.length} مورد) با کد یکسان${partyMatchedViaLeadingZero ? ' (پس از حذف صفر ابتدایی)' : ''} یافت شد.`,
        suggestedAction: 'manual_review',
        suggestedErpId: null,
        suggestedErpLabel: null,
        erpEntityType: targetKind,
        diffSummary: [],
      };
    }

    // Auxiliary check by EconomicCode / IdentificationCode (hint only, never auto-merge!)
    const auxMatches = !isVendorOnly
      ? activeCustomers.filter(
          (c) =>
            (p.EconomicCode && c.economicCode && normalizeCode(p.EconomicCode) === normalizeCode(c.economicCode)) ||
            (p.IdentificationCode && c.nationalId && normalizeCode(p.IdentificationCode) === normalizeCode(c.nationalId))
        )
      : [];
    if (auxMatches.length > 0) {
      return {
        matchStatus: 'needs_review',
        matchReason: 'تطابق کمکی بر اساس کد اقتصادی/شناسه ملی در دوره فعال یافت شد؛ نیاز به تایید دستی برای اتصال.',
        suggestedAction: 'manual_review',
        suggestedErpId: String(auxMatches[0].id),
        suggestedErpLabel: `${auxMatches[0].name} (${auxMatches[0].code || ''})`,
        erpEntityType: 'customer',
        diffSummary: [],
      };
    }

    const nameMatches = fullName
      ? targetList.filter((x) => normalizeText(x.name) === normalizeText(fullName))
      : [];
    if (nameMatches.length > 0) {
      return {
        matchStatus: 'needs_review',
        matchReason: 'طرف حساب هم‌نام در دوره فعال ERP وجود دارد؛ یکسان بودن نام مجوز ادغام خودکار نیست.',
        suggestedAction: 'manual_review',
        suggestedErpId: String(nameMatches[0].id),
        suggestedErpLabel: String(nameMatches[0].name),
        erpEntityType: targetKind,
        diffSummary: [],
      };
    }

    return {
      matchStatus: 'new',
      matchReason: isVendorOnly
        ? 'تأمین‌کننده جدید؛ آماده بررسی جهت ثبت در ERP'
        : 'مشتری جدید؛ آماده بررسی جهت ثبت در ERP',
      suggestedAction: fullName ? 'create_new' : 'manual_review',
      suggestedErpId: null,
      suggestedErpLabel: null,
      erpEntityType: targetKind,
      diffSummary: [],
    };
  }

  // Bank, BankAccount, POS, Cash, Stock, PaymentType — matched strictly by saved source ID (Section 5)
  const erpEntityMap: Record<string, string> = {
    bank: 'customBank',
    bank_account: 'bankAccount',
    pos: 'posTerminal',
    cash: 'cashDrawer',
    stock: 'warehouse',
    payment_type: 'sepidarPaymentType',
  };
  const erpEntityType = erpEntityMap[rec.entityType] || rec.entityType;

  if (rec.erpRecordId) {
    return {
      matchStatus: rec.matchStatus === 'updated_after_transfer' ? 'updated_after_transfer' : 'matched',
      matchReason: 'متصل به رکورد ERP بر اساس شناسه مبدأ ذخیره‌شده',
      suggestedAction: 'link_existing',
      suggestedErpId: rec.erpRecordId,
      suggestedErpLabel: rec.suggestedErpLabel || rec.erpRecordId,
      erpEntityType,
      diffSummary: [],
    };
  }

  // Suggest candidate for POS by TerminalNumber within active period ONLY as needs_review hint
  if (rec.entityType === 'pos' && p.TerminalNumber) {
    const activePosTerminals = filterRecordsByActivePeriod(erp.posTerminals, erp.activePeriodId);
    const found = activePosTerminals.filter(
      (t) => normalizeCode(t.terminalId) === normalizeCode(p.TerminalNumber)
    );
    if (found.length === 1) {
      return {
        matchStatus: 'needs_review',
        matchReason: 'کارت‌خوان با شماره پایانه مشابه در دوره فعال ERP یافت شد (تایید دستی اتصال لازم است).',
        suggestedAction: 'link_existing',
        suggestedErpId: String(found[0].id),
        suggestedErpLabel: `${found[0].pspName || 'POS'} - ${found[0].terminalId}`,
        erpEntityType,
        diffSummary: [],
      };
    }
  }

  return {
    matchStatus: 'new',
    matchReason: 'رکورد پایه جدید از صندوق؛ آماده تایید جهت ثبت یا اتصال دستی به ERP',
    suggestedAction: 'create_new',
    suggestedErpId: null,
    suggestedErpLabel: null,
    erpEntityType,
    diffSummary: [],
  };
}

function findHistoricalExcelDuplicateCandidates(
  doc: SepidarStagingRecord,
  salesTransactions: any[]
): SepidarDuplicateCandidate[] {
  if (doc.entityType !== 'sale_invoice' || salesTransactions.length === 0) return [];
  const docNo = normalizeCode(doc.docNumber);
  const jDate = String(doc.jalaliDate || '').trim();
  const netAmt = Math.abs(doc.netAmountRial || 0);
  if (!docNo && !jDate) return [];

  // Group legacy ERP salesTransactions by invoiceNumber + dateStr
  const grouped = new Map<string, { invoiceNumber: string; dateStr: string; sumAmount: number; sampleId: string; count: number }>();
  for (const tx of salesTransactions) {
    const txInv = normalizeCode(tx.invoiceNumber);
    const txDate = String(tx.dateStr || '').trim();
    if (!txInv && txDate !== jDate) continue;
    const key = `${txInv || 'noinv'}|${txDate}`;
    const cur = grouped.get(key) || {
      invoiceNumber: String(tx.invoiceNumber || ''),
      dateStr: txDate,
      sumAmount: 0,
      sampleId: String(tx.id || ''),
      count: 0,
    };
    cur.sumAmount += toRialInteger(tx.salesAmount);
    cur.count += 1;
    grouped.set(key, cur);
  }

  const candidates: SepidarDuplicateCandidate[] = [];
  for (const g of grouped.values()) {
    const invMatch = docNo && normalizeCode(g.invoiceNumber) === docNo;
    const dateMatch = jDate && g.dateStr === jDate;
    const amtClose = netAmt > 0 && Math.abs(g.sumAmount - netAmt) <= Math.max(1000, netAmt * 0.01);
    if (invMatch && dateMatch) {
      candidates.push({
        erpRecordId: g.sampleId,
        invoiceNumber: g.invoiceNumber,
        dateStr: g.dateStr,
        amountRial: g.sumAmount,
        reason: 'شماره فاکتور و تاریخ مشابه با فروش ثبت‌شده قبلی (احتمال ورود قبلی از اکسل)',
        confidence: amtClose ? 'high' : 'medium',
      });
    } else if (dateMatch && amtClose && !docNo) {
      candidates.push({
        erpRecordId: g.sampleId,
        invoiceNumber: g.invoiceNumber,
        dateStr: g.dateStr,
        amountRial: g.sumAmount,
        reason: 'تاریخ و مبلغ خالص مشابه با رکورد فروش قبلی ERP (بررسی دستی لازم است)',
        confidence: 'medium',
      });
    }
    if (candidates.length >= 3) break;
  }
  return candidates;
}

export async function recomputeMatchesForBranch(
  actor: PgUserPublic,
  branchId: string
): Promise<{ updatedMasterCount: number; updatedDocCount: number; resetInvalidItemLinksCount: number }> {
  const pool = await getBranchSepidarPool(branchId);
  const erp = await loadErpMasterSnapshot(actor, branchId);
  const activePeriodProducts = erp.products.filter(
    (x) => String(x?.periodId || '') === erp.activePeriodId
  );
  const activePeriodProductById = new Map<string, any>();
  for (const prod of activePeriodProducts) {
    const pid = String(prod?.id || '').trim();
    if (pid) activePeriodProductById.set(pid, prod);
  }
  const periodNameById = new Map<string, string>();
  for (const pr of erp.periods) {
    const prid = String(pr?.id || '').trim();
    if (prid) periodNameById.set(prid, String(pr?.name || prid));
  }

  // 1) Recompute ONLY active master entity records (never load 420K+ document rows into RAM!)
  const masterRes = await pool.query(
    `SELECT *
     FROM sepidar_staging_records
     WHERE branch_id = $1
       AND entity_group = 'master'
       AND entity_type = ANY($2::text[])`,
    [branchId, [...SEPIDAR_MASTER_ENTITY_TYPES]]
  );

  interface ResetUpdateRow {
    id: string;
    matchStatus: SepidarMatchStatus;
    matchReason: string;
    suggestedAction: SepidarSuggestedAction;
    suggestedErpId: string | null;
    suggestedErpLabel: string | null;
    diffSummaryJson: string;
  }
  interface StandardUpdateRow {
    id: string;
    matchStatus: SepidarMatchStatus;
    matchReason: string;
    suggestedAction: SepidarSuggestedAction;
    suggestedErpId: string | null;
    suggestedErpLabel: string | null;
    erpEntityType: string | null;
    diffSummaryJson: string;
  }
  interface LabelRefreshRow {
    id: string;
    suggestedErpLabel: string;
    diffSummaryJson: string;
  }

  const resetRows: ResetUpdateRow[] = [];
  const standardRows: StandardUpdateRow[] = [];
  const labelRefreshRows: LabelRefreshRow[] = [];

  for (const row of masterRes.rows) {
    const rec = mapStagingRow(row);

    // STRICT CLEANUP: Detect ANY Sepidar `item` record (even if previously transferred!) whose link/suggestion
    // points to inventory/warehouse `items` (`erp_entity_type = 'item'`) or outside active-period Final Products.
    const isInvalidLegacyItemLink =
      rec.entityType === 'item' &&
      (rec.erpEntityType === 'item' ||
        (Boolean(rec.erpRecordId) &&
          (rec.erpEntityType !== 'product' || !activePeriodProductById.has(rec.erpRecordId))) ||
        (Boolean(rec.suggestedErpId) && !activePeriodProductById.has(rec.suggestedErpId)));

    if (isInvalidLegacyItemLink) {
      const cleanedRec: SepidarStagingRecord = {
        ...rec,
        matchStatus: 'new',
        erpRecordId: null,
        erpEntityType: 'product',
        suggestedErpId: null,
        suggestedErpLabel: null,
        transferredAt: null,
        transferredBy: null,
      };
      const evalRes = evaluateMasterStagingMatch(cleanedRec, erp);
      const nextStatus: SepidarMatchStatus =
        rec.matchStatus === 'transferred' && evalRes.matchStatus === 'new'
          ? 'needs_review'
          : evalRes.matchStatus;
      const resetPrefix =
        rec.matchStatus === 'transferred'
          ? 'بازنشانی خودکار اتصال نامعتبر قبلی (انبار/دوره غیرفعال) — '
          : 'پاک‌سازی پیشنهاد نامعتبر قبلی (انبار/دوره غیرفعال) — ';

      resetRows.push({
        id: rec.id,
        matchStatus: nextStatus,
        matchReason: `${resetPrefix}${evalRes.matchReason}`,
        suggestedAction: evalRes.suggestedAction,
        suggestedErpId: evalRes.suggestedErpId,
        suggestedErpLabel: evalRes.suggestedErpLabel,
        diffSummaryJson: JSON.stringify(evalRes.diffSummary),
      });
      continue;
    }

    if (rec.matchStatus !== 'transferred' && rec.matchStatus !== 'rejected') {
      const evalRes = evaluateMasterStagingMatch(rec, erp);
      const nextDiffJson = JSON.stringify(evalRes.diffSummary);
      const prevDiffJson = JSON.stringify(rec.diffSummary || []);
      const changed =
        rec.matchStatus !== evalRes.matchStatus ||
        (rec.matchReason || '') !== (evalRes.matchReason || '') ||
        (rec.suggestedAction || '') !== (evalRes.suggestedAction || '') ||
        (rec.suggestedErpId || null) !== (evalRes.suggestedErpId || null) ||
        (rec.suggestedErpLabel || null) !== (evalRes.suggestedErpLabel || null) ||
        (rec.erpEntityType || null) !== (evalRes.erpEntityType || null) ||
        prevDiffJson !== nextDiffJson;

      if (changed) {
        standardRows.push({
          id: rec.id,
          matchStatus: evalRes.matchStatus,
          matchReason: evalRes.matchReason,
          suggestedAction: evalRes.suggestedAction,
          suggestedErpId: evalRes.suggestedErpId,
          suggestedErpLabel: evalRes.suggestedErpLabel,
          erpEntityType: evalRes.erpEntityType,
          diffSummaryJson: nextDiffJson,
        });
      }
    } else if (
      rec.matchStatus === 'transferred' &&
      rec.entityType === 'item' &&
      rec.erpRecordId &&
      rec.erpEntityType === 'product'
    ) {
      // Refresh title/code/barcode diff_summary_json for already-transferred items without altering their transferred status
      const linkedProd = activePeriodProductById.get(rec.erpRecordId);
      if (linkedProd) {
        const itemInfo = analyzeSepidarItemPayload(rec.payload);
        const refreshedDiffs = buildItemDiffsAgainstProduct(itemInfo, linkedProd);
        const periodName = periodNameById.get(String(linkedProd.periodId || '')) || erp.activePeriodId;
        const freshLabel = `${linkedProd.name || 'بدون نام'} (کد حسابداری: ${String(linkedProd.accountId || '').trim() || 'ندارد'}${periodName ? ` · ${periodName}` : ''})`;
        const nextDiffJson = JSON.stringify(refreshedDiffs);
        const prevDiffJson = JSON.stringify(rec.diffSummary || []);
        if ((rec.suggestedErpLabel || '') !== freshLabel || prevDiffJson !== nextDiffJson) {
          labelRefreshRows.push({
            id: rec.id,
            suggestedErpLabel: freshLabel,
            diffSummaryJson: nextDiffJson,
          });
        }
      }
    }
  }

  // Persist all master updates in fast UNNEST chunks inside a single transaction (avoids 1000+ round-trips & HTTP 502)
  const CHUNK_SIZE = 250;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    for (let i = 0; i < resetRows.length; i += CHUNK_SIZE) {
      const chunk = resetRows.slice(i, i + CHUNK_SIZE);
      await client.query(
        `UPDATE sepidar_staging_records AS s
         SET match_status = v.match_status,
             match_reason = v.match_reason,
             suggested_action = v.suggested_action,
             suggested_erp_id = v.suggested_erp_id,
             suggested_erp_label = v.suggested_erp_label,
             erp_record_id = NULL,
             erp_entity_type = 'product',
             transferred_at = NULL,
             transferred_by = NULL,
             diff_summary_json = v.diff_summary_json::jsonb,
             updated_at = NOW()
         FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[]
         ) AS v(id, match_status, match_reason, suggested_action, suggested_erp_id, suggested_erp_label, diff_summary_json)
         WHERE s.id = v.id`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => x.matchStatus),
          chunk.map((x) => x.matchReason),
          chunk.map((x) => x.suggestedAction),
          chunk.map((x) => x.suggestedErpId),
          chunk.map((x) => x.suggestedErpLabel),
          chunk.map((x) => x.diffSummaryJson),
        ]
      );
    }

    for (let i = 0; i < standardRows.length; i += CHUNK_SIZE) {
      const chunk = standardRows.slice(i, i + CHUNK_SIZE);
      await client.query(
        `UPDATE sepidar_staging_records AS s
         SET match_status = v.match_status,
             match_reason = v.match_reason,
             suggested_action = v.suggested_action,
             suggested_erp_id = v.suggested_erp_id,
             suggested_erp_label = v.suggested_erp_label,
             erp_entity_type = v.erp_entity_type,
             diff_summary_json = v.diff_summary_json::jsonb,
             updated_at = NOW()
         FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[]
         ) AS v(id, match_status, match_reason, suggested_action, suggested_erp_id, suggested_erp_label, erp_entity_type, diff_summary_json)
         WHERE s.id = v.id`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => x.matchStatus),
          chunk.map((x) => x.matchReason),
          chunk.map((x) => x.suggestedAction),
          chunk.map((x) => x.suggestedErpId),
          chunk.map((x) => x.suggestedErpLabel),
          chunk.map((x) => x.erpEntityType),
          chunk.map((x) => x.diffSummaryJson),
        ]
      );
    }

    for (let i = 0; i < labelRefreshRows.length; i += CHUNK_SIZE) {
      const chunk = labelRefreshRows.slice(i, i + CHUNK_SIZE);
      await client.query(
        `UPDATE sepidar_staging_records AS s
         SET suggested_erp_label = v.suggested_erp_label,
             diff_summary_json = v.diff_summary_json::jsonb,
             updated_at = NOW()
         FROM UNNEST($1::text[], $2::text[], $3::text[]) AS v(id, suggested_erp_label, diff_summary_json)
         WHERE s.id = v.id`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => x.suggestedErpLabel),
          chunk.map((x) => x.diffSummaryJson),
        ]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const resetInvalidItemLinksCount = resetRows.length;
  const updatedMasterCount = resetRows.length + standardRows.length + labelRefreshRows.length;
  // Document readiness & historical Excel duplicates are evaluated live during preview/transfer
  // (scanning 400K+ document JSONB rows synchronously here caused OOM / HTTP 502 gateway timeouts).
  const updatedDocCount = 0;

  await writeSepidarAuditLog({
    branchId,
    actorUserId: actor.id,
    actorUsername: actor.username || 'system',
    action: 'matches_recomputed',
    details: {
      masterScanned: masterRes.rows.length,
      updatedMasterCount,
      resetInvalidItemLinksCount,
      updatedDocCount,
    },
  });

  return { updatedMasterCount, updatedDocCount, resetInvalidItemLinksCount };
}

/* ============================================================================
 * 4. STAGE 1: EXPLICIT USER APPROVAL & TRANSFER OF MASTER DATA TO ERP
 * ============================================================================ */

export async function applyMasterDataDecision(params: {
  branchId: string;
  stagingId: string;
  action: 'approve_create' | 'approve_update' | 'link_existing' | 'reject' | 'reset_to_review';
  erpRecordId?: string;
  erpEntityType?: string;
  rejectReason?: string;
  overrideFields?: SepidarMasterOverrideFields;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{ ok: boolean; record: SepidarStagingRecord; erpRecordId?: string; message: string }> {
  const pool = await getBranchSepidarPool(params.branchId);
  const { rows } = await pool.query(
    `SELECT * FROM sepidar_staging_records WHERE id = $1 AND branch_id = $2 AND entity_group = 'master' LIMIT 1`,
    [params.stagingId, params.branchId]
  );
  if (rows.length === 0) {
    throw new Error('رکورد اطلاعات پایه در staging یافت نشد.');
  }
  const rec = mapStagingRow(rows[0]);
  const wasPreviouslyDecided =
    rec.matchStatus === 'transferred' || rec.matchStatus === 'approved' || rec.matchStatus === 'rejected';
  const previousErpRecordId = rec.erpRecordId || null;
  const previousErpEntityType = rec.erpEntityType || null;

  if (params.action === 'reset_to_review') {
    const erp = await loadErpMasterSnapshot(params.actor, params.branchId);
    const unlocked: SepidarStagingRecord = {
      ...rec,
      matchStatus: 'needs_review',
      erpRecordId: null,
      erpEntityType: null,
      rejectedReason: null,
    };
    const evaluated = evaluateMasterStagingMatch(unlocked, erp);
    const upd = await pool.query(
      `UPDATE sepidar_staging_records
       SET match_status = $2,
           match_reason = $3,
           suggested_action = $4,
           suggested_erp_id = $5,
           suggested_erp_label = $6,
           erp_entity_type = $7,
           erp_record_id = NULL,
           diff_summary_json = $8::jsonb,
           rejected_reason = NULL,
           transfer_result = $9,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        rec.id,
        evaluated.matchStatus,
        evaluated.matchReason,
        evaluated.suggestedAction,
        evaluated.suggestedErpId,
        evaluated.suggestedErpLabel,
        evaluated.erpEntityType,
        JSON.stringify(evaluated.diffSummary),
        `بازگردانی به صف بررسی توسط ${params.actor.username}`,
      ]
    );
    await writeSepidarAuditLog({
      branchId: params.branchId,
      agentId: rec.agentId,
      actorUserId: params.actor.id,
      actorUsername: params.actor.username,
      action: 'master_reset_to_review',
      entityType: rec.entityType,
      targetId: rec.sourceId,
      details: { stagingId: rec.id, previousErpRecordId, previousErpEntityType },
      ipAddress: params.ipAddress,
    });
    return {
      ok: true,
      record: mapStagingRow(upd.rows[0]),
      message: 'رکورد پایه به صف بررسی مجدد بازگردانده شد.',
    };
  }

  if (params.action === 'reject') {
    const reason = String(params.rejectReason || 'ردشده توسط کاربر').trim().slice(0, 300);
    const upd = await pool.query(
      `UPDATE sepidar_staging_records
       SET match_status = 'rejected', rejected_reason = $2, approved_by = $3, approved_at = NOW(), updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [rec.id, reason, params.actor.username]
    );
    await writeSepidarAuditLog({
      branchId: params.branchId,
      agentId: rec.agentId,
      actorUserId: params.actor.id,
      actorUsername: params.actor.username,
      action: wasPreviouslyDecided ? 'master_approved_rejected' : 'master_rejected',
      entityType: rec.entityType,
      targetId: rec.sourceId,
      details: { stagingId: rec.id, reason, previousErpRecordId },
      ipAddress: params.ipAddress,
    });
    return { ok: true, record: mapStagingRow(upd.rows[0]), message: 'رکورد پایه رد شد.' };
  }

  const p = rec.payload || {};
  const itemInfo = rec.entityType === 'item' ? analyzeSepidarItemPayload(p) : null;
  const ov = params.overrideFields || {};
  const overrideTitle = typeof ov.title === 'string' ? ov.title.trim() : '';
  const overrideAccCode = typeof ov.accountingCode === 'string' ? ov.accountingCode.trim() : '';
  const overrideBarcode = typeof ov.barcode === 'string' ? ov.barcode.trim() : '';
  const overrideCategoryId = typeof ov.categoryId === 'string' ? ov.categoryId.trim() : '';
  const overrideCreateCategoryName = typeof ov.createCategoryName === 'string' ? ov.createCategoryName.trim() : '';
  const overrideUnit = ov.unit === 'کیلو' || ov.unit === 'عدد' ? ov.unit : undefined;
  const overrideSupplyType =
    ov.productSupplyType === 'produced' || ov.productSupplyType === 'resale' || ov.productSupplyType === 'repackaged'
      ? ov.productSupplyType
      : undefined;

  const transferBatchId = `sep_m_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  let resolvedErpId = String(params.erpRecordId || rec.erpRecordId || rec.suggestedErpId || '').trim();
  // STRICT RULE: Sepidar `item` MUST always resolve to Sales Final Product (`product`), NEVER inventory `item`
  let resolvedErpType =
    rec.entityType === 'item'
      ? 'product'
      : String(params.erpEntityType || rec.erpEntityType || rec.entityType).trim();
  let resolvedErpLabel: string | null = rec.suggestedErpLabel || null;
  let resolvedDiffSummary: SepidarFieldDiffItem[] | null = null;
  let transferResultNote = '';

  if (params.action === 'link_existing') {
    if (!resolvedErpId) {
      throw new Error('برای اتصال دستی، انتخاب رکورد متناظر در ERP الزامی است.');
    }
    // Resolve human-readable label for the linked ERP record
    try {
      const erpSnap = await loadErpMasterSnapshot(params.actor, params.branchId);
      if (rec.entityType === 'item') {
        const prod = erpSnap.products.find(
          (x) => String(x?.id) === resolvedErpId && String(x?.periodId || '') === erpSnap.activePeriodId
        );
        if (!prod) {
          throw new Error(
            'محصول نهایی انتخاب‌شده در دوره مالی فعال بخش فروش یافت نشد؛ اتصال کالای صندوق به انبارگردانی یا دوره‌های غیرفعال مجاز نیست.'
          );
        }
        resolvedErpLabel = `${prod.name} (کد حسابداری: ${prod.accountId || 'ندارد'})`;
        if (itemInfo) {
          resolvedDiffSummary = buildItemDiffsAgainstProduct(itemInfo, prod);
        }
      } else if (rec.entityType === 'party') {
        const c = erpSnap.customers.find((x) => String(x?.id) === resolvedErpId);
        const s = erpSnap.suppliers.find((x) => String(x?.id) === resolvedErpId);
        if (c) resolvedErpLabel = `${c.name} (${c.code || 'مشتری'})`;
        else if (s) resolvedErpLabel = `${s.name} (تأمین‌کننده)`;
      } else if (rec.entityType === 'bank_account') {
        const ba = erpSnap.bankAccounts.find((x) => String(x?.id) === resolvedErpId);
        if (ba) resolvedErpLabel = `${ba.bankName || 'بانک'} - ${ba.branchName || ''}`;
      } else if (rec.entityType === 'pos') {
        const pt = erpSnap.posTerminals.find((x) => String(x?.id) === resolvedErpId);
        if (pt) resolvedErpLabel = `${pt.pspName || 'POS'} - ${pt.terminalId || pt.id}`;
      } else if (rec.entityType === 'cash') {
        const cd = erpSnap.cashDrawers.find((x) => String(x?.id) === resolvedErpId);
        if (cd) resolvedErpLabel = `${cd.name || cd.id}`;
      } else if (rec.entityType === 'stock') {
        const wh = erpSnap.warehouses.find((x) => String(x?.id) === resolvedErpId);
        if (wh) resolvedErpLabel = `${wh.name || wh.id}`;
      }
    } catch (lookupErr: any) {
      if (rec.entityType === 'item') throw lookupErr;
    }
    transferResultNote = wasPreviouslyDecided
      ? `ویرایش اتصال تاییدشده به رکورد ERP (${resolvedErpLabel || `${resolvedErpType}:${resolvedErpId}`})`
      : `اتصال دستی به رکورد موجود ERP (${resolvedErpLabel || `${resolvedErpType}:${resolvedErpId}`})`;
  } else {
    // Explicit user approval to create or update inside existing ERP operational collections
    const collectionKeyByEntity: Record<string, string> = {
      item: 'products', // ALWAYS Final Products in Sales module (never `items`)
      party: resolvedErpType === 'supplier' ? 'suppliers' : 'customers',
      bank: 'customBanks',
      bank_account: 'bankAccounts',
      pos: 'posTerminals',
      cash: 'cashDrawers',
      stock: 'warehouses',
      payment_type: '',
    };
    const collectionKey = collectionKeyByEntity[rec.entityType] || '';

    if (!collectionKey) {
      resolvedErpId = `sep_pt_${rec.sourceId}`;
      resolvedErpType = 'sepidarPaymentType';
      transferResultNote = 'تایید و ثبت مرجع نوع پرداخت سپیدار در مخزن تطبیق (بدون تغییر روش‌های پرداخت ERP)';
    } else {
      const keysToLoad = ['periods', 'productCategories', 'itemCategories', collectionKey];
      if (collectionKey === 'products') {
        keysToLoad.push('productFormulas');
      }
      const { collections, versions } = await loadCollectionsFromPg(
        params.actor,
        keysToLoad,
        params.branchId
      );
      const periods = Array.isArray(collections.periods) ? (collections.periods as any[]) : [];
      const activePeriodId = (periods.find((x) => x?.isActive) || periods[0])?.id || 'p-1';
      const nowIso = new Date().toISOString();

      if (collectionKey === 'customBanks') {
        const bankTitle = overrideTitle || String(p.Title || '').trim();
        if (!bankTitle) throw new Error('عنوان بانک در رکورد سپیدار خالی است.');
        const list = Array.isArray(collections.customBanks) ? [...(collections.customBanks as string[])] : [];
        if (!list.includes(bankTitle)) {
          list.push(bankTitle);
          const syncRes = await syncCollectionsDeltaToPg(
            params.actor,
            { customBanks: list },
            { customBanks: versions.customBanks || 0 },
            params.ipAddress,
            undefined,
            params.branchId
          );
          if (!syncRes.ok) throw new Error(syncRes.error || 'خطا در ثبت بانک در ERP');
          broadcastBranchUpdate(params.branchId, {
            type: 'db_update',
            keys: ['customBanks'],
            versions: syncRes.versions,
            actorUsername: params.actor.username,
          });
        }
        resolvedErpId = bankTitle;
        resolvedErpType = 'customBank';
        resolvedErpLabel = bankTitle;
        transferResultNote = `ثبت/تایید بانک «${bankTitle}» در فهرست بانک‌های ERP`;
      } else {
        const arr = Array.isArray(collections[collectionKey]) ? [...(collections[collectionKey] as any[])] : [];
        const allProductCategories = Array.isArray(collections.productCategories)
          ? [...(collections.productCategories as any[])]
          : [];
        let categoriesModified = false;
        const existingIdx = resolvedErpId ? arr.findIndex((x) => String(x?.id) === resolvedErpId) : -1;

        if (collectionKey === 'products' && params.action === 'approve_update') {
          if (existingIdx < 0 || String(arr[existingIdx]?.periodId || '') !== activePeriodId) {
            throw new Error(
              'محصول نهایی انتخاب‌شده برای بروزرسانی در دوره مالی فعال بخش فروش یافت نشد. لطفاً ابتدا «بازمحاسبه تطبیق» را بزنید تا اتصال‌های نامعتبر انبار بازنشانی شوند.'
            );
          }
        }

        const resolveOrCreateProductCategory = (supplyType?: 'produced' | 'resale' | 'repackaged'): string => {
          const activeCats = filterRecordsByActivePeriod(allProductCategories, activePeriodId);
          if (overrideCreateCategoryName) {
            const normTarget = normalizeTitleForCompare(overrideCreateCategoryName);
            const existingCat = activeCats.find((c) => normalizeTitleForCompare(c?.name) === normTarget);
            if (existingCat) return String(existingCat.id);
            const newCatId = `cat-sep-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
            allProductCategories.push({
              id: newCatId,
              periodId: activePeriodId,
              name: overrideCreateCategoryName,
              defaultSupplyType: supplyType || 'produced',
              isPurchased: supplyType ? supplyType !== 'produced' : false,
            });
            categoriesModified = true;
            return newCatId;
          }
          if (overrideCategoryId && activeCats.some((c) => String(c?.id) === overrideCategoryId)) {
            return overrideCategoryId;
          }
          const grpInfo = extractSepidarItemGroupInfo(p);
          if (grpInfo.groupTitle) {
            const normGrp = normalizeTitleForCompare(grpInfo.groupTitle);
            const matchedCat = activeCats.find((c) => normalizeTitleForCompare(c?.name) === normGrp);
            if (matchedCat) return String(matchedCat.id);
          }
          return activeCats[0]?.id || allProductCategories[0]?.id || 'cat-1';
        };

        const allProductFormulas =
          collectionKey === 'products' && Array.isArray(collections.productFormulas)
            ? [...(collections.productFormulas as any[])]
            : [];
        let formulasModified = false;

        if (params.action === 'approve_update' && existingIdx >= 0) {
          const cur = { ...arr[existingIdx] };
          const sepidarCodeRaw = itemInfo?.code || String(p.Code || '').trim();
          cur.sourceSystem = 'sepidar';
          cur.sourceLabel = 'سپیدار';
          cur.sepidarSourceId = rec.sourceId;
          if (sepidarCodeRaw) cur.sepidarSourceCode = sepidarCodeRaw;

          if (collectionKey === 'products') {
            const prevAccountId = String(cur.accountId || '').trim();
            const safeTitle = overrideTitle || (itemInfo && !itemInfo.titleIsBarcode ? itemInfo.cleanTitle : '');
            const safeAccCode = overrideAccCode || itemInfo?.code || String(p.Code || '').trim();
            const safeBarcode = overrideBarcode || itemInfo?.effectiveBarcode || '';
            if (safeTitle) cur.name = safeTitle;
            if (safeAccCode) {
              // Protect productFormulas: never overwrite an equivalent leading-zero accountId unless explicitly overridden
              const shouldKeepExistingAccountId =
                !overrideAccCode &&
                prevAccountId &&
                codesEquivalentIgnoringLeadingZeros(prevAccountId, safeAccCode);
              if (!shouldKeepExistingAccountId) {
                cur.accountId = safeAccCode;
                if (prevAccountId && prevAccountId !== safeAccCode && allProductFormulas.length > 0) {
                  for (let fi = 0; fi < allProductFormulas.length; fi++) {
                    const f = allProductFormulas[fi];
                    if (!f || String(f.periodId || '') !== activePeriodId) continue;
                    let changed = false;
                    const nextF: any = { ...f };
                    if (String(f.productId || '').trim() === prevAccountId) {
                      nextF.productId = safeAccCode;
                      changed = true;
                    }
                    if (Array.isArray(f.ingredients)) {
                      let ingChanged = false;
                      const nextIngs = f.ingredients.map((ing: any) => {
                        if (String(ing?.rawMaterialId || '').trim() === prevAccountId) {
                          ingChanged = true;
                          return { ...ing, rawMaterialId: safeAccCode };
                        }
                        return ing;
                      });
                      if (ingChanged) {
                        nextF.ingredients = nextIngs;
                        changed = true;
                      }
                    }
                    if (f.batchSpec && Array.isArray(f.batchSpec.ingredients)) {
                      let bIngChanged = false;
                      const nextBIngs = f.batchSpec.ingredients.map((ing: any) => {
                        if (String(ing?.rawMaterialId || '').trim() === prevAccountId) {
                          bIngChanged = true;
                          return { ...ing, rawMaterialId: safeAccCode };
                        }
                        return ing;
                      });
                      if (bIngChanged) {
                        nextF.batchSpec = { ...f.batchSpec, ingredients: nextBIngs };
                        changed = true;
                      }
                    }
                    if (changed) {
                      allProductFormulas[fi] = nextF;
                      formulasModified = true;
                    }
                  }
                }
              }
              if (!cur.code) cur.code = cur.accountId || safeAccCode;
            }
            if (safeBarcode) cur.barcode = safeBarcode;
            if (overrideCreateCategoryName || overrideCategoryId) {
              cur.categoryId = resolveOrCreateProductCategory(overrideSupplyType);
            }
            if (overrideUnit) {
              cur.unit = overrideUnit;
            }
            if (overrideSupplyType) {
              cur.productSupplyType = overrideSupplyType;
              cur.isPurchased = overrideSupplyType !== 'produced';
            }
            resolvedErpLabel = `${cur.name} (کد حسابداری: ${cur.accountId || 'ندارد'})`;
            if (itemInfo) {
              resolvedDiffSummary = buildItemDiffsAgainstProduct(itemInfo, cur);
            }
          } else if (collectionKey === 'customers') {
            const fullName = overrideTitle || [p.Name, p.LastName].filter(Boolean).join(' ').trim();
            if (fullName) cur.name = fullName;
            if (overrideAccCode || p.Code) cur.code = overrideAccCode || String(p.Code).trim();
            if (p.EconomicCode) cur.economicCode = String(p.EconomicCode).trim();
            if (p.IdentificationCode) cur.nationalId = String(p.IdentificationCode).trim();
            if (p.Email) cur.email = String(p.Email).trim();
            if (p.IsActive !== undefined) cur.isActive = Boolean(p.IsActive);
            cur.updatedAt = nowIso;
            resolvedErpLabel = `${cur.name} (${cur.code || 'مشتری'})`;
          } else if (collectionKey === 'suppliers') {
            const fullName = overrideTitle || [p.Name, p.LastName].filter(Boolean).join(' ').trim();
            if (fullName) cur.name = fullName;
            if (p.IsActive !== undefined) cur.isActive = Boolean(p.IsActive);
            resolvedErpLabel = `${cur.name} (تأمین‌کننده)`;
          } else if (collectionKey === 'bankAccounts') {
            if (p.BankBranchTitle) cur.branchName = String(p.BankBranchTitle).trim();
            if (p.BankBranchCode) cur.branchCode = String(p.BankBranchCode).trim();
            if (p.Owner) cur.accountHolder = String(p.Owner).trim();
            if (p.Active !== undefined) cur.isActive = Boolean(p.Active);
            resolvedErpLabel = `${cur.bankName || 'بانک'} - ${cur.branchName || ''}`;
          } else if (collectionKey === 'posTerminals') {
            if (p.TerminalNumber) cur.terminalId = String(p.TerminalNumber).trim();
            if (p.AcceptorNumber) cur.merchantId = String(p.AcceptorNumber).trim();
            if (p.SerialNumber) cur.serialNo = String(p.SerialNumber).trim();
            if (p.Active !== undefined) cur.isActive = Boolean(p.Active);
            resolvedErpLabel = `${cur.pspName || 'POS'} - ${cur.terminalId || cur.id}`;
          } else if (collectionKey === 'cashDrawers') {
            if (overrideTitle || p.Title) cur.name = overrideTitle || String(p.Title).trim();
            if (p.IsActive !== undefined) cur.isActive = Boolean(p.IsActive);
            resolvedErpLabel = `${cur.name}`;
          } else if (collectionKey === 'warehouses') {
            if (overrideTitle || p.Title) cur.name = overrideTitle || String(p.Title).trim();
            if (overrideAccCode || p.Code) cur.code = overrideAccCode || String(p.Code).trim();
            resolvedErpLabel = `${cur.name}`;
          }
          arr[existingIdx] = cur;
          resolvedErpId = String(cur.id);
          transferResultNote = wasPreviouslyDecided
            ? `ویرایش و بروزرسانی رکورد تاییدشده ERP (${resolvedErpLabel || `${collectionKey}:${resolvedErpId}`})`
            : `به‌روزرسانی رکورد ERP پس از تایید صریح (${resolvedErpLabel || `${collectionKey}:${resolvedErpId}`})`;
        } else {
          const newId = `sep-${rec.entityType}-${rec.sourceId}-${Date.now().toString(36)}`;
          let newRecord: Record<string, any> = {};

          if (collectionKey === 'products') {
            const accCode = overrideAccCode || itemInfo?.code || String(p.Code || rec.sourceId).trim();
            const normAcc = normalizeCode(accCode);
            if (normAcc) {
              const dupProd = arr.find(
                (x) =>
                  String(x?.periodId || '') === activePeriodId &&
                  codesEquivalentIgnoringLeadingZeros(x?.accountId, accCode)
              );
              if (dupProd) {
                throw new Error(
                  `محصولی با کد حسابداری «${accCode}» از قبل در دوره فعال وجود دارد (${dupProd.name}). لطفاً از «اتصال دستی» استفاده کنید یا کد دیگری وارد نمایید.`
                );
              }
            }
            const prodName =
              overrideTitle ||
              itemInfo?.cleanTitle ||
              (itemInfo?.titleIsBarcode
                ? `محصول سپیدار ${accCode || rec.sourceId}`
                : String(p.Title || `محصول ${rec.sourceId}`).trim());
            const prodBarcode = overrideBarcode || itemInfo?.effectiveBarcode || '';
            const resolvedUnit = overrideUnit || resolveSepidarItemUnit(p, 'عدد').unit;
            const resolvedSupplyType = overrideSupplyType || 'produced';
            const resolvedCatId = resolveOrCreateProductCategory(resolvedSupplyType);
            const extractedSalePrice = extractSepidarItemSalePriceRial(p);
            newRecord = {
              id: newId,
              periodId: activePeriodId,
              code: accCode || `SEP-${rec.sourceId}`,
              accountId: accCode,
              name: prodName,
              categoryId: resolvedCatId,
              unit: resolvedUnit,
              barcode: prodBarcode,
              packageType: 'سلفون',
              qtyPerPackage: 1,
              weightPerPackage: 1,
              salePrice: extractedSalePrice,
              salePriceHistory: appendProductSalePriceHistory({
                newPrice: extractedSalePrice,
                source: 'sepidar_sync',
                changedBy: params.actor?.fullName || params.actor?.username || 'انتقال سپیدار',
                note: `انتقال محصول جدید از سپیدار (کد ${accCode || rec.sourceId})`,
                isInitialCreate: true,
              }),
              cogsPrice: 0,
              productSupplyType: resolvedSupplyType,
              isPurchased: resolvedSupplyType !== 'produced',
            };
            resolvedErpType = 'product';
            resolvedErpLabel = `${prodName} (کد حسابداری: ${accCode || 'ندارد'})`;
            if (itemInfo) {
              resolvedDiffSummary = buildItemDiffsAgainstProduct(itemInfo, newRecord);
            }
          } else if (collectionKey === 'customers') {
            const phones = Array.isArray(p.Phones) ? p.Phones : [];
            const mainPhone = phones.find((ph: any) => ph?.IsMain)?.Phone || phones[0]?.Phone || '';
            const fullName = overrideTitle || [p.Name, p.LastName].filter(Boolean).join(' ').trim() || `مشتری ${rec.sourceId}`;
            newRecord = {
              id: newId,
              periodId: activePeriodId,
              code: overrideAccCode || String(p.Code || `C-SEP-${rec.sourceId}`).trim(),
              accountingCode: p.DLRef ? String(p.DLRef) : '',
              name: fullName,
              type: 'حقیقی',
              customerSource: 'in_store',
              phone: String(mainPhone || '').trim(),
              email: p.Email ? String(p.Email).trim() : '',
              nationalId: p.IdentificationCode ? String(p.IdentificationCode).trim() : '',
              economicCode: p.EconomicCode ? String(p.EconomicCode).trim() : '',
              address: '',
              creditLimit: toRialInteger(p.CustomerCredit),
              settlementPeriodDays: 0,
              paymentTerms: 'نقدی',
              isActive: p.IsActive !== false,
              status: p.IsActive === false ? 'inactive' : 'active',
              createdAt: nowIso,
              updatedAt: nowIso,
            };
            resolvedErpType = 'customer';
            resolvedErpLabel = `${fullName} (${newRecord.code})`;
          } else if (collectionKey === 'suppliers') {
            const phones = Array.isArray(p.Phones) ? p.Phones : [];
            const mainPhone = phones.find((ph: any) => ph?.IsMain)?.Phone || phones[0]?.Phone || '';
            const fullName = overrideTitle || [p.Name, p.LastName].filter(Boolean).join(' ').trim() || `تأمین‌کننده ${rec.sourceId}`;
            newRecord = {
              id: newId,
              periodId: activePeriodId,
              name: fullName,
              phone: String(mainPhone || '').trim(),
              address: '',
              bankAccounts: [],
              isActive: p.IsActive !== false,
              suppliedItemIds: [],
            };
            resolvedErpType = 'supplier';
            resolvedErpLabel = `${fullName} (تأمین‌کننده)`;
          } else if (collectionKey === 'bankAccounts') {
            newRecord = {
              id: newId,
              periodId: activePeriodId,
              bankName: String(p.BankBranchTitle || 'بانک سپیدار').trim(),
              branchName: String(p.BankBranchTitle || '').trim(),
              branchCode: String(p.BankBranchCode || '').trim(),
              accountNo: String(p.AccountNumberMasked || `MASKED-${rec.sourceId}`),
              shaba: '',
              accountType: 'جاری',
              accountHolder: String(p.Owner || '').trim(),
              initialBalance: 0,
              isActive: p.Active !== false,
              notes: `واردشده از سپیدار (BankAccountID=${rec.sourceId})`,
              createdAt: nowIso,
            };
            resolvedErpType = 'bankAccount';
            resolvedErpLabel = `${newRecord.bankName} - ${newRecord.branchName}`;
          } else if (collectionKey === 'posTerminals') {
            newRecord = {
              id: newId,
              periodId: activePeriodId,
              terminalId: String(p.TerminalNumber || rec.sourceId).trim(),
              merchantId: String(p.AcceptorNumber || '').trim(),
              model: 'کارت‌خوان سپیدار',
              pspName: 'سپیدار',
              bankAccountId: '',
              serialNo: String(p.SerialNumber || '').trim(),
              connectionType: 'LAN',
              isActive: p.Active !== false,
              notes: `واردشده از سپیدار (POSId=${rec.sourceId})`,
              createdAt: nowIso,
            };
            resolvedErpType = 'posTerminal';
            resolvedErpLabel = `سپیدار - ${newRecord.terminalId}`;
          } else if (collectionKey === 'cashDrawers') {
            newRecord = {
              id: newId,
              periodId: activePeriodId,
              code: `CSH-SEP-${rec.sourceId}`,
              name: overrideTitle || String(p.Title || `صندوق ${rec.sourceId}`).trim(),
              location: 'فروشگاه',
              initialBalance: 0,
              isActive: p.IsActive !== false,
              notes: `واردشده از سپیدار (CashId=${rec.sourceId})`,
              createdAt: nowIso,
            };
            resolvedErpType = 'cashDrawer';
            resolvedErpLabel = newRecord.name;
          } else if (collectionKey === 'warehouses') {
            newRecord = {
              id: newId,
              periodId: activePeriodId,
              code: overrideAccCode || String(p.Code || `WH-SEP-${rec.sourceId}`).trim(),
              name: overrideTitle || String(p.Title || `انبار ${rec.sourceId}`).trim(),
              isActive: true,
            };
            resolvedErpType = 'warehouse';
            resolvedErpLabel = newRecord.name;
          }

          newRecord.sourceSystem = 'sepidar';
          newRecord.sourceLabel = 'سپیدار';
          newRecord.sepidarSourceId = rec.sourceId;
          const rawSepCode = itemInfo?.code || String(p.Code || '').trim();
          if (rawSepCode) newRecord.sepidarSourceCode = rawSepCode;

          arr.push(newRecord);
          resolvedErpId = newId;
          transferResultNote = `ایجاد محصول/رکورد جدید در ERP پس از تایید صریح (${resolvedErpLabel || `${collectionKey}:${resolvedErpId}`})`;
        }

        const deltaPayload: Record<string, unknown> = { [collectionKey]: arr };
        const deltaVersions: Record<string, number> = { [collectionKey]: versions[collectionKey] || 0 };
        const broadcastKeys = [collectionKey];
        if (categoriesModified && collectionKey === 'products') {
          deltaPayload.productCategories = allProductCategories;
          deltaVersions.productCategories = versions.productCategories || 0;
          broadcastKeys.push('productCategories');
        }
        if (formulasModified && collectionKey === 'products') {
          deltaPayload.productFormulas = allProductFormulas;
          deltaVersions.productFormulas = versions.productFormulas || 0;
          broadcastKeys.push('productFormulas');
        }
        const syncRes = await syncCollectionsDeltaToPg(
          params.actor,
          deltaPayload,
          deltaVersions,
          params.ipAddress,
          undefined,
          params.branchId
        );
        if (!syncRes.ok) {
          throw new Error(syncRes.error || 'خطا در ذخیره‌سازی اطلاعات پایه در ERP');
        }
        broadcastBranchUpdate(params.branchId, {
          type: 'db_update',
          keys: broadcastKeys,
          versions: syncRes.versions,
          actorUsername: params.actor.username,
        });
      }
    }
  }

  const upd = await pool.query(
    `UPDATE sepidar_staging_records
     SET match_status = 'transferred',
         erp_entity_type = $2,
         erp_record_id = $3,
         suggested_erp_id = $3,
         suggested_erp_label = COALESCE($6, suggested_erp_label),
         diff_summary_json = COALESCE($7::jsonb, diff_summary_json),
         rejected_reason = NULL,
         approved_at = NOW(),
         approved_by = $4,
         transferred_at = NOW(),
         transferred_by = $4,
         transfer_result = $5,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      rec.id,
      resolvedErpType,
      resolvedErpId,
      params.actor.username,
      transferResultNote,
      resolvedErpLabel,
      resolvedDiffSummary !== null ? JSON.stringify(resolvedDiffSummary) : null,
    ]
  );

  await pool.query(
    `INSERT INTO sepidar_transfer_history
      (id, branch_id, transfer_batch_id, transfer_scope, entity_type, record_count, total_amount_rial, summary_json, approved_by, notes)
     VALUES ($1, $2, $3, 'master', $4, 1, 0, $5::jsonb, $6, $7)`,
    [
      `th_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      params.branchId,
      transferBatchId,
      rec.entityType,
      JSON.stringify({
        stagingId: rec.id,
        sourceId: rec.sourceId,
        action: params.action,
        wasPreviouslyDecided,
        previousErpRecordId,
        erpEntityType: resolvedErpType,
        erpRecordId: resolvedErpId,
        erpLabel: resolvedErpLabel,
      }),
      params.actor.username,
      transferResultNote,
    ]
  );

  await writeSepidarAuditLog({
    branchId: params.branchId,
    agentId: rec.agentId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: wasPreviouslyDecided ? 'master_approved_edited' : 'master_transferred_to_erp',
    entityType: rec.entityType,
    targetId: rec.sourceId,
    details: {
      stagingId: rec.id,
      action: params.action,
      previousErpRecordId,
      erpEntityType: resolvedErpType,
      erpRecordId: resolvedErpId,
      erpLabel: resolvedErpLabel,
    },
    ipAddress: params.ipAddress,
  });

  return {
    ok: true,
    record: mapStagingRow(upd.rows[0]),
    erpRecordId: resolvedErpId,
    message: transferResultNote,
  };
}

/**
 * Remaps Sepidar POS staging item links (erp_record_id / suggested_erp_id) from removed duplicate
 * Final Products over to the surviving Final Product, refreshing labels and diff summaries.
 */
export async function remapSepidarMergedProductLinks(params: {
  branchId: string;
  survivorProductId: string;
  survivorProductName: string;
  survivorAccountId: string;
  survivorBarcode?: string;
  removedProductIds: string[];
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{ ok: true; remappedCount: number; refreshedSurvivorCount: number }> {
  const pool = getPgPool();
  const survivorId = String(params.survivorProductId || '').trim();
  const removedIds = Array.from(
    new Set(
      (params.removedProductIds || [])
        .map((id) => String(id || '').trim())
        .filter((id) => id && id !== survivorId)
    )
  );
  if (!survivorId || removedIds.length === 0) {
    return { ok: true, remappedCount: 0, refreshedSurvivorCount: 0 };
  }

  const removedSet = new Set(removedIds);
  const { rows } = await pool.query(
    `SELECT id, agent_id, source_id, payload_json, erp_record_id, erp_entity_type, suggested_erp_id, transfer_result
     FROM sepidar_staging_records
     WHERE branch_id = $1
       AND entity_type = 'item'
       AND (
         erp_record_id = ANY($2::text[])
         OR suggested_erp_id = ANY($2::text[])
         OR erp_record_id = $3
         OR suggested_erp_id = $3
       )`,
    [params.branchId, removedIds, survivorId]
  );

  if (rows.length === 0) {
    return { ok: true, remappedCount: 0, refreshedSurvivorCount: 0 };
  }

  const survivorName = String(params.survivorProductName || '').trim();
  const survivorAccountId = String(params.survivorAccountId || '').trim();
  const survivorBarcode = String(params.survivorBarcode || '').trim();
  const survivorProductObj = {
    id: survivorId,
    name: survivorName,
    accountId: survivorAccountId,
    barcode: survivorBarcode,
  };
  const newErpLabel = `${survivorName || survivorId} (کد حسابداری: ${survivorAccountId || 'ندارد'})`;

  let remappedCount = 0;
  let refreshedSurvivorCount = 0;
  const affectedStagingIds: string[] = [];

  for (const row of rows) {
    const oldErpId = row.erp_record_id ? String(row.erp_record_id) : null;
    const oldSuggestedId = row.suggested_erp_id ? String(row.suggested_erp_id) : null;
    const wasRemovedErp = Boolean(oldErpId && removedSet.has(oldErpId));
    const wasRemovedSuggested = Boolean(oldSuggestedId && removedSet.has(oldSuggestedId));
    const wasRemapped = wasRemovedErp || wasRemovedSuggested;

    const nextErpId = wasRemovedErp ? survivorId : oldErpId;
    const nextErpEntityType = nextErpId === survivorId ? 'product' : row.erp_entity_type;
    const nextSuggestedId = wasRemovedSuggested ? survivorId : oldSuggestedId;

    const itemInfo = analyzeSepidarItemPayload((row.payload_json || {}) as Record<string, any>);
    const nextDiffs = buildItemDiffsAgainstProduct(itemInfo, survivorProductObj);

    const prevNote = row.transfer_result ? String(row.transfer_result) : '';
    const remapNote = wasRemapped
      ? `انتقال خودکار اتصال پس از ادغام کالای تکراری به ${newErpLabel}`
      : prevNote;

    await pool.query(
      `UPDATE sepidar_staging_records
       SET erp_record_id = $2,
           erp_entity_type = $3,
           suggested_erp_id = $4,
           suggested_erp_label = $5,
           diff_summary_json = $6::jsonb,
           transfer_result = COALESCE($7, transfer_result),
           updated_at = NOW()
       WHERE id = $1`,
      [
        row.id,
        nextErpId,
        nextErpEntityType,
        nextSuggestedId,
        newErpLabel,
        JSON.stringify(nextDiffs),
        wasRemapped ? remapNote : null,
      ]
    );

    if (wasRemapped) {
      remappedCount++;
      affectedStagingIds.push(String(row.id));
    } else {
      refreshedSurvivorCount++;
    }
  }

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'product_merge_links_remapped',
    entityType: 'item',
    targetId: survivorId,
    details: {
      survivorProductId: survivorId,
      survivorProductName: survivorName,
      survivorAccountId,
      removedProductIds: removedIds,
      remappedCount,
      refreshedSurvivorCount,
      affectedStagingIds: affectedStagingIds.slice(0, 50),
    },
    ipAddress: params.ipAddress,
  });

  return { ok: true, remappedCount, refreshedSurvivorCount };
}

/* ============================================================================
 * 5. STAGE 2: DOCUMENT PREVIEW & CONTROLLED TRANSFER TO ISOLATED POS REPOSITORY
 * ============================================================================ */

async function evaluateDocumentsForTransfer(
  pool: Pool,
  branchId: string,
  stagingIds: string[]
): Promise<{
  preview: SepidarDocumentTransferPreview;
  eligibleDocs: Array<{
    record: SepidarStagingRecord;
    mappedStatus: SepidarMappedStatusMeaning;
    resolvedRefs: Record<string, any>;
  }>;
}> {
  if (!Array.isArray(stagingIds) || stagingIds.length === 0) {
    throw new Error('هیچ سندی برای پیش‌نمایش انتخاب نشده است.');
  }
  const cleanIds = Array.from(new Set(stagingIds.map((x) => String(x || '').trim()).filter(Boolean))).slice(0, 500);

  const [docRes, masterRes, mapRes, importedRes] = await Promise.all([
    pool.query(
      `SELECT * FROM sepidar_staging_records WHERE branch_id = $1 AND entity_group = 'document' AND id = ANY($2)`,
      [branchId, cleanIds]
    ),
    pool.query(
      `SELECT entity_type, source_id, erp_record_id, erp_entity_type FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_group = 'master' AND match_status = 'transferred' AND erp_record_id IS NOT NULL`,
      [branchId]
    ),
    pool.query(`SELECT * FROM sepidar_status_mappings WHERE branch_id = $1`, [branchId]),
    pool.query(
      `SELECT doc_type, source_id FROM sepidar_imported_documents WHERE branch_id = $1`,
      [branchId]
    ),
  ]);

  const masterLookup = new Map<string, { erpRecordId: string; erpEntityType: string }>();
  for (const m of masterRes.rows) {
    masterLookup.set(`${m.entity_type}:${m.source_id}`, {
      erpRecordId: String(m.erp_record_id),
      erpEntityType: String(m.erp_entity_type || m.entity_type),
    });
  }
  const statusLookup = new Map<string, { meaning: SepidarMappedStatusMeaning; isConfirmed: boolean }>();
  for (const r of mapRes.rows) {
    statusLookup.set(`${r.code_group}:${r.raw_code}`, {
      meaning: r.mapped_meaning as SepidarMappedStatusMeaning,
      isConfirmed: Boolean(r.is_confirmed),
    });
  }
  const alreadyImportedSet = new Set<string>(importedRes.rows.map((r) => `${r.doc_type}:${r.source_id}`));

  let grossAmountRial = 0;
  let discountAmountRial = 0;
  let taxDutyAmountRial = 0;
  let netAmountRial = 0;
  let returnAmountRial = 0;
  let returnCount = 0;
  const eligibleIds: string[] = [];
  const blockedItems: SepidarDocumentTransferPreview['blockedItems'] = [];
  const duplicateWarnings: SepidarDocumentTransferPreview['duplicateWarnings'] = [];
  const eligibleDocs: Array<{
    record: SepidarStagingRecord;
    mappedStatus: SepidarMappedStatusMeaning;
    resolvedRefs: Record<string, any>;
  }> = [];

  const missingItemDocCounts = new Map<string, number>();
  const missingItemLineHints = new Map<string, { code: string; title: string }>();

  for (const row of docRes.rows) {
    const rec = mapStagingRow(row);
    const p = rec.payload || {};
    const reasons: string[] = [];
    const resolvedRefs: Record<string, any> = { branchId };

    if (rec.matchStatus === 'transferred' || alreadyImportedSet.has(`${rec.entityType}:${rec.sourceId}`)) {
      reasons.push('این سند قبلاً از همین مبدأ وارد مخزن ERP شده است.');
    }

    const stateGroup: SepidarStatusCodeGroup =
      rec.entityType === 'sale_invoice'
        ? 'sale_state'
        : rec.entityType === 'purchase_invoice'
        ? 'purchase_state'
        : rec.entityType === 'receipt'
        ? 'receipt_state'
        : rec.entityType === 'offsetting'
        ? 'offsetting_state'
        : 'payment_state';

    let mappedMeaning: SepidarMappedStatusMeaning = 'confirmed';
    if (rec.rawStateCode !== null && rec.rawStateCode !== '') {
      const m = statusLookup.get(`${stateGroup}:${rec.rawStateCode}`);
      if (!m || !m.isConfirmed || m.meaning === 'unmapped') {
        reasons.push(`کد وضعیت State=${rec.rawStateCode} نگاشت و تایید نشده است.`);
      } else {
        mappedMeaning = m.meaning;
      }
    }

    if (p.PartyRef !== undefined && p.PartyRef !== null && String(p.PartyRef).trim() !== '') {
      const party = masterLookup.get(`party:${String(p.PartyRef)}`);
      if (!party) {
        reasons.push(`طرف حساب مبدأ (${p.PartyRef}) هنوز به ERP منتقل نشده است.`);
      } else {
        resolvedRefs.party = party;
      }
    }

    if (rec.entityType === 'offsetting') {
      const debitRef = normalizeSepidarRefId(p.DebitPartyRef);
      const creditRef = normalizeSepidarRefId(p.CreditPartyRef);
      if (debitRef) {
        const dp = masterLookup.get(`party:${debitRef}`);
        if (!dp) reasons.push(`طرف حساب بدهکار تهاتر (${debitRef}) هنوز به ERP منتقل نشده است.`);
        else resolvedRefs.debitParty = dp;
      }
      if (creditRef) {
        const cp = masterLookup.get(`party:${creditRef}`);
        if (!cp) reasons.push(`طرف حساب بستانکار تهاتر (${creditRef}) هنوز به ERP منتقل نشده است.`);
        else resolvedRefs.creditParty = cp;
      }
    }

    if (rec.entityType === 'sale_invoice' || rec.entityType === 'purchase_invoice') {
      const items = Array.isArray(p.Items) ? p.Items : [];
      if (items.length === 0) {
        reasons.push('فاکتور بدون ردیف کالا است.');
      } else {
        const itemRefMap: Record<string, string> = {};
        const docMissingRefs = new Set<string>();
        let missingCount = 0;
        for (const it of items) {
          const itemRef = String(it?.ItemRef ?? '').trim();
          const m = itemRef ? masterLookup.get(`item:${itemRef}`) : undefined;
          if (!m) {
            missingCount++;
            if (itemRef) {
              docMissingRefs.add(itemRef);
              if (!missingItemLineHints.has(itemRef)) {
                missingItemLineHints.set(itemRef, {
                  code: String(it?.ItemCode || it?.Code || '').trim(),
                  title: String(it?.ItemTitle || it?.Title || '').trim(),
                });
              }
            }
          } else {
            itemRefMap[itemRef] = m.erpRecordId;
          }
        }
        if (missingCount > 0) {
          for (const ref of docMissingRefs) {
            missingItemDocCounts.set(ref, (missingItemDocCounts.get(ref) || 0) + 1);
          }
          reasons.push(`${missingCount} ردیف کالای فاکتور هنوز در مرحله اطلاعات پایه به ERP متصل نشده است.`);
        } else {
          resolvedRefs.items = itemRefMap;
        }
      }
      if (p.StockRef && masterLookup.get(`stock:${String(p.StockRef)}`)) {
        resolvedRefs.stock = masterLookup.get(`stock:${String(p.StockRef)}`);
      }
    }

    if (rec.entityType === 'receipt' || rec.entityType === 'payment') {
      if (p.CashRef) {
        const cash = masterLookup.get(`cash:${String(p.CashRef)}`);
        if (!cash) reasons.push(`صندوق نقدی (${p.CashRef}) به ERP متصل نشده است.`);
        else resolvedRefs.cash = cash;
      }
      if (p.BankAccountRef) {
        const ba = masterLookup.get(`bank_account:${String(p.BankAccountRef)}`);
        if (!ba) reasons.push(`حساب بانکی (${p.BankAccountRef}) به ERP متصل نشده است.`);
        else resolvedRefs.bankAccount = ba;
      }
      if (rec.entityType === 'receipt') {
        const posRefs: Record<string, string> = {};
        for (const posIt of Array.isArray(p.PosItems) ? p.PosItems : []) {
          const pid = String(posIt?.POSRef ?? '').trim();
          if (pid) {
            const pm = masterLookup.get(`pos:${pid}`);
            if (!pm) reasons.push(`کارت‌خوان (${pid}) به ERP متصل نشده است.`);
            else posRefs[pid] = pm.erpRecordId;
          }
        }
        resolvedRefs.posTerminals = posRefs;
      }
    }

    if (reasons.length > 0) {
      blockedItems.push({
        id: rec.id,
        entityType: rec.entityType as SepidarDocumentEntityType,
        sourceId: rec.sourceId,
        docNumber: rec.docNumber,
        reasons,
      });
    } else {
      if (rec.duplicateCandidates.length > 0) {
        duplicateWarnings.push({
          id: rec.id,
          sourceId: rec.sourceId,
          docNumber: rec.docNumber,
          candidates: rec.duplicateCandidates,
        });
      }
      eligibleIds.push(rec.id);
      eligibleDocs.push({ record: rec, mappedStatus: mappedMeaning, resolvedRefs });
      if (rec.isReturn || mappedMeaning === 'returned') {
        returnCount++;
        returnAmountRial += Math.abs(rec.netAmountRial);
      } else {
        grossAmountRial += rec.totalAmountRial;
        discountAmountRial += toRialInteger(p.TotalDiscount) + toRialInteger(p.TotalLoyaltyDiscount);
        taxDutyAmountRial += toRialInteger(p.TotalTax) + toRialInteger(p.TotalDuty);
        netAmountRial += rec.netAmountRial;
      }
    }
  }

  const missingItems: SepidarMissingDocumentItem[] = [];
  if (missingItemDocCounts.size > 0) {
    const missingRefList = Array.from(missingItemDocCounts.keys());
    const itemStagingRes = await pool.query(
      `SELECT * FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_group = 'master' AND entity_type = 'item'
         AND source_id = ANY($2::text[])`,
      [branchId, missingRefList]
    );
    const stagingBySourceId = new Map<string, SepidarStagingRecord>();
    for (const r of itemStagingRes.rows) {
      const mapped = mapStagingRow(r);
      stagingBySourceId.set(mapped.sourceId, mapped);
    }
    for (const sourceId of missingRefList) {
      const st = stagingBySourceId.get(sourceId);
      const hint = missingItemLineHints.get(sourceId);
      if (st) {
        const info = analyzeSepidarItemPayload(st.payload || {});
        const unitInfo = resolveSepidarItemUnit(st.payload || {});
        const grpInfo = extractSepidarItemGroupInfo(st.payload || {});
        missingItems.push({
          sourceId,
          stagingId: st.id,
          code: info.code || st.sourceCode || hint?.code || sourceId,
          title: info.cleanTitle || st.displayTitle || hint?.title || `کالا #${sourceId}`,
          unitTitle: unitInfo.sourceUnitTitle,
          itemGroupTitle: grpInfo.groupTitle,
          salePriceRial: extractSepidarItemSalePriceRial(st.payload || {}),
          matchStatus: st.matchStatus,
          suggestedErpId: st.suggestedErpId || null,
          suggestedErpLabel: st.suggestedErpLabel || null,
          referencedDocCount: missingItemDocCounts.get(sourceId) || 1,
        });
      } else {
        missingItems.push({
          sourceId,
          stagingId: null,
          code: hint?.code || sourceId,
          title: hint?.title || `کالای همگام‌سازی‌نشده #${sourceId}`,
          unitTitle: null,
          itemGroupTitle: null,
          salePriceRial: 0,
          matchStatus: null,
          suggestedErpId: null,
          suggestedErpLabel: null,
          referencedDocCount: missingItemDocCounts.get(sourceId) || 1,
        });
      }
    }
    missingItems.sort((a, b) => b.referencedDocCount - a.referencedDocCount || a.code.localeCompare(b.code));
  }

  return {
    preview: {
      branchId,
      totalSelected: docRes.rows.length,
      eligibleCount: eligibleIds.length,
      blockedCount: blockedItems.length,
      grossAmountRial,
      discountAmountRial,
      taxDutyAmountRial,
      netAmountRial,
      returnAmountRial,
      returnCount,
      duplicateWarningCount: duplicateWarnings.length,
      affectsInventory: false,
      affectsTreasury: false,
      safetyNoticeFa:
        'در نسخه اول، اسناد تاییدشده با ارجاع‌های معتبر در «مخزن اسناد واردشده از صندوق» ذخیره می‌شوند و بدون تایید جداگانه، هیچ تغییری در موجودی انبار، مانده خزانه یا سند حسابداری عملیاتی ERP ایجاد نمی‌کنند.',
      eligibleIds,
      blockedItems,
      duplicateWarnings,
      missingItems,
    },
    eligibleDocs,
  };
}

export async function previewSepidarDocumentTransfer(
  branchId: string,
  stagingIds: string[]
): Promise<SepidarDocumentTransferPreview> {
  const pool = await getBranchSepidarPool(branchId);
  const { preview } = await evaluateDocumentsForTransfer(pool, branchId, stagingIds);
  return preview;
}

export async function commitSepidarDocumentTransfer(params: {
  branchId: string;
  stagingIds: string[];
  allowDuplicateWarnings?: boolean;
  notes?: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{
  ok: boolean;
  transferBatchId: string;
  transferredCount: number;
  skippedCount: number;
  totalNetRial: number;
  message: string;
}> {
  const pool = await getBranchSepidarPool(params.branchId);
  const { preview, eligibleDocs } = await evaluateDocumentsForTransfer(
    pool,
    params.branchId,
    params.stagingIds
  );

  if (preview.duplicateWarningCount > 0 && !params.allowDuplicateWarnings) {
    throw new Error(
      `${preview.duplicateWarningCount} سند دارای هشدار شباهت با سوابق فروش اکسل است. لطفاً ابتدا آن‌ها را بررسی کرده یا تایید صریح ثبت با وجود هشدار را انتخاب کنید.`
    );
  }
  if (eligibleDocs.length === 0) {
    throw new Error('هیچ سند واجد شرایطی برای انتقال وجود ندارد (علت‌های مسدودیت را بررسی کنید).');
  }

  const transferBatchId = `sep_doc_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const client = await pool.connect();
  let transferredCount = 0;
  let totalNetRial = 0;

  try {
    await client.query('BEGIN');
    for (const item of eligibleDocs) {
      const rec = item.record;
      const importedId = `imp_${rec.branchId}_${rec.entityType}_${rec.sourceId}`.slice(0, 180);
      await client.query(
        `INSERT INTO sepidar_imported_documents
          (id, staging_record_id, branch_id, agent_id, source_system, source_db_name,
           doc_type, source_id, doc_number, doc_date, jalali_date, jalali_year_month,
           is_return, mapped_status, raw_state_code, total_amount_rial, net_amount_rial,
           resolved_refs_json, document_snapshot_json, affects_inventory, affects_treasury,
           approved_by, approved_at, transfer_batch_id)
         VALUES
          ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
           $18::jsonb, $19::jsonb, FALSE, FALSE, $20, NOW(), $21)
         ON CONFLICT (branch_id, source_system, source_db_name, doc_type, source_id) DO NOTHING`,
        [
          importedId,
          rec.id,
          rec.branchId,
          rec.agentId,
          rec.sourceSystem,
          rec.sourceDbName,
          rec.entityType,
          rec.sourceId,
          rec.docNumber,
          rec.docDate,
          rec.jalaliDate,
          rec.jalaliYearMonth,
          rec.isReturn,
          item.mappedStatus,
          rec.rawStateCode,
          rec.totalAmountRial,
          rec.netAmountRial,
          JSON.stringify(item.resolvedRefs),
          JSON.stringify(rec.payload),
          params.actor.username,
          transferBatchId,
        ]
      );

      await client.query(
        `UPDATE sepidar_staging_records
         SET match_status = 'transferred',
             erp_entity_type = 'sepidar_imported_document',
             erp_record_id = $2,
             approved_at = NOW(),
             approved_by = $3,
             transferred_at = NOW(),
             transferred_by = $3,
             transfer_result = $4,
             updated_at = NOW()
         WHERE id = $1`,
        [
          rec.id,
          importedId,
          params.actor.username,
          `منتقل‌شده به مخزن اسناد تاییدشده صندوق (دسته ${transferBatchId}؛ بدون اثر خودکار روی انبار/خزانه)`,
        ]
      );

      transferredCount++;
      totalNetRial += rec.isReturn ? -Math.abs(rec.netAmountRial) : rec.netAmountRial;
    }

    await client.query(
      `INSERT INTO sepidar_transfer_history
        (id, branch_id, transfer_batch_id, transfer_scope, entity_type, record_count, total_amount_rial, summary_json, approved_by, notes)
       VALUES ($1, $2, $3, 'document', $4, $5, $6, $7::jsonb, $8, $9)`,
      [
        `th_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        params.branchId,
        transferBatchId,
        eligibleDocs.length === 1 ? eligibleDocs[0].record.entityType : 'mixed_documents',
        transferredCount,
        totalNetRial,
        JSON.stringify({
          grossAmountRial: preview.grossAmountRial,
          discountAmountRial: preview.discountAmountRial,
          taxDutyAmountRial: preview.taxDutyAmountRial,
          netAmountRial: preview.netAmountRial,
          returnCount: preview.returnCount,
          returnAmountRial: preview.returnAmountRial,
          affectsInventory: false,
          affectsTreasury: false,
        }),
        params.actor.username,
        String(params.notes || 'انتقال تاییدشده اسناد صندوق به مخزن اسناد واردشده ERP').slice(0, 400),
      ]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'documents_transferred_to_repository',
    entityType: 'document_batch',
    targetId: transferBatchId,
    details: { transferredCount, skippedCount: preview.blockedCount, totalNetRial },
    ipAddress: params.ipAddress,
  });

  // Non-blocking idempotent cashback evaluation for transferred Sepidar POS sale invoices
  const transferredSaleSourceIds = eligibleDocs
    .filter((d) => d.record.entityType === 'sale_invoice')
    .map((d) => d.record.sourceId);
  if (transferredSaleSourceIds.length > 0) {
    triggerSepidarSalesCashbackBestEffort(
      pool,
      params.branchId,
      transferredSaleSourceIds,
      'transfer',
      params.actor.username
    ).catch(() => {});
  }

  return {
    ok: true,
    transferBatchId,
    transferredCount,
    skippedCount: preview.blockedCount,
    totalNetRial,
    message: `${transferredCount} سند با موفقیت تایید و در مخزن اسناد واردشده صندوق ثبت شد (بدون تغییر خودکار در انبار و خزانه).`,
  };
}

export async function rejectSepidarStagingRecord(params: {
  branchId: string;
  stagingId: string;
  reason: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<SepidarStagingRecord> {
  const pool = await getBranchSepidarPool(params.branchId);
  const { rows } = await pool.query(
    `UPDATE sepidar_staging_records
     SET match_status = 'rejected',
         rejected_reason = $3,
         approved_by = $4,
         approved_at = NOW(),
         updated_at = NOW()
     WHERE id = $1 AND branch_id = $2
     RETURNING *`,
    [params.stagingId, params.branchId, String(params.reason || 'ردشده توسط کاربر').slice(0, 400), params.actor.username]
  );
  if (rows.length === 0) throw new Error('رکورد staging یافت نشد.');
  const rec = mapStagingRow(rows[0]);
  await writeSepidarAuditLog({
    branchId: params.branchId,
    agentId: rec.agentId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'staging_record_rejected',
    entityType: rec.entityType,
    targetId: rec.sourceId,
    details: { stagingId: rec.id, reason: params.reason },
    ipAddress: params.ipAddress,
  });
  return rec;
}

/* ============================================================================
 * 6. STATUS CODE MAPPINGS, OVERVIEW, STAGING LISTS & MONTHLY RECONCILIATION
 * ============================================================================ */

export async function listSepidarStatusMappings(branchId: string): Promise<SepidarStatusMappingRecord[]> {
  const pool = await getBranchSepidarPool(branchId);
  const { rows } = await pool.query(
    `SELECT * FROM sepidar_status_mappings WHERE branch_id = $1 ORDER BY code_group ASC, raw_code ASC`,
    [branchId]
  );
  return rows.map((r) => ({
    branchId: String(r.branch_id),
    codeGroup: r.code_group as SepidarStatusCodeGroup,
    rawCode: String(r.raw_code),
    mappedMeaning: (r.mapped_meaning || 'unmapped') as SepidarMappedStatusMeaning,
    labelFa: String(r.label_fa || ''),
    isConfirmed: Boolean(r.is_confirmed),
    updatedBy: r.updated_by ? String(r.updated_by) : null,
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at ? String(r.updated_at) : null,
  }));
}

export async function upsertSepidarStatusMapping(params: {
  branchId: string;
  codeGroup: SepidarStatusCodeGroup;
  rawCode: string;
  mappedMeaning: SepidarMappedStatusMeaning;
  labelFa?: string;
  isConfirmed: boolean;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<SepidarStatusMappingRecord> {
  const pool = await getBranchSepidarPool(params.branchId);
  const { rows } = await pool.query(
    `INSERT INTO sepidar_status_mappings
      (branch_id, code_group, raw_code, mapped_meaning, label_fa, is_confirmed, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (branch_id, code_group, raw_code)
     DO UPDATE SET
       mapped_meaning = EXCLUDED.mapped_meaning,
       label_fa = EXCLUDED.label_fa,
       is_confirmed = EXCLUDED.is_confirmed,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING *`,
    [
      params.branchId,
      params.codeGroup,
      String(params.rawCode).trim(),
      params.mappedMeaning,
      String(params.labelFa || '').trim().slice(0, 120),
      Boolean(params.isConfirmed),
      params.actor.username,
    ]
  );

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'status_mapping_saved',
    entityType: params.codeGroup,
    targetId: String(params.rawCode),
    details: { mappedMeaning: params.mappedMeaning, isConfirmed: params.isConfirmed },
    ipAddress: params.ipAddress,
  });

  const r = rows[0];
  return {
    branchId: String(r.branch_id),
    codeGroup: r.code_group as SepidarStatusCodeGroup,
    rawCode: String(r.raw_code),
    mappedMeaning: r.mapped_meaning as SepidarMappedStatusMeaning,
    labelFa: String(r.label_fa || ''),
    isConfirmed: Boolean(r.is_confirmed),
    updatedBy: r.updated_by ? String(r.updated_by) : null,
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at || ''),
  };
}

export async function getSepidarOverview(branchId: string): Promise<{
  branchId: string;
  branchName: string;
  agents: SepidarAgentSummary[];
  checkpoints: SepidarCheckpointSummary[];
  countsByStatus: Record<string, number>;
  countsByEntity: Record<string, { total: number; pending: number; transferred: number; needsReview: number }>;
  recentRuns: SepidarSyncRunSummary[];
  unresolvedErrorsCount: number;
  unmappedCodesCount: number;
  serverAgentRelease: SepidarAgentReleaseInfo | null;
}> {
  const primaryPool = await getPrimarySepidarPool();
  const branchPool = await getBranchSepidarPool(branchId);
  const branch = await resolveBranchRecord(branchId);

  const [agentsRes, cpRes, statusRes, entityRes, runsRes, errRes, unmappedRes] = await Promise.all([
    primaryPool.query(
      `SELECT * FROM sepidar_agents WHERE branch_id = $1 ORDER BY created_at DESC`,
      [branchId]
    ),
    branchPool.query(
      `SELECT * FROM sepidar_sync_checkpoints WHERE branch_id = $1 AND entity_type = ANY($2::text[]) ORDER BY entity_type ASC`,
      [branchId, SEPIDAR_ALL_ENTITY_TYPES]
    ),
    branchPool.query(
      `SELECT match_status, COUNT(*)::int AS cnt FROM sepidar_staging_records WHERE branch_id = $1 AND entity_type = ANY($2::text[]) GROUP BY match_status`,
      [branchId, SEPIDAR_ALL_ENTITY_TYPES]
    ),
    branchPool.query(
      `SELECT entity_type,
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE match_status IN ('new', 'matched', 'approved'))::int AS pending,
              COUNT(*) FILTER (WHERE match_status = 'transferred')::int AS transferred,
              COUNT(*) FILTER (WHERE match_status IN ('conflict', 'needs_review', 'updated_after_transfer'))::int AS needs_review,
              MIN(NULLIF(jalali_date, '')) AS min_jalali_date,
              MAX(NULLIF(jalali_date, '')) AS max_jalali_date,
              MIN(NULLIF(LEFT(COALESCE(doc_date, ''), 10), '')) AS min_doc_date,
              MAX(NULLIF(LEFT(COALESCE(doc_date, ''), 10), '')) AS max_doc_date
       FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_type = ANY($2::text[])
       GROUP BY entity_type`,
      [branchId, SEPIDAR_ALL_ENTITY_TYPES]
    ),
    branchPool.query(
      `SELECT * FROM sepidar_sync_runs WHERE branch_id = $1 ORDER BY started_at DESC LIMIT 25`,
      [branchId]
    ),
    branchPool.query(
      `SELECT COUNT(*)::int AS cnt FROM sepidar_error_logs WHERE branch_id = $1 AND resolved = FALSE`,
      [branchId]
    ),
    branchPool.query(
      `SELECT COUNT(*)::int AS cnt FROM sepidar_status_mappings WHERE branch_id = $1 AND (is_confirmed = FALSE OR mapped_meaning = 'unmapped')`,
      [branchId]
    ),
  ]);

  const countsByStatus: Record<string, number> = {
    new: 0,
    matched: 0,
    conflict: 0,
    needs_review: 0,
    rejected: 0,
    approved: 0,
    transferred: 0,
    updated_after_transfer: 0,
  };
  for (const r of statusRes.rows) {
    countsByStatus[String(r.match_status)] = Number(r.cnt || 0);
  }

  const countsByEntity: Record<
    string,
    {
      total: number;
      pending: number;
      transferred: number;
      needsReview: number;
      minJalaliDate: string | null;
      maxJalaliDate: string | null;
      minDocDate: string | null;
      maxDocDate: string | null;
    }
  > = {};
  for (const et of SEPIDAR_ALL_ENTITY_TYPES) {
    countsByEntity[et] = {
      total: 0,
      pending: 0,
      transferred: 0,
      needsReview: 0,
      minJalaliDate: null,
      maxJalaliDate: null,
      minDocDate: null,
      maxDocDate: null,
    };
  }
  for (const r of entityRes.rows) {
    countsByEntity[String(r.entity_type)] = {
      total: Number(r.total || 0),
      pending: Number(r.pending || 0),
      transferred: Number(r.transferred || 0),
      needsReview: Number(r.needs_review || 0),
      minJalaliDate: r.min_jalali_date ? String(r.min_jalali_date) : null,
      maxJalaliDate: r.max_jalali_date ? String(r.max_jalali_date) : null,
      minDocDate: r.min_doc_date ? String(r.min_doc_date) : null,
      maxDocDate: r.max_doc_date ? String(r.max_doc_date) : null,
    };
  }

  return {
    branchId: branch.id,
    branchName: branch.name,
    agents: agentsRes.rows.map((r) => mapAgentRow(r, branch.name)),
    checkpoints: cpRes.rows.map((r) => ({
      agentId: String(r.agent_id),
      branchId: String(r.branch_id),
      entityType: r.entity_type as SepidarEntityType,
      lastModDate: r.last_mod_date ? String(r.last_mod_date) : null,
      lastSourceId: r.last_source_id ? String(r.last_source_id) : null,
      lastDocDate: r.last_doc_date ? String(r.last_doc_date) : null,
      lastBatchId: r.last_batch_id ? String(r.last_batch_id) : null,
      totalReceived: Number(r.total_received || 0),
      lastSyncedAt: r.last_synced_at instanceof Date ? r.last_synced_at.toISOString() : r.last_synced_at ? String(r.last_synced_at) : null,
    })),
    countsByStatus,
    countsByEntity,
    recentRuns: runsRes.rows.map((r) => ({
      runId: String(r.run_id),
      batchId: String(r.batch_id),
      agentId: String(r.agent_id),
      branchId: String(r.branch_id),
      sourceDbName: String(r.source_db_name || SEPIDAR_DEFAULT_DB_NAME),
      entityType: r.entity_type as SepidarEntityType,
      mode: r.mode as SepidarSyncRunSummary['mode'],
      status: r.status as SepidarSyncRunSummary['status'],
      receivedCount: Number(r.received_count || 0),
      insertedCount: Number(r.inserted_count || 0),
      updatedCount: Number(r.updated_count || 0),
      duplicateCount: Number(r.duplicate_count || 0),
      conflictCount: Number(r.conflict_count || 0),
      errorCount: Number(r.error_count || 0),
      errorSummary: r.error_summary ? String(r.error_summary) : null,
      startedAt: r.started_at instanceof Date ? r.started_at.toISOString() : String(r.started_at || ''),
      finishedAt: r.finished_at instanceof Date ? r.finished_at.toISOString() : r.finished_at ? String(r.finished_at) : null,
    })),
    unresolvedErrorsCount: Number(errRes.rows[0]?.cnt || 0),
    unmappedCodesCount: Number(unmappedRes.rows[0]?.cnt || 0),
    serverAgentRelease: getSepidarAgentReleaseManifest(),
  };
}

export async function listSepidarStagingRecords(params: {
  branchId: string;
  entityGroup?: SepidarEntityGroup;
  entityType?: SepidarEntityType;
  entityTypes?: SepidarEntityType[];
  sourceIds?: string[];
  matchStatus?: string;
  titleMismatch?: 'mismatch' | 'matched';
  search?: string;
  month?: string;
  jalaliDate?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  records: SepidarStagingRecord[];
  total: number;
  titleMismatchCount: number;
  titleSyncEligibleCount: number;
}> {
  const pool = await getBranchSepidarPool(params.branchId);
  const conditions: string[] = ['branch_id = $1'];
  const values: unknown[] = [params.branchId];
  let idx = 2;

  if (params.entityGroup) {
    conditions.push(`entity_group = $${idx++}`);
    values.push(params.entityGroup);
  }
  if (params.entityType) {
    conditions.push(`entity_type = $${idx++}`);
    values.push(params.entityType);
  } else if (Array.isArray(params.entityTypes) && params.entityTypes.length > 0) {
    conditions.push(`entity_type = ANY($${idx++}::text[])`);
    values.push(params.entityTypes);
  } else if (params.entityGroup === 'master') {
    conditions.push(`entity_type = ANY($${idx++}::text[])`);
    values.push(SEPIDAR_MASTER_ENTITY_TYPES);
  }
  if (Array.isArray(params.sourceIds) && params.sourceIds.length > 0) {
    conditions.push(`source_id = ANY($${idx++}::text[])`);
    values.push(params.sourceIds.slice(0, 500));
  }
  if (params.matchStatus && params.matchStatus !== 'all') {
    conditions.push(`match_status = $${idx++}`);
    values.push(params.matchStatus);
  }
  if (params.month) {
    conditions.push(`jalali_year_month = $${idx++}`);
    values.push(params.month);
  }

  const bounds = resolveDateFilterBounds({
    jalaliDate: params.jalaliDate,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
  });
  if (bounds.fromIso || bounds.toIso) {
    // Documents match by doc_date (or jalali_date); master records match by source_mod_date or received/updated date in Tehran time
    const dateExpr = `CASE WHEN entity_group = 'document' THEN LEFT(COALESCE(doc_date, ''), 10) ELSE COALESCE(NULLIF(LEFT(COALESCE(source_mod_date, ''), 10), ''), TO_CHAR(COALESCE(updated_at, received_at) AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD')) END`;
    if (bounds.fromIso && bounds.toIso) {
      conditions.push(`(${dateExpr} >= $${idx} AND ${dateExpr} <= $${idx + 1})`);
      values.push(bounds.fromIso, bounds.toIso);
      idx += 2;
    } else if (bounds.fromIso) {
      conditions.push(`${dateExpr} >= $${idx++}`);
      values.push(bounds.fromIso);
    } else if (bounds.toIso) {
      conditions.push(`${dateExpr} <= $${idx++}`);
      values.push(bounds.toIso);
    }
  }

  if (params.search && params.search.trim()) {
    const rawSearch = params.search.trim();
    const normSearch = normalizePersianSearchParam(rawSearch);
    const searchClauses: string[] = [];
    if (normSearch) {
      const q = `%${normSearch}%`;
      searchClauses.push(
        `${pgNormalizePersianSql('source_id')} LIKE $${idx}`,
        `${pgNormalizePersianSql('doc_number')} LIKE $${idx}`,
        `${pgNormalizePersianSql('suggested_erp_label')} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'Title'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'Code'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'BarCode'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'Barcode'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'Name'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'LastName'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'PartyRealName'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'OtherPartyName'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'PartyPhone'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'PartyRef'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'DebitPartyRef'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'CreditPartyRef'")} LIKE $${idx}`,
        `${pgNormalizePersianSql("payload_json->>'Description'")} LIKE $${idx}`,
        `EXISTS (
        SELECT 1
        FROM sepidar_staging_records pm
        WHERE pm.branch_id = sepidar_staging_records.branch_id
          AND pm.entity_type = 'party'
          AND pm.source_id IN (
            TRIM(COALESCE(sepidar_staging_records.payload_json->>'PartyRef', '')),
            TRIM(COALESCE(sepidar_staging_records.payload_json->>'DebitPartyRef', '')),
            TRIM(COALESCE(sepidar_staging_records.payload_json->>'CreditPartyRef', ''))
          )
          AND (
            ${pgNormalizePersianSql("pm.payload_json->>'Title'")} LIKE $${idx}
            OR ${pgNormalizePersianSql("pm.payload_json->>'Name'")} LIKE $${idx}
            OR ${pgNormalizePersianSql("pm.payload_json->>'FirstName'")} LIKE $${idx}
            OR ${pgNormalizePersianSql("pm.payload_json->>'LastName'")} LIKE $${idx}
            OR ${pgNormalizePersianSql("COALESCE(pm.payload_json->>'Name', pm.payload_json->>'FirstName', '') || ' ' || COALESCE(pm.payload_json->>'LastName', '')")} LIKE $${idx}
            OR ${pgNormalizePersianSql("pm.payload_json->>'Code'")} LIKE $${idx}
          )
      )`
      );
      values.push(q);
      idx++;
    }

    // Also match Rial amounts (supports Persian/English digits, comma separators, and optional "ریال")
    const amountDigits = extractSearchAmountDigits(rawSearch);
    if (amountDigits) {
      const digitPattern = `%${amountDigits}%`;
      searchClauses.push(
        `CAST(ABS(COALESCE(net_amount_rial, 0)) AS TEXT) LIKE $${idx}`,
        `CAST(ABS(COALESCE(total_amount_rial, 0)) AS TEXT) LIKE $${idx}`,
        `COALESCE(payload_json->>'Total', '') LIKE $${idx}`,
        `COALESCE(payload_json->>'Amount', '') LIKE $${idx}`,
        `COALESCE(payload_json->>'Cash', '') LIKE $${idx}`,
        `COALESCE(payload_json->>'TotalNetPrice', '') LIKE $${idx}`,
        `COALESCE(payload_json->>'TotalPrice', '') LIKE $${idx}`,
        `COALESCE(payload_json->>'RemainingPrice', '') LIKE $${idx}`,
        `COALESCE(payload_json->>'SalePrice', '') LIKE $${idx}`,
        `COALESCE(payload_json->>'PurchasePrice', '') LIKE $${idx}`,
        `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(payload_json->'PosItems') = 'array' THEN payload_json->'PosItems' ELSE '[]'::jsonb END) elem WHERE COALESCE(elem->>'Amount', '') LIKE $${idx})`,
        `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(payload_json->'BankReceiptItems') = 'array' THEN payload_json->'BankReceiptItems' ELSE '[]'::jsonb END) elem WHERE COALESCE(elem->>'Amount', '') LIKE $${idx})`
      );
      values.push(digitPattern);
      idx++;
    }

    if (searchClauses.length > 0) {
      conditions.push(`(${searchClauses.join(' OR ')})`);
    }
  }

  const hasLinkedErpExpr = `(match_status <> 'rejected' AND (erp_record_id IS NOT NULL OR suggested_erp_id IS NOT NULL))`;
  const hasTitleDiffExpr = `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(diff_summary_json) = 'array' THEN diff_summary_json ELSE '[]'::jsonb END) d WHERE d->>'field' IN ('Title', 'TitleWarning'))`;
  const hasSyncableProductTitleDiffExpr = `(entity_type = 'item' AND erp_entity_type = 'product' AND erp_record_id IS NOT NULL AND match_status <> 'rejected' AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(diff_summary_json) = 'array' THEN diff_summary_json ELSE '[]'::jsonb END) d WHERE d->>'field' = 'Title' AND COALESCE(d->>'sourceValue', '') NOT LIKE 'بارکد در Title:%'))`;
  const titleMismatchClause = `(${hasLinkedErpExpr} AND ${hasTitleDiffExpr})`;
  const titleMatchedClause = `(${hasLinkedErpExpr} AND NOT ${hasTitleDiffExpr})`;

  const baseWhereSql = conditions.join(' AND ');
  const filteredConditions = [...conditions];
  if (params.titleMismatch === 'mismatch') {
    filteredConditions.push(titleMismatchClause);
  } else if (params.titleMismatch === 'matched') {
    filteredConditions.push(titleMatchedClause);
  }
  const whereSql = filteredConditions.join(' AND ');
  const limit = Math.max(1, Math.min(500, Number(params.limit || 100)));
  const offset = Math.max(0, Number(params.offset || 0));

  const isDocumentQuery =
    params.entityGroup === 'document' ||
    Boolean(params.entityType && (SEPIDAR_DOCUMENT_ENTITY_TYPES as string[]).includes(params.entityType)) ||
    Boolean(
      params.entityTypes &&
        params.entityTypes.some((t) => (SEPIDAR_DOCUMENT_ENTITY_TYPES as string[]).includes(t))
    );
  const orderByClause = isDocumentQuery
    ? `COALESCE(NULLIF(LEFT(COALESCE(doc_date, ''), 10), ''), TO_CHAR(updated_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD')) DESC, COALESCE(doc_date, '') DESC, CASE WHEN source_id ~ '^\\d+$' THEN source_id::bigint ELSE 0 END DESC, source_id DESC, id DESC`
    : `updated_at DESC, source_id DESC, id DESC`;

  const [countRes, mismatchCountRes, syncEligibleRes, rowsRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM sepidar_staging_records WHERE ${whereSql}`, values),
    pool.query(
      `SELECT COUNT(*)::int AS cnt FROM sepidar_staging_records WHERE ${baseWhereSql} AND ${titleMismatchClause}`,
      values
    ),
    pool.query(
      `SELECT COUNT(*)::int AS cnt FROM sepidar_staging_records WHERE branch_id = $1 AND entity_group = 'master' AND ${hasSyncableProductTitleDiffExpr}`,
      [params.branchId]
    ),
    pool.query(
      `SELECT * FROM sepidar_staging_records WHERE ${whereSql} ORDER BY ${orderByClause} LIMIT $${idx} OFFSET $${idx + 1}`,
      [...values, limit, offset]
    ),
  ]);

  const records = rowsRes.rows.map(mapStagingRow);
  await hydrateSepidarDocumentRecords(pool, params.branchId, records);

  return {
    records,
    total: Number(countRes.rows[0]?.total || 0),
    titleMismatchCount: Number(mismatchCountRes.rows[0]?.cnt || 0),
    titleSyncEligibleCount: Number(syncEligibleRes.rows[0]?.cnt || 0),
  };
}

export async function getSepidarMonthlyReconciliation(
  branchId: string,
  requestedYearMonth?: string,
  dateFilter?: { jalaliDate?: string; dateFrom?: string; dateTo?: string }
): Promise<SepidarMonthlyReconciliationReport> {
  const pool = await getBranchSepidarPool(branchId);
  const branch = await resolveBranchRecord(branchId);

  const monthsRes = await pool.query(
    `SELECT DISTINCT jalali_year_month
     FROM sepidar_staging_records
     WHERE branch_id = $1 AND entity_type IN ('sale_invoice', 'receipt') AND jalali_year_month IS NOT NULL
     ORDER BY jalali_year_month DESC`,
    [branchId]
  );
  const availableMonths = monthsRes.rows.map((r) => String(r.jalali_year_month));
  const bounds = resolveDateFilterBounds(dateFilter);
  const derivedMonthFromFilter = bounds.fromIso
    ? extractJalaliDateInfo(bounds.fromIso).jalaliYearMonth || ''
    : '';
  const fallbackNow = extractJalaliDateInfo(new Date().toISOString()).jalaliYearMonth || '1405-01';
  const targetMonth =
    (requestedYearMonth && /^\d{4}-\d{2}$/.test(requestedYearMonth) ? requestedYearMonth : '') ||
    derivedMonthFromFilter ||
    availableMonths[0] ||
    fallbackNow;
  if (!availableMonths.includes(targetMonth)) {
    availableMonths.unshift(targetMonth);
  }

  const useExplicitRange = Boolean(bounds.fromIso || bounds.toIso);
  const buildDocQuery = (entityType: 'sale_invoice' | 'receipt') => {
    if (useExplicitRange) {
      const conds = [`branch_id = $1`, `entity_type = $2`];
      const vals: unknown[] = [branchId, entityType];
      let pIdx = 3;
      if (bounds.fromIso) {
        conds.push(`LEFT(COALESCE(doc_date, ''), 10) >= $${pIdx++}`);
        vals.push(bounds.fromIso);
      }
      if (bounds.toIso) {
        conds.push(`LEFT(COALESCE(doc_date, ''), 10) <= $${pIdx++}`);
        vals.push(bounds.toIso);
      }
      return pool.query(`SELECT * FROM sepidar_staging_records WHERE ${conds.join(' AND ')}`, vals);
    }
    return pool.query(
      `SELECT * FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_type = $2 AND jalali_year_month = $3`,
      [branchId, entityType, targetMonth]
    );
  };

  const [salesRes, receiptsRes, mappingsRes, controlRes] = await Promise.all([
    buildDocQuery('sale_invoice'),
    buildDocQuery('receipt'),
    pool.query(`SELECT * FROM sepidar_status_mappings WHERE branch_id = $1`, [branchId]),
    pool.query(
      `SELECT * FROM sepidar_monthly_control_figures WHERE branch_id = $1 AND jalali_year_month = $2 LIMIT 1`,
      [branchId, targetMonth]
    ),
  ]);

  const statusMap = new Map<string, { meaning: SepidarMappedStatusMeaning; isConfirmed: boolean }>();
  for (const r of mappingsRes.rows) {
    statusMap.set(`${r.code_group}:${r.raw_code}`, {
      meaning: r.mapped_meaning as SepidarMappedStatusMeaning,
      isConfirmed: Boolean(r.is_confirmed),
    });
  }

  let confirmedInvoiceCount = 0;
  let grossSalesRial = 0;
  let discountRial = 0;
  let taxAndDutyRial = 0;
  let netSalesRial = 0;
  let returnsCount = 0;
  let returnsRial = 0;
  let remainingUnsettledRial = 0;
  let needsReviewCount = 0;
  let needsReviewAmountRial = 0;
  let transferredCount = 0;

  for (const row of salesRes.rows) {
    const rec = mapStagingRow(row);
    const p = rec.payload || {};
    if (rec.matchStatus === 'transferred') transferredCount++;

    const stateMapping =
      rec.rawStateCode !== null && rec.rawStateCode !== ''
        ? statusMap.get(`sale_state:${rec.rawStateCode}`)
        : undefined;
    const isUnmapped =
      rec.rawStateCode !== null &&
      rec.rawStateCode !== '' &&
      (!stateMapping || !stateMapping.isConfirmed || stateMapping.meaning === 'unmapped');

    if (
      isUnmapped ||
      rec.matchStatus === 'conflict' ||
      rec.matchStatus === 'needs_review' ||
      rec.matchStatus === 'updated_after_transfer'
    ) {
      needsReviewCount++;
      needsReviewAmountRial += rec.netAmountRial;
      if (isUnmapped) continue;
    }

    if (stateMapping?.meaning === 'cancelled' || stateMapping?.meaning === 'draft' || stateMapping?.meaning === 'ignored') {
      continue;
    }

    if (rec.isReturn || stateMapping?.meaning === 'returned') {
      returnsCount++;
      returnsRial += Math.abs(rec.netAmountRial);
      continue;
    }

    confirmedInvoiceCount++;
    grossSalesRial += toRialInteger(p.TotalPrice);
    discountRial += toRialInteger(p.TotalDiscount) + toRialInteger(p.TotalLoyaltyDiscount);
    taxAndDutyRial += toRialInteger(p.TotalTax) + toRialInteger(p.TotalDuty);
    netSalesRial += toRialInteger(p.TotalNetPrice);
    remainingUnsettledRial += toRialInteger(p.RemainingPrice);
  }

  let cashReceiptsRial = 0;
  let posCardReceiptsRial = 0;
  let bankReceiptsRial = 0;

  for (const row of receiptsRes.rows) {
    const rec = mapStagingRow(row);
    const stateMapping =
      rec.rawStateCode !== null && rec.rawStateCode !== ''
        ? statusMap.get(`receipt_state:${rec.rawStateCode}`)
        : undefined;
    if (stateMapping?.meaning === 'cancelled' || stateMapping?.meaning === 'draft' || stateMapping?.meaning === 'ignored') {
      continue;
    }
    const breakdown = extractReceiptChannelBreakdown(rec.payload || {});
    cashReceiptsRial += breakdown.cashRial;
    posCardReceiptsRial += breakdown.posCardRial;
    bankReceiptsRial += breakdown.bankTransferRial;
  }

  const cRow = controlRes.rows[0] || null;
  const controlFigures: SepidarMonthlyControlFigures | null = cRow
    ? {
        branchId,
        jalaliYearMonth: targetMonth,
        posInvoiceCount: cRow.pos_invoice_count !== null ? Number(cRow.pos_invoice_count) : null,
        posGrossSalesRial: cRow.pos_gross_sales_rial !== null ? Number(cRow.pos_gross_sales_rial) : null,
        posDiscountRial: cRow.pos_discount_rial !== null ? Number(cRow.pos_discount_rial) : null,
        posTaxDutyRial: cRow.pos_tax_duty_rial !== null ? Number(cRow.pos_tax_duty_rial) : null,
        posNetSalesRial: cRow.pos_net_sales_rial !== null ? Number(cRow.pos_net_sales_rial) : null,
        posReturnsRial: cRow.pos_returns_rial !== null ? Number(cRow.pos_returns_rial) : null,
        posCashReceiptsRial: cRow.pos_cash_receipts_rial !== null ? Number(cRow.pos_cash_receipts_rial) : null,
        posCardReceiptsRial: cRow.pos_card_receipts_rial !== null ? Number(cRow.pos_card_receipts_rial) : null,
        posBankReceiptsRial: cRow.pos_bank_receipts_rial !== null ? Number(cRow.pos_bank_receipts_rial) : null,
        notes: String(cRow.notes || ''),
        updatedBy: cRow.updated_by ? String(cRow.updated_by) : null,
        updatedAt: cRow.updated_at instanceof Date ? cRow.updated_at.toISOString() : cRow.updated_at ? String(cRow.updated_at) : null,
      }
    : null;

  const diff = (actual: number, expected: number | null | undefined): number | null =>
    expected === null || expected === undefined ? null : actual - expected;

  return {
    branchId: branch.id,
    branchName: branch.name,
    jalaliYearMonth: targetMonth,
    availableMonths,
    computed: {
      confirmedInvoiceCount,
      grossSalesRial,
      discountRial,
      taxAndDutyRial,
      netSalesRial,
      returnsCount,
      returnsRial,
      cashReceiptsRial,
      posCardReceiptsRial,
      bankReceiptsRial,
      remainingUnsettledRial,
      needsReviewCount,
      needsReviewAmountRial,
      transferredCount,
    },
    controlFigures,
    variances: {
      invoiceCountDiff: diff(confirmedInvoiceCount, controlFigures?.posInvoiceCount),
      grossSalesDiffRial: diff(grossSalesRial, controlFigures?.posGrossSalesRial),
      discountDiffRial: diff(discountRial, controlFigures?.posDiscountRial),
      taxDutyDiffRial: diff(taxAndDutyRial, controlFigures?.posTaxDutyRial),
      netSalesDiffRial: diff(netSalesRial, controlFigures?.posNetSalesRial),
      returnsDiffRial: diff(returnsRial, controlFigures?.posReturnsRial),
      cashReceiptsDiffRial: diff(cashReceiptsRial, controlFigures?.posCashReceiptsRial),
      cardReceiptsDiffRial: diff(posCardReceiptsRial, controlFigures?.posCardReceiptsRial),
      bankReceiptsDiffRial: diff(bankReceiptsRial, controlFigures?.posBankReceiptsRial),
    },
  };
}

export async function saveSepidarMonthlyControlFigures(params: {
  branchId: string;
  jalaliYearMonth: string;
  figures: Partial<SepidarMonthlyControlFigures>;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<SepidarMonthlyReconciliationReport> {
  if (!/^\d{4}-\d{2}$/.test(params.jalaliYearMonth)) {
    throw new Error('فرمت ماه شمسی نامعتبر است (مثال معتبر: 1405-01).');
  }
  const pool = await getBranchSepidarPool(params.branchId);
  const optBigInt = (v: unknown): number | null =>
    v === null || v === undefined || v === '' ? null : toRialInteger(v);
  const optInt = (v: unknown): number | null =>
    v === null || v === undefined || v === '' ? null : Math.round(Number(v) || 0);

  await pool.query(
    `INSERT INTO sepidar_monthly_control_figures
      (branch_id, jalali_year_month, pos_invoice_count, pos_gross_sales_rial, pos_discount_rial,
       pos_tax_duty_rial, pos_net_sales_rial, pos_returns_rial, pos_cash_receipts_rial,
       pos_card_receipts_rial, pos_bank_receipts_rial, notes, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
     ON CONFLICT (branch_id, jalali_year_month)
     DO UPDATE SET
       pos_invoice_count = EXCLUDED.pos_invoice_count,
       pos_gross_sales_rial = EXCLUDED.pos_gross_sales_rial,
       pos_discount_rial = EXCLUDED.pos_discount_rial,
       pos_tax_duty_rial = EXCLUDED.pos_tax_duty_rial,
       pos_net_sales_rial = EXCLUDED.pos_net_sales_rial,
       pos_returns_rial = EXCLUDED.pos_returns_rial,
       pos_cash_receipts_rial = EXCLUDED.pos_cash_receipts_rial,
       pos_card_receipts_rial = EXCLUDED.pos_card_receipts_rial,
       pos_bank_receipts_rial = EXCLUDED.pos_bank_receipts_rial,
       notes = EXCLUDED.notes,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [
      params.branchId,
      params.jalaliYearMonth,
      optInt(params.figures.posInvoiceCount),
      optBigInt(params.figures.posGrossSalesRial),
      optBigInt(params.figures.posDiscountRial),
      optBigInt(params.figures.posTaxDutyRial),
      optBigInt(params.figures.posNetSalesRial),
      optBigInt(params.figures.posReturnsRial),
      optBigInt(params.figures.posCashReceiptsRial),
      optBigInt(params.figures.posCardReceiptsRial),
      optBigInt(params.figures.posBankReceiptsRial),
      String(params.figures.notes || '').slice(0, 500),
      params.actor.username,
    ]
  );

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'monthly_control_figures_saved',
    entityType: 'monthly_control',
    targetId: params.jalaliYearMonth,
    details: { jalaliYearMonth: params.jalaliYearMonth },
    ipAddress: params.ipAddress,
  });

  return getSepidarMonthlyReconciliation(params.branchId, params.jalaliYearMonth);
}

export async function listSepidarSyncRuns(
  branchId: string,
  options?: {
    limit?: number;
    offset?: number;
    dateFilter?: { jalaliDate?: string; dateFrom?: string; dateTo?: string };
  }
): Promise<{ runs: SepidarSyncRunSummary[]; total: number }> {
  const pool = await getBranchSepidarPool(branchId);
  const bounds = resolveDateFilterBounds(options?.dateFilter);
  const conds = ['branch_id = $1'];
  const vals: unknown[] = [branchId];
  let idx = 2;
  if (bounds.fromIso) {
    conds.push(`TO_CHAR(started_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD') >= $${idx++}`);
    vals.push(bounds.fromIso);
  }
  if (bounds.toIso) {
    conds.push(`TO_CHAR(started_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD') <= $${idx++}`);
    vals.push(bounds.toIso);
  }
  const whereSql = conds.join(' AND ');
  const limit = Math.max(1, Math.min(500, Number(options?.limit || 100)));
  const offset = Math.max(0, Number(options?.offset || 0));

  const [countRes, rowsRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM sepidar_sync_runs WHERE ${whereSql}`, vals),
    pool.query(
      `SELECT * FROM sepidar_sync_runs WHERE ${whereSql} ORDER BY started_at DESC, run_id DESC LIMIT $${idx} OFFSET $${idx + 1}`,
      [...vals, limit, offset]
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.total || 0),
    runs: rowsRes.rows.map((r) => ({
      runId: String(r.run_id),
      batchId: String(r.batch_id),
      agentId: String(r.agent_id),
      branchId: String(r.branch_id),
      sourceDbName: String(r.source_db_name || SEPIDAR_DEFAULT_DB_NAME),
      entityType: r.entity_type as SepidarEntityType,
      mode: r.mode as SepidarSyncRunSummary['mode'],
      status: r.status as SepidarSyncRunSummary['status'],
      receivedCount: Number(r.received_count || 0),
      insertedCount: Number(r.inserted_count || 0),
      updatedCount: Number(r.updated_count || 0),
      duplicateCount: Number(r.duplicate_count || 0),
      conflictCount: Number(r.conflict_count || 0),
      errorCount: Number(r.error_count || 0),
      errorSummary: r.error_summary ? String(r.error_summary) : null,
      startedAt: r.started_at instanceof Date ? r.started_at.toISOString() : String(r.started_at || ''),
      finishedAt: r.finished_at instanceof Date ? r.finished_at.toISOString() : r.finished_at ? String(r.finished_at) : null,
    })),
  };
}

export async function listSepidarErrors(
  branchId: string,
  options?: {
    limit?: number;
    offset?: number;
    search?: string;
    dateFilter?: { jalaliDate?: string; dateFrom?: string; dateTo?: string };
  }
): Promise<{ errors: SepidarErrorLogItem[]; total: number }> {
  const pool = await getBranchSepidarPool(branchId);
  const bounds = resolveDateFilterBounds(options?.dateFilter);
  const conds = ['branch_id = $1'];
  const vals: unknown[] = [branchId];
  let idx = 2;
  if (bounds.fromIso) {
    conds.push(`TO_CHAR(created_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD') >= $${idx++}`);
    vals.push(bounds.fromIso);
  }
  if (bounds.toIso) {
    conds.push(`TO_CHAR(created_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD') <= $${idx++}`);
    vals.push(bounds.toIso);
  }
  if (options?.search && options.search.trim()) {
    const rawSearch = options.search.trim();
    const normSearch = normalizePersianSearchParam(rawSearch);
    const searchParts: string[] = [];
    if (normSearch) {
      const q = `%${normSearch}%`;
      searchParts.push(
        `${pgNormalizePersianSql('error_code')} LIKE $${idx}`,
        `${pgNormalizePersianSql('error_message')} LIKE $${idx}`,
        `${pgNormalizePersianSql('entity_type')} LIKE $${idx}`,
        `${pgNormalizePersianSql('source_id')} LIKE $${idx}`,
        `${pgNormalizePersianSql('severity')} LIKE $${idx}`
      );
      vals.push(q);
      idx++;
    }
    const amountDigits = extractSearchAmountDigits(rawSearch);
    if (amountDigits) {
      searchParts.push(`COALESCE(error_message, '') LIKE $${idx}`);
      vals.push(`%${amountDigits}%`);
      idx++;
    }
    if (searchParts.length > 0) {
      conds.push(`(${searchParts.join(' OR ')})`);
    }
  }
  const whereSql = conds.join(' AND ');
  const limit = Math.max(1, Math.min(500, Number(options?.limit || 100)));
  const offset = Math.max(0, Number(options?.offset || 0));

  const [countRes, rowsRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM sepidar_error_logs WHERE ${whereSql}`, vals),
    pool.query(
      `SELECT * FROM sepidar_error_logs WHERE ${whereSql} ORDER BY created_at DESC, id DESC LIMIT $${idx} OFFSET $${idx + 1}`,
      [...vals, limit, offset]
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.total || 0),
    errors: rowsRes.rows.map((r) => ({
      id: Number(r.id),
      branchId: String(r.branch_id),
      agentId: r.agent_id ? String(r.agent_id) : null,
      runId: r.run_id ? String(r.run_id) : null,
      entityType: r.entity_type ? String(r.entity_type) : null,
      sourceId: r.source_id ? String(r.source_id) : null,
      severity: (r.severity || 'error') as SepidarErrorLogItem['severity'],
      errorCode: String(r.error_code || 'SYNC_ERROR'),
      errorMessage: String(r.error_message || ''),
      details: r.details_json && typeof r.details_json === 'object' ? r.details_json : {},
      resolved: Boolean(r.resolved),
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || ''),
    })),
  };
}

export async function resolveSepidarError(
  branchId: string,
  errorId: number,
  actor: PgUserPublic,
  ipAddress?: string
): Promise<void> {
  const pool = await getBranchSepidarPool(branchId);
  await pool.query(
    `UPDATE sepidar_error_logs SET resolved = TRUE WHERE id = $1 AND branch_id = $2`,
    [errorId, branchId]
  );
  await writeSepidarAuditLog({
    branchId,
    actorUserId: actor.id,
    actorUsername: actor.username,
    action: 'error_marked_resolved',
    entityType: 'error_log',
    targetId: String(errorId),
    ipAddress,
  });
}

export async function listSepidarTransferHistory(
  branchId: string,
  dateFilter?: { jalaliDate?: string; dateFrom?: string; dateTo?: string },
  pagination?: {
    historyLimit?: number;
    historyOffset?: number;
    docsLimit?: number;
    docsOffset?: number;
    auditLimit?: number;
    auditOffset?: number;
    search?: string;
  }
): Promise<{
  history: SepidarTransferHistoryItem[];
  historyTotal: number;
  importedDocuments: SepidarImportedDocumentRecord[];
  importedDocumentsTotal: number;
  auditLogs: SepidarAuditLogItem[];
  auditLogsTotal: number;
}> {
  const pool = await getBranchSepidarPool(branchId);
  const bounds = resolveDateFilterBounds(dateFilter);
  const rawSearch = pagination?.search?.trim() || '';
  const normSearch = rawSearch ? normalizePersianSearchParam(rawSearch) : '';
  const amountDigits = rawSearch ? extractSearchAmountDigits(rawSearch) : '';

  const runPaginatedQuery = async (opts: {
    table: 'sepidar_transfer_history' | 'sepidar_imported_documents' | 'sepidar_audit_logs';
    dateExpr: string;
    orderCol: string;
    limit?: number;
    offset?: number;
    searchCols: string[];
    amountCols?: string[];
  }) => {
    const conds = ['branch_id = $1'];
    const vals: unknown[] = [branchId];
    let idx = 2;
    if (bounds.fromIso) {
      conds.push(`${opts.dateExpr} >= $${idx++}`);
      vals.push(bounds.fromIso);
    }
    if (bounds.toIso) {
      conds.push(`${opts.dateExpr} <= $${idx++}`);
      vals.push(bounds.toIso);
    }
    if (normSearch || (amountDigits && opts.amountCols && opts.amountCols.length > 0)) {
      const parts: string[] = [];
      if (normSearch) {
        const q = `%${normSearch}%`;
        parts.push(...opts.searchCols.map((col) => `${pgNormalizePersianSql(col)} LIKE $${idx}`));
        vals.push(q);
        idx++;
      }
      if (amountDigits && opts.amountCols && opts.amountCols.length > 0) {
        const dPattern = `%${amountDigits}%`;
        for (const acol of opts.amountCols) {
          parts.push(`CAST(ABS(COALESCE(${acol}, 0)) AS TEXT) LIKE $${idx}`);
        }
        vals.push(dPattern);
        idx++;
      }
      conds.push(`(${parts.join(' OR ')})`);
    }
    const whereSql = conds.join(' AND ');
    const lim = Math.max(1, Math.min(500, Number(opts.limit || 100)));
    const off = Math.max(0, Number(opts.offset || 0));
    const [countRes, rowsRes] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total FROM ${opts.table} WHERE ${whereSql}`, vals),
      pool.query(
        `SELECT * FROM ${opts.table} WHERE ${whereSql} ORDER BY ${opts.orderCol} DESC, id DESC LIMIT $${idx} OFFSET $${idx + 1}`,
        [...vals, lim, off]
      ),
    ]);
    return {
      total: Number(countRes.rows[0]?.total || 0),
      rows: rowsRes.rows,
    };
  };

  const [histRes, docsRes, auditRes] = await Promise.all([
    runPaginatedQuery({
      table: 'sepidar_transfer_history',
      dateExpr: `TO_CHAR(approved_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD')`,
      orderCol: 'approved_at',
      limit: pagination?.historyLimit,
      offset: pagination?.historyOffset,
      searchCols: ['transfer_batch_id', 'entity_type', 'transfer_scope', 'approved_by', 'notes'],
      amountCols: ['total_amount_rial'],
    }),
    runPaginatedQuery({
      table: 'sepidar_imported_documents',
      dateExpr: `COALESCE(NULLIF(LEFT(COALESCE(doc_date, ''), 10), ''), TO_CHAR(approved_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD'))`,
      orderCol: `COALESCE(NULLIF(LEFT(COALESCE(doc_date, ''), 10), ''), TO_CHAR(approved_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD')) DESC, COALESCE(doc_date, '') DESC, approved_at`,
      limit: pagination?.docsLimit,
      offset: pagination?.docsOffset,
      searchCols: ['doc_number', 'source_id', 'jalali_date', 'doc_date', 'doc_type', 'approved_by', 'transfer_batch_id'],
      amountCols: ['net_amount_rial', 'total_amount_rial'],
    }),
    runPaginatedQuery({
      table: 'sepidar_audit_logs',
      dateExpr: `TO_CHAR(created_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD')`,
      orderCol: 'created_at',
      limit: pagination?.auditLimit,
      offset: pagination?.auditOffset,
      searchCols: ['action', 'actor_username', 'target_id', 'entity_type'],
    }),
  ]);

  return {
    historyTotal: histRes.total,
    history: histRes.rows.map((r) => ({
      id: String(r.id),
      branchId: String(r.branch_id),
      transferBatchId: String(r.transfer_batch_id),
      transferScope: r.transfer_scope as 'master' | 'document',
      entityType: String(r.entity_type),
      recordCount: Number(r.record_count || 0),
      totalAmountRial: Number(r.total_amount_rial || 0),
      summary: r.summary_json && typeof r.summary_json === 'object' ? r.summary_json : {},
      approvedBy: String(r.approved_by || ''),
      approvedAt: r.approved_at instanceof Date ? r.approved_at.toISOString() : String(r.approved_at || ''),
      notes: String(r.notes || ''),
    })),
    importedDocumentsTotal: docsRes.total,
    importedDocuments: docsRes.rows.map((r) => ({
      id: String(r.id),
      stagingRecordId: String(r.staging_record_id),
      branchId: String(r.branch_id),
      agentId: String(r.agent_id),
      sourceSystem: 'sepidar',
      sourceDbName: String(r.source_db_name || SEPIDAR_DEFAULT_DB_NAME),
      docType: r.doc_type as SepidarDocumentEntityType,
      sourceId: String(r.source_id),
      docNumber: r.doc_number ? String(r.doc_number) : null,
      docDate: r.doc_date ? String(r.doc_date) : null,
      jalaliDate: r.jalali_date ? String(r.jalali_date) : null,
      jalaliYearMonth: r.jalali_year_month ? String(r.jalali_year_month) : null,
      isReturn: Boolean(r.is_return),
      mappedStatus: String(r.mapped_status || 'confirmed'),
      rawStateCode: r.raw_state_code ? String(r.raw_state_code) : null,
      totalAmountRial: Number(r.total_amount_rial || 0),
      netAmountRial: Number(r.net_amount_rial || 0),
      resolvedRefs: r.resolved_refs_json && typeof r.resolved_refs_json === 'object' ? r.resolved_refs_json : {},
      documentSnapshot: r.document_snapshot_json && typeof r.document_snapshot_json === 'object' ? r.document_snapshot_json : {},
      affectsInventory: Boolean(r.affects_inventory),
      affectsTreasury: Boolean(r.affects_treasury),
      approvedBy: String(r.approved_by || ''),
      approvedAt: r.approved_at instanceof Date ? r.approved_at.toISOString() : String(r.approved_at || ''),
      transferBatchId: String(r.transfer_batch_id),
    })),
    auditLogsTotal: auditRes.total,
    auditLogs: auditRes.rows.map((r) => ({
      id: Number(r.id),
      branchId: String(r.branch_id),
      agentId: r.agent_id ? String(r.agent_id) : null,
      actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
      actorUsername: String(r.actor_username || ''),
      action: String(r.action || ''),
      entityType: r.entity_type ? String(r.entity_type) : null,
      targetId: r.target_id ? String(r.target_id) : null,
      details: r.details_json && typeof r.details_json === 'object' ? r.details_json : {},
      ipAddress: r.ip_address ? String(r.ip_address) : null,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || ''),
    })),
  };
}

export async function listSepidarOperationHistory(
  branchId: string,
  options?: {
    dateFilter?: { jalaliDate?: string; dateFrom?: string; dateTo?: string };
    search?: string;
    limit?: number;
    offset?: number;
  }
): Promise<{ logs: SepidarAuditLogItem[]; total: number }> {
  const pool = await getBranchSepidarPool(branchId);
  const bounds = resolveDateFilterBounds(options?.dateFilter);
  const conds = ['branch_id = $1'];
  const vals: unknown[] = [branchId];
  let idx = 2;

  const dateExpr = `TO_CHAR(created_at AT TIME ZONE 'Asia/Tehran', 'YYYY-MM-DD')`;
  if (bounds.fromIso) {
    conds.push(`${dateExpr} >= $${idx++}`);
    vals.push(bounds.fromIso);
  }
  if (bounds.toIso) {
    conds.push(`${dateExpr} <= $${idx++}`);
    vals.push(bounds.toIso);
  }
  const rawSearch = options?.search?.trim() || '';
  if (rawSearch) {
    const normSearch = normalizePersianSearchParam(rawSearch);
    if (normSearch) {
      const q = `%${normSearch}%`;
      conds.push(
        `(${pgNormalizePersianSql('action')} LIKE $${idx} OR ${pgNormalizePersianSql('actor_username')} LIKE $${idx} OR ${pgNormalizePersianSql('target_id')} LIKE $${idx} OR ${pgNormalizePersianSql('entity_type')} LIKE $${idx} OR ${pgNormalizePersianSql('agent_id')} LIKE $${idx} OR ${pgNormalizePersianSql('details_json::text')} LIKE $${idx})`
      );
      vals.push(q);
      idx++;
    }
  }

  const whereSql = conds.join(' AND ');
  const limit = Math.max(1, Math.min(500, Number(options?.limit || 50)));
  const offset = Math.max(0, Number(options?.offset || 0));

  const [countRes, rowsRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM sepidar_audit_logs WHERE ${whereSql}`, vals),
    pool.query(
      `SELECT * FROM sepidar_audit_logs WHERE ${whereSql} ORDER BY created_at DESC, id DESC LIMIT $${idx} OFFSET $${idx + 1}`,
      [...vals, limit, offset]
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.total || 0),
    logs: rowsRes.rows.map((r) => ({
      id: Number(r.id),
      branchId: String(r.branch_id),
      agentId: r.agent_id ? String(r.agent_id) : null,
      actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
      actorUsername: String(r.actor_username || ''),
      action: String(r.action || ''),
      entityType: r.entity_type ? String(r.entity_type) : null,
      targetId: r.target_id ? String(r.target_id) : null,
      details: r.details_json && typeof r.details_json === 'object' ? r.details_json : {},
      ipAddress: r.ip_address ? String(r.ip_address) : null,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || ''),
    })),
  };
}

export async function listErpLinkCandidates(actor: PgUserPublic, branchId: string): Promise<{
  products: Array<{
    id: string;
    label: string;
    code?: string;
    accountId?: string;
    barcode?: string;
    periodId?: string;
    periodName?: string;
  }>;
  productCategories: Array<{
    id: string;
    name: string;
    defaultSupplyType?: 'produced' | 'resale' | 'repackaged';
  }>;
  items: Array<{ id: string; label: string; code?: string; barcode?: string }>;
  customers: Array<{ id: string; label: string; code?: string }>;
  suppliers: Array<{ id: string; label: string }>;
  bankAccounts: Array<{ id: string; label: string }>;
  posTerminals: Array<{ id: string; label: string }>;
  cashDrawers: Array<{ id: string; label: string }>;
  warehouses: Array<{ id: string; label: string }>;
}> {
  const erp = await loadErpMasterSnapshot(actor, branchId);
  const periodNameMap = new Map<string, string>(
    erp.periods.map((pr) => [String(pr?.id || ''), String(pr?.name || pr?.id || '')])
  );
  // STRICT RULE: Only active-period Sales Final Products are eligible for Sepidar item linking
  const sortedProducts = erp.products
    .filter((x) => String(x?.periodId || '') === erp.activePeriodId)
    .sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), 'fa'));
  const activeProductCategories = filterRecordsByActivePeriod(erp.productCategories, erp.activePeriodId)
    .sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), 'fa'));

  const activeCustomers = filterRecordsByActivePeriod(erp.customers, erp.activePeriodId);
  const activeSuppliers = filterRecordsByActivePeriod(erp.suppliers, erp.activePeriodId);
  const activeBankAccounts = filterRecordsByActivePeriod(erp.bankAccounts, erp.activePeriodId);
  const activePosTerminals = filterRecordsByActivePeriod(erp.posTerminals, erp.activePeriodId);
  const activeCashDrawers = filterRecordsByActivePeriod(erp.cashDrawers, erp.activePeriodId);
  const activeWarehouses = filterRecordsByActivePeriod(erp.warehouses, erp.activePeriodId);

  return {
    products: sortedProducts.map((x) => {
      const acc = x.accountId ? String(x.accountId).trim() : '';
      const pName = x.periodId ? periodNameMap.get(String(x.periodId)) || '' : '';
      return {
        id: String(x.id),
        label: `${x.name || ''} — کد حسابداری: ${acc || 'ندارد'}${pName ? ` (${pName})` : ''}`,
        code: x.code ? String(x.code) : undefined,
        accountId: acc || undefined,
        barcode: x.barcode ? String(x.barcode) : undefined,
        periodId: x.periodId ? String(x.periodId) : undefined,
        periodName: pName || undefined,
      };
    }),
    productCategories: activeProductCategories.map((c) => ({
      id: String(c.id),
      name: String(c.name || c.id),
      defaultSupplyType:
        c.defaultSupplyType === 'resale' || c.defaultSupplyType === 'repackaged' || c.defaultSupplyType === 'produced'
          ? c.defaultSupplyType
          : c.isPurchased
          ? 'resale'
          : 'produced',
    })),
    items: [], // Intentionally empty — Sepidar POS items must NEVER link to inventory/warehouse items
    customers: activeCustomers.map((x) => ({
      id: String(x.id),
      label: `${x.name || ''} (${x.code || 'بدون کد'})`,
      code: x.code ? String(x.code) : undefined,
    })),
    suppliers: activeSuppliers.map((x) => ({
      id: String(x.id),
      label: String(x.name || x.id),
    })),
    bankAccounts: activeBankAccounts.map((x) => ({
      id: String(x.id),
      label: `${x.bankName || 'بانک'} - ${x.branchName || ''} (${maskSensitiveAccountNumber(x.accountNo)})`,
    })),
    posTerminals: activePosTerminals.map((x) => ({
      id: String(x.id),
      label: `${x.pspName || 'POS'} - پایانه ${x.terminalId || x.id}`,
    })),
    cashDrawers: activeCashDrawers.map((x) => ({
      id: String(x.id),
      label: `${x.name || x.id} (${x.code || ''})`,
    })),
    warehouses: activeWarehouses.map((x) => ({
      id: String(x.id),
      label: `${x.name || x.id} (${x.code || ''})`,
    })),
  };
}

/* ============================================================================
 * PHASE 1: DAILY SALES & CASH DASHBOARD (STAGING-ONLY, ZERO ERP SIDE EFFECTS)
 * ============================================================================ */

function getTodayIsoTehran(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function resolveDocCashId(payload: Record<string, any>): string | null {
  const raw = payload?.CashRef;
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  return String(raw).trim();
}

function resolvePartyDisplay(
  payload: Record<string, any>,
  partyLookup: Map<string, { name: string; phone: string | null }>
): { partySourceId: string | null; partyName: string; partyPhone: string | null } {
  const ref =
    payload?.PartyRef !== undefined && payload?.PartyRef !== null && String(payload.PartyRef).trim() !== ''
      ? String(payload.PartyRef).trim()
      : null;
  const master = ref ? partyLookup.get(ref) : undefined;
  const realName = String(payload?.PartyRealName || payload?.OtherPartyName || '').trim();
  const rawInvoicePhone = String(payload?.PartyPhone ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .trim();
  const invoicePhoneDigits = rawInvoicePhone.replace(/[^0-9]/g, '');
  const realPhone =
    rawInvoicePhone && invoicePhoneDigits.length >= 4 && !/^0+$/.test(invoicePhoneDigits)
      ? rawInvoicePhone
      : null;
  return {
    partySourceId: ref,
    partyName: master?.name || realName || (ref ? `طرف‌حساب #${ref}` : 'مشتری حضوری / بدون طرف‌حساب'),
    // Prefer invoice-level PartyPhone (entered directly on walk-in/miscellaneous customer invoices) over master phone
    partyPhone: realPhone || master?.phone || null,
  };
}

function getReceiptLinkedInvoiceRefs(payload: Record<string, any>): string[] {
  const refs: string[] = [];
  const settlements = Array.isArray(payload?.Settlements) ? payload.Settlements : [];
  for (const s of settlements) {
    if (!s || typeof s !== 'object') continue;
    if (s.SaleInvoiceRef !== undefined && s.SaleInvoiceRef !== null && String(s.SaleInvoiceRef).trim() !== '') {
      refs.push(String(s.SaleInvoiceRef).trim());
    }
    if (s.VoucherRef !== undefined && s.VoucherRef !== null && String(s.VoucherRef).trim() !== '') {
      refs.push(String(s.VoucherRef).trim());
    }
    if (Array.isArray(s.Items)) {
      for (const it of s.Items) {
        if (!it || typeof it !== 'object') continue;
        if (it.SaleInvoiceRef !== undefined && it.SaleInvoiceRef !== null && String(it.SaleInvoiceRef).trim() !== '') {
          refs.push(String(it.SaleInvoiceRef).trim());
        }
        if (it.VoucherRef !== undefined && it.VoucherRef !== null && String(it.VoucherRef).trim() !== '') {
          refs.push(String(it.VoucherRef).trim());
        }
      }
    }
  }
  return Array.from(new Set(refs));
}

export async function getSepidarDailyDashboard(params: {
  branchId: string;
  date?: string;
  cashId?: string;
}): Promise<SepidarDailyDashboardReport> {
  const primaryPool = await getPrimarySepidarPool();
  const branchPool = await getBranchSepidarPool(params.branchId);
  const branch = await resolveBranchRecord(params.branchId);
  const todayIso = getTodayIsoTehran();

  let targetDate = todayIso;
  if (params.date && params.date.trim()) {
    const normalized = normalizeSyncStartDate(params.date.trim());
    if (normalized) targetDate = normalized;
  }
  const targetJalali = extractJalaliDateInfo(targetDate).jalaliDate || targetDate;
  const selectedCashId = String(params.cashId || 'all').trim() || 'all';

  // Fetch metadata, agents, status mappings, settings, target-day documents, and daily reconciliation in parallel
  const [agentsRes, errCountRes, mappingsRes, mastersRes, cashSettingsRes, dayDocsRes, allEntriesRes, reconRes] =
    await Promise.all([
      primaryPool.query(
        `SELECT * FROM sepidar_agents WHERE branch_id = $1 AND status <> 'revoked' ORDER BY created_at DESC`,
        [branch.id]
      ),
      branchPool.query(
        `SELECT COUNT(*)::int AS cnt FROM sepidar_error_logs WHERE branch_id = $1 AND resolved = FALSE`,
        [branch.id]
      ),
      branchPool.query(`SELECT * FROM sepidar_status_mappings WHERE branch_id = $1`, [branch.id]),
      branchPool.query(
        `SELECT entity_type, source_id, payload_json
         FROM sepidar_staging_records
         WHERE branch_id = $1 AND entity_type IN ('cash', 'pos', 'party', 'bank_account')`,
        [branch.id]
      ),
      branchPool.query(`SELECT * FROM sepidar_cash_box_settings WHERE branch_id = $1`, [branch.id]),
      branchPool.query(
        `SELECT * FROM sepidar_staging_records
         WHERE branch_id = $1
           AND entity_type IN ('sale_invoice', 'receipt', 'payment')
           AND LEFT(COALESCE(doc_date, ''), 10) = $2
         ORDER BY doc_date ASC, source_id ASC`,
        [branch.id, targetDate]
      ),
      branchPool.query(
        `SELECT * FROM sepidar_daily_cash_entries
         WHERE branch_id = $1 AND entry_date <= $2
         ORDER BY entry_date ASC`,
        [branch.id, targetDate]
      ),
      branchPool.query(
        `SELECT * FROM sepidar_daily_reconciliations
         WHERE branch_id = $1 AND entry_date = $2
         LIMIT 1`,
        [branch.id, targetDate]
      ),
    ]);

  // 1) Sync freshness & agent telemetry
  const agents = agentsRes.rows.map((r) => mapAgentRow(r, branch.name));
  const onlineAgentsCount = agents.filter((a) => a.online).length;
  const unresolvedSyncErrorsCount = Number(errCountRes.rows[0]?.cnt || 0);
  const lastSuccessfulSyncAt =
    agents
      .map((a) => a.lastSuccessfulSyncAt)
      .filter((x): x is string => Boolean(x))
      .sort()
      .pop() || null;
  const lastSeenAt =
    agents
      .map((a) => a.lastSeenAt)
      .filter((x): x is string => Boolean(x))
      .sort()
      .pop() || null;

  let isDataFresh = true;
  let freshnessReason: string | null = null;
  if (agents.length === 0) {
    isDataFresh = false;
    freshnessReason = 'هنوز هیچ سرویس ویندوزی صندوق برای این شعبه ثبت و متصل نشده است.';
  } else if (!lastSuccessfulSyncAt) {
    isDataFresh = false;
    freshnessReason = 'هنوز هیچ دریافت موفقی از سرویس صندوق ثبت نشده است.';
  } else {
    const lastSyncMs = new Date(lastSuccessfulSyncAt).getTime();
    const ageMinutes = Math.floor((Date.now() - lastSyncMs) / 60000);
    const lastSyncDayTehran = (() => {
      try {
        return new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Tehran',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(lastSyncMs));
      } catch {
        return lastSuccessfulSyncAt.slice(0, 10);
      }
    })();
    if (targetDate === todayIso && (onlineAgentsCount === 0 || ageMinutes > 30)) {
      isDataFresh = false;
      freshnessReason =
        onlineAgentsCount === 0
          ? 'سرویس ویندوزی صندوق در حال حاضر آفلاین است و ممکن است آخرین اسناد امروز هنوز دریافت نشده باشند.'
          : `آخرین دریافت موفق بیش از ${ageMinutes.toLocaleString('fa-IR')} دقیقه قبل بوده است.`;
    } else if (targetDate < todayIso && lastSyncDayTehran <= targetDate) {
      isDataFresh = false;
      freshnessReason =
        'آخرین دریافت موفق قبل از پایان این روز بوده است؛ ممکن است اسناد پایانی این تاریخ هنوز کامل دریافت نشده باشند.';
    }
  }
  if (unresolvedSyncErrorsCount > 0 && !freshnessReason) {
    isDataFresh = false;
    freshnessReason = `${unresolvedSyncErrorsCount.toLocaleString('fa-IR')} خطای همگام‌سازی باز برای این شعبه ثبت شده است.`;
  }

  // 2) Master lookups (cash, pos, party, bank_account) & status mappings
  const statusMap = new Map<string, { meaning: SepidarMappedStatusMeaning; isConfirmed: boolean; labelFa: string }>();
  for (const r of mappingsRes.rows) {
    statusMap.set(`${r.code_group}:${r.raw_code}`, {
      meaning: r.mapped_meaning as SepidarMappedStatusMeaning,
      isConfirmed: Boolean(r.is_confirmed),
      labelFa: String(r.label_fa || ''),
    });
  }

  const cashLookup = new Map<string, string>();
  const activeMasterCashSet = new Set<string>();
  const inactiveCashIds = new Set<string>();
  const posLookup = new Map<string, { title: string; terminalNumber: string | null }>();
  const partyLookup = new Map<string, { name: string; phone: string | null }>();
  const bankAccLookup = new Map<string, string>();

  for (const r of mastersRes.rows) {
    const sid = String(r.source_id);
    const p = r.payload_json && typeof r.payload_json === 'object' ? r.payload_json : {};
    if (r.entity_type === 'cash') {
      cashLookup.set(sid, String(p.Title || `صندوق #${sid}`).trim());
      const isInactive =
        p.IsActive === false || p.IsActive === 0 || String(p.IsActive ?? '').toLowerCase() === 'false';
      if (isInactive) {
        inactiveCashIds.add(sid);
      } else {
        activeMasterCashSet.add(sid);
      }
    } else if (r.entity_type === 'pos') {
      const term = p.TerminalNumber || p.TerminalNo ? String(p.TerminalNumber || p.TerminalNo) : null;
      const title = String(p.Title || (term ? `کارت‌خوان ${term}` : `کارت‌خوان #${sid}`)).trim();
      posLookup.set(sid, { title, terminalNumber: term });
    } else if (r.entity_type === 'party') {
      const fullName = [p.Title, p.Name || p.FirstName, p.LastName]
        .filter((x) => x && String(x).trim())
        .join(' ')
        .trim();
      const firstPhone =
        Array.isArray(p.Phones) && p.Phones.length > 0
          ? String(p.Phones[0]?.Phone || p.Phones[0]?.PhoneNumber || '').trim() || null
          : null;
      partyLookup.set(sid, {
        name: fullName || `طرف‌حساب #${sid}`,
        phone: firstPhone,
      });
    } else if (r.entity_type === 'bank_account') {
      const label = String(p.Title || p.Owner || p.BankBranchTitle || `حساب #${sid}`).trim();
      bankAccLookup.set(sid, p.AccountNumberMasked ? `${label} (${p.AccountNumberMasked})` : label);
    }
  }

  // Also include agent mapped cashes
  for (const ag of agents) {
    for (const c of ag.mappedCashes || []) {
      if (c.cashId) {
        const cidStr = String(c.cashId);
        if (!cashLookup.has(cidStr)) {
          cashLookup.set(cidStr, c.title || `صندوق #${cidStr}`);
        }
        if (!inactiveCashIds.has(cidStr)) {
          activeMasterCashSet.add(cidStr);
        }
      }
    }
  }

  // When a branch has only ONE active real cash box in Sepidar, route documents whose CashRef is NULL
  // into that single cash box instead of spawning a phantom «صندوق نامشخص (بدون CashRef)» second box.
  const activeMasterCashIds = Array.from(activeMasterCashSet);
  const realCashIds = Array.from(cashLookup.keys()).filter((k) => k !== 'unassigned');
  const defaultSingleCashId: string | null =
    activeMasterCashIds.length === 1
      ? activeMasterCashIds[0]
      : activeMasterCashIds.length === 0 && realCashIds.length === 1
      ? realCashIds[0]
      : null;

  const resolveEffectiveCashId = (payload: Record<string, any>): string | null => {
    return resolveDocCashId(payload) || defaultSingleCashId;
  };

  // Cash box settings map
  const settingsMap = new Map<string, SepidarCashBoxSettingRecord>();
  let earliestOpeningDate: string | null = null;
  // Pass 1: explicit non-unassigned settings
  for (const row of cashSettingsRes.rows) {
    const rawCid = String(row.cash_source_id);
    if (rawCid === 'unassigned' && defaultSingleCashId) continue;
    const openDate = String(row.opening_balance_date || '').slice(0, 10);
    const setting: SepidarCashBoxSettingRecord = {
      branchId: branch.id,
      cashSourceId: rawCid,
      cashTitle: String(row.cash_title || cashLookup.get(rawCid) || `صندوق #${rawCid}`),
      openingBalanceRial: Number(row.opening_balance_rial || 0),
      openingBalanceDate: openDate,
      notes: String(row.notes || ''),
      updatedBy: row.updated_by ? String(row.updated_by) : null,
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at ? String(row.updated_at) : null,
    };
    settingsMap.set(rawCid, setting);
    if (!cashLookup.has(rawCid) && rawCid !== 'unassigned') {
      cashLookup.set(rawCid, setting.cashTitle);
    }
    if (openDate && openDate < targetDate && (!earliestOpeningDate || openDate < earliestOpeningDate)) {
      earliestOpeningDate = openDate;
    }
  }
  // Pass 2: if single-cash branch had legacy opening setting saved under 'unassigned' and none on defaultSingleCashId, inherit it
  if (defaultSingleCashId && !settingsMap.has(defaultSingleCashId)) {
    const legacyUnassigned = cashSettingsRes.rows.find((row) => String(row.cash_source_id) === 'unassigned');
    if (legacyUnassigned) {
      const openDate = String(legacyUnassigned.opening_balance_date || '').slice(0, 10);
      settingsMap.set(defaultSingleCashId, {
        branchId: branch.id,
        cashSourceId: defaultSingleCashId,
        cashTitle: cashLookup.get(defaultSingleCashId) || `صندوق #${defaultSingleCashId}`,
        openingBalanceRial: Number(legacyUnassigned.opening_balance_rial || 0),
        openingBalanceDate: openDate,
        notes: String(legacyUnassigned.notes || ''),
        updatedBy: legacyUnassigned.updated_by ? String(legacyUnassigned.updated_by) : null,
        updatedAt:
          legacyUnassigned.updated_at instanceof Date
            ? legacyUnassigned.updated_at.toISOString()
            : legacyUnassigned.updated_at
            ? String(legacyUnassigned.updated_at)
            : null,
      });
      if (openDate && openDate < targetDate && (!earliestOpeningDate || openDate < earliestOpeningDate)) {
        earliestOpeningDate = openDate;
      }
    }
  }

  // Map target-day records
  const allDayRecords = dayDocsRes.rows.map(mapStagingRow);
  for (const rec of allDayRecords) {
    const cid = resolveDocCashId(rec.payload || {});
    if (cid && !cashLookup.has(cid)) {
      cashLookup.set(cid, `صندوق #${cid}`);
    }
  }

  // Track which invoices are linked to which cash via today's receipts (for cash filtering when SaleInvoice lacks CashRef)
  const invoiceToCashIds = new Map<string, Set<string>>();
  for (const rec of allDayRecords) {
    if (rec.entityType !== 'receipt') continue;
    const cid = resolveEffectiveCashId(rec.payload || {});
    if (!cid) continue;
    for (const invRef of getReceiptLinkedInvoiceRefs(rec.payload || {})) {
      const set = invoiceToCashIds.get(invRef) || new Set<string>();
      set.add(cid);
      invoiceToCashIds.set(invRef, set);
    }
  }

  const matchesCashFilter = (rec: SepidarStagingRecord): boolean => {
    if (selectedCashId === 'all') return true;
    const cid = resolveEffectiveCashId(rec.payload || {});
    if (cid) return cid === selectedCashId;
    if (rec.entityType === 'sale_invoice') {
      const linkedCashes = invoiceToCashIds.get(rec.sourceId);
      if (linkedCashes && linkedCashes.size > 0) return linkedCashes.has(selectedCashId);
      // If SaleInvoice in this Sepidar version has no CashRef at all, keep visible when filtering only if cashId === 'unassigned'
      return selectedCashId === 'unassigned';
    }
    return selectedCashId === 'unassigned';
  };

  const daySales = allDayRecords.filter((r) => r.entityType === 'sale_invoice' && matchesCashFilter(r));
  const dayReceipts = allDayRecords.filter((r) => r.entityType === 'receipt' && matchesCashFilter(r));
  const dayPayments = allDayRecords.filter((r) => r.entityType === 'payment' && matchesCashFilter(r));

  const getStatusInfo = (
    codeGroup: 'sale_state' | 'receipt_state' | 'payment_state',
    rawCode: string | null
  ): { meaning: SepidarMappedStatusMeaning | null; isUnmapped: boolean } => {
    if (rawCode === null || rawCode === '') {
      // No state code present in source schema -> treat as confirmed unless flagged otherwise
      return { meaning: 'confirmed', isUnmapped: false };
    }
    const mapped = statusMap.get(`${codeGroup}:${rawCode}`);
    if (!mapped || !mapped.isConfirmed || mapped.meaning === 'unmapped') {
      return { meaning: null, isUnmapped: true };
    }
    return { meaning: mapped.meaning, isUnmapped: false };
  };

  // ==========================================================================
  // 3) SALES SUMMARY (Strictly separated: confirmed, returns, cancelled, unmapped)
  // ==========================================================================
  let confirmedInvoiceCount = 0;
  let grossSalesRial = 0;
  let discountRial = 0;
  let taxAndDutyRial = 0;
  let netSalesRial = 0;
  let cashSalesCount = 0;
  let cashSalesRial = 0;
  let returnsCount = 0;
  let returnsRial = 0;
  let cancelledCount = 0;
  let cancelledRial = 0;
  let suspendedCount = 0;
  let suspendedRial = 0;
  let creditSalesCount = 0;
  let creditSalesRial = 0;
  let unsettledInvoiceCount = 0;
  let unsettledRemainingRial = 0;
  let unmappedOrNeedsReviewCount = 0;
  let unmappedOrNeedsReviewRial = 0;

  const confirmedInvoices: SepidarDailyDrilldownDoc[] = [];
  const cashSalesInvoices: SepidarDailyDrilldownDoc[] = [];
  const returnInvoices: SepidarDailyDrilldownDoc[] = [];
  const cancelledInvoices: SepidarDailyDrilldownDoc[] = [];
  const suspendedInvoices: SepidarDailyDrilldownDoc[] = [];
  const creditInvoices: SepidarDailyDrilldownDoc[] = [];
  const unsettledInvoices: SepidarDailyDrilldownDoc[] = [];
  const unmappedInvoices: SepidarDailyDrilldownDoc[] = [];
  const debtorsMap = new Map<string, SepidarDailyCreditDebtor>();

  const saleDocNumberCounts = new Map<string, SepidarStagingRecord[]>();

  for (const rec of daySales) {
    const p = rec.payload || {};
    if (rec.docNumber) {
      const list = saleDocNumberCounts.get(rec.docNumber) || [];
      list.push(rec);
      saleDocNumberCounts.set(rec.docNumber, list);
    }

    const partyInfo = resolvePartyDisplay(p, partyLookup);
    const cid = resolveDocCashId(p);
    const gross = toRialInteger(p.TotalPrice);
    const disc = toRialInteger(p.TotalDiscount) + toRialInteger(p.TotalLoyaltyDiscount);
    const taxDuty = toRialInteger(p.TotalTax) + toRialInteger(p.TotalDuty);
    const net = toRialInteger(p.TotalNetPrice);
    const settlementVal = toRialInteger(p.SettlementValue);
    const remainingRaw = toRialInteger(p.RemainingPrice);
    const remaining =
      remainingRaw > 0
        ? remainingRaw
        : p.IsSettled === false && net > settlementVal
        ? Math.max(0, net - settlementVal)
        : 0;

    const st = getStatusInfo('sale_state', rec.rawStateCode);
    const docEntry: SepidarDailyDrilldownDoc = {
      stagingId: rec.id,
      entityType: 'sale_invoice',
      sourceId: rec.sourceId,
      docNumber: rec.docNumber,
      docDate: rec.docDate,
      jalaliDate: rec.jalaliDate,
      partySourceId: partyInfo.partySourceId,
      partyName: partyInfo.partyName,
      partyPhone: partyInfo.partyPhone,
      cashSourceId: cid,
      cashTitle: cid ? cashLookup.get(cid) || `صندوق #${cid}` : null,
      amountRial: net,
      grossRial: gross,
      discountRial: disc,
      taxDutyRial: taxDuty,
      remainingRial: remaining,
      rawStateCode: rec.rawStateCode,
      mappedMeaning: st.meaning,
      detailsText: p.Description ? String(p.Description) : undefined,
    };

    // Suspended / held sale invoices (Sepidar SaleInvoice.State = 2)
    const rawStateNorm = String(rec.rawStateCode ?? '').trim();
    if (rawStateNorm === '2') {
      suspendedCount++;
      suspendedRial += Math.abs(net);
      suspendedInvoices.push({
        ...docEntry,
        detailsText: docEntry.detailsText
          ? `${docEntry.detailsText} · فاکتور تعلیقی (State = 2)`
          : 'فاکتور تعلیقی (State = 2)',
      });
      continue;
    }

    // Unmapped status MUST NOT enter confirmed sales totals
    if (st.isUnmapped) {
      unmappedOrNeedsReviewCount++;
      unmappedOrNeedsReviewRial += net;
      unmappedInvoices.push({
        ...docEntry,
        detailsText: `کد وضعیت خام (${rec.rawStateCode}) هنوز در تنظیمات نگاشت نشده است`,
      });
      continue;
    }

    if (st.meaning === 'cancelled') {
      cancelledCount++;
      cancelledRial += Math.abs(net);
      cancelledInvoices.push(docEntry);
      continue;
    }

    if (st.meaning === 'draft' || st.meaning === 'ignored') {
      continue;
    }

    if (rec.isReturn || st.meaning === 'returned') {
      returnsCount++;
      returnsRial += Math.abs(net);
      returnInvoices.push(docEntry);
      continue;
    }

    confirmedInvoiceCount++;
    grossSalesRial += gross;
    discountRial += disc;
    taxAndDutyRial += taxDuty;
    netSalesRial += net;
    confirmedInvoices.push(docEntry);

    const settledCashPart = Math.max(0, net - remaining);
    if (settledCashPart > 0) {
      cashSalesCount++;
      cashSalesRial += settledCashPart;
      cashSalesInvoices.push({
        ...docEntry,
        amountRial: settledCashPart,
        detailsText:
          remaining > 0
            ? `بخش فروش نقدی/تسویه‌شده از فاکتور خالص ${net.toLocaleString('fa-IR')} ریال (مانده اعتباری: ${remaining.toLocaleString('fa-IR')} ریال)`
            : docEntry.detailsText,
      });
    }

    if (remaining > 0 || p.IsSettled === false) {
      unsettledInvoiceCount++;
      unsettledRemainingRial += remaining;
      unsettledInvoices.push(docEntry);
    }

    if (remaining > 0) {
      creditSalesCount++;
      creditSalesRial += remaining;
      creditInvoices.push(docEntry);

      const debtorKey = partyInfo.partySourceId || `name:${partyInfo.partyName}`;
      const existingDebtor = debtorsMap.get(debtorKey);
      if (existingDebtor) {
        existingDebtor.invoiceCount++;
        existingDebtor.totalNetRial += net;
        existingDebtor.creditRemainingRial += remaining;
        existingDebtor.invoices.push(docEntry);
      } else {
        debtorsMap.set(debtorKey, {
          partySourceId: partyInfo.partySourceId || '—',
          partyName: partyInfo.partyName,
          partyPhone: partyInfo.partyPhone,
          invoiceCount: 1,
          totalNetRial: net,
          creditRemainingRial: remaining,
          invoices: [docEntry],
        });
      }
    }
  }

  const creditDebtors = Array.from(debtorsMap.values()).sort(
    (a, b) => b.creditRemainingRial - a.creditRemainingRial
  );

  // ==========================================================================
  // 4) RECEIPTS SUMMARY (Strictly separate from Sales — NEVER summed with sales)
  // ==========================================================================
  let totalConfirmedReceiptsRial = 0;
  let totalConfirmedReceiptsCount = 0;
  let cashRialTotal = 0;
  let cashCount = 0;
  const cashDocs: SepidarDailyDrilldownDoc[] = [];

  let posTotalRial = 0;
  let posTotalCount = 0;
  const posDocs: SepidarDailyDrilldownDoc[] = [];
  const posDeviceMap = new Map<string, SepidarDailyPosDeviceBreakdown>();

  let bankTransferRial = 0;
  let bankTransferCount = 0;
  const bankDocs: SepidarDailyDrilldownDoc[] = [];

  let otherIdentifiedRial = 0;
  let otherIdentifiedCount = 0;
  const otherDocs: SepidarDailyDrilldownDoc[] = [];

  let unlinkedOrNeedsReviewRial = 0;
  let unlinkedOrNeedsReviewCount = 0;
  const unlinkedOrNeedsReviewDocs: SepidarDailyDrilldownDoc[] = [];

  const receiptDocNumberCounts = new Map<string, SepidarStagingRecord[]>();
  const todayCashReceiptsByBox = new Map<string, { total: number; count: number; docs: SepidarDailyDrilldownDoc[] }>();

  const isReceiptHeaderTotalMissing = (p: Record<string, any>, moneyPartsSum: number): boolean => {
    if (p.Total === undefined && p.Amount === undefined) return true;
    const rawHeader = toRialInteger(p.Total ?? p.Amount);
    // Detect rows synced by earlier Windows agent builds where allowlist.mjs omitted Total/Cash
    if (
      rawHeader === 0 &&
      moneyPartsSum > 0 &&
      p.Amount === undefined &&
      p.CashAmount === undefined &&
      p.POSAmount === undefined &&
      p.BankAmount === undefined &&
      toRialInteger(p.Cash ?? p.CashAmount) === 0
    ) {
      return true;
    }
    return false;
  };

  for (const rec of dayReceipts) {
    const p = rec.payload || {};
    if (rec.docNumber) {
      const list = receiptDocNumberCounts.get(rec.docNumber) || [];
      list.push(rec);
      receiptDocNumberCounts.set(rec.docNumber, list);
    }

    const partyInfo = resolvePartyDisplay(p, partyLookup);
    const cid = resolveEffectiveCashId(p);
    const cashKey = cid || 'unassigned';
    const cashTitle = cid ? cashLookup.get(cid) || `صندوق #${cid}` : 'صندوق نامشخص';
    const preBreakdown = extractReceiptChannelBreakdown(p);
    const preMoneyPartsSum =
      preBreakdown.cashRial +
      preBreakdown.posCardRial +
      preBreakdown.bankTransferRial +
      toRialInteger(p.DraftAmount);
    const headerMissing = isReceiptHeaderTotalMissing(p, preMoneyPartsSum);
    const totalRial = headerMissing
      ? preMoneyPartsSum
      : toRialInteger(p.Total ?? p.Amount ?? rec.netAmountRial);
    const st = getStatusInfo('receipt_state', rec.rawStateCode);

    const baseDoc: SepidarDailyDrilldownDoc = {
      stagingId: rec.id,
      entityType: 'receipt',
      sourceId: rec.sourceId,
      docNumber: rec.docNumber,
      docDate: rec.docDate,
      jalaliDate: rec.jalaliDate,
      partySourceId: partyInfo.partySourceId,
      partyName: partyInfo.partyName,
      partyPhone: partyInfo.partyPhone,
      cashSourceId: cid,
      cashTitle,
      amountRial: totalRial,
      rawStateCode: rec.rawStateCode,
      mappedMeaning: st.meaning,
      detailsText: p.Description ? String(p.Description) : undefined,
    };

    if (st.isUnmapped) {
      unlinkedOrNeedsReviewCount++;
      unlinkedOrNeedsReviewRial += totalRial;
      unlinkedOrNeedsReviewDocs.push({
        ...baseDoc,
        detailsText: `وضعیت خام دریافت (${rec.rawStateCode}) نگاشت نشده است`,
      });
      continue;
    }

    if (st.meaning === 'cancelled' || st.meaning === 'draft' || st.meaning === 'ignored') {
      continue;
    }

    totalConfirmedReceiptsCount++;
    totalConfirmedReceiptsRial += totalRial;

    const breakdown = extractReceiptChannelBreakdown(p);
    if (breakdown.cashRial > 0) {
      cashCount++;
      cashRialTotal += breakdown.cashRial;
      const cashDoc: SepidarDailyDrilldownDoc = {
        ...baseDoc,
        amountRial: breakdown.cashRial,
        detailsText: `بخش نقدی از کل دریافت ${totalRial.toLocaleString('fa-IR')} ریال`,
      };
      cashDocs.push(cashDoc);

      const boxEntry = todayCashReceiptsByBox.get(cashKey) || { total: 0, count: 0, docs: [] };
      boxEntry.total += breakdown.cashRial;
      boxEntry.count++;
      boxEntry.docs.push(cashDoc);
      todayCashReceiptsByBox.set(cashKey, boxEntry);
    }

    const posItems: Array<Record<string, any>> = Array.isArray(p.PosItems) ? p.PosItems : [];
    if (posItems.length > 0) {
      posTotalCount++;
      let recPosSum = 0;
      for (const pi of posItems) {
        const amt = toRialInteger(pi.Amount);
        if (amt <= 0) continue;
        recPosSum += amt;
        const posRef =
          pi.POSRef !== undefined && pi.POSRef !== null && String(pi.POSRef).trim() !== ''
            ? String(pi.POSRef).trim()
            : 'unknown_pos';
        const posMeta = posLookup.get(posRef);
        const posTitle = posMeta?.title || (posRef === 'unknown_pos' ? 'کارت‌خوان نامشخص' : `کارت‌خوان #${posRef}`);
        const tracking = pi.TrackingNumber || pi.ReferenceNumber ? `پیگیری: ${pi.TrackingNumber || pi.ReferenceNumber}` : '';
        const itemDoc: SepidarDailyDrilldownDoc = {
          ...baseDoc,
          amountRial: amt,
          detailsText: [posTitle, tracking].filter(Boolean).join(' · '),
        };
        const dev = posDeviceMap.get(posRef) || {
          posSourceId: posRef,
          title: posTitle,
          terminalNumber: posMeta?.terminalNumber || null,
          receiptCount: 0,
          amountRial: 0,
          records: [],
        };
        dev.receiptCount++;
        dev.amountRial += amt;
        dev.records.push(itemDoc);
        posDeviceMap.set(posRef, dev);
      }
      posTotalRial += recPosSum;
      posDocs.push({ ...baseDoc, amountRial: recPosSum });
    } else if (breakdown.posCardRial > 0) {
      posTotalCount++;
      posTotalRial += breakdown.posCardRial;
      const itemDoc: SepidarDailyDrilldownDoc = {
        ...baseDoc,
        amountRial: breakdown.posCardRial,
        detailsText: 'کارت‌خوان (بدون تفکیک ردیف دستگاه)',
      };
      posDocs.push(itemDoc);
      const dev = posDeviceMap.get('header_only_pos') || {
        posSourceId: 'header_only_pos',
        title: 'کارت‌خوان بدون شناسه دستگاه (سربرگ دریافت)',
        terminalNumber: null,
        receiptCount: 0,
        amountRial: 0,
        records: [],
      };
      dev.receiptCount++;
      dev.amountRial += breakdown.posCardRial;
      dev.records.push(itemDoc);
      posDeviceMap.set('header_only_pos', dev);
    }

    if (breakdown.bankTransferRial > 0) {
      bankTransferCount++;
      bankTransferRial += breakdown.bankTransferRial;
      const bankItems: Array<Record<string, any>> = Array.isArray(p.BankReceiptItems) ? p.BankReceiptItems : [];
      const bankLabels = bankItems
        .map((bi) => {
          const accRef = bi.BankAccountRef ? String(bi.BankAccountRef) : '';
          return accRef ? bankAccLookup.get(accRef) || `حساب #${accRef}` : '';
        })
        .filter(Boolean);
      bankDocs.push({
        ...baseDoc,
        amountRial: breakdown.bankTransferRial,
        detailsText: bankLabels.length > 0 ? bankLabels.join('، ') : 'واریز/حواله بانکی',
      });
    }

    if (breakdown.otherIdentifiedRial > 0) {
      otherIdentifiedCount++;
      otherIdentifiedRial += breakdown.otherIdentifiedRial;
      const parts: string[] = [];
      if (toRialInteger(p.CashDiscount) > 0) parts.push(`تخفیف نقدی: ${toRialInteger(p.CashDiscount).toLocaleString('fa-IR')}`);
      if (toRialInteger(p.DraftAmount) > 0) parts.push(`حواله/سایر: ${toRialInteger(p.DraftAmount).toLocaleString('fa-IR')}`);
      otherDocs.push({
        ...baseDoc,
        amountRial: breakdown.otherIdentifiedRial,
        detailsText: parts.join(' · '),
      });
    }

    const linkedInvRefs = getReceiptLinkedInvoiceRefs(p);
    const hasNoChannel =
      breakdown.cashRial === 0 &&
      breakdown.posCardRial === 0 &&
      breakdown.bankTransferRial === 0 &&
      breakdown.otherIdentifiedRial === 0;
    const flaggedStaging =
      rec.matchStatus === 'conflict' || rec.matchStatus === 'needs_review' || rec.validationErrors.length > 0;

    if (linkedInvRefs.length === 0 || hasNoChannel || flaggedStaging) {
      const reasons: string[] = [];
      if (linkedInvRefs.length === 0) reasons.push('بدون فاکتور مرتبط در تسویه (احتمال دریافت بدهی قبل یا پیش‌دریافت)');
      if (hasNoChannel) reasons.push('روش پرداخت تفکیک‌نشده');
      if (flaggedStaging) reasons.push('دارای هشدار در صف بررسی');
      unlinkedOrNeedsReviewCount++;
      unlinkedOrNeedsReviewRial += totalRial;
      unlinkedOrNeedsReviewDocs.push({
        ...baseDoc,
        detailsText: reasons.join(' · '),
      });
    }
  }

  const posByDevice = Array.from(posDeviceMap.values()).sort((a, b) => b.amountRial - a.amountRial);

  // ==========================================================================
  // 5) TODAY CASH PAYMENTS (per Cash Box — no double deduction for bank deposits!)
  // ==========================================================================
  const todayCashPaymentsByBox = new Map<
    string,
    { total: number; count: number; hasBankDepositPayment: boolean; docs: SepidarDailyDrilldownDoc[] }
  >();
  const paymentDocNumberCounts = new Map<string, SepidarStagingRecord[]>();

  for (const rec of dayPayments) {
    const p = rec.payload || {};
    if (rec.docNumber) {
      const list = paymentDocNumberCounts.get(rec.docNumber) || [];
      list.push(rec);
      paymentDocNumberCounts.set(rec.docNumber, list);
    }
    const st = getStatusInfo('payment_state', rec.rawStateCode);
    if (st.isUnmapped || st.meaning === 'cancelled' || st.meaning === 'draft' || st.meaning === 'ignored') {
      continue;
    }

    const cashOut = toRialInteger(p.Cash ?? p.CashAmount);
    if (cashOut <= 0) continue;

    const cid = resolveEffectiveCashId(p);
    const cashKey = cid || 'unassigned';
    const cashTitle = cid ? cashLookup.get(cid) || `صندوق #${cid}` : 'صندوق نامشخص';
    const partyInfo = resolvePartyDisplay(p, partyLookup);
    const isBankDeposit = Boolean(p.BankAccountRef || p.TransmitReceiptRef);
    const docEntry: SepidarDailyDrilldownDoc = {
      stagingId: rec.id,
      entityType: 'payment',
      sourceId: rec.sourceId,
      docNumber: rec.docNumber,
      docDate: rec.docDate,
      jalaliDate: rec.jalaliDate,
      partySourceId: partyInfo.partySourceId,
      partyName: partyInfo.partyName,
      partyPhone: partyInfo.partyPhone,
      cashSourceId: cid,
      cashTitle,
      amountRial: cashOut,
      rawStateCode: rec.rawStateCode,
      mappedMeaning: st.meaning,
      detailsText: isBankDeposit
        ? 'پرداخت نقدی مرتبط با واریز به بانک / انتقال (در پرداخت نقدی لحاظ شده و دوباره کسر نمی‌شود)'
        : p.Description
        ? String(p.Description)
        : 'پرداخت نقدی صندوق',
    };

    const boxEntry = todayCashPaymentsByBox.get(cashKey) || {
      total: 0,
      count: 0,
      hasBankDepositPayment: false,
      docs: [],
    };
    boxEntry.total += cashOut;
    boxEntry.count++;
    if (isBankDeposit) boxEntry.hasBankDepositPayment = true;
    boxEntry.docs.push(docEntry);
    todayCashPaymentsByBox.set(cashKey, boxEntry);
  }

  // ==========================================================================
  // 6) ROLLING OPENING BALANCES & CASH BOX DAILY LEDGERS
  //    Formula: closing(d) = opening(d) + cashReceipts(d) - cashPayments(d) - handedOver(d)
  //             opening(d) = closing(d-1) starting from opening_balance_date
  // ==========================================================================
  // Load prior-day cash receipts & cash payments only if at least one cash box has opening_balance_date < targetDate
  const priorCashNetByBox = new Map<string, number>();
  if (earliestOpeningDate && earliestOpeningDate < targetDate) {
    const priorDocsRes = await branchPool.query(
      `SELECT entity_type, raw_state_code, doc_date, payload_json
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_type IN ('receipt', 'payment')
         AND LEFT(COALESCE(doc_date, ''), 10) >= $2
         AND LEFT(COALESCE(doc_date, ''), 10) < $3`,
      [branch.id, earliestOpeningDate, targetDate]
    );
    for (const row of priorDocsRes.rows) {
      const p = row.payload_json && typeof row.payload_json === 'object' ? row.payload_json : {};
      const d = String(row.doc_date || '').slice(0, 10);
      const cid = resolveEffectiveCashId(p) || 'unassigned';
      const setting = settingsMap.get(cid);
      if (!setting || !setting.openingBalanceDate || d < setting.openingBalanceDate) continue;

      const codeGroup = row.entity_type === 'receipt' ? 'receipt_state' : 'payment_state';
      const rawCode = row.raw_state_code ? String(row.raw_state_code) : null;
      const st = getStatusInfo(codeGroup, rawCode);
      if (st.isUnmapped || st.meaning === 'cancelled' || st.meaning === 'draft' || st.meaning === 'ignored') {
        continue;
      }

      const cashAmt = toRialInteger(p.Cash ?? p.CashAmount);
      if (cashAmt <= 0) continue;
      const delta = row.entity_type === 'receipt' ? cashAmt : -cashAmt;
      priorCashNetByBox.set(cid, (priorCashNetByBox.get(cid) || 0) + delta);
    }
  }

  // Index manual daily cash entries (prior handed-over deductions + today's entry)
  const priorHandedOverByBox = new Map<string, number>();
  const todayEntryByBox = new Map<
    string,
    {
      handedOverRial: number;
      actualCountRial: number | null;
      notes: string;
      updatedBy: string;
      updatedByName: string;
      updatedAt: string;
      history: SepidarDailyCashEntryHistoryItem[];
    }
  >();

  for (const row of allEntriesRes.rows) {
    const rawCid = String(row.cash_source_id);
    const cid = rawCid === 'unassigned' && defaultSingleCashId ? defaultSingleCashId : rawCid;
    const eDate = String(row.entry_date).slice(0, 10);
    if (eDate === targetDate) {
      // Do not overwrite an explicit real-box entry with a legacy 'unassigned' row
      if (rawCid === 'unassigned' && defaultSingleCashId && todayEntryByBox.has(defaultSingleCashId)) {
        continue;
      }
      todayEntryByBox.set(cid, {
        handedOverRial: Number(row.handed_over_rial || 0),
        actualCountRial: row.actual_count_rial !== null && row.actual_count_rial !== undefined ? Number(row.actual_count_rial) : null,
        notes: String(row.notes || ''),
        updatedBy: String(row.updated_by || ''),
        updatedByName: String(row.updated_by_name || row.updated_by || ''),
        updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at || ''),
        history: Array.isArray(row.history_json) ? row.history_json : [],
      });
    } else if (eDate < targetDate) {
      const setting = settingsMap.get(cid);
      if (setting && setting.openingBalanceDate && eDate >= setting.openingBalanceDate) {
        priorHandedOverByBox.set(cid, (priorHandedOverByBox.get(cid) || 0) + Number(row.handed_over_rial || 0));
      }
    }
  }

  // Collect all cash boxes to show
  const allCashIds = new Set<string>([
    ...cashLookup.keys(),
    ...settingsMap.keys(),
    ...todayCashReceiptsByBox.keys(),
    ...todayCashPaymentsByBox.keys(),
    ...todayEntryByBox.keys(),
  ]);
  // Hide inactive cash boxes that have no activity or settings
  for (const inactiveId of inactiveCashIds) {
    if (
      !todayCashReceiptsByBox.has(inactiveId) &&
      !todayCashPaymentsByBox.has(inactiveId) &&
      !settingsMap.has(inactiveId) &&
      !todayEntryByBox.has(inactiveId)
    ) {
      allCashIds.delete(inactiveId);
    }
  }
  // Never show phantom 'unassigned' when branch has a single active cash box, or when 'unassigned' is idle
  if (
    defaultSingleCashId ||
    (allCashIds.has('unassigned') &&
      !todayCashReceiptsByBox.has('unassigned') &&
      !todayCashPaymentsByBox.has('unassigned') &&
      !settingsMap.has('unassigned') &&
      !todayEntryByBox.has('unassigned'))
  ) {
    allCashIds.delete('unassigned');
  }

  const availableCashes = Array.from(allCashIds)
    .sort((a, b) => a.localeCompare(b))
    .map((cid) => {
      const setting = settingsMap.get(cid);
      return {
        cashSourceId: cid,
        title: cid === 'unassigned' ? 'صندوق نامشخص (بدون CashRef)' : cashLookup.get(cid) || setting?.cashTitle || `صندوق #${cid}`,
        hasOpeningSetting: Boolean(setting),
        openingBalanceRial: setting?.openingBalanceRial || 0,
        openingBalanceDate: setting?.openingBalanceDate || null,
      };
    });

  const visibleCashIds =
    selectedCashId === 'all'
      ? availableCashes.map((c) => c.cashSourceId)
      : availableCashes.filter((c) => c.cashSourceId === selectedCashId).map((c) => c.cashSourceId);

  const cashBoxes: SepidarDailyCashBoxLedger[] = visibleCashIds.map((cid) => {
    const title =
      cid === 'unassigned'
        ? 'صندوق نامشخص (بدون CashRef)'
        : cashLookup.get(cid) || settingsMap.get(cid)?.cashTitle || `صندوق #${cid}`;
    const setting = settingsMap.get(cid);
    const hasValidOpening = Boolean(setting && setting.openingBalanceDate && setting.openingBalanceDate <= targetDate);
    let openingBalanceRial = 0;
    let openingSourceNote = 'موجودی اول دوره برای این صندوق در تنظیمات ثبت نشده است.';

    if (hasValidOpening && setting) {
      if (setting.openingBalanceDate === targetDate) {
        openingBalanceRial = setting.openingBalanceRial;
        openingSourceNote = `موجودی اول دوره ثبت‌شده برای تاریخ ${extractJalaliDateInfo(setting.openingBalanceDate).jalaliDate || setting.openingBalanceDate}`;
      } else {
        const priorNet = priorCashNetByBox.get(cid) || 0;
        const priorHanded = priorHandedOverByBox.get(cid) || 0;
        openingBalanceRial = setting.openingBalanceRial + priorNet - priorHanded;
        openingSourceNote = `محاسبه‌شده از مانده پایان روز قبل (بر مبنای اول دوره ${extractJalaliDateInfo(setting.openingBalanceDate).jalaliDate || setting.openingBalanceDate})`;
      }
    } else if (setting && setting.openingBalanceDate > targetDate) {
      openingSourceNote = `تاریخ موجودی اول دوره ثبت‌شده (${extractJalaliDateInfo(setting.openingBalanceDate).jalaliDate || setting.openingBalanceDate}) پس از این روز است.`;
    }

    const rBox = todayCashReceiptsByBox.get(cid) || { total: 0, count: 0, docs: [] };
    const pBox = todayCashPaymentsByBox.get(cid) || {
      total: 0,
      count: 0,
      hasBankDepositPayment: false,
      docs: [],
    };
    const manual = todayEntryByBox.get(cid);
    const handedOverRial = manual?.handedOverRial || 0;
    const computedClosingRial = openingBalanceRial + rBox.total - pBox.total - handedOverRial;
    const actualCountRial = manual?.actualCountRial ?? null;
    const countVarianceRial = actualCountRial !== null ? actualCountRial - computedClosingRial : null;

    return {
      cashSourceId: cid,
      cashTitle: title,
      hasOpeningSetting: hasValidOpening,
      openingBalanceDate: setting?.openingBalanceDate || null,
      openingBalanceRial,
      openingSourceNote,
      cashReceiptsRial: rBox.total,
      cashReceiptsCount: rBox.count,
      cashPaymentsRial: pBox.total,
      cashPaymentsCount: pBox.count,
      bankDepositIncludedInPaymentsNote: pBox.hasBankDepositPayment
        ? 'واریز نقدی به بانک در پرداخت‌های نقدی روز منظور شده است و مجدداً از مانده کسر نشده است.'
        : 'در صورت ثبت واریز نقدی به بانک در سند پرداخت نقدی سپیدار، از کسر مضاعف جلوگیری می‌شود.',
      handedOverRial,
      computedClosingRial,
      actualCountRial,
      countVarianceRial,
      notes: manual?.notes || '',
      updatedBy: manual?.updatedBy || null,
      updatedByName: manual?.updatedByName || null,
      updatedAt: manual?.updatedAt || null,
      history: manual?.history || [],
      cashReceiptDocs: rBox.docs,
      cashPaymentDocs: pBox.docs,
    };
  });

  // ==========================================================================
  // 7) 6 MANDATORY DISCREPANCY CONTROL CHECKS
  // ==========================================================================
  const controlChecks: SepidarDailyControlCheck[] = [];

  // Control 1: جمع اقلام فاکتور در برابر مبلغ سربرگ فاکتور
  {
    const invoicesWithItems = daySales.filter((rec) => Array.isArray(rec.payload?.Items) && rec.payload.Items.length > 0);
    if (daySales.length === 0) {
      controlChecks.push({
        id: 'invoice_items_vs_header',
        title: '۱. جمع اقلام فاکتور در برابر مبلغ سربرگ فاکتور',
        status: 'not_checkable',
        discrepancyCount: 0,
        discrepancyAmountRial: null,
        summary: 'برای این تاریخ فاکتور فروشی در staging ثبت نشده است.',
        probableCause: 'سندی در این روز دریافت نشده یا فیلتر صندوق خالی است.',
        records: [],
      });
    } else if (invoicesWithItems.length === 0) {
      controlChecks.push({
        id: 'invoice_items_vs_header',
        title: '۱. جمع اقلام فاکتور در برابر مبلغ سربرگ فاکتور',
        status: 'not_checkable',
        discrepancyCount: 0,
        discrepancyAmountRial: null,
        summary: 'ردیف اقلام فاکتورها (SaleInvoiceItem) در داده‌های دریافت‌شده موجود نیست.',
        probableCause: 'احتمال عدم همگام‌سازی جدول ردیف فاکتورها از صندوق سپیدار.',
        records: [],
      });
    } else {
      const badRows: SepidarDailyControlCheckRecord[] = [];
      let absDiffSum = 0;
      for (const rec of invoicesWithItems) {
        const p = rec.payload || {};
        const headerNet = toRialInteger(p.TotalNetPrice);
        const changeRed = toRialInteger(p.ChangeReduction);
        const items: Array<Record<string, any>> = Array.isArray(p.Items) ? p.Items : [];
        const itemsNetSum = items.reduce((sum, it) => {
          const itemNet =
            it.NetPrice !== undefined && it.NetPrice !== null
              ? toRialInteger(it.NetPrice)
              : toRialInteger(it.Price) -
                toRialInteger(it.Discount) -
                toRialInteger(it.LoyaltyDiscount) +
                toRialInteger(it.Tax) +
                toRialInteger(it.Duty);
          return sum + itemNet;
        }, 0);
        const expectedHeader = itemsNetSum - changeRed;
        const diff = headerNet - expectedHeader;
        if (diff !== 0) {
          absDiffSum += Math.abs(diff);
          badRows.push({
            stagingId: rec.id,
            entityType: 'sale_invoice',
            sourceId: rec.sourceId,
            docNumber: rec.docNumber,
            label: `فاکتور فروش #${rec.docNumber || rec.sourceId}`,
            expectedRial: expectedHeader,
            actualRial: headerNet,
            diffRial: diff,
            reason: `جمع خالص ردیف‌ها (${itemsNetSum.toLocaleString('fa-IR')}${changeRed ? ` − کسر رند ${changeRed.toLocaleString('fa-IR')}` : ''}) با سربرگ فاکتور (${headerNet.toLocaleString('fa-IR')}) برابر نیست.`,
          });
        }
      }
      controlChecks.push({
        id: 'invoice_items_vs_header',
        title: '۱. جمع اقلام فاکتور در برابر مبلغ سربرگ فاکتور',
        status: badRows.length > 0 ? 'discrepancy' : 'ok',
        discrepancyCount: badRows.length,
        discrepancyAmountRial: badRows.length > 0 ? absDiffSum : 0,
        summary:
          badRows.length > 0
            ? `${badRows.length.toLocaleString('fa-IR')} فاکتور دارای اختلاف بین جمع اقلام و مبلغ سربرگ است.`
            : `همه ${invoicesWithItems.length.toLocaleString('fa-IR')} فاکتور دارای تطابق کامل بین اقلام و سربرگ هستند.`,
        probableCause:
          badRows.length > 0
            ? 'احتمال وجود تخفیف سربرگ، رندسازی یا دریافت ناقص یکی از ردیف‌های فاکتور از SQL Server.'
            : 'تطابق کامل برقرار است.',
        records: badRows,
      });
    }
  }

  // Filter out cancelled/draft/ignored receipts before running receipt integrity checks
  const activeDayReceipts = dayReceipts.filter((rec) => {
    const st = getStatusInfo('receipt_state', rec.rawStateCode);
    return st.meaning !== 'cancelled' && st.meaning !== 'draft' && st.meaning !== 'ignored';
  });
  const anyReceiptHasHeaderTotal = activeDayReceipts.some(
    (rec) => toRialInteger(rec.payload?.Total ?? rec.payload?.Amount) > 0
  );

  // Control 2: مبلغ کل دریافت در برابر مجموع اجزای نقدی، کارت‌خوان و بانکی همان دریافت
  {
    if (activeDayReceipts.length === 0) {
      controlChecks.push({
        id: 'receipt_total_vs_parts',
        title: '۲. مبلغ کل دریافت در برابر مجموع اجزای نقدی، کارت‌خوان و بانکی',
        status: 'not_checkable',
        discrepancyCount: 0,
        discrepancyAmountRial: null,
        summary: 'برای این تاریخ سند دریافت فعالی در staging ثبت نشده است.',
        probableCause: 'سند دریافتی برای این روز وجود ندارد یا هنوز همگام‌سازی نشده است.',
        records: [],
      });
    } else {
      const missingHeaderReceipts = activeDayReceipts.filter((rec) => {
        const p = rec.payload || {};
        const bd = extractReceiptChannelBreakdown(p);
        const moneyParts = bd.cashRial + bd.posCardRial + bd.bankTransferRial + toRialInteger(p.DraftAmount);
        return isReceiptHeaderTotalMissing(p, moneyParts);
      });

      if (!anyReceiptHasHeaderTotal && missingHeaderReceipts.length > 0) {
        controlChecks.push({
          id: 'receipt_total_vs_parts',
          title: '۲. مبلغ کل دریافت در برابر مجموع اجزای نقدی، کارت‌خوان و بانکی',
          status: 'not_checkable',
          discrepancyCount: 0,
          discrepancyAmountRial: null,
          summary: `ستون‌های مبلغ سربرگ (Total / Cash) برای ${missingHeaderReceipts.length.toLocaleString('fa-IR')} سند دریافت در همگام‌سازی قبلی دریافت نشده‌اند؛ این موضوع مغایرت صندوق نیست.`,
          probableCause:
            'فایل allowlist.mjs سرویس ویندوز در نسخه قبلی ستون‌های Total و Cash جدول POS.Receipt را نمی‌خواند. پس از به‌روزرسانی allowlist.mjs و اجرای یک همگام‌سازی مجدد (Backfill)، این کنترل به‌صورت خودکار کامل می‌شود.',
          records: [],
        });
      } else {
        const badRows: SepidarDailyControlCheckRecord[] = [];
        let absDiffSum = 0;
        for (const rec of activeDayReceipts) {
          const p = rec.payload || {};
          const bd = extractReceiptChannelBreakdown(p);
          const cashDiscount = toRialInteger(p.CashDiscount);
          const moneyPartsSum =
            bd.cashRial + bd.posCardRial + bd.bankTransferRial + toRialInteger(p.DraftAmount);
          const withDiscountSum = moneyPartsSum + cashDiscount;
          if (isReceiptHeaderTotalMissing(p, moneyPartsSum)) continue;
          const headerTotal = toRialInteger(p.Total ?? p.Amount);
          // Sepidar Total may either equal pure money parts OR money parts + CashDiscount depending on configuration
          const matchesMoneyParts = headerTotal === moneyPartsSum;
          const matchesWithDiscount = cashDiscount > 0 && headerTotal === withDiscountSum;
          if (!matchesMoneyParts && !matchesWithDiscount) {
            const diff = headerTotal - moneyPartsSum;
            absDiffSum += Math.abs(diff);
            badRows.push({
              stagingId: rec.id,
              entityType: 'receipt',
              sourceId: rec.sourceId,
              docNumber: rec.docNumber,
              label: `دریافت #${rec.docNumber || rec.sourceId}`,
              expectedRial: moneyPartsSum,
              actualRial: headerTotal,
              diffRial: diff,
              reason: `مبلغ کل دریافت (${headerTotal.toLocaleString('fa-IR')}) با جمع اجزا (نقد ${bd.cashRial.toLocaleString('fa-IR')} + کارت‌خوان ${bd.posCardRial.toLocaleString('fa-IR')} + بانک ${bd.bankTransferRial.toLocaleString('fa-IR')}${bd.otherIdentifiedRial ? ` + سایر ${bd.otherIdentifiedRial.toLocaleString('fa-IR')}` : ''}) اختلاف دارد.`,
            });
          }
        }
        controlChecks.push({
          id: 'receipt_total_vs_parts',
          title: '۲. مبلغ کل دریافت در برابر مجموع اجزای نقدی، کارت‌خوان و بانکی',
          status: badRows.length > 0 ? 'discrepancy' : 'ok',
          discrepancyCount: badRows.length,
          discrepancyAmountRial: badRows.length > 0 ? absDiffSum : 0,
          summary:
            badRows.length > 0
              ? `${badRows.length.toLocaleString('fa-IR')} سند دریافت دارای اختلاف بین مبلغ کل و مجموع اجزای پرداخت است.`
              : `همه ${activeDayReceipts.length.toLocaleString('fa-IR')} سند دریافت با مجموع اجزای خود تطابق دارند.`,
          probableCause:
            badRows.length > 0
              ? 'احتمال وجود روش پرداخت خارج از ردیف‌های استاندارد (مانند چک/بن) یا دریافت ناقص یکی از ردیف‌های زیرمجموعه.'
              : 'تطابق کامل برقرار است.',
          records: badRows,
        });
      }
    }
  }

  // Control 3: مبلغ ردیف کارت‌خوان در برابر مبلغ دریافت ثبت‌شده برای آن
  {
    const receiptsWithPosHeader = activeDayReceipts.filter(
      (r) => r.payload?.POSAmount !== undefined && r.payload?.POSAmount !== null
    );
    const receiptsWithPosItems = activeDayReceipts.filter(
      (r) => Array.isArray(r.payload?.PosItems) && r.payload.PosItems.length > 0
    );
    if (receiptsWithPosHeader.length === 0 && receiptsWithPosItems.length === 0) {
      controlChecks.push({
        id: 'pos_item_vs_receipt_pos',
        title: '۳. مبلغ ردیف کارت‌خوان در برابر مبلغ دریافت کارت‌خوان ثبت‌شده',
        status: 'not_checkable',
        discrepancyCount: 0,
        discrepancyAmountRial: null,
        summary: 'تراکنش کارت‌خوانی (یا ستون مقایسه مبلغ کارت‌خوان سربرگ) در این روز یافت نشد.',
        probableCause: 'در این تاریخ دریافت کارت‌خوان ثبت نشده یا جدول ReceiptPOSItem داده ندارد.',
        records: [],
      });
    } else if (receiptsWithPosHeader.length === 0) {
      // POSAmount header column does not exist in standard Sepidar POS.Receipt schema
      if (!anyReceiptHasHeaderTotal) {
        controlChecks.push({
          id: 'pos_item_vs_receipt_pos',
          title: '۳. مبلغ ردیف کارت‌خوان در برابر مبلغ دریافت کارت‌خوان ثبت‌شده',
          status: 'not_checkable',
          discrepancyCount: 0,
          discrepancyAmountRial: null,
          summary: `${receiptsWithPosItems.length.toLocaleString('fa-IR')} سند کارت‌خوان دریافت شده اما ستون‌های مبلغ سربرگ (Total / Cash) هنوز از POS.Receipt همگام‌سازی نشده‌اند؛ این مورد مغایرت ثبت صندوق نیست.`,
          probableCause:
            'در دیتابیس سپیدار ستون مجزای POSAmount در سربرگ وجود ندارد و مبلغ کارت‌خوان از تفاضل Total و سایر اجزا کنترل می‌شود. پس از به‌روزرسانی allowlist.mjs در سرویس ویندوز و همگام‌سازی مجدد، کنترل تطبیق کامل می‌شود.',
          records: [],
        });
      } else {
        const badRows: SepidarDailyControlCheckRecord[] = [];
        let absDiffSum = 0;
        for (const rec of receiptsWithPosItems) {
          const p = rec.payload || {};
          const posItemsSum = (p.PosItems as Array<any>).reduce((s, it) => s + toRialInteger(it.Amount), 0);
          const bankItemsSum = (Array.isArray(p.BankReceiptItems) ? p.BankReceiptItems : []).reduce(
            (s: number, it: any) => s + toRialInteger(it.Amount),
            0
          );
          const cashVal = toRialInteger(p.Cash ?? p.CashAmount);
          const draftVal = toRialInteger(p.DraftAmount);
          const cashDiscount = toRialInteger(p.CashDiscount);
          const moneyPartsSum = cashVal + posItemsSum + bankItemsSum + draftVal;
          if (isReceiptHeaderTotalMissing(p, moneyPartsSum)) continue;

          const headerTotal = toRialInteger(p.Total ?? p.Amount);
          const expectedWithoutDiscount = headerTotal - cashVal - bankItemsSum - draftVal;
          const expectedWithDiscount = expectedWithoutDiscount - cashDiscount;
          const matches =
            posItemsSum === expectedWithoutDiscount ||
            (cashDiscount > 0 && posItemsSum === expectedWithDiscount);
          if (!matches) {
            const diff = posItemsSum - expectedWithoutDiscount;
            absDiffSum += Math.abs(diff);
            badRows.push({
              stagingId: rec.id,
              entityType: 'receipt',
              sourceId: rec.sourceId,
              docNumber: rec.docNumber,
              label: `دریافت #${rec.docNumber || rec.sourceId}`,
              expectedRial: expectedWithoutDiscount,
              actualRial: posItemsSum,
              diffRial: diff,
              reason: `جمع ردیف‌های کارت‌خوان (${posItemsSum.toLocaleString('fa-IR')}) با سهم کارت‌خوان سند دریافت (${expectedWithoutDiscount.toLocaleString('fa-IR')}) برابر نیست.`,
            });
          }
        }
        controlChecks.push({
          id: 'pos_item_vs_receipt_pos',
          title: '۳. مبلغ ردیف کارت‌خوان در برابر مبلغ دریافت کارت‌خوان ثبت‌شده',
          status: badRows.length > 0 ? 'discrepancy' : 'ok',
          discrepancyCount: badRows.length,
          discrepancyAmountRial: badRows.length > 0 ? absDiffSum : 0,
          summary:
            badRows.length > 0
              ? `${badRows.length.toLocaleString('fa-IR')} سند دریافت دارای اختلاف در ردیف کارت‌خوان است.`
              : `${receiptsWithPosItems.length.toLocaleString('fa-IR')} سند کارت‌خوان با مبلغ دریافت متناظر تطابق دارد.`,
          probableCause:
            badRows.length > 0
              ? 'اختلاف بین ردیف ReceiptPOSItem و مبلغ ثبت‌شده در سربرگ دریافت یا ثبت ناقص ردیف POS.'
              : 'تطابق کامل برقرار است.',
          records: badRows,
        });
      }
    } else {
      const badRows: SepidarDailyControlCheckRecord[] = [];
      let absDiffSum = 0;
      const targetList = Array.from(new Set([...receiptsWithPosHeader, ...receiptsWithPosItems]));
      for (const rec of targetList) {
        const p = rec.payload || {};
        const headerPos = toRialInteger(p.POSAmount);
        const itemsPos = (Array.isArray(p.PosItems) ? p.PosItems : []).reduce(
          (s: number, it: any) => s + toRialInteger(it.Amount),
          0
        );
        if (headerPos === 0 && itemsPos === 0) continue;
        const diff = itemsPos - headerPos;
        if (diff !== 0) {
          absDiffSum += Math.abs(diff);
          badRows.push({
            stagingId: rec.id,
            entityType: 'receipt',
            sourceId: rec.sourceId,
            docNumber: rec.docNumber,
            label: `دریافت #${rec.docNumber || rec.sourceId}`,
            expectedRial: headerPos,
            actualRial: itemsPos,
            diffRial: diff,
            reason: `جمع ردیف‌های ReceiptPOSItem (${itemsPos.toLocaleString('fa-IR')}) با مبلغ POSAmount سربرگ (${headerPos.toLocaleString('fa-IR')}) برابر نیست.`,
          });
        }
      }
      controlChecks.push({
        id: 'pos_item_vs_receipt_pos',
        title: '۳. مبلغ ردیف کارت‌خوان در برابر مبلغ دریافت کارت‌خوان ثبت‌شده',
        status: badRows.length > 0 ? 'discrepancy' : 'ok',
        discrepancyCount: badRows.length,
        discrepancyAmountRial: badRows.length > 0 ? absDiffSum : 0,
        summary:
          badRows.length > 0
            ? `${badRows.length.toLocaleString('fa-IR')} مورد اختلاف بین ردیف کارت‌خوان و مبلغ کارت‌خوان دریافت یافت شد.`
            : 'تمام ردیف‌های کارت‌خوان با مبلغ دریافت ثبت‌شده تطابق دارند.',
        probableCause:
          badRows.length > 0
            ? 'ثبت ناقص ردیف کارت‌خوان یا ویرایش سند پس از ثبت اولیه.'
            : 'تطابق کامل برقرار است.',
        records: badRows,
      });
    }
  }

  // Control 4: مبلغ ردیف بانکی در برابر مبلغ دریافت بانکی ثبت‌شده
  {
    const receiptsWithBankHeader = activeDayReceipts.filter(
      (r) => r.payload?.BankAmount !== undefined && r.payload?.BankAmount !== null
    );
    const receiptsWithBankItems = activeDayReceipts.filter(
      (r) => Array.isArray(r.payload?.BankReceiptItems) && r.payload.BankReceiptItems.length > 0
    );
    if (receiptsWithBankHeader.length === 0 && receiptsWithBankItems.length === 0) {
      controlChecks.push({
        id: 'bank_item_vs_receipt_bank',
        title: '۴. مبلغ ردیف بانکی در برابر مبلغ دریافت بانکی ثبت‌شده',
        status: 'not_checkable',
        discrepancyCount: 0,
        discrepancyAmountRial: null,
        summary: 'دریافت بانکی یا ردیف واریز بانکی (ReceiptBankReceiptItem) در این روز یافت نشد.',
        probableCause: 'در این روز واریز بانکی ثبت نشده یا ستون متناظر در دیتابیس مقدار ندارد.',
        records: [],
      });
    } else if (receiptsWithBankHeader.length === 0) {
      if (!anyReceiptHasHeaderTotal) {
        controlChecks.push({
          id: 'bank_item_vs_receipt_bank',
          title: '۴. مبلغ ردیف بانکی در برابر مبلغ دریافت بانکی ثبت‌شده',
          status: 'not_checkable',
          discrepancyCount: 0,
          discrepancyAmountRial: null,
          summary: `${receiptsWithBankItems.length.toLocaleString('fa-IR')} سند واریز بانکی دریافت شده اما ستون‌های مبلغ سربرگ (Total / Cash) هنوز همگام‌سازی نشده‌اند.`,
          probableCause:
            'پس از به‌روزرسانی allowlist.mjs در سرویس ویندوز و همگام‌سازی مجدد، کنترل تطبیق بانکی با سربرگ فعال می‌شود.',
          records: [],
        });
      } else {
        const badRows: SepidarDailyControlCheckRecord[] = [];
        let absDiffSum = 0;
        for (const rec of receiptsWithBankItems) {
          const p = rec.payload || {};
          const bankItemsSum = (p.BankReceiptItems as Array<any>).reduce((s, it) => s + toRialInteger(it.Amount), 0);
          const posItemsSum = (Array.isArray(p.PosItems) ? p.PosItems : []).reduce(
            (s: number, it: any) => s + toRialInteger(it.Amount),
            0
          );
          const cashVal = toRialInteger(p.Cash ?? p.CashAmount);
          const draftVal = toRialInteger(p.DraftAmount);
          const cashDiscount = toRialInteger(p.CashDiscount);
          const moneyPartsSum = cashVal + posItemsSum + bankItemsSum + draftVal;
          if (isReceiptHeaderTotalMissing(p, moneyPartsSum)) continue;

          const headerTotal = toRialInteger(p.Total ?? p.Amount);
          const expectedWithoutDiscount = headerTotal - cashVal - posItemsSum - draftVal;
          const expectedWithDiscount = expectedWithoutDiscount - cashDiscount;
          const matches =
            bankItemsSum === expectedWithoutDiscount ||
            (cashDiscount > 0 && bankItemsSum === expectedWithDiscount);
          if (!matches) {
            const diff = bankItemsSum - expectedWithoutDiscount;
            absDiffSum += Math.abs(diff);
            badRows.push({
              stagingId: rec.id,
              entityType: 'receipt',
              sourceId: rec.sourceId,
              docNumber: rec.docNumber,
              label: `دریافت #${rec.docNumber || rec.sourceId}`,
              expectedRial: expectedWithoutDiscount,
              actualRial: bankItemsSum,
              diffRial: diff,
              reason: `جمع ردیف‌های بانکی (${bankItemsSum.toLocaleString('fa-IR')}) با سهم بانکی سند دریافت (${expectedWithoutDiscount.toLocaleString('fa-IR')}) برابر نیست.`,
            });
          }
        }
        controlChecks.push({
          id: 'bank_item_vs_receipt_bank',
          title: '۴. مبلغ ردیف بانکی در برابر مبلغ دریافت بانکی ثبت‌شده',
          status: badRows.length > 0 ? 'discrepancy' : 'ok',
          discrepancyCount: badRows.length,
          discrepancyAmountRial: badRows.length > 0 ? absDiffSum : 0,
          summary:
            badRows.length > 0
              ? `${badRows.length.toLocaleString('fa-IR')} سند دریافت بانکی دارای اختلاف است.`
              : `${receiptsWithBankItems.length.toLocaleString('fa-IR')} سند دریافت بانکی با مبلغ سربرگ تطابق دارد.`,
          probableCause:
            badRows.length > 0
              ? 'اختلاف بین ردیف ReceiptBankReceiptItem و مبلغ سربرگ دریافت.'
              : 'تطابق کامل برقرار است.',
          records: badRows,
        });
      }
    } else {
      const badRows: SepidarDailyControlCheckRecord[] = [];
      let absDiffSum = 0;
      const targetList = Array.from(new Set([...receiptsWithBankHeader, ...receiptsWithBankItems]));
      for (const rec of targetList) {
        const p = rec.payload || {};
        const headerBank = toRialInteger(p.BankAmount);
        const itemsBank = (Array.isArray(p.BankReceiptItems) ? p.BankReceiptItems : []).reduce(
          (s: number, it: any) => s + toRialInteger(it.Amount),
          0
        );
        if (headerBank === 0 && itemsBank === 0) continue;
        const diff = itemsBank - headerBank;
        if (diff !== 0) {
          absDiffSum += Math.abs(diff);
          badRows.push({
            stagingId: rec.id,
            entityType: 'receipt',
            sourceId: rec.sourceId,
            docNumber: rec.docNumber,
            label: `دریافت #${rec.docNumber || rec.sourceId}`,
            expectedRial: headerBank,
            actualRial: itemsBank,
            diffRial: diff,
            reason: `جمع ردیف‌های بانکی (${itemsBank.toLocaleString('fa-IR')}) با BankAmount سربرگ (${headerBank.toLocaleString('fa-IR')}) برابر نیست.`,
          });
        }
      }
      controlChecks.push({
        id: 'bank_item_vs_receipt_bank',
        title: '۴. مبلغ ردیف بانکی در برابر مبلغ دریافت بانکی ثبت‌شده',
        status: badRows.length > 0 ? 'discrepancy' : 'ok',
        discrepancyCount: badRows.length,
        discrepancyAmountRial: badRows.length > 0 ? absDiffSum : 0,
        summary:
          badRows.length > 0
            ? `${badRows.length.toLocaleString('fa-IR')} مورد اختلاف در ردیف‌های بانکی یافت شد.`
            : 'تمام ردیف‌های واریز بانکی با مبلغ دریافت ثبت‌شده تطابق دارند.',
        probableCause:
          badRows.length > 0
            ? 'ثبت ناقص ردیف بانکی یا اختلاف با مبلغ سربرگ دریافت.'
            : 'تطابق کامل برقرار است.',
        records: badRows,
      });
    }
  }

  // Control 5: مانده نقدی محاسباتی در برابر شمارش واقعی پایان روز
  {
    const countedBoxes = cashBoxes.filter((cb) => cb.actualCountRial !== null);
    if (cashBoxes.length === 0 || countedBoxes.length === 0) {
      controlChecks.push({
        id: 'cash_computed_vs_actual',
        title: '۵. مانده نقدی محاسباتی در برابر شمارش واقعی پایان روز',
        status: 'not_checkable',
        discrepancyCount: 0,
        discrepancyAmountRial: null,
        summary:
          cashBoxes.length === 0
            ? 'هیچ صندوق نقدی برای این شعبه شناسایی نشده است.'
            : 'شمارش واقعی پایان روز هنوز برای هیچ صندوقی توسط کاربر ثبت نشده است.',
        probableCause: 'کاربر باید در بخش «صندوق و مانده روز» مبلغ شمارش واقعی پایان روز را ثبت کند.',
        records: [],
      });
    } else {
      const badBoxes: SepidarDailyControlCheckRecord[] = [];
      let absDiffSum = 0;
      for (const cb of countedBoxes) {
        const diff = cb.countVarianceRial || 0;
        if (diff !== 0) {
          absDiffSum += Math.abs(diff);
          badBoxes.push({
            sourceId: cb.cashSourceId,
            label: cb.cashTitle,
            expectedRial: cb.computedClosingRial,
            actualRial: cb.actualCountRial,
            diffRial: diff,
            reason:
              diff < 0
                ? `کسری صندوق به مبلغ ${Math.abs(diff).toLocaleString('fa-IR')} ریال نسبت به مانده محاسباتی.`
                : `اضافه صندوق به مبلغ ${diff.toLocaleString('fa-IR')} ریال نسبت به مانده محاسباتی.`,
          });
        }
      }
      const uncountedCount = cashBoxes.length - countedBoxes.length;
      const missingOpeningCount = countedBoxes.filter((cb) => !cb.hasOpeningSetting).length;
      let status: SepidarCheckStatus = badBoxes.length > 0 ? 'discrepancy' : 'ok';
      if (badBoxes.length === 0 && missingOpeningCount > 0) {
        status = 'not_checkable';
      }
      controlChecks.push({
        id: 'cash_computed_vs_actual',
        title: '۵. مانده نقدی محاسباتی در برابر شمارش واقعی پایان روز',
        status,
        discrepancyCount: badBoxes.length,
        discrepancyAmountRial: badBoxes.length > 0 ? absDiffSum : 0,
        summary:
          badBoxes.length > 0
            ? `${badBoxes.length.toLocaleString('fa-IR')} صندوق دارای اختلاف بین شمارش واقعی و مانده محاسباتی است.${uncountedCount > 0 ? ` (${uncountedCount.toLocaleString('fa-IR')} صندوق هنوز شمارش نشده)` : ''}`
            : missingOpeningCount > 0
            ? 'موجودی اول دوره برای برخی صندوق‌ها ثبت نشده است؛ برای اطمینان قطعی ابتدا موجودی اول دوره را تنظیم کنید.'
            : `شمارش واقعی ${countedBoxes.length.toLocaleString('fa-IR')} صندوق با مانده محاسباتی کاملاً تطابق دارد.`,
        probableCause:
          badBoxes.length > 0
            ? 'احتمال ثبت‌نشدن هزینه نقدی، ثبت‌نشدن تحویل وجه به مدیر، اشتباه در شمارش یا خطای موجودی اول دوره.'
            : 'تطابق کامل برقرار است.',
        records: badBoxes,
      });
    }
  }

  // Control 6: فاکتور یا دریافت فاقد مرجع معتبر، تکراری یا دارای وضعیت نگاشت‌نشده
  {
    const issueRows: SepidarDailyControlCheckRecord[] = [];
    const seenIssueKeys = new Set<string>();
    const addIssue = (key: string, item: SepidarDailyControlCheckRecord) => {
      if (seenIssueKeys.has(key)) return;
      seenIssueKeys.add(key);
      issueRows.push(item);
    };

    // Unmapped status codes (Sales, Receipts, Payments)
    for (const rec of daySales) {
      const rawStateNorm = String(rec.rawStateCode ?? '').trim();
      const st = getStatusInfo('sale_state', rec.rawStateCode);
      if (st.isUnmapped && rawStateNorm !== '2') {
        addIssue(`unmapped:sale:${rec.id}`, {
          stagingId: rec.id,
          entityType: 'sale_invoice',
          sourceId: rec.sourceId,
          docNumber: rec.docNumber,
          label: `فاکتور فروش #${rec.docNumber || rec.sourceId}`,
          actualRial: rec.netAmountRial,
          reason: `کد وضعیت خام (${rec.rawStateCode}) هنوز نگاشت نشده و در فروش قطعی لحاظ نشده است.`,
        });
      }
      const p = rec.payload || {};
      if (p.PartyRef && !partyLookup.has(String(p.PartyRef))) {
        addIssue(`missing_party:sale:${rec.id}`, {
          stagingId: rec.id,
          entityType: 'sale_invoice',
          sourceId: rec.sourceId,
          docNumber: rec.docNumber,
          label: `فاکتور فروش #${rec.docNumber || rec.sourceId}`,
          actualRial: rec.netAmountRial,
          reason: `مرجع مشتری (PartyRef=${p.PartyRef}) در اطلاعات پایه دریافت‌شده یافت نشد.`,
        });
      }
      if (rec.duplicateCandidates.length > 0 || rec.validationErrors.length > 0) {
        addIssue(`val:sale:${rec.id}`, {
          stagingId: rec.id,
          entityType: 'sale_invoice',
          sourceId: rec.sourceId,
          docNumber: rec.docNumber,
          label: `فاکتور فروش #${rec.docNumber || rec.sourceId}`,
          actualRial: rec.netAmountRial,
          reason:
            rec.validationErrors[0] || 'دارای هشدار تکراری یا خطای اعتبارسنجی در staging.',
        });
      }
    }

    for (const [docNo, list] of saleDocNumberCounts.entries()) {
      if (list.length > 1) {
        for (const rec of list) {
          addIssue(`dup_no:sale:${rec.id}`, {
            stagingId: rec.id,
            entityType: 'sale_invoice',
            sourceId: rec.sourceId,
            docNumber: docNo,
            label: `فاکتور فروش #${docNo} (ID=${rec.sourceId})`,
            actualRial: rec.netAmountRial,
            reason: `شماره فاکتور ${docNo} در این روز ${list.length.toLocaleString('fa-IR')} بار تکرار شده است.`,
          });
        }
      }
    }

    for (const rec of dayReceipts) {
      const st = getStatusInfo('receipt_state', rec.rawStateCode);
      const p = rec.payload || {};
      const totalAmt = toRialInteger(p.Total ?? p.Amount ?? rec.netAmountRial);
      if (st.isUnmapped) {
        addIssue(`unmapped:rcp:${rec.id}`, {
          stagingId: rec.id,
          entityType: 'receipt',
          sourceId: rec.sourceId,
          docNumber: rec.docNumber,
          label: `دریافت #${rec.docNumber || rec.sourceId}`,
          actualRial: totalAmt,
          reason: `کد وضعیت خام دریافت (${rec.rawStateCode}) نگاشت نشده است.`,
        });
      }
      if (p.CashRef && !cashLookup.has(String(p.CashRef))) {
        addIssue(`missing_cash:rcp:${rec.id}`, {
          stagingId: rec.id,
          entityType: 'receipt',
          sourceId: rec.sourceId,
          docNumber: rec.docNumber,
          label: `دریافت #${rec.docNumber || rec.sourceId}`,
          actualRial: totalAmt,
          reason: `مرجع صندوق (CashRef=${p.CashRef}) در اطلاعات پایه یافت نشد.`,
        });
      }
      if (Array.isArray(p.PosItems)) {
        for (const pi of p.PosItems) {
          if (pi?.POSRef && !posLookup.has(String(pi.POSRef))) {
            addIssue(`missing_pos:rcp:${rec.id}:${pi.POSRef}`, {
              stagingId: rec.id,
              entityType: 'receipt',
              sourceId: rec.sourceId,
              docNumber: rec.docNumber,
              label: `دریافت #${rec.docNumber || rec.sourceId}`,
              actualRial: toRialInteger(pi.Amount),
              reason: `مرجع دستگاه کارت‌خوان (POSRef=${pi.POSRef}) در اطلاعات پایه یافت نشد.`,
            });
          }
        }
      }
      if (rec.duplicateCandidates.length > 0 || rec.validationErrors.length > 0) {
        addIssue(`val:rcp:${rec.id}`, {
          stagingId: rec.id,
          entityType: 'receipt',
          sourceId: rec.sourceId,
          docNumber: rec.docNumber,
          label: `دریافت #${rec.docNumber || rec.sourceId}`,
          actualRial: totalAmt,
          reason: rec.validationErrors[0] || 'دارای هشدار تکراری یا خطای اعتبارسنجی در staging.',
        });
      }
    }

    for (const [docNo, list] of receiptDocNumberCounts.entries()) {
      if (list.length > 1) {
        for (const rec of list) {
          addIssue(`dup_no:rcp:${rec.id}`, {
            stagingId: rec.id,
            entityType: 'receipt',
            sourceId: rec.sourceId,
            docNumber: docNo,
            label: `دریافت #${docNo} (ID=${rec.sourceId})`,
            actualRial: rec.netAmountRial,
            reason: `شماره سند دریافت ${docNo} در این روز ${list.length.toLocaleString('fa-IR')} بار تکرار شده است.`,
          });
        }
      }
    }

    for (const rec of dayPayments) {
      const st = getStatusInfo('payment_state', rec.rawStateCode);
      if (st.isUnmapped) {
        addIssue(`unmapped:pay:${rec.id}`, {
          stagingId: rec.id,
          entityType: 'payment',
          sourceId: rec.sourceId,
          docNumber: rec.docNumber,
          label: `پرداخت #${rec.docNumber || rec.sourceId}`,
          actualRial: rec.netAmountRial,
          reason: `کد وضعیت خام پرداخت (${rec.rawStateCode}) نگاشت نشده است.`,
        });
      }
    }

    const totalIssueAmount = issueRows.reduce((s, r) => s + Math.abs(r.actualRial || 0), 0);
    const totalDocsChecked = daySales.length + dayReceipts.length + dayPayments.length;
    controlChecks.push({
      id: 'invalid_duplicate_or_unmapped',
      title: '۶. اسناد فاقد مرجع معتبر، تکراری یا دارای وضعیت نگاشت‌نشده',
      status:
        totalDocsChecked === 0 ? 'not_checkable' : issueRows.length > 0 ? 'discrepancy' : 'ok',
      discrepancyCount: issueRows.length,
      discrepancyAmountRial: totalDocsChecked === 0 ? null : issueRows.length > 0 ? totalIssueAmount : 0,
      summary:
        totalDocsChecked === 0
          ? 'برای این تاریخ هیچ سند فروش، دریافت یا پرداختی دریافت نشده است.'
          : issueRows.length > 0
          ? `${issueRows.length.toLocaleString('fa-IR')} سند دارای وضعیت نگاشت‌نشده، شماره تکراری یا مرجع نامعتبر است.`
          : `همه ${totalDocsChecked.toLocaleString('fa-IR')} سند این روز دارای مراجع معتبر و وضعیت نگاشت‌شده هستند.`,
      probableCause:
        issueRows.length > 0
          ? 'تکمیل‌نشدن نگاشت کدهای وضعیت در تب «تطبیق و تأیید اطلاعات پایه»، عدم دریافت آخرین اطلاعات پایه یا ثبت تکراری شماره سند.'
          : 'موردی یافت نشد.',
      records: issueRows,
    });
  }

  // ==========================================================================
  // 7B) DAILY RECONCILIATION SUMMARY (POS TERMINALS + BANK + CASH BOXES) & CONTROL #7
  // ==========================================================================
  const reconRow = reconRes.rows[0] || null;
  const savedPosActualsRaw =
    reconRow?.pos_actuals_json && typeof reconRow.pos_actuals_json === 'object'
      ? (reconRow.pos_actuals_json as Record<string, any>)
      : {};
  const savedBankActualRial =
    reconRow?.bank_actual_rial !== null && reconRow?.bank_actual_rial !== undefined
      ? Number(reconRow.bank_actual_rial)
      : null;

  const posByIdMap = new Map(posByDevice.map((d) => [d.posSourceId, d]));
  const allPosIds = new Set<string>([
    ...posByDevice.map((d) => d.posSourceId),
    ...posLookup.keys(),
    ...Object.keys(savedPosActualsRaw),
  ]);

  const posEntries: SepidarDailyPosActualEntry[] = Array.from(allPosIds)
    .map((pid) => {
      const dev = posByIdMap.get(pid);
      const lookup = posLookup.get(pid);
      const saved = savedPosActualsRaw[pid];
      const rawVal =
        saved && typeof saved === 'object' ? saved.actualAmountRial : saved;
      const actualAmountRial =
        rawVal !== null && rawVal !== undefined && rawVal !== '' && Number.isFinite(Number(rawVal))
          ? toRialInteger(rawVal)
          : null;
      const entryNotes = saved && typeof saved === 'object' ? String(saved.notes || '') : '';
      const systemAmountRial = dev?.amountRial || 0;
      const varianceRial = actualAmountRial !== null ? actualAmountRial - systemAmountRial : null;
      return {
        posSourceId: pid,
        posTitle: dev?.title || lookup?.title || `کارت‌خوان #${pid}`,
        terminalNumber: dev?.terminalNumber || lookup?.terminalNumber || null,
        systemAmountRial,
        actualAmountRial,
        varianceRial,
        notes: entryNotes,
      };
    })
    .sort((a, b) => b.systemAmountRial - a.systemAmountRial || a.posTitle.localeCompare(b.posTitle, 'fa'));

  const enteredPosEntries = posEntries.filter((e) => e.actualAmountRial !== null);
  const posSystemTotalRial = posEntries.reduce((s, e) => s + e.systemAmountRial, 0);
  const posActualTotalRial =
    enteredPosEntries.length > 0
      ? enteredPosEntries.reduce((s, e) => s + (e.actualAmountRial || 0), 0)
      : null;
  const posVarianceTotalRial =
    enteredPosEntries.length > 0
      ? enteredPosEntries.reduce((s, e) => s + (e.varianceRial || 0), 0)
      : null;

  const bankTransferVarianceRial =
    savedBankActualRial !== null ? savedBankActualRial - bankTransferRial : null;

  const enteredCashBoxes = cashBoxes.filter((cb) => cb.actualCountRial !== null);
  const cashExpectedTotalRial = cashBoxes.reduce((s, cb) => s + cb.computedClosingRial, 0);
  const cashActualTotalRial =
    enteredCashBoxes.length > 0
      ? enteredCashBoxes.reduce((s, cb) => s + (cb.actualCountRial || 0), 0)
      : null;
  const cashVarianceTotalRial =
    enteredCashBoxes.length > 0
      ? enteredCashBoxes.reduce((s, cb) => s + (cb.countVarianceRial || 0), 0)
      : null;

  const hasAnyActual =
    enteredPosEntries.length > 0 || enteredCashBoxes.length > 0 || savedBankActualRial !== null;
  const totalExpectedRial = posSystemTotalRial + bankTransferRial + cashExpectedTotalRial;
  const totalActualRial = hasAnyActual
    ? (posActualTotalRial || 0) + (savedBankActualRial || 0) + (cashActualTotalRial || 0)
    : null;
  const totalVarianceRial = hasAnyActual
    ? (posVarianceTotalRial || 0) + (bankTransferVarianceRial || 0) + (cashVarianceTotalRial || 0)
    : null;

  const reconciliation: SepidarDailyReconciliationSummary = {
    entryDate: targetDate,
    isLocked: Boolean(reconRow?.is_locked),
    lockedBy: reconRow?.locked_by ? String(reconRow.locked_by) : null,
    lockedByName: reconRow?.locked_by_name ? String(reconRow.locked_by_name) : null,
    lockedAt:
      reconRow?.locked_at instanceof Date
        ? reconRow.locked_at.toISOString()
        : reconRow?.locked_at
        ? String(reconRow.locked_at)
        : null,
    lockNotes: String(reconRow?.lock_notes || ''),
    posEntries,
    bankTransferSystemRial: bankTransferRial,
    bankTransferActualRial: savedBankActualRial,
    bankTransferVarianceRial,
    posSystemTotalRial,
    posActualTotalRial,
    posVarianceTotalRial,
    cashExpectedTotalRial,
    cashActualTotalRial,
    cashVarianceTotalRial,
    totalExpectedRial,
    totalActualRial,
    totalVarianceRial,
    enteredPosCount: enteredPosEntries.length,
    totalPosCount: posEntries.length,
    enteredCashCount: enteredCashBoxes.length,
    totalCashCount: cashBoxes.length,
    notes: String(reconRow?.notes || ''),
    updatedBy: reconRow?.updated_by ? String(reconRow.updated_by) : null,
    updatedByName: reconRow?.updated_by_name ? String(reconRow.updated_by_name) : null,
    updatedAt:
      reconRow?.updated_at instanceof Date
        ? reconRow.updated_at.toISOString()
        : reconRow?.updated_at
        ? String(reconRow.updated_at)
        : null,
    history: Array.isArray(reconRow?.history_json) ? reconRow.history_json : [],
  };

  // Control 7: مغایرت مبلغ واقعی دستگاه‌های پوز و واریز بانکی با مبالغ ثبت‌شده در سپیدار
  {
    const badPosRows: SepidarDailyControlCheckRecord[] = [];
    let absDiffSum = 0;
    for (const pe of enteredPosEntries) {
      if (pe.varianceRial && pe.varianceRial !== 0) {
        absDiffSum += Math.abs(pe.varianceRial);
        badPosRows.push({
          sourceId: pe.posSourceId,
          label: pe.terminalNumber ? `${pe.posTitle} (${pe.terminalNumber})` : pe.posTitle,
          expectedRial: pe.systemAmountRial,
          actualRial: pe.actualAmountRial,
          diffRial: pe.varianceRial,
          reason:
            pe.varianceRial < 0
              ? `کسری دستگاه کارت‌خوان به مبلغ ${Math.abs(pe.varianceRial).toLocaleString('fa-IR')} ریال نسبت به سپیدار.`
              : `اضافه دستگاه کارت‌خوان به مبلغ ${pe.varianceRial.toLocaleString('fa-IR')} ریال نسبت به سپیدار.`,
        });
      }
    }
    if (bankTransferVarianceRial !== null && bankTransferVarianceRial !== 0) {
      absDiffSum += Math.abs(bankTransferVarianceRial);
      badPosRows.push({
        sourceId: 'bank_transfer',
        label: 'واریز بانکی / کارت‌به‌کارت',
        expectedRial: bankTransferRial,
        actualRial: savedBankActualRial,
        diffRial: bankTransferVarianceRial,
        reason:
          bankTransferVarianceRial < 0
            ? `کسری واریز بانکی به مبلغ ${Math.abs(bankTransferVarianceRial).toLocaleString('fa-IR')} ریال نسبت به سپیدار.`
            : `اضافه واریز بانکی به مبلغ ${bankTransferVarianceRial.toLocaleString('fa-IR')} ریال نسبت به سپیدار.`,
      });
    }

    const anyEntered = enteredPosEntries.length > 0 || savedBankActualRial !== null;
    controlChecks.push({
      id: 'pos_actual_vs_system',
      title: '۷. مغایرت مبلغ واقعی دستگاه‌های پوز و واریز بانکی با سپیدار',
      status: !anyEntered ? 'not_checkable' : badPosRows.length > 0 ? 'discrepancy' : 'ok',
      discrepancyCount: badPosRows.length,
      discrepancyAmountRial: !anyEntered ? null : badPosRows.length > 0 ? absDiffSum : 0,
      summary: !anyEntered
        ? 'مبلغ واقعی تسویه دستگاه‌های کارت‌خوان هنوز در پنل مغایرت‌گیری روزانه ثبت نشده است.'
        : badPosRows.length > 0
        ? `${badPosRows.length.toLocaleString('fa-IR')} مورد اختلاف بین مبلغ واقعی پوز/بانک و ثبت سپیدار وجود دارد.`
        : `مبلغ واقعی ${enteredPosEntries.length.toLocaleString('fa-IR')} دستگاه پوز${savedBankActualRial !== null ? ' و واریز بانکی' : ''} با سپیدار کاملاً تطابق دارد.`,
      probableCause: !anyEntered
        ? 'برای کنترل مغایرت، مبالغ تسویه پایان روز دستگاه‌های پوز را در بخش مغایرت‌گیری روزانه وارد و ذخیره کنید.'
        : badPosRows.length > 0
        ? 'احتمال ثبت اشتباه نوع پرداخت (نقد به‌جای پوز)، جابجایی بین دو دستگاه پوز یا تراکنش ناموفق/ثبت‌نشده در صندوق.'
        : 'تطابق کامل برقرار است.',
      records: badPosRows,
    });
  }

  // ==========================================================================
  // 8) OVERALL DAY HEALTH STATUS («تطبیق‌شده» / «دارای مغایرت» / «نیازمند بررسی»)
  // ==========================================================================
  const overallStatusReasons: string[] = [];
  const discrepancyChecks = controlChecks.filter((c) => c.status === 'discrepancy');
  const hasUnmappedOnly =
    discrepancyChecks.length === 1 &&
    discrepancyChecks[0].id === 'invalid_duplicate_or_unmapped' &&
    discrepancyChecks[0].records.every((r) => r.reason.includes('نگاشت نشده'));

  let overallStatus: SepidarDailyHealthStatus = 'reconciled';
  if (discrepancyChecks.length > 0 && !hasUnmappedOnly) {
    overallStatus = 'has_discrepancy';
    for (const c of discrepancyChecks) {
      overallStatusReasons.push(`${c.title}: ${c.summary}`);
    }
  } else {
    if (!isDataFresh && freshnessReason) {
      overallStatus = 'needs_review';
      overallStatusReasons.push(freshnessReason);
    }
    if (hasUnmappedOnly) {
      overallStatus = 'needs_review';
      overallStatusReasons.push(discrepancyChecks[0].summary);
    }
    if (unmappedOrNeedsReviewCount > 0) {
      overallStatus = 'needs_review';
      overallStatusReasons.push(
        `${unmappedOrNeedsReviewCount.toLocaleString('fa-IR')} فاکتور فروش با وضعیت نگاشت‌نشده وجود دارد و در فروش قطعی وارد نشده است.`
      );
    }
    if (cashBoxes.length > 0 && cashBoxes.every((cb) => cb.actualCountRial === null)) {
      overallStatus = 'needs_review';
      overallStatusReasons.push('شمارش واقعی پایان روز صندوق هنوز توسط کاربر ثبت نشده است.');
    }
    if (cashBoxes.some((cb) => !cb.hasOpeningSetting)) {
      overallStatus = 'needs_review';
      overallStatusReasons.push('موجودی اول دوره برای یک یا چند صندوق هنوز در تنظیمات ثبت نشده است.');
    }
    if (daySales.length === 0 && dayReceipts.length === 0 && dayPayments.length === 0 && overallStatus === 'reconciled') {
      overallStatus = 'needs_review';
      overallStatusReasons.push('در این تاریخ هنوز هیچ سند فروش یا دریافتی در staging ثبت نشده است.');
    }
  }

  if (overallStatus === 'reconciled' && overallStatusReasons.length === 0) {
    overallStatusReasons.push('اطلاعات روز به‌روز است و همه کنترل‌های فعال و شمارش صندوق تطابق کامل دارند.');
  }

  const selectedCashTitle =
    selectedCashId === 'all'
      ? 'همه صندوق‌ها'
      : availableCashes.find((c) => c.cashSourceId === selectedCashId)?.title || `صندوق #${selectedCashId}`;

  return {
    branchId: branch.id,
    branchName: branch.name,
    date: targetDate,
    jalaliDate: targetJalali,
    selectedCashId,
    selectedCashTitle,
    availableCashes,
    syncStatus: {
      lastSuccessfulSyncAt,
      lastSeenAt,
      onlineAgentsCount,
      totalAgentsCount: agents.length,
      isDataFresh,
      freshnessReason,
      unresolvedSyncErrorsCount,
      agents: agents.map((a) => ({
        agentId: a.agentId,
        agentName: a.agentName,
        online: a.online,
        lastSeenAt: a.lastSeenAt || null,
        lastSuccessfulSyncAt: a.lastSuccessfulSyncAt || null,
      })),
    },
    overallStatus,
    overallStatusReasons,
    salesSummary: {
      confirmedInvoiceCount,
      grossSalesRial,
      discountRial,
      taxAndDutyRial,
      netSalesRial,
      cashSalesCount,
      cashSalesRial,
      returnsCount,
      returnsRial,
      cancelledCount,
      cancelledRial,
      suspendedCount,
      suspendedRial,
      creditSalesCount,
      creditSalesRial,
      creditDebtors,
      unsettledInvoiceCount,
      unsettledRemainingRial,
      unmappedOrNeedsReviewCount,
      unmappedOrNeedsReviewRial,
      confirmedInvoices,
      cashSalesInvoices,
      returnInvoices,
      cancelledInvoices,
      suspendedInvoices,
      creditInvoices,
      unsettledInvoices,
      unmappedInvoices,
    },
    receiptsSummary: {
      totalConfirmedReceiptsRial,
      totalConfirmedReceiptsCount,
      cashRial: cashRialTotal,
      cashCount,
      cashDocs,
      posTotalRial,
      posTotalCount,
      posByDevice,
      posDocs,
      bankTransferRial,
      bankTransferCount,
      bankDocs,
      otherIdentifiedRial,
      otherIdentifiedCount,
      otherDocs,
      unlinkedOrNeedsReviewRial,
      unlinkedOrNeedsReviewCount,
      unlinkedOrNeedsReviewDocs,
    },
    cashBoxes,
    reconciliation,
    controlChecks,
  };
}

export async function saveSepidarCashBoxSetting(params: {
  branchId: string;
  cashSourceId: string;
  cashTitle?: string;
  openingBalanceRial: number;
  openingBalanceDate: string;
  notes?: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<SepidarCashBoxSettingRecord> {
  const pool = await getBranchSepidarPool(params.branchId);
  const cashSourceId = String(params.cashSourceId || '').trim();
  if (!cashSourceId) {
    throw new Error('شناسه صندوق الزامی است.');
  }
  const normalizedDate = normalizeSyncStartDate(params.openingBalanceDate);
  if (!normalizedDate) {
    throw new Error('تاریخ شروع موجودی اول دوره نامعتبر است.');
  }
  const openingBalanceRial = toRialInteger(params.openingBalanceRial);
  const cashTitle = String(params.cashTitle || '').trim().slice(0, 120) || `صندوق #${cashSourceId}`;
  const notes = String(params.notes || '').trim().slice(0, 500);

  const { rows } = await pool.query(
    `INSERT INTO sepidar_cash_box_settings
      (branch_id, cash_source_id, cash_title, opening_balance_rial, opening_balance_date, notes, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (branch_id, cash_source_id) DO UPDATE SET
      cash_title = EXCLUDED.cash_title,
      opening_balance_rial = EXCLUDED.opening_balance_rial,
      opening_balance_date = EXCLUDED.opening_balance_date,
      notes = EXCLUDED.notes,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()
     RETURNING *`,
    [params.branchId, cashSourceId, cashTitle, openingBalanceRial, normalizedDate, notes, params.actor.username]
  );

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'cash_box_opening_balance_saved',
    entityType: 'cash',
    targetId: cashSourceId,
    details: { cashTitle, openingBalanceRial, openingBalanceDate: normalizedDate, notes },
    ipAddress: params.ipAddress,
  });

  const r = rows[0];
  return {
    branchId: params.branchId,
    cashSourceId: String(r.cash_source_id),
    cashTitle: String(r.cash_title || cashTitle),
    openingBalanceRial: Number(r.opening_balance_rial || 0),
    openingBalanceDate: String(r.opening_balance_date),
    notes: String(r.notes || ''),
    updatedBy: r.updated_by ? String(r.updated_by) : null,
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at || ''),
  };
}

export async function saveSepidarDailyCashEntry(params: {
  branchId: string;
  cashSourceId: string;
  entryDate: string;
  handedOverRial: number;
  actualCountRial: number | null;
  notes?: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<SepidarDailyDashboardReport> {
  const pool = await getBranchSepidarPool(params.branchId);
  const cashSourceId = String(params.cashSourceId || '').trim();
  if (!cashSourceId) {
    throw new Error('شناسه صندوق الزامی است.');
  }
  const normalizedDate = normalizeSyncStartDate(params.entryDate);
  if (!normalizedDate) {
    throw new Error('تاریخ ثبت شمارش صندوق نامعتبر است.');
  }
  const lockCheck = await pool.query(
    `SELECT is_locked FROM sepidar_daily_reconciliations WHERE branch_id = $1 AND entry_date = $2 LIMIT 1`,
    [params.branchId, normalizedDate]
  );
  if (lockCheck.rows[0]?.is_locked) {
    throw new Error('مغایرت‌گیری این تاریخ قفل و تایید نهایی شده است. برای ویرایش ابتدا باید توسط مدیر بازگشایی شود.');
  }
  const handedOverRial = Math.max(0, toRialInteger(params.handedOverRial));
  const actualCountRial =
    params.actualCountRial === null || params.actualCountRial === undefined
      ? null
      : toRialInteger(params.actualCountRial);
  const notes = String(params.notes || '').trim().slice(0, 500);
  const actorName = String(params.actor.fullName || params.actor.username || '').trim();
  const nowIso = new Date().toISOString();

  const existingRes = await pool.query(
    `SELECT history_json FROM sepidar_daily_cash_entries
     WHERE branch_id = $1 AND cash_source_id = $2 AND entry_date = $3 LIMIT 1`,
    [params.branchId, cashSourceId, normalizedDate]
  );
  const prevHistory: SepidarDailyCashEntryHistoryItem[] = Array.isArray(existingRes.rows[0]?.history_json)
    ? existingRes.rows[0].history_json
    : [];
  const nextHistory: SepidarDailyCashEntryHistoryItem[] = [
    {
      handedOverRial,
      actualCountRial,
      notes,
      updatedBy: params.actor.username,
      updatedByName: actorName,
      updatedAt: nowIso,
    },
    ...prevHistory,
  ].slice(0, 50);

  await pool.query(
    `INSERT INTO sepidar_daily_cash_entries
      (branch_id, cash_source_id, entry_date, handed_over_rial, actual_count_rial, notes, updated_by, updated_by_name, updated_at, history_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9::jsonb)
     ON CONFLICT (branch_id, cash_source_id, entry_date) DO UPDATE SET
      handed_over_rial = EXCLUDED.handed_over_rial,
      actual_count_rial = EXCLUDED.actual_count_rial,
      notes = EXCLUDED.notes,
      updated_by = EXCLUDED.updated_by,
      updated_by_name = EXCLUDED.updated_by_name,
      updated_at = NOW(),
      history_json = EXCLUDED.history_json`,
    [
      params.branchId,
      cashSourceId,
      normalizedDate,
      handedOverRial,
      actualCountRial,
      notes,
      params.actor.username,
      actorName,
      JSON.stringify(nextHistory),
    ]
  );

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'daily_cash_count_saved',
    entityType: 'cash',
    targetId: `${cashSourceId}:${normalizedDate}`,
    details: { cashSourceId, entryDate: normalizedDate, handedOverRial, actualCountRial, notes },
    ipAddress: params.ipAddress,
  });

  return getSepidarDailyDashboard({ branchId: params.branchId, date: normalizedDate });
}

export async function saveSepidarDailyReconciliation(params: {
  branchId: string;
  entryDate: string;
  posActuals: Record<string, { actualAmountRial: number | null; notes?: string } | number | null>;
  bankTransferActualRial?: number | null;
  cashEntries?: Array<{
    cashSourceId: string;
    handedOverRial: number;
    actualCountRial: number | null;
    notes?: string;
  }>;
  notes?: string;
  filterCashId?: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<SepidarDailyDashboardReport> {
  const pool = await getBranchSepidarPool(params.branchId);
  const normalizedDate = normalizeSyncStartDate(params.entryDate);
  if (!normalizedDate) {
    throw new Error('تاریخ مغایرت‌گیری روزانه نامعتبر است.');
  }

  const existingRes = await pool.query(
    `SELECT is_locked, history_json FROM sepidar_daily_reconciliations
     WHERE branch_id = $1 AND entry_date = $2 LIMIT 1`,
    [params.branchId, normalizedDate]
  );
  if (existingRes.rows[0]?.is_locked) {
    throw new Error('مغایرت‌گیری این تاریخ قفل و تایید نهایی شده است. برای ویرایش ابتدا توسط مدیر بازگشایی شود.');
  }

  const sanitizedPosActuals: Record<string, { actualAmountRial: number | null; notes: string }> = {};
  const historyPosSummary: Record<string, number | null> = {};
  for (const [rawPid, rawVal] of Object.entries(params.posActuals || {})) {
    const pid = String(rawPid || '').trim().slice(0, 80);
    if (!pid) continue;
    let amount: number | null = null;
    let entryNote = '';
    if (rawVal !== null && rawVal !== undefined && typeof rawVal === 'object') {
      const n = (rawVal as any).actualAmountRial;
      amount = n === null || n === undefined || n === '' ? null : toRialInteger(n);
      entryNote = String((rawVal as any).notes || '').trim().slice(0, 250);
    } else if (rawVal !== null && rawVal !== undefined && (rawVal as any) !== '') {
      amount = toRialInteger(rawVal);
    }
    if (amount !== null || entryNote) {
      sanitizedPosActuals[pid] = { actualAmountRial: amount, notes: entryNote };
      historyPosSummary[pid] = amount;
    }
  }

  const bankActualRial =
    params.bankTransferActualRial === null || params.bankTransferActualRial === undefined
      ? null
      : toRialInteger(params.bankTransferActualRial);
  const notes = String(params.notes || '').trim().slice(0, 500);
  const actorName = String(params.actor.fullName || params.actor.username || '').trim();
  const nowIso = new Date().toISOString();

  const prevHistory: SepidarDailyReconciliationHistoryItem[] = Array.isArray(existingRes.rows[0]?.history_json)
    ? existingRes.rows[0].history_json
    : [];
  const nextHistory: SepidarDailyReconciliationHistoryItem[] = [
    {
      posActuals: historyPosSummary,
      bankTransferActualRial: bankActualRial,
      notes,
      updatedBy: params.actor.username,
      updatedByName: actorName,
      updatedAt: nowIso,
    },
    ...prevHistory,
  ].slice(0, 50);

  await pool.query(
    `INSERT INTO sepidar_daily_reconciliations
      (branch_id, entry_date, pos_actuals_json, bank_actual_rial, notes, updated_by, updated_by_name, updated_at, history_json)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, NOW(), $8::jsonb)
     ON CONFLICT (branch_id, entry_date) DO UPDATE SET
      pos_actuals_json = EXCLUDED.pos_actuals_json,
      bank_actual_rial = EXCLUDED.bank_actual_rial,
      notes = EXCLUDED.notes,
      updated_by = EXCLUDED.updated_by,
      updated_by_name = EXCLUDED.updated_by_name,
      updated_at = NOW(),
      history_json = EXCLUDED.history_json`,
    [
      params.branchId,
      normalizedDate,
      JSON.stringify(sanitizedPosActuals),
      bankActualRial,
      notes,
      params.actor.username,
      actorName,
      JSON.stringify(nextHistory),
    ]
  );

  // Also persist any batch cash drawer counts sent alongside POS actuals
  if (Array.isArray(params.cashEntries) && params.cashEntries.length > 0) {
    for (const ce of params.cashEntries) {
      const cid = String(ce.cashSourceId || '').trim();
      if (!cid) continue;
      const handedOverRial = Math.max(0, toRialInteger(ce.handedOverRial));
      const actualCountRial =
        ce.actualCountRial === null || ce.actualCountRial === undefined
          ? null
          : toRialInteger(ce.actualCountRial);
      const cNotes = String(ce.notes || '').trim().slice(0, 500);
      const exCash = await pool.query(
        `SELECT history_json FROM sepidar_daily_cash_entries
         WHERE branch_id = $1 AND cash_source_id = $2 AND entry_date = $3 LIMIT 1`,
        [params.branchId, cid, normalizedDate]
      );
      const prevCashHist: SepidarDailyCashEntryHistoryItem[] = Array.isArray(exCash.rows[0]?.history_json)
        ? exCash.rows[0].history_json
        : [];
      const nextCashHist: SepidarDailyCashEntryHistoryItem[] = [
        {
          handedOverRial,
          actualCountRial,
          notes: cNotes,
          updatedBy: params.actor.username,
          updatedByName: actorName,
          updatedAt: nowIso,
        },
        ...prevCashHist,
      ].slice(0, 50);

      await pool.query(
        `INSERT INTO sepidar_daily_cash_entries
          (branch_id, cash_source_id, entry_date, handed_over_rial, actual_count_rial, notes, updated_by, updated_by_name, updated_at, history_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9::jsonb)
         ON CONFLICT (branch_id, cash_source_id, entry_date) DO UPDATE SET
          handed_over_rial = EXCLUDED.handed_over_rial,
          actual_count_rial = EXCLUDED.actual_count_rial,
          notes = EXCLUDED.notes,
          updated_by = EXCLUDED.updated_by,
          updated_by_name = EXCLUDED.updated_by_name,
          updated_at = NOW(),
          history_json = EXCLUDED.history_json`,
        [
          params.branchId,
          cid,
          normalizedDate,
          handedOverRial,
          actualCountRial,
          cNotes,
          params.actor.username,
          actorName,
          JSON.stringify(nextCashHist),
        ]
      );
    }
  }

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'daily_reconciliation_saved',
    entityType: 'pos',
    targetId: normalizedDate,
    details: {
      entryDate: normalizedDate,
      posCount: Object.keys(sanitizedPosActuals).length,
      bankActualRial,
      cashCount: params.cashEntries?.length || 0,
      notes,
    },
    ipAddress: params.ipAddress,
  });

  return getSepidarDailyDashboard({
    branchId: params.branchId,
    date: normalizedDate,
    cashId: params.filterCashId,
  });
}

export async function setSepidarDailyReconciliationLock(params: {
  branchId: string;
  entryDate: string;
  locked: boolean;
  lockNotes?: string;
  filterCashId?: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<SepidarDailyDashboardReport> {
  const pool = await getBranchSepidarPool(params.branchId);
  const normalizedDate = normalizeSyncStartDate(params.entryDate);
  if (!normalizedDate) {
    throw new Error('تاریخ قفل/بازگشایی مغایرت روزانه نامعتبر است.');
  }
  const actorName = String(params.actor.fullName || params.actor.username || '').trim();
  const lockNotes = String(params.lockNotes || '').trim().slice(0, 400);

  await pool.query(
    `INSERT INTO sepidar_daily_reconciliations
      (branch_id, entry_date, is_locked, locked_by, locked_by_name, locked_at, lock_notes, updated_by, updated_by_name, updated_at)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $3 THEN NOW() ELSE NULL END, $6, $4, $5, NOW())
     ON CONFLICT (branch_id, entry_date) DO UPDATE SET
      is_locked = EXCLUDED.is_locked,
      locked_by = CASE WHEN EXCLUDED.is_locked THEN EXCLUDED.locked_by ELSE NULL END,
      locked_by_name = CASE WHEN EXCLUDED.is_locked THEN EXCLUDED.locked_by_name ELSE NULL END,
      locked_at = CASE WHEN EXCLUDED.is_locked THEN NOW() ELSE NULL END,
      lock_notes = CASE WHEN EXCLUDED.is_locked THEN EXCLUDED.lock_notes ELSE '' END,
      updated_at = NOW()`,
    [params.branchId, normalizedDate, params.locked, params.actor.username, actorName, lockNotes]
  );

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: params.locked ? 'daily_reconciliation_locked' : 'daily_reconciliation_unlocked',
    entityType: 'pos',
    targetId: normalizedDate,
    details: { entryDate: normalizedDate, locked: params.locked, lockNotes },
    ipAddress: params.ipAddress,
  });

  return getSepidarDailyDashboard({
    branchId: params.branchId,
    date: normalizedDate,
    cashId: params.filterCashId,
  });
}

// ---------------------------------------------------------------------------
// Document Hydration (Customer Name + Invoice Line Item Names) & Customer Statement
// ---------------------------------------------------------------------------

function extractPartyMasterInfo(
  sourceId: string,
  payload: Record<string, any> | null | undefined
): { name: string; code: string | null; phone: string | null } {
  const p = payload && typeof payload === 'object' ? payload : {};
  const fullName = [p.Title, p.Name || p.FirstName, p.LastName]
    .filter((x) => x !== undefined && x !== null && String(x).trim() !== '')
    .map((x) => String(x).trim())
    .join(' ')
    .trim();
  const code = p.Code !== undefined && p.Code !== null && String(p.Code).trim() !== '' ? String(p.Code).trim() : null;
  const firstPhone =
    Array.isArray(p.Phones) && p.Phones.length > 0
      ? String(p.Phones[0]?.Phone || p.Phones[0]?.PhoneNumber || '').trim() || null
      : null;
  return {
    name: fullName || `طرف‌حساب #${sourceId}`,
    code,
    phone: firstPhone,
  };
}

function extractItemMasterInfo(
  sourceId: string,
  payload: Record<string, any> | null | undefined
): { title: string; code: string | null } {
  const p = payload && typeof payload === 'object' ? payload : {};
  const analyzed = analyzeSepidarItemPayload(p);
  const title = String(analyzed.cleanTitle || p.Title || p.ShortTitle || p.ReceiptTitle || '').trim();
  const code =
    p.Code !== undefined && p.Code !== null && String(p.Code).trim() !== ''
      ? String(p.Code).trim()
      : analyzed.code || null;
  return {
    title: title || (code ? `کالا کد ${code}` : `کالا #${sourceId}`),
    code,
  };
}

async function hydrateSepidarDocumentRecords(
  pool: Pool,
  branchId: string,
  records: SepidarStagingRecord[]
): Promise<void> {
  const docRecords = records.filter((r) => r.entityGroup === 'document');
  if (docRecords.length === 0) return;

  const partyRefs = new Set<string>();
  const itemRefs = new Set<string>();

  for (const rec of docRecords) {
    const p = rec.payload && typeof rec.payload === 'object' ? rec.payload : {};
    if (p.PartyRef !== undefined && p.PartyRef !== null && String(p.PartyRef).trim() !== '') {
      partyRefs.add(String(p.PartyRef).trim());
    }
    if (p.DebitPartyRef !== undefined && p.DebitPartyRef !== null && String(p.DebitPartyRef).trim() !== '') {
      partyRefs.add(String(p.DebitPartyRef).trim());
    }
    if (p.CreditPartyRef !== undefined && p.CreditPartyRef !== null && String(p.CreditPartyRef).trim() !== '') {
      partyRefs.add(String(p.CreditPartyRef).trim());
    }
    const itemArrays = [p.Items, p.SaleInvoiceItems, p.PurchaseInvoiceItems];
    for (const arr of itemArrays) {
      if (!Array.isArray(arr)) continue;
      for (const it of arr) {
        if (!it || typeof it !== 'object') continue;
        if (it.ItemRef !== undefined && it.ItemRef !== null && String(it.ItemRef).trim() !== '') {
          itemRefs.add(String(it.ItemRef).trim());
        }
      }
    }
  }

  const partyIds = Array.from(partyRefs);
  const itemIds = Array.from(itemRefs);

  const [partyRes, itemRes] = await Promise.all([
    partyIds.length > 0
      ? pool.query(
          `SELECT source_id, payload_json
           FROM sepidar_staging_records
           WHERE branch_id = $1 AND entity_type = 'party' AND source_id = ANY($2::text[])`,
          [branchId, partyIds]
        )
      : Promise.resolve({ rows: [] as any[] }),
    itemIds.length > 0
      ? pool.query(
          `SELECT source_id, payload_json
           FROM sepidar_staging_records
           WHERE branch_id = $1 AND entity_type = 'item' AND source_id = ANY($2::text[])`,
          [branchId, itemIds]
        )
      : Promise.resolve({ rows: [] as any[] }),
  ]);

  const partyLookup = new Map<string, { name: string; phone: string | null }>();
  for (const row of partyRes.rows) {
    const sid = String(row.source_id);
    const info = extractPartyMasterInfo(sid, row.payload_json);
    partyLookup.set(sid, { name: info.name, phone: info.phone });
  }

  const itemLookup = new Map<string, { title: string; code: string | null }>();
  for (const row of itemRes.rows) {
    const sid = String(row.source_id);
    itemLookup.set(sid, extractItemMasterInfo(sid, row.payload_json));
  }

  const hydrateLineArray = (arr: unknown): any[] | undefined => {
    if (!Array.isArray(arr)) return undefined;
    return arr.map((it) => {
      if (!it || typeof it !== 'object') return it;
      const ref = it.ItemRef !== undefined && it.ItemRef !== null ? String(it.ItemRef).trim() : '';
      const master = ref ? itemLookup.get(ref) : undefined;
      if (!master) return it;
      return {
        ...it,
        ItemTitle: it.ItemTitle || it.Title || master.title,
        ItemCode: it.ItemCode || it.Code || master.code || undefined,
      };
    });
  };

  for (const rec of docRecords) {
    const p = rec.payload && typeof rec.payload === 'object' ? rec.payload : {};
    const nextPayload: Record<string, any> = { ...p };
    let payloadChanged = false;

    if (rec.entityType === 'offsetting') {
      const debitId = normalizeSepidarRefId(p.DebitPartyRef);
      const creditId = normalizeSepidarRefId(p.CreditPartyRef);
      const debitName =
        (debitId ? partyLookup.get(debitId)?.name : undefined) || (debitId ? `طرف‌حساب #${debitId}` : '—');
      const creditName =
        (creditId ? partyLookup.get(creditId)?.name : undefined) || (creditId ? `طرف‌حساب #${creditId}` : '—');
      rec.resolvedPartySourceId = debitId || creditId || null;
      rec.resolvedPartyName = `بد: ${debitName} ⇄ بس: ${creditName}`;
      rec.resolvedPartyPhone = null;
      nextPayload.DebitPartyName = debitName;
      nextPayload.CreditPartyName = creditName;
      payloadChanged = true;
    } else {
      const resolvedParty = resolvePartyDisplay(p, partyLookup);
      rec.resolvedPartySourceId = resolvedParty.partySourceId;
      rec.resolvedPartyName = resolvedParty.partyName;
      rec.resolvedPartyPhone = resolvedParty.partyPhone;
    }

    if (Array.isArray(p.Items)) {
      nextPayload.Items = hydrateLineArray(p.Items);
      payloadChanged = true;
    }
    if (Array.isArray(p.SaleInvoiceItems)) {
      nextPayload.SaleInvoiceItems = hydrateLineArray(p.SaleInvoiceItems);
      payloadChanged = true;
    }
    if (Array.isArray(p.PurchaseInvoiceItems)) {
      nextPayload.PurchaseInvoiceItems = hydrateLineArray(p.PurchaseInvoiceItems);
      payloadChanged = true;
    }
    if (payloadChanged) {
      rec.payload = nextPayload;
    }
  }
}

export async function listSepidarCustomers(
  branchId: string,
  search?: string
): Promise<SepidarCustomerOption[]> {
  const pool = await getBranchSepidarPool(branchId);

  const [partyRes, docAggRes, offsettingAggRes] = await Promise.all([
    pool.query(
      `SELECT source_id, payload_json
       FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_type = 'party'`,
      [branchId]
    ),
    pool.query(
      `SELECT
         TRIM(COALESCE(payload_json->>'PartyRef', '')) AS party_ref,
         TRIM(COALESCE(NULLIF(TRIM(payload_json->>'PartyRealName'), ''), NULLIF(TRIM(payload_json->>'OtherPartyName'), ''), '')) AS party_real_name,
         MAX(NULLIF(TRIM(COALESCE(payload_json->>'PartyPhone', '')), '')) AS party_phone,
         COUNT(*)::int AS doc_count,
         COUNT(*) FILTER (WHERE entity_type = 'sale_invoice')::int AS sales_count,
         COUNT(*) FILTER (WHERE entity_type = 'purchase_invoice')::int AS purchase_count,
         COUNT(*) FILTER (WHERE entity_type = 'receipt')::int AS receipt_count,
         COUNT(*) FILTER (WHERE entity_type = 'payment')::int AS payment_count,
         MAX(LEFT(COALESCE(doc_date, ''), 10)) AS last_doc_date,
         MAX(COALESCE(jalali_date, '')) AS last_jalali_date
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_type IN ('sale_invoice', 'purchase_invoice', 'receipt', 'payment')
       GROUP BY 1, 2`,
      [branchId]
    ),
    pool.query(
      `SELECT
         party_ref,
         COUNT(*)::int AS offsetting_count,
         MAX(doc_day) AS last_doc_date,
         MAX(jdate) AS last_jalali_date
       FROM (
         SELECT TRIM(COALESCE(payload_json->>'DebitPartyRef', '')) AS party_ref,
                LEFT(COALESCE(doc_date, ''), 10) AS doc_day,
                COALESCE(jalali_date, '') AS jdate
         FROM sepidar_staging_records
         WHERE branch_id = $1
           AND entity_type = 'offsetting'
           AND TRIM(COALESCE(payload_json->>'DebitPartyRef', '')) NOT IN ('', '0')
         UNION ALL
         SELECT TRIM(COALESCE(payload_json->>'CreditPartyRef', '')) AS party_ref,
                LEFT(COALESCE(doc_date, ''), 10) AS doc_day,
                COALESCE(jalali_date, '') AS jdate
         FROM sepidar_staging_records
         WHERE branch_id = $1
           AND entity_type = 'offsetting'
           AND TRIM(COALESCE(payload_json->>'CreditPartyRef', '')) NOT IN ('', '0')
       ) off_legs
       GROUP BY party_ref`,
      [branchId]
    ),
  ]);

  const map = new Map<string, SepidarCustomerOption>();

  for (const row of partyRes.rows) {
    const sid = String(row.source_id).trim();
    const info = extractPartyMasterInfo(sid, row.payload_json);
    const key = `id:${sid}`;
    map.set(key, {
      key,
      partySourceId: sid,
      partyCode: info.code,
      name: info.name,
      phone: info.phone,
      docCount: 0,
      salesCount: 0,
      purchaseCount: 0,
      receiptCount: 0,
      paymentCount: 0,
      offsettingCount: 0,
      lastDocDate: null,
      lastJalaliDate: null,
    });
  }

  for (const row of docAggRes.rows) {
    const ref = String(row.party_ref || '').trim();
    const realName = String(row.party_real_name || '').trim();
    const docPhone = row.party_phone ? String(row.party_phone).trim() : null;
    const docCount = Number(row.doc_count || 0);
    const salesCount = Number(row.sales_count || 0);
    const purchaseCount = Number(row.purchase_count || 0);
    const receiptCount = Number(row.receipt_count || 0);
    const paymentCount = Number(row.payment_count || 0);
    const lastDocDate = row.last_doc_date ? String(row.last_doc_date).trim() || null : null;
    const lastJalaliDate = row.last_jalali_date ? String(row.last_jalali_date).trim() || null : null;

    if (!ref && !realName) continue;

    const key = ref ? `id:${ref}` : `name:${normalizeSepidarSearchText(realName) || realName.toLowerCase()}`;
    const existing = map.get(key);
    if (existing) {
      existing.docCount += docCount;
      existing.salesCount += salesCount;
      existing.purchaseCount += purchaseCount;
      existing.receiptCount += receiptCount;
      existing.paymentCount += paymentCount;
      if (!existing.phone && docPhone) existing.phone = docPhone;
      if (lastDocDate && (!existing.lastDocDate || lastDocDate > existing.lastDocDate)) {
        existing.lastDocDate = lastDocDate;
        existing.lastJalaliDate = lastJalaliDate || extractJalaliDateInfo(lastDocDate).jalaliDate || existing.lastJalaliDate;
      }
    } else {
      map.set(key, {
        key,
        partySourceId: ref || null,
        partyCode: null,
        name: realName || (ref ? `طرف‌حساب #${ref}` : 'مشتری متفرقه'),
        phone: docPhone,
        docCount,
        salesCount,
        purchaseCount,
        receiptCount,
        paymentCount,
        offsettingCount: 0,
        lastDocDate,
        lastJalaliDate: lastJalaliDate || (lastDocDate ? extractJalaliDateInfo(lastDocDate).jalaliDate : null),
      });
    }
  }

  for (const row of offsettingAggRes.rows) {
    const ref = String(row.party_ref || '').trim();
    if (!ref) continue;
    const offsettingCount = Number(row.offsetting_count || 0);
    const lastDocDate = row.last_doc_date ? String(row.last_doc_date).trim() || null : null;
    const lastJalaliDate = row.last_jalali_date ? String(row.last_jalali_date).trim() || null : null;
    const key = `id:${ref}`;
    const existing = map.get(key);
    if (existing) {
      existing.docCount += offsettingCount;
      existing.offsettingCount = (existing.offsettingCount || 0) + offsettingCount;
      if (lastDocDate && (!existing.lastDocDate || lastDocDate > existing.lastDocDate)) {
        existing.lastDocDate = lastDocDate;
        existing.lastJalaliDate = lastJalaliDate || extractJalaliDateInfo(lastDocDate).jalaliDate || existing.lastJalaliDate;
      }
    } else {
      map.set(key, {
        key,
        partySourceId: ref,
        partyCode: null,
        name: `طرف‌حساب #${ref}`,
        phone: null,
        docCount: offsettingCount,
        salesCount: 0,
        purchaseCount: 0,
        receiptCount: 0,
        paymentCount: 0,
        offsettingCount,
        lastDocDate,
        lastJalaliDate: lastJalaliDate || (lastDocDate ? extractJalaliDateInfo(lastDocDate).jalaliDate : null),
      });
    }
  }

  let items = Array.from(map.values());

  if (search && search.trim()) {
    const norm = normalizeSepidarSearchText(search.trim());
    items = items.filter((c) => {
      const hay = normalizeSepidarSearchText(
        [c.name, c.partyCode || '', c.partySourceId || '', c.phone || ''].join(' ')
      );
      return hay.includes(norm);
    });
  }

  items.sort((a, b) => {
    if ((b.docCount > 0 ? 1 : 0) !== (a.docCount > 0 ? 1 : 0)) {
      return (b.docCount > 0 ? 1 : 0) - (a.docCount > 0 ? 1 : 0);
    }
    if (b.docCount !== a.docCount) return b.docCount - a.docCount;
    if ((b.lastDocDate || '') !== (a.lastDocDate || '')) {
      return (b.lastDocDate || '').localeCompare(a.lastDocDate || '');
    }
    return a.name.localeCompare(b.name, 'fa');
  });

  return items;
}

const SEPIDAR_GENERIC_WALKIN_NAMES = new Set([
  'مشتری',
  'نقدی',
  'متفرقه',
  'عمومی',
  'مشتری حضوری',
  'مشتری عمومی',
  'مشتری متفرقه',
  'مشتری نقدی',
  'مشتری حضوری / بدون طرف حساب',
]);

function normalizeSepidarRefId(val: unknown): string {
  if (val === undefined || val === null) return '';
  const s = String(val).trim();
  if (!s || s === '0' || s.toLowerCase() === 'null' || s.toLowerCase() === 'undefined') {
    return '';
  }
  return s;
}

function isSpecificSepidarPartyName(name: string): boolean {
  const n = normalizeSepidarSearchText(name);
  if (!n || n.length < 2) return false;
  if (name.startsWith('طرف‌حساب #') || name.startsWith('طرف حساب #')) return false;
  return !SEPIDAR_GENERIC_WALKIN_NAMES.has(n);
}

interface SepidarPartyResolutionContext {
  partyInfoById: Map<string, { name: string; code: string | null; phone: string | null }>;
  specificNameToPartyId: Map<string, string>;
  dlRefToPartyId: Map<string, string>;
  saleInvToParty: Map<string, string>;
  purchaseInvToParty: Map<string, string>;
  receiptToParty: Map<string, string>;
}

function buildSepidarPartyResolutionContext(
  partyRows: Array<{ source_id: any; payload_json: any }>,
  docPartyLinkRows: Array<{ entity_type: any; source_id: any; party_ref: any }>
): SepidarPartyResolutionContext {
  const partyInfoById = new Map<string, { name: string; code: string | null; phone: string | null }>();
  const specificNameToPartyId = new Map<string, string>();
  const ambiguousPartyNames = new Set<string>();
  const dlRefToPartyId = new Map<string, string>();
  const ambiguousDlRefs = new Set<string>();

  for (const row of partyRows) {
    const sid = normalizeSepidarRefId(row.source_id);
    if (!sid) continue;
    const p = row.payload_json && typeof row.payload_json === 'object' ? row.payload_json : {};
    const info = extractPartyMasterInfo(sid, p);
    partyInfoById.set(sid, info);

    if (isSpecificSepidarPartyName(info.name)) {
      const normName = normalizeSepidarSearchText(info.name);
      if (specificNameToPartyId.has(normName) && specificNameToPartyId.get(normName) !== sid) {
        ambiguousPartyNames.add(normName);
      } else {
        specificNameToPartyId.set(normName, sid);
      }
    }

    const dlRef = normalizeSepidarRefId(p.DLRef);
    if (dlRef) {
      if (dlRefToPartyId.has(dlRef) && dlRefToPartyId.get(dlRef) !== sid) {
        ambiguousDlRefs.add(dlRef);
      } else {
        dlRefToPartyId.set(dlRef, sid);
      }
    }
  }
  for (const amb of ambiguousPartyNames) specificNameToPartyId.delete(amb);
  for (const amb of ambiguousDlRefs) dlRefToPartyId.delete(amb);

  const saleInvToParty = new Map<string, string>();
  const purchaseInvToParty = new Map<string, string>();
  const receiptToParty = new Map<string, string>();
  for (const r of docPartyLinkRows) {
    const sid = normalizeSepidarRefId(r.source_id);
    const pref = normalizeSepidarRefId(r.party_ref);
    if (!sid || !pref) continue;
    if (r.entity_type === 'sale_invoice') saleInvToParty.set(sid, pref);
    else if (r.entity_type === 'purchase_invoice') purchaseInvToParty.set(sid, pref);
    else if (r.entity_type === 'receipt') receiptToParty.set(sid, pref);
  }

  return {
    partyInfoById,
    specificNameToPartyId,
    dlRefToPartyId,
    saleInvToParty,
    purchaseInvToParty,
    receiptToParty,
  };
}

/**
 * Deterministic 5-tier party attribution for Sepidar receipts & payments when PartyRef is blank/0.
 * Shared verbatim by getSepidarCustomerStatement and getSepidarAccountReview for 100% Rial parity.
 */
function resolveSepidarDocumentPartyRef(
  entityType: 'sale_invoice' | 'purchase_invoice' | 'receipt' | 'payment',
  payload: Record<string, any>,
  ctx: SepidarPartyResolutionContext
): string {
  // Tier 0: Explicit valid PartyRef is always authoritative (never override with another customer)
  const explicitPartyRef = normalizeSepidarRefId(payload?.PartyRef);
  if (explicitPartyRef) return explicitPartyRef;

  // Tier 1: Unique DLRef match against POS.Party.DLRef
  const dlRef = normalizeSepidarRefId(payload?.DLRef);
  if (dlRef && ctx.dlRefToPartyId.has(dlRef)) {
    return ctx.dlRefToPartyId.get(dlRef)!;
  }

  if (entityType !== 'receipt' && entityType !== 'payment') {
    return '';
  }

  const settlements: any[] = Array.isArray(payload?.Settlements) ? payload.Settlements : [];

  // Tier 2: Explicit PartyRef carried on POS.PartySettlement header or settlement items
  for (const s of settlements) {
    if (!s || typeof s !== 'object') continue;
    const sParty = normalizeSepidarRefId(s.PartyRef);
    if (sParty) return sParty;
    const items = Array.isArray(s.Items) ? s.Items : [];
    for (const si of items) {
      if (!si || typeof si !== 'object') continue;
      const siParty = normalizeSepidarRefId(si.PartyRef);
      if (siParty) return siParty;
    }
  }

  // Tier 3: Direct header invoice / transmit-receipt references
  const headerSaleRef = normalizeSepidarRefId(payload?.SaleInvoiceRef);
  if (headerSaleRef && ctx.saleInvToParty.has(headerSaleRef)) {
    return ctx.saleInvToParty.get(headerSaleRef)!;
  }
  const headerPurchaseRef = normalizeSepidarRefId(payload?.PurchaseInvoiceRef);
  if (headerPurchaseRef && ctx.purchaseInvToParty.has(headerPurchaseRef)) {
    return ctx.purchaseInvToParty.get(headerPurchaseRef)!;
  }
  if (entityType === 'payment') {
    const transmitRef = normalizeSepidarRefId(payload?.TransmitReceiptRef);
    if (transmitRef && ctx.receiptToParty.has(transmitRef)) {
      return ctx.receiptToParty.get(transmitRef)!;
    }
  }

  // Tier 4: Bidirectional Settlements & SettlementItems invoice/voucher references
  const primaryLookup = entityType === 'receipt' ? ctx.saleInvToParty : ctx.purchaseInvToParty;
  const secondaryLookup = entityType === 'receipt' ? ctx.purchaseInvToParty : ctx.saleInvToParty;

  const resolveFromSettlementObj = (obj: Record<string, any>): string => {
    const sRef = normalizeSepidarRefId(obj.SaleInvoiceRef);
    if (sRef && ctx.saleInvToParty.has(sRef)) return ctx.saleInvToParty.get(sRef)!;

    const pRef = normalizeSepidarRefId(obj.PurchaseInvoiceRef);
    if (pRef && ctx.purchaseInvToParty.has(pRef)) return ctx.purchaseInvToParty.get(pRef)!;

    const vRef = normalizeSepidarRefId(obj.VoucherRef);
    if (vRef) {
      if (primaryLookup.has(vRef)) return primaryLookup.get(vRef)!;
      // Cross-direction voucher match (e.g., refund payment on sale return or receipt on purchase return)
      // only when unambiguous in secondary lookup
      if (secondaryLookup.has(vRef)) return secondaryLookup.get(vRef)!;
    }
    return '';
  };

  for (const s of settlements) {
    if (!s || typeof s !== 'object') continue;
    const directHit = resolveFromSettlementObj(s);
    if (directHit) return directHit;
    const items = Array.isArray(s.Items) ? s.Items : [];
    for (const si of items) {
      if (!si || typeof si !== 'object') continue;
      const itemHit = resolveFromSettlementObj(si);
      if (itemHit) return itemHit;
    }
  }

  // Tier 5: Normalized Persian name fallback (only for specific non-generic customer names)
  const rawRealName = String(payload?.PartyRealName || payload?.OtherPartyName || '').trim();
  if (rawRealName && isSpecificSepidarPartyName(rawRealName)) {
    const matched = ctx.specificNameToPartyId.get(normalizeSepidarSearchText(rawRealName));
    if (matched) return matched;
  }

  return '';
}

function computeSepidarStatementDocAmount(
  entityType: 'sale_invoice' | 'purchase_invoice' | 'receipt' | 'payment',
  payload: Record<string, any>,
  netAmountRial: unknown,
  totalAmountRial: unknown
): { amount: number; treasuryBreakdown: ReturnType<typeof extractReceiptChannelBreakdown> | null } {
  if (entityType === 'sale_invoice' || entityType === 'purchase_invoice') {
    const invCandidates = [payload.TotalNetPrice, netAmountRial, payload.TotalPrice, totalAmountRial]
      .map((v) => Math.abs(toRialInteger(v)))
      .filter((v) => v > 0);
    return { amount: invCandidates[0] || 0, treasuryBreakdown: null };
  }
  const treasuryBreakdown = extractReceiptChannelBreakdown(payload);
  const chequeItems: any[] = Array.isArray(payload.ChequeItems) ? payload.ChequeItems : [];
  const draftItems: any[] = Array.isArray(payload.DraftItems) ? payload.DraftItems : [];
  const chequeSum =
    chequeItems.length > 0
      ? chequeItems.reduce((acc, it) => acc + Math.abs(toRialInteger(it?.Amount)), 0)
      : Math.abs(toRialInteger(payload.ChequeAmount));
  const draftItemsSum =
    draftItems.length > 0 && toRialInteger(payload.DraftAmount) === 0
      ? draftItems.reduce((acc, it) => acc + Math.abs(toRialInteger(it?.Amount)), 0)
      : 0;
  const partsSum =
    treasuryBreakdown.cashRial +
    treasuryBreakdown.posCardRial +
    treasuryBreakdown.bankTransferRial +
    treasuryBreakdown.otherIdentifiedRial +
    chequeSum +
    draftItemsSum;
  const headerCandidates = [payload.Total, payload.Amount, netAmountRial, totalAmountRial]
    .map((v) => Math.abs(toRialInteger(v)))
    .filter((v) => v > 0);
  const headerAmt = headerCandidates[0] || 0;
  return { amount: Math.max(headerAmt, partsSum), treasuryBreakdown };
}

export async function getSepidarCustomerStatement(params: {
  branchId: string;
  partySourceId?: string;
  partyName?: string;
  dateFrom?: string;
  dateTo?: string;
  jalaliDate?: string;
  includeCancelled?: boolean;
}): Promise<SepidarCustomerStatementReport> {
  const pool = await getBranchSepidarPool(params.branchId);
  const branch = await resolveBranchRecord(params.branchId);

  let partySourceId = normalizeSepidarRefId(params.partySourceId) || null;
  let partyName = String(params.partyName || '').trim();
  const includeCancelled = Boolean(params.includeCancelled);

  if (!partySourceId && !partyName) {
    throw new Error('انتخاب مشتری (شناسه طرف‌حساب یا نام مشتری) الزامی است.');
  }

  const bounds = resolveDateFilterBounds({
    jalaliDate: params.jalaliDate,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
  });

  // Load party master, status mappings, and branch-wide invoice/receipt party links
  // so 5-tier receipt/payment resolution matches getSepidarAccountReview 100%.
  const [partyRes, statusRes, docLinkRes] = await Promise.all([
    pool.query(
      `SELECT source_id, payload_json
       FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_type = 'party'`,
      [params.branchId]
    ),
    pool.query(
      `SELECT code_group, raw_code, mapped_meaning, is_confirmed
       FROM sepidar_status_mappings
       WHERE branch_id = $1`,
      [params.branchId]
    ),
    pool.query(
      `SELECT entity_type, source_id, TRIM(COALESCE(payload_json->>'PartyRef', '')) AS party_ref
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_type IN ('sale_invoice', 'purchase_invoice', 'receipt')
         AND TRIM(COALESCE(payload_json->>'PartyRef', '')) NOT IN ('', '0')`,
      [params.branchId]
    ),
  ]);

  const resolutionCtx = buildSepidarPartyResolutionContext(partyRes.rows, docLinkRes.rows);

  let partyCode: string | null = null;
  let partyPhone: string | null = null;

  if (partySourceId) {
    const info = resolutionCtx.partyInfoById.get(partySourceId);
    if (info) {
      partyName = info.name;
      partyCode = info.code;
      partyPhone = info.phone;
    } else if (!partyName) {
      partyName = `طرف‌حساب #${partySourceId}`;
    }
  } else {
    const normTarget = normalizeSepidarSearchText(partyName);
    const matchedMasterId = resolutionCtx.specificNameToPartyId.get(normTarget);
    if (matchedMasterId) {
      const info = resolutionCtx.partyInfoById.get(matchedMasterId);
      partySourceId = matchedMasterId;
      if (info) {
        partyName = info.name;
        partyCode = info.code;
        partyPhone = info.phone;
      }
    }
  }

  const statusMap = new Map<string, SepidarMappedStatusMeaning>();
  for (const r of statusRes.rows) {
    statusMap.set(`${r.code_group}:${r.raw_code}`, (r.mapped_meaning || 'unmapped') as SepidarMappedStatusMeaning);
  }

  // Build date filter SQL fragment
  const dateConds: string[] = [];
  const dateVals: any[] = [];
  if (bounds.fromIso && bounds.toIso) {
    dateConds.push(`LEFT(COALESCE(doc_date, ''), 10) >= $DATE1 AND LEFT(COALESCE(doc_date, ''), 10) <= $DATE2`);
    dateVals.push(bounds.fromIso, bounds.toIso);
  } else if (bounds.fromIso) {
    dateConds.push(`LEFT(COALESCE(doc_date, ''), 10) >= $DATE1`);
    dateVals.push(bounds.fromIso);
  } else if (bounds.toIso) {
    dateConds.push(`LEFT(COALESCE(doc_date, ''), 10) <= $DATE1`);
    dateVals.push(bounds.toIso);
  }

  const buildDateFilter = (startIdx: number): { sql: string; vals: any[] } => {
    if (dateConds.length === 0) return { sql: '', vals: [] };
    let sql = dateConds[0].replace('$DATE1', `$${startIdx}`);
    if (dateVals.length === 2) {
      sql = sql.replace('$DATE2', `$${startIdx + 1}`);
    }
    return { sql: ` AND ${sql}`, vals: [...dateVals] };
  };

  const recordMap = new Map<string, SepidarStagingRecord>();

  if (partySourceId) {
    // Query 1: All direct documents with explicit PartyRef = partySourceId
    const df1 = buildDateFilter(3);
    // Query 2: All branch documents in the date window whose PartyRef is blank/0
    // (evaluated in memory via the exact 5-tier resolver so DLRef, Settlement PartyRef,
    // bidirectional invoices, TransmitReceiptRef, and Persian name normalization all work identically!)
    const df2 = buildDateFilter(2);

    const [directRes, unrefRes, offsettingRes] = await Promise.all([
      pool.query(
        `SELECT *
         FROM sepidar_staging_records
         WHERE branch_id = $1
           AND entity_type IN ('sale_invoice', 'purchase_invoice', 'receipt', 'payment')
           AND TRIM(COALESCE(payload_json->>'PartyRef', '')) = $2${df1.sql}
         ORDER BY COALESCE(doc_date, '') ASC, source_id ASC`,
        [params.branchId, partySourceId, ...df1.vals]
      ),
      pool.query(
        `SELECT *
         FROM sepidar_staging_records
         WHERE branch_id = $1
           AND entity_type IN ('sale_invoice', 'purchase_invoice', 'receipt', 'payment')
           AND TRIM(COALESCE(payload_json->>'PartyRef', '')) IN ('', '0')${df2.sql}
         ORDER BY COALESCE(doc_date, '') ASC, source_id ASC`,
        [params.branchId, ...df2.vals]
      ),
      pool.query(
        `SELECT *
         FROM sepidar_staging_records
         WHERE branch_id = $1
           AND entity_type = 'offsetting'
           AND (
             TRIM(COALESCE(payload_json->>'DebitPartyRef', '')) = $2
             OR TRIM(COALESCE(payload_json->>'CreditPartyRef', '')) = $2
           )${df1.sql}
         ORDER BY COALESCE(doc_date, '') ASC, source_id ASC`,
        [params.branchId, partySourceId, ...df1.vals]
      ),
    ]);

    for (const row of directRes.rows) {
      const mapped = mapStagingRow(row);
      recordMap.set(mapped.id, mapped);
    }

    for (const row of offsettingRes.rows) {
      const mapped = mapStagingRow(row);
      recordMap.set(mapped.id, mapped);
    }

    // Two-pass over blank/0 PartyRef docs: first resolve receipts so TransmitReceiptRef on payments can see them too
    const unrefMapped = unrefRes.rows.map((r) => mapStagingRow(r));
    for (const rec of unrefMapped) {
      if (rec.entityType !== 'receipt') continue;
      const p = rec.payload && typeof rec.payload === 'object' ? rec.payload : {};
      const resolved = resolveSepidarDocumentPartyRef('receipt', p, resolutionCtx);
      if (resolved && rec.sourceId && !resolutionCtx.receiptToParty.has(String(rec.sourceId).trim())) {
        resolutionCtx.receiptToParty.set(String(rec.sourceId).trim(), resolved);
      }
      if (resolved === partySourceId && !recordMap.has(rec.id)) {
        recordMap.set(rec.id, rec);
      }
    }
    for (const rec of unrefMapped) {
      if (rec.entityType === 'receipt') continue;
      if (
        rec.entityType !== 'sale_invoice' &&
        rec.entityType !== 'purchase_invoice' &&
        rec.entityType !== 'payment'
      ) {
        continue;
      }
      const p = rec.payload && typeof rec.payload === 'object' ? rec.payload : {};
      const resolved = resolveSepidarDocumentPartyRef(rec.entityType, p, resolutionCtx);
      if (resolved === partySourceId && !recordMap.has(rec.id)) {
        recordMap.set(rec.id, rec);
      }
    }
  } else {
    // Name-only customer (no Party master ID): match blank/0 PartyRef documents by normalized Persian name
    const df = buildDateFilter(2);
    const unrefRes = await pool.query(
      `SELECT *
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_type IN ('sale_invoice', 'purchase_invoice', 'receipt', 'payment')
         AND TRIM(COALESCE(payload_json->>'PartyRef', '')) IN ('', '0')${df.sql}
       ORDER BY COALESCE(doc_date, '') ASC, source_id ASC`,
      [params.branchId, ...df.vals]
    );
    const targetNorm = normalizeSepidarSearchText(partyName) || partyName.toLowerCase();
    for (const row of unrefRes.rows) {
      const mapped = mapStagingRow(row);
      const et = mapped.entityType;
      if (et !== 'sale_invoice' && et !== 'purchase_invoice' && et !== 'receipt' && et !== 'payment') continue;
      const p = mapped.payload && typeof mapped.payload === 'object' ? mapped.payload : {};
      // Skip if this document resolves to an actual master PartyRef via DLRef / Settlements
      const resolvedId = resolveSepidarDocumentPartyRef(et, p, resolutionCtx);
      if (resolvedId) continue;
      const rawRealName = String(p.PartyRealName || p.OtherPartyName || '').trim();
      if (!rawRealName) continue;
      const docNorm = normalizeSepidarSearchText(rawRealName) || rawRealName.toLowerCase();
      if (docNorm === targetNorm) {
        recordMap.set(mapped.id, mapped);
      }
    }
  }

  // Final defensive isolation filter: reject any record whose explicit valid PartyRef belongs to another party
  const records = Array.from(recordMap.values()).filter((rec) => {
    const p = rec.payload && typeof rec.payload === 'object' ? rec.payload : {};
    if (rec.entityType === 'offsetting') {
      if (!partySourceId) return false;
      const debitRef = normalizeSepidarRefId(p.DebitPartyRef);
      const creditRef = normalizeSepidarRefId(p.CreditPartyRef);
      return debitRef === partySourceId || creditRef === partySourceId;
    }
    const recPartyRef = normalizeSepidarRefId(p.PartyRef);
    if (partySourceId) {
      return recPartyRef === '' || recPartyRef === partySourceId;
    }
    return recPartyRef === '';
  });

  await hydrateSepidarDocumentRecords(pool, params.branchId, records);

  // Pick up phone/name from first document if master didn't have one
  if (!partyPhone) {
    const withPhone = records.find((r) => r.resolvedPartyPhone);
    if (withPhone?.resolvedPartyPhone) partyPhone = withPhone.resolvedPartyPhone;
  }

  // Chronological sort (date ASC, then numeric docNumber ASC, then sourceId ASC)
  records.sort((a, b) => {
    const da = String(a.docDate || '').slice(0, 19);
    const db = String(b.docDate || '').slice(0, 19);
    if (da !== db) return da.localeCompare(db);
    const na = Number(a.docNumber || a.sourceId || 0);
    const nb = Number(b.docNumber || b.sourceId || 0);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return String(a.sourceId).localeCompare(String(b.sourceId));
  });

  const rows: SepidarCustomerStatementRow[] = [];
  let runningBalance = 0;
  let totalDebitRial = 0;
  let totalCreditRial = 0;
  let invoiceCount = 0;
  let returnCount = 0;
  let purchaseCount = 0;
  let purchaseReturnCount = 0;
  let receiptCount = 0;
  let paymentCount = 0;
  let offsettingCount = 0;
  let cancelledCount = 0;

  for (const rec of records) {
    const p = rec.payload && typeof rec.payload === 'object' ? rec.payload : {};

    if (rec.entityType === 'offsetting') {
      const amount = Math.abs(toRialInteger(p.Amount ?? rec.netAmountRial ?? rec.totalAmountRial));
      const debitPartyId = normalizeSepidarRefId(p.DebitPartyRef);
      const creditPartyId = normalizeSepidarRefId(p.CreditPartyRef);
      const debitPartyName =
        (debitPartyId ? resolutionCtx.partyInfoById.get(debitPartyId)?.name : undefined) ||
        (debitPartyId ? `طرف‌حساب #${debitPartyId}` : '—');
      const creditPartyName =
        (creditPartyId ? resolutionCtx.partyInfoById.get(creditPartyId)?.name : undefined) ||
        (creditPartyId ? `طرف‌حساب #${creditPartyId}` : '—');
      const rawDesc = String(p.Description || p.Descriptoin || '').trim();
      const matchesDebit = Boolean(partySourceId && debitPartyId === partySourceId);
      const matchesCredit = Boolean(partySourceId && creditPartyId === partySourceId);
      const emitLeg = (leg: 'debit' | 'credit', uniqueSuffix: string) => {
        const debitRial = leg === 'debit' ? amount : 0;
        const creditRial = leg === 'credit' ? amount : 0;
        totalDebitRial += debitRial;
        totalCreditRial += creditRial;
        runningBalance += debitRial - creditRial;
        offsettingCount++;
        const balanceSide: 'debit' | 'credit' | 'settled' =
          runningBalance > 0 ? 'debit' : runningBalance < 0 ? 'credit' : 'settled';
        const baseDesc =
          leg === 'debit'
            ? `تهاتر و انتقال مانده از حساب ${creditPartyName}`
            : `تهاتر و انتقال مانده به حساب ${debitPartyName}`;
        rows.push({
          id: uniqueSuffix ? `${rec.id}:${uniqueSuffix}` : rec.id,
          entityType: 'offsetting',
          entityLabelFa: leg === 'debit' ? 'تهاتر حساب (بدهکار)' : 'تهاتر حساب (بستانکار)',
          sourceId: rec.sourceId,
          docNumber: String(rec.docNumber || p.Number || rec.sourceId),
          docDate: rec.docDate || null,
          jalaliDate:
            rec.jalaliDate || (rec.docDate ? extractJalaliDateInfo(rec.docDate).jalaliDate : null),
          isReturn: false,
          isCancelled: false,
          mappedStatusMeaning: 'confirmed',
          rawStateCode: null,
          description: rawDesc ? `${baseDesc} — ${rawDesc}` : baseDesc,
          debitRial,
          creditRial,
          runningBalanceRial: runningBalance,
          balanceSide,
          paymentBreakdown: null,
          record: rec,
        });
      };
      if (matchesDebit) emitLeg('debit', matchesCredit ? 'debit' : '');
      if (matchesCredit) emitLeg('credit', matchesDebit ? 'credit' : '');
      continue;
    }

    if (
      rec.entityType !== 'sale_invoice' &&
      rec.entityType !== 'purchase_invoice' &&
      rec.entityType !== 'receipt' &&
      rec.entityType !== 'payment'
    ) {
      continue;
    }
    const stateGroup: SepidarStatusCodeGroup =
      rec.entityType === 'sale_invoice'
        ? 'sale_state'
        : rec.entityType === 'purchase_invoice'
        ? 'purchase_state'
        : rec.entityType === 'receipt'
        ? 'receipt_state'
        : 'payment_state';
    const rawState = rec.rawStateCode !== undefined && rec.rawStateCode !== null ? String(rec.rawStateCode) : null;
    const mappedMeaning: SepidarMappedStatusMeaning =
      (rawState !== null ? statusMap.get(`${stateGroup}:${rawState}`) : undefined) || 'confirmed';

    const isCancelled = mappedMeaning === 'cancelled' || mappedMeaning === 'ignored';
    const isReturn = Boolean(rec.isReturn || p.IsReturn || mappedMeaning === 'returned');

    if (isCancelled) {
      cancelledCount++;
      if (!includeCancelled) continue;
    }

    const { amount, treasuryBreakdown } = computeSepidarStatementDocAmount(
      rec.entityType,
      p,
      rec.netAmountRial,
      rec.totalAmountRial
    );

    let debitRial = 0;
    let creditRial = 0;
    let entityLabelFa = '';
    let description = '';
    let paymentBreakdown: SepidarCustomerStatementRow['paymentBreakdown'] = null;

    if (rec.entityType === 'sale_invoice') {
      entityLabelFa = isReturn ? 'برگشت از فروش' : 'فاکتور فروش';
      if (!isCancelled) {
        if (isReturn) {
          creditRial = amount;
          returnCount++;
        } else {
          debitRial = amount;
          invoiceCount++;
        }
      }
      const items: any[] = Array.isArray(p.Items)
        ? p.Items
        : Array.isArray(p.SaleInvoiceItems)
        ? p.SaleInvoiceItems
        : [];
      const previewNames = items
        .slice(0, 2)
        .map((it) => String(it?.ItemTitle || it?.Title || '').trim())
        .filter(Boolean);
      const parts: string[] = [];
      if (items.length > 0) {
        parts.push(
          previewNames.length > 0
            ? `${items.length.toLocaleString('fa-IR')} قلم (${previewNames.join('، ')}${items.length > 2 ? ' ...' : ''})`
            : `${items.length.toLocaleString('fa-IR')} قلم کالا`
        );
      }
      if (p.Description) parts.push(String(p.Description).trim());
      description = parts.join(' — ') || (isReturn ? 'سند برگشت از فروش سپیدار' : 'فاکتور فروش صندوق سپیدار');
    } else if (rec.entityType === 'purchase_invoice') {
      entityLabelFa = isReturn ? 'برگشت از خرید' : 'فاکتور خرید از طرف‌حساب';
      if (!isCancelled) {
        if (isReturn) {
          debitRial = amount;
          purchaseReturnCount++;
        } else {
          creditRial = amount;
          purchaseCount++;
        }
      }
      const items: any[] = Array.isArray(p.Items)
        ? p.Items
        : Array.isArray(p.PurchaseInvoiceItems)
        ? p.PurchaseInvoiceItems
        : [];
      const previewNames = items
        .slice(0, 2)
        .map((it) => String(it?.ItemTitle || it?.Title || '').trim())
        .filter(Boolean);
      const parts: string[] = [];
      if (items.length > 0) {
        parts.push(
          previewNames.length > 0
            ? `${items.length.toLocaleString('fa-IR')} قلم (${previewNames.join('، ')}${items.length > 2 ? ' ...' : ''})`
            : `${items.length.toLocaleString('fa-IR')} قلم کالا`
        );
      }
      if (p.Description) parts.push(String(p.Description).trim());
      description = parts.join(' — ') || (isReturn ? 'سند برگشت از خرید سپیدار' : 'فاکتور خرید از طرف‌حساب');
    } else if (rec.entityType === 'receipt') {
      entityLabelFa = 'سند دریافت از مشتری';
      if (!isCancelled) {
        creditRial = amount;
        receiptCount++;
      }
      const bd = treasuryBreakdown || extractReceiptChannelBreakdown(p);
      paymentBreakdown = {
        cashRial: bd.cashRial,
        posCardRial: bd.posCardRial,
        bankTransferRial: bd.bankTransferRial,
        otherRial: bd.otherIdentifiedRial,
      };
      const chParts: string[] = [];
      if (bd.cashRial > 0) chParts.push(`نقد: ${bd.cashRial.toLocaleString('fa-IR')}`);
      if (bd.posCardRial > 0) chParts.push(`کارت‌خوان: ${bd.posCardRial.toLocaleString('fa-IR')}`);
      if (bd.bankTransferRial > 0) chParts.push(`بانک/حواله: ${bd.bankTransferRial.toLocaleString('fa-IR')}`);
      if (bd.otherIdentifiedRial > 0) chParts.push(`سایر: ${bd.otherIdentifiedRial.toLocaleString('fa-IR')}`);
      if (p.Description) chParts.push(String(p.Description).trim());
      description = chParts.join(' | ') || 'دریافت وجه از مشتری';
    } else {
      entityLabelFa = 'سند پرداخت به مشتری';
      if (!isCancelled) {
        debitRial = amount;
        paymentCount++;
      }
      const bd = treasuryBreakdown || extractReceiptChannelBreakdown(p);
      paymentBreakdown = {
        cashRial: bd.cashRial,
        posCardRial: bd.posCardRial,
        bankTransferRial: bd.bankTransferRial,
        otherRial: bd.otherIdentifiedRial,
      };
      const chParts: string[] = [];
      if (bd.cashRial > 0) chParts.push(`نقد: ${bd.cashRial.toLocaleString('fa-IR')}`);
      if (bd.posCardRial > 0) chParts.push(`کارت‌خوان: ${bd.posCardRial.toLocaleString('fa-IR')}`);
      if (bd.bankTransferRial > 0) chParts.push(`بانک/حواله: ${bd.bankTransferRial.toLocaleString('fa-IR')}`);
      if (bd.otherIdentifiedRial > 0) chParts.push(`سایر: ${bd.otherIdentifiedRial.toLocaleString('fa-IR')}`);
      if (p.Description) chParts.push(String(p.Description).trim());
      description = chParts.join(' | ') || 'پرداخت / استرداد وجه به مشتری';
    }

    totalDebitRial += debitRial;
    totalCreditRial += creditRial;
    runningBalance += debitRial - creditRial;

    const balanceSide: 'debit' | 'credit' | 'settled' =
      runningBalance > 0 ? 'debit' : runningBalance < 0 ? 'credit' : 'settled';

    rows.push({
      id: rec.id,
      entityType: rec.entityType,
      entityLabelFa,
      sourceId: rec.sourceId,
      docNumber: String(rec.docNumber || p.Number || p.InvoiceNumber || rec.sourceId),
      docDate: rec.docDate || null,
      jalaliDate:
        rec.jalaliDate || (rec.docDate ? extractJalaliDateInfo(rec.docDate).jalaliDate : null),
      isReturn,
      isCancelled,
      mappedStatusMeaning: mappedMeaning,
      rawStateCode: rawState,
      description,
      debitRial,
      creditRial,
      runningBalanceRial: runningBalance,
      balanceSide,
      paymentBreakdown,
      record: rec,
    });
  }

  const finalBalanceSide: 'debit' | 'credit' | 'settled' =
    runningBalance > 0 ? 'debit' : runningBalance < 0 ? 'credit' : 'settled';

  return {
    branchId: branch.id,
    branchName: branch.name,
    customer: {
      partySourceId,
      partyCode,
      name: partyName,
      phone: partyPhone,
    },
    filters: {
      dateFrom: params.dateFrom?.trim() || null,
      dateTo: params.dateTo?.trim() || null,
      jalaliDate: params.jalaliDate?.trim() || null,
      includeCancelled,
    },
    summary: {
      totalDebitRial,
      totalCreditRial,
      closingBalanceRial: runningBalance,
      balanceSide: finalBalanceSide,
      totalRowsCount: rows.length,
      invoiceCount,
      returnCount,
      purchaseCount,
      purchaseReturnCount,
      receiptCount,
      paymentCount,
      offsettingCount,
      cancelledCount,
    },
    rows,
  };
}

export async function getSepidarAccountReview(params: {
  branchId: string;
  dateFrom?: string;
  dateTo?: string;
  jalaliDate?: string;
}): Promise<SepidarAccountReviewReport> {
  const pool = await getBranchSepidarPool(params.branchId);
  const branch = await resolveBranchRecord(params.branchId);

  const bounds = resolveDateFilterBounds({
    jalaliDate: params.jalaliDate,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
  });

  const docConditions: string[] = [
    `branch_id = $1`,
    `entity_type IN ('sale_invoice', 'purchase_invoice', 'receipt', 'payment', 'offsetting')`,
  ];
  const docValues: any[] = [params.branchId];
  let idx = 2;

  if (bounds.fromIso && bounds.toIso) {
    docConditions.push(`LEFT(COALESCE(doc_date, ''), 10) >= $${idx} AND LEFT(COALESCE(doc_date, ''), 10) <= $${idx + 1}`);
    docValues.push(bounds.fromIso, bounds.toIso);
    idx += 2;
  } else if (bounds.fromIso) {
    docConditions.push(`LEFT(COALESCE(doc_date, ''), 10) >= $${idx++}`);
    docValues.push(bounds.fromIso);
  } else if (bounds.toIso) {
    docConditions.push(`LEFT(COALESCE(doc_date, ''), 10) <= $${idx++}`);
    docValues.push(bounds.toIso);
  }

  const [partyRes, statusRes, docsRes, docLinkRes] = await Promise.all([
    pool.query(
      `SELECT source_id, payload_json
       FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_type = 'party'`,
      [params.branchId]
    ),
    pool.query(
      `SELECT code_group, raw_code, mapped_meaning
       FROM sepidar_status_mappings
       WHERE branch_id = $1`,
      [params.branchId]
    ),
    pool.query(
      `SELECT id, entity_type, source_id, doc_date, jalali_date, raw_state_code, is_return,
              net_amount_rial, total_amount_rial, payload_json
       FROM sepidar_staging_records
       WHERE ${docConditions.join(' AND ')}`,
      docValues
    ),
    // Branch-wide index for linking PartyRef-less receipts/payments via Invoices/Receipts identically to getSepidarCustomerStatement
    pool.query(
      `SELECT entity_type, source_id, TRIM(COALESCE(payload_json->>'PartyRef', '')) AS party_ref
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_type IN ('sale_invoice', 'purchase_invoice', 'receipt')
         AND TRIM(COALESCE(payload_json->>'PartyRef', '')) NOT IN ('', '0')`,
      [params.branchId]
    ),
  ]);

  const statusMap = new Map<string, SepidarMappedStatusMeaning>();
  for (const r of statusRes.rows) {
    statusMap.set(`${r.code_group}:${r.raw_code}`, (r.mapped_meaning || 'unmapped') as SepidarMappedStatusMeaning);
  }

  const resolutionCtx = buildSepidarPartyResolutionContext(partyRes.rows, docLinkRes.rows);

  const accountsMap = new Map<string, SepidarAccountReviewRow>();
  for (const [sid, info] of resolutionCtx.partyInfoById.entries()) {
    const key = `id:${sid}`;
    accountsMap.set(key, {
      key,
      partySourceId: sid,
      partyCode: info.code,
      name: info.name,
      phone: info.phone,
      totalDebitRial: 0,
      totalCreditRial: 0,
      closingBalanceRial: 0,
      balanceSide: 'settled',
      docCount: 0,
      invoiceCount: 0,
      returnCount: 0,
      purchaseCount: 0,
      purchaseReturnCount: 0,
      receiptCount: 0,
      paymentCount: 0,
      offsettingCount: 0,
      cancelledCount: 0,
      lastDocDate: null,
      lastJalaliDate: null,
    });
  }

  // Pass 1: enrich receiptToParty for receipts resolved via Settlements / DLRef / Name so payments referencing TransmitReceiptRef resolve cleanly
  for (const row of docsRes.rows) {
    if (String(row.entity_type || '') !== 'receipt') continue;
    const sid = normalizeSepidarRefId(row.source_id);
    if (!sid || resolutionCtx.receiptToParty.has(sid)) continue;
    const p = row.payload_json && typeof row.payload_json === 'object' ? row.payload_json : {};
    const resolved = resolveSepidarDocumentPartyRef('receipt', p, resolutionCtx);
    if (resolved) {
      resolutionCtx.receiptToParty.set(sid, resolved);
    }
  }

  let unassignedReceiptsCount = 0;
  let unassignedReceiptsRial = 0;
  let unassignedPaymentsCount = 0;
  let unassignedPaymentsRial = 0;

  for (const row of docsRes.rows) {
    const entityType = String(row.entity_type || '');
    const p = row.payload_json && typeof row.payload_json === 'object' ? row.payload_json : {};

    if (entityType === 'offsetting') {
      const amount = Math.abs(toRialInteger(p.Amount ?? row.net_amount_rial ?? row.total_amount_rial));
      const debitPartyId = normalizeSepidarRefId(p.DebitPartyRef);
      const creditPartyId = normalizeSepidarRefId(p.CreditPartyRef);
      const docDateStr = row.doc_date ? String(row.doc_date).slice(0, 10) : null;
      const jalaliDateStr = row.jalali_date ? String(row.jalali_date).trim() || null : null;

      const applyOffsettingLeg = (pid: string, side: 'debit' | 'credit') => {
        if (!pid) return;
        const key = `id:${pid}`;
        let acc = accountsMap.get(key);
        if (!acc) {
          const info = resolutionCtx.partyInfoById.get(pid);
          acc = {
            key,
            partySourceId: pid,
            partyCode: info?.code || null,
            name: info?.name || `طرف‌حساب #${pid}`,
            phone: info?.phone || null,
            totalDebitRial: 0,
            totalCreditRial: 0,
            closingBalanceRial: 0,
            balanceSide: 'settled',
            docCount: 0,
            invoiceCount: 0,
            returnCount: 0,
            purchaseCount: 0,
            purchaseReturnCount: 0,
            receiptCount: 0,
            paymentCount: 0,
            offsettingCount: 0,
            cancelledCount: 0,
            lastDocDate: null,
            lastJalaliDate: null,
          };
          accountsMap.set(key, acc);
        }
        if (side === 'debit') {
          acc.totalDebitRial += amount;
        } else {
          acc.totalCreditRial += amount;
        }
        acc.offsettingCount = (acc.offsettingCount || 0) + 1;
        acc.docCount++;
        if (docDateStr && (!acc.lastDocDate || docDateStr > acc.lastDocDate)) {
          acc.lastDocDate = docDateStr;
          acc.lastJalaliDate =
            jalaliDateStr || extractJalaliDateInfo(docDateStr).jalaliDate || acc.lastJalaliDate;
        }
      };

      applyOffsettingLeg(debitPartyId, 'debit');
      applyOffsettingLeg(creditPartyId, 'credit');
      continue;
    }

    if (
      entityType !== 'sale_invoice' &&
      entityType !== 'purchase_invoice' &&
      entityType !== 'receipt' &&
      entityType !== 'payment'
    ) {
      continue;
    }

    const rawRealName = String(p.PartyRealName || p.OtherPartyName || '').trim();
    const rawPhone = String(p.PartyPhone || '').trim() || null;

    const resolvedPartyRef = resolveSepidarDocumentPartyRef(entityType, p, resolutionCtx);

    const stateGroup: SepidarStatusCodeGroup =
      entityType === 'sale_invoice'
        ? 'sale_state'
        : entityType === 'purchase_invoice'
        ? 'purchase_state'
        : entityType === 'receipt'
        ? 'receipt_state'
        : 'payment_state';
    const rawState =
      row.raw_state_code !== undefined && row.raw_state_code !== null ? String(row.raw_state_code) : null;
    const mappedMeaning: SepidarMappedStatusMeaning =
      (rawState !== null ? statusMap.get(`${stateGroup}:${rawState}`) : undefined) || 'confirmed';

    const isCancelled = mappedMeaning === 'cancelled' || mappedMeaning === 'ignored';
    const isReturn = Boolean(row.is_return || p.IsReturn || mappedMeaning === 'returned');

    const { amount } = computeSepidarStatementDocAmount(
      entityType,
      p,
      row.net_amount_rial,
      row.total_amount_rial
    );

    if (!resolvedPartyRef && !rawRealName) {
      if (!isCancelled) {
        if (entityType === 'receipt') {
          unassignedReceiptsCount++;
          unassignedReceiptsRial += amount;
        } else if (entityType === 'payment') {
          unassignedPaymentsCount++;
          unassignedPaymentsRial += amount;
        }
      }
      continue;
    }

    const key = resolvedPartyRef
      ? `id:${resolvedPartyRef}`
      : `name:${normalizeSepidarSearchText(rawRealName) || rawRealName.toLowerCase()}`;

    let acc = accountsMap.get(key);
    if (!acc) {
      acc = {
        key,
        partySourceId: resolvedPartyRef || null,
        partyCode: null,
        name: rawRealName || (resolvedPartyRef ? `طرف‌حساب #${resolvedPartyRef}` : 'مشتری متفرقه'),
        phone: rawPhone,
        totalDebitRial: 0,
        totalCreditRial: 0,
        closingBalanceRial: 0,
        balanceSide: 'settled',
        docCount: 0,
        invoiceCount: 0,
        returnCount: 0,
        purchaseCount: 0,
        purchaseReturnCount: 0,
        receiptCount: 0,
        paymentCount: 0,
        offsettingCount: 0,
        cancelledCount: 0,
        lastDocDate: null,
        lastJalaliDate: null,
      };
      accountsMap.set(key, acc);
    } else if (!acc.phone && rawPhone) {
      acc.phone = rawPhone;
    }

    if (isCancelled) {
      acc.cancelledCount++;
      continue;
    }

    if (entityType === 'sale_invoice') {
      if (isReturn) {
        acc.totalCreditRial += amount;
        acc.returnCount++;
      } else {
        acc.totalDebitRial += amount;
        acc.invoiceCount++;
      }
    } else if (entityType === 'purchase_invoice') {
      if (isReturn) {
        acc.totalDebitRial += amount;
        acc.purchaseReturnCount++;
      } else {
        acc.totalCreditRial += amount;
        acc.purchaseCount++;
      }
    } else if (entityType === 'receipt') {
      acc.totalCreditRial += amount;
      acc.receiptCount++;
    } else {
      acc.totalDebitRial += amount;
      acc.paymentCount++;
    }

    acc.docCount++;

    const docDateStr = row.doc_date ? String(row.doc_date).slice(0, 10) : null;
    const jalaliDateStr = row.jalali_date ? String(row.jalali_date).trim() || null : null;
    if (docDateStr && (!acc.lastDocDate || docDateStr > acc.lastDocDate)) {
      acc.lastDocDate = docDateStr;
      acc.lastJalaliDate = jalaliDateStr || extractJalaliDateInfo(docDateStr).jalaliDate || acc.lastJalaliDate;
    }
  }

  let activeAccountsCount = 0;
  let debitAccountsCount = 0;
  let creditAccountsCount = 0;
  let settledAccountsCount = 0;
  let totalDebitRial = 0;
  let totalCreditRial = 0;
  let totalDebitBalancesSumRial = 0;
  let totalCreditBalancesSumRial = 0;
  let totalDocsCount = 0;

  const rows: SepidarAccountReviewRow[] = [];
  for (const acc of accountsMap.values()) {
    acc.closingBalanceRial = acc.totalDebitRial - acc.totalCreditRial;
    acc.balanceSide =
      acc.closingBalanceRial > 0 ? 'debit' : acc.closingBalanceRial < 0 ? 'credit' : 'settled';

    if (acc.docCount > 0 || acc.totalDebitRial > 0 || acc.totalCreditRial > 0) {
      activeAccountsCount++;
    }
    if (acc.balanceSide === 'debit') {
      debitAccountsCount++;
      totalDebitBalancesSumRial += acc.closingBalanceRial;
    } else if (acc.balanceSide === 'credit') {
      creditAccountsCount++;
      totalCreditBalancesSumRial += Math.abs(acc.closingBalanceRial);
    } else if (acc.docCount > 0) {
      settledAccountsCount++;
    }

    totalDebitRial += acc.totalDebitRial;
    totalCreditRial += acc.totalCreditRial;
    totalDocsCount += acc.docCount;
    rows.push(acc);
  }

  // Default order: largest absolute closing balance first, then highest turnover, then alphabetical
  rows.sort((a, b) => {
    const absDiff = Math.abs(b.closingBalanceRial) - Math.abs(a.closingBalanceRial);
    if (absDiff !== 0) return absDiff;
    const turnDiff = (b.totalDebitRial + b.totalCreditRial) - (a.totalDebitRial + a.totalCreditRial);
    if (turnDiff !== 0) return turnDiff;
    if (b.docCount !== a.docCount) return b.docCount - a.docCount;
    return a.name.localeCompare(b.name, 'fa');
  });

  const netBalanceRial = totalDebitRial - totalCreditRial;
  const netBalanceSide: 'debit' | 'credit' | 'settled' =
    netBalanceRial > 0 ? 'debit' : netBalanceRial < 0 ? 'credit' : 'settled';

  return {
    branchId: branch.id,
    branchName: branch.name,
    filters: {
      dateFrom: params.dateFrom?.trim() || null,
      dateTo: params.dateTo?.trim() || null,
      jalaliDate: params.jalaliDate?.trim() || null,
    },
    summary: {
      totalAccountsCount: rows.length,
      activeAccountsCount,
      debitAccountsCount,
      creditAccountsCount,
      settledAccountsCount,
      totalDebitRial,
      totalCreditRial,
      netBalanceRial,
      netBalanceSide,
      totalDebitBalancesSumRial,
      totalCreditBalancesSumRial,
      totalDocsCount,
      unassignedReceiptsCount,
      unassignedReceiptsRial,
      unassignedPaymentsCount,
      unassignedPaymentsRial,
    },
    rows,
  };
}

/* ============================================================================
 * 13. PRODUCT SALE PRICE UPDATE WORKSPACE & PERSISTENT PRICE HISTORY
 * Reuses existing `sepidar_staging_records` (entity_type='item') <-> ERP Final Product
 * links (zero duplicate matching system). Updates ONLY `Product.salePrice` from `POS.Item.SalePrice`.
 * ============================================================================ */

function mapPriceHistoryRow(row: any): SepidarPriceHistoryRecord {
  return {
    id: String(row.id),
    branchId: String(row.branch_id),
    periodId: String(row.period_id),
    stagingRecordId: String(row.staging_record_id),
    sourceItemId: String(row.source_item_id),
    sourceItemCode: row.source_item_code ? String(row.source_item_code) : null,
    sourceItemTitle: String(row.source_item_title || ''),
    erpProductId: String(row.erp_product_id),
    erpProductName: String(row.erp_product_name || ''),
    erpAccountId: row.erp_account_id ? String(row.erp_account_id) : null,
    previousSalePrice: Number(row.previous_sale_price || 0),
    newSalePrice: Number(row.new_sale_price || 0),
    priceDiff: Number(row.price_diff || 0),
    priceDiffPercent:
      row.price_diff_percent !== null && row.price_diff_percent !== undefined
        ? Number(row.price_diff_percent)
        : null,
    approvedBy: String(row.approved_by || ''),
    approvedAt: row.approved_at ? new Date(row.approved_at).toISOString() : new Date().toISOString(),
    batchId: String(row.batch_id || ''),
    notes: row.notes ? String(row.notes) : null,
  };
}

export async function listSepidarPriceHistory(
  branchId: string,
  limit = 200
): Promise<SepidarPriceHistoryRecord[]> {
  const pool = await getBranchSepidarPool(branchId);
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 200)));
  const res = await pool.query(
    `SELECT *
     FROM sepidar_price_history
     WHERE branch_id = $1
     ORDER BY approved_at DESC
     LIMIT $2`,
    [branchId, safeLimit]
  );
  return res.rows.map(mapPriceHistoryRow);
}

export async function getSepidarProductPricingWorkspace(
  actor: PgUserPublic,
  branchId: string
): Promise<SepidarProductPricingWorkspaceResponse> {
  const pool = await getBranchSepidarPool(branchId);
  const erp = await loadErpMasterSnapshot(actor, branchId);
  const activePeriod = erp.periods.find((pr) => String(pr?.id || '') === erp.activePeriodId);
  const activePeriodName = String(activePeriod?.name || erp.activePeriodId || 'دوره فعال');

  const activeProducts = erp.products.filter(
    (x) => String(x?.periodId || '') === erp.activePeriodId
  );
  const activeProductById = new Map<string, any>();
  for (const prod of activeProducts) {
    const pid = String(prod?.id || '').trim();
    if (pid) activeProductById.set(pid, prod);
  }

  const [itemRes, historyRes] = await Promise.all([
    pool.query(
      `SELECT *
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_group = 'master'
         AND entity_type = 'item'
         AND match_status <> 'rejected'
       ORDER BY source_id ASC`,
      [branchId]
    ),
    pool.query(
      `SELECT *
       FROM sepidar_price_history
       WHERE branch_id = $1
       ORDER BY approved_at DESC
       LIMIT 300`,
      [branchId]
    ),
  ]);

  const history = historyRes.rows.map(mapPriceHistoryRow);
  const lastApprovedByStagingId = new Map<string, string>();
  for (const h of history) {
    if (!lastApprovedByStagingId.has(h.stagingRecordId)) {
      lastApprovedByStagingId.set(h.stagingRecordId, h.approvedAt);
    }
  }

  let confirmedLinkedCount = 0;
  let suggestedLinkedCount = 0;
  let unmatchedCount = 0;
  let pendingPriceUpdateCount = 0;
  let samePriceCount = 0;
  let zeroSepidarPriceCount = 0;

  const proposals: SepidarProductPricingProposal[] = [];

  for (const row of itemRes.rows) {
    const rec = mapStagingRow(row);
    const p = rec.payload || {};
    const info = analyzeSepidarItemPayload(p);
    const sepidarSalePriceRial = extractSepidarItemSalePriceRial(p);

    let linkStatus: SepidarProductPriceLinkStatus = 'unmatched';
    let linkedProd: any | null = null;
    let matchReason: string | null = rec.matchReason || null;

    // 1) Reuse confirmed ERP link from «تطبیق و نگاشت اطلاعات پایه»
    if (rec.erpEntityType === 'product' && rec.erpRecordId && activeProductById.has(rec.erpRecordId)) {
      linkedProd = activeProductById.get(rec.erpRecordId);
      linkStatus = 'confirmed';
    } else if (
      rec.matchStatus === 'matched' &&
      rec.suggestedErpId &&
      activeProductById.has(rec.suggestedErpId)
    ) {
      // 2) Reuse ONLY unambiguous unique-code suggested match (never ambiguous needs_review / name-only rows!)
      linkedProd = activeProductById.get(rec.suggestedErpId);
      linkStatus = 'suggested';
    } else {
      // 3) Live fallback against active-period products (only when uniquely matched by accounting code)
      const liveEval = evaluateMasterStagingMatch(rec, erp);
      if (
        liveEval.matchStatus === 'matched' &&
        liveEval.suggestedErpId &&
        activeProductById.has(liveEval.suggestedErpId)
      ) {
        linkedProd = activeProductById.get(liveEval.suggestedErpId);
        linkStatus = 'suggested';
        matchReason = liveEval.matchReason;
      }
    }

    if (linkStatus === 'confirmed') confirmedLinkedCount++;
    else if (linkStatus === 'suggested') suggestedLinkedCount++;
    else unmatchedCount++;

    if (sepidarSalePriceRial <= 0) zeroSepidarPriceCount++;

    const erpSalePriceRial = linkedProd ? Math.max(0, toRialInteger(linkedProd.salePrice ?? 0)) : null;
    const diffRial =
      erpSalePriceRial !== null && sepidarSalePriceRial > 0
        ? sepidarSalePriceRial - erpSalePriceRial
        : null;
    const diffPercent =
      diffRial !== null && erpSalePriceRial !== null && erpSalePriceRial > 0
        ? Number(((diffRial / erpSalePriceRial) * 100).toFixed(1))
        : null;
    const hasPriceChange = Boolean(
      linkedProd && sepidarSalePriceRial > 0 && erpSalePriceRial !== sepidarSalePriceRial
    );
    const canApprove = hasPriceChange;

    if (linkedProd && sepidarSalePriceRial > 0) {
      if (hasPriceChange) pendingPriceUpdateCount++;
      else samePriceCount++;
    }

    proposals.push({
      stagingId: rec.id,
      sourceItemId: rec.sourceId,
      sourceItemCode: info.code || String(p.Code || '').trim() || null,
      sourceItemTitle: info.cleanTitle || rec.displayTitle || `کالا #${rec.sourceId}`,
      sourceBarcode: info.effectiveBarcode || null,
      sourceIsActive: rec.isActiveInSource,
      sepidarSalePriceRial,
      linkStatus,
      matchReason,
      erpProductId: linkedProd ? String(linkedProd.id) : null,
      erpProductName: linkedProd ? String(linkedProd.name || 'بدون نام') : null,
      erpAccountId: linkedProd ? String(linkedProd.accountId || '').trim() || null : null,
      erpSalePriceRial,
      diffRial,
      diffPercent,
      hasPriceChange,
      canApprove,
      lastUpdatedAt: rec.updatedAt || null,
      lastPriceApprovedAt: lastApprovedByStagingId.get(rec.id) || null,
    });
  }

  const rankProposal = (x: SepidarProductPricingProposal): number => {
    if (x.canApprove && x.linkStatus === 'confirmed') return 0;
    if (x.canApprove && x.linkStatus === 'suggested') return 1;
    if (x.linkStatus === 'unmatched' && x.sepidarSalePriceRial > 0) return 2;
    if (x.sepidarSalePriceRial > 0 && !x.hasPriceChange) return 3;
    return 4;
  };
  proposals.sort((a, b) => {
    const rDiff = rankProposal(a) - rankProposal(b);
    if (rDiff !== 0) return rDiff;
    const codeA = String(a.sourceItemCode || '');
    const codeB = String(b.sourceItemCode || '');
    if (codeA && codeB) return codeA.localeCompare(codeB, 'en', { numeric: true });
    return a.sourceItemTitle.localeCompare(b.sourceItemTitle, 'fa');
  });

  return {
    branchId,
    activePeriodId: erp.activePeriodId,
    activePeriodName,
    summary: {
      totalItems: proposals.length,
      confirmedLinkedCount,
      suggestedLinkedCount,
      unmatchedCount,
      pendingPriceUpdateCount,
      samePriceCount,
      zeroSepidarPriceCount,
    },
    proposals,
    history,
  };
}

export async function approveSepidarProductPrices(params: {
  branchId: string;
  items: Array<{ stagingId: string; erpProductId: string }>;
  notes?: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{
  batchId: string;
  updatedCount: number;
  skippedCount: number;
  updatedProductIds: string[];
}> {
  const { branchId, items, actor, ipAddress } = params;
  const cleanNotes = typeof params.notes === 'string' ? params.notes.trim().slice(0, 500) : '';
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('حداقل یک کالا برای به‌روزرسانی قیمت انتخاب کنید.');
  }
  if (items.length > 500) {
    throw new Error('حداکثر ۵۰۰ کالا در هر نوبت قابل تأیید و به‌روزرسانی است.');
  }

  const uniqueRequests: Array<{ stagingId: string; erpProductId: string }> = [];
  const seenStaging = new Set<string>();
  const seenProduct = new Set<string>();
  for (const it of items) {
    const stagingId = String(it?.stagingId || '').trim();
    const erpProductId = String(it?.erpProductId || '').trim();
    if (!stagingId || !erpProductId) continue;
    if (seenStaging.has(stagingId) || seenProduct.has(erpProductId)) continue;
    seenStaging.add(stagingId);
    seenProduct.add(erpProductId);
    uniqueRequests.push({ stagingId, erpProductId });
  }
  if (uniqueRequests.length === 0) {
    throw new Error('هیچ ردیف معتبری برای به‌روزرسانی قیمت ارسال نشده است.');
  }

  const pool = await getBranchSepidarPool(branchId);
  const erp = await loadErpMasterSnapshot(actor, branchId);
  const { collections, versions } = await loadCollectionsFromPg(actor, ['products'], branchId);
  const currentProducts = Array.isArray(collections.products) ? [...(collections.products as any[])] : [];
  const productIndexById = new Map<string, number>();
  for (let i = 0; i < currentProducts.length; i++) {
    const prod = currentProducts[i];
    const pid = String(prod?.id || '').trim();
    if (pid && String(prod?.periodId || '') === erp.activePeriodId) {
      productIndexById.set(pid, i);
    }
  }

  const stagingIds = uniqueRequests.map((x) => x.stagingId);
  const stagingRes = await pool.query(
    `SELECT *
     FROM sepidar_staging_records
     WHERE branch_id = $1
       AND entity_group = 'master'
       AND entity_type = 'item'
       AND id = ANY($2::text[])`,
    [branchId, stagingIds]
  );
  const stagingById = new Map<string, SepidarStagingRecord>();
  for (const row of stagingRes.rows) {
    const mapped = mapStagingRow(row);
    stagingById.set(mapped.id, mapped);
  }

  const batchId = `sp-price-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const updatedProductIds: string[] = [];
  const historyRowsToInsert: Array<{
    id: string;
    stagingRecordId: string;
    sourceItemId: string;
    sourceItemCode: string | null;
    sourceItemTitle: string;
    erpProductId: string;
    erpProductName: string;
    erpAccountId: string | null;
    previousSalePrice: number;
    newSalePrice: number;
    priceDiff: number;
    priceDiffPercent: number | null;
  }> = [];
  const stagingLinksToConfirm: Array<{
    stagingId: string;
    erpProductId: string;
    label: string;
    diffSummaryJson: string;
  }> = [];
  let skippedCount = 0;

  const activePeriod = erp.periods.find((pr) => String(pr?.id || '') === erp.activePeriodId);
  const activePeriodName = String(activePeriod?.name || erp.activePeriodId || '');

  for (const req of uniqueRequests) {
    const rec = stagingById.get(req.stagingId);
    const prodIdx = productIndexById.get(req.erpProductId);
    if (!rec || prodIdx === undefined) {
      skippedCount++;
      continue;
    }

    // Security & integrity: ALWAYS read authoritative POS.ItemSalePrice (DefaultPrice) from PostgreSQL staging (never trust client price)
    const p = rec.payload || {};
    const info = analyzeSepidarItemPayload(p);
    const newSalePrice = extractSepidarItemSalePriceRial(p);
    if (newSalePrice <= 0) {
      skippedCount++;
      continue;
    }

    const existingProd = currentProducts[prodIdx];
    const previousSalePrice = Math.max(0, toRialInteger(existingProd.salePrice ?? 0));
    if (previousSalePrice === newSalePrice) {
      skippedCount++;
      continue;
    }

    // Update ONLY `salePrice` (+ `salePriceHistory`) on the active-period Final Product
    currentProducts[prodIdx] = {
      ...existingProd,
      salePrice: newSalePrice,
      salePriceHistory: appendProductSalePriceHistory({
        existingHistory: existingProd.salePriceHistory,
        previousPrice: previousSalePrice,
        newPrice: newSalePrice,
        source: 'sepidar_sync',
        changedBy: params.actor?.fullName || params.actor?.username || 'همگام‌سازی قیمت سپیدار',
        note: `تطبیق و بروزرسانی قیمت از سپیدار (${info.code || rec.sourceId})`,
      }),
    };

    const priceDiff = newSalePrice - previousSalePrice;
    const priceDiffPercent =
      previousSalePrice > 0 ? Number(((priceDiff / previousSalePrice) * 100).toFixed(2)) : null;

    updatedProductIds.push(req.erpProductId);
    historyRowsToInsert.push({
      id: `sph-${crypto.randomUUID()}`,
      stagingRecordId: rec.id,
      sourceItemId: rec.sourceId,
      sourceItemCode: info.code || String(p.Code || '').trim() || null,
      sourceItemTitle: info.cleanTitle || rec.displayTitle || `کالا #${rec.sourceId}`,
      erpProductId: String(existingProd.id),
      erpProductName: String(existingProd.name || 'بدون نام'),
      erpAccountId: String(existingProd.accountId || '').trim() || null,
      previousSalePrice,
      newSalePrice,
      priceDiff,
      priceDiffPercent,
    });

    if (rec.erpEntityType !== 'product' || rec.erpRecordId !== String(existingProd.id)) {
      const freshLabel = `${existingProd.name || 'بدون نام'} (کد حسابداری: ${String(existingProd.accountId || '').trim() || 'ندارد'}${activePeriodName ? ` · ${activePeriodName}` : ''})`;
      const freshDiffs = buildItemDiffsAgainstProduct(info, currentProducts[prodIdx]);
      stagingLinksToConfirm.push({
        stagingId: rec.id,
        erpProductId: String(existingProd.id),
        label: freshLabel,
        diffSummaryJson: JSON.stringify(freshDiffs),
      });
    }
  }

  if (historyRowsToInsert.length === 0) {
    return {
      batchId,
      updatedCount: 0,
      skippedCount,
      updatedProductIds: [],
    };
  }

  const syncRes = await syncCollectionsDeltaToPg(
    actor,
    { products: currentProducts },
    { products: versions.products || 0 },
    ipAddress,
    undefined,
    branchId
  );
  if (!syncRes.ok) {
    throw new Error(syncRes.error || 'خطا در ذخیره قیمت فروش محصولات در پایگاه داده ERP');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const h of historyRowsToInsert) {
      await client.query(
        `INSERT INTO sepidar_price_history (
           id, branch_id, period_id, staging_record_id, source_item_id, source_item_code,
           source_item_title, erp_product_id, erp_product_name, erp_account_id,
           previous_sale_price, new_sale_price, price_diff, price_diff_percent,
           approved_by, approved_at, batch_id, notes
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10,
           $11, $12, $13, $14,
           $15, NOW(), $16, $17
         )`,
        [
          h.id,
          branchId,
          erp.activePeriodId,
          h.stagingRecordId,
          h.sourceItemId,
          h.sourceItemCode,
          h.sourceItemTitle,
          h.erpProductId,
          h.erpProductName,
          h.erpAccountId,
          h.previousSalePrice,
          h.newSalePrice,
          h.priceDiff,
          h.priceDiffPercent,
          actor.username || 'system',
          batchId,
          cleanNotes || null,
        ]
      );
    }

    for (const lnk of stagingLinksToConfirm) {
      await client.query(
        `UPDATE sepidar_staging_records
         SET match_status = 'transferred',
             erp_entity_type = 'product',
             erp_record_id = $2,
             suggested_erp_id = $2,
             suggested_erp_label = $3,
             diff_summary_json = $6::jsonb,
             approved_at = COALESCE(approved_at, NOW()),
             approved_by = COALESCE(approved_by, $4),
             transferred_at = COALESCE(transferred_at, NOW()),
             transferred_by = COALESCE(transferred_by, $4),
             transfer_result = COALESCE(transfer_result, 'اتصال تاییدشده همزمان با به‌روزرسانی قیمت فروش'),
             updated_at = NOW()
         WHERE id = $1 AND branch_id = $5`,
        [
          lnk.stagingId,
          lnk.erpProductId,
          lnk.label,
          actor.username || 'system',
          branchId,
          lnk.diffSummaryJson,
        ]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  await writeSepidarAuditLog({
    branchId,
    actorUserId: actor.id,
    actorUsername: actor.username || 'system',
    action: 'product_prices_approved',
    entityType: 'item',
    targetId: batchId,
    ipAddress: ipAddress || null,
    details: {
      batchId,
      periodId: erp.activePeriodId,
      updatedCount: historyRowsToInsert.length,
      skippedCount,
      notes: cleanNotes || undefined,
      sampleProducts: historyRowsToInsert.slice(0, 10).map((x) => ({
        erpProductId: x.erpProductId,
        erpProductName: x.erpProductName,
        previousSalePrice: x.previousSalePrice,
        newSalePrice: x.newSalePrice,
      })),
    },
  });

  broadcastBranchUpdate(branchId, {
    type: 'db_update',
    keys: ['products'],
    versions: syncRes.versions,
    actorUsername: actor.username,
  });

  return {
    batchId,
    updatedCount: historyRowsToInsert.length,
    skippedCount,
    updatedProductIds,
  };
}

/* ============================================================================
 * 14. BATCH MASTER DATA LINKING («تطبیق دسته‌ای اطلاعات پایه»)
 * Confirms links for either selected staging records or all currently `matched`
 * master records against verified active-period ERP entities without modifying ERP fields.
 * ============================================================================ */

export async function applyBatchMasterLinkDecisions(params: {
  branchId: string;
  mode: 'selected' | 'all_matched';
  stagingIds?: string[];
  entityType?: SepidarEntityType;
  dryRun?: boolean;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{
  linkedCount: number;
  skippedCount: number;
  linkedIds: string[];
  dryRun?: boolean;
}> {
  const { branchId, mode, actor, ipAddress, dryRun } = params;
  const allowedMasterTypes: string[] = params.entityType
    ? (SEPIDAR_MASTER_ENTITY_TYPES as readonly string[]).includes(params.entityType)
      ? [params.entityType]
      : []
    : [...SEPIDAR_MASTER_ENTITY_TYPES];

  if (allowedMasterTypes.length === 0) {
    throw new Error('نوع موجودیت انتخاب‌شده برای تطبیق دسته‌ای معتبر نیست.');
  }

  const pool = await getBranchSepidarPool(branchId);
  const erp = await loadErpMasterSnapshot(actor, branchId);

  const activeProductById = new Map<string, any>();
  for (const prod of erp.products) {
    if (String(prod?.periodId || '') === erp.activePeriodId && prod?.id) {
      activeProductById.set(String(prod.id), prod);
    }
  }
  const customerById = new Map<string, any>(
    filterRecordsByActivePeriod(erp.customers, erp.activePeriodId)
      .filter((x) => x?.id)
      .map((x) => [String(x.id), x])
  );
  const supplierById = new Map<string, any>(
    filterRecordsByActivePeriod(erp.suppliers, erp.activePeriodId)
      .filter((x) => x?.id)
      .map((x) => [String(x.id), x])
  );
  const bankAccountById = new Map<string, any>(
    filterRecordsByActivePeriod(erp.bankAccounts, erp.activePeriodId)
      .filter((x) => x?.id)
      .map((x) => [String(x.id), x])
  );
  const posTerminalById = new Map<string, any>(
    filterRecordsByActivePeriod(erp.posTerminals, erp.activePeriodId)
      .filter((x) => x?.id)
      .map((x) => [String(x.id), x])
  );
  const cashDrawerById = new Map<string, any>(
    filterRecordsByActivePeriod(erp.cashDrawers, erp.activePeriodId)
      .filter((x) => x?.id)
      .map((x) => [String(x.id), x])
  );

  const isTargetErpRecordValid = (entityType: SepidarEntityType, erpEntityType: string, erpId: string): boolean => {
    if (!erpId) return false;
    if (entityType === 'item') {
      return erpEntityType === 'product' && activeProductById.has(erpId);
    }
    if (entityType === 'party') {
      if (erpEntityType === 'supplier') return supplierById.has(erpId);
      return customerById.has(erpId) || supplierById.has(erpId);
    }
    if (entityType === 'bank_account') {
      return bankAccountById.has(erpId);
    }
    if (entityType === 'pos') {
      return posTerminalById.has(erpId);
    }
    if (entityType === 'cash') {
      return cashDrawerById.has(erpId);
    }
    return false;
  };

  let candidateRows: any[] = [];
  if (mode === 'all_matched') {
    const res = await pool.query(
      `SELECT *
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_group = 'master'
         AND entity_type = ANY($2::text[])
         AND match_status NOT IN ('transferred', 'rejected')`,
      [branchId, allowedMasterTypes]
    );
    candidateRows = res.rows;
  } else {
    const cleanIds = Array.from(
      new Set((params.stagingIds || []).map((x) => String(x || '').trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) {
      throw new Error('حداقل یک رکورد دارای پیشنهاد تطبیق برای اتصال دسته‌ای انتخاب کنید.');
    }
    if (cleanIds.length > 1000) {
      throw new Error('حداکثر ۱۰۰۰ رکورد در هر نوبت قابل تطبیق دسته‌ای است.');
    }
    const res = await pool.query(
      `SELECT *
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_group = 'master'
         AND entity_type = ANY($2::text[])
         AND id = ANY($3::text[])
         AND match_status NOT IN ('transferred', 'rejected')`,
      [branchId, allowedMasterTypes, cleanIds]
    );
    candidateRows = res.rows;
  }

  interface BatchLinkUpdate {
    id: string;
    erpRecordId: string;
    erpEntityType: string;
    suggestedErpLabel: string;
    diffSummaryJson: string;
    matchReason: string;
    transferResult: string;
  }

  const updates: BatchLinkUpdate[] = [];
  let skippedCount = 0;

  for (const row of candidateRows) {
    const rec = mapStagingRow(row);
    // Re-evaluate live against current active-period ERP data (also picks up leading-zero matches immediately!)
    const evalRes = evaluateMasterStagingMatch(rec, erp);

    if (mode === 'all_matched' && evalRes.matchStatus !== 'matched') {
      continue;
    }

    const resolvedErpId = evalRes.suggestedErpId || rec.suggestedErpId || '';
    const resolvedErpType =
      rec.entityType === 'item'
        ? 'product'
        : evalRes.erpEntityType || rec.erpEntityType || rec.entityType;

    if (!resolvedErpId || !isTargetErpRecordValid(rec.entityType, resolvedErpType, resolvedErpId)) {
      skippedCount++;
      continue;
    }

    const resolvedLabel = evalRes.suggestedErpLabel || rec.suggestedErpLabel || resolvedErpId;
    updates.push({
      id: rec.id,
      erpRecordId: resolvedErpId,
      erpEntityType: resolvedErpType,
      suggestedErpLabel: resolvedLabel,
      diffSummaryJson: JSON.stringify(evalRes.diffSummary || []),
      matchReason: evalRes.matchReason || rec.matchReason || 'اتصال دسته‌ای تاییدشده',
      transferResult: `اتصال دسته‌ای تاییدشده به رکورد موجود ERP (${resolvedLabel})`,
    });
  }

  if (updates.length === 0 || dryRun) {
    return {
      linkedCount: updates.length,
      skippedCount,
      linkedIds: dryRun ? [] : updates.map((u) => u.id),
      ...(dryRun ? { dryRun: true } : {}),
    };
  }

  const CHUNK_SIZE = 250;
  const actorName = actor.username || 'system';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
      const chunk = updates.slice(i, i + CHUNK_SIZE);
      await client.query(
        `UPDATE sepidar_staging_records AS s
         SET match_status = 'transferred',
             match_reason = v.match_reason,
             erp_record_id = v.erp_record_id,
             erp_entity_type = v.erp_entity_type,
             suggested_erp_id = v.erp_record_id,
             suggested_erp_label = v.suggested_erp_label,
             diff_summary_json = v.diff_summary_json::jsonb,
             approved_at = NOW(),
             approved_by = $1,
             transferred_at = NOW(),
             transferred_by = $1,
             transfer_result = v.transfer_result,
             updated_at = NOW()
         FROM UNNEST(
           $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[]
         ) AS v(id, erp_record_id, erp_entity_type, suggested_erp_label, diff_summary_json, match_reason, transfer_result)
         WHERE s.id = v.id AND s.branch_id = $9`,
        [
          actorName,
          chunk.map((x) => x.id),
          chunk.map((x) => x.erpRecordId),
          chunk.map((x) => x.erpEntityType),
          chunk.map((x) => x.suggestedErpLabel),
          chunk.map((x) => x.diffSummaryJson),
          chunk.map((x) => x.matchReason),
          chunk.map((x) => x.transferResult),
          branchId,
        ]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  await writeSepidarAuditLog({
    branchId,
    actorUserId: actor.id,
    actorUsername: actorName,
    action: 'master_batch_linked',
    entityType: params.entityType || 'master',
    ipAddress: ipAddress || null,
    details: {
      mode,
      entityType: params.entityType || 'all',
      linkedCount: updates.length,
      skippedCount,
      sampleLinked: updates.slice(0, 12).map((u) => ({
        stagingId: u.id,
        erpEntityType: u.erpEntityType,
        erpRecordId: u.erpRecordId,
        label: u.suggestedErpLabel,
      })),
    },
  });

  return {
    linkedCount: updates.length,
    skippedCount,
    linkedIds: updates.map((u) => u.id),
  };
}

async function buildSepidarProductTitleSyncPlan(params: {
  branchId: string;
  mode: 'selected' | 'all_mismatched';
  stagingIds?: string[];
  actor: PgUserPublic;
}): Promise<{
  pool: Pool;
  activePeriodId: string;
  activePeriodName: string;
  currentProducts: any[];
  productsVersion: number;
  productIndexById: Map<string, number>;
  stagingById: Map<string, SepidarStagingRecord>;
  eligible: SepidarProductTitleSyncItem[];
  skipped: SepidarProductTitleSyncSkippedItem[];
}> {
  const { branchId, mode, actor } = params;
  const pool = await getBranchSepidarPool(branchId);
  const { collections, versions } = await loadCollectionsFromPg(actor, ['periods', 'products'], branchId);
  const periods = Array.isArray(collections.periods) ? (collections.periods as any[]) : [];
  const activePeriod = periods.find((p) => p?.isActive) || periods[0];
  const activePeriodId = activePeriod?.id ? String(activePeriod.id) : 'p-1';
  const activePeriodName = String(activePeriod?.name || activePeriodId);

  const currentProducts = Array.isArray(collections.products) ? [...(collections.products as any[])] : [];
  const productIndexById = new Map<string, number>();
  for (let i = 0; i < currentProducts.length; i++) {
    const prod = currentProducts[i];
    const pid = String(prod?.id || '').trim();
    if (pid && String(prod?.periodId || '') === activePeriodId) {
      productIndexById.set(pid, i);
    }
  }

  let rows: any[] = [];
  if (mode === 'all_mismatched') {
    const res = await pool.query(
      `SELECT *
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_group = 'master'
         AND entity_type = 'item'
         AND erp_entity_type = 'product'
         AND erp_record_id IS NOT NULL
         AND match_status NOT IN ('rejected')
       ORDER BY source_id ASC`,
      [branchId]
    );
    rows = res.rows;
  } else {
    const cleanIds = Array.from(
      new Set((params.stagingIds || []).map((x) => String(x || '').trim()).filter(Boolean))
    );
    if (cleanIds.length === 0) {
      throw new Error('حداقل یک کالای متصل به ERP را برای یکسان‌سازی عنوان انتخاب کنید.');
    }
    if (cleanIds.length > 500) {
      throw new Error('حداکثر ۵۰۰ ردیف در هر نوبت انتخابی قابل یکسان‌سازی است.');
    }
    const res = await pool.query(
      `SELECT *
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_group = 'master'
         AND entity_type = 'item'
         AND id = ANY($2::text[])
       ORDER BY source_id ASC`,
      [branchId, cleanIds]
    );
    rows = res.rows;
  }

  const stagingById = new Map<string, SepidarStagingRecord>();
  const eligible: SepidarProductTitleSyncItem[] = [];
  const skipped: SepidarProductTitleSyncSkippedItem[] = [];
  const seenErpProductIds = new Set<string>();

  for (const row of rows) {
    const rec = mapStagingRow(row);
    stagingById.set(rec.id, rec);
    const p = rec.payload || {};
    const itemInfo = analyzeSepidarItemPayload(p);
    const sourceCode = itemInfo.code || String(p.Code || '').trim() || null;

    // Strictly enforce Mode 1: only already-confirmed ERP product links (non-rejected)
    if (rec.matchStatus === 'rejected' || rec.erpEntityType !== 'product' || !rec.erpRecordId) {
      if (mode === 'selected') {
        skipped.push({
          stagingId: rec.id,
          sourceItemId: rec.sourceId,
          sourceCode,
          currentErpTitle: null,
          reason: 'اتصال این کالا به محصول ERP هنوز تأیید نشده است.',
        });
      }
      continue;
    }

    const prodIdx = productIndexById.get(rec.erpRecordId);
    if (prodIdx === undefined) {
      skipped.push({
        stagingId: rec.id,
        sourceItemId: rec.sourceId,
        sourceCode,
        currentErpTitle: null,
        reason: 'محصول مرتبط در دوره مالی فعال بخش فروش یافت نشد.',
      });
      continue;
    }

    const prod = currentProducts[prodIdx];
    const currentErpTitle = String(prod?.name || '').trim();
    const erpAccountId = String(prod?.accountId || '').trim() || null;

    // Protect ERP product names from being overwritten by a numeric barcode stored in Sepidar Title
    if (itemInfo.titleIsBarcode && !itemInfo.cleanTitle) {
      skipped.push({
        stagingId: rec.id,
        sourceItemId: rec.sourceId,
        sourceCode,
        currentErpTitle,
        reason: 'در سپیدار مقدار بارکد داخل فیلد Title ثبت شده و عنوان متنی جایگزینی وجود ندارد (محافظت خودکار).',
      });
      continue;
    }

    const newSepidarTitle = (itemInfo.cleanTitle || (!itemInfo.titleIsBarcode ? itemInfo.rawTitle : ''))
      .trim()
      .slice(0, 200);
    if (!newSepidarTitle) {
      skipped.push({
        stagingId: rec.id,
        sourceItemId: rec.sourceId,
        sourceCode,
        currentErpTitle,
        reason: 'عنوان معتبری در رکورد سپیدار ثبت نشده است.',
      });
      continue;
    }

    if (currentErpTitle && normalizeTitleForCompare(newSepidarTitle) === normalizeTitleForCompare(currentErpTitle)) {
      if (mode === 'selected') {
        skipped.push({
          stagingId: rec.id,
          sourceItemId: rec.sourceId,
          sourceCode,
          currentErpTitle,
          reason: 'عنوان محصول در ERP هم‌اکنون با عنوان سپیدار یکسان است.',
        });
      }
      continue;
    }

    if (seenErpProductIds.has(rec.erpRecordId)) {
      skipped.push({
        stagingId: rec.id,
        sourceItemId: rec.sourceId,
        sourceCode,
        currentErpTitle,
        reason: 'تداخل: چند کالای سپیدار به این محصول ERP متصل هستند (نیازمند بررسی دستی).',
      });
      continue;
    }
    seenErpProductIds.add(rec.erpRecordId);

    eligible.push({
      stagingId: rec.id,
      sourceItemId: rec.sourceId,
      sourceCode,
      erpProductId: rec.erpRecordId,
      erpAccountId,
      currentErpTitle: currentErpTitle || '—',
      newSepidarTitle,
    });
  }

  return {
    pool,
    activePeriodId,
    activePeriodName,
    currentProducts,
    productsVersion: Number(versions.products || 0),
    productIndexById,
    stagingById,
    eligible,
    skipped,
  };
}

export async function previewSepidarProductTitleSync(params: {
  branchId: string;
  mode: 'selected' | 'all_mismatched';
  stagingIds?: string[];
  actor: PgUserPublic;
}): Promise<SepidarProductTitleSyncPreview> {
  const plan = await buildSepidarProductTitleSyncPlan(params);
  return {
    mode: params.mode,
    activePeriodId: plan.activePeriodId,
    activePeriodName: plan.activePeriodName,
    eligibleCount: plan.eligible.length,
    skippedCount: plan.skipped.length,
    items: plan.eligible,
    skipped: plan.skipped,
  };
}

export async function applySepidarProductTitleSync(params: {
  branchId: string;
  mode: 'selected' | 'all_mismatched';
  stagingIds?: string[];
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<{
  updatedCount: number;
  skippedCount: number;
  updatedProductIds: string[];
}> {
  const plan = await buildSepidarProductTitleSyncPlan(params);
  if (plan.eligible.length === 0) {
    return {
      updatedCount: 0,
      skippedCount: plan.skipped.length,
      updatedProductIds: [],
    };
  }

  const updatedProductIds: string[] = [];
  const stagingUpdates: Array<{
    id: string;
    suggestedErpLabel: string;
    diffSummaryJson: string;
    transferResult: string;
  }> = [];

  for (const item of plan.eligible) {
    const prodIdx = plan.productIndexById.get(item.erpProductId);
    const rec = plan.stagingById.get(item.stagingId);
    if (prodIdx === undefined || !rec) continue;

    // Strictly update ONLY `name` on the active-period ERP Final Product
    // (never alter accountId, code, barcode, salePrice, cogsPrice, etc.)
    const updatedProd = {
      ...plan.currentProducts[prodIdx],
      name: item.newSepidarTitle,
    };
    plan.currentProducts[prodIdx] = updatedProd;
    updatedProductIds.push(item.erpProductId);

    const itemInfo = analyzeSepidarItemPayload(rec.payload || {});
    const nextDiffs = buildItemDiffsAgainstProduct(itemInfo, updatedProd);
    const nextLabel = `${updatedProd.name} (کد حسابداری: ${String(updatedProd.accountId || '').trim() || 'ندارد'})`;
    stagingUpdates.push({
      id: rec.id,
      suggestedErpLabel: nextLabel,
      diffSummaryJson: JSON.stringify(nextDiffs),
      transferResult: `یکسان‌سازی عنوان محصول ERP از سپیدار: «${item.currentErpTitle}» ← «${item.newSepidarTitle}»`,
    });
  }

  if (updatedProductIds.length === 0) {
    return {
      updatedCount: 0,
      skippedCount: plan.skipped.length,
      updatedProductIds: [],
    };
  }

  const syncRes = await syncCollectionsDeltaToPg(
    params.actor,
    { products: plan.currentProducts },
    { products: plan.productsVersion },
    params.ipAddress,
    undefined,
    params.branchId
  );
  if (!syncRes.ok) {
    throw new Error(syncRes.error || 'خطا در ذخیره عنوان‌های به‌روزرسانی‌شده محصولات در ERP');
  }

  const client = await plan.pool.connect();
  try {
    await client.query('BEGIN');
    const chunkSize = 250;
    for (let i = 0; i < stagingUpdates.length; i += chunkSize) {
      const chunk = stagingUpdates.slice(i, i + chunkSize);
      await client.query(
        `UPDATE sepidar_staging_records AS s
         SET suggested_erp_label = v.suggested_erp_label,
             diff_summary_json = v.diff_summary_json::jsonb,
             transfer_result = v.transfer_result,
             updated_at = NOW()
         FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[])
           AS v(id, suggested_erp_label, diff_summary_json, transfer_result)
         WHERE s.id = v.id AND s.branch_id = $5`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => x.suggestedErpLabel),
          chunk.map((x) => x.diffSummaryJson),
          chunk.map((x) => x.transferResult),
          params.branchId,
        ]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  broadcastBranchUpdate(params.branchId, {
    type: 'db_update',
    keys: ['products'],
    versions: syncRes.versions,
    actorUsername: params.actor.username,
  });

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.fullName || params.actor.username,
    action: 'master_titles_synced',
    entityType: 'item',
    ipAddress: params.ipAddress || null,
    details: {
      mode: params.mode,
      activePeriodId: plan.activePeriodId,
      updatedCount: updatedProductIds.length,
      skippedCount: plan.skipped.length,
      changes: plan.eligible.slice(0, 20).map((c) => ({
        stagingId: c.stagingId,
        erpProductId: c.erpProductId,
        erpAccountId: c.erpAccountId,
        previousTitle: c.currentErpTitle,
        newTitle: c.newSepidarTitle,
      })),
    },
  });

  return {
    updatedCount: updatedProductIds.length,
    skippedCount: plan.skipped.length,
    updatedProductIds,
  };
}

/**
 * Preview (`dryRun: true`) or atomically batch-create new ERP Final Products (`products`)
 * from unmatched Sepidar `POS.Item` staging records.
 * - Auto-detects `unit` (`کیلو` / `عدد`) from `POS.Unit` (`UnitTitle`) + `ReadFromScale`.
 * - Auto-matches `POS.ItemGroup` (`ItemGroupTitle`) to active-period `productCategories`,
 *   and optionally creates missing categories when `autoCreateCategories` is enabled (Mode 2).
 * - Strictly guards against duplicate accountIds, already-matched items, and barcode-only titles.
 */
export async function batchCreateSepidarProductsToErp(params: {
  branchId: string;
  mode: 'selected' | 'all_unmatched';
  stagingIds?: string[];
  dryRun?: boolean;
  onlyActive?: boolean;
  onlySoldInInvoices?: boolean;
  defaultCategoryId?: string;
  autoCreateCategories?: boolean;
  defaultUnitFallback?: 'عدد' | 'کیلو';
  defaultSupplyType?: 'produced' | 'resale' | 'repackaged';
  perItemOverrides?: Record<string, SepidarMasterOverrideFields>;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<SepidarBatchCreateProductsResponse> {
  const pool = await getBranchSepidarPool(params.branchId);
  const dryRun = Boolean(params.dryRun);
  const autoCreateCategories = params.autoCreateCategories !== false;
  const fallbackUnit: 'عدد' | 'کیلو' = params.defaultUnitFallback === 'کیلو' ? 'کیلو' : 'عدد';
  const defaultSupplyType: 'produced' | 'resale' | 'repackaged' =
    params.defaultSupplyType === 'resale' || params.defaultSupplyType === 'repackaged'
      ? params.defaultSupplyType
      : 'produced';
  const onlyActive = params.onlyActive !== undefined ? Boolean(params.onlyActive) : params.mode === 'all_unmatched';
  const onlySoldInInvoices = Boolean(params.onlySoldInInvoices);
  const overrides = params.perItemOverrides && typeof params.perItemOverrides === 'object' ? params.perItemOverrides : {};

  let rowsRes;
  if (params.mode === 'selected') {
    const cleanIds = Array.from(
      new Set((params.stagingIds || []).map((id) => String(id || '').trim()).filter(Boolean))
    ).slice(0, 1500);
    if (cleanIds.length === 0) {
      throw new Error('هیچ کالایی برای ارسال دسته‌ای به ERP انتخاب نشده است.');
    }
    rowsRes = await pool.query(
      `SELECT * FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_group = 'master' AND entity_type = 'item'
         AND id = ANY($2::text[])
       ORDER BY source_code ASC NULLS LAST, source_id ASC`,
      [params.branchId, cleanIds]
    );
  } else {
    rowsRes = await pool.query(
      `SELECT * FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_group = 'master' AND entity_type = 'item'
         AND match_status NOT IN ('transferred', 'approved', 'rejected')
         AND erp_record_id IS NULL
       ORDER BY source_code ASC NULLS LAST, source_id ASC
       LIMIT 1500`,
      [params.branchId]
    );
  }

  // Collect all ItemRefs that appeared in non-rejected sale invoices (for optional filter + preview indicator)
  const soldRefRes = await pool.query(
    `SELECT DISTINCT TRIM(COALESCE(elem->>'ItemRef', '')) AS item_ref
     FROM sepidar_staging_records s,
          LATERAL jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(s.payload_json->'Items') = 'array' THEN s.payload_json->'Items'
              WHEN jsonb_typeof(s.payload_json->'SaleInvoiceItems') = 'array' THEN s.payload_json->'SaleInvoiceItems'
              ELSE '[]'::jsonb
            END
          ) elem
     WHERE s.branch_id = $1
       AND s.entity_type = 'sale_invoice'
       AND s.match_status <> 'rejected'
       AND TRIM(COALESCE(elem->>'ItemRef', '')) <> ''`,
    [params.branchId]
  );
  const soldItemRefSet = new Set<string>(
    soldRefRes.rows.map((r: any) => String(r.item_ref || '').trim()).filter(Boolean)
  );

  const { collections, versions } = await loadCollectionsFromPg(
    params.actor,
    ['periods', 'productCategories', 'products'],
    params.branchId
  );
  const periods = Array.isArray(collections.periods) ? (collections.periods as any[]) : [];
  const activePeriodId = String((periods.find((x) => x?.isActive) || periods[0])?.id || 'p-1');
  const allCategories = Array.isArray(collections.productCategories) ? [...(collections.productCategories as any[])] : [];
  const activeCategories = filterRecordsByActivePeriod(allCategories, activePeriodId);
  const allProducts = Array.isArray(collections.products) ? [...(collections.products as any[])] : [];
  const activeProducts = allProducts.filter((x) => String(x?.periodId || '') === activePeriodId);

  const catById = new Map<string, any>(activeCategories.map((c) => [String(c.id), c]));
  const catByNormName = new Map<string, any>();
  for (const c of activeCategories) {
    const norm = normalizeTitleForCompare(c?.name);
    if (norm && !catByNormName.has(norm)) catByNormName.set(norm, c);
  }

  const resolvedDefaultCat =
    (params.defaultCategoryId && catById.get(String(params.defaultCategoryId))) ||
    activeCategories[0] ||
    allCategories[0] ||
    null;
  const fallbackCatId = resolvedDefaultCat ? String(resolvedDefaultCat.id) : 'cat-1';
  const fallbackCatName = resolvedDefaultCat ? String(resolvedDefaultCat.name || fallbackCatId) : 'عمومی';

  const existingActiveProducts = activeProducts;
  const seenBatchCodes: string[] = [];

  const eligibleItems: SepidarBatchCreateProductPreviewItem[] = [];
  const skippedItems: SepidarBatchCreateProductSkippedItem[] = [];
  const plannedNewCategoriesSet = new Map<string, string>(); // normName -> displayName

  // Keep raw staging records for commit phase
  const stagingById = new Map<string, SepidarStagingRecord>();

  for (const rawRow of rowsRes.rows) {
    const rec = mapStagingRow(rawRow);
    stagingById.set(rec.id, rec);
    const p = rec.payload || {};
    const info = analyzeSepidarItemPayload(p);
    const ov = overrides[rec.id] || {};
    const soldInInvoices = soldItemRefSet.has(rec.sourceId);

    const accCode = (typeof ov.accountingCode === 'string' && ov.accountingCode.trim()) || info.code || rec.sourceCode || rec.sourceId;
    const rawTitle = (typeof ov.title === 'string' && ov.title.trim()) || info.cleanTitle || '';
    const displayTitleForSkip = rawTitle || rec.displayTitle || `کالا #${rec.sourceId}`;

    if (rec.matchStatus === 'transferred' || rec.matchStatus === 'approved' || rec.erpRecordId) {
      skippedItems.push({
        stagingId: rec.id,
        sourceId: rec.sourceId,
        code: accCode,
        title: displayTitleForSkip,
        reason: 'قبلاً به ERP متصل یا منتقل شده است.',
      });
      continue;
    }
    if (rec.matchStatus === 'rejected') {
      skippedItems.push({
        stagingId: rec.id,
        sourceId: rec.sourceId,
        code: accCode,
        title: displayTitleForSkip,
        reason: 'این کالا قبلاً رد شده است.',
      });
      continue;
    }
    if (rec.suggestedErpId) {
      skippedItems.push({
        stagingId: rec.id,
        sourceId: rec.sourceId,
        code: accCode,
        title: displayTitleForSkip,
        reason: `معادل موجود در ERP دارد (${rec.suggestedErpLabel || rec.suggestedErpId})؛ از تطبیق/اتصال استفاده کنید.`,
      });
      continue;
    }
    if (onlyActive && rec.isActiveInSource === false) {
      skippedItems.push({
        stagingId: rec.id,
        sourceId: rec.sourceId,
        code: accCode,
        title: displayTitleForSkip,
        reason: 'در صندوق سپیدار غیرفعال است (فیلتر فقط کالاهای فعال).',
      });
      continue;
    }
    if (onlySoldInInvoices && !soldInInvoices) {
      skippedItems.push({
        stagingId: rec.id,
        sourceId: rec.sourceId,
        code: accCode,
        title: displayTitleForSkip,
        reason: 'در هیچ فاکتور فروش همگام‌سازی‌شده‌ای وجود ندارد (فیلتر کالاهای دارای فروش).',
      });
      continue;
    }
    if (!rawTitle || (info.titleIsBarcode && !(typeof ov.title === 'string' && ov.title.trim()))) {
      skippedItems.push({
        stagingId: rec.id,
        sourceId: rec.sourceId,
        code: accCode,
        title: displayTitleForSkip,
        reason: info.titleIsBarcode
          ? 'عنوان کالا در سپیدار فقط بارکد است؛ ابتدا از طریق ایجاد تکی نام فارسی وارد کنید.'
          : 'عنوان کالا خالی است.',
      });
      continue;
    }
    if (accCode) {
      const dupInErp = existingActiveProducts.find((prod) =>
        codesEquivalentIgnoringLeadingZeros(prod?.accountId, accCode)
      );
      if (dupInErp) {
        skippedItems.push({
          stagingId: rec.id,
          sourceId: rec.sourceId,
          code: accCode,
          title: rawTitle,
          reason: `کد حسابداری «${accCode}» از قبل در ERP وجود دارد (${dupInErp.name})؛ بازمحاسبه تطبیق بزنید.`,
        });
        continue;
      }
      if (seenBatchCodes.some((c) => codesEquivalentIgnoringLeadingZeros(c, accCode))) {
        skippedItems.push({
          stagingId: rec.id,
          sourceId: rec.sourceId,
          code: accCode,
          title: rawTitle,
          reason: `کد حسابداری «${accCode}» در همین دسته ارسال تکراری است.`,
        });
        continue;
      }
      seenBatchCodes.push(accCode);
    }

    const unitInfo = resolveSepidarItemUnit(p, fallbackUnit);
    const resolvedUnit: 'عدد' | 'کیلو' =
      ov.unit === 'کیلو' || ov.unit === 'عدد' ? ov.unit : unitInfo.unit;
    const resolvedSupplyType: 'produced' | 'resale' | 'repackaged' =
      ov.productSupplyType === 'produced' ||
      ov.productSupplyType === 'resale' ||
      ov.productSupplyType === 'repackaged'
        ? ov.productSupplyType
        : defaultSupplyType;

    const grpInfo = extractSepidarItemGroupInfo(p);
    let resolvedCategoryId: string | null = null;
    let resolvedCategoryName = fallbackCatName;
    let willCreateCategory = false;

    const explicitCreateCat = typeof ov.createCategoryName === 'string' ? ov.createCategoryName.trim() : '';
    const explicitCatId = typeof ov.categoryId === 'string' ? ov.categoryId.trim() : '';

    if (explicitCreateCat) {
      const norm = normalizeTitleForCompare(explicitCreateCat);
      const existing = catByNormName.get(norm);
      if (existing) {
        resolvedCategoryId = String(existing.id);
        resolvedCategoryName = String(existing.name);
      } else {
        resolvedCategoryId = null;
        resolvedCategoryName = explicitCreateCat;
        willCreateCategory = true;
        if (!plannedNewCategoriesSet.has(norm)) plannedNewCategoriesSet.set(norm, explicitCreateCat);
      }
    } else if (explicitCatId && catById.has(explicitCatId)) {
      const c = catById.get(explicitCatId);
      resolvedCategoryId = String(c.id);
      resolvedCategoryName = String(c.name || c.id);
    } else if (grpInfo.groupTitle) {
      const normGrp = normalizeTitleForCompare(grpInfo.groupTitle);
      const existing = catByNormName.get(normGrp);
      if (existing) {
        resolvedCategoryId = String(existing.id);
        resolvedCategoryName = String(existing.name);
      } else if (autoCreateCategories) {
        resolvedCategoryId = null;
        resolvedCategoryName = grpInfo.groupTitle;
        willCreateCategory = true;
        if (!plannedNewCategoriesSet.has(normGrp)) plannedNewCategoriesSet.set(normGrp, grpInfo.groupTitle);
      } else {
        resolvedCategoryId = fallbackCatId;
        resolvedCategoryName = fallbackCatName;
      }
    } else {
      resolvedCategoryId = fallbackCatId;
      resolvedCategoryName = fallbackCatName;
    }

    const resolvedBarcode = (typeof ov.barcode === 'string' && ov.barcode.trim()) || info.effectiveBarcode || '';

    eligibleItems.push({
      stagingId: rec.id,
      sourceId: rec.sourceId,
      code: accCode,
      title: rawTitle,
      barcode: resolvedBarcode,
      salePriceRial: extractSepidarItemSalePriceRial(p),
      isActiveInSource: rec.isActiveInSource,
      soldInInvoices,
      sepidarUnitTitle: unitInfo.sourceUnitTitle,
      readFromScale: unitInfo.readFromScale,
      resolvedUnit,
      unitDetectedBy: ov.unit ? 'unit_title' : unitInfo.detectedBy,
      sepidarGroupTitle: grpInfo.groupTitle,
      sepidarGroupHierarchyTitle: grpInfo.hierarchyTitle,
      resolvedCategoryId,
      resolvedCategoryName,
      willCreateCategory,
      resolvedSupplyType,
    });
  }

  const plannedNewCategories = Array.from(plannedNewCategoriesSet.values());

  if (dryRun || eligibleItems.length === 0) {
    return {
      dryRun: true,
      mode: params.mode,
      totalScanned: rowsRes.rows.length,
      eligibleCount: eligibleItems.length,
      createdCount: 0,
      createdCategoryCount: 0,
      skippedCount: skippedItems.length,
      plannedNewCategories,
      createdCategories: [],
      eligibleItems,
      skippedItems,
      message:
        eligibleItems.length > 0
          ? `${eligibleItems.length.toLocaleString('fa-IR')} محصول آماده ارسال و ایجاد در ERP است.`
          : 'هیچ محصول جدید واجد شرایطی برای ارسال به ERP یافت نشد.',
    };
  }

  // Commit phase: 1) Create any planned missing ERP categories in active period
  const createdCategories: Array<{ id: string; name: string }> = [];
  const createdCatIdByNorm = new Map<string, string>();
  const batchTs = Date.now().toString(36);
  let catSeq = 0;

  for (const [normName, displayName] of plannedNewCategoriesSet.entries()) {
    catSeq++;
    const newCatId = `cat-sep-${batchTs}-${catSeq}`;
    allCategories.push({
      id: newCatId,
      periodId: activePeriodId,
      name: displayName,
      defaultSupplyType,
      isPurchased: defaultSupplyType !== 'produced',
    });
    createdCategories.push({ id: newCatId, name: displayName });
    createdCatIdByNorm.set(normName, newCatId);
  }

  // 2) Create ERP products + prepare staging record updates
  const transferBatchId = `sep_pcreate_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const stagingUpdates: Array<{
    id: string;
    erpRecordId: string;
    suggestedErpLabel: string;
    diffSummaryJson: string;
    transferResult: string;
  }> = [];

  for (let i = 0; i < eligibleItems.length; i++) {
    const item = eligibleItems[i];
    const rec = stagingById.get(item.stagingId);
    if (!rec) continue;
    const itemInfo = analyzeSepidarItemPayload(rec.payload || {});

    let finalCatId = item.resolvedCategoryId || fallbackCatId;
    if (item.willCreateCategory) {
      const norm = normalizeTitleForCompare(item.resolvedCategoryName);
      finalCatId = createdCatIdByNorm.get(norm) || fallbackCatId;
    }

    const newProdId = `sep-item-${item.sourceId}-${batchTs}-${i + 1}`;
    const newProduct = {
      id: newProdId,
      periodId: activePeriodId,
      code: item.code || `SEP-${item.sourceId}`,
      accountId: item.code,
      name: item.title,
      categoryId: finalCatId,
      unit: item.resolvedUnit,
      barcode: item.barcode,
      packageType: 'سلفون',
      qtyPerPackage: 1,
      weightPerPackage: 1,
      salePrice: item.salePriceRial,
      salePriceHistory: appendProductSalePriceHistory({
        newPrice: item.salePriceRial,
        source: 'sepidar_sync',
        changedBy: params.actor?.fullName || params.actor?.username || 'انتقال دسته‌ای سپیدار',
        note: `انتقال دسته‌ای محصول از سپیدار (کد ${item.code || item.sourceId})`,
        isInitialCreate: true,
      }),
      cogsPrice: 0,
      productSupplyType: item.resolvedSupplyType,
      isPurchased: item.resolvedSupplyType !== 'produced',
    };
    allProducts.push(newProduct);

    const erpLabel = `${newProduct.name} (کد حسابداری: ${newProduct.accountId || 'ندارد'})`;
    const diffs = buildItemDiffsAgainstProduct(itemInfo, newProduct);
    stagingUpdates.push({
      id: rec.id,
      erpRecordId: newProdId,
      suggestedErpLabel: erpLabel,
      diffSummaryJson: JSON.stringify(diffs),
      transferResult: `ارسال و ایجاد دسته‌ای محصول جدید در ERP (${erpLabel} · دسته ${transferBatchId})`,
    });
  }

  const deltaPayload: Record<string, unknown> = { products: allProducts };
  const deltaVersions: Record<string, number> = { products: versions.products || 0 };
  const broadcastKeys = ['products'];
  if (createdCategories.length > 0) {
    deltaPayload.productCategories = allCategories;
    deltaVersions.productCategories = versions.productCategories || 0;
    broadcastKeys.push('productCategories');
  }

  const syncRes = await syncCollectionsDeltaToPg(
    params.actor,
    deltaPayload,
    deltaVersions,
    params.ipAddress,
    undefined,
    params.branchId
  );
  if (!syncRes.ok) {
    throw new Error(syncRes.error || 'خطا در ثبت محصولات جدید در ERP');
  }

  // 3) Atomically update staging rows and write transfer history
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const chunkSize = 250;
    for (let i = 0; i < stagingUpdates.length; i += chunkSize) {
      const chunk = stagingUpdates.slice(i, i + chunkSize);
      await client.query(
        `UPDATE sepidar_staging_records AS s
         SET match_status = 'transferred',
             erp_entity_type = 'product',
             erp_record_id = v.erp_record_id,
             suggested_erp_id = v.erp_record_id,
             suggested_erp_label = v.suggested_erp_label,
             diff_summary_json = v.diff_summary_json::jsonb,
             rejected_reason = NULL,
             approved_at = NOW(),
             approved_by = $6,
             transferred_at = NOW(),
             transferred_by = $6,
             transfer_result = v.transfer_result,
             updated_at = NOW()
         FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])
           AS v(id, erp_record_id, suggested_erp_label, diff_summary_json, transfer_result)
         WHERE s.id = v.id AND s.branch_id = $7`,
        [
          chunk.map((x) => x.id),
          chunk.map((x) => x.erpRecordId),
          chunk.map((x) => x.suggestedErpLabel),
          chunk.map((x) => x.diffSummaryJson),
          chunk.map((x) => x.transferResult),
          params.actor.username,
          params.branchId,
        ]
      );
    }

    await client.query(
      `INSERT INTO sepidar_transfer_history
        (id, branch_id, transfer_batch_id, transfer_scope, entity_type, record_count, total_amount_rial, summary_json, approved_by, notes)
       VALUES ($1, $2, $3, 'master', 'item', $4, 0, $5::jsonb, $6, $7)`,
      [
        `th_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        params.branchId,
        transferBatchId,
        stagingUpdates.length,
        JSON.stringify({
          mode: params.mode,
          activePeriodId,
          createdCount: stagingUpdates.length,
          createdCategoryCount: createdCategories.length,
          createdCategories,
          skippedCount: skippedItems.length,
        }),
        params.actor.username,
        `ارسال دسته‌ای ${stagingUpdates.length.toLocaleString('fa-IR')} محصول جدید از سپیدار به ERP${
          createdCategories.length > 0
            ? ` (به همراه ایجاد ${createdCategories.length.toLocaleString('fa-IR')} دسته‌بندی جدید)`
            : ''
        }`,
      ]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  broadcastBranchUpdate(params.branchId, {
    type: 'db_update',
    keys: broadcastKeys,
    versions: syncRes.versions,
    actorUsername: params.actor.username,
  });

  await writeSepidarAuditLog({
    branchId: params.branchId,
    actorUserId: params.actor.id,
    actorUsername: params.actor.fullName || params.actor.username,
    action: 'master_batch_created_products',
    entityType: 'item',
    targetId: transferBatchId,
    ipAddress: params.ipAddress || null,
    details: {
      mode: params.mode,
      activePeriodId,
      createdCount: stagingUpdates.length,
      createdCategoryCount: createdCategories.length,
      createdCategories,
      skippedCount: skippedItems.length,
    },
  });

  return {
    dryRun: false,
    mode: params.mode,
    totalScanned: rowsRes.rows.length,
    eligibleCount: eligibleItems.length,
    createdCount: stagingUpdates.length,
    createdCategoryCount: createdCategories.length,
    skippedCount: skippedItems.length,
    plannedNewCategories,
    createdCategories,
    eligibleItems,
    skippedItems,
    transferBatchId,
    message: `${stagingUpdates.length.toLocaleString('fa-IR')} محصول جدید از سپیدار به بخش فروش ERP ارسال و ایجاد شد${
      createdCategories.length > 0
        ? ` (${createdCategories.length.toLocaleString('fa-IR')} دسته‌بندی جدید هم ساخته شد)`
        : ''
    }.`,
  };
}

/**
 * Evaluates confirmed & settled Sepidar POS sale invoices for automatic idempotent cashback grants.
 * Runs best-effort so Sepidar sync/transfer is never blocked by campaign or SMS issues.
 */
async function triggerSepidarSalesCashbackBestEffort(
  pool: Pool,
  branchId: string,
  saleSourceIds: string[],
  triggerSource: 'ingest' | 'transfer',
  actorName: string
): Promise<void> {
  const uniqueIds = Array.from(new Set(saleSourceIds.map((s) => String(s || '').trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return;

  const [salesRes, statusRes, itemMapRes, partyMapRes] = await Promise.all([
    pool.query(
      `SELECT source_id, doc_number, doc_date, raw_state_code, is_return, payload_json
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_type = 'sale_invoice'
         AND source_id = ANY($2::text[])`,
      [branchId, uniqueIds]
    ),
    pool.query(
      `SELECT raw_code, mapped_meaning
       FROM sepidar_status_mappings
       WHERE branch_id = $1 AND code_group = 'sale_state'`,
      [branchId]
    ),
    pool.query(
      `SELECT source_id, erp_record_id
       FROM sepidar_staging_records
       WHERE branch_id = $1
         AND entity_type = 'item'
         AND erp_record_id IS NOT NULL
         AND TRIM(erp_record_id) <> ''`,
      [branchId]
    ),
    pool.query(
      `SELECT source_id, payload_json
       FROM sepidar_staging_records
       WHERE branch_id = $1 AND entity_type = 'party'`,
      [branchId]
    ),
  ]);

  if (salesRes.rows.length === 0) return;

  const stateMeaningMap = new Map<string, string>();
  for (const r of statusRes.rows) {
    stateMeaningMap.set(String(r.raw_code ?? ''), String(r.mapped_meaning || 'unmapped'));
  }

  const itemToErpProduct = new Map<string, string>();
  for (const r of itemMapRes.rows) {
    itemToErpProduct.set(String(r.source_id), String(r.erp_record_id));
  }

  const partyInfoMap = new Map<string, { name: string; phone: string }>();
  for (const r of partyMapRes.rows) {
    const p = r.payload_json || {};
    const phones = Array.isArray(p.Phones) ? p.Phones : [];
    const mainPhone =
      phones.find((ph: any) => ph?.IsMain && ph?.Phone)?.Phone ||
      phones.find((ph: any) => ph?.Phone)?.Phone ||
      '';
    const name = String(p.Title || p.Name || `${p.FirstName || ''} ${p.LastName || ''}`).trim();
    partyInfoMap.set(String(r.source_id), { name, phone: String(mainPhone || '').trim() });
  }

  for (const row of salesRes.rows) {
    try {
      const p = row.payload_json || {};
      const rawState = row.raw_state_code !== null && row.raw_state_code !== undefined
        ? String(row.raw_state_code)
        : '';
      const mappedStatus = stateMeaningMap.get(rawState) || 'unmapped';
      const isReturn = Boolean(row.is_return) || Boolean(p.IsReturn);
      const remainingPriceRial = toRialInteger(p.RemainingPrice);
      const isSettled = Boolean(p.IsSettled) || remainingPriceRial <= 0;

      const partyRef =
        p.PartyRef !== undefined && p.PartyRef !== null && String(p.PartyRef).trim() !== ''
          ? String(p.PartyRef).trim()
          : '';
      const partyMeta = partyRef ? partyInfoMap.get(partyRef) : undefined;
      const customerMobile = String(p.PartyPhone || partyMeta?.phone || '').trim();
      const customerName = String(p.PartyRealName || partyMeta?.name || 'مشتری گرامی').trim();

      const rawItems = Array.isArray(p.Items) ? p.Items : [];
      const lines: Array<{ productId: string; netLineRial: number }> = [];
      for (const it of rawItems) {
        if (!it || it.IsReturn) continue;
        const itemRef = it.ItemRef !== undefined && it.ItemRef !== null ? String(it.ItemRef).trim() : '';
        if (!itemRef) continue;
        const erpProductId = itemToErpProduct.get(itemRef);
        if (!erpProductId) continue;
        // Net product line amount (excludes tax/duty when computing from Price - Discount - LoyaltyDiscount; falls back to NetPrice)
        const grossLine = toRialInteger(it.Price);
        const lineDisc = toRialInteger(it.Discount) + toRialInteger(it.LoyaltyDiscount);
        const netLine =
          grossLine > 0 ? Math.max(0, grossLine - lineDisc) : toRialInteger(it.NetPrice);
        if (netLine > 0) {
          lines.push({ productId: erpProductId, netLineRial: netLine });
        }
      }

      if (isReturn) {
        const origRefRaw =
          p.ReturnFromSaleInvoiceRef ??
          p.BaseSaleInvoiceRef ??
          p.BaseInvoiceRef ??
          p.SaleInvoiceRef ??
          null;
        const origRef = origRefRaw !== null && origRefRaw !== undefined ? String(origRefRaw).trim() : '';
        if (origRef && origRef !== '0' && origRef !== String(row.source_id).trim()) {
          await clawbackCashbackForReturn({
            branchId,
            sourceOrderId: `sepidar:${origRef}`,
            clawbackKey: `sepidar_ret:${String(row.source_id).trim()}`,
            returnRatio: 1,
            channel: 'pos_sepidar',
            actorName,
            reason: `بازپس‌گیری کش‌بک بابت فاکتور مرجوعی سپیدار ${String(row.doc_number || row.source_id)}`,
          });
        }
        continue;
      }

      if (lines.length === 0 || !customerMobile) continue;

      await evaluateAndAwardSepidarSaleInvoiceCashback({
        branchId,
        saleInvoiceId: String(row.source_id),
        docNumber: String(row.doc_number || ''),
        docDate: row.doc_date ? new Date(row.doc_date).toISOString() : null,
        isReturn,
        mappedStatus,
        isSettled,
        remainingPriceRial,
        customerMobile,
        customerName,
        lines,
        triggerSource,
        actorName,
      });
    } catch {
      // Fault-isolated per invoice
    }
  }
}




