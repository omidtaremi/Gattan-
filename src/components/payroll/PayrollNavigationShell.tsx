/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Simplified 2-Bar Navigation Shell for Payroll Management.
 * Bar 1: 4 primary tabs + compact top Year/Month selector + lock badge + Copy icon + Quick Search icon.
 * Bar 2 (Monthly only): slim linear 5-step bar without nested boxes or redundant stepper/breadcrumb chrome.
 */

import React, { useMemo, useRef, useState, useEffect } from 'react';
import {
  BarChart3,
  Briefcase,
  Calculator,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  DollarSign,
  Download,
  FileCheck,
  FileSpreadsheet,
  Lock,
  Receipt,
  Search,
  Settings,
  SlidersHorizontal,
  Tag,
  Unlock,
  Users,
  X,
} from 'lucide-react';
import { matchPersianString, toPersianDigits } from '../../utils/persianUtils';

export type PayrollActiveTab =
  | 'employees'
  | 'org_chart'
  | 'allocation_board'
  | 'payroll'
  | 'payrollConstants'
  | 'contracts'
  | 'attendanceSettings'
  | 'settlement';

export type PayrollSubTab =
  | 'import_attendance'
  | 'shifts'
  | 'attendance_records'
  | 'calc_attendance'
  | 'excel'
  | 'annual_personnel_report';

export type PayrollCalcSubSection = 'attendance_perf' | 'payroll_calc';
export type PayrollEmployeesSubTab = 'roster' | 'departments' | 'personnel_categories';
export type PayrollConstantsSubTab = 'baseRates' | 'insured' | 'leaveBuyout' | 'eidi' | 'severance' | 'taxable' | 'seniority';

export type PayrollNavGroup = 'monthly' | 'hr' | 'reports' | 'settings';

const PERSIAN_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

export interface PayrollNavigationShellProps {
  activeTab: PayrollActiveTab;
  payrollSubTab: PayrollSubTab;
  calcSubSection: PayrollCalcSubSection;
  employeesSubTab: PayrollEmployeesSubTab;
  constantsSubTab: PayrollConstantsSubTab;
  curMonthName: string;
  calcYear: number;
  calcMonth: number;
  onYearChange?: (year: number) => void;
  onMonthChange: (month: number) => void;
  isMonthLocked: boolean;
  isPeriodLocked?: boolean;
  monthRecordsCount?: number;
  shiftMismatchCount?: number;
  perfIncompleteCount: number;
  hasRegisteredPayroll?: boolean;
  departmentsCount: number;
  personnelCategoriesCount: number;
  personnelCount: number;
  totalPeriodPersonnelCount?: number;
  onUnlockDocument?: () => void;
  onOpenCopyFromPeriod?: () => void;
  onOpenYearlySummary?: () => void;
  monthlyDocumentStatusSlot?: React.ReactNode;
  onNavigate: (target: {
    activeTab: PayrollActiveTab;
    payrollSubTab?: PayrollSubTab;
    calcSubSection?: PayrollCalcSubSection;
    employeesSubTab?: PayrollEmployeesSubTab;
    constantsSubTab?: PayrollConstantsSubTab;
  }) => void;
}

interface QuickJumpItem {
  id: string;
  label: string;
  groupLabel: string;
  keywords: string;
  target: Parameters<PayrollNavigationShellProps['onNavigate']>[0];
}

