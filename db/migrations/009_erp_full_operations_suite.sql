-- ============================================================================
-- Migration 009: Full ERP Operations Suite (Phases 1-10)
--   1. Extend acc_inventory_settings for FIFO, production GL posting mode,
--      catalog price auto-update toggle, and purchase/freight/transit accounts
--   2. Configurable atomic document numbering (erp_doc_sequence_configs)
--   3. FIFO inventory cost layers & outbound allocations
--   4. Official Purchase Invoices & Partial/Multi-Stage Goods Receipts
--   5. Real Production Orders, Execution, Sales-Based Draft Suggestions,
--      and Configurable Production GL Batches (per_order / daily / monthly)
--   6. Counterparty (Customer & Supplier) Control Account & Subledger Policies
--   7. Safe additive columns on acc_inventory_movements for unit snapshots,
--      FIFO allocations, and controlled negative-stock override audit
-- Strictly incremental & idempotent — zero drops, preserves all existing data.
-- ============================================================================

-- 1. Extend acc_inventory_settings safely (allow 'fifo' valuation method + production GL mode)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'acc_inventory_settings') THEN
    DECLARE
      c_name TEXT;
    BEGIN
      SELECT conname INTO c_name
      FROM pg_constraint
      WHERE conrelid = 'acc_inventory_settings'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) LIKE '%valuation_method%'
      LIMIT 1;
      IF c_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE acc_inventory_settings DROP CONSTRAINT %I', c_name);
      END IF;
      ALTER TABLE acc_inventory_settings
        ADD CONSTRAINT acc_inventory_settings_valuation_method_check
        CHECK (valuation_method IN ('weighted_average', 'fifo', 'standard_cost'));
    END;
  END IF;
END $$;

ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS production_gl_mode TEXT NOT NULL DEFAULT 'per_order';
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS production_cost_allocation_basis TEXT NOT NULL DEFAULT 'qty';
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS auto_update_catalog_price_on_purchase BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS purchase_freight_account_id TEXT NULL;
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS purchase_discount_account_id TEXT NULL;
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS goods_in_transit_account_id TEXT NULL;
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS production_labor_applied_account_id TEXT NULL;
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS production_overhead_applied_account_id TEXT NULL;
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS byproduct_account_id TEXT NULL;
ALTER TABLE IF EXISTS acc_inventory_settings ADD COLUMN IF NOT EXISTS valuation_locked_at TIMESTAMPTZ NULL;

-- 2. Extend acc_inventory_movements safely with entered unit snapshot, FIFO allocations & override reason
ALTER TABLE IF EXISTS acc_inventory_movements ADD COLUMN IF NOT EXISTS entered_unit TEXT NULL;
ALTER TABLE IF EXISTS acc_inventory_movements ADD COLUMN IF NOT EXISTS entered_qty NUMERIC(18, 4) NULL;
ALTER TABLE IF EXISTS acc_inventory_movements ADD COLUMN IF NOT EXISTS fifo_allocations_json JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE IF EXISTS acc_inventory_movements ADD COLUMN IF NOT EXISTS negative_override_reason TEXT NULL;
ALTER TABLE IF EXISTS acc_inventory_movements ADD COLUMN IF NOT EXISTS negative_override_by TEXT NULL;

-- 3. Configurable Atomic Document Numbering Series (10 distinct series)
CREATE TABLE IF NOT EXISTS erp_doc_sequence_configs (
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  doc_type TEXT NOT NULL CHECK (doc_type IN (
    'sale_invoice',
    'purchase_invoice',
    'purchase_receipt',
    'inventory_issue',
    'warehouse_transfer',
    'journal_voucher',
    'production_order',
    'production_receipt',
    'stock_count',
    'waste_surplus'
  )),
  prefix TEXT NOT NULL DEFAULT 'DOC',
  separator TEXT NOT NULL DEFAULT '-',
  pad_length INTEGER NOT NULL DEFAULT 5 CHECK (pad_length >= 1 AND pad_length <= 12),
  start_number BIGINT NOT NULL DEFAULT 1 CHECK (start_number >= 1),
  scope_mode TEXT NOT NULL DEFAULT 'branch_period' CHECK (scope_mode IN ('branch_period', 'branch_global')),
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, period_id, doc_type)
);

