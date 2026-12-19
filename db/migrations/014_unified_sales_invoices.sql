-- Unified Multi-Channel Sales Invoices (`pos_invoices`)
-- Consolidates ERP Fast POS (`erp_pos`), Sepidar POS/Sales (`sepidar`), and Online Store (`online_store`)
-- into a single authoritative sales invoice ledger with on-demand warehouse/COGS/GL posting and treasury receipt linking.

ALTER TABLE pos_invoices
  ADD COLUMN IF NOT EXISTS source_system TEXT NOT NULL DEFAULT 'erp_pos',
  ADD COLUMN IF NOT EXISTS source_label TEXT NOT NULL DEFAULT 'صندوق ERP',
  ADD COLUMN IF NOT EXISTS external_source_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS external_source_code TEXT NULL,
  ADD COLUMN IF NOT EXISTS linked_treasury_receipt_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS linked_treasury_receipt_no TEXT NULL,
  ADD COLUMN IF NOT EXISTS warehouse_exit_posted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS warehouse_exit_movement_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_return_doc BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill existing finalized/partially-returned ERP POS invoices as already having warehouse exit posted
UPDATE pos_invoices
SET warehouse_exit_posted = TRUE
WHERE source_system = 'erp_pos'
  AND status IN ('finalized', 'partially_returned')
  AND warehouse_exit_posted = FALSE;

CREATE INDEX IF NOT EXISTS idx_pos_invoices_source_date
  ON pos_invoices(branch_id, period_id, source_system, sale_date DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_invoices_external_unique
  ON pos_invoices(branch_id, period_id, source_system, external_source_id)
  WHERE external_source_id IS NOT NULL;
