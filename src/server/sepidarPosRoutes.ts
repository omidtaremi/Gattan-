/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Express Router for Sepidar POS (DbDasht_data) Integration:
 *  - Windows Agent Ingestion & Heartbeat API (`/api/sepidar-agent/*`)
 *  - ERP Isolated Staging Review, Master-Data Reconciliation, Document Transfer,
 *    Monthly Sales Control Report & Audit API (`/api/sepidar/*`)
 */

import type { Express, NextFunction, Request, Response } from 'express';
import {
  canAccessSubTabOrModule,
  canAccessTab,
  isAdminUser,
} from '../shared/rbac.ts';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';
import {
  isPostgresModeActive,
  getPublicBranchesFromPg,
  type PgUserPublic,
} from './pgDb.ts';
import {
  SEPIDAR_DEFAULT_DB_NAME,
  SEPIDAR_MAX_BATCH_SIZE,
  isSepidarDeprecatedMasterEntityType,
  isSepidarEntityType,
  type SepidarAgentSummary,
  type SepidarEntityGroup,
  type SepidarEntityType,
  type SepidarMappedStatusMeaning,
  type SepidarStatusCodeGroup,
} from '../shared/sepidarPos.ts';
import {
  applyBatchMasterLinkDecisions,
  applyMasterDataDecision,
  applySepidarProductTitleSync,
  approveSepidarProductPrices,
  batchCreateSepidarProductsToErp,
  authenticateSepidarAgent,
  commitSepidarDocumentTransfer,
  confirmAgentBranchFromSetup,
  createSepidarAgent,
  deleteSepidarAgent,
  getSepidarAccountReview,
  getSepidarAutoSyncConfig,
  getSepidarCustomerStatement,
  getSepidarDailyDashboard,
  getSepidarMonthlyReconciliation,
  getSepidarOverview,
  getSepidarProductPricingWorkspace,
  ingestSepidarStagingBatch,
  listErpLinkCandidates,
  listSepidarCustomers,
  listSepidarErrors,
  listSepidarOperationHistory,
  listSepidarPriceHistory,
  listSepidarStagingRecords,
  listSepidarStatusMappings,
  listSepidarSyncRuns,
  listSepidarTransferHistory,
  previewSepidarDocumentTransfer,
  previewSepidarProductTitleSync,
  purgeAndResyncSepidarAgentData,
  recomputeMatchesForBranch,
  recordSepidarAgentHeartbeat,
  rejectSepidarStagingRecord,
  remapSepidarMergedProductLinks,
  resolveSepidarError,
  rotateSepidarAgentKey,
  runSepidarAutoSyncForBranch,
  saveSepidarAutoSyncConfig,
  saveSepidarCashBoxSetting,
  saveSepidarDailyCashEntry,
  saveSepidarDailyReconciliation,
  saveSepidarMonthlyControlFigures,
  setSepidarDailyReconciliationLock,
  updateSepidarAgentAdmin,
  upsertSepidarStatusMapping,
  writeSepidarAuditLog,
  writeSepidarErrorLog,
} from './sepidarPosRepo.ts';
import {
  buildSepidarAgentPackageZip,
  getSepidarAgentReleaseBundle,
  getSepidarAgentReleaseManifest,
} from './sepidarAgentRelease.ts';
import {
  getSepidarAutoSyncJobStatus,
  startSepidarAutoSyncJob,
} from './sepidarAutoSyncEngine.ts';
import {
  executeSepidarPeriodPurge,
  previewSepidarPeriodPurge,
} from './sepidarPeriodPurge.ts';

interface AuthenticatedRequest extends Request {
  authUser?: PgUserPublic;
  authToken?: string;
  branchId?: string;
}

interface AgentAuthenticatedRequest extends Request {
  sepidarAgent?: SepidarAgentSummary;
}

export interface MountSepidarPosRoutesDeps {
  requireAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void;
  requireAdmin: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  requireBranchAccess: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void;
  extractBranchId: (req: Request) => string;
}

const VALID_STATUS_GROUPS = new Set<SepidarStatusCodeGroup>([
  'sale_state',
  'sale_type',
  'purchase_state',
  'purchase_type',
  'receipt_state',
  'receipt_type',
  'payment_state',
  'payment_type',
  'offsetting_state',
  'voucher_type',
]);

const VALID_STATUS_MEANINGS = new Set<SepidarMappedStatusMeaning>([
  'unmapped',
  'confirmed',
  'draft',
  'cancelled',
  'returned',
  'ignored',
]);

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return String(req.socket?.remoteAddress || req.ip || '').slice(0, 64);
}

function isLocalhostRequest(req: Request): boolean {
  const host = String(req.hostname || req.headers.host || '').toLowerCase();
  const ip = String(req.socket?.remoteAddress || req.ip || '');
  return (
    host === 'localhost' ||
    host.startsWith('localhost:') ||
    host === '127.0.0.1' ||
    host.startsWith('127.0.0.1:') ||
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip === '::ffff:127.0.0.1'
  );
}

function requirePostgresForSepidar(_req: Request, res: Response, next: NextFunction): void {
  if (!isPostgresModeActive()) {
    res.status(503).json({
      ok: false,
      postgresRequired: true,
      error:
        'ماژول یکپارچه‌سازی صندوق سپیدار نیازمند اتصال فعال به دیتابیس PostgreSQL سرور است (در حالت پیش‌نمایش محلی ذخیره staging انجام نمی‌شود).',
    });
    return;
  }
  next();
}

/**
 * Enforces HTTPS for Windows agent communication in production.
 * Allows plain HTTP ONLY on localhost when SEPIDAR_ALLOW_HTTP_DEV="true" (or non-production local dev).
 */
function requireSepidarHttps(req: Request, res: Response, next: NextFunction): void {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const isHttps = req.secure || forwardedProto === 'https';
  if (isHttps) {
    next();
    return;
  }
  const allowDevHttp =
    process.env.SEPIDAR_ALLOW_HTTP_DEV === 'true' ||
    process.env.NODE_ENV !== 'production';
  if (allowDevHttp && isLocalhostRequest(req)) {
    next();
    return;
  }
  res.status(426).json({
    ok: false,
    error: 'ارتباط عامل صندوق سپیدار در محیط عملیاتی فقط از طریق HTTPS مجاز است.',
  });
}

// Sliding-window rate limiter per agentId / IP
const agentRateBuckets = new Map<string, number[]>();

function sepidarAgentRateLimit(req: Request, res: Response, next: NextFunction): void {
  const maxPerMin = Math.max(
    60,
    Math.min(2000, Number(process.env.SEPIDAR_AGENT_RATE_LIMIT_PER_MIN || 600))
  );
  const agentIdHeader = String(req.headers['x-sepidar-agent-id'] || '').trim();
  const key = agentIdHeader ? `agt:${agentIdHeader}` : `ip:${getClientIp(req)}`;
  const now = Date.now();
  const windowStart = now - 60_000;
  const timestamps = (agentRateBuckets.get(key) || []).filter((t) => t > windowStart);
  if (timestamps.length >= maxPerMin) {
    res.setHeader('Retry-After', '15');
    res.status(429).json({
      ok: false,
      error: 'تعداد درخواست‌های عامل بیش از حد مجاز در دقیقه است. لطفاً با وقفه مجدداً تلاش کنید.',
    });
    return;
  }
  timestamps.push(now);
  agentRateBuckets.set(key, timestamps);
  if (agentRateBuckets.size > 500) {
    for (const [k, list] of agentRateBuckets.entries()) {
      if (list.length === 0 || list[list.length - 1] <= windowStart) {
        agentRateBuckets.delete(k);
      }
    }
  }
  next();
}

function extractAgentCredentials(req: Request): { agentId: string; apiKey: string } {
  const agentId = String(req.headers['x-sepidar-agent-id'] || '').trim();
  let apiKey = String(req.headers['x-sepidar-agent-key'] || '').trim();
  if (!apiKey) {
    const auth = String(req.headers.authorization || '').trim();
    if (auth.toLowerCase().startsWith('bearer ')) {
      apiKey = auth.slice(7).trim();
    }
  }
  return { agentId, apiKey };
}

