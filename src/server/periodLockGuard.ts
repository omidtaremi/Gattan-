/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Period } from '../types.ts';
import { isAdminUser, type AuthUserLike } from '../shared/rbac.ts';
import {
  ISOLATED_ARRAY_COLLECTIONS,
  resolveDefaultPeriodId,
} from '../utils/periodIsolation.ts';
import {
  getPgPoolAsync,
  isPostgresModeActive,
  loadCollectionsFromPg,
  syncCollectionsDeltaToPg,
} from './pgDb.ts';
import {
  getPeriodControl,
  logAccountingAudit,
} from './accountingRepo.ts';

const SYSTEM_READ_ACTOR: AuthUserLike = {
  id: 'system-period-guard',
  username: 'system',
  fullName: 'System Period Guard',
  role: 'مدیر ارشد',
  permissions: ['*'],
};

const PERIOD_KEYED_MAP_KEYS = new Set<string>([
  'payrollCalculationRulesByPeriod',
  'barcodeSettingsByPeriod',
  'productionPlanningSettingsByPeriod',
  'personnelCapabilitiesByPeriod',
  'contractTemplatesByPeriod',
  'digitalMenuByPeriod',
]);

const ISOLATED_COLLECTION_SET = new Set<string>(
  ISOLATED_ARRAY_COLLECTIONS.map((k) => String(k))
);

export class PeriodLockedError extends Error {
  public readonly statusCode = 423;
  public readonly code = 'PERIOD_LOCKED';
  public readonly periodId: string;
  public readonly periodName?: string;
  public readonly lockReason?: string;
  public readonly lockedAt?: string;
  public readonly lockedBy?: string;

  constructor(params: {
    periodId: string;
    periodName?: string;
    lockReason?: string;
    lockedAt?: string;
    lockedBy?: string;
    message?: string;
  }) {
    const label = params.periodName ? `«${params.periodName}»` : `«${params.periodId}»`;
    super(
      params.message ||
        `دوره مالی ${label} قفل شده و در حالت فقط-خواندنی (Read-Only) است. امکان ایجاد، ویرایش یا حذف داده وجود ندارد.`
    );
    this.name = 'PeriodLockedError';
    this.periodId = params.periodId;
    this.periodName = params.periodName;
    this.lockReason = params.lockReason;
    this.lockedAt = params.lockedAt;
    this.lockedBy = params.lockedBy;
  }
}

export function isPeriodLockedError(err: unknown): err is PeriodLockedError {
  return (
    err instanceof PeriodLockedError ||
    Boolean(err && typeof err === 'object' && (err as any).statusCode === 423 && (err as any).code === 'PERIOD_LOCKED')
  );
}

/**
 * Loads all `Period` definitions for a branch from PostgreSQL (returns empty array in local-only mode).
 */
export async function loadPeriodsForBranch(branchId?: string): Promise<Period[]> {
  if (!isPostgresModeActive()) return [];
  try {
    const loaded = await loadCollectionsFromPg(SYSTEM_READ_ACTOR, ['periods'], branchId);
    const list = loaded.collections?.periods;
    return Array.isArray(list) ? (list as Period[]) : [];
  } catch {
    return [];
  }
}

/**
 * Checks unified period lock state across BOTH `Period.isLocked` (app_collections)
 * and `acc_period_controls.is_period_closed` (Accounting period control).
 */
export async function getUnifiedPeriodLockStatus(
  branchId: string,
  periodId: string
): Promise<{
  locked: boolean;
  period?: Period;
  accClosed: boolean;
  lockReason?: string;
  lockedAt?: string;
  lockedBy?: string;
}> {
  const cleanPeriodId = String(periodId || '').trim();
  if (!cleanPeriodId) {
    return { locked: false, accClosed: false };
  }

  const periods = await loadPeriodsForBranch(branchId);
  const period = periods.find((p) => p && p.id === cleanPeriodId);

  let accClosed = false;
  let accClosedBy: string | undefined;
  let accClosedAt: string | undefined;
  try {
    const ctrl = await getPeriodControl(branchId, cleanPeriodId);
    accClosed = Boolean(ctrl?.isPeriodClosed);
    accClosedBy = ctrl?.closedBy || undefined;
    accClosedAt = ctrl?.closedAt || undefined;
  } catch {
    accClosed = false;
  }

  const locked = Boolean(period?.isLocked || accClosed);
  return {
    locked,
    period,
    accClosed,
    lockReason: period?.lockReason,
    lockedAt: period?.lockedAt || accClosedAt,
    lockedBy: period?.lockedBy || accClosedBy,
  };
}

