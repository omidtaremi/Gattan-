/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { isAdminUser, type AuthUserLike } from '../shared/rbac.ts';
import type {
  ExistingOpeningInfo,
  OpeningFinancialRow,
  OpeningInventoryRow,
} from '../utils/periodOpeningEngine.ts';
import {
  approveAndPostVoucher,
  createOrUpdateJournalVoucher,
  createStandardIranianAccountByCode,
  getPeriodControl,
  getTrialBalance,
  listAccounts,
  listJournalVouchers,
  listSubledgers,
  reversePostedVoucher,
  seedDefaultChartOfAccounts,
} from './accountingRepo.ts';
import {
  ensureAutoSubledger,
  findAccountByCodeOrId,
  getInventoryBalances,
  listInventoryMovements,
  postInventoryMovement,
} from './erpOperationsRepo.ts';
import { getPgPoolAsync } from './pgDb.ts';
import {
  assertPeriodNotLocked,
  loadPeriodsForBranch,
  writePeriodAuditLog,
} from './periodLockGuard.ts';

function roundRial(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n);
}

function classifyAccountCategory(code: string): OpeningFinancialRow['category'] {
  const c = String(code || '').trim();
  if (c.startsWith('1101')) return 'cash';
  if (c.startsWith('1102')) return 'bank';
  if (c.startsWith('1103')) return 'customer';
  if (c.startsWith('2101')) return 'supplier';
  return 'gl_account';
}

/**
 * Computes hybrid GL financial ending balances + PostgreSQL inventory ledger ending balances
 * for `sourcePeriodId`, plus detects any existing opening voucher/inventory opening in `targetPeriodId`.
 */
