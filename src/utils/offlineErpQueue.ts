/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Offline-First Transactional ERP Operations Queue (IndexedDB + localStorage fallback).
 * Ensures ERP operations (Purchase Invoices, Receipts, POS Sales, Inventory Transfers/Movements,
 * Stock Count Adjustments, Waste/Surplus) never halt when the server is unreachable.
 * Issues deterministic temporary document numbers (`TEMP-...`) with idempotency keys,
 * and automatically replays queued operations FIFO upon reconnect to acquire official server numbers.
 */

import { getAuthToken, getSyncBranchId } from '../services/postgresSyncService';

export interface OfflineErpOperation {
  id: string;
  idempotencyKey: string;
  endpoint: string;
  method: 'POST' | 'PUT' | 'PATCH';
  body: Record<string, unknown>;
  branchId: string;
  periodId: string;
  docTypeLabel: string;
  tempDocNo: string;
  status: 'pending' | 'syncing' | 'failed';
  retries: number;
  lastError?: string | null;
  createdAt: string;
}

export interface OfflineSyncMapping {
  tempDocNo: string;
  officialDocNo: string;
  docTypeLabel: string;
  syncedAt: string;
}

export interface OfflineErpQueueSnapshot {
  isOnline: boolean;
  isSyncing: boolean;
  operations: OfflineErpOperation[];
  pendingCount: number;
  failedCount: number;
  recentMappings: OfflineSyncMapping[];
}

export class ServerUnavailableError extends Error {
  readonly isNetworkUnavailable = true;
  readonly httpStatus?: number;
  constructor(message: string, httpStatus?: number) {
    super(message);
    this.name = 'ServerUnavailableError';
    this.httpStatus = httpStatus;
  }
}

const IDB_NAME = 'gatan_erp_tx_outbox_v1';
const IDB_STORE = 'operations';
const LS_FALLBACK_KEY = 'gatan_erp_tx_outbox_fallback_v1';
const LS_MAPPINGS_KEY = 'gatan_erp_tx_synced_mappings_v1';
const LS_TEMP_SEQ_KEY = 'gatan_erp_tx_temp_seq_v1';

let isSyncingNow = false;
let autoSyncTimer: ReturnType<typeof setInterval> | null = null;
let autoSyncStarted = false;
const listeners = new Set<(snap: OfflineErpQueueSnapshot) => void>();

export function isServerUnreachableError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof ServerUnavailableError) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const anyErr = err as any;
  if (anyErr?.isNetworkUnavailable) return true;
  if (typeof anyErr?.httpStatus === 'number' && [0, 502, 503, 504].includes(anyErr.httpStatus)) {
    return true;
  }
  const msg = String(anyErr?.message || err || '').toLowerCase();
  if (
    anyErr?.name === 'TypeError' ||
    anyErr?.name === 'AbortError' ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('err_connection') ||
    msg.includes('econnrefused') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504')
  ) {
    return true;
  }
  return false;
}

export function generateTempDocNo(prefix: string): string {
  let nextSeq = 1;
  try {
    const prev = Number(localStorage.getItem(LS_TEMP_SEQ_KEY) || '0');
    nextSeq = Number.isFinite(prev) && prev >= 0 ? prev + 1 : 1;
    localStorage.setItem(LS_TEMP_SEQ_KEY, String(nextSeq));
  } catch {
    nextSeq = Math.floor(Date.now() % 100000);
  }
  const cleanPrefix = String(prefix || 'DOC').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return `TEMP-${cleanPrefix}-${String(nextSeq).padStart(4, '0')}`;
}

export function generateIdempotencyKey(scope: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `offline:${scope}:${rand}`;
}

function openOutboxDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readLsFallback(): OfflineErpOperation[] {
  try {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLsFallback(ops: OfflineErpOperation[]): void {
  try {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(ops));
  } catch {
    // quota exceeded
  }
}

export function getRecentSyncedMappings(): OfflineSyncMapping[] {
  try {
    const raw = localStorage.getItem(LS_MAPPINGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function recordSyncedMapping(mapping: OfflineSyncMapping): void {
  try {
    const prev = getRecentSyncedMappings();
    const next = [mapping, ...prev].slice(0, 40);
    localStorage.setItem(LS_MAPPINGS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export async function listOfflineErpOps(): Promise<OfflineErpOperation[]> {
  const db = await openOutboxDb();
  if (!db) {
    return readLsFallback().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as OfflineErpOperation[]) : [];
        rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        resolve(rows);
      };
      req.onerror = () => resolve(readLsFallback());
    } catch {
      resolve(readLsFallback());
    }
  });
}

async function putOfflineErpOp(op: OfflineErpOperation): Promise<void> {
  const db = await openOutboxDb();
  if (!db) {
    const all = readLsFallback().filter((x) => x.id !== op.id);
    all.push(op);
    writeLsFallback(all);
    return;
  }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(op);
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        const all = readLsFallback().filter((x) => x.id !== op.id);
        all.push(op);
        writeLsFallback(all);
        resolve();
      };
    } catch {
      resolve();
    }
  });
}

export async function removeOfflineErpOp(id: string): Promise<void> {
  const db = await openOutboxDb();
  if (!db) {
    writeLsFallback(readLsFallback().filter((x) => x.id !== id));
    await notifyListeners();
    return;
  }
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  await notifyListeners();
}

export async function getOfflineErpQueueSnapshot(): Promise<OfflineErpQueueSnapshot> {
  const operations = await listOfflineErpOps();
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  return {
    isOnline,
    isSyncing: isSyncingNow,
    operations,
    pendingCount: operations.filter((o) => o.status !== 'failed').length,
    failedCount: operations.filter((o) => o.status === 'failed').length,
    recentMappings: getRecentSyncedMappings(),
  };
}

async function notifyListeners(): Promise<void> {
  if (listeners.size === 0) return;
  const snap = await getOfflineErpQueueSnapshot();
  listeners.forEach((cb) => {
    try {
      cb(snap);
    } catch {
      // ignore subscriber error
    }
  });
}

export function subscribeOfflineErpQueue(
  cb: (snap: OfflineErpQueueSnapshot) => void
): () => void {
  listeners.add(cb);
  void getOfflineErpQueueSnapshot().then(cb);
  return () => {
    listeners.delete(cb);
  };
}

