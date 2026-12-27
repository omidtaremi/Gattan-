/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Additive Backend Repository for GATTAN Online Storefront Engagement:
 *  - Promo Codes & Redemptions (online_promo_codes, online_promo_redemptions)
 *  - Customer Wishlists (online_customer_wishlists)
 *  - Product Reviews & Ratings with Admin Moderation (online_product_reviews)
 *
 * All schema operations are strictly additive (CREATE TABLE IF NOT EXISTS /
 * ADD COLUMN IF NOT EXISTS) so existing PostgreSQL tables and data are never
 * modified destructively. Works in both PostgreSQL and local dev preview modes.
 */

import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';
import {
  normalizeIranianMobile,
  type OnlineProductReviewRecord,
  type OnlinePromoCodeRecord,
  type ProductRatingSummary,
  type ProductReviewStatus,
  type PromoDiscountType,
  type PromoValidationResult,
} from '../shared/onlineStore.ts';
import {
  ensurePostgresReady,
  getLastPostgresError,
  getPgPoolAsync,
  isPostgresModeActive,
} from './pgDb.ts';

function toSafeIntegerRial(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

import { isProductionEnv } from './envMode.ts';

const ensuredEngagementBranches = new Set<string>();

const ENGAGEMENT_DDL = `
ALTER TABLE IF EXISTS online_orders
  ADD COLUMN IF NOT EXISTS promo_code TEXT;

CREATE TABLE IF NOT EXISTS online_promo_codes (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  code TEXT NOT NULL,
  title_fa TEXT NOT NULL DEFAULT '',
  discount_type TEXT NOT NULL DEFAULT 'percent',
  discount_value BIGINT NOT NULL DEFAULT 0,
  max_discount_rial BIGINT NOT NULL DEFAULT 0,
  min_order_rial BIGINT NOT NULL DEFAULT 0,
  max_uses_total INTEGER NOT NULL DEFAULT 0,
  max_uses_per_customer INTEGER NOT NULL DEFAULT 0,
  used_count INTEGER NOT NULL DEFAULT 0,
  starts_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);

CREATE INDEX IF NOT EXISTS idx_online_promo_codes_branch_code
  ON online_promo_codes (branch_id, code);

CREATE TABLE IF NOT EXISTS online_promo_redemptions (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  promo_id TEXT NOT NULL REFERENCES online_promo_codes(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_mobile TEXT NOT NULL DEFAULT '',
  discount_rial BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_promo_redemptions_promo_mobile
  ON online_promo_redemptions (promo_id, customer_mobile);

CREATE TABLE IF NOT EXISTS online_customer_wishlists (
  branch_id TEXT NOT NULL,
  customer_account_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, customer_account_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_online_customer_wishlists_account
  ON online_customer_wishlists (branch_id, customer_account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS online_product_reviews (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL DEFAULT '',
  customer_account_id TEXT,
  customer_mobile TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
  comment TEXT NOT NULL,
  is_verified_buyer BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending',
  admin_reply TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_product_reviews_product_status
  ON online_product_reviews (branch_id, product_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_online_product_reviews_branch_status
  ON online_product_reviews (branch_id, status, created_at DESC);
`;

interface LocalEngagementStore {
  promos: Map<string, OnlinePromoCodeRecord>;
  redemptions: Array<{
    id: string;
    promoId: string;
    code: string;
    orderId: string;
    customerMobile: string;
    discountRial: number;
    createdAt: string;
  }>;
  wishlists: Map<string, string[]>; // key: customerAccountId -> productIds[]
  reviews: Map<string, OnlineProductReviewRecord & { customerAccountId?: string; customerMobile?: string }>;
}

const localEngagementByBranch = new Map<string, LocalEngagementStore>();

function getLocalEngagementStore(branchId: string): LocalEngagementStore {
  const safeBranch = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
  let store = localEngagementByBranch.get(safeBranch);
  if (!store) {
    store = {
      promos: new Map(),
      redemptions: [],
      wishlists: new Map(),
      reviews: new Map(),
    };
    localEngagementByBranch.set(safeBranch, store);
  }
  return store;
}

async function getEngagementPool(
  branchId?: string
): Promise<{ pool: Pool | null; branchId: string }> {
  const safeBranch = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
  if (!isPostgresModeActive()) {
    await ensurePostgresReady();
  }
  if (!isPostgresModeActive()) {
    if (isProductionEnv) {
      const reason = getLastPostgresError();
      throw new Error(
        reason
          ? `پایگاه داده PostgreSQL در محیط عملیاتی متصل نیست: ${reason}`
          : 'پایگاه داده PostgreSQL در محیط عملیاتی متصل نیست.'
      );
    }
    return { pool: null, branchId: safeBranch };
  }
  const pool = await getPgPoolAsync(safeBranch);
  if (!pool) {
    throw new Error('اتصال به پایگاه داده شعبه برقرار نشد.');
  }
  if (!ensuredEngagementBranches.has(safeBranch)) {
    await pool.query(ENGAGEMENT_DDL);
    ensuredEngagementBranches.add(safeBranch);
  }
  return { pool, branchId: safeBranch };
}

export function normalizePromoCode(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '')
    .slice(0, 40);
}

