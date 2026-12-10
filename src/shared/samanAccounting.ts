/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent Domain Model, Validation Rules, Numeric Date Parser, and
 * Purchase/Expense Classification for Saman Accounting (.sda Access/Jet) Integration.
 *
 * STRICT ISOLATION:
 * - Source identifier is strictly `'saman'`.
 * - Zero dependency on Sepidar POS, SQL Server, or DbDasht_data.
 * - All monetary values remain strictly in Rials (never divided by 10).
 * - Units are stored for display/traceability only; never converted or mapped to ERP units.
 */

export const SAMAN_SOURCE_ID = 'saman' as const;

export type SamanStagingStatus =
  | 'new'
  | 'updated'
  | 'duplicate'
  | 'needs_review'
  | 'approved'
  | 'transferred'
  | 'rejected';

export const SAMAN_STATUS_META: Record<
  SamanStagingStatus,
  { labelFa: string; tone: 'info' | 'warning' | 'success' | 'danger' | 'neutral' }
> = {
  new: { labelFa: 'جدید', tone: 'info' },
  updated: { labelFa: 'ویرایش‌شده', tone: 'info' },
  duplicate: { labelFa: 'تکراری', tone: 'neutral' },
  needs_review: { labelFa: 'نیازمند بررسی', tone: 'warning' },
  approved: { labelFa: 'تأییدشده', tone: 'success' },
  transferred: { labelFa: 'منتقل‌شده', tone: 'success' },
  rejected: { labelFa: 'ردشده', tone: 'danger' },
};

export type SamanEntityType =
  | 'purchase_raw_material'
  | 'purchase_finished_product'
  | 'expense'
  | 'voucher_line'
  | 'supplier'
  | 'inventory_item';

export const SAMAN_ENTITY_LABELS: Record<SamanEntityType, string> = {
  purchase_raw_material: 'خرید مستقیم مواد اولیه (گروه ۲ / کل ۱۱۲)',
  purchase_finished_product: 'خرید مستقیم محصول نهایی (گروه ۲ / کل ۱۱۴)',
  expense: 'هزینه (گروه ۱۲)',
  voucher_line: 'ردیف طرف مقابل سند (تراز دفترکل)',
  supplier: 'تأمین‌کننده (گروه ۶)',
  inventory_item: 'کالای انبار Saman',
};

export interface SamanDiscoveredAccountSummary {
  accountKey: string;
  gorooh: number | null;
  kol: number | null;
  moin: number | null;
  tafsiliCode: string | null;
  tafsiliName: string | null;
  sampleSharh: string | null;
  entityTypes: string[];
  rowCount: number;
  totalDebitRial: number;
  totalCreditRial: number;
}

export type SamanRtypeCode = '1' | '2' | '0' | 'unknown';

export function getSamanRtypeMeta(rawRtype: unknown): {
  code: SamanRtypeCode;
  labelFa: string;
  shortLabelFa: string;
  tone: 'debit' | 'credit' | 'neutral' | 'unknown';
} {
  const s = normalizeDigitsToAscii(rawRtype).replace(/\.0+$/, '').trim();
  if (s === '1') {
    return { code: '1', labelFa: 'بدهکار (Rtype=1)', shortLabelFa: 'بدهکار', tone: 'debit' };
  }
  if (s === '2') {
    return { code: '2', labelFa: 'بستانکار (Rtype=2)', shortLabelFa: 'بستانکار', tone: 'credit' };
  }
  if (s === '0') {
    return {
      code: '0',
      labelFa: 'نه بدهکار و نه بستانکار (Rtype=0)',
      shortLabelFa: 'خنثی (بدون بدهکار/بستانکار)',
      tone: 'neutral',
    };
  }
  return { code: 'unknown', labelFa: s ? `نامشخص (${s})` : 'نامشخص', shortLabelFa: s || 'نامشخص', tone: 'unknown' };
}

export type SamanDateFormatHint =
  | 'auto'
  | 'jalali_yyyymmdd'
  | 'gregorian_yyyymmdd'
  | 'ole_serial'
  | 'jalali_slash';

export type SamanDateConfidence = 'verified' | 'uncertain' | 'missing';

export interface SamanParsedDateResult {
  rawDate: string;
  jalaliDate: string | null; // YYYY/MM/DD
  jalaliYear: number | null;
  jalaliMonth: number | null; // 1..12
  jalaliDay: number | null; // 1..31
  gregorianDate: string | null; // YYYY-MM-DD
  confidence: SamanDateConfidence;
  detectedFormat: string;
  warningFa?: string;
}

/**
 * Exact Gregorian -> Jalali conversion (integer algorithm, zero external dependencies).
 */
export function gregorianToJalali(gy: number, gm: number, gd: number): { jy: number; jm: number; jd: number } {
  const g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  let gy2 = gm > 2 ? gy + 1 : gy;
  let days =
    355666 +
    365 * gy +
    Math.floor((gy2 + 3) / 4) -
    Math.floor((gy2 + 99) / 100) +
    Math.floor((gy2 + 399) / 400) +
    gd +
    g_d_m[gm - 1];
  let jy = -1595 + 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  const jm = days < 186 ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
  const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
  return { jy, jm, jd };
}

export function jalaliToGregorian(jy: number, jm: number, jd: number): { gy: number; gm: number; gd: number } {
  let jy2 = jy + 1595;
  let days =
    -355668 +
    365 * jy2 +
    Math.floor(jy2 / 33) * 8 +
    Math.floor(((jy2 % 33) + 3) / 4) +
    jd +
    (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
  let gy = 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) {
    gy += 100 * Math.floor(--days / 36524);
    days %= 36524;
    if (days >= 365) days++;
  }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const sal_a = [0, 31, (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 0;
  for (gm = 1; gm <= 12 && gd > sal_a[gm]; gm++) {
    gd -= sal_a[gm];
  }
  return { gy, gm, gd };
}

function pad2(n: number): string {
  return String(Math.trunc(n)).padStart(2, '0');
}

function isValidJalaliYmd(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1350 || y > 1499) return false;
  if (m < 1 || m > 12) return false;
  const maxDay = m <= 6 ? 31 : m <= 11 ? 30 : 30;
  return d >= 1 && d <= maxDay;
}

function isValidGregorianYmd(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1990 || y > 2100) return false;
  if (m < 1 || m > 12) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function normalizeDigitsToAscii(input: unknown): string {
  return String(input ?? '')
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .trim();
}

export function normalizeSamanText(input: unknown): string {
  return normalizeDigitsToAscii(input)
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeSamanAccountingCode(input: unknown): string {
  const cleaned = normalizeDigitsToAscii(input)
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u00a0]/g, '')
    .trim()
    .replace(/^(\d+)\.0+$/, '$1');
  return cleaned
    .replace(/[\s\-_./\\,:،ـ()[\]]/g, '')
    .toUpperCase();
}

/**
 * Parses `radif.Date` safely without guessing.
 * - Preserves raw value always.
 * - Accepts unambiguous 8-digit Jalali (13900101..14991230), 8-digit Gregorian (19900101..21001231),
 *   slash/dash Jalali (1404/01/15), ISO Gregorian (2025-03-21), or explicit OLE serial date
 *   when `formatHint === 'ole_serial'`.
 * - Any ambiguous numeric format (e.g. 6-digit YYMMDD or unknown integer) is preserved raw and
 *   marked `confidence: 'uncertain'` so the record is flagged `needs_review`.
 */
