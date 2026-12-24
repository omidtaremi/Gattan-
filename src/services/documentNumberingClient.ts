/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Client-side Unique Document Numbering Helper.
 * Bridges all client-backed ERP & Treasury forms with the central server-side
 * `erp_doc_sequence_configs` and atomic `erp_doc_sequences` engine, with a 60s
 * per-(branch, period) cache and collision-safe local fallback.
 */

import {
  DEFAULT_DOC_SEQUENCE_CONFIGS,
  formatDocumentNumber,
  type ErpDocSequenceConfig,
  type ErpDocumentType,
} from '../shared/erpSuite';
import {
  allocateNextDocumentNumberApi,
  fetchDocSequenceConfigs,
  rewindDocSequenceOnDeleteApi,
} from './erpSuiteService';

interface CachedConfigEntry {
  fetchedAt: number;
  configsByType: Map<ErpDocumentType, ErpDocSequenceConfig>;
}

const CACHE_TTL_MS = 60_000;
const configCache = new Map<string, CachedConfigEntry>();
const inflightRequests = new Map<string, Promise<Map<ErpDocumentType, ErpDocSequenceConfig>>>();

function getActiveBranchKey(branchId?: string): string {
  if (branchId && branchId.trim()) return branchId.trim();
  try {
    const saved = localStorage.getItem('gatan_active_branch_id');
    if (saved && saved.trim()) return saved.trim();
  } catch {
    // ignore storage errors
  }
  return 'default';
}

function cacheKey(periodId: string, branchId?: string): string {
  return `${getActiveBranchKey(branchId)}::${periodId || 'default'}`;
}

export function primeDocNumberingCache(
  periodId: string,
  configs: ErpDocSequenceConfig[],
  branchId?: string
): void {
  const map = new Map<ErpDocumentType, ErpDocSequenceConfig>();
  for (const cfg of configs) {
    if (cfg?.docType) map.set(cfg.docType, cfg);
  }
  configCache.set(cacheKey(periodId, branchId), {
    fetchedAt: Date.now(),
    configsByType: map,
  });
}

export function invalidateDocNumberingCache(periodId?: string, branchId?: string): void {
  if (!periodId) {
    configCache.clear();
    return;
  }
  configCache.delete(cacheKey(periodId, branchId));
}

export async function loadDocNumberingConfigsCached(
  periodId: string,
  branchId?: string,
  forceRefresh = false
): Promise<Map<ErpDocumentType, ErpDocSequenceConfig>> {
  const key = cacheKey(periodId, branchId);
  const existing = configCache.get(key);
  if (!forceRefresh && existing && Date.now() - existing.fetchedAt < CACHE_TTL_MS) {
    return existing.configsByType;
  }

  const inflight = inflightRequests.get(key);
  if (inflight) return inflight;

  const promise = (async () => {
    try {
      const res = await fetchDocSequenceConfigs(periodId || 'default', branchId);
      const list = Array.isArray(res?.configs) ? res.configs : [];
      const map = new Map<ErpDocumentType, ErpDocSequenceConfig>();
      for (const cfg of list) {
        map.set(cfg.docType, cfg);
      }
      configCache.set(key, { fetchedAt: Date.now(), configsByType: map });
      return map;
    } catch {
      return existing?.configsByType || new Map<ErpDocumentType, ErpDocSequenceConfig>();
    } finally {
      inflightRequests.delete(key);
    }
  })();

  inflightRequests.set(key, promise);
  return promise;
}

