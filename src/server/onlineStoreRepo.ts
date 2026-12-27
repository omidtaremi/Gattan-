/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Relational PostgreSQL Repository & Domain Engine for:
 *  - Online Storefront Catalog (reusing ERP products + Digital Menu metadata)
 *  - Atomic Per-Branch Daily Inventory & Stock Reservation (SELECT ... FOR UPDATE)
 *  - Online Orders, Delivery/Courier, Iranian Payment Gateways & POS-on-Delivery
 *  - Unified CRM Analytics (In-store Sales + Production Orders + Online Orders)
 *  - Transactional & Consent-Gated Promotional SMS Engine
 */

import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  ensurePostgresReady,
  getLastPostgresError,
  getPgPoolAsync,
  getPublicBranchesFromPg,
  isPostgresModeActive,
  loadCollectionsFromPg,
  resolveBranchRecord,
  syncCollectionsDeltaToPg,
  type PgUserPublic,
} from './pgDb.ts';
import { broadcastBranchUpdate } from './realtimeHub.ts';
import { normalizePersianSearchParam, pgNormalizePersianSql } from './sqlPersian.ts';
import {
  getProductRatingSummaries,
  recordPromoRedemption,
  releaseLocalPromoRedemptionsForOrder,
  validatePromoCodeForBranch,
} from './storefrontEngagementRepo.ts';
import {
  awardOrderCashbackIfEligible,
  clawbackCashbackForReturn,
  commitWalletReservationForOrder,
  ensureCashbackWalletSchema,
  registerCashbackNotificationHandler,
  releaseWalletReservationForOrder,
  reserveWalletCreditForOrder,
  type CashbackAwardNotificationPayload,
} from './cashbackWalletRepo.ts';
import {
  buildPublicDigitalMenuPayload,
  type DigitalMenuConfig,
  type ErpCategoryLike,
  type ErpPeriodLike,
  type ErpProductLike,
} from '../shared/digitalMenu.ts';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';
import { formatMoneyFa, rialToToman, toFaDigits, toSafeIntegerRial, type CurrencyDisplayMode } from '../shared/currency.ts';
import { buildUnifiedReceiptFieldsFromLines } from '../shared/treasuryReceipt.ts';
import type { PosInvoiceLine } from '../shared/erpOperations.ts';
import {
  rebuildSalesProjectionsFromPosInvoices,
  upsertExternalPosInvoice,
} from './erpOperationsRepo.ts';
import {
  DEFAULT_DELIVERY_TIERS,
  DEFAULT_ONLINE_BRANCH_SETTINGS,
  DEFAULT_SMS_TEMPLATES,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  calculateAutoDeliveryQuote,
  calculateCourierTripWage,
  calculateSaleTypeLinePricing,
  canTransitionOrderStatus,
  formatBaseQtyFa,
  getActiveSaleTypes,
  isValidGeoCoord,
  isValidIranianMobile,
  isWithinStoreHours,
  maskSecret,
  normalizeCustomerGender,
  normalizeIranianMobile,
  roundBaseQty,
  type CourierSettlementRecord,
  type CrmAnalyticsSummary,
  type CrmCustomerExtension,
  type CustomerGender,
  type CrmFollowupRecord,
  type CrmRfmSegment,
  type DeliveryDistanceTier,
  type DeliveryZoneConfig,
  type FulfillmentType,
  type OnlineBranchSettings,
  type OnlineCourierRecord,
  type OnlineDeliveryRecord,
  type OnlineOrderEventRecord,
  type OnlineOrderItemRecord,
  type OnlineOrderRecord,
  type OnlineOrderStatus,
  type OnlinePaymentMethod,
  type OnlinePaymentStatus,
  type OnlinePaymentTxRecord,
  type OnlineProductInventoryRecord,
  type PaymentGatewayProvider,
  type PaymentGatewayPublicConfig,
  type ProductOptionGroup,
  type ProductSaleTypeMode,
  type PublicShopCatalogPayload,
  type PublicShopProduct,
  type SmsCampaignRecord,
  type SmsCategory,
  type SmsLogRecord,
  type SmsProviderType,
  type SmsPublicConfig,
  type SmsTemplateRecord,
  type UnifiedCrmCustomerProfile,
} from '../shared/onlineStore.ts';
import {
  hasGatewayCredentials,
  initiateGatewayPayment,
  verifyGatewayPayment,
  type ResolvedGatewayCredentials,
} from './paymentGateways.ts';
import {
  hasSmsCredentials,
  renderSmsTemplate,
  sendKavenegarVerifyLookup,
  sendSmsViaProvider,
  type ResolvedSmsCredentials,
} from './smsProviders.ts';
import { isProductionEnv } from './envMode.ts';

const ensuredBranchSchemas = new Set<string>();

// ---------------------------------------------------------------------------
// Additive Idempotent DDL (Runs safely once per branch PostgreSQL pool)
// ---------------------------------------------------------------------------

const ONLINE_STORE_DDL = `
CREATE TABLE IF NOT EXISTS online_branch_settings (
  branch_id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  accepting_orders BOOLEAN NOT NULL DEFAULT TRUE,
  allow_delivery BOOLEAN NOT NULL DEFAULT TRUE,
  allow_pickup BOOLEAN NOT NULL DEFAULT TRUE,
  allow_pos_on_delivery BOOLEAN NOT NULL DEFAULT TRUE,
  allow_cash_pickup BOOLEAN NOT NULL DEFAULT TRUE,
  allow_online_gateway BOOLEAN NOT NULL DEFAULT TRUE,
  currency_mode TEXT NOT NULL DEFAULT 'toman',
  min_order_rial BIGINT NOT NULL DEFAULT 500000,
  packaging_fee_rial BIGINT NOT NULL DEFAULT 0,
  default_prep_minutes INTEGER NOT NULL DEFAULT 30,
  reservation_timeout_minutes INTEGER NOT NULL DEFAULT 20,
  open_hour TEXT NOT NULL DEFAULT '00:00',
  close_hour TEXT NOT NULL DEFAULT '00:00',
  closed_message_fa TEXT NOT NULL DEFAULT '',
  store_notice_fa TEXT NOT NULL DEFAULT '',
  support_phone TEXT NOT NULL DEFAULT '',
  pickup_address_fa TEXT NOT NULL DEFAULT '',
  delivery_zones_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  time_slots_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS online_product_inventory (
  branch_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  online_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  track_inventory BOOLEAN NOT NULL DEFAULT FALSE,
  daily_cap INTEGER NOT NULL DEFAULT 0,
  available_qty INTEGER NOT NULL DEFAULT 0,
  reserved_qty INTEGER NOT NULL DEFAULT 0,
  prep_minutes INTEGER NOT NULL DEFAULT 20,
  max_per_order INTEGER NOT NULL DEFAULT 20,
  is_custom_order BOOLEAN NOT NULL DEFAULT FALSE,
  options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_reset_date TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, product_id)
);

CREATE TABLE IF NOT EXISTS online_orders (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  public_order_code TEXT NOT NULL UNIQUE,
  tracking_token_hash TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  order_type TEXT NOT NULL DEFAULT 'retail',
  order_status TEXT NOT NULL DEFAULT 'new',
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  fulfillment_type TEXT NOT NULL DEFAULT 'delivery',
  delivery_status TEXT NOT NULL DEFAULT 'pending_assign',
  customer_id TEXT,
  customer_name TEXT NOT NULL,
  customer_mobile TEXT NOT NULL,
  delivery_zone_id TEXT,
  delivery_zone_name TEXT,
  delivery_address TEXT,
  delivery_notes TEXT,
  requested_slot TEXT,
  subtotal_rial BIGINT NOT NULL DEFAULT 0,
  delivery_fee_rial BIGINT NOT NULL DEFAULT 0,
  packaging_fee_rial BIGINT NOT NULL DEFAULT 0,
  discount_rial BIGINT NOT NULL DEFAULT 0,
  total_rial BIGINT NOT NULL DEFAULT 0,
  stock_reserved BOOLEAN NOT NULL DEFAULT FALSE,
  reservation_expires_at TIMESTAMPTZ,
  linked_production_order_id TEXT,
  staff_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_orders_branch_created
  ON online_orders (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_online_orders_branch_status
  ON online_orders (branch_id, order_status, payment_status);
CREATE INDEX IF NOT EXISTS idx_online_orders_mobile
  ON online_orders (branch_id, customer_mobile);

CREATE TABLE IF NOT EXISTS online_order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES online_orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  product_code TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'عدد',
  quantity INTEGER NOT NULL,
  unit_price_rial BIGINT NOT NULL,
  options_delta_rial BIGINT NOT NULL DEFAULT 0,
  line_total_rial BIGINT NOT NULL,
  selected_options_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  item_note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_online_order_items_order
  ON online_order_items (order_id);

CREATE TABLE IF NOT EXISTS online_order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES online_orders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  actor_type TEXT NOT NULL DEFAULT 'system',
  actor_name TEXT NOT NULL DEFAULT 'system',
  note TEXT,
  metadata_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_order_events_order
  ON online_order_events (order_id, created_at ASC);

CREATE TABLE IF NOT EXISTS online_payment_transactions (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES online_orders(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  method TEXT NOT NULL,
  gateway_provider TEXT,
  amount_rial BIGINT NOT NULL,
  gateway_currency TEXT NOT NULL DEFAULT 'IRR',
  status TEXT NOT NULL DEFAULT 'initiated',
  authority TEXT,
  ref_id TEXT,
  card_pan_masked TEXT,
  pos_terminal_id TEXT,
  pos_terminal_name TEXT,
  pos_rrn TEXT,
  treasury_receipt_id TEXT,
  confirmed_by TEXT,
  failure_reason TEXT,
  idempotency_key TEXT UNIQUE,
  raw_verify_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_payment_tx_order
  ON online_payment_transactions (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_online_payment_tx_authority
  ON online_payment_transactions (authority) WHERE authority IS NOT NULL;

CREATE TABLE IF NOT EXISTS online_deliveries (
  order_id TEXT PRIMARY KEY REFERENCES online_orders(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  courier_name TEXT NOT NULL DEFAULT '',
  courier_phone TEXT NOT NULL DEFAULT '',
  zone_id TEXT,
  zone_name TEXT NOT NULL DEFAULT '',
  fee_rial BIGINT NOT NULL DEFAULT 0,
  assigned_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  delivery_note TEXT
);

CREATE TABLE IF NOT EXISTS payment_gateway_configs (
  branch_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  sandbox BOOLEAN NOT NULL DEFAULT TRUE,
  merchant_id TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  callback_base_url TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'IRR',
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, provider)
);

CREATE TABLE IF NOT EXISTS crm_customer_extensions (
  branch_id TEXT NOT NULL,
  mobile TEXT NOT NULL,
  customer_id TEXT,
  saved_addresses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  marketing_sms_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  marketing_consent_at TIMESTAMPTZ,
  marketing_consent_source TEXT,
  acquisition_channel TEXT NOT NULL DEFAULT 'in_store',
  birthday_jalali TEXT,
  gender TEXT,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (branch_id, mobile)
);
ALTER TABLE crm_customer_extensions ADD COLUMN IF NOT EXISTS gender TEXT;

CREATE TABLE IF NOT EXISTS crm_followups (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  customer_mobile TEXT NOT NULL,
  customer_name TEXT,
  order_id TEXT,
  type TEXT NOT NULL DEFAULT 'followup',
  status TEXT NOT NULL DEFAULT 'open',
  summary TEXT NOT NULL,
  resolution_note TEXT,
  assigned_to TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_crm_followups_branch_mobile
  ON crm_followups (branch_id, customer_mobile, created_at DESC);

CREATE TABLE IF NOT EXISTS sms_configs (
  branch_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'none',
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  transactional_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  promotional_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  api_key TEXT NOT NULL DEFAULT '',
  sender_line TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL DEFAULT '',
  max_batch_size INTEGER NOT NULL DEFAULT 100,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sms_templates (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  title_fa TEXT NOT NULL,
  body_template TEXT NOT NULL,
  provider_template_name TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, event_key)
);

CREATE TABLE IF NOT EXISTS sms_campaigns (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  title TEXT NOT NULL,
  segment TEXT NOT NULL,
  message_body TEXT NOT NULL,
  target_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unconfigured',
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sms_logs (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  category TEXT NOT NULL,
  provider TEXT NOT NULL,
  recipient_mobile TEXT NOT NULL,
  recipient_name TEXT,
  order_id TEXT,
  campaign_id TEXT,
  message_body TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_message_id TEXT,
  error_message TEXT,
  actor_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sms_logs_branch_created
  ON sms_logs (branch_id, created_at DESC);

ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS branch_lat DOUBLE PRECISION;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS branch_lng DOUBLE PRECISION;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_pricing_mode TEXT NOT NULL DEFAULT 'distance';
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_base_fee_rial BIGINT NOT NULL DEFAULT 350000;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_included_km DOUBLE PRECISION NOT NULL DEFAULT 2;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_per_km_rial BIGINT NOT NULL DEFAULT 100000;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_road_factor DOUBLE PRECISION NOT NULL DEFAULT 1.28;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_max_radius_km DOUBLE PRECISION NOT NULL DEFAULT 15;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_free_above_rial BIGINT NOT NULL DEFAULT 5000000;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_rounding_step_rial BIGINT NOT NULL DEFAULT 50000;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_peak_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_avg_speed_kmh DOUBLE PRECISION NOT NULL DEFAULT 24;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS delivery_tiers_json JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS require_customer_login BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE online_branch_settings ADD COLUMN IF NOT EXISTS allow_promo_codes BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS customer_lat DOUBLE PRECISION;
ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS customer_lng DOUBLE PRECISION;
ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS delivery_distance_km DOUBLE PRECISION;
ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS delivery_estimated_minutes INTEGER;
ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS customer_account_id TEXT;

ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS courier_id TEXT;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS distance_km DOUBLE PRECISION;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS customer_lat DOUBLE PRECISION;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS customer_lng DOUBLE PRECISION;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS courier_wage_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS courier_tip_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS cod_expected_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS cod_collected_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS cod_method TEXT;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS cod_settled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE online_deliveries ADD COLUMN IF NOT EXISTS wage_settled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE online_product_inventory ALTER COLUMN daily_cap TYPE NUMERIC(12,3) USING daily_cap::numeric(12,3);
ALTER TABLE online_product_inventory ALTER COLUMN available_qty TYPE NUMERIC(12,3) USING available_qty::numeric(12,3);
ALTER TABLE online_product_inventory ALTER COLUMN reserved_qty TYPE NUMERIC(12,3) USING reserved_qty::numeric(12,3);

ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS base_unit_price_rial BIGINT;
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS line_base_total_rial BIGINT;
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS packaging_fee_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS packaging_total_rial BIGINT NOT NULL DEFAULT 0;
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS sale_type_id TEXT;
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS sale_type_title TEXT;
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS sale_type_mode TEXT;
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS sale_unit_label TEXT;
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS sale_unit_qty NUMERIC(12,3);
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS base_equivalent_per_unit NUMERIC(12,4);
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS base_equivalent_total NUMERIC(12,3);
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS packaging_option_id TEXT;
ALTER TABLE online_order_items ADD COLUMN IF NOT EXISTS packaging_title TEXT;

CREATE TABLE IF NOT EXISTS online_customer_otps (
  id TEXT PRIMARY KEY,
  mobile TEXT NOT NULL,
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_customer_otps_mobile
  ON online_customer_otps (mobile, created_at DESC);

CREATE TABLE IF NOT EXISTS online_customer_sessions (
  token_hash TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  mobile TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE online_customer_sessions DROP CONSTRAINT IF EXISTS online_customer_sessions_customer_id_fkey;

CREATE INDEX IF NOT EXISTS idx_online_customer_sessions_customer
  ON online_customer_sessions (customer_id);
CREATE INDEX IF NOT EXISTS idx_online_customer_sessions_expires
  ON online_customer_sessions (expires_at);

CREATE TABLE IF NOT EXISTS online_couriers (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  mobile TEXT NOT NULL,
  national_id TEXT NOT NULL DEFAULT '',
  vehicle_type TEXT NOT NULL DEFAULT 'motor',
  vehicle_plate TEXT NOT NULL DEFAULT '',
  employment_type TEXT NOT NULL DEFAULT 'inhouse_commission',
  pay_model TEXT NOT NULL DEFAULT 'percent_of_fee',
  fixed_trip_wage_rial BIGINT NOT NULL DEFAULT 300000,
  commission_percent NUMERIC(6, 2) NOT NULL DEFAULT 80,
  per_km_wage_rial BIGINT NOT NULL DEFAULT 80000,
  base_monthly_salary_rial BIGINT NOT NULL DEFAULT 0,
  bank_name TEXT NOT NULL DEFAULT '',
  bank_card_no TEXT NOT NULL DEFAULT '',
  bank_iban TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT 'available',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_couriers_branch
  ON online_couriers (branch_id, is_active);

CREATE TABLE IF NOT EXISTS online_courier_settlements (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  courier_id TEXT NOT NULL REFERENCES online_couriers(id) ON DELETE CASCADE,
  courier_name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'wage_payout',
  amount_rial BIGINT NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'bank_transfer',
  reference_no TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  linked_order_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  linked_expense_id TEXT,
  linked_treasury_id TEXT,
  created_by TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_online_courier_settlements_branch
  ON online_courier_settlements (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_online_courier_settlements_courier
  ON online_courier_settlements (courier_id, created_at DESC);
`;

export async function getReadyPool(branchId?: string): Promise<{ pool: Pool | null; branchId: string }> {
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
  const branchPool = await getPgPoolAsync(safeBranch);
  if (!branchPool) {
    throw new Error('اتصال به پایگاه داده شعبه برقرار نشد.');
  }
  if (!ensuredBranchSchemas.has(safeBranch)) {
    await branchPool.query(ONLINE_STORE_DDL);
    ensuredBranchSchemas.add(safeBranch);
  }
  return { pool: branchPool, branchId: safeBranch };
}

// ---------------------------------------------------------------------------
// Local Non-Production Preview Memory Store (ONLY used when PG is not configured in dev)
// ---------------------------------------------------------------------------

export interface LocalBranchStore {
  settings: OnlineBranchSettings;
  inventory: Map<string, OnlineProductInventoryRecord>;
  orders: Map<string, OnlineOrderRecord & { trackingTokenHash: string; idempotencyKey?: string }>;
  deliveries: Map<string, OnlineDeliveryRecord>;
  payments: Map<string, OnlinePaymentTxRecord & { idempotencyKey?: string }>;
  couriers: Map<string, OnlineCourierRecord>;
  courierSettlements: CourierSettlementRecord[];
  gateways: Map<PaymentGatewayProvider, {
    enabled: boolean;
    sandbox: boolean;
    merchantId: string;
    apiKey: string;
    callbackBaseUrl: string;
    currency: 'IRR' | 'IRT';
    updatedAt: string;
  }>;
  crmExtensions: Map<string, CrmCustomerExtension>;
  crmFollowups: CrmFollowupRecord[];
  smsConfig: {
    provider: SmsProviderType;
    enabled: boolean;
    transactionalEnabled: boolean;
    promotionalEnabled: boolean;
    apiKey: string;
    senderLine: string;
    username: string;
    password: string;
    maxBatchSize: number;
    updatedAt: string;
  };
  smsTemplates: Map<string, SmsTemplateRecord>;
  smsCampaigns: SmsCampaignRecord[];
  smsLogs: SmsLogRecord[];
}

export const localErpCustomersByMobile = new Map<string, any>();
export const localCustomerOtps = new Map<
  string,
  { id: string; mobile: string; otpHash: string; attempts: number; expiresAt: number; consumedAt?: number; createdAt: number }
>();
export const localCustomerSessions = new Map<
  string,
  { tokenHash: string; customerId: string; mobile: string; expiresAt: number }
>();

const localStoreByBranch = new Map<string, LocalBranchStore>();

export function getLocalStore(branchId: string): LocalBranchStore {
  const existing = localStoreByBranch.get(branchId);
  if (existing) return existing;
  const templates = new Map<string, SmsTemplateRecord>();
  for (const tpl of DEFAULT_SMS_TEMPLATES) {
    templates.set(tpl.eventKey, {
      id: `smstpl-${branchId}-${tpl.eventKey}`,
      branchId,
      ...tpl,
      updatedAt: new Date().toISOString(),
    });
  }
  const fresh: LocalBranchStore = {
    settings: {
      branchId,
      ...DEFAULT_ONLINE_BRANCH_SETTINGS,
      deliveryZones: DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryZones.map((z) => ({ ...z })),
      deliveryTiers: DEFAULT_DELIVERY_TIERS.map((t) => ({ ...t })),
      timeSlots: [...DEFAULT_ONLINE_BRANCH_SETTINGS.timeSlots],
    },
    inventory: new Map(),
    orders: new Map(),
    deliveries: new Map(),
    payments: new Map(),
    couriers: new Map(),
    courierSettlements: [],
    gateways: new Map(),
    crmExtensions: new Map(),
    crmFollowups: [],
    smsConfig: {
      provider: 'none',
      enabled: false,
      transactionalEnabled: true,
      promotionalEnabled: false,
      apiKey: '',
      senderLine: '',
      username: '',
      password: '',
      maxBatchSize: 100,
      updatedAt: new Date().toISOString(),
    },
    smsTemplates: templates,
    smsCampaigns: [],
    smsLogs: [],
  };
  localStoreByBranch.set(branchId, fresh);
  return fresh;
}

// ---------------------------------------------------------------------------
// Security & Code Generation Helpers
// ---------------------------------------------------------------------------

const ORDER_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function generatePublicOrderCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += ORDER_CODE_ALPHABET[bytes[i] % ORDER_CODE_ALPHABET.length];
  }
  return `GTN-${code}`;
}

function generateTrackingToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

