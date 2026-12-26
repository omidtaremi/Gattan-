/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared Cashback Campaign & Omnichannel Customer Wallet Domain Contract
 * + Pure Integer-Rial Calculation, Validation & FEFO Allocation Engine.
 */

export type CashbackCampaignStatus = 'draft' | 'active' | 'paused' | 'ended';
export type CashbackChannelScope = 'online' | 'pos' | 'both';
export type WalletGrantSourceChannel = 'online' | 'pos_sepidar' | 'pos_erp' | 'manual';
export type WalletGrantStatus = 'active' | 'exhausted' | 'expired';
export type WalletReservationStatus = 'reserved' | 'consumed' | 'released';
export type WalletLedgerEntryType =
  | 'reward_grant'
  | 'reserve'
  | 'consume'
  | 'release'
  | 'expire'
  | 'clawback';

export const CASHBACK_CAMPAIGN_STATUS_LABELS_FA: Record<CashbackCampaignStatus, string> = {
  draft: 'پیش‌نویس',
  active: 'فعال',
  paused: 'متوقف‌شده',
  ended: 'پایان‌یافته',
};

export const CASHBACK_CHANNEL_LABELS_FA: Record<CashbackChannelScope, string> = {
  both: 'همه‌کاناله (آنلاین + صندوق سپیدار)',
  online: 'فقط فروشگاه آنلاین',
  pos: 'فقط خرید حضوری (صندوق سپیدار)',
};

export const WALLET_LEDGER_TYPE_LABELS_FA: Record<WalletLedgerEntryType, string> = {
  reward_grant: 'تخصیص پاداش کش‌بک',
  reserve: 'رزرو اعتبار هنگام پرداخت',
  consume: 'مصرف قطعی اعتبار',
  release: 'آزادسازی رزرو اعتبار',
  expire: 'انقضای اعتبار',
  clawback: 'بازپس‌گیری پاداش به علت مرجوعی/لغو',
};

export const WALLET_SOURCE_CHANNEL_LABELS_FA: Record<WalletGrantSourceChannel, string> = {
  online: 'فروشگاه آنلاین',
  pos_sepidar: 'صندوق حضوری سپیدار',
  pos_erp: 'فروش حضوری ERP',
  manual: 'تخصیص سیستمی',
};

export interface CashbackCampaignRecord {
  id: string;
  branchId: string;
  name: string;
  description: string;
  productIds: string[];
  startsAt: string; // ISO-8601 UTC timestamp
  endsAt: string;   // ISO-8601 UTC timestamp
  cashbackPercent: number; // e.g. 5 or 12.5 (> 0 and <= 100)
  maxRewardRial: number;   // integer Rials >= 0 (0 means no cap? No — business rule requires cap per order; >= 0, if > 0 applies cap)
  validityDays: number;    // integer days >= 1
  status: CashbackCampaignStatus;
  channelScope: CashbackChannelScope;
  autoAwardOnSepidarIngest: boolean;
  priority: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
  /** Live computed stats (attached by admin list queries) */
  stats?: {
    grantsCount: number;
    totalGrantedRial: number;
    totalConsumedEstimateRial?: number;
  };
}

export interface UpsertCashbackCampaignInput {
  id?: string;
  name: string;
  description?: string;
  productIds: string[];
  startsAt: string;
  endsAt: string;
  cashbackPercent: number;
  maxRewardRial: number;
  validityDays: number;
  status?: CashbackCampaignStatus;
  channelScope?: CashbackChannelScope;
  autoAwardOnSepidarIngest?: boolean;
  priority?: number;
}

export interface CustomerWalletRecord {
  branchId: string;
  customerMobile: string;
  availableRial: number;
  reservedRial: number;
  totalEarnedRial: number;
  totalSpentRial: number;
  totalExpiredRial: number;
  updatedAt: string;
}

export interface WalletSaleLineItem {
  productId?: string | null;
  productCode?: string | null;
  productName: string;
  quantity: number;
  unit?: string | null;
  lineTotalRial: number;
}

