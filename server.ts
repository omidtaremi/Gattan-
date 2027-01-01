/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import compression from 'compression';
import { isProductionEnv } from './src/server/envMode.ts';
import {
  initPostgres,
  hasPostgresEnv,
  ensurePostgresReady,
  closePostgresPools,
  isPostgresModeActive,
  getPostgresStatus,
  getPublicUsersFromPg,
  authenticateUserInPg,
  getSessionUserFromPg,
  revokeSessionInPg,
  cleanupOldSessionsInPg,
  getAllUsersAdminFromPg,
  createUserAdminInPg,
  updateUserAdminInPg,
  deleteUserAdminInPg,
  getRolesAdminFromPg,
  createRoleAdminInPg,
  updateRoleAdminInPg,
  deleteRoleAdminInPg,
  getCollectionVersionsFromPg,
  loadCollectionManifestFromPg,
  loadCollectionPageFromPg,
  loadCollectionsFromPg,
  loadCollectionDeltasFromPg,
  exportFullDatabaseFromPg,
  syncCollectionsDeltaToPg,
  stageSyncPayloadChunkInPg,
  commitStagedSyncPayloadInPg,
  importFullDatabaseToPg,
  stageImportChunksInPg,
  commitStagedImportInPg,
  getAuditLogsFromPg,
  getPublicDigitalMenuFromPg,
  getDigitalMenuConfigAdminFromPg,
  saveDigitalMenuConfigInPg,
  getPublicBranchesFromPg,
  getBranchesWithStatusFromPg,
  createBranchAdminInPg,
  updateBranchAdminInPg,
  deleteBranchAdminInPg,
  loadBranchCopySourceFromPg,
  type PgUserPublic,
} from './src/server/pgDb.ts';
import {
  registerSseClient,
  broadcastBranchUpdate,
  broadcastAllBranchesUpdate,
  getUploadsRootDir,
  saveBase64ImageToDisk,
} from './src/server/realtimeHub.ts';
import {
  canAccessTab,
  canManageDigitalMenuAndCatalog,
  canUploadErpImages,
  isAdminUser,
} from './src/shared/rbac.ts';
import {
  DEFAULT_BRANCH_ID,
  canAccessBranch,
  isValidBranchIdentifier,
} from './src/shared/branches.ts';
import {
  createServerBackupOnDisk,
  deleteServerBackupFromDisk,
  getServerBackupJob,
  getServerBackupSchedulerStatus,
  listServerBackupsOnDisk,
  pruneExpiredServerBackups,
  resolveServerBackupDownloadPath,
  restoreServerBackupFromDisk,
  saveUploadedBackupToServer,
  startServerBackupJob,
  startServerBackupSchedulers,
  startServerRestoreJob,
  updateServerBackupScheduleConfig,
  type ServerBackupKind,
} from './src/server/serverBackupManager.ts';
import {
  DEFAULT_BACKUP_RETENTION_DAYS,
  DEFAULT_LOG_RETENTION_DAYS,
  executeDatabaseLightening,
  previewDatabaseLightening,
} from './src/server/dbMaintenanceRepo.ts';
import {
  verifyPrintAgentKey,
  getPrintStationStatus,
  rotatePrintAgentKey,
  recordAgentHeartbeat,
  enqueuePrintJob,
  listPrintJobs,
  claimNextPrintJob,
  completePrintJob,
  retryPrintJob,
  cancelPrintJob,
  clearFinishedPrintJobs,
  buildTestPrintHtml,
} from './src/server/printQueue.ts';
import { mountOnlineStoreRoutes } from './src/server/onlineStoreRoutes.ts';
import { mountSepidarPosRoutes } from './src/server/sepidarPosRoutes.ts';
import { mountSamanRoutes } from './src/server/samanRoutes.ts';
import { mountAccountingRoutes } from './src/server/accountingRoutes.ts';
import { mountErpOperationsRoutes } from './src/server/erpOperationsRoutes.ts';
import { mountErpSuiteRoutes } from './src/server/erpSuiteRoutes.ts';
import {
  assertSyncPayloadNotMutatingLockedPeriods,
  createPeriodLockMiddleware,
  isPeriodLockedError,
  lockPeriodUnified,
  sendPeriodLockedResponse,
  setDefaultPeriodUnified,
  unlockPeriodUnified,
} from './src/server/periodLockGuard.ts';
import {
  executeServerPeriodOpening,
  previewServerPeriodOpening,
} from './src/server/periodOpeningService.ts';

interface AuthenticatedRequest extends Request {
  authUser?: PgUserPublic;
  authToken?: string;
  branchId?: string;
}

function extractBranchId(req: Request): string {
  const fromHeader = req.headers['x-branch-id'];
  const rawHeader = Array.isArray(fromHeader) ? fromHeader[0] : fromHeader;
  const rawQuery = typeof req.query.branch === 'string' ? req.query.branch : '';
  const candidate = String(rawHeader || rawQuery || '').trim();
  if (!candidate) return DEFAULT_BRANCH_ID;
  if (!isValidBranchIdentifier(candidate)) {
    return DEFAULT_BRANCH_ID;
  }
  return candidate;
}

function extractToken(req: Request): string {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    const parts = cookieHeader.split(';');
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k === 'gatan_token') {
          return decodeURIComponent(v);
        }
      }
    }
  }
  return '';
}

function getClientIp(req: Request): string {
  // Express `trust proxy` is set to 1; req.ip safely resolves the real client IP without spoofable headers
  return String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
}

function createBoundedRateLimiter(maxRequests: number, windowMs: number, maxBuckets = 5000) {
  const buckets = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = getClientIp(req);
    const uname =
      req.body && typeof req.body.username === 'string'
        ? req.body.username.trim().toLowerCase().slice(0, 64)
        : '';
    const key = uname ? `${ip}:${req.path}:${uname}` : `${ip}:${req.path}`;
    const now = Date.now();
    const arr = (buckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (arr.length >= maxRequests) {
      res.status(429).json({
        ok: false,
        error: 'تعداد تلاش‌های ورود بیش از حد مجاز است. لطفاً ۱۵ دقیقه بعد مجدداً تلاش کنید.',
      });
      return;
    }
    arr.push(now);
    buckets.delete(key);
    buckets.set(key, arr);
    if (buckets.size > maxBuckets) {
      for (const [bk, timestamps] of buckets.entries()) {
        if (timestamps.length === 0 || now - timestamps[timestamps.length - 1] >= windowMs) {
          buckets.delete(bk);
        }
      }
      if (buckets.size > maxBuckets) {
        const evictCount = Math.max(1, Math.floor(maxBuckets * 0.1));
        let removed = 0;
        for (const bk of buckets.keys()) {
          buckets.delete(bk);
          removed++;
          if (removed >= evictCount) break;
        }
      }
    }
    next();
  };
}

function isHttpsRequest(req: Request): boolean {
  const xfProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req.secure || xfProto.split(',')[0]?.trim() === 'https');
}

function buildAllowedCorsOrigins(): Set<string> {
  const allowed = new Set<string>();
  const rawSources = [
    process.env.CORS_ALLOWED_ORIGINS || '',
    process.env.ONLINE_STORE_PUBLIC_URL || '',
    process.env.APP_URL || '',
  ];
  for (const src of rawSources) {
    for (const entry of src.split(',')) {
      const cleaned = entry.trim().replace(/\/+$/, '');
      if (!cleaned || cleaned.includes('MY_APP_URL')) continue;
      try {
        allowed.add(new URL(cleaned).origin);
      } catch {
        // ignore invalid origin strings
      }
    }
  }
  return allowed;
}

async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!isPostgresModeActive()) {
    await ensurePostgresReady();
  }
  if (!isPostgresModeActive()) {
    res.status(503).json({
      ok: false,
      error: 'PostgreSQL در سرور پیکربندی یا متصل نشده است.',
    });
    return;
  }

  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ ok: false, error: 'نیاز به ورود به سامانه دارید.' });
    return;
  }

  try {
    const user = await getSessionUserFromPg(token);
    if (!user) {
      res.status(401).json({ ok: false, error: 'نشست کاربری منقضی یا نامعتبر است.' });
      return;
    }
    req.authUser = user;
    req.authToken = token;
    next();
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'خطا در بررسی نشست کاربری' });
  }
}

function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.authUser || !isAdminUser(req.authUser)) {
    res.status(403).json({
      ok: false,
      error: 'این عملیات فقط برای مدیر ارشد سامانه مجاز است.',
    });
    return;
  }
  next();
}

function requireBranchAccess(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const branchId = extractBranchId(req);
  if (!req.authUser || !canAccessBranch(req.authUser, branchId)) {
    res.status(403).json({
      ok: false,
      error: 'شما مجوز دسترسی به این شعبه را ندارید.',
    });
    return;
  }
  req.branchId = branchId;
  next();
}

function requireDigitalMenuAccess(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.authUser || !canManageDigitalMenuAndCatalog(req.authUser)) {
    res.status(403).json({
      ok: false,
      error: 'شما مجوز مدیریت کاتالوگ و تنظیمات منوی آنلاین را ندارید.',
    });
    return;
  }
  next();
}

function requireImageUploadAccess(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.authUser || !canUploadErpImages(req.authUser)) {
    res.status(403).json({
      ok: false,
      error: 'شما مجوز آپلود تصویر در این بخش را ندارید.',
    });
    return;
  }
  next();
}

