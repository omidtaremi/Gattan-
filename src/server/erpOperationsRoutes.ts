/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Express Routes for ERP Operations Core (`/api/erp-ops/*`):
 * - VAT Item/Category Rules, Bulk Updates w/ Preview & Audit Log
 * - Saman Independent Reference CoA (Paginated)
 * - Payroll Settlement Links & Anti-Double-Counting
 * - Unified Inventory Movement Ledger, Transfers, Stock Count Adjustments & Valuation
 * - 5-Way Waste / Surplus / Production Returns Ledger
 * - Fast POS Shifts, Quick Items, Invoices (Suspend/Finalize/Void/Return) & Reports
 * - Comprehensive Same-Basis Reconciliation Dashboard with Drill-Down
 */

import type { Express, NextFunction, Request, Response } from 'express';
import {
  canAccessAccountingModule,
  canAccessTab,
  canApproveAccountingVouchers,
  isAdminUser,
} from '../shared/rbac.ts';
import type { PgUserPublic } from './pgDb.ts';
import {
  approveWasteSurplusEntry,
  bulkUpdateVatItemRules,
  closePosShift,
  computeMonthlyProductSalesFromPosInvoices,
  createWasteSaleInvoice,
  createWasteSurplusEntry,
  finalizePosInvoice,
  getComprehensiveReconciliation,
  getFullVatReport,
  getInventoryBalances,
  getInventorySettings,
  getPosInvoiceById,
  getPosReports,
  getProductionSalesWasteReconciliation,
  getProjectedSalesTransactionsFromPosInvoices,
  linkPosInvoiceTreasuryReceipt,
  listInventoryMovements,
  listPayrollGlVouchers,
  listPayrollSettlementLinks,
  listPosInvoices,
  listPosInvoicesPaged,
  listPosQuickItems,
  listPosShifts,
  listPurchaseVatSnapshots,
  listSamanCoaReference,
  listVatChangeAudit,
  listVatItemRules,
  listWasteSaleInvoices,
  listWasteSurplusEntries,
  openPosShift,
  postDetailedPayrollGl,
  postExternalInvoiceSaleVoucher,
  postExternalInvoiceWarehouseAndCogs,
  postInventoryMovement,
  postStockCountAdjustment,
  postWarehouseTransfer,
  previewDetailedPayrollGl,
  rebuildSalesProjectionsFromPosInvoices,
  recordPayrollSettlementLink,
  recordPurchaseVatSnapshot,
  recordShiftCashPayout,
  reverseDetailedPayrollGl,
  reverseWasteSaleInvoice,
  reverseWasteSurplusEntry,
  saveInventorySettings,
  savePosQuickItems,
  saveReconciliationReview,
  saveSuspendedPosInvoice,
  upsertSamanCoaReferenceBatch,
  upsertVatItemRule,
  voidOrReturnPosInvoice,
} from './erpOperationsRepo.ts';
import {
  executeMonthlyCogsCloseout,
  listDailyCogsLedger,
  listItemConversionAudits,
  listMonthlyCogsCloseouts,
  recordItemConversionAudit,
  reverseMonthlyCogsCloseout,
} from './monthlyCogsRepo.ts';

interface AuthenticatedRequest extends Request {
  authUser?: PgUserPublic;
  authToken?: string;
  branchId?: string;
}

export interface MountErpOperationsRoutesDeps {
  requireAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void;
  requireAdmin: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  requireBranchAccess: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void;
  extractBranchId: (req: Request) => string;
}

