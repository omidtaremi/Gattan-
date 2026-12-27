/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Express Routes for ERP Operations Suite (`/api/erp-suite/*`):
 * - Configurable Atomic Document Numbering Series (10 types)
 * - Official Purchase Invoices & Partial/Multi-Stage Physical Goods Receipts
 * - Enhanced Inventory Kardex, FIFO Layers, Controlled Recalculation, Unit Stock Count & Bulk Ops
 * - Real Production Orders, Material Issue/Return, Completion, Previous-Day Sales Suggestions,
 *   Production GL Batches (Daily/Monthly), Period-End COGS Adj & Inventory-GL Reconciliation
 * - Counterparty (Customer & Supplier) Subledger & Control-Account Policies + Audit
 * - Daily Surplus / Returns / Waste Expandable Tree Report
 */

import type { Express, NextFunction, Request, Response } from 'express';
import type { PgUserPublic } from './pgDb.ts';
import {
  canAccessAccountingModule,
  canAccessTab,
  canApproveAccountingVouchers,
  isAdminUser,
  type SystemTabId,
} from '../shared/rbac.ts';
import type { InventoryMovementType, WasteSurplusCategory } from '../shared/erpOperations.ts';
import {
  allocateFormattedDocumentNumber,
  applyClientDocCascadeInPg,
  bulkProcessInventoryMovements,
  bulkProcessPosInvoices,
  bulkProcessPurchaseInvoices,
  completeProductionOrder,
  createProductionOrder,
  createPurchaseInvoice,
  deleteDraftPurchaseInvoice,
  ensureCounterpartySubledger,
  generateSalesBasedProductionDrafts,
  getCoaNumberingConfig,
  getCounterpartySubledgerAudit,
  getDailyWasteSurplusTreeReport,
  getInventoryGlReconciliation,
  getInventoryKardex,
  listCounterpartyPolicies,
  listDocSequenceConfigs,
  listFifoLayers,
  listProductionGlBatches,
  listProductionOrders,
  listPurchaseInvoices,
  listPurchaseReceipts,
  postPeriodEndCogsAdjustment,
  postProductionGlBatch,
  postStockCountWithUnitConversion,
  previewProductionGlBatch,
  purgeFiscalPeriodData,
  recalculateFifoForItem,
  recordProductionConsumption,
  recordProductionReturn,
  recordPurchaseReceipt,
  resequenceCoaCodes,
  resequenceServerDocuments,
  reversePurchaseInvoice,
  rewindDocSequenceOnDelete,
  saveCoaNumberingConfig,
  saveCounterpartyPolicy,
  saveDocSequenceConfig,
  syncAllServerDocSequencesFromLiveData,
  syncClientDocSequenceLastValue,
  updateProductionOrderStatus,
} from './erpSuiteRepo.ts';
import {
  executeCustomerMergeCascade,
  previewCustomerMergeCascade,
} from './customerMergeRepo.ts';

interface AuthenticatedRequest extends Request {
  authUser?: PgUserPublic;
  branchId?: string;
}

export interface ErpSuiteRouteDeps {
  requireAuth: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  requireAdmin: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  requireBranchAccess: (req: AuthenticatedRequest, res: Response, next: NextFunction) => void;
  extractBranchId: (req: Request) => string;
}

function getPeriodId(req: Request): string {
  const p = String(req.query.periodId || req.body?.periodId || 'p-default').trim();
  return p || 'p-default';
}