function mapPromoRow(r: any): OnlinePromoCodeRecord {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    code: String(r.code),
    titleFa: String(r.title_fa || ''),
    discountType: r.discount_type === 'fixed_rial' ? 'fixed_rial' : 'percent',
    discountValue: Number(r.discount_value || 0),
    maxDiscountRial: Number(r.max_discount_rial || 0),
    minOrderRial: Number(r.min_order_rial || 0),
    maxUsesTotal: Number(r.max_uses_total || 0),
    maxUsesPerCustomer: Number(r.max_uses_per_customer || 0),
    usedCount: Number(r.used_count || 0),
    startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null,
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    isActive: Boolean(r.is_active),
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
  };
}

function computePromoDiscount(
  promo: OnlinePromoCodeRecord,
  subtotalRial: number
): number {
  const safeSubtotal = Math.max(0, toSafeIntegerRial(subtotalRial));
  if (safeSubtotal <= 0) return 0;
  let rawDiscount = 0;
  if (promo.discountType === 'percent') {
    const pct = Math.max(0, Math.min(100, Number(promo.discountValue || 0)));
    rawDiscount = Math.floor((safeSubtotal * pct) / 100);
    if (promo.maxDiscountRial > 0) {
      rawDiscount = Math.min(rawDiscount, toSafeIntegerRial(promo.maxDiscountRial));
    }
  } else {
    rawDiscount = toSafeIntegerRial(promo.discountValue);
  }
  return Math.max(0, Math.min(safeSubtotal, rawDiscount));
}

// ============================================================================
// 1. PROMO CODES
// ============================================================================

