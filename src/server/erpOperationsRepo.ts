/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Enterprise ERP Operations Core Repository:
 * - Explicit VAT Item/Category Rules + Bulk Updates w/ Before/After Audit
 * - Saman Independent Reference Chart of Accounts (Paginated)
 * - Real Payroll Settlement Links & Treasury Reconciliation (No Double-Counting)
 * - Unified Immutable Inventory Movement Ledger, Weighted-Average Valuation & Stock Count Adjustments
 * - 5-Way Waste / Surplus / Production Returns Ledger
 * - Fast POS Shifts, Invoices, Mixed Payments, Credit Limits, Void/Return & GL/COGS/VAT Posting
 * - Comprehensive Same-Basis Reconciliation Engine with Drill-Down
 *
 * Supports both Branch-Isolated PostgreSQL (`004_erp_operations_core.sql`) and Local Preview Fallback.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { getPgPoolAsync, isPostgresModeActive } from './pgDb.ts';
import type { AuthUserLike } from '../shared/rbac.ts';
import {
  normalizeAccountingJalaliDate,
  roundRial,
  type AccAccount,
} from '../shared/accounting.ts';
import {
  computeInvoiceLineVat,
  type AccInventoryMovement,
  type AccInventorySettings,
  type AccPayrollSettlementLink,
  type AccVatChangeAuditEntry,
  type AccVatItemRule,
  type AccWasteSurplusEntry,
  type InventoryBalanceRow,
  type InventoryMovementType,
  type InventoryValuationMethod,
  type PayrollSettlementCategory,
  type PosInvoiceLine,
  type PosInvoiceRecord,
  type PosPaymentEntry,
  type PosQuickItemConfig,
  type PosShiftRecord,
  type SamanCoaReferenceEntry,
  type VatItemStatus,
  type VatRuleTargetType,
  type WasteSurplusCategory,
} from '../shared/erpOperations.ts';
import {
  approveAndPostVoucher,
  createOrUpdateJournalVoucher,
  getTrialBalance,
  listAccounts,
  listExpenseVouchers,
  listJournalVouchers,
  listSubledgers,
  logAccountingAudit,
  reversePostedVoucher,
  seedDefaultChartOfAccounts,
  upsertSubledger,
} from './accountingRepo.ts';
import type { AccSubledgerType } from '../shared/accounting.ts';
import {
  getTaxSettings,
  listExternalPostLinks,
} from './accountingStage2Repo.ts';

const initializedOpsBranches = new Set<string>();

interface LocalOpsStore {
  vatRules: AccVatItemRule[];
  vatAudit: AccVatChangeAuditEntry[];
  samanCoa: SamanCoaReferenceEntry[];
  inventorySettings: AccInventorySettings[];
  inventoryMovements: AccInventoryMovement[];
  wasteSurplus: AccWasteSurplusEntry[];
  posShifts: PosShiftRecord[];
  posInvoices: PosInvoiceRecord[];
  posQuickItems: PosQuickItemConfig[];
  payrollSettlements: AccPayrollSettlementLink[];
  seq: Map<string, number>;
}

const localOps: LocalOpsStore = {
  vatRules: [],
  vatAudit: [],
  samanCoa: [],
  inventorySettings: [],
  inventoryMovements: [],
  wasteSurplus: [],
  posShifts: [],
  posInvoices: [],
  posQuickItems: [],
  payrollSettlements: [],
  seq: new Map<string, number>(),
};

function genId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
}

