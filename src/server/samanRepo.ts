/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent PostgreSQL Repository & Business Engine for Saman Accounting (.sda).
 *
 * STRICT ARCHITECTURAL GUARANTEES:
 * - 100% isolated from Sepidar POS (`sepidar_*`, SQL Server, `DbDasht_data`).
 * - All SQL queries are parameterized (`$1, $2, ...`).
 * - Agent API keys are NEVER stored in plaintext (only SHA-256 hash + short prefix).
 * - Installation ID is bound server-side to an explicitly confirmed ERP Branch ID.
 * - Automatic ingestion ONLY writes to `saman_*` staging tables — NEVER mutates ERP collections.
 * - Price updates to `Item.price` / `Product.purchaseCost` require explicit user approval.
 * - All monetary amounts remain strictly in Rials (never divided by 10).
 * - Units from Saman are preserved for display/traceability only (never converted).
 */

import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  getPgPool,
  getPgPoolAsync,
  getPublicBranchesFromPg,
  isPostgresModeActive,
  loadCollectionsFromPg,
  resolveBranchRecord,
  syncCollectionsDeltaToPg,
} from './pgDb.ts';
import { getSamanAgentReleaseManifest } from './samanAgentRelease.ts';
import { normalizePersianSearchParam, pgNormalizePersianSql } from './sqlPersian.ts';
import type { AuthUserLike } from '../shared/rbac.ts';
import {
  SAMAN_EMPTY_REF_PATTERN_KEY,
  SAMAN_KOL_ROLE_KEYS,
  SAMAN_KOL_ROLE_META,
  SAMAN_REF_CATEGORIES,
  SAMAN_REF_CATEGORY_META,
  SAMAN_SOURCE_ID,
  buildSamanAccountTree,
  classifySamanSanadRef,
  classifySamanSanadRefWithRules,
  compareJalaliDates,
  computeSamanDocumentLinesWithRtype,
  extractSamanRefPatternKey,
  getSamanRtypeMeta,
  isSamanTemporaryDoc,
  normalizeJalaliDateString,
  normalizeSamanAccountingCode,
  normalizeSamanText,
  parseSamanPurchaseRef,
  parseSamanRadifDate,
  type SamanAccountTreeReportResponse,
  type SamanAgentRecord,
  type SamanAuditLogEntry,
  type SamanAvailableKolOption,
  type SamanDashboardSummary,
  type SamanDateFormatHint,
  type SamanDiscoveredAccountSummary,
  type SamanDiscoveredRefPattern,
  type SamanEntityType,
  type SamanIngestBatchPayload,
  type SamanKolGroupMapping,
  type SamanKolRoleKey,
  type SamanKolRoleMappingsResponse,
  type SamanKolTransferPreview,
  type SamanLedgerApprovePricesResult,
  type SamanLedgerDocumentDetail,
  type SamanLedgerDocumentsDiagnostics,
  type SamanLedgerDocumentsReportResponse,
  type SamanLedgerDocumentSummary,
  type SamanLedgerIngestPayload,
  type SamanLedgerIngestSummary,
  type SamanLedgerLineInput,
  type SamanLedgerMatchCandidate,
  type SamanLedgerPriceProposal,
  type SamanLedgerPriceWorkspaceResponse,
  type SamanMonthlyCogsPriceEntry,
  type SamanPersonelRecord,
  type SamanPersonelReportResponse,
  type SamanPriceHistoryRecord,
  type SamanPriceProposal,
  type SamanRawInventory,
  type SamanRawRadif,
  type SamanRawSanad,
  type SamanRawTafsili,
  type SamanRawUnit,
  type SamanRefCategory,
  type SamanRefMappingRule,
  type SamanRefMappingsResponse,
  type SamanStagingRow,
  type SamanStagingStatus,
  type SamanUnifiedReportEntitySummary,
  type SamanUnifiedReportResponse,
  type SamanUnifiedReportRow,
  type SamanUnifiedReportType,
} from '../shared/samanAccounting.ts';
import type { Item, Product, ProductCategory, Supplier } from '../types.ts';
import type {
  SamanPayrollDocSummary,
  SamanPayrollLedgerSummaryResponse,
  SamanPayrollPersonRef,
  SamanPayrollVoucherLineSummary,
} from '../shared/samanPayrollCompare.ts';
import { resolveProductSupplyType } from '../shared/itemSpecs.ts';
import {
  listAccounts,
  listExternalAccountMappings,
  listSubledgers,
  logAccountingAudit,
  upsertAccount,
  upsertExternalAccountMapping,
  upsertSubledger,
} from './accountingRepo.ts';

const MAX_BATCH_SANAD = 2500;
const MAX_BATCH_RADIF = 15000;
const SYNC_LOCK_SECONDS = 90;

const primarySchemaInitialized = { ready: false };
const branchSchemaInitialized = new Set<string>();

// In-memory local preview fallback when PostgreSQL is not connected (NEVER persists plaintext keys to disk)
interface LocalSamanStore {
  agents: Array<SamanAgentRecord & { apiKeyHash: string; syncLockUntil?: number }>;
  staging: SamanStagingRow[];
  mappings: Array<{
    id: number;
    branchId: string;
    samanKind: 'raw_material' | 'purchased_product' | 'supplier';
    samanTafsiliId: string;
    samanCode: string;
    samanName: string;
    erpTargetType: 'item' | 'product' | 'supplier';
    erpTargetId: string;
    erpTargetName: string;
    erpAccountCode: string;
    matchMethod: 'accounting_code' | 'auto' | 'manual' | 'manual_confirmed';
    confirmedBy: string;
    confirmedAt: string;
  }>;
  priceHistory: SamanPriceHistoryRecord[];
  checkpoints: Array<{
    installationId: string;
    branchId: string;
    periodId: string;
    entityType: string;
    lastSanadCode: string | null;
    lastRadifSerial: string | null;
    lastBatchId: string | null;
    rowsProcessed: number;
    updatedAt: string;
  }>;
  auditLogs: SamanAuditLogEntry[];
  rawKol: Array<{
    branchId: string;
    installationId: string;
    kolCode: string;
    goroohCode: string | null;
    title: string;
    syncedAt: string;
  }>;
  rawMoin: Array<{
    branchId: string;
    installationId: string;
    kolCode: string;
    moinCode: string;
    goroohCode: string | null;
    title: string;
    syncedAt: string;
  }>;
  rawTafsili: Array<{
    branchId: string;
    installationId: string;
    tafsiliId: string;
    tafsiliCode: string | null;
    title: string;
    kolCode: string | null;
    moinCode: string | null;
    goroohCode: string | null;
    syncedAt: string;
  }>;
  rawPersonel: Array<{
    branchId: string;
    installationId: string;
    personelId: string;
    personelCode: string | null;
    fullName: string;
    nationalCode: string | null;
    mobile: string | null;
    positionTitle: string | null;
    department: string | null;
    isActive: boolean | null;
    syncedAt: string;
    rawPayload?: Record<string, unknown> | null;
  }>;
  rawSanad: Array<{
    branchId: string;
    periodId: string;
    installationId: string;
    sanadCode: string;
    sanadNumber: string | null;
    temporaryRaw: string | null;
    isTemporary: boolean;
    ref: string | null;
    ref2: string | null;
    ref3: string | null;
    flags: string | null;
    syncedAt: string;
  }>;
  rawRadif: Array<{
    branchId: string;
    periodId: string;
    installationId: string;
    radifSerial: string;
    rowOrder: number;
    sanadCode: string;
    radifId: string | null;
    goroohCode: string | null;
    kolCode: string | null;
    moinCode: string | null;
    sharh: string | null;
    qtyCount: number | null;
    unitRaw: string | null;
    rtypeRaw: string | null;
    sumRial: number;
    dateRaw: string | null;
    dateJalali: string | null;
    rateRial: number | null;
    syncedAt: string;
  }>;
  kolGroupMappings: SamanKolGroupMapping[];
  refMappings: Array<{
    branchId: string;
    patternKey: string;
    docCategory: SamanRefCategory;
    labelFa: string | null;
    updatedBy: string | null;
    updatedAt: string;
  }>;
  kolRoleMappings: Array<{
    branchId: string;
    roleKey: SamanKolRoleKey;
    kolCode: string;
    updatedBy: string | null;
    updatedAt: string;
  }>;
  disabledSanads: Array<{
    branchId: string;
    periodId: string | null;
    sanadCode: string;
    reason: string | null;
    disabledBy: string | null;
    disabledAt: string;
  }>;
  seq: number;
}

const localStore: LocalSamanStore = {
  agents: [],
  staging: [],
  mappings: [],
  priceHistory: [],
  checkpoints: [],
  auditLogs: [],
  rawKol: [],
  rawMoin: [],
  rawTafsili: [],
  rawPersonel: [],
  rawSanad: [],
  rawRadif: [],
  kolGroupMappings: [],
  refMappings: [],
  kolRoleMappings: [],
  disabledSanads: [],
  seq: 1,
};

function nextLocalId(): number {
  return localStore.seq++;
}

function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

function generateApiKey(): { rawKey: string; keyHash: string; keyPrefix: string } {
  const token = crypto.randomBytes(28).toString('base64url');
  const rawKey = `smn_${token}`;
  return {
    rawKey,
    keyHash: hashApiKey(rawKey),
    keyPrefix: rawKey.slice(0, 12),
  };
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function computeSourceHash(payload: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex').slice(0, 40);
}

function safeFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const cleaned = String(val).replace(/,/g, '').trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function safeInt(val: unknown): number | null {
  const n = safeFiniteNumber(val);
  return n !== null ? Math.trunc(n) : null;
}

function clampStr(val: unknown, maxLen: number): string {
  const s = String(val ?? '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/**
 * Provision primary PostgreSQL table for globally unique Saman agent installations & branch binding.
 */
async function ensurePrimarySamanSchema(primaryPool: Pool): Promise<void> {
  if (primarySchemaInitialized.ready) return;
  await primaryPool.query(`
    CREATE TABLE IF NOT EXISTS saman_agents (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      installation_id TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      branch_id TEXT,
      branch_name TEXT,
      branch_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
      branch_confirmed_by TEXT,
      branch_confirmed_at TIMESTAMPTZ,
      period_id TEXT,
      period_name TEXT,
      period_start_date TEXT,
      period_end_date TEXT,
      date_format_hint TEXT NOT NULL DEFAULT 'auto',
      sda_file_path TEXT NOT NULL DEFAULT '',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      is_paused BOOLEAN NOT NULL DEFAULT FALSE,
      pending_command TEXT,
      pending_command_at TIMESTAMPTZ,
      api_key_hash TEXT NOT NULL,
      api_key_prefix TEXT NOT NULL,
      api_key_rotated_at TIMESTAMPTZ,
      last_heartbeat_at TIMESTAMPTZ,
      last_sync_success_at TIMESTAMPTZ,
      last_sync_error TEXT,
      driver_info TEXT,
      agent_version TEXT,
      agent_build_hash TEXT,
      sync_interval_sec INTEGER NOT NULL DEFAULT 300,
      auto_update_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      force_update_requested_at TIMESTAMPTZ,
      last_update_status TEXT,
      last_update_message TEXT,
      last_updated_at TIMESTAMPTZ,
      machine_name TEXT,
      sync_lock_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS sync_interval_sec INTEGER NOT NULL DEFAULT 300;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS agent_build_hash TEXT;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS auto_update_enabled BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS force_update_requested_at TIMESTAMPTZ;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS last_update_status TEXT;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS last_update_message TEXT;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS last_updated_at TIMESTAMPTZ;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS sync_start_date TEXT;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS last_synced_agent_version TEXT;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS last_synced_agent_hash TEXT;
    ALTER TABLE saman_agents ADD COLUMN IF NOT EXISTS pending_command_payload TEXT;
    CREATE INDEX IF NOT EXISTS idx_saman_agents_branch ON saman_agents (branch_id);
  `);
  primarySchemaInitialized.ready = true;
}

/**
 * Provision branch-scoped PostgreSQL tables for Saman staging, mappings, checkpoints, price history, and audit logs.
 */
async function ensureBranchSamanSchema(branchPool: Pool, branchKey: string): Promise<void> {
  if (branchSchemaInitialized.has(branchKey)) return;
  await branchPool.query(`
    CREATE TABLE IF NOT EXISTS saman_sync_checkpoints (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      installation_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      period_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      last_sanad_code TEXT,
      last_radif_serial TEXT,
      last_batch_id TEXT,
      rows_processed INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (installation_id, branch_id, period_id, entity_type)
    );

    CREATE TABLE IF NOT EXISTS saman_staging_records (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      installation_id TEXT NOT NULL,
      branch_id TEXT NOT NULL,
      period_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      unique_source_key TEXT NOT NULL UNIQUE,
      sanad_code TEXT NOT NULL,
      sanad_number TEXT,
      sanad_ref TEXT,
      purchase_number TEXT,
      sanad_temporary_raw TEXT,
      is_temporary BOOLEAN NOT NULL DEFAULT FALSE,
      sanad_flags_raw TEXT,
      radif_serial TEXT NOT NULL,
      gorooh INTEGER,
      kol INTEGER,
      moin INTEGER,
      tafsili_id TEXT,
      tafsili_code TEXT,
      tafsili_name TEXT,
      supplier_tafsili_id TEXT,
      supplier_code TEXT,
      supplier_name TEXT,
      supplier_ambiguous BOOLEAN NOT NULL DEFAULT FALSE,
      cash_bank_tafsili_id TEXT,
      cash_bank_code TEXT,
      cash_bank_name TEXT,
      receivable_tafsili_id TEXT,
      receivable_code TEXT,
      receivable_name TEXT,
      matched_erp_entity_type TEXT,
      matched_erp_entity_id TEXT,
      matched_erp_entity_name TEXT,
      matched_erp_supplier_id TEXT,
      matched_erp_supplier_name TEXT,
      raw_date TEXT,
      jalali_date TEXT,
      jalali_year INTEGER,
      jalali_month INTEGER,
      date_confidence TEXT NOT NULL DEFAULT 'missing',
      quantity DOUBLE PRECISION,
      amount_rial DOUBLE PRECISION,
      unit_price_rial DOUBLE PRECISION,
      unit_label TEXT,
      rtype_raw TEXT,
      sharh TEXT,
      anbar TEXT,
      refined_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      source_hash TEXT NOT NULL,
      revision_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'new',
      review_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
      approved_by TEXT,
      approved_at TIMESTAMPTZ,
      transfer_result TEXT,
      transfer_error TEXT,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE saman_staging_records ADD COLUMN IF NOT EXISTS cash_bank_tafsili_id TEXT;
    ALTER TABLE saman_staging_records ADD COLUMN IF NOT EXISTS cash_bank_code TEXT;
    ALTER TABLE saman_staging_records ADD COLUMN IF NOT EXISTS cash_bank_name TEXT;
    ALTER TABLE saman_staging_records ADD COLUMN IF NOT EXISTS receivable_tafsili_id TEXT;
    ALTER TABLE saman_staging_records ADD COLUMN IF NOT EXISTS receivable_code TEXT;
    ALTER TABLE saman_staging_records ADD COLUMN IF NOT EXISTS receivable_name TEXT;
    CREATE INDEX IF NOT EXISTS idx_saman_staging_branch_period ON saman_staging_records (branch_id, period_id, entity_type);
    CREATE INDEX IF NOT EXISTS idx_saman_staging_status ON saman_staging_records (status);
    CREATE INDEX IF NOT EXISTS idx_saman_staging_sanad ON saman_staging_records (sanad_code, radif_serial);
    CREATE INDEX IF NOT EXISTS idx_saman_staging_jalali ON saman_staging_records (jalali_year, jalali_month, jalali_date);

    CREATE TABLE IF NOT EXISTS saman_entity_mappings (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      saman_kind TEXT NOT NULL,
      saman_tafsili_id TEXT NOT NULL,
      saman_code TEXT,
      saman_name TEXT,
      erp_target_type TEXT NOT NULL,
      erp_target_id TEXT NOT NULL,
      erp_target_name TEXT,
      erp_account_code TEXT,
      match_method TEXT NOT NULL DEFAULT 'manual',
      confirmed_by TEXT NOT NULL,
      confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, saman_kind, saman_tafsili_id)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_mappings_branch ON saman_entity_mappings (branch_id, saman_kind);

    CREATE TABLE IF NOT EXISTS saman_price_history (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      period_id TEXT NOT NULL,
      staging_id BIGINT REFERENCES saman_staging_records(id) ON DELETE SET NULL,
      erp_target_type TEXT NOT NULL,
      erp_target_id TEXT NOT NULL,
      erp_target_name TEXT,
      erp_account_id TEXT,
      item_kind TEXT NOT NULL,
      unit_price_rial DOUBLE PRECISION NOT NULL,
      purchase_date_jalali TEXT,
      jalali_year INTEGER,
      jalali_month INTEGER,
      sanad_code TEXT NOT NULL,
      radif_serial TEXT NOT NULL,
      purchase_number TEXT,
      sanad_ref TEXT,
      supplier_code TEXT,
      supplier_name TEXT,
      matched_erp_supplier_id TEXT,
      quantity DOUBLE PRECISION NOT NULL,
      amount_rial DOUBLE PRECISION NOT NULL,
      unit_label TEXT,
      applied_to_current_price BOOLEAN NOT NULL DEFAULT FALSE,
      approved_by TEXT NOT NULL,
      approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      source_status TEXT NOT NULL DEFAULT 'approved',
      notes TEXT,
      UNIQUE (branch_id, period_id, erp_target_type, erp_target_id, sanad_code, radif_serial)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_price_hist_target ON saman_price_history (branch_id, erp_target_type, erp_target_id);
    CREATE INDEX IF NOT EXISTS idx_saman_price_hist_month ON saman_price_history (branch_id, period_id, jalali_year, jalali_month);

    CREATE TABLE IF NOT EXISTS saman_audit_logs (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      installation_id TEXT,
      branch_id TEXT,
      period_id TEXT,
      action TEXT NOT NULL,
      actor_username TEXT NOT NULL,
      actor_full_name TEXT,
      sanad_code TEXT,
      sanad_ref TEXT,
      entity_type TEXT,
      status TEXT NOT NULL DEFAULT 'success',
      message TEXT NOT NULL,
      details JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_saman_audit_created ON saman_audit_logs (created_at DESC);

    CREATE TABLE IF NOT EXISTS saman_raw_kol (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      kol_code TEXT NOT NULL,
      gorooh_code TEXT,
      title TEXT NOT NULL DEFAULT '',
      raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, installation_id, kol_code)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_raw_kol_branch ON saman_raw_kol (branch_id, kol_code);

    CREATE TABLE IF NOT EXISTS saman_raw_moin (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      kol_code TEXT NOT NULL,
      moin_code TEXT NOT NULL,
      gorooh_code TEXT,
      title TEXT NOT NULL DEFAULT '',
      raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, installation_id, kol_code, moin_code)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_raw_moin_branch ON saman_raw_moin (branch_id, kol_code, moin_code);

    CREATE TABLE IF NOT EXISTS saman_raw_tafsili (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      tafsili_id TEXT NOT NULL,
      tafsili_code TEXT,
      title TEXT NOT NULL DEFAULT '',
      kol_code TEXT,
      moin_code TEXT,
      gorooh_code TEXT,
      raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, installation_id, tafsili_id)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_raw_tafsili_branch ON saman_raw_tafsili (branch_id, kol_code, moin_code);
    CREATE INDEX IF NOT EXISTS idx_saman_raw_tafsili_id ON saman_raw_tafsili (branch_id, tafsili_id);

    CREATE TABLE IF NOT EXISTS saman_raw_personel (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      personel_id TEXT NOT NULL,
      personel_code TEXT,
      full_name TEXT NOT NULL DEFAULT '',
      national_code TEXT,
      mobile TEXT,
      position_title TEXT,
      department TEXT,
      is_active BOOLEAN,
      raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, installation_id, personel_id)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_raw_personel_branch ON saman_raw_personel (branch_id, personel_code);

    CREATE TABLE IF NOT EXISTS saman_raw_sanad (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      period_id TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      sanad_code TEXT NOT NULL,
      sanad_number TEXT,
      temporary_raw TEXT,
      is_temporary BOOLEAN NOT NULL DEFAULT FALSE,
      ref TEXT,
      ref2 TEXT,
      ref3 TEXT,
      flags TEXT,
      raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, period_id, installation_id, sanad_code)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_raw_sanad_branch_period ON saman_raw_sanad (branch_id, period_id, is_temporary, sanad_code);

    CREATE TABLE IF NOT EXISTS saman_disabled_sanad (
      branch_id TEXT NOT NULL,
      period_id TEXT NOT NULL DEFAULT '',
      sanad_code TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      disabled_by TEXT NOT NULL DEFAULT '',
      disabled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (branch_id, period_id, sanad_code)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_disabled_sanad_branch ON saman_disabled_sanad (branch_id, sanad_code);

    CREATE TABLE IF NOT EXISTS saman_raw_radif (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      period_id TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      radif_serial TEXT NOT NULL,
      row_order INTEGER NOT NULL DEFAULT 0,
      sanad_code TEXT NOT NULL,
      radif_id TEXT,
      gorooh_code TEXT,
      kol_code TEXT,
      moin_code TEXT,
      sharh TEXT,
      qty_count NUMERIC(18, 4),
      unit_raw TEXT,
      rtype_raw TEXT,
      sum_rial NUMERIC(20, 2) NOT NULL DEFAULT 0,
      date_raw TEXT,
      date_jalali TEXT,
      rate_rial NUMERIC(20, 2),
      raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, period_id, installation_id, radif_serial)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_raw_radif_sanad ON saman_raw_radif (branch_id, period_id, sanad_code, row_order);
    CREATE INDEX IF NOT EXISTS idx_saman_raw_radif_date ON saman_raw_radif (branch_id, period_id, date_jalali);

    CREATE TABLE IF NOT EXISTS saman_ref_mappings (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      pattern_key TEXT NOT NULL,
      doc_category TEXT NOT NULL CHECK (
        doc_category IN (
          'purchase',
          'sale',
          'sale_return',
          'purchase_return',
          'warehouse_in',
          'warehouse_out',
          'payroll',
          'general'
        )
      ),
      label_fa TEXT NULL,
      updated_by TEXT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, pattern_key)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_ref_mappings_branch
      ON saman_ref_mappings (branch_id, doc_category);

    CREATE TABLE IF NOT EXISTS saman_kol_role_mappings (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'saman',
      branch_id TEXT NOT NULL,
      role_key TEXT NOT NULL CHECK (
        role_key IN (
          'purchase_raw_material',
          'purchase_finished_product',
          'expense_payroll',
          'expense_other',
          'supplier',
          'customer',
          'sales_revenue',
          'bank',
          'cash'
        )
      ),
      kol_code TEXT NOT NULL,
      updated_by TEXT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (branch_id, role_key, kol_code)
    );
    CREATE INDEX IF NOT EXISTS idx_saman_kol_role_mappings_branch
      ON saman_kol_role_mappings (branch_id, role_key);
  `);
  branchSchemaInitialized.add(branchKey);
}

/**
 * Wipes ONLY raw Saman ledger tables for the active branch/period (`saman_raw_sanad`, `saman_raw_radif`),
 * active branch reference tables (`saman_raw_kol`, `saman_raw_moin`, `saman_raw_tafsili`, `saman_raw_personel`),
 * and `saman_sync_checkpoints`.
 *
 * STRICTLY PRESERVES:
 * - `saman_ref_mappings`
 * - `saman_kol_role_mappings`
 * - `saman_kol_group_mappings`
 * - `saman_entity_mappings`
 * - `saman_price_history`
 */
export async function wipeSamanRawTablesForScope(params: {
  branchId: string;
  periodId?: string | null;
  installationId?: string | null;
  reason: string;
  actorUsername?: string;
  actorFullName?: string | null;
}): Promise<{
  wipedSanad: number;
  wipedRadif: number;
  wipedKol: number;
  wipedMoin: number;
  wipedTafsili: number;
  wipedPersonel: number;
  wipedCheckpoints: number;
}> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const effectivePeriodId = (params.periodId || '').trim();
  const installationId = (params.installationId || '').trim();

  let wipedSanad = 0;
  let wipedRadif = 0;
  let wipedKol = 0;
  let wipedMoin = 0;
  let wipedTafsili = 0;
  let wipedPersonel = 0;
  let wipedCheckpoints = 0;

  if (ctx.pg && ctx.branchPool) {
    const client = await ctx.branchPool.connect();
    try {
      await client.query('BEGIN');
      if (effectivePeriodId) {
        const rRad = await client.query(
          `DELETE FROM saman_raw_radif WHERE branch_id = $1 AND period_id = $2`,
          [ctx.resolvedBranchId, effectivePeriodId]
        );
        wipedRadif = rRad.rowCount || 0;
        const rSan = await client.query(
          `DELETE FROM saman_raw_sanad WHERE branch_id = $1 AND period_id = $2`,
          [ctx.resolvedBranchId, effectivePeriodId]
        );
        wipedSanad = rSan.rowCount || 0;
      } else {
        const rRad = await client.query(`DELETE FROM saman_raw_radif WHERE branch_id = $1`, [
          ctx.resolvedBranchId,
        ]);
        wipedRadif = rRad.rowCount || 0;
        const rSan = await client.query(`DELETE FROM saman_raw_sanad WHERE branch_id = $1`, [
          ctx.resolvedBranchId,
        ]);
        wipedSanad = rSan.rowCount || 0;
      }

      const rKol = await client.query(`DELETE FROM saman_raw_kol WHERE branch_id = $1`, [
        ctx.resolvedBranchId,
      ]);
      wipedKol = rKol.rowCount || 0;
      const rMoin = await client.query(`DELETE FROM saman_raw_moin WHERE branch_id = $1`, [
        ctx.resolvedBranchId,
      ]);
      wipedMoin = rMoin.rowCount || 0;
      const rTaf = await client.query(`DELETE FROM saman_raw_tafsili WHERE branch_id = $1`, [
        ctx.resolvedBranchId,
      ]);
      wipedTafsili = rTaf.rowCount || 0;
      const rPer = await client.query(`DELETE FROM saman_raw_personel WHERE branch_id = $1`, [
        ctx.resolvedBranchId,
      ]);
      wipedPersonel = rPer.rowCount || 0;

      if (installationId) {
        const rCp = await client.query(
          `DELETE FROM saman_sync_checkpoints WHERE installation_id = $1`,
          [installationId]
        );
        wipedCheckpoints = rCp.rowCount || 0;
      } else {
        const rCp = await client.query(
          `DELETE FROM saman_sync_checkpoints WHERE branch_id = $1 AND ($2 = '' OR period_id = $2)`,
          [ctx.resolvedBranchId, effectivePeriodId]
        );
        wipedCheckpoints = rCp.rowCount || 0;
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } else {
    const beforeSan = localStore.rawSanad.length;
    localStore.rawSanad = localStore.rawSanad.filter(
      (s) =>
        !(
          s.branchId === ctx.resolvedBranchId &&
          (!effectivePeriodId || s.periodId === effectivePeriodId)
        )
    );
    wipedSanad = beforeSan - localStore.rawSanad.length;

    const beforeRad = localStore.rawRadif.length;
    localStore.rawRadif = localStore.rawRadif.filter(
      (r) =>
        !(
          r.branchId === ctx.resolvedBranchId &&
          (!effectivePeriodId || r.periodId === effectivePeriodId)
        )
    );
    wipedRadif = beforeRad - localStore.rawRadif.length;

    const beforeKol = localStore.rawKol.length;
    localStore.rawKol = localStore.rawKol.filter((x) => x.branchId !== ctx.resolvedBranchId);
    wipedKol = beforeKol - localStore.rawKol.length;

    const beforeMoin = localStore.rawMoin.length;
    localStore.rawMoin = localStore.rawMoin.filter((x) => x.branchId !== ctx.resolvedBranchId);
    wipedMoin = beforeMoin - localStore.rawMoin.length;

    const beforeTaf = localStore.rawTafsili.length;
    localStore.rawTafsili = localStore.rawTafsili.filter((x) => x.branchId !== ctx.resolvedBranchId);
    wipedTafsili = beforeTaf - localStore.rawTafsili.length;

    const beforePer = localStore.rawPersonel.length;
    localStore.rawPersonel = localStore.rawPersonel.filter((x) => x.branchId !== ctx.resolvedBranchId);
    wipedPersonel = beforePer - localStore.rawPersonel.length;

    const beforeCp = localStore.checkpoints.length;
    localStore.checkpoints = localStore.checkpoints.filter((c) =>
      installationId
        ? c.installationId !== installationId
        : !(c.branchId === ctx.resolvedBranchId && (!effectivePeriodId || c.periodId === effectivePeriodId))
    );
    wipedCheckpoints = beforeCp - localStore.checkpoints.length;
  }

  const summary = {
    wipedSanad,
    wipedRadif,
    wipedKol,
    wipedMoin,
    wipedTafsili,
    wipedPersonel,
    wipedCheckpoints,
  };

  await logSamanAudit({
    installationId: installationId || null,
    branchId: ctx.resolvedBranchId,
    periodId: effectivePeriodId || null,
    action: 'saman_raw_tables_wiped',
    actorUsername: params.actorUsername || 'system',
    actorFullName: params.actorFullName || null,
    status: 'success',
    message: `پاکسازی جداول خام سامان (${params.reason}) انجام شد؛ نگاشت‌ها، تطبیق کالا و تاریخچه قیمت حفظ گردید (سند: ${wipedSanad}، ردیف: ${wipedRadif}، کل: ${wipedKol}، معین: ${wipedMoin}، تفصیلی: ${wipedTafsili}، پرسنل: ${wipedPersonel}).`,
    details: { reason: params.reason, ...summary },
  });

  return summary;
}

async function getPrimaryAndBranchPools(branchId?: string): Promise<{
  pg: boolean;
  primaryPool: Pool | null;
  branchPool: Pool | null;
  resolvedBranchId: string;
  resolvedBranchName: string;
}> {
  if (!isPostgresModeActive()) {
    return {
      pg: false,
      primaryPool: null,
      branchPool: null,
      resolvedBranchId: branchId || 'branch-1',
      resolvedBranchName: branchId === 'branch-2' ? 'شعبه دوم' : 'شعبه مرکزی گاتان',
    };
  }
  const primaryPool = getPgPool();
  if (!primaryPool) {
    return {
      pg: false,
      primaryPool: null,
      branchPool: null,
      resolvedBranchId: branchId || 'branch-1',
      resolvedBranchName: 'شعبه مرکزی گاتان',
    };
  }
  await ensurePrimarySamanSchema(primaryPool);
  const branchRec = await resolveBranchRecord(branchId);
  const branchPool = (await getPgPoolAsync(branchRec.id)) || primaryPool;
  await ensureBranchSamanSchema(branchPool, branchRec.id);
  return {
    pg: true,
    primaryPool,
    branchPool,
    resolvedBranchId: branchRec.id,
    resolvedBranchName: branchRec.name,
  };
}

function mapAgentRow(row: any): SamanAgentRecord {
  const lastHbIso = row.last_heartbeat_at ? new Date(row.last_heartbeat_at).toISOString() : null;
  const online = Boolean(lastHbIso && Date.now() - new Date(lastHbIso).getTime() <= 3 * 60 * 1000);
  return {
    id: String(row.id),
    installationId: String(row.installation_id),
    label: String(row.label),
    branchId: row.branch_id ? String(row.branch_id) : null,
    branchName: row.branch_name ? String(row.branch_name) : null,
    branchConfirmed: Boolean(row.branch_confirmed),
    branchConfirmedBy: row.branch_confirmed_by ? String(row.branch_confirmed_by) : null,
    branchConfirmedAt: row.branch_confirmed_at ? new Date(row.branch_confirmed_at).toISOString() : null,
    periodId: row.period_id ? String(row.period_id) : null,
    periodName: row.period_name ? String(row.period_name) : null,
    periodStartDate: row.period_start_date ? String(row.period_start_date) : null,
    periodEndDate: row.period_end_date ? String(row.period_end_date) : null,
    syncStartDate: row.sync_start_date
      ? String(row.sync_start_date)
      : row.period_start_date
        ? String(row.period_start_date)
        : null,
    dateFormatHint: (row.date_format_hint || 'auto') as SamanDateFormatHint,
    sdaFilePath: String(row.sda_file_path || ''),
    syncIntervalSec: Math.max(30, Number(row.sync_interval_sec || 300)),
    isActive: row.is_active !== false,
    isPaused: Boolean(row.is_paused),
    online,
    pendingCommand: row.pending_command ? (String(row.pending_command) as SamanAgentRecord['pendingCommand']) : null,
    pendingCommandPayload: (() => {
      if (!row.pending_command_payload) return null;
      if (typeof row.pending_command_payload === 'object') {
        return row.pending_command_payload as Record<string, unknown>;
      }
      try {
        const parsed = JSON.parse(String(row.pending_command_payload));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    })(),
    pendingCommandAt: row.pending_command_at ? new Date(row.pending_command_at).toISOString() : null,
    apiKeyPrefix: String(row.api_key_prefix || ''),
    apiKeyRotatedAt: row.api_key_rotated_at ? new Date(row.api_key_rotated_at).toISOString() : null,
    lastHeartbeatAt: lastHbIso,
    lastSyncSuccessAt: row.last_sync_success_at ? new Date(row.last_sync_success_at).toISOString() : null,
    lastSyncError: row.last_sync_error ? String(row.last_sync_error) : null,
    driverInfo: row.driver_info ? String(row.driver_info) : null,
    agentVersion: row.agent_version ? String(row.agent_version) : null,
    agentBuildHash: row.agent_build_hash ? String(row.agent_build_hash) : null,
    autoUpdateEnabled: Boolean(row.auto_update_enabled),
    forceUpdateRequestedAt: row.force_update_requested_at ? new Date(row.force_update_requested_at).toISOString() : null,
    lastUpdateStatus: row.last_update_status
      ? (String(row.last_update_status) as SamanAgentRecord['lastUpdateStatus'])
      : null,
    lastUpdateMessage: row.last_update_message ? String(row.last_update_message) : null,
    lastUpdatedAt: row.last_updated_at ? new Date(row.last_updated_at).toISOString() : null,
    machineName: row.machine_name ? String(row.machine_name) : null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

function mapStagingRow(row: any): SamanStagingRow {
  return {
    id: Number(row.id),
    source: SAMAN_SOURCE_ID,
    installationId: String(row.installation_id),
    branchId: String(row.branch_id),
    periodId: String(row.period_id),
    entityType: String(row.entity_type) as SamanEntityType,
    uniqueSourceKey: String(row.unique_source_key),
    sanadCode: String(row.sanad_code),
    sanadNumber: row.sanad_number ? String(row.sanad_number) : null,
    sanadRef: row.sanad_ref ? String(row.sanad_ref) : null,
    purchaseNumber: row.purchase_number ? String(row.purchase_number) : null,
    sanadTemporaryRaw: row.sanad_temporary_raw !== null && row.sanad_temporary_raw !== undefined ? String(row.sanad_temporary_raw) : null,
    isTemporary: Boolean(row.is_temporary),
    sanadFlagsRaw: row.sanad_flags_raw !== null && row.sanad_flags_raw !== undefined ? String(row.sanad_flags_raw) : null,
    radifSerial: String(row.radif_serial),
    gorooh: row.gorooh !== null && row.gorooh !== undefined ? Number(row.gorooh) : null,
    kol: row.kol !== null && row.kol !== undefined ? Number(row.kol) : null,
    moin: row.moin !== null && row.moin !== undefined ? Number(row.moin) : null,
    tafsiliId: row.tafsili_id ? String(row.tafsili_id) : null,
    tafsiliCode: row.tafsili_code ? String(row.tafsili_code) : null,
    tafsiliName: row.tafsili_name ? String(row.tafsili_name) : null,
    supplierTafsiliId: row.supplier_tafsili_id ? String(row.supplier_tafsili_id) : null,
    supplierCode: row.supplier_code ? String(row.supplier_code) : null,
    supplierName: row.supplier_name ? String(row.supplier_name) : null,
    supplierAmbiguous: Boolean(row.supplier_ambiguous),
    cashBankTafsiliId: row.cash_bank_tafsili_id ? String(row.cash_bank_tafsili_id) : null,
    cashBankCode: row.cash_bank_code ? String(row.cash_bank_code) : null,
    cashBankName: row.cash_bank_name ? String(row.cash_bank_name) : null,
    receivableTafsiliId: row.receivable_tafsili_id ? String(row.receivable_tafsili_id) : null,
    receivableCode: row.receivable_code ? String(row.receivable_code) : null,
    receivableName: row.receivable_name ? String(row.receivable_name) : null,
    matchedErpEntityType: row.matched_erp_entity_type ? (String(row.matched_erp_entity_type) as 'item' | 'product') : null,
    matchedErpEntityId: row.matched_erp_entity_id ? String(row.matched_erp_entity_id) : null,
    matchedErpEntityName: row.matched_erp_entity_name ? String(row.matched_erp_entity_name) : null,
    matchedErpSupplierId: row.matched_erp_supplier_id ? String(row.matched_erp_supplier_id) : null,
    matchedErpSupplierName: row.matched_erp_supplier_name ? String(row.matched_erp_supplier_name) : null,
    rawDate: row.raw_date ? String(row.raw_date) : null,
    jalaliDate: row.jalali_date ? String(row.jalali_date) : null,
    jalaliYear: row.jalali_year !== null && row.jalali_year !== undefined ? Number(row.jalali_year) : null,
    jalaliMonth: row.jalali_month !== null && row.jalali_month !== undefined ? Number(row.jalali_month) : null,
    dateConfidence: (row.date_confidence || 'missing') as SamanStagingRow['dateConfidence'],
    quantity: row.quantity !== null && row.quantity !== undefined ? Number(row.quantity) : null,
    amountRial: row.amount_rial !== null && row.amount_rial !== undefined ? Number(row.amount_rial) : null,
    unitPriceRial: row.unit_price_rial !== null && row.unit_price_rial !== undefined ? Number(row.unit_price_rial) : null,
    unitLabel: row.unit_label ? String(row.unit_label) : null,
    rtypeRaw: row.rtype_raw !== null && row.rtype_raw !== undefined ? String(row.rtype_raw) : null,
    sharh: row.sharh ? String(row.sharh) : null,
    anbar: row.anbar ? String(row.anbar) : null,
    sourceHash: String(row.source_hash || ''),
    revisionCount: Number(row.revision_count || 1),
    status: String(row.status || 'new') as SamanStagingStatus,
    reviewReasons: Array.isArray(row.review_reasons) ? row.review_reasons.map(String) : [],
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    approvedAt: row.approved_at ? new Date(row.approved_at).toISOString() : null,
    transferResult: row.transfer_result ? String(row.transfer_result) : null,
    transferError: row.transfer_error ? String(row.transfer_error) : null,
    receivedAt: row.received_at ? new Date(row.received_at).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

function mapPriceHistoryRow(row: any): SamanPriceHistoryRecord {
  return {
    id: Number(row.id),
    source: SAMAN_SOURCE_ID,
    branchId: String(row.branch_id),
    periodId: String(row.period_id),
    erpTargetType: String(row.erp_target_type) as 'item' | 'product',
    erpTargetId: String(row.erp_target_id),
    erpTargetName: row.erp_target_name ? String(row.erp_target_name) : null,
    erpAccountId: row.erp_account_id ? String(row.erp_account_id) : null,
    itemKind: String(row.item_kind) as 'raw_material' | 'purchased_product',
    unitPriceRial: Number(row.unit_price_rial || 0),
    purchaseDateJalali: row.purchase_date_jalali ? String(row.purchase_date_jalali) : null,
    jalaliYear: row.jalali_year !== null && row.jalali_year !== undefined ? Number(row.jalali_year) : null,
    jalaliMonth: row.jalali_month !== null && row.jalali_month !== undefined ? Number(row.jalali_month) : null,
    sanadCode: String(row.sanad_code),
    radifSerial: String(row.radif_serial),
    purchaseNumber: row.purchase_number ? String(row.purchase_number) : null,
    sanadRef: row.sanad_ref ? String(row.sanad_ref) : null,
    supplierCode: row.supplier_code ? String(row.supplier_code) : null,
    supplierName: row.supplier_name ? String(row.supplier_name) : null,
    matchedErpSupplierId: row.matched_erp_supplier_id ? String(row.matched_erp_supplier_id) : null,
    quantity: Number(row.quantity || 0),
    amountRial: Number(row.amount_rial || 0),
    unitLabel: row.unit_label ? String(row.unit_label) : null,
    appliedToCurrentPrice: Boolean(row.applied_to_current_price),
    approvedBy: String(row.approved_by || ''),
    approvedAt: row.approved_at ? new Date(row.approved_at).toISOString() : new Date().toISOString(),
    sourceStatus: String(row.source_status || 'approved'),
    notes: row.notes ? String(row.notes) : null,
  };
}

export async function logSamanAudit(entry: {
  installationId?: string | null;
  branchId?: string | null;
  periodId?: string | null;
  action: string;
  actorUsername: string;
  actorFullName?: string | null;
  sanadCode?: string | null;
  sanadRef?: string | null;
  entityType?: string | null;
  status: 'success' | 'warning' | 'error';
  message: string;
  details?: Record<string, unknown> | null;
}): Promise<void> {
  const ctx = await getPrimaryAndBranchPools(entry.branchId || undefined);
  if (!ctx.pg || !ctx.branchPool) {
    localStore.auditLogs.unshift({
      id: nextLocalId(),
      source: SAMAN_SOURCE_ID,
      installationId: entry.installationId || null,
      branchId: entry.branchId || ctx.resolvedBranchId,
      periodId: entry.periodId || null,
      action: entry.action,
      actorUsername: entry.actorUsername,
      actorFullName: entry.actorFullName || null,
      sanadCode: entry.sanadCode || null,
      sanadRef: entry.sanadRef || null,
      entityType: entry.entityType || null,
      status: entry.status,
      message: entry.message,
      details: entry.details || null,
      createdAt: new Date().toISOString(),
    });
    if (localStore.auditLogs.length > 500) {
      localStore.auditLogs.length = 500;
    }
    return;
  }

  await ctx.branchPool.query(
    `INSERT INTO saman_audit_logs
      (source, installation_id, branch_id, period_id, action, actor_username, actor_full_name,
       sanad_code, sanad_ref, entity_type, status, message, details)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`,
    [
      SAMAN_SOURCE_ID,
      entry.installationId || null,
      entry.branchId || ctx.resolvedBranchId,
      entry.periodId || null,
      entry.action,
      entry.actorUsername,
      entry.actorFullName || null,
      entry.sanadCode || null,
      entry.sanadRef || null,
      entry.entityType || null,
      entry.status,
      clampStr(entry.message, 500),
      entry.details ? JSON.stringify(entry.details) : null,
    ]
  );
}

// ==================== 1. AGENT MANAGEMENT & SERVER-SIDE BRANCH BINDING ====================

export async function listSamanAgents(branchId?: string): Promise<SamanAgentRecord[]> {
  const ctx = await getPrimaryAndBranchPools(branchId);
  if (!ctx.pg || !ctx.primaryPool) {
    return localStore.agents
      .filter((a) => !branchId || !a.branchId || a.branchId === branchId)
      .map(({ apiKeyHash: _h, syncLockUntil: _l, ...rest }) => rest);
  }
  const { rows } = branchId
    ? await ctx.primaryPool.query(
        `SELECT * FROM saman_agents WHERE branch_id IS NULL OR branch_id = $1 ORDER BY created_at DESC`,
        [branchId]
      )
    : await ctx.primaryPool.query(`SELECT * FROM saman_agents ORDER BY created_at DESC`);
  return rows.map(mapAgentRow);
}

export async function createSamanAgent(params: {
  label: string;
  sdaFilePath?: string;
  dateFormatHint?: SamanDateFormatHint;
  actor: AuthUserLike;
}): Promise<{ agent: SamanAgentRecord; rawApiKey: string }> {
  const ctx = await getPrimaryAndBranchPools();
  const id = `smn-agent-${crypto.randomBytes(6).toString('hex')}`;
  const installationId = `saman-win-${crypto.randomBytes(6).toString('hex')}`;
  const { rawKey, keyHash, keyPrefix } = generateApiKey();
  const label = clampStr(params.label || 'عامل ویندوزی Saman', 120);
  const sdaFilePath = clampStr(params.sdaFilePath || '', 500);
  const dateFormatHint: SamanDateFormatHint = params.dateFormatHint || 'auto';
  const nowIso = new Date().toISOString();

  if (!ctx.pg || !ctx.primaryPool) {
    const rec: SamanAgentRecord & { apiKeyHash: string } = {
      id,
      installationId,
      label,
      branchId: null,
      branchName: null,
      branchConfirmed: false,
      branchConfirmedBy: null,
      branchConfirmedAt: null,
      periodId: null,
      periodName: null,
      periodStartDate: null,
      periodEndDate: null,
      syncStartDate: null,
      dateFormatHint,
      sdaFilePath,
      syncIntervalSec: 300,
      isActive: true,
      isPaused: false,
      online: false,
      pendingCommand: null,
      pendingCommandPayload: null,
      pendingCommandAt: null,
      apiKeyHash: keyHash,
      apiKeyPrefix: keyPrefix,
      apiKeyRotatedAt: nowIso,
      lastHeartbeatAt: null,
      lastSyncSuccessAt: null,
      lastSyncError: null,
      driverInfo: null,
      agentVersion: null,
      agentBuildHash: null,
      autoUpdateEnabled: false,
      forceUpdateRequestedAt: null,
      lastUpdateStatus: null,
      lastUpdateMessage: null,
      lastUpdatedAt: null,
      machineName: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    localStore.agents.unshift(rec);
    const { apiKeyHash: _h, ...agent } = rec;
    await logSamanAudit({
      installationId,
      action: 'agent_created',
      actorUsername: params.actor.username || 'admin',
      actorFullName: params.actor.fullName || params.actor.name || null,
      status: 'success',
      message: `نصب جدید عامل ویندوزی Saman با عنوان «${label}» ایجاد شد (در انتظار تأیید شعبه).`,
    });
    return { agent, rawApiKey: rawKey };
  }

  const { rows } = await ctx.primaryPool.query(
    `INSERT INTO saman_agents
      (id, source, installation_id, label, sda_file_path, date_format_hint, api_key_hash, api_key_prefix, api_key_rotated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
     RETURNING *`,
    [id, SAMAN_SOURCE_ID, installationId, label, sdaFilePath, dateFormatHint, keyHash, keyPrefix]
  );

  const agent = mapAgentRow(rows[0]);
  await logSamanAudit({
    installationId,
    action: 'agent_created',
    actorUsername: params.actor.username || 'admin',
    actorFullName: params.actor.fullName || params.actor.name || null,
    status: 'success',
    message: `نصب جدید عامل ویندوزی Saman با عنوان «${label}» ایجاد شد (در انتظار تأیید شعبه).`,
  });
  return { agent, rawApiKey: rawKey };
}

export async function rotateSamanAgentApiKey(
  installationId: string,
  actor: AuthUserLike
): Promise<{ agent: SamanAgentRecord; rawApiKey: string }> {
  const ctx = await getPrimaryAndBranchPools();
  const { rawKey, keyHash, keyPrefix } = generateApiKey();
  const nowIso = new Date().toISOString();

  if (!ctx.pg || !ctx.primaryPool) {
    const found = localStore.agents.find((a) => a.installationId === installationId);
    if (!found) throw new Error('شناسه نصب عامل Saman یافت نشد.');
    found.apiKeyHash = keyHash;
    found.apiKeyPrefix = keyPrefix;
    found.apiKeyRotatedAt = nowIso;
    found.updatedAt = nowIso;
    const { apiKeyHash: _h, syncLockUntil: _l, ...agent } = found;
    await logSamanAudit({
      installationId,
      branchId: agent.branchId,
      action: 'api_key_rotated',
      actorUsername: actor.username || 'admin',
      actorFullName: actor.fullName || actor.name || null,
      status: 'success',
      message: 'کلید API اختصاصی عامل ویندوزی Saman با موفقیت چرخش داده شد.',
    });
    return { agent, rawApiKey: rawKey };
  }

  const { rows } = await ctx.primaryPool.query(
    `UPDATE saman_agents
     SET api_key_hash = $1, api_key_prefix = $2, api_key_rotated_at = NOW(), updated_at = NOW()
     WHERE installation_id = $3
     RETURNING *`,
    [keyHash, keyPrefix, installationId]
  );
  if (rows.length === 0) throw new Error('شناسه نصب عامل Saman یافت نشد.');
  const agent = mapAgentRow(rows[0]);
  await logSamanAudit({
    installationId,
    branchId: agent.branchId,
    action: 'api_key_rotated',
    actorUsername: actor.username || 'admin',
    actorFullName: actor.fullName || actor.name || null,
    status: 'success',
    message: 'کلید API اختصاصی عامل ویندوزی Saman با موفقیت چرخش داده شد.',
  });
  return { agent, rawApiKey: rawKey };
}

/**
 * Binds an installation ID to a confirmed ERP Branch ID & financial Period.
 * Ingestion is strictly blocked until `branchConfirmed === true`.
 */
export async function configureSamanAgentBinding(params: {
  installationId: string;
  label?: string;
  branchId: string;
  branchName?: string;
  confirmBranch: boolean;
  periodId: string;
  periodName?: string;
  periodStartDate?: string | null;
  periodEndDate?: string | null;
  sdaFilePath?: string;
  dateFormatHint?: SamanDateFormatHint;
  resetCheckpoints?: boolean;
  triggerSyncNow?: boolean;
  actor: AuthUserLike;
}): Promise<SamanAgentRecord> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const resolvedBranchId = ctx.pg ? ctx.resolvedBranchId : params.branchId;
  const resolvedBranchName = params.branchName || ctx.resolvedBranchName;
  const rawStart = typeof params.periodStartDate === 'string' ? params.periodStartDate.trim() : '';
  const rawEnd = typeof params.periodEndDate === 'string' ? params.periodEndDate.trim() : '';
  const startNorm = rawStart ? normalizeJalaliDateString(rawStart) : null;
  const endNorm = rawEnd ? normalizeJalaliDateString(rawEnd) : null;
  if (rawStart && !startNorm) {
    throw new Error('فرمت تاریخ شروع انتقال معتبر نیست. لطفاً به صورت شمسی وارد کنید (مثال: 1405/01/01).');
  }
  if (rawEnd && !endNorm) {
    throw new Error('فرمت تاریخ پایان انتقال معتبر نیست. لطفاً به صورت شمسی وارد کنید (مثال: 1405/12/29).');
  }
  if (startNorm && endNorm) {
    const cmp = compareJalaliDates(startNorm, endNorm);
    if (cmp !== null && cmp > 0) {
      throw new Error('تاریخ شروع انتقال نمی‌تواند بعد از تاریخ پایان انتقال باشد.');
    }
  }
  const actorName = params.actor.fullName || params.actor.name || params.actor.username || 'admin';
  const nowIso = new Date().toISOString();

  if (!ctx.pg || !ctx.primaryPool) {
    const found = localStore.agents.find((a) => a.installationId === params.installationId);
    if (!found) throw new Error('شناسه نصب عامل Saman یافت نشد.');
    const datesChanged = found.periodStartDate !== startNorm || found.periodEndDate !== endNorm;
    const periodChanged = found.periodId !== clampStr(params.periodId, 64);
    if (params.label) found.label = clampStr(params.label, 120);
    found.branchId = resolvedBranchId;
    found.branchName = resolvedBranchName;
    if (params.confirmBranch) {
      found.branchConfirmed = true;
      found.branchConfirmedBy = actorName;
      found.branchConfirmedAt = nowIso;
    }
    found.periodId = clampStr(params.periodId, 64);
    found.periodName = clampStr(params.periodName || params.periodId, 120);
    found.periodStartDate = startNorm;
    found.periodEndDate = endNorm;
    found.syncStartDate = startNorm;
    if (params.sdaFilePath !== undefined) found.sdaFilePath = clampStr(params.sdaFilePath, 500);
    if (params.dateFormatHint) found.dateFormatHint = params.dateFormatHint;
    const shouldResetCp = Boolean(params.resetCheckpoints || datesChanged || periodChanged);
    if (shouldResetCp) {
      await wipeSamanRawTablesForScope({
        branchId: resolvedBranchId,
        periodId: found.periodId,
        installationId: params.installationId,
        reason: 'ذخیره اتصال یا بازه انتقال عامل سامان',
        actorUsername: params.actor.username || 'admin',
        actorFullName: actorName,
      });
    }
    if ((params.triggerSyncNow || shouldResetCp) && found.branchConfirmed) {
      found.pendingCommand = 'sync_now';
      found.pendingCommandAt = nowIso;
    }
    found.updatedAt = nowIso;
    const { apiKeyHash: _h, syncLockUntil: _l, ...agent } = found;
    await logSamanAudit({
      installationId: agent.installationId,
      branchId: resolvedBranchId,
      periodId: agent.periodId,
      action: 'agent_binding_updated',
      actorUsername: params.actor.username || 'admin',
      actorFullName: actorName,
      status: 'success',
      message: `تنظیمات شعبه (${resolvedBranchName})، دوره (${agent.periodName}) و بازه انتقال (${startNorm || 'بدون محدودیت'} تا ${endNorm || 'بدون محدودیت'}) ذخیره شد${shouldResetCp ? ' و جداول خام جهت ارسال مجدد پاکسازی گردید' : ''}.`,
    });
    return agent;
  }

  const prevRes = await ctx.primaryPool.query(
    `SELECT period_id, period_start_date, period_end_date FROM saman_agents WHERE installation_id = $1 LIMIT 1`,
    [params.installationId]
  );
  if (prevRes.rows.length === 0) throw new Error('شناسه نصب عامل Saman یافت نشد.');
  const prevRow = prevRes.rows[0];
  const prevStart = prevRow.period_start_date ? String(prevRow.period_start_date) : null;
  const prevEnd = prevRow.period_end_date ? String(prevRow.period_end_date) : null;
  const prevPeriodId = prevRow.period_id ? String(prevRow.period_id) : null;
  const shouldResetCp = Boolean(
    params.resetCheckpoints ||
      prevStart !== startNorm ||
      prevEnd !== endNorm ||
      prevPeriodId !== clampStr(params.periodId, 64)
  );
  const shouldSyncNow = Boolean(params.triggerSyncNow || shouldResetCp);

  const { rows } = await ctx.primaryPool.query(
    `UPDATE saman_agents
     SET label = COALESCE(NULLIF($1, ''), label),
         branch_id = $2,
         branch_name = $3,
         branch_confirmed = CASE WHEN $4 THEN TRUE ELSE branch_confirmed END,
         branch_confirmed_by = CASE WHEN $4 THEN $5 ELSE branch_confirmed_by END,
         branch_confirmed_at = CASE WHEN $4 THEN NOW() ELSE branch_confirmed_at END,
         period_id = $6,
         period_name = $7,
         period_start_date = $8,
         sync_start_date = $8,
         period_end_date = $9,
         sda_file_path = COALESCE($10, sda_file_path),
         date_format_hint = COALESCE($11, date_format_hint),
         pending_command = CASE WHEN $12::boolean THEN 'sync_now' ELSE pending_command END,
         pending_command_at = CASE WHEN $12::boolean THEN NOW() ELSE pending_command_at END,
         updated_at = NOW()
     WHERE installation_id = $13
     RETURNING *`,
    [
      params.label ? clampStr(params.label, 120) : '',
      resolvedBranchId,
      resolvedBranchName,
      Boolean(params.confirmBranch),
      actorName,
      clampStr(params.periodId, 64),
      clampStr(params.periodName || params.periodId, 120),
      startNorm,
      endNorm,
      params.sdaFilePath !== undefined ? clampStr(params.sdaFilePath, 500) : null,
      params.dateFormatHint || null,
      shouldSyncNow,
      params.installationId,
    ]
  );
  if (rows.length === 0) throw new Error('شناسه نصب عامل Saman یافت نشد.');
  const agent = mapAgentRow(rows[0]);

  if (shouldResetCp) {
    await wipeSamanRawTablesForScope({
      branchId: resolvedBranchId,
      periodId: agent.periodId,
      installationId: params.installationId,
      reason: 'ذخیره اتصال یا بازه انتقال عامل سامان',
      actorUsername: params.actor.username || 'admin',
      actorFullName: actorName,
    });
  }

  await logSamanAudit({
    installationId: agent.installationId,
    branchId: resolvedBranchId,
    periodId: agent.periodId,
    action: 'agent_binding_updated',
    actorUsername: params.actor.username || 'admin',
    actorFullName: actorName,
    status: 'success',
    message: `اتصال عامل Saman به شعبه «${resolvedBranchName}»، دوره «${agent.periodName}» و بازه انتقال (${startNorm || 'نامحدود'} تا ${endNorm || 'نامحدود'}) ثبت شد${shouldResetCp ? ' و جداول خام جهت ارسال مجدد پاکسازی گردید' : ''}.`,
  });
  return agent;
}

export async function queueSamanAgentCommand(params: {
  installationId: string;
  command: 'sync_now' | 'test_connection' | 'pause' | 'resume';
  actor: AuthUserLike;
}): Promise<SamanAgentRecord> {
  const ctx = await getPrimaryAndBranchPools();
  const isPaused = params.command === 'pause' ? true : params.command === 'resume' ? false : null;
  const nowIso = new Date().toISOString();

  if (!ctx.pg || !ctx.primaryPool) {
    const found = localStore.agents.find((a) => a.installationId === params.installationId);
    if (!found) throw new Error('شناسه نصب عامل Saman یافت نشد.');
    found.pendingCommand = params.command;
    found.pendingCommandAt = nowIso;
    if (isPaused !== null) found.isPaused = isPaused;
    found.updatedAt = nowIso;
    const { apiKeyHash: _h, syncLockUntil: _l, ...agent } = found;
    await logSamanAudit({
      installationId: agent.installationId,
      branchId: agent.branchId,
      periodId: agent.periodId,
      action: `agent_command_${params.command}`,
      actorUsername: params.actor.username || 'admin',
      actorFullName: params.actor.fullName || params.actor.name || null,
      status: 'success',
      message: `فرمان «${params.command}» برای عامل ویندوزی Saman صف‌بندی شد.`,
    });
    return agent;
  }

  const { rows } = await ctx.primaryPool.query(
    `UPDATE saman_agents
     SET pending_command = $1,
         pending_command_at = NOW(),
         is_paused = COALESCE($2, is_paused),
         updated_at = NOW()
     WHERE installation_id = $3
     RETURNING *`,
    [params.command, isPaused, params.installationId]
  );
  if (rows.length === 0) throw new Error('شناسه نصب عامل Saman یافت نشد.');
  const agent = mapAgentRow(rows[0]);
  await logSamanAudit({
    installationId: agent.installationId,
    branchId: agent.branchId,
    periodId: agent.periodId,
    action: `agent_command_${params.command}`,
    actorUsername: params.actor.username || 'admin',
    actorFullName: params.actor.fullName || params.actor.name || null,
    status: 'success',
    message: `فرمان «${params.command}» برای عامل ویندوزی Saman ثبت شد.`,
  });
  return agent;
}

/**
 * Authenticates an incoming Windows Agent request using installationId + API key (constant-time comparison).
 */
export async function authenticateSamanAgent(
  installationId: string,
  rawApiKey: string
): Promise<SamanAgentRecord | null> {
  if (!installationId || !rawApiKey) return null;
  const incomingHash = hashApiKey(rawApiKey.trim());
  const ctx = await getPrimaryAndBranchPools();

  if (!ctx.pg || !ctx.primaryPool) {
    const found = localStore.agents.find((a) => a.installationId === installationId && a.isActive);
    if (!found) return null;
    if (!timingSafeHexEqual(found.apiKeyHash, incomingHash)) return null;
    const { apiKeyHash: _h, syncLockUntil: _l, ...agent } = found;
    return agent;
  }

  const { rows } = await ctx.primaryPool.query(
    `SELECT * FROM saman_agents WHERE installation_id = $1 AND is_active = TRUE LIMIT 1`,
    [installationId]
  );
  if (rows.length === 0) return null;
  const storedHash = String(rows[0].api_key_hash || '');
  if (!storedHash || !timingSafeHexEqual(storedHash, incomingHash)) return null;
  return mapAgentRow(rows[0]);
}

function compareSamanAgentSemver(a: string, b: string): number {
  const pa = a.split('.').map((p) => Number.parseInt(p, 10) || 0);
  const pb = b.split('.').map((p) => Number.parseInt(p, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da - db;
  }
  return 0;
}

export async function recordSamanAgentHeartbeat(params: {
  installationId: string;
  sdaFilePath?: string;
  driverInfo?: string;
  agentVersion?: string;
  agentBuildHash?: string;
  machineName?: string;
  lastError?: string | null;
  lastUpdateStatus?: 'idle' | 'downloading' | 'restarting' | 'updated' | 'rolled_back' | 'failed';
  lastUpdateMessage?: string | null;
  ackCommand?: boolean;
}): Promise<SamanAgentRecord> {
  const ctx = await getPrimaryAndBranchPools();
  const nowIso = new Date().toISOString();
  const serverManifest = getSamanAgentReleaseManifest();
  const serverBuildHash = serverManifest?.buildHash || '';

  const isPreOrFailedUpdateStatus =
    params.lastUpdateStatus === 'downloading' ||
    params.lastUpdateStatus === 'restarting' ||
    params.lastUpdateStatus === 'rolled_back' ||
    params.lastUpdateStatus === 'failed';

  if (!ctx.pg || !ctx.primaryPool) {
    const found = localStore.agents.find((a) => a.installationId === params.installationId);
    if (!found) throw new Error('عامل Saman یافت نشد.');
    const prevVersion = found.agentVersion || '';
    const prevHash = found.agentBuildHash || '';
    const prevUpdateStatus = found.lastUpdateStatus;
    const nextVersion = params.agentVersion ? clampStr(params.agentVersion, 48) : prevVersion;
    const nextHash = params.agentBuildHash ? clampStr(params.agentBuildHash, 32) : prevHash;
    const isAtServerBuild = Boolean(serverBuildHash && nextHash && nextHash === serverBuildHash);
    const isDowngrade = Boolean(prevVersion && nextVersion && compareSamanAgentSemver(nextVersion, prevVersion) < 0);
    const versionStrictlyUpgraded = Boolean(
      prevVersion && nextVersion && compareSamanAgentSemver(nextVersion, prevVersion) > 0
    );
    const sameVersionUpgradedToServer = Boolean(
      prevVersion &&
        nextVersion &&
        prevVersion === nextVersion &&
        prevHash &&
        nextHash &&
        prevHash !== nextHash &&
        isAtServerBuild
    );
    const completedRestart = Boolean(prevUpdateStatus === 'restarting' && !params.lastUpdateStatus);
    const upgraded = Boolean(
      found.branchId &&
        !isPreOrFailedUpdateStatus &&
        !isDowngrade &&
        (completedRestart || versionStrictlyUpgraded || sameVersionUpgradedToServer)
    );

    found.lastHeartbeatAt = nowIso;
    found.online = true;
    if (params.sdaFilePath) found.sdaFilePath = clampStr(params.sdaFilePath, 500);
    if (params.driverInfo) found.driverInfo = clampStr(params.driverInfo, 240);
    if (params.agentVersion && !isDowngrade) found.agentVersion = nextVersion;
    if (params.agentBuildHash && !isDowngrade && !isPreOrFailedUpdateStatus) found.agentBuildHash = nextHash;
    if (params.machineName) found.machineName = clampStr(params.machineName, 120);
    if (params.lastError !== undefined) found.lastSyncError = params.lastError ? clampStr(params.lastError, 500) : null;
    const autoCompleteMsg = [
      'راه‌اندازی مجدد سرویس تکمیل شد و نسخه جدید فعال است.',
      params.agentVersion ? `v${nextVersion}` : '',
      params.agentBuildHash ? `#${nextHash}` : '',
    ]
      .filter(Boolean)
      .join(' ');

    if (params.lastUpdateStatus) {
      found.lastUpdateStatus = params.lastUpdateStatus;
      found.lastUpdatedAt = nowIso;
    } else if (found.lastUpdateStatus === 'restarting' && !isDowngrade) {
      found.lastUpdateStatus = 'updated';
      found.lastUpdatedAt = nowIso;
      if (params.lastUpdateMessage === undefined) {
        found.lastUpdateMessage = clampStr(autoCompleteMsg, 400);
      }
    }
    if (params.lastUpdateMessage !== undefined) {
      found.lastUpdateMessage = params.lastUpdateMessage ? clampStr(params.lastUpdateMessage, 400) : null;
    }
    if (params.ackCommand) {
      found.pendingCommand = null;
      found.pendingCommandPayload = null;
      found.pendingCommandAt = null;
      found.forceUpdateRequestedAt = null;
    } else if (isAtServerBuild) {
      found.forceUpdateRequestedAt = null;
      if (found.pendingCommand === 'self_update') {
        found.pendingCommand = null;
        found.pendingCommandPayload = null;
        found.pendingCommandAt = null;
      }
    }
    if (upgraded && found.branchId) {
      await wipeSamanRawTablesForScope({
        branchId: found.branchId,
        periodId: found.periodId,
        installationId: params.installationId,
        reason: `بروزرسانی سرویس ویندوزی سامان (${prevVersion || '?'} -> ${nextVersion || '?'})`,
        actorUsername: 'saman-agent',
      });
      if (found.branchConfirmed) {
        found.pendingCommand = 'sync_now';
        found.pendingCommandPayload = null;
        found.pendingCommandAt = nowIso;
      }
    }
    found.updatedAt = nowIso;
    const { apiKeyHash: _h, syncLockUntil: _l, ...agent } = found;
    return agent;
  }

  const prevRes = await ctx.primaryPool.query(
    `SELECT branch_id, period_id, branch_confirmed, agent_version, agent_build_hash, last_update_status
     FROM saman_agents WHERE installation_id = $1 LIMIT 1`,
    [params.installationId]
  );
  if (prevRes.rows.length === 0) throw new Error('عامل Saman یافت نشد.');
  const prev = prevRes.rows[0];
  const prevVersion = prev.agent_version ? String(prev.agent_version) : '';
  const prevHash = prev.agent_build_hash ? String(prev.agent_build_hash) : '';
  const nextVersion = clampStr(params.agentVersion || '', 48);
  const nextHash = clampStr(params.agentBuildHash || '', 32);
  const isAtServerBuild = Boolean(serverBuildHash && nextHash && nextHash === serverBuildHash);
  const isDowngrade = Boolean(prevVersion && nextVersion && compareSamanAgentSemver(nextVersion, prevVersion) < 0);
  const versionStrictlyUpgraded = Boolean(
    prevVersion && nextVersion && compareSamanAgentSemver(nextVersion, prevVersion) > 0
  );
  const sameVersionUpgradedToServer = Boolean(
    prevVersion &&
      nextVersion &&
      prevVersion === nextVersion &&
      prevHash &&
      nextHash &&
      prevHash !== nextHash &&
      isAtServerBuild
  );
  const completedRestart = Boolean(prev.last_update_status === 'restarting' && !params.lastUpdateStatus);
  const upgraded = Boolean(
    prev.branch_id &&
      !isPreOrFailedUpdateStatus &&
      !isDowngrade &&
      (completedRestart || versionStrictlyUpgraded || sameVersionUpgradedToServer)
  );
  const storeVersion = isDowngrade ? '' : nextVersion;
  const storeHash = isDowngrade || isPreOrFailedUpdateStatus ? '' : nextHash;

  const autoCompleteMsg = clampStr(
    [
      'راه‌اندازی مجدد سرویس تکمیل شد و نسخه جدید فعال است.',
      nextVersion ? `v${nextVersion}` : '',
      nextHash ? `#${nextHash}` : '',
    ]
      .filter(Boolean)
      .join(' '),
    400
  );

  const { rows } = await ctx.primaryPool.query(
    `UPDATE saman_agents
     SET last_heartbeat_at = NOW(),
         sda_file_path = COALESCE(NULLIF($1, ''), sda_file_path),
         driver_info = COALESCE(NULLIF($2, ''), driver_info),
         agent_version = COALESCE(NULLIF($3, ''), agent_version),
         agent_build_hash = COALESCE(NULLIF($4, ''), agent_build_hash),
         last_synced_agent_version = COALESCE(NULLIF($3, ''), last_synced_agent_version),
         last_synced_agent_hash = COALESCE(NULLIF($4, ''), last_synced_agent_hash),
         machine_name = COALESCE(NULLIF($5, ''), machine_name),
         last_sync_error = CASE WHEN $6::boolean THEN $7 ELSE last_sync_error END,
         last_update_status = CASE
           WHEN NULLIF($8, '') IS NOT NULL THEN $8
           WHEN last_update_status = 'restarting' AND NOT $16::boolean THEN 'updated'
           ELSE last_update_status
         END,
         last_update_message = CASE
           WHEN $9::boolean THEN $10
           WHEN NULLIF($8, '') IS NULL AND last_update_status = 'restarting' AND NOT $16::boolean THEN $13
           ELSE last_update_message
         END,
         last_updated_at = CASE
           WHEN NULLIF($8, '') IS NOT NULL THEN NOW()
           WHEN last_update_status = 'restarting' AND NOT $16::boolean THEN NOW()
           ELSE last_updated_at
         END,
         pending_command = CASE
           WHEN $14::boolean AND branch_confirmed THEN 'sync_now'
           WHEN $11::boolean THEN NULL
           WHEN $15::boolean AND pending_command = 'self_update' THEN NULL
           ELSE pending_command
         END,
         pending_command_payload = CASE
           WHEN $14::boolean AND branch_confirmed THEN NULL
           WHEN $11::boolean THEN NULL
           WHEN $15::boolean AND pending_command = 'self_update' THEN NULL
           ELSE pending_command_payload
         END,
         pending_command_at = CASE
           WHEN $14::boolean AND branch_confirmed THEN NOW()
           WHEN $11::boolean THEN NULL
           WHEN $15::boolean AND pending_command = 'self_update' THEN NULL
           ELSE pending_command_at
         END,
         force_update_requested_at = CASE WHEN ($11::boolean OR $15::boolean) THEN NULL ELSE force_update_requested_at END,
         updated_at = NOW()
     WHERE installation_id = $12
     RETURNING *`,
    [
      clampStr(params.sdaFilePath || '', 500),
      clampStr(params.driverInfo || '', 240),
      storeVersion,
      storeHash,
      clampStr(params.machineName || '', 120),
      params.lastError !== undefined,
      params.lastError ? clampStr(params.lastError, 500) : null,
      params.lastUpdateStatus || '',
      params.lastUpdateMessage !== undefined,
      params.lastUpdateMessage ? clampStr(params.lastUpdateMessage, 400) : null,
      Boolean(params.ackCommand),
      params.installationId,
      autoCompleteMsg,
      upgraded,
      isAtServerBuild,
      isDowngrade,
    ]
  );
  if (rows.length === 0) throw new Error('عامل Saman یافت نشد.');
  const updatedAgent = mapAgentRow(rows[0]);

  if (upgraded && updatedAgent.branchId) {
    await wipeSamanRawTablesForScope({
      branchId: updatedAgent.branchId,
      periodId: updatedAgent.periodId,
      installationId: params.installationId,
      reason: `بروزرسانی سرویس ویندوزی سامان (${prevVersion || '?'} -> ${nextVersion || updatedAgent.agentVersion || '?'})`,
      actorUsername: 'saman-agent',
    });
  }

  return updatedAgent;
}

export async function updateSamanAgentSettings(params: {
  installationId: string;
  syncIntervalSec?: number;
  autoUpdateEnabled?: boolean;
  requestSelfUpdate?: boolean;
  resetCheckpoints?: boolean;
  triggerSyncNow?: boolean;
  periodStartDate?: string | null;
  periodEndDate?: string | null;
  actor: AuthUserLike;
}): Promise<SamanAgentRecord> {
  const ctx = await getPrimaryAndBranchPools();
  const safeInterval =
    params.syncIntervalSec !== undefined
      ? Math.max(30, Math.min(86400, Math.round(Number(params.syncIntervalSec) || 300)))
      : null;

  const hasStartParam = params.periodStartDate !== undefined;
  const hasEndParam = params.periodEndDate !== undefined;
  const rawStart = typeof params.periodStartDate === 'string' ? params.periodStartDate.trim() : '';
  const rawEnd = typeof params.periodEndDate === 'string' ? params.periodEndDate.trim() : '';
  const startNorm = rawStart ? normalizeJalaliDateString(rawStart) : null;
  const endNorm = rawEnd ? normalizeJalaliDateString(rawEnd) : null;
  if (hasStartParam && rawStart && !startNorm) {
    throw new Error('فرمت تاریخ شروع انتقال معتبر نیست. لطفاً به صورت شمسی وارد کنید (مثال: 1405/01/01).');
  }
  if (hasEndParam && rawEnd && !endNorm) {
    throw new Error('فرمت تاریخ پایان انتقال معتبر نیست. لطفاً به صورت شمسی وارد کنید (مثال: 1405/12/29).');
  }

  const nowIso = new Date().toISOString();

  if (!ctx.pg || !ctx.primaryPool) {
    const found = localStore.agents.find((a) => a.installationId === params.installationId);
    if (!found) throw new Error('شناسه نصب عامل Saman یافت نشد.');
    const nextStart = hasStartParam ? startNorm : found.periodStartDate;
    const nextEnd = hasEndParam ? endNorm : found.periodEndDate;
    if (nextStart && nextEnd) {
      const cmp = compareJalaliDates(nextStart, nextEnd);
      if (cmp !== null && cmp > 0) {
        throw new Error('تاریخ شروع انتقال نمی‌تواند بعد از تاریخ پایان انتقال باشد.');
      }
    }
    const datesChanged =
      (hasStartParam && found.periodStartDate !== startNorm) ||
      (hasEndParam && found.periodEndDate !== endNorm);
    if (safeInterval !== null) found.syncIntervalSec = safeInterval;
    if (typeof params.autoUpdateEnabled === 'boolean') found.autoUpdateEnabled = params.autoUpdateEnabled;
    if (hasStartParam) {
      found.periodStartDate = startNorm;
      found.syncStartDate = startNorm;
    }
    if (hasEndParam) found.periodEndDate = endNorm;
    const shouldResetCp = Boolean(params.resetCheckpoints || datesChanged || hasStartParam || hasEndParam);
    if (params.requestSelfUpdate) {
      found.pendingCommand = 'self_update';
      found.pendingCommandAt = nowIso;
      found.forceUpdateRequestedAt = nowIso;
    } else if ((params.triggerSyncNow || shouldResetCp) && found.branchConfirmed) {
      found.pendingCommand = 'sync_now';
      found.pendingCommandAt = nowIso;
    }
    if (shouldResetCp && found.branchId) {
      await wipeSamanRawTablesForScope({
        branchId: found.branchId,
        periodId: found.periodId,
        installationId: params.installationId,
        reason: params.requestSelfUpdate
          ? 'درخواست بروزرسانی از راه دور سرویس ویندوزی سامان'
          : hasStartParam || hasEndParam
          ? 'ذخیره بازه تاریخ انتقال اسناد سامان'
          : 'بازنشانی و دریافت مجدد جداول خام سامان',
        actorUsername: params.actor.username || 'admin',
        actorFullName: params.actor.fullName || params.actor.name || null,
      });
    }
    found.updatedAt = nowIso;
    const { apiKeyHash: _h, syncLockUntil: _l, ...agent } = found;
    await logSamanAudit({
      installationId: agent.installationId,
      branchId: agent.branchId,
      periodId: agent.periodId,
      action:
        hasStartParam || hasEndParam
          ? 'agent_transfer_dates_updated'
          : params.requestSelfUpdate
          ? 'agent_self_update_requested'
          : shouldResetCp
          ? 'agent_checkpoints_reset'
          : 'agent_settings_updated',
      actorUsername: params.actor.username || 'admin',
      actorFullName: params.actor.fullName || params.actor.name || null,
      status: 'success',
      message:
        hasStartParam || hasEndParam
          ? `بازه تاریخ انتقال اسناد Saman به «${agent.periodStartDate || 'نامحدود'} تا ${agent.periodEndDate || 'نامحدود'}» ذخیره شد و جداول خام جهت ارسال مجدد پاکسازی گردید.`
          : params.requestSelfUpdate
          ? 'فرمان بروزرسانی سرویس ویندوزی ثبت و جداول خام جهت همگام‌سازی کامل پاکسازی شد.'
          : shouldResetCp
          ? 'جداول خام و Checkpoint عامل Saman پاکسازی شد و دریافت مجدد در صف قرار گرفت.'
          : 'تنظیمات سرویس ویندوزی Saman به‌روزرسانی شد.',
    });
    return agent;
  }

  const prevRes = await ctx.primaryPool.query(
    `SELECT period_start_date, period_end_date, branch_confirmed FROM saman_agents WHERE installation_id = $1 LIMIT 1`,
    [params.installationId]
  );
  if (prevRes.rows.length === 0) throw new Error('شناسه نصب عامل Saman یافت نشد.');
  const prevStart = prevRes.rows[0].period_start_date ? String(prevRes.rows[0].period_start_date) : null;
  const prevEnd = prevRes.rows[0].period_end_date ? String(prevRes.rows[0].period_end_date) : null;
  const nextStart = hasStartParam ? startNorm : prevStart;
  const nextEnd = hasEndParam ? endNorm : prevEnd;
  if (nextStart && nextEnd) {
    const cmp = compareJalaliDates(nextStart, nextEnd);
    if (cmp !== null && cmp > 0) {
      throw new Error('تاریخ شروع انتقال نمی‌تواند بعد از تاریخ پایان انتقال باشد.');
    }
  }
  const datesChanged = (hasStartParam && prevStart !== startNorm) || (hasEndParam && prevEnd !== endNorm);
  const shouldResetCp = Boolean(params.resetCheckpoints || datesChanged || hasStartParam || hasEndParam);
  const shouldTriggerSync = Boolean(
    (params.triggerSyncNow || shouldResetCp) && !params.requestSelfUpdate && prevRes.rows[0].branch_confirmed
  );

  const { rows } = await ctx.primaryPool.query(
    `UPDATE saman_agents
     SET sync_interval_sec = COALESCE($1, sync_interval_sec),
         auto_update_enabled = COALESCE($2, auto_update_enabled),
         period_start_date = CASE WHEN $3::boolean THEN $4 ELSE period_start_date END,
         sync_start_date = CASE WHEN $3::boolean THEN $4 ELSE sync_start_date END,
         period_end_date = CASE WHEN $5::boolean THEN $6 ELSE period_end_date END,
         pending_command = CASE
           WHEN $7::boolean THEN 'self_update'
           WHEN $8::boolean THEN 'sync_now'
           ELSE pending_command
         END,
         pending_command_at = CASE WHEN ($7::boolean OR $8::boolean) THEN NOW() ELSE pending_command_at END,
         force_update_requested_at = CASE WHEN $7::boolean THEN NOW() ELSE force_update_requested_at END,
         updated_at = NOW()
     WHERE installation_id = $9
     RETURNING *`,
    [
      safeInterval,
      typeof params.autoUpdateEnabled === 'boolean' ? params.autoUpdateEnabled : null,
      hasStartParam,
      startNorm,
      hasEndParam,
      endNorm,
      Boolean(params.requestSelfUpdate),
      shouldTriggerSync,
      params.installationId,
    ]
  );
  if (rows.length === 0) throw new Error('شناسه نصب عامل Saman یافت نشد.');
  const agent = mapAgentRow(rows[0]);

  if (shouldResetCp && agent.branchId) {
    await wipeSamanRawTablesForScope({
      branchId: agent.branchId,
      periodId: agent.periodId,
      installationId: params.installationId,
      reason: params.requestSelfUpdate
        ? 'درخواست بروزرسانی از راه دور سرویس ویندوزی سامان'
        : hasStartParam || hasEndParam
        ? 'ذخیره بازه تاریخ انتقال اسناد سامان'
        : 'بازنشانی و دریافت مجدد جداول خام سامان',
      actorUsername: params.actor.username || 'admin',
      actorFullName: params.actor.fullName || params.actor.name || null,
    });
  }

  await logSamanAudit({
    installationId: agent.installationId,
    branchId: agent.branchId,
    periodId: agent.periodId,
    action:
      hasStartParam || hasEndParam
        ? 'agent_transfer_dates_updated'
        : params.requestSelfUpdate
        ? 'agent_self_update_requested'
        : shouldResetCp
        ? 'agent_checkpoints_reset'
        : 'agent_settings_updated',
    actorUsername: params.actor.username || 'admin',
    actorFullName: params.actor.fullName || params.actor.name || null,
    status: 'success',
    message:
      hasStartParam || hasEndParam
        ? `بازه تاریخ انتقال اسناد Saman به «${agent.periodStartDate || 'نامحدود'} تا ${agent.periodEndDate || 'نامحدود'}» ذخیره شد و جداول خام جهت ارسال مجدد پاکسازی گردید${shouldTriggerSync ? ' (دریافت مجدد در صف قرار گرفت)' : ''}.`
        : params.requestSelfUpdate
        ? 'فرمان به‌روزرسانی از راه دور (SHA-256) برای عامل ویندوزی Saman ثبت و جداول خام پاکسازی شد.'
        : shouldResetCp
        ? 'جداول خام و Checkpoint عامل Saman پاکسازی شد و دریافت مجدد در صف قرار گرفت.'
        : 'تنظیمات سرویس ویندوزی Saman به‌روزرسانی شد.',
  });
  return agent;
}

export async function deleteSamanAgent(
  installationId: string,
  actor: AuthUserLike
): Promise<{ deletedInstallationId: string; label: string; branchId: string | null }> {
  const cleanId = String(installationId || '').trim();
  if (!cleanId) throw new Error('شناسه نصب عامل Saman نامعتبر است.');

  const ctx = await getPrimaryAndBranchPools();
  if (!ctx.pg || !ctx.primaryPool) {
    const idx = localStore.agents.findIndex((a) => a.installationId === cleanId);
    if (idx === -1) throw new Error('عامل ویندوزی Saman یافت نشد.');
    const removed = localStore.agents[idx];
    localStore.agents.splice(idx, 1);
    localStore.checkpoints = localStore.checkpoints.filter((c) => c.installationId !== cleanId);
    await logSamanAudit({
      installationId: cleanId,
      branchId: removed.branchId,
      periodId: removed.periodId,
      action: 'agent_deleted',
      actorUsername: actor.username || 'admin',
      actorFullName: actor.fullName || actor.name || null,
      status: 'warning',
      message: `عامل ویندوزی Saman «${removed.label}» (${cleanId}) توسط مدیر حذف شد.`,
    });
    return { deletedInstallationId: cleanId, label: removed.label, branchId: removed.branchId };
  }

  const { rows } = await ctx.primaryPool.query(
    `DELETE FROM saman_agents WHERE installation_id = $1 RETURNING installation_id, label, branch_id, period_id`,
    [cleanId]
  );
  if (rows.length === 0) throw new Error('عامل ویندوزی Saman یافت نشد.');
  const deleted = rows[0];
  const branchId = deleted.branch_id ? String(deleted.branch_id) : null;

  if (branchId) {
    try {
      const branchCtx = await getPrimaryAndBranchPools(branchId);
      if (branchCtx.branchPool) {
        await branchCtx.branchPool.query(
          `DELETE FROM saman_sync_checkpoints WHERE installation_id = $1`,
          [cleanId]
        );
      }
    } catch {
      // non-fatal if branch pool cleanup fails
    }
  }

  await logSamanAudit({
    installationId: cleanId,
    branchId,
    periodId: deleted.period_id ? String(deleted.period_id) : null,
    action: 'agent_deleted',
    actorUsername: actor.username || 'admin',
    actorFullName: actor.fullName || actor.name || null,
    status: 'warning',
    message: `عامل ویندوزی Saman «${String(deleted.label || cleanId)}» (${cleanId}) توسط مدیر حذف شد (داده‌های ثبت‌شده قبلی Staging حفظ شدند).`,
  });

  return {
    deletedInstallationId: cleanId,
    label: String(deleted.label || cleanId),
    branchId,
  };
}

export async function listActiveBranchesWithPeriodsForSamanAgent(): Promise<
  Array<{
    id: string;
    name: string;
    code?: string;
    periods: Array<{
      id: string;
      name: string;
      startDate?: string | null;
      endDate?: string | null;
      isActive?: boolean;
    }>;
  }>
> {
  if (!isPostgresModeActive()) {
    return [
      {
        id: 'main',
        name: 'شعبه مرکزی',
        code: 'MAIN',
        periods: [{ id: 'p1', name: 'دوره مالی فعال', startDate: null, endDate: null, isActive: true }],
      },
    ];
  }
  const branches = await getPublicBranchesFromPg();
  const result = [];
  for (const b of branches) {
    let periods: any[] = [];
    try {
      const loaded = await loadCollectionsFromPg(
        { id: 'saman-agent-wizard', username: 'saman-agent', role: 'admin', name: 'Saman Agent Wizard' },
        ['periods'],
        b.id
      );
      const rawPeriods = loaded?.collections?.periods;
      if (Array.isArray(rawPeriods)) {
        periods = rawPeriods.map((p: any) => ({
          id: String(p.id),
          name: String(p.name || p.id),
          startDate: p.startDate ? String(p.startDate) : null,
          endDate: p.endDate ? String(p.endDate) : null,
          isActive: Boolean(p.isActive),
        }));
      }
    } catch {
      periods = [];
    }
    result.push({
      id: b.id,
      name: b.name,
      code: (b as any).code || b.id,
      periods,
    });
  }
  return result;
}

export async function confirmSamanAgentBindingFromWizard(params: {
  installationId: string;
  branchId: string;
  branchName?: string;
  periodId: string;
  periodName?: string | null;
  periodStartDate?: string | null;
  periodEndDate?: string | null;
  sdaFilePath?: string;
  driverInfo?: string;
  syncIntervalSec?: number;
  machineName?: string;
  agentVersion?: string;
}): Promise<SamanAgentRecord> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const resolvedBranchId = ctx.resolvedBranchId;
  const resolvedBranchName = params.branchName?.trim() || ctx.resolvedBranchName;
  const safeInterval = Math.max(30, Math.min(3600, Math.round(Number(params.syncIntervalSec || 300))));
  const nowIso = new Date().toISOString();

  const startNorm = normalizeJalaliDateString(params.periodStartDate);
  const endNorm = normalizeJalaliDateString(params.periodEndDate);

  if (!ctx.pg || !ctx.primaryPool) {
    const found = localStore.agents.find((a) => a.installationId === params.installationId);
    if (!found) throw new Error('شناسه نصب عامل Saman یافت نشد.');
    found.branchId = resolvedBranchId;
    found.branchName = resolvedBranchName;
    found.branchConfirmed = true;
    found.branchConfirmedBy = 'windows-setup-wizard';
    found.branchConfirmedAt = nowIso;
    found.periodId = params.periodId;
    found.periodName = params.periodName || params.periodId;
    found.periodStartDate = startNorm;
    found.periodEndDate = endNorm;
    if (params.sdaFilePath) found.sdaFilePath = clampStr(params.sdaFilePath, 500);
    if (params.driverInfo) found.driverInfo = clampStr(params.driverInfo, 240);
    if (params.machineName) found.machineName = clampStr(params.machineName, 120);
    if (params.agentVersion) found.agentVersion = clampStr(params.agentVersion, 48);
    found.syncIntervalSec = safeInterval;
    found.lastHeartbeatAt = nowIso;
    found.online = true;
    found.updatedAt = nowIso;
    const { apiKeyHash: _h, syncLockUntil: _l, ...agent } = found;
    return agent;
  }

  const { rows } = await ctx.primaryPool.query(
    `UPDATE saman_agents
     SET branch_id = $1,
         branch_name = $2,
         branch_confirmed = TRUE,
         branch_confirmed_by = 'windows-setup-wizard',
         branch_confirmed_at = NOW(),
         period_id = $3,
         period_name = $4,
         period_start_date = $5,
         period_end_date = $6,
         sda_file_path = COALESCE(NULLIF($7, ''), sda_file_path),
         driver_info = COALESCE(NULLIF($8, ''), driver_info),
         sync_interval_sec = $9,
         machine_name = COALESCE(NULLIF($10, ''), machine_name),
         agent_version = COALESCE(NULLIF($11, ''), agent_version),
         last_heartbeat_at = NOW(),
         updated_at = NOW()
     WHERE installation_id = $12
     RETURNING *`,
    [
      resolvedBranchId,
      resolvedBranchName,
      params.periodId,
      params.periodName || params.periodId,
      startNorm,
      endNorm,
      clampStr(params.sdaFilePath || '', 500),
      clampStr(params.driverInfo || '', 240),
      safeInterval,
      clampStr(params.machineName || '', 120),
      clampStr(params.agentVersion || '', 48),
      params.installationId,
    ]
  );
  if (rows.length === 0) throw new Error('شناسه نصب عامل Saman یافت نشد.');
  const agent = mapAgentRow(rows[0]);
  await logSamanAudit({
    installationId: agent.installationId,
    branchId: resolvedBranchId,
    periodId: agent.periodId,
    action: 'agent_binding_confirmed_from_wizard',
    actorUsername: 'windows-setup-wizard',
    actorFullName: params.machineName || 'Windows Setup Wizard',
    status: 'success',
    message: `شعبه «${resolvedBranchName}» و دوره «${agent.periodName}» از طریق ویزارد ویندوز تأیید و قفل شدند.`,
  });
  return agent;
}

// ==================== 2. STAGING INGESTION ENGINE (STRICT SAMAN RULES) ====================

async function acquireSyncLock(installationId: string): Promise<boolean> {
  const ctx = await getPrimaryAndBranchPools();
  if (!ctx.pg || !ctx.primaryPool) {
    const found = localStore.agents.find((a) => a.installationId === installationId);
    if (!found) return false;
    const now = Date.now();
    if (found.syncLockUntil && found.syncLockUntil > now) return false;
    found.syncLockUntil = now + SYNC_LOCK_SECONDS * 1000;
    return true;
  }
  const { rowCount } = await ctx.primaryPool.query(
    `UPDATE saman_agents
     SET sync_lock_until = NOW() + ($1 || ' seconds')::interval
     WHERE installation_id = $2
       AND (sync_lock_until IS NULL OR sync_lock_until < NOW())`,
    [String(SYNC_LOCK_SECONDS), installationId]
  );
  return (rowCount || 0) > 0;
}

async function releaseSyncLock(installationId: string, syncSuccess: boolean, errorMsg?: string | null): Promise<void> {
  const ctx = await getPrimaryAndBranchPools();
  const nowIso = new Date().toISOString();
  if (!ctx.pg || !ctx.primaryPool) {
    const found = localStore.agents.find((a) => a.installationId === installationId);
    if (found) {
      found.syncLockUntil = undefined;
      if (syncSuccess) {
        found.lastSyncSuccessAt = nowIso;
        found.lastSyncError = null;
      } else if (errorMsg) {
        found.lastSyncError = clampStr(errorMsg, 500);
      }
      found.updatedAt = nowIso;
    }
    return;
  }
  await ctx.primaryPool.query(
    `UPDATE saman_agents
     SET sync_lock_until = NULL,
         last_sync_success_at = CASE WHEN $1 THEN NOW() ELSE last_sync_success_at END,
         last_sync_error = CASE WHEN $1 THEN NULL ELSE COALESCE($2, last_sync_error) END,
         updated_at = NOW()
     WHERE installation_id = $3`,
    [syncSuccess, errorMsg ? clampStr(errorMsg, 500) : null, installationId]
  );
}

export async function recordSamanAgentSyncError(params: {
  installationId: string;
  branchId?: string | null;
  periodId?: string | null;
  errorMessage: string;
  batchId?: string | null;
  actorUsername?: string;
}): Promise<void> {
  const safeErr = clampStr(params.errorMessage || 'خطای نامشخص هنگام دریافت بسته سامان.', 500);
  try {
    const ctx = await getPrimaryAndBranchPools();
    const nowIso = new Date().toISOString();
    if (!ctx.pg || !ctx.primaryPool) {
      const found = localStore.agents.find((a) => a.installationId === params.installationId);
      if (found) {
        found.lastSyncError = safeErr;
        found.updatedAt = nowIso;
      }
    } else {
      await ctx.primaryPool.query(
        `UPDATE saman_agents
         SET last_sync_error = $1,
             updated_at = NOW()
         WHERE installation_id = $2`,
        [safeErr, params.installationId]
      );
    }
    await logSamanAudit({
      installationId: params.installationId,
      branchId: params.branchId || null,
      periodId: params.periodId || null,
      action: 'ledger_batch_failed',
      actorUsername: params.actorUsername || `agent:${params.installationId}`,
      status: 'error',
      message: `خطا در دریافت بسته حسابداری سامان${params.batchId ? ` (${params.batchId})` : ''}: ${safeErr}`,
      details: { batchId: params.batchId || null, error: safeErr },
    });
  } catch {
    // never mask the original sync error
  }
}

/**
 * Loads ERP catalog snapshot (Items, Products, Suppliers) for read-only accounting-code matching during staging ingest.
 * NEVER mutates ERP collections.
 */
async function loadErpMatchingSnapshot(
  branchId: string,
  periodId: string,
  fallbackErp?: { items?: Item[]; products?: Product[]; suppliers?: Supplier[]; productCategories?: ProductCategory[] }
): Promise<{
  items: Item[];
  products: Product[];
  suppliers: Supplier[];
  productCategories: ProductCategory[];
}> {
  const filterPeriod = <T extends { periodId?: string }>(list: T[]): T[] =>
    list.filter((x) => !periodId || !x.periodId || x.periodId === periodId);

  const mergeById = <T extends { id: string }>(primary: T[], extra: T[]): T[] => {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const r of primary) {
      if (!r?.id || seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
    }
    for (const r of extra) {
      if (!r?.id || seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
    }
    return out;
  };

  if (isPostgresModeActive()) {
    const loaded = await loadCollectionsFromPg(
      { id: 'system', username: 'saman_matcher', role: 'مدیر ارشد', permissions: ['*'] },
      ['items', 'products', 'suppliers', 'productCategories'],
      branchId,
      { periodId }
    );
    const items = (Array.isArray(loaded.collections.items) ? loaded.collections.items : []) as Item[];
    const products = (Array.isArray(loaded.collections.products) ? loaded.collections.products : []) as Product[];
    const suppliers = (Array.isArray(loaded.collections.suppliers) ? loaded.collections.suppliers : []) as Supplier[];
    const productCategories = (
      Array.isArray(loaded.collections.productCategories) ? loaded.collections.productCategories : []
    ) as ProductCategory[];
    return {
      items: mergeById(filterPeriod(items), filterPeriod(fallbackErp?.items || [])),
      products: mergeById(filterPeriod(products), filterPeriod(fallbackErp?.products || [])),
      suppliers: mergeById(filterPeriod(suppliers), filterPeriod(fallbackErp?.suppliers || [])),
      productCategories: mergeById(filterPeriod(productCategories), filterPeriod(fallbackErp?.productCategories || [])),
    };
  }
  return {
    items: filterPeriod(fallbackErp?.items || []),
    products: filterPeriod(fallbackErp?.products || []),
    suppliers: filterPeriod(fallbackErp?.suppliers || []),
    productCategories: filterPeriod(fallbackErp?.productCategories || []),
  };
}

function stripLeadingZerosNumeric(code: string): string {
  if (!code) return '';
  if (/^\d+$/.test(code)) {
    return code.replace(/^0+(?=\d)/, '');
  }
  return code;
}

function buildAccountingTailKeys(code: string, kol: number, gorooh?: number | null, moin?: number | null): string[] {
  if (!code) return [];
  const kStr = String(kol);
  const gStr = gorooh !== null && gorooh !== undefined ? String(gorooh) : '2';
  const prefixes: string[] = [];
  if (moin !== null && moin !== undefined && moin > 0) {
    const mRaw = String(moin);
    const mPad2 = mRaw.padStart(2, '0');
    const mPad3 = mRaw.padStart(3, '0');
    prefixes.push(`${gStr}${kStr}${mPad3}`, `${gStr}${kStr}${mPad2}`, `${gStr}${kStr}${mRaw}`);
    prefixes.push(`${kStr}${mPad3}`, `${kStr}${mPad2}`, `${kStr}${mRaw}`);
  }
  prefixes.push(`${gStr}${kStr}`, kStr);

  const tails: string[] = [];
  for (const p of prefixes) {
    if (code.startsWith(p) && code.length > p.length) {
      const tail = code.slice(p.length);
      if (tail) {
        tails.push(tail);
        const numTail = stripLeadingZerosNumeric(tail);
        if (numTail && numTail !== tail) tails.push(numTail);
      }
    }
  }
  return Array.from(new Set(tails));
}

/**
 * Deterministic accounting-code matcher for Saman -> ERP Inventory Items (`Item`, for BOTH Kol 112 & Kol 114)
 * and ERP Suppliers (`Supplier`, Group 6). NEVER matches by name alone!
 * - Disambiguates duplicate codes if exactly one candidate is active (`isActive !== false`).
 * - Handles leading-zero differences, hidden Unicode marks, Kol/Moin/Gorooh prefixes in both directions, and Item.code fallback.
 */
function buildErpAccountingMatcher(erpSnap: {
  items: Item[];
  products: Product[];
  suppliers: Supplier[];
}) {
  const itemByExactAcc = new Map<string, Item[]>();
  const itemByNumAcc = new Map<string, Item[]>();
  const itemByKolTail = new Map<string, Item[]>();
  const itemByExactCode = new Map<string, Item[]>();
  const itemByNumCode = new Map<string, Item[]>();

  const pushUnique = <T extends { id: string }>(map: Map<string, T[]>, key: string, rec: T) => {
    if (!key) return;
    const list = map.get(key) || [];
    if (!list.some((x) => x.id === rec.id)) {
      list.push(rec);
      map.set(key, list);
    }
  };

  const resolveUnambiguousItem = (list: Item[]): { hit: boolean; match: Item | null; ambiguousNames: string[] } => {
    if (list.length === 0) return { hit: false, match: null, ambiguousNames: [] };
    if (list.length === 1) return { hit: true, match: list[0], ambiguousNames: [] };
    const activeOnly = list.filter((x) => x.isActive !== false);
    if (activeOnly.length === 1) return { hit: true, match: activeOnly[0], ambiguousNames: [] };
    const pool = activeOnly.length > 1 ? activeOnly : list;
    return { hit: true, match: null, ambiguousNames: pool.map((x) => x.name || x.accountId || x.id) };
  };

  for (const it of erpSnap.items) {
    const acc = normalizeSamanAccountingCode(it.accountId);
    if (acc) {
      pushUnique(itemByExactAcc, acc, it);
      const numAcc = stripLeadingZerosNumeric(acc);
      if (numAcc) pushUnique(itemByNumAcc, numAcc, it);
      for (const kol of [112, 114]) {
        for (const tail of buildAccountingTailKeys(acc, kol, 2)) {
          pushUnique(itemByKolTail, `${kol}:${tail}`, it);
        }
        if (numAcc && numAcc !== acc) {
          for (const tail of buildAccountingTailKeys(numAcc, kol, 2)) {
            pushUnique(itemByKolTail, `${kol}:${tail}`, it);
          }
        }
      }
    }
    const cd = normalizeSamanAccountingCode(it.code);
    if (cd) {
      pushUnique(itemByExactCode, cd, it);
      const numCd = stripLeadingZerosNumeric(cd);
      if (numCd) pushUnique(itemByNumCode, numCd, it);
    }
  }

  const supByExactAcc = new Map<string, Supplier[]>();
  const supByNumAcc = new Map<string, Supplier[]>();
  for (const sup of erpSnap.suppliers) {
    const acc = normalizeSamanAccountingCode(sup.accountingCode || '');
    if (!acc) continue;
    pushUnique(supByExactAcc, acc, sup);
    const numAcc = stripLeadingZerosNumeric(acc);
    if (numAcc) pushUnique(supByNumAcc, numAcc, sup);
  }

  const matchItem = (
    tafsiliCode: string | null | undefined,
    tafsiliId: string | null | undefined,
    kol?: number | null,
    gorooh?: number | null,
    moin?: number | null
  ): { match: Item | null; ambiguousCount: number; ambiguousNames: string[] } => {
    const normCode = normalizeSamanAccountingCode(tafsiliCode || '');
    const normId = normalizeSamanAccountingCode(tafsiliId || '');
    const numCode = stripLeadingZerosNumeric(normCode);
    const numId = stripLeadingZerosNumeric(normId);

    const tryLookup = (map: Map<string, Item[]>, key: string) => {
      if (!key) return { hit: false, match: null as Item | null, ambiguousNames: [] as string[] };
      return resolveUnambiguousItem(map.get(key) || []);
    };

    const compositeChecks: Array<{ hit: boolean; match: Item | null; ambiguousNames: string[] }> = [];
    if (kol && normCode) {
      const kStr = String(kol);
      const gStr = gorooh !== null && gorooh !== undefined ? String(gorooh) : '2';
      compositeChecks.push(
        tryLookup(itemByExactAcc, `${kStr}${normCode}`),
        tryLookup(itemByNumAcc, stripLeadingZerosNumeric(`${kStr}${normCode}`)),
        tryLookup(itemByExactAcc, `${gStr}${kStr}${normCode}`),
        tryLookup(itemByKolTail, `${kStr}:${normCode}`),
        tryLookup(itemByKolTail, `${kStr}:${numCode}`)
      );
      if (moin !== null && moin !== undefined && moin > 0) {
        const mRaw = String(moin);
        const mPad2 = mRaw.padStart(2, '0');
        compositeChecks.push(
          tryLookup(itemByExactAcc, `${kStr}${mRaw}${normCode}`),
          tryLookup(itemByExactAcc, `${kStr}${mPad2}${normCode}`),
          tryLookup(itemByExactAcc, `${gStr}${kStr}${mRaw}${normCode}`),
          tryLookup(itemByExactAcc, `${gStr}${kStr}${mPad2}${normCode}`),
          tryLookup(itemByKolTail, `${kStr}:${mRaw}${normCode}`),
          tryLookup(itemByKolTail, `${kStr}:${mPad2}${normCode}`)
        );
      }
      for (const tail of buildAccountingTailKeys(normCode, kol, gorooh, moin)) {
        compositeChecks.push(
          tryLookup(itemByExactAcc, tail),
          tryLookup(itemByNumAcc, stripLeadingZerosNumeric(tail)),
          tryLookup(itemByKolTail, `${kStr}:${tail}`),
          tryLookup(itemByKolTail, `${kStr}:${stripLeadingZerosNumeric(tail)}`)
        );
      }
    }

    for (const r of [
      // Priority 1: Exact Item.accountId with tafsiliCode
      tryLookup(itemByExactAcc, normCode),
      // Priority 2: Leading-zero-stripped numeric Item.accountId with tafsiliCode
      tryLookup(itemByNumAcc, numCode),
      // Priority 3: Composite codes (Kol / Gorooh+Kol / Kol+Moin / normalized tail in both directions)
      ...compositeChecks,
      // Priority 4: Fallback to Item.code (when Item.accountId didn't match)
      tryLookup(itemByExactCode, normCode),
      tryLookup(itemByNumCode, numCode),
      // Priority 5: Fallback to tafsiliId against Item.accountId
      tryLookup(itemByExactAcc, normId),
      tryLookup(itemByNumAcc, numId),
    ]) {
      if (r.hit) {
        return {
          match: r.match,
          ambiguousCount: r.match ? 0 : r.ambiguousNames.length,
          ambiguousNames: r.ambiguousNames,
        };
      }
    }
    return { match: null, ambiguousCount: 0, ambiguousNames: [] };
  };

  const matchSupplier = (
    supplierCode: string | null | undefined,
    supplierTafsiliId?: string | null
  ): { match: Supplier | null; ambiguousCount: number } => {
    const normCode = normalizeSamanAccountingCode(supplierCode || '');
    const numCode = stripLeadingZerosNumeric(normCode);
    const normId = normalizeSamanAccountingCode(supplierTafsiliId || '');
    const numId = stripLeadingZerosNumeric(normId);

    for (const [map, key] of [
      [supByExactAcc, normCode],
      [supByNumAcc, numCode],
      [supByExactAcc, normId],
      [supByNumAcc, numId],
    ] as const) {
      if (!key) continue;
      const list = map.get(key) || [];
      if (list.length === 1) return { match: list[0], ambiguousCount: 0 };
      if (list.length > 1) {
        const activeOnly = list.filter((s) => s.isActive !== false);
        if (activeOnly.length === 1) return { match: activeOnly[0], ambiguousCount: 0 };
        return { match: null, ambiguousCount: list.length };
      }
    }
    return { match: null, ambiguousCount: 0 };
  };

  return { matchItem, matchSupplier };
}

export interface SamanIngestSummary {
  batchId: string;
  branchId: string;
  periodId: string;
  totalRadifReceived: number;
  insertedNew: number;
  updatedExisting: number;
  duplicatesSkipped: number;
  needsReviewCount: number;
  temporaryExcluded: number;
  outOfPeriodSkipped: number;
  rawMaterialPurchases: number;
  finishedProductPurchases: number;
  expensesCount: number;
  ignoredByPurchaseRef: number;
  sampleIgnoredPurchaseRefs?: string[];
  ignoredOtherLines: number;
}

function pickRawField(obj: unknown, ...candidates: string[]): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  const rec = obj as Record<string, unknown>;
  for (const name of candidates) {
    if (name in rec && rec[name] !== undefined && rec[name] !== null) {
      return rec[name];
    }
  }
  const lowerMap = new Map<string, unknown>();
  for (const [k, v] of Object.entries(rec)) {
    const lk = k.trim().replace(/ي/g, 'ی').replace(/ك/g, 'ک').toLowerCase();
    if (!lowerMap.has(lk) && v !== undefined && v !== null) {
      lowerMap.set(lk, v);
    }
  }
  for (const name of candidates) {
    const lk = name.trim().replace(/ي/g, 'ی').replace(/ك/g, 'ک').toLowerCase();
    if (lowerMap.has(lk)) return lowerMap.get(lk);
  }
  return undefined;
}

function normalizeSamanIdKey(val: unknown, maxLen = 64): string {
  const s = clampStr(val, maxLen);
  if (!s) return '';
  if (/^\d+\.0+$/.test(s)) return s.slice(0, s.indexOf('.'));
  return s;
}

/**
 * Ingests a batch of read-only Saman rows (`sanad`, `radif`, `tafsili`, `Inventory`, `Units`)
 * strictly into `saman_staging_records`. NEVER touches ERP operational collections.
 */
export async function ingestSamanBatch(
  agent: SamanAgentRecord,
  payload: SamanIngestBatchPayload,
  actorLabel = 'saman_agent',
  fallbackErp?: { items?: Item[]; products?: Product[]; suppliers?: Supplier[]; productCategories?: ProductCategory[] }
): Promise<SamanIngestSummary> {
  if (!agent.branchConfirmed || !agent.branchId) {
    throw new Error('شعبه ERP برای این نصب Saman هنوز تأیید نشده است؛ دریافت داده تا زمان تأیید شعبه مسدود است.');
  }
  if (!agent.periodId) {
    throw new Error('دوره مالی فعال ERP برای این نصب Saman انتخاب نشده است.');
  }
  if (agent.isPaused) {
    throw new Error('سرویس دریافت این عامل Saman در حالت توقف (Paused) قرار دارد.');
  }

  const sanadList = Array.isArray(payload.sanad) ? payload.sanad : [];
  const radifList = Array.isArray(payload.radif) ? payload.radif : [];
  if (sanadList.length > MAX_BATCH_SANAD || radifList.length > MAX_BATCH_RADIF) {
    throw new Error(
      `اندازه بسته ارسالی بیش از سقف مجاز است (حداکثر ${MAX_BATCH_SANAD} سند و ${MAX_BATCH_RADIF} ردیف در هر بسته).`
    );
  }

  const locked = await acquireSyncLock(agent.installationId);
  if (!locked) {
    throw new Error('یک عملیات دریافت دیگر برای این نصب Saman در حال اجرا است؛ لطفاً چند لحظه بعد تلاش کنید.');
  }

  const branchId = agent.branchId;
  const periodId = agent.periodId;
  const dateHint: SamanDateFormatHint = payload.dateFormatHint || agent.dateFormatHint || 'auto';
  const batchId = clampStr(payload.batchId || `batch-${Date.now()}`, 80);

  try {
    const ctx = await getPrimaryAndBranchPools(branchId);

    // Build lookup maps strictly from whitelisted columns (case-insensitive to handle any Access column casing)
    const sanadMap = new Map<string, SamanRawSanad>();
    for (const rawS of sanadList) {
      const code = normalizeSamanIdKey(pickRawField(rawS, 'Code'), 64);
      if (!code) continue;
      sanadMap.set(code, {
        Code: code,
        number: (pickRawField(rawS, 'number') as string | number | null) ?? null,
        temporary: (pickRawField(rawS, 'temporary') as boolean | number | string | null) ?? null,
        ref: (pickRawField(rawS, 'ref') as string | null) ?? null,
        flags: (pickRawField(rawS, 'flags') as string | number | null) ?? null,
        ref2: (pickRawField(rawS, 'ref2') as string | null) ?? null,
        ref3: (pickRawField(rawS, 'ref3') as string | null) ?? null,
      });
    }

    const tafsiliMap = new Map<string, { id: string; code: string; name: string }>();
    for (const rawT of payload.tafsili || []) {
      const tid = normalizeSamanIdKey(pickRawField(rawT, 'id'), 64);
      if (!tid) continue;
      const tCode = normalizeSamanIdKey(pickRawField(rawT, 'code', 'کد'), 64);
      const tName = normalizeSamanText(pickRawField(rawT, 'name', 'Title', 'Sharh', 'نام', 'عنوان') ?? '');
      tafsiliMap.set(tid, {
        id: tid,
        code: tCode,
        name: tName,
      });
    }

    const inventoryMap = new Map<string, SamanRawInventory>();
    for (const rawInv of payload.inventory || []) {
      const code = normalizeSamanIdKey(pickRawField(rawInv, 'Code'), 64);
      if (!code) continue;
      inventoryMap.set(code, {
        Code: code,
        buyPrice: (pickRawField(rawInv, 'buyPrice', 'قیمت_خرید', 'قيمت_خريد') as number | string | null) ?? null,
        fee: (pickRawField(rawInv, 'fee', 'فی', 'في') as number | string | null) ?? null,
        lastFee: (pickRawField(rawInv, 'lastFee', 'آخرین_فی', 'آخرين_في') as number | string | null) ?? null,
        unit: (pickRawField(rawInv, 'unit', 'واحد') as string | number | null) ?? null,
        unit2: (pickRawField(rawInv, 'unit2', 'واحد2') as string | number | null) ?? null,
        netWeight: (pickRawField(rawInv, 'netWeight', 'وزن خالص') as number | string | null) ?? null,
        foroosh: (pickRawField(rawInv, 'foroosh', 'Foroosh') as number | string | null) ?? null,
        shomaresh: (pickRawField(rawInv, 'shomaresh', 'شمارش') as number | string | null) ?? null,
      });
    }

    const unitsMap = new Map<string, SamanRawUnit>();
    for (const rawU of payload.units || []) {
      const key = normalizeSamanIdKey(pickRawField(rawU, 'type'), 64);
      if (!key) continue;
      unitsMap.set(key, {
        type: key,
        Title: (pickRawField(rawU, 'Title') as string | null) ?? null,
        value: (pickRawField(rawU, 'value') as number | string | null) ?? null,
      });
    }

    // Group `radif.Gorooh = 6` (suppliers), `0` (cash & bank), and `13` (receivables / بدهکاران) per identical `radif.Code`
    type SiblingAccountEntry = {
      tafsiliId: string;
      code: string;
      name: string;
      kol: number | null;
      moin: number | null;
      rtype: string | null;
    };
    const suppliersBySanadCode = new Map<string, SiblingAccountEntry[]>();
    const cashBankBySanadCode = new Map<string, SiblingAccountEntry[]>();
    const receivablesBySanadCode = new Map<string, SiblingAccountEntry[]>();
    for (const rawR of radifList) {
      const gorooh = safeInt(pickRawField(rawR, 'Gorooh'));
      if (gorooh !== 6 && gorooh !== 0 && gorooh !== 13) continue;
      const sCode = normalizeSamanIdKey(pickRawField(rawR, 'Code'), 64);
      const idPrimary = normalizeSamanIdKey(pickRawField(rawR, 'Id'), 64);
      const idT2 = normalizeSamanIdKey(pickRawField(rawR, 'T2'), 64);
      const idT3 = normalizeSamanIdKey(pickRawField(rawR, 'T3'), 64);
      const tId = (idPrimary && idPrimary !== '0' ? idPrimary : '') || (idT2 && idT2 !== '0' ? idT2 : '') || (idT3 && idT3 !== '0' ? idT3 : '');
      if (!sCode || !tId) continue;
      const taf = tafsiliMap.get(tId);
      const fallbackSharh = normalizeSamanText(pickRawField(rawR, 'Sharh') ?? '');
      const rowKol = safeInt(pickRawField(rawR, 'Kol'));
      const rowMoin = safeInt(pickRawField(rawR, 'Moin'));
      const rawRt = pickRawField(rawR, 'Rtype');
      const rowRtype = rawRt !== undefined && rawRt !== null ? String(rawRt).trim() : null;
      const targetMap =
        gorooh === 6
          ? suppliersBySanadCode
          : gorooh === 0
            ? cashBankBySanadCode
            : receivablesBySanadCode;
      const arr = targetMap.get(sCode) || [];
      if (!arr.some((x) => x.tafsiliId === tId)) {
        arr.push({
          tafsiliId: tId,
          code: taf?.code || tId,
          name: taf?.name || fallbackSharh || '',
          kol: rowKol,
          moin: rowMoin,
          rtype: rowRtype,
        });
      }
      targetMap.set(sCode, arr);
    }

    // Load ERP catalog + confirmed user mappings for strict accounting-code matching ONLY (never name-only matching)
    const erpSnap = await loadErpMatchingSnapshot(branchId, periodId, fallbackErp);
    const erpMatcher = buildErpAccountingMatcher(erpSnap);

    const manualMappingMap = new Map<
      string,
      { erpTargetType: 'item' | 'product' | 'supplier'; erpTargetId: string; erpTargetName: string }
    >();
    if (ctx.pg && ctx.branchPool) {
      const { rows: mapRows } = await ctx.branchPool.query(
        `SELECT saman_kind, saman_tafsili_id, erp_target_type, erp_target_id, erp_target_name
         FROM saman_entity_mappings WHERE branch_id = $1`,
        [branchId]
      );
      for (const mr of mapRows) {
        manualMappingMap.set(`${mr.saman_kind}:${mr.saman_tafsili_id}`, {
          erpTargetType: mr.erp_target_type,
          erpTargetId: String(mr.erp_target_id),
          erpTargetName: String(mr.erp_target_name || ''),
        });
      }
    } else {
      for (const mr of localStore.mappings.filter((m) => m.branchId === branchId)) {
        manualMappingMap.set(`${mr.samanKind}:${mr.samanTafsiliId}`, {
          erpTargetType: mr.erpTargetType,
          erpTargetId: mr.erpTargetId,
          erpTargetName: mr.erpTargetName,
        });
      }
    }

    const summary: SamanIngestSummary = {
      batchId,
      branchId,
      periodId,
      totalRadifReceived: radifList.length,
      insertedNew: 0,
      updatedExisting: 0,
      duplicatesSkipped: 0,
      needsReviewCount: 0,
      temporaryExcluded: 0,
      outOfPeriodSkipped: 0,
      rawMaterialPurchases: 0,
      finishedProductPurchases: 0,
      expensesCount: 0,
      ignoredByPurchaseRef: 0,
      sampleIgnoredPurchaseRefs: [],
      ignoredOtherLines: 0,
    };

    const ignoredPurchaseRefSamples = new Set<string>();
    let lastSanadCodeSeen: string | null = null;
    let lastRadifSerialSeen: string | null = null;

    // Pre-scan to identify vouchers (sanadCode) that have at least one valid purchase or expense line
    // so we can also stage their non-production counterpart lines (entityType='voucher_line')
    // enabling 100% balanced double-entry voucher posting in ERP Accounting without affecting purchase/price reports.
    const eligibleVoucherSanadCodes = new Set<string>();
    for (const rawR of radifList) {
      const sc = normalizeSamanIdKey(pickRawField(rawR, 'Code'), 64);
      if (!sc) continue;
      const g = safeInt(pickRawField(rawR, 'Gorooh'));
      const k = safeInt(pickRawField(rawR, 'Kol'));
      if (g === 3) continue; // Strictly exclude Saman production
      const hdr = sanadMap.get(sc);
      if (isSamanTemporaryDoc(hdr?.temporary)) continue;
      if (g === 12) {
        eligibleVoucherSanadCodes.add(sc);
      } else if (g === 2 && (k === 112 || k === 114)) {
        let rp = parseSamanPurchaseRef(hdr?.ref);
        if (!rp.isPurchaseRef && hdr?.ref2) {
          const rp2 = parseSamanPurchaseRef(hdr.ref2);
          if (rp2.isPurchaseRef) rp = rp2;
        }
        if (!rp.isPurchaseRef && hdr?.ref3) {
          const rp3 = parseSamanPurchaseRef(hdr.ref3);
          if (rp3.isPurchaseRef) rp = rp3;
        }
        if (rp.isPurchaseRef) {
          eligibleVoucherSanadCodes.add(sc);
        }
      }
    }

    for (const rawR of radifList) {
      const sanadCode = normalizeSamanIdKey(pickRawField(rawR, 'Code'), 64);
      const radifSerial = normalizeSamanIdKey(pickRawField(rawR, 'Serial'), 64);
      if (!sanadCode || !radifSerial) {
        summary.ignoredOtherLines++;
        continue;
      }
      lastSanadCodeSeen = sanadCode;
      lastRadifSerialSeen = radifSerial;

      const header = sanadMap.get(sanadCode);
      const gorooh = safeInt(pickRawField(rawR, 'Gorooh'));
      const kol = safeInt(pickRawField(rawR, 'Kol'));
      const moin = safeInt(pickRawField(rawR, 'Moin'));

      // Strictly exclude Saman production (Gorooh=3) per business policy
      if (gorooh === 3) {
        summary.ignoredOtherLines++;
        continue;
      }

      // Classify strictly per Section 5 & Section 10:
      // - Gorooh=2, Kol=112 + sanad.ref purchase marker (`-خ...`) -> purchase_raw_material
      // - Gorooh=2, Kol=114 + sanad.ref purchase marker (`-خ...`) -> purchase_finished_product
      // - Gorooh=12 -> expense (NEVER item purchase price)
      // - Counterpart lines (Gorooh=0/6/13/...) on eligible purchase/expense vouchers -> voucher_line (for balanced GL)
      let refParsed = parseSamanPurchaseRef(header?.ref);
      if (!refParsed.isPurchaseRef && header?.ref2) {
        const ref2Parsed = parseSamanPurchaseRef(header.ref2);
        if (ref2Parsed.isPurchaseRef) refParsed = ref2Parsed;
      }
      if (!refParsed.isPurchaseRef && header?.ref3) {
        const ref3Parsed = parseSamanPurchaseRef(header.ref3);
        if (ref3Parsed.isPurchaseRef) refParsed = ref3Parsed;
      }

      let entityType: SamanEntityType | null = null;
      const reviewReasons: string[] = [];

      if (gorooh === 12) {
        entityType = 'expense';
      } else if (gorooh === 2 && (kol === 112 || kol === 114)) {
        if (!refParsed.isPurchaseRef) {
          // Non-purchase movement on Kol 112/114 (e.g. transfer/opening/adjustment) -> NOT direct purchase!
          summary.ignoredByPurchaseRef++;
          summary.ignoredOtherLines++;
          if (ignoredPurchaseRefSamples.size < 8) {
            const sampleVal = !header
              ? `(بدون هدر sanad برای Code=${sanadCode})`
              : (clampStr(header.ref, 40) || '(ref خالی)');
            ignoredPurchaseRefSamples.add(sampleVal);
          }
          continue;
        }
        entityType = kol === 112 ? 'purchase_raw_material' : 'purchase_finished_product';
      } else if (eligibleVoucherSanadCodes.has(sanadCode)) {
        entityType = 'voucher_line';
      } else {
        summary.ignoredOtherLines++;
        continue;
      }

      const tempRaw =
        header?.temporary !== undefined && header?.temporary !== null ? String(header.temporary) : null;
      const isTemporary = isSamanTemporaryDoc(header?.temporary);
      if (isTemporary) {
        summary.temporaryExcluded++;
        continue;
      }

      // Date parsing without guessing (Section 2)
      const rawDateField = pickRawField(rawR, 'Date');
      const parsedDate = parseSamanRadifDate(rawDateField, dateHint);
      if (parsedDate.confidence !== 'verified') {
        reviewReasons.push(
          parsedDate.warningFa || 'قالب تاریخ ردیف نامطمئن است؛ تاریخ خام حفظ و فیلتر بازه دوره اعمال نشد.'
        );
      } else if (parsedDate.jalaliDate) {
        // Apply ERP period start/end filter ONLY when date is 100% verified!
        if (agent.periodStartDate) {
          const cmpStart = compareJalaliDates(parsedDate.jalaliDate, agent.periodStartDate);
          if (cmpStart !== null && cmpStart < 0) {
            summary.outOfPeriodSkipped++;
            continue;
          }
        }
        if (agent.periodEndDate) {
          const cmpEnd = compareJalaliDates(parsedDate.jalaliDate, agent.periodEndDate);
          if (cmpEnd !== null && cmpEnd > 0) {
            summary.outOfPeriodSkipped++;
            continue;
          }
        }
      }

      // Extract tafsili details
      const rawIdPrimary = normalizeSamanIdKey(pickRawField(rawR, 'Id'), 64);
      const tafsiliId = (rawIdPrimary && rawIdPrimary !== '0' ? rawIdPrimary : '') || null;
      const taf = tafsiliId ? tafsiliMap.get(tafsiliId) : undefined;
      const tafsiliCode = taf?.code || null;
      const tafsiliName = taf?.name || null;

      // Amounts & unit price strictly in Rials (NEVER divide by 10, NEVER convert units)
      const qty = safeFiniteNumber(pickRawField(rawR, 'Count'));
      const amountRial = safeFiniteNumber(pickRawField(rawR, 'Sum'));
      const rawRtypeVal = pickRawField(rawR, 'Rtype');
      const rtypeRaw = rawRtypeVal !== undefined && rawRtypeVal !== null ? String(rawRtypeVal).trim() : null;
      const flagsRaw = header?.flags !== undefined && header?.flags !== null ? String(header.flags).trim() : null;
      const sharh = normalizeSamanText(pickRawField(rawR, 'Sharh') ?? '');
      const unitCode = normalizeSamanIdKey(pickRawField(rawR, 'Unit'), 64);
      const unitMeta = unitCode ? unitsMap.get(unitCode) : undefined;
      const invMeta = tafsiliCode ? inventoryMap.get(tafsiliCode) : undefined;
      const unitLabel =
        normalizeSamanText(unitMeta?.Title || invMeta?.unit || unitCode || '') || null;
      const r: SamanRawRadif = {
        Serial: radifSerial,
        Code: sanadCode,
        Gorooh: gorooh,
        Kol: kol,
        Moin: moin,
        Id: tafsiliId,
        Sum: amountRial,
        Date: rawDateField as string | number | null,
        Sharh: sharh,
        Rate: pickRawField(rawR, 'Rate') as number | string | null,
        Count: qty,
        Rtype: rawRtypeVal as number | string | null,
        Unit: unitCode,
        Anbar: pickRawField(rawR, 'Anbar') as number | string | null,
        Link: pickRawField(rawR, 'Link') as number | string | null,
        Cref: pickRawField(rawR, 'Cref') as string | number | null,
        Cpre: pickRawField(rawR, 'Cpre') as string | number | null,
        Cnext: pickRawField(rawR, 'Cnext') as string | number | null,
        Count1: pickRawField(rawR, 'Count1') as number | string | null,
        Unit1: pickRawField(rawR, 'Unit1') as number | string | null,
        T2: pickRawField(rawR, 'T2') as string | number | null,
        T3: pickRawField(rawR, 'T3') as string | number | null,
        Sum2: pickRawField(rawR, 'Sum2') as number | string | null,
      };

      const rtypeMeta = getSamanRtypeMeta(rtypeRaw);
      let unitPriceRial: number | null = null;
      if (entityType === 'purchase_raw_material' || entityType === 'purchase_finished_product') {
        if (qty === null || qty <= 0) {
          reviewReasons.push('مقدار خرید (Count) صفر، منفی یا نامعتبر است؛ قیمت واحد محاسبه نشد.');
        }
        if (amountRial === null || amountRial === 0) {
          reviewReasons.push('مبلغ خرید (Sum) صفر یا نامعتبر است؛ جهت سند نیازمند بررسی است.');
        } else if (amountRial < 0) {
          reviewReasons.push('مبلغ کل خرید (Sum) منفی است — بدون تأیید صریح کاربر در قیمت خرید ثبت نمی‌شود.');
        }
        if (qty !== null && qty > 0 && amountRial !== null && amountRial !== 0) {
          unitPriceRial = Math.round(Math.abs(amountRial) / qty);
        }
        if (!tafsiliId || (!tafsiliCode && !tafsiliName)) {
          reviewReasons.push('اطلاعات تفصیلی کالا (tafsili) برای این ردیف کامل نیست.');
        }
        // Check return / corrective hints in description
        if (/(برگشت|مرجوع|اصلاح|ابطال|تعدیل)/i.test(sharh)) {
          reviewReasons.push('شرح سند شامل کلیدواژه مرجوعی/اصلاحی است و تا زمان بررسی وارد قیمت قطعی نمی‌شود.');
        }
        // Saman Rtype semantics: 1 = Debit, 2 = Credit (allowed for purchase pricing — does NOT block), 0 = Neutral
        if (rtypeMeta.code === '0') {
          reviewReasons.push('ماهیت ردیف نه بدهکار و نه بستانکار (Rtype=0) است؛ تا زمان بررسی وارد قیمت قطعی نمی‌شود.');
        } else if (rtypeRaw && rtypeMeta.code === 'unknown') {
          reviewReasons.push(`مقدار ناشناخته Rtype (${rtypeRaw}) مشاهده شد؛ جهت ردیف نیازمند بررسی است.`);
        }
        if (flagsRaw && flagsRaw !== '0') {
          reviewReasons.push(`مقدار خام flags سند (${flagsRaw}) غیرصفر است؛ وضعیت سند نیازمند بررسی است.`);
        }
      } else if (entityType === 'expense') {
        // Expense (Gorooh=12)
        if (amountRial === null || amountRial === 0) {
          reviewReasons.push('مبلغ هزینه (Sum) صفر یا نامعتبر است.');
        } else if (amountRial < 0) {
          reviewReasons.push('مبلغ هزینه منفی است (احتمال برگشت/اصلاح هزینه)؛ جهت مبلغ نیازمند بررسی است.');
        }
        if (rtypeMeta.code === '2') {
          reviewReasons.push('ماهیت ردیف هزینه بستانکار (Rtype=2) است (احتمال برگشت یا کاهش هزینه)؛ نیازمند بررسی.');
        } else if (rtypeMeta.code === '0') {
          reviewReasons.push('ماهیت ردیف هزینه نه بدهکار و نه بستانکار (Rtype=0) است؛ نیازمند بررسی.');
        }
        if (/(برگشت|اصلاح|ابطال)/i.test(sharh)) {
          reviewReasons.push('شرح هزینه شامل کلیدواژه اصلاحی/برگشتی است؛ نیازمند بررسی.');
        }
      } else {
        // Counterpart balancing line (voucher_line) — isolated from purchase/price review rules
        if (amountRial === null || amountRial === 0) {
          reviewReasons.push('مبلغ ردیف طرف مقابل سند (Sum) صفر است.');
        }
      }

      // Supplier (Gorooh=6) and Cash/Bank (Gorooh=0) identification for purchase lines (same radif.Code)
      let supplierTafsiliId: string | null = null;
      let supplierCode: string | null = null;
      let supplierName: string | null = null;
      let supplierAmbiguous = false;
      let matchedErpSupplierId: string | null = null;
      let matchedErpSupplierName: string | null = null;

      let cashBankTafsiliId: string | null = null;
      let cashBankCode: string | null = null;
      let cashBankName: string | null = null;

      let receivableTafsiliId: string | null = null;
      let receivableCode: string | null = null;
      let receivableName: string | null = null;

      if (entityType === 'purchase_raw_material' || entityType === 'purchase_finished_product') {
        const docSuppliers = suppliersBySanadCode.get(sanadCode) || [];
        if (docSuppliers.length === 1) {
          supplierTafsiliId = docSuppliers[0].tafsiliId;
          supplierCode = docSuppliers[0].code;
          supplierName = docSuppliers[0].name || null;

          // 1) Check manual confirmed mapping
          const manualSup = manualMappingMap.get(`supplier:${supplierTafsiliId}`);
          if (manualSup) {
            matchedErpSupplierId = manualSup.erpTargetId;
            matchedErpSupplierName = manualSup.erpTargetName;
          } else {
            // 2) Match ONLY by supplier accounting code (NEVER by name alone!)
            const supRes = erpMatcher.matchSupplier(supplierCode, supplierTafsiliId);
            if (supRes.match) {
              matchedErpSupplierId = supRes.match.id;
              matchedErpSupplierName = supRes.match.name;
            } else if (supRes.ambiguousCount > 1) {
              supplierAmbiguous = true;
              reviewReasons.push(`کد حسابداری تأمین‌کننده (${supplierCode}) با بیش از یک تأمین‌کننده ERP تطابق دارد.`);
            }
          }
        } else if (docSuppliers.length > 1) {
          supplierAmbiguous = true;
          supplierTafsiliId = docSuppliers[0].tafsiliId;
          supplierCode = docSuppliers.map((d) => d.code).join(' / ');
          supplierName = docSuppliers.map((d) => d.name || d.code).join(' ، ');
          reviewReasons.push(
            `در سند ${sanadCode} تعداد ${docSuppliers.length} تأمین‌کننده متناظر (گروه ۶) وجود دارد؛ نیازمند بررسی دستی است.`
          );
        }

        const docCashBanks = cashBankBySanadCode.get(sanadCode) || [];
        if (docCashBanks.length === 1) {
          cashBankTafsiliId = docCashBanks[0].tafsiliId;
          cashBankCode = docCashBanks[0].code;
          cashBankName = docCashBanks[0].name || null;
        } else if (docCashBanks.length > 1) {
          cashBankTafsiliId = docCashBanks[0].tafsiliId;
          cashBankCode = docCashBanks.map((c) => c.code).join(' / ');
          cashBankName = docCashBanks.map((c) => c.name || c.code).join(' ، ');
        }

        const docReceivables = receivablesBySanadCode.get(sanadCode) || [];
        if (docReceivables.length === 1) {
          receivableTafsiliId = docReceivables[0].tafsiliId;
          receivableCode = docReceivables[0].code;
          receivableName = docReceivables[0].name || null;
        } else if (docReceivables.length > 1) {
          receivableTafsiliId = docReceivables[0].tafsiliId;
          receivableCode = docReceivables.map((rec) => rec.code).join(' / ');
          receivableName = docReceivables.map((rec) => rec.name || rec.code).join(' ، ');
        }
      }

      // Inventory Item matching for BOTH Kol 112 (raw materials) AND Kol 114 (purchased items) against شناسنامه کالا (Item)
      let matchedErpEntityType: 'item' | 'product' | null = null;
      let matchedErpEntityId: string | null = null;
      let matchedErpEntityName: string | null = null;

      if ((entityType === 'purchase_raw_material' || entityType === 'purchase_finished_product') && tafsiliId) {
        const manualKey = entityType === 'purchase_raw_material' ? `raw_material:${tafsiliId}` : `purchased_product:${tafsiliId}`;
        const manualMap = manualMappingMap.get(manualKey);
        if (manualMap && (manualMap.erpTargetType === 'item' || manualMap.erpTargetType === 'product')) {
          matchedErpEntityType = manualMap.erpTargetType;
          matchedErpEntityId = manualMap.erpTargetId;
          matchedErpEntityName = manualMap.erpTargetName;
        } else {
          const itemRes = erpMatcher.matchItem(tafsiliCode, tafsiliId, kol, gorooh, moin);
          if (itemRes.match) {
            matchedErpEntityType = 'item';
            matchedErpEntityId = itemRes.match.id;
            matchedErpEntityName = itemRes.match.name;
          } else if (itemRes.ambiguousCount > 1) {
            reviewReasons.push(
              `کد حسابداری کالا (${tafsiliCode || tafsiliId}) با بیش از یک کالا در شناسنامه کالا تطابق دارد (${itemRes.ambiguousNames.slice(0, 3).join('، ')}).`
            );
          }
        }
      }

      const uniqueSourceKey = `${SAMAN_SOURCE_ID}:${branchId}:${periodId}:${entityType}:${sanadCode}:${radifSerial}`;
      const refinedPayload = {
        sanadNumber: header?.number ?? null,
        ref2: header?.ref2 ?? null,
        ref3: header?.ref3 ?? null,
        rate: safeFiniteNumber(r.Rate),
        count1: safeFiniteNumber(r.Count1),
        unit1: r.Unit1 ?? null,
        link: r.Link ?? null,
        cref: r.Cref ?? null,
        cpre: r.Cpre ?? null,
        cnext: r.Cnext ?? null,
        t2: r.T2 ?? null,
        t3: r.T3 ?? null,
        sum2: safeFiniteNumber(r.Sum2),
        suppliers: (suppliersBySanadCode.get(sanadCode) || []).map((sup) => ({
          tafsiliId: sup.tafsiliId,
          accountingCode: sup.code,
          accountName: sup.name,
          kol: sup.kol,
          moin: sup.moin,
          rtype: sup.rtype,
        })),
        cashBankAccounts: (cashBankBySanadCode.get(sanadCode) || []).map((cb) => ({
          tafsiliId: cb.tafsiliId,
          accountingCode: cb.code,
          accountName: cb.name,
          kol: cb.kol,
          moin: cb.moin,
          rtype: cb.rtype,
        })),
        receivableAccounts: (receivablesBySanadCode.get(sanadCode) || []).map((rec) => ({
          tafsiliId: rec.tafsiliId,
          accountingCode: rec.code,
          accountName: rec.name,
          kol: rec.kol,
          moin: rec.moin,
          rtype: rec.rtype,
        })),
        inventoryRef: invMeta
          ? {
              buyPrice: safeFiniteNumber(invMeta.buyPrice),
              fee: safeFiniteNumber(invMeta.fee),
              lastFee: safeFiniteNumber(invMeta.lastFee),
              unit: invMeta.unit ?? null,
              unit2: invMeta.unit2 ?? null,
              netWeight: safeFiniteNumber(invMeta.netWeight),
            }
          : null,
      };

      const sourceHash = computeSourceHash({
        sanadCode,
        sanadRef: refParsed.rawRef,
        radifSerial,
        gorooh,
        kol,
        moin,
        tafsiliId,
        tafsiliCode,
        tafsiliName,
        supplierTafsiliId,
        supplierCode,
        supplierName,
        cashBankTafsiliId,
        cashBankCode,
        cashBankName,
        receivableTafsiliId,
        receivableCode,
        receivableName,
        rawDate: parsedDate.rawDate,
        qty,
        amountRial,
        rtypeRaw,
        flagsRaw,
        sharh,
      });

      const initialStatus: SamanStagingStatus = reviewReasons.length > 0 ? 'needs_review' : 'new';

      if (entityType === 'purchase_raw_material') summary.rawMaterialPurchases++;
      else if (entityType === 'purchase_finished_product') summary.finishedProductPurchases++;
      else if (entityType === 'expense') summary.expensesCount++;

      if (ctx.pg && ctx.branchPool) {
        const existingRes = await ctx.branchPool.query<{
          id: number;
          source_hash: string;
          status: string;
          revision_count: number;
          matched_erp_entity_id: string | null;
          matched_erp_supplier_id: string | null;
        }>(
          `SELECT id, source_hash, status, revision_count, matched_erp_entity_id, matched_erp_supplier_id
           FROM saman_staging_records
           WHERE unique_source_key = $1
           LIMIT 1`,
          [uniqueSourceKey]
        );

        if (existingRes.rows.length > 0) {
          const ex = existingRes.rows[0];
          if (ex.source_hash === sourceHash) {
            // Even on unchanged source hash, backfill newly discovered deterministic ERP matches on unmatched rows!
            if (
              (!ex.matched_erp_entity_id && matchedErpEntityId) ||
              (!ex.matched_erp_supplier_id && matchedErpSupplierId)
            ) {
              await ctx.branchPool.query(
                `UPDATE saman_staging_records
                 SET matched_erp_entity_type = COALESCE(matched_erp_entity_type, $1),
                     matched_erp_entity_id = COALESCE(matched_erp_entity_id, $2),
                     matched_erp_entity_name = COALESCE(matched_erp_entity_name, $3),
                     matched_erp_supplier_id = COALESCE(matched_erp_supplier_id, $4),
                     matched_erp_supplier_name = COALESCE(matched_erp_supplier_name, $5),
                     updated_at = NOW()
                 WHERE id = $6`,
                [
                  matchedErpEntityType,
                  matchedErpEntityId,
                  matchedErpEntityName,
                  matchedErpSupplierId,
                  matchedErpSupplierName,
                  ex.id,
                ]
              );
              summary.updatedExisting++;
            } else {
              summary.duplicatesSkipped++;
            }
            continue;
          }
          // Source record changed -> update staging with incremented revision_count, NEVER mutate ERP!
          const nextStatus: SamanStagingStatus =
            reviewReasons.length > 0 ? 'needs_review' : 'updated';
          await ctx.branchPool.query(
            `UPDATE saman_staging_records
             SET sanad_number = $1, sanad_ref = $2, purchase_number = $3,
                 sanad_temporary_raw = $4, is_temporary = $5, sanad_flags_raw = $6,
                 gorooh = $7, kol = $8, moin = $9,
                 tafsili_id = $10, tafsili_code = $11, tafsili_name = $12,
                 supplier_tafsili_id = $13, supplier_code = $14, supplier_name = $15, supplier_ambiguous = $16,
                 cash_bank_tafsili_id = $17, cash_bank_code = $18, cash_bank_name = $19,
                 receivable_tafsili_id = $20, receivable_code = $21, receivable_name = $22,
                 matched_erp_entity_type = COALESCE(matched_erp_entity_type, $23),
                 matched_erp_entity_id = COALESCE(matched_erp_entity_id, $24),
                 matched_erp_entity_name = COALESCE(matched_erp_entity_name, $25),
                 matched_erp_supplier_id = COALESCE(matched_erp_supplier_id, $26),
                 matched_erp_supplier_name = COALESCE(matched_erp_supplier_name, $27),
                 raw_date = $28, jalali_date = $29, jalali_year = $30, jalali_month = $31, date_confidence = $32,
                 quantity = $33, amount_rial = $34, unit_price_rial = $35, unit_label = $36,
                 rtype_raw = $37, sharh = $38, anbar = $39,
                 refined_payload = $40::jsonb, source_hash = $41,
                 revision_count = revision_count + 1,
                 status = $42, review_reasons = $43::jsonb, updated_at = NOW()
             WHERE id = $44`,
            [
              header?.number !== undefined && header?.number !== null ? String(header.number) : null,
              refParsed.rawRef || null,
              refParsed.purchaseNumber,
              tempRaw,
              isTemporary,
              flagsRaw,
              gorooh,
              kol,
              moin,
              tafsiliId,
              tafsiliCode,
              tafsiliName,
              supplierTafsiliId,
              supplierCode,
              supplierName,
              supplierAmbiguous,
              cashBankTafsiliId,
              cashBankCode,
              cashBankName,
              receivableTafsiliId,
              receivableCode,
              receivableName,
              matchedErpEntityType,
              matchedErpEntityId,
              matchedErpEntityName,
              matchedErpSupplierId,
              matchedErpSupplierName,
              parsedDate.rawDate || null,
              parsedDate.jalaliDate,
              parsedDate.jalaliYear,
              parsedDate.jalaliMonth,
              parsedDate.confidence,
              qty,
              amountRial,
              unitPriceRial,
              unitLabel,
              rtypeRaw,
              sharh || null,
              r.Anbar !== undefined && r.Anbar !== null ? String(r.Anbar) : null,
              JSON.stringify(refinedPayload),
              sourceHash,
              nextStatus,
              JSON.stringify(reviewReasons),
              ex.id,
            ]
          );
          summary.updatedExisting++;
          if (nextStatus === 'needs_review') summary.needsReviewCount++;
        } else {
          await ctx.branchPool.query(
            `INSERT INTO saman_staging_records
              (source, installation_id, branch_id, period_id, entity_type, unique_source_key,
               sanad_code, sanad_number, sanad_ref, purchase_number, sanad_temporary_raw, is_temporary, sanad_flags_raw,
               radif_serial, gorooh, kol, moin,
               tafsili_id, tafsili_code, tafsili_name,
               supplier_tafsili_id, supplier_code, supplier_name, supplier_ambiguous,
               cash_bank_tafsili_id, cash_bank_code, cash_bank_name,
               receivable_tafsili_id, receivable_code, receivable_name,
               matched_erp_entity_type, matched_erp_entity_id, matched_erp_entity_name,
               matched_erp_supplier_id, matched_erp_supplier_name,
               raw_date, jalali_date, jalali_year, jalali_month, date_confidence,
               quantity, amount_rial, unit_price_rial, unit_label,
               rtype_raw, sharh, anbar, refined_payload, source_hash, revision_count, status, review_reasons)
             VALUES
              ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48::jsonb,$49,1,$50,$51::jsonb)`,
            [
              SAMAN_SOURCE_ID,
              agent.installationId,
              branchId,
              periodId,
              entityType,
              uniqueSourceKey,
              sanadCode,
              header?.number !== undefined && header?.number !== null ? String(header.number) : null,
              refParsed.rawRef || null,
              refParsed.purchaseNumber,
              tempRaw,
              isTemporary,
              flagsRaw,
              radifSerial,
              gorooh,
              kol,
              moin,
              tafsiliId,
              tafsiliCode,
              tafsiliName,
              supplierTafsiliId,
              supplierCode,
              supplierName,
              supplierAmbiguous,
              cashBankTafsiliId,
              cashBankCode,
              cashBankName,
              receivableTafsiliId,
              receivableCode,
              receivableName,
              matchedErpEntityType,
              matchedErpEntityId,
              matchedErpEntityName,
              matchedErpSupplierId,
              matchedErpSupplierName,
              parsedDate.rawDate || null,
              parsedDate.jalaliDate,
              parsedDate.jalaliYear,
              parsedDate.jalaliMonth,
              parsedDate.confidence,
              qty,
              amountRial,
              unitPriceRial,
              unitLabel,
              rtypeRaw,
              sharh || null,
              r.Anbar !== undefined && r.Anbar !== null ? String(r.Anbar) : null,
              JSON.stringify(refinedPayload),
              sourceHash,
              initialStatus,
              JSON.stringify(reviewReasons),
            ]
          );
          summary.insertedNew++;
          if (initialStatus === 'needs_review') summary.needsReviewCount++;
        }
      } else {
        // Local dev memory store
        const existingIdx = localStore.staging.findIndex((s) => s.uniqueSourceKey === uniqueSourceKey);
        const nowIso = new Date().toISOString();
        if (existingIdx >= 0) {
          const ex = localStore.staging[existingIdx];
          if (ex.sourceHash === sourceHash) {
            summary.duplicatesSkipped++;
            continue;
          }
          const nextStatus: SamanStagingStatus =
            reviewReasons.length > 0 ? 'needs_review' : 'updated';
          localStore.staging[existingIdx] = {
            ...ex,
            sanadNumber: header?.number !== undefined && header?.number !== null ? String(header.number) : null,
            sanadRef: refParsed.rawRef || null,
            purchaseNumber: refParsed.purchaseNumber,
            sanadTemporaryRaw: tempRaw,
            isTemporary,
            sanadFlagsRaw: flagsRaw,
            gorooh,
            kol,
            moin,
            tafsiliId,
            tafsiliCode,
            tafsiliName,
            supplierTafsiliId,
            supplierCode,
            supplierName,
            supplierAmbiguous,
            cashBankTafsiliId,
            cashBankCode,
            cashBankName,
            receivableTafsiliId,
            receivableCode,
            receivableName,
            matchedErpEntityType: ex.matchedErpEntityType || matchedErpEntityType,
            matchedErpEntityId: ex.matchedErpEntityId || matchedErpEntityId,
            matchedErpEntityName: ex.matchedErpEntityName || matchedErpEntityName,
            matchedErpSupplierId: ex.matchedErpSupplierId || matchedErpSupplierId,
            matchedErpSupplierName: ex.matchedErpSupplierName || matchedErpSupplierName,
            rawDate: parsedDate.rawDate || null,
            jalaliDate: parsedDate.jalaliDate,
            jalaliYear: parsedDate.jalaliYear,
            jalaliMonth: parsedDate.jalaliMonth,
            dateConfidence: parsedDate.confidence,
            quantity: qty,
            amountRial,
            unitPriceRial,
            unitLabel,
            rtypeRaw,
            sharh: sharh || null,
            anbar: r.Anbar !== undefined && r.Anbar !== null ? String(r.Anbar) : null,
            sourceHash,
            revisionCount: ex.revisionCount + 1,
            status: nextStatus,
            reviewReasons,
            updatedAt: nowIso,
          };
          summary.updatedExisting++;
          if (nextStatus === 'needs_review') summary.needsReviewCount++;
        } else {
          localStore.staging.unshift({
            id: nextLocalId(),
            source: SAMAN_SOURCE_ID,
            installationId: agent.installationId,
            branchId,
            periodId,
            entityType,
            uniqueSourceKey,
            sanadCode,
            sanadNumber: header?.number !== undefined && header?.number !== null ? String(header.number) : null,
            sanadRef: refParsed.rawRef || null,
            purchaseNumber: refParsed.purchaseNumber,
            sanadTemporaryRaw: tempRaw,
            isTemporary,
            sanadFlagsRaw: flagsRaw,
            radifSerial,
            gorooh,
            kol,
            moin,
            tafsiliId,
            tafsiliCode,
            tafsiliName,
            supplierTafsiliId,
            supplierCode,
            supplierName,
            supplierAmbiguous,
            cashBankTafsiliId,
            cashBankCode,
            cashBankName,
            receivableTafsiliId,
            receivableCode,
            receivableName,
            matchedErpEntityType,
            matchedErpEntityId,
            matchedErpEntityName,
            matchedErpSupplierId,
            matchedErpSupplierName,
            rawDate: parsedDate.rawDate || null,
            jalaliDate: parsedDate.jalaliDate,
            jalaliYear: parsedDate.jalaliYear,
            jalaliMonth: parsedDate.jalaliMonth,
            dateConfidence: parsedDate.confidence,
            quantity: qty,
            amountRial,
            unitPriceRial,
            unitLabel,
            rtypeRaw,
            sharh: sharh || null,
            anbar: r.Anbar !== undefined && r.Anbar !== null ? String(r.Anbar) : null,
            sourceHash,
            revisionCount: 1,
            status: initialStatus,
            reviewReasons,
            approvedBy: null,
            approvedAt: null,
            transferResult: null,
            transferError: null,
            receivedAt: nowIso,
            updatedAt: nowIso,
          });
          summary.insertedNew++;
          if (initialStatus === 'needs_review') summary.needsReviewCount++;
        }
      }
    }

    // Persist checkpoint per (installationId, branchId, periodId, entityType)
    const cpEntity = clampStr(payload.checkpoint?.entityType || 'all', 48);
    const cpSanad = payload.checkpoint?.lastSanadCode || lastSanadCodeSeen;
    const cpSerial = payload.checkpoint?.lastRadifSerial || lastRadifSerialSeen;
    if (ctx.pg && ctx.branchPool) {
      await ctx.branchPool.query(
        `INSERT INTO saman_sync_checkpoints
          (source, installation_id, branch_id, period_id, entity_type, last_sanad_code, last_radif_serial, last_batch_id, rows_processed, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
         ON CONFLICT (installation_id, branch_id, period_id, entity_type)
         DO UPDATE SET last_sanad_code = EXCLUDED.last_sanad_code,
                       last_radif_serial = EXCLUDED.last_radif_serial,
                       last_batch_id = EXCLUDED.last_batch_id,
                       rows_processed = saman_sync_checkpoints.rows_processed + EXCLUDED.rows_processed,
                       updated_at = NOW()`,
        [SAMAN_SOURCE_ID, agent.installationId, branchId, periodId, cpEntity, cpSanad, cpSerial, batchId, radifList.length]
      );
    } else {
      const idx = localStore.checkpoints.findIndex(
        (c) =>
          c.installationId === agent.installationId &&
          c.branchId === branchId &&
          c.periodId === periodId &&
          c.entityType === cpEntity
      );
      const cpRow = {
        installationId: agent.installationId,
        branchId,
        periodId,
        entityType: cpEntity,
        lastSanadCode: cpSanad,
        lastRadifSerial: cpSerial,
        lastBatchId: batchId,
        rowsProcessed: radifList.length + (idx >= 0 ? localStore.checkpoints[idx].rowsProcessed : 0),
        updatedAt: new Date().toISOString(),
      };
      if (idx >= 0) localStore.checkpoints[idx] = cpRow;
      else localStore.checkpoints.push(cpRow);
    }

    summary.sampleIgnoredPurchaseRefs = Array.from(ignoredPurchaseRefSamples);
    await releaseSyncLock(agent.installationId, true, null);
    await logSamanAudit({
      installationId: agent.installationId,
      branchId,
      periodId,
      action: 'batch_ingested',
      actorUsername: actorLabel,
      status: summary.needsReviewCount > 0 ? 'warning' : 'success',
      message: `بسته ${batchId} در staging ذخیره شد: مواد اولیه ${summary.rawMaterialPurchases}، محصول آماده ${summary.finishedProductPurchases}، هزینه ${summary.expensesCount} (${summary.insertedNew} جدید، ${summary.updatedExisting} ویرایش‌شده، ${summary.duplicatesSkipped} تکراری${summary.outOfPeriodSkipped > 0 ? `، ${summary.outOfPeriodSkipped} ردیف خارج از بازه تاریخ انتقال (${agent.periodStartDate || '—'} تا ${agent.periodEndDate || '—'})` : ''}${summary.ignoredByPurchaseRef > 0 ? `، ${summary.ignoredByPurchaseRef} ردیف کل ۱۱۲/۱۱۴ بدون علامت خرید` : ''}).`,
      details: summary as unknown as Record<string, unknown>,
    });

    return summary;
  } catch (err: any) {
    const errMsg = err?.message || 'خطا در پردازش بسته Saman';
    await releaseSyncLock(agent.installationId, false, errMsg);
    await logSamanAudit({
      installationId: agent.installationId,
      branchId,
      periodId,
      action: 'batch_ingest_failed',
      actorUsername: actorLabel,
      status: 'error',
      message: errMsg,
    });
    throw err;
  }
}

// ==================== 3. OVERVIEW, STAGING QUERIES, REPORTS & MATCHING ====================

export async function getSamanOverview(branchId: string, periodId: string) {
  const ctx = await getPrimaryAndBranchPools(branchId);
  const agents = await listSamanAgents(ctx.resolvedBranchId);

  const counts = {
    total: 0,
    purchasesRaw: 0,
    purchasesFinished: 0,
    expenses: 0,
    voucherLines: 0,
    newCount: 0,
    updatedCount: 0,
    duplicateCount: 0,
    needsReviewCount: 0,
    approvedCount: 0,
    transferredCount: 0,
    rejectedCount: 0,
    unmatchedEntities: 0,
    unmatchedSuppliers: 0,
    priceHistoryCount: 0,
  };

  if (ctx.pg && ctx.branchPool) {
    const { rows } = await ctx.branchPool.query(
      `SELECT entity_type, status,
              matched_erp_entity_id IS NULL AS missing_entity,
              (supplier_tafsili_id IS NOT NULL AND matched_erp_supplier_id IS NULL) AS missing_supplier,
              COUNT(*)::int AS cnt
       FROM saman_staging_records
       WHERE branch_id = $1 AND ($2 = '' OR period_id = $2)
       GROUP BY entity_type, status, missing_entity, missing_supplier`,
      [ctx.resolvedBranchId, periodId || '']
    );
    for (const r of rows) {
      const c = Number(r.cnt || 0);
      counts.total += c;
      if (r.entity_type === 'purchase_raw_material') counts.purchasesRaw += c;
      else if (r.entity_type === 'purchase_finished_product') counts.purchasesFinished += c;
      else if (r.entity_type === 'expense') counts.expenses += c;
      else if (r.entity_type === 'voucher_line') counts.voucherLines += c;

      if (r.status === 'new') counts.newCount += c;
      else if (r.status === 'updated') counts.updatedCount += c;
      else if (r.status === 'duplicate') counts.duplicateCount += c;
      else if (r.status === 'needs_review') counts.needsReviewCount += c;
      else if (r.status === 'approved') counts.approvedCount += c;
      else if (r.status === 'transferred') counts.transferredCount += c;
      else if (r.status === 'rejected') counts.rejectedCount += c;

      if (
        (r.entity_type === 'purchase_raw_material' || r.entity_type === 'purchase_finished_product') &&
        r.missing_entity
      ) {
        counts.unmatchedEntities += c;
      }
      if (
        (r.entity_type === 'purchase_raw_material' || r.entity_type === 'purchase_finished_product') &&
        r.missing_supplier
      ) {
        counts.unmatchedSuppliers += c;
      }
    }

    const histRes = await ctx.branchPool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM saman_price_history WHERE branch_id = $1 AND ($2 = '' OR period_id = $2)`,
      [ctx.resolvedBranchId, periodId || '']
    );
    counts.priceHistoryCount = Number(histRes.rows[0]?.cnt || 0);
  } else {
    const rows = localStore.staging.filter(
      (s) => s.branchId === ctx.resolvedBranchId && (!periodId || s.periodId === periodId)
    );
    for (const r of rows) {
      counts.total++;
      if (r.entityType === 'purchase_raw_material') counts.purchasesRaw++;
      else if (r.entityType === 'purchase_finished_product') counts.purchasesFinished++;
      else if (r.entityType === 'expense') counts.expenses++;
      else if (r.entityType === 'voucher_line') counts.voucherLines++;

      if (r.status === 'new') counts.newCount++;
      else if (r.status === 'updated') counts.updatedCount++;
      else if (r.status === 'duplicate') counts.duplicateCount++;
      else if (r.status === 'needs_review') counts.needsReviewCount++;
      else if (r.status === 'approved') counts.approvedCount++;
      else if (r.status === 'transferred') counts.transferredCount++;
      else if (r.status === 'rejected') counts.rejectedCount++;

      if (
        (r.entityType === 'purchase_raw_material' || r.entityType === 'purchase_finished_product') &&
        !r.matchedErpEntityId
      ) {
        counts.unmatchedEntities++;
      }
      if (
        (r.entityType === 'purchase_raw_material' || r.entityType === 'purchase_finished_product') &&
        r.supplierTafsiliId &&
        !r.matchedErpSupplierId
      ) {
        counts.unmatchedSuppliers++;
      }
    }
    counts.priceHistoryCount = localStore.priceHistory.filter(
      (h) => h.branchId === ctx.resolvedBranchId && (!periodId || h.periodId === periodId)
    ).length;
  }

  return {
    mode: ctx.pg ? 'postgres' : 'local',
    branchId: ctx.resolvedBranchId,
    branchName: ctx.resolvedBranchName,
    periodId,
    agents,
    counts,
  };
}

export async function listSamanStagingRecords(params: {
  branchId: string;
  periodId?: string;
  entityType?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  jalaliMonth?: number;
  search?: string;
  onlyUnmatched?: boolean;
  limit?: number;
  offset?: number;
}): Promise<SamanStagingRow[]> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const limit = Math.min(25000, Math.max(10, Number(params.limit || 500)));
  const offset = Math.max(0, Number(params.offset || 0));
  const fromNorm = normalizeJalaliDateString(params.dateFrom);
  const toNorm = normalizeJalaliDateString(params.dateTo);
  const search = normalizeSamanText(params.search || '').toLowerCase();

  if (ctx.pg && ctx.branchPool) {
    const conds: string[] = ['branch_id = $1'];
    const vals: unknown[] = [ctx.resolvedBranchId];
    let idx = 2;

    if (params.periodId) {
      conds.push(`period_id = $${idx++}`);
      vals.push(params.periodId);
    }
    if (params.entityType && params.entityType !== 'all') {
      if (params.entityType === 'purchases_all') {
        conds.push(`entity_type IN ('purchase_raw_material', 'purchase_finished_product')`);
      } else {
        conds.push(`entity_type = $${idx++}`);
        vals.push(params.entityType);
      }
    }
    if (params.status && params.status !== 'all') {
      conds.push(`status = $${idx++}`);
      vals.push(params.status);
    }
    if (fromNorm) {
      conds.push(`jalali_date >= $${idx++}`);
      vals.push(fromNorm);
    }
    if (toNorm) {
      conds.push(`jalali_date <= $${idx++}`);
      vals.push(toNorm);
    }
    if (params.jalaliMonth && params.jalaliMonth >= 1 && params.jalaliMonth <= 12) {
      conds.push(`jalali_month = $${idx++}`);
      vals.push(params.jalaliMonth);
    }
    if (params.onlyUnmatched) {
      conds.push(
        `(matched_erp_entity_id IS NULL OR (supplier_tafsili_id IS NOT NULL AND matched_erp_supplier_id IS NULL))`
      );
    }
    if (search) {
      const normSearch = normalizePersianSearchParam(search);
      if (normSearch) {
        conds.push(
          `(${pgNormalizePersianSql('tafsili_name')} LIKE $${idx} OR ${pgNormalizePersianSql('tafsili_code')} LIKE $${idx} OR ${pgNormalizePersianSql('supplier_name')} LIKE $${idx} OR ${pgNormalizePersianSql('supplier_code')} LIKE $${idx} OR ${pgNormalizePersianSql('cash_bank_name')} LIKE $${idx} OR ${pgNormalizePersianSql('cash_bank_code')} LIKE $${idx} OR ${pgNormalizePersianSql('receivable_name')} LIKE $${idx} OR ${pgNormalizePersianSql('receivable_code')} LIKE $${idx} OR ${pgNormalizePersianSql('sanad_ref')} LIKE $${idx} OR ${pgNormalizePersianSql('sanad_code')} LIKE $${idx} OR ${pgNormalizePersianSql('sharh')} LIKE $${idx})`
        );
        vals.push(`%${normSearch}%`);
        idx++;
      }
    }

    vals.push(limit, offset);
    const { rows } = await ctx.branchPool.query(
      `SELECT * FROM saman_staging_records
       WHERE ${conds.join(' AND ')}
       ORDER BY COALESCE(jalali_date, '') DESC, id DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      vals
    );
    return rows.map(mapStagingRow);
  }

  return localStore.staging
    .filter((r) => {
      if (r.branchId !== ctx.resolvedBranchId) return false;
      if (params.periodId && r.periodId !== params.periodId) return false;
      if (params.entityType && params.entityType !== 'all') {
        if (params.entityType === 'purchases_all') {
          if (r.entityType !== 'purchase_raw_material' && r.entityType !== 'purchase_finished_product') return false;
        } else if (r.entityType !== params.entityType) {
          return false;
        }
      }
      if (params.status && params.status !== 'all' && r.status !== params.status) return false;
      if (fromNorm && (!r.jalaliDate || r.jalaliDate < fromNorm)) return false;
      if (toNorm && (!r.jalaliDate || r.jalaliDate > toNorm)) return false;
      if (params.jalaliMonth && r.jalaliMonth !== params.jalaliMonth) return false;
      if (
        params.onlyUnmatched &&
        r.matchedErpEntityId &&
        (!r.supplierTafsiliId || r.matchedErpSupplierId)
      ) {
        return false;
      }
      if (search) {
        const hay = `${r.tafsiliName || ''} ${r.tafsiliCode || ''} ${r.supplierName || ''} ${r.supplierCode || ''} ${r.cashBankName || ''} ${r.cashBankCode || ''} ${r.receivableName || ''} ${r.receivableCode || ''} ${r.sanadRef || ''} ${r.sanadCode} ${r.sharh || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .sort((a, b) => (b.jalaliDate || '').localeCompare(a.jalaliDate || '') || b.id - a.id)
    .slice(offset, offset + limit);
}

/**
 * Confirms an entity mapping (Item, Product, or Supplier) and propagates it to matching staging rows.
 * NEVER touches ERP operational prices or invoices.
 */
export async function saveSamanEntityMapping(params: {
  branchId: string;
  installationId?: string;
  periodId?: string;
  samanKind: 'raw_material' | 'purchased_product' | 'supplier';
  samanTafsiliId: string;
  samanCode?: string;
  samanName?: string;
  samanUnit?: string;
  conversionFactor?: number;
  erpTargetType: 'item' | 'product' | 'supplier';
  erpTargetId: string;
  erpTargetName: string;
  erpAccountCode?: string;
  matchMethod?: 'manual_confirmed' | 'manual' | 'auto';
  actor: AuthUserLike;
}): Promise<{ updatedStagingCount: number }> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const actorName = params.actor.fullName || params.actor.name || params.actor.username || 'admin';
  const installationId = String(params.installationId || 'default').trim() || 'default';
  const periodId = String(params.periodId || '').trim();
  const conversionFactor = Math.max(0.0001, Number(params.conversionFactor || 1) || 1);
  const matchMethod = params.matchMethod || 'manual_confirmed';

  if (ctx.pg && ctx.branchPool) {
    await ctx.branchPool.query(
      `INSERT INTO saman_entity_mappings
        (source, branch_id, installation_id, period_id, saman_kind, saman_tafsili_id, saman_code, saman_name,
         erp_target_type, erp_target_id, erp_target_name, erp_account_code, conversion_factor, saman_unit, match_method, confirmed_by, confirmed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NOW())
       ON CONFLICT (branch_id, installation_id, period_id, saman_kind, saman_tafsili_id)
       DO UPDATE SET saman_code = COALESCE(EXCLUDED.saman_code, saman_entity_mappings.saman_code),
                     saman_name = COALESCE(EXCLUDED.saman_name, saman_entity_mappings.saman_name),
                     erp_target_type = EXCLUDED.erp_target_type,
                     erp_target_id = EXCLUDED.erp_target_id,
                     erp_target_name = EXCLUDED.erp_target_name,
                     erp_account_code = EXCLUDED.erp_account_code,
                     conversion_factor = EXCLUDED.conversion_factor,
                     saman_unit = COALESCE(EXCLUDED.saman_unit, saman_entity_mappings.saman_unit),
                     match_method = EXCLUDED.match_method,
                     confirmed_by = EXCLUDED.confirmed_by,
                     confirmed_at = NOW()`,
      [
        SAMAN_SOURCE_ID,
        ctx.resolvedBranchId,
        installationId,
        periodId,
        params.samanKind,
        params.samanTafsiliId,
        params.samanCode || null,
        params.samanName || null,
        params.erpTargetType,
        params.erpTargetId,
        params.erpTargetName,
        params.erpAccountCode || null,
        conversionFactor,
        params.samanUnit || null,
        matchMethod,
        actorName,
      ]
    );

    let res;
    if (params.samanKind === 'supplier') {
      res = await ctx.branchPool.query(
        `UPDATE saman_staging_records
         SET matched_erp_supplier_id = $1,
             matched_erp_supplier_name = $2,
             supplier_ambiguous = FALSE,
             updated_at = NOW()
         WHERE branch_id = $3 AND supplier_tafsili_id = $4`,
        [params.erpTargetId, params.erpTargetName, ctx.resolvedBranchId, params.samanTafsiliId]
      );
    } else {
      const targetEntityType =
        params.samanKind === 'raw_material' ? 'purchase_raw_material' : 'purchase_finished_product';
      res = await ctx.branchPool.query(
        `UPDATE saman_staging_records
         SET matched_erp_entity_type = $1,
             matched_erp_entity_id = $2,
             matched_erp_entity_name = $3,
             updated_at = NOW()
         WHERE branch_id = $4 AND entity_type = $5 AND tafsili_id = $6`,
        [
          params.erpTargetType,
          params.erpTargetId,
          params.erpTargetName,
          ctx.resolvedBranchId,
          targetEntityType,
          params.samanTafsiliId,
        ]
      );
    }

    await logSamanAudit({
      branchId: ctx.resolvedBranchId,
      action: 'entity_mapped',
      actorUsername: params.actor.username || 'admin',
      actorFullName: actorName,
      entityType: params.samanKind,
      status: 'success',
      message: `تطبیق تفصیلی Saman (${params.samanCode || params.samanTafsiliId}) با «${params.erpTargetName}» ثبت شد.`,
    });
    return { updatedStagingCount: res.rowCount || 0 };
  }

  // Local store
  const idx = localStore.mappings.findIndex(
    (m) =>
      m.branchId === ctx.resolvedBranchId &&
      m.samanKind === params.samanKind &&
      m.samanTafsiliId === params.samanTafsiliId
  );
  const entry = {
    id: idx >= 0 ? localStore.mappings[idx].id : nextLocalId(),
    branchId: ctx.resolvedBranchId,
    samanKind: params.samanKind,
    samanTafsiliId: params.samanTafsiliId,
    samanCode: params.samanCode || '',
    samanName: params.samanName || '',
    erpTargetType: params.erpTargetType,
    erpTargetId: params.erpTargetId,
    erpTargetName: params.erpTargetName,
    erpAccountCode: params.erpAccountCode || '',
    matchMethod,
    confirmedBy: actorName,
    confirmedAt: new Date().toISOString(),
  };
  if (idx >= 0) localStore.mappings[idx] = entry;
  else localStore.mappings.push(entry);

  let updated = 0;
  for (const row of localStore.staging) {
    if (row.branchId !== ctx.resolvedBranchId) continue;
    if (params.samanKind === 'supplier' && row.supplierTafsiliId === params.samanTafsiliId) {
      row.matchedErpSupplierId = params.erpTargetId;
      row.matchedErpSupplierName = params.erpTargetName;
      row.supplierAmbiguous = false;
      updated++;
    } else if (
      params.samanKind === 'raw_material' &&
      row.entityType === 'purchase_raw_material' &&
      row.tafsiliId === params.samanTafsiliId
    ) {
      row.matchedErpEntityType = 'item';
      row.matchedErpEntityId = params.erpTargetId;
      row.matchedErpEntityName = params.erpTargetName;
      updated++;
    } else if (
      params.samanKind === 'purchased_product' &&
      row.entityType === 'purchase_finished_product' &&
      row.tafsiliId === params.samanTafsiliId
    ) {
      row.matchedErpEntityType = params.erpTargetType === 'product' ? 'product' : 'item';
      row.matchedErpEntityId = params.erpTargetId;
      row.matchedErpEntityName = params.erpTargetName;
      updated++;
    }
  }
  await logSamanAudit({
    branchId: ctx.resolvedBranchId,
    action: 'entity_mapped',
    actorUsername: params.actor.username || 'admin',
    actorFullName: actorName,
    entityType: params.samanKind,
    status: 'success',
    message: `تطبیق تفصیلی Saman (${params.samanCode || params.samanTafsiliId}) با «${params.erpTargetName}» ذخیره شد.`,
  });
  return { updatedStagingCount: updated };
}

/**
 * Removes a saved Saman <-> ERP entity mapping so the item can be unlinked or re-matched cleanly.
 */
export async function deleteSamanEntityMapping(params: {
  branchId: string;
  mappingId?: number | null;
  samanKind?: 'raw_material' | 'purchased_product' | 'finished_product' | 'supplier';
  samanTafsiliId?: string;
  actor: AuthUserLike;
}): Promise<{ deletedCount: number }> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const actorName = params.actor.fullName || params.actor.name || params.actor.username || 'admin';
  const normalizedKinds =
    params.samanKind === 'finished_product' || params.samanKind === 'purchased_product'
      ? ['purchased_product', 'finished_product']
      : params.samanKind
        ? [params.samanKind]
        : [];

  let deletedCount = 0;
  if (ctx.pg && ctx.branchPool) {
    if (params.mappingId && Number.isFinite(Number(params.mappingId))) {
      const res = await ctx.branchPool.query(
        `DELETE FROM saman_entity_mappings WHERE branch_id = $1 AND id = $2`,
        [ctx.resolvedBranchId, Number(params.mappingId)]
      );
      deletedCount += res.rowCount || 0;
    }
    if (params.samanTafsiliId && normalizedKinds.length > 0) {
      const res = await ctx.branchPool.query(
        `DELETE FROM saman_entity_mappings
         WHERE branch_id = $1 AND saman_kind = ANY($2::text[]) AND saman_tafsili_id = $3`,
        [ctx.resolvedBranchId, normalizedKinds, String(params.samanTafsiliId)]
      );
      deletedCount += res.rowCount || 0;
    }
  } else {
    const before = localStore.mappings.length;
    localStore.mappings = localStore.mappings.filter((m) => {
      if (m.branchId !== ctx.resolvedBranchId) return true;
      if (params.mappingId && m.id === Number(params.mappingId)) return false;
      if (
        params.samanTafsiliId &&
        normalizedKinds.includes(m.samanKind) &&
        m.samanTafsiliId === String(params.samanTafsiliId)
      ) {
        return false;
      }
      return true;
    });
    deletedCount = before - localStore.mappings.length;
  }

  await logSamanAudit({
    branchId: ctx.resolvedBranchId,
    action: 'entity_unmapped',
    actorUsername: params.actor.username || 'admin',
    actorFullName: actorName,
    entityType: params.samanKind || 'mapping',
    status: 'success',
    message: `نگاشت کالای سامان (${params.samanTafsiliId || params.mappingId || '—'}) حذف شد.`,
  }).catch(() => {});

  return { deletedCount };
}

/**
 * Re-runs deterministic accounting-code matching (and applies any saved manual mappings)
 * on existing Saman staging purchase rows against the latest ERP Inventory Items (`Item`,
 * for BOTH Kol 112 & Kol 114) and ERP Suppliers (`Supplier`, Group 6).
 */
export async function rematchSamanStagingRecords(params: {
  branchId: string;
  periodId: string;
  actor: AuthUserLike;
  fallbackErp?: {
    items?: Item[];
    products?: Product[];
    suppliers?: Supplier[];
    productCategories?: ProductCategory[];
  };
}): Promise<{
  totalChecked: number;
  matchedEntitiesCount: number;
  matchedSuppliersCount: number;
  erpItemsLoaded: number;
  stillUnmatchedEntitiesCount: number;
  ambiguousItems: Array<{ samanCode: string; samanName: string; erpNames: string[] }>;
}> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const actorName = params.actor.fullName || params.actor.name || params.actor.username || 'admin';
  const erpSnap = await loadErpMatchingSnapshot(ctx.resolvedBranchId, params.periodId, params.fallbackErp);
  const matcher = buildErpAccountingMatcher(erpSnap);

  const manualMappingMap = new Map<
    string,
    { erpTargetType: string; erpTargetId: string; erpTargetName: string }
  >();
  const ambiguousMap = new Map<string, { samanCode: string; samanName: string; erpNames: string[] }>();

  if (ctx.pg && ctx.branchPool) {
    const { rows: mapRows } = await ctx.branchPool.query(
      `SELECT saman_kind, saman_tafsili_id, erp_target_type, erp_target_id, erp_target_name
       FROM saman_entity_mappings WHERE branch_id = $1`,
      [ctx.resolvedBranchId]
    );
    for (const mr of mapRows) {
      manualMappingMap.set(`${mr.saman_kind}:${mr.saman_tafsili_id}`, {
        erpTargetType: String(mr.erp_target_type || 'item'),
        erpTargetId: String(mr.erp_target_id),
        erpTargetName: String(mr.erp_target_name || ''),
      });
    }

    const conds = [
      `branch_id = $1`,
      `entity_type IN ('purchase_raw_material', 'purchase_finished_product')`,
      `status <> 'rejected'`,
    ];
    const queryParams: unknown[] = [ctx.resolvedBranchId];
    if (params.periodId) {
      queryParams.push(params.periodId);
      conds.push(`period_id = $${queryParams.length}`);
    }

    const { rows } = await ctx.branchPool.query(
      `SELECT id, entity_type, gorooh, kol, moin, tafsili_id, tafsili_code, tafsili_name,
              supplier_tafsili_id, supplier_code, supplier_ambiguous,
              matched_erp_entity_type, matched_erp_entity_id, matched_erp_entity_name,
              matched_erp_supplier_id, matched_erp_supplier_name, status, review_reasons
       FROM saman_staging_records
       WHERE ${conds.join(' AND ')}`,
      queryParams
    );

    let matchedEntitiesCount = 0;
    let matchedSuppliersCount = 0;
    let stillUnmatchedEntitiesCount = 0;

    for (const r of rows) {
      const entityType = String(r.entity_type);
      const samanKind = entityType === 'purchase_finished_product' ? 'purchased_product' : 'raw_material';
      const tafsiliId = r.tafsili_id ? String(r.tafsili_id) : '';
      const tafsiliCode = r.tafsili_code ? String(r.tafsili_code) : '';
      const tafsiliName = r.tafsili_name ? String(r.tafsili_name) : '';
      const kol = r.kol !== null && r.kol !== undefined ? Number(r.kol) : null;
      const gorooh = r.gorooh !== null && r.gorooh !== undefined ? Number(r.gorooh) : null;
      const moin = r.moin !== null && r.moin !== undefined ? Number(r.moin) : null;
      const supplierTafsiliId = r.supplier_tafsili_id ? String(r.supplier_tafsili_id) : '';
      const supplierCode = r.supplier_code ? String(r.supplier_code) : '';

      let nextEntityType: string | null = r.matched_erp_entity_type ? String(r.matched_erp_entity_type) : null;
      let nextEntityId: string | null = r.matched_erp_entity_id ? String(r.matched_erp_entity_id) : null;
      let nextEntityName: string | null = r.matched_erp_entity_name ? String(r.matched_erp_entity_name) : null;
      let nextSupplierId: string | null = r.matched_erp_supplier_id ? String(r.matched_erp_supplier_id) : null;
      let nextSupplierName: string | null = r.matched_erp_supplier_name ? String(r.matched_erp_supplier_name) : null;
      let nextSupplierAmbiguous = Boolean(r.supplier_ambiguous);
      let reasons: string[] = Array.isArray(r.review_reasons) ? r.review_reasons.map(String) : [];
      let changed = false;

      if (!nextEntityId && (tafsiliCode || tafsiliId)) {
        const manual = tafsiliId ? manualMappingMap.get(`${samanKind}:${tafsiliId}`) : undefined;
        if (manual) {
          nextEntityType = manual.erpTargetType || 'item';
          nextEntityId = manual.erpTargetId;
          nextEntityName = manual.erpTargetName;
          matchedEntitiesCount++;
          changed = true;
        } else {
          const res = matcher.matchItem(tafsiliCode, tafsiliId, kol, gorooh, moin);
          if (res.match) {
            nextEntityType = 'item';
            nextEntityId = res.match.id;
            nextEntityName = res.match.name;
            matchedEntitiesCount++;
            changed = true;
          } else if (res.ambiguousCount > 1) {
            const key = tafsiliCode || tafsiliId;
            if (!ambiguousMap.has(key)) {
              ambiguousMap.set(key, {
                samanCode: key,
                samanName: tafsiliName || key,
                erpNames: res.ambiguousNames.slice(0, 4),
              });
            }
          }
        }
        if (nextEntityId) {
          reasons = reasons.filter((msg) => !msg.includes('با بیش از یک کالا در شناسنامه کالا تطابق دارد'));
        }
      }
      if (!nextEntityId) stillUnmatchedEntitiesCount++;

      if (!nextSupplierId && (supplierCode || supplierTafsiliId)) {
        const manualSup = supplierTafsiliId ? manualMappingMap.get(`supplier:${supplierTafsiliId}`) : undefined;
        if (manualSup) {
          nextSupplierId = manualSup.erpTargetId;
          nextSupplierName = manualSup.erpTargetName;
          nextSupplierAmbiguous = false;
          matchedSuppliersCount++;
          changed = true;
        } else {
          const res = matcher.matchSupplier(supplierCode, supplierTafsiliId);
          if (res.match) {
            nextSupplierId = res.match.id;
            nextSupplierName = res.match.name;
            nextSupplierAmbiguous = false;
            matchedSuppliersCount++;
            changed = true;
          }
        }
        if (nextSupplierId) {
          reasons = reasons.filter((msg) => !msg.includes('با بیش از یک تأمین‌کننده ERP تطابق دارد'));
        }
      }

      if (changed) {
        const nextStatus =
          r.status === 'needs_review' && reasons.length === 0 ? 'new' : String(r.status || 'new');
        await ctx.branchPool.query(
          `UPDATE saman_staging_records
           SET matched_erp_entity_type = $1,
               matched_erp_entity_id = $2,
               matched_erp_entity_name = $3,
               matched_erp_supplier_id = $4,
               matched_erp_supplier_name = $5,
               supplier_ambiguous = $6,
               review_reasons = $7::jsonb,
               status = $8,
               updated_at = NOW()
           WHERE id = $9`,
          [
            nextEntityType,
            nextEntityId,
            nextEntityName,
            nextSupplierId,
            nextSupplierName,
            nextSupplierAmbiguous,
            JSON.stringify(reasons),
            nextStatus,
            r.id,
          ]
        );
      }
    }

    await logSamanAudit({
      branchId: ctx.resolvedBranchId,
      action: 'rematch_staging',
      actorUsername: params.actor.username || 'admin',
      actorFullName: actorName,
      status: 'success',
      message: `تطبیق مجدد خودکار اجرا شد: ${rows.length} ردیف بررسی (${erpSnap.items.length} کالا در شناسنامه)، ${matchedEntitiesCount} کالا و ${matchedSuppliersCount} تأمین‌کننده منطبق شدند.`,
    });
    return {
      totalChecked: rows.length,
      matchedEntitiesCount,
      matchedSuppliersCount,
      erpItemsLoaded: erpSnap.items.length,
      stillUnmatchedEntitiesCount,
      ambiguousItems: Array.from(ambiguousMap.values()).slice(0, 15),
    };
  }

  // Local store fallback
  for (const m of localStore.mappings) {
    if (m.branchId === ctx.resolvedBranchId) {
      manualMappingMap.set(`${m.samanKind}:${m.samanTafsiliId}`, {
        erpTargetType: m.erpTargetType,
        erpTargetId: m.erpTargetId,
        erpTargetName: m.erpTargetName,
      });
    }
  }

  let totalChecked = 0;
  let matchedEntitiesCount = 0;
  let matchedSuppliersCount = 0;
  let stillUnmatchedEntitiesCount = 0;

  for (const row of localStore.staging) {
    if (row.branchId !== ctx.resolvedBranchId) continue;
    if (params.periodId && row.periodId !== params.periodId) continue;
    if (row.status === 'rejected') continue;
    if (row.entityType !== 'purchase_raw_material' && row.entityType !== 'purchase_finished_product') continue;

    totalChecked++;
    const samanKind = row.entityType === 'purchase_finished_product' ? 'purchased_product' : 'raw_material';
    let changed = false;

    if (!row.matchedErpEntityId && (row.tafsiliCode || row.tafsiliId)) {
      const manual = row.tafsiliId ? manualMappingMap.get(`${samanKind}:${row.tafsiliId}`) : undefined;
      if (manual) {
        row.matchedErpEntityType = manual.erpTargetType === 'product' ? 'product' : 'item';
        row.matchedErpEntityId = manual.erpTargetId;
        row.matchedErpEntityName = manual.erpTargetName;
        matchedEntitiesCount++;
        changed = true;
      } else {
        const res = matcher.matchItem(row.tafsiliCode, row.tafsiliId, row.kol, row.gorooh, row.moin);
        if (res.match) {
          row.matchedErpEntityType = 'item';
          row.matchedErpEntityId = res.match.id;
          row.matchedErpEntityName = res.match.name;
          matchedEntitiesCount++;
          changed = true;
        } else if (res.ambiguousCount > 1) {
          const key = row.tafsiliCode || row.tafsiliId || '';
          if (key && !ambiguousMap.has(key)) {
            ambiguousMap.set(key, {
              samanCode: key,
              samanName: row.tafsiliName || key,
              erpNames: res.ambiguousNames.slice(0, 4),
            });
          }
        }
      }
      if (row.matchedErpEntityId) {
        row.reviewReasons = row.reviewReasons.filter(
          (msg) => !msg.includes('با بیش از یک کالا در شناسنامه کالا تطابق دارد')
        );
      }
    }
    if (!row.matchedErpEntityId) stillUnmatchedEntitiesCount++;

    if (!row.matchedErpSupplierId && (row.supplierCode || row.supplierTafsiliId)) {
      const manualSup = row.supplierTafsiliId
        ? manualMappingMap.get(`supplier:${row.supplierTafsiliId}`)
        : undefined;
      if (manualSup) {
        row.matchedErpSupplierId = manualSup.erpTargetId;
        row.matchedErpSupplierName = manualSup.erpTargetName;
        row.supplierAmbiguous = false;
        matchedSuppliersCount++;
        changed = true;
      } else {
        const res = matcher.matchSupplier(row.supplierCode, row.supplierTafsiliId);
        if (res.match) {
          row.matchedErpSupplierId = res.match.id;
          row.matchedErpSupplierName = res.match.name;
          row.supplierAmbiguous = false;
          matchedSuppliersCount++;
          changed = true;
        }
      }
      if (row.matchedErpSupplierId) {
        row.reviewReasons = row.reviewReasons.filter(
          (msg) => !msg.includes('با بیش از یک تأمین‌کننده ERP تطابق دارد')
        );
      }
    }

    if (changed && row.status === 'needs_review' && row.reviewReasons.length === 0) {
      row.status = 'new';
    }
  }

  await logSamanAudit({
    branchId: ctx.resolvedBranchId,
    action: 'rematch_staging',
    actorUsername: params.actor.username || 'admin',
    actorFullName: actorName,
    status: 'success',
    message: `تطبیق مجدد خودکار اجرا شد: ${totalChecked} ردیف بررسی (${erpSnap.items.length} کالا در شناسنامه)، ${matchedEntitiesCount} کالا و ${matchedSuppliersCount} تأمین‌کننده منطبق شدند.`,
  });

  return {
    totalChecked,
    matchedEntitiesCount,
    matchedSuppliersCount,
    erpItemsLoaded: erpSnap.items.length,
    stillUnmatchedEntitiesCount,
    ambiguousItems: Array.from(ambiguousMap.values()).slice(0, 15),
  };
}

export async function updateSamanStagingStatus(params: {
  branchId: string;
  stagingId: number;
  status: 'approved' | 'rejected' | 'needs_review';
  note?: string;
  confirmNegativeAmount?: boolean;
  actor: AuthUserLike;
}): Promise<SamanStagingRow> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const actorName = params.actor.fullName || params.actor.name || params.actor.username || 'admin';

  if (ctx.pg && ctx.branchPool) {
    const existingRes = await ctx.branchPool.query(
      `SELECT * FROM saman_staging_records WHERE id = $1 AND branch_id = $2 LIMIT 1`,
      [params.stagingId, ctx.resolvedBranchId]
    );
    if (existingRes.rows.length === 0) throw new Error('رکورد staging یافت نشد.');
    const existingRow = mapStagingRow(existingRes.rows[0]);
    if (
      params.status === 'approved' &&
      (existingRow.entityType === 'purchase_raw_material' || existingRow.entityType === 'purchase_finished_product') &&
      existingRow.amountRial !== null &&
      existingRow.amountRial < 0 &&
      !params.confirmNegativeAmount
    ) {
      throw new Error('مبلغ کل این ردیف خرید منفی است؛ برای تأیید آن باید تأیید صریح مبلغ منفی انجام شود.');
    }

    const { rows } = await ctx.branchPool.query(
      `UPDATE saman_staging_records
       SET status = $1,
           approved_by = $2,
           approved_at = NOW(),
           transfer_result = COALESCE($3, transfer_result),
           updated_at = NOW()
       WHERE id = $4 AND branch_id = $5
       RETURNING *`,
      [params.status, actorName, params.note || null, params.stagingId, ctx.resolvedBranchId]
    );
    if (rows.length === 0) throw new Error('رکورد staging یافت نشد.');
    const mapped = mapStagingRow(rows[0]);
    if (params.status === 'approved') {
      await recordStagingRowInPriceHistory(ctx, mapped, {
        actorName,
        appliedToCurrentPrice: false,
        notes: params.note || 'تأییدشده از گزارش خرید مستقیم Saman',
      });
    }
    await logSamanAudit({
      branchId: ctx.resolvedBranchId,
      periodId: mapped.periodId,
      action: `staging_${params.status}`,
      actorUsername: params.actor.username || 'admin',
      actorFullName: actorName,
      sanadCode: mapped.sanadCode,
      sanadRef: mapped.sanadRef,
      entityType: mapped.entityType,
      status: 'success',
      message: `وضعیت رکورد سند ${mapped.sanadRef || mapped.sanadCode} (ردیف ${mapped.radifSerial}) به «${params.status}» تغییر یافت.${params.confirmNegativeAmount ? ' (با تأیید صریح مبلغ منفی)' : ''}`,
    });
    return mapped;
  }

  const found = localStore.staging.find(
    (s) => s.id === params.stagingId && s.branchId === ctx.resolvedBranchId
  );
  if (!found) throw new Error('رکورد staging یافت نشد.');
  if (
    params.status === 'approved' &&
    (found.entityType === 'purchase_raw_material' || found.entityType === 'purchase_finished_product') &&
    found.amountRial !== null &&
    found.amountRial < 0 &&
    !params.confirmNegativeAmount
  ) {
    throw new Error('مبلغ کل این ردیف خرید منفی است؛ برای تأیید آن باید تأیید صریح مبلغ منفی انجام شود.');
  }
  found.status = params.status;
  found.approvedBy = actorName;
  found.approvedAt = new Date().toISOString();
  if (params.note) found.transferResult = params.note;
  found.updatedAt = new Date().toISOString();
  if (params.status === 'approved') {
    await recordStagingRowInPriceHistory(ctx, found, {
      actorName,
      appliedToCurrentPrice: false,
      notes: params.note || 'تأییدشده از گزارش خرید مستقیم Saman',
    });
  }
  return found;
}

// ==================== 4. PRICE UPDATE PROPOSALS & EXPLICIT USER APPROVAL ====================

function isNonBlockingProposalReviewReason(reason: string): boolean {
  const s = String(reason || '');
  // Supplier non-match/ambiguity and Credit nature (Rtype=2) must NEVER block purchase pricing or approval
  return (
    s.includes('تأمین‌کننده') ||
    s.includes('تامین‌کننده') ||
    s.includes('گروه ۶') ||
    s.includes('ماهیت ردیف بستانکار') ||
    s.includes('Rtype=2')
  );
}

function resolveEffectiveUnitPriceRial(row: SamanStagingRow): number | null {
  if (row.unitPriceRial !== null && Number.isFinite(row.unitPriceRial) && row.unitPriceRial > 0) {
    return Math.round(row.unitPriceRial);
  }
  if (
    row.quantity !== null &&
    Number.isFinite(row.quantity) &&
    row.quantity > 0 &&
    row.amountRial !== null &&
    Number.isFinite(row.amountRial) &&
    row.amountRial !== 0
  ) {
    const computed = Math.round(Math.abs(row.amountRial) / row.quantity);
    return computed > 0 ? computed : null;
  }
  return null;
}

export async function buildSamanPriceProposals(params: {
  branchId: string;
  periodId: string;
  fallbackErp?: { items?: Item[]; products?: Product[]; suppliers?: Supplier[]; productCategories?: ProductCategory[] };
}): Promise<SamanPriceProposal[]> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const erp = await loadErpMatchingSnapshot(ctx.resolvedBranchId, params.periodId, params.fallbackErp);

  const itemById = new Map<string, Item>(erp.items.map((i) => [i.id, i]));
  const productById = new Map<string, Product>(erp.products.map((p) => [p.id, p]));
  const catById = new Map<string, ProductCategory>(erp.productCategories.map((c) => [c.id, c]));

  const rows = await listSamanStagingRecords({
    branchId: ctx.resolvedBranchId,
    periodId: params.periodId,
    entityType: 'purchases_all',
    limit: 10000,
  });

  // Track latest approved history date per ERP target so older period purchases never silently roll back current price
  const latestAppliedDateByTarget = new Map<string, string>();
  const historyRows = await listSamanPriceHistory({
    branchId: ctx.resolvedBranchId,
    limit: 2000,
  });
  for (const h of historyRows) {
    if (!h.appliedToCurrentPrice || !h.purchaseDateJalali) continue;
    const key = `${h.erpTargetType}:${h.erpTargetId}`;
    const prev = latestAppliedDateByTarget.get(key);
    if (!prev || h.purchaseDateJalali > prev) {
      latestAppliedDateByTarget.set(key, h.purchaseDateJalali);
    }
  }

  // Pick the latest valid purchase staging row per matched ERP target (also include Rtype=2 and negative-amount rows with warning)
  const latestByTarget = new Map<string, SamanStagingRow>();
  for (const r of rows) {
    if (r.isTemporary || r.status === 'rejected') continue;
    if (!r.matchedErpEntityId || !r.matchedErpEntityType) continue;
    const effectiveUnitPrice = resolveEffectiveUnitPriceRial(r);
    if (!effectiveUnitPrice || !r.quantity || r.quantity <= 0 || r.amountRial === null || r.amountRial === 0) {
      continue;
    }
    // Only exclude Neutral (Rtype=0 / نه بدهکار و نه بستانکار); Credit (Rtype=2 / بستانکار) is ALLOWED
    const rtypeCode = getSamanRtypeMeta(r.rtypeRaw).code;
    if (rtypeCode === '0') continue;
    const key = `${r.matchedErpEntityType}:${r.matchedErpEntityId}`;
    const cur = latestByTarget.get(key);
    if (!cur) {
      latestByTarget.set(key, r);
    } else {
      const cmp = compareJalaliDates(r.jalaliDate, cur.jalaliDate);
      if ((cmp !== null && cmp > 0) || (cmp === 0 && r.id > cur.id) || (cmp === null && r.id > cur.id)) {
        latestByTarget.set(key, r);
      }
    }
  }

  const proposals: SamanPriceProposal[] = [];

  for (const [targetKey, row] of latestByTarget.entries()) {
    // Supplier non-match / ambiguity and Rtype=2 are purely informational and must NEVER block purchase pricing or approval
    const isNegativeAmount = Number(row.amountRial || 0) < 0;
    const warnings: string[] = row.reviewReasons.filter((reason) => !isNonBlockingProposalReviewReason(reason));
    if (isNegativeAmount && !warnings.some((w) => w.includes('منفی'))) {
      warnings.unshift('مبلغ کل خرید منفی است — بدون تأیید صریح دستی کاربر ثبت و اعمال نمی‌شود.');
    }
    let currentErpPriceRial = 0;
    let erpTargetName = row.matchedErpEntityName || row.tafsiliName || '';
    let erpAccountId = row.tafsiliCode || '';
    let erpSupplyType: 'produced' | 'resale' | 'repackaged' | null = null;
    let linkedItemId: string | null = null;

    if (row.matchedErpEntityType === 'item') {
      const it = itemById.get(row.matchedErpEntityId!);
      if (!it) continue;
      currentErpPriceRial = Math.round(Number(it.price || 0));
      erpTargetName = it.name;
      erpAccountId = it.accountId || it.code || '';
    } else {
      const pr = productById.get(row.matchedErpEntityId!);
      if (!pr) continue;
      const cat = catById.get(pr.categoryId);
      const supplyType = resolveProductSupplyType(pr, cat);
      erpSupplyType = supplyType;
      linkedItemId = pr.linkedItemId || null;
      erpTargetName = pr.name;
      erpAccountId = pr.accountId || pr.code || '';
      currentErpPriceRial = Math.round(Number(pr.purchaseCost ?? pr.cogsPrice ?? 0));

      if (supplyType === 'produced') {
        warnings.push(
          'هشدار مهم: این محصول در ERP به عنوان «تولیدی» تعریف شده است و خریداری‌شده نیست؛ پیش از هرگونه تغییر قیمت حتماً نوع تأمین آن را بررسی کنید.'
        );
      }
      if (pr.linkedItemId) {
        warnings.push(
          'این محصول از طریق linkedItemId به یک شناسنامه کالا (Item) متصل است؛ برای جلوگیری از تغییر دوگانه هم‌زمان، فقط پس از بررسی تصمیم بگیرید.'
        );
      }
    }

    const currentPriceDate = latestAppliedDateByTarget.get(targetKey) || null;
    let isOlderThanCurrent = false;
    if (currentPriceDate && row.jalaliDate) {
      const cmp = compareJalaliDates(row.jalaliDate, currentPriceDate);
      if (cmp !== null && cmp < 0) {
        isOlderThanCurrent = true;
        warnings.push(
          `تاریخ این سند (${row.jalaliDate}) قدیمی‌تر از تاریخ آخرین قیمت اعمال‌شده (${currentPriceDate}) است؛ به‌صورت خودکار قیمت جاری به عقب برگردانده نمی‌شود.`
        );
      }
    }

    const proposedPriceRial = resolveEffectiveUnitPriceRial(row) || 0;
    const diffRial = proposedPriceRial - currentErpPriceRial;
    const diffPercent =
      currentErpPriceRial > 0 ? Number(((diffRial / currentErpPriceRial) * 100).toFixed(2)) : null;

    if (diffPercent !== null && Math.abs(diffPercent) >= 35) {
      warnings.push(
        `اختلاف قیمت پیشنهادی نسبت به قیمت فعلی ERP قابل توجه است (${diffPercent > 0 ? '+' : ''}${diffPercent}٪)؛ بررسی واحد خرید Saman و ERP توصیه می‌شود.`
      );
    }

    proposals.push({
      stagingId: row.id,
      entityType: row.entityType as 'purchase_raw_material' | 'purchase_finished_product',
      erpTargetType: row.matchedErpEntityType!,
      erpTargetId: row.matchedErpEntityId!,
      erpTargetName,
      erpAccountId,
      erpSupplyType,
      linkedItemId,
      currentErpPriceRial,
      currentErpPriceDate: currentPriceDate,
      proposedPriceRial,
      diffRial,
      diffPercent,
      jalaliDate: row.jalaliDate,
      periodId: row.periodId,
      sanadCode: row.sanadCode,
      radifSerial: row.radifSerial,
      purchaseNumber: row.purchaseNumber,
      sanadRef: row.sanadRef,
      supplierCode: row.supplierCode,
      supplierName: row.supplierName,
      cashBankCode: row.cashBankCode,
      cashBankName: row.cashBankName,
      receivableCode: row.receivableCode,
      receivableName: row.receivableName,
      quantity: Number(row.quantity || 0),
      amountRial: Number(row.amountRial || 0),
      unitLabel: row.unitLabel,
      rtypeRaw: row.rtypeRaw,
      isNegativeAmount,
      isOlderThanCurrent,
      warnings,
      canAutoApproveCleanly:
        !isNegativeAmount && warnings.length === 0 && !isOlderThanCurrent && row.dateConfidence === 'verified',
    });
  }

  return proposals.sort((a, b) => Math.abs(b.diffRial) - Math.abs(a.diffRial));
}

/**
 * Approves one or more purchase staging rows:
 * 1) Records immutable row(s) in `saman_price_history`.
 * 2) Optionally updates current `Item.price` or `Product.purchaseCost` (respecting `linkedItemId`,
 *    `productSupplyType`, and preventing accidental rollback by older period purchases unless explicitly confirmed).
 */
export async function approveSamanPurchasePrices(params: {
  branchId: string;
  periodId: string;
  items: Array<{
    stagingId: number;
    applyToCurrentPrice: boolean;
    allowOlderOverride?: boolean;
    allowAmbiguousOverride?: boolean;
    notes?: string;
  }>;
  actor: AuthUserLike;
  ipAddress?: string;
  fallbackErp?: { items?: Item[]; products?: Product[]; productCategories?: ProductCategory[] };
}): Promise<{
  approvedCount: number;
  historyRecordedCount: number;
  erpPricesUpdated: Array<{
    erpTargetType: 'item' | 'product';
    erpTargetId: string;
    field: 'price' | 'purchaseCost';
    newPriceRial: number;
  }>;
  skipped: Array<{ stagingId: number; reason: string }>;
}> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const actorName = params.actor.fullName || params.actor.name || params.actor.username || 'admin';
  const erpSnap = await loadErpMatchingSnapshot(ctx.resolvedBranchId, params.periodId, params.fallbackErp);
  const itemById = new Map<string, Item>(erpSnap.items.map((i) => [i.id, i]));
  const productById = new Map<string, Product>(erpSnap.products.map((p) => [p.id, p]));
  const catById = new Map<string, ProductCategory>(erpSnap.productCategories.map((c) => [c.id, c]));

  // Existing latest applied dates
  const existingHist = await listSamanPriceHistory({ branchId: ctx.resolvedBranchId, limit: 2000 });
  const latestDateByTarget = new Map<string, string>();
  for (const h of existingHist) {
    if (!h.appliedToCurrentPrice || !h.purchaseDateJalali) continue;
    const k = `${h.erpTargetType}:${h.erpTargetId}`;
    const prev = latestDateByTarget.get(k);
    if (!prev || h.purchaseDateJalali > prev) latestDateByTarget.set(k, h.purchaseDateJalali);
  }

  const erpPricesUpdated: Array<{
    erpTargetType: 'item' | 'product';
    erpTargetId: string;
    field: 'price' | 'purchaseCost';
    newPriceRial: number;
  }> = [];
  const skipped: Array<{ stagingId: number; reason: string }> = [];
  let approvedCount = 0;
  let historyRecordedCount = 0;

  const updatedItemsMap = new Map<string, Item>();
  const updatedProductsMap = new Map<string, Product>();
  const approvedTargetsForHistory = new Map<
    string,
    { erpTargetType: 'item' | 'product'; erpTargetId: string; erpTargetName: string; erpAccountId: string }
  >();

  for (const reqItem of params.items) {
    let row: SamanStagingRow | null = null;
    if (ctx.pg && ctx.branchPool) {
      const r = await ctx.branchPool.query(
        `SELECT * FROM saman_staging_records WHERE id = $1 AND branch_id = $2 LIMIT 1`,
        [reqItem.stagingId, ctx.resolvedBranchId]
      );
      if (r.rows.length > 0) row = mapStagingRow(r.rows[0]);
    } else {
      row =
        localStore.staging.find(
          (s) => s.id === reqItem.stagingId && s.branchId === ctx.resolvedBranchId
        ) || null;
    }

    if (!row) {
      skipped.push({ stagingId: reqItem.stagingId, reason: 'رکورد staging یافت نشد.' });
      continue;
    }
    if (row.entityType !== 'purchase_raw_material' && row.entityType !== 'purchase_finished_product') {
      skipped.push({ stagingId: row.id, reason: 'فقط ردیف‌های خرید مستقیم (گروه ۲ / کل ۱۱۲ و ۱۱۴) قابل تأیید قیمت هستند.' });
      continue;
    }
    if (row.isTemporary) {
      skipped.push({ stagingId: row.id, reason: 'اسناد موقت مجاز به ثبت در تاریخچه قیمت قطعی نیستند.' });
      continue;
    }
    if (!row.matchedErpEntityId || !row.matchedErpEntityType) {
      skipped.push({ stagingId: row.id, reason: 'ابتدا باید کالا یا محصول ERP برای این ردیف تطبیق داده شود.' });
      continue;
    }
    const resolvedUnitPrice = resolveEffectiveUnitPriceRial(row);
    if (!resolvedUnitPrice || resolvedUnitPrice <= 0 || !row.quantity || row.quantity <= 0 || row.amountRial === null || row.amountRial === 0) {
      skipped.push({ stagingId: row.id, reason: 'قیمت واحد، مقدار یا مبلغ معتبر نیست.' });
      continue;
    }
    const isNegativeAmount = Number(row.amountRial) < 0;
    if (isNegativeAmount && !reqItem.allowAmbiguousOverride) {
      skipped.push({
        stagingId: row.id,
        reason: 'مبلغ کل این ردیف خرید منفی است و بدون تأیید صریح کاربر قابل ثبت نیست.',
      });
      continue;
    }
    const blockingReviewReasons = row.reviewReasons.filter((reason) => !isNonBlockingProposalReviewReason(reason));
    if ((blockingReviewReasons.length > 0 || row.dateConfidence !== 'verified') && !reqItem.allowAmbiguousOverride) {
      skipped.push({
        stagingId: row.id,
        reason: 'این رکورد دارای هشدار/ابهام است و برای تأیید نیازمند تأیید صریح بررسی دستی است.',
      });
      continue;
    }

    const targetKey = `${row.matchedErpEntityType}:${row.matchedErpEntityId}`;
    const latestAppliedDate = latestDateByTarget.get(targetKey);
    const isOlder =
      Boolean(latestAppliedDate && row.jalaliDate) &&
      (compareJalaliDates(row.jalaliDate, latestAppliedDate) ?? 0) < 0;

    let shouldUpdateCurrent = Boolean(reqItem.applyToCurrentPrice);
    if (shouldUpdateCurrent && isOlder && !reqItem.allowOlderOverride) {
      shouldUpdateCurrent = false;
    }

    let erpTargetName = row.matchedErpEntityName || row.tafsiliName || '';
    let erpAccountId = row.tafsiliCode || '';

    if (row.matchedErpEntityType === 'item') {
      const it = itemById.get(row.matchedErpEntityId);
      if (it) {
        erpTargetName = it.name;
        erpAccountId = it.accountId || it.code || '';
        if (shouldUpdateCurrent) {
          const nextPrice = Math.round(resolvedUnitPrice);
          updatedItemsMap.set(it.id, { ...it, price: nextPrice });
          erpPricesUpdated.push({
            erpTargetType: 'item',
            erpTargetId: it.id,
            field: 'price',
            newPriceRial: nextPrice,
          });
        }
      }
    } else {
      const pr = productById.get(row.matchedErpEntityId);
      if (pr) {
        const supplyType = resolveProductSupplyType(pr, catById.get(pr.categoryId));
        if (supplyType === 'produced' && !reqItem.allowAmbiguousOverride) {
          skipped.push({
            stagingId: row.id,
            reason: 'این محصول در ERP «تولیدی» است و نباید به‌عنوان محصول خریداری‌شده قیمت‌گذاری شود.',
          });
          continue;
        }
        if (pr.linkedItemId && shouldUpdateCurrent && !reqItem.allowAmbiguousOverride) {
          skipped.push({
            stagingId: row.id,
            reason: 'این محصول به Item متصل است (linkedItemId)؛ جهت جلوگیری از تغییر هم‌زمان دوگانه، تأیید صریح لازم است.',
          });
          continue;
        }
        erpTargetName = pr.name;
        erpAccountId = pr.accountId || pr.code || '';
        if (shouldUpdateCurrent) {
          const nextCost = Math.round(resolvedUnitPrice);
          updatedProductsMap.set(pr.id, { ...pr, purchaseCost: nextCost });
          erpPricesUpdated.push({
            erpTargetType: 'product',
            erpTargetId: pr.id,
            field: 'purchaseCost',
            newPriceRial: nextCost,
          });
        }
      }
    }

    const itemKind = row.entityType === 'purchase_raw_material' ? 'raw_material' : 'purchased_product';
    const priceRounded = Math.round(resolvedUnitPrice);

    // 1. Insert immutable purchase price history record
    if (ctx.pg && ctx.branchPool) {
      await ctx.branchPool.query(
        `INSERT INTO saman_price_history
          (source, branch_id, period_id, staging_id, erp_target_type, erp_target_id, erp_target_name, erp_account_id,
           item_kind, unit_price_rial, purchase_date_jalali, jalali_year, jalali_month,
           sanad_code, radif_serial, purchase_number, sanad_ref,
           supplier_code, supplier_name, matched_erp_supplier_id,
           quantity, amount_rial, unit_label, applied_to_current_price, approved_by, approved_at, source_status, notes)
         VALUES
          ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,NOW(),'approved',$26)
         ON CONFLICT (branch_id, period_id, erp_target_type, erp_target_id, sanad_code, radif_serial)
         DO UPDATE SET applied_to_current_price = saman_price_history.applied_to_current_price OR EXCLUDED.applied_to_current_price,
                       notes = COALESCE(EXCLUDED.notes, saman_price_history.notes)`,
        [
          SAMAN_SOURCE_ID,
          ctx.resolvedBranchId,
          row.periodId,
          row.id,
          row.matchedErpEntityType,
          row.matchedErpEntityId,
          erpTargetName,
          erpAccountId,
          itemKind,
          priceRounded,
          row.jalaliDate,
          row.jalaliYear,
          row.jalaliMonth,
          row.sanadCode,
          row.radifSerial,
          row.purchaseNumber,
          row.sanadRef,
          row.supplierCode,
          row.supplierName,
          row.matchedErpSupplierId,
          row.quantity,
          row.amountRial,
          row.unitLabel,
          shouldUpdateCurrent,
          actorName,
          reqItem.notes || null,
        ]
      );

      await ctx.branchPool.query(
        `UPDATE saman_staging_records
         SET status = 'approved',
             approved_by = $1,
             approved_at = NOW(),
             transfer_result = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [
          actorName,
          shouldUpdateCurrent
            ? `قیمت جاری ERP به ${priceRounded} ریال به‌روزرسانی و در تاریخچه ثبت شد.`
            : 'در تاریخچه قیمت خرید ثبت شد (قیمت جاری تغییر نکرد).',
          row.id,
        ]
      );
    } else {
      const existsIdx = localStore.priceHistory.findIndex(
        (h) =>
          h.branchId === ctx.resolvedBranchId &&
          h.periodId === row!.periodId &&
          h.erpTargetType === row!.matchedErpEntityType &&
          h.erpTargetId === row!.matchedErpEntityId &&
          h.sanadCode === row!.sanadCode &&
          h.radifSerial === row!.radifSerial
      );
      const histRec: SamanPriceHistoryRecord = {
        id: existsIdx >= 0 ? localStore.priceHistory[existsIdx].id : nextLocalId(),
        source: SAMAN_SOURCE_ID,
        branchId: ctx.resolvedBranchId,
        periodId: row.periodId,
        erpTargetType: row.matchedErpEntityType,
        erpTargetId: row.matchedErpEntityId,
        erpTargetName,
        erpAccountId,
        itemKind,
        unitPriceRial: priceRounded,
        purchaseDateJalali: row.jalaliDate,
        jalaliYear: row.jalaliYear,
        jalaliMonth: row.jalaliMonth,
        sanadCode: row.sanadCode,
        radifSerial: row.radifSerial,
        purchaseNumber: row.purchaseNumber,
        sanadRef: row.sanadRef,
        supplierCode: row.supplierCode,
        supplierName: row.supplierName,
        matchedErpSupplierId: row.matchedErpSupplierId,
        quantity: row.quantity,
        amountRial: row.amountRial,
        unitLabel: row.unitLabel,
        appliedToCurrentPrice: shouldUpdateCurrent,
        approvedBy: actorName,
        approvedAt: new Date().toISOString(),
        sourceStatus: 'approved',
        notes: reqItem.notes || null,
      };
      if (existsIdx >= 0) localStore.priceHistory[existsIdx] = histRec;
      else localStore.priceHistory.unshift(histRec);

      row.status = 'approved';
      row.approvedBy = actorName;
      row.approvedAt = new Date().toISOString();
      row.transferResult = shouldUpdateCurrent
        ? `قیمت جاری ERP به ${priceRounded} ریال به‌روزرسانی و در تاریخچه ثبت شد.`
        : 'در تاریخچه قیمت خرید ثبت شد (قیمت جاری تغییر نکرد).';
    }

    if (shouldUpdateCurrent && row.jalaliDate) {
      latestDateByTarget.set(targetKey, row.jalaliDate);
    }

    approvedTargetsForHistory.set(targetKey, {
      erpTargetType: row.matchedErpEntityType,
      erpTargetId: row.matchedErpEntityId,
      erpTargetName,
      erpAccountId,
    });

    approvedCount++;
    historyRecordedCount++;
  }

  // 1b. Also archive all earlier clean purchase rows of the approved ERP target(s) in this period into saman_price_history (history-only, never alters current price)
  if (approvedTargetsForHistory.size > 0) {
    const periodPurchases = await listSamanStagingRecords({
      branchId: ctx.resolvedBranchId,
      periodId: params.periodId,
      entityType: 'purchases_all',
      limit: 10000,
    });
    for (const pRow of periodPurchases) {
      if (pRow.isTemporary || pRow.status === 'rejected') continue;
      if (!pRow.matchedErpEntityId || !pRow.matchedErpEntityType) continue;
      const targetKey = `${pRow.matchedErpEntityType}:${pRow.matchedErpEntityId}`;
      const targetMeta = approvedTargetsForHistory.get(targetKey);
      if (!targetMeta) continue;
      if (pRow.amountRial === null || pRow.amountRial <= 0) continue;
      const rtypeCode = getSamanRtypeMeta(pRow.rtypeRaw).code;
      if (rtypeCode === '0') continue;
      const recorded = await recordStagingRowInPriceHistory(ctx, pRow, {
        actorName,
        appliedToCurrentPrice: false,
        erpTargetNameOverride: targetMeta.erpTargetName,
        erpAccountIdOverride: targetMeta.erpAccountId,
        notes: 'ثبت خودکار سابقه خرید تاریخی هم‌زمان با تأیید قیمت کالا',
      });
      if (recorded) historyRecordedCount++;
    }
  }

  // 2. Commit approved ERP current-price patches cleanly to PostgreSQL via existing ERP sync engine
  if (ctx.pg && (updatedItemsMap.size > 0 || updatedProductsMap.size > 0)) {
    const recordPatches: Record<
      string,
      { upserts: Array<{ id: string; periodId?: string; data: Record<string, unknown> }>; deletes: string[] }
    > = {};
    if (updatedItemsMap.size > 0) {
      recordPatches.items = {
        upserts: Array.from(updatedItemsMap.values()).map((it) => ({
          id: it.id,
          periodId: it.periodId,
          data: it as unknown as Record<string, unknown>,
        })),
        deletes: [],
      };
    }
    if (updatedProductsMap.size > 0) {
      recordPatches.products = {
        upserts: Array.from(updatedProductsMap.values()).map((pr) => ({
          id: pr.id,
          periodId: pr.periodId,
          data: pr as unknown as Record<string, unknown>,
        })),
        deletes: [],
      };
    }
    const syncRes = await syncCollectionsDeltaToPg(
      params.actor,
      {},
      {},
      params.ipAddress,
      recordPatches,
      ctx.resolvedBranchId
    );
    if (!syncRes.ok) {
      throw new Error(syncRes.error || 'خطا در به‌روزرسانی قیمت جاری در جداول ERP.');
    }
  }

  await logSamanAudit({
    branchId: ctx.resolvedBranchId,
    periodId: params.periodId,
    action: 'prices_approved',
    actorUsername: params.actor.username || 'admin',
    actorFullName: actorName,
    status: skipped.length > 0 ? 'warning' : 'success',
    message: `تعداد ${approvedCount} قیمت خرید Saman تأیید شد (${erpPricesUpdated.length} به‌روزرسانی قیمت جاری ERP، ${skipped.length} مورد ردشده/دارای هشدار).`,
    details: { approvedCount, erpPricesUpdatedCount: erpPricesUpdated.length, skipped },
  });

  return { approvedCount, historyRecordedCount, erpPricesUpdated, skipped };
}

// ==================== 5. PURCHASE PRICE HISTORY & MONTHLY COGS WEIGHTED AVERAGE ====================

/**
 * Idempotently inserts a matched, non-temporary purchase staging row into `saman_price_history`.
 * Never mutates ERP current Item.price / Product.purchaseCost.
 */
async function recordStagingRowInPriceHistory(
  ctx: Awaited<ReturnType<typeof getPrimaryAndBranchPools>>,
  row: SamanStagingRow,
  opts: {
    actorName: string;
    appliedToCurrentPrice?: boolean;
    erpTargetNameOverride?: string;
    erpAccountIdOverride?: string;
    notes?: string | null;
  }
): Promise<boolean> {
  if (row.entityType !== 'purchase_raw_material' && row.entityType !== 'purchase_finished_product') {
    return false;
  }
  if (row.isTemporary || row.status === 'rejected') return false;
  if (!row.matchedErpEntityId || !row.matchedErpEntityType) return false;
  const rtypeCode = getSamanRtypeMeta(row.rtypeRaw).code;
  if (rtypeCode === '0') return false;
  const unitPrice = resolveEffectiveUnitPriceRial(row);
  if (!unitPrice || unitPrice <= 0 || !row.quantity || row.quantity <= 0 || row.amountRial === null || row.amountRial === 0) {
    return false;
  }

  const itemKind = row.entityType === 'purchase_raw_material' ? 'raw_material' : 'purchased_product';
  const priceRounded = Math.round(unitPrice);
  const erpTargetName = opts.erpTargetNameOverride || row.matchedErpEntityName || row.tafsiliName || '';
  const erpAccountId = opts.erpAccountIdOverride || row.tafsiliCode || '';
  const applied = Boolean(opts.appliedToCurrentPrice);

  if (ctx.pg && ctx.branchPool) {
    const res = await ctx.branchPool.query(
      `INSERT INTO saman_price_history
        (source, branch_id, period_id, staging_id, erp_target_type, erp_target_id, erp_target_name, erp_account_id,
         item_kind, unit_price_rial, purchase_date_jalali, jalali_year, jalali_month,
         sanad_code, radif_serial, purchase_number, sanad_ref,
         supplier_code, supplier_name, matched_erp_supplier_id,
         quantity, amount_rial, unit_label, applied_to_current_price, approved_by, approved_at, source_status, notes)
       VALUES
        ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,NOW(),'approved',$26)
       ON CONFLICT (branch_id, period_id, erp_target_type, erp_target_id, sanad_code, radif_serial)
       DO NOTHING`,
      [
        SAMAN_SOURCE_ID,
        ctx.resolvedBranchId,
        row.periodId,
        row.id,
        row.matchedErpEntityType,
        row.matchedErpEntityId,
        erpTargetName,
        erpAccountId,
        itemKind,
        priceRounded,
        row.jalaliDate,
        row.jalaliYear,
        row.jalaliMonth,
        row.sanadCode,
        row.radifSerial,
        row.purchaseNumber,
        row.sanadRef,
        row.supplierCode,
        row.supplierName,
        row.matchedErpSupplierId,
        row.quantity,
        row.amountRial,
        row.unitLabel,
        applied,
        opts.actorName,
        opts.notes || null,
      ]
    );
    return (res.rowCount || 0) > 0;
  }

  const exists = localStore.priceHistory.some(
    (h) =>
      h.branchId === ctx.resolvedBranchId &&
      h.periodId === row.periodId &&
      h.erpTargetType === row.matchedErpEntityType &&
      h.erpTargetId === row.matchedErpEntityId &&
      h.sanadCode === row.sanadCode &&
      h.radifSerial === row.radifSerial
  );
  if (exists) return false;

  localStore.priceHistory.unshift({
    id: nextLocalId(),
    source: SAMAN_SOURCE_ID,
    branchId: ctx.resolvedBranchId,
    periodId: row.periodId,
    erpTargetType: row.matchedErpEntityType,
    erpTargetId: row.matchedErpEntityId,
    erpTargetName,
    erpAccountId,
    itemKind,
    unitPriceRial: priceRounded,
    purchaseDateJalali: row.jalaliDate,
    jalaliYear: row.jalaliYear,
    jalaliMonth: row.jalaliMonth,
    sanadCode: row.sanadCode,
    radifSerial: row.radifSerial,
    purchaseNumber: row.purchaseNumber,
    sanadRef: row.sanadRef,
    supplierCode: row.supplierCode,
    supplierName: row.supplierName,
    matchedErpSupplierId: row.matchedErpSupplierId,
    quantity: row.quantity,
    amountRial: row.amountRial,
    unitLabel: row.unitLabel,
    appliedToCurrentPrice: applied,
    approvedBy: opts.actorName,
    approvedAt: row.approvedAt || new Date().toISOString(),
    sourceStatus: 'approved',
    notes: opts.notes || null,
  });
  return true;
}

/**
 * Ensures any previously approved matched purchase staging rows (e.g., approved directly from
 * Direct Purchase Report prior to history auto-sync) are reflected idempotently in `saman_price_history`.
 */
async function backfillApprovedStagingToPriceHistory(
  ctx: Awaited<ReturnType<typeof getPrimaryAndBranchPools>>,
  periodId?: string
): Promise<void> {
  if (ctx.pg && ctx.branchPool) {
    try {
      await ctx.branchPool.query(
        `INSERT INTO saman_price_history
          (source, branch_id, period_id, staging_id, erp_target_type, erp_target_id, erp_target_name, erp_account_id,
           item_kind, unit_price_rial, purchase_date_jalali, jalali_year, jalali_month,
           sanad_code, radif_serial, purchase_number, sanad_ref,
           supplier_code, supplier_name, matched_erp_supplier_id,
           quantity, amount_rial, unit_label, applied_to_current_price, approved_by, approved_at, source_status, notes)
         SELECT
           $1, s.branch_id, s.period_id, s.id, s.matched_erp_entity_type, s.matched_erp_entity_id,
           COALESCE(NULLIF(s.matched_erp_entity_name, ''), COALESCE(s.tafsili_name, '')),
           COALESCE(s.tafsili_code, ''),
           CASE WHEN s.entity_type = 'purchase_raw_material' THEN 'raw_material' ELSE 'purchased_product' END,
           ROUND(
             CASE
               WHEN s.unit_price_rial IS NOT NULL AND s.unit_price_rial > 0 THEN s.unit_price_rial
               ELSE ABS(s.amount_rial) / NULLIF(s.quantity, 0)
             END
           ),
           s.jalali_date, s.jalali_year, s.jalali_month,
           s.sanad_code, s.radif_serial, s.purchase_number, s.sanad_ref,
           s.supplier_code, s.supplier_name, s.matched_erp_supplier_id,
           s.quantity, s.amount_rial, s.unit_label, FALSE,
           COALESCE(NULLIF(s.approved_by, ''), 'system'),
           COALESCE(s.approved_at, NOW()),
           'approved',
           'همگام‌سازی خودکار از خریدهای تأییدشده Saman'
         FROM saman_staging_records s
         WHERE s.branch_id = $2
           AND ($3 = '' OR s.period_id = $3)
           AND s.status IN ('approved', 'transferred')
           AND s.is_temporary = FALSE
           AND s.entity_type IN ('purchase_raw_material', 'purchase_finished_product')
           AND s.matched_erp_entity_id IS NOT NULL
           AND s.matched_erp_entity_type IS NOT NULL
           AND COALESCE(TRIM(s.rtype_raw), '') <> '0'
           AND s.quantity IS NOT NULL AND s.quantity > 0
           AND s.amount_rial IS NOT NULL AND s.amount_rial <> 0
           AND (
             (s.unit_price_rial IS NOT NULL AND s.unit_price_rial > 0)
             OR (ABS(s.amount_rial) / NULLIF(s.quantity, 0) >= 1)
           )
         ON CONFLICT (branch_id, period_id, erp_target_type, erp_target_id, sanad_code, radif_serial)
         DO NOTHING`,
        [SAMAN_SOURCE_ID, ctx.resolvedBranchId, periodId || '']
      );
    } catch {
      // non-fatal backfill safeguard
    }
    return;
  }

  for (const s of localStore.staging) {
    if (s.branchId !== ctx.resolvedBranchId) continue;
    if (periodId && s.periodId !== periodId) continue;
    if (s.status !== 'approved' && s.status !== 'transferred') continue;
    await recordStagingRowInPriceHistory(ctx, s, {
      actorName: s.approvedBy || 'system',
      appliedToCurrentPrice: false,
      notes: 'همگام‌سازی خودکار از خریدهای تأییدشده Saman',
    });
  }
}

export async function listSamanPriceHistory(params: {
  branchId: string;
  erpTargetType?: 'item' | 'product';
  erpTargetId?: string;
  erpAccountId?: string;
  linkedItemId?: string;
  periodId?: string;
  limit?: number;
}): Promise<SamanPriceHistoryRecord[]> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  await backfillApprovedStagingToPriceHistory(ctx, params.periodId);

  const limit = Math.min(5000, Math.max(10, Number(params.limit || 200)));
  const normRequestedAccount = params.erpAccountId
    ? normalizeSamanAccountingCode(params.erpAccountId)
    : '';
  const targetIdSet = new Set<string>();
  if (params.erpTargetId) targetIdSet.add(params.erpTargetId);
  if (params.linkedItemId) targetIdSet.add(params.linkedItemId);
  const useFlexibleTargetMatch = Boolean(normRequestedAccount || params.linkedItemId);

  const matchesRecord = (h: SamanPriceHistoryRecord): boolean => {
    if (h.branchId !== ctx.resolvedBranchId) return false;
    if (params.periodId && h.periodId !== params.periodId) return false;
    if (!params.erpTargetId && !params.linkedItemId && !normRequestedAccount) {
      if (params.erpTargetType && h.erpTargetType !== params.erpTargetType) return false;
      return true;
    }
    if (targetIdSet.size > 0 && targetIdSet.has(h.erpTargetId)) {
      if (useFlexibleTargetMatch || !params.erpTargetType || h.erpTargetType === params.erpTargetType) {
        return true;
      }
    }
    if (normRequestedAccount && h.erpAccountId) {
      if (normalizeSamanAccountingCode(h.erpAccountId) === normRequestedAccount) {
        return true;
      }
    }
    return false;
  };

  if (ctx.pg && ctx.branchPool) {
    if (useFlexibleTargetMatch) {
      const conds: string[] = ['branch_id = $1'];
      const vals: unknown[] = [ctx.resolvedBranchId];
      let idx = 2;
      if (params.periodId) {
        conds.push(`period_id = $${idx++}`);
        vals.push(params.periodId);
      }
      const { rows } = await ctx.branchPool.query(
        `SELECT * FROM saman_price_history
         WHERE ${conds.join(' AND ')}
         ORDER BY COALESCE(purchase_date_jalali, '') DESC, approved_at DESC, id DESC
         LIMIT 5000`,
        vals
      );
      return rows
        .map(mapPriceHistoryRow)
        .filter(matchesRecord)
        .sort(
          (a, b) =>
            normalizeJalaliDateKeyForSort(b.purchaseDateJalali).localeCompare(
              normalizeJalaliDateKeyForSort(a.purchaseDateJalali)
            ) ||
            (b.approvedAt || '').localeCompare(a.approvedAt || '') ||
            b.id - a.id
        )
        .slice(0, limit);
    }

    const conds: string[] = ['branch_id = $1'];
    const vals: unknown[] = [ctx.resolvedBranchId];
    let idx = 2;

    if (params.erpTargetType) {
      conds.push(`erp_target_type = $${idx++}`);
      vals.push(params.erpTargetType);
    }
    if (params.erpTargetId) {
      conds.push(`erp_target_id = $${idx++}`);
      vals.push(params.erpTargetId);
    }
    if (params.periodId) {
      conds.push(`period_id = $${idx++}`);
      vals.push(params.periodId);
    }
    vals.push(limit);

    const { rows } = await ctx.branchPool.query(
      `SELECT * FROM saman_price_history
       WHERE ${conds.join(' AND ')}
       ORDER BY COALESCE(purchase_date_jalali, '') DESC, approved_at DESC, id DESC
       LIMIT $${idx}`,
      vals
    );
    return rows
      .map(mapPriceHistoryRow)
      .sort(
        (a, b) =>
          normalizeJalaliDateKeyForSort(b.purchaseDateJalali).localeCompare(
            normalizeJalaliDateKeyForSort(a.purchaseDateJalali)
          ) ||
          (b.approvedAt || '').localeCompare(a.approvedAt || '') ||
          b.id - a.id
      );
  }

  return localStore.priceHistory
    .filter(matchesRecord)
    .sort(
      (a, b) =>
        normalizeJalaliDateKeyForSort(b.purchaseDateJalali).localeCompare(
          normalizeJalaliDateKeyForSort(a.purchaseDateJalali)
        ) ||
        (b.approvedAt || '').localeCompare(a.approvedAt || '') ||
        b.id - a.id
    )
    .slice(0, limit);
}

/**
 * Computes monthly weighted-average direct purchase prices for COGS calculation (Section 9):
 *   weightedAvg = SUM(amountRial) / SUM(quantity) for approved direct purchases in (jalaliYear, jalaliMonth).
 * If a target has NO approved direct purchases in that month, falls back to the latest approved
 * price BEFORE that month and marks `sourceMode: 'carried_forward'` so UI clearly indicates carry-forward.
 * Strictly excludes expenses (Gorooh=12), Gorooh=3, temporary docs, returns, and unapproved rows.
 */
export async function getSamanMonthlyCogsPrices(params: {
  branchId: string;
  periodId?: string;
  jalaliYear: number;
  jalaliMonth: number;
}): Promise<SamanMonthlyCogsPriceEntry[]> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const targetYm = params.jalaliYear * 100 + params.jalaliMonth;
  const allApproved = await listSamanPriceHistory({
    branchId: ctx.resolvedBranchId,
    limit: 2000,
  });

  // Group approved rows by target
  const byTarget = new Map<string, SamanPriceHistoryRecord[]>();
  for (const h of allApproved) {
    if (h.sourceStatus !== 'approved') continue;
    if (h.quantity <= 0 || h.amountRial <= 0 || h.unitPriceRial <= 0) continue;
    const key = `${h.erpTargetType}:${h.erpTargetId}`;
    const arr = byTarget.get(key) || [];
    arr.push(h);
    byTarget.set(key, arr);
  }

  const results: SamanMonthlyCogsPriceEntry[] = [];

  for (const rows of byTarget.values()) {
    const inMonth = rows.filter(
      (r) =>
        r.jalaliYear === params.jalaliYear &&
        r.jalaliMonth === params.jalaliMonth &&
        (!params.periodId || r.periodId === params.periodId)
    );

    if (inMonth.length > 0) {
      const totalAmount = inMonth.reduce((s, r) => s + r.amountRial, 0);
      const totalQty = inMonth.reduce((s, r) => s + r.quantity, 0);
      if (totalQty <= 0) continue;
      const latest = [...inMonth].sort((a, b) =>
        (b.purchaseDateJalali || '').localeCompare(a.purchaseDateJalali || '')
      )[0];
      results.push({
        erpTargetType: latest.erpTargetType,
        erpTargetId: latest.erpTargetId,
        erpAccountId: latest.erpAccountId,
        weightedAvgPriceRial: Math.round(totalAmount / totalQty),
        totalAmountRial: Math.round(totalAmount),
        totalQuantity: Number(totalQty.toFixed(4)),
        purchaseCount: inMonth.length,
        sourceMode: 'monthly_weighted_avg',
        sourceJalaliYear: params.jalaliYear,
        sourceJalaliMonth: params.jalaliMonth,
        lastPurchaseDateJalali: latest.purchaseDateJalali,
        lastSupplierName: latest.supplierName,
      });
      continue;
    }

    // Carry-forward: latest approved purchase strictly BEFORE target (year, month)
    const earlier = rows
      .filter((r) => {
        if (!r.jalaliYear || !r.jalaliMonth) return false;
        return r.jalaliYear * 100 + r.jalaliMonth < targetYm;
      })
      .sort((a, b) => {
        const ymDiff = (b.jalaliYear! * 100 + b.jalaliMonth!) - (a.jalaliYear! * 100 + a.jalaliMonth!);
        if (ymDiff !== 0) return ymDiff;
        return (b.purchaseDateJalali || '').localeCompare(a.purchaseDateJalali || '');
      });

    if (earlier.length > 0) {
      const prevYear = earlier[0].jalaliYear!;
      const prevMonth = earlier[0].jalaliMonth!;
      const samePrevMonth = earlier.filter(
        (r) => r.jalaliYear === prevYear && r.jalaliMonth === prevMonth
      );
      const totalAmount = samePrevMonth.reduce((s, r) => s + r.amountRial, 0);
      const totalQty = samePrevMonth.reduce((s, r) => s + r.quantity, 0);
      if (totalQty <= 0) continue;
      results.push({
        erpTargetType: earlier[0].erpTargetType,
        erpTargetId: earlier[0].erpTargetId,
        erpAccountId: earlier[0].erpAccountId,
        weightedAvgPriceRial: Math.round(totalAmount / totalQty),
        totalAmountRial: Math.round(totalAmount),
        totalQuantity: Number(totalQty.toFixed(4)),
        purchaseCount: samePrevMonth.length,
        sourceMode: 'carried_forward',
        sourceJalaliYear: prevYear,
        sourceJalaliMonth: prevMonth,
        lastPurchaseDateJalali: earlier[0].purchaseDateJalali,
        lastSupplierName: earlier[0].supplierName,
      });
    }
  }

  return results;
}

export async function listSamanAuditLogs(branchId: string, limit = 150): Promise<SamanAuditLogEntry[]> {
  const ctx = await getPrimaryAndBranchPools(branchId);
  const safeLimit = Math.min(500, Math.max(10, Number(limit || 150)));
  if (ctx.pg && ctx.branchPool) {
    const { rows } = await ctx.branchPool.query(
      `SELECT * FROM saman_audit_logs
       WHERE branch_id IS NULL OR branch_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [ctx.resolvedBranchId, safeLimit]
    );
    return rows.map((r) => ({
      id: Number(r.id),
      source: SAMAN_SOURCE_ID,
      installationId: r.installation_id ? String(r.installation_id) : null,
      branchId: r.branch_id ? String(r.branch_id) : null,
      periodId: r.period_id ? String(r.period_id) : null,
      action: String(r.action),
      actorUsername: String(r.actor_username || ''),
      actorFullName: r.actor_full_name ? String(r.actor_full_name) : null,
      sanadCode: r.sanad_code ? String(r.sanad_code) : null,
      sanadRef: r.sanad_ref ? String(r.sanad_ref) : null,
      entityType: r.entity_type ? String(r.entity_type) : null,
      status: (r.status || 'success') as 'success' | 'warning' | 'error',
      message: String(r.message || ''),
      details: r.details || null,
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    }));
  }
  return localStore.auditLogs
    .filter((l) => !l.branchId || l.branchId === ctx.resolvedBranchId)
    .slice(0, safeLimit);
}

/**
 * Prepares a Phase-2 Transfer Preview (read-only summary of approved purchases or expenses ready for future transfer).
 * Does NOT create ERP invoices or expenses yet (per Section 11 & 12).
 */
export async function getSamanTransferReadinessPreview(branchId: string, periodId: string) {
  const purchases = await listSamanStagingRecords({
    branchId,
    periodId,
    entityType: 'purchases_all',
    limit: 1000,
  });
  const expenses = await listSamanStagingRecords({
    branchId,
    periodId,
    entityType: 'expense',
    limit: 1000,
  });

  const approvedPurchases = purchases.filter((p) => p.status === 'approved' && !p.isTemporary);
  const purchaseDocsSet = new Set(approvedPurchases.map((p) => p.sanadCode));
  const purchaseTotalRial = approvedPurchases.reduce((s, p) => s + Number(p.amountRial || 0), 0);

  const approvedExpenses = expenses.filter((e) => e.status === 'approved' && !e.isTemporary);
  const expenseDocsSet = new Set(approvedExpenses.map((e) => e.sanadCode));
  const expenseTotalRial = approvedExpenses.reduce((s, e) => s + Number(e.amountRial || 0), 0);

  return {
    phaseStatus: 'staging_preparation_only' as const,
    purchases: {
      totalStagedRows: purchases.length,
      approvedRowsCount: approvedPurchases.length,
      approvedDocumentsCount: purchaseDocsSet.size,
      approvedTotalRial: Math.round(purchaseTotalRial),
      unmatchedRowsCount: approvedPurchases.filter((p) => !p.matchedErpEntityId || !p.matchedErpSupplierId).length,
      inventoryImpactNoticeFa:
        'انتقال آینده فاکتورهای خرید به ماژول خرید ERP مستقل از به‌روزرسانی قیمت بوده و اثر آن بر موجودی انبار و خزانه قبل از ثبت نهایی با تأیید جداگانه نمایش داده خواهد شد.',
    },
    expenses: {
      totalStagedRows: expenses.length,
      approvedRowsCount: approvedExpenses.length,
      approvedDocumentsCount: expenseDocsSet.size,
      approvedTotalRial: Math.round(expenseTotalRial),
      cogsIsolationNoticeFa:
        'هزینه‌های گروه ۱۲ به‌صورت کاملاً جداگانه گزارش می‌شوند و هیچ هزینه‌ای خودکار به بهای تمام‌شده (COGS) یا قیمت خرید کالا اضافه نمی‌شود.',
    },
  };
}

export async function listSamanCheckpoints(
  installationId: string,
  branchId: string,
  periodId: string
): Promise<
  Array<{
    entityType: string;
    lastSanadCode: string | null;
    lastRadifSerial: string | null;
    lastBatchId: string | null;
    rowsProcessed: number;
    updatedAt: string;
  }>
> {
  const ctx = await getPrimaryAndBranchPools(branchId);
  if (ctx.pg && ctx.branchPool) {
    const { rows } = await ctx.branchPool.query(
      `SELECT entity_type, last_sanad_code, last_radif_serial, last_batch_id, rows_processed, updated_at
       FROM saman_sync_checkpoints
       WHERE installation_id = $1 AND branch_id = $2 AND period_id = $3
       ORDER BY entity_type ASC`,
      [installationId, ctx.resolvedBranchId, periodId]
    );
    return rows.map((r) => ({
      entityType: String(r.entity_type),
      lastSanadCode: r.last_sanad_code ? String(r.last_sanad_code) : null,
      lastRadifSerial: r.last_radif_serial ? String(r.last_radif_serial) : null,
      lastBatchId: r.last_batch_id ? String(r.last_batch_id) : null,
      rowsProcessed: Number(r.rows_processed || 0),
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
    }));
  }

  return localStore.checkpoints
    .filter(
      (c) =>
        c.installationId === installationId &&
        c.branchId === ctx.resolvedBranchId &&
        c.periodId === periodId
    )
    .map((c) => ({
      entityType: c.entityType,
      lastSanadCode: c.lastSanadCode,
      lastRadifSerial: c.lastRadifSerial,
      lastBatchId: c.lastBatchId,
      rowsProcessed: c.rowsProcessed,
      updatedAt: c.updatedAt,
    }));
}

/**
 * Analytical Dashboard Summary for Saman Accounting (.sda)
 * Aggregates non-temporary, non-rejected staging records across raw materials (112),
 * finished purchased products (114), separate expenses (Group 12), and counterpart groups (6, 0, 13).
 */
export async function getSamanDashboardSummary(params: {
  branchId: string;
  periodId: string;
  jalaliMonth?: number;
  dateFrom?: string;
  dateTo?: string;
}): Promise<SamanDashboardSummary> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const allPeriodRows = await listSamanStagingRecords({
    branchId: ctx.resolvedBranchId,
    periodId: params.periodId,
    limit: 20000,
  });

  const validPeriodRows = allPeriodRows.filter((r) => !r.isTemporary && r.status !== 'rejected');

  // 12-month Jalali series always reflects the full selected period so user can compare months cleanly
  const monthlyMap = new Map<
    number,
    {
      month: number;
      rawAmountRial: number;
      finishedAmountRial: number;
      expenseAmountRial: number;
      purchaseCount: number;
      expenseCount: number;
    }
  >();
  for (let m = 1; m <= 12; m++) {
    monthlyMap.set(m, {
      month: m,
      rawAmountRial: 0,
      finishedAmountRial: 0,
      expenseAmountRial: 0,
      purchaseCount: 0,
      expenseCount: 0,
    });
  }

  for (const r of validPeriodRows) {
    const m = r.jalaliMonth;
    if (!m || m < 1 || m > 12) continue;
    const bucket = monthlyMap.get(m)!;
    const amt = Number(r.amountRial || 0);
    if (r.entityType === 'purchase_raw_material') {
      bucket.rawAmountRial += amt;
      bucket.purchaseCount += 1;
    } else if (r.entityType === 'purchase_finished_product') {
      bucket.finishedAmountRial += amt;
      bucket.purchaseCount += 1;
    } else if (r.entityType === 'expense') {
      bucket.expenseAmountRial += amt;
      bucket.expenseCount += 1;
    }
  }

  // Apply active dashboard filters (month / date range) for KPIs & breakdowns
  const monthFilter = params.jalaliMonth && params.jalaliMonth >= 1 && params.jalaliMonth <= 12 ? params.jalaliMonth : null;
  const dateFrom = params.dateFrom?.trim() || null;
  const dateTo = params.dateTo?.trim() || null;

  const filteredRows = validPeriodRows.filter((r) => {
    if (monthFilter !== null && r.jalaliMonth !== monthFilter) return false;
    if (dateFrom && (!r.jalaliDate || r.jalaliDate < dateFrom)) return false;
    if (dateTo && (!r.jalaliDate || r.jalaliDate > dateTo)) return false;
    return true;
  });

  let rawMaterialCount = 0;
  let rawMaterialAmountRial = 0;
  let finishedProductCount = 0;
  let finishedProductAmountRial = 0;
  let negativePurchasesCount = 0;
  let negativePurchasesAmountRial = 0;
  let expenseCount = 0;
  let expenseAmountRial = 0;
  let matchedPurchaseCount = 0;
  let unmatchedPurchaseCount = 0;
  let approvedPurchaseCount = 0;
  let needsReviewCount = 0;

  const purchaseSanads = new Set<string>();
  const expenseSanads = new Set<string>();

  const supplierMap = new Map<string, { code: string; name: string; matchedErpName: string | null; rowCount: number; totalAmountRial: number }>();
  const cashBankMap = new Map<string, { code: string; name: string; rowCount: number; totalAmountRial: number }>();
  const receivableMap = new Map<string, { code: string; name: string; rowCount: number; totalAmountRial: number }>();
  const itemMap = new Map<
    string,
    {
      entityType: 'purchase_raw_material' | 'purchase_finished_product';
      code: string;
      name: string;
      matchedErpName: string | null;
      rowCount: number;
      totalQuantity: number;
      unitLabel: string | null;
      totalAmountRial: number;
    }
  >();
  const expenseMap = new Map<
    string,
    { code: string; name: string; kol: number | null; moin: number | null; rowCount: number; totalAmountRial: number }
  >();
  const dailyMap = new Map<
    string,
    { jalaliDate: string; purchasesAmountRial: number; expenseAmountRial: number; purchaseCount: number; expenseCount: number }
  >();

  for (const r of filteredRows) {
    const amt = Number(r.amountRial || 0);
    if (r.status === 'needs_review') needsReviewCount += 1;

    if (r.jalaliDate) {
      let dp = dailyMap.get(r.jalaliDate);
      if (!dp) {
        dp = { jalaliDate: r.jalaliDate, purchasesAmountRial: 0, expenseAmountRial: 0, purchaseCount: 0, expenseCount: 0 };
        dailyMap.set(r.jalaliDate, dp);
      }
      if (r.entityType === 'expense') {
        dp.expenseAmountRial += amt;
        dp.expenseCount += 1;
      } else {
        dp.purchasesAmountRial += amt;
        dp.purchaseCount += 1;
      }
    }

    if (r.entityType === 'purchase_raw_material' || r.entityType === 'purchase_finished_product') {
      purchaseSanads.add(r.sanadCode);
      if (r.entityType === 'purchase_raw_material') {
        rawMaterialCount += 1;
        rawMaterialAmountRial += amt;
      } else {
        finishedProductCount += 1;
        finishedProductAmountRial += amt;
      }
      if (amt < 0) {
        negativePurchasesCount += 1;
        negativePurchasesAmountRial += amt;
      }
      if (r.matchedErpEntityId) matchedPurchaseCount += 1;
      else unmatchedPurchaseCount += 1;
      if (r.status === 'approved' || r.status === 'transferred') approvedPurchaseCount += 1;

      // Top purchased items
      const itemKey = `${r.entityType}:${r.tafsiliCode || r.tafsiliId || r.tafsiliName || 'unknown'}`;
      let itEntry = itemMap.get(itemKey);
      if (!itEntry) {
        itEntry = {
          entityType: r.entityType,
          code: r.tafsiliCode || r.tafsiliId || '—',
          name: r.tafsiliName || 'بدون عنوان',
          matchedErpName: r.matchedErpEntityName || null,
          rowCount: 0,
          totalQuantity: 0,
          unitLabel: r.unitLabel || null,
          totalAmountRial: 0,
        };
        itemMap.set(itemKey, itEntry);
      }
      itEntry.rowCount += 1;
      itEntry.totalQuantity += Number(r.quantity || 0);
      itEntry.totalAmountRial += amt;
      if (!itEntry.matchedErpName && r.matchedErpEntityName) itEntry.matchedErpName = r.matchedErpEntityName;
      if (!itEntry.unitLabel && r.unitLabel) itEntry.unitLabel = r.unitLabel;

      // Group 6 (Suppliers)
      if (r.supplierCode || r.supplierName) {
        const supKey = r.supplierCode || r.supplierName || 'unknown';
        let sEntry = supplierMap.get(supKey);
        if (!sEntry) {
          sEntry = {
            code: r.supplierCode || '—',
            name: r.supplierName || 'تأمین‌کننده بدون عنوان',
            matchedErpName: r.matchedErpSupplierName || null,
            rowCount: 0,
            totalAmountRial: 0,
          };
          supplierMap.set(supKey, sEntry);
        }
        sEntry.rowCount += 1;
        sEntry.totalAmountRial += amt;
        if (!sEntry.matchedErpName && r.matchedErpSupplierName) sEntry.matchedErpName = r.matchedErpSupplierName;
      }

      // Group 0 (Cash & Bank)
      if (r.cashBankCode || r.cashBankName) {
        const cbKey = r.cashBankCode || r.cashBankName || 'unknown';
        let cEntry = cashBankMap.get(cbKey);
        if (!cEntry) {
          cEntry = {
            code: r.cashBankCode || '—',
            name: r.cashBankName || 'حساب نقد و بانک',
            rowCount: 0,
            totalAmountRial: 0,
          };
          cashBankMap.set(cbKey, cEntry);
        }
        cEntry.rowCount += 1;
        cEntry.totalAmountRial += amt;
      }

      // Group 13 (Receivables / Debtors)
      if (r.receivableCode || r.receivableName) {
        const rcKey = r.receivableCode || r.receivableName || 'unknown';
        let rcEntry = receivableMap.get(rcKey);
        if (!rcEntry) {
          rcEntry = {
            code: r.receivableCode || '—',
            name: r.receivableName || 'حساب بدهکاران',
            rowCount: 0,
            totalAmountRial: 0,
          };
          receivableMap.set(rcKey, rcEntry);
        }
        rcEntry.rowCount += 1;
        rcEntry.totalAmountRial += amt;
      }
    } else if (r.entityType === 'expense') {
      expenseSanads.add(r.sanadCode);
      expenseCount += 1;
      expenseAmountRial += amt;
      const expKey = `${r.kol ?? ''}:${r.moin ?? ''}:${r.tafsiliCode || r.tafsiliName || 'unknown'}`;
      let eEntry = expenseMap.get(expKey);
      if (!eEntry) {
        eEntry = {
          code: r.tafsiliCode || `${r.kol ?? '—'}/${r.moin ?? '—'}`,
          name: r.tafsiliName || r.sharh || 'هزینه گروه ۱۲',
          kol: r.kol ?? null,
          moin: r.moin ?? null,
          rowCount: 0,
          totalAmountRial: 0,
        };
        expenseMap.set(expKey, eEntry);
      }
      eEntry.rowCount += 1;
      eEntry.totalAmountRial += amt;
    }
  }

  const priceHistory = await listSamanPriceHistory({
    branchId: ctx.resolvedBranchId,
    periodId: params.periodId,
    limit: 2000,
  });

  const dailyTrend = Array.from(dailyMap.values())
    .sort((a, b) => a.jalaliDate.localeCompare(b.jalaliDate))
    .slice(-14)
    .map((d) => ({
      ...d,
      purchasesAmountRial: Math.round(d.purchasesAmountRial),
      expenseAmountRial: Math.round(d.expenseAmountRial),
    }));

  return {
    branchId: ctx.resolvedBranchId,
    periodId: params.periodId,
    filters: {
      jalaliMonth: monthFilter,
      dateFrom,
      dateTo,
    },
    totals: {
      rawMaterialCount,
      rawMaterialAmountRial: Math.round(rawMaterialAmountRial),
      finishedProductCount,
      finishedProductAmountRial: Math.round(finishedProductAmountRial),
      totalPurchasesCount: rawMaterialCount + finishedProductCount,
      totalPurchasesAmountRial: Math.round(rawMaterialAmountRial + finishedProductAmountRial),
      negativePurchasesCount,
      negativePurchasesAmountRial: Math.round(negativePurchasesAmountRial),
      expenseCount,
      expenseAmountRial: Math.round(expenseAmountRial),
      matchedPurchaseCount,
      unmatchedPurchaseCount,
      approvedPurchaseCount,
      needsReviewCount,
      priceHistoryCount: priceHistory.length,
      distinctPurchaseSanads: purchaseSanads.size,
      distinctExpenseSanads: expenseSanads.size,
    },
    monthlySeries: Array.from(monthlyMap.values()).map((m) => ({
      ...m,
      rawAmountRial: Math.round(m.rawAmountRial),
      finishedAmountRial: Math.round(m.finishedAmountRial),
      expenseAmountRial: Math.round(m.expenseAmountRial),
    })),
    dailyTrend,
    topSuppliers: Array.from(supplierMap.values())
      .sort((a, b) => Math.abs(b.totalAmountRial) - Math.abs(a.totalAmountRial))
      .slice(0, 12)
      .map((s) => ({ ...s, totalAmountRial: Math.round(s.totalAmountRial) })),
    topCashBanks: Array.from(cashBankMap.values())
      .sort((a, b) => Math.abs(b.totalAmountRial) - Math.abs(a.totalAmountRial))
      .slice(0, 10)
      .map((c) => ({ ...c, totalAmountRial: Math.round(c.totalAmountRial) })),
    topReceivables: Array.from(receivableMap.values())
      .sort((a, b) => Math.abs(b.totalAmountRial) - Math.abs(a.totalAmountRial))
      .slice(0, 10)
      .map((rc) => ({ ...rc, totalAmountRial: Math.round(rc.totalAmountRial) })),
    topPurchasedItems: Array.from(itemMap.values())
      .sort((a, b) => Math.abs(b.totalAmountRial) - Math.abs(a.totalAmountRial))
      .slice(0, 15)
      .map((it) => ({
        ...it,
        totalQuantity: Number(it.totalQuantity.toFixed(3)),
        totalAmountRial: Math.round(it.totalAmountRial),
        avgUnitPriceRial:
          it.totalQuantity > 0 ? Math.round(Math.abs(it.totalAmountRial) / it.totalQuantity) : 0,
      })),
    topExpenseAccounts: Array.from(expenseMap.values())
      .sort((a, b) => Math.abs(b.totalAmountRial) - Math.abs(a.totalAmountRial))
      .slice(0, 12)
      .map((ex) => ({ ...ex, totalAmountRial: Math.round(ex.totalAmountRial) })),
  };
}

/**
 * Lists distinct Saman (Gorooh, Kol, Moin, Tafsili) account combinations observed in staging
 * for a branch/period (strictly excluding Gorooh=3 production) so accountants can map them
 * directly into ERP Double-Entry Chart of Accounts without touching GL balances.
 */
export async function listSamanDiscoveredAccounts(
  branchId: string,
  periodId?: string
): Promise<SamanDiscoveredAccountSummary[]> {
  const rows = await listSamanStagingRecords({
    branchId,
    periodId: periodId || undefined,
    limit: 5000,
  });

  const accMap = new Map<
    string,
    {
      accountKey: string;
      gorooh: number | null;
      kol: number | null;
      moin: number | null;
      tafsiliCode: string | null;
      tafsiliName: string | null;
      sampleSharh: string | null;
      entityTypes: Set<string>;
      rowCount: number;
      totalDebitRial: number;
      totalCreditRial: number;
    }
  >();

  for (const r of rows) {
    if (r.gorooh === 3) continue; // Strictly exclude Saman production
    const kolStr = r.kol != null ? String(r.kol) : '';
    const moinStr = r.moin != null ? String(r.moin) : '';
    const tafStr = r.tafsiliCode || r.tafsiliId || '';
    const key = `${kolStr}/${moinStr}/${tafStr}`;
    let entry = accMap.get(key);
    if (!entry) {
      entry = {
        accountKey: key,
        gorooh: r.gorooh ?? null,
        kol: r.kol ?? null,
        moin: r.moin ?? null,
        tafsiliCode: tafStr || null,
        tafsiliName: r.tafsiliName || r.supplierName || null,
        sampleSharh: r.sharh || null,
        entityTypes: new Set<string>(),
        rowCount: 0,
        totalDebitRial: 0,
        totalCreditRial: 0,
      };
      accMap.set(key, entry);
    }
    entry.rowCount += 1;
    entry.entityTypes.add(r.entityType);
    if (!entry.tafsiliName && (r.tafsiliName || r.supplierName)) {
      entry.tafsiliName = r.tafsiliName || r.supplierName || null;
    }
    if (!entry.sampleSharh && r.sharh) {
      entry.sampleSharh = r.sharh;
    }
    const amt = Math.round(Number(r.amountRial || 0));
    if (amt >= 0) {
      if (String(r.rtypeRaw || '').trim() === '2') {
        entry.totalCreditRial += amt;
      } else {
        entry.totalDebitRial += amt;
      }
    } else {
      entry.totalCreditRial += Math.abs(amt);
    }
  }

  return Array.from(accMap.values())
    .map((e) => ({
      accountKey: e.accountKey,
      gorooh: e.gorooh,
      kol: e.kol,
      moin: e.moin,
      tafsiliCode: e.tafsiliCode,
      tafsiliName: e.tafsiliName,
      sampleSharh: e.sampleSharh,
      entityTypes: Array.from(e.entityTypes),
      rowCount: e.rowCount,
      totalDebitRial: e.totalDebitRial,
      totalCreditRial: e.totalCreditRial,
    }))
    .sort((a, b) => (b.totalDebitRial + b.totalCreditRial) - (a.totalDebitRial + a.totalCreditRial));
}

// ============================================================================
// 5. FULL SAMAN LEDGER STAGING (kol, moin, tafsili, personel, sanad, radif)
//    AND REPORTING (Accounting Documents, Kol->Moin->Tafsili Tree, Personnel)
// ============================================================================

function parseSamanPersonelActive(raw: unknown): boolean | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  const s = normalizeSamanText(raw).toLowerCase();
  if (!s) return null;
  if (s === '1' || s === '-1' || s === 'true' || s === 'yes' || s === 'فعال' || s === 'active') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'غیرفعال' || s === 'inactive') return false;
  return null;
}

/**
 * Ingests a read-only full ledger batch from the Saman Windows Agent into isolated `saman_raw_*` tables.
 * - Includes ALL documents from `syncStartDate` onward (does NOT exclude Gorooh=3 production).
 * - Preserves `sanad.temporary` faithfully so reports filter permanent documents (`temporary = 0`).
 * - Preserves raw `radif.Unit` without conversion.
 * - NEVER mutates ERP operational tables or Sepidar tables.
 */
export async function ingestSamanLedgerBatch(
  agent: SamanAgentRecord,
  payload: SamanLedgerIngestPayload,
  actorLabel = 'saman_agent'
): Promise<SamanLedgerIngestSummary> {
  if (!agent.branchConfirmed || !agent.branchId) {
    throw new Error('شعبه ERP برای این نصب Saman هنوز تأیید نشده است؛ دریافت داده تا زمان تأیید شعبه مسدود است.');
  }
  if (!agent.periodId) {
    throw new Error('دوره مالی فعال ERP برای این نصب Saman انتخاب نشده است.');
  }
  if (agent.isPaused) {
    throw new Error('سرویس دریافت این عامل Saman در حالت توقف (Paused) قرار دارد.');
  }

  const branchId = agent.branchId;
  const periodId = agent.periodId;
  const installationId = agent.installationId;
  const batchId = clampStr(payload.batchId || `ledger-${Date.now()}`, 80);
  const dateHint: SamanDateFormatHint = payload.dateFormatHint || agent.dateFormatHint || 'auto';
  const effectiveStartDate = normalizeJalaliDateString(
    payload.syncStartDate || agent.syncStartDate || agent.periodStartDate || null
  );
  const effectiveEndDate = normalizeJalaliDateString(
    payload.syncEndDate || agent.periodEndDate || null
  );

  const kolList = Array.isArray(payload.kol) ? payload.kol : [];
  const moinList = Array.isArray(payload.moin) ? payload.moin : [];
  const tafsiliList = Array.isArray(payload.tafsili) ? payload.tafsili : [];
  const personelList = Array.isArray(payload.personel) ? payload.personel : [];
  const sanadList = Array.isArray(payload.sanad) ? payload.sanad : [];
  const radifList = Array.isArray(payload.radif) ? payload.radif : [];

  if (sanadList.length > MAX_BATCH_SANAD || radifList.length > MAX_BATCH_RADIF) {
    throw new Error(
      `اندازه بسته ارسالی بیش از سقف مجاز است (حداکثر ${MAX_BATCH_SANAD} سند و ${MAX_BATCH_RADIF} ردیف در هر بسته).`
    );
  }

  const ctx = await getPrimaryAndBranchPools(branchId);
  const nowIso = new Date().toISOString();

  const summary: SamanLedgerIngestSummary = {
    batchId,
    branchId,
    periodId,
    syncStartDate: effectiveStartDate,
    syncEndDate: effectiveEndDate,
    kolUpserted: 0,
    moinUpserted: 0,
    tafsiliUpserted: 0,
    personelUpserted: 0,
    sanadUpserted: 0,
    radifUpserted: 0,
    radifSkippedBeforeStartDate: 0,
    radifSkippedAfterEndDate: 0,
    receivedSanadCount: sanadList.length,
    receivedRadifCount: radifList.length,
  };

  // 1. Prepare deduplicated rows for all 6 tables so PostgreSQL multi-row UPSERT never collides within a batch
  type KolPrepared = { kolCode: string; goroohCode: string | null; title: string; rawJson: string };
  const kolMap = new Map<string, KolPrepared>();
  for (const rawK of kolList) {
    const kolCode = normalizeSamanIdKey(pickRawField(rawK, 'code', 'Code', 'Kol', 'kol', 'id'), 64);
    if (!kolCode) continue;
    const goroohCode = normalizeSamanIdKey(pickRawField(rawK, 'gorooh', 'Gorooh'), 32) || null;
    const title = normalizeSamanText(pickRawField(rawK, 'name', 'Name', 'Title', 'Sharh') ?? '');
    kolMap.set(kolCode, { kolCode, goroohCode, title, rawJson: JSON.stringify(rawK) });
  }

  type MoinPrepared = { kolCode: string; moinCode: string; goroohCode: string | null; title: string; rawJson: string };
  const moinMap = new Map<string, MoinPrepared>();
  for (const rawM of moinList) {
    const kolCode = normalizeSamanIdKey(pickRawField(rawM, 'kol', 'Kol', 'KolCode'), 64);
    const moinCode = normalizeSamanIdKey(pickRawField(rawM, 'code', 'Code', 'moin', 'Moin', 'MoinCode'), 64);
    if (!kolCode || !moinCode) continue;
    const goroohCode = normalizeSamanIdKey(pickRawField(rawM, 'gorooh', 'Gorooh'), 32) || null;
    const title = normalizeSamanText(pickRawField(rawM, 'name', 'Name', 'Title', 'Sharh') ?? '');
    moinMap.set(`${kolCode}\u0000${moinCode}`, {
      kolCode,
      moinCode,
      goroohCode,
      title,
      rawJson: JSON.stringify(rawM),
    });
  }

  type TafsiliPrepared = {
    tafsiliId: string;
    tafsiliCode: string | null;
    title: string;
    kolCode: string | null;
    moinCode: string | null;
    goroohCode: string | null;
    rawJson: string;
  };
  const tafsiliMap = new Map<string, TafsiliPrepared>();
  for (const rawT of tafsiliList) {
    const tafsiliId = normalizeSamanIdKey(pickRawField(rawT, 'id', 'ID', 'Id', 'TafsiliId', 'Tafsili_Id'), 64);
    if (!tafsiliId) continue;
    const tafsiliCode =
      normalizeSamanIdKey(
        pickRawField(rawT, 'code', 'Code', 'TafsiliCode', 'CodeTafsili', 'Tafsili', 'TCode', 'C_Tafsili'),
        64
      ) || null;
    const title = normalizeSamanText(pickRawField(rawT, 'name', 'Name', 'Title', 'Sharh', 'TafsiliName') ?? '');
    const kolCode = normalizeSamanIdKey(pickRawField(rawT, 'kol', 'Kol', 'KolCode', 'KolId', 'C_Kol'), 64) || null;
    const moinCode = normalizeSamanIdKey(pickRawField(rawT, 'moin', 'Moin', 'MoinCode', 'MoinId', 'C_Moin'), 64) || null;
    const goroohCode = normalizeSamanIdKey(pickRawField(rawT, 'gorooh', 'Gorooh', 'GoroohCode', 'GoroohId'), 32) || null;
    tafsiliMap.set(tafsiliId, {
      tafsiliId,
      tafsiliCode,
      title,
      kolCode,
      moinCode,
      goroohCode,
      rawJson: JSON.stringify(rawT),
    });
  }

  type PersonelPrepared = {
    personelId: string;
    personelCode: string | null;
    fullName: string;
    nationalCode: string | null;
    mobile: string | null;
    positionTitle: string | null;
    department: string | null;
    isActive: boolean | null;
    rawJson: string;
    rawPayloadObj: Record<string, unknown> | null;
  };
  const personelMap = new Map<string, PersonelPrepared>();
  for (const rawP of personelList) {
    const personelId = normalizeSamanIdKey(pickRawField(rawP, 'id', 'ID', 'Id', 'code', 'Code'), 64);
    if (!personelId) continue;
    const personelCode = normalizeSamanIdKey(pickRawField(rawP, 'code', 'Code', 'PerCode'), 64) || null;
    const fn = normalizeSamanText(pickRawField(rawP, 'firstName', 'FName', 'نام') ?? '');
    const ln = normalizeSamanText(pickRawField(rawP, 'lastName', 'LName', 'Family', 'نام خانوادگی') ?? '');
    const fullDirect = normalizeSamanText(pickRawField(rawP, 'fullName', 'Name', 'name', 'Title') ?? '');
    const fullName = fullDirect || `${fn} ${ln}`.trim() || `پرسنل ${personelCode || personelId}`;
    const nationalCode = normalizeSamanText(pickRawField(rawP, 'nationalCode', 'CodeMeli', 'MeliCode') ?? '') || null;
    const mobile = normalizeSamanText(pickRawField(rawP, 'mobile', 'Mobile', 'Tel', 'Phone') ?? '') || null;
    const positionTitle = normalizeSamanText(pickRawField(rawP, 'positionTitle', 'Job', 'Post', 'Semat') ?? '') || null;
    const department = normalizeSamanText(pickRawField(rawP, 'department', 'Department', 'Unit', 'Vahed') ?? '') || null;
    const isActive = parseSamanPersonelActive(pickRawField(rawP, 'isActive', 'Active', 'Status'));
    const rawPayloadObj =
      rawP && typeof rawP === 'object'
        ? rawP.raw && typeof rawP.raw === 'object'
          ? (rawP.raw as Record<string, unknown>)
          : (rawP as unknown as Record<string, unknown>)
        : null;
    personelMap.set(personelId, {
      personelId,
      personelCode,
      fullName,
      nationalCode,
      mobile,
      positionTitle,
      department,
      isActive,
      rawJson: JSON.stringify(rawP),
      rawPayloadObj,
    });
  }

  // 5. Group radif by sanadCode FIRST so start-date filtering applies at the VOUCHER level
  //    (never drops individual undated or earlier-dated lines from a kept voucher).
  const keptSanadCodes = new Set<string>();
  let lastRadifSerialSeen: string | null = null;
  let lastSanadCodeSeen: string | null = null;

  type ParsedRadifEntry = {
    rawR: SamanRawRadif;
    sanadCode: string;
    radifSerial: string;
    rowOrder: number;
    parsedDate: ReturnType<typeof parseSamanRadifDate>;
  };

  const radifGroups = new Map<string, ParsedRadifEntry[]>();
  for (let i = 0; i < radifList.length; i++) {
    const rawR = radifList[i];
    const sanadCode = normalizeSamanIdKey(pickRawField(rawR, 'Code', 'code'), 64);
    const radifSerial = normalizeSamanIdKey(pickRawField(rawR, 'Serial', 'serial'), 64);
    if (!sanadCode || !radifSerial) continue;
    lastRadifSerialSeen = radifSerial;
    lastSanadCodeSeen = sanadCode;

    const rawDateField = pickRawField(rawR, 'Date', 'date');
    const parsedDate = parseSamanRadifDate(rawDateField, dateHint);
    const serialNum = safeInt(radifSerial);
    const rowOrder = serialNum !== null ? serialNum : i + 1;

    const arr = radifGroups.get(sanadCode) || [];
    arr.push({ rawR, sanadCode, radifSerial, rowOrder, parsedDate });
    radifGroups.set(sanadCode, arr);
  }

  type RadifPrepared = {
    radifSerial: string;
    rowOrder: number;
    sanadCode: string;
    radifId: string | null;
    goroohCode: string | null;
    kolCode: string | null;
    moinCode: string | null;
    sharh: string | null;
    qtyCount: number | null;
    unitRaw: string | null;
    rtypeRaw: string | null;
    sumRial: number;
    dateRaw: string | null;
    dateJalali: string | null;
    rateRial: number | null;
    rawJson: string;
  };
  const radifMap = new Map<string, RadifPrepared>();

  for (const [sanadCode, entries] of radifGroups.entries()) {
    entries.sort((a, b) => a.rowOrder - b.rowOrder || a.radifSerial.localeCompare(b.radifSerial));
    const voucherVerifiedDate =
      entries.find((e) => e.parsedDate.confidence === 'verified' && e.parsedDate.jalaliDate)?.parsedDate
        .jalaliDate || null;

    if (effectiveStartDate && voucherVerifiedDate) {
      const cmp = compareJalaliDates(voucherVerifiedDate, effectiveStartDate);
      if (cmp !== null && cmp < 0) {
        summary.radifSkippedBeforeStartDate += entries.length;
        continue;
      }
    }
    if (effectiveEndDate && voucherVerifiedDate) {
      const cmpEnd = compareJalaliDates(voucherVerifiedDate, effectiveEndDate);
      if (cmpEnd !== null && cmpEnd > 0) {
        summary.radifSkippedAfterEndDate = (summary.radifSkippedAfterEndDate || 0) + entries.length;
        continue;
      }
    }

    keptSanadCodes.add(sanadCode);

    for (const entry of entries) {
      const { rawR, radifSerial, rowOrder, parsedDate } = entry;
      const radifId = normalizeSamanIdKey(pickRawField(rawR, 'Id', 'id', 'ID'), 64) || null;
      const goroohCode = normalizeSamanIdKey(pickRawField(rawR, 'Gorooh', 'gorooh'), 32) || null;
      const kolCode = normalizeSamanIdKey(pickRawField(rawR, 'Kol', 'kol'), 64) || null;
      const moinCode = normalizeSamanIdKey(pickRawField(rawR, 'Moin', 'moin'), 64) || null;
      const sharh = normalizeSamanText(pickRawField(rawR, 'Sharh', 'sharh') ?? '') || null;
      const qtyCount = safeFiniteNumber(pickRawField(rawR, 'Count', 'count'));
      const rawUnitVal = pickRawField(rawR, 'Unit', 'unit');
      const unitRaw =
        rawUnitVal !== undefined && rawUnitVal !== null && String(rawUnitVal).trim() !== ''
          ? String(rawUnitVal).trim()
          : null;
      const rawRtypeVal = pickRawField(rawR, 'Rtype', 'rtype');
      const rtypeRaw =
        rawRtypeVal !== undefined && rawRtypeVal !== null && String(rawRtypeVal).trim() !== ''
          ? String(rawRtypeVal).trim()
          : null;
      const sumRial = safeFiniteNumber(pickRawField(rawR, 'Sum', 'sum')) ?? 0;
      const rateRial = safeFiniteNumber(pickRawField(rawR, 'Rate', 'rate'));
      const dateRaw = parsedDate.rawDate || null;
      const dateJalali = parsedDate.jalaliDate || null;

      radifMap.set(radifSerial, {
        radifSerial,
        rowOrder,
        sanadCode,
        radifId,
        goroohCode,
        kolCode,
        moinCode,
        sharh,
        qtyCount,
        unitRaw,
        rtypeRaw,
        sumRial,
        dateRaw,
        dateJalali,
        rateRial,
        rawJson: JSON.stringify(rawR),
      });
    }
  }

  type SanadPrepared = {
    sanadCode: string;
    sanadNumber: string | null;
    temporaryRaw: string | null;
    isTemporary: boolean;
    ref: string | null;
    ref2: string | null;
    ref3: string | null;
    flags: string | null;
    rawJson: string;
  };
  const sanadMap = new Map<string, SanadPrepared>();
  for (const rawS of sanadList) {
    const sanadCode = normalizeSamanIdKey(pickRawField(rawS, 'Code', 'code'), 64);
    if (!sanadCode) continue;
    if (radifList.length > 0 && !keptSanadCodes.has(sanadCode)) continue;
    const sanadNumberVal = pickRawField(rawS, 'number', 'Number');
    const sanadNumber =
      sanadNumberVal !== undefined && sanadNumberVal !== null ? String(sanadNumberVal).trim() : null;
    const tempVal = pickRawField(rawS, 'temporary', 'Temporary');
    const temporaryRaw = tempVal !== undefined && tempVal !== null ? String(tempVal).trim() : null;
    const isTemporary = isSamanTemporaryDoc(tempVal);
    const refVal = pickRawField(rawS, 'ref', 'Ref');
    const ref = refVal !== undefined && refVal !== null ? String(refVal).trim() : null;
    const ref2Val = pickRawField(rawS, 'ref2', 'Ref2');
    const ref2 = ref2Val !== undefined && ref2Val !== null ? String(ref2Val).trim() : null;
    const ref3Val = pickRawField(rawS, 'ref3', 'Ref3');
    const ref3 = ref3Val !== undefined && ref3Val !== null ? String(ref3Val).trim() : null;
    const flagsVal = pickRawField(rawS, 'flags', 'Flags');
    const flags = flagsVal !== undefined && flagsVal !== null ? String(flagsVal).trim() : null;
    sanadMap.set(sanadCode, {
      sanadCode,
      sanadNumber,
      temporaryRaw,
      isTemporary,
      ref,
      ref2,
      ref3,
      flags,
      rawJson: JSON.stringify(rawS),
    });
  }

  const kolRows = Array.from(kolMap.values());
  const moinRows = Array.from(moinMap.values());
  const tafsiliRows = Array.from(tafsiliMap.values());
  const personelRows = Array.from(personelMap.values());
  const radifRows = Array.from(radifMap.values());
  const sanadRows = Array.from(sanadMap.values());

  const cpEntity = clampStr(payload.checkpoint?.entityType || 'ledger_radif', 48);
  const cpSerial = payload.checkpoint?.lastRadifSerial || lastRadifSerialSeen;
  const cpSanad = payload.checkpoint?.lastSanadCode || lastSanadCodeSeen;

  if (ctx.pg && ctx.branchPool) {
    const client = await ctx.branchPool.connect();
    const runChunkedUpsert = async <T>(
      items: T[],
      chunkSize: number,
      sqlPrefix: string,
      sqlSuffix: string,
      mapParams: (item: T) => unknown[],
      jsonColIdx: number
    ) => {
      if (items.length === 0) return;
      for (let offset = 0; offset < items.length; offset += chunkSize) {
        const chunk = items.slice(offset, offset + chunkSize);
        const values: unknown[] = [];
        const tuples: string[] = [];
        let pIdx = 1;
        for (const item of chunk) {
          const rowVals = mapParams(item);
          const placeholders: string[] = [];
          for (let c = 0; c < rowVals.length; c++) {
            values.push(rowVals[c]);
            placeholders.push(c === jsonColIdx ? `$${pIdx}::jsonb` : `$${pIdx}`);
            pIdx++;
          }
          placeholders.push('NOW()');
          tuples.push(`(${placeholders.join(',')})`);
        }
        await client.query(`${sqlPrefix} VALUES ${tuples.join(',')} ${sqlSuffix}`, values);
      }
    };

    try {
      await client.query('BEGIN');

      await runChunkedUpsert(
        kolRows,
        250,
        `INSERT INTO saman_raw_kol (source, branch_id, installation_id, kol_code, gorooh_code, title, raw_payload, synced_at)`,
        `ON CONFLICT (branch_id, installation_id, kol_code)
         DO UPDATE SET gorooh_code = EXCLUDED.gorooh_code, title = EXCLUDED.title, raw_payload = EXCLUDED.raw_payload, synced_at = NOW()`,
        (k) => [SAMAN_SOURCE_ID, branchId, installationId, k.kolCode, k.goroohCode, k.title, k.rawJson],
        6
      );

      await runChunkedUpsert(
        moinRows,
        250,
        `INSERT INTO saman_raw_moin (source, branch_id, installation_id, kol_code, moin_code, gorooh_code, title, raw_payload, synced_at)`,
        `ON CONFLICT (branch_id, installation_id, kol_code, moin_code)
         DO UPDATE SET gorooh_code = EXCLUDED.gorooh_code, title = EXCLUDED.title, raw_payload = EXCLUDED.raw_payload, synced_at = NOW()`,
        (m) => [SAMAN_SOURCE_ID, branchId, installationId, m.kolCode, m.moinCode, m.goroohCode, m.title, m.rawJson],
        7
      );

      await runChunkedUpsert(
        tafsiliRows,
        250,
        `INSERT INTO saman_raw_tafsili (source, branch_id, installation_id, tafsili_id, tafsili_code, title, kol_code, moin_code, gorooh_code, raw_payload, synced_at)`,
        `ON CONFLICT (branch_id, installation_id, tafsili_id)
         DO UPDATE SET tafsili_code = EXCLUDED.tafsili_code, title = EXCLUDED.title,
                       kol_code = EXCLUDED.kol_code, moin_code = EXCLUDED.moin_code,
                       gorooh_code = EXCLUDED.gorooh_code, raw_payload = EXCLUDED.raw_payload, synced_at = NOW()`,
        (t) => [
          SAMAN_SOURCE_ID,
          branchId,
          installationId,
          t.tafsiliId,
          t.tafsiliCode,
          t.title,
          t.kolCode,
          t.moinCode,
          t.goroohCode,
          t.rawJson,
        ],
        9
      );

      await runChunkedUpsert(
        personelRows,
        200,
        `INSERT INTO saman_raw_personel (source, branch_id, installation_id, personel_id, personel_code, full_name, national_code, mobile, position_title, department, is_active, raw_payload, synced_at)`,
        `ON CONFLICT (branch_id, installation_id, personel_id)
         DO UPDATE SET personel_code = EXCLUDED.personel_code, full_name = EXCLUDED.full_name,
                       national_code = EXCLUDED.national_code, mobile = EXCLUDED.mobile,
                       position_title = EXCLUDED.position_title, department = EXCLUDED.department,
                       is_active = EXCLUDED.is_active, raw_payload = EXCLUDED.raw_payload, synced_at = NOW()`,
        (p) => [
          SAMAN_SOURCE_ID,
          branchId,
          installationId,
          p.personelId,
          p.personelCode,
          p.fullName,
          p.nationalCode,
          p.mobile,
          p.positionTitle,
          p.department,
          p.isActive,
          p.rawJson,
        ],
        11
      );

      await runChunkedUpsert(
        radifRows,
        200,
        `INSERT INTO saman_raw_radif
           (source, branch_id, period_id, installation_id, radif_serial, row_order, sanad_code, radif_id,
            gorooh_code, kol_code, moin_code, sharh, qty_count, unit_raw, rtype_raw, sum_rial,
            date_raw, date_jalali, rate_rial, raw_payload, synced_at)`,
        `ON CONFLICT (branch_id, period_id, installation_id, radif_serial)
         DO UPDATE SET row_order = EXCLUDED.row_order, sanad_code = EXCLUDED.sanad_code, radif_id = EXCLUDED.radif_id,
                       gorooh_code = EXCLUDED.gorooh_code, kol_code = EXCLUDED.kol_code, moin_code = EXCLUDED.moin_code,
                       sharh = EXCLUDED.sharh, qty_count = EXCLUDED.qty_count, unit_raw = EXCLUDED.unit_raw,
                       rtype_raw = EXCLUDED.rtype_raw, sum_rial = EXCLUDED.sum_rial,
                       date_raw = EXCLUDED.date_raw, date_jalali = EXCLUDED.date_jalali,
                       rate_rial = EXCLUDED.rate_rial, raw_payload = EXCLUDED.raw_payload, synced_at = NOW()`,
        (r) => [
          SAMAN_SOURCE_ID,
          branchId,
          periodId,
          installationId,
          r.radifSerial,
          r.rowOrder,
          r.sanadCode,
          r.radifId,
          r.goroohCode,
          r.kolCode,
          r.moinCode,
          r.sharh,
          r.qtyCount,
          r.unitRaw,
          r.rtypeRaw,
          r.sumRial,
          r.dateRaw,
          r.dateJalali,
          r.rateRial,
          r.rawJson,
        ],
        19
      );

      await runChunkedUpsert(
        sanadRows,
        250,
        `INSERT INTO saman_raw_sanad
           (source, branch_id, period_id, installation_id, sanad_code, sanad_number, temporary_raw, is_temporary,
            ref, ref2, ref3, flags, raw_payload, synced_at)`,
        `ON CONFLICT (branch_id, period_id, installation_id, sanad_code)
         DO UPDATE SET sanad_number = EXCLUDED.sanad_number, temporary_raw = EXCLUDED.temporary_raw,
                       is_temporary = EXCLUDED.is_temporary, ref = EXCLUDED.ref, ref2 = EXCLUDED.ref2,
                       ref3 = EXCLUDED.ref3, flags = EXCLUDED.flags, raw_payload = EXCLUDED.raw_payload, synced_at = NOW()`,
        (s) => [
          SAMAN_SOURCE_ID,
          branchId,
          periodId,
          installationId,
          s.sanadCode,
          s.sanadNumber,
          s.temporaryRaw,
          s.isTemporary,
          s.ref,
          s.ref2,
          s.ref3,
          s.flags,
          s.rawJson,
        ],
        12
      );

      if (!payload.preserveCheckpoints && (cpSerial || cpSanad)) {
        await client.query(
          `INSERT INTO saman_sync_checkpoints
             (source, installation_id, branch_id, period_id, entity_type, last_sanad_code, last_radif_serial, last_batch_id, rows_processed, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
           ON CONFLICT (installation_id, branch_id, period_id, entity_type)
           DO UPDATE SET last_sanad_code = EXCLUDED.last_sanad_code,
                         last_radif_serial = EXCLUDED.last_radif_serial,
                         last_batch_id = EXCLUDED.last_batch_id,
                         rows_processed = saman_sync_checkpoints.rows_processed + EXCLUDED.rows_processed,
                         updated_at = NOW()`,
          [SAMAN_SOURCE_ID, installationId, branchId, periodId, cpEntity, cpSanad, cpSerial, batchId, radifList.length]
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    if (ctx.primaryPool) {
      await ctx.primaryPool.query(
        `UPDATE saman_agents
         SET last_sync_success_at = NOW(),
             last_sync_error = NULL,
             updated_at = NOW()
         WHERE installation_id = $1`,
        [installationId]
      );
    }
  } else {
    for (const k of kolRows) {
      const idx = localStore.rawKol.findIndex(
        (x) => x.branchId === branchId && x.installationId === installationId && x.kolCode === k.kolCode
      );
      const rec = { branchId, installationId, kolCode: k.kolCode, goroohCode: k.goroohCode, title: k.title, syncedAt: nowIso };
      if (idx >= 0) localStore.rawKol[idx] = rec;
      else localStore.rawKol.push(rec);
    }
    for (const m of moinRows) {
      const idx = localStore.rawMoin.findIndex(
        (x) =>
          x.branchId === branchId &&
          x.installationId === installationId &&
          x.kolCode === m.kolCode &&
          x.moinCode === m.moinCode
      );
      const rec = {
        branchId,
        installationId,
        kolCode: m.kolCode,
        moinCode: m.moinCode,
        goroohCode: m.goroohCode,
        title: m.title,
        syncedAt: nowIso,
      };
      if (idx >= 0) localStore.rawMoin[idx] = rec;
      else localStore.rawMoin.push(rec);
    }
    for (const t of tafsiliRows) {
      const idx = localStore.rawTafsili.findIndex(
        (x) => x.branchId === branchId && x.installationId === installationId && x.tafsiliId === t.tafsiliId
      );
      const rec = {
        branchId,
        installationId,
        tafsiliId: t.tafsiliId,
        tafsiliCode: t.tafsiliCode,
        title: t.title,
        kolCode: t.kolCode,
        moinCode: t.moinCode,
        goroohCode: t.goroohCode,
        syncedAt: nowIso,
      };
      if (idx >= 0) localStore.rawTafsili[idx] = rec;
      else localStore.rawTafsili.push(rec);
    }
    for (const p of personelRows) {
      const idx = localStore.rawPersonel.findIndex(
        (x) => x.branchId === branchId && x.installationId === installationId && x.personelId === p.personelId
      );
      const rec = {
        branchId,
        installationId,
        personelId: p.personelId,
        personelCode: p.personelCode,
        fullName: p.fullName,
        nationalCode: p.nationalCode,
        mobile: p.mobile,
        positionTitle: p.positionTitle,
        department: p.department,
        isActive: p.isActive,
        syncedAt: nowIso,
        rawPayload: p.rawPayloadObj,
      };
      if (idx >= 0) localStore.rawPersonel[idx] = rec;
      else localStore.rawPersonel.push(rec);
    }
    for (const r of radifRows) {
      const idx = localStore.rawRadif.findIndex(
        (x) =>
          x.branchId === branchId &&
          x.periodId === periodId &&
          x.installationId === installationId &&
          x.radifSerial === r.radifSerial
      );
      const rec = {
        branchId,
        periodId,
        installationId,
        radifSerial: r.radifSerial,
        rowOrder: r.rowOrder,
        sanadCode: r.sanadCode,
        radifId: r.radifId,
        goroohCode: r.goroohCode,
        kolCode: r.kolCode,
        moinCode: r.moinCode,
        sharh: r.sharh,
        qtyCount: r.qtyCount,
        unitRaw: r.unitRaw,
        rtypeRaw: r.rtypeRaw,
        sumRial: r.sumRial,
        dateRaw: r.dateRaw,
        dateJalali: r.dateJalali,
        rateRial: r.rateRial,
        syncedAt: nowIso,
      };
      if (idx >= 0) localStore.rawRadif[idx] = rec;
      else localStore.rawRadif.push(rec);
    }
    for (const s of sanadRows) {
      const idx = localStore.rawSanad.findIndex(
        (x) =>
          x.branchId === branchId &&
          x.periodId === periodId &&
          x.installationId === installationId &&
          x.sanadCode === s.sanadCode
      );
      const rec = {
        branchId,
        periodId,
        installationId,
        sanadCode: s.sanadCode,
        sanadNumber: s.sanadNumber,
        temporaryRaw: s.temporaryRaw,
        isTemporary: s.isTemporary,
        ref: s.ref,
        ref2: s.ref2,
        ref3: s.ref3,
        flags: s.flags,
        syncedAt: nowIso,
      };
      if (idx >= 0) localStore.rawSanad[idx] = rec;
      else localStore.rawSanad.push(rec);
    }
    if (!payload.preserveCheckpoints && (cpSerial || cpSanad)) {
      const idx = localStore.checkpoints.findIndex(
        (c) =>
          c.installationId === installationId &&
          c.branchId === branchId &&
          c.periodId === periodId &&
          c.entityType === cpEntity
      );
      const cpRow = {
        installationId,
        branchId,
        periodId,
        entityType: cpEntity,
        lastSanadCode: cpSanad,
        lastRadifSerial: cpSerial,
        lastBatchId: batchId,
        rowsProcessed: radifList.length + (idx >= 0 ? localStore.checkpoints[idx].rowsProcessed : 0),
        updatedAt: nowIso,
      };
      if (idx >= 0) localStore.checkpoints[idx] = cpRow;
      else localStore.checkpoints.push(cpRow);
    }
    const foundAgent = localStore.agents.find((a) => a.installationId === installationId);
    if (foundAgent) {
      foundAgent.lastSyncSuccessAt = nowIso;
      foundAgent.lastSyncError = null;
      foundAgent.updatedAt = nowIso;
    }
  }

  summary.kolUpserted = kolRows.length;
  summary.moinUpserted = moinRows.length;
  summary.tafsiliUpserted = tafsiliRows.length;
  summary.personelUpserted = personelRows.length;
  summary.radifUpserted = radifRows.length;
  summary.sanadUpserted = sanadRows.length;

  const skippedTotal =
    (summary.radifSkippedBeforeStartDate || 0) + (summary.radifSkippedAfterEndDate || 0);
  const receivedNote =
    sanadList.length > 0 || radifList.length > 0
      ? ` [دریافتی: ${sanadList.length} سند، ${radifList.length} ردیف${skippedTotal > 0 ? ` | خارج از بازه تاریخ: ${skippedTotal} ردیف` : ''}]`
      : '';

  await logSamanAudit({
    installationId,
    branchId,
    periodId,
    action: 'ledger_batch_ingested',
    actorUsername: actorLabel,
    status: 'success',
    message: `انتقال جداول حسابداری سامان (${batchId}): کل ${summary.kolUpserted}، معین ${summary.moinUpserted}، تفصیلی ${summary.tafsiliUpserted}، پرسنل ${summary.personelUpserted}، سند ${summary.sanadUpserted}، ردیف ${summary.radifUpserted}.${receivedNote}`,
    details: summary as unknown as Record<string, unknown>,
  });

  return summary;
}

function emptyRefCategoryCounts(): Record<SamanRefCategory, number> {
  return {
    purchase: 0,
    sale: 0,
    sale_return: 0,
    purchase_return: 0,
    warehouse_in: 0,
    warehouse_out: 0,
    payroll: 0,
    general: 0,
  };
}

async function loadSamanRefRuleMap(
  ctx: Awaited<ReturnType<typeof getPrimaryAndBranchPools>>,
  branchId: string
): Promise<Map<string, SamanRefCategory>> {
  const map = new Map<string, SamanRefCategory>();
  const validSet = new Set<string>(SAMAN_REF_CATEGORIES);
  if (ctx.pg && ctx.branchPool) {
    const res = await ctx.branchPool.query(
      `SELECT pattern_key, doc_category FROM saman_ref_mappings WHERE branch_id = $1`,
      [branchId]
    );
    for (const r of res.rows) {
      const pk = String(r.pattern_key || '').trim();
      const cat = String(r.doc_category || '').trim();
      if (pk && validSet.has(cat)) {
        map.set(pk, cat as SamanRefCategory);
      }
    }
  } else {
    for (const r of localStore.refMappings) {
      if (r.branchId === branchId && validSet.has(r.docCategory)) {
        map.set(r.patternKey, r.docCategory);
      }
    }
  }
  return map;
}

function classifySanadRefFields(
  ref?: string | null,
  ref2?: string | null,
  ref3?: string | null,
  rulesMap?: Map<string, SamanRefCategory> | null
) {
  const r1 = classifySamanSanadRefWithRules(ref, rulesMap);
  if (r1.matchedBy === 'user_rule' || (r1.category !== 'general' && r1.rawRef)) {
    return { refInfo: r1, displayRef: ref || r1.rawRef || null };
  }
  if (ref2) {
    const r2 = classifySamanSanadRefWithRules(ref2, rulesMap);
    if (r2.matchedBy === 'user_rule' || r2.category !== 'general') {
      return { refInfo: r2, displayRef: ref ? `${ref} (${ref2})` : ref2 };
    }
  }
  if (ref3) {
    const r3 = classifySamanSanadRefWithRules(ref3, rulesMap);
    if (r3.matchedBy === 'user_rule' || r3.category !== 'general') {
      return { refInfo: r3, displayRef: ref ? `${ref} (${ref3})` : ref3 };
    }
  }
  return { refInfo: r1, displayRef: ref || ref2 || ref3 || null };
}

/**
 * Lists Saman accounting documents directly from raw `saman_raw_sanad` & `saman_raw_radif`
 * (default: permanent `temporary = 0` only; optional `includeTemporary`).
 * - «همه اسناد دائم» shows 100% of permanent documents regardless of `ref`.
 * - Classification across 8 categories uses user-configured `saman_ref_mappings` first, then built-in defaults,
 *   falling back to `general` («سند عمومی») when `ref` is empty or unmapped.
 */
export async function listSamanAccountingDocuments(params: {
  branchId: string;
  periodId?: string;
  includeAllPeriods?: boolean;
  includeTemporary?: boolean;
  activeFilter?: 'all' | 'active' | 'disabled';
  refCategory?: SamanRefCategory | 'all';
  balanceStatus?: 'all' | 'balanced' | 'error';
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  page?: number;
  pageSize?: number;
  limit?: number;
}): Promise<SamanLedgerDocumentsReportResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const requestedPeriodId = (params.periodId || '').trim();
  const effectivePeriodId =
    params.includeAllPeriods || requestedPeriodId.toLowerCase() === 'all' ? '' : requestedPeriodId;
  const includeTemporary = Boolean(params.includeTemporary);
  const activeFilter = params.activeFilter || 'all';
  const dateFrom = normalizeJalaliDateString(params.dateFrom);
  const dateTo = normalizeJalaliDateString(params.dateTo);
  const search = normalizeSamanText(params.search || '').toLowerCase();
  const rawPageSize = params.pageSize ?? params.limit ?? 100;
  const pageSize = Math.min(2000, Math.max(10, Math.floor(Number(rawPageSize) || 100)));
  const requestedPage = Math.max(1, Math.floor(Number(params.page) || 1));

  type SanadRec = {
    sanadCode: string;
    sanadNumber: string | null;
    temporaryRaw: string | null;
    isTemporary: boolean;
    ref: string | null;
    ref2: string | null;
    ref3: string | null;
  };
  type RadifRec = {
    sanadCode: string;
    radifSerial: string;
    rowOrder: number;
    radifId: string | null;
    goroohCode: string | null;
    kolCode: string | null;
    moinCode: string | null;
    sharh: string | null;
    qtyCount: number | null;
    unitRaw: string | null;
    rtypeRaw: string | null;
    sumRial: number;
    dateRaw: string | null;
    dateJalali: string | null;
  };

  const refRuleMap = await loadSamanRefRuleMap(ctx, ctx.resolvedBranchId);
  const disabledMap = await loadDisabledSamanSanadMap(ctx, ctx.resolvedBranchId, effectivePeriodId);
  let sanadRows: SanadRec[] = [];
  let radifRows: RadifRec[] = [];
  let rawSanadCountInPeriod = 0;
  let rawSanadCountInBranch = 0;
  let otherPeriodsCount = 0;
  let hintFa: string | null = null;

  if (ctx.pg && ctx.branchPool) {
    const [sRes, countRes] = await Promise.all([
      ctx.branchPool.query(
        `SELECT sanad_code, sanad_number, temporary_raw, is_temporary, ref, ref2, ref3
         FROM saman_raw_sanad
         WHERE branch_id = $1 AND ($2 = '' OR period_id = $2)`,
        [ctx.resolvedBranchId, effectivePeriodId]
      ),
      ctx.branchPool.query(
        `SELECT
           COUNT(*)::int AS branch_total,
           COUNT(*) FILTER (WHERE $2 = '' OR period_id = $2)::int AS period_total
         FROM saman_raw_sanad
         WHERE branch_id = $1`,
        [ctx.resolvedBranchId, effectivePeriodId]
      ),
    ]);
    rawSanadCountInBranch = Number(countRes.rows[0]?.branch_total || 0);
    rawSanadCountInPeriod = Number(countRes.rows[0]?.period_total || 0);
    otherPeriodsCount = Math.max(0, rawSanadCountInBranch - rawSanadCountInPeriod);

    sanadRows = sRes.rows.map((r: any) => ({
      sanadCode: String(r.sanad_code),
      sanadNumber: r.sanad_number ? String(r.sanad_number) : null,
      temporaryRaw: r.temporary_raw !== null && r.temporary_raw !== undefined ? String(r.temporary_raw) : null,
      isTemporary: Boolean(r.is_temporary),
      ref: r.ref ? String(r.ref) : null,
      ref2: r.ref2 ? String(r.ref2) : null,
      ref3: r.ref3 ? String(r.ref3) : null,
    }));

    if (sanadRows.length > 0) {
      const rRes = await ctx.branchPool.query(
        `SELECT sanad_code, radif_serial, row_order, radif_id, gorooh_code, kol_code, moin_code,
                sharh, qty_count, unit_raw, rtype_raw, sum_rial, date_raw, date_jalali
         FROM saman_raw_radif
         WHERE branch_id = $1 AND ($2 = '' OR period_id = $2)
         ORDER BY row_order ASC, radif_serial ASC`,
        [ctx.resolvedBranchId, effectivePeriodId]
      );
      radifRows = rRes.rows.map((r: any) => ({
        sanadCode: String(r.sanad_code),
        radifSerial: String(r.radif_serial),
        rowOrder: Number(r.row_order || 0),
        radifId: r.radif_id ? String(r.radif_id) : null,
        goroohCode: r.gorooh_code ? String(r.gorooh_code) : null,
        kolCode: r.kol_code ? String(r.kol_code) : null,
        moinCode: r.moin_code ? String(r.moin_code) : null,
        sharh: r.sharh ? String(r.sharh) : null,
        qtyCount: r.qty_count !== null && r.qty_count !== undefined ? Number(r.qty_count) : null,
        unitRaw: r.unit_raw ? String(r.unit_raw) : null,
        rtypeRaw: r.rtype_raw !== null && r.rtype_raw !== undefined ? String(r.rtype_raw) : null,
        sumRial: Number(r.sum_rial || 0),
        dateRaw: r.date_raw ? String(r.date_raw) : null,
        dateJalali: r.date_jalali ? String(r.date_jalali) : null,
      }));
    }
  } else {
    const branchSanads = localStore.rawSanad.filter((s) => s.branchId === ctx.resolvedBranchId);
    const periodSanads = branchSanads.filter((s) => !effectivePeriodId || s.periodId === effectivePeriodId);
    rawSanadCountInBranch = branchSanads.length;
    rawSanadCountInPeriod = periodSanads.length;
    otherPeriodsCount = Math.max(0, rawSanadCountInBranch - rawSanadCountInPeriod);

    sanadRows = periodSanads.map((s) => ({
      sanadCode: s.sanadCode,
      sanadNumber: s.sanadNumber,
      temporaryRaw: s.temporaryRaw,
      isTemporary: s.isTemporary,
      ref: s.ref,
      ref2: s.ref2,
      ref3: s.ref3,
    }));
    radifRows = localStore.rawRadif
      .filter((r) => r.branchId === ctx.resolvedBranchId && (!effectivePeriodId || r.periodId === effectivePeriodId))
      .sort((a, b) => a.rowOrder - b.rowOrder || a.radifSerial.localeCompare(b.radifSerial));
  }

  if (sanadRows.length === 0 && otherPeriodsCount > 0) {
    hintFa = `در دوره مالی انتخاب‌شده سندی یافت نشد، اما ${otherPeriodsCount.toLocaleString('fa-IR')} سند در سایر دوره‌های این شعبه موجود است. برای مشاهده، گزینه «همه دوره‌ها» را فعال کنید.`;
  } else if (sanadRows.length === 0) {
    hintFa =
      'هنوز سندی در جداول خام سامان (sanad/radif) همگام‌سازی نشده است. از تب «اتصال و کنترل سرویس» سرویس ویندوزی نسخه ۱.۴.۲ را همگام‌سازی کنید.';
  }

  const sanadByCode = new Map<string, SanadRec>();
  for (const s of sanadRows) {
    sanadByCode.set(s.sanadCode, s);
  }

  const radifBySanad = new Map<string, RadifRec[]>();
  for (const r of radifRows) {
    const arr = radifBySanad.get(r.sanadCode) || [];
    arr.push(r);
    radifBySanad.set(r.sanadCode, arr);
  }

  let temporaryHiddenCount = 0;
  const temporaryByCategory = emptyRefCategoryCounts();
  const sampleUnmappedRefsSet = new Set<string>();
  const allEligibleDocs: SamanLedgerDocumentSummary[] = [];

  for (const s of sanadByCode.values()) {
    const { refInfo, displayRef } = classifySanadRefFields(s.ref, s.ref2, s.ref3, refRuleMap);
    if (s.isTemporary && !includeTemporary) {
      temporaryHiddenCount++;
      temporaryByCategory[refInfo.category]++;
      continue;
    }
    const docRadifs = radifBySanad.get(s.sanadCode) || [];
    const firstDatedRow = docRadifs.find((r) => r.dateJalali) || docRadifs[0];
    const docDateJalali = firstDatedRow?.dateJalali || null;
    const docDateRaw = firstDatedRow?.dateRaw || null;

    if (dateFrom && docDateJalali) {
      const cmp = compareJalaliDates(docDateJalali, dateFrom);
      if (cmp !== null && cmp < 0) continue;
    }
    if (dateTo && docDateJalali) {
      const cmp = compareJalaliDates(docDateJalali, dateTo);
      if (cmp !== null && cmp > 0) continue;
    }

    if (refInfo.matchedBy === 'unmapped_default' && displayRef && sampleUnmappedRefsSet.size < 8) {
      sampleUnmappedRefsSet.add(displayRef);
    }

    const lineInputs: SamanLedgerLineInput[] = docRadifs.map((r) => ({
      radifSerial: r.radifSerial,
      rowOrder: r.rowOrder,
      radifId: r.radifId,
      accountTitle: '',
      goroohCode: r.goroohCode,
      kolCode: r.kolCode,
      moinCode: r.moinCode,
      tafsiliCode: null,
      sharh: r.sharh,
      qtyCount: r.qtyCount,
      unitRaw: r.unitRaw,
      rtypeRaw: r.rtypeRaw,
      sumRial: r.sumRial,
      dateRaw: r.dateRaw,
      dateJalali: r.dateJalali,
    }));

    const bal = computeSamanDocumentLinesWithRtype(lineInputs);

    const disabledInfo = disabledMap.get(s.sanadCode);
    allEligibleDocs.push({
      sanadCode: s.sanadCode,
      sanadNumber: s.sanadNumber,
      temporaryRaw: s.temporaryRaw,
      isTemporary: s.isTemporary,
      statusLabelFa: s.isTemporary ? 'موقت' : 'دائم',
      isDisabled: Boolean(disabledInfo),
      disabledReason: disabledInfo?.reason || null,
      disabledBy: disabledInfo?.disabledBy || null,
      disabledAt: disabledInfo?.disabledAt || null,
      docDateJalali,
      docDateRaw,
      refRaw: displayRef,
      refPatternKey: refInfo.patternKey,
      refCategory: refInfo.category,
      refCategoryLabelFa: refInfo.categoryLabelFa,
      refNumber: refInfo.refNumber,
      lineCount: bal.lines.length,
      totalDebitRial: bal.totalDebitRial,
      totalCreditRial: bal.totalCreditRial,
      diffRial: bal.diffRial,
      isBalanced: bal.isBalanced,
      balanceStatus: bal.balanceStatus,
      balanceLabelFa: bal.balanceLabelFa,
    });
  }

  const byCategory = emptyRefCategoryCounts();
  let balancedCount = 0;
  let unbalancedCount = 0;
  let disabledCount = 0;
  for (const d of allEligibleDocs) {
    if (d.isDisabled) {
      disabledCount++;
      continue;
    }
    byCategory[d.refCategory]++;
    if (d.isBalanced) balancedCount++;
    else unbalancedCount++;
  }

  if (!hintFa && byCategory.sale === 0 && temporaryByCategory.sale > 0) {
    hintFa = `تعداد ${temporaryByCategory.sale.toLocaleString('fa-IR')} سند فروش در سامان با وضعیت «موقت» ثبت شده و در حالت پیش‌فرض (فقط اسناد دائم) مخفی است. برای مشاهده آن‌ها گزینه «نمایش اسناد موقت» را فعال کنید.`;
  }

  const filtered = allEligibleDocs
    .filter((d) => {
      if (activeFilter === 'active' && d.isDisabled) return false;
      if (activeFilter === 'disabled' && !d.isDisabled) return false;
      if (params.refCategory && params.refCategory !== 'all' && d.refCategory !== params.refCategory) {
        return false;
      }
      if (params.balanceStatus && params.balanceStatus !== 'all' && d.balanceStatus !== params.balanceStatus) {
        return false;
      }
      if (search) {
        const hay = `${d.sanadCode} ${d.sanadNumber || ''} ${d.refRaw || ''} ${d.refCategoryLabelFa} ${d.docDateJalali || ''} ${d.disabledReason || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const da = normalizeJalaliDateKeyForSort(a.docDateJalali);
      const db = normalizeJalaliDateKeyForSort(b.docDateJalali);
      if (da !== db) return db.localeCompare(da);
      const na = Number(a.sanadCode);
      const nb = Number(b.sanadCode);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return nb - na;
      return b.sanadCode.localeCompare(a.sanadCode);
    });

  const totalsPool = activeFilter === 'disabled' ? filtered : filtered.filter((d) => !d.isDisabled);
  const totalDebitRial = totalsPool.reduce((acc, d) => acc + d.totalDebitRial, 0);
  const totalCreditRial = totalsPool.reduce((acc, d) => acc + d.totalCreditRial, 0);

  const diagnostics: SamanLedgerDocumentsDiagnostics = {
    sourceTable: 'saman_raw_sanad',
    rawSanadCountInPeriod,
    rawSanadCountInBranch,
    otherPeriodsCount,
    temporaryByCategory,
    sampleUnmappedRefs: Array.from(sampleUnmappedRefsSet),
    hintFa,
  };

  const totalFiltered = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const safePage = Math.min(requestedPage, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const pageDocs = filtered.slice(startIdx, startIdx + pageSize);

  return {
    branchId: ctx.resolvedBranchId,
    periodId: effectivePeriodId,
    documents: pageDocs,
    pagination: {
      page: safePage,
      pageSize,
      totalFiltered,
      totalPages,
    },
    counts: {
      totalPermanent: allEligibleDocs.length - disabledCount,
      temporaryHiddenCount,
      disabledCount,
      balancedCount,
      unbalancedCount,
      byCategory,
    },
    totals: {
      totalDebitRial,
      totalCreditRial,
    },
    diagnostics,
  };
}

async function loadDisabledSamanSanadMap(
  ctx: Awaited<ReturnType<typeof getPrimaryAndBranchPools>>,
  branchId: string,
  effectivePeriodId: string
): Promise<Map<string, { reason: string; disabledBy: string; disabledAt: string }>> {
  const map = new Map<string, { reason: string; disabledBy: string; disabledAt: string }>();
  if (ctx.pg && ctx.branchPool) {
    const res = await ctx.branchPool.query(
      `SELECT sanad_code, reason, disabled_by, disabled_at
       FROM saman_disabled_sanad
       WHERE branch_id = $1 AND ($2 = '' OR period_id = '' OR period_id = $2)`,
      [branchId, effectivePeriodId]
    );
    for (const r of res.rows) {
      map.set(String(r.sanad_code), {
        reason: String(r.reason || ''),
        disabledBy: String(r.disabled_by || ''),
        disabledAt: r.disabled_at instanceof Date ? r.disabled_at.toISOString() : String(r.disabled_at || ''),
      });
    }
  } else {
    for (const item of localStore.disabledSanads) {
      if (item.branchId !== branchId) continue;
      if (effectivePeriodId && item.periodId && item.periodId !== effectivePeriodId) continue;
      map.set(item.sanadCode, {
        reason: item.reason,
        disabledBy: item.disabledBy,
        disabledAt: item.disabledAt,
      });
    }
  }
  return map;
}

export async function setSamanAccountingDocumentDisabled(params: {
  branchId: string;
  periodId?: string;
  sanadCode: string;
  disabled: boolean;
  reason?: string;
  actorUsername: string;
}): Promise<{ sanadCode: string; isDisabled: boolean; disabledReason: string | null; disabledBy: string | null; disabledAt: string | null }> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const sanadCode = normalizeSamanIdKey(params.sanadCode, 64);
  if (!sanadCode) {
    throw new Error('شماره سند الزامی است.');
  }
  const periodId = String(params.periodId || '').trim();
  const reason = String(params.reason || '').trim().slice(0, 300);
  const actor = String(params.actorUsername || 'system').trim();
  const nowIso = new Date().toISOString();

  if (ctx.pg && ctx.branchPool) {
    if (params.disabled) {
      await ctx.branchPool.query(
        `INSERT INTO saman_disabled_sanad (branch_id, period_id, sanad_code, reason, disabled_by, disabled_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (branch_id, period_id, sanad_code) DO UPDATE SET
           reason = EXCLUDED.reason,
           disabled_by = EXCLUDED.disabled_by,
           disabled_at = NOW()`,
        [ctx.resolvedBranchId, periodId, sanadCode, reason, actor]
      );
    } else {
      await ctx.branchPool.query(
        `DELETE FROM saman_disabled_sanad
         WHERE branch_id = $1 AND sanad_code = $2 AND ($3 = '' OR period_id = '' OR period_id = $3)`,
        [ctx.resolvedBranchId, sanadCode, periodId]
      );
    }
  } else {
    localStore.disabledSanads = localStore.disabledSanads.filter(
      (x) =>
        !(
          x.branchId === ctx.resolvedBranchId &&
          x.sanadCode === sanadCode &&
          (!periodId || !x.periodId || x.periodId === periodId)
        )
    );
    if (params.disabled) {
      localStore.disabledSanads.push({
        branchId: ctx.resolvedBranchId,
        periodId,
        sanadCode,
        reason,
        disabledBy: actor,
        disabledAt: nowIso,
      });
    }
  }

  return {
    sanadCode,
    isDisabled: params.disabled,
    disabledReason: params.disabled ? reason || null : null,
    disabledBy: params.disabled ? actor : null,
    disabledAt: params.disabled ? nowIso : null,
  };
}

/**
 * Returns full details of a single Saman accounting document (header + ordered `radif` rows)
 * with account titles resolved from `tafsili` (`tafsili.id = radif.id`), raw `radif.unit`,
 * and exact debit/credit per confirmed `Rtype` rule.
 */
export async function getSamanAccountingDocumentDetail(params: {
  branchId: string;
  periodId?: string;
  includeAllPeriods?: boolean;
  sanadCode: string;
}): Promise<SamanLedgerDocumentDetail | null> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const requestedPeriodId = (params.periodId || '').trim();
  const periodId =
    params.includeAllPeriods || requestedPeriodId.toLowerCase() === 'all' ? '' : requestedPeriodId;
  const sanadCode = normalizeSamanIdKey(params.sanadCode, 64);
  if (!sanadCode) return null;

  let sanad: {
    sanadCode: string;
    sanadNumber: string | null;
    temporaryRaw: string | null;
    isTemporary: boolean;
    ref: string | null;
    ref2: string | null;
    ref3: string | null;
    flags: string | null;
  } | null = null;

  let radifRows: Array<{
    radifSerial: string;
    rowOrder: number;
    radifId: string | null;
    goroohCode: string | null;
    kolCode: string | null;
    moinCode: string | null;
    sharh: string | null;
    qtyCount: number | null;
    unitRaw: string | null;
    rtypeRaw: string | null;
    sumRial: number;
    dateRaw: string | null;
    dateJalali: string | null;
  }> = [];

  const tafsiliById = new Map<string, { title: string; code: string | null }>();
  const tafsiliByCode = new Map<string, { title: string; code: string | null }>();
  const moinTitleMap = new Map<string, string>();
  const kolTitleMap = new Map<string, string>();

  if (ctx.pg && ctx.branchPool) {
    const sRes = await ctx.branchPool.query(
      `SELECT sanad_code, sanad_number, temporary_raw, is_temporary, ref, ref2, ref3, flags
       FROM saman_raw_sanad
       WHERE branch_id = $1 AND ($2 = '' OR period_id = $2) AND sanad_code = $3
       LIMIT 1`,
      [ctx.resolvedBranchId, periodId, sanadCode]
    );
    if (sRes.rows.length === 0) return null;
    const sr = sRes.rows[0];
    sanad = {
      sanadCode: String(sr.sanad_code),
      sanadNumber: sr.sanad_number ? String(sr.sanad_number) : null,
      temporaryRaw: sr.temporary_raw !== null && sr.temporary_raw !== undefined ? String(sr.temporary_raw) : null,
      isTemporary: Boolean(sr.is_temporary),
      ref: sr.ref ? String(sr.ref) : null,
      ref2: sr.ref2 ? String(sr.ref2) : null,
      ref3: sr.ref3 ? String(sr.ref3) : null,
      flags: sr.flags ? String(sr.flags) : null,
    };

    const rRes = await ctx.branchPool.query(
      `SELECT radif_serial, row_order, radif_id, gorooh_code, kol_code, moin_code,
              sharh, qty_count, unit_raw, rtype_raw, sum_rial, date_raw, date_jalali
       FROM saman_raw_radif
       WHERE branch_id = $1 AND ($2 = '' OR period_id = $2) AND sanad_code = $3
       ORDER BY row_order ASC, radif_serial ASC`,
      [ctx.resolvedBranchId, periodId, sanadCode]
    );
    radifRows = rRes.rows.map((r: any) => ({
      radifSerial: String(r.radif_serial),
      rowOrder: Number(r.row_order || 0),
      radifId: r.radif_id ? String(r.radif_id) : null,
      goroohCode: r.gorooh_code ? String(r.gorooh_code) : null,
      kolCode: r.kol_code ? String(r.kol_code) : null,
      moinCode: r.moin_code ? String(r.moin_code) : null,
      sharh: r.sharh ? String(r.sharh) : null,
      qtyCount: r.qty_count !== null && r.qty_count !== undefined ? Number(r.qty_count) : null,
      unitRaw: r.unit_raw ? String(r.unit_raw) : null,
      rtypeRaw: r.rtype_raw !== null && r.rtype_raw !== undefined ? String(r.rtype_raw) : null,
      sumRial: Number(r.sum_rial || 0),
      dateRaw: r.date_raw ? String(r.date_raw) : null,
      dateJalali: r.date_jalali ? String(r.date_jalali) : null,
    }));

    const tRes = await ctx.branchPool.query(
      `SELECT tafsili_id, tafsili_code, title FROM saman_raw_tafsili WHERE branch_id = $1`,
      [ctx.resolvedBranchId]
    );
    for (const tr of tRes.rows) {
      const info = { title: String(tr.title || ''), code: tr.tafsili_code ? String(tr.tafsili_code) : null };
      tafsiliById.set(String(tr.tafsili_id), info);
      if (info.code) tafsiliByCode.set(info.code, info);
    }

    const mRes = await ctx.branchPool.query(
      `SELECT kol_code, moin_code, title FROM saman_raw_moin WHERE branch_id = $1`,
      [ctx.resolvedBranchId]
    );
    for (const mr of mRes.rows) {
      moinTitleMap.set(`${mr.kol_code}:${mr.moin_code}`, String(mr.title || ''));
    }

    const kRes = await ctx.branchPool.query(
      `SELECT kol_code, title FROM saman_raw_kol WHERE branch_id = $1`,
      [ctx.resolvedBranchId]
    );
    for (const kr of kRes.rows) {
      kolTitleMap.set(String(kr.kol_code), String(kr.title || ''));
    }
  } else {
    const foundS = localStore.rawSanad.find(
      (s) => s.branchId === ctx.resolvedBranchId && (!periodId || s.periodId === periodId) && s.sanadCode === sanadCode
    );
    if (!foundS) return null;
    sanad = foundS;
    radifRows = localStore.rawRadif
      .filter(
        (r) => r.branchId === ctx.resolvedBranchId && (!periodId || r.periodId === periodId) && r.sanadCode === sanadCode
      )
      .sort((a, b) => a.rowOrder - b.rowOrder || a.radifSerial.localeCompare(b.radifSerial));

    for (const tr of localStore.rawTafsili.filter((x) => x.branchId === ctx.resolvedBranchId)) {
      const info = { title: tr.title, code: tr.tafsiliCode };
      tafsiliById.set(tr.tafsiliId, info);
      if (tr.tafsiliCode) tafsiliByCode.set(tr.tafsiliCode, info);
    }
    for (const mr of localStore.rawMoin.filter((x) => x.branchId === ctx.resolvedBranchId)) {
      moinTitleMap.set(`${mr.kolCode}:${mr.moinCode}`, mr.title);
    }
    for (const kr of localStore.rawKol.filter((x) => x.branchId === ctx.resolvedBranchId)) {
      kolTitleMap.set(kr.kolCode, kr.title);
    }
  }

  const lineInputs: SamanLedgerLineInput[] = radifRows.map((r) => {
    const tafInfo = r.radifId ? tafsiliById.get(r.radifId) || tafsiliByCode.get(r.radifId) : undefined;
    const moinFallback = r.kolCode && r.moinCode ? moinTitleMap.get(`${r.kolCode}:${r.moinCode}`) : undefined;
    const kolFallback = r.kolCode ? kolTitleMap.get(r.kolCode) : undefined;
    const accountTitle = tafInfo?.title || moinFallback || kolFallback || (r.radifId ? `حساب ${r.radifId}` : '—');
    return {
      radifSerial: r.radifSerial,
      rowOrder: r.rowOrder,
      radifId: r.radifId,
      accountTitle,
      goroohCode: r.goroohCode,
      kolCode: r.kolCode,
      moinCode: r.moinCode,
      tafsiliCode: tafInfo?.code || null,
      sharh: r.sharh,
      qtyCount: r.qtyCount,
      unitRaw: r.unitRaw,
      rtypeRaw: r.rtypeRaw,
      sumRial: r.sumRial,
      dateRaw: r.dateRaw,
      dateJalali: r.dateJalali,
    };
  });

  const bal = computeSamanDocumentLinesWithRtype(lineInputs);
  const firstRow = radifRows.find((r) => r.dateJalali) || radifRows[0];
  const refRuleMap = await loadSamanRefRuleMap(ctx, ctx.resolvedBranchId);
  const disabledMap = await loadDisabledSamanSanadMap(ctx, ctx.resolvedBranchId, periodId);
  const disabledInfo = disabledMap.get(sanad.sanadCode);
  const { refInfo, displayRef } = classifySanadRefFields(sanad.ref, sanad.ref2, sanad.ref3, refRuleMap);

  return {
    sanadCode: sanad.sanadCode,
    sanadNumber: sanad.sanadNumber,
    temporaryRaw: sanad.temporaryRaw,
    isTemporary: sanad.isTemporary,
    statusLabelFa: sanad.isTemporary ? 'موقت' : 'دائم',
    isDisabled: Boolean(disabledInfo),
    disabledReason: disabledInfo?.reason || null,
    disabledBy: disabledInfo?.disabledBy || null,
    disabledAt: disabledInfo?.disabledAt || null,
    docDateJalali: firstRow?.dateJalali || null,
    docDateRaw: firstRow?.dateRaw || null,
    refRaw: displayRef,
    refPatternKey: refInfo.patternKey,
    refCategory: refInfo.category,
    refCategoryLabelFa: refInfo.categoryLabelFa,
    refNumber: refInfo.refNumber,
    ref2: sanad.ref2,
    ref3: sanad.ref3,
    flags: sanad.flags,
    lineCount: bal.lines.length,
    totalDebitRial: bal.totalDebitRial,
    totalCreditRial: bal.totalCreditRial,
    diffRial: bal.diffRial,
    isBalanced: bal.isBalanced,
    balanceStatus: bal.balanceStatus,
    balanceLabelFa: bal.balanceLabelFa,
    lines: bal.lines,
  };
}

/**
 * Builds the 3-level Saman Chart of Accounts hierarchy (`kol` -> `moin` -> `tafsili`).
 * Strictly displays accounts with a non-empty `tafsiliCode`. Enriches missing kol/moin from `saman_raw_radif`
 * and falls back read-only to `saman_staging_records` when raw reference tables have not been synced yet.
 */
export async function getSamanAccountTreeReport(params: {
  branchId: string;
}): Promise<SamanAccountTreeReportResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const kolMap = new Map<string, { kolCode: string; title: string; goroohCode: string | null }>();
  const moinMap = new Map<string, { kolCode: string; moinCode: string; title: string; goroohCode: string | null }>();
  const tafsiliMap = new Map<
    string,
    {
      tafsiliId: string;
      tafsiliCode: string | null;
      title: string;
      kolCode: string | null;
      moinCode: string | null;
      goroohCode: string | null;
    }
  >();

  let rawKolCount = 0;
  let rawMoinCount = 0;
  let rawTafsiliTotal = 0;
  let rawTafsiliWithCode = 0;
  let rawTafsiliMissingCode = 0;
  const sourceTable: 'saman_raw_tafsili' = 'saman_raw_tafsili';
  let hintFa: string | null = null;

  const extractFieldFromRawPayload = (rawPayload: unknown, keys: string[]): string | null => {
    if (!rawPayload || typeof rawPayload !== 'object') return null;
    const obj = rawPayload as Record<string, unknown>;
    const nested = obj.raw && typeof obj.raw === 'object' ? (obj.raw as Record<string, unknown>) : obj;
    const v = pickRawField(nested, ...keys) ?? pickRawField(obj, ...keys);
    const clean = normalizeSamanIdKey(v, 64);
    return clean || null;
  };

  if (ctx.pg && ctx.branchPool) {
    const [kRes, mRes, tRes] = await Promise.all([
      ctx.branchPool.query(`SELECT kol_code, gorooh_code, title FROM saman_raw_kol WHERE branch_id = $1`, [
        ctx.resolvedBranchId,
      ]),
      ctx.branchPool.query(`SELECT kol_code, moin_code, gorooh_code, title FROM saman_raw_moin WHERE branch_id = $1`, [
        ctx.resolvedBranchId,
      ]),
      ctx.branchPool.query(
        `SELECT tafsili_id, tafsili_code, title, kol_code, moin_code, gorooh_code, raw_payload FROM saman_raw_tafsili WHERE branch_id = $1`,
        [ctx.resolvedBranchId]
      ),
    ]);
    rawKolCount = kRes.rows.length;
    rawMoinCount = mRes.rows.length;
    rawTafsiliTotal = tRes.rows.length;

    for (const r of kRes.rows) {
      kolMap.set(String(r.kol_code), {
        kolCode: String(r.kol_code),
        title: String(r.title || ''),
        goroohCode: r.gorooh_code ? String(r.gorooh_code) : null,
      });
    }
    for (const r of mRes.rows) {
      moinMap.set(`${r.kol_code}:${r.moin_code}`, {
        kolCode: String(r.kol_code),
        moinCode: String(r.moin_code),
        title: String(r.title || ''),
        goroohCode: r.gorooh_code ? String(r.gorooh_code) : null,
      });
    }
    for (const r of tRes.rows) {
      const code =
        (r.tafsili_code ? String(r.tafsili_code).trim() : '') ||
        extractFieldFromRawPayload(r.raw_payload, ['code', 'Code', 'TafsiliCode', 'CodeTafsili', 'Tafsili', 'TCode', 'C_Tafsili']) ||
        null;
      const kolCode =
        (r.kol_code ? String(r.kol_code).trim() : '') ||
        extractFieldFromRawPayload(r.raw_payload, ['Kol', 'kol', 'KolCode', 'KolId', 'C_Kol']) ||
        null;
      const moinCode =
        (r.moin_code ? String(r.moin_code).trim() : '') ||
        extractFieldFromRawPayload(r.raw_payload, ['Moin', 'moin', 'MoinCode', 'MoinId', 'C_Moin']) ||
        null;
      const goroohCode =
        (r.gorooh_code ? String(r.gorooh_code).trim() : '') ||
        extractFieldFromRawPayload(r.raw_payload, ['Gorooh', 'gorooh', 'GoroohCode', 'GoroohId', 'Group']) ||
        null;
      if (code) rawTafsiliWithCode++;
      else rawTafsiliMissingCode++;
      tafsiliMap.set(String(r.tafsili_id), {
        tafsiliId: String(r.tafsili_id),
        tafsiliCode: code,
        title: String(r.title || ''),
        kolCode,
        moinCode,
        goroohCode,
      });
    }

    const needsHierarchy = Array.from(tafsiliMap.values()).some(
      (t) => (t.tafsiliCode || t.tafsiliId) && (!t.kolCode || !t.moinCode)
    );
    if (needsHierarchy) {
      const rHier = await ctx.branchPool.query(
        `SELECT DISTINCT ON (radif_id) radif_id, kol_code, moin_code, gorooh_code
         FROM saman_raw_radif
         WHERE branch_id = $1 AND radif_id IS NOT NULL AND (kol_code IS NOT NULL OR moin_code IS NOT NULL)
         ORDER BY radif_id, id DESC`,
        [ctx.resolvedBranchId]
      );
      for (const rr of rHier.rows) {
        const t = tafsiliMap.get(String(rr.radif_id));
        if (t) {
          if (!t.kolCode && rr.kol_code) t.kolCode = String(rr.kol_code);
          if (!t.moinCode && rr.moin_code) t.moinCode = String(rr.moin_code);
          if (!t.goroohCode && rr.gorooh_code) t.goroohCode = String(rr.gorooh_code);
        }
      }
    }

    if (rawTafsiliTotal === 0) {
      hintFa =
        'هنوز هیچ ردیفی از جداول kol، moin و tafsili از سرویس ویندوزی سامان به سرور ارسال نشده است. لطفاً سرویس ویندوزی سامان را به نسخه ۱.۴.۱ بروزرسانی کرده و یک نوبت همگام‌سازی اجرا کنید.';
    }
  } else {
    const rKols = localStore.rawKol.filter((x) => x.branchId === ctx.resolvedBranchId);
    const rMoins = localStore.rawMoin.filter((x) => x.branchId === ctx.resolvedBranchId);
    const rTafs = localStore.rawTafsili.filter((x) => x.branchId === ctx.resolvedBranchId);
    rawKolCount = rKols.length;
    rawMoinCount = rMoins.length;
    rawTafsiliTotal = rTafs.length;

    for (const r of rKols) {
      kolMap.set(r.kolCode, { kolCode: r.kolCode, title: r.title, goroohCode: r.goroohCode });
    }
    for (const r of rMoins) {
      moinMap.set(`${r.kolCode}:${r.moinCode}`, {
        kolCode: r.kolCode,
        moinCode: r.moinCode,
        title: r.title,
        goroohCode: r.goroohCode,
      });
    }
    for (const r of rTafs) {
      if (r.tafsiliCode && r.tafsiliCode.trim()) rawTafsiliWithCode++;
      else rawTafsiliMissingCode++;
      tafsiliMap.set(r.tafsiliId, {
        tafsiliId: r.tafsiliId,
        tafsiliCode: r.tafsiliCode,
        title: r.title,
        kolCode: r.kolCode,
        moinCode: r.moinCode,
        goroohCode: r.goroohCode,
      });
    }
    for (const rr of localStore.rawRadif.filter((x) => x.branchId === ctx.resolvedBranchId && x.radifId)) {
      const t = tafsiliMap.get(String(rr.radifId));
      if (t) {
        if (!t.kolCode && rr.kolCode) t.kolCode = rr.kolCode;
        if (!t.moinCode && rr.moinCode) t.moinCode = rr.moinCode;
        if (!t.goroohCode && rr.goroohCode) t.goroohCode = rr.goroohCode;
      }
    }
    if (rawTafsiliTotal === 0) {
      hintFa =
        'هنوز هیچ ردیفی از جداول kol، moin و tafsili از سرویس ویندوزی سامان همگام‌سازی نشده است.';
    }
  }

  const tree = buildSamanAccountTree({
    kols: Array.from(kolMap.values()),
    moins: Array.from(moinMap.values()),
    tafsilis: Array.from(tafsiliMap.values()),
  });

  return {
    branchId: ctx.resolvedBranchId,
    kols: tree.kols,
    counts: tree.counts,
    diagnostics: {
      sourceTable,
      rawKolCount,
      rawMoinCount,
      rawTafsiliTotal,
      rawTafsiliWithCode,
      rawTafsiliMissingCode,
      hintFa,
    },
  };
}

function sanitizePersonelRawPayload(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const inner = obj.raw && typeof obj.raw === 'object' && !Array.isArray(obj.raw)
    ? (obj.raw as Record<string, unknown>)
    : obj;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(inner)) {
    if (/(pass|pwd|secret|token|pin|hash|salt)/i.test(k)) continue;
    if (k === 'raw') continue;
    clean[k] = v;
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

/**
 * Lists transferred Saman personnel (`personel` table) for the dedicated Saman Personnel Report.
 */
export async function listSamanPersonelReport(params: {
  branchId: string;
  search?: string;
  statusFilter?: 'all' | 'active' | 'inactive';
}): Promise<SamanPersonelReportResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const search = normalizeSamanText(params.search || '').toLowerCase();
  const statusFilter = params.statusFilter || 'all';

  const recMap = new Map<string, SamanPersonelRecord>();
  if (ctx.pg && ctx.branchPool) {
    const { rows } = await ctx.branchPool.query(
      `SELECT personel_id, personel_code, full_name, national_code, mobile, position_title, department, is_active, raw_payload, synced_at
       FROM saman_raw_personel
       WHERE branch_id = $1
       ORDER BY COALESCE(personel_code, personel_id) ASC`,
      [ctx.resolvedBranchId]
    );
    for (const r of rows) {
      recMap.set(String(r.personel_id), {
        personelId: String(r.personel_id),
        personelCode: r.personel_code ? String(r.personel_code) : null,
        fullName: String(r.full_name || ''),
        nationalCode: r.national_code ? String(r.national_code) : null,
        mobile: r.mobile ? String(r.mobile) : null,
        positionTitle: r.position_title ? String(r.position_title) : null,
        department: r.department ? String(r.department) : null,
        isActive: r.is_active === null || r.is_active === undefined ? null : Boolean(r.is_active),
        syncedAt: r.synced_at ? new Date(r.synced_at).toISOString() : new Date().toISOString(),
        rawPayload: sanitizePersonelRawPayload(r.raw_payload),
      });
    }
  } else {
    for (const r of localStore.rawPersonel.filter((x) => x.branchId === ctx.resolvedBranchId)) {
      recMap.set(r.personelId, {
        personelId: r.personelId,
        personelCode: r.personelCode,
        fullName: r.fullName,
        nationalCode: r.nationalCode,
        mobile: r.mobile,
        positionTitle: r.positionTitle,
        department: r.department,
        isActive: r.isActive,
        syncedAt: r.syncedAt,
        rawPayload: sanitizePersonelRawPayload(r.rawPayload),
      });
    }
  }

  const all = Array.from(recMap.values()).sort((a, b) =>
    (a.personelCode || a.personelId).localeCompare(b.personelCode || b.personelId, 'fa')
  );
  const active = all.filter((x) => x.isActive !== false).length;
  const inactive = all.filter((x) => x.isActive === false).length;

  const filtered = all.filter((r) => {
    if (statusFilter === 'active' && r.isActive === false) return false;
    if (statusFilter === 'inactive' && r.isActive !== false) return false;
    if (search) {
      const hay = `${r.personelId} ${r.personelCode || ''} ${r.fullName} ${r.nationalCode || ''} ${r.mobile || ''} ${r.positionTitle || ''} ${r.department || ''}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  return {
    branchId: ctx.resolvedBranchId,
    records: filtered,
    counts: {
      total: all.length,
      active,
      inactive,
    },
  };
}

// ============================================================================
// Saman Kol -> ERP Group Mapping & Explicit User-Confirmed Transfer to ERP CoA
// (Strictly isolated from Sepidar; never mutates saman_raw_* tables)
// ============================================================================

export async function listSamanKolGroupMappings(branchId: string): Promise<SamanKolGroupMapping[]> {
  const ctx = await getPrimaryAndBranchPools(branchId);
  if (ctx.pg && ctx.branchPool) {
    const { rows } = await ctx.branchPool.query(
      `SELECT id, branch_id, saman_kol_code, saman_kol_title, erp_group_account_id,
              erp_group_code, erp_group_title, status, transferred_at, transferred_by,
              created_by, updated_at
       FROM saman_kol_group_mappings
       WHERE branch_id = $1
       ORDER BY saman_kol_code ASC`,
      [ctx.resolvedBranchId]
    );
    return rows.map((r: any) => ({
      id: String(r.id),
      branchId: String(r.branch_id),
      samanKolCode: String(r.saman_kol_code),
      samanKolTitle: r.saman_kol_title ? String(r.saman_kol_title) : null,
      erpGroupAccountId: String(r.erp_group_account_id),
      erpGroupCode: r.erp_group_code ? String(r.erp_group_code) : null,
      erpGroupTitle: r.erp_group_title ? String(r.erp_group_title) : null,
      transferStatus: r.status === 'transferred' ? 'transferred' : 'mapped',
      transferredAt: r.transferred_at ? new Date(r.transferred_at).toISOString() : null,
      transferredBy: r.transferred_by ? String(r.transferred_by) : null,
      notes: null,
      updatedBy: r.created_by ? String(r.created_by) : null,
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
    }));
  }
  return localStore.kolGroupMappings
    .filter((m) => m.branchId === ctx.resolvedBranchId)
    .sort((a, b) => a.samanKolCode.localeCompare(b.samanKolCode, 'fa'));
}

export async function saveSamanKolGroupMapping(
  branchId: string,
  payload: {
    samanKolCode: string;
    samanKolTitle?: string | null;
    erpGroupAccountId: string;
    notes?: string | null;
  },
  actor: AuthUserLike
): Promise<SamanKolGroupMapping> {
  const ctx = await getPrimaryAndBranchPools(branchId);
  const samanKolCode = normalizeSamanAccountingCode(payload.samanKolCode) || String(payload.samanKolCode || '').trim();
  if (!samanKolCode) {
    throw new Error('کد کل سامان الزامی است.');
  }
  const erpGroupAccountId = String(payload.erpGroupAccountId || '').trim();
  if (!erpGroupAccountId) {
    throw new Error('انتخاب گروه حساب در کدینگ ERP الزامی است.');
  }

  const erpAccounts = await listAccounts(ctx.resolvedBranchId);
  const groupAcc = erpAccounts.find((a) => a.id === erpGroupAccountId);
  if (!groupAcc || groupAcc.level !== 1) {
    throw new Error('حساب انتخاب‌شده در کدینگ ERP باید از سطح «گروه» (سطح ۱) باشد.');
  }

  const samanKolTitle = (payload.samanKolTitle || '').trim() || `کل ${samanKolCode}`;
  const actorLabel = actor.fullName || actor.username || 'admin';
  const nowIso = new Date().toISOString();
  const id = `skm_${ctx.resolvedBranchId}_${samanKolCode}`;

  if (ctx.pg && ctx.branchPool) {
    const { rows } = await ctx.branchPool.query(
      `INSERT INTO saman_kol_group_mappings (
         id, branch_id, installation_id, saman_kol_code, saman_kol_title,
         erp_group_account_id, erp_group_code, erp_group_title, status, created_by, updated_at
       )
       VALUES ($1, $2, 'default', $3, $4, $5, $6, $7, 'mapped', $8, NOW())
       ON CONFLICT (branch_id, saman_kol_code) DO UPDATE SET
         saman_kol_title = EXCLUDED.saman_kol_title,
         erp_group_account_id = EXCLUDED.erp_group_account_id,
         erp_group_code = EXCLUDED.erp_group_code,
         erp_group_title = EXCLUDED.erp_group_title,
         status = CASE
           WHEN saman_kol_group_mappings.erp_group_account_id = EXCLUDED.erp_group_account_id
           THEN saman_kol_group_mappings.status
           ELSE 'mapped'
         END,
         updated_at = NOW()
       RETURNING id, branch_id, saman_kol_code, saman_kol_title, erp_group_account_id,
                 erp_group_code, erp_group_title, status, transferred_at, transferred_by,
                 created_by, updated_at`,
      [id, ctx.resolvedBranchId, samanKolCode, samanKolTitle, groupAcc.id, groupAcc.code, groupAcc.title, actorLabel]
    );
    const r = rows[0];
    return {
      id: String(r.id),
      branchId: String(r.branch_id),
      samanKolCode: String(r.saman_kol_code),
      samanKolTitle: r.saman_kol_title ? String(r.saman_kol_title) : null,
      erpGroupAccountId: String(r.erp_group_account_id),
      erpGroupCode: r.erp_group_code ? String(r.erp_group_code) : null,
      erpGroupTitle: r.erp_group_title ? String(r.erp_group_title) : null,
      transferStatus: r.status === 'transferred' ? 'transferred' : 'mapped',
      transferredAt: r.transferred_at ? new Date(r.transferred_at).toISOString() : null,
      transferredBy: r.transferred_by ? String(r.transferred_by) : null,
      notes: payload.notes ? String(payload.notes).trim() : null,
      updatedBy: r.created_by ? String(r.created_by) : actorLabel,
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : nowIso,
    };
  }

  const existingIdx = localStore.kolGroupMappings.findIndex(
    (m) => m.branchId === ctx.resolvedBranchId && m.samanKolCode === samanKolCode
  );
  const prev = existingIdx >= 0 ? localStore.kolGroupMappings[existingIdx] : null;
  const sameGroup = prev && prev.erpGroupAccountId === groupAcc.id;
  const rec: SamanKolGroupMapping = {
    id: prev?.id || id,
    branchId: ctx.resolvedBranchId,
    samanKolCode,
    samanKolTitle,
    erpGroupAccountId: groupAcc.id,
    erpGroupCode: groupAcc.code,
    erpGroupTitle: groupAcc.title,
    transferStatus: sameGroup ? prev.transferStatus : 'mapped',
    transferredAt: sameGroup ? prev.transferredAt : null,
    transferredBy: sameGroup ? prev.transferredBy : null,
    notes: payload.notes ? String(payload.notes).trim() : null,
    updatedBy: actorLabel,
    updatedAt: nowIso,
  };
  if (existingIdx >= 0) localStore.kolGroupMappings[existingIdx] = rec;
  else localStore.kolGroupMappings.push(rec);
  return rec;
}

/**
 * Preview or execute explicit user-confirmed transfer of a mapped Saman Kol
 * (only accounts with valid tafsili code) into ERP CoA under the mapped ERP Group.
 */
export async function previewOrTransferSamanKolToErpCoa(
  branchId: string,
  payload: {
    samanKolCode: string;
    dryRun?: boolean;
    confirm?: boolean;
  },
  actor: AuthUserLike
): Promise<{ preview: SamanKolTransferPreview; transferred: boolean }> {
  const ctx = await getPrimaryAndBranchPools(branchId);
  const samanKolCode = normalizeSamanAccountingCode(payload.samanKolCode) || String(payload.samanKolCode || '').trim();
  if (!samanKolCode) {
    throw new Error('کد کل سامان الزامی است.');
  }

  const mappings = await listSamanKolGroupMappings(ctx.resolvedBranchId);
  const mapping = mappings.find((m) => m.samanKolCode === samanKolCode);
  if (!mapping) {
    throw new Error('ابتدا برای این کل سامان یک گروه حساب ERP انتخاب و ذخیره کنید.');
  }

  const [tree, erpAccounts, erpSubledgers] = await Promise.all([
    getSamanAccountTreeReport({ branchId: ctx.resolvedBranchId }),
    listAccounts(ctx.resolvedBranchId),
    listSubledgers(ctx.resolvedBranchId),
  ]);

  const groupAcc = erpAccounts.find((a) => a.id === mapping.erpGroupAccountId && a.level === 1);
  if (!groupAcc) {
    throw new Error('گروه حساب ERP انتخاب‌شده دیگر در کدینگ یافت نشد.');
  }

  const kolNode = tree.kols.find((k) => k.kolCode === samanKolCode);
  if (!kolNode || kolNode.moins.length === 0) {
    throw new Error('برای این کل سامان هیچ حساب معین/تفصیلی دارای کد تفصیلی یافت نشد.');
  }

  const accByCode = new Map(erpAccounts.map((a) => [a.code, a]));
  const subByCode = new Map(erpSubledgers.map((s) => [s.code, s]));

  // Construct deterministic, collision-safe ERP account codes under the mapped ERP group
  const erpKolCode = `${groupAcc.code}-${kolNode.kolCode}`;
  const kolExists = accByCode.has(erpKolCode);

  const moinItems = kolNode.moins.map((m) => {
    const erpMoinCode = `${erpKolCode}-${m.moinCode}`;
    return {
      code: erpMoinCode,
      title: m.title,
      moinCode: m.moinCode,
      tafsiliCount: m.tafsilis.length,
      exists: accByCode.has(erpMoinCode),
      tafsilis: m.tafsilis,
    };
  });

  const tafsiliItems: Array<{ code: string; title: string; tafsiliId: string; moinCode: string; moinCodes: string[]; exists: boolean }> = [];
  const tafsiliItemBySubCode = new Map<string, { code: string; title: string; tafsiliId: string; moinCode: string; moinCodes: string[]; exists: boolean }>();
  const tafsiliMoinLinks: Array<{
    erpMoinCode: string;
    moinCode: string;
    erpSubCode: string;
    cleanTafsiliCode: string;
    tafsiliId: string;
    title: string;
  }> = [];
  const seenMoinTafsiliPairs = new Set<string>();

  for (const m of moinItems) {
    for (const t of m.tafsilis) {
      const cleanCode = (t.tafsiliCode || t.tafsiliId || '').trim();
      if (!cleanCode) continue;
      const erpSubCode = `SMN-${cleanCode}`;
      const pairKey = `${m.code}::${erpSubCode}`;
      if (!seenMoinTafsiliPairs.has(pairKey)) {
        seenMoinTafsiliPairs.add(pairKey);
        tafsiliMoinLinks.push({
          erpMoinCode: m.code,
          moinCode: m.moinCode,
          erpSubCode,
          cleanTafsiliCode: cleanCode,
          tafsiliId: t.tafsiliId,
          title: t.title,
        });
      }
      const existingItem = tafsiliItemBySubCode.get(erpSubCode);
      if (existingItem) {
        if (!existingItem.moinCodes.includes(m.moinCode)) {
          existingItem.moinCodes.push(m.moinCode);
        }
        continue;
      }
      const item = {
        code: erpSubCode,
        title: t.title,
        tafsiliId: t.tafsiliId,
        moinCode: m.moinCode,
        moinCodes: [m.moinCode],
        exists: subByCode.has(erpSubCode),
      };
      tafsiliItemBySubCode.set(erpSubCode, item);
      tafsiliItems.push(item);
    }
  }

  const newAccounts = (kolExists ? 0 : 1) + moinItems.filter((m) => !m.exists).length;
  const existingAccounts = (kolExists ? 1 : 0) + moinItems.filter((m) => m.exists).length;
  const newSubledgers = tafsiliItems.filter((t) => !t.exists).length;
  const existingSubledgers = tafsiliItems.filter((t) => t.exists).length;

  const preview: SamanKolTransferPreview = {
    samanKolCode: kolNode.kolCode,
    samanKolTitle: kolNode.title,
    erpGroupAccountId: groupAcc.id,
    erpGroupCode: groupAcc.code,
    erpGroupTitle: groupAcc.title,
    kolAccount: { code: erpKolCode, title: kolNode.title, exists: kolExists },
    moins: moinItems.map(({ code, title, moinCode, tafsiliCount, exists }) => ({
      code,
      title,
      moinCode,
      tafsiliCount,
      exists,
    })),
    tafsilis: tafsiliItems,
    counts: {
      newAccounts,
      existingAccounts,
      newSubledgers,
      existingSubledgers,
    },
  };

  if (payload.dryRun || !payload.confirm) {
    return { preview, transferred: false };
  }

  // Execute confirmed transfer into ERP CoA (`acc_accounts` + `acc_subledgers`)
  let erpKolAcc = accByCode.get(erpKolCode);
  if (!erpKolAcc) {
    erpKolAcc = await upsertAccount(
      ctx.resolvedBranchId,
      {
        code: erpKolCode,
        title: kolNode.title,
        level: 2,
        parentId: groupAcc.id,
        category: groupAcc.category,
        nature: groupAcc.nature,
        isPostable: false,
        requiresSubledger: false,
        isActive: true,
        isSystem: false,
        description: `منتقل‌شده از کل سامان ${kolNode.kolCode}`,
      },
      actor,
      true
    );
    accByCode.set(erpKolAcc.code, erpKolAcc);
  }

  for (const m of moinItems) {
    if (!accByCode.has(m.code)) {
      const createdMoin = await upsertAccount(
        ctx.resolvedBranchId,
        {
          code: m.code,
          title: m.title,
          level: 3,
          parentId: erpKolAcc.id,
          category: groupAcc.category,
          nature: groupAcc.nature,
          isPostable: true,
          requiresSubledger: true,
          isActive: true,
          isSystem: false,
          description: `منتقل‌شده از معین سامان ${kolNode.kolCode}/${m.moinCode}`,
        },
        actor,
        true
      );
      accByCode.set(createdMoin.code, createdMoin);
    }
  }

  for (const t of tafsiliItems) {
    if (!subByCode.has(t.code)) {
      const moinListText = t.moinCodes.join('، ');
      const createdSub = await upsertSubledger(
        ctx.resolvedBranchId,
        {
          code: t.code,
          title: t.title,
          subledgerType: 'other',
          externalSource: 'saman',
          externalRefId: t.tafsiliId,
          isActive: true,
          notes: `منتقل‌شده از تفصیلی سامان (کل ${kolNode.kolCode} / معین ${moinListText} / شناسه ${t.tafsiliId})`,
        },
        actor,
        true
      );
      subByCode.set(createdSub.code, createdSub);
    }
  }

  // Persist explicit Moin <-> Tafsili links in acc_external_account_mappings so the ERP CoA tree connects every Saman tafsili to its exact Moein(s)
  const existingExtMappings = await listExternalAccountMappings(ctx.resolvedBranchId, 'saman');
  const existingLinkKeys = new Set<string>();
  for (const em of existingExtMappings) {
    if (em.erpAccountId && em.erpSubledgerId && em.mappingStatus !== 'disabled') {
      existingLinkKeys.add(`${em.erpAccountId}::${em.erpSubledgerId}`);
    }
  }
  for (const link of tafsiliMoinLinks) {
    const moinAcc = accByCode.get(link.erpMoinCode);
    const subAcc = subByCode.get(link.erpSubCode);
    if (!moinAcc || !subAcc) continue;
    const linkKey = `${moinAcc.id}::${subAcc.id}`;
    if (existingLinkKeys.has(linkKey)) continue;
    existingLinkKeys.add(linkKey);
    await upsertExternalAccountMapping(
      ctx.resolvedBranchId,
      {
        sourceSystem: 'saman',
        externalGroupCode: kolNode.goroohCode || null,
        externalKolCode: kolNode.kolCode,
        externalMoinCode: link.moinCode,
        externalTafsiliCode: link.cleanTafsiliCode,
        externalTitle: link.title,
        erpAccountId: moinAcc.id,
        erpSubledgerId: subAcc.id,
        mappingStatus: 'approved',
        notes: `اتصال خودکار تفصیلی سامان (${link.cleanTafsiliCode}) به معین ${moinAcc.code}`,
        reason: 'انتقال تأییدشده سرفصل‌های سامان به کدینگ ERP',
      },
      actor
    );
  }

  const actorLabel = actor.fullName || actor.username || 'admin';
  const nowIso = new Date().toISOString();

  if (ctx.pg && ctx.branchPool) {
    await ctx.branchPool.query(
      `UPDATE saman_kol_group_mappings
       SET status = 'transferred',
           last_transfer_summary = $3::jsonb,
           transferred_at = NOW(),
           transferred_by = $4,
           updated_at = NOW()
       WHERE branch_id = $1 AND saman_kol_code = $2`,
      [ctx.resolvedBranchId, samanKolCode, JSON.stringify(preview.counts), actorLabel]
    );
  } else {
    const idx = localStore.kolGroupMappings.findIndex(
      (m) => m.branchId === ctx.resolvedBranchId && m.samanKolCode === samanKolCode
    );
    if (idx >= 0) {
      localStore.kolGroupMappings[idx] = {
        ...localStore.kolGroupMappings[idx],
        transferStatus: 'transferred',
        transferredAt: nowIso,
        transferredBy: actorLabel,
        updatedAt: nowIso,
      };
    }
  }

  await logAccountingAudit({
    branchId: ctx.resolvedBranchId,
    entityType: 'account',
    action: 'saman_kol_transfer_to_erp_coa',
    actor,
    details: {
      samanKolCode,
      erpGroupCode: groupAcc.code,
      erpGroupTitle: groupAcc.title,
      ...preview.counts,
    },
  });

  await logSamanAudit({
    installationId: null,
    branchId: ctx.resolvedBranchId,
    action: 'saman_kol_transferred_to_erp_coa',
    actorUsername: actor.username || 'admin',
    actorFullName: actor.fullName || null,
    status: 'success',
    message: `کل سامان ${kolNode.kolCode} (${kolNode.title}) زیر گروه ERP ${groupAcc.code} (${groupAcc.title}) منتقل شد.`,
    details: preview.counts as unknown as Record<string, unknown>,
  });

  return { preview, transferred: true };
}

// ==================== 10. UNIFIED REF MAPPINGS, KOL ROLE MAPPINGS, 7 REPORTS & LEDGER PRICE WORKSPACE ====================

function emptyKolRoleMappings(): Record<SamanKolRoleKey, string[]> {
  return {
    purchase_raw_material: [],
    purchase_finished_product: [],
    expense_payroll: [],
    expense_other: [],
    supplier: [],
    customer: [],
    sales_revenue: [],
    bank: [],
    cash: [],
  };
}

function compareNumericCode(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a.localeCompare(b, 'fa');
}

export async function getSamanRefMappings(params: {
  branchId: string;
  periodId?: string;
  includeAllPeriods?: boolean;
}): Promise<SamanRefMappingsResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const requestedPeriodId = (params.periodId || '').trim();
  const effectivePeriodId =
    params.includeAllPeriods || requestedPeriodId.toLowerCase() === 'all' ? '' : requestedPeriodId;

  const rules: SamanRefMappingRule[] = [];
  const ruleMap = new Map<string, SamanRefCategory>();
  const validCats = new Set<string>(SAMAN_REF_CATEGORIES);

  let rawRefs: Array<{ ref: string | null; ref2: string | null; ref3: string | null }> = [];

  if (ctx.pg && ctx.branchPool) {
    const [mRes, sRes] = await Promise.all([
      ctx.branchPool.query(
        `SELECT pattern_key, doc_category, label_fa, updated_by, updated_at
         FROM saman_ref_mappings
         WHERE branch_id = $1
         ORDER BY pattern_key ASC`,
        [ctx.resolvedBranchId]
      ),
      ctx.branchPool.query(
        `SELECT ref, ref2, ref3
         FROM saman_raw_sanad
         WHERE branch_id = $1 AND ($2 = '' OR period_id = $2) AND is_temporary = FALSE`,
        [ctx.resolvedBranchId, effectivePeriodId]
      ),
    ]);
    for (const r of mRes.rows) {
      const pk = String(r.pattern_key || '').trim();
      const cat = String(r.doc_category || '').trim();
      if (!pk || !validCats.has(cat)) continue;
      ruleMap.set(pk, cat as SamanRefCategory);
      rules.push({
        patternKey: pk,
        docCategory: cat as SamanRefCategory,
        labelFa: r.label_fa ? String(r.label_fa) : null,
        updatedBy: r.updated_by ? String(r.updated_by) : null,
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
      });
    }
    rawRefs = sRes.rows.map((r: any) => ({
      ref: r.ref ? String(r.ref) : null,
      ref2: r.ref2 ? String(r.ref2) : null,
      ref3: r.ref3 ? String(r.ref3) : null,
    }));
  } else {
    for (const r of localStore.refMappings) {
      if (r.branchId !== ctx.resolvedBranchId || !validCats.has(r.docCategory)) continue;
      ruleMap.set(r.patternKey, r.docCategory);
      rules.push({
        patternKey: r.patternKey,
        docCategory: r.docCategory,
        labelFa: r.labelFa,
        updatedBy: r.updatedBy,
        updatedAt: r.updatedAt,
      });
    }
    rawRefs = localStore.rawSanad
      .filter(
        (s) =>
          s.branchId === ctx.resolvedBranchId &&
          (!effectivePeriodId || s.periodId === effectivePeriodId) &&
          !s.isTemporary
      )
      .map((s) => ({ ref: s.ref, ref2: s.ref2, ref3: s.ref3 }));
  }

  const patternStats = new Map<
    string,
    { docCount: number; samples: Set<string>; effectiveCategory: SamanRefCategory }
  >();

  for (const row of rawRefs) {
    const primaryRef = row.ref || row.ref2 || row.ref3 || '';
    const pk = extractSamanRefPatternKey(primaryRef);
    const classified = classifySamanSanadRefWithRules(primaryRef, ruleMap);
    let entry = patternStats.get(pk);
    if (!entry) {
      entry = {
        docCount: 0,
        samples: new Set<string>(),
        effectiveCategory: classified.category,
      };
      patternStats.set(pk, entry);
    }
    entry.docCount++;
    if (primaryRef.trim() && entry.samples.size < 4) {
      entry.samples.add(primaryRef.trim());
    }
  }

  // Ensure any saved custom rules that currently have 0 docs still appear for editing
  for (const r of rules) {
    if (!patternStats.has(r.patternKey)) {
      patternStats.set(r.patternKey, {
        docCount: 0,
        samples: new Set<string>(),
        effectiveCategory: r.docCategory,
      });
    }
  }

  const discoveredPatterns: SamanDiscoveredRefPattern[] = Array.from(patternStats.entries())
    .map(([patternKey, st]) => {
      const configured = ruleMap.get(patternKey) || null;
      return {
        patternKey,
        docCount: st.docCount,
        sampleRefs: Array.from(st.samples),
        effectiveCategory: configured || st.effectiveCategory,
        configuredCategory: configured,
        isConfigured: configured !== null,
      };
    })
    .sort((a, b) => {
      if (a.patternKey === SAMAN_EMPTY_REF_PATTERN_KEY) return 1;
      if (b.patternKey === SAMAN_EMPTY_REF_PATTERN_KEY) return -1;
      if (b.docCount !== a.docCount) return b.docCount - a.docCount;
      return a.patternKey.localeCompare(b.patternKey, 'fa');
    });

  return {
    branchId: ctx.resolvedBranchId,
    periodId: effectivePeriodId,
    rules,
    discoveredPatterns,
  };
}

export async function saveSamanRefMappings(params: {
  branchId: string;
  rules: Array<{ patternKey: string; docCategory: SamanRefCategory; labelFa?: string | null }>;
  actor: AuthUserLike;
}): Promise<SamanRefMappingsResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const validCats = new Set<string>(SAMAN_REF_CATEGORIES);
  const actorLabel = params.actor.fullName || params.actor.username || 'admin';
  const nowIso = new Date().toISOString();

  const deduped = new Map<string, { patternKey: string; docCategory: SamanRefCategory; labelFa: string | null }>();
  for (const r of params.rules || []) {
    const rawPk = String(r.patternKey || '').trim();
    if (!rawPk || rawPk === SAMAN_EMPTY_REF_PATTERN_KEY) continue;
    const pk = extractSamanRefPatternKey(rawPk);
    if (!pk || pk === SAMAN_EMPTY_REF_PATTERN_KEY) continue;
    const cat = String(r.docCategory || '').trim();
    if (!validCats.has(cat)) continue;
    deduped.set(pk, {
      patternKey: pk,
      docCategory: cat as SamanRefCategory,
      labelFa: r.labelFa ? clampStr(r.labelFa, 120) : null,
    });
  }

  const cleanRules = Array.from(deduped.values());

  if (ctx.pg && ctx.branchPool) {
    const client = await ctx.branchPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM saman_ref_mappings WHERE branch_id = $1`, [ctx.resolvedBranchId]);
      for (const r of cleanRules) {
        await client.query(
          `INSERT INTO saman_ref_mappings (source, branch_id, pattern_key, doc_category, label_fa, updated_by, updated_at)
           VALUES ('saman', $1, $2, $3, $4, $5, NOW())`,
          [ctx.resolvedBranchId, r.patternKey, r.docCategory, r.labelFa, actorLabel]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } else {
    localStore.refMappings = localStore.refMappings.filter((m) => m.branchId !== ctx.resolvedBranchId);
    for (const r of cleanRules) {
      localStore.refMappings.push({
        branchId: ctx.resolvedBranchId,
        patternKey: r.patternKey,
        docCategory: r.docCategory,
        labelFa: r.labelFa,
        updatedBy: actorLabel,
        updatedAt: nowIso,
      });
    }
  }

  await logSamanAudit({
    branchId: ctx.resolvedBranchId,
    action: 'saman_ref_mappings_saved',
    actorUsername: params.actor.username || 'admin',
    actorFullName: actorLabel,
    status: 'success',
    message: `تعداد ${cleanRules.length} الگوی نگاشت مرجع اسناد (ref) سامان ذخیره شد.`,
    details: { count: cleanRules.length },
  });

  return getSamanRefMappings({ branchId: ctx.resolvedBranchId, includeAllPeriods: true });
}

export async function getSamanKolRoleMappings(params: {
  branchId: string;
}): Promise<SamanKolRoleMappingsResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const mappings = emptyKolRoleMappings();
  const validRoles = new Set<string>(SAMAN_KOL_ROLE_KEYS);
  const kolMap = new Map<string, SamanAvailableKolOption>();

  if (ctx.pg && ctx.branchPool) {
    const [rRes, kRes, radRes] = await Promise.all([
      ctx.branchPool.query(
        `SELECT role_key, kol_code FROM saman_kol_role_mappings WHERE branch_id = $1 ORDER BY kol_code ASC`,
        [ctx.resolvedBranchId]
      ),
      ctx.branchPool.query(
        `SELECT kol_code, title, gorooh_code FROM saman_raw_kol WHERE branch_id = $1`,
        [ctx.resolvedBranchId]
      ),
      ctx.branchPool.query(
        `SELECT DISTINCT kol_code FROM saman_raw_radif WHERE branch_id = $1 AND kol_code IS NOT NULL`,
        [ctx.resolvedBranchId]
      ),
    ]);
    for (const r of rRes.rows) {
      const role = String(r.role_key || '');
      const kol = normalizeSamanIdKey(r.kol_code, 64);
      if (validRoles.has(role) && kol && !mappings[role as SamanKolRoleKey].includes(kol)) {
        mappings[role as SamanKolRoleKey].push(kol);
      }
    }
    for (const k of kRes.rows) {
      const kolCode = normalizeSamanIdKey(k.kol_code, 64);
      if (!kolCode) continue;
      kolMap.set(kolCode, {
        kolCode,
        title: String(k.title || '').trim() || `کل ${kolCode}`,
        goroohCode: k.gorooh_code ? String(k.gorooh_code) : null,
      });
    }
    for (const rk of radRes.rows) {
      const kolCode = normalizeSamanIdKey(rk.kol_code, 64);
      if (kolCode && !kolMap.has(kolCode)) {
        kolMap.set(kolCode, { kolCode, title: `کل ${kolCode}`, goroohCode: null });
      }
    }
  } else {
    for (const r of localStore.kolRoleMappings) {
      if (r.branchId !== ctx.resolvedBranchId) continue;
      if (validRoles.has(r.roleKey) && !mappings[r.roleKey].includes(r.kolCode)) {
        mappings[r.roleKey].push(r.kolCode);
      }
    }
    for (const k of localStore.rawKol.filter((x) => x.branchId === ctx.resolvedBranchId)) {
      kolMap.set(k.kolCode, {
        kolCode: k.kolCode,
        title: k.title || `کل ${k.kolCode}`,
        goroohCode: k.goroohCode,
      });
    }
    for (const rr of localStore.rawRadif.filter((x) => x.branchId === ctx.resolvedBranchId && x.kolCode)) {
      const kc = normalizeSamanIdKey(rr.kolCode, 64);
      if (kc && !kolMap.has(kc)) {
        kolMap.set(kc, { kolCode: kc, title: `کل ${kc}`, goroohCode: rr.goroohCode });
      }
    }
  }

  for (const role of SAMAN_KOL_ROLE_KEYS) {
    mappings[role].sort(compareNumericCode);
  }

  const availableKols = Array.from(kolMap.values()).sort((a, b) => compareNumericCode(a.kolCode, b.kolCode));

  return {
    branchId: ctx.resolvedBranchId,
    mappings,
    availableKols,
  };
}

export async function saveSamanKolRoleMappings(params: {
  branchId: string;
  mappings: Partial<Record<SamanKolRoleKey, string[]>>;
  actor: AuthUserLike;
}): Promise<SamanKolRoleMappingsResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const actorLabel = params.actor.fullName || params.actor.username || 'admin';
  const nowIso = new Date().toISOString();

  const pairs: Array<{ roleKey: SamanKolRoleKey; kolCode: string }> = [];
  for (const roleKey of SAMAN_KOL_ROLE_KEYS) {
    const rawList = params.mappings?.[roleKey];
    if (!Array.isArray(rawList)) continue;
    const seen = new Set<string>();
    for (const rawKol of rawList) {
      const kolCode = normalizeSamanIdKey(rawKol, 64);
      if (!kolCode || seen.has(kolCode)) continue;
      seen.add(kolCode);
      pairs.push({ roleKey, kolCode });
    }
  }

  if (ctx.pg && ctx.branchPool) {
    const client = await ctx.branchPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM saman_kol_role_mappings WHERE branch_id = $1`, [ctx.resolvedBranchId]);
      for (const p of pairs) {
        await client.query(
          `INSERT INTO saman_kol_role_mappings (source, branch_id, role_key, kol_code, updated_by, updated_at)
           VALUES ('saman', $1, $2, $3, $4, NOW())`,
          [ctx.resolvedBranchId, p.roleKey, p.kolCode, actorLabel]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } else {
    localStore.kolRoleMappings = localStore.kolRoleMappings.filter((m) => m.branchId !== ctx.resolvedBranchId);
    for (const p of pairs) {
      localStore.kolRoleMappings.push({
        branchId: ctx.resolvedBranchId,
        roleKey: p.roleKey,
        kolCode: p.kolCode,
        updatedBy: actorLabel,
        updatedAt: nowIso,
      });
    }
  }

  await logSamanAudit({
    branchId: ctx.resolvedBranchId,
    action: 'saman_kol_role_mappings_saved',
    actorUsername: params.actor.username || 'admin',
    actorFullName: actorLabel,
    status: 'success',
    message: `نگاشت سرفصل‌های کل سامان ذخیره شد (${pairs.length} اتصال فعال در ۹ نقش گزارش‌گیری).`,
    details: { totalLinks: pairs.length },
  });

  return getSamanKolRoleMappings({ branchId: ctx.resolvedBranchId });
}

interface LoadedPermanentLedger {
  refRuleMap: Map<string, SamanRefCategory>;
  kolRoles: Record<SamanKolRoleKey, string[]>;
  kolRoleSets: Record<SamanKolRoleKey, Set<string>>;
  tafsiliById: Map<string, { id: string; code: string | null; title: string }>;
  tafsiliByCode: Map<string, { id: string; code: string | null; title: string }>;
  moinTitleMap: Map<string, string>;
  kolTitleMap: Map<string, string>;
  vouchers: Array<{
    sanadCode: string;
    sanadNumber: string | null;
    refRaw: string | null;
    refCategory: SamanRefCategory;
    refCategoryLabelFa: string;
    docDateJalali: string | null;
    lines: Array<{
      radifSerial: string;
      rowOrder: number;
      radifId: string | null;
      kolCode: string | null;
      moinCode: string | null;
      tafsiliCode: string | null;
      accountCode: string;
      accountTitle: string;
      sharh: string | null;
      qtyCount: number | null;
      unitRaw: string | null;
      debitRial: number;
      creditRial: number;
      dateJalali: string | null;
    }>;
  }>;
}

async function loadPermanentLedgerContext(
  ctx: Awaited<ReturnType<typeof getPrimaryAndBranchPools>>,
  effectivePeriodId: string
): Promise<LoadedPermanentLedger> {
  const [refRuleMap, kolRoleResp] = await Promise.all([
    loadSamanRefRuleMap(ctx, ctx.resolvedBranchId),
    getSamanKolRoleMappings({ branchId: ctx.resolvedBranchId }),
  ]);

  const kolRoles = kolRoleResp.mappings;
  const kolRoleSets: Record<SamanKolRoleKey, Set<string>> = {
    purchase_raw_material: new Set(kolRoles.purchase_raw_material),
    purchase_finished_product: new Set(kolRoles.purchase_finished_product),
    expense_payroll: new Set(kolRoles.expense_payroll),
    expense_other: new Set(kolRoles.expense_other),
    supplier: new Set(kolRoles.supplier),
    customer: new Set(kolRoles.customer),
    sales_revenue: new Set(kolRoles.sales_revenue),
    bank: new Set(kolRoles.bank),
    cash: new Set(kolRoles.cash),
  };

  const tafsiliById = new Map<string, { id: string; code: string | null; title: string }>();
  const tafsiliByCode = new Map<string, { id: string; code: string | null; title: string }>();
  const moinTitleMap = new Map<string, string>();
  const kolTitleMap = new Map<string, string>();

  type SanadRaw = {
    sanadCode: string;
    sanadNumber: string | null;
    ref: string | null;
    ref2: string | null;
    ref3: string | null;
  };
  type RadifRaw = {
    sanadCode: string;
    radifSerial: string;
    rowOrder: number;
    radifId: string | null;
    goroohCode: string | null;
    kolCode: string | null;
    moinCode: string | null;
    sharh: string | null;
    qtyCount: number | null;
    unitRaw: string | null;
    rtypeRaw: string | null;
    sumRial: number;
    dateRaw: string | null;
    dateJalali: string | null;
  };

  const sanadByCode = new Map<string, SanadRaw>();
  const radifBySanad = new Map<string, RadifRaw[]>();
  const disabledUnifiedMap = await loadDisabledSamanSanadMap(ctx, ctx.resolvedBranchId, effectivePeriodId);

  if (ctx.pg && ctx.branchPool) {
    const [sRes, rRes, tRes, mRes, kRes] = await Promise.all([
      ctx.branchPool.query(
        `SELECT sanad_code, sanad_number, ref, ref2, ref3
         FROM saman_raw_sanad
         WHERE branch_id = $1 AND ($2 = '' OR period_id = $2) AND is_temporary = FALSE`,
        [ctx.resolvedBranchId, effectivePeriodId]
      ),
      ctx.branchPool.query(
        `SELECT sanad_code, radif_serial, row_order, radif_id, gorooh_code, kol_code, moin_code,
                sharh, qty_count, unit_raw, rtype_raw, sum_rial, date_raw, date_jalali
         FROM saman_raw_radif
         WHERE branch_id = $1 AND ($2 = '' OR period_id = $2)
         ORDER BY row_order ASC, radif_serial ASC`,
        [ctx.resolvedBranchId, effectivePeriodId]
      ),
      ctx.branchPool.query(
        `SELECT tafsili_id, tafsili_code, title FROM saman_raw_tafsili WHERE branch_id = $1`,
        [ctx.resolvedBranchId]
      ),
      ctx.branchPool.query(
        `SELECT kol_code, moin_code, title FROM saman_raw_moin WHERE branch_id = $1`,
        [ctx.resolvedBranchId]
      ),
      ctx.branchPool.query(
        `SELECT kol_code, title FROM saman_raw_kol WHERE branch_id = $1`,
        [ctx.resolvedBranchId]
      ),
    ]);

    for (const s of sRes.rows) {
      const code = String(s.sanad_code);
      if (disabledUnifiedMap.has(code)) continue;
      sanadByCode.set(code, {
        sanadCode: code,
        sanadNumber: s.sanad_number ? String(s.sanad_number) : null,
        ref: s.ref ? String(s.ref) : null,
        ref2: s.ref2 ? String(s.ref2) : null,
        ref3: s.ref3 ? String(s.ref3) : null,
      });
    }
    for (const r of rRes.rows) {
      const sCode = String(r.sanad_code);
      if (!sanadByCode.has(sCode)) continue;
      const arr = radifBySanad.get(sCode) || [];
      arr.push({
        sanadCode: sCode,
        radifSerial: String(r.radif_serial),
        rowOrder: Number(r.row_order || 0),
        radifId: r.radif_id ? normalizeSamanIdKey(r.radif_id, 64) : null,
        goroohCode: r.gorooh_code ? normalizeSamanIdKey(r.gorooh_code, 32) : null,
        kolCode: r.kol_code ? normalizeSamanIdKey(r.kol_code, 32) : null,
        moinCode: r.moin_code ? normalizeSamanIdKey(r.moin_code, 32) : null,
        sharh: r.sharh ? String(r.sharh) : null,
        qtyCount: r.qty_count !== null && r.qty_count !== undefined ? Number(r.qty_count) : null,
        unitRaw: r.unit_raw ? String(r.unit_raw) : null,
        rtypeRaw: r.rtype_raw !== null && r.rtype_raw !== undefined ? String(r.rtype_raw) : null,
        sumRial: Number(r.sum_rial || 0),
        dateRaw: r.date_raw ? String(r.date_raw) : null,
        dateJalali: r.date_jalali ? String(r.date_jalali) : null,
      });
      radifBySanad.set(sCode, arr);
    }
    for (const tr of tRes.rows) {
      const id = normalizeSamanIdKey(tr.tafsili_id, 64);
      const code = tr.tafsili_code ? normalizeSamanIdKey(tr.tafsili_code, 64) : null;
      const info = { id, code, title: String(tr.title || '').trim() };
      if (id) tafsiliById.set(id, info);
      if (code) tafsiliByCode.set(code, info);
    }
    for (const mr of mRes.rows) {
      moinTitleMap.set(`${normalizeSamanIdKey(mr.kol_code, 32)}:${normalizeSamanIdKey(mr.moin_code, 32)}`, String(mr.title || ''));
    }
    for (const kr of kRes.rows) {
      kolTitleMap.set(normalizeSamanIdKey(kr.kol_code, 32), String(kr.title || ''));
    }
  } else {
    for (const s of localStore.rawSanad) {
      if (s.branchId !== ctx.resolvedBranchId) continue;
      if (effectivePeriodId && s.periodId !== effectivePeriodId) continue;
      if (s.isTemporary) continue;
      if (disabledUnifiedMap.has(s.sanadCode)) continue;
      sanadByCode.set(s.sanadCode, {
        sanadCode: s.sanadCode,
        sanadNumber: s.sanadNumber,
        ref: s.ref,
        ref2: s.ref2,
        ref3: s.ref3,
      });
    }
    for (const r of localStore.rawRadif) {
      if (r.branchId !== ctx.resolvedBranchId) continue;
      if (effectivePeriodId && r.periodId !== effectivePeriodId) continue;
      if (!sanadByCode.has(r.sanadCode)) continue;
      const arr = radifBySanad.get(r.sanadCode) || [];
      arr.push({
        sanadCode: r.sanadCode,
        radifSerial: r.radifSerial,
        rowOrder: r.rowOrder,
        radifId: r.radifId ? normalizeSamanIdKey(r.radifId, 64) : null,
        goroohCode: r.goroohCode ? normalizeSamanIdKey(r.goroohCode, 32) : null,
        kolCode: r.kolCode ? normalizeSamanIdKey(r.kolCode, 32) : null,
        moinCode: r.moinCode ? normalizeSamanIdKey(r.moinCode, 32) : null,
        sharh: r.sharh,
        qtyCount: r.qtyCount,
        unitRaw: r.unitRaw,
        rtypeRaw: r.rtypeRaw,
        sumRial: r.sumRial,
        dateRaw: r.dateRaw,
        dateJalali: r.dateJalali,
      });
      radifBySanad.set(r.sanadCode, arr);
    }
    for (const tr of localStore.rawTafsili.filter((x) => x.branchId === ctx.resolvedBranchId)) {
      const id = normalizeSamanIdKey(tr.tafsiliId, 64);
      const code = tr.tafsiliCode ? normalizeSamanIdKey(tr.tafsiliCode, 64) : null;
      const info = { id, code, title: String(tr.title || '').trim() };
      if (id) tafsiliById.set(id, info);
      if (code) tafsiliByCode.set(code, info);
    }
    for (const mr of localStore.rawMoin.filter((x) => x.branchId === ctx.resolvedBranchId)) {
      moinTitleMap.set(`${normalizeSamanIdKey(mr.kolCode, 32)}:${normalizeSamanIdKey(mr.moinCode, 32)}`, mr.title);
    }
    for (const kr of localStore.rawKol.filter((x) => x.branchId === ctx.resolvedBranchId)) {
      kolTitleMap.set(normalizeSamanIdKey(kr.kolCode, 32), kr.title);
    }
  }

  const vouchers: LoadedPermanentLedger['vouchers'] = [];
  for (const s of sanadByCode.values()) {
    const rawLines = radifBySanad.get(s.sanadCode) || [];
    if (rawLines.length === 0) continue;
    const { refInfo, displayRef } = classifySanadRefFields(s.ref, s.ref2, s.ref3, refRuleMap);
    const firstDated = rawLines.find((r) => r.dateJalali) || rawLines[0];

    const lineInputs: SamanLedgerLineInput[] = rawLines.map((r) => {
      const tafInfo = r.radifId ? tafsiliById.get(r.radifId) || tafsiliByCode.get(r.radifId) : undefined;
      const moinTitle = r.kolCode && r.moinCode ? moinTitleMap.get(`${r.kolCode}:${r.moinCode}`) : undefined;
      const kolTitle = r.kolCode ? kolTitleMap.get(r.kolCode) : undefined;
      const accountTitle = tafInfo?.title || moinTitle || kolTitle || (r.radifId ? `حساب ${r.radifId}` : '—');
      return {
        radifSerial: r.radifSerial,
        rowOrder: r.rowOrder,
        radifId: r.radifId,
        accountTitle,
        goroohCode: r.goroohCode,
        kolCode: r.kolCode,
        moinCode: r.moinCode,
        tafsiliCode: tafInfo?.code || null,
        sharh: r.sharh,
        qtyCount: r.qtyCount,
        unitRaw: r.unitRaw,
        rtypeRaw: r.rtypeRaw,
        sumRial: r.sumRial,
        dateRaw: r.dateRaw,
        dateJalali: r.dateJalali,
      };
    });

    const bal = computeSamanDocumentLinesWithRtype(lineInputs);
    vouchers.push({
      sanadCode: s.sanadCode,
      sanadNumber: s.sanadNumber,
      refRaw: displayRef,
      refCategory: refInfo.category,
      refCategoryLabelFa: refInfo.categoryLabelFa,
      docDateJalali: firstDated?.dateJalali || null,
      lines: bal.lines.map((l) => ({
        radifSerial: l.radifSerial,
        rowOrder: l.rowOrder,
        radifId: l.radifId,
        kolCode: l.kolCode,
        moinCode: l.moinCode,
        tafsiliCode: l.tafsiliCode,
        accountCode:
          l.tafsiliCode ||
          l.radifId ||
          [l.kolCode, l.moinCode].filter(Boolean).join('-') ||
          '—',
        accountTitle: l.accountTitle,
        sharh: l.sharh,
        qtyCount: l.qtyCount,
        unitRaw: l.unitRaw,
        debitRial: l.debitRial,
        creditRial: l.creditRial,
        dateJalali: l.dateJalali || firstDated?.dateJalali || null,
      })),
    });
  }

  return {
    refRuleMap,
    kolRoles,
    kolRoleSets,
    tafsiliById,
    tafsiliByCode,
    moinTitleMap,
    kolTitleMap,
    vouchers,
  };
}

/**
 * Resolves Counterparty («طرف مقابل») for a voucher line using confirmed priority:
 * 1) Priority: sibling line in the same `sanad` whose `kol` is mapped to supplier/customer/bank/cash (ordered by report relevance).
 * 2) Fallback: largest opposite-side sibling line in the same `sanad` (debit vs credit).
 */
function resolveVoucherLineCounterparty(
  voucherLines: LoadedPermanentLedger['vouchers'][number]['lines'],
  currentLine: LoadedPermanentLedger['vouchers'][number]['lines'][number],
  kolRoleSets: Record<SamanKolRoleKey, Set<string>>,
  preferredRoles: SamanKolRoleKey[]
): { code: string | null; title: string | null; source: 'mapped_role' | 'opposite_line' | 'none' } {
  const siblings = voucherLines.filter((l) => l.radifSerial !== currentLine.radifSerial);
  if (siblings.length === 0) {
    return { code: null, title: null, source: 'none' };
  }

  // 1) Mapped counterparty role priority
  for (const role of preferredRoles) {
    const set = kolRoleSets[role];
    if (!set || set.size === 0) continue;
    const matches = siblings
      .filter((s) => s.kolCode && set.has(s.kolCode))
      .sort((a, b) => Math.max(b.debitRial, b.creditRial) - Math.max(a.debitRial, a.creditRial));
    if (matches.length > 0) {
      return {
        code: matches[0].accountCode,
        title: matches[0].accountTitle,
        source: 'mapped_role',
      };
    }
  }

  // 2) Opposite-side sibling fallback
  const isCurrentDebit = currentLine.debitRial >= currentLine.creditRial;
  const oppositeSiblings = siblings
    .filter((s) => (isCurrentDebit ? s.creditRial > 0 : s.debitRial > 0))
    .sort((a, b) => (isCurrentDebit ? b.creditRial - a.creditRial : b.debitRial - a.debitRial));

  if (oppositeSiblings.length > 0) {
    return {
      code: oppositeSiblings[0].accountCode,
      title: oppositeSiblings[0].accountTitle,
      source: 'opposite_line',
    };
  }

  return {
    code: siblings[0].accountCode,
    title: siblings[0].accountTitle,
    source: 'opposite_line',
  };
}

export async function getSamanUnifiedReport(params: {
  branchId: string;
  periodId?: string;
  includeAllPeriods?: boolean;
  reportType: SamanUnifiedReportType;
  subFilter?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  limit?: number;
}): Promise<SamanUnifiedReportResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const requestedPeriodId = (params.periodId || '').trim();
  const effectivePeriodId =
    params.includeAllPeriods || requestedPeriodId.toLowerCase() === 'all' ? '' : requestedPeriodId;
  const dateFrom = normalizeJalaliDateString(params.dateFrom);
  const dateTo = normalizeJalaliDateString(params.dateTo);
  const search = normalizeSamanText(params.search || '').toLowerCase();
  const subFilter = (params.subFilter || 'all').trim();
  const limit = Math.min(3000, Math.max(100, Number(params.limit || 1000)));

  const ledger = await loadPermanentLedgerContext(ctx, effectivePeriodId);

  const reportRoleMap: Record<SamanUnifiedReportType, SamanKolRoleKey[]> = {
    purchases: ['purchase_raw_material', 'purchase_finished_product'],
    sales: ['sales_revenue'],
    expenses: ['expense_payroll', 'expense_other'],
    suppliers: ['supplier'],
    customers: ['customer'],
    bank: ['bank'],
    cash: ['cash'],
  };

  const counterpartyPriorityMap: Record<SamanUnifiedReportType, SamanKolRoleKey[]> = {
    purchases: ['supplier', 'bank', 'cash', 'customer'],
    sales: ['customer', 'bank', 'cash', 'supplier'],
    expenses: ['supplier', 'bank', 'cash', 'customer'],
    suppliers: ['bank', 'cash', 'purchase_raw_material', 'purchase_finished_product'],
    customers: ['bank', 'cash', 'sales_revenue'],
    bank: ['supplier', 'customer', 'cash', 'bank'],
    cash: ['supplier', 'customer', 'bank', 'cash'],
  };

  const targetRoles = reportRoleMap[params.reportType];
  const configuredKolCodes = Array.from(
    new Set(targetRoles.flatMap((r) => ledger.kolRoles[r] || []))
  ).sort(compareNumericCode);

  const subLabels: Record<SamanUnifiedReportType, [string, string]> = {
    purchases: ['مواد اولیه', 'محصول نهایی'],
    sales: ['فروش (بستانکار)', 'برگشت/اصلاح (بدهکار)'],
    expenses: ['حقوق و دستمزد', 'سایر هزینه‌ها'],
    suppliers: ['بستانکار (بدهی)', 'بدهکار (تسویه)'],
    customers: ['بدهکار (فروش)', 'بستانکار (دریافت)'],
    bank: ['دریافت (بدهکار)', 'پرداخت (بستانکار)'],
    cash: ['دریافت (بدهکار)', 'پرداخت (بستانکار)'],
  };

  const [labelA, labelB] = subLabels[params.reportType];
  const rows: SamanUnifiedReportRow[] = [];
  const docSet = new Set<string>();
  const entityMap = new Map<string, SamanUnifiedReportEntitySummary>();

  let totalDebitRial = 0;
  let totalCreditRial = 0;
  let totalAmountRial = 0;
  let totalInRial = 0;
  let totalOutRial = 0;
  let subAAmount = 0;
  let subACount = 0;
  let subBAmount = 0;
  let subBCount = 0;

  if (configuredKolCodes.length > 0) {
    for (const v of ledger.vouchers) {
      if (dateFrom && v.docDateJalali) {
        const cmp = compareJalaliDates(v.docDateJalali, dateFrom);
        if (cmp !== null && cmp < 0) continue;
      }
      if (dateTo && v.docDateJalali) {
        const cmp = compareJalaliDates(v.docDateJalali, dateTo);
        if (cmp !== null && cmp > 0) continue;
      }

      for (const line of v.lines) {
        if (!line.kolCode) continue;
        let matchedRole: SamanKolRoleKey | null = null;
        for (const r of targetRoles) {
          if (ledger.kolRoleSets[r].has(line.kolCode)) {
            matchedRole = r;
            break;
          }
        }
        if (!matchedRole) continue;

        let subCategoryFa = SAMAN_KOL_ROLE_META[matchedRole].labelFa;
        let direction: 'in' | 'out' | 'neutral' = 'neutral';
        let amountRial = Math.max(line.debitRial, line.creditRial);

        if (params.reportType === 'purchases') {
          subCategoryFa = matchedRole === 'purchase_raw_material' ? 'مواد اولیه' : 'محصول نهایی';
          if (subFilter === 'raw_material' && matchedRole !== 'purchase_raw_material') continue;
          if (subFilter === 'finished_product' && matchedRole !== 'purchase_finished_product') continue;
          amountRial = line.debitRial > 0 ? line.debitRial : -line.creditRial;
        } else if (params.reportType === 'sales') {
          subCategoryFa = line.creditRial > 0 ? 'فروش' : 'برگشت/اصلاح';
          if (subFilter === 'credit' && line.creditRial <= 0) continue;
          if (subFilter === 'debit' && line.debitRial <= 0) continue;
          amountRial = line.creditRial > 0 ? line.creditRial : -line.debitRial;
        } else if (params.reportType === 'expenses') {
          subCategoryFa = matchedRole === 'expense_payroll' ? 'حقوق و دستمزد' : 'سایر هزینه‌ها';
          if (subFilter === 'payroll' && matchedRole !== 'expense_payroll') continue;
          if (subFilter === 'other' && matchedRole !== 'expense_other') continue;
          amountRial = line.debitRial > 0 ? line.debitRial : -line.creditRial;
        } else if (params.reportType === 'bank' || params.reportType === 'cash') {
          if (line.debitRial > 0 && line.creditRial === 0) {
            direction = 'in';
            subCategoryFa = 'دریافت';
            amountRial = line.debitRial;
          } else if (line.creditRial > 0 && line.debitRial === 0) {
            direction = 'out';
            subCategoryFa = 'پرداخت';
            amountRial = line.creditRial;
          } else {
            direction = 'neutral';
            subCategoryFa = 'خنثی';
          }
          if (subFilter === 'in' && direction !== 'in') continue;
          if (subFilter === 'out' && direction !== 'out') continue;
        } else if (params.reportType === 'suppliers' || params.reportType === 'customers') {
          direction = line.debitRial > 0 ? 'in' : line.creditRial > 0 ? 'out' : 'neutral';
          subCategoryFa = line.debitRial > 0 ? 'بدهکار' : 'بستانکار';
          if (subFilter === 'debit' && line.debitRial <= 0) continue;
          if (subFilter === 'credit' && line.creditRial <= 0) continue;
          amountRial = Math.max(line.debitRial, line.creditRial);
        }

        const cp = resolveVoucherLineCounterparty(
          v.lines,
          line,
          ledger.kolRoleSets,
          counterpartyPriorityMap[params.reportType]
        );

        if (search) {
          const hay = [
            v.sanadCode,
            v.refRaw || '',
            line.accountCode,
            line.accountTitle,
            cp.code || '',
            cp.title || '',
            line.sharh || '',
            subCategoryFa,
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(search)) continue;
        }

        const unitPriceRial =
          line.qtyCount && line.qtyCount > 0 ? Math.round(Math.abs(amountRial) / line.qtyCount) : null;

        rows.push({
          radifSerial: line.radifSerial,
          sanadCode: v.sanadCode,
          sanadNumber: v.sanadNumber,
          dateJalali: line.dateJalali || v.docDateJalali,
          refRaw: v.refRaw,
          refCategory: v.refCategory,
          refCategoryLabelFa: v.refCategoryLabelFa,
          roleKey: matchedRole,
          subCategoryFa,
          kolCode: line.kolCode,
          moinCode: line.moinCode,
          accountCode: line.accountCode,
          accountTitle: line.accountTitle,
          counterpartyCode: cp.code,
          counterpartyTitle: cp.title,
          counterpartySource: cp.source,
          quantity: line.qtyCount,
          unitRaw: line.unitRaw,
          unitPriceRial,
          debitRial: line.debitRial,
          creditRial: line.creditRial,
          amountRial,
          direction,
          sharh: line.sharh,
        });

        docSet.add(v.sanadCode);
        totalDebitRial += line.debitRial;
        totalCreditRial += line.creditRial;
        totalAmountRial += amountRial;
        if (direction === 'in') totalInRial += line.debitRial;
        if (direction === 'out') totalOutRial += line.creditRial;

        if (params.reportType === 'purchases') {
          if (matchedRole === 'purchase_raw_material') {
            subAAmount += amountRial;
            subACount++;
          } else {
            subBAmount += amountRial;
            subBCount++;
          }
        } else if (params.reportType === 'expenses') {
          if (matchedRole === 'expense_payroll') {
            subAAmount += amountRial;
            subACount++;
          } else {
            subBAmount += amountRial;
            subBCount++;
          }
        } else if (params.reportType === 'sales') {
          if (line.creditRial > 0) {
            subAAmount += line.creditRial;
            subACount++;
          } else {
            subBAmount += line.debitRial;
            subBCount++;
          }
        } else if (params.reportType === 'suppliers') {
          if (line.creditRial > 0) {
            subAAmount += line.creditRial;
            subACount++;
          } else {
            subBAmount += line.debitRial;
            subBCount++;
          }
        } else {
          if (line.debitRial > 0) {
            subAAmount += line.debitRial;
            subACount++;
          } else {
            subBAmount += line.creditRial;
            subBCount++;
          }
        }

        const entKey = `${line.accountCode}::${line.accountTitle}`;
        const existingEnt = entityMap.get(entKey);
        if (existingEnt) {
          existingEnt.rowCount++;
          existingEnt.totalDebitRial += line.debitRial;
          existingEnt.totalCreditRial += line.creditRial;
          existingEnt.netBalanceRial = existingEnt.totalDebitRial - existingEnt.totalCreditRial;
        } else {
          entityMap.set(entKey, {
            accountCode: line.accountCode,
            accountTitle: line.accountTitle,
            rowCount: 1,
            totalDebitRial: line.debitRial,
            totalCreditRial: line.creditRial,
            netBalanceRial: line.debitRial - line.creditRial,
          });
        }
      }
    }
  }

  rows.sort((a, b) => {
    const da = normalizeJalaliDateKeyForSort(a.dateJalali);
    const db = normalizeJalaliDateKeyForSort(b.dateJalali);
    if (da !== db) return db.localeCompare(da);
    return compareNumericCode(b.sanadCode, a.sanadCode);
  });

  const entitySummaries = Array.from(entityMap.values()).sort(
    (a, b) =>
      Math.max(b.totalDebitRial, b.totalCreditRial) - Math.max(a.totalDebitRial, a.totalCreditRial)
  );

  return {
    branchId: ctx.resolvedBranchId,
    periodId: effectivePeriodId,
    reportType: params.reportType,
    configuredKolCodes,
    needsMappingSetup: configuredKolCodes.length === 0,
    rows: rows.slice(0, limit),
    entitySummaries,
    totals: {
      rowCount: rows.length,
      docCount: docSet.size,
      totalDebitRial,
      totalCreditRial,
      totalAmountRial,
      totalInRial,
      totalOutRial,
      subBucketA: { labelFa: labelA, amountRial: subAAmount, rowCount: subACount },
      subBucketB: { labelFa: labelB, amountRial: subBAmount, rowCount: subBCount },
    },
  };
}

function normalizeJalaliDateKeyForSort(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const en = s
    .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/-/g, '/');
  const m = en.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return en;
  return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
}

function normalizePersianEntityName(raw?: string | null): string {
  return String(raw || '')
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF\u0640]/g, '')
    .replace(/[ي]/g, 'ی')
    .replace(/[ك]/g, 'ک')
    .replace(/[ة]/g, 'ه')
    .replace(/[أإآ]/g, 'ا')
    .replace(/[ؤ]/g, 'و')
    .replace(/[ئ]/g, 'ی')
    .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase()
    .trim();
}

export async function getSamanLedgerPriceWorkspace(params: {
  branchId: string;
  periodId?: string;
  includeAllPeriods?: boolean;
}): Promise<SamanLedgerPriceWorkspaceResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const requestedPeriodId = (params.periodId || '').trim();
  const effectivePeriodId =
    params.includeAllPeriods || requestedPeriodId.toLowerCase() === 'all' ? '' : requestedPeriodId;

  const ledger = await loadPermanentLedgerContext(ctx, effectivePeriodId);
  const rawMatKols = ledger.kolRoles.purchase_raw_material;
  const finProdKols = ledger.kolRoles.purchase_finished_product;
  const needsMappingSetup = rawMatKols.length === 0 && finProdKols.length === 0;

  // Load existing saman_entity_mappings, ERP items/products, external Saman->ERP accounting mappings, and saman_price_history
  type EntityMapRec = {
    id: number;
    samanKind: 'raw_material' | 'finished_product' | 'supplier';
    samanTafsiliId: string;
    samanTafsiliCode: string | null;
    erpTargetType: 'item' | 'product' | 'supplier';
    erpTargetId: string;
    erpTargetName: string | null;
    erpAccountCode: string | null;
    matchMethod: string;
  };
  const mappingsList: EntityMapRec[] = [];
  const approvedKeys = new Set<string>();
  const latestHistoryDateByTarget = new Map<string, string>();

  const [extMappings, erpSubledgers] = await Promise.all([
    listExternalAccountMappings(ctx.resolvedBranchId, 'saman').catch(() => []),
    listSubledgers(ctx.resolvedBranchId).catch(() => []),
  ]);

  if (ctx.pg && ctx.branchPool) {
    const [mRes, hRes] = await Promise.all([
      ctx.branchPool.query(
        `SELECT id, saman_kind, saman_tafsili_id, saman_code, erp_target_type, erp_target_id, erp_target_name,
                erp_account_code, COALESCE(match_method, 'manual') AS match_method
         FROM saman_entity_mappings
         WHERE branch_id = $1 AND saman_kind IN ('raw_material', 'purchased_product', 'finished_product')`,
        [ctx.resolvedBranchId]
      ),
      ctx.branchPool.query(
        `SELECT erp_target_type, erp_target_id, sanad_code, radif_serial, purchase_date_jalali, applied_to_current_price
         FROM saman_price_history
         WHERE branch_id = $1`,
        [ctx.resolvedBranchId]
      ),
    ]);
    for (const r of mRes.rows) {
      const normalizedKind: 'raw_material' | 'finished_product' =
        r.saman_kind === 'raw_material' ? 'raw_material' : 'finished_product';
      mappingsList.push({
        id: Number(r.id),
        samanKind: normalizedKind,
        samanTafsiliId: String(r.saman_tafsili_id),
        samanTafsiliCode: r.saman_code ? String(r.saman_code) : null,
        erpTargetType: r.erp_target_type,
        erpTargetId: String(r.erp_target_id),
        erpTargetName: r.erp_target_name ? String(r.erp_target_name) : null,
        erpAccountCode: r.erp_account_code ? String(r.erp_account_code) : null,
        matchMethod: String(r.match_method || 'manual'),
      });
    }
    for (const h of hRes.rows) {
      approvedKeys.add(`${h.sanad_code}::${h.radif_serial}`);
      if (h.applied_to_current_price && h.purchase_date_jalali) {
        const tk = `${h.erp_target_type}:${h.erp_target_id}`;
        const prev = latestHistoryDateByTarget.get(tk);
        if (
          !prev ||
          normalizeJalaliDateKeyForSort(String(h.purchase_date_jalali)) >
            normalizeJalaliDateKeyForSort(prev)
        ) {
          latestHistoryDateByTarget.set(tk, String(h.purchase_date_jalali));
        }
      }
    }
  } else {
    for (const m of localStore.mappings) {
      if (
        m.branchId === ctx.resolvedBranchId &&
        (m.samanKind === 'raw_material' || m.samanKind === 'purchased_product')
      ) {
        const normalizedKind: 'raw_material' | 'finished_product' =
          m.samanKind === 'raw_material' ? 'raw_material' : 'finished_product';
        mappingsList.push({
          id: m.id,
          samanKind: normalizedKind,
          samanTafsiliId: m.samanTafsiliId,
          samanTafsiliCode: m.samanCode || null,
          erpTargetType: m.erpTargetType,
          erpTargetId: m.erpTargetId,
          erpTargetName: m.erpTargetName || null,
          erpAccountCode: (m as any).erpAccountCode || null,
          matchMethod: String((m as any).matchMethod || 'manual'),
        });
      }
    }
    for (const h of localStore.priceHistory.filter((x) => x.branchId === ctx.resolvedBranchId)) {
      approvedKeys.add(`${h.sanadCode}::${h.radifSerial}`);
      if (h.appliedToCurrentPrice && h.purchaseDateJalali) {
        const tk = `${h.erpTargetType}:${h.erpTargetId}`;
        const prev = latestHistoryDateByTarget.get(tk);
        if (
          !prev ||
          normalizeJalaliDateKeyForSort(h.purchaseDateJalali) > normalizeJalaliDateKeyForSort(prev)
        ) {
          latestHistoryDateByTarget.set(tk, h.purchaseDateJalali);
        }
      }
    }
  }

  // Strict saved mapping lookup: strictly scoped by samanKind and exact tafsiliId or exact normalized samanTafsiliCode
  // (NEVER mixes tafsiliId with numeric codes and NEVER crosses raw_material <-> finished_product!)
  const mappingByKindAndId = new Map<string, EntityMapRec>();
  const mappingByKindAndCode = new Map<string, EntityMapRec>();
  const preferSavedMapping = (existing: EntityMapRec | undefined, incoming: EntityMapRec): EntityMapRec => {
    if (!existing) return incoming;
    const rank = (mm: string) => (mm === 'manual_confirmed' ? 3 : mm === 'manual' ? 2 : 1);
    return rank(incoming.matchMethod) >= rank(existing.matchMethod) ? incoming : existing;
  };
  for (const m of mappingsList) {
    const idKey = `${m.samanKind}::id::${m.samanTafsiliId}`;
    mappingByKindAndId.set(idKey, preferSavedMapping(mappingByKindAndId.get(idKey), m));
    if (m.samanTafsiliCode) {
      const nc = normalizeSamanAccountingCode(m.samanTafsiliCode);
      if (nc) {
        const codeKey = `${m.samanKind}::code::${nc}`;
        mappingByKindAndCode.set(codeKey, preferSavedMapping(mappingByKindAndCode.get(codeKey), m));
      }
    }
  }

  // Build approved external Saman -> ERP subledger accounting code map (e.g. Saman 100100100 -> ERP 100100101)
  const subledgerCodeById = new Map<string, string>();
  for (const sub of erpSubledgers) {
    if (sub && sub.id && sub.code) {
      subledgerCodeById.set(sub.id, String(sub.code).trim());
    }
  }
  const externalSamanToErpCodes = new Map<string, Set<string>>();
  const pushExtCode = (samanKey: string, erpCode: string) => {
    if (!samanKey || !erpCode) return;
    let set = externalSamanToErpCodes.get(samanKey);
    if (!set) {
      set = new Set<string>();
      externalSamanToErpCodes.set(samanKey, set);
    }
    set.add(erpCode);
  };
  for (const em of extMappings) {
    if (em.mappingStatus !== 'approved') continue;
    const extTaf = normalizeSamanAccountingCode(em.externalTafsiliCode || '');
    if (!extTaf) continue;
    const targetSubCode = em.erpSubledgerId ? subledgerCodeById.get(em.erpSubledgerId) : undefined;
    if (!targetSubCode) continue;
    const normErpCode = normalizeSamanAccountingCode(targetSubCode);
    if (!normErpCode) continue;
    pushExtCode(extTaf, normErpCode);
    const numExtTaf = stripLeadingZerosNumeric(extTaf);
    if (numExtTaf) pushExtCode(numExtTaf, normErpCode);
  }

  // Load ERP Items & Products (period-scoped with active-record preference)
  // CRITICAL DOMAIN RULE:
  // - Inventory Items (`Item`): `samanAccountingCode` (if set) or `accountId` IS the Saman accounting code.
  //   NEVER mix `Item.code` (internal warehouse code), NEVER mix Saman internal `radifId`, NEVER strip arbitrary tails (`*:<tail>`).
  // - Sales Products (`Product`): `Product.accountId` is the Sepidar POS code, NOT Saman!
  //   NEVER auto-match Saman codes against `Product.accountId` or `Product.code`.
  const erpItemsMap = new Map<string, Item>();
  const erpProductsMap = new Map<string, Product>();
  const itemsBySamanCodeExact = new Map<string, Item[]>();
  const itemsBySamanCodeNum = new Map<string, Item[]>();
  const itemsByAccountIdExact = new Map<string, Item[]>();
  const itemsByAccountIdNum = new Map<string, Item[]>();
  const itemsByName = new Map<string, Item[]>();

  const pushUniqueRec = <T extends { id: string }>(map: Map<string, T[]>, key: string, rec: T) => {
    if (!key) return;
    const arr = map.get(key) || [];
    if (!arr.some((x) => x.id === rec.id)) {
      arr.push(rec);
      map.set(key, arr);
    }
  };

  const resolvePreferredRecord = <T extends { id: string; isActive?: boolean; periodId?: string }>(
    list: T[]
  ): T | undefined => {
    if (!list || list.length === 0) return undefined;
    if (list.length === 1) return list[0];
    const active = list.filter((x) => x.isActive !== false);
    if (active.length === 1) return active[0];
    const pool = active.length > 0 ? active : list;
    if (effectivePeriodId) {
      const inPeriod = pool.filter((x) => x.periodId === effectivePeriodId);
      if (inPeriod.length === 1) return inPeriod[0];
    }
    return undefined;
  };

  const codesEquivalent = (rawA?: string | null, rawB?: string | null): boolean => {
    const a = normalizeSamanAccountingCode(rawA || '');
    const b = normalizeSamanAccountingCode(rawB || '');
    if (!a || !b) return false;
    if (a === b) return true;
    const na = stripLeadingZerosNumeric(a);
    const nb = stripLeadingZerosNumeric(b);
    return Boolean(na && nb && na === nb);
  };

  if (ctx.pg) {
    const colData = await loadCollectionsFromPg(
      { id: 'saman-pricing', username: 'saman-pricing', role: 'admin', name: 'Saman Pricing' },
      ['items', 'products'],
      ctx.resolvedBranchId,
      effectivePeriodId ? { periodId: effectivePeriodId } : undefined
    );
    const rawItems = (Array.isArray(colData?.collections?.items) ? colData.collections.items : []) as Item[];
    const rawProducts = (Array.isArray(colData?.collections?.products) ? colData.collections.products : []) as Product[];
    const itemsArr = effectivePeriodId
      ? rawItems.filter((it) => !it.periodId || it.periodId === effectivePeriodId)
      : rawItems;
    const productsArr = effectivePeriodId
      ? rawProducts.filter((pr) => !pr.periodId || pr.periodId === effectivePeriodId)
      : rawProducts;

    for (const it of itemsArr) {
      erpItemsMap.set(it.id, it);
      const normSaman = normalizeSamanAccountingCode(it.samanAccountingCode || '');
      if (normSaman) {
        pushUniqueRec(itemsBySamanCodeExact, normSaman, it);
        const numSaman = stripLeadingZerosNumeric(normSaman);
        if (numSaman) pushUniqueRec(itemsBySamanCodeNum, numSaman, it);
      }
      const normAcc = normalizeSamanAccountingCode(it.accountId || '');
      // Only index `accountId` when the item does NOT carry a conflicting explicit `samanAccountingCode`
      if (normAcc && (!normSaman || codesEquivalent(normSaman, normAcc))) {
        pushUniqueRec(itemsByAccountIdExact, normAcc, it);
        const numAcc = stripLeadingZerosNumeric(normAcc);
        if (numAcc) pushUniqueRec(itemsByAccountIdNum, numAcc, it);
      }
      const normName = normalizePersianEntityName(it.name);
      if (normName) pushUniqueRec(itemsByName, normName, it);
    }
    for (const pr of productsArr) {
      erpProductsMap.set(pr.id, pr);
    }
  }

  const lookupItemByExactCode = (
    rawCode: string
  ): { item: Item; source: 'auto_saman_code' | 'auto_erp_account' } | null => {
    const nc = normalizeSamanAccountingCode(rawCode);
    if (!nc) return null;
    const numC = stripLeadingZerosNumeric(nc);

    // Priority 1: Explicit Item.samanAccountingCode
    const hitSamanExact = resolvePreferredRecord(itemsBySamanCodeExact.get(nc) || []);
    if (hitSamanExact) return { item: hitSamanExact, source: 'auto_saman_code' };
    if (numC && numC !== nc) {
      const hitSamanNum = resolvePreferredRecord(itemsBySamanCodeNum.get(numC) || []);
      if (hitSamanNum) return { item: hitSamanNum, source: 'auto_saman_code' };
    }

    // Priority 2: Item.accountId (which is the Saman accounting code on Inventory Items)
    const hitAccExact = resolvePreferredRecord(itemsByAccountIdExact.get(nc) || []);
    if (hitAccExact) return { item: hitAccExact, source: 'auto_erp_account' };
    if (numC && numC !== nc) {
      const hitAccNum = resolvePreferredRecord(itemsByAccountIdNum.get(numC) || []);
      if (hitAccNum) return { item: hitAccNum, source: 'auto_erp_account' };
    }

    return null;
  };

  const lookupItemViaExternalMapping = (rawSamanCode: string): Item | null => {
    const nc = normalizeSamanAccountingCode(rawSamanCode);
    if (!nc) return null;
    const numC = stripLeadingZerosNumeric(nc);
    const mappedCodes = new Set<string>();
    const s1 = externalSamanToErpCodes.get(nc);
    if (s1) s1.forEach((c) => mappedCodes.add(c));
    if (numC) {
      const s2 = externalSamanToErpCodes.get(numC);
      if (s2) s2.forEach((c) => mappedCodes.add(c));
    }
    if (mappedCodes.size === 0) return null;
    const found: Item[] = [];
    for (const erpCode of mappedCodes) {
      const hit = lookupItemByExactCode(erpCode);
      if (hit && !found.some((x) => x.id === hit.item.id)) {
        found.push(hit.item);
      }
    }
    return resolvePreferredRecord(found) || null;
  };

  const isCodeMismatchForTarget = (
    samanAccountingCodeRaw: string,
    targetItem?: Item,
    targetProduct?: Product
  ): boolean => {
    const normSaman = normalizeSamanAccountingCode(samanAccountingCodeRaw);
    if (!normSaman) return false;
    const numSaman = stripLeadingZerosNumeric(normSaman);

    const allowedExternalErpCodes = new Set<string>();
    const s1 = externalSamanToErpCodes.get(normSaman);
    if (s1) s1.forEach((c) => allowedExternalErpCodes.add(c));
    if (numSaman) {
      const s2 = externalSamanToErpCodes.get(numSaman);
      if (s2) s2.forEach((c) => allowedExternalErpCodes.add(c));
    }

    const checkItem = (it: Item): boolean => {
      if (codesEquivalent(normSaman, it.samanAccountingCode)) return false;
      if (!it.samanAccountingCode && codesEquivalent(normSaman, it.accountId)) return false;
      if (it.samanAccountingCode && codesEquivalent(normSaman, it.accountId)) return false;
      for (const extCode of allowedExternalErpCodes) {
        if (codesEquivalent(extCode, it.samanAccountingCode) || codesEquivalent(extCode, it.accountId)) {
          return false;
        }
      }
      return true;
    };

    if (targetItem) {
      return checkItem(targetItem);
    }
    if (targetProduct) {
      if (targetProduct.linkedItemId && erpItemsMap.has(targetProduct.linkedItemId)) {
        return checkItem(erpItemsMap.get(targetProduct.linkedItemId)!);
      }
      // Product.accountId is Sepidar code (not Saman), so an unlinked product matched by old bug is a mismatch
      return true;
    }
    return true;
  };

  const candidateMap = new Map<string, SamanLedgerMatchCandidate>();
  const proposals: SamanLedgerPriceProposal[] = [];

  if (!needsMappingSetup) {
    for (const v of ledger.vouchers) {
      for (const line of v.lines) {
        if (!line.kolCode || line.debitRial <= 0) continue;
        let samanKind: 'raw_material' | 'finished_product' | null = null;
        if (ledger.kolRoleSets.purchase_raw_material.has(line.kolCode)) {
          samanKind = 'raw_material';
        } else if (ledger.kolRoleSets.purchase_finished_product.has(line.kolCode)) {
          samanKind = 'finished_product';
        }
        if (!samanKind) continue;

        const tafsiliId = line.radifId || line.accountCode;
        // True Saman accounting code (prefer explicit tafsiliCode; NEVER mix internal radifId unless tafsiliCode is genuinely absent)
        const realSamanCode = line.tafsiliCode ? String(line.tafsiliCode).trim() : '';
        const tafsiliCode = realSamanCode || line.accountCode;
        const normCode = normalizeSamanAccountingCode(realSamanCode || line.accountCode);

        const rawExplicitMap =
          mappingByKindAndId.get(`${samanKind}::id::${tafsiliId}`) ||
          (normCode ? mappingByKindAndCode.get(`${samanKind}::code::${normCode}`) : undefined);

        // Verify saved target still exists in ERP so stale/deleted targets don't ghost-match
        const explicitMap =
          rawExplicitMap &&
          ((rawExplicitMap.erpTargetType === 'item' && erpItemsMap.has(rawExplicitMap.erpTargetId)) ||
            (rawExplicitMap.erpTargetType === 'product' && erpProductsMap.has(rawExplicitMap.erpTargetId)))
            ? rawExplicitMap
            : undefined;

        let matchedType: 'item' | 'product' | null = null;
        let matchedItem: Item | undefined;
        let matchedProduct: Product | undefined;
        let mappingId: number | null = null;
        let matchSource: SamanLedgerMatchCandidate['matchSource'] = 'unmatched';
        let codeMismatch = false;

        let suggestedErpType: 'item' | 'product' | null = null;
        let suggestedErpId: string | null = null;
        let suggestedErpName: string | null = null;
        let suggestedErpCode: string | null = null;
        let suggestedReason: string | null = null;

        if (explicitMap) {
          mappingId = explicitMap.id;
          matchSource = explicitMap.matchMethod === 'auto' ? 'auto_saved' : 'manual_mapping';
          if (explicitMap.erpTargetType === 'item') {
            matchedType = 'item';
            matchedItem = erpItemsMap.get(explicitMap.erpTargetId);
          } else if (explicitMap.erpTargetType === 'product') {
            matchedType = 'product';
            matchedProduct = erpProductsMap.get(explicitMap.erpTargetId);
          }
          codeMismatch = isCodeMismatchForTarget(tafsiliCode, matchedItem, matchedProduct);
        } else {
          // Strict deterministic code matching against ERP Inventory Items (`Item`) ONLY
          // (Both `raw_material` and `finished_product` purchases match against `Item.samanAccountingCode` / `Item.accountId`)
          const lookupCode = realSamanCode || (line.accountCode && line.accountCode !== '—' ? line.accountCode : '');
          const exactHit = lookupCode ? lookupItemByExactCode(lookupCode) : null;
          if (exactHit) {
            matchedItem = exactHit.item;
            matchedType = 'item';
            matchSource = exactHit.source;
            codeMismatch = false;
          } else if (lookupCode) {
            const extHit = lookupItemViaExternalMapping(lookupCode);
            if (extHit) {
              matchedItem = extHit;
              matchedType = 'item';
              matchSource = 'external_account_mapping';
              codeMismatch = false;
            }
          }

          // Option A: NEVER auto-match by name! Only surface as a confirmable suggestion when unmatched.
          if (!matchedItem) {
            const normTitle = normalizePersianEntityName(line.accountTitle);
            if (normTitle && normTitle.length >= 2) {
              const nameMatches = itemsByName.get(normTitle) || [];
              if (nameMatches.length > 0) {
                const withoutConflictingCode = nameMatches.filter(
                  (it) => !normalizeSamanAccountingCode(it.samanAccountingCode || it.accountId || '')
                );
                const preferredSuggestion =
                  resolvePreferredRecord(withoutConflictingCode) || resolvePreferredRecord(nameMatches);
                if (preferredSuggestion) {
                  const sugCode =
                    preferredSuggestion.samanAccountingCode || preferredSuggestion.accountId || null;
                  const hasConflictingCode = Boolean(
                    sugCode && normCode && !codesEquivalent(normCode, sugCode)
                  );
                  suggestedErpType = 'item';
                  suggestedErpId = preferredSuggestion.id;
                  suggestedErpName = preferredSuggestion.name;
                  suggestedErpCode = sugCode;
                  suggestedReason = hasConflictingCode
                    ? 'تشابه نام دقیق (کد حسابداری متفاوت — نیازمند تأیید دستی)'
                    : 'تشابه نام دقیق (کالای ERP بدون کد حسابداری)';
                }
              }
            }
          }
        }

        const candKey = `${samanKind}::${tafsiliId}`;
        const qty = line.qtyCount && line.qtyCount > 0 ? line.qtyCount : 0;
        const unitPrice = qty > 0 ? Math.round(line.debitRial / qty) : null;
        const existingCand = candidateMap.get(candKey);
        if (existingCand) {
          existingCand.rowCount++;
          existingCand.totalQuantity += qty;
          existingCand.totalAmountRial += line.debitRial;
          if (
            line.dateJalali &&
            (!existingCand.lastDateJalali ||
              normalizeJalaliDateKeyForSort(line.dateJalali) >=
                normalizeJalaliDateKeyForSort(existingCand.lastDateJalali))
          ) {
            existingCand.lastDateJalali = line.dateJalali;
            if (unitPrice !== null) existingCand.lastUnitPriceRial = unitPrice;
          }
        } else {
          candidateMap.set(candKey, {
            samanKind,
            samanTafsiliId: tafsiliId,
            samanTafsiliCode: tafsiliCode,
            samanTafsiliName: line.accountTitle,
            kolCode: line.kolCode,
            rowCount: 1,
            totalQuantity: qty,
            totalAmountRial: line.debitRial,
            lastDateJalali: line.dateJalali,
            lastUnitPriceRial: unitPrice,
            unitRaw: line.unitRaw,
            mappedErpType: matchedType,
            mappedErpId: matchedItem?.id || matchedProduct?.id || explicitMap?.erpTargetId || null,
            mappedErpName: matchedItem?.name || matchedProduct?.name || explicitMap?.erpTargetName || null,
            mappedErpCode:
              matchedItem?.samanAccountingCode ||
              matchedItem?.accountId ||
              matchedProduct?.accountId ||
              null,
            mappedErpAccountId: matchedItem?.accountId || matchedProduct?.accountId || null,
            mappedErpSamanCode: matchedItem?.samanAccountingCode || null,
            mappingId,
            matchSource,
            codeMismatch,
            suggestedErpType,
            suggestedErpId,
            suggestedErpName,
            suggestedErpCode,
            suggestedReason,
          });
        }

        // Build price proposal for matched items/products with valid qty > 0
        if (qty > 0 && unitPrice && unitPrice > 0 && (matchedItem || matchedProduct || explicitMap)) {
          const rowKey = `${v.sanadCode}::${line.radifSerial}`;
          const alreadyApproved = approvedKeys.has(rowKey);
          const cp = resolveVoucherLineCounterparty(v.lines, line, ledger.kolRoleSets, [
            'supplier',
            'bank',
            'cash',
          ]);

          const erpTargetType: 'item' | 'product' =
            matchedItem
              ? 'item'
              : matchedProduct
              ? 'product'
              : explicitMap!.erpTargetType === 'product'
              ? 'product'
              : 'item';
          const erpTargetId = matchedItem ? matchedItem.id : matchedProduct ? matchedProduct.id : explicitMap!.erpTargetId;
          const erpTargetName = matchedItem
            ? matchedItem.name
            : matchedProduct
            ? matchedProduct.name
            : explicitMap!.erpTargetName || line.accountTitle;
          const erpAccountId = matchedItem
            ? matchedItem.samanAccountingCode || matchedItem.accountId || ''
            : matchedProduct
            ? matchedProduct.accountId || ''
            : '';
          const erpSupplyType = matchedProduct ? resolveProductSupplyType(matchedProduct) : null;
          const linkedItemId = matchedProduct?.linkedItemId || null;

          const currentErpPriceRial = matchedItem
            ? Math.round(Number(matchedItem.price || 0))
            : matchedProduct
            ? Math.round(Number(matchedProduct.purchaseCost || 0))
            : 0;
          const currentErpPriceDate =
            latestHistoryDateByTarget.get(`${erpTargetType}:${erpTargetId}`) ||
            (matchedItem as any)?.lastPurchaseDate ||
            null;

          const diffRial = unitPrice - currentErpPriceRial;
          const diffPercent =
            currentErpPriceRial > 0 ? Math.round((diffRial / currentErpPriceRial) * 1000) / 10 : null;

          const isOlderThanCurrent = Boolean(
            currentErpPriceDate &&
              line.dateJalali &&
              compareJalaliDates(line.dateJalali, currentErpPriceDate) === -1
          );

          const warnings: string[] = [];
          if (erpSupplyType === 'produced') {
            warnings.push('این محصول «تولیدی» است و قیمت خرید مستقیم روی آن اعمال نمی‌شود.');
          }
          if (isOlderThanCurrent) {
            warnings.push(`تاریخ این سند (${line.dateJalali}) قدیمی‌تر از آخرین قیمت تأییدشده (${currentErpPriceDate}) است.`);
          }
          if (codeMismatch) {
            warnings.push('کد حسابداری سامان با کد حسابداری کالای ERP متفاوت است — پیش از تأیید قیمت، تطبیق کالا را بررسی کنید.');
          }

          proposals.push({
            rowKey,
            sanadCode: v.sanadCode,
            radifSerial: line.radifSerial,
            samanKind,
            erpTargetType,
            erpTargetId,
            erpTargetName,
            erpAccountId,
            erpSupplyType,
            linkedItemId,
            currentErpPriceRial,
            currentErpPriceDate,
            proposedPriceRial: unitPrice,
            diffRial,
            diffPercent,
            jalaliDate: line.dateJalali,
            sanadRef: v.refRaw,
            counterpartyCode: cp.code,
            counterpartyTitle: cp.title,
            quantity: qty,
            amountRial: line.debitRial,
            unitRaw: line.unitRaw,
            alreadyApproved,
            isOlderThanCurrent,
            warnings,
            canAutoApproveCleanly: !alreadyApproved && warnings.length === 0,
          });
        }
      }
    }
  }

  // Sort candidates and proposals consistently by Jalali date descending
  const candidates = Array.from(candidateMap.values()).sort((a, b) => {
    const da = normalizeJalaliDateKeyForSort(a.lastDateJalali);
    const db = normalizeJalaliDateKeyForSort(b.lastDateJalali);
    if (db !== da) return db.localeCompare(da);
    return b.totalAmountRial - a.totalAmountRial;
  });

  proposals.sort((a, b) => {
    const da = normalizeJalaliDateKeyForSort(a.jalaliDate);
    const db = normalizeJalaliDateKeyForSort(b.jalaliDate);
    if (db !== da) return db.localeCompare(da);
    if (a.alreadyApproved !== b.alreadyApproved) return a.alreadyApproved ? 1 : -1;
    return String(b.sanadCode || '').localeCompare(String(a.sanadCode || ''), undefined, { numeric: true });
  });

  const matchedCandidates = candidates.filter((c) => Boolean(c.mappedErpId)).length;
  const mismatchedCandidates = candidates.filter((c) => Boolean(c.mappedErpId && c.codeMismatch)).length;
  const suggestedCandidates = candidates.filter((c) => Boolean(!c.mappedErpId && c.suggestedErpId)).length;
  const alreadyApprovedCount = proposals.filter((p) => p.alreadyApproved).length;

  return {
    branchId: ctx.resolvedBranchId,
    periodId: effectivePeriodId,
    configuredPurchaseKols: {
      rawMaterial: rawMatKols,
      finishedProduct: finProdKols,
    },
    needsMappingSetup,
    candidates,
    proposals,
    summary: {
      totalCandidates: candidates.length,
      matchedCandidates,
      unmatchedCandidates: candidates.length - matchedCandidates,
      mismatchedCandidates,
      suggestedCandidates,
      pendingProposals: proposals.length - alreadyApprovedCount,
      alreadyApprovedCount,
    },
  };
}

export async function rematchSamanLedgerMappings(params: {
  branchId: string;
  periodId?: string;
  includeAllPeriods?: boolean;
  installationId?: string;
  purgeMismatched?: boolean;
  actor: AuthUserLike;
}): Promise<{
  totalCandidates: number;
  matchedCandidates: number;
  unmatchedCandidates: number;
  mismatchedCandidates: number;
  suggestedCandidates: number;
  newlyPersistedCount: number;
  purgedCount: number;
  stagingRematchedCount: number;
}> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const purgeMismatched = params.purgeMismatched !== false;
  let purgedCount = 0;

  // Step 1: Identify and purge stale auto mappings and (if requested) legacy mismatched mappings
  // NOTE: Deliberate user-confirmed exceptions saved with match_method = 'manual_confirmed' are always preserved!
  const beforeWorkspace = await getSamanLedgerPriceWorkspace({
    branchId: params.branchId,
    periodId: params.periodId,
    includeAllPeriods: params.includeAllPeriods,
  });

  const idsToPurge = new Set<number>();
  for (const cand of beforeWorkspace.candidates) {
    if (!cand.mappingId) continue;
    if (cand.matchSource === 'auto_saved') {
      idsToPurge.add(cand.mappingId);
    } else if (purgeMismatched && cand.codeMismatch) {
      idsToPurge.add(cand.mappingId);
    }
  }

  if (ctx.pg && ctx.branchPool) {
    if (idsToPurge.size > 0) {
      const idArr = Array.from(idsToPurge);
      // Preserve explicitly confirmed manual exceptions (`match_method = 'manual_confirmed'`)
      const delRes = await ctx.branchPool.query(
        `DELETE FROM saman_entity_mappings
         WHERE branch_id = $1
           AND id = ANY($2::int[])
           AND COALESCE(match_method, 'manual') <> 'manual_confirmed'`,
        [ctx.resolvedBranchId, idArr]
      );
      purgedCount += delRes.rowCount || 0;
    }
  } else if (idsToPurge.size > 0) {
    const beforeLen = localStore.mappings.length;
    localStore.mappings = localStore.mappings.filter((m) => {
      if (m.branchId !== ctx.resolvedBranchId) return true;
      if (!idsToPurge.has(m.id)) return true;
      if (String((m as any).matchMethod || 'manual') === 'manual_confirmed') return true;
      return false;
    });
    purgedCount += beforeLen - localStore.mappings.length;
  }

  // Step 2: Re-evaluate cleanly with the deterministic Saman accounting-code rules
  const workspace = await getSamanLedgerPriceWorkspace({
    branchId: params.branchId,
    periodId: params.periodId,
    includeAllPeriods: params.includeAllPeriods,
  });

  // Step 3: Persist newly auto-matched items with matchMethod = 'auto' (NEVER 'manual_confirmed')
  let newlyPersistedCount = 0;
  const effectivePeriod = params.includeAllPeriods ? '' : String(params.periodId || '').trim();
  const installationId = String(params.installationId || 'default').trim() || 'default';

  for (const cand of workspace.candidates) {
    if (
      cand.mappedErpId &&
      cand.mappedErpType &&
      !cand.mappingId &&
      cand.matchSource &&
      cand.matchSource !== 'unmatched' &&
      !cand.codeMismatch
    ) {
      try {
        await saveSamanEntityMapping({
          branchId: params.branchId,
          installationId,
          periodId: effectivePeriod,
          samanKind: cand.samanKind === 'finished_product' ? 'purchased_product' : 'raw_material',
          samanTafsiliId: cand.samanTafsiliId,
          samanCode: cand.samanTafsiliCode,
          samanName: cand.samanTafsiliName,
          samanUnit: cand.unitRaw || undefined,
          conversionFactor: 1,
          erpTargetType: cand.mappedErpType,
          erpTargetId: cand.mappedErpId,
          erpTargetName: cand.mappedErpName || cand.samanTafsiliName,
          erpAccountCode: cand.mappedErpCode || undefined,
          matchMethod: 'auto',
          actor: params.actor,
        });
        newlyPersistedCount++;
      } catch {
        // Ignore single-row conflict so remaining matches still persist
      }
    }
  }

  let stagingRematchedCount = 0;
  try {
    const stRes = await rematchSamanStagingRecords({
      branchId: params.branchId,
      periodId: effectivePeriod,
      actor: params.actor,
    });
    stagingRematchedCount = Number(stRes?.matchedEntitiesCount || 0);
  } catch {
    // Staging table may not exist or have no rows in pure 6-table ledger mode
  }

  await logSamanAudit({
    branchId: params.branchId,
    action: 'ledger_rematch',
    actorUsername: params.actor.username,
    actorFullName: params.actor.fullName || null,
    status: 'success',
    message: `تطبیق مجدد کالاهای سامان با ERP اجرا شد: ${workspace.summary.matchedCandidates} از ${workspace.summary.totalCandidates} کالا تطبیق یافت (${purgedCount} نگاشت مغایر/قدیمی پاکسازی و ${newlyPersistedCount} تطبیق جدید ثبت شد).`,
  }).catch(() => {});

  return {
    totalCandidates: workspace.summary.totalCandidates,
    matchedCandidates: workspace.summary.matchedCandidates,
    unmatchedCandidates: workspace.summary.unmatchedCandidates,
    mismatchedCandidates: workspace.summary.mismatchedCandidates || 0,
    suggestedCandidates: workspace.summary.suggestedCandidates || 0,
    newlyPersistedCount,
    purgedCount,
    stagingRematchedCount,
  };
}

export async function approveSamanLedgerPrices(params: {
  branchId: string;
  periodId: string;
  rowKeys: string[];
  allowOlderPriceOverwrite?: boolean;
  actor: AuthUserLike;
  ipAddress?: string;
}): Promise<SamanLedgerApprovePricesResult> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const actorName = params.actor.fullName || params.actor.username || 'admin';
  const selectedSet = new Set((params.rowKeys || []).map((k) => String(k).trim()).filter(Boolean));
  if (selectedSet.size === 0) {
    return { approvedCount: 0, historyRecordedCount: 0, erpPricesUpdated: [], skipped: [] };
  }

  const workspace = await getSamanLedgerPriceWorkspace({
    branchId: ctx.resolvedBranchId,
    periodId: params.periodId,
  });

  const targetProposals = workspace.proposals
    .filter((p) => selectedSet.has(p.rowKey))
    .sort((a, b) => (a.jalaliDate || '').localeCompare(b.jalaliDate || ''));

  const erpItemsMap = new Map<string, Item>();
  const erpProductsMap = new Map<string, Product>();
  if (ctx.pg) {
    const colData = await loadCollectionsFromPg(
      { id: 'saman-pricing', username: params.actor.username, role: 'admin', name: params.actor.fullName || params.actor.username },
      ['items', 'products'],
      ctx.resolvedBranchId
    );
    for (const it of (Array.isArray(colData?.collections?.items) ? colData.collections.items : []) as Item[]) {
      erpItemsMap.set(it.id, it);
    }
    for (const pr of (Array.isArray(colData?.collections?.products) ? colData.collections.products : []) as Product[]) {
      erpProductsMap.set(pr.id, pr);
    }
  }

  const updatedItemsMap = new Map<string, Item>();
  const updatedProductsMap = new Map<string, Product>();
  const erpPricesUpdated: SamanLedgerApprovePricesResult['erpPricesUpdated'] = [];
  const skipped: Array<{ rowKey: string; reason: string }> = [];
  let approvedCount = 0;
  let historyRecordedCount = 0;

  for (const p of targetProposals) {
    if (p.erpSupplyType === 'produced') {
      skipped.push({ rowKey: p.rowKey, reason: 'محصول تولیدی است و قیمت خرید مستقیم روی آن اعمال نمی‌شود.' });
      continue;
    }

    const parsedDate = p.jalaliDate ? parseSamanRadifDate(p.jalaliDate, 'jalali_slash') : null;
    const applyCurrent = !p.isOlderThanCurrent || Boolean(params.allowOlderPriceOverwrite);

    let effectiveType: 'item' | 'product' = p.erpTargetType;
    let effectiveId = p.erpTargetId;
    let effectiveName = p.erpTargetName;
    let effectiveAccountId = p.erpAccountId;

    if (p.erpTargetType === 'product' && p.linkedItemId && erpItemsMap.has(p.linkedItemId)) {
      const linked = erpItemsMap.get(p.linkedItemId)!;
      effectiveType = 'item';
      effectiveId = linked.id;
      effectiveName = linked.name;
      effectiveAccountId = linked.accountId || effectiveAccountId;
    }

    if (applyCurrent) {
      if (effectiveType === 'item') {
        const it = updatedItemsMap.get(effectiveId) || erpItemsMap.get(effectiveId);
        if (it) {
          const oldPrice = Math.round(Number(it.price || 0));
          const updatedItem: Item = { ...it, price: p.proposedPriceRial };
          updatedItemsMap.set(effectiveId, updatedItem);
          erpPricesUpdated.push({
            erpTargetType: 'item',
            erpTargetId: effectiveId,
            erpTargetName: effectiveName,
            oldPriceRial: oldPrice,
            newPriceRial: p.proposedPriceRial,
            purchaseDateJalali: p.jalaliDate,
          });
        }
      } else {
        const pr = updatedProductsMap.get(effectiveId) || erpProductsMap.get(effectiveId);
        if (pr) {
          const oldPrice = Math.round(Number(pr.purchaseCost || 0));
          const updatedProduct: Product = { ...pr, purchaseCost: p.proposedPriceRial };
          updatedProductsMap.set(effectiveId, updatedProduct);
          erpPricesUpdated.push({
            erpTargetType: 'product',
            erpTargetId: effectiveId,
            erpTargetName: effectiveName,
            oldPriceRial: oldPrice,
            newPriceRial: p.proposedPriceRial,
            purchaseDateJalali: p.jalaliDate,
          });
        }
      }
    }

    const itemKind = p.samanKind === 'raw_material' ? 'raw_material' : 'purchased_product';
    const historyPeriodId = params.periodId || 'all';
    if (ctx.pg && ctx.branchPool) {
      const ins = await ctx.branchPool.query(
        `INSERT INTO saman_price_history (
           source, branch_id, period_id, staging_id, erp_target_type, erp_target_id,
           erp_target_name, erp_account_id, item_kind, unit_price_rial,
           purchase_date_jalali, jalali_year, jalali_month, sanad_code, radif_serial,
           purchase_number, sanad_ref, supplier_code, supplier_name, matched_erp_supplier_id,
           quantity, amount_rial, unit_label, applied_to_current_price, approved_by, approved_at,
           source_status, notes
         ) VALUES (
           'saman', $1, $2, NULL, $3, $4,
           $5, $6, $7, $8,
           $9, $10, $11, $12, $13,
           NULL, $14, $15, $16, NULL,
           $17, $18, $19, $20, $21, NOW(),
           'approved', $22
         )
         ON CONFLICT (branch_id, period_id, erp_target_type, erp_target_id, sanad_code, radif_serial)
         DO UPDATE SET
           unit_price_rial = EXCLUDED.unit_price_rial,
           applied_to_current_price = saman_price_history.applied_to_current_price OR EXCLUDED.applied_to_current_price,
           approved_by = EXCLUDED.approved_by,
           approved_at = NOW()`,
        [
          ctx.resolvedBranchId,
          historyPeriodId,
          effectiveType,
          effectiveId,
          effectiveName,
          effectiveAccountId || null,
          itemKind,
          p.proposedPriceRial,
          p.jalaliDate,
          parsedDate?.jalaliYear ?? null,
          parsedDate?.jalaliMonth ?? null,
          p.sanadCode,
          p.radifSerial,
          p.sanadRef,
          p.counterpartyCode,
          p.counterpartyTitle,
          p.quantity,
          p.amountRial,
          p.unitRaw,
          applyCurrent,
          actorName,
          applyCurrent ? 'تأیید قیمت از اسناد دائم سامان و اعمال در شناسنامه کالا' : 'ثبت در تاریخچه قیمت (سند قدیمی‌تر از قیمت جاری)',
        ]
      );
      if ((ins.rowCount || 0) > 0) historyRecordedCount++;
    } else {
      const existsIdx = localStore.priceHistory.findIndex(
        (h) =>
          h.branchId === ctx.resolvedBranchId &&
          h.periodId === historyPeriodId &&
          h.erpTargetType === effectiveType &&
          h.erpTargetId === effectiveId &&
          h.sanadCode === p.sanadCode &&
          h.radifSerial === p.radifSerial
      );
      const rec: SamanPriceHistoryRecord = {
        id: existsIdx >= 0 ? localStore.priceHistory[existsIdx].id : nextLocalId(),
        source: SAMAN_SOURCE_ID,
        branchId: ctx.resolvedBranchId,
        periodId: historyPeriodId,
        erpTargetType: effectiveType,
        erpTargetId: effectiveId,
        erpTargetName: effectiveName,
        erpAccountId: effectiveAccountId || null,
        itemKind,
        unitPriceRial: p.proposedPriceRial,
        purchaseDateJalali: p.jalaliDate,
        jalaliYear: parsedDate?.jalaliYear ?? null,
        jalaliMonth: parsedDate?.jalaliMonth ?? null,
        sanadCode: p.sanadCode,
        radifSerial: p.radifSerial,
        purchaseNumber: null,
        sanadRef: p.sanadRef,
        supplierCode: p.counterpartyCode,
        supplierName: p.counterpartyTitle,
        matchedErpSupplierId: null,
        quantity: p.quantity,
        amountRial: p.amountRial,
        unitLabel: p.unitRaw,
        appliedToCurrentPrice: applyCurrent,
        approvedBy: actorName,
        approvedAt: new Date().toISOString(),
        sourceStatus: 'approved',
        notes: applyCurrent ? 'تأیید قیمت از اسناد دائم سامان' : 'ثبت در تاریخچه قیمت',
      };
      if (existsIdx >= 0) localStore.priceHistory[existsIdx] = rec;
      else localStore.priceHistory.push(rec);
      historyRecordedCount++;
    }

    approvedCount++;
  }

  if (ctx.pg && (updatedItemsMap.size > 0 || updatedProductsMap.size > 0)) {
    const recordPatches: Record<
      string,
      { upserts: Array<{ id: string; periodId?: string; data: Record<string, unknown> }>; deletes: string[] }
    > = {};
    if (updatedItemsMap.size > 0) {
      recordPatches.items = {
        upserts: Array.from(updatedItemsMap.values()).map((it) => ({
          id: it.id,
          periodId: it.periodId,
          data: it as unknown as Record<string, unknown>,
        })),
        deletes: [],
      };
    }
    if (updatedProductsMap.size > 0) {
      recordPatches.products = {
        upserts: Array.from(updatedProductsMap.values()).map((pr) => ({
          id: pr.id,
          periodId: pr.periodId,
          data: pr as unknown as Record<string, unknown>,
        })),
        deletes: [],
      };
    }
    const syncRes = await syncCollectionsDeltaToPg(
      params.actor,
      {},
      {},
      params.ipAddress,
      recordPatches,
      ctx.resolvedBranchId
    );
    if (!syncRes.ok) {
      throw new Error(syncRes.error || 'خطا در به‌روزرسانی قیمت جاری در جداول ERP.');
    }
  }

  await logSamanAudit({
    branchId: ctx.resolvedBranchId,
    periodId: params.periodId,
    action: 'ledger_prices_approved',
    actorUsername: params.actor.username || 'admin',
    actorFullName: actorName,
    status: skipped.length > 0 ? 'warning' : 'success',
    message: `تعداد ${approvedCount} قیمت خرید از اسناد دائم سامان تأیید شد (${erpPricesUpdated.length} بروزرسانی قیمت شناسنامه کالا، ${historyRecordedCount} ثبت تاریخچه).`,
    details: { approvedCount, erpPricesUpdatedCount: erpPricesUpdated.length, skipped },
  });

  return { approvedCount, historyRecordedCount, erpPricesUpdated, skipped };
}

function getJalaliMonthDaysCount(year: number, month: number): number {
  if (month <= 6) return 31;
  if (month <= 11) return 30;
  // Approximate standard Esfand leap year check (matches Jalali 33-year cycle)
  const mod = year % 33;
  const isLeap = [1, 5, 9, 13, 17, 22, 26, 30].includes(mod);
  return isLeap ? 30 : 29;
}

/**
 * Returns permanent Saman payroll vouchers, `expense_payroll` lines, and Saman personnel directory
 * for the requested Jalali year/month so the ERP can run both monthly aggregate and per-person comparisons.
 */
export async function getSamanPayrollLedgerSummary(params: {
  branchId: string;
  periodId?: string;
  includeAllPeriods?: boolean;
  year: number;
  month: number;
}): Promise<SamanPayrollLedgerSummaryResponse> {
  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const effectivePeriodId = params.includeAllPeriods ? '' : String(params.periodId || '').trim();
  const yr = Math.round(Number(params.year));
  const mo = Math.round(Number(params.month));
  const padMo = String(mo).padStart(2, '0');
  const maxDay = getJalaliMonthDaysCount(yr, mo);
  const dateFrom = `${yr}/${padMo}/01`;
  const dateTo = `${yr}/${padMo}/${String(maxDay).padStart(2, '0')}`;

  const [ledger, personelResp] = await Promise.all([
    loadPermanentLedgerContext(ctx, effectivePeriodId),
    listSamanPersonelReport({ branchId: ctx.resolvedBranchId }),
  ]);

  const expensePayrollKolSet = ledger.kolRoleSets.expense_payroll;
  const configuredExpensePayrollKols = Array.from(expensePayrollKolSet).sort();

  const vouchers: SamanPayrollDocSummary[] = [];
  const lines: SamanPayrollVoucherLineSummary[] = [];

  let debitTotal = 0;
  let creditTotal = 0;
  let expensePayrollDebitTotal = 0;
  let expensePayrollCreditTotal = 0;
  let payrollDocsOtherMonthsCount = 0;
  let anyPayrollRefDocs = false;

  for (const v of ledger.vouchers) {
    const isPayrollRefDoc = v.refCategory === 'payroll';
    const hasExpensePayrollLine = v.lines.some((l) => Boolean(l.kolCode && expensePayrollKolSet.has(l.kolCode)));
    if (!isPayrollRefDoc && !hasExpensePayrollLine) continue;

    if (isPayrollRefDoc) anyPayrollRefDocs = true;

    let inMonth = false;
    if (v.docDateJalali) {
      const cmpFrom = compareJalaliDates(v.docDateJalali, dateFrom);
      const cmpTo = compareJalaliDates(v.docDateJalali, dateTo);
      if (cmpFrom !== null && cmpTo !== null) {
        inMonth = cmpFrom >= 0 && cmpTo <= 0;
      }
    }
    if (!inMonth) {
      // Also check individual line dates
      inMonth = v.lines.some((l) => {
        if (!l.dateJalali) return false;
        const c1 = compareJalaliDates(l.dateJalali, dateFrom);
        const c2 = compareJalaliDates(l.dateJalali, dateTo);
        return c1 !== null && c2 !== null && c1 >= 0 && c2 <= 0;
      });
    }

    if (!inMonth) {
      payrollDocsOtherMonthsCount++;
      continue;
    }

    let docDebit = 0;
    let docCredit = 0;
    let docExpDebit = 0;
    let docExpCredit = 0;

    for (const l of v.lines) {
      const isExpKol = Boolean(l.kolCode && expensePayrollKolSet.has(l.kolCode));
      docDebit += l.debitRial;
      docCredit += l.creditRial;
      if (isExpKol) {
        docExpDebit += l.debitRial;
        docExpCredit += l.creditRial;
      }

      lines.push({
        radifSerial: l.radifSerial,
        sanadCode: v.sanadCode,
        sanadNumber: v.sanadNumber,
        dateJalali: l.dateJalali || v.docDateJalali,
        refRaw: v.refRaw,
        refCategory: v.refCategory,
        kolCode: l.kolCode,
        moinCode: l.moinCode,
        tafsiliId: l.radifId,
        tafsiliCode: l.tafsiliCode,
        accountTitle: l.accountTitle,
        isExpensePayrollKol: isExpKol,
        isPayrollRefDoc,
        debitRial: l.debitRial,
        creditRial: l.creditRial,
        sharh: l.sharh,
      });
    }

    debitTotal += docDebit;
    creditTotal += docCredit;
    expensePayrollDebitTotal += docExpDebit;
    expensePayrollCreditTotal += docExpCredit;

    vouchers.push({
      sanadCode: v.sanadCode,
      sanadNumber: v.sanadNumber,
      dateJalali: v.docDateJalali,
      refRaw: v.refRaw,
      refCategory: v.refCategory,
      refCategoryLabelFa: v.refCategoryLabelFa,
      linesCount: v.lines.length,
      debitTotal: docDebit,
      creditTotal: docCredit,
      expensePayrollDebitTotal: docExpDebit,
      expensePayrollCreditTotal: docExpCredit,
      isBalanced: Math.abs(docDebit - docCredit) < 1,
    });
  }

  vouchers.sort((a, b) => (a.dateJalali || '').localeCompare(b.dateJalali || ''));

  const personel: SamanPayrollPersonRef[] = (personelResp.records || []).map((p) => ({
    personelId: p.personelId,
    personelCode: p.personelCode || null,
    fullName: p.fullName,
    nationalCode: p.nationalCode || null,
    mobile: p.mobile || null,
  }));

  return {
    branchId: ctx.resolvedBranchId,
    periodId: effectivePeriodId,
    includeAllPeriods: Boolean(params.includeAllPeriods),
    year: yr,
    month: mo,
    dateFrom,
    dateTo,
    configuredExpensePayrollKols,
    vouchers,
    lines,
    personel,
    totals: {
      vouchersCount: vouchers.length,
      payrollLinesCount: lines.length,
      debitTotal: Math.round(debitTotal),
      creditTotal: Math.round(creditTotal),
      expensePayrollDebitTotal: Math.round(expensePayrollDebitTotal),
      expensePayrollCreditTotal: Math.round(expensePayrollCreditTotal),
      expensePayrollNetTotal: Math.round(expensePayrollDebitTotal - expensePayrollCreditTotal),
      personelCount: personel.length,
    },
    diagnostics: {
      hasPayrollRefDocs: anyPayrollRefDocs,
      hasExpensePayrollKolMapping: configuredExpensePayrollKols.length > 0,
      hasSamanPersonelTable: personel.length > 0,
      payrollDocsOtherMonthsCount,
    },
  };
}

/**
 * Deletes raw vouchers (`saman_raw_sanad` / `saman_raw_radif`) belonging strictly to one document category
 * and queues a targeted `resync_by_category` command on the confirmed Windows agent(s) without resetting
 * incremental checkpoints, mappings, disabled flags, price history, or any other document categories.
 */
export async function requestSamanResyncByCategory(params: {
  branchId: string;
  periodId?: string;
  includeAllPeriods?: boolean;
  installationId?: string;
  category: SamanRefCategory;
  actor: AuthUserLike;
}): Promise<{
  category: SamanRefCategory;
  categoryLabelFa: string;
  deletedSanadCount: number;
  deletedRadifCount: number;
  queuedAgentsCount: number;
  patternKeys: string[];
  excludePatternKeys: string[];
  includeEmpty: boolean;
}> {
  if (!SAMAN_REF_CATEGORIES.includes(params.category)) {
    throw new Error('نوع سند انتخاب‌شده نامعتبر است.');
  }

  const ctx = await getPrimaryAndBranchPools(params.branchId);
  const effectivePeriodId = params.includeAllPeriods ? '' : String(params.periodId || '').trim();
  const refRuleMap = await loadSamanRefRuleMap(ctx, ctx.resolvedBranchId);

  const patternKeysSet = new Set<string>();
  const excludePatternKeysSet = new Set<string>();
  for (const [patternKey, mappedCat] of refRuleMap.entries()) {
    if (patternKey === SAMAN_EMPTY_REF_PATTERN_KEY) continue;
    if (mappedCat === params.category) patternKeysSet.add(patternKey);
    else excludePatternKeysSet.add(patternKey);
  }
  const includeEmpty =
    params.category === 'general'
      ? !refRuleMap.has(SAMAN_EMPTY_REF_PATTERN_KEY) || refRuleMap.get(SAMAN_EMPTY_REF_PATTERN_KEY) === 'general'
      : refRuleMap.get(SAMAN_EMPTY_REF_PATTERN_KEY) === params.category;

  const patternKeys = Array.from(patternKeysSet);
  const excludePatternKeys = Array.from(excludePatternKeysSet);
  const categoryLabelFa = SAMAN_REF_CATEGORY_META[params.category].labelFa;

  let deletedSanadCount = 0;
  let deletedRadifCount = 0;
  const nowIso = new Date().toISOString();

  if (ctx.pg && ctx.branchPool) {
    const sRes = await ctx.branchPool.query(
      `SELECT sanad_code, period_id, ref, ref2, ref3
       FROM saman_raw_sanad
       WHERE branch_id = $1 AND ($2 = '' OR period_id = $2)`,
      [ctx.resolvedBranchId, effectivePeriodId]
    );
    const byPeriod = new Map<string, string[]>();
    for (const row of sRes.rows) {
      const { refInfo } = classifySanadRefFields(row.ref, row.ref2, row.ref3, refRuleMap);
      if (refInfo.category !== params.category) continue;
      const pid = String(row.period_id || '');
      const list = byPeriod.get(pid) || [];
      list.push(String(row.sanad_code));
      byPeriod.set(pid, list);
    }

    const client = await ctx.branchPool.connect();
    try {
      await client.query('BEGIN');
      for (const [pid, codes] of byPeriod.entries()) {
        for (let i = 0; i < codes.length; i += 500) {
          const chunk = codes.slice(i, i + 500);
          const delR = await client.query(
            `DELETE FROM saman_raw_radif
             WHERE branch_id = $1 AND period_id = $2 AND sanad_code = ANY($3::text[])`,
            [ctx.resolvedBranchId, pid, chunk]
          );
          deletedRadifCount += delR.rowCount || 0;
          const delS = await client.query(
            `DELETE FROM saman_raw_sanad
             WHERE branch_id = $1 AND period_id = $2 AND sanad_code = ANY($3::text[])`,
            [ctx.resolvedBranchId, pid, chunk]
          );
          deletedSanadCount += delS.rowCount || 0;
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else {
    const targetKeys = new Set<string>();
    for (const s of localStore.rawSanad) {
      if (s.branchId !== ctx.resolvedBranchId) continue;
      if (effectivePeriodId && s.periodId !== effectivePeriodId) continue;
      const { refInfo } = classifySanadRefFields(s.ref, s.ref2, s.ref3, refRuleMap);
      if (refInfo.category === params.category) {
        targetKeys.add(`${s.periodId}::${s.sanadCode}`);
      }
    }
    const beforeRadif = localStore.rawRadif.length;
    localStore.rawRadif = localStore.rawRadif.filter(
      (r) => !(r.branchId === ctx.resolvedBranchId && targetKeys.has(`${r.periodId}::${r.sanadCode}`))
    );
    deletedRadifCount = beforeRadif - localStore.rawRadif.length;
    const beforeSanad = localStore.rawSanad.length;
    localStore.rawSanad = localStore.rawSanad.filter(
      (s) => !(s.branchId === ctx.resolvedBranchId && targetKeys.has(`${s.periodId}::${s.sanadCode}`))
    );
    deletedSanadCount = beforeSanad - localStore.rawSanad.length;
  }

  const commandPayload = {
    category: params.category,
    categoryLabelFa,
    patternKeys,
    excludePatternKeys,
    includeEmpty,
    periodId: effectivePeriodId || null,
    requestedAt: nowIso,
  };
  const payloadJson = JSON.stringify(commandPayload);
  let queuedAgentsCount = 0;

  if (ctx.pg && ctx.primaryPool) {
    if (params.installationId) {
      const qRes = await ctx.primaryPool.query(
        `UPDATE saman_agents
         SET pending_command = 'resync_by_category',
             pending_command_payload = $1,
             pending_command_at = NOW(),
             updated_at = NOW()
         WHERE installation_id = $2 AND branch_id = $3 AND branch_confirmed = TRUE AND is_active = TRUE`,
        [payloadJson, params.installationId, ctx.resolvedBranchId]
      );
      queuedAgentsCount = qRes.rowCount || 0;
    } else {
      const qRes = await ctx.primaryPool.query(
        `UPDATE saman_agents
         SET pending_command = 'resync_by_category',
             pending_command_payload = $1,
             pending_command_at = NOW(),
             updated_at = NOW()
         WHERE branch_id = $2
           AND branch_confirmed = TRUE
           AND is_active = TRUE
           AND ($3 = '' OR period_id = $3)`,
        [payloadJson, ctx.resolvedBranchId, effectivePeriodId]
      );
      queuedAgentsCount = qRes.rowCount || 0;
    }
  } else {
    for (const ag of localStore.agents) {
      if (ag.branchId !== ctx.resolvedBranchId || !ag.branchConfirmed || !ag.isActive) continue;
      if (params.installationId && ag.installationId !== params.installationId) continue;
      if (!params.installationId && effectivePeriodId && ag.periodId !== effectivePeriodId) continue;
      ag.pendingCommand = 'resync_by_category';
      ag.pendingCommandPayload = commandPayload;
      ag.pendingCommandAt = nowIso;
      ag.updatedAt = nowIso;
      queuedAgentsCount++;
    }
  }

  await logSamanAudit({
    installationId: params.installationId || null,
    branchId: ctx.resolvedBranchId,
    periodId: effectivePeriodId || null,
    action: 'agent_resync_by_category',
    actorUsername: params.actor.username || 'admin',
    actorFullName: params.actor.fullName || params.actor.name || null,
    status: queuedAgentsCount > 0 ? 'success' : 'warning',
    message: `بازخوانی انتخابی دسته «${categoryLabelFa}»: ${deletedSanadCount} سند و ${deletedRadifCount} ردیف پاکسازی و فرمان دریافت مجدد روی ${queuedAgentsCount} عامل ویندوزی ثبت شد.`,
    details: {
      category: params.category,
      deletedSanadCount,
      deletedRadifCount,
      queuedAgentsCount,
      patternKeys,
      includeEmpty,
    },
  });

  return {
    category: params.category,
    categoryLabelFa,
    deletedSanadCount,
    deletedRadifCount,
    queuedAgentsCount,
    patternKeys,
    excludePatternKeys,
    includeEmpty,
  };
}






