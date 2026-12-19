/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Omnichannel Customer Cashback Campaigns & Wallet Ledger Repository
 *
 * Supports:
 * - Dual-mode persistence: PostgreSQL (ACID transactions + SELECT ... FOR UPDATE)
 *   and in-memory local store (with per-wallet async mutex for strict concurrency safety).
 * - Campaign CRUD & status management (draft / active / paused / ended).
 * - Single-best-campaign selection (no stacking) + integer-Rial formula.
 * - Strictly idempotent reward grants per (branch_id, source_order_id).
 * - Independent per-grant expiry dates with lazy & explicit expiry sweep + ledger audit.
 * - FEFO (First-Expiring, First-Out) atomic credit reservation, permanent consumption,
 *   and automatic release on payment failure/cancellation/expiration.
 * - Cashier POS Wallet Desk (lookup, reserve, instant consume, release — no OTP needed).
 * - Automatic cashback evaluation for confirmed & settled Sepidar POS sales invoices.
 */

import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { getPgPoolAsync, isPostgresModeActive } from './pgDb.ts';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';

function normalizeBranchId(branchId?: string): string {
  const cleaned = String(branchId || '').trim();
  return cleaned || DEFAULT_BRANCH_ID;
}
import {
  calculateCashbackRewardRial,
  computeAdjustedEligibleProductLines,
  computeGrantExpiryIso,
  formatIranJalaliDateOnly,
  planFefoWalletAllocation,
  selectBestCashbackCampaignForOrder,
  toIntRial,
  validateCashbackCampaignInput,
  type AdminWalletDirectoryItem,
  type CashbackAdminOverview,
  type CashbackCampaignRecord,
  type CashbackCampaignStatus,
  type CashbackChannelScope,
  type CashbackEligibleOrderLine,
  type CashbackEvaluationResult,
  type CustomerWalletGrantRecord,
  type CustomerWalletLedgerRecord,
  type CustomerWalletRecord,
  type CustomerWalletReservationRecord,
  type CustomerWalletSummaryPayload,
  type OrderWalletAndCashbackPreview,
  type UpsertCashbackCampaignInput,
  type WalletGrantSourceChannel,
  type WalletLedgerEntryType,
  type WalletReservationAllocation,
} from '../shared/cashbackWallet.ts';
import { isValidIranianMobile, normalizeIranianMobile } from '../shared/onlineStore.ts';

// ---------------------------------------------------------------------------
// Schema Ensure (Idempotent PostgreSQL DDL)
// ---------------------------------------------------------------------------

const ensuredBranches = new Set<string>();
const ensurePromises = new Map<string, Promise<void>>();