function clampStr(val: unknown, maxLen: number): string {
  const s = String(val ?? '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function actorName(actor: AuthUserLike | null | undefined): string {
  return clampStr(actor?.username || actor?.fullName || actor?.name || 'system', 120);
}

function nextLocalSeq(key: string): number {
  const n = (localOps.seq.get(key) || 0) + 1;
  localOps.seq.set(key, n);
  return n;
}

async function getOpsPool(branchId: string): Promise<{ pg: boolean; pool: Pool | null }> {
  if (!isPostgresModeActive()) return { pg: false, pool: null };
  const pool = await getPgPoolAsync(branchId);
  if (!pool) return { pg: false, pool: null };
  if (!initializedOpsBranches.has(branchId)) {
    const migFiles = [
      '002_erp_accounting_core.sql',
      '003_erp_accounting_stage2.sql',
      '004_erp_operations_core.sql',
    ];
    for (const file of migFiles) {
      const migPath = path.resolve(process.cwd(), 'db', 'migrations', file);
      if (fs.existsSync(migPath)) {
        const sql = fs.readFileSync(migPath, 'utf8');
        await pool.query(sql);
      }
    }
    initializedOpsBranches.add(branchId);
  }
  return { pg: true, pool };
}

async function ensureAccountsForBranch(branchId: string, actor: AuthUserLike): Promise<AccAccount[]> {
  let accounts = await listAccounts(branchId);
  if (accounts.length === 0) {
    await seedDefaultChartOfAccounts(branchId, actor);
    accounts = await listAccounts(branchId);
  }
  return accounts;
}

function findAccountByCodeOrId(
  accounts: AccAccount[],
  preferredId: string | null | undefined,
  fallbackCodes: string[]
): AccAccount | null {
  if (preferredId) {
    const exact = accounts.find((a) => a.id === preferredId && a.isActive && a.isPostable);
    if (exact) return exact;
  }
  for (const code of fallbackCodes) {
    const byCode = accounts.find((a) => a.code === code && a.isActive && a.isPostable);
    if (byCode) return byCode;
  }
  return null;
}

async function ensureAutoSubledger(
  branchId: string,
  subledgerType: AccSubledgerType,
  code: string,
  title: string,
  actor: AuthUserLike
): Promise<string> {
  const existing = (await listSubledgers(branchId)).find((s) => s.code === code);
  if (existing) return existing.id;
  const created = await upsertSubledger(
    branchId,
    { code, title, subledgerType, isActive: true },
    actor,
    true
  );
  return created.id;
}

// ============================================================================
// 1. VAT ITEM/CATEGORY RULES & BULK UPDATES WITH AUDIT HISTORY
// ============================================================================

export async function listVatItemRules(
  branchId: string,
  periodId: string,
  filters?: { targetType?: VatRuleTargetType; vatStatus?: VatItemStatus; search?: string }
): Promise<AccVatItemRule[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: AccVatItemRule[];
  if (!pg || !pool) {
    rows = localOps.vatRules.filter((r) => r.branchId === branchId && r.periodId === periodId);
  } else {
    const res = await pool.query(
      `SELECT id, branch_id, period_id, target_type, target_id, target_code, target_name,
              vat_status, special_rate_percent, is_creditable_input, effective_from, notes,
              updated_by, updated_at
       FROM acc_vat_item_rules
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY target_type ASC, target_name ASC`,
      [branchId, periodId]
    );
    rows = res.rows.map((r: any) => ({
      id: r.id,
      branchId: r.branch_id,
      periodId: r.period_id,
      targetType: r.target_type,
      targetId: r.target_id,
      targetCode: r.target_code || '',
      targetName: r.target_name || '',
      vatStatus: r.vat_status,
      specialRatePercent: r.special_rate_percent !== null ? Number(r.special_rate_percent) : null,
      isCreditableInput: r.is_creditable_input !== false,
      effectiveFrom: r.effective_from || null,
      notes: r.notes || null,
      updatedBy: r.updated_by,
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  if (filters?.targetType) rows = rows.filter((r) => r.targetType === filters.targetType);
  if (filters?.vatStatus) rows = rows.filter((r) => r.vatStatus === filters.vatStatus);
  if (filters?.search) {
    const q = filters.search.trim().toLowerCase();
    rows = rows.filter(
      (r) =>
        r.targetName.toLowerCase().includes(q) ||
        r.targetCode.toLowerCase().includes(q) ||
        r.targetId.toLowerCase().includes(q)
    );
  }
  return rows;
}

export async function upsertVatItemRule(
  branchId: string,
  periodId: string,
  payload: {
    targetType: VatRuleTargetType;
    targetId: string;
    targetCode?: string;
    targetName: string;
    vatStatus: VatItemStatus;
    specialRatePercent?: number | null;
    isCreditableInput?: boolean;
    effectiveFrom?: string | null;
    notes?: string | null;
    reason?: string;
    batchId?: string;
  },
  actor: AuthUserLike
): Promise<AccVatItemRule> {
  const targetId = clampStr(payload.targetId, 120);
  if (!targetId) throw new Error('شناسه کالا یا دسته‌بندی الزامی است.');
  const validStatuses: VatItemStatus[] = ['taxable', 'exempt', 'special_rate', 'unspecified'];
  if (!validStatuses.includes(payload.vatStatus)) {
    throw new Error('وضعیت مالیاتی انتخاب‌شده نامعتبر است.');
  }
  if (
    payload.vatStatus === 'special_rate' &&
    (payload.specialRatePercent === null ||
      payload.specialRatePercent === undefined ||
      Number(payload.specialRatePercent) < 0 ||
      Number(payload.specialRatePercent) > 100)
  ) {
    throw new Error('برای وضعیت «نرخ خاص» وارد کردن درصد معتبر (۰ تا ۱۰۰) الزامی است.');
  }

  const specialRate =
    payload.vatStatus === 'special_rate' ? Number(payload.specialRatePercent) : null;
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const existingList = await listVatItemRules(branchId, periodId, { targetType: payload.targetType });
  const prev = existingList.find((r) => r.targetId === targetId);
  const beforeStatus: VatItemStatus = prev ? prev.vatStatus : 'unspecified';
  const beforeRate: number | null = prev ? prev.specialRatePercent : null;

  const record: AccVatItemRule = {
    id: prev?.id || genId('vatrule'),
    branchId,
    periodId,
    targetType: payload.targetType,
    targetId,
    targetCode: clampStr(payload.targetCode || '', 80),
    targetName: clampStr(payload.targetName || targetId, 200),
    vatStatus: payload.vatStatus,
    specialRatePercent: specialRate,
    isCreditableInput: payload.isCreditableInput !== false,
    effectiveFrom: payload.effectiveFrom ? normalizeAccountingJalaliDate(payload.effectiveFrom) : null,
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    updatedBy: actorStr,
    updatedAt: nowIso,
  };

  const auditEntry: AccVatChangeAuditEntry = {
    id: genId('vataud'),
    batchId: payload.batchId || genId('vatbatch'),
    branchId,
    periodId,
    targetType: record.targetType,
    targetId: record.targetId,
    targetName: record.targetName,
    beforeStatus,
    afterStatus: record.vatStatus,
    beforeRate,
    afterRate: record.specialRatePercent,
    reason: clampStr(payload.reason || 'تنظیم مستقیم وضعیت مالیاتی توسط حسابدار', 300),
    actorName: actorStr,
    createdAt: nowIso,
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const idx = localOps.vatRules.findIndex(
      (r) =>
        r.branchId === branchId &&
        r.periodId === periodId &&
        r.targetType === record.targetType &&
        r.targetId === record.targetId
    );
    if (idx >= 0) localOps.vatRules[idx] = record;
    else localOps.vatRules.push(record);
    localOps.vatAudit.unshift(auditEntry);
  } else {
    await pool.query(
      `INSERT INTO acc_vat_item_rules (
         id, branch_id, period_id, target_type, target_id, target_code, target_name,
         vat_status, special_rate_percent, is_creditable_input, effective_from, notes, updated_by, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
       ON CONFLICT (branch_id, period_id, target_type, target_id) DO UPDATE SET
         target_code = EXCLUDED.target_code,
         target_name = EXCLUDED.target_name,
         vat_status = EXCLUDED.vat_status,
         special_rate_percent = EXCLUDED.special_rate_percent,
         is_creditable_input = EXCLUDED.is_creditable_input,
         effective_from = EXCLUDED.effective_from,
         notes = EXCLUDED.notes,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [
        record.id,
        branchId,
        periodId,
        record.targetType,
        record.targetId,
        record.targetCode,
        record.targetName,
        record.vatStatus,
        record.specialRatePercent,
        record.isCreditableInput,
        record.effectiveFrom,
        record.notes,
        actorStr,
      ]
    );
    await pool.query(
      `INSERT INTO acc_vat_change_audit (
         id, batch_id, branch_id, period_id, target_type, target_id, target_name,
         before_status, after_status, before_rate, after_rate, reason, actor_name, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())`,
      [
        auditEntry.id,
        auditEntry.batchId,
        branchId,
        periodId,
        auditEntry.targetType,
        auditEntry.targetId,
        auditEntry.targetName,
        auditEntry.beforeStatus,
        auditEntry.afterStatus,
        auditEntry.beforeRate,
        auditEntry.afterRate,
        auditEntry.reason,
        auditEntry.actorName,
      ]
    );
  }

  return record;
}

export async function bulkUpdateVatItemRules(
  branchId: string,
  periodId: string,
  payload: {
    targets: Array<{
      targetType: VatRuleTargetType;
      targetId: string;
      targetCode?: string;
      targetName: string;
    }>;
    vatStatus: VatItemStatus;
    specialRatePercent?: number | null;
    isCreditableInput?: boolean;
    effectiveFrom?: string | null;
    reason: string;
    dryRun?: boolean;
  },
  actor: AuthUserLike
): Promise<{
  batchId: string;
  dryRun: boolean;
  affectedCount: number;
  preview: Array<{
    targetType: VatRuleTargetType;
    targetId: string;
    targetName: string;
    beforeStatus: VatItemStatus;
    afterStatus: VatItemStatus;
    beforeRate: number | null;
    afterRate: number | null;
  }>;
}> {
  const reason = clampStr(payload.reason, 300);
  if (!payload.dryRun && !reason) {
    throw new Error('ثبت علت تغییر گروهی وضعیت مالیاتی الزامی است.');
  }
  const targets = Array.isArray(payload.targets) ? payload.targets : [];
  if (targets.length === 0) throw new Error('حداقل یک کالا یا دسته‌بندی برای تغییر گروهی انتخاب کنید.');

  const existing = await listVatItemRules(branchId, periodId);
  const existingMap = new Map(existing.map((r) => [`${r.targetType}:${r.targetId}`, r]));
  const batchId = genId('vatbulk');
  const afterRate = payload.vatStatus === 'special_rate' ? Number(payload.specialRatePercent ?? 0) : null;

  const preview = targets.map((t) => {
    const prev = existingMap.get(`${t.targetType}:${t.targetId}`);
    return {
      targetType: t.targetType,
      targetId: t.targetId,
      targetName: t.targetName,
      beforeStatus: prev?.vatStatus || ('unspecified' as VatItemStatus),
      afterStatus: payload.vatStatus,
      beforeRate: prev?.specialRatePercent ?? null,
      afterRate,
    };
  });

  if (payload.dryRun) {
    return { batchId, dryRun: true, affectedCount: preview.length, preview };
  }

  for (const t of targets) {
    await upsertVatItemRule(
      branchId,
      periodId,
      {
        targetType: t.targetType,
        targetId: t.targetId,
        targetCode: t.targetCode,
        targetName: t.targetName,
        vatStatus: payload.vatStatus,
        specialRatePercent: payload.specialRatePercent,
        isCreditableInput: payload.isCreditableInput,
        effectiveFrom: payload.effectiveFrom,
        reason,
        batchId,
      },
      actor
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'vat_bulk_update',
    entityId: batchId,
    action: 'bulk_update_vat_rules',
    actor,
    details: { count: targets.length, vatStatus: payload.vatStatus, reason },
  });

  return { batchId, dryRun: false, affectedCount: preview.length, preview };
}

export async function listVatChangeAudit(
  branchId: string,
  periodId: string,
  limit = 100
): Promise<AccVatChangeAuditEntry[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localOps.vatAudit
      .filter((a) => a.branchId === branchId && a.periodId === periodId)
      .slice(0, limit);
  }
  const res = await pool.query(
    `SELECT id, batch_id, branch_id, period_id, target_type, target_id, target_name,
            before_status, after_status, before_rate, after_rate, reason, actor_name, created_at
     FROM acc_vat_change_audit
     WHERE branch_id = $1 AND period_id = $2
     ORDER BY created_at DESC
     LIMIT $3`,
    [branchId, periodId, Math.max(1, Math.min(500, limit))]
  );
  return res.rows.map((r: any) => ({
    id: r.id,
    batchId: r.batch_id,
    branchId: r.branch_id,
    periodId: r.period_id,
    targetType: r.target_type,
    targetId: r.target_id,
    targetName: r.target_name || '',
    beforeStatus: r.before_status,
    afterStatus: r.after_status,
    beforeRate: r.before_rate !== null ? Number(r.before_rate) : null,
    afterRate: r.after_rate !== null ? Number(r.after_rate) : null,
    reason: r.reason,
    actorName: r.actor_name,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export function resolveEffectiveVatRule(
  rules: AccVatItemRule[],
  productId: string,
  categoryId?: string | null,
  isRawItem = false
): { vatStatus: VatItemStatus; specialRatePercent: number | null; isCreditableInput: boolean; source: string } {
  const exactType: VatRuleTargetType = isRawItem ? 'item' : 'product';
  const catType: VatRuleTargetType = isRawItem ? 'item_category' : 'product_category';
  const exact = rules.find((r) => r.targetType === exactType && r.targetId === productId);
  if (exact && exact.vatStatus !== 'unspecified') {
    return {
      vatStatus: exact.vatStatus,
      specialRatePercent: exact.specialRatePercent,
      isCreditableInput: exact.isCreditableInput,
      source: `rule:${exactType}:${productId}`,
    };
  }
  if (categoryId) {
    const cat = rules.find((r) => r.targetType === catType && r.targetId === categoryId);
    if (cat && cat.vatStatus !== 'unspecified') {
      return {
        vatStatus: cat.vatStatus,
        specialRatePercent: cat.specialRatePercent,
        isCreditableInput: cat.isCreditableInput,
        source: `rule:${catType}:${categoryId}`,
      };
    }
  }
  return {
    vatStatus: 'unspecified',
    specialRatePercent: null,
    isCreditableInput: true,
    source: 'unspecified',
  };
}

// ============================================================================
// 2. SAMAN INDEPENDENT REFERENCE COA (PAGINATED)
// ============================================================================

export async function upsertSamanCoaReferenceBatch(
  branchId: string,
  installationId: string,
  entries: Array<{
    sourceTable: 'kol' | 'moin' | 'tafsili' | 'Accounts';
    goroohCode?: string;
    kolCode?: string;
    moinCode?: string;
    tafsiliCode?: string;
    title: string;
    parentCode?: string | null;
    rawPayload?: Record<string, unknown>;
  }>
): Promise<{ upserted: number }> {
  const inst = clampStr(installationId || 'default', 120);
  const nowIso = new Date().toISOString();
  const { pg, pool } = await getOpsPool(branchId);
  let count = 0;

  for (const e of entries) {
    const goroohCode = clampStr(e.goroohCode || '', 40);
    const kolCode = clampStr(e.kolCode || '', 40);
    const moinCode = clampStr(e.moinCode || '', 40);
    const tafsiliCode = clampStr(e.tafsiliCode || '', 40);
    const title = clampStr(e.title || '', 240);
    if (!title) continue;

    if (!pg || !pool) {
      const idx = localOps.samanCoa.findIndex(
        (x) =>
          x.branchId === branchId &&
          x.installationId === inst &&
          x.sourceTable === e.sourceTable &&
          x.goroohCode === goroohCode &&
          x.kolCode === kolCode &&
          x.moinCode === moinCode &&
          x.tafsiliCode === tafsiliCode
      );
      const item: SamanCoaReferenceEntry = {
        id: idx >= 0 ? localOps.samanCoa[idx].id : genId('smcoa'),
        branchId,
        installationId: inst,
        sourceTable: e.sourceTable,
        goroohCode,
        kolCode,
        moinCode,
        tafsiliCode,
        title,
        parentCode: e.parentCode ? clampStr(e.parentCode, 80) : null,
        syncedAt: nowIso,
      };
      if (idx >= 0) localOps.samanCoa[idx] = item;
      else localOps.samanCoa.push(item);
      count++;
    } else {
      await pool.query(
        `INSERT INTO saman_coa_reference (
           id, branch_id, installation_id, source_table, gorooh_code, kol_code, moin_code,
           tafsili_code, title, parent_code, raw_payload, synced_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,NOW())
         ON CONFLICT (branch_id, installation_id, source_table, gorooh_code, kol_code, moin_code, tafsili_code)
         DO UPDATE SET title = EXCLUDED.title, parent_code = EXCLUDED.parent_code,
                       raw_payload = EXCLUDED.raw_payload, synced_at = NOW()`,
        [
          genId('smcoa'),
          branchId,
          inst,
          e.sourceTable,
          goroohCode,
          kolCode,
          moinCode,
          tafsiliCode,
          title,
          e.parentCode ? clampStr(e.parentCode, 80) : null,
          JSON.stringify(e.rawPayload || {}),
        ]
      );
      count++;
    }
  }
  return { upserted: count };
}

export async function listSamanCoaReference(
  branchId: string,
  params?: {
    sourceTable?: 'kol' | 'moin' | 'tafsili' | 'Accounts';
    goroohCode?: string;
    search?: string;
    page?: number;
    pageSize?: number;
  }
): Promise<{ items: SamanCoaReferenceEntry[]; total: number; page: number; pageSize: number; goroohList: string[] }> {
  const page = Math.max(1, Number(params?.page || 1));
  const pageSize = Math.max(10, Math.min(200, Number(params?.pageSize || 50)));
  const { pg, pool } = await getOpsPool(branchId);

  if (!pg || !pool) {
    let rows = localOps.samanCoa.filter((x) => x.branchId === branchId);
    const goroohList = Array.from(new Set(rows.map((x) => x.goroohCode).filter(Boolean))).sort();
    if (params?.sourceTable) rows = rows.filter((x) => x.sourceTable === params.sourceTable);
    if (params?.goroohCode) rows = rows.filter((x) => x.goroohCode === params.goroohCode);
    if (params?.search) {
      const q = params.search.trim().toLowerCase();
      rows = rows.filter(
        (x) =>
          x.title.toLowerCase().includes(q) ||
          x.kolCode.toLowerCase().includes(q) ||
          x.moinCode.toLowerCase().includes(q) ||
          x.tafsiliCode.toLowerCase().includes(q)
      );
    }
    const total = rows.length;
    const items = rows.slice((page - 1) * pageSize, page * pageSize);
    return { items, total, page, pageSize, goroohList };
  }

  const conds: string[] = ['branch_id = $1'];
  const vals: unknown[] = [branchId];
  if (params?.sourceTable) {
    vals.push(params.sourceTable);
    conds.push(`source_table = $${vals.length}`);
  }
  if (params?.goroohCode) {
    vals.push(params.goroohCode);
    conds.push(`gorooh_code = $${vals.length}`);
  }
  if (params?.search) {
    vals.push(`%${params.search.trim()}%`);
    const p = vals.length;
    conds.push(`(title ILIKE $${p} OR kol_code ILIKE $${p} OR moin_code ILIKE $${p} OR tafsili_code ILIKE $${p})`);
  }
  const where = conds.join(' AND ');
  const countRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM saman_coa_reference WHERE ${where}`, vals);
  const total = Number(countRes.rows[0]?.cnt || 0);

  const goroohRes = await pool.query(
    `SELECT DISTINCT gorooh_code FROM saman_coa_reference WHERE branch_id = $1 AND gorooh_code <> '' ORDER BY gorooh_code ASC`,
    [branchId]
  );
  const goroohList = goroohRes.rows.map((r: any) => String(r.gorooh_code));

  vals.push(pageSize, (page - 1) * pageSize);
  const rowsRes = await pool.query(
    `SELECT id, branch_id, installation_id, source_table, gorooh_code, kol_code, moin_code,
            tafsili_code, title, parent_code, synced_at
     FROM saman_coa_reference
     WHERE ${where}
     ORDER BY gorooh_code ASC, source_table ASC, kol_code ASC, moin_code ASC, tafsili_code ASC
     LIMIT $${vals.length - 1} OFFSET $${vals.length}`,
    vals
  );
  const items: SamanCoaReferenceEntry[] = rowsRes.rows.map((r: any) => ({
    id: r.id,
    branchId: r.branch_id,
    installationId: r.installation_id,
    sourceTable: r.source_table,
    goroohCode: r.gorooh_code || '',
    kolCode: r.kol_code || '',
    moinCode: r.moin_code || '',
    tafsiliCode: r.tafsili_code || '',
    title: r.title,
    parentCode: r.parent_code || null,
    syncedAt: new Date(r.synced_at).toISOString(),
  }));

  return { items, total, page, pageSize, goroohList };
}

// ============================================================================
// 3. PAYROLL SETTLEMENT LINKS & TREASURY RECONCILIATION (ZERO DOUBLE-COUNTING)
// ============================================================================

export async function listPayrollSettlementLinks(
  branchId: string,
  periodId: string,
  payrollPeriodId?: string
): Promise<AccPayrollSettlementLink[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localOps.payrollSettlements.filter(
      (l) =>
        l.branchId === branchId &&
        l.periodId === periodId &&
        (!payrollPeriodId || l.payrollPeriodId === payrollPeriodId)
    );
  }
  const vals: unknown[] = [branchId, periodId];
  let extra = '';
  if (payrollPeriodId) {
    vals.push(payrollPeriodId);
    extra = ` AND payroll_period_id = $${vals.length}`;
  }
  const res = await pool.query(
    `SELECT id, branch_id, period_id, payroll_period_id, payroll_month, payroll_year,
            employee_code, employee_name, treasury_payment_id, treasury_payment_no,
            settlement_category, amount_rial, payment_date, journal_voucher_id, journal_voucher_no,
            status, source_key, notes, created_by, created_at
     FROM acc_payroll_settlement_links
     WHERE branch_id = $1 AND period_id = $2 ${extra}
     ORDER BY created_at DESC`,
    vals
  );
  return res.rows.map((r: any) => ({
    id: r.id,
    branchId: r.branch_id,
    periodId: r.period_id,
    payrollPeriodId: r.payroll_period_id,
    payrollMonth: Number(r.payroll_month || 0),
    payrollYear: Number(r.payroll_year || 0),
    employeeCode: r.employee_code || null,
    employeeName: r.employee_name || null,
    treasuryPaymentId: r.treasury_payment_id || null,
    treasuryPaymentNo: r.treasury_payment_no || null,
    settlementCategory: r.settlement_category,
    amountRial: roundRial(r.amount_rial),
    paymentDate: r.payment_date,
    journalVoucherId: r.journal_voucher_id || null,
    journalVoucherNo: r.journal_voucher_no || null,
    status: r.status,
    sourceKey: r.source_key,
    notes: r.notes || null,
    createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/**
 * Posts a payroll liability settlement (Dr Payroll/Tax/Insurance Payable, Cr Cash/Bank).
 * NEVER posts salary expense on payment (eliminates double-counting with payroll accrual).
 * Never exposes sensitive personal data in public GL descriptions.
 */
export async function recordPayrollSettlementLink(
  branchId: string,
  periodId: string,
  payload: {
    payrollPeriodId: string;
    payrollMonth: number;
    payrollYear: number;
    employeeCode?: string | null;
    employeeName?: string | null;
    treasuryPaymentId?: string | null;
    treasuryPaymentNo?: string | null;
    settlementCategory: PayrollSettlementCategory;
    amountRial: number;
    paymentDate: string;
    paymentAccountId?: string | null; // Bank/Cash GL account
    liabilityAccountId?: string | null;
    notes?: string | null;
    sourceKey?: string;
  },
  actor: AuthUserLike
): Promise<{ link: AccPayrollSettlementLink; alreadyExisted: boolean }> {
  const amount = roundRial(payload.amountRial);
  if (amount <= 0) throw new Error('مبلغ پرداخت/تسویه حقوق باید بزرگ‌تر از صفر ریال باشد.');
  const payDate = normalizeAccountingJalaliDate(payload.paymentDate);
  if (!payDate) throw new Error('تاریخ پرداخت معتبر الزامی است.');

  const sourceKey =
    payload.sourceKey ||
    `payroll_settle:${payload.payrollPeriodId}:${payload.settlementCategory}:${payload.treasuryPaymentId || payload.treasuryPaymentNo || genId('p')}`;

  const existing = (await listPayrollSettlementLinks(branchId, periodId)).find(
    (l) => l.sourceKey === sourceKey
  );
  if (existing) return { link: existing, alreadyExisted: true };

  const accounts = await ensureAccountsForBranch(branchId, actor);
  const taxSettings = await getTaxSettings(branchId, periodId);

  let debitAcc: AccAccount | null = null;
  if (payload.settlementCategory === 'tax') {
    debitAcc = findAccountByCodeOrId(accounts, payload.liabilityAccountId || taxSettings.payrollTaxAccountId, [
      '3203',
      '3201',
    ]);
  } else if (payload.settlementCategory === 'insurance') {
    debitAcc = findAccountByCodeOrId(
      accounts,
      payload.liabilityAccountId || taxSettings.workerInsurancePayableAccountId || taxSettings.employerInsurancePayableAccountId,
      ['3202', '3203', '3201']
    );
  } else if (payload.settlementCategory === 'advance' || payload.settlementCategory === 'loan') {
    debitAcc = findAccountByCodeOrId(accounts, payload.liabilityAccountId, ['1401', '1201', '3201']);
  } else {
    debitAcc = findAccountByCodeOrId(accounts, payload.liabilityAccountId, ['3201']);
  }
  const creditAcc = findAccountByCodeOrId(accounts, payload.paymentAccountId, ['1102', '1101']);

  if (!debitAcc || !creditAcc) {
    throw new Error('حساب بدهی حقوق/مالیات/بیمه یا حساب بانک/صندوق برای ثبت سند پرداخت در کدینگ یافت نشد.');
  }

  const debitSubId = debitAcc.requiresSubledger
    ? await ensureAutoSubledger(branchId, 'personnel', `PR-${payload.payrollYear}-${payload.payrollMonth}`, `پرسنل ${payload.payrollYear}/${payload.payrollMonth}`, actor)
    : null;
  const creditSubId = creditAcc.requiresSubledger
    ? await ensureAutoSubledger(
        branchId,
        creditAcc.code === '1101' ? 'cash' : 'bank',
        creditAcc.code === '1101' ? 'CASH-MAIN' : 'BANK-MAIN',
        creditAcc.code === '1101' ? 'صندوق نقدی اصلی' : 'حساب بانکی اصلی',
        actor
      )
    : null;

  // Keep GL description free of PII (use payroll period + category + optional employee code only)
  const codeSuffix = payload.employeeCode ? ` — کد پرسنلی ${clampStr(payload.employeeCode, 30)}` : '';
  const voucherDesc = `تسویه تعهدات پرسنلی (${payload.settlementCategory}) ماه ${payload.payrollYear}/${payload.payrollMonth}${codeSuffix}`;

  const { voucher } = await createOrUpdateJournalVoucher(
    branchId,
    periodId,
    {
      voucherDate: payDate,
      effectiveDate: payDate,
      voucherType: 'normal',
      description: voucherDesc,
      referenceNo: payload.treasuryPaymentNo || payload.payrollPeriodId,
      sourceSystem: 'erp',
      sourceType: `payroll_settlement_${payload.settlementCategory}`,
      sourceDocumentId: payload.treasuryPaymentId || payload.payrollPeriodId,
      sourceKey: `gl_${sourceKey}`,
      lines: [
        { accountId: debitAcc.id, subledgerId: debitSubId, debit: amount, credit: 0, description: voucherDesc },
        { accountId: creditAcc.id, subledgerId: creditSubId, debit: 0, credit: amount, description: voucherDesc },
      ],
    },
    actor
  );
  const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
    allowSameUserSystemPost: true,
  });

  const nowIso = new Date().toISOString();
  const link: AccPayrollSettlementLink = {
    id: genId('prset'),
    branchId,
    periodId,
    payrollPeriodId: clampStr(payload.payrollPeriodId, 120),
    payrollMonth: Number(payload.payrollMonth || 0),
    payrollYear: Number(payload.payrollYear || 0),
    employeeCode: payload.employeeCode ? clampStr(payload.employeeCode, 40) : null,
    employeeName: payload.employeeName ? clampStr(payload.employeeName, 120) : null,
    treasuryPaymentId: payload.treasuryPaymentId ? clampStr(payload.treasuryPaymentId, 120) : null,
    treasuryPaymentNo: payload.treasuryPaymentNo ? clampStr(payload.treasuryPaymentNo, 120) : null,
    settlementCategory: payload.settlementCategory,
    amountRial: amount,
    paymentDate: payDate,
    journalVoucherId: posted.id,
    journalVoucherNo: String(posted.voucherNo),
    status: 'linked',
    sourceKey,
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    createdBy: actorName(actor),
    createdAt: nowIso,
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localOps.payrollSettlements.unshift(link);
  } else {
    await pool.query(
      `INSERT INTO acc_payroll_settlement_links (
         id, branch_id, period_id, payroll_period_id, payroll_month, payroll_year,
         employee_code, employee_name, treasury_payment_id, treasury_payment_no,
         settlement_category, amount_rial, payment_date, journal_voucher_id, journal_voucher_no,
         status, source_key, notes, created_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,NOW())`,
      [
        link.id,
        branchId,
        periodId,
        link.payrollPeriodId,
        link.payrollMonth,
        link.payrollYear,
        link.employeeCode,
        link.employeeName,
        link.treasuryPaymentId,
        link.treasuryPaymentNo,
        link.settlementCategory,
        link.amountRial,
        link.paymentDate,
        link.journalVoucherId,
        link.journalVoucherNo,
        link.status,
        link.sourceKey,
        link.notes,
        link.createdBy,
      ]
    );
  }

  return { link, alreadyExisted: false };
}

// ============================================================================
// 4. UNIFIED INVENTORY LEDGER, WEIGHTED-AVERAGE VALUATION & STOCK COUNT
// ============================================================================

export async function getInventorySettings(branchId: string, periodId: string): Promise<AccInventorySettings> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const found = localOps.inventorySettings.find((s) => s.branchId === branchId && s.periodId === periodId);
    if (found) return found;
  } else {
    const res = await pool.query(
      `SELECT id, branch_id, period_id, valuation_method, is_approved,
              cogs_account_id, inventory_raw_account_id, inventory_finished_account_id,
              wip_account_id, waste_loss_account_id, shrinkage_account_id, overage_account_id,
              notes, approved_by, approved_at, updated_at
       FROM acc_inventory_settings WHERE branch_id = $1 AND period_id = $2`,
      [branchId, periodId]
    );
    if (res.rows.length > 0) {
      const r: any = res.rows[0];
      return {
        id: r.id,
        branchId: r.branch_id,
        periodId: r.period_id,
        valuationMethod: r.valuation_method,
        isApproved: Boolean(r.is_approved),
        cogsAccountId: r.cogs_account_id || null,
        inventoryRawAccountId: r.inventory_raw_account_id || null,
        inventoryFinishedAccountId: r.inventory_finished_account_id || null,
        wipAccountId: r.wip_account_id || null,
        wasteLossAccountId: r.waste_loss_account_id || null,
        shrinkageAccountId: r.shrinkage_account_id || null,
        overageAccountId: r.overage_account_id || null,
        notes: r.notes || null,
        approvedBy: r.approved_by || null,
        approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
        updatedAt: new Date(r.updated_at).toISOString(),
      };
    }
  }
  return {
    id: `invset-${branchId}-${periodId}`,
    branchId,
    periodId,
    valuationMethod: 'weighted_average',
    isApproved: false,
    cogsAccountId: null,
    inventoryRawAccountId: null,
    inventoryFinishedAccountId: null,
    wipAccountId: null,
    wasteLossAccountId: null,
    shrinkageAccountId: null,
    overageAccountId: null,
    notes: null,
    approvedBy: null,
    approvedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export async function saveInventorySettings(
  branchId: string,
  periodId: string,
  payload: Partial<AccInventorySettings>,
  actor: AuthUserLike
): Promise<AccInventorySettings> {
  const prev = await getInventorySettings(branchId, periodId);
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const valuationMethod: InventoryValuationMethod =
    payload.valuationMethod === 'standard_cost' ? 'standard_cost' : 'weighted_average';
  const isApproved = payload.isApproved !== undefined ? Boolean(payload.isApproved) : prev.isApproved;

  const next: AccInventorySettings = {
    ...prev,
    valuationMethod,
    isApproved,
    cogsAccountId: payload.cogsAccountId !== undefined ? payload.cogsAccountId : prev.cogsAccountId,
    inventoryRawAccountId:
      payload.inventoryRawAccountId !== undefined ? payload.inventoryRawAccountId : prev.inventoryRawAccountId,
    inventoryFinishedAccountId:
      payload.inventoryFinishedAccountId !== undefined
        ? payload.inventoryFinishedAccountId
        : prev.inventoryFinishedAccountId,
    wipAccountId: payload.wipAccountId !== undefined ? payload.wipAccountId : prev.wipAccountId,
    wasteLossAccountId:
      payload.wasteLossAccountId !== undefined ? payload.wasteLossAccountId : prev.wasteLossAccountId,
    shrinkageAccountId:
      payload.shrinkageAccountId !== undefined ? payload.shrinkageAccountId : prev.shrinkageAccountId,
    overageAccountId: payload.overageAccountId !== undefined ? payload.overageAccountId : prev.overageAccountId,
    notes: payload.notes !== undefined ? (payload.notes ? clampStr(payload.notes, 400) : null) : prev.notes,
    approvedBy: isApproved ? actorStr : null,
    approvedAt: isApproved ? nowIso : null,
    updatedAt: nowIso,
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const idx = localOps.inventorySettings.findIndex((s) => s.branchId === branchId && s.periodId === periodId);
    if (idx >= 0) localOps.inventorySettings[idx] = next;
    else localOps.inventorySettings.push(next);
  } else {
    await pool.query(
      `INSERT INTO acc_inventory_settings (
         id, branch_id, period_id, valuation_method, is_approved,
         cogs_account_id, inventory_raw_account_id, inventory_finished_account_id,
         wip_account_id, waste_loss_account_id, shrinkage_account_id, overage_account_id,
         notes, approved_by, approved_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())
       ON CONFLICT (branch_id, period_id) DO UPDATE SET
         valuation_method = EXCLUDED.valuation_method,
         is_approved = EXCLUDED.is_approved,
         cogs_account_id = EXCLUDED.cogs_account_id,
         inventory_raw_account_id = EXCLUDED.inventory_raw_account_id,
         inventory_finished_account_id = EXCLUDED.inventory_finished_account_id,
         wip_account_id = EXCLUDED.wip_account_id,
         waste_loss_account_id = EXCLUDED.waste_loss_account_id,
         shrinkage_account_id = EXCLUDED.shrinkage_account_id,
         overage_account_id = EXCLUDED.overage_account_id,
         notes = EXCLUDED.notes,
         approved_by = EXCLUDED.approved_by,
         approved_at = EXCLUDED.approved_at,
         updated_at = NOW()`,
      [
        next.id,
        branchId,
        periodId,
        next.valuationMethod,
        next.isApproved,
        next.cogsAccountId,
        next.inventoryRawAccountId,
        next.inventoryFinishedAccountId,
        next.wipAccountId,
        next.wasteLossAccountId,
        next.shrinkageAccountId,
        next.overageAccountId,
        next.notes,
        next.approvedBy,
        next.approvedAt,
      ]
    );
  }
  return next;
}

export async function listInventoryMovements(
  branchId: string,
  periodId: string,
  filters?: {
    itemKind?: 'item' | 'product';
    itemId?: string;
    warehouseId?: string;
    movementType?: InventoryMovementType;
    limit?: number;
  }
): Promise<AccInventoryMovement[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: AccInventoryMovement[];
  if (!pg || !pool) {
    rows = localOps.inventoryMovements.filter((m) => m.branchId === branchId && m.periodId === periodId);
  } else {
    const res = await pool.query(
      `SELECT id, movement_no, branch_id, period_id, movement_type, item_kind, item_id, item_code,
              item_name, warehouse_id, warehouse_name, counterpart_warehouse_id, qty_delta, unit,
              conversion_factor, unit_cost_rial, total_cost_rial, effective_date, source_type,
              source_id, source_key, status, reversed_by_movement_id, journal_voucher_id,
              journal_voucher_no, reason, created_by, approved_by, created_at
       FROM acc_inventory_movements
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY effective_date ASC, created_at ASC`,
      [branchId, periodId]
    );
    rows = res.rows.map((r: any) => ({
      id: r.id,
      movementNo: r.movement_no,
      branchId: r.branch_id,
      periodId: r.period_id,
      movementType: r.movement_type,
      itemKind: r.item_kind,
      itemId: r.item_id,
      itemCode: r.item_code || '',
      itemName: r.item_name || '',
      warehouseId: r.warehouse_id,
      warehouseName: r.warehouse_name || '',
      counterpartWarehouseId: r.counterpart_warehouse_id || null,
      qtyDelta: Number(r.qty_delta || 0),
      unit: r.unit || 'عدد',
      conversionFactor: Number(r.conversion_factor || 1),
      unitCostRial: roundRial(r.unit_cost_rial),
      totalCostRial: roundRial(r.total_cost_rial),
      effectiveDate: r.effective_date,
      sourceType: r.source_type,
      sourceId: r.source_id,
      sourceKey: r.source_key,
      status: r.status,
      reversedByMovementId: r.reversed_by_movement_id || null,
      journalVoucherId: r.journal_voucher_id || null,
      journalVoucherNo: r.journal_voucher_no || null,
      reason: r.reason || null,
      createdBy: r.created_by,
      approvedBy: r.approved_by || null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  if (filters?.itemKind) rows = rows.filter((m) => m.itemKind === filters.itemKind);
  if (filters?.itemId) rows = rows.filter((m) => m.itemId === filters.itemId);
  if (filters?.warehouseId) rows = rows.filter((m) => m.warehouseId === filters.warehouseId);
  if (filters?.movementType) rows = rows.filter((m) => m.movementType === filters.movementType);
  if (filters?.limit) rows = rows.slice(-Math.max(1, filters.limit));
  return rows;
}

/**
 * Computes live inventory balances and moving weighted-average unit cost per (itemKind, itemId, warehouseId).
 */
export async function getInventoryBalances(
  branchId: string,
  periodId: string,
  filters?: { warehouseId?: string; itemKind?: 'item' | 'product'; onlyNegative?: boolean }
): Promise<{
  rows: InventoryBalanceRow[];
  totalInventoryValueRial: number;
  negativeCount: number;
  totalMovements: number;
}> {
  const movements = (await listInventoryMovements(branchId, periodId)).filter((m) => m.status === 'posted');
  const map = new Map<
    string,
    {
      row: InventoryBalanceRow;
      runningQty: number;
      runningVal: number;
    }
  >();

  for (const m of movements) {
    const key = `${m.itemKind}:${m.itemId}:${m.warehouseId}`;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        row: {
          itemKind: m.itemKind,
          itemId: m.itemId,
          itemCode: m.itemCode,
          itemName: m.itemName,
          warehouseId: m.warehouseId,
          warehouseName: m.warehouseName || m.warehouseId,
          unit: m.unit,
          openingQty: 0,
          inQty: 0,
          outQty: 0,
          endingQty: 0,
          weightedAvgUnitCostRial: m.unitCostRial,
          endingValueRial: 0,
          movementCount: 0,
          lastMovementDate: m.effectiveDate,
          isNegative: false,
        },
        runningQty: 0,
        runningVal: 0,
      };
      map.set(key, entry);
    }

    const q = Number(m.qtyDelta);
    if (m.movementType === 'opening_balance') {
      entry.row.openingQty += q;
      entry.runningQty += q;
      entry.runningVal += m.totalCostRial;
    } else if (q > 0) {
      entry.row.inQty += q;
      entry.runningQty += q;
      entry.runningVal += m.totalCostRial;
    } else if (q < 0) {
      const outAbs = Math.abs(q);
      entry.row.outQty += outAbs;
      entry.runningQty -= outAbs;
      entry.runningVal -= m.totalCostRial;
    }

    if (entry.runningQty > 0) {
      entry.row.weightedAvgUnitCostRial = Math.max(0, roundRial(entry.runningVal / entry.runningQty));
    } else if (m.unitCostRial > 0) {
      entry.row.weightedAvgUnitCostRial = m.unitCostRial;
    }

    entry.row.endingQty = Number(entry.runningQty.toFixed(4));
    entry.row.endingValueRial =
      entry.runningQty > 0
        ? Math.max(0, roundRial(entry.runningVal))
        : roundRial(entry.runningQty * entry.row.weightedAvgUnitCostRial);
    entry.row.isNegative = entry.row.endingQty < -0.0001;
    entry.row.movementCount += 1;
    if (!entry.row.lastMovementDate || m.effectiveDate > entry.row.lastMovementDate) {
      entry.row.lastMovementDate = m.effectiveDate;
    }
  }

  let rows = Array.from(map.values()).map((x) => x.row);
  if (filters?.warehouseId) rows = rows.filter((r) => r.warehouseId === filters.warehouseId);
  if (filters?.itemKind) rows = rows.filter((r) => r.itemKind === filters.itemKind);
  if (filters?.onlyNegative) rows = rows.filter((r) => r.isNegative);
  rows.sort((a, b) => a.itemName.localeCompare(b.itemName, 'fa'));

  const totalInventoryValueRial = rows.reduce((s, r) => s + r.endingValueRial, 0);
  const negativeCount = rows.filter((r) => r.isNegative).length;
  return { rows, totalInventoryValueRial, negativeCount, totalMovements: movements.length };
}

const OUTGOING_MOVEMENT_TYPES = new Set<InventoryMovementType>([
  'purchase_return',
  'sale_issue',
  'warehouse_transfer_out',
  'production_consumption',
  'waste_disposal',
  'stock_count_shortage',
  'internal_consumption',
]);

export async function postInventoryMovement(
  branchId: string,
  periodId: string,
  payload: {
    movementType: InventoryMovementType;
    itemKind: 'item' | 'product';
    itemId: string;
    itemCode?: string;
    itemName: string;
    warehouseId: string;
    warehouseName?: string;
    counterpartWarehouseId?: string | null;
    qty: number; // positive magnitude; direction enforced by movementType
    unit?: string;
    conversionFactor?: number;
    unitCostRial?: number; // required for receipts if no prior weighted avg
    effectiveDate: string;
    sourceType: string;
    sourceId: string;
    sourceKey: string;
    reason?: string | null;
    postToGl?: boolean;
  },
  actor: AuthUserLike
): Promise<{ movement: AccInventoryMovement; alreadyExisted: boolean }> {
  const existing = (await listInventoryMovements(branchId, periodId)).find(
    (m) => m.sourceKey === payload.sourceKey
  );
  if (existing) return { movement: existing, alreadyExisted: true };

  const absQty = Math.abs(Number(payload.qty || 0));
  if (absQty <= 0) throw new Error('مقدار گردش کالا باید بزرگ‌تر از صفر باشد.');
  const effDate = normalizeAccountingJalaliDate(payload.effectiveDate);
  if (!effDate) throw new Error('تاریخ مؤثر گردش انبار معتبر نیست.');

  const isOutgoing = OUTGOING_MOVEMENT_TYPES.has(payload.movementType);
  const qtyDelta = isOutgoing ? -absQty : absQty;

  const settings = await getInventorySettings(branchId, periodId);
  const balances = await getInventoryBalances(branchId, periodId, {
    warehouseId: payload.warehouseId,
    itemKind: payload.itemKind,
  });
  const currentBal = balances.rows.find((r) => r.itemId === payload.itemId);

  let unitCostRial = roundRial(payload.unitCostRial || 0);
  if (isOutgoing) {
    if (settings.valuationMethod === 'weighted_average' && currentBal && currentBal.weightedAvgUnitCostRial > 0) {
      unitCostRial = currentBal.weightedAvgUnitCostRial;
    } else if (unitCostRial <= 0 && currentBal && currentBal.weightedAvgUnitCostRial > 0) {
      unitCostRial = currentBal.weightedAvgUnitCostRial;
    }
  } else if (unitCostRial <= 0 && currentBal && currentBal.weightedAvgUnitCostRial > 0) {
    unitCostRial = currentBal.weightedAvgUnitCostRial;
  }

  const totalCostRial = roundRial(absQty * unitCostRial);

  let journalVoucherId: string | null = null;
  let journalVoucherNo: string | null = null;

  if (payload.postToGl && totalCostRial > 0) {
    const accounts = await ensureAccountsForBranch(branchId, actor);
    const invAcc = findAccountByCodeOrId(
      accounts,
      payload.itemKind === 'item' ? settings.inventoryRawAccountId : settings.inventoryFinishedAccountId,
      payload.itemKind === 'item' ? ['1301', '1303'] : ['1303', '1301']
    );
    const cogsAcc = findAccountByCodeOrId(accounts, settings.cogsAccountId, ['6101']);
    const wipAcc = findAccountByCodeOrId(accounts, settings.wipAccountId, ['1302', '1303']);
    const wasteAcc = findAccountByCodeOrId(accounts, settings.wasteLossAccountId, ['6102', '7103', '6101']);
    const shrinkAcc = findAccountByCodeOrId(accounts, settings.shrinkageAccountId, ['6102', '7301', '6101']);
    const overAcc = findAccountByCodeOrId(accounts, settings.overageAccountId, ['7501', '5101']);

    let drAcc: AccAccount | null = null;
    let crAcc: AccAccount | null = null;
    let glDesc = `سند انبار (${payload.movementType}) — ${payload.itemName}`;

    if (payload.movementType === 'sale_issue') {
      drAcc = cogsAcc;
      crAcc = invAcc;
      glDesc = `ثبت بهای تمام‌شده کالای فروش‌رفته — ${payload.itemName}`;
    } else if (payload.movementType === 'sale_return') {
      drAcc = invAcc;
      crAcc = cogsAcc;
      glDesc = `برگشت بهای تمام‌شده کالای برگشتی — ${payload.itemName}`;
    } else if (payload.movementType === 'waste_disposal') {
      drAcc = wasteAcc;
      crAcc = invAcc;
      glDesc = `ثبت هزینه ضایعات تاییدشده — ${payload.itemName}`;
    } else if (payload.movementType === 'stock_count_shortage') {
      drAcc = shrinkAcc;
      crAcc = invAcc;
      glDesc = `تعدیل کسری انبارگردانی تاییدشده — ${payload.itemName}`;
    } else if (payload.movementType === 'stock_count_overage') {
      drAcc = invAcc;
      crAcc = overAcc;
      glDesc = `تعدیل اضافی انبارگردانی تاییدشده — ${payload.itemName}`;
    } else if (payload.movementType === 'production_consumption') {
      drAcc = wipAcc;
      crAcc = invAcc;
      glDesc = `مصرف مواد در تولید — ${payload.itemName}`;
    } else if (payload.movementType === 'production_receipt') {
      drAcc = invAcc;
      crAcc = wipAcc;
      glDesc = `رسید محصول تولیدشده به انبار — ${payload.itemName}`;
    } else if (payload.movementType === 'internal_consumption') {
      drAcc = wasteAcc;
      crAcc = invAcc;
      glDesc = `مصرف داخلی انبار — ${payload.itemName}`;
    }

    if (drAcc && crAcc && drAcc.id !== crAcc.id) {
      const { voucher } = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: effDate,
          effectiveDate: effDate,
          voucherType: 'normal',
          description: glDesc,
          referenceNo: payload.sourceId,
          sourceSystem: 'erp',
          sourceType: `inv_${payload.movementType}`,
          sourceDocumentId: payload.sourceId,
          sourceKey: `inv_gl:${payload.sourceKey}`,
          lines: [
            {
              accountId: drAcc.id,
              warehouseId: payload.warehouseId,
              itemId: payload.itemId,
              debit: totalCostRial,
              credit: 0,
              description: glDesc,
            },
            {
              accountId: crAcc.id,
              warehouseId: payload.warehouseId,
              itemId: payload.itemId,
              debit: 0,
              credit: totalCostRial,
              description: glDesc,
            },
          ],
        },
        actor
      );
      const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
      });
      journalVoucherId = posted.id;
      journalVoucherNo = String(posted.voucherNo);
    }
  }

  const seqNo = nextLocalSeq(`inv:${branchId}:${periodId}`);
  const movement: AccInventoryMovement = {
    id: genId('invmov'),
    movementNo: `INV-${String(seqNo).padStart(5, '0')}`,
    branchId,
    periodId,
    movementType: payload.movementType,
    itemKind: payload.itemKind,
    itemId: clampStr(payload.itemId, 120),
    itemCode: clampStr(payload.itemCode || '', 80),
    itemName: clampStr(payload.itemName, 200),
    warehouseId: clampStr(payload.warehouseId, 120),
    warehouseName: clampStr(payload.warehouseName || payload.warehouseId, 160),
    counterpartWarehouseId: payload.counterpartWarehouseId ? clampStr(payload.counterpartWarehouseId, 120) : null,
    qtyDelta,
    unit: clampStr(payload.unit || 'عدد', 40),
    conversionFactor: Number(payload.conversionFactor || 1),
    unitCostRial,
    totalCostRial,
    effectiveDate: effDate,
    sourceType: clampStr(payload.sourceType, 80),
    sourceId: clampStr(payload.sourceId, 120),
    sourceKey: clampStr(payload.sourceKey, 200),
    status: 'posted',
    reversedByMovementId: null,
    journalVoucherId,
    journalVoucherNo,
    reason: payload.reason ? clampStr(payload.reason, 400) : null,
    createdBy: actorName(actor),
    approvedBy: actorName(actor),
    createdAt: new Date().toISOString(),
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localOps.inventoryMovements.push(movement);
  } else {
    const seqRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM acc_inventory_movements WHERE branch_id = $1 AND period_id = $2`,
      [branchId, periodId]
    );
    movement.movementNo = `INV-${String(Number(seqRes.rows[0]?.cnt || 0) + 1).padStart(5, '0')}`;
    await pool.query(
      `INSERT INTO acc_inventory_movements (
         id, movement_no, branch_id, period_id, movement_type, item_kind, item_id, item_code,
         item_name, warehouse_id, warehouse_name, counterpart_warehouse_id, qty_delta, unit,
         conversion_factor, unit_cost_rial, total_cost_rial, effective_date, source_type,
         source_id, source_key, status, journal_voucher_id, journal_voucher_no, reason,
         created_by, approved_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'posted',$22,$23,$24,$25,$26,NOW())`,
      [
        movement.id,
        movement.movementNo,
        branchId,
        periodId,
        movement.movementType,
        movement.itemKind,
        movement.itemId,
        movement.itemCode,
        movement.itemName,
        movement.warehouseId,
        movement.warehouseName,
        movement.counterpartWarehouseId,
        movement.qtyDelta,
        movement.unit,
        movement.conversionFactor,
        movement.unitCostRial,
        movement.totalCostRial,
        movement.effectiveDate,
        movement.sourceType,
        movement.sourceId,
        movement.sourceKey,
        movement.journalVoucherId,
        movement.journalVoucherNo,
        movement.reason,
        movement.createdBy,
        movement.approvedBy,
      ]
    );
  }

  return { movement, alreadyExisted: false };
}

export async function postWarehouseTransfer(
  branchId: string,
  periodId: string,
  payload: {
    transferId?: string;
    itemKind: 'item' | 'product';
    itemId: string;
    itemCode?: string;
    itemName: string;
    fromWarehouseId: string;
    fromWarehouseName?: string;
    toWarehouseId: string;
    toWarehouseName?: string;
    qty: number;
    unit?: string;
    effectiveDate: string;
    reason?: string;
  },
  actor: AuthUserLike
): Promise<{ outMovement: AccInventoryMovement; inMovement: AccInventoryMovement }> {
  if (payload.fromWarehouseId === payload.toWarehouseId) {
    throw new Error('انبار مبدأ و انبار مقصد نمی‌توانند یکسان باشند.');
  }
  const transferId = payload.transferId || genId('trf');
  const outRes = await postInventoryMovement(
    branchId,
    periodId,
    {
      movementType: 'warehouse_transfer_out',
      itemKind: payload.itemKind,
      itemId: payload.itemId,
      itemCode: payload.itemCode,
      itemName: payload.itemName,
      warehouseId: payload.fromWarehouseId,
      warehouseName: payload.fromWarehouseName,
      counterpartWarehouseId: payload.toWarehouseId,
      qty: payload.qty,
      unit: payload.unit,
      effectiveDate: payload.effectiveDate,
      sourceType: 'warehouse_transfer',
      sourceId: transferId,
      sourceKey: `transfer_out:${transferId}`,
      reason: payload.reason || `انتقال به انبار ${payload.toWarehouseName || payload.toWarehouseId}`,
      postToGl: false,
    },
    actor
  );

  const inRes = await postInventoryMovement(
    branchId,
    periodId,
    {
      movementType: 'warehouse_transfer_in',
      itemKind: payload.itemKind,
      itemId: payload.itemId,
      itemCode: payload.itemCode,
      itemName: payload.itemName,
      warehouseId: payload.toWarehouseId,
      warehouseName: payload.toWarehouseName,
      counterpartWarehouseId: payload.fromWarehouseId,
      qty: payload.qty,
      unit: payload.unit,
      unitCostRial: outRes.movement.unitCostRial,
      effectiveDate: payload.effectiveDate,
      sourceType: 'warehouse_transfer',
      sourceId: transferId,
      sourceKey: `transfer_in:${transferId}`,
      reason: payload.reason || `دریافت از انبار ${payload.fromWarehouseName || payload.fromWarehouseId}`,
      postToGl: false,
    },
    actor
  );

  return { outMovement: outRes.movement, inMovement: inRes.movement };
}

export async function postStockCountAdjustment(
  branchId: string,
  periodId: string,
  payload: {
    stockCountId: string;
    itemKind: 'item' | 'product';
    itemId: string;
    itemCode?: string;
    itemName: string;
    warehouseId: string;
    warehouseName?: string;
    systemQty: number;
    countedQty: number;
    unit?: string;
    unitCostRial?: number;
    effectiveDate: string;
    reason: string;
    isApprovedByManager: boolean;
  },
  actor: AuthUserLike
): Promise<{ movement: AccInventoryMovement | null; deltaQty: number; alreadyExisted: boolean }> {
  if (!payload.isApprovedByManager) {
    throw new Error('تعدیل موجودی انبارگردانی فقط پس از تأیید رسمی مدیر/حسابدار مجاز است.');
  }
  const delta = Number((Number(payload.countedQty) - Number(payload.systemQty)).toFixed(4));
  if (Math.abs(delta) < 0.0001) {
    return { movement: null, deltaQty: 0, alreadyExisted: false };
  }
  const movementType: InventoryMovementType = delta < 0 ? 'stock_count_shortage' : 'stock_count_overage';
  const res = await postInventoryMovement(
    branchId,
    periodId,
    {
      movementType,
      itemKind: payload.itemKind,
      itemId: payload.itemId,
      itemCode: payload.itemCode,
      itemName: payload.itemName,
      warehouseId: payload.warehouseId,
      warehouseName: payload.warehouseName,
      qty: Math.abs(delta),
      unit: payload.unit,
      unitCostRial: payload.unitCostRial,
      effectiveDate: payload.effectiveDate,
      sourceType: 'stock_count_adjustment',
      sourceId: payload.stockCountId,
      sourceKey: `stock_count_adj:${payload.stockCountId}:${payload.itemKind}:${payload.itemId}:${payload.warehouseId}`,
      reason: clampStr(payload.reason || 'تعدیل تاییدشده انبارگردانی', 350),
      postToGl: true,
    },
    actor
  );
  return { movement: res.movement, deltaQty: delta, alreadyExisted: res.alreadyExisted };
}

// ============================================================================
// 5. WASTE, SURPLUS & PRODUCTION RETURNS (5-WAY STRICT SEPARATION)
// ============================================================================

export async function listWasteSurplusEntries(
  branchId: string,
  periodId: string,
  filters?: { category?: WasteSurplusCategory; status?: string; departmentId?: string }
): Promise<AccWasteSurplusEntry[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: AccWasteSurplusEntry[];
  if (!pg || !pool) {
    rows = localOps.wasteSurplus.filter((w) => w.branchId === branchId && w.periodId === periodId);
  } else {
    const res = await pool.query(
      `SELECT id, doc_no, branch_id, period_id, category, disposition, item_kind, item_id,
              item_code, item_name, warehouse_id, qty, unit, effective_date, shift_name,
              department_id, department_name, reason, valuation_method, unit_cost_rial,
              total_value_rial, status, source_key, inventory_movement_id, journal_voucher_id,
              journal_voucher_no, recorded_by, approved_by, approved_at, created_at
       FROM acc_waste_surplus_ledger
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY effective_date DESC, created_at DESC`,
      [branchId, periodId]
    );
    rows = res.rows.map((r: any) => ({
      id: r.id,
      docNo: r.doc_no,
      branchId: r.branch_id,
      periodId: r.period_id,
      category: r.category,
      disposition: r.disposition,
      itemKind: r.item_kind,
      itemId: r.item_id,
      itemCode: r.item_code || '',
      itemName: r.item_name || '',
      warehouseId: r.warehouse_id,
      qty: Number(r.qty || 0),
      unit: r.unit || 'عدد',
      effectiveDate: r.effective_date,
      shiftName: r.shift_name || null,
      departmentId: r.department_id || null,
      departmentName: r.department_name || null,
      reason: r.reason,
      valuationMethod: r.valuation_method,
      unitCostRial: roundRial(r.unit_cost_rial),
      totalValueRial: roundRial(r.total_value_rial),
      status: r.status,
      sourceKey: r.source_key,
      inventoryMovementId: r.inventory_movement_id || null,
      journalVoucherId: r.journal_voucher_id || null,
      journalVoucherNo: r.journal_voucher_no || null,
      recordedBy: r.recorded_by,
      approvedBy: r.approved_by || null,
      approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  if (filters?.category) rows = rows.filter((r) => r.category === filters.category);
  if (filters?.status) rows = rows.filter((r) => r.status === filters.status);
  if (filters?.departmentId) rows = rows.filter((r) => r.departmentId === filters.departmentId);
  return rows;
}

export async function createWasteSurplusEntry(
  branchId: string,
  periodId: string,
  payload: {
    category: WasteSurplusCategory;
    disposition: 'restock_usable' | 'dispose_waste' | 'shortage_writeoff';
    itemKind: 'item' | 'product';
    itemId: string;
    itemCode?: string;
    itemName: string;
    warehouseId: string;
    qty: number;
    unit?: string;
    effectiveDate: string;
    shiftName?: string | null;
    departmentId?: string | null;
    departmentName?: string | null;
    reason: string;
    unitCostRial?: number;
    sourceKey?: string;
    autoApprove?: boolean;
  },
  actor: AuthUserLike
): Promise<{ entry: AccWasteSurplusEntry; alreadyExisted: boolean }> {
  const reason = clampStr(payload.reason, 400);
  if (!reason) throw new Error('ثبت علت برای ثبت مازاد/برگشتی/ضایعات/کسری تولید الزامی است.');
  const qty = Number(payload.qty || 0);
  if (qty <= 0) throw new Error('مقدار باید بزرگ‌تر از صفر باشد.');
  const effDate = normalizeAccountingJalaliDate(payload.effectiveDate);
  if (!effDate) throw new Error('تاریخ مؤثر معتبر الزامی است.');

  const sourceKey =
    payload.sourceKey ||
    `ws:${payload.category}:${payload.itemKind}:${payload.itemId}:${effDate}:${genId('k')}`;
  const existing = (await listWasteSurplusEntries(branchId, periodId)).find(
    (w) => w.sourceKey === sourceKey
  );
  if (existing) return { entry: existing, alreadyExisted: true };

  const settings = await getInventorySettings(branchId, periodId);
  const balances = await getInventoryBalances(branchId, periodId, {
    warehouseId: payload.warehouseId,
    itemKind: payload.itemKind,
  });
  const bal = balances.rows.find((r) => r.itemId === payload.itemId);
  const unitCostRial =
    roundRial(payload.unitCostRial || 0) > 0
      ? roundRial(payload.unitCostRial || 0)
      : bal?.weightedAvgUnitCostRial || 0;
  const totalValueRial = roundRial(qty * unitCostRial);

  const seqNo = nextLocalSeq(`ws:${branchId}:${periodId}`);
  const entry: AccWasteSurplusEntry = {
    id: genId('wsdoc'),
    docNo: `WS-${String(seqNo).padStart(5, '0')}`,
    branchId,
    periodId,
    category: payload.category,
    disposition: payload.disposition,
    itemKind: payload.itemKind,
    itemId: clampStr(payload.itemId, 120),
    itemCode: clampStr(payload.itemCode || '', 80),
    itemName: clampStr(payload.itemName, 200),
    warehouseId: clampStr(payload.warehouseId, 120),
    qty,
    unit: clampStr(payload.unit || 'عدد', 40),
    effectiveDate: effDate,
    shiftName: payload.shiftName ? clampStr(payload.shiftName, 80) : null,
    departmentId: payload.departmentId ? clampStr(payload.departmentId, 80) : null,
    departmentName: payload.departmentName ? clampStr(payload.departmentName, 140) : null,
    reason,
    valuationMethod: settings.valuationMethod,
    unitCostRial,
    totalValueRial,
    status: 'pending_approval',
    sourceKey,
    inventoryMovementId: null,
    journalVoucherId: null,
    journalVoucherNo: null,
    recordedBy: actorName(actor),
    approvedBy: null,
    approvedAt: null,
    createdAt: new Date().toISOString(),
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localOps.wasteSurplus.unshift(entry);
  } else {
    const seqRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM acc_waste_surplus_ledger WHERE branch_id = $1 AND period_id = $2`,
      [branchId, periodId]
    );
    entry.docNo = `WS-${String(Number(seqRes.rows[0]?.cnt || 0) + 1).padStart(5, '0')}`;
    await pool.query(
      `INSERT INTO acc_waste_surplus_ledger (
         id, doc_no, branch_id, period_id, category, disposition, item_kind, item_id,
         item_code, item_name, warehouse_id, qty, unit, effective_date, shift_name,
         department_id, department_name, reason, valuation_method, unit_cost_rial,
         total_value_rial, status, source_key, recorded_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'pending_approval',$22,$23,NOW())`,
      [
        entry.id,
        entry.docNo,
        branchId,
        periodId,
        entry.category,
        entry.disposition,
        entry.itemKind,
        entry.itemId,
        entry.itemCode,
        entry.itemName,
        entry.warehouseId,
        entry.qty,
        entry.unit,
        entry.effectiveDate,
        entry.shiftName,
        entry.departmentId,
        entry.departmentName,
        entry.reason,
        entry.valuationMethod,
        entry.unitCostRial,
        entry.totalValueRial,
        entry.sourceKey,
        entry.recordedBy,
      ]
    );
  }

  if (payload.autoApprove) {
    const approved = await approveWasteSurplusEntry(branchId, periodId, entry.id, actor);
    return { entry: approved, alreadyExisted: false };
  }
  return { entry, alreadyExisted: false };
}

export async function approveWasteSurplusEntry(
  branchId: string,
  periodId: string,
  entryId: string,
  actor: AuthUserLike
): Promise<AccWasteSurplusEntry> {
  const all = await listWasteSurplusEntries(branchId, periodId);
  const entry = all.find((x) => x.id === entryId);
  if (!entry) throw new Error('رکورد مازاد/ضایعات یافت نشد.');
  if (entry.status === 'approved') return entry; // Idempotent

  // Determine exact inventory movement type according to 5-way separation & disposition
  let movementType: InventoryMovementType;
  let postToGl = true;
  if (entry.disposition === 'restock_usable') {
    movementType =
      entry.category === 'return_to_production' ? 'production_receipt' : 'production_receipt';
    postToGl = false; // Usable EOD surplus/return stays valued in inventory (no fake loss)
  } else if (entry.disposition === 'shortage_writeoff' || entry.category === 'production_shortage') {
    movementType = 'stock_count_shortage';
    postToGl = true;
  } else {
    movementType = 'waste_disposal';
    postToGl = true;
  }

  const movRes = await postInventoryMovement(
    branchId,
    periodId,
    {
      movementType,
      itemKind: entry.itemKind,
      itemId: entry.itemId,
      itemCode: entry.itemCode,
      itemName: entry.itemName,
      warehouseId: entry.warehouseId,
      qty: entry.qty,
      unit: entry.unit,
      unitCostRial: entry.unitCostRial,
      effectiveDate: entry.effectiveDate,
      sourceType: `waste_surplus_${entry.category}`,
      sourceId: entry.id,
      sourceKey: `ws_mov:${entry.sourceKey}`,
      reason: `${entry.category}: ${entry.reason}`,
      postToGl,
    },
    actor
  );

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const target = localOps.wasteSurplus.find((x) => x.id === entryId)!;
    target.status = 'approved';
    target.inventoryMovementId = movRes.movement.id;
    target.journalVoucherId = movRes.movement.journalVoucherId || null;
    target.journalVoucherNo = movRes.movement.journalVoucherNo || null;
    target.approvedBy = actorStr;
    target.approvedAt = nowIso;
    return target;
  }

  await pool.query(
    `UPDATE acc_waste_surplus_ledger
     SET status = 'approved',
         inventory_movement_id = $1,
         journal_voucher_id = $2,
         journal_voucher_no = $3,
         approved_by = $4,
         approved_at = NOW()
     WHERE id = $5 AND branch_id = $6`,
    [
      movRes.movement.id,
      movRes.movement.journalVoucherId || null,
      movRes.movement.journalVoucherNo || null,
      actorStr,
      entryId,
      branchId,
    ]
  );

  return {
    ...entry,
    status: 'approved',
    inventoryMovementId: movRes.movement.id,
    journalVoucherId: movRes.movement.journalVoucherId || null,
    journalVoucherNo: movRes.movement.journalVoucherNo || null,
    approvedBy: actorStr,
    approvedAt: nowIso,
  };
}

export async function getProductionSalesWasteReconciliation(branchId: string, periodId: string) {
  const [entries, movements, invoices] = await Promise.all([
    listWasteSurplusEntries(branchId, periodId),
    listInventoryMovements(branchId, periodId),
    listPosInvoices(branchId, periodId),
  ]);

  const byCategory: Record<WasteSurplusCategory, { count: number; qty: number; valueRial: number }> = {
    eod_surplus: { count: 0, qty: 0, valueRial: 0 },
    return_to_production: { count: 0, qty: 0, valueRial: 0 },
    workshop_waste: { count: 0, qty: 0, valueRial: 0 },
    customer_return_waste: { count: 0, qty: 0, valueRial: 0 },
    production_shortage: { count: 0, qty: 0, valueRial: 0 },
  };
  const byDepartment = new Map<string, { departmentName: string; wasteRial: number; surplusRial: number; shortageRial: number }>();

  for (const e of entries.filter((x) => x.status === 'approved')) {
    byCategory[e.category].count += 1;
    byCategory[e.category].qty += e.qty;
    byCategory[e.category].valueRial += e.totalValueRial;
    const deptKey = e.departmentName || 'عمومی / بدون دپارتمان';
    const d = byDepartment.get(deptKey) || { departmentName: deptKey, wasteRial: 0, surplusRial: 0, shortageRial: 0 };
    if (e.category === 'eod_surplus' || e.category === 'return_to_production') d.surplusRial += e.totalValueRial;
    else if (e.category === 'production_shortage') d.shortageRial += e.totalValueRial;
    else d.wasteRial += e.totalValueRial;
    byDepartment.set(deptKey, d);
  }

  const productionReceiptValue = movements
    .filter((m) => m.status === 'posted' && m.movementType === 'production_receipt')
    .reduce((s, m) => s + m.totalCostRial, 0);
  const posSoldCogsValue = invoices
    .filter((i) => i.status === 'finalized')
    .reduce((s, i) => s + i.totalCogsRial, 0);

  return {
    byCategory,
    byDepartment: Array.from(byDepartment.values()),
    productionReceiptValueRial: productionReceiptValue,
    soldCogsValueRial: posSoldCogsValue,
    totalApprovedWasteLossRial:
      byCategory.workshop_waste.valueRial +
      byCategory.customer_return_waste.valueRial +
      byCategory.production_shortage.valueRial,
    totalRestockedSurplusRial:
      byCategory.eod_surplus.valueRial + byCategory.return_to_production.valueRial,
  };
}

// ============================================================================
// 6. FAST POS SHIFTS, QUICK ITEMS, INVOICES, VOID/RETURN & REPORTS
// ============================================================================

export async function listPosShifts(branchId: string, periodId: string): Promise<PosShiftRecord[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localOps.posShifts.filter((s) => s.branchId === branchId && s.periodId === periodId);
  }
  const res = await pool.query(
    `SELECT * FROM pos_shifts WHERE branch_id = $1 AND period_id = $2 ORDER BY opened_at DESC LIMIT 100`,
    [branchId, periodId]
  );
  return res.rows.map((r: any) => ({
    id: r.id,
    shiftNo: r.shift_no,
    branchId: r.branch_id,
    periodId: r.period_id,
    cashierId: r.cashier_id,
    cashierName: r.cashier_name,
    cashDrawerId: r.cash_drawer_id,
    cashDrawerName: r.cash_drawer_name || '',
    shiftDate: r.shift_date,
    openedAt: new Date(r.opened_at).toISOString(),
    closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
    openingCashRial: roundRial(r.opening_cash_rial),
    cashSalesRial: roundRial(r.cash_sales_rial),
    posSalesRial: roundRial(r.pos_sales_rial),
    bankSalesRial: roundRial(r.bank_sales_rial),
    chequeSalesRial: roundRial(r.cheque_sales_rial),
    creditSalesRial: roundRial(r.credit_sales_rial),
    returnsCashRial: roundRial(r.returns_cash_rial),
    expectedCashRial: roundRial(r.expected_cash_rial),
    countedCashRial: r.counted_cash_rial !== null ? roundRial(r.counted_cash_rial) : null,
    handedOverCashRial: r.handed_over_cash_rial !== null ? roundRial(r.handed_over_cash_rial) : null,
    discrepancyRial: r.discrepancy_rial !== null ? roundRial(r.discrepancy_rial) : null,
    status: r.status,
    notes: r.notes || null,
    openedBy: r.opened_by,
    closedBy: r.closed_by || null,
  }));
}

export async function openPosShift(
  branchId: string,
  periodId: string,
  payload: {
    cashierId: string;
    cashierName: string;
    cashDrawerId: string;
    cashDrawerName?: string;
    shiftDate: string;
    openingCashRial: number;
    notes?: string;
  },
  actor: AuthUserLike
): Promise<PosShiftRecord> {
  const existing = await listPosShifts(branchId, periodId);
  const alreadyOpen = existing.find(
    (s) => s.status === 'open' && s.cashDrawerId === payload.cashDrawerId
  );
  if (alreadyOpen) {
    throw new Error(`برای صندوق «${alreadyOpen.cashDrawerName || alreadyOpen.cashDrawerId}» یک شیفت باز (${alreadyOpen.shiftNo}) وجود دارد.`);
  }
  const openingCash = Math.max(0, roundRial(payload.openingCashRial || 0));
  const shiftDate = normalizeAccountingJalaliDate(payload.shiftDate);
  const shift: PosShiftRecord = {
    id: genId('shift'),
    shiftNo: `SHF-${String(existing.length + 1).padStart(4, '0')}`,
    branchId,
    periodId,
    cashierId: clampStr(payload.cashierId || actorName(actor), 80),
    cashierName: clampStr(payload.cashierName || actorName(actor), 140),
    cashDrawerId: clampStr(payload.cashDrawerId || 'main-drawer', 80),
    cashDrawerName: clampStr(payload.cashDrawerName || 'صندوق اصلی', 140),
    shiftDate,
    openedAt: new Date().toISOString(),
    closedAt: null,
    openingCashRial: openingCash,
    cashSalesRial: 0,
    posSalesRial: 0,
    bankSalesRial: 0,
    chequeSalesRial: 0,
    creditSalesRial: 0,
    returnsCashRial: 0,
    expectedCashRial: openingCash,
    countedCashRial: null,
    handedOverCashRial: null,
    discrepancyRial: null,
    status: 'open',
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    openedBy: actorName(actor),
    closedBy: null,
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localOps.posShifts.unshift(shift);
  } else {
    await pool.query(
      `INSERT INTO pos_shifts (
         id, shift_no, branch_id, period_id, cashier_id, cashier_name, cash_drawer_id,
         cash_drawer_name, shift_date, opened_at, opening_cash_rial, expected_cash_rial,
         status, notes, opened_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW(),$10,$10,'open',$11,$12)`,
      [
        shift.id,
        shift.shiftNo,
        branchId,
        periodId,
        shift.cashierId,
        shift.cashierName,
        shift.cashDrawerId,
        shift.cashDrawerName,
        shift.shiftDate,
        shift.openingCashRial,
        shift.notes,
        shift.openedBy,
      ]
    );
  }
  return shift;
}

async function recalculateShiftTotals(branchId: string, periodId: string, shiftId: string): Promise<PosShiftRecord | null> {
  const shifts = await listPosShifts(branchId, periodId);
  const shift = shifts.find((s) => s.id === shiftId);
  if (!shift) return null;

  const invoices = (await listPosInvoices(branchId, periodId)).filter((i) => i.shiftId === shiftId);
  let cashSales = 0;
  let posSales = 0;
  let bankSales = 0;
  let chequeSales = 0;
  let creditSales = 0;
  let returnsCash = 0;

  for (const inv of invoices) {
    if (inv.status === 'finalized') {
      for (const p of inv.payments) {
        if (p.method === 'cash') cashSales += p.amountRial;
        else if (p.method === 'pos') posSales += p.amountRial;
        else if (p.method === 'bank_transfer') bankSales += p.amountRial;
        else if (p.method === 'cheque') chequeSales += p.amountRial;
        else if (p.method === 'credit') creditSales += p.amountRial;
      }
    } else if (inv.status === 'returned' || inv.status === 'voided') {
      const cashPortion = inv.payments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amountRial, 0);
      returnsCash += cashPortion;
    }
  }

  // Note: cashSales only sums finalized (non-voided, non-returned) invoices of this shift,
  // so same-shift returned/voided cash is already excluded from cashSales.
  // returnsCash is tracked for shift audit visibility without double-subtracting.
  const expectedCash = shift.openingCashRial + cashSales;
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const target = localOps.posShifts.find((s) => s.id === shiftId)!;
    target.cashSalesRial = cashSales;
    target.posSalesRial = posSales;
    target.bankSalesRial = bankSales;
    target.chequeSalesRial = chequeSales;
    target.creditSalesRial = creditSales;
    target.returnsCashRial = returnsCash;
    target.expectedCashRial = expectedCash;
    return target;
  }

  await pool.query(
    `UPDATE pos_shifts
     SET cash_sales_rial = $1, pos_sales_rial = $2, bank_sales_rial = $3,
         cheque_sales_rial = $4, credit_sales_rial = $5, returns_cash_rial = $6,
         expected_cash_rial = $7
     WHERE id = $8 AND branch_id = $9`,
    [cashSales, posSales, bankSales, chequeSales, creditSales, returnsCash, expectedCash, shiftId, branchId]
  );

  return {
    ...shift,
    cashSalesRial: cashSales,
    posSalesRial: posSales,
    bankSalesRial: bankSales,
    chequeSalesRial: chequeSales,
    creditSalesRial: creditSales,
    returnsCashRial: returnsCash,
    expectedCashRial: expectedCash,
  };
}

