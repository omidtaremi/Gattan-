-- ============================================================================
-- Migration 007: Safe Upgrade & Hardening
--   1. Reconciles all columns/types from 004/005/006 for BOTH fresh & upgraded DBs
--   2. Atomic document sequence generator (POS invoices, inventory movements)
--   3. POS idempotency key unique index
--   4. Default VAT status = 'exempt' on acc_vat_item_rules
--   5. Reconciliation review status audit trail table
--   6. Explicit Saman Kol -> ERP Group mapping table (strictly isolated from Sepidar)
--   7. Safe transactional idempotent DDL (no drops, preserves all existing data)
-- ============================================================================

-- 1. Ensure 005 hardening columns exist on legacy DBs that ran an older 005 snapshot
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS pos_warehouse_id TEXT NULL;
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS allow_negative_stock BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS auto_post_cogs_on_pos BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE IF EXISTS pos_shifts ADD COLUMN IF NOT EXISTS cash_payouts_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS pos_shifts ADD COLUMN IF NOT EXISTS opening_source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE IF EXISTS pos_shifts ADD COLUMN IF NOT EXISTS previous_shift_id TEXT NULL;
ALTER TABLE IF EXISTS pos_shifts ADD COLUMN IF NOT EXISTS payouts_json JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE IF EXISTS pos_invoices ADD COLUMN IF NOT EXISTS invoice_discount_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS pos_invoices ADD COLUMN IF NOT EXISTS return_type TEXT NULL;
ALTER TABLE IF EXISTS pos_invoices ADD COLUMN IF NOT EXISTS returned_qty_map JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE IF EXISTS pos_invoices ADD COLUMN IF NOT EXISTS child_return_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE IF EXISTS pos_invoices ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL;

-- Safe conditional type normalization & constraints via DO block (preserves data with USING)
DO $$
BEGIN
  -- Ensure pos_invoices.status allows partially_returned in addition to legacy states
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'pos_invoices') THEN
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'pos_invoices'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%status%'
        AND pg_get_constraintdef(oid) NOT LIKE '%partially_returned%'
    ) THEN
      DECLARE
        c_name TEXT;
      BEGIN
        SELECT conname INTO c_name
        FROM pg_constraint
        WHERE conrelid = 'pos_invoices'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%status%'
        LIMIT 1;
        IF c_name IS NOT NULL THEN
          EXECUTE format('ALTER TABLE pos_invoices DROP CONSTRAINT %I', c_name);
        END IF;
        ALTER TABLE pos_invoices
          ADD CONSTRAINT pos_invoices_status_check
          CHECK (status IN ('suspended', 'finalized', 'voided', 'returned', 'partially_returned'));
      END;
    END IF;

    -- Safe USING cast if invoice_discount_rial was ever created as non-BIGINT
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'pos_invoices' AND column_name = 'invoice_discount_rial' AND data_type <> 'bigint'
    ) THEN
      ALTER TABLE pos_invoices
        ALTER COLUMN invoice_discount_rial TYPE BIGINT
        USING COALESCE(NULLIF(regexp_replace(invoice_discount_rial::text, '[^0-9-]', '', 'g'), '')::bigint, 0);
    END IF;

    -- Safe USING cast if payouts_json on pos_shifts was TEXT
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'pos_shifts' AND column_name = 'payouts_json' AND data_type <> 'jsonb'
    ) THEN
      ALTER TABLE pos_shifts
        ALTER COLUMN payouts_json TYPE JSONB
        USING COALESCE(NULLIF(payouts_json::text, '')::jsonb, '[]'::jsonb);
    END IF;
  END IF;

  -- Ensure acc_inventory_settings valuation_method defaults safely to weighted_average
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'acc_inventory_settings') THEN
    UPDATE acc_inventory_settings
    SET valuation_method = 'weighted_average'
    WHERE valuation_method IS NULL OR valuation_method NOT IN ('weighted_average', 'standard_cost');
  END IF;
END $$;

-- 2. Unique idempotency constraint for POS finalization (prevents duplicate sales under concurrent retry)
CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_invoices_bp_idempotency
  ON pos_invoices (branch_id, period_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_invoices_bp_source_key
  ON pos_invoices (branch_id, period_id, source_key);

-- 3. Atomic sequence table for concurrent-safe POS invoice & inventory movement numbering
CREATE TABLE IF NOT EXISTS erp_doc_sequences (
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  seq_type TEXT NOT NULL,
  last_value BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, period_id, seq_type)
);

