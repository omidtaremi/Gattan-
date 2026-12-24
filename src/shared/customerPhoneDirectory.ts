/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unified Customer Mobile Directory & Channel Aggregation Engine.
 * - Strictly normalizes and filters valid Iranian mobile numbers (`09xxxxxxxxx`).
 * - Excludes landlines (021, 051, etc.), short codes, and invalid/dummy numbers.
 * - Deduplicates across all ERP & external channels into one unique record per mobile,
 *   preserving every channel badge, best resolved customer name, invoice count,
 *   total purchase (Rial integer), and latest Jalali activity date.
 */

export type CustomerPhoneChannel =
  | 'customer_master'
  | 'erp_pos'
  | 'sepidar_invoice'
  | 'sepidar_walkin'
  | 'online_store'
  | 'production_order';

export const CUSTOMER_PHONE_CHANNEL_LABELS_FA: Record<CustomerPhoneChannel, string> = {
  customer_master: 'پرونده مشتری',
  erp_pos: 'صندوق فروش ERP',
  sepidar_invoice: 'فاکتور سپیدار',
  sepidar_walkin: 'مشتری متفرقه سپیدار',
  online_store: 'فروشگاه آنلاین',
  production_order: 'سفارش تولید',
};

export const ALL_CUSTOMER_PHONE_CHANNELS: readonly CustomerPhoneChannel[] = [
  'customer_master',
  'erp_pos',
  'sepidar_invoice',
  'sepidar_walkin',
  'online_store',
  'production_order',
] as const;

export interface CustomerPhoneDirectoryEntry {
  mobile: string;
  name: string;
  hasCustomerProfile: boolean;
  customerId: string | null;
  customerCode: string | null;
  channels: CustomerPhoneChannel[];
  invoiceCount: number;
  totalPurchaseRial: number;
  lastActivityDate: string | null;
  periodIds: string[];
  smsOptOut: boolean;
  /** True when the customer has explicitly opted out or been marked blocked for promotional SMS */
  canReceivePromoSms: boolean;
}

export interface CustomerPhoneDirectorySummary {
  totalUniqueMobiles: number;
  eligibleForSmsCount: number;
  optedOutCount: number;
  walkInOnlyCount: number;
  channelCounts: Record<CustomerPhoneChannel, number>;
  totalPurchaseRial: number;
}

export interface CustomerPhoneDirectoryResponse {
  entries: CustomerPhoneDirectoryEntry[];
  summary: CustomerPhoneDirectorySummary;
  periodId: string;
  generatedAt: string;
}

export interface RawPhoneCustomerRecord {
  id?: string | null;
  code?: string | null;
  name?: string | null;
  contactPerson?: string | null;
  phone?: string | null;
  tel?: string | null;
  additionalPhones?: Array<string | null | undefined> | null;
  customerSource?: string | null;
  sourceSystem?: string | null;
  hasOnlineAccount?: boolean;
  periodId?: string | null;
  addresses?: Array<{ receiverName?: string | null; phone?: string | null }> | null;
  notes?: string | null;
}

export interface RawPhoneInvoiceRecord {
  id?: string | null;
  periodId?: string | null;
  sourceSystem?: string | null;
  externalSourceId?: string | null;
  status?: string | null;
  isReturnDoc?: boolean;
  isWalkIn?: boolean;
  saleDate?: string | null;
  customerId?: string | null;
  customerCode?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  netTotal?: number | null;
}

export interface RawPhoneOnlineOrderRecord {
  id?: string | null;
  customerMobile?: string | null;
  customerName?: string | null;
  status?: string | null;
  totalRial?: number | null;
  jalaliDate?: string | null;
  createdAt?: string | null;
  periodId?: string | null;
}

export interface RawPhoneProductionOrderRecord {
  id?: string | null;
  periodId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  orderDate?: string | null;
  deliveryDate?: string | null;
  totalAmount?: number | null;
  status?: string | null;
}

