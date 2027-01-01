/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent Express Routes for Saman Accounting (.sda) Integration:
 *  - Windows Agent API: `/api/saman/agent/*` (Installation ID + API Key, HTTPS-only on remote)
 *  - ERP Management API: `/api/saman/admin/*` (Authenticated ERP users with `saman_accounting` RBAC)
 *  - ERP Shared Read API: `/api/saman/price-history` & `/api/saman/cogs/monthly-prices`
 *
 * Strictly isolated from Sepidar POS (`/api/sepidar*`).
 */

import type { Express, NextFunction, Request, Response } from 'express';
import { canAccessAccountingModule, canAccessTab, canManageSamanDisabledDocs, isAdminUser } from '../shared/rbac.ts';
import type { PgUserPublic } from './pgDb.ts';
import { isProductionEnv } from './envMode.ts';
import {
  SAMAN_REF_CATEGORIES,
  SAMAN_SOURCE_ID,
  type SamanAgentRecord,
  type SamanDateFormatHint,
  type SamanIngestBatchPayload,
  type SamanKolRoleKey,
  type SamanLedgerIngestPayload,
  type SamanRefCategory,
  type SamanUnifiedReportType,
} from '../shared/samanAccounting.ts';
import {
  approveSamanLedgerPrices,
  approveSamanPurchasePrices,
  authenticateSamanAgent,
  buildSamanPriceProposals,
  configureSamanAgentBinding,
  confirmSamanAgentBindingFromWizard,
  createSamanAgent,
  deleteSamanAgent,
  deleteSamanEntityMapping,
  getSamanAccountTreeReport,
  getSamanAccountingDocumentDetail,
  getSamanDashboardSummary,
  getSamanKolRoleMappings,
  getSamanLedgerPriceWorkspace,
  getSamanMonthlyCogsPrices,
  getSamanOverview,
  getSamanPayrollLedgerSummary,
  getSamanRefMappings,
  getSamanTransferReadinessPreview,
  getSamanUnifiedReport,
  ingestSamanBatch,
  ingestSamanLedgerBatch,
  listActiveBranchesWithPeriodsForSamanAgent,
  listSamanAccountingDocuments,
  setSamanAccountingDocumentDisabled,
  listSamanAgents,
  listSamanAuditLogs,
  listSamanCheckpoints,
  listSamanDiscoveredAccounts,
  listSamanKolGroupMappings,
  listSamanPersonelReport,
  listSamanPriceHistory,
  listSamanStagingRecords,
  logSamanAudit,
  previewOrTransferSamanKolToErpCoa,
  queueSamanAgentCommand,
  recordSamanAgentHeartbeat,
  recordSamanAgentSyncError,
  rematchSamanLedgerMappings,
  rematchSamanStagingRecords,
  requestSamanResyncByCategory,
  rotateSamanAgentApiKey,
  saveSamanEntityMapping,
  saveSamanKolGroupMapping,
  saveSamanKolRoleMappings,
  saveSamanRefMappings,
  updateSamanAgentSettings,
  updateSamanStagingStatus,
} from './samanRepo.ts';
import {
  approveAndImportSamanPurchaseDrafts,
  listSamanPurchaseDrafts,
} from './samanPurchaseTransferRepo.ts';
import {
  buildSamanAgentZipPackageWithMeta,
  getSamanAgentReleaseBundle,
  getSamanAgentReleaseManifest,
} from './samanAgentRelease.ts';

interface AuthenticatedRequest extends Request {
  authUser?: PgUserPublic;
  authToken?: string;
  branchId?: string;
}

interface SamanAgentRequest extends Request {
  samanAgent?: SamanAgentRecord;
}

export interface MountSamanRoutesDeps {
  requireAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void;
  requireAdmin: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  requireBranchAccess: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void;
  extractBranchId: (req: Request) => string;
}

const VALID_DATE_HINTS = new Set<SamanDateFormatHint>([
  'auto',
  'jalali_yyyymmdd',
  'gregorian_yyyymmdd',
  'ole_serial',
  'jalali_slash',
]);

function getClientIp(req: Request): string {
  return String(req.ip || req.socket?.remoteAddress || '').slice(0, 64);
}

function isLocalhostRequest(req: Request): boolean {
  const ip = String(req.socket?.remoteAddress || '').trim();
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function isSecureTransport(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  return !isProductionEnv && isLocalhostRequest(req);
}

function extractSamanApiKey(req: Request): string {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  const direct = req.headers['x-saman-api-key'];
  return typeof direct === 'string' ? direct.trim() : '';
}

function requireSamanModuleAccess(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ ok: false, error: 'احراز هویت الزامی است.' });
    return;
  }
  if (!isAdminUser(user) && !canAccessTab(user, 'saman_accounting')) {
    res.status(403).json({ ok: false, error: 'دسترسی به ماژول مدیریت اطلاعات Saman برای این کاربر فعال نیست.' });
    return;
  }
  next();
}

function requireSamanAdminAccess(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ ok: false, error: 'احراز هویت الزامی است.' });
    return;
  }
  if (!isAdminUser(user)) {
    res.status(403).json({ ok: false, error: 'مدیریت نصب و کلیدهای عامل Saman فقط برای مدیر سیستم مجاز است.' });
    return;
  }
  next();
}

function requireSamanPriceOrCogsRead(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ ok: false, error: 'احراز هویت الزامی است.' });
    return;
  }
  if (
    isAdminUser(user) ||
    canAccessTab(user, 'saman_accounting') ||
    canAccessTab(user, 'items') ||
    canAccessTab(user, 'sales') ||
    canAccessTab(user, 'cogs')
  ) {
    next();
    return;
  }
  res.status(403).json({ ok: false, error: 'عدم دسترسی به تاریخچه قیمت خرید Saman.' });
}

async function requireSamanAgentAuth(
  req: SamanAgentRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!isSecureTransport(req)) {
      res.status(400).json({
        ok: false,
        error: 'ارتباط عامل ویندوزی Saman فقط از طریق HTTPS مجاز است.',
      });
      return;
    }

    const installationId = String(req.headers['x-saman-installation-id'] || '').trim();
    const apiKey = extractSamanApiKey(req);
    if (!installationId || !apiKey) {
      res.status(401).json({
        ok: false,
        error: 'هدرهای احراز هویت عامل Saman (X-Saman-Installation-Id و کلید API) ناقص است.',
      });
      return;
    }

    const agent = await authenticateSamanAgent(installationId, apiKey);
    if (!agent) {
      res.status(401).json({
        ok: false,
        error: 'شناسه نصب یا کلید API عامل Saman نامعتبر است.',
      });
      return;
    }

    req.samanAgent = agent;
    next();
  } catch (err: any) {
    res.status(500).json({ ok: false, error: 'خطا در احراز هویت عامل Saman.' });
  }
}