export function mountErpSuiteRoutes(app: Express, deps: ErpSuiteRouteDeps): void {
  const branchOf = (req: AuthenticatedRequest) => req.branchId || deps.extractBranchId(req);

  const requireApproverOrAdmin = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const u = req.authUser;
    if (!u || (!isAdminUser(u) && !canApproveAccountingVouchers(u))) {
      res.status(403).json({ ok: false, error: 'این عملیات نیازمند مجوز مدیر سیستم یا تاییدکننده حسابداری است.' });
      return;
    }
    next();
  };

  const requirePurchaseAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const u = req.authUser;
    if (
      !u ||
      (!isAdminUser(u) &&
        !canAccessTab(u, 'items') &&
        !canAccessTab(u, 'procurement') &&
        !canAccessTab(u, 'suppliers') &&
        !canAccessAccountingModule(u))
    ) {
      res.status(403).json({ ok: false, error: 'دسترسی به ماژول فاکتور خرید و رسید انبار مجاز نیست.' });
      return;
    }
    next();
  };

  const requireInventoryAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const u = req.authUser;
    if (
      !u ||
      (!isAdminUser(u) &&
        !canAccessTab(u, 'items') &&
        !canAccessTab(u, 'production_planning') &&
        !canAccessTab(u, 'pos') &&
        !canAccessAccountingModule(u))
    ) {
      res.status(403).json({ ok: false, error: 'دسترسی به دفتر انبار و کاردکس مجاز نیست.' });
      return;
    }
    next();
  };

  const requireProductionAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const u = req.authUser;
    if (
      !u ||
      (!isAdminUser(u) &&
        !canAccessTab(u, 'production_planning') &&
        !canAccessTab(u, 'cogs') &&
        !canAccessAccountingModule(u))
    ) {
      res.status(403).json({ ok: false, error: 'دسترسی به سفارش‌های تولید و اجرای تولید مجاز نیست.' });
      return;
    }
    next();
  };

  const requireCounterpartyAccess = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const u = req.authUser;
    if (
      !u ||
      (!isAdminUser(u) &&
        !canAccessTab(u, 'customers') &&
        !canAccessTab(u, 'suppliers') &&
        !canAccessTab(u, 'items') &&
        !canAccessTab(u, 'pos') &&
        !canAccessAccountingModule(u))
    ) {
      res.status(403).json({ ok: false, error: 'دسترسی به تنظیمات تفصیلی طرف‌حساب‌ها مجاز نیست.' });
      return;
    }
    next();
  };

  // ==================== 1. DOCUMENT NUMBERING CONFIGS ====================
  app.get(
    '/api/erp-suite/doc-sequences',
    deps.requireAuth,
    deps.requireBranchAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const configs = await listDocSequenceConfigs(branchOf(req), getPeriodId(req));
        res.json({ ok: true, configs });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات شماره‌گذاری' });
      }
    }
  );

  app.post(
    '/api/erp-suite/doc-sequences',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const config = await saveDocSequenceConfig(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, config });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات شماره‌گذاری' });
      }
    }
  );

  app.post(
    '/api/erp-suite/doc-sequences/resequence',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await resequenceServerDocuments(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در مرتب‌سازی شماره اسناد' });
      }
    }
  );

  app.post(
    '/api/erp-suite/doc-sequences/sync-last-value',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const config = await syncClientDocSequenceLastValue(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, config });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در همگام‌سازی شمارنده اسناد' });
      }
    }
  );

  app.post(
    '/api/erp-suite/doc-sequences/rewind-on-delete',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const config = await rewindDocSequenceOnDelete(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, config });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در بازتنظیم شمارنده پس از حذف سند' });
      }
    }
  );

  app.post(
    '/api/erp-suite/doc-sequences/client-cascade',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await applyClientDocCascadeInPg(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در اصلاح ارجاعات سروری اسناد پایه' });
      }
    }
  );

  app.post(
    '/api/erp-suite/doc-sequences/sync-all-from-data',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await syncAllServerDocSequencesFromLiveData(branchOf(req), getPeriodId(req), req.authUser!);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در همگام‌سازی شمارنده‌ها با اسناد واقعی' });
      }
    }
  );

  app.post(
    '/api/erp-suite/doc-sequences/next',
    deps.requireAuth,
    deps.requireBranchAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const user = req.authUser;
        if (!user || !user.isActive) {
          res.status(403).json({ ok: false, error: 'دسترسی به تخصیص شماره سند مجاز نیست.' });
          return;
        }
        const docType = String(req.body?.docType || '').trim();
        if (!docType) {
          res.status(400).json({ ok: false, error: 'نوع سند (docType) الزامی است.' });
          return;
        }
        const allowedTabsByDocType: Record<string, SystemTabId[]> = {
          sale_invoice: ['pos', 'sales', 'sepidar_pos'],
          online_order: ['online_store', 'sales', 'pos'],
          customer_order: ['sales', 'customers', 'production_planning'],
          purchase_invoice: ['items', 'procurement', 'suppliers'],
          purchase_receipt: ['items', 'procurement', 'suppliers'],
          procurement_order: ['procurement', 'items', 'suppliers'],
          inventory_issue: ['items', 'production_planning', 'procurement'],
          warehouse_transfer: ['items', 'procurement'],
          production_order: ['production_planning', 'items'],
          production_receipt: ['production_planning', 'items'],
          daily_production_order: ['production_planning'],
          stock_count: ['items', 'production_planning'],
          stock_count_audit: ['items', 'production_planning'],
          waste_surplus: ['items', 'production_planning', 'daily_waste_surplus', 'pos', 'sales'],
          waste_sale_invoice: ['items', 'sales', 'production_planning', 'daily_waste_surplus'],
          journal_voucher: ['accounting'],
          expense_voucher: ['accounting', 'expenses', 'treasury'],
          monthly_cogs_closeout: ['accounting', 'cogs'],
          treasury_receipt: ['treasury', 'pos', 'sales'],
          treasury_payment: ['treasury', 'suppliers', 'procurement'],
          treasury_barter: ['treasury'],
          treasury_barter_contract: ['treasury'],
          treasury_settlement: ['treasury', 'sales', 'suppliers'],
          treasury_shift_closeout: ['treasury', 'pos', 'sales'],
          treasury_cash_drawer: ['treasury', 'pos', 'sales'],
          treasury_cashier: ['treasury', 'pos', 'sales'],
          personnel_code: ['payroll'],
          personnel_settlement: ['payroll', 'treasury'],
          item_catalog: ['items', 'procurement'],
          product_catalog: ['items', 'sales', 'pos', 'digital_menu', 'online_store'],
          customer_profile: ['customers', 'sales', 'pos'],
          supplier_profile: ['suppliers', 'procurement'],
        };
        const tabs = allowedTabsByDocType[docType];
        if (!tabs) {
          res.status(400).json({ ok: false, error: 'نوع سند (docType) نامعتبر است.' });
          return;
        }
        const authorized =
          isAdminUser(user) ||
          canApproveAccountingVouchers(user) ||
          (tabs.includes('accounting') && canAccessAccountingModule(user)) ||
          tabs.some((tab) => canAccessTab(user, tab));
        if (!authorized) {
          res.status(403).json({ ok: false, error: 'شما مجوز تخصیص شماره برای این نوع سند را ندارید.' });
          return;
        }
        const minFloor = Number(req.body?.minFloor || 0);
        const allocated = await allocateFormattedDocumentNumber(
          branchOf(req),
          getPeriodId(req),
          docType as any,
          undefined,
          Number.isFinite(minFloor) && minFloor > 0 ? Math.floor(minFloor) : undefined
        );
        res.json({ ok: true, docNo: allocated.docNo, seqNumber: allocated.seqNumber });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تخصیص شماره سند بعدی' });
      }
    }
  );

  // ==================== 1b. CHART OF ACCOUNTS (کل / معین / تفصیلی) NUMBERING ====================
  app.get(
    '/api/erp-suite/coa-numbering',
    deps.requireAuth,
    deps.requireBranchAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const config = await getCoaNumberingConfig(branchOf(req));
        res.json({ ok: true, config });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات شماره‌گذاری کدینگ حسابداری' });
      }
    }
  );

  app.post(
    '/api/erp-suite/coa-numbering',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const config = await saveCoaNumberingConfig(branchOf(req), req.body || {}, req.authUser!);
        res.json({ ok: true, config });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات شماره‌گذاری کدینگ حسابداری' });
      }
    }
  );

  app.post(
    '/api/erp-suite/coa-numbering/resequence',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await resequenceCoaCodes(branchOf(req), req.body || {}, req.authUser!);
        res.json({ ok: true, result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در مرتب‌سازی کدهای کدینگ حسابداری' });
      }
    }
  );

  // ==================== 2. PURCHASE INVOICES & PHYSICAL RECEIPTS ====================
  app.get(
    '/api/erp-suite/purchases',
    deps.requireAuth,
    deps.requireBranchAccess,
    requirePurchaseAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const invoices = await listPurchaseInvoices(branchOf(req), getPeriodId(req), {
          status: req.query.status ? String(req.query.status) : undefined,
          supplierId: req.query.supplierId ? String(req.query.supplierId) : undefined,
          dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
          dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
          search: req.query.search ? String(req.query.search) : undefined,
        });
        res.json({ ok: true, invoices });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت لیست فاکتورهای خرید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/purchases',
    deps.requireAuth,
    deps.requireBranchAccess,
    requirePurchaseAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await createPurchaseInvoice(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت فاکتور خرید' });
      }
    }
  );

  app.delete(
    '/api/erp-suite/purchases/:id',
    deps.requireAuth,
    deps.requireBranchAccess,
    requirePurchaseAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await deleteDraftPurchaseInvoice(branchOf(req), getPeriodId(req), req.params.id, req.authUser!);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف پیش‌نویس فاکتور خرید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/purchases/:id/reverse',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const invoice = await reversePurchaseInvoice(
          branchOf(req),
          getPeriodId(req),
          req.params.id,
          String(req.body?.reason || ''),
          req.body?.reversalDate ? String(req.body.reversalDate) : undefined,
          req.authUser!
        );
        res.json({ ok: true, invoice });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در برگشت فاکتور خرید' });
      }
    }
  );

  app.get(
    '/api/erp-suite/purchase-receipts',
    deps.requireAuth,
    deps.requireBranchAccess,
    requirePurchaseAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const receipts = await listPurchaseReceipts(
          branchOf(req),
          getPeriodId(req),
          req.query.purchaseInvoiceId ? String(req.query.purchaseInvoiceId) : undefined
        );
        res.json({ ok: true, receipts });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت رسیدهای انبار' });
      }
    }
  );

  app.post(
    '/api/erp-suite/purchase-receipts',
    deps.requireAuth,
    deps.requireBranchAccess,
    requirePurchaseAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await recordPurchaseReceipt(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت رسید انبار' });
      }
    }
  );

  // ==================== 3. KARDEX, FIFO LAYERS, STOCK COUNT & BULK MOVEMENTS ====================
  app.get(
    '/api/erp-suite/inventory/kardex',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireInventoryAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const data = await getInventoryKardex(branchOf(req), getPeriodId(req), {
          itemKind: req.query.itemKind === 'item' || req.query.itemKind === 'product' ? req.query.itemKind : undefined,
          itemId: req.query.itemId ? String(req.query.itemId) : undefined,
          warehouseId: req.query.warehouseId ? String(req.query.warehouseId) : undefined,
          movementType: req.query.movementType ? (String(req.query.movementType) as InventoryMovementType) : undefined,
          dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
          dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
          asOfDate: req.query.asOfDate ? String(req.query.asOfDate) : undefined,
          docNo: req.query.docNo ? String(req.query.docNo) : undefined,
          createdBy: req.query.createdBy ? String(req.query.createdBy) : undefined,
        });
        res.json({ ok: true, ...data });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت کاردکس انبار' });
      }
    }
  );

  app.get(
    '/api/erp-suite/inventory/fifo-layers',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireInventoryAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const layers = await listFifoLayers(branchOf(req), getPeriodId(req), {
          itemKind: req.query.itemKind === 'item' || req.query.itemKind === 'product' ? req.query.itemKind : undefined,
          itemId: req.query.itemId ? String(req.query.itemId) : undefined,
          warehouseId: req.query.warehouseId ? String(req.query.warehouseId) : undefined,
          onlyOpen: req.query.onlyOpen === 'true',
        });
        res.json({ ok: true, layers });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت لایه‌های FIFO' });
      }
    }
  );

  app.post(
    '/api/erp-suite/inventory/fifo-recalculate',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await recalculateFifoForItem(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در بازمحاسبه لایه‌های FIFO' });
      }
    }
  );

  app.post(
    '/api/erp-suite/inventory/stock-count-unit',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await postStockCountWithUnitConversion(
          branchOf(req),
          getPeriodId(req),
          req.body || {},
          req.authUser!
        );
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت تعدیل انبارگردانی' });
      }
    }
  );

  app.post(
    '/api/erp-suite/inventory/bulk',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const report = await bulkProcessInventoryMovements(
          branchOf(req),
          getPeriodId(req),
          req.body || {},
          req.authUser!
        );
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در عملیات گروهی انبار' });
      }
    }
  );

  app.post(
    '/api/erp-suite/purchases/bulk',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const report = await bulkProcessPurchaseInvoices(
          branchOf(req),
          getPeriodId(req),
          req.body || {},
          req.authUser!
        );
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در عملیات گروهی فاکتور خرید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/pos/bulk',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const report = await bulkProcessPosInvoices(
          branchOf(req),
          getPeriodId(req),
          req.body || {},
          req.authUser!
        );
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در عملیات گروهی فاکتورهای فروش صندوق' });
      }
    }
  );

  app.post(
    '/api/erp-suite/inventory/cogs-adjustment',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const voucher = await postPeriodEndCogsAdjustment(
          branchOf(req),
          getPeriodId(req),
          req.body || {},
          req.authUser!
        );
        res.json({ ok: true, voucher });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت تعدیل بهای تمام‌شده پایان دوره' });
      }
    }
  );

  app.get(
    '/api/erp-suite/inventory/gl-reconciliation',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireInventoryAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const reconciliation = await getInventoryGlReconciliation(
          branchOf(req),
          getPeriodId(req),
          req.query.asOfDate ? String(req.query.asOfDate) : undefined
        );
        res.json({ ok: true, reconciliation });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تطبیق انبار با دفترکل' });
      }
    }
  );

  // ==================== 4. REAL PRODUCTION ORDERS, EXECUTION & GL BATCHES ====================
  app.get(
    '/api/erp-suite/production/orders',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireProductionAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const orders = await listProductionOrders(branchOf(req), getPeriodId(req), {
          status: req.query.status ? String(req.query.status) : undefined,
          productId: req.query.productId ? String(req.query.productId) : undefined,
          dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
          dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
        });
        res.json({ ok: true, orders });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت سفارش‌های تولید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/production/orders',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireProductionAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await createProductionOrder(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ایجاد سفارش تولید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/production/orders/:id/status',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireProductionAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const order = await updateProductionOrderStatus(
          branchOf(req),
          getPeriodId(req),
          req.params.id,
          req.body?.status,
          req.body?.note,
          req.authUser!
        );
        res.json({ ok: true, order });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تغییر وضعیت سفارش تولید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/production/orders/:id/consume',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireProductionAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const order = await recordProductionConsumption(
          branchOf(req),
          getPeriodId(req),
          req.params.id,
          req.body || {},
          req.authUser!
        );
        res.json({ ok: true, order });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت مصرف مواد تولید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/production/orders/:id/return',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireProductionAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const order = await recordProductionReturn(
          branchOf(req),
          getPeriodId(req),
          req.params.id,
          req.body || {},
          req.authUser!
        );
        res.json({ ok: true, order });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در برگشت مواد مصرف‌نشده' });
      }
    }
  );

  app.post(
    '/api/erp-suite/production/orders/:id/complete',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireProductionAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const order = await completeProductionOrder(
          branchOf(req),
          getPeriodId(req),
          req.params.id,
          req.body || {},
          req.authUser!
        );
        res.json({ ok: true, order });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تکمیل سفارش تولید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/production/suggestions',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireProductionAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await generateSalesBasedProductionDrafts(
          branchOf(req),
          getPeriodId(req),
          req.body || {},
          req.authUser!
        );
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه پیشنهاد تولید روز بعد' });
      }
    }
  );

  app.get(
    '/api/erp-suite/production/gl-batches',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireProductionAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const batches = await listProductionGlBatches(branchOf(req), getPeriodId(req));
        res.json({ ok: true, batches });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت دسته‌های اسناد تولید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/production/gl-batches/preview',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireProductionAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const preview = await previewProductionGlBatch(branchOf(req), getPeriodId(req), req.body || {});
        res.json({ ok: true, preview });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در پیش‌نمایش سند تجمیعی تولید' });
      }
    }
  );

  app.post(
    '/api/erp-suite/production/gl-batches/post',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const batch = await postProductionGlBatch(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, batch });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت سند تجمیعی تولید' });
      }
    }
  );

  // ==================== 5. COUNTERPARTY SUBLEDGER POLICIES & AUDIT ====================
  app.get(
    '/api/erp-suite/counterparty-policies',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireCounterpartyAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const policies = await listCounterpartyPolicies(branchOf(req));
        res.json({ ok: true, policies });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت سیاست‌های تفصیلی طرف‌حساب' });
      }
    }
  );

  app.post(
    '/api/erp-suite/counterparty-policies',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const policy = await saveCounterpartyPolicy(branchOf(req), getPeriodId(req), req.body || {}, req.authUser!);
        res.json({ ok: true, policy });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره سیاست تفصیلی طرف‌حساب' });
      }
    }
  );

  app.post(
    '/api/erp-suite/counterparty-subledger/ensure',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireCounterpartyAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await ensureCounterpartySubledger(branchOf(req), req.body || {}, req.authUser!);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ایجاد/اتصال حساب تفصیلی طرف‌حساب' });
      }
    }
  );

  app.post(
    '/api/erp-suite/counterparty-subledger/audit',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireCounterpartyAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const audit = await getCounterpartySubledgerAudit(branchOf(req), req.body || {});
        res.json({ ok: true, audit });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در گزارش ممیزی تفصیلی طرف‌حساب‌ها' });
      }
    }
  );

  // ==================== 6. DAILY WASTE / SURPLUS / RETURNS TREE REPORT ====================
  app.get(
    '/api/erp-suite/waste-surplus/daily-tree',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireInventoryAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const report = await getDailyWasteSurplusTreeReport(branchOf(req), getPeriodId(req), {
          dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : undefined,
          dateTo: req.query.dateTo ? String(req.query.dateTo) : undefined,
          departmentId: req.query.departmentId ? String(req.query.departmentId) : undefined,
          itemId: req.query.itemId ? String(req.query.itemId) : undefined,
          status: req.query.status ? String(req.query.status) : undefined,
          category: req.query.category ? (String(req.query.category) as WasteSurplusCategory) : '',
        });
        res.json({ ok: true, report });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت گزارش روزانه مازاد، برگشتی و ضایعات' });
      }
    }
  );

  // ==================== 7. FULL FISCAL PERIOD CASCADE PURGE ====================
  app.delete(
    '/api/erp-suite/periods/:periodId/purge',
    deps.requireAuth,
    deps.requireBranchAccess,
    (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      if (!req.authUser || !isAdminUser(req.authUser)) {
        res.status(403).json({ ok: false, error: 'پاکسازی کامل دوره مالی فقط برای مدیر سیستم مجاز است.' });
        return;
      }
      next();
    },
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await purgeFiscalPeriodData(branchOf(req), req.params.periodId, req.authUser!);
        res.json({ ok: true, ...result });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در پاکسازی کامل اطلاعات دوره مالی در سرور' });
      }
    }
  );

  // ==================== 8. CUSTOMER DUPLICATE MERGE PREVIEW & CASCADE ====================
  app.post(
    '/api/erp-suite/customers/duplicate-merge/preview',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireCounterpartyAccess,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const preview = await previewCustomerMergeCascade(branchOf(req), getPeriodId(req), {
          survivorCustomer: req.body?.survivorCustomer,
          duplicateIds: Array.isArray(req.body?.duplicateIds) ? req.body.duplicateIds : [],
        });
        res.json({ ok: true, preview });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در پیش‌نمایش اثر ادغام مشتریان تکراری' });
      }
    }
  );

  app.post(
    '/api/erp-suite/customers/duplicate-merge/execute',
    deps.requireAuth,
    deps.requireBranchAccess,
    requireApproverOrAdmin,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await executeCustomerMergeCascade(
          branchOf(req),
          getPeriodId(req),
          {
            survivorCustomer: req.body?.survivorCustomer,
            duplicateIds: Array.isArray(req.body?.duplicateIds) ? req.body.duplicateIds : [],
            baseVersions: req.body?.baseVersions,
          },
          req.authUser!,
          req.ip
        );
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در یکپارچه‌سازی مشتریان تکراری' });
      }
    }
  );
}