export interface RawPhoneSepidarStagingInvoice {
  sourceId?: string | null;
  partyRef?: string | null;
  partyName?: string | null;
  partyPhone?: string | null;
  jalaliDate?: string | null;
  netAmountRial?: number | null;
  isCancelled?: boolean;
  isReturn?: boolean;
}

export interface RawPhoneSepidarStagingParty {
  sourceId?: string | null;
  name?: string | null;
  phones?: Array<string | null | undefined>;
}

const PLACEHOLDER_NAME_PATTERNS = [
  /^مشتری\s*(عمومی|متفرقه|حضوری|نقدی|بدون\s*نام|آنلاین|فروشگاه\s*آنلاین)/i,
  /^کاربر\s*(مهمان|آنلاین|گرامی)/i,
  /^مشتری\s*گرامی$/i,
  /^طرف[‌\s]*حساب\s*#?\d*$/i,
  /^مشتری\s*حضوری\s*\/\s*بدون\s*طرف[‌\s]*حساب$/i,
  /^مشتری\s*عمومی\s*\/\s*متفرقه$/i,
  /^مشتری\s*نقدی\s*صندوق/i,
];

export function toEnglishDigits(val: unknown): string {
  return String(val ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

/**
 * Strictly normalizes an Iranian mobile number to canonical 11-digit `09xxxxxxxxx`.
 * Rejects landlines (e.g. `021...`, `051...`), short codes, and invalid/dummy numbers.
 */
export function normalizeIranMobileStrict(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const ascii = toEnglishDigits(raw).trim();
  if (!ascii) return null;

  // Extract digits only
  let digits = ascii.replace(/\D/g, '');
  if (!digits) return null;

  if (digits.startsWith('0098') && digits.length === 14) {
    digits = `0${digits.slice(4)}`;
  } else if (digits.startsWith('98') && digits.length === 12) {
    digits = `0${digits.slice(2)}`;
  } else if (digits.startsWith('9') && digits.length === 10) {
    digits = `0${digits}`;
  }

  if (!/^09\d{9}$/.test(digits)) {
    return null;
  }
  // Reject obvious dummy sequences like 09000000000 or 09999999999 or 09111111111
  if (/^09(\d)\1{8}$/.test(digits)) {
    return null;
  }
  return digits;
}

export function isPlaceholderCustomerName(rawName: unknown, mobile?: string | null): boolean {
  const clean = String(rawName ?? '').trim();
  if (!clean || clean.length < 2) return true;
  const digitsOnly = toEnglishDigits(clean).replace(/\D/g, '');
  if (digitsOnly.length >= 7 && digitsOnly.length === toEnglishDigits(clean).replace(/[\s+\-()]/g, '').length) {
    return true;
  }
  if (mobile) {
    const normMob = normalizeIranMobileStrict(mobile);
    if (normMob && (digitsOnly === normMob || digitsOnly === normMob.slice(1))) {
      return true;
    }
  }
  return PLACEHOLDER_NAME_PATTERNS.some((re) => re.test(clean));
}

export function normalizeJalaliDateKey(raw: unknown): string | null {
  const s = toEnglishDigits(raw).trim().replace(/-/g, '/');
  const m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1300 || y > 1550 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
}

export function computeSmsPartsInfo(messageBody: string): {
  length: number;
  isUnicode: boolean;
  segments: number;
  maxSingleSegment: number;
  perMultipartSegment: number;
} {
  const text = String(messageBody || '');
  const length = text.length;
  // Detect any non-ASCII / Persian character -> UCS-2 encoding (70 chars single, 67 chars multipart)
  const isUnicode = /[^\x20-\x7E\r\n]/.test(text);
  const maxSingleSegment = isUnicode ? 70 : 160;
  const perMultipartSegment = isUnicode ? 67 : 153;
  const segments =
    length === 0 ? 0 : length <= maxSingleSegment ? 1 : Math.ceil(length / perMultipartSegment);
  return { length, isUnicode, segments, maxSingleSegment, perMultipartSegment };
}

export interface AggregateCustomerPhoneDirectoryInput {
  customers?: RawPhoneCustomerRecord[];
  posInvoices?: RawPhoneInvoiceRecord[];
  onlineOrders?: RawPhoneOnlineOrderRecord[];
  productionOrders?: RawPhoneProductionOrderRecord[];
  sepidarStagingInvoices?: RawPhoneSepidarStagingInvoice[];
  sepidarStagingParties?: RawPhoneSepidarStagingParty[];
  optedOutMobiles?: Iterable<string>;
  periodId?: string;
  periodStartJalali?: string | null;
  periodEndJalali?: string | null;
}

/**
 * Deterministically merges and deduplicates all valid Iranian mobile numbers across
 * all customer, invoice, online store, production order, and Sepidar sources.
 */
export function aggregateCustomerPhoneDirectory(
  input: AggregateCustomerPhoneDirectoryInput
): CustomerPhoneDirectoryResponse {
  const periodFilter = input.periodId && input.periodId !== 'all' ? String(input.periodId).trim() : 'all';
  const pStart = normalizeJalaliDateKey(input.periodStartJalali);
  const pEnd = normalizeJalaliDateKey(input.periodEndJalali);

  const isDateWithinPeriod = (jalali: string | null): boolean => {
    if (periodFilter === 'all') return true;
    if (!jalali) return true;
    if (pStart && jalali < pStart) return false;
    if (pEnd && jalali > pEnd) return false;
    return true;
  };

  const optedOutSet = new Set<string>();
  if (input.optedOutMobiles) {
    for (const rawMob of input.optedOutMobiles) {
      const m = normalizeIranMobileStrict(rawMob);
      if (m) optedOutSet.add(m);
    }
  }

  interface AccEntry {
    mobile: string;
    name: string;
    hasRealName: boolean;
    hasCustomerProfile: boolean;
    customerId: string | null;
    customerCode: string | null;
    channels: Set<CustomerPhoneChannel>;
    seenInvoiceKeys: Set<string>;
    invoiceCount: number;
    totalPurchaseRial: number;
    lastActivityDate: string | null;
    periodIds: Set<string>;
  }

  const byMobile = new Map<string, AccEntry>();
  const customerMobileById = new Map<string, string>();
  const customerNameById = new Map<string, string>();

  const ensureEntry = (mobile: string): AccEntry => {
    let entry = byMobile.get(mobile);
    if (!entry) {
      entry = {
        mobile,
        name: '',
        hasRealName: false,
        hasCustomerProfile: false,
        customerId: null,
        customerCode: null,
        channels: new Set<CustomerPhoneChannel>(),
        seenInvoiceKeys: new Set<string>(),
        invoiceCount: 0,
        totalPurchaseRial: 0,
        lastActivityDate: null,
        periodIds: new Set<string>(),
      };
      byMobile.set(mobile, entry);
    }
    return entry;
  };

  const considerName = (entry: AccEntry, candidate?: string | null) => {
    const clean = String(candidate ?? '').trim();
    if (!clean) return;
    const isPlaceholder = isPlaceholderCustomerName(clean, entry.mobile);
    if (!isPlaceholder) {
      if (!entry.hasRealName || clean.length > entry.name.length) {
        entry.name = clean;
        entry.hasRealName = true;
      }
    } else if (!entry.name) {
      entry.name = clean;
    }
  };

  const considerDate = (entry: AccEntry, rawDate?: string | null) => {
    const d = normalizeJalaliDateKey(rawDate);
    if (!d) return;
    if (!entry.lastActivityDate || d > entry.lastActivityDate) {
      entry.lastActivityDate = d;
    }
  };

  // 1) Master Customers (ERP + Online + Sepidar synced)
  for (const c of input.customers || []) {
    if (!c) continue;
    const cPeriod = c.periodId ? String(c.periodId).trim() : '';
    const primaryMob = normalizeIranMobileStrict(c.phone) || normalizeIranMobileStrict(c.tel);
    if (c.id && primaryMob) {
      customerMobileById.set(String(c.id), primaryMob);
    }
    if (c.id && c.name && !isPlaceholderCustomerName(c.name, primaryMob)) {
      customerNameById.set(String(c.id), String(c.name).trim());
    }

    if (periodFilter !== 'all' && cPeriod && cPeriod !== periodFilter) {
      continue;
    }

    const candidateMobiles = new Set<string>();
    if (primaryMob) candidateMobiles.add(primaryMob);
    const telMob = normalizeIranMobileStrict(c.tel);
    if (telMob) candidateMobiles.add(telMob);
    if (Array.isArray(c.additionalPhones)) {
      for (const extraPh of c.additionalPhones) {
        const em = normalizeIranMobileStrict(extraPh);
        if (em) candidateMobiles.add(em);
      }
    }
    if (Array.isArray(c.addresses)) {
      for (const addr of c.addresses) {
        const am = normalizeIranMobileStrict(addr?.phone);
        if (am) candidateMobiles.add(am);
      }
    }

    for (const mob of candidateMobiles) {
      const entry = ensureEntry(mob);
      entry.hasCustomerProfile = true;
      if (c.id && !entry.customerId) entry.customerId = String(c.id);
      if (c.code && !entry.customerCode) entry.customerCode = String(c.code);
      if (cPeriod) entry.periodIds.add(cPeriod);
      entry.channels.add('customer_master');

      const src = String(c.customerSource || '');
      const notes = String(c.notes || '');
      if (
        src === 'online_store' ||
        src === 'both' ||
        c.hasOnlineAccount ||
        String(c.id || '').startsWith('cust-onl-') ||
        notes.includes('فروشگاه آنلاین')
      ) {
        entry.channels.add('online_store');
      }
      if (c.sourceSystem === 'sepidar') {
        entry.channels.add('sepidar_invoice');
      }

      considerName(entry, c.name);
      considerName(entry, c.contactPerson);
      if (Array.isArray(c.addresses)) {
        for (const addr of c.addresses) {
          considerName(entry, addr?.receiverName);
        }
      }
    }
  }

  // 2) Unified POS Invoices (`pos_invoices`: ERP POS + Sepidar + Online Store)
  const seenSepidarSourceIdsFromPos = new Set<string>();
  for (const inv of input.posInvoices || []) {
    if (!inv) continue;
    const status = String(inv.status || '');
    if (status === 'voided' || status === 'suspended') continue;

    const invPeriod = inv.periodId ? String(inv.periodId).trim() : '';
    const saleDate = normalizeJalaliDateKey(inv.saleDate);
    if (periodFilter !== 'all') {
      if (invPeriod && invPeriod !== periodFilter) continue;
      if (!invPeriod && !isDateWithinPeriod(saleDate)) continue;
    }

    const directMob = normalizeIranMobileStrict(inv.customerPhone);
    const linkedMob = inv.customerId ? customerMobileById.get(String(inv.customerId)) || null : null;
    const mob = directMob || linkedMob;
    if (!mob) continue;

    const entry = ensureEntry(mob);
    if (invPeriod) entry.periodIds.add(invPeriod);
    considerDate(entry, saleDate);

    if (inv.customerId && !entry.customerId) entry.customerId = String(inv.customerId);
    if (inv.customerCode && !entry.customerCode) entry.customerCode = String(inv.customerCode);

    const linkedName = inv.customerId ? customerNameById.get(String(inv.customerId)) : undefined;
    considerName(entry, inv.customerName);
    if (linkedName) considerName(entry, linkedName);

    const src = String(inv.sourceSystem || 'erp_pos');
    if (src === 'sepidar') {
      entry.channels.add('sepidar_invoice');
      const isWalkInSepidar = Boolean(
        inv.isWalkIn ||
          !inv.customerId ||
          isPlaceholderCustomerName(inv.customerName, mob)
      );
      if (isWalkInSepidar && directMob) {
        entry.channels.add('sepidar_walkin');
      }
      if (inv.externalSourceId) {
        seenSepidarSourceIdsFromPos.add(String(inv.externalSourceId).trim());
      } else if (inv.id) {
        const idStr = String(inv.id);
        const prefix = invPeriod ? `sep-posinv-${invPeriod}-` : '';
        if (prefix && idStr.startsWith(prefix)) {
          seenSepidarSourceIdsFromPos.add(idStr.slice(prefix.length));
        } else if (idStr.startsWith('sep-posinv-')) {
          const lastDash = idStr.lastIndexOf('-');
          if (lastDash > 'sep-posinv-'.length - 1) {
            seenSepidarSourceIdsFromPos.add(idStr.slice(lastDash + 1));
          }
        }
      }
    } else if (src === 'online_store') {
      entry.channels.add('online_store');
    } else {
      entry.channels.add('erp_pos');
    }

    const invKey = inv.id ? `pos:${inv.id}` : `pos:${src}:${saleDate || ''}:${inv.netTotal || 0}`;
    if (!entry.seenInvoiceKeys.has(invKey)) {
      entry.seenInvoiceKeys.add(invKey);
      const sign = inv.isReturnDoc ? -1 : 1;
      if (!inv.isReturnDoc) entry.invoiceCount += 1;
      entry.totalPurchaseRial += Math.round(Number(inv.netTotal || 0)) * sign;
    }
  }

  // 3) Sepidar Staging Sale Invoices (catches walk-in PartyPhone even before auto-sync runs!)
  for (const sInv of input.sepidarStagingInvoices || []) {
    if (!sInv || sInv.isCancelled) continue;
    const jalali = normalizeJalaliDateKey(sInv.jalaliDate);
    if (!isDateWithinPeriod(jalali)) continue;

    const mob = normalizeIranMobileStrict(sInv.partyPhone);
    if (!mob) continue;

    const entry = ensureEntry(mob);
    entry.channels.add('sepidar_invoice');
    const isWalkIn = !sInv.partyRef || isPlaceholderCustomerName(sInv.partyName, mob);
    if (isWalkIn) {
      entry.channels.add('sepidar_walkin');
    }
    considerName(entry, sInv.partyName);
    considerDate(entry, jalali);

    const sid = sInv.sourceId ? String(sInv.sourceId).trim() : '';
    if (sid && !seenSepidarSourceIdsFromPos.has(sid)) {
      const invKey = `sep-stg:${sid}`;
      if (!entry.seenInvoiceKeys.has(invKey)) {
        entry.seenInvoiceKeys.add(invKey);
        const sign = sInv.isReturn ? -1 : 1;
        if (!sInv.isReturn) entry.invoiceCount += 1;
        entry.totalPurchaseRial += Math.round(Number(sInv.netAmountRial || 0)) * sign;
      }
    }
  }

  // 4) Sepidar Staging Parties (only when viewing all periods — catches party phones waiting in staging)
  if (periodFilter === 'all') {
    for (const sp of input.sepidarStagingParties || []) {
      if (!sp || !Array.isArray(sp.phones)) continue;
      for (const rawPh of sp.phones) {
        const mob = normalizeIranMobileStrict(rawPh);
        if (!mob) continue;
        const entry = ensureEntry(mob);
        entry.channels.add('sepidar_invoice');
        considerName(entry, sp.name);
      }
    }
  }

  // 5) Online Store Orders (`online_orders`)
  for (const ord of input.onlineOrders || []) {
    if (!ord) continue;
    const st = String(ord.status || '');
    if (st === 'cancelled' || st === 'failed') continue;
    const ordPeriod = ord.periodId ? String(ord.periodId).trim() : '';
    const jalali = normalizeJalaliDateKey(ord.jalaliDate);
    if (periodFilter !== 'all') {
      if (ordPeriod && ordPeriod !== periodFilter) continue;
      if (!ordPeriod && !isDateWithinPeriod(jalali)) continue;
    }

    const mob = normalizeIranMobileStrict(ord.customerMobile);
    if (!mob) continue;
    const entry = ensureEntry(mob);
    entry.channels.add('online_store');
    if (ordPeriod) entry.periodIds.add(ordPeriod);
    considerName(entry, ord.customerName);
    considerDate(entry, jalali);

    const invKey = ord.id ? `onl:${ord.id}` : `onl:${jalali || ''}:${ord.totalRial || 0}`;
    if (!entry.seenInvoiceKeys.has(invKey)) {
      entry.seenInvoiceKeys.add(invKey);
      entry.invoiceCount += 1;
      entry.totalPurchaseRial += Math.round(Number(ord.totalRial || 0));
    }
  }

  // 6) Customer Production Orders (`customerProductionOrders`)
  for (const po of input.productionOrders || []) {
    if (!po || po.status === 'cancelled') continue;
    const poPeriod = po.periodId ? String(po.periodId).trim() : '';
    const poDate = normalizeJalaliDateKey(po.orderDate) || normalizeJalaliDateKey(po.deliveryDate);
    if (periodFilter !== 'all') {
      if (poPeriod && poPeriod !== periodFilter) continue;
      if (!poPeriod && !isDateWithinPeriod(poDate)) continue;
    }

    const mob = normalizeIranMobileStrict(po.customerPhone);
    if (!mob) continue;
    const entry = ensureEntry(mob);
    entry.channels.add('production_order');
    if (poPeriod) entry.periodIds.add(poPeriod);
    considerName(entry, po.customerName);
    considerDate(entry, poDate);

    const invKey = po.id ? `prodord:${po.id}` : `prodord:${poDate || ''}:${po.totalAmount || 0}`;
    if (!entry.seenInvoiceKeys.has(invKey)) {
      entry.seenInvoiceKeys.add(invKey);
      entry.invoiceCount += 1;
      entry.totalPurchaseRial += Math.round(Number(po.totalAmount || 0));
    }
  }

  // Finalize sorted output & summary KPIs
  const channelCounts: Record<CustomerPhoneChannel, number> = {
    customer_master: 0,
    erp_pos: 0,
    sepidar_invoice: 0,
    sepidar_walkin: 0,
    online_store: 0,
    production_order: 0,
  };

  let eligibleForSmsCount = 0;
  let optedOutCount = 0;
  let walkInOnlyCount = 0;
  let totalPurchaseRial = 0;

  const entries: CustomerPhoneDirectoryEntry[] = Array.from(byMobile.values())
    .map((acc) => {
      const channels = ALL_CUSTOMER_PHONE_CHANNELS.filter((ch) => acc.channels.has(ch));
      const smsOptOut = optedOutSet.has(acc.mobile);
      const canReceivePromoSms = !smsOptOut;
      const safeTotal = Math.max(0, Math.round(acc.totalPurchaseRial));

      for (const ch of channels) channelCounts[ch] += 1;
      if (smsOptOut) optedOutCount += 1;
      else eligibleForSmsCount += 1;
      if (!acc.hasCustomerProfile) walkInOnlyCount += 1;
      totalPurchaseRial += safeTotal;

      return {
        mobile: acc.mobile,
        name: acc.hasRealName
          ? acc.name
          : acc.name || (acc.channels.has('sepidar_walkin') ? 'مشتری متفرقه سپیدار' : 'مشتری بدون نام'),
        hasCustomerProfile: acc.hasCustomerProfile,
        customerId: acc.customerId,
        customerCode: acc.customerCode,
        channels,
        invoiceCount: acc.invoiceCount,
        totalPurchaseRial: safeTotal,
        lastActivityDate: acc.lastActivityDate,
        periodIds: Array.from(acc.periodIds).sort(),
        smsOptOut,
        canReceivePromoSms,
      };
    })
    .sort((a, b) => {
      // Latest activity first, then highest purchase, then mobile
      if ((b.lastActivityDate || '') !== (a.lastActivityDate || '')) {
        return (b.lastActivityDate || '').localeCompare(a.lastActivityDate || '');
      }
      if (b.totalPurchaseRial !== a.totalPurchaseRial) {
        return b.totalPurchaseRial - a.totalPurchaseRial;
      }
      return a.mobile.localeCompare(b.mobile);
    });

  return {
    entries,
    summary: {
      totalUniqueMobiles: entries.length,
      eligibleForSmsCount,
      optedOutCount,
      walkInOnlyCount,
      channelCounts,
      totalPurchaseRial,
    },
    periodId: periodFilter,
    generatedAt: new Date().toISOString(),
  };
}
