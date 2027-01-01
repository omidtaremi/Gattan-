import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateProgressivePayrollTax,
  computeEmployerPayrollCost,
  computeInsuranceReceivableFromEmployee,
} from '../src/utils/payrollTax.ts';
import { computeRealPayrollAccrualSummary } from '../src/shared/erpOperations.ts';
import {
  computeEidiAndSeveranceMonthlyAmounts,
  computeMonthlyPayrollSnapshotForEmployee,
  getEidiSalaryItemsForContract,
  getSeveranceSalaryItemsForContract,
} from '../src/utils/payrollSettlementSync.ts';
import type { AppDatabase, PayrollItem, PayrollPeriod, Personnel } from '../src/types.ts';

test('1) normal employee totalPayrollCost equals payableAmount + totalInsurance30 + payrollTax', () => {
  const payableAmount = 148_000_000;
  const workerInsurance7 = 14_000_000;
  const employerInsurance20 = 40_000_000;
  const unemploymentInsurance3 = 6_000_000;
  const payrollTax = 18_000_000;
  const totalInsurance30 = workerInsurance7 + employerInsurance20 + unemploymentInsurance3;

  const costFromSplit = computeEmployerPayrollCost({
    isInsuranceOnly: false,
    netPayableUser: payableAmount,
    workerInsurance7,
    payrollTax,
    employerInsurance20,
    unemploymentInsurance3,
  });

  assert.equal(costFromSplit, payableAmount + totalInsurance30 + payrollTax);

  const costFromCombined23 = computeEmployerPayrollCost({
    payableAmount,
    workerInsurance7,
    payrollTax,
    employerInsurance23: employerInsurance20 + unemploymentInsurance3,
  });

  assert.equal(costFromCombined23, payableAmount + totalInsurance30 + payrollTax);

  const pp: PayrollPeriod = {
    id: 'pp-p1-1404-01',
    periodId: 'p-1',
    title: 'حقوق فروردین ۱۴۰۴',
    dateRange: '1404/01/01 الی 1404/01/31',
    month: 1,
    year: 1404,
    status: 'ثبت شده',
  };
  const item: PayrollItem = {
    id: 'pi-1',
    payrollPeriodId: pp.id,
    periodId: 'p-1',
    employeeCode: '101',
    month: 1,
    year: 1404,
    baseSalary: 100_000_000,
    housingAllowance: 9_000_000,
    foodAllowance: 14_000_000,
    childAllowance: 0,
    overtimeHoursAmount: 0,
    grossSalary: 180_000_000,
    workerInsurance7,
    payrollTax,
    employerPensionShare: employerInsurance20,
    employerUnemploymentShare: unemploymentInsurance3,
    employerInsurance23: employerInsurance20 + unemploymentInsurance3,
    totalInsurance30,
    deductionsAmount: workerInsurance7 + payrollTax,
    payableAmount,
    totalPayrollCost: costFromSplit,
  };

  const summary = computeRealPayrollAccrualSummary(pp, [item], [
    { id: 'emp-1', code: '101', fullName: 'کارگر عادی' },
  ]);
  assert.equal(summary.totalEmployerCost, 180_000_000 + employerInsurance20 + unemploymentInsurance3);
  assert.equal(summary.totalEmployerCost, costFromSplit);
  assert.equal(summary.isBalanced, true);
  assert.equal(summary.balanceDiff, 0);
});