export async function validatePromoCodeForBranch(
  branchId: string,
  rawCode: string,
  subtotalRial: number,
  customerMobile?: string
): Promise<PromoValidationResult & { promo?: OnlinePromoCodeRecord }> {
  const code = normalizePromoCode(rawCode);
  if (!code) {
    return {
      valid: false,
      code: '',
      discountRial: 0,
      messageFa: 'لطفاً کد تخفیف را وارد کنید.',
    };
  }

  const safeSubtotal = Math.max(0, toSafeIntegerRial(subtotalRial));
  const normMobile = customerMobile ? normalizeIranianMobile(customerMobile) : '';
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);

  let promo: OnlinePromoCodeRecord | null = null;
  let customerUses = 0;

  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    for (const p of store.promos.values()) {
      if (p.code === code) {
        promo = p;
        break;
      }
    }
    if (promo && normMobile) {
      customerUses = store.redemptions.filter(
        (r) => r.promoId === promo!.id && r.customerMobile === normMobile
      ).length;
    }
  } else {
    const { rows } = await pool.query(
      `SELECT * FROM online_promo_codes WHERE branch_id = $1 AND UPPER(code) = $2 LIMIT 1`,
      [safeBranch, code]
    );
    if (rows[0]) {
      promo = mapPromoRow(rows[0]);
      if (normMobile && promo.maxUsesPerCustomer > 0) {
        const { rows: cntRows } = await pool.query(
          `SELECT COUNT(*)::int AS cnt FROM online_promo_redemptions
           WHERE promo_id = $1 AND customer_mobile = $2`,
          [promo.id, normMobile]
        );
        customerUses = Number(cntRows[0]?.cnt || 0);
      }
    }
  }

  if (!promo) {
    return {
      valid: false,
      code,
      discountRial: 0,
      messageFa: 'کد تخفیف واردشده معتبر نیست.',
    };
  }

  if (!promo.isActive) {
    return {
      valid: false,
      code: promo.code,
      discountRial: 0,
      messageFa: 'این کد تخفیف در حال حاضر غیرفعال است.',
    };
  }

  const now = Date.now();
  if (promo.startsAt && new Date(promo.startsAt).getTime() > now) {
    return {
      valid: false,
      code: promo.code,
      discountRial: 0,
      messageFa: 'زمان شروع استفاده از این کد تخفیف هنوز فرا نرسیده است.',
    };
  }
  if (promo.expiresAt && new Date(promo.expiresAt).getTime() < now) {
    return {
      valid: false,
      code: promo.code,
      discountRial: 0,
      messageFa: 'مهلت استفاده از این کد تخفیف به پایان رسیده است.',
    };
  }

  if (promo.maxUsesTotal > 0 && promo.usedCount >= promo.maxUsesTotal) {
    return {
      valid: false,
      code: promo.code,
      discountRial: 0,
      messageFa: 'ظرفیت استفاده از این کد تخفیف تکمیل شده است.',
    };
  }

  if (promo.maxUsesPerCustomer > 0 && normMobile && customerUses >= promo.maxUsesPerCustomer) {
    return {
      valid: false,
      code: promo.code,
      discountRial: 0,
      messageFa: 'سقف استفاده شما از این کد تخفیف تکمیل شده است.',
    };
  }

  if (promo.minOrderRial > 0 && safeSubtotal < promo.minOrderRial) {
    const minToman = Math.round(promo.minOrderRial / 10).toLocaleString('fa-IR');
    return {
      valid: false,
      code: promo.code,
      discountRial: 0,
      messageFa: `حداقل مبلغ سبد خرید برای این کد تخفیف ${minToman} تومان است.`,
    };
  }

  const discountRial = computePromoDiscount(promo, safeSubtotal);
  if (discountRial <= 0) {
    return {
      valid: false,
      code: promo.code,
      discountRial: 0,
      messageFa: 'این کد تخفیف برای مبلغ فعلی سبد خرید قابل اعمال نیست.',
    };
  }

  return {
    valid: true,
    code: promo.code,
    titleFa: promo.titleFa || promo.code,
    discountType: promo.discountType,
    discountValue: promo.discountValue,
    discountRial,
    messageFa: promo.titleFa
      ? `کد «${promo.titleFa}» با موفقیت اعمال شد.`
      : `کد تخفیف ${promo.code} با موفقیت اعمال شد.`,
    promo,
  };
}

