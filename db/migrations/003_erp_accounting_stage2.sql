-- ============================================================================
-- Migration 003: ERP Accounting Stage 2 (Phases 3-8)
-- Incremental, Idempotent, Safe for Existing Data
-- Adds:
--   1. acc_subsystem_bridge_configs (default disabled until accountant approves)
--   2. acc_external_post_links (idempotency + SHA-256 post-posting drift detection)
--   3. acc_depreciation_runs (straight-line monthly depreciation runs linked to GL)
--   4. acc_tax_settings (accountant-confirmed tax/VAT configuration; zero guessing)
--   5. Adds optional `notes` column to existing `acc_fixed_assets`
--
-- Rollback Strategy (non-destructive):
--   DROP TABLE IF EXISTS acc_tax_settings, acc_depreciation_runs,
--     acc_external_post_links, acc_subsystem_bridge_configs;
-- ============================================================================

CREATE TABLE IF NOT EXISTS acc_subsystem_bridge_configs (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  bridge_key TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  debit_account_id TEXT NULL,
  credit_account_id TEXT NULL,
  secondary_account_id TEXT NULL,
  tertiary_account_id TEXT NULL,
  quaternary_account_id TEXT NULL,
  notes TEXT NULL,
  approved_by TEXT NULL,
  approved_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, bridge_key)
);

CREATE INDEX IF NOT EXISTS idx_acc_bridge_cfg_bp
  ON acc_subsystem_bridge_configs (branch_id, period_id);

CREATE TABLE IF NOT EXISTS acc_external_post_links (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  source_system TEXT NOT NULL,
  source_doc_type TEXT NOT NULL,
  source_doc_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_payload_hash TEXT NOT NULL,
  latest_payload_hash TEXT NOT NULL,
  journal_voucher_id TEXT NOT NULL,
  journal_voucher_no TEXT NOT NULL,
  drift_status TEXT NOT NULL DEFAULT 'synced',
  drift_detail TEXT NULL,
  posted_by TEXT NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_acc_ext_links_bp_src
  ON acc_external_post_links (branch_id, period_id, source_system);

ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS notes TEXT NULL;

CREATE TABLE IF NOT EXISTS acc_depreciation_runs (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES acc_fixed_assets(id) ON DELETE RESTRICT,
  asset_code TEXT NOT NULL,
  asset_title TEXT NOT NULL,
  jalali_month INTEGER NOT NULL CHECK (jalali_month >= 1 AND jalali_month <= 12),
  depreciation_amount BIGINT NOT NULL CHECK (depreciation_amount > 0),
  journal_voucher_id TEXT NOT NULL,
  journal_voucher_no TEXT NOT NULL,
  posted_by TEXT NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, asset_id, jalali_month)
);

CREATE INDEX IF NOT EXISTS idx_acc_dep_runs_bp
  ON acc_depreciation_runs (branch_id, period_id, jalali_month);

CREATE TABLE IF NOT EXISTS acc_tax_settings (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  is_approved BOOLEAN NOT NULL DEFAULT FALSE,
  vat_rate_percent NUMERIC(6, 2) NULL,
  vat_input_account_id TEXT NULL,
  vat_output_account_id TEXT NULL,
  withholding_tax_account_id TEXT NULL,
  payroll_tax_account_id TEXT NULL,
  notes TEXT NULL,
  approved_by TEXT NULL,
  approved_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id)
);