export async function ensureCashbackWalletSchema(pool: Pool, branchId: string): Promise<void> {
  if (ensuredBranches.has(branchId)) return;
  const inflight = ensurePromises.get(branchId);
  if (inflight) return inflight;

  const task = (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS cashback_campaigns (
        id TEXT PRIMARY KEY,
        branch_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        product_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        starts_at TIMESTAMPTZ NOT NULL,
        ends_at TIMESTAMPTZ NOT NULL,
        cashback_percent NUMERIC(5, 2) NOT NULL CHECK (cashback_percent > 0 AND cashback_percent <= 100),
        max_reward_rial BIGINT NOT NULL CHECK (max_reward_rial >= 0),
        validity_days INTEGER NOT NULL CHECK (validity_days >= 1 AND validity_days <= 3650),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'ended')),
        channel_scope TEXT NOT NULL DEFAULT 'both' CHECK (channel_scope IN ('online', 'pos', 'both')),
        auto_award_on_sepidar_ingest BOOLEAN NOT NULL DEFAULT TRUE,
        priority INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT 'admin',
        updated_by TEXT NOT NULL DEFAULT 'admin',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK (ends_at > starts_at)
      );

      CREATE INDEX IF NOT EXISTS idx_cashback_campaigns_branch_status
        ON cashback_campaigns (branch_id, status, starts_at, ends_at);

      CREATE TABLE IF NOT EXISTS customer_wallets (
        branch_id TEXT NOT NULL,
        customer_mobile TEXT NOT NULL,
        available_rial BIGINT NOT NULL DEFAULT 0 CHECK (available_rial >= 0),
        reserved_rial BIGINT NOT NULL DEFAULT 0 CHECK (reserved_rial >= 0),
        total_earned_rial BIGINT NOT NULL DEFAULT 0 CHECK (total_earned_rial >= 0),
        total_spent_rial BIGINT NOT NULL DEFAULT 0 CHECK (total_spent_rial >= 0),
        total_expired_rial BIGINT NOT NULL DEFAULT 0 CHECK (total_expired_rial >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (branch_id, customer_mobile)
      );

      CREATE TABLE IF NOT EXISTS customer_wallet_grants (
        id TEXT PRIMARY KEY,
        branch_id TEXT NOT NULL,
        customer_mobile TEXT NOT NULL,
        campaign_id TEXT NULL REFERENCES cashback_campaigns(id) ON DELETE SET NULL,
        campaign_name TEXT NOT NULL,
        campaign_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        source_channel TEXT NOT NULL DEFAULT 'online' CHECK (source_channel IN ('online', 'pos_sepidar', 'pos_erp', 'manual')),
        source_order_id TEXT NOT NULL,
        source_order_code TEXT NOT NULL DEFAULT '',
        eligible_amount_rial BIGINT NOT NULL DEFAULT 0 CHECK (eligible_amount_rial >= 0),
        initial_rial BIGINT NOT NULL CHECK (initial_rial > 0),
        remaining_rial BIGINT NOT NULL CHECK (remaining_rial >= 0),
        reserved_rial BIGINT NOT NULL DEFAULT 0 CHECK (reserved_rial >= 0),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'exhausted', 'expired')),
        granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        expired_processed_at TIMESTAMPTZ NULL,
        UNIQUE (branch_id, source_order_id)
      );

      CREATE INDEX IF NOT EXISTS idx_wallet_grants_fefo
        ON customer_wallet_grants (branch_id, customer_mobile, status, expires_at ASC, granted_at ASC);

      CREATE TABLE IF NOT EXISTS customer_wallet_reservations (
        id TEXT PRIMARY KEY,
        branch_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        order_code TEXT NOT NULL DEFAULT '',
        channel TEXT NOT NULL DEFAULT 'online' CHECK (channel IN ('online', 'pos_desk')),
        customer_mobile TEXT NOT NULL,
        total_reserved_rial BIGINT NOT NULL CHECK (total_reserved_rial > 0),
        status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'consumed', 'released')),
        allocations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
        pos_invoice_number TEXT NULL,
        pos_receipt_code TEXT NULL,
        actor_name TEXT NOT NULL DEFAULT 'customer',
        expires_at TIMESTAMPTZ NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (branch_id, order_id)
      );

      CREATE INDEX IF NOT EXISTS idx_wallet_reservations_customer
        ON customer_wallet_reservations (branch_id, customer_mobile, status, created_at DESC);

      CREATE TABLE IF NOT EXISTS customer_wallet_ledger (
        id TEXT PRIMARY KEY,
        branch_id TEXT NOT NULL,
        customer_mobile TEXT NOT NULL,
        entry_type TEXT NOT NULL CHECK (entry_type IN ('reward_grant', 'reserve', 'consume', 'release', 'expire')),
        amount_rial BIGINT NOT NULL CHECK (amount_rial > 0),
        signed_delta_rial BIGINT NOT NULL,
        available_after_rial BIGINT NOT NULL DEFAULT 0,
        reserved_after_rial BIGINT NOT NULL DEFAULT 0,
        order_id TEXT NULL,
        order_code TEXT NULL,
        campaign_id TEXT NULL,
        grant_id TEXT NULL,
        reservation_id TEXT NULL,
        channel TEXT NOT NULL DEFAULT 'online',
        actor_name TEXT NOT NULL DEFAULT 'system',
        note TEXT NOT NULL DEFAULT '',
        metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_wallet_ledger_customer_time
        ON customer_wallet_ledger (branch_id, customer_mobile, created_at DESC);

      ALTER TABLE IF EXISTS online_orders ADD COLUMN IF NOT EXISTS wallet_credit_used_rial BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE IF EXISTS online_orders ADD COLUMN IF NOT EXISTS gross_total_rial BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE IF EXISTS online_orders ADD COLUMN IF NOT EXISTS cashback_campaign_id TEXT NULL;
      ALTER TABLE IF EXISTS online_orders ADD COLUMN IF NOT EXISTS cashback_campaign_name TEXT NULL;
      ALTER TABLE IF EXISTS online_orders ADD COLUMN IF NOT EXISTS cashback_reward_rial BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE IF EXISTS online_orders ADD COLUMN IF NOT EXISTS cashback_expires_at TIMESTAMPTZ NULL;
      ALTER TABLE IF EXISTS online_orders ADD COLUMN IF NOT EXISTS cashback_awarded_at TIMESTAMPTZ NULL;
    `);
    ensuredBranches.add(branchId);
  })().finally(() => {
    ensurePromises.delete(branchId);
  });

  ensurePromises.set(branchId, task);
  return task;
}

async function getReadyCashbackPool(branchId?: string): Promise<{ pool: Pool | null; branchId: string }> {
  const safeBranch = normalizeBranchId(branchId);
  if (!isPostgresModeActive()) return { pool: null, branchId: safeBranch };
  const pool = await getPgPoolAsync(safeBranch);
  if (!pool) return { pool: null, branchId: safeBranch };
  await ensureCashbackWalletSchema(pool, safeBranch);
  return { pool, branchId: safeBranch };
}

// ---------------------------------------------------------------------------
// In-Memory Local Store + Per-Wallet Async Mutex (Concurrency-Safe)
// ---------------------------------------------------------------------------

interface LocalCashbackBranchStore {
  campaigns: Map<string, CashbackCampaignRecord>;
  wallets: Map<string, CustomerWalletRecord>; // keyed by mobile
  grants: Map<string, CustomerWalletGrantRecord>; // keyed by grant.id
  grantBySourceOrder: Map<string, string>; // sourceOrderId -> grant.id
  reservations: Map<string, CustomerWalletReservationRecord>; // keyed by reservation.id
  reservationByOrder: Map<string, string>; // orderId -> reservation.id
  ledger: CustomerWalletLedgerRecord[];
}

const localBranchStores = new Map<string, LocalCashbackBranchStore>();
const walletMutexQueues = new Map<string, Promise<unknown>>();

function getLocalCashbackStore(branchId: string): LocalCashbackBranchStore {
  const safe = normalizeBranchId(branchId);
  let store = localBranchStores.get(safe);
  if (!store) {
    store = {
      campaigns: new Map(),
      wallets: new Map(),
      grants: new Map(),
      grantBySourceOrder: new Map(),
      reservations: new Map(),
      reservationByOrder: new Map(),
      ledger: [],
    };
    localBranchStores.set(safe, store);
  }
  return store;
}

/**
 * Serializes concurrent operations on the same (branchId, customerMobile) wallet in local mode,
 * mirroring PostgreSQL row-level `SELECT ... FOR UPDATE` isolation.
 */
async function withLocalWalletLock<T>(
  branchId: string,
  customerMobile: string,
  fn: () => Promise<T> | T
): Promise<T> {
  const key = `${normalizeBranchId(branchId)}::${normalizeIranianMobile(customerMobile)}`;
  const prev = walletMutexQueues.get(key) || Promise.resolve();
  let releaseNext!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  const chained = prev.then(() => gate);
  walletMutexQueues.set(key, chained);

  await prev;
  try {
    return await fn();
  } finally {
    releaseNext();
    if (walletMutexQueues.get(key) === chained) {
      walletMutexQueues.delete(key);
    }
  }
}

export function resetLocalCashbackStoreForTests(branchId?: string): void {
  if (branchId) {
    localBranchStores.delete(normalizeBranchId(branchId));
  } else {
    localBranchStores.clear();
  }
}

function getOrCreateLocalWallet(
  store: LocalCashbackBranchStore,
  branchId: string,
  mobile: string,
  nowIso: string
): CustomerWalletRecord {
  let w = store.wallets.get(mobile);
  if (!w) {
    w = {
      branchId,
      customerMobile: mobile,
      availableRial: 0,
      reservedRial: 0,
      totalEarnedRial: 0,
      totalSpentRial: 0,
      totalExpiredRial: 0,
      updatedAt: nowIso,
    };
    store.wallets.set(mobile, w);
  }
  return w;
}

function recomputeLocalWalletBalances(
  store: LocalCashbackBranchStore,
  branchId: string,
  mobile: string,
  nowIso: string
): CustomerWalletRecord {
  const w = getOrCreateLocalWallet(store, branchId, mobile, nowIso);
  let avail = 0;
  let res = 0;
  for (const g of store.grants.values()) {
    if (g.customerMobile !== mobile) continue;
    if (g.status === 'active') {
      avail += toIntRial(g.remainingRial);
    }
    res += toIntRial(g.reservedRial);
  }
  w.availableRial = avail;
  w.reservedRial = res;
  w.updatedAt = nowIso;
  return w;
}

// ---------------------------------------------------------------------------
// Notification Hook (Plugged by onlineStoreRepo.ts so SMS stays fault-isolated)
// ---------------------------------------------------------------------------

export interface CashbackAwardNotificationPayload {
  branchId: string;
  customerMobile: string;
  customerName: string;
  orderId: string;
  orderCode: string;
  campaignId: string | null;
  campaignName: string;
  rewardRial: number;
  expiresAt: string;
  expiresAtJalali: string;
  sourceChannel: WalletGrantSourceChannel;
}

type CashbackNotificationHandler = (payload: CashbackAwardNotificationPayload) => Promise<void>;
let registeredNotificationHandler: CashbackNotificationHandler | null = null;

export function registerCashbackNotificationHandler(handler: CashbackNotificationHandler): void {
  registeredNotificationHandler = handler;
}

// ---------------------------------------------------------------------------
// Row Mappers (PostgreSQL -> Domain Types)
// ---------------------------------------------------------------------------

function mapCampaignRow(r: any): CashbackCampaignRecord {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    name: String(r.name),
    description: String(r.description || ''),
    productIds: Array.isArray(r.product_ids_json) ? r.product_ids_json.map(String) : [],
    startsAt: new Date(r.starts_at).toISOString(),
    endsAt: new Date(r.ends_at).toISOString(),
    cashbackPercent: Number(r.cashback_percent || 0),
    maxRewardRial: toIntRial(r.max_reward_rial),
    validityDays: Number(r.validity_days || 1),
    status: r.status as CashbackCampaignStatus,
    channelScope: (r.channel_scope || 'both') as CashbackChannelScope,
    autoAwardOnSepidarIngest: r.auto_award_on_sepidar_ingest !== false,
    priority: Number(r.priority || 0),
    createdBy: String(r.created_by || 'admin'),
    updatedBy: String(r.updated_by || 'admin'),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    ...(r.grants_count !== undefined
      ? {
          stats: {
            grantsCount: Number(r.grants_count || 0),
            totalGrantedRial: toIntRial(r.total_granted_rial),
          },
        }
      : {}),
  };
}

function mapGrantRow(r: any): CustomerWalletGrantRecord {
  const snap = r.campaign_snapshot_json && typeof r.campaign_snapshot_json === 'object'
    ? r.campaign_snapshot_json
    : {};
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    customerMobile: String(r.customer_mobile),
    campaignId: r.campaign_id ? String(r.campaign_id) : null,
    campaignName: String(r.campaign_name || ''),
    campaignSnapshot: {
      cashbackPercent: Number(snap.cashbackPercent || 0),
      maxRewardRial: toIntRial(snap.maxRewardRial),
      validityDays: Number(snap.validityDays || 1),
      channelScope: snap.channelScope,
    },
    sourceChannel: (r.source_channel || 'online') as WalletGrantSourceChannel,
    sourceOrderId: String(r.source_order_id),
    sourceOrderCode: String(r.source_order_code || ''),
    eligibleAmountRial: toIntRial(r.eligible_amount_rial),
    initialRial: toIntRial(r.initial_rial),
    remainingRial: toIntRial(r.remaining_rial),
    reservedRial: toIntRial(r.reserved_rial),
    status: r.status,
    grantedAt: new Date(r.granted_at).toISOString(),
    expiresAt: new Date(r.expires_at).toISOString(),
    expiredProcessedAt: r.expired_processed_at ? new Date(r.expired_processed_at).toISOString() : null,
  };
}

function mapReservationRow(r: any): CustomerWalletReservationRecord {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    orderId: String(r.order_id),
    orderCode: String(r.order_code || ''),
    channel: r.channel === 'pos_desk' ? 'pos_desk' : 'online',
    customerMobile: String(r.customer_mobile),
    totalReservedRial: toIntRial(r.total_reserved_rial),
    status: r.status,
    allocations: Array.isArray(r.allocations_json) ? r.allocations_json : [],
    posInvoiceNumber: r.pos_invoice_number ? String(r.pos_invoice_number) : null,
    posReceiptCode: r.pos_receipt_code ? String(r.pos_receipt_code) : null,
    actorName: String(r.actor_name || 'customer'),
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function mapLedgerRow(r: any): CustomerWalletLedgerRecord {
  return {
    id: String(r.id),
    branchId: String(r.branch_id),
    customerMobile: String(r.customer_mobile),
    entryType: r.entry_type as WalletLedgerEntryType,
    amountRial: toIntRial(r.amount_rial),
    signedDeltaRial: Number(r.signed_delta_rial || 0),
    availableAfterRial: toIntRial(r.available_after_rial),
    reservedAfterRial: toIntRial(r.reserved_after_rial),
    orderId: r.order_id ? String(r.order_id) : null,
    orderCode: r.order_code ? String(r.order_code) : null,
    campaignId: r.campaign_id ? String(r.campaign_id) : null,
    grantId: r.grant_id ? String(r.grant_id) : null,
    reservationId: r.reservation_id ? String(r.reservation_id) : null,
    channel: String(r.channel || 'online'),
    actorName: String(r.actor_name || 'system'),
    note: String(r.note || ''),
    metadata: r.metadata_json && typeof r.metadata_json === 'object' ? r.metadata_json : {},
    createdAt: new Date(r.created_at).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 1. Campaign Management (CRUD + Status Transitions)
// ---------------------------------------------------------------------------

export async function listCashbackCampaigns(
  branchId: string,
  filter?: { status?: CashbackCampaignStatus | 'all'; search?: string }
): Promise<CashbackCampaignRecord[]> {
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);
  const statusFilter = filter?.status && filter.status !== 'all' ? filter.status : null;
  const search = String(filter?.search || '').trim().toLowerCase();

  if (!pool) {
    const store = getLocalCashbackStore(safeBranch);
    const grantsByCamp = new Map<string, { count: number; total: number }>();
    for (const g of store.grants.values()) {
      if (!g.campaignId) continue;
      const cur = grantsByCamp.get(g.campaignId) || { count: 0, total: 0 };
      cur.count += 1;
      cur.total += g.initialRial;
      grantsByCamp.set(g.campaignId, cur);
    }

    return Array.from(store.campaigns.values())
      .filter((c) => {
        if (statusFilter && c.status !== statusFilter) return false;
        if (search && !c.name.toLowerCase().includes(search) && !c.description.toLowerCase().includes(search)) {
          return false;
        }
        return true;
      })
      .map((c) => {
        const st = grantsByCamp.get(c.id) || { count: 0, total: 0 };
        return {
          ...c,
          stats: { grantsCount: st.count, totalGrantedRial: st.total },
        };
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  const conditions = ['c.branch_id = $1'];
  const values: any[] = [safeBranch];
  if (statusFilter) {
    values.push(statusFilter);
    conditions.push(`c.status = $${values.length}`);
  }
  if (search) {
    values.push(`%${search}%`);
    conditions.push(`(LOWER(c.name) LIKE $${values.length} OR LOWER(c.description) LIKE $${values.length})`);
  }

  const res = await pool.query(
    `SELECT c.*,
            COALESCE(gs.grants_count, 0)::int AS grants_count,
            COALESCE(gs.total_granted_rial, 0)::bigint AS total_granted_rial
     FROM cashback_campaigns c
     LEFT JOIN (
       SELECT campaign_id, COUNT(*) AS grants_count, SUM(initial_rial) AS total_granted_rial
       FROM customer_wallet_grants
       WHERE branch_id = $1 AND campaign_id IS NOT NULL
       GROUP BY campaign_id
     ) gs ON gs.campaign_id = c.id
     WHERE ${conditions.join(' AND ')}
     ORDER BY c.updated_at DESC`,
    values
  );

  return res.rows.map(mapCampaignRow);
}

export async function getCashbackCampaignById(
  branchId: string,
  id: string
): Promise<CashbackCampaignRecord | null> {
  const safeId = String(id || '').trim();
  if (!safeId) return null;
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);

  if (!pool) {
    return getLocalCashbackStore(safeBranch).campaigns.get(safeId) || null;
  }

  const res = await pool.query(
    `SELECT * FROM cashback_campaigns WHERE branch_id = $1 AND id = $2 LIMIT 1`,
    [safeBranch, safeId]
  );
  return res.rows[0] ? mapCampaignRow(res.rows[0]) : null;
}

export async function upsertCashbackCampaign(
  branchId: string,
  input: UpsertCashbackCampaignInput,
  actorName: string
): Promise<CashbackCampaignRecord> {
  const validated = validateCashbackCampaignInput(input);
  if (validated.ok === false) {
    throw new Error(validated.error);
  }
  const data = validated.normalized;
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);
  const nowIso = new Date().toISOString();
  const id = data.id || `cbk-${crypto.randomUUID()}`;

  if (!pool) {
    const store = getLocalCashbackStore(safeBranch);
    const prev = store.campaigns.get(id);
    const rec: CashbackCampaignRecord = {
      id,
      branchId: safeBranch,
      name: data.name,
      description: data.description,
      productIds: data.productIds,
      startsAt: data.startsAt,
      endsAt: data.endsAt,
      cashbackPercent: data.cashbackPercent,
      maxRewardRial: data.maxRewardRial,
      validityDays: data.validityDays,
      status: data.status,
      channelScope: data.channelScope,
      autoAwardOnSepidarIngest: data.autoAwardOnSepidarIngest,
      priority: data.priority,
      createdBy: prev?.createdBy || actorName,
      updatedBy: actorName,
      createdAt: prev?.createdAt || nowIso,
      updatedAt: nowIso,
    };
    store.campaigns.set(id, rec);
    return rec;
  }

  const res = await pool.query(
    `INSERT INTO cashback_campaigns (
       id, branch_id, name, description, product_ids_json, starts_at, ends_at,
       cashback_percent, max_reward_rial, validity_days, status, channel_scope,
       auto_award_on_sepidar_ingest, priority, created_by, updated_by, created_at, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,NOW(),NOW()
     )
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       product_ids_json = EXCLUDED.product_ids_json,
       starts_at = EXCLUDED.starts_at,
       ends_at = EXCLUDED.ends_at,
       cashback_percent = EXCLUDED.cashback_percent,
       max_reward_rial = EXCLUDED.max_reward_rial,
       validity_days = EXCLUDED.validity_days,
       status = EXCLUDED.status,
       channel_scope = EXCLUDED.channel_scope,
       auto_award_on_sepidar_ingest = EXCLUDED.auto_award_on_sepidar_ingest,
       priority = EXCLUDED.priority,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()
     WHERE cashback_campaigns.branch_id = $2
     RETURNING *`,
    [
      id,
      safeBranch,
      data.name,
      data.description,
      JSON.stringify(data.productIds),
      data.startsAt,
      data.endsAt,
      data.cashbackPercent,
      data.maxRewardRial,
      data.validityDays,
      data.status,
      data.channelScope,
      data.autoAwardOnSepidarIngest,
      data.priority,
      actorName || 'admin',
    ]
  );

  if (!res.rows[0]) {
    throw new Error('کمپین مورد نظر در این شعبه یافت نشد.');
  }
  return mapCampaignRow(res.rows[0]);
}

export async function updateCashbackCampaignStatus(
  branchId: string,
  id: string,
  status: CashbackCampaignStatus,
  actorName: string
): Promise<CashbackCampaignRecord> {
  const validStatuses: CashbackCampaignStatus[] = ['draft', 'active', 'paused', 'ended'];
  if (!validStatuses.includes(status)) {
    throw new Error('وضعیت انتخاب‌شده برای کمپین معتبر نیست.');
  }
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);
  const safeId = String(id || '').trim();

  if (!pool) {
    const store = getLocalCashbackStore(safeBranch);
    const camp = store.campaigns.get(safeId);
    if (!camp) throw new Error('کمپین مورد نظر یافت نشد.');
    camp.status = status;
    camp.updatedBy = actorName || 'admin';
    camp.updatedAt = new Date().toISOString();
    return camp;
  }

  const res = await pool.query(
    `UPDATE cashback_campaigns
     SET status = $3, updated_by = $4, updated_at = NOW()
     WHERE branch_id = $1 AND id = $2
     RETURNING *`,
    [safeBranch, safeId, status, actorName || 'admin']
  );
  if (!res.rows[0]) {
    throw new Error('کمپین مورد نظر یافت نشد.');
  }
  return mapCampaignRow(res.rows[0]);
}

export async function deleteCashbackCampaign(branchId: string, id: string): Promise<void> {
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);
  const safeId = String(id || '').trim();

  if (!pool) {
    const store = getLocalCashbackStore(safeBranch);
    const hasGrants = Array.from(store.grants.values()).some((g) => g.campaignId === safeId);
    if (hasGrants) {
      throw new Error('این کمپین دارای پاداش تخصیص‌داده‌شده است و نمی‌توان آن را حذف کرد؛ وضعیت آن را به «پایان‌یافته» تغییر دهید.');
    }
    store.campaigns.delete(safeId);
    return;
  }

  const grantsRes = await pool.query(
    `SELECT 1 FROM customer_wallet_grants WHERE branch_id = $1 AND campaign_id = $2 LIMIT 1`,
    [safeBranch, safeId]
  );
  if (grantsRes.rows.length > 0) {
    throw new Error('این کمپین دارای پاداش تخصیص‌داده‌شده است و نمی‌توان آن را حذف کرد؛ وضعیت آن را به «پایان‌یافته» تغییر دهید.');
  }
  await pool.query(`DELETE FROM cashback_campaigns WHERE branch_id = $1 AND id = $2`, [safeBranch, safeId]);
}

// ---------------------------------------------------------------------------
// 2. Internal PG Helpers (Executed Inside Active Transactions with Row Locks)
// ---------------------------------------------------------------------------

async function ensureAndLockWalletPg(
  client: PoolClient,
  branchId: string,
  mobile: string
): Promise<CustomerWalletRecord> {
  await client.query(
    `INSERT INTO customer_wallets (branch_id, customer_mobile)
     VALUES ($1, $2)
     ON CONFLICT (branch_id, customer_mobile) DO NOTHING`,
    [branchId, mobile]
  );
  const res = await client.query(
    `SELECT * FROM customer_wallets
     WHERE branch_id = $1 AND customer_mobile = $2
     FOR UPDATE`,
    [branchId, mobile]
  );
  const r = res.rows[0];
  return {
    branchId: String(r.branch_id),
    customerMobile: String(r.customer_mobile),
    availableRial: toIntRial(r.available_rial),
    reservedRial: toIntRial(r.reserved_rial),
    totalEarnedRial: toIntRial(r.total_earned_rial),
    totalSpentRial: toIntRial(r.total_spent_rial),
    totalExpiredRial: toIntRial(r.total_expired_rial),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

async function expireCustomerGrantsInPgTx(
  client: PoolClient,
  branchId: string,
  mobile: string,
  now: Date
): Promise<{ expiredCount: number; expiredAmountRial: number; wallet: CustomerWalletRecord }> {
  const wallet = await ensureAndLockWalletPg(client, branchId, mobile);
  const nowIso = now.toISOString();

  const overdueRes = await client.query(
    `SELECT * FROM customer_wallet_grants
     WHERE branch_id = $1
       AND customer_mobile = $2
       AND status = 'active'
       AND expires_at <= $3
     ORDER BY expires_at ASC
     FOR UPDATE`,
    [branchId, mobile, nowIso]
  );

  let expiredCount = 0;
  let expiredAmountRial = 0;

  for (const row of overdueRes.rows) {
    const rem = toIntRial(row.remaining_rial);
    const resv = toIntRial(row.reserved_rial);

    if (rem > 0) {
      const nextStatus = resv > 0 ? 'active' : 'expired';
      await client.query(
        `UPDATE customer_wallet_grants
         SET remaining_rial = 0,
             status = $2,
             expired_processed_at = $3
         WHERE id = $1`,
        [row.id, nextStatus, nowIso]
      );
      expiredCount++;
      expiredAmountRial += rem;
      wallet.availableRial = Math.max(0, wallet.availableRial - rem);
      wallet.totalExpiredRial += rem;

      await insertLedgerEntryPg(client, {
        branchId,
        customerMobile: mobile,
        entryType: 'expire',
        amountRial: rem,
        signedDeltaRial: -rem,
        availableAfterRial: wallet.availableRial,
        reservedAfterRial: wallet.reservedRial,
        orderId: row.source_order_id ? String(row.source_order_id) : null,
        orderCode: row.source_order_code ? String(row.source_order_code) : null,
        campaignId: row.campaign_id ? String(row.campaign_id) : null,
        grantId: String(row.id),
        channel: String(row.source_channel || 'online'),
        actorName: 'system',
        note: `انقضای اعتبار پاداش کمپین «${row.campaign_name}»`,
        createdAt: nowIso,
      });
    } else if (resv === 0) {
      await client.query(
        `UPDATE customer_wallet_grants
         SET status = 'expired', expired_processed_at = $2
         WHERE id = $1`,
        [row.id, nowIso]
      );
    }
  }

  if (expiredAmountRial > 0) {
    await client.query(
      `UPDATE customer_wallets
       SET available_rial = $3,
           total_expired_rial = $4,
           updated_at = NOW()
       WHERE branch_id = $1 AND customer_mobile = $2`,
      [branchId, mobile, wallet.availableRial, wallet.totalExpiredRial]
    );
  }

  return { expiredCount, expiredAmountRial, wallet };
}

async function insertLedgerEntryPg(
  client: PoolClient,
  entry: {
    branchId: string;
    customerMobile: string;
    entryType: WalletLedgerEntryType;
    amountRial: number;
    signedDeltaRial: number;
    availableAfterRial: number;
    reservedAfterRial: number;
    orderId?: string | null;
    orderCode?: string | null;
    campaignId?: string | null;
    grantId?: string | null;
    reservationId?: string | null;
    channel: string;
    actorName: string;
    note: string;
    metadata?: Record<string, unknown>;
    createdAt?: string;
  }
): Promise<string> {
  const id = `wled-${crypto.randomUUID()}`;
  await client.query(
    `INSERT INTO customer_wallet_ledger (
       id, branch_id, customer_mobile, entry_type, amount_rial, signed_delta_rial,
       available_after_rial, reserved_after_rial, order_id, order_code, campaign_id,
       grant_id, reservation_id, channel, actor_name, note, metadata_json, created_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18)`,
    [
      id,
      entry.branchId,
      entry.customerMobile,
      entry.entryType,
      toIntRial(entry.amountRial),
      Math.trunc(entry.signedDeltaRial),
      toIntRial(entry.availableAfterRial),
      toIntRial(entry.reservedAfterRial),
      entry.orderId || null,
      entry.orderCode || null,
      entry.campaignId || null,
      entry.grantId || null,
      entry.reservationId || null,
      entry.channel || 'online',
      entry.actorName || 'system',
      entry.note || '',
      JSON.stringify(entry.metadata || {}),
      entry.createdAt || new Date().toISOString(),
    ]
  );
  return id;
}

function expireCustomerGrantsLocalUnlocked(
  store: LocalCashbackBranchStore,
  branchId: string,
  mobile: string,
  now: Date
): { expiredCount: number; expiredAmountRial: number; wallet: CustomerWalletRecord } {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const wallet = getOrCreateLocalWallet(store, branchId, mobile, nowIso);

  const overdue = Array.from(store.grants.values())
    .filter(
      (g) =>
        g.customerMobile === mobile &&
        g.status === 'active' &&
        new Date(g.expiresAt).getTime() <= nowMs
    )
    .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());

  let expiredCount = 0;
  let expiredAmountRial = 0;

  for (const g of overdue) {
    const rem = toIntRial(g.remainingRial);
    const resv = toIntRial(g.reservedRial);
    if (rem > 0) {
      g.remainingRial = 0;
      g.status = resv > 0 ? 'active' : 'expired';
      g.expiredProcessedAt = nowIso;
      expiredCount++;
      expiredAmountRial += rem;
      wallet.totalExpiredRial += rem;
      recomputeLocalWalletBalances(store, branchId, mobile, nowIso);
      store.ledger.unshift({
        id: `wled-${crypto.randomUUID()}`,
        branchId,
        customerMobile: mobile,
        entryType: 'expire',
        amountRial: rem,
        signedDeltaRial: -rem,
        availableAfterRial: wallet.availableRial,
        reservedAfterRial: wallet.reservedRial,
        orderId: g.sourceOrderId,
        orderCode: g.sourceOrderCode,
        campaignId: g.campaignId,
        grantId: g.id,
        reservationId: null,
        channel: g.sourceChannel,
        actorName: 'system',
        note: `انقضای اعتبار پاداش کمپین «${g.campaignName}»`,
        createdAt: nowIso,
      });
    } else if (resv === 0) {
      g.status = 'expired';
      g.expiredProcessedAt = nowIso;
    }
  }

  recomputeLocalWalletBalances(store, branchId, mobile, nowIso);
  return { expiredCount, expiredAmountRial, wallet };
}

// ---------------------------------------------------------------------------
// 3. Public Expiry Sweep & POS Desk Expired Reservation Cleanup
// ---------------------------------------------------------------------------

export async function expireOverdueWalletGrants(
  branchId: string,
  customerMobile?: string,
  now = new Date()
): Promise<{ expiredCount: number; expiredAmountRial: number }> {
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);
  const mobile = customerMobile ? normalizeIranianMobile(customerMobile) : '';

  if (!pool) {
    const store = getLocalCashbackStore(safeBranch);
    const targetMobiles = mobile
      ? [mobile]
      : Array.from(new Set(Array.from(store.grants.values()).map((g) => g.customerMobile)));
    let totalCount = 0;
    let totalAmt = 0;
    for (const m of targetMobiles) {
      const res = await withLocalWalletLock(safeBranch, m, () =>
        expireCustomerGrantsLocalUnlocked(store, safeBranch, m, now)
      );
      totalCount += res.expiredCount;
      totalAmt += res.expiredAmountRial;
    }
    return { expiredCount: totalCount, expiredAmountRial: totalAmt };
  }

  const nowIso = now.toISOString();
  const targetMobiles = mobile
    ? [mobile]
    : (
        await pool.query(
          `SELECT DISTINCT customer_mobile
           FROM customer_wallet_grants
           WHERE branch_id = $1 AND status = 'active' AND expires_at <= $2`,
          [safeBranch, nowIso]
        )
      ).rows.map((r) => String(r.customer_mobile));

  let totalCount = 0;
  let totalAmt = 0;

  for (const m of targetMobiles) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const res = await expireCustomerGrantsInPgTx(client, safeBranch, m, now);
      await client.query('COMMIT');
      totalCount += res.expiredCount;
      totalAmt += res.expiredAmountRial;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  return { expiredCount: totalCount, expiredAmountRial: totalAmt };
}

export async function releaseExpiredPosDeskReservations(
  branchId: string,
  now = new Date()
): Promise<number> {
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);
  const nowIso = now.toISOString();

  if (!pool) {
    const store = getLocalCashbackStore(safeBranch);
    const expired = Array.from(store.reservations.values()).filter(
      (r) =>
        r.channel === 'pos_desk' &&
        r.status === 'reserved' &&
        r.expiresAt &&
        new Date(r.expiresAt).getTime() <= now.getTime()
    );
    for (const r of expired) {
      await releaseWalletReservationForOrder({
        branchId: safeBranch,
        orderId: r.orderId,
        actorName: 'system',
        reason: 'انقضای مهلت رزرو میز صندوق',
        now,
      });
    }
    return expired.length;
  }

  const res = await pool.query(
    `SELECT order_id FROM customer_wallet_reservations
     WHERE branch_id = $1 AND channel = 'pos_desk' AND status = 'reserved'
       AND expires_at IS NOT NULL AND expires_at <= $2`,
    [safeBranch, nowIso]
  );
  for (const row of res.rows) {
    await releaseWalletReservationForOrder({
      branchId: safeBranch,
      orderId: String(row.order_id),
      actorName: 'system',
      reason: 'انقضای مهلت رزرو میز صندوق',
      now,
    });
  }
  return res.rows.length;
}

// ---------------------------------------------------------------------------
// 4. Customer Wallet Summary & Checkout Preview
// ---------------------------------------------------------------------------

export async function getCustomerWalletSummary(
  branchId: string,
  rawMobile: string,
  now = new Date()
): Promise<CustomerWalletSummaryPayload> {
  const mobile = normalizeIranianMobile(rawMobile);
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);

  if (!isValidIranianMobile(mobile)) {
    return {
      branchId: safeBranch,
      customerMobile: mobile,
      availableRial: 0,
      reservedRial: 0,
      totalEarnedRial: 0,
      totalSpentRial: 0,
      totalExpiredRial: 0,
      activeGrants: [],
      activeReservations: [],
      recentLedger: [],
      nextExpiringGrant: null,
    };
  }

  await releaseExpiredPosDeskReservations(safeBranch, now).catch(() => {});
  await expireOverdueWalletGrants(safeBranch, mobile, now);

  if (!pool) {
    const store = getLocalCashbackStore(safeBranch);
    const w = store.wallets.get(mobile);
    const activeGrants = Array.from(store.grants.values())
      .filter(
        (g) =>
          g.customerMobile === mobile &&
          g.status === 'active' &&
          g.remainingRial > 0 &&
          new Date(g.expiresAt).getTime() > now.getTime()
      )
      .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());

    const activeReservations = Array.from(store.reservations.values())
      .filter((r) => r.customerMobile === mobile && r.status === 'reserved')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const recentLedger = store.ledger
      .filter((l) => l.customerMobile === mobile)
      .slice(0, 50);

    return {
      branchId: safeBranch,
      customerMobile: mobile,
      availableRial: w?.availableRial || 0,
      reservedRial: w?.reservedRial || 0,
      totalEarnedRial: w?.totalEarnedRial || 0,
      totalSpentRial: w?.totalSpentRial || 0,
      totalExpiredRial: w?.totalExpiredRial || 0,
      activeGrants,
      activeReservations,
      recentLedger,
      nextExpiringGrant: activeGrants[0] || null,
    };
  }

  const nowIso = now.toISOString();
  const [walletRes, grantsRes, resvRes, ledgerRes] = await Promise.all([
    pool.query(
      `SELECT * FROM customer_wallets WHERE branch_id = $1 AND customer_mobile = $2 LIMIT 1`,
      [safeBranch, mobile]
    ),
    pool.query(
      `SELECT * FROM customer_wallet_grants
       WHERE branch_id = $1 AND customer_mobile = $2
         AND status = 'active' AND remaining_rial > 0 AND expires_at > $3
       ORDER BY expires_at ASC, granted_at ASC`,
      [safeBranch, mobile, nowIso]
    ),
    pool.query(
      `SELECT * FROM customer_wallet_reservations
       WHERE branch_id = $1 AND customer_mobile = $2 AND status = 'reserved'
       ORDER BY created_at DESC`,
      [safeBranch, mobile]
    ),
    pool.query(
      `SELECT * FROM customer_wallet_ledger
       WHERE branch_id = $1 AND customer_mobile = $2
       ORDER BY created_at DESC
       LIMIT 50`,
      [safeBranch, mobile]
    ),
  ]);

  const wr = walletRes.rows[0];
  const activeGrants = grantsRes.rows.map(mapGrantRow);
  const activeReservations = resvRes.rows.map(mapReservationRow);
  const recentLedger = ledgerRes.rows.map(mapLedgerRow);

  return {
    branchId: safeBranch,
    customerMobile: mobile,
    availableRial: wr ? toIntRial(wr.available_rial) : 0,
    reservedRial: wr ? toIntRial(wr.reserved_rial) : 0,
    totalEarnedRial: wr ? toIntRial(wr.total_earned_rial) : 0,
    totalSpentRial: wr ? toIntRial(wr.total_spent_rial) : 0,
    totalExpiredRial: wr ? toIntRial(wr.total_expired_rial) : 0,
    activeGrants,
    activeReservations,
    recentLedger,
    nextExpiringGrant: activeGrants[0] || null,
  };
}

export async function previewOrderCashbackAndWallet(params: {
  branchId: string;
  customerMobile?: string;
  lines: CashbackEligibleOrderLine[];
  orderProductsSubtotalRial: number;
  promoDiscountRial?: number;
  deliveryFeeRial?: number;
  packagingFeeRial?: number;
  useWalletCredit?: boolean;
  requestedWalletCreditRial?: number;
  channel?: 'online' | 'pos';
  now?: Date;
}): Promise<OrderWalletAndCashbackPreview> {
  const now = params.now || new Date();
  const subtotal = toIntRial(params.orderProductsSubtotalRial);
  const promoDiscount = Math.min(subtotal, toIntRial(params.promoDiscountRial));
  const deliveryFee = toIntRial(params.deliveryFeeRial);
  const packagingFee = toIntRial(params.packagingFeeRial);
  const grossTotalRial = Math.max(0, subtotal + deliveryFee + packagingFee - promoDiscount);

  let availableWalletRial = 0;
  if (params.customerMobile && isValidIranianMobile(params.customerMobile)) {
    const summary = await getCustomerWalletSummary(params.branchId, params.customerMobile, now);
    availableWalletRial = summary.availableRial;
  }

  const usableWalletRial = Math.min(availableWalletRial, grossTotalRial);
  let requestedWalletRial = 0;
  if (params.useWalletCredit) {
    requestedWalletRial =
      params.requestedWalletCreditRial !== undefined && params.requestedWalletCreditRial > 0
        ? Math.min(toIntRial(params.requestedWalletCreditRial), usableWalletRial)
        : usableWalletRial;
  } else if (params.requestedWalletCreditRial && params.requestedWalletCreditRial > 0) {
    requestedWalletRial = Math.min(toIntRial(params.requestedWalletCreditRial), usableWalletRial);
  }

  const appliedWalletRial = Math.min(requestedWalletRial, usableWalletRial);
  const finalPayableRial = Math.max(0, grossTotalRial - appliedWalletRial);

  const campaigns = await listCashbackCampaigns(params.branchId, { status: 'active' });
  const adjustedLines = computeAdjustedEligibleProductLines({
    lines: params.lines,
    orderProductsSubtotalRial: subtotal,
    promoDiscountRial: promoDiscount,
    grossOrderTotalRial: grossTotalRial,
    walletCreditUsedRial: appliedWalletRial,
  });

  const cashback = selectBestCashbackCampaignForOrder({
    campaigns,
    lines: adjustedLines,
    channel: params.channel || 'online',
    evaluatedAt: now,
  });

  return {
    availableWalletRial,
    usableWalletRial,
    requestedWalletRial,
    appliedWalletRial,
    grossTotalRial,
    finalPayableRial,
    cashback,
  };
}

// ---------------------------------------------------------------------------
// 5. Atomic Wallet Credit Reservation (FEFO + Concurrency Protected)
// ---------------------------------------------------------------------------

export async function reserveWalletCreditForOrder(params: {
  branchId: string;
  orderId: string;
  orderCode: string;
  customerMobile: string;
  requestedAmountRial: number;
  maxPayableRial: number;
  channel: 'online' | 'pos_desk';
  actorName: string;
  posInvoiceNumber?: string;
  expiresAt?: string;
  now?: Date;
  pgClient?: PoolClient;
}): Promise<{
  ok: boolean;
  reservedRial: number;
  reservation: CustomerWalletReservationRecord | null;
  error?: string;
}> {
  const mobile = normalizeIranianMobile(params.customerMobile);
  if (!isValidIranianMobile(mobile)) {
    return { ok: false, reservedRial: 0, reservation: null, error: 'شماره موبایل مشتری معتبر نیست.' };
  }

  const cappedTarget = Math.min(toIntRial(params.requestedAmountRial), toIntRial(params.maxPayableRial));
  if (cappedTarget <= 0) {
    return { ok: true, reservedRial: 0, reservation: null };
  }

  const now = params.now || new Date();
  const nowIso = now.toISOString();
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(params.branchId);

  // Local concurrency-safe path
  if (!pool && !params.pgClient) {
    return withLocalWalletLock(safeBranch, mobile, () => {
      const store = getLocalCashbackStore(safeBranch);
      // Idempotent check for same orderId
      const existingId = store.reservationByOrder.get(params.orderId);
      if (existingId) {
        const existing = store.reservations.get(existingId);
        if (existing && existing.status === 'reserved') {
          return { ok: true, reservedRial: existing.totalReservedRial, reservation: existing };
        }
        if (existing && existing.status === 'consumed') {
          return { ok: true, reservedRial: existing.totalReservedRial, reservation: existing };
        }
      }

      expireCustomerGrantsLocalUnlocked(store, safeBranch, mobile, now);

      const customerGrants = Array.from(store.grants.values()).filter(
        (g) => g.customerMobile === mobile
      );
      const plan = planFefoWalletAllocation({
        grants: customerGrants,
        requestedAmountRial: cappedTarget,
        now,
      });

      if (plan.totalAllocatedRial <= 0) {
        return {
          ok: false,
          reservedRial: 0,
          reservation: null,
          error: 'اعتبار قابل‌استفاده‌ای در کیف پول شما باقی نمانده است (ممکن است در سفارش دیگری رزرو شده باشد).',
        };
      }

      const reservationId = `wres-${crypto.randomUUID()}`;
      const posReceiptCode =
        params.channel === 'pos_desk'
          ? `WLT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
          : null;

      for (const alloc of plan.allocations) {
        const g = store.grants.get(alloc.grantId)!;
        g.remainingRial = Math.max(0, g.remainingRial - alloc.amountRial);
        g.reservedRial += alloc.amountRial;
      }

      const wallet = recomputeLocalWalletBalances(store, safeBranch, mobile, nowIso);
      const reservation: CustomerWalletReservationRecord = {
        id: reservationId,
        branchId: safeBranch,
        orderId: params.orderId,
        orderCode: params.orderCode,
        channel: params.channel,
        customerMobile: mobile,
        totalReservedRial: plan.totalAllocatedRial,
        status: 'reserved',
        allocations: plan.allocations,
        posInvoiceNumber: params.posInvoiceNumber || null,
        posReceiptCode,
        actorName: params.actorName || 'customer',
        expiresAt: params.expiresAt || null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      store.reservations.set(reservationId, reservation);
      store.reservationByOrder.set(params.orderId, reservationId);

      store.ledger.unshift({
        id: `wled-${crypto.randomUUID()}`,
        branchId: safeBranch,
        customerMobile: mobile,
        entryType: 'reserve',
        amountRial: plan.totalAllocatedRial,
        signedDeltaRial: -plan.totalAllocatedRial,
        availableAfterRial: wallet.availableRial,
        reservedAfterRial: wallet.reservedRial,
        orderId: params.orderId,
        orderCode: params.orderCode,
        campaignId: null,
        grantId: plan.allocations[0]?.grantId || null,
        reservationId,
        channel: params.channel,
        actorName: params.actorName || 'customer',
        note:
          params.channel === 'pos_desk'
            ? `رزرو اعتبار در میز صندوق (${posReceiptCode})`
            : `رزرو اعتبار هنگام شروع پرداخت سفارش ${params.orderCode}`,
        metadata: { allocations: plan.allocations, posReceiptCode },
        createdAt: nowIso,
      });

      return { ok: true, reservedRial: plan.totalAllocatedRial, reservation };
    });
  }

  // PostgreSQL ACID transaction with SELECT ... FOR UPDATE
  const ownClient = !params.pgClient;
  const client = params.pgClient || (await pool!.connect());

  try {
    if (ownClient) await client.query('BEGIN');

    // Lock wallet row first so all operations on this customer serialize cleanly
    await expireCustomerGrantsInPgTx(client, safeBranch, mobile, now);

    const existingRes = await client.query(
      `SELECT * FROM customer_wallet_reservations
       WHERE branch_id = $1 AND order_id = $2
       FOR UPDATE`,
      [safeBranch, params.orderId]
    );
    if (existingRes.rows[0]) {
      const ex = mapReservationRow(existingRes.rows[0]);
      if (ex.status === 'reserved' || ex.status === 'consumed') {
        if (ownClient) await client.query('COMMIT');
        return { ok: true, reservedRial: ex.totalReservedRial, reservation: ex };
      }
    }

    const grantsRes = await client.query(
      `SELECT * FROM customer_wallet_grants
       WHERE branch_id = $1 AND customer_mobile = $2
         AND status = 'active' AND remaining_rial > 0 AND expires_at > $3
       ORDER BY expires_at ASC, granted_at ASC
       FOR UPDATE`,
      [safeBranch, mobile, nowIso]
    );

    const lockedGrants = grantsRes.rows.map(mapGrantRow);
    const plan = planFefoWalletAllocation({
      grants: lockedGrants,
      requestedAmountRial: cappedTarget,
      now,
    });

    if (plan.totalAllocatedRial <= 0) {
      if (ownClient) await client.query('ROLLBACK');
      return {
        ok: false,
        reservedRial: 0,
        reservation: null,
        error: 'اعتبار قابل‌استفاده‌ای در کیف پول شما باقی نمانده است (ممکن است در سفارش دیگری رزرو شده باشد).',
      };
    }

    for (const alloc of plan.allocations) {
      await client.query(
        `UPDATE customer_wallet_grants
         SET remaining_rial = remaining_rial - $2,
             reserved_rial = reserved_rial + $2
         WHERE id = $1`,
        [alloc.grantId, alloc.amountRial]
      );
    }

    const walletUpdateRes = await client.query(
      `UPDATE customer_wallets
       SET available_rial = GREATEST(0, available_rial - $3),
           reserved_rial = reserved_rial + $3,
           updated_at = NOW()
       WHERE branch_id = $1 AND customer_mobile = $2
       RETURNING available_rial, reserved_rial`,
      [safeBranch, mobile, plan.totalAllocatedRial]
    );
    const availAfter = toIntRial(walletUpdateRes.rows[0]?.available_rial);
    const resvAfter = toIntRial(walletUpdateRes.rows[0]?.reserved_rial);

    const reservationId = `wres-${crypto.randomUUID()}`;
    const posReceiptCode =
      params.channel === 'pos_desk'
        ? `WLT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`
        : null;

    const insRes = await client.query(
      `INSERT INTO customer_wallet_reservations (
         id, branch_id, order_id, order_code, channel, customer_mobile,
         total_reserved_rial, status, allocations_json, pos_invoice_number,
         pos_receipt_code, actor_name, expires_at, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,'reserved',$8::jsonb,$9,$10,$11,$12,NOW(),NOW())
       RETURNING *`,
      [
        reservationId,
        safeBranch,
        params.orderId,
        params.orderCode,
        params.channel,
        mobile,
        plan.totalAllocatedRial,
        JSON.stringify(plan.allocations),
        params.posInvoiceNumber || null,
        posReceiptCode,
        params.actorName || 'customer',
        params.expiresAt || null,
      ]
    );

    await insertLedgerEntryPg(client, {
      branchId: safeBranch,
      customerMobile: mobile,
      entryType: 'reserve',
      amountRial: plan.totalAllocatedRial,
      signedDeltaRial: -plan.totalAllocatedRial,
      availableAfterRial: availAfter,
      reservedAfterRial: resvAfter,
      orderId: params.orderId,
      orderCode: params.orderCode,
      grantId: plan.allocations[0]?.grantId || null,
      reservationId,
      channel: params.channel,
      actorName: params.actorName || 'customer',
      note:
        params.channel === 'pos_desk'
          ? `رزرو اعتبار در میز صندوق (${posReceiptCode})`
          : `رزرو اعتبار هنگام شروع پرداخت سفارش ${params.orderCode}`,
      metadata: { allocations: plan.allocations, posReceiptCode },
      createdAt: nowIso,
    });

    if (ownClient) await client.query('COMMIT');
    return {
      ok: true,
      reservedRial: plan.totalAllocatedRial,
      reservation: mapReservationRow(insRes.rows[0]),
    };
  } catch (err) {
    if (ownClient) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (ownClient) client.release();
  }
}

