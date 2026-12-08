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
  createWasteSurplusEntry,
  finalizePosInvoice,
  getComprehensiveReconciliation,
  getInventoryBalances,
  getInventorySettings,
  getPosReports,
  getProductionSalesWasteReconciliation,
  listInventoryMovements,
  listPayrollSettlementLinks,
  listPosInvoices,
  listPosQuickItems,
  listPosShifts,
  listSamanCoaReference,
  listVatChangeAudit,
  listVatItemRules,
  listWasteSurplusEntries,
  openPosShift,
  postInventoryMovement,
  postStockCountAdjustment,
  postWarehouseTransfer,
  recordPayrollSettlementLink,
  saveInventorySettings,
  savePosQuickItems,
  saveSuspendedPosInvoice,
  upsertSamanCoaReferenceBatch,
  upsertVatItemRule,
  voidOrReturnPosInvoice,
} from './erpOperationsRepo.ts';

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
  const branchOf = (req: AuthenticatedRequest): string => req.branchId || deps.extractBranchId(req);
  const periodOf = (req: Request): string => {
    const p = String(req.query.periodId || req.body?.periodId || 'p-default').trim();
    return p || 'p-default';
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

  const requireVoidReturnPermission = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!isAdminUser(req.authUser) && !canApproveAccountingVouchers(req.authUser)) {
      res.status(403).json({ ok: false, error: 'ابطال یا مرجوعی فاکتور نهایی‌شده نیاز به مجوز مدیر یا سرپرست مالی دارد.' });
      return;
    }
    next();
  };

  // ==================== 1. VAT ITEM RULES & AUDIT ====================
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

  // ==================== 2. SAMAN REFERENCE COA (PAGINATED) ====================
  app.get('/api/erp-ops/saman-coa', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = await listSamanCoaReference(branchOf(req), {
        sourceTable: req.query.sourceTable ? (String(req.query.sourceTable) as any) : undefined,
        goroohCode: req.query.goroohCode ? String(req.query.goroohCode) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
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
        entries
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت کدینگ مرجع سامان' });
    }
  });

  // ==================== 3. PAYROLL SETTLEMENT LINKS ====================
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

  // ==================== 4. UNIFIED INVENTORY LEDGER ====================
  app.get('/api/erp-ops/inventory/settings', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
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
  app.get('/api/erp-ops/waste-surplus', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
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

  app.post('/api/erp-ops/waste-surplus', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const result = await createWasteSurplusEntry(branchOf(req), periodOf(req), req.body || {}, actorOf(req));
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت رکورد مازاد/ضایعات' });
    }
  });

  app.post('/api/erp-ops/waste-surplus/:id/approve', deps.requireAuth, deps.requireBranchAccess, requireApprover, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const entry = await approveWasteSurplusEntry(branchOf(req), periodOf(req), String(req.params.id), actorOf(req));
      res.json({ ok: true, entry });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تأیید و ثبت مالی مازاد/ضایعات' });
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
      const invoices = await listPosInvoices(branchOf(req), periodOf(req), {
        status: req.query.status ? (String(req.query.status) as any) : undefined,
        shiftId: req.query.shiftId ? String(req.query.shiftId) : undefined,
        saleDate: req.query.saleDate ? String(req.query.saleDate) : undefined,
        search: req.query.search ? String(req.query.search) : undefined,
      });
      res.json({ ok: true, invoices });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت فاکتورهای صندوق فروش' });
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
      const invoice = await voidOrReturnPosInvoice(
        branchOf(req),
        periodOf(req),
        String(req.params.id),
        req.body || {},
        actorOf(req)
      );
      res.json({ ok: true, invoice });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ابطال/مرجوعی فاکتور' });
    }
  });

  app.get('/api/erp-ops/pos/reports', deps.requireAuth, deps.requireBranchAccess, requirePosAccess, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const report = await getPosReports(branchOf(req), periodOf(req));
      res.json({ ok: true, report });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در گزارش‌گیری صندوق فروش' });
    }
  });

  // ==================== 7. COMPREHENSIVE RECONCILIATION ====================
  app.post('/api/erp-ops/reconciliation/comprehensive', deps.requireAuth, deps.requireBranchAccess, requireAccounting, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const report = await getComprehensiveReconciliation(branchOf(req), periodOf(req), req.body?.erpSnapshot || {});
      res.json({ ok: true, report });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه مغایرت‌گیری جامع ERP' });
    }
  });
}