export async function closePosShift(
  branchId: string,
  periodId: string,
  shiftId: string,
  payload: { countedCashRial: number; handedOverCashRial: number; notes?: string },
  actor: AuthUserLike
): Promise<PosShiftRecord> {
  const shift = await recalculateShiftTotals(branchId, periodId, shiftId);
  if (!shift) throw new Error('شیفت صندوق یافت نشد.');
  if (shift.status === 'closed') return shift;

  const counted = Math.max(0, roundRial(payload.countedCashRial || 0));
  const handedOver = Math.max(0, roundRial(payload.handedOverCashRial || 0));
  const discrepancy = counted - shift.expectedCashRial;
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const target = localOps.posShifts.find((s) => s.id === shiftId)!;
    target.countedCashRial = counted;
    target.handedOverCashRial = handedOver;
    target.discrepancyRial = discrepancy;
    target.status = 'closed';
    target.closedAt = nowIso;
    target.closedBy = actorStr;
    if (payload.notes) target.notes = clampStr(payload.notes, 400);
    return target;
  }

  await pool.query(
    `UPDATE pos_shifts
     SET counted_cash_rial = $1, handed_over_cash_rial = $2, discrepancy_rial = $3,
         status = 'closed', closed_at = NOW(), closed_by = $4,
         notes = COALESCE($5, notes)
     WHERE id = $6 AND branch_id = $7`,
    [counted, handedOver, discrepancy, actorStr, payload.notes ? clampStr(payload.notes, 400) : null, shiftId, branchId]
  );

  return {
    ...shift,
    countedCashRial: counted,
    handedOverCashRial: handedOver,
    discrepancyRial: discrepancy,
    status: 'closed',
    closedAt: nowIso,
    closedBy: actorStr,
    notes: payload.notes ? clampStr(payload.notes, 400) : shift.notes,
  };
}