export async function recordPromoRedemption(
  branchId: string,
  params: {
    promoId: string;
    code: string;
    orderId: string;
    customerMobile: string;
    discountRial: number;
  },
  pgClient?: PoolClient
): Promise<void> {
  const safeBranch = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
  const redemptionId = `prmd-${crypto.randomUUID()}`;
  const normMobile = normalizeIranianMobile(params.customerMobile);

  if (pgClient) {
    const pRes = await pgClient.query(
      `SELECT * FROM online_promo_codes
       WHERE id = $1 AND branch_id = $2
       FOR UPDATE`,
      [params.promoId, safeBranch]
    );
    if (!pRes.rows[0]) {
      throw new Error('کد تخفیف یافت نشد.');
    }
    const lockedPromo = mapPromoRow(pRes.rows[0]);
    const nowMs = Date.now();
    if (!lockedPromo.isActive) {
      throw new Error('این کد تخفیف غیرفعال است.');
    }
    if (lockedPromo.startsAt && new Date(lockedPromo.startsAt).getTime() > nowMs) {
      throw new Error('زمان شروع استفاده از این کد تخفیف هنوز فرا نرسیده است.');
    }
    if (lockedPromo.expiresAt && new Date(lockedPromo.expiresAt).getTime() < nowMs) {
      throw new Error('مهلت استفاده از این کد تخفیف به پایان رسیده است.');
    }
    if (lockedPromo.maxUsesTotal > 0 && lockedPromo.usedCount >= lockedPromo.maxUsesTotal) {
      throw new Error('ظرفیت استفاده از این کد تخفیف تکمیل شده است.');
    }
    if (lockedPromo.maxUsesPerCustomer > 0 && normMobile) {
      const { rows: cntRows } = await pgClient.query(
        `SELECT COUNT(*)::int AS cnt FROM online_promo_redemptions
         WHERE promo_id = $1 AND customer_mobile = $2`,
        [params.promoId, normMobile]
      );
      if (Number(cntRows[0]?.cnt || 0) >= lockedPromo.maxUsesPerCustomer) {
        throw new Error('سقف استفاده شما از این کد تخفیف تکمیل شده است.');
      }
    }
    await pgClient.query(
      `UPDATE online_promo_codes
       SET used_count = used_count + 1, updated_at = NOW()
       WHERE id = $1 AND branch_id = $2`,
      [params.promoId, safeBranch]
    );
    await pgClient.query(
      `INSERT INTO online_promo_redemptions
         (id, branch_id, promo_id, code, order_id, customer_mobile, discount_rial)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        redemptionId,
        safeBranch,
        params.promoId,
        normalizePromoCode(params.code),
        params.orderId,
        normMobile,
        toSafeIntegerRial(params.discountRial),
      ]
    );
    return;
  }

  const { pool } = await getEngagementPool(safeBranch);
  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    const existing = store.promos.get(params.promoId);
    if (existing) {
      existing.usedCount += 1;
      existing.updatedAt = new Date().toISOString();
    }
    store.redemptions.push({
      id: redemptionId,
      promoId: params.promoId,
      code: normalizePromoCode(params.code),
      orderId: params.orderId,
      customerMobile: normMobile,
      discountRial: toSafeIntegerRial(params.discountRial),
      createdAt: new Date().toISOString(),
    });
    return;
  }

  await pool.query(
    `UPDATE online_promo_codes
     SET used_count = used_count + 1, updated_at = NOW()
     WHERE id = $1 AND branch_id = $2`,
    [params.promoId, safeBranch]
  );
  await pool.query(
    `INSERT INTO online_promo_redemptions
       (id, branch_id, promo_id, code, order_id, customer_mobile, discount_rial)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      redemptionId,
      safeBranch,
      params.promoId,
      normalizePromoCode(params.code),
      params.orderId,
      normMobile,
      toSafeIntegerRial(params.discountRial),
    ]
  );
}

export function releaseLocalPromoRedemptionsForOrder(branchId: string, orderId: string): number {
  const safeBranch = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
  const store = getLocalEngagementStore(safeBranch);
  const matching = store.redemptions.filter((r) => r.orderId === orderId);
  if (matching.length === 0) return 0;
  const nowIso = new Date().toISOString();
  for (const r of matching) {
    const promo = store.promos.get(r.promoId);
    if (promo) {
      promo.usedCount = Math.max(0, promo.usedCount - 1);
      promo.updatedAt = nowIso;
    }
  }
  store.redemptions = store.redemptions.filter((r) => r.orderId !== orderId);
  return matching.length;
}

export async function listPromoCodesAdmin(branchId: string): Promise<OnlinePromoCodeRecord[]> {
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    return Array.from(store.promos.values()).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
  }
  const { rows } = await pool.query(
    `SELECT * FROM online_promo_codes WHERE branch_id = $1 ORDER BY created_at DESC`,
    [safeBranch]
  );
  return rows.map(mapPromoRow);
}