export function parseSamanRadifDate(
  rawValue: unknown,
  formatHint: SamanDateFormatHint = 'auto'
): SamanParsedDateResult {
  const rawStr = normalizeDigitsToAscii(rawValue);
  if (!rawStr) {
    return {
      rawDate: '',
      jalaliDate: null,
      jalaliYear: null,
      jalaliMonth: null,
      jalaliDay: null,
      gregorianDate: null,
      confidence: 'missing',
      detectedFormat: 'empty',
      warningFa: 'تاریخ ردیف در فایل Saman خالی است.',
    };
  }

  // 1. Slash or dash Jalali: 1404/01/15, 1404-1-5, optionally with trailing time (1405/01/15 00:00:00)
  const jalaliSlash = rawStr.match(/^(1[34]\d{2})[/\-](\d{1,2})[/\-](\d{1,2})(?:[T\s].*)?$/);
  if (jalaliSlash) {
    const jy = Number(jalaliSlash[1]);
    const jm = Number(jalaliSlash[2]);
    const jd = Number(jalaliSlash[3]);
    if (isValidJalaliYmd(jy, jm, jd)) {
      const g = jalaliToGregorian(jy, jm, jd);
      return {
        rawDate: rawStr,
        jalaliDate: `${jy}/${pad2(jm)}/${pad2(jd)}`,
        jalaliYear: jy,
        jalaliMonth: jm,
        jalaliDay: jd,
        gregorianDate: `${g.gy}-${pad2(g.gm)}-${pad2(g.gd)}`,
        confidence: 'verified',
        detectedFormat: 'jalali_slash',
      };
    }
  }

  // 1b. Reversed Jalali DD/MM/YYYY (e.g. 1/7/1405 or 01-07-1405) where year is explicitly 13xx/14xx
  const jalaliDmy = rawStr.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](1[34]\d{2})(?:[T\s].*)?$/);
  if (jalaliDmy) {
    const jd = Number(jalaliDmy[1]);
    const jm = Number(jalaliDmy[2]);
    const jy = Number(jalaliDmy[3]);
    if (isValidJalaliYmd(jy, jm, jd)) {
      const g = jalaliToGregorian(jy, jm, jd);
      return {
        rawDate: rawStr,
        jalaliDate: `${jy}/${pad2(jm)}/${pad2(jd)}`,
        jalaliYear: jy,
        jalaliMonth: jm,
        jalaliDay: jd,
        gregorianDate: `${g.gy}-${pad2(g.gm)}-${pad2(g.gd)}`,
        confidence: 'verified',
        detectedFormat: 'jalali_dmy_slash',
      };
    }
  }

  // 2. ISO Gregorian string: 2025-03-21 or 2025-03-21T00:00:00
  const isoGreg = rawStr.match(/^(20\d{2}|19\d{2})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  if (isoGreg) {
    const gy = Number(isoGreg[1]);
    const gm = Number(isoGreg[2]);
    const gd = Number(isoGreg[3]);
    if (isValidGregorianYmd(gy, gm, gd)) {
      const j = gregorianToJalali(gy, gm, gd);
      return {
        rawDate: rawStr,
        jalaliDate: `${j.jy}/${pad2(j.jm)}/${pad2(j.jd)}`,
        jalaliYear: j.jy,
        jalaliMonth: j.jm,
        jalaliDay: j.jd,
        gregorianDate: `${gy}-${pad2(gm)}-${pad2(gd)}`,
        confidence: 'verified',
        detectedFormat: 'gregorian_iso',
      };
    }
  }

  // 3. Pure numeric value (most common for Saman `radif.Date`)
  if (/^\d+(?:\.\d+)?$/.test(rawStr)) {
    const numVal = Number(rawStr);
    const intStr = String(Math.trunc(numVal));

    // 3a. 8-digit integer YYYYMMDD
    if (intStr.length === 8 && Number.isInteger(numVal)) {
      const y = Number(intStr.slice(0, 4));
      const m = Number(intStr.slice(4, 6));
      const d = Number(intStr.slice(6, 8));

      if ((formatHint === 'auto' || formatHint === 'jalali_yyyymmdd') && isValidJalaliYmd(y, m, d)) {
        const g = jalaliToGregorian(y, m, d);
        return {
          rawDate: rawStr,
          jalaliDate: `${y}/${pad2(m)}/${pad2(d)}`,
          jalaliYear: y,
          jalaliMonth: m,
          jalaliDay: d,
          gregorianDate: `${g.gy}-${pad2(g.gm)}-${pad2(g.gd)}`,
          confidence: 'verified',
          detectedFormat: 'jalali_yyyymmdd',
        };
      }

      if ((formatHint === 'auto' || formatHint === 'gregorian_yyyymmdd') && isValidGregorianYmd(y, m, d)) {
        const j = gregorianToJalali(y, m, d);
        return {
          rawDate: rawStr,
          jalaliDate: `${j.jy}/${pad2(j.jm)}/${pad2(j.jd)}`,
          jalaliYear: j.jy,
          jalaliMonth: j.jm,
          jalaliDay: j.jd,
          gregorianDate: `${y}-${pad2(m)}-${pad2(d)}`,
          confidence: 'verified',
          detectedFormat: 'gregorian_yyyymmdd',
        };
      }
    }

    // 3b. Access/OLE Automation Serial Date (days since 1899-12-30) — ONLY when explicitly configured
    if (formatHint === 'ole_serial' && numVal >= 36526 && numVal <= 65000) {
      const oleEpochMs = Date.UTC(1899, 11, 30);
      const dt = new Date(oleEpochMs + Math.floor(numVal) * 86_400_000);
      const gy = dt.getUTCFullYear();
      const gm = dt.getUTCMonth() + 1;
      const gd = dt.getUTCDate();
      if (isValidGregorianYmd(gy, gm, gd)) {
        const j = gregorianToJalali(gy, gm, gd);
        return {
          rawDate: rawStr,
          jalaliDate: `${j.jy}/${pad2(j.jm)}/${pad2(j.jd)}`,
          jalaliYear: j.jy,
          jalaliMonth: j.jm,
          jalaliDay: j.jd,
          gregorianDate: `${gy}-${pad2(gm)}-${pad2(gd)}`,
          confidence: 'verified',
          detectedFormat: 'ole_serial',
        };
      }
    }

    return {
      rawDate: rawStr,
      jalaliDate: null,
      jalaliYear: null,
      jalaliMonth: null,
      jalaliDay: null,
      gregorianDate: null,
      confidence: 'uncertain',
      detectedFormat: `numeric_${intStr.length}d`,
      warningFa: `قالب عددی تاریخ Saman (${rawStr}) قطعی نبود؛ تاریخ خام حفظ و رکورد برای بررسی علامت‌گذاری شد.`,
    };
  }

  return {
    rawDate: rawStr,
    jalaliDate: null,
    jalaliYear: null,
    jalaliMonth: null,
    jalaliDay: null,
    gregorianDate: null,
    confidence: 'uncertain',
    detectedFormat: 'unknown',
    warningFa: `قالب تاریخ Saman (${rawStr}) قابل تشخیص قطعی نبود؛ تاریخ خام حفظ و رکورد نیازمند بررسی است.`,
  };
}

/**
 * Compares two verified Jalali dates (YYYY/MM/DD) lexicographically.
 * Returns -1 if a < b, 0 if a === b, 1 if a > b, or null if either is invalid.
 */
export function compareJalaliDates(a?: string | null, b?: string | null): number | null {
  const na = normalizeJalaliDateString(a);
  const nb = normalizeJalaliDateString(b);
  if (!na || !nb) return null;
  if (na < nb) return -1;
  if (na > nb) return 1;
  return 0;
}

export function normalizeJalaliDateString(input?: string | null): string | null {
  if (!input) return null;
  const s = normalizeDigitsToAscii(input).replace(/\s+/g, '');
  const ymd = s.match(/^(1[34]\d{2})[/\-](\d{1,2})[/\-](\d{1,2})$/);
  if (ymd) {
    const y = Number(ymd[1]);
    const mo = Number(ymd[2]);
    const d = Number(ymd[3]);
    if (!isValidJalaliYmd(y, mo, d)) return null;
    return `${y}/${pad2(mo)}/${pad2(d)}`;
  }
  const dmy = s.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](1[34]\d{2})$/);
  if (dmy) {
    const d = Number(dmy[1]);
    const mo = Number(dmy[2]);
    const y = Number(dmy[3]);
    if (!isValidJalaliYmd(y, mo, d)) return null;
    return `${y}/${pad2(mo)}/${pad2(d)}`;
  }
  return null;
}

/**
 * Checks whether `sanad.temporary` indicates a temporary (non-final) document.
 * Preserves raw value elsewhere; returns true when temporary.
 */
export function isSamanTemporaryDoc(rawTemporary: unknown): boolean {
  if (rawTemporary === true) return true;
  if (rawTemporary === false || rawTemporary === null || rawTemporary === undefined) return false;
  if (typeof rawTemporary === 'number') return rawTemporary !== 0;
  const s = normalizeSamanText(rawTemporary).toLowerCase();
  if (!s || s === '0' || s === 'false' || s === 'no' || s === 'دائم' || s === 'قطعی') return false;
  return s === '1' || s === '-1' || s === 'true' || s === 'yes' || s.includes('موقت') || s.includes('temp');
}

