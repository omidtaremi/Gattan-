-- ============================================================================
-- Migration 016: Backfill missing columns on acc_purchase_vat_ledger
-- Fixes runtime error: column "purchase_doc_id" does not exist
-- Safe on both fresh installations and upgraded legacy branch databases.
-- ============================================================================

CREATE TABLE IF NOT EXISTS acc_purchase_vat_ledger (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL DEFAULT '',
  period_id TEXT NOT NULL DEFAULT '',
  purchase_doc_id TEXT NOT NULL DEFAULT '',
  purchase_doc_no TEXT NOT NULL DEFAULT '',
  supplier_name TEXT NOT NULL DEFAULT '',
  doc_date TEXT NOT NULL DEFAULT '',
  taxable_base_rial BIGINT NOT NULL DEFAULT 0,
  exempt_base_rial BIGINT NOT NULL DEFAULT 0,
  vat_rate_percent NUMERIC(6, 2) NOT NULL DEFAULT 0,
  vat_amount_rial BIGINT NOT NULL DEFAULT 0,
  is_creditable BOOLEAN NOT NULL DEFAULT TRUE,
  creditable_vat_rial BIGINT NOT NULL DEFAULT 0,
  non_creditable_vat_rial BIGINT NOT NULL DEFAULT 0,
  journal_voucher_id TEXT NULL,
  journal_voucher_no TEXT NULL,
  notes TEXT NULL,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS branch_id TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS period_id TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS purchase_doc_id TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS purchase_doc_no TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS supplier_name TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS doc_date TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS taxable_base_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS exempt_base_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS vat_rate_percent NUMERIC(6, 2) NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS vat_amount_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS is_creditable BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS creditable_vat_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS non_creditable_vat_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS journal_voucher_id TEXT NULL;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS journal_voucher_no TEXT NULL;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS notes TEXT NULL;
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT 'system';
ALTER TABLE IF EXISTS acc_purchase_vat_ledger ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF to_regclass('public.acc_purchase_vat_ledger') IS NOT NULL THEN
    -- Backfill purchase_doc_id from legacy column names if present
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'acc_purchase_vat_ledger' AND column_name = 'purchase_invoice_id'
    ) THEN
      EXECUTE 'UPDATE acc_purchase_vat_ledger SET purchase_doc_id = COALESCE(NULLIF(purchase_doc_id, ''''), NULLIF(purchase_invoice_id::text, ''''), id) WHERE purchase_doc_id = ''''';
    ELSIF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'acc_purchase_vat_ledger' AND column_name = 'doc_id'
    ) THEN
      EXECUTE 'UPDATE acc_purchase_vat_ledger SET purchase_doc_id = COALESCE(NULLIF(purchase_doc_id, ''''), NULLIF(doc_id::text, ''''), id) WHERE purchase_doc_id = ''''';
    ELSIF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'acc_purchase_vat_ledger' AND column_name = 'source_doc_id'
    ) THEN
      EXECUTE 'UPDATE acc_purchase_vat_ledger SET purchase_doc_id = COALESCE(NULLIF(purchase_doc_id, ''''), NULLIF(source_doc_id::text, ''''), id) WHERE purchase_doc_id = ''''';
    ELSE
      UPDATE acc_purchase_vat_ledger
      SET purchase_doc_id = id
      WHERE purchase_doc_id = '';
    END IF;

    -- Backfill purchase_doc_no from legacy purchase_invoice_no / doc_no if present
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'acc_purchase_vat_ledger' AND column_name = 'purchase_invoice_no'
    ) THEN
      EXECUTE 'UPDATE acc_purchase_vat_ledger SET purchase_doc_no = COALESCE(NULLIF(purchase_doc_no, ''''), NULLIF(purchase_invoice_no::text, ''''), '''') WHERE purchase_doc_no = ''''';
    ELSIF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'acc_purchase_vat_ledger' AND column_name = 'doc_no'
    ) THEN
      EXECUTE 'UPDATE acc_purchase_vat_ledger SET purchase_doc_no = COALESCE(NULLIF(purchase_doc_no, ''''), NULLIF(doc_no::text, ''''), '''') WHERE purchase_doc_no = ''''';
    END IF;

    -- Create unique index only when no duplicate (branch_id, period_id, purchase_doc_id) exists
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.acc_purchase_vat_ledger'::regclass
        AND contype = 'u'
        AND pg_get_constraintdef(oid) LIKE '%purchase_doc_id%'
    ) AND NOT EXISTS (
      SELECT 1
      FROM acc_purchase_vat_ledger
      GROUP BY branch_id, period_id, purchase_doc_id
      HAVING COUNT(*) > 1
    ) THEN
      CREATE UNIQUE INDEX IF NOT EXISTS idx_acc_purchase_vat_unique_doc
        ON acc_purchase_vat_ledger (branch_id, period_id, purchase_doc_id);
    END IF;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_acc_purchase_vat_bp
  ON acc_purchase_vat_ledger (branch_id, period_id, doc_date DESC);
