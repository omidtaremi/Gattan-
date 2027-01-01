/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure Comparison Engine: ERP Payroll vs. Saman Accounting Payroll Vouchers.
 * Supports:
 *  - Exact voucher-item decomposition for Saman permanent payroll documents
 *    (worker 7%, employer 20%, unemployment 3%, total insurance 30%,
 *     insurance difference reversal 173/100, personnel account 123/101 split
 *     into main salary + supplementary items - deductions, and 152/1xx expense breakdown)
 *  - Voucher-level total & balance reconciliation
 *  - Per-person matching with typo-resilient linking via tafsiliId + sharh name extraction
 */

export interface ErpPayrollPersonSnapshot {
  employeeCode: string;
  nationalCode?: string | null;
  fullName: string;
  grossSalary: number;
  workerInsurance7: number;
  employerInsurance20: number;
  unemploymentInsurance3: number;
  totalInsurance30: number;
  payrollTax: number;
  deductionsAmount: number;
  payableAmount: number;
  totalPayrollCost: number;
  isInsuranceOnly?: boolean;
  isDailyWage?: boolean;
  // Optional detailed payroll calculation items for expense-line reconciliation
  baseSalary?: number;
  overtimePay?: number;
  holidayWorkPay?: number;
  fridayWorkPay?: number;
  housingAllowance?: number;
  foodAllowance?: number;
  childAllowance?: number;
  marriageAllowance?: number;
  seniorityBase?: number;
  monthlyEidi?: number;
  monthlyYearsBenefit?: number;
  otherBenefits?: number;
  extraInsuranceDeduction?: number;
  insuranceReceivableFromEmployee?: number;
}

export interface SamanPayrollPersonRef {
  personelId: string;
  personelCode?: string | null;
  fullName: string;
  nationalCode?: string | null;
  mobile?: string | null;
}

export interface SamanPayrollVoucherLineSummary {
  radifSerial: string;
  sanadCode: string;
  sanadNumber: string | null;
  dateJalali: string | null;
  refRaw: string | null;
  refCategory: string;
  kolCode: string | null;
  moinCode: string | null;
  tafsiliId: string | null;
  tafsiliCode: string | null;
  accountTitle: string;
  isExpensePayrollKol: boolean;
  isPayrollRefDoc: boolean;
  debitRial: number;
  creditRial: number;
  sharh: string | null;
}

export interface SamanPayrollDocSummary {
  sanadCode: string;
  sanadNumber: string | null;
  dateJalali: string | null;
  refRaw: string | null;
  refCategory: string;
  refCategoryLabelFa: string;
  linesCount: number;
  debitTotal: number;
  creditTotal: number;
  expensePayrollDebitTotal: number;
  expensePayrollCreditTotal: number;
  isBalanced: boolean;
}

export interface SamanPayrollLedgerSummaryResponse {
  branchId: string;
  periodId: string;
  includeAllPeriods: boolean;
  year: number;
  month: number;
  dateFrom: string;
  dateTo: string;
  configuredExpensePayrollKols: string[];
  vouchers: SamanPayrollDocSummary[];
  lines: SamanPayrollVoucherLineSummary[];
  personel: SamanPayrollPersonRef[];
  totals: {
    vouchersCount: number;
    payrollLinesCount: number;
    debitTotal: number;
    creditTotal: number;
    expensePayrollDebitTotal: number;
    expensePayrollCreditTotal: number;
    expensePayrollNetTotal: number;
    personelCount: number;
  };
  diagnostics: {
    hasPayrollRefDocs: boolean;
    hasExpensePayrollKolMapping: boolean;
    hasSamanPersonelTable: boolean;
    payrollDocsOtherMonthsCount: number;
  };
}

export type PayrollCompareMatchStatus = 'matched' | 'erp_only' | 'saman_only';
export type PayrollCompareMatchMethod = 'national_code' | 'employee_code' | 'name' | 'none';

export type SamanPayrollLineRole =
  | 'insurance_payable'
  | 'insurance_expense'
  | 'insurance_diff_reversal'
  | 'tax_payable'
  | 'personnel_account'
  | 'expense_salary'
  | 'other';

export interface PayrollExpenseBreakdownTotals {
  baseSalary: number;
  overtime: number;
  holidayWork: number;
  fridayWork: number;
  housingGrocery: number;
  bon: number;
  childAllowance: number;
  maritalAllowance: number;
  baseYears: number;
  yearsBenefit: number;
  eidi: number;
  otherBenefits: number;
  employerInsurance23: number;
  otherExpense: number;
}

export interface SamanVoucherBreakdownTotals {
  workerInsurance7: number;
  employerInsurance20: number;
  unemploymentInsurance3: number;
  totalInsurance30: number;
  expenseInsurance23: number;
  insuranceDiffReversal: number;
  payrollTax: number;
  netPayableTotal: number;
  basePayableCreditTotal: number;
  extraPayableCreditTotal: number;
  personnelDebitTotal: number;
  netExpenseTotal: number;
  voucherDebitTotal: number;
  voucherCreditTotal: number;
  isAllVouchersBalanced: boolean;
  estimatedInsuranceSplitCount: number;
  hasInsurancePayableLines: boolean;
  hasExpenseInsuranceLines: boolean;
  expenseItems: PayrollExpenseBreakdownTotals;
}

export interface ErpVoucherEquivalentTotals {
  grossSalary: number;
  workerInsurance7: number;
  employerInsurance20: number;
  unemploymentInsurance3: number;
  totalInsurance30: number;
  insuranceDiffReversal: number;
  payrollTax: number;
  netPayableTotal: number;
  totalPayrollCost: number;
  voucherDebitEquivalent: number;
  expenseItems: PayrollExpenseBreakdownTotals;
}

export interface PayrollComparePersonRow {
  key: string;
  matchStatus: PayrollCompareMatchStatus;
  matchMethod: PayrollCompareMatchMethod;
  employeeCode: string | null;
  nationalCode: string | null;
  fullName: string;
  isInsuranceOnly: boolean;
  isDailyWage: boolean;
  erp: {
    grossSalary: number;
    workerInsurance7: number;
    employerInsurance20: number;
    unemploymentInsurance3: number;
    totalInsurance30: number;
    payrollTax: number;
    deductionsAmount: number;
    payableAmount: number;
    totalPayrollCost: number;
    extraInsuranceDeduction: number;
  } | null;
  saman: {
    tafsiliCode: string | null;
    tafsiliId: string | null;
    personelCode: string | null;
    accountTitle: string;
    debitTotal: number;
    creditTotal: number;
    netCreditAmount: number;
    basePayableCredit: number;
    extraPayableCredit: number;
    personnelDebit: number;
    netPayable: number;
    workerInsurance7: number;
    employerInsurance20: number;
    unemploymentInsurance3: number;
    totalInsurance30: number;
    insuranceDiffReversal: number;
    isInsuranceEstimated: boolean;
    expensePayrollDebit: number;
    linesCount: number;
    sampleSanadCodes: string[];
    sampleSharh: string | null;
  } | null;
  /** ERP payableAmount minus Saman creditTotal (positive = ERP higher) */
  diffPayableVsCredit: number;
  /** ERP payableAmount minus Saman netPayable (123/101 credit - debit) */
  diffNetPayable: number;
  /** ERP totalPayrollCost minus Saman debitTotal (positive = ERP higher) */
  diffCostVsDebit: number;
  diffWorkerInsurance7: number;
  diffEmployerInsurance20: number;
  diffUnemploymentInsurance3: number;
  diffTotalInsurance30: number;
  hasVariance: boolean;
  insuranceHasVariance: boolean;
}

