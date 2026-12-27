/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AppDatabase,
  User,
  UserRoleDefinition,
  DigitalMenuConfig,
  PublicDigitalMenuPayload,
  PublicMenuProduct,
  BranchDefinition,
} from '../types';
import { DEFAULT_BRANCH_ID } from '../shared/branches';

const TOKEN_STORAGE_KEY = 'gatan_pg_auth_token';
const ACTIVE_BRANCH_KEY = 'gatan_active_branch_id';

export interface BranchStatusItem extends BranchDefinition {
  databaseExists?: boolean;
  dbSizeBytes?: number;
}

export interface ServerDbStatus {
  mode: 'postgres' | 'local';
  configured: boolean;
  connected: boolean;
  dbVersion?: string;
  databaseName?: string;
  branchId?: string;
  branchName?: string;
  dbSizeBytes?: number;
  isEmpty?: boolean;
  initializedByUser?: boolean;
  activeSessionsCount?: number;
  usersCount?: number;
  collectionCounts?: Record<string, number>;
  error?: string;
}

export interface PublicUserSummary {
  id: string;
  username: string;
  fullName: string;
  role: string;
  is2FA: boolean;
  allowedBranches?: string[];
}

export interface AuditLogItem {
  id: number;
  userId: string | null;
  username: string;
  action: string;
  collectionKey: string | null;
  recordCount: number | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

let currentSyncBranchId = DEFAULT_BRANCH_ID;
let syncBranchInitialized = false;

export function getSyncBranchId(): string {
  if (syncBranchInitialized && currentSyncBranchId) {
    return currentSyncBranchId;
  }
  try {
    // Prefer per-tab sessionStorage so opening another branch in a second tab never alters this tab's X-Branch-Id
    const tabStored = (sessionStorage.getItem(ACTIVE_BRANCH_KEY) || '').trim();
    if (tabStored) {
      currentSyncBranchId = tabStored;
      syncBranchInitialized = true;
      return tabStored;
    }
    const stored = (localStorage.getItem(ACTIVE_BRANCH_KEY) || '').trim();
    if (stored) {
      currentSyncBranchId = stored;
      syncBranchInitialized = true;
      try {
        sessionStorage.setItem(ACTIVE_BRANCH_KEY, stored);
      } catch {
        // ignore
      }
      return stored;
    }
  } catch {
    // ignore
  }
  syncBranchInitialized = true;
  return currentSyncBranchId || DEFAULT_BRANCH_ID;
}

export function setSyncBranchId(branchId: string): void {
  const clean = String(branchId || '').trim() || DEFAULT_BRANCH_ID;
  currentSyncBranchId = clean;
  syncBranchInitialized = true;
  try {
    sessionStorage.setItem(ACTIVE_BRANCH_KEY, clean);
    localStorage.setItem(ACTIVE_BRANCH_KEY, clean);
  } catch {
    // ignore
  }
}

const CACHED_USER_KEY = 'gatan_pg_cached_user';

export function getAuthToken(): string {
  try {
    return (
      localStorage.getItem(TOKEN_STORAGE_KEY) ||
      sessionStorage.getItem(TOKEN_STORAGE_KEY) ||
      ''
    );
  } catch {
    return '';
  }
}

export function setAuthToken(token: string): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage restriction
  }
}

export function getCachedAuthUser(): User | null {
  try {
    const raw = localStorage.getItem(CACHED_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && parsed.username ? (parsed as User) : null;
  } catch {
    return null;
  }
}

export function setCachedAuthUser(user: User | null): void {
  try {
    if (user) {
      localStorage.setItem(CACHED_USER_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(CACHED_USER_KEY);
    }
  } catch {
    // ignore
  }
}

export function clearAuthToken(): void {
  setAuthToken('');
  setCachedAuthUser(null);
}

function authHeaders(
  extra?: Record<string, string>,
  branchIdOverride?: string
): Record<string, string> {
  const resolvedBranch = String(branchIdOverride || '').trim() || getSyncBranchId();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Branch-Id': resolvedBranch,
    ...extra,
  };
  const token = getAuthToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export interface RecordPatchUpsertPayload {
  id: string;
  sortOrder?: number;
  data: Record<string, unknown>;
}

export interface RecordPatchPayload {
  upserts?: RecordPatchUpsertPayload[];
  deletes?: string[];
}

const GZIP_MIN_BYTES = 2048;

async function buildCompressedJsonBody(
  payload: unknown,
  preSerializedJson?: string,
  branchIdOverride?: string
): Promise<{
  body: BodyInit;
  headers: Record<string, string>;
  wireByteLength: number;
  jsonText: string;
}> {
  const jsonText = preSerializedJson !== undefined ? preSerializedJson : JSON.stringify(payload);
  const encoded = new TextEncoder().encode(jsonText);
  if (encoded.byteLength >= GZIP_MIN_BYTES && typeof CompressionStream !== 'undefined') {
    try {
      const stream = new Blob([encoded]).stream().pipeThrough(new CompressionStream('gzip'));
      const compressedBuffer = await new Response(stream).arrayBuffer();
      if (compressedBuffer.byteLength > 0 && compressedBuffer.byteLength < encoded.byteLength) {
        return {
          body: new Uint8Array(compressedBuffer),
          headers: authHeaders(
            {
              'Content-Type': 'application/json',
              'Content-Encoding': 'gzip',
            },
            branchIdOverride
          ),
          wireByteLength: compressedBuffer.byteLength,
          jsonText,
        };
      }
    } catch {
      // Graceful fallback to uncompressed JSON if browser stream fails
    }
  }
  return {
    body: jsonText,
    headers: authHeaders({ 'Content-Type': 'application/json' }, branchIdOverride),
    wireByteLength: encoded.byteLength,
    jsonText,
  };
}

/**
 * Slices a UTF-16 string into parts of at most `maxChars` without splitting surrogate pairs.
 */
function sliceStringSafely(text: string, maxChars: number): string[] {
  const step = Math.max(16_384, Math.floor(maxChars));
  const parts: string[] = [];
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(offset + step, text.length);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      // Avoid cutting between a high surrogate (0xD800-0xDBFF) and its low surrogate
      if (code >= 0xd800 && code <= 0xdbff) {
        end -= 1;
      }
    }
    if (end <= offset) {
      end = Math.min(offset + step, text.length);
    }
    parts.push(text.slice(offset, end));
    offset = end;
  }
  return parts;
}

const TRANSIENT_HTTP_STATUSES = new Set([502, 503, 504]);

async function fetchWithTransientRetry(
  url: string,
  init: RequestInit,
  options?: { timeoutMs?: number; maxRetries?: number; retryDelayMs?: number }
): Promise<Response> {
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const maxRetries = options?.maxRetries ?? 2;
  const baseDelayMs = options?.retryDelayMs ?? 600;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timer);
      if (TRANSIENT_HTTP_STATUSES.has(res.status) && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, baseDelayMs * (attempt + 1)));
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, baseDelayMs * (attempt + 1)));
        continue;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('خطای شبکه در ارتباط با سرور');
}

const LAST_SERVER_MODE_KEY = 'gatan_last_server_mode';

function markPostgresModeObserved(): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LAST_SERVER_MODE_KEY, 'postgres');
    }
  } catch {
    // ignore storage errors
  }
}

export function wasPreviouslyPostgresMode(): boolean {
  try {
    if (typeof window !== 'undefined') {
      return window.localStorage.getItem(LAST_SERVER_MODE_KEY) === 'postgres';
    }
  } catch {
    // ignore storage errors
  }
  return false;
}

