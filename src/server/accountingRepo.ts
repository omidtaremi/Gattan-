/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Enterprise Double-Entry Accounting Core & Real Expense Ledger Repository.
 * Supports both Branch-Isolated PostgreSQL (`acc_*` tables) and Local Preview Fallback.
 *
 * SECURITY & FINANCIAL INVARIANTS:
 * - Every SQL query uses strict positional parameters ($1, $2, ...).
 * - Posted vouchers are immutable (no physical DELETE; corrections only via balanced reversal).
 * - Strict integer Rial balance check before submission/posting.
 * - Maker/Checker separation enforced server-side when strictMakerChecker is enabled.
 * - Locked periods/months reject posting unless explicit admin adjustment override.
 * - Unique source_key enforces idempotency and prevents double-counting across sources.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { getPgPoolAsync, isPostgresModeActive } from './pgDb.ts';
import { runTrackedBranchMigrations } from './migrationRunner.ts';
import { isAdminUser, type AuthUserLike } from '../shared/rbac.ts';
import {
  DEFAULT_IRANIAN_COA_SEED,
  DEFAULT_PHASE0_MAPPING_SEED,
  buildStableSourceKey,
  computeExpenseLineNet,
  extractJalaliMonth,
  normalizeAccountingJalaliDate,
  roundRial,
  validateJournalLinesBalance,
  type AccAccount,
  type AccAuditLogEntry,
  type AccAuthoritativeSource,
  type AccDataMappingMatrixRow,
  type AccDocumentFamily,
  type AccDuplicateCandidate,
  type AccExpenseLine,
  type AccExpensePaymentLink,
  type AccExpensePaymentMode,
  type AccExpenseStatus,
  type AccExpenseVoucher,
  type AccExternalAccountMapping,
  type AccHistoryTransferMode,
  type AccJournalLine,
  type AccJournalVoucher,
  type AccPeriodControl,
  type AccSourceOwnershipRule,
  type AccSourceSystem,
  type AccSubledger,
  type AccSubledgerType,
  type AccTransferMode,
  type AccVoucherStatus,
  type AccVoucherType,
  type AccountCategory,
  type AccountLevel,
  type AccountNature,
} from '../shared/accounting.ts';

const initializedBranchSchemas = new Set<string>();

interface LocalAccountingStore {
  accounts: AccAccount[];
  subledgers: AccSubledger[];
  externalMappings: AccExternalAccountMapping[];
  dataMappingMatrix: AccDataMappingMatrixRow[];
  sourceOwnership: AccSourceOwnershipRule[];
  periodControls: AccPeriodControl[];
  sequences: Map<string, number>;
  vouchers: AccJournalVoucher[];
  expenses: AccExpenseVoucher[];
  auditLogs: AccAuditLogEntry[];
  auditSeq: number;
}

const localStore: LocalAccountingStore = {
  accounts: [],
  subledgers: [],
  externalMappings: [],
  dataMappingMatrix: [],
  sourceOwnership: [],
  periodControls: [],
  sequences: new Map<string, number>(),
  vouchers: [],
  expenses: [],
  auditLogs: [],
  auditSeq: 1,
};

export interface LocalAccountingSnapshot {
  vouchers: AccJournalVoucher[];
  sequences: Array<[string, number]>;
  periodControls: AccPeriodControl[];
  auditLogs: AccAuditLogEntry[];
  auditSeq: number;
}

export function snapshotLocalAccountingState(): LocalAccountingSnapshot {
  return {
    vouchers: structuredClone(localStore.vouchers),
    sequences: Array.from(localStore.sequences.entries()),
    periodControls: structuredClone(localStore.periodControls),
    auditLogs: structuredClone(localStore.auditLogs),
    auditSeq: localStore.auditSeq,
  };
}

export function restoreLocalAccountingState(snap: LocalAccountingSnapshot): void {
  localStore.vouchers = structuredClone(snap.vouchers);
  localStore.sequences = new Map(snap.sequences);
  localStore.periodControls = structuredClone(snap.periodControls);
  localStore.auditLogs = structuredClone(snap.auditLogs);
  localStore.auditSeq = snap.auditSeq;
}

const ALL_DOCUMENT_FAMILIES: AccDocumentFamily[] = [
  'sales',
  'purchases',
  'expenses',
  'treasury_receipts',
  'treasury_payments',
  'inventory_production',
  'payroll',
  'fixed_assets',
];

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

function actorFullName(actor: AuthUserLike | null | undefined): string | null {
  const n = clampStr(actor?.fullName || actor?.name || '', 160);
  return n || null;
}

async function getBranchAccountingPool(branchId: string): Promise<{ pg: boolean; pool: Pool | null }> {
  if (!isPostgresModeActive()) {
    return { pg: false, pool: null };
  }
  const pool = await getPgPoolAsync(branchId);
  if (!pool) return { pg: false, pool: null };
  if (!initializedBranchSchemas.has(branchId)) {
    await runTrackedBranchMigrations(pool, branchId);
    initializedBranchSchemas.add(branchId);
  }
  return { pg: true, pool };
}

