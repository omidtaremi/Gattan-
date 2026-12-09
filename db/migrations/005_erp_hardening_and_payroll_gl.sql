-- ============================================================================
-- Migration 005: ERP Hardening — POS Date/Warehouse/Partial Return/Atomicity,
--   Detailed Per-Employee Payroll GL Vouchers, Saman CoA Hierarchy & Diff,
--   Purchase/Sales VAT Snapshot Ledger, Shift Cash Payouts & Reconciliation Reviews
-- Incremental, Idempotent, Safe for Existing Data (Zero Drops/Rewrites)
-- ============================================================================

-- 1. Inventory Settings: explicit POS warehouse & negative stock control
ALTER TABLE acc_inventory_settings ADD COLUMN IF NOT EXISTS pos_warehouse_id TEXT NULL;
ALTER TABLE acc_inventory_settings ADD COLUMN IF NOT EXISTS allow_negative_stock BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE acc_inventory_settings ADD COLUMN IF NOT EXISTS auto_post_cogs_on_pos BOOLEAN NOT NULL DEFAULT TRUE;

-- 2. POS Shifts: cash payouts, carry-forward opening source & previous shift link
ALTER TABLE pos_shifts ADD COLUMN IF NOT EXISTS cash_payouts_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE pos_shifts ADD COLUMN IF NOT EXISTS opening_source TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE pos_shifts ADD COLUMN IF NOT EXISTS previous_shift_id TEXT NULL;
ALTER TABLE pos_shifts ADD COLUMN IF NOT EXISTS payouts_json JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 3. POS Invoices: invoice discount snapshot, full vs partial returns tracking
ALTER TABLE pos_invoices ADD COLUMN IF NOT EXISTS invoice_discount_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE pos_invoices ADD COLUMN IF NOT EXISTS return_type TEXT NULL CHECK (return_type IN ('full', 'partial'));
ALTER TABLE pos_invoices ADD COLUMN IF NOT EXISTS returned_qty_map JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pos_invoices ADD COLUMN IF NOT EXISTS child_return_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 4. Saman Reference CoA: active flag, import source & batch tracking
ALTER TABLE saman_coa_reference ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE saman_coa_reference ADD COLUMN IF NOT EXISTS source_name TEXT NOT NULL DEFAULT '';
ALTER TABLE saman_coa_reference ADD COLUMN IF NOT EXISTS import_batch_id TEXT NULL;
ALTER TABLE saman_coa_reference ADD COLUMN IF NOT EXISTS extra_info JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 5. Dedicated Detailed Payroll GL Vouchers (1 active posted voucher per branch+period+payroll_period)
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

CREATE UNIQUE INDEX IF NOT EXISTS uq_acc_payroll_gl_active
  ON acc_payroll_gl_vouchers (branch_id, period_id, payroll_period_id)
  WHERE status = 'posted';

CREATE INDEX IF NOT EXISTS idx_acc_payroll_gl_bp
  ON acc_payroll_gl_vouchers (branch_id, period_id, created_at DESC);

-- 6. Purchase VAT Snapshot Ledger (Creditable vs Non-Creditable Input VAT + GL Voucher Link)
CREATE TABLE IF NOT EXISTS acc_purchase_vat_ledger (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  purchase_doc_id TEXT NOT NULL,
  purchase_doc_no TEXT NOT NULL,
  supplier_name TEXT NOT NULL DEFAULT '',
  doc_date TEXT NOT NULL,
  taxable_base_rial BIGINT NOT NULL DEFAULT 0,
  exempt_base_rial BIGINT NOT NULL DEFAULT 0,
  vat_rate_percent NUMERIC(6, 2) NOT NULL DEFAULT 0,
  vat_amount_rial BIGINT NOT NULL DEFAULT 0,
  is_creditable BOOLEAN NOT NULL DEFAULT TRUE,
  creditable_vat_rial BIGINT NOT NULL DEFAULT 0,
  non_creditable_vat_rial BIGINT NOT NULL DEFAULT 0,
  journal_voucher_id TEXT NULL,
  journal_voucher_no TEXT NULL,
  notes TEXT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, purchase_doc_id)
);

CREATE INDEX IF NOT EXISTS idx_acc_purchase_vat_bp
  ON acc_purchase_vat_ledger (branch_id, period_id, doc_date DESC);

-- 7. Reconciliation Review / Resolution Status Tracking
CREATE TABLE IF NOT EXISTS acc_reconciliation_reviews (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  check_key TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT 'open' CHECK (review_status IN ('open', 'investigating', 'resolved')),
  note TEXT NULL,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, check_key)
);
