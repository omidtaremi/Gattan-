-- ============================================================================
-- Migration 006: Saman Full Ledger Staging (kol, moin, tafsili, personel, sanad, radif)
--                & Configurable Transfer Start Date
-- Strictly isolated from Sepidar POS and ERP operational tables.
-- Idempotent (IF NOT EXISTS) and safe to re-run on both primary & branch DBs.
-- ============================================================================

-- 1. Optional explicit sync_start_date on primary saman_agents table (falls back to period_start_date)
ALTER TABLE IF EXISTS saman_agents
  ADD COLUMN IF NOT EXISTS sync_start_date TEXT NULL;

-- 2. Raw Saman Chart of Accounts: kol
CREATE TABLE IF NOT EXISTS saman_raw_kol (
  id BIGSERIAL PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'saman',
  branch_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  kol_code TEXT NOT NULL,
  gorooh_code TEXT,
  title TEXT NOT NULL DEFAULT '',
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, installation_id, kol_code)
);
CREATE INDEX IF NOT EXISTS idx_saman_raw_kol_branch ON saman_raw_kol (branch_id, kol_code);

-- 3. Raw Saman Chart of Accounts: moin
CREATE TABLE IF NOT EXISTS saman_raw_moin (
  id BIGSERIAL PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'saman',
  branch_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  kol_code TEXT NOT NULL,
  moin_code TEXT NOT NULL,
  gorooh_code TEXT,
  title TEXT NOT NULL DEFAULT '',
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, installation_id, kol_code, moin_code)
);
CREATE INDEX IF NOT EXISTS idx_saman_raw_moin_branch ON saman_raw_moin (branch_id, kol_code, moin_code);

-- 4. Raw Saman Chart of Accounts: tafsili (with kol & moin hierarchy columns)
CREATE TABLE IF NOT EXISTS saman_raw_tafsili (
  id BIGSERIAL PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'saman',
  branch_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  tafsili_id TEXT NOT NULL,
  tafsili_code TEXT,
  title TEXT NOT NULL DEFAULT '',
  kol_code TEXT,
  moin_code TEXT,
  gorooh_code TEXT,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, installation_id, tafsili_id)
);
CREATE INDEX IF NOT EXISTS idx_saman_raw_tafsili_branch ON saman_raw_tafsili (branch_id, kol_code, moin_code);
CREATE INDEX IF NOT EXISTS idx_saman_raw_tafsili_id ON saman_raw_tafsili (branch_id, tafsili_id);

-- 5. Raw Saman Personnel: personel
CREATE TABLE IF NOT EXISTS saman_raw_personel (
  id BIGSERIAL PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'saman',
  branch_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  personel_id TEXT NOT NULL,
  personel_code TEXT,
  full_name TEXT NOT NULL DEFAULT '',
  national_code TEXT,
  mobile TEXT,
  position_title TEXT,
  department TEXT,
  is_active BOOLEAN,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, installation_id, personel_id)
);
CREATE INDEX IF NOT EXISTS idx_saman_raw_personel_branch ON saman_raw_personel (branch_id, personel_code);

-- 6. Raw Saman Accounting Documents Header: sanad (ALL documents, permanent + temporary; reports filter temporary=0)
CREATE TABLE IF NOT EXISTS saman_raw_sanad (
  id BIGSERIAL PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'saman',
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  sanad_code TEXT NOT NULL,
  sanad_number TEXT,
  temporary_raw TEXT,
  is_temporary BOOLEAN NOT NULL DEFAULT FALSE,
  ref TEXT,
  ref2 TEXT,
  ref3 TEXT,
  flags TEXT,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, installation_id, sanad_code)
);
CREATE INDEX IF NOT EXISTS idx_saman_raw_sanad_branch_period ON saman_raw_sanad (branch_id, period_id, is_temporary, sanad_code);

-- 7. Raw Saman Accounting Document Lines: radif (ALL lines from sync_start_date onward, including production)
CREATE TABLE IF NOT EXISTS saman_raw_radif (
  id BIGSERIAL PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'saman',
  branch_id TEXT NOT NULL,
  period_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  radif_serial TEXT NOT NULL,
  row_order INTEGER NOT NULL DEFAULT 0,
  sanad_code TEXT NOT NULL,
  radif_id TEXT,
  gorooh_code TEXT,
  kol_code TEXT,
  moin_code TEXT,
  sharh TEXT,
  qty_count DOUBLE PRECISION,
  unit_raw TEXT,
  rtype_raw TEXT,
  sum_rial DOUBLE PRECISION NOT NULL DEFAULT 0,
  date_raw TEXT,
  date_jalali TEXT,
  rate_rial DOUBLE PRECISION,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, period_id, installation_id, radif_serial)
);
CREATE INDEX IF NOT EXISTS idx_saman_raw_radif_sanad ON saman_raw_radif (branch_id, period_id, sanad_code, row_order);
CREATE INDEX IF NOT EXISTS idx_saman_raw_radif_date ON saman_raw_radif (branch_id, period_id, date_jalali);
