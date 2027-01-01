/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * پنل مقایسه حقوق و دستمزد ERP با اسناد حقوق و دستمزد سامان
 * شامل:
 *  - مقایسه تجمیعی ماهانه (هزینه کل، ناخالص، بیمه، مالیات، خالص پرداختنی در برابر اسناد حقوق سامان)
 *  - مقایسه نفر‌به‌نفر (تطبیق با اولویت کد ملی ← کد پرسنلی ← نام کامل نرمال‌شده)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  SlidersHorizontal,
  Users,
} from 'lucide-react';
import type { AppDatabase, PayrollItem, Personnel } from '../../types';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { toPersianDigits } from '../../utils/persianUtils';
import {
  fetchSamanLedgerDocumentDetail,
  fetchSamanPayrollLedgerSummary,
  resyncSamanCategoryApi,
} from '../../services/samanService';
import type { SamanLedgerDocumentDetail } from '../../shared/samanAccounting';
import {
  compareErpAndSamanPayroll,
  normalizeCompareCode,
  type ErpPayrollPersonSnapshot,
  type PayrollCompareMatchMethod,
  type PayrollComparePersonRow,
  type SamanPayrollLedgerSummaryResponse,
} from '../../shared/samanPayrollCompare';

interface SamanPayrollComparePanelProps {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
  onOpenMappingSettings?: () => void;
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

const MATCH_METHOD_LABEL: Record<PayrollCompareMatchMethod, string> = {
  national_code: 'کد ملی',
  employee_code: 'کد پرسنلی',
  name: 'نام کامل',
  none: '—',
};

function fmtRial(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '۰';
  const rounded = Math.round(v);
  const abs = Math.abs(rounded).toLocaleString('en-US');
  return toPersianDigits(rounded < 0 ? `-${abs}` : abs);
}

function downloadCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>
) {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
}