/**
 * Detects direct purchase document via `sanad.ref` containing Saman's `-خ` purchase marker
 * (e.g., `-خ44398`, `خ-44398`, `44398-خ`, `44398خ-`, `خ 44398`, `خ/44398`, or with RTL/LTR bidi marks).
 */
export function parseSamanPurchaseRef(rawRef: unknown): {
  isPurchaseRef: boolean;
  rawRef: string;
  purchaseNumber: string | null;
} {
  const cleaned = normalizeDigitsToAscii(rawRef)
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .trim();
  if (!cleaned) return { isPurchaseRef: false, rawRef: '', purchaseNumber: null };

  // Pattern 1: leading `-خ` or `خ-` or `خ/` or `خ ` followed by purchase number/text
  const leadMatch = cleaned.match(/^(?:[-‐‑–—]\s*خ|خ\s*[-‐‑–—/]?)\s*(\d+.*)?$/);
  if (leadMatch) {
    const hasDashOrDigits = /[-‐‑–—/]/.test(cleaned) || /\d/.test(cleaned);
    if (hasDashOrDigits) {
      const rest = (leadMatch[1] || '').trim();
      const numMatch = rest.match(/^\d+/);
      return {
        isPurchaseRef: true,
        rawRef: cleaned,
        purchaseNumber: numMatch ? numMatch[0] : rest || null,
      };
    }
  }

  // Pattern 2: RTL-reversed storage where digits come first and `-خ` / `خ-` is at the end (e.g., `44398-خ` or `44398خ-`)
  const trailMatch = cleaned.match(/^(\d+)\s*(?:[-‐‑–—]\s*خ|خ\s*[-‐‑–—])$/);
  if (trailMatch) {
    return {
      isPurchaseRef: true,
      rawRef: cleaned,
      purchaseNumber: trailMatch[1] || null,
    };
  }

  return { isPurchaseRef: false, rawRef: cleaned, purchaseNumber: null };
}

/**
 * Raw payload shapes sent by the Windows Saman Agent (strictly whitelisted columns — NEVER SELECT *).
 */
export interface SamanRawSanad {
  Code: string | number;
  number?: string | number | null;
  temporary?: boolean | number | string | null;
  ref?: string | null;
  flags?: string | number | null;
  ref2?: string | null;
  ref3?: string | null;
}

export interface SamanRawRadif {
  Serial: string | number;
  Code: string | number; // FK -> sanad.Code
  Gorooh?: number | string | null;
  Kol?: number | string | null;
  Moin?: number | string | null;
  Id?: number | string | null; // FK -> tafsili.id
  Sum?: number | string | null;
  Date?: number | string | null;
  Sharh?: string | null;
  Rate?: number | string | null;
  Count?: number | string | null;
  Rtype?: number | string | null;
  Unit?: number | string | null;
  Anbar?: number | string | null;
  Link?: number | string | null;
  Cref?: string | number | null;
  Cpre?: string | number | null;
  Cnext?: string | number | null;
  Count1?: number | string | null;
  Unit1?: number | string | null;
  T2?: string | number | null;
  T3?: string | number | null;
  Sum2?: number | string | null;
}

export interface SamanRawTafsili {
  id: string | number;
  code?: string | number | null;
  name?: string | null;
}

export interface SamanRawInventory {
  Code: string | number;
  buyPrice?: number | string | null; // قيمت_خريد
  fee?: number | string | null; // في
  lastFee?: number | string | null; // آخرين_في
  unit?: string | number | null; // واحد
  unit2?: string | number | null; // واحد2
  netWeight?: number | string | null; // وزن خالص
  foroosh?: number | string | null; // Foroosh
  shomaresh?: number | string | null; // شمارش
}

export interface SamanRawUnit {
  type?: string | number | null;
  Title?: string | null;
  value?: number | string | null;
}

export interface SamanIngestBatchPayload {
  installationId: string;
  batchId: string;
  sourceFilePath?: string;
  dateFormatHint?: SamanDateFormatHint;
  sanad: SamanRawSanad[];
  radif: SamanRawRadif[];
  tafsili?: SamanRawTafsili[];
  inventory?: SamanRawInventory[];
  units?: SamanRawUnit[];
  checkpoint?: {
    lastSanadCode?: string;
    lastRadifSerial?: string;
    entityType?: string;
  };
}

export interface SamanAgentReleaseFileMeta {
  name: string;
  sha256: string;
  sizeBytes: number;
}

export interface SamanAgentReleaseInfo {
  version: string;
  buildHash: string;
  generatedAt: string;
  files: SamanAgentReleaseFileMeta[];
}

