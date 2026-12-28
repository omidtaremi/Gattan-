/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Express Routes for ERP Double-Entry Accounting Core & Real Expense Ledger (`/api/accounting/*`).
 * Enforces server-side authentication, branch access, RBAC Maker/Checker separation,
 * strict Rial balance validation, and immutable posted ledger audit trails.
 */

import type { Express, NextFunction, Request, Response } from 'express';
import {
  canAccessAccountingModule,
  canAccessTab,
  canApproveAccountingVouchers,
  canApproveExpenseVouchers,
  canCloseAccountingPeriod,
  isAdminUser,
} from '../shared/rbac.ts';
import type { PgUserPublic } from './pgDb.ts';
import {
  INTENTIONALLY_EXCLUDED_EXTERNAL_DATA,
  type AccExpenseStatus,
  type AccSourceSystem,
  type AccSubledgerType,
  type AccVoucherStatus,
  type AccVoucherType,
} from '../shared/accounting.ts';
import {
  approveAndPostVoucher,
  approveExpenseVoucher,
  buildExpenseJournalPreview,
  bulkImportExpenseVouchers,
  bulkProcessJournalVouchers,
  closeAccountingPeriod,
  createOrUpdateJournalVoucher,
  createStandardIranianAccountByCode,
  deleteAccounts,
  deleteDraftVoucher,
  deleteSubledgers,
  getAccountingOverview,
  getCounterpartySubledgerReport,
  getExpenseReports,
  getFinancialStatements,
  getGeneralLedger,
  getJournalBook,
  getJournalVoucherById,
  getPeriodCloseChecklist,
  getPeriodControl,
  getTrialBalance,
  listAccountingAuditLogs,
  listAccounts,
  listDataMappingMatrix,
  listExpenseVouchers,
  listExternalAccountMappings,
  listJournalVouchers,
  listSourceOwnershipRules,
  listSubledgers,
  recordExpenseSettlementPayment,
  rejectOrVoidExpenseVoucher,
  rejectVoucher,
  reopenAccountingPeriod,
  reversePostedVoucher,
  saveExpenseVoucher,
  savePeriodControl,
  saveSourceOwnershipRule,
  seedDefaultChartOfAccounts,
  submitVoucherForApproval,
  syncErpEntitiesToSubledgers,
  upsertAccount,
  upsertDataMappingRow,
  upsertExternalAccountMapping,
  upsertSubledger,
  voidUnpostedVoucher,
} from './accountingRepo.ts';
import {
  disposeFixedAsset,
  getAnnualDepreciationSchedule,
  getFixedAssetCard,
  getFixedAssetsRegisterReport,
  getReconciliationDashboard,
  getTaxSettings,
  getTaxSummaryReport,
  listDepreciationRuns,
  listExternalPostLinks,
  listFixedAssetCategories,
  listFixedAssets,
  listSubsystemBridgeConfigs,
  postErpSubsystemBridgeBatch,
  postMonthlyDepreciation,
  postSamanVoucherToGl,
  postSepidarDocumentToGl,
  previewErpSubsystemBridge,
  previewMonthlyDepreciation,
  previewSamanVouchersForPosting,
  previewSepidarDocumentsForPosting,
  recordAssetImprovement,
  saveFixedAsset,
  saveFixedAssetCategory,
  saveSubsystemBridgeConfig,
  saveTaxSettings,
  seedDefaultFixedAssetCategories,
  suggestNextAssetTag,
  toggleFixedAssetPause,
  transferFixedAsset,
  type SepidarBridgeDocKind,
} from './accountingStage2Repo.ts';

interface AuthenticatedRequest extends Request {
  authUser?: PgUserPublic;
  authToken?: string;
  branchId?: string;
}

export interface MountAccountingRoutesDeps {
  requireAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void;
  requireAdmin: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  requireBranchAccess: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void;
  extractBranchId: (req: Request) => string;
}

function getPeriodId(req: Request): string {
  const q = String(req.query?.periodId || req.body?.periodId || '').trim();
  if (!q) throw new Error('شناسه دوره مالی (periodId) الزامی است.');
  return q;
}