test('2) isInsuranceOnly yields zero payroll cost/payable, 30% receivable, and balanced GL summary', () => {
  const workerInsurance7 = 7_000_000;
  const employerInsurance20 = 20_000_000;
  const unemploymentInsurance3 = 3_000_000;
  const totalInsurance30 = workerInsurance7 + employerInsurance20 + unemploymentInsurance3;

  const insOnlyCost = computeEmployerPayrollCost({
    isInsuranceOnly: true,
    netPayableUser: 100_000_000,
    workerInsurance7,
    payrollTax: 5_000_000,
    employerInsurance20,
    unemploymentInsurance3,
  });
  assert.equal(insOnlyCost, 0);

  const receivable = computeInsuranceReceivableFromEmployee(true, totalInsurance30);
  assert.equal(receivable, totalInsurance30);
  assert.equal(computeInsuranceReceivableFromEmployee(false, totalInsurance30), 0);

  const pp: PayrollPeriod = {
    id: 'pp-p1-1404-02',
    periodId: 'p-1',
    title: 'حقوق اردیبهشت ۱۴۰۴',
    dateRange: '1404/02/01 الی 1404/02/31',
    month: 2,
    year: 1404,
    status: 'ثبت شده',
  };

  const insOnlyItem: PayrollItem = {
    id: 'pi-ins-only',
    payrollPeriodId: pp.id,
    periodId: 'p-1',
    employeeCode: '202',
    month: 2,
    year: 1404,
    baseSalary: 0,
    housingAllowance: 0,
    foodAllowance: 0,
    childAllowance: 0,
    overtimeHoursAmount: 0,
    deductionsAmount: 0,
    employerInsurance23: employerInsurance20 + unemploymentInsurance3,
    employerPensionShare: employerInsurance20,
    employerUnemploymentShare: unemploymentInsurance3,
    workerInsurance7,
    totalInsurance30,
    payableAmount: 0,
    totalPayrollCost: 0,
    isInsuranceOnly: true,
    insuranceReceivableFromEmployee: totalInsurance30,
  };

  const normalItem: PayrollItem = {
    id: 'pi-norm',
    payrollPeriodId: pp.id,
    periodId: 'p-1',
    employeeCode: '101',
    month: 2,
    year: 1404,
    baseSalary: 100_000_000,
    housingAllowance: 0,
    foodAllowance: 0,
    childAllowance: 0,
    overtimeHoursAmount: 0,
    grossSalary: 100_000_000,
    workerInsurance7: 7_000_000,
    payrollTax: 0,
    employerPensionShare: 20_000_000,
    employerUnemploymentShare: 3_000_000,
    employerInsurance23: 23_000_000,
    totalInsurance30: 30_000_000,
    deductionsAmount: 7_000_000,
    payableAmount: 93_000_000,
    totalPayrollCost: 123_000_000,
  };

  const soloSummary = computeRealPayrollAccrualSummary(pp, [insOnlyItem], [
    { id: 'emp-202', code: '202', fullName: 'صرفاً بیمه' },
  ]);
  assert.equal(soloSummary.totalEmployerCost, 0);
  assert.equal(soloSummary.netPayable, 0);
  assert.equal(soloSummary.grossTotal, 0);
  assert.equal(soloSummary.insuranceOnlyReceivableTotal, totalInsurance30);
  assert.equal(soloSummary.totalDebit, totalInsurance30);
  assert.equal(soloSummary.totalCredit, totalInsurance30);
  assert.equal(soloSummary.balanceDiff, 0);
  assert.equal(soloSummary.isBalanced, true);

  const mixedSummary = computeRealPayrollAccrualSummary(pp, [normalItem, insOnlyItem], [
    { id: 'emp-101', code: '101', fullName: 'کارگر عادی' },
    { id: 'emp-202', code: '202', fullName: 'صرفاً بیمه' },
  ]);
  assert.equal(mixedSummary.totalEmployerCost, 123_000_000);
  assert.equal(mixedSummary.insuranceOnlyReceivableTotal, totalInsurance30);
  assert.equal(mixedSummary.totalDebit, 123_000_000 + totalInsurance30);
  assert.equal(mixedSummary.totalCredit, 123_000_000 + totalInsurance30);
  assert.equal(mixedSummary.balanceDiff, 0);
  assert.equal(mixedSummary.isBalanced, true);
});