export const SamanPayrollComparePanel: React.FC<SamanPayrollComparePanelProps> = ({
  db,
  activeBranchId,
  activePeriodId,
  onOpenMappingSettings,
}) => {
  const feedback = useErpFeedback();

  // Detect available ERP payroll months inside activePeriodId (sorted newest first)
  const availableErpMonths = useMemo(() => {
    const seen = new Map<string, { year: number; month: number; count: number; locked: boolean }>();
    for (const pp of db.payrollPeriods || []) {
      if (activePeriodId && pp.periodId && pp.periodId !== activePeriodId) continue;
      if (!pp.year || !pp.month) continue;
      const key = `${pp.year}-${pp.month}`;
      const existing = seen.get(key);
      if (!existing) {
        seen.set(key, {
          year: pp.year,
          month: pp.month,
          count: pp.totalEmployees || 0,
          locked: pp.status === 'ثبت شده' || pp.status === 'بسته شده',
        });
      }
    }
    for (const item of db.payrollItems || []) {
      if (activePeriodId && item.periodId && item.periodId !== activePeriodId) continue;
      if (!item.year || !item.month) continue;
      const key = `${item.year}-${item.month}`;
      const existing = seen.get(key);
      if (existing) {
        existing.count = Math.max(existing.count, 1);
      } else {
        seen.set(key, { year: item.year, month: item.month, count: 1, locked: true });
      }
    }
    return Array.from(seen.values()).sort((a, b) => b.year - a.year || b.month - a.month);
  }, [db.payrollPeriods, db.payrollItems, activePeriodId]);

  const defaultYearMonth = useMemo(() => {
    if (availableErpMonths.length > 0) {
      return { year: availableErpMonths[0].year, month: availableErpMonths[0].month };
    }
    const activePeriod = (db.periods || []).find((p) => p.id === activePeriodId);
    const startYearMatch = String(activePeriod?.startDate || '').match(/^(1[34]\d{2})/);
    return { year: startYearMatch ? Number(startYearMatch[1]) : 1405, month: 1 };
  }, [availableErpMonths, db.periods, activePeriodId]);

  const [selectedYear, setSelectedYear] = useState<number>(defaultYearMonth.year);
  const [selectedMonth, setSelectedMonth] = useState<number>(defaultYearMonth.month);
  const [includeAllPeriods, setIncludeAllPeriods] = useState(false);
  const [viewMode, setViewMode] = useState<'both' | 'aggregate' | 'per_person'>('both');
  const [personFilter, setPersonFilter] = useState<'all' | 'variance' | 'insurance_variance' | 'matched' | 'erp_only' | 'saman_only'>('all');
  const [toleranceRial, setToleranceRial] = useState<number>(1000);
  const [showExpenseBreakdown, setShowExpenseBreakdown] = useState(false);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [samanData, setSamanData] = useState<SamanPayrollLedgerSummaryResponse | null>(null);
  const [confirmResyncOpen, setConfirmResyncOpen] = useState(false);
  const [resyncBusy, setResyncBusy] = useState(false);
  const [selectedDocDetail, setSelectedDocDetail] = useState<SamanLedgerDocumentDetail | null>(null);
  const [docLoading, setDocLoading] = useState(false);

  useEffect(() => {
    if (availableErpMonths.length > 0) {
      const stillExists = availableErpMonths.some(
        (m) => m.year === selectedYear && m.month === selectedMonth
      );
      if (!stillExists) {
        setSelectedYear(availableErpMonths[0].year);
        setSelectedMonth(availableErpMonths[0].month);
      }
    }
  }, [availableErpMonths, selectedYear, selectedMonth]);

  const loadComparison = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSamanPayrollLedgerSummary(
        {
          periodId: activePeriodId,
          includeAllPeriods,
          year: selectedYear,
          month: selectedMonth,
        },
        activeBranchId
      );
      setSamanData(res);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت اطلاعات اسناد حقوق سامان.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, includeAllPeriods, selectedYear, selectedMonth, feedback]);

  useEffect(() => {
    void loadComparison();
  }, [loadComparison]);

  const erpRows = useMemo<ErpPayrollPersonSnapshot[]>(() => {
    const persByCode = new Map<string, Personnel>();
    for (const p of db.personnel || []) {
      if (activePeriodId && p.periodId && p.periodId !== activePeriodId && persByCode.has(normalizeCompareCode(p.employeeCode))) {
        continue;
      }
      const key = normalizeCompareCode(p.employeeCode);
      if (key) persByCode.set(key, p);
    }

    const items: PayrollItem[] = (db.payrollItems || []).filter((item) => {
      if (activePeriodId && item.periodId && item.periodId !== activePeriodId) return false;
      return Number(item.year) === selectedYear && Number(item.month) === selectedMonth;
    });

    return items.map((item) => {
      const emp = persByCode.get(normalizeCompareCode(item.employeeCode));
      const fullName =
        emp?.fullName ||
        `${emp?.firstName || ''} ${emp?.lastName || ''}`.trim() ||
        `پرسنل ${item.employeeCode}`;
      const employer20 = Number(item.employerPensionShare ?? 0);
      const unemp3 = Number(item.employerUnemploymentShare ?? 0);
      const emp23 = Number(item.employerInsurance23 ?? employer20 + unemp3);
      const worker7 = Number(item.workerInsurance7 ?? 0);
      const totalIns30 = Number(item.totalInsurance30 ?? worker7 + emp23);
      const tax = Number(item.payrollTax ?? 0);
      const payable = Number(item.payableAmount ?? 0);
      const gross = Number(item.grossSalary ?? item.baseSalary ?? 0);
      const deductions = Number(item.deductionsAmount ?? worker7 + tax);
      const totalCost =
        item.totalPayrollCost !== undefined && item.totalPayrollCost !== null
          ? Number(item.totalPayrollCost)
          : item.isInsuranceOnly
          ? 0
          : payable + totalIns30 + tax;

      const baseSalary = Number(item.baseSalary ?? 0);
      const housingAllowance = Number(item.housingAllowance ?? 0);
      const foodAllowance = Number(item.foodAllowance ?? 0);
      const childAllowance = Number(item.childAllowance ?? 0);
      const marriageAllowance = Number(item.marriageAllowance ?? 0);
      const seniorityBase = Number(item.seniorityBase ?? 0);
      const overtimePay = Number(item.overtimePay ?? item.overtimeHoursAmount ?? 0);
      const holidayWorkPay = Number(item.holidayWorkPay ?? 0);
      const fridayWorkPay = Number(item.fridayWorkPay ?? 0);
      const jobAllowance = Number(item.jobAllowance ?? 0);
      const monthlyEidi = Number(item.monthlyEidi ?? 0);
      const monthlyYearsBenefit = Number(item.monthlyYearsBenefit ?? 0);
      const knownGrossSum =
        baseSalary +
        housingAllowance +
        foodAllowance +
        childAllowance +
        marriageAllowance +
        seniorityBase +
        overtimePay +
        holidayWorkPay +
        fridayWorkPay +
        jobAllowance;
      const otherBenefits = Math.max(0, jobAllowance + Math.max(0, gross - knownGrossSum));

      return {
        employeeCode: String(item.employeeCode || ''),
        nationalCode: emp?.nationalId || null,
        fullName,
        grossSalary: gross,
        workerInsurance7: worker7,
        employerInsurance20: employer20 || Math.max(0, emp23 - unemp3),
        unemploymentInsurance3: unemp3,
        totalInsurance30: totalIns30,
        payrollTax: tax,
        deductionsAmount: deductions,
        payableAmount: payable,
        totalPayrollCost: totalCost,
        isInsuranceOnly: Boolean(item.isInsuranceOnly),
        isDailyWage: Boolean(emp?.isDailyWage),
        baseSalary,
        overtimePay,
        holidayWorkPay,
        fridayWorkPay,
        housingAllowance,
        foodAllowance,
        childAllowance,
        marriageAllowance,
        seniorityBase,
        monthlyEidi,
        monthlyYearsBenefit,
        otherBenefits,
        extraInsuranceDeduction: Number(item.extraInsuranceDeduction ?? 0),
        insuranceReceivableFromEmployee: Number(item.insuranceReceivableFromEmployee ?? 0),
      };
    });
  }, [db.payrollItems, db.personnel, activePeriodId, selectedYear, selectedMonth]);

  const comparison = useMemo(
    () => compareErpAndSamanPayroll(erpRows, samanData, toleranceRial),
    [erpRows, samanData, toleranceRial]
  );

  const filteredPersonRows = useMemo<PayrollComparePersonRow[]>(() => {
    const q = search.trim().toLowerCase();
    return comparison.perPersonRows.filter((row) => {
      if (personFilter === 'variance' && !row.hasVariance) return false;
      if (personFilter === 'insurance_variance' && !row.insuranceHasVariance) return false;
      if (personFilter === 'matched' && row.matchStatus !== 'matched') return false;
      if (personFilter === 'erp_only' && row.matchStatus !== 'erp_only') return false;
      if (personFilter === 'saman_only' && row.matchStatus !== 'saman_only') return false;
      if (q) {
        const hay = [
          row.fullName,
          row.employeeCode || '',
          row.nationalCode || '',
          row.saman?.tafsiliCode || '',
          row.saman?.accountTitle || '',
          ...(row.saman?.sampleSanadCodes || []),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [comparison.perPersonRows, personFilter, search]);

  const handleOpenDocDetail = async (sanadCode: string) => {
    setDocLoading(true);
    try {
      const detail = await fetchSamanLedgerDocumentDetail(
        sanadCode,
        includeAllPeriods ? undefined : activePeriodId,
        activeBranchId,
        includeAllPeriods
      );
      setSelectedDocDetail(detail);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت جزئیات سند سامان.');
    } finally {
      setDocLoading(false);
    }
  };

  const handleConfirmResyncPayrollDocs = async () => {
    setResyncBusy(true);
    try {
      const res = await resyncSamanCategoryApi(
        {
          category: 'payroll',
          periodId: activePeriodId,
          includeAllPeriods,
        },
        activeBranchId
      );
      setConfirmResyncOpen(false);
      if (res.queuedAgentsCount > 0) {
        feedback.success(
          `تعداد ${toPersianDigits(String(res.deletedSanadCount))} سند حقوق قبلی پاکسازی و فرمان دریافت مجدد اسناد حقوق روی ${toPersianDigits(String(res.queuedAgentsCount))} سرویس ویندوزی ثبت شد.`
        );
      } else {
        feedback.warning(
          `تعداد ${toPersianDigits(String(res.deletedSanadCount))} سند حقوق قبلی پاکسازی شد، اما عامل ویندوزی فعال و تأییدشده‌ای برای این دوره یافت نشد.`
        );
      }
      await loadComparison();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت فرمان دریافت مجدد اسناد حقوق.');
    } finally {
      setResyncBusy(false);
    }
  };

  const handleExportCsv = () => {
    if (comparison.perPersonRows.length === 0) {
      feedback.warning('ردیفی برای خروجی وجود ندارد.');
      return;
    }
    const monthLabel = PERSIAN_MONTHS[selectedMonth - 1] || String(selectedMonth);
    downloadCsv(
      `erp-vs-saman-payroll-${selectedYear}-${selectedMonth}.csv`,
      [
        'وضعیت تطبیق',
        'روش تطبیق',
        'کد پرسنلی ERP',
        'کد ملی',
        'نام و نام خانوادگی',
        'خالص پرداختی ERP',
        'خالص پرداختی سامان (123/101)',
        'اصلی سامان',
        'اضافات/متفرقه سامان',
        'بدهکار پرسنل سامان',
        'اختلاف خالص پرداختی',
        'بیمه کارگر ۷٪ ERP',
        'بیمه کارگر ۷٪ سامان',
        'اختلاف بیمه ۷٪',
        'بیمه کارفرما ۲۰٪ ERP',
        'بیمه کارفرما ۲۰٪ سامان',
        'اختلاف بیمه ۲۰٪',
        'بیمه بیکاری ۳٪ ERP',
        'بیمه بیکاری ۳٪ سامان',
        'اختلاف بیمه ۳٪',
        'جمع کل بیمه ۳۰٪ ERP',
        'جمع کل بیمه ۳۰٪ سامان',
        'اختلاف کل بیمه ۳۰٪',
        'مابه‌تفاوت بیمه سامان (173/100)',
        'نام حساب در سامان',
        'شماره اسناد سامان',
      ],
      filteredPersonRows.map((r) => [
        r.matchStatus === 'matched'
          ? r.hasVariance
            ? 'دارای اختلاف'
            : 'تطبیق کامل'
          : r.matchStatus === 'erp_only'
          ? 'فقط در ERP'
          : 'فقط در سامان',
        MATCH_METHOD_LABEL[r.matchMethod],
        r.employeeCode || '',
        r.nationalCode || '',
        r.fullName,
        r.erp?.payableAmount ?? 0,
        r.saman?.netPayable ?? 0,
        r.saman?.basePayableCredit ?? 0,
        r.saman?.extraPayableCredit ?? 0,
        r.saman?.personnelDebit ?? 0,
        r.diffNetPayable,
        r.erp?.workerInsurance7 ?? 0,
        r.saman?.workerInsurance7 ?? 0,
        r.diffWorkerInsurance7,
        r.erp?.employerInsurance20 ?? 0,
        r.saman?.employerInsurance20 ?? 0,
        r.diffEmployerInsurance20,
        r.erp?.unemploymentInsurance3 ?? 0,
        r.saman?.unemploymentInsurance3 ?? 0,
        r.diffUnemploymentInsurance3,
        r.erp?.totalInsurance30 ?? 0,
        r.saman?.totalInsurance30 ?? 0,
        r.diffTotalInsurance30,
        r.saman?.insuranceDiffReversal ?? 0,
        r.saman?.accountTitle ?? '',
        (r.saman?.sampleSanadCodes || []).join(' | '),
      ])
    );
    feedback.success(`فایل مقایسه کامل حقوق ${monthLabel} ${toPersianDigits(String(selectedYear))} دانلود شد.`);
  };

  const yearOptions = useMemo(() => {
    const s = new Set<number>([selectedYear, 1403, 1404, 1405, 1406]);
    for (const m of availableErpMonths) s.add(m.year);
    return Array.from(s).sort((a, b) => b - a);
  }, [availableErpMonths, selectedYear]);

  const monthName = PERSIAN_MONTHS[selectedMonth - 1] || String(selectedMonth);
  const diff = comparison.differences;
  const eb = comparison.erpBreakdown;
  const sb = comparison.samanBreakdown;
  const isOk = (v: number) => Math.abs(v) <= toleranceRial;

  const voucherSummaryRows: Array<{
    key: string;
    label: string;
    hint?: string;
    erpVal: number;
    samanVal: number;
    diffVal: number;
    emphasis?: boolean;
    tone?: 'indigo' | 'violet' | 'default';
  }> = [
    {
      key: 'w7',
      label: 'بیمه سهم کارگر (۷٪)',
      hint: 'تفکیک از حساب پرداختنی بیمه تامین اجتماعی (۱۲۹/۱۰۲)',
      erpVal: eb.workerInsurance7,
      samanVal: sb.workerInsurance7,
      diffVal: diff.workerInsurance7Diff,
    },
    {
      key: 'e20',
      label: 'بیمه سهم کارفرما (۲۰٪)',
      hint: 'تفکیک از ۱۲۹/۱۰۲ (تأییدشده با هزینه بیمه ۱۵۲/۱۰۹)',
      erpVal: eb.employerInsurance20,
      samanVal: sb.employerInsurance20,
      diffVal: diff.employerInsurance20Diff,
    },
    {
      key: 'u3',
      label: 'بیمه بیکاری (۳٪)',
      hint: 'تفکیک از ۱۲۹/۱۰۲ (تأییدشده با هزینه بیمه ۱۵۲/۱۰۹)',
      erpVal: eb.unemploymentInsurance3,
      samanVal: sb.unemploymentInsurance3,
      diffVal: diff.unemploymentInsurance3Diff,
    },
    {
      key: 'ins30',
      label: 'جمع کل بیمه (۳۰٪)',
      hint: 'جمع بستانکار حساب بیمه تامین اجتماعی سامان',
      erpVal: eb.totalInsurance30,
      samanVal: sb.totalInsurance30,
      diffVal: diff.totalInsurance30Diff,
      emphasis: true,
      tone: 'indigo',
    },
    {
      key: 'insDiff',
      label: 'برگشت از هزینه / مابه‌تفاوت بیمه',
      hint: 'سامان: ۱۷۳/۱۰۰ · ERP: کسر مازاد بیمه + ۲۳٪ پرسنل صرفاً بیمه',
      erpVal: eb.insuranceDiffReversal,
      samanVal: sb.insuranceDiffReversal,
      diffVal: diff.insuranceDiffReversalDiff,
    },
    {
      key: 'tax',
      label: 'مالیات حقوق',
      hint: 'کسورات مالیات حقوق در ERP و سامان',
      erpVal: eb.payrollTax,
      samanVal: sb.payrollTax,
      diffVal: diff.payrollTaxDiff,
    },
    {
      key: 'netPayable',
      label: 'جمع خالص پرداختی پرسنل',
      hint: `سامان ۱۲۳/۱۰۱: اصلی (${fmtRial(sb.basePayableCreditTotal)}) + اضافات/متفرقه (${fmtRial(sb.extraPayableCreditTotal)}) − بدهکار بیمه (${fmtRial(sb.personnelDebitTotal)})`,
      erpVal: eb.netPayableTotal,
      samanVal: sb.netPayableTotal,
      diffVal: diff.netPayableDiff,
      emphasis: true,
      tone: 'violet',
    },
    {
      key: 'totalCost',
      label: 'جمع کل هزینه حقوق و بیمه (خالص)',
      hint: 'سامان: جمع هزینه‌های کل ۱۵۲ منهای برگشت هزینه مابه‌تفاوت بیمه (۱۷۳/۱۰۰)',
      erpVal: eb.totalPayrollCost,
      samanVal: sb.netExpenseTotal,
      diffVal: eb.totalPayrollCost - sb.netExpenseTotal,
    },
    {
      key: 'voucherTotal',
      label: 'جمع کل سند حقوق',
      hint: sb.isAllVouchersBalanced
        ? `وضعیت سند سامان: تراز (بدهکار = بستانکار = ${fmtRial(sb.voucherCreditTotal)})`
        : `هشدار: سند سامان نامتراز است (بستانکار: ${fmtRial(sb.voucherCreditTotal)})`,
      erpVal: eb.voucherDebitEquivalent,
      samanVal: sb.voucherDebitTotal,
      diffVal: diff.voucherTotalDiff,
      emphasis: true,
      tone: 'violet',
    },
  ];

  const expenseBreakdownRows: Array<{ label: string; samanCode: string; erpVal: number; samanVal: number }> = [
    { label: 'حقوق پایه', samanCode: '152/100', erpVal: eb.expenseItems.baseSalary, samanVal: sb.expenseItems.baseSalary },
    { label: 'اضافه‌کاری', samanCode: '152/101', erpVal: eb.expenseItems.overtime, samanVal: sb.expenseItems.overtime },
    { label: 'تعطیل‌کاری', samanCode: '152/120', erpVal: eb.expenseItems.holidayWork, samanVal: sb.expenseItems.holidayWork },
    { label: 'جمعه‌کاری', samanCode: '152/119', erpVal: eb.expenseItems.fridayWork, samanVal: sb.expenseItems.fridayWork },
    { label: 'حق مسکن و خواربار', samanCode: '152/105', erpVal: eb.expenseItems.housingGrocery, samanVal: sb.expenseItems.housingGrocery },
    { label: 'حق بن', samanCode: '152/116', erpVal: eb.expenseItems.bon, samanVal: sb.expenseItems.bon },
    { label: 'حق اولاد', samanCode: '152/106', erpVal: eb.expenseItems.childAllowance, samanVal: sb.expenseItems.childAllowance },
    { label: 'حق تاهل', samanCode: '152/118', erpVal: eb.expenseItems.maritalAllowance, samanVal: sb.expenseItems.maritalAllowance },
    { label: 'پایه سنوات', samanCode: '152/117', erpVal: eb.expenseItems.baseYears, samanVal: sb.expenseItems.baseYears },
    { label: 'سنوات پرسنل (ماهانه)', samanCode: '152/110', erpVal: eb.expenseItems.yearsBenefit, samanVal: sb.expenseItems.yearsBenefit },
    { label: 'عیدی و پاداش (ماهانه)', samanCode: '152/107', erpVal: eb.expenseItems.eidi, samanVal: sb.expenseItems.eidi },
    { label: 'حقوق و مزایای متفرقه', samanCode: '152/115', erpVal: eb.expenseItems.otherBenefits, samanVal: sb.expenseItems.otherBenefits },
    { label: 'حق بیمه سهم کارفرما + بیکاری (۲۳٪)', samanCode: '152/109', erpVal: eb.expenseItems.employerInsurance23, samanVal: sb.expenseItems.employerInsurance23 },
    { label: 'سایر سرفصل‌های هزینه حقوق', samanCode: '152/*', erpVal: eb.expenseItems.otherExpense, samanVal: sb.expenseItems.otherExpense },
  ].filter((row) => row.erpVal !== 0 || row.samanVal !== 0);

  return (
    <div className="space-y-4">
      {/* Top KPI Strip */}
      <KpiStrip
        items={[
          {
            label: 'جمع کل سند حقوق (سامان / معادل ERP)',
            value: `${fmtRial(sb.voucherDebitTotal)} ریال`,
            sublabel: `معادل ERP: ${fmtRial(eb.voucherDebitEquivalent)} · اختلاف: ${fmtRial(diff.voucherTotalDiff)}`,
            tone: isOk(diff.voucherTotalDiff) ? 'success' : 'danger',
          },
          {
            label: 'جمع کل بیمه ۳۰٪ (سامان ۱۲۹/۱۰۲)',
            value: `${fmtRial(sb.totalInsurance30)} ریال`,
            sublabel: `ERP: ${fmtRial(eb.totalInsurance30)} · اختلاف: ${fmtRial(diff.totalInsurance30Diff)}`,
            tone: isOk(diff.totalInsurance30Diff) ? 'success' : 'danger',
          },
          {
            label: 'جمع خالص پرداختی پرسنل (۱۲۳/۱۰۱)',
            value: `${fmtRial(sb.netPayableTotal)} ریال`,
            sublabel: `ERP: ${fmtRial(eb.netPayableTotal)} · اختلاف: ${fmtRial(diff.netPayableDiff)}`,
            tone: isOk(diff.netPayableDiff) ? 'success' : 'danger',
          },
          {
            label: 'تطبیق نفر‌به‌نفر (خالص و بیمه)',
            value: `${toPersianDigits(String(comparison.summary.matchedExactCount))} مطابق از ${toPersianDigits(String(comparison.summary.totalRows))}`,
            sublabel: `${toPersianDigits(String(comparison.summary.matchedWithVarianceCount))} اختلاف (${toPersianDigits(String(comparison.summary.insuranceVarianceCount))} بیمه) · ${toPersianDigits(String(comparison.summary.erpOnlyCount))} فقط ERP · ${toPersianDigits(String(comparison.summary.samanOnlyCount))} فقط سامان`,
            tone:
              comparison.summary.matchedWithVarianceCount === 0 &&
              comparison.summary.erpOnlyCount === 0 &&
              comparison.summary.samanOnlyCount === 0 &&
              comparison.summary.matchedCount > 0
                ? 'success'
                : 'warning',
          },
        ]}
      />

      {/* Controls Card */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Scale className="w-5 h-5 text-violet-600 dark:text-violet-400" />
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                مقایسه حقوق و دستمزد ERP با حسابداری سامان — {monthName} {toPersianDigits(String(selectedYear))}
              </h3>
              <p className="text-[11px] text-slate-500">
                ترکیب مقایسه تجمیعی ماهانه (اسناد حقوق دائم + سرفصل‌های کل هزینه حقوق) و تطبیق نفر‌به‌نفر
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="px-2.5 py-1.5 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  سال {toPersianDigits(String(y))}
                </option>
              ))}
            </select>
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(Number(e.target.value))}
              className="px-2.5 py-1.5 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
            >
              {PERSIAN_MONTHS.map((label, idx) => (
                <option key={label} value={idx + 1}>
                  {label}
                </option>
              ))}
            </select>
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px] font-bold">
              <button
                type="button"
                onClick={() => setIncludeAllPeriods(false)}
                className={`px-2.5 py-1.5 cursor-pointer ${
                  !includeAllPeriods
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                دوره فعال
              </button>
              <button
                type="button"
                onClick={() => setIncludeAllPeriods(true)}
                className={`px-2.5 py-1.5 cursor-pointer ${
                  includeAllPeriods
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                همه دوره‌های شعبه
              </button>
            </div>
            <select
              value={toleranceRial}
              onChange={(e) => setToleranceRial(Number(e.target.value))}
              className="px-2.5 py-1.5 text-xs font-bold rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              title="حداکثر اختلاف قابل چشم‌پوشی (تلرانس گردکردن)"
            >
              <option value={0}>تلرانس: ۰ ریال</option>
              <option value={1000}>تلرانس: ۱٬۰۰۰ ریال</option>
              <option value={10000}>تلرانس: ۱۰٬۰۰۰ ریال</option>
              <option value={100000}>تلرانس: ۱۰۰٬۰۰۰ ریال</option>
            </select>
            <ErpButton variant="secondary" size="sm" onClick={() => setConfirmResyncOpen(true)}>
              <RotateCcw className="w-3.5 h-3.5" />
              دریافت مجدد اسناد حقوق
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={handleExportCsv}>
              <Download className="w-3.5 h-3.5" />
              خروجی CSV
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={() => void loadComparison()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        {/* View switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden text-xs font-bold">
            {(
              [
                { id: 'both', label: 'نمایش هر دو (تجمیعی + نفر‌به‌نفر)' },
                { id: 'aggregate', label: 'فقط مقایسه تجمیعی' },
                { id: 'per_person', label: 'فقط مقایسه نفر‌به‌نفر' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setViewMode(opt.id)}
                className={`px-3 py-1.5 cursor-pointer transition-colors ${
                  viewMode === opt.id
                    ? 'bg-violet-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {availableErpMonths.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-slate-500">ماه‌های ثبت‌شده ERP:</span>
              {availableErpMonths.slice(0, 6).map((m) => {
                const active = m.year === selectedYear && m.month === selectedMonth;
                return (
                  <button
                    key={`${m.year}-${m.month}`}
                    type="button"
                    onClick={() => {
                      setSelectedYear(m.year);
                      setSelectedMonth(m.month);
                    }}
                    className={`px-2 py-0.5 rounded-lg border font-bold cursor-pointer ${
                      active
                        ? 'bg-violet-600 text-white border-violet-600'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {PERSIAN_MONTHS[m.month - 1]} {toPersianDigits(String(m.year))}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Helpful Diagnostics */}
        {samanData && !samanData.diagnostics.hasExpensePayrollKolMapping && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-amber-300 dark:border-amber-700/60 bg-amber-50/80 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
              <span>
                سرفصل‌های کل مربوط به «هزینه حقوق و دستمزد» هنوز در تنظیمات نگاشت تعریف نشده‌اند؛ برای مقایسه دقیق هزینه کل حقوق با سامان، آن‌ها را مشخص کنید.
              </span>
            </div>
            {onOpenMappingSettings && (
              <ErpButton variant="secondary" size="sm" onClick={onOpenMappingSettings}>
                <SlidersHorizontal className="w-3.5 h-3.5" />
                رفتن به تنظیمات نگاشت
              </ErpButton>
            )}
          </div>
        )}

        {samanData && samanData.totals.vouchersCount === 0 && samanData.diagnostics.payrollDocsOtherMonthsCount > 0 && (
          <div className="flex items-center gap-2 p-3 rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50/80 dark:bg-sky-950/30 text-sky-900 dark:text-sky-200 text-xs">
            <AlertTriangle className="w-4 h-4 shrink-0 text-sky-600" />
            <span>
              در {monthName} {toPersianDigits(String(selectedYear))} سند حقوقی در سامان یافت نشد، اما{' '}
              <strong>{toPersianDigits(String(samanData.diagnostics.payrollDocsOtherMonthsCount))}</strong> سند حقوق در سایر ماه‌ها وجود دارد.
            </span>
          </div>
        )}

        {comparison.samanTotals.unassignedAggregateLinesCount > 0 && (
          <div className="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-slate-600 dark:text-slate-300 text-[11px]">
            <Users className="w-4 h-4 shrink-0 text-slate-500" />
            <span>
              از {toPersianDigits(String(comparison.samanTotals.payrollLinesCount))} ردیف اسناد حقوق سامان،{' '}
              <strong>{toPersianDigits(String(comparison.samanTotals.personAssignedLinesCount))}</strong> ردیف به پرسنل/تفصیلی اختصاص دارند و{' '}
              <strong>{toPersianDigits(String(comparison.samanTotals.unassignedAggregateLinesCount))}</strong> ردیف به‌صورت سرجمع/حساب کل (بدون تفصیلی پرسنل) ثبت شده‌اند و فقط در مقایسه تجمیعی لحاظ می‌شوند.
            </span>
          </div>
        )}
      </div>

      {/* SECTION 1: VOUCHER ITEMS & AGGREGATE COMPARISON */}
      {(viewMode === 'both' || viewMode === 'aggregate') && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <span className="font-black text-xs text-slate-800 dark:text-slate-100">
                  مقایسه آیتم‌های سند حقوق سامان با محاسبات حقوق ERP (مبالغ به ریال)
                </span>
                {sb.estimatedInsuranceSplitCount > 0 && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                    {toPersianDigits(String(sb.estimatedInsuranceSplitCount))} مورد تفکیک نسبتی بیمه
                  </span>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2 px-3 text-right font-bold">آیتم سند / محاسبه</th>
                      <th className="py-2 px-3 text-left font-bold">محاسبات ERP</th>
                      <th className="py-2 px-3 text-left font-bold">سند سامان</th>
                      <th className="py-2 px-3 text-left font-bold">اختلاف (ERP − سامان)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {voucherSummaryRows.map((row) => {
                      const ok = isOk(row.diffVal);
                      const rowBg =
                        row.tone === 'indigo'
                          ? 'bg-indigo-50/50 dark:bg-indigo-950/25'
                          : row.tone === 'violet'
                          ? 'bg-violet-50/50 dark:bg-violet-950/25'
                          : '';
                      return (
                        <tr key={row.key} className={rowBg}>
                          <td className="py-2.5 px-3">
                            <div className={`${row.emphasis ? 'font-black' : 'font-bold'} text-slate-900 dark:text-slate-100`}>
                              {row.label}
                            </div>
                            {row.hint && (
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                                {row.hint}
                              </div>
                            )}
                          </td>
                          <td className={`py-2.5 px-3 text-left font-mono ${row.emphasis ? 'font-black' : 'font-semibold'}`}>
                            {fmtRial(row.erpVal)}
                          </td>
                          <td className={`py-2.5 px-3 text-left font-mono ${row.emphasis ? 'font-black text-violet-800 dark:text-violet-200' : ''}`}>
                            {fmtRial(row.samanVal)}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-left font-mono font-black ${
                              ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {ok && row.diffVal === 0 ? 'مطابق (۰)' : fmtRial(row.diffVal)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

          {/* Matched Saman Payroll Documents */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="font-black text-xs text-slate-800 dark:text-slate-100">
                اسناد حقوق سامان در {monthName} {toPersianDigits(String(selectedYear))} ({toPersianDigits(String(samanData?.vouchers.length || 0))} سند)
              </span>
            </div>
            <div className="max-h-72 overflow-y-auto">
              {!samanData || samanData.vouchers.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  سند حقوقی برای این ماه در اسناد دائم سامان یافت نشد.
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 bg-white dark:bg-slate-900 sticky top-0">
                      <th className="py-2 px-3 text-right font-bold">سند / مرجع</th>
                      <th className="py-2 px-2 text-center font-bold">تاریخ</th>
                      <th className="py-2 px-3 text-left font-bold">هزینه حقوق</th>
                      <th className="py-2 px-3 text-left font-bold">جمع سند</th>
                      <th className="py-2 px-2 text-center font-bold">مشاهده</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {samanData.vouchers.map((doc) => (
                      <tr key={doc.sanadCode} className="hover:bg-violet-50/40 dark:hover:bg-slate-800/50">
                        <td className="py-2 px-3">
                          <div className="font-mono font-bold text-slate-900 dark:text-slate-100">
                            {toPersianDigits(doc.sanadNumber || doc.sanadCode)}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {doc.refRaw ? toPersianDigits(doc.refRaw) : doc.refCategoryLabelFa}
                          </div>
                        </td>
                        <td className="py-2 px-2 text-center font-mono text-[11px]">
                          {doc.dateJalali ? toPersianDigits(doc.dateJalali) : '—'}
                        </td>
                        <td className="py-2 px-3 text-left font-mono font-bold text-violet-700 dark:text-violet-300">
                          {fmtRial(doc.expensePayrollDebitTotal - doc.expensePayrollCreditTotal)}
                        </td>
                        <td className="py-2 px-3 text-left font-mono">
                          {fmtRial(doc.debitTotal)}
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => void handleOpenDocDetail(doc.sanadCode)}
                            disabled={docLoading}
                            className="p-1 rounded-lg text-slate-500 hover:text-violet-600 hover:bg-violet-500/10 cursor-pointer"
                            title="مشاهده ردیف‌های سند"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          </div>

          {/* Collapsible 152/1xx Expense Line Breakdown */}
          {expenseBreakdownRows.length > 0 && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowExpenseBreakdown((v) => !v)}
                className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between text-xs font-black text-slate-800 dark:text-slate-100 cursor-pointer"
              >
                <span>
                  ریز مقایسه سرفصل‌های هزینه حقوق (کدهای ۱۵۲/۱۰۰ تا ۱۵۲/۱۲۰ در سامان) — {toPersianDigits(String(expenseBreakdownRows.length))} سرفصل
                </span>
                {showExpenseBreakdown ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
              {showExpenseBreakdown && (
                <div className="overflow-x-auto border-t border-slate-200 dark:border-slate-800">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <th className="py-2 px-3 text-right font-bold">سرفصل هزینه</th>
                        <th className="py-2 px-2 text-center font-bold">کد سامان</th>
                        <th className="py-2 px-3 text-left font-bold">مبلغ ERP</th>
                        <th className="py-2 px-3 text-left font-bold">مبلغ سامان</th>
                        <th className="py-2 px-3 text-left font-bold">اختلاف (ERP − سامان)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                      {expenseBreakdownRows.map((er) => {
                        const d = er.erpVal - er.samanVal;
                        const ok = isOk(d);
                        return (
                          <tr key={er.samanCode}>
                            <td className="py-2 px-3 font-bold">{er.label}</td>
                            <td className="py-2 px-2 text-center font-mono text-[11px] text-slate-500">
                              {toPersianDigits(er.samanCode)}
                            </td>
                            <td className="py-2 px-3 text-left font-mono">{fmtRial(er.erpVal)}</td>
                            <td className="py-2 px-3 text-left font-mono">{fmtRial(er.samanVal)}</td>
                            <td className={`py-2 px-3 text-left font-mono font-bold ${ok ? 'text-emerald-600' : 'text-rose-600'}`}>
                              {ok && d === 0 ? 'مطابق (۰)' : fmtRial(d)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: PER-PERSON COMPARISON */}
      {(viewMode === 'both' || viewMode === 'per_person') && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="font-black text-xs text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Users className="w-4 h-4 text-violet-600" />
              مقایسه نفر‌به‌نفر پرسنل ({toPersianDigits(String(filteredPersonRows.length))} نفر)
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="جستجو نام، کد پرسنلی، کد ملی..."
                  className="pr-8 pl-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 w-56"
                />
              </div>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'all', label: `همه (${comparison.summary.totalRows})` },
                    { id: 'variance', label: `اختلاف (${comparison.summary.matchedWithVarianceCount + comparison.summary.erpOnlyCount + comparison.summary.samanOnlyCount})` },
                    { id: 'insurance_variance', label: `اختلاف بیمه (${comparison.summary.insuranceVarianceCount})` },
                    { id: 'matched', label: `تطبیق‌شده (${comparison.summary.matchedCount})` },
                    { id: 'erp_only', label: `فقط ERP (${comparison.summary.erpOnlyCount})` },
                    { id: 'saman_only', label: `فقط سامان (${comparison.summary.samanOnlyCount})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setPersonFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${
                      personFilter === tab.id
                        ? 'bg-violet-600 text-white border-violet-600'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {toPersianDigits(tab.label)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <th className="py-2.5 px-2 text-center font-black">#</th>
                  <th className="py-2.5 px-2 text-right font-black">وضعیت</th>
                  <th className="py-2.5 px-2 text-right font-black">نام پرسنل</th>
                  <th className="py-2.5 px-2 text-left font-black">خالص ERP</th>
                  <th className="py-2.5 px-2 text-left font-black">خالص سامان (۱۲۳/۱۰۱)</th>
                  <th className="py-2.5 px-2 text-left font-black">اختلاف خالص</th>
                  <th className="py-2.5 px-2 text-left font-black">کارگر ۷٪ (ERP / سامان)</th>
                  <th className="py-2.5 px-2 text-left font-black">کارفرما ۲۰٪ (ERP / سامان)</th>
                  <th className="py-2.5 px-2 text-left font-black">بیکاری ۳٪ (ERP / سامان)</th>
                  <th className="py-2.5 px-2 text-left font-black">کل بیمه ۳۰٪ (اختلاف)</th>
                  <th className="py-2.5 px-2 text-right font-black">سند</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {loading && filteredPersonRows.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="py-10 text-center text-slate-400">
                      در حال بارگذاری و تطبیق داده‌های حقوق...
                    </td>
                  </tr>
                ) : filteredPersonRows.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="py-10 text-center text-slate-400">
                      موردی مطابق فیلتر انتخاب‌شده یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredPersonRows.map((row, idx) => (
                    <tr
                      key={row.key}
                      className={
                        row.matchStatus === 'matched' && !row.hasVariance
                          ? 'bg-emerald-50/20 dark:bg-emerald-950/10'
                          : row.matchStatus === 'matched' && row.hasVariance
                          ? 'bg-amber-50/30 dark:bg-amber-950/10'
                          : ''
                      }
                    >
                      <td className="py-2.5 px-2 text-center font-mono text-slate-400">
                        {toPersianDigits(String(idx + 1))}
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap">
                        {row.matchStatus === 'matched' ? (
                          row.hasVariance ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                              <AlertTriangle className="w-3 h-3" /> اختلاف · {MATCH_METHOD_LABEL[row.matchMethod]}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                              <CheckCircle2 className="w-3 h-3" /> مطابق · {MATCH_METHOD_LABEL[row.matchMethod]}
                            </span>
                          )
                        ) : row.matchStatus === 'erp_only' ? (
                          <span className="inline-flex px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                            فقط ERP
                          </span>
                        ) : (
                          <span className="inline-flex px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                            فقط سامان
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="font-black text-slate-900 dark:text-slate-100">{row.fullName}</div>
                        <div className="flex flex-wrap items-center gap-1 mt-0.5">
                          {row.employeeCode && (
                            <span className="font-mono text-[9px] text-slate-400">#{toPersianDigits(row.employeeCode)}</span>
                          )}
                          {row.isDailyWage && (
                            <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                              روزمزد
                            </span>
                          )}
                          {row.isInsuranceOnly && (
                            <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-sky-100 text-sky-800 border border-sky-300">
                              صرفاً بیمه
                            </span>
                          )}
                          {row.saman && row.saman.accountTitle !== row.fullName && (
                            <span className="text-[9px] text-slate-400">سامان: {row.saman.accountTitle}</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-left font-mono font-bold whitespace-nowrap">
                        {row.erp ? fmtRial(row.erp.payableAmount) : '—'}
                      </td>
                      <td className="py-2.5 px-2 text-left font-mono whitespace-nowrap">
                        {row.saman ? (
                          <div>
                            <div className={`font-bold ${row.saman.netPayable < 0 ? 'text-rose-600' : 'text-violet-700 dark:text-violet-300'}`}>
                              {fmtRial(row.saman.netPayable)}
                            </div>
                            {(row.saman.extraPayableCredit > 0 || row.saman.personnelDebit > 0) && (
                              <div className="text-[9px] text-slate-400">
                                {row.saman.basePayableCredit > 0 ? `اصلی ${fmtRial(row.saman.basePayableCredit)}` : ''}
                                {row.saman.extraPayableCredit > 0 ? ` + متفرقه ${fmtRial(row.saman.extraPayableCredit)}` : ''}
                                {row.saman.personnelDebit > 0 ? ` − بدهکار ${fmtRial(row.saman.personnelDebit)}` : ''}
                              </div>
                            )}
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-left font-mono font-black whitespace-nowrap ${
                          isOk(row.diffNetPayable) ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {fmtRial(row.diffNetPayable)}
                      </td>
                      <td className="py-2.5 px-2 text-left font-mono whitespace-nowrap">
                        <div>{row.erp ? fmtRial(row.erp.workerInsurance7) : '—'}</div>
                        <div className={`text-[10px] ${!isOk(row.diffWorkerInsurance7) && row.saman ? 'text-rose-600 font-bold' : 'text-slate-500'}`}>
                          {row.saman ? fmtRial(row.saman.workerInsurance7) : '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-left font-mono whitespace-nowrap">
                        <div>{row.erp ? fmtRial(row.erp.employerInsurance20) : '—'}</div>
                        <div className={`text-[10px] ${!isOk(row.diffEmployerInsurance20) && row.saman ? 'text-rose-600 font-bold' : 'text-slate-500'}`}>
                          {row.saman ? fmtRial(row.saman.employerInsurance20) : '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-left font-mono whitespace-nowrap">
                        <div>{row.erp ? fmtRial(row.erp.unemploymentInsurance3) : '—'}</div>
                        <div className={`text-[10px] ${!isOk(row.diffUnemploymentInsurance3) && row.saman ? 'text-rose-600 font-bold' : 'text-slate-500'}`}>
                          {row.saman ? fmtRial(row.saman.unemploymentInsurance3) : '—'}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-left font-mono whitespace-nowrap">
                        <div>
                          <span className="font-bold">{row.erp ? fmtRial(row.erp.totalInsurance30) : '—'}</span>
                          <span className="text-slate-400 mx-1">/</span>
                          <span className="text-violet-700 dark:text-violet-300 font-bold">
                            {row.saman ? fmtRial(row.saman.totalInsurance30) : '—'}
                          </span>
                        </div>
                        <div className={`text-[10px] font-black ${isOk(row.diffTotalInsurance30) ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {isOk(row.diffTotalInsurance30) && row.diffTotalInsurance30 === 0
                            ? 'مطابق'
                            : `اختلاف: ${fmtRial(row.diffTotalInsurance30)}`}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right">
                        {row.saman?.sampleSanadCodes.length ? (
                          <div className="flex flex-wrap gap-1">
                            {row.saman.sampleSanadCodes.map((sc) => (
                              <button
                                key={sc}
                                type="button"
                                onClick={() => void handleOpenDocDetail(sc)}
                                className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-violet-100 text-[10px] font-mono text-slate-700 dark:text-slate-200 cursor-pointer"
                              >
                                {toPersianDigits(sc)}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Selective Resync of Payroll Docs */}
      <UnifiedModal
        open={confirmResyncOpen}
        onClose={() => !resyncBusy && setConfirmResyncOpen(false)}
        title="فراخوانی مجدد اسناد حقوق و دستمزد از سامان"
        subtitle="فقط اسناد دسته «حقوق و دستمزد» بازخوانی می‌شوند"
        icon={<RotateCcw className="w-5 h-5" />}
        maxWidthClass="max-w-lg"
      >
        <div className="space-y-4 text-xs leading-6">
          <p className="text-slate-700 dark:text-slate-200">
            با تأیید این عملیات، صرفاً اسناد حسابداری مربوط به دسته <strong>«حقوق و دستمزد»</strong> پاکسازی شده و فرمان بازخوانی مجدد آن‌ها برای سرویس ویندوزی سامان ثبت می‌شود.
          </p>
          <p className="text-[11px] text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-xl p-3">
            سایر اسناد (خرید، فروش، برگشت‌ها و عمومی)، نگاشت‌ها، تاریخچه قیمت‌ها و نقطه همگام‌سازی افزایشی کاملاً دست‌نخورده باقی می‌مانند.
          </p>
          <div className="flex justify-end gap-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setConfirmResyncOpen(false)} disabled={resyncBusy}>
              انصراف
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              onClick={() => void handleConfirmResyncPayrollDocs()}
              disabled={resyncBusy}
            >
              <RotateCcw className={`w-3.5 h-3.5 ${resyncBusy ? 'animate-spin' : ''}`} />
              تأیید و ثبت فرمان بازخوانی
            </ErpButton>
          </div>
        </div>
      </UnifiedModal>

      {/* Saman Document Detail Modal */}
      <UnifiedModal
        open={Boolean(selectedDocDetail)}
        onClose={() => setSelectedDocDetail(null)}
        title={
          selectedDocDetail
            ? `جزئیات سند سامان شماره ${toPersianDigits(selectedDocDetail.sanadNumber || selectedDocDetail.sanadCode)}`
            : 'جزئیات سند'
        }
        subtitle={
          selectedDocDetail
            ? `تاریخ: ${selectedDocDetail.docDateJalali ? toPersianDigits(selectedDocDetail.docDateJalali) : '—'} · مرجع: ${selectedDocDetail.refRaw ? toPersianDigits(selectedDocDetail.refRaw) : '—'}`
            : ''
        }
        icon={<Eye className="w-5 h-5" />}
        maxWidthClass="max-w-4xl"
      >
        {selectedDocDetail && (
          <div className="overflow-x-auto max-h-[60vh]">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                  <th className="py-2 px-2 text-center font-bold">#</th>
                  <th className="py-2 px-2 text-right font-bold">کد حساب</th>
                  <th className="py-2 px-2 text-right font-bold">عنوان حساب</th>
                  <th className="py-2 px-2 text-right font-bold">شرح</th>
                  <th className="py-2 px-2 text-left font-bold">بدهکار</th>
                  <th className="py-2 px-2 text-left font-bold">بستانکار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {selectedDocDetail.lines.map((l, i) => (
                  <tr key={`${l.radifSerial}-${i}`}>
                    <td className="py-2 px-2 text-center font-mono text-slate-400">{toPersianDigits(String(i + 1))}</td>
                    <td className="py-2 px-2 font-mono">{toPersianDigits([l.kolCode, l.moinCode, l.tafsiliCode].filter(Boolean).join('-') || l.radifId || '—')}</td>
                    <td className="py-2 px-2 font-bold">{l.accountTitle}</td>
                    <td className="py-2 px-2 text-slate-600 dark:text-slate-300">{l.sharh || '—'}</td>
                    <td className="py-2 px-2 text-left font-mono">{fmtRial(l.debitRial)}</td>
                    <td className="py-2 px-2 text-left font-mono">{fmtRial(l.creditRial)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </UnifiedModal>
    </div>
  );
};

export default SamanPayrollComparePanel;