export async function logAccountingAudit(params: {
  branchId: string;
  periodId?: string | null;
  entityType: string;
  entityId?: string | null;
  action: string;
  actor: AuthUserLike;
  details?: Record<string, unknown> | null;
}): Promise<void> {
  const { pg, pool } = await getBranchAccountingPool(params.branchId);
  const nowIso = new Date().toISOString();
  if (!pg || !pool) {
    localStore.auditLogs.unshift({
      id: localStore.auditSeq++,
      branchId: params.branchId,
      periodId: params.periodId ?? null,
      entityType: params.entityType,
      entityId: params.entityId ?? null,
      action: params.action,
      actorUsername: actorName(params.actor),
      actorFullName: actorFullName(params.actor),
      details: params.details ?? null,
      createdAt: nowIso,
    });
    if (localStore.auditLogs.length > 2000) localStore.auditLogs.length = 2000;
    return;
  }
  await pool.query(
    `INSERT INTO acc_audit_logs
      (branch_id, period_id, entity_type, entity_id, action, actor_username, actor_full_name, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      params.branchId,
      params.periodId ?? null,
      clampStr(params.entityType, 80),
      params.entityId ? clampStr(params.entityId, 120) : null,
      clampStr(params.action, 80),
      actorName(params.actor),
      actorFullName(params.actor),
      JSON.stringify(params.details ?? null),
    ]
  );
}

export async function listAccountingAuditLogs(
  branchId: string,
  periodId?: string,
  limit = 120
): Promise<AccAuditLogEntry[]> {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    return localStore.auditLogs
      .filter((l) => l.branchId === branchId && (!periodId || !l.periodId || l.periodId === periodId))
      .slice(0, safeLimit);
  }
  const { rows } = periodId
    ? await pool.query(
        `SELECT * FROM acc_audit_logs
         WHERE branch_id = $1 AND (period_id IS NULL OR period_id = $2)
         ORDER BY id DESC LIMIT $3`,
        [branchId, periodId, safeLimit]
      )
    : await pool.query(
        `SELECT * FROM acc_audit_logs WHERE branch_id = $1 ORDER BY id DESC LIMIT $2`,
        [branchId, safeLimit]
      );
  return rows.map((r) => ({
    id: Number(r.id),
    branchId: String(r.branch_id),
    periodId: r.period_id ? String(r.period_id) : null,
    entityType: String(r.entity_type),
    entityId: r.entity_id ? String(r.entity_id) : null,
    action: String(r.action),
    actorUsername: String(r.actor_username),
    actorFullName: r.actor_full_name ? String(r.actor_full_name) : null,
    details: (r.details as Record<string, unknown> | null) ?? null,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

// ============================================================================
// 1. Chart of Accounts (کدینگ حساب‌ها)
// ============================================================================

function mapAccountRow(r: any): AccAccount {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    code: String(r.code),
    title: String(r.title),
    level: Number(r.level) as AccountLevel,
    parentId: r.parent_id ? String(r.parent_id) : null,
    category: String(r.category) as AccountCategory,
    nature: String(r.nature) as AccountNature,
    isPostable: Boolean(r.is_postable),
    requiresSubledger: Boolean(r.requires_subledger),
    allowedSubledgerTypes: Array.isArray(r.allowed_subledger_types) ? r.allowed_subledger_types : [],
    requiresCostCenter: Boolean(r.requires_cost_center),
    isSystem: Boolean(r.is_system),
    isActive: Boolean(r.is_active),
    description: r.description ? String(r.description) : null,
    createdBy: r.created_by ? String(r.created_by) : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function listAccounts(branchId: string): Promise<AccAccount[]> {
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    return localStore.accounts
      .filter((a) => a.branchId === branchId)
      .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
  }
  const { rows } = await pool.query(
    `SELECT * FROM acc_accounts WHERE branch_id = $1 ORDER BY code ASC`,
    [branchId]
  );
  return rows.map(mapAccountRow);
}

export async function seedDefaultChartOfAccounts(
  branchId: string,
  actor: AuthUserLike
): Promise<{ inserted: number; total: number }> {
  const existing = await listAccounts(branchId);
  const byCode = new Map<string, AccAccount>(existing.map((a) => [a.code, a]));
  let inserted = 0;

  for (const item of DEFAULT_IRANIAN_COA_SEED) {
    if (byCode.has(item.code)) continue;
    const parent = item.parentCode ? byCode.get(item.parentCode) ?? null : null;
    const created = await upsertAccount(
      branchId,
      {
        code: item.code,
        title: item.title,
        level: item.level,
        parentId: parent ? parent.id : null,
        category: item.category,
        nature: item.nature,
        isPostable: item.isPostable,
        requiresSubledger: Boolean(item.requiresSubledger),
        allowedSubledgerTypes: item.allowedSubledgerTypes || [],
        requiresCostCenter: Boolean(item.requiresCostCenter),
        isSystem: true,
        isActive: true,
      },
      actor,
      true
    );
    byCode.set(created.code, created);
    inserted += 1;
  }

  if (inserted > 0) {
    await logAccountingAudit({
      branchId,
      entityType: 'coa',
      action: 'seed_default_coa',
      actor,
      details: { inserted, total: byCode.size },
    });
  }
  return { inserted, total: byCode.size };
}

export async function createStandardIranianAccountByCode(
  branchId: string,
  code: string,
  actor: AuthUserLike,
  options?: { includeParents?: boolean }
): Promise<{ created: AccAccount[]; target: AccAccount }> {
  const cleanCode = clampStr(code, 40);
  const seedByCode = new Map(DEFAULT_IRANIAN_COA_SEED.map((s) => [s.code, s]));
  const targetSeed = seedByCode.get(cleanCode);
  if (!targetSeed) {
    throw new Error(`کد «${cleanCode}» در فهرست کدینگ استاندارد ایران یافت نشد.`);
  }

  const existing = await listAccounts(branchId);
  const byCode = new Map<string, AccAccount>(existing.map((a) => [a.code, a]));

  // Build ancestor chain top-down
  const chain: typeof DEFAULT_IRANIAN_COA_SEED = [];
  let cur: (typeof DEFAULT_IRANIAN_COA_SEED)[number] | undefined = targetSeed;
  while (cur) {
    chain.unshift(cur);
    cur = cur.parentCode ? seedByCode.get(cur.parentCode) : undefined;
  }

  const created: AccAccount[] = [];
  for (const item of chain) {
    if (byCode.has(item.code)) continue;
    if (item.code !== targetSeed.code && options?.includeParents === false) {
      throw new Error(
        `ابتدا باید حساب والد «${item.code} - ${item.title}» را ایجاد کنید یا گزینه ایجاد خودکار والد را فعال بگذارید.`
      );
    }
    const parent = item.parentCode ? byCode.get(item.parentCode) ?? null : null;
    const acc = await upsertAccount(
      branchId,
      {
        code: item.code,
        title: item.title,
        level: item.level,
        parentId: parent ? parent.id : null,
        category: item.category,
        nature: item.nature,
        isPostable: item.isPostable,
        requiresSubledger: Boolean(item.requiresSubledger),
        allowedSubledgerTypes: item.allowedSubledgerTypes || [],
        requiresCostCenter: Boolean(item.requiresCostCenter),
        isSystem: true,
        isActive: true,
      },
      actor,
      false
    );
    byCode.set(acc.code, acc);
    created.push(acc);
  }

  return { created, target: byCode.get(targetSeed.code)! };
}

export async function deleteAccounts(
  branchId: string,
  payload: { ids?: string[]; deleteAll?: boolean },
  actor: AuthUserLike
): Promise<{ deletedCount: number; skipped: Array<{ id: string; code: string; title: string; reason: string }> }> {
  const all = await listAccounts(branchId);
  const targetIds = payload.deleteAll
    ? new Set(all.map((a) => a.id))
    : new Set((payload.ids || []).map((x) => clampStr(x, 120)).filter(Boolean));
  if (targetIds.size === 0) {
    throw new Error('هیچ حسابی برای حذف انتخاب نشده است.');
  }

  const targets = all.filter((a) => targetIds.has(a.id));
  if (targets.length === 0) {
    return { deletedCount: 0, skipped: [] };
  }

  // Find accounts referenced in journal lines (any period/status)
  const { pg, pool } = await getBranchAccountingPool(branchId);
  const referencedIds = new Set<string>();
  if (!pg || !pool) {
    for (const v of localStore.vouchers.filter((x) => x.branchId === branchId)) {
      for (const ln of v.lines) referencedIds.add(ln.accountId);
    }
  } else {
    const { rows } = await pool.query(
      `SELECT DISTINCT jl.account_id
       FROM acc_journal_lines jl
       INNER JOIN acc_journal_vouchers jv ON jv.id = jl.voucher_id
       WHERE jv.branch_id = $1 AND jl.account_id = ANY($2::text[])`,
      [branchId, Array.from(targetIds)]
    );
    for (const r of rows) referencedIds.add(String(r.account_id));
  }

  const skipped: Array<{ id: string; code: string; title: string; reason: string }> = [];
  const removableSet = new Set<string>();
  for (const acc of targets) {
    if (referencedIds.has(acc.id)) {
      skipped.push({
        id: acc.id,
        code: acc.code,
        title: acc.title,
        reason: 'این حساب در اسناد حسابداری گردش دارد و قابل حذف نیست.',
      });
    } else {
      removableSet.add(acc.id);
    }
  }

  // Iteratively exclude parents whose children will remain in the CoA
  let changed = true;
  while (changed) {
    changed = false;
    for (const acc of all) {
      if (removableSet.has(acc.id)) continue;
      if (acc.parentId && removableSet.has(acc.parentId)) {
        const parent = all.find((p) => p.id === acc.parentId);
        removableSet.delete(acc.parentId);
        if (parent) {
          skipped.push({
            id: parent.id,
            code: parent.code,
            title: parent.title,
            reason: 'این حساب دارای زیرمجموعه فعال/استفاده‌شده است و تا زمان وجود فرزند قابل حذف نیست.',
          });
        }
        changed = true;
      }
    }
  }

  // Delete in leaf-first order (level 4 -> 3 -> 2 -> 1)
  const toDelete = targets
    .filter((a) => removableSet.has(a.id))
    .sort((a, b) => b.level - a.level);

  if (toDelete.length > 0) {
    const delIds = toDelete.map((a) => a.id);
    if (!pg || !pool) {
      localStore.accounts = localStore.accounts.filter(
        (a) => !(a.branchId === branchId && removableSet.has(a.id))
      );
    } else {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const id of delIds) {
          await client.query(`DELETE FROM acc_accounts WHERE branch_id = $1 AND id = $2`, [branchId, id]);
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    await logAccountingAudit({
      branchId,
      entityType: 'coa',
      action: payload.deleteAll ? 'bulk_delete_all_accounts' : 'delete_accounts',
      actor,
      details: {
        deletedCount: toDelete.length,
        deletedCodes: toDelete.slice(0, 30).map((a) => a.code),
        skippedCount: skipped.length,
      },
    });
  }

  return { deletedCount: toDelete.length, skipped };
}

export async function upsertAccount(
  branchId: string,
  payload: {
    id?: string;
    code: string;
    title: string;
    level: AccountLevel;
    parentId?: string | null;
    category: AccountCategory;
    nature: AccountNature;
    isPostable: boolean;
    requiresSubledger?: boolean;
    allowedSubledgerTypes?: AccSubledgerType[];
    requiresCostCenter?: boolean;
    isSystem?: boolean;
    isActive?: boolean;
    description?: string | null;
  },
  actor: AuthUserLike,
  skipAudit = false
): Promise<AccAccount> {
  const code = clampStr(payload.code, 40);
  const title = clampStr(payload.title, 200);
  if (!code || !title) {
    throw new Error('کد و عنوان حساب الزامی است.');
  }
  const level = Number(payload.level) as AccountLevel;
  if (![1, 2, 3, 4].includes(level)) {
    throw new Error('سطح حساب باید بین ۱ (گروه) تا ۴ (تفصیلی سطح حساب) باشد.');
  }
  const all = await listAccounts(branchId);
  const dup = all.find((a) => a.code === code && a.id !== payload.id);
  if (dup) {
    throw new Error(`کد حساب «${code}» قبلاً در این شعبه ثبت شده است.`);
  }
  if (payload.parentId) {
    const parent = all.find((a) => a.id === payload.parentId);
    if (!parent) throw new Error('حساب والد انتخاب‌شده یافت نشد.');
    if (parent.level >= level) {
      throw new Error('سطح حساب والد باید پایین‌تر از سطح حساب فرزند باشد.');
    }
  } else if (level > 1) {
    throw new Error('برای حساب‌های کل، معین و تفصیلی انتخاب حساب والد الزامی است.');
  }

  const nowIso = new Date().toISOString();
  const id = payload.id || genId('acc');
  const { pg, pool } = await getBranchAccountingPool(branchId);

  const nextAcc: AccAccount = {
    id,
    branchId,
    code,
    title,
    level,
    parentId: payload.parentId ?? null,
    category: payload.category,
    nature: payload.nature,
    isPostable: Boolean(payload.isPostable),
    requiresSubledger: Boolean(payload.requiresSubledger),
    allowedSubledgerTypes: Array.isArray(payload.allowedSubledgerTypes)
      ? payload.allowedSubledgerTypes
      : [],
    requiresCostCenter: Boolean(payload.requiresCostCenter),
    isSystem: Boolean(payload.isSystem),
    isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : true,
    description: payload.description ? clampStr(payload.description, 400) : null,
    createdBy: actorName(actor),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (!pg || !pool) {
    const idx = localStore.accounts.findIndex((a) => a.id === id && a.branchId === branchId);
    if (idx >= 0) {
      nextAcc.createdAt = localStore.accounts[idx].createdAt;
      nextAcc.createdBy = localStore.accounts[idx].createdBy;
      localStore.accounts[idx] = nextAcc;
    } else {
      localStore.accounts.push(nextAcc);
    }
    if (!skipAudit) {
      await logAccountingAudit({
        branchId,
        entityType: 'account',
        entityId: id,
        action: idx >= 0 ? 'update_account' : 'create_account',
        actor,
        details: { code, title, level, category: payload.category, isActive: nextAcc.isActive },
      });
    }
    return nextAcc;
  }

  const { rows } = await pool.query(
    `INSERT INTO acc_accounts (
       id, branch_id, code, title, level, parent_id, category, nature,
       is_postable, requires_subledger, allowed_subledger_types, requires_cost_center,
       is_system, is_active, description, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16)
     ON CONFLICT (id) DO UPDATE SET
       code = EXCLUDED.code,
       title = EXCLUDED.title,
       level = EXCLUDED.level,
       parent_id = EXCLUDED.parent_id,
       category = EXCLUDED.category,
       nature = EXCLUDED.nature,
       is_postable = EXCLUDED.is_postable,
       requires_subledger = EXCLUDED.requires_subledger,
       allowed_subledger_types = EXCLUDED.allowed_subledger_types,
       requires_cost_center = EXCLUDED.requires_cost_center,
       is_active = EXCLUDED.is_active,
       description = EXCLUDED.description,
       updated_at = NOW()
     RETURNING *`,
    [
      nextAcc.id,
      branchId,
      nextAcc.code,
      nextAcc.title,
      nextAcc.level,
      nextAcc.parentId,
      nextAcc.category,
      nextAcc.nature,
      nextAcc.isPostable,
      nextAcc.requiresSubledger,
      JSON.stringify(nextAcc.allowedSubledgerTypes),
      nextAcc.requiresCostCenter,
      nextAcc.isSystem,
      nextAcc.isActive,
      nextAcc.description,
      nextAcc.createdBy,
    ]
  );

  if (!skipAudit) {
    await logAccountingAudit({
      branchId,
      entityType: 'account',
      entityId: nextAcc.id,
      action: payload.id ? 'update_account' : 'create_account',
      actor,
      details: { code, title, level, category: payload.category, isActive: nextAcc.isActive },
    });
  }
  return mapAccountRow(rows[0]);
}

// ============================================================================
// 2. Subledgers (تفصیلی‌های اشخاص، بانک، صندوق، مرکز هزینه و...)
// ============================================================================

function mapSubledgerRow(r: any): AccSubledger {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    code: String(r.code),
    title: String(r.title),
    subledgerType: String(r.subledger_type) as AccSubledgerType,
    erpEntityType: r.erp_entity_type ? String(r.erp_entity_type) : null,
    erpEntityId: r.erp_entity_id ? String(r.erp_entity_id) : null,
    externalSource: r.external_source ? (String(r.external_source) as 'saman' | 'sepidar') : null,
    externalRefId: r.external_ref_id ? String(r.external_ref_id) : null,
    isActive: Boolean(r.is_active),
    notes: r.notes ? String(r.notes) : null,
    createdBy: r.created_by ? String(r.created_by) : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function listSubledgers(
  branchId: string,
  subledgerType?: AccSubledgerType
): Promise<AccSubledger[]> {
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    return localStore.subledgers
      .filter((s) => s.branchId === branchId && (!subledgerType || s.subledgerType === subledgerType))
      .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
  }
  const { rows } = subledgerType
    ? await pool.query(
        `SELECT * FROM acc_subledgers WHERE branch_id = $1 AND subledger_type = $2 ORDER BY code ASC`,
        [branchId, subledgerType]
      )
    : await pool.query(
        `SELECT * FROM acc_subledgers WHERE branch_id = $1 ORDER BY subledger_type ASC, code ASC`,
        [branchId]
      );
  return rows.map(mapSubledgerRow);
}

export async function upsertSubledger(
  branchId: string,
  payload: {
    id?: string;
    code: string;
    title: string;
    subledgerType: AccSubledgerType;
    erpEntityType?: string | null;
    erpEntityId?: string | null;
    externalSource?: 'saman' | 'sepidar' | null;
    externalRefId?: string | null;
    isActive?: boolean;
    notes?: string | null;
  },
  actor: AuthUserLike,
  skipAudit = false
): Promise<AccSubledger> {
  const code = clampStr(payload.code, 60);
  const title = clampStr(payload.title, 200);
  if (!code || !title) throw new Error('کد و عنوان تفصیلی الزامی است.');

  const all = await listSubledgers(branchId);
  const dup = all.find((s) => s.code === code && s.id !== payload.id);
  if (dup) throw new Error(`کد تفصیلی «${code}» قبلاً در این شعبه ثبت شده است.`);

  const nowIso = new Date().toISOString();
  const id = payload.id || genId('sub');
  const nextSub: AccSubledger = {
    id,
    branchId,
    code,
    title,
    subledgerType: payload.subledgerType,
    erpEntityType: payload.erpEntityType ? clampStr(payload.erpEntityType, 40) : null,
    erpEntityId: payload.erpEntityId ? clampStr(payload.erpEntityId, 120) : null,
    externalSource: payload.externalSource ?? null,
    externalRefId: payload.externalRefId ? clampStr(payload.externalRefId, 120) : null,
    isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : true,
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    createdBy: actorName(actor),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const idx = localStore.subledgers.findIndex((s) => s.id === id && s.branchId === branchId);
    if (idx >= 0) {
      nextSub.createdAt = localStore.subledgers[idx].createdAt;
      localStore.subledgers[idx] = nextSub;
    } else {
      localStore.subledgers.push(nextSub);
    }
    if (!skipAudit) {
      await logAccountingAudit({
        branchId,
        entityType: 'subledger',
        entityId: id,
        action: idx >= 0 ? 'update_subledger' : 'create_subledger',
        actor,
        details: { code, title, subledgerType: nextSub.subledgerType, erpEntityId: nextSub.erpEntityId },
      });
    }
    return nextSub;
  }

  const { rows } = await pool.query(
    `INSERT INTO acc_subledgers (
       id, branch_id, code, title, subledger_type, erp_entity_type, erp_entity_id,
       external_source, external_ref_id, is_active, notes, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (id) DO UPDATE SET
       code = EXCLUDED.code,
       title = EXCLUDED.title,
       subledger_type = EXCLUDED.subledger_type,
       erp_entity_type = EXCLUDED.erp_entity_type,
       erp_entity_id = EXCLUDED.erp_entity_id,
       external_source = EXCLUDED.external_source,
       external_ref_id = EXCLUDED.external_ref_id,
       is_active = EXCLUDED.is_active,
       notes = EXCLUDED.notes,
       updated_at = NOW()
     RETURNING *`,
    [
      nextSub.id,
      branchId,
      nextSub.code,
      nextSub.title,
      nextSub.subledgerType,
      nextSub.erpEntityType,
      nextSub.erpEntityId,
      nextSub.externalSource,
      nextSub.externalRefId,
      nextSub.isActive,
      nextSub.notes,
      nextSub.createdBy,
    ]
  );

  if (!skipAudit) {
    await logAccountingAudit({
      branchId,
      entityType: 'subledger',
      entityId: nextSub.id,
      action: payload.id ? 'update_subledger' : 'create_subledger',
      actor,
      details: { code, title, subledgerType: nextSub.subledgerType, erpEntityId: nextSub.erpEntityId },
    });
  }
  return mapSubledgerRow(rows[0]);
}

export async function deleteSubledgers(
  branchId: string,
  payload: { ids?: string[]; deleteAll?: boolean },
  actor: AuthUserLike
): Promise<{ deletedCount: number; skipped: Array<{ id: string; code: string; title: string; reason: string }> }> {
  const all = await listSubledgers(branchId);
  const targetIds = payload.deleteAll
    ? new Set(all.map((s) => s.id))
    : new Set((payload.ids || []).map((x) => clampStr(x, 120)).filter(Boolean));
  if (targetIds.size === 0) {
    throw new Error('هیچ تفصیلی برای حذف انتخاب نشده است.');
  }

  const targets = all.filter((s) => targetIds.has(s.id));
  if (targets.length === 0) return { deletedCount: 0, skipped: [] };

  const { pg, pool } = await getBranchAccountingPool(branchId);
  const referencedIds = new Set<string>();
  if (!pg || !pool) {
    for (const v of localStore.vouchers.filter((x) => x.branchId === branchId)) {
      for (const ln of v.lines) {
        if (ln.subledgerId) referencedIds.add(ln.subledgerId);
      }
    }
  } else {
    const { rows } = await pool.query(
      `SELECT DISTINCT jl.subledger_id
       FROM acc_journal_lines jl
       INNER JOIN acc_journal_vouchers jv ON jv.id = jl.voucher_id
       WHERE jv.branch_id = $1 AND jl.subledger_id = ANY($2::text[])`,
      [branchId, Array.from(targetIds)]
    );
    for (const r of rows) {
      if (r.subledger_id) referencedIds.add(String(r.subledger_id));
    }
  }

  const skipped: Array<{ id: string; code: string; title: string; reason: string }> = [];
  const removable: AccSubledger[] = [];
  for (const s of targets) {
    if (referencedIds.has(s.id)) {
      skipped.push({
        id: s.id,
        code: s.code,
        title: s.title,
        reason: 'این تفصیلی در اسناد حسابداری گردش دارد و قابل حذف نیست.',
      });
    } else {
      removable.push(s);
    }
  }

  if (removable.length > 0) {
    const remSet = new Set(removable.map((s) => s.id));
    if (!pg || !pool) {
      localStore.subledgers = localStore.subledgers.filter(
        (s) => !(s.branchId === branchId && remSet.has(s.id))
      );
    } else {
      await pool.query(`DELETE FROM acc_subledgers WHERE branch_id = $1 AND id = ANY($2::text[])`, [
        branchId,
        Array.from(remSet),
      ]);
    }
    await logAccountingAudit({
      branchId,
      entityType: 'subledger',
      action: payload.deleteAll ? 'bulk_delete_all_subledgers' : 'delete_subledgers',
      actor,
      details: {
        deletedCount: removable.length,
        deletedCodes: removable.slice(0, 30).map((s) => s.code),
        skippedCount: skipped.length,
      },
    });
  }

  return { deletedCount: removable.length, skipped };
}

export async function syncErpEntitiesToSubledgers(
  branchId: string,
  entities: Array<{
    erpEntityType: 'customer' | 'supplier' | 'bank' | 'cash' | 'pos' | 'warehouse';
    erpEntityId: string;
    suggestedCode: string;
    title: string;
  }>,
  actor: AuthUserLike
): Promise<{ created: number; skipped: number }> {
  const existing = await listSubledgers(branchId);
  const byErpKey = new Set(
    existing
      .filter((s) => s.erpEntityType && s.erpEntityId)
      .map((s) => `${s.erpEntityType}::${s.erpEntityId}`)
  );
  const usedCodes = new Set(existing.map((s) => s.code));
  let created = 0;
  let skipped = 0;

  for (const ent of entities) {
    const erpKey = `${ent.erpEntityType}::${ent.erpEntityId}`;
    if (byErpKey.has(erpKey)) {
      skipped += 1;
      continue;
    }
    let code = clampStr(ent.suggestedCode, 50);
    if (!code || usedCodes.has(code)) {
      let seq = 1;
      const prefix = ent.erpEntityType.slice(0, 3).toUpperCase();
      while (usedCodes.has(`${prefix}-${seq}`)) seq += 1;
      code = `${prefix}-${seq}`;
    }
    await upsertSubledger(
      branchId,
      {
        code,
        title: clampStr(ent.title, 200),
        subledgerType: ent.erpEntityType,
        erpEntityType: ent.erpEntityType,
        erpEntityId: ent.erpEntityId,
        isActive: true,
      },
      actor,
      true
    );
    byErpKey.add(erpKey);
    usedCodes.add(code);
    created += 1;
  }

  if (created > 0) {
    await logAccountingAudit({
      branchId,
      entityType: 'subledger',
      action: 'sync_erp_entities',
      actor,
      details: { created, skipped },
    });
  }
  return { created, skipped };
}

// ============================================================================
// 3. External Account Mappings (Saman / Sepidar -> ERP CoA)
// ============================================================================

function mapExternalMappingRow(r: any): AccExternalAccountMapping {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    sourceSystem: String(r.source_system) as 'saman' | 'sepidar',
    externalGroupCode: r.external_group_code ? String(r.external_group_code) : null,
    externalKolCode: r.external_kol_code ? String(r.external_kol_code) : null,
    externalMoinCode: r.external_moin_code ? String(r.external_moin_code) : null,
    externalTafsiliCode: r.external_tafsili_code ? String(r.external_tafsili_code) : null,
    externalTitle: String(r.external_title),
    erpAccountId: r.erp_account_id ? String(r.erp_account_id) : null,
    erpSubledgerId: r.erp_subledger_id ? String(r.erp_subledger_id) : null,
    mappingStatus: String(r.mapping_status) as 'pending_review' | 'approved' | 'disabled',
    version: Number(r.version) || 1,
    approvedBy: r.approved_by ? String(r.approved_by) : null,
    approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
    history: Array.isArray(r.history) ? r.history : [],
    notes: r.notes ? String(r.notes) : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function listExternalAccountMappings(
  branchId: string,
  sourceSystem?: 'saman' | 'sepidar'
): Promise<AccExternalAccountMapping[]> {
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    return localStore.externalMappings.filter(
      (m) => m.branchId === branchId && (!sourceSystem || m.sourceSystem === sourceSystem)
    );
  }
  const { rows } = sourceSystem
    ? await pool.query(
        `SELECT * FROM acc_external_account_mappings WHERE branch_id = $1 AND source_system = $2 ORDER BY updated_at DESC`,
        [branchId, sourceSystem]
      )
    : await pool.query(
        `SELECT * FROM acc_external_account_mappings WHERE branch_id = $1 ORDER BY source_system, updated_at DESC`,
        [branchId]
      );
  return rows.map(mapExternalMappingRow);
}

export async function upsertExternalAccountMapping(
  branchId: string,
  payload: {
    id?: string;
    sourceSystem: 'saman' | 'sepidar';
    externalGroupCode?: string | null;
    externalKolCode?: string | null;
    externalMoinCode?: string | null;
    externalTafsiliCode?: string | null;
    externalTitle: string;
    erpAccountId: string | null;
    erpSubledgerId?: string | null;
    mappingStatus?: 'pending_review' | 'approved' | 'disabled';
    notes?: string | null;
    reason?: string;
  },
  actor: AuthUserLike
): Promise<AccExternalAccountMapping> {
  const externalTitle = clampStr(payload.externalTitle, 220);
  if (!externalTitle) throw new Error('عنوان حساب خارجی الزامی است.');
  const nowIso = new Date().toISOString();
  const all = await listExternalAccountMappings(branchId);
  const prev = payload.id ? all.find((m) => m.id === payload.id) : undefined;
  const id = prev?.id || genId('extmap');
  const nextVersion = prev ? prev.version + 1 : 1;
  const status = payload.mappingStatus || (payload.erpAccountId ? 'pending_review' : 'pending_review');
  if (status === 'approved' && !payload.erpAccountId) {
    throw new Error('برای تأیید نگاشت، انتخاب حساب مقصد در کدینگ ERP الزامی است.');
  }
  const history = [
    ...(prev?.history || []),
    {
      version: nextVersion,
      changedBy: actorName(actor),
      changedAt: nowIso,
      previousErpAccountId: prev?.erpAccountId ?? null,
      newErpAccountId: payload.erpAccountId ?? null,
      reason: payload.reason ? clampStr(payload.reason, 200) : undefined,
    },
  ];

  const record: AccExternalAccountMapping = {
    id,
    branchId,
    sourceSystem: payload.sourceSystem,
    externalGroupCode: payload.externalGroupCode ? clampStr(payload.externalGroupCode, 40) : null,
    externalKolCode: payload.externalKolCode ? clampStr(payload.externalKolCode, 40) : null,
    externalMoinCode: payload.externalMoinCode ? clampStr(payload.externalMoinCode, 40) : null,
    externalTafsiliCode: payload.externalTafsiliCode ? clampStr(payload.externalTafsiliCode, 40) : null,
    externalTitle,
    erpAccountId: payload.erpAccountId ?? null,
    erpSubledgerId: payload.erpSubledgerId ?? null,
    mappingStatus: status,
    version: nextVersion,
    approvedBy: status === 'approved' ? actorName(actor) : prev?.approvedBy ?? null,
    approvedAt: status === 'approved' ? nowIso : prev?.approvedAt ?? null,
    history,
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    createdAt: prev?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const idx = localStore.externalMappings.findIndex((m) => m.id === id);
    if (idx >= 0) localStore.externalMappings[idx] = record;
    else localStore.externalMappings.push(record);
  } else {
    await pool.query(
      `INSERT INTO acc_external_account_mappings (
         id, branch_id, source_system, external_group_code, external_kol_code,
         external_moin_code, external_tafsili_code, external_title, erp_account_id,
         erp_subledger_id, mapping_status, version, approved_by, approved_at, history, notes
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16)
       ON CONFLICT (id) DO UPDATE SET
         external_group_code = EXCLUDED.external_group_code,
         external_kol_code = EXCLUDED.external_kol_code,
         external_moin_code = EXCLUDED.external_moin_code,
         external_tafsili_code = EXCLUDED.external_tafsili_code,
         external_title = EXCLUDED.external_title,
         erp_account_id = EXCLUDED.erp_account_id,
         erp_subledger_id = EXCLUDED.erp_subledger_id,
         mapping_status = EXCLUDED.mapping_status,
         version = EXCLUDED.version,
         approved_by = EXCLUDED.approved_by,
         approved_at = EXCLUDED.approved_at,
         history = EXCLUDED.history,
         notes = EXCLUDED.notes,
         updated_at = NOW()`,
      [
        record.id,
        branchId,
        record.sourceSystem,
        record.externalGroupCode,
        record.externalKolCode,
        record.externalMoinCode,
        record.externalTafsiliCode,
        record.externalTitle,
        record.erpAccountId,
        record.erpSubledgerId,
        record.mappingStatus,
        record.version,
        record.approvedBy,
        record.approvedAt,
        JSON.stringify(record.history),
        record.notes,
      ]
    );
  }

  await logAccountingAudit({
    branchId,
    entityType: 'external_account_mapping',
    entityId: id,
    action: status === 'approved' ? 'approve_external_mapping' : 'save_external_mapping',
    actor,
    details: { sourceSystem: record.sourceSystem, externalTitle, erpAccountId: record.erpAccountId, version: nextVersion },
  });
  return record;
}

// ============================================================================
// 4. Phase 0: Data Mapping Matrix & Source Ownership Matrix
// ============================================================================

function mapDataMappingRow(r: any): AccDataMappingMatrixRow {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    periodId: String(r.period_id),
    sourceSystem: String(r.source_system) as 'saman' | 'sepidar' | 'erp_subsystem',
    installationId: r.installation_id ? String(r.installation_id) : null,
    sourceTable: String(r.source_table),
    sourceField: String(r.source_field),
    stableSourceKey: String(r.stable_source_key),
    approvedBusinessMeaning: String(r.approved_business_meaning),
    valueTypeAndUnit: String(r.value_type_and_unit),
    rawStatusValues: String(r.raw_status_values || ''),
    configuredStatusMeaning: String(r.configured_status_meaning || ''),
    erpTargetEntity: String(r.erp_target_entity),
    erpTargetField: String(r.erp_target_field),
    debitCreditRule: String(r.debit_credit_rule || ''),
    subsystemEffect: String(r.subsystem_effect || ''),
    deduplicationRule: String(r.deduplication_rule || ''),
    transferMode: String(r.transfer_mode) as AccTransferMode,
    mappingStatus: String(r.mapping_status) as 'pending_accountant_review' | 'approved' | 'disabled',
    approvedBy: r.approved_by ? String(r.approved_by) : null,
    approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
    version: Number(r.version) || 1,
    changeHistory: Array.isArray(r.change_history) ? r.change_history : [],
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function listDataMappingMatrix(
  branchId: string,
  periodId: string
): Promise<AccDataMappingMatrixRow[]> {
  const { pg, pool } = await getBranchAccountingPool(branchId);
  const nowIso = new Date().toISOString();

  if (!pg || !pool) {
    let list = localStore.dataMappingMatrix.filter(
      (r) => r.branchId === branchId && r.periodId === periodId
    );
    if (list.length === 0) {
      list = DEFAULT_PHASE0_MAPPING_SEED.map((seed, idx) => ({
        ...seed,
        id: `dmm-${branchId}-${periodId}-${idx + 1}`,
        branchId,
        periodId,
        approvedBy: seed.mappingStatus === 'approved' ? 'system-default' : null,
        approvedAt: seed.mappingStatus === 'approved' ? nowIso : null,
        version: 1,
        changeHistory: [{ version: 1, actor: 'system', at: nowIso, summary: 'ایجاد ماتریس اولیه فاز صفر (پیش‌فرض ایمن Staging Only)' }],
        updatedAt: nowIso,
      }));
      localStore.dataMappingMatrix.push(...list);
    }
    return list;
  }

  const { rows } = await pool.query(
    `SELECT * FROM acc_data_mapping_matrix WHERE branch_id = $1 AND period_id = $2 ORDER BY source_system, id`,
    [branchId, periodId]
  );
  if (rows.length > 0) return rows.map(mapDataMappingRow);

  const seeded: AccDataMappingMatrixRow[] = [];
  for (let i = 0; i < DEFAULT_PHASE0_MAPPING_SEED.length; i++) {
    const seed = DEFAULT_PHASE0_MAPPING_SEED[i];
    const id = `dmm-${branchId}-${periodId}-${i + 1}`;
    const hist = [{ version: 1, actor: 'system', at: nowIso, summary: 'ایجاد ماتریس اولیه فاز صفر' }];
    const { rows: ins } = await pool.query(
      `INSERT INTO acc_data_mapping_matrix (
         id, branch_id, period_id, source_system, installation_id, source_table, source_field,
         stable_source_key, approved_business_meaning, value_type_and_unit, raw_status_values,
         configured_status_meaning, erp_target_entity, erp_target_field, debit_credit_rule,
         subsystem_effect, deduplication_rule, transfer_mode, mapping_status, approved_by,
         approved_at, version, change_history
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,1,$22::jsonb)
       ON CONFLICT (id) DO NOTHING RETURNING *`,
      [
        id,
        branchId,
        periodId,
        seed.sourceSystem,
        seed.installationId ?? null,
        seed.sourceTable,
        seed.sourceField,
        seed.stableSourceKey,
        seed.approvedBusinessMeaning,
        seed.valueTypeAndUnit,
        seed.rawStatusValues,
        seed.configuredStatusMeaning,
        seed.erpTargetEntity,
        seed.erpTargetField,
        seed.debitCreditRule,
        seed.subsystemEffect,
        seed.deduplicationRule,
        seed.transferMode,
        seed.mappingStatus,
        seed.mappingStatus === 'approved' ? 'system-default' : null,
        seed.mappingStatus === 'approved' ? nowIso : null,
        JSON.stringify(hist),
      ]
    );
    if (ins[0]) seeded.push(mapDataMappingRow(ins[0]));
  }
  return seeded;
}

export async function upsertDataMappingRow(
  branchId: string,
  periodId: string,
  payload: Partial<AccDataMappingMatrixRow> & { id?: string; changeSummary?: string },
  actor: AuthUserLike
): Promise<AccDataMappingMatrixRow> {
  const current = await listDataMappingMatrix(branchId, periodId);
  const prev = payload.id ? current.find((r) => r.id === payload.id) : undefined;
  const nowIso = new Date().toISOString();
  const id = prev?.id || genId('dmm');
  const nextVersion = prev ? prev.version + 1 : 1;
  const status = payload.mappingStatus || prev?.mappingStatus || 'pending_accountant_review';

  const row: AccDataMappingMatrixRow = {
    id,
    branchId,
    periodId,
    sourceSystem: payload.sourceSystem || prev?.sourceSystem || 'saman',
    installationId: payload.installationId !== undefined ? payload.installationId : prev?.installationId ?? null,
    sourceTable: clampStr(payload.sourceTable ?? prev?.sourceTable ?? '', 200),
    sourceField: clampStr(payload.sourceField ?? prev?.sourceField ?? '', 400),
    stableSourceKey: clampStr(payload.stableSourceKey ?? prev?.stableSourceKey ?? '', 240),
    approvedBusinessMeaning: clampStr(payload.approvedBusinessMeaning ?? prev?.approvedBusinessMeaning ?? '', 400),
    valueTypeAndUnit: clampStr(payload.valueTypeAndUnit ?? prev?.valueTypeAndUnit ?? 'مبلغ ریالی', 160),
    rawStatusValues: clampStr(payload.rawStatusValues ?? prev?.rawStatusValues ?? '', 300),
    configuredStatusMeaning: clampStr(payload.configuredStatusMeaning ?? prev?.configuredStatusMeaning ?? '', 300),
    erpTargetEntity: clampStr(payload.erpTargetEntity ?? prev?.erpTargetEntity ?? '', 200),
    erpTargetField: clampStr(payload.erpTargetField ?? prev?.erpTargetField ?? '', 240),
    debitCreditRule: clampStr(payload.debitCreditRule ?? prev?.debitCreditRule ?? '', 400),
    subsystemEffect: clampStr(payload.subsystemEffect ?? prev?.subsystemEffect ?? '', 300),
    deduplicationRule: clampStr(payload.deduplicationRule ?? prev?.deduplicationRule ?? '', 300),
    transferMode: payload.transferMode || prev?.transferMode || 'staging_only',
    mappingStatus: status,
    approvedBy: status === 'approved' ? actorName(actor) : prev?.approvedBy ?? null,
    approvedAt: status === 'approved' ? nowIso : prev?.approvedAt ?? null,
    version: nextVersion,
    changeHistory: [
      ...(prev?.changeHistory || []),
      {
        version: nextVersion,
        actor: actorName(actor),
        at: nowIso,
        summary: clampStr(payload.changeSummary || `به‌روزرسانی وضعیت به ${status} / روش ${payload.transferMode || prev?.transferMode || 'staging_only'}`, 240),
      },
    ],
    updatedAt: nowIso,
  };

  if (!row.sourceTable || !row.erpTargetEntity) {
    throw new Error('جدول مبدأ و موجودیت مقصد ERP در ماتریس نگاشت الزامی است.');
  }

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const idx = localStore.dataMappingMatrix.findIndex((r) => r.id === id);
    if (idx >= 0) localStore.dataMappingMatrix[idx] = row;
    else localStore.dataMappingMatrix.push(row);
  } else {
    await pool.query(
      `INSERT INTO acc_data_mapping_matrix (
         id, branch_id, period_id, source_system, installation_id, source_table, source_field,
         stable_source_key, approved_business_meaning, value_type_and_unit, raw_status_values,
         configured_status_meaning, erp_target_entity, erp_target_field, debit_credit_rule,
         subsystem_effect, deduplication_rule, transfer_mode, mapping_status, approved_by,
         approved_at, version, change_history
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         source_system = EXCLUDED.source_system,
         installation_id = EXCLUDED.installation_id,
         source_table = EXCLUDED.source_table,
         source_field = EXCLUDED.source_field,
         stable_source_key = EXCLUDED.stable_source_key,
         approved_business_meaning = EXCLUDED.approved_business_meaning,
         value_type_and_unit = EXCLUDED.value_type_and_unit,
         raw_status_values = EXCLUDED.raw_status_values,
         configured_status_meaning = EXCLUDED.configured_status_meaning,
         erp_target_entity = EXCLUDED.erp_target_entity,
         erp_target_field = EXCLUDED.erp_target_field,
         debit_credit_rule = EXCLUDED.debit_credit_rule,
         subsystem_effect = EXCLUDED.subsystem_effect,
         deduplication_rule = EXCLUDED.deduplication_rule,
         transfer_mode = EXCLUDED.transfer_mode,
         mapping_status = EXCLUDED.mapping_status,
         approved_by = EXCLUDED.approved_by,
         approved_at = EXCLUDED.approved_at,
         version = EXCLUDED.version,
         change_history = EXCLUDED.change_history,
         updated_at = NOW()`,
      [
        row.id,
        branchId,
        periodId,
        row.sourceSystem,
        row.installationId,
        row.sourceTable,
        row.sourceField,
        row.stableSourceKey,
        row.approvedBusinessMeaning,
        row.valueTypeAndUnit,
        row.rawStatusValues,
        row.configuredStatusMeaning,
        row.erpTargetEntity,
        row.erpTargetField,
        row.debitCreditRule,
        row.subsystemEffect,
        row.deduplicationRule,
        row.transferMode,
        row.mappingStatus,
        row.approvedBy,
        row.approvedAt,
        row.version,
        JSON.stringify(row.changeHistory),
      ]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'data_mapping_matrix',
    entityId: id,
    action: status === 'approved' ? 'approve_mapping_row' : 'update_mapping_row',
    actor,
    details: { sourceTable: row.sourceTable, transferMode: row.transferMode, mappingStatus: row.mappingStatus },
  });
  return row;
}

function mapOwnershipRow(r: any): AccSourceOwnershipRule {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    periodId: String(r.period_id),
    documentFamily: String(r.document_family) as AccDocumentFamily,
    authoritativeSource: String(r.authoritative_source) as AccAuthoritativeSource,
    transferMode: String(r.transfer_mode) as AccTransferMode,
    allowSecondaryReconciliation: Boolean(r.allow_secondary_reconciliation),
    allowDualPostingOverride: Boolean(r.allow_dual_posting_override),
    dualPostingRiskAcknowledgedBy: r.dual_posting_risk_acknowledged_by ? String(r.dual_posting_risk_acknowledged_by) : null,
    status: String(r.status) as 'draft' | 'approved',
    approvedBy: r.approved_by ? String(r.approved_by) : null,
    approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
    notes: r.notes ? String(r.notes) : null,
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function listSourceOwnershipRules(
  branchId: string,
  periodId: string
): Promise<AccSourceOwnershipRule[]> {
  const { pg, pool } = await getBranchAccountingPool(branchId);
  const nowIso = new Date().toISOString();

  if (!pg || !pool) {
    let rules = localStore.sourceOwnership.filter(
      (r) => r.branchId === branchId && r.periodId === periodId
    );
    if (rules.length < ALL_DOCUMENT_FAMILIES.length) {
      const existingFam = new Set(rules.map((r) => r.documentFamily));
      for (const fam of ALL_DOCUMENT_FAMILIES) {
        if (existingFam.has(fam)) continue;
        const rule: AccSourceOwnershipRule = {
          id: `own-${branchId}-${periodId}-${fam}`,
          branchId,
          periodId,
          documentFamily: fam,
          authoritativeSource: fam === 'expenses' ? 'erp' : 'report_only',
          transferMode: fam === 'expenses' ? 'operational_plus_journal' : 'staging_only',
          allowSecondaryReconciliation: true,
          allowDualPostingOverride: false,
          dualPostingRiskAcknowledgedBy: null,
          status: 'draft',
          approvedBy: null,
          approvedAt: null,
          notes: 'پیش‌فرض ایمن تا زمان تأیید منبع مرجع توسط حسابدار ارشد',
          updatedAt: nowIso,
        };
        localStore.sourceOwnership.push(rule);
        rules.push(rule);
      }
    }
    return rules;
  }

  const { rows } = await pool.query(
    `SELECT * FROM acc_source_ownership WHERE branch_id = $1 AND period_id = $2 ORDER BY document_family`,
    [branchId, periodId]
  );
  const existingMap = new Map(rows.map((r) => [String(r.document_family), mapOwnershipRow(r)]));
  for (const fam of ALL_DOCUMENT_FAMILIES) {
    if (existingMap.has(fam)) continue;
    const id = `own-${branchId}-${periodId}-${fam}`;
    const { rows: ins } = await pool.query(
      `INSERT INTO acc_source_ownership (
         id, branch_id, period_id, document_family, authoritative_source, transfer_mode,
         allow_secondary_reconciliation, allow_dual_posting_override, status, notes
       ) VALUES ($1,$2,$3,$4,$5,$6,TRUE,FALSE,'draft',$7)
       ON CONFLICT (branch_id, period_id, document_family) DO NOTHING RETURNING *`,
      [
        id,
        branchId,
        periodId,
        fam,
        fam === 'expenses' ? 'erp' : 'report_only',
        fam === 'expenses' ? 'operational_plus_journal' : 'staging_only',
        'پیش‌فرض ایمن تا زمان تأیید منبع مرجع توسط حسابدار ارشد',
      ]
    );
    if (ins[0]) existingMap.set(fam, mapOwnershipRow(ins[0]));
  }
  return ALL_DOCUMENT_FAMILIES.map((f) => existingMap.get(f)!).filter(Boolean);
}

export async function saveSourceOwnershipRule(
  branchId: string,
  periodId: string,
  payload: {
    documentFamily: AccDocumentFamily;
    authoritativeSource: AccAuthoritativeSource;
    transferMode: AccTransferMode;
    allowSecondaryReconciliation?: boolean;
    allowDualPostingOverride?: boolean;
    status?: 'draft' | 'approved';
    notes?: string | null;
  },
  actor: AuthUserLike
): Promise<AccSourceOwnershipRule> {
  const nowIso = new Date().toISOString();
  const id = `own-${branchId}-${periodId}-${payload.documentFamily}`;
  const status = payload.status || 'draft';
  const allowDual = Boolean(payload.allowDualPostingOverride);

  const rule: AccSourceOwnershipRule = {
    id,
    branchId,
    periodId,
    documentFamily: payload.documentFamily,
    authoritativeSource: payload.authoritativeSource,
    transferMode: payload.transferMode,
    allowSecondaryReconciliation:
      payload.allowSecondaryReconciliation !== undefined ? Boolean(payload.allowSecondaryReconciliation) : true,
    allowDualPostingOverride: allowDual,
    dualPostingRiskAcknowledgedBy: allowDual ? actorName(actor) : null,
    status,
    approvedBy: status === 'approved' ? actorName(actor) : null,
    approvedAt: status === 'approved' ? nowIso : null,
    notes: payload.notes ? clampStr(payload.notes, 400) : null,
    updatedAt: nowIso,
  };

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const idx = localStore.sourceOwnership.findIndex(
      (r) => r.branchId === branchId && r.periodId === periodId && r.documentFamily === payload.documentFamily
    );
    if (idx >= 0) localStore.sourceOwnership[idx] = rule;
    else localStore.sourceOwnership.push(rule);
  } else {
    await pool.query(
      `INSERT INTO acc_source_ownership (
         id, branch_id, period_id, document_family, authoritative_source, transfer_mode,
         allow_secondary_reconciliation, allow_dual_posting_override,
         dual_posting_risk_acknowledged_by, status, approved_by, approved_at, notes
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (branch_id, period_id, document_family) DO UPDATE SET
         authoritative_source = EXCLUDED.authoritative_source,
         transfer_mode = EXCLUDED.transfer_mode,
         allow_secondary_reconciliation = EXCLUDED.allow_secondary_reconciliation,
         allow_dual_posting_override = EXCLUDED.allow_dual_posting_override,
         dual_posting_risk_acknowledged_by = EXCLUDED.dual_posting_risk_acknowledged_by,
         status = EXCLUDED.status,
         approved_by = EXCLUDED.approved_by,
         approved_at = EXCLUDED.approved_at,
         notes = EXCLUDED.notes,
         updated_at = NOW()`,
      [
        rule.id,
        branchId,
        periodId,
        rule.documentFamily,
        rule.authoritativeSource,
        rule.transferMode,
        rule.allowSecondaryReconciliation,
        rule.allowDualPostingOverride,
        rule.dualPostingRiskAcknowledgedBy,
        rule.status,
        rule.approvedBy,
        rule.approvedAt,
        rule.notes,
      ]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'source_ownership',
    entityId: id,
    action: status === 'approved' ? 'approve_source_ownership' : 'update_source_ownership',
    actor,
    details: {
      documentFamily: rule.documentFamily,
      authoritativeSource: rule.authoritativeSource,
      transferMode: rule.transferMode,
      allowDualPostingOverride: rule.allowDualPostingOverride,
    },
  });
  return rule;
}

// ============================================================================
// 5. Fiscal Period Controls (Cutover, Opening Balance, Locked Months, Close)
// ============================================================================

function mapPeriodControlRow(r: any): AccPeriodControl {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    periodId: String(r.period_id),
    cutoverDate: r.cutover_date ? String(r.cutover_date) : null,
    historyTransferMode: String(r.history_transfer_mode) as AccHistoryTransferMode,
    openingBalanceVoucherId: r.opening_balance_voucher_id ? String(r.opening_balance_voucher_id) : null,
    openingBalanceVerified: Boolean(r.opening_balance_verified),
    openingBalanceVerifiedBy: r.opening_balance_verified_by ? String(r.opening_balance_verified_by) : null,
    openingBalanceVerifiedAt: r.opening_balance_verified_at
      ? new Date(r.opening_balance_verified_at).toISOString()
      : null,
    lockedMonths: Array.isArray(r.locked_months) ? r.locked_months.map(Number).filter((m: number) => m >= 1 && m <= 12) : [],
    isPeriodClosed: Boolean(r.is_period_closed),
    closingVoucherId: r.closing_voucher_id ? String(r.closing_voucher_id) : null,
    closedBy: r.closed_by ? String(r.closed_by) : null,
    closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
    reopenedReason: r.reopened_reason ? String(r.reopened_reason) : null,
    strictMakerChecker: r.strict_maker_checker !== undefined ? Boolean(r.strict_maker_checker) : true,
    notes: r.notes ? String(r.notes) : null,
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export async function getPeriodControl(branchId: string, periodId: string): Promise<AccPeriodControl> {
  const { pg, pool } = await getBranchAccountingPool(branchId);
  const nowIso = new Date().toISOString();
  const id = `pctrl-${branchId}-${periodId}`;

  if (!pg || !pool) {
    let found = localStore.periodControls.find(
      (c) => c.branchId === branchId && c.periodId === periodId
    );
    if (!found) {
      found = {
        id,
        branchId,
        periodId,
        cutoverDate: null,
        historyTransferMode: 'unset',
        openingBalanceVoucherId: null,
        openingBalanceVerified: false,
        lockedMonths: [],
        isPeriodClosed: false,
        strictMakerChecker: true,
        notes: null,
        updatedAt: nowIso,
      };
      localStore.periodControls.push(found);
    }
    return found;
  }

  const { rows } = await pool.query(
    `SELECT * FROM acc_period_controls WHERE branch_id = $1 AND period_id = $2 LIMIT 1`,
    [branchId, periodId]
  );
  if (rows[0]) return mapPeriodControlRow(rows[0]);

  const { rows: ins } = await pool.query(
    `INSERT INTO acc_period_controls (id, branch_id, period_id, history_transfer_mode, strict_maker_checker)
     VALUES ($1, $2, $3, 'unset', TRUE)
     ON CONFLICT (branch_id, period_id) DO UPDATE SET updated_at = NOW()
     RETURNING *`,
    [id, branchId, periodId]
  );
  return mapPeriodControlRow(ins[0]);
}

export async function savePeriodControl(
  branchId: string,
  periodId: string,
  payload: {
    cutoverDate?: string | null;
    historyTransferMode?: AccHistoryTransferMode;
    lockedMonths?: number[];
    strictMakerChecker?: boolean;
    notes?: string | null;
  },
  actor: AuthUserLike
): Promise<AccPeriodControl> {
  const prev = await getPeriodControl(branchId, periodId);
  const nextMode = payload.historyTransferMode ?? prev.historyTransferMode;
  if (prev.openingBalanceVerified && nextMode === 'full_vouchers') {
    throw new Error(
      'برای این دوره تراز افتتاحیه تأیید شده است؛ انتقال هم‌زمان اسناد کامل تاریخچه برای همان بازه جهت جلوگیری از دوباره‌شماری مجاز نیست.'
    );
  }
  const lockedMonths = Array.isArray(payload.lockedMonths)
    ? Array.from(new Set(payload.lockedMonths.map(Number).filter((m) => m >= 1 && m <= 12))).sort((a, b) => a - b)
    : prev.lockedMonths;

  const updated: AccPeriodControl = {
    ...prev,
    cutoverDate:
      payload.cutoverDate !== undefined
        ? payload.cutoverDate
          ? normalizeAccountingJalaliDate(payload.cutoverDate)
          : null
        : prev.cutoverDate,
    historyTransferMode: nextMode,
    lockedMonths,
    strictMakerChecker:
      payload.strictMakerChecker !== undefined ? Boolean(payload.strictMakerChecker) : prev.strictMakerChecker,
    notes: payload.notes !== undefined ? (payload.notes ? clampStr(payload.notes, 400) : null) : prev.notes,
    updatedAt: new Date().toISOString(),
  };

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const idx = localStore.periodControls.findIndex((c) => c.id === prev.id);
    if (idx >= 0) localStore.periodControls[idx] = updated;
    else localStore.periodControls.push(updated);
  } else {
    await pool.query(
      `UPDATE acc_period_controls
       SET cutover_date = $1,
           history_transfer_mode = $2,
           locked_months = $3::jsonb,
           strict_maker_checker = $4,
           notes = $5,
           updated_at = NOW()
       WHERE branch_id = $6 AND period_id = $7`,
      [
        updated.cutoverDate,
        updated.historyTransferMode,
        JSON.stringify(updated.lockedMonths),
        updated.strictMakerChecker,
        updated.notes,
        branchId,
        periodId,
      ]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'period_control',
    entityId: updated.id,
    action: 'update_period_control',
    actor,
    details: {
      cutoverDate: updated.cutoverDate,
      historyTransferMode: updated.historyTransferMode,
      lockedMonths: updated.lockedMonths,
      strictMakerChecker: updated.strictMakerChecker,
    },
  });
  return updated;
}

// ============================================================================
// 6. Double-Entry Journal Vouchers (Atomic Numbering, Maker/Checker, Immutable)
// ============================================================================

async function nextSequenceNumber(
  branchId: string,
  periodId: string,
  seqKey: 'journal' | 'expense',
  txClient?: PoolClient
): Promise<number> {
  const { pg, pool } = await getBranchAccountingPool(branchId);
  const k = `${branchId}::${periodId}::${seqKey}`;
  if (!pg || !pool) {
    const next = (localStore.sequences.get(k) || 0) + 1;
    localStore.sequences.set(k, next);
    return next;
  }
  const runner = txClient || pool;
  const { rows } = await runner.query(
    `INSERT INTO acc_voucher_sequences (branch_id, period_id, seq_key, last_number)
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (branch_id, period_id, seq_key)
     DO UPDATE SET last_number = acc_voucher_sequences.last_number + 1, updated_at = NOW()
     RETURNING last_number`,
    [branchId, periodId, seqKey]
  );
  return Number(rows[0].last_number);
}

function hydrateLinesWithMetadata(
  lines: AccJournalLine[],
  accMap: Map<string, AccAccount>,
  subMap: Map<string, AccSubledger>
): AccJournalLine[] {
  return lines.map((l) => {
    const acc = accMap.get(l.accountId);
    const sub = l.subledgerId ? subMap.get(l.subledgerId) : undefined;
    return {
      ...l,
      accountCode: acc?.code || l.accountCode || '',
      accountTitle: acc?.title || l.accountTitle || '',
      subledgerCode: sub?.code || l.subledgerCode || null,
      subledgerTitle: sub?.title || l.subledgerTitle || null,
    };
  });
}

function mapVoucherRow(r: any, lines: AccJournalLine[]): AccJournalVoucher {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    periodId: String(r.period_id),
    voucherNo: Number(r.voucher_no),
    voucherDate: String(r.voucher_date),
    effectiveDate: String(r.effective_date),
    voucherType: String(r.voucher_type) as AccVoucherType,
    status: String(r.status) as AccVoucherStatus,
    description: String(r.description || ''),
    referenceNo: r.reference_no ? String(r.reference_no) : null,
    attachmentName: r.attachment_name ? String(r.attachment_name) : null,
    attachmentUrl: r.attachment_url ? String(r.attachment_url) : null,
    totalDebit: Number(r.total_debit) || 0,
    totalCredit: Number(r.total_credit) || 0,
    sourceSystem: String(r.source_system || 'erp') as AccSourceSystem,
    sourceInstallationId: r.source_installation_id ? String(r.source_installation_id) : null,
    sourceType: r.source_type ? String(r.source_type) : null,
    sourceDocumentId: r.source_document_id ? String(r.source_document_id) : null,
    sourceKey: r.source_key ? String(r.source_key) : null,
    sourcePayloadVersion: r.source_payload_version ? String(r.source_payload_version) : null,
    reversesVoucherId: r.reverses_voucher_id ? String(r.reverses_voucher_id) : null,
    reversedByVoucherId: r.reversed_by_voucher_id ? String(r.reversed_by_voucher_id) : null,
    createdBy: String(r.created_by),
    createdAt: new Date(r.created_at).toISOString(),
    submittedBy: r.submitted_by ? String(r.submitted_by) : null,
    submittedAt: r.submitted_at ? new Date(r.submitted_at).toISOString() : null,
    approvedBy: r.approved_by ? String(r.approved_by) : null,
    approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
    rejectedBy: r.rejected_by ? String(r.rejected_by) : null,
    rejectedAt: r.rejected_at ? new Date(r.rejected_at).toISOString() : null,
    rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
    voidedBy: r.voided_by ? String(r.voided_by) : null,
    voidedAt: r.voided_at ? new Date(r.voided_at).toISOString() : null,
    voidReason: r.void_reason ? String(r.void_reason) : null,
    version: Number(r.version) || 1,
    changeHistory: Array.isArray(r.change_history) ? r.change_history : [],
    lines,
  };
}

export async function listJournalVouchers(
  branchId: string,
  periodId: string,
  filters?: {
    status?: AccVoucherStatus | 'all';
    voucherType?: AccVoucherType | 'all';
    sourceSystem?: AccSourceSystem | 'all';
    dateFrom?: string;
    dateTo?: string;
    search?: string;
  },
  options?: { txClient?: PoolClient }
): Promise<AccJournalVoucher[]> {
  const [accounts, subledgers] = await Promise.all([
    listAccounts(branchId),
    listSubledgers(branchId),
  ]);
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const subMap = new Map(subledgers.map((s) => [s.id, s]));

  const { pg, pool } = await getBranchAccountingPool(branchId);
  let vouchers: AccJournalVoucher[];

  if (!pg || !pool) {
    vouchers = localStore.vouchers
      .filter((v) => v.branchId === branchId && v.periodId === periodId)
      .map((v) => ({ ...v, lines: hydrateLinesWithMetadata(v.lines, accMap, subMap) }))
      .sort((a, b) => b.voucherNo - a.voucherNo);
  } else {
    const runner = options?.txClient || pool;
    const { rows: vRows } = await runner.query(
      `SELECT * FROM acc_journal_vouchers
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY voucher_no DESC`,
      [branchId, periodId]
    );
    if (vRows.length === 0) return [];
    const ids = vRows.map((r) => String(r.id));
    const { rows: lRows } = await runner.query(
      `SELECT * FROM acc_journal_lines
       WHERE voucher_id = ANY($1::text[])
       ORDER BY voucher_id, line_no ASC`,
      [ids]
    );
    const linesByV = new Map<string, AccJournalLine[]>();
    for (const lr of lRows) {
      const vid = String(lr.voucher_id);
      const arr = linesByV.get(vid) || [];
      arr.push({
        id: String(lr.id),
        voucherId: vid,
        lineNo: Number(lr.line_no),
        accountId: String(lr.account_id),
        subledgerId: lr.subledger_id ? String(lr.subledger_id) : null,
        costCenter: lr.cost_center ? String(lr.cost_center) : null,
        projectCode: lr.project_code ? String(lr.project_code) : null,
        warehouseId: lr.warehouse_id ? String(lr.warehouse_id) : null,
        itemId: lr.item_id ? String(lr.item_id) : null,
        description: String(lr.description || ''),
        debit: Number(lr.debit) || 0,
        credit: Number(lr.credit) || 0,
        sourceLineId: lr.source_line_id ? String(lr.source_line_id) : null,
      });
      linesByV.set(vid, arr);
    }
    vouchers = vRows.map((vr) =>
      mapVoucherRow(vr, hydrateLinesWithMetadata(linesByV.get(String(vr.id)) || [], accMap, subMap))
    );
  }

  const df = filters?.dateFrom ? normalizeAccountingJalaliDate(filters.dateFrom) : '';
  const dt = filters?.dateTo ? normalizeAccountingJalaliDate(filters.dateTo) : '';
  const q = (filters?.search || '').trim().toLowerCase();

  return vouchers.filter((v) => {
    if (filters?.status && filters.status !== 'all' && v.status !== filters.status) return false;
    if (filters?.voucherType && filters.voucherType !== 'all' && v.voucherType !== filters.voucherType) return false;
    if (filters?.sourceSystem && filters.sourceSystem !== 'all' && v.sourceSystem !== filters.sourceSystem) return false;
    if (df && v.effectiveDate < df) return false;
    if (dt && v.effectiveDate > dt) return false;
    if (q) {
      const hit =
        String(v.voucherNo).includes(q) ||
        v.description.toLowerCase().includes(q) ||
        (v.referenceNo || '').toLowerCase().includes(q) ||
        v.lines.some(
          (l) =>
            (l.accountCode || '').toLowerCase().includes(q) ||
            (l.accountTitle || '').toLowerCase().includes(q) ||
            (l.subledgerTitle || '').toLowerCase().includes(q) ||
            l.description.toLowerCase().includes(q)
        );
      if (!hit) return false;
    }
    return true;
  });
}

export async function getJournalVoucherById(
  branchId: string,
  periodId: string,
  voucherId: string,
  options?: { txClient?: PoolClient }
): Promise<AccJournalVoucher | null> {
  const all = await listJournalVouchers(branchId, periodId, undefined, options);
  return all.find((v) => v.id === voucherId) || null;
}

export async function findDuplicateVoucherCandidates(
  branchId: string,
  periodId: string,
  probe: {
    excludeVoucherId?: string;
    sourceKey?: string | null;
    referenceNo?: string | null;
    effectiveDate: string;
    totalDebit: number;
  }
): Promise<AccDuplicateCandidate[]> {
  const all = await listJournalVouchers(branchId, periodId);
  const normDate = normalizeAccountingJalaliDate(probe.effectiveDate);
  const ref = (probe.referenceNo || '').trim().toLowerCase();
  const amount = roundRial(probe.totalDebit);
  const out: AccDuplicateCandidate[] = [];

  for (const v of all) {
    if (v.id === probe.excludeVoucherId) continue;
    if (v.status === 'voided' || v.status === 'rejected') continue;
    if (probe.sourceKey && v.sourceKey && v.sourceKey === probe.sourceKey) {
      out.push({
        voucherId: v.id,
        voucherNo: v.voucherNo,
        voucherDate: v.effectiveDate,
        totalDebit: v.totalDebit,
        description: v.description,
        sourceSystem: v.sourceSystem,
        matchReason: 'کلید منبع یکتا (source_key) کاملاً یکسان است',
      });
      continue;
    }
    if (ref && v.referenceNo && v.referenceNo.trim().toLowerCase() === ref) {
      out.push({
        voucherId: v.id,
        voucherNo: v.voucherNo,
        voucherDate: v.effectiveDate,
        totalDebit: v.totalDebit,
        description: v.description,
        sourceSystem: v.sourceSystem,
        matchReason: 'شماره مرجع/فاکتور یکسان است',
      });
      continue;
    }
    if (amount > 0 && v.effectiveDate === normDate && v.totalDebit === amount) {
      out.push({
        voucherId: v.id,
        voucherNo: v.voucherNo,
        voucherDate: v.effectiveDate,
        totalDebit: v.totalDebit,
        description: v.description,
        sourceSystem: v.sourceSystem,
        matchReason: 'تاریخ مؤثر و مبلغ کل ریالی مشابه است',
      });
    }
  }
  return out.slice(0, 10);
}

async function assertPeriodAndMonthUnlocked(
  branchId: string,
  periodId: string,
  effectiveDate: string,
  voucherType: AccVoucherType,
  actor: AuthUserLike
): Promise<AccPeriodControl> {
  const ctrl = await getPeriodControl(branchId, periodId);
  const isAdjustmentOverride = voucherType === 'adjustment' && isAdminUser(actor);
  if (ctrl.isPeriodClosed && !isAdjustmentOverride) {
    throw new Error('دوره مالی بسته و قفل شده است؛ ثبت یا اصلاح فقط با مجوز مدیر ارشد و سند اصلاحی امکان‌پذیر است.');
  }
  const month = extractJalaliMonth(effectiveDate);
  if (month !== null && ctrl.lockedMonths.includes(month) && !isAdjustmentOverride) {
    throw new Error(`ماه ${month} این دوره مالی قفل شده است و ثبت سند در آن مجاز نیست.`);
  }
  return ctrl;
}

export async function createOrUpdateJournalVoucher(
  branchId: string,
  periodId: string,
  payload: {
    id?: string;
    voucherDate: string;
    effectiveDate?: string;
    voucherType?: AccVoucherType;
    description: string;
    referenceNo?: string | null;
    attachmentName?: string | null;
    attachmentUrl?: string | null;
    sourceSystem?: AccSourceSystem;
    sourceInstallationId?: string | null;
    sourceType?: string | null;
    sourceDocumentId?: string | null;
    sourceKey?: string | null;
    sourcePayloadVersion?: string | null;
    reversesVoucherId?: string | null;
    submitForApproval?: boolean;
    lines: Array<{
      accountId: string;
      subledgerId?: string | null;
      costCenter?: string | null;
      projectCode?: string | null;
      warehouseId?: string | null;
      itemId?: string | null;
      description?: string;
      debit: number;
      credit: number;
      sourceLineId?: string | null;
    }>;
  },
  actor: AuthUserLike,
  options?: { txClient?: PoolClient }
): Promise<{ voucher: AccJournalVoucher; duplicateCandidates: AccDuplicateCandidate[] }> {
  const voucherDate = normalizeAccountingJalaliDate(payload.voucherDate);
  const effectiveDate = normalizeAccountingJalaliDate(payload.effectiveDate || payload.voucherDate);
  if (!voucherDate || !effectiveDate) {
    throw new Error('تاریخ سند و تاریخ مؤثر (شمسی) الزامی است.');
  }
  const voucherType: AccVoucherType = payload.voucherType || 'normal';
  await assertPeriodAndMonthUnlocked(branchId, periodId, effectiveDate, voucherType, actor);

  const accounts = await listAccounts(branchId);
  const accMap = new Map(accounts.map((a) => [a.id, a]));

  const cleanLines = (payload.lines || []).map((ln, idx) => {
    const acc = accMap.get(ln.accountId);
    if (!acc) throw new Error(`ردیف ${idx + 1}: حساب انتخاب‌شده در کدینگ شعبه یافت نشد.`);
    if (!acc.isActive) throw new Error(`ردیف ${idx + 1}: حساب «${acc.code} - ${acc.title}» غیرفعال است.`);
    if (!acc.isPostable) {
      throw new Error(`ردیف ${idx + 1}: حساب «${acc.code} - ${acc.title}» سطح کل/گروه است و قابل ثبت سند نیست.`);
    }
    const debit = roundRial(ln.debit);
    const credit = roundRial(ln.credit);
    if (debit < 0 || credit < 0) throw new Error(`ردیف ${idx + 1}: مبالغ نمی‌توانند منفی باشند.`);
    if (debit > 0 && credit > 0) throw new Error(`ردیف ${idx + 1}: یک ردیف نمی‌تواند هم‌زمان بدهکار و بستانکار باشد.`);
    if (debit === 0 && credit === 0) throw new Error(`ردیف ${idx + 1}: مبلغ ردیف باید بزرگ‌تر از صفر باشد.`);
    if (payload.submitForApproval && acc.requiresSubledger && !ln.subledgerId) {
      throw new Error(`ردیف ${idx + 1}: برای حساب «${acc.code} - ${acc.title}» انتخاب تفصیلی الزامی است.`);
    }
    return {
      id: genId('jl'),
      lineNo: idx + 1,
      accountId: ln.accountId,
      subledgerId: ln.subledgerId || null,
      costCenter: ln.costCenter ? clampStr(ln.costCenter, 100) : null,
      projectCode: ln.projectCode ? clampStr(ln.projectCode, 80) : null,
      warehouseId: ln.warehouseId ? clampStr(ln.warehouseId, 80) : null,
      itemId: ln.itemId ? clampStr(ln.itemId, 80) : null,
      description: clampStr(ln.description || payload.description, 400),
      debit,
      credit,
      sourceLineId: ln.sourceLineId ? clampStr(ln.sourceLineId, 120) : null,
    };
  });

  if (cleanLines.length === 0) {
    throw new Error('سند حسابداری باید حداقل یک ردیف داشته باشد.');
  }

  const totalDebit = cleanLines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = cleanLines.reduce((s, l) => s + l.credit, 0);

  if (payload.submitForApproval) {
    const check = validateJournalLinesBalance(cleanLines);
    if (!check.valid) throw new Error(check.errors[0]);
  }

  const txClient = options?.txClient;
  const nowIso = new Date().toISOString();
  const prev = payload.id ? await getJournalVoucherById(branchId, periodId, payload.id, { txClient }) : null;
  if (prev && !['draft', 'rejected'].includes(prev.status)) {
    throw new Error(
      'اسناد قطعی، در انتظار تأیید یا برگشتی قابل ویرایش مستقیم نیستند؛ برای اصلاح از سند برگشتی/اصلاحی استفاده کنید.'
    );
  }
  if (prev && (prev.sourceSystem !== 'erp' || Boolean(prev.sourceKey))) {
    throw new Error(
      'اسناد صادرشده توسط زیرسیستم‌های عملیاتی (فروش، خرید، انبار، خزانه، حقوق، تولید) در بخش حسابداری قابل ویرایش مستقیم نیستند؛ اصلاح فقط از زیرسیستم مبدا یا از طریق صدور سند برگشتی مجاز است.'
    );
  }

  // Idempotency guard for source_key
  if (payload.sourceKey) {
    const existingList = await listJournalVouchers(branchId, periodId, undefined, { txClient });
    const sameKey = existingList.find(
      (v) =>
        v.sourceKey === payload.sourceKey &&
        v.id !== prev?.id &&
        !['voided', 'rejected'].includes(v.status)
    );
    if (sameKey) {
      throw new Error(
        `این رویداد با کلید منبع یکتا قبلاً در سند شماره ${sameKey.voucherNo} ثبت شده است (جلوگیری از دوباره‌شماری).`
      );
    }
  }

  const duplicateCandidates = txClient
    ? []
    : await findDuplicateVoucherCandidates(branchId, periodId, {
        excludeVoucherId: prev?.id,
        sourceKey: payload.sourceKey,
        referenceNo: payload.referenceNo,
        effectiveDate,
        totalDebit,
      });

  const voucherId = prev?.id || genId('jv');
  let voucherNo: number;
  if (prev?.voucherNo !== undefined) {
    voucherNo = prev.voucherNo;
  } else {
    try {
      const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
      const { pg, pool } = await getBranchAccountingPool(branchId);
      let maxFloor = 0;
      if (pg && pool) {
        const runner = txClient || pool;
        const maxRes = await runner.query(
          `SELECT COALESCE(MAX(voucher_no), 0) AS m FROM acc_journal_vouchers WHERE branch_id = $1 AND period_id = $2`,
          [branchId, periodId]
        );
        maxFloor = Number(maxRes.rows[0]?.m || 0);
      }
      const alloc = await allocateFormattedDocumentNumber(branchId, periodId, 'journal_voucher', txClient, maxFloor);
      voucherNo = alloc.seqNumber;
    } catch {
      voucherNo = await nextSequenceNumber(branchId, periodId, 'journal', txClient);
    }
  }
  const nextStatus: AccVoucherStatus = payload.submitForApproval ? 'pending_approval' : 'draft';
  const nextVersion = prev ? prev.version + 1 : 1;
  const changeHistory = [
    ...(prev?.changeHistory || []),
    {
      version: nextVersion,
      action: prev ? (payload.submitForApproval ? 'update_and_submit' : 'update_draft') : payload.submitForApproval ? 'create_and_submit' : 'create_draft',
      actor: actorName(actor),
      at: nowIso,
      note: clampStr(payload.description, 200),
    },
  ];

  const linesWithVoucherId: AccJournalLine[] = cleanLines.map((l) => ({
    ...l,
    voucherId,
  }));

  const voucher: AccJournalVoucher = {
    id: voucherId,
    branchId,
    periodId,
    voucherNo,
    voucherDate,
    effectiveDate,
    voucherType,
    status: nextStatus,
    description: clampStr(payload.description, 500),
    referenceNo: payload.referenceNo ? clampStr(payload.referenceNo, 120) : null,
    attachmentName: payload.attachmentName ? clampStr(payload.attachmentName, 200) : null,
    attachmentUrl: payload.attachmentUrl ? clampStr(payload.attachmentUrl, 400) : null,
    totalDebit,
    totalCredit,
    sourceSystem: payload.sourceSystem || prev?.sourceSystem || 'erp',
    sourceInstallationId: payload.sourceInstallationId ?? prev?.sourceInstallationId ?? null,
    sourceType: payload.sourceType ?? prev?.sourceType ?? null,
    sourceDocumentId: payload.sourceDocumentId ?? prev?.sourceDocumentId ?? null,
    sourceKey: payload.sourceKey ?? prev?.sourceKey ?? null,
    sourcePayloadVersion: payload.sourcePayloadVersion ?? prev?.sourcePayloadVersion ?? null,
    reversesVoucherId: payload.reversesVoucherId ?? prev?.reversesVoucherId ?? null,
    reversedByVoucherId: prev?.reversedByVoucherId ?? null,
    createdBy: prev?.createdBy || actorName(actor),
    createdAt: prev?.createdAt || nowIso,
    submittedBy: payload.submitForApproval ? actorName(actor) : prev?.submittedBy ?? null,
    submittedAt: payload.submitForApproval ? nowIso : prev?.submittedAt ?? null,
    approvedBy: null,
    approvedAt: null,
    rejectedBy: null,
    rejectedAt: null,
    rejectionReason: null,
    voidedBy: null,
    voidedAt: null,
    voidReason: null,
    version: nextVersion,
    changeHistory,
    lines: linesWithVoucherId,
  };

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const idx = localStore.vouchers.findIndex((v) => v.id === voucherId);
    if (idx >= 0) localStore.vouchers[idx] = voucher;
    else localStore.vouchers.push(voucher);
  } else {
    const ownTx = !txClient;
    const client = txClient || (await pool.connect());
    try {
      if (ownTx) await client.query('BEGIN');
      const upsertVoucherRes = await client.query(
        `INSERT INTO acc_journal_vouchers (
           id, branch_id, period_id, voucher_no, voucher_date, effective_date, voucher_type,
           status, description, reference_no, attachment_name, attachment_url,
           total_debit, total_credit, source_system, source_installation_id, source_type,
           source_document_id, source_key, source_payload_version, reverses_voucher_id,
           created_by, submitted_by, submitted_at, version, change_history
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           voucher_date = EXCLUDED.voucher_date,
           effective_date = EXCLUDED.effective_date,
           voucher_type = EXCLUDED.voucher_type,
           status = EXCLUDED.status,
           description = EXCLUDED.description,
           reference_no = EXCLUDED.reference_no,
           attachment_name = EXCLUDED.attachment_name,
           attachment_url = EXCLUDED.attachment_url,
           total_debit = EXCLUDED.total_debit,
           total_credit = EXCLUDED.total_credit,
           submitted_by = EXCLUDED.submitted_by,
           submitted_at = EXCLUDED.submitted_at,
           rejected_by = NULL,
           rejected_at = NULL,
           rejection_reason = NULL,
           version = EXCLUDED.version,
           change_history = EXCLUDED.change_history
         WHERE acc_journal_vouchers.branch_id = EXCLUDED.branch_id
           AND acc_journal_vouchers.period_id = EXCLUDED.period_id
           AND acc_journal_vouchers.status IN ('draft', 'rejected')`,
        [
          voucher.id,
          branchId,
          periodId,
          voucher.voucherNo,
          voucher.voucherDate,
          voucher.effectiveDate,
          voucher.voucherType,
          voucher.status,
          voucher.description,
          voucher.referenceNo,
          voucher.attachmentName,
          voucher.attachmentUrl,
          voucher.totalDebit,
          voucher.totalCredit,
          voucher.sourceSystem,
          voucher.sourceInstallationId,
          voucher.sourceType,
          voucher.sourceDocumentId,
          voucher.sourceKey,
          voucher.sourcePayloadVersion,
          voucher.reversesVoucherId,
          voucher.createdBy,
          voucher.submittedBy,
          voucher.submittedAt,
          voucher.version,
          JSON.stringify(voucher.changeHistory),
        ]
      );
      if (!upsertVoucherRes.rowCount) {
        throw new Error('سند حسابداری در وضعیت قابل ویرایش (پیش‌نویس/ردشده) نیست یا متعلق به این شعبه/دوره نمی‌باشد.');
      }
      await client.query(`DELETE FROM acc_journal_lines WHERE voucher_id = $1`, [voucher.id]);
      for (const ln of linesWithVoucherId) {
        await client.query(
          `INSERT INTO acc_journal_lines (
             id, voucher_id, line_no, account_id, subledger_id, cost_center,
             project_code, warehouse_id, item_id, description, debit, credit, source_line_id
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            ln.id,
            voucher.id,
            ln.lineNo,
            ln.accountId,
            ln.subledgerId,
            ln.costCenter,
            ln.projectCode,
            ln.warehouseId,
            ln.itemId,
            ln.description,
            ln.debit,
            ln.credit,
            ln.sourceLineId,
          ]
        );
      }
      if (ownTx) await client.query('COMMIT');
    } catch (err: any) {
      if (ownTx) await client.query('ROLLBACK');
      if (err?.code === '23505') {
        throw new Error('سند حسابداری تکراری است (شماره سند یا کلید مرجع سند قبلاً در این دوره ثبت شده است).');
      }
      throw err;
    } finally {
      if (ownTx) client.release();
    }
  }

  if (!txClient) {
    await logAccountingAudit({
      branchId,
      periodId,
      entityType: 'journal_voucher',
      entityId: voucher.id,
      action: prev ? 'update_voucher' : 'create_voucher',
      actor,
      details: { voucherNo: voucher.voucherNo, status: voucher.status, totalDebit, totalCredit },
    });
  }

  const hydrated = (await getJournalVoucherById(branchId, periodId, voucher.id, { txClient })) || voucher;
  return { voucher: hydrated, duplicateCandidates };
}

export async function submitVoucherForApproval(
  branchId: string,
  periodId: string,
  voucherId: string,
  actor: AuthUserLike
): Promise<AccJournalVoucher> {
  const v = await getJournalVoucherById(branchId, periodId, voucherId);
  if (!v) throw new Error('سند حسابداری یافت نشد.');
  if (!['draft', 'rejected'].includes(v.status)) {
    throw new Error('فقط اسناد پیش‌نویس یا ردشده قابل ارسال برای تأیید هستند.');
  }
  const balance = validateJournalLinesBalance(v.lines);
  if (!balance.valid) throw new Error(balance.errors[0]);

  await assertPeriodAndMonthUnlocked(branchId, periodId, v.effectiveDate, v.voucherType, actor);

  const nowIso = new Date().toISOString();
  const nextHistory = [
    ...v.changeHistory,
    { version: v.version + 1, action: 'submit_for_approval', actor: actorName(actor), at: nowIso },
  ];
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const target = localStore.vouchers.find((x) => x.id === voucherId)!;
    target.status = 'pending_approval';
    target.submittedBy = actorName(actor);
    target.submittedAt = nowIso;
    target.version += 1;
    target.changeHistory = nextHistory;
  } else {
    await pool.query(
      `UPDATE acc_journal_vouchers
       SET status = 'pending_approval', submitted_by = $1, submitted_at = NOW(),
           version = version + 1, change_history = $2::jsonb
       WHERE id = $3 AND branch_id = $4`,
      [actorName(actor), JSON.stringify(nextHistory), voucherId, branchId]
    );
  }
  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'journal_voucher',
    entityId: voucherId,
    action: 'submit_voucher',
    actor,
    details: { voucherNo: v.voucherNo },
  });
  return (await getJournalVoucherById(branchId, periodId, voucherId))!;
}