export async function upsertPromoCodeAdmin(
  branchId: string,
  input: {
    id?: string;
    code: string;
    titleFa?: string;
    discountType: PromoDiscountType;
    discountValue: number;
    maxDiscountRial?: number;
    minOrderRial?: number;
    maxUsesTotal?: number;
    maxUsesPerCustomer?: number;
    startsAt?: string | null;
    expiresAt?: string | null;
    isActive?: boolean;
  }
): Promise<OnlinePromoCodeRecord> {
  const code = normalizePromoCode(input.code);
  if (code.length < 3 || !/^[A-Z0-9_-]{3,40}$/.test(code)) {
    throw new Error('کد تخفیف باید بین ۳ تا ۴۰ کاراکتر انگلیسی یا عدد باشد (مثال: GATTAN15).');
  }
  const discountType: PromoDiscountType =
    input.discountType === 'fixed_rial' ? 'fixed_rial' : 'percent';
  const discountValue =
    discountType === 'percent'
      ? Math.max(1, Math.min(100, Math.round(Number(input.discountValue || 0))))
      : Math.max(1000, toSafeIntegerRial(input.discountValue));
  const maxDiscountRial = Math.max(0, toSafeIntegerRial(input.maxDiscountRial || 0));
  const minOrderRial = Math.max(0, toSafeIntegerRial(input.minOrderRial || 0));
  const maxUsesTotal = Math.max(0, Math.floor(Number(input.maxUsesTotal || 0)));
  const maxUsesPerCustomer = Math.max(0, Math.floor(Number(input.maxUsesPerCustomer || 0)));
  const titleFa = String(input.titleFa || '').trim().slice(0, 120);
  const isActive = input.isActive !== false;

  const parseDateOrNull = (val?: string | null): string | null => {
    if (!val || !String(val).trim()) return null;
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString();
  };

  const startsAt = parseDateOrNull(input.startsAt);
  const expiresAt = parseDateOrNull(input.expiresAt);

  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  const nowIso = new Date().toISOString();
  const id = input.id && String(input.id).trim() ? String(input.id).trim() : `prm-${crypto.randomUUID()}`;

  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    for (const existing of store.promos.values()) {
      if (existing.code === code && existing.id !== id) {
        throw new Error('این کد تخفیف قبلاً ثبت شده است.');
      }
    }
    const prev = store.promos.get(id);
    const rec: OnlinePromoCodeRecord = {
      id,
      branchId: safeBranch,
      code,
      titleFa,
      discountType,
      discountValue,
      maxDiscountRial,
      minOrderRial,
      maxUsesTotal,
      maxUsesPerCustomer,
      usedCount: prev?.usedCount || 0,
      startsAt,
      expiresAt,
      isActive,
      createdAt: prev?.createdAt || nowIso,
      updatedAt: nowIso,
    };
    store.promos.set(id, rec);
    return rec;
  }

  if (input.id) {
    const { rows } = await pool.query(
      `UPDATE online_promo_codes
       SET code = $3, title_fa = $4, discount_type = $5, discount_value = $6,
           max_discount_rial = $7, min_order_rial = $8, max_uses_total = $9,
           max_uses_per_customer = $10, starts_at = $11, expires_at = $12,
           is_active = $13, updated_at = NOW()
       WHERE id = $1 AND branch_id = $2
       RETURNING *`,
      [
        id,
        safeBranch,
        code,
        titleFa,
        discountType,
        discountValue,
        maxDiscountRial,
        minOrderRial,
        maxUsesTotal,
        maxUsesPerCustomer,
        startsAt,
        expiresAt,
        isActive,
      ]
    );
    if (!rows[0]) {
      throw new Error('کد تخفیف مورد نظر یافت نشد.');
    }
    return mapPromoRow(rows[0]);
  }

  const { rows } = await pool.query(
    `INSERT INTO online_promo_codes
       (id, branch_id, code, title_fa, discount_type, discount_value, max_discount_rial,
        min_order_rial, max_uses_total, max_uses_per_customer, starts_at, expires_at, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING *`,
    [
      id,
      safeBranch,
      code,
      titleFa,
      discountType,
      discountValue,
      maxDiscountRial,
      minOrderRial,
      maxUsesTotal,
      maxUsesPerCustomer,
      startsAt,
      expiresAt,
      isActive,
    ]
  );
  return mapPromoRow(rows[0]);
}

export async function deletePromoCodeAdmin(branchId: string, promoId: string): Promise<boolean> {
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  if (!pool) {
    return getLocalEngagementStore(safeBranch).promos.delete(promoId);
  }
  const { rowCount } = await pool.query(
    `DELETE FROM online_promo_codes WHERE id = $1 AND branch_id = $2`,
    [promoId, safeBranch]
  );
  return (rowCount || 0) > 0;
}

// ============================================================================
// 2. CUSTOMER WISHLISTS
// ============================================================================

export async function getCustomerWishlist(
  branchId: string,
  customerAccountId: string
): Promise<string[]> {
  const accId = String(customerAccountId || '').trim();
  if (!accId) return [];
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  if (!pool) {
    return [...(getLocalEngagementStore(safeBranch).wishlists.get(accId) || [])];
  }
  const { rows } = await pool.query(
    `SELECT product_id FROM online_customer_wishlists
     WHERE branch_id = $1 AND customer_account_id = $2
     ORDER BY created_at DESC`,
    [safeBranch, accId]
  );
  return rows.map((r: any) => String(r.product_id));
}

