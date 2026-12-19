-- Migration 012: Configurable Chart of Accounts (Kol / Moin / Tafsili) Numbering Rules
-- Stores per-branch hierarchical/independent numbering patterns for Accounting CoA levels and floating subledgers.

CREATE TABLE IF NOT EXISTS erp_coa_numbering_configs (
  branch_id TEXT PRIMARY KEY,
  config_json JSONB NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