const MONTHLY_STEPS: ReadonlyArray<{
  stepNo: number;
  id: string;
  label: string;
  shortTitle: string;
  description: string;
  payrollSubTab: PayrollSubTab;
  calcSubSection?: PayrollCalcSubSection;
  icon: React.ReactNode;
}> = [
  {
    stepNo: 1,
    id: 'step_import',
    label: '۱. دریافت تردد',
    shortTitle: 'دریافت تردد',
    description: 'دریافت فایل DAT / اکسل یا همگام‌سازی دستگاه حضور و غیاب',
    payrollSubTab: 'import_attendance',
    icon: <Download className="w-4 h-4 shrink-0" />,
  },
  {
    stepNo: 2,
    id: 'step_shifts',
    label: '۲. شیفت‌بندی',
    shortTitle: 'شیفت‌بندی',
    description: 'تنظیم برنامه شیفت هفتگی، بخش‌ها و توانمندی پرسنل',
    payrollSubTab: 'shifts',
    icon: <Calendar className="w-4 h-4 shrink-0" />,
  },
  {
    stepNo: 3,
    id: 'step_attendance',
    label: '۳. ثبت و اصلاح تردد',
    shortTitle: 'اصلاح تردد',
    description: 'کنترل روزهای کارکرد، عدم تطابق شیفت و ترددهای ناقص',
    payrollSubTab: 'attendance_records',
    icon: <Clock className="w-4 h-4 shrink-0" />,
  },
  {
    stepNo: 4,
    id: 'step_perf',
    label: '۴. بررسی کارکرد',
    shortTitle: 'بررسی کارکرد',
    description: 'کنترل کارنامه عملکرد حضور و غیاب، اضافه‌کاری، تعطیل‌کاری و مرخصی',
    payrollSubTab: 'calc_attendance',
    calcSubSection: 'attendance_perf',
    icon: <FileCheck className="w-4 h-4 shrink-0" />,
  },
  {
    stepNo: 5,
    id: 'step_calc',
    label: '۵. محاسبه حقوق',
    shortTitle: 'محاسبه حقوق',
    description: 'محاسبه حقوق و دستمزد، مدیریت وضعیت سند، فیش و قفل ماه',
    payrollSubTab: 'calc_attendance',
    calcSubSection: 'payroll_calc',
    icon: <Calculator className="w-4 h-4 shrink-0" />,
  },
  {
    stepNo: 6,
    id: 'step_allocation',
    label: '۶. تسهیم COGS',
    shortTitle: 'تسهیم کارگاه',
    description: 'تسهیم هزینه حقوق پرسنل بین مراکز هزینه و بهای تمام‌شده',
    payrollSubTab: 'excel',
    icon: <FileSpreadsheet className="w-4 h-4 shrink-0" />,
  },
];