// ---------------------------------------------------------------------------
// 6. Commit (Finalize Consume) Wallet Reservation on Payment Success (Idempotent)
// ---------------------------------------------------------------------------

export async function commitWalletReservationForOrder(params: {
  branchId: string;
  orderId: string;
  actorName: string;
  posInvoiceNumber?: string;
  note?: string;
  now?: Date;
  pgClient?: PoolClient;
}): Promise<{
  committed: boolean;
  alreadyCommitted: boolean;
  consumedRial: number;
  reservation: CustomerWalletReservationRecord | null;
}> {
  const now = params.now || new Date();
  const nowIso = now.toISOString();
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(params.branchId);

  if (!pool && !params.pgClient) {
    const store = getLocalCashbackStore(safeBranch);
    const resvId = store.reservationByOrder.get(params.orderId);
    if (!resvId) {
      return { committed: false, alreadyCommitted: false, consumedRial: 0, reservation: null };
    }
    const existingResv = store.reservations.get(resvId);
    if (!existingResv) {
      return { committed: false, alreadyCommitted: false, consumedRial: 0, reservation: null };
    }

    return withLocalWalletLock(safeBranch, existingResv.customerMobile, () => {
      const resv = store.reservations.get(resvId);
      if (!resv) {
        return { committed: false, alreadyCommitted: false, consumedRial: 0, reservation: null };
      }
      if (resv.status === 'consumed') {
        return {
          committed: true,
          alreadyCommitted: true,
          consumedRial: resv.totalReservedRial,
          reservation: resv,
        };
      }
      if (resv.status !== 'reserved') {
        return { committed: false, alreadyCommitted: false, consumedRial: 0, reservation: resv };
      }

      for (const alloc of resv.allocations) {
        const g = store.grants.get(alloc.grantId);
        if (g) {
          g.reservedRial = Math.max(0, g.reservedRial - alloc.amountRial);
          if (g.remainingRial === 0 && g.reservedRial === 0) {
            g.status = new Date(g.expiresAt).getTime() <= now.getTime() ? 'expired' : 'exhausted';
          }
        }
      }

      resv.status = 'consumed';
      if (params.posInvoiceNumber) resv.posInvoiceNumber = params.posInvoiceNumber;
      resv.updatedAt = nowIso;

      const wallet = getOrCreateLocalWallet(store, safeBranch, resv.customerMobile, nowIso);
      wallet.totalSpentRial += resv.totalReservedRial;
      recomputeLocalWalletBalances(store, safeBranch, resv.customerMobile, nowIso);

      store.ledger.unshift({
        id: `wled-${crypto.randomUUID()}`,
        branchId: safeBranch,
        customerMobile: resv.customerMobile,
        entryType: 'consume',
        amountRial: resv.totalReservedRial,
        signedDeltaRial: 0, // already deducted from available on reserve; now finalized from reserved
        availableAfterRial: wallet.availableRial,
        reservedAfterRial: wallet.reservedRial,
        orderId: resv.orderId,
        orderCode: resv.orderCode,
        campaignId: null,
        grantId: resv.allocations[0]?.grantId || null,
        reservationId: resv.id,
        channel: resv.channel,
        actorName: params.actorName || 'system',
        note:
          params.note ||
          (resv.channel === 'pos_desk'
            ? `مصرف قطعی اعتبار در صندوق سپیدار${resv.posInvoiceNumber ? ` (فاکتور ${resv.posInvoiceNumber})` : ''}`
            : `مصرف قطعی اعتبار پس از پرداخت موفق سفارش ${resv.orderCode}`),
        metadata: {
          allocations: resv.allocations,
          posInvoiceNumber: resv.posInvoiceNumber,
          posReceiptCode: resv.posReceiptCode,
        },
        createdAt: nowIso,
      });

      return {
        committed: true,
        alreadyCommitted: false,
        consumedRial: resv.totalReservedRial,
        reservation: resv,
      };
    });
  }

  const ownClient = !params.pgClient;
  const client = params.pgClient || (await pool!.connect());

  try {
    if (ownClient) await client.query('BEGIN');

    const resvRes = await client.query(
      `SELECT * FROM customer_wallet_reservations
       WHERE branch_id = $1 AND order_id = $2
       FOR UPDATE`,
      [safeBranch, params.orderId]
    );
    if (!resvRes.rows[0]) {
      if (ownClient) await client.query('COMMIT');
      return { committed: false, alreadyCommitted: false, consumedRial: 0, reservation: null };
    }

    const resv = mapReservationRow(resvRes.rows[0]);
    if (resv.status === 'consumed') {
      if (ownClient) await client.query('COMMIT');
      return {
        committed: true,
        alreadyCommitted: true,
        consumedRial: resv.totalReservedRial,
        reservation: resv,
      };
    }
    if (resv.status !== 'reserved') {
      if (ownClient) await client.query('COMMIT');
      return { committed: false, alreadyCommitted: false, consumedRial: 0, reservation: resv };
    }

    await ensureAndLockWalletPg(client, safeBranch, resv.customerMobile);

    for (const alloc of resv.allocations) {
      const gRes = await client.query(
        `SELECT id, remaining_rial, reserved_rial, expires_at
         FROM customer_wallet_grants WHERE id = $1 FOR UPDATE`,
        [alloc.grantId]
      );
      if (gRes.rows[0]) {
        const nextReserved = Math.max(0, toIntRial(gRes.rows[0].reserved_rial) - alloc.amountRial);
        const rem = toIntRial(gRes.rows[0].remaining_rial);
        const nextStatus =
          rem === 0 && nextReserved === 0
            ? new Date(gRes.rows[0].expires_at).getTime() <= now.getTime()
              ? 'expired'
              : 'exhausted'
            : 'active';
        await client.query(
          `UPDATE customer_wallet_grants
           SET reserved_rial = $2, status = $3
           WHERE id = $1`,
          [alloc.grantId, nextReserved, nextStatus]
        );
      }
    }

    const walletRes = await client.query(
      `UPDATE customer_wallets
       SET reserved_rial = GREATEST(0, reserved_rial - $3),
           total_spent_rial = total_spent_rial + $3,
           updated_at = NOW()
       WHERE branch_id = $1 AND customer_mobile = $2
       RETURNING available_rial, reserved_rial`,
      [safeBranch, resv.customerMobile, resv.totalReservedRial]
    );
    const availAfter = toIntRial(walletRes.rows[0]?.available_rial);
    const resvAfter = toIntRial(walletRes.rows[0]?.reserved_rial);

    const updRes = await client.query(
      `UPDATE customer_wallet_reservations
       SET status = 'consumed',
           pos_invoice_number = COALESCE($2, pos_invoice_number),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [resv.id, params.posInvoiceNumber || null]
    );
    const updatedResv = mapReservationRow(updRes.rows[0]);

    await insertLedgerEntryPg(client, {
      branchId: safeBranch,
      customerMobile: resv.customerMobile,
      entryType: 'consume',
      amountRial: resv.totalReservedRial,
      signedDeltaRial: 0,
      availableAfterRial: availAfter,
      reservedAfterRial: resvAfter,
      orderId: resv.orderId,
      orderCode: resv.orderCode,
      grantId: resv.allocations[0]?.grantId || null,
      reservationId: resv.id,
      channel: resv.channel,
      actorName: params.actorName || 'system',
      note:
        params.note ||
        (resv.channel === 'pos_desk'
          ? `مصرف قطعی اعتبار در صندوق سپیدار${updatedResv.posInvoiceNumber ? ` (فاکتور ${updatedResv.posInvoiceNumber})` : ''}`
          : `مصرف قطعی اعتبار پس از پرداخت موفق سفارش ${resv.orderCode}`),
      metadata: {
        allocations: resv.allocations,
        posInvoiceNumber: updatedResv.posInvoiceNumber,
        posReceiptCode: updatedResv.posReceiptCode,
      },
      createdAt: nowIso,
    });

    if (ownClient) await client.query('COMMIT');
    return {
      committed: true,
      alreadyCommitted: false,
      consumedRial: updatedResv.totalReservedRial,
      reservation: updatedResv,
    };
  } catch (err) {
    if (ownClient) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (ownClient) client.release();
  }
}

// ---------------------------------------------------------------------------
// 7. Release Wallet Reservation on Payment Failure / Cancellation / Timeout
// ---------------------------------------------------------------------------

export async function releaseWalletReservationForOrder(params: {
  branchId: string;
  orderId: string;
  actorName: string;
  reason?: string;
  now?: Date;
  pgClient?: PoolClient;
}): Promise<{
  released: boolean;
  releasedRial: number;
  expiredOnReleaseRial: number;
  reservation: CustomerWalletReservationRecord | null;
}> {
  const now = params.now || new Date();
  const nowIso = now.toISOString();
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(params.branchId);

  if (!pool && !params.pgClient) {
    const store = getLocalCashbackStore(safeBranch);
    const resvId = store.reservationByOrder.get(params.orderId);
    if (!resvId) {
      return { released: false, releasedRial: 0, expiredOnReleaseRial: 0, reservation: null };
    }
    const existing = store.reservations.get(resvId);
    if (!existing) {
      return { released: false, releasedRial: 0, expiredOnReleaseRial: 0, reservation: null };
    }

    return withLocalWalletLock(safeBranch, existing.customerMobile, () => {
      const resv = store.reservations.get(resvId);
      if (!resv || resv.status !== 'reserved') {
        return {
          released: false,
          releasedRial: 0,
          expiredOnReleaseRial: 0,
          reservation: resv || null,
        };
      }

      const wallet = getOrCreateLocalWallet(store, safeBranch, resv.customerMobile, nowIso);
      let restoredRial = 0;
      let expiredRial = 0;

      for (const alloc of resv.allocations) {
        const g = store.grants.get(alloc.grantId);
        if (!g) continue;
        g.reservedRial = Math.max(0, g.reservedRial - alloc.amountRial);
        const isGrantExpired = new Date(g.expiresAt).getTime() <= now.getTime();
        if (isGrantExpired) {
          expiredRial += alloc.amountRial;
          wallet.totalExpiredRial += alloc.amountRial;
          if (g.remainingRial === 0 && g.reservedRial === 0) {
            g.status = 'expired';
            g.expiredProcessedAt = nowIso;
          }
        } else {
          g.remainingRial += alloc.amountRial;
          g.status = 'active';
          restoredRial += alloc.amountRial;
        }
      }

      resv.status = 'released';
      resv.updatedAt = nowIso;
      recomputeLocalWalletBalances(store, safeBranch, resv.customerMobile, nowIso);

      if (restoredRial > 0) {
        store.ledger.unshift({
          id: `wled-${crypto.randomUUID()}`,
          branchId: safeBranch,
          customerMobile: resv.customerMobile,
          entryType: 'release',
          amountRial: restoredRial,
          signedDeltaRial: restoredRial,
          availableAfterRial: wallet.availableRial,
          reservedAfterRial: wallet.reservedRial,
          orderId: resv.orderId,
          orderCode: resv.orderCode,
          campaignId: null,
          grantId: resv.allocations[0]?.grantId || null,
          reservationId: resv.id,
          channel: resv.channel,
          actorName: params.actorName || 'system',
          note: params.reason || `آزادسازی اعتبار رزروشده سفارش ${resv.orderCode}`,
          createdAt: nowIso,
        });
      }
      if (expiredRial > 0) {
        store.ledger.unshift({
          id: `wled-${crypto.randomUUID()}`,
          branchId: safeBranch,
          customerMobile: resv.customerMobile,
          entryType: 'expire',
          amountRial: expiredRial,
          signedDeltaRial: 0,
          availableAfterRial: wallet.availableRial,
          reservedAfterRial: wallet.reservedRial,
          orderId: resv.orderId,
          orderCode: resv.orderCode,
          campaignId: null,
          grantId: resv.allocations[0]?.grantId || null,
          reservationId: resv.id,
          channel: resv.channel,
          actorName: 'system',
          note: `انقضای بخشی از اعتبار رزروشده پس از آزادسازی سفارش ${resv.orderCode}`,
          createdAt: nowIso,
        });
      }

      return {
        released: true,
        releasedRial: restoredRial,
        expiredOnReleaseRial: expiredRial,
        reservation: resv,
      };
    });
  }

  const ownClient = !params.pgClient;
  const client = params.pgClient || (await pool!.connect());

  try {
    if (ownClient) await client.query('BEGIN');

    const resvRes = await client.query(
      `SELECT * FROM customer_wallet_reservations
       WHERE branch_id = $1 AND order_id = $2
       FOR UPDATE`,
      [safeBranch, params.orderId]
    );
    if (!resvRes.rows[0]) {
      if (ownClient) await client.query('COMMIT');
      return { released: false, releasedRial: 0, expiredOnReleaseRial: 0, reservation: null };
    }

    const resv = mapReservationRow(resvRes.rows[0]);
    if (resv.status !== 'reserved') {
      if (ownClient) await client.query('COMMIT');
      return { released: false, releasedRial: 0, expiredOnReleaseRial: 0, reservation: resv };
    }

    await ensureAndLockWalletPg(client, safeBranch, resv.customerMobile);

    let restoredRial = 0;
    let expiredRial = 0;

    for (const alloc of resv.allocations) {
      const gRes = await client.query(
        `SELECT id, remaining_rial, reserved_rial, expires_at
         FROM customer_wallet_grants WHERE id = $1 FOR UPDATE`,
        [alloc.grantId]
      );
      if (!gRes.rows[0]) continue;

      const nextReserved = Math.max(0, toIntRial(gRes.rows[0].reserved_rial) - alloc.amountRial);
      const isGrantExpired = new Date(gRes.rows[0].expires_at).getTime() <= now.getTime();
      if (isGrantExpired) {
        expiredRial += alloc.amountRial;
        const nextStatus = toIntRial(gRes.rows[0].remaining_rial) === 0 && nextReserved === 0 ? 'expired' : 'active';
        await client.query(
          `UPDATE customer_wallet_grants
           SET reserved_rial = $2, status = $3, expired_processed_at = COALESCE(expired_processed_at, $4)
           WHERE id = $1`,
          [alloc.grantId, nextReserved, nextStatus, nowIso]
        );
      } else {
        restoredRial += alloc.amountRial;
        await client.query(
          `UPDATE customer_wallet_grants
           SET remaining_rial = remaining_rial + $2, reserved_rial = $3, status = 'active'
           WHERE id = $1`,
          [alloc.grantId, alloc.amountRial, nextReserved]
        );
      }
    }

    const walletRes = await client.query(
      `UPDATE customer_wallets
       SET available_rial = available_rial + $3,
           reserved_rial = GREATEST(0, reserved_rial - $4),
           total_expired_rial = total_expired_rial + $5,
           updated_at = NOW()
       WHERE branch_id = $1 AND customer_mobile = $2
       RETURNING available_rial, reserved_rial`,
      [safeBranch, resv.customerMobile, restoredRial, resv.totalReservedRial, expiredRial]
    );
    const availAfter = toIntRial(walletRes.rows[0]?.available_rial);
    const resvAfter = toIntRial(walletRes.rows[0]?.reserved_rial);

    const updRes = await client.query(
      `UPDATE customer_wallet_reservations
       SET status = 'released', updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [resv.id]
    );
    const updatedResv = mapReservationRow(updRes.rows[0]);

    if (restoredRial > 0) {
      await insertLedgerEntryPg(client, {
        branchId: safeBranch,
        customerMobile: resv.customerMobile,
        entryType: 'release',
        amountRial: restoredRial,
        signedDeltaRial: restoredRial,
        availableAfterRial: availAfter,
        reservedAfterRial: resvAfter,
        orderId: resv.orderId,
        orderCode: resv.orderCode,
        grantId: resv.allocations[0]?.grantId || null,
        reservationId: resv.id,
        channel: resv.channel,
        actorName: params.actorName || 'system',
        note: params.reason || `آزادسازی اعتبار رزروشده سفارش ${resv.orderCode}`,
        createdAt: nowIso,
      });
    }
    if (expiredRial > 0) {
      await insertLedgerEntryPg(client, {
        branchId: safeBranch,
        customerMobile: resv.customerMobile,
        entryType: 'expire',
        amountRial: expiredRial,
        signedDeltaRial: 0,
        availableAfterRial: availAfter,
        reservedAfterRial: resvAfter,
        orderId: resv.orderId,
        orderCode: resv.orderCode,
        grantId: resv.allocations[0]?.grantId || null,
        reservationId: resv.id,
        channel: resv.channel,
        actorName: 'system',
        note: `انقضای بخشی از اعتبار رزروشده پس از آزادسازی سفارش ${resv.orderCode}`,
        createdAt: nowIso,
      });
    }

    if (ownClient) await client.query('COMMIT');
    return {
      released: true,
      releasedRial: restoredRial,
      expiredOnReleaseRial: expiredRial,
      reservation: updatedResv,
    };
  } catch (err) {
    if (ownClient) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (ownClient) client.release();
  }
}

