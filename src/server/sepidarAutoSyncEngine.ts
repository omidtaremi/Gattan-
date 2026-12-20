/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automatic, Formula-Safe Sepidar POS -> Operational ERP Synchronization Engine
 *
 * HARD GUARANTEES:
 * 1. NEVER creates `stockMovements` or `accountingVouchers` (strictly operational sync only).
 * 2. NEVER mutates `accountId`, `id`, `unit`, `isWip`, `productSupplyType`, `cogsPrice`,
 *    or `productFormulas` on matched existing ERP products (preserves BOM / COGS integrity
 *    even when Sepidar codes have leading zeros like `0102` vs ERP `102`).
 * 3. Stamps every created or synced ERP record with `sourceSystem: 'sepidar'`,
 *    `sourceLabel: 'سپیدار'`, `sepidarSourceId`, and `sepidarSourceCode`.
 * 4. Skips customers/parties with zero balance AND zero turnover in the active period
 *    (when `onlyActiveOrNonZeroBalanceCustomers` is enabled), keeping them in staging and
 *    auto-importing them immediately when their first document arrives.
 * 5. Converts multi-channel Sepidar POS.Receipts 1-to-1 into composite `TreasuryReceipt`
 *    records with `paymentLines` (cash + POS terminals + bank transfers + cheque).
 * 6. Guards against double-counting months that already have non-Sepidar (Excel) sales.
 * 7. Propagates subsequent edits & cancellations idempotently via deterministic IDs.
 */

import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  getPgPoolAsync,
  loadCollectionsFromPg,
  syncCollectionsDeltaToPg,
  type PgUserPublic,
} from './pgDb.ts';
import { broadcastBranchUpdate } from './realtimeHub.ts';
import { appendProductSalePriceHistory } from '../shared/productSalePriceHistory.ts';
import {
  DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG,
  analyzeSepidarItemPayload,
  extractJalaliDateInfo,
  extractReceiptChannelBreakdown,
  extractSepidarItemGroupInfo,
  extractSepidarItemSalePriceRial,
  normalizeSyncStartDate,
  resolveSepidarItemUnit,
  toRialInteger,
  type SepidarAutoSyncConfig,
  type SepidarAutoSyncEntityStats,
  type SepidarAutoSyncRunResult,
  type SepidarEntityType,
  type SepidarMappedStatusMeaning,
} from '../shared/sepidarPos.ts';
import { derivePrimaryPaymentMethod } from '../shared/treasuryReceipt.ts';
import type { PosInvoiceLine } from '../shared/erpOperations.ts';
import {
  rebuildSalesProjectionsFromPosInvoices,
  upsertExternalPosInvoicesBulk,
  type UpsertExternalPosInvoiceInput,
} from './erpOperationsRepo.ts';
import type {
  BankAccount,
  CashDrawer,
  CounterpartySettlement,
  Customer,
  PosTerminal,
  Product,
  ProductCategory,
  ProductSale,
  PurchaseInvoice,
  SalesTransaction,
  Supplier,
  TreasuryPayment,
  TreasuryReceipt,
  TreasuryReceiptPaymentLine,
} from '../types';

const AUTO_SYNC_SETTINGS_DDL = `
CREATE TABLE IF NOT EXISTS sepidar_auto_sync_settings (
  branch_id TEXT PRIMARY KEY,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const ensuredSettingsBranches = new Set<string>();
const activeAutoSyncLocks = new Set<string>();

export interface SepidarAutoSyncJobState {
  jobId: string;
  branchId: string;
  status: 'idle' | 'running' | 'completed' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  progressLabel: string;
  result: SepidarAutoSyncRunResult | null;
  error: string | null;
}

const branchAutoSyncJobs = new Map<string, SepidarAutoSyncJobState>();

export function getSepidarAutoSyncJobStatus(branchId: string): SepidarAutoSyncJobState {
  const existing = branchAutoSyncJobs.get(branchId);
  if (existing) return existing;
  return {
    jobId: '',
    branchId,
    status: activeAutoSyncLocks.has(branchId) ? 'running' : 'idle',
    startedAt: null,
    finishedAt: null,
    progressLabel: activeAutoSyncLocks.has(branchId) ? 'همگام‌سازی خودکار در حال اجراست...' : '',
    result: null,
    error: null,
  };
}

export function startSepidarAutoSyncJob(params: {
  branchId: string;
  actor: PgUserPublic;
  ipAddress?: string;
  onComplete?: (result: SepidarAutoSyncRunResult) => Promise<void> | void;
}): { started: boolean; job: SepidarAutoSyncJobState } {
  const { branchId, actor, ipAddress, onComplete } = params;
  const current = branchAutoSyncJobs.get(branchId);
  if ((current && current.status === 'running') || activeAutoSyncLocks.has(branchId)) {
    return {
      started: false,
      job:
        current && current.status === 'running'
          ? current
          : {
              jobId: `sync_${Date.now()}`,
              branchId,
              status: 'running',
              startedAt: new Date().toISOString(),
              finishedAt: null,
              progressLabel: 'همگام‌سازی خودکار هم‌اکنون در حال اجراست...',
              result: null,
              error: null,
            },
    };
  }

  const job: SepidarAutoSyncJobState = {
    jobId: `sync_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    branchId,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    progressLabel: 'در حال آماده‌سازی و خواندن اطلاعات سپیدار...',
    result: null,
    error: null,
  };
  branchAutoSyncJobs.set(branchId, job);

  void (async () => {
    try {
      const result = await runSepidarAutoSyncForBranch({
        branchId,
        actor,
        mode: 'manual_full',
        ipAddress,
        onProgress: (label) => {
          const j = branchAutoSyncJobs.get(branchId);
          if (j && j.jobId === job.jobId && j.status === 'running') {
            j.progressLabel = label;
          }
        },
      });
      const finishedJob: SepidarAutoSyncJobState = {
        ...job,
        status: 'completed',
        finishedAt: new Date().toISOString(),
        progressLabel: result.message || 'همگام‌سازی خودکار با موفقیت تکمیل شد.',
        result,
        error: null,
      };
      branchAutoSyncJobs.set(branchId, finishedJob);
      if (onComplete) {
        try {
          await onComplete(result);
        } catch (cbErr) {
          console.warn('[SepidarAutoSync] Post-complete callback warning:', (cbErr as any)?.message || cbErr);
        }
      }
    } catch (err: any) {
      branchAutoSyncJobs.set(branchId, {
        ...job,
        status: 'failed',
        finishedAt: new Date().toISOString(),
        progressLabel: 'خطا در اجرای همگام‌سازی خودکار',
        result: null,
        error: err?.message || 'خطا در اجرای همگام‌سازی خودکار سپیدار',
      });
    }
  })();

  return { started: true, job };
}

export function extractSepidarPartyPhone(
  payload: Record<string, any> | null | undefined,
  fallbackPhone?: string | null
): string | null {
  const candidates = [payload?.PartyPhone, fallbackPhone];
  for (const raw of candidates) {
    if (raw === undefined || raw === null) continue;
    const normalized = String(raw)
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .trim();
    if (!normalized) continue;
    const digitsOnly = normalized.replace(/[^0-9]/g, '');
    if (digitsOnly.length < 4 || /^0+$/.test(digitsOnly)) continue;
    return normalized;
  }
  return null;
}

const SEPIDAR_TAG_BASE = {
  sourceSystem: 'sepidar' as const,
  sourceLabel: 'سپیدار',
};

const WEEKDAYS_FA = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه', 'شنبه'];

function emptyEntityStats(): SepidarAutoSyncEntityStats {
  return {
    created: 0,
    linked: 0,
    updated: 0,
    skipped: 0,
    needsReview: 0,
    cancelled: 0,
  };
}