export async function addCustomerWishlistItem(
  branchId: string,
  customerAccountId: string,
  productId: string
): Promise<string[]> {
  const accId = String(customerAccountId || '').trim();
  const prodId = String(productId || '').trim().slice(0, 120);
  if (!accId || !prodId) throw new Error('شناسه محصول معتبر نیست.');

  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    const list = store.wishlists.get(accId) || [];
    if (!list.includes(prodId)) {
      list.unshift(prodId);
      store.wishlists.set(accId, list.slice(0, 100));
    }
    return [...(store.wishlists.get(accId) || [])];
  }

  await pool.query(
    `INSERT INTO online_customer_wishlists (branch_id, customer_account_id, product_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (branch_id, customer_account_id, product_id) DO NOTHING`,
    [safeBranch, accId, prodId]
  );
  return getCustomerWishlist(safeBranch, accId);
}

export async function removeCustomerWishlistItem(
  branchId: string,
  customerAccountId: string,
  productId: string
): Promise<string[]> {
  const accId = String(customerAccountId || '').trim();
  const prodId = String(productId || '').trim().slice(0, 120);
  if (!accId || !prodId) return [];

  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    const next = (store.wishlists.get(accId) || []).filter((id) => id !== prodId);
    store.wishlists.set(accId, next);
    return [...next];
  }

  await pool.query(
    `DELETE FROM online_customer_wishlists
     WHERE branch_id = $1 AND customer_account_id = $2 AND product_id = $3`,
    [safeBranch, accId, prodId]
  );
  return getCustomerWishlist(safeBranch, accId);
}

export async function mergeCustomerWishlistItems(
  branchId: string,
  customerAccountId: string,
  productIds: string[]
): Promise<string[]> {
  const accId = String(customerAccountId || '').trim();
  if (!accId) return [];
  const cleanIds = Array.from(
    new Set(
      (Array.isArray(productIds) ? productIds : [])
        .map((id) => String(id || '').trim().slice(0, 120))
        .filter(Boolean)
    )
  ).slice(0, 100);

  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    const current = store.wishlists.get(accId) || [];
    const merged = Array.from(new Set([...cleanIds, ...current])).slice(0, 100);
    store.wishlists.set(accId, merged);
    return [...merged];
  }

  for (const prodId of cleanIds) {
    await pool.query(
      `INSERT INTO online_customer_wishlists (branch_id, customer_account_id, product_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (branch_id, customer_account_id, product_id) DO NOTHING`,
      [safeBranch, accId, prodId]
    );
  }
  return getCustomerWishlist(safeBranch, accId);
}

// ============================================================================
// 3. PRODUCT REVIEWS & RATINGS (ADMIN-MODERATED)
// ============================================================================

function mapReviewRow(r: any): OnlineProductReviewRecord {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    productId: String(r.product_id),
    productName: String(r.product_name || ''),
    authorName: String(r.author_name || 'مشتری گاتان'),
    rating: Math.max(1, Math.min(5, Number(r.rating || 5))),
    comment: String(r.comment || ''),
    isVerifiedBuyer: Boolean(r.is_verified_buyer),
    status:
      r.status === 'approved' || r.status === 'rejected' ? r.status : 'pending',
    adminReply: String(r.admin_reply || ''),
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
  };
}

export async function getProductRatingSummaries(
  branchId: string
): Promise<Record<string, ProductRatingSummary>> {
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  const result: Record<string, ProductRatingSummary> = {};

  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    const bucket = new Map<string, { sum: number; count: number }>();
    for (const r of store.reviews.values()) {
      if (r.status !== 'approved') continue;
      const prev = bucket.get(r.productId) || { sum: 0, count: 0 };
      prev.sum += r.rating;
      prev.count += 1;
      bucket.set(r.productId, prev);
    }
    for (const [productId, agg] of bucket.entries()) {
      result[productId] = {
        productId,
        avgRating: Math.round((agg.sum / agg.count) * 10) / 10,
        reviewCount: agg.count,
      };
    }
    return result;
  }

  const { rows } = await pool.query(
    `SELECT product_id, ROUND(AVG(rating)::numeric, 1) AS avg_rating, COUNT(*)::int AS review_count
     FROM online_product_reviews
     WHERE branch_id = $1 AND status = 'approved'
     GROUP BY product_id`,
    [safeBranch]
  );
  for (const r of rows) {
    const pid = String(r.product_id);
    result[pid] = {
      productId: pid,
      avgRating: Number(r.avg_rating || 0),
      reviewCount: Number(r.review_count || 0),
    };
  }
  return result;
}