export async function enqueueOfflineErpOp(params: {
  endpoint: string;
  method?: 'POST' | 'PUT' | 'PATCH';
  body: Record<string, unknown>;
  branchId?: string;
  periodId: string;
  docTypeLabel: string;
  tempPrefix: string;
  idempotencyKey?: string;
}): Promise<OfflineErpOperation> {
  const idempotencyKey = params.idempotencyKey || generateIdempotencyKey(params.tempPrefix);
  const tempDocNo = generateTempDocNo(params.tempPrefix);
  const bodyWithKey: Record<string, unknown> = {
    ...params.body,
    sourceKey: (params.body.sourceKey as string | undefined) || idempotencyKey,
  };
  const op: OfflineErpOperation = {
    id: `offop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    idempotencyKey,
    endpoint: params.endpoint,
    method: params.method || 'POST',
    body: bodyWithKey,
    branchId: params.branchId || getSyncBranchId(),
    periodId: params.periodId,
    docTypeLabel: params.docTypeLabel,
    tempDocNo,
    status: 'pending',
    retries: 0,
    lastError: null,
    createdAt: new Date().toISOString(),
  };
  await putOfflineErpOp(op);
  await notifyListeners();
  return op;
}

function extractOfficialDocNo(data: any): string {
  if (!data || typeof data !== 'object') return '';
  return String(
    data.invoice?.docNo ||
      data.invoice?.invoiceNo ||
      data.receipt?.receiptNo ||
      data.movement?.movementNo ||
      data.outMovement?.movementNo ||
      data.entry?.docNo ||
      data.order?.orderNo ||
      ''
  ).trim();
}

export async function retryFailedOfflineOps(): Promise<void> {
  const ops = await listOfflineErpOps();
  for (const op of ops) {
    if (op.status === 'failed') {
      await putOfflineErpOp({ ...op, status: 'pending', lastError: null });
    }
  }
  await notifyListeners();
  await flushOfflineErpQueue();
}

export async function flushOfflineErpQueue(): Promise<{
  syncedCount: number;
  failedCount: number;
  remainingCount: number;
  mappings: OfflineSyncMapping[];
}> {
  if (isSyncingNow) {
    const cur = await listOfflineErpOps();
    return {
      syncedCount: 0,
      failedCount: cur.filter((o) => o.status === 'failed').length,
      remainingCount: cur.length,
      mappings: [],
    };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const cur = await listOfflineErpOps();
    return {
      syncedCount: 0,
      failedCount: cur.filter((o) => o.status === 'failed').length,
      remainingCount: cur.length,
      mappings: [],
    };
  }

  const allOps = await listOfflineErpOps();
  const pendingOps = allOps.filter((o) => o.status === 'pending' || o.status === 'syncing');
  if (pendingOps.length === 0) {
    return {
      syncedCount: 0,
      failedCount: allOps.filter((o) => o.status === 'failed').length,
      remainingCount: allOps.length,
      mappings: [],
    };
  }

  isSyncingNow = true;
  await notifyListeners();

  let syncedCount = 0;
  let failedCount = 0;
  const mappings: OfflineSyncMapping[] = [];

  try {
    const token = getAuthToken();
    for (const op of pendingOps) {
      await putOfflineErpOp({ ...op, status: 'syncing' });
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'x-branch-id': op.branchId || getSyncBranchId(),
          'x-idempotency-key': op.idempotencyKey,
        };
        if (token) headers.Authorization = `Bearer ${token}`;

        const res = await fetch(op.endpoint, {
          method: op.method,
          headers,
          body: JSON.stringify(op.body),
        });

        if ([502, 503, 504].includes(res.status)) {
          await putOfflineErpOp({ ...op, status: 'pending', retries: op.retries + 1 });
          break; // Server still unreachable — stop loop and keep remaining ops queued
        }

        const data = await res.json().catch(() => ({ ok: false, error: 'پاسخ نامعتبر از سرور' }));
        if (!res.ok || data?.ok === false) {
          if (res.status === 401 || res.status === 403) {
            // Auth expired — pause queue until user re-authenticates
            await putOfflineErpOp({
              ...op,
              status: 'pending',
              lastError: 'نشست کاربری منقضی شده است؛ پس از ورود مجدد همگام‌سازی انجام می‌شود.',
            });
            break;
          }
          // Deterministic 4xx validation error
          failedCount++;
          await putOfflineErpOp({
            ...op,
            status: 'failed',
            retries: op.retries + 1,
            lastError: String(data?.error || `خطای سرور (${res.status})`),
          });
          continue;
        }

        // Success! Remove from queue and record temp -> official doc number mapping
        const officialDocNo = extractOfficialDocNo(data);
        const mapping: OfflineSyncMapping = {
          tempDocNo: op.tempDocNo,
          officialDocNo: officialDocNo || op.tempDocNo,
          docTypeLabel: op.docTypeLabel,
          syncedAt: new Date().toISOString(),
        };
        recordSyncedMapping(mapping);
        mappings.push(mapping);
        await removeOfflineErpOp(op.id);
        syncedCount++;
      } catch (err) {
        // Network error — keep pending and stop flushing for now
        await putOfflineErpOp({
          ...op,
          status: 'pending',
          retries: op.retries + 1,
          lastError: err instanceof Error ? err.message : 'عدم دسترسی به سرور',
        });
        break;
      }
    }
  } finally {
    isSyncingNow = false;
    await notifyListeners();
  }

  if (syncedCount > 0 && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('gatan:erp-offline-synced', {
        detail: { syncedCount, mappings },
      })
    );
  }

  const remaining = await listOfflineErpOps();
  return {
    syncedCount,
    failedCount,
    remainingCount: remaining.length,
    mappings,
  };
}

export function startOfflineErpAutoSync(): () => void {
  if (typeof window === 'undefined') return () => undefined;
  if (autoSyncStarted) return () => undefined;
  autoSyncStarted = true;

  const onOnline = () => {
    void notifyListeners();
    void flushOfflineErpQueue();
  };
  const onOffline = () => {
    void notifyListeners();
  };

  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);

  autoSyncTimer = setInterval(() => {
    if (navigator.onLine) {
      void listOfflineErpOps().then((ops) => {
        if (ops.some((o) => o.status === 'pending')) {
          void flushOfflineErpQueue();
        }
      });
    }
  }, 12000);

  // Run one initial flush attempt if there are pending ops from a previous session
  setTimeout(() => {
    if (navigator.onLine) void flushOfflineErpQueue();
  }, 3000);

  return () => {
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
    if (autoSyncTimer) {
      clearInterval(autoSyncTimer);
      autoSyncTimer = null;
    }
    autoSyncStarted = false;
  };
}
