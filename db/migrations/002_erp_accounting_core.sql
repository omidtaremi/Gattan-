-- ============================================================================
-- Migration 002: ERP Double-Entry Accounting Core & Real Expense Ledger
-- Incremental, Idempotent, Backward-Compatible (Zero Data Deletion)
--
-- Rollback Strategy (safe only if accounting tables contain no production data):
--   DROP TABLE IF EXISTS acc_audit_logs, acc_fixed_assets, acc_posting_rules,
--     acc_expense_lines, acc_expense_vouchers, acc_journal_lines,
--     acc_journal_vouchers, acc_voucher_sequences, acc_period_controls,
--     acc_source_ownership, acc_data_mapping_matrix,
--     acc_external_account_mappings, acc_subledgers, acc_accounts CASCADE;
-- ============================================================================

-- 1. Chart of Accounts (4-level: Group -> Kol -> Moin -> Account-level Tafsili)
CREATE TABLE IF NOT EXISTS acc_accounts (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  level SMALLINT NOT NULL CHECK (level IN (1, 2, 3, 4)),
  parent_id TEXT REFERENCES acc_accounts(id) ON DELETE RESTRICT,
  category TEXT NOT NULL CHECK (category IN ('asset', 'liability', 'equity', 'revenue', 'cogs', 'expense', 'off_balance')),
  nature TEXT NOT NULL CHECK (nature IN ('debit', 'credit')),
  is_postable BOOLEAN NOT NULL DEFAULT TRUE,
  requires_subledger BOOLEAN NOT NULL DEFAULT FALSE,
  allowed_subledger_types JSONB NOT NULL DEFAULT '[]'::jsonb,
  requires_cost_center BOOLEAN NOT NULL DEFAULT FALSE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);

CREATE INDEX IF NOT EXISTS idx_acc_accounts_branch_parent ON acc_accounts (branch_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_acc_accounts_branch_category ON acc_accounts (branch_id, category);

-- 2. Subledgers / Analytical Dimensions (Customers, Suppliers, Banks, Cash, Cost Centers, etc.)
CREATE TABLE IF NOT EXISTS acc_subledgers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  subledger_type TEXT NOT NULL,
  erp_entity_type TEXT,
  erp_entity_id TEXT,
  external_source TEXT,
  external_ref_id TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);

CREATE INDEX IF NOT EXISTS idx_acc_subledgers_branch_type ON acc_subledgers (branch_id, subledger_type);
CREATE INDEX IF NOT EXISTS idx_acc_subledgers_erp_entity ON acc_subledgers (branch_id, erp_entity_type, erp_entity_id);

-- 3. External CoA Mappings (Saman / Sepidar -> ERP CoA, versioned, never overwrites ERP CoA)
CREATE TABLE IF NOT EXISTS acc_external_account_mappings (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  source_system TEXT NOT NULL CHECK (source_system IN ('saman', 'sepidar')),
  external_group_code TEXT,
  external_kol_code TEXT,
  external_moin_code TEXT,
  external_tafsili_code TEXT,
  external_title TEXT NOT NULL,
  erp_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  erp_subledger_id TEXT REFERENCES acc_subledgers(id) ON DELETE SET NULL,
  mapping_status TEXT NOT NULL DEFAULT 'pending_review' CHECK (mapping_status IN ('pending_review', 'approved', 'disabled')),
  version INTEGER NOT NULL DEFAULT 1,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_acc_ext_map_branch_source ON acc_external_account_mappings (branch_id, source_system);

-- 4. Phase 0: Source-to-ERP Data Mapping Matrix
CREATE TABLE IF NOT EXISTS acc_data_mapping_matrix (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  source_system TEXT NOT NULL,
  installation_id TEXT,
  source_table TEXT NOT NULL,
  source_field TEXT NOT NULL,
  stable_source_key TEXT NOT NULL,
  approved_business_meaning TEXT NOT NULL,
  value_type_and_unit TEXT NOT NULL,
  raw_status_values TEXT NOT NULL DEFAULT '',
  configured_status_meaning TEXT NOT NULL DEFAULT '',
  erp_target_entity TEXT NOT NULL,
  erp_target_field TEXT NOT NULL,
  debit_credit_rule TEXT NOT NULL DEFAULT '',
  subsystem_effect TEXT NOT NULL DEFAULT '',
  deduplication_rule TEXT NOT NULL DEFAULT '',
  transfer_mode TEXT NOT NULL DEFAULT 'staging_only',
  mapping_status TEXT NOT NULL DEFAULT 'pending_accountant_review',
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1,
  change_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_acc_mapping_matrix_bp ON acc_data_mapping_matrix (branch_id, period_id, source_system);

-- 5. Source Ownership Matrix (Anti-Double-Counting Governance per Branch + Period + Family)
CREATE TABLE IF NOT EXISTS acc_source_ownership (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  document_family TEXT NOT NULL,
  authoritative_source TEXT NOT NULL DEFAULT 'report_only',
  transfer_mode TEXT NOT NULL DEFAULT 'staging_only',
  allow_secondary_reconciliation BOOLEAN NOT NULL DEFAULT TRUE,
  allow_dual_posting_override BOOLEAN NOT NULL DEFAULT FALSE,
  dual_posting_risk_acknowledged_by TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, document_family)
);

-- 6. Fiscal Period Controls (Cutover, Opening Balance, Locked Months, Period Close, Maker/Checker)
CREATE TABLE IF NOT EXISTS acc_period_controls (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  cutover_date TEXT,
  history_transfer_mode TEXT NOT NULL DEFAULT 'unset' CHECK (history_transfer_mode IN ('unset', 'full_vouchers', 'opening_balance')),
  opening_balance_voucher_id TEXT,
  opening_balance_verified BOOLEAN NOT NULL DEFAULT FALSE,
  opening_balance_verified_by TEXT,
  opening_balance_verified_at TIMESTAMPTZ,
  locked_months JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_period_closed BOOLEAN NOT NULL DEFAULT FALSE,
  closing_voucher_id TEXT,
  closed_by TEXT,
  closed_at TIMESTAMPTZ,
  reopened_reason TEXT,
  strict_maker_checker BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id)
);