const QUICK_JUMP_ITEMS: ReadonlyArray<QuickJumpItem> = [
  {
    id: 'qj-import',
    label: '۱. دریافت تردد (دستگاه XFace / DAT / اکسل)',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'دریافت تردد دانلود ایمپورت دستگاه xface dat اکسل import',
    target: { activeTab: 'payroll', payrollSubTab: 'import_attendance' },
  },
  {
    id: 'qj-shifts',
    label: '۲. شیفت‌بندی پرسنل و توانمندی‌ها',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'شیفت بندی بخش تولید برنامه هفتگی توانمندی shift capability',
    target: { activeTab: 'payroll', payrollSubTab: 'shifts' },
  },
  {
    id: 'qj-attendance',
    label: '۳. ثبت و اصلاح ترددها و پایش عدم تطابق شیفت',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'تردد حضور غیاب عدم تطابق ورود خروج اصلاح ساعت زنی attendance',
    target: { activeTab: 'payroll', payrollSubTab: 'attendance_records' },
  },
  {
    id: 'qj-perf',
    label: '۴. بررسی کارکرد (حضور و غیاب)',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'کارکرد عملکرد بررسی اضافه کاری تاخیر غیبت ناقص performance',
    target: { activeTab: 'payroll', payrollSubTab: 'calc_attendance', calcSubSection: 'attendance_perf' },
  },
  {
    id: 'qj-calc',
    label: '۵. محاسبه حقوق، فیش و قفل ماه',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'محاسبه حقوق دستمزد فیش بیمه مالیات عیدی قفل سند وضعیت payroll',
    target: { activeTab: 'payroll', payrollSubTab: 'calc_attendance', calcSubSection: 'payroll_calc' },
  },
  {
    id: 'qj-cogs',
    label: '۶. تسهیم هزینه حقوق کارگاه (COGS)',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'تسهیم کارگاه مراکز هزینه بهای تمام شده cogs اکسل',
    target: { activeTab: 'payroll', payrollSubTab: 'excel' },
  },
  {
    id: 'qj-roster',
    label: 'پرونده و لیست پرسنل',
    groupLabel: 'پرسنل و امور اداری',
    keywords: 'پرونده پرسنل کارمند استخدام کد پرسنلی ترک کار employees',
    target: { activeTab: 'employees', employeesSubTab: 'roster' },
  },
  {
    id: 'qj-org-chart',
    label: 'چارت سازمانی و سمت‌ها',
    groupLabel: 'پرسنل و امور اداری',
    keywords: 'چارت سازمانی سمت جایگاه شغلی درخت ساختار ظرفیت org chart positions',
    target: { activeTab: 'org_chart' },
  },
  {
    id: 'qj-allocation-board',
    label: 'تخصیص گرافیکی پرسنل به دپارتمان‌ها',
    groupLabel: 'پرسنل و امور اداری',
    keywords: 'تخصیص گرافیکی بورد درگ دراپ دپارتمان زیربخش سهم درصدی allocation board',
    target: { activeTab: 'allocation_board' },
  },
  {
    id: 'qj-contracts',
    label: 'قراردادهای پرسنلی',
    groupLabel: 'پرسنل و امور اداری',
    keywords: 'قرارداد پرسنلی چاپ تمدید تاریخ شروع پایان contracts',
    target: { activeTab: 'contracts' },
  },
  {
    id: 'qj-settlement',
    label: 'تسویه حساب پرسنل',
    groupLabel: 'پرسنل و امور اداری',
    keywords: 'تسویه حساب پایان کار سنوات عیدی بازخرید مرخصی settlement',
    target: { activeTab: 'settlement' },
  },
  {
    id: 'qj-annual',
    label: 'گزارش سالانه حقوق و دستمزد پرسنل',
    groupLabel: 'گزارش‌ها',
    keywords: 'گزارش سالانه تجمیعی خلاصه ۱۲ ماهه پرسنل annual report',
    target: { activeTab: 'payroll', payrollSubTab: 'annual_personnel_report' },
  },
  {
    id: 'qj-base-rates',
    label: 'قوانین و ثوابت پایه دستمزد (حداقل حقوق، بن، مسکن)',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'ثوابت قوانین دستمزد پایه حقوق بن مسکن حق اولاد نرخ',
    target: { activeTab: 'payrollConstants', constantsSubTab: 'baseRates' },
  },
  {
    id: 'qj-insured',
    label: 'اقلام مشمول بیمه',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'مشمول بیمه تامین اجتماعی آیتم',
    target: { activeTab: 'payrollConstants', constantsSubTab: 'insured' },
  },
  {
    id: 'qj-leave',
    label: 'اقلام بازخرید مرخصی',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'بازخرید مرخصی مانده',
    target: { activeTab: 'payrollConstants', constantsSubTab: 'leaveBuyout' },
  },
  {
    id: 'qj-eidi',
    label: 'اقلام مشمول عیدی و پاداش',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'مشمول عیدی پاداش ماهانه پایان سال پایه سنوات',
    target: { activeTab: 'payrollConstants', constantsSubTab: 'eidi' },
  },
  {
    id: 'qj-severance',
    label: 'اقلام مشمول سنوات',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'مشمول سنوات پایان کار ماهانه پایه سنوات',
    target: { activeTab: 'payrollConstants', constantsSubTab: 'severance' },
  },
  {
    id: 'qj-taxable',
    label: 'اقلام مشمول مالیات',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'مشمول مالیات معافیت پله',
    target: { activeTab: 'payrollConstants', constantsSubTab: 'taxable' },
  },
  {
    id: 'qj-seniority',
    label: 'نرخ پایه سنوات',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'پایه سنوات سال مالی',
    target: { activeTab: 'payrollConstants', constantsSubTab: 'seniority' },
  },
  {
    id: 'qj-att-settings',
    label: 'تنظیمات تردد، دستگاه و فرمول محاسبه حقوق',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'تنظیمات تردد دستگاه حضور غیاب تعطیلات جمعه کاری شب کاری',
    target: { activeTab: 'attendanceSettings' },
  },
  {
    id: 'qj-depts',
    label: 'دپارتمان‌های تولید (مراکز هزینه)',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'دپارتمان بخش تولید خط تولید',
    target: { activeTab: 'employees', employeesSubTab: 'departments' },
  },
  {
    id: 'qj-pcats',
    label: 'دسته‌بندی‌های پرسنل',
    groupLabel: 'تنظیمات و قوانین پایه',
    keywords: 'دسته بندی پرسنل گروه شغلی',
    target: { activeTab: 'employees', employeesSubTab: 'personnel_categories' },
  },
];

export function deriveActivePayrollGroup(
  activeTab: PayrollActiveTab,
  payrollSubTab: PayrollSubTab,
  employeesSubTab: PayrollEmployeesSubTab
): PayrollNavGroup {
  if (activeTab === 'payroll') {
    return payrollSubTab === 'annual_personnel_report' ? 'reports' : 'monthly';
  }
  if (
    activeTab === 'contracts' ||
    activeTab === 'settlement' ||
    activeTab === 'org_chart' ||
    activeTab === 'allocation_board'
  ) {
    return 'hr';
  }
  if (activeTab === 'employees') {
    return employeesSubTab === 'roster' ? 'hr' : 'settings';
  }
  return 'settings';
}

