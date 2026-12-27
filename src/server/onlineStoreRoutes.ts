/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Express Router for Gatan Online Storefront, Order Management,
 * Iranian Payment Gateways, Delivery/Courier, Unified CRM & SMS Panel.
 */

import type { Express, Request, Response, NextFunction } from 'express';
import QRCode from 'qrcode';
import { isProductionEnv } from './envMode.ts';
import {
  canAccessSubTabOrModule,
  canAccessTab,
  canConfirmOnlinePayment,
  canDeleteCustomerCashback,
  canExportCrmData,
  canManageOnlineStoreSettings,
  canManageSmsAndCampaigns,
} from '../shared/rbac.ts';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';
import {
  ensurePostgresReady,
  getLastPostgresError,
  isPostgresModeActive,
  resolveBranchRecord,
  type PgUserPublic,
} from './pgDb.ts';
import { broadcastBranchUpdate } from './realtimeHub.ts';
import { enqueuePrintJob } from './printQueue.ts';
import {
  assignOnlineOrderDelivery,
  buildOnlineOrderCourierBodyHtml,
  buildOnlineOrderCourierHtml,
  buildOnlineOrderReceiptBodyHtml,
  buildOnlineOrderReceiptHtml,
  buildOnlineOrderWorkshopBodyHtml,
  buildOnlineOrderWorkshopHtml,
  type OnlineOrderPrintKind,
  type OnlineOrderPrintMeta,
  buildPublicShopCatalog,
  confirmPosOrInPersonPayment,
  createCrmFollowup,
  createOnlineOrder,
  deleteOnlineOrder,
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
import {
  createCourierSettlementAdmin,
  deleteCourierAdmin,
  getAuthenticatedCustomerByToken,
  getAutoDeliveryQuoteServer,
  getCourierFinanceOverview,
  listCustomerOwnOrders,
  listPublicBranchesWithGeo,
  requestCustomerOtp,
  reverseGeocodeCoords,
  revokeCustomerSession,
  saveCourierAdmin,
  searchAddressNominatim,
  updateCourierAvailabilityAdmin,
  updateCustomerProfile,
  updateDeliveryFinancialsAdmin,
  verifyCustomerOtp,
} from './onlineStoreExtended.ts';
import {
  addCustomerWishlistItem,
  deletePromoCodeAdmin,
  deleteReviewAdmin,
  getApprovedProductReviews,
  getCustomerWishlist,
  getFeaturedApprovedReviews,
  listPromoCodesAdmin,
  listReviewsAdmin,
  mergeCustomerWishlistItems,
  moderateReviewAdmin,
  removeCustomerWishlistItem,
  submitProductReview,
  upsertPromoCodeAdmin,
  validatePromoCodeForBranch,
} from './storefrontEngagementRepo.ts';
import {
  consumeWalletAtPosDesk,
  deleteCashbackCampaign,
  deleteCustomerCashbackGrant,
  deleteCustomerWalletAllCashback,
  getCashbackAdminOverview,
  getCustomerWalletSummary,
  listAdminCashbackGrantsDirectory,
  listAdminWalletDirectory,
  listCashbackCampaigns,
  lookupCustomerWalletForPosDesk,
  previewOrderCashbackAndWallet,
  releasePosDeskReservation,
  reserveWalletForPosDesk,
  updateCashbackCampaignStatus,
  upsertCashbackCampaign,
} from './cashbackWalletRepo.ts';
import { getCustomerPhoneDirectory } from './customerPhoneDirectoryRepo.ts';
import type {
  CourierAvailability,
  OnlineOrderStatus,
  PaymentGatewayProvider,
} from '../shared/onlineStore.ts';

interface AuthReq extends Request {
  authUser?: PgUserPublic;
  authToken?: string;
  branchId?: string;
}

// isProductionEnv imported from ./envMode.ts (fail-closed by default unless ALLOW_DEV_NO_PG=true)

// Simple in-memory sliding-window Rate Limiter for public & SMS endpoints
function createRateLimiter(maxRequests: number, windowMs: number, maxBuckets = 5000) {
  const buckets = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    // Express trust proxy is enabled; req.ip avoids raw X-Forwarded-For spoofing
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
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
    buckets.delete(key);
    buckets.set(key, arr);
    if (buckets.size > maxBuckets) {
      // Purge expired buckets first; never wipe active rate limits with buckets.clear()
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

function getRequestOrigin(req: Request): string {
  const configured = String(process.env.ONLINE_STORE_PUBLIC_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  if (isProductionEnv) {
    throw new Error('آدرس عمومی سامانه (ONLINE_STORE_PUBLIC_URL یا APP_URL) در محیط عملیاتی تنظیم نشده است.');
  }
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function getClientIp(req: Request): string {
  return String(req.ip || req.socket?.remoteAddress || '').trim();
}

const CUSTOMER_COOKIE_NAME = 'gatan_shop_token';

function parseCookieValue(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return '';
}

function extractCustomerToken(req: Request): { token: string; source: 'bearer' | 'cookie' | 'none' } {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, source: 'bearer' };
  }
  const fromCookie = parseCookieValue(req.headers.cookie, CUSTOMER_COOKIE_NAME);
  if (fromCookie) return { token: fromCookie, source: 'cookie' };
  return { token: '', source: 'none' };
}

function isRequestHttps(req: Request): boolean {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '').toLowerCase();
  return req.secure || proto === 'https';
}

function setCustomerAuthCookie(req: Request, res: Response, rawToken: string): void {
  const maxAgeSec = 30 * 24 * 60 * 60;
  const secure = isProductionEnv || isRequestHttps(req);
  const parts = [
    `${CUSTOMER_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearCustomerAuthCookie(req: Request, res: Response): void {
  const secure = isProductionEnv || isRequestHttps(req);
  const parts = [`${CUSTOMER_COOKIE_NAME}=`, 'HttpOnly', 'Path=/', 'Max-Age=0', 'SameSite=Lax'];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function getAllowedOriginsSet(): Set<string> {
  const set = new Set<string>();
  const rawList = [
    process.env.CORS_ALLOWED_ORIGINS || '',
    process.env.ONLINE_STORE_PUBLIC_URL || '',
    process.env.APP_URL || '',
  ];
  for (const chunk of rawList) {
    for (const part of chunk.split(',')) {
      const cleaned = part.trim().replace(/\/+$/, '');
      if (cleaned) {
        try {
          set.add(new URL(cleaned).origin);
        } catch {
          // ignore malformed origin entry
        }
      }
    }
  }
  return set;
}

function isCsrfSafeForCookieMutation(req: Request): boolean {
  if (String(req.headers['x-requested-with'] || '').toLowerCase() === 'xmlhttprequest') {
    return true;
  }
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return false;
  try {
    const parsedOrigin = new URL(origin);
    const allowlist = getAllowedOriginsSet();
    if (allowlist.size > 0) {
      return allowlist.has(parsedOrigin.origin);
    }
    if (isProductionEnv) return false;
    const host = String(req.get('host') || '').trim();
    return Boolean(host) && parsedOrigin.host === host;
  } catch {
    return false;
  }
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
        await ensurePostgresReady();
      }
      if (!isPostgresModeActive()) {
        if (isProductionEnv) {
          const reason = getLastPostgresError();
          res.status(503).json({
            ok: false,
            error: reason
              ? `پایگاه داده PostgreSQL در محیط عملیاتی متصل نیست: ${reason}`
              : 'پایگاه داده PostgreSQL در محیط عملیاتی متصل نیست.',
          });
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
  const otpRequestLimiter = createRateLimiter(8, 60_000);
  const otpVerifyLimiter = createRateLimiter(15, 60_000);
  const geocodeLimiter = createRateLimiter(45, 60_000);

  // ==========================================================================
  // A. PUBLIC STOREFRONT ENDPOINTS (/api/shop/*)
  // ==========================================================================

  const shopCatalogCache = new Map<
    string,
    { payload: { ok: true; mode: 'postgres' | 'local'; catalog: unknown }; expiresAt: number }
  >();
  const SHOP_CATALOG_CACHE_TTL_MS = 15_000;

  app.get('/api/shop/catalog', async (req: Request, res: Response) => {
    try {
      const branchParam =
        typeof req.query.branch === 'string' && req.query.branch.trim()
          ? req.query.branch.trim()
          : undefined;
      const cacheKey = branchParam || '__default__';
      const now = Date.now();
      const cached = shopCatalogCache.get(cacheKey);
      res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
      if (cached && cached.expiresAt > now) {
        res.json(cached.payload);
        return;
      }
      const catalog = await buildPublicShopCatalog(branchParam);
      const payload = { ok: true as const, mode: (isPostgresModeActive() ? 'postgres' : 'local') as 'postgres' | 'local', catalog };
      shopCatalogCache.set(cacheKey, { payload, expiresAt: now + SHOP_CATALOG_CACHE_TTL_MS });
      res.json(payload);
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در بارگذاری فروشگاه آنلاین' });
    }
  });

  // --- Customer SMS OTP Authentication & Profile ---

  app.post('/api/shop/auth/request-otp', otpRequestLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const result = await requestCustomerOtp({
        mobile: String(body.mobile || ''),
        branchId: typeof body.branchId === 'string' ? body.branchId.trim() : undefined,
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ارسال کد تأیید پیامکی' });
    }
  });

  app.post('/api/shop/auth/verify-otp', otpVerifyLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const result = await verifyCustomerOtp({
        mobile: String(body.mobile || ''),
        code: String(body.code || ''),
        fullName: typeof body.fullName === 'string' ? body.fullName : undefined,
        gender: typeof body.gender === 'string' ? body.gender : undefined,
        birthdayJalali: typeof body.birthdayJalali === 'string' ? body.birthdayJalali : undefined,
        defaultBranchId: typeof body.defaultBranchId === 'string' ? body.defaultBranchId : undefined,
        marketingSmsOptIn:
          body.marketingSmsOptIn !== undefined ? Boolean(body.marketingSmsOptIn) : undefined,
        ipAddress: getClientIp(req),
        userAgent: String(req.headers['user-agent'] || ''),
      });
      setCustomerAuthCookie(req, res, result.token);
      const rawSyncBranch =
        (typeof body.defaultBranchId === 'string' && body.defaultBranchId.trim()) ||
        result.customer.defaultBranchId ||
        DEFAULT_BRANCH_ID;
      const broadcastBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(rawSyncBranch).catch(() => ({ id: DEFAULT_BRANCH_ID }))).id
        : rawSyncBranch;
      broadcastBranchUpdate(broadcastBranchId, {
        type: 'db_update',
        keys: ['customers'],
        actorUsername: result.customer.fullName || result.customer.mobile,
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در بررسی کد تأیید' });
    }
  });

  app.get('/api/shop/auth/me', async (req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const { token } = extractCustomerToken(req);
      if (!token) {
        res.json({ ok: true, authenticated: false, customer: null });
        return;
      }
      const customer = await getAuthenticatedCustomerByToken(token);
      if (!customer) {
        clearCustomerAuthCookie(req, res);
        res.json({ ok: true, authenticated: false, customer: null });
        return;
      }
      res.json({ ok: true, authenticated: true, customer });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در بررسی نشست کاربری' });
    }
  });

  app.put('/api/shop/auth/profile', async (req: Request, res: Response) => {
    try {
      const { token, source } = extractCustomerToken(req);
      if (!token) {
        res.status(401).json({ ok: false, error: 'لطفاً ابتدا وارد حساب کاربری خود شوید.' });
        return;
      }
      if (source === 'cookie' && !isCsrfSafeForCookieMutation(req)) {
        res.status(403).json({ ok: false, error: 'درخواست نامعتبر است.' });
        return;
      }
      const customer = await getAuthenticatedCustomerByToken(token);
      if (!customer) {
        res.status(401).json({ ok: false, error: 'نشست شما منقضی شده است. لطفاً مجدداً وارد شوید.' });
        return;
      }
      const body = req.body || {};
      const updated = await updateCustomerProfile(
        customer.id,
        customer.mobile,
        {
          fullName: body.fullName,
          gender: body.gender,
          birthdayJalali: body.birthdayJalali,
          defaultBranchId: body.defaultBranchId,
          savedAddresses: body.savedAddresses,
          marketingSmsOptIn: body.marketingSmsOptIn,
        },
        typeof body.branchId === 'string' ? body.branchId : undefined
      );
      const rawProfileSyncBranch =
        typeof body.branchId === 'string' && body.branchId.trim()
          ? body.branchId.trim()
          : updated.defaultBranchId || DEFAULT_BRANCH_ID;
      const profileSyncBranch = isPostgresModeActive()
        ? (await resolveBranchRecord(rawProfileSyncBranch).catch(() => ({ id: DEFAULT_BRANCH_ID }))).id
        : rawProfileSyncBranch;
      broadcastBranchUpdate(profileSyncBranch, {
        type: 'db_update',
        keys: ['customers'],
        actorUsername: updated.fullName || updated.mobile,
      });
      res.json({ ok: true, customer: updated });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در به‌روزرسانی پروفایل' });
    }
  });

  app.post('/api/shop/auth/logout', async (req: Request, res: Response) => {
    try {
      const { token, source } = extractCustomerToken(req);
      if (source === 'cookie' && !isCsrfSafeForCookieMutation(req)) {
        res.status(403).json({ ok: false, error: 'درخواست نامعتبر است.' });
        return;
      }
      if (token) {
        await revokeCustomerSession(token);
      }
      clearCustomerAuthCookie(req, res);
      res.json({ ok: true });
    } catch {
      clearCustomerAuthCookie(req, res);
      res.json({ ok: true });
    }
  });

  app.get('/api/shop/auth/orders', async (req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const { token } = extractCustomerToken(req);
      if (!token) {
        res.status(401).json({ ok: false, error: 'لطفاً ابتدا وارد حساب کاربری خود شوید.' });
        return;
      }
      const customer = await getAuthenticatedCustomerByToken(token);
      if (!customer) {
        res.status(401).json({ ok: false, error: 'نشست شما منقضی شده است.' });
        return;
      }
      const branchId =
        typeof req.query.branch === 'string' && req.query.branch.trim()
          ? req.query.branch.trim()
          : customer.defaultBranchId || DEFAULT_BRANCH_ID;
      const orders = await listCustomerOwnOrders(customer.mobile, branchId);
      res.json({ ok: true, orders });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت تاریخچه سفارش‌ها' });
    }
  });

  // --- Nearest Branch Geo Directory, Auto Delivery Quote & OpenStreetMap Nominatim Proxy ---

  app.get('/api/shop/branches-geo', async (_req: Request, res: Response) => {
    try {
      const branches = await listPublicBranchesWithGeo();
      res.json({ ok: true, branches });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت موقعیت شعب' });
    }
  });

  app.post('/api/shop/delivery-quote', geocodeLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const result = await getAutoDeliveryQuoteServer({
        branchIdOrSlug: body.branchId || body.branchSlug || undefined,
        customerLat: Number(body.customerLat),
        customerLng: Number(body.customerLng),
        subtotalRial: Number(body.subtotalRial || 0),
      });
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه خودکار هزینه ارسال' });
    }
  });

  app.get('/api/shop/geocode/reverse', geocodeLimiter, async (req: Request, res: Response) => {
    try {
      const lat = Number(req.query.lat);
      const lng = Number(req.query.lng);
      const result = await reverseGeocodeCoords(lat, lng);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت نشانی از نقشه' });
    }
  });

  app.get('/api/shop/geocode/search', geocodeLimiter, async (req: Request, res: Response) => {
    try {
      const q = String(req.query.q || '');
      const results = await searchAddressNominatim(q);
      res.json({ ok: true, results });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در جست‌وجوی نشانی' });
    }
  });

  app.post('/api/shop/orders', publicOrderLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const branchRef = body.branchId || body.branchSlug || DEFAULT_BRANCH_ID;
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : String(branchRef);
      const branchSettings = await getBranchStoreSettings(resolvedBranchId);

      // Verify customer session (mandatory when requireCustomerLogin !== false)
      const { token, source } = extractCustomerToken(req);
      if (source === 'cookie' && !isCsrfSafeForCookieMutation(req)) {
        res.status(403).json({ ok: false, error: 'درخواست نامعتبر است.' });
        return;
      }
      const authCustomer = token ? await getAuthenticatedCustomerByToken(token) : null;

      if (branchSettings.requireCustomerLogin !== false && !authCustomer) {
        res.status(401).json({
          ok: false,
          requiresAuth: true,
          error: 'برای ثبت سفارش آنلاین، ابتدا ورود و تأیید پیامکی شماره موبایل الزامی است.',
        });
        return;
      }

      const wantsWalletCredit =
        Boolean(body.useWalletCredit) || Number(body.walletCreditRial || 0) > 0;
      if (wantsWalletCredit && !authCustomer) {
        res.status(401).json({
          ok: false,
          requiresAuth: true,
          error: 'برای استفاده از اعتبار کیف پول، ابتدا باید با شماره موبایل خود وارد حساب کاربری شوید.',
        });
        return;
      }

      const verifiedMobile = authCustomer ? authCustomer.mobile : body.customerMobile;
      const verifiedName =
        String(body.customerName || '').trim() || authCustomer?.fullName || '';
      const verifiedBirthday =
        String(body.customerBirthdayJalali || '').trim() || authCustomer?.birthdayJalali || '';

      const result = await createOnlineOrder({
        branchIdOrSlug: branchRef,
        idempotencyKey: body.idempotencyKey,
        customerAccountId: authCustomer?.id,
        customerName: verifiedName,
        customerMobile: verifiedMobile,
        customerBirthdayJalali: verifiedBirthday || undefined,
        fulfillmentType: body.fulfillmentType,
        paymentMethod: body.paymentMethod,
        deliveryZoneId: body.deliveryZoneId,
        deliveryAddress: body.deliveryAddress,
        deliveryNotes: body.deliveryNotes,
        customerLat:
          body.customerLat !== undefined && body.customerLat !== null
            ? Number(body.customerLat)
            : null,
        customerLng:
          body.customerLng !== undefined && body.customerLng !== null
            ? Number(body.customerLng)
            : null,
        requestedSlot: body.requestedSlot,
        promoCode: typeof body.promoCode === 'string' ? body.promoCode : undefined,
        useWalletCredit: wantsWalletCredit,
        walletCreditRial:
          wantsWalletCredit && Number(body.walletCreditRial || 0) > 0
            ? Number(body.walletCreditRial)
            : undefined,
        marketingSmsOptIn:
          body.marketingSmsOptIn !== undefined
            ? Boolean(body.marketingSmsOptIn)
            : authCustomer?.marketingSmsOptIn,
        items: Array.isArray(body.items) ? body.items : [],
        fallbackErpData: !isPostgresModeActive() && !isProductionEnv ? body.fallbackErpData : undefined,
        publicOriginUrl: getRequestOrigin(req),
      });

      broadcastBranchUpdate(result.order.branchId, {
        type: 'online_order_created',
        keys: ['online_orders', 'customers'],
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
          distanceKm: result.order.deliveryDistanceKm ?? null,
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
      res.status(500).json({ ok: false, error: 'خطا در پیگیری سفارش' });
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
      const rawBranch = req.query.branch !== undefined ? String(req.query.branch).trim() : DEFAULT_BRANCH_ID;
      if (!/^[a-zA-Z0-9_-]{1,80}$/.test(rawBranch)) {
        res.status(400).send('Invalid branch identifier');
        return;
      }
      const branchId = rawBranch;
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
        if (/^[a-zA-Z0-9_-]{1,80}$/.test(branchId)) {
          broadcastBranchUpdate(branchId, {
            type: 'online_order_updated',
            keys: ['online_orders'],
            orderCode: result.orderCode,
            actorUsername: `gateway:${provider}`,
          });
        }
      }

      const qs = new URLSearchParams();
      if (result.orderCode) qs.set('code', result.orderCode);
      if (token) qs.set('token', token);
      qs.set('payment', result.ok ? 'success' : 'failed');
      if (result.refId) qs.set('ref', result.refId);
      if (result.ok && result.cashbackRewardRial && result.cashbackRewardRial > 0) {
        qs.set('cashback', String(result.cashbackRewardRial));
        if (result.cashbackExpiresAt) qs.set('cashbackExp', result.cashbackExpiresAt);
        if (result.cashbackCampaignName) qs.set('cashbackName', result.cashbackCampaignName);
      }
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
      res.status(500).json({ ok: false, error: 'خطا در دریافت تنظیمات فروشگاه' });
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
      res.status(500).json({ ok: false, error: 'خطا در دریافت موجودی آنلاین' });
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
      res.status(500).json({ ok: false, error: 'خطا در بازنشانی سقف روزانه' });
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
      res.status(500).json({ ok: false, error: 'خطا در دریافت سفارش‌های آنلاین' });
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
      res.status(500).json({ ok: false, error: 'خطا در دریافت جزئیات سفارش' });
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

  const requireOrderDeleteAccess = requireStaffPermission(
    (u) =>
      canAccessSubTabOrModule(u, 'online_store', 'orders') ||
      canAccessSubTabOrModule(u, 'online_store', 'couriers'),
    'شما مجوز حذف سفارش‌های آنلاین را ندارید.'
  );

  app.delete('/api/online-store/orders/:id', requireOrderDeleteAccess, async (req: AuthReq, res: Response) => {
    try {
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const deleted = await deleteOnlineOrder(branchId, req.params.id);

      broadcastBranchUpdate(branchId, {
        type: 'online_order_updated',
        keys: ['online_orders'],
        orderCode: deleted.publicOrderCode,
        actorUsername: req.authUser?.username,
      });

      await writeOnlineAuditLog(
        branchId,
        req.authUser,
        'online_order_deleted',
        {
          orderId: deleted.id,
          orderCode: deleted.publicOrderCode,
          customerName: deleted.customerName,
          totalRial: deleted.totalRial,
          orderStatus: deleted.orderStatus,
          paymentStatus: deleted.paymentStatus,
          restoredStock: deleted.restoredStock,
        },
        getClientIp(req)
      );

      res.json({ ok: true, deleted });
    } catch (err: any) {
      const msg = err?.message || 'خطا در حذف سفارش آنلاین';
      res.status(msg.includes('یافت نشد') ? 404 : 400).json({ ok: false, error: msg });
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
      const rawKind = String(req.body?.kind || 'receipt');
      const kind: OnlineOrderPrintKind =
        rawKind === 'workshop' ? 'workshop' : rawKind === 'courier' ? 'courier' : 'receipt';
      const mode: 'enqueue' | 'direct' = req.body?.mode === 'direct' ? 'direct' : 'enqueue';

      let baseOrigin = '';
      try {
        baseOrigin = getRequestOrigin(req);
      } catch {
        baseOrigin = '';
      }
      const trackingUrl = baseOrigin
        ? `${baseOrigin}/shop?track=${encodeURIComponent(order.publicOrderCode)}`
        : order.publicOrderCode;

      let qrDataUrl: string | undefined;
      let mapQrDataUrl: string | undefined;
      try {
        if (kind === 'receipt') {
          qrDataUrl = await QRCode.toDataURL(trackingUrl, {
            width: 140,
            margin: 1,
            color: { dark: '#000000', light: '#ffffff' },
          });
        } else if (kind === 'courier' && order.customerLat && order.customerLng) {
          const navUrl = `https://nshn.ir/?lat=${order.customerLat}&lng=${order.customerLng}`;
          mapQrDataUrl = await QRCode.toDataURL(navUrl, {
            width: 140,
            margin: 1,
            color: { dark: '#000000', light: '#ffffff' },
          });
        }
      } catch {
        // Non-fatal: continue printing without QR code if generation fails
      }

      const printMeta: OnlineOrderPrintMeta = {
        branchName: branch.name,
        currencyMode: settings.currencyMode,
        branchPhone: settings.supportPhone || undefined,
        branchAddress: settings.pickupAddressFa || undefined,
        trackingUrl,
        qrDataUrl,
        mapQrDataUrl,
      };

      const title =
        kind === 'workshop'
          ? `تیکت آماده‌سازی سفارش آنلاین ${order.publicOrderCode}`
          : kind === 'courier'
          ? `فیش ارسال پیک سفارش ${order.publicOrderCode}`
          : `رسید سفارش آنلاین ${order.publicOrderCode}`;

      const bodyHtml =
        kind === 'workshop'
          ? buildOnlineOrderWorkshopBodyHtml(order, printMeta)
          : kind === 'courier'
          ? buildOnlineOrderCourierBodyHtml(order, printMeta)
          : buildOnlineOrderReceiptBodyHtml(order, printMeta);

      const htmlContent =
        kind === 'workshop'
          ? buildOnlineOrderWorkshopHtml(order, branch.name, printMeta)
          : kind === 'courier'
          ? buildOnlineOrderCourierHtml(order, branch.name, settings.currencyMode, printMeta)
          : buildOnlineOrderReceiptHtml(order, branch.name, settings.currencyMode, printMeta);

      if (mode === 'direct') {
        res.status(200).json({ ok: true, title, bodyHtml, htmlContent });
        return;
      }

      const jobType =
        kind === 'workshop'
          ? 'workshop_ticket'
          : kind === 'courier'
          ? 'courier_slip'
          : 'customer_receipt';

      const job = await enqueuePrintJob(
        {
          jobType,
          title,
          orderId: order.id,
          orderNumber: order.publicOrderCode,
          departmentName:
            kind === 'workshop'
              ? 'فروشگاه آنلاین / آماده‌سازی'
              : kind === 'courier'
              ? 'ارسال پیک'
              : undefined,
          paperWidthMm: 72,
          copies: 1,
          htmlContent,
          requestedBy: req.authUser?.fullName || req.authUser?.username || 'فروشگاه آنلاین',
        },
        branchId
      );
      res.status(201).json({ ok: true, job, title, bodyHtml });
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
      res.status(500).json({ ok: false, error: 'خطا در دریافت تنظیمات درگاه پرداخت' });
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
  // B2. COURIER FLEET MANAGEMENT & COURIER FINANCIAL ACCOUNTING
  // ==========================================================================

  const requireCouriersAccess = requireStaffPermission(
    (u) =>
      canAccessSubTabOrModule(u, 'online_store', 'couriers') ||
      canAccessSubTabOrModule(u, 'online_store', 'orders'),
    'شما مجوز مدیریت ناوگان پیک و امور مالی پیک‌ها را ندارید.'
  );

  app.get('/api/online-store/couriers/overview', requireOnlineStoreView, async (req: AuthReq, res: Response) => {
    try {
      const overview = await getCourierFinanceOverview(req.branchId || DEFAULT_BRANCH_ID);
      res.json({ ok: true, ...overview });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت گزارش ناوگان پیک‌ها' });
    }
  });

  app.post('/api/online-store/couriers', requireCouriersAccess, async (req: AuthReq, res: Response) => {
    try {
      const courier = await saveCourierAdmin(req.branchId || DEFAULT_BRANCH_ID, req.body || {});
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'online_courier_saved',
        { courierId: courier.id, fullName: courier.fullName, payModel: courier.payModel },
        getClientIp(req)
      );
      res.status(201).json({ ok: true, courier });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت اطلاعات پیک' });
    }
  });

  app.put('/api/online-store/couriers/:id', requireCouriersAccess, async (req: AuthReq, res: Response) => {
    try {
      const courier = await saveCourierAdmin(req.branchId || DEFAULT_BRANCH_ID, {
        ...(req.body || {}),
        id: req.params.id,
      });
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'online_courier_updated',
        { courierId: courier.id, fullName: courier.fullName, isActive: courier.isActive },
        getClientIp(req)
      );
      res.json({ ok: true, courier });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ویرایش اطلاعات پیک' });
    }
  });

  app.patch(
    '/api/online-store/couriers/:id/availability',
    requireCouriersAccess,
    async (req: AuthReq, res: Response) => {
      try {
        const availability = String(req.body?.availability || 'available') as CourierAvailability;
        const courier = await updateCourierAvailabilityAdmin(
          req.branchId || DEFAULT_BRANCH_ID,
          req.params.id,
          availability
        );
        res.json({ ok: true, courier });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در تغییر وضعیت حضور پیک' });
      }
    }
  );

  app.delete('/api/online-store/couriers/:id', requireCouriersAccess, async (req: AuthReq, res: Response) => {
    try {
      await deleteCourierAdmin(req.branchId || DEFAULT_BRANCH_ID, req.params.id);
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser,
        'online_courier_deleted',
        { courierId: req.params.id },
        getClientIp(req)
      );
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف پیک' });
    }
  });

  app.patch(
    '/api/online-store/deliveries/:orderId/financials',
    requireCouriersAccess,
    async (req: AuthReq, res: Response) => {
      try {
        const delivery = await updateDeliveryFinancialsAdmin(
          req.branchId || DEFAULT_BRANCH_ID,
          req.params.orderId,
          req.body || {}
        );
        broadcastBranchUpdate(req.branchId, {
          type: 'online_order_updated',
          keys: ['online_orders'],
          actorUsername: req.authUser?.username,
        });
        res.json({ ok: true, delivery });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ویرایش اطلاعات مالی ارسال' });
      }
    }
  );

  app.post(
    '/api/online-store/courier-settlements',
    requireCouriersAccess,
    async (req: AuthReq, res: Response) => {
      try {
        const settlement = await createCourierSettlementAdmin(
          req.branchId || DEFAULT_BRANCH_ID,
          req.body || {},
          req.authUser?.fullName || req.authUser?.username || 'حسابدار'
        );
        if (settlement.linkedTreasuryId) {
          broadcastBranchUpdate(req.branchId, {
            type: 'db_update',
            keys: ['treasuryPayments'],
            actorUsername: req.authUser?.username,
          });
        }
        await writeOnlineAuditLog(
          req.branchId || DEFAULT_BRANCH_ID,
          req.authUser,
          'online_courier_settlement_created',
          {
            settlementId: settlement.id,
            courierId: settlement.courierId,
            type: settlement.type,
            amountRial: settlement.amountRial,
            linkedTreasuryId: settlement.linkedTreasuryId || null,
          },
          getClientIp(req)
        );
        res.status(201).json({ ok: true, settlement });
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت تسویه حساب پیک' });
      }
    }
  );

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
      res.status(500).json({ ok: false, error: 'خطا در بارگذاری داده‌های CRM' });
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
      res.status(500).json({ ok: false, error: 'خطا در بارگذاری پنل پیامک' });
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
      const lookupTemplateName = String(req.body?.lookupTemplateName || '').trim();
      const log = await sendTestSmsMessage(
        req.branchId || DEFAULT_BRANCH_ID,
        String(req.body?.mobile || ''),
        String(req.body?.message || 'پیامک تست اتصال سامانه گاتان'),
        req.authUser?.fullName || req.authUser?.username || 'کاربر',
        lookupTemplateName
          ? {
              lookupTemplateName,
              lookupToken: String(req.body?.lookupToken || '123456'),
              lookupToken2: req.body?.lookupToken2 ? String(req.body.lookupToken2) : undefined,
              lookupToken10: req.body?.lookupToken10 ? String(req.body.lookupToken10) : undefined,
            }
          : undefined
      );
      res.json({ ok: log.status === 'sent', log });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ارسال پیامک تست' });
    }
  });

  app.get('/api/customers/phone-directory', requireCrmAccess, async (req: AuthReq, res: Response) => {
    try {
      const branchId = req.branchId || DEFAULT_BRANCH_ID;
      const periodId = typeof req.query.periodId === 'string' && req.query.periodId.trim()
        ? req.query.periodId.trim()
        : 'all';
      const data = await getCustomerPhoneDirectory(branchId, { periodId });
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت گزارش بانک شماره‌های مشتریان' });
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
          customRecipients: Array.isArray(req.body?.customRecipients) ? req.body.customRecipients : undefined,
          excludeOptedOut: typeof req.body?.excludeOptedOut === 'boolean' ? req.body.excludeOptedOut : true,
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

  // ==========================================================================
  // 5. Public & Staff Promo Codes, Customer Wishlists, and Product Reviews
  // ==========================================================================

  app.post('/api/shop/promo/validate', publicOrderLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const branchRef = body.branchId || body.branchSlug || DEFAULT_BRANCH_ID;
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : String(branchRef);
      const branchSettings = await getBranchStoreSettings(resolvedBranchId);
      if (branchSettings.allowPromoCodes === false) {
        res.json({
          ok: true,
          valid: false,
          code: String(body.code || '').trim().toUpperCase(),
          discountRial: 0,
          messageFa: 'استفاده از کد تخفیف در حال حاضر برای این شعبه غیرفعال است.',
        });
        return;
      }
      const { token } = extractCustomerToken(req);
      const authCustomer = token ? await getAuthenticatedCustomerByToken(token) : null;
      const result = await validatePromoCodeForBranch(
        resolvedBranchId,
        String(body.code || ''),
        Number(body.subtotalRial || 0),
        authCustomer?.mobile || (typeof body.customerMobile === 'string' ? body.customerMobile : undefined)
      );
      res.json({
        ok: true,
        valid: result.valid,
        code: result.code,
        titleFa: result.titleFa,
        discountType: result.discountType,
        discountValue: result.discountValue,
        discountRial: result.discountRial,
        messageFa: result.messageFa,
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در بررسی کد تخفیف' });
    }
  });

  app.get('/api/shop/wishlist', async (req: Request, res: Response) => {
    try {
      const { token } = extractCustomerToken(req);
      const authCustomer = token ? await getAuthenticatedCustomerByToken(token) : null;
      if (!authCustomer) {
        res.json({ ok: true, authenticated: false, productIds: [] });
        return;
      }
      const branchRef = String(req.query.branch || DEFAULT_BRANCH_ID);
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : branchRef;
      const productIds = await getCustomerWishlist(resolvedBranchId, authCustomer.id);
      res.json({ ok: true, authenticated: true, productIds });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت لیست علاقه‌مندی‌ها' });
    }
  });

  app.post('/api/shop/wishlist', async (req: Request, res: Response) => {
    try {
      const { token, source } = extractCustomerToken(req);
      if (source === 'cookie' && !isCsrfSafeForCookieMutation(req)) {
        res.status(403).json({ ok: false, error: 'درخواست نامعتبر است.' });
        return;
      }
      const authCustomer = token ? await getAuthenticatedCustomerByToken(token) : null;
      if (!authCustomer) {
        res.status(401).json({ ok: false, error: 'برای ذخیره در حساب کاربری، وارد شوید.' });
        return;
      }
      const branchRef = req.body?.branchId || req.body?.branchSlug || DEFAULT_BRANCH_ID;
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : String(branchRef);
      const productIds = await addCustomerWishlistItem(
        resolvedBranchId,
        authCustomer.id,
        String(req.body?.productId || '')
      );
      res.json({ ok: true, productIds });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در افزودن به علاقه‌مندی‌ها' });
    }
  });

  app.delete('/api/shop/wishlist/:productId', async (req: Request, res: Response) => {
    try {
      const { token, source } = extractCustomerToken(req);
      if (source === 'cookie' && !isCsrfSafeForCookieMutation(req)) {
        res.status(403).json({ ok: false, error: 'درخواست نامعتبر است.' });
        return;
      }
      const authCustomer = token ? await getAuthenticatedCustomerByToken(token) : null;
      if (!authCustomer) {
        res.status(401).json({ ok: false, error: 'برای مدیریت علاقه‌مندی‌ها وارد شوید.' });
        return;
      }
      const branchRef = String(req.query.branch || DEFAULT_BRANCH_ID);
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : branchRef;
      const productIds = await removeCustomerWishlistItem(
        resolvedBranchId,
        authCustomer.id,
        String(req.params.productId || '')
      );
      res.json({ ok: true, productIds });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف از علاقه‌مندی‌ها' });
    }
  });

  app.post('/api/shop/wishlist/merge', async (req: Request, res: Response) => {
    try {
      const { token, source } = extractCustomerToken(req);
      if (source === 'cookie' && !isCsrfSafeForCookieMutation(req)) {
        res.status(403).json({ ok: false, error: 'درخواست نامعتبر است.' });
        return;
      }
      const authCustomer = token ? await getAuthenticatedCustomerByToken(token) : null;
      if (!authCustomer) {
        res.status(401).json({ ok: false, error: 'احراز هویت الزامی است.' });
        return;
      }
      const branchRef = req.body?.branchId || req.body?.branchSlug || DEFAULT_BRANCH_ID;
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : String(branchRef);
      const productIds = await mergeCustomerWishlistItems(
        resolvedBranchId,
        authCustomer.id,
        Array.isArray(req.body?.productIds) ? req.body.productIds : []
      );
      res.json({ ok: true, productIds });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در همگام‌سازی علاقه‌مندی‌ها' });
    }
  });

  app.get('/api/shop/reviews/featured', async (req: Request, res: Response) => {
    try {
      const branchRef = String(req.query.branch || DEFAULT_BRANCH_ID);
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : branchRef;
      const reviews = await getFeaturedApprovedReviews(resolvedBranchId, Number(req.query.limit || 6));
      res.json({ ok: true, reviews });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت دیدگاه‌های منتخب' });
    }
  });

  app.get('/api/shop/products/:productId/reviews', async (req: Request, res: Response) => {
    try {
      const branchRef = String(req.query.branch || DEFAULT_BRANCH_ID);
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : branchRef;
      const data = await getApprovedProductReviews(resolvedBranchId, String(req.params.productId || ''));
      res.json({ ok: true, ...data });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت دیدگاه‌های محصول' });
    }
  });

  app.post('/api/shop/products/:productId/reviews', publicOrderLimiter, async (req: Request, res: Response) => {
    try {
      const { token, source } = extractCustomerToken(req);
      if (source === 'cookie' && !isCsrfSafeForCookieMutation(req)) {
        res.status(403).json({ ok: false, error: 'درخواست نامعتبر است.' });
        return;
      }
      const authCustomer = token ? await getAuthenticatedCustomerByToken(token) : null;
      if (!authCustomer) {
        res.status(401).json({
          ok: false,
          requiresAuth: true,
          error: 'برای ثبت دیدگاه و امتیاز، ابتدا با شماره موبایل وارد حساب کاربری خود شوید.',
        });
        return;
      }
      const branchRef = req.body?.branchId || req.body?.branchSlug || DEFAULT_BRANCH_ID;
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : String(branchRef);
      const review = await submitProductReview(resolvedBranchId, {
        productId: String(req.params.productId || ''),
        productName: String(req.body?.productName || ''),
        customerAccountId: authCustomer.id,
        customerMobile: authCustomer.mobile,
        authorName: String(req.body?.authorName || authCustomer.fullName || 'مشتری گاتان'),
        rating: Number(req.body?.rating || 5),
        comment: String(req.body?.comment || ''),
      });
      res.status(201).json({
        ok: true,
        review,
        messageFa: 'دیدگاه شما با موفقیت ثبت شد و پس از بررسی مدیر در صفحه محصول نمایش داده می‌شود.',
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت دیدگاه' });
    }
  });

  // Staff Admin Promo Codes & Review Moderation (RBAC + Branch Protected)
  app.get('/api/online-store/promo-codes', requireOnlineStoreView, async (req: AuthReq, res: Response) => {
    try {
      const promoCodes = await listPromoCodesAdmin(req.branchId || DEFAULT_BRANCH_ID);
      res.json({ ok: true, promoCodes });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت کدهای تخفیف' });
    }
  });

  app.post('/api/online-store/promo-codes', requireOnlineSettingsAccess, async (req: AuthReq, res: Response) => {
    try {
      const promo = await upsertPromoCodeAdmin(req.branchId || DEFAULT_BRANCH_ID, req.body || {});
      res.status(201).json({ ok: true, promoCode: promo });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت کد تخفیف' });
    }
  });

  app.put('/api/online-store/promo-codes/:id', requireOnlineSettingsAccess, async (req: AuthReq, res: Response) => {
    try {
      const promo = await upsertPromoCodeAdmin(req.branchId || DEFAULT_BRANCH_ID, {
        ...(req.body || {}),
        id: String(req.params.id || ''),
      });
      res.json({ ok: true, promoCode: promo });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ویرایش کد تخفیف' });
    }
  });

  app.delete('/api/online-store/promo-codes/:id', requireOnlineSettingsAccess, async (req: AuthReq, res: Response) => {
    try {
      await deletePromoCodeAdmin(req.branchId || DEFAULT_BRANCH_ID, String(req.params.id || ''));
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف کد تخفیف' });
    }
  });

  app.get('/api/online-store/reviews', requireOnlineStoreView, async (req: AuthReq, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? (req.query.status as any) : 'all';
      const reviews = await listReviewsAdmin(req.branchId || DEFAULT_BRANCH_ID, status);
      res.json({ ok: true, reviews });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت دیدگاه‌های مشتریان' });
    }
  });

  app.patch('/api/online-store/reviews/:id', requireOnlineOrdersAccess, async (req: AuthReq, res: Response) => {
    try {
      const review = await moderateReviewAdmin(
        req.branchId || DEFAULT_BRANCH_ID,
        String(req.params.id || ''),
        req.body?.status,
        req.body?.adminReply
      );
      res.json({ ok: true, review });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تغییر وضعیت دیدگاه' });
    }
  });

  app.delete('/api/online-store/reviews/:id', requireOnlineOrdersAccess, async (req: AuthReq, res: Response) => {
    try {
      await deleteReviewAdmin(req.branchId || DEFAULT_BRANCH_ID, String(req.params.id || ''));
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف دیدگاه' });
    }
  });

  // ==========================================================================
  // D. CUSTOMER WALLET & CASHBACK PREVIEW (/api/shop/customer/wallet, /api/shop/cashback/preview)
  // ==========================================================================

  app.get('/api/shop/customer/wallet', async (req: Request, res: Response) => {
    try {
      const { token } = extractCustomerToken(req);
      const authCustomer = token ? await getAuthenticatedCustomerByToken(token) : null;
      if (!authCustomer) {
        res.status(401).json({ ok: false, error: 'برای مشاهده کیف پول ابتدا وارد حساب کاربری خود شوید.' });
        return;
      }
      const branchRef = String(req.query.branch || authCustomer.defaultBranchId || DEFAULT_BRANCH_ID);
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : branchRef;

      const wallet = await getCustomerWalletSummary(resolvedBranchId, authCustomer.mobile);
      res.json({ ok: true, wallet: { ...wallet, customerName: authCustomer.fullName } });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت اطلاعات کیف پول' });
    }
  });

  app.post('/api/shop/cashback/preview', publicOrderLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const branchRef = String(body.branchId || body.branchSlug || DEFAULT_BRANCH_ID);
      const resolvedBranchId = isPostgresModeActive()
        ? (await resolveBranchRecord(branchRef)).id
        : branchRef;

      const { token, source } = extractCustomerToken(req);
      if (source === 'cookie' && !isCsrfSafeForCookieMutation(req)) {
        res.status(403).json({ ok: false, error: 'درخواست نامعتبر است.' });
        return;
      }
      const authCustomer = token ? await getAuthenticatedCustomerByToken(token) : null;

      const rawLines = Array.isArray(body.lines) ? body.lines : [];
      const lines = rawLines
        .filter((l: any) => l && l.productId)
        .map((l: any) => ({
          productId: String(l.productId),
          netLineRial: Math.max(0, Math.floor(Number(l.netLineRial || 0))),
        }));

      const preview = await previewOrderCashbackAndWallet({
        branchId: resolvedBranchId,
        customerMobile: authCustomer?.mobile,
        lines,
        orderProductsSubtotalRial: Math.max(0, Math.floor(Number(body.orderProductsSubtotalRial || 0))),
        promoDiscountRial: Math.max(0, Math.floor(Number(body.promoDiscountRial || 0))),
        deliveryFeeRial: Math.max(0, Math.floor(Number(body.deliveryFeeRial || 0))),
        packagingFeeRial: Math.max(0, Math.floor(Number(body.packagingFeeRial || 0))),
        useWalletCredit: Boolean(authCustomer && body.useWalletCredit),
        requestedWalletCreditRial:
          authCustomer && Number(body.requestedWalletCreditRial || 0) > 0
            ? Math.floor(Number(body.requestedWalletCreditRial))
            : undefined,
        channel: 'online',
      });

      res.json({ ok: true, preview });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در محاسبه پیش‌نمایش کش‌بک و کیف پول' });
    }
  });

  // ==========================================================================
  // E. ADMIN CASHBACK CAMPAIGNS, WALLET DIRECTORY & POS CASHIER DESK (/api/admin/cashback/*)
  // ==========================================================================

  const requireCashbackAdmin = requireStaffPermission(
    (u) =>
      canManageSmsAndCampaigns(u) ||
      canAccessSubTabOrModule(u, 'customers', 'cashback') ||
      canManageOnlineStoreSettings(u),
    'شما مجوز مدیریت کمپین‌های کش‌بک و کیف پول را ندارید.'
  );

  const requirePosWalletDeskAccess = requireStaffPermission(
    (u) =>
      canAccessSubTabOrModule(u, 'customers', 'cashback') ||
      canAccessTab(u, 'pos') ||
      canConfirmOnlinePayment(u) ||
      canManageSmsAndCampaigns(u),
    'شما مجوز دسترسی به میز مصرف اعتبار صندوق را ندارید.'
  );

  const requireCashbackDelete = requireStaffPermission(
    (u) => canDeleteCustomerCashback(u),
    'شما مجوز حذف کش‌بک و پاداش مشتری را ندارید.'
  );

  app.get('/api/admin/cashback/overview', requireCashbackAdmin, async (req: AuthReq, res: Response) => {
    try {
      const overview = await getCashbackAdminOverview(req.branchId || DEFAULT_BRANCH_ID);
      res.json({ ok: true, overview });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت آمار کش‌بک' });
    }
  });

  app.get('/api/admin/cashback/campaigns', requireCashbackAdmin, async (req: AuthReq, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? (req.query.status as any) : 'all';
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const campaigns = await listCashbackCampaigns(req.branchId || DEFAULT_BRANCH_ID, { status, search });
      res.json({ ok: true, campaigns });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت لیست کمپین‌های کش‌بک' });
    }
  });

  app.post('/api/admin/cashback/campaigns', requireCashbackAdmin, async (req: AuthReq, res: Response) => {
    try {
      const actor = req.authUser?.fullName || req.authUser?.username || 'admin';
      const campaign = await upsertCashbackCampaign(
        req.branchId || DEFAULT_BRANCH_ID,
        req.body || {},
        actor
      );
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser || null,
        'cashback_campaign_saved',
        { campaignId: campaign.id, name: campaign.name, status: campaign.status },
        getClientIp(req)
      ).catch(() => {});
      res.status(201).json({ ok: true, campaign });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت کمپین کش‌بک' });
    }
  });

  app.put('/api/admin/cashback/campaigns/:id', requireCashbackAdmin, async (req: AuthReq, res: Response) => {
    try {
      const actor = req.authUser?.fullName || req.authUser?.username || 'admin';
      const campaign = await upsertCashbackCampaign(
        req.branchId || DEFAULT_BRANCH_ID,
        { ...(req.body || {}), id: String(req.params.id || '') },
        actor
      );
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser || null,
        'cashback_campaign_updated',
        { campaignId: campaign.id, name: campaign.name, status: campaign.status },
        getClientIp(req)
      ).catch(() => {});
      res.json({ ok: true, campaign });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ویرایش کمپین کش‌بک' });
    }
  });

  app.patch('/api/admin/cashback/campaigns/:id/status', requireCashbackAdmin, async (req: AuthReq, res: Response) => {
    try {
      const actor = req.authUser?.fullName || req.authUser?.username || 'admin';
      const campaign = await updateCashbackCampaignStatus(
        req.branchId || DEFAULT_BRANCH_ID,
        String(req.params.id || ''),
        req.body?.status,
        actor
      );
      res.json({ ok: true, campaign });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در تغییر وضعیت کمپین' });
    }
  });

  app.delete('/api/admin/cashback/campaigns/:id', requireCashbackAdmin, async (req: AuthReq, res: Response) => {
    try {
      await deleteCashbackCampaign(req.branchId || DEFAULT_BRANCH_ID, String(req.params.id || ''));
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف کمپین کش‌بک' });
    }
  });

  app.get('/api/admin/cashback/grants', requireCashbackAdmin, async (req: AuthReq, res: Response) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const channel = typeof req.query.channel === 'string' ? req.query.channel : undefined;
      const grants = await listAdminCashbackGrantsDirectory(req.branchId || DEFAULT_BRANCH_ID, {
        search,
        status,
        channel,
      });
      res.json({ ok: true, grants });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت جدول کش‌بک مشتریان' });
    }
  });

  app.delete(
    '/api/admin/cashback/grants/:grantId',
    requireCashbackAdmin,
    requireCashbackDelete,
    async (req: AuthReq, res: Response) => {
      try {
        const branchId = req.branchId || DEFAULT_BRANCH_ID;
        const actor = req.authUser?.fullName || req.authUser?.username || 'admin';
        const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
        const result = await deleteCustomerCashbackGrant({
          branchId,
          grantId: String(req.params.grantId || ''),
          actorName: actor,
          reason,
        });
        await writeOnlineAuditLog(
          branchId,
          req.authUser || null,
          'cashback_grant_deleted',
          {
            grantId: result.grantId,
            mode: result.mode,
            customerMobile: result.customerMobile,
            campaignName: result.campaignName,
            sourceOrderCode: result.sourceOrderCode,
            removedRial: result.removedRial,
            reason: reason || null,
          },
          getClientIp(req)
        ).catch(() => {});
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف کش‌بک مشتری' });
      }
    }
  );

  app.delete(
    '/api/admin/cashback/wallets/:mobile/grants',
    requireCashbackAdmin,
    requireCashbackDelete,
    async (req: AuthReq, res: Response) => {
      try {
        const branchId = req.branchId || DEFAULT_BRANCH_ID;
        const actor = req.authUser?.fullName || req.authUser?.username || 'admin';
        const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
        const result = await deleteCustomerWalletAllCashback({
          branchId,
          customerMobile: String(req.params.mobile || ''),
          actorName: actor,
          reason,
        });
        await writeOnlineAuditLog(
          branchId,
          req.authUser || null,
          'cashback_wallet_cleared',
          {
            customerMobile: result.customerMobile,
            deletedCount: result.deletedCount,
            voidedRemainingCount: result.voidedRemainingCount,
            skippedCount: result.skippedCount,
            removedRial: result.removedRial,
            reason: reason || null,
          },
          getClientIp(req)
        ).catch(() => {});
        res.json(result);
      } catch (err: any) {
        res.status(400).json({ ok: false, error: err?.message || 'خطا در حذف کش‌بک‌های مشتری' });
      }
    }
  );

  app.get('/api/admin/cashback/wallets', requireCashbackAdmin, async (req: AuthReq, res: Response) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const wallets = await listAdminWalletDirectory(req.branchId || DEFAULT_BRANCH_ID, search);
      res.json({ ok: true, wallets });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: 'خطا در دریافت فهرست کیف پول مشتریان' });
    }
  });

  app.get('/api/admin/cashback/wallets/:mobile', requirePosWalletDeskAccess, async (req: AuthReq, res: Response) => {
    try {
      const wallet = await getCustomerWalletSummary(
        req.branchId || DEFAULT_BRANCH_ID,
        String(req.params.mobile || '')
      );
      res.json({ ok: true, wallet });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در دریافت جزئیات کیف پول مشتری' });
    }
  });

  // POS Cashier Wallet Desk (No OTP — instant cashier workflow with full audit log)
  app.post('/api/admin/cashback/pos-desk/lookup', requirePosWalletDeskAccess, async (req: AuthReq, res: Response) => {
    try {
      const mobile = String(req.body?.mobile || '').trim();
      const wallet = await lookupCustomerWalletForPosDesk(req.branchId || DEFAULT_BRANCH_ID, mobile);
      res.json({ ok: true, wallet });
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در استعلام کیف پول مشتری' });
    }
  });

  app.post('/api/admin/cashback/pos-desk/reserve', requirePosWalletDeskAccess, async (req: AuthReq, res: Response) => {
    try {
      const actor = req.authUser?.fullName || req.authUser?.username || 'cashier';
      const result = await reserveWalletForPosDesk(
        req.branchId || DEFAULT_BRANCH_ID,
        {
          customerMobile: String(req.body?.customerMobile || ''),
          invoiceAmountRial: Number(req.body?.invoiceAmountRial || 0),
          requestedAmountRial:
            req.body?.requestedAmountRial !== undefined ? Number(req.body.requestedAmountRial) : undefined,
          posInvoiceNumber: typeof req.body?.posInvoiceNumber === 'string' ? req.body.posInvoiceNumber : undefined,
          ttlMinutes: req.body?.ttlMinutes !== undefined ? Number(req.body.ttlMinutes) : 15,
        },
        actor
      );
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در رزرو اعتبار کیف پول' });
    }
  });

  app.post('/api/admin/cashback/pos-desk/consume', requirePosWalletDeskAccess, async (req: AuthReq, res: Response) => {
    try {
      const actor = req.authUser?.fullName || req.authUser?.username || 'cashier';
      const result = await consumeWalletAtPosDesk(
        req.branchId || DEFAULT_BRANCH_ID,
        {
          reservationId: typeof req.body?.reservationId === 'string' ? req.body.reservationId : undefined,
          orderId: typeof req.body?.orderId === 'string' ? req.body.orderId : undefined,
          customerMobile: typeof req.body?.customerMobile === 'string' ? req.body.customerMobile : undefined,
          invoiceAmountRial:
            req.body?.invoiceAmountRial !== undefined ? Number(req.body.invoiceAmountRial) : undefined,
          requestedAmountRial:
            req.body?.requestedAmountRial !== undefined ? Number(req.body.requestedAmountRial) : undefined,
          posInvoiceNumber: typeof req.body?.posInvoiceNumber === 'string' ? req.body.posInvoiceNumber : undefined,
          note: typeof req.body?.note === 'string' ? req.body.note : undefined,
        },
        actor
      );
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      await writeOnlineAuditLog(
        req.branchId || DEFAULT_BRANCH_ID,
        req.authUser || null,
        'pos_desk_wallet_consumed',
        {
          consumedRial: result.consumedRial,
          posReceiptCode: result.reservation?.posReceiptCode || null,
          posInvoiceNumber: result.reservation?.posInvoiceNumber || null,
          customerMobile: result.reservation?.customerMobile || null,
        },
        getClientIp(req)
      ).catch(() => {});
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در ثبت مصرف اعتبار در صندوق' });
    }
  });

  app.post('/api/admin/cashback/pos-desk/release', requirePosWalletDeskAccess, async (req: AuthReq, res: Response) => {
    try {
      const actor = req.authUser?.fullName || req.authUser?.username || 'cashier';
      const result = await releasePosDeskReservation(
        req.branchId || DEFAULT_BRANCH_ID,
        String(req.body?.reservationId || ''),
        actor,
        typeof req.body?.reason === 'string' ? req.body.reason : undefined
      );
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ ok: false, error: err?.message || 'خطا در آزادسازی رزرو صندوق' });
    }
  });
}
