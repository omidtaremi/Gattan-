/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Tracked, Transactional PostgreSQL Schema Migration Runner
 *
 * Replaces blind re-execution of migration files with an auditable `erp_schema_migrations`
 * registry per branch database. Each migration executes inside an explicit transaction
 * (`BEGIN ... COMMIT / ROLLBACK`), records checksum/duration/error, and is safe across
 * both fresh installations and upgraded databases.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Pool } from 'pg';

export interface MigrationHistoryRow {
  version: string;
  filename: string;
  checksum: string;
  status: 'applied' | 'failed';
  appliedAt: string;
  durationMs: number;
  errorMessage: string | null;
}

const ORDERED_BRANCH_MIGRATIONS: ReadonlyArray<{ version: string; filename: string }> = [
  // Note: 001_sepidar_pos_staging.sql is managed separately by sepidarPosRepo (shared/main agent registry + branch staging)
  { version: '002', filename: '002_erp_accounting_core.sql' },
  { version: '003', filename: '003_erp_accounting_stage2.sql' },
  { version: '004', filename: '004_erp_operations_core.sql' },
  { version: '005', filename: '005_erp_hardening_and_payroll_gl.sql' },
  { version: '006', filename: '006_saman_full_ledger_and_reports.sql' },
  { version: '007', filename: '007_erp_atomic_costing_and_saman_mapping.sql' },
  { version: '008', filename: '008_saman_unified_mappings.sql' },
  { version: '009', filename: '009_erp_full_operations_suite.sql' },
  { version: '010', filename: '010_daily_waste_conversion_and_sales.sql' },
  { version: '010b', filename: '010_pos_guest_phone.sql' },
  { version: '011', filename: '011_subitems_monthly_cogs_and_saman_drafts.sql' },
  { version: '012', filename: '012_coa_numbering_config.sql' },
  { version: '013', filename: '013_cashback_wallet.sql' },
  { version: '014', filename: '014_unified_sales_invoices.sql' },
  { version: '015', filename: '015_data_integrity_hardening.sql' },
  { version: '016', filename: '016_purchase_vat_ledger_columns.sql' },
  { version: '017', filename: '017_cashback_clawback_and_numeric_precision.sql' },
  { version: '018', filename: '018_collection_period_index.sql' },
  { version: '019', filename: '019_pos_invoices_perf_indexes.sql' },
  { version: '020', filename: '020_fixed_assets_module.sql' },
];

const completedBranchRuns = new Set<string>();
const inflightBranchRuns = new Map<string, Promise<void>>();

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

async function ensureMigrationsRegistryTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS erp_schema_migrations (
      version TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      checksum TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('applied', 'failed')),
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      duration_ms INTEGER NOT NULL DEFAULT 0,
      error_message TEXT NULL
    );
  `);
}

/**
 * Runs all ordered ERP migrations for a branch database inside individual transactions,
 * skipping versions already recorded as `applied` with matching checksum.
 */
export async function runTrackedBranchMigrations(pool: Pool, branchId: string): Promise<void> {
  if (completedBranchRuns.has(branchId)) return;
  const inflight = inflightBranchRuns.get(branchId);
  if (inflight) return inflight;

  const task = (async () => {
    const lockClient = await pool.connect();
    try {
      await lockClient.query(`SELECT pg_advisory_lock(hashtext($1))`, [`erp_mig:${branchId}`]);
      await ensureMigrationsRegistryTable(pool);
      const existingRes = await pool.query(
        `SELECT version, checksum, status FROM erp_schema_migrations`
      );
      const existingMap = new Map<string, { checksum: string; status: string }>();
      for (const r of existingRes.rows) {
        existingMap.set(String(r.version), {
          checksum: String(r.checksum || ''),
          status: String(r.status || ''),
        });
      }

      for (const mig of ORDERED_BRANCH_MIGRATIONS) {
        const migPath = path.resolve(process.cwd(), 'db', 'migrations', mig.filename);
        if (!fs.existsSync(migPath)) {
          throw new Error(`فایل Migration شماره ${mig.version} (${mig.filename}) یافت نشد.`);
        }
        const sql = fs.readFileSync(migPath, 'utf8');
        const sum = sha256(sql);
        const prev = existingMap.get(mig.version);

        // Skip already-applied migrations (even if legacy 005 was previously applied, 007 handles safe upgrades!)
        if (prev && prev.status === 'applied') {
          if (prev.checksum === sum || mig.version < '007') {
            continue;
          }
          throw new Error(
            `عدم تطابق checksum برای Migration شماره ${mig.version} (${mig.filename})؛ فایل پس از اجرا تغییر کرده است.`
          );
        }

      const started = Date.now();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        if (mig.version === '005') {
          await client.query(`
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS payroll_year INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS payroll_month INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS voucher_date TEXT NOT NULL DEFAULT '';
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS journal_voucher_id TEXT NOT NULL DEFAULT '';
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS journal_voucher_no TEXT NOT NULL DEFAULT '';
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'posted';
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS employee_count INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_gross_rial BIGINT NOT NULL DEFAULT 0;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_employer_insurance_rial BIGINT NOT NULL DEFAULT 0;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_worker_insurance_rial BIGINT NOT NULL DEFAULT 0;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_tax_rial BIGINT NOT NULL DEFAULT 0;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_other_deductions_rial BIGINT NOT NULL DEFAULT 0;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS total_net_payable_rial BIGINT NOT NULL DEFAULT 0;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversal_voucher_id TEXT NULL;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversal_voucher_no TEXT NULL;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversal_reason TEXT NULL;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversed_by TEXT NULL;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ NULL;
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT 'system';
            ALTER TABLE IF EXISTS acc_payroll_gl_vouchers ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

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

            ALTER TABLE IF EXISTS acc_reconciliation_reviews ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT 'open';
            ALTER TABLE IF EXISTS acc_reconciliation_reviews ADD COLUMN IF NOT EXISTS note TEXT NULL;
            ALTER TABLE IF EXISTS acc_reconciliation_reviews ADD COLUMN IF NOT EXISTS updated_by TEXT NOT NULL DEFAULT 'system';
            ALTER TABLE IF EXISTS acc_reconciliation_reviews ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
          `);
        }
        await client.query(sql);
        const durationMs = Math.max(0, Date.now() - started);
        await client.query(
          `INSERT INTO erp_schema_migrations (version, filename, checksum, status, applied_at, duration_ms, error_message)
           VALUES ($1, $2, $3, 'applied', NOW(), $4, NULL)
           ON CONFLICT (version) DO UPDATE SET
             filename = EXCLUDED.filename,
             checksum = EXCLUDED.checksum,
             status = 'applied',
             applied_at = NOW(),
             duration_ms = EXCLUDED.duration_ms,
             error_message = NULL`,
          [mig.version, mig.filename, sum, durationMs]
        );
        await client.query('COMMIT');
      } catch (err: any) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error after failed statement
        }
        const durationMs = Math.max(0, Date.now() - started);
        const errMsg = String(err?.message || err || 'Unknown migration error').slice(0, 1000);
        try {
          await pool.query(
            `INSERT INTO erp_schema_migrations (version, filename, checksum, status, applied_at, duration_ms, error_message)
             VALUES ($1, $2, $3, 'failed', NOW(), $4, $5)
             ON CONFLICT (version) DO UPDATE SET
               status = 'failed',
               applied_at = NOW(),
               duration_ms = EXCLUDED.duration_ms,
               error_message = EXCLUDED.error_message`,
            [mig.version, mig.filename, sum, durationMs, errMsg]
          );
        } catch {
          // do not mask original migration error
        }
        throw new Error(`خطا در اجرای Migration شماره ${mig.version} (${mig.filename}): ${errMsg}`);
      } finally {
        client.release();
      }
    }

      completedBranchRuns.add(branchId);
    } finally {
      await lockClient.query(`SELECT pg_advisory_unlock(hashtext($1))`, [`erp_mig:${branchId}`]).catch(() => undefined);
      lockClient.release();
    }
  })();

  inflightBranchRuns.set(branchId, task);
  try {
    await task;
  } finally {
    inflightBranchRuns.delete(branchId);
  }
}

export async function listBranchMigrationHistory(pool: Pool): Promise<MigrationHistoryRow[]> {
  await ensureMigrationsRegistryTable(pool);
  const res = await pool.query(
    `SELECT version, filename, checksum, status, applied_at, duration_ms, error_message
     FROM erp_schema_migrations
     ORDER BY version ASC`
  );
  return res.rows.map((r: any) => ({
    version: String(r.version),
    filename: String(r.filename),
    checksum: String(r.checksum),
    status: r.status === 'failed' ? 'failed' : 'applied',
    appliedAt: new Date(r.applied_at).toISOString(),
    durationMs: Number(r.duration_ms || 0),
    errorMessage: r.error_message ? String(r.error_message) : null,
  }));
}