export interface PayrollComparisonResult {
  erpTotals: {
    count: number;
    grossSalary: number;
    workerInsurance7: number;
    employerInsurance20: number;
    unemploymentInsurance3: number;
    totalInsurance30: number;
    payrollTax: number;
    deductionsAmount: number;
    payableAmount: number;
    totalPayrollCost: number;
  };
  samanTotals: {
    vouchersCount: number;
    payrollLinesCount: number;
    personAssignedLinesCount: number;
    unassignedAggregateLinesCount: number;
    debitTotal: number;
    creditTotal: number;
    expensePayrollDebitTotal: number;
    expensePayrollCreditTotal: number;
    expensePayrollNetTotal: number;
    payableLinesCreditTotal: number;
  };
  erpBreakdown: ErpVoucherEquivalentTotals;
  samanBreakdown: SamanVoucherBreakdownTotals;
  differences: {
    /** ERP totalPayrollCost - Saman expensePayrollNetTotal */
    costVsSamanExpense: number;
    /** ERP payableAmount - Saman payableLinesCreditTotal (credit on matched person/payable lines) */
    payableVsSamanCredit: number;
    /** ERP grossSalary - Saman expensePayrollNetTotal */
    grossVsSamanExpense: number;
    /** ERP payableAmount - Saman netPayableTotal (123/101 credit - debit) */
    netPayableDiff: number;
    workerInsurance7Diff: number;
    employerInsurance20Diff: number;
    unemploymentInsurance3Diff: number;
    totalInsurance30Diff: number;
    insuranceDiffReversalDiff: number;
    payrollTaxDiff: number;
    voucherTotalDiff: number;
  };
  perPersonRows: PayrollComparePersonRow[];
  summary: {
    totalRows: number;
    matchedCount: number;
    matchedExactCount: number;
    matchedWithVarianceCount: number;
    insuranceVarianceCount: number;
    erpOnlyCount: number;
    samanOnlyCount: number;
  };
}