export async function approveAndPostVoucher(
  branchId: string,
  periodId: string,
  voucherId: string,
  actor: AuthUserLike,
  options?: { allowSameUserSystemPost?: boolean; txClient?: PoolClient }
): Promise<AccJournalVoucher> {
  const txClient = options?.txClient;
  const v = await getJournalVoucherById(branchId, periodId, voucherId, { txClient });
  if (!v) throw new Error('سند حسابداری یافت نشد.');
  if (v.status === 'posted') return v; // Idempotent
  if (!['draft', 'pending_approval'].includes(v.status)) {
    throw new Error(`امکان قطعی‌سازی سند با وضعیت «${v.status}» وجود ندارد.`);
  }

  const ctrl = await assertPeriodAndMonthUnlocked(branchId, periodId, v.effectiveDate, v.voucherType, actor);
  const balance = validateJournalLinesBalance(v.lines);
  if (!balance.valid) throw new Error(balance.errors[0]);

  const accounts = await listAccounts(branchId);
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  for (let i = 0; i < v.lines.length; i++) {
    const ln = v.lines[i];
    const acc = accMap.get(ln.accountId);
    if (!acc || !acc.isActive || !acc.isPostable) {
      throw new Error(`ردیف ${i + 1}: حساب انتخاب‌شده فعال یا قابل ثبت سند نیست.`);
    }
    if (acc.requiresSubledger && !ln.subledgerId) {
      throw new Error(`ردیف ${i + 1}: برای حساب «${acc.code} - ${acc.title}» تعیین تفصیلی الزامی است.`);
    }
  }

  // Maker/Checker separation check
  if (
    ctrl.strictMakerChecker &&
    !options?.allowSameUserSystemPost &&
    !isAdminUser(actor) &&
    v.createdBy === actorName(actor)
  ) {
    throw new Error(
      'کنترل تفکیک وظایف (Maker/Checker): ثبت‌کننده سند نمی‌تواند سند خود را قطعی کند؛ تأییدکننده دیگری باید سند را تأیید نماید.'
    );
  }

  const nowIso = new Date().toISOString();
  const nextHistory = [
    ...v.changeHistory,
    { version: v.version + 1, action: 'approve_and_post', actor: actorName(actor), at: nowIso },
  ];

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const target = localStore.vouchers.find((x) => x.id === voucherId)!;
    if (target.status === 'posted') return target;
    if (!['draft', 'pending_approval'].includes(target.status)) {
      throw new Error(`امکان قطعی‌سازی سند با وضعیت «${target.status}» وجود ندارد.`);
    }
    target.status = 'posted';
    target.approvedBy = actorName(actor);
    target.approvedAt = nowIso;
    target.version += 1;
    target.changeHistory = nextHistory;
    if (v.voucherType === 'opening') {
      const pc = await getPeriodControl(branchId, periodId);
      pc.openingBalanceVoucherId = voucherId;
      pc.openingBalanceVerified = true;
      pc.openingBalanceVerifiedBy = actorName(actor);
      pc.openingBalanceVerifiedAt = nowIso;
      if (pc.historyTransferMode === 'unset') pc.historyTransferMode = 'opening_balance';
    }
  } else {
    const ownTx = !txClient;
    const client = txClient || (await pool.connect());
    try {
      if (ownTx) await client.query('BEGIN');
      // Row-level lock prevents concurrent void/reject/post race conditions
      const lockRes = await client.query<{ status: string }>(
        `SELECT status FROM acc_journal_vouchers WHERE id = $1 AND branch_id = $2 FOR UPDATE`,
        [voucherId, branchId]
      );
      if (lockRes.rows.length === 0) {
        throw new Error('سند حسابداری یافت نشد.');
      }
      const lockedStatus = String(lockRes.rows[0].status || '');
      if (lockedStatus === 'posted') {
        if (ownTx) await client.query('COMMIT');
        return (await getJournalVoucherById(branchId, periodId, voucherId, { txClient }))!;
      }
      if (!['draft', 'pending_approval'].includes(lockedStatus)) {
        throw new Error(`امکان قطعی‌سازی سند با وضعیت «${lockedStatus}» وجود ندارد.`);
      }

      const updRes = await client.query(
        `UPDATE acc_journal_vouchers
         SET status = 'posted', approved_by = $1, approved_at = NOW(),
             version = version + 1, change_history = $2::jsonb
         WHERE id = $3 AND branch_id = $4 AND status IN ('draft', 'pending_approval')`,
        [actorName(actor), JSON.stringify(nextHistory), voucherId, branchId]
      );
      if ((updRes.rowCount || 0) === 0) {
        throw new Error('وضعیت سند هم‌زمان تغییر کرده است و امکان قطعی‌سازی آن وجود ندارد.');
      }

      if (v.voucherType === 'opening') {
        await client.query(
          `UPDATE acc_period_controls
           SET opening_balance_voucher_id = $1,
               opening_balance_verified = TRUE,
               opening_balance_verified_by = $2,
               opening_balance_verified_at = NOW(),
               history_transfer_mode = CASE WHEN history_transfer_mode = 'unset' THEN 'opening_balance' ELSE history_transfer_mode END,
               updated_at = NOW()
           WHERE branch_id = $3 AND period_id = $4`,
          [voucherId, actorName(actor), branchId, periodId]
        );
      }
      if (ownTx) await client.query('COMMIT');
    } catch (err) {
      if (ownTx) await client.query('ROLLBACK');
      throw err;
    } finally {
      if (ownTx) client.release();
    }
  }

  if (!txClient) {
    await logAccountingAudit({
      branchId,
      periodId,
      entityType: 'journal_voucher',
      entityId: voucherId,
      action: 'post_voucher',
      actor,
      details: { voucherNo: v.voucherNo, totalDebit: v.totalDebit, voucherType: v.voucherType },
    });
  }

  return (await getJournalVoucherById(branchId, periodId, voucherId, { txClient }))!;
}