-- 4. Default VAT status on acc_vat_item_rules = 'exempt' (per ERP requirement: items/products exempt by default)
ALTER TABLE IF EXISTS acc_vat_item_rules
  ALTER COLUMN vat_status SET DEFAULT 'exempt';

-- 5. Reconciliation Review Audit Trail (immutable history of every status change)
CREATE TABLE IF NOT EXISTS acc_reconciliation_review_audit (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  check_key TEXT NOT NULL,
  before_status TEXT NOT NULL,
  after_status TEXT NOT NULL,
  note TEXT NULL,
  actor_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_acc_recon_review_audit_bp
  ON acc_reconciliation_review_audit (branch_id, period_id, check_key, created_at DESC);

-- 6. Explicit Saman Kol -> ERP Group Mapping Table (for user-approved Saman account tree transfer)
-- Strictly independent of Sepidar; never auto-creates or mutates ERP CoA without explicit confirmation.
CREATE TABLE IF NOT EXISTS saman_kol_group_mappings (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  installation_id TEXT NOT NULL DEFAULT 'default',
  saman_kol_code TEXT NOT NULL,
  saman_kol_title TEXT NOT NULL DEFAULT '',
  erp_group_account_id TEXT NOT NULL,
  erp_group_code TEXT NOT NULL,
  erp_group_title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'mapped' CHECK (status IN ('mapped', 'transferred')),
  last_transfer_summary JSONB NULL,
  transferred_at TIMESTAMPTZ NULL,
  transferred_by TEXT NULL,
  created_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, saman_kol_code)
);

CREATE INDEX IF NOT EXISTS idx_saman_kol_group_map_branch
  ON saman_kol_group_mappings (branch_id, status);

-- 7. Ensure Saman Reference CoA 005 columns exist on upgraded DBs
ALTER TABLE IF EXISTS saman_coa_reference ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE IF EXISTS saman_coa_reference ADD COLUMN IF NOT EXISTS source_name TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS saman_coa_reference ADD COLUMN IF NOT EXISTS import_batch_id TEXT NULL;
ALTER TABLE IF EXISTS saman_coa_reference ADD COLUMN IF NOT EXISTS extra_info JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 8. Ensure Payroll GL Vouchers table & unique active constraint exist on all DBs
CREATE TABLE IF NOT EXISTS acc_payroll_gl_vouchers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  payroll_period_id TEXT NOT NULL,
  payroll_year INTEGER NOT NULL,
  payroll_month INTEGER NOT NULL,
  voucher_date TEXT NOT NULL,
  journal_voucher_id TEXT NOT NULL,
  journal_voucher_no TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  employee_count INTEGER NOT NULL DEFAULT 0,
  total_gross_rial BIGINT NOT NULL DEFAULT 0,
  total_employer_insurance_rial BIGINT NOT NULL DEFAULT 0,
  total_worker_insurance_rial BIGINT NOT NULL DEFAULT 0,
  total_tax_rial BIGINT NOT NULL DEFAULT 0,
  total_other_deductions_rial BIGINT NOT NULL DEFAULT 0,
  total_net_payable_rial BIGINT NOT NULL DEFAULT 0,
  reversal_voucher_id TEXT NULL,
  reversal_voucher_no TEXT NULL,
  reversal_reason TEXT NULL,
  reversed_by TEXT NULL,
  reversed_at TIMESTAMPTZ NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS payroll_year INTEGER NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS payroll_month INTEGER NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS voucher_date TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS journal_voucher_id TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS journal_voucher_no TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'posted';
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS employee_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_gross_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_employer_insurance_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_worker_insurance_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_tax_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_other_deductions_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_net_payable_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversal_voucher_id TEXT NULL;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversal_voucher_no TEXT NULL;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversal_reason TEXT NULL;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversed_by TEXT NULL;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ NULL;
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT 'system';
ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE UNIQUE INDEX IF NOT EXISTS uq_acc_payroll_gl_active
  ON acc_payroll_gl_vouchers (branch_id, period_id, payroll_period_id)
  WHERE status = 'posted';

CREATE INDEX IF NOT EXISTS idx_acc_payroll_gl_bp
  ON acc_payroll_gl_vouchers (branch_id, period_id, created_at DESC);