// isProductionEnv imported from ./src/server/envMode.ts (fail-closed by default unless ALLOW_DEV_NO_PG=true)

async function requirePrintQueueAccess(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  req.branchId = extractBranchId(req);
  if (!isPostgresModeActive()) {
    await ensurePostgresReady();
  }
  if (!isPostgresModeActive()) {
    if (isProductionEnv) {
      res.status(503).json({ ok: false, error: 'پایگاه داده PostgreSQL متصل نیست.' });
      return;
    }
    // Local browser-storage dev preview mode
    next();
    return;
  }
  await requireAuth(req, res, () => {
    const user = req.authUser;
    if (!user || !canAccessBranch(user, req.branchId || DEFAULT_BRANCH_ID)) {
      res.status(403).json({ ok: false, error: 'شما مجوز دسترسی به صف چاپ این شعبه را ندارید.' });
      return;
    }
    if (
      !isAdminUser(user) &&
      !canAccessTab(user, 'customers') &&
      !canAccessTab(user, 'production_planning') &&
      !canAccessTab(user, 'sales') &&
      !canAccessTab(user, 'online_store')
    ) {
      res.status(403).json({ ok: false, error: 'شما مجوز ارسال به صف چاپ صندوق را ندارید.' });
      return;
    }
    next();
  });
}

async function requirePrintAdminAccess(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  req.branchId = extractBranchId(req);
  if (!isPostgresModeActive()) {
    await ensurePostgresReady();
  }
  if (!isPostgresModeActive()) {
    if (isProductionEnv) {
      res.status(503).json({ ok: false, error: 'پایگاه داده PostgreSQL متصل نیست.' });
      return;
    }
    next();
    return;
  }
  await requireAuth(req, res, () => {
    requireAdmin(req, res, next);
  });
}