export async function getApprovedProductReviews(
  branchId: string,
  productId: string
): Promise<{
  reviews: OnlineProductReviewRecord[];
  summary: ProductRatingSummary;
}> {
  const pid = String(productId || '').trim().slice(0, 120);
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);

  let reviews: OnlineProductReviewRecord[] = [];
  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    reviews = Array.from(store.reviews.values())
      .filter((r) => r.productId === pid && r.status === 'approved')
      .map(({ customerAccountId: _a, customerMobile: _m, ...sanitized }) => sanitized)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } else {
    const { rows } = await pool.query(
      `SELECT id, branch_id, product_id, product_name, author_name, rating, comment,
              is_verified_buyer, status, admin_reply, created_at, updated_at
       FROM online_product_reviews
       WHERE branch_id = $1 AND product_id = $2 AND status = 'approved'
       ORDER BY created_at DESC
       LIMIT 60`,
      [safeBranch, pid]
    );
    reviews = rows.map(mapReviewRow);
  }

  const count = reviews.length;
  const avg =
    count > 0
      ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / count) * 10) / 10
      : 0;

  return {
    reviews,
    summary: { productId: pid, avgRating: avg, reviewCount: count },
  };
}

export async function getFeaturedApprovedReviews(
  branchId: string,
  limit = 6
): Promise<OnlineProductReviewRecord[]> {
  const safeLimit = Math.max(1, Math.min(12, Math.floor(limit)));
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);

  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    return Array.from(store.reviews.values())
      .filter((r) => r.status === 'approved' && r.rating >= 4)
      .map(({ customerAccountId: _a, customerMobile: _m, ...sanitized }) => sanitized)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, safeLimit);
  }

  const { rows } = await pool.query(
    `SELECT id, branch_id, product_id, product_name, author_name, rating, comment,
            is_verified_buyer, status, admin_reply, created_at, updated_at
     FROM online_product_reviews
     WHERE branch_id = $1 AND status = 'approved' AND rating >= 4
     ORDER BY is_verified_buyer DESC, created_at DESC
     LIMIT $2`,
    [safeBranch, safeLimit]
  );
  return rows.map(mapReviewRow);
}

export async function submitProductReview(
  branchId: string,
  input: {
    productId: string;
    productName?: string;
    customerAccountId: string;
    customerMobile: string;
    authorName: string;
    rating: number;
    comment: string;
  }
): Promise<OnlineProductReviewRecord> {
  const productId = String(input.productId || '').trim().slice(0, 120);
  const productName = String(input.productName || '').trim().slice(0, 140);
  const authorName = String(input.authorName || '').trim().slice(0, 80);
  const comment = String(input.comment || '').trim().slice(0, 600);
  const rating = Math.round(Number(input.rating));

  if (!productId) throw new Error('شناسه محصول نامعتبر است.');
  if (authorName.length < 2) throw new Error('لطفاً نام نمایشی خود را وارد کنید.');
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    throw new Error('امتیاز باید عددی بین ۱ تا ۵ باشد.');
  }
  if (comment.length < 5) {
    throw new Error('متن نظر باید حداقل ۵ کاراکتر باشد.');
  }

  const normMobile = normalizeIranianMobile(input.customerMobile);
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  const reviewId = `rev-${crypto.randomUUID()}`;
  const nowIso = new Date().toISOString();

  let isVerifiedBuyer = false;

  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    const rec: OnlineProductReviewRecord & {
      customerAccountId?: string;
      customerMobile?: string;
    } = {
      id: reviewId,
      branchId: safeBranch,
      productId,
      productName,
      customerAccountId: input.customerAccountId,
      customerMobile: normMobile,
      authorName,
      rating,
      comment,
      isVerifiedBuyer: false,
      status: 'pending',
      adminReply: '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.reviews.set(reviewId, rec);
    const { customerAccountId: _a, customerMobile: _m, ...sanitized } = rec;
    return sanitized;
  }

  // Server-side verified buyer check against existing real online orders
  if (normMobile) {
    const { rows: buyerRows } = await pool.query(
      `SELECT 1
       FROM online_orders o
       JOIN online_order_items i ON i.order_id = o.id
       WHERE o.branch_id = $1
         AND o.customer_mobile = $2
         AND i.product_id = $3
         AND o.order_status NOT IN ('cancelled', 'pending_payment')
       LIMIT 1`,
      [safeBranch, normMobile, productId]
    );
    isVerifiedBuyer = buyerRows.length > 0;
  }

  const { rows } = await pool.query(
    `INSERT INTO online_product_reviews
       (id, branch_id, product_id, product_name, customer_account_id, customer_mobile,
        author_name, rating, comment, is_verified_buyer, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending')
     RETURNING id, branch_id, product_id, product_name, author_name, rating, comment,
               is_verified_buyer, status, admin_reply, created_at, updated_at`,
    [
      reviewId,
      safeBranch,
      productId,
      productName,
      input.customerAccountId || null,
      normMobile,
      authorName,
      rating,
      comment,
      isVerifiedBuyer,
    ]
  );
  return mapReviewRow(rows[0]);
}