// ---------------------------------------------------------------------------
// 8. Strictly Idempotent Cashback Grant + Non-Blocking SMS Notification
// ---------------------------------------------------------------------------

export async function awardOrderCashbackIfEligible(params: {
  branchId: string;
  sourceOrderId: string;
  sourceOrderCode: string;
  sourceChannel: WalletGrantSourceChannel;
  customerMobile: string;
  customerName?: string;
  paymentConfirmed: boolean;
  lines: CashbackEligibleOrderLine[];
  orderProductsSubtotalRial: number;
  promoDiscountRial?: number;
  grossOrderTotalRial?: number;
  walletCreditUsedRial?: number;
  orderTimestamp?: Date;
  grantedAt?: Date;
  onlyAutoSepidarCampaigns?: boolean;
  actorName?: string;
  /** Optional override used in tests to inject/simulate SMS failures */
  notificationHandler?: CashbackNotificationHandler;
}): Promise<{
  awarded: boolean;
  alreadyAwarded: boolean;
  grant: CustomerWalletGrantRecord | null;
  evaluation: CashbackEvaluationResult | null;
  notificationAttempted: boolean;
  notificationFailed: boolean;
  skipReason?: string;
}> {
  if (!params.paymentConfirmed) {
    return {
      awarded: false,
      alreadyAwarded: false,
      grant: null,
      evaluation: null,
      notificationAttempted: false,
      notificationFailed: false,
      skipReason: 'payment_not_confirmed',
    };
  }

  const mobile = normalizeIranianMobile(params.customerMobile);
  if (!isValidIranianMobile(mobile)) {
    return {
      awarded: false,
      alreadyAwarded: false,
      grant: null,
      evaluation: null,
      notificationAttempted: false,
      notificationFailed: false,
      skipReason: 'invalid_or_missing_mobile',
    };
  }

  const { pool, branchId: safeBranch } = await getReadyCashbackPool(params.branchId);
  const evalTime = params.orderTimestamp || new Date();
  const grantTime = params.grantedAt || new Date();
  const grantTimeIso = grantTime.toISOString();
  const evalChannel: 'online' | 'pos' = params.sourceChannel === 'online' ? 'online' : 'pos';

  // Fetch active campaigns and compute single-best reward BEFORE acquiring write lock
  let campaigns = await listCashbackCampaigns(safeBranch, { status: 'active' });
  if (params.onlyAutoSepidarCampaigns) {
    campaigns = campaigns.filter((c) => c.autoAwardOnSepidarIngest);
  }

  const adjustedLines = computeAdjustedEligibleProductLines({
    lines: params.lines,
    orderProductsSubtotalRial: params.orderProductsSubtotalRial,
    promoDiscountRial: params.promoDiscountRial,
    grossOrderTotalRial: params.grossOrderTotalRial,
    walletCreditUsedRial: params.walletCreditUsedRial,
  });

  const evaluation = selectBestCashbackCampaignForOrder({
    campaigns,
    lines: adjustedLines,
    channel: evalChannel,
    evaluatedAt: evalTime,
  });

  if (!evaluation.matched || !evaluation.campaign || evaluation.finalRewardRial <= 0) {
    return {
      awarded: false,
      alreadyAwarded: false,
      grant: null,
      evaluation,
      notificationAttempted: false,
      notificationFailed: false,
      skipReason: 'no_eligible_campaign',
    };
  }

  const camp = evaluation.campaign;
  const expiresAtIso = computeGrantExpiryIso(grantTime, camp.validityDays);
  const campaignSnapshot = {
    cashbackPercent: camp.cashbackPercent,
    maxRewardRial: camp.maxRewardRial,
    validityDays: camp.validityDays,
    channelScope: camp.channelScope,
  };

  let createdGrant: CustomerWalletGrantRecord | null = null;
  let alreadyAwarded = false;

  if (!pool) {
    const result = await withLocalWalletLock(safeBranch, mobile, () => {
      const store = getLocalCashbackStore(safeBranch);
      const existingGrantId = store.grantBySourceOrder.get(params.sourceOrderId);
      if (existingGrantId) {
        return {
          alreadyAwarded: true,
          grant: store.grants.get(existingGrantId) || null,
        };
      }

      expireCustomerGrantsLocalUnlocked(store, safeBranch, mobile, grantTime);

      const grantId = `wgrt-${crypto.randomUUID()}`;
      const grant: CustomerWalletGrantRecord = {
        id: grantId,
        branchId: safeBranch,
        customerMobile: mobile,
        campaignId: camp.id,
        campaignName: camp.name,
        campaignSnapshot,
        sourceChannel: params.sourceChannel,
        sourceOrderId: params.sourceOrderId,
        sourceOrderCode: params.sourceOrderCode,
        eligibleAmountRial: evaluation.eligibleProductTotalRial,
        initialRial: evaluation.finalRewardRial,
        remainingRial: evaluation.finalRewardRial,
        reservedRial: 0,
        status: 'active',
        grantedAt: grantTimeIso,
        expiresAt: expiresAtIso,
        expiredProcessedAt: null,
      };

      store.grants.set(grantId, grant);
      store.grantBySourceOrder.set(params.sourceOrderId, grantId);

      const wallet = getOrCreateLocalWallet(store, safeBranch, mobile, grantTimeIso);
      wallet.totalEarnedRial += grant.initialRial;
      recomputeLocalWalletBalances(store, safeBranch, mobile, grantTimeIso);

      store.ledger.unshift({
        id: `wled-${crypto.randomUUID()}`,
        branchId: safeBranch,
        customerMobile: mobile,
        entryType: 'reward_grant',
        amountRial: grant.initialRial,
        signedDeltaRial: grant.initialRial,
        availableAfterRial: wallet.availableRial,
        reservedAfterRial: wallet.reservedRial,
        orderId: params.sourceOrderId,
        orderCode: params.sourceOrderCode,
        campaignId: camp.id,
        grantId,
        reservationId: null,
        channel: params.sourceChannel,
        actorName: params.actorName || 'system',
        note: `تخصیص پاداش کش‌بک کمپین «${camp.name}» بابت ${params.sourceOrderCode || params.sourceOrderId}`,
        metadata: {
          eligibleAmountRial: evaluation.eligibleProductTotalRial,
          cashbackPercent: camp.cashbackPercent,
          maxRewardRial: camp.maxRewardRial,
          expiresAt: expiresAtIso,
        },
        createdAt: grantTimeIso,
      });

      return { alreadyAwarded: false, grant };
    });

    alreadyAwarded = result.alreadyAwarded;
    createdGrant = result.grant;
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await expireCustomerGrantsInPgTx(client, safeBranch, mobile, grantTime);

      const grantId = `wgrt-${crypto.randomUUID()}`;
      const insRes = await client.query(
        `INSERT INTO customer_wallet_grants (
           id, branch_id, customer_mobile, campaign_id, campaign_name, campaign_snapshot_json,
           source_channel, source_order_id, source_order_code, eligible_amount_rial,
           initial_rial, remaining_rial, reserved_rial, status, granted_at, expires_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$11,0,'active',$12,$13
         )
         ON CONFLICT (branch_id, source_order_id) DO NOTHING
         RETURNING *`,
        [
          grantId,
          safeBranch,
          mobile,
          camp.id,
          camp.name,
          JSON.stringify(campaignSnapshot),
          params.sourceChannel,
          params.sourceOrderId,
          params.sourceOrderCode,
          evaluation.eligibleProductTotalRial,
          evaluation.finalRewardRial,
          grantTimeIso,
          expiresAtIso,
        ]
      );

      if (insRes.rows.length === 0) {
        // Strictly idempotent: grant already existed for this order
        const prevRes = await client.query(
          `SELECT * FROM customer_wallet_grants
           WHERE branch_id = $1 AND source_order_id = $2 LIMIT 1`,
          [safeBranch, params.sourceOrderId]
        );
        await client.query('COMMIT');
        alreadyAwarded = true;
        createdGrant = prevRes.rows[0] ? mapGrantRow(prevRes.rows[0]) : null;
      } else {
        createdGrant = mapGrantRow(insRes.rows[0]);
        const walletRes = await client.query(
          `UPDATE customer_wallets
           SET available_rial = available_rial + $3,
               total_earned_rial = total_earned_rial + $3,
               updated_at = NOW()
           WHERE branch_id = $1 AND customer_mobile = $2
           RETURNING available_rial, reserved_rial`,
          [safeBranch, mobile, createdGrant.initialRial]
        );
        const availAfter = toIntRial(walletRes.rows[0]?.available_rial);
        const resvAfter = toIntRial(walletRes.rows[0]?.reserved_rial);

        await insertLedgerEntryPg(client, {
          branchId: safeBranch,
          customerMobile: mobile,
          entryType: 'reward_grant',
          amountRial: createdGrant.initialRial,
          signedDeltaRial: createdGrant.initialRial,
          availableAfterRial: availAfter,
          reservedAfterRial: resvAfter,
          orderId: params.sourceOrderId,
          orderCode: params.sourceOrderCode,
          campaignId: camp.id,
          grantId: createdGrant.id,
          channel: params.sourceChannel,
          actorName: params.actorName || 'system',
          note: `تخصیص پاداش کش‌بک کمپین «${camp.name}» بابت ${params.sourceOrderCode || params.sourceOrderId}`,
          metadata: {
            eligibleAmountRial: evaluation.eligibleProductTotalRial,
            cashbackPercent: camp.cashbackPercent,
            maxRewardRial: camp.maxRewardRial,
            expiresAt: expiresAtIso,
          },
          createdAt: grantTimeIso,
        });

        // If this was an online order, persist reward metadata on online_orders too
        if (params.sourceChannel === 'online') {
          await client.query(
            `UPDATE online_orders
             SET cashback_campaign_id = $2,
                 cashback_campaign_name = $3,
                 cashback_reward_rial = $4,
                 cashback_expires_at = $5,
                 cashback_awarded_at = $6
             WHERE id = $1 AND branch_id = $7`,
            [
              params.sourceOrderId,
              camp.id,
              camp.name,
              createdGrant.initialRial,
              expiresAtIso,
              grantTimeIso,
              safeBranch,
            ]
          );
        }

        await client.query('COMMIT');
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // Fault-isolated notification AFTER DB commit: SMS failures NEVER roll back or duplicate grants!
  let notificationAttempted = false;
  let notificationFailed = false;
  const notifier = params.notificationHandler || registeredNotificationHandler;
  if (!alreadyAwarded && createdGrant && notifier) {
    notificationAttempted = true;
    try {
      await notifier({
        branchId: safeBranch,
        customerMobile: mobile,
        customerName: String(params.customerName || 'مشتری گرامی').trim() || 'مشتری گرامی',
        orderId: params.sourceOrderId,
        orderCode: params.sourceOrderCode,
        campaignId: createdGrant.campaignId,
        campaignName: createdGrant.campaignName,
        rewardRial: createdGrant.initialRial,
        expiresAt: createdGrant.expiresAt,
        expiresAtJalali: formatIranJalaliDateOnly(createdGrant.expiresAt),
        sourceChannel: params.sourceChannel,
      });
    } catch {
      notificationFailed = true;
    }
  }

  return {
    awarded: !alreadyAwarded && Boolean(createdGrant),
    alreadyAwarded,
    grant: createdGrant,
    evaluation,
    notificationAttempted,
    notificationFailed,
  };
}

// ---------------------------------------------------------------------------
// 9. Cashier POS Wallet Desk (No OTP — Instant Reserve / Consume / Release)
// ---------------------------------------------------------------------------

export async function lookupCustomerWalletForPosDesk(
  branchId: string,
  rawMobile: string
): Promise<CustomerWalletSummaryPayload> {
  return getCustomerWalletSummary(branchId, rawMobile);
}

export async function reserveWalletForPosDesk(
  branchId: string,
  input: {
    customerMobile: string;
    invoiceAmountRial: number;
    requestedAmountRial?: number;
    posInvoiceNumber?: string;
    ttlMinutes?: number;
  },
  actorName: string
): Promise<{
  ok: boolean;
  reservedRial: number;
  payableAfterWalletRial: number;
  reservation: CustomerWalletReservationRecord | null;
  error?: string;
}> {
  const invoiceAmount = toIntRial(input.invoiceAmountRial);
  if (invoiceAmount <= 0) {
    return {
      ok: false,
      reservedRial: 0,
      payableAfterWalletRial: 0,
      reservation: null,
      error: 'مبلغ کل فاکتور صندوق باید بزرگ‌تر از صفر باشد.',
    };
  }
  const requested =
    input.requestedAmountRial !== undefined && input.requestedAmountRial > 0
      ? Math.min(toIntRial(input.requestedAmountRial), invoiceAmount)
      : invoiceAmount;

  const ttlMins = Math.max(2, Math.min(60, Math.round(Number(input.ttlMinutes || 15))));
  const expiresAt = new Date(Date.now() + ttlMins * 60_000).toISOString();
  const posOrderId = `posdesk-${crypto.randomUUID()}`;
  const orderCode = input.posInvoiceNumber?.trim()
    ? `POS-${input.posInvoiceNumber.trim()}`
    : `POS-${Date.now().toString().slice(-6)}`;

  const res = await reserveWalletCreditForOrder({
    branchId,
    orderId: posOrderId,
    orderCode,
    customerMobile: input.customerMobile,
    requestedAmountRial: requested,
    maxPayableRial: invoiceAmount,
    channel: 'pos_desk',
    actorName,
    posInvoiceNumber: input.posInvoiceNumber?.trim() || undefined,
    expiresAt,
  });

  return {
    ok: res.ok,
    reservedRial: res.reservedRial,
    payableAfterWalletRial: Math.max(0, invoiceAmount - res.reservedRial),
    reservation: res.reservation,
    error: res.error,
  };
}

export async function consumeWalletAtPosDesk(
  branchId: string,
  input: {
    reservationId?: string;
    orderId?: string;
    customerMobile?: string;
    invoiceAmountRial?: number;
    requestedAmountRial?: number;
    posInvoiceNumber?: string;
    note?: string;
  },
  actorName: string
): Promise<{
  ok: boolean;
  consumedRial: number;
  payableAfterWalletRial?: number;
  reservation: CustomerWalletReservationRecord | null;
  error?: string;
}> {
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);

  // Path A: Finalize an existing POS reservation
  if (input.reservationId || input.orderId) {
    let targetOrderId = String(input.orderId || '').trim();
    if (!targetOrderId && input.reservationId) {
      if (!pool) {
        targetOrderId = getLocalCashbackStore(safeBranch).reservations.get(input.reservationId)?.orderId || '';
      } else {
        const r = await pool.query(
          `SELECT order_id FROM customer_wallet_reservations WHERE branch_id = $1 AND id = $2 LIMIT 1`,
          [safeBranch, input.reservationId]
        );
        targetOrderId = r.rows[0]?.order_id ? String(r.rows[0].order_id) : '';
      }
    }
    if (!targetOrderId) {
      return { ok: false, consumedRial: 0, reservation: null, error: 'رزرو انتخاب‌شده یافت نشد.' };
    }
    const committed = await commitWalletReservationForOrder({
      branchId: safeBranch,
      orderId: targetOrderId,
      actorName,
      posInvoiceNumber: input.posInvoiceNumber?.trim() || undefined,
      note: input.note?.trim() || undefined,
    });
    if (!committed.committed) {
      return {
        ok: false,
        consumedRial: 0,
        reservation: committed.reservation,
        error: 'این رزرو قابل نهایی‌سازی نیست (ممکن است منقضی یا آزاد شده باشد).',
      };
    }
    return {
      ok: true,
      consumedRial: committed.consumedRial,
      reservation: committed.reservation,
    };
  }

  // Path B: Direct 1-click atomic Reserve + Consume (No OTP, instant cashier checkout)
  if (!input.customerMobile || !input.invoiceAmountRial) {
    return {
      ok: false,
      consumedRial: 0,
      reservation: null,
      error: 'شماره موبایل مشتری و مبلغ فاکتور الزامی است.',
    };
  }

  const reserveRes = await reserveWalletForPosDesk(
    safeBranch,
    {
      customerMobile: input.customerMobile,
      invoiceAmountRial: input.invoiceAmountRial,
      requestedAmountRial: input.requestedAmountRial,
      posInvoiceNumber: input.posInvoiceNumber,
      ttlMinutes: 10,
    },
    actorName
  );
  if (!reserveRes.ok || !reserveRes.reservation) {
    return {
      ok: false,
      consumedRial: 0,
      reservation: null,
      error: reserveRes.error || 'امکان رزرو اعتبار برای این مشتری وجود نداشت.',
    };
  }

  const commitRes = await commitWalletReservationForOrder({
    branchId: safeBranch,
    orderId: reserveRes.reservation.orderId,
    actorName,
    posInvoiceNumber: input.posInvoiceNumber?.trim() || undefined,
    note: input.note?.trim() || undefined,
  });

  return {
    ok: commitRes.committed,
    consumedRial: commitRes.consumedRial,
    payableAfterWalletRial: Math.max(0, toIntRial(input.invoiceAmountRial) - commitRes.consumedRial),
    reservation: commitRes.reservation,
  };
}

export async function releasePosDeskReservation(
  branchId: string,
  reservationId: string,
  actorName: string,
  reason?: string
): Promise<{ ok: boolean; releasedRial: number; error?: string }> {
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);
  let targetOrderId = '';
  if (!pool) {
    targetOrderId = getLocalCashbackStore(safeBranch).reservations.get(reservationId)?.orderId || '';
  } else {
    const r = await pool.query(
      `SELECT order_id FROM customer_wallet_reservations WHERE branch_id = $1 AND id = $2 LIMIT 1`,
      [safeBranch, reservationId]
    );
    targetOrderId = r.rows[0]?.order_id ? String(r.rows[0].order_id) : '';
  }
  if (!targetOrderId) {
    return { ok: false, releasedRial: 0, error: 'رزرو مورد نظر یافت نشد.' };
  }
  const rel = await releaseWalletReservationForOrder({
    branchId: safeBranch,
    orderId: targetOrderId,
    actorName,
    reason: reason || `آزادسازی رزرو میز صندوق توسط ${actorName}`,
  });
  return { ok: rel.released, releasedRial: rel.releasedRial };
}

