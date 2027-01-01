/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure Comparison Engine: ERP Payroll vs. Saman Accounting Payroll Vouchers.
 * Supports both monthly aggregate reconciliation and per-person matching.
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
  } | null;
  saman: {
    tafsiliCode: string | null;
    tafsiliId: string | null;
    personelCode: string | null;
    accountTitle: string;
    debitTotal: number;
    creditTotal: number;
    netCreditAmount: number;
    expensePayrollDebit: number;
    linesCount: number;
    sampleSanadCodes: string[];
    sampleSharh: string | null;
  } | null;
  /** ERP payableAmount minus Saman creditTotal (positive = ERP higher) */
  diffPayableVsCredit: number;
  /** ERP totalPayrollCost minus Saman debitTotal (positive = ERP higher) */
  diffCostVsDebit: number;
  hasVariance: boolean;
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
  differences: {
    /** ERP totalPayrollCost - Saman expensePayrollNetTotal */
    costVsSamanExpense: number;
    /** ERP payableAmount - Saman payableLinesCreditTotal (credit on matched person/payable lines) */
    payableVsSamanCredit: number;
    /** ERP grossSalary - Saman expensePayrollNetTotal */
    grossVsSamanExpense: number;
  };
  perPersonRows: PayrollComparePersonRow[];
  summary: {
    totalRows: number;
    matchedCount: number;
    matchedExactCount: number;
    matchedWithVarianceCount: number;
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
  // Strip leading zeros for numeric codes while preserving '0'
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

const GENERIC_NON_PERSON_TITLES = [
  'حقوق پرداختنی',
  'هزینه حقوق',
  'حقوق و دستمزد',
  'بیمه پرداختنی',
  'سازمان تامین اجتماعی',
  'تامین اجتماعی',
  'مالیات حقوق',
  'اداره مالیات',
  'امور مالیاتی',
  'ذخیره سنوات',
  'ذخیره عیدی',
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
  'بیمه سهم کارفرما',
  'بیمه بیکاری',
];

function isLikelyAggregateAccountTitle(title: string): boolean {
  const norm = normalizeCompareName(title);
  if (!norm || norm.length < 3) return true;
  if (norm.startsWith('حساب ')) return true;
  for (const kw of GENERIC_NON_PERSON_TITLES) {
    if (norm === kw || (norm.includes(kw) && !norm.includes(' - '))) {
      // Allow titles like "حقوق پرداختنی - علی رضایی" to NOT be skipped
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
  return norm;
}

export function compareErpAndSamanPayroll(
  erpRows: ErpPayrollPersonSnapshot[],
  samanSummary: SamanPayrollLedgerSummaryResponse | null,
  toleranceRial = 1000
): PayrollComparisonResult {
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

  for (const r of erpRows) {
    erpTotals.grossSalary += Math.round(r.grossSalary || 0);
    erpTotals.workerInsurance7 += Math.round(r.workerInsurance7 || 0);
    erpTotals.employerInsurance20 += Math.round(r.employerInsurance20 || 0);
    erpTotals.unemploymentInsurance3 += Math.round(r.unemploymentInsurance3 || 0);
    erpTotals.totalInsurance30 += Math.round(r.totalInsurance30 || 0);
    erpTotals.payrollTax += Math.round(r.payrollTax || 0);
    erpTotals.deductionsAmount += Math.round(r.deductionsAmount || 0);
    erpTotals.payableAmount += Math.round(r.payableAmount || 0);
    erpTotals.totalPayrollCost += Math.round(r.totalPayrollCost || 0);
  }

  // Index ERP personnel for matching
  const erpByNational = new Map<string, ErpPayrollPersonSnapshot>();
  const erpByCode = new Map<string, ErpPayrollPersonSnapshot>();
  const erpByName = new Map<string, ErpPayrollPersonSnapshot>();
  const erpByCompactName = new Map<string, ErpPayrollPersonSnapshot>();

  for (const r of erpRows) {
    const nc = normalizeCompareNationalCode(r.nationalCode);
    if (nc && !erpByNational.has(nc)) erpByNational.set(nc, r);
    const ec = normalizeCompareCode(r.employeeCode);
    if (ec && !erpByCode.has(ec)) erpByCode.set(ec, r);
    const nm = normalizeCompareName(r.fullName);
    if (nm && !erpByName.has(nm)) erpByName.set(nm, r);
    const cnm = compactCompareName(nm);
    if (cnm && !erpByCompactName.has(cnm)) erpByCompactName.set(cnm, r);
  }

  // Index Saman personel table to enrich tafsili/lines with nationalCode/personelCode/fullName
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
    expensePayrollDebit: number;
    linesCount: number;
    sanadSet: Set<string>;
    sampleSharh: string | null;
  }

  const buckets = new Map<string, SamanBucket>();
  let personAssignedLinesCount = 0;
  let unassignedAggregateLinesCount = 0;
  let payableLinesCreditTotal = 0;

  const resolveLineToErpOrBucket = (
    line: SamanPayrollVoucherLineSummary
  ): {
    bucketKey: string;
    matchedErp: ErpPayrollPersonSnapshot | null;
    matchMethod: PayrollCompareMatchMethod;
    personRef: SamanPayrollPersonRef | null;
    displayName: string;
    isAggregate: boolean;
  } => {
    const tafCodeNorm = normalizeCompareCode(line.tafsiliCode);
    const tafIdNorm = normalizeCompareCode(line.tafsiliId);
    const candidateName = extractTrailingPersonName(line.accountTitle);
    const candidateCompact = compactCompareName(candidateName);

    const sp =
      (tafCodeNorm && spByCode.get(tafCodeNorm)) ||
      (tafIdNorm && spById.get(tafIdNorm)) ||
      (tafIdNorm && spByCode.get(tafIdNorm)) ||
      (candidateName && spByName.get(candidateName)) ||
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

    // 2) Employee / personel code match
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

    // 3) Normalized full name match (from personel ref OR account title)
    for (const rawNm of [sp?.fullName, candidateName]) {
      const nm = normalizeCompareName(rawNm);
      if (!nm) continue;
      const exact = erpByName.get(nm) || erpByCompactName.get(compactCompareName(nm));
      if (exact) {
        return {
          bucketKey: `erp:${exact.employeeCode}`,
          matchedErp: exact,
          matchMethod: 'name',
          personRef: sp,
          displayName: exact.fullName,
          isAggregate: false,
        };
      }
    }

    // 4) Substring fallback in line sharh only if it uniquely matches a single ERP employee's full name (>= 5 chars)
    if (line.sharh && candidateCompact.length >= 2) {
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

    // If not matched to ERP: decide whether this line represents an identifiable Saman person or an aggregate GL account
    if (sp) {
      const key = `saman_p:${normalizeCompareCode(sp.personelCode || sp.personelId)}`;
      return {
        bucketKey: key,
        matchedErp: null,
        matchMethod: 'none',
        personRef: sp,
        displayName: sp.fullName || line.accountTitle,
        isAggregate: false,
      };
    }

    const hasTafsili = Boolean(line.tafsiliCode || line.tafsiliId);
    const aggregate = !hasTafsili || isLikelyAggregateAccountTitle(line.accountTitle);
    if (aggregate) {
      return {
        bucketKey: '',
        matchedErp: null,
        matchMethod: 'none',
        personRef: null,
        displayName: line.accountTitle,
        isAggregate: true,
      };
    }

    const fallbackKey = `saman_t:${tafCodeNorm || tafIdNorm || candidateCompact}`;
    return {
      bucketKey: fallbackKey,
      matchedErp: null,
      matchMethod: 'none',
      personRef: null,
      displayName: candidateName && candidateName !== normalizeCompareName(line.accountTitle)
        ? line.accountTitle
        : line.accountTitle || `تفصیلی ${line.tafsiliCode || line.tafsiliId || ''}`,
      isAggregate: false,
    };
  };

  for (const line of samanSummary?.lines || []) {
    const resolved = resolveLineToErpOrBucket(line);
    if (resolved.isAggregate || !resolved.bucketKey) {
      unassignedAggregateLinesCount++;
      continue;
    }

    personAssignedLinesCount++;
    payableLinesCreditTotal += Math.round(line.creditRial || 0);

    const existing = buckets.get(resolved.bucketKey);
    if (existing) {
      existing.debitTotal += Math.round(line.debitRial || 0);
      existing.creditTotal += Math.round(line.creditRial || 0);
      if (line.isExpensePayrollKol) {
        existing.expensePayrollDebit += Math.round(line.debitRial || 0);
      }
      existing.linesCount++;
      existing.sanadSet.add(line.sanadCode);
      if (!existing.sampleSharh && line.sharh) existing.sampleSharh = line.sharh;
      if (!existing.tafsiliCode && line.tafsiliCode) existing.tafsiliCode = line.tafsiliCode;
      if (!existing.tafsiliId && line.tafsiliId) existing.tafsiliId = line.tafsiliId;
      if (!existing.personelCode && resolved.personRef?.personelCode) {
        existing.personelCode = resolved.personRef.personelCode;
      }
      if (!existing.nationalCode && resolved.personRef?.nationalCode) {
        existing.nationalCode = resolved.personRef.nationalCode;
      }
    } else {
      buckets.set(resolved.bucketKey, {
        key: resolved.bucketKey,
        matchedErpCode: resolved.matchedErp?.employeeCode || null,
        matchMethod: resolved.matchMethod,
        tafsiliCode: line.tafsiliCode,
        tafsiliId: line.tafsiliId,
        personelCode: resolved.personRef?.personelCode || null,
        nationalCode: resolved.personRef?.nationalCode || null,
        accountTitle: resolved.displayName || line.accountTitle,
        debitTotal: Math.round(line.debitRial || 0),
        creditTotal: Math.round(line.creditRial || 0),
        expensePayrollDebit: line.isExpensePayrollKol ? Math.round(line.debitRial || 0) : 0,
        linesCount: 1,
        sanadSet: new Set([line.sanadCode]),
        sampleSharh: line.sharh || null,
      });
    }
  }

  const perPersonRows: PayrollComparePersonRow[] = [];
  const consumedBucketKeys = new Set<string>();

  for (const r of erpRows) {
    const bKey = `erp:${r.employeeCode}`;
    const b = buckets.get(bKey) || null;
    if (b) consumedBucketKeys.add(bKey);

    const samanCredit = b ? b.creditTotal : 0;
    const samanDebit = b ? b.debitTotal : 0;
    const erpPayable = Math.round(r.payableAmount || 0);
    const erpCost = Math.round(r.totalPayrollCost || 0);
    const diffPayableVsCredit = erpPayable - samanCredit;
    const diffCostVsDebit = erpCost - samanDebit;

    const matchStatus: PayrollCompareMatchStatus = b ? 'matched' : 'erp_only';
    // When comparing matched person, if Saman has credit lines use payable vs credit;
    // otherwise if only debit lines exist compare cost vs debit.
    const primaryDiff = b
      ? (b.creditTotal > 0 ? diffPayableVsCredit : diffCostVsDebit)
      : erpPayable;
    const hasVariance = Math.abs(primaryDiff) > toleranceRial;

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
        workerInsurance7: Math.round(r.workerInsurance7 || 0),
        employerInsurance20: Math.round(r.employerInsurance20 || 0),
        unemploymentInsurance3: Math.round(r.unemploymentInsurance3 || 0),
        totalInsurance30: Math.round(r.totalInsurance30 || 0),
        payrollTax: Math.round(r.payrollTax || 0),
        deductionsAmount: Math.round(r.deductionsAmount || 0),
        payableAmount: erpPayable,
        totalPayrollCost: erpCost,
      },
      saman: b
        ? {
            tafsiliCode: b.tafsiliCode,
            tafsiliId: b.tafsiliId,
            personelCode: b.personelCode,
            accountTitle: b.accountTitle,
            debitTotal: b.debitTotal,
            creditTotal: b.creditTotal,
            netCreditAmount: b.creditTotal - b.debitTotal,
            expensePayrollDebit: b.expensePayrollDebit,
            linesCount: b.linesCount,
            sampleSanadCodes: Array.from(b.sanadSet).slice(0, 4),
            sampleSharh: b.sampleSharh,
          }
        : null,
      diffPayableVsCredit,
      diffCostVsDebit,
      hasVariance,
    });
  }

  for (const b of buckets.values()) {
    if (consumedBucketKeys.has(b.key)) continue;
    perPersonRows.push({
      key: b.key,
      matchStatus: 'saman_only',
      matchMethod: 'none',
      employeeCode: b.personelCode || b.tafsiliCode || null,
      nationalCode: b.nationalCode || null,
      fullName: b.accountTitle,
      isInsuranceOnly: false,
      isDailyWage: false,
      erp: null,
      saman: {
        tafsiliCode: b.tafsiliCode,
        tafsiliId: b.tafsiliId,
        personelCode: b.personelCode,
        accountTitle: b.accountTitle,
        debitTotal: b.debitTotal,
        creditTotal: b.creditTotal,
        netCreditAmount: b.creditTotal - b.debitTotal,
        expensePayrollDebit: b.expensePayrollDebit,
        linesCount: b.linesCount,
        sampleSanadCodes: Array.from(b.sanadSet).slice(0, 4),
        sampleSharh: b.sampleSharh,
      },
      diffPayableVsCredit: -b.creditTotal,
      diffCostVsDebit: -b.debitTotal,
      hasVariance: true,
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

  const samanTotals = {
    vouchersCount: samanSummary?.totals.vouchersCount || 0,
    payrollLinesCount: samanSummary?.totals.payrollLinesCount || 0,
    personAssignedLinesCount,
    unassignedAggregateLinesCount,
    debitTotal: samanSummary?.totals.debitTotal || 0,
    creditTotal: samanSummary?.totals.creditTotal || 0,
    expensePayrollDebitTotal: samanSummary?.totals.expensePayrollDebitTotal || 0,
    expensePayrollCreditTotal: samanSummary?.totals.expensePayrollCreditTotal || 0,
    expensePayrollNetTotal: samanSummary?.totals.expensePayrollNetTotal || 0,
    payableLinesCreditTotal,
  };

  let matchedCount = 0;
  let matchedExactCount = 0;
  let matchedWithVarianceCount = 0;
  let erpOnlyCount = 0;
  let samanOnlyCount = 0;

  for (const row of perPersonRows) {
    if (row.matchStatus === 'matched') {
      matchedCount++;
      if (row.hasVariance) matchedWithVarianceCount++;
      else matchedExactCount++;
    } else if (row.matchStatus === 'erp_only') {
      erpOnlyCount++;
    } else {
      samanOnlyCount++;
    }
  }

  return {
    erpTotals,
    samanTotals,
    differences: {
      costVsSamanExpense: erpTotals.totalPayrollCost - samanTotals.expensePayrollNetTotal,
      payableVsSamanCredit: erpTotals.payableAmount - samanTotals.payableLinesCreditTotal,
      grossVsSamanExpense: erpTotals.grossSalary - samanTotals.expensePayrollNetTotal,
    },
    perPersonRows,
    summary: {
      totalRows: perPersonRows.length,
      matchedCount,
      matchedExactCount,
      matchedWithVarianceCount,
      erpOnlyCount,
      samanOnlyCount,
    },
  };
}