/**
 * Writes an entry into `app_audit_logs` (when PG is available) and accounting audit logs.
 */
export async function writePeriodAuditLog(params: {
  branchId: string;
  periodId?: string;
  action: string;
  actor?: Partial<AuthUserLike> | null;
  ipAddress?: string;
  collectionKey?: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  const username = params.actor?.username || params.actor?.fullName || 'system';
  const userId = params.actor?.id || null;
  try {
    const pool = await getPgPoolAsync(params.branchId);
    if (pool) {
      await pool.query(
        `INSERT INTO app_audit_logs (user_id, username, action, collection_key, record_count, details, ip_address)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
        [
          userId,
          username,
          params.action,
          params.collectionKey || 'periods',
          1,
          JSON.stringify({ periodId: params.periodId || null, ...(params.details || {}) }),
          params.ipAddress || null,
        ]
      );
    }
  } catch {
    // Audit logging must not mask the original error
  }

  if (params.periodId) {
    try {
      await logAccountingAudit({
        branchId: params.branchId,
        periodId: params.periodId,
        entityType: 'period_lock',
        entityId: params.periodId,
        action: params.action,
        actor: {
          id: userId || 'system',
          username,
          fullName: params.actor?.fullName || username,
          role: params.actor?.role || 'system',
          permissions: Array.isArray(params.actor?.permissions) ? params.actor!.permissions : [],
        },
        details: params.details || {},
      });
    } catch {
      // Ignore accounting audit failure
    }
  }
}

/**
 * Throws `PeriodLockedError` (HTTP 423) and logs an audit record if `periodId` is locked.
 */
export async function assertPeriodNotLocked(
  branchId: string,
  periodId: string | undefined | null,
  context: {
    action: string;
    actor?: Partial<AuthUserLike> | null;
    ipAddress?: string;
    source?: string;
  }
): Promise<void> {
  const cleanPeriodId = String(periodId || '').trim();
  if (!cleanPeriodId) return;

  const status = await getUnifiedPeriodLockStatus(branchId, cleanPeriodId);
  if (!status.locked) return;

  await writePeriodAuditLog({
    branchId,
    periodId: cleanPeriodId,
    action: 'blocked_locked_period_write',
    actor: context.actor,
    ipAddress: context.ipAddress,
    collectionKey: context.source || 'api',
    details: {
      blockedAction: context.action,
      source: context.source || 'api',
      periodName: status.period?.name || cleanPeriodId,
      lockReason: status.lockReason || null,
    },
  });

  throw new PeriodLockedError({
    periodId: cleanPeriodId,
    periodName: status.period?.name,
    lockReason: status.lockReason,
    lockedAt: status.lockedAt,
    lockedBy: status.lockedBy,
  });
}

/**
 * Returns all locked periods for a branch (combining `Period.isLocked` and `acc_period_controls.is_period_closed`).
 */
export async function getLockedPeriodsMap(branchId: string): Promise<Map<string, Period>> {
  const periods = await loadPeriodsForBranch(branchId);
  const lockedMap = new Map<string, Period>();

  for (const p of periods) {
    if (p && p.id && p.isLocked) {
      lockedMap.set(p.id, p);
    }
  }

  try {
    const pool = await getPgPoolAsync(branchId);
    if (pool) {
      const { rows } = await pool.query<{ period_id: string }>(
        `SELECT period_id FROM acc_period_controls WHERE branch_id = $1 AND is_period_closed = TRUE`,
        [branchId]
      );
      for (const r of rows) {
        const pid = String(r.period_id || '').trim();
        if (pid && !lockedMap.has(pid)) {
          const matched = periods.find((p) => p.id === pid);
          lockedMap.set(
            pid,
            matched || {
              id: pid,
              name: pid,
              isActive: true,
              isLocked: true,
              createdAt: '',
            }
          );
        }
      }
    }
  } catch {
    // Table may not exist before accounting init
  }

  return lockedMap;
}

/**
 * Inspects a `/api/db/sync` or `/api/db/sync/commit` delta payload and rejects with HTTP 423
 * if ANY isolated collection or period-keyed config mutates data belonging to a locked period.
 */
export async function assertSyncPayloadNotMutatingLockedPeriods(
  branchId: string,
  changes: Record<string, unknown>,
  recordPatches:
    | Record<
        string,
        {
          upserts?: Array<{ id?: string; sortOrder?: number; data?: unknown } | Record<string, unknown>>;
          deletes?: string[];
          upsert?: unknown[];
          deleteIds?: string[];
        }
      >
    | undefined,
  actor: AuthUserLike,
  ipAddress?: string
): Promise<void> {
  if (!isPostgresModeActive()) return;

  const lockedMap = await getLockedPeriodsMap(branchId);
  if (lockedMap.size === 0) return;

  const lockedIds = Array.from(lockedMap.keys());
  const lockedIdSet = new Set(lockedIds);

  // 1) Block deleting a locked period or unlocking via raw /api/db/sync if non-admin
  if (changes && Array.isArray(changes.periods)) {
    const nextPeriods = changes.periods as Period[];
    const nextById = new Map(nextPeriods.filter((p) => p && p.id).map((p) => [p.id, p]));
    for (const pid of lockedIds) {
      const prevP = lockedMap.get(pid)!;
      const nextP = nextById.get(pid);
      if (!nextP) {
        await writePeriodAuditLog({
          branchId,
          periodId: pid,
          action: 'blocked_locked_period_delete',
          actor,
          ipAddress,
          collectionKey: 'periods',
          details: { periodName: prevP.name },
        });
        throw new PeriodLockedError({
          periodId: pid,
          periodName: prevP.name,
          message: `دوره مالی قفل‌شده «${prevP.name}» قابل حذف نیست. ابتدا دوره را بازگشایی کنید.`,
        });
      }
      if (!nextP.isLocked && !isAdminUser(actor)) {
        throw new PeriodLockedError({
          periodId: pid,
          periodName: prevP.name,
          message: `بازگشایی دوره قفل‌شده «${prevP.name}» فقط توسط مدیر ارشد و از بخش مدیریت دوره‌ها مجاز است.`,
        });
      }
    }
  }

  // Determine which isolated collections or period-keyed maps are present in this sync payload
  const touchedIsolatedKeys = new Set<string>();
  const touchedMapKeys = new Set<string>();

  for (const k of Object.keys(changes || {})) {
    if (ISOLATED_COLLECTION_SET.has(k)) touchedIsolatedKeys.add(k);
    if (PERIOD_KEYED_MAP_KEYS.has(k)) touchedMapKeys.add(k);
  }
  for (const k of Object.keys(recordPatches || {})) {
    if (ISOLATED_COLLECTION_SET.has(k)) touchedIsolatedKeys.add(k);
  }

  if (touchedIsolatedKeys.size === 0 && touchedMapKeys.size === 0) return;

  // Quick check on recordPatches upserts first (avoids full collection load if upsert directly targets locked period)
  if (recordPatches) {
    for (const [key, patch] of Object.entries(recordPatches)) {
      if (!ISOLATED_COLLECTION_SET.has(key) || !patch) continue;
      const upsertList: any[] = [
        ...(Array.isArray(patch.upserts) ? patch.upserts.map((u: any) => (u && typeof u === 'object' && 'data' in u ? u.data : u)) : []),
        ...(Array.isArray(patch.upsert) ? patch.upsert : []),
      ];
      for (const rec of upsertList) {
        const pid = rec && typeof rec === 'object' ? String(rec.periodId || '').trim() : '';
        if (pid && lockedIdSet.has(pid)) {
          const p = lockedMap.get(pid)!;
          await writePeriodAuditLog({
            branchId,
            periodId: pid,
            action: 'blocked_locked_period_write',
            actor,
            ipAddress,
            collectionKey: key,
            details: { via: 'recordPatch.upserts', recordId: rec.id || null },
          });
          throw new PeriodLockedError({
            periodId: pid,
            periodName: p.name,
            lockReason: p.lockReason,
            lockedAt: p.lockedAt,
            lockedBy: p.lockedBy,
          });
        }
      }
    }
  }

  // Load existing data ONLY for touched keys that need comparison
  const keysToLoad = Array.from(new Set([...touchedIsolatedKeys, ...touchedMapKeys]));
  const existing = await loadCollectionsFromPg(SYSTEM_READ_ACTOR, keysToLoad, branchId);

  // Check recordPatches deletes against existing locked-period records
  if (recordPatches) {
    for (const [key, patch] of Object.entries(recordPatches)) {
      const delIds = [
        ...(Array.isArray(patch?.deletes) ? patch.deletes : []),
        ...(Array.isArray(patch?.deleteIds) ? patch.deleteIds : []),
      ];
      if (!ISOLATED_COLLECTION_SET.has(key) || delIds.length === 0) {
        continue;
      }
      const delSet = new Set(delIds.map((id) => String(id)));
      const prevArr = Array.isArray(existing.collections[key]) ? (existing.collections[key] as any[]) : [];
      for (const rec of prevArr) {
        if (!rec || !rec.id || !delSet.has(String(rec.id))) continue;
        const pid = String(rec.periodId || '').trim();
        if (pid && lockedIdSet.has(pid)) {
          const p = lockedMap.get(pid)!;
          await writePeriodAuditLog({
            branchId,
            periodId: pid,
            action: 'blocked_locked_period_write',
            actor,
            ipAddress,
            collectionKey: key,
            details: { via: 'recordPatch.deletes', recordId: rec.id },
          });
          throw new PeriodLockedError({
            periodId: pid,
            periodName: p.name,
            lockReason: p.lockReason,
            lockedAt: p.lockedAt,
            lockedBy: p.lockedBy,
          });
        }
      }
    }
  }

  // Check full collection replacements in `changes`
  for (const key of touchedIsolatedKeys) {
    if (!Object.prototype.hasOwnProperty.call(changes, key)) continue;
    const prevArr = Array.isArray(existing.collections[key]) ? (existing.collections[key] as any[]) : [];
    const nextArr = Array.isArray(changes[key]) ? (changes[key] as any[]) : [];

    for (const pid of lockedIds) {
      const prevSlice = prevArr.filter((r) => r && r.periodId === pid);
      const nextSlice = nextArr.filter((r) => r && r.periodId === pid);
      if (prevSlice.length !== nextSlice.length || JSON.stringify(prevSlice) !== JSON.stringify(nextSlice)) {
        const p = lockedMap.get(pid)!;
        await writePeriodAuditLog({
          branchId,
          periodId: pid,
          action: 'blocked_locked_period_write',
          actor,
          ipAddress,
          collectionKey: key,
          details: { via: 'sync.changes', prevCount: prevSlice.length, nextCount: nextSlice.length },
        });
        throw new PeriodLockedError({
          periodId: pid,
          periodName: p.name,
          lockReason: p.lockReason,
          lockedAt: p.lockedAt,
          lockedBy: p.lockedBy,
        });
      }
    }
  }

  // Check period-keyed config maps in `changes`
  for (const mapKey of touchedMapKeys) {
    if (!Object.prototype.hasOwnProperty.call(changes, mapKey)) continue;
    const prevMap = (existing.collections[mapKey] && typeof existing.collections[mapKey] === 'object'
      ? existing.collections[mapKey]
      : {}) as Record<string, unknown>;
    const nextMap = (changes[mapKey] && typeof changes[mapKey] === 'object'
      ? changes[mapKey]
      : {}) as Record<string, unknown>;

    for (const pid of lockedIds) {
      if (JSON.stringify(prevMap[pid] ?? null) !== JSON.stringify(nextMap[pid] ?? null)) {
        const p = lockedMap.get(pid)!;
        await writePeriodAuditLog({
          branchId,
          periodId: pid,
          action: 'blocked_locked_period_write',
          actor,
          ipAddress,
          collectionKey: mapKey,
          details: { via: 'sync.periodMap' },
        });
        throw new PeriodLockedError({
          periodId: pid,
          periodName: p.name,
          lockReason: p.lockReason,
          lockedAt: p.lockedAt,
          lockedBy: p.lockedBy,
        });
      }
    }
  }
}

/**
 * Resolves the active unlocked fiscal period for automated agents/jobs (Sepidar, Print Agent, etc.):
 * Priority: System Default Period (if unlocked) -> first active unlocked period -> null if all locked.
 */
export async function resolveOpenPeriodForAutomation(branchId: string): Promise<{
  periodId: string | null;
  period?: Period;
  allLocked: boolean;
}> {
  const periods = await loadPeriodsForBranch(branchId);
  if (periods.length === 0) {
    return { periodId: null, allLocked: false };
  }
  const lockedMap = await getLockedPeriodsMap(branchId);
  const effectivePeriods = periods.map((p) => ({
    ...p,
    isLocked: Boolean(p.isLocked || lockedMap.has(p.id)),
  }));

  const defaultOpen = effectivePeriods.find((p) => p.isDefault && !p.isLocked);
  if (defaultOpen) return { periodId: defaultOpen.id, period: defaultOpen, allLocked: false };

  const activeOpen = effectivePeriods.find((p) => p.isActive !== false && !p.isLocked);
  if (activeOpen) return { periodId: activeOpen.id, period: activeOpen, allLocked: false };

  const anyOpen = effectivePeriods.find((p) => !p.isLocked);
  if (anyOpen) return { periodId: anyOpen.id, period: anyOpen, allLocked: false };

  const fallbackId = resolveDefaultPeriodId(effectivePeriods);
  const fallback = effectivePeriods.find((p) => p.id === fallbackId);
  return { periodId: fallback?.id || null, period: fallback, allLocked: true };
}

/**
 * Admin-only: Unified atomic Lock of a fiscal period across BOTH `Period.isLocked`
 * and `acc_period_controls.is_period_closed`, recording a full Audit Log entry.
 */
export async function lockPeriodUnified(
  branchId: string,
  periodId: string,
  reason: string,
  actor: AuthUserLike,
  ipAddress?: string
): Promise<{ period: Period; periods: Period[]; versions: Record<string, number> }> {
  if (!isAdminUser(actor)) {
    throw new Error('قفل کردن دوره مالی فقط توسط مدیر ارشد مجاز است.');
  }
  const cleanPeriodId = String(periodId || '').trim();
  const cleanReason = String(reason || '').trim().slice(0, 400);
  if (!cleanPeriodId) throw new Error('شناسه دوره مالی الزامی است.');

  const periods = await loadPeriodsForBranch(branchId);
  const target = periods.find((p) => p.id === cleanPeriodId);
  if (!target) {
    throw new Error('دوره مالی مورد نظر یافت نشد.');
  }

  const nowIso = new Date().toISOString();
  const actorLabel = actor.fullName || actor.username || 'مدیر ارشد';
  const nextPeriods = periods.map((p) =>
    p.id === cleanPeriodId
      ? {
          ...p,
          isLocked: true,
          lockedAt: nowIso,
          lockedBy: actorLabel,
          lockReason: cleanReason || p.lockReason || 'قفل دوره توسط مدیر سیستم',
        }
      : p
  );
  const updatedPeriod = nextPeriods.find((p) => p.id === cleanPeriodId)!;

  // Sync `periods` collection in PG
  const syncRes = await syncCollectionsDeltaToPg(
    actor,
    { periods: nextPeriods },
    {},
    ipAddress,
    undefined,
    branchId
  );
  if (!syncRes.ok) {
    throw new Error(syncRes.error || 'خطا در ذخیره وضعیت قفل دوره.');
  }

  // Sync `acc_period_controls.is_period_closed = TRUE`
  await syncAccountingPeriodLockFlag(branchId, cleanPeriodId, true, actorLabel, cleanReason);

  await writePeriodAuditLog({
    branchId,
    periodId: cleanPeriodId,
    action: 'period_locked',
    actor,
    ipAddress,
    collectionKey: 'periods',
    details: {
      periodName: updatedPeriod.name,
      reason: cleanReason || 'قفل دوره توسط مدیر سیستم',
      lockedAt: nowIso,
      lockedBy: actorLabel,
    },
  });

  return { period: updatedPeriod, periods: nextPeriods, versions: syncRes.versions };
}

/**
 * Admin-only: Unified atomic Unlock of a fiscal period across BOTH `Period.isLocked`
 * and `acc_period_controls.is_period_closed`, requiring a mandatory reason logged to Audit Log.
 */
export async function unlockPeriodUnified(
  branchId: string,
  periodId: string,
  reason: string,
  actor: AuthUserLike,
  ipAddress?: string
): Promise<{ period: Period; periods: Period[]; versions: Record<string, number> }> {
  if (!isAdminUser(actor)) {
    throw new Error('بازگشایی دوره مالی قفل‌شده فقط توسط مدیر ارشد مجاز است.');
  }
  const cleanPeriodId = String(periodId || '').trim();
  const cleanReason = String(reason || '').trim().slice(0, 400);
  if (!cleanPeriodId) throw new Error('شناسه دوره مالی الزامی است.');
  if (!cleanReason) {
    throw new Error('ثبت علت بازگشایی دوره مالی در گزارش ممیزی (Audit Log) الزامی است.');
  }

  const periods = await loadPeriodsForBranch(branchId);
  const target = periods.find((p) => p.id === cleanPeriodId);
  if (!target) {
    throw new Error('دوره مالی مورد نظر یافت نشد.');
  }

  const nowIso = new Date().toISOString();
  const actorLabel = actor.fullName || actor.username || 'مدیر ارشد';
  const nextPeriods = periods.map((p) =>
    p.id === cleanPeriodId
      ? {
          ...p,
          isLocked: false,
          unlockedAt: nowIso,
          unlockedBy: actorLabel,
          lockReason: cleanReason,
        }
      : p
  );
  const updatedPeriod = nextPeriods.find((p) => p.id === cleanPeriodId)!;

  const syncRes = await syncCollectionsDeltaToPg(
    actor,
    { periods: nextPeriods },
    {},
    ipAddress,
    undefined,
    branchId
  );
  if (!syncRes.ok) {
    throw new Error(syncRes.error || 'خطا در ذخیره وضعیت بازگشایی دوره.');
  }

  // Sync `acc_period_controls.is_period_closed = FALSE`
  await syncAccountingPeriodLockFlag(branchId, cleanPeriodId, false, actorLabel, cleanReason);

  await writePeriodAuditLog({
    branchId,
    periodId: cleanPeriodId,
    action: 'period_unlocked',
    actor,
    ipAddress,
    collectionKey: 'periods',
    details: {
      periodName: updatedPeriod.name,
      reason: cleanReason,
      unlockedAt: nowIso,
      unlockedBy: actorLabel,
    },
  });

  return { period: updatedPeriod, periods: nextPeriods, versions: syncRes.versions };
}

/**
 * Admin-only: Sets a single fiscal period as the System Default Period.
 */
export async function setDefaultPeriodUnified(
  branchId: string,
  periodId: string,
  actor: AuthUserLike,
  ipAddress?: string
): Promise<{ period: Period; periods: Period[]; versions: Record<string, number> }> {
  if (!isAdminUser(actor)) {
    throw new Error('تعیین دوره پیش‌فرض سیستم فقط توسط مدیر ارشد مجاز است.');
  }
  const cleanPeriodId = String(periodId || '').trim();
  const periods = await loadPeriodsForBranch(branchId);
  const target = periods.find((p) => p.id === cleanPeriodId);
  if (!target) {
    throw new Error('دوره مالی مورد نظر یافت نشد.');
  }

  const nextPeriods = periods.map((p) => ({
    ...p,
    isDefault: p.id === cleanPeriodId,
  }));
  const updatedPeriod = nextPeriods.find((p) => p.id === cleanPeriodId)!;

  const syncRes = await syncCollectionsDeltaToPg(
    actor,
    { periods: nextPeriods },
    {},
    ipAddress,
    undefined,
    branchId
  );
  if (!syncRes.ok) {
    throw new Error(syncRes.error || 'خطا در ثبت دوره پیش‌فرض سیستم.');
  }

  await writePeriodAuditLog({
    branchId,
    periodId: cleanPeriodId,
    action: 'period_set_default',
    actor,
    ipAddress,
    collectionKey: 'periods',
    details: { periodName: updatedPeriod.name },
  });

  return { period: updatedPeriod, periods: nextPeriods, versions: syncRes.versions };
}

async function syncAccountingPeriodLockFlag(
  branchId: string,
  periodId: string,
  isLocked: boolean,
  actorLabel: string,
  reason: string
): Promise<void> {
  try {
    // Ensure acc_period_controls row exists first
    await getPeriodControl(branchId, periodId);
    const pool = await getPgPoolAsync(branchId);
    if (!pool) return;
    if (isLocked) {
      await pool.query(
        `UPDATE acc_period_controls
         SET is_period_closed = TRUE, closed_by = $1, closed_at = NOW(), updated_at = NOW()
         WHERE branch_id = $2 AND period_id = $3`,
        [actorLabel, branchId, periodId]
      );
    } else {
      await pool.query(
        `UPDATE acc_period_controls
         SET is_period_closed = FALSE, reopened_reason = $1, updated_at = NOW()
         WHERE branch_id = $2 AND period_id = $3`,
        [reason, branchId, periodId]
      );
    }
  } catch {
    // Ignore if accounting tables are not yet initialized on this branch
  }
}

/**
 * Helper to extract periodId from common Express request shapes (body, query, params, headers).
 */
export function extractPeriodIdFromRequest(req: {
  body?: any;
  query?: any;
  params?: any;
  headers?: any;
}): string {
  const candidates = [
    req.params?.periodId,
    req.body?.periodId,
    req.body?.targetPeriodId,
    req.query?.periodId,
    req.headers?.['x-period-id'],
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return '';
}

/**
 * Sends a standardized HTTP 423 JSON response for `PeriodLockedError`.
 */
export function sendPeriodLockedResponse(res: any, err: PeriodLockedError): void {
  res.status(423).json({
    ok: false,
    code: 'PERIOD_LOCKED',
    periodId: err.periodId,
    periodName: err.periodName,
    lockReason: err.lockReason,
    lockedAt: err.lockedAt,
    lockedBy: err.lockedBy,
    error: err.message,
  });
}

/**
 * Express middleware guarding mutating endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) against writes
 * into locked fiscal periods (`HTTP 423`). Allows read-only preview routes & explicit unlock/reopen routes.
 */
export function createPeriodLockMiddleware(options: {
  source: string;
  extractBranchId: (req: any) => string;
  allowPathPatterns?: RegExp[];
  fallbackToDefaultPeriod?: boolean;
}) {
  return async (req: any, res: any, next: any) => {
    try {
      const method = String(req.method || 'GET').toUpperCase();
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
        return next();
      }
      const reqPath = String(req.path || req.originalUrl || '');
      if (options.allowPathPatterns?.some((re) => re.test(reqPath))) {
        return next();
      }
      const branchId = String(req.branchId || options.extractBranchId(req) || 'main').trim();
      let periodId = extractPeriodIdFromRequest(req);
      if (!periodId && options.fallbackToDefaultPeriod) {
        const auto = await resolveOpenPeriodForAutomation(branchId);
        if (auto.allLocked && auto.periodId) {
          periodId = auto.periodId;
        }
      }
      if (!periodId) {
        return next();
      }
      await assertPeriodNotLocked(branchId, periodId, {
        action: `${method} ${reqPath}`,
        actor: req.authUser || null,
        ipAddress: req.ip || (req.headers?.['x-forwarded-for'] ? String(req.headers['x-forwarded-for']) : undefined),
        source: options.source,
      });
      return next();
    } catch (err: any) {
      if (isPeriodLockedError(err)) {
        sendPeriodLockedResponse(res, err);
        return;
      }
      return next();
    }
  };
}