export function mountAccountingRoutes(app: Express, deps: MountAccountingRoutesDeps): void {
  const requireAccountingRead = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const user = req.authUser;
    if (!user || (!canAccessAccountingModule(user) && !canAccessTab(user, 'expenses'))) {
      res.status(403).json({ ok: false, error: 'دسترسی به ماژول حسابداری و دفترکل مجاز نیست.' });
      return;
    }
    next();
  };

  const requireAccountingCore = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const user = req.authUser;
    if (!user || !canAccessAccountingModule(user)) {
      res.status(403).json({ ok: false, error: 'دسترسی به بخش حسابداری و دفترکل مجاز نیست.' });
      return;
    }
    next();
  };

  const requireVoucherApprover = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const user = req.authUser;
    if (!user || !canApproveAccountingVouchers(user)) {
      res.status(403).json({ ok: false, error: 'مجوز تأیید و قطعی‌سازی اسناد حسابداری (Checker) ندارید.' });
      return;
    }
    next();
  };

  const requirePeriodCloser = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const user = req.authUser;
    if (!user || !canCloseAccountingPeriod(user)) {
      res.status(403).json({ ok: false, error: 'مجوز تنظیم برش تاریخی و بستن دوره مالی ندارید.' });
      return;
    }
    next();
  };

  const requireExpenseReadWrite = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const user = req.authUser;
    if (!user || (!canAccessTab(user, 'expenses') && !canAccessAccountingModule(user))) {
      res.status(403).json({ ok: false, error: 'دسترسی به دفتر هزینه واقعی مجاز نیست.' });
      return;
    }
    next();
  };

  const requireExpenseApprover = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const user = req.authUser;
    if (!user || !canApproveExpenseVouchers(user)) {
      res.status(403).json({ ok: false, error: 'مجوز تأیید و ثبت دفترکل اسناد هزینه ندارید.' });
      return;
    }
    next();
  };

  const branchOf = (req: AuthenticatedRequest) => req.branchId || deps.extractBranchId(req);

  // ==================== OVERVIEW & AUDIT ====================
  app.get('/api/accounting/overview', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await getAccountingOverview(branchOf(req), getPeriodId(req));
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت خلاصه حسابداری' });
    }
  });

  app.get('/api/accounting/audit-logs', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const periodId = req.query.periodId ? String(req.query.periodId) : undefined;
      const limit = Number(req.query.limit) || 120;
      const logs = await listAccountingAuditLogs(branchOf(req), periodId, limit);
      res.json({ ok: true, logs });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تاریخچه حسابرسی' });
    }
  });

  // ==================== CHART OF ACCOUNTS & SUBLEDGERS ====================
  app.get('/api/accounting/accounts', deps.requireAuth, deps.requireBranchAccess, requireAccountingRead, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const accounts = await listAccounts(branchOf(req));
      res.json({ ok: true, accounts });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت کدینگ حساب‌ها' });
    }
  });

  app.post('/api/accounting/accounts/seed-default', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await seedDefaultChartOfAccounts(branchOf(req), req.authUser!);
      const accounts = await listAccounts(branchOf(req));
      res.json({ ok: true, ...result, accounts });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ایجاد کدینگ استاندارد' });
    }
  });

  app.post('/api/accounting/accounts/seed-single', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const code = String(req.body?.code || '').trim();
      const includeParents = req.body?.includeParents !== false;
      const result = await createStandardIranianAccountByCode(branchOf(req), code, req.authUser!, { includeParents });
      const accounts = await listAccounts(branchOf(req));
      res.json({ ok: true, ...result, accounts });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ایجاد حساب استاندارد' });
    }
  });

  app.post('/api/accounting/accounts', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const account = await upsertAccount(branchOf(req), req.body || {}, req.authUser!);
      res.json({ ok: true, account });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره حساب' });
    }
  });

  app.post('/api/accounting/accounts/delete', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await deleteAccounts(
        branchOf(req),
        { ids: Array.isArray(req.body?.ids) ? req.body.ids : undefined, deleteAll: Boolean(req.body?.deleteAll) },
        req.authUser!
      );
      const accounts = await listAccounts(branchOf(req));
      res.json({ ok: true, ...result, accounts });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف حساب‌ها' });
    }
  });

  app.get('/api/accounting/subledgers', deps.requireAuth, deps.requireBranchAccess, requireAccountingRead, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const type = req.query.type ? (String(req.query.type) as AccSubledgerType) : undefined;
      const subledgers = await listSubledgers(branchOf(req), type);
      res.json({ ok: true, subledgers });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تفصیلی‌ها' });
    }
  });

  app.post('/api/accounting/subledgers', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const subledger = await upsertSubledger(branchOf(req), req.body || {}, req.authUser!);
      res.json({ ok: true, subledger });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تفصیلی' });
    }
  });

  app.post('/api/accounting/subledgers/delete', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await deleteSubledgers(
        branchOf(req),
        { ids: Array.isArray(req.body?.ids) ? req.body.ids : undefined, deleteAll: Boolean(req.body?.deleteAll) },
        req.authUser!
      );
      const subledgers = await listSubledgers(branchOf(req));
      res.json({ ok: true, ...result, subledgers });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف تفصیلی‌ها' });
    }
  });

  app.post('/api/accounting/subledgers/sync-erp', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const entities = Array.isArray(req.body?.entities) ? req.body.entities : [];
      const result = await syncErpEntitiesToSubledgers(branchOf(req), entities, req.authUser!);
      const subledgers = await listSubledgers(branchOf(req));
      res.json({ ok: true, ...result, subledgers });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در همگام‌سازی تفصیلی‌ها' });
    }
  });

  // ==================== PHASE 0: DATA MAPPING, SOURCE OWNERSHIP, EXTERNAL COA ====================
  app.get('/api/accounting/mapping-matrix', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rows = await listDataMappingMatrix(branchOf(req), getPeriodId(req));
      res.json({ ok: true, rows, excludedData: INTENTIONALLY_EXCLUDED_EXTERNAL_DATA });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت ماتریس نگاشت' });
    }
  });

  app.post('/api/accounting/mapping-matrix', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body || {};
      if (body.mappingStatus === 'approved' && !canApproveAccountingVouchers(req.authUser)) {
        res.status(403).json({ ok: false, error: 'تأیید نهایی ردیف ماتریس نگاشت نیازمند مجوز تأییدکننده حسابداری است.' });
        return;
      }
      const row = await upsertDataMappingRow(branchOf(req), getPeriodId(req), body, req.authUser!);
      res.json({ ok: true, row });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره ماتریس نگاشت' });
    }
  });

  app.get('/api/accounting/source-ownership', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rules = await listSourceOwnershipRules(branchOf(req), getPeriodId(req));
      res.json({ ok: true, rules });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت ماتریس منبع مرجع' });
    }
  });

  app.post('/api/accounting/source-ownership', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rule = await saveSourceOwnershipRule(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
      res.json({ ok: true, rule });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره منبع مرجع' });
    }
  });

  app.get('/api/accounting/external-mappings', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const source = req.query.source === 'saman' || req.query.source === 'sepidar' ? req.query.source : undefined;
      const mappings = await listExternalAccountMappings(branchOf(req), source);
      res.json({ ok: true, mappings });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت نگاشت کدینگ خارجی' });
    }
  });

  app.post('/api/accounting/external-mappings', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = req.body || {};
      if (body.mappingStatus === 'approved' && !canApproveAccountingVouchers(req.authUser)) {
        res.status(403).json({ ok: false, error: 'تأیید نگاشت کدینگ خارجی نیازمند مجوز تأییدکننده است.' });
        return;
      }
      const mapping = await upsertExternalAccountMapping(branchOf(req), body, req.authUser!);
      res.json({ ok: true, mapping });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره نگاشت کدینگ خارجی' });
    }
  });

  // ==================== JOURNAL VOUCHERS (DOUBLE-ENTRY GL) ====================
  app.get('/api/accounting/vouchers', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const vouchers = await listJournalVouchers(branchOf(req), getPeriodId(req), {
        status: (req.query.status as AccVoucherStatus | 'all') || 'all',
        voucherType: (req.query.voucherType as AccVoucherType | 'all') || 'all',
        sourceSystem: (req.query.sourceSystem as AccSourceSystem | 'all') || 'all',
        dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
        dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
      });
      res.json({ ok: true, vouchers });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت اسناد حسابداری' });
    }
  });

  app.post('/api/accounting/vouchers', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await createOrUpdateJournalVoucher(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت سند حسابداری' });
    }
  });

  app.post('/api/accounting/vouchers/:id/submit', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const voucher = await submitVoucherForApproval(branchOf(req), getPeriodId(req), req.params.id, req.authUser!);
      res.json({ ok: true, voucher });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ارسال سند برای تأیید' });
    }
  });

  app.post('/api/accounting/vouchers/:id/approve', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const voucher = await approveAndPostVoucher(branchOf(req), getPeriodId(req), req.params.id, req.authUser!);
      res.json({ ok: true, voucher });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تأیید و قطعی‌سازی سند' });
    }
  });

  app.post('/api/accounting/vouchers/:id/reject', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const voucher = await rejectVoucher(branchOf(req), getPeriodId(req), req.params.id, String(req.body?.reason || ''), req.authUser!);
      res.json({ ok: true, voucher });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در رد سند' });
    }
  });

  app.post('/api/accounting/vouchers/:id/void', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const voucher = await voidUnpostedVoucher(branchOf(req), getPeriodId(req), req.params.id, String(req.body?.reason || ''), req.authUser!);
      res.json({ ok: true, voucher });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ابطال سند پیش‌نویس' });
    }
  });

  app.post('/api/accounting/vouchers/:id/reverse', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await reversePostedVoucher(
        branchOf(req),
        getPeriodId(req),
        req.params.id,
        String(req.body?.reason || ''),
        req.body?.reversalDate ? String(req.body.reversalDate) : undefined,
        req.authUser!
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در صدور سند برگشتی' });
    }
  });

  app.delete('/api/accounting/vouchers/:id', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await deleteDraftVoucher(
        branchOf(req),
        getPeriodId(req),
        req.params.id,
        String(req.body?.reason || req.query.reason || ''),
        req.authUser!
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف سند پیش‌نویس' });
    }
  });

  app.post('/api/accounting/vouchers/bulk', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const action = req.body?.action as 'submit' | 'approve' | 'delete';
      if (action === 'approve' && !canApproveAccountingVouchers(req.authUser)) {
        res.status(403).json({ ok: false, error: 'مجوز تأیید و قطعی‌سازی گروهی اسناد ندارید.' });
        return;
      }
      const report = await bulkProcessJournalVouchers(
        branchOf(req),
        getPeriodId(req),
        Array.isArray(req.body?.ids) ? req.body.ids : [],
        action,
        req.authUser!,
        req.body?.reason ? String(req.body.reason) : undefined
      );
      res.json({ ok: true, report });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در اجرای عملیات گروهی اسناد' });
    }
  });

  // ==================== FINANCIAL REPORTS ====================
  app.get('/api/accounting/reports/journal-book', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await getJournalBook(branchOf(req), getPeriodId(req), {
        dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
        dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
        accountId: req.query.accountId ? String(req.query.accountId) : undefined,
        subledgerId: req.query.subledgerId ? String(req.query.subledgerId) : undefined,
        costCenter: req.query.costCenter ? String(req.query.costCenter) : undefined,
        sourceSystem: req.query.sourceSystem ? String(req.query.sourceSystem) : undefined,
      });
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت دفتر روزنامه' });
    }
  });

  app.get('/api/accounting/reports/general-ledger', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await getGeneralLedger(branchOf(req), getPeriodId(req), {
        accountId: req.query.accountId ? String(req.query.accountId) : undefined,
        subledgerId: req.query.subledgerId ? String(req.query.subledgerId) : undefined,
        dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
        dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
        costCenter: req.query.costCenter ? String(req.query.costCenter) : undefined,
      });
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت دفتر کل' });
    }
  });

  app.get('/api/accounting/reports/trial-balance', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await getTrialBalance(branchOf(req), getPeriodId(req), {
        dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
        dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
        costCenter: req.query.costCenter ? String(req.query.costCenter) : undefined,
        sourceSystem: req.query.sourceSystem ? String(req.query.sourceSystem) : undefined,
      });
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تراز آزمایشی' });
    }
  });

  app.get('/api/accounting/reports/financial-statements', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await getFinancialStatements(branchOf(req), getPeriodId(req), {
        dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
        dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
      });
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه صورت‌های مالی' });
    }
  });

  app.get('/api/accounting/reports/counterparties', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const subType =
        req.query.subledgerType === 'customer' || req.query.subledgerType === 'supplier'
          ? req.query.subledgerType
          : 'all';
      const data = await getCounterpartySubledgerReport(branchOf(req), getPeriodId(req), {
        subledgerType: subType,
        asOfDate: req.query.asOfDate ? String(req.query.asOfDate) : undefined,
      });
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در گزارش معین اشخاص و سن بدهی' });
    }
  });

  // ==================== PERIOD CONTROL, CUTOVER & CLOSING ====================
  app.get('/api/accounting/period-control', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const checklist = await getPeriodCloseChecklist(branchOf(req), getPeriodId(req));
      res.json({ ok: true, ...checklist });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات کنترل دوره' });
    }
  });

  app.post('/api/accounting/period-control', deps.requireAuth, deps.requireBranchAccess, requirePeriodCloser, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const control = await savePeriodControl(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
      res.json({ ok: true, periodControl: control });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات دوره مالی' });
    }
  });

  app.post('/api/accounting/period-control/close', deps.requireAuth, deps.requireBranchAccess, requirePeriodCloser, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const bId = branchOf(req);
      const pId = getPeriodId(req);
      const control = await closeAccountingPeriod(bId, pId, req.authUser!);
      try {
        const { lockPeriodUnified } = await import('./periodLockGuard.ts');
        if (isAdminUser(req.authUser)) {
          await lockPeriodUnified(bId, pId, String(req.body?.reason || 'بستن دوره مالی از بخش حسابداری'), req.authUser!);
        }
      } catch {
        // Best-effort sync with Periods collection
      }
      res.json({ ok: true, periodControl: control });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در بستن دوره مالی' });
    }
  });

  app.post('/api/accounting/period-control/reopen', deps.requireAuth, deps.requireBranchAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (!isAdminUser(req.authUser)) {
        res.status(403).json({ ok: false, error: 'بازگشایی دوره بسته‌شده فقط برای مدیر ارشد مجاز است.' });
        return;
      }
      const bId = branchOf(req);
      const pId = getPeriodId(req);
      const reason = String(req.body?.reason || '').trim();
      const control = await reopenAccountingPeriod(bId, pId, reason, req.authUser!);
      try {
        const { unlockPeriodUnified } = await import('./periodLockGuard.ts');
        await unlockPeriodUnified(bId, pId, reason, req.authUser!);
      } catch {
        // Best-effort sync with Periods collection
      }
      res.json({ ok: true, periodControl: control });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در بازگشایی دوره مالی' });
    }
  });

  // ==================== PHASE 2: REAL EXPENSE LEDGER ====================
  app.get('/api/accounting/expenses', deps.requireAuth, deps.requireBranchAccess, requireExpenseReadWrite, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const expenses = await listExpenseVouchers(branchOf(req), getPeriodId(req), {
        status: (req.query.status as AccExpenseStatus | 'all') || 'all',
        costCenter: req.query.costCenter ? String(req.query.costCenter) : undefined,
        accountId: req.query.accountId ? String(req.query.accountId) : undefined,
        dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
        dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
      });
      res.json({ ok: true, expenses });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت اسناد هزینه' });
    }
  });

  app.post('/api/accounting/expenses/preview', deps.requireAuth, deps.requireBranchAccess, requireExpenseReadWrite, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const preview = await buildExpenseJournalPreview(branchOf(req), req.body || {});
      res.json({ ok: true, preview });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در پیش‌نمایش سند حسابداری هزینه' });
    }
  });

  app.post('/api/accounting/expenses', deps.requireAuth, deps.requireBranchAccess, requireExpenseReadWrite, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const expense = await saveExpenseVoucher(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
      res.json({ ok: true, expense });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره سند هزینه' });
    }
  });

  app.post('/api/accounting/expenses/:id/approve', deps.requireAuth, deps.requireBranchAccess, requireExpenseApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await approveExpenseVoucher(branchOf(req), getPeriodId(req), req.params.id, req.authUser!);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تأیید و ثبت دفترکل سند هزینه' });
    }
  });

  app.post('/api/accounting/expenses/:id/payments', deps.requireAuth, deps.requireBranchAccess, requireExpenseApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await recordExpenseSettlementPayment(branchOf(req), getPeriodId(req), req.params.id, req.body || {}, req.authUser!);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت پرداخت تسویه هزینه' });
    }
  });

  app.post('/api/accounting/expenses/:id/reject-void', deps.requireAuth, deps.requireBranchAccess, requireExpenseApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const action = req.body?.action === 'reject' ? 'reject' : 'void';
      const expense = await rejectOrVoidExpenseVoucher(
        branchOf(req),
        getPeriodId(req),
        req.params.id,
        action,
        String(req.body?.reason || ''),
        req.authUser!
      );
      res.json({ ok: true, expense });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در رد یا ابطال سند هزینه' });
    }
  });

  app.post('/api/accounting/expenses/import', deps.requireAuth, deps.requireBranchAccess, requireExpenseReadWrite, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      const result = await bulkImportExpenseVouchers(branchOf(req), getPeriodId(req), rows, req.authUser!);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ورود گروهی اسناد هزینه' });
    }
  });

  app.get('/api/accounting/expenses/reports', deps.requireAuth, deps.requireBranchAccess, requireExpenseReadWrite, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const report = await getExpenseReports(branchOf(req), getPeriodId(req), {
        status: (req.query.status as AccExpenseStatus | 'all') || 'all',
        dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
        dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
        costCenter: req.query.costCenter ? String(req.query.costCenter) : undefined,
      });
      res.json({ ok: true, report });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در گزارش هزینه‌های واقعی' });
    }
  });

  // Expose helper for Period Control direct read
  app.get('/api/accounting/period-control/raw', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const control = await getPeriodControl(branchOf(req), getPeriodId(req));
      res.json({ ok: true, periodControl: control });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت کنترل دوره' });
    }
  });

  // =========================================================================
  // STAGE 2 (PHASES 3-8): BRIDGES, DRIFT, FIXED ASSETS, TAX & RECONCILIATION
  // =========================================================================

  const stage2ActorOf = (req: AuthenticatedRequest) => ({
    id: String(req.authUser?.id || ''),
    name: String(req.authUser?.fullName || req.authUser?.username || 'کاربر'),
    isAdmin: isAdminUser(req.authUser),
  });

  // Bridge Configurations (Default Disabled Until Accountant Approves)
  app.get('/api/accounting/bridges/configs', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const configs = await listSubsystemBridgeConfigs(branchOf(req), getPeriodId(req));
      res.json({ ok: true, configs });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات پل‌ها' });
    }
  });

  app.post('/api/accounting/bridges/configs', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const config = await saveSubsystemBridgeConfig(branchOf(req), getPeriodId(req), req.body || {}, stage2ActorOf(req));
      res.json({ ok: true, config });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات پل زیرسیستم' });
    }
  });

  // Phase 3: Saman Controlled Voucher-Level Bridge (Excludes Saman Production)
  app.get('/api/accounting/bridges/saman/preview', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await previewSamanVouchersForPosting(branchOf(req), getPeriodId(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در پیش‌نمایش اسناد سامان' });
    }
  });

  app.post('/api/accounting/bridges/saman/post', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const sanadCode = String(req.body?.sanadCode || '').trim();
      if (!sanadCode) throw new Error('کد سند سامان (sanadCode) الزامی است.');
      const result = await postSamanVoucherToGl(branchOf(req), getPeriodId(req), sanadCode, stage2ActorOf(req), {
        allowRepostAfterReverse: Boolean(req.body?.allowRepostAfterReverse),
        repostReason: req.body?.repostReason ? String(req.body.repostReason) : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت سند سامان در دفترکل' });
    }
  });

  // Phase 4: Sepidar Selective Bridge (Default staging_only)
  const validSepidarKinds = new Set<SepidarBridgeDocKind>([
    'sepidar_sales',
    'sepidar_receipts',
    'sepidar_purchases',
    'sepidar_payments',
  ]);

  app.get('/api/accounting/bridges/sepidar/preview', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const docKind = String(req.query.docKind || 'sepidar_sales') as SepidarBridgeDocKind;
      if (!validSepidarKinds.has(docKind)) {
        throw new Error('نوع سند سپیدار نامعتبر است.');
      }
      const result = await previewSepidarDocumentsForPosting(branchOf(req), getPeriodId(req), docKind);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در پیش‌نمایش اسناد سپیدار' });
    }
  });

  app.post('/api/accounting/bridges/sepidar/post', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const docKind = String(req.body?.docKind || 'sepidar_sales') as SepidarBridgeDocKind;
      if (!validSepidarKinds.has(docKind)) {
        throw new Error('نوع سند سپیدار نامعتبر است.');
      }
      const sourceId = String(req.body?.sourceId || '').trim();
      if (!sourceId) throw new Error('شناسه سند سپیدار (sourceId) الزامی است.');
      const result = await postSepidarDocumentToGl(branchOf(req), getPeriodId(req), docKind, sourceId, stage2ActorOf(req), {
        allowRepostAfterReverse: Boolean(req.body?.allowRepostAfterReverse),
        repostReason: req.body?.repostReason ? String(req.body.repostReason) : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت سند سپیدار در دفترکل' });
    }
  });

  // Phases 5 & 6: ERP Internal Subsystem Bridges
  app.post('/api/accounting/bridges/erp/preview', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const bridgeKey = req.body?.bridgeKey;
      const records = Array.isArray(req.body?.records) ? req.body.records : [];
      const result = await previewErpSubsystemBridge(branchOf(req), getPeriodId(req), bridgeKey, records);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در پیش‌نمایش پل زیرسیستم ERP' });
    }
  });

  app.post('/api/accounting/bridges/erp/post', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const bridgeKey = req.body?.bridgeKey;
      const records = Array.isArray(req.body?.records) ? req.body.records : [];
      const result = await postErpSubsystemBridgeBatch(branchOf(req), getPeriodId(req), bridgeKey, records, stage2ActorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت گروهی اسناد زیرسیستم ERP' });
    }
  });

  app.get('/api/accounting/bridges/links', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const source = req.query.source ? (String(req.query.source) as 'saman' | 'sepidar' | 'erp_subsystem') : undefined;
      const links = await listExternalPostLinks(branchOf(req), getPeriodId(req), source);
      res.json({ ok: true, links });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت سوابق اتصال اسناد' });
    }
  });

  // Phase 7: Fixed Assets & Depreciation (Iranian Std 11 / Article 149)
  // Static routes MUST be registered before /api/accounting/assets/:id/*
  app.get('/api/accounting/assets/categories', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const categories = await listFixedAssetCategories(branchOf(req));
      res.json({ ok: true, categories });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت طبقات دارایی ثابت' });
    }
  });

  app.post('/api/accounting/assets/categories', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const category = await saveFixedAssetCategory(branchOf(req), req.body || {}, stage2ActorOf(req));
      res.json({ ok: true, category });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره طبقه دارایی ثابت' });
    }
  });

  app.post('/api/accounting/assets/categories/seed-defaults', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await seedDefaultFixedAssetCategories(branchOf(req), stage2ActorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ایجاد طبقات پیش‌فرض ماده ۱۴۹' });
    }
  });

  app.get('/api/accounting/assets/suggest-tag', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const categoryId = req.query.categoryId ? String(req.query.categoryId) : undefined;
      const assetTag = await suggestNextAssetTag(branchOf(req), categoryId);
      res.json({ ok: true, assetTag });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در پیشنهاد کد پلاک دارایی' });
    }
  });

  app.get('/api/accounting/assets/depreciation', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const month = Number(req.query.jalaliMonth || 1);
      const explicitYear = req.query.jalaliYear ? Number(req.query.jalaliYear) : undefined;
      const [runs, preview] = await Promise.all([
        listDepreciationRuns(branchOf(req), getPeriodId(req)),
        previewMonthlyDepreciation(branchOf(req), getPeriodId(req), month, explicitYear),
      ]);
      res.json({ ok: true, runs, preview });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه استهلاک ماهانه' });
    }
  });

  app.post('/api/accounting/assets/depreciation/post', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const month = Number(req.body?.jalaliMonth || 1);
      const voucherDate = String(req.body?.voucherDate || '').trim();
      const explicitYear = req.body?.jalaliYear ? Number(req.body.jalaliYear) : undefined;
      if (!voucherDate) throw new Error('تاریخ سند استهلاک الزامی است.');
      const result = await postMonthlyDepreciation(
        branchOf(req),
        getPeriodId(req),
        month,
        voucherDate,
        stage2ActorOf(req),
        explicitYear
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت سند استهلاک ماهانه' });
    }
  });

  app.post('/api/accounting/assets/depreciation/:voucherId/reverse', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const branchId = branchOf(req);
      const periodId = getPeriodId(req);
      const voucherId = String(req.params.voucherId || '').trim();
      const reason = String(req.body?.reason || '').trim();
      const reversalDate = req.body?.reversalDate ? String(req.body.reversalDate).trim() : undefined;
      if (!voucherId) throw new Error('شناسه سند استهلاک الزامی است.');
      if (reason.length < 5) throw new Error('علت برگشت سند استهلاک باید حداقل ۵ کاراکتر باشد.');
      const orig = await getJournalVoucherById(branchId, periodId, voucherId);
      if (!orig || orig.sourceType !== 'depreciation_run') {
        throw new Error('این سند متعلق به ماژول استهلاک دارایی ثابت نیست.');
      }
      const result = await reversePostedVoucher(branchId, periodId, voucherId, reason, reversalDate, req.authUser!, {
        allowSystemLinkedReversal: true,
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در برگشت سند استهلاک' });
    }
  });

  app.get('/api/accounting/assets/depreciation/schedule', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const explicitYear = req.query.year ? Number(req.query.year) : undefined;
      const schedule = await getAnnualDepreciationSchedule(branchOf(req), getPeriodId(req), explicitYear);
      res.json({ ok: true, ...schedule });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه جدول استهلاک سالانه' });
    }
  });

  app.get('/api/accounting/assets/register-report', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const explicitYear = req.query.year ? Number(req.query.year) : undefined;
      const report = await getFixedAssetsRegisterReport(branchOf(req), getPeriodId(req), explicitYear);
      res.json({ ok: true, ...report });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تهیه دفتر دارایی‌های ثابت' });
    }
  });

  app.get('/api/accounting/assets', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const assets = await listFixedAssets(branchOf(req), {
        categoryId: req.query.categoryId ? String(req.query.categoryId) : undefined,
        status: req.query.status ? String(req.query.status) : undefined,
        costScope: req.query.costScope ? String(req.query.costScope) : undefined,
        departmentId: req.query.departmentId ? String(req.query.departmentId) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
      });
      res.json({ ok: true, assets });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت لیست دارایی‌های ثابت' });
    }
  });

  app.post('/api/accounting/assets', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const saved = await saveFixedAsset(branchOf(req), req.body || {}, stage2ActorOf(req));
      res.json({
        ok: true,
        asset: saved.asset,
        acquisitionVoucherNo: saved.acquisitionVoucherNo || null,
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره دارایی ثابت' });
    }
  });

  app.get('/api/accounting/assets/:id/card', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const card = await getFixedAssetCard(branchOf(req), String(req.params.id));
      res.json({ ok: true, ...card });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت کارت دارایی ثابت' });
    }
  });

  app.post('/api/accounting/assets/:id/improvement', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await recordAssetImprovement(
        branchOf(req),
        String(req.params.id),
        { ...(req.body || {}), periodId: getPeriodId(req) },
        stage2ActorOf(req)
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت اضافات و بهسازی دارایی' });
    }
  });

  app.post('/api/accounting/assets/:id/transfer', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const asset = await transferFixedAsset(
        branchOf(req),
        String(req.params.id),
        req.body || {},
        stage2ActorOf(req)
      );
      res.json({ ok: true, asset });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در انتقال مرکز هزینه دارایی' });
    }
  });

  app.post('/api/accounting/assets/:id/toggle-pause', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const asset = await toggleFixedAssetPause(
        branchOf(req),
        String(req.params.id),
        req.body || {},
        stage2ActorOf(req)
      );
      res.json({ ok: true, asset });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تغییر وضعیت توقف استهلاک' });
    }
  });

  app.post('/api/accounting/assets/:id/dispose', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await disposeFixedAsset(
        branchOf(req),
        String(req.params.id),
        { ...(req.body || {}), periodId: getPeriodId(req) },
        stage2ActorOf(req)
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت واگذاری یا اسقاط دارایی' });
    }
  });

  // Phase 7: Tax & VAT Settings & Report
  app.get('/api/accounting/tax', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const summary = await getTaxSummaryReport(branchOf(req), getPeriodId(req));
      res.json({ ok: true, ...summary });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات و گزارش مالیاتی' });
    }
  });

  app.post('/api/accounting/tax/settings', deps.requireAuth, deps.requireBranchAccess, requireVoucherApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const settings = await saveTaxSettings(branchOf(req), getPeriodId(req), req.body || {}, stage2ActorOf(req));
      res.json({ ok: true, settings });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات مالیاتی' });
    }
  });

  // Phase 8: 4-Way Reconciliation & Drift Dashboard
  app.post('/api/accounting/reconciliation', deps.requireAuth, deps.requireBranchAccess, requireAccountingCore, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await getReconciliationDashboard(branchOf(req), getPeriodId(req), req.body?.erpSnapshot || {});
      res.json({ ok: true, reconciliation: data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه داشبورد مغایرت‌گیری' });
    }
  });
}
