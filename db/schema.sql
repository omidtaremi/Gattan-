-- ============================================================================
-- Gatan Comprehensive System - Self-Hosted PostgreSQL 16+ Schema (Ubuntu 24)
-- سامانه جامع گاتان - اسکیما استاندارد و چندکاربره PostgreSQL
-- ============================================================================

-- 1. جدول کاربران و سطوح دسترسی (Users & RBAC)
CREATE TABLE IF NOT EXISTS app_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'کاربر انبار',
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_branches JSONB NOT NULL DEFAULT '["*"]'::jsonb,
  password_hash TEXT NOT NULL,
  is_2fa BOOLEAN NOT NULL DEFAULT FALSE,
  secret_code TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE app_users ADD COLUMN IF NOT EXISTS allowed_branches JSONB NOT NULL DEFAULT '["*"]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_app_users_username ON app_users (username);

-- 1a. جدول رجیستری شعبه‌ها و دیتابیس مستقل هر شعبه (Multi-Branch Registry)
CREATE TABLE IF NOT EXISTS app_branches (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  db_name TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_branches_slug ON app_branches (slug);

-- 1b. جدول تعریف نقش‌های کاربری و دسترسی‌های پیش‌فرض (Custom User Roles)
CREATE TABLE IF NOT EXISTS app_roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_roles_name ON app_roles (name);

-- 2. جدول نشست‌های احراز هویت کاربران (Sessions)
CREATE TABLE IF NOT EXISTS app_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_sessions_user_id ON app_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_app_sessions_expires_at ON app_sessions (expires_at);

-- 3. جدول مجموعه‌های داده مشترک بین تمامی کاربران (Shared Collections + Optimistic Locking)
CREATE TABLE IF NOT EXISTS app_collections (
  collection_key TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  is_chunked BOOLEAN NOT NULL DEFAULT FALSE,
  version BIGINT NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. جدول تکه‌بندی آرایه‌های بسیار حجیم (مانند ده‌ها هزار ردیف تراکنش فروش)
CREATE TABLE IF NOT EXISTS app_collection_chunks (
  collection_key TEXT NOT NULL REFERENCES app_collections(collection_key) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  data JSONB NOT NULL,
  PRIMARY KEY (collection_key, chunk_index)
);

-- 4b. جدول ذخیره رکوردبه‌رکورد مجموعه‌های داده برای به‌روزرسانی سریع تفاضلی (Record-Level Delta Storage)
CREATE TABLE IF NOT EXISTS app_collection_records (
  collection_key TEXT NOT NULL REFERENCES app_collections(collection_key) ON DELETE CASCADE,
  record_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  data JSONB NOT NULL,
  record_version BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (collection_key, record_id)
);

ALTER TABLE app_collection_records ADD COLUMN IF NOT EXISTS record_version BIGINT NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_app_collection_records_order
  ON app_collection_records (collection_key, sort_order, record_id);

CREATE INDEX IF NOT EXISTS idx_app_collection_records_version
  ON app_collection_records (collection_key, record_version);

-- 4c. جدول ثبت رکوردهای حذف‌شده برای همگام‌سازی تفاضلی لحظه‌ای بین کاربران (Delta Tombstones)
CREATE TABLE IF NOT EXISTS app_collection_tombstones (
  collection_key TEXT NOT NULL REFERENCES app_collections(collection_key) ON DELETE CASCADE,
  record_id TEXT NOT NULL,
  deleted_version BIGINT NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (collection_key, record_id)
);

CREATE INDEX IF NOT EXISTS idx_app_collection_tombstones_version
  ON app_collection_tombstones (collection_key, deleted_version);

-- 5. جدول فراداده پایگاه داده (Metadata)
CREATE TABLE IF NOT EXISTS app_metadata (
  meta_key TEXT PRIMARY KEY,
  meta_value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. جدول ثبت وقایع و تغییرات کاربران (Audit Logs)
CREATE TABLE IF NOT EXISTS app_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT,
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  collection_key TEXT,
  record_count INTEGER,
  details JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_audit_logs_created_at ON app_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_audit_logs_username ON app_audit_logs (username);

-- 7. جدول موقت دریافت تکه‌ای بکاپ‌های حجیم اکسل و انتقال پایگاه داده (Staged Chunked Import)
CREATE TABLE IF NOT EXISTS app_import_staging (
  import_id TEXT NOT NULL,
  collection_key TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  total_chunks INTEGER NOT NULL DEFAULT 1,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (import_id, collection_key, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_app_import_staging_created_at ON app_import_staging (created_at);

-- 8. جدول صف چاپ فیش‌پرینتر سیستم صندوق (POS Thermal Print Queue)
CREATE TABLE IF NOT EXISTS app_print_jobs (
  id TEXT PRIMARY KEY,
  station_id TEXT NOT NULL DEFAULT 'cashier-main',
  job_type TEXT NOT NULL,
  title TEXT NOT NULL,
  order_id TEXT,
  order_number TEXT,
  department_name TEXT,
  paper_width_mm INTEGER NOT NULL DEFAULT 72,
  copies INTEGER NOT NULL DEFAULT 1,
  html_content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  requested_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at TIMESTAMPTZ,
  printed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_app_print_jobs_station_status
  ON app_print_jobs (station_id, status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_app_print_jobs_created_at
  ON app_print_jobs (created_at DESC);

-- ============================================================================
-- نماهای تحلیلی استاندارد SQL (Views) جهت گزارش‌گیری مستقیم در psql / BI
-- ============================================================================

CREATE OR REPLACE VIEW v_periods AS
SELECT
  elem->>'id' AS id,
  elem->>'name' AS name,
  COALESCE((elem->>'isActive')::boolean, TRUE) AS is_active,
  elem->>'startDate' AS start_date,
  elem->>'endDate' AS end_date,
  elem->>'createdAt' AS created_at
FROM app_collections c,
LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.data) = 'array' THEN c.data ELSE '[]'::jsonb END) AS elem
WHERE c.collection_key = 'periods' AND c.is_chunked = FALSE
UNION ALL
SELECT
  r.data->>'id' AS id,
  r.data->>'name' AS name,
  COALESCE((r.data->>'isActive')::boolean, TRUE) AS is_active,
  r.data->>'startDate' AS start_date,
  r.data->>'endDate' AS end_date,
  r.data->>'createdAt' AS created_at
FROM app_collection_records r
WHERE r.collection_key = 'periods';

CREATE OR REPLACE VIEW v_items AS
SELECT
  elem->>'id' AS id,
  elem->>'periodId' AS period_id,
  elem->>'code' AS code,
  elem->>'accountId' AS account_id,
  elem->>'name' AS name,
  elem->>'categoryId' AS category_id,
  elem->>'unit' AS unit,
  elem->>'barcode' AS barcode,
  COALESCE((elem->>'price')::numeric, 0) AS price,
  COALESCE((elem->>'reorderThreshold')::numeric, 0) AS reorder_threshold,
  COALESCE((elem->>'isActive')::boolean, TRUE) AS is_active
FROM app_collections c,
LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.data) = 'array' THEN c.data ELSE '[]'::jsonb END) AS elem
WHERE c.collection_key = 'items' AND c.is_chunked = FALSE
UNION ALL
SELECT
  r.data->>'id' AS id,
  r.data->>'periodId' AS period_id,
  r.data->>'code' AS code,
  r.data->>'accountId' AS account_id,
  r.data->>'name' AS name,
  r.data->>'categoryId' AS category_id,
  r.data->>'unit' AS unit,
  r.data->>'barcode' AS barcode,
  COALESCE((r.data->>'price')::numeric, 0) AS price,
  COALESCE((r.data->>'reorderThreshold')::numeric, 0) AS reorder_threshold,
  COALESCE((r.data->>'isActive')::boolean, TRUE) AS is_active
FROM app_collection_records r
WHERE r.collection_key = 'items';

CREATE OR REPLACE VIEW v_products AS
SELECT
  elem->>'id' AS id,
  elem->>'periodId' AS period_id,
  elem->>'code' AS code,
  elem->>'accountId' AS account_id,
  elem->>'name' AS name,
  elem->>'categoryId' AS category_id,
  elem->>'unit' AS unit,
  elem->>'barcode' AS barcode,
  COALESCE((elem->>'salePrice')::numeric, 0) AS sale_price,
  COALESCE((elem->>'cogsPrice')::numeric, 0) AS cogs_price,
  COALESCE((elem->>'isWip')::boolean, FALSE) AS is_wip
FROM app_collections c,
LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.data) = 'array' THEN c.data ELSE '[]'::jsonb END) AS elem
WHERE c.collection_key = 'products' AND c.is_chunked = FALSE
UNION ALL
SELECT
  r.data->>'id' AS id,
  r.data->>'periodId' AS period_id,
  r.data->>'code' AS code,
  r.data->>'accountId' AS account_id,
  r.data->>'name' AS name,
  r.data->>'categoryId' AS category_id,
  r.data->>'unit' AS unit,
  r.data->>'barcode' AS barcode,
  COALESCE((r.data->>'salePrice')::numeric, 0) AS sale_price,
  COALESCE((r.data->>'cogsPrice')::numeric, 0) AS cogs_price,
  COALESCE((r.data->>'isWip')::boolean, FALSE) AS is_wip
FROM app_collection_records r
WHERE r.collection_key = 'products';

CREATE OR REPLACE VIEW v_product_formulas AS
SELECT
  elem->>'id' AS id,
  elem->>'periodId' AS period_id,
  elem->>'productId' AS product_account_code,
  elem->>'name' AS formula_name,
  COALESCE((elem->>'isActive')::boolean, TRUE) AS is_active,
  elem->'ingredients' AS ingredients
FROM app_collections c,
LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.data) = 'array' THEN c.data ELSE '[]'::jsonb END) AS elem
WHERE c.collection_key = 'productFormulas' AND c.is_chunked = FALSE
UNION ALL
SELECT
  r.data->>'id' AS id,
  r.data->>'periodId' AS period_id,
  r.data->>'productId' AS product_account_code,
  r.data->>'name' AS formula_name,
  COALESCE((r.data->>'isActive')::boolean, TRUE) AS is_active,
  r.data->'ingredients' AS ingredients