export interface WalletSaleDetails {
  sourceChannel: WalletGrantSourceChannel | 'pos_desk';
  sourceOrderId: string;
  sourceOrderCode: string;
  invoiceNumber?: string | null;
  saleDate?: string | null;
  saleJalaliDate?: string | null;
  customerName?: string | null;
  customerMobile?: string | null;
  grossTotalRial?: number | null;
  discountRial?: number | null;
  netTotalRial: number;
  paidTotalRial?: number | null;
  walletUsedRial?: number | null;
  paymentMethod?: string | null;
  orderStatus?: string | null;
  itemsCount: number;
  items: WalletSaleLineItem[];
}

export interface CustomerWalletGrantRecord {
  id: string;
  branchId: string;
  customerMobile: string;
  campaignId: string | null;
  campaignName: string;
  campaignSnapshot: {
    cashbackPercent: number;
    maxRewardRial: number;
    validityDays: number;
    channelScope?: CashbackChannelScope;
  };
  sourceChannel: WalletGrantSourceChannel;
  sourceOrderId: string;
  sourceOrderCode: string;
  eligibleAmountRial: number;
  initialRial: number;
  remainingRial: number;
  reservedRial: number;
  status: WalletGrantStatus;
  grantedAt: string;
  expiresAt: string;
  expiredProcessedAt?: string | null;
  saleDetails?: WalletSaleDetails | null;
}

export interface AdminCashbackGrantDirectoryItem extends CustomerWalletGrantRecord {
  customerName?: string | null;
  consumedRial: number;
}

export interface WalletReservationAllocation {
  grantId: string;
  amountRial: number;
  grantExpiresAt: string;
}

