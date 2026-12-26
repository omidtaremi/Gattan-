-- =============================================================================
-- Migration 017: Cashback Clawback Entry Type & Exact Numeric Precision
-- =============================================================================
-- 1) Allow 'clawback' entry_type in customer_wallet_ledger (for returns/cancels)
-- 2) Upgrade remaining DOUBLE PRECISION columns (conversion_factor,
--    commission_percent, qty_count) to exact NUMERIC types where present.
-- Safe and idempotent on both fresh and upgraded branch databases.
-- =============================================================================

DO $$
BEGIN
  IF to_regclass('public.customer_wallet_ledger') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = 'customer_wallet_ledger_entry_type_check'
        AND conrelid = 'customer_wallet_ledger'::regclass
    ) THEN
      ALTER TABLE customer_wallet_ledger DROP CONSTRAINT customer_wallet_ledger_entry_type_check;
    END IF;
    ALTER TABLE customer_wallet_ledger
      ADD CONSTRAINT customer_wallet_ledger_entry_type_check
      CHECK (entry_type IN ('reward_grant', 'reserve', 'consume', 'release', 'expire', 'clawback'));
  END IF;
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

DO $$
DECLARE
  r RECORD;
BEGIN
  -- Convert conversion_factor columns from DOUBLE PRECISION to NUMERIC(18, 6)
  FOR r IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name = 'conversion_factor'
      AND data_type IN ('double precision', 'real')
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE NUMERIC(18, 6) USING ROUND(%I::numeric, 6)',
      r.table_name, r.column_name, r.column_name
    );
  END LOOP;

  -- Convert commission_percent columns from DOUBLE PRECISION to NUMERIC(6, 2)
  FOR r IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name = 'commission_percent'
      AND data_type IN ('double precision', 'real')
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE NUMERIC(6, 2) USING ROUND(%I::numeric, 2)',
      r.table_name, r.column_name, r.column_name
    );
  END LOOP;

  -- Convert qty_count columns from DOUBLE PRECISION to NUMERIC(18, 4)
  FOR r IN
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name = 'qty_count'
      AND data_type IN ('double precision', 'real')
  LOOP
    EXECUTE format(
      'ALTER TABLE %I ALTER COLUMN %I TYPE NUMERIC(18, 4) USING ROUND(%I::numeric, 4)',
      r.table_name, r.column_name, r.column_name
    );
  END LOOP;
END $$;
