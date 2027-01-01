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

test('decomposes real Saman payroll voucher (7%/20%/3% insurance, 173/100 reversal, 123/101 net payable, typo-safe sharh linkage)', () => {
  const erpRows: ErpPayrollPersonSnapshot[] = [
    {
      employeeCode: '201',
      fullName: 'طاهره چپویی',
      grossSalary: 555_729_355,
      baseSalary: 171_797_350,
      housingAllowance: 30_000_000,
      foodAllowance: 22_000_000,
      seniorityBase: 24_743_704,
      monthlyYearsBenefit: 14_120_330,
      monthlyEidi: 28_240_660,
      otherBenefits: 331_932_005,
      workerInsurance7: 22_834_049,
      employerInsurance20: 65_240_141,
      unemploymentInsurance3: 9_786_021,
      totalInsurance30: 97_860_211,
      payrollTax: 0,
      deductionsAmount: 22_834_049,
      payableAmount: 600_000_000,
      totalPayrollCost: 697_860_211,
    },
    {
      employeeCode: '202',
      fullName: 'علی چپویی',
      isInsuranceOnly: true,
      grossSalary: 0,
      workerInsurance7: 21_451_990,
      employerInsurance20: 61_291_400,
      unemploymentInsurance3: 9_193_710,
      totalInsurance30: 91_937_100,
      payrollTax: 0,
      deductionsAmount: 0,
      payableAmount: -91_937_100,
      totalPayrollCost: 0,
    },
    {
      employeeCode: '203',
      fullName: 'نرجس شیروانی',
      grossSalary: 288_364_020,
      workerInsurance7: 21_101_990,
      employerInsurance20: 60_291_400,
      unemploymentInsurance3: 9_043_710,
      totalInsurance30: 90_437_100,
      payrollTax: 0,
      deductionsAmount: 21_101_990,
      payableAmount: 309_623_020,
      totalPayrollCost: 422_421_120,
    },
  ];

  const makeLine = (
    serial: string,
    kol: string,
    moin: string,
    tafId: string | null,
    title: string,
    debit: number,
    credit: number,
    sharh: string
  ) => ({
    radifSerial: serial,
    sanadCode: '5001',
    sanadNumber: '900',
    dateJalali: '1405/01/31',
    refRaw: 'حقوق و دستمزد',
    refCategory: 'payroll',
    kolCode: kol,
    moinCode: moin,
    tafsiliId: tafId,
    tafsiliCode: null,
    accountTitle: title,
    isExpensePayrollKol: kol === '152',
    isPayrollRefDoc: true,
    debitRial: debit,
    creditRial: credit,
    sharh,
  });

  const lines = [
    // طاهره چپویی expense + insurance + payable (split base + extra)
    makeLine('1', '152', '100', '152100100', 'هزینه حقوق پایه', 171_797_350, 0, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('2', '152', '105', '152105100', 'هزینه حق مسکن و خواربار', 30_000_000, 0, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('3', '152', '116', '152116100', 'هزینه حق بن', 22_000_000, 0, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('4', '152', '115', '152115100', 'هزینه حقوق و مزایای متفرقه', 331_932_005, 0, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('5', '152', '110', '152110100', 'هزینه سنوات پرسنل', 14_120_330, 0, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('6', '152', '117', '152117100', 'هزینه پایه سنوات', 24_743_704, 0, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('7', '152', '109', '152109100', 'هزینه حق بیمه سهم کارفرما', 65_240_141, 0, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('8', '152', '109', '152109100', 'هزینه حق بیمه سهم کارفرما', 9_786_021, 0, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('9', '152', '107', '152107100', 'هزینه عیدی و پاداش', 28_240_660, 0, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('10', '123', '101', '123101126', 'پ چپویی طاهره', 0, 331_932_005, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('11', '129', '102', '129102100', 'حساب پرداختنی - بیمه تامین اجتماعی', 0, 22_834_049, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('12', '129', '102', '129102100', 'حساب پرداختنی - بیمه تامین اجتماعی', 0, 65_240_141, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('13', '129', '102', '129102100', 'حساب پرداختنی - بیمه تامین اجتماعی', 0, 9_786_021, 'طاهره چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('14', '123', '101', '123101126', 'پ چپویی طاهره', 0, 268_067_995, 'بابت حقوق-1405/01/01 تا 1405/01/31'),

    // علی چپویی (insurance-only with 123/101 debit & 173/100 credit reversal)
    makeLine('15', '152', '109', '152109100', 'هزینه حق بیمه سهم کارفرما', 61_291_400, 0, 'علی چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('16', '152', '109', '152109100', 'هزینه حق بیمه سهم کارفرما', 9_193_710, 0, 'علی چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('17', '123', '101', '123101190', 'پ چپویی علی', 91_937_100, 0, 'بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('18', '129', '102', '129102100', 'حساب پرداختنی - بیمه تامین اجتماعی', 0, 21_451_990, 'علی چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('19', '129', '102', '129102100', 'حساب پرداختنی - بیمه تامین اجتماعی', 0, 61_291_400, 'علی چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('20', '129', '102', '129102100', 'حساب پرداختنی - بیمه تامین اجتماعی', 0, 9_193_710, 'علی چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('21', '173', '100', '173100105', 'برگشت از هزینه ما به تفاوت بیمه', 0, 70_485_110, 'علی چپویی- بابت حقوق-1405/01/01 تا 1405/01/31'),

    // نرجس شیروانی (typo in Saman tafsili title: "پ شیروای نرجس"!)
    makeLine('22', '123', '101', '123101197', 'پ شیروای نرجس', 0, 13_760_110, 'نرجس شیروانی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('23', '123', '101', '123101197', 'پ شیروای نرجس', 0, 42_338_800, 'نرجس شیروانی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('24', '123', '101', '123101197', 'پ شیروای نرجس', 0, 8_467_760, 'نرجس شیروانی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('25', '123', '101', '123101197', 'پ شیروای نرجس', 0, 245_056_350, 'بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('26', '129', '102', '129102100', 'حساب پرداختنی - بیمه تامین اجتماعی', 0, 21_101_990, 'نرجس شیروانی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('27', '129', '102', '129102100', 'حساب پرداختنی - بیمه تامین اجتماعی', 0, 60_291_400, 'نرجس شیروانی- بابت حقوق-1405/01/01 تا 1405/01/31'),
    makeLine('28', '129', '102', '129102100', 'حساب پرداختنی - بیمه تامین اجتماعی', 0, 9_043_710, 'نرجس شیروانی- بابت حقوق-1405/01/01 تا 1405/01/31'),
  ];

  const debitSum = lines.reduce((s, l) => s + l.debitRial, 0);
  const creditSum = lines.reduce((s, l) => s + l.creditRial, 0);
  const expSum = lines.filter((l) => l.isExpensePayrollKol).reduce((s, l) => s + l.debitRial, 0);

  const summary: SamanPayrollLedgerSummaryResponse = {
    branchId: 'b-1',
    periodId: 'p-1',
    includeAllPeriods: false,
    year: 1405,
    month: 1,
    dateFrom: '1405/01/01',
    dateTo: '1405/01/31',
    configuredExpensePayrollKols: ['152'],
    personel: [],
    vouchers: [
      {
        sanadCode: '5001',
        sanadNumber: '900',
        dateJalali: '1405/01/31',
        refRaw: 'حقوق و دستمزد',
        refCategory: 'payroll',
        refCategoryLabelFa: 'حقوق و دستمزد',
        linesCount: lines.length,
        debitTotal: debitSum,
        creditTotal: creditSum,
        expensePayrollDebitTotal: expSum,
        expensePayrollCreditTotal: 0,
        isBalanced: Math.abs(debitSum - creditSum) < 1,
      },
    ],
    lines,
    totals: {
      vouchersCount: 1,
      payrollLinesCount: lines.length,
      debitTotal: debitSum,
      creditTotal: creditSum,
      expensePayrollDebitTotal: expSum,
      expensePayrollCreditTotal: 0,
      expensePayrollNetTotal: expSum,
      personelCount: 0,
    },
    diagnostics: {
      hasPayrollRefDocs: true,
      hasExpensePayrollKolMapping: true,
      hasSamanPersonelTable: false,
      payrollDocsOtherMonthsCount: 0,
    },
  };

  const res = compareErpAndSamanPayroll(erpRows, summary, 0);

  // Zero false saman-only buckets! All 3 matched with exact 0 rial variance!
  assert.equal(res.summary.samanOnlyCount, 0);
  assert.equal(res.summary.erpOnlyCount, 0);
  assert.equal(res.summary.matchedCount, 3);
  assert.equal(res.summary.matchedExactCount, 3);
  assert.equal(res.summary.insuranceVarianceCount, 0);

  // Exact aggregate insurance breakdown (7%, 20%, 3%, 30%) with zero estimates!
  assert.equal(res.samanBreakdown.estimatedInsuranceSplitCount, 0);
  assert.equal(res.differences.workerInsurance7Diff, 0);
  assert.equal(res.differences.employerInsurance20Diff, 0);
  assert.equal(res.differences.unemploymentInsurance3Diff, 0);
  assert.equal(res.differences.totalInsurance30Diff, 0);
  assert.equal(res.differences.insuranceDiffReversalDiff, 0);
  assert.equal(res.differences.netPayableDiff, 0);

  // Verify individual rows
  const tahereh = res.perPersonRows.find((r) => r.employeeCode === '201')!;
  assert.equal(tahereh.saman?.basePayableCredit, 268_067_995);
  assert.equal(tahereh.saman?.extraPayableCredit, 331_932_005);
  assert.equal(tahereh.saman?.netPayable, 600_000_000);
  assert.equal(tahereh.saman?.workerInsurance7, 22_834_049);
  assert.equal(tahereh.saman?.employerInsurance20, 65_240_141);
  assert.equal(tahereh.saman?.unemploymentInsurance3, 9_786_021);
  assert.equal(tahereh.saman?.totalInsurance30, 97_860_211);
  assert.equal(tahereh.saman?.isInsuranceEstimated, false);

  const ali = res.perPersonRows.find((r) => r.employeeCode === '202')!;
  assert.equal(ali.saman?.personnelDebit, 91_937_100);
  assert.equal(ali.saman?.netPayable, -91_937_100);
  assert.equal(ali.saman?.insuranceDiffReversal, 70_485_110);
  assert.equal(ali.diffNetPayable, 0);

  const narjes = res.perPersonRows.find((r) => r.employeeCode === '203')!;
  assert.equal(narjes.saman?.basePayableCredit, 245_056_350);
  assert.equal(narjes.saman?.extraPayableCredit, 64_566_670);
  assert.equal(narjes.saman?.netPayable, 309_623_020);
  assert.equal(narjes.diffTotalInsurance30, 0);
  assert.equal(narjes.diffNetPayable, 0);
});
