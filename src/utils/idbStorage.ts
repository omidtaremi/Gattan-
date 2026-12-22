/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ماژول ذخیره‌سازی نامحدود پایگاه داده در IndexedDB مرورگر
 * شامل ذخیره دیتابیس شعبه‌ها، متادیتای نسخه‌ها (Version-Diff Hydration)
 * و صف ارسال آفلاین پایدار (Persistent Offline Outbox Queue)
 */

import { AppDatabase } from '../types';
import { DEFAULT_BRANCH_ID } from '../shared/branches';

const DB_NAME = 'GatanSystemDatabase';
const DB_VERSION = 3;
const STORE_NAME = 'app_state';
export const DAILY_BACKUPS_STORE = 'daily_backups';
export const BACKUP_CONFIG_STORE = 'backup_config';
export const SYNC_META_STORE = 'sync_meta';
export const OFFLINE_OUTBOX_STORE = 'offline_outbox';
const RECORD_KEY = 'gatan_system_db';

export function getBranchRecordKey(branchId?: string): string {
  const clean = String(branchId || '').trim();
  if (!clean || clean === DEFAULT_BRANCH_ID) {
    return RECORD_KEY;
  }
  return `gatan_branch_db_${clean}`;
}

export const BRANCH_SYNC_META_CACHE_VERSION = 3;

export interface BranchSyncMeta {
  branchId: string;
  versions: Record<string, number>;
  hydratedFull: boolean;
  lastSyncedAt: string;
  cacheVersion?: number;
}

export interface OfflineOutboxRecordPatch {
  upserts: Record<string, { id: string; sortOrder: number; data: Record<string, unknown> }>;
  deletes: string[];
}

export interface OfflineOutboxState {
  branchId: string;
  recordPatches: Record<string, OfflineOutboxRecordPatch>;
  fullChanges: Record<string, unknown>;
  baseVersions: Record<string, number>;
  pendingCount: number;
  updatedAt: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function getGatanIDB(): Promise<IDBDatabase> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.reject(new Error('IndexedDB is not supported in this browser environment'));
  }

  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      try {
        const request = window.indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
          if (!db.objectStoreNames.contains(DAILY_BACKUPS_STORE)) {
            db.createObjectStore(DAILY_BACKUPS_STORE, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(BACKUP_CONFIG_STORE)) {
            db.createObjectStore(BACKUP_CONFIG_STORE);
          }
          if (!db.objectStoreNames.contains(SYNC_META_STORE)) {
            db.createObjectStore(SYNC_META_STORE);
          }
          if (!db.objectStoreNames.contains(OFFLINE_OUTBOX_STORE)) {
            db.createObjectStore(OFFLINE_OUTBOX_STORE);
          }
        };

        request.onsuccess = () => {
          resolve(request.result);
        };

        request.onerror = () => {
          dbPromise = null;
          reject(request.error);
        };
      } catch (err) {
        dbPromise = null;
        reject(err);
      }
    });
  }

  return dbPromise;
}

/**
 * ذخیره ایمن دیتابیس شعبه در IndexedDB با ظرفیت نامحدود (صدها مگابایت)
 */
export async function saveToIndexedDB(database: AppDatabase, branchId?: string): Promise<boolean> {
  try {
    const db = await getGatanIDB();
    const recordKey = getBranchRecordKey(branchId);
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);

        try {
          store.put(database, recordKey);
        } catch (_cloneErr) {
          const cleanCopy = JSON.parse(JSON.stringify(database));
          store.put(cleanCopy, recordKey);
        }

        tx.oncomplete = () => resolve(true);
        tx.onerror = (e) => {
          console.warn('IndexedDB put error:', e);
          resolve(false);
        };
        tx.onabort = () => resolve(false);
      } catch (innerErr) {
        console.warn('IndexedDB transaction error:', innerErr);
        resolve(false);
      }
    });
  } catch (err) {
    console.warn('IndexedDB unavailable for save:', err);
    return false;
  }
}

/**
 * ذخیره اتمیک اسنپ‌شات دیتابیس شعبه و متادیتای نسخه‌ها در یک تراکنش واحد IndexedDB
 * تا هرگز sync_meta (نسخه‌ها و hydratedFull) از دیتای واقعی جلوتر نیفتد.
 */
export async function saveBranchSnapshotAndMetaToIDB(
  branchId: string,
  database: AppDatabase,
  meta: BranchSyncMeta
): Promise<boolean> {
  try {
    const db = await getGatanIDB();
    const cleanBranch = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
    const recordKey = getBranchRecordKey(cleanBranch);
    const metaKey = `sync_meta_${cleanBranch}`;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction([STORE_NAME, SYNC_META_STORE], 'readwrite');
        const appStore = tx.objectStore(STORE_NAME);
        const metaStore = tx.objectStore(SYNC_META_STORE);

        try {
          appStore.put(database, recordKey);
        } catch (_cloneErr) {
          const cleanCopy = JSON.parse(JSON.stringify(database));
          appStore.put(cleanCopy, recordKey);
        }
        metaStore.put(meta, metaKey);

        tx.oncomplete = () => resolve(true);
        tx.onerror = (e) => {
          console.warn('IndexedDB atomic snapshot+meta error:', e);
          resolve(false);
        };
        tx.onabort = () => resolve(false);
      } catch (innerErr) {
        console.warn('IndexedDB atomic transaction error:', innerErr);
        resolve(false);
      }
    });
  } catch (err) {
    console.warn('IndexedDB unavailable for atomic snapshot+meta save:', err);
    return false;
  }
}

/**
 * بازیابی دیتابیس شعبه از IndexedDB
 */