// ---------------------------------------------------------------------------
// 10. Sepidar POS Sales Invoice Auto-Cashback Evaluator (Idempotent)
// ---------------------------------------------------------------------------

export async function evaluateAndAwardSepidarSaleInvoiceCashback(params: {
  branchId: string;
  saleInvoiceId: string;
  docNumber: string;
  docDate?: string | null;
  isReturn: boolean;
  mappedStatus: string; // 'confirmed' | 'draft' | 'cancelled' | 'returned' | 'unmapped'
  isSettled: boolean;
  remainingPriceRial: number;
  customerMobile: string;
  customerName?: string;
  /** Mapped ERP product lines: { productId, netLineRial } */
  lines: CashbackEligibleOrderLine[];
  triggerSource: 'ingest' | 'transfer';
  actorName?: string;
}): Promise<{ awarded: boolean; alreadyAwarded: boolean; rewardRial: number; skipReason?: string }> {
  if (params.isReturn) {
    return { awarded: false, alreadyAwarded: false, rewardRial: 0, skipReason: 'return_invoice' };
  }
  if (params.mappedStatus !== 'confirmed') {
    return { awarded: false, alreadyAwarded: false, rewardRial: 0, skipReason: `status_${params.mappedStatus}` };
  }
  const isPaid = params.isSettled || toIntRial(params.remainingPriceRial) <= 0;
  if (!isPaid) {
    return { awarded: false, alreadyAwarded: false, rewardRial: 0, skipReason: 'invoice_unsettled' };
  }
  if (!isValidIranianMobile(params.customerMobile)) {
    return { awarded: false, alreadyAwarded: false, rewardRial: 0, skipReason: 'no_customer_mobile' };
  }
  if (!params.lines || params.lines.length === 0) {
    return { awarded: false, alreadyAwarded: false, rewardRial: 0, skipReason: 'no_mapped_items' };
  }

  const productsNetTotal = params.lines.reduce((s, l) => s + toIntRial(l.netLineRial), 0);
  if (productsNetTotal <= 0) {
    return { awarded: false, alreadyAwarded: false, rewardRial: 0, skipReason: 'zero_net_amount' };
  }

  const orderTs =
    params.docDate && !Number.isNaN(new Date(params.docDate).getTime())
      ? new Date(params.docDate)
      : new Date();

  const res = await awardOrderCashbackIfEligible({
    branchId: params.branchId,
    sourceOrderId: `sepidar:${String(params.saleInvoiceId).trim()}`,
    sourceOrderCode: params.docNumber ? `سپیدار-${params.docNumber}` : `سپیدار-${params.saleInvoiceId}`,
    sourceChannel: 'pos_sepidar',
    customerMobile: params.customerMobile,
    customerName: params.customerName || 'مشتری گرامی',
    paymentConfirmed: true,
    lines: params.lines,
    orderProductsSubtotalRial: productsNetTotal,
    promoDiscountRial: 0, // Sepidar NetPrice / netLineRial is already net of invoice & loyalty discounts
    grossOrderTotalRial: productsNetTotal,
    walletCreditUsedRial: 0,
    orderTimestamp: orderTs,
    onlyAutoSepidarCampaigns: params.triggerSource === 'ingest',
    actorName: params.actorName || (params.triggerSource === 'ingest' ? 'sepidar-agent' : 'sepidar-transfer'),
  });

  return {
    awarded: res.awarded,
    alreadyAwarded: res.alreadyAwarded,
    rewardRial: res.grant?.initialRial || 0,
    skipReason: res.skipReason,
  };
}