export function normalizeCompareDigits(input: unknown): string {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

export function normalizeCompareCode(input: unknown): string {
  const s = normalizeCompareDigits(input).trim().replace(/\s+/g, '');
  if (!s) return '';
  if (/^\d+$/.test(s)) {
    const stripped = s.replace(/^0+/, '');
    return stripped || '0';
  }
  return s.toLowerCase();
}

export function normalizeCompareNationalCode(input: unknown): string {
  const digits = normalizeCompareDigits(input).replace(/\D/g, '');
  if (digits.length < 8) return '';
  return digits.padStart(10, '0');
}

export function normalizeCompareName(input: unknown): string {
  if (input === null || input === undefined) return '';
  return normalizeCompareDigits(input)
    .replace(/[يیى]/g, 'ی')
    .replace(/[كک]/g, 'ک')
    .replace(/[ةۀ]/g, 'ه')
    .replace(/[أإآ]/g, 'ا')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/[^\u0600-\u06FFa-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function compactCompareName(normName: string): string {
  return normName.replace(/\s+/g, '');
}

function sortedTokensKey(normName: string): string {
  const tokens = normName.split(' ').filter(Boolean).sort();
  return tokens.join(' ');
}

function cleanSamanPersonAccountTitle(title: string): string {
  let raw = String(title || '').trim();
  // Strip trailing role descriptions after dot (e.g. "پ مولوی علی.وردست قناد")
  const dotIdx = raw.indexOf('.');
  if (dotIdx > 2 && !raw.includes('...')) {
    raw = raw.slice(0, dotIdx).trim();
  }
  // Strip leading "پ " or "پ-" prefix used for personnel accounts in Saman
  raw = raw.replace(/^پ\s*[-–—]?\s*/i, '').trim();
  return normalizeCompareName(raw);
}

/**
 * Extracts person full name prefix from Saman payroll sharh:
 * e.g. "حمید روستا- بابت حقوق-1405/01/01 تا 1405/01/31" -> "حمید روستا"
 * e.g. "بابت حقوق-1405/01/01 تا 1405/01/31" -> ""
 */
export function extractPersonNameFromPayrollSharh(sharh: string | null | undefined): string {
  if (!sharh) return '';
  const text = normalizeCompareDigits(sharh).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').trim();
  if (!text) return '';
  const match = text.match(/^(.+?)\s*[-–—]\s*بابت\s*(?:حقوق|بیمه|مالیات|عیدی|سنوات)/i);
  if (!match) return '';
  const rawPrefix = match[1].trim();
  if (/^(بابت|سند|جمع|حقوق|بیمه|مالیات|برگشت)/.test(normalizeCompareName(rawPrefix))) {
    return '';
  }
  return rawPrefix;
}

const GENERIC_NON_PERSON_TITLES = [
  'حقوق پرداختنی',
  'هزینه حقوق',
  'حقوق و دستمزد',
  'بیمه پرداختنی',
  'بیمه تامین اجتماعی',
  'سازمان تامین اجتماعی',
  'تامین اجتماعی',
  'مالیات حقوق',
  'اداره مالیات',
  'امور مالیاتی',
  'ذخیره سنوات',
  'ذخیره عیدی',
  'برگشت از هزینه',
  'ما به تفاوت بیمه',
  'مابه تفاوت بیمه',
  'مساعده',
  'وام پرسنل',
  'تنخواه',
  'بانک',
  'صندوق',
  'جمع کل',
  'سایر هزینه',
  'حق مسکن',
  'حق بن',
  'حق اولاد',
  'حق تاهل',
  'عیدی و پاداش',
  'سنوات',
  'اضافه کار',
  'تعطیل کار',
  'جمعه کار',
  'بیمه سهم کارفرما',
  'بیمه بیکاری',
];

function isLikelyAggregateAccountTitle(title: string): boolean {
  const norm = normalizeCompareName(title);
  if (!norm || norm.length < 2) return true;
  if (norm.startsWith('حساب ')) return true;
  for (const kw of GENERIC_NON_PERSON_TITLES) {
    if (norm === kw || (norm.includes(kw) && !norm.includes(' - '))) {
      return true;
    }
  }
  return false;
}

function extractTrailingPersonName(title: string): string {
  const norm = normalizeCompareName(title);
  if (!norm) return '';
  const parts = String(title || '').split(/[-–—:|/]/).map((p) => normalizeCompareName(p)).filter(Boolean);
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (last.length >= 3 && !isLikelyAggregateAccountTitle(last)) return last;
  }
  return cleanSamanPersonAccountTitle(title) || norm;
}

function makeEmptyExpenseBreakdown(): PayrollExpenseBreakdownTotals {
  return {
    baseSalary: 0,
    overtime: 0,
    holidayWork: 0,
    fridayWork: 0,
    housingGrocery: 0,
    bon: 0,
    childAllowance: 0,
    maritalAllowance: 0,
    baseYears: 0,
    yearsBenefit: 0,
    eidi: 0,
    otherBenefits: 0,
    employerInsurance23: 0,
    otherExpense: 0,
  };
}

export function classifySamanPayrollLine(line: SamanPayrollVoucherLineSummary): {
  role: SamanPayrollLineRole;
  expenseKey: keyof PayrollExpenseBreakdownTotals | null;
} {
  const normTitle = normalizeCompareName(line.accountTitle);
  const kol = normalizeCompareCode(line.kolCode);
  const moin = normalizeCompareCode(line.moinCode);
  const rawTitle = String(line.accountTitle || '').trim();

  // 1) Insurance difference reversal (e.g. 173/100 "برگشت از هزینه ما به تفاوت بیمه")
  if (
    normTitle.includes('ما به تفاوت بیمه') ||
    normTitle.includes('مابه تفاوت بیمه') ||
    normTitle.includes('برگشت از هزینه') ||
    (kol === '173' && moin === '100')
  ) {
    return { role: 'insurance_diff_reversal', expenseKey: null };
  }

  // 2) Social security insurance payable (e.g. 129/102 "حساب پرداختنی - بیمه تامین اجتماعی")
  if (
    normTitle.includes('بیمه تامین اجتماعی') ||
    normTitle.includes('تامین اجتماعی') ||
    normTitle.includes('بیمه پرداختنی') ||
    (kol === '129' && moin === '102')
  ) {
    return { role: 'insurance_payable', expenseKey: null };
  }

  // 3) Employer / unemployment insurance expense (e.g. 152/109 "هزینه حق بیمه سهم کارفرما")
  if (
    normTitle.includes('حق بیمه سهم کارفرما') ||
    normTitle.includes('بیمه سهم کارفرما') ||
    normTitle.includes('هزینه حق بیمه') ||
    normTitle.includes('بیمه بیکاری') ||
    (kol === '152' && moin === '109')
  ) {
    return { role: 'insurance_expense', expenseKey: 'employerInsurance23' };
  }

  // 4) Payroll tax payable
  if (
    normTitle.includes('مالیات حقوق') ||
    normTitle.includes('امور مالیاتی') ||
    normTitle.includes('اداره مالیات')
  ) {
    return { role: 'tax_payable', expenseKey: null };
  }

  // 5) Detailed payroll expense sub-accounts (e.g. 152/100..120)
  const isSalaryExpense =
    line.isExpensePayrollKol || kol === '152' || (normTitle.startsWith('هزینه ') && !normTitle.includes('برگشت'));
  if (isSalaryExpense && !/^پ\s/.test(rawTitle) && !(kol === '123' && moin === '101')) {
    if (normTitle.includes('حقوق پایه') || (kol === '152' && moin === '100')) {
      return { role: 'expense_salary', expenseKey: 'baseSalary' };
    }
    if (normTitle.includes('اضافه کار') || (kol === '152' && moin === '101')) {
      return { role: 'expense_salary', expenseKey: 'overtime' };
    }
    if (normTitle.includes('تعطیل کار') || (kol === '152' && moin === '120')) {
      return { role: 'expense_salary', expenseKey: 'holidayWork' };
    }
    if (normTitle.includes('جمعه کار') || (kol === '152' && moin === '119')) {
      return { role: 'expense_salary', expenseKey: 'fridayWork' };
    }
    if (normTitle.includes('مسکن') || normTitle.includes('خواربار') || (kol === '152' && moin === '105')) {
      return { role: 'expense_salary', expenseKey: 'housingGrocery' };
    }
    if (normTitle.includes('حق بن') || normTitle.includes('بن کارگری') || (kol === '152' && moin === '116')) {
      return { role: 'expense_salary', expenseKey: 'bon' };
    }
    if (normTitle.includes('حق اولاد') || (kol === '152' && moin === '106')) {
      return { role: 'expense_salary', expenseKey: 'childAllowance' };
    }
    if (normTitle.includes('تاهل') || (kol === '152' && moin === '118')) {
      return { role: 'expense_salary', expenseKey: 'maritalAllowance' };
    }
    if (normTitle.includes('پایه سنوات') || (kol === '152' && moin === '117')) {
      return { role: 'expense_salary', expenseKey: 'baseYears' };
    }
    if (normTitle.includes('سنوات پرسنل') || normTitle.includes('ذخیره سنوات') || (kol === '152' && moin === '110')) {
      return { role: 'expense_salary', expenseKey: 'yearsBenefit' };
    }
    if (normTitle.includes('عیدی') || (kol === '152' && moin === '107')) {
      return { role: 'expense_salary', expenseKey: 'eidi' };
    }
    if (normTitle.includes('مزایای متفرقه') || normTitle.includes('متفرقه') || (kol === '152' && moin === '115')) {
      return { role: 'expense_salary', expenseKey: 'otherBenefits' };
    }
    return { role: 'expense_salary', expenseKey: 'otherExpense' };
  }

  // 6) Personnel account (e.g. 123/101 "پ <نام>") or any person-assigned payable account
  const hasTafsili = Boolean(line.tafsiliCode || line.tafsiliId);
  if (
    (kol === '123' && moin === '101') ||
    /^پ\s+/.test(rawTitle) ||
    (hasTafsili && !isLikelyAggregateAccountTitle(line.accountTitle))
  ) {
    return { role: 'personnel_account', expenseKey: null };
  }

  return { role: 'other', expenseKey: null };
}

/**
 * Splits a person's insurance payable credit lines (e.g. 129/102) into
 * worker 7%, employer 20%, and unemployment 3% using exact 7:20:3 ratio matching.
 */
function splitInsurancePayableLines(
  insLines: Array<{ amount: number; sharh: string | null }>
): { worker7: number; employer20: number; unemployment3: number; total: number; estimated: boolean } {
  const positive = insLines.filter((l) => l.amount > 0);
  const total = positive.reduce((s, l) => s + l.amount, 0);
  if (positive.length === 0 || total <= 0) {
    return { worker7: 0, employer20: 0, unemployment3: 0, total: 0, estimated: false };
  }

  // Explicit label hints in sharh take priority if present
  let explicitW = 0;
  let explicitE = 0;
  let explicitU = 0;
  let explicitCount = 0;
  for (const l of positive) {
    const sh = normalizeCompareName(l.sharh || '');
    if (sh.includes('بیکاری')) {
      explicitU += l.amount;
      explicitCount++;
    } else if (sh.includes('سهم کارگر') || sh.includes('7%') || sh.includes('۷%')) {
      explicitW += l.amount;
      explicitCount++;
    } else if (sh.includes('سهم کارفرما') || sh.includes('20%') || sh.includes('۲۰%')) {
      explicitE += l.amount;
      explicitCount++;
    }
  }
  if (explicitCount === positive.length && explicitCount > 0) {
    return { worker7: explicitW, employer20: explicitE, unemployment3: explicitU, total, estimated: false };
  }

  // Exact 3-line Saman standard pattern (7 : 20 : 3)
  if (positive.length === 3) {
    const sorted = positive.map((l) => l.amount).sort((a, b) => a - b);
    const [uCand, wCand, eCand] = sorted;
    const errU = Math.abs(uCand / total - 3 / 30);
    const errW = Math.abs(wCand / total - 7 / 30);
    const errE = Math.abs(eCand / total - 20 / 30);
    if (Math.max(errU, errW, errE) <= 0.02) {
      return {
        worker7: wCand,
        employer20: eCand,
        unemployment3: uCand,
        total,
        estimated: false,
      };
    }
  }

  // Multiple of 3 lines (e.g. two vouchers for same person in one month): bucket by ratio to individual 7:20:3 triplets
  if (positive.length > 3 && positive.length % 3 === 0) {
    const sorted = positive.map((l) => l.amount).sort((a, b) => a - b);
    const groupSize = positive.length / 3;
    const uSum = sorted.slice(0, groupSize).reduce((s, v) => s + v, 0);
    const wSum = sorted.slice(groupSize, groupSize * 2).reduce((s, v) => s + v, 0);
    const eSum = sorted.slice(groupSize * 2).reduce((s, v) => s + v, 0);
    const errU = Math.abs(uSum / total - 3 / 30);
    const errW = Math.abs(wSum / total - 7 / 30);
    const errE = Math.abs(eSum / total - 20 / 30);
    if (Math.max(errU, errW, errE) <= 0.02) {
      return {
        worker7: wSum,
        employer20: eSum,
        unemployment3: uSum,
        total,
        estimated: false,
      };
    }
  }

  // Safe proportional estimate when Saman merges 30% into a single line or irregular count
  const wEst = Math.round((total * 7) / 30);
  const uEst = Math.round((total * 3) / 30);
  const eEst = total - wEst - uEst;
  return {
    worker7: wEst,
    employer20: eEst,
    unemployment3: uEst,
    total,
    estimated: true,
  };
}

/**
 * Splits a person's 23% employer insurance expense lines (e.g. 152/109) into 20% and 3%.
 */
function splitEmployerExpenseLines(
  lines: Array<{ amount: number }>
): { employer20: number; unemployment3: number; total: number; estimated: boolean } {
  const positive = lines.filter((l) => l.amount > 0);
  const total = positive.reduce((s, l) => s + l.amount, 0);
  if (positive.length === 0 || total <= 0) {
    return { employer20: 0, unemployment3: 0, total: 0, estimated: false };
  }
  if (positive.length === 2) {
    const [uCand, eCand] = positive.map((l) => l.amount).sort((a, b) => a - b);
    const errU = Math.abs(uCand / total - 3 / 23);
    const errE = Math.abs(eCand / total - 20 / 23);
    if (Math.max(errU, errE) <= 0.02) {
      return { employer20: eCand, unemployment3: uCand, total, estimated: false };
    }
  }
  const uEst = Math.round((total * 3) / 23);
  return { employer20: total - uEst, unemployment3: uEst, total, estimated: true };
}

function firstNameAbbrevMatches(aNorm: string, bNorm: string): boolean {
  const aParts = aNorm.split(' ').filter(Boolean);
  const bParts = bNorm.split(' ').filter(Boolean);
  if (aParts.length < 2 || bParts.length < 2) return false;
  const aLast = aParts[aParts.length - 1];
  const bLast = bParts[bParts.length - 1];
  if (aLast !== bLast) return false;
  const aFirst = aParts[0];
  const bFirst = bParts[0];
  if (aFirst.length >= 3 && bFirst.length >= 3) {
    if (aFirst.startsWith(bFirst) || bFirst.startsWith(aFirst)) return true;
  }
  return false;
}

export function compareErpAndSamanPayroll(
  erpRows: ErpPayrollPersonSnapshot[],
  samanSummary: SamanPayrollLedgerSummaryResponse | null,
  toleranceRial = 1000
): PayrollComparisonResult {
  const erpExpenseItems = makeEmptyExpenseBreakdown();
  const erpTotals = {
    count: erpRows.length,
    grossSalary: 0,
    workerInsurance7: 0,
    employerInsurance20: 0,
    unemploymentInsurance3: 0,
    totalInsurance30: 0,
    payrollTax: 0,
    deductionsAmount: 0,
    payableAmount: 0,
    totalPayrollCost: 0,
  };
  let erpInsuranceDiffReversal = 0;
  let erpVoucherDebitEquivalent = 0;

  for (const r of erpRows) {
    const gross = Math.round(r.grossSalary || 0);
    const w7 = Math.round(r.workerInsurance7 || 0);
    const e20 = Math.round(r.employerInsurance20 || 0);
    const u3 = Math.round(r.unemploymentInsurance3 || 0);
    const ins30 = Math.round(r.totalInsurance30 || w7 + e20 + u3);
    const emp23 = e20 + u3;
    const tax = Math.round(r.payrollTax || 0);
    const ded = Math.round(r.deductionsAmount || 0);
    const payable = Math.round(r.payableAmount || 0);
    const totalCost = Math.round(r.totalPayrollCost || 0);
    const eidi = Math.round(r.monthlyEidi || 0);
    const years = Math.round(r.monthlyYearsBenefit || 0);
    const extraInsDed = Math.round(r.extraInsuranceDeduction || 0);

    erpTotals.grossSalary += gross;
    erpTotals.workerInsurance7 += w7;
    erpTotals.employerInsurance20 += e20;
    erpTotals.unemploymentInsurance3 += u3;
    erpTotals.totalInsurance30 += ins30;
    erpTotals.payrollTax += tax;
    erpTotals.deductionsAmount += ded;
    erpTotals.payableAmount += payable;
    erpTotals.totalPayrollCost += totalCost;

    if (r.isInsuranceOnly) {
      erpInsuranceDiffReversal += emp23;
      erpVoucherDebitEquivalent += emp23 + ins30;
    } else {
      erpInsuranceDiffReversal += extraInsDed;
      erpVoucherDebitEquivalent += gross + eidi + years + emp23;
    }

    erpExpenseItems.baseSalary += Math.round(r.baseSalary || 0);
    erpExpenseItems.overtime += Math.round(r.overtimePay || 0);
    erpExpenseItems.holidayWork += Math.round(r.holidayWorkPay || 0);
    erpExpenseItems.fridayWork += Math.round(r.fridayWorkPay || 0);
    erpExpenseItems.housingGrocery += Math.round(r.housingAllowance || 0);
    erpExpenseItems.bon += Math.round(r.foodAllowance || 0);
    erpExpenseItems.childAllowance += Math.round(r.childAllowance || 0);
    erpExpenseItems.maritalAllowance += Math.round(r.marriageAllowance || 0);
    erpExpenseItems.baseYears += Math.round(r.seniorityBase || 0);
    erpExpenseItems.yearsBenefit += years;
    erpExpenseItems.eidi += eidi;
    erpExpenseItems.otherBenefits += Math.round(r.otherBenefits || 0);
    erpExpenseItems.employerInsurance23 += emp23;
  }

  // Index ERP personnel for matching
  const erpByNational = new Map<string, ErpPayrollPersonSnapshot>();
  const erpByCode = new Map<string, ErpPayrollPersonSnapshot>();
  const erpByName = new Map<string, ErpPayrollPersonSnapshot>();
  const erpByCompactName = new Map<string, ErpPayrollPersonSnapshot>();
  const erpBySortedTokens = new Map<string, ErpPayrollPersonSnapshot[]>();

  for (const r of erpRows) {
    const nc = normalizeCompareNationalCode(r.nationalCode);
    if (nc && !erpByNational.has(nc)) erpByNational.set(nc, r);
    const ec = normalizeCompareCode(r.employeeCode);
    if (ec && !erpByCode.has(ec)) erpByCode.set(ec, r);
    const nm = normalizeCompareName(r.fullName);
    if (nm) {
      if (!erpByName.has(nm)) erpByName.set(nm, r);
      const cnm = compactCompareName(nm);
      if (cnm && !erpByCompactName.has(cnm)) erpByCompactName.set(cnm, r);
      const stk = sortedTokensKey(nm);
      if (stk) {
        const list = erpBySortedTokens.get(stk) || [];
        list.push(r);
        erpBySortedTokens.set(stk, list);
      }
    }
  }

  // Index Saman personel table
  const spByCode = new Map<string, SamanPayrollPersonRef>();
  const spById = new Map<string, SamanPayrollPersonRef>();
  const spByName = new Map<string, SamanPayrollPersonRef>();
  for (const p of samanSummary?.personel || []) {
    const idKey = normalizeCompareCode(p.personelId);
    if (idKey && !spById.has(idKey)) spById.set(idKey, p);
    const cKey = normalizeCompareCode(p.personelCode);
    if (cKey && !spByCode.has(cKey)) spByCode.set(cKey, p);
    const nmKey = normalizeCompareName(p.fullName);
    if (nmKey && !spByName.has(nmKey)) spByName.set(nmKey, p);
  }

  const allLines = samanSummary?.lines || [];

  // Pass 1: Build tafsiliKey -> clean full name from sharh so typo'd/abbreviated Saman tafsili titles
  // (e.g. "پ شیروای نرجس", "پ عبدی", "پ مولوی علی.وردست قناد") link accurately to their clean sharh name!
  const tafsiliToSharhName = new Map<string, string>();
  const tafsiliToRawTitle = new Map<string, string>();
  for (const line of allLines) {
    const cls = classifySamanPayrollLine(line);
    if (cls.role !== 'personnel_account') continue;
    const tKey = normalizeCompareCode(line.tafsiliCode || line.tafsiliId);
    if (!tKey) continue;
    if (!tafsiliToRawTitle.has(tKey) && line.accountTitle) {
      tafsiliToRawTitle.set(tKey, line.accountTitle);
    }
    const fromSharh = extractPersonNameFromPayrollSharh(line.sharh);
    if (fromSharh && !tafsiliToSharhName.has(tKey)) {
      tafsiliToSharhName.set(tKey, fromSharh);
    }
  }

  const findErpByNameSmart = (rawName: string): ErpPayrollPersonSnapshot | null => {
    const nm = normalizeCompareName(rawName);
    if (!nm || nm.length < 2) return null;
    const exact = erpByName.get(nm) || erpByCompactName.get(compactCompareName(nm));
    if (exact) return exact;
    // Token-order-insensitive match (e.g. "پ طارمی حسین" <-> "حسین طارمی")
    const stk = sortedTokensKey(nm);
    if (stk) {
      const candidates = erpBySortedTokens.get(stk);
      if (candidates && candidates.length === 1) return candidates[0];
    }
    // Abbreviated first name match (e.g. "عبدا... مقتدری" <-> "عبدالله مقتدری")
    let abbrevMatch: ErpPayrollPersonSnapshot | null = null;
    let abbrevCount = 0;
    for (const r of erpRows) {
      if (firstNameAbbrevMatches(nm, normalizeCompareName(r.fullName))) {
        abbrevMatch = r;
        abbrevCount++;
        if (abbrevCount > 1) break;
      }
    }
    if (abbrevCount === 1 && abbrevMatch) return abbrevMatch;
    return null;
  };

  interface SamanBucket {
    key: string;
    matchedErpCode: string | null;
    matchMethod: PayrollCompareMatchMethod;
    tafsiliCode: string | null;
    tafsiliId: string | null;
    personelCode: string | null;
    nationalCode: string | null;
    accountTitle: string;
    debitTotal: number;
    creditTotal: number;
    basePayableCredit: number;
    extraPayableCredit: number;
    personnelDebit: number;
    insurancePayableLines: Array<{ sanadCode: string; amount: number; sharh: string | null }>;
    insuranceExpenseLines: Array<{ sanadCode: string; amount: number }>;
    insuranceDiffReversal: number;
    expensePayrollDebit: number;
    linesCount: number;
    sanadSet: Set<string>;
    sampleSharh: string | null;
  }

  const buckets = new Map<string, SamanBucket>();
  const ensureBucket = (
    key: string,
    init: {
      matchedErpCode: string | null;
      matchMethod: PayrollCompareMatchMethod;
      tafsiliCode: string | null;
      tafsiliId: string | null;
      personelCode: string | null;
      nationalCode: string | null;
      accountTitle: string;
    }
  ): SamanBucket => {
    let b = buckets.get(key);
    if (!b) {
      b = {
        key,
        ...init,
        debitTotal: 0,
        creditTotal: 0,
        basePayableCredit: 0,
        extraPayableCredit: 0,
        personnelDebit: 0,
        insurancePayableLines: [],
        insuranceExpenseLines: [],
        insuranceDiffReversal: 0,
        expensePayrollDebit: 0,
        linesCount: 0,
        sanadSet: new Set(),
        sampleSharh: null,
      };
      buckets.set(key, b);
    }
    return b;
  };

  let personAssignedLinesCount = 0;
  let unassignedAggregateLinesCount = 0;
  let payableLinesCreditTotal = 0;
  let basePayableCreditTotal = 0;
  let extraPayableCreditTotal = 0;
  let personnelDebitTotal = 0;
  let samanExpenseInsurance23 = 0;
  let samanInsuranceDiffReversal = 0;
  let samanPayrollTax = 0;
  const samanExpenseItems = makeEmptyExpenseBreakdown();
  let hasInsurancePayableLines = false;
  let hasExpenseInsuranceLines = false;

  const resolveLineOwner = (
    line: SamanPayrollVoucherLineSummary,
    role: SamanPayrollLineRole
  ): {
    bucketKey: string;
    matchedErp: ErpPayrollPersonSnapshot | null;
    matchMethod: PayrollCompareMatchMethod;
    personRef: SamanPayrollPersonRef | null;
    displayName: string;
    isAggregate: boolean;
  } => {
    const sharhPersonName = extractPersonNameFromPayrollSharh(line.sharh);
    const tafCodeNorm = normalizeCompareCode(line.tafsiliCode);
    const tafIdNorm = normalizeCompareCode(line.tafsiliId);
    const tafKey = normalizeCompareCode(line.tafsiliCode || line.tafsiliId);

    const linkedSharhName = role === 'personnel_account' && tafKey ? tafsiliToSharhName.get(tafKey) || '' : '';
    const cleanedTitleName =
      role === 'personnel_account'
        ? cleanSamanPersonAccountTitle(line.accountTitle)
        : extractTrailingPersonName(line.accountTitle);

    const nameCandidates =
      role === 'personnel_account'
        ? [sharhPersonName, linkedSharhName, cleanedTitleName].filter(Boolean)
        : [sharhPersonName].filter(Boolean);

    const sp =
      (role === 'personnel_account' && tafCodeNorm && spByCode.get(tafCodeNorm)) ||
      (role === 'personnel_account' && tafIdNorm && spById.get(tafIdNorm)) ||
      (role === 'personnel_account' && tafIdNorm && spByCode.get(tafIdNorm)) ||
      nameCandidates.map((nm) => spByName.get(normalizeCompareName(nm))).find(Boolean) ||
      null;

    // 1) National code match (highest confidence)
    if (sp?.nationalCode) {
      const nc = normalizeCompareNationalCode(sp.nationalCode);
      const found = nc ? erpByNational.get(nc) : undefined;
      if (found) {
        return {
          bucketKey: `erp:${found.employeeCode}`,
          matchedErp: found,
          matchMethod: 'national_code',
          personRef: sp,
          displayName: found.fullName,
          isAggregate: false,
        };
      }
    }

    // 2) Employee / personel code match (only for personnel accounts, never for GL expense/insurance codes!)
    if (role === 'personnel_account') {
      for (const rawCode of [sp?.personelCode, line.tafsiliCode, line.tafsiliId]) {
        const c = normalizeCompareCode(rawCode);
        if (!c) continue;
        const found = erpByCode.get(c);
        if (found) {
          return {
            bucketKey: `erp:${found.employeeCode}`,
            matchedErp: found,
            matchMethod: 'employee_code',
            personRef: sp,
            displayName: found.fullName,
            isAggregate: false,
          };
        }
      }
    }

    // 3) Smart name match (sharh name -> linked tafsili sharh name -> cleaned personnel title -> personel ref)
    for (const rawNm of [...nameCandidates, sp?.fullName || '']) {
      if (!rawNm) continue;
      const found = findErpByNameSmart(rawNm);
      if (found) {
        return {
          bucketKey: `erp:${found.employeeCode}`,
          matchedErp: found,
          matchMethod: 'name',
          personRef: sp,
          displayName: found.fullName,
          isAggregate: false,
        };
      }
    }

    // 4) Substring fallback in sharh for personnel lines if uniquely matches one ERP employee
    if (role === 'personnel_account' && line.sharh && !sharhPersonName) {
      const normSharh = normalizeCompareName(line.sharh);
      if (normSharh) {
        let singleMatch: ErpPayrollPersonSnapshot | null = null;
        let matchCount = 0;
        for (const r of erpRows) {
          const rNorm = normalizeCompareName(r.fullName);
          if (rNorm.length >= 5 && normSharh.includes(rNorm)) {
            singleMatch = r;
            matchCount++;
            if (matchCount > 1) break;
          }
        }
        if (matchCount === 1 && singleMatch) {
          return {
            bucketKey: `erp:${singleMatch.employeeCode}`,
            matchedErp: singleMatch,
            matchMethod: 'name',
            personRef: sp,
            displayName: singleMatch.fullName,
            isAggregate: false,
          };
        }
      }
    }

    // Unmatched: attach to a person-specific Saman bucket if identifiable
    if (sp) {
      return {
        bucketKey: `saman_p:${normalizeCompareCode(sp.personelCode || sp.personelId)}`,
        matchedErp: null,
        matchMethod: 'none',
        personRef: sp,
        displayName: linkedSharhName || sp.fullName || line.accountTitle,
        isAggregate: false,
      };
    }

    if (sharhPersonName) {
      const normSN = normalizeCompareName(sharhPersonName);
      return {
        bucketKey: `saman_n:${compactCompareName(normSN)}`,
        matchedErp: null,
        matchMethod: 'none',
        personRef: null,
        displayName: sharhPersonName,
        isAggregate: false,
      };
    }

    if (role === 'personnel_account') {
      const normDisplay = linkedSharhName || cleanedTitleName;
      if (tafKey) {
        return {
          bucketKey: `saman_t:${tafKey}`,
          matchedErp: null,
          matchMethod: 'none',
          personRef: null,
          displayName: linkedSharhName || line.accountTitle || `تفصیلی ${line.tafsiliCode || line.tafsiliId}`,
          isAggregate: false,
        };
      }
      if (normDisplay && !isLikelyAggregateAccountTitle(normDisplay)) {
        return {
          bucketKey: `saman_n:${compactCompareName(normDisplay)}`,
          matchedErp: null,
          matchMethod: 'none',
          personRef: null,
          displayName: line.accountTitle,
          isAggregate: false,
        };
      }
    }

    return {
      bucketKey: '',
      matchedErp: null,
      matchMethod: 'none',
      personRef: null,
      displayName: line.accountTitle,
      isAggregate: true,
    };
  };

  // Unassigned insurance lines (when a lump-sum insurance line has no person name in sharh)
  const unassignedInsPayableLines: Array<{ amount: number; sharh: string | null }> = [];
  const unassignedInsExpenseLines: Array<{ amount: number }> = [];

  // Pass 2: Process every line with exact role classification
  for (const line of allLines) {
    const cls = classifySamanPayrollLine(line);
    const debit = Math.round(line.debitRial || 0);
    const credit = Math.round(line.creditRial || 0);
    const sharhPersonName = extractPersonNameFromPayrollSharh(line.sharh);

    if (cls.expenseKey) {
      samanExpenseItems[cls.expenseKey] += debit - credit;
    }
    if (cls.role === 'insurance_expense') {
      hasExpenseInsuranceLines = true;
      samanExpenseInsurance23 += debit;
    } else if (cls.role === 'insurance_diff_reversal') {
      samanInsuranceDiffReversal += credit - debit;
    } else if (cls.role === 'tax_payable') {
      samanPayrollTax += credit - debit;
    } else if (cls.role === 'insurance_payable') {
      hasInsurancePayableLines = true;
    }

    const resolved = resolveLineOwner(line, cls.role);
    if (resolved.isAggregate || !resolved.bucketKey) {
      unassignedAggregateLinesCount++;
      if (cls.role === 'insurance_payable' && credit > 0) {
        unassignedInsPayableLines.push({ amount: credit, sharh: line.sharh });
      }
      if (cls.role === 'insurance_expense' && debit > 0) {
        unassignedInsExpenseLines.push({ amount: debit });
      }
      continue;
    }

    personAssignedLinesCount++;
    const b = ensureBucket(resolved.bucketKey, {
      matchedErpCode: resolved.matchedErp?.employeeCode || null,
      matchMethod: resolved.matchMethod,
      tafsiliCode: cls.role === 'personnel_account' ? line.tafsiliCode : null,
      tafsiliId: cls.role === 'personnel_account' ? line.tafsiliId : null,
      personelCode: resolved.personRef?.personelCode || null,
      nationalCode: resolved.personRef?.nationalCode || null,
      accountTitle: resolved.displayName || line.accountTitle,
    });

    b.linesCount++;
    b.sanadSet.add(line.sanadCode);
    if (!b.sampleSharh && line.sharh) b.sampleSharh = line.sharh;
    if (resolved.personRef?.personelCode && !b.personelCode) b.personelCode = resolved.personRef.personelCode;
    if (resolved.personRef?.nationalCode && !b.nationalCode) b.nationalCode = resolved.personRef.nationalCode;

    if (cls.role === 'personnel_account') {
      b.debitTotal += debit;
      b.creditTotal += credit;
      b.personnelDebit += debit;
      personnelDebitTotal += debit;
      payableLinesCreditTotal += credit;
      if (sharhPersonName) {
        b.extraPayableCredit += credit;
        extraPayableCreditTotal += credit;
      } else {
        b.basePayableCredit += credit;
        basePayableCreditTotal += credit;
      }
      if (line.tafsiliCode) b.tafsiliCode = line.tafsiliCode;
      if (line.tafsiliId) b.tafsiliId = line.tafsiliId;
      if (line.accountTitle) b.accountTitle = line.accountTitle;
    } else if (cls.role === 'insurance_payable') {
      if (credit > 0) {
        b.insurancePayableLines.push({ sanadCode: line.sanadCode, amount: credit, sharh: line.sharh });
      }
    } else if (cls.role === 'insurance_expense') {
      if (debit > 0) {
        b.insuranceExpenseLines.push({ sanadCode: line.sanadCode, amount: debit });
        b.expensePayrollDebit += debit;
      }
    } else if (cls.role === 'insurance_diff_reversal') {
      b.insuranceDiffReversal += credit - debit;
    } else if (cls.role === 'expense_salary') {
      b.expensePayrollDebit += debit;
    }
  }

  // Merge Saman-only buckets whose displayName matches an existing personnel bucket via clean sharh name!
  // (e.g. if an employee is NOT in ERP, their 129/102 lines key on "saman_n:نرجسشیروانی" while their 123/101 line
  //  keyed on "saman_t:123101197" with displayName "نرجس شیروانی")
  const normNameToPersonnelBucketKey = new Map<string, string>();
  for (const [k, b] of buckets.entries()) {
    if (k.startsWith('erp:')) continue;
    if (b.tafsiliId || b.tafsiliCode) {
      const nm = normalizeCompareName(tafsiliToSharhName.get(normalizeCompareCode(b.tafsiliCode || b.tafsiliId)) || b.accountTitle);
      if (nm) normNameToPersonnelBucketKey.set(compactCompareName(nm), k);
    }
  }
  for (const [k, b] of Array.from(buckets.entries())) {
    if (!k.startsWith('saman_n:')) continue;
    const cName = k.slice('saman_n:'.length);
    const targetKey = normNameToPersonnelBucketKey.get(cName);
    if (targetKey && targetKey !== k && buckets.has(targetKey)) {
      const target = buckets.get(targetKey)!;
      target.debitTotal += b.debitTotal;
      target.creditTotal += b.creditTotal;
      target.basePayableCredit += b.basePayableCredit;
      target.extraPayableCredit += b.extraPayableCredit;
      target.personnelDebit += b.personnelDebit;
      target.insurancePayableLines.push(...b.insurancePayableLines);
      target.insuranceExpenseLines.push(...b.insuranceExpenseLines);
      target.insuranceDiffReversal += b.insuranceDiffReversal;
      target.expensePayrollDebit += b.expensePayrollDebit;
      target.linesCount += b.linesCount;
      for (const sc of b.sanadSet) target.sanadSet.add(sc);
      buckets.delete(k);
    }
  }

  // Compute exact insurance split per person AND aggregate totals
  let aggWorker7 = 0;
  let aggEmployer20 = 0;
  let aggUnemp3 = 0;
  let aggInsTotal30 = 0;
  let estimatedInsuranceSplitCount = 0;

  const bucketInsuranceMap = new Map<
    string,
    { worker7: number; employer20: number; unemployment3: number; total: number; estimated: boolean }
  >();

  for (const [k, b] of buckets.entries()) {
    if (b.insurancePayableLines.length > 0) {
      const split = splitInsurancePayableLines(b.insurancePayableLines);
      bucketInsuranceMap.set(k, split);
      aggWorker7 += split.worker7;
      aggEmployer20 += split.employer20;
      aggUnemp3 += split.unemployment3;
      aggInsTotal30 += split.total;
      if (split.estimated) estimatedInsuranceSplitCount++;
    } else if (b.insuranceExpenseLines.length > 0) {
      const split = splitEmployerExpenseLines(b.insuranceExpenseLines);
      bucketInsuranceMap.set(k, {
        worker7: 0,
        employer20: split.employer20,
        unemployment3: split.unemployment3,
        total: split.total,
        estimated: split.estimated,
      });
      aggEmployer20 += split.employer20;
      aggUnemp3 += split.unemployment3;
      aggInsTotal30 += split.total;
      if (split.estimated) estimatedInsuranceSplitCount++;
    }
  }

  // Also include any lump-sum unassigned insurance lines
  if (unassignedInsPayableLines.length > 0) {
    const split = splitInsurancePayableLines(unassignedInsPayableLines);
    aggWorker7 += split.worker7;
    aggEmployer20 += split.employer20;
    aggUnemp3 += split.unemployment3;
    aggInsTotal30 += split.total;
    if (split.estimated) estimatedInsuranceSplitCount++;
  } else if (!hasInsurancePayableLines && unassignedInsExpenseLines.length > 0) {
    const split = splitEmployerExpenseLines(unassignedInsExpenseLines);
    aggEmployer20 += split.employer20;
    aggUnemp3 += split.unemployment3;
    aggInsTotal30 += split.total;
    if (split.estimated) estimatedInsuranceSplitCount++;
  }

  const perPersonRows: PayrollComparePersonRow[] = [];
  const consumedBucketKeys = new Set<string>();

  for (const r of erpRows) {
    const bKey = `erp:${r.employeeCode}`;
    const b = buckets.get(bKey) || null;
    if (b) consumedBucketKeys.add(bKey);
    const ins = b ? bucketInsuranceMap.get(bKey) : undefined;

    const samanCredit = b ? b.creditTotal : 0;
    const samanDebit = b ? b.debitTotal : 0;
    const samanNetPayable = b ? b.creditTotal - b.personnelDebit : 0;
    const erpPayable = Math.round(r.payableAmount || 0);
    const erpCost = Math.round(r.totalPayrollCost || 0);
    const erpW7 = Math.round(r.workerInsurance7 || 0);
    const erpE20 = Math.round(r.employerInsurance20 || 0);
    const erpU3 = Math.round(r.unemploymentInsurance3 || 0);
    const erpIns30 = Math.round(r.totalInsurance30 || erpW7 + erpE20 + erpU3);

    const samanW7 = ins?.worker7 || 0;
    const samanE20 = ins?.employer20 || 0;
    const samanU3 = ins?.unemployment3 || 0;
    const samanIns30 = ins?.total || 0;

    const diffPayableVsCredit = erpPayable - samanCredit;
    const diffNetPayable = erpPayable - samanNetPayable;
    const diffCostVsDebit = erpCost - samanDebit;
    const diffWorkerInsurance7 = erpW7 - samanW7;
    const diffEmployerInsurance20 = erpE20 - samanE20;
    const diffUnemploymentInsurance3 = erpU3 - samanU3;
    const diffTotalInsurance30 = erpIns30 - samanIns30;

    const matchStatus: PayrollCompareMatchStatus = b ? 'matched' : 'erp_only';
    const hasInsuranceData = Boolean(ins && (ins.total > 0 || erpIns30 > 0));
    const insuranceHasVariance =
      hasInsuranceData &&
      (Math.abs(diffWorkerInsurance7) > toleranceRial ||
        Math.abs(diffEmployerInsurance20) > toleranceRial ||
        Math.abs(diffUnemploymentInsurance3) > toleranceRial ||
        Math.abs(diffTotalInsurance30) > toleranceRial);

    const primaryDiff = b
      ? b.creditTotal > 0 || b.personnelDebit > 0
        ? diffNetPayable
        : diffCostVsDebit
      : erpPayable;
    const hasVariance = Math.abs(primaryDiff) > toleranceRial || (b ? insuranceHasVariance : false);

    perPersonRows.push({
      key: bKey,
      matchStatus,
      matchMethod: b ? b.matchMethod : 'none',
      employeeCode: r.employeeCode,
      nationalCode: r.nationalCode || b?.nationalCode || null,
      fullName: r.fullName,
      isInsuranceOnly: Boolean(r.isInsuranceOnly),
      isDailyWage: Boolean(r.isDailyWage),
      erp: {
        grossSalary: Math.round(r.grossSalary || 0),
        workerInsurance7: erpW7,
        employerInsurance20: erpE20,
        unemploymentInsurance3: erpU3,
        totalInsurance30: erpIns30,
        payrollTax: Math.round(r.payrollTax || 0),
        deductionsAmount: Math.round(r.deductionsAmount || 0),
        payableAmount: erpPayable,
        totalPayrollCost: erpCost,
        extraInsuranceDeduction: Math.round(r.extraInsuranceDeduction || 0),
      },
      saman: b
        ? {
            tafsiliCode: b.tafsiliCode,
            tafsiliId: b.tafsiliId,
            personelCode: b.personelCode,
            accountTitle: b.accountTitle,
            debitTotal: b.debitTotal,
            creditTotal: b.creditTotal,
            netCreditAmount: samanNetPayable,
            basePayableCredit: b.basePayableCredit,
            extraPayableCredit: b.extraPayableCredit,
            personnelDebit: b.personnelDebit,
            netPayable: samanNetPayable,
            workerInsurance7: samanW7,
            employerInsurance20: samanE20,
            unemploymentInsurance3: samanU3,
            totalInsurance30: samanIns30,
            insuranceDiffReversal: b.insuranceDiffReversal,
            isInsuranceEstimated: Boolean(ins?.estimated),
            expensePayrollDebit: b.expensePayrollDebit,
            linesCount: b.linesCount,
            sampleSanadCodes: Array.from(b.sanadSet).slice(0, 4),
            sampleSharh: b.sampleSharh,
          }
        : null,
      diffPayableVsCredit,
      diffNetPayable,
      diffCostVsDebit,
      diffWorkerInsurance7,
      diffEmployerInsurance20,
      diffUnemploymentInsurance3,
      diffTotalInsurance30,
      hasVariance,
      insuranceHasVariance,
    });
  }

  for (const b of buckets.values()) {
    if (consumedBucketKeys.has(b.key)) continue;
    const ins = bucketInsuranceMap.get(b.key);
    const samanNetPayable = b.creditTotal - b.personnelDebit;
    const samanW7 = ins?.worker7 || 0;
    const samanE20 = ins?.employer20 || 0;
    const samanU3 = ins?.unemployment3 || 0;
    const samanIns30 = ins?.total || 0;

    perPersonRows.push({
      key: b.key,
      matchStatus: 'saman_only',
      matchMethod: 'none',
      employeeCode: b.personelCode || b.tafsiliCode || null,
      nationalCode: b.nationalCode || null,
      fullName: b.accountTitle,
      isInsuranceOnly: b.creditTotal === 0 && b.personnelDebit > 0,
      isDailyWage: false,
      erp: null,
      saman: {
        tafsiliCode: b.tafsiliCode,
        tafsiliId: b.tafsiliId,
        personelCode: b.personelCode,
        accountTitle: b.accountTitle,
        debitTotal: b.debitTotal,
        creditTotal: b.creditTotal,
        netCreditAmount: samanNetPayable,
        basePayableCredit: b.basePayableCredit,
        extraPayableCredit: b.extraPayableCredit,
        personnelDebit: b.personnelDebit,
        netPayable: samanNetPayable,
        workerInsurance7: samanW7,
        employerInsurance20: samanE20,
        unemploymentInsurance3: samanU3,
        totalInsurance30: samanIns30,
        insuranceDiffReversal: b.insuranceDiffReversal,
        isInsuranceEstimated: Boolean(ins?.estimated),
        expensePayrollDebit: b.expensePayrollDebit,
        linesCount: b.linesCount,
        sampleSanadCodes: Array.from(b.sanadSet).slice(0, 4),
        sampleSharh: b.sampleSharh,
      },
      diffPayableVsCredit: -b.creditTotal,
      diffNetPayable: -samanNetPayable,
      diffCostVsDebit: -b.debitTotal,
      diffWorkerInsurance7: -samanW7,
      diffEmployerInsurance20: -samanE20,
      diffUnemploymentInsurance3: -samanU3,
      diffTotalInsurance30: -samanIns30,
      hasVariance: true,
      insuranceHasVariance: samanIns30 > 0,
    });
  }

  // Sort: matched with variance first, then erp_only, saman_only, matched exact
  const statusRank = (row: PayrollComparePersonRow): number => {
    if (row.matchStatus === 'matched' && row.hasVariance) return 0;
    if (row.matchStatus === 'erp_only') return 1;
    if (row.matchStatus === 'saman_only') return 2;
    return 3;
  };
  perPersonRows.sort((a, b) => {
    const rDiff = statusRank(a) - statusRank(b);
    if (rDiff !== 0) return rDiff;
    return a.fullName.localeCompare(b.fullName, 'fa');
  });

  const voucherDebitTotal = samanSummary?.totals.debitTotal || 0;
  const voucherCreditTotal = samanSummary?.totals.creditTotal || 0;
  const samanNetPayableTotal = payableLinesCreditTotal - personnelDebitTotal;
  const samanExpenseNetTotal =
    (samanSummary?.totals.expensePayrollNetTotal || 0) - samanInsuranceDiffReversal;

  const samanTotals = {
    vouchersCount: samanSummary?.totals.vouchersCount || 0,
    payrollLinesCount: samanSummary?.totals.payrollLinesCount || 0,
    personAssignedLinesCount,
    unassignedAggregateLinesCount,
    debitTotal: voucherDebitTotal,
    creditTotal: voucherCreditTotal,
    expensePayrollDebitTotal: samanSummary?.totals.expensePayrollDebitTotal || 0,
    expensePayrollCreditTotal: samanSummary?.totals.expensePayrollCreditTotal || 0,
    expensePayrollNetTotal: samanSummary?.totals.expensePayrollNetTotal || 0,
    payableLinesCreditTotal,
  };

  const samanBreakdown: SamanVoucherBreakdownTotals = {
    workerInsurance7: aggWorker7,
    employerInsurance20: aggEmployer20,
    unemploymentInsurance3: aggUnemp3,
    totalInsurance30: aggInsTotal30,
    expenseInsurance23: samanExpenseInsurance23,
    insuranceDiffReversal: samanInsuranceDiffReversal,
    payrollTax: samanPayrollTax,
    netPayableTotal: samanNetPayableTotal,
    basePayableCreditTotal,
    extraPayableCreditTotal,
    personnelDebitTotal,
    netExpenseTotal: samanExpenseNetTotal,
    voucherDebitTotal,
    voucherCreditTotal,
    isAllVouchersBalanced: (samanSummary?.vouchers || []).every((v) => v.isBalanced),
    estimatedInsuranceSplitCount,
    hasInsurancePayableLines,
    hasExpenseInsuranceLines,
    expenseItems: samanExpenseItems,
  };

  const erpBreakdown: ErpVoucherEquivalentTotals = {
    grossSalary: erpTotals.grossSalary,
    workerInsurance7: erpTotals.workerInsurance7,
    employerInsurance20: erpTotals.employerInsurance20,
    unemploymentInsurance3: erpTotals.unemploymentInsurance3,
    totalInsurance30: erpTotals.totalInsurance30,
    insuranceDiffReversal: erpInsuranceDiffReversal,
    payrollTax: erpTotals.payrollTax,
    netPayableTotal: erpTotals.payableAmount,
    totalPayrollCost: erpTotals.totalPayrollCost,
    voucherDebitEquivalent: erpVoucherDebitEquivalent,
    expenseItems: erpExpenseItems,
  };

  let matchedCount = 0;
  let matchedExactCount = 0;
  let matchedWithVarianceCount = 0;
  let insuranceVarianceCount = 0;
  let erpOnlyCount = 0;
  let samanOnlyCount = 0;

  for (const row of perPersonRows) {
    if (row.matchStatus === 'matched') {
      matchedCount++;
      if (row.hasVariance) matchedWithVarianceCount++;
      else matchedExactCount++;
      if (row.insuranceHasVariance) insuranceVarianceCount++;
    } else if (row.matchStatus === 'erp_only') {
      erpOnlyCount++;
    } else {
      samanOnlyCount++;
    }
  }

  return {
    erpTotals,
    samanTotals,
    erpBreakdown,
    samanBreakdown,
    differences: {
      costVsSamanExpense: erpTotals.totalPayrollCost - samanTotals.expensePayrollNetTotal,
      payableVsSamanCredit: erpTotals.payableAmount - samanTotals.payableLinesCreditTotal,
      grossVsSamanExpense: erpTotals.grossSalary - samanTotals.expensePayrollNetTotal,
      netPayableDiff: erpTotals.payableAmount - samanBreakdown.netPayableTotal,
      workerInsurance7Diff: erpTotals.workerInsurance7 - samanBreakdown.workerInsurance7,
      employerInsurance20Diff: erpTotals.employerInsurance20 - samanBreakdown.employerInsurance20,
      unemploymentInsurance3Diff: erpTotals.unemploymentInsurance3 - samanBreakdown.unemploymentInsurance3,
      totalInsurance30Diff: erpTotals.totalInsurance30 - samanBreakdown.totalInsurance30,
      insuranceDiffReversalDiff: erpBreakdown.insuranceDiffReversal - samanBreakdown.insuranceDiffReversal,
      payrollTaxDiff: erpTotals.payrollTax - samanBreakdown.payrollTax,
      voucherTotalDiff: erpBreakdown.voucherDebitEquivalent - samanBreakdown.voucherDebitTotal,
    },
    perPersonRows,
    summary: {
      totalRows: perPersonRows.length,
      matchedCount,
      matchedExactCount,
      matchedWithVarianceCount,
      insuranceVarianceCount,
      erpOnlyCount,
      samanOnlyCount,
    },
  };
}
