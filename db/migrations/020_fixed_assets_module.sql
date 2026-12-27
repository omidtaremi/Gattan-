-- ============================================================================
-- Migration 020: Iranian Fixed Assets & Depreciation Module (Std 11 / Art 149)
-- Idempotent, additive upgrade extending existing acc_fixed_assets &
-- acc_depreciation_runs without creating duplicate parallel asset tables.
-- ============================================================================

-- 1. Asset Categories (Article 149 Tax Act defaults + editable custom groups)
CREATE TABLE IF NOT EXISTS acc_fixed_asset_categories (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  default_method TEXT NOT NULL DEFAULT 'straight_line'
    CHECK (default_method IN ('straight_line', 'declining_balance')),
  default_useful_life_months INTEGER NOT NULL DEFAULT 60
    CHECK (default_useful_life_months >= 1),
  default_rate_percent NUMERIC(6, 2) NULL,
  default_asset_account_id TEXT NULL REFERENCES acc_accounts(id) ON DELETE SET NULL,
  default_accum_dep_account_id TEXT NULL REFERENCES acc_accounts(id) ON DELETE SET NULL,
  default_dep_expense_account_id TEXT NULL REFERENCES acc_accounts(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);

CREATE INDEX IF NOT EXISTS idx_acc_fa_categories_branch
  ON acc_fixed_asset_categories (branch_id, is_active, code);

-- 2. Extend acc_fixed_assets (preserving all legacy columns & data)
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS asset_tag TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS category_id TEXT NULL REFERENCES acc_fixed_asset_categories(id) ON DELETE SET NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS serial_number TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS brand_model TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS location_text TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS cost_scope TEXT NOT NULL DEFAULT 'department';
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS department_id TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS cost_allocations_json JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS purchase_invoice_id TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS supplier_id TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS acquisition_voucher_id TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS is_depreciation_paused BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS pause_reason TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS disposal_type TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS disposal_proceeds_rial BIGINT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS disposal_gain_loss_rial BIGINT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS disposal_voucher_id TEXT NULL;
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS disposal_notes TEXT NULL;

-- Backfill asset_tag from legacy asset_code where empty (idempotent)
UPDATE acc_fixed_assets
SET asset_tag = asset_code
WHERE (asset_tag IS NULL OR btrim(asset_tag) = '')
  AND asset_code IS NOT NULL
  AND btrim(asset_code) <> '';

-- Unique asset_tag per branch (case-insensitive) when non-empty
CREATE UNIQUE INDEX IF NOT EXISTS uq_acc_fixed_assets_branch_tag
  ON acc_fixed_assets (branch_id, upper(asset_tag))
  WHERE asset_tag IS NOT NULL AND btrim(asset_tag) <> '';

CREATE INDEX IF NOT EXISTS idx_acc_fixed_assets_branch_cat
  ON acc_fixed_assets (branch_id, category_id);

CREATE INDEX IF NOT EXISTS idx_acc_fixed_assets_branch_scope_dept
  ON acc_fixed_assets (branch_id, cost_scope, department_id);

-- Idempotent CHECK constraints on acc_fixed_assets
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_acc_fixed_assets_cost_scope'
  ) THEN
    ALTER TABLE acc_fixed_assets
      ADD CONSTRAINT chk_acc_fixed_assets_cost_scope
      CHECK (cost_scope IN ('department', 'shared_production', 'administrative'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_acc_fixed_assets_disposal_type'
  ) THEN
    ALTER TABLE acc_fixed_assets
      ADD CONSTRAINT chk_acc_fixed_assets_disposal_type
      CHECK (disposal_type IS NULL OR disposal_type IN ('sale', 'scrap', 'loss'));
  END IF;

  -- Drop any older status check constraint and install unified one
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_acc_fixed_assets_status'
  ) THEN
    ALTER TABLE acc_fixed_assets DROP CONSTRAINT chk_acc_fixed_assets_status;
  END IF;

  ALTER TABLE acc_fixed_assets
    ADD CONSTRAINT chk_acc_fixed_assets_status
    CHECK (status IN ('active', 'paused', 'fully_depreciated', 'disposed', 'scrapped', 'under_review'));
END $$;

-- 3. Extend acc_depreciation_runs for year-level uniqueness & cost allocation snapshot
ALTER TABLE acc_depreciation_runs ADD COLUMN IF NOT EXISTS jalali_year INTEGER NOT NULL DEFAULT 0;
ALTER TABLE acc_depreciation_runs ADD COLUMN IF NOT EXISTS cost_allocations_json JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS uq_acc_dep_runs_branch_asset_ym
  ON acc_depreciation_runs (branch_id, asset_id, jalali_year, jalali_month)
  WHERE jalali_year > 0;

CREATE INDEX IF NOT EXISTS idx_acc_dep_runs_branch_ym
  ON acc_depreciation_runs (branch_id, jalali_year, jalali_month);

-- 4. Immutable Fixed Asset Lifecycle Event Ledger
CREATE TABLE IF NOT EXISTS acc_fixed_asset_events (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES acc_fixed_assets(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL
    CHECK (event_type IN (
      'acquisition',
      'improvement',
      'transfer',
      'depreciation',
      'revaluation',
      'pause',
      'resume',
      'disposal',
      'scrap'
    )),
  event_date TEXT NOT NULL,
  amount_rial BIGINT NOT NULL DEFAULT 0,
  from_cost_scope TEXT NULL,
  to_cost_scope TEXT NULL,
  from_dept_id TEXT NULL,
  to_dept_id TEXT NULL,
  voucher_id TEXT NULL,
  voucher_no TEXT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_acc_fa_events_branch_asset
  ON acc_fixed_asset_events (branch_id, asset_id, event_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_acc_fa_events_branch_voucher
  ON acc_fixed_asset_events (branch_id, voucher_id)
  WHERE voucher_id IS NOT NULL;
