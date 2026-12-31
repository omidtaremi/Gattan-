/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Annual Employee Payroll Performance Report («گزارش سالانه حقوق و دستمزد پرسنل»)
 * Placed inside «محاسبه حقوق و تسهیم دستمزد» in PayrollManagement.
 *
 * Features:
 * - Reads exclusively from locked/registered detailed payroll records (`db.payrollPeriods` + `db.payrollItems`)
 *   for a selected employee across all months of a selected Jalali year.
 * - Includes Attendance Code, Personnel Code, First Name, Last Name, Regular Worked Hours,
 *   Worked Days, Insurance Days, Used Leave Hours, and all monthly items matching Settlement Step 2,
 *   PLUS Monthly Eid Bonus (عیدی و پاداش) and Monthly Severance (سنوات پایان کار ماهانه) included in Gross.
 * - Provides annual KPI summary cards, full totals footer, Excel export (XLSX), and official A4 Landscape Print.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import * as XLSX from 'xlsx';
import {
  Award,
  Calendar,
  Clock,
  Download,
  FileSpreadsheet,
  Lock,
  Printer,
  ShieldCheck,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { AppDatabase, PayrollItem, PayrollPeriod, Personnel } from '../../types';
import { formatWithCommas, toEnglishDigits, toPersianDigits } from '../../utils/persianUtils';
import SearchableSelect, { type SearchableSelectOption } from '../SearchableSelect';
import { ErpButton } from '../ui/UnifiedErpUi';

export interface AnnualEmployeePayrollReportTabProps {
  db: AppDatabase;
  activePeriodId: string;
  activePeriodLabel: string;
  personnel: Personnel[];
  defaultYear: number;
  recalculatedMonths?: Record<string, boolean>;
}

const PERSIAN_MONTHS = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];

function isJalaliLeapYear(year: number): boolean {
  const mod = ((year - (year > 0 ? 474 : 473)) % 2820 + 2820) % 2820 + 474;
  return (((mod + 38) * 682) % 2816) < 682;
}

function getDaysInPersianMonth(year: number, month: number): number {
  if (month >= 1 && month <= 6) return 31;
  if (month >= 7 && month <= 11) return 30;
  return isJalaliLeapYear(year) ? 30 : 29;
}

function normCode(val?: string | number | null): string {
  return toEnglishDigits(String(val ?? '')).trim().toLowerCase();
}

function parseHMToMinutes(hm?: string | number | null, fallbackHours?: number): number {
  if (hm !== undefined && hm !== null && String(hm).trim() !== '') {
    const raw = toEnglishDigits(String(hm)).trim();
    if (raw.includes(':')) {
      const [hStr, mStr] = raw.split(':');
      const h = Number(hStr);
      const m = Number(mStr || 0);
      if (Number.isFinite(h) && Number.isFinite(m)) {
        return Math.max(0, Math.round(h * 60 + m));
      }
    }
    const num = Number(raw.replace(/,/g, ''));
    if (Number.isFinite(num)) {
      return Math.max(0, Math.round(num * 60));
    }
  }
  if (fallbackHours !== undefined && Number.isFinite(Number(fallbackHours))) {
    return Math.max(0, Math.round(Number(fallbackHours) * 60));
  }
  return 0;
}

function formatMinutesHM(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return toPersianDigits(`${h}:${String(m).padStart(2, '0')}`);
}