FROM app_collection_records r
WHERE r.collection_key = 'productFormulas';

CREATE OR REPLACE VIEW v_personnel AS
SELECT
  elem->>'id' AS id,
  elem->>'periodId' AS period_id,
  elem->>'employeeCode' AS employee_code,
  elem->>'accountCode' AS account_code,
  elem->>'attendanceCode' AS attendance_code,
  COALESCE(elem->>'firstName', '') AS first_name,
  COALESCE(elem->>'lastName', '') AS last_name,
  elem->>'nationalId' AS national_id,
  COALESCE((elem->>'isActive')::boolean, TRUE) AS is_active
FROM app_collections c,
LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.data) = 'array' THEN c.data ELSE '[]'::jsonb END) AS elem
WHERE c.collection_key = 'personnel' AND c.is_chunked = FALSE
UNION ALL
SELECT
  r.data->>'id' AS id,
  r.data->>'periodId' AS period_id,
  r.data->>'employeeCode' AS employee_code,
  r.data->>'accountCode' AS account_code,
  r.data->>'attendanceCode' AS attendance_code,
  COALESCE(r.data->>'firstName', '') AS first_name,
  COALESCE(r.data->>'lastName', '') AS last_name,
  r.data->>'nationalId' AS national_id,
  COALESCE((r.data->>'isActive')::boolean, TRUE) AS is_active
