-- 019_pos_invoices_perf_indexes.sql
-- Composite sort indexes and optional trigram GIN indexes to accelerate
-- `pos_invoices` pagination, source filtering, and ILIKE search without altering data.

-- 1. Composite index matching the exact ORDER BY in listPosInvoicesPaged
CREATE INDEX IF NOT EXISTS idx_pos_invoices_bp_sort
  ON pos_invoices (branch_id, period_id, sale_date DESC, sale_time DESC, created_at DESC);

-- 2. Expression index for COALESCE(source_system, 'erp_pos') filter + sort
CREATE INDEX IF NOT EXISTS idx_pos_invoices_bp_source_sort
  ON pos_invoices (branch_id, period_id, (COALESCE(source_system, 'erp_pos')), sale_date DESC, sale_time DESC, created_at DESC);

-- 3. Trigram GIN indexes for fast ILIKE '%...%' search (safely guarded if pg_trgm is unavailable)
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS idx_pos_invoices_invoice_no_trgm
    ON pos_invoices USING gin (invoice_no gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_pos_invoices_customer_name_trgm
    ON pos_invoices USING gin (customer_name gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_pos_invoices_customer_phone_trgm
    ON pos_invoices USING gin (customer_phone gin_trgm_ops);
EXCEPTION
  WHEN insufficient_privilege OR undefined_file THEN
    RAISE NOTICE 'Skipping pg_trgm indexes: extension unavailable';
END $$;