export async function listPosQuickItems(branchId: string): Promise<PosQuickItemConfig[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localOps.posQuickItems
      .filter((q) => q.branchId === branchId)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }
  const res = await pool.query(
    `SELECT id, branch_id, product_id, sort_order, is_pinned, updated_by, updated_at
     FROM pos_quick_items WHERE branch_id = $1 ORDER BY sort_order ASC`,
    [branchId]
  );
  return res.rows.map((r: any) => ({
    id: r.id,
    branchId: r.branch_id,
    productId: r.product_id,
    sortOrder: Number(r.sort_order || 0),
    isPinned: Boolean(r.is_pinned),
    updatedBy: r.updated_by,
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

export async function savePosQuickItems(
  branchId: string,
  items: Array<{ productId: string; sortOrder: number; isPinned: boolean }>,
  actor: AuthUserLike
): Promise<PosQuickItemConfig[]> {
  const actorStr = actorName(actor);
  const nowIso = new Date().toISOString();
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localOps.posQuickItems = localOps.posQuickItems.filter((q) => q.branchId !== branchId);
    for (const it of items) {
      localOps.posQuickItems.push({
        id: genId('pqi'),
        branchId,
        productId: clampStr(it.productId, 120),
        sortOrder: Number(it.sortOrder || 0),
        isPinned: Boolean(it.isPinned),
        updatedBy: actorStr,
        updatedAt: nowIso,
      });
    }
    return listPosQuickItems(branchId);
  }
  await pool.query(`DELETE FROM pos_quick_items WHERE branch_id = $1`, [branchId]);
  for (const it of items) {
    await pool.query(
      `INSERT INTO pos_quick_items (id, branch_id, product_id, sort_order, is_pinned, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,NOW())`,
      [genId('pqi'), branchId, clampStr(it.productId, 120), Number(it.sortOrder || 0), Boolean(it.isPinned), actorStr]
    );
  }
  return listPosQuickItems(branchId);
}

export async function listPosInvoices(
  branchId: string,
  periodId: string,
  filters?: { status?: PosInvoiceRecord['status']; shiftId?: string; saleDate?: string; search?: string }
): Promise<PosInvoiceRecord[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: PosInvoiceRecord[];
  if (!pg || !pool) {
    rows = localOps.posInvoices.filter((i) => i.branchId === branchId && i.periodId === periodId);
  } else {
    const res = await pool.query(
      `SELECT * FROM pos_invoices WHERE branch_id = $1 AND period_id = $2 ORDER BY created_at DESC LIMIT 500`,
      [branchId, periodId]
    );
    rows = res.rows.map((r: any) => ({
      id: r.id,
      invoiceNo: r.invoice_no,
      branchId: r.branch_id,
      periodId: r.period_id,
      shiftId: r.shift_id || null,
      status: r.status,
      saleDate: r.sale_date,
      saleTime: r.sale_time || '',
      isWalkIn: Boolean(r.is_walk_in),
      customerId: r.customer_id || null,
      customerCode: r.customer_code || null,
      customerName: r.customer_name || 'مشتری عمومی',
      cashierId: r.cashier_id || null,
      cashierName: r.cashier_name || '',
      warehouseId: r.warehouse_id || 'main',
      lines: Array.isArray(r.lines_json) ? r.lines_json : [],
      payments: Array.isArray(r.payments_json) ? r.payments_json : [],
      grossTotal: roundRial(r.gross_total),
      discountTotal: roundRial(r.discount_total),
      taxableTotal: roundRial(r.taxable_total),
      exemptTotal: roundRial(r.exempt_total),
      vatTotal: roundRial(r.vat_total),
      netTotal: roundRial(r.net_total),
      paidTotal: roundRial(r.paid_total),
      cashReceivedRial: roundRial(r.cash_received_rial),
      changeDueRial: roundRial(r.change_due_rial),
      creditBalanceRial: roundRial(r.credit_balance_rial),
      totalCogsRial: roundRial(r.total_cogs_rial),
      vatRateSnapshot: r.vat_rate_snapshot !== null ? Number(r.vat_rate_snapshot) : null,
      originalInvoiceId: r.original_invoice_id || null,
      reason: r.reason || null,
      notes: r.notes || null,
      saleVoucherId: r.sale_voucher_id || null,
      saleVoucherNo: r.sale_voucher_no || null,
      cogsVoucherId: r.cogs_voucher_id || null,
      cogsVoucherNo: r.cogs_voucher_no || null,
      receiptVoucherId: r.receipt_voucher_id || null,
      receiptVoucherNo: r.receipt_voucher_no || null,
      sourceKey: r.source_key,
      history: Array.isArray(r.history_json) ? r.history_json : [],
      createdBy: r.created_by,
      updatedBy: r.updated_by,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  if (filters?.status) rows = rows.filter((i) => i.status === filters.status);
  if (filters?.shiftId) rows = rows.filter((i) => i.shiftId === filters.shiftId);
  if (filters?.saleDate) rows = rows.filter((i) => i.saleDate === filters.saleDate);
  if (filters?.search) {
    const q = filters.search.trim().toLowerCase();
    rows = rows.filter(
      (i) =>
        i.invoiceNo.toLowerCase().includes(q) ||
        i.customerName.toLowerCase().includes(q) ||
        i.cashierName.toLowerCase().includes(q)
    );
  }
  return rows;
}

export async function saveSuspendedPosInvoice(
  branchId: string,
  periodId: string,
  payload: {
    id?: string;
    shiftId?: string | null;
    saleDate: string;
    saleTime?: string;
    isWalkIn: boolean;
    customerId?: string | null;
    customerCode?: string | null;
    customerName?: string;
    warehouseId?: string;
    lines: PosInvoiceLine[];
    notes?: string;
  },
  actor: AuthUserLike
): Promise<PosInvoiceRecord> {
  const saleDate = normalizeAccountingJalaliDate(payload.saleDate);
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const existingAll = await listPosInvoices(branchId, periodId);
  const existing = payload.id ? existingAll.find((i) => i.id === payload.id && i.status === 'suspended') : null;

  const grossTotal = payload.lines.reduce((s, l) => s + roundRial(l.lineGross), 0);
  const discountTotal = payload.lines.reduce((s, l) => s + roundRial(l.lineDiscount), 0);
  const vatTotal = payload.lines.reduce((s, l) => s + roundRial(l.vatAmount), 0);
  const netTotal = payload.lines.reduce((s, l) => s + roundRial(l.lineNet), 0);

  const inv: PosInvoiceRecord = {
    id: existing?.id || genId('posinv'),
    invoiceNo: existing?.invoiceNo || `HOLD-${String(existingAll.length + 1).padStart(5, '0')}`,
    branchId,
    periodId,
    shiftId: payload.shiftId || null,
    status: 'suspended',
    saleDate,
    saleTime: payload.saleTime || new Date().toTimeString().slice(0, 5),
    isWalkIn: payload.isWalkIn !== false,
    customerId: payload.customerId || null,
    customerCode: payload.customerCode || null,
    customerName: clampStr(payload.customerName || 'مشتری عمومی', 160),
    cashierId: actorStr,
    cashierName: actorStr,
    warehouseId: clampStr(payload.warehouseId || 'main', 80),
    lines: payload.lines,
    payments: [],
    grossTotal,
    discountTotal,
    taxableTotal: payload.lines.reduce((s, l) => s + roundRial(l.taxableBase), 0),
    exemptTotal: payload.lines.reduce((s, l) => s + roundRial(l.exemptBase), 0),
    vatTotal,
    netTotal,
    paidTotal: 0,
    cashReceivedRial: 0,
    changeDueRial: 0,
    creditBalanceRial: 0,
    totalCogsRial: payload.lines.reduce((s, l) => s + roundRial(l.lineCogsRial), 0),
    vatRateSnapshot: null,
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    sourceKey: existing?.sourceKey || `pos_hold:${genId('k')}`,
    history: [
      ...(existing?.history || []),
      { action: 'suspend', actor: actorStr, at: nowIso },
    ],
    createdBy: existing?.createdBy || actorStr,
    updatedBy: actorStr,
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const idx = localOps.posInvoices.findIndex((i) => i.id === inv.id);
    if (idx >= 0) localOps.posInvoices[idx] = inv;
    else localOps.posInvoices.unshift(inv);
  } else {
    await pool.query(
      `INSERT INTO pos_invoices (
         id, invoice_no, branch_id, period_id, shift_id, status, sale_date, sale_time,
         is_walk_in, customer_id, customer_code, customer_name, cashier_id, cashier_name,
         warehouse_id, lines_json, payments_json, gross_total, discount_total, taxable_total,
         exempt_total, vat_total, net_total, total_cogs_rial, notes, source_key, history_json,
         created_by, updated_by, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,'suspended',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,'[]'::jsonb,
                 $16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26,$26,NOW(),NOW())
       ON CONFLICT (id) DO UPDATE SET
         lines_json = EXCLUDED.lines_json, gross_total = EXCLUDED.gross_total,
         discount_total = EXCLUDED.discount_total, vat_total = EXCLUDED.vat_total,
         net_total = EXCLUDED.net_total, notes = EXCLUDED.notes,
         history_json = EXCLUDED.history_json, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [
        inv.id,
        inv.invoiceNo,
        branchId,
        periodId,
        inv.shiftId,
        inv.saleDate,
        inv.saleTime,
        inv.isWalkIn,
        inv.customerId,
        inv.customerCode,
        inv.customerName,
        inv.cashierId,
        inv.cashierName,
        inv.warehouseId,
        JSON.stringify(inv.lines),
        inv.grossTotal,
        inv.discountTotal,
        inv.taxableTotal,
        inv.exemptTotal,
        inv.vatTotal,
        inv.netTotal,
        inv.totalCogsRial,
        inv.notes,
        inv.sourceKey,
        JSON.stringify(inv.history),
        actorStr,
      ]
    );
  }

  return inv;
}

/**
 * Finalizes a POS invoice atomically & idempotently:
 * 1. Enforces explicit VAT rules (blocks `unspecified` or unapproved rate/account).
 * 2. Enforces exact mixed-payment math (no silent fallback into cash) & customer credit limit.
 * 3. Deducts inventory ONCE via Unified Inventory Ledger (`sale_issue`).
 * 4. Posts distinct Sale+VAT GL voucher, COGS GL voucher, and Receipt GL voucher.
 * 5. Updates open cash shift running totals.
 */
export async function finalizePosInvoice(
  branchId: string,
  periodId: string,
  payload: {
    id?: string;
    sourceKey?: string;
    shiftId?: string | null;
    saleDate: string;
    saleTime?: string;
    isWalkIn: boolean;
    customerId?: string | null;
    customerCode?: string | null;
    customerName?: string;
    customerCreditLimit?: number | null;
    warehouseId?: string;
    invoiceDiscountRial?: number;
    lines: Array<{
      lineId?: string;
      productId: string;
      productCode?: string;
      productName: string;
      categoryId?: string;
      categoryName?: string;
      barcode?: string;
      saleMode: 'unit' | 'package' | 'weight';
      qty: number;
      baseStockQty: number;
      unit: string;
      unitPrice: number;
      packagingCost?: number;
      lineDiscount?: number;
      unitCogsRial?: number;
      note?: string;
    }>;
    payments: Array<Omit<PosPaymentEntry, 'paymentId'> & { paymentId?: string }>;
    cashReceivedRial?: number;
    notes?: string;
  },
  actor: AuthUserLike
): Promise<{ invoice: PosInvoiceRecord; alreadyExisted: boolean }> {
  const sourceKey = payload.sourceKey || (payload.id ? `pos_final:${payload.id}` : `pos_final:${genId('k')}`);
  const allInvoices = await listPosInvoices(branchId, periodId);
  const already = allInvoices.find((i) => i.sourceKey === sourceKey && i.status === 'finalized');
  if (already) return { invoice: already, alreadyExisted: true };

  if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
    throw new Error('فاکتور فروش نمی‌تواند بدون ردیف کالا ثبت شود.');
  }
  const saleDate = normalizeAccountingJalaliDate(payload.saleDate);
  if (!saleDate) throw new Error('تاریخ فاکتور معتبر نیست.');

  const [taxSettings, vatRules, accounts, invBalances] = await Promise.all([
    getTaxSettings(branchId, periodId),
    listVatItemRules(branchId, periodId),
    ensureAccountsForBranch(branchId, actor),
    getInventoryBalances(branchId, periodId, { warehouseId: payload.warehouseId || 'main', itemKind: 'product' }),
  ]);

  // Check tax validity range if configured
  const dateInTaxRange =
    (!taxSettings.validFromDate || saleDate >= taxSettings.validFromDate) &&
    (!taxSettings.validToDate || saleDate <= taxSettings.validToDate);
  const vatOutputAcc = findAccountByCodeOrId(accounts, taxSettings.vatOutputAccountId, ['3204', '3203']);

  const computedLines: PosInvoiceLine[] = [];
  const invoiceDiscount = Math.max(0, roundRial(payload.invoiceDiscountRial || 0));

  for (let i = 0; i < payload.lines.length; i++) {
    const raw = payload.lines[i];
    const qty = Number(raw.qty || 0);
    const baseStockQty = Number(raw.baseStockQty || qty);
    if (qty <= 0 || baseStockQty <= 0) {
      throw new Error(`ردیف ${i + 1} (${raw.productName}): مقدار فروش باید بزرگ‌تر از صفر باشد.`);
    }
    const unitPrice = Math.max(0, roundRial(raw.unitPrice));
    const packagingCost = Math.max(0, roundRial(raw.packagingCost || 0));
    const lineGross = roundRial(qty * unitPrice) + packagingCost;
    const lineDiscount = Math.min(lineGross, Math.max(0, roundRial(raw.lineDiscount || 0)));

    const rule = resolveEffectiveVatRule(vatRules, raw.productId, raw.categoryId, false);
    const vatCalc = computeInvoiceLineVat({
      grossAmount: lineGross,
      discountAmount: lineDiscount,
      vatStatus: rule.vatStatus,
      specialRatePercent: rule.specialRatePercent,
      isCreditableInput: rule.isCreditableInput,
      periodVatApproved: Boolean(taxSettings.isApproved && dateInTaxRange),
      periodVatRatePercent: taxSettings.vatRatePercent,
      hasRequiredVatAccount: Boolean(vatOutputAcc),
    });

    if (vatCalc.blockReason) {
      throw new Error(`ردیف ${i + 1} (${raw.productName}): ${vatCalc.blockReason}`);
    }

    const bal = invBalances.rows.find((b) => b.itemId === raw.productId);
    const unitCogsRial =
      bal && bal.weightedAvgUnitCostRial > 0
        ? bal.weightedAvgUnitCostRial
        : Math.max(0, roundRial(raw.unitCogsRial || 0));
    const lineCogsRial = roundRial(baseStockQty * unitCogsRial);

    computedLines.push({
      lineId: raw.lineId || genId('pl'),
      productId: raw.productId,
      productCode: clampStr(raw.productCode || '', 80),
      productName: clampStr(raw.productName, 200),
      categoryId: raw.categoryId,
      categoryName: raw.categoryName,
      barcode: raw.barcode,
      saleMode: raw.saleMode || 'unit',
      qty,
      baseStockQty,
      unit: clampStr(raw.unit || 'عدد', 40),
      unitPrice,
      packagingCost,
      lineGross,
      lineDiscount,
      vatStatus: vatCalc.vatStatus,
      vatRatePercent: vatCalc.appliedRatePercent,
      taxableBase: vatCalc.taxableBase,
      exemptBase: vatCalc.exemptBase,
      vatAmount: vatCalc.vatAmount,
      lineNet: vatCalc.lineTotalWithTax,
      unitCogsRial,
      lineCogsRial,
      note: raw.note,
    });
  }

  const grossTotal = computedLines.reduce((s, l) => s + l.lineGross, 0);
  const lineDiscountSum = computedLines.reduce((s, l) => s + l.lineDiscount, 0);
  const discountTotal = Math.min(grossTotal, lineDiscountSum + invoiceDiscount);
  const taxableTotal = computedLines.reduce((s, l) => s + l.taxableBase, 0);
  const exemptTotal = computedLines.reduce((s, l) => s + l.exemptBase, 0);
  const vatTotal = computedLines.reduce((s, l) => s + l.vatAmount, 0);
  const netTotal = Math.max(0, taxableTotal + exemptTotal - invoiceDiscount + vatTotal);
  const totalCogsRial = computedLines.reduce((s, l) => s + l.lineCogsRial, 0);

  // Strict Mixed Payment Validation (NO silent fallback to cash!)
  const payments: PosPaymentEntry[] = (payload.payments || [])
    .filter((p) => roundRial(p.amountRial) > 0)
    .map((p) => ({
      ...p,
      paymentId: p.paymentId || genId('ppay'),
      amountRial: roundRial(p.amountRial),
    }));

  if (payments.length === 0 && netTotal > 0) {
    throw new Error('حداقل یک روش پرداخت (نقدی، کارتخوان، کارت‌به‌کارت، چک یا نسیه) باید تعیین شود.');
  }

  for (const p of payments) {
    if (p.method === 'pos' && !p.posTerminalId) {
      throw new Error('برای پرداخت کارتخوان، انتخاب دستگاه پوز الزامی است.');
    }
    if (p.method === 'cheque' && !p.chequeNo) {
      throw new Error('برای پرداخت چکی، ثبت شماره چک الزامی است.');
    }
    if (p.method === 'credit' && (payload.isWalkIn || !payload.customerId)) {
      throw new Error('فروش نسیه برای مشتری عمومی مجاز نیست؛ ابتدا مشتری را انتخاب کنید.');
    }
  }

  const paymentSum = payments.reduce((s, p) => s + p.amountRial, 0);
  if (paymentSum !== netTotal) {
    throw new Error(
      `مجموع مبالغ پرداختی (${paymentSum.toLocaleString('en-US')} ریال) با مبلغ قابل پرداخت فاکتور (${netTotal.toLocaleString('en-US')} ریال) برابر نیست؛ تبدیل خودکار اختلاف به نقدی مجاز نیست.`
    );
  }

  const creditBalanceRial = payments
    .filter((p) => p.method === 'credit')
    .reduce((s, p) => s + p.amountRial, 0);
  const paidTotal = netTotal - creditBalanceRial;
  const cashPaymentTotal = payments
    .filter((p) => p.method === 'cash')
    .reduce((s, p) => s + p.amountRial, 0);
  const cashReceivedRial = Math.max(cashPaymentTotal, roundRial(payload.cashReceivedRial ?? cashPaymentTotal));
  const changeDueRial = Math.max(0, cashReceivedRial - cashPaymentTotal);

  // Customer Credit Limit Validation
  if (creditBalanceRial > 0 && payload.customerCreditLimit !== undefined && payload.customerCreditLimit !== null) {
    const limit = roundRial(payload.customerCreditLimit);
    const existingOpenCredit = allInvoices
      .filter((i) => i.status === 'finalized' && i.customerId === payload.customerId)
      .reduce((s, i) => s + i.creditBalanceRial, 0);
    if (limit > 0 && existingOpenCredit + creditBalanceRial > limit) {
      throw new Error(
        `سقف اعتبار مشتری (${limit.toLocaleString('en-US')} ریال) رعایت نشده است؛ مانده فعلی (${existingOpenCredit.toLocaleString('en-US')}) + نسیه جدید (${creditBalanceRial.toLocaleString('en-US')}) بیش از سقف مجاز است.`
      );
    }
  }

  // GL Accounts resolution (aligned with DEFAULT_IRANIAN_COA_SEED)
  const arAcc = findAccountByCodeOrId(accounts, null, ['1201']);
  const revAcc = findAccountByCodeOrId(accounts, null, ['5101']);
  const cashAcc = findAccountByCodeOrId(accounts, null, ['1101']);
  const bankAcc = findAccountByCodeOrId(accounts, null, ['1102']);
  const posAcc = findAccountByCodeOrId(accounts, null, ['1103', '1102']);
  const chequeAcc = findAccountByCodeOrId(accounts, null, ['1202', '1201']);
  const invSettings = await getInventorySettings(branchId, periodId);
  const cogsAcc = findAccountByCodeOrId(accounts, invSettings.cogsAccountId, ['6101']);
  const invFinAcc = findAccountByCodeOrId(accounts, invSettings.inventoryFinishedAccountId, ['1303']);

  if (!arAcc || !revAcc || !cashAcc || !bankAcc) {
    throw new Error('حساب‌های پایه فروش/دریافتنی/صندوق/بانک در کدینگ دفترکل کامل نیست.');
  }

  const custSubId = await ensureAutoSubledger(
    branchId,
    'customer',
    payload.customerId ? `CUST-${payload.customerId}` : 'CUST-WALKIN',
    payload.customerName || 'مشتری عمومی صندوق',
    actor
  );
  const cashSubId = await ensureAutoSubledger(branchId, 'cash', 'CASH-POS', 'صندوق نقدی فروش', actor);
  const bankSubId = await ensureAutoSubledger(branchId, 'bank', 'BANK-POS', 'حساب بانکی فروش', actor);
  const posSubId = await ensureAutoSubledger(branchId, 'pos', 'POS-TERMINAL', 'کارتخوان فروشگاهی (POS)', actor);

  const invId = payload.id || genId('posinv');
  const finalizedCount = allInvoices.filter((i) => i.status !== 'suspended').length;
  const invoiceNo = `POS-${String(finalizedCount + 1).padStart(5, '0')}`;
  const warehouseId = clampStr(payload.warehouseId || 'main', 80);

  // 1) Deduct inventory ONCE per line via Unified Inventory Ledger (COGS posted via single invoice COGS voucher below to avoid N micro-vouchers)
  for (const ln of computedLines) {
    await postInventoryMovement(
      branchId,
      periodId,
      {
        movementType: 'sale_issue',
        itemKind: 'product',
        itemId: ln.productId,
        itemCode: ln.productCode,
        itemName: ln.productName,
        warehouseId,
        qty: ln.baseStockQty,
        unit: ln.unit,
        unitCostRial: ln.unitCogsRial,
        effectiveDate: saleDate,
        sourceType: 'pos_invoice',
        sourceId: invId,
        sourceKey: `pos_inv_issue:${invId}:${ln.lineId}`,
        reason: `خروج فروش صندوقی فاکتور ${invoiceNo}`,
        postToGl: false,
      },
      actor
    );
  }

  // 2) Post Sale + VAT Voucher (Revenue Recognition separated from Receipt)
  const netSalesExclVat = Math.max(0, netTotal - vatTotal);
  const saleLines: Array<{ accountId: string; subledgerId?: string | null; debit: number; credit: number; description: string }> = [];
  if (netTotal > 0) {
    saleLines.push({
      accountId: arAcc.id,
      subledgerId: custSubId,
      debit: netTotal,
      credit: 0,
      description: `بدهکار فروش صندوقی ${invoiceNo} — ${payload.customerName || 'مشتری عمومی'}`,
    });
  }
  if (netSalesExclVat > 0) {
    saleLines.push({
      accountId: revAcc.id,
      debit: 0,
      credit: netSalesExclVat,
      description: `درآمد فروش صندوقی ${invoiceNo}`,
    });
  }
  if (vatTotal > 0 && vatOutputAcc) {
    saleLines.push({
      accountId: vatOutputAcc.id,
      debit: 0,
      credit: vatTotal,
      description: `مالیات بر ارزش افزوده فروش ${invoiceNo}`,
    });
  }

  let saleVoucherId: string | null = null;
  let saleVoucherNo: string | null = null;
  if (saleLines.length >= 2) {
    const { voucher } = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: saleDate,
        effectiveDate: saleDate,
        voucherType: 'normal',
        description: `سند فروش صندوقی ${invoiceNo} (${payload.customerName || 'مشتری عمومی'})`,
        referenceNo: invoiceNo,
        sourceSystem: 'erp',
        sourceType: 'pos_sale',
        sourceDocumentId: invId,
        sourceKey: `pos_gl_sale:${sourceKey}`,
        lines: saleLines,
      },
      actor
    );
    const postedSale = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
      allowSameUserSystemPost: true,
    });
    saleVoucherId = postedSale.id;
    saleVoucherNo = String(postedSale.voucherNo);
  }

  // 3) Post COGS Voucher (Dr COGS / Cr Inventory Finished)
  let cogsVoucherId: string | null = null;
  let cogsVoucherNo: string | null = null;
  if (totalCogsRial > 0 && cogsAcc && invFinAcc) {
    const { voucher } = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: saleDate,
        effectiveDate: saleDate,
        voucherType: 'normal',
        description: `سند بهای تمام‌شده فروش صندوقی ${invoiceNo}`,
        referenceNo: invoiceNo,
        sourceSystem: 'erp',
        sourceType: 'pos_cogs',
        sourceDocumentId: invId,
        sourceKey: `pos_gl_cogs:${sourceKey}`,
        lines: [
          { accountId: cogsAcc.id, debit: totalCogsRial, credit: 0, description: `بهای تمام‌شده فاکتور ${invoiceNo}` },
          { accountId: invFinAcc.id, debit: 0, credit: totalCogsRial, description: `کاهش موجودی کالا فاکتور ${invoiceNo}` },
        ],
      },
      actor
    );
    const postedCogs = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
      allowSameUserSystemPost: true,
    });
    cogsVoucherId = postedCogs.id;
    cogsVoucherNo = String(postedCogs.voucherNo);
  }

  // 4) Post Receipt Settlement Voucher (Dr Cash/POS/Bank/Cheque -> Cr AR for immediate paidTotal)
  let receiptVoucherId: string | null = null;
  let receiptVoucherNo: string | null = null;
  if (paidTotal > 0) {
    const rcptLines: Array<{ accountId: string; subledgerId?: string | null; debit: number; credit: number; description: string }> = [];
    for (const p of payments) {
      if (p.method === 'credit') continue;
      if (p.method === 'cash') {
        rcptLines.push({ accountId: cashAcc.id, subledgerId: cashSubId, debit: p.amountRial, credit: 0, description: `دریافت نقدی ${invoiceNo}` });
      } else if (p.method === 'pos' && posAcc) {
        rcptLines.push({
          accountId: posAcc.id,
          subledgerId: posSubId,
          debit: p.amountRial,
          credit: 0,
          description: `دریافت کارتخوان (${p.posTerminalName || p.posTerminalId}) ${invoiceNo}`,
        });
      } else if (p.method === 'bank_transfer') {
        rcptLines.push({
          accountId: bankAcc.id,
          subledgerId: bankSubId,
          debit: p.amountRial,
          credit: 0,
          description: `دریافت کارت‌به‌کارت/واریز ${invoiceNo}`,
        });
      } else if (p.method === 'cheque' && chequeAcc) {
        rcptLines.push({
          accountId: chequeAcc.id,
          subledgerId: custSubId,
          debit: p.amountRial,
          credit: 0,
          description: `دریافت چک شماره ${p.chequeNo} — ${invoiceNo}`,
        });
      }
    }
    rcptLines.push({
      accountId: arAcc.id,
      subledgerId: custSubId,
      debit: 0,
      credit: paidTotal,
      description: `تسویه دریافت فروش صندوقی ${invoiceNo}`,
    });

    const { voucher } = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: saleDate,
        effectiveDate: saleDate,
        voucherType: 'normal',
        description: `سند دریافت وجوه فروش صندوقی ${invoiceNo}`,
        referenceNo: invoiceNo,
        sourceSystem: 'erp',
        sourceType: 'pos_receipt',
        sourceDocumentId: invId,
        sourceKey: `pos_gl_receipt:${sourceKey}`,
        lines: rcptLines,
      },
      actor
    );
    const postedRcpt = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
      allowSameUserSystemPost: true,
    });
    receiptVoucherId = postedRcpt.id;
    receiptVoucherNo = String(postedRcpt.voucherNo);
  }

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const inv: PosInvoiceRecord = {
    id: invId,
    invoiceNo,
    branchId,
    periodId,
    shiftId: payload.shiftId || null,
    status: 'finalized',
    saleDate,
    saleTime: payload.saleTime || new Date().toTimeString().slice(0, 5),
    isWalkIn: payload.isWalkIn !== false,
    customerId: payload.customerId || null,
    customerCode: payload.customerCode || null,
    customerName: clampStr(payload.customerName || 'مشتری عمومی', 160),
    cashierId: actorStr,
    cashierName: actorStr,
    warehouseId,
    lines: computedLines,
    payments,
    grossTotal,
    discountTotal,
    taxableTotal,
    exemptTotal,
    vatTotal,
    netTotal,
    paidTotal,
    cashReceivedRial,
    changeDueRial,
    creditBalanceRial,
    totalCogsRial,
    vatRateSnapshot: taxSettings.vatRatePercent,
    originalInvoiceId: null,
    reason: null,
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    saleVoucherId,
    saleVoucherNo,
    cogsVoucherId,
    cogsVoucherNo,
    receiptVoucherId,
    receiptVoucherNo,
    sourceKey,
    history: [{ action: 'finalize', actor: actorStr, at: nowIso }],
    createdBy: actorStr,
    updatedBy: actorStr,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const idx = localOps.posInvoices.findIndex((i) => i.id === inv.id);
    if (idx >= 0) localOps.posInvoices[idx] = inv;
    else localOps.posInvoices.unshift(inv);
  } else {
    await pool.query(
      `INSERT INTO pos_invoices (
         id, invoice_no, branch_id, period_id, shift_id, status, sale_date, sale_time,
         is_walk_in, customer_id, customer_code, customer_name, cashier_id, cashier_name,
         warehouse_id, lines_json, payments_json, gross_total, discount_total, taxable_total,
         exempt_total, vat_total, net_total, paid_total, cash_received_rial, change_due_rial,
         credit_balance_rial, total_cogs_rial, vat_rate_snapshot, notes, sale_voucher_id,
         sale_voucher_no, cogs_voucher_id, cogs_voucher_no, receipt_voucher_id, receipt_voucher_no,
         source_key, history_json, created_by, updated_by, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,'finalized',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,
                 $17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37::jsonb,$38,$38,NOW(),NOW())
       ON CONFLICT (id) DO UPDATE SET
         invoice_no = EXCLUDED.invoice_no, status = 'finalized',
         lines_json = EXCLUDED.lines_json, payments_json = EXCLUDED.payments_json,
         gross_total = EXCLUDED.gross_total, discount_total = EXCLUDED.discount_total,
         taxable_total = EXCLUDED.taxable_total, exempt_total = EXCLUDED.exempt_total,
         vat_total = EXCLUDED.vat_total, net_total = EXCLUDED.net_total,
         paid_total = EXCLUDED.paid_total, cash_received_rial = EXCLUDED.cash_received_rial,
         change_due_rial = EXCLUDED.change_due_rial, credit_balance_rial = EXCLUDED.credit_balance_rial,
         total_cogs_rial = EXCLUDED.total_cogs_rial, vat_rate_snapshot = EXCLUDED.vat_rate_snapshot,
         sale_voucher_id = EXCLUDED.sale_voucher_id, sale_voucher_no = EXCLUDED.sale_voucher_no,
         cogs_voucher_id = EXCLUDED.cogs_voucher_id, cogs_voucher_no = EXCLUDED.cogs_voucher_no,
         receipt_voucher_id = EXCLUDED.receipt_voucher_id, receipt_voucher_no = EXCLUDED.receipt_voucher_no,
         source_key = EXCLUDED.source_key, history_json = EXCLUDED.history_json,
         updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [
        inv.id,
        inv.invoiceNo,
        branchId,
        periodId,
        inv.shiftId,
        inv.saleDate,
        inv.saleTime,
        inv.isWalkIn,
        inv.customerId,
        inv.customerCode,
        inv.customerName,
        inv.cashierId,
        inv.cashierName,
        inv.warehouseId,
        JSON.stringify(inv.lines),
        JSON.stringify(inv.payments),
        inv.grossTotal,
        inv.discountTotal,
        inv.taxableTotal,
        inv.exemptTotal,
        inv.vatTotal,
        inv.netTotal,
        inv.paidTotal,
        inv.cashReceivedRial,
        inv.changeDueRial,
        inv.creditBalanceRial,
        inv.totalCogsRial,
        inv.vatRateSnapshot,
        inv.notes,
        inv.saleVoucherId,
        inv.saleVoucherNo,
        inv.cogsVoucherId,
        inv.cogsVoucherNo,
        inv.receiptVoucherId,
        inv.receiptVoucherNo,
        inv.sourceKey,
        JSON.stringify(inv.history),
        actorStr,
      ]
    );
  }

  if (inv.shiftId) {
    await recalculateShiftTotals(branchId, periodId, inv.shiftId);
  }

  return { invoice: inv, alreadyExisted: false };
}

/**
 * Voids or returns a finalized POS invoice with mandatory reason & full history.
 * NEVER physically deletes the invoice.
 * Reverses Sale+VAT, COGS, and Receipt vouchers, and either restocks usable goods
 * or routes damaged goods to `customer_return_waste`.
 */
export async function voidOrReturnPosInvoice(
  branchId: string,
  periodId: string,
  invoiceId: string,
  payload: {
    action: 'void' | 'return';
    reason: string;
    reversalDate?: string;
    isDamagedWaste?: boolean;
  },
  actor: AuthUserLike
): Promise<PosInvoiceRecord> {
  const reason = clampStr(payload.reason, 400);
  if (!reason) throw new Error('ثبت علت ابطال یا مرجوعی فاکتور الزامی است.');

  const all = await listPosInvoices(branchId, periodId);
  const inv = all.find((i) => i.id === invoiceId);
  if (!inv) throw new Error('فاکتور فروش یافت نشد.');
  if (inv.status !== 'finalized') {
    throw new Error(`فقط فاکتورهای نهایی‌شده قابل ابطال/مرجوع هستند (وضعیت فعلی: ${inv.status}).`);
  }

  const revDate = normalizeAccountingJalaliDate(payload.reversalDate || inv.saleDate);
  const revReason = `${payload.action === 'void' ? 'ابطال' : 'مرجوعی'} فاکتور ${inv.invoiceNo}: ${reason}`;

  // 1) Reverse GL vouchers (Sale+VAT, COGS, Receipt)
  if (inv.saleVoucherId) {
    await reversePostedVoucher(branchId, periodId, inv.saleVoucherId, revReason, revDate, actor);
  }
  if (inv.cogsVoucherId) {
    await reversePostedVoucher(branchId, periodId, inv.cogsVoucherId, revReason, revDate, actor);
  }
  if (inv.receiptVoucherId) {
    await reversePostedVoucher(branchId, periodId, inv.receiptVoucherId, revReason, revDate, actor);
  }

  // 2) Inventory restoration OR damaged waste registration
  for (const ln of inv.lines) {
    await postInventoryMovement(
      branchId,
      periodId,
      {
        movementType: 'sale_return',
        itemKind: 'product',
        itemId: ln.productId,
        itemCode: ln.productCode,
        itemName: ln.productName,
        warehouseId: inv.warehouseId,
        qty: ln.baseStockQty,
        unit: ln.unit,
        unitCostRial: ln.unitCogsRial,
        effectiveDate: revDate,
        sourceType: `pos_${payload.action}`,
        sourceId: inv.id,
        sourceKey: `pos_inv_rev:${inv.id}:${ln.lineId}`,
        reason: revReason,
        postToGl: false, // COGS already reversed by reversePostedVoucher
      },
      actor
    );

    if (payload.isDamagedWaste) {
      await createWasteSurplusEntry(
        branchId,
        periodId,
        {
          category: 'customer_return_waste',
          disposition: 'dispose_waste',
          itemKind: 'product',
          itemId: ln.productId,
          itemCode: ln.productCode,
          itemName: ln.productName,
          warehouseId: inv.warehouseId,
          qty: ln.baseStockQty,
          unit: ln.unit,
          effectiveDate: revDate,
          reason: `ضایعات برگشتی مشتری از فاکتور ${inv.invoiceNo}: ${reason}`,
          unitCostRial: ln.unitCogsRial,
          sourceKey: `pos_ret_waste:${inv.id}:${ln.lineId}`,
          autoApprove: true,
        },
        actor
      );
    }
  }

  const nextStatus = payload.action === 'void' ? 'voided' : 'returned';
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const nextHistory = [
    ...inv.history,
    { action: nextStatus, actor: actorStr, at: nowIso, reason },
  ];

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const target = localOps.posInvoices.find((i) => i.id === invoiceId)!;
    target.status = nextStatus;
    target.reason = reason;
    target.history = nextHistory;
    target.updatedBy = actorStr;
    target.updatedAt = nowIso;
  } else {
    await pool.query(
      `UPDATE pos_invoices
       SET status = $1, reason = $2, history_json = $3::jsonb, updated_by = $4, updated_at = NOW()
       WHERE id = $5 AND branch_id = $6`,
      [nextStatus, reason, JSON.stringify(nextHistory), actorStr, invoiceId, branchId]
    );
  }

  if (inv.shiftId) {
    await recalculateShiftTotals(branchId, periodId, inv.shiftId);
  }

  return { ...inv, status: nextStatus, reason, history: nextHistory, updatedBy: actorStr, updatedAt: nowIso };
}

export async function getPosReports(branchId: string, periodId: string) {
  const invoices = await listPosInvoices(branchId, periodId);
  const finalized = invoices.filter((i) => i.status === 'finalized');
  const reversed = invoices.filter((i) => i.status === 'voided' || i.status === 'returned');

  const byDay = new Map<string, { date: string; count: number; netTotal: number; vatTotal: number; cogsTotal: number }>();
  const byProduct = new Map<string, { productId: string; productName: string; qty: number; netTotal: number; cogsTotal: number }>();
  const byCashier = new Map<string, { cashierName: string; count: number; netTotal: number }>();
  const byPaymentMethod = new Map<string, { method: string; amountRial: number; count: number }>();
  const byTerminal = new Map<string, { terminalId: string; terminalName: string; amountRial: number; count: number }>();
  const openCreditByCustomer = new Map<string, { customerId: string; customerName: string; creditRial: number; count: number }>();

  for (const inv of finalized) {
    const d = byDay.get(inv.saleDate) || { date: inv.saleDate, count: 0, netTotal: 0, vatTotal: 0, cogsTotal: 0 };
    d.count += 1;
    d.netTotal += inv.netTotal;
    d.vatTotal += inv.vatTotal;
    d.cogsTotal += inv.totalCogsRial;
    byDay.set(inv.saleDate, d);

    const c = byCashier.get(inv.cashierName) || { cashierName: inv.cashierName, count: 0, netTotal: 0 };
    c.count += 1;
    c.netTotal += inv.netTotal;
    byCashier.set(inv.cashierName, c);

    for (const ln of inv.lines) {
      const p = byProduct.get(ln.productId) || {
        productId: ln.productId,
        productName: ln.productName,
        qty: 0,
        netTotal: 0,
        cogsTotal: 0,
      };
      p.qty += ln.qty;
      p.netTotal += ln.lineNet;
      p.cogsTotal += ln.lineCogsRial;
      byProduct.set(ln.productId, p);
    }

    for (const pay of inv.payments) {
      const pm = byPaymentMethod.get(pay.method) || { method: pay.method, amountRial: 0, count: 0 };
      pm.amountRial += pay.amountRial;
      pm.count += 1;
      byPaymentMethod.set(pay.method, pm);

      if (pay.method === 'pos' && pay.posTerminalId) {
        const t = byTerminal.get(pay.posTerminalId) || {
          terminalId: pay.posTerminalId,
          terminalName: pay.posTerminalName || pay.posTerminalId,
          amountRial: 0,
          count: 0,
        };
        t.amountRial += pay.amountRial;
        t.count += 1;
        byTerminal.set(pay.posTerminalId, t);
      }
    }

    if (inv.creditBalanceRial > 0 && inv.customerId) {
      const cr = openCreditByCustomer.get(inv.customerId) || {
        customerId: inv.customerId,
        customerName: inv.customerName,
        creditRial: 0,
        count: 0,
      };
      cr.creditRial += inv.creditBalanceRial;
      cr.count += 1;
      openCreditByCustomer.set(inv.customerId, cr);
    }
  }

  return {
    totals: {
      finalizedCount: finalized.length,
      voidedOrReturnedCount: reversed.length,
      grossSalesRial: finalized.reduce((s, i) => s + i.grossTotal, 0),
      discountTotalRial: finalized.reduce((s, i) => s + i.discountTotal, 0),
      taxableSalesRial: finalized.reduce((s, i) => s + i.taxableTotal, 0),
      exemptSalesRial: finalized.reduce((s, i) => s + i.exemptTotal, 0),
      vatTotalRial: finalized.reduce((s, i) => s + i.vatTotal, 0),
      netSalesRial: finalized.reduce((s, i) => s + i.netTotal, 0),
      collectedRial: finalized.reduce((s, i) => s + i.paidTotal, 0),
      openCreditRial: finalized.reduce((s, i) => s + i.creditBalanceRial, 0),
      totalCogsRial: finalized.reduce((s, i) => s + i.totalCogsRial, 0),
      grossProfitRial:
        finalized.reduce((s, i) => s + (i.netTotal - i.vatTotal), 0) -
        finalized.reduce((s, i) => s + i.totalCogsRial, 0),
      returnsAmountRial: reversed.reduce((s, i) => s + i.netTotal, 0),
    },
    byDay: Array.from(byDay.values()).sort((a, b) => b.date.localeCompare(a.date)),
    byProduct: Array.from(byProduct.values()).sort((a, b) => b.netTotal - a.netTotal),
    byCashier: Array.from(byCashier.values()).sort((a, b) => b.netTotal - a.netTotal),
    byPaymentMethod: Array.from(byPaymentMethod.values()),
    byTerminal: Array.from(byTerminal.values()),
    openCreditByCustomer: Array.from(openCreditByCustomer.values()).sort((a, b) => b.creditRial - a.creditRial),
  };
}

// ============================================================================
// 7. COMPREHENSIVE SAME-BASIS RECONCILIATION ENGINE WITH DRILL-DOWN
// ============================================================================

export async function getComprehensiveReconciliation(
  branchId: string,
  periodId: string,
  erpSnapshot?: {
    payrollAccruedNetRial?: number;
    payrollAccruedEmployerCostRial?: number;
    payrollTreasuryPayments?: Array<{ id: string; paymentNo: string; beneficiaryName: string; amount: number; date: string }>;
    erpSalesNetRial?: number;
    erpPurchasesNetRial?: number;
  }
) {
  const [tb, posRep, posInvoices, invBal, wasteRecon, payrollLinks, vouchers, expenses, extLinks] = await Promise.all([
    getTrialBalance(branchId, periodId),
    getPosReports(branchId, periodId),
    listPosInvoices(branchId, periodId),
    getInventoryBalances(branchId, periodId),
    getProductionSalesWasteReconciliation(branchId, periodId),
    listPayrollSettlementLinks(branchId, periodId),
    listJournalVouchers(branchId, periodId),
    listExpenseVouchers(branchId, periodId),
    listExternalPostLinks(branchId, periodId),
  ]);

  const glByCodePrefix = (prefix: string) =>
    tb.rows
      .filter((r) => r.code.startsWith(prefix))
      .reduce(
        (acc, r) => ({
          debit: acc.debit + r.periodDebit,
          credit: acc.credit + r.periodCredit,
          endingDebit: acc.endingDebit + r.endingDebit,
          endingCredit: acc.endingCredit + r.endingCredit,
        }),
        { debit: 0, credit: 0, endingDebit: 0, endingCredit: 0 }
      );

  const glSales = glByCodePrefix('510');
  const glCogs = glByCodePrefix('6101');
  const glInventory = glByCodePrefix('130');
  const glAr = glByCodePrefix('1201');
  const glVatOutput = glByCodePrefix('3204');
  const glPayrollPayable = glByCodePrefix('3201');

  const posRevenueExclVat = posRep.totals.netSalesRial - posRep.totals.vatTotalRial;
  const glSalesNetCredit = glSales.credit - glSales.debit;
  const glCogsNetDebit = glCogs.debit - glCogs.credit;
  const glInventoryEnding = glInventory.endingDebit - glInventory.endingCredit;
  const glArEnding = glAr.endingDebit - glAr.endingCredit;
  const glVatOutputNet = glVatOutput.credit - glVatOutput.debit;
  const glPosReceiptsNet = vouchers
    .filter((v) => v.sourceType === 'pos_receipt' && v.status === 'posted')
    .reduce((s, v) => s + v.totalDebit, 0);

  const linkedPayrollPaymentIds = new Set(
    payrollLinks.map((l) => l.treasuryPaymentId).filter(Boolean)
  );
  const unmatchedPersonnelPayments = (erpSnapshot?.payrollTreasuryPayments || []).filter(
    (p) => !linkedPayrollPaymentIds.has(p.id)
  );
  const payrollSettledTotal = payrollLinks
    .filter((l) => l.status === 'linked')
    .reduce((s, l) => s + l.amountRial, 0);

  const checks = [
    {
      key: 'sales_vs_gl',
      title: 'فروش خالص (بدون مالیات) در برابر درآمد دفترکل (510)',
      basis: 'گردش دوره (دوره به دوره)',
      subsystemAmount: posRevenueExclVat + roundRial(erpSnapshot?.erpSalesNetRial || 0),
      glAmount: glSalesNetCredit,
      diff: posRevenueExclVat + roundRial(erpSnapshot?.erpSalesNetRial || 0) - glSalesNetCredit,
      drillDownCount: posRep.totals.finalizedCount,
    },
    {
      key: 'pos_collected_vs_cash_bank',
      title: 'وصولی نقدی/پوز/بانک/چک صندوق در برابر اسناد دریافت صندوقی دفترکل (110/1202)',
      basis: 'گردش دریافت صندوقی دوره (هم‌مبنا و جدا از پرداخت‌های بانکی)',
      subsystemAmount: posRep.totals.collectedRial,
      glAmount: glPosReceiptsNet,
      diff: posRep.totals.collectedRial - glPosReceiptsNet,
      drillDownCount: posRep.byPaymentMethod.reduce((s, m) => s + m.count, 0),
    },
    {
      key: 'ar_credit_vs_gl',
      title: 'مانده نسیه باز مشتریان صندوق در برابر مانده دریافتنی دفترکل (1201)',
      basis: 'مانده پایان دوره',
      subsystemAmount: posRep.totals.openCreditRial,
      glAmount: glArEnding,
      diff: posRep.totals.openCreditRial - glArEnding,
      drillDownCount: posRep.openCreditByCustomer.length,
    },
    {
      key: 'inventory_vs_gl',
      title: 'ارزش موجودی دفترکل یکپارچه انبار در برابر مانده حساب موجودی (130)',
      basis: 'مانده پایان دوره',
      subsystemAmount: invBal.totalInventoryValueRial,
      glAmount: glInventoryEnding,
      diff: invBal.totalInventoryValueRial - glInventoryEnding,
      drillDownCount: invBal.rows.length,
    },
    {
      key: 'cogs_vs_gl',
      title: 'بهای تمام‌شده فروش صندوقی در برابر حساب بهای تمام‌شده دفترکل (6101)',
      basis: 'گردش دوره',
      subsystemAmount: posRep.totals.totalCogsRial,
      glAmount: glCogsNetDebit,
      diff: posRep.totals.totalCogsRial - glCogsNetDebit,
      drillDownCount: posInvoices.filter((i) => i.status === 'finalized' && i.cogsVoucherNo).length,
    },
    {
      key: 'vat_output_vs_gl',
      title: 'مالیات بر ارزش افزوده فروش (POS) در برابر بدهی ارزش افزوده دفترکل (3204)',
      basis: 'گردش خالص دوره',
      subsystemAmount: posRep.totals.vatTotalRial,
      glAmount: glVatOutputNet,
      diff: posRep.totals.vatTotalRial - glVatOutputNet,
      drillDownCount: posInvoices.filter((i) => i.status === 'finalized' && i.vatTotal > 0).length,
    },
    {
      key: 'payroll_vs_gl',
      title: 'مانده تعهد حقوق و دستمزد (تعهد منهای تسویه) در برابر دفترکل (3201)',
      basis: 'مانده پایان دوره',
      subsystemAmount: Math.max(0, roundRial(erpSnapshot?.payrollAccruedNetRial || 0) - payrollSettledTotal),
      glAmount: glPayrollPayable.endingCredit - glPayrollPayable.endingDebit,
      diff:
        Math.max(0, roundRial(erpSnapshot?.payrollAccruedNetRial || 0) - payrollSettledTotal) -
        (glPayrollPayable.endingCredit - glPayrollPayable.endingDebit),
      drillDownCount: payrollLinks.length + unmatchedPersonnelPayments.length,
    },
  ];

  return {
    periodId,
    branchId,
    generatedAt: new Date().toISOString(),
    checks,
    summary: {
      posTotals: posRep.totals,
      inventoryValueRial: invBal.totalInventoryValueRial,
      negativeStockItemsCount: invBal.negativeCount,
      wasteLossRial: wasteRecon.totalApprovedWasteLossRial,
      restockedSurplusRial: wasteRecon.totalRestockedSurplusRial,
      payrollSettledRial: payrollSettledTotal,
      unmatchedPersonnelPaymentsCount: unmatchedPersonnelPayments.length,
      postedVouchersCount: vouchers.filter((v) => v.status === 'posted').length,
      approvedExpensesCount: expenses.filter((e) => e.status === 'approved' || e.status === 'settled' || e.status === 'partially_paid').length,
      samanPostedLinks: extLinks.filter((l) => l.sourceSystem === 'saman').length,
      sepidarPostedLinks: extLinks.filter((l) => l.sourceSystem === 'sepidar').length,
      driftLinksCount: extLinks.filter((l) => l.driftStatus === 'drift_detected').length,
    },
    drillDown: {
      posInvoices: posInvoices.slice(0, 50).map((i) => ({
        id: i.id,
        invoiceNo: i.invoiceNo,
        date: i.saleDate,
        customerName: i.customerName,
        status: i.status,
        netTotal: i.netTotal,
        vatTotal: i.vatTotal,
        cogsTotal: i.totalCogsRial,
        creditBalanceRial: i.creditBalanceRial,
        saleVoucherNo: i.saleVoucherNo,
        cogsVoucherNo: i.cogsVoucherNo,
        receiptVoucherNo: i.receiptVoucherNo,
      })),
      negativeStock: invBal.rows.filter((r) => r.isNegative),
      openCreditCustomers: posRep.openCreditByCustomer,
      unmatchedPersonnelPayments,
      wasteByCategory: wasteRecon.byCategory,
    },
  };
}
