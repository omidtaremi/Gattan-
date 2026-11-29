/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Express Router for Gatan Online Storefront, Order Management,
 * Iranian Payment Gateways, Delivery/Courier, Unified CRM & SMS Panel.
 */

import type { Express, Request, Response, NextFunction } from 'express';
import {
  canAccessSubTabOrModule,
  canAccessTab,
  canConfirmOnlinePayment,
  canExportCrmData,
  canManageOnlineStoreSettings,
  canManageSmsAndCampaigns,
} from '../shared/rbac.ts';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';
import { isPostgresModeActive, resolveBranchRecord, type PgUserPublic } from './pgDb.ts';
import { broadcastBranchUpdate } from './realtimeHub.ts';
import { enqueuePrintJob } from './printQueue.ts';
import {
  assignOnlineOrderDelivery,
  buildOnlineOrderReceiptHtml,
  buildOnlineOrderWorkshopHtml,
  buildPublicShopCatalog,
  confirmPosOrInPersonPayment,
  createCrmFollowup,
  createOnlineOrder,
  getBranchStoreSettings,
  getOnlineOrderDetail,
  getPaymentGatewayPublicConfigs,
  getSmsPublicConfig,
  getUnifiedCrmData,
  handleGatewayCallback,
  initiateOrderGatewayPayment,
  linkOnlineOrderToProductionOrder,
  listOnlineOrders,
  listOnlineProductInventory,
  listPaymentTransactions,
  listSmsLogsAndCampaigns,
  listSmsTemplates,
  resetDailyOnlineInventory,
  resolveCrmFollowup,
  runPromotionalSmsCampaign,
  saveBranchStoreSettings,
  savePaymentGatewayConfig,
  saveSmsConfig,
  saveSmsTemplate,
  sendTestSmsMessage,
  trackPublicOnlineOrder,
  updateCrmCustomerExtension,
  updateOnlineOrderStatus,
  upsertOnlineProductInventory,
  writeOnlineAuditLog,
} from './onlineStoreRepo.ts';
import type { OnlineOrderStatus, PaymentGatewayProvider } from '../shared/onlineStore.ts';

interface AuthReq extends Request {
  authUser?: PgUserPublic;
  authToken?: string;
  branchId?: string;
}

const isProductionEnv =
  process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';

// Simple in-memory sliding-window Rate Limiter for public & SMS endpoints
function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    const fwd = req.headers['x-forwarded-for'];
    const ip =
      (typeof fwd === 'string' && fwd.split(',')[0]?.trim()) ||
      req.socket?.remoteAddress ||
      'unknown';
    const key = `${ip}:${req.path}`;
    const now = Date.now();
    const arr = (buckets.get(key) || []).filter((ts) => now - ts < windowMs);
    if (arr.length >= maxRequests) {
      res.status(429).json({
        ok: false,
        error: 'تعداد درخواست‌های شما بیش از حد مجاز است. لطفاً کمی بعد دوباره تلاش کنید.',
      });
      return;
    }
    arr.push(now);
    buckets.set(key, arr);
    if (buckets.size > 5000) {
      buckets.clear();
    }
    next();
  };
}

