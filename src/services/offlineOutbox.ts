/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Persistent Offline-First Outbox Queue & Fast Record-Level Delta Merger
 */

import type { AppDatabase } from '../types';
import {
  type OfflineOutboxState,
  loadOfflineOutboxFromIDB,
  saveOfflineOutboxToIDB,
  clearOfflineOutboxInIDB,
} from '../utils/idbStorage';
import type { CollectionRecordDelta, RecordPatchPayload } from './postgresSyncService';

export function createEmptyOutbox(branchId: string): OfflineOutboxState {
  return {
    branchId,
    recordPatches: {},
    fullChanges: {},
    baseVersions: {},
    pendingCount: 0,
    updatedAt: new Date().toISOString(),
  };
}

export function countOutboxPendingOperations(outbox: OfflineOutboxState | null | undefined): number {
  if (!outbox) return 0;
  let total = 0;
  for (const patch of Object.values(outbox.recordPatches || {})) {
    total += Object.keys(patch.upserts || {}).length;
    total += (patch.deletes || []).length;
  }
  total += Object.keys(outbox.fullChanges || {}).length;
  return total;
}

/**
 * Merges a newly computed delta (recordPatches + fullChanges) into the persistent
 * IndexedDB Outbox Queue for the active branch. Safe across page refreshes & disconnects.
 */
export async function enqueueOfflineChanges(
  branchId: string,
  changes: Record<string, unknown>,
  recordPatches: Record<string, RecordPatchPayload>,
  baseVersions: Record<string, number>
): Promise<OfflineOutboxState> {
  const existing = (await loadOfflineOutboxFromIDB(branchId)) || createEmptyOutbox(branchId);
  const next: OfflineOutboxState = {
    branchId,
    recordPatches: { ...existing.recordPatches },
    fullChanges: { ...existing.fullChanges },
    baseVersions: { ...existing.baseVersions },
    pendingCount: 0,
    updatedAt: new Date().toISOString(),
  };

  for (const [key, ver] of Object.entries(baseVersions || {})) {
    if (!(key in next.baseVersions) && typeof ver === 'number' && ver > 0) {
      next.baseVersions[key] = ver;
    }
  }

  for (const [key, val] of Object.entries(changes || {})) {
    // Full change supersedes any prior recordPatch for the same collection
    delete next.recordPatches[key];
    next.fullChanges[key] = val;
  }

  for (const [key, patch] of Object.entries(recordPatches || {})) {
    if (key in next.fullChanges) {
      // If a full collection blob was already queued, apply this record patch onto it in memory
      const prevArr = next.fullChanges[key];
      if (Array.isArray(prevArr)) {
        next.fullChanges[key] = applyRecordDeltaToArray(prevArr, {
          upserts: (patch.upserts || []).map((u) => ({
            id: u.id,
            sortOrder: u.sortOrder ?? -1,
            data: u.data,
          })),
          deletes: patch.deletes || [],
          version: next.baseVersions[key] || 1,
        });
      }
      continue;
    }

    const currentPatch = next.recordPatches[key]
      ? {
          upserts: { ...next.recordPatches[key].upserts },
          deletes: [...next.recordPatches[key].deletes],
        }
      : { upserts: {}, deletes: [] };

    const deleteSet = new Set<string>(currentPatch.deletes);

    for (const delId of patch.deletes || []) {
      const cleanId = String(delId || '').trim();
      if (!cleanId) continue;
      delete currentPatch.upserts[cleanId];
      deleteSet.add(cleanId);
    }

    for (const u of patch.upserts || []) {
      const cleanId = String(u.id || '').trim();
      if (!cleanId) continue;
      deleteSet.delete(cleanId);
      currentPatch.upserts[cleanId] = {
        id: cleanId,
        sortOrder: typeof u.sortOrder === 'number' ? u.sortOrder : -1,
        data: u.data,
      };
    }

    currentPatch.deletes = Array.from(deleteSet);
    if (Object.keys(currentPatch.upserts).length > 0 || currentPatch.deletes.length > 0) {
      next.recordPatches[key] = currentPatch;
    } else {
      delete next.recordPatches[key];
    }
  }

  next.pendingCount = countOutboxPendingOperations(next);
  if (next.pendingCount === 0) {
    await clearOfflineOutboxInIDB(branchId);
  } else {
    await saveOfflineOutboxToIDB(branchId, next);
  }
  return next;
}

/**
 * Converts a stored OfflineOutboxState into payloads suitable for `syncDeltaToPostgres`.
 */