export async function rejectVoucher(
  branchId: string,
  periodId: string,
  voucherId: string,
  reason: string,
  actor: AuthUserLike
): Promise<AccJournalVoucher> {
  const cleanReason = clampStr(reason, 400);
  if (!cleanReason) throw new Error('ثبت علت رد سند الزامی است.');
  const v = await getJournalVoucherById(branchId, periodId, voucherId);
  if (!v) throw new Error('سند حسابداری یافت نشد.');
  if (!['draft', 'pending_approval'].includes(v.status)) {
    throw new Error('فقط اسناد پیش‌نویس یا آماده تأیید قابل رد کردن هستند.');
  }
  const nowIso = new Date().toISOString();
  const nextHistory = [
    ...v.changeHistory,
    { version: v.version + 1, action: 'reject', actor: actorName(actor), at: nowIso, note: cleanReason },
  ];
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const target = localStore.vouchers.find((x) => x.id === voucherId)!;
    target.status = 'rejected';
    target.rejectedBy = actorName(actor);
    target.rejectedAt = nowIso;
    target.rejectionReason = cleanReason;
    target.version += 1;
    target.changeHistory = nextHistory;
  } else {
    await pool.query(
      `UPDATE acc_journal_vouchers
       SET status = 'rejected', rejected_by = $1, rejected_at = NOW(),
           rejection_reason = $2, version = version + 1, change_history = $3::jsonb
       WHERE id = $4 AND branch_id = $5`,
      [actorName(actor), cleanReason, JSON.stringify(nextHistory), voucherId, branchId]
    );
  }
  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'journal_voucher',
    entityId: voucherId,
    action: 'reject_voucher',
    actor,
    details: { voucherNo: v.voucherNo, reason: cleanReason },
  });
  return (await getJournalVoucherById(branchId, periodId, voucherId))!;
}