FROM app_collection_records r
WHERE r.collection_key = 'personnel';

CREATE OR REPLACE VIEW v_customers AS
SELECT
  elem->>'id' AS id,
  elem->>'periodId' AS period_id,
  elem->>'code' AS code,
  elem->>'accountingCode' AS accounting_code,
  elem->>'name' AS name,
  elem->>'type' AS customer_type,
  elem->>'phone' AS phone,
  COALESCE((elem->>'isActive')::boolean, TRUE) AS is_active
FROM app_collections c,
LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.data) = 'array' THEN c.data ELSE '[]'::jsonb END) AS elem
WHERE c.collection_key = 'customers' AND c.is_chunked = FALSE
UNION ALL
SELECT
  r.data->>'id' AS id,
  r.data->>'periodId' AS period_id,
  r.data->>'code' AS code,
  r.data->>'accountingCode' AS accounting_code,
  r.data->>'name' AS name,
  r.data->>'type' AS customer_type,
  r.data->>'phone' AS phone,
  COALESCE((r.data->>'isActive')::boolean, TRUE) AS is_active
FROM app_collection_records r
WHERE r.collection_key = 'customers';

CREATE OR REPLACE VIEW v_suppliers AS
SELECT
  elem->>'id' AS id,
  elem->>'periodId' AS period_id,
  elem->>'name' AS name,
  elem->>'phone' AS phone,
  COALESCE((elem->>'isActive')::boolean, TRUE) AS is_active