export async function listReviewsAdmin(
  branchId: string,
  statusFilter?: ProductReviewStatus | 'all'
): Promise<OnlineProductReviewRecord[]> {
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  const validFilter =
    statusFilter === 'pending' || statusFilter === 'approved' || statusFilter === 'rejected'
      ? statusFilter
      : null;

  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    return Array.from(store.reviews.values())
      .filter((r) => (!validFilter ? true : r.status === validFilter))
      .map(({ customerAccountId: _a, customerMobile: _m, ...sanitized }) => sanitized)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  const { rows } = validFilter
    ? await pool.query(
        `SELECT id, branch_id, product_id, product_name, author_name, rating, comment,
                is_verified_buyer, status, admin_reply, created_at, updated_at
         FROM online_product_reviews
         WHERE branch_id = $1 AND status = $2
         ORDER BY created_at DESC
         LIMIT 200`,
        [safeBranch, validFilter]
      )
    : await pool.query(
        `SELECT id, branch_id, product_id, product_name, author_name, rating, comment,
                is_verified_buyer, status, admin_reply, created_at, updated_at
         FROM online_product_reviews
         WHERE branch_id = $1
         ORDER BY created_at DESC
         LIMIT 200`,
        [safeBranch]
      );
  return rows.map(mapReviewRow);
}

export async function moderateReviewAdmin(
  branchId: string,
  reviewId: string,
  status: ProductReviewStatus,
  adminReply?: string
): Promise<OnlineProductReviewRecord> {
  const nextStatus: ProductReviewStatus =
    status === 'approved' || status === 'rejected' ? status : 'pending';
  const reply = String(adminReply ?? '').trim().slice(0, 500);

  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  if (!pool) {
    const store = getLocalEngagementStore(safeBranch);
    const existing = store.reviews.get(reviewId);
    if (!existing) throw new Error('نظر مورد نظر یافت نشد.');
    existing.status = nextStatus;
    if (adminReply !== undefined) existing.adminReply = reply;
    existing.updatedAt = new Date().toISOString();
    const { customerAccountId: _a, customerMobile: _m, ...sanitized } = existing;
    return sanitized;
  }

  const { rows } = await pool.query(
    `UPDATE online_product_reviews
     SET status = $3,
         admin_reply = CASE WHEN $4::boolean THEN $5 ELSE admin_reply END,
         updated_at = NOW()
     WHERE id = $1 AND branch_id = $2
     RETURNING id, branch_id, product_id, product_name, author_name, rating, comment,
               is_verified_buyer, status, admin_reply, created_at, updated_at`,
    [reviewId, safeBranch, nextStatus, adminReply !== undefined, reply]
  );
  if (!rows[0]) throw new Error('نظر مورد نظر یافت نشد.');
  return mapReviewRow(rows[0]);
}

export async function deleteReviewAdmin(branchId: string, reviewId: string): Promise<boolean> {
  const { pool, branchId: safeBranch } = await getEngagementPool(branchId);
  if (!pool) {
    return getLocalEngagementStore(safeBranch).reviews.delete(reviewId);
  }
  const { rowCount } = await pool.query(
    `DELETE FROM online_product_reviews WHERE id = $1 AND branch_id = $2`,
    [reviewId, safeBranch]
  );
  return (rowCount || 0) > 0;
}