function extractTrailingSequenceNumber(code: string, prefix: string, separator: string): number {
  const trimmed = String(code || '').trim();
  if (!trimmed) return 0;
  const fullPrefix = `${prefix}${separator}`;
  if (fullPrefix && trimmed.startsWith(fullPrefix)) {
    const tail = trimmed.slice(fullPrefix.length);
    if (/^\d+$/.test(tail)) {
      const n = Number(tail);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  const m = trimmed.match(/(\d+)$/);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function getEffectiveConfig(
  docType: ErpDocumentType,
  periodId: string,
  branchId?: string,
  overrideMap?: Map<ErpDocumentType, ErpDocSequenceConfig>
): { prefix: string; separator: string; padLength: number; startNumber: number; lastValue: number } {
  const cached = overrideMap?.get(docType) || configCache.get(cacheKey(periodId, branchId))?.configsByType.get(docType);
  if (cached) {
    return {
      prefix: cached.prefix,
      separator: cached.separator,
      padLength: cached.padLength,
      startNumber: cached.startNumber,
      lastValue: cached.lastValue || 0,
    };
  }
  const def = DEFAULT_DOC_SEQUENCE_CONFIGS[docType];
  return {
    prefix: def.prefix,
    separator: def.separator,
    padLength: def.padLength,
    startNumber: def.startNumber,
    lastValue: 0,
  };
}

/**
 * Synchronous best-effort generator using cached server config + existing local codes
 * so forms can immediately render a clean suggested number without flicker.
 */
export function buildNextDocNumberSync(
  docType: ErpDocumentType,
  periodId: string,
  existingCodes: Array<string | null | undefined> = [],
  branchId?: string,
  overrideMap?: Map<ErpDocumentType, ErpDocSequenceConfig>
): string {
  const cfg = getEffectiveConfig(docType, periodId, branchId, overrideMap);
  const existingSet = new Set<string>();
  let maxLocal = 0;
  for (const raw of existingCodes) {
    const s = String(raw || '').trim();
    if (!s) continue;
    existingSet.add(s);
    const extracted = extractTrailingSequenceNumber(s, cfg.prefix, cfg.separator);
    if (extracted > maxLocal) maxLocal = extracted;
  }

  let nextSeq = Math.max(cfg.lastValue + 1, cfg.startNumber, maxLocal + 1);
  let candidate = formatDocumentNumber({
    prefix: cfg.prefix,
    separator: cfg.separator,
    padLength: cfg.padLength,
    sequenceNumber: nextSeq,
  });
  let guard = 0;
  while (existingSet.has(candidate) && guard < 1000) {
    nextSeq++;
    guard++;
    candidate = formatDocumentNumber({
      prefix: cfg.prefix,
      separator: cfg.separator,
      padLength: cfg.padLength,
      sequenceNumber: nextSeq,
    });
  }
  return candidate;
}

/**
 * Loads server sequence config (cached) and returns the next preview number without incrementing the server counter.
 */
export async function previewNextDocNumber(
  docType: ErpDocumentType,
  periodId: string,
  existingCodes: Array<string | null | undefined> = [],
  branchId?: string
): Promise<string> {
  const map = await loadDocNumberingConfigsCached(periodId, branchId);
  return buildNextDocNumberSync(docType, periodId, existingCodes, branchId, map);
}

/**
 * Atomically allocates the next unique document number from the server sequence counter
 * (advancing `erp_doc_sequences`), with automatic collision-safe local fallback if offline.
 */
export async function allocateNextDocNumber(
  docType: ErpDocumentType,
  periodId: string,
  existingCodes: Array<string | null | undefined> = [],
  branchId?: string
): Promise<string> {
  const cfg = getEffectiveConfig(docType, periodId, branchId);
  const existingSet = new Set<string>();
  let maxLocal = 0;
  for (const raw of existingCodes) {
    const s = String(raw || '').trim();
    if (!s) continue;
    existingSet.add(s);
    const extracted = extractTrailingSequenceNumber(s, cfg.prefix, cfg.separator);
    if (extracted > maxLocal) maxLocal = extracted;
  }

  try {
    const res = await allocateNextDocumentNumberApi(periodId || 'default', docType, branchId, maxLocal);
    if (res?.docNo) {
      // Refresh cached lastValue so subsequent previews reflect the increment
      const key = cacheKey(periodId, branchId);
      const entry = configCache.get(key);
      const cachedCfg = entry?.configsByType.get(docType);
      if (cachedCfg && typeof res.seqNumber === 'number') {
        cachedCfg.lastValue = Math.max(cachedCfg.lastValue || 0, res.seqNumber);
      }
      if (!existingSet.has(res.docNo)) {
        return res.docNo;
      }
    }
  } catch {
    // Offline or non-Postgres fallback below
  }

  return buildNextDocNumberSync(docType, periodId, existingCodes, branchId);
}

/**
 * Computes the highest trailing sequence number across an array of formatted doc codes.
 */
export function computeMaxDocSeqNumber(
  docType: ErpDocumentType,
  periodId: string,
  codes: Array<string | null | undefined> = [],
  branchId?: string
): number {
  const cfg = getEffectiveConfig(docType, periodId, branchId);
  let maxSeq = 0;
  for (const raw of codes) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const seq = extractTrailingSequenceNumber(s, cfg.prefix, cfg.separator);
    if (seq > maxSeq) maxSeq = seq;
  }
  return maxSeq;
}

/**
 * Rewinds `erp_doc_sequences.last_value` on the server (and client cache) whenever the deleted
 * document held the highest sequence number in its scope. Never shrinks if a higher doc still exists.
 */
export async function rewindDocSequenceOnDelete(
  docType: ErpDocumentType,
  periodId: string,
  deletedCode: string | null | undefined,
  remainingCodes: Array<string | null | undefined> = [],
  branchId?: string
): Promise<void> {
  const cfg = getEffectiveConfig(docType, periodId, branchId);
  const deletedSeq = extractTrailingSequenceNumber(String(deletedCode || ''), cfg.prefix, cfg.separator);
  const remainingMax = computeMaxDocSeqNumber(docType, periodId, remainingCodes, branchId);

  if (deletedSeq <= remainingMax && remainingMax > 0) {
    return;
  }

  // Update cached lastValue optimistically
  const key = cacheKey(periodId, branchId);
  const cachedCfg = configCache.get(key)?.configsByType.get(docType);
  if (cachedCfg) {
    cachedCfg.lastValue = remainingMax;
  }

  try {
    await rewindDocSequenceOnDeleteApi(
      periodId || 'default',
      { docType, remainingMax, deletedSeq },
      branchId
    );
  } catch {
    // non-fatal when offline
  }
}
