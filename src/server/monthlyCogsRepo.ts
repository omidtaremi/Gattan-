/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Daily Provisional COGS Ledger, Monthly Consolidated Actual COGS Closeout,
 * and Item <-> Sub-Item Conversion Audit Repository.
 *
 * Accounting policy enforced by design:
 * - NO daily COGS journal vouchers are posted to the General Ledger on POS sales/returns.
 * - Every sale / return / outbound issue writes a traceable operational record into
 *   `acc_daily_cogs_ledger` tagged as `provisional` («برآوردی/موقت»).
 * - At month-end, after monthly physical stock counts & variance review,
 *   `executeMonthlyCogsCloseout`:
 *     1) Re-values every daily record in that month with final weighted-average monthly rates,
 *        preserving original provisional cost + delta + monthly close reference.
 *     2) Deducts any legacy daily COGS vouchers already posted prior to this upgrade (zero double-counting).
 *     3) Posts ONE consolidated monthly COGS GL journal voucher (splitting Standard Consumption COGS
 *        and Approved Material Consumption Variance lines against Inventory).
 * - Reversal reverses the consolidated voucher via `reversePostedVoucher` (never deletes posted vouchers)
 *   and resets that month's daily records back to `provisional`.
 */

import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { getPgPoolAsync, isPostgresModeActive } from './pgDb.ts';
import { runTrackedBranchMigrations } from './migrationRunner.ts';
import {
  approveAndPostVoucher,
  createOrUpdateJournalVoucher,
  listAccounts,
  reversePostedVoucher,
  seedDefaultChartOfAccounts,
} from './accountingRepo.ts';

import type { AuthUserLike } from '../shared/rbac.ts';

async function ensureAccountsForBranch(branchId: string, actor: AuthUserLike) {
  let accounts = await listAccounts(branchId);
  if (accounts.length === 0) {
    await seedDefaultChartOfAccounts(branchId, actor);
    accounts = await listAccounts(branchId);
  }
  return accounts;
}
import {
  getInventorySettings,
  listPosInvoices,
} from './erpOperationsRepo.ts';
import type {
  DailyCogsLedgerEntry,
  MonthlyCogsCloseoutRecord,
  MonthlyParentVarianceRow,
  MonthlySubItemConsumptionRow,
} from '../shared/erpOperations.ts';
import type { ItemConversionAuditRecord } from '../types.ts';

const JALALI_MONTH_NAMES_FA: Record<number, string> = {
  1: 'فروردین',
  2: 'اردیبهشت',
  3: 'خرداد',
  4: 'تیر',
  5: 'مرداد',
  6: 'شهریور',
  7: 'مهر',
  8: 'آبان',
  9: 'آذر',
  10: 'دی',
  11: 'بهمن',
  12: 'اسفند',
};

function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

function roundRial(n: unknown): number {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v) : 0;
}

function clampStr(v: unknown, maxLen: number): string {
  return String(v ?? '').trim().slice(0, maxLen);
}

export function parseJalaliYearMonth(dateStr: string): { year: number; month: number } {
  const clean = String(dateStr || '').trim();
  const m = clean.match(/^(\d{4})[/-](\d{1,2})/);
  if (!m) return { year: 1405, month: 1 };
  return {
    year: Number(m[1]) || 1405,
    month: Math.min(12, Math.max(1, Number(m[2]) || 1)),
  };
}

// Local in-memory fallback when PostgreSQL is offline/disabled
export const localMonthlyCogsStore: {
  dailyLedger: DailyCogsLedgerEntry[];
  monthlyCloseouts: MonthlyCogsCloseoutRecord[];
  itemConversionAudits: Array<ItemConversionAuditRecord & { branchId: string }>;
} = {
  dailyLedger: [],
  monthlyCloseouts: [],
  itemConversionAudits: [],
};

async function getPool(branchId: string) {
  if (!isPostgresModeActive()) return { pg: false as const, pool: null };
  const pool = await getPgPoolAsync(branchId);
  if (!pool) return { pg: false as const, pool: null };
  await runTrackedBranchMigrations(pool, branchId);
  return { pg: true as const, pool };
}

function findAcc(accounts: Array<{ id: string; code: string; isActive: boolean }>, preferredId: string | null | undefined, fallbackCodes: string[]) {
  if (preferredId) {
    const byId = accounts.find((a) => a.id === preferredId && a.isActive);
    if (byId) return byId;
  }
  for (const code of fallbackCodes) {
    const exact = accounts.find((a) => a.code === code && a.isActive);
    if (exact) return exact;
  }
  for (const code of fallbackCodes) {
    const pref = accounts.find((a) => a.code.startsWith(code) && a.isActive);
    if (pref) return pref;
  }
  return null;
}