function getRequestOrigin(req: Request): string {
  const configured = String(process.env.ONLINE_STORE_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || '';
}

export function mountOnlineStoreRoutes(
  app: Express,
  deps: {
    requireAuth: (req: AuthReq, res: Response, next: NextFunction) => Promise<void>;
    requireBranchAccess: (req: AuthReq, res: Response, next: NextFunction) => void;
    extractBranchId: (req: Request) => string;
  }
): void {
  const { requireAuth, requireBranchAccess, extractBranchId } = deps;

  /**
   * Dual-mode staff guard:
   * - In PostgreSQL mode: enforces full requireAuth + requireBranchAccess + RBAC check.
   * - In non-production local dev preview (without PG): allows preview testing seamlessly.
   * - In production without PG: blocks with 503.
   */
  const requireStaffPermission = (
    checker: (user: PgUserPublic | undefined) => boolean,
    deniedMessage: string
  ) => {
    return async (req: AuthReq, res: Response, next: NextFunction): Promise<void> => {
      req.branchId = extractBranchId(req);
      if (!isPostgresModeActive()) {
        if (isProductionEnv) {
          res.status(503).json({ ok: false, error: 'پایگاه داده PostgreSQL در محیط عملیاتی متصل نیست.' });
          return;
        }
        req.authUser = {
          id: 'dev-preview',
          username: 'admin',
          fullName: 'مدیر پیش‌نمایش',
          name: 'مدیر پیش‌نمایش',
          role: 'مدیر ارشد',
          permissions: ['*'],
          allowedBranches: ['*'],
          is2FA: false,
          isActive: true,
        };
        next();
        return;
      }

      await requireAuth(req, res, () => {
        requireBranchAccess(req, res, () => {
          if (!checker(req.authUser)) {
            res.status(403).json({ ok: false, error: deniedMessage });
            return;
          }
          next();
        });
      });
    };
  };

  const publicOrderLimiter = createRateLimiter(15, 60_000);
  const publicTrackLimiter = createRateLimiter(25, 60_000);
  const publicCallbackLimiter = createRateLimiter(40, 60_000);
  const smsSendLimiter = createRateLimiter(10, 60_000);

  // ==========================================================================
  // A. PUBLIC STOREFRONT ENDPOINTS (/api/shop/*)
  // ==========================================================================

  app.get('/api/shop/catalog', async (req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const branchParam =
        typeof req.query.branch === 'string' && req.query.branch.trim()
          ? req.query.branch.trim()
          : undefined;
      const catalog = await buildPublicShopCatalog(branchParam);
      res.json({ ok: true, mode: isPostgresModeActive() ? 'postgres' : 'local', catalog });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در بارگذاری فروشگاه آنلاین' });
    }
  });

  app.post('/api/shop/orders', publicOrderLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const result = await createOnlineOrder({
        branchIdOrSlug: body.branchId || body.branchSlug || undefined,
        idempotencyKey: body.idempotencyKey,
        customerName: body.customerName,
        customerMobile: body.customerMobile,
        fulfillmentType: body.fulfillmentType,
        paymentMethod: body.paymentMethod,
        deliveryZoneId: body.deliveryZoneId,
        deliveryAddress: body.deliveryAddress,
        deliveryNotes: body.deliveryNotes,
        requestedSlot: body.requestedSlot,
        marketingSmsOptIn: body.marketingSmsOptIn,
        items: Array.isArray(body.items) ? body.items : [],
        fallbackErpData: !isPostgresModeActive() && !isProductionEnv ? body.fallbackErpData : undefined,
        publicOriginUrl: getRequestOrigin(req),
      });

      broadcastBranchUpdate(result.order.branchId, {
        type: 'online_order_created',
        keys: ['online_orders'],
        orderCode: result.order.publicOrderCode,
        actorUsername: result.order.customerName,
      });

      await writeOnlineAuditLog(
        result.order.branchId,
        null,
        'online_order_created',
        {
          orderId: result.order.id,
          orderCode: result.order.publicOrderCode,
          totalRial: result.order.totalRial,
          paymentMethod: result.order.paymentMethod,
        },
        getClientIp(req)
      );

      res.status(201).json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت سفارش آنلاین' });
    }
  });

  app.get('/api/shop/orders/track', publicTrackLimiter, async (req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const code = String(req.query.code || '').trim();
      const token = String(req.query.token || '').trim();
      const mobileLast4 = String(req.query.mobileLast4 || '').trim();
      const branch = String(req.query.branch || '').trim() || undefined;

      if (!code || (!token && !mobileLast4)) {
        res.status(400).json({
          ok: false,
          error: 'کد سفارش و توکن پیگیری (یا ۴ رقم آخر موبایل) الزامی است.',
        });
        return;
      }

      const order = await trackPublicOnlineOrder({
        branchIdOrSlug: branch,
        code,
        token: token || undefined,
        mobileLast4: mobileLast4 || undefined,
      });

      if (!order) {
        res.status(404).json({ ok: false, error: 'سفارشی با این مشخصات یافت نشد.' });
        return;
      }

      res.json({ ok: true, order });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در پیگیری سفارش' });
    }
  });

  app.post('/api/shop/payments/initiate', publicOrderLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const provider = body.provider as PaymentGatewayProvider;
      if (provider !== 'zarinpal' && provider !== 'idpay') {
        res.status(400).json({ ok: false, error: 'درگاه پرداخت نامعتبر است.' });
        return;
      }
      const branchId = String(body.branchId || DEFAULT_BRANCH_ID);
      const orderId = String(body.orderId || '');
      const trackingToken = String(body.trackingToken || '');
      const result = await initiateOrderGatewayPayment(
        branchId,
        orderId,
        provider,
        getRequestOrigin(req),
        trackingToken
      );
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در شروع پرداخت آنلاین' });
    }
  });

  const handlePaymentCallbackRoute = async (req: Request, res: Response) => {
    try {
      const provider = req.params.provider as PaymentGatewayProvider;
      if (provider !== 'zarinpal' && provider !== 'idpay') {
        res.status(400).send('Invalid payment gateway provider');
        return;
      }
      const branchId = String(req.query.branch || DEFAULT_BRANCH_ID);
      const txId = String(req.query.tx || '');
      const token = String(req.query.token || '');

      const authority =
        provider === 'zarinpal'
          ? String(req.query.Authority || req.body?.Authority || '')
          : String(req.body?.id || req.query.id || '');
      const gatewayStatus =
        provider === 'zarinpal'
          ? String(req.query.Status || req.body?.Status || '')
          : String(req.body?.status || req.query.status || '');

      const result = await handleGatewayCallback({
        branchId,
        provider,
        txId,
        authority,
        gatewayStatus,
      });

      if (result.ok && result.orderCode) {
        broadcastBranchUpdate(branchId, {
          type: 'online_order_updated',
          keys: ['online_orders'],
          orderCode: result.orderCode,
          actorUsername: `gateway:${provider}`,
        });
      }

      const qs = new URLSearchParams();
      if (result.orderCode) qs.set('code', result.orderCode);
      if (token) qs.set('token', token);
      qs.set('payment', result.ok ? 'success' : 'failed');
      if (result.refId) qs.set('ref', result.refId);
      qs.set('msg', result.message);

      res.redirect(302, `/shop/track?${qs.toString()}`);
    } catch (err: any) {
      res.redirect(
        302,
        `/shop/track?payment=failed&msg=${encodeURIComponent(err?.message || 'خطا در بررسی بازگشت درگاه')}`
      );
    }
  };

  app.get('/api/shop/payments/callback/:provider', publicCallbackLimiter, handlePaymentCallbackRoute);
  app.post('/api/shop/payments/callback/:provider', publicCallbackLimiter, handlePaymentCallbackRoute);

  // ==========================================================================
  // B. ONLINE STORE ERP ADMIN ENDPOINTS (/api/online-store/*)
  // ==========================================================================

  const requireOnlineStoreView = requireStaffPermission(
    (u) => canAccessTab(u, 'online_store'),
    'شما مجوز دسترسی به بخش فروشگاه آنلاین را ندارید.'
  );

  const requireOnlineOrdersAccess = requireStaffPermission(
    (u) => canAccessSubTabOrModule(u, 'online_store', 'orders'),
    'شما مجوز مدیریت سفارش‌های آنلاین را ندارید.'
  );

  const requireOnlineInventoryAccess = requireStaffPermission(
    (u) => canAccessSubTabOrModule(u, 'online_store', 'inventory'),
    'شما مجوز مدیریت موجودی آنلاین را ندارید.'
  );

  const requireOnlineSettingsAccess = requireStaffPermission(
    (u) => canManageOnlineStoreSettings(u),
    'شما مجوز ویرایش تنظیمات فروشگاه آنلاین یا درگاه پرداخت را ندارید.'
  );

  const requireOnlinePaymentConfirm = requireStaffPermission(
    (u) => canConfirmOnlinePayment(u),
    'شما مجوز تأیید پرداخت سفارش‌های آنلاین را ندارید.'
  );

  app.get('/api/online-store/settings', requireOnlineStoreView, async (req: AuthReq, res: Response) => {
    try {
      const settings = await getBranchStoreSettings(req.branchId);
      res.json({ ok: true, settings });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات فروشگاه' });
    }
  });

  app.put('/api/online-store/settings', requireOnlineSettingsAccess, async (req: AuthReq, res: Response) => {
    try {
      const settings = await saveBranchStoreSettings(
        req.branchId || DEFAULT_BRANCH_ID,
        req.body || {},
        req.authUser?.username || 'staff'
      );
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'online_store_settings_updated',
        { enabled: settings.enabled, acceptingOrders: settings.acceptingOrders },
        getClientIp(req)
      );
      res.json({ ok: true, settings });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات فروشگاه' });
    }
  });

  app.get('/api/online-store/inventory', requireOnlineStoreView, async (req: AuthReq, res: Response) => {
    try {
      const items = await listOnlineProductInventory(req.branchId);
      res.json({ ok: true, items });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت موجودی آنلاین' });
    }
  });

  app.put('/api/online-store/inventory/:productId', requireOnlineInventoryAccess, async (req: AuthReq, res: Response) => {
    try {
      const item = await upsertOnlineProductInventory(req.branchId || DEFAULT_BRANCH_ID, {
        ...(req.body || {}),
        productId: req.params.productId,
      });
      res.json({ ok: true, item });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره موجودی محصول' });
    }
  });

  app.post('/api/online-store/inventory/reset-daily', requireOnlineInventoryAccess, async (req: AuthReq, res: Response) => {
    try {
      const result = await resetDailyOnlineInventory(req.branchId || DEFAULT_BRANCH_ID);
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'online_inventory_daily_reset',
        result,
        getClientIp(req)
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در بازنشانی سقف روزانه' });
    }
  });

  app.get('/api/online-store/orders', requireOnlineStoreView, async (req: AuthReq, res: Response) => {
    try {
      const orders = await listOnlineOrders(req.branchId || DEFAULT_BRANCH_ID, {
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        paymentStatus: typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        limit: Number(req.query.limit || 100),
      });
      res.json({ ok: true, orders });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت سفارش‌های آنلاین' });
    }
  });

  app.get('/api/online-store/orders/:id', requireOnlineStoreView, async (req: AuthReq, res: Response) => {
    try {
      const order = await getOnlineOrderDetail(req.branchId || DEFAULT_BRANCH_ID, req.params.id);
      if (!order) {
        res.status(404).json({ ok: false, error: 'سفارش یافت نشد.' });
        return;
      }
      res.json({ ok: true, order });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت جزئیات سفارش' });
    }
  });

  app.patch('/api/online-store/orders/:id/status', requireOnlineOrdersAccess, async (req: AuthReq, res: Response) => {
    try {
      const status = String(req.body?.status || '') as OnlineOrderStatus;
      const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
      const order = await updateOnlineOrderStatus(
        req.branchId || DEFAULT_BRANCH_ID,
        req.params.id,
        status,
        req.authUser?.fullName || req.authUser?.username || 'پرسنل',
        note
      );
      broadcastBranchUpdate(req.branchId, {
        type: 'online_order_updated',
        keys: ['online_orders'],
        orderCode: order.publicOrderCode,
        actorUsername: req.authUser?.username,
      });
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'online_order_status_updated',
        { orderId: order.id, orderCode: order.publicOrderCode, status, note },
        getClientIp(req)
      );
      res.json({ ok: true, order });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تغییر وضعیت سفارش' });
    }
  });

  app.post('/api/online-store/orders/:id/assign-delivery', requireOnlineOrdersAccess, async (req: AuthReq, res: Response) => {
    try {
      const order = await assignOnlineOrderDelivery(
        req.branchId || DEFAULT_BRANCH_ID,
        req.params.id,
        req.body || {},
        req.authUser?.fullName || req.authUser?.username || 'پرسنل'
      );
      broadcastBranchUpdate(req.branchId, {
        type: 'online_order_updated',
        keys: ['online_orders'],
        orderCode: order.publicOrderCode,
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, order });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تخصیص پیک' });
    }
  });

  app.post('/api/online-store/orders/:id/confirm-pos-payment', requireOnlinePaymentConfirm, async (req: AuthReq, res: Response) => {
    try {
      const order = await confirmPosOrInPersonPayment(
        req.branchId || DEFAULT_BRANCH_ID,
        req.params.id,
        {
          posTerminalId: req.body?.posTerminalId,
          posTerminalName: req.body?.posTerminalName,
          posRrn: req.body?.posRrn,
          paymentChannel: req.body?.paymentChannel === 'cash' ? 'cash' : 'pos',
          note: req.body?.note,
        },
        req.authUser?.fullName || req.authUser?.username || 'صندوق‌دار'
      );
      broadcastBranchUpdate(req.branchId, {
        type: 'online_order_updated',
        keys: ['online_orders', 'treasuryReceipts'],
        orderCode: order.publicOrderCode,
        actorUsername: req.authUser?.username,
      });
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'online_order_pos_confirmed',
        {
          orderId: order.id,
          orderCode: order.publicOrderCode,
          posTerminalId: req.body?.posTerminalId,
          posRrn: req.body?.posRrn,
        },
        getClientIp(req)
      );
      res.json({ ok: true, order });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تأیید پرداخت کارت‌خوان' });
    }
  });

  app.post('/api/online-store/orders/:id/link-production', requireOnlineOrdersAccess, async (req: AuthReq, res: Response) => {
    try {
      const result = await linkOnlineOrderToProductionOrder(
        req.branchId || DEFAULT_BRANCH_ID,
        req.params.id,
        req.authUser?.fullName || req.authUser?.username || 'پرسنل'
      );
      broadcastBranchUpdate(req.branchId, {
        type: 'db_update',
        keys: ['customerProductionOrders'],
        actorUsername: req.authUser?.username,
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ارجاع به سفارش تولیدی کارگاه' });
    }
  });

  app.post('/api/online-store/orders/:id/print', requireOnlineOrdersAccess, async (req: AuthReq, res: Response) => {
    try {
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const order = await getOnlineOrderDetail(branchId, req.params.id);
      if (!order) {
        res.status(404).json({ ok: false, error: 'سفارش یافت نشد.' });
        return;
      }
      const settings = await getBranchStoreSettings(branchId);
      const branch = isPostgresModeActive()
        ? await resolveBranchRecord(branchId)
        : { name: 'شعبه مرکزی گاتان' };
      const kind = req.body?.kind === 'workshop' ? 'workshop' : 'receipt';
      const htmlContent =
        kind === 'workshop'
          ? buildOnlineOrderWorkshopHtml(order, branch.name)
          : buildOnlineOrderReceiptHtml(order, branch.name, settings.currencyMode);

      const job = await enqueuePrintJob(
        {
          jobType: kind === 'workshop' ? 'workshop_ticket' : 'customer_receipt',
          title:
            kind === 'workshop'
              ? `تیکت آماده‌سازی سفارش آنلاین ${order.publicOrderCode}`
              : `رسید سفارش آنلاین ${order.publicOrderCode}`,
          orderId: order.id,
          orderNumber: order.publicOrderCode,
          departmentName: kind === 'workshop' ? 'فروشگاه آنلاین / آماده‌سازی' : undefined,
          paperWidthMm: 72,
          copies: 1,
          htmlContent,
          requestedBy: req.authUser?.fullName || req.authUser?.username || 'فروشگاه آنلاین',
        },
        branchId
      );
      res.status(201).json({ ok: true, job });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ارسال به صف چاپ' });
    }
  });

  app.get('/api/online-store/payments/gateways', requireOnlineStoreView, async (req: AuthReq, res: Response) => {
    try {
      const [gateways, transactions] = await Promise.all([
        getPaymentGatewayPublicConfigs(req.branchId || DEFAULT_BRANCH_ID),
        listPaymentTransactions(req.branchId || DEFAULT_BRANCH_ID, 100),
      ]);
      res.json({ ok: true, gateways, transactions });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در دریافت تنظیمات درگاه پرداخت' });
    }
  });

  app.put('/api/online-store/payments/gateways', requireOnlineSettingsAccess, async (req: AuthReq, res: Response) => {
    try {
      const provider = req.body?.provider as PaymentGatewayProvider;
      if (provider !== 'zarinpal' && provider !== 'idpay') {
        res.status(400).json({ ok: false, error: 'درگاه پرداخت انتخابی معتبر نیست.' });
        return;
      }
      const gateways = await savePaymentGatewayConfig(
        req.branchId || DEFAULT_BRANCH_ID,
        req.body,
        req.authUser?.username || 'admin'
      );
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'payment_gateway_config_updated',
        { provider, enabled: Boolean(req.body?.enabled), sandbox: Boolean(req.body?.sandbox) },
        getClientIp(req)
      );
      res.json({ ok: true, gateways });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات درگاه' });
    }
  });

  // ==========================================================================
  // C. UNIFIED CRM ENDPOINTS (/api/crm/*)
  // ==========================================================================

  const requireCrmAccess = requireStaffPermission(
    (u) => canAccessSubTabOrModule(u, 'customers', 'crm') || canAccessTab(u, 'online_store'),
    'شما مجوز دسترسی به بخش CRM و گزارش مشتریان را ندارید.'
  );

  const requireCrmExportAccess = requireStaffPermission(
    (u) => canExportCrmData(u),
    'شما مجوز خروجی گرفتن از اطلاعات مشتریان را ندارید.'
  );

  app.post('/api/crm/overview', requireCrmAccess, async (req: AuthReq, res: Response) => {
    try {
      const data = await getUnifiedCrmData(
        req.branchId || DEFAULT_BRANCH_ID,
        !isPostgresModeActive() && !isProductionEnv ? req.body?.fallbackErpData : undefined
      );
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در بارگذاری داده‌های CRM' });
    }
  });

  app.put('/api/crm/customers/:mobile/extension', requireCrmAccess, async (req: AuthReq, res: Response) => {
    try {
      const extension = await updateCrmCustomerExtension(
        req.branchId || DEFAULT_BRANCH_ID,
        req.params.mobile,
        req.body || {},
        req.authUser?.fullName || req.authUser?.username || 'کاربر'
      );
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'crm_customer_extension_updated',
        { mobile: extension.mobile, marketingSmsOptIn: extension.marketingSmsOptIn },
        getClientIp(req)
      );
      res.json({ ok: true, extension });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره پروفایل CRM مشتری' });
    }
  });

  app.post('/api/crm/followups', requireCrmAccess, async (req: AuthReq, res: Response) => {
    try {
      const followup = await createCrmFollowup(
        req.branchId || DEFAULT_BRANCH_ID,
        req.body || {},
        req.authUser?.fullName || req.authUser?.username || 'کاربر'
      );
      res.status(201).json({ ok: true, followup });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت پیگیری CRM' });
    }
  });

  app.patch('/api/crm/followups/:id', requireCrmAccess, async (req: AuthReq, res: Response) => {
    try {
      const status = req.body?.status;
      if (status !== 'open' && status !== 'in_progress' && status !== 'resolved') {
        res.status(400).json({ ok: false, error: 'وضعیت پیگیری معتبر نیست.' });
        return;
      }
      await resolveCrmFollowup(
        req.branchId || DEFAULT_BRANCH_ID,
        req.params.id,
        status,
        typeof req.body?.resolutionNote === 'string' ? req.body.resolutionNote : undefined
      );
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در به‌روزرسانی پیگیری' });
    }
  });

  app.post('/api/crm/audit-export', requireCrmExportAccess, async (req: AuthReq, res: Response) => {
    await writeOnlineAuditLog(
      req.branchId || DEFAULT_BRANCH_ID,
      req.authUser,
      'crm_customers_exported',
      { count: Number(req.body?.count || 0), segment: String(req.body?.segment || 'all') },
      getClientIp(req)
    );
    res.json({ ok: true });
  });

  // ==========================================================================
  // D. SMS PANEL ENDPOINTS (/api/sms/*)
  // ==========================================================================

  const requireSmsAccess = requireStaffPermission(
    (u) => canManageSmsAndCampaigns(u),
    'شما مجوز مدیریت پنل پیامک و کمپین‌ها را ندارید.'
  );

  app.get('/api/sms/overview', requireSmsAccess, async (req: AuthReq, res: Response) => {
    try {
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const [config, templates, history] = await Promise.all([
        getSmsPublicConfig(branchId),
        listSmsTemplates(branchId),
        listSmsLogsAndCampaigns(branchId, 120),
      ]);
      res.json({ ok: true, config, templates, ...history });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'خطا در بارگذاری پنل پیامک' });
    }
  });

  app.put('/api/sms/config', requireSmsAccess, async (req: AuthReq, res: Response) => {
    try {
      const config = await saveSmsConfig(
        req.branchId || DEFAULT_BRANCH_ID,
        req.body || {},
        req.authUser?.username || 'admin'
      );
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'sms_config_updated',
        {
          provider: config.provider,
          enabled: config.enabled,
          transactionalEnabled: config.transactionalEnabled,
          promotionalEnabled: config.promotionalEnabled,
        },
        getClientIp(req)
      );
      res.json({ ok: true, config });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره تنظیمات پیامک' });
    }
  });

  app.put('/api/sms/templates', requireSmsAccess, async (req: AuthReq, res: Response) => {
    try {
      const templates = await saveSmsTemplate(req.branchId || DEFAULT_BRANCH_ID, req.body || {});
      res.json({ ok: true, templates });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ذخیره الگوی پیامک' });
    }
  });

  app.post('/api/sms/test', requireSmsAccess, smsSendLimiter, async (req: AuthReq, res: Response) => {
    try {
      const log = await sendTestSmsMessage(
        req.branchId || DEFAULT_BRANCH_ID,
        String(req.body?.mobile || ''),
        String(req.body?.message || 'پیامک تست اتصال سامانه گاتان'),
        req.authUser?.fullName || req.authUser?.username || 'کاربر'
      );
      res.json({ ok: log.status === 'sent', log });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ارسال پیامک تست' });
    }
  });

  app.post('/api/sms/campaigns', requireSmsAccess, smsSendLimiter, async (req: AuthReq, res: Response) => {
    try {
      const campaign = await runPromotionalSmsCampaign(
        req.branchId || DEFAULT_BRANCH_ID,
        {
          title: String(req.body?.title || ''),
          segment: req.body?.segment || 'all_opted_in',
          messageBody: String(req.body?.messageBody || ''),
        },
        req.authUser?.fullName || req.authUser?.username || 'کاربر',
        !isPostgresModeActive() && !isProductionEnv ? req.body?.fallbackErpData : undefined
      );
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'sms_campaign_executed',
        {
          campaignId: campaign.id,
          segment: campaign.segment,
          targetCount: campaign.targetCount,
          sentCount: campaign.sentCount,
          status: campaign.status,
        },
        getClientIp(req)
      );
      res.status(201).json({ ok: true, campaign });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در اجرای کمپین پیامکی' });
    }
  });
}
