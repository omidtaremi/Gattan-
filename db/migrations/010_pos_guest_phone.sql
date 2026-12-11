-- 010: Add optional guest/customer mobile number on POS invoices (no customer master record required)
ALTER TABLE IF EXISTS pos_invoices
  ADD COLUMN IF NOT EXISTS customer_phone TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_pos_invoices_customer_phone
  ON pos_invoices (branch_id, period_id, customer_phone)
  WHERE customer_phone IS NOT NULL AND customer_phone <> '';