export const PayrollNavigationShell: React.FC<PayrollNavigationShellProps> = ({
  activeTab,
  payrollSubTab,
  calcSubSection,
  calcYear,
  calcMonth,
  onMonthChange,
  isMonthLocked,
  isPeriodLocked = false,
  monthRecordsCount = 0,
  shiftMismatchCount = 0,
  perfIncompleteCount,
  hasRegisteredPayroll = false,
  departmentsCount,
  personnelCategoriesCount,
  personnelCount,
  totalPeriodPersonnelCount,
  employeesSubTab,
  onUnlockDocument,
  onOpenCopyFromPeriod,
  onOpenYearlySummary,
  monthlyDocumentStatusSlot,
  onNavigate,
}) => {
  const [jumpQuery, setJumpQuery] = useState('');
  const [jumpOpen, setJumpOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setJumpOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  useEffect(() => {
    if (jumpOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 40);
    }
  }, [jumpOpen]);

  const activeGroup = deriveActivePayrollGroup(activeTab, payrollSubTab, employeesSubTab);

  const activeMonthlyStepIndex = useMemo(() => {
    if (activeGroup !== 'monthly') return -1;
    if (payrollSubTab === 'import_attendance') return 0;
    if (payrollSubTab === 'shifts') return 1;
    if (payrollSubTab === 'attendance_records') return 2;
    if (payrollSubTab === 'calc_attendance') return calcSubSection === 'payroll_calc' ? 4 : 3;
    if (payrollSubTab === 'excel') return 5;
    return 0;
  }, [activeGroup, payrollSubTab, calcSubSection]);

  const filteredJumpItems = useMemo(() => {
    const q = jumpQuery.trim();
    if (!q) return QUICK_JUMP_ITEMS.slice(0, 8);
    return QUICK_JUMP_ITEMS.filter(
      (item) =>
        matchPersianString(item.label, q) ||
        matchPersianString(item.groupLabel, q) ||
        matchPersianString(item.keywords, q)
    );
  }, [jumpQuery]);

  const handleGroupClick = (group: PayrollNavGroup) => {
    if (group === 'monthly') {
      onNavigate({
        activeTab: 'payroll',
        payrollSubTab: payrollSubTab === 'annual_personnel_report' ? 'import_attendance' : payrollSubTab,
      });
    } else if (group === 'hr') {
      onNavigate({ activeTab: 'employees', employeesSubTab: 'roster' });
    } else if (group === 'reports') {
      onNavigate({ activeTab: 'payroll', payrollSubTab: 'annual_personnel_report' });
    } else {
      onNavigate({ activeTab: 'payrollConstants' });
    }
  };

  const handlePrevMonth = () => {
    if (calcMonth > 1) {
      onMonthChange(calcMonth - 1);
    }
  };

  const handleNextMonth = () => {
    if (calcMonth < 12) {
      onMonthChange(calcMonth + 1);
    }
  };

  const activeStep = activeMonthlyStepIndex >= 0 ? MONTHLY_STEPS[activeMonthlyStepIndex] : null;

  const activeGroupLabel = useMemo(() => {
    if (activeGroup === 'monthly') return 'عملیات ماهانه حقوق';
    if (activeGroup === 'hr') return 'پرسنل و امور اداری';
    if (activeGroup === 'reports') return 'گزارش‌ها';
    return 'تنظیمات و قوانین پایه';
  }, [activeGroup]);

  const activeItemLabel = useMemo(() => {
    if (activeGroup === 'monthly' && activeStep) return activeStep.label;
    if (activeGroup === 'hr') {
      if (activeTab === 'org_chart') return 'چارت سازمانی و سمت‌ها';
      if (activeTab === 'allocation_board') return 'تخصیص گرافیکی پرسنل';
      if (activeTab === 'contracts') return 'قراردادهای پرسنلی';
      if (activeTab === 'settlement') return 'تسویه حساب پرسنل';
      return 'پرونده و لیست پرسنل';
    }
    if (activeGroup === 'reports') return 'گزارش سالانه حقوق و دستمزد پرسنل';
    if (activeTab === 'attendanceSettings') return 'تنظیمات تردد و محاسبه حقوق';
    if (activeTab === 'employees' && employeesSubTab === 'departments') return 'دپارتمان‌های تولید';
    if (activeTab === 'employees' && employeesSubTab === 'personnel_categories') return 'دسته‌بندی‌های پرسنل';
    return 'قوانین و ثوابت دستمزد';
  }, [activeGroup, activeStep, activeTab, employeesSubTab]);

  const handlePrevStep = () => {
    if (activeMonthlyStepIndex > 0) {
      const prev = MONTHLY_STEPS[activeMonthlyStepIndex - 1];
      onNavigate({
        activeTab: 'payroll',
        payrollSubTab: prev.payrollSubTab,
        calcSubSection: prev.calcSubSection,
      });
    }
  };

  const handleNextStep = () => {
    if (activeMonthlyStepIndex >= 0 && activeMonthlyStepIndex < MONTHLY_STEPS.length - 1) {
      const next = MONTHLY_STEPS[activeMonthlyStepIndex + 1];
      onNavigate({
        activeTab: 'payroll',
        payrollSubTab: next.payrollSubTab,
        calcSubSection: next.calcSubSection,
      });
    }
  };

  const renderStepIndicator = (stepId: string, isCurrent: boolean, defaultIcon: React.ReactNode) => {
    if (stepId === 'step_import' && monthRecordsCount > 0) {
      return (
        <span
          className={`inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${
            isCurrent
              ? 'bg-white/20 text-white'
              : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
          }`}
        >
          <Check className="w-3 h-3 stroke-[3]" />
        </span>
      );
    }
    if (stepId === 'step_attendance') {
      const totalIssues = shiftMismatchCount + perfIncompleteCount;
      if (totalIssues > 0) {
        return (
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums shrink-0 ${
              isCurrent
                ? 'bg-white/25 text-white'
                : 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
            }`}
          >
            {toPersianDigits(totalIssues)}
          </span>
        );
      }
      if (monthRecordsCount > 0) {
        return (
          <span
            className={`inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${
              isCurrent
                ? 'bg-white/20 text-white'
                : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
            }`}
          >
            <Check className="w-3 h-3 stroke-[3]" />
          </span>
        );
      }
    }
    if (stepId === 'step_perf') {
      if (perfIncompleteCount > 0) {
        return (
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums shrink-0 ${
              isCurrent
                ? 'bg-white/25 text-white'
                : 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
            }`}
          >
            {toPersianDigits(perfIncompleteCount)}
          </span>
        );
      }
      if (hasRegisteredPayroll || monthRecordsCount > 0) {
        return (
          <span
            className={`inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${
              isCurrent
                ? 'bg-white/20 text-white'
                : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
            }`}
          >
            <Check className="w-3 h-3 stroke-[3]" />
          </span>
        );
      }
    }
    if (stepId === 'step_calc') {
      if (isMonthLocked) {
        return (
          <Lock
            className={`w-3.5 h-3.5 shrink-0 ${
              isCurrent ? 'text-white' : 'text-amber-600 dark:text-amber-400'
            }`}
          />
        );
      }
      if (hasRegisteredPayroll) {
        return (
          <span
            className={`inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${
              isCurrent
                ? 'bg-white/20 text-white'
                : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
            }`}
          >
            <Check className="w-3 h-3 stroke-[3]" />
          </span>
        );
      }
    }
    return (
      <span className={isCurrent ? 'text-white/90' : 'text-slate-400 dark:text-slate-500'}>
        {defaultIcon}
      </span>
    );
  };

  return (
    <div className="space-y-3">
      {/* BAR 1: Rounded Segmented Primary Tabs (Right) + Kept Yearly Summary / Copy / Quick Search Icons (Left) */}
      <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-3">
        {/* Right: 4 Primary Tabs inside sleek rounded segmented pill container */}
        <div
          role="tablist"
          aria-label="بخش‌های اصلی حقوق و دستمزد"
          className="inline-flex flex-nowrap overflow-x-auto no-scrollbar items-center gap-1 p-1.5 rounded-2xl bg-slate-100/95 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 shadow-xs max-w-full"
        >
          {[
            {
              id: 'monthly' as const,
              label: 'عملیات ماهانه حقوق',
              icon: <Calculator className="w-4 h-4 shrink-0" />,
            },
            {
              id: 'hr' as const,
              label: 'پرسنل و امور اداری',
              icon: <Users className="w-4 h-4 shrink-0" />,
            },
            {
              id: 'reports' as const,
              label: 'گزارش‌ها',
              icon: <BarChart3 className="w-4 h-4 shrink-0" />,
            },
            {
              id: 'settings' as const,
              label: 'تنظیمات و قوانین پایه',
              icon: <Settings className="w-4 h-4 shrink-0" />,
            },
          ].map((g) => {
            const isActive = activeGroup === g.id;
            return (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => handleGroupClick(g.id)}
                className={`inline-flex items-center gap-2 px-3.5 sm:px-4 py-2.5 rounded-xl text-xs sm:text-[13px] transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${
                  isActive
                    ? 'bg-rose-600 text-white font-extrabold shadow-sm shadow-rose-600/25'
                    : 'text-slate-700 dark:text-slate-300 font-bold hover:bg-white/80 dark:hover:bg-slate-800/80 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span className={isActive ? 'text-white' : 'text-slate-500 dark:text-slate-400'}>
                  {g.icon}
                </span>
                <span>{g.label}</span>
              </button>
            );
          })}
        </div>

        {/* Left: Kept compact icon buttons (Yearly Summary + Optional Copy + Quick Search) */}
        <div className="flex items-center gap-2 shrink-0">
          {isPeriodLocked && (
            <span
              title="دوره مالی قفل است"
              className="inline-flex items-center gap-1.5 h-10 px-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 text-xs font-bold whitespace-nowrap"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>دوره قفل</span>
            </span>
          )}

          {onOpenYearlySummary && (
            <button
              type="button"
              onClick={onOpenYearlySummary}
              title="کارنامه ۱۲ ماهه سال"
              aria-label="کارنامه ۱۲ ماهه سال"
              className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shadow-xs"
            >
              <FileSpreadsheet className="w-4 h-4" />
            </button>
          )}

          {onOpenCopyFromPeriod && (
            <button
              type="button"
              onClick={onOpenCopyFromPeriod}
              title="کپی اطلاعات از دوره قبل"
              aria-label="کپی اطلاعات از دوره قبل"
              className="inline-flex items-center justify-center w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer shadow-xs"
            >
              <Copy className="w-4 h-4" />
            </button>
          )}

          {/* Quick Search Icon + Popover */}
          <div ref={searchBoxRef} className="relative">
            <button
              type="button"
              onClick={() => setJumpOpen((prev) => !prev)}
              title="جست‌وجوی سریع بخش‌ها"
              aria-label="جست‌وجوی سریع بخش‌ها"
              className={`inline-flex items-center justify-center w-10 h-10 rounded-xl border transition-colors cursor-pointer shadow-xs ${
                jumpOpen
                  ? 'border-rose-500 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
              }`}
            >
              <Search className="w-4 h-4" />
            </button>

            {jumpOpen && (
              <div className="absolute left-0 mt-2 z-50 w-72 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
                <div className="relative border-b border-slate-200 dark:border-slate-800">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={jumpQuery}
                    onChange={(e) => setJumpQuery(e.target.value)}
                    placeholder="رفتن سریع به بخش (بیمه، تردد، تسویه)..."
                    className="w-full h-10 pr-8 pl-7 bg-transparent text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                  />
                  {jumpQuery && (
                    <button
                      type="button"
                      onClick={() => setJumpQuery('')}
                      aria-label="پاک کردن جستجو"
                      className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredJumpItems.length === 0 ? (
                    <div className="px-3 py-3 text-xs text-slate-500">بخشی مطابق جستجو یافت نشد.</div>
                  ) : (
                    filteredJumpItems.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onNavigate(item.target);
                          setJumpOpen(false);
                          setJumpQuery('');
                        }}
                        className="w-full text-right px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors cursor-pointer flex items-center justify-between gap-2"
                      >
                        <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                          {item.label}
                        </span>
                        <span className="text-[10px] text-slate-500 shrink-0">{item.groupLabel}</span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* CONTEXT STRIP: Month Selector (Right, Monthly) / Breadcrumb (Right, Non-monthly) & Personnel Count + Lock Status (Left) */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        {/* Right side (RTL start): Month Selector in Monthly Operations, or Breadcrumb in other groups */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {activeGroup === 'monthly' ? (
            <>
              <label
                htmlFor="payroll-active-month-select"
                className="text-xs font-extrabold text-slate-600 dark:text-slate-300 whitespace-nowrap"
              >
                ماه انتخابی:
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={calcMonth <= 1}
                  onClick={handlePrevMonth}
                  title="ماه قبل"
                  className="inline-flex items-center justify-center w-9 h-[38px] rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0 shadow-xs"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <select
                  id="payroll-active-month-select"
                  aria-label="انتخاب ماه"
                  value={calcMonth}
                  onChange={(e) => onMonthChange(Number(e.target.value))}
                  className="min-h-[38px] min-w-[138px] px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-extrabold text-slate-900 dark:text-white leading-6 focus:outline-none focus:ring-2 focus:ring-rose-500/40 focus:border-rose-500 cursor-pointer shrink-0 shadow-xs"
                >
                  {PERSIAN_MONTHS.map((mName, idx) => (
                    <option
                      key={mName}
                      value={idx + 1}
                      className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-bold"
                    >
                      {mName}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={calcMonth >= 12}
                  onClick={handleNextMonth}
                  title="ماه بعد"
                  className="inline-flex items-center justify-center w-9 h-[38px] rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0 shadow-xs"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
              </div>
              <span className="text-xs font-bold text-slate-600 dark:text-slate-300 px-2.5 h-[38px] inline-flex items-center rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 tabular-nums whitespace-nowrap">
                {toPersianDigits(calcYear)}
              </span>
              {hasRegisteredPayroll && isMonthLocked && onUnlockDocument && !monthlyDocumentStatusSlot && (
                <button
                  type="button"
                  disabled={isPeriodLocked}
                  onClick={onUnlockDocument}
                  title="بازگشایی قفل سند حقوق بدون بازمحاسبه یا تغییر مقادیر"
                  className="inline-flex items-center gap-1.5 h-[38px] px-3.5 rounded-xl text-xs font-extrabold bg-amber-600 hover:bg-amber-500 disabled:opacity-40 disabled:cursor-not-allowed text-white transition-colors cursor-pointer shadow-xs whitespace-nowrap shrink-0"
                >
                  <Unlock className="w-3.5 h-3.5 shrink-0" />
                  <span>بازگشایی سند حقوق</span>
                </button>
              )}
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
              <span>حقوق و دستمزد</span>
              <span className="opacity-50">/</span>
              <span>{activeGroupLabel}</span>
              <span className="opacity-50">/</span>
              <span className="font-extrabold text-slate-800 dark:text-slate-100">{activeItemLabel}</span>
            </div>
          )}
        </div>

        {/* Left side (RTL end): Personnel Count + Lock Status */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          <span>
            پرسنل دوره:{' '}
            <strong className="font-extrabold text-slate-700 dark:text-slate-200 tabular-nums">
              {toPersianDigits(personnelCount)} نفر
            </strong>
            {typeof totalPeriodPersonnelCount === 'number' && totalPeriodPersonnelCount > personnelCount && (
              <span className="mr-1 text-[11px] text-slate-400 dark:text-slate-500 tabular-nums">
                (کل پرونده‌ها: {toPersianDigits(totalPeriodPersonnelCount)})
              </span>
            )}
          </span>
          {activeGroup === 'monthly' && isMonthLocked && (
            <>
              <span className="opacity-40 mx-0.5">•</span>
              <span
                title="سند حقوق این ماه قفل است"
                className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-bold"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>سند ماه قفل است</span>
              </span>
            </>
          )}
        </div>
      </div>

      {/* MONTHLY STEPPER CARD (Matching attached screenshot) */}
      {activeGroup === 'monthly' && (
        <div
          role="navigation"
          aria-label="مسیر گام‌به‌گام عملیات حقوق ماهانه"
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-sm space-y-3"
        >
          {/* Stepper Header + Prev/Next Step Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              <strong className="font-extrabold text-slate-900 dark:text-slate-100">
                مسیر گام‌به‌گام عملیات حقوق ماهانه
              </strong>
              {activeStep && (
                <>
                  <span className="mx-1.5 text-slate-400">—</span>
                  <span>{activeStep.description}</span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={activeMonthlyStepIndex <= 0}
                onClick={handlePrevStep}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                <span>گام قبل</span>
              </button>
              <button
                type="button"
                disabled={activeMonthlyStepIndex < 0 || activeMonthlyStepIndex >= MONTHLY_STEPS.length - 1}
                onClick={handleNextStep}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <span>گام بعد</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* 6 Step Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2.5">
            {MONTHLY_STEPS.map((step, idx) => {
              const isCurrent = idx === activeMonthlyStepIndex;
              const isCompleted =
                !isCurrent &&
                (idx < activeMonthlyStepIndex ||
                  (step.id === 'step_import' && monthRecordsCount > 0) ||
                  (step.id === 'step_perf' && hasRegisteredPayroll) ||
                  (step.id === 'step_calc' && hasRegisteredPayroll));

              return (
                <button
                  key={step.id}
                  type="button"
                  title={step.label}
                  aria-current={isCurrent ? 'step' : undefined}
                  onClick={() =>
                    onNavigate({
                      activeTab: 'payroll',
                      payrollSubTab: step.payrollSubTab,
                      calcSubSection: step.calcSubSection,
                    })
                  }
                  className={`flex items-center justify-between gap-2 px-2.5 py-2.5 rounded-xl border text-right transition-all cursor-pointer min-w-0 overflow-hidden ${
                    isCurrent
                      ? 'bg-rose-600 border-rose-600 text-white shadow-md shadow-rose-600/20'
                      : isCompleted
                      ? 'bg-emerald-50/45 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/70 text-slate-800 dark:text-slate-100 hover:border-emerald-400 dark:hover:border-emerald-600'
                      : 'bg-white dark:bg-slate-900/80 border-slate-200 dark:border-slate-700/80 text-slate-700 dark:text-slate-200 hover:border-rose-300 dark:hover:border-rose-700 hover:bg-slate-50/70 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
                    <span
                      className={`inline-flex items-center justify-center w-6 h-6 rounded-lg text-[11px] font-black shrink-0 tabular-nums ${
                        isCurrent
                          ? 'bg-white/20 text-white'
                          : isCompleted
                          ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {toPersianDigits(step.stepNo)}
                    </span>
                    <span className="text-[11.5px] font-extrabold leading-tight truncate min-w-0">
                      {step.shortTitle}
                    </span>
                  </div>
                  <div className="shrink-0 flex items-center justify-center">
                    {renderStepIndicator(step.id, isCurrent, step.icon)}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Shared Monthly Payroll Document Status Panel (below step buttons, shared across all monthly steps) */}
          {monthlyDocumentStatusSlot && (
            <div className="pt-1">
              {monthlyDocumentStatusSlot}
            </div>
          )}
        </div>
      )}

      {/* HR Sub-menu Card */}
      {activeGroup === 'hr' && (
        <div className="flex flex-nowrap overflow-x-auto no-scrollbar items-center gap-1.5 p-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          {[
            {
              id: 'roster',
              label: 'پرونده و لیست پرسنل',
              count: personnelCount,
              active: activeTab === 'employees' && employeesSubTab === 'roster',
              icon: <Users className="w-4 h-4 shrink-0" />,
              onClick: () => onNavigate({ activeTab: 'employees', employeesSubTab: 'roster' }),
            },
            {
              id: 'contracts',
              label: 'قراردادهای پرسنلی',
              active: activeTab === 'contracts',
              icon: <FileCheck className="w-4 h-4 shrink-0" />,
              onClick: () => onNavigate({ activeTab: 'contracts' }),
            },
            {
              id: 'settlement',
              label: 'تسویه حساب پرسنل',
              active: activeTab === 'settlement',
              icon: <Receipt className="w-4 h-4 shrink-0" />,
              onClick: () => onNavigate({ activeTab: 'settlement' }),
            },
            {
              id: 'org_chart',
              label: 'چارت سازمانی و سمت‌ها',
              active: activeTab === 'org_chart',
              icon: <Briefcase className="w-4 h-4 shrink-0" />,
              onClick: () => onNavigate({ activeTab: 'org_chart' }),
            },
            {
              id: 'allocation_board',
              label: 'تخصیص گرافیکی پرسنل',
              active: activeTab === 'allocation_board',
              icon: <SlidersHorizontal className="w-4 h-4 shrink-0" />,
              onClick: () => onNavigate({ activeTab: 'allocation_board' }),
            },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                item.active
                  ? 'bg-rose-600 border-rose-600 text-white shadow-sm shadow-rose-600/20'
                  : 'border-transparent text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
              {typeof item.count === 'number' && (
                <span className={`text-[10.5px] tabular-nums ${item.active ? 'text-white/85' : 'opacity-70'}`}>
                  ({toPersianDigits(item.count)})
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {/* Settings Sub-menu Card */}
      {activeGroup === 'settings' && (
        <div className="flex flex-nowrap overflow-x-auto no-scrollbar items-center gap-1.5 p-2 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          {[
            {
              id: 'payrollConstants',
              label: 'قوانین و ثوابت دستمزد',
              active: activeTab === 'payrollConstants',
              icon: <DollarSign className="w-4 h-4 shrink-0" />,
              onClick: () => onNavigate({ activeTab: 'payrollConstants' }),
            },
            {
              id: 'attendanceSettings',
              label: 'تنظیمات تردد و محاسبه حقوق',
              active: activeTab === 'attendanceSettings',
              icon: <SlidersHorizontal className="w-4 h-4 shrink-0" />,
              onClick: () => onNavigate({ activeTab: 'attendanceSettings' }),
            },
            {
              id: 'departments',
              label: 'دپارتمان‌های تولید',
              count: departmentsCount,
              active: activeTab === 'employees' && employeesSubTab === 'departments',
              icon: <Briefcase className="w-4 h-4 shrink-0" />,
              onClick: () => onNavigate({ activeTab: 'employees', employeesSubTab: 'departments' }),
            },
            {
              id: 'personnel_categories',
              label: 'دسته‌بندی‌های پرسنل',
              count: personnelCategoriesCount,
              active: activeTab === 'employees' && employeesSubTab === 'personnel_categories',
              icon: <Tag className="w-4 h-4 shrink-0" />,
              onClick: () => onNavigate({ activeTab: 'employees', employeesSubTab: 'personnel_categories' }),
            },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                item.active
                  ? 'bg-rose-600 border-rose-600 text-white shadow-sm shadow-rose-600/20'
                  : 'border-transparent text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
              {typeof item.count === 'number' && (
                <span className={`text-[10.5px] tabular-nums ${item.active ? 'text-white/85' : 'opacity-70'}`}>
                  ({toPersianDigits(item.count)})
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