// ---------------------------------------------------------------------------
// 11. Admin Overview & Wallet Directory Reporting
// ---------------------------------------------------------------------------

export async function getCashbackAdminOverview(branchId: string): Promise<CashbackAdminOverview> {
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);
  await releaseExpiredPosDeskReservations(safeBranch).catch(() => {});
  await expireOverdueWalletGrants(safeBranch).catch(() => {});

  if (!pool) {
    const store = getLocalCashbackStore(safeBranch);
    const campaigns = Array.from(store.campaigns.values());
    const wallets = Array.from(store.wallets.values());
    const grants = Array.from(store.grants.values());
    const reservations = Array.from(store.reservations.values());

    return {
      totalCampaigns: campaigns.length,
      activeCampaigns: campaigns.filter((c) => c.status === 'active').length,
      pausedCampaigns: campaigns.filter((c) => c.status === 'paused').length,
      draftCampaigns: campaigns.filter((c) => c.status === 'draft').length,
      endedCampaigns: campaigns.filter((c) => c.status === 'ended').length,
      activeWalletCustomers: wallets.filter((w) => w.availableRial > 0 || w.reservedRial > 0).length,
      totalGrantedRial: wallets.reduce((s, w) => s + w.totalEarnedRial, 0),
      totalAvailableRial: wallets.reduce((s, w) => s + w.availableRial, 0),
      totalReservedRial: wallets.reduce((s, w) => s + w.reservedRial, 0),
      totalConsumedRial: wallets.reduce((s, w) => s + w.totalSpentRial, 0),
      totalExpiredRial: wallets.reduce((s, w) => s + w.totalExpiredRial, 0),
      posDeskConsumedRial: reservations
        .filter((r) => r.channel === 'pos_desk' && r.status === 'consumed')
        .reduce((s, r) => s + r.totalReservedRial, 0),
      onlineConsumedRial: reservations
        .filter((r) => r.channel === 'online' && r.status === 'consumed')
        .reduce((s, r) => s + r.totalReservedRial, 0),
      sepidarGrantedRial: grants
        .filter((g) => g.sourceChannel === 'pos_sepidar')
        .reduce((s, g) => s + g.initialRial, 0),
      onlineGrantedRial: grants
        .filter((g) => g.sourceChannel === 'online')
        .reduce((s, g) => s + g.initialRial, 0),
    };
  }

  const [campRes, walletRes, grantsChannelRes, resvChannelRes] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*)::int AS total_campaigns,
         COUNT(*) FILTER (WHERE status = 'active')::int AS active_campaigns,
         COUNT(*) FILTER (WHERE status = 'paused')::int AS paused_campaigns,
         COUNT(*) FILTER (WHERE status = 'draft')::int AS draft_campaigns,
         COUNT(*) FILTER (WHERE status = 'ended')::int AS ended_campaigns
       FROM cashback_campaigns WHERE branch_id = $1`,
      [safeBranch]
    ),
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE available_rial > 0 OR reserved_rial > 0)::int AS active_wallet_customers,
         COALESCE(SUM(total_earned_rial), 0)::bigint AS total_granted_rial,
         COALESCE(SUM(available_rial), 0)::bigint AS total_available_rial,
         COALESCE(SUM(reserved_rial), 0)::bigint AS total_reserved_rial,
         COALESCE(SUM(total_spent_rial), 0)::bigint AS total_consumed_rial,
         COALESCE(SUM(total_expired_rial), 0)::bigint AS total_expired_rial
       FROM customer_wallets WHERE branch_id = $1`,
      [safeBranch]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(initial_rial) FILTER (WHERE source_channel = 'pos_sepidar'), 0)::bigint AS sepidar_granted_rial,
         COALESCE(SUM(initial_rial) FILTER (WHERE source_channel = 'online'), 0)::bigint AS online_granted_rial
       FROM customer_wallet_grants WHERE branch_id = $1`,
      [safeBranch]
    ),
    pool.query(
      `SELECT
         COALESCE(SUM(total_reserved_rial) FILTER (WHERE channel = 'pos_desk' AND status = 'consumed'), 0)::bigint AS pos_desk_consumed_rial,
         COALESCE(SUM(total_reserved_rial) FILTER (WHERE channel = 'online' AND status = 'consumed'), 0)::bigint AS online_consumed_rial
       FROM customer_wallet_reservations WHERE branch_id = $1`,
      [safeBranch]
    ),
  ]);

  const c = campRes.rows[0] || {};
  const w = walletRes.rows[0] || {};
  const g = grantsChannelRes.rows[0] || {};
  const r = resvChannelRes.rows[0] || {};

  return {
    totalCampaigns: Number(c.total_campaigns || 0),
    activeCampaigns: Number(c.active_campaigns || 0),
    pausedCampaigns: Number(c.paused_campaigns || 0),
    draftCampaigns: Number(c.draft_campaigns || 0),
    endedCampaigns: Number(c.ended_campaigns || 0),
    activeWalletCustomers: Number(w.active_wallet_customers || 0),
    totalGrantedRial: toIntRial(w.total_granted_rial),
    totalAvailableRial: toIntRial(w.total_available_rial),
    totalReservedRial: toIntRial(w.total_reserved_rial),
    totalConsumedRial: toIntRial(w.total_consumed_rial),
    totalExpiredRial: toIntRial(w.total_expired_rial),
    posDeskConsumedRial: toIntRial(r.pos_desk_consumed_rial),
    onlineConsumedRial: toIntRial(r.online_consumed_rial),
    sepidarGrantedRial: toIntRial(g.sepidar_granted_rial),
    onlineGrantedRial: toIntRial(g.online_granted_rial),
  };
}

export async function listAdminWalletDirectory(
  branchId: string,
  searchRaw?: string
): Promise<AdminWalletDirectoryItem[]> {
  const { pool, branchId: safeBranch } = await getReadyCashbackPool(branchId);
  const search = String(searchRaw || '').trim().toLowerCase();

  if (!pool) {
    const store = getLocalCashbackStore(safeBranch);
    const nowMs = Date.now();
    return Array.from(store.wallets.values())
      .filter((w) => !search || w.customerMobile.includes(search))
      .map((w) => {
        const activeGrants = Array.from(store.grants.values())
          .filter(
            (g) =>
              g.customerMobile === w.customerMobile &&
              g.status === 'active' &&
              g.remainingRial > 0 &&
              new Date(g.expiresAt).getTime() > nowMs
          )
          .sort((a, b) => new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime());
        return {
          customerMobile: w.customerMobile,
          availableRial: w.availableRial,
          reservedRial: w.reservedRial,
          totalEarnedRial: w.totalEarnedRial,
          totalSpentRial: w.totalSpentRial,
          totalExpiredRial: w.totalExpiredRial,
          activeGrantsCount: activeGrants.length,
          nearestExpiryAt: activeGrants[0]?.expiresAt || null,
          updatedAt: w.updatedAt,
        };
      })
      .sort((a, b) => b.availableRial - a.availableRial || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 200);
  }

  const values: any[] = [safeBranch];
  let searchClause = '';
  if (search) {
    values.push(`%${search}%`);
    searchClause = `AND (w.customer_mobile ILIKE $${values.length})`;
  }

  const res = await pool.query(
    `SELECT w.*,
            COALESCE(ag.active_grants_count, 0)::int AS active_grants_count,
            ag.nearest_expiry_at
     FROM customer_wallets w
     LEFT JOIN (
       SELECT customer_mobile,
              COUNT(*) AS active_grants_count,
              MIN(expires_at) AS nearest_expiry_at
       FROM customer_wallet_grants
       WHERE branch_id = $1 AND status = 'active' AND remaining_rial > 0 AND expires_at > NOW()
       GROUP BY customer_mobile
     ) ag ON ag.customer_mobile = w.customer_mobile
     WHERE w.branch_id = $1 ${searchClause}
     ORDER BY w.available_rial DESC, w.updated_at DESC
     LIMIT 200`,
    values
  );

  return res.rows.map((r) => ({
    customerMobile: String(r.customer_mobile),
    availableRial: toIntRial(r.available_rial),
    reservedRial: toIntRial(r.reserved_rial),
    totalEarnedRial: toIntRial(r.total_earned_rial),
    totalSpentRial: toIntRial(r.total_spent_rial),
    totalExpiredRial: toIntRial(r.total_expired_rial),
    activeGrantsCount: Number(r.active_grants_count || 0),
    nearestExpiryAt: r.nearest_expiry_at ? new Date(r.nearest_expiry_at).toISOString() : null,
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}