export async function previewServerPeriodOpening(
  branchId: string,
  sourcePeriodId: string,
  targetPeriodId: string
): Promise<{
  serverFinancialRows: OpeningFinancialRow[];
  serverInventoryRows: OpeningInventoryRow[];
  serverExistingOpening: Partial<ExistingOpeningInfo>;
}> {
  const serverFinancialRows: OpeningFinancialRow[] = [];
  const serverInventoryRows: OpeningInventoryRow[] = [];
  const serverExistingOpening: Partial<ExistingOpeningInfo> = {
    hasFinancialOpening: false,
    hasInventoryOpening: false,
  };

  // 1) GL Trial Balance + Subledger breakdown from sourcePeriodId (Balance Sheet accounts only: asset/liability/equity)
  try {
    const [accounts, subledgers, vouchers, trialBalance] = await Promise.all([
      listAccounts(branchId),
      listSubledgers(branchId),
      listJournalVouchers(branchId, sourcePeriodId),
      getTrialBalance(branchId, sourcePeriodId),
    ]);

    const accById = new Map(accounts.map((a) => [a.id, a]));
    const subById = new Map(subledgers.map((s) => [s.id, s]));
    const postedVouchers = vouchers.filter((v) => v.status === 'posted' || v.status === 'reversed');

    // Compute per-(accountId, subledgerId) ending balances from posted vouchers for precise subledger carry-forward
    const subAgg = new Map<string, { accountId: string; subledgerId: string | null; debit: number; credit: number }>();
    for (const v of postedVouchers) {
      for (const ln of v.lines) {
        const acc = accById.get(ln.accountId);
        if (!acc || !acc.isPostable) continue;
        // Carry forward balance-sheet accounts only (asset, liability, equity — skip income/expense/cogs)
        if (!['asset', 'liability', 'equity'].includes(acc.category)) continue;
        // Skip opening equity contra account itself so we don't duplicate opening equity
        if (acc.code === '3101' || acc.code === '3199') continue;
        const key = `${ln.accountId}::${ln.subledgerId || ''}`;
        const cur = subAgg.get(key) || {
          accountId: ln.accountId,
          subledgerId: ln.subledgerId || null,
          debit: 0,
          credit: 0,
        };
        cur.debit += roundRial(ln.debit);
        cur.credit += roundRial(ln.credit);
        subAgg.set(key, cur);
      }
    }

    if (subAgg.size > 0) {
      for (const entry of subAgg.values()) {
        const net = roundRial(entry.debit - entry.credit);
        if (net === 0) continue;
        const acc = accById.get(entry.accountId);
        if (!acc) continue;
        const sub = entry.subledgerId ? subById.get(entry.subledgerId) : undefined;
        const debit = net > 0 ? net : 0;
        const credit = net < 0 ? Math.abs(net) : 0;
        serverFinancialRows.push({
          rowKey: `gl:${acc.code}:${sub?.code || 'none'}`,
          category: classifyAccountCategory(acc.code),
          entityId: sub?.erpEntityId || acc.id,
          entityCode: sub?.code || acc.code,
          accountCode: acc.code,
          accountTitle: acc.title,
          subledgerCode: sub?.code,
          subledgerName: sub?.title,
          debit,
          credit,
          netBalance: net,
          source: 'gl',
          notes: 'مانده پایانی قطعی از دفترکل و تفصیلی حسابداری دوره مبدأ',
        });
      }
    } else if (trialBalance.rows.length > 0) {
      for (const r of trialBalance.rows) {
        if (!['asset', 'liability', 'equity'].includes(r.category)) continue;
        if (r.code === '3101' || r.code === '3199') continue;
        const net = roundRial(r.endingDebit - r.endingCredit);
        if (net === 0) continue;
        serverFinancialRows.push({
          rowKey: `gl:${r.code}`,
          category: classifyAccountCategory(r.code),
          entityId: r.accountId,
          entityCode: r.code,
          accountCode: r.code,
          accountTitle: r.title,
          debit: r.endingDebit,
          credit: r.endingCredit,
          netBalance: net,
          source: 'gl',
          notes: 'مانده پایانی قطعی از تراز آزمایشی دوره مبدأ',
        });
      }
    }
  } catch {
    // Graceful fallback to operational balances when accounting tables are not populated
  }

  // 2) PostgreSQL Inventory Ledger ending balances for sourcePeriodId
  try {
    const inv = await getInventoryBalances(branchId, sourcePeriodId);
    for (const row of inv.rows) {
      if (row.endingQty <= 0) continue;
      serverInventoryRows.push({
        rowKey: `ledger:${row.itemKind}:${row.itemId}:${row.warehouseId}`,
        entityKind: row.itemKind,
        entityId: row.itemId,
        code: row.itemCode || row.itemId,
        name: row.itemName,
        unit: row.unit || 'عدد',
        warehouseId: row.warehouseId,
        warehouseName: row.warehouseName || row.warehouseId || 'انبار مرکزی',
        quantity: Number(row.endingQty.toFixed(4)),
        unitCost: roundRial(row.weightedAvgUnitCostRial),
        totalValue: roundRial(row.endingValueRial),
        source: 'ledger',
      });
    }
  } catch {
    // Graceful fallback to operational stock counts
  }

  // 3) Check existing opening voucher & opening inventory movements in targetPeriodId
  try {
    const [targetCtrl, targetVouchers] = await Promise.all([
      getPeriodControl(branchId, targetPeriodId),
      listJournalVouchers(branchId, targetPeriodId),
    ]);
    const existingOpeningVoucher =
      targetVouchers.find((v) => v.id === targetCtrl.openingBalanceVoucherId && v.status === 'posted') ||
      targetVouchers.find((v) => v.voucherType === 'opening' && v.status === 'posted');
    if (existingOpeningVoucher) {
      serverExistingOpening.hasFinancialOpening = true;
      serverExistingOpening.financialVoucherId = existingOpeningVoucher.id;
      serverExistingOpening.financialVoucherNo = String(existingOpeningVoucher.voucherNo);
    }
  } catch {
    // Ignore
  }

  try {
    const targetMovements = await listInventoryMovements(branchId, targetPeriodId);
    const existingOpeningMovements = targetMovements.filter(
      (m) => m.movementType === 'opening_balance' && m.status === 'posted'
    );
    if (existingOpeningMovements.length > 0) {
      serverExistingOpening.hasInventoryOpening = true;
      serverExistingOpening.inventoryMovementCount = existingOpeningMovements.length;
    }
  } catch {
    // Ignore
  }

  return {
    serverFinancialRows,
    serverInventoryRows,
    serverExistingOpening,
  };
}