FROM app_collections c,
LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.data) = 'array' THEN c.data ELSE '[]'::jsonb END) AS elem
WHERE c.collection_key = 'suppliers' AND c.is_chunked = FALSE
UNION ALL
SELECT
  r.data->>'id' AS id,
  r.data->>'periodId' AS period_id,
  r.data->>'name' AS name,
  r.data->>'phone' AS phone,
  COALESCE((r.data->>'isActive')::boolean, TRUE) AS is_active
FROM app_collection_records r
WHERE r.collection_key = 'suppliers';

-- نمای پیکربندی منوی دیجیتال عمومی (QR Digital Menu Config)
CREATE OR REPLACE VIEW v_digital_menu_config AS
SELECT
  c.collection_key,
  COALESCE((c.data->>'enabled')::boolean, TRUE) AS is_enabled,
  c.data->'appearance'->>'cafeNameFa' AS cafe_name_fa,
  c.data->'appearance'->>'cafeNameEn' AS cafe_name_en,
  c.data->'appearance'->>'defaultLanguage' AS default_language,
  c.data->'appearance'->>'currencyMode' AS currency_mode,
  c.data->'appearance'->>'sourcePeriodId' AS source_period_id,
  c.version,
  c.updated_by,
  c.updated_at
FROM app_collections c
WHERE c.collection_key = 'digitalMenu';

-- ============================================================================
-- 8. فروشگاه آنلاین، سفارش‌ها، موجودی اتمیک، پرداخت ایران، پیک، CRM و پیامک
-- (Migration افزایشی و کاملاً سازگار با ساختار app_collections، SSE و tombstone)
-- تمامی مبالغ مالی با واحد canonical ریال (BIGINT) نگهداری می‌شوند.
-- ============================================================================

CREATE TABLE IF NOT EXISTS online_branch_settings (
  branch_id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  accepting_orders BOOLEAN NOT NULL DEFAULT TRUE,
  allow_delivery BOOLEAN NOT NULL DEFAULT TRUE,
  allow_pickup BOOLEAN NOT NULL DEFAULT TRUE,
  allow_pos_on_delivery BOOLEAN NOT NULL DEFAULT TRUE,
  allow_cash_pickup BOOLEAN NOT NULL DEFAULT TRUE,
  allow_online_gateway BOOLEAN NOT NULL DEFAULT TRUE,
  currency_mode TEXT NOT NULL DEFAULT 'toman',
  min_order_rial BIGINT NOT NULL DEFAULT 500000,
  packaging_fee_rial BIGINT NOT NULL DEFAULT 0,
  default_prep_minutes INTEGER NOT NULL DEFAULT 30,
  reservation_timeout_minutes INTEGER NOT NULL DEFAULT 20,
  open_hour TEXT NOT NULL DEFAULT '00:00',
  close_hour TEXT NOT NULL DEFAULT '00:00',
  closed_message_fa TEXT NOT NULL DEFAULT '',
  store_notice_fa TEXT NOT NULL DEFAULT '',
  support_phone TEXT NOT NULL DEFAULT '',
  pickup_address_fa TEXT NOT NULL DEFAULT '',
  delivery_zones_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  time_slots_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS online_product_inventory (
  branch_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  online_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  track_inventory BOOLEAN NOT NULL DEFAULT FALSE,
  daily_cap INTEGER NOT NULL DEFAULT 0,
  available_qty INTEGER NOT NULL DEFAULT 0,
  reserved_qty INTEGER NOT NULL DEFAULT 0,
  prep_minutes INTEGER NOT NULL DEFAULT 20,
  max_per_order INTEGER NOT NULL DEFAULT 20,
  is_custom_order BOOLEAN NOT NULL DEFAULT FALSE,
  options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_reset_date TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, product_id)
);