export function mountErpOperationsRoutes(app: Express, deps: MountErpOperationsRoutesDeps): void {
  const branchOf = (req: AuthenticatedRequest): string => {
    const b = String(req.branchId || deps.extractBranchId(req) || '').trim();
    if (!b) throw new Error('شناسه شعبه فعال ارسال نشده است.');
    return b;
  };
  const periodOf = (req: Request): string => {
    const p = String(req.query.periodId || req.body?.periodId || '').trim();
    if (!p || p === 'p-default') {
      throw new Error('انتخاب و ارسال شناسه دوره مالی فعال (periodId) برای این عملیات الزامی است.');
    }
    return p;
  };
  const actorOf = (req: AuthenticatedRequest) => ({
    id: req.authUser?.id,
    username: req.authUser?.username,
    fullName: req.authUser?.fullName,
    role: req.authUser?.role,
    permissions: req.authUser?.permissions,
  });

  const requireAccounting = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!canAccessAccountingModule(req.authUser)) {
      res.status(403).json({ ok: false, error: 'دسترسی به ماژول حسابداری مجاز نیست.' });
      return;
    }
    next();
  };

  const requireWasteAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (
      !canAccessAccountingModule(req.authUser) &&
      !canAccessTab(req.authUser, 'daily_waste_surplus') &&
      !canAccessTab(req.authUser, 'production_planning')
    ) {
      res.status(403).json({ ok: false, error: 'دسترسی به بخش مازاد و ضایعات روزانه مجاز نیست.' });
      return;
    }
    next();
  };

  const requireSamanAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (
      !isAdminUser(req.authUser) &&
      !canAccessAccountingModule(req.authUser) &&
      !canAccessTab(req.authUser, 'saman_accounting')
    ) {
      res.status(403).json({ ok: false, error: 'دسترسی به ماژول حسابداری سامان مجاز نیست.' });
      return;
    }
    next();
  };

  const requireCogsOrItemsAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (
      !isAdminUser(req.authUser) &&
      !canAccessAccountingModule(req.authUser) &&
      !canAccessTab(req.authUser, 'cogs') &&
      !canAccessTab(req.authUser, 'items')
    ) {
      res.status(403).json({ ok: false, error: 'دسترسی به بخش بهای تمام‌شده و کالا مجاز نیست.' });
      return;
    }
    next();
  };

  const requireApprover = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!canApproveAccountingVouchers(req.authUser)) {
      res.status(403).json({ ok: false, error: 'انجام این عملیات فقط برای مدیر یا حسابدار تأییدکننده مجاز است.' });
      return;
    }
    next();
  };

  const requirePosAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!isAdminUser(req.authUser) && !canAccessTab(req.authUser, 'sales') && !canAccessAccountingModule(req.authUser)) {
      res.status(403).json({ ok: false, error: 'دسترسی به صندوق فروش (POS) مجاز نیست.' });
      return;
    }
    next();
  };

  const requireSalesOrCogsAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (
      !isAdminUser(req.authUser) &&
      !canAccessTab(req.authUser, 'sales') &&
      !canAccessTab(req.authUser, 'cogs') &&
      !canAccessAccountingModule(req.authUser)
    ) {
      res.status(403).json({ ok: false, error: 'دسترسی به آمار فروش و بهای تمام‌شده مجاز نیست.' });
      return;
    }
    next();
  };

  const requireVoidReturnPermission = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!isAdminUser(req.authUser) && !canApproveAccountingVouchers(req.authUser)) {
      res.status(403).json({ ok: false, error: 'ابطال یا مرجوعی فاکتور نهایی‌شده نیاز به مجوز مدیر یا سرپرست مالی دارد.' });
      return;
    }
    next();
  };

  // ==================== 1. VAT ITEM RULES, PURCHASE VAT & FULL VAT REPORT ====================
  app.get('/api/erp-ops/vat/rules', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rules = await listVatItemRules(branchOf(req), periodOf(req), {
        targetType: req.query.targetType ? (String(req.query.targetType) as any) : undefined,
        vatStatus: req.query.vatStatus ? (String(req.query.vatStatus) as any) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
      });
      res.json({ ok: true, rules });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت قوانین مالیاتی کالاها' });
    }
  });

  app.post('/api/erp-ops/vat/rules', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rule = await upsertVatItemRule(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, rule });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره قانون مالیاتی کالا' });
    }
  });

  app.post('/api/erp-ops/vat/rules/bulk', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await bulkUpdateVatItemRules(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ویرایش گروهی وضعیت مالیاتی' });
    }
  });

  app.get('/api/erp-ops/vat/audit', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const entries = await listVatChangeAudit(branchOf(req), periodOf(req), Number(req.query.limit || 100));
      res.json({ ok: true, entries });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تاریخچه تغییرات مالیاتی' });
    }
  });

  app.get('/api/erp-ops/vat/purchase-snapshots', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const records = await listPurchaseVatSnapshots(branchOf(req), periodOf(req), {
        fromDate: req.query.fromDate ? String(req.query.fromDate) : undefined,
        toDate: req.query.toDate ? String(req.query.toDate) : undefined,
        month: req.query.month ? String(req.query.month) : undefined,
      });
      res.json({ ok: true, records });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت سوابق ارزش افزوده خرید' });
    }
  });

  app.post('/api/erp-ops/vat/purchase-snapshots', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await recordPurchaseVatSnapshot(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت اسنپ‌شات ارزش افزوده خرید' });
    }
  });

  app.get('/api/erp-ops/vat/full-report', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const report = await getFullVatReport(branchOf(req), periodOf(req), {
        fromDate: req.query.fromDate ? String(req.query.fromDate) : undefined,
        toDate: req.query.toDate ? String(req.query.toDate) : undefined,
        month: req.query.month ? String(req.query.month) : undefined,
      });
      res.json({ ok: true, report });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تهیه گزارش جامع مالیات بر ارزش افزوده' });
    }
  });

  // ==================== 2. SAMAN REFERENCE COA (INDEPENDENT, DIFF PREVIEW & MAPPING STATUS) ====================
  app.get('/api/erp-ops/saman-coa', deps.requireAuth, deps.requireBranchAccess, requireSamanAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await listSamanCoaReference(branchOf(req), {
        sourceTable: req.query.sourceTable ? (String(req.query.sourceTable) as any) : undefined,
        goroohCode: req.query.goroohCode ? String(req.query.goroohCode) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
        isActive: req.query.isActive === 'true' ? true : req.query.isActive === 'false' ? false : undefined,
        mappingStatus: req.query.mappingStatus ? (String(req.query.mappingStatus) as any) : undefined,
        page: Number(req.query.page || 1),
        pageSize: Number(req.query.pageSize || 50),
      });
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت کدینگ مرجع سامان' });
    }
  });

  app.post('/api/erp-ops/saman-coa/import', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
      const result = await upsertSamanCoaReferenceBatch(
        branchOf(req),
        String(req.body?.installationId || 'default'),
        entries,
        {
          dryRun: Boolean(req.body?.dryRun),
          sourceName: req.body?.sourceName ? String(req.body.sourceName) : undefined,
          importBatchId: req.body?.importBatchId ? String(req.body.importBatchId) : undefined,
          actor: actorOf(req),
        }
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت/به‌روزرسانی کدینگ مرجع سامان' });
    }
  });

  // ==================== 3. PAYROLL SETTLEMENTS & DETAILED PER-EMPLOYEE PAYROLL GL ====================
  app.get('/api/erp-ops/payroll/settlements', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const links = await listPayrollSettlementLinks(
        branchOf(req),
        periodOf(req),
        req.query.payrollPeriodId ? String(req.query.payrollPeriodId) : undefined
      );
      res.json({ ok: true, links });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تسویه‌های حقوق و دستمزد' });
    }
  });

  app.post('/api/erp-ops/payroll/settlements', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await recordPayrollSettlementLink(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت تسویه تعهدات پرسنلی' });
    }
  });

  app.get('/api/erp-ops/payroll/gl-vouchers', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const vouchers = await listPayrollGlVouchers(branchOf(req), periodOf(req));
      res.json({ ok: true, vouchers });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت اسناد حسابداری حقوق' });
    }
  });

  app.post('/api/erp-ops/payroll/gl-vouchers/preview', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const preview = await previewDetailedPayrollGl(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, preview });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در پیش‌نمایش سند تفصیلی حقوق' });
    }
  });

  app.post('/api/erp-ops/payroll/gl-vouchers/post', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await postDetailedPayrollGl(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در صدور سند حسابداری تفصیلی حقوق' });
    }
  });

  app.post('/api/erp-ops/payroll/gl-vouchers/:id/reverse', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const link = await reverseDetailedPayrollGl(
        branchOf(req),
        periodOf(req),
        String(req.params.id),
        req.body || {},
        actorOf(req)
      );
      res.json({ ok: true, link });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در برگشت سند حسابداری حقوق' });
    }
  });

  // ==================== 4. UNIFIED INVENTORY LEDGER ====================
  app.get('/api/erp-ops/inventory/settings', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const settings = await getInventorySettings(branchOf(req), periodOf(req));
      res.json({ ok: true, settings });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات ارزش‌گذاری انبار' });
    }
  });

  app.post('/api/erp-ops/inventory/settings', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const settings = await saveInventorySettings(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, settings });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات ارزش‌گذاری انبار' });
    }
  });

  app.get('/api/erp-ops/inventory/movements', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const movements = await listInventoryMovements(branchOf(req), periodOf(req), {
        itemKind: req.query.itemKind ? (String(req.query.itemKind) as any) : undefined,
        itemId: req.query.itemId ? String(req.query.itemId) : undefined,
        warehouseId: req.query.warehouseId ? String(req.query.warehouseId) : undefined,
        movementType: req.query.movementType ? (String(req.query.movementType) as any) : undefined,
        limit: req.query.limit ? Number(req.query.limit) : undefined,
      });
      res.json({ ok: true, movements });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت کاردکس انبار' });
    }
  });

  app.get('/api/erp-ops/inventory/balances', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await getInventoryBalances(branchOf(req), periodOf(req), {
        warehouseId: req.query.warehouseId ? String(req.query.warehouseId) : undefined,
        itemKind: req.query.itemKind ? (String(req.query.itemKind) as any) : undefined,
        onlyNegative: req.query.onlyNegative === 'true',
      });
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه موجودی لحظه‌ای انبار' });
    }
  });

  app.post('/api/erp-ops/inventory/movements', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await postInventoryMovement(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت گردش انبار' });
    }
  });

  app.post('/api/erp-ops/inventory/transfer', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await postWarehouseTransfer(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در انتقال بین انبارها' });
    }
  });

  app.post('/api/erp-ops/inventory/stock-count-adjust', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await postStockCountAdjustment(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت تعدیل انبارگردانی' });
    }
  });

  // ==================== 5. WASTE, SURPLUS & PRODUCTION RETURNS ====================
  app.get('/api/erp-ops/waste-surplus', deps.requireAuth, deps.requireBranchAccess, requireWasteAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const [entries, reconciliation] = await Promise.all([
        listWasteSurplusEntries(branchOf(req), periodOf(req), {
          category: req.query.category ? (String(req.query.category) as any) : undefined,
          status: req.query.status ? String(req.query.status) : undefined,
        }),
        getProductionSalesWasteReconciliation(branchOf(req), periodOf(req)),
      ]);
      res.json({ ok: true, entries, reconciliation });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت سوابق مازاد و ضایعات' });
    }
  });

  app.post('/api/erp-ops/waste-surplus', deps.requireAuth, deps.requireBranchAccess, requireWasteAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await createWasteSurplusEntry(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت رکورد مازاد/ضایعات' });
    }
  });

  app.post('/api/erp-ops/waste-surplus/:id/approve', deps.requireAuth, deps.requireBranchAccess, requireWasteAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const entry = await approveWasteSurplusEntry(branchOf(req), periodOf(req), String(req.params.id), actorOf(req));
      res.json({ ok: true, entry });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تأیید و ثبت مالی مازاد/ضایعات' });
    }
  });

  app.post('/api/erp-ops/waste-surplus/:id/reverse', deps.requireAuth, deps.requireBranchAccess, requireWasteAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const entry = await reverseWasteSurplusEntry(
        branchOf(req),
        periodOf(req),
        String(req.params.id),
        String(req.body?.reason || ''),
        actorOf(req)
      );
      res.json({ ok: true, entry });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در برگشت سند ضایعات' });
    }
  });

  // ==================== 5B. WASTE SALES INVOICES ====================
  app.get('/api/erp-ops/waste-sales', deps.requireAuth, deps.requireBranchAccess, requireWasteAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const invoices = await listWasteSaleInvoices(branchOf(req), periodOf(req));
      res.json({ ok: true, invoices });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت فاکتورهای فروش ضایعات' });
    }
  });

  app.post('/api/erp-ops/waste-sales', deps.requireAuth, deps.requireBranchAccess, requireWasteAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const invoice = await createWasteSaleInvoice(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, invoice });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت فاکتور فروش ضایعات' });
    }
  });

  app.post('/api/erp-ops/waste-sales/:id/reverse', deps.requireAuth, deps.requireBranchAccess, requireWasteAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const invoice = await reverseWasteSaleInvoice(
        branchOf(req),
        periodOf(req),
        String(req.params.id),
        String(req.body?.reason || ''),
        actorOf(req)
      );
      res.json({ ok: true, invoice });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در برگشت فاکتور فروش ضایعات' });
    }
  });

  // ==================== 5C. DAILY PROVISIONAL COGS & MONTHLY CONSOLIDATED CLOSEOUT ====================
  app.get('/api/erp-ops/cogs/daily-ledger', deps.requireAuth, deps.requireBranchAccess, requireCogsOrItemsAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const entries = await listDailyCogsLedger(branchOf(req), periodOf(req), {
        jalaliYear: req.query.jalaliYear ? Number(req.query.jalaliYear) : undefined,
        jalaliMonth: req.query.jalaliMonth ? Number(req.query.jalaliMonth) : undefined,
        costingStatus: req.query.costingStatus ? String(req.query.costingStatus) : undefined,
      });
      res.json({ ok: true, entries });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت دفتر بهای تمام‌شده روزانه' });
    }
  });

  app.get('/api/erp-ops/cogs/monthly-closeouts', deps.requireAuth, deps.requireBranchAccess, requireCogsOrItemsAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const closeouts = await listMonthlyCogsCloseouts(branchOf(req), periodOf(req));
      res.json({ ok: true, closeouts });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت سوابق بستن ماهانه بهای تمام‌شده' });
    }
  });

  app.post('/api/erp-ops/cogs/monthly-close', deps.requireAuth, deps.requireBranchAccess, requireCogsOrItemsAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const closeout = await executeMonthlyCogsCloseout(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, closeout });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در اجرای بستن ماهانه بهای تمام‌شده' });
    }
  });

  app.post('/api/erp-ops/cogs/monthly-closeouts/:id/reverse', deps.requireAuth, deps.requireBranchAccess, requireCogsOrItemsAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const closeout = await reverseMonthlyCogsCloseout(
        branchOf(req),
        periodOf(req),
        String(req.params.id),
        String(req.body?.reason || ''),
        actorOf(req)
      );
      res.json({ ok: true, closeout });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در برگشت سند بستن ماهانه بهای تمام‌شده' });
    }
  });

  // ==================== 5D. ITEM <-> SUB-ITEM CONVERSION AUDIT LOG ====================
  app.get('/api/erp-ops/items/conversion-audit', deps.requireAuth, deps.requireBranchAccess, requireCogsOrItemsAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const audits = await listItemConversionAudits(branchOf(req), periodOf(req));
      res.json({ ok: true, audits });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت سوابق تبدیل کالا' });
    }
  });

  app.post('/api/erp-ops/items/conversion-audit', deps.requireAuth, deps.requireBranchAccess, requireCogsOrItemsAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const audit = await recordItemConversionAudit(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, audit });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت سابقه تبدیل کالا' });
    }
  });

  // ==================== 6. FAST POS & CASH SHIFTS ====================
  app.get('/api/erp-ops/pos/shifts', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const shifts = await listPosShifts(branchOf(req), periodOf(req));
      res.json({ ok: true, shifts });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت شیفت‌های صندوق' });
    }
  });

  app.post('/api/erp-ops/pos/shifts/open', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const shift = await openPosShift(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, shift });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در باز کردن شیفت صندوق' });
    }
  });

  app.post('/api/erp-ops/pos/shifts/:id/payout', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const shift = await recordShiftCashPayout(branchOf(req), periodOf(req), String(req.params.id), req.body || {}, actorOf(req));
      res.json({ ok: true, shift });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت پرداخت نقدی از شیفت صندوق' });
    }
  });

  app.post('/api/erp-ops/pos/shifts/:id/close', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const shift = await closePosShift(branchOf(req), periodOf(req), String(req.params.id), req.body || {}, actorOf(req));
      res.json({ ok: true, shift });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در بستن شیفت صندوق' });
    }
  });

  app.get('/api/erp-ops/pos/quick-items', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await listPosQuickItems(branchOf(req));
      res.json({ ok: true, items });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت کالاهای پرفروش صندوق' });
    }
  });

  app.post('/api/erp-ops/pos/quick-items', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const items = await savePosQuickItems(branchOf(req), Array.isArray(req.body?.items) ? req.body.items : [], actorOf(req));
      res.json({ ok: true, items });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره ترتیب کالاهای پرفروش' });
    }
  });

  app.get('/api/erp-ops/pos/invoices', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const hasPagination = req.query.page !== undefined || req.query.pageSize !== undefined;
      const result = await listPosInvoicesPaged(branchOf(req), periodOf(req), {
        status: req.query.status ? (String(req.query.status) as any) : undefined,
        sourceSystem: req.query.sourceSystem ? (String(req.query.sourceSystem) as any) : undefined,
        shiftId: req.query.shiftId ? String(req.query.shiftId) : undefined,
        saleDate: req.query.saleDate ? String(req.query.saleDate) : undefined,
        fromDate: req.query.fromDate ? String(req.query.fromDate) : undefined,
        toDate: req.query.toDate ? String(req.query.toDate) : undefined,
        month: req.query.month ? String(req.query.month) : undefined,
        year: req.query.year ? String(req.query.year) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
        page: req.query.page ? Number(req.query.page) : 1,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : 100,
        unlimited: !hasPagination && req.query.unlimited === 'true',
        summaryOnly: req.query.summaryOnly === 'true' || req.query.summaryOnly === '1',
        skipCount: req.query.skipCount === 'true' || req.query.skipCount === '1',
      });
      res.json({
        ok: true,
        invoices: result.invoices,
        totalCount: result.totalCount,
        page: result.page,
        pageSize: result.pageSize,
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت فاکتورهای فروش' });
    }
  });

  app.get('/api/erp-ops/pos/invoices/:id', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const invoice = await getPosInvoiceById(branchOf(req), periodOf(req), String(req.params.id));
      if (!invoice) {
        res.status(404).json({ ok: false, error: 'فاکتور فروش یافت نشد.' });
        return;
      }
      res.json({ ok: true, invoice });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت جزئیات فاکتور فروش' });
    }
  });

  app.post('/api/erp-ops/pos/invoices/suspend', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const invoice = await saveSuspendedPosInvoice(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, invoice });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در معلق‌سازی فاکتور' });
    }
  });

  app.post('/api/erp-ops/pos/invoices/finalize', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await finalizePosInvoice(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در نهایی‌سازی فاکتور صندوق' });
    }
  });

  app.post('/api/erp-ops/pos/invoices/:id/reverse', deps.requireAuth, deps.requireBranchAccess, requireVoidReturnPermission, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await voidOrReturnPosInvoice(
        branchOf(req),
        periodOf(req),
        String(req.params.id),
        req.body || {},
        actorOf(req)
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ابطال/مرجوعی فاکتور' });
    }
  });

  app.post('/api/erp-ops/pos/invoices/:id/post-warehouse-cogs', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await postExternalInvoiceWarehouseAndCogs(
        branchOf(req),
        periodOf(req),
        String(req.params.id),
        {
          warehouseId: req.body?.warehouseId ? String(req.body.warehouseId) : undefined,
          allowNegativeOverride: Boolean(req.body?.allowNegativeOverride),
          postCogsGlVoucher: req.body?.postCogsGlVoucher !== false,
        },
        actorOf(req)
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت سند خروج انبار و بهای تمام‌شده' });
    }
  });

  app.post('/api/erp-ops/pos/invoices/:id/post-sale-voucher', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await postExternalInvoiceSaleVoucher(
        branchOf(req),
        periodOf(req),
        String(req.params.id),
        actorOf(req)
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت سند حسابداری فروش' });
    }
  });

  app.post('/api/erp-ops/pos/invoices/:id/link-receipt', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await linkPosInvoiceTreasuryReceipt(
        branchOf(req),
        periodOf(req),
        String(req.params.id),
        {
          treasuryReceiptId: req.body?.treasuryReceiptId ? String(req.body.treasuryReceiptId) : null,
          treasuryReceiptNo: req.body?.treasuryReceiptNo ? String(req.body.treasuryReceiptNo) : null,
        },
        actorOf(req)
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در اتصال دریافت خزانه‌داری به فاکتور' });
    }
  });

  app.post('/api/erp-ops/pos/invoices/rebuild-projections', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const bId = branchOf(req);
      const pId = periodOf(req);
      let syncedOnlineCount = 0;
      try {
        const { syncAllPaidOnlineOrdersToPosInvoices } = await import('./onlineStoreRepo.ts');
        if (typeof syncAllPaidOnlineOrdersToPosInvoices === 'function') {
          const onlineRes = await syncAllPaidOnlineOrdersToPosInvoices(bId, pId, actorOf(req));
          syncedOnlineCount = onlineRes.syncedCount;
        }
      } catch {
        // non-blocking if online store module has no orders
      }
      const stats = await rebuildSalesProjectionsFromPosInvoices(bId, pId, actorOf(req));
      res.json({ ok: true, ...stats, syncedOnlineCount });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در بازسازی آمار یکپارچه فروش و بهای تمام‌شده' });
    }
  });

  app.get('/api/erp-ops/pos/product-sales-projection', deps.requireAuth, deps.requireBranchAccess, requireSalesOrCogsAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const persist = String(req.query.persist || '') === '1' || String(req.query.persist || '') === 'true';
      const result = await computeMonthlyProductSalesFromPosInvoices(branchOf(req), periodOf(req), {
        persist,
        actor: actorOf(req),
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه خلاصه ماهانه فروش از فاکتورهای فروش' });
    }
  });

  app.get('/api/erp-ops/pos/sales-transactions-projection', deps.requireAuth, deps.requireBranchAccess, requireSalesOrCogsAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const year = req.query.year ? Number(req.query.year) : undefined;
      const monthRaw = req.query.month ? String(req.query.month) : undefined;
      const month = monthRaw && monthRaw !== 'ALL' ? Number(monthRaw) : 'ALL';
      const result = await getProjectedSalesTransactionsFromPosInvoices(branchOf(req), periodOf(req), {
        year: Number.isFinite(year) ? year : undefined,
        month: month === 'ALL' || Number.isFinite(month) ? month : 'ALL',
        actor: actorOf(req),
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تراکنش‌های فروش از فاکتورهای فروش' });
    }
  });

  app.get('/api/erp-ops/pos/reports', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const report = await getPosReports(branchOf(req), periodOf(req), {
        fromDate: req.query.fromDate ? String(req.query.fromDate) : undefined,
        toDate: req.query.toDate ? String(req.query.toDate) : undefined,
        month: req.query.month ? String(req.query.month) : undefined,
      });
      res.json({ ok: true, report });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در گزارش‌گیری صندوق فروش' });
    }
  });

  // ==================== 7. COMPREHENSIVE RECONCILIATION & PERSISTED REVIEWS ====================
  app.post('/api/erp-ops/reconciliation/comprehensive', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const report = await getComprehensiveReconciliation(branchOf(req), periodOf(req), req.body?.erpSnapshot || {});
      res.json({ ok: true, report });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه مغایرت‌گیری جامع ERP' });
    }
  });

  app.post('/api/erp-ops/reconciliation/review', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const review = await saveReconciliationReview(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, review });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره وضعیت بررسی مغایرت' });
    }
  });
}
