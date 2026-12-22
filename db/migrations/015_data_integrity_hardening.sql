-- ============================================================================
-- Migration 015: Data Integrity Hardening
-- 1. Enforce DB-level debit=credit balance invariant on all newly posted journal vouchers
--    (NOT VALID ensures zero breakage on pre-existing legacy rows while strictly validating
--    every subsequent INSERT/UPDATE on acc_journal_vouchers).
-- 2. Upgrade saman_raw_radif monetary columns from DOUBLE PRECISION to exact NUMERIC(20, 2)
--    to eliminate floating-point rounding drift in large Rial sums.
-- ============================================================================

DO $$
BEGIN
  IF to_regclass('public.acc_journal_vouchers') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conname = 'chk_acc_voucher_posted_balanced'
        AND conrelid = 'public.acc_journal_vouchers'::regclass
    ) THEN
      ALTER TABLE acc_journal_vouchers
        ADD CONSTRAINT chk_acc_voucher_posted_balanced
        CHECK (status <> 'posted' OR (total_debit = total_credit AND total_debit > 0))
        NOT VALID;
    END IF;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.saman_raw_radif') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'saman_raw_radif'
        AND column_name = 'sum_rial'
        AND data_type = 'double precision'
    ) THEN
      ALTER TABLE saman_raw_radif
        ALTER COLUMN sum_rial TYPE NUMERIC(20, 2)
        USING ROUND(COALESCE(sum_rial, 0)::numeric, 2);
    END IF;

    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'saman_raw_radif'
        AND column_name = 'rate_rial'
        AND data_type = 'double precision'
    ) THEN
      ALTER TABLE saman_raw_radif
        ALTER COLUMN rate_rial TYPE NUMERIC(20, 2)
        USING CASE WHEN rate_rial IS NULL THEN NULL ELSE ROUND(rate_rial::numeric, 2) END;
    END IF;
  END IF;
END $$;