-- 7. Atomic Server-Side Voucher Sequence Counter
CREATE TABLE IF NOT EXISTS acc_voucher_sequences (
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  seq_key TEXT NOT NULL DEFAULT 'journal',
  last_number INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, period_id, seq_key)
);

-- 8. Double-Entry Journal Vouchers (Immutable Once Posted; Strict Rial Balance)
CREATE TABLE IF NOT EXISTS acc_journal_vouchers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  voucher_no INTEGER NOT NULL,
  voucher_date TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  voucher_type TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'posted', 'rejected', 'reversed', 'voided')),
  description TEXT NOT NULL DEFAULT '',
  reference_no TEXT,
  attachment_name TEXT,
  attachment_url TEXT,
  total_debit BIGINT NOT NULL DEFAULT 0 CHECK (total_debit >= 0),
  total_credit BIGINT NOT NULL DEFAULT 0 CHECK (total_credit >= 0),
  source_system TEXT NOT NULL DEFAULT 'erp',
  source_installation_id TEXT,
  source_type TEXT,
  source_document_id TEXT,
  source_key TEXT,
  source_payload_version TEXT,
  reverses_voucher_id TEXT,
  reversed_by_voucher_id TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_by TEXT,
  submitted_at TIMESTAMPTZ,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  rejected_by TEXT,
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  voided_by TEXT,
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  change_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  UNIQUE (branch_id, period_id, voucher_no)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_acc_vouchers_source_key
  ON acc_journal_vouchers (branch_id, period_id, source_key)
  WHERE source_key IS NOT NULL AND status NOT IN ('voided', 'rejected');

CREATE INDEX IF NOT EXISTS idx_acc_vouchers_bp_date ON acc_journal_vouchers (branch_id, period_id, effective_date);
CREATE INDEX IF NOT EXISTS idx_acc_vouchers_bp_status ON acc_journal_vouchers (branch_id, period_id, status);

