/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Enterprise Double-Entry Accounting Core, Phase-0 Data Mapping Matrix,
 * Source Ownership Governance, and Real Expense Ledger Domain Contract.
 *
 * STRICT FINANCIAL & ARCHITECTURAL RULES:
 * - All monetary amounts are strictly integer Rials (never auto-converted to Toman).
 * - External sources (Saman / Sepidar / Online Store) default to `staging_only` / `report_only`.
 * - Posted journal vouchers are immutable (no physical deletion; only balanced reversal/correction).
 * - Maker/Checker approval & period/month locking enforced server-side.
 * - No guessing of unknown external statuses, tax rates, depreciation methods, or accounts.
 */

export type AccountLevel = 1 | 2 | 3 | 4;
export type AccountNature = 'debit' | 'credit';
export type AccountCategory =
  | 'asset'
  | 'liability'
  | 'equity'
  | 'revenue'
  | 'cogs'
  | 'expense'
  | 'off_balance';

export const ACCOUNT_LEVEL_LABELS_FA: Record<AccountLevel, string> = {
  1: 'گروه',
  2: 'کل',
  3: 'معین',
  4: 'تفصیلی سطح حساب',
};

export const ACCOUNT_CATEGORY_LABELS_FA: Record<AccountCategory, string> = {
  asset: 'دارایی',
  liability: 'بدهی',
  equity: 'حقوق صاحبان سهام',
  revenue: 'درآمد و فروش',
  cogs: 'بهای تمام‌شده کالای فروش‌رفته',
  expense: 'هزینه',
  off_balance: 'حساب‌های انتظامی',
};

export const ACCOUNT_NATURE_LABELS_FA: Record<AccountNature, string> = {
  debit: 'بدهکار',
  credit: 'بستانکار',
};