export function mountSamanRoutes(app: Express, deps: MountSamanRoutesDeps): void {
  const { requireAuth, requireAdmin, requireBranchAccess, extractBranchId } = deps;

  // ==================== 1. WINDOWS SAMAN AGENT ENDPOINTS (OUTBOUND HTTPS ONLY) ====================

  app.post('/api/saman/agent/heartbeat', requireSamanAgentAuth, async (req: SamanAgentRequest, res: Response) => {
    try {
      const agent = req.samanAgent!;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const validUpdateStatus =
        typeof body.lastUpdateStatus === 'string' &&
        ['idle', 'downloading', 'restarting', 'updated', 'rolled_back', 'failed'].includes(body.lastUpdateStatus)
          ? (body.lastUpdateStatus as 'idle' | 'downloading' | 'restarting' | 'updated' | 'rolled_back' | 'failed')
          : undefined;
      const updated = await recordSamanAgentHeartbeat({
        installationId: agent.installationId,
        sdaFilePath: typeof body.sdaFilePath === 'string' ? body.sdaFilePath : undefined,
        driverInfo: typeof body.driverInfo === 'string' ? body.driverInfo : undefined,
        agentVersion: typeof body.agentVersion === 'string' ? body.agentVersion : undefined,
        agentBuildHash: typeof body.agentBuildHash === 'string' ? body.agentBuildHash : undefined,
        machineName: typeof body.machineName === 'string' ? body.machineName : undefined,
        lastError: body.lastError !== undefined ? (body.lastError ? String(body.lastError) : null) : undefined,
        lastUpdateStatus: validUpdateStatus,
        lastUpdateMessage:
          body.lastUpdateMessage !== undefined
            ? body.lastUpdateMessage
              ? String(body.lastUpdateMessage)
              : null
            : undefined,
        ackCommand: Boolean(body.ackCommand),
      });

      const serverRelease = getSamanAgentReleaseManifest();
      res.json({
        ok: true,
        source: SAMAN_SOURCE_ID,
        serverRelease,
        agent: {
          installationId: updated.installationId,
          label: updated.label,
          branchConfirmed: updated.branchConfirmed,
          branchId: updated.branchId,
          branchName: updated.branchName,
          periodId: updated.periodId,
          periodName: updated.periodName,
          periodStartDate: updated.periodStartDate,
          periodEndDate: updated.periodEndDate,
          syncStartDate: updated.syncStartDate || updated.periodStartDate || null,
          dateFormatHint: updated.dateFormatHint,
          syncIntervalSec: updated.syncIntervalSec,
          isPaused: updated.isPaused,
          pendingCommand: updated.pendingCommand,
          pendingCommandPayload: updated.pendingCommandPayload || null,
          autoUpdateEnabled: updated.autoUpdateEnabled,
          forceUpdateRequestedAt: updated.forceUpdateRequestedAt,
        },
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در ثبت heartbeat عامل Saman.' });
    }
  });

  app.get('/api/saman/agent/branches', requireSamanAgentAuth, async (req: SamanAgentRequest, res: Response) => {
    try {
      const agent = req.samanAgent!;
      const branches = await listActiveBranchesWithPeriodsForSamanAgent();
      res.json({
        ok: true,
        source: SAMAN_SOURCE_ID,
        agent: {
          installationId: agent.installationId,
          label: agent.label,
          branchId: agent.branchId,
          branchName: agent.branchName,
          branchConfirmed: agent.branchConfirmed,
          periodId: agent.periodId,
          periodName: agent.periodName,
          periodStartDate: agent.periodStartDate,
          periodEndDate: agent.periodEndDate,
          dateFormatHint: agent.dateFormatHint,
          syncIntervalSec: agent.syncIntervalSec,
        },
        branches,
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت لیست شعب و دوره‌های ERP.' });
    }
  });

  app.post('/api/saman/agent/register-binding', requireSamanAgentAuth, async (req: SamanAgentRequest, res: Response) => {
    try {
      const agent = req.samanAgent!;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const branchId = String(body.branchId || '').trim();
      const periodId = String(body.periodId || '').trim();
      if (!branchId || !periodId) {
        res.status(400).json({ ok: false, error: 'شناسه شعبه و دوره مالی ERP الزامی هستند.' });
        return;
      }
      const updated = await confirmSamanAgentBindingFromWizard({
        installationId: agent.installationId,
        branchId,
        branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
        periodId,
        periodName: typeof body.periodName === 'string' ? body.periodName : null,
        periodStartDate: typeof body.periodStartDate === 'string' ? body.periodStartDate : null,
        periodEndDate: typeof body.periodEndDate === 'string' ? body.periodEndDate : null,
        sdaFilePath: typeof body.sdaFilePath === 'string' ? body.sdaFilePath : undefined,
        driverInfo: typeof body.driverInfo === 'string' ? body.driverInfo : undefined,
        syncIntervalSec: body.syncIntervalSec !== undefined ? Number(body.syncIntervalSec) : undefined,
        machineName: typeof body.machineName === 'string' ? body.machineName : undefined,
        agentVersion: typeof body.agentVersion === 'string' ? body.agentVersion : undefined,
      });
      res.json({ ok: true, source: SAMAN_SOURCE_ID, agent: updated });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت شعبه و دوره عامل Saman.' });
    }
  });

  app.get('/api/saman/agent/release/manifest', requireSamanAgentAuth, (_req: SamanAgentRequest, res: Response) => {
    const release = getSamanAgentReleaseManifest();
    if (!release) {
      res.status(404).json({ ok: false, error: 'فایل‌های بسته عامل ویندوزی Saman روی سرور یافت نشدند.' });
      return;
    }
    res.json({ ok: true, source: SAMAN_SOURCE_ID, release });
  });

  app.get('/api/saman/agent/release/bundle', requireSamanAgentAuth, (_req: SamanAgentRequest, res: Response) => {
    const release = getSamanAgentReleaseBundle();
    if (!release) {
      res.status(404).json({ ok: false, error: 'بسته به‌روزرسانی عامل ویندوزی Saman روی سرور یافت نشد.' });
      return;
    }
    res.json({ ok: true, source: SAMAN_SOURCE_ID, release });
  });

  app.get('/api/saman/agent/checkpoints', requireSamanAgentAuth, async (req: SamanAgentRequest, res: Response) => {
    try {
      const agent = req.samanAgent!;
      if (!agent.branchConfirmed || !agent.branchId || !agent.periodId) {
        res.status(409).json({
          ok: false,
          error: 'شعبه یا دوره مالی ERP برای این نصب Saman هنوز تأیید نشده است.',
        });
        return;
      }
      const checkpoints = await listSamanCheckpoints(
        agent.installationId,
        agent.branchId,
        agent.periodId
      );
      res.json({
        ok: true,
        branchId: agent.branchId,
        periodId: agent.periodId,
        checkpoints,
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت checkpoint عامل Saman.' });
    }
  });

  app.post('/api/saman/agent/ingest', requireSamanAgentAuth, async (req: SamanAgentRequest, res: Response) => {
    try {
      const agent = req.samanAgent!;
      // SECURITY: Server strictly uses server-bound `agent.branchId` & `agent.periodId`,
      // NEVER trusts any branchId/periodId provided in request body.
      if (!agent.branchConfirmed || !agent.branchId) {
        res.status(409).json({
          ok: false,
          error: 'شعبه ERP این نصب Saman هنوز تأیید نشده است؛ تا زمان تأیید در ERP هیچ داده‌ای پذیرفته نمی‌شود.',
        });
        return;
      }
      if (!agent.periodId) {
        res.status(409).json({
          ok: false,
          error: 'دوره مالی فعال ERP برای این نصب Saman مشخص نشده است.',
        });
        return;
      }

      const payload = (req.body && typeof req.body === 'object' ? req.body : {}) as SamanIngestBatchPayload;
      if (!Array.isArray(payload.sanad) || !Array.isArray(payload.radif)) {
        res.status(400).json({
          ok: false,
          error: 'ساختار بسته Saman نامعتبر است؛ آرایه‌های sanad و radif الزامی هستند.',
        });
        return;
      }

      const summary = await ingestSamanBatch(agent, payload, `agent:${agent.installationId}`);
      res.json({ ok: true, source: SAMAN_SOURCE_ID, summary });
    } catch (err: any) {
      const msg = err?.message || 'خطا در ذخیره بسته Saman در staging.';
      const status = msg.includes('تأیید نشده') || msg.includes('در حال اجرا') || msg.includes('توقف') ? 409 : 400;
      res.status(status).json({ ok: false, error: msg });
    }
  });

  app.post('/api/saman/agent/ingest-ledger', requireSamanAgentAuth, async (req: SamanAgentRequest, res: Response) => {
    try {
      const agent = req.samanAgent!;
      if (!agent.branchConfirmed || !agent.branchId) {
        res.status(409).json({
          ok: false,
          error: 'شعبه ERP این نصب Saman هنوز تأیید نشده است؛ تا زمان تأیید در ERP هیچ داده‌ای پذیرفته نمی‌شود.',
        });
        return;
      }
      if (!agent.periodId) {
        res.status(409).json({
          ok: false,
          error: 'دوره مالی فعال ERP برای این نصب Saman مشخص نشده است.',
        });
        return;
      }

      const payload = (req.body && typeof req.body === 'object' ? req.body : {}) as SamanLedgerIngestPayload;
      const summary = await ingestSamanLedgerBatch(agent, payload, `agent:${agent.installationId}`);
      res.json({ ok: true, source: SAMAN_SOURCE_ID, summary });
    } catch (err: any) {
      const msg = err?.message || 'خطا در ذخیره جداول کامل حسابداری سامان.';
      const batchId = typeof req.body?.batchId === 'string' ? req.body.batchId : null;
      await recordSamanAgentSyncError({
        installationId: req.samanAgent?.installationId || '',
        branchId: req.samanAgent?.branchId || null,
        periodId: req.samanAgent?.periodId || null,
        errorMessage: msg,
        batchId,
      });
      const status = msg.includes('تأیید نشده') || msg.includes('توقف') ? 409 : 400;
      res.status(status).json({ ok: false, error: msg });
    }
  });

  // ==================== 2. ERP ADMIN / MANAGEMENT ENDPOINTS ====================

  app.get(
    '/api/saman/admin/overview',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = String(req.query.periodId || '').trim();
        const data = await getSamanOverview(branchId, periodId);
        const serverAgentRelease = getSamanAgentReleaseManifest();
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data, serverAgentRelease });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت وضعیت Saman.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/agents',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const agents = await listSamanAgents(branchId);
        res.json({ ok: true, agents });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت لیست عوامل Saman.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/agents',
    requireAuth,
    requireBranchAccess,
    requireSamanAdminAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const label = String(body.label || '').trim();
        if (!label) {
          res.status(400).json({ ok: false, error: 'عنوان نصب عامل Saman الزامی است.' });
          return;
        }
        const hintRaw = String(body.dateFormatHint || 'auto') as SamanDateFormatHint;
        const dateFormatHint: SamanDateFormatHint = VALID_DATE_HINTS.has(hintRaw) ? hintRaw : 'auto';
        const result = await createSamanAgent({
          label,
          sdaFilePath: typeof body.sdaFilePath === 'string' ? body.sdaFilePath : '',
          dateFormatHint,
          actor: req.authUser!,
        });
        res.status(201).json({
          ok: true,
          agent: result.agent,
          rawApiKey: result.rawApiKey,
          notice: 'کلید API فقط همین یک بار نمایش داده می‌شود. آن را با ابزار set-api-key.bat در DPAPI ویندوز ذخیره کنید.',
        });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در ایجاد نصب جدید Saman.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/agents/:installationId/rotate-key',
    requireAuth,
    requireBranchAccess,
    requireSamanAdminAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const installationId = String(req.params.installationId || '').trim();
        if (!installationId) {
          res.status(400).json({ ok: false, error: 'شناسه نصب نامعتبر است.' });
          return;
        }
        const result = await rotateSamanAgentApiKey(installationId, req.authUser!);
        res.json({
          ok: true,
          agent: result.agent,
          rawApiKey: result.rawApiKey,
          notice: 'کلید قبلی باطل شد. کلید جدید را در عامل ویندوزی Saman ثبت کنید.',
        });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در چرخش کلید API.' });
      }
    }
  );

  app.put(
    '/api/saman/admin/agents/:installationId/binding',
    requireAuth,
    requireBranchAccess,
    requireSamanAdminAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const installationId = String(req.params.installationId || '').trim();
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const branchId = String(body.branchId || extractBranchId(req)).trim();
        const periodId = String(body.periodId || '').trim();
        if (!installationId || !branchId || !periodId) {
          res.status(400).json({ ok: false, error: 'شناسه نصب، شعبه ERP و دوره مالی الزامی هستند.' });
          return;
        }
        const hintRaw = String(body.dateFormatHint || 'auto') as SamanDateFormatHint;
        const dateFormatHint: SamanDateFormatHint = VALID_DATE_HINTS.has(hintRaw) ? hintRaw : 'auto';

        const agent = await configureSamanAgentBinding({
          installationId,
          label: typeof body.label === 'string' ? body.label : undefined,
          branchId,
          branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
          confirmBranch: Boolean(body.confirmBranch),
          periodId,
          periodName: typeof body.periodName === 'string' ? body.periodName : undefined,
          periodStartDate: typeof body.periodStartDate === 'string' ? body.periodStartDate : null,
          periodEndDate: typeof body.periodEndDate === 'string' ? body.periodEndDate : null,
          sdaFilePath: typeof body.sdaFilePath === 'string' ? body.sdaFilePath : undefined,
          dateFormatHint,
          resetCheckpoints: Boolean(body.resetCheckpoints),
          triggerSyncNow: Boolean(body.triggerSyncNow),
          actor: req.authUser!,
        });
        res.json({ ok: true, agent });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره اتصال شعبه و دوره Saman.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/agents/:installationId/command',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const installationId = String(req.params.installationId || '').trim();
        const cmd = String(req.body?.command || '').trim();
        if (!['sync_now', 'test_connection', 'pause', 'resume'].includes(cmd)) {
          res.status(400).json({ ok: false, error: 'فرمان ارسالی نامعتبر است.' });
          return;
        }
        const agent = await queueSamanAgentCommand({
          installationId,
          command: cmd as 'sync_now' | 'test_connection' | 'pause' | 'resume',
          actor: req.authUser!,
        });
        res.json({ ok: true, agent });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ارسال فرمان به عامل Saman.' });
      }
    }
  );

  app.patch(
    '/api/saman/admin/agents/:installationId/settings',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const installationId = String(req.params.installationId || '').trim();
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const admin = isAdminUser(req.authUser!);
        if ((typeof body.autoUpdateEnabled === 'boolean' || Boolean(body.requestSelfUpdate)) && !admin) {
          res.status(403).json({
            ok: false,
            error: 'تنظیم آپدیت خودکار یا صدور فرمان به‌روزرسانی سرویس Saman فقط برای مدیر ارشد مجاز است.',
          });
          return;
        }
        const agent = await updateSamanAgentSettings({
          installationId,
          syncIntervalSec: body.syncIntervalSec !== undefined ? Number(body.syncIntervalSec) : undefined,
          autoUpdateEnabled: typeof body.autoUpdateEnabled === 'boolean' ? body.autoUpdateEnabled : undefined,
          requestSelfUpdate: Boolean(body.requestSelfUpdate),
          resetCheckpoints: Boolean(body.resetCheckpoints),
          triggerSyncNow: Boolean(body.triggerSyncNow),
          periodStartDate:
            body.periodStartDate !== undefined
              ? typeof body.periodStartDate === 'string'
                ? body.periodStartDate
                : null
              : undefined,
          periodEndDate:
            body.periodEndDate !== undefined
              ? typeof body.periodEndDate === 'string'
                ? body.periodEndDate
                : null
              : undefined,
          actor: req.authUser!,
        });
        res.json({ ok: true, agent });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات عامل Saman.' });
      }
    }
  );

  app.delete(
    '/api/saman/admin/agents/:installationId',
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const installationId = String(req.params.installationId || '').trim();
        if (!installationId) {
          res.status(400).json({ ok: false, error: 'شناسه نصب نامعتبر است.' });
          return;
        }
        const result = await deleteSamanAgent(installationId, req.authUser!);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف عامل ویندوزی Saman.' });
      }
    }
  );

  /**
   * Safe test-mode ingestion endpoint (for administrators verifying extracted JSON from `.sda`
   * directly into Saman staging WITHOUT modifying any ERP operational tables).
   */
  app.post(
    '/api/saman/admin/test-ingest',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const installationId = String(body.installationId || '').trim();
        const agents = await listSamanAgents(branchId);
        const agent = agents.find((a) => a.installationId === installationId);
        if (!agent) {
          res.status(404).json({ ok: false, error: 'نصب عامل Saman مورد نظر یافت نشد.' });
          return;
        }
        const payload = body.payload as SamanIngestBatchPayload;
        if (!payload || !Array.isArray(payload.sanad) || !Array.isArray(payload.radif)) {
          res.status(400).json({ ok: false, error: 'داده آزمایشی باید شامل آرایه‌های sanad و radif باشد.' });
          return;
        }
        const fallbackErp = body.fallbackErp && typeof body.fallbackErp === 'object' ? body.fallbackErp : undefined;
        const summary = await ingestSamanBatch(
          agent,
          payload,
          `test:${req.authUser?.username || 'admin'}`,
          fallbackErp
        );
        res.json({ ok: true, summary });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در اجرای دریافت آزمایشی Saman.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/staging',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const rows = await listSamanStagingRecords({
          branchId,
          periodId: req.query.periodId ? String(req.query.periodId) : undefined,
          entityType: req.query.entityType ? String(req.query.entityType) : undefined,
          status: req.query.status ? String(req.query.status) : undefined,
          dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
          dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
          jalaliMonth: req.query.jalaliMonth ? Number(req.query.jalaliMonth) : undefined,
          search: req.query.search ? String(req.query.search) : undefined,
          onlyUnmatched: req.query.onlyUnmatched === 'true' || req.query.onlyUnmatched === '1',
          limit: req.query.limit ? Number(req.query.limit) : 400,
        });
        res.json({ ok: true, rows });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت داده‌های staging Saman.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/staging/:id/status',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const stagingId = Number(req.params.id);
        const status = String(req.body?.status || '').trim();
        if (!Number.isFinite(stagingId) || !['approved', 'rejected', 'needs_review'].includes(status)) {
          res.status(400).json({ ok: false, error: 'شناسه رکورد یا وضعیت درخواستی نامعتبر است.' });
          return;
        }
        const row = await updateSamanStagingStatus({
          branchId,
          stagingId,
          status: status as 'approved' | 'rejected' | 'needs_review',
          note: typeof req.body?.note === 'string' ? req.body.note : undefined,
          confirmNegativeAmount: Boolean(req.body?.confirmNegativeAmount),
          actor: req.authUser!,
        });
        res.json({ ok: true, row });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تغییر وضعیت رکورد staging.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/dashboard',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = String(req.query.periodId || '').trim();
        const jalaliMonth = req.query.jalaliMonth ? Number(req.query.jalaliMonth) : undefined;
        const dateFrom = req.query.dateFrom ? String(req.query.dateFrom).trim() : undefined;
        const dateTo = req.query.dateTo ? String(req.query.dateTo).trim() : undefined;
        const dashboard = await getSamanDashboardSummary({
          branchId,
          periodId,
          jalaliMonth: jalaliMonth && Number.isFinite(jalaliMonth) ? jalaliMonth : undefined,
          dateFrom,
          dateTo,
        });
        res.json({ ok: true, dashboard });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت داده‌های داشبورد تحلیلی Saman.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/mappings',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const samanKind = String(body.samanKind || '').trim();
        const erpTargetType = String(body.erpTargetType || '').trim();
        if (
          !['raw_material', 'purchased_product', 'supplier'].includes(samanKind) ||
          !['item', 'product', 'supplier'].includes(erpTargetType) ||
          !body.samanTafsiliId ||
          !body.erpTargetId
        ) {
          res.status(400).json({ ok: false, error: 'اطلاعات تطبیق موجودیت Saman و ERP ناقص است.' });
          return;
        }
        const result = await saveSamanEntityMapping({
          branchId,
          installationId: body.installationId ? String(body.installationId) : 'default',
          periodId: body.periodId ? String(body.periodId) : '',
          samanKind: samanKind as 'raw_material' | 'purchased_product' | 'supplier',
          samanTafsiliId: String(body.samanTafsiliId),
          samanCode: body.samanCode ? String(body.samanCode) : undefined,
          samanName: body.samanName ? String(body.samanName) : undefined,
          samanUnit: body.samanUnit ? String(body.samanUnit) : undefined,
          conversionFactor: body.conversionFactor ? Number(body.conversionFactor) : 1,
          erpTargetType: erpTargetType as 'item' | 'product' | 'supplier',
          erpTargetId: String(body.erpTargetId),
          erpTargetName: String(body.erpTargetName || ''),
          erpAccountCode: body.erpAccountCode ? String(body.erpAccountCode) : undefined,
          actor: req.authUser!,
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تطبیق دستی.' });
      }
    }
  );

  app.delete(
    '/api/saman/admin/mappings',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const rawMappingId = body.mappingId ?? req.query.mappingId;
        const mappingId =
          rawMappingId !== undefined && rawMappingId !== null && String(rawMappingId).trim() !== ''
            ? Number(rawMappingId)
            : null;
        const samanKind = String(body.samanKind || req.query.samanKind || '').trim();
        const samanTafsiliId = String(body.samanTafsiliId || req.query.samanTafsiliId || '').trim();
        if (
          (!mappingId || !Number.isFinite(mappingId)) &&
          (!samanTafsiliId ||
            !['raw_material', 'purchased_product', 'finished_product', 'supplier'].includes(samanKind))
        ) {
          res.status(400).json({ ok: false, error: 'شناسه نگاشت یا مشخصات تفصیلی برای حذف الزامی است.' });
          return;
        }
        const result = await deleteSamanEntityMapping({
          branchId,
          mappingId,
          samanKind: samanKind
            ? (samanKind as 'raw_material' | 'purchased_product' | 'finished_product' | 'supplier')
            : undefined,
          samanTafsiliId: samanTafsiliId || undefined,
          actor: req.authUser!,
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف تطبیق کالا.' });
      }
    }
  );

  // Scoped Saman Purchase Drafts Preview (strictly requires user review before creating ERP receipts)
  app.post(
    '/api/saman/admin/purchase-drafts',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = String(req.body?.periodId || req.query.periodId || '').trim();
        if (!periodId) {
          res.status(400).json({ ok: false, error: 'شناسه دوره مالی (periodId) الزامی است.' });
          return;
        }
        const installationId = req.body?.installationId ? String(req.body.installationId) : undefined;
        const erpItems = Array.isArray(req.body?.erpItems) ? req.body.erpItems : [];
        const drafts = await listSamanPurchaseDrafts({
          branchId,
          periodId,
          installationId,
          erpItems,
        });
        res.json({ ok: true, drafts });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت پیش‌نویس خریدهای سامان.' });
      }
    }
  );

  // User-Confirmed Transfer of Saman Purchase Drafts -> ERP Purchase Invoices + Receipts (idempotent)
  app.post(
    '/api/saman/admin/purchase-drafts/approve',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = String(req.body?.periodId || '').trim();
        if (!periodId) {
          res.status(400).json({ ok: false, error: 'شناسه دوره مالی (periodId) الزامی است.' });
          return;
        }
        const result = await approveAndImportSamanPurchaseDrafts(
          branchId,
          periodId,
          {
            warehouseId: req.body?.warehouseId,
            warehouseName: req.body?.warehouseName,
            drafts: Array.isArray(req.body?.drafts) ? req.body.drafts : [],
          },
          req.authUser!
        );
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تأیید و انتقال خریدهای سامان به ERP.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/price-proposals',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = String(req.body?.periodId || req.query.periodId || '').trim();
        if (!periodId) {
          res.status(400).json({ ok: false, error: 'شناسه دوره مالی الزامی است.' });
          return;
        }
        const fallbackErp =
          req.body?.fallbackErp && typeof req.body.fallbackErp === 'object'
            ? req.body.fallbackErp
            : undefined;
        const proposals = await buildSamanPriceProposals({
          branchId,
          periodId,
          fallbackErp,
        });
        res.json({ ok: true, proposals });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در تولید پیش‌نمایش تغییر قیمت.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/rematch',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const periodId = String(body.periodId || req.query.periodId || '').trim();
        const fallbackErp =
          body.fallbackErp && typeof body.fallbackErp === 'object' ? body.fallbackErp : undefined;
        const result = await rematchSamanStagingRecords({
          branchId,
          periodId,
          actor: req.authUser!,
          fallbackErp,
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در اجرای تطبیق مجدد Saman.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/approve-prices',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const periodId = String(body.periodId || '').trim();
        const items = Array.isArray(body.items) ? body.items : [];
        if (!periodId || items.length === 0) {
          res.status(400).json({ ok: false, error: 'دوره مالی و حداقل یک ردیف برای تأیید قیمت الزامی است.' });
          return;
        }
        const sanitizedItems = items.slice(0, 300).map((it: any) => ({
          stagingId: Number(it.stagingId),
          applyToCurrentPrice: Boolean(it.applyToCurrentPrice),
          allowOlderOverride: Boolean(it.allowOlderOverride),
          allowAmbiguousOverride: Boolean(it.allowAmbiguousOverride),
          notes: typeof it.notes === 'string' ? it.notes.slice(0, 300) : undefined,
        }));

        const result = await approveSamanPurchasePrices({
          branchId,
          periodId,
          items: sanitizedItems,
          actor: req.authUser!,
          ipAddress: getClientIp(req),
          fallbackErp: body.fallbackErp && typeof body.fallbackErp === 'object' ? body.fallbackErp : undefined,
        });
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تأیید و ثبت قیمت‌های خرید.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/transfer-preview',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = String(req.query.periodId || '').trim();
        const preview = await getSamanTransferReadinessPreview(branchId, periodId);
        res.json({ ok: true, preview });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در آماده‌سازی پیش‌نمایش انتقال.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/discovered-accounts',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = String(req.query.periodId || '').trim();
        const accounts = await listSamanDiscoveredAccounts(branchId, periodId);
        res.json({ ok: true, source: SAMAN_SOURCE_ID, accounts });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در استخراج لیست حساب‌های مشاهده‌شده در سامان.' });
      }
    }
  );

  // ==================== 2B. SAMAN FULL LEDGER REPORTS (DOCUMENTS, ACCOUNT TREE, PERSONEL) ====================

  app.post(
    '/api/saman/admin/test-ingest-ledger',
    requireAuth,
    requireAdmin,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const installationId = String(body.installationId || '').trim();
        const agents = await listSamanAgents(branchId);
        const agent = agents.find((a) => a.installationId === installationId);
        if (!agent) {
          res.status(404).json({ ok: false, error: 'نصب عامل Saman مورد نظر یافت نشد.' });
          return;
        }
        const payload = (body.payload || {}) as SamanLedgerIngestPayload;
        const summary = await ingestSamanLedgerBatch(agent, payload, `test:${req.authUser?.username || 'admin'}`);
        res.json({ ok: true, source: SAMAN_SOURCE_ID, summary });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت آزمایشی جداول حسابداری سامان.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/ledger/documents',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = req.query.periodId ? String(req.query.periodId).trim() : '';
        const refCatRaw = String(req.query.refCategory || 'all').trim();
        const validCats = new Set<string>(['all', ...SAMAN_REF_CATEGORIES]);
        const refCategory = (validCats.has(refCatRaw) ? refCatRaw : 'all') as SamanRefCategory | 'all';
        const balRaw = String(req.query.balanceStatus || 'all').trim();
        const balanceStatus = (['all', 'balanced', 'error'].includes(balRaw) ? balRaw : 'all') as
          | 'all'
          | 'balanced'
          | 'error';
        const includeAllPeriods =
          String(req.query.includeAllPeriods || '').trim().toLowerCase() === 'true' ||
          periodId.toLowerCase() === 'all';
        const includeTemporary =
          String(req.query.includeTemporary || '').trim().toLowerCase() === 'true';
        const activeFilterRaw = String(req.query.activeFilter || 'all').trim();
        const activeFilter = (['all', 'active', 'disabled'].includes(activeFilterRaw) ? activeFilterRaw : 'all') as
          | 'all'
          | 'active'
          | 'disabled';
        const data = await listSamanAccountingDocuments({
          branchId,
          periodId,
          includeAllPeriods,
          includeTemporary,
          activeFilter,
          refCategory,
          balanceStatus,
          dateFrom: req.query.dateFrom ? String(req.query.dateFrom).trim() : undefined,
          dateTo: req.query.dateTo ? String(req.query.dateTo).trim() : undefined,
          search: req.query.search ? String(req.query.search).trim() : undefined,
          page: req.query.page ? Number(req.query.page) : 1,
          pageSize: req.query.pageSize ? Number(req.query.pageSize) : req.query.limit ? Number(req.query.limit) : 100,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت گزارش اسناد حسابداری سامان.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/ledger/documents/:sanadCode',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = req.query.periodId ? String(req.query.periodId).trim() : '';
        const includeAllPeriods =
          String(req.query.includeAllPeriods || '').trim().toLowerCase() === 'true' ||
          periodId.toLowerCase() === 'all';
        const sanadCode = String(req.params.sanadCode || '').trim();
        if (!sanadCode) {
          res.status(400).json({ ok: false, error: 'شماره سند الزامی است.' });
          return;
        }
        const detail = await getSamanAccountingDocumentDetail({
          branchId,
          periodId,
          includeAllPeriods,
          sanadCode,
        });
        if (!detail) {
          res.status(404).json({ ok: false, error: 'سند حسابداری مورد نظر در جداول سامان یافت نشد.' });
          return;
        }
        res.json({ ok: true, source: SAMAN_SOURCE_ID, document: detail });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت جزئیات سند حسابداری سامان.' });
      }
    }
  );

  app.patch(
    '/api/saman/admin/ledger/documents/:sanadCode/status',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!canManageSamanDisabledDocs(req.authUser)) {
          res.status(403).json({ ok: false, error: 'شما مجوز غیرفعال‌سازی یا فعال‌سازی اسناد دائم سامان را ندارید.' });
          return;
        }
        const branchId = extractBranchId(req);
        const sanadCode = String(req.params.sanadCode || '').trim();
        if (!sanadCode) {
          res.status(400).json({ ok: false, error: 'شماره سند الزامی است.' });
          return;
        }
        const body = req.body || {};
        const result = await setSamanAccountingDocumentDisabled({
          branchId,
          periodId: body.includeAllPeriods ? '' : String(body.periodId || '').trim(),
          sanadCode,
          disabled: Boolean(body.disabled),
          reason: body.reason !== undefined ? String(body.reason) : undefined,
          actorUsername: req.authUser?.fullName || req.authUser?.username || 'system',
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تغییر وضعیت فعال/غیرفعال سند.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/ledger/account-tree',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const data = await getSamanAccountTreeReport({ branchId });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت گزارش درختی سرفصل‌های سامان.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/ledger/kol-mappings',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const mappings = await listSamanKolGroupMappings(branchId);
        res.json({ ok: true, source: SAMAN_SOURCE_ID, mappings });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت نگاشت کل سامان به گروه ERP.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/ledger/kol-mappings',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const mapping = await saveSamanKolGroupMapping(
          branchId,
          {
            samanKolCode: String(body.samanKolCode || '').trim(),
            samanKolTitle: body.samanKolTitle ? String(body.samanKolTitle).trim() : null,
            erpGroupAccountId: String(body.erpGroupAccountId || '').trim(),
            notes: body.notes ? String(body.notes).trim() : null,
          },
          req.authUser!
        );
        res.json({ ok: true, source: SAMAN_SOURCE_ID, mapping });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره نگاشت کل سامان به گروه ERP.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/ledger/kol-mappings/transfer',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (!req.authUser || (!isAdminUser(req.authUser) && !canAccessAccountingModule(req.authUser))) {
          res.status(403).json({ ok: false, error: 'دسترسی حسابداری یا مدیریت برای انتقال به کدینگ ERP الزامی است.' });
          return;
        }
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const result = await previewOrTransferSamanKolToErpCoa(
          branchId,
          {
            samanKolCode: String(body.samanKolCode || '').trim(),
            dryRun: Boolean(body.dryRun),
            confirm: Boolean(body.confirm),
          },
          req.authUser
        );
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در پیش‌نمایش/انتقال سرفصل‌های سامان به کدینگ ERP.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/ledger/personel',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const statusRaw = String(req.query.statusFilter || 'all').trim();
        const statusFilter = (['all', 'active', 'inactive'].includes(statusRaw) ? statusRaw : 'all') as
          | 'all'
          | 'active'
          | 'inactive';
        const data = await listSamanPersonelReport({
          branchId,
          search: req.query.search ? String(req.query.search).trim() : undefined,
          statusFilter,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت گزارش پرسنل سامان.' });
      }
    }
  );

  // ==================== UNIFIED REF MAPPINGS, KOL ROLE MAPPINGS, 7 REPORTS & LEDGER PRICING ====================

  app.get(
    '/api/saman/admin/ledger/ref-mappings',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = req.query.periodId ? String(req.query.periodId).trim() : '';
        const includeAllPeriods =
          String(req.query.includeAllPeriods || '').trim().toLowerCase() === 'true' ||
          periodId.toLowerCase() === 'all';
        const data = await getSamanRefMappings({ branchId, periodId, includeAllPeriods });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت تنظیمات نگاشت اسناد سامان.' });
      }
    }
  );

  app.put(
    '/api/saman/admin/ledger/ref-mappings',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const rules = Array.isArray(body.rules) ? body.rules : [];
        const data = await saveSamanRefMappings({
          branchId,
          rules,
          actor: req.authUser!,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات نگاشت اسناد سامان.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/ledger/kol-role-mappings',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const data = await getSamanKolRoleMappings({ branchId });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت نگاشت سرفصل‌های کل سامان.' });
      }
    }
  );

  app.put(
    '/api/saman/admin/ledger/kol-role-mappings',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const mappings = (body.mappings && typeof body.mappings === 'object' ? body.mappings : {}) as Partial<
          Record<SamanKolRoleKey, string[]>
        >;
        const data = await saveSamanKolRoleMappings({
          branchId,
          mappings,
          actor: req.authUser!,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره نگاشت سرفصل‌های کل سامان.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/ledger/unified-report',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = req.query.periodId ? String(req.query.periodId).trim() : '';
        const includeAllPeriods =
          String(req.query.includeAllPeriods || '').trim().toLowerCase() === 'true' ||
          periodId.toLowerCase() === 'all';
        const reportTypeRaw = String(req.query.reportType || 'purchases').trim();
        const validTypes = new Set<string>([
          'purchases',
          'sales',
          'expenses',
          'suppliers',
          'customers',
          'bank',
          'cash',
        ]);
        const reportType = (validTypes.has(reportTypeRaw) ? reportTypeRaw : 'purchases') as SamanUnifiedReportType;
        const data = await getSamanUnifiedReport({
          branchId,
          periodId,
          includeAllPeriods,
          reportType,
          subFilter: req.query.subFilter ? String(req.query.subFilter).trim() : 'all',
          dateFrom: req.query.dateFrom ? String(req.query.dateFrom).trim() : undefined,
          dateTo: req.query.dateTo ? String(req.query.dateTo).trim() : undefined,
          search: req.query.search ? String(req.query.search).trim() : undefined,
          limit: req.query.limit ? Number(req.query.limit) : 1000,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در تولید گزارش مالی یکپارچه سامان.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/ledger/price-workspace',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = req.query.periodId ? String(req.query.periodId).trim() : '';
        const includeAllPeriods =
          String(req.query.includeAllPeriods || '').trim().toLowerCase() === 'true' ||
          periodId.toLowerCase() === 'all';
        const data = await getSamanLedgerPriceWorkspace({
          branchId,
          periodId,
          includeAllPeriods,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...data });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت لیست کالاها و پیش‌نمایش قیمت سامان.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/ledger/approve-prices',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const periodId = String(body.periodId || '').trim();
        const rowKeys = Array.isArray(body.rowKeys) ? body.rowKeys.map((k: unknown) => String(k)) : [];
        const result = await approveSamanLedgerPrices({
          branchId,
          periodId,
          rowKeys,
          allowOlderPriceOverwrite: Boolean(body.allowOlderPriceOverwrite),
          actor: req.authUser!,
          ipAddress: req.ip,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تأیید و بروزرسانی قیمت کالاها از سامان.' });
      }
    }
  );

  app.post(
    '/api/saman/admin/ledger/rematch',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const periodId = String(body.periodId || req.query.periodId || '').trim();
        const includeAllPeriods =
          Boolean(body.includeAllPeriods) ||
          String(req.query.includeAllPeriods || '').trim().toLowerCase() === 'true' ||
          periodId.toLowerCase() === 'all';
        const installationId = body.installationId ? String(body.installationId).trim() : undefined;
        const purgeMismatched = body.purgeMismatched !== false;
        const result = await rematchSamanLedgerMappings({
          branchId,
          periodId,
          includeAllPeriods,
          installationId,
          purgeMismatched,
          actor: req.authUser!,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...result });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در اجرای تطبیق مجدد کالاهای سامان با ERP.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/logs',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const limit = req.query.limit ? Number(req.query.limit) : 150;
        const logs = await listSamanAuditLogs(branchId, limit);
        res.json({ ok: true, logs });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت تاریخچه لاگ Saman.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/agent-package.zip',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const installationId = req.query.installationId ? String(req.query.installationId).trim() : undefined;
        const sdaFilePath = req.query.sdaFilePath ? String(req.query.sdaFilePath).trim() : undefined;
        const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
        const host = String(req.headers.host || 'gattan.ir');
        const erpBaseUrl = `${proto}://${host}`;
        const pkg = buildSamanAgentZipPackageWithMeta({
          installationId,
          erpBaseUrl,
          sdaFilePath,
        });
        if (!pkg) {
          res.status(404).json({ ok: false, error: 'فایل‌های بسته عامل ویندوزی Saman یافت نشدند.' });
          return;
        }
        void logSamanAudit({
          installationId: installationId || null,
          branchId: extractBranchId(req),
          action: 'agent_package_downloaded',
          actorUsername: req.authUser?.username || 'admin',
          actorFullName: req.authUser?.fullName || null,
          status: 'success',
          message: `بسته نصب عامل ویندوزی Saman (${pkg.filename}) دانلود شد.`,
        }).catch(() => {});
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${pkg.filename}"`);
        res.setHeader('Content-Length', String(pkg.buffer.length));
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.status(200).end(pkg.buffer);
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در ساخت بسته دانلود عامل Saman.' });
      }
    }
  );

  // ==================== 3. ITEM/PRODUCT PRICE HISTORY & MONTHLY COGS ENDPOINTS ====================

  app.get(
    '/api/saman/price-history',
    requireAuth,
    requireBranchAccess,
    requireSamanPriceOrCogsRead,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const erpTargetType =
          req.query.erpTargetType === 'item' || req.query.erpTargetType === 'product'
            ? req.query.erpTargetType
            : undefined;
        const erpTargetId = req.query.erpTargetId ? String(req.query.erpTargetId).trim() : undefined;
        const erpAccountId = req.query.erpAccountId ? String(req.query.erpAccountId).trim() : undefined;
        const linkedItemId = req.query.linkedItemId ? String(req.query.linkedItemId).trim() : undefined;
        const periodId = req.query.periodId ? String(req.query.periodId).trim() : undefined;
        const limit = req.query.limit ? Number(req.query.limit) : 150;
        const history = await listSamanPriceHistory({
          branchId,
          erpTargetType,
          erpTargetId,
          erpAccountId,
          linkedItemId,
          periodId,
          limit,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, history });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در دریافت تاریخچه قیمت خرید Saman.' });
      }
    }
  );

  app.get(
    '/api/saman/cogs/monthly-prices',
    requireAuth,
    requireBranchAccess,
    requireSamanPriceOrCogsRead,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const periodId = req.query.periodId ? String(req.query.periodId).trim() : undefined;
        const jalaliYear = Number(req.query.jalaliYear);
        const jalaliMonth = Number(req.query.jalaliMonth);
        if (
          !Number.isFinite(jalaliYear) ||
          jalaliYear < 1300 ||
          jalaliYear > 1500 ||
          !Number.isFinite(jalaliMonth) ||
          jalaliMonth < 1 ||
          jalaliMonth > 12
        ) {
          res.status(400).json({ ok: false, error: 'سال و ماه شمسی معتبر نیست.' });
          return;
        }
        const prices = await getSamanMonthlyCogsPrices({
          branchId,
          periodId,
          jalaliYear,
          jalaliMonth,
        });
        res.json({
          ok: true,
          source: SAMAN_SOURCE_ID,
          branchId,
          periodId: periodId || null,
          jalaliYear,
          jalaliMonth,
          prices,
        });
      } catch (err: any) {
        res.status(500).json({ ok: false, error: 'خطا در محاسبه میانگین وزنی قیمت ماهانه Saman.' });
      }
    }
  );

  app.get(
    '/api/saman/admin/ledger/payroll-summary',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const includeAllPeriods = String(req.query.includeAllPeriods || '').toLowerCase() === 'true';
        const periodId = includeAllPeriods ? undefined : String(req.query.periodId || '').trim() || undefined;
        const year = Number(req.query.year);
        const month = Number(req.query.month);
        if (
          !Number.isFinite(year) ||
          year < 1300 ||
          year > 1500 ||
          !Number.isFinite(month) ||
          month < 1 ||
          month > 12
        ) {
          res.status(400).json({ ok: false, error: 'سال و ماه شمسی انتخاب‌شده معتبر نیست.' });
          return;
        }
        const summary = await getSamanPayrollLedgerSummary({
          branchId,
          periodId,
          includeAllPeriods,
          year: Math.round(year),
          month: Math.round(month),
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...summary });
      } catch (err: any) {
        res.status(500).json({
          ok: false,
          error: err?.message || 'خطا در دریافت خلاصه اسناد حقوق و دستمزد سامان.',
        });
      }
    }
  );

  app.post(
    '/api/saman/admin/ledger/resync-category',
    requireAuth,
    requireBranchAccess,
    requireSamanModuleAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const branchId = extractBranchId(req);
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const rawCategory = String(body.category || '').trim() as SamanRefCategory;
        if (!SAMAN_REF_CATEGORIES.includes(rawCategory)) {
          res.status(400).json({ ok: false, error: 'نوع سند انتخاب‌شده برای بازخوانی مجدد نامعتبر است.' });
          return;
        }
        const includeAllPeriods = Boolean(body.includeAllPeriods);
        const periodId = includeAllPeriods ? undefined : String(body.periodId || '').trim() || undefined;
        const installationId =
          typeof body.installationId === 'string' && body.installationId.trim()
            ? body.installationId.trim()
            : undefined;
        const result = await requestSamanResyncByCategory({
          branchId,
          periodId,
          includeAllPeriods,
          installationId,
          category: rawCategory,
          actor: req.authUser!,
        });
        res.json({ ok: true, source: SAMAN_SOURCE_ID, ...result });
      } catch (err: any) {
        res.status(400).json({
          ok: false,
          error: err?.message || 'خطا در ثبت فرمان فراخوانی مجدد اسناد بر اساس نوع سند.',
        });
      }
    }
  );
}