export async function voidUnpostedVoucher(
  branchId: string,
  periodId: string,
  voucherId: string,
  reason: string,
  actor: AuthUserLike
): Promise<AccJournalVoucher> {
  const cleanReason = clampStr(reason, 400);
  if (!cleanReason) throw new Error('ثبت علت ابطال سند الزامی است.');
  const v = await getJournalVoucherById(branchId, periodId, voucherId);
  if (!v) throw new Error('سند حسابداری یافت نشد.');
  if (v.status === 'posted' || v.status === 'reversed') {
    throw new Error('سند قطعی هرگز حذف یا ابطال مستقیم نمی‌شود؛ برای اصلاح باید «سند برگشتی» صادر کنید.');
  }
  const nowIso = new Date().toISOString();
  const nextHistory = [
    ...v.changeHistory,
    { version: v.version + 1, action: 'void_unposted', actor: actorName(actor), at: nowIso, note: cleanReason },
  ];
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const target = localStore.vouchers.find((x) => x.id === voucherId)!;
    target.status = 'voided';
    target.voidedBy = actorName(actor);
    target.voidedAt = nowIso;
    target.voidReason = cleanReason;
    target.version += 1;
    target.changeHistory = nextHistory;
  } else {
    await pool.query(
      `UPDATE acc_journal_vouchers
       SET status = 'voided', voided_by = $1, voided_at = NOW(),
           void_reason = $2, version = version + 1, change_history = $3::jsonb
       WHERE id = $4 AND branch_id = $5`,
      [actorName(actor), cleanReason, JSON.stringify(nextHistory), voucherId, branchId]
    );
  }
  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'journal_voucher',
    entityId: voucherId,
    action: 'void_unposted_voucher',
    actor,
    details: { voucherNo: v.voucherNo, reason: cleanReason },
  });
  return (await getJournalVoucherById(branchId, periodId, voucherId))!;
}

/**
 * Criterion #11: Non-finalized manual drafts (`draft` or `rejected` with `sourceSystem === 'erp_manual'`)
 * may be physically deleted without reusing sequence numbers. Posted/reversed/subsystem vouchers are strictly blocked.
 */
export async function deleteDraftVoucher(
  branchId: string,
  periodId: string,
  voucherId: string,
  reason: string,
  actor: AuthUserLike
): Promise<{ deletedId: string; voucherNo: number }> {
  const cleanReason = clampStr(reason || 'حذف پیش‌نویس سند غیرقطعی', 400);
  const v = await getJournalVoucherById(branchId, periodId, voucherId);
  if (!v) throw new Error('سند حسابداری یافت نشد.');
  if (v.status === 'posted' || v.status === 'reversed') {
    throw new Error('سند قطعی هرگز قابل حذف فیزیکی نیست؛ برای اصلاح باید «سند برگشتی» صادر کنید.');
  }
  if (!['draft', 'rejected'].includes(v.status)) {
    throw new Error('فقط اسناد غیرقطعی در وضعیت پیش‌نویس یا برگشت‌خورده قابل حذف هستند.');
  }
  if (v.sourceSystem !== 'erp' || Boolean(v.sourceKey)) {
    throw new Error(
      'سند صادرشده از زیرسیستم‌های عملیاتی قابل حذف در حسابداری نیست؛ لطفاً سند مبدا را در زیرسیستم مربوطه اصلاح یا ابطال کنید.'
    );
  }

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const idx = localStore.vouchers.findIndex((x) => x.id === voucherId && x.branchId === branchId);
    if (idx >= 0) localStore.vouchers.splice(idx, 1);
    const remainingMax = localStore.vouchers
      .filter((x) => x.branchId === branchId && x.periodId === periodId)
      .reduce((acc, x) => Math.max(acc, Number(x.voucherNo || 0)), 0);
    if (v.voucherNo > remainingMax) {
      localStore.sequences.set(`${branchId}::${periodId}::journal`, remainingMax);
      try {
        const { rewindDocSequenceOnDelete } = await import('./erpSuiteRepo.ts');
        await rewindDocSequenceOnDelete(
          branchId,
          periodId,
          { docType: 'journal_voucher', remainingMax, deletedSeq: v.voucherNo },
          actor
        );
      } catch {
        // non-fatal
      }
    }
  } else {
    const client = await pool.connect();
    let remainingMax = 0;
    try {
      await client.query('BEGIN');
      const delRes = await client.query(
        `DELETE FROM acc_journal_vouchers WHERE id = $1 AND branch_id = $2 AND period_id = $3 AND status IN ('draft', 'rejected')`,
        [voucherId, branchId, periodId]
      );
      if (!delRes.rowCount) {
        throw new Error('سند حسابداری در وضعیت قابل حذف (پیش‌نویس یا ردشده) یافت نشد.');
      }

      const maxRes = await client.query<{ m: number }>(
        `SELECT COALESCE(MAX(voucher_no), 0)::int AS m FROM acc_journal_vouchers WHERE branch_id = $1 AND period_id = $2`,
        [branchId, periodId]
      );
      remainingMax = Number(maxRes.rows[0]?.m || 0);

      if (v.voucherNo > remainingMax) {
        const spAccSeq = 'sp_del_jv_acc_seq';
        await client.query(`SAVEPOINT ${spAccSeq}`);
        try {
          await client.query(
            `INSERT INTO acc_voucher_sequences (branch_id, period_id, seq_key, last_number, updated_at)
             VALUES ($1, $2, 'journal', $3, NOW())
             ON CONFLICT (branch_id, period_id, seq_key) DO UPDATE SET
               last_number = LEAST(acc_voucher_sequences.last_number, EXCLUDED.last_number),
               updated_at = NOW()`,
            [branchId, periodId, remainingMax]
          );
          await client.query(`RELEASE SAVEPOINT ${spAccSeq}`);
        } catch {
          await client.query(`ROLLBACK TO SAVEPOINT ${spAccSeq}`).catch(() => undefined);
          await client.query(`RELEASE SAVEPOINT ${spAccSeq}`).catch(() => undefined);
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    if (v.voucherNo > remainingMax) {
      try {
        const { rewindDocSequenceOnDelete } = await import('./erpSuiteRepo.ts');
        await rewindDocSequenceOnDelete(
          branchId,
          periodId,
          { docType: 'journal_voucher', remainingMax, deletedSeq: v.voucherNo },
          actor
        );
      } catch {
        // non-fatal
      }
    }
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'journal_voucher',
    entityId: voucherId,
    action: 'delete_draft_voucher',
    actor,
    details: { voucherNo: v.voucherNo, status: v.status, reason: cleanReason, totalDebit: v.totalDebit },
  });

  return { deletedId: voucherId, voucherNo: v.voucherNo };
}

/**
 * Bulk voucher operations with independent per-voucher execution and per-row success/error reporting.
 */
export async function bulkProcessJournalVouchers(
  branchId: string,
  periodId: string,
  ids: string[],
  action: 'submit' | 'approve' | 'delete',
  actor: AuthUserLike,
  reason?: string
): Promise<{
  action: string;
  totalRequested: number;
  succeeded: number;
  failed: number;
  results: Array<{ id: string; docNo?: string; ok: boolean; error?: string }>;
}> {
  const uniqueIds = Array.from(new Set((ids || []).map((x) => String(x || '').trim()).filter(Boolean)));
  const results: Array<{ id: string; docNo?: string; ok: boolean; error?: string }> = [];

  for (const id of uniqueIds) {
    const v = await getJournalVoucherById(branchId, periodId, id);
    const docNo = v ? `#${v.voucherNo}` : id;
    try {
      if (!v) throw new Error('سند یافت نشد.');
      if (action === 'submit') {
        await submitVoucherForApproval(branchId, periodId, id, actor);
      } else if (action === 'approve') {
        if (v.status === 'draft') {
          await submitVoucherForApproval(branchId, periodId, id, actor);
        }
        await approveAndPostVoucher(branchId, periodId, id, actor);
      } else if (action === 'delete') {
        await deleteDraftVoucher(branchId, periodId, id, reason || 'حذف گروهی پیش‌نویس‌های غیرقطعی', actor);
      } else {
        throw new Error('عملیات گروهی نامعتبر است.');
      }
      results.push({ id, docNo, ok: true });
    } catch (err: any) {
      results.push({ id, docNo, ok: false, error: err?.message || 'خطا در اجرای عملیات روی سند' });
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  return {
    action,
    totalRequested: uniqueIds.length,
    succeeded,
    failed: results.length - succeeded,
    results,
  };
}

let localDepreciationRollbackHook: ((branchId: string, periodId: string, voucherId: string) => void) | null = null;
export function registerLocalDepreciationRollbackHook(
  fn: (branchId: string, periodId: string, voucherId: string) => void
) {
  localDepreciationRollbackHook = fn;
}

export async function reversePostedVoucher(
  branchId: string,
  periodId: string,
  voucherId: string,
  reason: string,
  reversalDate: string | undefined,
  actor: AuthUserLike,
  options?: { allowSystemLinkedReversal?: boolean }
): Promise<{ original: AccJournalVoucher; reversal: AccJournalVoucher }> {
  const cleanReason = clampStr(reason, 400);
  if (!cleanReason) throw new Error('ثبت علت صدور سند برگشتی الزامی است.');

  const orig = await getJournalVoucherById(branchId, periodId, voucherId);
  if (!orig) throw new Error('سند حسابداری یافت نشد.');
  if (orig.status !== 'posted') {
    throw new Error('فقط اسناد قطعی (تأییدشده) قابل صدور سند برگشتی هستند.');
  }
  if (orig.reversedByVoucherId) {
    throw new Error('برای این سند قبلاً سند برگشتی صادر شده است.');
  }

  // Prevent direct manual reversal of vouchers owned by sub-modules unless explicitly invoked by that module
  const isSystemLinked =
    ['expense_voucher', 'expense_settlement', 'depreciation_run', 'monthly_cogs_closeout'].includes(
      String(orig.sourceType || '')
    ) && !options?.allowSystemLinkedReversal;
  if (isSystemLinked && !isAdminUser(actor)) {
    throw new Error(
      `این سند (${orig.sourceType}) توسط زیرسیستم مرجع صادر شده است و باید از همان بخش برگشت یا ابطال شود.`
    );
  }

  const revDate = normalizeAccountingJalaliDate(reversalDate || orig.effectiveDate);
  await assertPeriodAndMonthUnlocked(branchId, periodId, revDate, 'reversal', actor);

  const reversedLines = orig.lines.map((ln) => ({
    accountId: ln.accountId,
    subledgerId: ln.subledgerId,
    costCenter: ln.costCenter,
    projectCode: ln.projectCode,
    warehouseId: ln.warehouseId,
    itemId: ln.itemId,
    description: `برگشت ردیف سند #${orig.voucherNo}: ${ln.description}`,
    debit: ln.credit,
    credit: ln.debit,
    sourceLineId: ln.id,
  }));

  const { pg, pool } = await getBranchAccountingPool(branchId);
  let postedRev: AccJournalVoucher;

  if (!pg || !pool) {
    const { voucher: createdRev } = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: revDate,
        effectiveDate: revDate,
        voucherType: 'reversal',
        description: `سند برگشتی بابت سند شماره ${orig.voucherNo} — علت: ${cleanReason}`,
        referenceNo: orig.referenceNo,
        sourceSystem: 'erp',
        sourceType: 'reversal',
        sourceDocumentId: orig.id,
        sourceKey: buildStableSourceKey({
          sourceSystem: 'erp',
          branchId,
          periodId,
          sourceType: 'reversal',
          sourceDocumentId: orig.id,
        }),
        reversesVoucherId: orig.id,
        submitForApproval: true,
        lines: reversedLines,
      },
      actor
    );

    postedRev = await approveAndPostVoucher(branchId, periodId, createdRev.id, actor, {
      allowSameUserSystemPost: true,
    });

    const nowIso = new Date().toISOString();
    const origHist = [
      ...orig.changeHistory,
      {
        version: orig.version + 1,
        action: 'reversed_by_voucher',
        actor: actorName(actor),
        at: nowIso,
        note: `برگشت با سند #${postedRev.voucherNo}: ${cleanReason}`,
      },
    ];
    const target = localStore.vouchers.find((x) => x.id === orig.id)!;
    target.status = 'reversed';
    target.reversedByVoucherId = postedRev.id;
    target.version += 1;
    target.changeHistory = origHist;
    if (orig.sourceType === 'depreciation_run' && localDepreciationRollbackHook) {
      localDepreciationRollbackHook(branchId, periodId, orig.id);
    }
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Lock the original voucher row so two concurrent reversals cannot both execute
      const lockOrig = await client.query<{ status: string; reversed_by_voucher_id: string | null }>(
        `SELECT status, reversed_by_voucher_id
         FROM acc_journal_vouchers
         WHERE id = $1 AND branch_id = $2
         FOR UPDATE`,
        [orig.id, branchId]
      );
      if (lockOrig.rows.length === 0) {
        throw new Error('سند حسابداری یافت نشد.');
      }
      if (lockOrig.rows[0].status !== 'posted') {
        throw new Error('فقط اسناد قطعی (تأییدشده) قابل صدور سند برگشتی هستند.');
      }
      if (lockOrig.rows[0].reversed_by_voucher_id) {
        throw new Error('برای این سند قبلاً سند برگشتی صادر شده است.');
      }

      const { voucher: createdRev } = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: revDate,
          effectiveDate: revDate,
          voucherType: 'reversal',
          description: `سند برگشتی بابت سند شماره ${orig.voucherNo} — علت: ${cleanReason}`,
          referenceNo: orig.referenceNo,
          sourceSystem: 'erp',
          sourceType: 'reversal',
          sourceDocumentId: orig.id,
          sourceKey: buildStableSourceKey({
            sourceSystem: 'erp',
            branchId,
            periodId,
            sourceType: 'reversal',
            sourceDocumentId: orig.id,
          }),
          reversesVoucherId: orig.id,
          submitForApproval: true,
          lines: reversedLines,
        },
        actor,
        { txClient: client }
      );

      postedRev = await approveAndPostVoucher(branchId, periodId, createdRev.id, actor, {
        allowSameUserSystemPost: true,
        txClient: client,
      });

      const nowIso = new Date().toISOString();
      const origHist = [
        ...orig.changeHistory,
        {
          version: orig.version + 1,
          action: 'reversed_by_voucher',
          actor: actorName(actor),
          at: nowIso,
          note: `برگشت با سند #${postedRev.voucherNo}: ${cleanReason}`,
        },
      ];

      const origUpd = await client.query(
        `UPDATE acc_journal_vouchers
         SET status = 'reversed', reversed_by_voucher_id = $1, version = version + 1, change_history = $2::jsonb
         WHERE id = $3 AND branch_id = $4 AND status = 'posted' AND reversed_by_voucher_id IS NULL`,
        [postedRev.id, JSON.stringify(origHist), orig.id, branchId]
      );
      if ((origUpd.rowCount || 0) === 0) {
        throw new Error('وضعیت سند اصلی هم‌زمان تغییر کرده است و عملیات برگشت لغو شد.');
      }

      // Roll back depreciation run rows & accumulated depreciation atomically with the reversal
      if (orig.sourceType === 'depreciation_run') {
        const depRuns = await client.query<{ asset_id: string; depreciation_amount: number }>(
          `DELETE FROM acc_depreciation_runs
           WHERE branch_id = $1 AND period_id = $2 AND journal_voucher_id = $3
           RETURNING asset_id, depreciation_amount`,
          [branchId, periodId, orig.id]
        );
        for (const dr of depRuns.rows) {
          const amt = roundRial(dr.depreciation_amount);
          await client.query(
            `UPDATE acc_fixed_assets
             SET accumulated_depreciation = GREATEST(0, accumulated_depreciation - $1),
                 status = CASE
                   WHEN status = 'fully_depreciated' AND GREATEST(0, accumulated_depreciation - $1) < (acquisition_cost - salvage_value)
                     THEN 'active'
                   ELSE status
                 END,
                 updated_at = NOW()
             WHERE id = $2 AND branch_id = $3`,
            [amt, dr.asset_id, branchId]
          );
          await client.query(
            `INSERT INTO acc_fixed_asset_events (
               id, branch_id, asset_id, event_type, event_date, amount_rial,
               voucher_id, voucher_no, description, created_by, created_at
             ) VALUES ($1,$2,$3,'depreciation',$4,$5,$6,$7,$8,$9,NOW())`,
            [
              `fae_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
              branchId,
              dr.asset_id,
              revDate,
              -amt,
              postedRev.id,
              String(postedRev.voucherNo),
              `برگشت سند استهلاک #${orig.voucherNo}: ${cleanReason}`,
              actor.fullName || actor.username || 'system',
            ]
          );
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'journal_voucher',
    entityId: orig.id,
    action: 'reverse_voucher',
    actor,
    details: { originalVoucherNo: orig.voucherNo, reversalVoucherNo: postedRev.voucherNo, reason: cleanReason },
  });

  return {
    original: (await getJournalVoucherById(branchId, periodId, orig.id))!,
    reversal: postedRev,
  };
}

// ============================================================================
// 7. Financial Reports (Computed Strictly From Posted & Reversed GL Lines)
// ============================================================================

function getEffectivePostedVouchers(
  allVouchers: AccJournalVoucher[],
  filters?: { dateFrom?: string; dateTo?: string; costCenter?: string; sourceSystem?: string }
): AccJournalVoucher[] {
  const df = filters?.dateFrom ? normalizeAccountingJalaliDate(filters.dateFrom) : '';
  const dt = filters?.dateTo ? normalizeAccountingJalaliDate(filters.dateTo) : '';
  return allVouchers
    .filter((v) => v.status === 'posted' || v.status === 'reversed')
    .filter((v) => (!df || v.effectiveDate >= df) && (!dt || v.effectiveDate <= dt))
    .filter((v) => !filters?.sourceSystem || filters.sourceSystem === 'all' || v.sourceSystem === filters.sourceSystem)
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.voucherNo - b.voucherNo);
}

export async function getJournalBook(
  branchId: string,
  periodId: string,
  filters?: { dateFrom?: string; dateTo?: string; accountId?: string; subledgerId?: string; costCenter?: string; sourceSystem?: string }
) {
  const all = await listJournalVouchers(branchId, periodId);
  const posted = getEffectivePostedVouchers(all, filters);
  const rows: Array<{
    voucherId: string;
    voucherNo: number;
    effectiveDate: string;
    voucherType: AccVoucherType;
    voucherStatus: AccVoucherStatus;
    sourceSystem: AccSourceSystem;
    lineNo: number;
    accountId: string;
    accountCode: string;
    accountTitle: string;
    subledgerId: string | null;
    subledgerTitle: string | null;
    costCenter: string | null;
    description: string;
    debit: number;
    credit: number;
  }> = [];

  for (const v of posted) {
    for (const ln of v.lines) {
      if (filters?.accountId && ln.accountId !== filters.accountId) continue;
      if (filters?.subledgerId && ln.subledgerId !== filters.subledgerId) continue;
      if (filters?.costCenter && (ln.costCenter || '') !== filters.costCenter) continue;
      rows.push({
        voucherId: v.id,
        voucherNo: v.voucherNo,
        effectiveDate: v.effectiveDate,
        voucherType: v.voucherType,
        voucherStatus: v.status,
        sourceSystem: v.sourceSystem,
        lineNo: ln.lineNo,
        accountId: ln.accountId,
        accountCode: ln.accountCode || '',
        accountTitle: ln.accountTitle || '',
        subledgerId: ln.subledgerId || null,
        subledgerTitle: ln.subledgerTitle || null,
        costCenter: ln.costCenter || null,
        description: ln.description || v.description,
        debit: ln.debit,
        credit: ln.credit,
      });
    }
  }

  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);
  return { rows, totalDebit, totalCredit, voucherCount: posted.length };
}

export async function getGeneralLedger(
  branchId: string,
  periodId: string,
  filters: { accountId?: string; subledgerId?: string; dateFrom?: string; dateTo?: string; costCenter?: string }
) {
  const [accounts, allVouchers, book] = await Promise.all([
    listAccounts(branchId),
    listJournalVouchers(branchId, periodId),
    getJournalBook(branchId, periodId, filters),
  ]);
  const acc = filters.accountId ? accounts.find((a) => a.id === filters.accountId) : null;

  // Compute opening balance strictly prior to dateFrom (plus opening vouchers on/before dateTo when dateFrom is set)
  let openingNet = 0;
  if (filters.dateFrom) {
    const priorVouchers = allVouchers.filter(
      (v) =>
        (v.status === 'posted' || v.status === 'reversed') &&
        v.effectiveDate < filters.dateFrom!
    );
    for (const v of priorVouchers) {
      for (const ln of v.lines) {
        if (filters.accountId && ln.accountId !== filters.accountId) continue;
        if (filters.subledgerId && (ln.subledgerId || '') !== filters.subledgerId) continue;
        if (filters.costCenter && (ln.costCenter || '') !== filters.costCenter) continue;
        openingNet += ln.debit - ln.credit;
      }
    }
  }

  let running = openingNet;
  const entries = book.rows.map((r) => {
    running += r.debit - r.credit;
    return {
      ...r,
      runningBalance: Math.abs(running),
      runningNature: running > 0 ? ('debit' as const) : running < 0 ? ('credit' as const) : ('zero' as const),
    };
  });
  return {
    account: acc || null,
    openingBalance: Math.abs(openingNet),
    openingNature: openingNet > 0 ? ('debit' as const) : openingNet < 0 ? ('credit' as const) : ('zero' as const),
    entries,
    totalDebit: book.totalDebit,
    totalCredit: book.totalCredit,
    endingBalance: Math.abs(running),
    endingNature: running > 0 ? ('debit' as const) : running < 0 ? ('credit' as const) : ('zero' as const),
  };
}