test('3) periodId filtering prevents settings/holidays/shifts bleed between p-1 and p-2', () => {
  const emp: Personnel = {
    id: 'emp-p1',
    periodId: 'p-1',
    employeeCode: '301',
    attendanceCode: '301',
    firstName: 'علی',
    lastName: 'رضایی',
    fullName: 'علی رضایی',
    mobile: '09120000000',
    role: 'نانوا',
    isActive: true,
    isMarried: false,
    baseSalary: 100_000_000,
    hasInsurance: true,
    childrenCount: 0,
    insuranceHistory: '',
  };

  const baseDb: AppDatabase = {
    periods: [
      { id: 'p-1', title: 'دوره ۱۴۰۴', startDate: '1404/01/01', endDate: '1404/12/29', isLocked: false },
      { id: 'p-2', title: 'دوره ۱۴۰۵', startDate: '1405/01/01', endDate: '1405/12/29', isLocked: false },
    ],
    personnel: [emp],
    monthlyWorkdaySettings: [
      // Only p-2 has a custom requiredWorkHours = 120; p-1 has no period-specific record and must NOT read p-2.
      {
        id: 'mws-p2',
        periodId: 'p-2',
        year: 1404,
        month: 2,
        daysInMonth: 31,
        fridaysCount: 4,
        nonFridayHolidays: 0,
        workingDaysCount: 27,
        requiredWorkHours: 120,
      },
    ],
    officialHolidays: [
      // Holiday only in p-2 must NOT leak into p-1
      { id: 'oh-p2', periodId: 'p-2', year: 1404, date: '1404/02/10' },
    ],
    productionSections: [
      {
        id: 'sec-p2',
        periodId: 'p-2',
        name: 'شیفت دوره ۲',
        startTime: '06:00',
        endTime: '14:00',
      },
    ],
    attendanceRecords: [
      {
        id: 'att-p1',
        periodId: 'p-1',
        employeeId: 'emp-p1',
        attendanceCode: '301',
        date: '1404/02/10',
        year: 1404,
        month: 2,
        times: ['08:00', '16:00'],
      },
    ],
  } as unknown as AppDatabase;

  // First verify: p-1 has NO period-specific settings or holiday; p-2 has requiredWorkHours=120 and holiday on 1404/02/10.
  const snapP1 = computeMonthlyPayrollSnapshotForEmployee(baseDb, 'p-1', emp, undefined, 1404, 2);
  assert.ok(snapP1);
  // 1404/02/10 is a holiday ONLY in p-2, so p-1 must NOT treat it as holiday work
  assert.equal(snapP1.holidayWorkHours, 0);
  // p-2 has requiredWorkHours = 120; p-1 falls back to 192h (not 120h), so a single day has no overtime
  assert.equal(snapP1.overtimeHours, 0);
  assert.equal(snapP1.workedDays > 0, true);

  // Now give p-1 a 4-hour monthly threshold (240 min) and p-2 a 1-hour threshold (60 min) + holiday on 1404/02/10.
  // One day of 08:00-16:00 minus 40m break = 440 net minutes.
  const dbWithP1Threshold: AppDatabase = {
    ...baseDb,
    monthlyWorkdaySettings: [
      {
        id: 'mws-p2',
        periodId: 'p-2',
        year: 1404,
        month: 2,
        daysInMonth: 31,
        fridaysCount: 4,
        nonFridayHolidays: 1,
        workingDaysCount: 26,
        requiredWorkHours: 1,
      },
      {
        id: 'mws-p1',
        periodId: 'p-1',
        year: 1404,
        month: 2,
        daysInMonth: 31,
        fridaysCount: 4,
        nonFridayHolidays: 0,
        workingDaysCount: 27,
        requiredWorkHours: 4,
      },
    ],
  };
  const snapP1NoHoliday = computeMonthlyPayrollSnapshotForEmployee(dbWithP1Threshold, 'p-1', emp, undefined, 1404, 2);
  assert.ok(snapP1NoHoliday);
  // Uses p-1's 4h (240m) threshold -> 200m extra ~= 3h overtime (NOT p-2's 1h -> 6h), and 0h holiday work
  assert.equal(snapP1NoHoliday.overtimeHours, 3);
  assert.equal(snapP1NoHoliday.holidayWorkHours, 0);

  // Now put the holiday on 1404/02/10 strictly in p-1 and verify p-1 picks up its own holiday
  const dbWithP1Holiday: AppDatabase = {
    ...dbWithP1Threshold,
    officialHolidays: [
      ...(dbWithP1Threshold.officialHolidays || []),
      { id: 'oh-p1', periodId: 'p-1', year: 1404, date: '1404/02/10' },
    ],
  };
  const snapP1OwnHoliday = computeMonthlyPayrollSnapshotForEmployee(dbWithP1Holiday, 'p-1', emp, undefined, 1404, 2);
  assert.ok(snapP1OwnHoliday);
  assert.equal(snapP1OwnHoliday.holidayWorkHours, 3);
  assert.equal(snapP1OwnHoliday.overtimeHours, 0);
});