-- 4. FIFO Inventory Cost Layers & Outbound Allocations
CREATE TABLE IF NOT EXISTS acc_inventory_fifo_layers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('item', 'product')),
  item_id TEXT NOT NULL,
  item_code TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL DEFAULT '',
  warehouse_id TEXT NOT NULL,
  warehouse_name TEXT NOT NULL DEFAULT '',
  effective_date TEXT NOT NULL,
  source_movement_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_doc_no TEXT NOT NULL DEFAULT '',
  initial_qty NUMERIC(18, 4) NOT NULL CHECK (initial_qty > 0),
  remaining_qty NUMERIC(18, 4) NOT NULL CHECK (remaining_qty >= 0),
  unit TEXT NOT NULL DEFAULT 'عدد',
  unit_cost_rial BIGINT NOT NULL CHECK (unit_cost_rial >= 0),
  total_initial_cost_rial BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'exhausted', 'reversed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_acc_fifo_layers_lookup
  ON acc_inventory_fifo_layers (branch_id, period_id, item_kind, item_id, warehouse_id, status, effective_date ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS acc_inventory_fifo_allocations (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  outbound_movement_id TEXT NOT NULL,
  layer_id TEXT NOT NULL REFERENCES acc_inventory_fifo_layers(id) ON DELETE RESTRICT,
  allocated_qty NUMERIC(18, 4) NOT NULL CHECK (allocated_qty > 0),
  unit_cost_rial BIGINT NOT NULL CHECK (unit_cost_rial >= 0),
  total_cost_rial BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_acc_fifo_alloc_movement
  ON acc_inventory_fifo_allocations (branch_id, period_id, outbound_movement_id);

CREATE INDEX IF NOT EXISTS idx_acc_fifo_alloc_layer
  ON acc_inventory_fifo_allocations (branch_id, period_id, layer_id);

-- 5. Official Purchase Invoices & Separate / Combined Physical Goods Receipts
CREATE TABLE IF NOT EXISTS erp_purchase_invoices (
  id TEXT PRIMARY KEY,
  doc_no TEXT NOT NULL,
  vendor_invoice_no TEXT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  supplier_id TEXT NULL,
  supplier_name TEXT NOT NULL,
  supplier_subledger_id TEXT NULL,
  warehouse_id TEXT NOT NULL,
  warehouse_name TEXT NOT NULL DEFAULT '',
  workflow_mode TEXT NOT NULL DEFAULT 'combined' CHECK (workflow_mode IN ('combined', 'invoice_only', 'from_receipts')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized', 'reversed')),
  receipt_status TEXT NOT NULL DEFAULT 'pending' CHECK (receipt_status IN ('pending', 'partial', 'received')),
  description TEXT NOT NULL DEFAULT '',
  auto_summary TEXT NOT NULL DEFAULT '',
  lines_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ancillary_costs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ancillary_allocation_basis TEXT NOT NULL DEFAULT 'amount' CHECK (ancillary_allocation_basis IN ('amount', 'qty', 'weight')),
  gross_total_rial BIGINT NOT NULL DEFAULT 0,
  discount_total_rial BIGINT NOT NULL DEFAULT 0,
  taxable_total_rial BIGINT NOT NULL DEFAULT 0,
  exempt_total_rial BIGINT NOT NULL DEFAULT 0,
  creditable_vat_rial BIGINT NOT NULL DEFAULT 0,
  non_creditable_vat_rial BIGINT NOT NULL DEFAULT 0,
  ancillary_total_rial BIGINT NOT NULL DEFAULT 0,
  net_payable_rial BIGINT NOT NULL DEFAULT 0,
  inventory_cost_total_rial BIGINT NOT NULL DEFAULT 0,
  update_catalog_price BOOLEAN NOT NULL DEFAULT FALSE,
  journal_voucher_id TEXT NULL,
  journal_voucher_no TEXT NULL,
  reversal_voucher_id TEXT NULL,
  reversal_voucher_no TEXT NULL,
  reversal_reason TEXT NULL,
  source_key TEXT NOT NULL,
  legacy_purchase_id TEXT NULL,
  created_by TEXT NOT NULL,
  finalized_by TEXT NULL,
  finalized_at TIMESTAMPTZ NULL,
  reversed_by TEXT NULL,
  reversed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, doc_no),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_erp_purchase_inv_bp
  ON erp_purchase_invoices (branch_id, period_id, effective_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS erp_purchase_receipts (
  id TEXT PRIMARY KEY,
  receipt_no TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  purchase_invoice_id TEXT NULL REFERENCES erp_purchase_invoices(id) ON DELETE RESTRICT,
  purchase_invoice_no TEXT NULL,
  effective_date TEXT NOT NULL,
  supplier_id TEXT NULL,
  supplier_name TEXT NOT NULL,
  warehouse_id TEXT NOT NULL,
  warehouse_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'reversed')),
  description TEXT NOT NULL DEFAULT '',
  lines_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_inventory_cost_rial BIGINT NOT NULL DEFAULT 0,
  movement_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  journal_voucher_id TEXT NULL,
  journal_voucher_no TEXT NULL,
  reversal_voucher_id TEXT NULL,
  reversal_voucher_no TEXT NULL,
  source_key TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, receipt_no),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_erp_purchase_rec_bp
  ON erp_purchase_receipts (branch_id, period_id, purchase_invoice_id, effective_date DESC);

-- 6. Real Production Orders, Execution, Sales-Based Draft Suggestions & Production GL Batches
CREATE TABLE IF NOT EXISTS erp_production_gl_batches (
  id TEXT PRIMARY KEY,
  batch_no TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  posting_mode TEXT NOT NULL CHECK (posting_mode IN ('daily_batch', 'monthly_batch')),
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  order_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  order_count INTEGER NOT NULL DEFAULT 0,
  total_material_cost_rial BIGINT NOT NULL DEFAULT 0,
  total_labor_cost_rial BIGINT NOT NULL DEFAULT 0,
  total_overhead_cost_rial BIGINT NOT NULL DEFAULT 0,
  total_finished_cost_rial BIGINT NOT NULL DEFAULT 0,
  total_waste_cost_rial BIGINT NOT NULL DEFAULT 0,
  journal_voucher_id TEXT NOT NULL,
  journal_voucher_no TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  reversal_voucher_id TEXT NULL,
  reversal_voucher_no TEXT NULL,
  reversal_reason TEXT NULL,
  source_key TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, batch_no),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE TABLE IF NOT EXISTS erp_production_orders (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  order_type TEXT NOT NULL DEFAULT 'manual' CHECK (order_type IN ('manual', 'sales_suggestion', 'daily_plan_link')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'ready', 'in_progress', 'completed', 'paused', 'cancelled')),
  planned_date TEXT NOT NULL,
  actual_date TEXT NULL,
  product_kind TEXT NOT NULL DEFAULT 'product' CHECK (product_kind IN ('product', 'wip')),
  product_id TEXT NOT NULL,
  product_code TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL,
  planned_qty NUMERIC(18, 4) NOT NULL CHECK (planned_qty > 0),
  unit TEXT NOT NULL DEFAULT 'عدد',
  source_warehouse_id TEXT NOT NULL,
  source_warehouse_name TEXT NOT NULL DEFAULT '',
  dest_warehouse_id TEXT NOT NULL,
  dest_warehouse_name TEXT NOT NULL DEFAULT '',
  department_id TEXT NULL,
  department_name TEXT NULL,
  assignee_name TEXT NULL,
  daily_plan_ref_id TEXT NULL,
  formula_version_label TEXT NOT NULL DEFAULT 'v1',
  bom_snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  actual_consumptions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  returned_materials_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  output_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  direct_labor_rial BIGINT NOT NULL DEFAULT 0,
  production_overhead_rial BIGINT NOT NULL DEFAULT 0,
  actual_material_cost_rial BIGINT NOT NULL DEFAULT 0,
  total_production_cost_rial BIGINT NOT NULL DEFAULT 0,
  unit_production_cost_rial BIGINT NOT NULL DEFAULT 0,
  variance_note TEXT NULL,
  notes TEXT NOT NULL DEFAULT '',
  gl_posting_status TEXT NOT NULL DEFAULT 'pending' CHECK (gl_posting_status IN ('pending', 'posted_per_order', 'posted_batch', 'reversed', 'not_applicable')),
  consumption_voucher_id TEXT NULL,
  consumption_voucher_no TEXT NULL,
  completion_voucher_id TEXT NULL,
  completion_voucher_no TEXT NULL,
  production_gl_batch_id TEXT NULL REFERENCES erp_production_gl_batches(id) ON DELETE SET NULL,
  source_key TEXT NOT NULL,
  history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL,
  approved_by TEXT NULL,
  approved_at TIMESTAMPTZ NULL,
  completed_by TEXT NULL,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, order_no),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_erp_prod_orders_bp
  ON erp_production_orders (branch_id, period_id, status, planned_date DESC);

CREATE TABLE IF NOT EXISTS erp_production_suggestions (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  target_date TEXT NOT NULL,
  source_sales_date TEXT NOT NULL,
  algo_version TEXT NOT NULL DEFAULT 'v1',
  params_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  lines_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_order_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, target_date, algo_version)
);

-- 7. Counterparty (Customer & Supplier) Control Account & Subledger Auto-Creation Policies
CREATE TABLE IF NOT EXISTS erp_counterparty_account_policies (
  branch_id TEXT NOT NULL,
  counterparty_type TEXT NOT NULL CHECK (counterparty_type IN ('customer', 'supplier')),
  group_key TEXT NOT NULL DEFAULT '__default__',
  group_label TEXT NOT NULL DEFAULT 'پیش‌فرض',
  control_account_id TEXT NOT NULL,
  control_account_code TEXT NOT NULL DEFAULT '',
  control_account_title TEXT NOT NULL DEFAULT '',
  auto_create_subledger BOOLEAN NOT NULL DEFAULT TRUE,
  code_prefix TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, counterparty_type, group_key)
);