export async function getTrialBalance(
  branchId: string,
  periodId: string,
  filters?: { dateFrom?: string; dateTo?: string; costCenter?: string; sourceSystem?: string }
) {
  const [accounts, allVouchers] = await Promise.all([
    listAccounts(branchId),
    listJournalVouchers(branchId, periodId),
  ]);
  // Include all posted/reversed vouchers up to dateTo so prior balances strictly before dateFrom
  // carry forward into openingDebit/openingCredit (matching getGeneralLedger).
  const normFrom = filters?.dateFrom ? normalizeAccountingJalaliDate(filters.dateFrom) : '';
  const posted = getEffectivePostedVouchers(allVouchers, {
    dateTo: filters?.dateTo,
    sourceSystem: filters?.sourceSystem,
  });

  const map = new Map<
    string,
    {
      accountId: string;
      code: string;
      title: string;
      level: AccountLevel;
      category: AccountCategory;
      nature: AccountNature;
      openingDebit: number;
      openingCredit: number;
      periodDebit: number;
      periodCredit: number;
      totalDebit: number;
      totalCredit: number;
      endingDebit: number;
      endingCredit: number;
    }
  >();

  for (const acc of accounts) {
    if (!acc.isPostable) continue;
    map.set(acc.id, {
      accountId: acc.id,
      code: acc.code,
      title: acc.title,
      level: acc.level,
      category: acc.category,
      nature: acc.nature,
      openingDebit: 0,
      openingCredit: 0,
      periodDebit: 0,
      periodCredit: 0,
      totalDebit: 0,
      totalCredit: 0,
      endingDebit: 0,
      endingCredit: 0,
    });
  }

  for (const v of posted) {
    const isPriorOrOpening = v.voucherType === 'opening' || Boolean(normFrom && v.effectiveDate < normFrom);
    for (const ln of v.lines) {
      if (filters?.costCenter && (ln.costCenter || '') !== filters.costCenter) continue;
      const row = map.get(ln.accountId);
      if (!row) continue;
      if (isPriorOrOpening) {
        row.openingDebit += ln.debit;
        row.openingCredit += ln.credit;
      } else {
        row.periodDebit += ln.debit;
        row.periodCredit += ln.credit;
      }
      row.totalDebit += ln.debit;
      row.totalCredit += ln.credit;
    }
  }

  const rows = Array.from(map.values())
    .filter((r) => r.totalDebit > 0 || r.totalCredit > 0)
    .map((r) => {
      const net = r.totalDebit - r.totalCredit;
      return {
        ...r,
        endingDebit: net > 0 ? net : 0,
        endingCredit: net < 0 ? Math.abs(net) : 0,
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));

  const totals = rows.reduce(
    (acc, r) => {
      acc.openingDebit += r.openingDebit;
      acc.openingCredit += r.openingCredit;
      acc.periodDebit += r.periodDebit;
      acc.periodCredit += r.periodCredit;
      acc.totalDebit += r.totalDebit;
      acc.totalCredit += r.totalCredit;
      acc.endingDebit += r.endingDebit;
      acc.endingCredit += r.endingCredit;
      return acc;
    },
    {
      openingDebit: 0,
      openingCredit: 0,
      periodDebit: 0,
      periodCredit: 0,
      totalDebit: 0,
      totalCredit: 0,
      endingDebit: 0,
      endingCredit: 0,
    }
  );

  return {
    rows,
    totals,
    isBalanced: totals.totalDebit === totals.totalCredit && totals.endingDebit === totals.endingCredit,
  };
}

export async function getFinancialStatements(
  branchId: string,
  periodId: string,
  filters?: { dateFrom?: string; dateTo?: string }
) {
  const [tb, accounts, allVouchers] = await Promise.all([
    getTrialBalance(branchId, periodId, filters),
    listAccounts(branchId),
    listJournalVouchers(branchId, periodId),
  ]);

  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const signedBalance = (r: (typeof tb.rows)[number]) =>
    r.nature === 'debit' ? r.endingDebit - r.endingCredit : r.endingCredit - r.endingDebit;

  const revenueItems = tb.rows
    .filter((r) => r.category === 'revenue')
    .map((r) => ({
      accountId: r.accountId,
      code: r.code,
      title: r.title,
      amount: r.endingCredit - r.endingDebit, // credit positive, returns/discounts negative
    }));
  const netRevenue = revenueItems.reduce((s, x) => s + x.amount, 0);

  const cogsItems = tb.rows
    .filter((r) => r.category === 'cogs')
    .map((r) => ({
      accountId: r.accountId,
      code: r.code,
      title: r.title,
      amount: r.endingDebit - r.endingCredit,
    }));
  const totalCogs = cogsItems.reduce((s, x) => s + x.amount, 0);
  const grossProfit = netRevenue - totalCogs;

  const expenseItems = tb.rows
    .filter((r) => r.category === 'expense')
    .map((r) => ({
      accountId: r.accountId,
      code: r.code,
      title: r.title,
      amount: r.endingDebit - r.endingCredit, // debit positive, returns of expense negative
    }));
  const totalExpenses = expenseItems.reduce((s, x) => s + x.amount, 0);
  const netIncome = grossProfit - totalExpenses;

  const assetItems = tb.rows
    .filter((r) => r.category === 'asset')
    .map((r) => ({
      accountId: r.accountId,
      code: r.code,
      title: r.title,
      amount: r.endingDebit - r.endingCredit,
    }));
  const totalAssets = assetItems.reduce((s, x) => s + x.amount, 0);

  const liabilityItems = tb.rows
    .filter((r) => r.category === 'liability')
    .map((r) => ({
      accountId: r.accountId,
      code: r.code,
      title: r.title,
      amount: r.endingCredit - r.endingDebit,
    }));
  const totalLiabilities = liabilityItems.reduce((s, x) => s + x.amount, 0);

  const equityItems = tb.rows
    .filter((r) => r.category === 'equity')
    .map((r) => ({
      accountId: r.accountId,
      code: r.code,
      title: r.title,
      amount: r.endingCredit - r.endingDebit,
    }));
  const totalEquityBeforeCurrentIncome = equityItems.reduce((s, x) => s + x.amount, 0);
  const totalEquityWithNetIncome = totalEquityBeforeCurrentIncome + netIncome;
  const totalLiabilitiesAndEquity = totalLiabilities + totalEquityWithNetIncome;

  // Cash Flow Statement derived directly from GL Cash/Bank/POS (11*) lines
  const isCashAccount = (acc?: AccAccount) =>
    Boolean(
      acc &&
        acc.category === 'asset' &&
        (acc.code.startsWith('11') ||
          acc.allowedSubledgerTypes.some((t) => t === 'cash' || t === 'bank' || t === 'pos'))
    );

  const normFrom = filters?.dateFrom ? normalizeAccountingJalaliDate(filters.dateFrom) : '';
  const posted = getEffectivePostedVouchers(allVouchers, {
    dateTo: filters?.dateTo,
  });
  let openingCash = 0;
  let operatingInflow = 0;
  let operatingOutflow = 0;
  let investingNet = 0;
  let financingNet = 0;

  for (const v of posted) {
    if (v.voucherType === 'closing') continue;
    let voucherCashDelta = 0;
    const counterpartCategories = new Set<AccountCategory>();
    let hasFixedAssetCounterpart = false;
    let hasLongTermDebtCounterpart = false;
    for (const ln of v.lines) {
      const acc = accMap.get(ln.accountId);
      if (isCashAccount(acc)) {
        voucherCashDelta += ln.debit - ln.credit;
      } else if (acc) {
        counterpartCategories.add(acc.category);
        if (acc.category === 'asset' && acc.code.startsWith('2')) {
          hasFixedAssetCounterpart = true;
        } else if (acc.category === 'liability' && (acc.code.startsWith('34') || acc.code.startsWith('35'))) {
          hasLongTermDebtCounterpart = true;
        }
      }
    }
    if (voucherCashDelta === 0) continue;
    const isOpeningOrPrior = v.voucherType === 'opening' || Boolean(normFrom && v.effectiveDate < normFrom);
    if (isOpeningOrPrior) {
      openingCash += voucherCashDelta;
    } else if (hasFixedAssetCounterpart) {
      investingNet += voucherCashDelta;
    } else if (counterpartCategories.has('equity') || hasLongTermDebtCounterpart) {
      financingNet += voucherCashDelta;
    } else {
      if (voucherCashDelta > 0) operatingInflow += voucherCashDelta;
      else operatingOutflow += Math.abs(voucherCashDelta);
    }
  }

  const operatingNet = operatingInflow - operatingOutflow;
  const netCashChange = operatingNet + investingNet + financingNet;
  const endingCash = openingCash + netCashChange;

  return {
    incomeStatement: {
      revenueItems,
      netRevenue,
      cogsItems,
      totalCogs,
      grossProfit,
      expenseItems,
      totalExpenses,
      netIncome,
    },
    balanceSheet: {
      assetItems,
      totalAssets,
      liabilityItems,
      totalLiabilities,
      equityItems,
      totalEquityBeforeCurrentIncome,
      currentPeriodNetIncome: netIncome,
      totalEquityWithNetIncome,
      totalLiabilitiesAndEquity,
      difference: totalAssets - totalLiabilitiesAndEquity,
      isBalanced: totalAssets === totalLiabilitiesAndEquity,
    },
    cashFlow: {
      openingCash,
      operatingInflow,
      operatingOutflow,
      operatingNet,
      investingNet,
      financingNet,
      netCashChange,
      endingCash,
    },
    meta: {
      signedHelperSample: signedBalance.name,
      trialBalanceBalanced: tb.isBalanced,
    },
  };
}

function jalaliApproxDays(dateStr: string): number {
  const norm = normalizeAccountingJalaliDate(dateStr);
  const m = norm.match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (!m) return 0;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  // Exact Iranian solar (Birashk 2820-year cycle) leap-year day count
  const epbase = y - (y >= 0 ? 474 : 473);
  const epyear = 474 + (((epbase % 2820) + 2820) % 2820);
  const leapDays = Math.floor((epyear * 682 - 110) / 2816);
  const daysBeforeMonth = mo <= 6 ? (mo - 1) * 31 : 186 + (mo - 7) * 30;
  return (
    d +
    daysBeforeMonth +
    (epyear - 1) * 365 +
    leapDays +
    Math.floor(epbase / 2820) * 1029983
  );
}

export async function getCounterpartySubledgerReport(
  branchId: string,
  periodId: string,
  filters?: { subledgerType?: 'customer' | 'supplier' | 'all'; asOfDate?: string }
) {
  const [subledgers, allVouchers] = await Promise.all([
    listSubledgers(branchId),
    listJournalVouchers(branchId, periodId),
  ]);
  const posted = getEffectivePostedVouchers(allVouchers, {
    dateTo: filters?.asOfDate,
  });
  const targetTypes =
    filters?.subledgerType && filters.subledgerType !== 'all'
      ? new Set([filters.subledgerType])
      : new Set(['customer', 'supplier']);
  const subMap = new Map(
    subledgers.filter((s) => targetTypes.has(s.subledgerType)).map((s) => [s.id, s])
  );

  const refDate = filters?.asOfDate
    ? normalizeAccountingJalaliDate(filters.asOfDate)
    : posted[posted.length - 1]?.effectiveDate || '1405/01/01';
  const refDays = jalaliApproxDays(refDate);

  const summaryMap = new Map<
    string,
    {
      subledgerId: string;
      code: string;
      title: string;
      subledgerType: AccSubledgerType;
      totalDebit: number;
      totalCredit: number;
      balance: number;
      balanceNature: 'debit' | 'credit' | 'zero';
      aging0to30: number;
      aging31to60: number;
      aging61to90: number;
      agingOver90: number;
      lineCount: number;
    }
  >();

  const openChargesMap = new Map<string, Array<{ ageDays: number; remaining: number }>>();
  const paymentsTotalMap = new Map<string, number>();

  for (const v of posted) {
    const ageDays = Math.max(0, refDays - jalaliApproxDays(v.effectiveDate));
    for (const ln of v.lines) {
      if (!ln.subledgerId) continue;
      const sub = subMap.get(ln.subledgerId);
      if (!sub) continue;
      const g = summaryMap.get(sub.id) || {
        subledgerId: sub.id,
        code: sub.code,
        title: sub.title,
        subledgerType: sub.subledgerType,
        totalDebit: 0,
        totalCredit: 0,
        balance: 0,
        balanceNature: 'zero' as const,
        aging0to30: 0,
        aging31to60: 0,
        aging61to90: 0,
        agingOver90: 0,
        lineCount: 0,
      };
      g.totalDebit += ln.debit;
      g.totalCredit += ln.credit;
      g.lineCount += 1;
      const signed = sub.subledgerType === 'customer' ? ln.debit - ln.credit : ln.credit - ln.debit;
      if (signed > 0) {
        const list = openChargesMap.get(sub.id) || [];
        list.push({ ageDays, remaining: signed });
        openChargesMap.set(sub.id, list);
      } else if (signed < 0) {
        paymentsTotalMap.set(sub.id, (paymentsTotalMap.get(sub.id) || 0) + Math.abs(signed));
      }
      summaryMap.set(sub.id, g);
    }
  }

  // FIFO aging: apply settlements against the oldest open charges first
  for (const [subId, g] of summaryMap.entries()) {
    const charges = (openChargesMap.get(subId) || []).sort((a, b) => b.ageDays - a.ageDays);
    let toOffset = paymentsTotalMap.get(subId) || 0;
    for (const ch of charges) {
      if (toOffset > 0) {
        const applied = Math.min(ch.remaining, toOffset);
        ch.remaining -= applied;
        toOffset -= applied;
      }
      if (ch.remaining <= 0) continue;
      if (ch.ageDays <= 30) g.aging0to30 += ch.remaining;
      else if (ch.ageDays <= 60) g.aging31to60 += ch.remaining;
      else if (ch.ageDays <= 90) g.aging61to90 += ch.remaining;
      else g.agingOver90 += ch.remaining;
    }
  }

  const items = Array.from(summaryMap.values())
    .map((g) => {
      const net = g.totalDebit - g.totalCredit;
      return {
        ...g,
        balance: Math.abs(net),
        balanceNature: net > 0 ? ('debit' as const) : net < 0 ? ('credit' as const) : ('zero' as const),
      };
    })
    .sort((a, b) => b.balance - a.balance);

  return { asOfDate: refDate, items };
}

// ============================================================================
// 8. Period Closing Checklist & Lock / Reopen
// ============================================================================

export async function getPeriodCloseChecklist(branchId: string, periodId: string) {
  const [ctrl, vouchers, expenses, tb, ownership] = await Promise.all([
    getPeriodControl(branchId, periodId),
    listJournalVouchers(branchId, periodId),
    listExpenseVouchers(branchId, periodId),
    getTrialBalance(branchId, periodId),
    listSourceOwnershipRules(branchId, periodId),
  ]);

  const unpostedVouchers = vouchers.filter((v) => ['draft', 'pending_approval'].includes(v.status));
  const unbalancedVouchers = vouchers.filter(
    (v) => !['voided', 'rejected'].includes(v.status) && v.totalDebit !== v.totalCredit
  );
  const unapprovedExpenses = expenses.filter((e) => ['draft', 'pending_approval'].includes(e.status));
  const unapprovedOwnership = ownership.filter((o) => o.status !== 'approved');

  const blockers: string[] = [];
  const warnings: string[] = [];

  if (unbalancedVouchers.length > 0) {
    blockers.push(`${unbalancedVouchers.length} سند نامتوازن در دوره وجود دارد.`);
  }
  if (!tb.isBalanced) {
    blockers.push('تراز آزمایشی دوره تراز نیست.');
  }
  if (unpostedVouchers.length > 0) {
    blockers.push(`${unpostedVouchers.length} سند در وضعیت پیش‌نویس یا در انتظار تأیید باقی مانده است.`);
  }
  if (unapprovedExpenses.length > 0) {
    warnings.push(`${unapprovedExpenses.length} سند هزینه واقعی هنوز تأیید و ثبت دفترکل نشده است.`);
  }
  if (unapprovedOwnership.length > 0) {
    warnings.push(`${unapprovedOwnership.length} ردیف از ماتریس منبع مرجع (Source Ownership) هنوز تأیید نشده است.`);
  }

  return {
    periodControl: ctrl,
    canClose: blockers.length === 0 && !ctrl.isPeriodClosed,
    blockers,
    warnings,
    stats: {
      totalVouchers: vouchers.length,
      postedVouchers: vouchers.filter((v) => v.status === 'posted').length,
      unpostedVouchersCount: unpostedVouchers.length,
      unbalancedVouchersCount: unbalancedVouchers.length,
      unapprovedExpensesCount: unapprovedExpenses.length,
      trialBalanceTotalDebit: tb.totals.totalDebit,
      trialBalanceTotalCredit: tb.totals.totalCredit,
      trialBalanceBalanced: tb.isBalanced,
    },
  };
}

export async function closeAccountingPeriod(
  branchId: string,
  periodId: string,
  actor: AuthUserLike
): Promise<AccPeriodControl> {
  const checklist = await getPeriodCloseChecklist(branchId, periodId);
  if (!checklist.canClose) {
    throw new Error(checklist.blockers[0] || 'شرایط بستن دوره مالی هنوز تکمیل نشده است.');
  }

  // Generate and post a balanced closing voucher zeroing P&L accounts (revenue, cogs, expense) into Retained Earnings (4202/4201)
  const [accounts, tb, allVouchers] = await Promise.all([
    listAccounts(branchId),
    getTrialBalance(branchId, periodId),
    listJournalVouchers(branchId, periodId),
  ]);
  const existingClosing = allVouchers.find((v) => v.voucherType === 'closing' && v.status === 'posted' && !v.reversedByVoucherId);
  let closingVoucherId: string | null = existingClosing?.id || null;

  if (!existingClosing) {
    const pnlRows = tb.rows.filter(
      (r) =>
        (r.category === 'revenue' || r.category === 'cogs' || r.category === 'expense') &&
        (r.endingDebit > 0 || r.endingCredit > 0)
    );
    if (pnlRows.length > 0) {
      const retainedAcc =
        accounts.find((a) => a.isPostable && a.code === '4202') ||
        accounts.find((a) => a.isPostable && a.code === '4201') ||
        accounts.find((a) => a.isPostable && a.category === 'equity');
      if (!retainedAcc) {
        throw new Error('حساب سود و زیان انباشته (4202/4201) برای صدور سند اختتامیه یافت نشد.');
      }
      const closingLines: Array<{ accountId: string; debit: number; credit: number; description: string }> = [];
      let netPnlCreditMinusDebit = 0;
      for (const r of pnlRows) {
        const netDr = r.endingDebit - r.endingCredit;
        if (netDr > 0) {
          // Debit-balance P&L account (expense/cogs) -> credit to zero
          closingLines.push({
            accountId: r.accountId,
            debit: 0,
            credit: netDr,
            description: `بستن حساب موقت ${r.code} ${r.title}`,
          });
          netPnlCreditMinusDebit -= netDr;
        } else if (netDr < 0) {
          const absCr = Math.abs(netDr);
          // Credit-balance P&L account (revenue) -> debit to zero
          closingLines.push({
            accountId: r.accountId,
            debit: absCr,
            credit: 0,
            description: `بستن حساب موقت ${r.code} ${r.title}`,
          });
          netPnlCreditMinusDebit += absCr;
        }
      }
      if (netPnlCreditMinusDebit > 0) {
        closingLines.push({
          accountId: retainedAcc.id,
          debit: 0,
          credit: netPnlCreditMinusDebit,
          description: `انتقال سود خالص دوره مالی ${periodId}`,
        });
      } else if (netPnlCreditMinusDebit < 0) {
        closingLines.push({
          accountId: retainedAcc.id,
          debit: Math.abs(netPnlCreditMinusDebit),
          credit: 0,
          description: `انتقال زیان خالص دوره مالی ${periodId}`,
        });
      }

      const lastVoucherDate = allVouchers
        .filter((v) => v.status === 'posted')
        .map((v) => v.effectiveDate)
        .sort()
        .pop();
      const tehranTodayParts = new Intl.DateTimeFormat('en-US-u-ca-persian', {
        timeZone: 'Asia/Tehran',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date());
      const jpYear = tehranTodayParts.find((p) => p.type === 'year')?.value || '1405';
      const jpMonth = tehranTodayParts.find((p) => p.type === 'month')?.value || '01';
      const jpDay = tehranTodayParts.find((p) => p.type === 'day')?.value || '01';
      const closeDate = lastVoucherDate || `${jpYear}/${jpMonth}/${jpDay}`;
      const { voucher: closeVoucher } = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: closeDate,
          effectiveDate: closeDate,
          voucherType: 'closing',
          description: `سند اختتامیه بستن حساب‌های موقت دوره مالی ${periodId}`,
          referenceNo: `CLOSE-${periodId}`,
          sourceSystem: 'erp',
          sourceType: 'period_closing',
          sourceDocumentId: periodId,
          sourceKey: `period_close:${branchId}:${periodId}`,
          lines: closingLines,
        },
        actor
      );
      const postedClose = await approveAndPostVoucher(branchId, periodId, closeVoucher.id, actor, {
        allowSameUserSystemPost: true,
      });
      closingVoucherId = postedClose.id;
    }
  }

  const nowIso = new Date().toISOString();
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const pc = await getPeriodControl(branchId, periodId);
    pc.isPeriodClosed = true;
    pc.closedBy = actorName(actor);
    pc.closedAt = nowIso;
    pc.updatedAt = nowIso;
    if (closingVoucherId) (pc as any).closingVoucherId = closingVoucherId;
  } else {
    try {
      await pool.query(
        `UPDATE acc_period_controls
         SET is_period_closed = TRUE, closed_by = $1, closed_at = NOW(), closing_voucher_id = $4, updated_at = NOW()
         WHERE branch_id = $2 AND period_id = $3`,
        [actorName(actor), branchId, periodId, closingVoucherId]
      );
    } catch (err: any) {
      if (err?.code !== '42703') throw err;
      await pool.query(
        `UPDATE acc_period_controls
         SET is_period_closed = TRUE, closed_by = $1, closed_at = NOW(), updated_at = NOW()
         WHERE branch_id = $2 AND period_id = $3`,
        [actorName(actor), branchId, periodId]
      );
    }
  }
  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'period_control',
    entityId: `pctrl-${branchId}-${periodId}`,
    action: 'close_period',
    actor,
    details: { ...checklist.stats, closingVoucherId },
  });
  return getPeriodControl(branchId, periodId);
}

export async function reopenAccountingPeriod(
  branchId: string,
  periodId: string,
  reason: string,
  actor: AuthUserLike
): Promise<AccPeriodControl> {
  if (!isAdminUser(actor)) {
    throw new Error('بازگشایی دوره مالی بسته‌شده فقط برای مدیر ارشد مجاز است.');
  }
  const cleanReason = clampStr(reason, 400);
  if (!cleanReason) throw new Error('ثبت علت بازگشایی دوره مالی الزامی است.');
  const nowIso = new Date().toISOString();
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const pc = await getPeriodControl(branchId, periodId);
    pc.isPeriodClosed = false;
    pc.reopenedReason = cleanReason;
    pc.updatedAt = nowIso;
  } else {
    await pool.query(
      `UPDATE acc_period_controls
       SET is_period_closed = FALSE, reopened_reason = $1, updated_at = NOW()
       WHERE branch_id = $2 AND period_id = $3`,
      [cleanReason, branchId, periodId]
    );
  }
  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'period_control',
    entityId: `pctrl-${branchId}-${periodId}`,
    action: 'reopen_period',
    actor,
    details: { reason: cleanReason },
  });
  return getPeriodControl(branchId, periodId);
}

// ============================================================================
// 9. Phase 2: Real Expense Ledger (دفتر هزینه واقعی - مجزا از PeriodOverhead)
// ============================================================================

