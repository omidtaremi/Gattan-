import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareErpAndSamanPayroll,
  normalizeCompareCode,
  normalizeCompareName,
  normalizeCompareNationalCode,
  type ErpPayrollPersonSnapshot,
  type SamanPayrollLedgerSummaryResponse,
} from '../src/shared/samanPayrollCompare.ts';

test('normalizes Persian/Arabic characters, digits, and codes consistently', () => {
  assert.equal(normalizeCompareName('علي‌ رضايي كرمي'), 'علی رضایی کرمی');
  assert.equal(normalizeCompareCode('۰۰۱۰۴'), '104');
  assert.equal(normalizeCompareNationalCode('۰۱۲۳۴۵۶۷۸۹'), '0123456789');
  assert.equal(normalizeCompareNationalCode('12345'), '');
});

test('compares ERP vs Saman payroll in both monthly aggregate and per-person modes', () => {
  const erpRows: ErpPayrollPersonSnapshot[] = [
    {
      employeeCode: '101',
      nationalCode: '0012345678',
      fullName: 'علی رضایی',
      grossSalary: 100_000_000,
      workerInsurance7: 7_000_000,
      employerInsurance20: 20_000_000,
      unemploymentInsurance3: 3_000_000,
      totalInsurance30: 30_000_000,
      payrollTax: 0,
      deductionsAmount: 7_000_000,
      payableAmount: 93_000_000,
      totalPayrollCost: 123_000_000,
    },
    {
      employeeCode: '102',
      nationalCode: '0087654321',
      fullName: 'مهدی کریمی',
      grossSalary: 80_000_000,
      workerInsurance7: 5_600_000,
      employerInsurance20: 16_000_000,
      unemploymentInsurance3: 2_400_000,
      totalInsurance30: 24_000_000,
      payrollTax: 0,
      deductionsAmount: 5_600_000,
      payableAmount: 74_400_000,
      totalPayrollCost: 98_400_000,
    },
    {
      employeeCode: '103',
      nationalCode: '0055555555',
      fullName: 'رضا محمدی',
      grossSalary: 50_000_000,
      workerInsurance7: 3_500_000,
      employerInsurance20: 10_000_000,
      unemploymentInsurance3: 1_500_000,
      totalInsurance30: 15_000_000,
      payrollTax: 0,
      deductionsAmount: 3_500_000,
      payableAmount: 46_500_000,
      totalPayrollCost: 61_500_000,
    },
  ];

  const samanSummary: SamanPayrollLedgerSummaryResponse = {
    branchId: 'b-1',
    periodId: 'p-1',
    includeAllPeriods: false,
    year: 1405,
    month: 1,
    dateFrom: '1405/01/01',
    dateTo: '1405/01/31',
    configuredExpensePayrollKols: ['611'],
    personel: [
      {
        personelId: 'sp-1',
        personelCode: '991',
        fullName: 'علي رضايي',
        nationalCode: '۰۰۱۲۳۴۵۶۷۸',
      },
      {
        personelId: 'sp-2',
        personelCode: '102',
        fullName: 'مهدي كريمي',
        nationalCode: null,
      },
      {
        personelId: 'sp-9',
        personelCode: '999',
        fullName: 'سارا احمدی',
        nationalCode: '0099999999',
      },
    ],
    vouchers: [
      {
        sanadCode: '1001',
        sanadNumber: '501',
        dateJalali: '1405/01/31',
        refRaw: 'پ_140501',
        refCategory: 'payroll',
        refCategoryLabelFa: 'حقوق و دستمزد',
        linesCount: 5,
        debitTotal: 221_400_000,
        creditTotal: 221_400_000,
        expensePayrollDebitTotal: 221_400_000,
        expensePayrollCreditTotal: 0,
        isBalanced: true,
      },
    ],
    lines: [
      // Lump-sum expense line (must stay aggregate, not matched as a person)
      {
        radifSerial: '1',
        sanadCode: '1001',
        sanadNumber: '501',
        dateJalali: '1405/01/31',
        refRaw: 'پ_140501',
        refCategory: 'payroll',
        kolCode: '611',
        moinCode: '01',
        tafsiliId: null,
        tafsiliCode: null,
        accountTitle: 'هزینه حقوق و دستمزد',
        isExpensePayrollKol: true,
        isPayrollRefDoc: true,
        debitRial: 221_400_000,
        creditRial: 0,
        sharh: 'بابت حقوق فروردین ۱۴۰۵',
      },
      // Ali Rezaei matched by NATIONAL CODE (exact payable match: 93M)
      {
        radifSerial: '2',
        sanadCode: '1001',
        sanadNumber: '501',
        dateJalali: '1405/01/31',
        refRaw: 'پ_140501',
        refCategory: 'payroll',
        kolCode: '311',
        moinCode: '01',
        tafsiliId: 'sp-1',
        tafsiliCode: '991',
        accountTitle: 'علي رضايي',
        isExpensePayrollKol: false,
        isPayrollRefDoc: true,
        debitRial: 0,
        creditRial: 93_000_000,
        sharh: 'حقوق پرداختنی',
      },
      // Mehdi Karimi matched by EMPLOYEE CODE (with variance: 74,400,000 vs 70,000,000)
      {
        radifSerial: '3',
        sanadCode: '1001',
        sanadNumber: '501',
        dateJalali: '1405/01/31',
        refRaw: 'پ_140501',
        refCategory: 'payroll',
        kolCode: '311',
        moinCode: '01',
        tafsiliId: 'sp-2',
        tafsiliCode: '102',
        accountTitle: 'مهدي كريمي',
        isExpensePayrollKol: false,
        isPayrollRefDoc: true,
        debitRial: 0,
        creditRial: 70_000_000,
        sharh: 'حقوق پرداختنی',
      },
      // Sara Ahmadi exists only in Saman
      {
        radifSerial: '4',
        sanadCode: '1001',
        sanadNumber: '501',
        dateJalali: '1405/01/31',
        refRaw: 'پ_140501',
        refCategory: 'payroll',
        kolCode: '311',
        moinCode: '01',
        tafsiliId: 'sp-9',
        tafsiliCode: '999',
        accountTitle: 'سارا احمدی',
        isExpensePayrollKol: false,
        isPayrollRefDoc: true,
        debitRial: 0,
        creditRial: 25_000_000,
        sharh: 'حقوق پرداختنی',
      },
    ],
    totals: {
      vouchersCount: 1,
      payrollLinesCount: 4,
      debitTotal: 221_400_000,
      creditTotal: 188_000_000,
      expensePayrollDebitTotal: 221_400_000,
      expensePayrollCreditTotal: 0,
      expensePayrollNetTotal: 221_400_000,
      personelCount: 3,
    },
    diagnostics: {
      hasPayrollRefDocs: true,
      hasExpensePayrollKolMapping: true,
      hasSamanPersonelTable: true,
      payrollDocsOtherMonthsCount: 0,
    },
  };

  const res = compareErpAndSamanPayroll(erpRows, samanSummary);

  // Aggregate totals
  assert.equal(res.erpTotals.totalPayrollCost, 282_900_000);
  assert.equal(res.samanTotals.expensePayrollNetTotal, 221_400_000);
  assert.equal(res.differences.costVsSamanExpense, 61_500_000);
  assert.equal(res.samanTotals.unassignedAggregateLinesCount, 1);
  assert.equal(res.samanTotals.personAssignedLinesCount, 3);

  // Per-person summary counts
  assert.equal(res.summary.matchedCount, 2);
  assert.equal(res.summary.matchedExactCount, 1);
  assert.equal(res.summary.matchedWithVarianceCount, 1);
  assert.equal(res.summary.erpOnlyCount, 1);
  assert.equal(res.summary.samanOnlyCount, 1);

  const ali = res.perPersonRows.find((r) => r.employeeCode === '101');
  assert.equal(ali?.matchStatus, 'matched');
  assert.equal(ali?.matchMethod, 'national_code');
  assert.equal(ali?.hasVariance, false);
  assert.equal(ali?.diffPayableVsCredit, 0);

  const mehdi = res.perPersonRows.find((r) => r.employeeCode === '102');
  assert.equal(mehdi?.matchStatus, 'matched');
  assert.equal(mehdi?.matchMethod, 'employee_code');
  assert.equal(mehdi?.hasVariance, true);
  assert.equal(mehdi?.diffPayableVsCredit, 4_400_000);

  const reza = res.perPersonRows.find((r) => r.employeeCode === '103');
  assert.equal(reza?.matchStatus, 'erp_only');

  const sara = res.perPersonRows.find((r) => r.saman?.tafsiliCode === '999');
  assert.equal(sara?.matchStatus, 'saman_only');
});
