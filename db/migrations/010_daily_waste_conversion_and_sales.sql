-- Migration 010: Daily Waste & Surplus Conversion Standards, Reversal Support, and Waste Sales Invoices

-- 1. Expand acc_waste_surplus_ledger constraints & columns for conversion transfers & reversals
ALTER TABLE IF EXISTS acc_waste_surplus_ledger
  DROP CONSTRAINT IF EXISTS acc_waste_surplus_ledger_category_check;

ALTER TABLE IF EXISTS acc_waste_surplus_ledger
  ADD CONSTRAINT acc_waste_surplus_ledger_category_check CHECK (
    category IN (
      'eod_surplus',
      'return_to_production',
      'workshop_waste',
      'customer_return_waste',
      'production_shortage',
      'accidental_production_waste'
    )
  );

ALTER TABLE IF EXISTS acc_waste_surplus_ledger
  DROP CONSTRAINT IF EXISTS acc_waste_surplus_ledger_disposition_check;

ALTER TABLE IF EXISTS acc_waste_surplus_ledger
  ADD CONSTRAINT acc_waste_surplus_ledger_disposition_check CHECK (
    disposition IN (
      'restock_usable',
      'dispose_sellable_waste',
      'dispose_waste',
      'convert_to_product',
      'shortage_writeoff'
    )
  );

ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS target_item_kind TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS target_item_id TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS target_item_code TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS target_item_name TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS target_warehouse_id TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS target_qty NUMERIC(18, 4) NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS target_unit TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS conversion_factor NUMERIC(18, 6) NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS target_unit_cost_rial BIGINT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS transfer_in_movement_id TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS reversed_by TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS reversal_reason TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS reversal_journal_voucher_id TEXT NULL;
ALTER TABLE IF EXISTS acc_waste_surplus_ledger ADD COLUMN IF NOT EXISTS reversal_journal_voucher_no TEXT NULL;

-- 2. Waste Sales Invoices Table
CREATE TABLE IF NOT EXISTS acc_waste_sale_invoices (
  id TEXT PRIMARY KEY,
  invoice_no TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  sale_date TEXT NOT NULL,
  customer_id TEXT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NULL,
  warehouse_id TEXT NOT NULL,
  warehouse_name TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL DEFAULT 'cash',
  lines_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  gross_total_rial BIGINT NOT NULL DEFAULT 0,
  discount_total_rial BIGINT NOT NULL DEFAULT 0,
  net_before_vat_rial BIGINT NOT NULL DEFAULT 0,
  vat_total_rial BIGINT NOT NULL DEFAULT 0,
  payable_total_rial BIGINT NOT NULL DEFAULT 0,
  total_cogs_rial BIGINT NOT NULL DEFAULT 0,
  gross_profit_rial BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'finalized' CHECK (status IN ('finalized', 'reversed')),
  journal_voucher_id TEXT NULL,
  journal_voucher_no TEXT NULL,
  reversal_voucher_id TEXT NULL,
  reversal_voucher_no TEXT NULL,
  reversal_reason TEXT NULL,
  reversed_by TEXT NULL,
  reversed_at TIMESTAMPTZ NULL,
  notes TEXT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, invoice_no)
);

CREATE INDEX IF NOT EXISTS idx_acc_waste_sale_invoices_bp
  ON acc_waste_sale_invoices (branch_id, period_id, sale_date DESC, created_at DESC);