export async function fetchPostgresStatus(
  branchId?: string,
  options?: { light?: boolean }
): Promise<ServerDbStatus> {
  const expectPg = wasPreviouslyPostgresMode() || Boolean(getAuthToken());
  try {
    const targetBranch = branchId || getSyncBranchId();
    const qs = options?.light ? '?light=1' : '';
    const res = await fetchWithTransientRetry(
      `/api/db/status${qs}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Branch-Id': targetBranch,
        },
        cache: 'no-store',
      },
      { timeoutMs: 12_000, maxRetries: 1, retryDelayMs: 650 }
    );
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (data && typeof data === 'object' && 'mode' in data) {
        return data as ServerDbStatus;
      }
      return {
        mode: expectPg ? 'postgres' : 'local',
        configured: expectPg,
        connected: false,
        error: `HTTP ${res.status}`,
      };
    }
    if (data && typeof data === 'object' && 'mode' in data) {
      const parsed = data as ServerDbStatus;
      if (parsed.mode === 'postgres' && parsed.connected) {
        markPostgresModeObserved();
      }
      return parsed;
    }
    return {
      mode: expectPg ? 'postgres' : 'local',
      configured: expectPg,
      connected: false,
      error: 'پاسخ نامعتبر از سرور',
    };
  } catch (err: any) {
    return {
      mode: expectPg ? 'postgres' : 'local',
      configured: expectPg,
      connected: false,
      error: err?.name === 'AbortError' ? 'پاسخ‌گویی سرور با تأخیر مواجه شد.' : (err?.message || 'سرور در دسترس نیست.'),
    };
  }
}

export interface BootBundleResponse {
  status: ServerDbStatus;
  publicBranches: Array<{ id: string; slug: string; name: string; isDefault: boolean; isActive: boolean }>;
  publicUsers: PublicUserSummary[];
  user: User | null;
  branches: BranchStatusItem[];
  offlineFallback?: boolean;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 8_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBootBundleLegacyFallback(targetBranch: string): Promise<BootBundleResponse> {
  const status = await fetchPostgresStatus(targetBranch, { light: true });
  if (status.mode !== 'postgres' || !status.connected) {
    return {
      status,
      publicBranches: [],
      publicUsers: [],
      user: getAuthToken() ? getCachedAuthUser() : null,
      branches: [],
      offlineFallback: status.mode === 'postgres' && !status.connected,
    };
  }

  markPostgresModeObserved();
  const [publicBranches, publicUsers, user] = await Promise.all([
    fetchPublicBranches().catch(() => []),
    fetchPublicUsers().catch(() => []),
    fetchCurrentUser().catch(() => null),
  ]);
  const branchesRes = user
    ? await fetchBranches({ light: true }).catch(() => ({ ok: false, branches: [] as BranchStatusItem[] }))
    : { ok: false, branches: [] as BranchStatusItem[] };

  return {
    status,
    publicBranches,
    publicUsers,
    user,
    branches: branchesRes.ok ? branchesRes.branches : [],
  };
}

export async function fetchBootBundle(branchId?: string): Promise<BootBundleResponse> {
  const targetBranch = branchId || getSyncBranchId();
  const requestToken = getAuthToken();
  const expectPg = wasPreviouslyPostgresMode() || Boolean(requestToken);
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Branch-Id': targetBranch,
  };
  if (requestToken) {
    headers.Authorization = `Bearer ${requestToken}`;
  }

  try {
    const res = await fetchWithTransientRetry(
      '/api/boot',
      { method: 'GET', headers, cache: 'no-store' },
      { timeoutMs: 10_000, maxRetries: 1, retryDelayMs: 650 }
    );
    const data = await res.json().catch(() => null);

    // If /api/boot is missing (404 on an older backend process) or returned non-JSON,
    // transparently fall back to /api/db/status + individual endpoints instead of switching to local mode.
    if (res.status === 404 || !data || typeof data !== 'object' || !data.status) {
      return await fetchBootBundleLegacyFallback(targetBranch);
    }

    const status = data.status as ServerDbStatus;
    if (status.mode === 'postgres' && status.connected) {
      markPostgresModeObserved();
    }

    if (data.sessionInvalid && requestToken && getAuthToken() === requestToken) {
      clearAuthToken();
    }
    if (data.user) {
      setCachedAuthUser(data.user);
    }
    return {
      status,
      publicBranches: Array.isArray(data.publicBranches) ? data.publicBranches : [],
      publicUsers: Array.isArray(data.publicUsers) ? data.publicUsers : [],
      user: data.user || null,
      branches: Array.isArray(data.branches) ? data.branches : [],
      offlineFallback: status.mode === 'postgres' && !status.connected,
    };
  } catch (err: any) {
    // One last fallback to /api/db/status before treating server as unreachable
    try {
      const legacy = await fetchBootBundleLegacyFallback(targetBranch);
      if (legacy.status.connected || legacy.status.mode === 'postgres') {
        return legacy;
      }
    } catch {
      // fall through
    }
    return {
      status: {
        mode: expectPg ? 'postgres' : 'local',
        configured: expectPg,
        connected: false,
        error: err?.name === 'AbortError' ? 'پاسخ‌گویی سرور با تأخیر مواجه شد.' : (err?.message || 'سرور در دسترس نیست.'),
      },
      publicBranches: [],
      publicUsers: [],
      user: requestToken ? getCachedAuthUser() : null,
      branches: [],
      offlineFallback: true,
    };
  }
}

export async function fetchPublicUsers(): Promise<PublicUserSummary[]> {
  try {
    const res = await fetchWithTimeout(
      '/api/auth/public-users',
      { method: 'GET', headers: { Accept: 'application/json' } },
      5_000
    );
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.users) ? data.users : [];
  } catch {
    return [];
  }
}

export async function fetchPublicBranches(): Promise<
  Array<{ id: string; slug: string; name: string; isDefault: boolean; isActive: boolean }>
> {
  try {
    const res = await fetchWithTimeout(
      '/api/branches/public',
      { method: 'GET', headers: { Accept: 'application/json' } },
      5_000
    );
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.branches) ? data.branches : [];
  } catch {
    return [];
  }
}

export async function fetchBranches(options?: { light?: boolean }): Promise<{
  ok: boolean;
  branches: BranchStatusItem[];
  error?: string;
}> {
  try {
    const qs = options?.light ? '?light=1' : '';
    const res = await fetchWithTimeout(
      `/api/branches${qs}`,
      { method: 'GET', headers: authHeaders() },
      6_000
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, branches: [], error: data.error };
    return { ok: true, branches: Array.isArray(data.branches) ? data.branches : [] };
  } catch (err: any) {
    return { ok: false, branches: [], error: err?.message || 'خطا در دریافت لیست شعبه‌ها' };
  }
}

export async function createAdminBranch(payload: {
  name: string;
  slug?: string;
  dbName?: string;
  address?: string;
  phone?: string;
}): Promise<{ ok: boolean; branch?: BranchStatusItem; error?: string }> {
  const res = await fetch('/api/branches', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || 'خطا در ایجاد شعبه جدید' };
  return { ok: true, branch: data.branch };
}

export async function updateAdminBranch(
  branchId: string,
  payload: {
    name?: string;
    address?: string;
    phone?: string;
    isActive?: boolean;
  }
): Promise<{ ok: boolean; branch?: BranchStatusItem; error?: string }> {
  const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || 'خطا در ویرایش شعبه' };
  return { ok: true, branch: data.branch };
}

export async function deleteAdminBranch(branchId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/branches/${encodeURIComponent(branchId)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || 'خطا در حذف شعبه' };
  return { ok: true };
}

export async function fetchBranchCopySource(sourceBranchId: string): Promise<{
  ok: boolean;
  branch?: BranchDefinition;
  collections?: Record<string, unknown>;
  isEmpty?: boolean;
  error?: string;
}> {
  try {
    const res = await fetch(`/api/branches/${encodeURIComponent(sourceBranchId)}/copy-source`, {
      method: 'GET',
      headers: authHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data.error || 'خطا در دریافت داده‌های شعبه مبدا' };
    }
    return {
      ok: true,
      branch: data.branch,
      collections: data.collections || {},
      isEmpty: Boolean(data.isEmpty),
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

export async function loginWithPostgres(
  username: string,
  password: string,
  mfaCode?: string
): Promise<{
  ok: boolean;
  requires2FA?: boolean;
  token?: string;
  user?: User;
  error?: string;
}> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username, password, mfaCode }),
  });
  const data = await res.json().catch(() => ({}));
  if (data.ok && data.token) {
    setAuthToken(data.token);
  }
  if (data.ok && data.user) {
    setCachedAuthUser(data.user);
  }
  return data;
}

export async function logoutFromPostgres(): Promise<void> {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: authHeaders(),
    });
  } catch {
    // ignore
  } finally {
    clearAuthToken();
  }
}

export async function fetchCurrentUser(): Promise<User | null> {
  const requestToken = getAuthToken();
  if (!requestToken) return null;
  try {
    const res = await fetchWithTimeout(
      '/api/auth/me',
      {
        method: 'GET',
        headers: {
          ...authHeaders(),
          Authorization: `Bearer ${requestToken}`,
        },
      },
      5_000
    );
    if (!res.ok) {
      // Only clear stored token if it is still the same expired token that triggered 401
      if (res.status === 401 && getAuthToken() === requestToken) {
        clearAuthToken();
      }
      return null;
    }
    const data = await res.json();
    if (data.user) {
      setCachedAuthUser(data.user);
    }
    return data.user || null;
  } catch {
    // Network unreachable (offline mode): fall back to cached session user so work continues uninterrupted
    return getCachedAuthUser();
  }
}

export async function cleanupOldSessions(): Promise<{
  ok: boolean;
  removed?: number;
  remaining?: number;
  error?: string;
}> {
  try {
    const res = await fetch('/api/auth/sessions/cleanup', {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'خطا در پاکسازی نشست‌های قدیمی' };
    }
    return { ok: true, removed: data.removed ?? 0, remaining: data.remaining ?? 1 };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

export interface CollectionRecordDelta {
  upserts: Array<{ id: string; sortOrder: number; data: Record<string, unknown> }>;
  deletes: string[];
  version: number;
}

export interface DbRealtimeEventMessage {
  type: 'connected' | 'db_update' | 'db_full_reload' | 'roles_update' | 'online_order_created' | 'online_order_updated';
  branchId?: string;
  keys?: string[];
  versions?: Record<string, number>;
  actorUsername?: string;
  orderCode?: string;
  timestamp?: string;
}

export interface DbCollectionManifestItem {
  key: string;
  version: number;
  itemCount: number;
  isChunked: boolean;
  isRecordStore: boolean;
  inlineBytes: number;
}

function formatPgHttpError(fallback: string, serverError: unknown, status?: number): string {
  const cleanServer = typeof serverError === 'string' ? serverError.trim() : '';
  if (cleanServer) return cleanServer;
  if (status) {
    if (status === 502) return `${fallback} (کد ۵۰۲ - خطای موقت سرویس سرور)`;
    if (status === 504) return `${fallback} (کد ۵۰۴ - اتمام زمان انتظار سرور)`;
    if (status === 503) return `${fallback} (کد ۵۰۳ - پایگاه داده در دسترس نیست)`;
    return `${fallback} (کد ${status})`;
  }
  return fallback;
}

export async function fetchDatabaseManifestFromPostgres(branchId?: string): Promise<{
  ok: boolean;
  branchId?: string;
  isEmpty: boolean;
  collections: DbCollectionManifestItem[];
  versions: Record<string, number>;
  status?: number;
  error?: string;
}> {
  try {
    const res = await fetchWithTransientRetry(
      '/api/db/manifest',
      {
        method: 'GET',
        headers: authHeaders(undefined, branchId),
        cache: 'no-store',
      },
      { timeoutMs: 20_000, maxRetries: 2, retryDelayMs: 600 }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        isEmpty: false,
        collections: [],
        versions: {},
        status: res.status,
        error: formatPgHttpError('خطا در دریافت فهرست جداول PostgreSQL', data.error, res.status),
      };
    }
    return {
      ok: true,
      branchId: typeof data.branchId === 'string' ? data.branchId : undefined,
      isEmpty: Boolean(data.isEmpty),
      collections: Array.isArray(data.collections) ? data.collections : [],
      versions: data.versions || {},
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError';
    return {
      ok: false,
      isEmpty: false,
      collections: [],
      versions: {},
      error: isTimeout
        ? 'زمان دریافت فهرست پایگاه داده به پایان رسید.'
        : (err?.message || 'خطای شبکه در دریافت فهرست جداول PostgreSQL'),
    };
  }
}

export async function fetchCollectionPageFromPostgres(
  key: string,
  options?: {
    branchId?: string;
    limit?: number;
    afterSortOrder?: number;
    afterRecordId?: string;
    afterChunkIndex?: number;
    periodId?: string;
  }
): Promise<{
  ok: boolean;
  branchId?: string;
  key: string;
  version?: number;
  storageType?: 'records' | 'chunks' | 'inline' | 'missing';
  items?: unknown[];
  value?: unknown;
  hasMore: boolean;
  nextCursor: {
    afterSortOrder?: number;
    afterRecordId?: string;
    afterChunkIndex?: number;
  } | null;
  status?: number;
  error?: string;
}> {
  try {
    const params = new URLSearchParams();
    params.set('key', key);
    if (options?.limit) params.set('limit', String(options.limit));
    if (options?.afterSortOrder !== undefined) params.set('afterSortOrder', String(options.afterSortOrder));
    if (options?.afterRecordId) params.set('afterRecordId', options.afterRecordId);
    if (options?.afterChunkIndex !== undefined) params.set('afterChunkIndex', String(options.afterChunkIndex));
    if (options?.periodId && options.periodId.trim()) params.set('periodId', options.periodId.trim());

    const res = await fetchWithTransientRetry(
      `/api/db/collection-page?${params.toString()}`,
      {
        method: 'GET',
        headers: authHeaders(undefined, options?.branchId),
        cache: 'no-store',
      },
      { timeoutMs: 35_000, maxRetries: 2, retryDelayMs: 650 }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        key,
        hasMore: false,
        nextCursor: null,
        status: res.status,
        error: formatPgHttpError(`خطا در دریافت داده‌های بخش ${key} از PostgreSQL`, data.error, res.status),
      };
    }
    return {
      ok: true,
      branchId: typeof data.branchId === 'string' ? data.branchId : undefined,
      key: String(data.key || key),
      version: typeof data.version === 'number' ? data.version : undefined,
      storageType: data.storageType,
      items: Array.isArray(data.items) ? data.items : undefined,
      value: data.value,
      hasMore: Boolean(data.hasMore),
      nextCursor: data.nextCursor || null,
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError';
    return {
      ok: false,
      key,
      hasMore: false,
      nextCursor: null,
      error: isTimeout
        ? `زمان دریافت داده‌های بخش ${key} از پایگاه داده به پایان رسید.`
        : (err?.message || `خطای شبکه در دریافت بخش ${key} از PostgreSQL`),
    };
  }
}

/**
 * Low-RAM, Nginx-timeout-safe batched & paginated database loader.
 * Loads small inline collections in compact batches and streams large record/chunk collections
 * page-by-page using PostgreSQL's (collection_key, sort_order, record_id) index.
 */
export async function loadDatabaseBatchedFromPostgres(
  branchId?: string,
  options?: {
    keysToLoad?: DbCollectionManifestItem[];
    includeUsersAndRoles?: boolean;
    deferLargeThresholdItems?: number;
    concurrency?: number;
    periodId?: string;
    onProgress?: (completed: number, total: number, currentKey?: string) => void;
  }
): Promise<{
  ok: boolean;
  branchId?: string;
  collections: Record<string, unknown>;
  versions: Record<string, number>;
  deferredItems?: DbCollectionManifestItem[];
  isEmpty: boolean;
  status?: number;
  error?: string;
}> {
  let resolvedBranchId = branchId;
  let manifestItems: DbCollectionManifestItem[] = [];
  const versions: Record<string, number> = {};
  const collections: Record<string, unknown> = {};
  const deferredItems: DbCollectionManifestItem[] = [];
  const scopedPeriodId = typeof options?.periodId === 'string' && options.periodId.trim()
    ? options.periodId.trim()
    : undefined;

  if (options?.keysToLoad) {
    manifestItems = options.keysToLoad;
    if (!scopedPeriodId) {
      for (const item of manifestItems) {
        versions[item.key] = item.version;
      }
    }
  } else {
    const manifest = await fetchDatabaseManifestFromPostgres(branchId);
    if (!manifest.ok) {
      // Fallback if talking to an older server without /api/db/manifest
      if (manifest.status === 404) {
        return loadSharedDatabaseFromPostgres(undefined, { branchId });
      }
      return {
        ok: false,
        collections: {},
        versions: {},
        isEmpty: false,
        status: manifest.status,
        error: manifest.error || 'خطا در دریافت فهرست پایگاه داده PostgreSQL',
      };
    }
    resolvedBranchId = manifest.branchId || branchId;
    Object.assign(versions, manifest.versions || {});
    if (manifest.isEmpty) {
      const authRes = await loadSharedDatabaseFromPostgres(['users', 'roles'], { branchId: resolvedBranchId });
      return {
        ok: true,
        branchId: resolvedBranchId,
        collections: authRes.ok ? authRes.collections : {},
        versions,
        deferredItems: [],
        isEmpty: true,
      };
    }
    manifestItems = manifest.collections;
  }

  // Group small inline collections into compact batches (<= 6 keys & <= 1.2 MB each)
  const smallBatches: string[][] = [];
  const paginatedItems: DbCollectionManifestItem[] = [];
  let currentBatch: string[] = [];
  let currentBatchBytes = 0;
  const includeAuth = options?.includeUsersAndRoles !== false;
  const deferThreshold =
    typeof options?.deferLargeThresholdItems === 'number' && options.deferLargeThresholdItems > 0
      ? options.deferLargeThresholdItems
      : 0;
  const seenKeys = new Set<string>();

  for (const item of manifestItems) {
    seenKeys.add(item.key);
    if (item.isRecordStore || item.isChunked) {
      if (deferThreshold > 0 && item.itemCount >= deferThreshold) {
        deferredItems.push(item);
        // Do NOT claim this deferred key is synced in versions until background hydration finishes
        delete versions[item.key];
        continue;
      }
      paginatedItems.push(item);
      continue;
    }
    const estBytes = Math.max(0, Number(item.inlineBytes || 0));
    if (estBytes > 2_000_000) {
      smallBatches.push([item.key]);
      continue;
    }
    if (currentBatch.length >= 10 || currentBatchBytes + estBytes > 2_000_000) {
      if (currentBatch.length > 0) smallBatches.push(currentBatch);
      currentBatch = [item.key];
      currentBatchBytes = estBytes;
    } else {
      currentBatch.push(item.key);
      currentBatchBytes += estBytes;
    }
  }
  if (includeAuth) {
    if (!seenKeys.has('users')) currentBatch.push('users');
    if (!seenKeys.has('roles')) currentBatch.push('roles');
  }
  if (currentBatch.length > 0) {
    smallBatches.push(currentBatch);
  }

  type LoadTask =
    | { kind: 'batch'; keys: string[] }
    | { kind: 'paged'; item: DbCollectionManifestItem };

  const tasks: LoadTask[] = [
    ...smallBatches.map((keys): LoadTask => ({ kind: 'batch', keys })),
    ...paginatedItems.map((item): LoadTask => ({ kind: 'paged', item })),
  ];

  const totalUnits = Math.max(1, tasks.length);
  let completedUnits = 0;
  let failure: { status?: number; error: string } | null = null;
  let nextIdx = 0;

  const runWorker = async () => {
    while (!failure) {
      const idx = nextIdx++;
      if (idx >= tasks.length) break;
      const task = tasks[idx];

      if (task.kind === 'batch') {
        const res = await loadSharedDatabaseFromPostgres(task.keys, { branchId: resolvedBranchId });
        if (!res.ok) {
          failure = {
            status: res.status,
            error: res.error || 'خطا در دریافت داده‌ها از PostgreSQL',
          };
          return;
        }
        if (res.branchId && !resolvedBranchId) resolvedBranchId = res.branchId;
        Object.assign(collections, res.collections);
        Object.assign(versions, res.versions);
        completedUnits += 1;
        options?.onProgress?.(completedUnits, totalUnits, task.keys[0]);
      } else {
        const key = task.item.key;
        const pageLimit = task.item.isChunked ? 2 : 2500;
        const assembled: unknown[] = [];
        let cursor: {
          afterSortOrder?: number;
          afterRecordId?: string;
          afterChunkIndex?: number;
        } | null = null;
        let isInlineFallback = false;
        let inlineValue: unknown = undefined;

        for (let pageNo = 0; pageNo < 2000; pageNo++) {
          if (failure) return;
          const pageRes = await fetchCollectionPageFromPostgres(key, {
            branchId: resolvedBranchId,
            limit: pageLimit,
            periodId: scopedPeriodId && task.item.isRecordStore ? scopedPeriodId : undefined,
            ...(cursor || {}),
          });
          if (!pageRes.ok) {
            failure = {
              status: pageRes.status,
              error: pageRes.error || `خطا در دریافت داده‌های بخش ${key} از PostgreSQL`,
            };
            return;
          }
          if (pageRes.branchId && !resolvedBranchId) resolvedBranchId = pageRes.branchId;
          // Never overwrite the full-collection version when only a period-filtered subset was fetched
          if (typeof pageRes.version === 'number' && !(scopedPeriodId && task.item.isRecordStore)) {
            versions[key] = pageRes.version;
          }
          if (pageRes.storageType === 'inline') {
            isInlineFallback = true;
            inlineValue = pageRes.value;
            break;
          }
          if (pageRes.storageType === 'missing') {
            break;
          }
          if (Array.isArray(pageRes.items) && pageRes.items.length > 0) {
            for (let i = 0; i < pageRes.items.length; i++) {
              assembled.push(pageRes.items[i]);
            }
          }
          if (!pageRes.hasMore || !pageRes.nextCursor) {
            break;
          }
          cursor = pageRes.nextCursor;
        }

        collections[key] = isInlineFallback ? inlineValue : assembled;
        completedUnits += 1;
        options?.onProgress?.(completedUnits, totalUnits, key);
      }
    }
  };

  const maxConcurrency =
    typeof options?.concurrency === 'number' && options.concurrency >= 1
      ? Math.min(6, Math.floor(options.concurrency))
      : 4;
  const workerCount = Math.min(maxConcurrency, Math.max(1, tasks.length));
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  if (failure) {
    return {
      ok: false,
      collections: {},
      versions: {},
      deferredItems: [],
      isEmpty: false,
      status: failure.status,
      error: failure.error,
    };
  }

  return {
    ok: true,
    branchId: resolvedBranchId,
    collections,
    versions,
    deferredItems,
    isEmpty: false,
  };
}

export async function loadSharedDatabaseFromPostgres(
  keys?: string[],
  options?: { periodId?: string; branchId?: string }
): Promise<{
  ok: boolean;
  branchId?: string;
  collections: Record<string, unknown>;
  versions: Record<string, number>;
  isEmpty: boolean;
  partialPeriodId?: string;
  status?: number;
  error?: string;
}> {
  try {
    const params = new URLSearchParams();
    if (keys && keys.length > 0) params.set('keys', keys.join(','));
    if (options?.periodId) params.set('periodId', options.periodId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    const res = await fetchWithTransientRetry(
      `/api/db${qs}`,
      {
        method: 'GET',
        headers: authHeaders(undefined, options?.branchId),
        cache: 'no-store',
      },
      { timeoutMs: 45_000, maxRetries: 2, retryDelayMs: 700 }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        collections: {},
        versions: {},
        isEmpty: false,
        status: res.status,
        error: formatPgHttpError('خطا در دریافت داده‌ها از PostgreSQL', data.error, res.status),
      };
    }
    return {
      ok: true,
      branchId: typeof data.branchId === 'string' ? data.branchId : undefined,
      collections: data.collections || {},
      versions: data.versions || {},
      isEmpty: Boolean(data.isEmpty),
      partialPeriodId: data.partialPeriodId,
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError';
    return {
      ok: false,
      collections: {},
      versions: {},
      isEmpty: false,
      error: isTimeout
        ? 'زمان دریافت اطلاعات از پایگاه داده به پایان رسید. لطفاً مجدداً تلاش کنید.'
        : (err?.message || 'خطای شبکه در دریافت داده‌ها از PostgreSQL'),
    };
  }
}

export async function fetchDatabaseDeltasFromPostgres(
  clientVersions: Record<string, number>,
  branchIdOverride?: string
): Promise<{
  ok: boolean;
  branchId?: string;
  recordDeltas: Record<string, CollectionRecordDelta>;
  fullCollections: Record<string, unknown>;
  deferredFullKeys?: DbCollectionManifestItem[];
  versions: Record<string, number>;
  status?: number;
  error?: string;
}> {
  try {
    const qs = `?deferLarge=1&versions=${encodeURIComponent(JSON.stringify(clientVersions || {}))}`;
    const res = await fetchWithTransientRetry(
      `/api/db/delta${qs}`,
      {
        method: 'GET',
        headers: authHeaders(undefined, branchIdOverride),
        cache: 'no-store',
      },
      { timeoutMs: 30_000, maxRetries: 2, retryDelayMs: 700 }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        recordDeltas: {},
        fullCollections: {},
        deferredFullKeys: [],
        versions: {},
        status: res.status,
        error: formatPgHttpError('خطا در دریافت تغییرات تفاضلی', data.error, res.status),
      };
    }
    return {
      ok: true,
      branchId: typeof data.branchId === 'string' ? data.branchId : undefined,
      recordDeltas: data.recordDeltas || {},
      fullCollections: data.fullCollections || {},
      deferredFullKeys: Array.isArray(data.deferredFullKeys) ? data.deferredFullKeys : [],
      versions: data.versions || {},
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError';
    return {
      ok: false,
      recordDeltas: {},
      fullCollections: {},
      deferredFullKeys: [],
      versions: {},
      error: isTimeout
        ? 'زمان بررسی تغییرات سرور به پایان رسید.'
        : (err?.message || 'خطای شبکه در دریافت تغییرات تفاضلی'),
    };
  }
}

export async function uploadImageToServer(
  dataUrl: string
): Promise<{ ok: boolean; url?: string; sizeBytes?: number; error?: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch('/api/uploads/image', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ dataUrl }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: data.error || 'نشست کاربری شما منقضی شده یا مجوز آپلود ندارید.' };
      }
      if (res.status === 413) {
        return { ok: false, error: 'حجم تصویر بیش از سقف مجاز سرور است.' };
      }
      return { ok: false, error: data.error || 'خطا در آپلود تصویر روی سرور.' };
    }
    const uploadedUrl = typeof data.url === 'string' ? data.url.trim() : '';
    if (!uploadedUrl) {
      return { ok: false, error: 'آدرس تصویر آپلودشده از سرور دریافت نشد.' };
    }
    return {
      ok: true,
      url: uploadedUrl,
      sizeBytes: typeof data.sizeBytes === 'number' ? data.sizeBytes : undefined,
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { ok: false, error: 'زمان آپلود تصویر به پایان رسید. لطفاً اتصال اینترنت را بررسی و دوباره تلاش کنید.' };
    }
    return { ok: false, error: err?.message || 'خطای شبکه در آپلود تصویر روی سرور.' };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Subscribes to the server's SSE stream (/api/db/events) via fetch ReadableStream
 * (sends Authorization Bearer & X-Branch-Id headers cleanly without URL token leakage).
 * Automatically reconnects with exponential backoff when offline or dropped.
 */
export function subscribeToDatabaseEvents(
  onEvent: (event: DbRealtimeEventMessage) => void,
  onStatusChange?: (connected: boolean) => void,
  branchIdOverride?: string
): () => void {
  const lockedBranchId = String(branchIdOverride || '').trim() || getSyncBranchId();
  let stopped = false;
  let retryDelayMs = 1500;
  let activeController: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleReconnect = () => {
    if (stopped) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, retryDelayMs);
    retryDelayMs = Math.min(retryDelayMs * 1.7, 15_000);
  };

  const connect = async () => {
    if (stopped) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onStatusChange?.(false);
      scheduleReconnect();
      return;
    }
    const token = getAuthToken();
    if (!token) {
      onStatusChange?.(false);
      return;
    }

    activeController = new AbortController();
    try {
      const res = await fetch('/api/db/events', {
        method: 'GET',
        headers: authHeaders({ Accept: 'text/event-stream' }, lockedBranchId),
        cache: 'no-store',
        signal: activeController.signal,
      });

      if (!res.ok || !res.body) {
        onStatusChange?.(false);
        if (res.status === 401 || res.status === 403) {
          return;
        }
        scheduleReconnect();
        return;
      }

      retryDelayMs = 1500;
      onStatusChange?.(true);

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundaryIdx = buffer.indexOf('\n\n');
        while (boundaryIdx !== -1) {
          const rawEvent = buffer.slice(0, boundaryIdx);
          buffer = buffer.slice(boundaryIdx + 2);
          boundaryIdx = buffer.indexOf('\n\n');

          const lines = rawEvent.split('\n');
          let dataText = '';
          for (const line of lines) {
            if (line.startsWith('data:')) {
              dataText += line.slice(5).trim();
            }
          }
          if (dataText) {
            try {
              const parsed = JSON.parse(dataText) as DbRealtimeEventMessage;
              if (parsed.branchId && parsed.branchId !== lockedBranchId && parsed.type !== 'roles_update') {
                continue;
              }
              onEvent(parsed);
            } catch {
              // ignore malformed keepalive chunk
            }
          }
        }
      }
    } catch {
      // Expected on abort or network interruption
    } finally {
      onStatusChange?.(false);
      activeController = null;
      if (!stopped) {
        scheduleReconnect();
      }
    }
  };

  const handleOnline = () => {
    if (stopped) return;
    retryDelayMs = 1500;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (!activeController) {
      connect();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
  }
  connect();

  return () => {
    stopped = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  };
}

export async function fetchFullBackupFromPostgres(): Promise<{
  ok: boolean;
  exportedAt?: string;
  database?: Record<string, unknown>;
  error?: string;
}> {
  try {
    const res = await fetch('/api/db/backup', {
      method: 'GET',
      headers: authHeaders(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.database) {
      return {
        ok: false,
        error: data.error || `خطای سرور (${res.status}) در دریافت نسخه پشتیبان از PostgreSQL`,
      };
    }
    return {
      ok: true,
      exportedAt: data.exportedAt,
      database: data.database as Record<string, unknown>,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: `خطای ارتباط با سرور هنگام تهیه نسخه پشتیبان: ${err?.message || String(err)}`,
    };
  }
}

export async function fetchPostgresVersions(): Promise<{
  ok: boolean;
  versions: Record<string, number>;
  status?: number;
}> {
  const res = await fetch('/api/db/versions', {
    method: 'GET',
    headers: authHeaders(),
  });
  if (!res.ok) {
    return { ok: false, versions: {}, status: res.status };
  }
  const data = await res.json().catch(() => ({}));
  return { ok: true, versions: data.versions || {} };
}

export interface SyncDeltaResult {
  ok: boolean;
  status: number;
  versions: Record<string, number>;
  conflicts: string[];
  mergedKeys?: string[];
  conflictedCollections: Record<string, unknown>;
  error?: string;
}

// Keep every single HTTP request well below typical reverse-proxy defaults (e.g. Nginx 1MB client_max_body_size)
const DIRECT_SYNC_MAX_WIRE_BYTES = 450_000;
const DEFAULT_SYNC_STAGE_CHUNK_CHARS = 240_000;
const MIN_SYNC_STAGE_CHUNK_CHARS = 48_000;

async function postSyncDirectOnce(
  payload: Record<string, unknown>,
  preSerializedJson?: string,
  branchIdOverride?: string
): Promise<SyncDeltaResult> {
  let lastError = 'خطای موقت در ارتباط با سرور پایگاه داده';
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      const { body, headers } = await buildCompressedJsonBody(payload, preSerializedJson, branchIdOverride);
      const res = await fetch('/api/db/sync', {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      clearTimeout(timer);

      const data = await res.json().catch(() => ({}));
      if (attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
        lastError = data.error || `خطای موقت سرور (${res.status})`;
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      return {
        ok: Boolean(data.ok),
        status: res.status,
        versions: data.versions || {},
        conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
        mergedKeys: Array.isArray(data.mergedKeys) ? data.mergedKeys : [],
        conflictedCollections: data.conflictedCollections || {},
        error:
          data.error ||
          (!res.ok ? `خطای سرور هنگام همگام‌سازی (کد ${res.status})` : undefined),
      };
    } catch (err: any) {
      clearTimeout(timer);
      lastError =
        err?.name === 'AbortError'
          ? 'زمان پاسخ‌گویی سرور به پایان رسید؛ تلاش مجدد خودکار انجام می‌شود.'
          : err?.message || 'خطای شبکه در همگام‌سازی پایگاه داده';
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      throw new Error(lastError);
    }
  }

  return {
    ok: false,
    status: 503,
    versions: {},
    conflicts: [],
    mergedKeys: [],
    conflictedCollections: {},
    error: lastError,
  };
}

/**
 * Compatibility fallback if an older backend does not expose /api/db/sync/stage yet:
 * splits collections and large recordPatch upserts into small sequential /api/db/sync requests.
 */
async function syncSplitByCollectionFallback(
  changes: Record<string, unknown>,
  baseVersions: Record<string, number>,
  recordPatches?: Record<string, RecordPatchPayload>,
  branchIdOverride?: string
): Promise<SyncDeltaResult> {
  const workingVersions: Record<string, number> = { ...(baseVersions || {}) };
  const mergedVersions: Record<string, number> = {};
  const allConflicts = new Set<string>();
  const allMergedKeys = new Set<string>();
  const conflictedCollections: Record<string, unknown> = {};

  const applyStepResult = (res: SyncDeltaResult) => {
    Object.assign(mergedVersions, res.versions || {});
    Object.assign(workingVersions, res.versions || {});
    for (const c of res.conflicts || []) allConflicts.add(c);
    for (const m of res.mergedKeys || []) allMergedKeys.add(m);
    Object.assign(conflictedCollections, res.conflictedCollections || {});
  };

  for (const [key, patch] of Object.entries(recordPatches || {})) {
    const upserts = Array.isArray(patch?.upserts) ? patch.upserts : [];
    const deletes = Array.isArray(patch?.deletes) ? patch.deletes : [];

    // Group upserts into ~200KB batches
    const upsertBatches: RecordPatchUpsertPayload[][] = [];
    let currentBatch: RecordPatchUpsertPayload[] = [];
    let currentBytes = 0;
    for (const item of upserts) {
      const est = JSON.stringify(item).length + 8;
      if (currentBatch.length > 0 && currentBytes + est > 200_000) {
        upsertBatches.push(currentBatch);
        currentBatch = [item];
        currentBytes = est;
      } else {
        currentBatch.push(item);
        currentBytes += est;
      }
    }
    if (currentBatch.length > 0) upsertBatches.push(currentBatch);

    if (upsertBatches.length === 0 && deletes.length > 0) {
      const stepRes = await postSyncDirectOnce(
        {
          changes: {},
          baseVersions: workingVersions[key] ? { [key]: workingVersions[key] } : {},
          recordPatches: { [key]: { upserts: [], deletes } },
        },
        undefined,
        branchIdOverride
      );
      applyStepResult(stepRes);
      if (!stepRes.ok && stepRes.status !== 409) return stepRes;
    } else {
      for (let i = 0; i < upsertBatches.length; i++) {
        const isLast = i === upsertBatches.length - 1;
        const stepRes = await postSyncDirectOnce(
          {
            changes: {},
            baseVersions: workingVersions[key] ? { [key]: workingVersions[key] } : {},
            recordPatches: {
              [key]: {
                upserts: upsertBatches[i],
                deletes: isLast ? deletes : [],
              },
            },
          },
          undefined,
          branchIdOverride
        );
        applyStepResult(stepRes);
        if (!stepRes.ok && stepRes.status !== 409) return stepRes;
      }
    }
  }

  for (const [key, val] of Object.entries(changes || {})) {
    const stepRes = await postSyncDirectOnce(
      {
        changes: { [key]: val },
        baseVersions: workingVersions[key] ? { [key]: workingVersions[key] } : {},
      },
      undefined,
      branchIdOverride
    );
    applyStepResult(stepRes);
    if (!stepRes.ok && stepRes.status !== 409) return stepRes;
  }

  const conflicts = Array.from(allConflicts);
  return {
    ok: conflicts.length === 0,
    status: conflicts.length > 0 ? 409 : 200,
    versions: mergedVersions,
    conflicts,
    mergedKeys: Array.from(allMergedKeys),
    conflictedCollections,
  };
}

/**
 * Uploads an arbitrarily large sync JSON payload in small chunks via /api/db/sync/stage
 * and commits atomically via /api/db/sync/commit. Automatically halves chunk size if a strict
 * reverse proxy returns HTTP 413.
 */
async function syncStagedDeltaToPostgres(
  jsonText: string,
  initialChunkChars: number,
  branchIdOverride?: string
): Promise<SyncDeltaResult & { stageUnsupported?: boolean }> {
  let chunkChars = Math.max(MIN_SYNC_STAGE_CHUNK_CHARS, Math.floor(initialChunkChars));

  while (true) {
    const parts = sliceStringSafely(jsonText, chunkChars);
    const syncId = `sy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    let hit413 = false;

    for (let idx = 0; idx < parts.length; idx++) {
      let stagedOk = false;
      let lastStatus = 503;
      let lastError = 'خطا در ارسال بسته تکه‌ای همگام‌سازی به سرور';

      for (let attempt = 0; attempt < 2; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 25_000);
        try {
          const { body, headers } = await buildCompressedJsonBody(
            {
              syncId,
              chunkIndex: idx,
              totalChunks: parts.length,
              textPart: parts[idx],
            },
            undefined,
            branchIdOverride
          );
          const res = await fetch('/api/db/sync/stage', {
            method: 'POST',
            headers,
            body,
            signal: controller.signal,
          });
          clearTimeout(timer);
          lastStatus = res.status;

          if (res.status === 404) {
            return {
              ok: false,
              status: 404,
              versions: {},
              conflicts: [],
              mergedKeys: [],
              conflictedCollections: {},
              stageUnsupported: true,
            };
          }
          if (res.status === 413) {
            hit413 = true;
            break;
          }
          if (res.status === 401 || res.status === 403) {
            const data = await res.json().catch(() => ({}));
            return {
              ok: false,
              status: res.status,
              versions: {},
              conflicts: [],
              mergedKeys: [],
              conflictedCollections: {},
              error: data.error || `خطای دسترسی هنگام همگام‌سازی (کد ${res.status})`,
            };
          }

          const data = await res.json().catch(() => ({}));
          if (res.ok && data.ok) {
            stagedOk = true;
            break;
          }
          lastError = data.error || `خطای سرور هنگام ارسال بسته همگام‌سازی (کد ${res.status})`;
          if (attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          break;
        } catch (err: any) {
          clearTimeout(timer);
          lastError =
            err?.name === 'AbortError'
              ? 'زمان ارسال بسته همگام‌سازی به پایان رسید؛ تلاش مجدد انجام می‌شود.'
              : err?.message || 'خطای شبکه در ارسال بسته همگام‌سازی';
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          throw new Error(lastError);
        }
      }

      if (hit413) {
        break;
      }
      if (!stagedOk) {
        return {
          ok: false,
          status: lastStatus,
          versions: {},
          conflicts: [],
          mergedKeys: [],
          conflictedCollections: {},
          error: lastError,
        };
      }
    }

    if (hit413) {
      if (chunkChars <= MIN_SYNC_STAGE_CHUNK_CHARS) {
        return {
          ok: false,
          status: 413,
          versions: {},
          conflicts: [],
          mergedKeys: [],
          conflictedCollections: {},
          error:
            'سقف حجم درخواست وب‌سرور (Nginx) بسیار محدود است؛ لطفاً client_max_body_size را افزایش دهید.',
        };
      }
      chunkChars = Math.max(MIN_SYNC_STAGE_CHUNK_CHARS, Math.floor(chunkChars / 2));
      continue;
    }

    // All chunks staged successfully -> commit atomically
    let commitError = 'خطا در نهایی‌سازی همگام‌سازی تکه‌ای در سرور';
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 35_000);
      try {
        const res = await fetch('/api/db/sync/commit', {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }, branchIdOverride),
          body: JSON.stringify({ syncId }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        const data = await res.json().catch(() => ({}));
        if (attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
          commitError = data.error || `خطای موقت سرور (${res.status})`;
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        return {
          ok: Boolean(data.ok),
          status: res.status,
          versions: data.versions || {},
          conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
          mergedKeys: Array.isArray(data.mergedKeys) ? data.mergedKeys : [],
          conflictedCollections: data.conflictedCollections || {},
          error:
            data.error ||
            (!res.ok ? `خطای سرور هنگام همگام‌سازی (کد ${res.status})` : undefined),
        };
      } catch (err: any) {
        clearTimeout(timer);
        commitError =
          err?.name === 'AbortError'
            ? 'زمان پاسخ‌گویی سرور هنگام نهایی‌سازی همگام‌سازی به پایان رسید.'
            : err?.message || 'خطای شبکه در نهایی‌سازی همگام‌سازی';
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 600));
          continue;
        }
        throw new Error(commitError);
      }
    }

    return {
      ok: false,
      status: 503,
      versions: {},
      conflicts: [],
      mergedKeys: [],
      conflictedCollections: {},
      error: commitError,
    };
  }
}

