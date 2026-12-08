-- ============================================================================
-- Migration 004: ERP Core Operations (VAT Rules, Unified Inventory Ledger,
--   Waste/Surplus/Returns, Fast POS & Shifts, Payroll Settlement Links,
--   and Saman Reference CoA)
-- Incremental, Idempotent, Safe for Existing Data (Zero Drops/Rewrites)
--
-- Rollback Strategy (non-destructive):
--   DROP TABLE IF EXISTS acc_payroll_settlement_links, pos_quick_items,
--     pos_invoices, pos_shifts, acc_waste_surplus_ledger,
--     acc_inventory_movements, acc_inventory_settings,
--     saman_coa_reference, acc_vat_change_audit, acc_vat_item_rules;
-- ============================================================================

-- 1. VAT & Payroll extended columns on acc_tax_settings
ALTER TABLE acc_tax_settings ADD COLUMN IF NOT EXISTS valid_from_date TEXT NULL;
ALTER TABLE acc_tax_settings ADD COLUMN IF NOT EXISTS valid_to_date TEXT NULL;
ALTER TABLE acc_tax_settings ADD COLUMN IF NOT EXISTS vat_non_creditable_account_id TEXT NULL;
ALTER TABLE acc_tax_settings ADD COLUMN IF NOT EXISTS employer_insurance_expense_account_id TEXT NULL;
ALTER TABLE acc_tax_settings ADD COLUMN IF NOT EXISTS employer_insurance_payable_account_id TEXT NULL;
ALTER TABLE acc_tax_settings ADD COLUMN IF NOT EXISTS worker_insurance_payable_account_id TEXT NULL;
ALTER TABLE acc_tax_settings ADD COLUMN IF NOT EXISTS other_deductions_payable_account_id TEXT NULL;

-- Explicit per-item / per-product / per-category VAT rules (never guess unspecified as exempt)
CREATE TABLE IF NOT EXISTS acc_vat_item_rules (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('product', 'item', 'product_category', 'item_category')),
  target_id TEXT NOT NULL,
  target_code TEXT NOT NULL DEFAULT '',
  target_name TEXT NOT NULL DEFAULT '',
  vat_status TEXT NOT NULL DEFAULT 'unspecified' CHECK (vat_status IN ('taxable', 'exempt', 'special_rate', 'unspecified')),
  special_rate_percent NUMERIC(6, 2) NULL,
  is_creditable_input BOOLEAN NOT NULL DEFAULT TRUE,
  effective_from TEXT NULL,
  notes TEXT NULL,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_acc_vat_item_rules_bp
  ON acc_vat_item_rules (branch_id, period_id, target_type);

-- Audit trail for single & bulk VAT rule updates (before/after snapshot)
CREATE TABLE IF NOT EXISTS acc_vat_change_audit (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_name TEXT NOT NULL DEFAULT '',
  before_status TEXT NOT NULL,
  after_status TEXT NOT NULL,
  before_rate NUMERIC(6, 2) NULL,
  after_rate NUMERIC(6, 2) NULL,
  reason TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_acc_vat_change_audit_bp
  ON acc_vat_change_audit (branch_id, period_id, created_at DESC);

-- 2. Saman Read-Only Reference Chart of Accounts (Independent of staging rows & ERP CoA)
CREATE TABLE IF NOT EXISTS saman_coa_reference (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  installation_id TEXT NOT NULL DEFAULT 'default',
  source_table TEXT NOT NULL CHECK (source_table IN ('kol', 'moin', 'tafsili', 'Accounts')),
  gorooh_code TEXT NOT NULL DEFAULT '',
  kol_code TEXT NOT NULL DEFAULT '',
  moin_code TEXT NOT NULL DEFAULT '',
  tafsili_code TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  parent_code TEXT NULL,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, installation_id, source_table, gorooh_code, kol_code, moin_code, tafsili_code)
);

CREATE INDEX IF NOT EXISTS idx_saman_coa_ref_branch
  ON saman_coa_reference (branch_id, gorooh_code, kol_code, moin_code);