CREATE TABLE IF NOT EXISTS online_orders (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  public_order_code TEXT NOT NULL UNIQUE,
  tracking_token_hash TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  order_type TEXT NOT NULL DEFAULT 'retail',
  order_status TEXT NOT NULL DEFAULT 'new',
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  fulfillment_type TEXT NOT NULL DEFAULT 'delivery',
  delivery_status TEXT NOT NULL DEFAULT 'pending_assign',
  customer_id TEXT,
  customer_name TEXT NOT NULL,
  customer_mobile TEXT NOT NULL,
  delivery_zone_id TEXT,
  delivery_zone_name TEXT,
  delivery_address TEXT,
  delivery_notes TEXT,
  requested_slot TEXT,
  subtotal_rial BIGINT NOT NULL DEFAULT 0,
  delivery_fee_rial BIGINT NOT NULL DEFAULT 0,
  packaging_fee_rial BIGINT NOT NULL DEFAULT 0,
  discount_rial BIGINT NOT NULL DEFAULT 0,
  total_rial BIGINT NOT NULL DEFAULT 0,
  stock_reserved BOOLEAN NOT NULL DEFAULT FALSE,
  reservation_expires_at TIMESTAMPTZ,
  linked_production_order_id TEXT,
  staff_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_orders_branch_created
  ON online_orders (branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_online_orders_branch_status
  ON online_orders (branch_id, order_status, payment_status);

CREATE INDEX IF NOT EXISTS idx_online_orders_mobile
  ON online_orders (branch_id, customer_mobile);

CREATE TABLE IF NOT EXISTS online_order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES online_orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_code TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'عدد',
  quantity INTEGER NOT NULL,
  unit_price_rial BIGINT NOT NULL,
  options_delta_rial BIGINT NOT NULL DEFAULT 0,
  line_total_rial BIGINT NOT NULL,
  selected_options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  item_note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_online_order_items_order
  ON online_order_items (order_id);

CREATE TABLE IF NOT EXISTS online_order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES online_orders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  actor_type TEXT NOT NULL DEFAULT 'system',
  actor_name TEXT NOT NULL DEFAULT 'system',
  note TEXT,
  metadata_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_order_events_order
  ON online_order_events (order_id, created_at ASC);

CREATE TABLE IF NOT EXISTS online_payment_transactions (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES online_orders(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  method TEXT NOT NULL,
  gateway_provider TEXT,
  amount_rial BIGINT NOT NULL,
  gateway_currency TEXT NOT NULL DEFAULT 'IRR',
  status TEXT NOT NULL DEFAULT 'initiated',
  authority TEXT,
  ref_id TEXT,
  card_pan_masked TEXT,
  pos_terminal_id TEXT,
  pos_terminal_name TEXT,
  pos_rrn TEXT,
  treasury_receipt_id TEXT,
  confirmed_by TEXT,
  failure_reason TEXT,
  idempotency_key TEXT UNIQUE,
  raw_verify_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_payment_tx_order
  ON online_payment_transactions (order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_online_payment_tx_authority
  ON online_payment_transactions (authority) WHERE authority IS NOT NULL;

CREATE TABLE IF NOT EXISTS online_deliveries (
  order_id TEXT PRIMARY KEY REFERENCES online_orders(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  courier_name TEXT NOT NULL DEFAULT '',
  courier_phone TEXT NOT NULL DEFAULT '',
  zone_id TEXT,
  zone_name TEXT NOT NULL DEFAULT '',
  fee_rial BIGINT NOT NULL DEFAULT 0,
  assigned_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  delivery_note TEXT
);

CREATE TABLE IF NOT EXISTS payment_gateway_configs (
  branch_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  sandbox BOOLEAN NOT NULL DEFAULT TRUE,
  merchant_id TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  callback_base_url TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'IRR',
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, provider)
);

CREATE TABLE IF NOT EXISTS crm_customer_extensions (
  branch_id TEXT NOT NULL,
  mobile TEXT NOT NULL,
  customer_id TEXT,
  saved_addresses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  marketing_sms_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  marketing_consent_at TIMESTAMPTZ,
  marketing_consent_source TEXT,
  acquisition_channel TEXT NOT NULL DEFAULT 'in_store',
  birthday_jalali TEXT,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, mobile)
);

CREATE TABLE IF NOT EXISTS crm_followups (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  customer_mobile TEXT NOT NULL,
  customer_name TEXT,
  order_id TEXT,
  type TEXT NOT NULL DEFAULT 'followup',
  status TEXT NOT NULL DEFAULT 'open',
  summary TEXT NOT NULL,
  resolution_note TEXT,
  assigned_to TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_crm_followups_branch_mobile
  ON crm_followups (branch_id, customer_mobile, created_at DESC);

CREATE TABLE IF NOT EXISTS sms_configs (
  branch_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'none',
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  transactional_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  promotional_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  api_key TEXT NOT NULL DEFAULT '',
  sender_line TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL DEFAULT '',
  max_batch_size INTEGER NOT NULL DEFAULT 100,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sms_templates (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  title_fa TEXT NOT NULL,
  body_template TEXT NOT NULL,
  provider_template_name TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, event_key)
);

CREATE TABLE IF NOT EXISTS sms_campaigns (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  title TEXT NOT NULL,
  segment TEXT NOT NULL,
  message_body TEXT NOT NULL,
  target_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unconfigured',
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sms_logs (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  category TEXT NOT NULL,
  provider TEXT NOT NULL,
  recipient_mobile TEXT NOT NULL,
  recipient_name TEXT,
  order_id TEXT,
  campaign_id TEXT,
  message_body TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_message_id TEXT,
  error_message TEXT,
  actor_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sms_logs_branch_created
  ON sms_logs (branch_id, created_at DESC);

-- ============================================================================
-- 9. احراز هویت پیامکی مشتریان، موقعیت جغرافیایی، کرایه خودکار پیک و مالی پیک‌ها
-- ============================================================================

ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS branch_lat DOUBLE PRECISION;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS branch_lng DOUBLE PRECISION;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_pricing_mode TEXT NOT NULL DEFAULT 'distance';
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_base_fee_rial BIGINT NOT NULL DEFAULT 350000;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_included_km DOUBLE PRECISION NOT NULL DEFAULT 2;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_per_km_rial BIGINT NOT NULL DEFAULT 100000;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_road_factor DOUBLE PRECISION NOT NULL DEFAULT 1.28;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_max_radius_km DOUBLE PRECISION NOT NULL DEFAULT 15;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_free_above_rial BIGINT NOT NULL DEFAULT 5000000;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_rounding_step_rial BIGINT NOT NULL DEFAULT 50000;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_peak_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_avg_speed_kmh DOUBLE PRECISION NOT NULL DEFAULT 24;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_tiers_json JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS require_customer_login BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS customer_lat DOUBLE PRECISION;
ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS customer_lng DOUBLE PRECISION;
ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS delivery_distance_km DOUBLE PRECISION;
ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS delivery_estimated_minutes INTEGER;
ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS customer_account_id TEXT;

ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS courier_id TEXT;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS distance_km DOUBLE PRECISION;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS customer_lat DOUBLE PRECISION;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS customer_lng DOUBLE PRECISION;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS courier_wage_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS courier_tip_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS cod_expected_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS cod_collected_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS cod_method TEXT;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS cod_settled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS wage_settled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS online_customer_accounts (
  id TEXT PRIMARY KEY,
  mobile TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  birthday_jalali TEXT NOT NULL DEFAULT '',
  default_branch_id TEXT,
  saved_addresses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  marketing_sms_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  mobile_verified BOOLEAN NOT NULL DEFAULT FALSE,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_customer_accounts_mobile
  ON online_customer_accounts (mobile);

CREATE TABLE IF NOT EXISTS online_customer_otps (
  id TEXT PRIMARY KEY,
  mobile TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_customer_otps_mobile
  ON online_customer_otps (mobile, created_at DESC);

CREATE TABLE IF NOT EXISTS online_customer_sessions (
  token_hash TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES online_customer_accounts(id) ON DELETE CASCADE,
  mobile TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_customer_sessions_customer
  ON online_customer_sessions (customer_id);
CREATE INDEX IF NOT EXISTS idx_online_customer_sessions_expires
  ON online_customer_sessions (expires_at);

CREATE TABLE IF NOT EXISTS online_couriers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  mobile TEXT NOT NULL,
  national_id TEXT NOT NULL DEFAULT '',
  vehicle_type TEXT NOT NULL DEFAULT 'motor',
  vehicle_plate TEXT NOT NULL DEFAULT '',
  employment_type TEXT NOT NULL DEFAULT 'inhouse_commission',
  pay_model TEXT NOT NULL DEFAULT 'percent_of_fee',
  fixed_trip_wage_rial BIGINT NOT NULL DEFAULT 300000,
  commission_percent DOUBLE PRECISION NOT NULL DEFAULT 80,
  per_km_wage_rial BIGINT NOT NULL DEFAULT 80000,
  base_monthly_salary_rial BIGINT NOT NULL DEFAULT 0,
  bank_name TEXT NOT NULL DEFAULT '',
  bank_card_no TEXT NOT NULL DEFAULT '',
  bank_iban TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT 'available',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_couriers_branch
  ON online_couriers (branch_id, is_active);

CREATE TABLE IF NOT EXISTS online_courier_settlements (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  courier_id TEXT NOT NULL REFERENCES online_couriers(id) ON DELETE CASCADE,
  courier_name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'wage_payout',
  amount_rial BIGINT NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'bank_transfer',
  reference_no TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  linked_order_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  linked_expense_id TEXT,
  linked_treasury_id TEXT,
  created_by TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_courier_settlements_branch
  ON online_courier_settlements (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_online_courier_settlements_courier
  ON online_courier_settlements (courier_id, created_at DESC);

-- ============================================================================
-- 10. یکپارچه‌سازی صندوق سپیدار (Sepidar01) - جداول مستقل Staging و ممیزی
-- (کاملاً ایزوله از app_collections و جداول عملیاتی ERP؛ واحد مبالغ: ریال)
-- ============================================================================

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
  status TEXT NOT NULL DEFAULT 'active',
  mapped_stocks_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  mapped_cashes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sql_server_status TEXT NOT NULL DEFAULT 'unknown',
  sql_server_message TEXT NOT NULL DEFAULT '',
  erp_connection_status TEXT NOT NULL DEFAULT 'unknown',
  agent_version TEXT NOT NULL DEFAULT '',
  hostname TEXT NOT NULL DEFAULT '',
  sync_interval_sec INTEGER NOT NULL DEFAULT 120,
  sync_start_date TEXT,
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

CREATE TABLE IF NOT EXISTS sepidar_sync_runs (
  run_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  entity_type TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'incremental',
  status TEXT NOT NULL DEFAULT 'completed',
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

CREATE TABLE IF NOT EXISTS sepidar_staging_records (
  id TEXT PRIMARY KEY,
  source_system TEXT NOT NULL DEFAULT 'sepidar',
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  agent_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  entity_group TEXT NOT NULL,
  entity_type TEXT NOT NULL,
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
  match_status TEXT NOT NULL DEFAULT 'new',
  match_reason TEXT,
  suggested_action TEXT,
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
CREATE INDEX IF NOT EXISTS idx_sepidar_staging_branch_type_jalali
  ON sepidar_staging_records (branch_id, entity_type, jalali_date, id);
CREATE INDEX IF NOT EXISTS idx_sepidar_staging_branch_pending
  ON sepidar_staging_records (branch_id, entity_type, jalali_date, id)
  WHERE match_status <> 'transferred';
CREATE INDEX IF NOT EXISTS idx_sepidar_staging_sale_party_phone
  ON sepidar_staging_records (branch_id, jalali_date)
  WHERE entity_type = 'sale_invoice' AND COALESCE(payload_json->>'PartyPhone', '') <> '';
CREATE INDEX IF NOT EXISTS idx_sepidar_staging_updated
  ON sepidar_staging_records (branch_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS sepidar_status_mappings (
  branch_id TEXT NOT NULL,
  code_group TEXT NOT NULL,
  raw_code TEXT NOT NULL,
  mapped_meaning TEXT NOT NULL DEFAULT 'unmapped',
  label_fa TEXT NOT NULL DEFAULT '',
  is_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, code_group, raw_code)
);

CREATE TABLE IF NOT EXISTS sepidar_imported_documents (
  id TEXT PRIMARY KEY,
  staging_record_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  source_system TEXT NOT NULL DEFAULT 'sepidar',
  source_db_name TEXT NOT NULL DEFAULT 'Sepidar01',
  doc_type TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS sepidar_transfer_history (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  transfer_batch_id TEXT NOT NULL,
  transfer_scope TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS sepidar_monthly_control_figures (
  branch_id TEXT NOT NULL,
  jalali_year_month TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS sepidar_error_logs (
  id BIGSERIAL PRIMARY KEY,
  branch_id TEXT NOT NULL,
  agent_id TEXT,
  run_id TEXT,
  entity_type TEXT,
  source_id TEXT,
  severity TEXT NOT NULL DEFAULT 'error',
  error_code TEXT NOT NULL DEFAULT 'SYNC_ERROR',
  error_message TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sepidar_error_logs_branch
  ON sepidar_error_logs (branch_id, created_at DESC);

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

CREATE TABLE IF NOT EXISTS sepidar_cash_box_settings (
  branch_id TEXT NOT NULL,
  cash_source_id TEXT NOT NULL,
  cash_title TEXT NOT NULL DEFAULT '',
  opening_balance_rial BIGINT NOT NULL DEFAULT 0,
  opening_balance_date TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, cash_source_id)
);

CREATE TABLE IF NOT EXISTS sepidar_daily_cash_entries (
  branch_id TEXT NOT NULL,
  cash_source_id TEXT NOT NULL,
  entry_date TEXT NOT NULL,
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

-- ============================================================================
-- 14. ERP Double-Entry Accounting Core & Real Expense Ledger (Migration 002)
-- ============================================================================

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
  mapping_status TEXT NOT NULL DEFAULT 'pending_review',
  version INTEGER NOT NULL DEFAULT 1,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
  status TEXT NOT NULL DEFAULT 'draft',
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, document_family)
);

CREATE TABLE IF NOT EXISTS acc_period_controls (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  cutover_date TEXT,
  history_transfer_mode TEXT NOT NULL DEFAULT 'unset',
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

CREATE TABLE IF NOT EXISTS acc_voucher_sequences (
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  seq_key TEXT NOT NULL DEFAULT 'journal',
  last_number INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, period_id, seq_key)
);

CREATE TABLE IF NOT EXISTS acc_journal_vouchers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  voucher_no INTEGER NOT NULL,
  voucher_date TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  voucher_type TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'draft',
  description TEXT NOT NULL DEFAULT '',
  reference_no TEXT,
  attachment_name TEXT,
  attachment_url TEXT,
  total_debit BIGINT NOT NULL DEFAULT 0,
  total_credit BIGINT NOT NULL DEFAULT 0,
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
  debit BIGINT NOT NULL DEFAULT 0,
  credit BIGINT NOT NULL DEFAULT 0,
  source_line_id TEXT
);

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
  status TEXT NOT NULL DEFAULT 'draft',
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

-- Stage 2 (Phases 3-8): Subsystem Bridges, Post-Posting Drift Links, Depreciation Runs & Tax Settings
ALTER TABLE acc_fixed_assets ADD COLUMN IF NOT EXISTS notes TEXT NULL;

CREATE TABLE IF NOT EXISTS acc_subsystem_bridge_configs (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  bridge_key TEXT NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  debit_account_id TEXT NULL,
  credit_account_id TEXT NULL,
  secondary_account_id TEXT NULL,
  tertiary_account_id TEXT NULL,
  quaternary_account_id TEXT NULL,
  notes TEXT NULL,
  approved_by TEXT NULL,
  approved_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, bridge_key)
);

CREATE INDEX IF NOT EXISTS idx_acc_bridge_cfg_bp
  ON acc_subsystem_bridge_configs (branch_id, period_id);

CREATE TABLE IF NOT EXISTS acc_external_post_links (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  source_system TEXT NOT NULL,
  source_doc_type TEXT NOT NULL,
  source_doc_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_payload_hash TEXT NOT NULL,
  latest_payload_hash TEXT NOT NULL,
  journal_voucher_id TEXT NOT NULL,
  journal_voucher_no TEXT NOT NULL,
  drift_status TEXT NOT NULL DEFAULT 'synced',
  drift_detail TEXT NULL,
  posted_by TEXT NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_acc_ext_links_bp_src
  ON acc_external_post_links (branch_id, period_id, source_system);

CREATE TABLE IF NOT EXISTS acc_depreciation_runs (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  asset_id TEXT NOT NULL REFERENCES acc_fixed_assets(id) ON DELETE RESTRICT,
  asset_code TEXT NOT NULL,
  asset_title TEXT NOT NULL,
  jalali_month INTEGER NOT NULL CHECK (jalali_month >= 1 AND jalali_month <= 12),
  depreciation_amount BIGINT NOT NULL CHECK (depreciation_amount > 0),
  journal_voucher_id TEXT NOT NULL,
  journal_voucher_no TEXT NOT NULL,
  posted_by TEXT NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, asset_id, jalali_month)
);

CREATE INDEX IF NOT EXISTS idx_acc_dep_runs_bp
  ON acc_depreciation_runs (branch_id, period_id, jalali_month);

CREATE TABLE IF NOT EXISTS acc_tax_settings (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  is_approved BOOLEAN NOT NULL DEFAULT FALSE,
  vat_rate_percent NUMERIC(6, 2) NULL,
  vat_input_account_id TEXT NULL,
  vat_output_account_id TEXT NULL,
  withholding_tax_account_id TEXT NULL,
  payroll_tax_account_id TEXT NULL,
  notes TEXT NULL,
  approved_by TEXT NULL,
  approved_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id)
);