export interface SamanAgentRecord {
  id: string;
  installationId: string;
  label: string;
  branchId: string | null;
  branchName: string | null;
  branchConfirmed: boolean;
  branchConfirmedBy: string | null;
  branchConfirmedAt: string | null;
  periodId: string | null;
  periodName: string | null;
  periodStartDate: string | null;
  periodEndDate: string | null;
  syncStartDate?: string | null;
  dateFormatHint: SamanDateFormatHint;
  sdaFilePath: string;
  syncIntervalSec: number;
  isActive: boolean;
  isPaused: boolean;
  online?: boolean;
  pendingCommand: 'sync_now' | 'test_connection' | 'pause' | 'resume' | 'self_update' | null;
  pendingCommandAt: string | null;
  apiKeyPrefix: string;
  apiKeyRotatedAt: string | null;
  lastHeartbeatAt: string | null;
  lastSyncSuccessAt: string | null;
  lastSyncError: string | null;
  driverInfo: string | null;
  agentVersion: string | null;
  agentBuildHash: string | null;
  autoUpdateEnabled: boolean;
  forceUpdateRequestedAt: string | null;
  lastUpdateStatus: 'idle' | 'downloading' | 'restarting' | 'updated' | 'rolled_back' | 'failed' | null;
  lastUpdateMessage: string | null;
  lastUpdatedAt: string | null;
  machineName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SamanStagingRow {
  id: number;
  source: 'saman';
  installationId: string;
  branchId: string;
  periodId: string;
  entityType: SamanEntityType;
  uniqueSourceKey: string;
  sanadCode: string;
  sanadNumber: string | null;
  sanadRef: string | null;
  purchaseNumber: string | null;
  sanadTemporaryRaw: string | null;
  isTemporary: boolean;
  sanadFlagsRaw: string | null;
  radifSerial: string;
  gorooh: number | null;
  kol: number | null;
  moin: number | null;
  tafsiliId: string | null;
  tafsiliCode: string | null;
  tafsiliName: string | null;
  supplierTafsiliId: string | null;
  supplierCode: string | null;
  supplierName: string | null;
  supplierAmbiguous: boolean;
  cashBankTafsiliId: string | null;
  cashBankCode: string | null;
  cashBankName: string | null;
  receivableTafsiliId: string | null;
  receivableCode: string | null;
  receivableName: string | null;
  matchedErpEntityType: 'item' | 'product' | null;
  matchedErpEntityId: string | null;
  matchedErpEntityName: string | null;
  matchedErpSupplierId: string | null;
  matchedErpSupplierName: string | null;
  rawDate: string | null;
  jalaliDate: string | null;
  jalaliYear: number | null;
  jalaliMonth: number | null;
  dateConfidence: SamanDateConfidence;
  quantity: number | null; // radif.Count
  amountRial: number | null; // radif.Sum (Rial)
  unitPriceRial: number | null; // Sum / Count (Rial)
  unitLabel: string | null; // display only, no conversion
  rtypeRaw: string | null;
  sharh: string | null;
  anbar: string | null;
  sourceHash: string;
  revisionCount: number;
  status: SamanStagingStatus;
  reviewReasons: string[];
  approvedBy: string | null;
  approvedAt: string | null;
  transferResult: string | null;
  transferError: string | null;
  receivedAt: string;
  updatedAt: string;
}

export interface SamanPriceProposal {
  stagingId: number;
  entityType: 'purchase_raw_material' | 'purchase_finished_product';
  erpTargetType: 'item' | 'product';
  erpTargetId: string;
  erpTargetName: string;
  erpAccountId: string;
  erpSupplyType?: 'produced' | 'resale' | 'repackaged' | null;
  linkedItemId?: string | null;
  currentErpPriceRial: number;
  currentErpPriceDate: string | null;
  proposedPriceRial: number;
  diffRial: number;
  diffPercent: number | null;
  jalaliDate: string | null;
  periodId: string;
  sanadCode: string;
  radifSerial: string;
  purchaseNumber: string | null;
  sanadRef: string | null;
  supplierCode: string | null;
  supplierName: string | null;
  cashBankCode: string | null;
  cashBankName: string | null;
  receivableCode: string | null;
  receivableName: string | null;
  quantity: number;
  amountRial: number;
  unitLabel: string | null;
  rtypeRaw?: string | null;
  isNegativeAmount?: boolean;
  isOlderThanCurrent: boolean;
  warnings: string[];
  canAutoApproveCleanly: boolean;
}

export interface SamanPriceHistoryRecord {
  id: number;
  source: 'saman';
  branchId: string;
  periodId: string;
  erpTargetType: 'item' | 'product';
  erpTargetId: string;
  erpTargetName: string | null;
  erpAccountId: string | null;
  itemKind: 'raw_material' | 'purchased_product';
  unitPriceRial: number;
  purchaseDateJalali: string | null;
  jalaliYear: number | null;
  jalaliMonth: number | null;
  sanadCode: string;
  radifSerial: string;
  purchaseNumber: string | null;
  sanadRef: string | null;
  supplierCode: string | null;
  supplierName: string | null;
  matchedErpSupplierId: string | null;
  quantity: number;
  amountRial: number;
  unitLabel: string | null;
  appliedToCurrentPrice: boolean;
  approvedBy: string;
  approvedAt: string;
  sourceStatus: string;
  notes: string | null;
}

export interface SamanMonthlyCogsPriceEntry {
  erpTargetType: 'item' | 'product';
  erpTargetId: string;
  erpAccountId: string | null;
  weightedAvgPriceRial: number;
  totalAmountRial: number;
  totalQuantity: number;
  purchaseCount: number;
  sourceMode: 'monthly_weighted_avg' | 'carried_forward';
  sourceJalaliYear: number | null;
  sourceJalaliMonth: number | null;
  lastPurchaseDateJalali: string | null;
  lastSupplierName: string | null;
}

export interface SamanAuditLogEntry {
  id: number;
  source: 'saman';
  installationId: string | null;
  branchId: string | null;
  periodId: string | null;
  action: string;
  actorUsername: string;
  actorFullName: string | null;
  sanadCode: string | null;
  sanadRef: string | null;
  entityType: string | null;
  status: 'success' | 'warning' | 'error';
  message: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface SamanDashboardCounterpartItem {
  code: string;
  name: string;
  matchedErpName?: string | null;
  rowCount: number;
  totalAmountRial: number;
}

export interface SamanDashboardPurchasedItem {
  entityType: 'purchase_raw_material' | 'purchase_finished_product';
  code: string;
  name: string;
  matchedErpName: string | null;
  rowCount: number;
  totalQuantity: number;
  unitLabel: string | null;
  totalAmountRial: number;
  avgUnitPriceRial: number;
}

export interface SamanDashboardExpenseItem {
  code: string;
  name: string;
  kol: number | null;
  moin: number | null;
  rowCount: number;
  totalAmountRial: number;
}

export interface SamanDashboardMonthPoint {
  month: number;
  rawAmountRial: number;
  finishedAmountRial: number;
  expenseAmountRial: number;
  purchaseCount: number;
  expenseCount: number;
}

export interface SamanDashboardDailyPoint {
  jalaliDate: string;
  purchasesAmountRial: number;
  expenseAmountRial: number;
  purchaseCount: number;
  expenseCount: number;
}

export interface SamanDashboardSummary {
  branchId: string;
  periodId: string;
  filters: {
    jalaliMonth: number | null;
    dateFrom: string | null;
    dateTo: string | null;
  };
  totals: {
    rawMaterialCount: number;
    rawMaterialAmountRial: number;
    finishedProductCount: number;
    finishedProductAmountRial: number;
    totalPurchasesCount: number;
    totalPurchasesAmountRial: number;
    negativePurchasesCount: number;
    negativePurchasesAmountRial: number;
    expenseCount: number;
    expenseAmountRial: number;
    matchedPurchaseCount: number;
    unmatchedPurchaseCount: number;
    approvedPurchaseCount: number;
    needsReviewCount: number;
    priceHistoryCount: number;
    distinctPurchaseSanads: number;
    distinctExpenseSanads: number;
  };
  monthlySeries: SamanDashboardMonthPoint[];
  dailyTrend: SamanDashboardDailyPoint[];
  topSuppliers: SamanDashboardCounterpartItem[];
  topCashBanks: SamanDashboardCounterpartItem[];
  topReceivables: SamanDashboardCounterpartItem[];
  topPurchasedItems: SamanDashboardPurchasedItem[];
  topExpenseAccounts: SamanDashboardExpenseItem[];
}

// ============================================================================
// FULL SAMAN LEDGER STAGING & REPORTING (kol, moin, tafsili, personel, sanad, radif)
// ============================================================================

export type SamanRefCategory =
  | 'purchase'
  | 'sale'
  | 'sale_return'
  | 'purchase_return'
  | 'warehouse_in'
  | 'warehouse_out'
  | 'payroll'
  | 'general';

export const SAMAN_REF_CATEGORIES: readonly SamanRefCategory[] = [
  'purchase',
  'sale',
  'sale_return',
  'purchase_return',
  'warehouse_in',
  'warehouse_out',
  'payroll',
  'general',
] as const;

export const SAMAN_REF_CATEGORY_META: Record<
  SamanRefCategory,
  { labelFa: string; shortFa: string; markerHint: string }
> = {
  purchase: { labelFa: 'اسناد خرید', shortFa: 'خرید', markerHint: '-خ + عدد' },
  sale: { labelFa: 'اسناد فروش', shortFa: 'فروش', markerHint: '-ف + عدد' },
  sale_return: { labelFa: 'برگشت از فروش', shortFa: 'برگشت فروش', markerHint: 'ب ف- + عدد' },
  purchase_return: { labelFa: 'برگشت از خرید', shortFa: 'برگشت خرید', markerHint: 'ب خ- + عدد' },
  warehouse_in: { labelFa: 'ورود به انبار', shortFa: 'ورود انبار', markerHint: 'قابل نگاشت' },
  warehouse_out: { labelFa: 'خروج از انبار', shortFa: 'خروج انبار', markerHint: 'قابل نگاشت' },
  payroll: { labelFa: 'حقوق و دستمزد', shortFa: 'حقوق', markerHint: 'پ_ + عدد' },
  general: { labelFa: 'سند عمومی', shortFa: 'عمومی', markerHint: 'مرجع خالی / نگاشت‌نشده' },
};

export interface SamanClassifiedRef {
  category: SamanRefCategory;
  categoryLabelFa: string;
  refNumber: string | null;
  rawRef: string;
  patternKey: string;
  matchedBy: 'user_rule' | 'empty_default' | 'builtin_default' | 'unmapped_default';
}

export const SAMAN_EMPTY_REF_PATTERN_KEY = '__EMPTY__' as const;

/**
 * Normalizes a raw `sanad.ref` into a stable batch-mapping pattern key so that all refs
 * sharing the same prefix/suffix structure collapse into one row for user mapping.
 * Examples:
 *   "-خ44398"   -> "-خ#"
 *   "-ف921"     -> "-ف#"
 *   "ب ف-104"   -> "ب ف-#"
 *   "ب خ-88"    -> "ب خ-#"
 *   "پ_140501"  -> "پ_#"
 *   "921-ف"     -> "#-ف"
 *   ""          -> "__EMPTY__"
 */
export function extractSamanRefPatternKey(rawRef: unknown): string {
  const cleaned = normalizeSamanText(
    typeof rawRef === 'string' ? rawRef.normalize('NFKC') : rawRef
  )
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .trim();

  if (!cleaned) return SAMAN_EMPTY_REF_PATTERN_KEY;

  // Normalize dashes/minus characters to standard ASCII `-`
  const normDash = cleaned
    .replace(/[‐‑–—−]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s*_\s*/g, '_')
    .replace(/\s+/g, ' ')
    .trim();

  // Replace contiguous digit sequences with `#`
  const pattern = normDash.replace(/\d+/g, '#');
  return pattern || SAMAN_EMPTY_REF_PATTERN_KEY;
}

function extractFirstNumberFromRef(cleaned: string): string | null {
  const m = cleaned.match(/(\d+)/);
  return m ? m[1] : null;
}

/**
 * Classifies `sanad.ref` using user-configured batch pattern rules first, then built-in
 * Saman defaults (`ب خ-`, `ب ف-`, `پ_`, `-ف`, `-خ`), and falls back cleanly to `'general'`
 * («سند عمومی») whenever `ref` is empty or unmapped.
 */
export function classifySamanSanadRefWithRules(
  rawRef: unknown,
  rulesMap?: Map<string, SamanRefCategory> | Record<string, SamanRefCategory> | null
): SamanClassifiedRef {
  const cleaned = normalizeSamanText(
    typeof rawRef === 'string' ? rawRef.normalize('NFKC') : rawRef
  )
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .trim();

  const patternKey = extractSamanRefPatternKey(cleaned);

  if (!cleaned || patternKey === SAMAN_EMPTY_REF_PATTERN_KEY) {
    return {
      category: 'general',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.general.labelFa,
      refNumber: null,
      rawRef: '',
      patternKey: SAMAN_EMPTY_REF_PATTERN_KEY,
      matchedBy: 'empty_default',
    };
  }

  // 1. User-configured mapping rule takes absolute priority
  if (rulesMap) {
    const userCat =
      rulesMap instanceof Map ? rulesMap.get(patternKey) : rulesMap[patternKey];
    if (userCat && SAMAN_REF_CATEGORY_META[userCat]) {
      return {
        category: userCat,
        categoryLabelFa: SAMAN_REF_CATEGORY_META[userCat].labelFa,
        refNumber: extractFirstNumberFromRef(cleaned),
        rawRef: cleaned,
        patternKey,
        matchedBy: 'user_rule',
      };
    }
  }

  const dash = '[-‐‑–—−ـ_/]';

  // 2. Built-in defaults (compound markers checked strictly before single-letter markers)
  const prLead = cleaned.match(new RegExp(`(?:^|\\s|${dash})ب\\s*خ\\s*${dash}\\s*(\\d+)`));
  if (prLead) {
    return {
      category: 'purchase_return',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.purchase_return.labelFa,
      refNumber: prLead[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }
  const prTrail = cleaned.match(new RegExp(`(\\d+)\\s*${dash}\\s*ب\\s*خ(?:$|\\s|${dash})`));
  if (prTrail) {
    return {
      category: 'purchase_return',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.purchase_return.labelFa,
      refNumber: prTrail[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }

  const srLead = cleaned.match(new RegExp(`(?:^|\\s|${dash})ب\\s*ف\\s*${dash}\\s*(\\d+)`));
  if (srLead) {
    return {
      category: 'sale_return',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.sale_return.labelFa,
      refNumber: srLead[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }
  const srTrail = cleaned.match(new RegExp(`(\\d+)\\s*${dash}\\s*ب\\s*ف(?:$|\\s|${dash})`));
  if (srTrail) {
    return {
      category: 'sale_return',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.sale_return.labelFa,
      refNumber: srTrail[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }

  const payLead = cleaned.match(/(?:^|\s|_)پ\s*_\s*(\d+)/);
  if (payLead) {
    return {
      category: 'payroll',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.payroll.labelFa,
      refNumber: payLead[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }
  const payTrail = cleaned.match(/(\d+)\s*_\s*پ(?:$|\s|_)/);
  if (payTrail) {
    return {
      category: 'payroll',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.payroll.labelFa,
      refNumber: payTrail[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }

  const saleLead = cleaned.match(new RegExp(`(?:${dash}\\s*ف\\s*${dash}?|ف\\s*${dash})\\s*(\\d+)`));
  if (saleLead) {
    return {
      category: 'sale',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.sale.labelFa,
      refNumber: saleLead[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }
  const saleTrail = cleaned.match(new RegExp(`(\\d+)\\s*(?:${dash}\\s*ف|ف\\s*${dash})(?:$|\\s|${dash}|\\D)`));
  if (saleTrail) {
    return {
      category: 'sale',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.sale.labelFa,
      refNumber: saleTrail[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }
  const saleCompact = cleaned.match(/^ف\s*(\d+)$/) || cleaned.match(/^(\d+)\s*ف$/);
  if (saleCompact) {
    return {
      category: 'sale',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.sale.labelFa,
      refNumber: saleCompact[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }

  const purLead = cleaned.match(new RegExp(`(?:${dash}\\s*خ\\s*${dash}?|خ\\s*${dash})\\s*(\\d+)`));
  if (purLead) {
    return {
      category: 'purchase',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.purchase.labelFa,
      refNumber: purLead[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }
  const purTrail = cleaned.match(new RegExp(`(\\d+)\\s*(?:${dash}\\s*خ|خ\\s*${dash})(?:$|\\s|${dash}|\\D)`));
  if (purTrail) {
    return {
      category: 'purchase',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.purchase.labelFa,
      refNumber: purTrail[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }
  const purCompact = cleaned.match(/^خ\s*(\d+)$/) || cleaned.match(/^(\d+)\s*خ$/);
  if (purCompact) {
    return {
      category: 'purchase',
      categoryLabelFa: SAMAN_REF_CATEGORY_META.purchase.labelFa,
      refNumber: purCompact[1] || null,
      rawRef: cleaned,
      patternKey,
      matchedBy: 'builtin_default',
    };
  }

  return {
    category: 'general',
    categoryLabelFa: SAMAN_REF_CATEGORY_META.general.labelFa,
    refNumber: extractFirstNumberFromRef(cleaned),
    rawRef: cleaned,
    patternKey,
    matchedBy: 'unmapped_default',
  };
}

export function classifySamanSanadRef(rawRef: unknown): SamanClassifiedRef {
  return classifySamanSanadRefWithRules(rawRef, null);
}

export interface SamanRawKolRow {
  code: string | number;
  gorooh?: string | number | null;
  name?: string | null;
  raw?: Record<string, unknown>;
}

export interface SamanRawMoinRow {
  kol: string | number;
  code: string | number;
  gorooh?: string | number | null;
  name?: string | null;
  raw?: Record<string, unknown>;
}

export interface SamanRawTafsiliLedgerRow {
  id: string | number;
  code?: string | number | null;
  name?: string | null;
  kol?: string | number | null;
  moin?: string | number | null;
  gorooh?: string | number | null;
  raw?: Record<string, unknown>;
}

export interface SamanRawPersonelRow {
  id: string | number;
  code?: string | number | null;
  fullName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  nationalCode?: string | null;
  mobile?: string | null;
  positionTitle?: string | null;
  department?: string | null;
  isActive?: boolean | number | string | null;
  raw?: Record<string, unknown>;
}

export interface SamanLedgerIngestPayload {
  installationId?: string;
  batchId: string;
  dateFormatHint?: SamanDateFormatHint;
  syncStartDate?: string | null;
  syncEndDate?: string | null;
  kol?: SamanRawKolRow[];
  moin?: SamanRawMoinRow[];
  tafsili?: SamanRawTafsiliLedgerRow[];
  personel?: SamanRawPersonelRow[];
  sanad?: SamanRawSanad[];
  radif?: SamanRawRadif[];
  checkpoint?: {
    entityType?: string;
    lastSanadCode?: string;
    lastRadifSerial?: string;
  };
}

export interface SamanLedgerIngestSummary {
  batchId: string;
  branchId: string;
  periodId: string;
  syncStartDate: string | null;
  syncEndDate?: string | null;
  kolUpserted: number;
  moinUpserted: number;
  tafsiliUpserted: number;
  personelUpserted: number;
  sanadUpserted: number;
  radifUpserted: number;
  radifSkippedBeforeStartDate: number;
  radifSkippedAfterEndDate?: number;
  receivedSanadCount?: number;
  receivedRadifCount?: number;
}

export interface SamanLedgerLineInput {
  radifSerial: string;
  rowOrder: number;
  radifId: string | null;
  accountTitle: string;
  goroohCode: string | null;
  kolCode: string | null;
  moinCode: string | null;
  tafsiliCode: string | null;
  sharh: string | null;
  qtyCount: number | null;
  unitRaw: string | null;
  rtypeRaw: string | null;
  sumRial: number;
  dateRaw: string | null;
  dateJalali: string | null;
}

export interface SamanLedgerDocumentLine extends SamanLedgerLineInput {
  debitRial: number;
  creditRial: number;
  sideSource:
    | 'negative_sum_credit'
    | 'positive_sum_debit'
    | 'rtype_credit_1'
    | 'rtype_debit_2'
    | 'order_fallback_debit'
    | 'order_fallback_credit';
}

export interface SamanDocumentBalanceResult {
  lines: SamanLedgerDocumentLine[];
  totalDebitRial: number;
  totalCreditRial: number;
  diffRial: number;
  isBalanced: boolean;
  balanceStatus: 'balanced' | 'error';
  balanceLabelFa: 'تراز' | 'خطا';
}

/**
 * Exact confirmed Saman accounting document line debit/credit rule:
 * - Negative `radif.sum` (`sum < 0`) => بستانکار with positive magnitude (`creditRial = Math.abs(sum)`, `debitRial = 0`)
 * - Non-negative `radif.sum`:
 *   - `Rtype === '1'` => بستانکار (`creditRial = sum`, `debitRial = 0`)
 *   - `Rtype === '2'` => بدهکار (`debitRial = sum`, `creditRial = 0`)
 *   - Any other `Rtype` (not 1 and not 2):
 *     - If the voucher uses signed amounts (contains at least one negative `radif.sum` line),
 *       non-negative rows represent بدهکار (`debitRial = sum`, `creditRial = 0`) so multi-row signed vouchers balance cleanly.
 *     - Otherwise (all lines non-negative), alternate by entry order in `radif`:
 *       1st non-1/2 row => بدهکار, 2nd => بستانکار, 3rd => بدهکار, 4th => بستانکار, ...
 * - A row can NEVER have both debit and credit simultaneously, and amounts are always positive.
 * - Display order: all بدهکار rows first, then all بستانکار rows (preserving relative entry order within each side).
 * - Document is balanced (`تراز`) iff `totalDebitRial === totalCreditRial` and `lines.length > 0`, else `خطا`.
 */
export function computeSamanDocumentLinesWithRtype(
  rawLines: SamanLedgerLineInput[]
): SamanDocumentBalanceResult {
  const ordered = [...rawLines].sort((a, b) => {
    if (a.rowOrder !== b.rowOrder) return a.rowOrder - b.rowOrder;
    const na = Number(a.radifSerial);
    const nb = Number(b.radifSerial);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return String(a.radifSerial).localeCompare(String(b.radifSerial));
  });

  const hasSignedAmounts = ordered.some((r) => {
    const v = Number.isFinite(Number(r.sumRial)) ? Math.round(Number(r.sumRial)) : 0;
    return v < 0;
  });

  let fallbackIndex = 0;
  let totalDebitRial = 0;
  let totalCreditRial = 0;

  const computed: Array<{ line: SamanLedgerDocumentLine; seq: number }> = ordered.map((row, seq) => {
    const rtypeNorm = normalizeDigitsToAscii(row.rtypeRaw).replace(/\.0+$/, '').trim();
    const rawAmount = Number.isFinite(Number(row.sumRial)) ? Math.round(Number(row.sumRial)) : 0;

    let debitRial = 0;
    let creditRial = 0;
    let sideSource: SamanLedgerDocumentLine['sideSource'];

    if (rawAmount < 0) {
      // Negative radif.sum always represents a credit line stored as positive magnitude
      debitRial = 0;
      creditRial = Math.abs(rawAmount);
      sideSource = 'negative_sum_credit';
    } else if (rtypeNorm === '1') {
      // Confirmed rule: Rtype=1 => بستانکار (Credit)
      debitRial = 0;
      creditRial = rawAmount;
      sideSource = 'rtype_credit_1';
    } else if (rtypeNorm === '2') {
      // Confirmed rule: Rtype=2 => بدهکار (Debit)
      debitRial = rawAmount;
      creditRial = 0;
      sideSource = 'rtype_debit_2';
    } else if (hasSignedAmounts) {
      // Signed voucher in Saman (+ = debit, - = credit): keep positive non-1/2 lines on debit side
      debitRial = rawAmount;
      creditRial = 0;
      sideSource = 'positive_sum_debit';
    } else {
      // Non-1/2 unsigned fallback: alternate debit, credit, debit, credit by radif entry order
      if (fallbackIndex % 2 === 0) {
        debitRial = rawAmount;
        creditRial = 0;
        sideSource = 'order_fallback_debit';
      } else {
        debitRial = 0;
        creditRial = rawAmount;
        sideSource = 'order_fallback_credit';
      }
      fallbackIndex += 1;
    }

    totalDebitRial += debitRial;
    totalCreditRial += creditRial;

    return {
      seq,
      line: {
        ...row,
        debitRial,
        creditRial,
        sideSource,
      },
    };
  });

  // Display order: Debit lines first, then Credit lines, then zero-amount lines (preserving original order within each group)
  const sideRank = (l: SamanLedgerDocumentLine): number => {
    if (l.debitRial > 0 && l.creditRial === 0) return 0;
    if (l.creditRial > 0 && l.debitRial === 0) return 1;
    return 2;
  };
  computed.sort((a, b) => {
    const ra = sideRank(a.line);
    const rb = sideRank(b.line);
    if (ra !== rb) return ra - rb;
    return a.seq - b.seq;
  });

  const lines = computed.map((c) => c.line);
  const diffRial = totalDebitRial - totalCreditRial;
  const isBalanced = lines.length > 0 && diffRial === 0;

  return {
    lines,
    totalDebitRial,
    totalCreditRial,
    diffRial,
    isBalanced,
    balanceStatus: isBalanced ? 'balanced' : 'error',
    balanceLabelFa: isBalanced ? 'تراز' : 'خطا',
  };
}

export interface SamanLedgerDocumentSummary {
  sanadCode: string;
  sanadNumber: string | null;
  temporaryRaw: string | null;
  isTemporary: boolean;
  statusLabelFa: 'دائم' | 'موقت';
  docDateJalali: string | null;
  docDateRaw: string | null;
  refRaw: string | null;
  refPatternKey?: string;
  refCategory: SamanRefCategory;
  refCategoryLabelFa: string;
  refNumber: string | null;
  lineCount: number;
  totalDebitRial: number;
  totalCreditRial: number;
  diffRial: number;
  isBalanced: boolean;
  balanceStatus: 'balanced' | 'error';
  balanceLabelFa: 'تراز' | 'خطا';
}

export interface SamanLedgerDocumentDetail extends SamanLedgerDocumentSummary {
  ref2: string | null;
  ref3: string | null;
  flags: string | null;
  lines: SamanLedgerDocumentLine[];
}

export interface SamanLedgerDocumentsDiagnostics {
  sourceTable: 'saman_raw_sanad';
  rawSanadCountInPeriod: number;
  rawSanadCountInBranch: number;
  otherPeriodsCount: number;
  temporaryByCategory?: Record<SamanRefCategory, number>;
  sampleUnmappedRefs?: string[];
  hintFa?: string | null;
}

export interface SamanLedgerDocumentsReportResponse {
  branchId: string;
  periodId: string;
  documents: SamanLedgerDocumentSummary[];
  pagination?: {
    page: number;
    pageSize: number;
    totalFiltered: number;
    totalPages: number;
  };
  counts: {
    totalPermanent: number;
    temporaryHiddenCount: number;
    balancedCount: number;
    unbalancedCount: number;
    byCategory: Record<SamanRefCategory, number>;
  };
  totals: {
    totalDebitRial: number;
    totalCreditRial: number;
  };
  diagnostics?: SamanLedgerDocumentsDiagnostics;
}

export interface SamanKolGroupMapping {
  id: string;
  branchId: string;
  samanKolCode: string;
  samanKolTitle: string | null;
  erpGroupAccountId: string;
  erpGroupCode?: string | null;
  erpGroupTitle?: string | null;
  transferStatus: 'mapped' | 'transferred';
  transferredAt: string | null;
  transferredBy: string | null;
  notes: string | null;
  updatedBy: string | null;
  updatedAt: string;
}

export interface SamanKolTransferPreview {
  samanKolCode: string;
  samanKolTitle: string;
  erpGroupAccountId: string;
  erpGroupCode: string;
  erpGroupTitle: string;
  kolAccount: { code: string; title: string; exists: boolean };
  moins: Array<{ code: string; title: string; moinCode: string; tafsiliCount: number; exists: boolean }>;
  tafsilis: Array<{ code: string; title: string; tafsiliId: string; moinCode: string; exists: boolean }>;
  counts: {
    newAccounts: number;
    existingAccounts: number;
    newSubledgers: number;
    existingSubledgers: number;
  };
}

export interface SamanAccountTreeTafsiliNode {
  tafsiliId: string;
  tafsiliCode: string | null;
  title: string;
  kolCode: string;
  moinCode: string;
  goroohCode: string | null;
}

export interface SamanAccountTreeMoinNode {
  kolCode: string;
  moinCode: string;
  title: string;
  goroohCode: string | null;
  tafsilis: SamanAccountTreeTafsiliNode[];
}

export interface SamanAccountTreeKolNode {
  kolCode: string;
  title: string;
  goroohCode: string | null;
  moins: SamanAccountTreeMoinNode[];
  tafsiliCount: number;
}

export interface SamanAccountTreeDiagnostics {
  sourceTable: 'saman_raw_tafsili';
  rawKolCount: number;
  rawMoinCount: number;
  rawTafsiliTotal: number;
  rawTafsiliWithCode: number;
  rawTafsiliMissingCode: number;
  hintFa?: string | null;
}

export interface SamanAccountTreeReportResponse {
  branchId: string;
  kols: SamanAccountTreeKolNode[];
  counts: {
    kolCount: number;
    moinCount: number;
    tafsiliCount: number;
  };
  diagnostics?: SamanAccountTreeDiagnostics;
}

export interface SamanPersonelRecord {
  personelId: string;
  personelCode: string | null;
  fullName: string;
  nationalCode: string | null;
  mobile: string | null;
  positionTitle: string | null;
  department: string | null;
  isActive: boolean | null;
  syncedAt: string;
  rawPayload?: Record<string, unknown> | null;
}

export interface SamanPersonelReportResponse {
  branchId: string;
  records: SamanPersonelRecord[];
  counts: {
    total: number;
    active: number;
    inactive: number;
  };
}

function compareAccountCode(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a.localeCompare(b, 'fa');
}

/**
 * Builds the 3-level Saman Chart of Accounts hierarchy:
 *   kol (کل) -> moin (معین) -> tafsili (تفصیلی)
 * Gracefully preserves any moin/tafsili whose parent kol/moin was missing from the parent table.
 */
export function buildSamanAccountTree(params: {
  kols: Array<{ kolCode: string; title: string; goroohCode?: string | null }>;
  moins: Array<{ kolCode: string; moinCode: string; title: string; goroohCode?: string | null }>;
  tafsilis: Array<{
    tafsiliId: string;
    tafsiliCode: string | null;
    title: string;
    kolCode: string | null;
    moinCode: string | null;
    goroohCode?: string | null;
  }>;
}): {
  kols: SamanAccountTreeKolNode[];
  counts: { kolCount: number; moinCount: number; tafsiliCount: number };
} {
  const kolMap = new Map<
    string,
    {
      kolCode: string;
      title: string;
      goroohCode: string | null;
      moinMap: Map<string, SamanAccountTreeMoinNode>;
    }
  >();

  const ensureKol = (kolCodeRaw: string | null | undefined, title?: string, goroohCode?: string | null) => {
    const kolCode = normalizeDigitsToAscii(kolCodeRaw).replace(/\.0+$/, '').trim() || 'نامشخص';
    let k = kolMap.get(kolCode);
    if (!k) {
      k = {
        kolCode,
        title: (title || '').trim() || (kolCode === 'نامشخص' ? 'بدون کد کل' : `کل ${kolCode}`),
        goroohCode: goroohCode ? normalizeDigitsToAscii(goroohCode).replace(/\.0+$/, '').trim() : null,
        moinMap: new Map(),
      };
      kolMap.set(kolCode, k);
    } else {
      if (title && title.trim() && (k.title === `کل ${kolCode}` || k.title === 'بدون کد کل')) {
        k.title = title.trim();
      }
      if (!k.goroohCode && goroohCode) {
        k.goroohCode = normalizeDigitsToAscii(goroohCode).replace(/\.0+$/, '').trim();
      }
    }
    return k;
  };

  const ensureMoin = (
    kolCodeRaw: string | null | undefined,
    moinCodeRaw: string | null | undefined,
    title?: string,
    goroohCode?: string | null
  ) => {
    const k = ensureKol(kolCodeRaw, undefined, goroohCode);
    const moinCode = normalizeDigitsToAscii(moinCodeRaw).replace(/\.0+$/, '').trim() || 'نامشخص';
    let m = k.moinMap.get(moinCode);
    if (!m) {
      m = {
        kolCode: k.kolCode,
        moinCode,
        title: (title || '').trim() || (moinCode === 'نامشخص' ? 'بدون کد معین' : `معین ${moinCode}`),
        goroohCode: goroohCode ? normalizeDigitsToAscii(goroohCode).replace(/\.0+$/, '').trim() : k.goroohCode,
        tafsilis: [],
      };
      k.moinMap.set(moinCode, m);
    } else if (title && title.trim() && (m.title === `معین ${moinCode}` || m.title === 'بدون کد معین')) {
      m.title = title.trim();
    }
    return m;
  };

  for (const k of params.kols) {
    ensureKol(k.kolCode, k.title, k.goroohCode);
  }
  for (const m of params.moins) {
    ensureMoin(m.kolCode, m.moinCode, m.title, m.goroohCode);
  }

  let tafsiliCount = 0;
  for (const t of params.tafsilis) {
    // Accept every real tafsili record (using tafsiliCode when populated, else tafsiliId).
    // Empty kol/moin nodes with zero attached tafsilis are still strictly pruned below.
    const cleanTafCode = normalizeDigitsToAscii(t.tafsiliCode).replace(/\.0+$/, '').trim();
    const cleanTafId = normalizeDigitsToAscii(t.tafsiliId).replace(/\.0+$/, '').trim();
    const effectiveCode = cleanTafCode || cleanTafId;
    if (!effectiveCode) continue;
    const m = ensureMoin(t.kolCode, t.moinCode, undefined, t.goroohCode);
    m.tafsilis.push({
      tafsiliId: cleanTafId || effectiveCode,
      tafsiliCode: cleanTafCode || null,
      title: (t.title || '').trim() || `تفصیلی ${effectiveCode}`,
      kolCode: m.kolCode,
      moinCode: m.moinCode,
      goroohCode: t.goroohCode ?? m.goroohCode,
    });
    tafsiliCount += 1;
  }

  let moinCount = 0;
  const kolNodes: SamanAccountTreeKolNode[] = Array.from(kolMap.values())
    .sort((a, b) => compareAccountCode(a.kolCode, b.kolCode))
    .map((k) => {
      // Prune any moin that has zero tafsili children
      const moins = Array.from(k.moinMap.values())
        .filter((m) => m.tafsilis.length > 0)
        .sort((a, b) => compareAccountCode(a.moinCode, b.moinCode))
        .map((m) => {
          m.tafsilis.sort((a, b) =>
            compareAccountCode(a.tafsiliCode || a.tafsiliId, b.tafsiliCode || b.tafsiliId)
          );
          return m;
        });
      moinCount += moins.length;
      const kTafCount = moins.reduce((acc, m) => acc + m.tafsilis.length, 0);
      return {
        kolCode: k.kolCode,
        title: k.title,
        goroohCode: k.goroohCode,
        moins,
        tafsiliCount: kTafCount,
      };
    })
    // Prune any kol that has zero tafsili children
    .filter((k) => k.tafsiliCount > 0);

  return {
    kols: kolNodes,
    counts: {
      kolCount: kolNodes.length,
      moinCount,
      tafsiliCount,
    },
  };
}

// ============================================================================
// UNIFIED SAMAN MAPPING, FINANCIAL REPORTS & LEDGER PRICE WORKSPACE
// ============================================================================

export type SamanKolRoleKey =
  | 'purchase_raw_material'
  | 'purchase_finished_product'
  | 'expense_payroll'
  | 'expense_other'
  | 'supplier'
  | 'customer'
  | 'sales_revenue'
  | 'bank'
  | 'cash';

export const SAMAN_KOL_ROLE_KEYS: readonly SamanKolRoleKey[] = [
  'purchase_raw_material',
  'purchase_finished_product',
  'expense_payroll',
  'expense_other',
  'supplier',
  'customer',
  'sales_revenue',
  'bank',
  'cash',
] as const;

export const SAMAN_KOL_ROLE_META: Record<
  SamanKolRoleKey,
  { labelFa: string; groupFa: string; descriptionFa: string }
> = {
  purchase_raw_material: {
    labelFa: 'خرید مستقیم — مواد اولیه',
    groupFa: 'خرید مستقیم',
    descriptionFa: 'سرفصل‌های کل خرید مواد اولیه (برای گزارش خرید و بروزرسانی قیمت مواد اولیه)',
  },
  purchase_finished_product: {
    labelFa: 'خرید مستقیم — محصول نهایی',
    groupFa: 'خرید مستقیم',
    descriptionFa: 'سرفصل‌های کل خرید کالای آماده/محصول نهایی (برای گزارش خرید و بروزرسانی قیمت محصول)',
  },
  expense_payroll: {
    labelFa: 'هزینه‌ها — حقوق و دستمزد',
    groupFa: 'هزینه‌ها',
    descriptionFa: 'سرفصل‌های کل هزینه حقوق، مزایا، بیمه و دستمزد',
  },
  expense_other: {
    labelFa: 'هزینه‌ها — سایر هزینه‌ها',
    groupFa: 'هزینه‌ها',
    descriptionFa: 'سرفصل‌های کل هزینه‌های عملیاتی، اداری، اجاره، حمل و سایر هزینه‌ها',
  },
  supplier: {
    labelFa: 'تأمین‌کنندگان',
    groupFa: 'طرف‌حساب‌ها',
    descriptionFa: 'حساب‌های پرداختنی و تأمین‌کنندگان (به‌عنوان طرف مقابل خرید و گزارش تأمین‌کنندگان)',
  },
  customer: {
    labelFa: 'مشتریان',
    groupFa: 'طرف‌حساب‌ها',
    descriptionFa: 'حساب‌های دریافتنی و مشتریان (به‌عنوان طرف مقابل فروش و گزارش مشتریان)',
  },
  sales_revenue: {
    labelFa: 'فروش و درآمد',
    groupFa: 'فروش',
    descriptionFa: 'سرفصل‌های کل درآمد فروش کالا و خدمات',
  },
  bank: {
    labelFa: 'بانک (دریافت و پرداخت)',
    groupFa: 'خزانه‌داری',
    descriptionFa: 'سرفصل‌های کل حساب‌های بانکی (بدهکار = دریافت، بستانکار = پرداخت)',
  },
  cash: {
    labelFa: 'صندوق (دریافت و پرداخت)',
    groupFa: 'خزانه‌داری',
    descriptionFa: 'سرفصل‌های کل صندوق و تنخواه (بدهکار = دریافت، بستانکار = پرداخت)',
  },
};

export interface SamanRefMappingRule {
  patternKey: string;
  docCategory: SamanRefCategory;
  labelFa?: string | null;
  updatedBy?: string | null;
  updatedAt?: string | null;
}

export interface SamanDiscoveredRefPattern {
  patternKey: string;
  docCount: number;
  sampleRefs: string[];
  effectiveCategory: SamanRefCategory;
  configuredCategory: SamanRefCategory | null;
  isConfigured: boolean;
}

export interface SamanRefMappingsResponse {
  branchId: string;
  periodId: string;
  rules: SamanRefMappingRule[];
  discoveredPatterns: SamanDiscoveredRefPattern[];
}

export interface SamanAvailableKolOption {
  kolCode: string;
  title: string;
  goroohCode: string | null;
}

export interface SamanKolRoleMappingsResponse {
  branchId: string;
  mappings: Record<SamanKolRoleKey, string[]>;
  availableKols: SamanAvailableKolOption[];
}

export type SamanUnifiedReportType =
  | 'purchases'
  | 'sales'
  | 'expenses'
  | 'suppliers'
  | 'customers'
  | 'bank'
  | 'cash';

export interface SamanUnifiedReportRow {
  radifSerial: string;
  sanadCode: string;
  sanadNumber: string | null;
  dateJalali: string | null;
  refRaw: string | null;
  refCategory: SamanRefCategory;
  refCategoryLabelFa: string;
  roleKey: SamanKolRoleKey;
  subCategoryFa: string;
  kolCode: string | null;
  moinCode: string | null;
  accountCode: string;
  accountTitle: string;
  counterpartyCode: string | null;
  counterpartyTitle: string | null;
  counterpartySource: 'mapped_role' | 'opposite_line' | 'none';
  quantity: number | null;
  unitRaw: string | null;
  unitPriceRial: number | null;
  debitRial: number;
  creditRial: number;
  amountRial: number;
  direction?: 'in' | 'out' | 'neutral';
  sharh: string | null;
}

export interface SamanUnifiedReportEntitySummary {
  accountCode: string;
  accountTitle: string;
  rowCount: number;
  totalDebitRial: number;
  totalCreditRial: number;
  netBalanceRial: number;
}

export interface SamanUnifiedReportResponse {
  branchId: string;
  periodId: string;
  reportType: SamanUnifiedReportType;
  configuredKolCodes: string[];
  needsMappingSetup: boolean;
  rows: SamanUnifiedReportRow[];
  entitySummaries: SamanUnifiedReportEntitySummary[];
  totals: {
    rowCount: number;
    docCount: number;
    totalDebitRial: number;
    totalCreditRial: number;
    totalAmountRial: number;
    totalInRial: number;
    totalOutRial: number;
    subBucketA: { labelFa: string; amountRial: number; rowCount: number };
    subBucketB: { labelFa: string; amountRial: number; rowCount: number };
  };
}

export interface SamanLedgerMatchCandidate {
  samanKind: 'raw_material' | 'finished_product';
  samanTafsiliId: string;
  samanTafsiliCode: string;
  samanTafsiliName: string;
  kolCode: string | null;
  rowCount: number;
  totalQuantity: number;
  totalAmountRial: number;
  lastDateJalali: string | null;
  lastUnitPriceRial: number | null;
  unitRaw: string | null;
  mappedErpType: 'item' | 'product' | null;
  mappedErpId: string | null;
  mappedErpName: string | null;
  mappedErpCode: string | null;
  mappingId: number | null;
}

export interface SamanLedgerPriceProposal {
  rowKey: string; // `${sanadCode}::${radifSerial}`
  sanadCode: string;
  radifSerial: string;
  samanKind: 'raw_material' | 'finished_product';
  erpTargetType: 'item' | 'product';
  erpTargetId: string;
  erpTargetName: string;
  erpAccountId: string;
  erpSupplyType?: 'produced' | 'resale' | 'repackaged' | null;
  linkedItemId?: string | null;
  currentErpPriceRial: number;
  currentErpPriceDate: string | null;
  proposedPriceRial: number;
  diffRial: number;
  diffPercent: number | null;
  jalaliDate: string | null;
  sanadRef: string | null;
  counterpartyCode: string | null;
  counterpartyTitle: string | null;
  quantity: number;
  amountRial: number;
  unitRaw: string | null;
  alreadyApproved: boolean;
  isOlderThanCurrent: boolean;
  warnings: string[];
  canAutoApproveCleanly: boolean;
}

export interface SamanLedgerPriceWorkspaceResponse {
  branchId: string;
  periodId: string;
  configuredPurchaseKols: {
    rawMaterial: string[];
    finishedProduct: string[];
  };
  needsMappingSetup: boolean;
  candidates: SamanLedgerMatchCandidate[];
  proposals: SamanLedgerPriceProposal[];
  summary: {
    totalCandidates: number;
    matchedCandidates: number;
    unmatchedCandidates: number;
    pendingProposals: number;
    alreadyApprovedCount: number;
  };
}

export interface SamanLedgerApprovePricesResult {
  approvedCount: number;
  historyRecordedCount: number;
  erpPricesUpdated: Array<{
    erpTargetType: 'item' | 'product';
    erpTargetId: string;
    erpTargetName: string;
    oldPriceRial: number;
    newPriceRial: number;
    purchaseDateJalali: string | null;
  }>;
  skipped: Array<{ rowKey: string; reason: string }>;
}