export async function syncDeltaToPostgres(
  changes: Record<string, unknown>,
  baseVersions: Record<string, number>,
  recordPatches?: Record<string, RecordPatchPayload>,
  branchIdOverride?: string
): Promise<SyncDeltaResult> {
  const targetBranch = String(branchIdOverride || '').trim() || getSyncBranchId();
  const payload: Record<string, unknown> = { changes, baseVersions };
  if (recordPatches && Object.keys(recordPatches).length > 0) {
    payload.recordPatches = recordPatches;
  }

  const prepared = await buildCompressedJsonBody(payload, undefined, targetBranch);

  // Small payload fast path: 1 fast request to /api/db/sync
  if (prepared.wireByteLength <= DIRECT_SYNC_MAX_WIRE_BYTES) {
    const directRes = await postSyncDirectOnce(payload, prepared.jsonText, targetBranch);
    if (directRes.status !== 413) {
      return directRes;
    }
    // Proxy returned 413 despite small wire size -> automatically switch to smaller staged chunks
    const stagedRetry = await syncStagedDeltaToPostgres(
      prepared.jsonText,
      Math.min(120_000, Math.max(MIN_SYNC_STAGE_CHUNK_CHARS, Math.floor(prepared.jsonText.length / 3))),
      targetBranch
    );
    if (stagedRetry.stageUnsupported) {
      return syncSplitByCollectionFallback(changes, baseVersions, recordPatches, targetBranch);
    }
    return stagedRetry;
  }

  // Large payload path: upload in proxy-safe chunks and commit atomically on server
  const stagedRes = await syncStagedDeltaToPostgres(
    prepared.jsonText,
    DEFAULT_SYNC_STAGE_CHUNK_CHARS,
    targetBranch
  );
  if (stagedRes.stageUnsupported) {
    return syncSplitByCollectionFallback(changes, baseVersions, recordPatches, targetBranch);
  }
  return stagedRes;
}