function mapExpenseRow(r: any, lines: AccExpenseLine[]): AccExpenseVoucher {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    periodId: String(r.period_id),
    expenseNo: String(r.expense_no),
    invoiceNo: r.invoice_no ? String(r.invoice_no) : null,
    expenseDate: String(r.expense_date),
    effectiveDate: String(r.effective_date),
    counterpartyType: String(r.counterparty_type || 'supplier') as 'supplier' | 'personnel' | 'other',
    counterpartyId: r.counterparty_id ? String(r.counterparty_id) : null,
    counterpartyName: String(r.counterparty_name),
    counterpartySubledgerId: r.counterparty_subledger_id ? String(r.counterparty_subledger_id) : null,
    payableAccountId: r.payable_account_id ? String(r.payable_account_id) : null,
    paymentAccountId: r.payment_account_id ? String(r.payment_account_id) : null,
    paymentSubledgerId: r.payment_subledger_id ? String(r.payment_subledger_id) : null,
    taxAccountId: r.tax_account_id ? String(r.tax_account_id) : null,
    costCenter: r.cost_center ? String(r.cost_center) : null,
    description: String(r.description || ''),
    attachmentName: r.attachment_name ? String(r.attachment_name) : null,
    attachmentUrl: r.attachment_url ? String(r.attachment_url) : null,
    paymentMode: String(r.payment_mode || 'credit') as AccExpensePaymentMode,
    status: String(r.status || 'draft') as AccExpenseStatus,
    grossTotal: Number(r.gross_total) || 0,
    discountTotal: Number(r.discount_total) || 0,
    taxTotal: Number(r.tax_total) || 0,
    ancillaryTotal: Number(r.ancillary_total) || 0,
    netTotal: Number(r.net_total) || 0,
    paidAmount: Number(r.paid_amount) || 0,
    remainingAmount: Number(r.remaining_amount) || 0,
    linkedJournalVoucherId: r.linked_journal_voucher_id ? String(r.linked_journal_voucher_id) : null,
    linkedJournalVoucherNo: r.linked_journal_voucher_no ? Number(r.linked_journal_voucher_no) : null,
    paymentLinks: Array.isArray(r.payment_links) ? r.payment_links : [],
    sourceSystem: String(r.source_system || 'erp') as AccSourceSystem,
    sourceKey: r.source_key ? String(r.source_key) : null,
    createdBy: String(r.created_by),
    createdAt: new Date(r.created_at).toISOString(),
    approvedBy: r.approved_by ? String(r.approved_by) : null,
    approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
    rejectedBy: r.rejected_by ? String(r.rejected_by) : null,
    rejectedAt: r.rejected_at ? new Date(r.rejected_at).toISOString() : null,
    rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
    voidedBy: r.voided_by ? String(r.voided_by) : null,
    voidedAt: r.voided_at ? new Date(r.voided_at).toISOString() : null,
    voidReason: r.void_reason ? String(r.void_reason) : null,
    lines,
  };
}