async function requirePrintAgentAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const headerKey = String(req.headers['x-print-agent-key'] || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const providedKey =
    headerKey || (authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '');
  const branchId = extractBranchId(req);
  req.branchId = branchId;

  if (!providedKey) {
    res.status(401).json({ ok: false, error: 'کلید احراز هویت سرویس چاپ ارسال نشده است.' });
    return;
  }

  try {
    const valid = await verifyPrintAgentKey(providedKey, branchId);
    if (!valid) {
      res.status(401).json({ ok: false, error: 'کلید سرویس چاپ نامعتبر است.' });
      return;
    }
    next();
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'خطا در بررسی کلید سرویس چاپ' });
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  // Exclude SSE event streams from gzip compression so events flush instantaneously
  app.use(
    compression({
      filter: (req, res) => {
        if (req.path === '/api/db/events' || req.headers.accept === 'text/event-stream') {
          return false;
        }
        return compression.filter(req, res);
      },
    })
  );
  const allowedCorsOrigins = buildAllowedCorsOrigins();
  app.use(
    cors({
      origin: (origin, callback) => {
        // Same-origin / server-to-server requests (no Origin header) are always allowed
        if (!origin) {
          callback(null, true);
          return;
        }
        if (!isProductionEnv) {
          callback(null, true);
          return;
        }
        if (allowedCorsOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    })
  );

  // Serve offloaded static images from /uploads with long-term immutable caching
  const UPLOADS_DIR = getUploadsRootDir();
  app.use(
    '/uploads',
    express.static(UPLOADS_DIR, {
      maxAge: '365d',
      immutable: true,
      setHeaders: (res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
      },
    })
  );

  // Safe streaming gzip JSON request decompression (2mb default, 150mb only on dedicated bulk/backup paths)
  const isLargeBodyPath = (p: string): boolean =>
    p.startsWith('/api/db/sync') ||
    p.startsWith('/api/db/import') ||
    p.startsWith('/api/uploads/image') ||
    p.startsWith('/api/server-backups/upload') ||
    p.startsWith('/api/saman/') ||
    p.startsWith('/api/sepidar/');

  app.use((req: Request, res: Response, next: NextFunction) => {
    const encoding = String(req.headers['content-encoding'] || '').trim().toLowerCase();
    if (encoding !== 'gzip') {
      next();
      return;
    }

    const allowLarge = isLargeBodyPath(req.path || '');
    const maxCompressed = allowLarge ? 50 * 1024 * 1024 : 1 * 1024 * 1024;
    const maxDecompressed = allowLarge ? 150 * 1024 * 1024 : 2 * 1024 * 1024;

    const declaredLen = Number(req.headers['content-length'] || 0);
    if (declaredLen > maxCompressed) {
      res.status(413).json({ ok: false, error: 'حجم بسته فشرده ارسالی بیش از حد مجاز است.' });
      return;
    }

    let compressedBytes = 0;
    let decompressedBytes = 0;
    let settled = false;
    const chunks: Buffer[] = [];
    const gunzip = zlib.createGunzip({ maxOutputLength: maxDecompressed });

    const fail = (status: number, message: string) => {
      if (settled) return;
      settled = true;
      req.unpipe(gunzip);
      gunzip.destroy();
      res.status(status).json({ ok: false, error: message });
    };

    req.on('data', (chunk: Buffer) => {
      compressedBytes += chunk.length;
      if (compressedBytes > maxCompressed) {
        fail(413, 'حجم بسته فشرده ارسالی بیش از حد مجاز است.');
      }
    });

    req.on('error', () => fail(400, 'خطا در دریافت بدنه درخواست.'));

    gunzip.on('data', (chunk: Buffer) => {
      decompressedBytes += chunk.length;
      if (decompressedBytes > maxDecompressed) {
        fail(413, 'حجم داده پس از بازگشایی بیش از حد مجاز است.');
        return;
      }
      chunks.push(chunk);
    });

    gunzip.on('error', () => fail(400, 'بسته فشرده ارسالی نامعتبر است یا حجم آن بیش از حد مجاز است.'));

    gunzip.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const rawText = Buffer.concat(chunks).toString('utf8');
        req.body = rawText.trim() ? JSON.parse(rawText) : {};
        (req as any)._body = true;
        delete req.headers['content-encoding'];
        next();
      } catch {
        res.status(400).json({ ok: false, error: 'ساختار JSON ارسالی نامعتبر است.' });
      }
    });

    req.pipe(gunzip);
  });

  const defaultJsonParser = express.json({ limit: '2mb' });
  const bulkJsonParser = express.json({ limit: '150mb' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (isLargeBodyPath(req.path || '')) {
      bulkJsonParser(req, res, next);
      return;
    }
    defaultJsonParser(req, res, next);
  });

  // Ensure body-parser errors (413 Payload Too Large / malformed JSON) return clean JSON instead of HTML
  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (!err) {
      next();
      return;
    }
    if (err.type === 'entity.too.large' || err.status === 413 || err.statusCode === 413) {
      res.status(413).json({
        ok: false,
        error: 'حجم بسته ارسالی بیش از سقف مجاز سرور است.',
      });
      return;
    }
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && (err as { status?: number }).status === 400)) {
      res.status(400).json({
        ok: false,
        error: 'ساختار JSON ارسالی نامعتبر است.',
      });
      return;
    }
    next(err);
  });

  // 1. Health & Database Status
  app.get('/api/health', async (_req: Request, res: Response) => {
    const status = await getPostgresStatus(undefined, { light: true });
    res.json({
      ok: true,
      mode: status.mode,
      connected: status.connected,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/db/status', async (req: Request, res: Response) => {
    try {
      const branchId = extractBranchId(req);
      const light = req.query.light === '1' || req.query.light === 'true';
      const status = await getPostgresStatus(branchId, { light });
      res.json(status);
    } catch (err: any) {
      const pgConfigured = hasPostgresEnv();
      res.status(500).json({
        mode: pgConfigured ? 'postgres' : 'local',
        configured: pgConfigured,
        connected: false,
        error: err?.message || 'Status error',
      });
    }
  });

  // 1-fast. Combined Boot Probe (Status + Branches + Optional Session User in 1 HTTP roundtrip)
  app.get('/api/boot', async (req: Request, res: Response) => {
    try {
      const branchId = extractBranchId(req);
      const token = extractToken(req);
      const status = await getPostgresStatus(branchId, { light: true });

      if (status.mode !== 'postgres' || !status.connected) {
        res.json({
          ok: true,
          status,
          publicBranches: [],
          publicUsers: [],
          user: null,
          branches: [],
          sessionInvalid: false,
        });
        return;
      }

      const allowPubUsers = !isProductionEnv || String(process.env.ALLOW_PUBLIC_USER_LIST || '').toLowerCase() === 'true';
      const [publicBranches, publicUsers, user] = await Promise.all([
        getPublicBranchesFromPg().catch(() => []),
        allowPubUsers ? getPublicUsersFromPg().catch(() => []) : Promise.resolve([]),
        token ? getSessionUserFromPg(token).catch(() => null) : Promise.resolve(null),
      ]);

      const branches = user
        ? await getBranchesWithStatusFromPg(user, { light: true }).catch(() => [])
        : [];

      res.json({
        ok: true,
        status,
        publicBranches,
        publicUsers,
        user,
        branches,
        sessionInvalid: Boolean(token && !user),
      });
    } catch (err: any) {
      const pgConfigured = hasPostgresEnv();
      res.status(500).json({
        ok: false,
        status: {
          mode: pgConfigured ? 'postgres' : 'local',
          configured: pgConfigured,
          connected: false,
          error: err?.message || 'Boot error',
        },
        publicBranches: [],
        publicUsers: [],
        user: null,
        branches: [],
        sessionInvalid: false,
      });
    }
  });

  // 1a. Public Branches List (for LoginScreen selector)
  app.get('/api/branches/public', async (_req: Request, res: Response) => {
    if (!isPostgresModeActive()) {
      await ensurePostgresReady();
    }
    if (!isPostgresModeActive()) {
      res.json({ ok: true, branches: [] });
      return;
    }
    try {
      const branches = await getPublicBranchesFromPg();
      res.json({ ok: true, branches });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت لیست شعبه‌ها' });
    }
  });

  // 1b. Strictly Read-Only Public Digital Menu API (Per-Branch, Zero Auth Required, Sanitized Projection Only)
  app.get('/api/public/menu', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=20, stale-while-revalidate=60');
    if (!isPostgresModeActive()) {
      res.json({ ok: true, mode: 'local', menu: null });
      return;
    }
    try {
      const branchParam = extractBranchId(req);
      const menu = await getPublicDigitalMenuFromPg(branchParam);
      res.json({ ok: true, mode: 'postgres', menu });
    } catch (err: any) {
      res.status(404).json({ ok: false, error: err?.message || 'خطا در بارگذاری منوی دیجیتال' });
    }
  });

  app.get('/api/public/menu/products/:productId', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=20, stale-while-revalidate=60');
    if (!isPostgresModeActive()) {
      res.json({ ok: true, mode: 'local', product: null });
      return;
    }
    try {
      const productId = String(req.params.productId || '').trim();
      if (!productId || productId.length > 120) {
        res.status(400).json({ ok: false, error: 'شناسه محصول نامعتبر است.' });
        return;
      }
      const branchParam = extractBranchId(req);
      const menu = await getPublicDigitalMenuFromPg(branchParam);
      if (!menu.enabled) {
        res.status(404).json({ ok: false, error: 'منوی دیجیتال در حال حاضر غیرفعال است.' });
        return;
      }
      const product = menu.products.find((p) => p.id === productId);
      if (!product) {
        res.status(404).json({ ok: false, error: 'محصول مورد نظر در منو یافت نشد.' });
        return;
      }
      res.json({ ok: true, mode: 'postgres', product });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت جزئیات محصول' });
    }
  });

  app.get('/api/public/menu/:branchSlug', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'public, max-age=20, stale-while-revalidate=60');
    if (!isPostgresModeActive()) {
      res.json({ ok: true, mode: 'local', menu: null });
      return;
    }
    try {
      const rawSlug = String(req.params.branchSlug || '').trim();
      const branchParam = isValidBranchIdentifier(rawSlug) ? rawSlug : DEFAULT_BRANCH_ID;
      const menu = await getPublicDigitalMenuFromPg(branchParam);
      res.json({ ok: true, mode: 'postgres', menu });
    } catch (err: any) {
      res.status(404).json({ ok: false, error: err?.message || 'منوی دیجیتال شعبه مورد نظر یافت نشد.' });
    }
  });

  // 2. Authentication Routes
  const loginRateLimiter = createBoundedRateLimiter(15, 15 * 60 * 1000);
  const allowPublicUsersInProd = String(process.env.ALLOW_PUBLIC_USER_LIST || '').toLowerCase() === 'true';

  app.get('/api/auth/public-users', async (_req: Request, res: Response) => {
    if (!isPostgresModeActive()) {
      await ensurePostgresReady();
    }
    if (!isPostgresModeActive()) {
      res.json({ ok: true, users: [] });
      return;
    }
    // In production, never expose usernames, roles, or branch lists before authentication
    if (isProductionEnv && !allowPublicUsersInProd) {
      res.json({ ok: true, users: [] });
      return;
    }
    try {
      const users = await getPublicUsersFromPg();
      res.json({ ok: true, users });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت لیست کاربران' });
    }
  });

  app.post('/api/auth/login', loginRateLimiter, async (req: Request, res: Response) => {
    if (!isPostgresModeActive()) {
      await ensurePostgresReady();
    }
    if (!isPostgresModeActive()) {
      res.status(503).json({
        ok: false,
        error: 'پایگاه داده PostgreSQL متصل نیست.',
      });
      return;
    }
    try {
      const { username, password, mfaCode } = req.body || {};
      const result = await authenticateUserInPg(
        String(username || ''),
        String(password || ''),
        mfaCode !== undefined ? String(mfaCode) : undefined,
        getClientIp(req),
        req.headers['user-agent']
      );

      if (!result.ok) {
        if (result.requires2FA) {
          res.status(200).json({
            ok: false,
            requires2FA: true,
            user: result.user,
          });
          return;
        }
        res.status(401).json({ ok: false, error: result.error || 'اطلاعات ورود اشتباه است.' });
        return;
      }

      if (result.token) {
        const https = isHttpsRequest(req);
        res.cookie('gatan_token', result.token, {
          httpOnly: true,
          secure: isProductionEnv || https,
          sameSite: 'lax',
          maxAge: 7 * 24 * 3600 * 1000, // 7 days — aligned with SESSION_TTL_HOURS in PostgreSQL
          path: '/',
        });
      }

      res.json({
        ok: true,
        token: result.token,
        user: result.user,
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در ورود به سامانه' });
    }
  });

  app.post('/api/auth/logout', async (req: Request, res: Response) => {
    const token = extractToken(req);
    if (token && isPostgresModeActive()) {
      await revokeSessionInPg(token).catch(() => {});
    }
    const https = isHttpsRequest(req);
    res.clearCookie('gatan_token', {
      httpOnly: true,
      secure: isProductionEnv || https,
      sameSite: 'lax',
      path: '/',
    });
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.json({ ok: true, user: req.authUser });
  });

  app.post('/api/auth/sessions/cleanup', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    if (!isPostgresModeActive()) {
      res.status(503).json({ ok: false, error: 'پایگاه داده PostgreSQL متصل نیست.' });
      return;
    }
    try {
      const currentToken = extractToken(req);
      const result = await cleanupOldSessionsInPg(currentToken || undefined);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در پاکسازی نشست‌های فعال' });
    }
  });

  // 3. Admin User Management Routes (RBAC)
  app.get('/api/users', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const users = await getAllUsersAdminFromPg();
      res.json({ ok: true, users });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت کاربران' });
    }
  });

  app.post('/api/users', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const created = await createUserAdminInPg(
        req.authUser!,
        req.body || {},
        getClientIp(req)
      );
      res.status(201).json({ ok: true, user: created });
    } catch (err: any) {
      const msg = err?.code === '23505' ? 'این نام کاربری قبلاً ثبت شده است.' : (err?.message || 'خطا در ایجاد کاربر');
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.put('/api/users/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const updated = await updateUserAdminInPg(
        req.authUser!,
        String(req.params.id),
        req.body || {},
        getClientIp(req)
      );
      broadcastAllBranchesUpdate({
        type: 'roles_update',
        keys: ['users'],
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, user: updated });
    } catch (err: any) {
      const msg = err?.code === '23505' ? 'این نام کاربری تکراری است.' : (err?.message || 'خطا در ویرایش کاربر');
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.delete('/api/users/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await deleteUserAdminInPg(
        req.authUser!,
        String(req.params.id),
        getClientIp(req)
      );
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف کاربر' });
    }
  });

  // 3b. Admin Role Definition Management Routes (RBAC)
  app.get('/api/roles', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const roles = await getRolesAdminFromPg();
      res.json({ ok: true, roles });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت نقش‌های کاربری' });
    }
  });

  app.post('/api/roles', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const created = await createRoleAdminInPg(
        req.authUser!,
        req.body || {},
        getClientIp(req)
      );
      res.status(201).json({ ok: true, role: created });
    } catch (err: any) {
      const msg = err?.code === '23505' ? 'نقشی با این نام قبلاً تعریف شده است.' : (err?.message || 'خطا در تعریف نقش جدید');
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.put('/api/roles/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const updated = await updateRoleAdminInPg(
        req.authUser!,
        String(req.params.id),
        req.body || {},
        getClientIp(req)
      );
      broadcastAllBranchesUpdate({
        type: 'roles_update',
        keys: ['roles', 'users'],
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, role: updated });
    } catch (err: any) {
      const msg = err?.code === '23505' ? 'نام نقش وارد شده تکراری است.' : (err?.message || 'خطا در ویرایش نقش کاربری');
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.delete('/api/roles/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await deleteRoleAdminInPg(
        req.authUser!,
        String(req.params.id),
        getClientIp(req)
      );
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف نقش کاربری' });
    }
  });

  // 3c. Multi-Branch Management & Cross-Branch Copy Source Routes
  app.get('/api/branches', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const light = req.query.light === '1' || req.query.light === 'true';
      const branches = await getBranchesWithStatusFromPg(req.authUser!, { light });
      res.json({ ok: true, branches });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت اطلاعات شعبه‌ها' });
    }
  });

  app.post('/api/branches', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const created = await createBranchAdminInPg(
        req.authUser!,
        req.body || {},
        getClientIp(req)
      );
      res.status(201).json({ ok: true, branch: created });
    } catch (err: any) {
      const msg = err?.code === '23505' ? 'شناسه، نامک یا نام دیتابیس شعبه تکراری است.' : (err?.message || 'خطا در ایجاد شعبه جدید');
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.put('/api/branches/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const updated = await updateBranchAdminInPg(
        req.authUser!,
        String(req.params.id),
        req.body || {},
        getClientIp(req)
      );
      res.json({ ok: true, branch: updated });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ویرایش مشخصات شعبه' });
    }
  });

  app.delete('/api/branches/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      await deleteBranchAdminInPg(
        req.authUser!,
        String(req.params.id),
        getClientIp(req)
      );
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف شعبه' });
    }
  });

  app.get('/api/branches/:id/copy-source', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const sourceId = String(req.params.id || '').trim();
      if (!isValidBranchIdentifier(sourceId)) {
        res.status(400).json({ ok: false, error: 'شناسه شعبه مبدا نامعتبر است.' });
        return;
      }
      if (!canAccessBranch(req.authUser!, sourceId)) {
        res.status(403).json({ ok: false, error: 'شما مجوز دسترسی به شعبه مبدا را ندارید.' });
        return;
      }
      const data = await loadBranchCopySourceFromPg(req.authUser!, sourceId);
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در خواندن داده‌های شعبه مبدا' });
    }
  });

  // 4. Shared Database Read / Incremental Delta / SSE Real-Time Push / Uploads (Branch-Scoped)
  app.get('/api/db/events', requireAuth, requireBranchAccess, (req: AuthenticatedRequest, res: Response) => {
    const cleanup = registerSseClient(
      res,
      req.branchId || DEFAULT_BRANCH_ID,
      req.authUser?.username || 'user'
    );
    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  app.post('/api/uploads/image', requireAuth, requireBranchAccess, requireImageUploadAccess, (req: AuthenticatedRequest, res: Response) => {
    const dataUrl = typeof req.body?.dataUrl === 'string' ? req.body.dataUrl : '';
    const saved = saveBase64ImageToDisk(dataUrl, req.branchId);
    if (!saved.ok || 'error' in saved) {
      res.status(400).json({ ok: false, error: 'error' in saved ? saved.error : 'خطا در ذخیره تصویر' });
      return;
    }
    res.json({ ok: true, url: saved.url, sizeBytes: saved.sizeBytes, format: saved.format });
  });

  app.get('/api/db', requireAuth, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const keysParam = typeof req.query.keys === 'string' ? req.query.keys : '';
      const keys = keysParam
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const periodId = typeof req.query.periodId === 'string' ? req.query.periodId.trim() : undefined;
      const data = await loadCollectionsFromPg(
        req.authUser!,
        keys.length > 0 ? keys : undefined,
        req.branchId,
        periodId ? { periodId } : undefined
      );
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در خواندن پایگاه داده' });
    }
  });

  app.get('/api/db/manifest', requireAuth, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const manifest = await loadCollectionManifestFromPg(req.branchId);
      res.json({ ok: true, ...manifest });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت فهرست جداول پایگاه داده' });
    }
  });

  app.get('/api/db/collection-page', requireAuth, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const key = typeof req.query.key === 'string' ? req.query.key.trim() : '';
      if (!key) {
        res.status(400).json({ ok: false, error: 'پارامتر key الزامی است.' });
        return;
      }
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
      const afterSortOrder =
        req.query.afterSortOrder !== undefined && String(req.query.afterSortOrder).trim() !== ''
          ? Number(req.query.afterSortOrder)
          : undefined;
      const afterRecordId =
        typeof req.query.afterRecordId === 'string' && req.query.afterRecordId.trim() !== ''
          ? req.query.afterRecordId.trim()
          : undefined;
      const afterChunkIndex =
        req.query.afterChunkIndex !== undefined && String(req.query.afterChunkIndex).trim() !== ''
          ? Number(req.query.afterChunkIndex)
          : undefined;
      const periodId =
        typeof req.query.periodId === 'string' && req.query.periodId.trim() !== ''
          ? req.query.periodId.trim()
          : undefined;

      const page = await loadCollectionPageFromPg(req.authUser!, key, req.branchId, {
        limit: Number.isFinite(limit) ? limit : undefined,
        afterSortOrder: Number.isFinite(afterSortOrder) ? afterSortOrder : undefined,
        afterRecordId,
        afterChunkIndex: Number.isFinite(afterChunkIndex) ? afterChunkIndex : undefined,
        periodId,
      });
      res.json({ ok: true, ...page });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت صفحه رکوردهای پایگاه داده' });
    }
  });

  app.get('/api/db/delta', requireAuth, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      let clientVersions: Record<string, number> = {};
      if (typeof req.query.versions === 'string' && req.query.versions.trim()) {
        try {
          const parsed = JSON.parse(req.query.versions);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            for (const [k, v] of Object.entries(parsed)) {
              const num = Number(v);
              if (typeof k === 'string' && k.trim() && Number.isFinite(num) && num >= 0) {
                clientVersions[k.trim()] = Math.floor(num);
              }
            }
          }
        } catch {
          res.status(400).json({ ok: false, error: 'پارامتر versions نامعتبر است.' });
          return;
        }
      }
      const deferLargeFullKeys = req.query.deferLarge === '1' || req.query.deferLarge === 'true';
      const delta = await loadCollectionDeltasFromPg(req.authUser!, clientVersions, req.branchId, {
        deferLargeFullKeys,
      });
      res.json({ ok: true, ...delta });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت تغییرات تفاضلی' });
    }
  });

  app.get('/api/db/backup', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const backup = await exportFullDatabaseFromPg(req.authUser!, getClientIp(req), req.branchId);
      res.json({ ok: true, mode: 'postgres', ...backup });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در تهیه نسخه پشتیبان کامل از PostgreSQL' });
    }
  });

  app.get('/api/db/versions', requireAuth, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const versions = await getCollectionVersionsFromPg(req.branchId);
      res.json({ ok: true, versions });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در بررسی نسخه‌ها' });
    }
  });

  app.post('/api/db/sync', requireAuth, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { changes, recordPatches, baseVersions } = req.body || {};
      const safeChanges = changes && typeof changes === 'object' ? changes : {};
      const safePatches = recordPatches && typeof recordPatches === 'object' ? recordPatches : undefined;
      await assertSyncPayloadNotMutatingLockedPeriods(
        req.branchId || DEFAULT_BRANCH_ID,
        safeChanges,
        safePatches,
        req.authUser!,
        getClientIp(req)
      );
      const result = await syncCollectionsDeltaToPg(
        req.authUser!,
        safeChanges,
        baseVersions && typeof baseVersions === 'object' ? baseVersions : {},
        getClientIp(req),
        safePatches,
        req.branchId
      );
      if (result.forbiddenKeys && result.forbiddenKeys.length > 0) {
        res.status(403).json(result);
        return;
      }

      const touchedKeys = Array.from(
        new Set([...Object.keys(safeChanges), ...Object.keys(safePatches || {})])
      ).filter((k) => !result.conflicts.includes(k));

      if (touchedKeys.length > 0) {
        broadcastBranchUpdate(req.branchId, {
          type: 'db_update',
          keys: touchedKeys,
          versions: result.versions,
          actorUsername: req.authUser?.username,
        });
      }

      if (result.conflicts.length > 0) {
        res.status(409).json(result);
        return;
      }
      res.json(result);
    } catch (err: any) {
      if (isPeriodLockedError(err)) {
        sendPeriodLockedResponse(res, err);
        return;
      }
      res.status(500).json({ ok: false, error: err?.message || 'خطا در همگام‌سازی داده‌ها' });
    }
  });

  app.post('/api/db/sync/stage', requireAuth, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { syncId, chunkIndex, totalChunks, textPart } = req.body || {};
      const staged = await stageSyncPayloadChunkInPg(
        req.authUser!,
        String(syncId || ''),
        Number(chunkIndex),
        Number(totalChunks),
        typeof textPart === 'string' ? textPart : '',
        req.branchId
      );
      res.json({ ok: true, ...staged });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت بسته موقت همگام‌سازی' });
    }
  });

  app.post('/api/db/sync/commit', requireAuth, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { syncId } = req.body || {};
      const result = await commitStagedSyncPayloadInPg(
        req.authUser!,
        String(syncId || ''),
        getClientIp(req),
        req.branchId
      );
      if (result.forbiddenKeys && result.forbiddenKeys.length > 0) {
        res.status(403).json(result);
        return;
      }

      if (result.touchedKeys && result.touchedKeys.length > 0) {
        broadcastBranchUpdate(req.branchId, {
          type: 'db_update',
          keys: result.touchedKeys,
          versions: result.versions,
          actorUsername: req.authUser?.username,
        });
      }

      if (result.conflicts.length > 0) {
        res.status(409).json(result);
        return;
      }
      res.json(result);
    } catch (err: any) {
      if (isPeriodLockedError(err)) {
        sendPeriodLockedResponse(res, err);
        return;
      }
      res.status(500).json({ ok: false, error: err?.message || 'خطا در نهایی‌سازی همگام‌سازی تکه‌ای داده‌ها' });
    }
  });

  // 4b-periods. Fiscal Period Lifecycle: Unified Lock/Unlock, Default Period, and Opening Balances Wizard APIs (Admin-only)
  app.post('/api/periods/:periodId/lock', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const periodId = String(req.params.periodId || '').trim();
      const reason = String(req.body?.reason || '').trim();
      const result = await lockPeriodUnified(branchId, periodId, reason, req.authUser!, getClientIp(req));
      broadcastBranchUpdate(branchId, {
        type: 'db_update',
        keys: ['periods'],
        versions: result.versions,
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, period: result.period, periods: result.periods, versions: result.versions });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در قفل کردن دوره مالی' });
    }
  });

  app.post('/api/periods/:periodId/unlock', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const periodId = String(req.params.periodId || '').trim();
      const reason = String(req.body?.reason || '').trim();
      const result = await unlockPeriodUnified(branchId, periodId, reason, req.authUser!, getClientIp(req));
      broadcastBranchUpdate(branchId, {
        type: 'db_update',
        keys: ['periods'],
        versions: result.versions,
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, period: result.period, periods: result.periods, versions: result.versions });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در بازگشایی دوره مالی' });
    }
  });

  app.post('/api/periods/:periodId/set-default', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const periodId = String(req.params.periodId || '').trim();
      const result = await setDefaultPeriodUnified(branchId, periodId, req.authUser!, getClientIp(req));
      broadcastBranchUpdate(branchId, {
        type: 'db_update',
        keys: ['periods'],
        versions: result.versions,
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, period: result.period, periods: result.periods, versions: result.versions });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تعیین دوره پیش‌فرض سیستم' });
    }
  });

  app.post('/api/periods/opening/preview', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const sourcePeriodId = String(req.body?.sourcePeriodId || '').trim();
      const targetPeriodId = String(req.body?.targetPeriodId || '').trim();
      if (!sourcePeriodId || !targetPeriodId) {
        res.status(400).json({ ok: false, error: 'شناسه دوره مبدأ و دوره مقصد الزامی است.' });
        return;
      }
      const preview = await previewServerPeriodOpening(branchId, sourcePeriodId, targetPeriodId);
      res.json({ ok: true, ...preview });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه پیش‌نمایش سند افتتاحیه' });
    }
  });

  app.post('/api/periods/opening/execute', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const result = await executeServerPeriodOpening(branchId, req.body || {}, req.authUser!, getClientIp(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      if (isPeriodLockedError(err)) {
        sendPeriodLockedResponse(res, err);
        return;
      }
      const status = Number(err?.statusCode) || 400;
      res.status(status).json({
        ok: false,
        code: err?.code,
        error: err?.message || 'خطا در اجرای سند افتتاحیه دوره مالی',
      });
    }
  });

  app.post('/api/db/import', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { database, source } = req.body || {};
      if (!database || typeof database !== 'object') {
        res.status(400).json({ ok: false, error: 'ساختار پایگاه داده نامعتبر است.' });
        return;
      }
      const result = await importFullDatabaseToPg(
        req.authUser!,
        database as Record<string, unknown>,
        String(source || 'manual_import'),
        getClientIp(req),
        req.branchId
      );
      broadcastBranchUpdate(req.branchId, {
        type: 'db_full_reload',
        keys: Object.keys(result.versions || {}),
        versions: result.versions,
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در انتقال پایگاه داده' });
    }
  });

  app.post('/api/db/import/stage', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { importId, chunks } = req.body || {};
      const result = await stageImportChunksInPg(
        req.authUser!,
        String(importId || ''),
        Array.isArray(chunks) ? chunks : [],
        req.branchId
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در ارسال بسته داده به صف PostgreSQL' });
    }
  });

  app.post('/api/db/import/commit', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { importId, source, users, roles } = req.body || {};
      const result = await commitStagedImportInPg(
        req.authUser!,
        String(importId || ''),
        String(source || 'chunked_import'),
        users,
        getClientIp(req),
        roles,
        req.branchId
      );
      broadcastBranchUpdate(req.branchId, {
        type: 'db_full_reload',
        keys: Object.keys(result.versions || {}),
        versions: result.versions,
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در نهایی‌سازی ذخیره داده‌ها در PostgreSQL' });
    }
  });

  app.get('/api/audit-logs', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const limit = Number(req.query.limit || 100);
      const logs = await getAuditLogsFromPg(limit, req.branchId);
      res.json({ ok: true, logs });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت گزارش وقایع' });
    }
  });

  // 4b. ERP Admin Digital Menu Configuration Routes (RBAC + Branch Protected)
  app.get('/api/digital-menu/config', requireAuth, requireBranchAccess, requireDigitalMenuAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await getDigitalMenuConfigAdminFromPg(req.branchId);
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات منوی دیجیتال' });
    }
  });

  app.put('/api/digital-menu/config', requireAuth, requireBranchAccess, requireDigitalMenuAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const payload = req.body?.config !== undefined ? req.body.config : req.body;
      if (!payload || typeof payload !== 'object') {
        res.status(400).json({ ok: false, error: 'ساختار تنظیمات منوی دیجیتال نامعتبر است.' });
        return;
      }
      const saved = await saveDigitalMenuConfigInPg(req.authUser!, payload, getClientIp(req), req.branchId);
      broadcastBranchUpdate(req.branchId, {
        type: 'db_update',
        keys: ['digitalMenu'],
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, ...saved });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات منوی دیجیتال' });
    }
  });

  // 4c. POS Print Queue & Windows 10 Print Agent Routes (Branch-Isolated)
  app.get('/api/print-jobs', requirePrintQueueAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const limit = Number(req.query.limit || 50);
      const [jobs, station] = await Promise.all([
        listPrintJobs(limit, req.branchId),
        getPrintStationStatus(req.branchId),
      ]);
      res.json({ ok: true, jobs, station });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت صف چاپ صندوق' });
    }
  });

  app.use(
    '/api/print-jobs',
    createPeriodLockMiddleware({
      source: 'print_jobs',
      extractBranchId,
      fallbackToDefaultPeriod: true,
    })
  );
  app.use(
    '/api/print-agent',
    createPeriodLockMiddleware({
      source: 'print_agent',
      extractBranchId,
      allowPathPatterns: [/\/heartbeat$/i, /\/rotate-key$/i],
      fallbackToDefaultPeriod: true,
    })
  );

  app.post('/api/print-jobs', requirePrintQueueAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body || {};
      const requestedBy = req.authUser?.fullName || String(body.requestedBy || 'کاربر سامانه');
      const job = await enqueuePrintJob(
        {
          jobType: String(body.jobType || 'customer_receipt'),
          title: String(body.title || 'فیش چاپی'),
          orderId: body.orderId ? String(body.orderId) : undefined,
          orderNumber: body.orderNumber ? String(body.orderNumber) : undefined,
          departmentName: body.departmentName ? String(body.departmentName) : undefined,
          paperWidthMm: Number(body.paperWidthMm || 72),
          copies: Number(body.copies || 1),
          htmlContent: String(body.htmlContent || ''),
          requestedBy,
        },
        req.branchId
      );
      const station = await getPrintStationStatus(req.branchId);
      res.status(201).json({ ok: true, job, station });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت فیش در صف چاپ' });
    }
  });

  app.post('/api/print-jobs/test', requirePrintQueueAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const requestedBy = req.authUser?.fullName || 'تست چاپگر';
      const job = await enqueuePrintJob(
        {
          jobType: 'test_print',
          title: 'تست اتصال فیش‌پرینتر Sewoo 100',
          paperWidthMm: 72,
          copies: 1,
          htmlContent: buildTestPrintHtml(),
          requestedBy,
        },
        req.branchId
      );
      const station = await getPrintStationStatus(req.branchId);
      res.status(201).json({ ok: true, job, station });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در ثبت فیش تست' });
    }
  });

  app.post('/api/print-jobs/clear-finished', requirePrintQueueAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const deletedCount = await clearFinishedPrintJobs(req.branchId);
      const station = await getPrintStationStatus(req.branchId);
      res.json({ ok: true, deletedCount, station });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در پاک‌سازی صف چاپ' });
    }
  });

  app.post('/api/print-jobs/:id/retry', requirePrintQueueAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const job = await retryPrintJob(String(req.params.id || ''), req.branchId);
      if (!job) {
        res.status(404).json({ ok: false, error: 'فیش مورد نظر یافت نشد.' });
        return;
      }
      const station = await getPrintStationStatus(req.branchId);
      res.json({ ok: true, job, station });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در ارسال مجدد فیش' });
    }
  });

  app.delete('/api/print-jobs/:id', requirePrintQueueAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const removed = await cancelPrintJob(String(req.params.id || ''), req.branchId);
      if (!removed) {
        res.status(404).json({ ok: false, error: 'فیش مورد نظر یافت نشد.' });
        return;
      }
      const station = await getPrintStationStatus(req.branchId);
      res.json({ ok: true, station });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در حذف فیش از صف چاپ' });
    }
  });

  app.post('/api/print-agent/rotate-key', requirePrintAdminAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const stationName = req.body?.stationName ? String(req.body.stationName) : undefined;
      const result = await rotatePrintAgentKey(stationName, req.branchId);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در تولید کلید جدید سرویس چاپ' });
    }
  });

  app.get('/api/print-agent/bundle', requirePrintAdminAccess, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const baseDir = path.resolve(process.cwd(), 'print-agent-windows');
      const allowedFiles = [
        'agent.mjs',
        'print-image.ps1',
        'install-service.bat',
        'uninstall-service.bat',
        'test-print.bat',
        'README-FA.txt',
      ];
      const files: Record<string, string> = {};
      for (const name of allowedFiles) {
        const resolved = path.resolve(baseDir, name);
        if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
          continue;
        }
        files[name] = fs.readFileSync(resolved, 'utf8');
      }
      res.json({ ok: true, files });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در خواندن فایل‌های سرویس چاپ ویندوز' });
    }
  });

  // Windows 10 Print Agent machine endpoints (authenticated via X-Print-Agent-Key)
  app.post('/api/print-agent/heartbeat', requirePrintAgentAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body || {};
      const station = await recordAgentHeartbeat(
        {
          hostname: body.hostname ? String(body.hostname) : undefined,
          printerName: body.printerName ? String(body.printerName) : undefined,
          availablePrinters: Array.isArray(body.availablePrinters) ? body.availablePrinters : undefined,
          agentVersion: body.agentVersion ? String(body.agentVersion) : undefined,
          ipAddress: getClientIp(req),
        },
        req.branchId
      );
      res.json({ ok: true, station });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Heartbeat error' });
    }
  });

  app.post('/api/print-agent/claim-next', requirePrintAgentAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const stationId = req.body?.stationId ? String(req.body.stationId) : undefined;
      const job = await claimNextPrintJob(stationId, req.branchId);
      res.json({ ok: true, job });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Claim job error' });
    }
  });

  app.post('/api/print-agent/jobs/:id/complete', requirePrintAgentAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body || {};
      const job = await completePrintJob(
        String(req.params.id || ''),
        {
          ok: Boolean(body.ok),
          errorMessage: body.errorMessage ? String(body.errorMessage) : undefined,
        },
        req.branchId
      );
      if (!job) {
        res.status(404).json({ ok: false, error: 'Print job not found' });
        return;
      }
      res.json({ ok: true, job });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Complete job error' });
    }
  });

  // Enterprise Server-side database backup, restore & Tehran scheduler management
  app.get('/api/server-backups', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const scope = String(req.query.scope || '').trim();
      const filterBranch = scope === 'all' ? 'all' : req.branchId || DEFAULT_BRANCH_ID;
      const backups = listServerBackupsOnDisk(filterBranch);
      const scheduler = getServerBackupSchedulerStatus();
      res.json({ ok: true, backups, scheduler, activeBranchId: req.branchId || DEFAULT_BRANCH_ID });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در لیست کردن پشتیبان‌های سرور' });
    }
  });

  app.get('/api/server-backups/schedule', requireAuth, requireAdmin, requireBranchAccess, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      res.json({ ok: true, scheduler: getServerBackupSchedulerStatus() });
    } catch (err: any) {
      console.error('server-backups/schedule GET error:', err);
      res.status(500).json({ ok: false, error: 'خطا در دریافت تنظیمات زمان‌بندی بکاپ' });
    }
  });

  app.put('/api/server-backups/schedule', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const updated = updateServerBackupScheduleConfig(req.body || {});
      res.json({ ok: true, config: updated, scheduler: getServerBackupSchedulerStatus() });
    } catch (err: any) {
      console.error('server-backups/schedule PUT error:', err);
      res.status(500).json({ ok: false, error: 'خطا در ذخیره تنظیمات زمان‌بندی بکاپ' });
    }
  });

  app.get('/api/server-backups/jobs/:jobId', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const job = getServerBackupJob(req.params.jobId || '');
      if (!job) {
        res.status(404).json({ ok: false, error: 'شناسه عملیات پشتیبان‌گیری/بازیابی یافت نشد یا منقضی شده است.' });
        return;
      }
      res.json({
        ok: true,
        job,
        scheduler: job.status === 'completed' ? getServerBackupSchedulerStatus() : undefined,
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در بررسی وضعیت عملیات سرور' });
    }
  });

  app.post('/api/server-backups', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!isPostgresModeActive()) {
        res.status(400).json({ ok: false, error: 'پشتیبان‌گیری روی سرور نیازمند فعال بودن حالت PostgreSQL است.' });
        return;
      }
      const actor = req.authUser || { id: 'admin', username: 'admin', fullName: 'Admin', role: 'مدیر ارشد' };
      const ip = getClientIp(req);
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const requestedKind = String(req.body?.kind || 'manual') as ServerBackupKind;
      const allowedKinds: ServerBackupKind[] = ['manual', 'incremental_30m', 'scheduled_0600', 'scheduled_2359'];
      const kind: ServerBackupKind = allowedKinds.includes(requestedKind) ? requestedKind : 'manual';
      const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 200) : undefined;
      const onlyIfChanged = Boolean(req.body?.onlyIfChanged);
      const includeRawSyncTables = Boolean(req.body?.includeRawSyncTables);

      // Background job mode prevents reverse-proxy (Nginx/Cloud Run) 504 timeouts on large databases
      if (req.body?.async === true) {
        const job = startServerBackupJob({
          actor,
          ipAddress: ip,
          branchId,
          kind,
          note,
          onlyIfChanged,
          includeRawSyncTables,
        });
        res.status(202).json({ ok: true, async: true, job });
        return;
      }

      const result = await createServerBackupOnDisk({
        actor,
        ipAddress: ip,
        branchId,
        kind,
        note,
        onlyIfChanged,
        includeRawSyncTables,
      });

      if (result.skipped) {
        res.json({
          ok: true,
          skipped: true,
          message: result.reason || 'تغییر جدیدی نسبت به آخرین بکاپ وجود ندارد.',
          scheduler: getServerBackupSchedulerStatus(),
        });
        return;
      }

      res.json({
        ok: true,
        message: includeRawSyncTables
          ? 'نسخه پشتیبان جامع (شامل داده‌های خام سپیدار و سامان) روی سرور ایجاد شد.'
          : 'نسخه پشتیبان جامع ERP (کالکشن‌ها + جداول حسابداری، انبار، فروش و تطبیق‌ها) روی سرور ایجاد شد.',
        backup: result.backup,
        scheduler: getServerBackupSchedulerStatus(),
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در ایجاد پشتیبان روی سرور' });
    }
  });

  app.post('/api/server-backups/upload', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const filename = String(req.body?.filename || 'backup.json').trim();
      const contentBase64 = typeof req.body?.contentBase64 === 'string' ? req.body.contentBase64 : '';
      const contentText = typeof req.body?.contentText === 'string' ? req.body.contentText : '';
      if (!contentBase64 && !contentText) {
        res.status(400).json({ ok: false, error: 'محتوای فایل پشتیبان ارسال نشده است.' });
        return;
      }
      const rawBuffer = contentBase64
        ? Buffer.from(contentBase64, 'base64')
        : Buffer.from(contentText, 'utf-8');

      const actor = req.authUser || { id: 'admin', username: 'admin', fullName: 'Admin', role: 'مدیر ارشد' };
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const backup = await saveUploadedBackupToServer({
        rawBuffer,
        originalFilename: filename,
        actor,
        branchId,
      });

      res.json({ ok: true, message: 'فایل پشتیبان با موفقیت روی سرور بارگذاری و تأیید شد.', backup });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'فایل پشتیبان نامعتبر است.' });
    }
  });

  app.post('/api/server-backups/restore/:filename', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!isPostgresModeActive()) {
        res.status(400).json({ ok: false, error: 'بازیابی روی سرور نیازمند فعال بودن حالت PostgreSQL است.' });
        return;
      }
      const actor = req.authUser || { id: 'admin', username: 'admin', fullName: 'Admin', role: 'مدیر ارشد' };
      const ip = getClientIp(req);
      const branchId = req.branchId || DEFAULT_BRANCH_ID;

      if (req.body?.async === true) {
        const job = startServerRestoreJob({
          filename: req.params.filename || '',
          actor,
          ipAddress: ip,
          branchId,
          onCompleted: () => {
            broadcastBranchUpdate(branchId, {
              type: 'db_full_reload',
              keys: ['*'],
              actorUsername: actor.username || 'admin',
            });
          },
        });
        res.status(202).json({ ok: true, async: true, job });
        return;
      }

      const result = await restoreServerBackupFromDisk({
        filename: req.params.filename || '',
        actor,
        ipAddress: ip,
        branchId,
      });

      broadcastBranchUpdate(branchId, {
        type: 'db_full_reload',
        keys: ['*'],
        actorUsername: actor.username || 'admin',
      });
      res.json({
        ok: true,
        message: result.message,
        safetyBackupFilename: result.safetyBackupFilename,
        tablesRestored: result.tablesRestored,
        rowsRestored: result.rowsRestored,
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در بازیابی پشتیبان سرور' });
    }
  });

  app.post('/api/server-backups/prune', requireAuth, requireAdmin, requireBranchAccess, async (_req: AuthenticatedRequest, res: Response) => {
    try {
      const removed = pruneExpiredServerBackups();
      res.json({
        ok: true,
        removed,
        message: removed > 0 ? `${removed} فایل منقضی پاکسازی شد.` : 'فایل منقضی‌شده‌ای برای پاکسازی وجود نداشت.',
        scheduler: getServerBackupSchedulerStatus(),
      });
    } catch (err: any) {
      console.error('server-backups/prune error:', err);
      res.status(500).json({ ok: false, error: 'خطا در پاکسازی پشتیبان‌های منقضی' });
    }
  });

  app.delete('/api/server-backups/:filename', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      deleteServerBackupFromDisk(req.params.filename || '');
      res.json({ ok: true, message: 'فایل پشتیبان سرور حذف شد.' });
    } catch (err: any) {
      console.error('server-backups DELETE error:', err);
      res.status(500).json({ ok: false, error: 'خطا در حذف پشتیبان سرور' });
    }
  });

  app.get('/api/server-backups/download/:filename', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const filePath = resolveServerBackupDownloadPath(req.params.filename || '');
      if (!filePath) {
        res.status(404).json({ ok: false, error: 'فایل پشتیبان یافت نشد.' });
        return;
      }
      res.download(filePath, path.basename(filePath));
    } catch (err: any) {
      console.error('server-backups download error:', err);
      res.status(500).json({ ok: false, error: 'خطا در دانلود فایل' });
    }
  });

  app.get('/api/server-backups/db-maintenance/preview', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const scheduler = getServerBackupSchedulerStatus();
      const logDaysRaw = req.query.logRetentionDays;
      const logRetentionDays =
        logDaysRaw !== undefined && logDaysRaw !== ''
          ? Math.min(365, Math.max(1, Math.round(Number(logDaysRaw))))
          : scheduler.config.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS;
      const preview = await previewDatabaseLightening({
        branchId: req.branchId || DEFAULT_BRANCH_ID,
        logRetentionDays: Number.isFinite(logRetentionDays) ? logRetentionDays : DEFAULT_LOG_RETENTION_DAYS,
        backupRetentionDays: scheduler.config.retentionDailyDays ?? DEFAULT_BACKUP_RETENTION_DAYS,
      });
      res.json({ ok: true, preview, scheduler });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در بررسی وضعیت سبک‌سازی دیتابیس' });
    }
  });

  app.post('/api/server-backups/db-maintenance/execute', requireAuth, requireAdmin, requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body || {};
      const scheduler = getServerBackupSchedulerStatus();
      const logRetentionDays =
        body.logRetentionDays !== undefined
          ? Math.min(365, Math.max(1, Math.round(Number(body.logRetentionDays))))
          : scheduler.config.logRetentionDays ?? DEFAULT_LOG_RETENTION_DAYS;
      const result = await executeDatabaseLightening({
        branchId: req.branchId || DEFAULT_BRANCH_ID,
        logRetentionDays: Number.isFinite(logRetentionDays) ? logRetentionDays : DEFAULT_LOG_RETENTION_DAYS,
        selectedRuleIds: Array.isArray(body.selectedRuleIds)
          ? body.selectedRuleIds.map((x: unknown) => String(x)).filter(Boolean)
          : undefined,
        runVacuumAnalyze: body.runVacuumAnalyze !== false,
      });
      const prunedBackupsRemoved =
        body.pruneExpiredBackups !== false ? pruneExpiredServerBackups() : 0;
      res.json({
        ok: true,
        result: { ...result, prunedBackupsRemoved },
        scheduler: getServerBackupSchedulerStatus(),
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در اجرای سبک‌سازی دیتابیس' });
    }
  });

  // 4e. Online Storefront, Orders, Iranian Payment Gateways, Unified CRM & SMS Panel
  mountOnlineStoreRoutes(app, {
    requireAuth,
    requireBranchAccess,
    extractBranchId,
  });

  // Unified server-side HTTP 423 Period Lock Guards for Sepidar, Saman, Accounting, ERP Ops, and ERP Suite
  app.use(
    '/api/sepidar',
    createPeriodLockMiddleware({
      source: 'sepidar',
      extractBranchId,
      allowPathPatterns: [/\/preview/i, /\/search/i, /\/check/i],
    })
  );
  app.use(
    '/api/sepidar-agent',
    createPeriodLockMiddleware({
      source: 'sepidar_agent',
      extractBranchId,
      allowPathPatterns: [/\/heartbeat$/i, /\/confirm-branch/i],
      fallbackToDefaultPeriod: true,
    })
  );
  app.use(
    '/api/saman',
    createPeriodLockMiddleware({
      source: 'saman',
      extractBranchId,
      allowPathPatterns: [/\/heartbeat$/i, /\/preview/i, /\/confirm-binding/i],
    })
  );
  app.use(
    '/api/accounting',
    createPeriodLockMiddleware({
      source: 'accounting',
      extractBranchId,
      allowPathPatterns: [/\/period-control\/reopen$/i, /\/preview/i],
    })
  );
  app.use(
    '/api/erp-ops',
    createPeriodLockMiddleware({
      source: 'erp_ops',
      extractBranchId,
      allowPathPatterns: [/\/preview/i],
    })
  );
  app.use(
    '/api/erp-suite',
    createPeriodLockMiddleware({
      source: 'erp_suite',
      extractBranchId,
      allowPathPatterns: [/\/preview/i],
    })
  );

  // 4f. Sepidar POS (DbDasht_data) Windows Agent & Isolated Staging Integration
  mountSepidarPosRoutes(app, {
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    extractBranchId,
  });

  // 4g. Saman Accounting (.sda) Independent Windows Agent & Isolated Staging Integration
  mountSamanRoutes(app, {
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    extractBranchId,
  });

  // 4h. ERP Double-Entry Accounting Core & Real Expense Ledger
  mountAccountingRoutes(app, {
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    extractBranchId,
  });

  // 4i. ERP Operations Core (VAT Rules, Unified Inventory Ledger, Waste/Surplus, Fast POS, Payroll Settlements, Reconciliation)
  mountErpOperationsRoutes(app, {
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    extractBranchId,
  });

  // 4j. ERP Full Operations Suite (Purchase Invoices/Receipts, Doc Numbering, FIFO/Kardex, Production Execution, Counterparty Subledgers)
  mountErpSuiteRoutes(app, {
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    extractBranchId,
  });

  // Unknown API endpoints return JSON 404
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ ok: false, error: 'مسیر API یافت نشد.' });
  });

  const httpServer = http.createServer(app);
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.requestTimeout = 300_000;

  // ==================== SEO: ROBOTS.TXT, SITEMAP.XML & ROUTE-AWARE HTML META ====================
  const CANONICAL_ORIGIN = 'https://gattan.ir';
  const ROBOTS_TXT_CONTENT = [
    'User-agent: *',
    'Allow: /',
    'Allow: /menu',
    'Disallow: /api/',
    '',
    `Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`,
    '',
  ].join('\n');

  const SITEMAP_XML_CONTENT = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    '  <url>',
    `    <loc>${CANONICAL_ORIGIN}/</loc>`,
    '    <changefreq>daily</changefreq>',
    '    <priority>1.0</priority>',
    '  </url>',
    '  <url>',
    `    <loc>${CANONICAL_ORIGIN}/menu</loc>`,
    '    <changefreq>daily</changefreq>',
    '    <priority>0.9</priority>',
    '  </url>',
    '</urlset>',
    '',
  ].join('\n');

  const MENU_JSON_LD = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': ['CafeOrCoffeeShop', 'Bakery'],
        '@id': `${CANONICAL_ORIGIN}/#business`,
        name: 'کافه نان و شیرینی گاتان شیراز',
        url: `${CANONICAL_ORIGIN}/`,
        description:
          'منوی دیجیتال کافه گاتان شیراز؛ مشاهده انواع نوشیدنی، نان، شیرینی و خوراکی‌ها همراه با قیمت و جزئیات محصولات.',
        image: `${CANONICAL_ORIGIN}/shop-icon-512.png`,
        logo: `${CANONICAL_ORIGIN}/shop-icon-512.png`,
        servesCuisine: ['نان تازه', 'شیرینی', 'فینگرفود', 'قهوه و نوشیدنی‌های کافه'],
        hasMenu: `${CANONICAL_ORIGIN}/menu`,
        address: {
          '@type': 'PostalAddress',
          addressLocality: 'شیراز',
          addressRegion: 'فارس',
          addressCountry: 'IR',
        },
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${CANONICAL_ORIGIN}/menu#breadcrumb`,
        itemListElement: [
          {
            '@type': 'ListItem',
            position: 1,
            name: 'فروشگاه آنلاین گاتان',
            item: `${CANONICAL_ORIGIN}/`,
          },
          {
            '@type': 'ListItem',
            position: 2,
            name: 'منوی دیجیتال کافه گاتان شیراز',
            item: `${CANONICAL_ORIGIN}/menu`,
          },
        ],
      },
      {
        '@type': 'Menu',
        '@id': `${CANONICAL_ORIGIN}/menu#menu`,
        name: 'منوی دیجیتال کافه گاتان شیراز',
        url: `${CANONICAL_ORIGIN}/menu`,
        inLanguage: 'fa-IR',
      },
    ],
  });

  const applySeoAndPwaToHtml = (rawHtml: string, reqPath: string, res: Response): string => {
    const normalizedPath = reqPath.replace(/\/+$/, '') || '/';
    const isErp = normalizedPath === '/erp' || normalizedPath.startsWith('/erp/');
    const isMenu = normalizedPath === '/menu' || normalizedPath.startsWith('/menu/');
    const isTrack = normalizedPath === '/track' || normalizedPath === '/shop/track';

    const replaceMeta = (html: string, attr: 'name' | 'property', key: string, value: string) =>
      html.replace(
        new RegExp(`<meta\\s+[^>]*${attr}="${key}"[^>]*>`, 'is'),
        `<meta ${attr}="${key}" content="${value}" />`
      );

    if (isErp) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      let html = rawHtml
        .replace(/<title>[\s\S]*?<\/title>/i, '<title>پنل مدیریت و ERP گاتان</title>')
        .replace(/<link\s+[^>]*rel="canonical"[^>]*>\s*/i, '')
        .replace(/<script\s+type="application\/ld\+json"\s+id="gatan-seo-jsonld">[\s\S]*?<\/script>\s*/i, '')
        // Remove all existing manifest link tags and inject strictly ONE valid ERP manifest tag
        .replace(/<link\s+[^>]*rel="manifest"[^>]*>\s*/gi, '')
        .replace(/<\/head>/i, '  <link rel="manifest" href="/manifest-erp.webmanifest" />\n  </head>')
        .replace(/href="\/shop-apple-touch-icon\.png[^"]*"/g, 'href="/apple-touch-icon.png?v=4"')
        .replace(/href="\/shop-icon-192\.png[^"]*"/g, 'href="/pwa-192x192.png?v=4"')
        .replace(/href="\/shop-icon\.svg[^"]*"/g, 'href="/icon.svg?v=4"')
        .replace(
          /name="apple-mobile-web-app-title" content="[^"]*"/g,
          'name="apple-mobile-web-app-title" content="گاتان ERP"'
        )
        .replace(
          /name="apple-mobile-web-app-status-bar-style" content="[^"]*"/g,
          'name="apple-mobile-web-app-status-bar-style" content="black-translucent"'
        )
        .replace(
          /name="theme-color" content="[^"]*"/g,
          'name="theme-color" content="#493126"'
        );
      html = replaceMeta(html, 'name', 'description', 'پنل مدیریت یکپارچه و سامانه ERP داخلی گاتان.');
      html = replaceMeta(html, 'name', 'robots', 'noindex, nofollow, noarchive');
      html = replaceMeta(html, 'property', 'og:title', 'پنل مدیریت و ERP گاتان');
      html = replaceMeta(html, 'property', 'og:description', 'پنل مدیریت یکپارچه و سامانه ERP داخلی گاتان.');
      html = replaceMeta(html, 'property', 'og:url', `${CANONICAL_ORIGIN}/erp`);
      html = replaceMeta(html, 'property', 'og:image', `${CANONICAL_ORIGIN}/pwa-512x512.png`);
      html = replaceMeta(html, 'name', 'twitter:title', 'پنل مدیریت و ERP گاتان');
      html = replaceMeta(html, 'name', 'twitter:description', 'پنل مدیریت یکپارچه و سامانه ERP داخلی گاتان.');
      html = replaceMeta(html, 'name', 'twitter:image', `${CANONICAL_ORIGIN}/pwa-512x512.png`);
      return html;
    }

    if (isMenu) {
      const menuTitle = 'منوی دیجیتال کافه گاتان شیراز | مشاهده منو و قیمت‌ها';
      const menuDesc =
        'منوی دیجیتال کافه گاتان شیراز؛ مشاهده انواع نوشیدنی، نان، شیرینی و خوراکی‌ها همراه با قیمت و جزئیات محصولات.';
      let html = rawHtml
        .replace(/<title>[\s\S]*?<\/title>/i, `<title>${menuTitle}</title>`)
        .replace(
          /<link\s+[^>]*rel="canonical"[^>]*>/i,
          `<link rel="canonical" href="${CANONICAL_ORIGIN}/menu" />`
        )
        .replace(
          /<script\s+type="application\/ld\+json"\s+id="gatan-seo-jsonld">[\s\S]*?<\/script>/i,
          `<script type="application/ld+json" id="gatan-seo-jsonld">${MENU_JSON_LD}</script>`
        );
      html = replaceMeta(html, 'name', 'description', menuDesc);
      html = replaceMeta(html, 'name', 'robots', 'index, follow');
      html = replaceMeta(html, 'property', 'og:title', menuTitle);
      html = replaceMeta(html, 'property', 'og:description', menuDesc);
      html = replaceMeta(html, 'property', 'og:url', `${CANONICAL_ORIGIN}/menu`);
      html = replaceMeta(html, 'name', 'twitter:title', menuTitle);
      html = replaceMeta(html, 'name', 'twitter:description', menuDesc);
      return html;
    }

    if (isTrack) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      let html = rawHtml
        .replace(/<title>[\s\S]*?<\/title>/i, '<title>پیگیری سفارش آنلاین | کافه نان و شیرینی گاتان شیراز</title>')
        .replace(/<link\s+[^>]*rel="canonical"[^>]*>\s*/i, '');
      html = replaceMeta(html, 'name', 'robots', 'noindex, nofollow');
      return html;
    }

    return rawHtml;
  };

  app.get('/robots.txt', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(ROBOTS_TXT_CONTENT);
  });

  app.get('/sitemap.xml', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(SITEMAP_XML_CONTENT);
  });

  // Always serve ERP Web App Manifest with strict manifest MIME type in both dev & production
  app.get('/manifest-erp.webmanifest', (_req: Request, res: Response) => {
    const prodManifest = path.resolve(process.cwd(), 'dist', 'manifest-erp.webmanifest');
    const pubManifest = path.resolve(process.cwd(), 'public', 'manifest-erp.webmanifest');
    const filePath = fs.existsSync(prodManifest) ? prodManifest : pubManifest;
    if (!fs.existsSync(filePath)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(filePath);
  });

  // 5. Vite Middleware (Dev) or Static Dist (Production)
  const distIndexExists = fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    process.env.APP_ENV === 'production' ||
    (process.env.npm_lifecycle_event === 'start' && distIndexExists) ||
    (Boolean(process.env.K_SERVICE) && process.env.NODE_ENV !== 'development' && distIndexExists);
  if (!isProd) {
    // In Vite 6 middlewareMode with HMR disabled, Vite still injects /@vite/client which tries
    // to connect to ws://host:24678 and fails behind reverse proxies. Serve the exact client
    // helper exports (updateStyle, removeStyle, createHotContext, injectQuery, ErrorOverlay)
    // without opening any WebSocket.
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(`
const sheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
const cspNonce = "document" in globalThis
  ? document.querySelector("meta[property=csp-nonce]")?.nonce
  : undefined;
let lastInsertedStyle;
function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (cspNonce) style.setAttribute("nonce", cspNonce);
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
const hotDataMap = new Map();
function createHotContext(ownerPath) {
  if (!hotDataMap.has(ownerPath)) hotDataMap.set(ownerPath, {});
  return {
    get data() { return hotDataMap.get(ownerPath); },
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return pathname + "?" + queryToInject + (search ? "&" + search.slice(1) : "") + (hash || "");
}
class ErrorOverlay extends (typeof HTMLElement !== "undefined" ? HTMLElement : Object) {}
export { ErrorOverlay, createHotContext, injectQuery, removeStyle, updateStyle };
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    const devIndexHtmlPath = path.resolve(process.cwd(), 'index.html');
    app.get('*', async (req: Request, res: Response, next: NextFunction) => {
      if (
        req.path.startsWith('/api/') ||
        /\.(js|mjs|ts|tsx|css|png|jpg|jpeg|webp|svg|ico|woff2?|webmanifest|map|xml|txt)$/i.test(req.path)
      ) {
        next();
        return;
      }
      try {
        const rawHtml = fs.readFileSync(devIndexHtmlPath, 'utf-8');
        const transformed = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        const finalHtml = applySeoAndPwaToHtml(transformed, req.path, res);
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(finalHtml);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.webmanifest')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          } else if (
            filePath.endsWith('sw.js') ||
            filePath.endsWith('registerSW.js') ||
            filePath.endsWith('index.html')
          ) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            // Vite content-hashed chunks & WebP assets are safe to cache immutably for 1 year
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (/\.(png|webp|jpg|jpeg|svg|ico|woff2?)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
          }
        },
      })
    );
    const indexHtmlPath = path.join(distDir, 'index.html');
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ ok: false, error: 'مسیر API یافت نشد.' });
        return;
      }
      if (/\.(js|mjs|css|png|jpg|jpeg|webp|svg|ico|woff2?|webmanifest|map)$/i.test(req.path)) {
        res.status(404).end();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      if (fs.existsSync(indexHtmlPath)) {
        try {
          const rawHtml = fs.readFileSync(indexHtmlPath, 'utf-8');
          const finalHtml = applySeoAndPwaToHtml(rawHtml, req.path, res);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.send(finalHtml);
          return;
        } catch {
          // fallback to raw index.html
        }
      }
      res.sendFile(indexHtmlPath);
    });
  }

  // Start automated Tehran-timezone server backup schedulers (non-fatal on read-only containers)
  try {
    startServerBackupSchedulers();
  } catch (schedErr: any) {
    console.warn('[Server] Non-fatal backup scheduler init warning:', schedErr?.message || schedErr);
  }

  const port = Number(process.env.PORT || 3000);
  const pgInitPromise = initPostgres().catch((pgErr: any) => {
    console.warn('[Server] PostgreSQL startup notice:', pgErr?.message || pgErr);
  });

  // On self-hosted VPS (non-Cloud-Run), wait briefly for PostgreSQL pool before opening port
  // so the very first HTTP request never hits a cold-start race condition.
  if (!process.env.K_SERVICE && hasPostgresEnv()) {
    await Promise.race([
      pgInitPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 6_000)),
    ]);
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`[Server] Gatan System running on http://0.0.0.0:${port} (${isProd ? 'production' : 'development'})`);
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}. Shutting down gracefully...`);
    const forceTimer = setTimeout(() => {
      console.error('[Server] Forced exit after shutdown timeout.');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();
    try {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await closePostgresPools();
      clearTimeout(forceTimer);
      process.exit(0);
    } catch (shutdownErr) {
      console.error('[Server] Error during graceful shutdown:', shutdownErr);
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught Exception:', err);
});

startServer().catch((err) => {
  console.error('[Server] Fatal startup error:', err);
  process.exit(1);
});