export function normalizeCodeSafe(val: unknown): string {
  return String(val ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .trim()
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function stripLeadingZerosSafe(normCode: string): string {
  if (!normCode) return '';
  return normCode.replace(/^0+(?=\d)/, '');
}

export function codesMatchIgnoringLeadingZeros(a: unknown, b: unknown): boolean {
  const na = normalizeCodeSafe(a);
  const nb = normalizeCodeSafe(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const sa = stripLeadingZerosSafe(na);
  const sb = stripLeadingZerosSafe(nb);
  return Boolean(sa && sb && sa === sb);
}

export function normalizeTitleSafe(val: unknown): string {
  return String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ');
}

export function normalizeIranPhoneSafe(raw: unknown): string {
  const digits = String(raw ?? '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0098') && digits.length >= 14) return `0${digits.slice(4)}`;
  if (digits.startsWith('98') && digits.length >= 12) return `0${digits.slice(2)}`;
  if (digits.startsWith('9') && digits.length === 10) return `0${digits}`;
  return digits;
}

function parseJalaliYmd(jalaliDate: string | null | undefined): { year: number; month: number; day: number } | null {
  const s = String(jalaliDate || '').trim();
  const m = s.match(/^(1[34]\d{2})[/-](\d{1,2})[/-](\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function normalizeAsciiTimeDigits(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

function parseClockComponents(
  raw: unknown,
  opts?: { allowStandaloneTime?: boolean }
): { hour: number; minute: number; second: number; time: string; shortTime: string; isExactMidnight: boolean } | null {
  const s = normalizeAsciiTimeDigits(raw);
  if (!s) return null;

  const pattern = opts?.allowStandaloneTime
    ? /(?:^|[T ])(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/
    : /[T ](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/;
  const m = s.match(pattern);
  if (!m) return null;

  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = m[3] !== undefined ? Number(m[3]) : 0;
  if (
    !Number.isFinite(hour) ||
    !Number.isFinite(minute) ||
    !Number.isFinite(second) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }

  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const ss = String(second).padStart(2, '0');
  return {
    hour,
    minute,
    second,
    time: `${hh}:${mm}:${ss}`,
    shortTime: `${hh}:${mm}`,
    isExactMidnight: hour === 0 && minute === 0 && second === 0,
  };
}

/**
 * Pure helper: Extracts exact local Iran time (`HH:MM:SS` and `HH:MM`), `hour` (0..23),
 * and Persian `weekday` from a Sepidar document.
 *
 * Priority for clock time:
 *   1. Explicit time column (`Time`, `CreationTime`, `InvoiceTime`) if non-midnight
 *   2. `docDate` (`Date`) if it carries a non-midnight time component
 *   3. `creationDate` (`CreationDate`) — primary invoice registration timestamp in Sepidar POS
 *   4. `lastModDate` (`LastModificationDate` / `sourceModDate`) — fallback for older staged rows
 *   5. Default `12:00:00` / `12` only when no time source is available
 *
 * Weekday is always computed from the business `docDate` (never from `lastModDate`).
 */
export function extractSepidarDocTimeAndHour(params: {
  docDate?: unknown;
  creationDate?: unknown;
  explicitTime?: unknown;
  lastModDate?: unknown;
}): { time: string; shortTime: string; hour: number; weekday: string } {
  const candidates = [
    parseClockComponents(params.explicitTime, { allowStandaloneTime: true }),
    parseClockComponents(params.docDate, { allowStandaloneTime: false }),
    parseClockComponents(params.creationDate, { allowStandaloneTime: false }),
    parseClockComponents(params.lastModDate, { allowStandaloneTime: false }),
  ];

  const picked = candidates.find((c) => c !== null && !c.isExactMidnight) || null;

  let weekday = '';
  const dateIso = extractIsoDateOnly(params.docDate);
  if (dateIso) {
    const dt = new Date(`${dateIso}T12:00:00Z`);
    if (!Number.isNaN(dt.getTime())) {
      weekday = WEEKDAYS_FA[dt.getUTCDay()] || '';
    }
  } else {
    const rawDoc = String(params.docDate || '').trim();
    if (rawDoc) {
      const dt = new Date(rawDoc);
      if (!Number.isNaN(dt.getTime())) {
        weekday = WEEKDAYS_FA[dt.getUTCDay()] || '';
      }
    }
  }

  if (!picked) {
    return { time: '12:00:00', shortTime: '12:00', hour: 12, weekday };
  }

  return {
    time: picked.time,
    shortTime: picked.shortTime,
    hour: picked.hour,
    weekday,
  };
}

function extractIsoDateOnly(rawDate: unknown): string | null {
  const s = String(rawDate || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (m) return m[1];
  try {
    return normalizeSyncStartDate(s);
  } catch {
    return null;
  }
}

function isDocWithinDateBounds(
  docDateRaw: unknown,
  jalaliDateRaw: string | null | undefined,
  autoSyncStartDate: string | null | undefined,
  periodStartJalali?: string,
  periodEndJalali?: string
): boolean {
  const docIso = extractIsoDateOnly(docDateRaw) || (jalaliDateRaw ? extractIsoDateOnly(jalaliDateRaw) : null);
  if (autoSyncStartDate && docIso && docIso < autoSyncStartDate) {
    return false;
  }
  const normJalali = jalaliDateRaw ? jalaliDateRaw.replace(/-/g, '/') : null;
  if (normJalali && periodStartJalali) {
    const pStart = periodStartJalali.replace(/-/g, '/');
    if (normJalali < pStart) return false;
  }
  if (normJalali && periodEndJalali) {
    const pEnd = periodEndJalali.replace(/-/g, '/');
    if (normJalali > pEnd) return false;
  }
  return true;
}

export interface StagingRowLite {
  id: string;
  entityType: SepidarEntityType;
  sourceId: string;
  sourceDbName?: string;
  agentId?: string;
  docDate: string | null;
  sourceModDate?: string | null;
  jalaliDate: string | null;
  jalaliYearMonth: string | null;
  docNumber: string | null;
  rawStateCode: string | null;
  isReturn: boolean;
  isActiveInSource: boolean | null;
  totalAmountRial: number;
  netAmountRial: number;
  payload: Record<string, any>;
  matchStatus: string;
  erpEntityType: string | null;
  erpRecordId: string | null;
}

/**
 * Pure helper: Computes the set of Sepidar Party source IDs that have
 * either a non-zero account balance/credit OR at least one active-period
 * financial document (sale, purchase, receipt, payment, or offsetting).
 */
export function computeActiveSepidarPartyIds(params: {
  parties: StagingRowLite[];
  documents: StagingRowLite[];
  statusMap: Map<string, SepidarMappedStatusMeaning>;
  autoSyncStartDate: string | null;
  periodStartJalali?: string;
  periodEndJalali?: string;
}): Set<string> {
  const activePartyIds = new Set<string>();

  // 1) Parties with non-zero reported balance / customer credit
  for (const pt of params.parties) {
    const p = pt.payload || {};
    const credit = toRialInteger(p.CustomerCredit ?? p.Balance ?? p.OpeningBalance ?? 0);
    if (credit !== 0) {
      activePartyIds.add(String(pt.sourceId));
    }
  }

  // Build invoice -> party lookup for receipts/payments missing direct PartyRef
  const salePartyById = new Map<string, string>();
  const purchasePartyById = new Map<string, string>();
  for (const d of params.documents) {
    if (d.entityType === 'sale_invoice' && d.payload?.PartyRef !== undefined && d.payload?.PartyRef !== null) {
      salePartyById.set(String(d.sourceId), String(d.payload.PartyRef).trim());
    } else if (
      d.entityType === 'purchase_invoice' &&
      d.payload?.PartyRef !== undefined &&
      d.payload?.PartyRef !== null
    ) {
      purchasePartyById.set(String(d.sourceId), String(d.payload.PartyRef).trim());
    }
  }

  // 2) Parties with turnover / documents in the active period
  for (const doc of params.documents) {
    const stateMeaning = resolveDocumentStatusMeaning(doc, params.statusMap);
    if (stateMeaning === 'cancelled' || stateMeaning === 'ignored' || stateMeaning === 'draft') {
      continue;
    }
    if (
      !isDocWithinDateBounds(
        doc.docDate,
        doc.jalaliDate,
        params.autoSyncStartDate,
        params.periodStartJalali,
        params.periodEndJalali
      )
    ) {
      continue;
    }
    const p = doc.payload || {};
    const addParty = (raw: unknown) => {
      const s = String(raw ?? '').trim();
      if (s && s !== '0' && s !== 'null' && s !== 'undefined') activePartyIds.add(s);
    };

    if (doc.entityType === 'sale_invoice' || doc.entityType === 'purchase_invoice') {
      addParty(p.PartyRef);
    } else if (doc.entityType === 'receipt' || doc.entityType === 'payment') {
      addParty(p.PartyRef);
      if (p.SaleInvoiceRef) addParty(salePartyById.get(String(p.SaleInvoiceRef).trim()));
      if (p.PurchaseInvoiceRef) addParty(purchasePartyById.get(String(p.PurchaseInvoiceRef).trim()));
      if (Array.isArray(p.Settlements)) {
        for (const st of p.Settlements) {
          addParty(st?.PartyRef);
          if (st?.SaleInvoiceRef) addParty(salePartyById.get(String(st.SaleInvoiceRef).trim()));
          if (st?.PurchaseInvoiceRef) addParty(purchasePartyById.get(String(st.PurchaseInvoiceRef).trim()));
          if (Array.isArray(st?.Items)) {
            for (const si of st.Items) {
              addParty(si?.PartyRef);
              if (si?.SaleInvoiceRef) addParty(salePartyById.get(String(si.SaleInvoiceRef).trim()));
              if (si?.PurchaseInvoiceRef) addParty(purchasePartyById.get(String(si.PurchaseInvoiceRef).trim()));
            }
          }
        }
      }
    } else if (doc.entityType === 'offsetting') {
      addParty(p.DebitPartyRef);
      addParty(p.CreditPartyRef);
    }
  }

  return activePartyIds;
}

export function resolveDocumentStatusMeaning(
  doc: Pick<StagingRowLite, 'entityType' | 'rawStateCode' | 'isReturn'>,
  statusMap: Map<string, SepidarMappedStatusMeaning>
): SepidarMappedStatusMeaning {
  const codeGroup =
    doc.entityType === 'sale_invoice'
      ? 'sale_state'
      : doc.entityType === 'purchase_invoice'
      ? 'purchase_state'
      : doc.entityType === 'receipt'
      ? 'receipt_state'
      : doc.entityType === 'payment'
      ? 'payment_state'
      : doc.entityType === 'offsetting'
      ? 'offsetting_state'
      : '';
  const raw = doc.rawStateCode !== null && doc.rawStateCode !== undefined ? String(doc.rawStateCode).trim() : '';
  if (!raw) {
    // Sepidar OffSetting often has no State column -> confirmed
    return doc.isReturn ? 'returned' : 'confirmed';
  }
  const mapped = statusMap.get(`${codeGroup}:${raw}`);
  if (mapped && mapped !== 'unmapped') return mapped;
  // Standard Sepidar defaults if status table hasn't been manually mapped yet:
  // State 1 = confirmed (or returned if IsReturn=true); State 2/3/0 may vary, treat 1 as confirmed safely.
  if (raw === '1') return doc.isReturn ? 'returned' : 'confirmed';
  if (raw === '0') return 'draft';
  if (raw === '3' || raw === '4') return 'cancelled';
  return 'unmapped';
}

/**
 * Pure helper: Formula-safe matching & sync of a single Sepidar `item` into ERP `products`.
 * NEVER mutates `accountId`, `id`, `unit`, `isWip`, `productSupplyType`, `cogsPrice`, or `productFormulas`
 * on an existing ERP product!
 */
export function syncSepidarItemFormulaSafe(params: {
  rec: StagingRowLite;
  products: Product[];
  productCategories: ProductCategory[];
  activePeriodId: string;
  config: SepidarAutoSyncConfig;
}): {
  outcome: 'created' | 'linked' | 'updated' | 'needs_review' | 'skipped';
  erpProductId: string | null;
  erpLabel: string | null;
  note: string;
  mutatedProducts: boolean;
  mutatedCategories: boolean;
} {
  const { rec, products, productCategories, activePeriodId, config } = params;
  const p = rec.payload || {};
  const itemInfo = analyzeSepidarItemPayload(p);
  const sepCode = itemInfo.code || String(p.Code || '').trim();
  const sepSalePrice = extractSepidarItemSalePriceRial(p);
  const sepBarcode = itemInfo.effectiveBarcode || '';

  const periodProducts = products.filter((x) => String(x?.periodId || '') === activePeriodId);

  // Layer 1: previously linked by erpRecordId or sepidarSourceId
  let matched: Product | undefined = undefined;
  if (rec.erpRecordId) {
    matched = periodProducts.find((x) => String(x.id) === String(rec.erpRecordId));
  }
  if (!matched) {
    matched = periodProducts.find((x) => String(x.sepidarSourceId || '') === String(rec.sourceId));
  }

  // Layer 2: Exact normalized accountId match
  if (!matched && sepCode) {
    const normSep = normalizeCodeSafe(sepCode);
    const exactMatches = periodProducts.filter((x) => normalizeCodeSafe(x.accountId) === normSep);
    if (exactMatches.length === 1) {
      matched = exactMatches[0];
    } else if (exactMatches.length > 1) {
      return {
        outcome: 'needs_review',
        erpProductId: null,
        erpLabel: null,
        note: `چند محصول در ERP دارای کد حسابداری یکسان (${sepCode}) هستند — نیازمند تطبیق دستی.`,
        mutatedProducts: false,
        mutatedCategories: false,
      };
    }
  }

  // Layer 3: Leading-zero-insensitive accountId match (e.g. Sepidar "0102" === ERP "102")
  if (!matched && sepCode) {
    const zeroMatches = periodProducts.filter((x) => codesMatchIgnoringLeadingZeros(x.accountId, sepCode));
    if (zeroMatches.length === 1) {
      matched = zeroMatches[0];
    } else if (zeroMatches.length > 1) {
      return {
        outcome: 'needs_review',
        erpProductId: null,
        erpLabel: null,
        note: `چند محصول در ERP با نادیده‌گرفتن صفر ابتدایی کد (${sepCode}) مطابقت دارند — نیازمند بررسی دستی.`,
        mutatedProducts: false,
        mutatedCategories: false,
      };
    }
  }

  // Layer 4: Unique valid barcode match
  if (!matched && sepBarcode && sepBarcode.length >= 4) {
    const normBar = normalizeCodeSafe(sepBarcode);
    const barMatches = periodProducts.filter((x) => normalizeCodeSafe(x.barcode) === normBar);
    if (barMatches.length === 1) {
      matched = barMatches[0];
    }
  }

  if (matched) {
    const idx = products.findIndex((x) => x.id === matched!.id);
    if (idx < 0) {
      return {
        outcome: 'skipped',
        erpProductId: null,
        erpLabel: null,
        note: 'محصول تطبیق‌شده در آرایه یافت نشد.',
        mutatedProducts: false,
        mutatedCategories: false,
      };
    }
    const cur = products[idx];
    const next: Product = { ...cur };
    let changed = false;

    // Stamp Sepidar tag & original code WITHOUT touching ERP `accountId`, `unit`, `isWip`, `productSupplyType`, `cogsPrice`!
    if (next.sourceSystem !== 'sepidar') {
      next.sourceSystem = 'sepidar';
      changed = true;
    }
    if (next.sourceLabel !== 'سپیدار') {
      next.sourceLabel = 'سپیدار';
      changed = true;
    }
    if (next.sepidarSourceId !== rec.sourceId) {
      next.sepidarSourceId = rec.sourceId;
      changed = true;
    }
    if (sepCode && next.sepidarSourceCode !== sepCode) {
      next.sepidarSourceCode = sepCode;
      changed = true;
    }

    // Safe commercial updates only
    if (config.updateExistingProductPrices && sepSalePrice > 0 && next.salePrice !== sepSalePrice) {
      next.salePriceHistory = appendProductSalePriceHistory({
        existingHistory: next.salePriceHistory,
        previousPrice: next.salePrice,
        newPrice: sepSalePrice,
        source: 'sepidar_sync',
        changedBy: 'همگام‌سازی خودکار سپیدار',
        note: `بروزرسانی خودکار قیمت از سپیدار (کد ${sepCode || rec.sourceId})`,
      });
      next.salePrice = sepSalePrice;
      changed = true;
    }
    if (sepBarcode && !next.barcode) {
      next.barcode = sepBarcode;
      changed = true;
    }
    if (
      config.updateExistingProductTitles &&
      !itemInfo.titleIsBarcode &&
      itemInfo.cleanTitle &&
      next.name !== itemInfo.cleanTitle
    ) {
      next.name = itemInfo.cleanTitle;
      changed = true;
    }

    if (changed) {
      products[idx] = next;
    }

    const erpLabel = `${next.name} (کد ERP: ${next.accountId || next.code})`;
    const alreadyLinked = rec.erpRecordId === next.id && rec.matchStatus === 'transferred';
    return {
      outcome: alreadyLinked ? (changed ? 'updated' : 'skipped') : changed ? 'updated' : 'linked',
      erpProductId: next.id,
      erpLabel,
      note:
        sepCode && normalizeCodeSafe(sepCode) !== normalizeCodeSafe(next.accountId)
          ? `اتصال خودکار امن (کد سپیدار ${sepCode} ↔ کد ERP ${next.accountId} بدون تغییر فرمولاسیون)`
          : `همگام‌سازی خودکار امن با محصول ERP (${erpLabel})`,
      mutatedProducts: changed,
      mutatedCategories: false,
    };
  }

  // Unmatched -> Create new ERP Final Product with Sepidar badge (never auto-published to online store)
  let mutatedCategories = false;
  const activeCats = productCategories.filter((c) => String(c.periodId || '') === activePeriodId);
  let categoryId = activeCats[0]?.id || productCategories[0]?.id || 'cat-1';
  const grpInfo = extractSepidarItemGroupInfo(p);
  if (grpInfo.groupTitle) {
    const normGrp = normalizeTitleSafe(grpInfo.groupTitle);
    const existingCat = activeCats.find((c) => normalizeTitleSafe(c.name) === normGrp);
    if (existingCat) {
      categoryId = existingCat.id;
    } else {
      const newCatId = `cat-sep-${crypto.createHash('md5').update(normGrp).digest('hex').slice(0, 8)}`;
      productCategories.push({
        id: newCatId,
        periodId: activePeriodId,
        name: grpInfo.groupTitle,
        defaultSupplyType: 'produced',
        isPurchased: false,
      });
      categoryId = newCatId;
      mutatedCategories = true;
    }
  }

  const prodName =
    itemInfo.cleanTitle ||
    (itemInfo.titleIsBarcode
      ? `کالای سپیدار ${sepCode || rec.sourceId}`
      : String(p.Title || `کالای سپیدار ${rec.sourceId}`).trim());
  const resolvedUnit = resolveSepidarItemUnit(p, 'عدد').unit;
  const newProdId = `sep-prod-${rec.sourceId}`;

  const newProduct: Product = {
    id: newProdId,
    periodId: activePeriodId,
    code: sepCode || `SEP-${rec.sourceId}`,
    accountId: sepCode || `SEP-${rec.sourceId}`,
    name: prodName,
    categoryId,
    unit: resolvedUnit,
    barcode: sepBarcode,
    packageType: 'سلفون',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: sepSalePrice,
    salePriceHistory: appendProductSalePriceHistory({
      newPrice: sepSalePrice,
      source: 'sepidar_sync',
      changedBy: 'همگام‌سازی خودکار سپیدار',
      note: `ثبت اولیه قیمت از سپیدار (کد ${sepCode || rec.sourceId})`,
      isInitialCreate: true,
    }),
    cogsPrice: 0,
    productSupplyType: 'produced',
    isPurchased: false,
    ...SEPIDAR_TAG_BASE,
    sepidarSourceId: rec.sourceId,
    sepidarSourceCode: sepCode || undefined,
  };

  products.push(newProduct);
  return {
    outcome: 'created',
    erpProductId: newProdId,
    erpLabel: `${prodName} (کد: ${newProduct.accountId})`,
    note: `ایجاد خودکار محصول جدید از سپیدار با برچسب سپیدار (${prodName})`,
    mutatedProducts: true,
    mutatedCategories,
  };
}

/**
 * Pure helper: Builds a composite 1-to-1 ERP TreasuryReceipt from a Sepidar POS.Receipt staging record.
 */
export function buildCompositeTreasuryReceiptFromSepidar(params: {
  rec: StagingRowLite;
  activePeriodId: string;
  counterpartyId?: string;
  counterpartyName: string;
  counterpartyType: 'customer' | 'supplier' | 'other';
  cashDrawerIdBySepidarId: Map<string, string>;
  posTerminalBySepidarId: Map<string, { id: string; bankAccountId?: string }>;
  bankAccountIdBySepidarId: Map<string, string>;
  fallbackCashDrawerId?: string;
  status: 'confirmed' | 'cancelled';
  existing?: TreasuryReceipt;
}): TreasuryReceipt {
  const {
    rec,
    activePeriodId,
    counterpartyId,
    counterpartyName,
    counterpartyType,
    cashDrawerIdBySepidarId,
    posTerminalBySepidarId,
    bankAccountIdBySepidarId,
    fallbackCashDrawerId,
    status,
    existing,
  } = params;
  const p = rec.payload || {};
  const breakdown = extractReceiptChannelBreakdown(p);
  const lines: TreasuryReceiptPaymentLine[] = [];

  const resolvedCashDrawerId =
    (p.CashRef !== undefined && p.CashRef !== null
      ? cashDrawerIdBySepidarId.get(String(p.CashRef).trim())
      : undefined) || fallbackCashDrawerId;

  // 1) Cash channel
  if (breakdown.cashRial > 0) {
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-cash`,
      method: 'cash',
      amount: breakdown.cashRial,
      cashDrawerId: resolvedCashDrawerId,
    });
  }

  // 2) POS items (preserves multiple POS swipes & tracking numbers!)
  const posItems = Array.isArray(p.PosItems) ? p.PosItems : [];
  if (posItems.length > 0) {
    posItems.forEach((pi: any, idx: number) => {
      const amt = toRialInteger(pi?.Amount);
      if (amt <= 0) return;
      const posRef = pi?.POSRef !== undefined && pi?.POSRef !== null ? String(pi.POSRef).trim() : '';
      const mappedPos = posRef ? posTerminalBySepidarId.get(posRef) : undefined;
      lines.push({
        id: `sep-rcpt-${rec.sourceId}-pos-${pi?.ReceiptPOSItemID ?? idx + 1}`,
        method: 'pos',
        amount: amt,
        posTerminalId: mappedPos?.id,
        bankAccountId: mappedPos?.bankAccountId,
        posTrackingNo: pi?.TransactionNumber ? String(pi.TransactionNumber).trim() : undefined,
      });
    });
  } else if (breakdown.posCardRial > 0) {
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-pos-1`,
      method: 'pos',
      amount: breakdown.posCardRial,
    });
  }

  // 3) Bank transfer / bank receipt items
  const bankItems = Array.isArray(p.BankReceiptItems) ? p.BankReceiptItems : [];
  if (bankItems.length > 0) {
    bankItems.forEach((bi: any, idx: number) => {
      const amt = toRialInteger(bi?.Amount);
      if (amt <= 0) return;
      const bRef = bi?.BankAccountRef !== undefined && bi?.BankAccountRef !== null ? String(bi.BankAccountRef).trim() : '';
      const mappedBankId = bRef ? bankAccountIdBySepidarId.get(bRef) : undefined;
      lines.push({
        id: `sep-rcpt-${rec.sourceId}-bank-${bi?.ReceiptBankReceiptItemID ?? idx + 1}`,
        method: 'bank_transfer',
        amount: amt,
        bankAccountId: mappedBankId,
        bankTransferRef: bi?.Number ? String(bi.Number).trim() : undefined,
      });
    });
  } else if (breakdown.bankTransferRial > 0) {
    const bRef = p.BankAccountRef !== undefined && p.BankAccountRef !== null ? String(p.BankAccountRef).trim() : '';
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-bank-1`,
      method: 'bank_transfer',
      amount: breakdown.bankTransferRial,
      bankAccountId: bRef ? bankAccountIdBySepidarId.get(bRef) : undefined,
    });
  }

  // 4) Other / cheque part
  if (breakdown.otherIdentifiedRial > 0) {
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-other`,
      method: 'cheque',
      amount: breakdown.otherIdentifiedRial,
      description: 'سایر اقلام دریافت سپیدار',
    });
  }

  const netAmt = Math.max(0, toRialInteger(rec.netAmountRial || rec.totalAmountRial || 0));
  if (lines.length === 0 && netAmt > 0) {
    lines.push({
      id: `sep-rcpt-${rec.sourceId}-fallback`,
      method: 'cash',
      amount: netAmt,
      cashDrawerId: resolvedCashDrawerId,
    });
  }

  const linesTotal = lines.reduce((s, l) => s + l.amount, 0);
  const totalAmount = linesTotal > 0 ? linesTotal : netAmt;
  const primaryMethod = derivePrimaryPaymentMethod(lines);
  const firstCash = lines.find((l) => l.method === 'cash');
  const firstPos = lines.find((l) => l.method === 'pos');
  const firstBank = lines.find((l) => l.method === 'bank_transfer' || l.method === 'pos');

  const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
  const { shortTime: time } = extractSepidarDocTimeAndHour({
    docDate: rec.docDate || p.Date,
    creationDate: p.CreationDate,
    explicitTime: p.Time ?? p.CreationTime,
    lastModDate: p.LastModificationDate || rec.sourceModDate,
  });

  return {
    ...(existing || {}),
    id: existing?.id || `sep-rcpt-${rec.sourceId}`,
    periodId: activePeriodId,
    receiptNo: rec.docNumber ? `SEP-RCV-${rec.docNumber}` : `SEP-RCV-${rec.sourceId}`,
    date: jalali,
    time,
    counterpartyType,
    counterpartyId,
    counterpartyName,
    paymentMethod: primaryMethod,
    paymentLines: lines,
    amount: totalAmount,
    cashDrawerId: firstCash?.cashDrawerId,
    posTerminalId: firstPos?.posTerminalId,
    posTrackingNo: firstPos?.posTrackingNo,
    bankAccountId: firstBank?.bankAccountId,
    bankTransferRef: firstBank?.bankTransferRef,
    category: 'تسویه فاکتور فروش',
    description: String(p.Description || '').trim() || `دریافت خودکار از صندوق سپیدار (شماره ${rec.docNumber || rec.sourceId})`,
    registeredBy: 'همگام‌سازی خودکار سپیدار',
    status,
    createdAt: existing?.createdAt || new Date().toISOString(),
    ...SEPIDAR_TAG_BASE,
    sepidarSourceId: rec.sourceId,
    sepidarSourceCode: rec.docNumber || rec.sourceId,
  };
}

/**
 * Pure helper: Rebuilds Sepidar-originated monthly `ProductSale` aggregates deterministically
 * from Sepidar `SalesTransaction` rows, without touching non-Sepidar (Excel/manual) ProductSale rows.
 */
export function rebuildSepidarProductSales(params: {
  existingProductSales: ProductSale[];
  salesTransactions: SalesTransaction[];
  activePeriodId: string;
}): ProductSale[] {
  const { existingProductSales, salesTransactions, activePeriodId } = params;
  // Keep all non-Sepidar records and other-period records intact
  const preserved = existingProductSales.filter(
    (ps) =>
      String(ps.periodId || '') !== activePeriodId ||
      (ps.sourceSystem !== 'sepidar' && !String(ps.id || '').startsWith('sep-ps-'))
  );

  const grouped = new Map<
    string,
    {
      year: number;
      month: number;
      productId: string;
      qtySold: number;
      discount: number;
      preDiscountAmount: number;
      netSalesAmount: number;
    }
  >();

  for (const tx of salesTransactions) {
    if (String(tx.periodId || '') !== activePeriodId) continue;
    if (tx.sourceSystem !== 'sepidar' && !String(tx.id || '').startsWith('sep-stx-')) continue;
    if (!tx.productId || !tx.year || !tx.month) continue;
    const key = `${tx.year}-${String(tx.month).padStart(2, '0')}:${tx.productId}`;
    const cur = grouped.get(key) || {
      year: tx.year,
      month: tx.month,
      productId: tx.productId,
      qtySold: 0,
      discount: 0,
      preDiscountAmount: 0,
      netSalesAmount: 0,
    };
    const qty = Number(tx.qtySold || 0);
    const disc = toRialInteger(tx.discount || 0);
    const net = toRialInteger(tx.salesAmount || 0);
    cur.qtySold = Math.round((cur.qtySold + qty) * 10000) / 10000;
    cur.discount += disc;
    cur.netSalesAmount += net;
    cur.preDiscountAmount += net + disc;
    grouped.set(key, cur);
  }

  const rebuilt: ProductSale[] = [];
  for (const [, g] of grouped.entries()) {
    if (g.qtySold === 0 && g.netSalesAmount === 0) continue;
    const ym = `${g.year}-${String(g.month).padStart(2, '0')}`;
    rebuilt.push({
      id: `sep-ps-${activePeriodId}-${ym}-${g.productId}`,
      salesPeriodId: `sp-${ym}`,
      periodId: activePeriodId,
      productId: g.productId,
      qtySold: g.qtySold,
      discount: g.discount,
      preDiscountAmount: g.preDiscountAmount,
      netSalesAmount: g.netSalesAmount,
      month: g.month,
      year: g.year,
      ...SEPIDAR_TAG_BASE,
      sepidarSourceId: `agg:${ym}:${g.productId}`,
    });
  }

  return [...preserved, ...rebuilt];
}

async function ensureAutoSyncSettingsTable(pool: Pool, branchId: string): Promise<void> {
  if (ensuredSettingsBranches.has(branchId)) return;
  await pool.query(AUTO_SYNC_SETTINGS_DDL);
  ensuredSettingsBranches.add(branchId);
}

export async function getSepidarAutoSyncConfig(branchId: string): Promise<SepidarAutoSyncConfig> {
  const pool = await getPgPoolAsync(branchId);
  if (!pool) return { ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG };
  await ensureAutoSyncSettingsTable(pool, branchId);
  const res = await pool.query(
    `SELECT config_json, updated_by, updated_at
     FROM sepidar_auto_sync_settings
     WHERE branch_id = $1`,
    [branchId]
  );
  if (res.rows.length === 0) {
    return { ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG };
  }
  const row = res.rows[0];
  const raw = row.config_json && typeof row.config_json === 'object' ? row.config_json : {};
  return {
    ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG,
    ...raw,
    updatedBy: row.updated_by ? String(row.updated_by) : null,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : row.updated_at
        ? String(row.updated_at)
        : null,
  };
}

export async function saveSepidarAutoSyncConfig(params: {
  branchId: string;
  patch: Partial<SepidarAutoSyncConfig>;
  actor: PgUserPublic;
}): Promise<SepidarAutoSyncConfig> {
  const pool = await getPgPoolAsync(params.branchId);
  if (!pool) throw new Error('پایگاه داده PostgreSQL در دسترس نیست.');
  await ensureAutoSyncSettingsTable(pool, params.branchId);

  const current = await getSepidarAutoSyncConfig(params.branchId);
  let nextStartDate = current.autoSyncStartDate;
  if (params.patch.autoSyncStartDate !== undefined) {
    nextStartDate = params.patch.autoSyncStartDate
      ? normalizeSyncStartDate(params.patch.autoSyncStartDate)
      : null;
  }

  const merged: SepidarAutoSyncConfig = {
    enabled: typeof params.patch.enabled === 'boolean' ? params.patch.enabled : current.enabled,
    syncProducts: typeof params.patch.syncProducts === 'boolean' ? params.patch.syncProducts : current.syncProducts,
    updateExistingProductPrices:
      typeof params.patch.updateExistingProductPrices === 'boolean'
        ? params.patch.updateExistingProductPrices
        : current.updateExistingProductPrices,
    updateExistingProductTitles:
      typeof params.patch.updateExistingProductTitles === 'boolean'
        ? params.patch.updateExistingProductTitles
        : current.updateExistingProductTitles,
    syncCustomers:
      typeof params.patch.syncCustomers === 'boolean' ? params.patch.syncCustomers : current.syncCustomers,
    onlyActiveOrNonZeroBalanceCustomers:
      typeof params.patch.onlyActiveOrNonZeroBalanceCustomers === 'boolean'
        ? params.patch.onlyActiveOrNonZeroBalanceCustomers
        : current.onlyActiveOrNonZeroBalanceCustomers,
    syncTreasuryMasters:
      typeof params.patch.syncTreasuryMasters === 'boolean'
        ? params.patch.syncTreasuryMasters
        : current.syncTreasuryMasters,
    syncSaleInvoices:
      typeof params.patch.syncSaleInvoices === 'boolean' ? params.patch.syncSaleInvoices : current.syncSaleInvoices,
    syncReceipts: typeof params.patch.syncReceipts === 'boolean' ? params.patch.syncReceipts : current.syncReceipts,
    syncPayments: typeof params.patch.syncPayments === 'boolean' ? params.patch.syncPayments : current.syncPayments,
    syncPurchaseInvoices:
      typeof params.patch.syncPurchaseInvoices === 'boolean'
        ? params.patch.syncPurchaseInvoices
        : current.syncPurchaseInvoices,
    syncOffsettings:
      typeof params.patch.syncOffsettings === 'boolean' ? params.patch.syncOffsettings : current.syncOffsettings,
    autoSyncStartDate: nextStartDate,
    skipMonthsWithExistingNonSepidarSales:
      typeof params.patch.skipMonthsWithExistingNonSepidarSales === 'boolean'
        ? params.patch.skipMonthsWithExistingNonSepidarSales
        : current.skipMonthsWithExistingNonSepidarSales,
    updatedBy: params.actor.username,
    updatedAt: new Date().toISOString(),
  };

  await pool.query(
    `INSERT INTO sepidar_auto_sync_settings (branch_id, config_json, updated_by, updated_at)
     VALUES ($1, $2::jsonb, $3, NOW())
     ON CONFLICT (branch_id)
     DO UPDATE SET
       config_json = EXCLUDED.config_json,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [params.branchId, JSON.stringify(merged), params.actor.username]
  );

  return merged;
}

function buildSystemAutoSyncActor(username = 'sepidar-autosync'): PgUserPublic {
  return {
    id: 'system-sepidar-autosync',
    username,
    fullName: 'همگام‌سازی خودکار صندوق سپیدار',
    name: 'همگام‌سازی خودکار صندوق سپیدار',
    role: 'admin',
    permissions: ['*'],
    allowedBranches: ['*'],
    is2FA: false,
    isActive: true,
  };
}

/**
 * Main batched Sepidar Auto-Sync runner for a branch.
 * - Loads staging records + ERP operational collections in one batch.
 * - Executes Masters (Treasury -> Products -> Active Customers/Suppliers) then Documents
 *   (Sale Invoices -> Receipts -> Payments -> Purchase Invoices -> Offsettings).
 * - Saves touched collections in a single batched `syncCollectionsDeltaToPg` call
 *   (with version-conflict retry) + broadcasts live SSE update.
 * - STRICTLY NEVER writes `stockMovements` or `accountingVouchers`.
 */
export async function runSepidarAutoSyncForBranch(params: {
  branchId: string;
  actor?: PgUserPublic;
  mode: 'ingest_hook' | 'manual_full';
  ipAddress?: string;
  onProgress?: (label: string) => void;
}): Promise<SepidarAutoSyncRunResult> {
  const { branchId, mode } = params;
  const startedAt = new Date().toISOString();
  const actor = params.actor || buildSystemAutoSyncActor();

  if (activeAutoSyncLocks.has(branchId)) {
    throw new Error('عملیات همگام‌سازی خودکار سپیدار برای این شعبه هم‌اکنون در حال اجرا است.');
  }
  activeAutoSyncLocks.add(branchId);

  try {
    const pool = await getPgPoolAsync(branchId);
    if (!pool) throw new Error('پایگاه داده PostgreSQL در دسترس نیست.');
    await ensureAutoSyncSettingsTable(pool, branchId);

    const config = await getSepidarAutoSyncConfig(branchId);
    if (mode === 'ingest_hook' && !config.enabled) {
      return {
        branchId,
        activePeriodId: '',
        activePeriodName: '',
        mode,
        affectsInventory: false,
        affectsAccounting: false,
        startedAt,
        finishedAt: new Date().toISOString(),
        stats: {
          item: emptyEntityStats(),
          party: emptyEntityStats(),
          bank_account: emptyEntityStats(),
          pos: emptyEntityStats(),
          cash: emptyEntityStats(),
          sale_invoice: emptyEntityStats(),
          receipt: emptyEntityStats(),
          payment: emptyEntityStats(),
          purchase_invoice: emptyEntityStats(),
          offsetting: emptyEntityStats(),
        },
        skippedInactivePartiesCount: 0,
        skippedExcelOverlapMonths: [],
        touchedCollections: [],
        warnings: [],
        message: 'همگام‌سازی خودکار برای این شعبه غیرفعال است.',
      };
    }

    // 1) Load all staging records & status mappings for this branch
    params.onProgress?.('خواندن رکوردهای دریافت‌شده از سپیدار...');
    const [stagingRes, statusRes] = await Promise.all([
      pool.query(
        `SELECT id, entity_type, source_id, source_db_name, agent_id, doc_date, source_mod_date, jalali_date,
                jalali_year_month, doc_number, raw_state_code, is_return, is_active_in_source,
                total_amount_rial, net_amount_rial, payload_json, match_status, erp_entity_type, erp_record_id
         FROM sepidar_staging_records
         WHERE branch_id = $1
         ORDER BY received_at ASC`,
        [branchId]
      ),
      pool.query(
        `SELECT code_group, raw_code, mapped_meaning, is_confirmed
         FROM sepidar_status_mappings
         WHERE branch_id = $1`,
        [branchId]
      ),
    ]);

    const statusMap = new Map<string, SepidarMappedStatusMeaning>();
    for (const r of statusRes.rows) {
      if (r.is_confirmed && r.mapped_meaning) {
        statusMap.set(`${String(r.code_group)}:${String(r.raw_code).trim()}`, r.mapped_meaning as SepidarMappedStatusMeaning);
      }
    }

    const toIsoOrString = (val: unknown): string | null => {
      if (val === null || val === undefined) return null;
      if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
      const s = String(val).trim();
      return s || null;
    };

    const allStaging: StagingRowLite[] = stagingRes.rows.map((r: any) => ({
      id: String(r.id),
      entityType: r.entity_type as SepidarEntityType,
      sourceId: String(r.source_id),
      sourceDbName: r.source_db_name ? String(r.source_db_name) : 'Sepidar01',
      agentId: r.agent_id ? String(r.agent_id) : 'autosync',
      docDate: toIsoOrString(r.doc_date),
      sourceModDate: toIsoOrString(r.source_mod_date),
      jalaliDate: r.jalali_date ? String(r.jalali_date) : null,
      jalaliYearMonth: r.jalali_year_month ? String(r.jalali_year_month) : null,
      docNumber: r.doc_number ? String(r.doc_number) : null,
      rawStateCode: r.raw_state_code !== null && r.raw_state_code !== undefined ? String(r.raw_state_code) : null,
      isReturn: Boolean(r.is_return),
      isActiveInSource:
        r.is_active_in_source === null || r.is_active_in_source === undefined
          ? null
          : Boolean(r.is_active_in_source),
      totalAmountRial: Number(r.total_amount_rial || 0),
      netAmountRial: Number(r.net_amount_rial || 0),
      payload: r.payload_json && typeof r.payload_json === 'object' ? r.payload_json : {},
      matchStatus: String(r.match_status || 'new'),
      erpEntityType: r.erp_entity_type ? String(r.erp_entity_type) : null,
      erpRecordId: r.erp_record_id ? String(r.erp_record_id) : null,
    }));

    const byType = new Map<SepidarEntityType, StagingRowLite[]>();
    for (const rec of allStaging) {
      const list = byType.get(rec.entityType) || [];
      list.push(rec);
      byType.set(rec.entityType, list);
    }

    const collectionKeysToLoad = [
      'periods',
      'productCategories',
      'products',
      'customers',
      'suppliers',
      'bankAccounts',
      'cashDrawers',
      'posTerminals',
      'salesTransactions',
      'productSales',
      'treasuryReceipts',
      'treasuryPayments',
      'purchaseInvoices',
      'counterpartySettlements',
    ];

    const stats: SepidarAutoSyncRunResult['stats'] = {
      item: emptyEntityStats(),
      party: emptyEntityStats(),
      bank_account: emptyEntityStats(),
      pos: emptyEntityStats(),
      cash: emptyEntityStats(),
      sale_invoice: emptyEntityStats(),
      receipt: emptyEntityStats(),
      payment: emptyEntityStats(),
      purchase_invoice: emptyEntityStats(),
      offsetting: emptyEntityStats(),
    };

    const warnings: string[] = [];
    const skippedExcelOverlapMonthsSet = new Set<string>();
    let skippedInactivePartiesCount = 0;
    let activePeriodId = 'p-1';
    let activePeriodName = '';
    let touchedCollections: string[] = [];

    const stagingUpdates: Array<{
      id: string;
      matchStatus: string;
      erpEntityType: string | null;
      erpRecordId: string | null;
      suggestedErpLabel: string | null;
      transferResult: string;
    }> = [];

    const importedDocUpserts: Array<{
      rec: StagingRowLite;
      mappedStatus: string;
      resolvedRefs: Record<string, any>;
    }> = [];

    const transferBatchId = `auto-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;

    // Retry loop for optimistic concurrency on `syncCollectionsDeltaToPg`
    let savedOk = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      // Reset per-attempt counters
      Object.values(stats).forEach((s) => {
        s.created = 0;
        s.linked = 0;
        s.updated = 0;
        s.skipped = 0;
        s.needsReview = 0;
        s.cancelled = 0;
      });
      stagingUpdates.length = 0;
      importedDocUpserts.length = 0;
      skippedExcelOverlapMonthsSet.clear();
      skippedInactivePartiesCount = 0;

      const { collections, versions } = await loadCollectionsFromPg(actor, collectionKeysToLoad, branchId);
      const periods = Array.isArray(collections.periods) ? (collections.periods as any[]) : [];
      const activePeriod = periods.find((p) => p?.isActive) || periods[0];
      activePeriodId = String(activePeriod?.id || 'p-1');
      activePeriodName = String(activePeriod?.name || activePeriodId);
      const periodStartJalali: string | undefined = activePeriod?.startDate || undefined;
      const periodEndJalali: string | undefined = activePeriod?.endDate || undefined;

      const productCategories: ProductCategory[] = Array.isArray(collections.productCategories)
        ? [...(collections.productCategories as ProductCategory[])]
        : [];
      const products: Product[] = Array.isArray(collections.products)
        ? [...(collections.products as Product[])]
        : [];
      const customers: Customer[] = Array.isArray(collections.customers)
        ? [...(collections.customers as Customer[])]
        : [];
      const suppliers: Supplier[] = Array.isArray(collections.suppliers)
        ? [...(collections.suppliers as Supplier[])]
        : [];
      const bankAccounts: BankAccount[] = Array.isArray(collections.bankAccounts)
        ? [...(collections.bankAccounts as BankAccount[])]
        : [];
      const cashDrawers: CashDrawer[] = Array.isArray(collections.cashDrawers)
        ? [...(collections.cashDrawers as CashDrawer[])]
        : [];
      const posTerminals: PosTerminal[] = Array.isArray(collections.posTerminals)
        ? [...(collections.posTerminals as PosTerminal[])]
        : [];
      const salesTransactions: SalesTransaction[] = Array.isArray(collections.salesTransactions)
        ? [...(collections.salesTransactions as SalesTransaction[])]
        : [];
      let productSales: ProductSale[] = Array.isArray(collections.productSales)
        ? [...(collections.productSales as ProductSale[])]
        : [];
      const treasuryReceipts: TreasuryReceipt[] = Array.isArray(collections.treasuryReceipts)
        ? [...(collections.treasuryReceipts as TreasuryReceipt[])]
        : [];
      const treasuryPayments: TreasuryPayment[] = Array.isArray(collections.treasuryPayments)
        ? [...(collections.treasuryPayments as TreasuryPayment[])]
        : [];
      const purchaseInvoices: PurchaseInvoice[] = Array.isArray(collections.purchaseInvoices)
        ? [...(collections.purchaseInvoices as PurchaseInvoice[])]
        : [];
      const counterpartySettlements: CounterpartySettlement[] = Array.isArray(collections.counterpartySettlements)
        ? [...(collections.counterpartySettlements as CounterpartySettlement[])]
        : [];

      const dirty = new Set<string>();

      // Lookup maps built as masters sync
      const bankAccountIdBySepidarId = new Map<string, string>();
      const cashDrawerIdBySepidarId = new Map<string, string>();
      const posTerminalBySepidarId = new Map<string, { id: string; bankAccountId?: string }>();
      const productBySepidarId = new Map<string, Product>();
      const customerBySepidarId = new Map<string, Customer>();
      const supplierBySepidarId = new Map<string, Supplier>();

      // Seed existing linked maps
      for (const b of bankAccounts) {
        if (b.periodId === activePeriodId && b.sepidarSourceId) bankAccountIdBySepidarId.set(b.sepidarSourceId, b.id);
      }
      for (const d of cashDrawers) {
        if (d.periodId === activePeriodId && d.sepidarSourceId) cashDrawerIdBySepidarId.set(d.sepidarSourceId, d.id);
      }
      for (const t of posTerminals) {
        if (t.periodId === activePeriodId && t.sepidarSourceId) {
          posTerminalBySepidarId.set(t.sepidarSourceId, { id: t.id, bankAccountId: t.bankAccountId });
        }
      }
      for (const pr of products) {
        if (pr.periodId === activePeriodId && pr.sepidarSourceId) productBySepidarId.set(pr.sepidarSourceId, pr);
      }
      for (const cu of customers) {
        if (cu.periodId === activePeriodId && cu.sepidarSourceId) customerBySepidarId.set(cu.sepidarSourceId, cu);
      }
      for (const su of suppliers) {
        if (su.periodId === activePeriodId && su.sepidarSourceId) supplierBySepidarId.set(su.sepidarSourceId, su);
      }

      // ================================================================
      // STEP A1: TREASURY MASTERS (bank_account -> cash -> pos)
      // ================================================================
      if (config.syncTreasuryMasters) {
        for (const rec of byType.get('bank_account') || []) {
          const p = rec.payload || {};
          const periodBanks = bankAccounts.filter((b) => String(b.periodId || '') === activePeriodId);
          let match =
            (rec.erpRecordId ? periodBanks.find((b) => b.id === rec.erpRecordId) : undefined) ||
            periodBanks.find((b) => b.sepidarSourceId === rec.sourceId) ||
            (p.AccountNumberMasked
              ? periodBanks.find((b) => normalizeCodeSafe(b.accountNo) === normalizeCodeSafe(p.AccountNumberMasked))
              : undefined);

          if (match) {
            const idx = bankAccounts.findIndex((b) => b.id === match!.id);
            const cur = bankAccounts[idx];
            const next: BankAccount = {
              ...cur,
              branchName: p.BankBranchTitle ? String(p.BankBranchTitle).trim() : cur.branchName,
              branchCode: p.BankBranchCode ? String(p.BankBranchCode).trim() : cur.branchCode,
              accountHolder: p.Owner ? String(p.Owner).trim() : cur.accountHolder,
              isActive: p.Active !== undefined ? Boolean(p.Active) : cur.isActive,
              ...SEPIDAR_TAG_BASE,
              sepidarSourceId: rec.sourceId,
              sepidarSourceCode: p.AccountNumberMasked ? String(p.AccountNumberMasked) : rec.sourceId,
            };
            if (JSON.stringify(cur) !== JSON.stringify(next)) {
              bankAccounts[idx] = next;
              dirty.add('bankAccounts');
              stats.bank_account.updated++;
            } else {
              stats.bank_account.linked++;
            }
            bankAccountIdBySepidarId.set(rec.sourceId, next.id);
            stagingUpdates.push({
              id: rec.id,
              matchStatus: 'transferred',
              erpEntityType: 'bankAccount',
              erpRecordId: next.id,
              suggestedErpLabel: `${next.bankName} - ${next.accountNo}`,
              transferResult: `همگام‌سازی خودکار حساب بانکی با برچسب سپیدار`,
            });
          } else {
            const newId = `sep-bank-${rec.sourceId}`;
            const created: BankAccount = {
              id: newId,
              periodId: activePeriodId,
              bankName: String(p.BankBranchTitle || p.Owner || 'بانک سپیدار').trim(),
              branchName: String(p.BankBranchTitle || 'مرکزی').trim(),
              branchCode: p.BankBranchCode ? String(p.BankBranchCode).trim() : undefined,
              accountNo: String(p.AccountNumberMasked || `SEP-BNK-${rec.sourceId}`).trim(),
              shaba: '',
              accountType: 'جاری',
              accountHolder: String(p.Owner || 'حساب متصل به سپیدار').trim(),
              initialBalance: 0,
              isActive: p.Active !== false,
              notes: `منتقل‌شده خودکار از سپیدار (شناسه ${rec.sourceId})`,
              createdAt: new Date().toISOString(),
              ...SEPIDAR_TAG_BASE,
              sepidarSourceId: rec.sourceId,
              sepidarSourceCode: p.AccountNumberMasked ? String(p.AccountNumberMasked) : rec.sourceId,
            };
            bankAccounts.push(created);
            dirty.add('bankAccounts');
            stats.bank_account.created++;
            bankAccountIdBySepidarId.set(rec.sourceId, newId);
            stagingUpdates.push({
              id: rec.id,
              matchStatus: 'transferred',
              erpEntityType: 'bankAccount',
              erpRecordId: newId,
              suggestedErpLabel: `${created.bankName} - ${created.accountNo}`,
              transferResult: `ایجاد خودکار حساب بانکی از سپیدار`,
            });
          }
        }

        for (const rec of byType.get('cash') || []) {
          const p = rec.payload || {};
          const title = String(p.Title || `صندوق سپیدار ${rec.sourceId}`).trim();
          const periodDrawers = cashDrawers.filter((d) => String(d.periodId || '') === activePeriodId);
          let match =
            (rec.erpRecordId ? periodDrawers.find((d) => d.id === rec.erpRecordId) : undefined) ||
            periodDrawers.find((d) => d.sepidarSourceId === rec.sourceId);
          if (!match) {
            const nameMatches = periodDrawers.filter((d) => normalizeTitleSafe(d.name) === normalizeTitleSafe(title));
            if (nameMatches.length === 1) match = nameMatches[0];
          }

          if (match) {
            const idx = cashDrawers.findIndex((d) => d.id === match!.id);
            const cur = cashDrawers[idx];
            const next: CashDrawer = {
              ...cur,
              name: title || cur.name,
              isActive: p.IsActive !== undefined ? Boolean(p.IsActive) : cur.isActive,
              ...SEPIDAR_TAG_BASE,
              sepidarSourceId: rec.sourceId,
              sepidarSourceCode: rec.sourceId,
            };
            if (JSON.stringify(cur) !== JSON.stringify(next)) {
              cashDrawers[idx] = next;
              dirty.add('cashDrawers');
              stats.cash.updated++;
            } else {
              stats.cash.linked++;
            }
            cashDrawerIdBySepidarId.set(rec.sourceId, next.id);
            stagingUpdates.push({
              id: rec.id,
              matchStatus: 'transferred',
              erpEntityType: 'cashDrawer',
              erpRecordId: next.id,
              suggestedErpLabel: next.name,
              transferResult: `همگام‌سازی خودکار صندوق نقدی با برچسب سپیدار`,
            });
          } else {
            const newId = `sep-cash-${rec.sourceId}`;
            const created: CashDrawer = {
              id: newId,
              periodId: activePeriodId,
              code: `SEP-CSH-${rec.sourceId}`,
              name: title,
              location: 'صندوق فروشگاه (سپیدار)',
              initialBalance: 0,
              isActive: p.IsActive !== false,
              notes: `منتقل‌شده خودکار از سپیدار (شناسه ${rec.sourceId})`,
              createdAt: new Date().toISOString(),
              ...SEPIDAR_TAG_BASE,
              sepidarSourceId: rec.sourceId,
              sepidarSourceCode: rec.sourceId,
            };
            cashDrawers.push(created);
            dirty.add('cashDrawers');
            stats.cash.created++;
            cashDrawerIdBySepidarId.set(rec.sourceId, newId);
            stagingUpdates.push({
              id: rec.id,
              matchStatus: 'transferred',
              erpEntityType: 'cashDrawer',
              erpRecordId: newId,
              suggestedErpLabel: created.name,
              transferResult: `ایجاد خودکار صندوق نقدی از سپیدار`,
            });
          }
        }

        for (const rec of byType.get('pos') || []) {
          const p = rec.payload || {};
          const termNo = String(p.TerminalNumber || `SEP-POS-${rec.sourceId}`).trim();
          const linkedBankId =
            (p.BankAccountRef !== undefined && p.BankAccountRef !== null
              ? bankAccountIdBySepidarId.get(String(p.BankAccountRef).trim())
              : undefined) || bankAccounts.find((b) => b.periodId === activePeriodId)?.id || '';
          const periodPos = posTerminals.filter((t) => String(t.periodId || '') === activePeriodId);
          let match =
            (rec.erpRecordId ? periodPos.find((t) => t.id === rec.erpRecordId) : undefined) ||
            periodPos.find((t) => t.sepidarSourceId === rec.sourceId);
          if (!match && p.TerminalNumber) {
            const termMatches = periodPos.filter((t) => codesMatchIgnoringLeadingZeros(t.terminalId, termNo));
            if (termMatches.length === 1) match = termMatches[0];
          }

          if (match) {
            const idx = posTerminals.findIndex((t) => t.id === match!.id);
            const cur = posTerminals[idx];
            const next: PosTerminal = {
              ...cur,
              terminalId: termNo || cur.terminalId,
              merchantId: p.AcceptorNumber ? String(p.AcceptorNumber).trim() : cur.merchantId,
              serialNo: p.SerialNumber ? String(p.SerialNumber).trim() : cur.serialNo,
              bankAccountId: linkedBankId || cur.bankAccountId,
              isActive: p.Active !== undefined ? Boolean(p.Active) : cur.isActive,
              ...SEPIDAR_TAG_BASE,
              sepidarSourceId: rec.sourceId,
              sepidarSourceCode: termNo,
            };
            if (JSON.stringify(cur) !== JSON.stringify(next)) {
              posTerminals[idx] = next;
              dirty.add('posTerminals');
              stats.pos.updated++;
            } else {
              stats.pos.linked++;
            }
            posTerminalBySepidarId.set(rec.sourceId, { id: next.id, bankAccountId: next.bankAccountId });
            stagingUpdates.push({
              id: rec.id,
              matchStatus: 'transferred',
              erpEntityType: 'posTerminal',
              erpRecordId: next.id,
              suggestedErpLabel: `${next.pspName || 'POS'} - ${next.terminalId}`,
              transferResult: `همگام‌سازی خودکار کارت‌خوان با برچسب سپیدار`,
            });
          } else {
            const newId = `sep-pos-${rec.sourceId}`;
            const created: PosTerminal = {
              id: newId,
              periodId: activePeriodId,
              terminalId: termNo,
              merchantId: String(p.AcceptorNumber || '').trim(),
              model: 'کارت‌خوان متصل به سپیدار',
              pspName: 'پوز سپیدار',
              bankAccountId: linkedBankId,
              serialNo: p.SerialNumber ? String(p.SerialNumber).trim() : undefined,
              connectionType: 'LAN',
              isActive: p.Active !== false,
              notes: `منتقل‌شده خودکار از سپیدار (POSId: ${rec.sourceId})`,
              createdAt: new Date().toISOString(),
              ...SEPIDAR_TAG_BASE,
              sepidarSourceId: rec.sourceId,
              sepidarSourceCode: termNo,
            };
            posTerminals.push(created);
            dirty.add('posTerminals');
            stats.pos.created++;
            posTerminalBySepidarId.set(rec.sourceId, { id: newId, bankAccountId: linkedBankId });
            stagingUpdates.push({
              id: rec.id,
              matchStatus: 'transferred',
              erpEntityType: 'posTerminal',
              erpRecordId: newId,
              suggestedErpLabel: `${created.pspName} - ${created.terminalId}`,
              transferResult: `ایجاد خودکار دستگاه کارت‌خوان از سپیدار`,
            });
          }
        }
      }

      // ================================================================
      // STEP A2: PRODUCTS (`item` -> `products`, 100% Formula-Safe!)
      // ================================================================
      if (config.syncProducts) {
        for (const rec of byType.get('item') || []) {
          const res = syncSepidarItemFormulaSafe({
            rec,
            products,
            productCategories,
            activePeriodId,
            config,
          });
          if (res.mutatedProducts) dirty.add('products');
          if (res.mutatedCategories) dirty.add('productCategories');

          if (res.outcome === 'created') stats.item.created++;
          else if (res.outcome === 'linked') stats.item.linked++;
          else if (res.outcome === 'updated') stats.item.updated++;
          else if (res.outcome === 'needs_review') stats.item.needsReview++;
          else stats.item.skipped++;

          if (res.erpProductId) {
            const prod = products.find((x) => x.id === res.erpProductId);
            if (prod) productBySepidarId.set(rec.sourceId, prod);
          }

          stagingUpdates.push({
            id: rec.id,
            matchStatus: res.outcome === 'needs_review' ? 'needs_review' : 'transferred',
            erpEntityType: res.erpProductId ? 'product' : null,
            erpRecordId: res.erpProductId,
            suggestedErpLabel: res.erpLabel,
            transferResult: res.note,
          });
        }
      }

      // ================================================================
      // STEP A3: CUSTOMERS & SUPPLIERS (`party` -> `customers`/`suppliers`)
      // Only import parties with non-zero balance OR turnover in period when filter enabled!
      // ================================================================
      const allDocuments: StagingRowLite[] = [
        ...(byType.get('sale_invoice') || []),
        ...(byType.get('purchase_invoice') || []),
        ...(byType.get('receipt') || []),
        ...(byType.get('payment') || []),
        ...(byType.get('offsetting') || []),
      ];

      const activePartyIds = computeActiveSepidarPartyIds({
        parties: byType.get('party') || [],
        documents: allDocuments,
        statusMap,
        autoSyncStartDate: config.autoSyncStartDate,
        periodStartJalali,
        periodEndJalali,
      });

      if (config.syncCustomers) {
        for (const rec of byType.get('party') || []) {
          const isActiveParty = activePartyIds.has(rec.sourceId);
          const alreadyTransferred = rec.matchStatus === 'transferred' && Boolean(rec.erpRecordId);
          if (config.onlyActiveOrNonZeroBalanceCustomers && !isActiveParty && !alreadyTransferred) {
            skippedInactivePartiesCount++;
            stats.party.skipped++;
            stagingUpdates.push({
              id: rec.id,
              matchStatus: rec.matchStatus === 'new' ? 'new' : rec.matchStatus,
              erpEntityType: rec.erpEntityType,
              erpRecordId: rec.erpRecordId,
              suggestedErpLabel: null,
              transferResult: 'بدون مانده و بدون گردش در دوره فعال — در صورت ثبت اولین سند به‌صورت خودکار منتقل می‌شود.',
            });
            continue;
          }

          const p = rec.payload || {};
          const fullName =
            [p.Title, p.Name || p.FirstName, p.LastName]
              .map((x) => String(x || '').trim())
              .filter(Boolean)
              .join(' ') || `طرف‌حساب سپیدار ${rec.sourceId}`;
          const sepCode = String(p.Code || '').trim();
          const phones = Array.isArray(p.Phones) ? p.Phones : [];
          const mainPhoneRaw = phones.find((ph: any) => ph?.IsMain)?.Phone || phones[0]?.Phone || '';
          const normPhone = normalizeIranPhoneSafe(mainPhoneRaw);
          const isVendorOnly = Boolean(p.IsVendor) && !Boolean(p.IsCustomer);

          if (isVendorOnly) {
            const periodSuppliers = suppliers.filter((s) => String(s.periodId || '') === activePeriodId);
            let match =
              (rec.erpRecordId ? periodSuppliers.find((s) => s.id === rec.erpRecordId) : undefined) ||
              periodSuppliers.find((s) => s.sepidarSourceId === rec.sourceId) ||
              (sepCode ? periodSuppliers.find((s) => codesMatchIgnoringLeadingZeros(s.code || s.accountingCode, sepCode)) : undefined);
            if (match) {
              const idx = suppliers.findIndex((s) => s.id === match!.id);
              const cur = suppliers[idx];
              const next: Supplier = {
                ...cur,
                name: fullName || cur.name,
                phone: normPhone || cur.phone,
                address: p.Address ? String(p.Address).trim() : cur.address,
                isActive: p.IsActive !== undefined ? Boolean(p.IsActive) : cur.isActive,
                ...SEPIDAR_TAG_BASE,
                sepidarSourceId: rec.sourceId,
                sepidarSourceCode: sepCode || rec.sourceId,
              };
              if (JSON.stringify(cur) !== JSON.stringify(next)) {
                suppliers[idx] = next;
                dirty.add('suppliers');
                stats.party.updated++;
              } else {
                stats.party.linked++;
              }
              supplierBySepidarId.set(rec.sourceId, next);
              stagingUpdates.push({
                id: rec.id,
                matchStatus: 'transferred',
                erpEntityType: 'supplier',
                erpRecordId: next.id,
                suggestedErpLabel: `${next.name} (تأمین‌کننده)`,
                transferResult: `همگام‌سازی خودکار تأمین‌کننده با برچسب سپیدار`,
              });
            } else {
              const newId = `sep-sup-${rec.sourceId}`;
              const created: Supplier = {
                id: newId,
                periodId: activePeriodId,
                code: sepCode || `SEP-SUP-${rec.sourceId}`,
                accountingCode: sepCode || undefined,
                name: fullName,
                phone: normPhone,
                address: String(p.Address || '').trim(),
                bankAccounts: [],
                isActive: p.IsActive !== false,
                suppliedItemIds: [],
                ...SEPIDAR_TAG_BASE,
                sepidarSourceId: rec.sourceId,
                sepidarSourceCode: sepCode || rec.sourceId,
              };
              suppliers.push(created);
              dirty.add('suppliers');
              stats.party.created++;
              supplierBySepidarId.set(rec.sourceId, created);
              stagingUpdates.push({
                id: rec.id,
                matchStatus: 'transferred',
                erpEntityType: 'supplier',
                erpRecordId: newId,
                suggestedErpLabel: `${created.name} (تأمین‌کننده)`,
                transferResult: `ایجاد خودکار تأمین‌کننده فعال از سپیدار`,
              });
            }
          } else {
            const periodCustomers = customers.filter((c) => String(c.periodId || '') === activePeriodId);
            let match =
              (rec.erpRecordId ? periodCustomers.find((c) => c.id === rec.erpRecordId) : undefined) ||
              periodCustomers.find((c) => c.sepidarSourceId === rec.sourceId);
            if (!match && sepCode) {
              const codeMatches = periodCustomers.filter(
                (c) =>
                  codesMatchIgnoringLeadingZeros(c.code, sepCode) ||
                  codesMatchIgnoringLeadingZeros(c.accountingCode, sepCode)
              );
              if (codeMatches.length === 1) match = codeMatches[0];
            }
            if (!match && normPhone && normPhone.length >= 10) {
              const phoneMatches = periodCustomers.filter((c) => normalizeIranPhoneSafe(c.phone) === normPhone);
              if (phoneMatches.length === 1) match = phoneMatches[0];
            }

            if (match) {
              const idx = customers.findIndex((c) => c.id === match!.id);
              const cur = customers[idx];
              const next: Customer = {
                ...cur,
                name: fullName || cur.name,
                phone: normPhone || cur.phone,
                economicCode: p.EconomicCode ? String(p.EconomicCode).trim() : cur.economicCode,
                nationalId: p.NationalCode || p.IdentificationCode ? String(p.NationalCode || p.IdentificationCode).trim() : cur.nationalId,
                email: p.Email ? String(p.Email).trim() : cur.email,
                address: p.Address ? String(p.Address).trim() : cur.address,
                isActive: p.IsActive !== undefined ? Boolean(p.IsActive) : cur.isActive,
                updatedAt: new Date().toISOString(),
                ...SEPIDAR_TAG_BASE,
                sepidarSourceId: rec.sourceId,
                sepidarSourceCode: sepCode || rec.sourceId,
              };
              if (JSON.stringify(cur) !== JSON.stringify(next)) {
                customers[idx] = next;
                dirty.add('customers');
                stats.party.updated++;
              } else {
                stats.party.linked++;
              }
              customerBySepidarId.set(rec.sourceId, next);
              stagingUpdates.push({
                id: rec.id,
                matchStatus: 'transferred',
                erpEntityType: 'customer',
                erpRecordId: next.id,
                suggestedErpLabel: `${next.name} (${next.code})`,
                transferResult: `همگام‌سازی خودکار مشتری با برچسب سپیدار`,
              });
            } else {
              const newId = `sep-cust-${rec.sourceId}`;
              const created: Customer = {
                id: newId,
                periodId: activePeriodId,
                code: sepCode || `SEP-C-${rec.sourceId}`,
                accountingCode: sepCode || undefined,
                name: fullName,
                type: 'حقیقی',
                customerSource: 'in_store',
                phone: normPhone,
                nationalId: p.NationalCode || p.IdentificationCode ? String(p.NationalCode || p.IdentificationCode).trim() : undefined,
                economicCode: p.EconomicCode ? String(p.EconomicCode).trim() : undefined,
                email: p.Email ? String(p.Email).trim() : undefined,
                address: String(p.Address || '').trim(),
                creditLimit: toRialInteger(p.CustomerCredit || 0) || undefined,
                isActive: p.IsActive !== false,
                status: p.IsActive === false ? 'inactive' : 'active',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                ...SEPIDAR_TAG_BASE,
                sepidarSourceId: rec.sourceId,
                sepidarSourceCode: sepCode || rec.sourceId,
              };
              customers.push(created);
              dirty.add('customers');
              stats.party.created++;
              customerBySepidarId.set(rec.sourceId, created);
              stagingUpdates.push({
                id: rec.id,
                matchStatus: 'transferred',
                erpEntityType: 'customer',
                erpRecordId: newId,
                suggestedErpLabel: `${created.name} (${created.code})`,
                transferResult: `ایجاد خودکار مشتری دارای گردش/مانده از سپیدار`,
              });
            }
          }
        }
      }

      // Helper to resolve party display name & ID for documents
      const salePartyMap = new Map<string, string>();
      for (const s of byType.get('sale_invoice') || []) {
        if (s.payload?.PartyRef) salePartyMap.set(s.sourceId, String(s.payload.PartyRef).trim());
      }
      const purchasePartyMap = new Map<string, string>();
      for (const pu of byType.get('purchase_invoice') || []) {
        if (pu.payload?.PartyRef) purchasePartyMap.set(pu.sourceId, String(pu.payload.PartyRef).trim());
      }

      const resolvePartyFromRef = (
        partyRefRaw: unknown,
        fallbackName: string,
        preferSupplier = false
      ): { type: 'customer' | 'supplier' | 'other'; id?: string; name: string; code?: string; phone?: string } => {
        const ref = String(partyRefRaw ?? '').trim();
        if (ref) {
          if (preferSupplier) {
            const sup = supplierBySepidarId.get(ref);
            if (sup) return { type: 'supplier', id: sup.id, name: sup.name, code: sup.code, phone: sup.phone };
            const cust = customerBySepidarId.get(ref);
            if (cust) return { type: 'customer', id: cust.id, name: cust.name, code: cust.code, phone: cust.phone };
          } else {
            const cust = customerBySepidarId.get(ref);
            if (cust) return { type: 'customer', id: cust.id, name: cust.name, code: cust.code, phone: cust.phone };
            const sup = supplierBySepidarId.get(ref);
            if (sup) return { type: 'supplier', id: sup.id, name: sup.name, code: sup.code, phone: sup.phone };
          }
        }
        return { type: 'other', name: fallbackName };
      };

      // Pre-index Sepidar receipts by SaleInvoiceRef so every Sepidar sale_invoice in `pos_invoices`
      // is automatically linked to its corresponding TreasuryReceipt!
      const sepidarReceiptBySaleInvoiceRef = new Map<string, { id: string; receiptNo: string }>();
      for (const rRec of byType.get('receipt') || []) {
        const rp = rRec.payload || {};
        const rcptId = `sep-rcpt-${rRec.sourceId}`;
        const rcptNo = rRec.docNumber ? `SEP-R-${rRec.docNumber}` : `SEP-R-${rRec.sourceId}`;
        if (rp.SaleInvoiceRef) {
          sepidarReceiptBySaleInvoiceRef.set(String(rp.SaleInvoiceRef).trim(), { id: rcptId, receiptNo: rcptNo });
        }
        if (Array.isArray(rp.Settlements)) {
          for (const st of rp.Settlements) {
            if (st?.SaleInvoiceRef) {
              sepidarReceiptBySaleInvoiceRef.set(String(st.SaleInvoiceRef).trim(), { id: rcptId, receiptNo: rcptNo });
            }
          }
        }
      }

      const pendingPosInvoiceUpserts: UpsertExternalPosInvoiceInput[] = [];
      const pendingSaleStagingMeta: Array<{
        rec: StagingRowLite;
        meaning: SepidarMappedStatusMeaning;
        isCancelled: boolean;
        partyId: string | null;
        lineCount: number;
        linkedReceiptId: string | null;
        linkedReceiptNo: string | null;
      }> = [];

      // ================================================================
      // STEP B1: SALE INVOICES -> Prepare batch for Unified `pos_invoices` (Source: `sepidar`)
      // + Deterministic projection into `salesTransactions` & `productSales`
      // ZERO auto-posting of accounting vouchers or warehouse exits!
      // ================================================================
      if (config.syncSaleInvoices) {
        const catNameById = new Map(productCategories.map((c) => [c.id, c.name]));

        for (const rec of byType.get('sale_invoice') || []) {
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            stats.sale_invoice.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
          const p = rec.payload || {};
          const itemsArr = Array.isArray(p.Items) ? p.Items : [];
          const partyInfo = resolvePartyFromRef(
            p.PartyRef,
            String(p.PartyRealName || p.OtherPartyName || '').trim() || 'مشتری نقدی صندوق (سپیدار)',
            false
          );
          const customerPhone = extractSepidarPartyPhone(p, partyInfo.phone);
          const { time } = extractSepidarDocTimeAndHour({
            docDate: rec.docDate || p.Date,
            creationDate: p.CreationDate,
            explicitTime: p.Time ?? p.CreationTime ?? p.InvoiceTime,
            lastModDate: p.LastModificationDate || rec.sourceModDate,
          });
          const sepDocNo = rec.docNumber ? `SEP-${rec.docNumber}` : `SEP-${rec.sourceId}`;
          const linkedRcpt = sepidarReceiptBySaleInvoiceRef.get(rec.sourceId) || null;

          if (meaning === 'cancelled') {
            pendingPosInvoiceUpserts.push({
              sourceSystem: 'sepidar',
              sourceLabel: 'سپیدار',
              externalSourceId: rec.sourceId,
              externalSourceCode: rec.docNumber || rec.sourceId,
              invoiceNo: sepDocNo,
              status: 'voided',
              isReturnDoc: Boolean(rec.isReturn),
              saleDate: jalali || periodStartJalali || '1404/01/01',
              saleTime: time,
              customerId: partyInfo.id || null,
              customerCode: partyInfo.code || null,
              customerName: partyInfo.name,
              customerPhone,
              cashierName: 'صندوق سپیدار',
              lines: [],
              payments: [],
              grossTotal: 0,
              discountTotal: 0,
              taxableTotal: 0,
              exemptTotal: 0,
              vatTotal: 0,
              netTotal: 0,
              paidTotal: 0,
              creditBalanceRial: 0,
              notes: 'فاکتور ابطال‌شده در سپیدار',
              linkedTreasuryReceiptId: linkedRcpt?.id || null,
              linkedTreasuryReceiptNo: linkedRcpt?.receiptNo || null,
            });
            pendingSaleStagingMeta.push({
              rec,
              meaning,
              isCancelled: true,
              partyId: partyInfo.id || null,
              lineCount: 0,
              linkedReceiptId: linkedRcpt?.id || null,
              linkedReceiptNo: linkedRcpt?.receiptNo || null,
            });
            stats.sale_invoice.cancelled++;
            continue;
          }

          if (meaning !== 'confirmed' && meaning !== 'returned') {
            stats.sale_invoice.skipped++;
            continue;
          }

          if (itemsArr.length === 0) {
            stats.sale_invoice.skipped++;
            continue;
          }

          const isReturnDoc = Boolean(rec.isReturn || meaning === 'returned');
          const posLines: PosInvoiceLine[] = [];
          let grossTotal = 0;
          let discountTotal = 0;
          let vatTotal = 0;
          let netTotal = 0;

          itemsArr.forEach((it: any, idx: number) => {
            const itemRef = String(it?.ItemRef ?? '').trim();
            const prod = itemRef ? productBySepidarId.get(itemRef) : undefined;
            const rawQty = Math.abs(Number(it?.Quantity ?? it?.ScaleQuantity ?? 0));
            const qty = Math.round(rawQty * 10000) / 10000;
            const unitPrice = toRialInteger(it?.Fee || 0);
            const lineDiscount = toRialInteger(Math.abs(Number(it?.Discount || 0) + Number(it?.LoyaltyDiscount || 0)));
            const lineVat = toRialInteger(Math.abs(Number(it?.Tax || 0) + Number(it?.Duty || 0)));
            const lineNet = toRialInteger(Math.abs(Number(it?.NetPrice ?? it?.Price ?? 0)));
            const lineGross = toRialInteger(Math.abs(Number(it?.Price ?? (qty * unitPrice))));
            if (qty === 0 && lineNet === 0) return;

            grossTotal += lineGross;
            discountTotal += lineDiscount;
            vatTotal += lineVat;
            netTotal += lineNet;

            posLines.push({
              lineId: `sep-ln-${it?.SaleInvoiceItemID ?? idx + 1}`,
              productId: prod?.id || `sep-item-${itemRef || idx + 1}`,
              productCode: prod?.accountId || prod?.code || itemRef || 'SEP',
              productName: prod?.name || `کالای سپیدار ${itemRef}`,
              saleMode: 'unit',
              unit: prod?.unit || 'عدد',
              qty,
              baseStockQty: qty,
              unitPrice,
              packagingCost: 0,
              lineGross,
              lineDiscount,
              allocatedInvoiceDiscount: 0,
              totalLineDiscount: lineDiscount,
              vatStatus: lineVat > 0 ? 'taxable' : 'exempt',
              vatRatePercent: lineVat > 0 && lineNet > lineVat ? Math.round((lineVat / (lineNet - lineVat)) * 100) : 0,
              taxableBase: lineVat > 0 ? Math.max(0, lineNet - lineVat) : 0,
              exemptBase: lineVat > 0 ? 0 : lineNet,
              vatAmount: lineVat,
              lineNet,
              unitCogsRial: 0,
              lineCogsRial: 0,
            });
          });

          if (posLines.length > 0) {
            const taxableTotal = posLines.reduce((s, l) => s + l.taxableBase, 0);
            const exemptTotal = posLines.reduce((s, l) => s + l.exemptBase, 0);
            pendingPosInvoiceUpserts.push({
              sourceSystem: 'sepidar',
              sourceLabel: 'سپیدار',
              externalSourceId: rec.sourceId,
              externalSourceCode: rec.docNumber || rec.sourceId,
              invoiceNo: sepDocNo,
              status: 'finalized',
              isReturnDoc,
              saleDate: jalali || periodStartJalali || '1404/01/01',
              saleTime: time,
              customerId: partyInfo.id || null,
              customerCode: partyInfo.code || null,
              customerName: partyInfo.name,
              customerPhone,
              cashierName: 'صندوق سپیدار',
              lines: posLines,
              payments: [],
              grossTotal,
              discountTotal,
              taxableTotal,
              exemptTotal,
              vatTotal,
              netTotal,
              paidTotal: linkedRcpt ? netTotal : 0,
              creditBalanceRial: linkedRcpt ? 0 : netTotal,
              notes: String(p.Description || p.Descriptoin || '').trim() || `فاکتور همگام‌سازی‌شده از سپیدار (شماره ${rec.docNumber || rec.sourceId})`,
              linkedTreasuryReceiptId: linkedRcpt?.id || null,
              linkedTreasuryReceiptNo: linkedRcpt?.receiptNo || null,
            });
            pendingSaleStagingMeta.push({
              rec,
              meaning,
              isCancelled: false,
              partyId: partyInfo.id || null,
              lineCount: posLines.length,
              linkedReceiptId: linkedRcpt?.id || null,
              linkedReceiptNo: linkedRcpt?.receiptNo || null,
            });
          }
        }
        // Keep catNameById referenced cleanly if needed in logs
        void catNameById;
      }

      // ================================================================
      // STEP B2: RECEIPTS -> Composite `treasuryReceipts` (1-to-1)
      // ================================================================
      const fallbackCashDrawerId = cashDrawers.find((d) => d.periodId === activePeriodId)?.id;
      if (config.syncReceipts) {
        for (const rec of byType.get('receipt') || []) {
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            stats.receipt.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const existingIdx = treasuryReceipts.findIndex(
            (r) => r.periodId === activePeriodId && (r.sepidarSourceId === rec.sourceId || r.id === `sep-rcpt-${rec.sourceId}`)
          );

          if (meaning === 'cancelled') {
            if (existingIdx >= 0 && treasuryReceipts[existingIdx].status !== 'cancelled') {
              treasuryReceipts[existingIdx] = { ...treasuryReceipts[existingIdx], status: 'cancelled' };
              dirty.add('treasuryReceipts');
            }
            stats.receipt.cancelled++;
            stagingUpdates.push({
              id: rec.id,
              matchStatus: 'transferred',
              erpEntityType: 'treasuryReceipt',
              erpRecordId: `sep-rcpt-${rec.sourceId}`,
              suggestedErpLabel: `دریافت ابطالی ${rec.docNumber || rec.sourceId}`,
              transferResult: 'سند دریافت در سپیدار ابطال شد — وضعیت در خزانه ERP به لغو‌شده تغییر یافت.',
            });
            continue;
          }

          if (meaning !== 'confirmed') {
            stats.receipt.skipped++;
            continue;
          }

          const p = rec.payload || {};
          let partyRef = p.PartyRef ? String(p.PartyRef).trim() : '';
          if (!partyRef && p.SaleInvoiceRef) {
            partyRef = salePartyMap.get(String(p.SaleInvoiceRef).trim()) || '';
          }
          if (!partyRef && Array.isArray(p.Settlements)) {
            for (const st of p.Settlements) {
              if (st?.PartyRef) {
                partyRef = String(st.PartyRef).trim();
                break;
              }
              if (st?.SaleInvoiceRef && salePartyMap.has(String(st.SaleInvoiceRef).trim())) {
                partyRef = salePartyMap.get(String(st.SaleInvoiceRef).trim()) || '';
                break;
              }
            }
          }

          const partyInfo = resolvePartyFromRef(
            partyRef,
            String(p.PartyRealName || p.OtherPartyName || '').trim() || 'مشتری صندوق سپیدار',
            false
          );

          const built = buildCompositeTreasuryReceiptFromSepidar({
            rec,
            activePeriodId,
            counterpartyId: partyInfo.id,
            counterpartyName: partyInfo.name,
            counterpartyType: partyInfo.type,
            cashDrawerIdBySepidarId,
            posTerminalBySepidarId,
            bankAccountIdBySepidarId,
            fallbackCashDrawerId,
            status: 'confirmed',
            existing: existingIdx >= 0 ? treasuryReceipts[existingIdx] : undefined,
          });

          if (existingIdx >= 0) {
            if (JSON.stringify(treasuryReceipts[existingIdx]) !== JSON.stringify(built)) {
              treasuryReceipts[existingIdx] = built;
              dirty.add('treasuryReceipts');
              stats.receipt.updated++;
            } else {
              stats.receipt.skipped++;
            }
          } else {
            treasuryReceipts.push(built);
            dirty.add('treasuryReceipts');
            stats.receipt.created++;
          }

          importedDocUpserts.push({
            rec,
            mappedStatus: meaning,
            resolvedRefs: { erpReceiptId: built.id, paymentMethod: built.paymentMethod },
          });
          stagingUpdates.push({
            id: rec.id,
            matchStatus: 'transferred',
            erpEntityType: 'treasuryReceipt',
            erpRecordId: built.id,
            suggestedErpLabel: built.receiptNo,
            transferResult: `انتقال خودکار سند دریافت به خزانه‌داری ERP (${built.paymentMethod === 'composite' ? 'ترکیبی چندکاناله' : built.paymentMethod})`,
          });
        }
      }

      // ================================================================
      // STEP B3: PAYMENTS -> `treasuryPayments`
      // ================================================================
      if (config.syncPayments) {
        for (const rec of byType.get('payment') || []) {
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            stats.payment.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const existingIdx = treasuryPayments.findIndex(
            (x) => x.periodId === activePeriodId && (x.sepidarSourceId === rec.sourceId || x.id === `sep-pay-${rec.sourceId}`)
          );

          if (meaning === 'cancelled') {
            if (existingIdx >= 0 && treasuryPayments[existingIdx].status !== 'cancelled') {
              treasuryPayments[existingIdx] = { ...treasuryPayments[existingIdx], status: 'cancelled' };
              dirty.add('treasuryPayments');
            }
            stats.payment.cancelled++;
            continue;
          }
          if (meaning !== 'confirmed') {
            stats.payment.skipped++;
            continue;
          }

          const p = rec.payload || {};
          let partyRef = p.PartyRef ? String(p.PartyRef).trim() : '';
          if (!partyRef && p.PurchaseInvoiceRef) {
            partyRef = purchasePartyMap.get(String(p.PurchaseInvoiceRef).trim()) || '';
          }
          const partyInfo = resolvePartyFromRef(
            partyRef,
            String(p.PartyRealName || p.OtherPartyName || '').trim() || 'ذینفع پرداخت سپیدار',
            true
          );

          const cashAmt = toRialInteger(p.Cash ?? p.CashAmount ?? 0);
          const draftAmt = toRialInteger(p.DraftAmount ?? 0);
          const chequeAmt = toRialInteger(p.ChequeAmount ?? 0);
          const method: TreasuryPayment['paymentMethod'] =
            chequeAmt > 0 && chequeAmt >= cashAmt && chequeAmt >= draftAmt
              ? 'cheque'
              : draftAmt > 0 && draftAmt >= cashAmt
              ? 'bank_transfer'
              : 'cash';

          const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
          const { shortTime: time } = extractSepidarDocTimeAndHour({
            docDate: rec.docDate || p.Date,
            creationDate: p.CreationDate,
            explicitTime: p.Time ?? p.CreationTime,
            lastModDate: p.LastModificationDate || rec.sourceModDate,
          });
          const existing = existingIdx >= 0 ? treasuryPayments[existingIdx] : undefined;

          const built: TreasuryPayment = {
            ...(existing || {}),
            id: existing?.id || `sep-pay-${rec.sourceId}`,
            periodId: activePeriodId,
            paymentNo: rec.docNumber ? `SEP-PAY-${rec.docNumber}` : `SEP-PAY-${rec.sourceId}`,
            date: jalali,
            time,
            beneficiaryType: partyInfo.type === 'supplier' ? 'supplier' : partyInfo.type === 'customer' ? 'customer' : 'other',
            beneficiaryId: partyInfo.id,
            beneficiaryName: partyInfo.name,
            paymentMethod: method,
            amount: Math.max(0, toRialInteger(rec.netAmountRial || rec.totalAmountRial || 0)),
            cashDrawerId:
              method === 'cash'
                ? (p.CashRef ? cashDrawerIdBySepidarId.get(String(p.CashRef).trim()) : undefined) || fallbackCashDrawerId
                : undefined,
            bankAccountId:
              method === 'bank_transfer'
                ? p.BankAccountRef
                  ? bankAccountIdBySepidarId.get(String(p.BankAccountRef).trim())
                  : undefined
                : undefined,
            category: 'پرداخت صندوق سپیدار',
            description: String(p.Description || '').trim() || `پرداخت خودکار از سپیدار (شماره ${rec.docNumber || rec.sourceId})`,
            registeredBy: 'همگام‌سازی خودکار سپیدار',
            status: 'confirmed',
            createdAt: existing?.createdAt || new Date().toISOString(),
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: rec.docNumber || rec.sourceId,
          };

          if (existingIdx >= 0) {
            if (JSON.stringify(treasuryPayments[existingIdx]) !== JSON.stringify(built)) {
              treasuryPayments[existingIdx] = built;
              dirty.add('treasuryPayments');
              stats.payment.updated++;
            } else {
              stats.payment.skipped++;
            }
          } else {
            treasuryPayments.push(built);
            dirty.add('treasuryPayments');
            stats.payment.created++;
          }

          importedDocUpserts.push({
            rec,
            mappedStatus: meaning,
            resolvedRefs: { erpPaymentId: built.id },
          });
          stagingUpdates.push({
            id: rec.id,
            matchStatus: 'transferred',
            erpEntityType: 'treasuryPayment',
            erpRecordId: built.id,
            suggestedErpLabel: built.paymentNo,
            transferResult: 'انتقال خودکار سند پرداخت به خزانه‌داری ERP با برچسب سپیدار',
          });
        }
      }

      // ================================================================
      // STEP B4: PURCHASE INVOICES -> `purchaseInvoices` (NO stock movement!)
      // ================================================================
      if (config.syncPurchaseInvoices) {
        for (const rec of byType.get('purchase_invoice') || []) {
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            stats.purchase_invoice.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const existingIdx = purchaseInvoices.findIndex(
            (x) => x.periodId === activePeriodId && (x.sepidarSourceId === rec.sourceId || x.id === `sep-pinv-${rec.sourceId}`)
          );

          if (meaning === 'cancelled') {
            if (existingIdx >= 0) {
              purchaseInvoices.splice(existingIdx, 1);
              dirty.add('purchaseInvoices');
            }
            stats.purchase_invoice.cancelled++;
            continue;
          }
          if (meaning !== 'confirmed') {
            stats.purchase_invoice.skipped++;
            continue;
          }

          const p = rec.payload || {};
          const itemsArr = Array.isArray(p.Items) ? p.Items : [];
          const partyInfo = resolvePartyFromRef(
            p.PartyRef,
            String(p.PartyRealName || '').trim() || 'تأمین‌کننده سپیدار',
            true
          );
          const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
          const existing = existingIdx >= 0 ? purchaseInvoices[existingIdx] : undefined;

          const built: PurchaseInvoice = {
            ...(existing || {}),
            id: existing?.id || `sep-pinv-${rec.sourceId}`,
            periodId: activePeriodId,
            supplierId: partyInfo.id || `sep-sup-${String(p.PartyRef || 'unknown')}`,
            supplierName: partyInfo.name,
            date: jalali,
            invoiceNumber: rec.docNumber ? `SEP-PUR-${rec.docNumber}` : `SEP-PUR-${rec.sourceId}`,
            totalAmount: Math.max(0, toRialInteger(rec.netAmountRial || rec.totalAmountRial || 0)),
            items: itemsArr.map((it: any) => {
              const itemRef = String(it?.ItemRef ?? '').trim();
              const prod = itemRef ? productBySepidarId.get(itemRef) : undefined;
              return {
                itemId: prod?.id || `sep-prod-${itemRef}`,
                qty: Math.abs(Number(it?.Quantity || 0)),
                price: toRialInteger(it?.Fee ?? it?.MainUnitFee ?? 0),
                packageCount: 1,
              };
            }),
            notes: String(p.Description || '').trim() || `فاکتور خرید خودکار از سپیدار (بدون حرکت انبار و بدون سند حسابداری)`,
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: rec.docNumber || rec.sourceId,
          };

          if (existingIdx >= 0) {
            if (JSON.stringify(purchaseInvoices[existingIdx]) !== JSON.stringify(built)) {
              purchaseInvoices[existingIdx] = built;
              dirty.add('purchaseInvoices');
              stats.purchase_invoice.updated++;
            } else {
              stats.purchase_invoice.skipped++;
            }
          } else {
            purchaseInvoices.push(built);
            dirty.add('purchaseInvoices');
            stats.purchase_invoice.created++;
          }

          importedDocUpserts.push({
            rec,
            mappedStatus: meaning,
            resolvedRefs: { erpPurchaseInvoiceId: built.id },
          });
          stagingUpdates.push({
            id: rec.id,
            matchStatus: 'transferred',
            erpEntityType: 'purchaseInvoice',
            erpRecordId: built.id,
            suggestedErpLabel: built.invoiceNumber,
            transferResult: 'انتقال خودکار فاکتور خرید به ERP با برچسب سپیدار (بدون انبار و بدون سند)',
          });
        }
      }

      // ================================================================
      // STEP B5: OFFSETTINGS -> `counterpartySettlements`
      // ================================================================
      if (config.syncOffsettings) {
        for (const rec of byType.get('offsetting') || []) {
          if (
            !isDocWithinDateBounds(
              rec.docDate,
              rec.jalaliDate,
              config.autoSyncStartDate,
              periodStartJalali,
              periodEndJalali
            )
          ) {
            stats.offsetting.skipped++;
            continue;
          }

          const meaning = resolveDocumentStatusMeaning(rec, statusMap);
          const existingIdx = counterpartySettlements.findIndex(
            (x) => x.periodId === activePeriodId && (x.sepidarSourceId === rec.sourceId || x.id === `sep-set-${rec.sourceId}`)
          );

          if (meaning === 'cancelled') {
            if (existingIdx >= 0 && counterpartySettlements[existingIdx].status !== 'cancelled') {
              counterpartySettlements[existingIdx] = { ...counterpartySettlements[existingIdx], status: 'cancelled' };
              dirty.add('counterpartySettlements');
            }
            stats.offsetting.cancelled++;
            continue;
          }
          if (meaning !== 'confirmed') {
            stats.offsetting.skipped++;
            continue;
          }

          const p = rec.payload || {};
          const partyInfo = resolvePartyFromRef(
            p.DebitPartyRef || p.CreditPartyRef,
            'طرف‌حساب تهاتر سپیدار',
            false
          );
          const jalali = rec.jalaliDate || extractJalaliDateInfo(rec.docDate).jalaliDate || '';
          const existing = existingIdx >= 0 ? counterpartySettlements[existingIdx] : undefined;
          const amt = Math.max(0, toRialInteger(rec.netAmountRial || rec.totalAmountRial || p.Amount || 0));

          const built: CounterpartySettlement = {
            ...(existing || {}),
            id: existing?.id || `sep-set-${rec.sourceId}`,
            periodId: activePeriodId,
            settlementNo: rec.docNumber ? `SEP-SET-${rec.docNumber}` : `SEP-SET-${rec.sourceId}`,
            date: jalali,
            partyType: partyInfo.type === 'supplier' ? 'supplier' : 'customer',
            partyId: partyInfo.id || `sep-party-${String(p.DebitPartyRef || p.CreditPartyRef || rec.sourceId)}`,
            partyName: partyInfo.name,
            totalSettledAmount: amt,
            barterAmount: amt,
            notes:
              String(p.Description || p.Descriptoin || '').trim() ||
              `سند تهاتر/تسویه خودکار از سپیدار (شماره ${rec.docNumber || rec.sourceId})`,
            registeredBy: 'همگام‌سازی خودکار سپیدار',
            status: 'completed',
            createdAt: existing?.createdAt || new Date().toISOString(),
            ...SEPIDAR_TAG_BASE,
            sepidarSourceId: rec.sourceId,
            sepidarSourceCode: rec.docNumber || rec.sourceId,
          };

          if (existingIdx >= 0) {
            if (JSON.stringify(counterpartySettlements[existingIdx]) !== JSON.stringify(built)) {
              counterpartySettlements[existingIdx] = built;
              dirty.add('counterpartySettlements');
              stats.offsetting.updated++;
            } else {
              stats.offsetting.skipped++;
            }
          } else {
            counterpartySettlements.push(built);
            dirty.add('counterpartySettlements');
            stats.offsetting.created++;
          }

          importedDocUpserts.push({
            rec,
            mappedStatus: meaning,
            resolvedRefs: { erpSettlementId: built.id },
          });
          stagingUpdates.push({
            id: rec.id,
            matchStatus: 'transferred',
            erpEntityType: 'counterpartySettlement',
            erpRecordId: built.id,
            suggestedErpLabel: built.settlementNo,
            transferResult: 'انتقال خودکار سند تسویه/تهاتر به خزانه‌داری ERP با برچسب سپیدار',
          });
        }
      }

      // ================================================================
      // STEP C: SINGLE BATCHED SAVE TO PG + SSE BROADCAST
      // ================================================================
      touchedCollections = Array.from(dirty);
      if (touchedCollections.length > 0) {
        const deltaPayload: Record<string, unknown> = {};
        const deltaVersions: Record<string, number> = {};
        const collectionRefs: Record<string, unknown> = {
          productCategories,
          products,
          customers,
          suppliers,
          bankAccounts,
          cashDrawers,
          posTerminals,
          salesTransactions,
          productSales,
          treasuryReceipts,
          treasuryPayments,
          purchaseInvoices,
          counterpartySettlements,
        };
        for (const k of touchedCollections) {
          deltaPayload[k] = collectionRefs[k];
          deltaVersions[k] = versions[k] || 0;
        }

        const syncRes = await syncCollectionsDeltaToPg(
          actor,
          deltaPayload,
          deltaVersions,
          params.ipAddress,
          undefined,
          branchId
        );

        if (!syncRes.ok) {
          if (syncRes.conflicts && syncRes.conflicts.length > 0 && attempt < 3) {
            continue; // reload & retry cleanly on optimistic version conflict
          }
          throw new Error(syncRes.error || 'خطا در ذخیره دسته‌ای اطلاعات همگام‌سازی خودکار سپیدار در ERP');
        }

        broadcastBranchUpdate(branchId, {
          type: 'db_update',
          keys: touchedCollections,
          versions: syncRes.versions,
          actorUsername: actor.username,
        });
      }

      if (pendingPosInvoiceUpserts.length > 0) {
        params.onProgress?.(`ثبت دسته‌ای ${pendingPosInvoiceUpserts.length.toLocaleString('fa-IR')} فاکتور فروش در دفتر یکپارچه...`);
        const bulkRes = await upsertExternalPosInvoicesBulk(branchId, activePeriodId, pendingPosInvoiceUpserts, actor);
        const nonCancelledCount = pendingSaleStagingMeta.filter((m) => !m.isCancelled).length;
        // Attribute created/updated counts cleanly to non-cancelled invoices
        const createdNonCancelled = Math.min(bulkRes.createdCount, nonCancelledCount);
        stats.sale_invoice.created += createdNonCancelled;
        stats.sale_invoice.updated += Math.max(0, nonCancelledCount - createdNonCancelled);

        for (const meta of pendingSaleStagingMeta) {
          const resolvedId =
            bulkRes.idByExternalSourceId.get(meta.rec.sourceId) ||
            `sep-posinv-${activePeriodId}-${meta.rec.sourceId}`.slice(0, 120);
          if (meta.isCancelled) {
            stagingUpdates.push({
              id: meta.rec.id,
              matchStatus: 'transferred',
              erpEntityType: 'posInvoice',
              erpRecordId: resolvedId,
              suggestedErpLabel: `فاکتور ابطالی ${meta.rec.docNumber || meta.rec.sourceId}`,
              transferResult: 'فاکتور فروش ابطالی در سپیدار — در جدول فاکتورها با وضعیت ابطال‌شده ثبت شد.',
            });
          } else {
            importedDocUpserts.push({
              rec: meta.rec,
              mappedStatus: meta.meaning,
              resolvedRefs: {
                erpCustomerId: meta.partyId,
                posInvoiceId: resolvedId,
                lineCount: meta.lineCount,
                linkedTreasuryReceiptId: meta.linkedReceiptId,
              },
            });
            stagingUpdates.push({
              id: meta.rec.id,
              matchStatus: 'transferred',
              erpEntityType: 'posInvoice',
              erpRecordId: resolvedId,
              suggestedErpLabel: `فاکتور ${meta.rec.docNumber || meta.rec.sourceId}`,
              transferResult: `انتقال یکپارچه به فاکتورهای فروش ERP (${meta.lineCount} ردیف — بدون سند و بدون خروج انبار خودکار${meta.linkedReceiptNo ? ` · متصل به دریافت ${meta.linkedReceiptNo}` : ''})`,
            });
          }
        }

        params.onProgress?.('بازسازی گزارش‌های یکپارچه فروش و بهای تمام‌شده...');
        await rebuildSalesProjectionsFromPosInvoices(branchId, activePeriodId, actor).catch((err) => {
          console.warn('[SepidarAutoSync] Non-fatal unified sales projection rebuild warning:', err?.message || err);
        });
        if (!touchedCollections.includes('salesTransactions')) touchedCollections.push('salesTransactions');
        if (!touchedCollections.includes('productSales')) touchedCollections.push('productSales');
      }

      savedOk = true;
      break;
    }

    if (!savedOk) {
      throw new Error('تداخل هم‌زمانی هنگام ذخیره اطلاعات سپیدار در ERP؛ لطفاً مجدداً تلاش کنید.');
    }

    // ================================================================
    // STEP D: UPDATE STAGING RECORDS & IMPORTED DOCUMENTS ARCHIVE (ALL BATCHED UNNEST)
    // ================================================================
    if (stagingUpdates.length > 0 || importedDocUpserts.length > 0) {
      params.onProgress?.('بروزرسانی وضعیت صف سپیدار و آرشیو اسناد...');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const chunkSize = 200;
        for (let i = 0; i < stagingUpdates.length; i += chunkSize) {
          const chunk = stagingUpdates.slice(i, i + chunkSize);
          await client.query(
            `UPDATE sepidar_staging_records AS s
             SET match_status = v.match_status,
                 erp_entity_type = COALESCE(v.erp_entity_type, s.erp_entity_type),
                 erp_record_id = COALESCE(v.erp_record_id, s.erp_record_id),
                 suggested_erp_id = COALESCE(v.erp_record_id, s.suggested_erp_id),
                 suggested_erp_label = COALESCE(v.suggested_erp_label, s.suggested_erp_label),
                 approved_at = CASE WHEN v.match_status = 'transferred' THEN COALESCE(s.approved_at, NOW()) ELSE s.approved_at END,
                 approved_by = CASE WHEN v.match_status = 'transferred' THEN COALESCE(s.approved_by, $7) ELSE s.approved_by END,
                 transferred_at = CASE WHEN v.match_status = 'transferred' THEN NOW() ELSE s.transferred_at END,
                 transferred_by = CASE WHEN v.match_status = 'transferred' THEN $7 ELSE s.transferred_by END,
                 transfer_result = v.transfer_result,
                 updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[])
               AS v(id, match_status, erp_entity_type, erp_record_id, suggested_erp_label, transfer_result)
             WHERE s.id = v.id AND s.branch_id = $8`,
            [
              chunk.map((x) => x.id),
              chunk.map((x) => x.matchStatus),
              chunk.map((x) => x.erpEntityType),
              chunk.map((x) => x.erpRecordId),
              chunk.map((x) => x.suggestedErpLabel),
              chunk.map((x) => x.transferResult),
              actor.username,
              branchId,
            ]
          );
        }

        // Deduplicate by (entityType, sourceId) before bulk UNNEST insert to prevent intra-batch ON CONFLICT error
        const dedupedImportedDocs = new Map<string, (typeof importedDocUpserts)[number]>();
        for (const item of importedDocUpserts) {
          dedupedImportedDocs.set(`${item.rec.entityType}:${item.rec.sourceId}`, item);
        }
        const uniqueImportedDocs = Array.from(dedupedImportedDocs.values());

        for (let i = 0; i < uniqueImportedDocs.length; i += chunkSize) {
          const chunk = uniqueImportedDocs.slice(i, i + chunkSize);
          await client.query(
            `INSERT INTO sepidar_imported_documents
              (id, staging_record_id, branch_id, agent_id, source_system, source_db_name, doc_type,
               source_id, doc_number, doc_date, jalali_date, jalali_year_month, is_return,
               mapped_status, raw_state_code, total_amount_rial, net_amount_rial,
               resolved_refs_json, document_snapshot_json, affects_inventory, affects_treasury,
               approved_by, approved_at, transfer_batch_id)
             SELECT
               v.id, v.staging_record_id, $17, v.agent_id, 'sepidar', v.source_db_name, v.doc_type,
               v.source_id, v.doc_number, v.doc_date, v.jalali_date, v.jalali_year_month, v.is_return,
               v.mapped_status, v.raw_state_code, v.total_amount_rial, v.net_amount_rial,
               v.resolved_refs_json::jsonb, v.document_snapshot_json::jsonb, FALSE, FALSE,
               $18, NOW(), $19
             FROM UNNEST(
               $1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
               $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
               $11::boolean[], $12::text[], $13::text[], $14::bigint[], $15::bigint[],
               $16::text[], $20::text[]
             ) AS v(
               id, staging_record_id, agent_id, source_db_name, doc_type,
               source_id, doc_number, doc_date, jalali_date, jalali_year_month,
               is_return, mapped_status, raw_state_code, total_amount_rial, net_amount_rial,
               resolved_refs_json, document_snapshot_json
             )
             ON CONFLICT (branch_id, doc_type, source_id)
             DO UPDATE SET
               doc_number = EXCLUDED.doc_number,
               doc_date = EXCLUDED.doc_date,
               jalali_date = EXCLUDED.jalali_date,
               jalali_year_month = EXCLUDED.jalali_year_month,
               is_return = EXCLUDED.is_return,
               mapped_status = EXCLUDED.mapped_status,
               raw_state_code = EXCLUDED.raw_state_code,
               total_amount_rial = EXCLUDED.total_amount_rial,
               net_amount_rial = EXCLUDED.net_amount_rial,
               resolved_refs_json = EXCLUDED.resolved_refs_json,
               document_snapshot_json = EXCLUDED.document_snapshot_json,
               approved_by = EXCLUDED.approved_by,
               approved_at = NOW(),
               transfer_batch_id = EXCLUDED.transfer_batch_id`,
            [
              chunk.map((item) => `imp_${branchId}_${item.rec.entityType}_${item.rec.sourceId}`.slice(0, 180)),
              chunk.map((item) => item.rec.id),
              chunk.map((item) => item.rec.agentId || 'autosync'),
              chunk.map((item) => item.rec.sourceDbName || 'Sepidar01'),
              chunk.map((item) => item.rec.entityType),
              chunk.map((item) => item.rec.sourceId),
              chunk.map((item) => item.rec.docNumber),
              chunk.map((item) => item.rec.docDate),
              chunk.map((item) => item.rec.jalaliDate),
              chunk.map((item) => item.rec.jalaliYearMonth),
              chunk.map((item) => Boolean(item.rec.isReturn)),
              chunk.map((item) => item.mappedStatus),
              chunk.map((item) => item.rec.rawStateCode),
              chunk.map((item) => Math.round(Number(item.rec.totalAmountRial || 0))),
              chunk.map((item) => Math.round(Number(item.rec.netAmountRial || 0))),
              chunk.map((item) => JSON.stringify(item.resolvedRefs || {})),
              branchId,
              actor.username,
              transferBatchId,
              chunk.map((item) => JSON.stringify(item.rec.payload || {})),
            ]
          );
        }

        await client.query('COMMIT');
      } catch (dbErr) {
        await client.query('ROLLBACK');
        throw dbErr;
      } finally {
        client.release();
      }
    }

    const skippedExcelOverlapMonths = Array.from(skippedExcelOverlapMonthsSet).sort();
    if (skippedExcelOverlapMonths.length > 0) {
      warnings.push(
        `ماه(های) ${skippedExcelOverlapMonths.join('، ')} به دلیل وجود فروش غیرسپیداری (اکسل) برای جلوگیری از دوباره‌شماری رد شدند.`
      );
    }

    const totalCreated = Object.values(stats).reduce((s, x) => s + x.created, 0);
    const totalUpdated = Object.values(stats).reduce((s, x) => s + x.updated, 0);
    const totalLinked = Object.values(stats).reduce((s, x) => s + x.linked, 0);

    return {
      branchId,
      activePeriodId,
      activePeriodName,
      mode,
      affectsInventory: false,
      affectsAccounting: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      stats,
      skippedInactivePartiesCount,
      skippedExcelOverlapMonths,
      touchedCollections,
      warnings,
      message: `همگام‌سازی خودکار سپیدار تکمیل شد: ${totalCreated} ایجاد جدید، ${totalUpdated} بروزرسانی، ${totalLinked} اتصال خودکار${
        skippedInactivePartiesCount > 0 ? ` (${skippedInactivePartiesCount} مشتری بدون مانده و گردش رد شد)` : ''
      }.`,
    };
  } finally {
    activeAutoSyncLocks.delete(branchId);
  }
}
