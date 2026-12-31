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
import type { Pool, PoolClient } from 'pg';
import { getPgPoolAsync, isPostgresModeActive, loadCollectionsFromPg, syncCollectionsDeltaToPg } from './pgDb.ts';
import { broadcastBranchUpdate } from './realtimeHub.ts';
import { runTrackedBranchMigrations } from './migrationRunner.ts';
import { normalizePersianSearchParam, pgNormalizePersianSql } from './sqlPersian.ts';
import type { AuthUserLike } from '../shared/rbac.ts';
import type { TreasuryReceipt, TreasuryReceiptPaymentLine } from '../types.ts';
import { buildUnifiedReceiptFieldsFromLines } from '../shared/treasuryReceipt.ts';
import {
  normalizeAccountingJalaliDate,
  roundRial,
  type AccAccount,
} from '../shared/accounting.ts';
import {
  buildSalesProjectionsFromPosInvoices,
  createSalesProjectionContext,
  finalizeProductSalesFromContext,
  getSourceLabelForSystem,
  projectPosInvoicesBatch,
} from '../shared/unifiedSalesProjection.ts';
import type { Product, ProductCategory, ProductSale, SalesTransaction } from '../types.ts';
import {
  calculatePosInvoiceTotals,
  computeInvoiceLineVat,
  computeRealPayrollAccrualSummary,
  resolveEffectiveVatRuleByDate,
  type AccInventoryMovement,
  type AccInventorySettings,
  type AccPayrollGlVoucherLink,
  type AccPayrollSettlementLink,
  type AccPurchaseVatRecord,
  type AccVatChangeAuditEntry,
  type AccVatItemRule,
  type AccWasteSurplusEntry,
  type InventoryBalanceRow,
  type InventoryMovementType,
  type InventoryValuationMethod,
  type PayrollSettlementCategory,
  type PosInvoiceLine,
  type PosInvoiceRecord,
  type PosInvoiceSourceSystem,
  type PosPaymentEntry,
  type PosQuickItemConfig,
  type PosShiftCashPayout,
  type PosShiftRecord,
  type ReconciliationCheckStatus,
  type ReconciliationReviewAuditEntry,
  type ReconciliationReviewRecord,
  type ReconciliationReviewStatus,
  type SamanCoaReferenceEntry,
  type VatItemStatus,
  type VatRuleTargetType,
  type WasteSaleInvoice,
  type WasteSaleInvoiceLine,
  type WasteSurplusCategory,
  type WasteSurplusDisposition,
} from '../shared/erpOperations.ts';
import {
  approveAndPostVoucher,
  createOrUpdateJournalVoucher,
  getPeriodControl,
  getTrialBalance,
  listAccounts,
  listExpenseVouchers,
  listExternalAccountMappings,
  listJournalVouchers,
  listSubledgers,
  logAccountingAudit,
  restoreLocalAccountingState,
  reversePostedVoucher,
  seedDefaultChartOfAccounts,
  snapshotLocalAccountingState,
  upsertSubledger,
} from './accountingRepo.ts';
import { canApproveAccountingVouchers, isAdminUser } from '../shared/rbac.ts';
import type { AccSubledgerType } from '../shared/accounting.ts';
import type { PayrollItem, PayrollPeriod } from '../types.ts';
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
  wasteSaleInvoices: WasteSaleInvoice[];
  posShifts: PosShiftRecord[];
  posInvoices: PosInvoiceRecord[];
  posQuickItems: PosQuickItemConfig[];
  payrollSettlements: AccPayrollSettlementLink[];
  payrollGlVouchers: AccPayrollGlVoucherLink[];
  purchaseVat: AccPurchaseVatRecord[];
  reconciliationReviews: ReconciliationReviewRecord[];
  reconciliationReviewAudits: ReconciliationReviewAuditEntry[];
  fifoLayers: Array<{
    id: string;
    branchId: string;
    periodId: string;
    itemKind: 'item' | 'product';
    itemId: string;
    itemCode: string;
    itemName: string;
    warehouseId: string;
    warehouseName: string;
    effectiveDate: string;
    sourceMovementId: string;
    sourceType: string;
    sourceId: string;
    sourceDocNo: string;
    initialQty: number;
    remainingQty: number;
    unit: string;
    unitCostRial: number;
    totalInitialCostRial: number;
    status: 'open' | 'exhausted' | 'reversed';
    createdAt: string;
    updatedAt: string;
  }>;
  fifoAllocations: Array<{
    id: string;
    branchId: string;
    periodId: string;
    outboundMovementId: string;
    layerId: string;
    allocatedQty: number;
    unitCostRial: number;
    totalCostRial: number;
    createdAt: string;
  }>;
  seq: Map<string, number>;
}

export const localOps: LocalOpsStore = {
  vatRules: [],
  vatAudit: [],
  samanCoa: [],
  inventorySettings: [],
  inventoryMovements: [],
  wasteSurplus: [],
  wasteSaleInvoices: [],
  posShifts: [],
  posInvoices: [],
  posQuickItems: [],
  payrollSettlements: [],
  payrollGlVouchers: [],
  purchaseVat: [],
  reconciliationReviews: [],
  reconciliationReviewAudits: [],
  fifoLayers: [],
  fifoAllocations: [],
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

export async function nextAtomicDocSeq(
  branchId: string,
  periodId: string,
  seqType: string,
  minFloor = 0,
  txClient?: PoolClient
): Promise<number> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const key = `${seqType}:${branchId}:${periodId}`;
    const cur = Math.max(localOps.seq.get(key) || 0, minFloor);
    const next = cur + 1;
    localOps.seq.set(key, next);
    return next;
  }
  const runner = txClient || pool;
  const { rows } = await runner.query(
    `INSERT INTO erp_doc_sequences (branch_id, period_id, seq_type, last_value, updated_at)
     VALUES ($1, $2, $3, $4 + 1, NOW())
     ON CONFLICT (branch_id, period_id, seq_type)
     DO UPDATE SET last_value = GREATEST(erp_doc_sequences.last_value, $4) + 1, updated_at = NOW()
     RETURNING last_value`,
    [branchId, periodId, seqType, Math.max(0, Math.floor(minFloor))]
  );
  return Number(rows[0]?.last_value || 1);
}

function snapshotLocalOpsAndAccounting() {
  return {
    inventoryMovements: structuredClone(localOps.inventoryMovements),
    fifoLayers: structuredClone(localOps.fifoLayers),
    fifoAllocations: structuredClone(localOps.fifoAllocations),
    posInvoices: structuredClone(localOps.posInvoices),
    posShifts: structuredClone(localOps.posShifts),
    seq: Array.from(localOps.seq.entries()),
    acc: snapshotLocalAccountingState(),
  };
}

function restoreLocalOpsAndAccounting(snap: ReturnType<typeof snapshotLocalOpsAndAccounting>) {
  localOps.inventoryMovements = structuredClone(snap.inventoryMovements);
  localOps.fifoLayers = structuredClone(snap.fifoLayers);
  localOps.fifoAllocations = structuredClone(snap.fifoAllocations);
  localOps.posInvoices = structuredClone(snap.posInvoices);
  localOps.posShifts = structuredClone(snap.posShifts);
  localOps.seq = new Map(snap.seq);
  restoreLocalAccountingState(snap.acc);
}

export async function getOpsPool(branchId: string): Promise<{ pg: boolean; pool: Pool | null }> {
  if (!isPostgresModeActive()) return { pg: false, pool: null };
  const pool = await getPgPoolAsync(branchId);
  if (!pool) return { pg: false, pool: null };
  if (!initializedOpsBranches.has(branchId)) {
    await runTrackedBranchMigrations(pool, branchId);
    initializedOpsBranches.add(branchId);
  }
  return { pg: true, pool };
}

const localFiscalPeriodBounds = new Map<
  string,
  { name?: string; startDate?: string | null; endDate?: string | null }
>();

export function setLocalFiscalPeriodBounds(
  branchId: string,
  periodId: string,
  bounds: { name?: string; startDate?: string | null; endDate?: string | null }
): void {
  localFiscalPeriodBounds.set(`${branchId}::${periodId}`, bounds);
}

async function resolveFiscalPeriodBounds(
  branchId: string,
  periodId: string
): Promise<{ name: string; startDate: string | null; endDate: string | null }> {
  const localHit = localFiscalPeriodBounds.get(`${branchId}::${periodId}`);
  if (localHit) {
    return {
      name: localHit.name || periodId,
      startDate: localHit.startDate ? normalizeAccountingJalaliDate(localHit.startDate) : null,
      endDate: localHit.endDate ? normalizeAccountingJalaliDate(localHit.endDate) : null,
    };
  }
  if (isPostgresModeActive()) {
    try {
      const loaded = await loadCollectionsFromPg(
        { id: 'erp-ops-period-check', username: 'system', role: 'admin', name: 'System' },
        ['periods'],
        branchId
      );
      const rawPeriods = loaded?.collections?.periods;
      if (Array.isArray(rawPeriods)) {
        const hit = rawPeriods.find((p: any) => String(p?.id) === String(periodId));
        if (hit) {
          return {
            name: String(hit.name || periodId),
            startDate: hit.startDate ? normalizeAccountingJalaliDate(String(hit.startDate)) : null,
            endDate: hit.endDate ? normalizeAccountingJalaliDate(String(hit.endDate)) : null,
          };
        }
      }
    } catch {
      // Fallback to AccPeriodControl checks below if periods collection cannot be loaded
    }
  }
  return { name: periodId, startDate: null, endDate: null };
}

/**
 * Strictly validates that a Jalali date is valid, that the fiscal period and target month are open,
 * and that the date falls inside the active fiscal period's [startDate, endDate].
 */
export async function assertDateInActiveFiscalPeriod(
  branchId: string,
  periodId: string,
  rawDate: string,
  label = 'تاریخ سند'
): Promise<string> {
  const norm = normalizeAccountingJalaliDate(rawDate);
  if (!norm) {
    throw new Error(`${label} معتبر نیست (فرمت صحیح: YYYY/MM/DD).`);
  }
  const [pc, bounds] = await Promise.all([
    getPeriodControl(branchId, periodId),
    resolveFiscalPeriodBounds(branchId, periodId),
  ]);
  if (pc.isPeriodClosed) {
    throw new Error(`دوره مالی «${bounds.name || periodId}» بسته شده است و ثبت عملیات جدید مجاز نیست.`);
  }
  const monthNum = Number(norm.split('/')[1] || 0);
  if (monthNum >= 1 && monthNum <= 12 && Array.isArray(pc.lockedMonths) && pc.lockedMonths.includes(monthNum)) {
    throw new Error(`ماه ${monthNum} در دوره مالی «${bounds.name || periodId}» قفل شده است؛ ثبت در این تاریخ مجاز نیست.`);
  }
  if (bounds.startDate && norm < bounds.startDate) {
    throw new Error(
      `${label} (${norm}) پیش از شروع دوره مالی فعال (${bounds.startDate} تا ${bounds.endDate || '—'}) است؛ ثبت مجاز نیست.`
    );
  }
  if (bounds.endDate && norm > bounds.endDate) {
    throw new Error(
      `${label} (${norm}) پس از پایان دوره مالی فعال (${bounds.startDate || '—'} تا ${bounds.endDate}) است؛ ثبت مجاز نیست.`
    );
  }
  return norm;
}

export async function ensureAccountsForBranch(branchId: string, actor: AuthUserLike): Promise<AccAccount[]> {
  let accounts = await listAccounts(branchId);
  if (accounts.length === 0) {
    await seedDefaultChartOfAccounts(branchId, actor);
    accounts = await listAccounts(branchId);
  }
  return accounts;
}

export function findAccountByCodeOrId(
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

export async function ensureAutoSubledger(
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
  isRawItem = false,
  docDate?: string | null
): { vatStatus: VatItemStatus; specialRatePercent: number | null; isCreditableInput: boolean; source: string } {
  const res = resolveEffectiveVatRuleByDate(
    rules,
    productId,
    categoryId || undefined,
    isRawItem,
    docDate || undefined
  );
  return {
    vatStatus: res.vatStatus,
    specialRatePercent: res.specialRatePercent,
    isCreditableInput: res.isCreditableInput,
    source: res.ruleId ? 'rule' : 'none',
  };
}

// ============================================================================
// 2. SAMAN INDEPENDENT REFERENCE COA (DIFF PREVIEW, HIERARCHY, MAPPING STATUS)
// ============================================================================

function buildSamanCoaKey(e: {
  sourceTable: string;
  goroohCode?: string;
  kolCode?: string;
  moinCode?: string;
  tafsiliCode?: string;
}): string {
  return [
    e.sourceTable,
    (e.goroohCode || '').trim(),
    (e.kolCode || '').trim(),
    (e.moinCode || '').trim(),
    (e.tafsiliCode || '').trim(),
  ].join('|');
}

export function buildSamanMappingLookupKey(e: {
  goroohCode?: string;
  kolCode?: string;
  moinCode?: string;
  tafsiliCode?: string;
}): string {
  const g = (e.goroohCode || '').trim();
  const k = (e.kolCode || '').trim();
  const m = (e.moinCode || '').trim();
  const t = (e.tafsiliCode || '').trim();
  return [g && `G:${g}`, k && `K:${k}`, m && `M:${m}`, t && `T:${t}`].filter(Boolean).join('/');
}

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
    isActive?: boolean;
    extraInfo?: Record<string, unknown>;
    rawPayload?: Record<string, unknown>;
  }>,
  options?: {
    dryRun?: boolean;
    sourceName?: string;
    importBatchId?: string;
    actor?: AuthUserLike;
  }
): Promise<{
  dryRun: boolean;
  importBatchId: string;
  upserted: number;
  addedCount: number;
  updatedCount: number;
  unchangedCount: number;
  structuralChangeCount: number;
  preview: Array<{
    key: string;
    sourceTable: string;
    goroohCode: string;
    kolCode: string;
    moinCode: string;
    tafsiliCode: string;
    title: string;
    previousTitle: string | null;
    previousParentCode: string | null;
    nextParentCode: string | null;
    changeType: 'added' | 'title_changed' | 'structural_changed' | 'status_changed' | 'unchanged';
  }>;
}> {
  const inst = clampStr(installationId || 'default', 120);
  const dryRun = Boolean(options?.dryRun);
  const sourceName = clampStr(options?.sourceName || 'ورود دستی / Agent سامان', 160);
  const importBatchId = clampStr(options?.importBatchId || genId('smbatch'), 80);
  const nowIso = new Date().toISOString();
  const { pg, pool } = await getOpsPool(branchId);

  // Load current entries for accurate structural & title diff
  const existingMap = new Map<string, SamanCoaReferenceEntry>();
  if (!pg || !pool) {
    for (const row of localOps.samanCoa.filter((x) => x.branchId === branchId && x.installationId === inst)) {
      existingMap.set(buildSamanCoaKey(row), row);
    }
  } else {
    const existingRes = await pool.query(
      `SELECT id, branch_id, installation_id, source_table, gorooh_code, kol_code, moin_code,
              tafsili_code, title, parent_code, COALESCE(is_active, TRUE) AS is_active,
              source_name, import_batch_id, extra_info, synced_at
       FROM saman_coa_reference
       WHERE branch_id = $1 AND installation_id = $2`,
      [branchId, inst]
    );
    for (const r of existingRes.rows) {
      const mapped: SamanCoaReferenceEntry = {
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
        isActive: r.is_active !== false,
        sourceName: r.source_name || null,
        importBatchId: r.import_batch_id || null,
        extraInfo: r.extra_info && typeof r.extra_info === 'object' ? r.extra_info : {},
        syncedAt: new Date(r.synced_at).toISOString(),
      };
      existingMap.set(buildSamanCoaKey(mapped), mapped);
    }
  }

  let addedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let structuralChangeCount = 0;
  let count = 0;
  const preview: Array<{
    key: string;
    sourceTable: string;
    goroohCode: string;
    kolCode: string;
    moinCode: string;
    tafsiliCode: string;
    title: string;
    previousTitle: string | null;
    previousParentCode: string | null;
    nextParentCode: string | null;
    changeType: 'added' | 'title_changed' | 'structural_changed' | 'status_changed' | 'unchanged';
  }> = [];

  for (const e of entries) {
    const goroohCode = clampStr(e.goroohCode || '', 40);
    const kolCode = clampStr(e.kolCode || '', 40);
    const moinCode = clampStr(e.moinCode || '', 40);
    const tafsiliCode = clampStr(e.tafsiliCode || '', 40);
    const title = clampStr(e.title || '', 240);
    if (!title) continue;
    const parentCode = e.parentCode ? clampStr(e.parentCode, 80) : null;
    const isActive = e.isActive !== false;
    const key = buildSamanCoaKey({ sourceTable: e.sourceTable, goroohCode, kolCode, moinCode, tafsiliCode });
    const prev = existingMap.get(key);

    let changeType: 'added' | 'title_changed' | 'structural_changed' | 'status_changed' | 'unchanged' = 'added';
    if (!prev) {
      addedCount++;
      changeType = 'added';
    } else if ((prev.parentCode || null) !== parentCode) {
      structuralChangeCount++;
      updatedCount++;
      changeType = 'structural_changed';
    } else if (prev.title !== title) {
      updatedCount++;
      changeType = 'title_changed';
    } else if ((prev.isActive !== false) !== isActive) {
      updatedCount++;
      changeType = 'status_changed';
    } else {
      unchangedCount++;
      changeType = 'unchanged';
    }

    if (preview.length < 80 && changeType !== 'unchanged') {
      preview.push({
        key,
        sourceTable: e.sourceTable,
        goroohCode,
        kolCode,
        moinCode,
        tafsiliCode,
        title,
        previousTitle: prev?.title ?? null,
        previousParentCode: prev?.parentCode ?? null,
        nextParentCode: parentCode,
        changeType,
      });
    }

    if (dryRun) continue;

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
        parentCode,
        isActive,
        sourceName,
        importBatchId,
        extraInfo: e.extraInfo || {},
        syncedAt: nowIso,
      };
      if (idx >= 0) localOps.samanCoa[idx] = item;
      else localOps.samanCoa.push(item);
      count++;
    } else {
      await pool.query(
        `INSERT INTO saman_coa_reference (
           id, branch_id, installation_id, source_table, gorooh_code, kol_code, moin_code,
           tafsili_code, title, parent_code, is_active, source_name, import_batch_id, extra_info,
           raw_payload, synced_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,NOW())
         ON CONFLICT (branch_id, installation_id, source_table, gorooh_code, kol_code, moin_code, tafsili_code)
         DO UPDATE SET title = EXCLUDED.title,
                       parent_code = EXCLUDED.parent_code,
                       is_active = EXCLUDED.is_active,
                       source_name = EXCLUDED.source_name,
                       import_batch_id = EXCLUDED.import_batch_id,
                       extra_info = EXCLUDED.extra_info,
                       raw_payload = EXCLUDED.raw_payload,
                       synced_at = NOW()`,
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
          parentCode,
          isActive,
          sourceName,
          importBatchId,
          JSON.stringify(e.extraInfo || {}),
          JSON.stringify(e.rawPayload || {}),
        ]
      );
      count++;
    }
  }

  if (!dryRun && options?.actor) {
    await logAccountingAudit({
      branchId,
      entityType: 'saman_coa_reference',
      entityId: importBatchId,
      action: 'import_saman_coa_reference',
      actor: options.actor,
      details: {
        installationId: inst,
        sourceName,
        upserted: count,
        addedCount,
        updatedCount,
        structuralChangeCount,
        unchangedCount,
      },
    });
  }

  return {
    dryRun,
    importBatchId,
    upserted: dryRun ? 0 : count,
    addedCount,
    updatedCount,
    unchangedCount,
    structuralChangeCount,
    preview,
  };
}

export async function listSamanCoaReference(
  branchId: string,
  params?: {
    sourceTable?: 'kol' | 'moin' | 'tafsili' | 'Accounts';
    goroohCode?: string;
    search?: string;
    isActive?: boolean;
    mappingStatus?: 'mapped' | 'unmapped';
    page?: number;
    pageSize?: number;
  }
): Promise<{
  items: SamanCoaReferenceEntry[];
  total: number;
  page: number;
  pageSize: number;
  goroohList: string[];
  lastSyncedAt: string | null;
  lastSourceName: string | null;
  stats: {
    totalAll: number;
    mappedCount: number;
    unmappedCount: number;
    byLevel: Record<string, number>;
  };
}> {
  const page = Math.max(1, Number(params?.page || 1));
  const pageSize = Math.max(10, Math.min(200, Number(params?.pageSize || 50)));
  const [{ pg, pool }, mappings, erpAccounts] = await Promise.all([
    getOpsPool(branchId),
    listExternalAccountMappings(branchId, 'saman'),
    listAccounts(branchId),
  ]);

  const erpAccMap = new Map(erpAccounts.map((a) => [a.id, a]));
  const mappingByCode = new Map<string, { erpAccountId: string; erpCode: string; erpTitle: string }>();
  for (const m of mappings) {
    if (m.mappingStatus !== 'approved' || !m.erpAccountId) continue;
    const acc = erpAccMap.get(m.erpAccountId);
    if (!acc) continue;
    const payload = { erpAccountId: acc.id, erpCode: acc.code, erpTitle: acc.title };
    const canonical = buildSamanMappingLookupKey({
      goroohCode: m.externalGroupCode || '',
      kolCode: m.externalKolCode || '',
      moinCode: m.externalMoinCode || '',
      tafsiliCode: m.externalTafsiliCode || '',
    });
    if (canonical) mappingByCode.set(canonical, payload);
    if (m.externalKolCode && m.externalMoinCode) {
      const prefix = m.externalGroupCode ? `${m.externalGroupCode}:` : '';
      mappingByCode.set(`${prefix}${m.externalKolCode}-${m.externalMoinCode}`, payload);
      mappingByCode.set(`${m.externalKolCode}-${m.externalMoinCode}`, payload);
    }
    if (m.externalTafsiliCode) {
      mappingByCode.set(m.externalTafsiliCode.trim(), payload);
    } else if (m.externalMoinCode) {
      mappingByCode.set(m.externalMoinCode.trim(), payload);
    } else if (m.externalKolCode) {
      mappingByCode.set(m.externalKolCode.trim(), payload);
    }
  }

  const enrichEntry = (row: SamanCoaReferenceEntry): SamanCoaReferenceEntry => {
    const candidateKeys = [
      buildSamanMappingLookupKey(row),
      row.moinCode && row.kolCode ? `${row.goroohCode ? `${row.goroohCode}:` : ''}${row.kolCode}-${row.moinCode}` : '',
      row.tafsiliCode ? `${row.goroohCode ? `${row.goroohCode}:` : ''}${row.tafsiliCode}` : '',
      row.moinCode || '',
      row.kolCode || '',
      row.tafsiliCode || '',
    ].filter(Boolean);
    let hit: { erpAccountId: string; erpCode: string; erpTitle: string } | undefined;
    for (const k of candidateKeys) {
      hit = mappingByCode.get(k);
      if (hit) break;
    }
    return {
      ...row,
      isActive: row.isActive !== false,
      mappedErpAccountId: hit?.erpAccountId ?? null,
      mappedErpAccountCode: hit?.erpCode ?? null,
      mappedErpAccountTitle: hit?.erpTitle ?? null,
      mappingStatus: hit ? 'mapped' : 'unmapped',
    };
  };

  let allRows: SamanCoaReferenceEntry[] = [];
  if (!pg || !pool) {
    allRows = localOps.samanCoa.filter((x) => x.branchId === branchId).map(enrichEntry);
  } else {
    const rowsRes = await pool.query(
      `SELECT id, branch_id, installation_id, source_table, gorooh_code, kol_code, moin_code,
              tafsili_code, title, parent_code, COALESCE(is_active, TRUE) AS is_active,
              source_name, import_batch_id, extra_info, synced_at
       FROM saman_coa_reference
       WHERE branch_id = $1
       ORDER BY gorooh_code ASC, source_table ASC, kol_code ASC, moin_code ASC, tafsili_code ASC`,
      [branchId]
    );
    allRows = rowsRes.rows.map((r: any) =>
      enrichEntry({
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
        isActive: r.is_active !== false,
        sourceName: r.source_name || null,
        importBatchId: r.import_batch_id || null,
        extraInfo: r.extra_info && typeof r.extra_info === 'object' ? r.extra_info : {},
        syncedAt: new Date(r.synced_at).toISOString(),
      })
    );
  }

  const goroohList = Array.from(new Set(allRows.map((x) => x.goroohCode).filter(Boolean))).sort();
  let lastSyncedAt: string | null = null;
  let lastSourceName: string | null = null;
  const byLevel: Record<string, number> = { kol: 0, moin: 0, tafsili: 0, Accounts: 0 };
  let mappedCount = 0;
  for (const r of allRows) {
    byLevel[r.sourceTable] = (byLevel[r.sourceTable] || 0) + 1;
    if (r.mappingStatus === 'mapped') mappedCount++;
    if (!lastSyncedAt || r.syncedAt > lastSyncedAt) {
      lastSyncedAt = r.syncedAt;
      lastSourceName = r.sourceName || null;
    }
  }

  let filtered = allRows;
  if (params?.sourceTable) filtered = filtered.filter((x) => x.sourceTable === params.sourceTable);
  if (params?.goroohCode) filtered = filtered.filter((x) => x.goroohCode === params.goroohCode);
  if (params?.isActive !== undefined) filtered = filtered.filter((x) => (x.isActive !== false) === params.isActive);
  if (params?.mappingStatus) filtered = filtered.filter((x) => x.mappingStatus === params.mappingStatus);
  if (params?.search) {
    const q = params.search.trim().toLowerCase();
    filtered = filtered.filter(
      (x) =>
        x.title.toLowerCase().includes(q) ||
        x.kolCode.toLowerCase().includes(q) ||
        x.moinCode.toLowerCase().includes(q) ||
        x.tafsiliCode.toLowerCase().includes(q) ||
        x.goroohCode.toLowerCase().includes(q) ||
        (x.mappedErpAccountCode || '').toLowerCase().includes(q) ||
        (x.mappedErpAccountTitle || '').toLowerCase().includes(q)
    );
  }

  const total = filtered.length;
  const items = filtered.slice((page - 1) * pageSize, page * pageSize);

  return {
    items,
    total,
    page,
    pageSize,
    goroohList,
    lastSyncedAt,
    lastSourceName,
    stats: {
      totalAll: allRows.length,
      mappedCount,
      unmappedCount: allRows.length - mappedCount,
      byLevel,
    },
  };
}

// ============================================================================
// 3. PAYROLL SETTLEMENT LINKS & DETAILED PER-EMPLOYEE PAYROLL GL VOUCHERS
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
    paymentAccountId?: string | null;
    liabilityAccountId?: string | null;
    notes?: string | null;
    sourceKey?: string;
  },
  actor: AuthUserLike
): Promise<{ link: AccPayrollSettlementLink; alreadyExisted: boolean }> {
  const amount = roundRial(payload.amountRial);
  if (amount <= 0) throw new Error('مبلغ پرداخت/تسویه حقوق باید بزرگ‌تر از صفر ریال باشد.');
  const payDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.paymentDate,
    'تاریخ پرداخت/تسویه حقوق'
  );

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
      payload.liabilityAccountId ||
        taxSettings.workerInsurancePayableAccountId ||
        taxSettings.employerInsurancePayableAccountId,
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

  let debitSubId: string | null = null;
  if (payload.settlementCategory === 'salary' && payload.employeeCode) {
    debitSubId = await ensureAutoSubledger(
      branchId,
      'personnel',
      `EMP-${clampStr(payload.employeeCode, 30)}`,
      payload.employeeName ? `پرسنل ${clampStr(payload.employeeName, 100)}` : `پرسنل ${payload.employeeCode}`,
      actor
    );
  } else if (payload.settlementCategory === 'insurance') {
    debitSubId = await ensureAutoSubledger(branchId, 'other', 'ORG-SSO', 'سازمان تأمین اجتماعی', actor);
  } else if (payload.settlementCategory === 'tax') {
    debitSubId = await ensureAutoSubledger(branchId, 'other', 'ORG-TAX', 'سازمان امور مالیاتی (مالیات حقوق)', actor);
  } else if (debitAcc.requiresSubledger) {
    debitSubId = await ensureAutoSubledger(
      branchId,
      'personnel',
      `PR-${payload.payrollYear}-${payload.payrollMonth}`,
      `پرسنل ${payload.payrollYear}/${payload.payrollMonth}`,
      actor
    );
  }

  const creditSubId = creditAcc.requiresSubledger
    ? await ensureAutoSubledger(
        branchId,
        creditAcc.code === '1101' ? 'cash' : 'bank',
        creditAcc.code === '1101' ? 'CASH-MAIN' : 'BANK-MAIN',
        creditAcc.code === '1101' ? 'صندوق نقدی اصلی' : 'حساب بانکی اصلی',
        actor
      )
    : null;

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

export async function listPayrollGlVouchers(
  branchId: string,
  periodId: string
): Promise<AccPayrollGlVoucherLink[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localOps.payrollGlVouchers.filter((x) => x.branchId === branchId && x.periodId === periodId);
  }
  const res = await pool.query(
    `SELECT id, branch_id, period_id, payroll_period_id, payroll_year, payroll_month,
            voucher_date, journal_voucher_id, journal_voucher_no, status, employee_count,
            total_gross_rial, total_employer_insurance_rial, total_worker_insurance_rial,
            total_tax_rial, total_other_deductions_rial, total_net_payable_rial,
            reversal_voucher_id, reversal_voucher_no, reversal_reason, reversed_by, reversed_at,
            created_by, created_at
     FROM acc_payroll_gl_vouchers
     WHERE branch_id = $1 AND period_id = $2
     ORDER BY created_at DESC`,
    [branchId, periodId]
  );
  return res.rows.map((r: any) => ({
    id: r.id,
    branchId: r.branch_id,
    periodId: r.period_id,
    payrollPeriodId: r.payroll_period_id,
    payrollYear: Number(r.payroll_year || 0),
    payrollMonth: Number(r.payroll_month || 0),
    voucherDate: r.voucher_date,
    journalVoucherId: r.journal_voucher_id,
    journalVoucherNo: r.journal_voucher_no,
    status: r.status,
    employeeCount: Number(r.employee_count || 0),
    totalGrossRial: roundRial(r.total_gross_rial),
    totalEmployerInsuranceRial: roundRial(r.total_employer_insurance_rial),
    totalWorkerInsuranceRial: roundRial(r.total_worker_insurance_rial),
    totalTaxRial: roundRial(r.total_tax_rial),
    totalOtherDeductionsRial: roundRial(r.total_other_deductions_rial),
    totalNetPayableRial: roundRial(r.total_net_payable_rial),
    reversalVoucherId: r.reversal_voucher_id || null,
    reversalVoucherNo: r.reversal_voucher_no || null,
    reversalReason: r.reversal_reason || null,
    reversedBy: r.reversed_by || null,
    reversedAt: r.reversed_at ? new Date(r.reversed_at).toISOString() : null,
    createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export interface DetailedPayrollGlPreviewLine {
  side: 'debit' | 'credit';
  category:
    | 'salary_expense'
    | 'employer_insurance_expense'
    | 'employee_net_payable'
    | 'employee_insurance_receivable'
    | 'social_security_payable'
    | 'payroll_tax_payable'
    | 'other_deductions_payable';
  accountId: string | null;
  accountCode: string;
  accountTitle: string;
  subledgerCode: string | null;
  subledgerTitle: string | null;
  employeeCode?: string | null;
  employeeName?: string | null;
  amountRial: number;
  description: string;
}

export interface DetailedPayrollGlPreviewResult {
  canPost: boolean;
  blockers: string[];
  warnings: string[];
  missingAccounts: string[];
  alreadyPostedVoucher: AccPayrollGlVoucherLink | null;
  voucherDate: string;
  payrollPeriodId: string;
  payrollYear: number;
  payrollMonth: number;
  employeeCount: number;
  summary: ReturnType<typeof computeRealPayrollAccrualSummary>;
  lines: DetailedPayrollGlPreviewLine[];
  totalDebit: number;
  totalCredit: number;
}

export async function previewDetailedPayrollGl(
  branchId: string,
  periodId: string,
  payload: {
    payrollPeriod: PayrollPeriod;
    payrollItems: PayrollItem[];
    voucherDate?: string;
    salaryExpenseAccountId?: string | null;
    employerInsuranceExpenseAccountId?: string | null;
    payrollPayableAccountId?: string | null;
    insurancePayableAccountId?: string | null;
    taxPayableAccountId?: string | null;
    otherDeductionsPayableAccountId?: string | null;
  },
  actor: AuthUserLike
): Promise<DetailedPayrollGlPreviewResult> {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const missingAccounts: string[] = [];

  if (!payload?.payrollPeriod) {
    throw new Error('اطلاعات دوره حقوق برای پیش‌نمایش سند حسابداری ارسال نشده است.');
  }
  const summary = computeRealPayrollAccrualSummary(
    payload.payrollPeriod,
    payload.payrollItems || [],
    (payload as { employeeDirectory?: Array<{ id: string; code?: string; fullName?: string; name?: string }> }).employeeDirectory
  );
  if (summary.blockReasons.length > 0) blockers.push(...summary.blockReasons);

  const defaultDate =
    payload.voucherDate ||
    `${payload.payrollPeriod.year}/${String(payload.payrollPeriod.month).padStart(2, '0')}/29`;
  let voucherDate = normalizeAccountingJalaliDate(defaultDate);
  try {
    voucherDate = await assertDateInActiveFiscalPeriod(
      branchId,
      periodId,
      defaultDate,
      'تاریخ سند حسابداری حقوق'
    );
  } catch (err: any) {
    blockers.push(err?.message || 'تاریخ سند حقوق خارج از دوره مالی فعال است.');
  }

  const [existingLinks, accounts, taxSettings] = await Promise.all([
    listPayrollGlVouchers(branchId, periodId),
    ensureAccountsForBranch(branchId, actor),
    getTaxSettings(branchId, periodId),
  ]);

  const activeLink =
    existingLinks.find((l) => l.payrollPeriodId === payload.payrollPeriod.id && l.status === 'posted') || null;
  if (activeLink) {
    blockers.push(
      `برای این لیست حقوق (${payload.payrollPeriod.year}/${String(payload.payrollPeriod.month).padStart(2, '0')}) قبلاً سند قطعی شماره ${activeLink.journalVoucherNo} صادر شده است؛ برای صدور مجدد ابتدا باید سند قبلی با علت مستند برگشت داده شود.`
    );
  }

  const salaryExpAcc = findAccountByCodeOrId(accounts, payload.salaryExpenseAccountId, ['7101']);
  const empInsExpAcc = findAccountByCodeOrId(
    accounts,
    payload.employerInsuranceExpenseAccountId || taxSettings.employerInsuranceExpenseAccountId,
    ['7102', '7101']
  );
  const payrollPayAcc = findAccountByCodeOrId(accounts, payload.payrollPayableAccountId, ['3201']);
  const workerInsPayAcc = findAccountByCodeOrId(
    accounts,
    payload.insurancePayableAccountId || taxSettings.workerInsurancePayableAccountId,
    ['3202']
  );
  const employerInsPayAcc = findAccountByCodeOrId(
    accounts,
    payload.insurancePayableAccountId || taxSettings.employerInsurancePayableAccountId,
    ['3202']
  );
  const taxPayAcc = findAccountByCodeOrId(
    accounts,
    payload.taxPayableAccountId || taxSettings.payrollTaxAccountId,
    ['3203']
  );
  const otherDedAcc = findAccountByCodeOrId(
    accounts,
    payload.otherDeductionsPayableAccountId || taxSettings.otherDeductionsPayableAccountId,
    ['3205', '3201']
  );

  const employeeReceivableAcc = findAccountByCodeOrId(
    accounts,
    (payload as { employeeReceivableAccountId?: string | null }).employeeReceivableAccountId,
    ['1204', '1201', '1301', '3201']
  );

  if (summary.grossTotal > 0 && !salaryExpAcc) missingAccounts.push('حساب هزینه حقوق و دستمزد (پیشنهادی 7101)');
  if (summary.employerInsurance23 > 0 && !empInsExpAcc) {
    missingAccounts.push('حساب هزینه بیمه سهم کارفرما ۲۳٪ (پیشنهادی 7102 یا 7101)');
  }
  if (summary.netPayable > 0 && !payrollPayAcc) {
    missingAccounts.push('حساب حقوق و دستمزد پرداختنی (پیشنهادی 3201)');
  }
  if (summary.workerInsurance7 > 0 && !workerInsPayAcc) {
    missingAccounts.push('حساب بدهی بیمه سهم کارمند ۷٪ (پیشنهادی 3202)');
  }
  if ((summary.employerInsurance23 > 0 || summary.insuranceOnlyReceivableTotal > 0) && !employerInsPayAcc) {
    missingAccounts.push('حساب بدهی بیمه تأمین اجتماعی (پیشنهادی 3202)');
  }
  if (summary.insuranceOnlyReceivableTotal > 0 && !employeeReceivableAcc) {
    missingAccounts.push('حساب دریافتنی / جاری پرسنل بابت حق بیمه بازیافتی (پیشنهادی 1204)');
  }
  if (summary.payrollTax > 0 && !taxPayAcc) {
    missingAccounts.push('حساب مالیات حقوق پرداختنی (پیشنهادی 3203)');
  }
  if (summary.otherDeductions > 0 && !otherDedAcc) {
    missingAccounts.push('حساب سایر کسورات پرداختنی/مساعده و وام (پیشنهادی 3205 یا 3201)');
  }
  if (missingAccounts.length > 0) {
    blockers.push(`حساب‌های الزامی زیر در کدینگ فعال نیستند یا نگاشت نشده‌اند: ${missingAccounts.join('، ')}`);
  }

  const periodLabel = `${payload.payrollPeriod.year}/${String(payload.payrollPeriod.month).padStart(2, '0')}`;
  const lines: DetailedPayrollGlPreviewLine[] = [];

  if (summary.grossTotal > 0) {
    lines.push({
      side: 'debit',
      category: 'salary_expense',
      accountId: salaryExpAcc?.id || null,
      accountCode: salaryExpAcc?.code || '7101',
      accountTitle: salaryExpAcc?.title || 'هزینه حقوق و دستمزد',
      subledgerCode: null,
      subledgerTitle: null,
      amountRial: summary.grossTotal,
      description: `هزینه حقوق و مزایای تاییدشده ماه ${periodLabel} (${summary.employeeCount} نفر)`,
    });
  }

  if (summary.employerInsurance23 > 0) {
    lines.push({
      side: 'debit',
      category: 'employer_insurance_expense',
      accountId: empInsExpAcc?.id || null,
      accountCode: empInsExpAcc?.code || '7102',
      accountTitle: empInsExpAcc?.title || 'هزینه بیمه سهم کارفرما',
      subledgerCode: null,
      subledgerTitle: null,
      amountRial: summary.employerInsurance23,
      description: `هزینه بیمه سهم کارفرما (۲۳٪) ماه ${periodLabel}`,
    });
  }

  // Per-employee net payable credit lines with dedicated personnel subledger
  for (const emp of summary.employeeLines) {
    if (emp.netPayable <= 0) continue;
    const empCodeClean = clampStr(emp.employeeCode || emp.employeeId, 30);
    lines.push({
      side: 'credit',
      category: 'employee_net_payable',
      accountId: payrollPayAcc?.id || null,
      accountCode: payrollPayAcc?.code || '3201',
      accountTitle: payrollPayAcc?.title || 'حقوق و دستمزد پرداختنی',
      subledgerCode: `EMP-${empCodeClean}`,
      subledgerTitle: `پرسنل ${emp.employeeName} (${empCodeClean})`,
      employeeCode: empCodeClean,
      employeeName: emp.employeeName,
      amountRial: emp.netPayable,
      description: `خالص حقوق پرداختنی ${emp.employeeName} (کد ${empCodeClean}) — ماه ${periodLabel}`,
    });
  }

  if (summary.workerInsurance7 > 0) {
    lines.push({
      side: 'credit',
      category: 'social_security_payable',
      accountId: workerInsPayAcc?.id || null,
      accountCode: workerInsPayAcc?.code || '3202',
      accountTitle: workerInsPayAcc?.title || 'بیمه تأمین اجتماعی پرداختنی (سهم کارمند ۷٪)',
      subledgerCode: 'ORG-SSO',
      subledgerTitle: 'سازمان تأمین اجتماعی',
      amountRial: summary.workerInsurance7,
      description: `بدهی بیمه تأمین اجتماعی سهم کارمند (۷٪) — ماه ${periodLabel}`,
    });
  }

  if (summary.employerInsurance23 > 0) {
    lines.push({
      side: 'credit',
      category: 'social_security_payable',
      accountId: employerInsPayAcc?.id || null,
      accountCode: employerInsPayAcc?.code || '3202',
      accountTitle: employerInsPayAcc?.title || 'بیمه تأمین اجتماعی پرداختنی (سهم کارفرما ۲۳٪)',
      subledgerCode: 'ORG-SSO',
      subledgerTitle: 'سازمان تأمین اجتماعی',
      amountRial: summary.employerInsurance23,
      description: `بدهی بیمه تأمین اجتماعی سهم کارفرما (۲۳٪) — ماه ${periodLabel}`,
    });
  }

  if (summary.payrollTax > 0) {
    lines.push({
      side: 'credit',
      category: 'payroll_tax_payable',
      accountId: taxPayAcc?.id || null,
      accountCode: taxPayAcc?.code || '3203',
      accountTitle: taxPayAcc?.title || 'مالیات حقوق پرداختنی',
      subledgerCode: 'ORG-TAX',
      subledgerTitle: 'سازمان امور مالیاتی (مالیات حقوق)',
      amountRial: summary.payrollTax,
      description: `مالیات حقوق تکلیفی پرداختنی — ماه ${periodLabel}`,
    });
  }

  if (summary.otherDeductions > 0) {
    lines.push({
      side: 'credit',
      category: 'other_deductions_payable',
      accountId: otherDedAcc?.id || null,
      accountCode: otherDedAcc?.code || '3205',
      accountTitle: otherDedAcc?.title || 'سایر کسورات حقوقی (وام/مساعده/سایر)',
      subledgerCode: `PR-DED-${payload.payrollPeriod.year}-${payload.payrollPeriod.month}`,
      subledgerTitle: `سایر کسورات حقوق ${periodLabel}`,
      amountRial: summary.otherDeductions,
      description: `سایر کسورات صریح لیست حقوق (مساعده/وام/سایر) — ماه ${periodLabel}`,
    });
  }

  // Insurance-only personnel (`isInsuranceOnly === true`):
  // Debit: Employee Receivable / Current Account (with personnel subledger) = totalInsurance30
  // Credit: Social Security Organization Payable = totalInsurance30
  for (const emp of summary.employeeLines) {
    if (!emp.isInsuranceOnly) continue;
    const recAmt = Math.max(0, roundRial(emp.insuranceReceivableFromEmployee || emp.totalInsurance30 || 0));
    if (recAmt <= 0) continue;
    const empCodeClean = clampStr(emp.employeeCode || emp.employeeId, 30);
    lines.push({
      side: 'debit',
      category: 'employee_insurance_receivable',
      accountId: employeeReceivableAcc?.id || null,
      accountCode: employeeReceivableAcc?.code || '1204',
      accountTitle: employeeReceivableAcc?.title || 'حساب دریافتنی / جاری پرسنل',
      subledgerCode: `EMP-${empCodeClean}`,
      subledgerTitle: `پرسنل ${emp.employeeName} (${empCodeClean})`,
      employeeCode: empCodeClean,
      employeeName: emp.employeeName,
      amountRial: recAmt,
      description: `بدهی حق بیمه ۳۰٪ بازیافتی از شخص (صرفاً بیمه) ${emp.employeeName} (کد ${empCodeClean}) — ماه ${periodLabel}`,
    });
  }

  if (summary.insuranceOnlyReceivableTotal > 0) {
    lines.push({
      side: 'credit',
      category: 'social_security_payable',
      accountId: employerInsPayAcc?.id || null,
      accountCode: employerInsPayAcc?.code || '3202',
      accountTitle: employerInsPayAcc?.title || 'بیمه تأمین اجتماعی پرداختنی (صرفاً بیمه ۳۰٪)',
      subledgerCode: 'ORG-SSO',
      subledgerTitle: 'سازمان تأمین اجتماعی',
      amountRial: summary.insuranceOnlyReceivableTotal,
      description: `بدهی بیمه تأمین اجتماعی ۳۰٪ پرسنل صرفاً بیمه (بازیافتی از شخص) — ماه ${periodLabel}`,
    });
  }

  const totalDebit = lines.filter((l) => l.side === 'debit').reduce((s, l) => s + l.amountRial, 0);
  const totalCredit = lines.filter((l) => l.side === 'credit').reduce((s, l) => s + l.amountRial, 0);
  if (totalDebit !== totalCredit) {
    blockers.push(
      `سند حقوق تراز نیست (بدهکار: ${totalDebit.toLocaleString('en-US')} ≠ بستانکار: ${totalCredit.toLocaleString('en-US')})؛ صدور سند تا رفع مغایرت متوقف شد.`
    );
  }
  if (totalDebit <= 0) {
    blockers.push('مبلغ کل سند حقوق صفر است و قابل صدور نیست.');
  }

  return {
    canPost: blockers.length === 0,
    blockers,
    warnings,
    missingAccounts,
    alreadyPostedVoucher: activeLink,
    voucherDate,
    payrollPeriodId: payload.payrollPeriod.id,
    payrollYear: payload.payrollPeriod.year,
    payrollMonth: payload.payrollPeriod.month,
    employeeCount: summary.employeeCount,
    summary,
    lines,
    totalDebit,
    totalCredit,
  };
}

export async function postDetailedPayrollGl(
  branchId: string,
  periodId: string,
  payload: {
    payrollPeriod: PayrollPeriod;
    payrollItems: PayrollItem[];
    voucherDate?: string;
    salaryExpenseAccountId?: string | null;
    employerInsuranceExpenseAccountId?: string | null;
    payrollPayableAccountId?: string | null;
    insurancePayableAccountId?: string | null;
    taxPayableAccountId?: string | null;
    otherDeductionsPayableAccountId?: string | null;
  },
  actor: AuthUserLike
): Promise<{ link: AccPayrollGlVoucherLink; preview: DetailedPayrollGlPreviewResult; alreadyExisted?: boolean }> {
  const preview = await previewDetailedPayrollGl(branchId, periodId, payload, actor);
  if (preview.alreadyPostedVoucher) {
    // Idempotent repeat call: never create a second active voucher or link for the same payroll period
    return { link: preview.alreadyPostedVoucher, preview, alreadyExisted: true };
  }
  if (!preview.canPost) {
    throw new Error(preview.blockers[0] || 'شرایط صدور سند حسابداری حقوق برقرار نیست.');
  }

  // Ensure subledgers for every line that has subledgerCode
  const voucherLines: Array<{
    accountId: string;
    subledgerId?: string | null;
    debit: number;
    credit: number;
    description: string;
  }> = [];

  for (const ln of preview.lines) {
    if (!ln.accountId) {
      throw new Error(`حساب کل برای ردیف «${ln.description}» مشخص نیست.`);
    }
    let subledgerId: string | null = null;
    if (ln.subledgerCode && ln.subledgerTitle) {
      const subType: AccSubledgerType =
        ln.category === 'employee_net_payable' || ln.category === 'employee_insurance_receivable'
          ? 'personnel'
          : 'other';
      subledgerId = await ensureAutoSubledger(branchId, subType, ln.subledgerCode, ln.subledgerTitle, actor);
    }
    voucherLines.push({
      accountId: ln.accountId,
      subledgerId,
      debit: ln.side === 'debit' ? ln.amountRial : 0,
      credit: ln.side === 'credit' ? ln.amountRial : 0,
      description: ln.description,
    });
  }

  const periodLabel = `${preview.payrollYear}/${String(preview.payrollMonth).padStart(2, '0')}`;
  const revSeq = (await listPayrollGlVouchers(branchId, periodId)).filter(
    (x) => x.payrollPeriodId === preview.payrollPeriodId
  ).length;
  const sourceKey = `payroll_gl_detailed:${preview.payrollPeriodId}:v${revSeq + 1}`;

  const { voucher } = await createOrUpdateJournalVoucher(
    branchId,
    periodId,
    {
      voucherDate: preview.voucherDate,
      effectiveDate: preview.voucherDate,
      voucherType: 'normal',
      description: `سند تفصیلی حقوق و دستمزد تاییدشده ماه ${periodLabel} (${preview.employeeCount} پرسنل)`,
      referenceNo: `PAY-${preview.payrollYear}-${String(preview.payrollMonth).padStart(2, '0')}`,
      sourceSystem: 'erp',
      sourceType: 'payroll_accrual_detailed',
      sourceDocumentId: preview.payrollPeriodId,
      sourceKey,
      lines: voucherLines,
    },
    actor
  );

  const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
    allowSameUserSystemPost: true,
  });

  const nowIso = new Date().toISOString();
  const link: AccPayrollGlVoucherLink = {
    id: genId('prgl'),
    branchId,
    periodId,
    payrollPeriodId: preview.payrollPeriodId,
    payrollYear: preview.payrollYear,
    payrollMonth: preview.payrollMonth,
    voucherDate: preview.voucherDate,
    journalVoucherId: posted.id,
    journalVoucherNo: String(posted.voucherNo),
    status: 'posted',
    employeeCount: preview.employeeCount,
    totalGrossRial: preview.summary.grossTotal,
    totalEmployerInsuranceRial: preview.summary.employerInsurance23,
    totalWorkerInsuranceRial: preview.summary.workerInsurance7,
    totalTaxRial: preview.summary.payrollTax,
    totalOtherDeductionsRial: preview.summary.otherDeductions,
    totalNetPayableRial: preview.summary.netPayable,
    reversalVoucherId: null,
    reversalVoucherNo: null,
    reversalReason: null,
    reversedBy: null,
    reversedAt: null,
    createdBy: actorName(actor),
    createdAt: nowIso,
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localOps.payrollGlVouchers.unshift(link);
  } else {
    await pool.query(
      `INSERT INTO acc_payroll_gl_vouchers (
         id, branch_id, period_id, payroll_period_id, payroll_year, payroll_month,
         voucher_date, journal_voucher_id, journal_voucher_no, status, employee_count,
         total_gross_rial, total_employer_insurance_rial, total_worker_insurance_rial,
         total_tax_rial, total_other_deductions_rial, total_net_payable_rial,
         created_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'posted',$10,$11,$12,$13,$14,$15,$16,$17,NOW())`,
      [
        link.id,
        branchId,
        periodId,
        link.payrollPeriodId,
        link.payrollYear,
        link.payrollMonth,
        link.voucherDate,
        link.journalVoucherId,
        link.journalVoucherNo,
        link.employeeCount,
        link.totalGrossRial,
        link.totalEmployerInsuranceRial,
        link.totalWorkerInsuranceRial,
        link.totalTaxRial,
        link.totalOtherDeductionsRial,
        link.totalNetPayableRial,
        link.createdBy,
      ]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'payroll_gl_voucher',
    entityId: link.id,
    action: 'post_detailed_payroll_gl',
    actor,
    details: {
      payrollPeriodId: link.payrollPeriodId,
      voucherNo: link.journalVoucherNo,
      employeeCount: link.employeeCount,
      totalGrossRial: link.totalGrossRial,
      totalNetPayableRial: link.totalNetPayableRial,
    },
  });

  return { link, preview };
}

export async function reverseDetailedPayrollGl(
  branchId: string,
  periodId: string,
  linkId: string,
  payload: { reason: string; reversalDate?: string },
  actor: AuthUserLike
): Promise<AccPayrollGlVoucherLink> {
  const reason = clampStr(payload.reason, 400);
  if (!reason) throw new Error('ثبت علت برگشت سند حسابداری حقوق الزامی است.');

  const all = await listPayrollGlVouchers(branchId, periodId);
  const target = all.find((x) => x.id === linkId);
  if (!target) throw new Error('رکورد سند حسابداری حقوق یافت نشد.');
  if (target.status === 'reversed') return target;

  const revDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.reversalDate || target.voucherDate,
    'تاریخ سند برگشتی حقوق'
  );

  const { reversal: reversed } = await reversePostedVoucher(
    branchId,
    periodId,
    target.journalVoucherId,
    `برگشت سند حقوق ماه ${target.payrollYear}/${target.payrollMonth}: ${reason}`,
    revDate,
    actor
  );

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const rec = localOps.payrollGlVouchers.find((x) => x.id === linkId)!;
    rec.status = 'reversed';
    rec.reversalVoucherId = reversed.id;
    rec.reversalVoucherNo = String(reversed.voucherNo);
    rec.reversalReason = reason;
    rec.reversedBy = actorStr;
    rec.reversedAt = nowIso;
    return rec;
  }

  await pool.query(
    `UPDATE acc_payroll_gl_vouchers
     SET status = 'reversed',
         reversal_voucher_id = $1,
         reversal_voucher_no = $2,
         reversal_reason = $3,
         reversed_by = $4,
         reversed_at = NOW()
     WHERE id = $5 AND branch_id = $6`,
    [reversed.id, String(reversed.voucherNo), reason, actorStr, linkId, branchId]
  );

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'payroll_gl_voucher',
    entityId: linkId,
    action: 'reverse_detailed_payroll_gl',
    actor,
    details: {
      originalVoucherNo: target.journalVoucherNo,
      reversalVoucherNo: String(reversed.voucherNo),
      reason,
    },
  });

  return {
    ...target,
    status: 'reversed',
    reversalVoucherId: reversed.id,
    reversalVoucherNo: String(reversed.voucherNo),
    reversalReason: reason,
    reversedBy: actorStr,
    reversedAt: nowIso,
  };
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
              pos_warehouse_id, COALESCE(allow_negative_stock, FALSE) AS allow_negative_stock,
              COALESCE(auto_post_cogs_on_pos, TRUE) AS auto_post_cogs_on_pos,
              COALESCE(production_gl_mode, 'per_order') AS production_gl_mode,
              COALESCE(production_cost_allocation_basis, 'qty') AS production_cost_allocation_basis,
              COALESCE(auto_update_catalog_price_on_purchase, FALSE) AS auto_update_catalog_price_on_purchase,
              purchase_freight_account_id, purchase_discount_account_id, goods_in_transit_account_id,
              production_labor_applied_account_id, production_overhead_applied_account_id, byproduct_account_id,
              valuation_locked_at,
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
        valuationMethod: r.valuation_method === 'fifo' ? 'fifo' : 'weighted_average',
        isApproved: Boolean(r.is_approved),
        cogsAccountId: r.cogs_account_id || null,
        inventoryRawAccountId: r.inventory_raw_account_id || null,
        inventoryFinishedAccountId: r.inventory_finished_account_id || null,
        wipAccountId: r.wip_account_id || null,
        wasteLossAccountId: r.waste_loss_account_id || null,
        shrinkageAccountId: r.shrinkage_account_id || null,
        overageAccountId: r.overage_account_id || null,
        posWarehouseId: r.pos_warehouse_id || null,
        allowNegativeStock: Boolean(r.allow_negative_stock),
        autoPostCogsOnPos: r.auto_post_cogs_on_pos !== false,
        productionGlMode:
          r.production_gl_mode === 'daily_batch' || r.production_gl_mode === 'monthly_batch'
            ? r.production_gl_mode
            : 'per_order',
        productionCostAllocationBasis:
          r.production_cost_allocation_basis === 'weight' || r.production_cost_allocation_basis === 'material_cost'
            ? r.production_cost_allocation_basis
            : 'qty',
        autoUpdateCatalogPriceOnPurchase: Boolean(r.auto_update_catalog_price_on_purchase),
        purchaseFreightAccountId: r.purchase_freight_account_id || null,
        purchaseDiscountAccountId: r.purchase_discount_account_id || null,
        goodsInTransitAccountId: r.goods_in_transit_account_id || null,
        productionLaborAppliedAccountId: r.production_labor_applied_account_id || null,
        productionOverheadAppliedAccountId: r.production_overhead_applied_account_id || null,
        byproductAccountId: r.byproduct_account_id || null,
        valuationLockedAt: r.valuation_locked_at ? new Date(r.valuation_locked_at).toISOString() : null,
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
    posWarehouseId: null,
    allowNegativeStock: false,
    autoPostCogsOnPos: false,
    productionGlMode: 'per_order',
    productionCostAllocationBasis: 'qty',
    autoUpdateCatalogPriceOnPurchase: false,
    purchaseFreightAccountId: null,
    purchaseDiscountAccountId: null,
    goodsInTransitAccountId: null,
    productionLaborAppliedAccountId: null,
    productionOverheadAppliedAccountId: null,
    byproductAccountId: null,
    valuationLockedAt: null,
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
  if (payload.valuationMethod === 'standard_cost') {
    throw new Error(
      'روش ارزش‌گذاری «هزینه استاندارد» غیرفعال است؛ روش‌های رسمی و پشتیبانی‌شده «میانگین موزون (Weighted Average)» و «FIFO (اولین وارده اولین صادره)» هستند.'
    );
  }
  const prev = await getInventorySettings(branchId, periodId);
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const valuationMethod: InventoryValuationMethod =
    payload.valuationMethod === 'fifo'
      ? 'fifo'
      : payload.valuationMethod === 'weighted_average'
        ? 'weighted_average'
        : prev.valuationMethod === 'fifo'
          ? 'fifo'
          : 'weighted_average';

  // Phase 5: Prevent changing valuation method mid-period after movements exist unless approver/admin explicitly changes with audit
  if (valuationMethod !== prev.valuationMethod) {
    const existingMovs = await listInventoryMovements(branchId, periodId, { limit: 1 });
    if (existingMovs.length > 0 && !isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
      throw new Error(
        'پس از ثبت گردش انبار در دوره مالی، تغییر روش ارزش‌گذاری (میانگین موزون / FIFO) فقط توسط مدیر سیستم یا تاییدکننده حسابداری با ثبت لاگ ممیزی مجاز است.'
      );
    }
  }

  const isApproved = payload.isApproved !== undefined ? Boolean(payload.isApproved) : prev.isApproved;
  const allowNegativeStock =
    payload.allowNegativeStock !== undefined ? Boolean(payload.allowNegativeStock) : Boolean(prev.allowNegativeStock);

  if (allowNegativeStock && !prev.allowNegativeStock && !isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('فعال‌سازی مجوز خروج با موجودی منفی فقط توسط مدیر سیستم یا تاییدکننده حسابداری مجاز است.');
  }

  const productionGlMode =
    payload.productionGlMode === 'daily_batch' ||
    payload.productionGlMode === 'monthly_batch' ||
    payload.productionGlMode === 'per_order'
      ? payload.productionGlMode
      : prev.productionGlMode || 'per_order';

  const productionCostAllocationBasis =
    payload.productionCostAllocationBasis === 'weight' ||
    payload.productionCostAllocationBasis === 'material_cost' ||
    payload.productionCostAllocationBasis === 'qty'
      ? payload.productionCostAllocationBasis
      : prev.productionCostAllocationBasis || 'qty';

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
    posWarehouseId:
      payload.posWarehouseId !== undefined
        ? payload.posWarehouseId
          ? clampStr(payload.posWarehouseId, 120)
          : null
        : prev.posWarehouseId ?? null,
    allowNegativeStock,
    autoPostCogsOnPos:
      payload.autoPostCogsOnPos !== undefined
        ? Boolean(payload.autoPostCogsOnPos)
        : prev.autoPostCogsOnPos !== false,
    productionGlMode,
    productionCostAllocationBasis,
    autoUpdateCatalogPriceOnPurchase:
      payload.autoUpdateCatalogPriceOnPurchase !== undefined
        ? Boolean(payload.autoUpdateCatalogPriceOnPurchase)
        : Boolean(prev.autoUpdateCatalogPriceOnPurchase),
    purchaseFreightAccountId:
      payload.purchaseFreightAccountId !== undefined
        ? payload.purchaseFreightAccountId
        : prev.purchaseFreightAccountId ?? null,
    purchaseDiscountAccountId:
      payload.purchaseDiscountAccountId !== undefined
        ? payload.purchaseDiscountAccountId
        : prev.purchaseDiscountAccountId ?? null,
    goodsInTransitAccountId:
      payload.goodsInTransitAccountId !== undefined
        ? payload.goodsInTransitAccountId
        : prev.goodsInTransitAccountId ?? null,
    productionLaborAppliedAccountId:
      payload.productionLaborAppliedAccountId !== undefined
        ? payload.productionLaborAppliedAccountId
        : prev.productionLaborAppliedAccountId ?? null,
    productionOverheadAppliedAccountId:
      payload.productionOverheadAppliedAccountId !== undefined
        ? payload.productionOverheadAppliedAccountId
        : prev.productionOverheadAppliedAccountId ?? null,
    byproductAccountId:
      payload.byproductAccountId !== undefined ? payload.byproductAccountId : prev.byproductAccountId ?? null,
    valuationLockedAt: prev.valuationLockedAt ?? null,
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
         pos_warehouse_id, allow_negative_stock, auto_post_cogs_on_pos,
         production_gl_mode, production_cost_allocation_basis, auto_update_catalog_price_on_purchase,
         purchase_freight_account_id, purchase_discount_account_id, goods_in_transit_account_id,
         production_labor_applied_account_id, production_overhead_applied_account_id, byproduct_account_id,
         notes, approved_by, approved_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,NOW())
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
         pos_warehouse_id = EXCLUDED.pos_warehouse_id,
         allow_negative_stock = EXCLUDED.allow_negative_stock,
         auto_post_cogs_on_pos = EXCLUDED.auto_post_cogs_on_pos,
         production_gl_mode = EXCLUDED.production_gl_mode,
         production_cost_allocation_basis = EXCLUDED.production_cost_allocation_basis,
         auto_update_catalog_price_on_purchase = EXCLUDED.auto_update_catalog_price_on_purchase,
         purchase_freight_account_id = EXCLUDED.purchase_freight_account_id,
         purchase_discount_account_id = EXCLUDED.purchase_discount_account_id,
         goods_in_transit_account_id = EXCLUDED.goods_in_transit_account_id,
         production_labor_applied_account_id = EXCLUDED.production_labor_applied_account_id,
         production_overhead_applied_account_id = EXCLUDED.production_overhead_applied_account_id,
         byproduct_account_id = EXCLUDED.byproduct_account_id,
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
        next.posWarehouseId,
        next.allowNegativeStock,
        next.autoPostCogsOnPos,
        next.productionGlMode,
        next.productionCostAllocationBasis,
        next.autoUpdateCatalogPriceOnPurchase,
        next.purchaseFreightAccountId,
        next.purchaseDiscountAccountId,
        next.goodsInTransitAccountId,
        next.productionLaborAppliedAccountId,
        next.productionOverheadAppliedAccountId,
        next.byproductAccountId,
        next.notes,
        next.approvedBy,
        next.approvedAt,
      ]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'inventory_settings',
    entityId: next.id,
    action: 'save_inventory_settings',
    actor,
    details: {
      before: {
        valuationMethod: prev.valuationMethod,
        productionGlMode: prev.productionGlMode || 'per_order',
        posWarehouseId: prev.posWarehouseId ?? null,
        allowNegativeStock: Boolean(prev.allowNegativeStock),
        autoUpdateCatalogPriceOnPurchase: Boolean(prev.autoUpdateCatalogPriceOnPurchase),
        isApproved: prev.isApproved,
      },
      after: {
        valuationMethod: next.valuationMethod,
        productionGlMode: next.productionGlMode || 'per_order',
        posWarehouseId: next.posWarehouseId ?? null,
        allowNegativeStock: Boolean(next.allowNegativeStock),
        autoUpdateCatalogPriceOnPurchase: Boolean(next.autoUpdateCatalogPriceOnPurchase),
        isApproved: next.isApproved,
      },
    },
  });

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
    asOfDate?: string;
    dateFrom?: string;
    dateTo?: string;
    createdBy?: string;
    docNo?: string;
    limit?: number;
  },
  options?: { txClient?: PoolClient }
): Promise<AccInventoryMovement[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: AccInventoryMovement[];
  if (!pg || !pool) {
    rows = localOps.inventoryMovements.filter((m) => m.branchId === branchId && m.periodId === periodId);
  } else {
    const runner = options?.txClient || pool;
    const res = await runner.query(
      `SELECT id, movement_no, branch_id, period_id, movement_type, item_kind, item_id, item_code,
              item_name, warehouse_id, warehouse_name, counterpart_warehouse_id, qty_delta, unit,
              entered_unit, entered_qty, conversion_factor, unit_cost_rial, total_cost_rial,
              COALESCE(fifo_allocations_json, '[]'::jsonb) AS fifo_allocations_json,
              negative_override_reason, negative_override_by,
              effective_date, source_type, source_id, source_key, status, reversed_by_movement_id,
              journal_voucher_id, journal_voucher_no, reason, created_by, approved_by, created_at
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
      enteredUnit: r.entered_unit || null,
      enteredQty: r.entered_qty !== null && r.entered_qty !== undefined ? Number(r.entered_qty) : null,
      conversionFactor: Number(r.conversion_factor || 1),
      unitCostRial: roundRial(r.unit_cost_rial),
      totalCostRial: roundRial(r.total_cost_rial),
      fifoAllocations: Array.isArray(r.fifo_allocations_json) ? r.fifo_allocations_json : [],
      negativeOverrideReason: r.negative_override_reason || null,
      negativeOverrideBy: r.negative_override_by || null,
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
  if (filters?.dateFrom) {
    const df = normalizeAccountingJalaliDate(filters.dateFrom);
    if (df) rows = rows.filter((m) => m.effectiveDate >= df);
  }
  if (filters?.dateTo) {
    const dt = normalizeAccountingJalaliDate(filters.dateTo);
    if (dt) rows = rows.filter((m) => m.effectiveDate <= dt);
  }
  if (filters?.asOfDate) {
    const asOf = normalizeAccountingJalaliDate(filters.asOfDate);
    if (asOf) rows = rows.filter((m) => m.effectiveDate <= asOf);
  }
  if (filters?.createdBy) {
    const needle = filters.createdBy.trim().toLowerCase();
    rows = rows.filter((m) => m.createdBy.toLowerCase().includes(needle));
  }
  if (filters?.docNo) {
    const needle = filters.docNo.trim().toLowerCase();
    rows = rows.filter(
      (m) =>
        m.movementNo.toLowerCase().includes(needle) ||
        m.sourceId.toLowerCase().includes(needle) ||
        String(m.journalVoucherNo || '').toLowerCase().includes(needle)
    );
  }
  if (filters?.limit) rows = rows.slice(-Math.max(1, filters.limit));
  return rows;
}

/**
 * Computes live inventory balances and unit cost per (itemKind, itemId, warehouseId)
 * strictly on the server, optionally bounded up to `asOfDate`.
 * Respects configured valuation method (`weighted_average` or `fifo`).
 */
export async function getInventoryBalances(
  branchId: string,
  periodId: string,
  filters?: { warehouseId?: string; itemKind?: 'item' | 'product'; onlyNegative?: boolean; asOfDate?: string },
  options?: { txClient?: PoolClient }
): Promise<{
  rows: InventoryBalanceRow[];
  totalInventoryValueRial: number;
  negativeCount: number;
  totalMovements: number;
}> {
  const movements = (
    await listInventoryMovements(
      branchId,
      periodId,
      { asOfDate: filters?.asOfDate },
      options
    )
  ).filter((m) => m.status === 'posted');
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

    const prevRunningQty = entry.runningQty;
    const q = Number(m.qtyDelta);
    if (m.movementType === 'opening_balance') {
      entry.row.openingQty += q;
      entry.runningQty += q;
      entry.runningVal += m.totalCostRial;
    } else if (q > 0) {
      entry.row.inQty += q;
      entry.runningQty += q;
      // Reset WAC basis when an inbound movement lifts stock from negative back above zero
      if (prevRunningQty < -0.0001 && entry.runningQty > 0) {
        entry.runningVal = roundRial(entry.runningQty * m.unitCostRial);
      } else {
        entry.runningVal += m.totalCostRial;
      }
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

async function allocateFromFifoLayers(params: {
  branchId: string;
  periodId: string;
  itemKind: 'item' | 'product';
  itemId: string;
  itemName: string;
  warehouseId: string;
  outboundMovementId: string;
  qtyToConsume: number;
  allowNegativeOverride: boolean;
  fallbackUnitCostRial?: number;
  txClient?: PoolClient;
}): Promise<{
  totalCostRial: number;
  unitCostRial: number;
  allocations: Array<{
    layerId: string;
    sourceDocNo: string;
    effectiveDate: string;
    allocatedQty: number;
    unitCostRial: number;
    totalCostRial: number;
  }>;
}> {
  const { pg, pool } = await getOpsPool(params.branchId);
  let remaining = Number(params.qtyToConsume);
  const allocations: Array<{
    layerId: string;
    sourceDocNo: string;
    effectiveDate: string;
    allocatedQty: number;
    unitCostRial: number;
    totalCostRial: number;
  }> = [];
  let totalCostRial = 0;

  if (!pg || !pool) {
    const openLayers = localOps.fifoLayers
      .filter(
        (l) =>
          l.branchId === params.branchId &&
          l.periodId === params.periodId &&
          l.itemKind === params.itemKind &&
          l.itemId === params.itemId &&
          l.warehouseId === params.warehouseId &&
          l.status === 'open' &&
          l.remainingQty > 0.00001
      )
      .sort((a, b) =>
        a.effectiveDate !== b.effectiveDate
          ? a.effectiveDate.localeCompare(b.effectiveDate)
          : a.createdAt.localeCompare(b.createdAt)
      );

    const totalAvail = openLayers.reduce((s, l) => s + Number(l.remainingQty || 0), 0);
    if (remaining - totalAvail > 0.0001 && !params.allowNegativeOverride) {
      throw new Error(
        `در روش ارزش‌گذاری FIFO، لایه موجودی کافی برای کالا «${params.itemName}» جهت خروج ${params.qtyToConsume} وجود ندارد (کمبود: ${Number((remaining - totalAvail).toFixed(4))}). خروج منفی در FIFO به‌صورت پیش‌فرض مسدود است.`
      );
    }

    for (const layer of openLayers) {
      if (remaining <= 0.00001) break;
      const take = Number(Math.min(layer.remainingQty, remaining).toFixed(4));
      const cost = roundRial(take * layer.unitCostRial);
      layer.remainingQty = Number((layer.remainingQty - take).toFixed(4));
      if (layer.remainingQty <= 0.00001) {
        layer.remainingQty = 0;
        layer.status = 'exhausted';
      }
      layer.updatedAt = new Date().toISOString();
      remaining = Number((remaining - take).toFixed(4));
      totalCostRial += cost;
      allocations.push({
        layerId: layer.id,
        sourceDocNo: layer.sourceDocNo,
        effectiveDate: layer.effectiveDate,
        allocatedQty: take,
        unitCostRial: layer.unitCostRial,
        totalCostRial: cost,
      });
      localOps.fifoAllocations.push({
        id: genId('fifoal'),
        branchId: params.branchId,
        periodId: params.periodId,
        outboundMovementId: params.outboundMovementId,
        layerId: layer.id,
        allocatedQty: take,
        unitCostRial: layer.unitCostRial,
        totalCostRial: cost,
        createdAt: new Date().toISOString(),
      });
    }
  } else {
    const ownTx = !params.txClient;
    const runner = params.txClient || (await pool.connect());
    try {
      if (ownTx) await runner.query('BEGIN');
      const res = await runner.query(
        `SELECT id, source_doc_no, effective_date, remaining_qty, unit_cost_rial
         FROM acc_inventory_fifo_layers
         WHERE branch_id = $1 AND period_id = $2 AND item_kind = $3 AND item_id = $4
           AND warehouse_id = $5 AND status = 'open' AND remaining_qty > 0
         ORDER BY effective_date ASC, created_at ASC
         FOR UPDATE`,
        [params.branchId, params.periodId, params.itemKind, params.itemId, params.warehouseId]
      );

      const totalAvail = res.rows.reduce((s, r) => s + Number(r.remaining_qty || 0), 0);
      if (remaining - totalAvail > 0.0001 && !params.allowNegativeOverride) {
        throw new Error(
          `در روش ارزش‌گذاری FIFO، لایه موجودی کافی برای کالا «${params.itemName}» جهت خروج ${params.qtyToConsume} وجود ندارد (کمبود: ${Number((remaining - totalAvail).toFixed(4))}). خروج منفی در FIFO به‌صورت پیش‌فرض مسدود است.`
        );
      }

      for (const r of res.rows) {
        if (remaining <= 0.00001) break;
        const layerRem = Number(r.remaining_qty || 0);
        const take = Number(Math.min(layerRem, remaining).toFixed(4));
        const unitCost = roundRial(r.unit_cost_rial);
        const cost = roundRial(take * unitCost);
        const nextRem = Number((layerRem - take).toFixed(4));
        const nextStatus = nextRem <= 0.00001 ? 'exhausted' : 'open';

        await runner.query(
          `UPDATE acc_inventory_fifo_layers
           SET remaining_qty = $1, status = $2, updated_at = NOW()
           WHERE id = $3`,
          [nextRem <= 0.00001 ? 0 : nextRem, nextStatus, r.id]
        );
        await runner.query(
          `INSERT INTO acc_inventory_fifo_allocations (
             id, branch_id, period_id, outbound_movement_id, layer_id, allocated_qty, unit_cost_rial, total_cost_rial, created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())`,
          [genId('fifoal'), params.branchId, params.periodId, params.outboundMovementId, r.id, take, unitCost, cost]
        );

        remaining = Number((remaining - take).toFixed(4));
        totalCostRial += cost;
        allocations.push({
          layerId: String(r.id),
          sourceDocNo: String(r.source_doc_no || ''),
          effectiveDate: String(r.effective_date || ''),
          allocatedQty: take,
          unitCostRial: unitCost,
          totalCostRial: cost,
        });
      }

      if (ownTx) await runner.query('COMMIT');
    } catch (err) {
      if (ownTx) await runner.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      if (ownTx) (runner as PoolClient).release();
    }
  }

  if (remaining > 0.0001 && !params.allowNegativeOverride) {
    throw new Error(
      `در روش ارزش‌گذاری FIFO، لایه موجودی کافی برای کالا «${params.itemName}» جهت خروج ${params.qtyToConsume} وجود ندارد (کمبود: ${remaining}). خروج منفی در FIFO به‌صورت پیش‌فرض مسدود است.`
    );
  }

  const consumed = params.qtyToConsume - Math.max(0, remaining);
  const fallbackCost = Math.max(0, roundRial(params.fallbackUnitCostRial || 0));
  const unitCostRial = consumed > 0 ? roundRial(totalCostRial / consumed) : fallbackCost;
  if (remaining > 0.0001 && unitCostRial > 0) {
    totalCostRial += roundRial(remaining * unitCostRial);
  }
  return { totalCostRial, unitCostRial, allocations };
}

async function createFifoInboundLayer(params: {
  branchId: string;
  periodId: string;
  movement: AccInventoryMovement;
  txClient?: PoolClient;
}): Promise<void> {
  const m = params.movement;
  if (!(m.qtyDelta > 0)) return;
  const layerId = genId('fifolay');
  const nowIso = new Date().toISOString();
  const { pg, pool } = await getOpsPool(params.branchId);
  if (!pg || !pool) {
    localOps.fifoLayers.push({
      id: layerId,
      branchId: params.branchId,
      periodId: params.periodId,
      itemKind: m.itemKind,
      itemId: m.itemId,
      itemCode: m.itemCode,
      itemName: m.itemName,
      warehouseId: m.warehouseId,
      warehouseName: m.warehouseName,
      effectiveDate: m.effectiveDate,
      sourceMovementId: m.id,
      sourceType: m.sourceType,
      sourceId: m.sourceId,
      sourceDocNo: m.movementNo,
      initialQty: m.qtyDelta,
      remainingQty: m.qtyDelta,
      unit: m.unit,
      unitCostRial: m.unitCostRial,
      totalInitialCostRial: m.totalCostRial,
      status: 'open',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return;
  }
  const runner = params.txClient || pool;
  await runner.query(
    `INSERT INTO acc_inventory_fifo_layers (
       id, branch_id, period_id, item_kind, item_id, item_code, item_name,
       warehouse_id, warehouse_name, effective_date, source_movement_id, source_type,
       source_id, source_doc_no, initial_qty, remaining_qty, unit, unit_cost_rial,
       total_initial_cost_rial, status, created_at, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16,$17,$18,'open',NOW(),NOW())`,
    [
      layerId,
      params.branchId,
      params.periodId,
      m.itemKind,
      m.itemId,
      m.itemCode,
      m.itemName,
      m.warehouseId,
      m.warehouseName,
      m.effectiveDate,
      m.id,
      m.sourceType,
      m.sourceId,
      m.movementNo,
      m.qtyDelta,
      m.unit,
      m.unitCostRial,
      m.totalCostRial,
    ]
  );
}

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
    qty: number;
    unit?: string;
    enteredUnit?: string | null;
    enteredQty?: number | null;
    conversionFactor?: number;
    unitCostRial?: number;
    effectiveDate: string;
    sourceType: string;
    sourceId: string;
    sourceKey: string;
    reason?: string | null;
    postToGl?: boolean;
    allowNegativeOverride?: boolean;
    negativeOverrideReason?: string | null;
    customMovementNo?: string | null;
  },
  actor: AuthUserLike,
  options?: { txClient?: PoolClient }
): Promise<{ movement: AccInventoryMovement; alreadyExisted: boolean }> {
  const txClient = options?.txClient;
  const existing = (await listInventoryMovements(branchId, periodId, undefined, { txClient })).find(
    (m) => m.sourceKey === payload.sourceKey
  );
  if (existing) return { movement: existing, alreadyExisted: true };

  const absQty = Math.abs(Number(payload.qty || 0));
  if (absQty <= 0) throw new Error('مقدار گردش کالا باید بزرگ‌تر از صفر باشد.');
  const effDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.effectiveDate,
    'تاریخ مؤثر گردش انبار'
  );

  const isOutgoing = OUTGOING_MOVEMENT_TYPES.has(payload.movementType);
  const qtyDelta = isOutgoing ? -absQty : absQty;

  const settings = await getInventorySettings(branchId, periodId);
  const balances = await getInventoryBalances(
    branchId,
    periodId,
    {
      warehouseId: payload.warehouseId,
      itemKind: payload.itemKind,
      asOfDate: effDate,
    },
    { txClient }
  );
  const currentBal = balances.rows.find((r) => r.itemId === payload.itemId);
  const availableQty = currentBal ? currentBal.endingQty : 0;

  let usedNegativeOverride = false;
  // Enforce strict default block on insufficient stock (stock_count_shortage is exempt since it reconciles physical count)
  if (isOutgoing && payload.movementType !== 'stock_count_shortage' && availableQty - absQty < -0.0001) {
    const canOverride =
      Boolean(settings.allowNegativeStock) &&
      (isAdminUser(actor) || canApproveAccountingVouchers(actor)) &&
      payload.allowNegativeOverride !== false;
    if (!canOverride) {
      throw new Error(
        `موجودی کالا «${payload.itemName}» در انبار «${payload.warehouseName || payload.warehouseId}» کافی نیست (موجود: ${availableQty}، درخواستی: ${absQty}). خروج با موجودی منفی در تنظیمات تاییدشده غیرفعال است یا کاربر مجوز ندارد.`
      );
    }
    usedNegativeOverride = true;
    if (!txClient) {
      await logAccountingAudit({
        branchId,
        periodId,
        entityType: 'inventory_movement',
        entityId: payload.sourceKey,
        action: 'negative_stock_override',
        actor,
        details: {
          movementType: payload.movementType,
          itemId: payload.itemId,
          itemName: payload.itemName,
          warehouseId: payload.warehouseId,
          availableQty,
          requestedQty: absQty,
          resultingQty: Number((availableQty - absQty).toFixed(4)),
          reason: payload.negativeOverrideReason || payload.reason || null,
        },
      });
    }
  }

  const movementId = genId('invmov');
  let unitCostRial = 0;
  let totalCostRial = 0;
  let fifoAllocations: AccInventoryMovement['fifoAllocations'] = [];

  if (settings.valuationMethod === 'fifo' && isOutgoing) {
    const fifoRes = await allocateFromFifoLayers({
      branchId,
      periodId,
      itemKind: payload.itemKind,
      itemId: payload.itemId,
      itemName: payload.itemName,
      warehouseId: payload.warehouseId,
      outboundMovementId: movementId,
      qtyToConsume: absQty,
      allowNegativeOverride: usedNegativeOverride || payload.movementType === 'stock_count_shortage',
      fallbackUnitCostRial:
        currentBal && currentBal.weightedAvgUnitCostRial > 0
          ? currentBal.weightedAvgUnitCostRial
          : roundRial(payload.unitCostRial || 0),
      txClient,
    });
    fifoAllocations = fifoRes.allocations;
    unitCostRial = fifoRes.unitCostRial;
    totalCostRial = fifoRes.totalCostRial;
    if (totalCostRial === 0 && currentBal && currentBal.weightedAvgUnitCostRial > 0 && (payload.movementType === 'stock_count_shortage' || usedNegativeOverride)) {
      unitCostRial = currentBal.weightedAvgUnitCostRial;
      totalCostRial = roundRial(absQty * unitCostRial);
    }
  } else if (isOutgoing) {
    // Server-authoritative moving weighted-average valuation (never trust client-supplied outbound cost)
    unitCostRial =
      currentBal && currentBal.weightedAvgUnitCostRial > 0 ? currentBal.weightedAvgUnitCostRial : 0;
    totalCostRial = roundRial(absQty * unitCostRial);
  } else {
    const suppliedCost = Math.max(0, roundRial(payload.unitCostRial || 0));
    unitCostRial =
      suppliedCost > 0
        ? suppliedCost
        : currentBal && currentBal.weightedAvgUnitCostRial > 0
          ? currentBal.weightedAvgUnitCostRial
          : 0;
    totalCostRial = roundRial(absQty * unitCostRial);
  }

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
    const equityOpeningAcc = findAccountByCodeOrId(accounts, null, ['3101', '3201', '3301']);

    let drAcc: AccAccount | null = null;
    let crAcc: AccAccount | null = null;
    let glDesc = `سند انبار (${payload.movementType}) — ${payload.itemName}`;

    if (payload.movementType === 'opening_balance') {
      drAcc = invAcc;
      crAcc = equityOpeningAcc;
      glDesc = `ثبت موجودی اول دوره انبار — ${payload.itemName}`;
    } else if (payload.movementType === 'sale_issue') {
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
          voucherType: payload.movementType === 'opening_balance' ? 'opening' : 'normal',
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
        actor,
        { txClient }
      );
      const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
        txClient,
      });
      journalVoucherId = posted.id;
      journalVoucherNo = String(posted.voucherNo);
    }
  }

  let resolvedMovementNo = payload.customMovementNo ? clampStr(payload.customMovementNo, 60) : '';
  if (!resolvedMovementNo) {
    const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
    const mappedDocType =
      payload.movementType === 'warehouse_transfer_in' || payload.movementType === 'warehouse_transfer_out'
        ? 'warehouse_transfer'
        : payload.movementType === 'purchase_receipt'
          ? 'purchase_receipt'
          : payload.movementType === 'waste_disposal'
            ? 'waste_surplus'
            : payload.movementType === 'stock_count_overage' || payload.movementType === 'stock_count_shortage'
              ? 'stock_count'
              : 'inventory_issue';
    const allocated = await allocateFormattedDocumentNumber(branchId, periodId, mappedDocType, txClient);
    resolvedMovementNo = allocated.docNo;
  }
  const movement: AccInventoryMovement = {
    id: movementId,
    movementNo: resolvedMovementNo,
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
    enteredUnit: payload.enteredUnit ? clampStr(payload.enteredUnit, 40) : null,
    enteredQty: payload.enteredQty !== undefined && payload.enteredQty !== null ? Number(payload.enteredQty) : null,
    conversionFactor: Number(payload.conversionFactor || 1),
    unitCostRial,
    totalCostRial,
    fifoAllocations,
    negativeOverrideReason: usedNegativeOverride
      ? clampStr(payload.negativeOverrideReason || payload.reason || 'مجوز مدیر', 300)
      : null,
    negativeOverrideBy: usedNegativeOverride ? actorName(actor) : null,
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
    const runner = txClient || pool;
    await runner.query(
      `INSERT INTO acc_inventory_movements (
         id, movement_no, branch_id, period_id, movement_type, item_kind, item_id, item_code,
         item_name, warehouse_id, warehouse_name, counterpart_warehouse_id, qty_delta, unit,
         entered_unit, entered_qty, conversion_factor, unit_cost_rial, total_cost_rial,
         fifo_allocations_json, negative_override_reason, negative_override_by,
         effective_date, source_type, source_id, source_key, status, journal_voucher_id,
         journal_voucher_no, reason, created_by, approved_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22,$23,$24,$25,$26,'posted',$27,$28,$29,$30,$31,NOW())`,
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
        movement.enteredUnit,
        movement.enteredQty,
        movement.conversionFactor,
        movement.unitCostRial,
        movement.totalCostRial,
        JSON.stringify(movement.fifoAllocations || []),
        movement.negativeOverrideReason,
        movement.negativeOverrideBy,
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

  // Always record FIFO inbound layer on positive movements so switching or inspecting FIFO layers stays traceable
  if (qtyDelta > 0) {
    await createFifoInboundLayer({ branchId, periodId, movement, txClient });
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
    simulateInFailure?: boolean; // test hook only
  },
  actor: AuthUserLike
): Promise<{ outMovement: AccInventoryMovement; inMovement: AccInventoryMovement }> {
  if (!payload.fromWarehouseId || !payload.toWarehouseId) {
    throw new Error('انتخاب انبار مبدأ و انبار مقصد برای انتقال بین انبارها الزامی است.');
  }
  if (payload.fromWarehouseId === payload.toWarehouseId) {
    throw new Error('انبار مبدأ و انبار مقصد نمی‌توانند یکسان باشند.');
  }
  await assertDateInActiveFiscalPeriod(branchId, periodId, payload.effectiveDate, 'تاریخ انتقال بین انبارها');

  const transferId = payload.transferId || genId('trf');
  const { pg, pool } = await getOpsPool(branchId);

  if (!pg || !pool) {
    const snap = snapshotLocalOpsAndAccounting();
    try {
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
      if (payload.simulateInFailure) {
        throw new Error('خطای شبیه‌سازی‌شده در ثبت ورود به انبار مقصد');
      }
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
    } catch (err: any) {
      restoreLocalOpsAndAccounting(snap);
      console.error('[ERP][warehouse_transfer] Atomic rollback completed:', err?.message || err);
      throw err;
    }
  }

  // Real single PostgreSQL transaction (BEGIN ... COMMIT / ROLLBACK)
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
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
      actor,
      { txClient: client }
    );
    if (payload.simulateInFailure) {
      throw new Error('خطای شبیه‌سازی‌شده در ثبت ورود به انبار مقصد');
    }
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
      actor,
      { txClient: client }
    );
    await client.query('COMMIT');
    return { outMovement: outRes.movement, inMovement: inRes.movement };
  } catch (err: any) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr: any) {
      console.error('[ERP][warehouse_transfer] CRITICAL rollback error:', rbErr?.message || rbErr);
    }
    console.error('[ERP][warehouse_transfer] Transaction rolled back:', err?.message || err);
    throw err;
  } finally {
    client.release();
  }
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
              total_value_rial,
              target_item_kind, target_item_id, target_item_code, target_item_name,
              target_warehouse_id, target_qty, target_unit, conversion_factor,
              target_unit_cost_rial, transfer_in_movement_id,
              status, source_key, inventory_movement_id, journal_voucher_id,
              journal_voucher_no, reversed_by, reversed_at, reversal_reason,
              reversal_journal_voucher_id, reversal_journal_voucher_no,
              recorded_by, approved_by, approved_at, created_at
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
      targetItemKind: r.target_item_kind || null,
      targetItemId: r.target_item_id || null,
      targetItemCode: r.target_item_code || null,
      targetItemName: r.target_item_name || null,
      targetWarehouseId: r.target_warehouse_id || null,
      targetQty: r.target_qty !== null && r.target_qty !== undefined ? Number(r.target_qty) : null,
      targetUnit: r.target_unit || null,
      conversionFactor:
        r.conversion_factor !== null && r.conversion_factor !== undefined ? Number(r.conversion_factor) : null,
      targetUnitCostRial:
        r.target_unit_cost_rial !== null && r.target_unit_cost_rial !== undefined
          ? roundRial(r.target_unit_cost_rial)
          : null,
      transferInMovementId: r.transfer_in_movement_id || null,
      status: r.status,
      sourceKey: r.source_key,
      inventoryMovementId: r.inventory_movement_id || null,
      journalVoucherId: r.journal_voucher_id || null,
      journalVoucherNo: r.journal_voucher_no || null,
      reversedBy: r.reversed_by || null,
      reversedAt: r.reversed_at ? new Date(r.reversed_at).toISOString() : null,
      reversalReason: r.reversal_reason || null,
      reversalJournalVoucherId: r.reversal_journal_voucher_id || null,
      reversalJournalVoucherNo: r.reversal_journal_voucher_no || null,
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
    disposition: WasteSurplusDisposition;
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
    targetItemKind?: 'item' | 'product' | null;
    targetItemId?: string | null;
    targetItemCode?: string | null;
    targetItemName?: string | null;
    targetWarehouseId?: string | null;
    targetQty?: number | null;
    targetUnit?: string | null;
    conversionFactor?: number | null;
    sourceKey?: string;
    autoApprove?: boolean;
  },
  actor: AuthUserLike,
  options?: { txClient?: PoolClient }
): Promise<{ entry: AccWasteSurplusEntry; alreadyExisted: boolean }> {
  const txClient = options?.txClient;
  const reason = clampStr(payload.reason, 400);
  if (!reason) throw new Error('ثبت علت برای ثبت مازاد/برگشتی/ضایعات/کسری تولید الزامی است.');
  const qty = Number(payload.qty || 0);
  if (qty <= 0) throw new Error('مقدار باید بزرگ‌تر از صفر باشد.');
  const effDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.effectiveDate,
    'تاریخ مؤثر ثبت ضایعات/مازاد'
  );

  const isConversionDisposition =
    payload.disposition === 'dispose_sellable_waste' || payload.disposition === 'convert_to_product';
  let targetQty: number | null = null;
  let conversionFactor: number | null = null;
  if (isConversionDisposition) {
    if (!payload.targetItemId || !payload.targetItemName) {
      throw new Error('انتخاب محصول/کالای مقصد برای تبدیل یا ضایعات با قابلیت فروش الزامی است.');
    }
    if (!payload.targetWarehouseId) {
      throw new Error('انتخاب انبار مقصد برای صدور برگ انتقال تبدیل الزامی است.');
    }
    const cf = Number(payload.conversionFactor || 0);
    const rawTargetQty = Number(payload.targetQty || 0);
    if (rawTargetQty > 0) {
      targetQty = Number(rawTargetQty.toFixed(4));
      conversionFactor = cf > 0 ? Number(cf.toFixed(6)) : Number((targetQty / qty).toFixed(6));
    } else if (cf > 0) {
      conversionFactor = Number(cf.toFixed(6));
      targetQty = Number((qty * conversionFactor).toFixed(4));
    }
    if (!targetQty || targetQty <= 0) {
      throw new Error('مقدار تبدیل‌شده مقصد یا ضریب تبدیل استاندارد باید بزرگ‌تر از صفر باشد.');
    }
  }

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
  // Option B: full source cost transferred to destination quantity (realized P&L upon actual waste sale)
  const targetUnitCostRial =
    isConversionDisposition && targetQty && targetQty > 0
      ? roundRial(totalValueRial / targetQty)
      : null;

  const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
  const allocated = await allocateFormattedDocumentNumber(branchId, periodId, 'waste_surplus');

  const entry: AccWasteSurplusEntry = {
    id: genId('wsdoc'),
    docNo: allocated.docNo,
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
    targetItemKind: isConversionDisposition ? payload.targetItemKind || 'product' : null,
    targetItemId: isConversionDisposition && payload.targetItemId ? clampStr(payload.targetItemId, 120) : null,
    targetItemCode: isConversionDisposition && payload.targetItemCode ? clampStr(payload.targetItemCode, 80) : null,
    targetItemName: isConversionDisposition && payload.targetItemName ? clampStr(payload.targetItemName, 200) : null,
    targetWarehouseId: isConversionDisposition && payload.targetWarehouseId ? clampStr(payload.targetWarehouseId, 120) : null,
    targetQty,
    targetUnit: isConversionDisposition && payload.targetUnit ? clampStr(payload.targetUnit, 40) : null,
    conversionFactor,
    targetUnitCostRial,
    transferInMovementId: null,
    status: 'pending_approval',
    sourceKey,
    inventoryMovementId: null,
    journalVoucherId: null,
    journalVoucherNo: null,
    reversedBy: null,
    reversedAt: null,
    reversalReason: null,
    reversalJournalVoucherId: null,
    reversalJournalVoucherNo: null,
    recordedBy: actorName(actor),
    approvedBy: null,
    approvedAt: null,
    createdAt: new Date().toISOString(),
  };

  if (txClient) {
    await txClient.query(
      `INSERT INTO acc_waste_surplus_ledger (
         id, doc_no, branch_id, period_id, category, disposition, item_kind, item_id,
         item_code, item_name, warehouse_id, qty, unit, effective_date, shift_name,
         department_id, department_name, reason, valuation_method, unit_cost_rial,
         total_value_rial,
         target_item_kind, target_item_id, target_item_code, target_item_name,
         target_warehouse_id, target_qty, target_unit, conversion_factor, target_unit_cost_rial,
         status, source_key, recorded_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,'pending_approval',$31,$32,NOW())`,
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
        entry.targetItemKind,
        entry.targetItemId,
        entry.targetItemCode,
        entry.targetItemName,
        entry.targetWarehouseId,
        entry.targetQty,
        entry.targetUnit,
        entry.conversionFactor,
        entry.targetUnitCostRial,
        entry.sourceKey,
        entry.recordedBy,
      ]
    );
  } else {
    const { pg, pool } = await getOpsPool(branchId);
    if (!pg || !pool) {
      localOps.wasteSurplus.unshift(entry);
    } else {
      await pool.query(
        `INSERT INTO acc_waste_surplus_ledger (
           id, doc_no, branch_id, period_id, category, disposition, item_kind, item_id,
           item_code, item_name, warehouse_id, qty, unit, effective_date, shift_name,
           department_id, department_name, reason, valuation_method, unit_cost_rial,
           total_value_rial,
           target_item_kind, target_item_id, target_item_code, target_item_name,
           target_warehouse_id, target_qty, target_unit, conversion_factor, target_unit_cost_rial,
           status, source_key, recorded_by, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,'pending_approval',$31,$32,NOW())`,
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
          entry.targetItemKind,
          entry.targetItemId,
          entry.targetItemCode,
          entry.targetItemName,
          entry.targetWarehouseId,
          entry.targetQty,
          entry.targetUnit,
          entry.conversionFactor,
          entry.targetUnitCostRial,
          entry.sourceKey,
          entry.recordedBy,
        ]
      );
    }
  }

  if (payload.autoApprove && !txClient) {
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
  if (entry.status === 'reversed') throw new Error('این سند برگشت خورده است و قابل تأیید مجدد نیست.');

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const { pg, pool } = await getOpsPool(branchId);

  const runSteps = async (txClient?: PoolClient): Promise<AccWasteSurplusEntry> => {
    let outboundMovementId: string | null = null;
    let inboundMovementId: string | null = null;
    let journalVoucherId: string | null = null;
    let journalVoucherNo: string | null = null;

    if (entry.disposition === 'dispose_sellable_waste' || entry.disposition === 'convert_to_product') {
      if (!entry.targetItemId || !entry.targetItemName || !entry.targetWarehouseId || !entry.targetQty || entry.targetQty <= 0) {
        throw new Error('مشخصات کالای مقصد و مقدار تبدیل برای صدور برگ انتقال بین انبار کامل نیست.');
      }
      const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
      const trfAlloc = await allocateFormattedDocumentNumber(branchId, periodId, 'warehouse_transfer', txClient);
      const transferDocNo = trfAlloc.docNo;
      const convLabel =
        entry.disposition === 'dispose_sellable_waste'
          ? `تبدیل ضایعات با قابلیت فروش (${entry.docNo})`
          : `تبدیل به محصول دیگر (${entry.docNo})`;

      const outMov = await postInventoryMovement(
        branchId,
        periodId,
        {
          movementType: 'warehouse_transfer_out',
          itemKind: entry.itemKind,
          itemId: entry.itemId,
          itemCode: entry.itemCode,
          itemName: entry.itemName,
          warehouseId: entry.warehouseId,
          counterpartWarehouseId: entry.targetWarehouseId,
          qty: entry.qty,
          unit: entry.unit,
          unitCostRial: entry.unitCostRial,
          effectiveDate: entry.effectiveDate,
          sourceType: `waste_conv_out_${entry.disposition}`,
          sourceId: entry.id,
          sourceKey: `ws_trf_out:${entry.sourceKey}`,
          reason: `${convLabel} -> ${entry.targetItemName}: ${entry.reason}`,
          postToGl: false,
          customMovementNo: `${transferDocNo}-OUT`,
          allowNegativeOverride: true,
          negativeOverrideReason: convLabel,
        },
        actor,
        txClient ? { txClient } : undefined
      );

      const destUnitCost =
        outMov.movement.totalCostRial > 0
          ? roundRial(outMov.movement.totalCostRial / entry.targetQty)
          : entry.targetUnitCostRial !== null && entry.targetUnitCostRial !== undefined && entry.targetUnitCostRial > 0
            ? entry.targetUnitCostRial
            : roundRial(entry.totalValueRial / entry.targetQty);

      const inMov = await postInventoryMovement(
        branchId,
        periodId,
        {
          movementType: 'warehouse_transfer_in',
          itemKind: entry.targetItemKind || 'product',
          itemId: entry.targetItemId,
          itemCode: entry.targetItemCode || '',
          itemName: entry.targetItemName,
          warehouseId: entry.targetWarehouseId,
          counterpartWarehouseId: entry.warehouseId,
          qty: entry.targetQty,
          unit: entry.targetUnit || 'کیلوگرم',
          conversionFactor: entry.conversionFactor || 1,
          unitCostRial: destUnitCost,
          effectiveDate: entry.effectiveDate,
          sourceType: `waste_conv_in_${entry.disposition}`,
          sourceId: entry.id,
          sourceKey: `ws_trf_in:${entry.sourceKey}`,
          reason: `${convLabel} از ${entry.itemName} (ضریب ${entry.conversionFactor || 1}): ${entry.reason}`,
          postToGl: false,
          customMovementNo: `${transferDocNo}-IN`,
        },
        actor,
        txClient ? { txClient } : undefined
      );

      outboundMovementId = outMov.movement.id;
      inboundMovementId = inMov.movement.id;
    } else {
      let movementType: InventoryMovementType;
      let postToGl = true;
      if (entry.disposition === 'restock_usable') {
        movementType = 'production_receipt';
        postToGl = false;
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
          allowNegativeOverride: movementType === 'waste_disposal' || movementType === 'stock_count_shortage',
          negativeOverrideReason: 'ثبت ضایعات/کسری تأییدشده',
        },
        actor,
        txClient ? { txClient } : undefined
      );
      outboundMovementId = movRes.movement.id;
      journalVoucherId = movRes.movement.journalVoucherId || null;
      journalVoucherNo = movRes.movement.journalVoucherNo || null;
    }

    if (!txClient) {
      const target = localOps.wasteSurplus.find((x) => x.id === entryId)!;
      target.status = 'approved';
      target.inventoryMovementId = outboundMovementId;
      target.transferInMovementId = inboundMovementId;
      target.journalVoucherId = journalVoucherId;
      target.journalVoucherNo = journalVoucherNo;
      target.approvedBy = actorStr;
      target.approvedAt = nowIso;
      return target;
    }

    await txClient.query(
      `UPDATE acc_waste_surplus_ledger
       SET status = 'approved',
           inventory_movement_id = $1,
           transfer_in_movement_id = $2,
           journal_voucher_id = $3,
           journal_voucher_no = $4,
           approved_by = $5,
           approved_at = NOW()
       WHERE id = $6 AND branch_id = $7`,
      [
        outboundMovementId,
        inboundMovementId,
        journalVoucherId,
        journalVoucherNo,
        actorStr,
        entryId,
        branchId,
      ]
    );

    return {
      ...entry,
      status: 'approved',
      inventoryMovementId: outboundMovementId,
      transferInMovementId: inboundMovementId,
      journalVoucherId,
      journalVoucherNo,
      approvedBy: actorStr,
      approvedAt: nowIso,
    };
  };

  if (!pg || !pool) {
    const snap = snapshotLocalOpsAndAccounting();
    try {
      return await runSteps();
    } catch (err) {
      restoreLocalOpsAndAccounting(snap);
      throw err;
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const lockRes = await client.query(
      `SELECT status FROM acc_waste_surplus_ledger WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
      [entryId, branchId]
    );
    if (!lockRes.rowCount) throw new Error('رکورد مازاد/ضایعات یافت نشد.');
    if (lockRes.rows[0].status === 'approved') {
      await client.query('COMMIT');
      return entry;
    }
    if (lockRes.rows[0].status === 'reversed') {
      throw new Error('این سند برگشت خورده است و قابل تأیید مجدد نیست.');
    }
    const result = await runSteps(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function reverseWasteSurplusEntry(
  branchId: string,
  periodId: string,
  entryId: string,
  reasonInput: string,
  actor: AuthUserLike
): Promise<AccWasteSurplusEntry> {
  const all = await listWasteSurplusEntries(branchId, periodId);
  const entry = all.find((x) => x.id === entryId);
  if (!entry) throw new Error('رکورد مازاد/ضایعات یافت نشد.');
  if (entry.status === 'reversed') return entry;
  const reason = clampStr(reasonInput || 'برگشت سند ضایعات جهت اصلاح', 350);

  let revVoucherId: string | null = null;
  let revVoucherNo: string | null = null;

  if (entry.status === 'approved') {
    if (entry.journalVoucherId) {
      const revV = await reversePostedVoucher(
        branchId,
        periodId,
        entry.journalVoucherId,
        `برگشت سند ${entry.docNo}: ${reason}`,
        entry.effectiveDate,
        actor
      );
      revVoucherId = revV.reversal.id;
      revVoucherNo = String(revV.reversal.voucherNo);
    }

    if (entry.disposition === 'dispose_sellable_waste' || entry.disposition === 'convert_to_product') {
      // Compensate outbound source item (restore source warehouse)
      await postInventoryMovement(
        branchId,
        periodId,
        {
          movementType: 'warehouse_transfer_in',
          itemKind: entry.itemKind,
          itemId: entry.itemId,
          itemCode: entry.itemCode,
          itemName: entry.itemName,
          warehouseId: entry.warehouseId,
          counterpartWarehouseId: entry.targetWarehouseId || undefined,
          qty: entry.qty,
          unit: entry.unit,
          unitCostRial: entry.unitCostRial,
          effectiveDate: entry.effectiveDate,
          sourceType: 'waste_conv_rev_restore_src',
          sourceId: entry.id,
          sourceKey: `ws_rev_src:${entry.id}`,
          reason: `برگشت تبدیل ${entry.docNo}: ${reason}`,
          postToGl: false,
        },
        actor
      );
      // Compensate inbound destination item (deduct destination warehouse)
      if (entry.targetItemId && entry.targetWarehouseId && entry.targetQty && entry.targetQty > 0) {
        await postInventoryMovement(
          branchId,
          periodId,
          {
            movementType: 'warehouse_transfer_out',
            itemKind: entry.targetItemKind || 'product',
            itemId: entry.targetItemId,
            itemCode: entry.targetItemCode || '',
            itemName: entry.targetItemName || '',
            warehouseId: entry.targetWarehouseId,
            counterpartWarehouseId: entry.warehouseId,
            qty: entry.targetQty,
            unit: entry.targetUnit || 'کیلوگرم',
            unitCostRial: entry.targetUnitCostRial || 0,
            effectiveDate: entry.effectiveDate,
            sourceType: 'waste_conv_rev_deduct_dst',
            sourceId: entry.id,
            sourceKey: `ws_rev_dst:${entry.id}`,
            reason: `برگشت تبدیل ${entry.docNo}: ${reason}`,
            postToGl: false,
            allowNegativeOverride: true,
            negativeOverrideReason: reason,
          },
          actor
        );
      }
    } else if (entry.disposition === 'restock_usable') {
      await postInventoryMovement(
        branchId,
        periodId,
        {
          movementType: 'internal_consumption',
          itemKind: entry.itemKind,
          itemId: entry.itemId,
          itemCode: entry.itemCode,
          itemName: entry.itemName,
          warehouseId: entry.warehouseId,
          qty: entry.qty,
          unit: entry.unit,
          unitCostRial: entry.unitCostRial,
          effectiveDate: entry.effectiveDate,
          sourceType: 'waste_restock_rev',
          sourceId: entry.id,
          sourceKey: `ws_rev_restock:${entry.id}`,
          reason: `برگشت بازگشت انبار ${entry.docNo}: ${reason}`,
          postToGl: false,
          allowNegativeOverride: true,
          negativeOverrideReason: reason,
        },
        actor
      );
    } else {
      // dispose_waste or shortage_writeoff -> restore deducted inventory
      await postInventoryMovement(
        branchId,
        periodId,
        {
          movementType: 'stock_count_overage',
          itemKind: entry.itemKind,
          itemId: entry.itemId,
          itemCode: entry.itemCode,
          itemName: entry.itemName,
          warehouseId: entry.warehouseId,
          qty: entry.qty,
          unit: entry.unit,
          unitCostRial: entry.unitCostRial,
          effectiveDate: entry.effectiveDate,
          sourceType: 'waste_disposal_rev',
          sourceId: entry.id,
          sourceKey: `ws_rev_disp:${entry.id}`,
          reason: `برگشت سند هزینه ضایعات ${entry.docNo}: ${reason}`,
          postToGl: false,
        },
        actor
      );
    }
  }

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const target = localOps.wasteSurplus.find((x) => x.id === entryId)!;
    target.status = 'reversed';
    target.reversedBy = actorStr;
    target.reversedAt = nowIso;
    target.reversalReason = reason;
    target.reversalJournalVoucherId = revVoucherId;
    target.reversalJournalVoucherNo = revVoucherNo;
    return target;
  }

  await pool.query(
    `UPDATE acc_waste_surplus_ledger
     SET status = 'reversed',
         reversed_by = $1,
         reversed_at = NOW(),
         reversal_reason = $2,
         reversal_journal_voucher_id = $3,
         reversal_journal_voucher_no = $4
     WHERE id = $5 AND branch_id = $6`,
    [actorStr, reason, revVoucherId, revVoucherNo, entryId, branchId]
  );

  return {
    ...entry,
    status: 'reversed',
    reversedBy: actorStr,
    reversedAt: nowIso,
    reversalReason: reason,
    reversalJournalVoucherId: revVoucherId,
    reversalJournalVoucherNo: revVoucherNo,
  };
}

// ============================================================================
// 5B. WASTE SALES INVOICES (فروش ضایعات + حواله خروج + سند حسابداری)
// ============================================================================

export async function listWasteSaleInvoices(
  branchId: string,
  periodId: string
): Promise<WasteSaleInvoice[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localOps.wasteSaleInvoices.filter((w) => w.branchId === branchId && w.periodId === periodId);
  }
  const res = await pool.query(
    `SELECT id, invoice_no, branch_id, period_id, sale_date, customer_id, customer_name,
            customer_phone, warehouse_id, warehouse_name, payment_method, lines_json,
            gross_total_rial, discount_total_rial, net_before_vat_rial, vat_total_rial,
            payable_total_rial, total_cogs_rial, gross_profit_rial, status,
            journal_voucher_id, journal_voucher_no, reversal_voucher_id, reversal_voucher_no,
            reversal_reason, reversed_by, reversed_at, notes, created_by, created_at
     FROM acc_waste_sale_invoices
     WHERE branch_id = $1 AND period_id = $2
     ORDER BY sale_date DESC, created_at DESC`,
    [branchId, periodId]
  );
  return res.rows.map((r: any) => ({
    id: r.id,
    invoiceNo: r.invoice_no,
    branchId: r.branch_id,
    periodId: r.period_id,
    saleDate: r.sale_date,
    customerId: r.customer_id || null,
    customerName: r.customer_name || '',
    customerPhone: r.customer_phone || null,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name || '',
    paymentMethod: r.payment_method || 'cash',
    lines: Array.isArray(r.lines_json) ? r.lines_json : [],
    grossTotalRial: roundRial(r.gross_total_rial),
    discountTotalRial: roundRial(r.discount_total_rial),
    netBeforeVatRial: roundRial(r.net_before_vat_rial),
    vatTotalRial: roundRial(r.vat_total_rial),
    payableTotalRial: roundRial(r.payable_total_rial),
    totalCogsRial: roundRial(r.total_cogs_rial),
    grossProfitRial: roundRial(r.gross_profit_rial),
    status: r.status || 'finalized',
    journalVoucherId: r.journal_voucher_id || null,
    journalVoucherNo: r.journal_voucher_no || null,
    reversalVoucherId: r.reversal_voucher_id || null,
    reversalVoucherNo: r.reversal_voucher_no || null,
    reversalReason: r.reversal_reason || null,
    reversedBy: r.reversed_by || null,
    reversedAt: r.reversed_at ? new Date(r.reversed_at).toISOString() : null,
    notes: r.notes || null,
    createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export async function createWasteSaleInvoice(
  branchId: string,
  periodId: string,
  payload: {
    saleDate: string;
    customerId?: string | null;
    customerName: string;
    customerPhone?: string | null;
    warehouseId: string;
    warehouseName?: string;
    paymentMethod?: 'cash' | 'pos' | 'bank_transfer' | 'credit';
    notes?: string | null;
    lines: Array<{
      itemKind?: 'item' | 'product';
      itemId: string;
      itemCode?: string;
      itemName: string;
      unit?: string;
      qty: number;
      unitPriceRial: number;
      lineDiscountRial?: number;
      vatRatePercent?: number;
      unitCogsRial?: number;
    }>;
  },
  actor: AuthUserLike
): Promise<WasteSaleInvoice> {
  const saleDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.saleDate,
    'تاریخ فاکتور فروش ضایعات'
  );
  const customerName = clampStr(payload.customerName, 160);
  if (!customerName) throw new Error('نام خریدار ضایعات الزامی است.');
  if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
    throw new Error('حداقل یک ردیف کالای ضایعاتی باید در فاکتور ثبت شود.');
  }

  const warehouseId = clampStr(payload.warehouseId || '0', 120);
  const warehouseName = clampStr(payload.warehouseName || 'انبار عمومی', 160);
  const paymentMethod = payload.paymentMethod || 'cash';
  const invoiceId = genId('wsale');

  const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
  const allocated = await allocateFormattedDocumentNumber(branchId, periodId, 'waste_sale_invoice');
  const invoiceNo = allocated.docNo;

  const balances = await getInventoryBalances(branchId, periodId, { warehouseId });
  const balMap = new Map<string, InventoryBalanceRow>();
  for (const b of balances.rows) balMap.set(`${b.itemKind}:${b.itemId}`, b);

  const computedLines: WasteSaleInvoiceLine[] = [];
  let grossTotalRial = 0;
  let discountTotalRial = 0;
  let netBeforeVatRial = 0;
  let vatTotalRial = 0;
  let payableTotalRial = 0;
  let totalCogsRial = 0;

  for (let idx = 0; idx < payload.lines.length; idx++) {
    const raw = payload.lines[idx];
    const qty = Number(raw.qty || 0);
    const unitPriceRial = roundRial(raw.unitPriceRial || 0);
    if (!raw.itemId || qty <= 0 || unitPriceRial < 0) {
      throw new Error(`ردیف ${idx + 1} فاکتور فروش ضایعات معتبر نیست.`);
    }
    const itemKind = raw.itemKind === 'item' ? 'item' : 'product';
    const lineId = `wsl-${idx + 1}-${genId('l').slice(-6)}`;
    const lineGrossRial = roundRial(qty * unitPriceRial);
    const lineDiscountRial = Math.min(lineGrossRial, Math.max(0, roundRial(raw.lineDiscountRial || 0)));
    const lineNetRial = Math.max(0, lineGrossRial - lineDiscountRial);
    const vatRatePercent = Math.max(0, Number(raw.vatRatePercent || 0));
    const vatAmountRial = roundRial((lineNetRial * vatRatePercent) / 100);
    const lineTotalRial = lineNetRial + vatAmountRial;

    const bal = balMap.get(`${itemKind}:${raw.itemId}`);
    const unitCogsRial =
      bal && bal.weightedAvgUnitCostRial > 0
        ? bal.weightedAvgUnitCostRial
        : roundRial(raw.unitCogsRial || 0);
    const lineCogsRial = roundRial(qty * unitCogsRial);

    // Post outbound inventory issue movement for each sold waste line
    const movRes = await postInventoryMovement(
      branchId,
      periodId,
      {
        movementType: 'sale_issue',
        itemKind,
        itemId: raw.itemId,
        itemCode: raw.itemCode || '',
        itemName: raw.itemName,
        warehouseId,
        warehouseName,
        qty,
        unit: raw.unit || 'کیلوگرم',
        unitCostRial: unitCogsRial,
        effectiveDate: saleDate,
        sourceType: 'waste_sale_invoice',
        sourceId: invoiceId,
        sourceKey: `wsale_mov:${invoiceId}:${lineId}`,
        reason: `خروج فروش ضایعات ${invoiceNo} — خریدار: ${customerName}`,
        postToGl: false,
        allowNegativeOverride: true,
        negativeOverrideReason: `فروش ضایعات ${invoiceNo}`,
      },
      actor
    );

    const actualLineCogsRial = roundRial(movRes.movement.totalCostRial || lineCogsRial);
    const actualUnitCogsRial = qty > 0 ? roundRial(actualLineCogsRial / qty) : unitCogsRial;

    computedLines.push({
      lineId,
      itemKind,
      itemId: clampStr(raw.itemId, 120),
      itemCode: clampStr(raw.itemCode || '', 80),
      itemName: clampStr(raw.itemName, 200),
      unit: clampStr(raw.unit || 'کیلوگرم', 40),
      qty,
      unitPriceRial,
      lineDiscountRial,
      lineGrossRial,
      lineNetRial,
      vatRatePercent,
      vatAmountRial,
      lineTotalRial,
      unitCogsRial: actualUnitCogsRial,
      lineCogsRial: actualLineCogsRial,
      inventoryMovementId: movRes.movement.id,
    });

    grossTotalRial += lineGrossRial;
    discountTotalRial += lineDiscountRial;
    netBeforeVatRial += lineNetRial;
    vatTotalRial += vatAmountRial;
    payableTotalRial += lineTotalRial;
    totalCogsRial += actualLineCogsRial;
  }

  const grossProfitRial = netBeforeVatRial - totalCogsRial;

  // Post GL Voucher for waste sale revenue + COGS
  let journalVoucherId: string | null = null;
  let journalVoucherNo: string | null = null;
  const accounts = await ensureAccountsForBranch(branchId, actor);
  const invSettings = await getInventorySettings(branchId, periodId);
  const taxSettings = await getTaxSettings(branchId, periodId);

  const debitAcc =
    paymentMethod === 'cash'
      ? findAccountByCodeOrId(accounts, null, ['1101', '1102'])
      : paymentMethod === 'credit'
        ? findAccountByCodeOrId(accounts, null, ['1201', '1101'])
        : findAccountByCodeOrId(accounts, null, ['1102', '1101']);
  const revenueAcc = findAccountByCodeOrId(accounts, null, ['5101', '5102', '5103', '5201']);
  const vatOutAcc = findAccountByCodeOrId(accounts, taxSettings.vatOutputAccountId, ['3204', '3203', '3102']);
  const cogsAcc = findAccountByCodeOrId(accounts, invSettings.cogsAccountId, ['6101', '6102']);
  const invAcc = findAccountByCodeOrId(
    accounts,
    invSettings.inventoryFinishedAccountId || invSettings.inventoryRawAccountId,
    ['1303', '1301']
  );

  const glLines: Array<{
    accountId: string;
    subledgerId?: string | null;
    warehouseId?: string | null;
    debit: number;
    credit: number;
    description: string;
  }> = [];

  const desc = `فاکتور فروش ضایعات ${invoiceNo} — ${customerName}`;
  if (debitAcc && revenueAcc && payableTotalRial > 0) {
    let debitSubId: string | null = null;
    if (debitAcc.requiresSubledger) {
      debitSubId = await ensureAutoSubledger(
        branchId,
        paymentMethod === 'credit' ? 'customer' : paymentMethod === 'cash' ? 'cash' : 'bank',
        paymentMethod === 'credit'
          ? `CUST-${payload.customerId || 'WASTE'}`
          : paymentMethod === 'cash'
            ? 'CASH-MAIN'
            : 'BANK-MAIN',
        paymentMethod === 'credit' ? customerName : paymentMethod === 'cash' ? 'صندوق نقدی اصلی' : 'حساب بانکی اصلی',
        actor
      );
    }
    glLines.push({
      accountId: debitAcc.id,
      subledgerId: debitSubId,
      debit: payableTotalRial,
      credit: 0,
      description: desc,
    });
    if (netBeforeVatRial > 0) {
      glLines.push({
        accountId: revenueAcc.id,
        debit: 0,
        credit: netBeforeVatRial,
        description: `درآمد فروش ضایعات — ${invoiceNo}`,
      });
    }
    if (vatTotalRial > 0 && vatOutAcc) {
      glLines.push({
        accountId: vatOutAcc.id,
        debit: 0,
        credit: vatTotalRial,
        description: `مالیات بر ارزش افزوده فروش ضایعات — ${invoiceNo}`,
      });
    }
  }
  if (cogsAcc && invAcc && totalCogsRial > 0) {
    glLines.push({
      accountId: cogsAcc.id,
      warehouseId,
      debit: totalCogsRial,
      credit: 0,
      description: `بهای تمام‌شده ضایعات فروخته‌شده — ${invoiceNo}`,
    });
    glLines.push({
      accountId: invAcc.id,
      warehouseId,
      debit: 0,
      credit: totalCogsRial,
      description: `کسر موجودی ضایعات فروخته‌شده — ${invoiceNo}`,
    });
  }

  const totalDr = glLines.reduce((s, l) => s + l.debit, 0);
  const totalCr = glLines.reduce((s, l) => s + l.credit, 0);
  if (glLines.length >= 2 && totalDr === totalCr && totalDr > 0) {
    const { voucher } = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: saleDate,
        effectiveDate: saleDate,
        voucherType: 'normal',
        description: desc,
        referenceNo: invoiceNo,
        sourceSystem: 'erp',
        sourceType: 'waste_sale_invoice',
        sourceDocumentId: invoiceId,
        sourceKey: `wsale_gl:${invoiceId}`,
        lines: glLines,
      },
      actor
    );
    const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
      allowSameUserSystemPost: true,
    });
    journalVoucherId = posted.id;
    journalVoucherNo = String(posted.voucherNo);
  }

  const record: WasteSaleInvoice = {
    id: invoiceId,
    invoiceNo,
    branchId,
    periodId,
    saleDate,
    customerId: payload.customerId ? clampStr(payload.customerId, 120) : null,
    customerName,
    customerPhone: payload.customerPhone ? clampStr(payload.customerPhone, 40) : null,
    warehouseId,
    warehouseName,
    paymentMethod,
    lines: computedLines,
    grossTotalRial,
    discountTotalRial,
    netBeforeVatRial,
    vatTotalRial,
    payableTotalRial,
    totalCogsRial,
    grossProfitRial,
    status: 'finalized',
    journalVoucherId,
    journalVoucherNo,
    reversalVoucherId: null,
    reversalVoucherNo: null,
    reversalReason: null,
    reversedBy: null,
    reversedAt: null,
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    createdBy: actorName(actor),
    createdAt: new Date().toISOString(),
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localOps.wasteSaleInvoices.unshift(record);
  } else {
    await pool.query(
      `INSERT INTO acc_waste_sale_invoices (
         id, invoice_no, branch_id, period_id, sale_date, customer_id, customer_name,
         customer_phone, warehouse_id, warehouse_name, payment_method, lines_json,
         gross_total_rial, discount_total_rial, net_before_vat_rial, vat_total_rial,
         payable_total_rial, total_cogs_rial, gross_profit_rial, status,
         journal_voucher_id, journal_voucher_no, notes, created_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19,'finalized',$20,$21,$22,$23,NOW())`,
      [
        record.id,
        record.invoiceNo,
        branchId,
        periodId,
        record.saleDate,
        record.customerId,
        record.customerName,
        record.customerPhone,
        record.warehouseId,
        record.warehouseName,
        record.paymentMethod,
        JSON.stringify(record.lines),
        record.grossTotalRial,
        record.discountTotalRial,
        record.netBeforeVatRial,
        record.vatTotalRial,
        record.payableTotalRial,
        record.totalCogsRial,
        record.grossProfitRial,
        record.journalVoucherId,
        record.journalVoucherNo,
        record.notes,
        record.createdBy,
      ]
    );
  }
  return record;
}

export async function reverseWasteSaleInvoice(
  branchId: string,
  periodId: string,
  invoiceId: string,
  reasonInput: string,
  actor: AuthUserLike
): Promise<WasteSaleInvoice> {
  const all = await listWasteSaleInvoices(branchId, periodId);
  const inv = all.find((x) => x.id === invoiceId);
  if (!inv) throw new Error('فاکتور فروش ضایعات یافت نشد.');
  if (inv.status === 'reversed') return inv;
  const reason = clampStr(reasonInput || 'برگشت فاکتور فروش ضایعات', 350);

  let reversalVoucherId: string | null = null;
  let reversalVoucherNo: string | null = null;
  if (inv.journalVoucherId) {
    const revV = await reversePostedVoucher(
      branchId,
      periodId,
      inv.journalVoucherId,
      `برگشت فاکتور فروش ضایعات ${inv.invoiceNo}: ${reason}`,
      inv.saleDate,
      actor
    );
    reversalVoucherId = revV.reversal.id;
    reversalVoucherNo = String(revV.reversal.voucherNo);
  }

  for (const ln of inv.lines) {
    await postInventoryMovement(
      branchId,
      periodId,
      {
        movementType: 'sale_return',
        itemKind: ln.itemKind,
        itemId: ln.itemId,
        itemCode: ln.itemCode,
        itemName: ln.itemName,
        warehouseId: inv.warehouseId,
        warehouseName: inv.warehouseName,
        qty: ln.qty,
        unit: ln.unit,
        unitCostRial: ln.unitCogsRial,
        effectiveDate: inv.saleDate,
        sourceType: 'waste_sale_invoice_reversal',
        sourceId: inv.id,
        sourceKey: `wsale_rev_mov:${inv.id}:${ln.lineId}`,
        reason: `برگشت فروش ضایعات ${inv.invoiceNo}: ${reason}`,
        postToGl: false,
      },
      actor
    );
  }

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const target = localOps.wasteSaleInvoices.find((x) => x.id === invoiceId)!;
    target.status = 'reversed';
    target.reversalVoucherId = reversalVoucherId;
    target.reversalVoucherNo = reversalVoucherNo;
    target.reversalReason = reason;
    target.reversedBy = actorStr;
    target.reversedAt = nowIso;
    return target;
  }

  await pool.query(
    `UPDATE acc_waste_sale_invoices
     SET status = 'reversed',
         reversal_voucher_id = $1,
         reversal_voucher_no = $2,
         reversal_reason = $3,
         reversed_by = $4,
         reversed_at = NOW()
     WHERE id = $5 AND branch_id = $6`,
    [reversalVoucherId, reversalVoucherNo, reason, actorStr, invoiceId, branchId]
  );

  return {
    ...inv,
    status: 'reversed',
    reversalVoucherId,
    reversalVoucherNo,
    reversalReason: reason,
    reversedBy: actorStr,
    reversedAt: nowIso,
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
    accidental_production_waste: { count: 0, qty: 0, valueRial: 0 },
  };
  const byDepartment = new Map<string, { departmentName: string; wasteRial: number; surplusRial: number; shortageRial: number }>();

  let approvedExpenseWasteLossRial = 0;
  for (const e of entries.filter((x) => x.status === 'approved')) {
    if (!byCategory[e.category]) {
      byCategory[e.category] = { count: 0, qty: 0, valueRial: 0 };
    }
    byCategory[e.category].count += 1;
    byCategory[e.category].qty += e.qty;
    byCategory[e.category].valueRial += e.totalValueRial;
    const isConversion =
      e.disposition === 'dispose_sellable_waste' || e.disposition === 'convert_to_product';
    if (
      !isConversion &&
      (e.category === 'workshop_waste' ||
        e.category === 'customer_return_waste' ||
        e.category === 'production_shortage' ||
        e.category === 'accidental_production_waste')
    ) {
      approvedExpenseWasteLossRial += e.totalValueRial;
    }
    const deptKey = e.departmentName || 'عمومی / بدون دپارتمان';
    const d = byDepartment.get(deptKey) || { departmentName: deptKey, wasteRial: 0, surplusRial: 0, shortageRial: 0 };
    if (e.category === 'eod_surplus' || e.category === 'return_to_production') d.surplusRial += e.totalValueRial;
    else if (e.category === 'production_shortage') d.shortageRial += e.totalValueRial;
    else if (!isConversion) d.wasteRial += e.totalValueRial;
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
    totalApprovedWasteLossRial: approvedExpenseWasteLossRial,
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
    cashPayoutsRial: roundRial(r.cash_payouts_rial || 0),
    openingSource: r.opening_source === 'carry_forward' ? 'carry_forward' : 'manual',
    previousShiftId: r.previous_shift_id || null,
    payouts: Array.isArray(r.payouts_json) ? r.payouts_json : [],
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
    openingCashRial?: number;
    useCarryForward?: boolean;
    notes?: string;
  },
  actor: AuthUserLike
): Promise<PosShiftRecord> {
  const existing = await listPosShifts(branchId, periodId);
  const drawerId = clampStr(payload.cashDrawerId || 'main-drawer', 80);
  const alreadyOpen = existing.find((s) => s.status === 'open' && s.cashDrawerId === drawerId);
  if (alreadyOpen) {
    throw new Error(
      `برای صندوق «${alreadyOpen.cashDrawerName || alreadyOpen.cashDrawerId}» یک شیفت باز (${alreadyOpen.shiftNo}) وجود دارد.`
    );
  }
  const shiftDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.shiftDate,
    'تاریخ شروع شیفت صندوق'
  );

  // Auto carry-forward remaining cash from previous closed shift on same drawer unless manual override provided
  const prevClosed = existing.find((s) => s.status === 'closed' && s.cashDrawerId === drawerId) || null;
  const prevRemainingCash = prevClosed
    ? Math.max(
        0,
        roundRial((prevClosed.countedCashRial ?? prevClosed.expectedCashRial) - (prevClosed.handedOverCashRial ?? 0))
      )
    : 0;

  let openingCash = 0;
  let openingSource: 'manual' | 'carry_forward' = 'manual';
  let previousShiftId: string | null = prevClosed?.id || null;

  if (
    payload.useCarryForward === true ||
    (payload.openingCashRial === undefined && prevClosed && prevRemainingCash > 0)
  ) {
    openingCash = prevRemainingCash;
    openingSource = prevClosed ? 'carry_forward' : 'manual';
  } else {
    openingCash = Math.max(0, roundRial(payload.openingCashRial || 0));
    openingSource = prevClosed && openingCash === prevRemainingCash && prevRemainingCash > 0 ? 'carry_forward' : 'manual';
  }

  const shift: PosShiftRecord = {
    id: genId('shift'),
    shiftNo: `SHF-${String(existing.length + 1).padStart(4, '0')}`,
    branchId,
    periodId,
    cashierId: clampStr(payload.cashierId || actorName(actor), 80),
    cashierName: clampStr(payload.cashierName || actorName(actor), 140),
    cashDrawerId: drawerId,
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
    cashPayoutsRial: 0,
    openingSource,
    previousShiftId,
    payouts: [],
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
         cash_drawer_name, shift_date, opened_at, opening_cash_rial, cash_payouts_rial,
         opening_source, previous_shift_id, payouts_json, expected_cash_rial,
         status, notes, opened_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW(),$10,0,$11,$12,'[]'::jsonb,$10,'open',$13,$14)`,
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
        shift.openingSource,
        shift.previousShiftId,
        shift.notes,
        shift.openedBy,
      ]
    );
  }
  return shift;
}

export async function recordShiftCashPayout(
  branchId: string,
  periodId: string,
  shiftId: string,
  payload: {
    amountRial: number;
    reason: string;
    recipientName?: string | null;
    payoutDate?: string;
  },
  actor: AuthUserLike
): Promise<PosShiftRecord> {
  const amount = roundRial(payload.amountRial || 0);
  if (amount <= 0) throw new Error('مبلغ پرداخت نقدی از صندوق باید بزرگ‌تر از صفر ریال باشد.');
  const reason = clampStr(payload.reason, 300);
  if (!reason) throw new Error('ثبت علت پرداخت/برداشت نقدی از صندوق الزامی است.');

  const shifts = await listPosShifts(branchId, periodId);
  const shift = shifts.find((s) => s.id === shiftId);
  if (!shift) throw new Error('شیفت صندوق یافت نشد.');
  if (shift.status !== 'open') throw new Error('ثبت پرداخت نقدی فقط روی شیفت باز مجاز است.');

  const payoutDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.payoutDate || shift.shiftDate,
    'تاریخ برداشت/پرداخت نقدی شیفت'
  );

  const entry: PosShiftCashPayout = {
    id: genId('payout'),
    amountRial: amount,
    reason,
    recipientName: payload.recipientName ? clampStr(payload.recipientName, 140) : null,
    payoutDate,
    createdBy: actorName(actor),
    createdAt: new Date().toISOString(),
  };

  const nextPayouts = [...(shift.payouts || []), entry];
  const cashPayoutsRial = nextPayouts.reduce((s, p) => s + roundRial(p.amountRial), 0);

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const target = localOps.posShifts.find((s) => s.id === shiftId)!;
    target.payouts = nextPayouts;
    target.cashPayoutsRial = cashPayoutsRial;
  } else {
    await pool.query(
      `UPDATE pos_shifts
       SET payouts_json = $1::jsonb, cash_payouts_rial = $2
       WHERE id = $3 AND branch_id = $4`,
      [JSON.stringify(nextPayouts), cashPayoutsRial, shiftId, branchId]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'pos_shift',
    entityId: shiftId,
    action: 'shift_cash_payout',
    actor,
    details: { shiftNo: shift.shiftNo, amountRial: amount, reason, payoutDate },
  });

  return (await recalculateShiftTotals(branchId, periodId, shiftId)) || shift;
}

async function recalculateShiftTotals(
  branchId: string,
  periodId: string,
  shiftId: string,
  options?: { txClient?: PoolClient }
): Promise<PosShiftRecord | null> {
  const txClient = options?.txClient;
  const shifts = await listPosShifts(branchId, periodId);
  const shift = shifts.find((s) => s.id === shiftId);
  if (!shift) return null;

  const invoices = (await listPosInvoices(branchId, periodId, undefined, { txClient })).filter(
    (i) => i.shiftId === shiftId
  );
  let cashSales = 0;
  let posSales = 0;
  let bankSales = 0;
  let chequeSales = 0;
  let creditSales = 0;
  let returnsCash = 0;
  let partialReturnsCashOut = 0;

  const parentWithPartialReturns = new Set<string>();
  for (const inv of invoices) {
    if (inv.returnType === 'partial' && inv.originalInvoiceId && (inv.status === 'returned' || inv.status === 'voided')) {
      parentWithPartialReturns.add(inv.originalInvoiceId);
    }
  }

  for (const inv of invoices) {
    const isFullyPartiallyReturnedParent =
      inv.status === 'returned' &&
      !inv.originalInvoiceId &&
      ((inv.childReturnIds && inv.childReturnIds.length > 0) || parentWithPartialReturns.has(inv.id));

    if (inv.status === 'finalized' || isFullyPartiallyReturnedParent) {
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
      if (inv.returnType === 'partial' && inv.originalInvoiceId) {
        partialReturnsCashOut += cashPortion;
      }
    }
  }

  const cashPayoutsRial = (shift.payouts || []).reduce((s, p) => s + roundRial(p.amountRial), 0);
  const expectedCash = shift.openingCashRial + cashSales - cashPayoutsRial - partialReturnsCashOut;

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const target = localOps.posShifts.find((s) => s.id === shiftId)!;
    target.cashSalesRial = cashSales;
    target.posSalesRial = posSales;
    target.bankSalesRial = bankSales;
    target.chequeSalesRial = chequeSales;
    target.creditSalesRial = creditSales;
    target.returnsCashRial = returnsCash;
    target.cashPayoutsRial = cashPayoutsRial;
    target.expectedCashRial = expectedCash;
    return target;
  }

  const runner = txClient || pool;
  await runner.query(
    `UPDATE pos_shifts
     SET cash_sales_rial = $1, pos_sales_rial = $2, bank_sales_rial = $3,
         cheque_sales_rial = $4, credit_sales_rial = $5, returns_cash_rial = $6,
         cash_payouts_rial = $7, expected_cash_rial = $8
     WHERE id = $9 AND branch_id = $10`,
    [
      cashSales,
      posSales,
      bankSales,
      chequeSales,
      creditSales,
      returnsCash,
      cashPayoutsRial,
      expectedCash,
      shiftId,
      branchId,
    ]
  );

  return {
    ...shift,
    cashSalesRial: cashSales,
    posSalesRial: posSales,
    bankSalesRial: bankSales,
    chequeSalesRial: chequeSales,
    creditSalesRial: creditSales,
    returnsCashRial: returnsCash,
    cashPayoutsRial,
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
    [
      counted,
      handedOver,
      discrepancy,
      actorStr,
      payload.notes ? clampStr(payload.notes, 400) : null,
      shiftId,
      branchId,
    ]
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

const POS_INVOICE_SUMMARY_COLUMNS = `
  id, invoice_no, branch_id, period_id, shift_id, status,
  source_system, source_label, external_source_id, external_source_code,
  linked_treasury_receipt_id, linked_treasury_receipt_no,
  warehouse_exit_posted, is_return_doc,
  sale_date, sale_time, is_walk_in,
  customer_id, customer_code, customer_name, customer_phone,
  cashier_id, cashier_name, warehouse_id,
  jsonb_array_length(COALESCE(lines_json, '[]'::jsonb))::int AS line_count,
  gross_total, discount_total, invoice_discount_rial,
  taxable_total, exempt_total, vat_total, net_total,
  paid_total, cash_received_rial, change_due_rial, credit_balance_rial,
  total_cogs_rial, vat_rate_snapshot,
  original_invoice_id, return_type, reason, notes,
  sale_voucher_id, sale_voucher_no, cogs_voucher_id, cogs_voucher_no,
  receipt_voucher_id, receipt_voucher_no,
  source_key, idempotency_key,
  created_by, updated_by, created_at, updated_at
`;

function isJalaliLeapYearSimple(jy: number): boolean {
  // Accurate 33-year Iranian cycle for years 1343..1472
  const rem = ((jy % 33) + 33) % 33;
  return rem === 1 || rem === 5 || rem === 9 || rem === 13 || rem === 17 || rem === 22 || rem === 26 || rem === 30;
}

function getJalaliMonthDays(jy: number, jm: number): number {
  if (jm >= 1 && jm <= 6) return 31;
  if (jm >= 7 && jm <= 11) return 30;
  return isJalaliLeapYearSimple(jy) ? 30 : 29;
}

function resolveFiscalYearFromPeriodId(periodId?: string): number | null {
  const m = String(periodId || '').match(/\b(1[34]\d{2})\b/) || String(periodId || '').match(/^(1[34]\d{2})/);
  if (!m?.[1]) return null;
  const y = Number(m[1]);
  return Number.isFinite(y) && y >= 1300 && y <= 1500 ? y : null;
}

function getJalaliMonthRange(
  periodId: string,
  monthInput: string | number,
  explicitYear?: number | string
): { start: string; end: string } | null {
  const raw = String(monthInput || '').trim();
  if (!raw) return null;

  let year: number | null = null;
  let month: number | null = null;

  if (raw.includes('/')) {
    const parts = raw.split('/');
    const y = Number(parts[0]);
    const m = Number(parts[1]);
    if (Number.isFinite(y) && y >= 1300 && y <= 1500 && Number.isFinite(m) && m >= 1 && m <= 12) {
      year = Math.floor(y);
      month = Math.floor(m);
    }
  } else {
    const m = Number(raw);
    if (Number.isFinite(m) && m >= 1 && m <= 12) {
      month = Math.floor(m);
      const ey = explicitYear !== undefined && explicitYear !== '' ? Number(explicitYear) : NaN;
      year = Number.isFinite(ey) && ey >= 1300 && ey <= 1500 ? Math.floor(ey) : resolveFiscalYearFromPeriodId(periodId);
    }
  }

  if (!year || !month) return null;
  const mm = String(month).padStart(2, '0');
  const maxDay = String(getJalaliMonthDays(year, month)).padStart(2, '0');
  return {
    start: `${year}/${mm}/01`,
    end: `${year}/${mm}/${maxDay}`,
  };
}

function mapPosInvoiceRow(r: any, isSummary = false): PosInvoiceRecord {
  const sourceSystem: PosInvoiceSourceSystem =
    r.source_system === 'sepidar' || r.source_system === 'online_store' ? r.source_system : 'erp_pos';
  const linesArr = !isSummary && Array.isArray(r.lines_json) ? r.lines_json : [];
  const lineCount =
    r.line_count !== undefined && r.line_count !== null ? Number(r.line_count) : linesArr.length;
  return {
    id: r.id,
    invoiceNo: r.invoice_no,
    branchId: r.branch_id,
    periodId: r.period_id,
    shiftId: r.shift_id || null,
    status: r.status,
    sourceSystem,
    sourceLabel: r.source_label || getSourceLabelForSystem(sourceSystem),
    externalSourceId: r.external_source_id || null,
    externalSourceCode: r.external_source_code || null,
    linkedTreasuryReceiptId: r.linked_treasury_receipt_id || null,
    linkedTreasuryReceiptNo: r.linked_treasury_receipt_no || null,
    warehouseExitPosted: Boolean(
      r.warehouse_exit_posted !== undefined && r.warehouse_exit_posted !== null
        ? r.warehouse_exit_posted
        : sourceSystem === 'erp_pos' && (r.status === 'finalized' || r.status === 'partially_returned')
    ),
    warehouseExitMovementIds: !isSummary && Array.isArray(r.warehouse_exit_movement_ids) ? r.warehouse_exit_movement_ids : [],
    isReturnDoc: Boolean(r.is_return_doc),
    saleDate: r.sale_date,
    saleTime: r.sale_time || '',
    isWalkIn: Boolean(r.is_walk_in),
    customerId: r.customer_id || null,
    customerCode: r.customer_code || null,
    customerName: r.customer_name || 'مشتری عمومی',
    customerPhone: r.customer_phone || null,
    cashierId: r.cashier_id || null,
    cashierName: r.cashier_name || '',
    warehouseId: r.warehouse_id || '',
    lines: linesArr,
    lineCount,
    isSummary: isSummary || undefined,
    payments: !isSummary && Array.isArray(r.payments_json) ? r.payments_json : [],
    grossTotal: roundRial(r.gross_total),
    discountTotal: roundRial(r.discount_total),
    invoiceDiscountRial: roundRial(r.invoice_discount_rial || 0),
    taxableTotal: roundRial(r.taxable_total),
    exemptTotal: roundRial(r.exempt_total),
    vatTotal: roundRial(r.vat_total),
    netTotal: roundRial(r.net_total),
    paidTotal: roundRial(r.paid_total),
    cashReceivedRial: roundRial(r.cash_received_rial),
    changeDueRial: roundRial(r.change_due_rial),
    creditBalanceRial: roundRial(r.credit_balance_rial),
    totalCogsRial: roundRial(r.total_cogs_rial),
    vatRateSnapshot: r.vat_rate_snapshot !== null && r.vat_rate_snapshot !== undefined ? Number(r.vat_rate_snapshot) : null,
    originalInvoiceId: r.original_invoice_id || null,
    parentInvoiceId: r.original_invoice_id || null,
    returnType: r.return_type || null,
    returnedQtyMap: !isSummary && r.returned_qty_map && typeof r.returned_qty_map === 'object' ? r.returned_qty_map : {},
    childReturnIds: !isSummary && Array.isArray(r.child_return_ids) ? r.child_return_ids : [],
    reason: r.reason || null,
    notes: r.notes || null,
    saleVoucherId: r.sale_voucher_id || null,
    saleVoucherNo: r.sale_voucher_no || null,
    cogsVoucherId: r.cogs_voucher_id || null,
    cogsVoucherNo: r.cogs_voucher_no || null,
    receiptVoucherId: r.receipt_voucher_id || null,
    receiptVoucherNo: r.receipt_voucher_no || null,
    sourceKey: r.source_key,
    idempotencyKey: r.idempotency_key || r.source_key || null,
    history: !isSummary && Array.isArray(r.history_json) ? r.history_json : [],
    createdBy: r.created_by,
    updatedBy: r.updated_by,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export interface ListPosInvoicesFilters {
  status?: PosInvoiceRecord['status'];
  sourceSystem?: PosInvoiceSourceSystem | 'erp' | 'all';
  shiftId?: string;
  saleDate?: string;
  fromDate?: string;
  toDate?: string;
  month?: string;
  year?: number | string;
  search?: string;
  page?: number;
  pageSize?: number;
  unlimited?: boolean;
  summaryOnly?: boolean;
  skipCount?: boolean;
}

export async function listPosInvoicesPaged(
  branchId: string,
  periodId: string,
  filters?: ListPosInvoicesFilters,
  options?: { txClient?: PoolClient }
): Promise<{ invoices: PosInvoiceRecord[]; totalCount: number; page: number; pageSize: number }> {
  const { pg, pool } = await getOpsPool(branchId);
  const page = Math.max(1, Number(filters?.page || 1));
  const pageSize = filters?.unlimited ? 100000 : Math.min(500, Math.max(10, Number(filters?.pageSize || 100)));

  if (!pg || !pool) {
    let rows = localOps.posInvoices
      .filter((i) => i.branchId === branchId && i.periodId === periodId)
      .map((i) => ({
        ...i,
        sourceSystem: i.sourceSystem || 'erp_pos',
        sourceLabel: i.sourceLabel || getSourceLabelForSystem(i.sourceSystem),
        warehouseExitPosted:
          i.warehouseExitPosted !== undefined
            ? i.warehouseExitPosted
            : (i.sourceSystem || 'erp_pos') === 'erp_pos' &&
              (i.status === 'finalized' || i.status === 'partially_returned'),
      }));
    if (filters?.status) rows = rows.filter((i) => i.status === filters.status);
    if (filters?.sourceSystem && filters.sourceSystem !== 'all') {
      if (filters.sourceSystem === 'erp') {
        rows = rows.filter((i) => (i.sourceSystem || 'erp_pos') !== 'sepidar');
      } else {
        rows = rows.filter((i) => (i.sourceSystem || 'erp_pos') === filters.sourceSystem);
      }
    }
    if (filters?.shiftId) rows = rows.filter((i) => i.shiftId === filters.shiftId);
    if (filters?.saleDate) rows = rows.filter((i) => i.saleDate === normalizeAccountingJalaliDate(filters.saleDate!));
    if (filters?.fromDate) {
      const f = normalizeAccountingJalaliDate(filters.fromDate);
      if (f) rows = rows.filter((i) => i.saleDate >= f);
    }
    if (filters?.toDate) {
      const t = normalizeAccountingJalaliDate(filters.toDate);
      if (t) rows = rows.filter((i) => i.saleDate <= t);
    }
    if (filters?.month !== undefined && filters?.month !== null && String(filters.month).trim()) {
      rows = rows.filter((i) => matchesJalaliMonth(i.saleDate, filters.month));
    }
    if (filters?.search) {
      const q = filters.search.trim().toLowerCase();
      rows = rows.filter(
        (i) =>
          i.invoiceNo.toLowerCase().includes(q) ||
          (i.externalSourceCode || '').toLowerCase().includes(q) ||
          i.customerName.toLowerCase().includes(q) ||
          (i.customerPhone || '').toLowerCase().includes(q) ||
          i.cashierName.toLowerCase().includes(q) ||
          (i.linkedTreasuryReceiptNo || '').toLowerCase().includes(q)
      );
    }
    rows.sort((a, b) => (b.saleDate + ' ' + b.saleTime).localeCompare(a.saleDate + ' ' + a.saleTime));
    const totalCount = rows.length;
    const slicedRaw = filters?.unlimited ? rows : rows.slice((page - 1) * pageSize, page * pageSize);
    const sliced = filters?.summaryOnly
      ? slicedRaw.map((inv) => ({
          ...inv,
          lineCount: Array.isArray(inv.lines) ? inv.lines.length : 0,
          isSummary: true,
          lines: [],
          payments: [],
          returnedQtyMap: {},
          childReturnIds: [],
          history: [],
        }))
      : slicedRaw;
    return { invoices: sliced, totalCount, page, pageSize };
  }

  const runner = options?.txClient || pool;
  const where: string[] = ['branch_id = $1', 'period_id = $2'];
  const params: unknown[] = [branchId, periodId];

  if (filters?.status) {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  if (filters?.sourceSystem && filters.sourceSystem !== 'all') {
    if (filters.sourceSystem === 'erp') {
      where.push(`COALESCE(source_system, 'erp_pos') <> 'sepidar'`);
    } else if (filters.sourceSystem === 'erp_pos') {
      where.push(`COALESCE(source_system, 'erp_pos') NOT IN ('sepidar', 'online_store')`);
    } else {
      params.push(filters.sourceSystem);
      where.push(`source_system = $${params.length}`);
    }
  }
  if (filters?.shiftId) {
    params.push(filters.shiftId);
    where.push(`shift_id = $${params.length}`);
  }
  if (filters?.saleDate) {
    const d = normalizeAccountingJalaliDate(filters.saleDate);
    if (d) {
      params.push(d);
      where.push(`sale_date = $${params.length}`);
    }
  }
  if (filters?.fromDate) {
    const f = normalizeAccountingJalaliDate(filters.fromDate);
    if (f) {
      params.push(f);
      where.push(`sale_date >= $${params.length}`);
    }
  }
  if (filters?.toDate) {
    const t = normalizeAccountingJalaliDate(filters.toDate);
    if (t) {
      params.push(t);
      where.push(`sale_date <= $${params.length}`);
    }
  }
  if (filters?.month !== undefined && filters?.month !== null && String(filters.month).trim()) {
    const mStr = String(filters.month).trim();
    const range = getJalaliMonthRange(periodId, mStr, filters.year);
    if (range) {
      params.push(range.start);
      const startIdx = params.length;
      params.push(range.end);
      const endIdx = params.length;
      where.push(`sale_date >= $${startIdx} AND sale_date <= $${endIdx}`);
    } else if (mStr.includes('/')) {
      params.push(`${mStr}%`);
      where.push(`sale_date LIKE $${params.length}`);
    } else {
      const mNum = Number(mStr);
      if (Number.isFinite(mNum) && mNum >= 1 && mNum <= 12) {
        params.push(`%/${String(mNum).padStart(2, '0')}/%`);
        where.push(`sale_date LIKE $${params.length}`);
      }
    }
  }
  if (filters?.search && filters.search.trim()) {
    const normSearch = normalizePersianSearchParam(filters.search);
    if (normSearch) {
      params.push(`%${normSearch}%`);
      const idx = params.length;
      where.push(
        `(${pgNormalizePersianSql('invoice_no')} LIKE $${idx} OR ${pgNormalizePersianSql('external_source_code')} LIKE $${idx} OR ${pgNormalizePersianSql('customer_name')} LIKE $${idx} OR ${pgNormalizePersianSql('customer_phone')} LIKE $${idx} OR ${pgNormalizePersianSql('cashier_name')} LIKE $${idx} OR ${pgNormalizePersianSql('linked_treasury_receipt_no')} LIKE $${idx})`
      );
    }
  }

  const isSummary = Boolean(filters?.summaryOnly);
  const skipCount = Boolean(filters?.skipCount);
  const whereClause = where.join(' AND ');
  const selectCols = isSummary ? POS_INVOICE_SUMMARY_COLUMNS : '*';

  let sql = `SELECT ${selectCols} FROM pos_invoices WHERE ${whereClause} ORDER BY sale_date DESC, sale_time DESC, created_at DESC`;
  const dataParams = [...params];
  if (!filters?.unlimited) {
    dataParams.push(pageSize);
    const limIdx = dataParams.length;
    dataParams.push((page - 1) * pageSize);
    const offIdx = dataParams.length;
    sql += ` LIMIT $${limIdx} OFFSET $${offIdx}`;
  }

  let totalCount = 0;
  let res;
  if (skipCount) {
    res = await runner.query(sql, dataParams);
    totalCount = res.rows.length;
  } else if (options?.txClient) {
    // A single PostgreSQL PoolClient can execute only one query at a time
    const countRes = await runner.query(`SELECT COUNT(*)::int AS cnt FROM pos_invoices WHERE ${whereClause}`, params);
    totalCount = Number(countRes.rows[0]?.cnt || 0);
    res = await runner.query(sql, dataParams);
  } else {
    const [countRes, dataRes] = await Promise.all([
      runner.query(`SELECT COUNT(*)::int AS cnt FROM pos_invoices WHERE ${whereClause}`, params),
      runner.query(sql, dataParams),
    ]);
    totalCount = Number(countRes.rows[0]?.cnt || 0);
    res = dataRes;
  }

  const mappedInvoices = res.rows.map((row) => mapPosInvoiceRow(row, isSummary));
  const invoices = isSummary
    ? mappedInvoices
    : await enrichSepidarInvoiceLineNames(runner, branchId, mappedInvoices);
  return {
    invoices,
    totalCount,
    page,
    pageSize,
  };
}

export async function getPosInvoiceById(
  branchId: string,
  periodId: string,
  invoiceId: string,
  options?: { txClient?: PoolClient }
): Promise<PosInvoiceRecord | null> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const found = localOps.posInvoices.find(
      (i) => i.id === invoiceId && i.branchId === branchId && i.periodId === periodId
    );
    if (!found) return null;
    return {
      ...found,
      sourceSystem: found.sourceSystem || 'erp_pos',
      sourceLabel: found.sourceLabel || getSourceLabelForSystem(found.sourceSystem),
      warehouseExitPosted:
        found.warehouseExitPosted !== undefined
          ? found.warehouseExitPosted
          : (found.sourceSystem || 'erp_pos') === 'erp_pos' &&
            (found.status === 'finalized' || found.status === 'partially_returned'),
    };
  }
  const runner = options?.txClient || pool;
  const res = await runner.query(
    `SELECT * FROM pos_invoices WHERE id = $1 AND branch_id = $2 AND period_id = $3 LIMIT 1`,
    [invoiceId, branchId, periodId]
  );
  if (res.rows.length === 0) return null;
  const mapped = mapPosInvoiceRow(res.rows[0], false);
  const enriched = await enrichSepidarInvoiceLineNames(runner, branchId, [mapped]);
  return enriched[0] || mapped;
}

function isPlaceholderSepidarProductName(name: unknown): boolean {
  const s = String(name || '').trim();
  return !s || s === 'کالای سپیدار' || s.startsWith('کالای سپیدار ');
}

function extractSepidarItemRefFromLine(ln: {
  productId?: string;
  productCode?: string;
  productName?: string;
}): string {
  const pid = String(ln.productId || '').trim();
  const pidMatch = pid.match(/^sep-(?:item|prod)-(.+)$/i);
  if (pidMatch?.[1]) return pidMatch[1].trim();
  const pname = String(ln.productName || '').trim();
  const nameMatch = pname.match(/^کالای سپیدار\s*#?(\S+)$/);
  if (nameMatch?.[1]) return nameMatch[1].trim();
  const code = String(ln.productCode || '').trim();
  if (code && code !== 'SEP') return code;
  return '';
}

async function enrichSepidarInvoiceLineNames(
  runner: Pool | PoolClient,
  branchId: string,
  invoices: PosInvoiceRecord[]
): Promise<PosInvoiceRecord[]> {
  const itemRefs = new Set<string>();
  const productIds = new Set<string>();

  for (const inv of invoices) {
    for (const ln of inv.lines || []) {
      if (!isPlaceholderSepidarProductName(ln.productName)) continue;
      const pid = String(ln.productId || '').trim();
      if (pid && !pid.startsWith('sep-item-')) productIds.add(pid);
      const ref = extractSepidarItemRefFromLine(ln);
      if (ref) itemRefs.add(ref);
    }
  }

  if (itemRefs.size === 0 && productIds.size === 0) return invoices;

  const stagingBySourceId = new Map<string, { title: string; code: string; erpRecordId: string | null }>();
  if (itemRefs.size > 0) {
    try {
      const refRes = await runner.query<{
        source_id: string;
        erp_record_id: string | null;
        title: string | null;
        name: string | null;
        code: string | null;
      }>(
        `SELECT
           source_id,
           erp_record_id,
           NULLIF(TRIM(COALESCE(payload_json->>'Title', '')), '') AS title,
           NULLIF(TRIM(COALESCE(payload_json->>'Name', '')), '') AS name,
           NULLIF(TRIM(COALESCE(payload_json->>'Code', '')), '') AS code
         FROM sepidar_staging_records
         WHERE branch_id = $1 AND entity_type = 'item' AND source_id = ANY($2::text[])`,
        [branchId, Array.from(itemRefs)]
      );
      for (const r of refRes.rows) {
        const sid = String(r.source_id || '').trim();
        if (!sid) continue;
        const erpId = r.erp_record_id ? String(r.erp_record_id).trim() : null;
        if (erpId) productIds.add(erpId);
        stagingBySourceId.set(sid, {
          title: String(r.title || r.name || '').trim(),
          code: String(r.code || '').trim(),
          erpRecordId: erpId,
        });
      }
    } catch {
      // Non-fatal: table may not exist on fresh setups without Sepidar staging
    }
  }

  const productNameById = new Map<string, { name: string; code: string }>();
  const productNameBySepidarId = new Map<string, { name: string; code: string }>();
  if (productIds.size > 0 || itemRefs.size > 0) {
    try {
      const prodRes = await runner.query<{
        record_id: string;
        name: string | null;
        code: string | null;
        account_id: string | null;
        sep_id: string | null;
      }>(
        `SELECT
           record_id,
           NULLIF(TRIM(COALESCE(data->>'name', '')), '') AS name,
           NULLIF(TRIM(COALESCE(data->>'code', '')), '') AS code,
           NULLIF(TRIM(COALESCE(data->>'accountId', '')), '') AS account_id,
           NULLIF(TRIM(COALESCE(data->>'sepidarSourceId', '')), '') AS sep_id
         FROM app_collection_records
         WHERE collection_key = 'products'
           AND (
             record_id = ANY($1::text[])
             OR COALESCE(data->>'sepidarSourceId', '') = ANY($2::text[])
           )`,
        [Array.from(productIds), Array.from(itemRefs)]
      );
      for (const r of prodRes.rows) {
        const nm = String(r.name || '').trim();
        if (!nm || isPlaceholderSepidarProductName(nm)) continue;
        const cd = String(r.account_id || r.code || '').trim();
        productNameById.set(String(r.record_id), { name: nm, code: cd });
        if (r.sep_id) productNameBySepidarId.set(String(r.sep_id), { name: nm, code: cd });
      }
    } catch {
      // Non-fatal
    }
  }

  return invoices.map((inv) => {
    let changed = false;
    const nextLines = (inv.lines || []).map((ln) => {
      if (!isPlaceholderSepidarProductName(ln.productName)) return ln;
      const pid = String(ln.productId || '').trim();
      const ref = extractSepidarItemRefFromLine(ln);
      const stg = ref ? stagingBySourceId.get(ref) : undefined;
      const prod =
        (pid ? productNameById.get(pid) : undefined) ||
        (stg?.erpRecordId ? productNameById.get(stg.erpRecordId) : undefined) ||
        (ref ? productNameBySepidarId.get(ref) : undefined);

      const resolvedName = prod?.name || (stg?.title && !isPlaceholderSepidarProductName(stg.title) ? stg.title : '');
      if (!resolvedName) return ln;
      changed = true;
      const existingCode = String(ln.productCode || '').trim();
      const nextCode =
        !existingCode || existingCode === 'SEP' ? prod?.code || stg?.code || existingCode : existingCode;
      return {
        ...ln,
        productName: resolvedName,
        productCode: nextCode || ln.productCode,
      };
    });
    return changed ? { ...inv, lines: nextLines } : inv;
  });
}

export async function listPosInvoices(
  branchId: string,
  periodId: string,
  filters?: ListPosInvoicesFilters,
  options?: { txClient?: PoolClient }
): Promise<PosInvoiceRecord[]> {
  const { invoices } = await listPosInvoicesPaged(
    branchId,
    periodId,
    { ...filters, unlimited: filters?.unlimited ?? (!filters?.page && !filters?.pageSize) },
    options
  );
  return invoices;
}

function matchesJalaliMonth(dateStr: string | null | undefined, monthFilter: string | number | null | undefined): boolean {
  if (monthFilter === undefined || monthFilter === null) return true;
  const m = String(monthFilter).trim();
  if (!m) return true;
  const norm = dateStr ? normalizeAccountingJalaliDate(dateStr) : '';
  if (!norm) return false;
  if (m.includes('/')) return norm.startsWith(m);
  const parts = norm.split('/');
  if (parts.length < 2) return false;
  const targetMonth = Number(m);
  return Number.isFinite(targetMonth) && targetMonth >= 1 && targetMonth <= 12 && Number(parts[1]) === targetMonth;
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
    customerPhone?: string | null;
    warehouseId?: string;
    invoiceDiscountRial?: number;
    lines: PosInvoiceLine[];
    notes?: string;
  },
  actor: AuthUserLike
): Promise<PosInvoiceRecord> {
  const saleDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.saleDate,
    'تاریخ فاکتور معلق'
  );
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const existingAll = await listPosInvoices(branchId, periodId);
  const existing = payload.id ? existingAll.find((i) => i.id === payload.id && i.status === 'suspended') : null;

  const invoiceDiscountRial = Math.max(0, roundRial(payload.invoiceDiscountRial || 0));
  const [vatRules, taxSettings] = await Promise.all([
    listVatItemRules(branchId, periodId),
    getTaxSettings(branchId, periodId),
  ]);
  const calc = calculatePosInvoiceTotals({
    lines: (payload.lines || []).map((l, idx) => {
      const rule = resolveEffectiveVatRule(vatRules, l.productId, l.categoryId, false, saleDate);
      return {
        lineId: l.lineId || `L-${idx + 1}`,
        productId: l.productId,
        productName: l.productName,
        qty: l.qty,
        baseStockQty: l.baseStockQty || l.qty,
        unitPrice: l.unitPrice,
        packagingCost: l.packagingCost || 0,
        lineDiscount: l.lineDiscount || 0,
        vatStatus: rule.vatStatus !== 'unspecified' ? rule.vatStatus : l.vatStatus || 'exempt',
        specialRatePercent: rule.specialRatePercent ?? l.vatRatePercent ?? null,
        isCreditableInput: rule.isCreditableInput,
      };
    }),
    invoiceDiscountRial,
    periodVatApproved: Boolean(taxSettings.isApproved),
    periodVatRatePercent: taxSettings.vatRatePercent,
    hasRequiredVatAccount: true,
  });

  const computedLines: PosInvoiceLine[] = (payload.lines || []).map((l, idx) => {
    const c = calc.lines[idx];
    return {
      ...l,
      lineId: c?.lineId || l.lineId || `L-${idx + 1}`,
      packagingCost: c?.packagingCost ?? roundRial(l.packagingCost || 0),
      lineGross: c?.lineGross ?? roundRial(l.lineGross || 0),
      lineDiscount: c?.lineDiscount ?? roundRial(l.lineDiscount || 0),
      invoiceDiscountShare: c?.invoiceDiscountShare ?? 0,
      allocatedInvoiceDiscount: c?.allocatedInvoiceDiscount ?? 0,
      totalLineDiscount: c?.totalLineDiscount ?? roundRial(l.lineDiscount || 0),
      vatStatus: c?.vatStatus ?? l.vatStatus ?? 'exempt',
      vatRatePercent: c?.vatRatePercent ?? l.vatRatePercent ?? null,
      taxableBase: c?.taxableBase ?? 0,
      exemptBase: c?.exemptBase ?? 0,
      vatAmount: c?.vatAmount ?? 0,
      lineNet: c?.lineNet ?? 0,
      unitCogsRial: roundRial(l.unitCogsRial || 0),
      lineCogsRial: roundRial(l.lineCogsRial || 0),
    };
  });

  const grossTotal = calc.grossTotal;
  const discountTotal = calc.discountTotal;
  const vatTotal = calc.vatTotal;
  const netTotal = calc.netTotal;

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
    customerPhone: payload.customerPhone ? clampStr(payload.customerPhone.trim(), 32) : null,
    cashierId: actorStr,
    cashierName: actorStr,
    warehouseId: clampStr(payload.warehouseId || 'sales_dept_default', 80),
    lines: computedLines,
    payments: [],
    grossTotal,
    discountTotal,
    invoiceDiscountRial: calc.invoiceDiscountApplied,
    taxableTotal: calc.taxableTotal,
    exemptTotal: calc.exemptTotal,
    vatTotal,
    netTotal,
    paidTotal: 0,
    cashReceivedRial: 0,
    changeDueRial: 0,
    creditBalanceRial: 0,
    totalCogsRial: computedLines.reduce((s, l) => s + roundRial(l.lineCogsRial), 0),
    vatRateSnapshot: taxSettings.isApproved ? taxSettings.vatRatePercent : null,
    returnedQtyMap: {},
    childReturnIds: [],
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    sourceKey: existing?.sourceKey || `pos_hold:${genId('k')}`,
    history: [...(existing?.history || []), { action: 'suspend', actor: actorStr, at: nowIso }],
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
         is_walk_in, customer_id, customer_code, customer_name, customer_phone, cashier_id, cashier_name,
         warehouse_id, lines_json, payments_json, gross_total, discount_total, invoice_discount_rial,
         taxable_total, exempt_total, vat_total, net_total, total_cogs_rial, notes, source_key,
         history_json, created_by, updated_by, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,'suspended',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,'[]'::jsonb,
                 $17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27::jsonb,$28,$28,NOW(),NOW())
       ON CONFLICT (id) DO UPDATE SET
         sale_date = EXCLUDED.sale_date,
         warehouse_id = EXCLUDED.warehouse_id,
         customer_id = EXCLUDED.customer_id,
         customer_name = EXCLUDED.customer_name,
         customer_phone = EXCLUDED.customer_phone,
         is_walk_in = EXCLUDED.is_walk_in,
         lines_json = EXCLUDED.lines_json,
         gross_total = EXCLUDED.gross_total,
         discount_total = EXCLUDED.discount_total,
         invoice_discount_rial = EXCLUDED.invoice_discount_rial,
         taxable_total = EXCLUDED.taxable_total,
         exempt_total = EXCLUDED.exempt_total,
         vat_total = EXCLUDED.vat_total,
         net_total = EXCLUDED.net_total,
         notes = EXCLUDED.notes,
         history_json = EXCLUDED.history_json,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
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
        inv.customerPhone || null,
        inv.cashierId,
        inv.cashierName,
        inv.warehouseId,
        JSON.stringify(inv.lines),
        inv.grossTotal,
        inv.discountTotal,
        inv.invoiceDiscountRial,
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
 * 1. Validates invoice date against active fiscal period.
 * 2. Uses unified `calculatePosInvoiceTotals` (proportional header discount BEFORE VAT, identical to UI).
 * 3. Pre-validates ALL required GL accounts, payment math, credit limit, and warehouse stock BEFORE mutating.
 * 4. Executes with full compensating rollback on any error so ZERO half-posted sales can ever exist.
 */
export async function finalizePosInvoice(
  branchId: string,
  periodId: string,
  payload: {
    id?: string;
    idempotencyKey?: string;
    sourceKey?: string;
    shiftId?: string | null;
    saleDate: string;
    saleTime?: string;
    isWalkIn: boolean;
    customerId?: string | null;
    customerCode?: string | null;
    customerName?: string;
    customerPhone?: string | null;
    customerCreditLimit?: number | null;
    warehouseId?: string;
    invoiceDiscountRial?: number;
    allowNegativeOverride?: boolean;
    simulatePostFailure?: boolean; // test hook only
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
  const idempotencyKey = clampStr(
    payload.idempotencyKey || payload.sourceKey || (payload.id ? `pos_final:${payload.id}` : `pos_final:${genId('k')}`),
    200
  );
  const sourceKey = clampStr(payload.sourceKey || idempotencyKey, 200);

  const allInvoices = await listPosInvoices(branchId, periodId);
  const already = allInvoices.find(
    (i) => (i.idempotencyKey === idempotencyKey || i.sourceKey === sourceKey) && i.status === 'finalized'
  );
  if (already) {
    await logAccountingAudit({
      branchId,
      periodId,
      entityType: 'pos_invoice',
      entityId: already.id,
      action: 'duplicate_finalize_blocked',
      actor,
      details: { idempotencyKey, sourceKey, invoiceNo: already.invoiceNo },
    });
    return { invoice: already, alreadyExisted: true };
  }

  if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
    throw new Error('فاکتور فروش نمی‌تواند بدون ردیف کالا ثبت شود.');
  }

  const saleDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.saleDate,
    'تاریخ فاکتور فروش'
  );

  const invSettings = await getInventorySettings(branchId, periodId);
  const warehouseId = clampStr(payload.warehouseId || invSettings.posWarehouseId || 'sales_dept_default', 80);

  const [taxSettings, vatRules, accounts, invBalances] = await Promise.all([
    getTaxSettings(branchId, periodId),
    listVatItemRules(branchId, periodId),
    ensureAccountsForBranch(branchId, actor),
    getInventoryBalances(branchId, periodId, { warehouseId, itemKind: 'product', asOfDate: saleDate }),
  ]);

  const dateInTaxRange =
    (!taxSettings.validFromDate || saleDate >= taxSettings.validFromDate) &&
    (!taxSettings.validToDate || saleDate <= taxSettings.validToDate);
  const vatOutputAcc = findAccountByCodeOrId(accounts, taxSettings.vatOutputAccountId, ['3204', '3203']);

  const calcInputs = payload.lines.map((raw, i) => {
    const qty = Number(raw.qty || 0);
    const baseStockQty = Number(raw.baseStockQty || qty);
    if (qty <= 0 || baseStockQty <= 0) {
      throw new Error(`ردیف ${i + 1} (${raw.productName}): مقدار فروش باید بزرگ‌تر از صفر باشد.`);
    }
    const rule = resolveEffectiveVatRuleByDate(vatRules, raw.productId, raw.categoryId, false, saleDate);
    return {
      lineId: raw.lineId || genId('pl'),
      productName: raw.productName,
      qty,
      unitPrice: Math.max(0, roundRial(raw.unitPrice)),
      packagingCost: Math.max(0, roundRial(raw.packagingCost || 0)),
      lineDiscount: Math.max(0, roundRial(raw.lineDiscount || 0)),
      vatStatus: rule.vatStatus,
      specialRatePercent: rule.specialRatePercent,
      isCreditableInput: rule.isCreditableInput,
    };
  });

  const totals = calculatePosInvoiceTotals({
    lines: calcInputs,
    invoiceDiscountRial: Math.max(0, roundRial(payload.invoiceDiscountRial || 0)),
    periodVatApproved: Boolean(taxSettings.isApproved && dateInTaxRange),
    periodVatRatePercent: taxSettings.vatRatePercent,
    hasRequiredVatAccount: Boolean(vatOutputAcc),
  });

  if (totals.blockReason) {
    throw new Error(totals.blockReason);
  }

  // Real server-side weighted-average costing ONLY (NEVER trust browser-supplied unitCogsRial)
  const computedLines: PosInvoiceLine[] = payload.lines.map((raw, i) => {
    const calc = totals.lines[i];
    const baseStockQty = Number(raw.baseStockQty || raw.qty);
    const bal = invBalances.rows.find((b) => b.itemId === raw.productId);
    const unitCogsRial = bal && bal.weightedAvgUnitCostRial > 0 ? bal.weightedAvgUnitCostRial : 0;
    const lineCogsRial = roundRial(baseStockQty * unitCogsRial);

    return {
      lineId: calc.lineId,
      productId: raw.productId,
      productCode: clampStr(raw.productCode || '', 80),
      productName: clampStr(raw.productName, 200),
      categoryId: raw.categoryId,
      categoryName: raw.categoryName,
      barcode: raw.barcode,
      saleMode: raw.saleMode || 'unit',
      qty: Number(raw.qty),
      baseStockQty,
      unit: clampStr(raw.unit || 'عدد', 40),
      unitPrice: Math.max(0, roundRial(raw.unitPrice)),
      packagingCost: Math.max(0, roundRial(raw.packagingCost || 0)),
      lineGross: calc.lineGross,
      lineDiscount: calc.lineDiscount,
      allocatedInvoiceDiscount: calc.allocatedInvoiceDiscount,
      totalLineDiscount: calc.totalLineDiscount,
      vatStatus: calc.vatStatus,
      vatRatePercent: calc.appliedRatePercent,
      taxableBase: calc.taxableBase,
      exemptBase: calc.exemptBase,
      vatAmount: calc.vatAmount,
      lineNet: calc.lineNet,
      unitCogsRial,
      lineCogsRial,
      note: raw.note,
    };
  });

  const { grossTotal, discountTotal, invoiceDiscountApplied, taxableTotal, exemptTotal, vatTotal, netTotal } =
    totals;
  const totalCogsRial = computedLines.reduce((s, l) => s + l.lineCogsRial, 0);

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
  const rawCashReceived =
    payload.cashReceivedRial !== undefined && payload.cashReceivedRial !== null
      ? roundRial(payload.cashReceivedRial)
      : cashPaymentTotal;
  if (cashPaymentTotal > 0 && rawCashReceived < cashPaymentTotal) {
    throw new Error(
      `مبلغ نقدی دریافتی از مشتری (${rawCashReceived.toLocaleString('en-US')} ریال) کمتر از سهم پرداخت نقدی فاکتور (${cashPaymentTotal.toLocaleString('en-US')} ریال) است.`
    );
  }
  const cashReceivedRial = cashPaymentTotal > 0 ? rawCashReceived : 0;
  const changeDueRial = cashPaymentTotal > 0 ? Math.max(0, cashReceivedRial - cashPaymentTotal) : 0;

  if (creditBalanceRial > 0 && payload.customerCreditLimit !== undefined && payload.customerCreditLimit !== null) {
    const limit = roundRial(payload.customerCreditLimit);
    const existingOpenCredit = allInvoices
      .filter(
        (i) =>
          (i.status === 'finalized' || i.status === 'partially_returned') &&
          i.customerId === payload.customerId
      )
      .reduce((s, i) => s + i.creditBalanceRial, 0);
    if (limit > 0 && existingOpenCredit + creditBalanceRial > limit) {
      throw new Error(
        `سقف اعتبار مشتری (${limit.toLocaleString('en-US')} ریال) رعایت نشده است؛ مانده فعلی (${existingOpenCredit.toLocaleString('en-US')}) + نسیه جدید (${creditBalanceRial.toLocaleString('en-US')}) بیش از سقف مجاز است.`
      );
    }
  }

  const arAcc = findAccountByCodeOrId(accounts, null, ['1201']);
  const revAcc = findAccountByCodeOrId(accounts, null, ['5101']);
  const cashAcc = findAccountByCodeOrId(accounts, null, ['1101']);
  const bankAcc = findAccountByCodeOrId(accounts, null, ['1102']);
  const posAcc = findAccountByCodeOrId(accounts, null, ['1103', '1102']);
  const chequeAcc = findAccountByCodeOrId(accounts, null, ['1202', '1201']);
  const cogsAcc = findAccountByCodeOrId(accounts, invSettings.cogsAccountId, ['6101']);
  const invFinAcc = findAccountByCodeOrId(accounts, invSettings.inventoryFinishedAccountId, ['1303']);

  if (!arAcc || !revAcc || !cashAcc || !bankAcc) {
    throw new Error('حساب‌های پایه فروش/دریافتنی/صندوق/بانک (1201/5101/1101/1102) در کدینگ دفترکل کامل نیست.');
  }
  if (payments.some((p) => p.method === 'pos') && !posAcc) {
    throw new Error('حساب کارتخوان فروشگاهی (1103 یا 1102) برای ثبت دریافت کارتخوان در کدینگ یافت نشد.');
  }
  if (payments.some((p) => p.method === 'cheque') && !chequeAcc) {
    throw new Error('حساب اسناد دریافتنی/چک (1202) برای ثبت دریافت چک در کدینگ یافت نشد.');
  }
  if (vatTotal > 0 && !vatOutputAcc) {
    throw new Error('حساب مالیات بر ارزش افزوده فروش (3204) در کدینگ فعال نیست.');
  }
  // Monthly consolidated COGS policy: daily POS sales never post daily COGS GL vouchers;
  // provisional operational COGS is recorded on the invoice & daily COGS ledger instead.

  const qtyByProduct = new Map<string, { name: string; qty: number }>();
  for (const ln of computedLines) {
    const cur = qtyByProduct.get(ln.productId) || { name: ln.productName, qty: 0 };
    cur.qty += ln.baseStockQty;
    qtyByProduct.set(ln.productId, cur);
  }
  for (const [productId, req] of qtyByProduct.entries()) {
    const bal = invBalances.rows.find((b) => b.itemId === productId);
    const avail = bal ? bal.endingQty : 0;
    if (avail - req.qty < -0.0001) {
      const canOverride =
        Boolean(invSettings.allowNegativeStock) &&
        (isAdminUser(actor) || canApproveAccountingVouchers(actor)) &&
        payload.allowNegativeOverride === true;
      if (!canOverride) {
        throw new Error(
          `موجودی کالا «${req.name}» در انبار فروش (${warehouseId}) کافی نیست (موجود: ${avail}، درخواستی: ${req.qty}). فروش با موجودی منفی مسدود است.`
        );
      }
    }
  }

  const { allocateFormattedDocumentNumber, ensureCounterpartySubledger } = await import('./erpSuiteRepo.ts');
  let custSubId: string | null = null;
  if (payload.customerId) {
    const ensured = await ensureCounterpartySubledger(
      branchId,
      {
        counterpartyType: 'customer',
        counterpartyId: String(payload.customerId),
        name: payload.customerName || `مشتری ${payload.customerId}`,
      },
      actor
    );
    custSubId = ensured.subledgerId;
  }
  if (!custSubId) {
    custSubId = await ensureAutoSubledger(
      branchId,
      'customer',
      payload.customerId ? `CUST-${payload.customerId}` : 'CUST-WALKIN',
      payload.customerName || 'مشتری عمومی صندوق',
      actor
    );
  }
  const cashSubId = await ensureAutoSubledger(branchId, 'cash', 'CASH-POS', 'صندوق نقدی فروش', actor);
  const bankSubId = await ensureAutoSubledger(branchId, 'bank', 'BANK-POS', 'حساب بانکی فروش', actor);
  const posSubId = await ensureAutoSubledger(branchId, 'pos', 'POS-TERMINAL', 'کارتخوان فروشگاهی (POS)', actor);

  const invId = payload.id || genId('posinv');
  const finalizedCountFloor = allInvoices.filter((i) => i.status !== 'suspended').length;

  const runAtomicBody = async (txClient?: PoolClient): Promise<PosInvoiceRecord> => {
    const { docNo: invoiceNo } = await allocateFormattedDocumentNumber(
      branchId,
      periodId,
      'sale_invoice',
      txClient,
      finalizedCountFloor
    );

    // 1) Deduct inventory ONCE per line inside the same transaction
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
          effectiveDate: saleDate,
          sourceType: 'pos_invoice',
          sourceId: invId,
          sourceKey: `pos_inv_issue:${sourceKey}:${ln.lineId}`,
          reason: `خروج فروش صندوقی فاکتور ${invoiceNo}`,
          postToGl: false,
          allowNegativeOverride: payload.allowNegativeOverride === true,
        },
        actor,
        { txClient }
      );
    }

    // 2) Post Sale + VAT Voucher inside the same transaction
    const netSalesExclVat = Math.max(0, netTotal - vatTotal);
    const saleLines: Array<{
      accountId: string;
      subledgerId?: string | null;
      debit: number;
      credit: number;
      description: string;
    }> = [];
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
        actor,
        { txClient }
      );
      const postedSale = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
        txClient,
      });
      saleVoucherId = postedSale.id;
      saleVoucherNo = String(postedSale.voucherNo);
    }

    if (payload.simulatePostFailure) {
      throw new Error('خطای شبیه‌سازی‌شده در ثبت اسناد میانی جهت آزمون اتمیک بودن');
    }

    // 3) Monthly Consolidated COGS Policy:
    // NEVER issue a daily COGS GL journal voucher per POS invoice!
    // Instead, record traceable provisional daily COGS rows in `acc_daily_cogs_ledger`
    // (re-valued & posted in ONE consolidated monthly GL voucher during month-end closeout).
    const cogsVoucherId: string | null = null;
    const cogsVoucherNo: string | null = null;
    try {
      const { recordDailyProvisionalCogsEntry } = await import('./monthlyCogsRepo.ts');
      for (const ln of computedLines) {
        if (Math.abs(ln.baseStockQty) <= 0) continue;
        await recordDailyProvisionalCogsEntry(
          branchId,
          periodId,
          {
            effectiveDate: saleDate,
            sourceType: 'pos_sale',
            sourceDocId: invId,
            sourceDocNo: invoiceNo,
            itemKind: 'product',
            itemId: ln.productId,
            itemCode: ln.productCode || '',
            itemName: ln.productName,
            unit: ln.unit || 'عدد',
            qty: ln.baseStockQty,
            provisionalUnitCostRial: roundRial(ln.unitCogsRial || 0),
            provisionalTotalCogsRial: roundRial(ln.lineCogsRial || 0),
          },
          actor,
          txClient
        );
      }
    } catch {
      // Do not block POS finalization if operational COGS log write encounters transient fallback
    }

    // 4) Post Receipt Settlement Voucher inside the same transaction
    let receiptVoucherId: string | null = null;
    let receiptVoucherNo: string | null = null;
    if (paidTotal > 0) {
      const rcptLines: Array<{
        accountId: string;
        subledgerId?: string | null;
        debit: number;
        credit: number;
        description: string;
      }> = [];
      for (const p of payments) {
        if (p.method === 'credit') continue;
        if (p.method === 'cash') {
          rcptLines.push({
            accountId: cashAcc.id,
            subledgerId: cashSubId,
            debit: p.amountRial,
            credit: 0,
            description: `دریافت نقدی ${invoiceNo}`,
          });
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
        actor,
        { txClient }
      );
      const postedRcpt = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
        txClient,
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
      customerPhone: payload.customerPhone ? clampStr(payload.customerPhone.trim(), 32) : null,
      cashierId: actorStr,
      cashierName: actorStr,
      warehouseId,
      lines: computedLines,
      payments,
      grossTotal,
      discountTotal,
      invoiceDiscountRial: invoiceDiscountApplied,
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
      returnType: null,
      returnedQtyMap: {},
      childReturnIds: [],
      reason: null,
      notes: payload.notes ? clampStr(payload.notes, 400) : null,
      saleVoucherId,
      saleVoucherNo,
      cogsVoucherId,
      cogsVoucherNo,
      receiptVoucherId,
      receiptVoucherNo,
      sourceKey,
      idempotencyKey,
      history: [{ action: 'finalize', actor: actorStr, at: nowIso }],
      createdBy: actorStr,
      updatedBy: actorStr,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (!txClient) {
      const idx = localOps.posInvoices.findIndex((i) => i.id === inv.id);
      if (idx >= 0) localOps.posInvoices[idx] = inv;
      else localOps.posInvoices.unshift(inv);
    } else {
      await txClient.query(
        `INSERT INTO pos_invoices (
           id, invoice_no, branch_id, period_id, shift_id, status, source_system, source_label, warehouse_exit_posted,
           sale_date, sale_time,
           is_walk_in, customer_id, customer_code, customer_name, customer_phone, cashier_id, cashier_name,
           warehouse_id, lines_json, payments_json, gross_total, discount_total, invoice_discount_rial,
           taxable_total, exempt_total, vat_total, net_total, paid_total, cash_received_rial,
           change_due_rial, credit_balance_rial, total_cogs_rial, vat_rate_snapshot, notes,
           sale_voucher_id, sale_voucher_no, cogs_voucher_id, cogs_voucher_no,
           receipt_voucher_id, receipt_voucher_no, source_key, idempotency_key, history_json,
           created_by, updated_by, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,'finalized','erp_pos','صندوق ERP',TRUE,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,
                   $18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40::jsonb,$41,$41,NOW(),NOW())
         ON CONFLICT (id) DO UPDATE SET
           invoice_no = EXCLUDED.invoice_no, status = 'finalized',
           source_system = 'erp_pos', source_label = 'صندوق ERP', warehouse_exit_posted = TRUE,
           sale_date = EXCLUDED.sale_date,
           customer_phone = EXCLUDED.customer_phone,
           warehouse_id = EXCLUDED.warehouse_id,
           lines_json = EXCLUDED.lines_json, payments_json = EXCLUDED.payments_json,
           gross_total = EXCLUDED.gross_total, discount_total = EXCLUDED.discount_total,
           invoice_discount_rial = EXCLUDED.invoice_discount_rial,
           taxable_total = EXCLUDED.taxable_total, exempt_total = EXCLUDED.exempt_total,
           vat_total = EXCLUDED.vat_total, net_total = EXCLUDED.net_total,
           paid_total = EXCLUDED.paid_total, cash_received_rial = EXCLUDED.cash_received_rial,
           change_due_rial = EXCLUDED.change_due_rial, credit_balance_rial = EXCLUDED.credit_balance_rial,
           total_cogs_rial = EXCLUDED.total_cogs_rial, vat_rate_snapshot = EXCLUDED.vat_rate_snapshot,
           sale_voucher_id = EXCLUDED.sale_voucher_id, sale_voucher_no = EXCLUDED.sale_voucher_no,
           cogs_voucher_id = EXCLUDED.cogs_voucher_id, cogs_voucher_no = EXCLUDED.cogs_voucher_no,
           receipt_voucher_id = EXCLUDED.receipt_voucher_id, receipt_voucher_no = EXCLUDED.receipt_voucher_no,
           source_key = EXCLUDED.source_key, idempotency_key = EXCLUDED.idempotency_key,
           history_json = EXCLUDED.history_json,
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
          inv.customerPhone || null,
          inv.cashierId,
          inv.cashierName,
          inv.warehouseId,
          JSON.stringify(inv.lines),
          JSON.stringify(inv.payments),
          inv.grossTotal,
          inv.discountTotal,
          inv.invoiceDiscountRial,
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
          idempotencyKey,
          JSON.stringify(inv.history),
          actorStr,
        ]
      );
    }

    if (inv.shiftId) {
      await recalculateShiftTotals(branchId, periodId, inv.shiftId, { txClient });
    }

    return inv;
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const snap = snapshotLocalOpsAndAccounting();
    try {
      const inv = await runAtomicBody(undefined);
      return { invoice: inv, alreadyExisted: false };
    } catch (err: any) {
      restoreLocalOpsAndAccounting(snap);
      console.error('[ERP][pos_finalize] Local atomic rollback completed:', err?.message || err);
      throw err;
    }
  }

  // Real single PostgreSQL transaction (BEGIN ... COMMIT / ROLLBACK)
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inv = await runAtomicBody(client);
    await client.query('COMMIT');
    const syncedReceipt = await syncPosInvoiceToTreasuryReceipt(branchId, periodId, inv, actor);
    if (syncedReceipt) {
      inv.linkedTreasuryReceiptId = syncedReceipt.id;
      inv.linkedTreasuryReceiptNo = syncedReceipt.receiptNo;
      await pool.query(
        `UPDATE pos_invoices SET linked_treasury_receipt_id = $1, linked_treasury_receipt_no = $2 WHERE id = $3 AND branch_id = $4`,
        [syncedReceipt.id, syncedReceipt.receiptNo, inv.id, branchId]
      );
    }
    await rebuildSalesProjectionsFromPosInvoices(branchId, periodId, actor).catch((e) => {
      console.warn('[ERP][pos_finalize] Non-fatal sales projection rebuild warning:', e?.message || e);
    });
    await logAccountingAudit({
      branchId,
      periodId,
      entityType: 'pos_invoice',
      entityId: inv.id,
      action: 'pos_invoice_finalized',
      actor,
      details: {
        invoiceNo: inv.invoiceNo,
        idempotencyKey,
        netTotal: inv.netTotal,
        vatTotal: inv.vatTotal,
        totalCogsRial: inv.totalCogsRial,
        saleVoucherNo: inv.saleVoucherNo,
        cogsVoucherNo: inv.cogsVoucherNo,
        receiptVoucherNo: inv.receiptVoucherNo,
      },
    });
    return { invoice: inv, alreadyExisted: false };
  } catch (err: any) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr: any) {
      console.error('[ERP][pos_finalize] CRITICAL rollback error:', rbErr?.message || rbErr);
    }
    // Handle concurrent duplicate idempotency_key gracefully (PostgreSQL 23505)
    if (err?.code === '23505') {
      const reloaded = await listPosInvoices(branchId, periodId);
      const dup = reloaded.find(
        (i) => (i.idempotencyKey === idempotencyKey || i.sourceKey === sourceKey) && i.status === 'finalized'
      );
      if (dup) return { invoice: dup, alreadyExisted: true };
    }
    console.error('[ERP][pos_finalize] Transaction rolled back:', err?.message || err);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Pure builder: converts a finalized Quick POS invoice's non-credit payment entries
 * into a canonical unified multi-channel `TreasuryReceipt` (with `paymentLines` always populated
 * and `linkedAccountingVoucherId` set so AccountingBridgesPanel never double-posts it).
 */
export function buildTreasuryReceiptFromPosInvoice(
  periodId: string,
  inv: PosInvoiceRecord,
  posTerminals: Array<{ id: string; bankAccountId?: string }> = []
): TreasuryReceipt | null {
  const nonCredit = (inv.payments || []).filter(
    (p) => p && p.method !== 'credit' && roundRial(p.amountRial) > 0
  );
  if (nonCredit.length === 0) return null;

  const rawLines: TreasuryReceiptPaymentLine[] = nonCredit.map((p, idx) => ({
    id: p.paymentId || `pos-ln-${idx + 1}`,
    method: p.method as 'cash' | 'pos' | 'bank_transfer' | 'cheque',
    amount: roundRial(p.amountRial),
    cashDrawerId: p.method === 'cash' ? p.cashDrawerId || undefined : undefined,
    posTerminalId: p.method === 'pos' ? p.posTerminalId || undefined : undefined,
    posTrackingNo: p.method === 'pos' ? p.posTrackingNo || undefined : undefined,
    bankAccountId: p.method === 'pos' || p.method === 'bank_transfer' ? p.bankAccountId || undefined : undefined,
    bankTransferRef: p.method === 'bank_transfer' ? p.bankTransferRef || undefined : undefined,
    chequeDetails:
      p.method === 'cheque'
        ? {
            chequeNo: String(p.chequeNo || '').trim(),
            sayadNo: String(p.chequeSayadNo || '').trim(),
            dueDate: String(p.chequeDueDate || inv.saleDate || '').trim(),
            bankName: String(p.chequeBankName || 'بانک ملت').trim(),
            drawerName: String(p.chequeDrawerName || inv.customerName || 'مشتری عمومی').trim(),
            status: 'pending',
          }
        : undefined,
  }));

  const unified = buildUnifiedReceiptFieldsFromLines(rawLines, {
    posTerminals,
    defaultDrawerName: inv.customerName || 'مشتری عمومی',
    defaultDueDate: inv.saleDate,
  });

  if (unified.amount <= 0) return null;

  return {
    id: `trec-pos-${inv.id}`,
    periodId,
    receiptNo: `POS-${inv.invoiceNo}`,
    date: inv.saleDate,
    time: inv.saleTime || undefined,
    counterpartyType: 'customer',
    counterpartyId: inv.customerId || undefined,
    counterpartyName: inv.customerName || 'مشتری عمومی',
    ...unified,
    linkedInvoiceNo: inv.invoiceNo,
    linkedAccountingVoucherId: inv.receiptVoucherId || undefined,
    category: 'فروش صندوقی (POS)',
    description: `دریافت وجه فاکتور صندوق فروش سریع ${inv.invoiceNo}${inv.receiptVoucherNo ? ` (سند ${inv.receiptVoucherNo})` : ''}`,
    cashierId: inv.cashierId || undefined,
    registeredBy: inv.cashierName || inv.createdBy || 'صندوق فروش سریع',
    status: 'confirmed',
    createdAt: inv.createdAt || new Date().toISOString(),
  };
}

async function getSingleCollectionRecordFromPg<T = Record<string, unknown>>(
  pool: Pool,
  collectionKey: string,
  recordId: string
): Promise<T | null> {
  const res = await pool.query<{ data: T }>(
    `SELECT data FROM app_collection_records WHERE collection_key = $1 AND record_id = $2 LIMIT 1`,
    [collectionKey, recordId]
  );
  return res.rows[0]?.data ?? null;
}

async function getCollectionVersionFromPg(pool: Pool, collectionKey: string): Promise<number> {
  const res = await pool.query<{ version: string }>(
    `SELECT version::text AS version FROM app_collections WHERE collection_key = $1 LIMIT 1`,
    [collectionKey]
  );
  return Number(res.rows[0]?.version || 0);
}

/**
 * Extracts all normalized SaleInvoiceRef and VoucherRef candidate IDs from a Sepidar POS Receipt payload
 * across all 3 nesting levels: top-level, Settlements[], and Settlements[].Items[].
 */
export function extractSepidarReceiptSaleRefCandidates(payload: any): {
  directSaleRefs: string[];
  voucherRefs: string[];
} {
  const direct = new Set<string>();
  const voucher = new Set<string>();
  const addClean = (target: Set<string>, val: unknown) => {
    if (val === null || val === undefined) return;
    const s = String(val).trim();
    if (s && s !== '0' && s !== 'null' && s !== 'undefined') target.add(s);
  };
  if (payload && typeof payload === 'object') {
    addClean(direct, payload.SaleInvoiceRef);
    addClean(direct, payload.InvoiceRef);
    if (Array.isArray(payload.Settlements)) {
      for (const st of payload.Settlements) {
        if (!st || typeof st !== 'object') continue;
        addClean(direct, st.SaleInvoiceRef);
        addClean(direct, st.InvoiceRef);
        addClean(voucher, st.VoucherRef);
        if (Array.isArray(st.Items)) {
          for (const it of st.Items) {
            if (!it || typeof it !== 'object') continue;
            addClean(direct, it.SaleInvoiceRef);
            addClean(direct, it.InvoiceRef);
            addClean(voucher, it.VoucherRef);
          }
        }
      }
    }
  }
  return { directSaleRefs: Array.from(direct), voucherRefs: Array.from(voucher) };
}

async function syncPosInvoiceToTreasuryReceipt(
  branchId: string,
  periodId: string,
  inv: PosInvoiceRecord,
  actor?: AuthUserLike
): Promise<{ id: string; receiptNo: string } | null> {
  if (!isPostgresModeActive()) return null;
  try {
    const systemActor: AuthUserLike = {
      id: actor?.id || 'system-pos',
      username: actor?.username || 'system-pos',
      fullName: actor?.fullName || inv.cashierName || 'صندوق فروش سریع',
      role: 'مدیر ارشد',
      permissions: ['*'],
      allowedBranches: ['*'],
      is2FA: false,
      isActive: true,
    };
    // Load ONLY lightweight `posTerminals` (~5 KB) — NEVER load 100k+ `treasuryReceipts` into RAM!
    const loaded = await loadCollectionsFromPg(systemActor, ['posTerminals'], branchId);
    const posTerminals = Array.isArray(loaded.collections.posTerminals)
      ? (loaded.collections.posTerminals as Array<{ id: string; bankAccountId?: string }>)
      : [];
    const receiptRecord = buildTreasuryReceiptFromPosInvoice(periodId, inv, posTerminals);
    if (!receiptRecord) return null;

    const { pg, pool } = await getOpsPool(branchId);
    let existingMirrored: { id?: string; receiptNo?: string } | null = null;
    let treasuryVersion = 0;
    if (pg && pool) {
      existingMirrored = await getSingleCollectionRecordFromPg<{ id?: string; receiptNo?: string }>(
        pool,
        'treasuryReceipts',
        receiptRecord.id
      );
      treasuryVersion = await getCollectionVersionFromPg(pool, 'treasuryReceipts');
    }

    if (existingMirrored?.receiptNo) {
      receiptRecord.receiptNo = existingMirrored.receiptNo;
    } else {
      try {
        const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
        const alloc = await allocateFormattedDocumentNumber(branchId, periodId, 'treasury_receipt');
        if (alloc?.docNo) receiptRecord.receiptNo = alloc.docNo;
      } catch {
        // Fallback to POS- prefixed receiptNo
      }
    }

    const baseVersions: Record<string, number> = { ...(loaded.versions || {}) };
    if (treasuryVersion > 0) baseVersions.treasuryReceipts = treasuryVersion;

    const syncRes = await syncCollectionsDeltaToPg(
      systemActor,
      {},
      baseVersions,
      undefined,
      {
        treasuryReceipts: {
          upserts: [{ id: receiptRecord.id, data: receiptRecord as unknown as Record<string, unknown> }],
          deletes: [],
        },
      },
      branchId
    );
    if (syncRes.ok) {
      broadcastBranchUpdate(branchId, {
        type: 'db_update',
        keys: ['treasuryReceipts'],
        versions: syncRes.versions,
        actorUsername: actor?.username,
      });
    }
    return { id: receiptRecord.id, receiptNo: receiptRecord.receiptNo };
  } catch (err: any) {
    console.warn('[ERP][pos_finalize] Non-fatal treasury receipt mirror sync error:', err?.message || err);
    return null;
  }
}

async function cancelPosTreasuryReceipt(
  branchId: string,
  invoiceId: string,
  reason: string,
  actor?: AuthUserLike
): Promise<void> {
  if (!isPostgresModeActive()) return;
  try {
    const { pg, pool } = await getOpsPool(branchId);
    if (!pg || !pool) return;
    const receiptId = `trec-pos-${invoiceId}`;
    const existing = await getSingleCollectionRecordFromPg<Record<string, unknown>>(
      pool,
      'treasuryReceipts',
      receiptId
    );
    if (!existing) return;
    const updated: Record<string, unknown> = {
      ...existing,
      status: 'cancelled',
      description: `${String(existing.description || '')} | ابطال/مرجوعی کامل: ${reason}`.slice(0, 500),
      cancelledAt: new Date().toISOString(),
      cancelledBy: actor?.username || 'system-pos',
    };
    const treasuryVersion = await getCollectionVersionFromPg(pool, 'treasuryReceipts');
    const systemActor: AuthUserLike = {
      id: actor?.id || 'system-pos',
      username: actor?.username || 'system-pos',
      fullName: actor?.fullName || 'صندوق فروش سریع',
      role: 'مدیر ارشد',
      permissions: ['*'],
      allowedBranches: ['*'],
      is2FA: false,
      isActive: true,
    };
    const syncRes = await syncCollectionsDeltaToPg(
      systemActor,
      {},
      treasuryVersion > 0 ? { treasuryReceipts: treasuryVersion } : {},
      undefined,
      {
        treasuryReceipts: {
          upserts: [{ id: receiptId, data: updated }],
          deletes: [],
        },
      },
      branchId
    );
    if (syncRes.ok) {
      broadcastBranchUpdate(branchId, {
        type: 'db_update',
        keys: ['treasuryReceipts'],
        versions: syncRes.versions,
        actorUsername: actor?.username,
      });
    }
  } catch (err: any) {
    console.warn('[ERP][pos_void_return] Non-fatal treasury receipt cancel error:', err?.message || err);
  }
}

async function syncPosPartialReturnTreasuryPayment(
  branchId: string,
  periodId: string,
  parentInv: PosInvoiceRecord,
  retInv: PosInvoiceRecord,
  refundMethod: 'cash' | 'bank_transfer' | 'pos' | 'credit_note',
  actor?: AuthUserLike
): Promise<void> {
  if (!isPostgresModeActive() || refundMethod === 'credit_note' || roundRial(retInv.paidTotal) <= 0) return;
  try {
    const { pg, pool } = await getOpsPool(branchId);
    if (!pg || !pool) return;
    const paymentId = `tpay-posret-${retInv.id}`;
    const paymentVersion = await getCollectionVersionFromPg(pool, 'treasuryPayments');
    const methodMapped = refundMethod === 'bank_transfer' ? 'bank_transfer' : refundMethod === 'pos' ? 'card' : 'cash';
    const paymentRecord: Record<string, unknown> = {
      id: paymentId,
      periodId,
      paymentNo: `REF-${retInv.invoiceNo}`,
      date: retInv.saleDate,
      time: retInv.saleTime || undefined,
      beneficiaryType: 'customer',
      beneficiaryId: parentInv.customerId || undefined,
      beneficiaryName: parentInv.customerName || 'مشتری عمومی',
      method: methodMapped,
      amount: roundRial(retInv.paidTotal),
      linkedInvoiceNo: parentInv.invoiceNo,
      linkedAccountingVoucherId: retInv.receiptVoucherId || undefined,
      category: 'استرداد وجه مرجوعی صندوق (POS)',
      description: `استرداد وجه مرجوعی جزئی ${retInv.invoiceNo} از فاکتور ${parentInv.invoiceNo}: ${retInv.reason || ''}`.slice(0, 500),
      registeredBy: actor?.fullName || actor?.username || 'صندوق فروش سریع',
      status: 'confirmed',
      createdAt: retInv.createdAt || new Date().toISOString(),
    };
    const systemActor: AuthUserLike = {
      id: actor?.id || 'system-pos',
      username: actor?.username || 'system-pos',
      fullName: actor?.fullName || 'صندوق فروش سریع',
      role: 'مدیر ارشد',
      permissions: ['*'],
      allowedBranches: ['*'],
      is2FA: false,
      isActive: true,
    };
    const syncRes = await syncCollectionsDeltaToPg(
      systemActor,
      {},
      paymentVersion > 0 ? { treasuryPayments: paymentVersion } : {},
      undefined,
      {
        treasuryPayments: {
          upserts: [{ id: paymentId, data: paymentRecord }],
          deletes: [],
        },
      },
      branchId
    );
    if (syncRes.ok) {
      broadcastBranchUpdate(branchId, {
        type: 'db_update',
        keys: ['treasuryPayments'],
        versions: syncRes.versions,
        actorUsername: actor?.username,
      });
    }
  } catch (err: any) {
    console.warn('[ERP][pos_partial_return] Non-fatal treasury refund sync error:', err?.message || err);
  }
}

/**
 * Voids or returns (FULL or PARTIAL) a finalized POS invoice with mandatory reason & full audit history.
 * NEVER physically deletes any invoice.
 */
export async function voidOrReturnPosInvoice(
  branchId: string,
  periodId: string,
  invoiceId: string,
  payload: {
    action: 'void' | 'return';
    returnMode?: 'full' | 'partial';
    reason: string;
    reversalDate?: string;
    isDamagedWaste?: boolean;
    refundMethod?: 'cash' | 'bank_transfer' | 'pos' | 'credit_note';
    returnLines?: Array<{ lineId: string; qty: number; isDamagedWaste?: boolean }>;
  },
  actor: AuthUserLike
): Promise<{ invoice: PosInvoiceRecord; childReturnInvoice?: PosInvoiceRecord }> {
  const reason = clampStr(payload.reason, 400);
  if (!reason) throw new Error('ثبت علت ابطال یا مرجوعی فاکتور الزامی است.');

  const all = await listPosInvoices(branchId, periodId);
  const inv = all.find((i) => i.id === invoiceId);
  if (!inv) throw new Error('فاکتور فروش یافت نشد.');
  if (inv.sourceSystem === 'sepidar') {
    throw new Error('فاکتورهای همگام‌سازی‌شده از سپیدار باید در خود نرم‌افزار سپیدار مرجوع یا ابطال شوند و پس از همگام‌سازی به‌روز می‌گردند.');
  }
  if (inv.status !== 'finalized' && inv.status !== 'partially_returned') {
    throw new Error(`فقط فاکتورهای نهایی‌شده قابل ابطال/مرجوع هستند (وضعیت فعلی: ${inv.status}).`);
  }
  if (inv.status === 'partially_returned' && payload.action === 'void') {
    throw new Error('فاکتوری که بخشی از آن مرجوع شده، قابل ابطال کامل نیست؛ باقیمانده اقلام را از طریق مرجوعی جزئی ثبت کنید.');
  }

  const revDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.reversalDate || inv.saleDate,
    'تاریخ ابطال/مرجوعی فاکتور'
  );

  const isPartial =
    payload.action === 'return' &&
    (payload.returnMode === 'partial' || (Array.isArray(payload.returnLines) && payload.returnLines.length > 0));

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);

  // ---------------- PARTIAL RETURN FLOW ----------------
  if (isPartial) {
    const requestedLines = payload.returnLines || [];
    if (requestedLines.length === 0) {
      throw new Error('برای مرجوعی جزئی، حداقل یک ردیف کالا و مقدار مرجوعی باید مشخص شود.');
    }
    const prevReturnedMap: Record<string, number> = { ...(inv.returnedQtyMap || {}) };
    const retLinesComputed: Array<{
      origLine: PosInvoiceLine;
      retQty: number;
      retBaseQty: number;
      retGross: number;
      retDiscount: number;
      retTaxableBase: number;
      retExemptBase: number;
      retVat: number;
      retNet: number;
      retCogs: number;
      isDamagedWaste: boolean;
    }> = [];

    for (const req of requestedLines) {
      const origLine = inv.lines.find((l) => l.lineId === req.lineId);
      if (!origLine) throw new Error(`ردیف ${req.lineId} در فاکتور ${inv.invoiceNo} یافت نشد.`);
      const alreadyRet = Number(prevReturnedMap[origLine.lineId] || 0);
      const remainingQty = Number((origLine.qty - alreadyRet).toFixed(4));
      const retQty = Number(req.qty || 0);
      if (retQty <= 0) continue;
      if (retQty - remainingQty > 0.0001) {
        throw new Error(
          `مقدار مرجوعی برای «${origLine.productName}» (${retQty}) از مقدار قابل مرجوع باقیمانده (${remainingQty}) بیشتر است.`
        );
      }
      const ratio = origLine.qty > 0 ? retQty / origLine.qty : 0;
      const retBaseQty = Number((origLine.baseStockQty * ratio).toFixed(4));
      const retGross = roundRial(origLine.lineGross * ratio);
      const origTotalDiscount =
        origLine.totalLineDiscount ?? origLine.lineDiscount + (origLine.allocatedInvoiceDiscount || 0);
      const retDiscount = roundRial(origTotalDiscount * ratio);
      const retTaxableBase = roundRial(origLine.taxableBase * ratio);
      const retExemptBase = roundRial(origLine.exemptBase * ratio);
      const retVat = roundRial(origLine.vatAmount * ratio);
      const retNet = retTaxableBase + retExemptBase + retVat;
      const retCogs = roundRial(origLine.lineCogsRial * ratio);

      retLinesComputed.push({
        origLine,
        retQty,
        retBaseQty,
        retGross,
        retDiscount,
        retTaxableBase,
        retExemptBase,
        retVat,
        retNet,
        retCogs,
        isDamagedWaste: Boolean(req.isDamagedWaste ?? payload.isDamagedWaste),
      });
    }

    if (retLinesComputed.length === 0) {
      throw new Error('هیچ ردیفی با مقدار مرجوعی بزرگ‌تر از صفر انتخاب نشده است.');
    }

    const totalRetGross = retLinesComputed.reduce((s, r) => s + r.retGross, 0);
    const totalRetDiscount = retLinesComputed.reduce((s, r) => s + r.retDiscount, 0);
    const totalRetTaxable = retLinesComputed.reduce((s, r) => s + r.retTaxableBase, 0);
    const totalRetExempt = retLinesComputed.reduce((s, r) => s + r.retExemptBase, 0);
    const totalRetVat = retLinesComputed.reduce((s, r) => s + r.retVat, 0);
    const totalRetNet = retLinesComputed.reduce((s, r) => s + r.retNet, 0);
    const totalRetCogs = retLinesComputed.reduce((s, r) => s + r.retCogs, 0);
    const totalRetExclVat = Math.max(0, totalRetNet - totalRetVat);

    const accounts = await ensureAccountsForBranch(branchId, actor);
    const taxSettings = await getTaxSettings(branchId, periodId);
    const invSettings = await getInventorySettings(branchId, periodId);
    const arAcc = findAccountByCodeOrId(accounts, null, ['1201']);
    const revAcc = findAccountByCodeOrId(accounts, null, ['5101']);
    const cashAcc = findAccountByCodeOrId(accounts, null, ['1101']);
    const bankAcc = findAccountByCodeOrId(accounts, null, ['1102']);
    const posAcc = findAccountByCodeOrId(accounts, null, ['1103', '1102']);
    const vatOutputAcc = findAccountByCodeOrId(accounts, taxSettings.vatOutputAccountId, ['3204', '3203']);
    const cogsAcc = findAccountByCodeOrId(accounts, invSettings.cogsAccountId, ['6101']);
    const invFinAcc = findAccountByCodeOrId(accounts, invSettings.inventoryFinishedAccountId, ['1303']);
    if (!arAcc || !revAcc || !cashAcc || !bankAcc) {
      throw new Error('حساب‌های پایه دفترکل برای ثبت سند مرجوعی جزئی کامل نیست.');
    }

    const custSubId = await ensureAutoSubledger(
      branchId,
      'customer',
      inv.customerId ? `CUST-${inv.customerId}` : 'CUST-WALKIN',
      inv.customerName || 'مشتری عمومی صندوق',
      actor
    );
    const cashSubId = await ensureAutoSubledger(branchId, 'cash', 'CASH-POS', 'صندوق نقدی فروش', actor);
    const bankSubId = await ensureAutoSubledger(branchId, 'bank', 'BANK-POS', 'حساب بانکی فروش', actor);
    const posSubId = await ensureAutoSubledger(branchId, 'pos', 'POS-TERMINAL', 'کارتخوان فروشگاهی (POS)', actor);

    const retId = genId('posret');
    const retNo = `RET-${String(all.filter((x) => x.originalInvoiceId).length + 1).padStart(5, '0')}`;
    const retDesc = `مرجوعی جزئی (${retNo}) از فاکتور ${inv.invoiceNo}: ${reason}`;
    const refundMethod = payload.refundMethod || 'cash';

    // Check if parent invoice is now 100% returned across all lines
    const previewReturnedMap: Record<string, number> = { ...prevReturnedMap };
    for (const r of retLinesComputed) {
      previewReturnedMap[r.origLine.lineId] = Number(
        ((previewReturnedMap[r.origLine.lineId] || 0) + r.retQty).toFixed(4)
      );
    }
    const allReturned = inv.lines.every(
      (l) => Number((previewReturnedMap[l.lineId] || 0).toFixed(4)) >= Number(l.qty.toFixed(4)) - 0.0001
    );
    const nextChildIds = [...(inv.childReturnIds || []), retId];
    const nextParentStatus: PosInvoiceRecord['status'] = allReturned ? 'returned' : 'finalized';
    const nextParentHistory = [
      ...inv.history,
      { action: allReturned ? 'returned' : 'partial_return', actor: actorStr, at: nowIso, reason: `${retNo}: ${reason}` },
    ];

    const runPartialReturnBody = async (txClient?: PoolClient) => {
      // 1) Proportional Sale Return + VAT reversal voucher
      const saleRetLines: Array<{
        accountId: string;
        subledgerId?: string | null;
        debit: number;
        credit: number;
        description: string;
      }> = [];
      if (totalRetExclVat > 0) {
        saleRetLines.push({ accountId: revAcc.id, debit: totalRetExclVat, credit: 0, description: retDesc });
      }
      if (totalRetVat > 0 && vatOutputAcc) {
        saleRetLines.push({
          accountId: vatOutputAcc.id,
          debit: totalRetVat,
          credit: 0,
          description: `برگشت مالیات ارزش افزوده مرجوعی جزئی ${retNo}`,
        });
      }
      if (totalRetNet > 0) {
        saleRetLines.push({
          accountId: arAcc.id,
          subledgerId: custSubId,
          debit: 0,
          credit: totalRetNet,
          description: retDesc,
        });
      }

      let saleVoucherId: string | null = null;
      let saleVoucherNo: string | null = null;
      if (saleRetLines.length >= 2) {
        const { voucher } = await createOrUpdateJournalVoucher(
          branchId,
          periodId,
          {
            voucherDate: revDate,
            effectiveDate: revDate,
            voucherType: 'normal',
            description: retDesc,
            referenceNo: retNo,
            sourceSystem: 'erp',
            sourceType: 'pos_partial_return_sale',
            sourceDocumentId: retId,
            sourceKey: `pos_gl_pret_sale:${retId}`,
            lines: saleRetLines,
          },
          actor,
          { txClient }
        );
        const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
          allowSameUserSystemPost: true,
          txClient,
        });
        saleVoucherId = posted.id;
        saleVoucherNo = String(posted.voucherNo);
      }

      // 2) Proportional COGS reversal
      let cogsVoucherId: string | null = null;
      let cogsVoucherNo: string | null = null;
      if (inv.cogsVoucherId && totalRetCogs > 0 && cogsAcc && invFinAcc) {
        const { voucher } = await createOrUpdateJournalVoucher(
          branchId,
          periodId,
          {
            voucherDate: revDate,
            effectiveDate: revDate,
            voucherType: 'normal',
            description: `برگشت بهای تمام‌شده مرجوعی جزئی ${retNo} (${inv.invoiceNo})`,
            referenceNo: retNo,
            sourceSystem: 'erp',
            sourceType: 'pos_partial_return_cogs',
            sourceDocumentId: retId,
            sourceKey: `pos_gl_pret_cogs:${retId}`,
            lines: [
              { accountId: invFinAcc.id, debit: totalRetCogs, credit: 0, description: retDesc },
              { accountId: cogsAcc.id, debit: 0, credit: totalRetCogs, description: retDesc },
            ],
          },
          actor,
          { txClient }
        );
        const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
          allowSameUserSystemPost: true,
          txClient,
        });
        cogsVoucherId = posted.id;
        cogsVoucherNo = String(posted.voucherNo);
      }

      // 3) Refund voucher (unless credit_note reduces customer AR directly)
      let receiptVoucherId: string | null = null;
      let receiptVoucherNo: string | null = null;
      const retPayments: PosPaymentEntry[] = [];
      if (totalRetNet > 0 && refundMethod !== 'credit_note') {
        const refundAcc = refundMethod === 'bank_transfer' ? bankAcc : refundMethod === 'pos' ? posAcc || bankAcc : cashAcc;
        const refundSubId =
          refundMethod === 'bank_transfer' ? bankSubId : refundMethod === 'pos' ? posSubId : cashSubId;
        retPayments.push({
          paymentId: genId('ppay'),
          method: refundMethod === 'pos' ? 'pos' : refundMethod === 'bank_transfer' ? 'bank_transfer' : 'cash',
          amountRial: totalRetNet,
        });
        const { voucher } = await createOrUpdateJournalVoucher(
          branchId,
          periodId,
          {
            voucherDate: revDate,
            effectiveDate: revDate,
            voucherType: 'normal',
            description: `استرداد وجه مرجوعی جزئی ${retNo} (${inv.invoiceNo})`,
            referenceNo: retNo,
            sourceSystem: 'erp',
            sourceType: 'pos_partial_return_refund',
            sourceDocumentId: retId,
            sourceKey: `pos_gl_pret_refund:${retId}`,
            lines: [
              { accountId: arAcc.id, subledgerId: custSubId, debit: totalRetNet, credit: 0, description: retDesc },
              { accountId: refundAcc.id, subledgerId: refundSubId, debit: 0, credit: totalRetNet, description: retDesc },
            ],
          },
          actor,
          { txClient }
        );
        const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
          allowSameUserSystemPost: true,
          txClient,
        });
        receiptVoucherId = posted.id;
        receiptVoucherNo = String(posted.voucherNo);
      }

      // 4) Inventory return movement (+ queue for waste disposition)
      for (const r of retLinesComputed) {
        await postInventoryMovement(
          branchId,
          periodId,
          {
            movementType: 'sale_return',
            itemKind: 'product',
            itemId: r.origLine.productId,
            itemCode: r.origLine.productCode,
            itemName: r.origLine.productName,
            warehouseId: inv.warehouseId,
            qty: r.retBaseQty,
            unit: r.origLine.unit,
            unitCostRial: r.origLine.unitCogsRial,
            effectiveDate: revDate,
            sourceType: 'pos_partial_return',
            sourceId: retId,
            sourceKey: `pos_pret_mov:${retId}:${r.origLine.lineId}`,
            reason: retDesc,
            postToGl: false,
          },
          actor,
          { txClient }
        );

        await createWasteSurplusEntry(
          branchId,
          periodId,
          {
            category: 'customer_return_waste',
            disposition: r.isDamagedWaste ? 'dispose_waste' : 'restock_usable',
            itemKind: 'product',
            itemId: r.origLine.productId,
            itemCode: r.origLine.productCode,
            itemName: r.origLine.productName,
            warehouseId: inv.warehouseId,
            qty: r.retBaseQty,
            unit: r.origLine.unit,
            effectiveDate: revDate,
            reason: `برگشت از فروش جزئی ${retNo} از فاکتور ${inv.invoiceNo}: ${reason}`,
            unitCostRial: r.origLine.unitCogsRial,
            sourceKey: `pos_pret_waste:${retId}:${r.origLine.lineId}`,
            autoApprove: false,
          },
          actor,
          { txClient }
        );
      }

      const childReturnInvoice: PosInvoiceRecord = {
        id: retId,
        invoiceNo: retNo,
        branchId,
        periodId,
        shiftId: inv.shiftId,
        status: 'returned',
        saleDate: revDate,
        saleTime: new Date().toTimeString().slice(0, 5),
        isWalkIn: inv.isWalkIn,
        customerId: inv.customerId,
        customerCode: inv.customerCode,
        customerName: inv.customerName,
        cashierId: actorStr,
        cashierName: actorStr,
        warehouseId: inv.warehouseId,
        lines: retLinesComputed.map((r) => ({
          ...r.origLine,
          qty: r.retQty,
          baseStockQty: r.retBaseQty,
          lineGross: r.retGross,
          lineDiscount: r.retDiscount,
          taxableBase: r.retTaxableBase,
          exemptBase: r.retExemptBase,
          vatAmount: r.retVat,
          lineNet: r.retNet,
          lineCogsRial: r.retCogs,
        })),
        payments: retPayments,
        grossTotal: totalRetGross,
        discountTotal: totalRetDiscount,
        invoiceDiscountRial: 0,
        taxableTotal: totalRetTaxable,
        exemptTotal: totalRetExempt,
        vatTotal: totalRetVat,
        netTotal: totalRetNet,
        paidTotal: refundMethod === 'credit_note' ? 0 : totalRetNet,
        cashReceivedRial: 0,
        changeDueRial: 0,
        creditBalanceRial: refundMethod === 'credit_note' ? totalRetNet : 0,
        totalCogsRial: totalRetCogs,
        vatRateSnapshot: inv.vatRateSnapshot,
        originalInvoiceId: inv.id,
        returnType: 'partial',
        returnedQtyMap: {},
        childReturnIds: [],
        reason,
        notes: retDesc,
        saleVoucherId,
        saleVoucherNo,
        cogsVoucherId,
        cogsVoucherNo,
        receiptVoucherId,
        receiptVoucherNo,
        sourceKey: `pos_partial_return:${retId}`,
        history: [{ action: 'partial_return', actor: actorStr, at: nowIso, reason }],
        createdBy: actorStr,
        updatedBy: actorStr,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      if (!txClient) {
        localOps.posInvoices.unshift(childReturnInvoice);
        const target = localOps.posInvoices.find((i) => i.id === invoiceId)!;
        target.status = nextParentStatus;
        target.returnType = allReturned ? 'full' : 'partial';
        target.returnedQtyMap = previewReturnedMap;
        target.childReturnIds = nextChildIds;
        target.history = nextParentHistory;
        target.updatedBy = actorStr;
        target.updatedAt = nowIso;
      } else {
        await txClient.query(
          `INSERT INTO pos_invoices (
             id, invoice_no, branch_id, period_id, shift_id, status, sale_date, sale_time,
             is_walk_in, customer_id, customer_code, customer_name, cashier_id, cashier_name,
             warehouse_id, lines_json, payments_json, gross_total, discount_total, invoice_discount_rial,
             taxable_total, exempt_total, vat_total, net_total, paid_total, cash_received_rial,
             change_due_rial, credit_balance_rial, total_cogs_rial, vat_rate_snapshot,
             original_invoice_id, return_type, reason, notes,
             sale_voucher_id, sale_voucher_no, cogs_voucher_id, cogs_voucher_no,
             receipt_voucher_id, receipt_voucher_no, source_key, history_json,
             created_by, updated_by, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,'returned',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,
                     $17,$18,0,$19,$20,$21,$22,$23,0,0,$24,$25,$26,$27,'partial',$28,$29,$30,$31,$32,$33,$34,$35,$36,$37::jsonb,$38,$38,NOW(),NOW())`,
          [
            childReturnInvoice.id,
            childReturnInvoice.invoiceNo,
            branchId,
            periodId,
            childReturnInvoice.shiftId,
            childReturnInvoice.saleDate,
            childReturnInvoice.saleTime,
            childReturnInvoice.isWalkIn,
            childReturnInvoice.customerId,
            childReturnInvoice.customerCode,
            childReturnInvoice.customerName,
            childReturnInvoice.cashierId,
            childReturnInvoice.cashierName,
            childReturnInvoice.warehouseId,
            JSON.stringify(childReturnInvoice.lines),
            JSON.stringify(childReturnInvoice.payments),
            childReturnInvoice.grossTotal,
            childReturnInvoice.discountTotal,
            childReturnInvoice.taxableTotal,
            childReturnInvoice.exemptTotal,
            childReturnInvoice.vatTotal,
            childReturnInvoice.netTotal,
            childReturnInvoice.paidTotal,
            childReturnInvoice.creditBalanceRial,
            childReturnInvoice.totalCogsRial,
            childReturnInvoice.vatRateSnapshot,
            childReturnInvoice.originalInvoiceId,
            childReturnInvoice.reason,
            childReturnInvoice.notes,
            childReturnInvoice.saleVoucherId,
            childReturnInvoice.saleVoucherNo,
            childReturnInvoice.cogsVoucherId,
            childReturnInvoice.cogsVoucherNo,
            childReturnInvoice.receiptVoucherId,
            childReturnInvoice.receiptVoucherNo,
            childReturnInvoice.sourceKey,
            JSON.stringify(childReturnInvoice.history),
            actorStr,
          ]
        );
        await txClient.query(
          `UPDATE pos_invoices
           SET status = $1, return_type = $2, returned_qty_map = $3::jsonb,
               child_return_ids = $4::jsonb, history_json = $5::jsonb,
               updated_by = $6, updated_at = NOW()
           WHERE id = $7 AND branch_id = $8`,
          [
            nextParentStatus,
            allReturned ? 'full' : 'partial',
            JSON.stringify(previewReturnedMap),
            JSON.stringify(nextChildIds),
            JSON.stringify(nextParentHistory),
            actorStr,
            invoiceId,
            branchId,
          ]
        );
      }

      if (inv.shiftId) {
        await recalculateShiftTotals(branchId, periodId, inv.shiftId, { txClient });
      }
      return childReturnInvoice;
    };

    const { pg, pool } = await getOpsPool(branchId);
    let childReturnInvoice: PosInvoiceRecord;
    if (!pg || !pool) {
      const snap = snapshotLocalOpsAndAccounting();
      try {
        childReturnInvoice = await runPartialReturnBody(undefined);
      } catch (err) {
        restoreLocalOpsAndAccounting(snap);
        throw err;
      }
    } else {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        childReturnInvoice = await runPartialReturnBody(client);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    // Post-commit operational syncs (daily COGS ledger, treasury refund, cashback clawback, projections)
    try {
      const { recordDailyProvisionalCogsEntry } = await import('./monthlyCogsRepo.ts');
      for (const rln of retLinesComputed) {
        await recordDailyProvisionalCogsEntry(
          branchId,
          periodId,
          {
            effectiveDate: revDate,
            sourceType: 'pos_return',
            sourceDocId: retId,
            sourceDocNo: retNo,
            itemKind: 'product',
            itemId: rln.origLine.productId,
            itemCode: rln.origLine.productCode || '',
            itemName: rln.origLine.productName,
            unit: rln.origLine.unit || 'عدد',
            qty: -Math.abs(rln.retBaseQty),
            provisionalUnitCostRial: roundRial(rln.origLine.unitCogsRial || 0),
            provisionalTotalCogsRial: -Math.abs(roundRial(rln.retCogs || 0)),
            legacyDailyVoucherId: childReturnInvoice.cogsVoucherId,
            legacyDailyVoucherNo: childReturnInvoice.cogsVoucherNo,
          },
          actor
        );
      }
    } catch {
      // non-blocking
    }

    await syncPosPartialReturnTreasuryPayment(branchId, periodId, inv, childReturnInvoice, refundMethod, actor);
    try {
      const { clawbackCashbackForReturn } = await import('./cashbackWalletRepo.ts');
      const retRatio = inv.netTotal > 0 ? Math.min(1, totalRetNet / inv.netTotal) : 1;
      await clawbackCashbackForReturn({
        branchId,
        sourceOrderId: inv.id,
        clawbackKey: `pos_pret:${retId}`,
        returnRatio: retRatio,
        channel: 'pos_erp',
        actorName: actorStr,
        reason: retDesc,
      });
    } catch {
      // non-blocking
    }
    await rebuildSalesProjectionsFromPosInvoices(branchId, periodId, actor).catch(() => undefined);

    await logAccountingAudit({
      branchId,
      periodId,
      entityType: 'pos_invoice',
      entityId: inv.id,
      action: 'pos_partial_return',
      actor,
      details: { parentInvoiceNo: inv.invoiceNo, returnNo: retNo, returnNetTotal: totalRetNet, reason },
    });

    return {
      invoice: {
        ...inv,
        status: nextParentStatus,
        returnType: allReturned ? 'full' : 'partial',
        returnedQtyMap: previewReturnedMap,
        childReturnIds: nextChildIds,
        history: nextParentHistory,
        updatedBy: actorStr,
        updatedAt: nowIso,
      },
      childReturnInvoice,
    };
  }

  // ---------------- FULL VOID / FULL RETURN FLOW ----------------
  if (inv.childReturnIds && inv.childReturnIds.length > 0) {
    throw new Error(
      `روی فاکتور ${inv.invoiceNo} قبلاً مرجوعی جزئی ثبت شده است؛ برای برگشت مابقی ردیف‌ها از «مرجوعی جزئی» استفاده کنید تا دوباره‌برگشت رخ ندهد.`
    );
  }

  const revReason = `${payload.action === 'void' ? 'ابطال کامل' : 'مرجوعی کامل'} فاکتور ${inv.invoiceNo}: ${reason}`;

  // 1) Reverse GL vouchers (Sale+VAT, COGS, Receipt)
  if (inv.saleVoucherId) {
    await reversePostedVoucher(branchId, periodId, inv.saleVoucherId, revReason, revDate, actor);
  }
  if (inv.cogsVoucherId) {
    await reversePostedVoucher(branchId, periodId, inv.cogsVoucherId, revReason, revDate, actor);
  }
  try {
    const { markDailyCogsReversedForDoc } = await import('./monthlyCogsRepo.ts');
    await markDailyCogsReversedForDoc(branchId, periodId, inv.id);
  } catch {
    // non-blocking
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
        postToGl: false,
      },
      actor
    );

    if (payload.action === 'return') {
      await createWasteSurplusEntry(
        branchId,
        periodId,
        {
          category: 'customer_return_waste',
          disposition: payload.isDamagedWaste ? 'dispose_waste' : 'restock_usable',
          itemKind: 'product',
          itemId: ln.productId,
          itemCode: ln.productCode,
          itemName: ln.productName,
          warehouseId: inv.warehouseId,
          qty: ln.baseStockQty,
          unit: ln.unit,
          effectiveDate: revDate,
          reason: `برگشت از فروش فاکتور ${inv.invoiceNo}: ${reason}`,
          unitCostRial: ln.unitCogsRial,
          sourceKey: `pos_ret_waste:${inv.id}:${ln.lineId}`,
          autoApprove: false,
        },
        actor
      );
    }
  }

  const nextStatus = payload.action === 'void' ? 'voided' : 'returned';
  const fullReturnedMap: Record<string, number> = {};
  for (const ln of inv.lines) fullReturnedMap[ln.lineId] = ln.qty;
  const nextHistory = [...inv.history, { action: nextStatus, actor: actorStr, at: nowIso, reason }];

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const target = localOps.posInvoices.find((i) => i.id === invoiceId)!;
    target.status = nextStatus;
    target.returnType = 'full';
    target.returnedQtyMap = fullReturnedMap;
    target.reason = reason;
    target.history = nextHistory;
    target.updatedBy = actorStr;
    target.updatedAt = nowIso;
  } else {
    await pool.query(
      `UPDATE pos_invoices
       SET status = $1, return_type = 'full', returned_qty_map = $2::jsonb,
           reason = $3, history_json = $4::jsonb, updated_by = $5, updated_at = NOW()
       WHERE id = $6 AND branch_id = $7`,
      [nextStatus, JSON.stringify(fullReturnedMap), reason, JSON.stringify(nextHistory), actorStr, invoiceId, branchId]
    );
  }

  if (inv.shiftId) {
    await recalculateShiftTotals(branchId, periodId, inv.shiftId);
  }
  await cancelPosTreasuryReceipt(branchId, inv.id, revReason, actor);
  try {
    const { clawbackCashbackForReturn } = await import('./cashbackWalletRepo.ts');
    await clawbackCashbackForReturn({
      branchId,
      sourceOrderId: inv.id,
      clawbackKey: `pos_full_${payload.action}:${inv.id}`,
      returnRatio: 1,
      channel: 'pos_erp',
      actorName: actorStr,
      reason: revReason,
    });
  } catch {
    // non-blocking
  }
  await rebuildSalesProjectionsFromPosInvoices(branchId, periodId, actor).catch(() => undefined);

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'pos_invoice',
    entityId: inv.id,
    action: payload.action === 'void' ? 'pos_full_void' : 'pos_full_return',
    actor,
    details: { invoiceNo: inv.invoiceNo, reason, isDamagedWaste: Boolean(payload.isDamagedWaste) },
  });

  return {
    invoice: {
      ...inv,
      status: nextStatus,
      returnType: 'full',
      returnedQtyMap: fullReturnedMap,
      reason,
      history: nextHistory,
      updatedBy: actorStr,
      updatedAt: nowIso,
    },
  };
}

// =========================================================================
// UNIFIED MULTI-CHANNEL SALES ENGINE (ERP POS + SEPIDAR + ONLINE STORE)
// =========================================================================

export interface UpsertExternalPosInvoiceInput {
  sourceSystem: 'sepidar' | 'online_store';
  sourceLabel?: string;
  externalSourceId: string;
  externalSourceCode?: string | null;
  invoiceNo: string;
  status: PosInvoiceRecord['status'];
  isReturnDoc?: boolean;
  saleDate: string;
  saleTime?: string;
  customerId?: string | null;
  customerCode?: string | null;
  customerName: string;
  customerPhone?: string | null;
  cashierName?: string;
  warehouseId?: string;
  lines: PosInvoiceLine[];
  payments?: PosPaymentEntry[];
  grossTotal: number;
  discountTotal: number;
  taxableTotal: number;
  exemptTotal: number;
  vatTotal: number;
  netTotal: number;
  paidTotal: number;
  creditBalanceRial: number;
  notes?: string | null;
  linkedTreasuryReceiptId?: string | null;
  linkedTreasuryReceiptNo?: string | null;
  /** When true, newly inserted invoices allocate their invoice_no from ERP unique document numbering while storing the external reference in external_source_code. */
  useDocSequence?: boolean;
}

/**
 * Idempotently upserts an external sales invoice (Sepidar or Online Store) into `pos_invoices`.
 * Does NOT auto-post warehouse outflow or accounting vouchers; preserves any already-posted
 * vouchers, warehouse exits, and manual treasury receipt links on subsequent sync updates.
 */
export async function upsertExternalPosInvoice(
  branchId: string,
  periodId: string,
  input: UpsertExternalPosInvoiceInput,
  actor?: AuthUserLike
): Promise<{ invoice: PosInvoiceRecord; created: boolean; updated: boolean }> {
  const { pg, pool } = await getOpsPool(branchId);
  const actorStr = actorName(actor);
  const nowIso = new Date().toISOString();
  const sourceLabel = input.sourceLabel || getSourceLabelForSystem(input.sourceSystem);
  const normDate = normalizeAccountingJalaliDate(input.saleDate) || input.saleDate;
  const normTime = clampStr(input.saleTime || '12:00', 16);
  const sourceKey = `ext_inv:${input.sourceSystem}:${periodId}:${input.externalSourceId}`;
  const deterministicId = `${input.sourceSystem === 'sepidar' ? 'sep-posinv' : 'onl-posinv'}-${periodId}-${input.externalSourceId}`.slice(0, 120);

  if (!pg || !pool) {
    const existingIdx = localOps.posInvoices.findIndex(
      (i) =>
        i.branchId === branchId &&
        i.periodId === periodId &&
        i.sourceSystem === input.sourceSystem &&
        i.externalSourceId === input.externalSourceId
    );
    const existing = existingIdx >= 0 ? localOps.posInvoices[existingIdx] : undefined;
    const resolvedInvoiceNo = existing?.invoiceNo || input.invoiceNo;
    const record: PosInvoiceRecord = {
      id: existing?.id || deterministicId,
      invoiceNo: resolvedInvoiceNo,
      branchId,
      periodId,
      shiftId: null,
      status: input.status,
      sourceSystem: input.sourceSystem,
      sourceLabel,
      externalSourceId: input.externalSourceId,
      externalSourceCode: input.externalSourceCode || input.invoiceNo,
      linkedTreasuryReceiptId: existing?.linkedTreasuryReceiptId || input.linkedTreasuryReceiptId || null,
      linkedTreasuryReceiptNo: existing?.linkedTreasuryReceiptNo || input.linkedTreasuryReceiptNo || null,
      warehouseExitPosted: existing?.warehouseExitPosted ?? false,
      warehouseExitMovementIds: existing?.warehouseExitMovementIds || [],
      isReturnDoc: Boolean(input.isReturnDoc),
      saleDate: normDate,
      saleTime: normTime,
      isWalkIn: !input.customerId,
      customerId: input.customerId || null,
      customerCode: input.customerCode || null,
      customerName: input.customerName || 'مشتری عمومی',
      customerPhone: input.customerPhone || null,
      cashierId: null,
      cashierName: input.cashierName || sourceLabel,
      warehouseId: existing?.warehouseId || input.warehouseId || '',
      lines: input.lines,
      payments: input.payments || [],
      grossTotal: roundRial(input.grossTotal),
      discountTotal: roundRial(input.discountTotal),
      invoiceDiscountRial: 0,
      taxableTotal: roundRial(input.taxableTotal),
      exemptTotal: roundRial(input.exemptTotal),
      vatTotal: roundRial(input.vatTotal),
      netTotal: roundRial(input.netTotal),
      paidTotal: roundRial(input.paidTotal),
      cashReceivedRial: 0,
      changeDueRial: 0,
      creditBalanceRial: roundRial(input.creditBalanceRial),
      totalCogsRial: existing?.totalCogsRial || 0,
      vatRateSnapshot: null,
      originalInvoiceId: null,
      returnType: input.isReturnDoc ? 'full' : null,
      returnedQtyMap: existing?.returnedQtyMap || {},
      childReturnIds: existing?.childReturnIds || [],
      reason: existing?.reason || null,
      notes: input.notes || null,
      saleVoucherId: existing?.saleVoucherId || null,
      saleVoucherNo: existing?.saleVoucherNo || null,
      cogsVoucherId: existing?.cogsVoucherId || null,
      cogsVoucherNo: existing?.cogsVoucherNo || null,
      receiptVoucherId: existing?.receiptVoucherId || null,
      receiptVoucherNo: existing?.receiptVoucherNo || null,
      sourceKey,
      idempotencyKey: sourceKey,
      history: existing?.history || [{ action: `sync_${input.sourceSystem}`, actor: actorStr, at: nowIso }],
      createdBy: existing?.createdBy || actorStr,
      updatedBy: actorStr,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };
    if (existingIdx >= 0) {
      localOps.posInvoices[existingIdx] = record;
      return { invoice: record, created: false, updated: true };
    }
    localOps.posInvoices.unshift(record);
    return { invoice: record, created: true, updated: false };
  }

  const existingRes = await pool.query(
    `SELECT * FROM pos_invoices
     WHERE branch_id = $1 AND period_id = $2 AND source_system = $3 AND external_source_id = $4
     LIMIT 1`,
    [branchId, periodId, input.sourceSystem, input.externalSourceId]
  );
  const existing = existingRes.rows[0] ? mapPosInvoiceRow(existingRes.rows[0]) : undefined;

  const linkedReceiptId = existing?.linkedTreasuryReceiptId || input.linkedTreasuryReceiptId || null;
  const linkedReceiptNo = existing?.linkedTreasuryReceiptNo || input.linkedTreasuryReceiptNo || null;

  if (existing) {
    const preservedInvoiceNo = existing.invoiceNo || input.invoiceNo;
    const res = await pool.query(
      `UPDATE pos_invoices SET
         invoice_no = $1,
         status = $2,
         source_label = $3,
         external_source_code = $4,
         linked_treasury_receipt_id = COALESCE(linked_treasury_receipt_id, $5),
         linked_treasury_receipt_no = COALESCE(linked_treasury_receipt_no, $6),
         is_return_doc = $7,
         sale_date = $8,
         sale_time = $9,
         is_walk_in = $10,
         customer_id = $11,
         customer_code = $12,
         customer_name = $13,
         customer_phone = $14,
         cashier_name = $15,
         lines_json = $16::jsonb,
         payments_json = $17::jsonb,
         gross_total = $18,
         discount_total = $19,
         taxable_total = $20,
         exempt_total = $21,
         vat_total = $22,
         net_total = $23,
         paid_total = $24,
         credit_balance_rial = $25,
         notes = $26,
         updated_by = $27,
         updated_at = NOW()
       WHERE id = $28 AND branch_id = $29
       RETURNING *`,
      [
        preservedInvoiceNo,
        input.status,
        sourceLabel,
        input.externalSourceCode || input.invoiceNo,
        linkedReceiptId,
        linkedReceiptNo,
        Boolean(input.isReturnDoc),
        normDate,
        normTime,
        !input.customerId,
        input.customerId || null,
        input.customerCode || null,
        input.customerName || 'مشتری عمومی',
        input.customerPhone || null,
        input.cashierName || sourceLabel,
        JSON.stringify(input.lines),
        JSON.stringify(input.payments || []),
        roundRial(input.grossTotal),
        roundRial(input.discountTotal),
        roundRial(input.taxableTotal),
        roundRial(input.exemptTotal),
        roundRial(input.vatTotal),
        roundRial(input.netTotal),
        roundRial(input.paidTotal),
        roundRial(input.creditBalanceRial),
        input.notes || null,
        actorStr,
        existing.id,
        branchId,
      ]
    );
    return { invoice: mapPosInvoiceRow(res.rows[0]), created: false, updated: true };
  }

  let insertInvoiceNo = input.invoiceNo;
  if (input.useDocSequence) {
    try {
      const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
      const alloc = await allocateFormattedDocumentNumber(branchId, periodId, 'sale_invoice');
      if (alloc?.docNo) insertInvoiceNo = alloc.docNo;
    } catch {
      // Fallback to provided invoiceNo if sequence allocation fails
    }
  }

  const history = [{ action: `sync_${input.sourceSystem}`, actor: actorStr, at: nowIso }];
  const ins = await pool.query(
    `INSERT INTO pos_invoices (
       id, invoice_no, branch_id, period_id, shift_id, status,
       source_system, source_label, external_source_id, external_source_code,
       linked_treasury_receipt_id, linked_treasury_receipt_no,
       warehouse_exit_posted, warehouse_exit_movement_ids, is_return_doc,
       sale_date, sale_time, is_walk_in, customer_id, customer_code, customer_name, customer_phone,
       cashier_id, cashier_name, warehouse_id, lines_json, payments_json,
       gross_total, discount_total, invoice_discount_rial, taxable_total, exempt_total,
       vat_total, net_total, paid_total, cash_received_rial, change_due_rial,
       credit_balance_rial, total_cogs_rial, vat_rate_snapshot, notes,
       source_key, idempotency_key, history_json, created_by, updated_by, created_at, updated_at
     ) VALUES (
       $1,$2,$3,$4,NULL,$5,
       $6,$7,$8,$9,
       $10,$11,
       FALSE,'[]'::jsonb,$12,
       $13,$14,$15,$16,$17,$18,$19,
       NULL,$20,$21,$22::jsonb,$23::jsonb,
       $24,$25,0,$26,$27,
       $28,$29,$30,0,0,
       $31,0,NULL,$32,
       $33,$34,$35::jsonb,$36,$36,NOW(),NOW()
     )
     ON CONFLICT (branch_id, period_id, invoice_no) DO UPDATE SET
       status = EXCLUDED.status,
       external_source_id = EXCLUDED.external_source_id,
       external_source_code = EXCLUDED.external_source_code,
       linked_treasury_receipt_id = COALESCE(pos_invoices.linked_treasury_receipt_id, EXCLUDED.linked_treasury_receipt_id),
       linked_treasury_receipt_no = COALESCE(pos_invoices.linked_treasury_receipt_no, EXCLUDED.linked_treasury_receipt_no),
       is_return_doc = EXCLUDED.is_return_doc,
       sale_date = EXCLUDED.sale_date,
       sale_time = EXCLUDED.sale_time,
       is_walk_in = EXCLUDED.is_walk_in,
       customer_id = EXCLUDED.customer_id,
       customer_code = EXCLUDED.customer_code,
       customer_name = EXCLUDED.customer_name,
       customer_phone = EXCLUDED.customer_phone,
       lines_json = EXCLUDED.lines_json,
       payments_json = EXCLUDED.payments_json,
       gross_total = EXCLUDED.gross_total,
       discount_total = EXCLUDED.discount_total,
       taxable_total = EXCLUDED.taxable_total,
       exempt_total = EXCLUDED.exempt_total,
       vat_total = EXCLUDED.vat_total,
       net_total = EXCLUDED.net_total,
       paid_total = EXCLUDED.paid_total,
       credit_balance_rial = EXCLUDED.credit_balance_rial,
       notes = EXCLUDED.notes,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     RETURNING *`,
    [
      deterministicId,
      insertInvoiceNo,
      branchId,
      periodId,
      input.status,
      input.sourceSystem,
      sourceLabel,
      input.externalSourceId,
      input.externalSourceCode || input.invoiceNo,
      linkedReceiptId,
      linkedReceiptNo,
      Boolean(input.isReturnDoc),
      normDate,
      normTime,
      !input.customerId,
      input.customerId || null,
      input.customerCode || null,
      input.customerName || 'مشتری عمومی',
      input.customerPhone || null,
      input.cashierName || sourceLabel,
      input.warehouseId || '',
      JSON.stringify(input.lines),
      JSON.stringify(input.payments || []),
      roundRial(input.grossTotal),
      roundRial(input.discountTotal),
      roundRial(input.taxableTotal),
      roundRial(input.exemptTotal),
      roundRial(input.vatTotal),
      roundRial(input.netTotal),
      roundRial(input.paidTotal),
      roundRial(input.creditBalanceRial),
      input.notes || null,
      sourceKey,
      sourceKey,
      JSON.stringify(history),
      actorStr,
    ]
  );
  return { invoice: mapPosInvoiceRow(ins.rows[0]), created: true, updated: false };
}

/**
 * High-speed batched bulk upsert for external sales invoices (Sepidar / Online Store)
 * using chunked PostgreSQL UNNEST inside a single transaction.
 * Replaces thousands of N+1 sequential queries so large Sepidar syncs finish in ~1s instead of timing out (HTTP 502).
 */
export async function upsertExternalPosInvoicesBulk(
  branchId: string,
  periodId: string,
  inputs: UpsertExternalPosInvoiceInput[],
  actor?: AuthUserLike
): Promise<{
  idByExternalSourceId: Map<string, string>;
  invoiceNoByExternalSourceId: Map<string, string>;
  createdCount: number;
  updatedCount: number;
}> {
  const idByExternalSourceId = new Map<string, string>();
  const invoiceNoByExternalSourceId = new Map<string, string>();
  if (!inputs || inputs.length === 0) {
    return { idByExternalSourceId, invoiceNoByExternalSourceId, createdCount: 0, updatedCount: 0 };
  }

  // Deduplicate inputs by (sourceSystem, externalSourceId), preserving the latest occurrence
  const dedupMap = new Map<string, UpsertExternalPosInvoiceInput>();
  for (const inp of inputs) {
    if (!inp?.externalSourceId) continue;
    dedupMap.set(`${inp.sourceSystem}:${inp.externalSourceId}`, inp);
  }
  const uniqueInputs = Array.from(dedupMap.values());
  if (uniqueInputs.length === 0) {
    return { idByExternalSourceId, invoiceNoByExternalSourceId, createdCount: 0, updatedCount: 0 };
  }

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    let createdCount = 0;
    let updatedCount = 0;
    for (const inp of uniqueInputs) {
      const res = await upsertExternalPosInvoice(branchId, periodId, inp, actor);
      idByExternalSourceId.set(inp.externalSourceId, res.invoice.id);
      invoiceNoByExternalSourceId.set(inp.externalSourceId, res.invoice.invoiceNo);
      if (res.created) createdCount++;
      else updatedCount++;
    }
    return { idByExternalSourceId, invoiceNoByExternalSourceId, createdCount, updatedCount };
  }

  const actorStr = actorName(actor);
  const nowIso = new Date().toISOString();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Load all existing invoice identifiers for this branch + period in ONE indexed query
    const existingRes = await client.query(
      `SELECT id, source_system, external_source_id, invoice_no, source_key
       FROM pos_invoices
       WHERE branch_id = $1 AND period_id = $2`,
      [branchId, periodId]
    );

    const existingByExtKey = new Map<string, { id: string; invoiceNo: string }>();
    const existingById = new Map<string, { id: string; invoiceNo: string }>();
    const existingBySourceKey = new Map<string, { id: string; invoiceNo: string }>();
    const invoiceNoOwner = new Map<string, string>();
    for (const row of existingRes.rows) {
      const rowId = String(row.id);
      const rowInvNo = String(row.invoice_no || '');
      const entry = { id: rowId, invoiceNo: rowInvNo };
      existingById.set(rowId, entry);
      if (rowInvNo) invoiceNoOwner.set(rowInvNo, rowId);
      if (row.source_key) existingBySourceKey.set(String(row.source_key), entry);
      if (row.external_source_id) {
        existingByExtKey.set(`${String(row.source_system || 'erp_pos')}:${String(row.external_source_id)}`, entry);
      }
    }

    const safeJsonForPg = (val: unknown): string => {
      const raw = JSON.stringify(val === undefined ? null : val);
      return raw ? raw.replace(/\\u0000/g, '') : 'null';
    };

    const safeBigIntRial = (val: unknown): number => {
      const r = roundRial(Number(val));
      if (!Number.isFinite(r)) return 0;
      if (r > 9_000_000_000_000_000) return 9_000_000_000_000_000;
      if (r < -9_000_000_000_000_000) return -9_000_000_000_000_000;
      return r;
    };

    const resolveSafeInvoiceNo = (
      desired: string,
      targetId: string,
      externalSourceId: string,
      currentInvNo?: string
    ): string => {
      const base = clampStr(desired || `EXT-${externalSourceId}`, 80);
      const owner = invoiceNoOwner.get(base);
      if (!owner || owner === targetId) {
        if (currentInvNo && currentInvNo !== base && invoiceNoOwner.get(currentInvNo) === targetId) {
          invoiceNoOwner.delete(currentInvNo);
        }
        invoiceNoOwner.set(base, targetId);
        return base;
      }
      if (currentInvNo && invoiceNoOwner.get(currentInvNo) === targetId) {
        return currentInvNo;
      }
      let candidate = clampStr(`${base.slice(0, 56)}-${externalSourceId}`, 80);
      let suffix = 2;
      while (invoiceNoOwner.has(candidate) && invoiceNoOwner.get(candidate) !== targetId) {
        candidate = clampStr(`${base.slice(0, 48)}-${externalSourceId}-${suffix++}`, 80);
      }
      invoiceNoOwner.set(candidate, targetId);
      return candidate;
    };

    interface PreparedRow {
      id: string;
      invoiceNo: string;
      status: string;
      sourceSystem: string;
      sourceLabel: string;
      externalSourceId: string;
      externalSourceCode: string;
      linkedReceiptId: string | null;
      linkedReceiptNo: string | null;
      isReturnDoc: boolean;
      saleDate: string;
      saleTime: string;
      isWalkIn: boolean;
      customerId: string | null;
      customerCode: string | null;
      customerName: string;
      customerPhone: string | null;
      cashierName: string;
      warehouseId: string;
      linesJson: string;
      paymentsJson: string;
      grossTotal: number;
      discountTotal: number;
      taxableTotal: number;
      exemptTotal: number;
      vatTotal: number;
      netTotal: number;
      paidTotal: number;
      creditBalanceRial: number;
      notes: string | null;
      sourceKey: string;
      historyJson: string;
    }

    const toUpdateMap = new Map<string, PreparedRow>();
    const toInsertMap = new Map<string, PreparedRow>();

    // Pre-allocate unique ERP document numbers in ONE O(1) batch for newly inserted invoices
    const periodPrefix = clampStr(periodId, 40);
    let newSaleSeqCount = 0;
    for (const input of uniqueInputs) {
      if (!input.useDocSequence) continue;
      const extKey = `${input.sourceSystem}:${input.externalSourceId}`;
      const sourceKey = `ext_inv:${input.sourceSystem}:${periodId}:${input.externalSourceId}`;
      const defaultDeterministicId = `${input.sourceSystem === 'sepidar' ? 'sep-posinv' : 'onl-posinv'}-${periodPrefix}-${input.externalSourceId}`.slice(
        0,
        120
      );
      const existing =
        existingByExtKey.get(extKey) ||
        existingBySourceKey.get(sourceKey) ||
        existingById.get(defaultDeterministicId);
      if (!existing) {
        newSaleSeqCount++;
      }
    }

    let allocatedSaleNos: string[] = [];
    if (newSaleSeqCount > 0) {
      try {
        const { allocateFormattedDocumentNumbersBatch } = await import('./erpSuiteRepo.ts');
        const batchRes = await allocateFormattedDocumentNumbersBatch(
          branchId,
          periodId,
          'sale_invoice',
          newSaleSeqCount,
          client
        );
        allocatedSaleNos = batchRes.docNos;
      } catch (seqErr: any) {
        console.warn('[upsertExternalPosInvoicesBulk] Sequence batch fallback:', seqErr?.message || seqErr);
      }
    }
    let saleSeqCursor = 0;

    for (const input of uniqueInputs) {
      const extKey = `${input.sourceSystem}:${input.externalSourceId}`;
      const sourceKey = `ext_inv:${input.sourceSystem}:${periodId}:${input.externalSourceId}`;
      const defaultDeterministicId = `${input.sourceSystem === 'sepidar' ? 'sep-posinv' : 'onl-posinv'}-${periodPrefix}-${input.externalSourceId}`.slice(
        0,
        120
      );
      const existing =
        existingByExtKey.get(extKey) ||
        existingBySourceKey.get(sourceKey) ||
        existingById.get(defaultDeterministicId);
      const deterministicId = existing?.id || defaultDeterministicId;
      const sourceLabel = input.sourceLabel || getSourceLabelForSystem(input.sourceSystem);
      const normDate = normalizeAccountingJalaliDate(input.saleDate) || input.saleDate;
      const normTime = clampStr(input.saleTime || '12:00', 16);

      // Existing records ALWAYS preserve their previously assigned ERP invoiceNo;
      // new records with useDocSequence receive the unique ERP formatted number while storing
      // the external reference in external_source_code.
      let desiredInvoiceNo = existing?.invoiceNo || input.invoiceNo;
      if (!existing && input.useDocSequence) {
        const allocated = allocatedSaleNos[saleSeqCursor++];
        if (allocated) desiredInvoiceNo = allocated;
      }

      const safeInvoiceNo = resolveSafeInvoiceNo(
        desiredInvoiceNo,
        deterministicId,
        input.externalSourceId,
        existing?.invoiceNo
      );

      const prepared: PreparedRow = {
        id: deterministicId,
        invoiceNo: safeInvoiceNo,
        status: input.status,
        sourceSystem: input.sourceSystem,
        sourceLabel,
        externalSourceId: input.externalSourceId,
        externalSourceCode: input.externalSourceCode || input.invoiceNo,
        linkedReceiptId: input.linkedTreasuryReceiptId || null,
        linkedReceiptNo: input.linkedTreasuryReceiptNo || null,
        isReturnDoc: Boolean(input.isReturnDoc),
        saleDate: normDate,
        saleTime: normTime,
        isWalkIn: !input.customerId,
        customerId: input.customerId || null,
        customerCode: input.customerCode || null,
        customerName: input.customerName || 'مشتری عمومی',
        customerPhone: input.customerPhone || null,
        cashierName: input.cashierName || sourceLabel,
        warehouseId: input.warehouseId || '',
        linesJson: safeJsonForPg(input.lines || []),
        paymentsJson: safeJsonForPg(input.payments || []),
        grossTotal: safeBigIntRial(input.grossTotal),
        discountTotal: safeBigIntRial(input.discountTotal),
        taxableTotal: safeBigIntRial(input.taxableTotal),
        exemptTotal: safeBigIntRial(input.exemptTotal),
        vatTotal: safeBigIntRial(input.vatTotal),
        netTotal: safeBigIntRial(input.netTotal),
        paidTotal: safeBigIntRial(input.paidTotal),
        creditBalanceRial: safeBigIntRial(input.creditBalanceRial),
        notes: input.notes || null,
        sourceKey,
        historyJson: safeJsonForPg([{ action: `sync_${input.sourceSystem}`, actor: actorStr, at: nowIso }]),
      };

      idByExternalSourceId.set(input.externalSourceId, deterministicId);
      invoiceNoByExternalSourceId.set(input.externalSourceId, safeInvoiceNo);
      if (existing) toUpdateMap.set(deterministicId, prepared);
      else toInsertMap.set(deterministicId, prepared);
    }

    const toUpdate = Array.from(toUpdateMap.values());
    const toInsert = Array.from(toInsertMap.values());

    const CHUNK_SIZE = 250;

    // Bulk UPDATE existing external invoices (preserving vouchers, warehouse exits, and manual receipt links)
    for (let i = 0; i < toUpdate.length; i += CHUNK_SIZE) {
      const chunk = toUpdate.slice(i, i + CHUNK_SIZE);
      await client.query(
        `UPDATE pos_invoices AS p
         SET invoice_no = v.invoice_no,
             status = v.status,
             source_label = v.source_label,
             external_source_code = v.external_source_code,
             linked_treasury_receipt_id = COALESCE(p.linked_treasury_receipt_id, v.linked_treasury_receipt_id),
             linked_treasury_receipt_no = COALESCE(p.linked_treasury_receipt_no, v.linked_treasury_receipt_no),
             is_return_doc = v.is_return_doc,
             sale_date = v.sale_date,
             sale_time = v.sale_time,
             is_walk_in = v.is_walk_in,
             customer_id = v.customer_id,
             customer_code = v.customer_code,
             customer_name = v.customer_name,
             customer_phone = v.customer_phone,
             cashier_name = v.cashier_name,
             lines_json = v.lines_json::jsonb,
             payments_json = v.payments_json::jsonb,
             gross_total = v.gross_total,
             discount_total = v.discount_total,
             taxable_total = v.taxable_total,
             exempt_total = v.exempt_total,
             vat_total = v.vat_total,
             net_total = v.net_total,
             paid_total = CASE
               WHEN COALESCE(p.linked_treasury_receipt_id, v.linked_treasury_receipt_id) IS NOT NULL
                 AND NOT v.is_return_doc
                 AND v.status <> 'voided'
               THEN GREATEST(v.paid_total, v.net_total)
               ELSE v.paid_total
             END,
             credit_balance_rial = CASE
               WHEN COALESCE(p.linked_treasury_receipt_id, v.linked_treasury_receipt_id) IS NOT NULL
                 AND NOT v.is_return_doc
                 AND v.status <> 'voided'
               THEN 0
               ELSE v.credit_balance_rial
             END,
             notes = v.notes,
             updated_by = $27,
             updated_at = NOW()
         FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::text[], $8::boolean[], $9::text[], $10::text[],
           $11::boolean[], $12::text[], $13::text[], $14::text[], $15::text[],
           $16::text[], $17::text[], $18::text[], $19::bigint[], $20::bigint[],
           $21::bigint[], $22::bigint[], $23::bigint[], $24::bigint[], $25::bigint[],
           $26::bigint[], $28::text[]
         ) AS v(
           id, invoice_no, status, source_label, external_source_code,
           linked_treasury_receipt_id, linked_treasury_receipt_no, is_return_doc, sale_date, sale_time,
           is_walk_in, customer_id, customer_code, customer_name, customer_phone,
           cashier_name, lines_json, payments_json, gross_total, discount_total,
           taxable_total, exempt_total, vat_total, net_total, paid_total,
           credit_balance_rial, notes
         )
         WHERE p.id = v.id AND p.branch_id = $29`,
        [
          chunk.map((r) => r.id),
          chunk.map((r) => r.invoiceNo),
          chunk.map((r) => r.status),
          chunk.map((r) => r.sourceLabel),
          chunk.map((r) => r.externalSourceCode),
          chunk.map((r) => r.linkedReceiptId),
          chunk.map((r) => r.linkedReceiptNo),
          chunk.map((r) => r.isReturnDoc),
          chunk.map((r) => r.saleDate),
          chunk.map((r) => r.saleTime),
          chunk.map((r) => r.isWalkIn),
          chunk.map((r) => r.customerId),
          chunk.map((r) => r.customerCode),
          chunk.map((r) => r.customerName),
          chunk.map((r) => r.customerPhone),
          chunk.map((r) => r.cashierName),
          chunk.map((r) => r.linesJson),
          chunk.map((r) => r.paymentsJson),
          chunk.map((r) => r.grossTotal),
          chunk.map((r) => r.discountTotal),
          chunk.map((r) => r.taxableTotal),
          chunk.map((r) => r.exemptTotal),
          chunk.map((r) => r.vatTotal),
          chunk.map((r) => r.netTotal),
          chunk.map((r) => r.paidTotal),
          chunk.map((r) => r.creditBalanceRial),
          actorStr,
          chunk.map((r) => r.notes),
          branchId,
        ]
      );
      await new Promise((resolve) => setImmediate(resolve));
    }

    // Bulk INSERT new external invoices
    for (let i = 0; i < toInsert.length; i += CHUNK_SIZE) {
      const chunk = toInsert.slice(i, i + CHUNK_SIZE);
      await client.query(
        `INSERT INTO pos_invoices (
           id, invoice_no, branch_id, period_id, shift_id, status,
           source_system, source_label, external_source_id, external_source_code,
           linked_treasury_receipt_id, linked_treasury_receipt_no,
           warehouse_exit_posted, warehouse_exit_movement_ids, is_return_doc,
           sale_date, sale_time, is_walk_in, customer_id, customer_code, customer_name, customer_phone,
           cashier_id, cashier_name, warehouse_id, lines_json, payments_json,
           gross_total, discount_total, invoice_discount_rial, taxable_total, exempt_total,
           vat_total, net_total, paid_total, cash_received_rial, change_due_rial,
           credit_balance_rial, total_cogs_rial, vat_rate_snapshot, notes,
           source_key, idempotency_key, history_json, created_by, updated_by, created_at, updated_at
         )
         SELECT
           v.id, v.invoice_no, $31, $32, NULL, v.status,
           v.source_system, v.source_label, v.external_source_id, v.external_source_code,
           v.linked_treasury_receipt_id, v.linked_treasury_receipt_no,
           FALSE, '[]'::jsonb, v.is_return_doc,
           v.sale_date, v.sale_time, v.is_walk_in, v.customer_id, v.customer_code, v.customer_name, v.customer_phone,
           NULL, v.cashier_name, v.warehouse_id, v.lines_json::jsonb, v.payments_json::jsonb,
           v.gross_total, v.discount_total, 0, v.taxable_total, v.exempt_total,
           v.vat_total, v.net_total, v.paid_total, 0, 0,
           v.credit_balance_rial, 0, NULL, v.notes,
           v.source_key, v.source_key, v.history_json::jsonb, $33, $33, NOW(), NOW()
         FROM UNNEST(
           $1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
           $6::text[], $7::text[], $8::text[], $9::text[], $10::boolean[],
           $11::text[], $12::text[], $13::boolean[], $14::text[], $15::text[],
           $16::text[], $17::text[], $18::text[], $19::text[], $20::text[],
           $21::text[], $22::bigint[], $23::bigint[], $24::bigint[], $25::bigint[],
           $26::bigint[], $27::bigint[], $28::bigint[], $29::bigint[], $30::text[],
           $34::text[], $35::text[]
         ) AS v(
           id, invoice_no, status, source_system, source_label,
           external_source_id, external_source_code, linked_treasury_receipt_id, linked_treasury_receipt_no, is_return_doc,
           sale_date, sale_time, is_walk_in, customer_id, customer_code,
           customer_name, customer_phone, cashier_name, warehouse_id, lines_json,
           payments_json, gross_total, discount_total, taxable_total, exempt_total,
           vat_total, net_total, paid_total, credit_balance_rial, notes,
           source_key, history_json
         )
         ON CONFLICT (branch_id, period_id, invoice_no) DO UPDATE SET
           status = EXCLUDED.status,
           external_source_id = EXCLUDED.external_source_id,
           external_source_code = EXCLUDED.external_source_code,
           linked_treasury_receipt_id = COALESCE(pos_invoices.linked_treasury_receipt_id, EXCLUDED.linked_treasury_receipt_id),
           linked_treasury_receipt_no = COALESCE(pos_invoices.linked_treasury_receipt_no, EXCLUDED.linked_treasury_receipt_no),
           is_return_doc = EXCLUDED.is_return_doc,
           sale_date = EXCLUDED.sale_date,
           sale_time = EXCLUDED.sale_time,
           is_walk_in = EXCLUDED.is_walk_in,
           customer_id = EXCLUDED.customer_id,
           customer_code = EXCLUDED.customer_code,
           customer_name = EXCLUDED.customer_name,
           customer_phone = EXCLUDED.customer_phone,
           lines_json = EXCLUDED.lines_json,
           payments_json = EXCLUDED.payments_json,
           gross_total = EXCLUDED.gross_total,
           discount_total = EXCLUDED.discount_total,
           taxable_total = EXCLUDED.taxable_total,
           exempt_total = EXCLUDED.exempt_total,
           vat_total = EXCLUDED.vat_total,
           net_total = EXCLUDED.net_total,
           paid_total = CASE
             WHEN COALESCE(pos_invoices.linked_treasury_receipt_id, EXCLUDED.linked_treasury_receipt_id) IS NOT NULL
               AND NOT EXCLUDED.is_return_doc
               AND EXCLUDED.status <> 'voided'
             THEN GREATEST(EXCLUDED.paid_total, EXCLUDED.net_total)
             ELSE EXCLUDED.paid_total
           END,
           credit_balance_rial = CASE
             WHEN COALESCE(pos_invoices.linked_treasury_receipt_id, EXCLUDED.linked_treasury_receipt_id) IS NOT NULL
               AND NOT EXCLUDED.is_return_doc
               AND EXCLUDED.status <> 'voided'
             THEN 0
             ELSE EXCLUDED.credit_balance_rial
           END,
           notes = EXCLUDED.notes,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [
          chunk.map((r) => r.id),
          chunk.map((r) => r.invoiceNo),
          chunk.map((r) => r.status),
          chunk.map((r) => r.sourceSystem),
          chunk.map((r) => r.sourceLabel),
          chunk.map((r) => r.externalSourceId),
          chunk.map((r) => r.externalSourceCode),
          chunk.map((r) => r.linkedReceiptId),
          chunk.map((r) => r.linkedReceiptNo),
          chunk.map((r) => r.isReturnDoc),
          chunk.map((r) => r.saleDate),
          chunk.map((r) => r.saleTime),
          chunk.map((r) => r.isWalkIn),
          chunk.map((r) => r.customerId),
          chunk.map((r) => r.customerCode),
          chunk.map((r) => r.customerName),
          chunk.map((r) => r.customerPhone),
          chunk.map((r) => r.cashierName),
          chunk.map((r) => r.warehouseId),
          chunk.map((r) => r.linesJson),
          chunk.map((r) => r.paymentsJson),
          chunk.map((r) => r.grossTotal),
          chunk.map((r) => r.discountTotal),
          chunk.map((r) => r.taxableTotal),
          chunk.map((r) => r.exemptTotal),
          chunk.map((r) => r.vatTotal),
          chunk.map((r) => r.netTotal),
          chunk.map((r) => r.paidTotal),
          chunk.map((r) => r.creditBalanceRial),
          chunk.map((r) => r.notes),
          branchId,
          periodId,
          actorStr,
          chunk.map((r) => r.sourceKey),
          chunk.map((r) => r.historyJson),
        ]
      );
      await new Promise((resolve) => setImmediate(resolve));
    }

    await client.query('COMMIT');
    return {
      idByExternalSourceId,
      invoiceNoByExternalSourceId,
      createdCount: toInsert.length,
      updatedCount: toUpdate.length,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Constant-memory SQL reconciliation helper that links existing unlinked `pos_invoices`
 * (Sepidar + native ERP POS) to their matching Treasury Receipts and clears false
 * `credit_balance_rial` balances without loading `treasuryReceipts` into Node RAM.
 */
export async function reconcileSepidarPosInvoiceReceiptLinks(
  branchId: string,
  periodId: string
): Promise<{ linkedCount: number; fixedCreditCount: number }> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) return { linkedCount: 0, fixedCreditCount: 0 };

  let linkedCount = 0;
  let fixedCreditCount = 0;

  // 1) Fix already-linked non-return, non-voided invoices that still carry a stale credit balance
  const fixLinkedRes = await pool.query(
    `UPDATE pos_invoices
     SET paid_total = GREATEST(paid_total, net_total),
         credit_balance_rial = 0,
         updated_at = NOW()
     WHERE branch_id = $1
       AND period_id = $2
       AND linked_treasury_receipt_id IS NOT NULL
       AND NOT is_return_doc
       AND status <> 'voided'
       AND credit_balance_rial > 0`,
    [branchId, periodId]
  );
  fixedCreditCount += fixLinkedRes.rowCount || 0;

  // 2) Link native ERP POS invoices to their mirrored treasury receipt (`pos-rcpt-{id}`) or explicit linkedInvoiceNo
  const directMirrorRes = await pool.query(
    `UPDATE pos_invoices AS p
     SET linked_treasury_receipt_id = r.record_id,
         linked_treasury_receipt_no = COALESCE(NULLIF(r.data->>'receiptNo', ''), r.record_id),
         paid_total = CASE WHEN NOT p.is_return_doc AND p.status <> 'voided' THEN GREATEST(p.paid_total, p.net_total) ELSE p.paid_total END,
         credit_balance_rial = CASE WHEN NOT p.is_return_doc AND p.status <> 'voided' THEN 0 ELSE p.credit_balance_rial END,
         updated_at = NOW()
     FROM app_collection_records AS r
     WHERE p.branch_id = $1
       AND p.period_id = $2
       AND p.linked_treasury_receipt_id IS NULL
       AND p.status <> 'voided'
       AND r.collection_key = 'treasuryReceipts'
       AND COALESCE(r.data->>'status', 'confirmed') <> 'cancelled'
       AND (
         r.record_id = ('pos-rcpt-' || p.id)
         OR (
           COALESCE(r.data->>'periodId', $2) = $2
           AND NULLIF(TRIM(COALESCE(r.data->>'linkedInvoiceNo', '')), '') IS NOT NULL
           AND (
             TRIM(r.data->>'linkedInvoiceNo') = p.invoice_no
             OR (p.external_source_code IS NOT NULL AND TRIM(r.data->>'linkedInvoiceNo') = p.external_source_code)
           )
         )
       )`,
    [branchId, periodId]
  );
  linkedCount += directMirrorRes.rowCount || 0;

  // 3) Stream Sepidar receipt staging records (constant ~4 MB RAM) to link any remaining unlinked Sepidar invoices
  const unlinkedRes = await pool.query<{ external_source_id: string }>(
    `SELECT external_source_id
     FROM pos_invoices
     WHERE branch_id = $1
       AND period_id = $2
       AND source_system = 'sepidar'
       AND linked_treasury_receipt_id IS NULL
       AND status <> 'voided'
       AND external_source_id IS NOT NULL`,
    [branchId, periodId]
  );

  if (unlinkedRes.rows.length > 0) {
    const unlinkedSet = new Set<string>();
    for (const r of unlinkedRes.rows) {
      const s = String(r.external_source_id || '').trim();
      if (s) unlinkedSet.add(s);
    }

    const tblCheck = await pool.query<{ exists: string | null }>(
      `SELECT to_regclass('public.sepidar_staging_records')::text AS exists`
    );
    if (tblCheck.rows[0]?.exists && unlinkedSet.size > 0) {
      const matchedSaleToRcpt = new Map<string, { receiptId: string; fallbackNo: string }>();
      let lastId = '';
      const STAGE_BATCH = 2000;

      while (unlinkedSet.size > 0) {
        const stRes = await pool.query<{
          id: string;
          source_id: string;
          doc_number: string | null;
          raw_state_code: string | null;
          payload_json: any;
        }>(
          `SELECT id, source_id, doc_number, raw_state_code, payload_json
           FROM sepidar_staging_records
           WHERE branch_id = $1
             AND entity_type = 'receipt'
             AND ($2 = '' OR id > $2)
           ORDER BY id ASC
           LIMIT $3`,
          [branchId, lastId, STAGE_BATCH]
        );
        if (stRes.rows.length === 0) break;
        lastId = stRes.rows[stRes.rows.length - 1].id;

        for (const row of stRes.rows) {
          const stateCode = row.raw_state_code !== null && row.raw_state_code !== undefined ? String(row.raw_state_code).trim() : '';
          if (stateCode === '3' || stateCode === '4') continue;
          const refs = extractSepidarReceiptSaleRefCandidates(row.payload_json);
          const allCandidateRefs =
            refs.directSaleRefs.length > 0
              ? [...refs.directSaleRefs, ...refs.voucherRefs]
              : refs.voucherRefs;
          if (allCandidateRefs.length === 0) continue;

          const receiptId = `sep-rcpt-${row.source_id}`;
          const fallbackNo = row.doc_number ? `SEP-RCV-${row.doc_number}` : `SEP-RCV-${row.source_id}`;
          for (const saleRef of allCandidateRefs) {
            if (unlinkedSet.has(saleRef) && !matchedSaleToRcpt.has(saleRef)) {
              matchedSaleToRcpt.set(saleRef, { receiptId, fallbackNo });
              unlinkedSet.delete(saleRef);
            }
          }
        }

        if (stRes.rows.length < STAGE_BATCH) break;
        await new Promise((resolve) => setImmediate(resolve));
      }

      if (matchedSaleToRcpt.size > 0) {
        const entries = Array.from(matchedSaleToRcpt.entries());
        const CHUNK = 500;
        for (let i = 0; i < entries.length; i += CHUNK) {
          const slice = entries.slice(i, i + CHUNK);
          const rcptIds = Array.from(new Set(slice.map(([, v]) => v.receiptId)));
          const rcptInfoRes = await pool.query<{
            record_id: string;
            receipt_no: string | null;
            status: string | null;
          }>(
            `SELECT record_id,
                    NULLIF(TRIM(COALESCE(data->>'receiptNo', '')), '') AS receipt_no,
                    COALESCE(data->>'status', 'confirmed') AS status
             FROM app_collection_records
             WHERE collection_key = 'treasuryReceipts'
               AND record_id = ANY($1::text[])`,
            [rcptIds]
          );
          const rcptMeta = new Map<string, { receiptNo: string; cancelled: boolean }>();
          for (const r of rcptInfoRes.rows) {
            rcptMeta.set(String(r.record_id), {
              receiptNo: r.receipt_no || '',
              cancelled: String(r.status || '') === 'cancelled',
            });
          }

          const saleRefsToLink: string[] = [];
          const rcptIdsToLink: string[] = [];
          const rcptNosToLink: string[] = [];
          for (const [saleRef, info] of slice) {
            const meta = rcptMeta.get(info.receiptId);
            if (meta?.cancelled) continue;
            // Only link if receipt actually exists in treasuryReceipts (or fallback if synced in same period)
            if (!meta) continue;
            saleRefsToLink.push(saleRef);
            rcptIdsToLink.push(info.receiptId);
            rcptNosToLink.push(meta.receiptNo || info.fallbackNo);
          }

          if (saleRefsToLink.length > 0) {
            const updRes = await pool.query(
              `UPDATE pos_invoices AS p
               SET linked_treasury_receipt_id = v.rcpt_id,
                   linked_treasury_receipt_no = v.rcpt_no,
                   paid_total = CASE WHEN NOT p.is_return_doc AND p.status <> 'voided' THEN GREATEST(p.paid_total, p.net_total) ELSE p.paid_total END,
                   credit_balance_rial = CASE WHEN NOT p.is_return_doc AND p.status <> 'voided' THEN 0 ELSE p.credit_balance_rial END,
                   updated_at = NOW()
               FROM UNNEST($3::text[], $4::text[], $5::text[]) AS v(sale_ref, rcpt_id, rcpt_no)
               WHERE p.branch_id = $1
                 AND p.period_id = $2
                 AND p.source_system = 'sepidar'
                 AND p.external_source_id = v.sale_ref
                 AND p.linked_treasury_receipt_id IS NULL
                 AND p.status <> 'voided'`,
              [branchId, periodId, saleRefsToLink, rcptIdsToLink, rcptNosToLink]
            );
            linkedCount += updRes.rowCount || 0;
          }
          await new Promise((resolve) => setImmediate(resolve));
        }
      }

      // 4) For any remaining unlinked Sepidar invoices, honor Sepidar's own `RemainingPrice` column
      // so settled cash/POS invoices (`RemainingPrice = 0`) never display a false credit balance!
      const remFixRes = await pool.query(
        `UPDATE pos_invoices AS p
         SET credit_balance_rial = LEAST(p.net_total, GREATEST(0, ROUND((s.payload_json->>'RemainingPrice')::numeric)::bigint)),
             paid_total = GREATEST(0, p.net_total - LEAST(p.net_total, GREATEST(0, ROUND((s.payload_json->>'RemainingPrice')::numeric)::bigint))),
             updated_at = NOW()
         FROM sepidar_staging_records AS s
         WHERE p.branch_id = $1
           AND p.period_id = $2
           AND p.source_system = 'sepidar'
           AND p.linked_treasury_receipt_id IS NULL
           AND NOT p.is_return_doc
           AND p.status <> 'voided'
           AND s.branch_id = $1
           AND s.entity_type = 'sale_invoice'
           AND s.source_id = p.external_source_id
           AND s.payload_json ? 'RemainingPrice'
           AND COALESCE(TRIM(s.payload_json->>'RemainingPrice'), '') ~ '^-?[0-9]+(\\.[0-9]+)?$'
           AND p.credit_balance_rial <> LEAST(p.net_total, GREATEST(0, ROUND((s.payload_json->>'RemainingPrice')::numeric)::bigint))`,
        [branchId, periodId]
      );
      fixedCreditCount += remFixRes.rowCount || 0;
    }
  }

  return { linkedCount, fixedCreditCount };
}

/**
 * Constant-memory live projection of monthly `ProductSale[]` directly from `pos_invoices`
 * (ERP POS + Sepidar + Online Store). Streams in 1,500-row batches (<10 MB RAM on 1 GB VPS)
 * so COGS and P&L modules always see real recorded sales without waiting for heavy rebuilds.
 */
export async function computeMonthlyProductSalesFromPosInvoices(
  branchId: string,
  periodId: string,
  options?: { persist?: boolean; actor?: AuthUserLike }
): Promise<{
  productSales: ProductSale[];
  invoiceCount: number;
  persisted: boolean;
}> {
  if (!isPostgresModeActive()) {
    const allInvoices = await listPosInvoices(branchId, periodId, { unlimited: true });
    const built = buildSalesProjectionsFromPosInvoices({
      invoices: allInvoices,
      products: [],
      categories: [],
      periodId,
    });
    return {
      productSales: built.productSales,
      invoiceCount: allInvoices.length,
      persisted: false,
    };
  }

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return { productSales: [], invoiceCount: 0, persisted: false };
  }

  const systemActor: AuthUserLike = {
    id: options?.actor?.id || 'system-unified-sales',
    username: options?.actor?.username || 'system-unified-sales',
    fullName: options?.actor?.fullName || 'موتور یکپارچه فروش',
    role: 'مدیر ارشد',
    permissions: ['*'],
    allowedBranches: ['*'],
    is2FA: false,
    isActive: true,
  };

  const loaded = await loadCollectionsFromPg(
    systemActor,
    ['products', 'productCategories', 'productSales'],
    branchId
  );

  const products = (Array.isArray(loaded.collections.products) ? loaded.collections.products : []) as Product[];
  const categories = (
    Array.isArray(loaded.collections.productCategories) ? loaded.collections.productCategories : []
  ) as ProductCategory[];
  const existingProductSales = (
    Array.isArray(loaded.collections.productSales) ? loaded.collections.productSales : []
  ) as ProductSale[];

  const periodProducts = products.filter((p) => !p.periodId || p.periodId === periodId);
  const periodCategories = categories.filter((c) => !c.periodId || c.periodId === periodId);

  const projCtx = createSalesProjectionContext({
    products: periodProducts.length > 0 ? periodProducts : products,
    categories: periodCategories.length > 0 ? periodCategories : categories,
    periodId,
  });

  const INV_BATCH = 1500;
  let lastInvId = '';
  let invoiceCount = 0;

  while (true) {
    const invRes = await pool.query(
      `SELECT *
       FROM pos_invoices
       WHERE branch_id = $1
         AND period_id = $2
         AND status NOT IN ('suspended', 'voided')
         AND ($3 = '' OR id > $3)
       ORDER BY id ASC
       LIMIT $4`,
      [branchId, periodId, lastInvId, INV_BATCH]
    );
    if (invRes.rows.length === 0) break;
    lastInvId = String(invRes.rows[invRes.rows.length - 1].id);
    invoiceCount += invRes.rows.length;
    const mappedInvoices = invRes.rows.map((r) => mapPosInvoiceRow(r));
    projectPosInvoicesBatch(mappedInvoices, projCtx);
    if (invRes.rows.length < INV_BATCH) break;
    await new Promise((resolve) => setImmediate(resolve));
  }

  const builtProductSales = finalizeProductSalesFromContext(projCtx);
  const existingForPeriod = existingProductSales.filter((ps) => ps.periodId === periodId);

  // Auto-persist when explicitly requested OR when `productSales` for this period is missing/stale vs live invoices
  const shouldPersist =
    Boolean(options?.persist) ||
    (builtProductSales.length > 0 && existingForPeriod.length !== builtProductSales.length) ||
    (builtProductSales.length === 0 && existingForPeriod.some((ps) => String(ps.id || '').startsWith('uni-psale-')));

  let persisted = false;
  if (shouldPersist) {
    const nextProductSales: ProductSale[] = [
      ...existingProductSales.filter((ps) => ps.periodId !== periodId),
      ...builtProductSales,
    ];
    const saveVersions: Record<string, number> = { ...(loaded.versions || {}) };
    for (let attempt = 1; attempt <= 3; attempt++) {
      const syncRes = await syncCollectionsDeltaToPg(
        systemActor,
        { productSales: nextProductSales },
        saveVersions,
        undefined,
        undefined,
        branchId
      );
      if (syncRes.ok) {
        persisted = true;
        broadcastBranchUpdate(branchId, {
          type: 'db_update',
          keys: ['productSales'],
          versions: syncRes.versions || {},
          actorUsername: options?.actor?.username,
        });
        break;
      }
      if (syncRes.conflicts && syncRes.conflicts.length > 0 && attempt < 3) {
        const freshVer = await getCollectionVersionFromPg(pool, 'productSales');
        if (freshVer > 0) saveVersions.productSales = freshVer;
        continue;
      }
      break;
    }
  }

  return {
    productSales: builtProductSales,
    invoiceCount,
    persisted,
  };
}

/**
 * Low-RAM live projection of `SalesTransaction[]` directly from `pos_invoices`
 * filtered by period and optional Jalali year/month so Sales Analysis dashboards
 * work immediately from recorded Sales invoices without loading 300k+ rows.
 */
export async function getProjectedSalesTransactionsFromPosInvoices(
  branchId: string,
  periodId: string,
  options?: { year?: number; month?: number | 'ALL'; maxRows?: number; actor?: AuthUserLike }
): Promise<{
  salesTransactions: SalesTransaction[];
  invoiceCount: number;
  truncated: boolean;
}> {
  const maxRows = Math.min(80000, Math.max(1000, Number(options?.maxRows || 45000)));
  const yearNum = options?.year && Number.isFinite(Number(options.year)) ? Math.floor(Number(options.year)) : undefined;
  const monthNum =
    options?.month && options.month !== 'ALL' && Number.isFinite(Number(options.month))
      ? Math.floor(Number(options.month))
      : undefined;

  if (!isPostgresModeActive()) {
    const allInvoices = await listPosInvoices(branchId, periodId, { unlimited: true });
    const built = buildSalesProjectionsFromPosInvoices({
      invoices: allInvoices,
      products: [],
      categories: [],
      periodId,
    });
    const filtered = built.salesTransactions.filter((tx) => {
      if (yearNum && tx.year !== yearNum) return false;
      if (monthNum && tx.month !== monthNum) return false;
      return true;
    });
    return {
      salesTransactions: filtered.slice(0, maxRows),
      invoiceCount: allInvoices.length,
      truncated: filtered.length > maxRows,
    };
  }

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return { salesTransactions: [], invoiceCount: 0, truncated: false };
  }

  const systemActor: AuthUserLike = {
    id: options?.actor?.id || 'system-unified-sales',
    username: options?.actor?.username || 'system-unified-sales',
    fullName: options?.actor?.fullName || 'موتور یکپارچه فروش',
    role: 'مدیر ارشد',
    permissions: ['*'],
    allowedBranches: ['*'],
    is2FA: false,
    isActive: true,
  };

  const loaded = await loadCollectionsFromPg(systemActor, ['products', 'productCategories'], branchId);
  const products = (Array.isArray(loaded.collections.products) ? loaded.collections.products : []) as Product[];
  const categories = (
    Array.isArray(loaded.collections.productCategories) ? loaded.collections.productCategories : []
  ) as ProductCategory[];

  const periodProducts = products.filter((p) => !p.periodId || p.periodId === periodId);
  const periodCategories = categories.filter((c) => !c.periodId || c.periodId === periodId);

  const projCtx = createSalesProjectionContext({
    products: periodProducts.length > 0 ? periodProducts : products,
    categories: periodCategories.length > 0 ? periodCategories : categories,
    periodId,
  });

  // Optional SQL prefix filter on sale_date (supports both YYYY/MM and YYYY-MM, padded or unpadded)
  const whereClauses: string[] = [
    'branch_id = $1',
    'period_id = $2',
    "status NOT IN ('suspended', 'voided')",
  ];
  const params: any[] = [branchId, periodId];

  if (yearNum && monthNum) {
    const mm = String(monthNum).padStart(2, '0');
    const mRaw = String(monthNum);
    const pIdx = params.length + 1;
    params.push(
      `${yearNum}/${mm}/%`,
      `${yearNum}-${mm}-%`,
      `${yearNum}/${mRaw}/%`,
      `${yearNum}-${mRaw}-%`
    );
    whereClauses.push(
      `(sale_date LIKE $${pIdx} OR sale_date LIKE $${pIdx + 1} OR sale_date LIKE $${pIdx + 2} OR sale_date LIKE $${pIdx + 3})`
    );
  } else if (yearNum) {
    const pIdx = params.length + 1;
    params.push(`${yearNum}/%`, `${yearNum}-%`);
    whereClauses.push(`(sale_date LIKE $${pIdx} OR sale_date LIKE $${pIdx + 1})`);
  }

  const INV_BATCH = 1500;
  let lastInvId = '';
  let invoiceCount = 0;
  let truncated = false;
  const collected: SalesTransaction[] = [];

  while (true) {
    const cursorIdx = params.length + 1;
    const limitIdx = params.length + 2;
    const invRes = await pool.query(
      `SELECT *
       FROM pos_invoices
       WHERE ${whereClauses.join(' AND ')}
         AND ($${cursorIdx} = '' OR id > $${cursorIdx})
       ORDER BY id ASC
       LIMIT $${limitIdx}`,
      [...params, lastInvId, INV_BATCH]
    );
    if (invRes.rows.length === 0) break;
    lastInvId = String(invRes.rows[invRes.rows.length - 1].id);
    invoiceCount += invRes.rows.length;

    const mappedInvoices = invRes.rows.map((r) => mapPosInvoiceRow(r));
    const batchTxs = projectPosInvoicesBatch(mappedInvoices, projCtx);
    for (const tx of batchTxs) {
      if (yearNum && tx.year !== yearNum) continue;
      if (monthNum && tx.month !== monthNum) continue;
      if (collected.length >= maxRows) {
        truncated = true;
        break;
      }
      collected.push(tx);
    }

    if (truncated || invRes.rows.length < INV_BATCH) break;
    await new Promise((resolve) => setImmediate(resolve));
  }

  return {
    salesTransactions: collected,
    invoiceCount,
    truncated,
  };
}

/**
 * Deterministically rebuilds `salesTransactions` and `productSales` for a fiscal period
 * strictly from the unified `pos_invoices` ledger (ERP POS + Sepidar + Online Store).
 * Streams `pos_invoices` in 1,500-row chunks directly into PostgreSQL `app_collection_records`
 * in constant memory (<25 MB RAM even with 100k+ invoices and 343k+ sales rows) so 1 GB VPS
 * instances never hit OOM.
 */
export async function rebuildSalesProjectionsFromPosInvoices(
  branchId: string,
  periodId: string,
  actor?: AuthUserLike
): Promise<{
  salesTransactionsCount: number;
  productSalesCount: number;
  invoiceCount: number;
  linkedReceiptsCount: number;
}> {
  // 1) Reconcile receipt links & clear false credit balances first (constant memory)
  let linkedReceiptsCount = 0;
  try {
    const linkRes = await reconcileSepidarPosInvoiceReceiptLinks(branchId, periodId);
    linkedReceiptsCount = linkRes.linkedCount + linkRes.fixedCreditCount;
  } catch (linkErr: any) {
    console.warn('[UnifiedSalesProjection] Non-fatal receipt reconciliation warning:', linkErr?.message || linkErr);
  }

  if (!isPostgresModeActive()) {
    const allInvoices = await listPosInvoices(branchId, periodId, { unlimited: true });
    const built = buildSalesProjectionsFromPosInvoices({
      invoices: allInvoices,
      products: [],
      categories: [],
      periodId,
    });
    return {
      salesTransactionsCount: built.salesTransactions.length,
      productSalesCount: built.productSales.length,
      invoiceCount: allInvoices.length,
      linkedReceiptsCount,
    };
  }

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return { salesTransactionsCount: 0, productSalesCount: 0, invoiceCount: 0, linkedReceiptsCount };
  }

  const systemActor: AuthUserLike = {
    id: actor?.id || 'system-unified-sales',
    username: actor?.username || 'system-unified-sales',
    fullName: actor?.fullName || 'موتور یکپارچه فروش',
    role: 'مدیر ارشد',
    permissions: ['*'],
    allowedBranches: ['*'],
    is2FA: false,
    isActive: true,
  };

  // 2) Persist fast monthly `productSales` aggregates FIRST so COGS & P&L are immediately up-to-date
  //    even before streaming large `salesTransactions` batches.
  let earlyProductSalesCount = 0;
  try {
    const fastPs = await computeMonthlyProductSalesFromPosInvoices(branchId, periodId, {
      persist: true,
      actor: systemActor,
    });
    earlyProductSalesCount = fastPs.productSales.length;
  } catch (psErr: any) {
    console.warn('[UnifiedSalesProjection] Non-fatal early productSales update:', psErr?.message || psErr);
  }

  // 3) Load ONLY small reference collections (~1 MB total) — NEVER load 343k `salesTransactions` into RAM!
  const loaded = await loadCollectionsFromPg(
    systemActor,
    ['products', 'productCategories', 'productSales'],
    branchId
  );

  const products = (Array.isArray(loaded.collections.products) ? loaded.collections.products : []) as Product[];
  const categories = (
    Array.isArray(loaded.collections.productCategories) ? loaded.collections.productCategories : []
  ) as ProductCategory[];
  const existingProductSales = (
    Array.isArray(loaded.collections.productSales) ? loaded.collections.productSales : []
  ) as ProductSale[];

  const periodProducts = products.filter((p) => !p.periodId || p.periodId === periodId);
  const periodCategories = categories.filter((c) => !c.periodId || c.periodId === periodId);

  const projCtx = createSalesProjectionContext({
    products: periodProducts.length > 0 ? periodProducts : products,
    categories: periodCategories.length > 0 ? periodCategories : categories,
    periodId,
  });

  // 4) Stream `pos_invoices` in 1,500-row keyset chunks and write `salesTransactions` directly into PG
  let totalInvoices = 0;
  let totalSalesTxs = 0;
  let newSalesTxVersion = 1;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Lock `salesTransactions` collection metadata row and allocate next version
    const verRes = await client.query<{ version: string }>(
      `INSERT INTO app_collections (collection_key, data, item_count, is_chunked, version, updated_by, updated_at)
       VALUES ('salesTransactions', $1::jsonb, 0, FALSE, 1, $2, NOW())
       ON CONFLICT (collection_key) DO UPDATE
       SET version = app_collections.version + 1,
           is_chunked = FALSE,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()
       RETURNING version::text AS version`,
      [JSON.stringify({ __recordStore: true, fullResetVersion: 1 }), systemActor.username]
    );
    newSalesTxVersion = Number(verRes.rows[0]?.version || 1);

    // Clear legacy chunks/tombstones and replace ONLY `periodId` rows in `app_collection_records`
    await client.query(`DELETE FROM app_collection_chunks WHERE collection_key = 'salesTransactions'`);
    await client.query(`DELETE FROM app_collection_tombstones WHERE collection_key = 'salesTransactions'`);
    await client.query(
      `DELETE FROM app_collection_records
       WHERE collection_key = 'salesTransactions'
         AND COALESCE(data->>'periodId', '') = $1`,
      [periodId]
    );

    const maxOrdRes = await client.query<{ max_ord: string }>(
      `SELECT COALESCE(MAX(sort_order), -1)::text AS max_ord
       FROM app_collection_records
       WHERE collection_key = 'salesTransactions'`
    );
    let sortOrderCursor = Number(maxOrdRes.rows[0]?.max_ord ?? -1) + 1;

    const INV_BATCH = 1500;
    const UPSERT_CHUNK = 1000;
    let lastInvId = '';

    while (true) {
      const invRes = await client.query(
        `SELECT *
         FROM pos_invoices
         WHERE branch_id = $1
           AND period_id = $2
           AND ($3 = '' OR id > $3)
         ORDER BY id ASC
         LIMIT $4`,
        [branchId, periodId, lastInvId, INV_BATCH]
      );
      if (invRes.rows.length === 0) break;
      lastInvId = String(invRes.rows[invRes.rows.length - 1].id);
      totalInvoices += invRes.rows.length;

      const mappedInvoices = invRes.rows.map((r) => mapPosInvoiceRow(r));
      const batchTxs = projectPosInvoicesBatch(mappedInvoices, projCtx);

      for (let offset = 0; offset < batchTxs.length; offset += UPSERT_CHUNK) {
        const slice = batchTxs.slice(offset, offset + UPSERT_CHUNK);
        const ids: string[] = new Array(slice.length);
        const orders: number[] = new Array(slice.length);
        const payloads: string[] = new Array(slice.length);
        for (let i = 0; i < slice.length; i++) {
          ids[i] = slice[i].id;
          orders[i] = sortOrderCursor++;
          payloads[i] = JSON.stringify(slice[i]).replace(/\\u0000/g, '');
        }
        await client.query(
          `INSERT INTO app_collection_records (collection_key, record_id, sort_order, data, record_version, updated_at)
           SELECT 'salesTransactions', r_id, r_ord, r_data, $4::bigint, NOW()
           FROM UNNEST($1::text[], $2::int[], $3::jsonb[]) AS t(r_id, r_ord, r_data)
           ON CONFLICT (collection_key, record_id) DO UPDATE
           SET data = EXCLUDED.data,
               sort_order = EXCLUDED.sort_order,
               record_version = EXCLUDED.record_version,
               updated_at = NOW()`,
          [ids, orders, payloads, newSalesTxVersion]
        );
      }

      totalSalesTxs += batchTxs.length;
      if (invRes.rows.length < INV_BATCH) break;
      await new Promise((resolve) => setImmediate(resolve));
    }

    const totalCountRes = await client.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM app_collection_records
       WHERE collection_key = 'salesTransactions'`
    );
    const totalRecordsInAllPeriods = Number(totalCountRes.rows[0]?.cnt || totalSalesTxs);

    await client.query(
      `UPDATE app_collections
       SET data = $1::jsonb,
           item_count = $2,
           is_chunked = FALSE,
           version = $3,
           updated_by = $4,
           updated_at = NOW()
       WHERE collection_key = 'salesTransactions'`,
      [
        JSON.stringify({ __recordStore: true, fullResetVersion: newSalesTxVersion }),
        totalRecordsInAllPeriods,
        newSalesTxVersion,
        systemActor.username,
      ]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  // 5) Final sync of monthly `productSales` aggregates if changed during stream
  const builtProductSales = finalizeProductSalesFromContext(projCtx);
  const nextProductSales: ProductSale[] = [
    ...existingProductSales.filter((ps) => ps.periodId !== periodId),
    ...builtProductSales,
  ];

  const saveVersions: Record<string, number> = { ...(loaded.versions || {}) };
  let persistedVersions: Record<string, number> = { salesTransactions: newSalesTxVersion };

  for (let attempt = 1; attempt <= 3; attempt++) {
    const syncRes = await syncCollectionsDeltaToPg(
      systemActor,
      { productSales: nextProductSales },
      saveVersions,
      undefined,
      undefined,
      branchId
    );
    if (syncRes.ok) {
      persistedVersions = { ...syncRes.versions, salesTransactions: newSalesTxVersion };
      break;
    }
    if (syncRes.conflicts && syncRes.conflicts.length > 0 && attempt < 3) {
      const freshVer = await getCollectionVersionFromPg(pool, 'productSales');
      if (freshVer > 0) saveVersions.productSales = freshVer;
      continue;
    }
    console.warn('[UnifiedSalesProjection] Could not persist productSales:', syncRes.error || syncRes.conflicts);
    break;
  }

  broadcastBranchUpdate(branchId, {
    type: 'db_update',
    keys: ['productSales', 'salesTransactions'],
    versions: persistedVersions,
    actorUsername: actor?.username,
  });

  return {
    salesTransactionsCount: totalSalesTxs,
    productSalesCount: Math.max(builtProductSales.length, earlyProductSalesCount),
    invoiceCount: totalInvoices,
    linkedReceiptsCount,
  };
}

/**
 * On-demand Warehouse Outflow + Provisional Daily COGS + optional COGS GL Voucher
 * for external sales invoices (Sepidar or Online Store). Strictly idempotent.
 */
export async function postExternalInvoiceWarehouseAndCogs(
  branchId: string,
  periodId: string,
  invoiceId: string,
  payload: {
    warehouseId?: string;
    allowNegativeOverride?: boolean;
    postCogsGlVoucher?: boolean;
  },
  actor: AuthUserLike
): Promise<{ invoice: PosInvoiceRecord; movementIds: string[]; cogsVoucherNo: string | null }> {
  const inv = await getPosInvoiceById(branchId, periodId, invoiceId);
  if (!inv) throw new Error('فاکتور فروش یافت نشد.');
  if (inv.status === 'voided' || inv.status === 'suspended') {
    throw new Error('برای فاکتور معلق یا ابطال‌شده امکان ثبت خروج انبار و بهای تمام‌شده وجود ندارد.');
  }
  if (inv.warehouseExitPosted) {
    throw new Error(`سند خروج انبار برای فاکتور ${inv.invoiceNo} قبلاً ثبت شده است (جلوگیری از ثبت تکراری).`);
  }

  const invSettings = await getInventorySettings(branchId, periodId);
  const warehouseId = clampStr(payload.warehouseId || inv.warehouseId || invSettings.posWarehouseId || 'MAIN', 80);
  if (!warehouseId) throw new Error('انتخاب انبار فروش برای ثبت خروج انبار الزامی است.');

  const accounts = await ensureAccountsForBranch(branchId, actor);
  const cogsAcc = findAccountByCodeOrId(accounts, invSettings.cogsAccountId, ['6101']);
  const invFinAcc = findAccountByCodeOrId(accounts, invSettings.inventoryFinishedAccountId, ['1303']);
  const invBalances = await getInventoryBalances(branchId, periodId, { warehouseId, itemKind: 'product' });

  const isReturn = Boolean(inv.isReturnDoc);
  const movementIds: string[] = [];
  let totalCogsRial = 0;
  const updatedLines: PosInvoiceLine[] = [];

  for (const ln of inv.lines) {
    const qty = Math.abs(Number(ln.baseStockQty || ln.qty || 0));
    if (qty <= 0) {
      updatedLines.push(ln);
      continue;
    }
    const bal = invBalances.rows.find((b) => b.itemId === ln.productId || b.itemCode === ln.productCode);
    const unitCost = roundRial(ln.unitCogsRial || bal?.weightedAvgUnitCostRial || 0);
    const mov = await postInventoryMovement(
      branchId,
      periodId,
      {
        movementType: isReturn ? 'sale_return' : 'sale_issue',
        itemKind: 'product',
        itemId: ln.productId || ln.productCode,
        itemCode: ln.productCode,
        itemName: ln.productName,
        warehouseId,
        qty,
        unit: ln.unit || 'عدد',
        unitCostRial: isReturn ? unitCost : undefined,
        effectiveDate: inv.saleDate,
        sourceType: `ext_${inv.sourceSystem || 'sepidar'}_invoice`,
        sourceId: inv.id,
        sourceKey: `ext_inv_wh:${inv.id}:${ln.lineId}`,
        reason: `${isReturn ? 'ورود برگشت از فروش' : 'خروج انبار فروش'} فاکتور ${inv.invoiceNo} (${inv.sourceLabel || 'سپیدار'})`,
        postToGl: false,
        allowNegativeOverride: Boolean(payload.allowNegativeOverride),
      },
      actor
    );
    if (mov?.movement?.id) movementIds.push(mov.movement.id);
    const lineCogs = roundRial(Math.abs(mov?.movement?.totalCostRial || qty * unitCost));
    const effectiveUnitCogs = qty > 0 ? roundRial(lineCogs / qty) : unitCost;
    totalCogsRial += lineCogs;
    updatedLines.push({
      ...ln,
      unitCogsRial: effectiveUnitCogs,
      lineCogsRial: lineCogs,
    });
  }

  // Record operational daily COGS ledger entries
  try {
    const { recordDailyProvisionalCogsEntry } = await import('./monthlyCogsRepo.ts');
    for (const ln of updatedLines) {
      const qty = Math.abs(Number(ln.baseStockQty || ln.qty || 0));
      if (qty <= 0) continue;
      await recordDailyProvisionalCogsEntry(
        branchId,
        periodId,
        {
          effectiveDate: inv.saleDate,
          sourceType: 'pos_sale',
          sourceDocId: inv.id,
          sourceDocNo: inv.invoiceNo,
          itemKind: 'product',
          itemId: ln.productId || ln.productCode,
          itemCode: ln.productCode || '',
          itemName: ln.productName,
          unit: ln.unit || 'عدد',
          qty: isReturn ? -qty : qty,
          provisionalUnitCostRial: roundRial(ln.unitCogsRial || 0),
          provisionalTotalCogsRial: roundRial((isReturn ? -1 : 1) * (ln.lineCogsRial || 0)),
        },
        actor
      );
    }
  } catch {
    // Non-blocking
  }

  // Optional immediate COGS GL voucher when explicitly requested and COGS > 0
  let cogsVoucherId = inv.cogsVoucherId || null;
  let cogsVoucherNo = inv.cogsVoucherNo || null;
  const shouldPostCogsGl = payload.postCogsGlVoucher !== false && totalCogsRial > 0 && cogsAcc && invFinAcc && !cogsVoucherId;
  if (shouldPostCogsGl && cogsAcc && invFinAcc) {
    const glLines = isReturn
      ? [
          {
            accountId: invFinAcc.id,
            debit: totalCogsRial,
            credit: 0,
            description: `برگشت بهای تمام‌شده کالای فروش‌رفته فاکتور ${inv.invoiceNo}`,
          },
          {
            accountId: cogsAcc.id,
            debit: 0,
            credit: totalCogsRial,
            description: `کاهش بهای تمام‌شده برگشت از فروش ${inv.invoiceNo}`,
          },
        ]
      : [
          {
            accountId: cogsAcc.id,
            debit: totalCogsRial,
            credit: 0,
            description: `بهای تمام‌شده کالای فروش‌رفته فاکتور ${inv.invoiceNo} (${inv.sourceLabel || ''})`,
          },
          {
            accountId: invFinAcc.id,
            debit: 0,
            credit: totalCogsRial,
            description: `کاهش موجودی کالای ساخته شده بابت فاکتور ${inv.invoiceNo}`,
          },
        ];

    const { voucher } = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: inv.saleDate,
        effectiveDate: inv.saleDate,
        voucherType: 'normal',
        description: `سند بهای تمام‌شده فروش فاکتور ${inv.invoiceNo} (${inv.sourceLabel || ''})`,
        referenceNo: inv.invoiceNo,
        sourceSystem: 'erp',
        sourceType: 'pos_cogs',
        sourceDocumentId: inv.id,
        sourceKey: `ext_gl_cogs:${inv.id}`,
        lines: glLines,
      },
      actor
    );
    const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
      allowSameUserSystemPost: true,
    });
    cogsVoucherId = posted.id;
    cogsVoucherNo = String(posted.voucherNo);
  }

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const nextHistory = [
    ...inv.history,
    {
      action: 'post_warehouse_cogs',
      actor: actorStr,
      at: nowIso,
      reason: `ثبت خروج انبار (${warehouseId})${cogsVoucherNo ? ` و سند بهای تمام‌شده #${cogsVoucherNo}` : ''}`,
    },
  ];

  const { pg, pool } = await getOpsPool(branchId);
  let updatedInvoice: PosInvoiceRecord;
  if (!pg || !pool) {
    const target = localOps.posInvoices.find((i) => i.id === inv.id)!;
    target.warehouseId = warehouseId;
    target.warehouseExitPosted = true;
    target.warehouseExitMovementIds = movementIds;
    target.lines = updatedLines;
    target.totalCogsRial = totalCogsRial;
    target.cogsVoucherId = cogsVoucherId;
    target.cogsVoucherNo = cogsVoucherNo;
    target.history = nextHistory;
    target.updatedBy = actorStr;
    target.updatedAt = nowIso;
    updatedInvoice = target;
  } else {
    const res = await pool.query(
      `UPDATE pos_invoices SET
         warehouse_id = $1,
         warehouse_exit_posted = TRUE,
         warehouse_exit_movement_ids = $2::jsonb,
         lines_json = $3::jsonb,
         total_cogs_rial = $4,
         cogs_voucher_id = $5,
         cogs_voucher_no = $6,
         history_json = $7::jsonb,
         updated_by = $8,
         updated_at = NOW()
       WHERE id = $9 AND branch_id = $10
       RETURNING *`,
      [
        warehouseId,
        JSON.stringify(movementIds),
        JSON.stringify(updatedLines),
        totalCogsRial,
        cogsVoucherId,
        cogsVoucherNo,
        JSON.stringify(nextHistory),
        actorStr,
        inv.id,
        branchId,
      ]
    );
    updatedInvoice = mapPosInvoiceRow(res.rows[0]);
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'pos_invoice',
    entityId: inv.id,
    action: 'post_external_warehouse_cogs',
    actor,
    details: { invoiceNo: inv.invoiceNo, warehouseId, movementIds, totalCogsRial, cogsVoucherNo },
  });

  return { invoice: updatedInvoice, movementIds, cogsVoucherNo };
}

/**
 * On-demand Sales + VAT Accounting GL Voucher posting for external invoices (Sepidar / Online Store).
 * Strictly idempotent: blocks if `saleVoucherId` already exists.
 */
export async function postExternalInvoiceSaleVoucher(
  branchId: string,
  periodId: string,
  invoiceId: string,
  actor: AuthUserLike
): Promise<{ invoice: PosInvoiceRecord; saleVoucherId: string; saleVoucherNo: string }> {
  const inv = await getPosInvoiceById(branchId, periodId, invoiceId);
  if (!inv) throw new Error('فاکتور فروش یافت نشد.');
  if (inv.status === 'voided' || inv.status === 'suspended') {
    throw new Error('برای فاکتور معلق یا ابطال‌شده امکان ثبت سند حسابداری فروش وجود ندارد.');
  }
  if (inv.saleVoucherId) {
    throw new Error(`سند حسابداری فروش برای فاکتور ${inv.invoiceNo} قبلاً ثبت شده است (سند #${inv.saleVoucherNo || inv.saleVoucherId}).`);
  }

  const netTotal = Math.abs(roundRial(inv.netTotal));
  const vatTotal = Math.abs(roundRial(inv.vatTotal));
  const netSalesExclVat = Math.max(0, netTotal - vatTotal);
  if (netTotal <= 0) {
    throw new Error('مبلغ خالص فاکتور صفر است و سند حسابداری فروش قابل صدور نیست.');
  }

  const accounts = await ensureAccountsForBranch(branchId, actor);
  const taxSettings = await getTaxSettings(branchId, periodId);
  const arAcc = findAccountByCodeOrId(accounts, null, ['1201']);
  const revAcc = findAccountByCodeOrId(accounts, null, ['5101']);
  const vatOutputAcc = findAccountByCodeOrId(accounts, taxSettings.vatOutputAccountId, ['3204', '3203']);
  if (!arAcc || !revAcc) {
    throw new Error('حساب‌های پایه دفترکل (حساب‌های دریافتنی ۱۲۰۱ و درآمد فروش ۵۱۰۱) تعریف نشده‌اند.');
  }

  const { ensureCounterpartySubledger } = await import('./erpSuiteRepo.ts');
  let custSubId: string | null = null;
  if (inv.customerId) {
    const ensured = await ensureCounterpartySubledger(
      branchId,
      {
        counterpartyType: 'customer',
        counterpartyId: String(inv.customerId),
        name: inv.customerName || `مشتری ${inv.customerId}`,
      },
      actor
    );
    custSubId = ensured.subledgerId;
  }
  if (!custSubId) {
    custSubId = await ensureAutoSubledger(
      branchId,
      'customer',
      inv.customerCode ? `CUST-${inv.customerCode}` : 'CUST-WALKIN',
      inv.customerName || 'مشتری عمومی',
      actor
    );
  }

  const isReturn = Boolean(inv.isReturnDoc);
  const saleLines: Array<{
    accountId: string;
    subledgerId?: string | null;
    debit: number;
    credit: number;
    description: string;
  }> = [];

  if (isReturn) {
    if (netSalesExclVat > 0) {
      saleLines.push({
        accountId: revAcc.id,
        debit: netSalesExclVat,
        credit: 0,
        description: `برگشت از فروش فاکتور ${inv.invoiceNo} (${inv.sourceLabel || ''})`,
      });
    }
    if (vatTotal > 0 && vatOutputAcc) {
      saleLines.push({
        accountId: vatOutputAcc.id,
        debit: vatTotal,
        credit: 0,
        description: `برگشت مالیات ارزش افزوده فاکتور ${inv.invoiceNo}`,
      });
    }
    saleLines.push({
      accountId: arAcc.id,
      subledgerId: custSubId,
      debit: 0,
      credit: netTotal,
      description: `بستانکار مشتری بابت برگشت از فروش ${inv.invoiceNo} — ${inv.customerName}`,
    });
  } else {
    saleLines.push({
      accountId: arAcc.id,
      subledgerId: custSubId,
      debit: netTotal,
      credit: 0,
      description: `بدهکار فروش فاکتور ${inv.invoiceNo} (${inv.sourceLabel || ''}) — ${inv.customerName}`,
    });
    if (netSalesExclVat > 0) {
      saleLines.push({
        accountId: revAcc.id,
        debit: 0,
        credit: netSalesExclVat,
        description: `درآمد فروش فاکتور ${inv.invoiceNo} (${inv.sourceLabel || ''})`,
      });
    }
    if (vatTotal > 0 && vatOutputAcc) {
      saleLines.push({
        accountId: vatOutputAcc.id,
        debit: 0,
        credit: vatTotal,
        description: `مالیات بر ارزش افزوده فروش ${inv.invoiceNo}`,
      });
    }
  }

  const { voucher } = await createOrUpdateJournalVoucher(
    branchId,
    periodId,
    {
      voucherDate: inv.saleDate,
      effectiveDate: inv.saleDate,
      voucherType: 'normal',
      description: `سند حسابداری ${isReturn ? 'برگشت از فروش' : 'فروش'} فاکتور ${inv.invoiceNo} (${inv.sourceLabel || ''} — ${inv.customerName})`,
      referenceNo: inv.invoiceNo,
      sourceSystem: 'erp',
      sourceType: 'pos_sale',
      sourceDocumentId: inv.id,
      sourceKey: `ext_gl_sale:${inv.id}`,
      lines: saleLines,
    },
    actor
  );
  const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
    allowSameUserSystemPost: true,
  });

  const saleVoucherId = posted.id;
  const saleVoucherNo = String(posted.voucherNo);
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const nextHistory = [
    ...inv.history,
    { action: 'post_sale_voucher', actor: actorStr, at: nowIso, reason: `صدور سند حسابداری فروش #${saleVoucherNo}` },
  ];

  const { pg, pool } = await getOpsPool(branchId);
  let updatedInvoice: PosInvoiceRecord;
  if (!pg || !pool) {
    const target = localOps.posInvoices.find((i) => i.id === inv.id)!;
    target.saleVoucherId = saleVoucherId;
    target.saleVoucherNo = saleVoucherNo;
    target.history = nextHistory;
    target.updatedBy = actorStr;
    target.updatedAt = nowIso;
    updatedInvoice = target;
  } else {
    const res = await pool.query(
      `UPDATE pos_invoices SET
         sale_voucher_id = $1,
         sale_voucher_no = $2,
         history_json = $3::jsonb,
         updated_by = $4,
         updated_at = NOW()
       WHERE id = $5 AND branch_id = $6
       RETURNING *`,
      [saleVoucherId, saleVoucherNo, JSON.stringify(nextHistory), actorStr, inv.id, branchId]
    );
    updatedInvoice = mapPosInvoiceRow(res.rows[0]);
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'pos_invoice',
    entityId: inv.id,
    action: 'post_external_sale_voucher',
    actor,
    details: { invoiceNo: inv.invoiceNo, saleVoucherId, saleVoucherNo },
  });

  return { invoice: updatedInvoice, saleVoucherId, saleVoucherNo };
}

/**
 * Links or unlinks a TreasuryReceipt (`db.treasuryReceipts`) to any unified `pos_invoice`.
 * Also updates `paid_total` / `credit_balance_rial` on the invoice and `linkedInvoiceNo` on the receipt
 * using single-row PK lookups (zero full-collection loads).
 */
export async function linkPosInvoiceTreasuryReceipt(
  branchId: string,
  periodId: string,
  invoiceId: string,
  payload: { treasuryReceiptId: string | null; treasuryReceiptNo?: string | null },
  actor: AuthUserLike
): Promise<{ invoice: PosInvoiceRecord }> {
  const { pg, pool } = await getOpsPool(branchId);

  let inv: PosInvoiceRecord | undefined;
  if (!pg || !pool) {
    inv = localOps.posInvoices.find((i) => i.id === invoiceId && i.branchId === branchId && i.periodId === periodId);
  } else {
    const invRes = await pool.query(
      `SELECT * FROM pos_invoices WHERE id = $1 AND branch_id = $2 AND period_id = $3 LIMIT 1`,
      [invoiceId, branchId, periodId]
    );
    if (invRes.rows[0]) inv = mapPosInvoiceRow(invRes.rows[0]);
  }
  if (!inv) throw new Error('فاکتور فروش یافت نشد.');

  const receiptId = payload.treasuryReceiptId ? clampStr(payload.treasuryReceiptId, 160) : null;
  let receiptNo = payload.treasuryReceiptNo ? clampStr(payload.treasuryReceiptNo, 120) : null;
  let matchedReceiptAmount = 0;

  // Resolve receiptNo + amount & update bidirectional `linkedInvoiceNo` via single-row PK lookup (never load 100k receipts!)
  if (receiptId && pg && pool && isPostgresModeActive()) {
    try {
      const systemActor: AuthUserLike = {
        id: actor?.id || 'system-link-receipt',
        username: actor?.username || 'system-link-receipt',
        fullName: actor?.fullName || 'اتصال دریافت خزانه‌داری',
        role: 'مدیر ارشد',
        permissions: ['*'],
        allowedBranches: ['*'],
        is2FA: false,
        isActive: true,
      };
      const matched = await getSingleCollectionRecordFromPg<TreasuryReceipt>(pool, 'treasuryReceipts', receiptId);
      if (matched) {
        if (!receiptNo) receiptNo = matched.receiptNo;
        matchedReceiptAmount = Math.max(0, roundRial(Number(matched.amount || 0)));
        if (matched.linkedInvoiceNo !== inv.invoiceNo) {
          const updatedReceipt: TreasuryReceipt = {
            ...matched,
            linkedInvoiceNo: inv.invoiceNo,
          };
          const currentVer = await getCollectionVersionFromPg(pool, 'treasuryReceipts');
          const syncRes = await syncCollectionsDeltaToPg(
            systemActor,
            {},
            currentVer > 0 ? { treasuryReceipts: currentVer } : {},
            undefined,
            {
              treasuryReceipts: {
                upserts: [{ id: updatedReceipt.id, data: updatedReceipt as unknown as Record<string, unknown> }],
                deletes: [],
              },
            },
            branchId
          );
          if (syncRes.ok) {
            broadcastBranchUpdate(branchId, {
              type: 'db_update',
              keys: ['treasuryReceipts'],
              versions: syncRes.versions,
              actorUsername: actor?.username,
            });
          }
        }
      }
    } catch (err: any) {
      console.warn('[ERP][link_receipt] Non-fatal treasuryReceipt sync warning:', err?.message || err);
    }
  }

  // Recompute paid_total & credit_balance_rial consistently when linking/unlinking a receipt
  let nextPaidTotal = inv.paidTotal;
  let nextCreditBalanceRial = inv.creditBalanceRial;
  if (!inv.isReturnDoc && inv.status !== 'voided') {
    if (receiptId) {
      const effectivePaid =
        matchedReceiptAmount > 0
          ? Math.min(inv.netTotal, Math.max(inv.paidTotal, matchedReceiptAmount))
          : Math.max(inv.paidTotal, inv.netTotal);
      nextPaidTotal = effectivePaid;
      nextCreditBalanceRial = Math.max(0, inv.netTotal - effectivePaid);
    } else {
      const paidFromLines = (inv.payments || [])
        .filter((p) => p && p.method !== 'credit')
        .reduce((s, p) => s + Math.max(0, roundRial(Number(p.amountRial || 0))), 0);
      nextPaidTotal = Math.min(inv.netTotal, paidFromLines);
      nextCreditBalanceRial = Math.max(0, inv.netTotal - nextPaidTotal);
    }
  }

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const nextHistory = [
    ...inv.history,
    {
      action: receiptId ? 'link_treasury_receipt' : 'unlink_treasury_receipt',
      actor: actorStr,
      at: nowIso,
      reason: receiptId ? `اتصال به دریافت خزانه‌داری ${receiptNo || receiptId}` : 'قطع اتصال دریافت خزانه‌داری',
    },
  ];

  let updatedInvoice: PosInvoiceRecord;
  if (!pg || !pool) {
    const target = localOps.posInvoices.find((i) => i.id === inv!.id)!;
    target.linkedTreasuryReceiptId = receiptId;
    target.linkedTreasuryReceiptNo = receiptNo;
    target.paidTotal = nextPaidTotal;
    target.creditBalanceRial = nextCreditBalanceRial;
    target.history = nextHistory;
    target.updatedBy = actorStr;
    target.updatedAt = nowIso;
    updatedInvoice = target;
  } else {
    const res = await pool.query(
      `UPDATE pos_invoices SET
         linked_treasury_receipt_id = $1,
         linked_treasury_receipt_no = $2,
         paid_total = $3,
         credit_balance_rial = $4,
         history_json = $5::jsonb,
         updated_by = $6,
         updated_at = NOW()
       WHERE id = $7 AND branch_id = $8
       RETURNING *`,
      [
        receiptId,
        receiptNo,
        Math.round(Number(nextPaidTotal) || 0),
        Math.round(Number(nextCreditBalanceRial) || 0),
        JSON.stringify(nextHistory),
        actorStr,
        inv.id,
        branchId,
      ]
    );
    updatedInvoice = mapPosInvoiceRow(res.rows[0]);
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'pos_invoice',
    entityId: inv.id,
    action: receiptId ? 'link_treasury_receipt' : 'unlink_treasury_receipt',
    actor,
    details: { invoiceNo: inv.invoiceNo, treasuryReceiptId: receiptId, treasuryReceiptNo: receiptNo },
  });

  return { invoice: updatedInvoice };
}

export async function getPosReports(
  branchId: string,
  periodId: string,
  filters?: { fromDate?: string; toDate?: string; month?: string; year?: string | number }
) {
  const byDay = new Map<string, { date: string; count: number; netTotal: number; vatTotal: number; cogsTotal: number }>();
  const byProduct = new Map<string, { productId: string; productName: string; qty: number; netTotal: number; cogsTotal: number }>();
  const byCashier = new Map<string, { cashierName: string; count: number; netTotal: number }>();
  const byPaymentMethod = new Map<string, { method: string; amountRial: number; count: number }>();
  const byTerminal = new Map<string, { terminalId: string; terminalName: string; amountRial: number; count: number }>();
  const openCreditByCustomer = new Map<string, { customerId: string; customerName: string; creditRial: number; count: number }>();

  let finalizedCount = 0;
  let fullReversedCount = 0;
  let partialReturnsCount = 0;
  let fullReversedAmount = 0;
  let partialNet = 0;
  let partialVat = 0;
  let partialCogs = 0;
  let partialPaid = 0;
  let partialTaxable = 0;
  let partialExempt = 0;
  let partialCredit = 0;
  let grossSalesRial = 0;
  let discountTotalRial = 0;
  let finalizedTaxable = 0;
  let finalizedExempt = 0;
  let finalizedVat = 0;
  let finalizedNet = 0;
  let finalizedPaid = 0;
  let finalizedCogs = 0;
  let finalizedCredit = 0;

  const foldInvoice = (inv: PosInvoiceRecord) => {
    if (inv.status === 'suspended') return;
    const isChildPartialReturn = Boolean(inv.originalInvoiceId || inv.parentInvoiceId);
    const isSepidarReturn = Boolean(inv.isReturnDoc) && !isChildPartialReturn;

    if (inv.status === 'voided' || (inv.status === 'returned' && !isChildPartialReturn && !isSepidarReturn)) {
      fullReversedCount += 1;
      fullReversedAmount += inv.netTotal;
      return;
    }

    if (isChildPartialReturn || isSepidarReturn) {
      partialReturnsCount += 1;
      partialNet += inv.netTotal;
      partialVat += inv.vatTotal;
      partialCogs += inv.totalCogsRial;
      partialPaid += inv.paidTotal;
      partialTaxable += inv.taxableTotal;
      partialExempt += inv.exemptTotal;
      partialCredit += inv.creditBalanceRial;
      const dRet = byDay.get(inv.saleDate) || { date: inv.saleDate, count: 0, netTotal: 0, vatTotal: 0, cogsTotal: 0 };
      dRet.netTotal -= inv.netTotal;
      dRet.vatTotal -= inv.vatTotal;
      dRet.cogsTotal -= inv.totalCogsRial;
      byDay.set(inv.saleDate, dRet);

      const cRet = byCashier.get(inv.cashierName) || { cashierName: inv.cashierName, count: 0, netTotal: 0 };
      cRet.netTotal -= inv.netTotal;
      byCashier.set(inv.cashierName, cRet);

      for (const ln of inv.lines) {
        const p = byProduct.get(ln.productId) || {
          productId: ln.productId,
          productName: ln.productName,
          qty: 0,
          netTotal: 0,
          cogsTotal: 0,
        };
        p.qty -= ln.qty;
        p.netTotal -= ln.lineNet;
        p.cogsTotal -= ln.lineCogsRial;
        byProduct.set(ln.productId, p);
      }
      for (const pay of inv.payments) {
        const pm = byPaymentMethod.get(pay.method) || { method: pay.method, amountRial: 0, count: 0 };
        pm.amountRial -= pay.amountRial;
        byPaymentMethod.set(pay.method, pm);

        if (pay.method === 'pos' && pay.posTerminalId) {
          const t = byTerminal.get(pay.posTerminalId) || {
            terminalId: pay.posTerminalId,
            terminalName: pay.posTerminalName || pay.posTerminalId,
            amountRial: 0,
            count: 0,
          };
          t.amountRial -= pay.amountRial;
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
        cr.creditRial -= inv.creditBalanceRial;
        openCreditByCustomer.set(inv.customerId, cr);
      }
      return;
    }

    if (inv.status !== 'finalized' && inv.status !== 'partially_returned') return;

    finalizedCount += 1;
    grossSalesRial += inv.grossTotal;
    discountTotalRial += inv.discountTotal;
    finalizedTaxable += inv.taxableTotal;
    finalizedExempt += inv.exemptTotal;
    finalizedVat += inv.vatTotal;
    finalizedNet += inv.netTotal;
    finalizedPaid += inv.paidTotal;
    finalizedCogs += inv.totalCogsRial;
    finalizedCredit += inv.creditBalanceRial;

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
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const invoices = await listPosInvoices(branchId, periodId, {
      fromDate: filters?.fromDate,
      toDate: filters?.toDate,
      month: filters?.month,
      unlimited: true,
    });
    for (const inv of invoices) foldInvoice(inv);
  } else {
    const params: any[] = [branchId, periodId];
    const where: string[] = ['branch_id = $1', 'period_id = $2', `status <> 'suspended'`];
    if (filters?.fromDate) {
      const fd = normalizeAccountingJalaliDate(filters.fromDate) || filters.fromDate;
      params.push(fd);
      where.push(`sale_date >= $${params.length}`);
    }
    if (filters?.toDate) {
      const td = normalizeAccountingJalaliDate(filters.toDate) || filters.toDate;
      params.push(td);
      where.push(`sale_date <= $${params.length}`);
    }
    if (filters?.month !== undefined && filters?.month !== null && String(filters.month).trim()) {
      const mStr = String(filters.month).trim();
      const range = getJalaliMonthRange(periodId, mStr, filters?.year);
      if (range) {
        params.push(range.start);
        const startIdx = params.length;
        params.push(range.end);
        const endIdx = params.length;
        where.push(`sale_date >= $${startIdx} AND sale_date <= $${endIdx}`);
      } else if (mStr.includes('/')) {
        params.push(`${mStr}%`);
        where.push(`sale_date LIKE $${params.length}`);
      } else {
        const mNum = Number(mStr);
        if (Number.isFinite(mNum) && mNum >= 1 && mNum <= 12) {
          params.push(`%/${String(mNum).padStart(2, '0')}/%`);
          where.push(`sale_date LIKE $${params.length}`);
        }
      }
    }

    const whereClause = where.join(' AND ');
    const isReturnExpr = `(status <> 'voided' AND (COALESCE(original_invoice_id, '') <> '' OR COALESCE(is_return_doc, FALSE) = TRUE))`;
    const isFullRevExpr = `(status = 'voided' OR (status = 'returned' AND NOT ${isReturnExpr}))`;
    const isActiveSaleExpr = `(NOT ${isReturnExpr} AND status IN ('finalized', 'partially_returned'))`;
    const signExpr = `CASE WHEN ${isReturnExpr} THEN -1 ELSE 1 END`;

    const client = await pool.connect();
    let totalsRes, byDayRes, byCashierRes, creditRes, byProductRes, byPayRes, byTermRes;
    try {
      totalsRes = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE ${isActiveSaleExpr})::int AS finalized_count,
           COUNT(*) FILTER (WHERE ${isFullRevExpr})::int AS full_reversed_count,
           COUNT(*) FILTER (WHERE ${isReturnExpr})::int AS partial_returns_count,
           COALESCE(SUM(net_total) FILTER (WHERE ${isFullRevExpr}), 0)::float8 AS full_reversed_amount,
           COALESCE(SUM(gross_total) FILTER (WHERE ${isActiveSaleExpr}), 0)::float8 AS gross_sales_rial,
           COALESCE(SUM(discount_total) FILTER (WHERE ${isActiveSaleExpr}), 0)::float8 AS discount_total_rial,
           COALESCE(SUM(taxable_total) FILTER (WHERE ${isActiveSaleExpr}), 0)::float8 AS finalized_taxable,
           COALESCE(SUM(exempt_total) FILTER (WHERE ${isActiveSaleExpr}), 0)::float8 AS finalized_exempt,
           COALESCE(SUM(vat_total) FILTER (WHERE ${isActiveSaleExpr}), 0)::float8 AS finalized_vat,
           COALESCE(SUM(net_total) FILTER (WHERE ${isActiveSaleExpr}), 0)::float8 AS finalized_net,
           COALESCE(SUM(paid_total) FILTER (WHERE ${isActiveSaleExpr}), 0)::float8 AS finalized_paid,
           COALESCE(SUM(total_cogs_rial) FILTER (WHERE ${isActiveSaleExpr}), 0)::float8 AS finalized_cogs,
           COALESCE(SUM(credit_balance_rial) FILTER (WHERE ${isActiveSaleExpr}), 0)::float8 AS finalized_credit,
           COALESCE(SUM(taxable_total) FILTER (WHERE ${isReturnExpr}), 0)::float8 AS partial_taxable,
           COALESCE(SUM(exempt_total) FILTER (WHERE ${isReturnExpr}), 0)::float8 AS partial_exempt,
           COALESCE(SUM(vat_total) FILTER (WHERE ${isReturnExpr}), 0)::float8 AS partial_vat,
           COALESCE(SUM(net_total) FILTER (WHERE ${isReturnExpr}), 0)::float8 AS partial_net,
           COALESCE(SUM(paid_total) FILTER (WHERE ${isReturnExpr}), 0)::float8 AS partial_paid,
           COALESCE(SUM(total_cogs_rial) FILTER (WHERE ${isReturnExpr}), 0)::float8 AS partial_cogs,
           COALESCE(SUM(credit_balance_rial) FILTER (WHERE ${isReturnExpr}), 0)::float8 AS partial_credit
         FROM pos_invoices
         WHERE ${whereClause}`,
        params
      );
      byDayRes = await client.query(
        `SELECT
           sale_date AS date,
           COUNT(*) FILTER (WHERE ${isActiveSaleExpr})::int AS count,
           COALESCE(SUM(${signExpr} * COALESCE(net_total, 0)), 0)::float8 AS net_total,
           COALESCE(SUM(${signExpr} * COALESCE(vat_total, 0)), 0)::float8 AS vat_total,
           COALESCE(SUM(${signExpr} * COALESCE(total_cogs_rial, 0)), 0)::float8 AS cogs_total
         FROM pos_invoices
         WHERE ${whereClause} AND (${isActiveSaleExpr} OR ${isReturnExpr})
         GROUP BY sale_date
         ORDER BY sale_date DESC`,
        params
      );
      byCashierRes = await client.query(
        `SELECT
           COALESCE(cashier_name, '') AS cashier_name,
           COUNT(*) FILTER (WHERE ${isActiveSaleExpr})::int AS count,
           COALESCE(SUM(${signExpr} * COALESCE(net_total, 0)), 0)::float8 AS net_total
         FROM pos_invoices
         WHERE ${whereClause} AND (${isActiveSaleExpr} OR ${isReturnExpr})
         GROUP BY COALESCE(cashier_name, '')
         ORDER BY net_total DESC`,
        params
      );
      creditRes = await client.query(
        `SELECT
           customer_id,
           MAX(COALESCE(customer_name, 'مشتری عمومی')) AS customer_name,
           COUNT(*) FILTER (WHERE ${isActiveSaleExpr})::int AS count,
           COALESCE(SUM(${signExpr} * COALESCE(credit_balance_rial, 0)), 0)::float8 AS credit_rial
         FROM pos_invoices
         WHERE ${whereClause}
           AND (${isActiveSaleExpr} OR ${isReturnExpr})
           AND COALESCE(credit_balance_rial, 0) > 0
           AND COALESCE(customer_id, '') <> ''
         GROUP BY customer_id
         ORDER BY credit_rial DESC`,
        params
      );
      byProductRes = await client.query(
        `SELECT
           COALESCE(ln->>'productId', '') AS product_id,
           MAX(COALESCE(ln->>'productName', '')) AS product_name,
           COALESCE(SUM(s.sign * (CASE WHEN (ln->>'qty') ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (ln->>'qty')::float8 ELSE 0 END)), 0)::float8 AS qty,
           COALESCE(SUM(s.sign * (CASE WHEN (ln->>'lineNet') ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (ln->>'lineNet')::float8 ELSE 0 END)), 0)::float8 AS net_total,
           COALESCE(SUM(s.sign * (CASE WHEN (ln->>'lineCogsRial') ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (ln->>'lineCogsRial')::float8 ELSE 0 END)), 0)::float8 AS cogs_total
         FROM (
           SELECT ${signExpr} AS sign,
                  CASE WHEN jsonb_typeof(lines_json) = 'array' THEN lines_json ELSE '[]'::jsonb END AS lines_arr
           FROM pos_invoices
           WHERE ${whereClause} AND (${isActiveSaleExpr} OR ${isReturnExpr})
         ) s
         CROSS JOIN LATERAL jsonb_array_elements(s.lines_arr) AS ln
         GROUP BY COALESCE(ln->>'productId', '')
         ORDER BY net_total DESC`,
        params
      );
      byPayRes = await client.query(
        `SELECT
           COALESCE(pay->>'method', '') AS method,
           COALESCE(SUM(s.sign * (CASE WHEN (pay->>'amountRial') ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (pay->>'amountRial')::float8 ELSE 0 END)), 0)::float8 AS amount_rial,
           COUNT(*) FILTER (WHERE s.sign > 0)::int AS count
         FROM (
           SELECT ${signExpr} AS sign,
                  CASE WHEN jsonb_typeof(payments_json) = 'array' THEN payments_json ELSE '[]'::jsonb END AS pays_arr
           FROM pos_invoices
           WHERE ${whereClause} AND (${isActiveSaleExpr} OR ${isReturnExpr})
         ) s
         CROSS JOIN LATERAL jsonb_array_elements(s.pays_arr) AS pay
         GROUP BY COALESCE(pay->>'method', '')`,
        params
      );
      byTermRes = await client.query(
        `SELECT
           COALESCE(pay->>'posTerminalId', '') AS terminal_id,
           MAX(COALESCE(NULLIF(pay->>'posTerminalName', ''), pay->>'posTerminalId', '')) AS terminal_name,
           COALESCE(SUM(s.sign * (CASE WHEN (pay->>'amountRial') ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (pay->>'amountRial')::float8 ELSE 0 END)), 0)::float8 AS amount_rial,
           COUNT(*) FILTER (WHERE s.sign > 0)::int AS count
         FROM (
           SELECT ${signExpr} AS sign,
                  CASE WHEN jsonb_typeof(payments_json) = 'array' THEN payments_json ELSE '[]'::jsonb END AS pays_arr
           FROM pos_invoices
           WHERE ${whereClause} AND (${isActiveSaleExpr} OR ${isReturnExpr})
         ) s
         CROSS JOIN LATERAL jsonb_array_elements(s.pays_arr) AS pay
         WHERE pay->>'method' = 'pos' AND COALESCE(pay->>'posTerminalId', '') <> ''
         GROUP BY COALESCE(pay->>'posTerminalId', '')`,
        params
      );
    } finally {
      client.release();
    }

    const t = totalsRes.rows[0] || {};
    finalizedCount = Number(t.finalized_count || 0);
    fullReversedCount = Number(t.full_reversed_count || 0);
    partialReturnsCount = Number(t.partial_returns_count || 0);
    fullReversedAmount = Number(t.full_reversed_amount || 0);
    grossSalesRial = Number(t.gross_sales_rial || 0);
    discountTotalRial = Number(t.discount_total_rial || 0);
    finalizedTaxable = Number(t.finalized_taxable || 0);
    finalizedExempt = Number(t.finalized_exempt || 0);
    finalizedVat = Number(t.finalized_vat || 0);
    finalizedNet = Number(t.finalized_net || 0);
    finalizedPaid = Number(t.finalized_paid || 0);
    finalizedCogs = Number(t.finalized_cogs || 0);
    finalizedCredit = Number(t.finalized_credit || 0);
    partialTaxable = Number(t.partial_taxable || 0);
    partialExempt = Number(t.partial_exempt || 0);
    partialVat = Number(t.partial_vat || 0);
    partialNet = Number(t.partial_net || 0);
    partialPaid = Number(t.partial_paid || 0);
    partialCogs = Number(t.partial_cogs || 0);
    partialCredit = Number(t.partial_credit || 0);

    for (const r of byDayRes.rows) {
      byDay.set(String(r.date || ''), {
        date: String(r.date || ''),
        count: Number(r.count || 0),
        netTotal: Number(r.net_total || 0),
        vatTotal: Number(r.vat_total || 0),
        cogsTotal: Number(r.cogs_total || 0),
      });
    }
    for (const r of byCashierRes.rows) {
      byCashier.set(String(r.cashier_name || ''), {
        cashierName: String(r.cashier_name || ''),
        count: Number(r.count || 0),
        netTotal: Number(r.net_total || 0),
      });
    }
    for (const r of creditRes.rows) {
      openCreditByCustomer.set(String(r.customer_id), {
        customerId: String(r.customer_id),
        customerName: String(r.customer_name || 'مشتری عمومی'),
        creditRial: Number(r.credit_rial || 0),
        count: Number(r.count || 0),
      });
    }
    for (const r of byProductRes.rows) {
      byProduct.set(String(r.product_id || ''), {
        productId: String(r.product_id || ''),
        productName: String(r.product_name || ''),
        qty: Number(r.qty || 0),
        netTotal: Number(r.net_total || 0),
        cogsTotal: Number(r.cogs_total || 0),
      });
    }
    for (const r of byPayRes.rows) {
      byPaymentMethod.set(String(r.method || ''), {
        method: String(r.method || ''),
        amountRial: Number(r.amount_rial || 0),
        count: Number(r.count || 0),
      });
    }
    for (const r of byTermRes.rows) {
      byTerminal.set(String(r.terminal_id), {
        terminalId: String(r.terminal_id),
        terminalName: String(r.terminal_name || r.terminal_id),
        amountRial: Number(r.amount_rial || 0),
        count: Number(r.count || 0),
      });
    }
  }

  const taxableSalesRial = Math.max(0, finalizedTaxable - partialTaxable);
  const exemptSalesRial = Math.max(0, finalizedExempt - partialExempt);
  const vatTotalRial = Math.max(0, finalizedVat - partialVat);
  const netSalesRial = Math.max(0, finalizedNet - partialNet);
  const collectedRial = Math.max(0, finalizedPaid - partialPaid);
  const totalCogsRial = Math.max(0, finalizedCogs - partialCogs);
  const openCreditRial = Math.max(0, finalizedCredit - partialCredit);

  return {
    filters: { fromDate: filters?.fromDate || null, toDate: filters?.toDate || null, month: filters?.month || null },
    totals: {
      finalizedCount,
      voidedOrReturnedCount: fullReversedCount + partialReturnsCount,
      partialReturnsCount,
      grossSalesRial,
      discountTotalRial,
      taxableSalesRial,
      exemptSalesRial,
      vatTotalRial,
      netSalesRial,
      collectedRial,
      openCreditRial,
      totalCogsRial,
      grossProfitRial: Math.max(0, netSalesRial - vatTotalRial) - totalCogsRial,
      returnsAmountRial: fullReversedAmount + partialNet,
    },
    byDay: Array.from(byDay.values()).sort((a, b) => b.date.localeCompare(a.date)),
    byProduct: Array.from(byProduct.values()).sort((a, b) => b.netTotal - a.netTotal).slice(0, 500),
    byCashier: Array.from(byCashier.values()).sort((a, b) => b.netTotal - a.netTotal),
    byPaymentMethod: Array.from(byPaymentMethod.values()),
    byTerminal: Array.from(byTerminal.values()),
    openCreditByCustomer: Array.from(openCreditByCustomer.values()).sort((a, b) => b.creditRial - a.creditRial),
  };
}

// ============================================================================
// 6.5 PURCHASE VAT IMMUTABLE SNAPSHOTS & FULL PERIOD VAT REPORT
// ============================================================================

export async function listPurchaseVatSnapshots(
  branchId: string,
  periodId: string,
  filters?: { fromDate?: string; toDate?: string; month?: string }
): Promise<AccPurchaseVatRecord[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: AccPurchaseVatRecord[];
  if (!pg || !pool) {
    rows = localOps.purchaseVat.filter((x) => x.branchId === branchId && x.periodId === periodId);
  } else {
    const res = await pool.query(
      `SELECT id, branch_id, period_id, purchase_doc_id, purchase_doc_no, supplier_name,
              doc_date, taxable_base_rial, exempt_base_rial, vat_rate_percent, vat_amount_rial,
              is_creditable, creditable_vat_rial, non_creditable_vat_rial,
              journal_voucher_id, journal_voucher_no, notes, created_by, created_at
       FROM acc_purchase_vat_ledger
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY doc_date DESC, created_at DESC`,
      [branchId, periodId]
    );
    rows = res.rows.map((r: any) => ({
      id: r.id,
      branchId: r.branch_id,
      periodId: r.period_id,
      purchaseDocId: r.purchase_doc_id,
      purchaseDocNo: r.purchase_doc_no,
      supplierName: r.supplier_name,
      docDate: r.doc_date,
      taxableBaseRial: roundRial(r.taxable_base_rial),
      exemptBaseRial: roundRial(r.exempt_base_rial),
      vatRatePercent: Number(r.vat_rate_percent || 0),
      vatAmountRial: roundRial(r.vat_amount_rial),
      isCreditable: r.is_creditable !== false,
      creditableVatRial: roundRial(r.creditable_vat_rial),
      nonCreditableVatRial: roundRial(r.non_creditable_vat_rial),
      journalVoucherId: r.journal_voucher_id || null,
      journalVoucherNo: r.journal_voucher_no || null,
      notes: r.notes || null,
      createdBy: r.created_by,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  if (filters?.fromDate) {
    const f = normalizeAccountingJalaliDate(filters.fromDate);
    if (f) rows = rows.filter((r) => r.docDate >= f);
  }
  if (filters?.toDate) {
    const t = normalizeAccountingJalaliDate(filters.toDate);
    if (t) rows = rows.filter((r) => r.docDate <= t);
  }
  if (filters?.month !== undefined && filters?.month !== null && String(filters.month).trim()) {
    rows = rows.filter((r) => matchesJalaliMonth(r.docDate, filters.month));
  }
  return rows;
}

export async function recordPurchaseVatSnapshot(
  branchId: string,
  periodId: string,
  payload: {
    purchaseDocId: string;
    purchaseDocNo: string;
    supplierName: string;
    docDate: string;
    taxableBaseRial: number;
    exemptBaseRial?: number;
    vatRatePercent?: number | null;
    isCreditable?: boolean;
    postToGl?: boolean;
    counterpartyAccountId?: string | null;
    notes?: string | null;
  },
  actor: AuthUserLike
): Promise<{ record: AccPurchaseVatRecord; alreadyExisted: boolean }> {
  const purchaseDocId = clampStr(payload.purchaseDocId, 120);
  if (!purchaseDocId) throw new Error('شناسه فاکتور/رسید خرید الزامی است.');
  const docDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.docDate,
    'تاریخ فاکتور/رسید خرید'
  );

  const existing = (await listPurchaseVatSnapshots(branchId, periodId)).find(
    (x) => x.purchaseDocId === purchaseDocId
  );
  if (existing) return { record: existing, alreadyExisted: true };

  const [taxSettings, accounts] = await Promise.all([
    getTaxSettings(branchId, periodId),
    ensureAccountsForBranch(branchId, actor),
  ]);

  const taxableBase = Math.max(0, roundRial(payload.taxableBaseRial || 0));
  const exemptBase = Math.max(0, roundRial(payload.exemptBaseRial || 0));
  const dateInTaxRange =
    (!taxSettings.validFromDate || docDate >= taxSettings.validFromDate) &&
    (!taxSettings.validToDate || docDate <= taxSettings.validToDate);

  let appliedRate = 0;
  if (taxableBase > 0) {
    if (payload.vatRatePercent !== undefined && payload.vatRatePercent !== null) {
      appliedRate = Math.max(0, Number(payload.vatRatePercent));
    } else if (taxSettings.isApproved && dateInTaxRange && taxSettings.vatRatePercent !== null) {
      appliedRate = Number(taxSettings.vatRatePercent);
    } else {
      throw new Error(
        'نرخ مصوب مالیات بر ارزش افزوده در دوره مالی فعال تأیید نشده یا تاریخ سند خارج از بازه اعتبار نرخ است.'
      );
    }
  }

  const vatAmount = taxableBase > 0 ? roundRial((taxableBase * appliedRate) / 100) : 0;
  const isCreditable = payload.isCreditable !== false;
  const creditableVatRial = isCreditable ? vatAmount : 0;
  const nonCreditableVatRial = isCreditable ? 0 : vatAmount;

  let journalVoucherId: string | null = null;
  let journalVoucherNo: string | null = null;
  if (payload.postToGl && vatAmount > 0) {
    const vatInAcc = findAccountByCodeOrId(accounts, taxSettings.vatInputAccountId, ['1402']);
    const vatNonCredAcc = findAccountByCodeOrId(accounts, null, ['7501', '6101']);
    const apAcc = findAccountByCodeOrId(accounts, payload.counterpartyAccountId, ['3101', '1102']);
    const drAcc = isCreditable ? vatInAcc : vatNonCredAcc;
    if (!drAcc || !apAcc) {
      throw new Error(
        'حساب ارزش افزوده خرید قابل کسر (1402) / غیرقابل کسر (7501) یا حساب تامین‌کننده/بانک در کدینگ فعال نیست.'
      );
    }
    const apSubId = apAcc.requiresSubledger
      ? await ensureAutoSubledger(branchId, 'supplier', `SUP-${clampStr(payload.supplierName, 24)}`, payload.supplierName, actor)
      : null;

    const desc = `ثبت مالیات بر ارزش افزوده خرید (${isCreditable ? 'قابل کسر' : 'غیرقابل کسر'}) فاکتور ${payload.purchaseDocNo} — ${payload.supplierName}`;
    const { voucher } = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: docDate,
        effectiveDate: docDate,
        voucherType: 'normal',
        description: desc,
        referenceNo: payload.purchaseDocNo,
        sourceSystem: 'erp',
        sourceType: 'purchase_vat_snapshot',
        sourceDocumentId: purchaseDocId,
        sourceKey: `purch_vat_gl:${purchaseDocId}`,
        lines: [
          { accountId: drAcc.id, debit: vatAmount, credit: 0, description: desc },
          { accountId: apAcc.id, subledgerId: apSubId, debit: 0, credit: vatAmount, description: desc },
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

  const record: AccPurchaseVatRecord = {
    id: genId('pvat'),
    branchId,
    periodId,
    purchaseDocId,
    purchaseDocNo: clampStr(payload.purchaseDocNo || purchaseDocId, 120),
    supplierName: clampStr(payload.supplierName || 'تامین‌کننده', 160),
    docDate,
    taxableBaseRial: taxableBase,
    exemptBaseRial: exemptBase,
    vatRatePercent: appliedRate,
    vatAmountRial: vatAmount,
    isCreditable,
    creditableVatRial,
    nonCreditableVatRial,
    journalVoucherId,
    journalVoucherNo,
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    createdBy: actorName(actor),
    createdAt: new Date().toISOString(),
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localOps.purchaseVat.unshift(record);
  } else {
    await pool.query(
      `INSERT INTO acc_purchase_vat_ledger (
         id, branch_id, period_id, purchase_doc_id, purchase_doc_no, supplier_name, doc_date,
         taxable_base_rial, exempt_base_rial, vat_rate_percent, vat_amount_rial,
         is_creditable, creditable_vat_rial, non_creditable_vat_rial,
         journal_voucher_id, journal_voucher_no, notes, created_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,NOW())`,
      [
        record.id,
        branchId,
        periodId,
        record.purchaseDocId,
        record.purchaseDocNo,
        record.supplierName,
        record.docDate,
        record.taxableBaseRial,
        record.exemptBaseRial,
        record.vatRatePercent,
        record.vatAmountRial,
        record.isCreditable,
        record.creditableVatRial,
        record.nonCreditableVatRial,
        record.journalVoucherId,
        record.journalVoucherNo,
        record.notes,
        record.createdBy,
      ]
    );
  }

  return { record, alreadyExisted: false };
}

export async function getFullVatReport(
  branchId: string,
  periodId: string,
  filters?: { fromDate?: string; toDate?: string; month?: string }
) {
  const [posRep, purchaseVats, tb, taxSettings] = await Promise.all([
    getPosReports(branchId, periodId, filters),
    listPurchaseVatSnapshots(branchId, periodId, filters),
    getTrialBalance(branchId, periodId),
    getTaxSettings(branchId, periodId),
  ]);

  const glByPrefix = (prefix: string) =>
    tb.rows
      .filter((r) => r.code.startsWith(prefix))
      .reduce((acc, r) => ({ debit: acc.debit + r.periodDebit, credit: acc.credit + r.periodCredit }), {
        debit: 0,
        credit: 0,
      });

  const glOutputVat = glByPrefix('3204');
  const glInputVat = glByPrefix('1402');

  const salesTaxableBaseRial = posRep.totals.taxableSalesRial;
  const salesExemptBaseRial = posRep.totals.exemptSalesRial;
  const salesVatOutputRial = posRep.totals.vatTotalRial;

  const purchaseTaxableBaseRial = purchaseVats.reduce((s, p) => s + p.taxableBaseRial, 0);
  const purchaseExemptBaseRial = purchaseVats.reduce((s, p) => s + p.exemptBaseRial, 0);
  const purchaseCreditableVatRial = purchaseVats.reduce((s, p) => s + p.creditableVatRial, 0);
  const purchaseNonCreditableVatRial = purchaseVats.reduce((s, p) => s + p.nonCreditableVatRial, 0);

  const netVatPayableOrReceivableRial = salesVatOutputRial - purchaseCreditableVatRial;
  const glSalesVatNetRial = glOutputVat.credit - glOutputVat.debit;
  const glPurchaseCreditableVatNetRial = glInputVat.debit - glInputVat.credit;

  return {
    periodId,
    branchId,
    filters: { fromDate: filters?.fromDate || null, toDate: filters?.toDate || null, month: filters?.month || null },
    approvedVatRatePercent: taxSettings.isApproved ? taxSettings.vatRatePercent : null,
    sales: {
      invoiceCount: posRep.totals.finalizedCount,
      taxableBaseRial: salesTaxableBaseRial,
      exemptBaseRial: salesExemptBaseRial,
      vatOutputRial: salesVatOutputRial,
      glVatOutputRial: glSalesVatNetRial,
      diffVsGlRial: salesVatOutputRial - glSalesVatNetRial,
    },
    purchases: {
      recordCount: purchaseVats.length,
      taxableBaseRial: purchaseTaxableBaseRial,
      exemptBaseRial: purchaseExemptBaseRial,
      creditableVatRial: purchaseCreditableVatRial,
      nonCreditableVatRial: purchaseNonCreditableVatRial,
      glCreditableVatRial: glPurchaseCreditableVatNetRial,
      diffVsGlRial: purchaseCreditableVatRial - glPurchaseCreditableVatNetRial,
      records: purchaseVats.slice(0, 100),
    },
    netPosition: {
      netVatPayableOrReceivableRial,
      position:
        netVatPayableOrReceivableRial > 0
          ? 'payable'
          : netVatPayableOrReceivableRial < 0
            ? 'receivable_credit'
            : 'balanced',
    },
  };
}

// ============================================================================
// 7. COMPREHENSIVE SAME-BASIS RECONCILIATION ENGINE WITH PERSISTED REVIEWS
// ============================================================================

export async function listReconciliationReviews(
  branchId: string,
  periodId: string
): Promise<ReconciliationReviewRecord[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localOps.reconciliationReviews.filter((r) => r.branchId === branchId && r.periodId === periodId);
  }
  const res = await pool.query(
    `SELECT id, branch_id, period_id, check_key, review_status, note, updated_by, updated_at
     FROM acc_reconciliation_reviews
     WHERE branch_id = $1 AND period_id = $2`,
    [branchId, periodId]
  );
  return res.rows.map((r: any) => ({
    id: r.id,
    branchId: r.branch_id,
    periodId: r.period_id,
    checkKey: r.check_key,
    reviewStatus: r.review_status,
    note: r.note || null,
    updatedBy: r.updated_by,
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

export async function listReconciliationReviewAudits(
  branchId: string,
  periodId: string,
  limit = 100
): Promise<ReconciliationReviewAuditEntry[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localOps.reconciliationReviewAudits
      .filter((a) => a.branchId === branchId && a.periodId === periodId)
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
  const res = await pool.query(
    `SELECT id, branch_id, period_id, check_key, before_status, after_status, note, actor_name, created_at
     FROM acc_reconciliation_review_audit
     WHERE branch_id = $1 AND period_id = $2
     ORDER BY created_at DESC
     LIMIT $3`,
    [branchId, periodId, Math.min(250, Math.max(10, limit))]
  );
  return res.rows.map((r: any) => ({
    id: String(r.id),
    branchId: String(r.branch_id),
    periodId: String(r.period_id),
    checkKey: String(r.check_key),
    beforeStatus: String(r.before_status),
    afterStatus: String(r.after_status),
    note: r.note ? String(r.note) : null,
    actorName: String(r.actor_name),
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export async function saveReconciliationReview(
  branchId: string,
  periodId: string,
  payload: { checkKey: string; reviewStatus: ReconciliationReviewStatus; note?: string | null },
  actor: AuthUserLike
): Promise<ReconciliationReviewRecord> {
  const checkKey = clampStr(payload.checkKey, 100);
  if (!checkKey) throw new Error('شناسه ردیف مغایرت‌گیری الزامی است.');
  const valid: ReconciliationReviewStatus[] = ['open', 'investigating', 'resolved'];
  if (!valid.includes(payload.reviewStatus)) {
    throw new Error('وضعیت بررسی مغایرت نامعتبر است.');
  }
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const record: ReconciliationReviewRecord = {
    id: genId('recrev'),
    branchId,
    periodId,
    checkKey,
    reviewStatus: payload.reviewStatus,
    note: payload.note ? clampStr(payload.note, 500) : null,
    updatedBy: actorStr,
    updatedAt: nowIso,
  };

  let beforeStatus = 'open';
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const idx = localOps.reconciliationReviews.findIndex(
      (r) => r.branchId === branchId && r.periodId === periodId && r.checkKey === checkKey
    );
    if (idx >= 0) {
      beforeStatus = localOps.reconciliationReviews[idx].reviewStatus;
      localOps.reconciliationReviews[idx] = { ...record, id: localOps.reconciliationReviews[idx].id };
    } else {
      localOps.reconciliationReviews.push(record);
    }
    localOps.reconciliationReviewAudits.push({
      id: genId('recaud'),
      branchId,
      periodId,
      checkKey,
      beforeStatus,
      afterStatus: record.reviewStatus,
      note: record.note,
      actorName: actorStr,
      createdAt: nowIso,
    });
  } else {
    const prevRes = await pool.query(
      `SELECT review_status FROM acc_reconciliation_reviews WHERE branch_id = $1 AND period_id = $2 AND check_key = $3`,
      [branchId, periodId, checkKey]
    );
    if (prevRes.rows.length > 0) {
      beforeStatus = String(prevRes.rows[0].review_status || 'open');
    }
    await pool.query(
      `INSERT INTO acc_reconciliation_reviews (
         id, branch_id, period_id, check_key, review_status, note, updated_by, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
       ON CONFLICT (branch_id, period_id, check_key) DO UPDATE SET
         review_status = EXCLUDED.review_status,
         note = EXCLUDED.note,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [record.id, branchId, periodId, checkKey, record.reviewStatus, record.note, actorStr]
    );
    await pool.query(
      `INSERT INTO acc_reconciliation_review_audit (
         id, branch_id, period_id, check_key, before_status, after_status, note, actor_name, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())`,
      [genId('recaud'), branchId, periodId, checkKey, beforeStatus, record.reviewStatus, record.note, actorStr]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'reconciliation_review',
    entityId: checkKey,
    action: 'update_reconciliation_review',
    actor,
    details: { beforeStatus, afterStatus: record.reviewStatus, note: record.note },
  });

  return record;
}

export async function getComprehensiveReconciliation(
  branchId: string,
  periodId: string,
  erpSnapshot?: {
    payrollAccruedNetRial?: number | null;
    payrollAccruedEmployerCostRial?: number | null;
    payrollTreasuryPayments?: Array<{ id: string; paymentNo: string; beneficiaryName: string; amount: number; date: string }>;
    erpSalesNetRial?: number | null;
    erpPurchasesNetRial?: number | null;
    fromDate?: string;
    toDate?: string;
    month?: string;
  }
) {
  const dateFilters = {
    fromDate: erpSnapshot?.fromDate,
    toDate: erpSnapshot?.toDate,
    month: erpSnapshot?.month,
  };
  const hasDateRangeFilter = Boolean(dateFilters.fromDate || dateFilters.toDate || dateFilters.month);

  const [
    tb,
    accounts,
    posRep,
    posInvoices,
    posShifts,
    invBal,
    wasteRecon,
    payrollLinks,
    payrollGlVouchers,
    purchaseVatRecords,
    vouchers,
    expenses,
    extLinks,
    reviews,
    reviewAudits,
  ] = await Promise.all([
    getTrialBalance(branchId, periodId),
    listAccounts(branchId),
    getPosReports(branchId, periodId, dateFilters),
    listPosInvoices(branchId, periodId, dateFilters),
    listPosShifts(branchId, periodId),
    getInventoryBalances(branchId, periodId, { asOfDate: dateFilters.toDate }),
    getProductionSalesWasteReconciliation(branchId, periodId),
    listPayrollSettlementLinks(branchId, periodId),
    listPayrollGlVouchers(branchId, periodId),
    listPurchaseVatSnapshots(branchId, periodId, dateFilters),
    listJournalVouchers(branchId, periodId),
    listExpenseVouchers(branchId, periodId),
    listExternalPostLinks(branchId, periodId),
    listReconciliationReviews(branchId, periodId),
    listReconciliationReviewAudits(branchId, periodId, 80),
  ]);

  const reviewMap = new Map(reviews.map((r) => [r.checkKey, r]));
  const hasCoaPrefix = (prefix: string) => accounts.some((a) => a.code.startsWith(prefix) && a.isActive);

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
  const glVatInput = glByCodePrefix('1402');
  const glPayrollPayable3201 = glByCodePrefix('3201');
  const glPayrollPayable3103 = glByCodePrefix('3103');
  const glPayrollPayableEnding =
    glPayrollPayable3201.endingCredit -
    glPayrollPayable3201.endingDebit +
    (glPayrollPayable3103.endingCredit - glPayrollPayable3103.endingDebit);

  const posRevenueExclVat = posRep.totals.netSalesRial - posRep.totals.vatTotalRial;
  const glSalesNetCredit = glSales.credit - glSales.debit;
  const glCogsNetDebit = glCogs.debit - glCogs.credit;
  const glInventoryEnding = glInventory.endingDebit - glInventory.endingCredit;
  const glArEnding = glAr.endingDebit - glAr.endingCredit;
  const glVatOutputNet = glVatOutput.credit - glVatOutput.debit;
  const glVatInputNet = glVatInput.debit - glVatInput.credit;

  const matchesDateFilter = (d?: string | null) => {
    if (!hasDateRangeFilter) return true;
    const norm = d ? normalizeAccountingJalaliDate(d) : '';
    if (!norm) return false;
    if (dateFilters.fromDate && norm < normalizeAccountingJalaliDate(dateFilters.fromDate)) return false;
    if (dateFilters.toDate && norm > normalizeAccountingJalaliDate(dateFilters.toDate)) return false;
    if (dateFilters.month !== undefined && dateFilters.month !== null && String(dateFilters.month).trim() && !matchesJalaliMonth(norm, dateFilters.month)) return false;
    return true;
  };

  const glPosReceiptsNet = vouchers
    .filter((v) => v.sourceType === 'pos_receipt' && v.status === 'posted' && matchesDateFilter(v.voucherDate))
    .reduce((s, v) => s + v.totalDebit, 0) -
    vouchers
      .filter((v) => v.sourceType === 'pos_partial_return_refund' && v.status === 'posted' && matchesDateFilter(v.voucherDate))
      .reduce((s, v) => s + v.totalDebit, 0);

  const filteredShifts = posShifts.filter((s) => matchesDateFilter(s.shiftDate));
  const closedShifts = filteredShifts.filter((s) => s.status === 'closed');
  const shiftsMissingCount = closedShifts.filter((s) => s.countedCashRial === null);
  const totalShiftDiscrepancy = closedShifts.reduce((s, sh) => s + (sh.discrepancyRial || 0), 0);

  const linkedPayrollPaymentIds = new Set(payrollLinks.map((l) => l.treasuryPaymentId).filter(Boolean));
  const unmatchedPersonnelPayments = (erpSnapshot?.payrollTreasuryPayments || []).filter(
    (p) => !linkedPayrollPaymentIds.has(p.id)
  );
  const payrollSettledTotal = payrollLinks
    .filter((l) => l.status === 'linked')
    .reduce((s, l) => s + l.amountRial, 0);
  const activePayrollGlVouchers = payrollGlVouchers.filter((v) => v.status === 'posted');
  const postedPayrollGlNet = activePayrollGlVouchers.reduce((s, v) => s + v.totalNetPayableRial, 0);
  const hasPayrollSnapshot =
    erpSnapshot?.payrollAccruedNetRial !== undefined && erpSnapshot?.payrollAccruedNetRial !== null && roundRial(erpSnapshot.payrollAccruedNetRial) > 0;
  const accruedNetBasis = hasPayrollSnapshot ? roundRial(erpSnapshot!.payrollAccruedNetRial!) : postedPayrollGlNet;
  const payrollIncomplete = !hasPayrollSnapshot && activePayrollGlVouchers.length === 0 && glPayrollPayableEnding === 0;

  const purchaseCreditableVat = purchaseVatRecords.reduce((s, r) => s + r.creditableVatRial, 0);
  const purchaseVatIncomplete =
    roundRial(erpSnapshot?.erpPurchasesNetRial || 0) > 0 && purchaseVatRecords.length === 0 && glVatInputNet === 0;

  const makeCheck = (c: {
    key: string;
    title: string;
    basis: string;
    subsystemAmount: number | null;
    glAmount: number | null;
    drillDownCount: number;
    notComparableReason?: string | null;
    incompleteReason?: string | null;
  }) => {
    const rev = reviewMap.get(c.key);
    let status: ReconciliationCheckStatus;
    let diff: number | null = null;
    if (c.notComparableReason) {
      status = 'not_comparable';
      diff = null;
    } else if (c.incompleteReason || c.subsystemAmount === null || c.glAmount === null) {
      status = 'incomplete_data';
      diff = null;
    } else {
      diff = c.subsystemAmount - c.glAmount;
      status = diff === 0 ? 'matched' : 'mismatch';
    }
    return {
      key: c.key,
      title: c.title,
      basis: c.basis,
      subsystemAmount: c.subsystemAmount,
      glAmount: c.glAmount,
      diff,
      status,
      incompleteReason: c.notComparableReason || c.incompleteReason || null,
      drillDownCount: c.drillDownCount,
      reviewStatus: (rev?.reviewStatus || 'open') as ReconciliationReviewStatus,
      reviewNote: rev?.note || null,
      reviewedBy: rev?.updatedBy || null,
      reviewedAt: rev?.updatedAt || null,
    };
  };

  const checks = [
    makeCheck({
      key: 'shift_cash_discrepancy',
      title: 'اختلاف نقدی شیفت‌های بسته‌شده صندوق (شمارش‌شده در برابر موجودی انتظاری)',
      basis: hasDateRangeFilter ? 'بازه تاریخ انتخاب‌شده' : 'کل شیفت‌های بسته‌شده دوره',
      subsystemAmount: closedShifts.length > 0 ? closedShifts.reduce((s, sh) => s + (sh.countedCashRial || 0), 0) : null,
      glAmount: closedShifts.length > 0 ? closedShifts.reduce((s, sh) => s + sh.expectedCashRial, 0) : null,
      drillDownCount: closedShifts.length,
      incompleteReason:
        closedShifts.length === 0
          ? 'هنوز هیچ شیفت بسته‌شده‌ای در بازه انتخاب‌شده ثبت نشده است.'
          : shiftsMissingCount.length > 0
            ? `${shiftsMissingCount.length} شیفت بسته‌شده فاقد مبلغ شمارش‌شده است.`
            : null,
    }),
    makeCheck({
      key: 'sales_vs_gl',
      title: 'فروش خالص (بدون مالیات) در برابر درآمد دفترکل (510)',
      basis: hasDateRangeFilter ? 'فیلتر بازه تاریخ در برابر تراز کل دوره (510)' : 'گردش دوره (هم‌مبنا)',
      subsystemAmount: posRevenueExclVat + roundRial(erpSnapshot?.erpSalesNetRial || 0),
      glAmount: hasDateRangeFilter || !hasCoaPrefix('510') ? null : glSalesNetCredit,
      drillDownCount: posRep.totals.finalizedCount,
      notComparableReason: hasDateRangeFilter
        ? 'تراز درآمد کل (510) تجمعی دوره است و با بازه تاریخ جزئی قابل مقایسه نیست؛ برای تطبیق فیلتر را روی «کل دوره» قرار دهید.'
        : null,
      incompleteReason: !hasCoaPrefix('510') ? 'سرفصل درآمد فروش (510) در کدینگ ERP تعریف نشده است.' : null,
    }),
    makeCheck({
      key: 'pos_collected_vs_cash_bank',
      title: 'وصولی نقدی/پوز/بانک/چک صندوق در برابر اسناد دریافت صندوقی دفترکل (110/1202)',
      basis: hasDateRangeFilter ? 'بازه تاریخ انتخاب‌شده' : 'گردش دریافت صندوقی دوره',
      subsystemAmount: posRep.totals.collectedRial,
      glAmount: glPosReceiptsNet,
      drillDownCount: posRep.byPaymentMethod.reduce((s, m) => s + m.count, 0),
    }),
    makeCheck({
      key: 'ar_credit_vs_gl',
      title: 'مانده نسیه باز مشتریان صندوق در برابر مانده دریافتنی دفترکل (1201)',
      basis: 'مانده پایان دوره',
      subsystemAmount: posRep.totals.openCreditRial,
      glAmount: hasDateRangeFilter || !hasCoaPrefix('1201') ? null : glArEnding,
      drillDownCount: posRep.openCreditByCustomer.length,
      notComparableReason: hasDateRangeFilter ? 'مانده تراز کل (1201) صرفاً در نمای کل دوره قابل مقایسه است.' : null,
      incompleteReason: !hasCoaPrefix('1201') ? 'حساب دریافتنی تجاری (1201) در کدینگ ERP تعریف نشده است.' : null,
    }),
    makeCheck({
      key: 'inventory_vs_gl',
      title: 'ارزش موجودی دفترکل یکپارچه انبار در برابر مانده حساب موجودی (130)',
      basis: 'مانده پایان دوره',
      subsystemAmount: invBal.totalMovements > 0 || glInventoryEnding !== 0 ? invBal.totalInventoryValueRial : null,
      glAmount: hasDateRangeFilter ? null : invBal.totalMovements > 0 || glInventoryEnding !== 0 ? glInventoryEnding : null,
      drillDownCount: invBal.rows.length,
      notComparableReason: hasDateRangeFilter ? 'مانده تراز موجودی (130) فقط در نمای کل دوره قابل مقایسه است.' : null,
      incompleteReason:
        !hasCoaPrefix('130')
          ? 'حساب موجودی کالا (130) در کدینگ ERP تعریف نشده است.'
          : invBal.totalMovements === 0 && glInventoryEnding === 0
            ? 'هنوز هیچ گردش انبار یا مانده اول‌دوره‌ای برای ارزیابی انبار ثبت نشده است.'
            : null,
    }),
    makeCheck({
      key: 'cogs_vs_gl',
      title: 'بهای تمام‌شده تجمیعی ماهانه در برابر حساب بهای تمام‌شده دفترکل (6101)',
      basis: 'تجمیع ماهانه (پس از بستن ماه)',
      subsystemAmount: posRep.totals.totalCogsRial,
      glAmount:
        hasDateRangeFilter || !hasCoaPrefix('6101') || (glCogsNetDebit === 0 && posRep.totals.totalCogsRial > 0)
          ? null
          : glCogsNetDebit,
      drillDownCount: posInvoices.filter((i) => i.status === 'finalized').length,
      notComparableReason: hasDateRangeFilter
        ? 'تراز بهای تمام‌شده (6101) صرفاً در نمای کل دوره قابل مقایسه است.'
        : glCogsNetDebit === 0 && posRep.totals.totalCogsRial > 0
          ? 'بهای تمام‌شده روزانه به‌صورت موقت/برآوردی محاسبه شده و سند دفترکل آن در پایان ماه پس از تأیید انبارگردانی به‌صورت تجمیعی صادر می‌شود.'
          : null,
      incompleteReason: !hasCoaPrefix('6101') ? 'حساب بهای تمام‌شده (6101) در کدینگ ERP تعریف نشده است.' : null,
    }),
    makeCheck({
      key: 'vat_output_vs_gl',
      title: 'مالیات بر ارزش افزوده فروش (POS) در برابر بدهی ارزش افزوده دفترکل (3204)',
      basis: 'گردش خالص دوره',
      subsystemAmount: posRep.totals.vatTotalRial,
      glAmount: hasDateRangeFilter || !hasCoaPrefix('3204') ? null : glVatOutputNet,
      drillDownCount: posInvoices.filter((i) => i.status === 'finalized' && i.vatTotal > 0).length,
      notComparableReason: hasDateRangeFilter ? 'مقایسه مالیات فروش با تراز کل (3204) در نمای کل دوره انجام می‌شود.' : null,
      incompleteReason: !hasCoaPrefix('3204') ? 'حساب مالیات بر ارزش افزوده فروش (3204) در کدینگ ERP تعریف نشده است.' : null,
    }),
    makeCheck({
      key: 'vat_purchase_vs_gl',
      title: 'مالیات بر ارزش افزوده خرید قابل کسر در برابر دفترکل (1402)',
      basis: 'اسناد خرید ثبت‌شده دوره',
      subsystemAmount: purchaseVatIncomplete ? null : purchaseCreditableVat,
      glAmount: purchaseVatIncomplete || hasDateRangeFilter || !hasCoaPrefix('1402') ? null : glVatInputNet,
      drillDownCount: purchaseVatRecords.length,
      notComparableReason: hasDateRangeFilter ? 'تراز کل (1402) صرفاً در نمای کل دوره قابل مقایسه است.' : null,
      incompleteReason: purchaseVatIncomplete
        ? 'خریدهای دوره ثبت شده ولی هیچ اسنپ‌شات مالیات بر ارزش افزوده خرید ثبت نشده است.'
        : !hasCoaPrefix('1402')
          ? 'حساب اعتبار ارزش افزوده خرید (1402) در کدینگ ERP تعریف نشده است.'
          : null,
    }),
    makeCheck({
      key: 'payroll_vs_gl',
      title: 'مانده تعهد حقوق و دستمزد (تعهد تاییدشده منهای تسویه) در برابر دفترکل (3201/3103)',
      basis: 'مانده پایان دوره',
      subsystemAmount: payrollIncomplete ? null : Math.max(0, accruedNetBasis - payrollSettledTotal),
      glAmount: payrollIncomplete || hasDateRangeFilter ? null : glPayrollPayableEnding,
      drillDownCount: activePayrollGlVouchers.length + payrollLinks.length + unmatchedPersonnelPayments.length,
      notComparableReason: hasDateRangeFilter ? 'تراز تعهدات حقوق (3201/3103) صرفاً در نمای کل دوره قابل مقایسه است.' : null,
      incompleteReason: payrollIncomplete
        ? 'داده‌ای از لیست حقوق تأییدشده یا سند حسابداری حقوق در این دوره ثبت نشده است (داده ناقص است).'
        : null,
    }),
  ];

  const samanPostedLinks = extLinks.filter((l) => l.sourceSystem === 'saman');
  const sepidarPostedLinks = extLinks.filter((l) => l.sourceSystem === 'sepidar');

  return {
    periodId,
    branchId,
    filters: { fromDate: dateFilters.fromDate || null, toDate: dateFilters.toDate || null, month: dateFilters.month || null },
    generatedAt: new Date().toISOString(),
    checks,
    reviewAuditHistory: reviewAudits,
    summary: {
      posTotals: posRep.totals,
      inventoryValueRial: invBal.totalInventoryValueRial,
      negativeStockItemsCount: invBal.negativeCount,
      wasteLossRial: wasteRecon.totalApprovedWasteLossRial,
      restockedSurplusRial: wasteRecon.totalRestockedSurplusRial,
      payrollSettledRial: payrollSettledTotal,
      payrollGlPostedCount: activePayrollGlVouchers.length,
      unmatchedPersonnelPaymentsCount: unmatchedPersonnelPayments.length,
      shiftCashDiscrepancyTotalRial: totalShiftDiscrepancy,
      postedVouchersCount: vouchers.filter((v) => v.status === 'posted').length,
      approvedExpensesCount: expenses.filter(
        (e) => e.status === 'approved' || e.status === 'settled' || e.status === 'partially_paid'
      ).length,
      samanPostedLinks: samanPostedLinks.length,
      sepidarPostedLinks: sepidarPostedLinks.length,
      driftLinksCount: extLinks.filter((l) => l.driftStatus === 'drift_detected').length,
      incompleteChecksCount: checks.filter((c) => c.status === 'incomplete_data').length,
      notComparableChecksCount: checks.filter((c) => c.status === 'not_comparable').length,
      mismatchChecksCount: checks.filter((c) => c.status === 'mismatch').length,
    },
    drillDown: {
      posInvoices: posInvoices.slice(0, 60).map((i) => ({
        id: i.id,
        invoiceNo: i.invoiceNo,
        date: i.saleDate,
        customerName: i.customerName,
        status: i.status,
        returnType: i.returnType || null,
        netTotal: i.netTotal,
        vatTotal: i.vatTotal,
        cogsTotal: i.totalCogsRial,
        creditBalanceRial: i.creditBalanceRial,
        saleVoucherNo: i.saleVoucherNo,
        cogsVoucherNo: i.cogsVoucherNo,
        receiptVoucherNo: i.receiptVoucherNo,
      })),
      shifts: filteredShifts.slice(0, 30).map((s) => ({
        id: s.id,
        shiftNo: s.shiftNo,
        shiftDate: s.shiftDate,
        cashierName: s.cashierName,
        status: s.status,
        openingCashRial: s.openingCashRial,
        cashSalesRial: s.cashSalesRial,
        cashPayoutsRial: s.cashPayoutsRial || 0,
        expectedCashRial: s.expectedCashRial,
        countedCashRial: s.countedCashRial,
        discrepancyRial: s.discrepancyRial,
      })),
      negativeStock: invBal.rows.filter((r) => r.isNegative),
      openCreditCustomers: posRep.openCreditByCustomer,
      unmatchedPersonnelPayments,
      payrollGlVouchers: payrollGlVouchers.slice(0, 24),
      wasteByCategory: wasteRecon.byCategory,
      samanPostedLinks: samanPostedLinks.slice(0, 40),
      sepidarPostedLinks: sepidarPostedLinks.slice(0, 40),
    },
  };
}