export interface CustomerWalletReservationRecord {
  id: string;
  branchId: string;
  orderId: string;
  orderCode: string;
  channel: 'online' | 'pos_desk';
  customerMobile: string;
  totalReservedRial: number;
  status: WalletReservationStatus;
  allocations: WalletReservationAllocation[];
  posInvoiceNumber?: string | null;
  posReceiptCode?: string | null;
  actorName: string;
  expiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerWalletLedgerRecord {
  id: string;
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
  createdAt: string;
  saleDetails?: WalletSaleDetails | null;
}

export interface CustomerWalletSummaryPayload {
  branchId: string;
  customerMobile: string;
  customerName?: string;
  availableRial: number;
  reservedRial: number;
  totalEarnedRial: number;
  totalSpentRial: number;
  totalExpiredRial: number;
  activeGrants: CustomerWalletGrantRecord[];
  allGrants?: CustomerWalletGrantRecord[];
  activeReservations: CustomerWalletReservationRecord[];
  recentLedger: CustomerWalletLedgerRecord[];
  nextExpiringGrant?: CustomerWalletGrantRecord | null;
}

export interface CashbackEligibleOrderLine {
  productId: string;
  /** Final product line total in Rials (product + options; excluding shipping & packaging fees) */
  netLineRial: number;
}

export interface CashbackEvaluationResult {
  matched: boolean;
  campaign: CashbackCampaignRecord | null;
  eligibleProductTotalRial: number;
  rawRewardRial: number;
  finalRewardRial: number;
  cappedByMax: boolean;
  validityDays: number;
  estimatedExpiresAt?: string;
}

export interface OrderWalletAndCashbackPreview {
  availableWalletRial: number;
  usableWalletRial: number;
  requestedWalletRial: number;
  appliedWalletRial: number;
  grossTotalRial: number;
  finalPayableRial: number;
  cashback: CashbackEvaluationResult;
}

export interface CashbackAdminOverview {
  totalCampaigns: number;
  activeCampaigns: number;
  pausedCampaigns: number;
  draftCampaigns: number;
  endedCampaigns: number;
  activeWalletCustomers: number;
  totalGrantedRial: number;
  totalAvailableRial: number;
  totalReservedRial: number;
  totalConsumedRial: number;
  totalExpiredRial: number;
  posDeskConsumedRial: number;
  onlineConsumedRial: number;
  sepidarGrantedRial: number;
  onlineGrantedRial: number;
}

export interface AdminWalletDirectoryItem {
  customerMobile: string;
  customerName?: string;
  availableRial: number;
  reservedRial: number;
  totalEarnedRial: number;
  totalSpentRial: number;
  totalExpiredRial: number;
  activeGrantsCount: number;
  nearestExpiryAt?: string | null;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Pure Validation & Integer-Rial Calculation Helpers
// ---------------------------------------------------------------------------

export function toIntRial(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n);
}

/**
 * Formats an ISO timestamp in Iran Standard Time (Asia/Tehran, Jalali calendar)
 * for customer notifications and UI displays.
 */
export function formatIranJalaliDateTime(isoOrDate: string | Date): string {
  const dt = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(dt.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(dt);
  } catch {
    return dt.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function formatIranJalaliDateOnly(isoOrDate: string | Date): string {
  const dt = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(dt.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(dt);
  } catch {
    return dt.toISOString().slice(0, 10);
  }
}

function normalizeAsciiDigitsLocal(raw: string): string {
  return String(raw || '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

/**
 * Pure Jalali (YYYY, MM, DD) -> Gregorian (YYYY, MM, DD) calendar conversion.
 */
export function jalaliToGregorianYmd(jy: number, jm: number, jd: number): { gy: number; gm: number; gd: number } {
  const jyOff = jy - 979;
  const jmOff = jm - 1;
  const jdOff = jd - 1;

  let jDayNo =
    365 * jyOff +
    Math.floor(jyOff / 33) * 8 +
    Math.floor(((jyOff % 33) + 3) / 4);
  for (let i = 0; i < jmOff; ++i) {
    jDayNo += i < 6 ? 31 : 30;
  }
  jDayNo += jdOff;

  let gDayNo = jDayNo + 79;
  let gy = 1600 + 400 * Math.floor(gDayNo / 146097);
  gDayNo %= 146097;

  let leap = true;
  if (gDayNo >= 36525) {
    gDayNo--;
    gy += 100 * Math.floor(gDayNo / 36524);
    gDayNo %= 36524;
    if (gDayNo >= 365) {
      gDayNo++;
    } else {
      leap = false;
    }
  }

  gy += 4 * Math.floor(gDayNo / 1461);
  gDayNo %= 1461;

  if (gDayNo >= 366) {
    leap = false;
    gDayNo--;
    gy += Math.floor(gDayNo / 365);
    gDayNo %= 365;
  }

  let gd = gDayNo + 1;
  const gMonthDays = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 1;
  for (let i = 1; i <= 12; i++) {
    if (gd <= gMonthDays[i]) {
      gm = i;
      break;
    }
    gd -= gMonthDays[i];
  }
  return { gy, gm, gd };
}

/**
 * Pure Gregorian (YYYY, MM, DD) -> Jalali (YYYY, MM, DD) calendar conversion.
 */
export function gregorianToJalaliYmd(gy: number, gm: number, gd: number): { jy: number; jm: number; jd: number } {
  const gDaysInMonth = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const jDaysInMonth = [31, 31, 31, 31, 31, 31, 30, 30, 30, 30, 30, 29];

  const gy2 = gy - 1600;
  const gm2 = gm - 1;
  const gd2 = gd - 1;

  let gDayNo =
    365 * gy2 +
    Math.floor((gy2 + 3) / 4) -
    Math.floor((gy2 + 99) / 100) +
    Math.floor((gy2 + 399) / 400);

  for (let i = 0; i < gm2; ++i) gDayNo += gDaysInMonth[i];
  if (gm2 > 1 && ((gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0)) gDayNo++;
  gDayNo += gd2;

  let jDayNo = gDayNo - 79;
  const jNp = Math.floor(jDayNo / 12053);
  jDayNo %= 12053;

  let jy = 979 + 33 * jNp + 4 * Math.floor(jDayNo / 1461);
  jDayNo %= 1461;

  if (jDayNo >= 366) {
    jy += Math.floor((jDayNo - 1) / 365);
    jDayNo = (jDayNo - 1) % 365;
  }

  let jm = 1;
  let jd = 1;
  for (let i = 0; i < 11 && jDayNo >= jDaysInMonth[i]; ++i) {
    jDayNo -= jDaysInMonth[i];
    jm = i + 2;
  }
  jd = jDayNo + 1;
  return { jy, jm, jd };
}

/**
 * Converts a Jalali date (`YYYY/MM/DD`) and local Iran time (`HH:mm` or `HH:mm:ss`)
 * into an ISO UTC timestamp (`+03:30` offset applied).
 */
export function parseJalaliDateTimeToIso(jalaliDate: string, timeHHmm = '00:00'): string {
  const cleanDate = normalizeAsciiDigitsLocal(jalaliDate).trim().replace(/-/g, '/');
  const dm = cleanDate.match(/^(1[34]\d{2})\/(\d{1,2})\/(\d{1,2})$/);
  if (!dm) return '';
  const jy = Number(dm[1]);
  const jm = Number(dm[2]);
  const jd = Number(dm[3]);
  if (jm < 1 || jm > 12 || jd < 1 || jd > 31) return '';

  const cleanTime = normalizeAsciiDigitsLocal(timeHHmm || '00:00').trim();
  const tm = cleanTime.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (!tm) return '';
  const hh = Number(tm[1]);
  const mi = Number(tm[2]);
  const ss = tm[3] !== undefined ? Number(tm[3]) : 0;
  if (hh < 0 || hh > 23 || mi < 0 || mi > 59 || ss < 0 || ss > 59) return '';

  const { gy, gm, gd } = jalaliToGregorianYmd(jy, jm, jd);
  const isoLocal = `${String(gy).padStart(4, '0')}-${String(gm).padStart(2, '0')}-${String(gd).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(ss).padStart(2, '0')}+03:30`;
  const d = new Date(isoLocal);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/**
 * Formats an ISO UTC timestamp into Iran Standard Time (+03:30) Jalali date (`YYYY/MM/DD`)
 * and `HH:mm` clock time for Shamsi date + time form controls.
 */
export function formatIsoToIranJalaliDateAndTime(iso: string): { jalaliDate: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { jalaliDate: '', time: '00:00' };
  const shifted = new Date(d.getTime() + 210 * 60 * 1000);
  const { jy, jm, jd } = gregorianToJalaliYmd(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate()
  );
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
  return {
    jalaliDate: `${String(jy).padStart(4, '0')}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`,
    time: `${hh}:${mi}`,
  };
}

/**
 * Converts a local Iran datetime string (`YYYY-MM-DDTHH:mm` or Jalali `1405/01/15 14:30`) into an ISO UTC string.
 * Iran abolished DST in 2022 and remains permanently UTC+03:30.
 */
export function parseTehranDateTimeToIso(raw: string): string {
  const clean = normalizeAsciiDigitsLocal(String(raw || '')).trim();
  if (!clean) return '';
  // Jalali input support: e.g. "1405/01/15 14:30" or "1405/01/15T14:30" or "1405/01/15"
  const jMatch = clean.match(/^(1[34]\d{2}[/-]\d{1,2}[/-]\d{1,2})(?:[T ](\d{1,2}:\d{1,2}(?::\d{1,2})?))?$/);
  if (jMatch) {
    return parseJalaliDateTimeToIso(jMatch[1], jMatch[2] || '00:00');
  }
  // Already has timezone offset or Z
  if (/(Z|[+-]\d{2}:\d{2})$/i.test(clean)) {
    const d = new Date(clean);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }
  const normalized = clean.length === 16 ? `${clean}:00+03:30` : `${clean}+03:30`;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/**
 * Formats an ISO UTC timestamp as `YYYY-MM-DDTHH:mm` in Asia/Tehran for legacy datetime inputs.
 */
export function formatIsoToTehranInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  // Shift by +03:30 (210 minutes)
  const shifted = new Date(d.getTime() + 210 * 60 * 1000);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mi = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
}

export function validateCashbackCampaignInput(
  input: UpsertCashbackCampaignInput
): { ok: true; normalized: Required<Omit<UpsertCashbackCampaignInput, 'id'>> & { id?: string } } | { ok: false; error: string } {
  const name = String(input.name || '').trim().slice(0, 140);
  if (name.length < 2) {
    return { ok: false, error: 'نام کمپین کش‌بک باید حداقل ۲ کاراکتر باشد.' };
  }
  const description = String(input.description || '').trim().slice(0, 600);

  const productIds = Array.from(
    new Set(
      (Array.isArray(input.productIds) ? input.productIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );
  if (productIds.length === 0) {
    return { ok: false, error: 'حداقل یک محصول مشمول کمپین باید انتخاب شود.' };
  }

  const startsAt = parseTehranDateTimeToIso(input.startsAt);
  const endsAt = parseTehranDateTimeToIso(input.endsAt);
  if (!startsAt || !endsAt) {
    return { ok: false, error: 'تاریخ و ساعت شروع و پایان کمپین معتبر نیست.' };
  }
  if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
    return { ok: false, error: 'تاریخ و ساعت پایان کمپین باید پس از زمان شروع باشد.' };
  }

  const rawPct = Number(input.cashbackPercent);
  if (!Number.isFinite(rawPct) || rawPct <= 0 || rawPct > 100) {
    return { ok: false, error: 'درصد کش‌بک باید عددی بزرگ‌تر از ۰ و حداکثر ۱۰۰ باشد.' };
  }
  const cashbackPercent = Math.round(rawPct * 100) / 100;

  const rawMax = Number(input.maxRewardRial);
  if (!Number.isFinite(rawMax) || rawMax <= 0) {
    return { ok: false, error: 'سقف پاداش برای هر سفارش باید بزرگ‌تر از صفر (به ریال) باشد.' };
  }
  const maxRewardRial = Math.floor(rawMax);

  const rawDays = Number(input.validityDays);
  if (!Number.isFinite(rawDays) || !Number.isInteger(rawDays) || rawDays < 1 || rawDays > 3650) {
    return { ok: false, error: 'مدت اعتبار پاداش باید عدد صحیح بین ۱ تا ۳۶۵۰ روز باشد.' };
  }

  const validStatuses: CashbackCampaignStatus[] = ['draft', 'active', 'paused', 'ended'];
  const status: CashbackCampaignStatus = validStatuses.includes(input.status as CashbackCampaignStatus)
    ? (input.status as CashbackCampaignStatus)
    : 'draft';

  const validChannels: CashbackChannelScope[] = ['online', 'pos', 'both'];
  const channelScope: CashbackChannelScope = validChannels.includes(input.channelScope as CashbackChannelScope)
    ? (input.channelScope as CashbackChannelScope)
    : 'both';

  const priority = Number.isFinite(Number(input.priority)) ? Math.round(Number(input.priority)) : 0;

  return {
    ok: true,
    normalized: {
      id: input.id ? String(input.id).trim() : undefined,
      name,
      description,
      productIds,
      startsAt,
      endsAt,
      cashbackPercent,
      maxRewardRial,
      validityDays: rawDays,
      status,
      channelScope,
      autoAwardOnSepidarIngest: input.autoAwardOnSepidarIngest !== false,
      priority,
    },
  };
}

/**
 * Exact integer-Rial cashback reward formula:
 * min(floor(eligibleAmountRial * percentBps / 10000), maxRewardRial)
 * Uses integer basis points (1% = 100 bps, 12.5% = 1250 bps) to avoid float precision drift.
 */
export function calculateCashbackRewardRial(
  eligibleAmountRial: number,
  cashbackPercent: number,
  maxRewardRial: number
): { rawRewardRial: number; finalRewardRial: number; cappedByMax: boolean } {
  const safeEligible = toIntRial(eligibleAmountRial);
  const safeCap = toIntRial(maxRewardRial);
  const percentBps = Math.round(Math.max(0, Math.min(100, Number(cashbackPercent || 0))) * 100);
  if (safeEligible <= 0 || percentBps <= 0 || safeCap <= 0) {
    return { rawRewardRial: 0, finalRewardRial: 0, cappedByMax: false };
  }
  // Use BigInt for overflow-free exact integer arithmetic
  const rawBig = (BigInt(safeEligible) * BigInt(percentBps)) / 10000n;
  const rawRewardRial = Number(rawBig);
  const finalRewardRial = Math.min(rawRewardRial, safeCap);
  return {
    rawRewardRial,
    finalRewardRial,
    cappedByMax: rawRewardRial > safeCap,
  };
}

/**
 * Checks whether a campaign is currently eligible for a given timestamp and channel.
 */
export function isCampaignEligibleAt(
  campaign: CashbackCampaignRecord,
  atDate: Date,
  channel: 'online' | 'pos'
): boolean {
  if (campaign.status !== 'active') return false;
  if (campaign.channelScope !== 'both' && campaign.channelScope !== channel) return false;
  const atMs = atDate.getTime();
  const startMs = new Date(campaign.startsAt).getTime();
  const endMs = new Date(campaign.endsAt).getTime();
  if (Number.isNaN(atMs) || Number.isNaN(startMs) || Number.isNaN(endMs)) return false;
  return atMs >= startMs && atMs <= endMs;
}

/**
 * Applies proportional promo-code discount AND non-wallet paid ratio to eligible product lines,
 * strictly excluding shipping and packaging fees and preventing cashback-on-cashback loops.
 */
export function computeAdjustedEligibleProductLines(params: {
  lines: CashbackEligibleOrderLine[];
  orderProductsSubtotalRial: number;
  promoDiscountRial?: number;
  grossOrderTotalRial?: number;
  walletCreditUsedRial?: number;
}): CashbackEligibleOrderLine[] {
  const subtotal = toIntRial(params.orderProductsSubtotalRial);
  if (subtotal <= 0 || params.lines.length === 0) return [];

  const promoDiscount = Math.min(subtotal, toIntRial(params.promoDiscountRial));
  const netProductsTotal = Math.max(0, subtotal - promoDiscount);
  if (netProductsTotal <= 0) return [];

  const grossTotal = toIntRial(params.grossOrderTotalRial || netProductsTotal);
  const walletUsed = Math.min(grossTotal, toIntRial(params.walletCreditUsedRial));
  const nonWalletPayable = Math.max(0, grossTotal - walletUsed);
  if (grossTotal > 0 && nonWalletPayable <= 0) {
    // 100% paid by wallet credit => 0 eligible cash/gateway amount
    return [];
  }

  return params.lines.map((line) => {
    const baseLine = toIntRial(line.netLineRial);
    if (baseLine <= 0) return { productId: line.productId, netLineRial: 0 };
    // Step 1: apply proportional promo discount across products using BigInt floor
    const afterPromo =
      promoDiscount > 0
        ? Number((BigInt(baseLine) * BigInt(netProductsTotal)) / BigInt(subtotal))
        : baseLine;
    // Step 2: apply non-wallet paid proportion if wallet credit was used
    const afterWalletRatio =
      walletUsed > 0 && grossTotal > 0
        ? Number((BigInt(afterPromo) * BigInt(nonWalletPayable)) / BigInt(grossTotal))
        : afterPromo;
    return {
      productId: line.productId,
      netLineRial: Math.max(0, afterWalletRatio),
    };
  });
}

/**
 * Evaluates all campaigns for an order and selects AT MOST ONE campaign (no stacking):
 * picks the active campaign yielding the highest Rial reward (tie-break: higher priority, then id).
 */
export function selectBestCashbackCampaignForOrder(params: {
  campaigns: CashbackCampaignRecord[];
  lines: CashbackEligibleOrderLine[];
  channel: 'online' | 'pos';
  evaluatedAt?: Date;
}): CashbackEvaluationResult {
  const atDate = params.evaluatedAt || new Date();
  let best: CashbackEvaluationResult = {
    matched: false,
    campaign: null,
    eligibleProductTotalRial: 0,
    rawRewardRial: 0,
    finalRewardRial: 0,
    cappedByMax: false,
    validityDays: 0,
  };

  for (const camp of params.campaigns) {
    if (!isCampaignEligibleAt(camp, atDate, params.channel)) continue;
    const eligibleSet = new Set(camp.productIds);
    let eligibleProductTotalRial = 0;
    for (const line of params.lines) {
      if (eligibleSet.has(line.productId)) {
        eligibleProductTotalRial += toIntRial(line.netLineRial);
      }
    }
    if (eligibleProductTotalRial <= 0) continue;

    const calc = calculateCashbackRewardRial(
      eligibleProductTotalRial,
      camp.cashbackPercent,
      camp.maxRewardRial
    );
    if (calc.finalRewardRial <= 0) continue;

    const isBetter =
      !best.matched ||
      calc.finalRewardRial > best.finalRewardRial ||
      (calc.finalRewardRial === best.finalRewardRial &&
        (camp.priority > (best.campaign?.priority ?? -Infinity) ||
          (camp.priority === (best.campaign?.priority ?? 0) &&
            camp.id < (best.campaign?.id || ''))));

    if (isBetter) {
      const expiresAtMs = atDate.getTime() + camp.validityDays * 24 * 60 * 60 * 1000;
      best = {
        matched: true,
        campaign: camp,
        eligibleProductTotalRial,
        rawRewardRial: calc.rawRewardRial,
        finalRewardRial: calc.finalRewardRial,
        cappedByMax: calc.cappedByMax,
        validityDays: camp.validityDays,
        estimatedExpiresAt: new Date(expiresAtMs).toISOString(),
      };
    }
  }

  return best;
}

/**
 * Pure FEFO (First-Expiring, First-Out) grant allocation planner.
 * Sorts usable, non-expired grants by earliest `expiresAt` (then `grantedAt`, then `id`)
 * and allocates up to `targetAmountRial`.
 */
export function planFefoWalletAllocation(params: {
  grants: Array<{
    id: string;
    remainingRial: number;
    status: WalletGrantStatus;
    expiresAt: string;
    grantedAt: string;
  }>;
  requestedAmountRial: number;
  now?: Date;
}): {
  allocations: WalletReservationAllocation[];
  totalAllocatedRial: number;
  totalUsableRial: number;
} {
  const nowMs = (params.now || new Date()).getTime();
  const target = toIntRial(params.requestedAmountRial);

  const usable = params.grants
    .filter((g) => {
      if (g.status !== 'active') return false;
      if (toIntRial(g.remainingRial) <= 0) return false;
      const expMs = new Date(g.expiresAt).getTime();
      return Number.isFinite(expMs) && expMs > nowMs;
    })
    .sort((a, b) => {
      const expDiff = new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime();
      if (expDiff !== 0) return expDiff;
      const grantDiff = new Date(a.grantedAt).getTime() - new Date(b.grantedAt).getTime();
      if (grantDiff !== 0) return grantDiff;
      return a.id.localeCompare(b.id);
    });

  const totalUsableRial = usable.reduce((sum, g) => sum + toIntRial(g.remainingRial), 0);
  if (target <= 0 || totalUsableRial <= 0) {
    return { allocations: [], totalAllocatedRial: 0, totalUsableRial };
  }

  const allocations: WalletReservationAllocation[] = [];
  let remainingNeed = Math.min(target, totalUsableRial);

  for (const g of usable) {
    if (remainingNeed <= 0) break;
    const take = Math.min(toIntRial(g.remainingRial), remainingNeed);
    if (take > 0) {
      allocations.push({
        grantId: g.id,
        amountRial: take,
        grantExpiresAt: g.expiresAt,
      });
      remainingNeed -= take;
    }
  }

  const totalAllocatedRial = allocations.reduce((sum, a) => sum + a.amountRial, 0);
  return { allocations, totalAllocatedRial, totalUsableRial };
}

export function computeGrantExpiryIso(grantedAt: Date, validityDays: number): string {
  const safeDays = Math.max(1, Math.floor(Number(validityDays) || 1));
  return new Date(grantedAt.getTime() + safeDays * 24 * 60 * 60 * 1000).toISOString();
}