async function requireSepidarAgentAuth(
  req: AgentAuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { agentId, apiKey } = extractAgentCredentials(req);
    const result = await authenticateSepidarAgent(agentId, apiKey);
    if (!result.ok || !result.agent) {
      res.status(401).json({ ok: false, error: result.error || 'احراز هویت عامل نامعتبر است.' });
      return;
    }
    req.sepidarAgent = result.agent;
    next();
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'خطا در احراز هویت عامل سپیدار' });
  }
}

function requireSepidarUiPermission(subTabId?: string) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ ok: false, error: 'نیاز به ورود به سامانه دارید.' });
      return;
    }
    const allowed = subTabId
      ? canAccessSubTabOrModule(user, 'sepidar_pos', subTabId)
      : canAccessTab(user, 'sepidar_pos');
    if (!allowed) {
      res.status(403).json({
        ok: false,
        error: 'شما مجوز دسترسی به این بخش از مدیریت سرویس صندوق سپیدار را ندارید.',
      });
      return;
    }
    next();
  };
}

export function mountSepidarPosRoutes(app: Express, deps: MountSepidarPosRoutesDeps): void {
  const { requireAuth, requireAdmin, requireBranchAccess, extractBranchId } = deps;

  /* ==========================================================================
   * A. WINDOWS AGENT ENDPOINTS (`/api/sepidar-agent/*`)
   * ========================================================================== */

  // 1) Fetch active ERP branches for initial Windows setup wizard
  app.get(
    '/api/sepidar-agent/branches',
    requirePostgresForSepidar,
    requireSepidarHttps,
    sepidarAgentRateLimit,
    requireSepidarAgentAuth,
    async (req: AgentAuthenticatedRequest, res: Response) => {
      try {
        const branches = await getPublicBranchesFromPg();
        const activeBranches = branches
          .filter((b) => b.isActive !== false)
          .map((b) => ({
            id: b.id,
            code: b.slug,
            name: b.name,
            isDefault: Boolean(b.isDefault),
          }));
        res.json({
          ok: true,
          agent: {
            agentId: req.sepidarAgent!.agentId,
            agentName: req.sepidarAgent!.agentName,
            branchId: req.sepidarAgent!.branchId,
            branchConfirmed: req.sepidarAgent!.branchConfirmed,
            sourceDbName: req.sepidarAgent!.sourceDbName,
            status: req.sepidarAgent!.status,
          },
          branches: activeBranches,
        });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت فهرست شعب ERP' });
      }
    }
  );

  // 2) Confirm & lock initial ERP Branch ID + optional Stock/Cash mappings from setup wizard
  app.post(
    '/api/sepidar-agent/register-branch',
    requirePostgresForSepidar,
    requireSepidarHttps,
    sepidarAgentRateLimit,
    requireSepidarAgentAuth,
    async (req: AgentAuthenticatedRequest, res: Response) => {
      try {
        const body = req.body || {};
        const branchId = String(body.branchId || '').trim();
        if (!branchId) {
          res.status(400).json({ ok: false, error: 'شناسه شعبه (branchId) الزامی است.' });
          return;
        }
        const sourceDbName = String(body.sourceDbName || SEPIDAR_DEFAULT_DB_NAME).trim();
        const mappedStocks = Array.isArray(body.mappedStocks)
          ? body.mappedStocks.slice(0, 100).map((s: any) => ({
              stockId: String(s?.stockId ?? '').trim(),
              code: s?.code ? String(s.code).trim().slice(0, 60) : undefined,
              title: String(s?.title ?? '').trim().slice(0, 120),
            })).filter((s: any) => s.stockId)
          : undefined;
        const mappedCashes = Array.isArray(body.mappedCashes)
          ? body.mappedCashes.slice(0, 100).map((c: any) => ({
              cashId: String(c?.cashId ?? '').trim(),
              title: String(c?.title ?? '').trim().slice(0, 120),
            })).filter((c: any) => c.cashId)
          : undefined;

        const updated = await confirmAgentBranchFromSetup({
          agentId: req.sepidarAgent!.agentId,
          branchId,
          sourceDbName,
          syncStartDate:
            body.syncStartDate !== undefined
              ? body.syncStartDate === null
                ? null
                : String(body.syncStartDate)
              : undefined,
          mappedStocks,
          mappedCashes,
          hostname: typeof body.hostname === 'string' ? body.hostname : undefined,
          agentVersion: typeof body.agentVersion === 'string' ? body.agentVersion : undefined,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, agent: updated });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت و تایید شعبه عامل' });
      }
    }
  );

  // 3) Agent heartbeat & command/checkpoint pull
  app.post(
    '/api/sepidar-agent/heartbeat',
    requirePostgresForSepidar,
    requireSepidarHttps,
    sepidarAgentRateLimit,
    requireSepidarAgentAuth,
    async (req: AgentAuthenticatedRequest, res: Response) => {
      try {
        const body = req.body || {};
        const sqlServerStatus =
          body.sqlServerStatus === 'connected' || body.sqlServerStatus === 'error'
            ? body.sqlServerStatus
            : 'unknown';
        const backfillStatusUpdate =
          body.backfillStatusUpdate &&
          ['running', 'completed', 'failed'].includes(String(body.backfillStatusUpdate.status))
            ? {
                status: body.backfillStatusUpdate.status as 'running' | 'completed' | 'failed',
                message:
                  typeof body.backfillStatusUpdate.message === 'string'
                    ? body.backfillStatusUpdate.message.slice(0, 400)
                    : undefined,
              }
            : undefined;

        const updateStatusReport =
          body.updateStatusReport &&
          ['idle', 'downloading', 'restarting', 'updated', 'rolled_back', 'failed'].includes(
            String(body.updateStatusReport.status)
          )
            ? {
                status: body.updateStatusReport.status as
                  | 'idle'
                  | 'downloading'
                  | 'restarting'
                  | 'updated'
                  | 'rolled_back'
                  | 'failed',
                message:
                  typeof body.updateStatusReport.message === 'string'
                    ? body.updateStatusReport.message.slice(0, 400)
                    : undefined,
              }
            : undefined;

        const config = await recordSepidarAgentHeartbeat({
          agent: req.sepidarAgent!,
          sqlServerStatus,
          sqlServerMessage: typeof body.sqlServerMessage === 'string' ? body.sqlServerMessage : undefined,
          hostname: typeof body.hostname === 'string' ? body.hostname : undefined,
          agentVersion: typeof body.agentVersion === 'string' ? body.agentVersion : undefined,
          agentBuildHash: typeof body.agentBuildHash === 'string' ? body.agentBuildHash : undefined,
          clearForceSync: Boolean(body.clearForceSync),
          clearForceUpdate: Boolean(body.clearForceUpdate),
          backfillStatusUpdate,
          updateStatusReport,
        });
        res.json({ ok: true, config });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در ثبت ضربان عامل سپیدار' });
      }
    }
  );

  // 3b) Agent release manifest (lightweight SHA-256 metadata for auto-update check)
  app.get(
    '/api/sepidar-agent/release/manifest',
    requirePostgresForSepidar,
    requireSepidarHttps,
    sepidarAgentRateLimit,
    requireSepidarAgentAuth,
    async (_req: AgentAuthenticatedRequest, res: Response) => {
      try {
        const release = getSepidarAgentReleaseManifest();
        if (!release) {
          res.status(404).json({ ok: false, error: 'بسته به‌روزرسانی عامل سپیدار روی سرور یافت نشد.' });
          return;
        }
        res.json({ ok: true, release });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در خواندن نسخه عامل سپیدار' });
      }
    }
  );

  // 3c) Agent release bundle (allowlisted source files + SHA-256 hashes over authenticated HTTPS)
  app.get(
    '/api/sepidar-agent/release/bundle',
    requirePostgresForSepidar,
    requireSepidarHttps,
    sepidarAgentRateLimit,
    requireSepidarAgentAuth,
    async (_req: AgentAuthenticatedRequest, res: Response) => {
      try {
        const release = getSepidarAgentReleaseBundle();
        if (!release) {
          res.status(404).json({ ok: false, error: 'بسته به‌روزرسانی عامل سپیدار روی سرور یافت نشد.' });
          return;
        }
        res.json({ ok: true, release });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در تهیه بسته به‌روزرسانی عامل سپیدار' });
      }
    }
  );

  // 4) Agent staging batch ingestion (NEVER trusts arbitrary branchId from body!)
  app.post(
    '/api/sepidar-agent/ingest',
    requirePostgresForSepidar,
    requireSepidarHttps,
    sepidarAgentRateLimit,
    requireSepidarAgentAuth,
    async (req: AgentAuthenticatedRequest, res: Response) => {
      const agent = req.sepidarAgent!;
      try {
        const body = req.body || {};
        // Strict server-side Branch ID validation — reject spoofing attempts!
        if (body.branchId !== undefined && String(body.branchId).trim() !== '' && String(body.branchId).trim() !== agent.branchId) {
          await writeSepidarErrorLog({
            branchId: agent.branchId,
            agentId: agent.agentId,
            entityType: typeof body.entityType === 'string' ? body.entityType : null,
            severity: 'error',
            errorCode: 'BRANCH_MISMATCH_REJECTED',
            errorMessage: `تلاش برای ارسال داده با شناسه شعبه مغایر (${String(body.branchId).slice(0, 64)}) رد شد. شعبه مجاز عامل: ${agent.branchId}`,
          });
          res.status(403).json({
            ok: false,
            error: 'شناسه شعبه ارسالی با شعبه تاییدشده برای این عامل همخوانی ندارد.',
          });
          return;
        }

        const batchId = String(body.batchId || '').trim();
        if (!batchId || batchId.length > 120) {
          res.status(400).json({ ok: false, error: 'شناسه یکتای بسته (batchId) معتبر نیست.' });
          return;
        }

        const entityType = String(body.entityType || '').trim();
        if (isSepidarDeprecatedMasterEntityType(entityType)) {
          const receivedCount = Array.isArray(body.records) ? body.records.length : 0;
          res.json({
            ok: true,
            idempotentReplay: false,
            runId: 'deprecated_skipped',
            receivedCount,
            insertedCount: 0,
            updatedCount: 0,
            duplicateCount: receivedCount,
            conflictCount: 0,
            errorCount: 0,
            errors: [],
          });
          return;
        }
        if (!isSepidarEntityType(entityType)) {
          res.status(400).json({ ok: false, error: `نوع موجودیت سپیدار نامعتبر است: ${entityType}` });
          return;
        }

        const maxBatch = Math.min(
          SEPIDAR_MAX_BATCH_SIZE,
          Math.max(50, Number(process.env.SEPIDAR_MAX_BATCH_SIZE || SEPIDAR_MAX_BATCH_SIZE))
        );
        if (!Array.isArray(body.records) || body.records.length === 0) {
          res.status(400).json({ ok: false, error: 'آرایه رکوردها خالی یا نامعتبر است.' });
          return;
        }
        if (body.records.length > maxBatch) {
          res.status(400).json({ ok: false, error: `تعداد رکوردهای هر بسته نباید از ${maxBatch} بیشتر باشد.` });
          return;
        }

        const mode =
          body.mode === 'backfill' || body.mode === 'manual' ? body.mode : 'incremental';

        const result = await ingestSepidarStagingBatch({
          agent,
          batchId,
          entityType,
          mode,
          records: body.records,
          checkpoint:
            body.checkpoint && typeof body.checkpoint === 'object'
              ? {
                  lastModDate: body.checkpoint.lastModDate ? String(body.checkpoint.lastModDate) : null,
                  lastSourceId: body.checkpoint.lastSourceId ? String(body.checkpoint.lastSourceId) : null,
                  lastDocDate: body.checkpoint.lastDocDate ? String(body.checkpoint.lastDocDate) : null,
                }
              : undefined,
          sourceDbName: typeof body.sourceDbName === 'string' ? body.sourceDbName : undefined,
        });

        res.json(result);
      } catch (err: any) {
        const msg = err?.message || 'خطا در دریافت بسته staging سپیدار';
        const status =
          msg.includes('توقف موقت') || msg.includes('هنوز انتخاب و تایید نشده')
            ? 403
            : msg.includes('هم‌زمان')
            ? 409
            : 400;
        res.status(status).json({ ok: false, error: msg });
      }
    }
  );

  /* ==========================================================================
   * B. ERP UI ENDPOINTS (`/api/sepidar/*`)
   * ========================================================================== */

  // 1) Overview dashboard: agents, checkpoints, counts, recent runs, unresolved errors
  app.get(
    '/api/sepidar/overview',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission(),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const data = await getSepidarOverview(branchId);
        res.json({ ok: true, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت نمای کلی سرویس صندوق سپیدار' });
      }
    }
  );

  // 1b) Download ready-to-install Windows agent ZIP package (strict static allowlist, authenticated UI users)
  app.get(
    '/api/sepidar/agent-package/download',
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('connection'),
    async (_req: AuthenticatedRequest, res: Response) => {
      try {
        const pkg = buildSepidarAgentPackageZip();
        if (!pkg) {
          res.status(404).json({ ok: false, error: 'فایل‌های بسته سرویس ویندوزی سپیدار روی سرور یافت نشد.' });
          return;
        }
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${pkg.filename}"`);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Sepidar-Agent-Version', pkg.version);
        res.setHeader('X-Sepidar-Agent-Build', pkg.buildHash);
        res.send(pkg.buffer);
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در تهیه فایل ZIP سرویس ویندوزی سپیدار' });
      }
    }
  );

  // 2) Create new Windows agent registration (Admin only; returns plain API key ONCE)
  app.post(
    '/api/sepidar/agents',
    requirePostgresForSepidar,
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = req.body || {};
        const branchId = String(body.branchId || req.branchId || DEFAULT_BRANCH_ID).trim();
        const result = await createSepidarAgent({
          agentName: String(body.agentName || '').trim(),
          branchId,
          branchConfirmed: Boolean(body.branchConfirmed),
          sourceDbName: typeof body.sourceDbName === 'string' ? body.sourceDbName : SEPIDAR_DEFAULT_DB_NAME,
          syncIntervalSec: body.syncIntervalSec ? Number(body.syncIntervalSec) : 120,
          syncStartDate:
            body.syncStartDate !== undefined && body.syncStartDate !== null
              ? String(body.syncStartDate)
              : null,
          syncEndDate:
            body.syncEndDate !== undefined && body.syncEndDate !== null
              ? String(body.syncEndDate)
              : null,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ایجاد عامل ویندوزی جدید' });
      }
    }
  );

  // 3) Rotate Windows agent API key (Admin only; returns new plain API key ONCE)
  app.post(
    '/api/sepidar/agents/:agentId/rotate-key',
    requirePostgresForSepidar,
    requireAuth,
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await rotateSepidarAgentKey({
          agentId: String(req.params.agentId || '').trim(),
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در چرخش کلید عامل' });
      }
    }
  );

  // 4) Update agent settings (pause/resume, interval, manual sync, backfill, stock/cash mapping, admin branch change)
  app.patch(
    '/api/sepidar/agents/:agentId',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('connection'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = req.body || {};
        const user = req.authUser!;
        const admin = isAdminUser(user);
        const status =
          body.status === 'active' || body.status === 'paused' || body.status === 'revoked'
            ? body.status
            : undefined;
        if (status === 'revoked' && !admin) {
          res.status(403).json({ ok: false, error: 'لغو دائم عامل فقط برای مدیر ارشد مجاز است.' });
          return;
        }
        if (
          (typeof body.autoUpdateEnabled === 'boolean' || Boolean(body.requestSelfUpdate)) &&
          !admin
        ) {
          res.status(403).json({
            ok: false,
            error: 'تنظیم آپدیت خودکار یا صدور فرمان به‌روزرسانی سرویس صندوق فقط برای مدیر ارشد مجاز است.',
          });
          return;
        }
        const updated = await updateSepidarAgentAdmin({
          agentId: String(req.params.agentId || '').trim(),
          actor: user,
          isAdmin: admin,
          agentName: typeof body.agentName === 'string' ? body.agentName : undefined,
          status,
          branchId: typeof body.branchId === 'string' && body.branchId.trim() ? body.branchId.trim() : undefined,
          confirmBranchChange: Boolean(body.confirmBranchChange),
          syncIntervalSec: body.syncIntervalSec !== undefined ? Number(body.syncIntervalSec) : undefined,
          syncStartDate:
            body.syncStartDate !== undefined
              ? body.syncStartDate === null
                ? null
                : String(body.syncStartDate)
              : undefined,
          syncEndDate:
            body.syncEndDate !== undefined
              ? body.syncEndDate === null
                ? null
                : String(body.syncEndDate)
              : undefined,
          resetDocumentCheckpoints: Boolean(body.resetDocumentCheckpoints),
          resetPartyCheckpoint: Boolean(body.resetPartyCheckpoint),
          resetAllCheckpoints: Boolean(body.resetAllCheckpoints),
          resetEntityTypes: Array.isArray(body.resetEntityTypes)
            ? body.resetEntityTypes.filter((t: unknown): t is SepidarEntityType =>
                typeof t === 'string' && isSepidarEntityType(t)
              )
            : undefined,
          mappedStocks: Array.isArray(body.mappedStocks) ? body.mappedStocks : undefined,
          mappedCashes: Array.isArray(body.mappedCashes) ? body.mappedCashes : undefined,
          requestManualSync: Boolean(body.requestManualSync),
          autoUpdateEnabled:
            typeof body.autoUpdateEnabled === 'boolean' ? body.autoUpdateEnabled : undefined,
          requestSelfUpdate: Boolean(body.requestSelfUpdate),
          backfillRequest: body.backfillRequest === null ? null : body.backfillRequest || undefined,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, agent: updated });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در به‌روزرسانی تنظیمات عامل' });
      }
    }
  );

  // 4b) Delete Windows agent (Admin only; preserves staging & sales history)
  app.delete(
    '/api/sepidar/agents/:agentId',
    requirePostgresForSepidar,
    requireAuth,
    requireAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await deleteSepidarAgent({
          agentId: String(req.params.agentId || '').trim(),
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف عامل ویندوزی سپیدار' });
      }
    }
  );

  // 4c) Purge Sepidar staging data for current branch & trigger fresh re-sync from configured period start (Admin only)
  app.post(
    '/api/sepidar/agents/:agentId/purge-and-resync',
    requirePostgresForSepidar,
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    requireSepidarUiPermission('connection'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = req.body || {};
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const result = await purgeAndResyncSepidarAgentData({
          agentId: String(req.params.agentId || '').trim(),
          expectedBranchId: branchId,
          includeMasterData: Boolean(body.includeMasterData),
          includeImportedDocuments: Boolean(body.includeImportedDocuments),
          confirmPurge: body.confirmPurge === true,
          confirmImportedDocuments: body.confirmImportedDocuments === true,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({
          ok: false,
          error: err?.message || 'خطا در پاکسازی و ثبت درخواست دریافت مجدد اطلاعات صندوق سپیدار',
        });
      }
    }
  );

  // 5) List staging records (filtered by group/entity/status/search/month)
  app.get(
    '/api/sepidar/staging',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission(),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const entityGroupRaw = String(req.query.entityGroup || '').trim();
        const entityGroup: SepidarEntityGroup | undefined =
          entityGroupRaw === 'master' || entityGroupRaw === 'document' ? entityGroupRaw : undefined;
        const entityTypeRaw = String(req.query.entityType || '').trim();
        const entityType: SepidarEntityType | undefined = isSepidarEntityType(entityTypeRaw)
          ? entityTypeRaw
          : undefined;
        const entityTypesRaw = String(req.query.entityTypes || '').trim();
        const entityTypes: SepidarEntityType[] | undefined = entityTypesRaw
          ? entityTypesRaw
              .split(',')
              .map((s) => s.trim())
              .filter((s): s is SepidarEntityType => isSepidarEntityType(s))
          : undefined;
        const sourceIdsRaw = String(req.query.sourceIds || '').trim();
        const sourceIds: string[] | undefined = sourceIdsRaw
          ? sourceIdsRaw
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, 500)
          : undefined;
        const matchStatus = String(req.query.matchStatus || '').trim() || undefined;
        const titleMismatchRaw = String(req.query.titleMismatch || '').trim();
        const titleMismatch: 'mismatch' | 'matched' | undefined =
          titleMismatchRaw === 'mismatch' || titleMismatchRaw === 'matched'
            ? titleMismatchRaw
            : undefined;
        const search = String(req.query.search || '').trim() || undefined;
        const month = String(req.query.month || '').trim() || undefined;
        const jalaliDate = String(req.query.jalaliDate || '').trim() || undefined;
        const dateFrom = String(req.query.dateFrom || '').trim() || undefined;
        const dateTo = String(req.query.dateTo || '').trim() || undefined;
        const limit = req.query.limit ? Number(req.query.limit) : 100;
        const offset = req.query.offset ? Number(req.query.offset) : 0;

        const data = await listSepidarStagingRecords({
          branchId,
          entityGroup,
          entityType,
          entityTypes: entityTypes && entityTypes.length > 0 ? entityTypes : undefined,
          sourceIds: sourceIds && sourceIds.length > 0 ? sourceIds : undefined,
          matchStatus,
          titleMismatch,
          search,
          month,
          jalaliDate,
          dateFrom,
          dateTo,
          limit,
          offset,
        });
        res.json({ ok: true, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در بارگذاری صف staging صندوق' });
      }
    }
  );

  // 6) Recompute master matching, document readiness & historical Excel duplicate suggestions
  app.post(
    '/api/sepidar/staging/recompute-matches',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission(),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const result = await recomputeMatchesForBranch(req.authUser!, branchId);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در محاسبه مجدد تطبیق‌ها' });
      }
    }
  );

  // 7) Fetch existing ERP master candidates for manual linking
  app.get(
    '/api/sepidar/erp-candidates',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('master_reconcile'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const candidates = await listErpLinkCandidates(req.authUser!, branchId);
        res.json({ ok: true, candidates });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت فهرست رکوردهای پایه ERP' });
      }
    }
  );

  // 8) Stage 1: Explicit user approval/link/update/reject for master data
  app.post(
    '/api/sepidar/master/decision',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('master_reconcile'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const stagingId = String(body.stagingId || '').trim();
        const action = String(body.action || '').trim();
        if (
          !stagingId ||
          !['approve_create', 'approve_update', 'link_existing', 'reject', 'reset_to_review'].includes(action)
        ) {
          res.status(400).json({ ok: false, error: 'شناسه رکورد یا نوع تصمیم نامعتبر است.' });
          return;
        }
        const rawOverrides =
          body.overrideFields && typeof body.overrideFields === 'object' ? body.overrideFields : undefined;
        const result = await applyMasterDataDecision({
          branchId,
          stagingId,
          action: action as 'approve_create' | 'approve_update' | 'link_existing' | 'reject' | 'reset_to_review',
          erpRecordId: typeof body.erpRecordId === 'string' ? body.erpRecordId.trim() : undefined,
          erpEntityType: typeof body.erpEntityType === 'string' ? body.erpEntityType.trim() : undefined,
          rejectReason: typeof body.rejectReason === 'string' ? body.rejectReason.trim() : undefined,
          overrideFields: rawOverrides
            ? {
                title: typeof rawOverrides.title === 'string' ? rawOverrides.title.trim() : undefined,
                accountingCode:
                  typeof rawOverrides.accountingCode === 'string' ? rawOverrides.accountingCode.trim() : undefined,
                barcode: typeof rawOverrides.barcode === 'string' ? rawOverrides.barcode.trim() : undefined,
                categoryId: typeof rawOverrides.categoryId === 'string' ? rawOverrides.categoryId.trim() : undefined,
                createCategoryName:
                  typeof rawOverrides.createCategoryName === 'string'
                    ? rawOverrides.createCategoryName.trim()
                    : undefined,
                unit:
                  rawOverrides.unit === 'کیلو' || rawOverrides.unit === 'عدد' ? rawOverrides.unit : undefined,
                productSupplyType:
                  rawOverrides.productSupplyType === 'produced' ||
                  rawOverrides.productSupplyType === 'resale' ||
                  rawOverrides.productSupplyType === 'repackaged'
                    ? rawOverrides.productSupplyType
                    : undefined,
              }
            : undefined,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در اعمال تصمیم اطلاعات پایه' });
      }
    }
  );

  // 8a) Batch master data linking (selected rows or all uniquely matched rows)
  app.post(
    '/api/sepidar/master/batch-link',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('master_reconcile'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const mode = body.mode === 'all_matched' ? 'all_matched' : body.mode === 'selected' ? 'selected' : null;
        if (!mode) {
          res.status(400).json({ ok: false, error: 'نوع عملیات تطبیق دسته‌ای نامعتبر است.' });
          return;
        }
        const stagingIds = Array.isArray(body.stagingIds)
          ? body.stagingIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
          : undefined;
        const rawEntityType = typeof body.entityType === 'string' ? body.entityType.trim() : '';
        const entityType = rawEntityType && isSepidarEntityType(rawEntityType) ? rawEntityType : undefined;

        const result = await applyBatchMasterLinkDecisions({
          branchId,
          mode,
          stagingIds,
          entityType,
          dryRun: Boolean(body.dryRun),
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تطبیق دسته‌ای اطلاعات پایه' });
      }
    }
  );

  // 8a-1) Batch create new ERP Final Products from unmatched Sepidar POS items (dryRun preview + commit)
  app.post(
    '/api/sepidar/master/batch-create-products',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('master_reconcile'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const mode =
          body.mode === 'all_unmatched' ? 'all_unmatched' : body.mode === 'selected' ? 'selected' : null;
        if (!mode) {
          res.status(400).json({ ok: false, error: 'نوع عملیات ارسال دسته‌ای محصولات نامعتبر است.' });
          return;
        }
        const stagingIds = Array.isArray(body.stagingIds)
          ? body.stagingIds.map((x: unknown) => String(x || '').trim()).filter(Boolean).slice(0, 1500)
          : undefined;
        const rawPerItem =
          body.perItemOverrides && typeof body.perItemOverrides === 'object' ? body.perItemOverrides : undefined;
        const perItemOverrides: Record<string, any> | undefined = rawPerItem
          ? Object.fromEntries(
              Object.entries(rawPerItem)
                .slice(0, 1500)
                .map(([k, v]: [string, any]) => [
                  String(k),
                  v && typeof v === 'object'
                    ? {
                        title: typeof v.title === 'string' ? v.title.trim() : undefined,
                        accountingCode: typeof v.accountingCode === 'string' ? v.accountingCode.trim() : undefined,
                        barcode: typeof v.barcode === 'string' ? v.barcode.trim() : undefined,
                        categoryId: typeof v.categoryId === 'string' ? v.categoryId.trim() : undefined,
                        createCategoryName:
                          typeof v.createCategoryName === 'string' ? v.createCategoryName.trim() : undefined,
                        unit: v.unit === 'کیلو' || v.unit === 'عدد' ? v.unit : undefined,
                        productSupplyType:
                          v.productSupplyType === 'produced' ||
                          v.productSupplyType === 'resale' ||
                          v.productSupplyType === 'repackaged'
                            ? v.productSupplyType
                            : undefined,
                      }
                    : {},
                ])
            )
          : undefined;

        const result = await batchCreateSepidarProductsToErp({
          branchId,
          mode,
          stagingIds,
          dryRun: Boolean(body.dryRun),
          onlyActive: typeof body.onlyActive === 'boolean' ? body.onlyActive : undefined,
          onlySoldInInvoices: Boolean(body.onlySoldInInvoices),
          defaultCategoryId: typeof body.defaultCategoryId === 'string' ? body.defaultCategoryId.trim() : undefined,
          autoCreateCategories: body.autoCreateCategories !== false,
          defaultUnitFallback: body.defaultUnitFallback === 'کیلو' ? 'کیلو' : 'عدد',
          defaultSupplyType:
            body.defaultSupplyType === 'resale' || body.defaultSupplyType === 'repackaged'
              ? body.defaultSupplyType
              : 'produced',
          perItemOverrides,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ارسال دسته‌ای محصولات به ERP' });
      }
    }
  );

  // 8a-2) Preview & apply ERP Final Product title sync from Sepidar POS (confirmed links only)
  app.post(
    '/api/sepidar/master/sync-titles/preview',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('master_reconcile'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const mode =
          body.mode === 'all_mismatched' ? 'all_mismatched' : body.mode === 'selected' ? 'selected' : null;
        if (!mode) {
          res.status(400).json({ ok: false, error: 'حالت پیش‌نمایش یکسان‌سازی عنوان نامعتبر است.' });
          return;
        }
        const stagingIds = Array.isArray(body.stagingIds)
          ? body.stagingIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
          : undefined;
        const preview = await previewSepidarProductTitleSync({
          branchId,
          mode,
          stagingIds,
          actor: req.authUser!,
        });
        res.json({ ok: true, preview });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تهیه پیش‌نمایش یکسان‌سازی عنوان محصولات' });
      }
    }
  );

  app.post(
    '/api/sepidar/master/sync-titles/apply',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('master_reconcile'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const mode =
          body.mode === 'all_mismatched' ? 'all_mismatched' : body.mode === 'selected' ? 'selected' : null;
        if (!mode) {
          res.status(400).json({ ok: false, error: 'حالت یکسان‌سازی عنوان نامعتبر است.' });
          return;
        }
        const stagingIds = Array.isArray(body.stagingIds)
          ? body.stagingIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
          : undefined;
        const result = await applySepidarProductTitleSync({
          branchId,
          mode,
          stagingIds,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در یکسان‌سازی عنوان محصولات' });
      }
    }
  );

  // 8b) Remap Sepidar staging links after merging duplicate Final Products in Sales module
  app.post(
    '/api/sepidar/products/remap-merged',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        if (!canAccessTab(user, 'sales') && !canAccessTab(user, 'sepidar_pos')) {
          res.status(403).json({
            ok: false,
            error: 'شما مجوز همگام‌سازی اتصال کالاهای ادغام‌شده را ندارید.',
          });
          return;
        }
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const survivorProductId = String(body.survivorProductId || '').trim().slice(0, 120);
        const survivorProductName = String(body.survivorProductName || '').trim().slice(0, 200);
        const survivorAccountId = String(body.survivorAccountId || '').trim().slice(0, 80);
        const survivorBarcode =
          typeof body.survivorBarcode === 'string' ? body.survivorBarcode.trim().slice(0, 80) : '';
        const removedProductIds = Array.isArray(body.removedProductIds)
          ? body.removedProductIds
              .map((x: unknown) => String(x || '').trim().slice(0, 120))
              .filter((id: string) => id && id !== survivorProductId)
              .slice(0, 50)
          : [];
        if (!survivorProductId || removedProductIds.length === 0) {
          res.status(400).json({
            ok: false,
            error: 'شناسه محصول اصلی و فهرست کالاهای ادغام‌شده الزامی است.',
          });
          return;
        }
        const result = await remapSepidarMergedProductLinks({
          branchId,
          survivorProductId,
          survivorProductName,
          survivorAccountId,
          survivorBarcode,
          removedProductIds,
          actor: user,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({
          ok: false,
          error: err?.message || 'خطا در همگام‌سازی اتصال‌های صندوق سپیدار پس از ادغام کالا',
        });
      }
    }
  );

  // 9) Stage 2a: Preview document transfer batch (count, Rial totals, prerequisites, duplicate hints)
  app.post(
    '/api/sepidar/documents/preview',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('document_transfer'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const stagingIds = Array.isArray(req.body?.stagingIds)
          ? req.body.stagingIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
          : [];
        if (stagingIds.length === 0) {
          res.status(400).json({ ok: false, error: 'حداقل یک سند برای پیش‌نمایش انتخاب کنید.' });
          return;
        }
        const preview = await previewSepidarDocumentTransfer(branchId, stagingIds.slice(0, 500));
        res.json({ ok: true, preview });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تهیه پیش‌نمایش انتقال اسناد' });
      }
    }
  );

  // 10) Stage 2b: Explicit user approval & commit of documents into isolated repository (v1 non-inventory/non-treasury)
  app.post(
    '/api/sepidar/documents/approve-transfer',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('document_transfer'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const stagingIds = Array.isArray(body.stagingIds)
          ? body.stagingIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
          : [];
        if (stagingIds.length === 0) {
          res.status(400).json({ ok: false, error: 'حداقل یک سند برای تایید و انتقال انتخاب کنید.' });
          return;
        }
        const result = await commitSepidarDocumentTransfer({
          branchId,
          stagingIds: stagingIds.slice(0, 500),
          allowDuplicateWarnings: Boolean(body.allowDuplicateWarnings),
          notes: typeof body.notes === 'string' ? body.notes : undefined,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تایید و انتقال اسناد' });
      }
    }
  );

  // 11) Reject any staging record with reason
  app.post(
    '/api/sepidar/staging/:id/reject',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission(),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const record = await rejectSepidarStagingRecord({
          branchId,
          stagingId: String(req.params.id || '').trim(),
          reason: String(req.body?.reason || 'ردشده توسط کاربر').trim(),
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, record });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در رد رکورد' });
      }
    }
  );

  // 12) Raw status/type code mappings (list + upsert — never guessed!)
  app.get(
    '/api/sepidar/status-mappings',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission(),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const mappings = await listSepidarStatusMappings(branchId);
        res.json({ ok: true, mappings });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت جدول نگاشت کدهای وضعیت' });
      }
    }
  );

  app.put(
    '/api/sepidar/status-mappings',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('master_reconcile'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const codeGroup = String(body.codeGroup || '').trim() as SepidarStatusCodeGroup;
        const mappedMeaning = String(body.mappedMeaning || '').trim() as SepidarMappedStatusMeaning;
        const rawCode = String(body.rawCode ?? '').trim();
        if (!VALID_STATUS_GROUPS.has(codeGroup) || !VALID_STATUS_MEANINGS.has(mappedMeaning) || !rawCode) {
          res.status(400).json({ ok: false, error: 'پارامترهای نگاشت کد وضعیت نامعتبر است.' });
          return;
        }
        const mapping = await upsertSepidarStatusMapping({
          branchId,
          codeGroup,
          rawCode,
          mappedMeaning,
          labelFa: typeof body.labelFa === 'string' ? body.labelFa : '',
          isConfirmed: Boolean(body.isConfirmed),
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, mapping });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره نگاشت کد وضعیت' });
      }
    }
  );

  // 13) Monthly Sales Reconciliation Report (purely control, Rials) + control figures
  app.get(
    '/api/sepidar/monthly-reconciliation',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('monthly_report'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const month = typeof req.query.month === 'string' ? req.query.month.trim() : undefined;
        const jalaliDate = typeof req.query.jalaliDate === 'string' ? req.query.jalaliDate.trim() : undefined;
        const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : undefined;
        const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : undefined;
        const report = await getSepidarMonthlyReconciliation(branchId, month, {
          jalaliDate,
          dateFrom,
          dateTo,
        });
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در تهیه گزارش ماهانه تطبیق فروش' });
      }
    }
  );

  app.put(
    '/api/sepidar/monthly-reconciliation/control',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('monthly_report'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const jalaliYearMonth = String(body.jalaliYearMonth || '').trim();
        const report = await saveSepidarMonthlyControlFigures({
          branchId,
          jalaliYearMonth,
          figures: body.figures || {},
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره ارقام کنترلی ماهانه' });
      }
    }
  );

  // 14) Operations, sync runs, errors & discrepancies log
  app.get(
    '/api/sepidar/sync-runs',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('operations_logs'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const limit = req.query.limit ? Number(req.query.limit) : 100;
        const offset = req.query.offset ? Number(req.query.offset) : 0;
        const jalaliDate = typeof req.query.jalaliDate === 'string' ? req.query.jalaliDate.trim() : undefined;
        const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : undefined;
        const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : undefined;
        const data = await listSepidarSyncRuns(branchId, {
          limit,
          offset,
          dateFilter: { jalaliDate, dateFrom, dateTo },
        });
        res.json({ ok: true, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت لیست بسته‌های همگام‌سازی' });
      }
    }
  );

  app.get(
    '/api/sepidar/errors',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('operations_logs'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const limit = req.query.limit ? Number(req.query.limit) : 100;
        const offset = req.query.offset ? Number(req.query.offset) : 0;
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
        const jalaliDate = typeof req.query.jalaliDate === 'string' ? req.query.jalaliDate.trim() : undefined;
        const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : undefined;
        const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : undefined;
        const data = await listSepidarErrors(branchId, {
          limit,
          offset,
          search,
          dateFilter: { jalaliDate, dateFrom, dateTo },
        });
        res.json({ ok: true, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت گزارش خطاها' });
      }
    }
  );

  app.post(
    '/api/sepidar/errors/:id/resolve',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('operations_logs'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const errorId = Number(req.params.id);
        if (!Number.isFinite(errorId) || errorId <= 0) {
          res.status(400).json({ ok: false, error: 'شناسه خطا نامعتبر است.' });
          return;
        }
        await resolveSepidarError(branchId, errorId, req.authUser!, getClientIp(req));
        res.json({ ok: true });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در بستن هشدار' });
      }
    }
  );

  // 15) Transfer history, imported documents archive & audit log
  app.get(
    '/api/sepidar/transfer-history',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('transfer_history'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const jalaliDate = typeof req.query.jalaliDate === 'string' ? req.query.jalaliDate.trim() : undefined;
        const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : undefined;
        const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : undefined;
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
        const historyLimit = req.query.historyLimit ? Number(req.query.historyLimit) : 100;
        const historyOffset = req.query.historyOffset ? Number(req.query.historyOffset) : 0;
        const docsLimit = req.query.docsLimit ? Number(req.query.docsLimit) : 100;
        const docsOffset = req.query.docsOffset ? Number(req.query.docsOffset) : 0;
        const auditLimit = req.query.auditLimit ? Number(req.query.auditLimit) : 100;
        const auditOffset = req.query.auditOffset ? Number(req.query.auditOffset) : 0;

        const data = await listSepidarTransferHistory(
          branchId,
          { jalaliDate, dateFrom, dateTo },
          {
            historyLimit,
            historyOffset,
            docsLimit,
            docsOffset,
            auditLimit,
            auditOffset,
            search,
          }
        );
        res.json({ ok: true, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت سابقه انتقال‌ها و ممیزی' });
      }
    }
  );

  // 15b) Operations history (Sepidar audit & sync events, matching Saman logs tab)
  app.get(
    '/api/sepidar/operation-history',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission(),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const jalaliDate = typeof req.query.jalaliDate === 'string' ? req.query.jalaliDate.trim() : undefined;
        const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : undefined;
        const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : undefined;
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : undefined;
        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const offset = req.query.offset ? Number(req.query.offset) : 0;
        const data = await listSepidarOperationHistory(branchId, {
          dateFilter: { jalaliDate, dateFrom, dateTo },
          search,
          limit,
          offset,
        });
        res.json({ ok: true, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت تاریخچه عملیات سپیدار' });
      }
    }
  );

  // 16) Phase 1: Daily Sales & Cash Dashboard (strictly staging-only, Rials, read-only on operational ERP)
  app.get(
    '/api/sepidar/daily-dashboard',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('daily_dashboard'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const date = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
        const cashId = typeof req.query.cashId === 'string' ? req.query.cashId.trim() : undefined;
        const report = await getSepidarDailyDashboard({ branchId, date, cashId });
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در تهیه داشبورد روزانه فروش و صندوق' });
      }
    }
  );

  app.put(
    '/api/sepidar/daily-dashboard/cash-settings',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('daily_dashboard'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const setting = await saveSepidarCashBoxSetting({
          branchId,
          cashSourceId: String(body.cashSourceId || '').trim(),
          cashTitle: body.cashTitle !== undefined ? String(body.cashTitle) : undefined,
          openingBalanceRial: Number(body.openingBalanceRial || 0),
          openingBalanceDate: String(body.openingBalanceDate || '').trim(),
          notes: body.notes !== undefined ? String(body.notes) : undefined,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, setting });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره موجودی اول دوره صندوق' });
      }
    }
  );

  app.put(
    '/api/sepidar/daily-dashboard/cash-entry',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('daily_dashboard'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const rawActual = body.actualCountRial;
        const actualCountRial =
          rawActual === null || rawActual === undefined || rawActual === '' ? null : Number(rawActual);
        if (actualCountRial !== null && !Number.isFinite(actualCountRial)) {
          res.status(400).json({ ok: false, error: 'مبلغ شمارش واقعی نامعتبر است.' });
          return;
        }
        const handedOverRial = Number(body.handedOverRial || 0);
        if (!Number.isFinite(handedOverRial) || handedOverRial < 0) {
          res.status(400).json({ ok: false, error: 'مبلغ تحویل‌شده نامعتبر است.' });
          return;
        }
        await saveSepidarDailyCashEntry({
          branchId,
          cashSourceId: String(body.cashSourceId || '').trim(),
          entryDate: String(body.entryDate || '').trim(),
          handedOverRial,
          actualCountRial,
          notes: body.notes !== undefined ? String(body.notes) : undefined,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        const cashId = typeof body.filterCashId === 'string' ? body.filterCashId.trim() : undefined;
        const report = await getSepidarDailyDashboard({
          branchId,
          date: String(body.entryDate || '').trim() || undefined,
          cashId,
        });
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت شمارش و تحویل روزانه صندوق' });
      }
    }
  );

  app.put(
    '/api/sepidar/daily-dashboard/reconciliation',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const user = req.authUser;
      if (
        !user ||
        !(
          isAdminUser(user) ||
          canAccessSubTabOrModule(user, 'sepidar_pos', 'daily_reconcile') ||
          canAccessSubTabOrModule(user, 'sepidar_pos', 'daily_dashboard')
        )
      ) {
        res.status(403).json({ ok: false, error: 'دسترسی ثبت مغایرت‌گیری روزانه صندوق سپیدار برای شما فعال نیست.' });
        return;
      }
      next();
    },
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const rawBank = body.bankTransferActualRial;
        const bankTransferActualRial =
          rawBank === null || rawBank === undefined || rawBank === '' ? null : Number(rawBank);
        if (bankTransferActualRial !== null && !Number.isFinite(bankTransferActualRial)) {
          res.status(400).json({ ok: false, error: 'مبلغ واقعی واریز بانکی نامعتبر است.' });
          return;
        }
        const posActuals =
          body.posActuals && typeof body.posActuals === 'object' ? body.posActuals : {};
        const cashEntries = Array.isArray(body.cashEntries) ? body.cashEntries : undefined;
        const report = await saveSepidarDailyReconciliation({
          branchId,
          entryDate: String(body.entryDate || '').trim(),
          posActuals,
          bankTransferActualRial,
          cashEntries,
          notes: body.notes !== undefined ? String(body.notes) : undefined,
          filterCashId: typeof body.filterCashId === 'string' ? body.filterCashId.trim() : undefined,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره مغایرت‌گیری روزانه' });
      }
    }
  );

  app.post(
    '/api/sepidar/daily-dashboard/reconciliation/lock',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const user = req.authUser!;
        const body = req.body || {};
        const locked = Boolean(body.locked);
        if (!locked && !isAdminUser(user)) {
          res.status(403).json({ ok: false, error: 'بازگشایی قفل مغایرت روزانه فقط توسط مدیر سیستم مجاز است.' });
          return;
        }
        if (
          locked &&
          !isAdminUser(user) &&
          !canAccessSubTabOrModule(user, 'sepidar_pos', 'daily_reconcile') &&
          !canAccessSubTabOrModule(user, 'sepidar_pos', 'daily_dashboard')
        ) {
          res.status(403).json({ ok: false, error: 'دسترسی تایید و قفل مغایرت روزانه برای شما فعال نیست.' });
          return;
        }
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const report = await setSepidarDailyReconciliationLock({
          branchId,
          entryDate: String(body.entryDate || '').trim(),
          locked,
          lockNotes: body.lockNotes !== undefined ? String(body.lockNotes) : undefined,
          filterCashId: typeof body.filterCashId === 'string' ? body.filterCashId.trim() : undefined,
          actor: user,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تغییر وضعیت قفل روز' });
      }
    }
  );

  // Customer directory & debit/credit customer statement (صورت‌حساب مشتری سپیدار)
  app.get(
    '/api/sepidar/customers',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('customer_statement'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120) : undefined;
        const customers = await listSepidarCustomers(branchId, search);
        res.json({ ok: true, customers });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت فهرست مشتریان صندوق سپیدار' });
      }
    }
  );

  app.get(
    '/api/sepidar/customer-statement',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('customer_statement'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const partySourceId =
          typeof req.query.partySourceId === 'string' ? req.query.partySourceId.trim().slice(0, 80) : undefined;
        const partyName =
          typeof req.query.partyName === 'string' ? req.query.partyName.trim().slice(0, 200) : undefined;
        const dateFrom =
          typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim().slice(0, 20) : undefined;
        const dateTo =
          typeof req.query.dateTo === 'string' ? req.query.dateTo.trim().slice(0, 20) : undefined;
        const jalaliDate =
          typeof req.query.jalaliDate === 'string' ? req.query.jalaliDate.trim().slice(0, 20) : undefined;
        const includeCancelled =
          req.query.includeCancelled === '1' || req.query.includeCancelled === 'true';

        if (!partySourceId && !partyName) {
          res.status(400).json({ ok: false, error: 'انتخاب مشتری الزامی است.' });
          return;
        }

        const report = await getSepidarCustomerStatement({
          branchId,
          partySourceId,
          partyName,
          dateFrom,
          dateTo,
          jalaliDate,
          includeCancelled,
        });
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تهیه صورت‌حساب مشتری سپیدار' });
      }
    }
  );

  app.get(
    '/api/sepidar/account-review',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('account_review'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const dateFrom =
          typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim().slice(0, 20) : undefined;
        const dateTo =
          typeof req.query.dateTo === 'string' ? req.query.dateTo.trim().slice(0, 20) : undefined;
        const jalaliDate =
          typeof req.query.jalaliDate === 'string' ? req.query.jalaliDate.trim().slice(0, 20) : undefined;

        const report = await getSepidarAccountReview({
          branchId,
          dateFrom,
          dateTo,
          jalaliDate,
        });
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در تهیه گزارش مرور حساب سپیدار' });
      }
    }
  );

  // Product Sale Price Update Workspace (reuses existing master item <-> ERP Final Product links)
  app.get(
    '/api/sepidar/pricing/workspace',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('product_pricing'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const workspace = await getSepidarProductPricingWorkspace(req.authUser!, branchId);
        res.json({ ok: true, workspace });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در بارگذاری کارتابل به‌روزرسانی قیمت محصولات' });
      }
    }
  );

  app.post(
    '/api/sepidar/pricing/approve',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('product_pricing'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const rawItems = Array.isArray(body.items) ? body.items : [];
        const notes = typeof body.notes === 'string' ? body.notes : undefined;
        const result = await approveSepidarProductPrices({
          branchId,
          items: rawItems.map((x: any) => ({
            stagingId: String(x?.stagingId || '').trim(),
            erpProductId: String(x?.erpProductId || '').trim(),
          })),
          notes,
          actor: req.authUser!,
          ipAddress: req.ip,
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تأیید و اعمال قیمت فروش محصولات' });
      }
    }
  );

  app.get(
    '/api/sepidar/pricing/history',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('product_pricing'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 200;
        const history = await listSepidarPriceHistory(branchId, limit);
        res.json({ ok: true, history });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت تاریخچه تغییرات قیمت محصولات' });
      }
    }
  );

  // Automatic Formula-Safe Sepidar -> Operational ERP Synchronization Config & Trigger
  app.get(
    '/api/sepidar/auto-sync/config',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('connection'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const config = await getSepidarAutoSyncConfig(branchId);
        res.json({ ok: true, config });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات همگام‌سازی خودکار سپیدار' });
      }
    }
  );

  app.put(
    '/api/sepidar/auto-sync/config',
    requirePostgresForSepidar,
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    requireSepidarUiPermission('connection'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const patch: Record<string, unknown> = {};
        const boolFields = [
          'enabled',
          'syncProducts',
          'updateExistingProductPrices',
          'updateExistingProductTitles',
          'syncCustomers',
          'onlyActiveOrNonZeroBalanceCustomers',
          'syncTreasuryMasters',
          'syncSaleInvoices',
          'syncReceipts',
          'syncPayments',
          'syncPurchaseInvoices',
          'syncOffsettings',
          'skipMonthsWithExistingNonSepidarSales',
        ];
        for (const f of boolFields) {
          if (typeof body[f] === 'boolean') {
            patch[f] = body[f];
          }
        }
        if (body.autoSyncStartDate === null || body.autoSyncStartDate === '') {
          patch.autoSyncStartDate = null;
        } else if (typeof body.autoSyncStartDate === 'string') {
          patch.autoSyncStartDate = body.autoSyncStartDate.trim().slice(0, 32);
        }

        const config = await saveSepidarAutoSyncConfig({
          branchId,
          patch,
          actor: req.authUser!,
        });
        await writeSepidarAuditLog({
          branchId,
          actorUserId: req.authUser?.id,
          actorUsername: req.authUser?.username || 'admin',
          action: 'update_auto_sync_config',
          entityType: 'auto_sync',
          targetId: branchId,
          details: { ...config },
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, config });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات همگام‌سازی خودکار سپیدار' });
      }
    }
  );

  app.get(
    '/api/sepidar/auto-sync/status',
    requirePostgresForSepidar,
    requireAuth,
    requireBranchAccess,
    requireSepidarUiPermission('connection'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const job = await getSepidarAutoSyncJobStatus(branchId);
        res.json({ ok: true, job });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت وضعیت همگام‌سازی خودکار سپیدار' });
      }
    }
  );

  app.post(
    '/api/sepidar/auto-sync/run',
    requirePostgresForSepidar,
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    requireSepidarUiPermission('connection'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const syncModeExplicit = req.body && req.body.async === false;
        const fullResync = Boolean(req.body && req.body.fullResync === true);

        if (!syncModeExplicit) {
          const clientIp = getClientIp(req);
          const actorUser = req.authUser!;
          const { started, job } = startSepidarAutoSyncJob({
            branchId,
            actor: actorUser,
            ipAddress: clientIp,
            fullResync,
            onComplete: async (result) => {
              await writeSepidarAuditLog({
                branchId,
                actorUserId: actorUser?.id,
                actorUsername: actorUser?.username || 'admin',
                action: fullResync ? 'run_auto_sync_manual_full' : 'run_auto_sync_manual_incremental',
                entityType: 'auto_sync',
                targetId: branchId,
                details: {
                  mode: result.mode,
                  activePeriodId: result.activePeriodId,
                  skippedInactivePartiesCount: result.skippedInactivePartiesCount,
                  skippedExcelOverlapMonths: result.skippedExcelOverlapMonths,
                  touchedCollections: result.touchedCollections,
                  stats: result.stats,
                },
                ipAddress: clientIp,
              });
            },
          });
          res.status(202).json({ ok: true, async: true, started, job });
          return;
        }

        const result = await runSepidarAutoSyncForBranch({
          branchId,
          actor: req.authUser!,
          mode: fullResync ? 'manual_full' : 'manual_incremental',
          ipAddress: getClientIp(req),
        });
        await writeSepidarAuditLog({
          branchId,
          actorUserId: req.authUser?.id,
          actorUsername: req.authUser?.username || 'admin',
          action: 'run_auto_sync_manual',
          entityType: 'auto_sync',
          targetId: branchId,
          details: {
            activePeriodId: result.activePeriodId,
            skippedInactivePartiesCount: result.skippedInactivePartiesCount,
            skippedExcelOverlapMonths: result.skippedExcelOverlapMonths,
            touchedCollections: result.touchedCollections,
            stats: result.stats,
          },
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در اجرای همگام‌سازی خودکار سپیدار' });
      }
    }
  );

  // 19) Global Period-Scoped Purge of Sepidar-Imported ERP Data (Admin only: preview + execute)
  app.post(
    '/api/sepidar/period-purge/preview',
    requirePostgresForSepidar,
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    requireSepidarUiPermission('connection'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const preview = await previewSepidarPeriodPurge({
          branchId,
          options: {
            periodId: String(body.periodId || '').trim(),
            purgeSalesInvoices: body.purgeSalesInvoices !== false,
            purgePurchaseInvoices: body.purgePurchaseInvoices !== false,
            purgeTreasuryReceipts: body.purgeTreasuryReceipts !== false,
            purgeTreasuryPayments: body.purgeTreasuryPayments !== false,
            purgeSettlements: body.purgeSettlements !== false,
            purgeImportedArchive: body.purgeImportedArchive !== false,
            purgeMasterData: Boolean(body.purgeMasterData),
            purgeAccountingDrafts: Boolean(body.purgeAccountingDrafts),
            purgeStagingAndCheckpoints: Boolean(body.purgeStagingAndCheckpoints),
            resetDocSequences: Boolean(body.resetDocSequences),
          },
          actor: req.authUser!,
        });
        res.json({ ok: true, preview });
      } catch (err: any) {
        res.status(400).json({
          ok: false,
          error: err?.message || 'خطا در تهیه پیش‌نمایش پاک‌سازی سراسری اطلاعات سپیدار',
        });
      }
    }
  );

  app.post(
    '/api/sepidar/period-purge/execute',
    requirePostgresForSepidar,
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    requireSepidarUiPermission('connection'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = req.branchId || extractBranchId(req) || DEFAULT_BRANCH_ID;
        const body = req.body || {};
        const result = await executeSepidarPeriodPurge({
          branchId,
          options: {
            periodId: String(body.periodId || '').trim(),
            purgeSalesInvoices: body.purgeSalesInvoices !== false,
            purgePurchaseInvoices: body.purgePurchaseInvoices !== false,
            purgeTreasuryReceipts: body.purgeTreasuryReceipts !== false,
            purgeTreasuryPayments: body.purgeTreasuryPayments !== false,
            purgeSettlements: body.purgeSettlements !== false,
            purgeImportedArchive: body.purgeImportedArchive !== false,
            purgeMasterData: Boolean(body.purgeMasterData),
            purgeAccountingDrafts: Boolean(body.purgeAccountingDrafts),
            purgeStagingAndCheckpoints: Boolean(body.purgeStagingAndCheckpoints),
            resetDocSequences: Boolean(body.resetDocSequences),
          },
          confirmPurge: body.confirmPurge === true,
          confirmPhrase: typeof body.confirmPhrase === 'string' ? body.confirmPhrase : undefined,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true, result });
      } catch (err: any) {
        res.status(400).json({
          ok: false,
          error: err?.message || 'خطا در اجرای پاک‌سازی سراسری اطلاعات سپیدار در دوره',
        });
      }
    }
  );
}



