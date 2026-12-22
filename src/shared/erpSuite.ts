/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared Contracts & Pure Calculation Engines for ERP Operations Suite (Phases 1-10):
 * - Configurable Atomic Document Numbering Series (10 distinct doc types)
 * - Official Purchase Invoices & Partial/Multi-Stage Goods Receipts with Unit Snapshots
 *   & Landed-Cost Allocation (Amount / Qty / Weight)
 * - FIFO Cost Layers, Outbound Allocations & Enhanced Kardex
 * - Real Production Orders & Execution (strictly separate from Daily Planning)
 *   + Previous-Day Sales-Based Production Draft Suggestions + Production GL Batches
 * - Counterparty (Customer & Supplier) Subledger & Control-Account Policies
 * - Daily Surplus / Returns / Waste Expandable Tree Report
 */

import { roundRial } from './accounting.ts';
import type {
  AccWasteSurplusEntry,
  InventoryMovementType,
  InventoryValuationMethod,
  VatItemStatus,
  WasteSurplusCategory,
} from './erpOperations.ts';
import { computeInvoiceLineVat } from './erpOperations.ts';

// ============================================================================
// 1. CONFIGURABLE ATOMIC DOCUMENT NUMBERING (Phase 2)
// ============================================================================

export type ErpDocumentType =
  | 'sale_invoice'
  | 'purchase_invoice'
  | 'purchase_receipt'
  | 'inventory_issue'
  | 'warehouse_transfer'
  | 'journal_voucher'
  | 'production_order'
  | 'production_receipt'
  | 'stock_count'
  | 'waste_surplus'
  | 'waste_sale_invoice'
  | 'expense_voucher'
  | 'online_order'
  | 'item_catalog'
  | 'product_catalog'
  | 'customer_profile'
  | 'supplier_profile'
  | 'customer_order'
  | 'daily_production_order'
  | 'procurement_order'
  | 'treasury_receipt'
  | 'treasury_payment'
  | 'treasury_barter'
  | 'treasury_barter_contract'
  | 'treasury_settlement'
  | 'treasury_shift_closeout'
  | 'treasury_cash_drawer'
  | 'treasury_cashier'
  | 'personnel_code'
  | 'personnel_settlement'
  | 'stock_count_audit';

export type ErpDocumentCategory = 'treasury' | 'accounting' | 'sales' | 'inventory_prod' | 'hr' | 'master';

export const ERP_DOCUMENT_CATEGORY_LABELS_FA: Record<ErpDocumentCategory, string> = {
  treasury: 'خزانه‌داری و صندوق',
  accounting: 'حسابداری و هزینه',
  sales: 'فروش و سفارشات',
  inventory_prod: 'انبار، خرید و تولید',
  hr: 'منابع انسانی و پرسنل',
  master: 'اطلاعات پایه و کدینگ',
};

export const ERP_DOCUMENT_TYPE_CATEGORY: Record<ErpDocumentType, ErpDocumentCategory> = {
  sale_invoice: 'sales',
  online_order: 'sales',
  customer_order: 'sales',
  purchase_invoice: 'inventory_prod',
  purchase_receipt: 'inventory_prod',
  procurement_order: 'inventory_prod',
  inventory_issue: 'inventory_prod',
  warehouse_transfer: 'inventory_prod',
  production_order: 'inventory_prod',
  production_receipt: 'inventory_prod',
  daily_production_order: 'inventory_prod',
  stock_count: 'inventory_prod',
  stock_count_audit: 'inventory_prod',
  waste_surplus: 'inventory_prod',
  waste_sale_invoice: 'inventory_prod',
  journal_voucher: 'accounting',
  expense_voucher: 'accounting',
  treasury_receipt: 'treasury',
  treasury_payment: 'treasury',
  treasury_barter: 'treasury',
  treasury_barter_contract: 'treasury',
  treasury_settlement: 'treasury',
  treasury_shift_closeout: 'treasury',
  treasury_cash_drawer: 'treasury',
  treasury_cashier: 'treasury',
  personnel_code: 'hr',
  personnel_settlement: 'hr',
  item_catalog: 'master',
  product_catalog: 'master',
  customer_profile: 'master',
  supplier_profile: 'master',
};

export const ERP_DOCUMENT_TYPE_LABELS_FA: Record<ErpDocumentType, string> = {
  sale_invoice: 'فاکتور فروش (POS / سپیدار / فروشگاه)',
  online_order: 'سفارش فروشگاه آنلاین',
  purchase_invoice: 'فاکتور خرید',
  purchase_receipt: 'رسید انبار (خرید)',
  inventory_issue: 'حواله خروج انبار',
  warehouse_transfer: 'انتقال بین انبارها',
  journal_voucher: 'سند حسابداری',
  production_order: 'سفارش تولید واقعی',
  production_receipt: 'رسید تولید (محصول نهایی)',
  daily_production_order: 'سفارش تولید روزانه بخش‌ها',
  stock_count: 'سند تعدیل انبارگردانی',
  waste_surplus: 'ضایعات، مازاد و برگشتی',
  waste_sale_invoice: 'فاکتور فروش ضایعات',
  expense_voucher: 'سند هزینه عملیاتی',
  item_catalog: 'کد کالا و مواد اولیه',
  product_catalog: 'کد محصولات فروش',
  customer_profile: 'کد مشتریان',
  supplier_profile: 'کد تأمین‌کنندگان',
  customer_order: 'سفارش تولید مشتری',
  procurement_order: 'سفارش تدارکات و خرید',
  treasury_receipt: 'سند دریافت خزانه‌داری',
  treasury_payment: 'سند پرداخت خزانه‌داری',
  treasury_barter: 'سند تهاتر خزانه‌داری',
  treasury_barter_contract: 'قرارداد تهاتر خزانه‌داری',
  treasury_settlement: 'سند تسویه حساب طرف‌های حساب',
  treasury_shift_closeout: 'برگه بستن شیفت صندوق‌دار',
  treasury_cash_drawer: 'کد صندوق خزانه‌داری',
  treasury_cashier: 'کد صندوق‌دار خزانه‌داری',
  personnel_code: 'کد پرسنلی کارکنان',
  personnel_settlement: 'سند تسویه حساب پرسنل',
  stock_count_audit: 'برگه انبارگردانی دوره‌ای',
};

export const ERP_DOCUMENT_STORAGE_KIND: Record<ErpDocumentType, 'server' | 'client'> = {
  sale_invoice: 'server',
  online_order: 'server',
  purchase_invoice: 'server',
  purchase_receipt: 'server',
  inventory_issue: 'server',
  warehouse_transfer: 'server',
  journal_voucher: 'server',
  production_order: 'server',
  production_receipt: 'server',
  stock_count: 'server',
  waste_surplus: 'server',
  waste_sale_invoice: 'server',
  expense_voucher: 'server',
  item_catalog: 'client',
  product_catalog: 'client',
  customer_profile: 'client',
  supplier_profile: 'client',
  customer_order: 'client',
  daily_production_order: 'client',
  procurement_order: 'client',
  treasury_receipt: 'client',
  treasury_payment: 'client',
  treasury_barter: 'client',
  treasury_barter_contract: 'client',
  treasury_settlement: 'client',
  treasury_shift_closeout: 'client',
  treasury_cash_drawer: 'client',
  treasury_cashier: 'client',
  personnel_code: 'client',
  personnel_settlement: 'client',
  stock_count_audit: 'client',
};

export const DEFAULT_DOC_SEQUENCE_CONFIGS: Record<
  ErpDocumentType,
  { prefix: string; separator: string; padLength: number; startNumber: number; scopeMode: 'branch_period' | 'branch_global' }