function mapDailyRow(r: any): DailyCogsLedgerEntry {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    periodId: String(r.period_id),
    jalaliYear: Number(r.jalali_year || 0),
    jalaliMonth: Number(r.jalali_month || 0),
    effectiveDate: String(r.effective_date || ''),
    sourceType: r.source_type,
    sourceDocId: String(r.source_doc_id),
    sourceDocNo: String(r.source_doc_no || ''),
    sourceMovementId: r.source_movement_id ? String(r.source_movement_id) : null,
    itemKind: r.item_kind === 'item' ? 'item' : 'product',
    itemId: String(r.item_id),
    itemCode: String(r.item_code || ''),
    itemName: String(r.item_name || ''),
    parentItemId: r.parent_item_id ? String(r.parent_item_id) : null,
    unit: String(r.unit || ''),
    qty: Number(r.qty || 0),
    provisionalUnitCostRial: roundRial(r.provisional_unit_cost_rial),
    provisionalTotalCogsRial: roundRial(r.provisional_total_cogs_rial),
    finalUnitCostRial: r.final_unit_cost_rial !== null && r.final_unit_cost_rial !== undefined ? roundRial(r.final_unit_cost_rial) : null,
    finalTotalCogsRial: r.final_total_cogs_rial !== null && r.final_total_cogs_rial !== undefined ? roundRial(r.final_total_cogs_rial) : null,
    adjustmentDeltaRial: roundRial(r.adjustment_delta_rial),
    costingStatus: r.costing_status || 'provisional',
    legacyDailyVoucherId: r.legacy_daily_voucher_id ? String(r.legacy_daily_voucher_id) : null,
    legacyDailyVoucherNo: r.legacy_daily_voucher_no ? String(r.legacy_daily_voucher_no) : null,
    monthlyCloseId: r.monthly_close_id ? String(r.monthly_close_id) : null,
    monthlyCloseVoucherId: r.monthly_close_voucher_id ? String(r.monthly_close_voucher_id) : null,
    monthlyCloseVoucherNo: r.monthly_close_voucher_no ? String(r.monthly_close_voucher_no) : null,
    consumedSubItemsJson: Array.isArray(r.consumed_sub_items_json) ? r.consumed_sub_items_json : [],
    createdBy: String(r.created_by || 'system'),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function mapCloseoutRow(r: any): MonthlyCogsCloseoutRecord {
  return {
    id: String(r.id),
    closeNo: String(r.close_no),
    branchId: String(r.branch_id),
    periodId: String(r.period_id),
    jalaliYear: Number(r.jalali_year),
    jalaliMonth: Number(r.jalali_month),
    monthLabel: String(r.month_label || ''),
    openingAuditId: r.opening_audit_id ? String(r.opening_audit_id) : null,
    closingAuditId: r.closing_audit_id ? String(r.closing_audit_id) : null,
    status: r.status === 'reversed' ? 'reversed' : 'finalized',
    totalProvisionalCogsRial: roundRial(r.total_provisional_cogs_rial),
    totalFinalStandardCogsRial: roundRial(r.total_final_standard_cogs_rial),
    totalVarianceCogsRial: roundRial(r.total_variance_cogs_rial),
    totalFinalCogsRial: roundRial(r.total_final_cogs_rial),
    legacyAlreadyPostedCogsRial: roundRial(r.legacy_already_posted_cogs_rial),
    netPostedMonthlyGlRial: roundRial(r.net_posted_monthly_gl_rial),
    adjustedDailyRecordCount: Number(r.adjusted_daily_record_count || 0),
    consolidatedVoucherId: r.consolidated_voucher_id ? String(r.consolidated_voucher_id) : null,
    consolidatedVoucherNo: r.consolidated_voucher_no ? String(r.consolidated_voucher_no) : null,
    reversalVoucherId: r.reversal_voucher_id ? String(r.reversal_voucher_id) : null,
    reversalVoucherNo: r.reversal_voucher_no ? String(r.reversal_voucher_no) : null,
    reversalReason: r.reversal_reason ? String(r.reversal_reason) : null,
    subItemBreakdown: Array.isArray(r.sub_item_breakdown_json) ? r.sub_item_breakdown_json : [],
    parentVarianceBreakdown: Array.isArray(r.parent_variance_breakdown_json) ? r.parent_variance_breakdown_json : [],
    notes: r.notes ? String(r.notes) : null,
    closedBy: String(r.closed_by || 'system'),
    closedAt: new Date(r.closed_at).toISOString(),
    reversedBy: r.reversed_by ? String(r.reversed_by) : null,
    reversedAt: r.reversed_at ? new Date(r.reversed_at).toISOString() : null,
  };
}

// ============================================================================
// 1. RECORD OPERATIONAL DAILY PROVISIONAL COGS (NO DAILY GL VOUCHER)
// ============================================================================

export async function recordDailyProvisionalCogsEntry(
  branchId: string,
  periodId: string,
  payload: {
    effectiveDate: string;
    sourceType: 'pos_sale' | 'pos_return' | 'waste_sale' | 'inventory_issue';
    sourceDocId: string;
    sourceDocNo: string;
    sourceMovementId?: string | null;
    itemKind: 'item' | 'product';
    itemId: string;
    itemCode?: string;
    itemName: string;
    parentItemId?: string | null;
    unit?: string;
    qty: number;
    provisionalUnitCostRial: number;
    provisionalTotalCogsRial: number;
    legacyDailyVoucherId?: string | null;
    legacyDailyVoucherNo?: string | null;
  },
  actor: AuthUserLike,
  txClient?: PoolClient
): Promise<DailyCogsLedgerEntry> {
  const { year, month } = parseJalaliYearMonth(payload.effectiveDate);
  const nowIso = new Date().toISOString();
  const entry: DailyCogsLedgerEntry = {
    id: genId('dcogs'),
    branchId,
    periodId,
    jalaliYear: year,
    jalaliMonth: month,
    effectiveDate: clampStr(payload.effectiveDate, 20),
    sourceType: payload.sourceType,
    sourceDocId: clampStr(payload.sourceDocId, 120),
    sourceDocNo: clampStr(payload.sourceDocNo, 80),
    sourceMovementId: payload.sourceMovementId ? clampStr(payload.sourceMovementId, 120) : null,
    itemKind: payload.itemKind === 'item' ? 'item' : 'product',
    itemId: clampStr(payload.itemId, 120),
    itemCode: clampStr(payload.itemCode || '', 80),
    itemName: clampStr(payload.itemName, 200),
    parentItemId: payload.parentItemId ? clampStr(payload.parentItemId, 120) : null,
    unit: clampStr(payload.unit || '', 40),
    qty: Number(Number(payload.qty || 0).toFixed(4)),
    provisionalUnitCostRial: roundRial(payload.provisionalUnitCostRial),
    provisionalTotalCogsRial: roundRial(payload.provisionalTotalCogsRial),
    finalUnitCostRial: null,
    finalTotalCogsRial: null,
    adjustmentDeltaRial: 0,
    costingStatus: 'provisional',
    legacyDailyVoucherId: payload.legacyDailyVoucherId || null,
    legacyDailyVoucherNo: payload.legacyDailyVoucherNo || null,
    monthlyCloseId: null,
    monthlyCloseVoucherId: null,
    monthlyCloseVoucherNo: null,
    consumedSubItemsJson: [],
    createdBy: actor.fullName || actor.username || 'system',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (txClient) {
    await txClient.query(
      `INSERT INTO acc_daily_cogs_ledger (
        id, branch_id, period_id, jalali_year, jalali_month, effective_date,
        source_type, source_doc_id, source_doc_no, source_movement_id,
        item_kind, item_id, item_code, item_name, parent_item_id, unit, qty,
        provisional_unit_cost_rial, provisional_total_cogs_rial,
        adjustment_delta_rial, costing_status,
        legacy_daily_voucher_id, legacy_daily_voucher_no,
        consumed_sub_items_json, created_by
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,0,'provisional',$20,$21,'[]'::jsonb,$22
      )`,
      [
        entry.id,
        entry.branchId,
        entry.periodId,
        entry.jalaliYear,
        entry.jalaliMonth,
        entry.effectiveDate,
        entry.sourceType,
        entry.sourceDocId,
        entry.sourceDocNo,
        entry.sourceMovementId,
        entry.itemKind,
        entry.itemId,
        entry.itemCode,
        entry.itemName,
        entry.parentItemId,
        entry.unit,
        entry.qty,
        entry.provisionalUnitCostRial,
        entry.provisionalTotalCogsRial,
        entry.legacyDailyVoucherId,
        entry.legacyDailyVoucherNo,
        entry.createdBy,
      ]
    );
    return entry;
  }

  const { pg, pool } = await getPool(branchId);
  if (!pg || !pool) {
    localMonthlyCogsStore.dailyLedger.push(entry);
    return entry;
  }

  await pool.query(
    `INSERT INTO acc_daily_cogs_ledger (
      id, branch_id, period_id, jalali_year, jalali_month, effective_date,
      source_type, source_doc_id, source_doc_no, source_movement_id,
      item_kind, item_id, item_code, item_name, parent_item_id, unit, qty,
      provisional_unit_cost_rial, provisional_total_cogs_rial,
      adjustment_delta_rial, costing_status,
      legacy_daily_voucher_id, legacy_daily_voucher_no,
      consumed_sub_items_json, created_by
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,0,'provisional',$20,$21,'[]'::jsonb,$22
    )`,
    [
      entry.id,
      entry.branchId,
      entry.periodId,
      entry.jalaliYear,
      entry.jalaliMonth,
      entry.effectiveDate,
      entry.sourceType,
      entry.sourceDocId,
      entry.sourceDocNo,
      entry.sourceMovementId,
      entry.itemKind,
      entry.itemId,
      entry.itemCode,
      entry.itemName,
      entry.parentItemId,
      entry.unit,
      entry.qty,
      entry.provisionalUnitCostRial,
      entry.provisionalTotalCogsRial,
      entry.legacyDailyVoucherId,
      entry.legacyDailyVoucherNo,
      entry.createdBy,
    ]
  );
  return entry;
}

export async function markDailyCogsReversedForDoc(
  branchId: string,
  periodId: string,
  sourceDocId: string
): Promise<void> {
  const { pg, pool } = await getPool(branchId);
  if (!pg || !pool) {
    for (const r of localMonthlyCogsStore.dailyLedger) {
      if (r.branchId === branchId && r.periodId === periodId && r.sourceDocId === sourceDocId) {
        r.costingStatus = 'reversed';
        r.updatedAt = new Date().toISOString();
      }
    }
    return;
  }
  await pool.query(
    `UPDATE acc_daily_cogs_ledger
     SET costing_status = 'reversed', updated_at = NOW()
     WHERE branch_id = $1 AND period_id = $2 AND source_doc_id = $3 AND costing_status = 'provisional'`,
    [branchId, periodId, sourceDocId]
  );
}

export async function listDailyCogsLedger(
  branchId: string,
  periodId: string,
  filters?: { jalaliYear?: number; jalaliMonth?: number; costingStatus?: string }
): Promise<DailyCogsLedgerEntry[]> {
  const { pg, pool } = await getPool(branchId);
  if (!pg || !pool) {
    return localMonthlyCogsStore.dailyLedger
      .filter((r) => {
        if (r.branchId !== branchId || r.periodId !== periodId) return false;
        if (filters?.jalaliYear && r.jalaliYear !== filters.jalaliYear) return false;
        if (filters?.jalaliMonth && r.jalaliMonth !== filters.jalaliMonth) return false;
        if (filters?.costingStatus && r.costingStatus !== filters.costingStatus) return false;
        return true;
      })
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
  }

  const conds: string[] = ['branch_id = $1', 'period_id = $2'];
  const params: any[] = [branchId, periodId];
  if (filters?.jalaliYear) {
    params.push(Number(filters.jalaliYear));
    conds.push(`jalali_year = $${params.length}`);
  }
  if (filters?.jalaliMonth) {
    params.push(Number(filters.jalaliMonth));
    conds.push(`jalali_month = $${params.length}`);
  }
  if (filters?.costingStatus) {
    params.push(String(filters.costingStatus));
    conds.push(`costing_status = $${params.length}`);
  }

  const res = await pool.query(
    `SELECT * FROM acc_daily_cogs_ledger
     WHERE ${conds.join(' AND ')}
     ORDER BY effective_date DESC, created_at DESC`,
    params
  );
  return res.rows.map(mapDailyRow);
}

export async function listMonthlyCogsCloseouts(
  branchId: string,
  periodId: string
): Promise<MonthlyCogsCloseoutRecord[]> {
  const { pg, pool } = await getPool(branchId);
  if (!pg || !pool) {
    return localMonthlyCogsStore.monthlyCloseouts
      .filter((r) => r.branchId === branchId && r.periodId === periodId)
      .sort((a, b) => b.closedAt.localeCompare(a.closedAt));
  }

  const res = await pool.query(
    `SELECT * FROM acc_monthly_cogs_closeouts
     WHERE branch_id = $1 AND period_id = $2
     ORDER BY jalali_year DESC, jalali_month DESC, closed_at DESC`,
    [branchId, periodId]
  );
  return res.rows.map(mapCloseoutRow);
}

// ============================================================================
// 2. EXECUTE MONTHLY CONSOLIDATED ACTUAL COGS CLOSEOUT
// ============================================================================

export async function executeMonthlyCogsCloseout(
  branchId: string,
  periodId: string,
  payload: {
    jalaliYear: number;
    jalaliMonth: number;
    closeDate: string;
    openingAuditId?: string | null;
    closingAuditId?: string | null;
    subItemBreakdown: MonthlySubItemConsumptionRow[];
    parentVarianceBreakdown: MonthlyParentVarianceRow[];
    productFinalUnitCosts?: Record<string, number>; // optional per-product final unit cost map
    notes?: string | null;
  },
  actor: AuthUserLike
): Promise<MonthlyCogsCloseoutRecord> {
  const jalaliYear = Number(payload.jalaliYear);
  const jalaliMonth = Number(payload.jalaliMonth);
  if (!jalaliYear || jalaliMonth < 1 || jalaliMonth > 12) {
    throw new Error('سال و ماه شمسی برای بستن بهای تمام‌شده ماهانه معتبر نیست.');
  }
  const closeDate = clampStr(payload.closeDate || `${jalaliYear}/${String(jalaliMonth).padStart(2, '0')}/29`, 20);
  const monthName = JALALI_MONTH_NAMES_FA[jalaliMonth] || `ماه ${jalaliMonth}`;
  const monthLabel = `${monthName} ${jalaliYear}`;
  const monthPrefix = `${jalaliYear}/${String(jalaliMonth).padStart(2, '0')}/`;

  // Prevent closing while unreviewed large material variances remain pending_review if explicitly flagged
  const subItemBreakdown = Array.isArray(payload.subItemBreakdown) ? payload.subItemBreakdown : [];
  const parentVarianceBreakdown = Array.isArray(payload.parentVarianceBreakdown)
    ? payload.parentVarianceBreakdown
    : [];

  // Check for existing active closeout for this month
  const existingCloseouts = await listMonthlyCogsCloseouts(branchId, periodId);
  const duplicate = existingCloseouts.find(
    (c) => c.status === 'finalized' && c.jalaliYear === jalaliYear && c.jalaliMonth === jalaliMonth
  );
  if (duplicate) {
    throw new Error(
      `بستن ماهانه ${monthLabel} قبلاً با شماره ${duplicate.closeNo} (سند ${duplicate.consolidatedVoucherNo || '—'}) قطعی شده است. برای اصلاح مجدد ابتدا سند بستن قبلی را برگشت بزنید.`
    );
  }

  // Ensure daily ledger rows exist for POS invoices of this month (backfill legacy POS invoices without daily ledger row)
  const monthPosInvoices = (await listPosInvoices(branchId, periodId)).filter(
    (inv) =>
      inv.saleDate &&
      inv.saleDate.startsWith(monthPrefix) &&
      inv.status !== 'suspended' &&
      inv.status !== 'voided'
  );

  let dailyRows = (await listDailyCogsLedger(branchId, periodId, { jalaliYear, jalaliMonth })).filter(
    (r) => r.costingStatus !== 'reversed'
  );

  const existingDocIds = new Set(
    dailyRows.map((d, idx) => `${d.sourceType}:${d.sourceDocId}:${d.itemId}:${d.id || idx}`)
  );
  const existingDocCounts = new Map<string, number>();
  for (const d of dailyRows) {
    const baseKey = `${d.sourceType}:${d.sourceDocId}:${d.itemId}`;
    existingDocCounts.set(baseKey, (existingDocCounts.get(baseKey) || 0) + 1);
  }
  for (const inv of monthPosInvoices) {
    const isReturn = Boolean(
      inv.originalInvoiceId || inv.returnType === 'full' || inv.returnType === 'partial'
    );
    const srcType = isReturn ? 'pos_return' : 'pos_sale';
    const sign = isReturn ? -1 : 1;
    const seenLineCounts = new Map<string, number>();
    const invLines = inv.lines || [];
    for (let lineIdx = 0; lineIdx < invLines.length; lineIdx++) {
      const ln = invLines[lineIdx];
      const baseKey = `${srcType}:${inv.id}:${ln.productId}`;
      const occ = (seenLineCounts.get(baseKey) || 0) + 1;
      seenLineCounts.set(baseKey, occ);
      if (occ <= (existingDocCounts.get(baseKey) || 0)) continue;
      const inserted = await recordDailyProvisionalCogsEntry(
        branchId,
        periodId,
        {
          effectiveDate: inv.saleDate,
          sourceType: srcType,
          sourceDocId: inv.id,
          sourceDocNo: inv.invoiceNo,
          itemKind: 'product',
          itemId: ln.productId,
          itemCode: ln.productCode || '',
          itemName: ln.productName,
          unit: ln.unit || 'عدد',
          qty: sign * Math.abs(Number(ln.qty || 0)),
          provisionalUnitCostRial: roundRial(ln.unitCogsRial || 0),
          provisionalTotalCogsRial: sign * Math.abs(roundRial(ln.lineCogsRial || 0)),
          legacyDailyVoucherId: inv.cogsVoucherId || null,
          legacyDailyVoucherNo: inv.cogsVoucherNo || null,
        },
        actor
      );
      dailyRows.push(inserted);
      existingDocCounts.set(baseKey, occ);
      existingDocIds.add(`${baseKey}:${lineIdx}`);
    }
  }

  // Compute monthly standard vs variance totals from parentVarianceBreakdown (or subItemBreakdown fallback)
  let totalFinalStandardCogsRial = 0;
  let totalVarianceCogsRial = 0;
  let totalFinalCogsRial = 0;
  const hasExplicitBreakdown = parentVarianceBreakdown.length > 0 || subItemBreakdown.length > 0;

  if (parentVarianceBreakdown.length > 0) {
    for (const row of parentVarianceBreakdown) {
      totalFinalStandardCogsRial += roundRial(row.theoreticalCostRial);
      totalVarianceCogsRial += roundRial(row.varianceCostRial);
      totalFinalCogsRial += roundRial(row.actualCostRial);
    }
  } else if (subItemBreakdown.length > 0) {
    for (const row of subItemBreakdown) {
      totalFinalCogsRial += roundRial(row.actualConsumptionValueRial);
    }
    totalFinalStandardCogsRial = totalFinalCogsRial;
  }

  const totalProvisionalCogsRial = dailyRows.reduce(
    (s, r) => s + roundRial(r.provisionalTotalCogsRial),
    0
  );

  // Only fall back to provisional totals when NO physical breakdown was supplied (preserve explicit zero cost)
  if (!hasExplicitBreakdown && totalProvisionalCogsRial > 0) {
    totalFinalCogsRial = totalProvisionalCogsRial;
    totalFinalStandardCogsRial = totalProvisionalCogsRial;
    totalVarianceCogsRial = 0;
  }

  // Anti-double-counting: sum any legacy daily POS COGS vouchers ALREADY posted in this month
  const legacyAlreadyPostedCogsRial = monthPosInvoices.reduce((sum, inv) => {
    if (!inv.cogsVoucherId) return sum;
    const isReturn = Boolean(
      inv.originalInvoiceId || inv.returnType === 'full' || inv.returnType === 'partial'
    );
    const sign = isReturn ? -1 : 1;
    return sum + sign * Math.abs(roundRial(inv.totalCogsRial || 0));
  }, 0);

  const netPostedMonthlyGlRial = roundRial(totalFinalCogsRial - legacyAlreadyPostedCogsRial);

  const closeId = genId('mcogs');
  const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
  const { pg, pool } = await getPool(branchId);

  const accounts = await ensureAccountsForBranch(branchId, actor);
  const invSettings = await getInventorySettings(branchId, periodId);
  const cogsAcc = findAcc(accounts, invSettings.cogsAccountId, ['6101', '7101', '6102']);
  const varianceAcc = findAcc(accounts, invSettings.wasteLossAccountId, ['6103', '6102', '6101', '7102']) || cogsAcc;
  const invRawAcc = findAcc(
    accounts,
    invSettings.inventoryRawAccountId || invSettings.inventoryFinishedAccountId,
    ['1301', '1302', '1303']
  );

  // Re-value daily operational COGS records cleanly:
  // Explicit productFinalUnitCosts rows are honored first; remaining rows share the residual proportionally
  // and rounding delta is plugged onto the largest-magnitude positive non-explicit row.
  const productFinalMap = payload.productFinalUnitCosts || {};
  const consumedSubSummary = subItemBreakdown
    .filter((s) => Math.abs(s.actualConsumptionQty) > 0.0001)
    .slice(0, 30)
    .map((s) => ({
      subItemId: s.itemId,
      subItemName: s.itemName,
      parentItemId: s.parentItemId,
      qty: s.actualConsumptionQty,
      unitCostRial: s.weightedAvgUnitCostRial,
      totalCostRial: s.actualConsumptionValueRial,
    }));

  const explicitFinalByIdx = new Map<number, number>();
  let explicitSumRial = 0;
  let nonExplicitProvSumRial = 0;
  for (let idx = 0; idx < dailyRows.length; idx++) {
    const row = dailyRows[idx];
    const absQty = Math.abs(Number(row.qty || 0));
    const sign = row.qty < 0 ? -1 : 1;
    const hasExplicitUnitCost =
      Object.prototype.hasOwnProperty.call(productFinalMap, row.itemId) &&
      Number.isFinite(Number(productFinalMap[row.itemId])) &&
      Number(productFinalMap[row.itemId]) >= 0 &&
      absQty > 0;
    if (hasExplicitUnitCost) {
      const explicitTotal = sign * roundRial(absQty * Number(productFinalMap[row.itemId]));
      explicitFinalByIdx.set(idx, explicitTotal);
      explicitSumRial += explicitTotal;
    } else {
      nonExplicitProvSumRial += roundRial(row.provisionalTotalCogsRial);
    }
  }

  const remainingTargetRial = roundRial(totalFinalCogsRial - explicitSumRial);
  const ratio = nonExplicitProvSumRial !== 0 ? remainingTargetRial / nonExplicitProvSumRial : 1;

  const updatedDailyList: Array<{
    id: string;
    finalUnitCostRial: number;
    finalTotalCogsRial: number;
    adjustmentDeltaRial: number;
  }> = [];

  let allocatedNonExplicit = 0;
  let plugCandidateIdx = -1;
  let plugCandidateMag = -1;

  for (let idx = 0; idx < dailyRows.length; idx++) {
    const row = dailyRows[idx];
    const absQty = Math.abs(Number(row.qty || 0));
    let finalTotal: number;
    if (explicitFinalByIdx.has(idx)) {
      finalTotal = explicitFinalByIdx.get(idx)!;
    } else if (nonExplicitProvSumRial !== 0) {
      finalTotal = roundRial(row.provisionalTotalCogsRial * ratio);
      allocatedNonExplicit += finalTotal;
      if (finalTotal > 0 && finalTotal > plugCandidateMag) {
        plugCandidateMag = finalTotal;
        plugCandidateIdx = idx;
      }
    } else {
      finalTotal = roundRial(row.provisionalTotalCogsRial);
      allocatedNonExplicit += finalTotal;
    }
    const finalUnit = absQty > 0.0001 ? Math.abs(roundRial(finalTotal / absQty)) : 0;
    const delta = roundRial(finalTotal - row.provisionalTotalCogsRial);
    updatedDailyList.push({
      id: row.id,
      finalUnitCostRial: finalUnit,
      finalTotalCogsRial: finalTotal,
      adjustmentDeltaRial: delta,
    });
  }

  if (nonExplicitProvSumRial !== 0 && plugCandidateIdx >= 0) {
    const roundingDelta = roundRial(remainingTargetRial - allocatedNonExplicit);
    if (roundingDelta !== 0) {
      const targetRow = dailyRows[plugCandidateIdx];
      const targetAbsQty = Math.abs(Number(targetRow.qty || 0));
      const adjustedTotal = roundRial(updatedDailyList[plugCandidateIdx].finalTotalCogsRial + roundingDelta);
      updatedDailyList[plugCandidateIdx].finalTotalCogsRial = adjustedTotal;
      updatedDailyList[plugCandidateIdx].finalUnitCostRial =
        targetAbsQty > 0.0001 ? Math.abs(roundRial(adjustedTotal / targetAbsQty)) : 0;
      updatedDailyList[plugCandidateIdx].adjustmentDeltaRial = roundRial(
        adjustedTotal - targetRow.provisionalTotalCogsRial
      );
    }
  }

  const buildGlLines = (closeNoValue: string) => {
    const glLines: Array<{ accountId: string; debit: number; credit: number; description: string }> = [];
    const stdPortion = roundRial(totalFinalStandardCogsRial - legacyAlreadyPostedCogsRial);
    const varPortion = roundRial(netPostedMonthlyGlRial - stdPortion);

    if (stdPortion > 0 && cogsAcc) {
      glLines.push({
        accountId: cogsAcc.id,
        debit: stdPortion,
        credit: 0,
        description: `بهای تمام‌شده مصرف استاندارد ${monthLabel} (${closeNoValue})`,
      });
    } else if (stdPortion < 0 && cogsAcc) {
      glLines.push({
        accountId: cogsAcc.id,
        debit: 0,
        credit: Math.abs(stdPortion),
        description: `تعدیل کاهشی بهای تمام‌شده استاندارد ${monthLabel} (${closeNoValue})`,
      });
    }

    if (varPortion > 0 && varianceAcc) {
      glLines.push({
        accountId: varianceAcc.id,
        debit: varPortion,
        credit: 0,
        description: `مغایرت و انحراف مصرف واقعی مواد ${monthLabel} (${closeNoValue})`,
      });
    } else if (varPortion < 0 && varianceAcc) {
      glLines.push({
        accountId: varianceAcc.id,
        debit: 0,
        credit: Math.abs(varPortion),
        description: `تعدیل صرفه‌جویی / اضافه انبارگردانی مواد ${monthLabel} (${closeNoValue})`,
      });
    }

    if (netPostedMonthlyGlRial > 0 && invRawAcc) {
      glLines.push({
        accountId: invRawAcc.id,
        debit: 0,
        credit: netPostedMonthlyGlRial,
        description: `کاهش تجمیعی موجودی مواد و کالای مصرفی ${monthLabel} (${closeNoValue})`,
      });
    } else if (netPostedMonthlyGlRial < 0 && invRawAcc) {
      glLines.push({
        accountId: invRawAcc.id,
        debit: Math.abs(netPostedMonthlyGlRial),
        credit: 0,
        description: `تعدیل افزایشی موجودی پایان ماه ${monthLabel} (${closeNoValue})`,
      });
    }
    return glLines;
  };

  let closeNo = `MCOGS-${jalaliYear}${String(jalaliMonth).padStart(2, '0')}-${String(
    existingCloseouts.length + 1
  ).padStart(2, '0')}`;
  let consolidatedVoucherId: string | null = null;
  let consolidatedVoucherNo: string | null = null;
  const nowIso = new Date().toISOString();

  if (!pg || !pool) {
    try {
      const alloc = await allocateFormattedDocumentNumber(branchId, periodId, 'monthly_cogs_closeout');
      if (alloc?.docNo) closeNo = alloc.docNo;
    } catch {
      // Keep fallback formatted number when sequence type is not configured locally
    }
    if (netPostedMonthlyGlRial !== 0 && cogsAcc && invRawAcc) {
      const { voucher } = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: closeDate,
          effectiveDate: closeDate,
          voucherType: 'normal',
          description: `سند تجمیعی بهای تمام‌شده واقعی ماهانه ${monthLabel} (${closeNo})`,
          referenceNo: closeNo,
          sourceSystem: 'erp',
          sourceType: 'monthly_cogs_closeout',
          sourceDocumentId: closeId,
          sourceKey: `monthly_cogs_close:${branchId}:${periodId}:${jalaliYear}:${jalaliMonth}:${closeId}`,
          lines: buildGlLines(closeNo),
        },
        actor
      );
      const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
      });
      consolidatedVoucherId = posted.id;
      consolidatedVoucherNo = String(posted.voucherNo);
    }

    const record: MonthlyCogsCloseoutRecord = {
      id: closeId,
      closeNo,
      branchId,
      periodId,
      jalaliYear,
      jalaliMonth,
      monthLabel,
      openingAuditId: payload.openingAuditId || null,
      closingAuditId: payload.closingAuditId || null,
      status: 'finalized',
      totalProvisionalCogsRial,
      totalFinalStandardCogsRial,
      totalVarianceCogsRial,
      totalFinalCogsRial,
      legacyAlreadyPostedCogsRial,
      netPostedMonthlyGlRial,
      adjustedDailyRecordCount: updatedDailyList.length,
      consolidatedVoucherId,
      consolidatedVoucherNo,
      reversalVoucherId: null,
      reversalVoucherNo: null,
      reversalReason: null,
      subItemBreakdown,
      parentVarianceBreakdown,
      notes: payload.notes ? clampStr(`${payload.notes} [تاریخ بستن: ${closeDate}]`, 500) : `تاریخ بستن: ${closeDate}`,
      closedBy: actor.fullName || actor.username || 'system',
      closedAt: nowIso,
      reversedBy: null,
      reversedAt: null,
    };

    for (const u of updatedDailyList) {
      const target = localMonthlyCogsStore.dailyLedger.find((d) => d.id === u.id);
      if (target) {
        target.finalUnitCostRial = u.finalUnitCostRial;
        target.finalTotalCogsRial = u.finalTotalCogsRial;
        target.adjustmentDeltaRial = u.adjustmentDeltaRial;
        target.costingStatus = 'finalized';
        target.monthlyCloseId = closeId;
        target.monthlyCloseVoucherId = consolidatedVoucherId;
        target.monthlyCloseVoucherNo = consolidatedVoucherNo;
        target.consumedSubItemsJson = consumedSubSummary;
        target.updatedAt = nowIso;
      }
    }
    localMonthlyCogsStore.monthlyCloseouts.push(record);
    return record;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query('SAVEPOINT sp_mcogs_seq');
    try {
      const alloc = await allocateFormattedDocumentNumber(branchId, periodId, 'monthly_cogs_closeout', client);
      if (alloc?.docNo) closeNo = alloc.docNo;
      await client.query('RELEASE SAVEPOINT sp_mcogs_seq');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_mcogs_seq');
      await client.query('RELEASE SAVEPOINT sp_mcogs_seq');
    }

    if (netPostedMonthlyGlRial !== 0 && cogsAcc && invRawAcc) {
      const { voucher } = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: closeDate,
          effectiveDate: closeDate,
          voucherType: 'normal',
          description: `سند تجمیعی بهای تمام‌شده واقعی ماهانه ${monthLabel} (${closeNo})`,
          referenceNo: closeNo,
          sourceSystem: 'erp',
          sourceType: 'monthly_cogs_closeout',
          sourceDocumentId: closeId,
          sourceKey: `monthly_cogs_close:${branchId}:${periodId}:${jalaliYear}:${jalaliMonth}:${closeId}`,
          lines: buildGlLines(closeNo),
        },
        actor,
        { txClient: client }
      );
      const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
        txClient: client,
      });
      consolidatedVoucherId = posted.id;
      consolidatedVoucherNo = String(posted.voucherNo);
    }

    const record: MonthlyCogsCloseoutRecord = {
      id: closeId,
      closeNo,
      branchId,
      periodId,
      jalaliYear,
      jalaliMonth,
      monthLabel,
      openingAuditId: payload.openingAuditId || null,
      closingAuditId: payload.closingAuditId || null,
      status: 'finalized',
      totalProvisionalCogsRial,
      totalFinalStandardCogsRial,
      totalVarianceCogsRial,
      totalFinalCogsRial,
      legacyAlreadyPostedCogsRial,
      netPostedMonthlyGlRial,
      adjustedDailyRecordCount: updatedDailyList.length,
      consolidatedVoucherId,
      consolidatedVoucherNo,
      reversalVoucherId: null,
      reversalVoucherNo: null,
      reversalReason: null,
      subItemBreakdown,
      parentVarianceBreakdown,
      notes: payload.notes ? clampStr(`${payload.notes} [تاریخ بستن: ${closeDate}]`, 500) : `تاریخ بستن: ${closeDate}`,
      closedBy: actor.fullName || actor.username || 'system',
      closedAt: nowIso,
      reversedBy: null,
      reversedAt: null,
    };

    await client.query(
      `INSERT INTO acc_monthly_cogs_closeouts (
        id, close_no, branch_id, period_id, jalali_year, jalali_month, month_label,
        opening_audit_id, closing_audit_id, status,
        total_provisional_cogs_rial, total_final_standard_cogs_rial,
        total_variance_cogs_rial, total_final_cogs_rial,
        legacy_already_posted_cogs_rial, net_posted_monthly_gl_rial,
        adjusted_daily_record_count, consolidated_voucher_id, consolidated_voucher_no,
        sub_item_breakdown_json, parent_variance_breakdown_json, notes, closed_by
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,'finalized',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20::jsonb,$21,$22
      )`,
      [
        record.id,
        record.closeNo,
        record.branchId,
        record.periodId,
        record.jalaliYear,
        record.jalaliMonth,
        record.monthLabel,
        record.openingAuditId,
        record.closingAuditId,
        record.totalProvisionalCogsRial,
        record.totalFinalStandardCogsRial,
        record.totalVarianceCogsRial,
        record.totalFinalCogsRial,
        record.legacyAlreadyPostedCogsRial,
        record.netPostedMonthlyGlRial,
        record.adjustedDailyRecordCount,
        record.consolidatedVoucherId,
        record.consolidatedVoucherNo,
        JSON.stringify(record.subItemBreakdown),
        JSON.stringify(record.parentVarianceBreakdown),
        record.notes,
        record.closedBy,
      ]
    );

    for (const u of updatedDailyList) {
      await client.query(
        `UPDATE acc_daily_cogs_ledger
         SET final_unit_cost_rial = $1,
             final_total_cogs_rial = $2,
             adjustment_delta_rial = $3,
             costing_status = 'finalized',
             monthly_close_id = $4,
             monthly_close_voucher_id = $5,
             monthly_close_voucher_no = $6,
             consumed_sub_items_json = $7::jsonb,
             updated_at = NOW()
         WHERE id = $8 AND branch_id = $9`,
        [
          u.finalUnitCostRial,
          u.finalTotalCogsRial,
          u.adjustmentDeltaRial,
          closeId,
          consolidatedVoucherId,
          consolidatedVoucherNo,
          JSON.stringify(consumedSubSummary),
          u.id,
          branchId,
        ]
      );
    }

    await client.query('COMMIT');
    return record;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function reverseMonthlyCogsCloseout(
  branchId: string,
  periodId: string,
  closeoutId: string,
  reasonInput: string,
  actor: AuthUserLike
): Promise<MonthlyCogsCloseoutRecord> {
  const list = await listMonthlyCogsCloseouts(branchId, periodId);
  const rec = list.find((c) => c.id === closeoutId);
  if (!rec) throw new Error('سند بستن ماهانه بهای تمام‌شده یافت نشد.');
  if (rec.status === 'reversed') throw new Error('این بستن ماهانه قبلاً برگشت خورده است.');

  const reason = clampStr(reasonInput || 'برگشت بستن ماهانه بهای تمام‌شده جهت اصلاح', 350);
  const savedDateMatch = rec.notes?.match(/تاریخ بستن:\s*(\d{4}\/\d{2}\/\d{2})/);
  const defaultMonthEndDay =
    rec.jalaliMonth <= 6
      ? 31
      : rec.jalaliMonth <= 11
        ? 30
        : [1, 5, 9, 13, 17, 22, 26, 30].includes(rec.jalaliYear % 33)
          ? 30
          : 29;
  const reversalDate =
    savedDateMatch?.[1] ||
    `${rec.jalaliYear}/${String(rec.jalaliMonth).padStart(2, '0')}/${String(defaultMonthEndDay).padStart(2, '0')}`;

  let revVoucherId: string | null = null;
  let revVoucherNo: string | null = null;
  if (rec.consolidatedVoucherId) {
    const rev = await reversePostedVoucher(
      branchId,
      periodId,
      rec.consolidatedVoucherId,
      `برگشت سند بستن ماهانه ${rec.closeNo}: ${reason}`,
      reversalDate,
      actor,
      { allowSystemLinkedReversal: true }
    );
    revVoucherId = rev.reversal.id;
    revVoucherNo = String(rev.reversal.voucherNo);
  }

  const nowIso = new Date().toISOString();
  const actorName = actor.fullName || actor.username || 'system';
  const { pg, pool } = await getPool(branchId);
  if (!pg || !pool) {
    rec.status = 'reversed';
    rec.reversalVoucherId = revVoucherId;
    rec.reversalVoucherNo = revVoucherNo;
    rec.reversalReason = reason;
    rec.reversedBy = actorName;
    rec.reversedAt = nowIso;
    for (const d of localMonthlyCogsStore.dailyLedger) {
      if (d.monthlyCloseId === closeoutId) {
        d.finalUnitCostRial = null;
        d.finalTotalCogsRial = null;
        d.adjustmentDeltaRial = 0;
        d.costingStatus = 'provisional';
        d.monthlyCloseId = null;
        d.monthlyCloseVoucherId = null;
        d.monthlyCloseVoucherNo = null;
        d.updatedAt = nowIso;
      }
    }
    return rec;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE acc_monthly_cogs_closeouts
       SET status = 'reversed',
           reversal_voucher_id = $1,
           reversal_voucher_no = $2,
           reversal_reason = $3,
           reversed_by = $4,
           reversed_at = NOW()
       WHERE id = $5 AND branch_id = $6`,
      [revVoucherId, revVoucherNo, reason, actorName, closeoutId, branchId]
    );
    await client.query(
      `UPDATE acc_daily_cogs_ledger
       SET final_unit_cost_rial = NULL,
           final_total_cogs_rial = NULL,
           adjustment_delta_rial = 0,
           costing_status = 'provisional',
           monthly_close_id = NULL,
           monthly_close_voucher_id = NULL,
           monthly_close_voucher_no = NULL,
           updated_at = NOW()
       WHERE monthly_close_id = $1 AND branch_id = $2`,
      [closeoutId, branchId]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return {
    ...rec,
    status: 'reversed',
    reversalVoucherId: revVoucherId,
    reversalVoucherNo: revVoucherNo,
    reversalReason: reason,
    reversedBy: actorName,
    reversedAt: nowIso,
  };
}

// ============================================================================
// 3. ITEM <-> SUB-ITEM CONVERSION AUDIT LOG
// ============================================================================

export async function recordItemConversionAudit(
  branchId: string,
  periodId: string,
  payload: Omit<ItemConversionAuditRecord, 'id' | 'periodId' | 'performedBy' | 'performedAt'>,
  actor: AuthUserLike
): Promise<ItemConversionAuditRecord> {
  const rec: ItemConversionAuditRecord = {
    id: genId('ica'),
    periodId,
    itemId: clampStr(payload.itemId, 120),
    itemCode: clampStr(payload.itemCode, 80),
    itemName: clampStr(payload.itemName, 200),
    mode: payload.mode === 'to_standalone' ? 'to_standalone' : 'to_sub_item',
    fromParentItemId: payload.fromParentItemId || null,
    toParentItemId: payload.toParentItemId || null,
    mergeStrategy: payload.mergeStrategy,
    impactSummary: payload.impactSummary,
    notes: payload.notes ? clampStr(payload.notes, 400) : undefined,
    performedBy: actor.fullName || actor.username || 'system',
    performedAt: new Date().toISOString(),
  };

  const { pg, pool } = await getPool(branchId);
  if (!pg || !pool) {
    localMonthlyCogsStore.itemConversionAudits.push({ ...rec, branchId });
    return rec;
  }

  await pool.query(
    `INSERT INTO erp_item_conversion_audit (
      id, branch_id, period_id, item_id, item_code, item_name, mode,
      from_parent_item_id, to_parent_item_id, merge_strategy,
      impact_summary_json, notes, performed_by
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13)`,
    [
      rec.id,
      branchId,
      periodId,
      rec.itemId,
      rec.itemCode,
      rec.itemName,
      rec.mode,
      rec.fromParentItemId,
      rec.toParentItemId,
      rec.mergeStrategy || null,
      JSON.stringify(rec.impactSummary || {}),
      rec.notes || null,
      rec.performedBy,
    ]
  );
  return rec;
}

export async function listItemConversionAudits(
  branchId: string,
  periodId: string
): Promise<ItemConversionAuditRecord[]> {
  const { pg, pool } = await getPool(branchId);
  if (!pg || !pool) {
    return localMonthlyCogsStore.itemConversionAudits
      .filter((r) => r.branchId === branchId && r.periodId === periodId)
      .sort((a, b) => b.performedAt.localeCompare(a.performedAt));
  }
  const res = await pool.query(
    `SELECT * FROM erp_item_conversion_audit
     WHERE branch_id = $1 AND period_id = $2
     ORDER BY performed_at DESC`,
    [branchId, periodId]
  );
  return res.rows.map((r: any) => ({
    id: String(r.id),
    periodId: String(r.period_id),
    itemId: String(r.item_id),
    itemCode: String(r.item_code || ''),
    itemName: String(r.item_name || ''),
    mode: r.mode === 'to_standalone' ? 'to_standalone' : 'to_sub_item',
    fromParentItemId: r.from_parent_item_id ? String(r.from_parent_item_id) : null,
    toParentItemId: r.to_parent_item_id ? String(r.to_parent_item_id) : null,
    mergeStrategy: r.merge_strategy || undefined,
    impactSummary: r.impact_summary_json || {},
    notes: r.notes ? String(r.notes) : undefined,
    performedBy: String(r.performed_by || 'system'),
    performedAt: new Date(r.performed_at).toISOString(),
  }));
}