test('4) calculateProgressivePayrollTax matches all fallback tiers and custom bracket schedules', () => {
  const ex = 120_000_000;

  // Below or equal to exemption -> 0
  assert.equal(calculateProgressivePayrollTax(0, ex, []), 0);
  assert.equal(calculateProgressivePayrollTax(ex, ex, []), 0);

  // Fallback tier 1 (10% up to 1.375 * ex = 165_000_000)
  assert.equal(calculateProgressivePayrollTax(150_000_000, ex, []), Math.round(30_000_000 * 0.10));

  // Fallback tier 2 (15% from 165M to 2.25 * ex = 270_000_000)
  assert.equal(
    calculateProgressivePayrollTax(200_000_000, ex, []),
    Math.round(45_000_000 * 0.10 + 35_000_000 * 0.15)
  );

  // Fallback tier 3 (20% from 270M to Math.round(ex * 3.3333) = 399_996_000)
  const limit4 = Math.round(ex * 3.3333);
  assert.equal(
    calculateProgressivePayrollTax(350_000_000, ex, []),
    Math.round(45_000_000 * 0.10 + 105_000_000 * 0.15 + 80_000_000 * 0.20)
  );

  // Fallback tier 4 (30% above limit4)
  assert.equal(
    calculateProgressivePayrollTax(450_000_000, ex, []),
    Math.round(
      45_000_000 * 0.10 +
        105_000_000 * 0.15 +
        (limit4 - 270_000_000) * 0.20 +
        (450_000_000 - limit4) * 0.30
    )
  );

  // Custom brackets including open-ended top tier (toAmount: null)
  const customBrackets = [
    { fromAmount: 120_000_000, toAmount: 200_000_000, taxRate: 12 },
    { fromAmount: 200_000_000, toAmount: null, taxRate: 25 },
  ];
  assert.equal(calculateProgressivePayrollTax(110_000_000, ex, customBrackets), 0);
  assert.equal(calculateProgressivePayrollTax(180_000_000, ex, customBrackets), Math.round(60_000_000 * 0.12));
  assert.equal(
    calculateProgressivePayrollTax(240_000_000, ex, customBrackets),
    Math.round(80_000_000 * 0.12 + 40_000_000 * 0.25)
  );
});

