-- ============================================================================
-- Migration 001: Sepidar POS Integration - Isolated Staging & Governance Schema
-- یکپارچه‌سازی صندوق سپیدار (Sepidar01) - جداول کاملاً ایزوله staging و ممیزی
-- Incremental & Idempotent (Safe to run on existing PostgreSQL 16+ databases)
-- Monetary unit: Rial (BIGINT) - Zero Rial/Toman conversion
-- ============================================================================

-- 1. رجیستری عامل‌های ویندوزی صندوق سپیدار (نگهداری امن در دیتابیس اصلی و شعبه)
CREATE TABLE IF NOT EXISTS sepidar_agents (
  agent_id TEXT PRIMARY KEY,
  agent_name TEXT NOT NULL DEFAULT 'صندوق سپیدار',
  branch_id TEXT NOT NULL,
  branch_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  source_system TEXT NOT NULL DEFAULT 'sepidar',
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  api_key_hash TEXT NOT NULL,
  api_key_prefix TEXT NOT NULL DEFAULT '',
  key_rotated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL DEFAULT 'active', -- active | paused | revoked | pending_branch
  mapped_stocks_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  mapped_cashes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sql_server_status TEXT NOT NULL DEFAULT 'unknown', -- connected | error | unknown
  sql_server_message TEXT NOT NULL DEFAULT '',
  erp_connection_status TEXT NOT NULL DEFAULT 'unknown', -- connected | error | unknown
  agent_version TEXT NOT NULL DEFAULT '',
  hostname TEXT NOT NULL DEFAULT '',
  sync_interval_sec INTEGER NOT NULL DEFAULT 120,
  sync_start_date TEXT, -- تاریخ شروع دریافت اسناد (YYYY-MM-DD میلادی؛ بدون محدودیت در صورت NULL)
  last_seen_at TIMESTAMPTZ,
  last_successful_sync_at TIMESTAMPTZ,
  last_error TEXT,
  force_sync_requested_at TIMESTAMPTZ,
  backfill_request_json JSONB,
  created_by TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE sepidar_agents ADD COLUMN IF NOT EXISTS sync_start_date TEXT;

CREATE INDEX IF NOT EXISTS idx_sepidar_agents_branch ON sepidar_agents (branch_id, status);

-- 2. آخرین نقطه همگام‌سازی موفق به تفکیک عامل، شعبه و نوع موجودیت (Watermarks / Checkpoints)
CREATE TABLE IF NOT EXISTS sepidar_sync_checkpoints (
  agent_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  last_mod_date TEXT,
  last_source_id TEXT,
  last_doc_date TEXT,
  last_batch_id TEXT,
  total_received BIGINT NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (agent_id, branch_id, entity_type)
);

-- 3. تاریخچه اجرای دسته‌های دریافتی (Idempotency & Concurrency Control)
CREATE TABLE IF NOT EXISTS sepidar_sync_runs (
  run_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  entity_type TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'incremental', -- incremental | backfill | manual
  status TEXT NOT NULL DEFAULT 'completed', -- running | completed | partial | failed
  received_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  conflict_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_sepidar_sync_runs_branch_started
  ON sepidar_sync_runs (branch_id, started_at DESC);

-- 4. جدول اصلی صف موقت و بررسی داده‌های صندوق (Isolated Staging Records)
-- هیچ ماژول عملیاتی ERP نباید این جدول را به‌عنوان داده عملیاتی بخواند.
CREATE TABLE IF NOT EXISTS sepidar_staging_records (
  id TEXT PRIMARY KEY,
  source_system TEXT NOT NULL DEFAULT 'sepidar',
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  agent_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  entity_group TEXT NOT NULL, -- master | document
  entity_type TEXT NOT NULL,  -- item | party | bank | bank_account | pos | cash | stock | payment_type | sale_invoice | purchase_invoice | receipt | payment
  source_id TEXT NOT NULL,
  source_parent_id TEXT,
  source_mod_date TEXT,
  doc_date TEXT,
  jalali_date TEXT,
  jalali_year_month TEXT,
  doc_number TEXT,
  raw_state_code TEXT,
  raw_type_code TEXT,
  raw_sale_type_code TEXT,
  raw_voucher_type_code TEXT,
  is_return BOOLEAN NOT NULL DEFAULT FALSE,
  is_active_in_source BOOLEAN,
  total_amount_rial BIGINT NOT NULL DEFAULT 0,
  net_amount_rial BIGINT NOT NULL DEFAULT 0,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload_hash TEXT NOT NULL,
  version_no INTEGER NOT NULL DEFAULT 1,
  change_history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  match_status TEXT NOT NULL DEFAULT 'new', -- new | matched | conflict | needs_review | rejected | approved | transferred | updated_after_transfer
  match_reason TEXT,
  suggested_action TEXT, -- create_new | link_existing | update_existing | manual_review | reject
  suggested_erp_id TEXT,
  suggested_erp_label TEXT,
  erp_entity_type TEXT,
  erp_record_id TEXT,
  diff_summary_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  validation_errors_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  duplicate_candidates_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ,
  approved_by TEXT,
  transferred_at TIMESTAMPTZ,
  transferred_by TEXT,
  transfer_result TEXT,
  rejected_reason TEXT,
  UNIQUE (branch_id, source_system, source_db_name, entity_type, source_id)
);

CREATE INDEX IF NOT EXISTS idx_sepidar_staging_branch_group_type
  ON sepidar_staging_records (branch_id, entity_group, entity_type, match_status);
CREATE INDEX IF NOT EXISTS idx_sepidar_staging_branch_doc_month
  ON sepidar_staging_records (branch_id, entity_type, jalali_year_month);
CREATE INDEX IF NOT EXISTS idx_sepidar_staging_updated
  ON sepidar_staging_records (branch_id, updated_at DESC);

-- 5. جدول نگاشت دستی کدهای وضعیت خام سپیدار (عدم حدس معنی کدها)
CREATE TABLE IF NOT EXISTS sepidar_status_mappings (
  branch_id TEXT NOT NULL,
  code_group TEXT NOT NULL, -- sale_state | sale_type | purchase_state | purchase_type | receipt_state | receipt_type | payment_state | payment_type | voucher_type
  raw_code TEXT NOT NULL,
  mapped_meaning TEXT NOT NULL DEFAULT 'unmapped', -- unmapped | draft | confirmed | cancelled | returned | ignored
  label_fa TEXT NOT NULL DEFAULT '',
  is_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, code_group, raw_code)
);

-- 6. مخزن ایزوله اسناد تأیید و واردشده از صندوق (نسخه اول: بدون اثر خودکار روی موجودی انبار و مانده خزانه)
CREATE TABLE IF NOT EXISTS sepidar_imported_documents (
  id TEXT PRIMARY KEY,
  staging_record_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  source_system TEXT NOT NULL DEFAULT 'sepidar',
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  doc_type TEXT NOT NULL, -- sale_invoice | purchase_invoice | receipt | payment
  source_id TEXT NOT NULL,
  doc_number TEXT,
  doc_date TEXT,
  jalali_date TEXT,
  jalali_year_month TEXT,
  is_return BOOLEAN NOT NULL DEFAULT FALSE,
  mapped_status TEXT NOT NULL DEFAULT 'confirmed',
  raw_state_code TEXT,
  total_amount_rial BIGINT NOT NULL DEFAULT 0,
  net_amount_rial BIGINT NOT NULL DEFAULT 0,
  resolved_refs_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  document_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  affects_inventory BOOLEAN NOT NULL DEFAULT FALSE,
  affects_treasury BOOLEAN NOT NULL DEFAULT FALSE,
  approved_by TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  transfer_batch_id TEXT NOT NULL,
  UNIQUE (branch_id, source_system, source_db_name, doc_type, source_id)
);

CREATE INDEX IF NOT EXISTS idx_sepidar_imported_docs_branch_month
  ON sepidar_imported_documents (branch_id, doc_type, jalali_year_month);

-- 7. سابقه تأییدها و انتقال به ERP (Master & Document Transfer History)
CREATE TABLE IF NOT EXISTS sepidar_transfer_history (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  transfer_batch_id TEXT NOT NULL,
  transfer_scope TEXT NOT NULL, -- master | document
  entity_type TEXT NOT NULL,
  record_count INTEGER NOT NULL DEFAULT 0,
  total_amount_rial BIGINT NOT NULL DEFAULT 0,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  approved_by TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_sepidar_transfer_history_branch
  ON sepidar_transfer_history (branch_id, approved_at DESC);

-- 8. ارقام کنترلی ماهانه واردشده توسط کاربر جهت تطبیق با گزارش ماهانه صندوق (صرفاً کنترلی)
CREATE TABLE IF NOT EXISTS sepidar_monthly_control_figures (
  branch_id TEXT NOT NULL,
  jalali_year_month TEXT NOT NULL, -- مثال: 1405-01
  pos_invoice_count INTEGER,
  pos_gross_sales_rial BIGINT,
  pos_discount_rial BIGINT,
  pos_tax_duty_rial BIGINT,
  pos_net_sales_rial BIGINT,
  pos_returns_rial BIGINT,
  pos_cash_receipts_rial BIGINT,
  pos_card_receipts_rial BIGINT,
  pos_bank_receipts_rial BIGINT,
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, jalali_year_month)
);

-- 9. گزارش خطاها و مغایرت‌های دریافت و بررسی (بدون ذخیره داده‌های حساس)
CREATE TABLE IF NOT EXISTS sepidar_error_logs (
  id BIGSERIAL PRIMARY KEY,
  branch_id TEXT NOT NULL,
  agent_id TEXT,
  run_id TEXT,
  entity_type TEXT,
  source_id TEXT,
  severity TEXT NOT NULL DEFAULT 'error', -- info | warning | error
  error_code TEXT NOT NULL DEFAULT 'SYNC_ERROR',
  error_message TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sepidar_error_logs_branch
  ON sepidar_error_logs (branch_id, created_at DESC);

-- 10. سابقه ممیزی کامل عملیات سرویس صندوق (Audit Trail)
CREATE TABLE IF NOT EXISTS sepidar_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  branch_id TEXT NOT NULL,
  agent_id TEXT,
  actor_user_id TEXT,
  actor_username TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT,
  target_id TEXT,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sepidar_audit_logs_branch
  ON sepidar_audit_logs (branch_id, created_at DESC);

-- 11. تنظیمات موجودی اول دوره صندوق‌های نقدی سپیدار (ایزوله در staging — بدون اثر روی خزانه ERP)
CREATE TABLE IF NOT EXISTS sepidar_cash_box_settings (
  branch_id TEXT NOT NULL,
  cash_source_id TEXT NOT NULL,
  cash_title TEXT NOT NULL DEFAULT '',
  opening_balance_rial BIGINT NOT NULL DEFAULT 0,
  opening_balance_date TEXT NOT NULL, -- YYYY-MM-DD
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, cash_source_id)
);

-- 12. ثبت روزانه شمارش واقعی و مبلغ تحویل‌شده صندوق (ایزوله در staging با تاریخچه کامل ممیزی)
CREATE TABLE IF NOT EXISTS sepidar_daily_cash_entries (
  branch_id TEXT NOT NULL,
  cash_source_id TEXT NOT NULL,
  entry_date TEXT NOT NULL, -- YYYY-MM-DD
  handed_over_rial BIGINT NOT NULL DEFAULT 0,
  actual_count_rial BIGINT,
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL,
  updated_by_name TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (branch_id, cash_source_id, entry_date)
);

CREATE INDEX IF NOT EXISTS idx_sepidar_daily_cash_entries_branch_date
  ON sepidar_daily_cash_entries (branch_id, entry_date DESC);

