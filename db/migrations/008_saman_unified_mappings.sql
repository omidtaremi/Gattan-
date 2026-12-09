-- Migration 008: Saman Unified Ref & Kol Role Mappings + Agent Auto-Wipe Tracking
-- Keeps Saman strictly isolated from Sepidar POS and ERP operational tables.
-- Preserves saman_entity_mappings and saman_price_history intact.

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

ALTER TABLE IF EXISTS saman_agents ADD COLUMN IF NOT EXISTS last_synced_agent_version TEXT;
ALTER TABLE IF EXISTS saman_agents ADD COLUMN IF NOT EXISTS last_synced_agent_hash TEXT;