test('5) Eidi and Severance use 30-day/365-day proration by default and support configurable salary items per period', () => {
  const baseMonthlySalary = 150_000_000;
  const seniorityBase = 12_000_000;
  const housingAllowance = 9_000_000;

  const emptyDb = {
    eidiSalaryItems: [],
    severanceSalaryItems: [],
  } as unknown as AppDatabase;

  const emp = { employeeCode: '401', contractStartDate: '1405/01/01' };
  const lookup = { contractStartDate: '1405/01/01', monthDate: '1405/01/01' };

  // Default (unconfigured): 15 days worked uses only baseMonthlySalary / 365 * 15
  const def15 = computeEidiAndSeveranceMonthlyAmounts({
    eidiConfig: getEidiSalaryItemsForContract(lookup, emp, emptyDb, 'p-1'),
    severanceConfig: getSeveranceSalaryItemsForContract(lookup, emp, emptyDb, 'p-1'),
    amounts: { baseMonthlySalary, seniorityBase, housingAllowance },
    workedDays: 15,
  });
  assert.equal(def15.eidiMonthlyBase, baseMonthlySalary);
  assert.equal(def15.severanceMonthlyBase, baseMonthlySalary);
  assert.equal(def15.monthlyYearsBenefit, Math.round((baseMonthlySalary / 365) * 15));
  assert.equal(def15.monthlyEidi, Math.round(((baseMonthlySalary * 2) / 365) * 15));

  // Zero worked days -> zero Eidi & Severance
  const def0 = computeEidiAndSeveranceMonthlyAmounts({
    eidiConfig: getEidiSalaryItemsForContract(lookup, emp, emptyDb, 'p-1'),
    severanceConfig: getSeveranceSalaryItemsForContract(lookup, emp, emptyDb, 'p-1'),
    amounts: { baseMonthlySalary, seniorityBase, housingAllowance },
    workedDays: 0,
  });
  assert.equal(def0.monthlyYearsBenefit, 0);
  assert.equal(def0.monthlyEidi, 0);

  // Configured items in p-1 (with duplicate baseYearsRate in range) and different items in p-2
  const configuredDb = {
    eidiSalaryItems: [
      { id: 'eid-1', periodId: 'p-1', startDate: '1405/01/01', endDate: '1405/12/29', itemKey: 'dailyBaseSalary', itemName: 'حقوق پایه روزانه' },
      { id: 'eid-2', periodId: 'p-1', startDate: '1405/01/01', endDate: '1405/12/29', itemKey: 'baseYearsRate', itemName: 'پایه سنوات' },
      { id: 'eid-3', periodId: 'p-1', startDate: '1405/01/01', endDate: '1405/12/29', itemKey: 'baseYearsRate', itemName: 'پایه سنوات تکراری' },
      { id: 'eid-p2', periodId: 'p-2', startDate: '1405/01/01', endDate: '1405/12/29', itemKey: 'housingAllowance', itemName: 'حق مسکن' },
    ],
    severanceSalaryItems: [
      { id: 'svr-1', periodId: 'p-1', startDate: '1405/01/01', endDate: '1405/12/29', itemKey: 'dailyBaseSalary', itemName: 'حقوق پایه روزانه' },
      { id: 'svr-2', periodId: 'p-1', startDate: '1405/01/01', endDate: '1405/12/29', itemKey: 'baseYearsRate', itemName: 'پایه سنوات' },
    ],
  } as unknown as AppDatabase;

  const cfgP1 = computeEidiAndSeveranceMonthlyAmounts({
    eidiConfig: getEidiSalaryItemsForContract(lookup, emp, configuredDb, 'p-1'),
    severanceConfig: getSeveranceSalaryItemsForContract(lookup, emp, configuredDb, 'p-1'),
    amounts: { baseMonthlySalary, seniorityBase, housingAllowance },
    workedDays: 15,
  });
  const expectedBase = baseMonthlySalary + seniorityBase;
  assert.equal(cfgP1.eidiMonthlyBase, expectedBase);
  assert.equal(cfgP1.severanceMonthlyBase, expectedBase);
  assert.equal(cfgP1.monthlyYearsBenefit, Math.round((expectedBase / 365) * 15));
  assert.equal(cfgP1.monthlyEidi, Math.round(((expectedBase * 2) / 365) * 15));

  // Period p-2 only sees its own configured item (housingAllowance for Eidi, default for Severance)
  const cfgP2 = computeEidiAndSeveranceMonthlyAmounts({
    eidiConfig: getEidiSalaryItemsForContract(lookup, emp, configuredDb, 'p-2'),
    severanceConfig: getSeveranceSalaryItemsForContract(lookup, emp, configuredDb, 'p-2'),
    amounts: { baseMonthlySalary, seniorityBase, housingAllowance },
    workedDays: 30,
  });
  assert.equal(cfgP2.eidiMonthlyBase, housingAllowance);
  assert.equal(cfgP2.severanceMonthlyBase, baseMonthlySalary);
});

