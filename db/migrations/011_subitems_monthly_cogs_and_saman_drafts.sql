-- ============================================================================
-- Migration 011: Sub-Items, Monthly Actual COGS Closeout, Daily Provisional
--                COGS Ledger, Item Conversion Audit & Scoped Saman Purchase Drafts
--
-- Strictly additive & backward-compatible (preserves all existing rows & IDs).
-- ============================================================================

-- 1. Daily Provisional / Finalized COGS Ledger (operational costing per sale / outbound doc)
-- Replaces daily GL COGS voucher spam while preserving full daily reporting & month-end traceability.
CREATE TABLE IF NOT EXISTS acc_daily_cogs_ledger (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  jalali_year INTEGER NOT NULL DEFAULT 0,
  jalali_month INTEGER NOT NULL DEFAULT 0,
  effective_date TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('pos_sale', 'pos_return', 'waste_sale', 'inventory_issue')),
  source_doc_id TEXT NOT NULL,
  source_doc_no TEXT NOT NULL DEFAULT '',
  source_movement_id TEXT NULL,
  item_kind TEXT NOT NULL DEFAULT 'product' CHECK (item_kind IN ('item', 'product')),
  item_id TEXT NOT NULL,
  item_code TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL DEFAULT '',
  parent_item_id TEXT NULL,
  unit TEXT NOT NULL DEFAULT '',
  qty NUMERIC(18, 4) NOT NULL DEFAULT 0,
  provisional_unit_cost_rial BIGINT NOT NULL DEFAULT 0,
  provisional_total_cogs_rial BIGINT NOT NULL DEFAULT 0,
  final_unit_cost_rial BIGINT NULL,
  final_total_cogs_rial BIGINT NULL,
  adjustment_delta_rial BIGINT NOT NULL DEFAULT 0,
  costing_status TEXT NOT NULL DEFAULT 'provisional' CHECK (costing_status IN ('provisional', 'finalized', 'reversed')),
  legacy_daily_voucher_id TEXT NULL,
  legacy_daily_voucher_no TEXT NULL,
  monthly_close_id TEXT NULL,
  monthly_close_voucher_id TEXT NULL,
  monthly_close_voucher_no TEXT NULL,
  consumed_sub_items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_daily_cogs_bp_ym
  ON acc_daily_cogs_ledger (branch_id, period_id, jalali_year, jalali_month, effective_date);

CREATE INDEX IF NOT EXISTS idx_daily_cogs_source
  ON acc_daily_cogs_ledger (branch_id, period_id, source_type, source_doc_id);

