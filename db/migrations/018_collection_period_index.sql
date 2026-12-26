-- 018_collection_period_index.sql
-- Functional composite index to accelerate period-scoped pagination on large
-- `app_collection_records` collections (e.g., salesTransactions, treasuryReceipts,
-- attendanceRecords, shiftAssignments) without modifying any existing data.

CREATE INDEX IF NOT EXISTS idx_app_collection_records_key_period_order
  ON app_collection_records (collection_key, (COALESCE(data->>'periodId', '')), sort_order, record_id);