export async function listExpenseVouchers(
  branchId: string,
  periodId: string,
  filters?: {
    status?: AccExpenseStatus | 'all';
    costCenter?: string;
    accountId?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
  }
): Promise<AccExpenseVoucher[]> {
  const [accounts, subledgers] = await Promise.all([
    listAccounts(branchId),
    listSubledgers(branchId),
  ]);
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const subMap = new Map(subledgers.map((s) => [s.id, s]));

  const hydrateExpLines = (lines: AccExpenseLine[]) =>
    lines.map((l) => ({
      ...l,
      accountCode: accMap.get(l.accountId)?.code || l.accountCode || '',
      accountTitle: accMap.get(l.accountId)?.title || l.accountTitle || '',
      subledgerTitle: l.subledgerId ? subMap.get(l.subledgerId)?.title || null : null,
    }));

  const { pg, pool } = await getBranchAccountingPool(branchId);
  let expenses: AccExpenseVoucher[];

  if (!pg || !pool) {
    expenses = localStore.expenses
      .filter((e) => e.branchId === branchId && e.periodId === periodId)
      .map((e) => ({ ...e, lines: hydrateExpLines(e.lines) }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } else {
    const { rows: eRows } = await pool.query(
      `SELECT * FROM acc_expense_vouchers WHERE branch_id = $1 AND period_id = $2 ORDER BY created_at DESC`,
      [branchId, periodId]
    );
    if (eRows.length === 0) return [];
    const ids = eRows.map((r) => String(r.id));
    const { rows: lRows } = await pool.query(
      `SELECT * FROM acc_expense_lines WHERE expense_id = ANY($1::text[]) ORDER BY expense_id, line_no ASC`,
      [ids]
    );
    const byExp = new Map<string, AccExpenseLine[]>();
    for (const lr of lRows) {
      const eid = String(lr.expense_id);
      const arr = byExp.get(eid) || [];
      arr.push({
        id: String(lr.id),
        expenseId: eid,
        lineNo: Number(lr.line_no),
        accountId: String(lr.account_id),
        subledgerId: lr.subledger_id ? String(lr.subledger_id) : null,
        costCenter: lr.cost_center ? String(lr.cost_center) : null,
        description: String(lr.description || ''),
        grossAmount: Number(lr.gross_amount) || 0,
        discountAmount: Number(lr.discount_amount) || 0,
        taxAmount: Number(lr.tax_amount) || 0,
        ancillaryAmount: Number(lr.ancillary_amount) || 0,
        netAmount: Number(lr.net_amount) || 0,
      });
      byExp.set(eid, arr);
    }
    expenses = eRows.map((er) => mapExpenseRow(er, hydrateExpLines(byExp.get(String(er.id)) || [])));
  }

  const df = filters?.dateFrom ? normalizeAccountingJalaliDate(filters.dateFrom) : '';
  const dt = filters?.dateTo ? normalizeAccountingJalaliDate(filters.dateTo) : '';
  const q = (filters?.search || '').trim().toLowerCase();

  return expenses.filter((e) => {
    if (filters?.status && filters.status !== 'all' && e.status !== filters.status) return false;
    if (filters?.costCenter && (e.costCenter || '') !== filters.costCenter) return false;
    if (filters?.accountId && !e.lines.some((l) => l.accountId === filters.accountId)) return false;
    if (df && e.expenseDate < df) return false;
    if (dt && e.expenseDate > dt) return false;
    if (q) {
      const hit =
        e.expenseNo.toLowerCase().includes(q) ||
        (e.invoiceNo || '').toLowerCase().includes(q) ||
        e.counterpartyName.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        e.lines.some((l) => (l.accountTitle || '').toLowerCase().includes(q) || l.description.toLowerCase().includes(q));
      if (!hit) return false;
    }
    return true;
  });
}

export async function buildExpenseJournalPreview(
  branchId: string,
  payload: {
    expenseDate: string;
    counterpartyName: string;
    counterpartySubledgerId?: string | null;
    payableAccountId?: string | null;
    paymentAccountId?: string | null;
    paymentSubledgerId?: string | null;
    taxAccountId?: string | null;
    paymentMode: AccExpensePaymentMode;
    initialPaidAmount?: number;
    description?: string;
    lines: Array<{
      accountId: string;
      subledgerId?: string | null;
      costCenter?: string | null;
      description?: string;
      grossAmount: number;
      discountAmount?: number;
      taxAmount?: number;
      ancillaryAmount?: number;
    }>;
  }
) {
  const [accounts, subledgers] = await Promise.all([
    listAccounts(branchId),
    listSubledgers(branchId),
  ]);
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const subMap = new Map(subledgers.map((s) => [s.id, s]));

  const defaultPayable = accounts.find((a) => a.code === '3101' && a.isPostable) || null;
  const defaultTax = accounts.find((a) => a.code === '1402' && a.isPostable) || null;
  const defaultCash = accounts.find((a) => a.code === '1101' && a.isPostable) || null;
  const defaultBank = accounts.find((a) => a.code === '1102' && a.isPostable) || null;
  const defaultChequePayable = accounts.find((a) => a.code === '3102' && a.isPostable) || null;

  const payableAccId = payload.payableAccountId || defaultPayable?.id || '';
  const taxAccId = payload.taxAccountId || defaultTax?.id || '';
  const paymentAccId =
    payload.paymentAccountId ||
    (payload.paymentMode === 'cash'
      ? defaultCash?.id
      : payload.paymentMode === 'cheque'
      ? defaultChequePayable?.id
      : defaultBank?.id) ||
    '';

  const previewLines: Array<{
    accountId: string;
    accountCode: string;
    accountTitle: string;
    subledgerId: string | null;
    subledgerTitle: string | null;
    costCenter: string | null;
    description: string;
    debit: number;
    credit: number;
  }> = [];

  let grossTotal = 0;
  let discountTotal = 0;
  let taxTotal = 0;
  let ancillaryTotal = 0;
  let netTotal = 0;

  for (const ln of payload.lines || []) {
    const calc = computeExpenseLineNet(ln);
    grossTotal += calc.grossAmount;
    discountTotal += calc.discountAmount;
    taxTotal += calc.taxAmount;
    ancillaryTotal += calc.ancillaryAmount;
    netTotal += calc.netAmount;

    // Expense base = gross - discount + ancillary (tax goes to input VAT account if tax > 0 and taxAccount exists; else included in expense)
    const expenseDebit =
      calc.taxAmount > 0 && taxAccId
        ? Math.max(0, calc.grossAmount - calc.discountAmount + calc.ancillaryAmount)
        : calc.netAmount;

    if (expenseDebit > 0) {
      const acc = accMap.get(ln.accountId);
      previewLines.push({
        accountId: ln.accountId,
        accountCode: acc?.code || '',
        accountTitle: acc?.title || 'حساب نامشخص',
        subledgerId: ln.subledgerId || null,
        subledgerTitle: ln.subledgerId ? subMap.get(ln.subledgerId)?.title || null : null,
        costCenter: ln.costCenter || null,
        description: clampStr(ln.description || payload.description || 'ثبت هزینه واقعی', 300),
        debit: expenseDebit,
        credit: 0,
      });
    }
  }

  if (taxTotal > 0 && taxAccId) {
    const taxAcc = accMap.get(taxAccId);
    previewLines.push({
      accountId: taxAccId,
      accountCode: taxAcc?.code || '',
      accountTitle: taxAcc?.title || 'مالیات ارزش افزوده خرید',
      subledgerId: null,
      subledgerTitle: null,
      costCenter: null,
      description: `مالیات/عوارض سند هزینه — ${payload.counterpartyName}`,
      debit: taxTotal,
      credit: 0,
    });
  }

  let paidNow = 0;
  if (payload.paymentMode === 'cash' || payload.paymentMode === 'bank' || payload.paymentMode === 'cheque') {
    paidNow = netTotal;
  } else if (payload.paymentMode === 'partial') {
    paidNow = Math.min(netTotal, Math.max(0, roundRial(payload.initialPaidAmount || 0)));
  } else {
    paidNow = 0;
  }
  const remainingCredit = Math.max(0, netTotal - paidNow);

  if (paidNow > 0) {
    const payAcc = accMap.get(paymentAccId);
    previewLines.push({
      accountId: paymentAccId,
      accountCode: payAcc?.code || '',
      accountTitle: payAcc?.title || 'حساب پرداخت (انتخاب نشده)',
      subledgerId: payload.paymentSubledgerId || null,
      subledgerTitle: payload.paymentSubledgerId ? subMap.get(payload.paymentSubledgerId)?.title || null : null,
      costCenter: null,
      description: `پرداخت مستقیم بابت هزینه — ${payload.counterpartyName}`,
      debit: 0,
      credit: paidNow,
    });
  }

  if (remainingCredit > 0) {
    const apAcc = accMap.get(payableAccId);
    previewLines.push({
      accountId: payableAccId,
      accountCode: apAcc?.code || '',
      accountTitle: apAcc?.title || 'حساب‌های پرداختنی (انتخاب نشده)',
      subledgerId: payload.counterpartySubledgerId || null,
      subledgerTitle: payload.counterpartySubledgerId ? subMap.get(payload.counterpartySubledgerId)?.title || null : null,
      costCenter: null,
      description: `بدهی هزینه به ${payload.counterpartyName}`,
      debit: 0,
      credit: remainingCredit,
    });
  }

  const validation = validateJournalLinesBalance(previewLines);
  const treasuryEffectFa =
    paidNow > 0
      ? payload.paymentMode === 'cheque'
        ? `مبلغ ${paidNow.toLocaleString('en-US')} ریال در اسناد پرداختنی (چک صادره) ثبت می‌شود و تا وصول چک مانده قطعی بانک را کاهش نمی‌دهد.`
        : `مبلغ ${paidNow.toLocaleString('en-US')} ریال از حساب نقد/بانک انتخاب‌شده کسر و بدون ثبت مجدد هزینه به خزانه‌داری متصل می‌شود.`
      : `بدون خروج وجه فوری از خزانه؛ مبلغ ${remainingCredit.toLocaleString('en-US')} ریال در حساب بستانکاران ثبت شده و هنگام تسویه بعدی فقط بدهی کاهش می‌یابد.`;

  return {
    totals: { grossTotal, discountTotal, taxTotal, ancillaryTotal, netTotal, paidNow, remainingCredit },
    lines: previewLines,
    validation,
    resolvedAccounts: { payableAccId, paymentAccId, taxAccId },
    treasuryEffectFa,
  };
}

export async function saveExpenseVoucher(
  branchId: string,
  periodId: string,
  payload: {
    id?: string;
    invoiceNo?: string | null;
    expenseDate: string;
    effectiveDate?: string;
    counterpartyType: 'supplier' | 'personnel' | 'other';
    counterpartyId?: string | null;
    counterpartyName: string;
    counterpartySubledgerId?: string | null;
    payableAccountId?: string | null;
    paymentAccountId?: string | null;
    paymentSubledgerId?: string | null;
    taxAccountId?: string | null;
    costCenter?: string | null;
    description: string;
    attachmentName?: string | null;
    attachmentUrl?: string | null;
    paymentMode: AccExpensePaymentMode;
    initialPaidAmount?: number;
    submitForApproval?: boolean;
    lines: Array<{
      accountId: string;
      subledgerId?: string | null;
      costCenter?: string | null;
      description?: string;
      grossAmount: number;
      discountAmount?: number;
      taxAmount?: number;
      ancillaryAmount?: number;
    }>;
  },
  actor: AuthUserLike
): Promise<AccExpenseVoucher> {
  const expenseDate = normalizeAccountingJalaliDate(payload.expenseDate);
  const effectiveDate = normalizeAccountingJalaliDate(payload.effectiveDate || payload.expenseDate);
  const counterpartyName = clampStr(payload.counterpartyName, 200);
  if (!expenseDate || !counterpartyName) {
    throw new Error('تاریخ هزینه و نام طرف‌حساب الزامی است.');
  }
  if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
    throw new Error('سند هزینه باید حداقل یک ردیف هزینه داشته باشد.');
  }

  const existingAll = await listExpenseVouchers(branchId, periodId);
  const prev = payload.id ? existingAll.find((e) => e.id === payload.id) : undefined;
  if (prev && !['draft', 'rejected'].includes(prev.status)) {
    throw new Error('اسناد هزینه تأییدشده یا تسویه‌شده قابل ویرایش مستقیم نیستند.');
  }

  const preview = await buildExpenseJournalPreview(branchId, payload);
  if (preview.totals.netTotal <= 0) {
    throw new Error('مبلغ خالص سند هزینه باید بزرگ‌تر از صفر ریال باشد.');
  }
  if (payload.submitForApproval && !preview.validation.valid) {
    throw new Error(preview.validation.errors[0]);
  }

  const expenseId = prev?.id || genId('exp');
  let expenseNo = prev?.expenseNo || '';
  if (!expenseNo) {
    try {
      const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
      const alloc = await allocateFormattedDocumentNumber(branchId, periodId, 'expense_voucher', undefined, existingAll.length);
      expenseNo = alloc.docNo;
    } catch {
      const seqNum = await nextSequenceNumber(branchId, periodId, 'expense');
      expenseNo = `EXP-${String(seqNum).padStart(4, '0')}`;
    }
  }
  const nowIso = new Date().toISOString();

  const cleanLines: AccExpenseLine[] = payload.lines.map((ln, idx) => {
    const calc = computeExpenseLineNet(ln);
    return {
      id: genId('expl'),
      expenseId,
      lineNo: idx + 1,
      accountId: ln.accountId,
      subledgerId: ln.subledgerId || null,
      costCenter: ln.costCenter ? clampStr(ln.costCenter, 100) : payload.costCenter ? clampStr(payload.costCenter, 100) : null,
      description: clampStr(ln.description || payload.description, 350),
      ...calc,
    };
  });

  const voucher: AccExpenseVoucher = {
    id: expenseId,
    branchId,
    periodId,
    expenseNo,
    invoiceNo: payload.invoiceNo ? clampStr(payload.invoiceNo, 100) : null,
    expenseDate,
    effectiveDate,
    counterpartyType: payload.counterpartyType || 'supplier',
    counterpartyId: payload.counterpartyId || null,
    counterpartyName,
    counterpartySubledgerId: payload.counterpartySubledgerId || null,
    payableAccountId: preview.resolvedAccounts.payableAccId || null,
    paymentAccountId: preview.resolvedAccounts.paymentAccId || null,
    paymentSubledgerId: payload.paymentSubledgerId || null,
    taxAccountId: preview.resolvedAccounts.taxAccId || null,
    costCenter: payload.costCenter ? clampStr(payload.costCenter, 100) : null,
    description: clampStr(payload.description, 500),
    attachmentName: payload.attachmentName ? clampStr(payload.attachmentName, 200) : null,
    attachmentUrl: payload.attachmentUrl ? clampStr(payload.attachmentUrl, 400) : null,
    paymentMode: payload.paymentMode,
    status: payload.submitForApproval ? 'pending_approval' : 'draft',
    grossTotal: preview.totals.grossTotal,
    discountTotal: preview.totals.discountTotal,
    taxTotal: preview.totals.taxTotal,
    ancillaryTotal: preview.totals.ancillaryTotal,
    netTotal: preview.totals.netTotal,
    paidAmount: preview.totals.paidNow,
    remainingAmount: preview.totals.remainingCredit,
    linkedJournalVoucherId: prev?.linkedJournalVoucherId ?? null,
    linkedJournalVoucherNo: prev?.linkedJournalVoucherNo ?? null,
    paymentLinks: prev?.paymentLinks || [],
    sourceSystem: 'erp',
    sourceKey: buildStableSourceKey({
      sourceSystem: 'erp',
      branchId,
      periodId,
      sourceType: 'expense',
      sourceDocumentId: expenseId,
    }),
    createdBy: prev?.createdBy || actorName(actor),
    createdAt: prev?.createdAt || nowIso,
    lines: cleanLines,
  };

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const idx = localStore.expenses.findIndex((e) => e.id === expenseId);
    if (idx >= 0) localStore.expenses[idx] = voucher;
    else localStore.expenses.push(voucher);
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const upsertExpRes = await client.query(
        `INSERT INTO acc_expense_vouchers (
           id, branch_id, period_id, expense_no, invoice_no, expense_date, effective_date,
           counterparty_type, counterparty_id, counterparty_name, counterparty_subledger_id,
           payable_account_id, payment_account_id, payment_subledger_id, tax_account_id,
           cost_center, description, attachment_name, attachment_url, payment_mode, status,
           gross_total, discount_total, tax_total, ancillary_total, net_total,
           paid_amount, remaining_amount, payment_links, source_system, source_key, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29::jsonb,$30,$31,$32)
         ON CONFLICT (id) DO UPDATE SET
           invoice_no = EXCLUDED.invoice_no,
           expense_date = EXCLUDED.expense_date,
           effective_date = EXCLUDED.effective_date,
           counterparty_type = EXCLUDED.counterparty_type,
           counterparty_id = EXCLUDED.counterparty_id,
           counterparty_name = EXCLUDED.counterparty_name,
           counterparty_subledger_id = EXCLUDED.counterparty_subledger_id,
           payable_account_id = EXCLUDED.payable_account_id,
           payment_account_id = EXCLUDED.payment_account_id,
           payment_subledger_id = EXCLUDED.payment_subledger_id,
           tax_account_id = EXCLUDED.tax_account_id,
           cost_center = EXCLUDED.cost_center,
           description = EXCLUDED.description,
           attachment_name = EXCLUDED.attachment_name,
           attachment_url = EXCLUDED.attachment_url,
           payment_mode = EXCLUDED.payment_mode,
           status = EXCLUDED.status,
           gross_total = EXCLUDED.gross_total,
           discount_total = EXCLUDED.discount_total,
           tax_total = EXCLUDED.tax_total,
           ancillary_total = EXCLUDED.ancillary_total,
           net_total = EXCLUDED.net_total,
           paid_amount = EXCLUDED.paid_amount,
           remaining_amount = EXCLUDED.remaining_amount,
           rejected_by = NULL,
           rejected_at = NULL,
           rejection_reason = NULL
         WHERE acc_expense_vouchers.branch_id = EXCLUDED.branch_id
           AND acc_expense_vouchers.period_id = EXCLUDED.period_id
           AND acc_expense_vouchers.status IN ('draft', 'rejected')`,
        [
          voucher.id,
          branchId,
          periodId,
          voucher.expenseNo,
          voucher.invoiceNo,
          voucher.expenseDate,
          voucher.effectiveDate,
          voucher.counterpartyType,
          voucher.counterpartyId,
          voucher.counterpartyName,
          voucher.counterpartySubledgerId,
          voucher.payableAccountId,
          voucher.paymentAccountId,
          voucher.paymentSubledgerId,
          voucher.taxAccountId,
          voucher.costCenter,
          voucher.description,
          voucher.attachmentName,
          voucher.attachmentUrl,
          voucher.paymentMode,
          voucher.status,
          voucher.grossTotal,
          voucher.discountTotal,
          voucher.taxTotal,
          voucher.ancillaryTotal,
          voucher.netTotal,
          voucher.paidAmount,
          voucher.remainingAmount,
          JSON.stringify(voucher.paymentLinks),
          voucher.sourceSystem,
          voucher.sourceKey,
          voucher.createdBy,
        ]
      );
      if (!upsertExpRes.rowCount) {
        throw new Error('سند هزینه در وضعیت قابل ویرایش (پیش‌نویس/ردشده) نیست یا متعلق به این شعبه/دوره نمی‌باشد.');
      }
      await client.query(`DELETE FROM acc_expense_lines WHERE expense_id = $1`, [voucher.id]);
      for (const ln of cleanLines) {
        await client.query(
          `INSERT INTO acc_expense_lines (
             id, expense_id, line_no, account_id, subledger_id, cost_center,
             description, gross_amount, discount_amount, tax_amount, ancillary_amount, net_amount
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            ln.id,
            voucher.id,
            ln.lineNo,
            ln.accountId,
            ln.subledgerId,
            ln.costCenter,
            ln.description,
            ln.grossAmount,
            ln.discountAmount,
            ln.taxAmount,
            ln.ancillaryAmount,
            ln.netAmount,
          ]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'expense_voucher',
    entityId: voucher.id,
    action: prev ? 'update_expense' : 'create_expense',
    actor,
    details: { expenseNo: voucher.expenseNo, netTotal: voucher.netTotal, status: voucher.status },
  });

  const hydrated = (await listExpenseVouchers(branchId, periodId)).find((e) => e.id === voucher.id);
  return hydrated || voucher;
}

export async function approveExpenseVoucher(
  branchId: string,
  periodId: string,
  expenseId: string,
  actor: AuthUserLike
): Promise<{ expense: AccExpenseVoucher; journalVoucher: AccJournalVoucher }> {
  const all = await listExpenseVouchers(branchId, periodId);
  const exp = all.find((e) => e.id === expenseId);
  if (!exp) throw new Error('سند هزینه یافت نشد.');
  if (exp.linkedJournalVoucherId) {
    const jv = await getJournalVoucherById(branchId, periodId, exp.linkedJournalVoucherId);
    if (jv) return { expense: exp, journalVoucher: jv };
  }
  if (!['draft', 'pending_approval'].includes(exp.status)) {
    throw new Error(`امکان تأیید سند هزینه در وضعیت «${exp.status}» وجود ندارد.`);
  }

  const preview = await buildExpenseJournalPreview(branchId, {
    expenseDate: exp.expenseDate,
    counterpartyName: exp.counterpartyName,
    counterpartySubledgerId: exp.counterpartySubledgerId,
    payableAccountId: exp.payableAccountId,
    paymentAccountId: exp.paymentAccountId,
    paymentSubledgerId: exp.paymentSubledgerId,
    taxAccountId: exp.taxAccountId,
    paymentMode: exp.paymentMode,
    initialPaidAmount: exp.paidAmount,
    description: exp.description,
    lines: exp.lines,
  });
  if (!preview.validation.valid) {
    throw new Error(`سند حسابداری معادل هزینه معتبر نیست: ${preview.validation.errors[0]}`);
  }

  const { voucher: createdJv } = await createOrUpdateJournalVoucher(
    branchId,
    periodId,
    {
      voucherDate: exp.expenseDate,
      effectiveDate: exp.effectiveDate,
      voucherType: 'expense',
      description: `ثبت سند هزینه واقعی ${exp.expenseNo} — ${exp.counterpartyName}${exp.description ? ` (${exp.description})` : ''}`,
      referenceNo: exp.invoiceNo || exp.expenseNo,
      attachmentName: exp.attachmentName,
      attachmentUrl: exp.attachmentUrl,
      sourceSystem: 'erp',
      sourceType: 'expense_voucher',
      sourceDocumentId: exp.id,
      sourceKey: exp.sourceKey || buildStableSourceKey({
        sourceSystem: 'erp',
        branchId,
        periodId,
        sourceType: 'expense',
        sourceDocumentId: exp.id,
      }),
      submitForApproval: true,
      lines: preview.lines.map((l) => ({
        accountId: l.accountId,
        subledgerId: l.subledgerId,
        costCenter: l.costCenter,
        description: l.description,
        debit: l.debit,
        credit: l.credit,
      })),
    },
    actor
  );

  const postedJv = await approveAndPostVoucher(branchId, periodId, createdJv.id, actor, {
    allowSameUserSystemPost: true,
  });

  const nextStatus: AccExpenseStatus =
    exp.remainingAmount === 0
      ? 'settled'
      : exp.paidAmount > 0
      ? 'partially_paid'
      : 'approved';
  const nowIso = new Date().toISOString();
  const initialPaymentLinks: AccExpensePaymentLink[] =
    exp.paidAmount > 0
      ? [
          ...exp.paymentLinks,
          {
            id: genId('epay'),
            paymentDate: exp.expenseDate,
            amount: exp.paidAmount,
            paymentMethod: exp.paymentMode === 'cash' ? 'cash' : exp.paymentMode === 'cheque' ? 'cheque' : 'bank',
            bankOrCashAccountId: exp.paymentAccountId,
            bankOrCashSubledgerId: exp.paymentSubledgerId,
            journalVoucherId: postedJv.id,
            recordedBy: actorName(actor),
            recordedAt: nowIso,
            note: 'پرداخت هم‌زمان با تأیید سند هزینه (ثبت یکباره در دفترکل)',
          },
        ]
      : exp.paymentLinks;

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const target = localStore.expenses.find((e) => e.id === exp.id)!;
    target.status = nextStatus;
    target.linkedJournalVoucherId = postedJv.id;
    target.linkedJournalVoucherNo = postedJv.voucherNo;
    target.approvedBy = actorName(actor);
    target.approvedAt = nowIso;
    target.paymentLinks = initialPaymentLinks;
  } else {
    await pool.query(
      `UPDATE acc_expense_vouchers
       SET status = $1, linked_journal_voucher_id = $2, linked_journal_voucher_no = $3,
           approved_by = $4, approved_at = NOW(), payment_links = $5::jsonb
       WHERE id = $6 AND branch_id = $7`,
      [
        nextStatus,
        postedJv.id,
        postedJv.voucherNo,
        actorName(actor),
        JSON.stringify(initialPaymentLinks),
        exp.id,
        branchId,
      ]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'expense_voucher',
    entityId: exp.id,
    action: 'approve_expense',
    actor,
    details: { expenseNo: exp.expenseNo, journalVoucherNo: postedJv.voucherNo, status: nextStatus },
  });

  const updatedExp = (await listExpenseVouchers(branchId, periodId)).find((e) => e.id === exp.id)!;
  return { expense: updatedExp, journalVoucher: postedJv };
}

export async function recordExpenseSettlementPayment(
  branchId: string,
  periodId: string,
  expenseId: string,
  payment: {
    paymentDate: string;
    amount: number;
    paymentMethod: 'cash' | 'bank' | 'cheque';
    paymentAccountId: string;
    paymentSubledgerId?: string | null;
    treasuryPaymentId?: string | null;
    referenceNo?: string | null;
    note?: string;
  },
  actor: AuthUserLike
): Promise<{ expense: AccExpenseVoucher; settlementVoucher: AccJournalVoucher }> {
  const all = await listExpenseVouchers(branchId, periodId);
  const exp = all.find((e) => e.id === expenseId);
  if (!exp) throw new Error('سند هزینه یافت نشد.');
  if (!['approved', 'partially_paid'].includes(exp.status)) {
    throw new Error('ثبت پرداخت تسویه فقط برای اسناد هزینه تأییدشده یا پرداخت‌جزئی مجاز است.');
  }
  const amount = roundRial(payment.amount);
  if (amount <= 0) throw new Error('مبلغ پرداخت باید بزرگ‌تر از صفر ریال باشد.');
  if (amount > exp.remainingAmount) {
    throw new Error(`مبلغ پرداخت (${amount.toLocaleString('en-US')}) از مانده بدهی سند هزینه (${exp.remainingAmount.toLocaleString('en-US')}) بیشتر است.`);
  }
  if (!exp.payableAccountId) {
    throw new Error('حساب بستانکاران (پرداختنی) روی سند هزینه مشخص نشده است.');
  }
  if (!payment.paymentAccountId) {
    throw new Error('انتخاب حساب نقد/بانک/اسناد پرداختنی برای پرداخت الزامی است.');
  }

  const payDate = normalizeAccountingJalaliDate(payment.paymentDate);
  const linkId = genId('epay');

  // CRITICAL: Settlement ONLY debits Accounts Payable and credits Cash/Bank/Cheque — NEVER re-debits Expense!
  const { voucher: createdSettle } = await createOrUpdateJournalVoucher(
    branchId,
    periodId,
    {
      voucherDate: payDate,
      effectiveDate: payDate,
      voucherType: 'treasury',
      description: `تسویه بدهی سند هزینه ${exp.expenseNo} — ${exp.counterpartyName}${payment.note ? ` (${payment.note})` : ''}`,
      referenceNo: payment.referenceNo || exp.expenseNo,
      sourceSystem: 'erp',
      sourceType: 'expense_settlement',
      sourceDocumentId: `${exp.id}:${linkId}`,
      sourceKey: buildStableSourceKey({
        sourceSystem: 'erp',
        branchId,
        periodId,
        sourceType: 'expense_settlement',
        sourceDocumentId: exp.id,
        sourceLineId: linkId,
      }),
      submitForApproval: true,
      lines: [
        {
          accountId: exp.payableAccountId,
          subledgerId: exp.counterpartySubledgerId,
          description: `کاهش بدهی بابت تسویه هزینه ${exp.expenseNo} — ${exp.counterpartyName}`,
          debit: amount,
          credit: 0,
        },
        {
          accountId: payment.paymentAccountId,
          subledgerId: payment.paymentSubledgerId || null,
          description: `پرداخت وجه بابت تسویه هزینه ${exp.expenseNo}`,
          debit: 0,
          credit: amount,
        },
      ],
    },
    actor
  );

  const postedSettle = await approveAndPostVoucher(branchId, periodId, createdSettle.id, actor, {
    allowSameUserSystemPost: true,
  });

  const nextPaid = exp.paidAmount + amount;
  const nextRemaining = Math.max(0, exp.netTotal - nextPaid);
  const nextStatus: AccExpenseStatus = nextRemaining === 0 ? 'settled' : 'partially_paid';
  const nextLinks: AccExpensePaymentLink[] = [
    ...exp.paymentLinks,
    {
      id: linkId,
      paymentDate: payDate,
      amount,
      paymentMethod: payment.paymentMethod,
      treasuryPaymentId: payment.treasuryPaymentId || null,
      bankOrCashAccountId: payment.paymentAccountId,
      bankOrCashSubledgerId: payment.paymentSubledgerId || null,
      referenceNo: payment.referenceNo ? clampStr(payment.referenceNo, 100) : null,
      journalVoucherId: postedSettle.id,
      recordedBy: actorName(actor),
      recordedAt: new Date().toISOString(),
      note: payment.note ? clampStr(payment.note, 240) : undefined,
    },
  ];

  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const target = localStore.expenses.find((e) => e.id === exp.id)!;
    target.paidAmount = nextPaid;
    target.remainingAmount = nextRemaining;
    target.status = nextStatus;
    target.paymentLinks = nextLinks;
  } else {
    await pool.query(
      `UPDATE acc_expense_vouchers
       SET paid_amount = $1, remaining_amount = $2, status = $3, payment_links = $4::jsonb
       WHERE id = $5 AND branch_id = $6`,
      [nextPaid, nextRemaining, nextStatus, JSON.stringify(nextLinks), exp.id, branchId]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'expense_voucher',
    entityId: exp.id,
    action: 'settle_expense_payment',
    actor,
    details: { expenseNo: exp.expenseNo, amount, remainingAmount: nextRemaining, settlementVoucherNo: postedSettle.voucherNo },
  });

  const updatedExp = (await listExpenseVouchers(branchId, periodId)).find((e) => e.id === exp.id)!;
  return { expense: updatedExp, settlementVoucher: postedSettle };
}

export async function rejectOrVoidExpenseVoucher(
  branchId: string,
  periodId: string,
  expenseId: string,
  action: 'reject' | 'void',
  reason: string,
  actor: AuthUserLike
): Promise<AccExpenseVoucher> {
  const cleanReason = clampStr(reason, 400);
  if (!cleanReason) throw new Error('ثبت علت رد یا ابطال الزامی است.');
  const all = await listExpenseVouchers(branchId, periodId);
  const exp = all.find((e) => e.id === expenseId);
  if (!exp) throw new Error('سند هزینه یافت نشد.');

  if (action === 'void') {
    // Reverse any posted settlement vouchers linked to this expense voucher before voiding
    for (const pl of exp.paymentLinks || []) {
      if (pl.journalVoucherId) {
        const sjv = await getJournalVoucherById(branchId, periodId, pl.journalVoucherId);
        if (sjv && sjv.status === 'posted' && !sjv.reversedByVoucherId) {
          await reversePostedVoucher(
            branchId,
            periodId,
            sjv.id,
            `ابطال سند هزینه ${exp.expenseNo} (برگشت تسویه): ${cleanReason}`,
            undefined,
            actor,
            { allowSystemLinkedReversal: true }
          );
        }
      }
    }
    if (exp.linkedJournalVoucherId) {
      const jv = await getJournalVoucherById(branchId, periodId, exp.linkedJournalVoucherId);
      if (jv && jv.status === 'posted' && !jv.reversedByVoucherId) {
        await reversePostedVoucher(
          branchId,
          periodId,
          jv.id,
          `ابطال سند هزینه ${exp.expenseNo}: ${cleanReason}`,
          undefined,
          actor,
          { allowSystemLinkedReversal: true }
        );
      }
    }
  }

  const nowIso = new Date().toISOString();
  const nextStatus: AccExpenseStatus = action === 'reject' ? 'rejected' : 'voided';
  const { pg, pool } = await getBranchAccountingPool(branchId);
  if (!pg || !pool) {
    const target = localStore.expenses.find((e) => e.id === exp.id)!;
    target.status = nextStatus;
    if (action === 'reject') {
      target.rejectedBy = actorName(actor);
      target.rejectedAt = nowIso;
      target.rejectionReason = cleanReason;
    } else {
      target.voidedBy = actorName(actor);
      target.voidedAt = nowIso;
      target.voidReason = cleanReason;
    }
  } else {
    if (action === 'reject') {
      await pool.query(
        `UPDATE acc_expense_vouchers
         SET status = 'rejected', rejected_by = $1, rejected_at = NOW(), rejection_reason = $2
         WHERE id = $3 AND branch_id = $4`,
        [actorName(actor), cleanReason, exp.id, branchId]
      );
    } else {
      await pool.query(
        `UPDATE acc_expense_vouchers
         SET status = 'voided', voided_by = $1, voided_at = NOW(), void_reason = $2
         WHERE id = $3 AND branch_id = $4`,
        [actorName(actor), cleanReason, exp.id, branchId]
      );
    }
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'expense_voucher',
    entityId: exp.id,
    action: action === 'reject' ? 'reject_expense' : 'void_expense',
    actor,
    details: { expenseNo: exp.expenseNo, reason: cleanReason },
  });

  return (await listExpenseVouchers(branchId, periodId)).find((e) => e.id === exp.id)!;
}

export async function bulkImportExpenseVouchers(
  branchId: string,
  periodId: string,
  rows: Array<{
    rowNumber: number;
    expenseDate: string;
    invoiceNo?: string;
    counterpartyName: string;
    accountCode: string;
    costCenter?: string;
    description?: string;
    grossAmount: number;
    discountAmount?: number;
    taxAmount?: number;
    ancillaryAmount?: number;
    paymentMode?: AccExpensePaymentMode;
  }>,
  actor: AuthUserLike
) {
  const [accounts, existing] = await Promise.all([
    listAccounts(branchId),
    listExpenseVouchers(branchId, periodId),
  ]);
  const accByCode = new Map(accounts.filter((a) => a.isPostable && a.isActive).map((a) => [a.code.trim(), a]));
  const existingDupKeys = new Set(
    existing
      .filter((e) => !['voided', 'rejected'].includes(e.status))
      .map((e) => `${e.expenseDate}|${(e.invoiceNo || '').trim().toLowerCase()}|${e.counterpartyName.trim().toLowerCase()}|${e.netTotal}`)
  );

  const imported: AccExpenseVoucher[] = [];
  const errors: Array<{ rowNumber: number; message: string }> = [];

  for (const r of rows) {
    const normDate = normalizeAccountingJalaliDate(r.expenseDate);
    if (!normDate || !extractJalaliMonth(normDate)) {
      errors.push({ rowNumber: r.rowNumber, message: 'تاریخ شمسی معتبر نیست (قالب YYYY/MM/DD).' });
      continue;
    }
    const cp = clampStr(r.counterpartyName, 200);
    if (!cp) {
      errors.push({ rowNumber: r.rowNumber, message: 'نام طرف‌حساب خالی است.' });
      continue;
    }
    const acc = accByCode.get(String(r.accountCode || '').trim());
    if (!acc) {
      errors.push({ rowNumber: r.rowNumber, message: `کد حساب «${r.accountCode}» در کدینگ فعال و قابل ثبت ERP یافت نشد.` });
      continue;
    }
    const calc = computeExpenseLineNet(r);
    if (calc.netAmount <= 0) {
      errors.push({ rowNumber: r.rowNumber, message: 'مبلغ خالص ردیف باید بزرگ‌تر از صفر ریال باشد.' });
      continue;
    }
    const dupKey = `${normDate}|${(r.invoiceNo || '').trim().toLowerCase()}|${cp.toLowerCase()}|${calc.netAmount}`;
    if (existingDupKeys.has(dupKey)) {
      errors.push({ rowNumber: r.rowNumber, message: 'رکورد تکراری (تاریخ، شماره فاکتور، طرف‌حساب و مبلغ یکسان قبلاً ثبت شده).' });
      continue;
    }
    try {
      const saved = await saveExpenseVoucher(
        branchId,
        periodId,
        {
          invoiceNo: r.invoiceNo || null,
          expenseDate: normDate,
          effectiveDate: normDate,
          counterpartyType: 'supplier',
          counterpartyName: cp,
          costCenter: r.costCenter || null,
          description: r.description || `ورود از فایل اکسل/CSV — ${cp}`,
          paymentMode: r.paymentMode || 'credit',
          submitForApproval: false,
          lines: [
            {
              accountId: acc.id,
              costCenter: r.costCenter || null,
              description: r.description || acc.title,
              grossAmount: calc.grossAmount,
              discountAmount: calc.discountAmount,
              taxAmount: calc.taxAmount,
              ancillaryAmount: calc.ancillaryAmount,
            },
          ],
        },
        actor
      );
      existingDupKeys.add(dupKey);
      imported.push(saved);
    } catch (err: any) {
      errors.push({ rowNumber: r.rowNumber, message: err?.message || 'خطا در ذخیره ردیف' });
    }
  }

  return { importedCount: imported.length, errorCount: errors.length, errors, imported };
}

export async function getExpenseReports(
  branchId: string,
  periodId: string,
  filters?: { status?: AccExpenseStatus | 'all'; dateFrom?: string; dateTo?: string; costCenter?: string }
) {
  const expenses = await listExpenseVouchers(branchId, periodId, filters);
  const active = expenses.filter((e) => !['voided', 'rejected'].includes(e.status));

  const byMonth = new Map<number, { month: number; count: number; netTotal: number; paidTotal: number; remainingTotal: number }>();
  const byAccount = new Map<string, { accountId: string; accountCode: string; accountTitle: string; count: number; netTotal: number }>();
  const byCostCenter = new Map<string, { costCenter: string; count: number; netTotal: number }>();
  const byCounterparty = new Map<string, { counterpartyName: string; count: number; netTotal: number; remainingTotal: number }>();
  const byStatus = new Map<AccExpenseStatus, { status: AccExpenseStatus; count: number; netTotal: number }>();

  for (const e of expenses) {
    const st = byStatus.get(e.status) || { status: e.status, count: 0, netTotal: 0 };
    st.count += 1;
    st.netTotal += e.netTotal;
    byStatus.set(e.status, st);
  }

  for (const e of active) {
    const m = extractJalaliMonth(e.expenseDate) || 1;
    const mg = byMonth.get(m) || { month: m, count: 0, netTotal: 0, paidTotal: 0, remainingTotal: 0 };
    mg.count += 1;
    mg.netTotal += e.netTotal;
    mg.paidTotal += e.paidAmount;
    mg.remainingTotal += e.remainingAmount;
    byMonth.set(m, mg);

    const cp = byCounterparty.get(e.counterpartyName) || {
      counterpartyName: e.counterpartyName,
      count: 0,
      netTotal: 0,
      remainingTotal: 0,
    };
    cp.count += 1;
    cp.netTotal += e.netTotal;
    cp.remainingTotal += e.remainingAmount;
    byCounterparty.set(e.counterpartyName, cp);

    for (const ln of e.lines) {
      const ag = byAccount.get(ln.accountId) || {
        accountId: ln.accountId,
        accountCode: ln.accountCode || '',
        accountTitle: ln.accountTitle || 'نامشخص',
        count: 0,
        netTotal: 0,
      };
      ag.count += 1;
      ag.netTotal += ln.netAmount;
      byAccount.set(ln.accountId, ag);

      const ccName = ln.costCenter || e.costCenter || 'بدون مرکز هزینه';
      const cc = byCostCenter.get(ccName) || { costCenter: ccName, count: 0, netTotal: 0 };
      cc.count += 1;
      cc.netTotal += ln.netAmount;
      byCostCenter.set(ccName, cc);
    }
  }

  return {
    summary: {
      totalCount: active.length,
      approvedOrSettledCount: active.filter((e) => ['approved', 'partially_paid', 'settled'].includes(e.status)).length,
      pendingCount: active.filter((e) => ['draft', 'pending_approval'].includes(e.status)).length,
      netTotal: active.reduce((s, e) => s + e.netTotal, 0),
      paidTotal: active.reduce((s, e) => s + e.paidAmount, 0),
      remainingTotal: active.reduce((s, e) => s + e.remainingAmount, 0),
    },
    byMonth: Array.from(byMonth.values()).sort((a, b) => a.month - b.month),
    byAccount: Array.from(byAccount.values()).sort((a, b) => b.netTotal - a.netTotal),
    byCostCenter: Array.from(byCostCenter.values()).sort((a, b) => b.netTotal - a.netTotal),
    byCounterparty: Array.from(byCounterparty.values()).sort((a, b) => b.netTotal - a.netTotal),
    byStatus: Array.from(byStatus.values()),
  };
}

// ============================================================================
// 10. Overview Dashboard Summary
// ============================================================================

export async function getAccountingOverview(branchId: string, periodId: string) {
  const [accounts, subledgers, vouchers, expenses, tb, ctrl, ownership, mapping] = await Promise.all([
    listAccounts(branchId),
    listSubledgers(branchId),
    listJournalVouchers(branchId, periodId),
    listExpenseVouchers(branchId, periodId),
    getTrialBalance(branchId, periodId),
    getPeriodControl(branchId, periodId),
    listSourceOwnershipRules(branchId, periodId),
    listDataMappingMatrix(branchId, periodId),
  ]);

  return {
    mode: isPostgresModeActive() ? ('postgres' as const) : ('local' as const),
    branchId,
    periodId,
    counts: {
      accountsTotal: accounts.length,
      postableAccounts: accounts.filter((a) => a.isPostable && a.isActive).length,
      subledgersTotal: subledgers.length,
      vouchersTotal: vouchers.length,
      vouchersDraft: vouchers.filter((v) => v.status === 'draft').length,
      vouchersPending: vouchers.filter((v) => v.status === 'pending_approval').length,
      vouchersPosted: vouchers.filter((v) => v.status === 'posted').length,
      vouchersReversed: vouchers.filter((v) => v.status === 'reversed').length,
      unbalancedVouchers: vouchers.filter((v) => !['voided', 'rejected'].includes(v.status) && v.totalDebit !== v.totalCredit).length,
      expensesTotal: expenses.length,
      expensesPending: expenses.filter((e) => ['draft', 'pending_approval'].includes(e.status)).length,
      expensesNetTotal: expenses.filter((e) => !['voided', 'rejected'].includes(e.status)).reduce((s, e) => s + e.netTotal, 0),
      expensesRemainingTotal: expenses.filter((e) => !['voided', 'rejected'].includes(e.status)).reduce((s, e) => s + e.remainingAmount, 0),
      mappingApproved: mapping.filter((m) => m.mappingStatus === 'approved').length,
      mappingPending: mapping.filter((m) => m.mappingStatus === 'pending_accountant_review').length,
      ownershipApproved: ownership.filter((o) => o.status === 'approved').length,
      ownershipTotal: ownership.length,
    },
    trialBalance: {
      totalDebit: tb.totals.totalDebit,
      totalCredit: tb.totals.totalCredit,
      isBalanced: tb.isBalanced,
    },
    periodControl: ctrl,
  };
}