export interface AccAccount {
  id: string;
  branchId: string;
  code: string;
  title: string;
  level: AccountLevel;
  parentId: string | null;
  category: AccountCategory;
  nature: AccountNature;
  isPostable: boolean;
  requiresSubledger: boolean;
  allowedSubledgerTypes: AccSubledgerType[];
  requiresCostCenter: boolean;
  isSystem: boolean;
  isActive: boolean;
  description?: string | null;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AccSubledgerType =
  | 'customer'
  | 'supplier'
  | 'bank'
  | 'cash'
  | 'pos'
  | 'personnel'
  | 'cost_center'
  | 'project'
  | 'warehouse'
  | 'item'
  | 'shareholder'
  | 'other';

export const SUBLEDGER_TYPE_LABELS_FA: Record<AccSubledgerType, string> = {
  customer: 'مشتری',
  supplier: 'تأمین‌کننده',
  bank: 'حساب بانکی',
  cash: 'صندوق نقدی',
  pos: 'کارت‌خوان (POS)',
  personnel: 'پرسنل',
  cost_center: 'مرکز هزینه',
  project: 'پروژه',
  warehouse: 'انبار',
  item: 'کالا / محصول',
  shareholder: 'سهامدار / شریک',
  other: 'سایر اشخاص / تفصیلی',
};

export interface AccSubledger {
  id: string;
  branchId: string;
  code: string;
  title: string;
  subledgerType: AccSubledgerType;
  erpEntityType?: string | null;
  erpEntityId?: string | null;
  externalSource?: 'saman' | 'sepidar' | null;
  externalRefId?: string | null;
  isActive: boolean;
  notes?: string | null;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AccExternalAccountMappingHistory {
  version: number;
  changedBy: string;
  changedAt: string;
  previousErpAccountId: string | null;
  newErpAccountId: string | null;
  reason?: string;
}

export interface AccExternalAccountMapping {
  id: string;
  branchId: string;
  sourceSystem: 'saman' | 'sepidar';
  externalGroupCode?: string | null;
  externalKolCode?: string | null;
  externalMoinCode?: string | null;
  externalTafsiliCode?: string | null;
  externalTitle: string;
  erpAccountId: string | null;
  erpSubledgerId?: string | null;
  mappingStatus: 'pending_review' | 'approved' | 'disabled';
  version: number;
  approvedBy?: string | null;
  approvedAt?: string | null;
  history: AccExternalAccountMappingHistory[];
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AccSourceSystem = 'erp' | 'saman' | 'sepidar' | 'online_store';
export type AccTransferMode =
  | 'staging_only'
  | 'balanced_journal_import'
  | 'operational_plus_journal'
  | 'report_only';

export const TRANSFER_MODE_LABELS_FA: Record<AccTransferMode, string> = {
  staging_only: 'فقط Staging و بررسی (بدون اثر ERP)',
  balanced_journal_import: 'انتقال سند دوبل متوازن به دفترکل',
  operational_plus_journal: 'سند عملیاتی ERP + سند دفترکل',
  report_only: 'فقط سابقه / گزارش و تطبیق',
};

export interface AccDataMappingMatrixRow {
  id: string;
  branchId: string;
  periodId: string;
  sourceSystem: 'saman' | 'sepidar' | 'erp_subsystem';
  installationId?: string | null;
  sourceTable: string;
  sourceField: string;
  stableSourceKey: string;
  approvedBusinessMeaning: string;
  valueTypeAndUnit: string;
  rawStatusValues: string;
  configuredStatusMeaning: string;
  erpTargetEntity: string;
  erpTargetField: string;
  debitCreditRule: string;
  subsystemEffect: string;
  deduplicationRule: string;
  transferMode: AccTransferMode;
  mappingStatus: 'pending_accountant_review' | 'approved' | 'disabled';
  approvedBy?: string | null;
  approvedAt?: string | null;
  version: number;
  changeHistory: Array<{
    version: number;
    actor: string;
    at: string;
    summary: string;
  }>;
  updatedAt: string;
}

export type AccDocumentFamily =
  | 'sales'
  | 'purchases'
  | 'expenses'
  | 'treasury_receipts'
  | 'treasury_payments'
  | 'inventory_production'
  | 'payroll'
  | 'fixed_assets';

export const DOCUMENT_FAMILY_LABELS_FA: Record<AccDocumentFamily, string> = {
  sales: 'فروش و برگشت از فروش',
  purchases: 'خرید کالا و مواد اولیه',
  expenses: 'هزینه‌های عملیاتی و اداری',
  treasury_receipts: 'دریافت وجه و تسویه فروش',
  treasury_payments: 'پرداخت وجه و تسویه خرید/هزینه',
  inventory_production: 'انبار، تولید و بهای تمام‌شده',
  payroll: 'حقوق و دستمزد',
  fixed_assets: 'دارایی ثابت و استهلاک',
};

export type AccAuthoritativeSource = 'erp' | 'saman' | 'sepidar' | 'online_store' | 'report_only';

export const AUTHORITATIVE_SOURCE_LABELS_FA: Record<AccAuthoritativeSource, string> = {
  erp: 'سامانه ERP (ثبت مستقیم)',
  saman: 'حسابداری سامان (Saman)',
  sepidar: 'صندوق سپیدار (Sepidar POS)',
  online_store: 'فروشگاه آنلاین',
  report_only: 'فقط گزارش / عدم posting خودکار',
};

export interface AccSourceOwnershipRule {
  id: string;
  branchId: string;
  periodId: string;
  documentFamily: AccDocumentFamily;
  authoritativeSource: AccAuthoritativeSource;
  transferMode: AccTransferMode;
  allowSecondaryReconciliation: boolean;
  allowDualPostingOverride: boolean;
  dualPostingRiskAcknowledgedBy?: string | null;
  status: 'draft' | 'approved';
  approvedBy?: string | null;
  approvedAt?: string | null;
  notes?: string | null;
  updatedAt: string;
}

export type AccHistoryTransferMode = 'unset' | 'full_vouchers' | 'opening_balance';

export const HISTORY_TRANSFER_MODE_LABELS_FA: Record<AccHistoryTransferMode, string> = {
  unset: 'تعیین‌نشده (پیش‌فرض امن)',
  opening_balance: 'انتقال مانده افتتاحیه (سند افتتاحیه)',
  full_vouchers: 'انتقال کامل ریزاسناد پیش از Cutover',
};

export interface AccPeriodControl {
  id: string;
  branchId: string;
  periodId: string;
  cutoverDate: string | null; // Jalali YYYY/MM/DD
  historyTransferMode: AccHistoryTransferMode;
  openingBalanceVoucherId: string | null;
  openingBalanceVerified: boolean;
  openingBalanceVerifiedBy?: string | null;
  openingBalanceVerifiedAt?: string | null;
  lockedMonths: number[]; // Jalali months 1..12
  isPeriodClosed: boolean;
  closingVoucherId?: string | null;
  closedBy?: string | null;
  closedAt?: string | null;
  reopenedReason?: string | null;
  strictMakerChecker: boolean;
  notes?: string | null;
  updatedAt: string;
}

export type AccVoucherStatus =
  | 'draft'
  | 'pending_approval'
  | 'posted'
  | 'rejected'
  | 'reversed'
  | 'voided';

export const VOUCHER_STATUS_LABELS_FA: Record<AccVoucherStatus, string> = {
  draft: 'پیش‌نویس',
  pending_approval: 'آماده تأیید',
  posted: 'تأییدشده / قطعی',
  rejected: 'ردشده',
  reversed: 'برگشتی (اصلاح‌شده)',
  voided: 'ابطال‌شده',
};

export type AccVoucherType =
  | 'normal'
  | 'opening'
  | 'closing'
  | 'adjustment'
  | 'reversal'
  | 'expense'
  | 'treasury'
  | 'purchase'
  | 'sale'
  | 'inventory'
  | 'payroll'
  | 'depreciation'
  | 'external_saman'
  | 'external_sepidar';

export const VOUCHER_TYPE_LABELS_FA: Record<AccVoucherType, string> = {
  normal: 'سند عمومی',
  opening: 'سند افتتاحیه',
  closing: 'سند اختتامیه',
  adjustment: 'سند اصلاحی',
  reversal: 'سند برگشتی',
  expense: 'سند هزینه واقعی',
  treasury: 'سند خزانه‌داری',
  purchase: 'سند خرید',
  sale: 'سند فروش',
  inventory: 'سند انبار و تولید',
  payroll: 'سند حقوق و دستمزد',
  depreciation: 'سند استهلاک',
  external_saman: 'انتقالی از سامان',
  external_sepidar: 'انتقالی از سپیدار',
};

export interface AccJournalLine {
  id: string;
  voucherId: string;
  lineNo: number;
  accountId: string;
  accountCode?: string;
  accountTitle?: string;
  subledgerId?: string | null;
  subledgerCode?: string | null;
  subledgerTitle?: string | null;
  costCenter?: string | null;
  projectCode?: string | null;
  warehouseId?: string | null;
  itemId?: string | null;
  description: string;
  debit: number; // integer Rials
  credit: number; // integer Rials
  sourceLineId?: string | null;
}

export interface AccJournalVoucher {
  id: string;
  branchId: string;
  periodId: string;
  voucherNo: number;
  voucherDate: string; // Jalali YYYY/MM/DD
  effectiveDate: string; // Jalali YYYY/MM/DD
  voucherType: AccVoucherType;
  status: AccVoucherStatus;
  description: string;
  referenceNo?: string | null;
  attachmentName?: string | null;
  attachmentUrl?: string | null;
  totalDebit: number;
  totalCredit: number;
  sourceSystem: AccSourceSystem;
  sourceInstallationId?: string | null;
  sourceType?: string | null;
  sourceDocumentId?: string | null;
  sourceKey?: string | null;
  sourcePayloadVersion?: string | null;
  reversesVoucherId?: string | null;
  reversedByVoucherId?: string | null;
  createdBy: string;
  createdAt: string;
  submittedBy?: string | null;
  submittedAt?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  rejectedBy?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  voidedBy?: string | null;
  voidedAt?: string | null;
  voidReason?: string | null;
  version: number;
  changeHistory: Array<{
    version: number;
    action: string;
    actor: string;
    at: string;
    note?: string;
  }>;
  lines: AccJournalLine[];
}

// ============================================================================
// Phase 2: Real Expense Ledger (دفتر هزینه واقعی - کاملاً مجزا از PeriodOverhead)
// ============================================================================

export type AccExpensePaymentMode = 'cash' | 'bank' | 'cheque' | 'credit' | 'partial';

export const EXPENSE_PAYMENT_MODE_LABELS_FA: Record<AccExpensePaymentMode, string> = {
  cash: 'نقدی (صندوق)',
  bank: 'حواله / کارت بانکی',
  cheque: 'چک پرداختی',
  credit: 'نسیه / بدهی به طرف‌حساب',
  partial: 'پرداخت جزئی + مانده بدهی',
};

export type AccExpenseStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'partially_paid'
  | 'settled'
  | 'rejected'
  | 'voided';

export const EXPENSE_STATUS_LABELS_FA: Record<AccExpenseStatus, string> = {
  draft: 'پیش‌نویس',
  pending_approval: 'در انتظار تأیید',
  approved: 'تأییدشده (ثبت در دفترکل)',
  partially_paid: 'پرداخت جزئی',
  settled: 'تسویه‌شده',
  rejected: 'ردشده',
  voided: 'ابطال‌شده',
};

export interface AccExpenseLine {
  id: string;
  expenseId: string;
  lineNo: number;
  accountId: string;
  accountCode?: string;
  accountTitle?: string;
  subledgerId?: string | null;
  subledgerTitle?: string | null;
  costCenter?: string | null;
  description: string;
  grossAmount: number;
  discountAmount: number;
  taxAmount: number;
  ancillaryAmount: number;
  netAmount: number;
}

export interface AccExpensePaymentLink {
  id: string;
  paymentDate: string;
  amount: number;
  paymentMethod: 'cash' | 'bank' | 'cheque';
  treasuryPaymentId?: string | null;
  bankOrCashAccountId?: string | null;
  bankOrCashSubledgerId?: string | null;
  referenceNo?: string | null;
  journalVoucherId?: string | null;
  recordedBy: string;
  recordedAt: string;
  note?: string;
}

export interface AccExpenseVoucher {
  id: string;
  branchId: string;
  periodId: string;
  expenseNo: string;
  invoiceNo?: string | null;
  expenseDate: string; // Jalali YYYY/MM/DD
  effectiveDate: string; // Jalali YYYY/MM/DD
  counterpartyType: 'supplier' | 'personnel' | 'other';
  counterpartyId?: string | null;
  counterpartyName: string;
  counterpartySubledgerId?: string | null;
  payableAccountId?: string | null;
  paymentAccountId?: string | null;
  paymentSubledgerId?: string | null;
  taxAccountId?: string | null;
  costCenter?: string | null;
  description: string;
  attachmentName?: string | null;
  attachmentUrl?: string | null;
  paymentMode: AccExpensePaymentMode;
  status: AccExpenseStatus;
  grossTotal: number;
  discountTotal: number;
  taxTotal: number;
  ancillaryTotal: number;
  netTotal: number;
  paidAmount: number;
  remainingAmount: number;
  linkedJournalVoucherId?: string | null;
  linkedJournalVoucherNo?: number | null;
  paymentLinks: AccExpensePaymentLink[];
  sourceSystem: AccSourceSystem;
  sourceKey?: string | null;
  createdBy: string;
  createdAt: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  rejectedBy?: string | null;
  rejectedAt?: string | null;
  rejectionReason?: string | null;
  voidedBy?: string | null;
  voidedAt?: string | null;
  voidReason?: string | null;
  lines: AccExpenseLine[];
}

export interface AccPostingRule {
  id: string;
  branchId: string;
  periodId: string;
  ruleKey: string;
  subsystem:
    | 'treasury'
    | 'purchases'
    | 'sales'
    | 'inventory_production'
    | 'payroll'
    | 'fixed_assets'
    | 'tax'
    | 'saman'
    | 'sepidar';
  titleFa: string;
  enabled: boolean; // ALWAYS false until accountant explicitly approves
  debitAccountId?: string | null;
  creditAccountId?: string | null;
  taxAccountId?: string | null;
  configJson: Record<string, unknown>;
  requiresAccountantDecisionNote?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  updatedAt: string;
}

export interface AccFixedAsset {
  id: string;
  branchId: string;
  assetCode: string;
  title: string;
  category: string;
  acquisitionDate: string;
  acquisitionCost: number;
  salvageValue: number;
  usefulLifeMonths: number | null;
  depreciationMethod: 'unset' | 'straight_line' | 'declining_balance';
  depreciationRatePercent?: number | null;
  assetAccountId?: string | null;
  accumulatedDepAccountId?: string | null;
  depExpenseAccountId?: string | null;
  location?: string | null;
  costCenter?: string | null;
  status: 'active' | 'disposed' | 'under_review' | 'fully_depreciated';
  accumulatedDepreciation: number;
  disposalDate?: string | null;
  disposalAmount?: number | null;
  notes?: string | null;
  approvedRuleBy?: string | null;
  approvedRuleAt?: string | null;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AccAuditLogEntry {
  id: number;
  branchId: string;
  periodId?: string | null;
  entityType: string;
  entityId?: string | null;
  action: string;
  actorUsername: string;
  actorFullName?: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface AccDuplicateCandidate {
  voucherId: string;
  voucherNo: number;
  voucherDate: string;
  totalDebit: number;
  description: string;
  sourceSystem: string;
  matchReason: string;
}

// ============================================================================
// Pure Financial & Validation Helpers
// ============================================================================

export function roundRial(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n);
}

export function extractJalaliMonth(dateStr: string | null | undefined): number | null {
  if (!dateStr) return null;
  const ascii = String(dateStr)
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .trim();
  const m = ascii.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? month : null;
}

export function normalizeAccountingJalaliDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  const ascii = String(dateStr)
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .trim();
  const m = ascii.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (!m) return ascii;
  return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
}

export function buildStableSourceKey(parts: {
  sourceSystem: string;
  installationId?: string | null;
  branchId: string;
  periodId: string;
  sourceType: string;
  sourceDocumentId: string;
  sourceLineId?: string | null;
}): string {
  return [
    parts.sourceSystem.trim().toLowerCase(),
    (parts.installationId || 'erp').trim(),
    parts.branchId.trim(),
    parts.periodId.trim(),
    parts.sourceType.trim().toLowerCase(),
    parts.sourceDocumentId.trim(),
    parts.sourceLineId ? parts.sourceLineId.trim() : 'doc',
  ].join('::');
}

export function validateJournalLinesBalance(
  lines: Array<{ accountId: string; debit: number; credit: number; description?: string }>
): {
  valid: boolean;
  totalDebit: number;
  totalCredit: number;
  difference: number;
  errors: string[];
} {
  const errors: string[] = [];
  if (!Array.isArray(lines) || lines.length < 2) {
    errors.push('سند حسابداری باید حداقل ۲ ردیف بدهکار و بستانکار داشته باشد.');
  }
  let totalDebit = 0;
  let totalCredit = 0;
  for (let i = 0; i < (lines || []).length; i++) {
    const ln = lines[i];
    const row = i + 1;
    if (!ln.accountId || !String(ln.accountId).trim()) {
      errors.push(`ردیف ${row}: انتخاب حساب الزامی است.`);
    }
    const d = roundRial(ln.debit);
    const c = roundRial(ln.credit);
    if (d < 0 || c < 0) {
      errors.push(`ردیف ${row}: مبلغ بدهکار و بستانکار نمی‌تواند منفی باشد.`);
    }
    if (d > 0 && c > 0) {
      errors.push(`ردیف ${row}: یک ردیف نمی‌تواند هم‌زمان هم بدهکار و هم بستانکار باشد.`);
    }
    if (d === 0 && c === 0) {
      errors.push(`ردیف ${row}: مبلغ بدهکار یا بستانکار باید بزرگ‌تر از صفر باشد.`);
    }
    totalDebit += d;
    totalCredit += c;
  }
  const difference = totalDebit - totalCredit;
  if (totalDebit <= 0 || totalCredit <= 0) {
    errors.push('جمع سند حسابداری باید بزرگ‌تر از صفر ریال باشد.');
  }
  if (difference !== 0) {
    errors.push(
      `سند حسابداری تراز نیست. اختلاف تراز: ${Math.abs(difference).toLocaleString('en-US')} ریال.`
    );
  }
  return {
    valid: errors.length === 0,
    totalDebit,
    totalCredit,
    difference,
    errors,
  };
}

export function computeExpenseLineNet(line: {
  grossAmount: number;
  discountAmount?: number;
  taxAmount?: number;
  ancillaryAmount?: number;
}): {
  grossAmount: number;
  discountAmount: number;
  taxAmount: number;
  ancillaryAmount: number;
  netAmount: number;
} {
  const grossAmount = Math.max(0, roundRial(line.grossAmount));
  const discountAmount = Math.max(0, roundRial(line.discountAmount || 0));
  const taxAmount = Math.max(0, roundRial(line.taxAmount || 0));
  const ancillaryAmount = Math.max(0, roundRial(line.ancillaryAmount || 0));
  if (discountAmount > grossAmount + ancillaryAmount) {
    throw new Error('مبلغ تخفیف ردیف هزینه نمی‌تواند از جمع مبلغ ناخالص و هزینه‌های جانبی بیشتر باشد.');
  }
  const netAmount = grossAmount - discountAmount + taxAmount + ancillaryAmount;
  return { grossAmount, discountAmount, taxAmount, ancillaryAmount, netAmount };
}

// ============================================================================
// Phase 0: Intentionally Excluded External Tables/Fields (Documented & Shown in UI)
// ============================================================================

export interface IntentionallyExcludedItem {
  sourceSystem: 'saman' | 'sepidar';
  tableOrField: string;
  reasonFa: string;
}

export const INTENTIONALLY_EXCLUDED_EXTERNAL_DATA: IntentionallyExcludedItem[] = [
  {
    sourceSystem: 'saman',
    tableOrField: 'History, TASKs, NEXTTASKS, fieldList, Functions, Variables, Access, TableInfo, Paste Errors',
    reasonFa: 'جداول تنظیمات رابط کاربری، اسکریپت‌ها و لاگ‌های داخلی نرم‌افزار سامان هستند و هیچ اثر حسابداری ندارند.',
  },
  {
    sourceSystem: 'saman',
    tableOrField: 'dbo.temporary (۴۸۰ ردیف جداگانه)',
    reasonFa: 'ماهیت تجاری و وضعیت قطعی آن هنوز تأیید نشده است؛ تا تأیید حسابدار وارد دفترکل نمی‌شود.',
  },
  {
    sourceSystem: 'saman',
    tableOrField: 'sanad.temporary = 1 و sanad.temporary = 255',
    reasonFa: 'اسناد موقت یا دارای وضعیت نامعلوم (۲۵۵) هستند و هرگز به‌صورت خودکار قطعی نمی‌شوند.',
  },
  {
    sourceSystem: 'saman',
    tableOrField: 'اسناد و ردیف‌های تولید / کارگاه در سامان',
    reasonFa: 'طبق سیاست تجاری تأییدشده، انتقال اطلاعات تولید از سامان به‌طور کامل مستثنی شده و مرجع انحصاری تولید و بهای تمام‌شده، سیستم ERP است.',
  },
  {
    sourceSystem: 'saman',
    tableOrField: 'اطلاعات هویتی/حساس خام Personel و Ashkhas (شماره کارت/حساب کامل، آدرس/تلفن غیرضروری)',
    reasonFa: 'برای حفظ محرمانگی داده‌ها، تنها کد و عنوان تفصیلی لازم جهت تطبیق دفتر معین نگهداری می‌شود.',
  },
  {
    sourceSystem: 'saman',
    tableOrField: 'خروجی غیر استاندارد Saman_AllTables.csv',
    reasonFa: 'JSON ستون دوم استاندارد نیست و صرفاً برای ممیزی اولیه استفاده شده؛ دریافت عملیاتی فقط از .sda با خواندن فقط‌خواندنی انجام می‌شود.',
  },
  {
    sourceSystem: 'sepidar',
    tableOrField: 'رمز عبور، PassPhrase، IP داخلی SQL، پورت‌های COM/Serial و شماره کامل کارت/حساب بانکی',
    reasonFa: 'محدودیت امنیتی و محرمانگی؛ فقط شناسه‌های پایدار و کلیدهای ماسک‌شده در Staging نگهداری می‌شوند.',
  },
  {
    sourceSystem: 'sepidar',
    tableOrField: 'انتقال کامل دیتابیس (SELECT * / تمامی جداول SQL Server)',
    reasonFa: 'صرفاً ستون‌های Allowlist تأییدشده خوانده می‌شوند تا از نشت داده و وابستگی به ساختارهای ناشناخته جلوگیری شود.',
  },
  {
    sourceSystem: 'sepidar',
    tableOrField: 'تفسیر خودکار State / SaleType / PaymentType نگاشت‌نشده',
    reasonFa: 'هیچ کد وضعیتی حدس زده نمی‌شود؛ اسناد دارای وضعیت نامشخص در قرنطینه Staging باقی می‌مانند.',
  },
];

// ============================================================================
// Standard Iranian 3-Level Chart of Accounts Seed (Opt-In 1-Click Initialization)
// ============================================================================

export interface CoaSeedItem {
  code: string;
  parentCode: string | null;
  title: string;
  level: AccountLevel;
  category: AccountCategory;
  nature: AccountNature;
  isPostable: boolean;
  requiresSubledger?: boolean;
  allowedSubledgerTypes?: AccSubledgerType[];
  requiresCostCenter?: boolean;
}

export const DEFAULT_IRANIAN_COA_SEED: CoaSeedItem[] = [
  // Group 1: دارایی‌های جاری
  { code: '1', parentCode: null, title: 'دارایی‌های جاری', level: 1, category: 'asset', nature: 'debit', isPostable: false },
  { code: '11', parentCode: '1', title: 'موجودی نقد و بانک', level: 2, category: 'asset', nature: 'debit', isPostable: false },
  { code: '1101', parentCode: '11', title: 'صندوق‌های نقدی', level: 3, category: 'asset', nature: 'debit', isPostable: true, requiresSubledger: true, allowedSubledgerTypes: ['cash'] },
  { code: '1102', parentCode: '11', title: 'حساب‌های بانکی', level: 3, category: 'asset', nature: 'debit', isPostable: true, requiresSubledger: true, allowedSubledgerTypes: ['bank'] },
  { code: '1103', parentCode: '11', title: 'وجوه در راه و کارت‌خوان (POS)', level: 3, category: 'asset', nature: 'debit', isPostable: true, requiresSubledger: true, allowedSubledgerTypes: ['pos', 'bank'] },
  { code: '12', parentCode: '1', title: 'حساب‌ها و اسناد دریافتنی تجاری', level: 2, category: 'asset', nature: 'debit', isPostable: false },
  { code: '1201', parentCode: '12', title: 'حساب‌های دریافتنی تجاری (مشتریان)', level: 3, category: 'asset', nature: 'debit', isPostable: true, requiresSubledger: true, allowedSubledgerTypes: ['customer', 'other'] },
  { code: '1202', parentCode: '12', title: 'اسناد دریافتنی (چک‌های نزد صندوق/بانک)', level: 3, category: 'asset', nature: 'debit', isPostable: true, requiresSubledger: true, allowedSubledgerTypes: ['customer', 'other'] },
  { code: '13', parentCode: '1', title: 'موجودی مواد و کالا', level: 2, category: 'asset', nature: 'debit', isPostable: false },
  { code: '1301', parentCode: '13', title: 'موجودی مواد اولیه', level: 3, category: 'asset', nature: 'debit', isPostable: true, allowedSubledgerTypes: ['warehouse', 'item'] },
  { code: '1302', parentCode: '13', title: 'کالای در جریان ساخت (WIP)', level: 3, category: 'asset', nature: 'debit', isPostable: true, allowedSubledgerTypes: ['warehouse', 'item'] },
  { code: '1303', parentCode: '13', title: 'موجودی محصول نهایی و کالای خریداری‌شده', level: 3, category: 'asset', nature: 'debit', isPostable: true, allowedSubledgerTypes: ['warehouse', 'item'] },
  { code: '14', parentCode: '1', title: 'پیش‌پرداخت‌ها و مالیات بر ارزش افزوده خرید', level: 2, category: 'asset', nature: 'debit', isPostable: false },
  { code: '1401', parentCode: '14', title: 'پیش‌پرداخت به تأمین‌کنندگان و هزینه‌ها', level: 3, category: 'asset', nature: 'debit', isPostable: true, allowedSubledgerTypes: ['supplier', 'other'] },
  { code: '1402', parentCode: '14', title: 'مالیات و عوارض ارزش افزوده خرید', level: 3, category: 'asset', nature: 'debit', isPostable: true },

  // Group 2: دارایی‌های غیرجاری
  { code: '2', parentCode: null, title: 'دارایی‌های غیرجاری', level: 1, category: 'asset', nature: 'debit', isPostable: false },
  { code: '21', parentCode: '2', title: 'دارایی‌های ثابت مشهود', level: 2, category: 'asset', nature: 'debit', isPostable: false },
  { code: '2101', parentCode: '21', title: 'ماشین‌آلات و تجهیزات تولید', level: 3, category: 'asset', nature: 'debit', isPostable: true },
  { code: '2102', parentCode: '21', title: 'اثاثیه، تجهیزات اداری و فروشگاهی', level: 3, category: 'asset', nature: 'debit', isPostable: true },
  { code: '22', parentCode: '2', title: 'استهلاک انباشته دارایی‌های ثابت', level: 2, category: 'asset', nature: 'credit', isPostable: false },
  { code: '2201', parentCode: '22', title: 'استهلاک انباشته ماشین‌آلات و تجهیزات', level: 3, category: 'asset', nature: 'credit', isPostable: true },

  // Group 3: بدهی‌ها
  { code: '3', parentCode: null, title: 'بدهی‌های جاری و غیرجاری', level: 1, category: 'liability', nature: 'credit', isPostable: false },
  { code: '31', parentCode: '3', title: 'حساب‌ها و اسناد پرداختنی تجاری', level: 2, category: 'liability', nature: 'credit', isPostable: false },
  { code: '3101', parentCode: '31', title: 'حساب‌های پرداختنی تجاری (تأمین‌کنندگان و بستانکاران)', level: 3, category: 'liability', nature: 'credit', isPostable: true, requiresSubledger: true, allowedSubledgerTypes: ['supplier', 'other'] },
  { code: '3102', parentCode: '31', title: 'اسناد پرداختنی (چک‌های صادره وصول‌نشده)', level: 3, category: 'liability', nature: 'credit', isPostable: true, requiresSubledger: true, allowedSubledgerTypes: ['supplier', 'other'] },
  { code: '32', parentCode: '3', title: 'سایر حساب‌های پرداختنی (حقوق، بیمه، مالیات)', level: 2, category: 'liability', nature: 'credit', isPostable: false },
  { code: '3201', parentCode: '32', title: 'حقوق و دستمزد پرداختنی', level: 3, category: 'liability', nature: 'credit', isPostable: true, allowedSubledgerTypes: ['personnel', 'other'] },
  { code: '3202', parentCode: '32', title: 'حق بیمه تأمین اجتماعی پرداختنی', level: 3, category: 'liability', nature: 'credit', isPostable: true },
  { code: '3203', parentCode: '32', title: 'مالیات حقوق و مالیات تکلیفی پرداختنی', level: 3, category: 'liability', nature: 'credit', isPostable: true },
  { code: '3204', parentCode: '32', title: 'مالیات و عوارض ارزش افزوده فروش', level: 3, category: 'liability', nature: 'credit', isPostable: true },
  { code: '3205', parentCode: '32', title: 'پیش‌دریافت از مشتریان', level: 3, category: 'liability', nature: 'credit', isPostable: true, allowedSubledgerTypes: ['customer', 'other'] },

  // Group 4: حقوق صاحبان سهام
  { code: '4', parentCode: null, title: 'حقوق صاحبان سهام', level: 1, category: 'equity', nature: 'credit', isPostable: false },
  { code: '41', parentCode: '4', title: 'سرمایه و جاری شرکا', level: 2, category: 'equity', nature: 'credit', isPostable: false },
  { code: '4101', parentCode: '41', title: 'سرمایه ثبت‌شده', level: 3, category: 'equity', nature: 'credit', isPostable: true, allowedSubledgerTypes: ['shareholder'] },
  { code: '4102', parentCode: '41', title: 'جاری شرکا / سهامداران', level: 3, category: 'equity', nature: 'credit', isPostable: true, allowedSubledgerTypes: ['shareholder'] },
  { code: '42', parentCode: '4', title: 'سود و زیان انباشته و خلاصه سود و زیان', level: 2, category: 'equity', nature: 'credit', isPostable: false },
  { code: '4201', parentCode: '42', title: 'سود و زیان انباشته', level: 3, category: 'equity', nature: 'credit', isPostable: true },
  { code: '4202', parentCode: '42', title: 'خلاصه سود و زیان دوره', level: 3, category: 'equity', nature: 'credit', isPostable: true },

  // Group 5: درآمدها و فروش
  { code: '5', parentCode: null, title: 'درآمدها و فروش', level: 1, category: 'revenue', nature: 'credit', isPostable: false },
  { code: '51', parentCode: '5', title: 'فروش محصولات و کالا', level: 2, category: 'revenue', nature: 'credit', isPostable: false },
  { code: '5101', parentCode: '51', title: 'فروش حضوری و صندوق', level: 3, category: 'revenue', nature: 'credit', isPostable: true },
  { code: '5102', parentCode: '51', title: 'فروش آنلاین و سفارش‌ها', level: 3, category: 'revenue', nature: 'credit', isPostable: true },
  { code: '52', parentCode: '5', title: 'تخفیفات و برگشت از فروش', level: 2, category: 'revenue', nature: 'debit', isPostable: false },
  { code: '5201', parentCode: '52', title: 'برگشت از فروش', level: 3, category: 'revenue', nature: 'debit', isPostable: true },
  { code: '5202', parentCode: '52', title: 'تخفیفات نقدی و وفاداری فروش', level: 3, category: 'revenue', nature: 'debit', isPostable: true },

  // Group 6: بهای تمام‌شده و تولید
  { code: '6', parentCode: null, title: 'بهای تمام‌شده کالای فروش‌رفته و تولید', level: 1, category: 'cogs', nature: 'debit', isPostable: false },
  { code: '61', parentCode: '6', title: 'بهای تمام‌شده', level: 2, category: 'cogs', nature: 'debit', isPostable: false },
  { code: '6101', parentCode: '61', title: 'بهای تمام‌شده محصولات فروش‌رفته', level: 3, category: 'cogs', nature: 'debit', isPostable: true },
  { code: '6102', parentCode: '61', title: 'ضایعات و برگشتی تولید', level: 3, category: 'cogs', nature: 'debit', isPostable: true, requiresCostCenter: false },

  // Group 7: هزینه‌های عملیاتی، توزیع، اداری و مالی
  { code: '7', parentCode: null, title: 'هزینه‌های عملیاتی، اداری و مالی', level: 1, category: 'expense', nature: 'debit', isPostable: false },
  { code: '71', parentCode: '7', title: 'هزینه‌های عملیاتی و تولیدی (سربار)', level: 2, category: 'expense', nature: 'debit', isPostable: false },
  { code: '7101', parentCode: '71', title: 'هزینه حقوق، دستمزد و بیمه کارفرما', level: 3, category: 'expense', nature: 'debit', isPostable: true, requiresCostCenter: false },
  { code: '7102', parentCode: '71', title: 'هزینه اجاره، آب، برق، گاز و انرژی', level: 3, category: 'expense', nature: 'debit', isPostable: true },
  { code: '7103', parentCode: '71', title: 'هزینه تعمیرات، نگهداری و ملزومات تولید', level: 3, category: 'expense', nature: 'debit', isPostable: true },
  { code: '72', parentCode: '7', title: 'هزینه‌های توزیع، فروش و بازاریابی', level: 2, category: 'expense', nature: 'debit', isPostable: false },
  { code: '7201', parentCode: '72', title: 'هزینه حمل، پیک و بسته‌بندی فروش', level: 3, category: 'expense', nature: 'debit', isPostable: true },
  { code: '7202', parentCode: '72', title: 'هزینه تبلیغات و بازاریابی', level: 3, category: 'expense', nature: 'debit', isPostable: true },
  { code: '73', parentCode: '7', title: 'هزینه‌های اداری و عمومی', level: 2, category: 'expense', nature: 'debit', isPostable: false },
  { code: '7301', parentCode: '73', title: 'هزینه‌های اداری، ملزومات و خدمات عمومی', level: 3, category: 'expense', nature: 'debit', isPostable: true },
  { code: '7302', parentCode: '73', title: 'هزینه استهلاک دارایی‌های ثابت', level: 3, category: 'expense', nature: 'debit', isPostable: true },
  { code: '74', parentCode: '7', title: 'هزینه‌های مالی و کارمزد بانکی', level: 2, category: 'expense', nature: 'debit', isPostable: false },
  { code: '7401', parentCode: '74', title: 'کارمزدهای بانکی و هزینه‌های مالی', level: 3, category: 'expense', nature: 'debit', isPostable: true },
  { code: '75', parentCode: '7', title: 'برگشت از هزینه‌ها', level: 2, category: 'expense', nature: 'credit', isPostable: false },
  { code: '7501', parentCode: '75', title: 'برگشت و تعدیل هزینه‌ها', level: 3, category: 'expense', nature: 'credit', isPostable: true },

  // Group 8: حساب‌های انتظامی
  { code: '8', parentCode: null, title: 'حساب‌های انتظامی', level: 1, category: 'off_balance', nature: 'debit', isPostable: false },
  { code: '81', parentCode: '8', title: 'حساب‌های انتظامی و تضمینات', level: 2, category: 'off_balance', nature: 'debit', isPostable: false },
  { code: '8101', parentCode: '81', title: 'اسناد و چک‌های تضمینی نزد ما', level: 3, category: 'off_balance', nature: 'debit', isPostable: true },
  { code: '8102', parentCode: '81', title: 'طرف حساب‌های انتظامی', level: 3, category: 'off_balance', nature: 'credit', isPostable: true },
];

// ============================================================================
// Phase 0: Default Data Mapping Matrix Seed (Audit-Verified, Safe Staging-Only Default)
// ============================================================================

export const DEFAULT_PHASE0_MAPPING_SEED: Array<
  Omit<AccDataMappingMatrixRow, 'id' | 'branchId' | 'periodId' | 'approvedBy' | 'approvedAt' | 'version' | 'changeHistory' | 'updatedAt'>
> = [
  {
    sourceSystem: 'saman',
    installationId: null,
    sourceTable: 'dbo.sanad + dbo.radif (Gorooh=2, Kol=112)',
    sourceField: 'sanad.Code, radif.Serial, radif.Id, radif.Sum, radif.Date, radif.Rtype',
    stableSourceKey: 'saman::{installation}::{branch}::{period}::voucher::{sanad.Code}',
    approvedBusinessMeaning: 'خرید مستقیم مواد اولیه در سطح سند کامل و متوازن (مجموع signed radif.Sum = 0)',
    valueTypeAndUnit: 'مبلغ ریالی signed (بدون تبدیل ریال/تومان)',
    rawStatusValues: 'sanad.temporary: 0 (قطعی), 1 (موقت بدون ردیف), 255 (نامعلوم)',
    configuredStatusMeaning: 'فقط temporary=0 مجاز به بررسی؛ temporary=1 و 255 قرنطینه و غیرقابل posting',
    erpTargetEntity: 'acc_journal_vouchers (یا خرید ERP طبق Source Ownership)',
    erpTargetField: 'lines.debit / lines.credit',
    debitCreditRule: 'پس از تأیید قاعده Rtype و علامت Sum در سطح کل سند متوازن؛ نگاشت حساب به کدینگ ERP',
    subsystemEffect: 'تأیید قیمت خرید سامان کاملاً از موجودی انبار و دفترکل جداست.',
    deduplicationRule: 'UNIQUE(branch_id, period_id, source_key) در سطح sanad.Code',
    transferMode: 'staging_only',
    mappingStatus: 'pending_accountant_review',
  },
  {
    sourceSystem: 'saman',
    installationId: null,
    sourceTable: 'dbo.sanad + dbo.radif (Gorooh=2, Kol=114)',
    sourceField: 'sanad.Code, radif.Serial, radif.Id, radif.Sum, radif.Date',
    stableSourceKey: 'saman::{installation}::{branch}::{period}::voucher::{sanad.Code}',
    approvedBusinessMeaning: 'خرید مستقیم محصول نهایی خریداری‌شده (در سطح voucher کامل متوازن)',
    valueTypeAndUnit: 'مبلغ ریالی signed',
    rawStatusValues: 'sanad.temporary: 0 / 1 / 255',
    configuredStatusMeaning: 'فقط temporary=0 پس از تأیید نگاشت همه حساب‌های سند',
    erpTargetEntity: 'acc_journal_vouchers',
    erpTargetField: 'lines.account_id, lines.debit, lines.credit',
    debitCreditRule: 'بر اساس کدینگ نگاشت‌شده ERP؛ در صورت ناقص‌بودن حتی یک ردیف، کل سند متوقف می‌شود',
    subsystemEffect: 'بدون اثر خودکار بر موجودی یا قیمت COGS',
    deduplicationRule: 'کلید یکتای sanad.Code در شعبه و دوره',
    transferMode: 'staging_only',
    mappingStatus: 'pending_accountant_review',
  },
  {
    sourceSystem: 'saman',
    installationId: null,
    sourceTable: 'dbo.sanad + dbo.radif (Gorooh=12)',
    sourceField: 'sanad.Code, radif.Serial, radif.Kol, radif.Moin, radif.Id, radif.Sum',
    stableSourceKey: 'saman::{installation}::{branch}::{period}::voucher::{sanad.Code}',
    approvedBusinessMeaning: 'هزینه‌های ثبت‌شده در سامان (گروه ۱۲) – در قالب کل سند متوازن یا دفتر هزینه واقعی',
    valueTypeAndUnit: 'مبلغ ریالی signed',
    rawStatusValues: 'sanad.temporary=0',
    configuredStatusMeaning: 'انتخاب روش انتقال (سند دفترکل یا سند هزینه ERP) با Source Ownership',
    erpTargetEntity: 'acc_journal_vouchers / acc_expense_vouchers',
    erpTargetField: 'expense lines / journal lines',
    debitCreditRule: 'بدهکار حساب هزینه نگاشت‌شده (گروه ۷ ERP) / بستانکار صندوق، بانک یا بستانکاران (گروه ۶ سامان)',
    subsystemEffect: 'عدم دوباره‌شماری با دفتر هزینه ERP و عدم تغییر PeriodOverhead',
    deduplicationRule: 'کنترل کلید sanad.Code + پیشنهاد تکراری بر اساس تاریخ، مبلغ و طرف‌حساب',
    transferMode: 'staging_only',
    mappingStatus: 'pending_accountant_review',
  },
  {
    sourceSystem: 'saman',
    installationId: null,
    sourceTable: 'dbo.kol, dbo.moin, dbo.tafsili, dbo.Accounts',
    sourceField: 'Code, Name, Id, Dariaftani, Pardakhtani',
    stableSourceKey: 'saman::coa::{kol}/{moin}/{tafsili}',
    approvedBusinessMeaning: 'نمایش عنوان و نگاشت کدینگ سامان به کدینگ ERP (کدینگ سامان جایگزین ERP نمی‌شود)',
    valueTypeAndUnit: 'کد و عنوان متنی (بدون داده هویتی حساس)',
    rawStatusValues: 'فعال',
    configuredStatusMeaning: 'نگاشت دستی/کنترل‌شده با نسخه و تاریخچه تغییرات',
    erpTargetEntity: 'acc_external_account_mappings + acc_subledgers',
    erpTargetField: 'erp_account_id, erp_subledger_id',
    debitCreditRule: 'صرفاً جدول نگاشت (بدون ایجاد سند)',
    subsystemEffect: 'بدون تغییر در کدینگ ERP یا پرسنل',
    deduplicationRule: 'یکتا بر اساس شعبه + منبع + کد کل/معین/تفصیلی',
    transferMode: 'report_only',
    mappingStatus: 'pending_accountant_review',
  },
  {
    sourceSystem: 'sepidar',
    installationId: null,
    sourceTable: 'POS.SaleInvoice + POS.SaleInvoiceItem',
    sourceField: 'SaleInvoiceID, Date, Number, PartyRef, StockRef, SaleType, TotalPrice, TotalDiscount, TotalLoyaltyDiscount, TotalTax, TotalDuty, TotalNetPrice, State, IsReturn, OriginalSaleInvoiceRef',
    stableSourceKey: 'sepidar::{installation}::{branch}::{period}::sale_invoice::{SaleInvoiceID}',
    approvedBusinessMeaning: 'فاکتور فروش و مرجوعی صندوق سپیدار (مرجوعی با IsReturn جدا از فروش عادی)',
    valueTypeAndUnit: 'مبلغ ریالی (بدون تقسیم بر ۱۰)',
    rawStatusValues: 'State و SaleType خام SQL Server',
    configuredStatusMeaning: 'فقط وضعیت‌های نگاشت‌شده به confirmed/returned مجاز به بررسی؛ وضعیت نامعلوم متوقف',
    erpTargetEntity: 'sepidar_staging_records -> acc_journal_vouchers (در صورت تأیید Source Ownership)',
    erpTargetField: 'درآمد فروش / برگشت از فروش / تخفیف / مالیات / دریافتنی',
    debitCreditRule: 'فاکتور فروش جدا از وصول؛ تا تأیید حسابدار در نسخه اول Staging only',
    subsystemEffect: 'در نسخه اول هیچ اثر خودکاری بر انبار، خزانه یا دفترکل ندارد.',
    deduplicationRule: 'کلید یکتای SaleInvoiceID + کنترل هم‌پوشانی با فروش ERP و فروشگاه آنلاین',
    transferMode: 'staging_only',
    mappingStatus: 'pending_accountant_review',
  },
  {
    sourceSystem: 'sepidar',
    installationId: null,
    sourceTable: 'POS.Receipt + POS.ReceiptPOSItem + POS.ReceiptBankReceiptItem + POS.PartySettlement',
    sourceField: 'ReceiptID, Number, Type, State, Cash, Total, POSRef, BankAccountRef, SaleInvoiceRef, RemainingSettlementAmount',
    stableSourceKey: 'sepidar::{installation}::{branch}::{period}::receipt::{ReceiptID}',
    approvedBusinessMeaning: 'دریافت ترکیبی (نقد/کارت‌خوان/حواله بانکی) و تخصیص تسویه به فاکتورها',
    valueTypeAndUnit: 'مبلغ ریالی تفکیک‌شده به اجزای Cash / POS / Bank',
    rawStatusValues: 'Receipt.State و Receipt.Type خام',
    configuredStatusMeaning: 'IsSettled به‌تنهایی ملاک نیست؛ مانده فاکتور و تخصیص‌ها بررسی می‌شوند',
    erpTargetEntity: 'sepidar_staging_records -> خزانه‌داری / دفترکل (پس از تأیید)',
    erpTargetField: 'صندوق / کارت‌خوان / بانک (بدهکار) و مشتریان (بستانکار)',
    debitCreditRule: 'تفکیک اجزای نقد/POS/بانک؛ فقط یک بار روی مانده خزانه/دفترکل اثر بگذارد',
    subsystemEffect: 'نسخه اول Staging only بدون تغییر مانده خزانه ERP',
    deduplicationRule: 'کلید یکتای ReceiptID + شماره پیگیری تراکنش',
    transferMode: 'staging_only',
    mappingStatus: 'pending_accountant_review',
  },
  {
    sourceSystem: 'sepidar',
    installationId: null,
    sourceTable: 'POS.PurchaseInvoice + POS.PurchaseInvoiceItem + POS.Payment',
    sourceField: 'PurchaseInvoiceID, PurchaseInvoiceItemID, PaymentID, TotalNetPrice, RemainingPrice, State, IsReturn',
    stableSourceKey: 'sepidar::{installation}::{branch}::{period}::purchase_invoice::{PurchaseInvoiceID}',
    approvedBusinessMeaning: 'اسناد خرید و پرداخت ثبت‌شده در سپیدار (جدا از PaymentType و سفارش تدارکات)',
    valueTypeAndUnit: 'مبلغ ریالی',
    rawStatusValues: 'State و Type خام',
    configuredStatusMeaning: 'فقط وضعیت‌های تأییدشده در جدول نگاشت وضعیت سپیدار',
    erpTargetEntity: 'sepidar_staging_records',
    erpTargetField: 'سربرگ و اقلام خرید/پرداخت',
    debitCreditRule: 'تفکیک فاکتور خرید از سند پرداخت؛ پیش‌فرض Staging only',
    subsystemEffect: 'بدون اثر خودکار بر موجودی، قیمت و بستانکاران ERP',
    deduplicationRule: 'کلید یکتای PurchaseInvoiceID / PaymentID + کنترل هم‌پوشانی با سامان و ERP',
    transferMode: 'staging_only',
    mappingStatus: 'pending_accountant_review',
  },
  {
    sourceSystem: 'erp_subsystem',
    installationId: 'erp',
    sourceTable: 'acc_expense_vouchers (دفتر هزینه واقعی ERP)',
    sourceField: 'expense_no, invoice_no, expense_date, lines[], payment_mode, net_total',
    stableSourceKey: 'erp::erp::{branch}::{period}::expense::{expense.id}',
    approvedBusinessMeaning: 'سند واقعی هزینه چندردیفه با پیش‌نمایش سند دوبل و تفکیک پرداخت از ثبت هزینه',
    valueTypeAndUnit: 'ریال صحیح (Integer Rials)',
    rawStatusValues: 'draft / pending_approval / approved / partially_paid / settled / rejected / voided',
    configuredStatusMeaning: 'تأییدکننده مجاز سند دوبل را قطعی می‌کند؛ پرداخت بعدی فقط بدهی طرف‌حساب را تسویه می‌کند',
    erpTargetEntity: 'acc_journal_vouchers + treasuryPayments (اختیاری بدون دوباره‌شماری)',
    erpTargetField: 'بدهکار حساب هزینه (+مالیات) / بستانکار صندوق-بانک-چک یا بستانکاران',
    debitCreditRule: 'توازن کامل ریالی؛ هزینه فقط یک بار در زمان تأیید فاکتور هزینه ثبت می‌شود',
    subsystemEffect: 'کاملاً مجزا از PeriodOverhead (خلاصه ماهانه سربار)',
    deduplicationRule: 'UNIQUE source_key + کنترل شماره فاکتور/تاریخ/طرف‌حساب/مبلغ تکراری',
    transferMode: 'operational_plus_journal',
    mappingStatus: 'approved',
  },
];

// ============================================================================
// Stage 2 (Phases 3-8): Bridges, Drift Control, Fixed Assets, Tax & Reconciliation
// ============================================================================

export type AccBridgeKey =
  | 'treasury_receipt'
  | 'treasury_payment'
  | 'treasury_transfer'
  | 'erp_sales'
  | 'erp_purchase'
  | 'erp_inventory_adjustment'
  | 'erp_production_cogs'
  | 'erp_payroll'
  | 'sepidar_sales'
  | 'sepidar_receipts'
  | 'sepidar_purchases'
  | 'sepidar_payments';

export const BRIDGE_KEY_LABELS_FA: Record<AccBridgeKey, string> = {
  treasury_receipt: 'خزانه‌داری — دریافت وجوه (نقد/بانک/POS/چک)',
  treasury_payment: 'خزانه‌داری — پرداخت وجوه (به‌جز پرداخت‌های متصل به دفتر هزینه)',
  treasury_transfer: 'خزانه‌داری — انتقال بین حساب‌های نقد و بانک',
  erp_sales: 'فروش ERP — ثبت اسناد فروش و تخفیفات',
  erp_purchase: 'خرید ERP — فاکتورهای خرید مستقیم و تدارکات',
  erp_inventory_adjustment: 'انبار ERP — تعدیلات و کسری/اضافی انبارگردانی',
  erp_production_cogs: 'تولید و بهای تمام‌شده ERP (مرجع انحصاری تولید)',
  erp_payroll: 'حقوق و دستمزد ERP — لیست ماهانه حقوق و بیمه',
  sepidar_sales: 'صندوق سپیدار — فاکتور فروش و مرجوعی تأییدشده',
  sepidar_receipts: 'صندوق سپیدار — دریافت‌های تفکیک‌شده (نقد/POS/بانک)',
  sepidar_purchases: 'صندوق سپیدار — فاکتور خرید تأییدشده',
  sepidar_payments: 'صندوق سپیدار — پرداخت‌های تأییدشده (نقد/حواله/چک)',
};

export interface AccSubsystemBridgeConfig {
  id: string;
  branchId: string;
  periodId: string;
  bridgeKey: AccBridgeKey;
  isEnabled: boolean; // Default FALSE until accountant configures & approves
  debitAccountId: string | null;
  creditAccountId: string | null;
  secondaryAccountId: string | null; // e.g., discount / tax / POS / cash split
  tertiaryAccountId: string | null;  // e.g., VAT / return / insurance payable
  quaternaryAccountId: string | null; // e.g., withholding tax / bank account
  notes?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  updatedAt: string;
}

export type AccDriftStatus = 'synced' | 'drift_detected' | 'reversed_for_repost';

export interface AccExternalPostLink {
  id: string;
  branchId: string;
  periodId: string;
  sourceSystem: 'saman' | 'sepidar' | 'erp_subsystem';
  sourceDocType: string;
  sourceDocId: string;
  sourceKey: string;
  sourcePayloadHash: string;
  latestPayloadHash: string;
  journalVoucherId: string;
  journalVoucherNo: string;
  driftStatus: AccDriftStatus;
  driftDetail?: string | null;
  postedBy: string;
  postedAt: string;
  lastCheckedAt: string;
}

export type AccDepreciationMethod = 'straight_line';
export type AccAssetStatus = 'active' | 'fully_depreciated' | 'disposed' | 'under_review';

export interface AccDepreciationRun {
  id: string;
  branchId: string;
  periodId: string;
  assetId: string;
  assetCode: string;
  assetTitle: string;
  jalaliMonth: number; // 1..12
  depreciationAmount: number;
  journalVoucherId: string;
  journalVoucherNo: string;
  postedBy: string;
  postedAt: string;
}

export interface AccTaxSettings {
  id: string;
  branchId: string;
  periodId: string;
  isApproved: boolean; // Must be explicitly approved by accountant; never guessed
  vatRatePercent: number | null; // Null until explicitly configured
  validFromDate?: string | null;
  validToDate?: string | null;
  vatInputAccountId: string | null;
  vatOutputAccountId: string | null;
  vatNonCreditableAccountId?: string | null;
  withholdingTaxAccountId: string | null;
  payrollTaxAccountId: string | null;
  employerInsuranceExpenseAccountId?: string | null;
  employerInsurancePayableAccountId?: string | null;
  workerInsurancePayableAccountId?: string | null;
  otherDeductionsPayableAccountId?: string | null;
  notes?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  updatedAt: string;
}