-- 2. Monthly Consolidated Actual COGS Closeout Table
CREATE TABLE IF NOT EXISTS acc_monthly_cogs_closeouts (
  id TEXT PRIMARY KEY,
  close_no TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  jalali_year INTEGER NOT NULL,
  jalali_month INTEGER NOT NULL,
  month_label TEXT NOT NULL DEFAULT '',
  opening_audit_id TEXT NULL,
  closing_audit_id TEXT NULL,
  status TEXT NOT NULL DEFAULT 'finalized' CHECK (status IN ('finalized', 'reversed')),
  total_provisional_cogs_rial BIGINT NOT NULL DEFAULT 0,
  total_final_standard_cogs_rial BIGINT NOT NULL DEFAULT 0,
  total_variance_cogs_rial BIGINT NOT NULL DEFAULT 0,
  total_final_cogs_rial BIGINT NOT NULL DEFAULT 0,
  legacy_already_posted_cogs_rial BIGINT NOT NULL DEFAULT 0,
  net_posted_monthly_gl_rial BIGINT NOT NULL DEFAULT 0,
  adjusted_daily_record_count INTEGER NOT NULL DEFAULT 0,
  consolidated_voucher_id TEXT NULL,
  consolidated_voucher_no TEXT NULL,
  reversal_voucher_id TEXT NULL,
  reversal_voucher_no TEXT NULL,
  reversal_reason TEXT NULL,
  sub_item_breakdown_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  parent_variance_breakdown_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT NULL,
  closed_by TEXT NOT NULL DEFAULT 'system',
  closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reversed_by TEXT NULL,
  reversed_at TIMESTAMPTZ NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_monthly_cogs_close_active
  ON acc_monthly_cogs_closeouts (branch_id, period_id, jalali_year, jalali_month)
  WHERE status = 'finalized';

CREATE INDEX IF NOT EXISTS idx_monthly_cogs_close_bp
  ON acc_monthly_cogs_closeouts (branch_id, period_id, closed_at DESC);

-- 3. Item <-> Sub-Item Conversion Audit Log
CREATE TABLE IF NOT EXISTS erp_item_conversion_audit (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  item_code TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK (mode IN ('to_sub_item', 'to_standalone')),
  from_parent_item_id TEXT NULL,
  to_parent_item_id TEXT NULL,
  merge_strategy TEXT NULL,
  impact_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT NULL,
  performed_by TEXT NOT NULL DEFAULT 'system',
  performed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_item_conv_audit_bp
  ON erp_item_conversion_audit (branch_id, period_id, performed_at DESC);

-- 4. Disable legacy daily GL COGS posting on POS by default (monthly consolidated COGS policy)
ALTER TABLE IF EXISTS acc_inventory_settings
  ADD COLUMN IF NOT EXISTS cogs_posting_mode TEXT NOT NULL DEFAULT 'monthly_consolidated';

-- 5. Scoped Saman Entity Mappings (installation_id + branch_id + period_id + numeric conversion_factor)
-- Preserves all existing rows safely; upgrades unique key so mappings stay scoped per installation & period.
ALTER TABLE IF EXISTS saman_entity_mappings
  ADD COLUMN IF NOT EXISTS installation_id TEXT NOT NULL DEFAULT 'default';
ALTER TABLE IF EXISTS saman_entity_mappings
  ADD COLUMN IF NOT EXISTS period_id TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS saman_entity_mappings
  ADD COLUMN IF NOT EXISTS conversion_factor DOUBLE PRECISION NOT NULL DEFAULT 1;
ALTER TABLE IF EXISTS saman_entity_mappings
  ADD COLUMN IF NOT EXISTS saman_unit TEXT NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'saman_entity_mappings') THEN
    -- Drop old branch-only unique constraint if present so per-installation/per-period mappings work cleanly
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'saman_entity_mappings'::regclass
        AND contype = 'u'
        AND pg_get_constraintdef(oid) LIKE '%(branch_id, saman_kind, saman_tafsili_id)%'
    ) THEN
      DECLARE
        c_name TEXT;
      BEGIN
        SELECT conname INTO c_name
        FROM pg_constraint
        WHERE conrelid = 'saman_entity_mappings'::regclass
          AND contype = 'u'
          AND pg_get_constraintdef(oid) LIKE '%(branch_id, saman_kind, saman_tafsili_id)%'
        LIMIT 1;
        IF c_name IS NOT NULL THEN
          EXECUTE format('ALTER TABLE saman_entity_mappings DROP CONSTRAINT %I', c_name);
        END IF;
      END;
    END IF;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_saman_entity_mappings_scoped
  ON saman_entity_mappings (branch_id, installation_id, period_id, saman_kind, saman_tafsili_id);

-- 6. Saman Purchase Transfer Idempotency Ledger (blocks duplicate imports by unique source_key)
CREATE TABLE IF NOT EXISTS saman_purchase_import_ledger (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  installation_id TEXT NOT NULL DEFAULT 'default',
  source_key TEXT NOT NULL,
  staging_id BIGINT NULL,
  sanad_code TEXT NOT NULL DEFAULT '',
  radif_serial TEXT NOT NULL DEFAULT '',
  erp_purchase_invoice_id TEXT NOT NULL,
  erp_purchase_doc_no TEXT NOT NULL DEFAULT '',
  erp_item_id TEXT NOT NULL,
  saman_qty NUMERIC(18, 4) NOT NULL DEFAULT 0,
  conversion_factor DOUBLE PRECISION NOT NULL DEFAULT 1,
  converted_erp_qty NUMERIC(18, 4) NOT NULL DEFAULT 0,
  total_amount_rial BIGINT NOT NULL DEFAULT 0,
  imported_by TEXT NOT NULL DEFAULT 'system',
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_saman_purchase_import_bp
  ON saman_purchase_import_ledger (branch_id, period_id, imported_at DESC);