interface StagedChunkPayload {
  collectionKey: string;
  chunkIndex: number;
  totalChunks: number;
  data: unknown;
}

// Keep staged import batches well below default Nginx 1MB body limit (even with incompressible base64 images)
const MAX_STAGE_BATCH_BYTES = 350_000;

export async function importDatabaseToPostgres(
  database: AppDatabase,
  source = 'manual_migration',
  branchIdOverride?: string
): Promise<{
  ok: boolean;
  versions?: Record<string, number>;
  importedCollections?: number;
  error?: string;
}> {
  const targetBranch = String(branchIdOverride || '').trim() || getSyncBranchId();
  try {
    const dbRecord = database as unknown as Record<string, unknown>;
    const keys = Object.keys(dbRecord).filter(
      (k) =>
        k !== 'users' &&
        k !== 'roles' &&
        k !== 'currentUser' &&
        k !== 'syncStatus' &&
        k !== 'lastSyncTime' &&
        k !== 'syncLogs' &&
        k !== 'selectedPeriodId' &&
        dbRecord[k] !== undefined
    );

    const chunks: Array<{ payload: StagedChunkPayload; byteEstimate: number }> = [];

    for (const key of keys) {
      const val = dbRecord[key];
      let serialized = '';
      try {
        serialized = JSON.stringify(val);
      } catch {
        return { ok: false, error: `خطا در آماده‌سازی داده‌های بخش ${key} برای ارسال به سرور.` };
      }
      const serializedLen = serialized.length;

      if (serializedLen > MAX_STAGE_BATCH_BYTES) {
        let canSliceAsArray = Array.isArray(val) && val.length > 1;
        if (canSliceAsArray) {
          // Verify no single array element exceeds MAX_STAGE_BATCH_BYTES; otherwise use text-part slicing
          const arr = val as unknown[];
          const slices: unknown[][] = [];
          let currentSlice: unknown[] = [];
          let currentBytes = 2;

          for (let i = 0; i < arr.length; i++) {
            const item = arr[i];
            const itemLen = JSON.stringify(item).length + 1;
            if (itemLen > MAX_STAGE_BATCH_BYTES) {
              canSliceAsArray = false;
              break;
            }
            if (currentSlice.length > 0 && currentBytes + itemLen > MAX_STAGE_BATCH_BYTES) {
              slices.push(currentSlice);
              currentSlice = [item];
              currentBytes = 2 + itemLen;
            } else {
              currentSlice.push(item);
              currentBytes += itemLen;
            }
          }
          if (canSliceAsArray) {
            if (currentSlice.length > 0) slices.push(currentSlice);
            const totalChunks = slices.length;
            slices.forEach((sliceData, idx) => {
              chunks.push({
                payload: {
                  collectionKey: key,
                  chunkIndex: idx,
                  totalChunks,
                  data: sliceData,
                },
                byteEstimate: MAX_STAGE_BATCH_BYTES,
              });
            });
          }
        }

        if (!canSliceAsArray) {
          // Large non-array object or single oversized array item -> text-part slice safely
          const textParts = sliceStringSafely(serialized, 240_000);
          textParts.forEach((part, idx) => {
            chunks.push({
              payload: {
                collectionKey: key,
                chunkIndex: idx,
                totalChunks: textParts.length,
                data: { __textPart: part },
              },
              byteEstimate: part.length + 128,
            });
          });
        }
      } else {
        chunks.push({
          payload: {
            collectionKey: key,
            chunkIndex: 0,
            totalChunks: 1,
            data: val,
          },
          byteEstimate: serializedLen + key.length + 64,
        });
      }
    }

    // Try single /api/db/import only when compressed wire size is safely small (< 350KB)
    const totalEstimatedBytes = chunks.reduce((sum, c) => sum + c.byteEstimate, 0);
    if (totalEstimatedBytes < 450_000) {
      const prepared = await buildCompressedJsonBody({ database, source }, undefined, targetBranch);
      if (prepared.wireByteLength <= 350_000) {
        const res = await fetch('/api/db/import', {
          method: 'POST',
          headers: prepared.headers,
          body: prepared.body,
        });
        if (res.status !== 413) {
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            return {
              ok: false,
              error: data.error || `خطای سرور (${res.status}) در انتقال داده‌ها به PostgreSQL`,
            };
          }
          return {
            ok: true,
            versions: data.versions,
            importedCollections: data.importedCollections,
          };
        }
        // On 413, fall through transparently to staged chunked upload below
      }
    }

    // Large payload path: send gzipped batches via /api/db/import/stage then /api/db/import/commit
    const importId = `imp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    let currentBatch: StagedChunkPayload[] = [];
    let currentBatchBytes = 0;

    const flushBatch = async (batch: StagedChunkPayload[]) => {
      if (batch.length === 0) return;
      const { body, headers } = await buildCompressedJsonBody({ importId, chunks: batch }, undefined, targetBranch);
      const stageRes = await fetch('/api/db/import/stage', {
        method: 'POST',
        headers,
        body,
      });
      if (stageRes.status === 413 && batch.length > 1) {
        // Bisect batch if proxy limit is tighter than expected
        const mid = Math.ceil(batch.length / 2);
        await flushBatch(batch.slice(0, mid));
        await flushBatch(batch.slice(mid));
        return;
      }
      const stageData = await stageRes.json().catch(() => ({}));
      if (!stageRes.ok) {
        throw new Error(stageData.error || `خطای سرور (${stageRes.status}) در ارسال بسته داده به PostgreSQL`);
      }
    };

    for (const item of chunks) {
      if (currentBatch.length > 0 && currentBatchBytes + item.byteEstimate > MAX_STAGE_BATCH_BYTES) {
        await flushBatch(currentBatch);
        currentBatch = [];
        currentBatchBytes = 0;
      }
      currentBatch.push(item.payload);
      currentBatchBytes += item.byteEstimate;
    }
    if (currentBatch.length > 0) {
      await flushBatch(currentBatch);
    }

    const commitRes = await fetch('/api/db/import/commit', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }, targetBranch),
      body: JSON.stringify({
        importId,
        source,
        users: Array.isArray(database.users) ? database.users : [],
        roles: Array.isArray(database.roles) ? database.roles : [],
      }),
    });
    const commitData = await commitRes.json().catch(() => ({}));
    if (!commitRes.ok) {
      return {
        ok: false,
        error: commitData.error || `خطای سرور (${commitRes.status}) در نهایی‌سازی انتقال داده‌ها به PostgreSQL`,
      };
    }

    return {
      ok: true,
      versions: commitData.versions,
      importedCollections: commitData.importedCollections,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: `خطای ارتباط با سرور PostgreSQL هنگام ارسال داده‌ها: ${err?.message || String(err)}`,
    };
  }
}

export async function fetchAdminUsers(): Promise<{ ok: boolean; users: User[]; error?: string }> {
  const res = await fetch('/api/users', {
    method: 'GET',
    headers: authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, users: [], error: data.error };
  return { ok: true, users: data.users || [] };
}

export async function createAdminUser(payload: {
  username: string;
  fullName: string;
  role: string;
  permissions: string[];
  allowedBranches?: string[];
  password: string;
  is2FA: boolean;
  secretCode: string;
  isActive: boolean;
}): Promise<{ ok: boolean; user?: User; error?: string }> {
  const res = await fetch('/api/users', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error };
  return { ok: true, user: data.user };
}

export async function updateAdminUser(
  userId: string,
  payload: {
    username?: string;
    fullName?: string;
    role?: string;
    permissions?: string[];
    allowedBranches?: string[];
    password?: string;
    is2FA?: boolean;
    secretCode?: string;
    isActive?: boolean;
  }
): Promise<{ ok: boolean; user?: User; error?: string }> {
  const res = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error };
  return { ok: true, user: data.user };
}

export async function deleteAdminUser(userId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error };
  return { ok: true };
}

export async function fetchAdminRoles(): Promise<{ ok: boolean; roles: UserRoleDefinition[]; error?: string }> {
  const res = await fetch('/api/roles', {
    method: 'GET',
    headers: authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, roles: [], error: data.error };
  return { ok: true, roles: data.roles || [] };
}

export async function createAdminRole(payload: {
  name: string;
  description?: string;
  permissions: string[];
}): Promise<{ ok: boolean; role?: UserRoleDefinition; error?: string }> {
  const res = await fetch('/api/roles', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error };
  return { ok: true, role: data.role };
}

export async function updateAdminRole(
  roleId: string,
  payload: {
    name?: string;
    description?: string;
    permissions?: string[];
    applyToExistingUsers?: boolean;
  }
): Promise<{ ok: boolean; role?: UserRoleDefinition; error?: string }> {
  const res = await fetch(`/api/roles/${encodeURIComponent(roleId)}`, {
    method: 'PUT',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error };
  return { ok: true, role: data.role };
}

export async function deleteAdminRole(roleId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/roles/${encodeURIComponent(roleId)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error };
  return { ok: true };
}

export async function fetchAuditLogs(limit = 60): Promise<AuditLogItem[]> {
  try {
    const res = await fetch(`/api/audit-logs?limit=${limit}`, {
      method: 'GET',
      headers: authHeaders(),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.logs) ? data.logs : [];
  } catch {
    return [];
  }
}

export async function fetchPublicDigitalMenu(branchParam?: string): Promise<{
  ok: boolean;
  mode: 'postgres' | 'local';
  menu: (PublicDigitalMenuPayload & { branch?: { id: string; slug: string; name: string } }) | null;
  error?: string;
}> {
  try {
    const cleanBranch = String(branchParam || '').trim();
    const url = cleanBranch
      ? `/api/public/menu?branch=${encodeURIComponent(cleanBranch)}`
      : '/api/public/menu';
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, mode: 'local', menu: null, error: data.error || 'خطا در دریافت منوی دیجیتال' };
    }
    return {
      ok: true,
      mode: data.mode === 'postgres' ? 'postgres' : 'local',
      menu: data.menu || null,
    };
  } catch (err: any) {
    return {
      ok: false,
      mode: 'local',
      menu: null,
      error: err?.message || 'خطا در ارتباط با سرور',
    };
  }
}

export async function fetchPublicDigitalMenuProduct(
  productId: string,
  branchParam?: string
): Promise<{
  ok: boolean;
  mode: 'postgres' | 'local';
  product: PublicMenuProduct | null;
}> {
  try {
    const cleanBranch = String(branchParam || '').trim();
    const qs = cleanBranch ? `?branch=${encodeURIComponent(cleanBranch)}` : '';
    const res = await fetch(`/api/public/menu/products/${encodeURIComponent(productId)}${qs}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return { ok: false, mode: 'local', product: null };
    const data = await res.json().catch(() => ({}));
    return {
      ok: true,
      mode: data.mode === 'postgres' ? 'postgres' : 'local',
      product: data.product || null,
    };
  } catch {
    return { ok: false, mode: 'local', product: null };
  }
}

export async function saveDigitalMenuConfigToServer(config: DigitalMenuConfig): Promise<{
  ok: boolean;
  config?: DigitalMenuConfig;
  version?: number;
  error?: string;
}> {
  try {
    const { body, headers } = await buildCompressedJsonBody({ config });
    const res = await fetch('/api/digital-menu/config', {
      method: 'PUT',
      headers,
      body,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data.error || 'خطا در ذخیره تنظیمات منوی دیجیتال' };
    }
    return { ok: true, config: data.config, version: data.version };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'خطا در ارتباط با سرور' };
  }
}