function formatMinutesHMEn(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

function splitEmployeeName(emp: Personnel): { firstName: string; lastName: string; fullName: string } {
  const fn = (emp.firstName || '').trim();
  const ln = (emp.lastName || '').trim();
  if (fn || ln) {
    return {
      firstName: fn || '—',
      lastName: ln || '—',
      fullName: `${fn} ${ln}`.trim(),
    };
  }
  const full = (emp.fullName || '').trim();
  if (!full) {
    return { firstName: '—', lastName: '—', fullName: emp.employeeCode || 'بدون نام' };
  }
  const tokens = full.split(/\s+/).filter(Boolean);
  if (tokens.length === 1) {
    return { firstName: tokens[0], lastName: '—', fullName: full };
  }
  return {
    firstName: tokens[0],
    lastName: tokens.slice(1).join(' '),
    fullName: full,
  };
}

function resolveLockedUsedLeaveMinutes(snapRow: any): number {
  if (!snapRow) return 0;
  const totalLeaveMinutes = Number(snapRow.totalLeaveMinutes || 0);
  let finalLeaveMinutes: number | undefined;
  if (snapRow.finalLeaveMinutes !== undefined && snapRow.finalLeaveMinutes !== null && snapRow.finalLeaveMinutes !== '') {
    const n = Number(snapRow.finalLeaveMinutes);
    if (Number.isFinite(n)) finalLeaveMinutes = Math.max(0, Math.round(n));
  } else if (snapRow.unusedLeaveMinutes !== undefined && snapRow.unusedLeaveMinutes !== null && snapRow.unusedLeaveMinutes !== '') {
    const n = Number(snapRow.unusedLeaveMinutes);
    if (Number.isFinite(n)) finalLeaveMinutes = Math.max(0, Math.round(n));
  } else if (snapRow.finalLeaveHM || snapRow.unusedLeaveHM) {
    finalLeaveMinutes = parseHMToMinutes(snapRow.finalLeaveHM ?? snapRow.unusedLeaveHM);
  } else if (snapRow.finalLeaveHours !== undefined && snapRow.finalLeaveHours !== null && snapRow.finalLeaveHours !== '') {
    const h = Number(snapRow.finalLeaveHours);
    if (Number.isFinite(h)) finalLeaveMinutes = Math.max(0, Math.round(h * 60));
  }
  if (finalLeaveMinutes === undefined) return 0;
  return Math.max(0, Math.round(totalLeaveMinutes - finalLeaveMinutes));
}

interface AnnualMonthRow {
  month: number;
  monthName: string;
  year: number;
  totalDaysInMonth: number;
  isLocked: boolean;
  registeredAt?: string;

  attendanceCode: string;
  employeeCode: string;
  firstName: string;
  lastName: string;

  regularWorkedMinutes: number;
  workedDays: number;
  insuranceDays: number;
  usedLeaveMinutes: number;

  baseSalary: number;
  foodAllowance: number;
  housingAllowance: number;
  childAllowance: number;
  marriageAllowance: number;
  seniorityBase: number;
  jobAllowance: number;
  otherBenefits: number; // seniorityBase + jobAllowance
  monthlyEidi: number;
  monthlyYearsBenefit: number;

  overtimeMinutes: number;
  overtimeHoursDisplay: string;
  overtimePay: number;
  fridayMinutes: number;
  fridayHoursDisplay: string;
  fridayPay: number;
  holidayMinutes: number;
  holidayHoursDisplay: string;
  holidayPay: number;

  grossSalary: number; // includes monthlyEidi + monthlyYearsBenefit
  insurableGross: number;
  workerInsurance7: number;
  employerInsurance23: number;
  payrollTax: number;
  supplementaryInsurance: number;
  taxAndSupplementary: number;
  totalDeductions: number;
  netPayable: number;
  isInsuranceOnly?: boolean;
  insuranceReceivableFromEmployee: number;
}

export const AnnualEmployeePayrollReportTab: React.FC<AnnualEmployeePayrollReportTabProps> = ({
  db,
  activePeriodId,
  activePeriodLabel,
  personnel,
  defaultYear,
  recalculatedMonths = {},
}) => {
  // Determine locked PayrollPeriods in the active fiscal period
  const lockedPayrollPeriods = useMemo(() => {
    return (db.payrollPeriods || []).filter((pp) => {
      if (pp.periodId !== activePeriodId) return false;
      if (pp.status === 'پیش‌نویس') return false;
      const y = Number(pp.year || 0);
      const m = Number(pp.month || 0);
      if (!y || m < 1 || m > 12) return false;
      if (recalculatedMonths[`${y}-${m}`]) return false;
      return true;
    });
  }, [db.payrollPeriods, activePeriodId, recalculatedMonths]);

  // Available years sorted descending
  const availableYears = useMemo(() => {
    const years = new Set<number>();
    if (Number.isFinite(defaultYear) && defaultYear > 1300) years.add(defaultYear);
    lockedPayrollPeriods.forEach((pp) => {
      if (pp.year && Number(pp.year) > 1300) years.add(Number(pp.year));
    });
    (db.payrollItems || []).forEach((pi) => {
      if (pi.periodId === activePeriodId && pi.year && Number(pi.year) > 1300) {
        years.add(Number(pi.year));
      }
    });
    return Array.from(years).sort((a, b) => b - a);
  }, [lockedPayrollPeriods, db.payrollItems, activePeriodId, defaultYear]);

  const [selectedYear, setSelectedYear] = useState<number>(() => {
    if (lockedPayrollPeriods.length > 0 && lockedPayrollPeriods[0].year) {
      return Number(lockedPayrollPeriods[0].year);
    }
    return defaultYear;
  });

  useEffect(() => {
    if (availableYears.length > 0 && !availableYears.includes(selectedYear)) {
      setSelectedYear(availableYears[0]);
    }
  }, [availableYears, selectedYear]);

  // Locked periods for the selected year mapped by month (1..12)
  const lockedPeriodByMonth = useMemo(() => {
    const map = new Map<number, PayrollPeriod>();
    for (const pp of lockedPayrollPeriods) {
      if (Number(pp.year) === Number(selectedYear) && pp.month) {
        map.set(Number(pp.month), pp);
      }
    }
    return map;
  }, [lockedPayrollPeriods, selectedYear]);

  // Locked PayrollItems for the selected year grouped by normalized employeeCode -> month -> PayrollItem
  const lockedItemsByEmpCode = useMemo(() => {
    const map = new Map<string, Map<number, PayrollItem>>();
    const allItems = db.payrollItems || [];
    for (const pi of allItems) {
      if (pi.periodId !== activePeriodId) continue;
      let matchedMonth = Number(pi.month || 0);
      let matchedYear = Number(pi.year || 0);

      // Resolve via payrollPeriodId if year/month missing
      if ((!matchedYear || !matchedMonth) && pi.payrollPeriodId) {
        for (const [m, pp] of lockedPeriodByMonth.entries()) {
          if (pp.id === pi.payrollPeriodId) {
            matchedMonth = m;
            matchedYear = Number(pp.year || selectedYear);
            break;
          }
        }
      }

      if (matchedYear !== Number(selectedYear) || matchedMonth < 1 || matchedMonth > 12) continue;
      const lockedPp = lockedPeriodByMonth.get(matchedMonth);
      if (!lockedPp) continue;
      if (pi.payrollPeriodId && lockedPp.id && pi.payrollPeriodId !== lockedPp.id) {
        // Also allow matching if same year & month in activePeriodId
        if (Number(pi.year) !== Number(selectedYear) || Number(pi.month) !== matchedMonth) continue;
      }

      const codeKey = normCode(pi.employeeCode);
      if (!codeKey) continue;
      let empMonthMap = map.get(codeKey);
      if (!empMonthMap) {
        empMonthMap = new Map<number, PayrollItem>();
        map.set(codeKey, empMonthMap);
      }
      empMonthMap.set(matchedMonth, pi);
    }
    return map;
  }, [db.payrollItems, activePeriodId, selectedYear, lockedPeriodByMonth]);

  // Build unified employee list (period personnel + any historical employee present in locked payroll items)
  const selectablePersonnel = useMemo<Personnel[]>(() => {
    const byCode = new Map<string, Personnel>();
    for (const p of personnel) {
      const k = normCode(p.employeeCode);
      if (k) byCode.set(k, p);
    }
    // Include any employee present in locked payroll snapshots/items even if inactive/departed
    for (const [codeKey, mMap] of lockedItemsByEmpCode.entries()) {
      if (byCode.has(codeKey)) continue;
      let foundEmp: Personnel | null = null;
      for (const m of mMap.keys()) {
        const pp = lockedPeriodByMonth.get(m);
        const snap = pp?.attendancePerformanceSnapshot?.find(
          (s: any) => normCode(s?.employee?.employeeCode) === codeKey
        );
        if (snap?.employee) {
          foundEmp = snap.employee as Personnel;
          break;
        }
      }
      if (foundEmp) {
        byCode.set(codeKey, foundEmp);
      } else {
        const firstItem = Array.from(mMap.values())[0] as PayrollItem | undefined;
        const empCodeStr = firstItem?.employeeCode || codeKey;
        byCode.set(codeKey, {
          id: `locked-emp-${codeKey}`,
          periodId: activePeriodId,
          employeeCode: empCodeStr,
          fullName: `پرسنل کد ${empCodeStr}`,
          isActive: false,
        });
      }
    }
    return Array.from(byCode.values()).sort((a, b) => {
      const aCount = lockedItemsByEmpCode.get(normCode(a.employeeCode))?.size || 0;
      const bCount = lockedItemsByEmpCode.get(normCode(b.employeeCode))?.size || 0;
      if (bCount !== aCount) return bCount - aCount;
      return splitEmployeeName(a).fullName.localeCompare(splitEmployeeName(b).fullName, 'fa');
    });
  }, [personnel, lockedItemsByEmpCode, lockedPeriodByMonth, activePeriodId]);

  const [selectedEmpCode, setSelectedEmpCode] = useState<string>('');
  const [showAll12Months, setShowAll12Months] = useState<boolean>(false);
  const [printPreviewOpen, setPrintPreviewOpen] = useState<boolean>(false);

  // Auto-select first employee that has locked payroll months when opening the tab
  useEffect(() => {
    if (selectedEmpCode && selectablePersonnel.some((p) => normCode(p.employeeCode) === normCode(selectedEmpCode))) {
      return;
    }
    const firstWithLocked = selectablePersonnel.find(
      (p) => (lockedItemsByEmpCode.get(normCode(p.employeeCode))?.size || 0) > 0
    );
    if (firstWithLocked) {
      setSelectedEmpCode(firstWithLocked.employeeCode);
    } else if (selectablePersonnel.length > 0) {
      setSelectedEmpCode(selectablePersonnel[0].employeeCode);
    } else {
      setSelectedEmpCode('');
    }
  }, [selectablePersonnel, lockedItemsByEmpCode, selectedEmpCode]);

  const selectedEmployee = useMemo(() => {
    if (!selectedEmpCode) return null;
    const k = normCode(selectedEmpCode);
    return selectablePersonnel.find((p) => normCode(p.employeeCode) === k) || null;
  }, [selectablePersonnel, selectedEmpCode]);

  const employeeOptions = useMemo<SearchableSelectOption[]>(() => {
    return selectablePersonnel.map((emp) => {
      const { fullName } = splitEmployeeName(emp);
      const lockedCount = lockedItemsByEmpCode.get(normCode(emp.employeeCode))?.size || 0;
      const subParts: string[] = [];
      if (emp.employeeCode) subParts.push(`کد پرسنلی: ${toPersianDigits(emp.employeeCode)}`);
      if (emp.attendanceCode) subParts.push(`کد تردد: ${toPersianDigits(emp.attendanceCode)}`);
      if (emp.role) subParts.push(emp.role);
      subParts.push(
        lockedCount > 0
          ? `${toPersianDigits(lockedCount)} ماه سند قفل‌شده`
          : 'بدون سند قفل‌شده در این سال'
      );
      return {
        value: emp.employeeCode,
        label: fullName,
        subLabel: subParts.join(' | '),
        searchText: `${fullName} ${emp.employeeCode || ''} ${emp.attendanceCode || ''} ${emp.nationalId || ''} ${emp.role || ''}`,
      };
    });
  }, [selectablePersonnel, lockedItemsByEmpCode]);

  // Build monthly rows for the selected employee & year (exclusively from locked payroll documents)
  const all12MonthRows = useMemo<AnnualMonthRow[]>(() => {
    if (!selectedEmployee) return [];
    const empCodeNorm = normCode(selectedEmployee.employeeCode);
    const empAttNorm = normCode(selectedEmployee.attendanceCode);
    const { firstName, lastName } = splitEmployeeName(selectedEmployee);
    const empMonthMap = lockedItemsByEmpCode.get(empCodeNorm);

    const rows: AnnualMonthRow[] = [];
    for (let month = 1; month <= 12; month++) {
      const monthName = PERSIAN_MONTHS[month - 1];
      const totalDaysInMonth = getDaysInPersianMonth(selectedYear, month);
      const lockedPp = lockedPeriodByMonth.get(month);
      const item = empMonthMap?.get(month);

      if (!lockedPp || !item) {
        rows.push({
          month,
          monthName,
          year: selectedYear,
          totalDaysInMonth,
          isLocked: false,
          attendanceCode: selectedEmployee.attendanceCode || '—',
          employeeCode: selectedEmployee.employeeCode || '—',
          firstName,
          lastName,
          regularWorkedMinutes: 0,
          workedDays: 0,
          insuranceDays: 0,
          usedLeaveMinutes: 0,
          baseSalary: 0,
          foodAllowance: 0,
          housingAllowance: 0,
          childAllowance: 0,
          marriageAllowance: 0,
          seniorityBase: 0,
          jobAllowance: 0,
          otherBenefits: 0,
          monthlyEidi: 0,
          monthlyYearsBenefit: 0,
          overtimeMinutes: 0,
          overtimeHoursDisplay: '۰:۰۰',
          overtimePay: 0,
          fridayMinutes: 0,
          fridayHoursDisplay: '۰:۰۰',
          fridayPay: 0,
          holidayMinutes: 0,
          holidayHoursDisplay: '۰:۰۰',
          holidayPay: 0,
          grossSalary: 0,
          insurableGross: 0,
          workerInsurance7: 0,
          employerInsurance23: 0,
          payrollTax: 0,
          supplementaryInsurance: 0,
          taxAndSupplementary: 0,
          totalDeductions: 0,
          netPayable: 0,
          isInsuranceOnly: false,
          insuranceReceivableFromEmployee: 0,
        });
        continue;
      }

      const snapRow = lockedPp.attendancePerformanceSnapshot?.find(
        (s: any) =>
          s?.employee?.id === selectedEmployee.id ||
          (empCodeNorm && normCode(s?.employee?.employeeCode) === empCodeNorm) ||
          (empAttNorm && normCode(s?.employee?.attendanceCode) === empAttNorm)
      );

      const regularWorkedMinutes =
        item.workedHoursHM || item.workedHours !== undefined
          ? parseHMToMinutes(item.workedHoursHM, item.workedHours)
          : snapRow?.finalWorkedMinutes !== undefined
          ? Math.max(0, Math.round(Number(snapRow.finalWorkedMinutes)))
          : parseHMToMinutes(snapRow?.finalWorkedHM, snapRow?.finalWorkedHours);

      const workedDays = Number(
        item.workDaysCount ?? item.attendanceDaysWorked ?? snapRow?.daysWorkedCount ?? snapRow?.attendanceDaysWorked ?? totalDaysInMonth
      );
      const insuranceDays = Number(item.insuranceDaysCount ?? workedDays);
      const usedLeaveMinutes = resolveLockedUsedLeaveMinutes(snapRow);

      const baseSalary = Math.round(Number(item.baseSalary || 0));
      const foodAllowance = Math.round(Number(item.foodAllowance || 0));
      const housingAllowance = Math.round(Number(item.housingAllowance || 0));
      const childAllowance = Math.round(Number(item.childAllowance || 0));
      const marriageAllowance = Math.round(Number(item.marriageAllowance || 0));
      const seniorityBase = Math.round(Number(item.seniorityBase || 0));
      const jobAllowance = Math.round(Number(item.jobAllowance || 0));
      const otherBenefits = seniorityBase + jobAllowance;
      const monthlyEidi = Math.round(Number(item.monthlyEidi || 0));
      const monthlyYearsBenefit = Math.round(Number(item.monthlyYearsBenefit || 0));

      const overtimeMinutes = parseHMToMinutes(item.overtimeHoursHM, item.overtimeHours);
      const overtimePay = Math.round(Number(item.overtimePay ?? item.overtimeHoursAmount ?? 0));
      const fridayMinutes = parseHMToMinutes(item.fridayWorkHoursHM, item.fridayWorkHours);
      const fridayPay = Math.round(Number(item.fridayWorkPay || 0));
      const holidayMinutes = parseHMToMinutes(item.holidayWorkHoursHM, item.holidayWorkHours);
      const holidayPay = Math.round(Number(item.holidayWorkPay || 0));

      // Gross salary MUST include monthlyEidi & monthlyYearsBenefit per user's specification
      const computedGrossWithEidiAndYears =
        baseSalary +
        foodAllowance +
        housingAllowance +
        childAllowance +
        marriageAllowance +
        seniorityBase +
        jobAllowance +
        monthlyEidi +
        monthlyYearsBenefit +
        overtimePay +
        fridayPay +
        holidayPay;

      const grossSalary =
        item.grossSalary !== undefined && item.grossSalary !== null
          ? Math.round(Number(item.grossSalary))
          : computedGrossWithEidiAndYears;

      const insurableGross =
        item.insurableBase !== undefined && item.insurableBase !== null
          ? Math.round(Number(item.insurableBase))
          : insuranceDays > 0
          ? baseSalary + foodAllowance + housingAllowance
          : 0;

      const workerInsurance7 =
        item.workerInsurance7 !== undefined && item.workerInsurance7 !== null
          ? Math.round(Number(item.workerInsurance7))
          : Math.round(insurableGross * 0.07);

      const employerInsurance23 =
        item.employerInsurance23 !== undefined && item.employerInsurance23 !== null
          ? Math.round(Number(item.employerInsurance23))
          : Math.round(Number(item.employerPensionShare || 0) + Number(item.employerUnemploymentShare || 0));

      const payrollTax = Math.round(Number(item.payrollTax || 0));
      const supplementaryInsurance = Math.round(Number(item.supplementaryInsurance || 0));
      const taxAndSupplementary = payrollTax + supplementaryInsurance;
      const totalDeductions =
        item.deductionsAmount !== undefined && item.deductionsAmount !== null
          ? Math.round(Number(item.deductionsAmount))
          : workerInsurance7 + taxAndSupplementary;

      const isInsuranceOnly = Boolean(item.isInsuranceOnly);
      const insuranceReceivableFromEmployee = isInsuranceOnly
        ? Math.round(
            Number(
              item.insuranceReceivableFromEmployee !== undefined && item.insuranceReceivableFromEmployee !== null
                ? item.insuranceReceivableFromEmployee
                : workerInsurance7 + employerInsurance23
            )
          )
        : 0;

      const netPayable = isInsuranceOnly
        ? 0
        : item.payableAmount !== undefined && item.payableAmount !== null
        ? Math.round(Number(item.payableAmount))
        : Math.max(0, grossSalary - totalDeductions);

      rows.push({
        month,
        monthName,
        year: selectedYear,
        totalDaysInMonth,
        isLocked: true,
        registeredAt: lockedPp.registeredAt,
        attendanceCode: selectedEmployee.attendanceCode || snapRow?.employee?.attendanceCode || '—',
        employeeCode: selectedEmployee.employeeCode || item.employeeCode,
        firstName,
        lastName,
        regularWorkedMinutes,
        workedDays,
        insuranceDays,
        usedLeaveMinutes,
        baseSalary,
        foodAllowance,
        housingAllowance,
        childAllowance,
        marriageAllowance,
        seniorityBase,
        jobAllowance,
        otherBenefits,
        monthlyEidi,
        monthlyYearsBenefit,
        overtimeMinutes,
        overtimeHoursDisplay: formatMinutesHM(overtimeMinutes),
        overtimePay,
        fridayMinutes,
        fridayHoursDisplay: formatMinutesHM(fridayMinutes),
        fridayPay,
        holidayMinutes,
        holidayHoursDisplay: formatMinutesHM(holidayMinutes),
        holidayPay,
        grossSalary,
        insurableGross,
        workerInsurance7,
        employerInsurance23,
        payrollTax,
        supplementaryInsurance,
        taxAndSupplementary,
        totalDeductions,
        netPayable,
        isInsuranceOnly,
        insuranceReceivableFromEmployee,
      });
    }
    return rows;
  }, [selectedEmployee, selectedYear, lockedItemsByEmpCode, lockedPeriodByMonth]);

  const lockedRows = useMemo(() => all12MonthRows.filter((r) => r.isLocked), [all12MonthRows]);
  const visibleRows = showAll12Months ? all12MonthRows : lockedRows;

  // Annual summary totals (always summed over locked months)
  const totals = useMemo(() => {
    const acc = {
      lockedMonthsCount: lockedRows.length,
      regularWorkedMinutes: 0,
      workedDays: 0,
      insuranceDays: 0,
      usedLeaveMinutes: 0,
      baseSalary: 0,
      foodAllowance: 0,
      housingAllowance: 0,
      childAllowance: 0,
      marriageAllowance: 0,
      seniorityBase: 0,
      jobAllowance: 0,
      otherBenefits: 0,
      monthlyEidi: 0,
      monthlyYearsBenefit: 0,
      overtimeMinutes: 0,
      overtimePay: 0,
      fridayMinutes: 0,
      fridayPay: 0,
      holidayMinutes: 0,
      holidayPay: 0,
      grossSalary: 0,
      insurableGross: 0,
      workerInsurance7: 0,
      employerInsurance23: 0,
      payrollTax: 0,
      supplementaryInsurance: 0,
      taxAndSupplementary: 0,
      totalDeductions: 0,
      netPayable: 0,
      insuranceReceivableFromEmployee: 0,
    };
    for (const r of lockedRows) {
      acc.regularWorkedMinutes += r.regularWorkedMinutes;
      acc.workedDays += r.workedDays;
      acc.insuranceDays += r.insuranceDays;
      acc.usedLeaveMinutes += r.usedLeaveMinutes;
      acc.baseSalary += r.baseSalary;
      acc.foodAllowance += r.foodAllowance;
      acc.housingAllowance += r.housingAllowance;
      acc.childAllowance += r.childAllowance;
      acc.marriageAllowance += r.marriageAllowance;
      acc.seniorityBase += r.seniorityBase;
      acc.jobAllowance += r.jobAllowance;
      acc.otherBenefits += r.otherBenefits;
      acc.monthlyEidi += r.monthlyEidi;
      acc.monthlyYearsBenefit += r.monthlyYearsBenefit;
      acc.overtimeMinutes += r.overtimeMinutes;
      acc.overtimePay += r.overtimePay;
      acc.fridayMinutes += r.fridayMinutes;
      acc.fridayPay += r.fridayPay;
      acc.holidayMinutes += r.holidayMinutes;
      acc.holidayPay += r.holidayPay;
      acc.grossSalary += r.grossSalary;
      acc.insurableGross += r.insurableGross;
      acc.workerInsurance7 += r.workerInsurance7;
      acc.employerInsurance23 += r.employerInsurance23;
      acc.payrollTax += r.payrollTax;
      acc.supplementaryInsurance += r.supplementaryInsurance;
      acc.taxAndSupplementary += r.taxAndSupplementary;
      acc.totalDeductions += r.totalDeductions;
      acc.netPayable += r.netPayable;
      acc.insuranceReceivableFromEmployee += r.insuranceReceivableFromEmployee;
    }
    return acc;
  }, [lockedRows]);

  const empNameParts = selectedEmployee ? splitEmployeeName(selectedEmployee) : null;

  // Toggle body print isolation class while official print modal is open
  useEffect(() => {
    if (printPreviewOpen) {
      document.body.classList.add('settlement-print-active');
    } else {
      document.body.classList.remove('settlement-print-active');
    }
    return () => {
      document.body.classList.remove('settlement-print-active');
    };
  }, [printPreviewOpen]);

  const handleExportExcel = () => {
    if (!selectedEmployee || visibleRows.length === 0) return;
    const sheetRows = visibleRows.map((r) => ({
      'ماه': `${r.monthName} ${selectedYear}`,
      'وضعیت سند': r.isLocked ? 'قفل‌شده' : 'قفل نشده',
      'کد تردد': r.attendanceCode,
      'کد پرسنلی': r.employeeCode,
      'نام': r.firstName,
      'نام خانوادگی': r.lastName,
      'ساعت کارکرد عادی': formatMinutesHMEn(r.regularWorkedMinutes),
      'روز کارکرد': r.workedDays,
      'کارکرد بیمه': r.insuranceDays,
      'مرخصی استفاده‌شده': formatMinutesHMEn(r.usedLeaveMinutes),
      'حقوق پایه (ریال)': r.baseSalary,
      'بن خواربار (ریال)': r.foodAllowance,
      'حق مسکن (ریال)': r.housingAllowance,
      'حق اولاد (ریال)': r.childAllowance,
      'حق تاهل (ریال)': r.marriageAllowance,
      'سایر مزایا (ریال)': r.otherBenefits,
      'عیدی و پاداش ماهانه (ریال)': r.monthlyEidi,
      'سنوات پایان کار ماهانه (ریال)': r.monthlyYearsBenefit,
      'اضافه‌کار (ساعت)': formatMinutesHMEn(r.overtimeMinutes),
      'مبلغ اضافه‌کار (ریال)': r.overtimePay,
      'جمعه‌کاری (ساعت)': formatMinutesHMEn(r.fridayMinutes),
      'مبلغ جمعه‌کاری (ریال)': r.fridayPay,
      'تعطیل‌کاری (ساعت)': formatMinutesHMEn(r.holidayMinutes),
      'مبلغ تعطیل‌کاری (ریال)': r.holidayPay,
      'ناخالص ماه (ریال)': r.grossSalary,
      'مشمول بیمه (ریال)': r.insurableGross,
      'بیمه ۷٪ کارگر (ریال)': r.workerInsurance7,
      'مالیات و تکمیلی (ریال)': r.taxAndSupplementary,
      'خالص پرداختی ماه (ریال)': r.netPayable,
      'بدهی بیمه ۳۰٪ بازیافتی از شخص (ریال)': r.insuranceReceivableFromEmployee,
    }));

    sheetRows.push({
      'ماه': `سرجمع سالانه (${totals.lockedMonthsCount} ماه قفل‌شده)`,
      'وضعیت سند': 'جمع کل',
      'کد تردد': selectedEmployee.attendanceCode || '—',
      'کد پرسنلی': selectedEmployee.employeeCode,
      'نام': empNameParts?.firstName || '—',
      'نام خانوادگی': empNameParts?.lastName || '—',
      'ساعت کارکرد عادی': formatMinutesHMEn(totals.regularWorkedMinutes),
      'روز کارکرد': totals.workedDays,
      'کارکرد بیمه': totals.insuranceDays,
      'مرخصی استفاده‌شده': formatMinutesHMEn(totals.usedLeaveMinutes),
      'حقوق پایه (ریال)': totals.baseSalary,
      'بن خواربار (ریال)': totals.foodAllowance,
      'حق مسکن (ریال)': totals.housingAllowance,
      'حق اولاد (ریال)': totals.childAllowance,
      'حق تاهل (ریال)': totals.marriageAllowance,
      'سایر مزایا (ریال)': totals.otherBenefits,
      'عیدی و پاداش ماهانه (ریال)': totals.monthlyEidi,
      'سنوات پایان کار ماهانه (ریال)': totals.monthlyYearsBenefit,
      'اضافه‌کار (ساعت)': formatMinutesHMEn(totals.overtimeMinutes),
      'مبلغ اضافه‌کار (ریال)': totals.overtimePay,
      'جمعه‌کاری (ساعت)': formatMinutesHMEn(totals.fridayMinutes),
      'مبلغ جمعه‌کاری (ریال)': totals.fridayPay,
      'تعطیل‌کاری (ساعت)': formatMinutesHMEn(totals.holidayMinutes),
      'مبلغ تعطیل‌کاری (ریال)': totals.holidayPay,
      'ناخالص ماه (ریال)': totals.grossSalary,
      'مشمول بیمه (ریال)': totals.insurableGross,
      'بیمه ۷٪ کارگر (ریال)': totals.workerInsurance7,
      'مالیات و تکمیلی (ریال)': totals.taxAndSupplementary,
      'خالص پرداختی ماه (ریال)': totals.netPayable,
      'بدهی بیمه ۳۰٪ بازیافتی از شخص (ریال)': totals.insuranceReceivableFromEmployee,
    });

    const ws = XLSX.utils.json_to_sheet(sheetRows);
    ws['!views'] = [{ RTL: true }];
    ws['!cols'] = [
      { wch: 16 },
      { wch: 11 },
      { wch: 11 },
      { wch: 12 },
      { wch: 14 },
      { wch: 18 },
      { wch: 14 },
      { wch: 10 },
      { wch: 10 },
      { wch: 14 },
      { wch: 16 },
      { wch: 15 },
      { wch: 15 },
      { wch: 15 },
      { wch: 15 },
      { wch: 15 },
      { wch: 16 },
      { wch: 16 },
      { wch: 12 },
      { wch: 15 },
      { wch: 12 },
      { wch: 15 },
      { wch: 12 },
      { wch: 15 },
      { wch: 18 },
      { wch: 17 },
      { wch: 15 },
      { wch: 16 },
      { wch: 18 },
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'گزارش سالانه حقوق');
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([out], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      const safeName = (empNameParts?.fullName || selectedEmployee.employeeCode).replace(/[\\/:*?"<>|]/g, '-');
      a.href = url;
      a.download = `گزارش-سالانه-حقوق-${safeName}-${selectedYear}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
  };

  const todayJalaliLabel = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('fa-IR', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
    } catch {
      return '';
    }
  }, []);

  return (
    <div className="space-y-5 animate-fade-in text-right font-sans" dir="rtl">
      <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-4 sm:p-6 shadow-xl space-y-5">
      {/* Top Filter & Actions Panel */}
      <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-500 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-black text-slate-100 flex items-center gap-2 flex-wrap">
                <span>گزارش سالانه عملکرد حقوق و دستمزد پرسنل</span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  <Lock className="w-3 h-3" />
                  منحصراً از اسناد حقوق قفل‌شده
                </span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                بررسی ریز اقلام حقوق، کارکرد، عیدی و سنوات ماهانه (لحاظ‌شده در ناخالص)، بیمه، مالیات و خالص پرداختی یک پرسنل در ماه‌های مختلف سال «{toPersianDigits(selectedYear)}» همراه با سرجمع سالانه و چاپ رسمی.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ErpButton
              variant="secondary"
              size="sm"
              disabled={!selectedEmployee || lockedRows.length === 0}
              onClick={handleExportExcel}
              icon={<Download className="w-3.5 h-3.5 text-emerald-500" />}
            >
              خروجی اکسل
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              disabled={!selectedEmployee || lockedRows.length === 0}
              onClick={() => setPrintPreviewOpen(true)}
              icon={<Printer className="w-3.5 h-3.5" />}
            >
              پیش‌نمایش و چاپ گزارش
            </ErpButton>
          </div>
        </div>

        {/* Controls Row: Employee Selector + Year Selector + View Toggle */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-6 space-y-1">
            <label className="block text-[11px] font-bold text-slate-300">
              انتخاب پرسنل (جستجو با نام، کد پرسنلی، کد تردد یا کد ملی)
            </label>
            <SearchableSelect
              options={employeeOptions}
              value={selectedEmpCode}
              onChange={setSelectedEmpCode}
              placeholder="نام یا کد پرسنلی را جستجو و انتخاب کنید..."
              searchPlaceholder="جستجوی نام، کد پرسنلی یا کد تردد..."
              emptyText="پرسنلی با این مشخصات یافت نشد"
              usePortal
            />
          </div>

          <div className="md:col-span-2 space-y-1">
            <label className="block text-[11px] font-bold text-slate-300">سال گزارش</label>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-100 outline-none focus:border-rose-500"
            >
              {availableYears.map((y) => (
                <option key={y} value={y}>
                  سال {toPersianDigits(y)}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4 flex items-center justify-end">
            <div className="inline-flex rounded-xl border border-slate-800 bg-slate-900 p-1 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setShowAll12Months(false)}
                className={`flex-1 sm:flex-none px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                  !showAll12Months
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                فقط ماه‌های قفل‌شده ({toPersianDigits(lockedRows.length)})
              </button>
              <button
                type="button"
                onClick={() => setShowAll12Months(true)}
                className={`flex-1 sm:flex-none px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                  showAll12Months
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                نمایش کل ۱۲ ماه سال
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Employee Profile Identity Strip */}
      {selectedEmployee && empNameParts && (
        <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4 shadow-sm">
          <div className="flex flex-wrap items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center text-rose-500 shrink-0">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-black text-slate-100">
                  {empNameParts.firstName} {empNameParts.lastName !== '—' ? empNameParts.lastName : ''}
                </span>
                {selectedEmployee.role && (
                  <span className="px-2 py-0.5 rounded-lg bg-slate-800 border border-slate-700 text-[10px] font-bold text-slate-300">
                    {selectedEmployee.role}
                  </span>
                )}
                <span
                  className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border ${
                    selectedEmployee.isActive
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                  }`}
                >
                  {selectedEmployee.isActive ? 'شاغل / فعال' : 'غیرفعال / ترک کار'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-[11px] text-slate-400">
                <span>
                  کد تردد:{' '}
                  <strong className="text-sky-400 font-mono">
                    {selectedEmployee.attendanceCode ? toPersianDigits(selectedEmployee.attendanceCode) : '—'}
                  </strong>
                </span>
                <span>
                  کد پرسنلی:{' '}
                  <strong className="text-slate-100 font-mono">
                    {toPersianDigits(selectedEmployee.employeeCode)}
                  </strong>
                </span>
                {selectedEmployee.nationalId && (
                  <span>
                    کد ملی:{' '}
                    <strong className="text-slate-200 font-mono">
                      {toPersianDigits(selectedEmployee.nationalId)}
                    </strong>
                  </span>
                )}
                {selectedEmployee.entryDate && (
                  <span>
                    تاریخ استخدام:{' '}
                    <strong className="text-slate-200 font-mono">
                      {toPersianDigits(selectedEmployee.entryDate)}
                    </strong>
                  </span>
                )}
                {selectedEmployee.insuranceDate && (
                  <span>
                    شروع بیمه:{' '}
                    <strong className="text-slate-200 font-mono">
                      {toPersianDigits(selectedEmployee.insuranceDate)}
                    </strong>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <div className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300">
              دوره مالی: <strong className="text-emerald-400">{activePeriodLabel}</strong>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300">
              ماه‌های قفل‌شده سال {toPersianDigits(selectedYear)}:{' '}
              <strong className="text-slate-100 font-mono">
                {toPersianDigits(totals.lockedMonthsCount)} از ۱۲
              </strong>
            </div>
          </div>
        </div>
      )}

      {/* Annual KPI Summary Cards */}
      {selectedEmployee && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {/* Gross Including Eidi & Severance */}
          <div className="bg-slate-950 border border-amber-500/30 rounded-2xl p-4 space-y-1.5 shadow-sm min-w-0">
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-amber-400">
              <span className="truncate">جمع ناخالص سالانه (با عیدی و سنوات)</span>
              <TrendingUp className="w-4 h-4 shrink-0" />
            </div>
            <div className="flex flex-wrap items-baseline gap-1 min-w-0">
              <span dir="ltr" className="text-sm sm:text-base font-black font-mono tabular-nums break-words text-slate-100">
                {formatWithCommas(totals.grossSalary)}
              </span>
              <span className="text-[10px] font-sans font-bold text-slate-400 shrink-0">ریال</span>
            </div>
            <div className="text-[10.5px] text-slate-400 break-words">
              شامل عیدی:{' '}
              <span dir="ltr" className="font-mono tabular-nums text-amber-300 inline-block">{formatWithCommas(totals.monthlyEidi)}</span> · سنوات:{' '}
              <span dir="ltr" className="font-mono tabular-nums text-amber-300 inline-block">{formatWithCommas(totals.monthlyYearsBenefit)}</span>
            </div>
          </div>

          {/* Net Payable */}
          <div className="bg-slate-950 border border-emerald-500/30 rounded-2xl p-4 space-y-1.5 shadow-sm min-w-0">
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-emerald-400">
              <span className="truncate">جمع خالص پرداختی سالانه</span>
              <Wallet className="w-4 h-4 shrink-0" />
            </div>
            <div className="flex flex-wrap items-baseline gap-1 min-w-0">
              <span dir="ltr" className="text-sm sm:text-base font-black font-mono tabular-nums break-words text-emerald-400">
                {formatWithCommas(totals.netPayable)}
              </span>
              <span className="text-[10px] font-sans font-bold text-slate-400 shrink-0">ریال</span>
            </div>
            <div className="text-[10.5px] text-slate-400 break-words">
              میانگین ماهانه:{' '}
              <span dir="ltr" className="font-mono tabular-nums text-slate-200 inline-block">
                {totals.lockedMonthsCount > 0
                  ? formatWithCommas(Math.round(totals.netPayable / totals.lockedMonthsCount))
                  : '۰'}
              </span>{' '}
              ریال
            </div>
          </div>

          {/* Work Hours, Days & Insurance Days */}
          <div className="bg-slate-950 border border-sky-500/30 rounded-2xl p-4 space-y-1.5 shadow-sm min-w-0">
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-sky-400">
              <span className="truncate">جمع کارکرد و بیمه سالانه</span>
              <Clock className="w-4 h-4 shrink-0" />
            </div>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm font-black font-mono tabular-nums text-slate-100">
              <span><span dir="ltr" className="inline-block">{formatMinutesHM(totals.regularWorkedMinutes)}</span> <span className="text-[10px] font-sans text-slate-400">ساعت عادی</span></span>
              <span className="text-slate-500">|</span>
              <span><span dir="ltr" className="inline-block">{toPersianDigits(totals.workedDays)}</span> <span className="text-[10px] font-sans text-slate-400">روز</span></span>
            </div>
            <div className="text-[10.5px] text-slate-400 break-words">
              کارکرد بیمه:{' '}
              <strong className="font-mono tabular-nums text-sky-400">{toPersianDigits(totals.insuranceDays)} روز</strong> · اضافه‌کار:{' '}
              <strong dir="ltr" className="font-mono tabular-nums text-amber-400 inline-block">{formatMinutesHM(totals.overtimeMinutes)}</strong>
            </div>
          </div>

          {/* Total Deductions & Insurable Base */}
          <div className="bg-slate-950 border border-rose-500/30 rounded-2xl p-4 space-y-1.5 shadow-sm min-w-0">
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-rose-400">
              <span className="truncate">جمع کسورات (بیمه ۷٪، مالیات و تکمیلی)</span>
              <ShieldCheck className="w-4 h-4 shrink-0" />
            </div>
            <div className="flex flex-wrap items-baseline gap-1 min-w-0">
              <span dir="ltr" className="text-sm sm:text-base font-black font-mono tabular-nums break-words text-rose-400">
                {formatWithCommas(totals.workerInsurance7 + totals.taxAndSupplementary)}
              </span>
              <span className="text-[10px] font-sans font-bold text-slate-400 shrink-0">ریال</span>
            </div>
            <div className="text-[10.5px] text-slate-400 break-words">
              مشمول بیمه:{' '}
              <span dir="ltr" className="font-mono tabular-nums text-sky-400 inline-block">{formatWithCommas(totals.insurableGross)}</span> · بیمه کارفرما ۲۳٪:{' '}
              <span dir="ltr" className="font-mono tabular-nums text-slate-300 inline-block">{formatWithCommas(totals.employerInsurance23)}</span>
            </div>
          </div>
        </div>
      )}
      {selectedEmployee && totals.insuranceReceivableFromEmployee > 0 && (
        <div className="bg-cyan-950/35 border border-cyan-500/40 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-cyan-200">
          <span>جمع بدهی بیمه ۳۰٪ بازیافتی از شخص (ماه‌های صرفاً بیمه بدون کارکرد):</span>
          <span dir="ltr" className="font-mono font-black text-cyan-300 tabular-nums">
            {formatWithCommas(totals.insuranceReceivableFromEmployee)} ریال
          </span>
        </div>
      )}

      {/* Main Monthly Detailed Payroll Report Table */}
      <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden shadow-md">
        <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-900/80">
          <h4 className="text-xs sm:text-sm font-black text-slate-100 flex items-center gap-2">
            <Calendar className="w-4 h-4 text-rose-500" />
            <span>
              ریز اقلام حقوق و دستمزد ماه به ماه — سال {toPersianDigits(selectedYear)} (منحصراً اسناد قفل‌شده)
            </span>
          </h4>
          <span className="text-[11px] text-slate-400">
            تمامی مبالغ به <strong className="text-slate-200">ریال</strong> · عیدی و پاداش و سنوات پایان کار ماهانه در ناخالص لحاظ شده‌اند
          </span>
        </div>

        {!selectedEmployee ? (
          <div className="p-12 text-center space-y-2">
            <Users className="w-10 h-10 text-slate-500 mx-auto" />
            <div className="text-sm font-bold text-slate-300">پرسنلی برای نمایش گزارش یافت نشد</div>
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="p-12 text-center space-y-2.5">
            <Lock className="w-10 h-10 text-slate-500 mx-auto" />
            <div className="text-sm font-black text-slate-200">
              برای «{empNameParts?.fullName}» در سال {toPersianDigits(selectedYear)} سند حقوق قفل‌شده‌ای ثبت نشده است
            </div>
            <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
              این گزارش منحصراً از اسناد حقوق و دستمزد ثبت و قفل‌شده در جدول «محاسبه تفصیلی حقوق و دستمزد پرسنل» خوانده می‌شود. پس از ثبت و قفل نمودن لیست حقوق هر ماه، اطلاعات آن به‌صورت خودکار در این جدول و سرجمع سالانه نمایش داده خواهد شد.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-[11px] border-collapse">
              <thead className="bg-slate-900 text-slate-300 border-b border-slate-800 font-bold whitespace-nowrap">
                <tr>
                  <th className="p-2.5 sticky right-0 bg-slate-900 z-10 border-l border-slate-800">ماه</th>
                  <th className="p-2 text-center">کد تردد</th>
                  <th className="p-2 text-center">کد پرسنلی</th>
                  <th className="p-2">نام</th>
                  <th className="p-2">نام خانوادگی</th>
                  <th className="p-2 text-center text-sky-400">ساعت کارکرد عادی</th>
                  <th className="p-2 text-center">روز کارکرد</th>
                  <th className="p-2 text-center text-sky-400">کارکرد بیمه</th>
                  <th className="p-2 text-center">مرخصی استفاده شده</th>
                  <th className="p-2 text-left">حقوق پایه</th>
                  <th className="p-2 text-left">بن خواربار</th>
                  <th className="p-2 text-left">حق مسکن</th>
                  <th className="p-2 text-left">حق اولاد</th>
                  <th className="p-2 text-left">حق تاهل</th>
                  <th className="p-2 text-left">سایر مزایا</th>
                  <th className="p-2 text-left text-amber-400">عیدی و پاداش ماهانه</th>
                  <th className="p-2 text-left text-amber-400">سنوات پایان کار ماهانه</th>
                  <th className="p-2 text-center">اضافه‌کار (ساعت / مبلغ)</th>
                  <th className="p-2 text-center">جمعه‌کاری (ساعت / مبلغ)</th>
                  <th className="p-2 text-center">تعطیل‌کاری (ساعت / مبلغ)</th>
                  <th className="p-2 text-left text-amber-400">ناخالص ماه</th>
                  <th className="p-2 text-left text-sky-400">مشمول بیمه</th>
                  <th className="p-2 text-left text-rose-400">بیمه ۷٪</th>
                  <th className="p-2 text-left text-rose-400">مالیات و تکمیلی</th>
                  <th className="p-2 text-left text-emerald-400">خالص ماه</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 bg-slate-900/40">
                {visibleRows.map((row) => (
                  <tr
                    key={row.month}
                    className={
                      row.isLocked
                        ? 'hover:bg-slate-800/40 transition-colors'
                        : 'bg-slate-950/60 opacity-55'
                    }
                  >
                    <td className="p-2.5 font-bold text-slate-100 whitespace-nowrap sticky right-0 bg-slate-900/95 border-l border-slate-800">
                      <div>{row.monthName}</div>
                      <div className="flex items-center gap-1 mt-0.5">
                        <span className="text-[9px] text-slate-400 font-normal">
                          {toPersianDigits(row.totalDaysInMonth)} روز
                        </span>
                        <span
                          className={`px-1.5 py-0.2 rounded text-[8.5px] font-bold border ${
                            row.isLocked
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          {row.isLocked ? 'قفل‌شده' : 'ثبت نشده'}
                        </span>
                      </div>
                    </td>

                    <td className="p-2 text-center font-mono text-sky-300 whitespace-nowrap">
                      {toPersianDigits(row.attendanceCode)}
                    </td>
                    <td className="p-2 text-center font-mono text-slate-200 whitespace-nowrap">
                      {toPersianDigits(row.employeeCode)}
                    </td>
                    <td className="p-2 text-slate-200 whitespace-nowrap font-bold">{row.firstName}</td>
                    <td className="p-2 text-slate-200 whitespace-nowrap font-bold">{row.lastName}</td>

                    <td className="p-2 text-center font-mono font-bold text-sky-300 whitespace-nowrap">
                      {row.isLocked ? formatMinutesHM(row.regularWorkedMinutes) : '—'}
                    </td>
                    <td className="p-2 text-center font-mono font-bold text-white whitespace-nowrap">
                      {row.isLocked ? toPersianDigits(row.workedDays) : '—'}
                    </td>
                    <td className="p-2 text-center font-mono font-bold text-sky-300 whitespace-nowrap">
                      {row.isLocked ? toPersianDigits(row.insuranceDays) : '—'}
                    </td>
                    <td className="p-2 text-center font-mono text-sky-200 whitespace-nowrap">
                      {row.isLocked ? formatMinutesHM(row.usedLeaveMinutes) : '—'}
                    </td>

                    <td className="p-2 text-left font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatWithCommas(row.baseSalary)}
                    </td>
                    <td className="p-2 text-left font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatWithCommas(row.foodAllowance)}
                    </td>
                    <td className="p-2 text-left font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatWithCommas(row.housingAllowance)}
                    </td>
                    <td className="p-2 text-left font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatWithCommas(row.childAllowance)}
                    </td>
                    <td className="p-2 text-left font-mono tabular-nums text-slate-200 whitespace-nowrap">
                      {formatWithCommas(row.marriageAllowance)}
                    </td>
                    <td
                      className="p-2 text-left font-mono tabular-nums text-slate-300 whitespace-nowrap"
                      title={`پایه سنوات: ${formatWithCommas(row.seniorityBase)} | حق شغل: ${formatWithCommas(row.jobAllowance)}`}
                    >
                      {formatWithCommas(row.otherBenefits)}
                    </td>
                    <td className="p-2 text-left font-mono tabular-nums text-amber-200 whitespace-nowrap">
                      {formatWithCommas(row.monthlyEidi)}
                    </td>
                    <td className="p-2 text-left font-mono tabular-nums text-amber-200 whitespace-nowrap">
                      {formatWithCommas(row.monthlyYearsBenefit)}
                    </td>

                    <td className="p-2 text-center font-mono whitespace-nowrap">
                      <div className="flex flex-col items-center">
                        <span className="text-[10px] text-amber-300 font-bold">
                          {row.overtimeHoursDisplay}
                        </span>
                        <span className="text-slate-200 tabular-nums">{formatWithCommas(row.overtimePay)}</span>
                      </div>
                    </td>
                    <td className="p-2 text-center font-mono whitespace-nowrap">
                      <div className="flex flex-col items-center">
                        <span className="text-[10px] text-amber-300 font-bold">
                          {row.fridayHoursDisplay}
                        </span>
                        <span className="text-slate-200 tabular-nums">{formatWithCommas(row.fridayPay)}</span>
                      </div>
                    </td>
                    <td className="p-2 text-center font-mono whitespace-nowrap">
                      <div className="flex flex-col items-center">
                        <span className="text-[10px] text-amber-300 font-bold">
                          {row.holidayHoursDisplay}
                        </span>
                        <span className="text-slate-200 tabular-nums">{formatWithCommas(row.holidayPay)}</span>
                      </div>
                    </td>

                    <td className="p-2 text-left font-mono tabular-nums font-bold text-amber-300 whitespace-nowrap">
                      {formatWithCommas(row.grossSalary)}
                    </td>
                    <td className="p-2 text-left font-mono tabular-nums font-bold text-sky-300 whitespace-nowrap">
                      {formatWithCommas(row.insurableGross)}
                    </td>
                    <td className="p-2 text-left font-mono tabular-nums font-bold text-rose-400 whitespace-nowrap">
                      {formatWithCommas(row.workerInsurance7)}
                    </td>
                    <td
                      className="p-2 text-left font-mono tabular-nums text-rose-300 whitespace-nowrap"
                      title={`مالیات حقوق: ${formatWithCommas(row.payrollTax)} | بیمه تکمیلی: ${formatWithCommas(row.supplementaryInsurance)}`}
                    >
                      {formatWithCommas(row.taxAndSupplementary)}
                    </td>
                    <td className="p-2 text-left font-mono tabular-nums font-black text-emerald-400 whitespace-nowrap">
                      <div>{formatWithCommas(row.netPayable)}</div>
                      {row.isInsuranceOnly && row.insuranceReceivableFromEmployee > 0 && (
                        <div className="text-[9.5px] font-bold text-cyan-300 mt-0.5">
                          صرفاً بیمه | طلب: {formatWithCommas(row.insuranceReceivableFromEmployee)}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>

              {/* Totals Row */}
              <tfoot className="bg-slate-900 font-black border-t-2 border-slate-700 text-slate-200 whitespace-nowrap">
                <tr>
                  <td
                    colSpan={5}
                    className="p-2.5 text-slate-100 sticky right-0 bg-slate-900 z-10 border-l border-slate-800"
                  >
                    سرجمع سالانه ({toPersianDigits(totals.lockedMonthsCount)} ماه قفل‌شده)
                  </td>
                  <td className="p-2 text-center font-mono text-sky-400">
                    {formatMinutesHM(totals.regularWorkedMinutes)}
                  </td>
                  <td className="p-2 text-center font-mono text-slate-100">
                    {toPersianDigits(totals.workedDays)}
                  </td>
                  <td className="p-2 text-center font-mono text-sky-300">
                    {toPersianDigits(totals.insuranceDays)}
                  </td>
                  <td className="p-2 text-center font-mono text-sky-200">
                    {formatMinutesHM(totals.usedLeaveMinutes)}
                  </td>
                  <td className="p-2 text-left font-mono tabular-nums">{formatWithCommas(totals.baseSalary)}</td>
                  <td className="p-2 text-left font-mono tabular-nums">{formatWithCommas(totals.foodAllowance)}</td>
                  <td className="p-2 text-left font-mono tabular-nums">{formatWithCommas(totals.housingAllowance)}</td>
                  <td className="p-2 text-left font-mono tabular-nums">{formatWithCommas(totals.childAllowance)}</td>
                  <td className="p-2 text-left font-mono tabular-nums">{formatWithCommas(totals.marriageAllowance)}</td>
                  <td
                    className="p-2 text-left font-mono tabular-nums"
                    title={`جمع پایه سنوات: ${formatWithCommas(totals.seniorityBase)} | جمع حق شغل: ${formatWithCommas(totals.jobAllowance)}`}
                  >
                    {formatWithCommas(totals.otherBenefits)}
                  </td>
                  <td className="p-2 text-left font-mono tabular-nums text-amber-200">
                    {formatWithCommas(totals.monthlyEidi)}
                  </td>
                  <td className="p-2 text-left font-mono tabular-nums text-amber-200">
                    {formatWithCommas(totals.monthlyYearsBenefit)}
                  </td>
                  <td className="p-2 text-center font-mono">
                    <div className="flex flex-col items-center">
                      <span className="text-[10px] text-amber-300">{formatMinutesHM(totals.overtimeMinutes)}</span>
                      <span className="tabular-nums">{formatWithCommas(totals.overtimePay)}</span>
                    </div>
                  </td>
                  <td className="p-2 text-center font-mono">
                    <div className="flex flex-col items-center">
                      <span className="text-[10px] text-amber-300">{formatMinutesHM(totals.fridayMinutes)}</span>
                      <span className="tabular-nums">{formatWithCommas(totals.fridayPay)}</span>
                    </div>
                  </td>
                  <td className="p-2 text-center font-mono">
                    <div className="flex flex-col items-center">
                      <span className="text-[10px] text-amber-300">{formatMinutesHM(totals.holidayMinutes)}</span>
                      <span className="tabular-nums">{formatWithCommas(totals.holidayPay)}</span>
                    </div>
                  </td>
                  <td className="p-2 text-left font-mono tabular-nums text-amber-300">
                    {formatWithCommas(totals.grossSalary)}
                  </td>
                  <td className="p-2 text-left font-mono tabular-nums text-sky-300">
                    {formatWithCommas(totals.insurableGross)}
                  </td>
                  <td className="p-2 text-left font-mono tabular-nums text-rose-400">
                    {formatWithCommas(totals.workerInsurance7)}
                  </td>
                  <td
                    className="p-2 text-left font-mono tabular-nums text-rose-300"
                    title={`جمع مالیات: ${formatWithCommas(totals.payrollTax)} | جمع تکمیلی: ${formatWithCommas(totals.supplementaryInsurance)}`}
                  >
                    {formatWithCommas(totals.taxAndSupplementary)}
                  </td>
                  <td className="p-2 text-left font-mono tabular-nums text-emerald-400">
                    {formatWithCommas(totals.netPayable)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Annual Analytic Summary Breakdown */}
      {selectedEmployee && lockedRows.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5 text-xs">
          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-2 shadow-sm">
            <div className="font-black text-amber-400 flex items-center gap-1.5 border-b border-slate-800 pb-2">
              <Award className="w-4 h-4" />
              <span>تفکیک حقوق مستمر و مزایای پایان کار ماهانه</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">جمع حقوق پایه:</span>
              <span className="font-mono font-bold text-slate-100">{formatWithCommas(totals.baseSalary)} ریال</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">بن، مسکن، اولاد و تاهل:</span>
              <span className="font-mono font-bold text-slate-100">
                {formatWithCommas(
                  totals.foodAllowance + totals.housingAllowance + totals.childAllowance + totals.marriageAllowance
                )}{' '}
                ریال
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">پایه سنوات و حق شغل:</span>
              <span className="font-mono font-bold text-slate-100">{formatWithCommas(totals.otherBenefits)} ریال</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">عیدی و پاداش ماهانه:</span>
              <span className="font-mono font-bold text-amber-300">{formatWithCommas(totals.monthlyEidi)} ریال</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">سنوات پایان کار ماهانه:</span>
              <span className="font-mono font-bold text-amber-300">
                {formatWithCommas(totals.monthlyYearsBenefit)} ریال
              </span>
            </div>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-2 shadow-sm">
            <div className="font-black text-sky-400 flex items-center gap-1.5 border-b border-slate-800 pb-2">
              <Clock className="w-4 h-4" />
              <span>خلاصه ساعات کارکرد و اضافه‌کاری سالانه</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">ساعت کارکرد عادی:</span>
              <span className="font-mono font-bold text-sky-400">{formatMinutesHM(totals.regularWorkedMinutes)} ساعت</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">اضافه‌کار ({formatMinutesHM(totals.overtimeMinutes)}):</span>
              <span className="font-mono font-bold text-slate-100">{formatWithCommas(totals.overtimePay)} ریال</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">جمعه‌کاری ({formatMinutesHM(totals.fridayMinutes)}):</span>
              <span className="font-mono font-bold text-slate-100">{formatWithCommas(totals.fridayPay)} ریال</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">تعطیل‌کاری ({formatMinutesHM(totals.holidayMinutes)}):</span>
              <span className="font-mono font-bold text-slate-100">{formatWithCommas(totals.holidayPay)} ریال</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">مرخصی استفاده‌شده سالانه:</span>
              <span className="font-mono font-bold text-sky-300">{formatMinutesHM(totals.usedLeaveMinutes)} ساعت</span>
            </div>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-2xl p-4 space-y-2 shadow-sm">
            <div className="font-black text-emerald-400 flex items-center gap-1.5 border-b border-slate-800 pb-2">
              <ShieldCheck className="w-4 h-4" />
              <span>خلاصه بیمه، مالیات و جمع پرداختی</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">جمع ناخالص (با عیدی و سنوات):</span>
              <span className="font-mono font-bold text-amber-400">{formatWithCommas(totals.grossSalary)} ریال</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">جمع بیمه سهم کارگر (۷٪):</span>
              <span className="font-mono font-bold text-rose-400">{formatWithCommas(totals.workerInsurance7)} ریال</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">جمع مالیات حقوق و تکمیلی:</span>
              <span className="font-mono font-bold text-rose-400">
                {formatWithCommas(totals.taxAndSupplementary)} ریال
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">جمع بیمه سهم کارفرما (۲۳٪):</span>
              <span className="font-mono font-bold text-slate-300">
                {formatWithCommas(totals.employerInsurance23)} ریال
              </span>
            </div>
            <div className="flex justify-between border-t border-slate-800 pt-1.5">
              <span className="font-black text-emerald-400">جمع خالص پرداختی سال:</span>
              <span className="font-mono font-black text-emerald-400">
                {formatWithCommas(totals.netPayable)} ریال
              </span>
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Official A4 Landscape Print Preview Portal (Zero window.open; clean isolated print canvas) */}
      {printPreviewOpen &&
        selectedEmployee &&
        empNameParts &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            id="settlement-print-portal"
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex flex-col items-center justify-start p-2 sm:p-4 overflow-y-auto font-sans print:p-0 print:m-0 print:bg-white print:static print:inset-auto print:backdrop-blur-none print:overflow-visible print:block print:w-full"
            dir="rtl"
          >
            <style>{`@media print { @page { size: A4 landscape; margin: 7mm; } }`}</style>

            {/* Floating Action Bar (hidden in print) */}
            <div className="w-full max-w-[297mm] bg-slate-900/95 border border-slate-700 rounded-2xl p-3 mb-3 shadow-2xl print:hidden sticky top-2 z-30 flex flex-wrap items-center justify-between gap-2 max-h-[90vh] overflow-y-auto">
              <div className="text-xs font-black text-white flex items-center gap-2">
                <Printer className="w-4 h-4 text-rose-400" />
                <span>
                  پیش‌نمایش چاپ رسمی گزارش سالانه حقوق و دستمزد — {empNameParts.fullName} (سال{' '}
                  {toPersianDigits(selectedYear)})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-4 py-2 rounded-xl text-xs font-extrabold bg-rose-600 hover:bg-rose-500 text-white cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>چاپ نهایی (A4 افقی)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrintPreviewOpen(false)}
                  className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer inline-flex items-center gap-1"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>بستن</span>
                </button>
              </div>
            </div>

            {/* Official Printable A4 Landscape Sheet */}
            <div className="w-full max-w-[297mm]">
              <div
                id="printable-settlement-form"
                className="official-print-sheet w-full bg-white text-black p-5 border-2 border-black print:border-none print:p-0 mx-auto mb-8 text-right leading-normal"
              >
                {/* Official Header */}
                <div className="border-b-2 border-black pb-2.5 mb-3 flex items-start justify-between gap-4">
                  <div>
                    <h1 className="text-base font-black text-black">
                      گزارش سالانه عملکرد حقوق و دستمزد پرسنل (اسناد قفل‌شده)
                    </h1>
                    <div className="text-[11px] font-bold mt-1">
                      دوره مالی: {activePeriodLabel} | سال مالی: {toPersianDigits(selectedYear)} | تعداد ماه‌های قفل‌شده:{' '}
                      {toPersianDigits(totals.lockedMonthsCount)} ماه
                    </div>
                  </div>
                  <div className="text-left text-[10.5px] space-y-0.5">
                    <div>تاریخ چاپ: {todayJalaliLabel}</div>
                    <div>واحد مبالغ: ریال</div>
                  </div>
                </div>

                {/* Employee Identity Table */}
                <div className="border border-black rounded p-2 mb-3 text-[10.5px] grid grid-cols-2 sm:grid-cols-6 gap-2">
                  <div>
                    <span className="font-bold">نام:</span> {empNameParts.firstName}
                  </div>
                  <div>
                    <span className="font-bold">نام خانوادگی:</span> {empNameParts.lastName}
                  </div>
                  <div>
                    <span className="font-bold">کد پرسنلی:</span>{' '}
                    <span className="font-mono">{toPersianDigits(selectedEmployee.employeeCode)}</span>
                  </div>
                  <div>
                    <span className="font-bold">کد تردد:</span>{' '}
                    <span className="font-mono">{toPersianDigits(selectedEmployee.attendanceCode || '—')}</span>
                  </div>
                  <div>
                    <span className="font-bold">کد ملی:</span>{' '}
                    <span className="font-mono">{toPersianDigits(selectedEmployee.nationalId || '—')}</span>
                  </div>
                  <div>
                    <span className="font-bold">سمت:</span> {selectedEmployee.role || '—'}
                  </div>
                </div>

                {/* Printable Monthly Table */}
                <table className="settlement-monthly-table w-full border-collapse border border-black text-right">
                  <thead>
                    <tr>
                      <th className="border border-black">ماه</th>
                      <th className="border border-black text-center">کد تردد</th>
                      <th className="border border-black text-center">کد پرسنلی</th>
                      <th className="border border-black text-center">ساعت عادی</th>
                      <th className="border border-black text-center">روز کارکرد</th>
                      <th className="border border-black text-center">کارکرد بیمه</th>
                      <th className="border border-black text-center">مرخصی</th>
                      <th className="border border-black text-left">حقوق پایه</th>
                      <th className="border border-black text-left">بن خواربار</th>
                      <th className="border border-black text-left">حق مسکن</th>
                      <th className="border border-black text-left">حق اولاد</th>
                      <th className="border border-black text-left">حق تاهل</th>
                      <th className="border border-black text-left">سایر مزایا</th>
                      <th className="border border-black text-left">عیدی ماهانه</th>
                      <th className="border border-black text-left">سنوات ماهانه</th>
                      <th className="border border-black text-center">اضافه‌کار</th>
                      <th className="border border-black text-center">جمعه‌کاری</th>
                      <th className="border border-black text-center">تعطیل‌کاری</th>
                      <th className="border border-black text-left">ناخالص ماه</th>
                      <th className="border border-black text-left">مشمول بیمه</th>
                      <th className="border border-black text-left">بیمه ۷٪</th>
                      <th className="border border-black text-left">مالیات/تکمیلی</th>
                      <th className="border border-black text-left">خالص ماه</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((row) => (
                      <tr key={row.month}>
                        <td className="border border-black font-bold">{row.monthName}</td>
                        <td className="border border-black text-center font-mono">
                          {toPersianDigits(row.attendanceCode)}
                        </td>
                        <td className="border border-black text-center font-mono">
                          {toPersianDigits(row.employeeCode)}
                        </td>
                        <td className="border border-black text-center font-mono">
                          {row.isLocked ? formatMinutesHM(row.regularWorkedMinutes) : '—'}
                        </td>
                        <td className="border border-black text-center font-mono">
                          {row.isLocked ? toPersianDigits(row.workedDays) : '—'}
                        </td>
                        <td className="border border-black text-center font-mono">
                          {row.isLocked ? toPersianDigits(row.insuranceDays) : '—'}
                        </td>
                        <td className="border border-black text-center font-mono">
                          {row.isLocked ? formatMinutesHM(row.usedLeaveMinutes) : '—'}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.baseSalary)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.foodAllowance)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.housingAllowance)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.childAllowance)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.marriageAllowance)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.otherBenefits)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.monthlyEidi)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.monthlyYearsBenefit)}
                        </td>
                        <td className="border border-black text-center font-mono">
                          <div>{row.overtimeHoursDisplay}</div>
                          <div>{formatWithCommas(row.overtimePay)}</div>
                        </td>
                        <td className="border border-black text-center font-mono">
                          <div>{row.fridayHoursDisplay}</div>
                          <div>{formatWithCommas(row.fridayPay)}</div>
                        </td>
                        <td className="border border-black text-center font-mono">
                          <div>{row.holidayHoursDisplay}</div>
                          <div>{formatWithCommas(row.holidayPay)}</div>
                        </td>
                        <td className="border border-black text-left font-mono font-bold tabular-nums">
                          {formatWithCommas(row.grossSalary)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.insurableGross)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.workerInsurance7)}
                        </td>
                        <td className="border border-black text-left font-mono tabular-nums">
                          {formatWithCommas(row.taxAndSupplementary)}
                        </td>
                        <td className="border border-black text-left font-mono font-black tabular-nums">
                          {formatWithCommas(row.netPayable)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="total-row">
                    <tr>
                      <td colSpan={3} className="border border-black font-black">
                        سرجمع ({toPersianDigits(totals.lockedMonthsCount)} ماه)
                      </td>
                      <td className="border border-black text-center font-mono font-bold">
                        {formatMinutesHM(totals.regularWorkedMinutes)}
                      </td>
                      <td className="border border-black text-center font-mono font-bold">
                        {toPersianDigits(totals.workedDays)}
                      </td>
                      <td className="border border-black text-center font-mono font-bold">
                        {toPersianDigits(totals.insuranceDays)}
                      </td>
                      <td className="border border-black text-center font-mono font-bold">
                        {formatMinutesHM(totals.usedLeaveMinutes)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.baseSalary)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.foodAllowance)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.housingAllowance)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.childAllowance)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.marriageAllowance)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.otherBenefits)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.monthlyEidi)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.monthlyYearsBenefit)}
                      </td>
                      <td className="border border-black text-center font-mono font-bold">
                        <div>{formatMinutesHM(totals.overtimeMinutes)}</div>
                        <div>{formatWithCommas(totals.overtimePay)}</div>
                      </td>
                      <td className="border border-black text-center font-mono font-bold">
                        <div>{formatMinutesHM(totals.fridayMinutes)}</div>
                        <div>{formatWithCommas(totals.fridayPay)}</div>
                      </td>
                      <td className="border border-black text-center font-mono font-bold">
                        <div>{formatMinutesHM(totals.holidayMinutes)}</div>
                        <div>{formatWithCommas(totals.holidayPay)}</div>
                      </td>
                      <td className="border border-black text-left font-mono font-black tabular-nums">
                        {formatWithCommas(totals.grossSalary)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.insurableGross)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.workerInsurance7)}
                      </td>
                      <td className="border border-black text-left font-mono font-bold tabular-nums">
                        {formatWithCommas(totals.taxAndSupplementary)}
                      </td>
                      <td className="border border-black text-left font-mono font-black tabular-nums">
                        {formatWithCommas(totals.netPayable)}
                      </td>
                    </tr>
                  </tfoot>
                </table>

                {/* Print Summary & Signature Block */}
                <div className="print-avoid-break mt-4 pt-3 border-t border-black grid grid-cols-3 gap-6 text-center text-[10.5px]">
                  <div className="space-y-8">
                    <div className="font-bold">تنظیم‌کننده / واحد حسابداری حقوق</div>
                    <div className="border-t border-dashed border-black pt-1">نام و امضاء</div>
                  </div>
                  <div className="space-y-8">
                    <div className="font-bold">تأیید مدیریت منابع انسانی / مالی</div>
                    <div className="border-t border-dashed border-black pt-1">نام و امضاء</div>
                  </div>
                  <div className="space-y-8">
                    <div className="font-bold">تأیید نهایی مدیریت / پرسنل</div>
                    <div className="border-t border-dashed border-black pt-1">نام و امضاء</div>
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