export function buildSyncPayloadsFromOutbox(outbox: OfflineOutboxState): {
  changes: Record<string, unknown>;
  recordPatches: Record<string, RecordPatchPayload>;
  baseVersions: Record<string, number>;
  touchedKeys: string[];
} {
  const changes: Record<string, unknown> = { ...(outbox.fullChanges || {}) };
  const recordPatches: Record<string, RecordPatchPayload> = {};
  for (const [key, entry] of Object.entries(outbox.recordPatches || {})) {
    const upserts = Object.values(entry.upserts || {});
    const deletes = entry.deletes || [];
    if (upserts.length > 0 || deletes.length > 0) {
      recordPatches[key] = { upserts, deletes };
    }
  }
  const touchedKeys = Array.from(
    new Set([...Object.keys(changes), ...Object.keys(recordPatches)])
  );
  return {
    changes,
    recordPatches,
    baseVersions: { ...(outbox.baseVersions || {}) },
    touchedKeys,
  };
}

/**
 * Applies an incremental server record delta (upserts + deletes) onto an existing array
 * in O(n) without touching unrelated collections or running full-DB migration.
 */
export function applyRecordDeltaToArray(
  currentArray: unknown,
  delta: CollectionRecordDelta
): Array<Record<string, unknown>> {
  const base = Array.isArray(currentArray) ? (currentArray as Array<Record<string, unknown>>) : [];
  const deleteSet = new Set<string>(delta.deletes || []);
  const upsertMap = new Map<string, { sortOrder: number; data: Record<string, unknown> }>();

  for (const u of delta.upserts || []) {
    const id = String(u.id || (u.data as any)?.id || '').trim();
    if (!id) continue;
    upsertMap.set(id, { sortOrder: u.sortOrder, data: u.data });
  }

  const next: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();

  for (let i = 0; i < base.length; i++) {
    const item = base[i];
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (id && deleteSet.has(id)) continue;
    if (id && upsertMap.has(id)) {
      next.push(upsertMap.get(id)!.data);
      seen.add(id);
    } else {
      next.push(item);
      if (id) seen.add(id);
    }
  }

  // Append newly added records (sorted by sortOrder when available)
  const newcomers: Array<{ sortOrder: number; data: Record<string, unknown> }> = [];
  for (const [id, entry] of upsertMap.entries()) {
    if (!seen.has(id) && !deleteSet.has(id)) {
      newcomers.push(entry);
    }
  }
  newcomers.sort((a, b) => a.sortOrder - b.sortOrder);
  for (const entry of newcomers) {
    next.push(entry.data);
  }

  return next;
}

/**
 * Merges incoming recordDeltas and fullCollections into an AppDatabase snapshot.
 * Only replaces the exact collections that changed (preserving referential equality
 * for all unchanged collections so React renders stay super fast).
 */
export function applyServerDeltasToDb(
  currentDb: AppDatabase,
  recordDeltas: Record<string, CollectionRecordDelta>,
  fullCollections: Record<string, unknown>
): { nextDb: AppDatabase; changedKeys: string[] } {
  const changedKeys: string[] = [];
  const nextDb: AppDatabase = { ...currentDb };

  for (const [key, delta] of Object.entries(recordDeltas || {})) {
    if ((delta.upserts?.length || 0) === 0 && (delta.deletes?.length || 0) === 0) {
      continue;
    }
    (nextDb as any)[key] = applyRecordDeltaToArray((currentDb as any)[key], delta);
    changedKeys.push(key);
  }

  for (const [key, val] of Object.entries(fullCollections || {})) {
    (nextDb as any)[key] = val;
    if (!changedKeys.includes(key)) {
      changedKeys.push(key);
    }
  }

  return { nextDb, changedKeys };
}

/**
 * Downloads an emergency JSON backup of unsent offline outbox changes
 * so users have 100% peace of mind during prolonged server/internet outages.
 */
export async function downloadEmergencyOutboxJson(branchId: string): Promise<boolean> {
  const outbox = await loadOfflineOutboxFromIDB(branchId);
  if (!outbox || countOutboxPendingOperations(outbox) === 0) {
    return false;
  }
  const envelope = {
    format: 'gatan-offline-outbox-backup',
    exportedAt: new Date().toISOString(),
    branchId,
    pendingCount: outbox.pendingCount,
    outbox,
  };
  const blob = new Blob([JSON.stringify(envelope, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.href = url;
  a.download = `Gatan_Offline_Queue_${branchId}_${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return true;
}