-- 3. Period-Scoped Inventory Valuation & GL Account Settings
CREATE TABLE IF NOT EXISTS acc_inventory_settings (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  valuation_method TEXT NOT NULL DEFAULT 'weighted_average' CHECK (valuation_method IN ('weighted_average', 'standard_cost')),
  is_approved BOOLEAN NOT NULL DEFAULT FALSE,
  cogs_account_id TEXT NULL,
  inventory_raw_account_id TEXT NULL,
  inventory_finished_account_id TEXT NULL,
  wip_account_id TEXT NULL,
  waste_loss_account_id TEXT NULL,
  shrinkage_account_id TEXT NULL,
  overage_account_id TEXT NULL,
  notes TEXT NULL,
  approved_by TEXT NULL,
  approved_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id)
);

-- 4. Single Auditable Unified Inventory Movement Ledger (Immutable once posted)
CREATE TABLE IF NOT EXISTS acc_inventory_movements (
  id TEXT PRIMARY KEY,
  movement_no TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'opening_balance',
    'purchase_receipt',
    'purchase_return',
    'sale_issue',
    'sale_return',
    'warehouse_transfer_out',
    'warehouse_transfer_in',
    'production_consumption',
    'production_receipt',
    'waste_disposal',
    'stock_count_shortage',
    'stock_count_overage',
    'internal_consumption'
  )),
  item_kind TEXT NOT NULL CHECK (item_kind IN ('item', 'product')),
  item_id TEXT NOT NULL,
  item_code TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL DEFAULT '',
  warehouse_id TEXT NOT NULL,
  warehouse_name TEXT NOT NULL DEFAULT '',
  counterpart_warehouse_id TEXT NULL,
  qty_delta NUMERIC(18, 4) NOT NULL,
  unit TEXT NOT NULL DEFAULT 'عدد',
  conversion_factor NUMERIC(18, 6) NOT NULL DEFAULT 1,
  unit_cost_rial BIGINT NOT NULL DEFAULT 0,
  total_cost_rial BIGINT NOT NULL DEFAULT 0,
  effective_date TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'reversed')),
  reversed_by_movement_id TEXT NULL,
  journal_voucher_id TEXT NULL,
  journal_voucher_no TEXT NULL,
  reason TEXT NULL,
  created_by TEXT NOT NULL,
  approved_by TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_acc_inv_mov_bp_item
  ON acc_inventory_movements (branch_id, period_id, item_kind, item_id, warehouse_id, effective_date);

-- 5. Waste, Surplus & Production Returns Ledger (5-way strict separation)
CREATE TABLE IF NOT EXISTS acc_waste_surplus_ledger (
  id TEXT PRIMARY KEY,
  doc_no TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN (
    'eod_surplus',
    'return_to_production',
    'workshop_waste',
    'customer_return_waste',
    'production_shortage'
  )),
  disposition TEXT NOT NULL CHECK (disposition IN ('restock_usable', 'dispose_waste', 'shortage_writeoff')),
  item_kind TEXT NOT NULL CHECK (item_kind IN ('item', 'product')),
  item_id TEXT NOT NULL,
  item_code TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL DEFAULT '',
  warehouse_id TEXT NOT NULL,
  qty NUMERIC(18, 4) NOT NULL CHECK (qty > 0),
  unit TEXT NOT NULL DEFAULT 'عدد',
  effective_date TEXT NOT NULL,
  shift_name TEXT NULL,
  department_id TEXT NULL,
  department_name TEXT NULL,
  reason TEXT NOT NULL,
  valuation_method TEXT NOT NULL DEFAULT 'weighted_average',
  unit_cost_rial BIGINT NOT NULL DEFAULT 0,
  total_value_rial BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'approved', 'rejected', 'reversed')),
  source_key TEXT NOT NULL,
  inventory_movement_id TEXT NULL,
  journal_voucher_id TEXT NULL,
  journal_voucher_no TEXT NULL,
  recorded_by TEXT NOT NULL,
  approved_by TEXT NULL,
  approved_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_acc_waste_surplus_bp
  ON acc_waste_surplus_ledger (branch_id, period_id, category, effective_date DESC);