> = {
  sale_invoice: { prefix: 'POS', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  online_order: { prefix: 'ONL', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_global' },
  purchase_invoice: { prefix: 'PI', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  purchase_receipt: { prefix: 'GRN', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  inventory_issue: { prefix: 'ISS', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  warehouse_transfer: { prefix: 'TRF', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  journal_voucher: { prefix: 'JV', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  production_order: { prefix: 'PRD', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  production_receipt: { prefix: 'PRC', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  daily_production_order: { prefix: 'DPO', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  stock_count: { prefix: 'STK', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  waste_surplus: { prefix: 'WSP', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  waste_sale_invoice: { prefix: 'WSL', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  expense_voucher: { prefix: 'EXP', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  item_catalog: { prefix: 'ITM', separator: '-', padLength: 4, startNumber: 1, scopeMode: 'branch_global' },
  product_catalog: { prefix: 'PRO', separator: '-', padLength: 4, startNumber: 1, scopeMode: 'branch_global' },
  customer_profile: { prefix: 'CUS', separator: '-', padLength: 4, startNumber: 1, scopeMode: 'branch_global' },
  supplier_profile: { prefix: 'SUP', separator: '-', padLength: 4, startNumber: 1, scopeMode: 'branch_global' },
  customer_order: { prefix: 'ORD', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  procurement_order: { prefix: 'PO', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  treasury_receipt: { prefix: 'RCV', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  treasury_payment: { prefix: 'PAY', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  treasury_barter: { prefix: 'BTR', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  treasury_barter_contract: { prefix: 'CTR', separator: '-', padLength: 4, startNumber: 1, scopeMode: 'branch_period' },
  treasury_settlement: { prefix: 'SET', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  treasury_shift_closeout: { prefix: 'CLS', separator: '-', padLength: 5, startNumber: 1, scopeMode: 'branch_period' },
  treasury_cash_drawer: { prefix: 'CSH', separator: '-', padLength: 3, startNumber: 1, scopeMode: 'branch_global' },
  treasury_cashier: { prefix: 'CSHR', separator: '-', padLength: 3, startNumber: 1, scopeMode: 'branch_global' },
  personnel_code: { prefix: 'EMP', separator: '-', padLength: 4, startNumber: 1, scopeMode: 'branch_global' },
  personnel_settlement: { prefix: 'PSET', separator: '-', padLength: 4, startNumber: 1, scopeMode: 'branch_period' },
  stock_count_audit: { prefix: 'AUD', separator: '-', padLength: 4, startNumber: 1, scopeMode: 'branch_period' },
};

export interface ErpDocSequenceConfig {
  branchId: string;
  periodId: string;
  docType: ErpDocumentType;
  prefix: string;
  separator: string;
  padLength: number;
  startNumber: number;
  scopeMode: 'branch_period' | 'branch_global';
  lastValue: number;
  nextPreview: string;
  updatedBy: string;
  updatedAt: string;
}

export interface ErpResequenceSample {
  id: string;
  oldNo: string;
  newNo: string;
  date?: string;
}

export interface ErpResequenceResult {
  docType: ErpDocumentType;
  dryRun: boolean;
  affectedCount: number;
  cascadedRefsCount: number;
  newLastValue: number;
  previewSamples: ErpResequenceSample[];
  cascadedTargets: string[];
}

function getCurrentJalaliYearEn(): string {
  try {
    const raw = new Intl.DateTimeFormat('en-US-u-ca-persian', { year: 'numeric' }).format(new Date());
    const digits = raw.replace(/[^0-9]/g, '');
    if (digits.length === 4) return digits;
  } catch {
    // fallback below
  }
  return '1405';
}

export function formatDocumentNumber(params: {
  prefix: string;
  separator?: string;
  padLength: number;
  sequenceNumber: number;
  jalaliYear?: string;
}): string {
  const year = params.jalaliYear || getCurrentJalaliYearEn();
  const rawPrefix = String(params.prefix || 'DOC').trim().toUpperCase();
  const prefix = rawPrefix.replace(/\{YEAR\}/gi, year);
  const sep = params.separator ?? '-';
  const pad = Math.min(12, Math.max(1, Math.round(params.padLength || 5)));
  const num = Math.max(1, Math.floor(params.sequenceNumber || 1));
  return `${prefix}${sep}${String(num).padStart(pad, '0')}`;
}

// ============================================================================
// 1b. CHART OF ACCOUNTS (گروه / کل / معین / تفصیلی) NUMBERING ENGINE
// ============================================================================

export type CoaLevelNumberingMode = 'hierarchical' | 'independent';

export interface CoaAccountLevelRule {
  mode: CoaLevelNumberingMode;
  prefix: string;
  separator: string;
  padLength: number;
  startNumber: number;
  step: number;
}

export interface CoaSubledgerTypeRule {
  prefix: string;
  separator: string;
  padLength: number;
  startNumber: number;
  step: number;
}

export type CoaSubledgerKey =
  | 'customer'
  | 'supplier'
  | 'bank'
  | 'cash'
  | 'pos'
  | 'warehouse'
  | 'personnel'
  | 'cost_center'
  | 'shareholder'
  | 'item'
  | 'other';

export interface CoaSubledgerNumberingConfig {
  strategy: 'unified' | 'per_type';
  unified: CoaSubledgerTypeRule;
  byType: Record<CoaSubledgerKey, CoaSubledgerTypeRule>;
}

export interface ErpCoaNumberingConfig {
  branchId: string;
  enforceAutoCode: boolean;
  group: CoaAccountLevelRule;
  kol: CoaAccountLevelRule;
  moin: CoaAccountLevelRule;
  tafsiliAccount: CoaAccountLevelRule;
  subledger: CoaSubledgerNumberingConfig;
  updatedBy: string;
  updatedAt: string;
}

export type CoaResequenceTarget = 'kol' | 'moin' | 'tafsili_account' | 'subledger' | 'all_coa';

export interface CoaResequenceSample {
  id: string;
  kind: 'account' | 'subledger';
  levelLabel: string;
  title: string;
  oldCode: string;
  newCode: string;
}

export interface CoaResequenceResult {
  target: CoaResequenceTarget;
  dryRun: boolean;
  affectedCount: number;
  skippedProtectedCount: number;
  cascadedRefsCount: number;
  cascadedTargets: string[];
  previewSamples: CoaResequenceSample[];
}

export const COA_SUBLEDGER_KEYS: CoaSubledgerKey[] = [
  'customer',
  'supplier',
  'bank',
  'cash',
  'pos',
  'warehouse',
  'personnel',
  'cost_center',
  'shareholder',
  'item',
  'other',
];

export const DEFAULT_COA_SUBLEDGER_BY_TYPE: Record<CoaSubledgerKey, CoaSubledgerTypeRule> = {
  customer: { prefix: 'CUS', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  supplier: { prefix: 'SUP', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  bank: { prefix: 'BNK', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  cash: { prefix: 'CSH', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  pos: { prefix: 'POS', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  warehouse: { prefix: 'WH', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  personnel: { prefix: 'EMP', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  cost_center: { prefix: 'CC', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  shareholder: { prefix: 'SHR', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  item: { prefix: 'ITM', separator: '-', padLength: 4, startNumber: 1, step: 1 },
  other: { prefix: 'TAF', separator: '-', padLength: 4, startNumber: 1, step: 1 },
};

export function createDefaultCoaNumberingConfig(branchId: string): ErpCoaNumberingConfig {
  const byType = {} as Record<CoaSubledgerKey, CoaSubledgerTypeRule>;
  for (const key of COA_SUBLEDGER_KEYS) {
    byType[key] = { ...DEFAULT_COA_SUBLEDGER_BY_TYPE[key] };
  }
  return {
    branchId,
    enforceAutoCode: false,
    group: { mode: 'independent', prefix: '', separator: '', padLength: 1, startNumber: 1, step: 1 },
    kol: { mode: 'hierarchical', prefix: '', separator: '', padLength: 1, startNumber: 1, step: 1 },
    moin: { mode: 'hierarchical', prefix: '', separator: '', padLength: 2, startNumber: 1, step: 1 },
    tafsiliAccount: { mode: 'hierarchical', prefix: '', separator: '', padLength: 2, startNumber: 1, step: 1 },
    subledger: {
      strategy: 'per_type',
      unified: { prefix: '', separator: '', padLength: 5, startNumber: 10001, step: 1 },
      byType,
    },
    updatedBy: 'system',
    updatedAt: new Date(0).toISOString(),
  };
}

function sanitizeCoaPrefix(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .slice(0, 16)
    .replace(/[^A-Za-z0-9\u0600-\u06FF_-]/g, '');
}

function sanitizeCoaSeparator(raw: unknown): string {
  const s = String(raw ?? '').slice(0, 2);
  return s.replace(/[^\-/.:_]/g, '');
}

function sanitizeCoaRule(
  raw: Partial<CoaAccountLevelRule> | undefined,
  fallback: CoaAccountLevelRule,
  allowHierarchical: boolean
): CoaAccountLevelRule {
  const mode: CoaLevelNumberingMode =
    allowHierarchical && raw?.mode === 'hierarchical'
      ? 'hierarchical'
      : raw?.mode === 'independent'
      ? 'independent'
      : allowHierarchical
      ? fallback.mode
      : 'independent';
  return {
    mode,
    prefix: raw?.prefix !== undefined ? sanitizeCoaPrefix(raw.prefix) : fallback.prefix,
    separator: raw?.separator !== undefined ? sanitizeCoaSeparator(raw.separator) : fallback.separator,
    padLength: Math.min(8, Math.max(1, Math.round(Number(raw?.padLength ?? fallback.padLength) || fallback.padLength))),
    startNumber: Math.max(1, Math.floor(Number(raw?.startNumber ?? fallback.startNumber) || fallback.startNumber)),
    step: Math.min(1000, Math.max(1, Math.floor(Number(raw?.step ?? fallback.step) || fallback.step))),
  };
}

function sanitizeSubledgerRule(
  raw: Partial<CoaSubledgerTypeRule> | undefined,
  fallback: CoaSubledgerTypeRule
): CoaSubledgerTypeRule {
  return {
    prefix: raw?.prefix !== undefined ? sanitizeCoaPrefix(raw.prefix) : fallback.prefix,
    separator: raw?.separator !== undefined ? sanitizeCoaSeparator(raw.separator) : fallback.separator,
    padLength: Math.min(10, Math.max(1, Math.round(Number(raw?.padLength ?? fallback.padLength) || fallback.padLength))),
    startNumber: Math.max(1, Math.floor(Number(raw?.startNumber ?? fallback.startNumber) || fallback.startNumber)),
    step: Math.min(1000, Math.max(1, Math.floor(Number(raw?.step ?? fallback.step) || fallback.step))),
  };
}

export function normalizeCoaNumberingConfig(
  raw: Partial<ErpCoaNumberingConfig> | null | undefined,
  branchId: string
): ErpCoaNumberingConfig {
  const def = createDefaultCoaNumberingConfig(branchId);
  if (!raw || typeof raw !== 'object') return def;

  const byType = {} as Record<CoaSubledgerKey, CoaSubledgerTypeRule>;
  const rawByType = (raw.subledger?.byType || {}) as Partial<Record<CoaSubledgerKey, Partial<CoaSubledgerTypeRule>>>;
  for (const key of COA_SUBLEDGER_KEYS) {
    byType[key] = sanitizeSubledgerRule(rawByType[key], def.subledger.byType[key]);
  }

  return {
    branchId,
    enforceAutoCode: Boolean(raw.enforceAutoCode),
    group: sanitizeCoaRule(raw.group, def.group, false),
    kol: sanitizeCoaRule(raw.kol, def.kol, true),
    moin: sanitizeCoaRule(raw.moin, def.moin, true),
    tafsiliAccount: sanitizeCoaRule(raw.tafsiliAccount, def.tafsiliAccount, true),
    subledger: {
      strategy: raw.subledger?.strategy === 'unified' ? 'unified' : 'per_type',
      unified: sanitizeSubledgerRule(raw.subledger?.unified, def.subledger.unified),
      byType,
    },
    updatedBy: typeof raw.updatedBy === 'string' && raw.updatedBy.trim() ? raw.updatedBy.trim() : def.updatedBy,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.trim() ? raw.updatedAt.trim() : def.updatedAt,
  };
}

function normalizeAsciiDigits(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

export function getCoaRuleForLevel(
  config: ErpCoaNumberingConfig,
  level: 1 | 2 | 3 | 4
): CoaAccountLevelRule {
  if (level === 1) return config.group;
  if (level === 2) return config.kol;
  if (level === 3) return config.moin;
  return config.tafsiliAccount;
}

export function formatCoaAccountCode(
  rule: CoaAccountLevelRule,
  sequenceNumber: number,
  parentCode?: string | null
): string {
  const numStr = String(Math.max(1, Math.floor(sequenceNumber))).padStart(
    Math.min(8, Math.max(1, Math.round(rule.padLength || 1))),
    '0'
  );
  const sep = rule.separator || '';
  const prefix = rule.prefix || '';
  const cleanParent = normalizeAsciiDigits(parentCode || '');

  if (rule.mode === 'hierarchical' && cleanParent) {
    const parts: string[] = [cleanParent];
    if (prefix) parts.push(prefix);
    parts.push(numStr);
    return parts.join(sep);
  }
  if (prefix) {
    return `${prefix}${sep}${numStr}`;
  }
  return numStr;
}

export function suggestNextCoaAccountCode(
  config: ErpCoaNumberingConfig,
  level: 1 | 2 | 3 | 4,
  existingAccounts: Array<{ id: string; code: string; level: number; parentId?: string | null }>,
  parentAccount?: { id: string; code: string } | null
): string {
  const rule = getCoaRuleForLevel(config, level);
  const allCodes = new Set(existingAccounts.map((a) => normalizeAsciiDigits(a.code)));
  const parentCode = parentAccount ? normalizeAsciiDigits(parentAccount.code) : '';
  const sep = rule.separator || '';
  const prefix = rule.prefix || '';

  const expectedLead =
    rule.mode === 'hierarchical' && parentCode
      ? prefix
        ? `${parentCode}${sep}${prefix}${sep}`
        : `${parentCode}${sep}`
      : prefix
      ? `${prefix}${sep}`
      : '';

  const siblings = existingAccounts.filter((a) => {
    if (a.level !== level) return false;
    if (rule.mode === 'hierarchical' && parentAccount) {
      return a.parentId === parentAccount.id;
    }
    return true;
  });

  let maxNum = 0;
  for (const s of siblings) {
    const norm = normalizeAsciiDigits(s.code);
    let tail = norm;
    if (expectedLead) {
      if (!norm.startsWith(expectedLead)) continue;
      tail = norm.slice(expectedLead.length);
    }
    if (/^\d+$/.test(tail)) {
      const parsed = Number.parseInt(tail, 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }

  let candidateSeq = maxNum >= rule.startNumber ? maxNum + rule.step : rule.startNumber;
  for (let guard = 0; guard < 10000; guard++) {
    const candidate = formatCoaAccountCode(rule, candidateSeq, parentCode);
    if (!allCodes.has(candidate)) {
      return candidate;
    }
    candidateSeq += rule.step;
  }
  return formatCoaAccountCode(rule, candidateSeq, parentCode);
}

export function getEffectiveSubledgerRule(
  config: ErpCoaNumberingConfig,
  subledgerType: string
): CoaSubledgerTypeRule {
  if (config.subledger.strategy === 'unified') {
    return config.subledger.unified;
  }
  const key = (COA_SUBLEDGER_KEYS.includes(subledgerType as CoaSubledgerKey)
    ? subledgerType
    : 'other') as CoaSubledgerKey;
  return config.subledger.byType[key] || DEFAULT_COA_SUBLEDGER_BY_TYPE[key];
}

export function formatCoaSubledgerCode(
  rule: CoaSubledgerTypeRule,
  sequenceNumber: number
): string {
  const numStr = String(Math.max(1, Math.floor(sequenceNumber))).padStart(
    Math.min(10, Math.max(1, Math.round(rule.padLength || 4))),
    '0'
  );
  const prefix = rule.prefix || '';
  const sep = prefix ? rule.separator || '' : '';
  return prefix ? `${prefix}${sep}${numStr}` : numStr;
}

export function suggestNextCoaSubledgerCode(
  config: ErpCoaNumberingConfig,
  subledgerType: string,
  existingSubledgers: Array<{ code: string; subledgerType?: string }>
): string {
  const rule = getEffectiveSubledgerRule(config, subledgerType);
  const allCodes = new Set(existingSubledgers.map((s) => normalizeAsciiDigits(s.code)));
  const prefix = rule.prefix || '';
  const sep = prefix ? rule.separator || '' : '';
  const expectedLead = prefix ? `${prefix}${sep}` : '';

  const scoped =
    config.subledger.strategy === 'unified'
      ? existingSubledgers
      : existingSubledgers.filter((s) => !s.subledgerType || s.subledgerType === subledgerType);

  let maxNum = 0;
  for (const s of scoped) {
    const norm = normalizeAsciiDigits(s.code);
    let tail = norm;
    if (expectedLead) {
      if (!norm.startsWith(expectedLead)) continue;
      tail = norm.slice(expectedLead.length);
    }
    if (/^\d+$/.test(tail)) {
      const parsed = Number.parseInt(tail, 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }

  let candidateSeq = maxNum >= rule.startNumber ? maxNum + rule.step : rule.startNumber;
  for (let guard = 0; guard < 20000; guard++) {
    const candidate = formatCoaSubledgerCode(rule, candidateSeq);
    if (!allCodes.has(candidate)) {
      return candidate;
    }
    candidateSeq += rule.step;
  }
  return formatCoaSubledgerCode(rule, candidateSeq);
}

export function buildCoaSampleChain(config: ErpCoaNumberingConfig): {
  group: string;
  kol: string;
  moin: string;
  tafsiliAccount: string;
  subledgerSample: string;
} {
  const group = formatCoaAccountCode(config.group, config.group.startNumber, null);
  const kol = formatCoaAccountCode(config.kol, config.kol.startNumber, group);
  const moin = formatCoaAccountCode(config.moin, config.moin.startNumber, kol);
  const tafsiliAccount = formatCoaAccountCode(config.tafsiliAccount, config.tafsiliAccount.startNumber, moin);
  const subRule = getEffectiveSubledgerRule(config, 'customer');
  const subledgerSample = formatCoaSubledgerCode(subRule, subRule.startNumber);
  return { group, kol, moin, tafsiliAccount, subledgerSample };
}

// ============================================================================
// 2. PURCHASE INVOICES & PHYSICAL GOODS RECEIPTS (Phase 1)
// ============================================================================

export type PurchaseUnitMode = 'main' | 'purchase';
export type PurchaseWorkflowMode = 'combined' | 'invoice_only' | 'from_receipts';
export type PurchaseAncillaryAllocationBasis = 'amount' | 'qty' | 'weight';

export interface PurchaseAncillaryCostLine {
  id: string;
  title: string;
  amountRial: number;
  allocatableToInventory: boolean;
  accountId?: string | null;
  note?: string | null;
}

export const GENERAL_WAREHOUSE_ID = '0';
export const GENERAL_WAREHOUSE_CODE = '0';
export const GENERAL_WAREHOUSE_NAME = 'انبار عمومی';

export function isGeneralWarehouse(wh?: { id?: string; code?: string; name?: string } | null): boolean {
  if (!wh) return false;
  return (
    String(wh.code ?? '').trim() === GENERAL_WAREHOUSE_CODE ||
    String(wh.id ?? '').trim() === GENERAL_WAREHOUSE_ID ||
    String(wh.name ?? '').trim() === GENERAL_WAREHOUSE_NAME
  );
}

export function resolveItemWarehouseRef(
  itemWarehouseValue: string | undefined | null,
  warehouses?: Array<{ id: string; name: string; code?: string }>
): { warehouseId: string; warehouseName: string } {
  const raw = String(itemWarehouseValue || '').trim();
  if (raw) {
    if (Array.isArray(warehouses) && warehouses.length > 0) {
      const matched = warehouses.find(
        (w) =>
          w.id === raw ||
          String(w.code || '').trim() === raw ||
          String(w.name || '').trim() === raw
      );
      if (matched) {
        return {
          warehouseId: String(matched.id || matched.code || GENERAL_WAREHOUSE_ID),
          warehouseName: matched.name || GENERAL_WAREHOUSE_NAME,
        };
      }
    }
    return { warehouseId: raw, warehouseName: raw };
  }
  return {
    warehouseId: GENERAL_WAREHOUSE_ID,
    warehouseName: GENERAL_WAREHOUSE_NAME,
  };
}

export function ensureGeneralWarehouseInList<
  T extends { id: string; periodId?: string; name: string; code?: string; location?: string; isActive?: boolean }
>(warehouses: T[] | undefined, periodId: string): T[] {
  const list = Array.isArray(warehouses) ? warehouses : [];
  const hasGeneral = list.some((w) => isGeneralWarehouse(w));
  if (hasGeneral) return list;
  const general = {
    id: GENERAL_WAREHOUSE_ID,
    periodId,
    name: GENERAL_WAREHOUSE_NAME,
    code: GENERAL_WAREHOUSE_CODE,
    location: 'پیش‌فرض سیستمی (کالاهای بدون انبار مشخص)',
    isActive: true,
  } as T;
  return [general, ...list];
}

export interface PurchaseInvoiceLineInput {
  lineId: string;
  itemKind?: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  warehouseId?: string;
  warehouseName?: string;
  unitMode: PurchaseUnitMode;
  enteredUnit: string;
  enteredQty: number;
  conversionFactor: number; // baseQty = enteredQty * conversionFactor (for main unit = 1)
  baseUnit: string;
  unitPriceRial: number; // Rial per enteredUnit
  lineDiscountRial?: number;
  weightKg?: number;
  vatStatus: VatItemStatus;
  specialRatePercent?: number | null;
  customVatAmountRial?: number | null;
  isCreditableInput?: boolean;
  description?: string;
}

export interface PurchaseInvoiceLineSnapshot {
  lineId: string;
  itemKind: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  unitMode: PurchaseUnitMode;
  enteredUnit: string;
  enteredQty: number;
  conversionFactor: number;
  baseUnit: string;
  baseQty: number;
  receivedBaseQty: number;
  unitPriceRial: number; // immutable snapshot: price per enteredUnit
  baseUnitNetPriceRial: number; // price per baseUnit before landed cost
  landedBaseUnitCostRial: number; // exact inventory unit cost per baseUnit (includes non-creditable VAT + allocatable freight, excludes creditable VAT)
  lineGrossRial: number;
  lineDiscountRial: number;
  netBeforeTaxRial: number;
  vatStatus: VatItemStatus;
  vatRatePercent: number | null;
  taxableBaseRial: number;
  exemptBaseRial: number;
  vatAmountRial: number;
  isCreditableInput: boolean;
  creditableVatRial: number;
  nonCreditableVatRial: number;
  allocatedAncillaryRial: number;
  inventoryLineCostRial: number;
  linePayableTotalRial: number;
  weightKg: number;
  warehouseId?: string;
  warehouseName?: string;
  description: string;
}

export interface PurchaseInvoiceCalcResult {
  lines: PurchaseInvoiceLineSnapshot[];
  grossTotalRial: number;
  discountTotalRial: number;
  taxableTotalRial: number;
  exemptTotalRial: number;
  creditableVatRial: number;
  nonCreditableVatRial: number;
  ancillaryTotalRial: number;
  allocatableAncillaryRial: number;
  nonAllocatableAncillaryRial: number;
  netPayableRial: number;
  inventoryCostTotalRial: number;
  autoSummary: string;
  blockers: string[];
}

export function roundQtyPrecision(val: number, decimals = 4): number {
  const factor = Math.pow(10, decimals);
  return Math.round((Number(val) + Number.EPSILON) * factor) / factor;
}

/**
 * Pure single-source-of-truth calculator for Purchase Invoices (shared by UI preview & Server).
 * Guarantees:
 * - Blocks qty <= 0, conversionFactor <= 0, negative price/discount
 * - Stores immutable enteredUnit / enteredQty / conversionFactor / baseUnit / baseQty snapshot
 * - Excludes creditable VAT from inventory cost; includes non-creditable VAT & allocatable ancillary cost
 * - Allocates ancillary cost using Largest-Remainder integer Rial rounding by amount/qty/weight
 */
export function calculatePurchaseInvoiceLines(params: {
  lines: PurchaseInvoiceLineInput[];
  ancillaryCosts?: PurchaseAncillaryCostLine[];
  ancillaryAllocationBasis?: PurchaseAncillaryAllocationBasis;
  periodVatApproved: boolean;
  periodVatRatePercent: number | null;
  hasPurchaseVatAccount: boolean;
}): PurchaseInvoiceCalcResult {
  const blockers: string[] = [];
  const basis: PurchaseAncillaryAllocationBasis = params.ancillaryAllocationBasis || 'amount';

  const ancillaryList = (params.ancillaryCosts || []).map((a) => ({
    ...a,
    amountRial: Math.max(0, roundRial(a.amountRial || 0)),
  }));
  const ancillaryTotalRial = ancillaryList.reduce((s, a) => s + a.amountRial, 0);
  const allocatableAncillaryRial = ancillaryList
    .filter((a) => a.allocatableToInventory !== false)
    .reduce((s, a) => s + a.amountRial, 0);
  const nonAllocatableAncillaryRial = ancillaryTotalRial - allocatableAncillaryRial;

  if (!params.lines || params.lines.length === 0) {
    blockers.push('فاکتور خرید باید حداقل یک ردیف کالا داشته باشد.');
  }

  const preLines = (params.lines || []).map((ln, idx) => {
    const label = ln.itemName || ln.itemCode || `ردیف ${idx + 1}`;
    const enteredQty = roundQtyPrecision(Number(ln.enteredQty || 0), 4);
    const factor = ln.unitMode === 'main' ? 1 : roundQtyPrecision(Number(ln.conversionFactor || 0), 6);
    const unitPrice = roundRial(Number(ln.unitPriceRial || 0));
    const lineDiscount = Math.max(0, roundRial(Number(ln.lineDiscountRial || 0)));

    if (!ln.itemId) blockers.push(`${label}: انتخاب کالا الزامی است.`);
    if (!(enteredQty > 0)) blockers.push(`${label}: مقدار باید بزرگ‌تر از صفر باشد.`);
    if (!(factor > 0)) blockers.push(`${label}: ضریب تبدیل واحد خرید باید بزرگ‌تر از صفر باشد.`);
    if (unitPrice < 0) blockers.push(`${label}: قیمت واحد نمی‌تواند منفی باشد.`);

    const baseQty = roundQtyPrecision(enteredQty * Math.max(0, factor), 4);
    const lineGrossRial = roundRial(enteredQty * Math.max(0, unitPrice));
    const cappedDiscount = Math.min(lineGrossRial, lineDiscount);

    const vat = computeInvoiceLineVat({
      grossAmount: lineGrossRial,
      discountAmount: cappedDiscount,
      vatStatus: ln.vatStatus,
      specialRatePercent: ln.specialRatePercent,
      isCreditableInput: ln.isCreditableInput !== false,
      periodVatApproved: params.periodVatApproved,
      periodVatRatePercent: params.periodVatRatePercent,
      hasRequiredVatAccount: params.hasPurchaseVatAccount,
    });
    if (vat.blockReason) {
      blockers.push(`${label}: ${vat.blockReason}`);
    }

    const hasCustomVat =
      ln.vatStatus !== 'exempt' &&
      ln.customVatAmountRial !== undefined &&
      ln.customVatAmountRial !== null &&
      Number.isFinite(Number(ln.customVatAmountRial)) &&
      Number(ln.customVatAmountRial) >= 0;
    const finalVatAmount = hasCustomVat ? roundRial(Number(ln.customVatAmountRial)) : vat.vatAmount;
    const effectiveVat = hasCustomVat
      ? {
          ...vat,
          vatAmount: finalVatAmount,
          lineTotalWithTax: vat.netBeforeTax + finalVatAmount,
        }
      : vat;

    const creditableVatRial = effectiveVat.isCreditableInput ? effectiveVat.vatAmount : 0;
    const nonCreditableVatRial = effectiveVat.isCreditableInput ? 0 : effectiveVat.vatAmount;
    const weightKg = Math.max(0, roundQtyPrecision(Number(ln.weightKg || 0), 4));

    return {
      ln,
      enteredQty,
      factor,
      baseQty,
      unitPrice: Math.max(0, unitPrice),
      lineGrossRial,
      cappedDiscount,
      vat: effectiveVat,
      creditableVatRial,
      nonCreditableVatRial,
      weightKg,
    };
  });

  // Largest-remainder allocation of allocatable ancillary costs across lines
  const weights = preLines.map((p) => {
    if (basis === 'qty') return p.baseQty > 0 ? p.baseQty : 0;
    if (basis === 'weight') return p.weightKg > 0 ? p.weightKg : p.baseQty;
    return p.vat.netBeforeTax > 0 ? p.vat.netBeforeTax : p.baseQty;
  });
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  const ancShares = new Array<number>(preLines.length).fill(0);

  if (allocatableAncillaryRial > 0 && totalWeight > 0) {
    let allocated = 0;
    const remainders: Array<{ idx: number; rem: number; weight: number }> = [];
    for (let i = 0; i < preLines.length; i++) {
      const exact = (allocatableAncillaryRial * weights[i]) / totalWeight;
      const floored = Math.floor(exact);
      ancShares[i] = floored;
      allocated += floored;
      remainders.push({ idx: i, rem: exact - floored, weight: weights[i] });
    }
    let leftover = allocatableAncillaryRial - allocated;
    remainders.sort((a, b) => (b.rem !== a.rem ? b.rem - a.rem : b.weight - a.weight));
    for (const r of remainders) {
      if (leftover <= 0) break;
      ancShares[r.idx] += 1;
      leftover -= 1;
    }
  }

  const lines: PurchaseInvoiceLineSnapshot[] = preLines.map((p, idx) => {
    const allocatedAncillaryRial = ancShares[idx];
    const inventoryLineCostRial = p.vat.netBeforeTax + p.nonCreditableVatRial + allocatedAncillaryRial;
    const baseUnitNetPriceRial = p.baseQty > 0 ? roundRial(p.vat.netBeforeTax / p.baseQty) : 0;
    const landedBaseUnitCostRial = p.baseQty > 0 ? roundRial(inventoryLineCostRial / p.baseQty) : 0;
    const linePayableTotalRial = p.vat.lineTotalWithTax;

    return {
      lineId: p.ln.lineId,
      itemKind: p.ln.itemKind || 'item',
      itemId: p.ln.itemId,
      itemCode: p.ln.itemCode || '',
      itemName: p.ln.itemName || '',
      unitMode: p.ln.unitMode,
      enteredUnit: p.ln.enteredUnit || p.ln.baseUnit || 'عدد',
      enteredQty: p.enteredQty,
      conversionFactor: p.factor,
      baseUnit: p.ln.baseUnit || p.ln.enteredUnit || 'عدد',
      baseQty: p.baseQty,
      receivedBaseQty: 0,
      unitPriceRial: p.unitPrice,
      baseUnitNetPriceRial,
      landedBaseUnitCostRial,
      lineGrossRial: p.lineGrossRial,
      lineDiscountRial: p.cappedDiscount,
      netBeforeTaxRial: p.vat.netBeforeTax,
      vatStatus: p.vat.vatStatus,
      vatRatePercent: p.vat.appliedRatePercent,
      taxableBaseRial: p.vat.taxableBase,
      exemptBaseRial: p.vat.exemptBase,
      vatAmountRial: p.vat.vatAmount,
      isCreditableInput: p.vat.isCreditableInput,
      creditableVatRial: p.creditableVatRial,
      nonCreditableVatRial: p.nonCreditableVatRial,
      allocatedAncillaryRial,
      inventoryLineCostRial,
      linePayableTotalRial,
      weightKg: p.weightKg,
      warehouseId: p.ln.warehouseId ? String(p.ln.warehouseId).trim() : undefined,
      warehouseName: p.ln.warehouseName ? String(p.ln.warehouseName).trim() : undefined,
      description: String(p.ln.description || '').trim(),
    };
  });

  const grossTotalRial = lines.reduce((s, l) => s + l.lineGrossRial, 0);
  const discountTotalRial = lines.reduce((s, l) => s + l.lineDiscountRial, 0);
  const taxableTotalRial = lines.reduce((s, l) => s + l.taxableBaseRial, 0);
  const exemptTotalRial = lines.reduce((s, l) => s + l.exemptBaseRial, 0);
  const creditableVatRial = lines.reduce((s, l) => s + l.creditableVatRial, 0);
  const nonCreditableVatRial = lines.reduce((s, l) => s + l.nonCreditableVatRial, 0);
  const inventoryCostTotalRial = lines.reduce((s, l) => s + l.inventoryLineCostRial, 0);
  const netPayableRial = lines.reduce((s, l) => s + l.linePayableTotalRial, 0) + ancillaryTotalRial;

  const autoSummary = lines
    .map((l) => `${l.itemName} (${l.enteredQty} ${l.enteredUnit})`)
    .join('، ')
    .slice(0, 400);

  return {
    lines,
    grossTotalRial,
    discountTotalRial,
    taxableTotalRial,
    exemptTotalRial,
    creditableVatRial,
    nonCreditableVatRial,
    ancillaryTotalRial,
    allocatableAncillaryRial,
    nonAllocatableAncillaryRial,
    netPayableRial,
    inventoryCostTotalRial,
    autoSummary,
    blockers,
  };
}

export interface ErpPurchaseInvoiceRecord {
  id: string;
  docNo: string;
  vendorInvoiceNo?: string | null;
  branchId: string;
  periodId: string;
  effectiveDate: string;
  supplierId?: string | null;
  supplierName: string;
  supplierSubledgerId?: string | null;
  warehouseId: string;
  warehouseName: string;
  workflowMode: PurchaseWorkflowMode;
  status: 'draft' | 'finalized' | 'reversed';
  receiptStatus: 'pending' | 'partial' | 'received';
  description: string;
  autoSummary: string;
  lines: PurchaseInvoiceLineSnapshot[];
  ancillaryCosts: PurchaseAncillaryCostLine[];
  ancillaryAllocationBasis: PurchaseAncillaryAllocationBasis;
  grossTotalRial: number;
  discountTotalRial: number;
  taxableTotalRial: number;
  exemptTotalRial: number;
  creditableVatRial: number;
  nonCreditableVatRial: number;
  ancillaryTotalRial: number;
  netPayableRial: number;
  inventoryCostTotalRial: number;
  updateCatalogPrice: boolean;
  journalVoucherId?: string | null;
  journalVoucherNo?: string | null;
  reversalVoucherId?: string | null;
  reversalVoucherNo?: string | null;
  reversalReason?: string | null;
  sourceKey: string;
  legacyPurchaseId?: string | null;
  createdBy: string;
  finalizedBy?: string | null;
  finalizedAt?: string | null;
  reversedBy?: string | null;
  reversedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ErpPurchaseReceiptLine {
  lineId: string;
  invoiceLineId?: string | null;
  itemKind: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  enteredUnit: string;
  enteredQty: number;
  conversionFactor: number;
  baseUnit: string;
  baseQty: number;
  unitCostRial: number; // per baseUnit
  totalCostRial: number;
  movementId?: string | null;
  note?: string;
}

export interface ErpPurchaseReceiptRecord {
  id: string;
  receiptNo: string;
  branchId: string;
  periodId: string;
  purchaseInvoiceId?: string | null;
  purchaseInvoiceNo?: string | null;
  effectiveDate: string;
  supplierId?: string | null;
  supplierName: string;
  warehouseId: string;
  warehouseName: string;
  status: 'draft' | 'posted' | 'reversed';
  description: string;
  lines: ErpPurchaseReceiptLine[];
  totalInventoryCostRial: number;
  movementIds: string[];
  journalVoucherId?: string | null;
  journalVoucherNo?: string | null;
  reversalVoucherId?: string | null;
  reversalVoucherNo?: string | null;
  sourceKey: string;
  createdBy: string;
  createdAt: string;
}

// ============================================================================
// 3. FIFO LAYERS, ALLOCATIONS & ENHANCED KARDEX (Phases 3 & 5)
// ============================================================================

export interface AccInventoryFifoLayer {
  id: string;
  branchId: string;
  periodId: string;
  itemKind: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  warehouseId: string;
  warehouseName: string;
  effectiveDate: string;
  sourceMovementId: string;
  sourceType: string;
  sourceId: string;
  sourceDocNo: string;
  initialQty: number;
  remainingQty: number;
  unit: string;
  unitCostRial: number;
  totalInitialCostRial: number;
  status: 'open' | 'exhausted' | 'reversed';
  createdAt: string;
  updatedAt: string;
}

export interface FifoAllocationDetail {
  layerId: string;
  sourceDocNo: string;
  effectiveDate: string;
  allocatedQty: number;
  unitCostRial: number;
  totalCostRial: number;
}

export interface InventoryKardexRow {
  id: string;
  movementNo: string;
  effectiveDate: string;
  createdAt: string;
  movementType: InventoryMovementType;
  itemKind: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  warehouseId: string;
  warehouseName: string;
  unit: string;
  enteredUnit?: string | null;
  enteredQty?: number | null;
  conversionFactor: number;
  beforeQty: number;
  inQty: number;
  outQty: number;
  afterQty: number;
  unitCostRial: number;
  totalCostRial: number;
  runningValueRial: number;
  fifoAllocations: FifoAllocationDetail[];
  sourceType: string;
  sourceId: string;
  journalVoucherId?: string | null;
  journalVoucherNo?: string | null;
  status: 'draft' | 'posted' | 'reversed';
  reason?: string | null;
  createdBy: string;
}

export interface BulkOperationItemResult {
  id: string;
  docNo?: string;
  ok: boolean;
  error?: string;
}

export interface BulkOperationReport {
  action: string;
  totalRequested: number;
  succeeded: number;
  failed: number;
  results: BulkOperationItemResult[];
}

// ============================================================================
// 4. REAL PRODUCTION ORDERS & EXECUTION (Phase 4)
// ============================================================================

export type ProductionOrderStatus =
  | 'draft'
  | 'approved'
  | 'ready'
  | 'in_progress'
  | 'completed'
  | 'paused'
  | 'cancelled';

export const PRODUCTION_ORDER_STATUS_LABELS_FA: Record<ProductionOrderStatus, string> = {
  draft: 'پیش‌نویس',
  approved: 'تأییدشده',
  ready: 'آماده تولید',
  in_progress: 'در حال تولید',
  completed: 'تکمیل‌شده',
  paused: 'متوقف',
  cancelled: 'لغوشده',
};

export type ProductionGlPostingMode = 'per_order' | 'daily_batch' | 'monthly_batch';

export const PRODUCTION_GL_MODE_LABELS_FA: Record<ProductionGlPostingMode, string> = {
  per_order: 'ثبت سند مستقل برای هر سفارش تولید',
  daily_batch: 'ثبت سند تجمیعی روزانه',
  monthly_batch: 'ثبت سند تجمیعی ماهانه',
};

export interface ProductionBomLineSnapshot {
  lineId: string;
  componentKind: 'item' | 'wip' | 'product';
  componentId: string;
  componentCode: string;
  componentName: string;
  plannedQtyPerUnit: number;
  totalPlannedQty: number;
  unit: string;
  estimatedUnitCostRial: number;
  estimatedTotalCostRial: number;
  nestedFromWipName?: string | null;
}

export interface ProductionMaterialConsumptionLine {
  id: string;
  componentKind: 'item' | 'wip' | 'product';
  componentId: string;
  componentCode: string;
  componentName: string;
  warehouseId: string;
  actualQty: number;
  unit: string;
  unitCostRial: number;
  totalCostRial: number;
  plannedQty: number;
  varianceQty: number;
  isAbnormalVariance: boolean;
  varianceReason?: string;
  movementId?: string | null;
  effectiveDate: string;
  recordedBy: string;
  recordedAt: string;
}

export interface ProductionOutputSummary {
  goodQty: number;
  byproductQty: number;
  byproductValueRial: number;
  normalWasteQty: number;
  abnormalWasteQty: number;
  usableSurplusQty: number;
  unit: string;
  destWarehouseId?: string;
  receiptMovementId?: string | null;
  wasteDocId?: string | null;
  completedDate?: string;
  notes?: string;
}

export interface ErpProductionOrderRecord {
  id: string;
  orderNo: string;
  branchId: string;
  periodId: string;
  orderType: 'manual' | 'sales_suggestion' | 'daily_plan_link';
  status: ProductionOrderStatus;
  plannedDate: string;
  actualDate?: string | null;
  productKind: 'product' | 'wip';
  productId: string;
  productCode: string;
  productName: string;
  plannedQty: number;
  unit: string;
  sourceWarehouseId: string;
  sourceWarehouseName: string;
  destWarehouseId: string;
  destWarehouseName: string;
  departmentId?: string | null;
  departmentName?: string | null;
  assigneeName?: string | null;
  dailyPlanRefId?: string | null;
  formulaVersionLabel: string;
  bomSnapshot: ProductionBomLineSnapshot[];
  actualConsumptions: ProductionMaterialConsumptionLine[];
  returnedMaterials: ProductionMaterialConsumptionLine[];
  output: ProductionOutputSummary;
  directLaborRial: number;
  productionOverheadRial: number;
  actualMaterialCostRial: number;
  totalProductionCostRial: number;
  unitProductionCostRial: number;
  varianceNote?: string | null;
  notes: string;
  glPostingStatus: 'pending' | 'posted_per_order' | 'posted_batch' | 'reversed' | 'not_applicable';
  consumptionVoucherId?: string | null;
  consumptionVoucherNo?: string | null;
  completionVoucherId?: string | null;
  completionVoucherNo?: string | null;
  productionGlBatchId?: string | null;
  sourceKey: string;
  history: Array<{ action: string; actor: string; at: string; note?: string }>;
  createdBy: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  completedBy?: string | null;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ErpProductionGlBatchRecord {
  id: string;
  batchNo: string;
  branchId: string;
  periodId: string;
  postingMode: 'daily_batch' | 'monthly_batch';
  dateFrom: string;
  dateTo: string;
  orderIds: string[];
  orderCount: number;
  totalMaterialCostRial: number;
  totalLaborCostRial: number;
  totalOverheadCostRial: number;
  totalFinishedCostRial: number;
  totalWasteCostRial: number;
  journalVoucherId: string;
  journalVoucherNo: string;
  status: 'posted' | 'reversed';
  reversalVoucherId?: string | null;
  reversalVoucherNo?: string | null;
  reversalReason?: string | null;
  sourceKey: string;
  createdBy: string;
  createdAt: string;
}

export interface ProductionSuggestionLine {
  productId: string;
  productCode: string;
  productName: string;
  unit: string;
  previousDayNetSoldQty: number;
  currentFinishedStockQty: number;
  openProductionOrdersQty: number;
  confirmedCustomerOrdersQty: number;
  safetyStockQty: number;
  seasonWeekdayFactor: number;
  minBatchQty: number;
  maxBatchQty: number;
  suggestedQty: number;
  explanation: string;
}

/**
 * Pure formula for Previous-Day Sales-Based Production Suggestion.
 * Strictly reads ONLY finalized POS net sales (gross - returns/voids), adjusts for stock,
 * open production orders, confirmed customer orders, safety stock, weekday/season factor, and batch limits.
 */
export function computeSalesBasedProductionSuggestions(params: {
  products: Array<{
    productId: string;
    productCode: string;
    productName: string;
    unit: string;
    previousDayNetSoldQty: number;
    currentFinishedStockQty: number;
    openProductionOrdersQty: number;
    confirmedCustomerOrdersQty: number;
    safetyStockQty?: number;
    minBatchQty?: number;
    maxBatchQty?: number;
  }>;
  seasonWeekdayFactor?: number;
}): ProductionSuggestionLine[] {
  const factor = Math.max(0.1, Number(params.seasonWeekdayFactor || 1));
  const out: ProductionSuggestionLine[] = [];

  for (const p of params.products) {
    const netSold = Math.max(0, roundQtyPrecision(p.previousDayNetSoldQty || 0, 4));
    const stock = Math.max(0, roundQtyPrecision(p.currentFinishedStockQty || 0, 4));
    const openProd = Math.max(0, roundQtyPrecision(p.openProductionOrdersQty || 0, 4));
    const custOrd = Math.max(0, roundQtyPrecision(p.confirmedCustomerOrdersQty || 0, 4));
    const safety = Math.max(0, roundQtyPrecision(p.safetyStockQty || 0, 4));
    const minBatch = Math.max(0, roundQtyPrecision(p.minBatchQty || 0, 4));
    const maxBatch = Math.max(0, roundQtyPrecision(p.maxBatchQty || 0, 4));

    const demand = roundQtyPrecision(netSold * factor + custOrd + safety, 4);
    const available = roundQtyPrecision(stock + openProd, 4);
    let suggested = Math.max(0, roundQtyPrecision(demand - available, 4));

    if (suggested > 0 && minBatch > 0 && suggested < minBatch) {
      suggested = minBatch;
    }
    if (suggested > 0 && maxBatch > 0 && suggested > maxBatch) {
      suggested = maxBatch;
    }

    if (netSold <= 0 && custOrd <= 0 && suggested <= 0) continue;

    out.push({
      productId: p.productId,
      productCode: p.productCode,
      productName: p.productName,
      unit: p.unit || 'عدد',
      previousDayNetSoldQty: netSold,
      currentFinishedStockQty: stock,
      openProductionOrdersQty: openProd,
      confirmedCustomerOrdersQty: custOrd,
      safetyStockQty: safety,
      seasonWeekdayFactor: factor,
      minBatchQty: minBatch,
      maxBatchQty: maxBatch,
      suggestedQty: suggested,
      explanation: `فروش خالص روز قبل (${netSold}) × ضریب (${factor}) + سفارش مشتری (${custOrd}) + موجودی اطمینان (${safety}) − [موجودی انبار (${stock}) + تولید باز (${openProd})]`,
    });
  }

  return out.sort((a, b) => b.suggestedQty - a.suggestedQty);
}

// ============================================================================
// 5. COUNTERPARTY SUBLEDGER & CONTROL ACCOUNT POLICIES (Phase 6)
// ============================================================================

export interface ErpCounterpartyAccountPolicy {
  branchId: string;
  counterpartyType: 'customer' | 'supplier';
  groupKey: string;
  groupLabel: string;
  controlAccountId: string;
  controlAccountCode: string;
  controlAccountTitle: string;
  autoCreateSubledger: boolean;
  codePrefix: string;
  updatedBy: string;
  updatedAt: string;
}

export interface CounterpartyAuditItem {
  counterpartyType: 'customer' | 'supplier';
  id: string;
  code: string;
  name: string;
  nationalId?: string | null;
  groupName?: string | null;
  subledgerId?: string | null;
  subledgerCode?: string | null;
  controlAccountCode?: string | null;
  issueType: 'unmapped' | 'duplicate_code' | 'duplicate_national_id' | 'duplicate_name';
  issueDetail: string;
}

export interface CounterpartySubledgerAuditReport {
  totalCustomers: number;
  mappedCustomers: number;
  totalSuppliers: number;
  mappedSuppliers: number;
  unmappedCount: number;
  duplicateCount: number;
  issues: CounterpartyAuditItem[];
}

// ============================================================================
// 6. DAILY SURPLUS, RETURNS & WASTE TREE REPORT (Phase 7)
// ============================================================================

export interface DailyWasteSurplusBucket {
  qty: number;
  valueRial: number;
  count: number;
}

export interface DailyWasteSurplusDayRow {
  date: string;
  eodSurplus: DailyWasteSurplusBucket;
  returnToProduction: DailyWasteSurplusBucket;
  workshopWaste: DailyWasteSurplusBucket;
  customerReturnWaste: DailyWasteSurplusBucket;
  productionShortage: DailyWasteSurplusBucket;
  totalQty: number;
  totalValueRial: number;
  entryCount: number;
  entries: AccWasteSurplusEntry[];
}

export interface DailyWasteSurplusTreeReport {
  days: DailyWasteSurplusDayRow[];
  grandTotals: {
    eodSurplus: DailyWasteSurplusBucket;
    returnToProduction: DailyWasteSurplusBucket;
    workshopWaste: DailyWasteSurplusBucket;
    customerReturnWaste: DailyWasteSurplusBucket;
    productionShortage: DailyWasteSurplusBucket;
    totalQty: number;
    totalValueRial: number;
    entryCount: number;
  };
}

function emptyBucket(): DailyWasteSurplusBucket {
  return { qty: 0, valueRial: 0, count: 0 };
}

function addToBucket(b: DailyWasteSurplusBucket, qty: number, val: number) {
  b.qty = roundQtyPrecision(b.qty + qty, 4);
  b.valueRial = roundRial(b.valueRial + val);
  b.count += 1;
}

/**
 * Pure aggregator for the Daily Surplus / Returns / Waste Expandable Tree Report.
 * Strictly groups by Jalali effectiveDate, separates all 5 categories, and skips reversed/rejected rows
 * unless explicitly requested in filter status (never double-counts).
 */
export function computeDailyWasteSurplusTree(
  entries: AccWasteSurplusEntry[],
  options?: {
    dateFrom?: string;
    dateTo?: string;
    departmentId?: string;
    itemId?: string;
    status?: string;
    category?: WasteSurplusCategory | '';
  }
): DailyWasteSurplusTreeReport {
  const filtered = entries.filter((e) => {
    if (options?.status) {
      if (e.status !== options.status) return false;
    } else if (e.status === 'reversed' || e.status === 'rejected') {
      return false;
    }
    if (options?.dateFrom && e.effectiveDate < options.dateFrom) return false;
    if (options?.dateTo && e.effectiveDate > options.dateTo) return false;
    if (options?.departmentId && String(e.departmentId || '') !== options.departmentId) return false;
    if (options?.itemId && e.itemId !== options.itemId) return false;
    if (options?.category && e.category !== options.category) return false;
    return true;
  });

  const byDate = new Map<string, DailyWasteSurplusDayRow>();
  const grandTotals = {
    eodSurplus: emptyBucket(),
    returnToProduction: emptyBucket(),
    workshopWaste: emptyBucket(),
    customerReturnWaste: emptyBucket(),
    productionShortage: emptyBucket(),
    totalQty: 0,
    totalValueRial: 0,
    entryCount: 0,
  };

  for (const entry of filtered) {
    const dateKey = entry.effectiveDate || 'نامشخص';
    let row = byDate.get(dateKey);
    if (!row) {
      row = {
        date: dateKey,
        eodSurplus: emptyBucket(),
        returnToProduction: emptyBucket(),
        workshopWaste: emptyBucket(),
        customerReturnWaste: emptyBucket(),
        productionShortage: emptyBucket(),
        totalQty: 0,
        totalValueRial: 0,
        entryCount: 0,
        entries: [],
      };
      byDate.set(dateKey, row);
    }

    const qty = Number(entry.qty || 0);
    const val = roundRial(entry.totalValueRial || 0);

    if (entry.category === 'eod_surplus') {
      addToBucket(row.eodSurplus, qty, val);
      addToBucket(grandTotals.eodSurplus, qty, val);
    } else if (entry.category === 'return_to_production') {
      addToBucket(row.returnToProduction, qty, val);
      addToBucket(grandTotals.returnToProduction, qty, val);
    } else if (entry.category === 'workshop_waste' || entry.category === 'accidental_production_waste') {
      addToBucket(row.workshopWaste, qty, val);
      addToBucket(grandTotals.workshopWaste, qty, val);
    } else if (entry.category === 'customer_return_waste') {
      addToBucket(row.customerReturnWaste, qty, val);
      addToBucket(grandTotals.customerReturnWaste, qty, val);
    } else if (entry.category === 'production_shortage') {
      addToBucket(row.productionShortage, qty, val);
      addToBucket(grandTotals.productionShortage, qty, val);
    }

    row.totalQty = roundQtyPrecision(row.totalQty + qty, 4);
    row.totalValueRial = roundRial(row.totalValueRial + val);
    row.entryCount += 1;
    row.entries.push(entry);

    grandTotals.totalQty = roundQtyPrecision(grandTotals.totalQty + qty, 4);
    grandTotals.totalValueRial = roundRial(grandTotals.totalValueRial + val);
    grandTotals.entryCount += 1;
  }

  const days = Array.from(byDate.values()).sort((a, b) => b.date.localeCompare(a.date));
  return { days, grandTotals };
}

export interface InventoryGlReconciliationSummary {
  branchId: string;
  periodId: string;
  asOfDate: string;
  valuationMethod: InventoryValuationMethod;
  inventoryLedgerRawValueRial: number;
  inventoryLedgerFinishedValueRial: number;
  inventoryLedgerTotalValueRial: number;
  glInventoryRawBalanceRial: number;
  glInventoryFinishedBalanceRial: number;
  glWipBalanceRial: number;
  glTotalInventoryBalanceRial: number;
  pendingProductionGlCount: number;
  pendingProductionGlValueRial: number;
  netDifferenceRial: number;
  timingAdjustedDifferenceRial: number;
  status: 'matched' | 'timing_difference' | 'mismatch';
}