export async function loadFromIndexedDB(branchId?: string): Promise<AppDatabase | null> {
  try {
    const db = await getGatanIDB();
    const recordKey = getBranchRecordKey(branchId);
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const request = store.get(recordKey);

        request.onsuccess = () => {
          const val = request.result;
          if (val && typeof val === 'object') {
            resolve(val as AppDatabase);
          } else {
            resolve(null);
          }
        };

        request.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch (innerErr) {
        console.warn('IndexedDB transaction read error:', innerErr);
        resolve(null);
      }
    });
  } catch (err) {
    console.warn('IndexedDB unavailable for load:', err);
    return null;
  }
}

export async function deleteBranchFromIndexedDB(branchId: string): Promise<boolean> {
  if (!branchId || branchId === DEFAULT_BRANCH_ID) return false;
  try {
    const db = await getGatanIDB();
    const recordKey = getBranchRecordKey(branchId);
    return new Promise((resolve) => {
      try {
        const tx = db.transaction([STORE_NAME, SYNC_META_STORE, OFFLINE_OUTBOX_STORE], 'readwrite');
        tx.objectStore(STORE_NAME).delete(recordKey);
        tx.objectStore(SYNC_META_STORE).delete(`sync_meta_${branchId}`);
        tx.objectStore(OFFLINE_OUTBOX_STORE).delete(`outbox_${branchId}`);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  } catch {
    return false;
  }
}

/**
 * پاکسازی کامل کش محلی شعبه (حتی شعبه مرکزی) پیش از رفرش پس از بازیابی دیتابیس از سرور
 * تا مرورگر پس از ریلود، داده‌های تازه را مستقیماً از PostgreSQL بارگذاری کند.
 */
export async function clearBranchCacheForReload(branchId?: string): Promise<boolean> {
  const cleanId = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
  const recordKey = getBranchRecordKey(cleanId);
  try {
    localStorage.removeItem(recordKey);
    if (cleanId === DEFAULT_BRANCH_ID) {
      localStorage.removeItem(RECORD_KEY);
    }
  } catch {
    // ignore storage restriction
  }
  try {
    const db = await getGatanIDB();
    return new Promise((resolve) => {
      try {
        const tx = db.transaction([STORE_NAME, SYNC_META_STORE, OFFLINE_OUTBOX_STORE], 'readwrite');
        tx.objectStore(STORE_NAME).delete(recordKey);
        tx.objectStore(SYNC_META_STORE).delete(`sync_meta_${cleanId}`);
        tx.objectStore(OFFLINE_OUTBOX_STORE).delete(`outbox_${cleanId}`);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  } catch {
    return false;
  }
}

export async function saveSharedMetaToIndexedDB<T>(key: string, value: T): Promise<boolean> {
  try {
    const db = await getGatanIDB();
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const req = store.put(value, `gatan_shared_${key}`);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  } catch {
    return false;
  }
}

export async function loadSharedMetaFromIndexedDB<T>(key: string): Promise<T | null> {
  try {
    const db = await getGatanIDB();
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(`gatan_shared_${key}`);
        req.onsuccess = () => resolve((req.result as T) ?? null);
        req.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

// ============================================================================
// Version-Diff Hydration Cache Metadata (Per-Branch)
// ============================================================================

export async function saveBranchSyncMetaToIDB(
  branchId: string,
  meta: BranchSyncMeta
): Promise<boolean> {
  try {
    const db = await getGatanIDB();
    const key = `sync_meta_${String(branchId || DEFAULT_BRANCH_ID).trim()}`;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(SYNC_META_STORE, 'readwrite');
        tx.objectStore(SYNC_META_STORE).put(meta, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  } catch {
    return false;
  }
}

export async function loadBranchSyncMetaFromIDB(branchId: string): Promise<BranchSyncMeta | null> {
  try {
    const db = await getGatanIDB();
    const key = `sync_meta_${String(branchId || DEFAULT_BRANCH_ID).trim()}`;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(SYNC_META_STORE, 'readonly');
        const req = tx.objectStore(SYNC_META_STORE).get(key);
        req.onsuccess = () => resolve((req.result as BranchSyncMeta) ?? null);
        req.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

// ============================================================================
// Persistent Offline Outbox Queue (Survives Refresh / Tab Close / Disconnect)
// ============================================================================

export async function saveOfflineOutboxToIDB(
  branchId: string,
  outbox: OfflineOutboxState
): Promise<boolean> {
  try {
    const db = await getGatanIDB();
    const key = `outbox_${String(branchId || DEFAULT_BRANCH_ID).trim()}`;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(OFFLINE_OUTBOX_STORE, 'readwrite');
        const store = tx.objectStore(OFFLINE_OUTBOX_STORE);
        let req: IDBRequest<IDBValidKey>;
        try {
          req = store.put(outbox, key);
        } catch {
          req = store.put(JSON.parse(JSON.stringify(outbox)), key);
        }
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  } catch {
    return false;
  }
}

export async function loadOfflineOutboxFromIDB(
  branchId: string
): Promise<OfflineOutboxState | null> {
  try {
    const db = await getGatanIDB();
    const key = `outbox_${String(branchId || DEFAULT_BRANCH_ID).trim()}`;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(OFFLINE_OUTBOX_STORE, 'readonly');
        const req = tx.objectStore(OFFLINE_OUTBOX_STORE).get(key);
        req.onsuccess = () => resolve((req.result as OfflineOutboxState) ?? null);
        req.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

export async function clearOfflineOutboxInIDB(branchId: string): Promise<boolean> {
  try {
    const db = await getGatanIDB();
    const key = `outbox_${String(branchId || DEFAULT_BRANCH_ID).trim()}`;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(OFFLINE_OUTBOX_STORE, 'readwrite');
        const req = tx.objectStore(OFFLINE_OUTBOX_STORE).delete(key);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  } catch {
    return false;
  }
}