-- 6. Fast POS Shifts
CREATE TABLE IF NOT EXISTS pos_shifts (
  id TEXT PRIMARY KEY,
  shift_no TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  cashier_id TEXT NOT NULL,
  cashier_name TEXT NOT NULL,
  cash_drawer_id TEXT NOT NULL,
  cash_drawer_name TEXT NOT NULL DEFAULT '',
  shift_date TEXT NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ NULL,
  opening_cash_rial BIGINT NOT NULL DEFAULT 0,
  cash_sales_rial BIGINT NOT NULL DEFAULT 0,
  pos_sales_rial BIGINT NOT NULL DEFAULT 0,
  bank_sales_rial BIGINT NOT NULL DEFAULT 0,
  cheque_sales_rial BIGINT NOT NULL DEFAULT 0,
  credit_sales_rial BIGINT NOT NULL DEFAULT 0,
  returns_cash_rial BIGINT NOT NULL DEFAULT 0,
  expected_cash_rial BIGINT NOT NULL DEFAULT 0,
  counted_cash_rial BIGINT NULL,
  handed_over_cash_rial BIGINT NULL,
  discrepancy_rial BIGINT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  notes TEXT NULL,
  opened_by TEXT NOT NULL,
  closed_by TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_pos_shifts_bp
  ON pos_shifts (branch_id, period_id, status, opened_at DESC);

-- 7. Fast POS Invoices (Suspended, Finalized, Voided, Returned — never physically deleted)
CREATE TABLE IF NOT EXISTS pos_invoices (
  id TEXT PRIMARY KEY,
  invoice_no TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  shift_id TEXT NULL REFERENCES pos_shifts(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'suspended' CHECK (status IN ('suspended', 'finalized', 'voided', 'returned')),
  sale_date TEXT NOT NULL,
  sale_time TEXT NOT NULL DEFAULT '',
  is_walk_in BOOLEAN NOT NULL DEFAULT TRUE,
  customer_id TEXT NULL,
  customer_code TEXT NULL,
  customer_name TEXT NOT NULL DEFAULT 'مشتری عمومی',
  cashier_id TEXT NULL,
  cashier_name TEXT NOT NULL DEFAULT '',
  warehouse_id TEXT NOT NULL DEFAULT 'main',
  lines_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  payments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  gross_total BIGINT NOT NULL DEFAULT 0,
  discount_total BIGINT NOT NULL DEFAULT 0,
  taxable_total BIGINT NOT NULL DEFAULT 0,
  exempt_total BIGINT NOT NULL DEFAULT 0,
  vat_total BIGINT NOT NULL DEFAULT 0,
  net_total BIGINT NOT NULL DEFAULT 0,
  paid_total BIGINT NOT NULL DEFAULT 0,
  cash_received_rial BIGINT NOT NULL DEFAULT 0,
  change_due_rial BIGINT NOT NULL DEFAULT 0,
  credit_balance_rial BIGINT NOT NULL DEFAULT 0,
  total_cogs_rial BIGINT NOT NULL DEFAULT 0,
  vat_rate_snapshot NUMERIC(6, 2) NULL,
  original_invoice_id TEXT NULL,
  reason TEXT NULL,
  notes TEXT NULL,
  sale_voucher_id TEXT NULL,
  sale_voucher_no TEXT NULL,
  cogs_voucher_id TEXT NULL,
  cogs_voucher_no TEXT NULL,
  receipt_voucher_id TEXT NULL,
  receipt_voucher_no TEXT NULL,
  source_key TEXT NOT NULL,
  history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, invoice_no),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_pos_invoices_bp
  ON pos_invoices (branch_id, period_id, status, sale_date DESC);

-- 8. POS Quick-Sell Pinned Products & Ordering
CREATE TABLE IF NOT EXISTS pos_quick_items (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_pinned BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, product_id)
);

-- 9. Payroll Settlement & Treasury Links (Prevents double-counting payroll expense on payment)
CREATE TABLE IF NOT EXISTS acc_payroll_settlement_links (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  payroll_period_id TEXT NOT NULL,
  payroll_month INTEGER NOT NULL,
  payroll_year INTEGER NOT NULL,
  employee_code TEXT NULL,
  employee_name TEXT NULL,
  treasury_payment_id TEXT NULL,
  treasury_payment_no TEXT NULL,
  settlement_category TEXT NOT NULL CHECK (settlement_category IN (
    'salary', 'advance', 'loan', 'final_settlement', 'eidi', 'years_benefit', 'leave', 'tax', 'insurance'
  )),
  amount_rial BIGINT NOT NULL CHECK (amount_rial > 0),
  payment_date TEXT NOT NULL,
  journal_voucher_id TEXT NULL,
  journal_voucher_no TEXT NULL,
  status TEXT NOT NULL DEFAULT 'linked' CHECK (status IN ('linked', 'unmatched', 'reversed')),
  source_key TEXT NOT NULL,
  notes TEXT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_acc_payroll_settle_bp
  ON acc_payroll_settlement_links (branch_id, period_id, payroll_period_id);