function hashTrackingToken(token: string): string {
  return crypto.createHash('sha256').update(String(token || '').trim()).digest('hex');
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function writeOnlineAuditLog(
  branchId: string,
  user: PgUserPublic | null | undefined,
  action: string,
  details: Record<string, unknown>,
  ipAddress?: string
): Promise<void> {
  try {
    const { pool } = await getReadyPool(branchId);
    if (!pool) return;
    await pool.query(
      `INSERT INTO app_audit_logs (user_id, username, action, collection_key, record_count, details, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        user?.id || null,
        user?.username || 'public_storefront',
        action,
        'online_store',
        1,
        JSON.stringify(details || {}),
        ipAddress || null,
      ]
    );
  } catch {
    // Non-blocking audit write
  }
}

// ---------------------------------------------------------------------------
// 1. Branch Storefront Settings
// ---------------------------------------------------------------------------

function mapSettingsRow(branchId: string, row: any): OnlineBranchSettings {
  if (!row) {
    return {
      branchId,
      ...DEFAULT_ONLINE_BRANCH_SETTINGS,
      deliveryZones: DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryZones.map((z) => ({ ...z })),
      deliveryTiers: DEFAULT_DELIVERY_TIERS.map((t) => ({ ...t })),
      timeSlots: [...DEFAULT_ONLINE_BRANCH_SETTINGS.timeSlots],
    };
  }
  const zones: DeliveryZoneConfig[] = Array.isArray(row.delivery_zones_json) && row.delivery_zones_json.length > 0
    ? row.delivery_zones_json
    : DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryZones;
  const tiers: DeliveryDistanceTier[] = Array.isArray(row.delivery_tiers_json) && row.delivery_tiers_json.length > 0
    ? row.delivery_tiers_json
    : DEFAULT_DELIVERY_TIERS;
  const slots: string[] = Array.isArray(row.time_slots_json) && row.time_slots_json.length > 0
    ? row.time_slots_json
    : DEFAULT_ONLINE_BRANCH_SETTINGS.timeSlots;

  return {
    branchId,
    enabled: Boolean(row.enabled),
    acceptingOrders: Boolean(row.accepting_orders),
    allowDelivery: Boolean(row.allow_delivery),
    allowPickup: Boolean(row.allow_pickup),
    allowPosOnDelivery: Boolean(row.allow_pos_on_delivery),
    allowCashPickup: Boolean(row.allow_cash_pickup),
    allowOnlineGateway: Boolean(row.allow_online_gateway),
    currencyMode: row.currency_mode === 'rial' ? 'rial' : 'toman',
    minOrderRial: Number(row.min_order_rial || 0),
    packagingFeeRial: Number(row.packaging_fee_rial || 0),
    defaultPrepMinutes: Number(row.default_prep_minutes || 30),
    reservationTimeoutMinutes: Number(row.reservation_timeout_minutes || 20),
    openHour: String(row.open_hour || '00:00'),
    closeHour: String(row.close_hour || '00:00'),
    closedMessageFa: String(row.closed_message_fa || DEFAULT_ONLINE_BRANCH_SETTINGS.closedMessageFa),
    storeNoticeFa: String(row.store_notice_fa || DEFAULT_ONLINE_BRANCH_SETTINGS.storeNoticeFa),
    supportPhone: String(row.support_phone || ''),
    pickupAddressFa: String(row.pickup_address_fa || ''),
    deliveryZones: zones,
    timeSlots: slots,
    branchLat: row.branch_lat !== null && row.branch_lat !== undefined ? Number(row.branch_lat) : DEFAULT_ONLINE_BRANCH_SETTINGS.branchLat,
    branchLng: row.branch_lng !== null && row.branch_lng !== undefined ? Number(row.branch_lng) : DEFAULT_ONLINE_BRANCH_SETTINGS.branchLng,
    deliveryPricingMode: row.delivery_pricing_mode === 'tiered' ? 'tiered' : 'distance',
    deliveryBaseFeeRial: Number(row.delivery_base_fee_rial ?? DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryBaseFeeRial),
    deliveryIncludedKm: Number(row.delivery_included_km ?? DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryIncludedKm),
    deliveryPerKmRial: Number(row.delivery_per_km_rial ?? DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryPerKmRial),
    deliveryRoadFactor: Number(row.delivery_road_factor ?? DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryRoadFactor),
    deliveryMaxRadiusKm: Number(row.delivery_max_radius_km ?? DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryMaxRadiusKm),
    deliveryFreeAboveRial: Number(row.delivery_free_above_rial ?? DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryFreeAboveRial),
    deliveryRoundingStepRial: Number(row.delivery_rounding_step_rial ?? DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryRoundingStepRial),
    deliveryPeakMultiplier: Number(row.delivery_peak_multiplier ?? DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryPeakMultiplier),
    deliveryAvgSpeedKmh: Number(row.delivery_avg_speed_kmh ?? DEFAULT_ONLINE_BRANCH_SETTINGS.deliveryAvgSpeedKmh),
    deliveryTiers: tiers,
    requireCustomerLogin: row.require_customer_login !== false,
    allowPromoCodes: row.allow_promo_codes !== false,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

export async function getBranchStoreSettings(branchId?: string): Promise<OnlineBranchSettings> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    return getLocalStore(safeBranch).settings;
  }
  const res = await pool.query(
    `SELECT * FROM online_branch_settings WHERE branch_id = $1 LIMIT 1`,
    [safeBranch]
  );
  return mapSettingsRow(safeBranch, res.rows[0]);
}

export async function saveBranchStoreSettings(
  branchId: string,
  input: Partial<OnlineBranchSettings>,
  actorUsername: string
): Promise<OnlineBranchSettings> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const current = await getBranchStoreSettings(safeBranch);

  const sanitizedZones: DeliveryZoneConfig[] = Array.isArray(input.deliveryZones)
    ? input.deliveryZones
        .filter((z) => z && typeof z.name === 'string' && z.name.trim())
        .map((z, idx) => ({
          id: String(z.id || `zone-${idx + 1}`).trim().slice(0, 64),
          name: String(z.name).trim().slice(0, 120),
          feeRial: toSafeIntegerRial(z.feeRial),
          freeAboveRial: toSafeIntegerRial(z.freeAboveRial),
          estimatedMinutes: Math.max(5, Math.min(240, Math.round(Number(z.estimatedMinutes || 35)))),
          isActive: z.isActive !== false,
        }))
    : current.deliveryZones;

  const sanitizedTiers: DeliveryDistanceTier[] = Array.isArray(input.deliveryTiers)
    ? input.deliveryTiers
        .filter((t) => t && Number(t.maxKm) > 0)
        .map((t, idx) => ({
          id: String(t.id || `tier-${idx + 1}`).trim().slice(0, 64),
          label: String(t.label || `شعاع تا ${t.maxKm} کیلومتر`).trim().slice(0, 120),
          maxKm: Math.max(0.5, Math.min(100, Number(t.maxKm))),
          feeRial: toSafeIntegerRial(t.feeRial),
          freeAboveRial: toSafeIntegerRial(t.freeAboveRial),
          estimatedMinutes: Math.max(10, Math.min(240, Math.round(Number(t.estimatedMinutes || 35)))),
        }))
        .sort((a, b) => a.maxKm - b.maxKm)
    : current.deliveryTiers;

  const sanitizedSlots: string[] = Array.isArray(input.timeSlots)
    ? input.timeSlots.map((s) => String(s || '').trim().slice(0, 80)).filter(Boolean)
    : current.timeSlots;

  const nextBranchLat =
    input.branchLat !== undefined
      ? isValidGeoCoord(input.branchLat, input.branchLng ?? current.branchLng)
        ? Number(input.branchLat)
        : current.branchLat
      : current.branchLat;
  const nextBranchLng =
    input.branchLng !== undefined
      ? isValidGeoCoord(input.branchLat ?? current.branchLat, input.branchLng)
        ? Number(input.branchLng)
        : current.branchLng
      : current.branchLng;

  const next: OnlineBranchSettings = {
    branchId: safeBranch,
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : current.enabled,
    acceptingOrders: input.acceptingOrders !== undefined ? Boolean(input.acceptingOrders) : current.acceptingOrders,
    allowDelivery: input.allowDelivery !== undefined ? Boolean(input.allowDelivery) : current.allowDelivery,
    allowPickup: input.allowPickup !== undefined ? Boolean(input.allowPickup) : current.allowPickup,
    allowPosOnDelivery: input.allowPosOnDelivery !== undefined ? Boolean(input.allowPosOnDelivery) : current.allowPosOnDelivery,
    allowCashPickup: input.allowCashPickup !== undefined ? Boolean(input.allowCashPickup) : current.allowCashPickup,
    allowOnlineGateway: input.allowOnlineGateway !== undefined ? Boolean(input.allowOnlineGateway) : current.allowOnlineGateway,
    currencyMode: input.currencyMode === 'rial' ? 'rial' : input.currencyMode === 'toman' ? 'toman' : current.currencyMode,
    minOrderRial: input.minOrderRial !== undefined ? toSafeIntegerRial(input.minOrderRial) : current.minOrderRial,
    packagingFeeRial: input.packagingFeeRial !== undefined ? toSafeIntegerRial(input.packagingFeeRial) : current.packagingFeeRial,
    defaultPrepMinutes: input.defaultPrepMinutes !== undefined ? Math.max(5, Math.min(480, Math.round(Number(input.defaultPrepMinutes)))) : current.defaultPrepMinutes,
    reservationTimeoutMinutes: input.reservationTimeoutMinutes !== undefined ? Math.max(5, Math.min(120, Math.round(Number(input.reservationTimeoutMinutes)))) : current.reservationTimeoutMinutes,
    openHour: typeof input.openHour === 'string' && /^\d{2}:\d{2}$/.test(input.openHour.trim()) ? input.openHour.trim() : current.openHour,
    closeHour: typeof input.closeHour === 'string' && /^\d{2}:\d{2}$/.test(input.closeHour.trim()) ? input.closeHour.trim() : current.closeHour,
    closedMessageFa: typeof input.closedMessageFa === 'string' ? input.closedMessageFa.trim().slice(0, 300) : current.closedMessageFa,
    storeNoticeFa: typeof input.storeNoticeFa === 'string' ? input.storeNoticeFa.trim().slice(0, 300) : current.storeNoticeFa,
    supportPhone: typeof input.supportPhone === 'string' ? input.supportPhone.trim().slice(0, 40) : current.supportPhone,
    pickupAddressFa: typeof input.pickupAddressFa === 'string' ? input.pickupAddressFa.trim().slice(0, 300) : current.pickupAddressFa,
    deliveryZones: sanitizedZones,
    timeSlots: sanitizedSlots.length > 0 ? sanitizedSlots : DEFAULT_ONLINE_BRANCH_SETTINGS.timeSlots,
    branchLat: nextBranchLat,
    branchLng: nextBranchLng,
    deliveryPricingMode: input.deliveryPricingMode === 'tiered' ? 'tiered' : input.deliveryPricingMode === 'distance' ? 'distance' : current.deliveryPricingMode,
    deliveryBaseFeeRial: input.deliveryBaseFeeRial !== undefined ? toSafeIntegerRial(input.deliveryBaseFeeRial) : current.deliveryBaseFeeRial,
    deliveryIncludedKm: input.deliveryIncludedKm !== undefined ? Math.max(0, Math.min(50, Number(input.deliveryIncludedKm))) : current.deliveryIncludedKm,
    deliveryPerKmRial: input.deliveryPerKmRial !== undefined ? toSafeIntegerRial(input.deliveryPerKmRial) : current.deliveryPerKmRial,
    deliveryRoadFactor: input.deliveryRoadFactor !== undefined ? Math.max(1, Math.min(2.2, Number(input.deliveryRoadFactor))) : current.deliveryRoadFactor,
    deliveryMaxRadiusKm: input.deliveryMaxRadiusKm !== undefined ? Math.max(1, Math.min(100, Number(input.deliveryMaxRadiusKm))) : current.deliveryMaxRadiusKm,
    deliveryFreeAboveRial: input.deliveryFreeAboveRial !== undefined ? toSafeIntegerRial(input.deliveryFreeAboveRial) : current.deliveryFreeAboveRial,
    deliveryRoundingStepRial: input.deliveryRoundingStepRial !== undefined ? Math.max(10_000, toSafeIntegerRial(input.deliveryRoundingStepRial)) : current.deliveryRoundingStepRial,
    deliveryPeakMultiplier: input.deliveryPeakMultiplier !== undefined ? Math.max(0.5, Math.min(3, Number(input.deliveryPeakMultiplier))) : current.deliveryPeakMultiplier,
    deliveryAvgSpeedKmh: input.deliveryAvgSpeedKmh !== undefined ? Math.max(8, Math.min(60, Number(input.deliveryAvgSpeedKmh))) : current.deliveryAvgSpeedKmh,
    deliveryTiers: sanitizedTiers.length > 0 ? sanitizedTiers : DEFAULT_DELIVERY_TIERS,
    requireCustomerLogin: input.requireCustomerLogin !== undefined ? Boolean(input.requireCustomerLogin) : current.requireCustomerLogin,
    allowPromoCodes: input.allowPromoCodes !== undefined ? Boolean(input.allowPromoCodes) : current.allowPromoCodes,
    updatedAt: new Date().toISOString(),
  };

  if (!pool) {
    getLocalStore(safeBranch).settings = next;
    return next;
  }

  await pool.query(
    `INSERT INTO online_branch_settings (
       branch_id, enabled, accepting_orders, allow_delivery, allow_pickup,
       allow_pos_on_delivery, allow_cash_pickup, allow_online_gateway,
       currency_mode, min_order_rial, packaging_fee_rial,
       default_prep_minutes, reservation_timeout_minutes, open_hour, close_hour,
       closed_message_fa, store_notice_fa, support_phone, pickup_address_fa,
       delivery_zones_json, time_slots_json,
       branch_lat, branch_lng, delivery_pricing_mode, delivery_base_fee_rial,
       delivery_included_km, delivery_per_km_rial, delivery_road_factor,
       delivery_max_radius_km, delivery_free_above_rial, delivery_rounding_step_rial,
       delivery_peak_multiplier, delivery_avg_speed_kmh, delivery_tiers_json,
       require_customer_login, allow_promo_codes, updated_by, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21::jsonb,
       $22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34::jsonb,$35,$36,$37,NOW()
     )
     ON CONFLICT (branch_id) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       accepting_orders = EXCLUDED.accepting_orders,
       allow_delivery = EXCLUDED.allow_delivery,
       allow_pickup = EXCLUDED.allow_pickup,
       allow_pos_on_delivery = EXCLUDED.allow_pos_on_delivery,
       allow_cash_pickup = EXCLUDED.allow_cash_pickup,
       allow_online_gateway = EXCLUDED.allow_online_gateway,
       currency_mode = EXCLUDED.currency_mode,
       min_order_rial = EXCLUDED.min_order_rial,
       packaging_fee_rial = EXCLUDED.packaging_fee_rial,
       default_prep_minutes = EXCLUDED.default_prep_minutes,
       reservation_timeout_minutes = EXCLUDED.reservation_timeout_minutes,
       open_hour = EXCLUDED.open_hour,
       close_hour = EXCLUDED.close_hour,
       closed_message_fa = EXCLUDED.closed_message_fa,
       store_notice_fa = EXCLUDED.store_notice_fa,
       support_phone = EXCLUDED.support_phone,
       pickup_address_fa = EXCLUDED.pickup_address_fa,
       delivery_zones_json = EXCLUDED.delivery_zones_json,
       time_slots_json = EXCLUDED.time_slots_json,
       branch_lat = EXCLUDED.branch_lat,
       branch_lng = EXCLUDED.branch_lng,
       delivery_pricing_mode = EXCLUDED.delivery_pricing_mode,
       delivery_base_fee_rial = EXCLUDED.delivery_base_fee_rial,
       delivery_included_km = EXCLUDED.delivery_included_km,
       delivery_per_km_rial = EXCLUDED.delivery_per_km_rial,
       delivery_road_factor = EXCLUDED.delivery_road_factor,
       delivery_max_radius_km = EXCLUDED.delivery_max_radius_km,
       delivery_free_above_rial = EXCLUDED.delivery_free_above_rial,
       delivery_rounding_step_rial = EXCLUDED.delivery_rounding_step_rial,
       delivery_peak_multiplier = EXCLUDED.delivery_peak_multiplier,
       delivery_avg_speed_kmh = EXCLUDED.delivery_avg_speed_kmh,
       delivery_tiers_json = EXCLUDED.delivery_tiers_json,
       require_customer_login = EXCLUDED.require_customer_login,
       allow_promo_codes = EXCLUDED.allow_promo_codes,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [
      safeBranch,
      next.enabled,
      next.acceptingOrders,
      next.allowDelivery,
      next.allowPickup,
      next.allowPosOnDelivery,
      next.allowCashPickup,
      next.allowOnlineGateway,
      next.currencyMode,
      next.minOrderRial,
      next.packagingFeeRial,
      next.defaultPrepMinutes,
      next.reservationTimeoutMinutes,
      next.openHour,
      next.closeHour,
      next.closedMessageFa,
      next.storeNoticeFa,
      next.supportPhone,
      next.pickupAddressFa,
      JSON.stringify(next.deliveryZones),
      JSON.stringify(next.timeSlots),
      next.branchLat,
      next.branchLng,
      next.deliveryPricingMode,
      next.deliveryBaseFeeRial,
      next.deliveryIncludedKm,
      next.deliveryPerKmRial,
      next.deliveryRoadFactor,
      next.deliveryMaxRadiusKm,
      next.deliveryFreeAboveRial,
      next.deliveryRoundingStepRial,
      next.deliveryPeakMultiplier,
      next.deliveryAvgSpeedKmh,
      JSON.stringify(next.deliveryTiers),
      next.requireCustomerLogin,
      next.allowPromoCodes,
      actorUsername,
    ]
  );

  return next;
}

// ---------------------------------------------------------------------------
// 2. Per-Branch Online Product Inventory & Daily Cap
// ---------------------------------------------------------------------------

function mapInventoryRow(row: any): OnlineProductInventoryRecord {
  return {
    branchId: String(row.branch_id),
    productId: String(row.product_id),
    onlineEnabled: Boolean(row.online_enabled),
    trackInventory: Boolean(row.track_inventory),
    dailyCap: roundBaseQty(Math.max(0, Number(row.daily_cap || 0)), 3),
    availableQty: roundBaseQty(Math.max(0, Number(row.available_qty || 0)), 3),
    reservedQty: roundBaseQty(Math.max(0, Number(row.reserved_qty || 0)), 3),
    prepMinutes: Math.max(5, Number(row.prep_minutes || 20)),
    maxPerOrder: Math.max(1, Number(row.max_per_order || 20)),
    isCustomOrder: Boolean(row.is_custom_order),
    options: Array.isArray(row.options_json) ? row.options_json : [],
    lastResetDate: row.last_reset_date || undefined,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

export async function listOnlineProductInventory(branchId?: string): Promise<OnlineProductInventoryRecord[]> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    return Array.from(getLocalStore(safeBranch).inventory.values());
  }
  const res = await pool.query(
    `SELECT * FROM online_product_inventory WHERE branch_id = $1`,
    [safeBranch]
  );
  return res.rows.map(mapInventoryRow);
}

function getTodayTehranIsoDate(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

const inflightGatewayCallbacks = new Set<string>();

export async function upsertOnlineProductInventory(
  branchId: string,
  input: Partial<OnlineProductInventoryRecord> & { productId: string }
): Promise<OnlineProductInventoryRecord> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const productId = String(input.productId || '').trim();
  if (!productId) throw new Error('شناسه محصول نامعتبر است.');

  const sanitizedOptions: ProductOptionGroup[] = Array.isArray(input.options)
    ? input.options
        .filter((g) => g && typeof g.title === 'string' && g.title.trim())
        .map((g, gi) => ({
          id: String(g.id || `optgrp-${gi + 1}`).trim().slice(0, 64),
          title: String(g.title).trim().slice(0, 80),
          required: Boolean(g.required),
          choices: Array.isArray(g.choices)
            ? g.choices
                .filter((c) => c && typeof c.label === 'string' && c.label.trim())
                .map((c, ci) => ({
                  id: String(c.id || `opt-${ci + 1}`).trim().slice(0, 64),
                  label: String(c.label).trim().slice(0, 80),
                  priceDeltaRial: toSafeIntegerRial(c.priceDeltaRial),
                }))
            : [],
        }))
    : [];

  const dailyCap = roundBaseQty(Math.max(0, Number(input.dailyCap || 0)), 3);
  const availableQty = roundBaseQty(Math.max(0, Number(input.availableQty ?? dailyCap)), 3);

  const rec: OnlineProductInventoryRecord = {
    branchId: safeBranch,
    productId,
    onlineEnabled: input.onlineEnabled !== false,
    trackInventory: Boolean(input.trackInventory),
    dailyCap,
    availableQty,
    reservedQty: roundBaseQty(Math.max(0, Number(input.reservedQty || 0)), 3),
    prepMinutes: Math.max(5, Math.min(480, Math.round(Number(input.prepMinutes || 20)))),
    maxPerOrder: Math.max(1, Math.min(200, Math.round(Number(input.maxPerOrder || 20)))),
    isCustomOrder: Boolean(input.isCustomOrder),
    options: sanitizedOptions,
    lastResetDate: input.lastResetDate || getTodayTehranIsoDate(),
    updatedAt: new Date().toISOString(),
  };

  if (!pool) {
    const existing = getLocalStore(safeBranch).inventory.get(productId);
    rec.reservedQty = existing ? existing.reservedQty : 0;
    getLocalStore(safeBranch).inventory.set(productId, rec);
    return rec;
  }

  const res = await pool.query(
    `INSERT INTO online_product_inventory (
       branch_id, product_id, online_enabled, track_inventory, daily_cap,
       available_qty, reserved_qty, prep_minutes, max_per_order,
       is_custom_order, options_json, last_reset_date, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9,$10::jsonb,$11,NOW())
     ON CONFLICT (branch_id, product_id) DO UPDATE SET
       online_enabled = EXCLUDED.online_enabled,
       track_inventory = EXCLUDED.track_inventory,
       daily_cap = EXCLUDED.daily_cap,
       available_qty = EXCLUDED.available_qty,
       prep_minutes = EXCLUDED.prep_minutes,
       max_per_order = EXCLUDED.max_per_order,
       is_custom_order = EXCLUDED.is_custom_order,
       options_json = EXCLUDED.options_json,
       last_reset_date = EXCLUDED.last_reset_date,
       updated_at = NOW()
     RETURNING *`,
    [
      safeBranch,
      productId,
      rec.onlineEnabled,
      rec.trackInventory,
      rec.dailyCap,
      rec.availableQty,
      rec.prepMinutes,
      rec.maxPerOrder,
      rec.isCustomOrder,
      JSON.stringify(rec.options),
      rec.lastResetDate,
    ]
  );
  return mapInventoryRow(res.rows[0]);
}

export async function resetDailyOnlineInventory(branchId: string): Promise<{ updatedCount: number }> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const todayIso = getTodayTehranIsoDate();

  if (!pool) {
    let count = 0;
    for (const rec of getLocalStore(safeBranch).inventory.values()) {
      if (rec.trackInventory && rec.dailyCap > 0) {
        rec.availableQty = rec.dailyCap;
        rec.lastResetDate = todayIso;
        rec.updatedAt = new Date().toISOString();
        count++;
      }
    }
    return { updatedCount: count };
  }

  const res = await pool.query(
    `UPDATE online_product_inventory
     SET available_qty = daily_cap, last_reset_date = $2, updated_at = NOW()
     WHERE branch_id = $1 AND track_inventory = TRUE AND daily_cap > 0`,
    [safeBranch, todayIso]
  );
  return { updatedCount: res.rowCount || 0 };
}

/**
 * Releases expired pending-payment stock reservations automatically.
 */
export async function releaseExpiredReservations(branchId: string): Promise<number> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    const store = getLocalStore(safeBranch);
    const now = Date.now();
    let released = 0;
    for (const order of store.orders.values()) {
      if (
        order.orderStatus === 'pending_payment' &&
        order.stockReserved &&
        order.reservationExpiresAt &&
        new Date(order.reservationExpiresAt).getTime() < now
      ) {
        for (const item of order.items) {
          const inv = store.inventory.get(item.productId);
          if (inv && inv.trackInventory) {
            const releaseQty = roundBaseQty(Number(item.baseEquivalentTotal ?? item.quantity), 3);
            inv.availableQty = roundBaseQty(inv.availableQty + releaseQty, 3);
            inv.reservedQty = roundBaseQty(Math.max(0, inv.reservedQty - releaseQty), 3);
          }
        }
        order.stockReserved = false;
        order.orderStatus = 'cancelled';
        order.paymentStatus = 'failed';
        order.updatedAt = new Date().toISOString();
        releaseLocalPromoRedemptionsForOrder(safeBranch, order.id);
        await releaseWalletReservationForOrder({
          branchId: safeBranch,
          orderId: order.id,
          actorName: 'system',
          reason: 'انقضای مهلت پرداخت آنلاین و آزادسازی اعتبار رزروشده',
        }).catch(() => {});
        released++;
      }
    }
    return released;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const expired = await client.query(
      `SELECT id FROM online_orders
       WHERE branch_id = $1
         AND order_status = 'pending_payment'
         AND stock_reserved = TRUE
         AND reservation_expires_at IS NOT NULL
         AND reservation_expires_at < NOW()
       FOR UPDATE SKIP LOCKED`,
      [safeBranch]
    );

    for (const row of expired.rows) {
      await releaseOrderStockInTx(client, safeBranch, row.id);
      await client.query(
        `UPDATE online_orders
         SET order_status = 'cancelled', payment_status = 'failed', stock_reserved = FALSE, updated_at = NOW()
         WHERE id = $1`,
        [row.id]
      );
      await releaseOrderPromoRedemptionsInTx(client, safeBranch, String(row.id));
      await releaseWalletReservationForOrder({
        branchId: safeBranch,
        orderId: String(row.id),
        actorName: 'system',
        reason: 'انقضای مهلت پرداخت آنلاین و آزادسازی اعتبار رزروشده',
        pgClient: client,
      }).catch(() => {});
      await insertOrderEventTx(
        client,
        row.id,
        'reservation_expired',
        'pending_payment',
        'cancelled',
        'system',
        'سیستم',
        'مهلت پرداخت آنلاین به پایان رسید و موجودی آزاد شد.'
      );
    }

    await client.query('COMMIT');
    return expired.rows.length;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function releaseOrderPromoRedemptionsInTx(
  client: PoolClient,
  branchId: string,
  orderId: string
): Promise<void> {
  await client.query('SAVEPOINT sp_cancel_promo_release');
  try {
    const delRed = await client.query(
      `DELETE FROM online_promo_redemptions
       WHERE branch_id = $1 AND order_id = $2
       RETURNING promo_id`,
      [branchId, orderId]
    );
    for (const rr of delRed.rows) {
      await client.query(
        `UPDATE online_promo_codes
         SET used_count = GREATEST(0, used_count - 1), updated_at = NOW()
         WHERE id = $1 AND branch_id = $2`,
        [rr.promo_id, branchId]
      );
    }
    await client.query('RELEASE SAVEPOINT sp_cancel_promo_release');
  } catch (err: any) {
    await client.query('ROLLBACK TO SAVEPOINT sp_cancel_promo_release');
    await client.query('RELEASE SAVEPOINT sp_cancel_promo_release');
    if (err?.code !== '42P01' && err?.code !== '42703') throw err;
  }
}

async function releaseOrderStockInTx(client: PoolClient, branchId: string, orderId: string): Promise<void> {
  const itemsRes = await client.query(
    `SELECT product_id, quantity, base_equivalent_total FROM online_order_items WHERE order_id = $1`,
    [orderId]
  );
  for (const it of itemsRes.rows) {
    const releaseQty = roundBaseQty(
      Number(it.base_equivalent_total !== null && it.base_equivalent_total !== undefined ? it.base_equivalent_total : it.quantity || 0),
      3
    );
    await client.query(
      `UPDATE online_product_inventory
       SET available_qty = available_qty + $3,
           reserved_qty = GREATEST(0, reserved_qty - $3),
           updated_at = NOW()
       WHERE branch_id = $1 AND product_id = $2 AND track_inventory = TRUE`,
      [branchId, it.product_id, releaseQty]
    );
  }
}

async function insertOrderEventTx(
  client: PoolClient,
  orderId: string,
  eventType: string,
  fromStatus: string | null,
  toStatus: string | null,
  actorType: 'customer' | 'staff' | 'system' | 'gateway',
  actorName: string,
  note?: string,
  metadata?: Record<string, unknown>
): Promise<void> {
  await client.query(
    `INSERT INTO online_order_events (
       id, order_id, event_type, from_status, to_status, actor_type, actor_name, note, metadata_json
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
    [
      `oevt-${crypto.randomUUID()}`,
      orderId,
      eventType,
      fromStatus,
      toStatus,
      actorType,
      actorName,
      note || null,
      metadata ? JSON.stringify(metadata) : null,
    ]
  );
}

// ---------------------------------------------------------------------------
// 3. Payment Gateway Configs (Server-side secrets, masked public output)
// ---------------------------------------------------------------------------

export async function resolveGatewayCredentials(
  branchId: string,
  provider: PaymentGatewayProvider
): Promise<ResolvedGatewayCredentials> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const envPublicUrl = String(process.env.ONLINE_STORE_PUBLIC_URL || process.env.APP_URL || '').trim().replace(/\/+$/, '');

  let dbRow: any = null;
  if (pool) {
    const res = await pool.query(
      `SELECT * FROM payment_gateway_configs WHERE branch_id = $1 AND provider = $2 LIMIT 1`,
      [safeBranch, provider]
    );
    dbRow = res.rows[0] || null;
  } else {
    dbRow = getLocalStore(safeBranch).gateways.get(provider) || null;
  }

  if (provider === 'zarinpal') {
    const envMerchant = String(process.env.ZARINPAL_MERCHANT_ID || '').trim();
    const envSandbox = String(process.env.ZARINPAL_SANDBOX || 'true').toLowerCase() !== 'false';
    const configuredViaEnv = Boolean(envMerchant);
    const merchantId = configuredViaEnv ? envMerchant : String(dbRow?.merchant_id ?? dbRow?.merchantId ?? '').trim();
    return {
      provider: 'zarinpal',
      enabled: dbRow ? Boolean(dbRow.enabled) : configuredViaEnv,
      sandbox: dbRow ? Boolean(dbRow.sandbox) : envSandbox,
      merchantId,
      apiKey: '',
      callbackBaseUrl: String(dbRow?.callback_base_url ?? dbRow?.callbackBaseUrl ?? envPublicUrl).trim().replace(/\/+$/, ''),
      currency: (dbRow?.currency === 'IRT' ? 'IRT' : 'IRR') as 'IRR' | 'IRT',
      configuredViaEnv,
    };
  }

  const envApiKey = String(process.env.IDPAY_API_KEY || '').trim();
  const envSandbox = String(process.env.IDPAY_SANDBOX || 'true').toLowerCase() !== 'false';
  const configuredViaEnv = Boolean(envApiKey);
  const apiKey = configuredViaEnv ? envApiKey : String(dbRow?.api_key ?? dbRow?.apiKey ?? '').trim();

  return {
    provider: 'idpay',
    enabled: dbRow ? Boolean(dbRow.enabled) : configuredViaEnv,
    sandbox: dbRow ? Boolean(dbRow.sandbox) : envSandbox,
    merchantId: '',
    apiKey,
    callbackBaseUrl: String(dbRow?.callback_base_url ?? dbRow?.callbackBaseUrl ?? envPublicUrl).trim().replace(/\/+$/, ''),
    currency: 'IRR',
    configuredViaEnv,
  };
}

export async function getPaymentGatewayPublicConfigs(branchId: string): Promise<PaymentGatewayPublicConfig[]> {
  const providers: PaymentGatewayProvider[] = ['zarinpal', 'idpay'];
  const out: PaymentGatewayPublicConfig[] = [];
  for (const p of providers) {
    const creds = await resolveGatewayCredentials(branchId, p);
    const secretVal = p === 'zarinpal' ? creds.merchantId : creds.apiKey;
    out.push({
      provider: p,
      labelFa: p === 'zarinpal' ? 'زرین‌پال (Zarinpal v4)' : 'آیدی‌پی (IDPay v1.1)',
      enabled: creds.enabled && hasGatewayCredentials(creds),
      sandbox: creds.sandbox,
      configuredViaEnv: creds.configuredViaEnv,
      hasCredentials: hasGatewayCredentials(creds),
      merchantIdMasked: maskSecret(secretVal),
      callbackBaseUrl: creds.callbackBaseUrl,
      currency: creds.currency,
    });
  }
  return out;
}

export async function savePaymentGatewayConfig(
  branchId: string,
  input: {
    provider: PaymentGatewayProvider;
    enabled: boolean;
    sandbox: boolean;
    merchantId?: string;
    apiKey?: string;
    callbackBaseUrl?: string;
    currency?: 'IRR' | 'IRT';
  },
  actorUsername: string
): Promise<PaymentGatewayPublicConfig[]> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const existing = await resolveGatewayCredentials(safeBranch, input.provider);

  const nextMerchantId =
    typeof input.merchantId === 'string' && input.merchantId.trim()
      ? input.merchantId.trim()
      : existing.merchantId;
  const nextApiKey =
    typeof input.apiKey === 'string' && input.apiKey.trim()
      ? input.apiKey.trim()
      : existing.apiKey;
  const nextCallback =
    typeof input.callbackBaseUrl === 'string'
      ? input.callbackBaseUrl.trim().replace(/\/+$/, '')
      : existing.callbackBaseUrl;
  const nextCurrency = input.provider === 'idpay' ? 'IRR' : input.currency === 'IRT' ? 'IRT' : 'IRR';

  if (!pool) {
    getLocalStore(safeBranch).gateways.set(input.provider, {
      enabled: Boolean(input.enabled),
      sandbox: Boolean(input.sandbox),
      merchantId: nextMerchantId,
      apiKey: nextApiKey,
      callbackBaseUrl: nextCallback,
      currency: nextCurrency,
      updatedAt: new Date().toISOString(),
    });
    return getPaymentGatewayPublicConfigs(safeBranch);
  }

  await pool.query(
    `INSERT INTO payment_gateway_configs (
       branch_id, provider, enabled, sandbox, merchant_id, api_key, callback_base_url, currency, updated_by, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
     ON CONFLICT (branch_id, provider) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       sandbox = EXCLUDED.sandbox,
       merchant_id = EXCLUDED.merchant_id,
       api_key = EXCLUDED.api_key,
       callback_base_url = EXCLUDED.callback_base_url,
       currency = EXCLUDED.currency,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [
      safeBranch,
      input.provider,
      Boolean(input.enabled),
      Boolean(input.sandbox),
      nextMerchantId,
      nextApiKey,
      nextCallback,
      nextCurrency,
      actorUsername,
    ]
  );

  return getPaymentGatewayPublicConfigs(safeBranch);
}

// ---------------------------------------------------------------------------
// 4. Public Storefront Catalog (Single Source of Truth: ERP products + digitalMenu + online inventory)
// ---------------------------------------------------------------------------

export async function buildPublicShopCatalog(
  branchIdOrSlug?: string,
  fallbackErpData?: {
    periods?: ErpPeriodLike[];
    productCategories?: ErpCategoryLike[];
    products?: ErpProductLike[];
    digitalMenu?: DigitalMenuConfig | null;
  }
): Promise<PublicShopCatalogPayload> {
  const branch = isPostgresModeActive()
    ? await resolveBranchRecord(branchIdOrSlug)
    : {
        id: branchIdOrSlug || DEFAULT_BRANCH_ID,
        name: 'شعبه مرکزی گاتان',
        slug: 'main',
      };

  const safeBranch = branch.id;
  await releaseExpiredReservations(safeBranch).catch(() => {});

  const settings = await getBranchStoreSettings(safeBranch);
  const inventoryList = await listOnlineProductInventory(safeBranch);
  const invMap = new Map(inventoryList.map((i) => [i.productId, i]));
  const gatewayConfigs = await getPaymentGatewayPublicConfigs(safeBranch);

  let periods: ErpPeriodLike[] = fallbackErpData?.periods || [];
  let productCategories: ErpCategoryLike[] = fallbackErpData?.productCategories || [];
  let products: ErpProductLike[] = fallbackErpData?.products || [];
  let digitalMenu: DigitalMenuConfig | null = fallbackErpData?.digitalMenu || null;

  if (isPostgresModeActive()) {
    const loaded = await loadCollectionsFromPg(
      {
        id: 'system-online-store',
        username: 'online_store',
        fullName: 'فروشگاه آنلاین گاتان',
        role: 'مدیر ارشد',
        permissions: ['*'],
        allowedBranches: ['*'],
      },
      ['periods', 'productCategories', 'products', 'digitalMenu'],
      safeBranch
    );
    periods = (loaded.collections.periods as ErpPeriodLike[]) || [];
    productCategories = (loaded.collections.productCategories as ErpCategoryLike[]) || [];
    products = (loaded.collections.products as ErpProductLike[]) || [];
    digitalMenu = (loaded.collections.digitalMenu as DigitalMenuConfig) || null;
  }

  const menuPayload = buildPublicDigitalMenuPayload({
    periods,
    productCategories,
    products,
    digitalMenu,
    channel: 'online',
  });

  const shopProducts: PublicShopProduct[] = [];
  for (const mp of menuPayload.products) {
    const inv = invMap.get(mp.id);
    if (inv && !inv.onlineEnabled) continue;
    // Skip items with zero price so customers cannot order unpriced items
    if (mp.priceRials <= 0) continue;

    const trackInventory = Boolean(inv?.trackInventory);
    const remainingQty = trackInventory ? roundBaseQty(Math.max(0, Number(inv?.availableQty || 0)), 3) : null;
    const saleTypes = getActiveSaleTypes(mp.saleTypes);
    const minReqBase =
      saleTypes.length > 0
        ? Math.min(...saleTypes.map((st) => Math.max(0.001, Number(st.baseEquivalentQty || 1))))
        : 1;
    const isAvailable =
      mp.isAvailable && (!trackInventory || (remainingQty !== null && remainingQty + 1e-6 >= minReqBase));

    shopProducts.push({
      id: mp.id,
      categoryId: mp.categoryId,
      subcategoryId: mp.subcategoryId || null,
      code: mp.code,
      nameFa: mp.nameFa,
      nameEn: mp.nameEn,
      descriptionFa: mp.descriptionFa,
      descriptionEn: mp.descriptionEn,
      imageUrl: mp.imageUrl,
      priceRial: mp.priceRials,
      packagingFeeRial: toSafeIntegerRial(mp.onlinePackagingFeeRial || 0),
      unit: mp.unit,
      weightGrams: mp.weightGrams,
      featured: mp.featured,
      isAvailable,
      trackInventory,
      remainingQty,
      prepMinutes: inv?.prepMinutes || settings.defaultPrepMinutes,
      maxPerOrder: inv?.maxPerOrder || 20,
      isCustomOrder: Boolean(inv?.isCustomOrder),
      allergens: mp.allergens,
      dietaryLabels: mp.dietaryLabels,
      collectionIds: [],
      options: inv?.options || [],
      saleTypes,
      displayOrder: mp.displayOrder,
    });
  }

  const shopProductIdSet = new Set(shopProducts.map((p) => p.id));
  const productCollectionMap = new Map<string, string[]>();
  const collections = (menuPayload.collections || [])
    .map((col) => {
      const validIds = col.productIds.filter((pid) => shopProductIdSet.has(pid));
      return {
        ...col,
        productIds: validIds,
        productCount: validIds.length,
      };
    })
    .filter((col) => col.productCount > 0);

  for (const col of collections) {
    for (const pid of col.productIds) {
      const list = productCollectionMap.get(pid) || [];
      list.push(col.id);
      productCollectionMap.set(pid, list);
    }
  }

  const countByCat = new Map<string, number>();
  const countBySub = new Map<string, number>();
  const countByAttr = new Map<string, number>();

  const ratingSummaries = await getProductRatingSummaries(safeBranch).catch(() => ({} as Record<string, { avgRating: number; reviewCount: number }>));

  for (const p of shopProducts) {
    countByCat.set(p.categoryId, (countByCat.get(p.categoryId) || 0) + 1);
    if (p.subcategoryId) {
      countBySub.set(p.subcategoryId, (countBySub.get(p.subcategoryId) || 0) + 1);
    }
    for (const attrId of p.dietaryLabels) {
      countByAttr.set(attrId, (countByAttr.get(attrId) || 0) + 1);
    }
    p.collectionIds = productCollectionMap.get(p.id) || [];
    const rs = ratingSummaries[p.id];
    if (rs && rs.reviewCount > 0) {
      p.ratingAvg = rs.avgRating;
      p.reviewCount = rs.reviewCount;
    }
  }

  const categories = menuPayload.categories
    .filter((c) => (countByCat.get(c.id) || 0) > 0)
    .map((c) => ({
      id: c.id,
      nameFa: c.nameFa,
      nameEn: c.nameEn,
      descriptionFa: c.descriptionFa,
      imageUrl: c.imageUrl || undefined,
      productCount: countByCat.get(c.id) || 0,
      subcategories: (c.subcategories || [])
        .map((sub) => ({
          ...sub,
          productCount: countBySub.get(sub.id) || 0,
        }))
        .filter((sub) => sub.productCount > 0),
    }));

  const attributes = (menuPayload.attributes || [])
    .map((attr) => ({
      ...attr,
      productCount: countByAttr.get(attr.id) || 0,
    }))
    .filter((attr) => attr.productCount > 0);

  const availablePaymentMethods: PublicShopCatalogPayload['availablePaymentMethods'] = [];

  if (settings.allowOnlineGateway) {
    for (const gw of gatewayConfigs) {
      if (gw.enabled && gw.hasCredentials) {
        availablePaymentMethods.push({
          method: gw.provider,
          provider: gw.provider,
          label: gw.provider === 'zarinpal' ? 'پرداخت آنلاین (زرین‌پال)' : 'پرداخت آنلاین (آیدی‌پی)',
          description: 'پرداخت امن با کلیه کارت‌های عضو شتاب',
          enabled: true,
        });
      }
    }
  }

  if (settings.allowPosOnDelivery) {
    availablePaymentMethods.push({
      method: 'pos_on_delivery',
      label: 'پرداخت با کارت‌خوان هنگام تحویل',
      description: 'تسویه با دستگاه کارت‌خوان سیار پیک یا صندوق شعبه هنگام تحویل سفارش',
      enabled: true,
    });
  }

  if (settings.allowCashPickup) {
    availablePaymentMethods.push({
      method: 'cash_pickup',
      label: 'پرداخت حضوری در شعبه',
      description: 'مناسب تحویل حضوری — تسویه در صندوق شعبه هنگام دریافت سفارش',
      enabled: true,
    });
  }

  const withinHours = isWithinStoreHours(settings.openHour, settings.closeHour);

  return {
    branchId: safeBranch,
    branchName: branch.name,
    branchSlug: branch.slug,
    storeEnabled: settings.enabled,
    acceptingOrders: settings.enabled && settings.acceptingOrders && withinHours,
    isWithinHours: withinHours,
    settings,
    appearance: {
      cafeNameFa: menuPayload.appearance.cafeNameFa,
      cafeNameEn: menuPayload.appearance.cafeNameEn,
      taglineFa: menuPayload.appearance.taglineFa,
      taglineEn: menuPayload.appearance.taglineEn || '',
      heroTitleFa: menuPayload.appearance.heroTitleFa || '',
      heroTitleEn: menuPayload.appearance.heroTitleEn || '',
      storyTitleFa: menuPayload.appearance.storyTitleFa || '',
      storyTitleEn: menuPayload.appearance.storyTitleEn || '',
      storyBodyFa: menuPayload.appearance.storyBodyFa || '',
      storyBodyEn: menuPayload.appearance.storyBodyEn || '',
      storyImageUrl: menuPayload.appearance.storyImageUrl || '',
      galleryImages: menuPayload.appearance.galleryImages || [],
      logoUrl: menuPayload.appearance.logoUrl,
      coverImageUrl: menuPayload.appearance.coverImageUrl,
      backgroundColor: menuPayload.appearance.backgroundColor,
      primaryColor: menuPayload.appearance.primaryColor,
      secondaryColor: menuPayload.appearance.secondaryColor,
      addressFa: settings.pickupAddressFa || menuPayload.appearance.addressFa,
      addressEn: menuPayload.appearance.addressEn || '',
      hoursFa: menuPayload.appearance.hoursFa,
      hoursEn: menuPayload.appearance.hoursEn || '',
      phoneDisplay: settings.supportPhone || menuPayload.appearance.phoneDisplay,
      instagramHandle: menuPayload.appearance.instagramHandle,
    },
    availablePaymentMethods,
    categories,
    attributes,
    collections,
    products: shopProducts,
    generatedAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 5. ERP Customer Sync Helper (Zero Duplicate Customer Directory)
// ---------------------------------------------------------------------------

export function invalidateCustomerReconcileCache(branchId?: string): void {
  const safe = String(branchId || '').trim();
  if (safe) {
    for (const key of Array.from(reconcileLastRunByBranch.keys())) {
      if (key === safe || key.startsWith(`${safe}::`)) {
        reconcileLastRunByBranch.delete(key);
      }
    }
  } else {
    reconcileLastRunByBranch.clear();
  }
}

function normalizeJalaliYmd(raw?: unknown): string {
  const s = String(raw || '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[-.]/g, '/');
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const day = Number(m[3]);
  if (y < 1300 || y > 1500 || mo < 1 || mo > 12 || day < 1 || day > 31) return '';
  return `${String(y).padStart(4, '0')}/${String(mo).padStart(2, '0')}/${String(day).padStart(2, '0')}`;
}

function jalaliYmdToOrdinal(ymd: string): number {
  if (!ymd) return 0;
  const parts = ymd.split('/');
  if (parts.length !== 3) return 0;
  return Number(parts[0]) * 10000 + Number(parts[1]) * 100 + Number(parts[2]);
}

function getJalaliYmdForDate(dateInput?: Date | string | number): string {
  const parsed = dateInput !== undefined && dateInput !== null ? new Date(dateInput) : new Date();
  const safeDate = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const parts = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(safeDate);
  const y = parts.find((p) => p.type === 'year')?.value || '';
  const m = parts.find((p) => p.type === 'month')?.value || '';
  const d = parts.find((p) => p.type === 'day')?.value || '';
  return normalizeJalaliYmd(`${y}/${m}/${d}`);
}

function extractNumericIdSuffix(id: unknown): number {
  const m = /(\d+)\s*$/.exec(String(id || ''));
  return m ? Number(m[1]) : 0;
}

export function resolveTargetPeriodId(
  periods: any[],
  preferredPeriodId?: string,
  referenceDate?: Date | string | number
): string {
  const safePeriods = (Array.isArray(periods) ? periods : []).filter((p) => p && p.id);
  const pref = String(preferredPeriodId || '').trim();
  if (pref && safePeriods.some((p) => String(p.id) === pref)) {
    return pref;
  }
  if (safePeriods.length === 0) {
    return pref || 'p-1';
  }

  const refYmd = getJalaliYmdForDate(referenceDate);
  const refOrd = jalaliYmdToOrdinal(refYmd);

  const enriched = safePeriods.map((p, idx) => {
    const startYmd = normalizeJalaliYmd(p.startDate);
    const endYmd = normalizeJalaliYmd(p.endDate);
    const startOrd = jalaliYmdToOrdinal(startYmd);
    const endOrd = jalaliYmdToOrdinal(endYmd);
    const createdMs = p.createdAt ? new Date(p.createdAt).getTime() || 0 : 0;
    const isActive = p.isActive !== false;
    return {
      id: String(p.id),
      isActive,
      startOrd,
      endOrd,
      span: startOrd > 0 && endOrd >= startOrd ? endOrd - startOrd : Number.MAX_SAFE_INTEGER,
      createdMs,
      numId: extractNumericIdSuffix(p.id),
      idx,
    };
  });

  // 1) Exact date-range match: period whose [startDate, endDate] contains the registration/event date
  if (refOrd > 0) {
    const containing = enriched.filter(
      (e) => e.startOrd > 0 && e.endOrd >= e.startOrd && refOrd >= e.startOrd && refOrd <= e.endOrd
    );
    if (containing.length > 0) {
      const activeContaining = containing.filter((e) => e.isActive);
      const pool = activeContaining.length > 0 ? activeContaining : containing;
      pool.sort(
        (a, b) =>
          a.span - b.span ||
          b.startOrd - a.startOrd ||
          b.createdMs - a.createdMs ||
          b.numId - a.numId ||
          b.idx - a.idx
      );
      return pool[0].id;
    }

    // 2) Open-ended period whose startDate <= registration/event date (when endDate is omitted)
    const openEnded = enriched.filter((e) => e.startOrd > 0 && e.endOrd === 0 && refOrd >= e.startOrd);
    if (openEnded.length > 0) {
      const activeOpen = openEnded.filter((e) => e.isActive);
      const pool = activeOpen.length > 0 ? activeOpen : openEnded;
      pool.sort(
        (a, b) =>
          b.startOrd - a.startOrd ||
          b.createdMs - a.createdMs ||
          b.numId - a.numId ||
          b.idx - a.idx
      );
      return pool[0].id;
    }
  }

  // 3) Chronological fallback: pick the latest active period by endDate, startDate, createdAt, then numeric id
  const activePool = enriched.filter((e) => e.isActive);
  const fallbackPool = activePool.length > 0 ? activePool : enriched;
  fallbackPool.sort(
    (a, b) =>
      b.endOrd - a.endOrd ||
      b.startOrd - a.startOrd ||
      b.createdMs - a.createdMs ||
      b.numId - a.numId ||
      b.idx - a.idx
  );
  return fallbackPool[0].id;
}

function mergeErpCustomerAddresses(
  existingAddresses: unknown,
  incomingAddresses: unknown,
  fallbackSingleAddress?: string,
  replaceExisting = false
): Array<{
  id: string;
  label: string;
  address: string;
  plaque?: string;
  unit?: string;
  floor?: string;
  postalCode?: string;
  receiverName?: string;
  receiverPhone?: string;
  lat?: number;
  lng?: number;
  note?: string;
  isDefault?: boolean;
}> {
  const existing = !replaceExisting && Array.isArray(existingAddresses) ? existingAddresses : [];
  const incoming = Array.isArray(incomingAddresses) ? incomingAddresses : [];
  const result: Array<any> = [];
  const seenText = new Set<string>();

  const pushClean = (raw: any, forceDefault?: boolean) => {
    if (!raw || typeof raw !== 'object') return;
    const text = String(raw.address || '').trim();
    if (!text) return;
    const normKey = text.replace(/\s+/g, ' ').toLowerCase();
    if (seenText.has(normKey)) return;
    seenText.add(normKey);
    result.push({
      id: String(raw.id || `addr-${crypto.randomUUID().slice(0, 8)}`),
      label: String(raw.label || 'نشانی').trim().slice(0, 40) || 'نشانی',
      address: text.slice(0, 400),
      ...(raw.plaque ? { plaque: String(raw.plaque).trim().slice(0, 24) } : {}),
      ...(raw.unit ? { unit: String(raw.unit).trim().slice(0, 24) } : {}),
      ...(raw.floor ? { floor: String(raw.floor).trim().slice(0, 24) } : {}),
      ...(raw.postalCode ? { postalCode: String(raw.postalCode).trim().slice(0, 20) } : {}),
      ...(raw.receiverName ? { receiverName: String(raw.receiverName).trim().slice(0, 80) } : {}),
      ...(raw.receiverPhone ? { receiverPhone: String(raw.receiverPhone).trim().slice(0, 20) } : {}),
      ...(typeof raw.lat === 'number' && Number.isFinite(raw.lat) ? { lat: raw.lat } : {}),
      ...(typeof raw.lng === 'number' && Number.isFinite(raw.lng) ? { lng: raw.lng } : {}),
      ...(raw.note ? { note: String(raw.note).trim().slice(0, 200) } : {}),
      isDefault: forceDefault !== undefined ? forceDefault : Boolean(raw.isDefault),
    });
  };

  for (const a of incoming) pushClean(a);
  for (const a of existing) pushClean(a);
  if (!replaceExisting && fallbackSingleAddress && fallbackSingleAddress.trim()) {
    pushClean({
      id: `addr-primary-${crypto.randomUUID().slice(0, 6)}`,
      label: 'نشانی اصلی',
      address: fallbackSingleAddress.trim(),
      isDefault: result.length === 0,
    });
  }
  if (result.length > 0 && !result.some((a) => a.isDefault)) {
    result[0].isDefault = true;
  }
  return result;
}

const SYSTEM_ONLINE_ACTOR: PgUserPublic = {
  id: 'system-online-store',
  username: 'online_store',
  fullName: 'فروشگاه آنلاین گاتان',
  name: 'فروشگاه آنلاین گاتان',
  role: 'مدیر ارشد',
  permissions: ['*'],
  allowedBranches: ['*'],
  is2FA: false,
  isActive: true,
};

function isPlaceholderCustomerName(rawName: unknown, normMobile: string): boolean {
  const clean = String(rawName || '').trim();
  if (!clean || clean.length < 2) return true;
  if (normMobile && normalizeIranianMobile(clean) === normMobile) return true;
  if (clean === 'مشتری فروشگاه آنلاین' || clean === 'مشتری بدون نام' || clean.startsWith('مشتری آنلاین')) {
    return true;
  }
  return false;
}

export async function findCanonicalErpCustomerByMobile(
  mobileRaw: string,
  preferredBranchId?: string
): Promise<{ customer: any; branchId: string } | null> {
  const normMobile = normalizeIranianMobile(mobileRaw);
  if (!normMobile) return null;

  if (!isPostgresModeActive()) {
    const localRec = localErpCustomersByMobile.get(normMobile);
    if (!localRec) return null;
    return {
      customer: localRec,
      branchId: String(localRec.defaultBranchId || preferredBranchId || DEFAULT_BRANCH_ID),
    };
  }

  const candidateBranches: string[] = [];
  const pushBranch = (id?: string) => {
    const clean = String(id || '').trim();
    if (clean && !candidateBranches.includes(clean)) candidateBranches.push(clean);
  };

  if (preferredBranchId) {
    try {
      pushBranch((await resolveBranchRecord(preferredBranchId)).id);
    } catch {
      pushBranch(preferredBranchId);
    }
  }
  pushBranch(DEFAULT_BRANCH_ID);
  try {
    const allBranches = await getPublicBranchesFromPg();
    for (const b of allBranches) pushBranch(b.id);
  } catch {
    // fallback to already queued branches
  }

  for (const bId of candidateBranches) {
    try {
      const loaded = await loadCollectionsFromPg(SYSTEM_ONLINE_ACTOR, ['periods', 'customers'], bId);
      const periods = Array.isArray(loaded.collections.periods) ? (loaded.collections.periods as any[]) : [];
      const customers = Array.isArray(loaded.collections.customers) ? (loaded.collections.customers as any[]) : [];
      const activePeriodId = resolveTargetPeriodId(periods);
      const matches = customers.filter(
        (c) =>
          c &&
          (normalizeIranianMobile(c.phone) === normMobile || normalizeIranianMobile(c.tel) === normMobile)
      );
      if (matches.length > 0) {
        const bestNamedInActive = matches.find(
          (c) => String(c.periodId || '') === activePeriodId && !isPlaceholderCustomerName(c.name, normMobile)
        );
        const anyInActive = matches.find((c) => String(c.periodId || '') === activePeriodId);
        const bestNamedAny = [...matches].reverse().find((c) => !isPlaceholderCustomerName(c.name, normMobile));
        const chosen = bestNamedInActive || anyInActive || bestNamedAny || matches[matches.length - 1];
        // Hydrate real name / gender / birthday if active record had placeholder name while sibling record had real data
        if (bestNamedAny && isPlaceholderCustomerName(chosen.name, normMobile)) {
          return {
            customer: {
              ...chosen,
              name: bestNamedAny.name,
              gender: chosen.gender || bestNamedAny.gender,
              birthdayJalali: chosen.birthdayJalali || bestNamedAny.birthdayJalali,
            },
            branchId: bId,
          };
        }
        return { customer: chosen, branchId: bId };
      }
    } catch {
      // continue to next branch
    }
  }
  return null;
}

export async function upsertCanonicalErpCustomerRecord(
  branchId: string,
  params: {
    name?: string;
    forceNameUpdate?: boolean;
    gender?: CustomerGender | '' | string;
    mobile: string;
    address?: string;
    savedAddresses?: Array<Record<string, any>>;
    replaceAddresses?: boolean;
    source?: 'online_store' | 'in_store';
    hasOnlineAccount?: boolean;
    mobileVerified?: boolean;
    verifiedAt?: string;
    birthdayJalali?: string;
    marketingSmsOptIn?: boolean;
    defaultBranchId?: string;
    preferredPeriodId?: string;
  }
): Promise<any | undefined> {
  const normMobile = normalizeIranianMobile(params.mobile);
  if (!normMobile) return undefined;
  const nowIso = new Date().toISOString();
  const incomingSource = params.source || 'online_store';
  const incomingName = String(params.name || '').trim();
  const incomingNameIsReal = !isPlaceholderCustomerName(incomingName, normMobile);
  const incomingGender =
    params.gender !== undefined ? normalizeCustomerGender(params.gender) : undefined;
  const incomingAddr = String(params.address || '').trim();
  const markOnlineAccount = params.hasOnlineAccount === true || incomingSource === 'online_store';

  if (!isPostgresModeActive()) {
    const safeBranch = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
    const existing = localErpCustomersByMobile.get(normMobile);
    const nextSource: 'in_store' | 'online_store' | 'both' =
      existing?.customerSource === 'in_store' && incomingSource === 'online_store'
        ? 'both'
        : existing?.customerSource === 'both'
          ? 'both'
          : existing?.customerSource || incomingSource;

    const curName = String(existing?.name || '').trim();
    const curNameIsPlaceholder = isPlaceholderCustomerName(curName, normMobile);
    const nextName =
      (params.forceNameUpdate || curNameIsPlaceholder) && incomingNameIsReal
        ? incomingName
        : curName || (incomingNameIsReal ? incomingName : `مشتری آنلاین ${normMobile}`);
    const nextGender =
      incomingGender !== undefined
        ? incomingGender
        : normalizeCustomerGender(existing?.gender);

    const nextAddresses = mergeErpCustomerAddresses(
      existing?.addresses,
      params.savedAddresses,
      params.replaceAddresses ? undefined : incomingAddr || String(existing?.address || '').trim(),
      Boolean(params.replaceAddresses)
    );
    const defaultAddrText =
      nextAddresses.find((a) => a.isDefault)?.address || nextAddresses[0]?.address || '';
    const nextAddress = params.replaceAddresses
      ? defaultAddrText || incomingAddr
      : String(existing?.address || '').trim() || incomingAddr || defaultAddrText;

    const isOnlineOnly = nextSource === 'online_store';
    const saved = {
      ...(existing || {}),
      id: existing?.id || `cust-onl-${crypto.randomUUID().slice(0, 8)}`,
      periodId: existing?.periodId || params.preferredPeriodId || 'p-1',
      code: existing?.code || `C-${1000 + localErpCustomersByMobile.size + 1}`,
      name: nextName,
      gender: nextGender,
      type: existing?.type || 'حقیقی',
      customerSource: nextSource,
      hasOnlineAccount: Boolean(existing?.hasOnlineAccount || markOnlineAccount),
      mobileVerified:
        params.mobileVerified !== undefined
          ? Boolean(params.mobileVerified)
          : Boolean(existing?.mobileVerified),
      verifiedAt: params.verifiedAt || existing?.verifiedAt,
      birthdayJalali:
        params.birthdayJalali !== undefined
          ? String(params.birthdayJalali || '').trim()
          : String(existing?.birthdayJalali || ''),
      marketingSmsOptIn:
        params.marketingSmsOptIn !== undefined
          ? Boolean(params.marketingSmsOptIn)
          : Boolean(existing?.marketingSmsOptIn),
      defaultBranchId:
        params.defaultBranchId !== undefined
          ? params.defaultBranchId || undefined
          : existing?.defaultBranchId || safeBranch,
      phone: normMobile,
      address: nextAddress,
      addresses: nextAddresses,
      creditLimit: isOnlineOnly ? 0 : Number(existing?.creditLimit || 0),
      paymentTerms: isOnlineOnly ? 'نقدی' : existing?.paymentTerms || 'نقدی',
      settlementPeriodDays: isOnlineOnly ? 0 : Number(existing?.settlementPeriodDays ?? 0),
      discountPercent: Number(existing?.discountPercent || 0),
      isActive: existing?.isActive !== undefined ? existing.isActive : true,
      status: existing?.status || 'active',
      notes: existing?.notes || 'ثبت‌شده به‌صورت خودکار از فروشگاه آنلاین گاتان',
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };
    localErpCustomersByMobile.set(normMobile, saved);
    return saved;
  }

  try {
    const resolvedBranch = await resolveBranchRecord(branchId);
    const safeBranch = resolvedBranch.id;
    const loaded = await loadCollectionsFromPg(SYSTEM_ONLINE_ACTOR, ['periods', 'customers'], safeBranch);
    const periods = Array.isArray(loaded.collections.periods) ? (loaded.collections.periods as any[]) : [];
    const customers = Array.isArray(loaded.collections.customers) ? (loaded.collections.customers as any[]) : [];
    const activePeriodId = resolveTargetPeriodId(periods, params.preferredPeriodId);

    const matchingCustomers = customers.filter(
      (c) =>
        c &&
        (normalizeIranianMobile(c.phone) === normMobile || normalizeIranianMobile(c.tel) === normMobile)
    );
    const activePeriodMatches = matchingCustomers.filter(
      (c) => String(c.periodId || '') === activePeriodId
    );
    // Prefer a real-named / non-placeholder / existing in-store record as canonical in active period
    const matchedInActive =
      activePeriodMatches.find(
        (c) => !isPlaceholderCustomerName(c.name, normMobile) && !String(c.id || '').startsWith('cust-onl-')
      ) ||
      activePeriodMatches.find((c) => !isPlaceholderCustomerName(c.name, normMobile)) ||
      activePeriodMatches[0];

    const bestRealNameAcrossAll =
      (incomingNameIsReal ? incomingName : '') ||
      String(
        [...matchingCustomers]
          .reverse()
          .find((c) => !isPlaceholderCustomerName(c.name, normMobile))?.name || ''
      ).trim();
    const bestGenderAcrossAll =
      (incomingGender !== undefined && incomingGender ? incomingGender : '') ||
      normalizeCustomerGender(
        [...matchingCustomers].reverse().find((c) => normalizeCustomerGender(c.gender))?.gender
      );
    const matchedAny =
      [...matchingCustomers].reverse().find((c) => !isPlaceholderCustomerName(c.name, normMobile)) ||
      matchingCustomers[matchingCustomers.length - 1];

    const upserts: Array<{ id: string; data: any }> = [];
    const deletes: string[] = [];
    let savedRecord: any | undefined;

    if (matchedInActive) {
      // Remove any redundant placeholder duplicate rows in the SAME active period for this exact mobile
      for (const dup of activePeriodMatches) {
        if (
          dup.id !== matchedInActive.id &&
          String(dup.id || '').startsWith('cust-onl-') &&
          isPlaceholderCustomerName(dup.name, normMobile)
        ) {
          deletes.push(String(dup.id));
        }
      }

      const existingSource: 'in_store' | 'online_store' | 'both' =
        matchedInActive.customerSource ||
        (String(matchedInActive.id || '').startsWith('cust-onl-') ||
        String(matchedInActive.notes || '').includes('فروشگاه آنلاین') ||
        String(matchedInActive.notes || '').includes('آنلاین') ||
        String(matchedInActive.name || '').startsWith('مشتری آنلاین') ||
        matchedInActive.hasOnlineAccount
          ? 'online_store'
          : 'in_store');

      let nextSource: 'in_store' | 'online_store' | 'both' = existingSource;
      if (incomingSource === 'online_store' && existingSource === 'in_store') {
        nextSource = 'both';
      } else if (incomingSource === 'in_store' && existingSource === 'online_store') {
        nextSource = 'both';
      }

      const curName = String(matchedInActive.name || '').trim();
      const curNameIsPlaceholder = isPlaceholderCustomerName(curName, normMobile);
      const nextName =
        params.forceNameUpdate && incomingNameIsReal
          ? incomingName
          : curNameIsPlaceholder && bestRealNameAcrossAll
            ? bestRealNameAcrossAll
            : curName || bestRealNameAcrossAll || `مشتری آنلاین ${normMobile}`;
      const nextGender =
        incomingGender !== undefined
          ? incomingGender
          : normalizeCustomerGender(matchedInActive.gender) || bestGenderAcrossAll;

      const nextAddresses = mergeErpCustomerAddresses(
        matchedInActive.addresses,
        params.savedAddresses,
        params.replaceAddresses
          ? undefined
          : String(matchedInActive.address || '').trim() || incomingAddr,
        Boolean(params.replaceAddresses)
      );
      const defaultAddrText =
        nextAddresses.find((a) => a.isDefault)?.address || nextAddresses[0]?.address || '';
      const nextAddress = params.replaceAddresses
        ? defaultAddrText || incomingAddr
        : String(matchedInActive.address || '').trim() || incomingAddr || defaultAddrText;
      const nextHasOnline = Boolean(matchedInActive.hasOnlineAccount || markOnlineAccount);
      const nextMobileVerified =
        params.mobileVerified !== undefined
          ? Boolean(params.mobileVerified)
          : Boolean(matchedInActive.mobileVerified);
      const nextVerifiedAt =
        matchedInActive.verifiedAt || params.verifiedAt || (nextMobileVerified ? nowIso : undefined);
      const nextBirthday =
        params.birthdayJalali !== undefined
          ? String(params.birthdayJalali || '').trim()
          : String(matchedInActive.birthdayJalali || '');
      const nextMarketingOptIn =
        params.marketingSmsOptIn !== undefined
          ? Boolean(params.marketingSmsOptIn)
          : Boolean(matchedInActive.marketingSmsOptIn);
      const nextDefaultBranchId =
        params.defaultBranchId !== undefined
          ? params.defaultBranchId || undefined
          : matchedInActive.defaultBranchId || safeBranch;

      const isOnlineOnly = nextSource === 'online_store';
      const nextCreditLimit = isOnlineOnly ? 0 : Number(matchedInActive.creditLimit || 0);
      const nextPaymentTerms = isOnlineOnly ? 'نقدی' : matchedInActive.paymentTerms || 'نقدی';
      const nextSettlementDays = isOnlineOnly
        ? 0
        : Number(matchedInActive.settlementPeriodDays ?? 0);

      const addressesChanged =
        JSON.stringify(Array.isArray(matchedInActive.addresses) ? matchedInActive.addresses : []) !==
        JSON.stringify(nextAddresses);

      const changed =
        matchedInActive.customerSource !== nextSource ||
        Boolean(matchedInActive.hasOnlineAccount) !== nextHasOnline ||
        Boolean(matchedInActive.mobileVerified) !== nextMobileVerified ||
        String(matchedInActive.gender || '') !== String(nextGender || '') ||
        String(matchedInActive.birthdayJalali || '') !== nextBirthday ||
        Boolean(matchedInActive.marketingSmsOptIn) !== nextMarketingOptIn ||
        String(matchedInActive.defaultBranchId || '') !== String(nextDefaultBranchId || '') ||
        Number(matchedInActive.creditLimit || 0) !== nextCreditLimit ||
        String(matchedInActive.paymentTerms || '') !== nextPaymentTerms ||
        Number(matchedInActive.settlementPeriodDays ?? 0) !== nextSettlementDays ||
        nextName !== curName ||
        nextAddress !== String(matchedInActive.address || '').trim() ||
        addressesChanged;

      const updatedData = {
        ...matchedInActive,
        name: nextName,
        ...(nextGender ? { gender: nextGender } : {}),
        address: nextAddress,
        addresses: nextAddresses,
        customerSource: nextSource,
        hasOnlineAccount: nextHasOnline,
        mobileVerified: nextMobileVerified,
        ...(nextVerifiedAt ? { verifiedAt: nextVerifiedAt } : {}),
        birthdayJalali: nextBirthday,
        marketingSmsOptIn: nextMarketingOptIn,
        ...(nextDefaultBranchId ? { defaultBranchId: nextDefaultBranchId } : {}),
        creditLimit: nextCreditLimit,
        paymentTerms: nextPaymentTerms,
        settlementPeriodDays: nextSettlementDays,
        updatedAt: nowIso,
      };

      if (changed) {
        upserts.push({
          id: String(matchedInActive.id),
          data: updatedData,
        });
      }
      savedRecord = changed ? updatedData : matchedInActive;

      // Propagate healed real name & gender to any sibling period records with the same mobile so no period displays "مشتری آنلاین + موبایل"
      for (const sib of matchingCustomers) {
        if (sib.id === matchedInActive.id || deletes.includes(String(sib.id))) continue;
        const sibName = String(sib.name || '').trim();
        const sibNeedsName =
          bestRealNameAcrossAll &&
          (isPlaceholderCustomerName(sibName, normMobile) || (params.forceNameUpdate && incomingNameIsReal));
        const sibNextName = sibNeedsName ? (params.forceNameUpdate && incomingNameIsReal ? incomingName : bestRealNameAcrossAll) : sibName;
        const sibNextGender = nextGender || normalizeCustomerGender(sib.gender);
        const sibNextBirthday = nextBirthday || String(sib.birthdayJalali || '');
        if (
          sibNextName !== sibName ||
          String(sib.gender || '') !== String(sibNextGender || '') ||
          String(sib.birthdayJalali || '') !== sibNextBirthday ||
          !sib.hasOnlineAccount
        ) {
          upserts.push({
            id: String(sib.id),
            data: {
              ...sib,
              name: sibNextName,
              ...(sibNextGender ? { gender: sibNextGender } : {}),
              birthdayJalali: sibNextBirthday,
              hasOnlineAccount: Boolean(sib.hasOnlineAccount || markOnlineAccount),
              mobileVerified: Boolean(sib.mobileVerified || nextMobileVerified),
              updatedAt: nowIso,
            },
          });
        }
      }
    } else {
      const numericCodes = customers
        .map((c) => parseInt(String(c?.code || '').replace(/\D/g, ''), 10))
        .filter((n) => Number.isFinite(n) && n > 0);
      const nextCode = matchedAny?.code || `C-${(numericCodes.length > 0 ? Math.max(...numericCodes) : 1000) + 1}`;
      const newId = `cust-onl-${crypto.randomUUID().slice(0, 8)}`;

      const resolvedNewName =
        bestRealNameAcrossAll || `مشتری آنلاین ${normMobile}`;
      const resolvedGender = bestGenderAcrossAll || '';

      const existingSource: 'in_store' | 'online_store' | 'both' =
        matchedAny?.customerSource === 'in_store' && incomingSource === 'online_store'
          ? 'both'
          : matchedAny?.customerSource === 'both'
            ? 'both'
            : incomingSource;

      const mergedAddresses = mergeErpCustomerAddresses(
        matchedAny?.addresses,
        params.savedAddresses,
        params.replaceAddresses
          ? undefined
          : incomingAddr || String(matchedAny?.address || '').trim(),
        Boolean(params.replaceAddresses)
      );
      const primaryAddrText =
        mergedAddresses.find((a) => a.isDefault)?.address ||
        mergedAddresses[0]?.address ||
        incomingAddr ||
        String(matchedAny?.address || '').trim();

      const isOnlineOnly = existingSource === 'online_store';
      const nextMobileVerified =
        params.mobileVerified !== undefined
          ? Boolean(params.mobileVerified)
          : Boolean(matchedAny?.mobileVerified);

      const newCustomer = {
        id: newId,
        periodId: activePeriodId,
        code: nextCode,
        name: resolvedNewName,
        ...(resolvedGender ? { gender: resolvedGender } : {}),
        type: matchedAny?.type || 'حقیقی',
        customerSource: existingSource,
        hasOnlineAccount: markOnlineAccount || Boolean(matchedAny?.hasOnlineAccount),
        mobileVerified: nextMobileVerified,
        ...(params.verifiedAt || matchedAny?.verifiedAt || nextMobileVerified
          ? { verifiedAt: params.verifiedAt || matchedAny?.verifiedAt || nowIso }
          : {}),
        birthdayJalali:
          params.birthdayJalali !== undefined
            ? String(params.birthdayJalali || '').trim()
            : String(matchedAny?.birthdayJalali || ''),
        marketingSmsOptIn:
          params.marketingSmsOptIn !== undefined
            ? Boolean(params.marketingSmsOptIn)
            : Boolean(matchedAny?.marketingSmsOptIn),
        defaultBranchId: params.defaultBranchId || matchedAny?.defaultBranchId || safeBranch,
        phone: normMobile,
        address: primaryAddrText,
        addresses: mergedAddresses,
        creditLimit: isOnlineOnly ? 0 : Number(matchedAny?.creditLimit || 0),
        paymentTerms: isOnlineOnly ? 'نقدی' : matchedAny?.paymentTerms || 'نقدی',
        settlementPeriodDays: isOnlineOnly ? 0 : Number(matchedAny?.settlementPeriodDays ?? 0),
        discountPercent: Number(matchedAny?.discountPercent || 0),
        isActive: true,
        status: 'active',
        notes: matchedAny?.notes || 'ثبت‌شده به‌صورت خودکار از فروشگاه آنلاین گاتان',
        createdAt: matchedAny?.createdAt || nowIso,
        updatedAt: nowIso,
      };

      upserts.push({ id: newId, data: newCustomer });
      savedRecord = newCustomer;
    }

    if (upserts.length > 0 || deletes.length > 0) {
      const syncRes = await syncCollectionsDeltaToPg(
        SYSTEM_ONLINE_ACTOR,
        {},
        loaded.versions,
        undefined,
        {
          customers: {
            upserts,
            deletes,
          },
        },
        safeBranch
      );
      invalidateCustomerReconcileCache(safeBranch);
      if (syncRes.ok) {
        broadcastBranchUpdate(safeBranch, {
          type: 'db_update',
          keys: ['customers'],
          versions: syncRes.versions,
          actorUsername: 'online_store',
        });
      }
    }

    return savedRecord;
  } catch (err) {
    console.error('[OnlineStore] upsertCanonicalErpCustomerRecord failed:', err);
    return undefined;
  }
}

export async function upsertCanonicalErpCustomer(
  branchId: string,
  params: {
    name: string;
    gender?: CustomerGender | '' | string;
    mobile: string;
    address?: string;
    savedAddresses?: Array<Record<string, any>>;
    replaceAddresses?: boolean;
    source?: 'online_store' | 'in_store';
    hasOnlineAccount?: boolean;
    mobileVerified?: boolean;
    verifiedAt?: string;
    birthdayJalali?: string;
    marketingSmsOptIn?: boolean;
    defaultBranchId?: string;
    preferredPeriodId?: string;
  }
): Promise<string | undefined> {
  const saved = await upsertCanonicalErpCustomerRecord(branchId, params);
  return saved?.id ? String(saved.id) : undefined;
}

const reconcileLastRunByBranch = new Map<string, number>();
const reconcileInFlightByBranch = new Map<string, Promise<void>>();
const RECONCILE_TTL_MS = 15_000;

/**
 * Ensures customers from online orders and CRM online-shop records
 * are present in ERP `customers` for the active/requested period and accurately tagged
 * with `customerSource: 'online_store'` (or `'both'` when also active in-store).
 */
export async function reconcileOnlineStoreCustomersInErp(
  branchId?: string,
  preferredPeriodId?: string
): Promise<void> {
  if (!isPostgresModeActive()) return;
  let safeBranch = String(branchId || DEFAULT_BRANCH_ID).trim() || DEFAULT_BRANCH_ID;
  try {
    safeBranch = (await resolveBranchRecord(safeBranch)).id;
  } catch {
    // fallback to provided id
  }
  const cacheKey = `${safeBranch}::${String(preferredPeriodId || '').trim()}`;
  const now = Date.now();
  const lastRun = reconcileLastRunByBranch.get(cacheKey) || 0;
  if (now - lastRun < RECONCILE_TTL_MS) return;

  const existingPromise = reconcileInFlightByBranch.get(cacheKey);
  if (existingPromise) {
    await existingPromise;
    return;
  }

  const runPromise = (async () => {
    try {
      reconcileLastRunByBranch.set(cacheKey, Date.now());

      const onlineMap = new Map<
        string,
        {
          name: string;
          gender: CustomerGender | '';
          birthdayJalali: string;
          address: string;
          savedAddresses: any[];
          hasOnlineAccount: boolean;
          acquiredOnline: boolean;
          latestActivityAt?: string;
        }
      >();

      const mergeOnlineEntry = (
        rawMobile: unknown,
        entry: {
          name?: string;
          gender?: unknown;
          birthdayJalali?: string;
          address?: string;
          savedAddresses?: any[];
          hasOnlineAccount?: boolean;
          acquiredOnline?: boolean;
          activityAt?: string;
        }
      ) => {
        const norm = normalizeIranianMobile(String(rawMobile || ''));
        if (!norm) return;
        const prev = onlineMap.get(norm) || {
          name: '',
          gender: '' as CustomerGender | '',
          birthdayJalali: '',
          address: '',
          savedAddresses: [],
          hasOnlineAccount: false,
          acquiredOnline: false,
          latestActivityAt: undefined,
        };
        const candidateName = String(entry.name || '').trim();
        const isGoodName = !isPlaceholderCustomerName(candidateName, norm);
        const prevIsGood = !isPlaceholderCustomerName(prev.name, norm);
        const nextName = prevIsGood
          ? prev.name
          : isGoodName
            ? candidateName
            : prev.name || candidateName;
        const nextGender = prev.gender || normalizeCustomerGender(entry.gender);
        const nextBirthday = prev.birthdayJalali || String(entry.birthdayJalali || '').trim();
        const nextAddress = prev.address || String(entry.address || '').trim();
        const nextSavedAddresses = mergeErpCustomerAddresses(
          prev.savedAddresses,
          entry.savedAddresses,
          entry.address
        );
        const nextLatest =
          entry.activityAt && (!prev.latestActivityAt || entry.activityAt > prev.latestActivityAt)
            ? entry.activityAt
            : prev.latestActivityAt;
        onlineMap.set(norm, {
          name: nextName,
          gender: nextGender,
          birthdayJalali: nextBirthday,
          address: nextAddress,
          savedAddresses: nextSavedAddresses,
          hasOnlineAccount: prev.hasOnlineAccount || Boolean(entry.hasOnlineAccount),
          acquiredOnline: prev.acquiredOnline || Boolean(entry.acquiredOnline),
          latestActivityAt: nextLatest,
        });
      };

      // Online orders & CRM extensions in this branch pool (plus fallback names across all orders for same mobile)
      try {
        const { pool: branchPool } = await getReadyPool(safeBranch);
        if (branchPool) {
          const ordRes = await branchPool.query(
            `SELECT customer_mobile, customer_name, delivery_address, created_at
             FROM online_orders
             WHERE branch_id = $1
             ORDER BY created_at DESC`,
            [safeBranch]
          );
          for (const r of ordRes.rows) {
            mergeOnlineEntry(r.customer_mobile, {
              name: String(r.customer_name || '').trim(),
              address: String(r.delivery_address || '').trim(),
              hasOnlineAccount: true,
              acquiredOnline: true,
              activityAt: r.created_at ? new Date(r.created_at).toISOString() : undefined,
            });
          }

          const crmRes = await branchPool.query(
            `SELECT mobile, acquisition_channel, saved_addresses_json, birthday_jalali, gender, updated_at
             FROM crm_customer_extensions
             WHERE branch_id = $1 AND acquisition_channel = 'online_shop'`,
            [safeBranch]
          );
          for (const r of crmRes.rows) {
            const addrs = Array.isArray(r.saved_addresses_json) ? r.saved_addresses_json : [];
            const primary = addrs.find((a: any) => a?.isDefault) || addrs[0];
            mergeOnlineEntry(r.mobile, {
              gender: r.gender,
              birthdayJalali: r.birthday_jalali ? String(r.birthday_jalali) : '',
              address: primary?.address ? String(primary.address) : '',
              savedAddresses: addrs,
              hasOnlineAccount: true,
              acquiredOnline: true,
              activityAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
            });
          }
        }
      } catch {
        // non-fatal
      }

      const loaded = await loadCollectionsFromPg(
        SYSTEM_ONLINE_ACTOR,
        ['periods', 'customers', 'customerProductionOrders'],
        safeBranch
      );
      const periods = Array.isArray(loaded.collections.periods) ? (loaded.collections.periods as any[]) : [];
      const customers = Array.isArray(loaded.collections.customers) ? (loaded.collections.customers as any[]) : [];
      const prodOrders = Array.isArray(loaded.collections.customerProductionOrders)
        ? (loaded.collections.customerProductionOrders as any[])
        : [];

      // Harvest real names from ERP customers (across all periods) and production orders so placeholder rows heal immediately
      for (const c of customers) {
        if (!c) continue;
        const norm = normalizeIranianMobile(c.phone || c.tel || '');
        if (!norm) continue;
        const recName = String(c.name || '').trim();
        const isOnlineRow =
          c.customerSource === 'online_store' ||
          c.customerSource === 'both' ||
          Boolean(c.hasOnlineAccount) ||
          String(c.id || '').startsWith('cust-onl-') ||
          isPlaceholderCustomerName(recName, norm);
        if (isOnlineRow || onlineMap.has(norm)) {
          const receiverFallback = Array.isArray(c.addresses)
            ? String(c.addresses.find((a: any) => a?.receiverName)?.receiverName || '').trim()
            : '';
          mergeOnlineEntry(norm, {
            name: !isPlaceholderCustomerName(recName, norm)
              ? recName
              : !isPlaceholderCustomerName(c.contactPerson, norm)
                ? String(c.contactPerson || '').trim()
                : receiverFallback,
            gender: c.gender,
            birthdayJalali: c.birthdayJalali ? String(c.birthdayJalali) : '',
            address: c.address ? String(c.address) : '',
            savedAddresses: Array.isArray(c.addresses) ? c.addresses : [],
            hasOnlineAccount: Boolean(c.hasOnlineAccount || isOnlineRow),
          });
        }
      }

      for (const po of prodOrders) {
        if (!po) continue;
        const norm = normalizeIranianMobile(po.customerPhone || '');
        if (!norm || !onlineMap.has(norm)) continue;
        const poName = String(po.customerName || '').trim();
        if (!isPlaceholderCustomerName(poName, norm)) {
          mergeOnlineEntry(norm, { name: poName });
        }
      }

      if (onlineMap.size === 0) return;

      const inStoreOrderCustomerIds = new Set<string>();
      for (const po of prodOrders) {
        if (!po || !po.customerId) continue;
        const notes = String(po.notes || '');
        if (!notes.includes('فروشگاه آنلاین') && !String(po.id || '').startsWith('onl-')) {
          inStoreOrderCustomerIds.add(String(po.customerId));
        }
      }

      const upserts: Array<{ id: string; data: any }> = [];
      const deletes: string[] = [];
      const customersByMobile = new Map<string, any[]>();
      for (const c of customers) {
        if (!c) continue;
        const norm = normalizeIranianMobile(c.phone || c.tel || '');
        if (!norm) continue;
        const arr = customersByMobile.get(norm) || [];
        arr.push(c);
        customersByMobile.set(norm, arr);
      }

      const numericCodes = customers
        .map((c) => parseInt(String(c?.code || '').replace(/\D/g, ''), 10))
        .filter((n) => Number.isFinite(n) && n > 0);
      let maxCodeNum = numericCodes.length > 0 ? Math.max(...numericCodes) : 1000;

      for (const [normMobile, info] of onlineMap.entries()) {
        const entryPeriodId = resolveTargetPeriodId(periods, preferredPeriodId, info.latestActivityAt);
        const matchedList = customersByMobile.get(normMobile) || [];
        const hasRecordInTargetPeriod = matchedList.some(
          (m) => String(m.periodId || '') === entryPeriodId
        );

        // Identify duplicate placeholder rows in the same period when a better record already exists in that period
        const byPeriod = new Map<string, any[]>();
        for (const m of matchedList) {
          const pid = String(m.periodId || '');
          const list = byPeriod.get(pid) || [];
          list.push(m);
          byPeriod.set(pid, list);
        }
        const duplicatePlaceholderIds = new Set<string>();
        for (const list of byPeriod.values()) {
          if (list.length <= 1) continue;
          const primary =
            list.find((c) => !isPlaceholderCustomerName(c.name, normMobile) && !String(c.id || '').startsWith('cust-onl-')) ||
            list.find((c) => !isPlaceholderCustomerName(c.name, normMobile)) ||
            list[0];
          for (const item of list) {
            if (
              item.id !== primary.id &&
              String(item.id || '').startsWith('cust-onl-') &&
              isPlaceholderCustomerName(item.name, normMobile)
            ) {
              duplicatePlaceholderIds.add(String(item.id));
              deletes.push(String(item.id));
            }
          }
        }

        for (const matched of matchedList) {
          if (duplicatePlaceholderIds.has(String(matched.id))) continue;
          const isOnlineOriginated =
            String(matched.id || '').startsWith('cust-onl-') ||
            String(matched.notes || '').includes('فروشگاه آنلاین') ||
            String(matched.notes || '').includes('آنلاین') ||
            String(matched.name || '').startsWith('مشتری آنلاین') ||
            Boolean(matched.hasOnlineAccount);

          const hasInStoreActivity =
            inStoreOrderCustomerIds.has(String(matched.id)) ||
            Boolean(matched.accountingCode) ||
            Number(matched.creditLimit || 0) > 0;

          let nextSource: 'in_store' | 'online_store' | 'both';
          if (matched.customerSource === 'online_store' || matched.customerSource === 'both') {
            nextSource = matched.customerSource;
          } else if (isOnlineOriginated || !hasInStoreActivity) {
            nextSource = 'online_store';
          } else {
            nextSource = 'both';
          }

          const curName = String(matched.name || '').trim();
          const curNameIsPlaceholder = isPlaceholderCustomerName(curName, normMobile);
          const nextName =
            curNameIsPlaceholder && !isPlaceholderCustomerName(info.name, normMobile)
              ? info.name
              : curName || (!isPlaceholderCustomerName(info.name, normMobile) ? info.name : `مشتری آنلاین ${normMobile}`);
          const nextGender = normalizeCustomerGender(matched.gender) || info.gender;
          const nextBirthday = String(matched.birthdayJalali || '').trim() || info.birthdayJalali;
          const nextAddresses = mergeErpCustomerAddresses(
            matched.addresses,
            info.savedAddresses,
            String(matched.address || '').trim() || info.address
          );
          const nextAddress =
            String(matched.address || '').trim() ||
            info.address ||
            nextAddresses.find((a) => a.isDefault)?.address ||
            nextAddresses[0]?.address ||
            '';
          const nextHasOnline = Boolean(matched.hasOnlineAccount || info.hasOnlineAccount);
          const isOnlineOnly = nextSource === 'online_store';
          const nextCreditLimit = isOnlineOnly ? 0 : Number(matched.creditLimit || 0);
          const nextPaymentTerms = isOnlineOnly ? 'نقدی' : matched.paymentTerms || 'نقدی';
          const nextSettlementDays = isOnlineOnly ? 0 : Number(matched.settlementPeriodDays ?? 0);

          const addressesChanged =
            JSON.stringify(Array.isArray(matched.addresses) ? matched.addresses : []) !==
            JSON.stringify(nextAddresses);

          const changed =
            matched.customerSource !== nextSource ||
            Boolean(matched.hasOnlineAccount) !== nextHasOnline ||
            Number(matched.creditLimit || 0) !== nextCreditLimit ||
            String(matched.paymentTerms || '') !== nextPaymentTerms ||
            Number(matched.settlementPeriodDays ?? 0) !== nextSettlementDays ||
            nextName !== curName ||
            String(matched.gender || '') !== String(nextGender || '') ||
            String(matched.birthdayJalali || '') !== nextBirthday ||
            nextAddress !== String(matched.address || '').trim() ||
            addressesChanged;

          if (changed) {
            upserts.push({
              id: String(matched.id),
              data: {
                ...matched,
                name: nextName,
                ...(nextGender ? { gender: nextGender } : {}),
                ...(nextBirthday ? { birthdayJalali: nextBirthday } : {}),
                address: nextAddress,
                addresses: nextAddresses,
                customerSource: nextSource,
                hasOnlineAccount: nextHasOnline,
                creditLimit: nextCreditLimit,
                paymentTerms: nextPaymentTerms,
                settlementPeriodDays: nextSettlementDays,
              },
            });
          }
        }

        // Guarantee a customer record exists in the active/requested fiscal period ONLY when customer has a real name or placed orders
        if (!hasRecordInTargetPeriod && (!isPlaceholderCustomerName(info.name, normMobile) || matchedList.length > 0)) {
          const carry =
            [...matchedList].reverse().find((c) => !isPlaceholderCustomerName(c.name, normMobile)) ||
            matchedList[matchedList.length - 1];
          maxCodeNum += 1;
          const newId = `cust-onl-${crypto.randomUUID().slice(0, 8)}`;
          const carryName = String(carry?.name || '').trim();
          const resolvedName = !isPlaceholderCustomerName(info.name, normMobile)
            ? info.name
            : !isPlaceholderCustomerName(carryName, normMobile)
              ? carryName
              : `مشتری آنلاین ${normMobile}`;
          const resolvedGender = info.gender || normalizeCustomerGender(carry?.gender);
          const resolvedBirthday = info.birthdayJalali || String(carry?.birthdayJalali || '').trim();
          const newAddresses = mergeErpCustomerAddresses(
            carry?.addresses,
            info.savedAddresses,
            info.address || String(carry?.address || '').trim()
          );
          const resolvedSource =
            carry?.customerSource === 'in_store' ? 'both' : carry?.customerSource || 'online_store';
          const isOnlineOnly = resolvedSource === 'online_store';
          upserts.push({
            id: newId,
            data: {
              id: newId,
              periodId: entryPeriodId,
              code: carry?.code || `C-${maxCodeNum}`,
              name: resolvedName,
              ...(resolvedGender ? { gender: resolvedGender } : {}),
              ...(resolvedBirthday ? { birthdayJalali: resolvedBirthday } : {}),
              type: carry?.type || 'حقیقی',
              customerSource: resolvedSource,
              hasOnlineAccount: info.hasOnlineAccount || Boolean(carry?.hasOnlineAccount),
              phone: normMobile,
              address:
                info.address ||
                newAddresses.find((a) => a.isDefault)?.address ||
                String(carry?.address || '').trim(),
              addresses: newAddresses,
              creditLimit: isOnlineOnly ? 0 : Number(carry?.creditLimit || 0),
              paymentTerms: isOnlineOnly ? 'نقدی' : carry?.paymentTerms || 'نقدی',
              settlementPeriodDays: isOnlineOnly ? 0 : Number(carry?.settlementPeriodDays ?? 0),
              discountPercent: Number(carry?.discountPercent || 0),
              isActive: true,
              status: 'active',
              notes: carry?.notes || 'ثبت‌شده به‌صورت خودکار از فروشگاه آنلاین گاتان',
              createdAt: new Date().toISOString(),
            },
          });
        }
      }

      if (upserts.length > 0 || deletes.length > 0) {
        const syncRes = await syncCollectionsDeltaToPg(
          SYSTEM_ONLINE_ACTOR,
          {},
          loaded.versions,
          undefined,
          {
            customers: {
              upserts,
              deletes,
            },
          },
          safeBranch
        );
        if (syncRes.ok) {
          broadcastBranchUpdate(safeBranch, {
            type: 'db_update',
            keys: ['customers'],
            versions: syncRes.versions,
            actorUsername: 'online_store',
          });
        }
      }
    } catch (err) {
      console.error('[OnlineStore] reconcileOnlineStoreCustomersInErp failed:', err);
    } finally {
      reconcileInFlightByBranch.delete(cacheKey);
    }
  })();

  reconcileInFlightByBranch.set(cacheKey, runPromise);
  await runPromise;
}

async function createLinkedTreasuryReceipt(
  branchId: string,
  order: OnlineOrderRecord,
  params: {
    paymentMethod: 'pos' | 'bank_transfer' | 'cash';
    posTerminalId?: string;
    posTrackingNo?: string;
    bankTransferRef?: string;
    registeredBy: string;
  }
): Promise<string | undefined> {
  if (!isPostgresModeActive()) return undefined;
  try {
    const systemActor = {
      id: 'system-online-store',
      username: params.registeredBy || 'online_store',
      fullName: params.registeredBy || 'فروشگاه آنلاین گاتان',
      name: params.registeredBy || 'فروشگاه آنلاین گاتان',
      role: 'مدیر ارشد',
      permissions: ['*'],
      allowedBranches: ['*'],
      is2FA: false,
      isActive: true,
    };
    const loaded = await loadCollectionsFromPg(systemActor, ['periods', 'posTerminals', 'treasuryReceipts'], branchId);
    const periods = Array.isArray(loaded.collections.periods) ? (loaded.collections.periods as any[]) : [];
    const posTerminals = Array.isArray(loaded.collections.posTerminals) ? (loaded.collections.posTerminals as any[]) : [];
    const activePeriodId = resolveTargetPeriodId(periods, undefined, order.createdAt || undefined);

    const matchedTerminal = params.posTerminalId
      ? posTerminals.find((t) => t && t.id === params.posTerminalId)
      : undefined;

    const now = new Date();
    const tehranParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Tehran',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);

    const jalaliDate = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(now)
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));

    const receiptId = `trec-onl-${crypto.randomUUID().slice(0, 8)}`;
    let receiptNo = `ONL-${order.publicOrderCode.replace(/^GTN-/, '')}`;
    try {
      const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
      const alloc = await allocateFormattedDocumentNumber(branchId, activePeriodId, 'treasury_receipt');
      if (alloc?.docNo) receiptNo = alloc.docNo;
    } catch {
      // Fallback to ONL- prefixed code
    }

    const unifiedOnlineFields = buildUnifiedReceiptFieldsFromLines(
      [
        {
          id: `${receiptId}-ln-1`,
          method: params.paymentMethod,
          amount: order.totalRial,
          posTerminalId: matchedTerminal?.id || params.posTerminalId || undefined,
          posTrackingNo: params.posTrackingNo || undefined,
          bankAccountId: matchedTerminal?.bankAccountId || undefined,
          bankTransferRef: params.bankTransferRef || undefined,
        },
      ],
      { posTerminals }
    );

    const receiptRecord = {
      id: receiptId,
      periodId: activePeriodId,
      receiptNo,
      date: jalaliDate,
      time: tehranParts,
      counterpartyType: 'customer',
      counterpartyId: order.customerId || undefined,
      counterpartyName: order.customerName,
      ...unifiedOnlineFields,
      linkedInvoiceNo: order.publicOrderCode,
      category: 'فروش آنلاین',
      description: `دریافت وجه سفارش آنلاین ${order.publicOrderCode} (${PAYMENT_METHOD_LABELS[order.paymentMethod]})`,
      registeredBy: params.registeredBy,
      status: 'confirmed',
      createdAt: now.toISOString(),
    };

    await syncCollectionsDeltaToPg(
      systemActor,
      {},
      loaded.versions,
      undefined,
      {
        treasuryReceipts: {
          upserts: [{ id: receiptId, data: receiptRecord }],
          deletes: [],
        },
      },
      branchId
    );

    return receiptId;
  } catch {
    return undefined;
  }
}

function formatIranJalaliDateAndTimeFromIso(iso?: string): { jalaliDate: string; saleTime: string } {
  const dt = iso ? new Date(iso) : new Date();
  const safeDt = Number.isNaN(dt.getTime()) ? new Date() : dt;
  const jalaliDate = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
    timeZone: 'Asia/Tehran',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(safeDt)
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  const saleTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tehran',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(safeDt);
  return { jalaliDate, saleTime };
}

/**
 * Syncs a paid (or cancelled) Online Store order directly into the unified `pos_invoices` ledger
 * (`sourceSystem: 'online_store'`, `sourceLabel: 'فروشگاه آنلاین'`) and rebuilds unified sales projections.
 */
export async function syncOnlineOrderToUnifiedPosInvoice(
  branchId: string,
  order: OnlineOrderRecord,
  options?: {
    periodId?: string;
    treasuryReceiptId?: string | null;
    treasuryReceiptNo?: string | null;
    forceVoid?: boolean;
    skipProjectionRebuild?: boolean;
    actor?: { id?: string; username?: string; fullName?: string; role?: string; permissions?: string[] };
  }
): Promise<boolean> {
  try {
    const isVoid = Boolean(options?.forceVoid) || order.orderStatus === 'cancelled';
    if (!isVoid && order.paymentStatus !== 'paid') return false;

    let targetPeriodId = options?.periodId || '';
    let linkedReceiptId = options?.treasuryReceiptId || null;
    let linkedReceiptNo = options?.treasuryReceiptNo || null;

    const systemActor = {
      id: options?.actor?.id || 'system-online-store',
      username: options?.actor?.username || 'online_store',
      fullName: options?.actor?.fullName || 'فروشگاه آنلاین',
      role: 'مدیر ارشد',
      permissions: ['*'],
      allowedBranches: ['*'],
      is2FA: false,
      isActive: true,
    };

    if (!targetPeriodId || (!linkedReceiptId && !isVoid)) {
      try {
        const loaded = await loadCollectionsFromPg(systemActor, ['periods', 'treasuryReceipts'], branchId);
        const periods = Array.isArray(loaded.collections.periods) ? (loaded.collections.periods as any[]) : [];
        if (!targetPeriodId) {
          targetPeriodId = resolveTargetPeriodId(periods, undefined, order.createdAt || undefined);
        }
        if (!linkedReceiptId) {
          const receipts = Array.isArray(loaded.collections.treasuryReceipts)
            ? (loaded.collections.treasuryReceipts as Array<{ id: string; receiptNo?: string; linkedInvoiceNo?: string }>)
            : [];
          const found = receipts.find(
            (r) => r && (r.linkedInvoiceNo === order.publicOrderCode || r.receiptNo === `ONL-${order.publicOrderCode.replace(/^GTN-/, '')}`)
          );
          if (found) {
            linkedReceiptId = found.id;
            linkedReceiptNo = found.receiptNo || null;
          }
        }
      } catch {
        // Fallback below
      }
    }
    if (!targetPeriodId) return false;
    if (!linkedReceiptNo && linkedReceiptId) {
      linkedReceiptNo = `ONL-${order.publicOrderCode.replace(/^GTN-/, '')}`;
    }

    const { jalaliDate, saleTime } = formatIranJalaliDateAndTimeFromIso(order.createdAt);
    const items = Array.isArray(order.items) ? order.items : [];
    const lines: PosInvoiceLine[] = items.map((it, idx) => {
      const qty = Math.max(0, Number(it.quantity || 0));
      const baseQty = Math.max(0, Number(it.baseEquivalentTotal ?? it.quantity ?? 0));
      const unitPrice = Math.round(Number(it.unitPriceRial || 0));
      const packagingCost = Math.round(Number(it.packagingTotalRial || 0));
      const lineGross = Math.round(Number(it.lineTotalRial || qty * unitPrice));
      const lineDiscount = 0;
      const lineNet = Math.max(0, lineGross - lineDiscount);
      const saleMode: PosInvoiceLine['saleMode'] =
        it.saleTypeMode === 'weight' ? 'weight' : 'unit';
      return {
        lineId: it.id || `onl-ln-${idx + 1}`,
        productId: it.productId,
        productCode: it.productCode || it.productId,
        productName: it.productName,
        saleMode,
        unit: it.saleUnitLabel || it.unit || 'عدد',
        qty,
        baseStockQty: baseQty || qty,
        unitPrice,
        packagingCost,
        lineGross,
        lineDiscount,
        allocatedInvoiceDiscount: 0,
        totalLineDiscount: lineDiscount,
        vatStatus: 'exempt',
        vatRatePercent: 0,
        taxableBase: 0,
        exemptBase: lineNet,
        vatAmount: 0,
        lineNet,
        unitCogsRial: 0,
        lineCogsRial: 0,
      };
    });

    const invoiceNo = `ONL-${order.publicOrderCode.replace(/^GTN-/, '')}`;
    const grossTotal = Math.round(Number(order.subtotalRial || lines.reduce((s, l) => s + l.lineGross, 0)));
    const discountTotal = Math.round(Number(order.discountRial || 0));
    const vatTotal = 0;
    const netTotal = Math.round(Number(order.totalRial || Math.max(0, grossTotal - discountTotal)));

    await upsertExternalPosInvoice(
      branchId,
      targetPeriodId,
      {
        sourceSystem: 'online_store',
        sourceLabel: 'فروشگاه آنلاین',
        externalSourceId: order.id,
        externalSourceCode: order.publicOrderCode,
        invoiceNo,
        status: isVoid ? 'voided' : 'finalized',
        isReturnDoc: false,
        saleDate: jalaliDate,
        saleTime,
        customerId: order.customerId || null,
        customerCode: null,
        customerName: order.customerName || 'مشتری فروشگاه آنلاین',
        customerPhone: order.customerMobile || null,
        cashierName: 'فروشگاه آنلاین',
        lines,
        payments: [],
        grossTotal,
        discountTotal,
        taxableTotal: vatTotal > 0 ? Math.max(0, netTotal - vatTotal) : 0,
        exemptTotal: vatTotal > 0 ? 0 : netTotal,
        vatTotal,
        netTotal,
        paidTotal: isVoid ? 0 : netTotal,
        creditBalanceRial: 0,
        notes: `سفارش فروشگاه آنلاین ${order.publicOrderCode} (${PAYMENT_METHOD_LABELS[order.paymentMethod] || order.paymentMethod})`,
        linkedTreasuryReceiptId: linkedReceiptId,
        linkedTreasuryReceiptNo: linkedReceiptNo,
        useDocSequence: true,
      },
      systemActor
    );

    if (!options?.skipProjectionRebuild) {
      await rebuildSalesProjectionsFromPosInvoices(branchId, targetPeriodId, systemActor).catch(() => undefined);
    }
    return true;
  } catch (err: any) {
    console.warn('[OnlineStore][unified_invoice] Non-fatal sync warning:', err?.message || err);
    return false;
  }
}

/**
 * Backfills all existing paid online store orders for a branch into unified `pos_invoices`.
 */
export async function syncAllPaidOnlineOrdersToPosInvoices(
  branchId: string,
  periodId: string,
  actor?: { id?: string; username?: string; fullName?: string; role?: string; permissions?: string[] }
): Promise<{ syncedCount: number }> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  let orderIds: string[] = [];
  if (!pool) {
    const store = getLocalStore(safeBranch);
    orderIds = Array.from(store.orders.values())
      .filter((o) => o.paymentStatus === 'paid' && o.orderStatus !== 'cancelled')
      .map((o) => o.id);
  } else {
    const res = await pool.query(
      `SELECT id FROM online_orders WHERE branch_id = $1 AND payment_status = 'paid' AND order_status <> 'cancelled'`,
      [safeBranch]
    );
    orderIds = res.rows.map((r: any) => String(r.id));
  }

  let syncedCount = 0;
  for (const oid of orderIds) {
    const detail = await getOnlineOrderDetail(safeBranch, oid);
    if (!detail) continue;
    const ok = await syncOnlineOrderToUnifiedPosInvoice(safeBranch, detail, {
      periodId,
      skipProjectionRebuild: true,
      actor,
    });
    if (ok) syncedCount++;
  }
  return { syncedCount };
}

// ---------------------------------------------------------------------------
// 6. Create Online Order (Server-side Pricing + Atomic Stock Reservation)
// ---------------------------------------------------------------------------

export interface CreateOnlineOrderInput {
  branchIdOrSlug?: string;
  idempotencyKey?: string;
  customerAccountId?: string;
  customerName: string;
  customerMobile: string;
  customerBirthdayJalali?: string;
  fulfillmentType: FulfillmentType;
  paymentMethod: OnlinePaymentMethod;
  deliveryZoneId?: string;
  deliveryAddress?: string;
  deliveryNotes?: string;
  customerLat?: number | null;
  customerLng?: number | null;
  requestedSlot?: string;
  promoCode?: string;
  useWalletCredit?: boolean;
  walletCreditRial?: number;
  marketingSmsOptIn?: boolean;
  items: Array<{
    productId: string;
    quantity: number;
    saleTypeId?: string;
    packagingOptionId?: string;
    selectedOptionIds?: Array<{ groupId: string; choiceId: string }>;
    itemNote?: string;
  }>;
  fallbackErpData?: {
    periods?: ErpPeriodLike[];
    productCategories?: ErpCategoryLike[];
    products?: ErpProductLike[];
    digitalMenu?: DigitalMenuConfig | null;
  };
  publicOriginUrl?: string;
}

export interface CreateOnlineOrderResult {
  order: OnlineOrderRecord;
  trackingToken: string;
  trackingUrl: string;
  paymentRedirectUrl?: string;
  paymentError?: string;
  replayedIdempotency?: boolean;
}

export async function createOnlineOrder(
  input: CreateOnlineOrderInput
): Promise<CreateOnlineOrderResult> {
  const catalog = await buildPublicShopCatalog(input.branchIdOrSlug, input.fallbackErpData);
  const safeBranch = catalog.branchId;
  const settings = catalog.settings;

  if (!settings.enabled || !settings.acceptingOrders) {
    throw new Error('سفارش‌گیری آنلاین این شعبه در حال حاضر غیرفعال است.');
  }
  if (!catalog.isWithinHours) {
    throw new Error(settings.closedMessageFa || 'در حال حاضر خارج از ساعات سفارش‌گیری آنلاین هستیم.');
  }

  const customerName = String(input.customerName || '').trim().slice(0, 120);
  const customerMobile = normalizeIranianMobile(input.customerMobile);
  if (customerName.length < 2) {
    throw new Error('لطفاً نام و نام خانوادگی خود را به‌درستی وارد کنید.');
  }
  if (!isValidIranianMobile(customerMobile)) {
    throw new Error('شماره موبایل معتبر نیست (مثال: 09123456789).');
  }

  const fulfillmentType: FulfillmentType = input.fulfillmentType === 'pickup' ? 'pickup' : 'delivery';
  if (fulfillmentType === 'delivery' && !settings.allowDelivery) {
    throw new Error('ارسال با پیک برای این شعبه فعال نیست.');
  }
  if (fulfillmentType === 'pickup' && !settings.allowPickup) {
    throw new Error('تحویل حضوری برای این شعبه فعال نیست.');
  }

  const deliveryAddress = String(input.deliveryAddress || '').trim().slice(0, 400);
  if (fulfillmentType === 'delivery' && deliveryAddress.length < 8) {
    throw new Error('لطفاً آدرس کامل تحویل را وارد کنید.');
  }

  // Validate payment method availability
  const allowedMethod = catalog.availablePaymentMethods.find(
    (m) => m.method === input.paymentMethod && m.enabled
  );
  if (!allowedMethod) {
    throw new Error('روش پرداخت انتخاب‌شده برای این شعبه فعال یا پیکربندی نشده است.');
  }
  if (input.paymentMethod === 'cash_pickup' && fulfillmentType !== 'pickup') {
    throw new Error('پرداخت حضوری در شعبه فقط برای تحویل حضوری مجاز است.');
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('سبد خرید خالی است.');
  }
  if (input.items.length > 50) {
    throw new Error('تعداد ردیف‌های سفارش بیش از حد مجاز است.');
  }

  // Server-side authoritative pricing & validation against live catalog
  const productMap = new Map(catalog.products.map((p) => [p.id, p]));
  const builtItems: Array<Omit<OnlineOrderItemRecord, 'id' | 'orderId'>> = [];
  let subtotalRial = 0;
  let itemsPackagingFeeRial = 0;
  let hasCustomCake = false;

  for (const rawItem of input.items) {
    const prod = productMap.get(String(rawItem.productId || ''));
    if (!prod) {
      throw new Error('یکی از محصولات سبد خرید در کاتالوگ فعال این شعبه یافت نشد.');
    }
    if (!prod.isAvailable) {
      throw new Error(`محصول «${prod.nameFa}» در حال حاضر ناموجود است.`);
    }
    const qty = Math.round(Number(rawItem.quantity || 0));
    if (!Number.isFinite(qty) || qty < 1 || qty > prod.maxPerOrder) {
      throw new Error(`تعداد مجاز برای «${prod.nameFa}» بین ۱ تا ${prod.maxPerOrder} است.`);
    }

    let optionsDeltaRial = 0;
    const selectedOptions: Array<{ groupTitle: string; choiceLabel: string; priceDeltaRial: number }> = [];
    const chosenByGroup = new Map<string, string>();
    for (const sel of rawItem.selectedOptionIds || []) {
      if (sel?.groupId && sel?.choiceId) {
        chosenByGroup.set(sel.groupId, sel.choiceId);
      }
    }

    for (const grp of prod.options) {
      const choiceId = chosenByGroup.get(grp.id);
      if (!choiceId) {
        if (grp.required) {
          throw new Error(`لطفاً گزینه «${grp.title}» را برای «${prod.nameFa}» انتخاب کنید.`);
        }
        continue;
      }
      const choice = grp.choices.find((c) => c.id === choiceId);
      if (choice) {
        optionsDeltaRial += toSafeIntegerRial(choice.priceDeltaRial);
        selectedOptions.push({
          groupTitle: grp.title,
          choiceLabel: choice.label,
          priceDeltaRial: toSafeIntegerRial(choice.priceDeltaRial),
        });
      }
    }

    // Validate sale type & allowed packaging strictly against authoritative server catalog
    const activeSaleTypes = getActiveSaleTypes(prod.saleTypes);
    let chosenSaleType = null as (typeof activeSaleTypes)[number] | null;
    let chosenPackaging = null as (typeof activeSaleTypes)[number]['packagingOptions'][number] | null;

    if (activeSaleTypes.length > 0) {
      const reqSaleTypeId = String(rawItem.saleTypeId || '').trim();
      if (reqSaleTypeId) {
        chosenSaleType = activeSaleTypes.find((st) => st.id === reqSaleTypeId) || null;
        if (!chosenSaleType) {
          throw new Error(`نوع فروش انتخاب‌شده برای «${prod.nameFa}» معتبر یا فعال نیست.`);
        }
      } else if (activeSaleTypes.length === 1) {
        chosenSaleType = activeSaleTypes[0];
      } else {
        throw new Error(`لطفاً نوع فروش مورد نظر را برای «${prod.nameFa}» انتخاب کنید.`);
      }

      const activePkgs = chosenSaleType.packagingOptions;
      if (activePkgs.length === 1) {
        const reqPkgId = String(rawItem.packagingOptionId || '').trim();
        if (reqPkgId && reqPkgId !== activePkgs[0].id) {
          throw new Error(`بسته‌بندی انتخاب‌شده برای «${prod.nameFa} (${chosenSaleType.title})» معتبر نیست.`);
        }
        chosenPackaging = activePkgs[0];
      } else if (activePkgs.length > 1) {
        const reqPkgId = String(rawItem.packagingOptionId || '').trim();
        if (!reqPkgId) {
          throw new Error(`لطفاً نوع بسته‌بندی را برای «${prod.nameFa} (${chosenSaleType.title})» انتخاب کنید.`);
        }
        chosenPackaging = activePkgs.find((p) => p.id === reqPkgId) || null;
        if (!chosenPackaging) {
          throw new Error(`بسته‌بندی انتخاب‌شده برای «${prod.nameFa} (${chosenSaleType.title})» معتبر یا فعال نیست.`);
        }
      }
    }

    const pricing = calculateSaleTypeLinePricing({
      baseUnitPriceRial: prod.priceRial,
      saleType: chosenSaleType,
      packagingOption: chosenPackaging,
      optionsDeltaRial,
      quantity: qty,
      legacyPackagingFeeRial: prod.packagingFeeRial || 0,
    });

    subtotalRial += pricing.lineBaseTotalRial;
    itemsPackagingFeeRial += pricing.packagingTotalRial;
    if (prod.isCustomOrder) hasCustomCake = true;

    builtItems.push({
      productId: prod.id,
      productCode: prod.code,
      productName: prod.nameFa,
      unit: prod.unit,
      quantity: qty,
      baseUnitPriceRial: pricing.baseUnitPriceRial,
      unitPriceRial: pricing.saleTypeBasePriceRial,
      optionsDeltaRial: pricing.optionsDeltaRial,
      lineBaseTotalRial: pricing.lineBaseTotalRial,
      packagingFeeRial: pricing.packagingFeeRial,
      packagingTotalRial: pricing.packagingTotalRial,
      lineTotalRial: pricing.lineTotalRial,
      saleTypeId: chosenSaleType?.id,
      saleTypeTitle: chosenSaleType?.title,
      saleTypeMode: chosenSaleType?.mode,
      saleUnitLabel: chosenSaleType?.saleUnit,
      saleUnitQty: chosenSaleType?.saleQuantity,
      baseEquivalentPerUnit: pricing.baseEquivalentPerUnit,
      baseEquivalentTotal: pricing.baseEquivalentTotal,
      packagingOptionId: chosenPackaging?.id,
      packagingTitle: chosenPackaging?.title,
      selectedOptions,
      itemNote: String(rawItem.itemNote || '').trim().slice(0, 200),
    });
  }

  if (settings.minOrderRial > 0 && subtotalRial < settings.minOrderRial) {
    throw new Error(
      `حداقل مبلغ سفارش ${formatMoneyFa(settings.minOrderRial, settings.currencyMode)} است.`
    );
  }

  // Automatic authoritative delivery fee & distance calculation strictly from server settings
  let deliveryZoneId: string | undefined;
  let deliveryZoneName = '';
  let deliveryFeeRial = 0;
  let deliveryDistanceKm: number | null = null;
  let deliveryEstimatedMinutes: number | null = null;
  const hasCustomerCoords = isValidGeoCoord(input.customerLat, input.customerLng);
  const customerLat = hasCustomerCoords ? Number(input.customerLat) : null;
  const customerLng = hasCustomerCoords ? Number(input.customerLng) : null;

  if (fulfillmentType === 'delivery') {
    if (hasCustomerCoords && customerLat !== null && customerLng !== null) {
      const quote = calculateAutoDeliveryQuote({
        settings,
        customerLat,
        customerLng,
        subtotalRial,
      });
      if (!quote.deliverable) {
        throw new Error(quote.reason || 'موقعیت انتخاب‌شده خارج از شعاع پوشش ارسال این شعبه است.');
      }
      deliveryZoneId = `auto-${quote.pricingMode}`;
      deliveryZoneName = quote.tierLabel;
      deliveryFeeRial = toSafeIntegerRial(quote.feeRial);
      deliveryDistanceKm = quote.roadDistanceKm;
      deliveryEstimatedMinutes = quote.estimatedMinutes;
    } else {
      throw new Error('لطفاً موقعیت مکانی (لوکیشن) خود را روی نقشه مشخص کنید تا هزینه ارسال به‌صورت خودکار محاسبه شود.');
    }
  }

  const packagingFeeRial = toSafeIntegerRial(settings.packagingFeeRial) + itemsPackagingFeeRial;

  // Authoritative server-side promo code validation (never trust client-computed discounts)
  let appliedPromoId = '';
  let appliedPromoCode = '';
  let discountRial = 0;
  if (input.promoCode && String(input.promoCode).trim()) {
    if (settings.allowPromoCodes === false) {
      throw new Error('استفاده از کد تخفیف در حال حاضر برای این شعبه غیرفعال است.');
    }
    const promoCheck = await validatePromoCodeForBranch(
      safeBranch,
      String(input.promoCode),
      subtotalRial,
      customerMobile
    );
    if (!promoCheck.valid || !promoCheck.promo) {
      throw new Error(promoCheck.messageFa || 'کد تخفیف واردشده معتبر نیست.');
    }
    appliedPromoId = promoCheck.promo.id;
    appliedPromoCode = promoCheck.code;
    discountRial = toSafeIntegerRial(promoCheck.discountRial);
  }

  const grossTotalRial = Math.max(0, subtotalRial + deliveryFeeRial + packagingFeeRial - discountRial);
  const wantsWalletCredit =
    Boolean(input.useWalletCredit) || (Number(input.walletCreditRial || 0) > 0);
  const requestedWalletRial = wantsWalletCredit
    ? input.walletCreditRial && Number(input.walletCreditRial) > 0
      ? Math.min(toSafeIntegerRial(input.walletCreditRial), grossTotalRial)
      : grossTotalRial
    : 0;

  let walletCreditUsedRial = 0;
  let totalRial = grossTotalRial;

  const isGatewayMethod = input.paymentMethod === 'zarinpal' || input.paymentMethod === 'idpay';
  let initialOrderStatus: OnlineOrderStatus = isGatewayMethod ? 'pending_payment' : 'new';
  let initialPaymentStatus: OnlinePaymentStatus = isGatewayMethod
    ? 'pending_gateway'
    : input.paymentMethod === 'pos_on_delivery'
    ? 'pending_pos_on_delivery'
    : 'unpaid';

  const orderId = `onl-${crypto.randomUUID()}`;
  let publicOrderCode = generatePublicOrderCode();
  try {
    const { allocateFormattedDocumentNumber } = await import('./erpSuiteRepo.ts');
    let activePeriodId = 'default';
    try {
      const pLoad = await loadCollectionsFromPg(
        { id: 'system-online', username: 'online-store', fullName: 'فروشگاه آنلاین', role: 'مدیر ارشد', permissions: ['*'], allowedBranches: ['*'], is2FA: false, isActive: true },
        ['periods'],
        safeBranch
      );
      const periods = Array.isArray(pLoad.collections.periods) ? (pLoad.collections.periods as any[]) : [];
      const activeP = periods.find((p) => p?.isActive) || periods[0];
      if (activeP?.id) activePeriodId = String(activeP.id);
    } catch {
      // keep default periodId
    }
    const alloc = await allocateFormattedDocumentNumber(safeBranch, activePeriodId, 'online_order');
    if (alloc?.docNo) publicOrderCode = alloc.docNo;
  } catch {
    // Fallback to random publicOrderCode
  }
  const trackingToken = generateTrackingToken();
  const trackingTokenHash = hashTrackingToken(trackingToken);
  const idempotencyKey =
    typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim().length >= 8
      ? input.idempotencyKey.trim().slice(0, 120)
      : undefined;

  let reservationExpiresAt = isGatewayMethod
    ? new Date(Date.now() + settings.reservationTimeoutMinutes * 60_000).toISOString()
    : undefined;

  const customerId = await upsertCanonicalErpCustomer(safeBranch, {
    name: customerName,
    mobile: customerMobile,
    address: deliveryAddress,
    source: 'online_store',
    hasOnlineAccount: true,
  });

  const { pool } = await getReadyPool(safeBranch);
  const nowIso = new Date().toISOString();

  let createdOrder: OnlineOrderRecord;

  if (!pool) {
    // Non-production dev preview path
    const store = getLocalStore(safeBranch);
    if (idempotencyKey) {
      for (const existing of store.orders.values()) {
        if (existing.idempotencyKey === idempotencyKey) {
          const baseOrigin = (input.publicOriginUrl || '').replace(/\/+$/, '');
          return {
            order: existing,
            trackingToken: '',
            trackingUrl: `${baseOrigin}/shop/track?code=${encodeURIComponent(existing.publicOrderCode)}`,
            replayedIdempotency: true,
          };
        }
      }
    }

    // Reserve tracked inventory atomically using aggregated base-unit equivalent quantities
    const localBaseQtyByProduct = new Map<string, { name: string; unit: string; baseQty: number }>();
    for (const bi of builtItems) {
      const prev = localBaseQtyByProduct.get(bi.productId);
      const itemBaseQty = roundBaseQty(Number(bi.baseEquivalentTotal ?? bi.quantity), 3);
      localBaseQtyByProduct.set(bi.productId, {
        name: bi.productName,
        unit: bi.unit,
        baseQty: roundBaseQty((prev?.baseQty || 0) + itemBaseQty, 3),
      });
    }
    for (const [productId, reqInfo] of localBaseQtyByProduct.entries()) {
      const inv = store.inventory.get(productId);
      if (inv && inv.trackInventory) {
        if (inv.availableQty + 1e-6 < reqInfo.baseQty) {
          throw new Error(
            `موجودی آنلاین «${reqInfo.name}» کافی نیست (مورد نیاز: ${formatBaseQtyFa(reqInfo.baseQty, reqInfo.unit)} | باقی‌مانده: ${formatBaseQtyFa(inv.availableQty, reqInfo.unit)}).`
          );
        }
      }
    }
    for (const [productId, reqInfo] of localBaseQtyByProduct.entries()) {
      const inv = store.inventory.get(productId);
      if (inv && inv.trackInventory) {
        inv.availableQty = roundBaseQty(Math.max(0, inv.availableQty - reqInfo.baseQty), 3);
        inv.reservedQty = roundBaseQty(inv.reservedQty + reqInfo.baseQty, 3);
      }
    }

    if (requestedWalletRial > 0) {
      const walletResv = await reserveWalletCreditForOrder({
        branchId: safeBranch,
        orderId,
        orderCode: publicOrderCode,
        customerMobile,
        requestedAmountRial: requestedWalletRial,
        maxPayableRial: grossTotalRial,
        channel: 'online',
        actorName: customerName,
        expiresAt: reservationExpiresAt,
      });
      if (!walletResv.ok) {
        // Restore reserved inventory before throwing
        for (const [productId, reqInfo] of localBaseQtyByProduct.entries()) {
          const inv = store.inventory.get(productId);
          if (inv && inv.trackInventory) {
            inv.availableQty = roundBaseQty(inv.availableQty + reqInfo.baseQty, 3);
            inv.reservedQty = roundBaseQty(Math.max(0, inv.reservedQty - reqInfo.baseQty), 3);
          }
        }
        throw new Error(walletResv.error || 'امکان رزرو اعتبار کیف پول وجود نداشت.');
      }
      walletCreditUsedRial = walletResv.reservedRial;
      totalRial = Math.max(0, grossTotalRial - walletCreditUsedRial);
      if (totalRial === 0 && walletCreditUsedRial > 0) {
        initialOrderStatus = 'new';
        initialPaymentStatus = 'paid';
        reservationExpiresAt = undefined;
        await commitWalletReservationForOrder({
          branchId: safeBranch,
          orderId,
          actorName: customerName,
          note: `تسویه کامل سفارش ${publicOrderCode} از اعتبار کیف پول`,
        });
      }
    }

    const orderItems: OnlineOrderItemRecord[] = builtItems.map((bi, idx) => ({
      id: `onli-${orderId}-${idx + 1}`,
      orderId,
      ...bi,
    }));

    createdOrder = {
      id: orderId,
      branchId: safeBranch,
      publicOrderCode,
      orderType: hasCustomCake ? 'custom_cake' : 'retail',
      orderStatus: initialOrderStatus,
      paymentMethod: input.paymentMethod,
      paymentStatus: initialPaymentStatus,
      fulfillmentType,
      deliveryStatus: fulfillmentType === 'delivery' ? 'pending_assign' : 'not_applicable',
      customerId,
      customerName,
      customerMobile,
      deliveryZoneId,
      deliveryZoneName,
      deliveryAddress: fulfillmentType === 'delivery' ? deliveryAddress : '',
      deliveryNotes: String(input.deliveryNotes || '').trim().slice(0, 300),
      customerAccountId: input.customerAccountId || undefined,
      customerLat,
      customerLng,
      deliveryDistanceKm,
      deliveryEstimatedMinutes,
      requestedSlot: String(input.requestedSlot || '').trim().slice(0, 80),
      subtotalRial,
      deliveryFeeRial,
      packagingFeeRial,
      discountRial,
      promoCode: appliedPromoCode || undefined,
      grossTotalRial,
      walletCreditUsedRial,
      totalRial,
      stockReserved: true,
      reservationExpiresAt,
      createdAt: nowIso,
      updatedAt: nowIso,
      items: orderItems,
      events: [
        {
          id: `oevt-${crypto.randomUUID()}`,
          orderId,
          eventType: 'order_created',
          toStatus: initialOrderStatus,
          actorType: 'customer',
          actorName: customerName,
          note: `ثبت سفارش آنلاین (${PAYMENT_METHOD_LABELS[input.paymentMethod]})`,
          createdAt: nowIso,
        },
      ],
      delivery:
        fulfillmentType === 'delivery'
          ? {
              orderId,
              branchId: safeBranch,
              courierName: '',
              courierPhone: '',
              zoneId: deliveryZoneId,
              zoneName: deliveryZoneName,
              feeRial: deliveryFeeRial,
              distanceKm: deliveryDistanceKm,
              customerLat,
              customerLng,
              courierWageRial: 0,
              courierTipRial: 0,
              codExpectedRial: input.paymentMethod === 'pos_on_delivery' ? totalRial : 0,
              codCollectedRial: 0,
              codMethod: input.paymentMethod === 'pos_on_delivery' ? 'pos' : undefined,
              codSettled: false,
              wageSettled: false,
            }
          : null,
      payments: [],
    };

    store.orders.set(orderId, { ...createdOrder, trackingTokenHash, idempotencyKey });
    if (createdOrder.delivery) {
      store.deliveries.set(orderId, createdOrder.delivery);
    }
    if (appliedPromoId && appliedPromoCode && discountRial > 0) {
      await recordPromoRedemption(safeBranch, {
        promoId: appliedPromoId,
        code: appliedPromoCode,
        orderId,
        customerMobile,
        discountRial,
      }).catch(() => {});
    }

    // Update CRM extension
    const prevExt = store.crmExtensions.get(customerMobile);
    const savedAddresses = prevExt ? [...prevExt.savedAddresses] : [];
    if (deliveryAddress && !savedAddresses.some((a) => a.address === deliveryAddress)) {
      savedAddresses.unshift({
        id: `addr-${Date.now()}`,
        label: deliveryZoneName || 'آدرس تحویل',
        address: deliveryAddress,
        zoneId: deliveryZoneId,
      });
    }
    store.crmExtensions.set(customerMobile, {
      branchId: safeBranch,
      mobile: customerMobile,
      customerId: customerId || prevExt?.customerId,
      savedAddresses: savedAddresses.slice(0, 5),
      tags: prevExt?.tags || [],
      marketingSmsOptIn:
        input.marketingSmsOptIn !== undefined
          ? Boolean(input.marketingSmsOptIn)
          : Boolean(prevExt?.marketingSmsOptIn),
      marketingConsentAt:
        input.marketingSmsOptIn !== undefined ? nowIso : prevExt?.marketingConsentAt,
      marketingConsentSource:
        input.marketingSmsOptIn !== undefined ? 'online_checkout' : prevExt?.marketingConsentSource,
      acquisitionChannel: prevExt?.acquisitionChannel || 'online_shop',
      birthdayJalali: input.customerBirthdayJalali || prevExt?.birthdayJalali,
      notes: prevExt?.notes,
      updatedAt: nowIso,
    });
  } else {
    // Ensure cashback/wallet columns exist before opening ACID transaction
    await ensureCashbackWalletSchema(pool, safeBranch);
    // Full ACID PostgreSQL Transaction
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (idempotencyKey) {
        const dup = await client.query(
          `SELECT id, public_order_code FROM online_orders WHERE idempotency_key = $1 LIMIT 1`,
          [idempotencyKey]
        );
        if (dup.rows[0]) {
          await client.query('COMMIT');
          const existingOrder = await getOnlineOrderDetail(safeBranch, dup.rows[0].id);
          if (existingOrder) {
            const baseOrigin = (input.publicOriginUrl || '').replace(/\/+$/, '');
            return {
              order: existingOrder,
              trackingToken: '',
              trackingUrl: `${baseOrigin}/shop/track?code=${encodeURIComponent(existingOrder.publicOrderCode)}`,
              replayedIdempotency: true,
            };
          }
        }
      }

      // Lock & decrement tracked online inventory atomically using aggregated base-unit equivalent quantities
      const qtyByProduct = new Map<string, { name: string; unit: string; baseQty: number }>();
      for (const bi of builtItems) {
        const prev = qtyByProduct.get(bi.productId);
        const itemBaseQty = roundBaseQty(Number(bi.baseEquivalentTotal ?? bi.quantity), 3);
        qtyByProduct.set(bi.productId, {
          name: bi.productName,
          unit: bi.unit,
          baseQty: roundBaseQty((prev?.baseQty || 0) + itemBaseQty, 3),
        });
      }

      for (const [productId, reqInfo] of qtyByProduct.entries()) {
        const invRes = await client.query(
          `SELECT track_inventory, available_qty, online_enabled
           FROM online_product_inventory
           WHERE branch_id = $1 AND product_id = $2
           FOR UPDATE`,
          [safeBranch, productId]
        );
        const invRow = invRes.rows[0];
        if (invRow) {
          if (!invRow.online_enabled) {
            throw new Error(`فروش آنلاین محصول «${reqInfo.name}» متوقف شده است.`);
          }
          if (invRow.track_inventory) {
            const avail = roundBaseQty(Number(invRow.available_qty || 0), 3);
            if (avail + 1e-6 < reqInfo.baseQty) {
              throw new Error(
                `موجودی آنلاین «${reqInfo.name}» کافی نیست (مورد نیاز: ${formatBaseQtyFa(reqInfo.baseQty, reqInfo.unit)} | باقی‌مانده: ${formatBaseQtyFa(avail, reqInfo.unit)}).`
              );
            }
            await client.query(
              `UPDATE online_product_inventory
               SET available_qty = GREATEST(0, available_qty - $3),
                   reserved_qty = reserved_qty + $3,
                   updated_at = NOW()
               WHERE branch_id = $1 AND product_id = $2`,
              [safeBranch, productId, reqInfo.baseQty]
            );
          }
        }
      }

      if (requestedWalletRial > 0) {
        const walletResv = await reserveWalletCreditForOrder({
          branchId: safeBranch,
          orderId,
          orderCode: publicOrderCode,
          customerMobile,
          requestedAmountRial: requestedWalletRial,
          maxPayableRial: grossTotalRial,
          channel: 'online',
          actorName: customerName,
          expiresAt: reservationExpiresAt,
          pgClient: client,
        });
        if (!walletResv.ok) {
          throw new Error(walletResv.error || 'امکان رزرو اعتبار کیف پول وجود نداشت.');
        }
        walletCreditUsedRial = walletResv.reservedRial;
        totalRial = Math.max(0, grossTotalRial - walletCreditUsedRial);
        if (totalRial === 0 && walletCreditUsedRial > 0) {
          initialOrderStatus = 'new';
          initialPaymentStatus = 'paid';
          reservationExpiresAt = undefined;
          await commitWalletReservationForOrder({
            branchId: safeBranch,
            orderId,
            actorName: customerName,
            note: `تسویه کامل سفارش ${publicOrderCode} از اعتبار کیف پول`,
            pgClient: client,
          });
        }
      }

      await client.query(
        `INSERT INTO online_orders (
           id, branch_id, public_order_code, tracking_token_hash, idempotency_key,
           order_type, order_status, payment_method, payment_status,
           fulfillment_type, delivery_status, customer_id, customer_account_id,
           customer_name, customer_mobile,
           delivery_zone_id, delivery_zone_name, delivery_address, delivery_notes,
           customer_lat, customer_lng, delivery_distance_km, delivery_estimated_minutes,
           requested_slot,
           subtotal_rial, delivery_fee_rial, packaging_fee_rial, discount_rial, promo_code,
           gross_total_rial, wallet_credit_used_rial, total_rial,
           stock_reserved, reservation_expires_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,TRUE,$33
         )`,
        [
          orderId,
          safeBranch,
          publicOrderCode,
          trackingTokenHash,
          idempotencyKey || null,
          hasCustomCake ? 'custom_cake' : 'retail',
          initialOrderStatus,
          input.paymentMethod,
          initialPaymentStatus,
          fulfillmentType,
          fulfillmentType === 'delivery' ? 'pending_assign' : 'not_applicable',
          customerId || null,
          input.customerAccountId || null,
          customerName,
          customerMobile,
          deliveryZoneId || null,
          deliveryZoneName || null,
          fulfillmentType === 'delivery' ? deliveryAddress : null,
          String(input.deliveryNotes || '').trim().slice(0, 300) || null,
          customerLat,
          customerLng,
          deliveryDistanceKm,
          deliveryEstimatedMinutes,
          String(input.requestedSlot || '').trim().slice(0, 80) || null,
          subtotalRial,
          deliveryFeeRial,
          packagingFeeRial,
          discountRial,
          appliedPromoCode || null,
          grossTotalRial,
          walletCreditUsedRial,
          totalRial,
          reservationExpiresAt || null,
        ]
      );

      if (appliedPromoId && discountRial > 0) {
        await recordPromoRedemption(
          safeBranch,
          {
            promoId: appliedPromoId,
            code: appliedPromoCode,
            orderId,
            customerMobile,
            discountRial,
          },
          client
        );
      }

      for (let i = 0; i < builtItems.length; i++) {
        const bi = builtItems[i];
        await client.query(
          `INSERT INTO online_order_items (
             id, order_id, product_id, product_code, product_name, unit, quantity,
             base_unit_price_rial, unit_price_rial, options_delta_rial,
             line_base_total_rial, packaging_fee_rial, packaging_total_rial, line_total_rial,
             sale_type_id, sale_type_title, sale_type_mode, sale_unit_label, sale_unit_qty,
             base_equivalent_per_unit, base_equivalent_total,
             packaging_option_id, packaging_title,
             selected_options_json, item_note
           ) VALUES (
             $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb,$25
           )`,
          [
            `onli-${orderId}-${i + 1}`,
            orderId,
            bi.productId,
            bi.productCode,
            bi.productName,
            bi.unit,
            bi.quantity,
            bi.baseUnitPriceRial ?? bi.unitPriceRial,
            bi.unitPriceRial,
            bi.optionsDeltaRial,
            bi.lineBaseTotalRial ?? (bi.unitPriceRial + bi.optionsDeltaRial) * bi.quantity,
            bi.packagingFeeRial ?? 0,
            bi.packagingTotalRial ?? 0,
            bi.lineTotalRial,
            bi.saleTypeId || null,
            bi.saleTypeTitle || null,
            bi.saleTypeMode || null,
            bi.saleUnitLabel || null,
            bi.saleUnitQty ?? null,
            bi.baseEquivalentPerUnit ?? 1,
            bi.baseEquivalentTotal ?? bi.quantity,
            bi.packagingOptionId || null,
            bi.packagingTitle || null,
            JSON.stringify(bi.selectedOptions),
            bi.itemNote,
          ]
        );
      }

      if (fulfillmentType === 'delivery') {
        const codExpected = input.paymentMethod === 'pos_on_delivery' ? totalRial : 0;
        await client.query(
          `INSERT INTO online_deliveries (
             order_id, branch_id, zone_id, zone_name, fee_rial,
             distance_km, customer_lat, customer_lng, cod_expected_rial, cod_method
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            orderId,
            safeBranch,
            deliveryZoneId || null,
            deliveryZoneName,
            deliveryFeeRial,
            deliveryDistanceKm,
            customerLat,
            customerLng,
            codExpected,
            codExpected > 0 ? 'pos' : null,
          ]
        );
      }

      await insertOrderEventTx(
        client,
        orderId,
        'order_created',
        null,
        initialOrderStatus,
        'customer',
        customerName,
        `ثبت سفارش آنلاین (${PAYMENT_METHOD_LABELS[input.paymentMethod]})`
      );

      // Upsert CRM customer extension (with explicit consent audit & birthday)
      const prevExtRes = await client.query(
        `SELECT saved_addresses_json, marketing_sms_opt_in, marketing_consent_at, marketing_consent_source, birthday_jalali
         FROM crm_customer_extensions WHERE branch_id = $1 AND mobile = $2`,
        [safeBranch, customerMobile]
      );
      const prevExt = prevExtRes.rows[0];
      const savedAddrs: any[] = Array.isArray(prevExt?.saved_addresses_json) ? [...prevExt.saved_addresses_json] : [];
      if (deliveryAddress && !savedAddrs.some((a) => a?.address === deliveryAddress)) {
        savedAddrs.unshift({
          id: `addr-${Date.now()}`,
          label: deliveryZoneName || 'آدرس تحویل',
          address: deliveryAddress,
          zoneId: deliveryZoneId,
          lat: customerLat,
          lng: customerLng,
        });
      }
      const nextOptIn =
        input.marketingSmsOptIn !== undefined
          ? Boolean(input.marketingSmsOptIn)
          : Boolean(prevExt?.marketing_sms_opt_in);
      const nextConsentAt =
        input.marketingSmsOptIn !== undefined ? nowIso : prevExt?.marketing_consent_at || null;
      const nextConsentSource =
        input.marketingSmsOptIn !== undefined
          ? 'online_checkout'
          : prevExt?.marketing_consent_source || null;
      const nextBirthday = input.customerBirthdayJalali || prevExt?.birthday_jalali || null;

      await client.query(
        `INSERT INTO crm_customer_extensions (
           branch_id, mobile, customer_id, saved_addresses_json,
           marketing_sms_opt_in, marketing_consent_at, marketing_consent_source,
           acquisition_channel, birthday_jalali, updated_at
         ) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,'online_shop',$8,NOW())
         ON CONFLICT (branch_id, mobile) DO UPDATE SET
           customer_id = COALESCE(EXCLUDED.customer_id, crm_customer_extensions.customer_id),
           saved_addresses_json = EXCLUDED.saved_addresses_json,
           marketing_sms_opt_in = EXCLUDED.marketing_sms_opt_in,
           marketing_consent_at = EXCLUDED.marketing_consent_at,
           marketing_consent_source = EXCLUDED.marketing_consent_source,
           birthday_jalali = COALESCE(EXCLUDED.birthday_jalali, crm_customer_extensions.birthday_jalali),
           updated_at = NOW()`,
        [
          safeBranch,
          customerMobile,
          customerId || null,
          JSON.stringify(savedAddrs.slice(0, 5)),
          nextOptIn,
          nextConsentAt,
          nextConsentSource,
          nextBirthday,
        ]
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const loadedOrder = await getOnlineOrderDetail(safeBranch, orderId);
    if (!loadedOrder) throw new Error('خطا در بازیابی سفارش ثبت‌شده');
    createdOrder = loadedOrder;
  }

  const baseOrigin = (input.publicOriginUrl || process.env.ONLINE_STORE_PUBLIC_URL || '').replace(/\/+$/, '');
  const trackingUrl = `${baseOrigin}/shop/track?code=${encodeURIComponent(publicOrderCode)}&token=${encodeURIComponent(trackingToken)}`;

  // If online gateway selected, initiate real Iranian gateway session immediately
  let paymentRedirectUrl: string | undefined;
  let paymentError: string | undefined;

  if (isGatewayMethod && createdOrder.totalRial > 0 && createdOrder.paymentStatus !== 'paid') {
    const provider = input.paymentMethod as PaymentGatewayProvider;
    const initRes = await initiateOrderGatewayPayment(safeBranch, createdOrder.id, provider, baseOrigin, trackingToken);
    if (initRes.ok && initRes.paymentUrl) {
      paymentRedirectUrl = initRes.paymentUrl;
    } else {
      paymentError = initRes.error || 'خطا در اتصال به درگاه پرداخت آنلاین';
    }
  } else {
    // Trigger transactional SMS for non-gateway or 100%-wallet-paid orders immediately (non-blocking)
    triggerOrderTransactionalSms(safeBranch, createdOrder, 'order_created', trackingUrl).catch(() => {});
    if (createdOrder.paymentStatus === 'paid') {
      syncOnlineOrderToUnifiedPosInvoice(safeBranch, createdOrder).catch(() => {});
    }
  }

  return {
    order: createdOrder,
    trackingToken,
    trackingUrl,
    paymentRedirectUrl,
    paymentError,
  };
}

// ---------------------------------------------------------------------------
// 7. Payment Gateway Initiate & Server-to-Server Callback Verification
// ---------------------------------------------------------------------------

export async function initiateOrderGatewayPayment(
  branchId: string,
  orderId: string,
  provider: PaymentGatewayProvider,
  publicOriginUrl: string,
  trackingToken?: string
): Promise<{ ok: boolean; paymentUrl?: string; txId?: string; error?: string }> {
  const order = await getOnlineOrderDetail(branchId, orderId);
  if (!order) return { ok: false, error: 'سفارش یافت نشد.' };
  if (order.paymentStatus === 'paid') return { ok: false, error: 'این سفارش قبلاً پرداخت شده است.' };
  if (order.orderStatus === 'cancelled') return { ok: false, error: 'این سفارش لغو شده است.' };

  const creds = await resolveGatewayCredentials(branchId, provider);
  const origin = (creds.callbackBaseUrl || publicOriginUrl || process.env.ONLINE_STORE_PUBLIC_URL || '').replace(/\/+$/, '');
  if (!origin) {
    return { ok: false, error: 'آدرس عمومی بازگشت درگاه (ONLINE_STORE_PUBLIC_URL) تنظیم نشده است.' };
  }

  const txId = `ptx-${crypto.randomUUID()}`;
  const callbackUrl = `${origin}/api/shop/payments/callback/${provider}?branch=${encodeURIComponent(branchId)}&tx=${encodeURIComponent(txId)}${trackingToken ? `&token=${encodeURIComponent(trackingToken)}` : ''}`;

  const gwRes = await initiateGatewayPayment(creds, {
    orderId: order.id,
    publicOrderCode: order.publicOrderCode,
    amountRial: order.totalRial,
    description: `سفارش آنلاین گاتان - کد ${order.publicOrderCode}`,
    callbackUrl,
    customerName: order.customerName,
    customerMobile: order.customerMobile,
  });

  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const nowIso = new Date().toISOString();

  if (!pool) {
    getLocalStore(safeBranch).payments.set(txId, {
      id: txId,
      orderId: order.id,
      branchId: safeBranch,
      method: provider,
      gatewayProvider: provider,
      amountRial: order.totalRial,
      gatewayCurrency: gwRes.gatewayCurrency,
      status: gwRes.ok ? 'pending' : 'failed',
      authority: gwRes.authority,
      failureReason: gwRes.error,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  } else {
    await pool.query(
      `INSERT INTO online_payment_transactions (
         id, order_id, branch_id, method, gateway_provider, amount_rial, gateway_currency,
         status, authority, failure_reason, raw_verify_json
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
      [
        txId,
        order.id,
        safeBranch,
        provider,
        provider,
        order.totalRial,
        gwRes.gatewayCurrency,
        gwRes.ok ? 'pending' : 'failed',
        gwRes.authority || null,
        gwRes.error || null,
        gwRes.raw ? JSON.stringify(gwRes.raw) : null,
      ]
    );
  }

  if (!gwRes.ok) {
    return { ok: false, txId, error: gwRes.error };
  }

  return { ok: true, txId, paymentUrl: gwRes.paymentUrl };
}

export async function handleGatewayCallback(params: {
  branchId: string;
  provider: PaymentGatewayProvider;
  txId: string;
  authority?: string;
  gatewayStatus?: string;
}): Promise<{
  ok: boolean;
  orderCode?: string;
  refId?: string;
  message: string;
  cashbackRewardRial?: number;
  cashbackExpiresAt?: string;
  cashbackCampaignName?: string;
}> {
  const { pool, branchId: safeBranch } = await getReadyPool(params.branchId);
  const lockKey = `${safeBranch}:${params.txId}`;

  if (inflightGatewayCallbacks.has(lockKey)) {
    return {
      ok: false,
      message: 'تراکنش در حال بررسی و تأیید است؛ لطفاً چند لحظه صبر کرده و وضعیت سفارش را بررسی کنید.',
    };
  }
  inflightGatewayCallbacks.add(lockKey);

  let claimedVerifyingInPg = false;
  try {
    let txRow: OnlinePaymentTxRecord | null = null;
    if (!pool) {
      txRow = getLocalStore(safeBranch).payments.get(params.txId) || null;
      if (!txRow) {
        return { ok: false, message: 'تراکنش پرداخت یافت نشد.' };
      }
    } else {
      const claimClient = await pool.connect();
      try {
        await claimClient.query('BEGIN');
        const lockRes = await claimClient.query(
          `SELECT * FROM online_payment_transactions
           WHERE id = $1 AND branch_id = $2
           FOR UPDATE`,
          [params.txId, safeBranch]
        );
        if (!lockRes.rows[0]) {
          await claimClient.query('COMMIT');
          return { ok: false, message: 'تراکنش پرداخت یافت نشد.' };
        }
        txRow = mapPaymentRow(lockRes.rows[0]);
        if (txRow.status === 'verified') {
          await claimClient.query('COMMIT');
          const existingOrder = await getOnlineOrderDetail(safeBranch, txRow.orderId);
          return {
            ok: true,
            orderCode: existingOrder?.publicOrderCode,
            refId: txRow.refId,
            message: 'پرداخت این سفارش قبلاً با موفقیت تأیید شده است.',
          };
        }
        if (txRow.status === 'verifying') {
          await claimClient.query('COMMIT');
          return {
            ok: false,
            message: 'تراکنش هم‌اکنون در حال تأیید است؛ لطفاً چند لحظه صبر کنید.',
          };
        }
        // Atomically claim the row so concurrent callbacks/refreshes cannot double-verify or create duplicate receipts
        await claimClient.query(
          `UPDATE online_payment_transactions
           SET status = 'verifying', updated_at = NOW()
           WHERE id = $1 AND branch_id = $2 AND status NOT IN ('verified', 'verifying')`,
          [txRow.id, safeBranch]
        );
        await claimClient.query('COMMIT');
        claimedVerifyingInPg = true;
      } catch (err) {
        await claimClient.query('ROLLBACK');
        throw err;
      } finally {
        claimClient.release();
      }
    }

    const order = await getOnlineOrderDetail(safeBranch, txRow.orderId);
    if (!order) {
      if (claimedVerifyingInPg && pool) {
        await pool
          .query(
            `UPDATE online_payment_transactions SET status = 'failed', updated_at = NOW() WHERE id = $1 AND status = 'verifying'`,
            [txRow.id]
          )
          .catch(() => {});
        claimedVerifyingInPg = false;
      }
      return { ok: false, message: 'سفارش مرتبط با تراکنش یافت نشد.' };
    }

    if (txRow.status === 'verified' || order.paymentStatus === 'paid') {
      if (claimedVerifyingInPg && pool) {
        await pool
          .query(
            `UPDATE online_payment_transactions SET status = 'verified', updated_at = NOW() WHERE id = $1 AND status = 'verifying'`,
            [txRow.id]
          )
          .catch(() => {});
        claimedVerifyingInPg = false;
      }
      return {
        ok: true,
        orderCode: order.publicOrderCode,
        refId: txRow.refId,
        message: 'پرداخت این سفارش قبلاً با موفقیت تأیید شده است.',
      };
    }

    const authority = String(params.authority || txRow.authority || '').trim();
    const isCancelledByUser =
      (params.provider === 'zarinpal' && String(params.gatewayStatus || '').toUpperCase() !== 'OK') ||
      (params.provider === 'idpay' && Number(params.gatewayStatus || 0) !== 10);

    if (isCancelledByUser || !authority) {
      await markGatewayTxFailed(safeBranch, txRow.id, order.id, 'پرداخت توسط کاربر لغو شد یا ناموفق بود.');
      claimedVerifyingInPg = false;
      return {
        ok: false,
        orderCode: order.publicOrderCode,
        message: 'پرداخت در درگاه بانکی تکمیل نشد.',
      };
    }

    const creds = await resolveGatewayCredentials(safeBranch, params.provider);
    const verifyRes = await verifyGatewayPayment(creds, {
      orderId: order.id,
      publicOrderCode: order.publicOrderCode,
      amountRial: txRow.amountRial,
      authority,
      gatewayCurrency: txRow.gatewayCurrency,
    });

    if (!verifyRes.ok || !verifyRes.verified) {
      await markGatewayTxFailed(
        safeBranch,
        txRow.id,
        order.id,
        verifyRes.error || 'تأیید تراکنش در درگاه ناموفق بود.'
      );
      claimedVerifyingInPg = false;
      return {
        ok: false,
        orderCode: order.publicOrderCode,
        message: verifyRes.error || 'تأیید تراکنش در درگاه بانکی ناموفق بود.',
      };
    }

    // Verified server-to-server -> update tx + order + create linked TreasuryReceipt (single claimant guaranteed)
    const treasuryReceiptId = await createLinkedTreasuryReceipt(safeBranch, order, {
      paymentMethod: 'bank_transfer',
      bankTransferRef: verifyRes.refId || authority,
      registeredBy: `gateway:${params.provider}`,
    });

    const nowIso = new Date().toISOString();
    if (!pool) {
      const store = getLocalStore(safeBranch);
      const localTx = store.payments.get(txRow.id);
      if (localTx) {
        localTx.status = 'verified';
        localTx.refId = verifyRes.refId;
        localTx.cardPanMasked = verifyRes.cardPanMasked;
        localTx.treasuryReceiptId = treasuryReceiptId;
        localTx.updatedAt = nowIso;
      }
      const localOrder = store.orders.get(order.id);
      if (localOrder) {
        localOrder.paymentStatus = 'paid';
        if (localOrder.orderStatus === 'pending_payment') {
          localOrder.orderStatus = 'new';
        }
        localOrder.reservationExpiresAt = undefined;
        localOrder.updatedAt = nowIso;
        localOrder.events = [
          ...(localOrder.events || []),
          {
            id: `oevt-${crypto.randomUUID()}`,
            orderId: order.id,
            eventType: 'payment_verified',
            fromStatus: 'pending_payment',
            toStatus: localOrder.orderStatus,
            actorType: 'gateway',
            actorName: params.provider,
            note: `تأیید پرداخت آنلاین - کد مرجع: ${verifyRes.refId || '-'}`,
            createdAt: nowIso,
          },
        ];
      }
    } else {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `UPDATE online_payment_transactions
           SET status = 'verified',
               ref_id = $2,
               card_pan_masked = $3,
               treasury_receipt_id = $4,
               raw_verify_json = $5::jsonb,
               updated_at = NOW()
           WHERE id = $1 AND status = 'verifying'`,
          [
            txRow.id,
            verifyRes.refId || null,
            verifyRes.cardPanMasked || null,
            treasuryReceiptId || null,
            verifyRes.raw ? JSON.stringify(verifyRes.raw) : null,
          ]
        );
        await client.query(
          `UPDATE online_orders
           SET payment_status = 'paid',
               order_status = CASE WHEN order_status = 'pending_payment' THEN 'new' ELSE order_status END,
               reservation_expires_at = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [order.id]
        );
        await insertOrderEventTx(
          client,
          order.id,
          'payment_verified',
          order.orderStatus,
          order.orderStatus === 'pending_payment' ? 'new' : order.orderStatus,
          'gateway',
          params.provider,
          `تأیید پرداخت آنلاین - کد پیگیری بانکی: ${verifyRes.refId || '-'}`,
          { refId: verifyRes.refId, treasuryReceiptId }
        );
        await client.query('COMMIT');
        claimedVerifyingInPg = false;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    // Sync verified online order directly into unified `pos_invoices` (source: online_store)
    const verifiedOrderDetail = await getOnlineOrderDetail(safeBranch, order.id).catch(() => null);
    if (verifiedOrderDetail) {
      syncOnlineOrderToUnifiedPosInvoice(safeBranch, verifiedOrderDetail, {
        treasuryReceiptId: treasuryReceiptId || null,
      }).catch(() => {});
    }

    // Finalize reserved wallet credit & award idempotent cashback after verified payment
    await commitWalletReservationForOrder({
      branchId: safeBranch,
      orderId: order.id,
      actorName: `gateway:${params.provider}`,
    }).catch(() => {});

    const cbAward = await awardOrderCashbackIfEligible({
      branchId: safeBranch,
      sourceOrderId: order.id,
      sourceOrderCode: order.publicOrderCode,
      sourceChannel: 'online',
      customerMobile: order.customerMobile,
      customerName: order.customerName,
      paymentConfirmed: true,
      lines: order.items.map((it) => ({
        productId: it.productId,
        netLineRial: toSafeIntegerRial(it.lineBaseTotalRial ?? (it.unitPriceRial + it.optionsDeltaRial) * it.quantity),
      })),
      orderProductsSubtotalRial: order.subtotalRial,
      promoDiscountRial: order.discountRial,
      grossOrderTotalRial:
        order.grossTotalRial && order.grossTotalRial > 0
          ? order.grossTotalRial
          : order.totalRial + (order.walletCreditUsedRial || 0),
      walletCreditUsedRial: order.walletCreditUsedRial || 0,
      orderTimestamp: new Date(order.createdAt),
      actorName: `gateway:${params.provider}`,
    }).catch(() => null);

    if (!pool && cbAward?.grant) {
      const localOrder = getLocalStore(safeBranch).orders.get(order.id);
      if (localOrder) {
        localOrder.cashbackCampaignId = cbAward.grant.campaignId;
        localOrder.cashbackCampaignName = cbAward.grant.campaignName;
        localOrder.cashbackRewardRial = cbAward.grant.initialRial;
        localOrder.cashbackExpiresAt = cbAward.grant.expiresAt;
        localOrder.cashbackAwardedAt = cbAward.grant.grantedAt;
      }
    }

    const updatedOrder = (await getOnlineOrderDetail(safeBranch, order.id)) || order;
    triggerOrderTransactionalSms(safeBranch, updatedOrder, 'payment_verified', '').catch(() => {});

    return {
      ok: true,
      orderCode: order.publicOrderCode,
      refId: verifyRes.refId,
      message: 'پرداخت با موفقیت تأیید و سفارش شما ثبت شد.',
      cashbackRewardRial: cbAward?.grant?.initialRial || updatedOrder.cashbackRewardRial || 0,
      cashbackExpiresAt: cbAward?.grant?.expiresAt || updatedOrder.cashbackExpiresAt || undefined,
      cashbackCampaignName: cbAward?.grant?.campaignName || updatedOrder.cashbackCampaignName || undefined,
    };
  } catch (err) {
    // Release stuck 'verifying' lock back to 'pending' if an unexpected error interrupted verification
    if (claimedVerifyingInPg && pool) {
      await pool
        .query(
          `UPDATE online_payment_transactions
           SET status = 'pending', updated_at = NOW()
           WHERE id = $1 AND branch_id = $2 AND status = 'verifying'`,
          [params.txId, safeBranch]
        )
        .catch(() => {});
    }
    throw err;
  } finally {
    inflightGatewayCallbacks.delete(lockKey);
  }
}

async function markGatewayTxFailed(
  branchId: string,
  txId: string,
  orderId: string,
  reason: string
): Promise<void> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  // Keep reserved wallet credit locked while the order remains pending_payment
  // so gateway retries cannot double-spend wallet credit. Reservations are released
  // only when the order is cancelled or expires.

  if (!pool) {
    const store = getLocalStore(safeBranch);
    const tx = store.payments.get(txId);
    if (tx) {
      tx.status = 'failed';
      tx.failureReason = reason;
      tx.updatedAt = new Date().toISOString();
    }
    return;
  }
  await pool.query(
    `UPDATE online_payment_transactions
     SET status = 'failed', failure_reason = $2, updated_at = NOW()
     WHERE id = $1`,
    [txId, reason]
  );
  const client = await pool.connect();
  try {
    await insertOrderEventTx(client, orderId, 'payment_failed', null, null, 'gateway', 'درگاه پرداخت', reason);
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// 8. Query, Track, Manage Online Orders, Delivery & POS Confirmation
// ---------------------------------------------------------------------------

function mapPaymentRow(r: any): OnlinePaymentTxRecord {
  return {
    id: String(r.id),
    orderId: String(r.order_id),
    branchId: String(r.branch_id),
    method: r.method,
    gatewayProvider: r.gateway_provider || null,
    amountRial: Number(r.amount_rial || 0),
    gatewayCurrency: r.gateway_currency === 'IRT' ? 'IRT' : 'IRR',
    status: r.status,
    authority: r.authority || undefined,
    refId: r.ref_id || undefined,
    cardPanMasked: r.card_pan_masked || undefined,
    posTerminalId: r.pos_terminal_id || undefined,
    posTerminalName: r.pos_terminal_name || undefined,
    posRrn: r.pos_rrn || undefined,
    treasuryReceiptId: r.treasury_receipt_id || undefined,
    confirmedBy: r.confirmed_by || undefined,
    failureReason: r.failure_reason || undefined,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
  };
}

function mapDeliveryRow(d: any): OnlineDeliveryRecord {
  return {
    orderId: String(d.order_id),
    branchId: String(d.branch_id),
    courierId: d.courier_id || undefined,
    courierName: String(d.courier_name || ''),
    courierPhone: String(d.courier_phone || ''),
    zoneId: d.zone_id || undefined,
    zoneName: String(d.zone_name || ''),
    feeRial: Number(d.fee_rial || 0),
    distanceKm: d.distance_km !== null && d.distance_km !== undefined ? Number(d.distance_km) : null,
    customerLat: d.customer_lat !== null && d.customer_lat !== undefined ? Number(d.customer_lat) : null,
    customerLng: d.customer_lng !== null && d.customer_lng !== undefined ? Number(d.customer_lng) : null,
    courierWageRial: Number(d.courier_wage_rial || 0),
    courierTipRial: Number(d.courier_tip_rial || 0),
    codExpectedRial: Number(d.cod_expected_rial || 0),
    codCollectedRial: Number(d.cod_collected_rial || 0),
    codMethod: d.cod_method || undefined,
    codSettled: Boolean(d.cod_settled),
    wageSettled: Boolean(d.wage_settled),
    assignedAt: d.assigned_at ? new Date(d.assigned_at).toISOString() : undefined,
    dispatchedAt: d.dispatched_at ? new Date(d.dispatched_at).toISOString() : undefined,
    deliveredAt: d.delivered_at ? new Date(d.delivered_at).toISOString() : undefined,
    deliveryNote: d.delivery_note || undefined,
  };
}

function mapOrderItemRow(it: any): OnlineOrderItemRecord {
  const quantity = Number(it.quantity || 1);
  const unitPriceRial = Number(it.unit_price_rial || 0);
  const optionsDeltaRial = Number(it.options_delta_rial || 0);
  const lineTotalRial = Number(it.line_total_rial || 0);
  const packagingFeeRial = Number(it.packaging_fee_rial || 0);
  const packagingTotalRial = Number(it.packaging_total_rial || packagingFeeRial * quantity);
  const lineBaseTotalRial =
    it.line_base_total_rial !== null && it.line_base_total_rial !== undefined
      ? Number(it.line_base_total_rial)
      : Math.max(0, lineTotalRial - packagingTotalRial);
  const baseEquivalentPerUnit =
    it.base_equivalent_per_unit !== null && it.base_equivalent_per_unit !== undefined
      ? roundBaseQty(Number(it.base_equivalent_per_unit), 4)
      : 1;
  const baseEquivalentTotal =
    it.base_equivalent_total !== null && it.base_equivalent_total !== undefined
      ? roundBaseQty(Number(it.base_equivalent_total), 3)
      : roundBaseQty(quantity * baseEquivalentPerUnit, 3);

  return {
    id: String(it.id),
    orderId: String(it.order_id),
    productId: String(it.product_id),
    productCode: String(it.product_code || ''),
    productName: String(it.product_name),
    unit: String(it.unit || 'عدد'),
    quantity,
    baseUnitPriceRial:
      it.base_unit_price_rial !== null && it.base_unit_price_rial !== undefined
        ? Number(it.base_unit_price_rial)
        : unitPriceRial,
    unitPriceRial,
    optionsDeltaRial,
    lineBaseTotalRial,
    packagingFeeRial,
    packagingTotalRial,
    lineTotalRial,
    saleTypeId: it.sale_type_id || undefined,
    saleTypeTitle: it.sale_type_title || undefined,
    saleTypeMode: (it.sale_type_mode || undefined) as ProductSaleTypeMode | undefined,
    saleUnitLabel: it.sale_unit_label || undefined,
    saleUnitQty:
      it.sale_unit_qty !== null && it.sale_unit_qty !== undefined
        ? roundBaseQty(Number(it.sale_unit_qty), 3)
        : undefined,
    baseEquivalentPerUnit,
    baseEquivalentTotal,
    packagingOptionId: it.packaging_option_id || undefined,
    packagingTitle: it.packaging_title || undefined,
    selectedOptions: Array.isArray(it.selected_options_json) ? it.selected_options_json : [],
    itemNote: String(it.item_note || ''),
  };
}

function mapOrderRow(
  r: any,
  items: OnlineOrderItemRecord[],
  events?: OnlineOrderEventRecord[],
  delivery?: OnlineDeliveryRecord | null,
  payments?: OnlinePaymentTxRecord[]
): OnlineOrderRecord {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    publicOrderCode: String(r.public_order_code),
    orderType: r.order_type === 'custom_cake' ? 'custom_cake' : 'retail',
    orderStatus: r.order_status,
    paymentMethod: r.payment_method,
    paymentStatus: r.payment_status,
    fulfillmentType: r.fulfillment_type === 'pickup' ? 'pickup' : 'delivery',
    deliveryStatus: r.delivery_status,
    customerId: r.customer_id || undefined,
    customerAccountId: r.customer_account_id || undefined,
    customerName: String(r.customer_name),
    customerMobile: String(r.customer_mobile),
    deliveryZoneId: r.delivery_zone_id || undefined,
    deliveryZoneName: r.delivery_zone_name || undefined,
    deliveryAddress: r.delivery_address || undefined,
    deliveryNotes: r.delivery_notes || undefined,
    customerLat: r.customer_lat !== null && r.customer_lat !== undefined ? Number(r.customer_lat) : null,
    customerLng: r.customer_lng !== null && r.customer_lng !== undefined ? Number(r.customer_lng) : null,
    deliveryDistanceKm: r.delivery_distance_km !== null && r.delivery_distance_km !== undefined ? Number(r.delivery_distance_km) : null,
    deliveryEstimatedMinutes: r.delivery_estimated_minutes !== null && r.delivery_estimated_minutes !== undefined ? Number(r.delivery_estimated_minutes) : null,
    requestedSlot: r.requested_slot || undefined,
    subtotalRial: Number(r.subtotal_rial || 0),
    deliveryFeeRial: Number(r.delivery_fee_rial || 0),
    packagingFeeRial: Number(r.packaging_fee_rial || 0),
    discountRial: Number(r.discount_rial || 0),
    promoCode: r.promo_code || undefined,
    grossTotalRial: Number(r.gross_total_rial || 0) || Number(r.total_rial || 0) + Number(r.wallet_credit_used_rial || 0),
    walletCreditUsedRial: Number(r.wallet_credit_used_rial || 0),
    totalRial: Number(r.total_rial || 0),
    cashbackCampaignId: r.cashback_campaign_id || null,
    cashbackCampaignName: r.cashback_campaign_name || null,
    cashbackRewardRial: Number(r.cashback_reward_rial || 0),
    cashbackExpiresAt: r.cashback_expires_at ? new Date(r.cashback_expires_at).toISOString() : null,
    cashbackAwardedAt: r.cashback_awarded_at ? new Date(r.cashback_awarded_at).toISOString() : null,
    stockReserved: Boolean(r.stock_reserved),
    reservationExpiresAt: r.reservation_expires_at ? new Date(r.reservation_expires_at).toISOString() : undefined,
    linkedProductionOrderId: r.linked_production_order_id || undefined,
    staffNotes: r.staff_notes || undefined,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
    items,
    events,
    delivery,
    payments,
  };
}

export async function getOnlineOrderDetail(
  branchId: string,
  orderId: string
): Promise<OnlineOrderRecord | null> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    const store = getLocalStore(safeBranch);
    const o = store.orders.get(orderId);
    if (!o) return null;
    const payments = Array.from(store.payments.values()).filter((p) => p.orderId === o.id);
    const { trackingTokenHash: _h, idempotencyKey: _i, ...pub } = o;
    return {
      ...pub,
      delivery: store.deliveries.get(o.id) || o.delivery || null,
      payments,
    };
  }

  const orderRes = await pool.query(
    `SELECT * FROM online_orders WHERE id = $1 AND branch_id = $2 LIMIT 1`,
    [orderId, safeBranch]
  );
  if (!orderRes.rows[0]) return null;

  const [itemsRes, eventsRes, delivRes, payRes] = await Promise.all([
    pool.query(`SELECT * FROM online_order_items WHERE order_id = $1`, [orderId]),
    pool.query(`SELECT * FROM online_order_events WHERE order_id = $1 ORDER BY created_at ASC`, [orderId]),
    pool.query(`SELECT * FROM online_deliveries WHERE order_id = $1 LIMIT 1`, [orderId]),
    pool.query(`SELECT * FROM online_payment_transactions WHERE order_id = $1 ORDER BY created_at DESC`, [orderId]),
  ]);

  const items: OnlineOrderItemRecord[] = itemsRes.rows.map(mapOrderItemRow);

  const events: OnlineOrderEventRecord[] = eventsRes.rows.map((ev) => ({
    id: String(ev.id),
    orderId: String(ev.order_id),
    eventType: String(ev.event_type),
    fromStatus: ev.from_status || undefined,
    toStatus: ev.to_status || undefined,
    actorType: ev.actor_type,
    actorName: String(ev.actor_name),
    note: ev.note || undefined,
    createdAt: new Date(ev.created_at).toISOString(),
  }));

  const d = delivRes.rows[0];
  const delivery: OnlineDeliveryRecord | null = d ? mapDeliveryRow(d) : null;

  return mapOrderRow(
    orderRes.rows[0],
    items,
    events,
    delivery,
    payRes.rows.map(mapPaymentRow)
  );
}

export async function trackPublicOnlineOrder(params: {
  branchIdOrSlug?: string;
  code: string;
  token?: string;
  mobileLast4?: string;
}): Promise<Omit<OnlineOrderRecord, 'staffNotes' | 'customerMobile'> & { customerMobileMasked: string } | null> {
  const safeCode = String(params.code || '').trim().toUpperCase();
  if (!safeCode) return null;

  const branch = isPostgresModeActive()
    ? await resolveBranchRecord(params.branchIdOrSlug)
    : { id: params.branchIdOrSlug || DEFAULT_BRANCH_ID };
  const { pool, branchId: safeBranch } = await getReadyPool(branch.id);

  let order: OnlineOrderRecord | null = null;
  let storedTokenHash = '';

  if (!pool) {
    const store = getLocalStore(safeBranch);
    for (const o of store.orders.values()) {
      if (o.publicOrderCode.toUpperCase() === safeCode) {
        storedTokenHash = o.trackingTokenHash;
        order = await getOnlineOrderDetail(safeBranch, o.id);
        break;
      }
    }
  } else {
    const res = await pool.query(
      `SELECT id, tracking_token_hash FROM online_orders WHERE UPPER(public_order_code) = $1 LIMIT 1`,
      [safeCode]
    );
    if (res.rows[0]) {
      storedTokenHash = String(res.rows[0].tracking_token_hash || '');
      order = await getOnlineOrderDetail(safeBranch, res.rows[0].id);
    }
  }

  if (!order) return null;

  // Require EITHER valid tracking token OR exact last 4 digits of customer mobile
  let authorized = false;
  if (params.token && storedTokenHash) {
    const candidateHash = hashTrackingToken(params.token);
    if (safeTimingEqual(candidateHash, storedTokenHash)) {
      authorized = true;
    }
  }
  if (!authorized && params.mobileLast4) {
    const cleanLast4 = String(params.mobileLast4)
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/\D/g, '')
      .slice(-4);
    if (cleanLast4.length === 4 && order.customerMobile.endsWith(cleanLast4)) {
      authorized = true;
    }
  }

  if (!authorized) return null;

  const { staffNotes: _s, customerMobile, ...safePublic } = order;
  return {
    ...safePublic,
    customerMobileMasked:
      customerMobile.length >= 7
        ? `${customerMobile.slice(0, 4)}•••${customerMobile.slice(-4)}`
        : '••••',
  };
}

export async function listOnlineOrders(
  branchId: string,
  filters?: { status?: string; paymentStatus?: string; search?: string; limit?: number }
): Promise<OnlineOrderRecord[]> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  await releaseExpiredReservations(safeBranch).catch(() => {});

  const limit = Math.max(1, Math.min(200, Number(filters?.limit || 100)));
  const search = String(filters?.search || '').trim().toLowerCase();

  if (!pool) {
    const store = getLocalStore(safeBranch);
    let list = Array.from(store.orders.values()).map((o) => {
      const { trackingTokenHash: _h, idempotencyKey: _i, ...pub } = o;
      return {
        ...pub,
        delivery: store.deliveries.get(o.id) || o.delivery || null,
        payments: Array.from(store.payments.values()).filter((p) => p.orderId === o.id),
      };
    });
    if (filters?.status && filters.status !== 'all') {
      list = list.filter((o) => o.orderStatus === filters.status);
    }
    if (filters?.paymentStatus && filters.paymentStatus !== 'all') {
      list = list.filter((o) => o.paymentStatus === filters.paymentStatus);
    }
    if (search) {
      list = list.filter(
        (o) =>
          o.publicOrderCode.toLowerCase().includes(search) ||
          o.customerName.toLowerCase().includes(search) ||
          o.customerMobile.includes(search)
      );
    }
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  const conditions: string[] = ['branch_id = $1'];
  const values: any[] = [safeBranch];

  if (filters?.status && filters.status !== 'all') {
    values.push(filters.status);
    conditions.push(`order_status = $${values.length}`);
  }
  if (filters?.paymentStatus && filters.paymentStatus !== 'all') {
    values.push(filters.paymentStatus);
    conditions.push(`payment_status = $${values.length}`);
  }
  if (search) {
    const normSearch = normalizePersianSearchParam(search);
    if (normSearch) {
      values.push(`%${normSearch}%`);
      conditions.push(
        `(${pgNormalizePersianSql('public_order_code')} LIKE $${values.length} OR ${pgNormalizePersianSql('customer_name')} LIKE $${values.length} OR ${pgNormalizePersianSql('customer_mobile')} LIKE $${values.length})`
      );
    }
  }

  values.push(limit);
  const ordersRes = await pool.query(
    `SELECT * FROM online_orders WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC LIMIT $${values.length}`,
    values
  );

  if (ordersRes.rows.length === 0) return [];
  const orderIds = ordersRes.rows.map((r) => r.id);

  const [itemsRes, delivRes, payRes] = await Promise.all([
    pool.query(`SELECT * FROM online_order_items WHERE order_id = ANY($1::text[])`, [orderIds]),
    pool.query(`SELECT * FROM online_deliveries WHERE order_id = ANY($1::text[])`, [orderIds]),
    pool.query(`SELECT * FROM online_payment_transactions WHERE order_id = ANY($1::text[]) ORDER BY created_at DESC`, [orderIds]),
  ]);

  const itemsByOrder = new Map<string, OnlineOrderItemRecord[]>();
  for (const it of itemsRes.rows) {
    const arr = itemsByOrder.get(it.order_id) || [];
    arr.push(mapOrderItemRow(it));
    itemsByOrder.set(it.order_id, arr);
  }

  const delivByOrder = new Map<string, OnlineDeliveryRecord>();
  for (const d of delivRes.rows) {
    delivByOrder.set(d.order_id, mapDeliveryRow(d));
  }

  const payByOrder = new Map<string, OnlinePaymentTxRecord[]>();
  for (const p of payRes.rows) {
    const arr = payByOrder.get(p.order_id) || [];
    arr.push(mapPaymentRow(p));
    payByOrder.set(p.order_id, arr);
  }

  return ordersRes.rows.map((r) =>
    mapOrderRow(
      r,
      itemsByOrder.get(r.id) || [],
      undefined,
      delivByOrder.get(r.id) || null,
      payByOrder.get(r.id) || []
    )
  );
}

export async function listPaymentTransactions(branchId: string, limit = 100): Promise<OnlinePaymentTxRecord[]> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    return Array.from(getLocalStore(safeBranch).payments.values())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
  const res = await pool.query(
    `SELECT * FROM online_payment_transactions WHERE branch_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [safeBranch, limit]
  );
  return res.rows.map(mapPaymentRow);
}

export async function updateOnlineOrderStatus(
  branchId: string,
  orderId: string,
  nextStatus: OnlineOrderStatus,
  actorName: string,
  note?: string
): Promise<OnlineOrderRecord> {
  const existing = await getOnlineOrderDetail(branchId, orderId);
  if (!existing) throw new Error('سفارش یافت نشد.');
  if (!canTransitionOrderStatus(existing.orderStatus, nextStatus)) {
    throw new Error(
      `تغییر وضعیت از «${ORDER_STATUS_LABELS[existing.orderStatus]}» به «${ORDER_STATUS_LABELS[nextStatus]}» مجاز نیست.`
    );
  }

  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const nowIso = new Date().toISOString();

  let nextDeliveryStatus = existing.deliveryStatus;
  if (existing.fulfillmentType === 'delivery') {
    if (nextStatus === 'out_for_delivery') nextDeliveryStatus = 'picked_up';
    if (nextStatus === 'delivered' || nextStatus === 'completed') nextDeliveryStatus = 'delivered';
    if (nextStatus === 'cancelled') nextDeliveryStatus = 'failed';
  }

  if (!pool) {
    const store = getLocalStore(safeBranch);
    const o = store.orders.get(orderId);
    if (!o) throw new Error('سفارش یافت نشد.');
    if (nextStatus === 'cancelled' && o.stockReserved) {
      for (const it of o.items) {
        const inv = store.inventory.get(it.productId);
        if (inv && inv.trackInventory) {
          const releaseQty = roundBaseQty(Number(it.baseEquivalentTotal ?? it.quantity), 3);
          inv.availableQty = roundBaseQty(inv.availableQty + releaseQty, 3);
          inv.reservedQty = roundBaseQty(Math.max(0, inv.reservedQty - releaseQty), 3);
        }
      }
      o.stockReserved = false;
    }
    const prev = o.orderStatus;
    o.orderStatus = nextStatus;
    o.deliveryStatus = nextDeliveryStatus;
    o.updatedAt = nowIso;
    o.events = [
      ...(o.events || []),
      {
        id: `oevt-${crypto.randomUUID()}`,
        orderId,
        eventType: 'status_changed',
        fromStatus: prev,
        toStatus: nextStatus,
        actorType: 'staff',
        actorName,
        note,
        createdAt: nowIso,
      },
    ];
    const deliv = store.deliveries.get(orderId);
    if (deliv) {
      if (nextStatus === 'out_for_delivery') {
        deliv.dispatchedAt = nowIso;
        if (deliv.courierId) {
          const c = store.couriers.get(deliv.courierId);
          if (c) c.availability = 'busy';
        }
      }
      if (nextStatus === 'delivered' || nextStatus === 'completed' || nextStatus === 'cancelled') {
        if (nextStatus !== 'cancelled') deliv.deliveredAt = nowIso;
        if (deliv.courierId) {
          const c = store.couriers.get(deliv.courierId);
          if (c) c.availability = 'available';
        }
      }
    }
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (nextStatus === 'cancelled' && existing.stockReserved) {
        await releaseOrderStockInTx(client, safeBranch, orderId);
      }
      if (nextStatus === 'cancelled' && existing.paymentStatus !== 'paid') {
        await releaseOrderPromoRedemptionsInTx(client, safeBranch, orderId);
      }
      await client.query(
        `UPDATE online_orders
         SET order_status = $2,
             delivery_status = $3,
             stock_reserved = CASE WHEN $2 = 'cancelled' THEN FALSE ELSE stock_reserved END,
             updated_at = NOW()
         WHERE id = $1`,
        [orderId, nextStatus, nextDeliveryStatus]
      );
      if (nextStatus === 'out_for_delivery') {
        await client.query(
          `UPDATE online_deliveries SET dispatched_at = COALESCE(dispatched_at, NOW()) WHERE order_id = $1`,
          [orderId]
        );
        if (existing.delivery?.courierId) {
          await client.query(
            `UPDATE online_couriers SET availability = 'busy', updated_at = NOW() WHERE id = $1`,
            [existing.delivery.courierId]
          );
        }
      }
      if (nextStatus === 'delivered' || nextStatus === 'completed' || nextStatus === 'cancelled') {
        if (nextStatus !== 'cancelled') {
          await client.query(
            `UPDATE online_deliveries SET delivered_at = COALESCE(delivered_at, NOW()) WHERE order_id = $1`,
            [orderId]
          );
        }
        if (existing.delivery?.courierId) {
          await client.query(
            `UPDATE online_couriers SET availability = 'available', updated_at = NOW() WHERE id = $1`,
            [existing.delivery.courierId]
          );
        }
      }
      await insertOrderEventTx(
        client,
        orderId,
        'status_changed',
        existing.orderStatus,
        nextStatus,
        'staff',
        actorName,
        note
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  if (nextStatus === 'cancelled' && existing.paymentStatus !== 'paid') {
    await releaseWalletReservationForOrder({
      branchId: safeBranch,
      orderId,
      actorName,
      reason: `آزادسازی اعتبار رزروشده به دلیل لغو سفارش ${existing.publicOrderCode}`,
    }).catch(() => {});
  } else if (nextStatus === 'cancelled' && existing.paymentStatus === 'paid') {
    await clawbackCashbackForReturn({
      branchId: safeBranch,
      sourceOrderId: orderId,
      clawbackKey: `online_cancel:${orderId}`,
      returnRatio: 1,
      channel: 'online',
      actorName,
      reason: `بازپس‌گیری کش‌بک بابت لغو سفارش پرداخت‌شده ${existing.publicOrderCode}`,
    }).catch(() => {});
  }

  const updated = (await getOnlineOrderDetail(safeBranch, orderId))!;
  if (nextStatus === 'cancelled') {
    syncOnlineOrderToUnifiedPosInvoice(safeBranch, updated, { forceVoid: true }).catch(() => {});
  }

  // Trigger matching transactional SMS automatically (non-blocking)
  const eventMap: Partial<Record<OnlineOrderStatus, SmsTemplateRecord['eventKey']>> = {
    confirmed: 'order_confirmed',
    preparing: 'order_preparing',
    ready: updated.fulfillmentType === 'pickup' ? 'order_ready_pickup' : undefined,
    out_for_delivery: 'order_out_for_delivery',
    delivered: 'order_delivered',
    cancelled: 'order_cancelled',
  };
  const smsEvent = eventMap[nextStatus];
  if (smsEvent) {
    triggerOrderTransactionalSms(safeBranch, updated, smsEvent, '').catch(() => {});
  }

  return updated;
}

export async function deleteOnlineOrder(
  branchId: string,
  orderId: string
): Promise<{
  id: string;
  publicOrderCode: string;
  customerName: string;
  totalRial: number;
  orderStatus: OnlineOrderStatus;
  paymentStatus: OnlinePaymentStatus;
  restoredStock: boolean;
}> {
  const safeOrderId = String(orderId || '').trim();
  if (!safeOrderId) {
    throw new Error('شناسه سفارش نامعتبر است.');
  }

  const { pool, branchId: safeBranch } = await getReadyPool(branchId);

  if (!pool) {
    const store = getLocalStore(safeBranch);
    const existing = store.orders.get(safeOrderId);
    if (!existing || existing.branchId !== safeBranch) {
      throw new Error('سفارش مورد نظر یافت نشد.');
    }

    let restoredStock = false;
    if (existing.stockReserved) {
      for (const it of existing.items) {
        const inv = store.inventory.get(it.productId);
        if (inv && inv.trackInventory) {
          const releaseQty = roundBaseQty(Number(it.baseEquivalentTotal ?? it.quantity), 3);
          inv.availableQty = roundBaseQty(inv.availableQty + releaseQty, 3);
          inv.reservedQty = roundBaseQty(Math.max(0, inv.reservedQty - releaseQty), 3);
          restoredStock = true;
        }
      }
    }

    const deliv = store.deliveries.get(safeOrderId);
    const assignedCourierId = deliv?.courierId;

    if (existing.paymentStatus !== 'paid') {
      await releaseWalletReservationForOrder({
        branchId: safeBranch,
        orderId: safeOrderId,
        actorName: 'staff',
        reason: `آزادسازی اعتبار رزروشده به دلیل حذف سفارش ${existing.publicOrderCode}`,
      }).catch(() => {});
    }

    store.orders.delete(safeOrderId);
    store.deliveries.delete(safeOrderId);
    for (const [txId, tx] of store.payments.entries()) {
      if (tx.orderId === safeOrderId) {
        store.payments.delete(txId);
      }
    }

    if (assignedCourierId) {
      const hasOtherActiveTrip = Array.from(store.orders.values()).some((o) => {
        if (o.orderStatus !== 'out_for_delivery') return false;
        const d = store.deliveries.get(o.id);
        return d?.courierId === assignedCourierId;
      });
      if (!hasOtherActiveTrip) {
        const courier = store.couriers.get(assignedCourierId);
        if (courier && courier.availability === 'busy') {
          courier.availability = 'available';
        }
      }
    }

    return {
      id: existing.id,
      publicOrderCode: existing.publicOrderCode,
      customerName: existing.customerName,
      totalRial: existing.totalRial,
      orderStatus: existing.orderStatus,
      paymentStatus: existing.paymentStatus,
      restoredStock,
    };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const orderRes = await client.query(
      `SELECT id, public_order_code, customer_name, total_rial, order_status, payment_status, stock_reserved
       FROM online_orders
       WHERE id = $1 AND branch_id = $2
       FOR UPDATE`,
      [safeOrderId, safeBranch]
    );
    if (orderRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw new Error('سفارش مورد نظر در این شعبه یافت نشد.');
    }

    const row = orderRes.rows[0];
    const delivRes = await client.query(
      `SELECT courier_id FROM online_deliveries WHERE order_id = $1 LIMIT 1`,
      [safeOrderId]
    );
    const assignedCourierId: string | null = delivRes.rows[0]?.courier_id || null;

    let restoredStock = false;
    if (row.stock_reserved) {
      await releaseOrderStockInTx(client, safeBranch, safeOrderId);
      restoredStock = true;
    }

    if (String(row.payment_status) !== 'paid') {
      await releaseWalletReservationForOrder({
        branchId: safeBranch,
        orderId: safeOrderId,
        actorName: 'staff',
        reason: `آزادسازی اعتبار رزروشده به دلیل حذف سفارش ${row.public_order_code}`,
        pgClient: client,
      }).catch(() => {});
    }

    await client.query(
      `DELETE FROM online_orders WHERE id = $1 AND branch_id = $2`,
      [safeOrderId, safeBranch]
    );

    if (assignedCourierId) {
      const otherActiveRes = await client.query(
        `SELECT 1
         FROM online_deliveries d
         INNER JOIN online_orders o ON o.id = d.order_id
         WHERE d.courier_id = $1 AND o.branch_id = $2 AND o.order_status = 'out_for_delivery'
         LIMIT 1`,
        [assignedCourierId, safeBranch]
      );
      if (otherActiveRes.rows.length === 0) {
        await client.query(
          `UPDATE online_couriers
           SET availability = 'available', updated_at = NOW()
           WHERE id = $1 AND branch_id = $2 AND availability = 'busy'`,
          [assignedCourierId, safeBranch]
        );
      }
    }

    await client.query('COMMIT');

    return {
      id: String(row.id),
      publicOrderCode: String(row.public_order_code),
      customerName: String(row.customer_name || ''),
      totalRial: toSafeIntegerRial(row.total_rial),
      orderStatus: String(row.order_status) as OnlineOrderStatus,
      paymentStatus: String(row.payment_status) as OnlinePaymentStatus,
      restoredStock,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function assignOnlineOrderDelivery(
  branchId: string,
  orderId: string,
  input: {
    courierId?: string;
    courierName?: string;
    courierPhone?: string;
    courierWageRial?: number;
    courierTipRial?: number;
    deliveryNote?: string;
    markOutForDelivery?: boolean;
  },
  actorName: string
): Promise<OnlineOrderRecord> {
  const existing = await getOnlineOrderDetail(branchId, orderId);
  if (!existing) throw new Error('سفارش یافت نشد.');
  if (existing.fulfillmentType !== 'delivery') {
    throw new Error('این سفارش از نوع تحویل حضوری است و نیازی به تخصیص پیک ندارد.');
  }

  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const nowIso = new Date().toISOString();

  let courierId = input.courierId ? String(input.courierId).trim() : undefined;
  let courierName = String(input.courierName || '').trim().slice(0, 100);
  let courierPhone = normalizeIranianMobile(input.courierPhone || '');
  let computedWageRial =
    input.courierWageRial !== undefined && Number.isFinite(Number(input.courierWageRial))
      ? toSafeIntegerRial(input.courierWageRial)
      : undefined;
  const courierTipRial =
    input.courierTipRial !== undefined ? toSafeIntegerRial(input.courierTipRial) : existing.delivery?.courierTipRial || 0;

  // Lookup registered courier if courierId provided
  if (courierId) {
    let matchedCourier: OnlineCourierRecord | null = null;
    if (!pool) {
      matchedCourier = getLocalStore(safeBranch).couriers.get(courierId) || null;
    } else {
      const cRes = await pool.query(
        `SELECT * FROM online_couriers WHERE id = $1 AND branch_id = $2 LIMIT 1`,
        [courierId, safeBranch]
      );
      if (cRes.rows[0]) {
        const cr = cRes.rows[0];
        matchedCourier = {
          id: String(cr.id),
          branchId: String(cr.branch_id),
          fullName: String(cr.full_name),
          mobile: String(cr.mobile),
          nationalId: String(cr.national_id || ''),
          vehicleType: cr.vehicle_type,
          vehiclePlate: String(cr.vehicle_plate || ''),
          employmentType: cr.employment_type,
          payModel: cr.pay_model,
          fixedTripWageRial: Number(cr.fixed_trip_wage_rial || 0),
          commissionPercent: Number(cr.commission_percent || 80),
          perKmWageRial: Number(cr.per_km_wage_rial || 0),
          baseMonthlySalaryRial: Number(cr.base_monthly_salary_rial || 0),
          bankName: String(cr.bank_name || ''),
          bankCardNo: String(cr.bank_card_no || ''),
          bankIban: String(cr.bank_iban || ''),
          availability: cr.availability,
          isActive: Boolean(cr.is_active),
          notes: String(cr.notes || ''),
          createdAt: new Date(cr.created_at).toISOString(),
          updatedAt: new Date(cr.updated_at).toISOString(),
        };
      }
    }
    if (matchedCourier) {
      courierName = matchedCourier.fullName;
      courierPhone = matchedCourier.mobile;
      if (computedWageRial === undefined) {
        computedWageRial = calculateCourierTripWage(
          matchedCourier,
          existing.deliveryFeeRial,
          existing.deliveryDistanceKm
        );
      }
    }
  }

  if (!courierName) throw new Error('لطفاً پیک را انتخاب کرده یا نام پیک را وارد کنید.');
  const finalWageRial = computedWageRial ?? existing.delivery?.courierWageRial ?? 0;
  const codExpectedRial =
    existing.paymentMethod === 'pos_on_delivery' && existing.paymentStatus !== 'paid'
      ? existing.totalRial
      : existing.delivery?.codExpectedRial || 0;

  if (!pool) {
    const store = getLocalStore(safeBranch);
    const deliv = store.deliveries.get(orderId) || {
      orderId,
      branchId: safeBranch,
      courierName: '',
      courierPhone: '',
      zoneName: existing.deliveryZoneName || '',
      feeRial: existing.deliveryFeeRial,
      distanceKm: existing.deliveryDistanceKm ?? null,
      customerLat: existing.customerLat ?? null,
      customerLng: existing.customerLng ?? null,
      courierWageRial: 0,
      courierTipRial: 0,
      codExpectedRial,
      codCollectedRial: 0,
      codMethod: codExpectedRial > 0 ? 'pos' : undefined,
      codSettled: false,
      wageSettled: false,
    };
    deliv.courierId = courierId;
    deliv.courierName = courierName;
    deliv.courierPhone = courierPhone;
    deliv.courierWageRial = finalWageRial;
    deliv.courierTipRial = courierTipRial;
    deliv.codExpectedRial = codExpectedRial;
    deliv.deliveryNote = String(input.deliveryNote || '').trim().slice(0, 250);
    deliv.assignedAt = deliv.assignedAt || nowIso;
    if (input.markOutForDelivery) deliv.dispatchedAt = nowIso;
    store.deliveries.set(orderId, deliv);

    if (courierId && input.markOutForDelivery) {
      const c = store.couriers.get(courierId);
      if (c) c.availability = 'busy';
    }

    const o = store.orders.get(orderId);
    if (o) {
      o.deliveryStatus = input.markOutForDelivery ? 'picked_up' : 'assigned';
      if (input.markOutForDelivery && canTransitionOrderStatus(o.orderStatus, 'out_for_delivery')) {
        o.orderStatus = 'out_for_delivery';
      }
      o.updatedAt = nowIso;
    }
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO online_deliveries (
           order_id, branch_id, courier_id, courier_name, courier_phone,
           zone_id, zone_name, fee_rial, distance_km, customer_lat, customer_lng,
           courier_wage_rial, courier_tip_rial, cod_expected_rial, cod_method,
           assigned_at, dispatched_at, delivery_note
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW(),$16,$17)
         ON CONFLICT (order_id) DO UPDATE SET
           courier_id = EXCLUDED.courier_id,
           courier_name = EXCLUDED.courier_name,
           courier_phone = EXCLUDED.courier_phone,
           courier_wage_rial = EXCLUDED.courier_wage_rial,
           courier_tip_rial = EXCLUDED.courier_tip_rial,
           cod_expected_rial = EXCLUDED.cod_expected_rial,
           assigned_at = COALESCE(online_deliveries.assigned_at, NOW()),
           dispatched_at = COALESCE(EXCLUDED.dispatched_at, online_deliveries.dispatched_at),
           delivery_note = EXCLUDED.delivery_note`,
        [
          orderId,
          safeBranch,
          courierId || null,
          courierName,
          courierPhone,
          existing.deliveryZoneId || null,
          existing.deliveryZoneName || '',
          existing.deliveryFeeRial,
          existing.deliveryDistanceKm ?? null,
          existing.customerLat ?? null,
          existing.customerLng ?? null,
          finalWageRial,
          courierTipRial,
          codExpectedRial,
          codExpectedRial > 0 ? 'pos' : null,
          input.markOutForDelivery ? nowIso : null,
          String(input.deliveryNote || '').trim().slice(0, 250) || null,
        ]
      );

      if (courierId && input.markOutForDelivery) {
        await client.query(
          `UPDATE online_couriers SET availability = 'busy', updated_at = NOW() WHERE id = $1`,
          [courierId]
        );
      }

      await client.query(
        `UPDATE online_orders
         SET delivery_status = $2,
             order_status = CASE WHEN $3 AND order_status IN ('confirmed','preparing','ready') THEN 'out_for_delivery' ELSE order_status END,
             updated_at = NOW()
         WHERE id = $1`,
        [orderId, input.markOutForDelivery ? 'picked_up' : 'assigned', Boolean(input.markOutForDelivery)]
      );

      await insertOrderEventTx(
        client,
        orderId,
        'courier_assigned',
        existing.orderStatus,
        input.markOutForDelivery ? 'out_for_delivery' : existing.orderStatus,
        'staff',
        actorName,
        `تخصیص پیک: ${courierName}${courierPhone ? ` (${courierPhone})` : ''} — دستمزد: ${formatMoneyFa(finalWageRial, 'toman')}`
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  const updated = (await getOnlineOrderDetail(safeBranch, orderId))!;
  if (input.markOutForDelivery) {
    triggerOrderTransactionalSms(safeBranch, updated, 'order_out_for_delivery', '').catch(() => {});
  }
  return updated;
}

export async function confirmPosOrInPersonPayment(
  branchId: string,
  orderId: string,
  input: {
    posTerminalId?: string;
    posTerminalName?: string;
    posRrn?: string;
    paymentChannel: 'pos' | 'cash';
    note?: string;
  },
  actorName: string
): Promise<OnlineOrderRecord> {
  const existing = await getOnlineOrderDetail(branchId, orderId);
  if (!existing) throw new Error('سفارش یافت نشد.');
  if (existing.paymentStatus === 'paid') {
    throw new Error('پرداخت این سفارش قبلاً تأیید شده است.');
  }
  if (existing.orderStatus === 'cancelled') {
    throw new Error('امکان ثبت پرداخت برای سفارش لغوشده وجود ندارد.');
  }
  if (input.paymentChannel === 'pos' && !String(input.posRrn || '').trim()) {
    throw new Error('لطفاً شماره پیگیری / مرجع تراکنش کارت‌خوان (RRN) را وارد کنید.');
  }

  const treasuryReceiptId = await createLinkedTreasuryReceipt(branchId, existing, {
    paymentMethod: input.paymentChannel === 'pos' ? 'pos' : 'cash',
    posTerminalId: input.posTerminalId,
    posTrackingNo: input.posRrn?.trim(),
    registeredBy: actorName,
  });

  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const txId = `ptx-pos-${crypto.randomUUID()}`;
  const nowIso = new Date().toISOString();

  if (!pool) {
    const store = getLocalStore(safeBranch);
    store.payments.set(txId, {
      id: txId,
      orderId,
      branchId: safeBranch,
      method: input.paymentChannel === 'pos' ? 'pos_on_delivery' : 'cash_pickup',
      gatewayProvider: null,
      amountRial: existing.totalRial,
      gatewayCurrency: 'IRR',
      status: 'verified',
      posTerminalId: input.posTerminalId,
      posTerminalName: input.posTerminalName,
      posRrn: input.posRrn?.trim(),
      treasuryReceiptId,
      confirmedBy: actorName,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const o = store.orders.get(orderId);
    if (o) {
      o.paymentStatus = 'paid';
      o.updatedAt = nowIso;
      o.events = [
        ...(o.events || []),
        {
          id: `oevt-${crypto.randomUUID()}`,
          orderId,
          eventType: 'pos_payment_confirmed',
          actorType: 'staff',
          actorName,
          note:
            input.paymentChannel === 'pos'
              ? `تأیید پرداخت کارت‌خوان (مرجع: ${input.posRrn}) توسط ${actorName}`
              : `تأیید پرداخت نقدی/حضوری توسط ${actorName}`,
          createdAt: nowIso,
        },
      ];
    }
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO online_payment_transactions (
           id, order_id, branch_id, method, gateway_provider, amount_rial, gateway_currency,
           status, pos_terminal_id, pos_terminal_name, pos_rrn, treasury_receipt_id, confirmed_by
         ) VALUES ($1,$2,$3,$4,NULL,$5,'IRR','verified',$6,$7,$8,$9,$10)`,
        [
          txId,
          orderId,
          safeBranch,
          input.paymentChannel === 'pos' ? 'pos_on_delivery' : 'cash_pickup',
          existing.totalRial,
          input.posTerminalId || null,
          input.posTerminalName || null,
          input.posRrn?.trim() || null,
          treasuryReceiptId || null,
          actorName,
        ]
      );
      await client.query(
        `UPDATE online_orders SET payment_status = 'paid', updated_at = NOW() WHERE id = $1`,
        [orderId]
      );
      await insertOrderEventTx(
        client,
        orderId,
        'pos_payment_confirmed',
        existing.paymentStatus,
        'paid',
        'staff',
        actorName,
        input.note ||
          (input.paymentChannel === 'pos'
            ? `تأیید کارت‌خوان - مرجع: ${input.posRrn} ${input.posTerminalName ? `(${input.posTerminalName})` : ''}`
            : 'تأیید پرداخت حضوری در صندوق'),
        { posTerminalId: input.posTerminalId, posRrn: input.posRrn, treasuryReceiptId }
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  const paidOrderDetail = await getOnlineOrderDetail(safeBranch, orderId).catch(() => null);
  if (paidOrderDetail) {
    syncOnlineOrderToUnifiedPosInvoice(safeBranch, paidOrderDetail, {
      treasuryReceiptId: treasuryReceiptId || null,
    }).catch(() => {});
  }

  // Finalize any wallet reservation & grant idempotent cashback after POS/in-person confirmation
  await commitWalletReservationForOrder({
    branchId: safeBranch,
    orderId,
    actorName,
  }).catch(() => {});

  const posCbAward = await awardOrderCashbackIfEligible({
    branchId: safeBranch,
    sourceOrderId: existing.id,
    sourceOrderCode: existing.publicOrderCode,
    sourceChannel: 'online',
    customerMobile: existing.customerMobile,
    customerName: existing.customerName,
    paymentConfirmed: true,
    lines: existing.items.map((it) => ({
      productId: it.productId,
      netLineRial: toSafeIntegerRial(it.lineBaseTotalRial ?? (it.unitPriceRial + it.optionsDeltaRial) * it.quantity),
    })),
    orderProductsSubtotalRial: existing.subtotalRial,
    promoDiscountRial: existing.discountRial,
    grossOrderTotalRial:
      existing.grossTotalRial && existing.grossTotalRial > 0
        ? existing.grossTotalRial
        : existing.totalRial + (existing.walletCreditUsedRial || 0),
    walletCreditUsedRial: existing.walletCreditUsedRial || 0,
    orderTimestamp: new Date(existing.createdAt),
    actorName,
  }).catch(() => null);

  if (!pool && posCbAward?.grant) {
    const localOrder = getLocalStore(safeBranch).orders.get(orderId);
    if (localOrder) {
      localOrder.cashbackCampaignId = posCbAward.grant.campaignId;
      localOrder.cashbackCampaignName = posCbAward.grant.campaignName;
      localOrder.cashbackRewardRial = posCbAward.grant.initialRial;
      localOrder.cashbackExpiresAt = posCbAward.grant.expiresAt;
      localOrder.cashbackAwardedAt = posCbAward.grant.grantedAt;
    }
  }

  const updated = (await getOnlineOrderDetail(safeBranch, orderId))!;
  triggerOrderTransactionalSms(safeBranch, updated, 'payment_verified', '').catch(() => {});
  return updated;
}

export async function linkOnlineOrderToProductionOrder(
  branchId: string,
  orderId: string,
  actorName: string
): Promise<{ order: OnlineOrderRecord; productionOrderId: string }> {
  const existing = await getOnlineOrderDetail(branchId, orderId);
  if (!existing) throw new Error('سفارش یافت نشد.');
  if (existing.linkedProductionOrderId) {
    return { order: existing, productionOrderId: existing.linkedProductionOrderId };
  }

  const productionOrderId = `cpo-onl-${crypto.randomUUID().slice(0, 8)}`;

  if (isPostgresModeActive()) {
    const systemActor = {
      id: 'system-online-store',
      username: actorName,
      fullName: actorName,
      name: actorName,
      role: 'مدیر ارشد',
      permissions: ['*'],
      allowedBranches: ['*'],
      is2FA: false,
      isActive: true,
    };
    const loaded = await loadCollectionsFromPg(systemActor, ['periods', 'customerProductionOrders'], branchId);
    const periods = Array.isArray(loaded.collections.periods) ? (loaded.collections.periods as any[]) : [];
    const activePeriodId = resolveTargetPeriodId(periods, undefined, existing.createdAt || undefined);

    const now = new Date();
    const jalaliDate = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(now)
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));

    const cpoRecord = {
      id: productionOrderId,
      periodId: activePeriodId,
      orderNumber: existing.publicOrderCode,
      orderDate: jalaliDate,
      deliveryDate: jalaliDate,
      deliveryTime: existing.requestedSlot || '',
      customerId: existing.customerId || '',
      customerName: existing.customerName,
      customerPhone: existing.customerMobile,
      deliveryType: existing.fulfillmentType,
      deliveryAddress: existing.deliveryAddress || '',
      totalAmount: existing.totalRial,
      prepaymentAmount: existing.paymentStatus === 'paid' ? existing.totalRial : 0,
      remainingAmount: existing.paymentStatus === 'paid' ? 0 : existing.totalRial,
      status: 'confirmed',
      notes: `ارجاع‌شده از سفارش آنلاین ${existing.publicOrderCode}${existing.deliveryNotes ? ` - ${existing.deliveryNotes}` : ''}`,
      registeredBy: actorName,
      createdAt: now.toISOString(),
      items: existing.items.map((it, idx) => {
        const baseTotal = roundBaseQty(Number(it.baseEquivalentTotal ?? it.quantity), 3);
        const noteParts = [
          it.saleTypeTitle ? `نوع فروش: ${it.saleTypeTitle} (تعداد خرید: ${it.quantity})` : '',
          it.packagingTitle ? `بسته‌بندی: ${it.packagingTitle}` : '',
          it.saleTypeTitle ? `معادل تولید: ${formatBaseQtyFa(baseTotal, it.unit)}` : '',
          ...it.selectedOptions.map((o) => `${o.groupTitle}: ${o.choiceLabel}`),
          it.itemNote,
        ].filter(Boolean);
        return {
          id: `cpoi-${idx + 1}`,
          productId: it.productId,
          productName: it.productName,
          quantity: baseTotal,
          unit: it.unit,
          unitPrice: it.baseUnitPriceRial || it.unitPriceRial,
          totalPrice: it.lineTotalRial,
          itemStatus: 'pending',
          notes: noteParts.join(' | '),
        };
      }),
    };

    await syncCollectionsDeltaToPg(
      systemActor,
      {},
      loaded.versions,
      undefined,
      {
        customerProductionOrders: {
          upserts: [{ id: productionOrderId, data: cpoRecord }],
          deletes: [],
        },
      },
      branchId
    );
  }

  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    const o = getLocalStore(safeBranch).orders.get(orderId);
    if (o) o.linkedProductionOrderId = productionOrderId;
  } else {
    await pool.query(
      `UPDATE online_orders SET linked_production_order_id = $2, updated_at = NOW() WHERE id = $1`,
      [orderId, productionOrderId]
    );
  }

  const updated = (await getOnlineOrderDetail(safeBranch, orderId))!;
  return { order: updated, productionOrderId };
}

// ---------------------------------------------------------------------------
// 9. Professional 80mm Thermal Prints: Receipt, Workshop Ticket & Courier Slip
// ---------------------------------------------------------------------------

export type OnlineOrderPrintKind = 'receipt' | 'workshop' | 'courier';

export interface OnlineOrderPrintMeta {
  branchName: string;
  currencyMode?: CurrencyDisplayMode;
  branchPhone?: string;
  branchAddress?: string;
  trackingUrl?: string;
  qrDataUrl?: string;
  mapQrDataUrl?: string;
}

function formatOrderDateTimeFa(iso?: string): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return toFaDigits(iso);
    const formatted = d.toLocaleString('fa-IR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    return toFaDigits(formatted);
  } catch {
    return toFaDigits(iso);
  }
}

function wrapThermal80Document(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;600;700;800;900&display=swap" rel="stylesheet">
  <style>
    @page { size: 72mm auto; margin: 0mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    html, body {
      width: 72mm;
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      font-family: 'Vazirmatn', Tahoma, Arial, sans-serif;
      direction: rtl;
      text-align: right;
      font-size: 10px;
      line-height: 1.42;
      font-feature-settings: "tnum";
    }
    .t-wrap { width: 68mm; margin: 0 auto; padding: 2.5mm 0 4.5mm 0; }
    .t-center { text-align: center; }
    .t-left { text-align: left; }
    .t-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; direction: ltr; unicode-bidi: embed; }
    .t-bar {
      background: #000000;
      color: #ffffff;
      font-weight: 900;
      text-align: center;
      padding: 4px 6px;
      margin: 5px 0;
      border-radius: 3px;
      font-size: 11px;
    }
    .t-box { border: 1.2px solid #000000; border-radius: 4px; padding: 4.5px 6px; margin: 4.5px 0; }
    .t-box-double { border: 2px solid #000000; border-radius: 4px; padding: 5px 6px; margin: 5px 0; }
    .t-box-dashed { border: 1px dashed #000000; border-radius: 4px; padding: 4px 6px; margin: 4.5px 0; }
    .t-divider-solid { border-top: 1.4px solid #000000; margin: 5px 0; }
    .t-divider-double { border-top: 2px solid #000000; margin: 6px 0; }
    .t-divider-dashed { border-top: 1px dashed #000000; margin: 5px 0; }
    .t-kv { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; margin: 2px 0; }
    .t-kv-val { font-weight: 800; text-align: left; }
    table.t-table { width: 100%; border-collapse: collapse; margin: 4px 0; }
    table.t-table th {
      border-top: 1.4px solid #000000;
      border-bottom: 1.4px solid #000000;
      padding: 3.5px 2px;
      font-size: 9px;
      font-weight: 900;
      text-align: right;
    }
    table.t-table td {
      border-bottom: 1px dashed #666666;
      padding: 4px 2px;
      font-size: 9.5px;
      vertical-align: top;
    }
    table.t-table tr:last-child td { border-bottom: 1.4px solid #000000; }
    .t-badge {
      display: inline-block;
      border: 1.2px solid #000000;
      border-radius: 3px;
      padding: 1px 5px;
      font-size: 8.8px;
      font-weight: 900;
    }
    .t-badge-dark {
      display: inline-block;
      background: #000000;
      color: #ffffff;
      border-radius: 3px;
      padding: 1.5px 6px;
      font-size: 9px;
      font-weight: 900;
    }
    .t-qr { display: block; margin: 4px auto 2px; width: 92px; height: 92px; image-rendering: pixelated; }
    .t-avoid-break { page-break-inside: avoid; break-inside: avoid; }
  </style>
</head>
<body>
  <div class="t-wrap">${bodyHtml}</div>
</body>
</html>`;
}

export function buildOnlineOrderReceiptBodyHtml(
  order: OnlineOrderRecord,
  meta: OnlineOrderPrintMeta
): string {
  const currencyMode: CurrencyDisplayMode = meta.currencyMode || 'toman';
  const currencyUnit = currencyMode === 'toman' ? 'تومان' : 'ریال';
  const createdFa = formatOrderDateTimeFa(order.createdAt);
  const totalItemsQty = order.items.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0);
  const isPaid = order.paymentStatus === 'paid';

  const rowsHtml = order.items
    .map((it, idx) => {
      const saleTypeLine = it.saleTypeTitle
        ? `<div style="font-size:8.4px;font-weight:700;">نوع فروش: ${escapeHtml(it.saleTypeTitle)}${
            it.baseEquivalentTotal !== undefined
              ? ` (${escapeHtml(formatBaseQtyFa(it.baseEquivalentTotal, it.unit))})`
              : ''
          }</div>`
        : '';
      const pkgLine =
        it.packagingTitle || (it.packagingTotalRial && it.packagingTotalRial > 0)
          ? `<div style="font-size:8.4px;">بسته‌بندی: ${escapeHtml(it.packagingTitle || 'استاندارد')}${
              it.packagingTotalRial && it.packagingTotalRial > 0
                ? ` (+${escapeHtml(formatMoneyFa(it.packagingTotalRial, currencyMode))})`
                : ' (رایگان)'
            }</div>`
          : '';
      const opts = it.selectedOptions.length
        ? `<div style="font-size:8.4px;">${it.selectedOptions
            .map((o) => `${escapeHtml(o.groupTitle)}: ${escapeHtml(o.choiceLabel)}`)
            .join(' • ')}</div>`
        : '';
      const note = it.itemNote
        ? `<div style="font-size:8.4px;font-weight:800;">▸ ${escapeHtml(it.itemNote)}</div>`
        : '';
      const lineBase = it.lineBaseTotalRial ?? Math.max(0, it.lineTotalRial - (it.packagingTotalRial || 0));

      return `
        <tr>
          <td style="text-align:center;width:14px;font-weight:800;">${toFaDigits(idx + 1)}</td>
          <td>
            <div style="font-weight:900;font-size:10px;line-height:1.35;">${escapeHtml(it.productName)}</div>
            ${saleTypeLine}${pkgLine}${opts}${note}
          </td>
          <td style="text-align:center;font-weight:900;font-size:10.5px;white-space:nowrap;">${toFaDigits(it.quantity)}</td>
          <td style="text-align:left;font-weight:800;white-space:nowrap;">
            <div>${escapeHtml(formatMoneyFa(it.lineTotalRial, currencyMode, false))}</div>
            ${
              it.packagingTotalRial && it.packagingTotalRial > 0
                ? `<div style="font-size:7.8px;font-weight:600;">پایه: ${escapeHtml(formatMoneyFa(lineBase, currencyMode, false))}</div>`
                : ''
            }
          </td>
        </tr>`;
    })
    .join('');

  return `
    <div class="t-center">
      <div style="font-size:15px;font-weight:900;letter-spacing:0.6px;">گاتان · GATTAN</div>
      <div style="font-size:9.8px;font-weight:800;margin-top:1px;">${escapeHtml(meta.branchName || 'نان، شیرینی، فینگرفود و کافه گاتان')}</div>
      ${meta.branchPhone ? `<div style="font-size:8.8px;margin-top:1px;">تلفن شعبه: <strong class="t-mono">${escapeHtml(toFaDigits(meta.branchPhone))}</strong></div>` : ''}
      ${meta.branchAddress ? `<div style="font-size:8.2px;margin-top:1px;">${escapeHtml(meta.branchAddress)}</div>` : ''}
    </div>

    <div class="t-bar" style="font-size:11px;">رسید رسمی سفارش آنلاین</div>

    <div class="t-box-double t-center" style="padding:4px 6px;">
      <div style="font-size:8.5px;font-weight:700;">کد پیگیری سفارش</div>
      <div class="t-mono" style="font-size:15px;font-weight:900;letter-spacing:0.8px;margin-top:1px;">${escapeHtml(order.publicOrderCode)}</div>
      <div style="font-size:8.5px;margin-top:2px;">ثبت سفارش: <strong>${escapeHtml(createdFa)}</strong></div>
    </div>

    <div class="t-box" style="font-size:9.3px;">
      <div class="t-kv"><span>مشتری:</span><span class="t-kv-val">${escapeHtml(order.customerName)}</span></div>
      <div class="t-kv"><span>موبایل:</span><span class="t-kv-val t-mono">${escapeHtml(toFaDigits(order.customerMobile))}</span></div>
      <div class="t-kv">
        <span>روش تحویل:</span>
        <span class="t-kv-val">${order.fulfillmentType === 'delivery' ? 'ارسال با پیک' : 'تحویل حضوری'}</span>
      </div>
      ${order.requestedSlot ? `<div class="t-kv"><span>بازه تحویل:</span><span class="t-kv-val">${escapeHtml(toFaDigits(order.requestedSlot))}</span></div>` : ''}
      ${order.deliveryZoneName ? `<div class="t-kv"><span>محدوده:</span><span class="t-kv-val">${escapeHtml(order.deliveryZoneName)}</span></div>` : ''}
      ${order.deliveryAddress ? `<div style="margin-top:3px;padding-top:3px;border-top:1px dashed #666;font-size:8.9px;"><strong>آدرس:</strong> ${escapeHtml(order.deliveryAddress)}</div>` : ''}
      <div class="t-kv" style="margin-top:3px;padding-top:3px;border-top:1px dashed #666;">
        <span>پرداخت (${escapeHtml(PAYMENT_METHOD_LABELS[order.paymentMethod])}):</span>
        <span class="${isPaid ? 't-badge-dark' : 't-badge'}">${escapeHtml(PAYMENT_STATUS_LABELS[order.paymentStatus])}</span>
      </div>
    </div>

    <table class="t-table">
      <thead>
        <tr>
          <th style="text-align:center;width:14px;">#</th>
          <th>شرح محصول</th>
          <th style="text-align:center;">تعداد</th>
          <th style="text-align:left;">مبلغ (${currencyUnit})</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    <div class="t-box" style="font-size:9.5px;">
      <div class="t-kv"><span>تعداد کل اقلام:</span><span class="t-kv-val">${toFaDigits(order.items.length)} ردیف (${toFaDigits(totalItemsQty)} عدد)</span></div>
      <div class="t-kv"><span>جمع پایه اقلام:</span><span class="t-kv-val">${escapeHtml(formatMoneyFa(order.subtotalRial, currencyMode))}</span></div>
      ${order.packagingFeeRial > 0 ? `<div class="t-kv"><span>هزینه بسته‌بندی:</span><span class="t-kv-val">${escapeHtml(formatMoneyFa(order.packagingFeeRial, currencyMode))}</span></div>` : ''}
      ${order.deliveryFeeRial > 0 ? `<div class="t-kv"><span>هزینه ارسال پیک:</span><span class="t-kv-val">${escapeHtml(formatMoneyFa(order.deliveryFeeRial, currencyMode))}</span></div>` : ''}
      ${
        order.discountRial > 0
          ? `<div class="t-kv"><span>تخفیف${order.promoCode ? ` (کد ${escapeHtml(order.promoCode)})` : ''}:</span><span class="t-kv-val">− ${escapeHtml(formatMoneyFa(order.discountRial, currencyMode))}</span></div>`
          : ''
      }
      <div class="t-divider-double" style="margin:4px 0;"></div>
      <div class="t-kv" style="font-size:12px;font-weight:900;">
        <span>${isPaid ? 'جمع کل (پرداخت‌شده):' : 'مبلغ قابل پرداخت:'}</span>
        <span>${escapeHtml(formatMoneyFa(order.totalRial, currencyMode))}</span>
      </div>
    </div>

    ${
      order.deliveryNotes
        ? `<div class="t-box-dashed" style="font-size:9px;"><strong>یادداشت مشتری:</strong> ${escapeHtml(order.deliveryNotes)}</div>`
        : ''
    }

    ${
      meta.qrDataUrl
        ? `<div class="t-center t-avoid-break" style="margin-top:5px;">
            <img src="${meta.qrDataUrl}" alt="QR" class="t-qr" />
            <div style="font-size:8.4px;font-weight:800;">برای پیگیری لحظه‌ای سفارش اسکن کنید</div>
          </div>`
        : ''
    }

    <div class="t-divider-dashed"></div>
    <div class="t-center" style="font-size:8.8px;font-weight:800;">
      از همراهی و اعتماد شما به گاتان سپاسگزاریم ✦
    </div>
    <div class="t-center" style="font-size:7.8px;margin-top:2px;">
      نوش جان! تازه پخته‌شده در کارگاه اختصاصی گاتان
    </div>
  `;
}

export function buildOnlineOrderWorkshopBodyHtml(
  order: OnlineOrderRecord,
  meta: OnlineOrderPrintMeta
): string {
  const createdFa = formatOrderDateTimeFa(order.createdAt);
  const totalQty = order.items.reduce((s, i) => s + (Number(i.quantity) || 0), 0);

  const itemsHtml = order.items
    .map((it, idx) => {
      const baseTotal = roundBaseQty(Number(it.baseEquivalentTotal ?? it.quantity), 3);
      return `
        <div class="t-avoid-break" style="padding:5px 0;border-bottom:1.2px dashed #000;">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:5px;">
            <div style="font-size:11.5px;font-weight:900;line-height:1.35;">
              ☐ ${toFaDigits(idx + 1)}. ${escapeHtml(it.productName)}
            </div>
            <div class="t-badge-dark" style="font-size:12px;white-space:nowrap;flex-shrink:0;">
              × ${toFaDigits(it.quantity)}
            </div>
          </div>
          ${
            it.saleTypeTitle
              ? `<div style="font-size:9.3px;font-weight:800;margin-top:2px;">نوع فروش: ${escapeHtml(it.saleTypeTitle)}</div>`
              : ''
          }
          <div style="font-size:9px;margin-top:1.5px;">
            معادل پایه تولید: <strong>${escapeHtml(formatBaseQtyFa(baseTotal, it.unit))}</strong>
          </div>
          ${
            it.packagingTitle
              ? `<div class="t-box-dashed" style="margin:3px 0 1px;padding:2.5px 5px;font-size:9.3px;font-weight:900;">بسته‌بندی: ${escapeHtml(it.packagingTitle)}</div>`
              : ''
          }
          ${
            it.selectedOptions.length
              ? `<div style="font-size:9.2px;font-weight:700;margin-top:2px;">${it.selectedOptions
                  .map((o) => `▸ ${escapeHtml(o.groupTitle)}: ${escapeHtml(o.choiceLabel)}`)
                  .join('<br/>')}</div>`
              : ''
          }
          ${
            it.itemNote
              ? `<div class="t-box" style="margin:3px 0 0;padding:3px 5px;font-size:9.5px;font-weight:900;">نکته مهم: ${escapeHtml(it.itemNote)}</div>`
              : ''
          }
        </div>`;
    })
    .join('');

  return `
    <div class="t-center">
      <div style="font-size:12px;font-weight:900;">گاتان · ${escapeHtml(meta.branchName || 'شعبه مرکزی')}</div>
    </div>

    <div class="t-bar" style="font-size:12px;padding:5px 6px;">تیکت آماده‌سازی سفارش آنلاین</div>

    <div class="t-box-double t-center">
      <div class="t-mono" style="font-size:17px;font-weight:900;letter-spacing:0.8px;">${escapeHtml(order.publicOrderCode)}</div>
      <div style="margin-top:3px;display:flex;justify-content:center;gap:6px;flex-wrap:wrap;">
        <span class="t-badge-dark">${order.fulfillmentType === 'delivery' ? 'ارسال با پیک' : 'تحویل حضوری'}</span>
        ${order.requestedSlot ? `<span class="t-badge">ساعت تحویل: ${escapeHtml(toFaDigits(order.requestedSlot))}</span>` : ''}
      </div>
      <div style="font-size:8.5px;margin-top:3px;">زمان ثبت: <strong>${escapeHtml(createdFa)}</strong></div>
    </div>

    <div class="t-box" style="font-size:9.3px;">
      <div class="t-kv"><span>مشتری:</span><span class="t-kv-val">${escapeHtml(order.customerName)}</span></div>
      <div class="t-kv"><span>تلفن تماس:</span><span class="t-kv-val t-mono">${escapeHtml(toFaDigits(order.customerMobile))}</span></div>
      <div class="t-kv"><span>تعداد اقلام:</span><span class="t-kv-val">${toFaDigits(order.items.length)} قلم (مجموع ${toFaDigits(totalQty)} عدد)</span></div>
    </div>

    ${
      order.deliveryNotes
        ? `<div class="t-box-double" style="font-size:9.8px;font-weight:900;">⚠ یادداشت سفارش: ${escapeHtml(order.deliveryNotes)}</div>`
        : ''
    }

    <div style="margin-top:4px;border-top:1.5px solid #000;">${itemsHtml}</div>

    <div class="t-box t-avoid-break" style="margin-top:6px;font-size:9.3px;">
      <div style="font-weight:900;text-align:center;">چک‌لیست کنترل کیفیت و تحویل به صندوق</div>
      <div style="display:flex;justify-content:space-around;margin-top:5px;font-weight:800;">
        <span>☐ آماده شد</span>
        <span>☐ بسته‌بندی شد</span>
        <span>☐ تحویل صندوق</span>
      </div>
      <div class="t-kv" style="margin-top:6px;font-size:8.6px;">
        <span>آماده‌ساز: ................</span>
        <span>ساعت تکمیل: ........</span>
      </div>
    </div>
  `;
}

export function buildOnlineOrderCourierBodyHtml(
  order: OnlineOrderRecord,
  meta: OnlineOrderPrintMeta
): string {
  const currencyMode: CurrencyDisplayMode = meta.currencyMode || 'toman';
  const createdFa = formatOrderDateTimeFa(order.createdAt);
  const isPaid = order.paymentStatus === 'paid';
  const totalQty = order.items.reduce((s, i) => s + (Number(i.quantity) || 0), 0);

  const itemsBriefHtml = order.items
    .map(
      (it, idx) => `
        <div class="t-kv" style="font-size:9.2px;border-bottom:1px dashed #888;padding:2.5px 0;">
          <span style="font-weight:800;">${toFaDigits(idx + 1)}. ${escapeHtml(it.productName)}${it.packagingTitle ? ` (${escapeHtml(it.packagingTitle)})` : ''}</span>
          <span class="t-kv-val" style="white-space:nowrap;">× ${toFaDigits(it.quantity)}</span>
        </div>`
    )
    .join('');

  return `
    <div class="t-center">
      <div style="font-size:13.5px;font-weight:900;">گاتان · GATTAN</div>
      <div style="font-size:9px;font-weight:700;">${escapeHtml(meta.branchName || 'شعبه مرکزی گاتان')}${meta.branchPhone ? ` · ${escapeHtml(toFaDigits(meta.branchPhone))}` : ''}</div>
    </div>

    <div class="t-bar" style="font-size:12.5px;padding:5px 6px;">فیش ارسال پیک</div>

    <div class="t-box-double t-center">
      <div class="t-mono" style="font-size:16px;font-weight:900;">${escapeHtml(order.publicOrderCode)}</div>
      <div style="font-size:9.5px;font-weight:800;margin-top:2px;">
        ${order.requestedSlot ? `بازه تحویل: ${escapeHtml(toFaDigits(order.requestedSlot))}` : `زمان ثبت: ${escapeHtml(createdFa)}`}
      </div>
      ${
        order.deliveryDistanceKm
          ? `<div style="font-size:8.6px;margin-top:1px;">مسافت تقریبی: ${toFaDigits(order.deliveryDistanceKm)} کیلومتر${order.deliveryZoneName ? ` • ${escapeHtml(order.deliveryZoneName)}` : ''}</div>`
          : order.deliveryZoneName
          ? `<div style="font-size:8.6px;margin-top:1px;">محدوده: ${escapeHtml(order.deliveryZoneName)}</div>`
          : ''
      }
    </div>

    <div class="t-box-double" style="padding:6px;">
      <div style="font-size:8.5px;font-weight:700;">گیرنده سفارش:</div>
      <div style="font-size:13px;font-weight:900;margin-top:1px;">${escapeHtml(order.customerName)}</div>
      <div class="t-mono" style="font-size:13.5px;font-weight:900;margin-top:2px;letter-spacing:0.5px;">${escapeHtml(toFaDigits(order.customerMobile))}</div>
      <div class="t-divider-dashed" style="margin:4px 0;"></div>
      <div style="font-size:8.5px;font-weight:700;">آدرس دقیق تحویل:</div>
      <div style="font-size:10.5px;font-weight:800;line-height:1.5;margin-top:2px;">
        ${escapeHtml(order.deliveryAddress || 'تحویل حضوری / آدرس ثبت نشده')}
      </div>
      ${
        order.deliveryNotes
          ? `<div class="t-box-dashed" style="margin-top:4px;font-size:9.3px;font-weight:800;">توضیح ارسال: ${escapeHtml(order.deliveryNotes)}</div>`
          : ''
      }
    </div>

    <div class="${isPaid ? 't-box' : 't-box-double'}" style="text-align:center;padding:6px;">
      ${
        isPaid
          ? `<div class="t-badge-dark" style="font-size:10.5px;padding:2.5px 8px;">تسویه‌شده آنلاین — بدون دریافت وجه</div>
             <div style="font-size:8.5px;margin-top:3px;">مبلغ کل سفارش: ${escapeHtml(formatMoneyFa(order.totalRial, currencyMode))}</div>`
          : `<div style="font-size:10px;font-weight:900;">⚠ نیاز به دریافت وجه در محل (${escapeHtml(PAYMENT_METHOD_LABELS[order.paymentMethod])})</div>
             <div style="font-size:14px;font-weight:900;margin-top:3px;">${escapeHtml(formatMoneyFa(order.totalRial, currencyMode))}</div>`
      }
    </div>

    ${
      order.delivery?.courierName
        ? `<div class="t-box" style="font-size:9.2px;">
            <div class="t-kv"><span>پیک اعزامی:</span><span class="t-kv-val">${escapeHtml(order.delivery.courierName)}</span></div>
            ${order.delivery.courierPhone ? `<div class="t-kv"><span>موبایل پیک:</span><span class="t-kv-val t-mono">${escapeHtml(toFaDigits(order.delivery.courierPhone))}</span></div>` : ''}
          </div>`
        : ''
    }

    <div class="t-box" style="font-size:9.2px;">
      <div style="font-weight:900;border-bottom:1px solid #000;padding-bottom:2px;margin-bottom:2px;">
        خلاصه بسته (${toFaDigits(order.items.length)} قلم · ${toFaDigits(totalQty)} عدد)
      </div>
      ${itemsBriefHtml}
    </div>

    ${
      meta.mapQrDataUrl
        ? `<div class="t-center t-avoid-break" style="margin-top:4px;">
            <img src="${meta.mapQrDataUrl}" alt="Map QR" class="t-qr" />
            <div style="font-size:8.5px;font-weight:900;">اسکن برای مسیریابی مستقیم لوکیشن مشتری</div>
          </div>`
        : ''
    }

    <div class="t-box t-avoid-break" style="margin-top:6px;font-size:9px;">
      <div class="t-kv"><span>ساعت خروج از شعبه:</span><span>..............</span></div>
      <div class="t-kv" style="margin-top:4px;"><span>ساعت تحویل به مشتری:</span><span>..............</span></div>
      <div style="margin-top:8px;text-align:center;font-size:8.6px;font-weight:800;">
        امضای تحویل‌گیرنده: .................................
      </div>
    </div>
  `;
}

export function buildOnlineOrderReceiptHtml(
  order: OnlineOrderRecord,
  branchName: string,
  currencyMode: CurrencyDisplayMode = 'toman',
  extraMeta?: Partial<OnlineOrderPrintMeta>
): string {
  const bodyHtml = buildOnlineOrderReceiptBodyHtml(order, {
    branchName,
    currencyMode,
    ...extraMeta,
  });
  return wrapThermal80Document(`رسید سفارش آنلاین ${order.publicOrderCode}`, bodyHtml);
}

export function buildOnlineOrderWorkshopHtml(
  order: OnlineOrderRecord,
  branchName: string,
  extraMeta?: Partial<OnlineOrderPrintMeta>
): string {
  const bodyHtml = buildOnlineOrderWorkshopBodyHtml(order, {
    branchName,
    ...extraMeta,
  });
  return wrapThermal80Document(`تیکت آماده‌سازی سفارش آنلاین ${order.publicOrderCode}`, bodyHtml);
}

export function buildOnlineOrderCourierHtml(
  order: OnlineOrderRecord,
  branchName: string,
  currencyMode: CurrencyDisplayMode = 'toman',
  extraMeta?: Partial<OnlineOrderPrintMeta>
): string {
  const bodyHtml = buildOnlineOrderCourierBodyHtml(order, {
    branchName,
    currencyMode,
    ...extraMeta,
  });
  return wrapThermal80Document(`فیش ارسال پیک ${order.publicOrderCode}`, bodyHtml);
}

// ---------------------------------------------------------------------------
// 10. Unified CRM Analytics & Follow-ups (Combines ERP customers + sales + online_orders)
// ---------------------------------------------------------------------------

function classifyRfmSegment(totalOrders: number, totalSpentRial: number, daysSinceLast: number | null): CrmRfmSegment {
  if (totalOrders === 0) return 'inactive';
  if (daysSinceLast !== null && daysSinceLast > 60) return 'at_risk';
  if (totalOrders >= 5 || totalSpentRial >= 30_000_000) return 'vip';
  if (totalOrders >= 2) return 'loyal';
  return 'new';
}

export async function getUnifiedCrmData(
  branchId: string,
  fallbackErpData?: {
    customers?: any[];
    salesTransactions?: any[];
    customerProductionOrders?: any[];
  }
): Promise<{
  summary: CrmAnalyticsSummary;
  profiles: UnifiedCrmCustomerProfile[];
  followups: CrmFollowupRecord[];
}> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);

  let erpCustomers: any[] = fallbackErpData?.customers || [];
  let erpSalesTx: any[] = fallbackErpData?.salesTransactions || [];
  let erpProdOrders: any[] = fallbackErpData?.customerProductionOrders || [];

  if (isPostgresModeActive()) {
    const loaded = await loadCollectionsFromPg(
      {
        id: 'system-online-store',
        username: 'online_store',
        fullName: 'فروشگاه آنلاین گاتان',
        role: 'مدیر ارشد',
        permissions: ['*'],
        allowedBranches: ['*'],
      },
      ['customers', 'salesTransactions', 'customerProductionOrders'],
      safeBranch
    );
    erpCustomers = (loaded.collections.customers as any[]) || [];
    erpSalesTx = (loaded.collections.salesTransactions as any[]) || [];
    erpProdOrders = (loaded.collections.customerProductionOrders as any[]) || [];
  }

  const onlineOrders = await listOnlineOrders(safeBranch, { limit: 200 });
  const extMap = new Map<string, CrmCustomerExtension>();
  let followups: CrmFollowupRecord[] = [];

  if (!pool) {
    const store = getLocalStore(safeBranch);
    for (const [m, ext] of store.crmExtensions.entries()) extMap.set(m, ext);
    followups = [...store.crmFollowups].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } else {
    const [extRes, fuRes] = await Promise.all([
      pool.query(`SELECT * FROM crm_customer_extensions WHERE branch_id = $1`, [safeBranch]),
      pool.query(`SELECT * FROM crm_followups WHERE branch_id = $1 ORDER BY created_at DESC LIMIT 200`, [safeBranch]),
    ]);
    for (const r of extRes.rows) {
      extMap.set(String(r.mobile), {
        branchId: safeBranch,
        mobile: String(r.mobile),
        customerId: r.customer_id || undefined,
        savedAddresses: Array.isArray(r.saved_addresses_json) ? r.saved_addresses_json : [],
        tags: Array.isArray(r.tags_json) ? r.tags_json : [],
        marketingSmsOptIn: Boolean(r.marketing_sms_opt_in),
        marketingConsentAt: r.marketing_consent_at ? new Date(r.marketing_consent_at).toISOString() : undefined,
        marketingConsentSource: r.marketing_consent_source || undefined,
        acquisitionChannel: r.acquisition_channel || 'in_store',
        birthdayJalali: r.birthday_jalali || undefined,
        notes: r.notes || undefined,
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
      });
    }
    followups = fuRes.rows.map((r) => ({
      id: String(r.id),
      branchId: safeBranch,
      customerMobile: String(r.customer_mobile),
      customerName: r.customer_name || undefined,
      orderId: r.order_id || undefined,
      type: r.type,
      status: r.status,
      summary: String(r.summary),
      resolutionNote: r.resolution_note || undefined,
      assignedTo: r.assigned_to || undefined,
      createdBy: String(r.created_by),
      createdAt: new Date(r.created_at).toISOString(),
      resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : undefined,
    }));
  }

  // Merge all customers into a single unified map keyed by normalized mobile (or customerId if no mobile)
  const profileMap = new Map<string, UnifiedCrmCustomerProfile>();
  const erpSourceByKey = new Map<string, 'in_store' | 'online_store' | 'both'>();

  const getOrCreate = (
    key: string,
    init: {
      mobile: string;
      name: string;
      customerId?: string;
      code?: string;
      type?: string;
      address?: string;
      defaultChannel?: CrmCustomerExtension['acquisitionChannel'];
      hasOnlineAccount?: boolean;
    }
  ) => {
    const existing = profileMap.get(key);
    if (existing) {
      if (!existing.customerId && init.customerId) existing.customerId = init.customerId;
      if (!existing.code && init.code) existing.code = init.code;
      if (!existing.address && init.address) existing.address = init.address;
      if (init.hasOnlineAccount) existing.hasOnlineAccount = true;
      if (
        init.name &&
        !isPlaceholderCustomerName(init.name, existing.mobile) &&
        isPlaceholderCustomerName(existing.name, existing.mobile)
      ) {
        existing.name = init.name.trim();
      }
      return existing;
    }
    const ext = extMap.get(init.mobile) || {
      branchId: safeBranch,
      mobile: init.mobile,
      customerId: init.customerId,
      savedAddresses: [],
      tags: [],
      marketingSmsOptIn: false,
      acquisitionChannel: init.defaultChannel || ('in_store' as const),
    };
    const fresh: UnifiedCrmCustomerProfile = {
      key,
      mobile: init.mobile,
      customerId: init.customerId,
      code: init.code,
      name: init.name || (init.mobile ? `مشتری آنلاین ${init.mobile}` : 'مشتری بدون نام'),
      type: init.type,
      address: init.address,
      hasOnlineAccount: Boolean(init.hasOnlineAccount),
      onlineOrdersCount: 0,
      onlineSpentRial: 0,
      productionOrdersCount: 0,
      productionSpentRial: 0,
      inStoreSalesCount: 0,
      inStoreSpentRial: 0,
      totalOrdersCount: 0,
      totalSpentRial: 0,
      avgOrderValueRial: 0,
      lastOrderAt: undefined,
      daysSinceLastOrder: null,
      rfmSegment: 'inactive',
      extension: ext,
      openFollowupsCount: 0,
    };
    profileMap.set(key, fresh);
    return fresh;
  };

  const customerIdToKey = new Map<string, string>();
  for (const c of erpCustomers) {
    if (!c) continue;
    const norm = normalizeIranianMobile(c.phone || c.tel || '');
    const key = norm || `cid:${c.id}`;
    if (c.id) customerIdToKey.set(String(c.id), key);
    const inferredSource: 'in_store' | 'online_store' | 'both' =
      c.customerSource ||
      (String(c.id || '').startsWith('cust-onl-') ||
      String(c.notes || '').includes('فروشگاه آنلاین') ||
      c.hasOnlineAccount
        ? 'online_store'
        : 'in_store');
    erpSourceByKey.set(key, inferredSource);
    const prof = getOrCreate(key, {
      mobile: norm,
      name: String(c.name || ''),
      customerId: c.id ? String(c.id) : undefined,
      code: c.code ? String(c.code) : undefined,
      type: c.type ? String(c.type) : undefined,
      address: c.address ? String(c.address) : undefined,
      defaultChannel: inferredSource === 'online_store' ? 'online_shop' : 'in_store',
      hasOnlineAccount: Boolean(c.hasOnlineAccount || inferredSource === 'online_store' || inferredSource === 'both'),
    });
    // Hydrate birthday, marketing consent & addresses directly from canonical ERP customer record
    const erpBirthday = String(c.birthdayJalali || '').trim();
    if (!prof.extension.birthdayJalali && erpBirthday) {
      prof.extension = { ...prof.extension, birthdayJalali: erpBirthday };
    }
    if (!prof.extension.marketingSmsOptIn && Boolean(c.marketingSmsOptIn)) {
      prof.extension = { ...prof.extension, marketingSmsOptIn: true };
    }
    if (
      (!prof.extension.savedAddresses || prof.extension.savedAddresses.length === 0) &&
      Array.isArray(c.addresses) &&
      c.addresses.length > 0
    ) {
      prof.extension = { ...prof.extension, savedAddresses: c.addresses };
    }
  }

  // Ensure CRM extension-only records (e.g. local mode OTP signups) are also represented
  for (const [mobile, ext] of extMap.entries()) {
    const norm = normalizeIranianMobile(mobile);
    if (!norm || profileMap.has(norm)) continue;
    getOrCreate(norm, {
      mobile: norm,
      name: `مشتری آنلاین ${norm}`,
      customerId: ext.customerId,
      defaultChannel: ext.acquisitionChannel || 'online_shop',
      hasOnlineAccount: ext.acquisitionChannel === 'online_shop',
    });
  }

  // Aggregate online orders (excluding cancelled)
  for (const o of onlineOrders) {
    if (o.orderStatus === 'cancelled') continue;
    const norm = normalizeIranianMobile(o.customerMobile);
    const key = norm || (o.customerId ? customerIdToKey.get(o.customerId) || `cid:${o.customerId}` : `ord:${o.id}`);
    const prof = getOrCreate(key, {
      mobile: norm,
      name: o.customerName,
      customerId: o.customerId,
      address: o.deliveryAddress,
    });
    prof.onlineOrdersCount += 1;
    prof.onlineSpentRial += o.totalRial;
    if (!prof.lastOrderAt || o.createdAt > prof.lastOrderAt) {
      prof.lastOrderAt = o.createdAt;
    }
  }

  // Aggregate custom production orders
  for (const po of erpProdOrders) {
    if (!po || po.status === 'cancelled') continue;
    const norm = normalizeIranianMobile(po.customerPhone || '');
    const key = norm || (po.customerId ? customerIdToKey.get(String(po.customerId)) || `cid:${po.customerId}` : '');
    if (!key) continue;
    const prof = getOrCreate(key, {
      mobile: norm,
      name: String(po.customerName || ''),
      customerId: po.customerId ? String(po.customerId) : undefined,
      address: po.deliveryAddress ? String(po.deliveryAddress) : undefined,
    });
    prof.productionOrdersCount += 1;
    prof.productionSpentRial += toSafeIntegerRial(po.totalAmount);
    if (po.createdAt && (!prof.lastOrderAt || po.createdAt > prof.lastOrderAt)) {
      prof.lastOrderAt = po.createdAt;
    }
  }

  // Aggregate in-store sales transactions linked to customerId
  for (const st of erpSalesTx) {
    if (!st || !st.customerId) continue;
    const key = customerIdToKey.get(String(st.customerId));
    if (!key) continue;
    const prof = profileMap.get(key);
    if (!prof) continue;
    prof.inStoreSalesCount += 1;
    prof.inStoreSpentRial += toSafeIntegerRial(st.totalAmount || st.netAmount);
    if (st.createdAt && (!prof.lastOrderAt || st.createdAt > prof.lastOrderAt)) {
      prof.lastOrderAt = st.createdAt;
    }
  }

  const openFuByMobile = new Map<string, number>();
  for (const fu of followups) {
    if (fu.status !== 'resolved') {
      openFuByMobile.set(fu.customerMobile, (openFuByMobile.get(fu.customerMobile) || 0) + 1);
    }
  }

  const nowMs = Date.now();
  const segmentCounts: Record<CrmRfmSegment, number> = {
    vip: 0,
    loyal: 0,
    new: 0,
    at_risk: 0,
    inactive: 0,
  };
  const channelCounts: Record<string, number> = {};

  let onlineBuyersCount = 0;
  let repeatBuyersCount = 0;
  let marketingOptInCount = 0;
  let totalOnlineRevenueRial = 0;
  let totalCombinedRevenueRial = 0;
  let totalOnlineOrdersForAvg = 0;

  const profiles = Array.from(profileMap.values()).map((p) => {
    p.totalOrdersCount = p.onlineOrdersCount + p.productionOrdersCount + p.inStoreSalesCount;
    p.totalSpentRial = p.onlineSpentRial + p.productionSpentRial + p.inStoreSpentRial;
    p.avgOrderValueRial = p.totalOrdersCount > 0 ? Math.round(p.totalSpentRial / p.totalOrdersCount) : 0;
    p.daysSinceLastOrder = p.lastOrderAt
      ? Math.max(0, Math.floor((nowMs - new Date(p.lastOrderAt).getTime()) / 86_400_000))
      : null;
    p.rfmSegment = classifyRfmSegment(p.totalOrdersCount, p.totalSpentRial, p.daysSinceLastOrder);
    p.openFollowupsCount = p.mobile ? openFuByMobile.get(p.mobile) || 0 : 0;

    // Classify clear channel source: in_store | online_store | both
    const erpSource = erpSourceByKey.get(p.key);
    const hasOnlineActivity = Boolean(
      p.hasOnlineAccount ||
        p.onlineOrdersCount > 0 ||
        p.extension.acquisitionChannel === 'online_shop' ||
        erpSource === 'online_store' ||
        erpSource === 'both'
    );
    const hasInStoreActivity = Boolean(
      p.inStoreSalesCount > 0 ||
        p.productionOrdersCount > 0 ||
        erpSource === 'in_store' ||
        erpSource === 'both' ||
        (!hasOnlineActivity && p.extension.acquisitionChannel === 'in_store')
    );
    p.customerSource =
      hasOnlineActivity && hasInStoreActivity
        ? 'both'
        : hasOnlineActivity
        ? 'online_store'
        : 'in_store';

    segmentCounts[p.rfmSegment] += 1;
    const ch = p.extension.acquisitionChannel || (hasOnlineActivity ? 'online_shop' : 'in_store');
    channelCounts[ch] = (channelCounts[ch] || 0) + 1;
    if (p.onlineOrdersCount > 0) {
      onlineBuyersCount += 1;
      totalOnlineOrdersForAvg += p.onlineOrdersCount;
    }
    if (p.totalOrdersCount >= 2) repeatBuyersCount += 1;
    if (p.extension.marketingSmsOptIn && isValidIranianMobile(p.mobile)) marketingOptInCount += 1;
    totalOnlineRevenueRial += p.onlineSpentRial;
    totalCombinedRevenueRial += p.totalSpentRial;
    return p;
  });

  profiles.sort((a, b) => b.totalSpentRial - a.totalSpentRial || b.totalOrdersCount - a.totalOrdersCount);

  const buyersCount = profiles.filter((p) => p.totalOrdersCount > 0).length;
  const summary: CrmAnalyticsSummary = {
    totalCustomers: profiles.length,
    onlineBuyersCount,
    repeatBuyersCount,
    repeatRatePercent: buyersCount > 0 ? Math.round((repeatBuyersCount / buyersCount) * 100) : 0,
    marketingOptInCount,
    totalOnlineRevenueRial,
    totalCombinedRevenueRial,
    averageOnlineBasketRial:
      totalOnlineOrdersForAvg > 0 ? Math.round(totalOnlineRevenueRial / totalOnlineOrdersForAvg) : 0,
    segmentCounts,
    channelCounts,
    openComplaintsCount: followups.filter((f) => f.type === 'complaint' && f.status !== 'resolved').length,
  };

  return { summary, profiles, followups };
}

export async function updateCrmCustomerExtension(
  branchId: string,
  mobileRaw: string,
  input: Partial<CrmCustomerExtension>,
  actorName: string
): Promise<CrmCustomerExtension> {
  const mobile = normalizeIranianMobile(mobileRaw);
  if (!isValidIranianMobile(mobile)) {
    throw new Error('شماره موبایل مشتری معتبر نیست.');
  }
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const nowIso = new Date().toISOString();

  const cleanTags = Array.isArray(input.tags)
    ? Array.from(new Set(input.tags.map((t) => String(t || '').trim().slice(0, 40)).filter(Boolean))).slice(0, 15)
    : undefined;

  if (!pool) {
    const store = getLocalStore(safeBranch);
    const prev = store.crmExtensions.get(mobile) || {
      branchId: safeBranch,
      mobile,
      savedAddresses: [],
      tags: [],
      marketingSmsOptIn: false,
      acquisitionChannel: 'in_store' as const,
    };
    const next: CrmCustomerExtension = {
      ...prev,
      customerId: input.customerId ?? prev.customerId,
      savedAddresses: Array.isArray(input.savedAddresses) ? input.savedAddresses : prev.savedAddresses,
      tags: cleanTags ?? prev.tags,
      marketingSmsOptIn:
        input.marketingSmsOptIn !== undefined ? Boolean(input.marketingSmsOptIn) : prev.marketingSmsOptIn,
      marketingConsentAt:
        input.marketingSmsOptIn !== undefined ? nowIso : prev.marketingConsentAt,
      marketingConsentSource:
        input.marketingSmsOptIn !== undefined ? `staff:${actorName}` : prev.marketingConsentSource,
      acquisitionChannel: input.acquisitionChannel || prev.acquisitionChannel,
      birthdayJalali: input.birthdayJalali !== undefined ? String(input.birthdayJalali).trim().slice(0, 20) : prev.birthdayJalali,
      notes: input.notes !== undefined ? String(input.notes).trim().slice(0, 600) : prev.notes,
      updatedAt: nowIso,
    };
    store.crmExtensions.set(mobile, next);
    return next;
  }

  const prevRes = await pool.query(
    `SELECT * FROM crm_customer_extensions WHERE branch_id = $1 AND mobile = $2`,
    [safeBranch, mobile]
  );
  const prev = prevRes.rows[0];
  const nextTags = cleanTags ?? (Array.isArray(prev?.tags_json) ? prev.tags_json : []);
  const nextAddrs = Array.isArray(input.savedAddresses)
    ? input.savedAddresses
    : Array.isArray(prev?.saved_addresses_json)
    ? prev.saved_addresses_json
    : [];
  const nextOptIn =
    input.marketingSmsOptIn !== undefined
      ? Boolean(input.marketingSmsOptIn)
      : Boolean(prev?.marketing_sms_opt_in);
  const nextConsentAt =
    input.marketingSmsOptIn !== undefined ? nowIso : prev?.marketing_consent_at || null;
  const nextConsentSource =
    input.marketingSmsOptIn !== undefined ? `staff:${actorName}` : prev?.marketing_consent_source || null;
  const nextChannel = input.acquisitionChannel || prev?.acquisition_channel || 'in_store';
  const nextBirthday =
    input.birthdayJalali !== undefined ? String(input.birthdayJalali).trim().slice(0, 20) : prev?.birthday_jalali || null;
  const nextNotes =
    input.notes !== undefined ? String(input.notes).trim().slice(0, 600) : prev?.notes || null;

  await pool.query(
    `INSERT INTO crm_customer_extensions (
       branch_id, mobile, customer_id, saved_addresses_json, tags_json,
       marketing_sms_opt_in, marketing_consent_at, marketing_consent_source,
       acquisition_channel, birthday_jalali, notes, updated_at
     ) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9,$10,$11,NOW())
     ON CONFLICT (branch_id, mobile) DO UPDATE SET
       customer_id = COALESCE(EXCLUDED.customer_id, crm_customer_extensions.customer_id),
       saved_addresses_json = EXCLUDED.saved_addresses_json,
       tags_json = EXCLUDED.tags_json,
       marketing_sms_opt_in = EXCLUDED.marketing_sms_opt_in,
       marketing_consent_at = EXCLUDED.marketing_consent_at,
       marketing_consent_source = EXCLUDED.marketing_consent_source,
       acquisition_channel = EXCLUDED.acquisition_channel,
       birthday_jalali = EXCLUDED.birthday_jalali,
       notes = EXCLUDED.notes,
       updated_at = NOW()`,
    [
      safeBranch,
      mobile,
      input.customerId || prev?.customer_id || null,
      JSON.stringify(nextAddrs),
      JSON.stringify(nextTags),
      nextOptIn,
      nextConsentAt,
      nextConsentSource,
      nextChannel,
      nextBirthday,
      nextNotes,
    ]
  );

  // Sync birthday & SMS consent updates back to canonical ERP customer if present
  if (
    input.birthdayJalali !== undefined ||
    input.marketingSmsOptIn !== undefined ||
    input.savedAddresses !== undefined
  ) {
    try {
      const existingErp = await findCanonicalErpCustomerByMobile(mobile, safeBranch);
      if (existingErp) {
        await upsertCanonicalErpCustomerRecord(existingErp.branchId, {
          mobile,
          source: existingErp.customer?.customerSource === 'online_store' ? 'online_store' : 'in_store',
          hasOnlineAccount: Boolean(existingErp.customer?.hasOnlineAccount),
          ...(input.birthdayJalali !== undefined ? { birthdayJalali: nextBirthday || '' } : {}),
          ...(input.marketingSmsOptIn !== undefined ? { marketingSmsOptIn: nextOptIn } : {}),
          ...(input.savedAddresses !== undefined
            ? { savedAddresses: nextAddrs, replaceAddresses: true }
            : {}),
        });
      }
    } catch {
      // non-fatal sync
    }
  }

  return {
    branchId: safeBranch,
    mobile,
    customerId: input.customerId || prev?.customer_id || undefined,
    savedAddresses: nextAddrs,
    tags: nextTags,
    marketingSmsOptIn: nextOptIn,
    marketingConsentAt: nextConsentAt ? new Date(nextConsentAt).toISOString() : undefined,
    marketingConsentSource: nextConsentSource || undefined,
    acquisitionChannel: nextChannel,
    birthdayJalali: nextBirthday || undefined,
    notes: nextNotes || undefined,
    updatedAt: nowIso,
  };
}

export async function createCrmFollowup(
  branchId: string,
  input: {
    customerMobile: string;
    customerName?: string;
    orderId?: string;
    type: 'complaint' | 'followup' | 'vip_note';
    summary: string;
    assignedTo?: string;
  },
  actorName: string
): Promise<CrmFollowupRecord> {
  const mobile = normalizeIranianMobile(input.customerMobile);
  const summary = String(input.summary || '').trim().slice(0, 500);
  if (!summary) throw new Error('متن پیگیری یا شکایت را وارد کنید.');

  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const rec: CrmFollowupRecord = {
    id: `crmfu-${crypto.randomUUID()}`,
    branchId: safeBranch,
    customerMobile: mobile,
    customerName: String(input.customerName || '').trim().slice(0, 120) || undefined,
    orderId: input.orderId || undefined,
    type: input.type || 'followup',
    status: 'open',
    summary,
    assignedTo: String(input.assignedTo || '').trim().slice(0, 80) || undefined,
    createdBy: actorName,
    createdAt: new Date().toISOString(),
  };

  if (!pool) {
    getLocalStore(safeBranch).crmFollowups.unshift(rec);
    return rec;
  }

  await pool.query(
    `INSERT INTO crm_followups (id, branch_id, customer_mobile, customer_name, order_id, type, status, summary, assigned_to, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,'open',$7,$8,$9)`,
    [
      rec.id,
      safeBranch,
      rec.customerMobile,
      rec.customerName || null,
      rec.orderId || null,
      rec.type,
      rec.summary,
      rec.assignedTo || null,
      actorName,
    ]
  );
  return rec;
}

export async function resolveCrmFollowup(
  branchId: string,
  followupId: string,
  status: 'open' | 'in_progress' | 'resolved',
  resolutionNote?: string
): Promise<void> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    const f = getLocalStore(safeBranch).crmFollowups.find((x) => x.id === followupId);
    if (f) {
      f.status = status;
      if (resolutionNote !== undefined) f.resolutionNote = resolutionNote.trim().slice(0, 500);
      if (status === 'resolved') f.resolvedAt = new Date().toISOString();
    }
    return;
  }
  await pool.query(
    `UPDATE crm_followups
     SET status = $3,
         resolution_note = COALESCE($4, resolution_note),
         resolved_at = CASE WHEN $3 = 'resolved' THEN NOW() ELSE resolved_at END
     WHERE id = $1 AND branch_id = $2`,
    [followupId, safeBranch, status, resolutionNote !== undefined ? resolutionNote.trim().slice(0, 500) : null]
  );
}

// ---------------------------------------------------------------------------
// 11. SMS Configuration, Templates, Transactional Sends & Consent-Gated Campaigns
// ---------------------------------------------------------------------------

export async function resolveSmsCredentials(branchId: string): Promise<ResolvedSmsCredentials> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);

  let row: any = null;
  if (pool) {
    const res = await pool.query(`SELECT * FROM sms_configs WHERE branch_id = $1 LIMIT 1`, [safeBranch]);
    row = res.rows[0] || null;
  } else {
    row = getLocalStore(safeBranch).smsConfig;
  }

  const envKaveKey = String(process.env.KAVENEGAR_API_KEY || '').trim();
  const envKaveSender = String(process.env.KAVENEGAR_SENDER || '').trim();
  const envKaveOtpTemplate = String(process.env.KAVENEGAR_OTP_TEMPLATE || '').trim();
  const envMeliUser = String(process.env.MELIPAYAMAK_USERNAME || '').trim();
  const envMeliPass = String(process.env.MELIPAYAMAK_PASSWORD || '').trim();
  const envMeliSender = String(process.env.MELIPAYAMAK_SENDER || '').trim();

  const dbProvider = (row?.provider || 'none') as SmsProviderType;
  let provider: SmsProviderType = dbProvider;
  if (provider === 'none') {
    if (envKaveKey) provider = 'kavenegar';
    else if (envMeliUser && envMeliPass) provider = 'melipayamak';
  }

  const configuredViaEnv =
    (provider === 'kavenegar' && Boolean(envKaveKey)) ||
    (provider === 'melipayamak' && Boolean(envMeliUser && envMeliPass));

  const apiKey =
    provider === 'kavenegar' && envKaveKey
      ? envKaveKey
      : String(row?.api_key ?? row?.apiKey ?? '').trim();
  const username =
    provider === 'melipayamak' && envMeliUser
      ? envMeliUser
      : String(row?.username ?? '').trim();
  const password =
    provider === 'melipayamak' && envMeliPass
      ? envMeliPass
      : String(row?.password ?? '').trim();
  const senderLine =
    (provider === 'kavenegar' && envKaveSender) ||
    (provider === 'melipayamak' && envMeliSender) ||
    String(row?.sender_line ?? row?.senderLine ?? '').trim();

  return {
    provider,
    enabled: row ? Boolean(row.enabled) : configuredViaEnv,
    transactionalEnabled: row ? Boolean(row.transactional_enabled ?? row.transactionalEnabled ?? true) : true,
    promotionalEnabled: row ? Boolean(row.promotional_enabled ?? row.promotionalEnabled ?? false) : false,
    apiKey,
    senderLine,
    username,
    password,
    maxBatchSize: Math.max(10, Math.min(500, Number(row?.max_batch_size ?? row?.maxBatchSize ?? 100))),
    configuredViaEnv,
    kavenegarOtpTemplate: envKaveOtpTemplate || undefined,
  };
}

export async function getSmsPublicConfig(branchId: string): Promise<SmsPublicConfig> {
  const creds = await resolveSmsCredentials(branchId);
  return {
    provider: creds.provider,
    enabled: creds.enabled && hasSmsCredentials(creds),
    transactionalEnabled: creds.transactionalEnabled,
    promotionalEnabled: creds.promotionalEnabled,
    configuredViaEnv: creds.configuredViaEnv,
    hasApiKey: hasSmsCredentials(creds),
    apiKeyMasked: maskSecret(creds.provider === 'kavenegar' ? creds.apiKey : creds.password),
    senderLine: creds.senderLine,
    username: creds.username || undefined,
    maxBatchSize: creds.maxBatchSize,
    kavenegarOtpTemplateFromEnv: creds.kavenegarOtpTemplate || undefined,
  };
}

export async function saveSmsConfig(
  branchId: string,
  input: {
    provider: SmsProviderType;
    enabled: boolean;
    transactionalEnabled: boolean;
    promotionalEnabled: boolean;
    apiKey?: string;
    senderLine?: string;
    username?: string;
    password?: string;
    maxBatchSize?: number;
  },
  actorUsername: string
): Promise<SmsPublicConfig> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const existing = await resolveSmsCredentials(safeBranch);

  const nextApiKey =
    typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : existing.apiKey;
  const nextPassword =
    typeof input.password === 'string' && input.password.trim() ? input.password.trim() : existing.password;
  const nextUsername =
    typeof input.username === 'string' ? input.username.trim() : existing.username;
  const nextSender =
    typeof input.senderLine === 'string' ? input.senderLine.trim() : existing.senderLine;
  const maxBatch = Math.max(10, Math.min(500, Math.round(Number(input.maxBatchSize || existing.maxBatchSize || 100))));

  if (!pool) {
    getLocalStore(safeBranch).smsConfig = {
      provider: input.provider,
      enabled: Boolean(input.enabled),
      transactionalEnabled: Boolean(input.transactionalEnabled),
      promotionalEnabled: Boolean(input.promotionalEnabled),
      apiKey: nextApiKey,
      senderLine: nextSender,
      username: nextUsername,
      password: nextPassword,
      maxBatchSize: maxBatch,
      updatedAt: new Date().toISOString(),
    };
    return getSmsPublicConfig(safeBranch);
  }

  await pool.query(
    `INSERT INTO sms_configs (
       branch_id, provider, enabled, transactional_enabled, promotional_enabled,
       api_key, sender_line, username, password, max_batch_size, updated_by, updated_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
     ON CONFLICT (branch_id) DO UPDATE SET
       provider = EXCLUDED.provider,
       enabled = EXCLUDED.enabled,
       transactional_enabled = EXCLUDED.transactional_enabled,
       promotional_enabled = EXCLUDED.promotional_enabled,
       api_key = EXCLUDED.api_key,
       sender_line = EXCLUDED.sender_line,
       username = EXCLUDED.username,
       password = EXCLUDED.password,
       max_batch_size = EXCLUDED.max_batch_size,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [
      safeBranch,
      input.provider,
      Boolean(input.enabled),
      Boolean(input.transactionalEnabled),
      Boolean(input.promotionalEnabled),
      nextApiKey,
      nextSender,
      nextUsername,
      nextPassword,
      maxBatch,
      actorUsername,
    ]
  );

  return getSmsPublicConfig(safeBranch);
}

export async function listSmsTemplates(branchId: string): Promise<SmsTemplateRecord[]> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    return Array.from(getLocalStore(safeBranch).smsTemplates.values());
  }

  const res = await pool.query(`SELECT * FROM sms_templates WHERE branch_id = $1`, [safeBranch]);
  const byEvent = new Map<string, SmsTemplateRecord>();
  for (const r of res.rows) {
    byEvent.set(String(r.event_key), {
      id: String(r.id),
      branchId: safeBranch,
      eventKey: r.event_key,
      titleFa: String(r.title_fa),
      bodyTemplate: String(r.body_template),
      providerTemplateName: r.provider_template_name || undefined,
      enabled: Boolean(r.enabled),
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : undefined,
    });
  }

  return DEFAULT_SMS_TEMPLATES.map((def) => {
    return (
      byEvent.get(def.eventKey) || {
        id: `smstpl-${safeBranch}-${def.eventKey}`,
        branchId: safeBranch,
        ...def,
      }
    );
  });
}

export async function saveSmsTemplate(
  branchId: string,
  input: {
    eventKey: SmsTemplateRecord['eventKey'];
    titleFa?: string;
    bodyTemplate: string;
    providerTemplateName?: string;
    enabled: boolean;
  }
): Promise<SmsTemplateRecord[]> {
  const def = DEFAULT_SMS_TEMPLATES.find((d) => d.eventKey === input.eventKey);
  if (!def) throw new Error('کلید الگوی پیامک معتبر نیست.');

  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const id = `smstpl-${safeBranch}-${input.eventKey}`;
  const titleFa = String(input.titleFa || def.titleFa).trim().slice(0, 120);
  const bodyTemplate = String(input.bodyTemplate || '').trim().slice(0, 500);

  if (!pool) {
    getLocalStore(safeBranch).smsTemplates.set(input.eventKey, {
      id,
      branchId: safeBranch,
      eventKey: input.eventKey,
      titleFa,
      bodyTemplate,
      providerTemplateName: input.providerTemplateName?.trim() || undefined,
      enabled: Boolean(input.enabled),
      updatedAt: new Date().toISOString(),
    });
    return listSmsTemplates(safeBranch);
  }

  await pool.query(
    `INSERT INTO sms_templates (id, branch_id, event_key, title_fa, body_template, provider_template_name, enabled, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
     ON CONFLICT (branch_id, event_key) DO UPDATE SET
       title_fa = EXCLUDED.title_fa,
       body_template = EXCLUDED.body_template,
       provider_template_name = EXCLUDED.provider_template_name,
       enabled = EXCLUDED.enabled,
       updated_at = NOW()`,
    [id, safeBranch, input.eventKey, titleFa, bodyTemplate, input.providerTemplateName?.trim() || null, Boolean(input.enabled)]
  );
  return listSmsTemplates(safeBranch);
}

async function appendSmsLog(branchId: string, entry: Omit<SmsLogRecord, 'id' | 'branchId' | 'createdAt'>): Promise<SmsLogRecord> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const rec: SmsLogRecord = {
    id: `smslog-${crypto.randomUUID()}`,
    branchId: safeBranch,
    ...entry,
    createdAt: new Date().toISOString(),
  };

  if (!pool) {
    getLocalStore(safeBranch).smsLogs.unshift(rec);
    return rec;
  }

  await pool.query(
    `INSERT INTO sms_logs (
       id, branch_id, category, provider, recipient_mobile, recipient_name,
       order_id, campaign_id, message_body, status, provider_message_id, error_message, actor_name
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      rec.id,
      safeBranch,
      rec.category,
      rec.provider,
      rec.recipientMobile,
      rec.recipientName || null,
      rec.orderId || null,
      rec.campaignId || null,
      rec.messageBody,
      rec.status,
      rec.providerMessageId || null,
      rec.errorMessage || null,
      rec.actorName || null,
    ]
  );
  return rec;
}

export async function triggerOrderTransactionalSms(
  branchId: string,
  order: OnlineOrderRecord,
  eventKey: SmsTemplateRecord['eventKey'],
  trackingUrl: string
): Promise<SmsLogRecord | null> {
  const templates = await listSmsTemplates(branchId);
  const tpl = templates.find((t) => t.eventKey === eventKey);
  if (!tpl || !tpl.enabled) return null;

  const creds = await resolveSmsCredentials(branchId);
  if (!creds.transactionalEnabled) return null;

  const totalTomanStr = rialToToman(order.totalRial).toLocaleString('en-US');
  const body = renderSmsTemplate(tpl.bodyTemplate, {
    customerName: order.customerName,
    orderCode: order.publicOrderCode,
    totalToman: totalTomanStr,
    totalRial: order.totalRial.toLocaleString('en-US'),
    trackingUrl: trackingUrl || `/shop/track?code=${order.publicOrderCode}`,
  });

  const lookupTemplateName =
    creds.provider === 'kavenegar' ? String(tpl.providerTemplateName || '').trim() : '';

  const sendRes = lookupTemplateName
    ? await sendKavenegarVerifyLookup(creds, order.customerMobile, {
        template: lookupTemplateName,
        token: order.publicOrderCode,
        token2: totalTomanStr,
        token10: order.customerName,
      })
    : await sendSmsViaProvider(creds, order.customerMobile, body);

  return appendSmsLog(branchId, {
    category: 'transactional',
    provider: creds.provider,
    recipientMobile: order.customerMobile,
    recipientName: order.customerName,
    orderId: order.id,
    messageBody: lookupTemplateName
      ? `[الگوی اعتبارسنجی کاوه‌نگار: ${lookupTemplateName}] کد سفارش: ${order.publicOrderCode} | مبلغ: ${totalTomanStr} تومان`
      : body,
    status: sendRes.status,
    providerMessageId: sendRes.providerMessageId,
    errorMessage: sendRes.error,
    actorName: 'system',
  });
}

export async function triggerCashbackAwardedSms(
  payload: CashbackAwardNotificationPayload
): Promise<void> {
  const templates = await listSmsTemplates(payload.branchId);
  const tpl = templates.find((t) => t.eventKey === 'cashback_awarded');
  if (!tpl || !tpl.enabled) return;

  const creds = await resolveSmsCredentials(payload.branchId);
  if (!creds.transactionalEnabled) return;

  const cashbackTomanStr = rialToToman(payload.rewardRial).toLocaleString('en-US');
  const cashbackRialStr = payload.rewardRial.toLocaleString('en-US');
  const body = renderSmsTemplate(tpl.bodyTemplate, {
    customerName: payload.customerName,
    orderCode: payload.orderCode,
    campaignName: payload.campaignName,
    cashbackToman: cashbackTomanStr,
    cashbackRial: cashbackRialStr,
    expiresAtJalali: payload.expiresAtJalali,
  });

  const lookupTemplateName =
    creds.provider === 'kavenegar' ? String(tpl.providerTemplateName || '').trim() : '';

  const sendRes = lookupTemplateName
    ? await sendKavenegarVerifyLookup(creds, payload.customerMobile, {
        template: lookupTemplateName,
        token: cashbackTomanStr,
        token2: payload.expiresAtJalali,
        token10: payload.customerName,
      })
    : await sendSmsViaProvider(creds, payload.customerMobile, body);

  await appendSmsLog(payload.branchId, {
    category: 'transactional',
    provider: creds.provider,
    recipientMobile: payload.customerMobile,
    recipientName: payload.customerName,
    orderId: payload.orderId,
    campaignId: payload.campaignId || undefined,
    messageBody: lookupTemplateName
      ? `[الگوی اعتبارسنجی کاوه‌نگار: ${lookupTemplateName}] کش‌بک: ${cashbackTomanStr} تومان | انقضا: ${payload.expiresAtJalali}`
      : body,
    status: sendRes.status,
    providerMessageId: sendRes.providerMessageId,
    errorMessage: sendRes.error,
    actorName: 'system',
  });
}

registerCashbackNotificationHandler(triggerCashbackAwardedSms);

export async function sendTestSmsMessage(
  branchId: string,
  mobileRaw: string,
  messageBody: string,
  actorName: string,
  lookupOptions?: {
    lookupTemplateName?: string;
    lookupToken?: string;
    lookupToken2?: string;
    lookupToken10?: string;
  }
): Promise<SmsLogRecord> {
  const creds = await resolveSmsCredentials(branchId);
  const mobile = normalizeIranianMobile(mobileRaw);
  const lookupTemplate = String(lookupOptions?.lookupTemplateName || '').trim();

  if (lookupTemplate) {
    const token = String(lookupOptions?.lookupToken || '123456').trim() || '123456';
    const token2 = String(lookupOptions?.lookupToken2 || '').trim() || undefined;
    const token10 = String(lookupOptions?.lookupToken10 || '').trim() || undefined;
    const sendRes = await sendKavenegarVerifyLookup(creds, mobile, {
      template: lookupTemplate,
      token,
      token2,
      token10,
    });
    const summaryParts = [`token=${token}`];
    if (token2) summaryParts.push(`token2=${token2}`);
    if (token10) summaryParts.push(`token10=${token10}`);
    return appendSmsLog(branchId, {
      category: 'test',
      provider: creds.provider,
      recipientMobile: mobile,
      messageBody: `[تست Verify Lookup | الگو: ${lookupTemplate}] ${summaryParts.join(' | ')}`,
      status: sendRes.status,
      providerMessageId: sendRes.providerMessageId,
      errorMessage: sendRes.error,
      actorName,
    });
  }

  const sendRes = await sendSmsViaProvider(creds, mobile, messageBody);
  return appendSmsLog(branchId, {
    category: 'test',
    provider: creds.provider,
    recipientMobile: mobile,
    messageBody,
    status: sendRes.status,
    providerMessageId: sendRes.providerMessageId,
    errorMessage: sendRes.error,
    actorName,
  });
}

export async function runPromotionalSmsCampaign(
  branchId: string,
  input: {
    title: string;
    segment: SmsCampaignRecord['segment'];
    messageBody: string;
    customRecipients?: Array<{ mobile: string; name?: string }>;
    excludeOptedOut?: boolean;
  },
  actorName: string,
  fallbackErpData?: { customers?: any[]; salesTransactions?: any[]; customerProductionOrders?: any[] }
): Promise<SmsCampaignRecord> {
  const title = String(input.title || '').trim().slice(0, 120);
  const messageBody = String(input.messageBody || '').trim().slice(0, 500);
  if (!title || !messageBody) {
    throw new Error('عنوان کمپین و متن پیامک الزامی است.');
  }

  const creds = await resolveSmsCredentials(branchId);
  if (!creds.promotionalEnabled) {
    throw new Error('ارسال پیامک تبلیغاتی در تنظیمات پنل پیامک غیرفعال است.');
  }

  let batch: Array<{ mobile: string; name: string }> = [];

  if (input.segment === 'custom_list') {
    const rawList = Array.isArray(input.customRecipients) ? input.customRecipients : [];
    const excludeOptedOut = input.excludeOptedOut !== false;
    const optedOutSet = new Set<string>();
    if (excludeOptedOut && isPostgresModeActive()) {
      try {
        const pool = await getPgPoolAsync(branchId);
        if (pool) {
          const optRes = await pool.query(
            `SELECT mobile FROM crm_customer_extensions WHERE branch_id = $1 AND marketing_sms_opt_in = FALSE`,
            [branchId]
          );
          for (const row of optRes.rows) {
            const norm = normalizeIranianMobile(String(row.mobile || ''));
            if (norm) optedOutSet.add(norm);
          }
        }
      } catch {
        // Non-fatal
      }
    }

    const dedup = new Map<string, string>();
    for (const item of rawList) {
      const mob = normalizeIranianMobile(String(item?.mobile || ''));
      if (!mob || !isValidIranianMobile(mob)) continue;
      if (excludeOptedOut && optedOutSet.has(mob)) continue;
      if (!dedup.has(mob)) {
        dedup.set(mob, String(item?.name || '').trim() || 'مشتری گرامی');
      }
    }
    const maxCustom = Math.max(creds.maxBatchSize || 100, 5000);
    batch = Array.from(dedup.entries())
      .slice(0, maxCustom)
      .map(([mobile, name]) => ({ mobile, name }));

    if (batch.length === 0) {
      throw new Error('هیچ شماره موبایل معتبری برای ارسال پیامک گروهی انتخاب نشده است.');
    }
  } else {
    const crm = await getUnifiedCrmData(branchId, fallbackErpData);
    const optedIn = crm.profiles.filter(
      (p) => p.extension.marketingSmsOptIn && isValidIranianMobile(p.mobile)
    );

    const filtered = optedIn.filter((p) => {
      if (input.segment === 'all_opted_in') return true;
      if (input.segment === 'vip') return p.rfmSegment === 'vip';
      if (input.segment === 'loyal') return p.rfmSegment === 'loyal' || p.rfmSegment === 'vip';
      if (input.segment === 'at_risk') return p.rfmSegment === 'at_risk';
      if (input.segment === 'recent_online') return p.onlineOrdersCount > 0;
      return true;
    });

    batch = filtered.slice(0, creds.maxBatchSize).map((p) => ({ mobile: p.mobile, name: p.name }));
  }

  const campaignId = `smscmp-${crypto.randomUUID()}`;

  let sentCount = 0;
  let failedCount = 0;
  let skippedCount = 0;

  for (const recipient of batch) {
    const personalized = renderSmsTemplate(messageBody, {
      customerName: recipient.name,
      name: recipient.name,
    });
    const res = await sendSmsViaProvider(creds, recipient.mobile, personalized);
    if (res.status === 'sent') sentCount++;
    else if (res.status === 'skipped_unconfigured') skippedCount++;
    else failedCount++;

    await appendSmsLog(branchId, {
      category: 'promotional',
      provider: creds.provider,
      recipientMobile: recipient.mobile,
      recipientName: recipient.name,
      campaignId,
      messageBody: personalized,
      status: res.status,
      providerMessageId: res.providerMessageId,
      errorMessage: res.error,
      actorName,
    });
  }

  const status: SmsCampaignRecord['status'] =
    !creds.enabled || !hasSmsCredentials(creds)
      ? 'unconfigured'
      : sentCount > 0 && failedCount === 0
      ? 'completed'
      : sentCount > 0
      ? 'partial'
      : 'failed';

  const campaign: SmsCampaignRecord = {
    id: campaignId,
    branchId,
    title,
    segment: input.segment,
    messageBody,
    targetCount: batch.length,
    sentCount,
    failedCount,
    skippedCount,
    status,
    createdBy: actorName,
    createdAt: new Date().toISOString(),
  };

  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    getLocalStore(safeBranch).smsCampaigns.unshift(campaign);
  } else {
    await pool.query(
      `INSERT INTO sms_campaigns (
         id, branch_id, title, segment, message_body, target_count, sent_count, failed_count, skipped_count, status, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        campaign.id,
        safeBranch,
        campaign.title,
        campaign.segment,
        campaign.messageBody,
        campaign.targetCount,
        campaign.sentCount,
        campaign.failedCount,
        campaign.skippedCount,
        campaign.status,
        actorName,
      ]
    );
  }

  return campaign;
}

export async function listSmsLogsAndCampaigns(
  branchId: string,
  limit = 100
): Promise<{ logs: SmsLogRecord[]; campaigns: SmsCampaignRecord[] }> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    const store = getLocalStore(safeBranch);
    return {
      logs: store.smsLogs.slice(0, limit),
      campaigns: store.smsCampaigns.slice(0, 50),
    };
  }

  const [logsRes, campRes] = await Promise.all([
    pool.query(`SELECT * FROM sms_logs WHERE branch_id = $1 ORDER BY created_at DESC LIMIT $2`, [safeBranch, limit]),
    pool.query(`SELECT * FROM sms_campaigns WHERE branch_id = $1 ORDER BY created_at DESC LIMIT 50`, [safeBranch]),
  ]);

  return {
    logs: logsRes.rows.map((r) => ({
      id: String(r.id),
      branchId: safeBranch,
      category: r.category as SmsCategory,
      provider: r.provider as SmsProviderType,
      recipientMobile: String(r.recipient_mobile),
      recipientName: r.recipient_name || undefined,
      orderId: r.order_id || undefined,
      campaignId: r.campaign_id || undefined,
      messageBody: String(r.message_body),
      status: r.status,
      providerMessageId: r.provider_message_id || undefined,
      errorMessage: r.error_message || undefined,
      actorName: r.actor_name || undefined,
      createdAt: new Date(r.created_at).toISOString(),
    })),
    campaigns: campRes.rows.map((r) => ({
      id: String(r.id),
      branchId: safeBranch,
      title: String(r.title),
      segment: r.segment,
      messageBody: String(r.message_body),
      targetCount: Number(r.target_count || 0),
      sentCount: Number(r.sent_count || 0),
      failedCount: Number(r.failed_count || 0),
      skippedCount: Number(r.skipped_count || 0),
      status: r.status,
      createdBy: String(r.created_by),
      createdAt: new Date(r.created_at).toISOString(),
    })),
  };
}