test('6) daily-wage employees (isDailyWage: true) have zero overtime, holiday, and Friday amounts while preserving hours', () => {
  const makeEmp = (isDailyWage: boolean): Personnel => ({
    id: isDailyWage ? 'emp-dw' : 'emp-reg',
    periodId: 'p-1',
    employeeCode: isDailyWage ? '502' : '501',
    attendanceCode: isDailyWage ? '502' : '501',
    firstName: isDailyWage ? 'رضا' : 'مهدی',
    lastName: isDailyWage ? 'روزمزد' : 'عادی',
    fullName: isDailyWage ? 'رضا روزمزد' : 'مهدی عادی',
    mobile: '09120000001',
    role: 'کارگر',
    isActive: true,
    isMarried: false,
    isDailyWage,
    baseSalary: 120_000_000,
    hasInsurance: true,
    childrenCount: 0,
    insuranceHistory: '',
  });

  const regEmp = makeEmp(false);
  const dwEmp = makeEmp(true);

  const makeAttendance = (emp: Personnel) => [
    // Regular weekday with extra hours -> overtime
    {
      id: `att-${emp.employeeCode}-wd`,
      periodId: 'p-1',
      employeeId: emp.id,
      attendanceCode: emp.attendanceCode,
      date: '1404/02/08',
      year: 1404,
      month: 2,
      times: ['08:00', '16:00'],
    },
    // Official holiday -> holiday work
    {
      id: `att-${emp.employeeCode}-hd`,
      periodId: 'p-1',
      employeeId: emp.id,
      attendanceCode: emp.attendanceCode,
      date: '1404/02/10',
      year: 1404,
      month: 2,
      times: ['08:00', '16:00'],
    },
    // Friday (1404/02/12 = Friday, 2025-05-02) -> friday work
    {
      id: `att-${emp.employeeCode}-fr`,
      periodId: 'p-1',
      employeeId: emp.id,
      attendanceCode: emp.attendanceCode,
      date: '1404/02/12',
      year: 1404,
      month: 2,
      times: ['08:00', '16:00'],
    },
  ];

  const db = {
    periods: [{ id: 'p-1', title: 'دوره ۱۴۰۴', startDate: '1404/01/01', endDate: '1404/12/29', isLocked: false }],
    personnel: [regEmp, dwEmp],
    monthlyWorkdaySettings: [
      {
        id: 'mws-p1',
        periodId: 'p-1',
        year: 1404,
        month: 2,
        daysInMonth: 31,
        fridaysCount: 4,
        nonFridayHolidays: 1,
        workingDaysCount: 26,
        requiredWorkHours: 4,
      },
    ],
    officialHolidays: [{ id: 'oh-p1', periodId: 'p-1', year: 1404, date: '1404/02/10' }],
    productionSections: [],
    attendanceRecords: [...makeAttendance(regEmp), ...makeAttendance(dwEmp)],
  } as unknown as AppDatabase;

  const regSnap = computeMonthlyPayrollSnapshotForEmployee(db, 'p-1', regEmp, undefined, 1404, 2);
  const dwSnap = computeMonthlyPayrollSnapshotForEmployee(db, 'p-1', dwEmp, undefined, 1404, 2);

  assert.ok(regSnap);
  assert.ok(dwSnap);

  // Regular employee gets positive hours AND positive amounts
  assert.ok(regSnap.overtimeHours > 0);
  assert.ok(regSnap.holidayWorkHours > 0);
  assert.ok(regSnap.fridayWorkHours > 0);
  assert.ok(regSnap.overtimeAmount > 0);
  assert.ok(regSnap.holidayWorkAmount > 0);
  assert.ok(regSnap.fridayWorkAmount > 0);

  // Daily-wage employee keeps identical worked hours, but ALL three amounts are 0
  assert.equal(dwSnap.overtimeHours, regSnap.overtimeHours);
  assert.equal(dwSnap.holidayWorkHours, regSnap.holidayWorkHours);
  assert.equal(dwSnap.fridayWorkHours, regSnap.fridayWorkHours);
  assert.equal(dwSnap.overtimeAmount, 0);
  assert.equal(dwSnap.holidayWorkAmount, 0);
  assert.equal(dwSnap.fridayWorkAmount, 0);

  // Gross salary excludes the zeroed overtime/holiday/friday amounts
  assert.equal(
    regSnap.grossSalary - dwSnap.grossSalary,
    regSnap.overtimeAmount + regSnap.holidayWorkAmount + regSnap.fridayWorkAmount
  );
});