export interface ExecuteServerOpeningPayload {
  sourcePeriodId: string;
  targetPeriodId: string;
  targetStartDate?: string;
  includeFinancialOpening: boolean;
  includeInventoryOpening: boolean;
  financialRows: OpeningFinancialRow[];
  inventoryRows: OpeningInventoryRow[];
  replaceExistingOpening: boolean;
}

/**
 * Admin-only, open-target-period-only server execution of Financial GL Opening Voucher
 * and Inventory Ledger `opening_balance` movements with duplicate protection & Audit Logging.
 */
export async function executeServerPeriodOpening(
  branchId: string,
  payload: ExecuteServerOpeningPayload,
  actor: AuthUserLike,
  ipAddress?: string
): Promise<{
  financialVoucherId?: string;
  financialVoucherNo?: string;
  inventoryMovementCount: number;
  replacedPreviousOpening: boolean;
}> {
  if (!isAdminUser(actor)) {
    throw new Error('اجرای عملیات اول دوره و صدور سند افتتاحیه فقط توسط مدیر ارشد مجاز است.');
  }

  const sourcePeriodId = String(payload.sourcePeriodId || '').trim();
  const targetPeriodId = String(payload.targetPeriodId || '').trim();
  if (!sourcePeriodId || !targetPeriodId || sourcePeriodId === targetPeriodId) {
    throw new Error('دوره مبدأ و دوره مقصد باید معتبر و متفاوت باشند.');
  }

  // Strictly block execution on a locked target period (HTTP 423)
  await assertPeriodNotLocked(branchId, targetPeriodId, {
    action: 'execute_period_opening',
    actor,
    ipAddress,
    source: 'period_opening',
  });

  const periods = await loadPeriodsForBranch(branchId);
  const sourcePeriod = periods.find((p) => p.id === sourcePeriodId);
  const targetPeriod = periods.find((p) => p.id === targetPeriodId);
  const effectiveDate = String(payload.targetStartDate || targetPeriod?.startDate || '1405/01/01').trim();
  const sourceLabel = sourcePeriod?.name || sourcePeriodId;

  // Check duplicate opening entries before writing anything
  const targetVouchers = await listJournalVouchers(branchId, targetPeriodId).catch(() => []);
  const existingOpeningVouchers = targetVouchers.filter(
    (v) => v.voucherType === 'opening' && v.status === 'posted'
  );
  const targetMovements = await listInventoryMovements(branchId, targetPeriodId).catch(() => []);
  const existingOpeningMovements = targetMovements.filter(
    (m) => m.movementType === 'opening_balance' && m.status === 'posted'
  );

  const hasConflict =
    (payload.includeFinancialOpening && existingOpeningVouchers.length > 0) ||
    (payload.includeInventoryOpening && existingOpeningMovements.length > 0);

  if (hasConflict && !payload.replaceExistingOpening) {
    const err: any = new Error(
      'در دوره مقصد قبلاً سند افتتاحیه ثبت شده است. برای جلوگیری از دوباره‌ثبت، تنها در صورت تأیید صریح جایگزینی مجاز به ادامه هستید.'
    );
    err.statusCode = 409;
    err.code = 'OPENING_ALREADY_EXISTS';
    throw err;
  }

  let replacedPreviousOpening = false;

  // Reverse existing opening vouchers if replacement was explicitly confirmed
  if (payload.includeFinancialOpening && payload.replaceExistingOpening && existingOpeningVouchers.length > 0) {
    for (const prevV of existingOpeningVouchers) {
      await reversePostedVoucher(
        branchId,
        targetPeriodId,
        prevV.id,
        `اصلاح و جایگزینی سند افتتاحیه جدید از دوره ${sourceLabel}`,
        undefined,
        actor
      );
    }
    replacedPreviousOpening = true;
  }

  // Void prior opening inventory movements in PG if replacement was explicitly confirmed
  if (payload.includeInventoryOpening && payload.replaceExistingOpening && existingOpeningMovements.length > 0) {
    const pool = await getPgPoolAsync(branchId);
    if (pool) {
      await pool.query(
        `UPDATE erp_inventory_movements
         SET status = 'reversed', reason = COALESCE(reason, '') || ' [جایگزین‌شده با سند افتتاحیه جدید]'
         WHERE branch_id = $1 AND period_id = $2 AND movement_type = 'opening_balance' AND status = 'posted'`,
        [branchId, targetPeriodId]
      );
    }
    replacedPreviousOpening = true;
  }

  let financialVoucherId: string | undefined;
  let financialVoucherNo: string | undefined;

  // 1) Post Balanced Financial Opening GL Voucher (`voucherType: 'opening'`)
  if (payload.includeFinancialOpening && Array.isArray(payload.financialRows) && payload.financialRows.length > 0) {
    let accounts = await listAccounts(branchId);
    if (accounts.length === 0) {
      await seedDefaultChartOfAccounts(branchId, actor);
      accounts = await listAccounts(branchId);
    }

    const resolveOrCreateAccount = async (code: string, fallbackCode: string) => {
      let acc = findAccountByCodeOrId(accounts, undefined, [code, fallbackCode]);
      if (!acc || !acc.isPostable) {
        try {
          await createStandardIranianAccountByCode(branchId, fallbackCode, actor);
          accounts = await listAccounts(branchId);
          acc = findAccountByCodeOrId(accounts, undefined, [fallbackCode]);
        } catch {
          // fallback to first postable account in matching class
        }
      }
      if (!acc || !acc.isPostable) {
        const prefix = fallbackCode.slice(0, 1);
        acc = accounts.find((a) => a.isPostable && a.isActive && a.code.startsWith(prefix))
          || accounts.find((a) => a.isPostable && a.isActive);
      }
      return acc;
    };

    const journalLines: Array<{
      accountId: string;
      subledgerId?: string | null;
      description?: string;
      debit: number;
      credit: number;
      sourceLineId?: string | null;
    }> = [];

    let totalDebit = 0;
    let totalCredit = 0;

    for (let i = 0; i < payload.financialRows.length; i++) {
      const row = payload.financialRows[i];
      // If inventory opening movements will also be posted separately, skip 1104 here to prevent double-counting
      if (payload.includeInventoryOpening && String(row.accountCode || '').startsWith('1104')) {
        continue;
      }
      const debit = roundRial(Number(row.debit || 0));
      const credit = roundRial(Number(row.credit || 0));
      if (debit === 0 && credit === 0) continue;

      const defaultCode =
        row.category === 'cash'
          ? '1101'
          : row.category === 'bank'
          ? '1102'
          : row.category === 'customer'
          ? '1103'
          : row.category === 'supplier'
          ? '2101'
          : '1109';

      const acc = await resolveOrCreateAccount(row.accountCode || defaultCode, defaultCode);
      if (!acc) continue;

      let subledgerId: string | null = null;
      if (row.subledgerName || acc.requiresSubledger) {
        const subType =
          row.category === 'bank'
            ? 'bank'
            : row.category === 'cash'
            ? 'cash'
            : row.category === 'customer'
            ? 'customer'
            : row.category === 'supplier'
            ? 'supplier'
            : 'other';
        try {
          const subId = await ensureAutoSubledger(
            branchId,
            subType as any,
            row.subledgerCode || row.entityCode || `OPN-${i + 1}`,
            row.subledgerName || row.accountTitle,
            actor
          );
          subledgerId = subId || null;
        } catch {
          subledgerId = null;
        }
      }

      totalDebit += debit;
      totalCredit += credit;
      journalLines.push({
        accountId: acc.id,
        subledgerId,
        description: `افتتاحیه از ${sourceLabel} — ${row.subledgerName || row.accountTitle}`,
        debit,
        credit,
        sourceLineId: row.rowKey,
      });
    }

    // Balance the voucher with Opening Equity contra account (3101) so totalDebit === totalCredit strictly
    const diff = roundRial(totalDebit - totalCredit);
    if (journalLines.length > 0 && diff !== 0) {
      const equityAcc = await resolveOrCreateAccount('3101', '3101');
      if (!equityAcc) {
        throw new Error('حساب تراز افتتاحیه / سرمایه (۳۱۰۱) در کدینگ حسابداری یافت نشد.');
      }
      journalLines.push({
        accountId: equityAcc.id,
        subledgerId: null,
        description: `تراز افتتاحیه انتقالی از دوره ${sourceLabel} (${sourcePeriodId})`,
        debit: diff < 0 ? Math.abs(diff) : 0,
        credit: diff > 0 ? diff : 0,
        sourceLineId: 'opening_equity_contra',
      });
    }

    if (journalLines.length >= 2) {
      const runStamp = Date.now();
      const created = await createOrUpdateJournalVoucher(
        branchId,
        targetPeriodId,
        {
          voucherDate: effectiveDate,
          effectiveDate,
          voucherType: 'opening',
          description: `سند افتتاحیه مالی انتقالی از دوره ${sourceLabel} (${sourcePeriodId})`,
          referenceNo: sourcePeriodId,
          sourceSystem: 'erp',
          sourceType: 'period_opening',
          sourceDocumentId: sourcePeriodId,
          sourceKey: `period-opening:${targetPeriodId}:${sourcePeriodId}:${runStamp}`,
          lines: journalLines,
        },
        actor
      );
      const posted = await approveAndPostVoucher(
        branchId,
        targetPeriodId,
        created.voucher.id,
        actor,
        { allowSameUserSystemPost: true }
      );
      financialVoucherId = posted.id;
      financialVoucherNo = String(posted.voucherNo);

      // Update acc_period_controls with opening_balance_voucher_id & verified flag
      const pool = await getPgPoolAsync(branchId);
      if (pool) {
        await getPeriodControl(branchId, targetPeriodId);
        await pool.query(
          `UPDATE acc_period_controls
           SET opening_balance_voucher_id = $1, opening_balance_verified = TRUE, updated_at = NOW()
           WHERE branch_id = $2 AND period_id = $3`,
          [posted.id, branchId, targetPeriodId]
        );
      }
    }
  }

  // 2) Post Inventory Opening Movements (`movementType: 'opening_balance'`)
  let inventoryMovementCount = 0;
  if (payload.includeInventoryOpening && Array.isArray(payload.inventoryRows) && payload.inventoryRows.length > 0) {
    const runStamp = Date.now();
    for (let i = 0; i < payload.inventoryRows.length; i++) {
      const invRow = payload.inventoryRows[i];
      if (!invRow || Number(invRow.quantity || 0) <= 0) continue;
      await postInventoryMovement(
        branchId,
        targetPeriodId,
        {
          movementType: 'opening_balance',
          itemKind: invRow.entityKind,
          itemId: invRow.entityId,
          itemCode: invRow.code,
          itemName: invRow.name,
          warehouseId: invRow.warehouseId || invRow.warehouseName || 'wh-main',
          warehouseName: invRow.warehouseName || 'انبار مرکزی',
          qty: Number(invRow.quantity),
          unit: invRow.unit || 'عدد',
          unitCostRial: roundRial(invRow.unitCost),
          effectiveDate,
          sourceType: 'period_opening',
          sourceId: sourcePeriodId,
          sourceKey: `period-opening-inv:${targetPeriodId}:${sourcePeriodId}:${invRow.rowKey}:${runStamp}`,
          reason: `سند افتتاحیه انبار از دوره ${sourceLabel} (${sourcePeriodId})`,
          postToGl: true,
        },
        actor
      );
      inventoryMovementCount += 1;
    }
  }

  await writePeriodAuditLog({
    branchId,
    periodId: targetPeriodId,
    action: 'period_opening_executed',
    actor,
    ipAddress,
    collectionKey: 'periods',
    details: {
      sourcePeriodId,
      sourcePeriodName: sourceLabel,
      targetPeriodId,
      financialVoucherId: financialVoucherId || null,
      financialVoucherNo: financialVoucherNo || null,
      inventoryMovementCount,
      replacedPreviousOpening,
    },
  });

  return {
    financialVoucherId,
    financialVoucherNo,
    inventoryMovementCount,
    replacedPreviousOpening,
  };
}