-- 9. Journal Voucher Lines (Multi-Dimension Analytical Breakdown)
CREATE TABLE IF NOT EXISTS acc_journal_lines (
  id TEXT PRIMARY KEY,
  voucher_id TEXT NOT NULL REFERENCES acc_journal_vouchers(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES acc_accounts(id) ON DELETE RESTRICT,
  subledger_id TEXT REFERENCES acc_subledgers(id) ON DELETE RESTRICT,
  cost_center TEXT,
  project_code TEXT,
  warehouse_id TEXT,
  item_id TEXT,
  description TEXT NOT NULL DEFAULT '',
  debit BIGINT NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit BIGINT NOT NULL DEFAULT 0 CHECK (credit >= 0),
  source_line_id TEXT,
  CHECK (NOT (debit > 0 AND credit > 0))
);

CREATE INDEX IF NOT EXISTS idx_acc_journal_lines_voucher ON acc_journal_lines (voucher_id, line_no);
CREATE INDEX IF NOT EXISTS idx_acc_journal_lines_account ON acc_journal_lines (account_id);
CREATE INDEX IF NOT EXISTS idx_acc_journal_lines_subledger ON acc_journal_lines (subledger_id);

-- 10. Phase 2: Real Expense Vouchers (Strictly Separate from Legacy PeriodOverhead)
CREATE TABLE IF NOT EXISTS acc_expense_vouchers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  expense_no TEXT NOT NULL,
  invoice_no TEXT,
  expense_date TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  counterparty_type TEXT NOT NULL DEFAULT 'supplier',
  counterparty_id TEXT,
  counterparty_name TEXT NOT NULL,
  counterparty_subledger_id TEXT REFERENCES acc_subledgers(id) ON DELETE SET NULL,
  payable_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  payment_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  payment_subledger_id TEXT REFERENCES acc_subledgers(id) ON DELETE SET NULL,
  tax_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  cost_center TEXT,
  description TEXT NOT NULL DEFAULT '',
  attachment_name TEXT,
  attachment_url TEXT,
  payment_mode TEXT NOT NULL DEFAULT 'credit',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved', 'partially_paid', 'settled', 'rejected', 'voided')),
  gross_total BIGINT NOT NULL DEFAULT 0,
  discount_total BIGINT NOT NULL DEFAULT 0,
  tax_total BIGINT NOT NULL DEFAULT 0,
  ancillary_total BIGINT NOT NULL DEFAULT 0,
  net_total BIGINT NOT NULL DEFAULT 0,
  paid_amount BIGINT NOT NULL DEFAULT 0,
  remaining_amount BIGINT NOT NULL DEFAULT 0,
  linked_journal_voucher_id TEXT REFERENCES acc_journal_vouchers(id) ON DELETE SET NULL,
  linked_journal_voucher_no INTEGER,
  payment_links JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_system TEXT NOT NULL DEFAULT 'erp',
  source_key TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  rejected_by TEXT,
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  voided_by TEXT,
  voided_at TIMESTAMPTZ,
  void_reason TEXT,
  UNIQUE (branch_id, period_id, expense_no)
);

CREATE INDEX IF NOT EXISTS idx_acc_expense_bp_date ON acc_expense_vouchers (branch_id, period_id, expense_date);
CREATE INDEX IF NOT EXISTS idx_acc_expense_bp_status ON acc_expense_vouchers (branch_id, period_id, status);

-- 11. Real Expense Voucher Lines
CREATE TABLE IF NOT EXISTS acc_expense_lines (
  id TEXT PRIMARY KEY,
  expense_id TEXT NOT NULL REFERENCES acc_expense_vouchers(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  account_id TEXT NOT NULL REFERENCES acc_accounts(id) ON DELETE RESTRICT,
  subledger_id TEXT REFERENCES acc_subledgers(id) ON DELETE SET NULL,
  cost_center TEXT,
  description TEXT NOT NULL DEFAULT '',
  gross_amount BIGINT NOT NULL DEFAULT 0,
  discount_amount BIGINT NOT NULL DEFAULT 0,
  tax_amount BIGINT NOT NULL DEFAULT 0,
  ancillary_amount BIGINT NOT NULL DEFAULT 0,
  net_amount BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_acc_expense_lines_expense ON acc_expense_lines (expense_id, line_no);

-- 12. Configurable Subsystem Posting Rules (Default Disabled Until Accountant Approval)
CREATE TABLE IF NOT EXISTS acc_posting_rules (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  rule_key TEXT NOT NULL,
  subsystem TEXT NOT NULL,
  title_fa TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  debit_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  credit_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  tax_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  requires_accountant_decision_note TEXT,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, rule_key)
);

-- 13. Fixed Assets Register (Depreciation Posting Disabled Until Approved Rule)
CREATE TABLE IF NOT EXISTS acc_fixed_assets (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  asset_code TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'عمومی',
  acquisition_date TEXT NOT NULL,
  acquisition_cost BIGINT NOT NULL DEFAULT 0,
  salvage_value BIGINT NOT NULL DEFAULT 0,
  useful_life_months INTEGER,
  depreciation_method TEXT NOT NULL DEFAULT 'unset',
  depreciation_rate_percent NUMERIC(8, 3),
  asset_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  accumulated_dep_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  dep_expense_account_id TEXT REFERENCES acc_accounts(id) ON DELETE SET NULL,
  location TEXT,
  cost_center TEXT,
  status TEXT NOT NULL DEFAULT 'under_review',
  accumulated_depreciation BIGINT NOT NULL DEFAULT 0,
  disposal_date TEXT,
  disposal_amount BIGINT,
  approved_rule_by TEXT,
  approved_rule_at TIMESTAMPTZ,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, asset_code)
);

-- 14. Accounting Audit Logs
CREATE TABLE IF NOT EXISTS acc_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  action TEXT NOT NULL,
  actor_username TEXT NOT NULL,
  actor_full_name TEXT,
  details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_acc_audit_logs_bp ON acc_audit_logs (branch_id, created_at DESC);
