-- =============================================================================
-- Migration 013: Customer Cashback Campaigns & Omnichannel Customer Wallet
-- =============================================================================
-- Supports:
-- - Cashback campaigns (draft / active / paused / ended) with eligible products,
--   Iran-timezone schedule, percentage + per-order Rial cap, validity days,
--   and channel scope (online / pos / both) + Sepidar POS auto-award flag.
-- - Immutable wallet ledger (reward_grant, reserve, consume, release, expire).
-- - Independent per-grant expiry tracking with FEFO consumption support.
-- - Atomic reservations per order/POS session with row locking & idempotency.
-- - Cached per-customer wallet summary kept consistent inside transactions.
-- =============================================================================

CREATE TABLE IF NOT EXISTS cashback_campaigns (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  product_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  cashback_percent NUMERIC(5, 2) NOT NULL CHECK (cashback_percent > 0 AND cashback_percent <= 100),
  max_reward_rial BIGINT NOT NULL CHECK (max_reward_rial >= 0),
  validity_days INTEGER NOT NULL CHECK (validity_days >= 1 AND validity_days <= 3650),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'ended')),
  channel_scope TEXT NOT NULL DEFAULT 'both' CHECK (channel_scope IN ('online', 'pos', 'both')),
  auto_award_on_sepidar_ingest BOOLEAN NOT NULL DEFAULT TRUE,
  priority INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT 'admin',
  updated_by TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_cashback_campaigns_branch_status
  ON cashback_campaigns (branch_id, status, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS customer_wallets (
  branch_id TEXT NOT NULL,
  customer_mobile TEXT NOT NULL,
  available_rial BIGINT NOT NULL DEFAULT 0 CHECK (available_rial >= 0),
  reserved_rial BIGINT NOT NULL DEFAULT 0 CHECK (reserved_rial >= 0),
  total_earned_rial BIGINT NOT NULL DEFAULT 0 CHECK (total_earned_rial >= 0),
  total_spent_rial BIGINT NOT NULL DEFAULT 0 CHECK (total_spent_rial >= 0),
  total_expired_rial BIGINT NOT NULL DEFAULT 0 CHECK (total_expired_rial >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, customer_mobile)
);

CREATE TABLE IF NOT EXISTS customer_wallet_grants (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  customer_mobile TEXT NOT NULL,
  campaign_id TEXT NULL REFERENCES cashback_campaigns(id) ON DELETE SET NULL,
  campaign_name TEXT NOT NULL,
  campaign_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_channel TEXT NOT NULL DEFAULT 'online' CHECK (source_channel IN ('online', 'pos_sepidar', 'pos_erp', 'manual')),
  source_order_id TEXT NOT NULL,
  source_order_code TEXT NOT NULL DEFAULT '',
  eligible_amount_rial BIGINT NOT NULL DEFAULT 0 CHECK (eligible_amount_rial >= 0),
  initial_rial BIGINT NOT NULL CHECK (initial_rial > 0),
  remaining_rial BIGINT NOT NULL CHECK (remaining_rial >= 0),
  reserved_rial BIGINT NOT NULL DEFAULT 0 CHECK (reserved_rial >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'exhausted', 'expired')),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  expired_processed_at TIMESTAMPTZ NULL,
  UNIQUE (branch_id, source_order_id)
);

CREATE INDEX IF NOT EXISTS idx_wallet_grants_fefo
  ON customer_wallet_grants (branch_id, customer_mobile, status, expires_at ASC, granted_at ASC);

CREATE TABLE IF NOT EXISTS customer_wallet_reservations (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_code TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT 'online' CHECK (channel IN ('online', 'pos_desk')),
  customer_mobile TEXT NOT NULL,
  total_reserved_rial BIGINT NOT NULL CHECK (total_reserved_rial > 0),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'consumed', 'released')),
  allocations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  pos_invoice_number TEXT NULL,
  pos_receipt_code TEXT NULL,
  actor_name TEXT NOT NULL DEFAULT 'customer',
  expires_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, order_id)
);

CREATE INDEX IF NOT EXISTS idx_wallet_reservations_customer
  ON customer_wallet_reservations (branch_id, customer_mobile, status, created_at DESC);

CREATE TABLE IF NOT EXISTS customer_wallet_ledger (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  customer_mobile TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('reward_grant', 'reserve', 'consume', 'release', 'expire')),
  amount_rial BIGINT NOT NULL CHECK (amount_rial > 0),
  signed_delta_rial BIGINT NOT NULL,
  available_after_rial BIGINT NOT NULL DEFAULT 0,
  reserved_after_rial BIGINT NOT NULL DEFAULT 0,
  order_id TEXT NULL,
  order_code TEXT NULL,
  campaign_id TEXT NULL,
  grant_id TEXT NULL,
  reservation_id TEXT NULL,
  channel TEXT NOT NULL DEFAULT 'online',
  actor_name TEXT NOT NULL DEFAULT 'system',
  note TEXT NOT NULL DEFAULT '',
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_ledger_customer_time
  ON customer_wallet_ledger (branch_id, customer_mobile, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_wallet_ledger_order
  ON customer_wallet_ledger (branch_id, order_id)
  WHERE order_id IS NOT NULL;

-- Extend online_orders safely with wallet & cashback columns
ALTER TABLE IF EXISTS online_orders
  ADD COLUMN IF NOT EXISTS wallet_credit_used_rial BIGINT NOT NULL DEFAULT 0;

ALTER TABLE IF EXISTS online_orders
  ADD COLUMN IF NOT EXISTS gross_total_rial BIGINT NOT NULL DEFAULT 0;

ALTER TABLE IF EXISTS online_orders
  ADD COLUMN IF NOT EXISTS cashback_campaign_id TEXT NULL;

ALTER TABLE IF EXISTS online_orders
  ADD COLUMN IF NOT EXISTS cashback_campaign_name TEXT NULL;

ALTER TABLE IF EXISTS online_orders
  ADD COLUMN IF NOT EXISTS cashback_reward_rial BIGINT NOT NULL DEFAULT 0;

ALTER TABLE IF EXISTS online_orders
  ADD COLUMN IF NOT EXISTS cashback_expires_at TIMESTAMPTZ NULL;

ALTER TABLE IF EXISTS online_orders
  ADD COLUMN IF NOT EXISTS cashback_awarded_at TIMESTAMPTZ NULL;
