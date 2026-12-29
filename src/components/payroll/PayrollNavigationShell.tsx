/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Simplified 4-Group Navigation & 5-Step Monthly Workflow Shell for Payroll Management.
 * Purely navigational presentation layer — delegates 100% to existing PayrollManagement state
 * without modifying any payroll calculation, persistence, or data structures.
 */

import React, { useMemo, useRef, useState, useEffect } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Briefcase,
  Calendar,
  Calculator,
  ChevronLeft,
  ChevronRight,
  Clock,
  DollarSign,
  FileCheck,
  FileSpreadsheet,
  Lock,
  Receipt,
  Search,
  Settings,
  SlidersHorizontal,
  Tag,
  UserCheck,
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
  | 'shifts'
  | 'attendance_records'
  | 'calc_attendance'
  | 'excel'
  | 'annual_personnel_report';

export type PayrollCalcSubSection = 'attendance_perf' | 'payroll_calc';
export type PayrollEmployeesSubTab = 'roster' | 'departments' | 'personnel_categories';
export type PayrollConstantsSubTab = 'baseRates' | 'insured' | 'leaveBuyout' | 'taxable' | 'seniority';

export type PayrollNavGroup = 'monthly' | 'hr' | 'reports' | 'settings';

export interface PayrollNavigationShellProps {
  activeTab: PayrollActiveTab;
  payrollSubTab: PayrollSubTab;
  calcSubSection: PayrollCalcSubSection;
  employeesSubTab: PayrollEmployeesSubTab;
  constantsSubTab: PayrollConstantsSubTab;
  curMonthName: string;
  calcYear: number;
  isMonthLocked: boolean;
  perfIncompleteCount: number;
  departmentsCount: number;
  personnelCategoriesCount: number;
  personnelCount: number;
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
  shortLabel: string;
  fullLabel: string;
  hint: string;
  payrollSubTab: PayrollSubTab;
  calcSubSection?: PayrollCalcSubSection;
  icon: React.ReactNode;
}> = [
  {
    stepNo: 1,
    id: 'step_shifts',
    shortLabel: 'شیفت‌بندی',
    fullLabel: 'شیفت‌بندی پرسنل و بخش‌های تولید',
    hint: 'تخصیص شیفت و خط تولید هر پرسنل در ماه فعال',
    payrollSubTab: 'shifts',
    icon: <Calendar className="w-4 h-4 shrink-0" />,
  },
  {
    stepNo: 2,
    id: 'step_attendance',
    shortLabel: 'ثبت تردد',
    fullLabel: 'ورود و ویرایش ترددها',
    hint: 'ثبت یا ورود اکسل/دستگاه حضور و غیاب',
    payrollSubTab: 'attendance_records',
    icon: <Clock className="w-4 h-4 shrink-0" />,
  },
  {
    stepNo: 3,
    id: 'step_perf',
    shortLabel: 'بررسی کارکرد',
    fullLabel: 'عملکرد حضور و غیاب',
    hint: 'کنترل روزهای کارکرد، اضافه‌کاری و ترددهای ناقص',
    payrollSubTab: 'calc_attendance',
    calcSubSection: 'attendance_perf',
    icon: <UserCheck className="w-4 h-4 shrink-0" />,
  },
  {
    stepNo: 4,
    id: 'step_calc',
    shortLabel: 'محاسبه و قفل حقوق',
    fullLabel: 'محاسبه حقوق و دستمزد ماهانه',
    hint: 'محاسبه حقوق، کسورات، بیمه، مالیات و قفل سند ماه',
    payrollSubTab: 'calc_attendance',
    calcSubSection: 'payroll_calc',
    icon: <Calculator className="w-4 h-4 shrink-0" />,
  },
  {
    stepNo: 5,
    id: 'step_allocation',
    shortLabel: 'تسهیم کارگاه',
    fullLabel: 'تسهیم هزینه حقوق (COGS)',
    hint: 'تسهیم هزینه دستمزد روی دپارتمان‌ها و مراکز هزینه',
    payrollSubTab: 'excel',
    icon: <FileSpreadsheet className="w-4 h-4 shrink-0" />,
  },
];

const QUICK_JUMP_ITEMS: ReadonlyArray<QuickJumpItem> = [
  {
    id: 'qj-shifts',
    label: '۱. شیفت‌بندی پرسنل و خطوط تولید',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'شیفت بندی بخش تولید برنامه هفتگی shift',
    target: { activeTab: 'payroll', payrollSubTab: 'shifts' },
  },
  {
    id: 'qj-attendance',
    label: '۲. ثبت و ویرایش ترددها (حضور و غیاب)',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'تردد حضور غیاب دستگاه ورود خروج ساعت زنی attendance',
    target: { activeTab: 'payroll', payrollSubTab: 'attendance_records' },
  },
  {
    id: 'qj-perf',
    label: '۳. بررسی کارکرد و عملکرد حضور و غیاب',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'کارکرد عملکرد اضافه کاری تاخیر غیبت ناقص performance',
    target: { activeTab: 'payroll', payrollSubTab: 'calc_attendance', calcSubSection: 'attendance_perf' },
  },
  {
    id: 'qj-calc',
    label: '۴. محاسبه حقوق، فیش و قفل ماه',
    groupLabel: 'عملیات ماهانه حقوق',
    keywords: 'محاسبه حقوق دستمزد فیش بیمه مالیات عیدی قفل سند payroll',
    target: { activeTab: 'payroll', payrollSubTab: 'calc_attendance', calcSubSection: 'payroll_calc' },
  },
  {
    id: 'qj-cogs',
    label: '۵. تسهیم هزینه حقوق کارگاه (COGS)',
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
  employeesSubTab,
  constantsSubTab,
  curMonthName,
  calcYear,
  isMonthLocked,
  perfIncompleteCount,
  departmentsCount,
  personnelCategoriesCount,
  personnelCount,
  onNavigate,
}) => {
  const [jumpQuery, setJumpQuery] = useState('');
  const [jumpOpen, setJumpOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setJumpOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const activeGroup = deriveActivePayrollGroup(activeTab, payrollSubTab, employeesSubTab);

  const activeMonthlyStepIndex = useMemo(() => {
    if (activeGroup !== 'monthly') return -1;
    if (payrollSubTab === 'shifts') return 0;
    if (payrollSubTab === 'attendance_records') return 1;
    if (payrollSubTab === 'calc_attendance') {
      return calcSubSection === 'payroll_calc' ? 3 : 2;
    }
    if (payrollSubTab === 'excel') return 4;
    return 0;
  }, [activeGroup, payrollSubTab, calcSubSection]);

  const breadcrumbParts = useMemo<string[]>(() => {
    if (activeGroup === 'monthly') {
      const step = MONTHLY_STEPS[Math.max(0, activeMonthlyStepIndex)];
      return ['حقوق و دستمزد', 'عملیات ماهانه حقوق', `${toPersianDigits(step.stepNo)}. ${step.fullLabel}`];
    }
    if (activeGroup === 'hr') {
      const leaf =
        activeTab === 'contracts'
          ? 'قراردادهای پرسنلی'
          : activeTab === 'settlement'
            ? 'تسویه حساب پرسنل'
            : activeTab === 'org_chart'
              ? 'چارت سازمانی و سمت‌ها'
              : activeTab === 'allocation_board'
                ? 'تخصیص گرافیکی پرسنل'
                : 'پرونده و لیست پرسنل';
      return ['حقوق و دستمزد', 'پرسنل و امور اداری', leaf];
    }
    if (activeGroup === 'reports') {
      return ['حقوق و دستمزد', 'گزارش‌ها', 'گزارش سالانه حقوق و دستمزد پرسنل'];
    }
    const settingsLeaf =
      activeTab === 'payrollConstants'
        ? (() => {
            const subMap: Record<PayrollConstantsSubTab, string> = {
              baseRates: 'ثوابت پایه دستمزد',
              insured: 'اقلام مشمول بیمه',
              leaveBuyout: 'اقلام بازخرید مرخصی',
              taxable: 'اقلام مشمول مالیات',
              seniority: 'نرخ پایه سنوات',
            };
            return `قوانین و ثوابت دستمزد / ${subMap[constantsSubTab]}`;
          })()
        : activeTab === 'attendanceSettings'
          ? 'تنظیمات تردد و محاسبه حقوق'
          : employeesSubTab === 'departments'
            ? 'دپارتمان‌های تولید'
            : 'دسته‌بندی‌های پرسنل';
    return ['حقوق و دستمزد', 'تنظیمات و قوانین پایه', settingsLeaf];
  }, [activeGroup, activeMonthlyStepIndex, activeTab, constantsSubTab, employeesSubTab]);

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
        payrollSubTab: payrollSubTab === 'annual_personnel_report' ? 'shifts' : payrollSubTab,
      });
    } else if (group === 'hr') {
      onNavigate({ activeTab: 'employees', employeesSubTab: 'roster' });
    } else if (group === 'reports') {
      onNavigate({ activeTab: 'payroll', payrollSubTab: 'annual_personnel_report' });
    } else {
      onNavigate({ activeTab: 'payrollConstants' });
    }
  };

  const handleStepSelect = (stepIdx: number) => {
    const step = MONTHLY_STEPS[stepIdx];
    if (!step) return;
    onNavigate({
      activeTab: 'payroll',
      payrollSubTab: step.payrollSubTab,
      calcSubSection: step.calcSubSection,
    });
  };

  return (
    <div className="space-y-4">
      {/* Row 1: Primary 4-Group Navigation + Quick Section Search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-1">
        <div
          role="tablist"
          aria-label="بخش‌های اصلی حقوق و دستمزد"
          className="flex flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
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
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${
                  isActive
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {g.icon}
                <span>{g.label}</span>
              </button>
            );
          })}
        </div>

        {/* Quick Section Jump Search */}
        <div ref={searchBoxRef} className="relative w-full lg:w-72 shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={jumpQuery}
              onFocus={() => setJumpOpen(true)}
              onChange={(e) => {
                setJumpQuery(e.target.value);
                setJumpOpen(true);
              }}
              placeholder="رفتن سریع به بخش (مثلاً: بیمه، تسویه، تردد)..."
              className="w-full h-10 pr-9 pl-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-medium text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-rose-500 transition-colors"
            />
            {jumpQuery && (
              <button
                type="button"
                onClick={() => setJumpQuery('')}
                aria-label="پاک کردن جستجو"
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {jumpOpen && (
            <div className="absolute left-0 right-0 mt-1.5 z-50 max-h-80 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl divide-y divide-slate-100 dark:divide-slate-800">
              {filteredJumpItems.length === 0 ? (
                <div className="px-3.5 py-3 text-xs text-slate-500 dark:text-slate-400">
                  بخشی مطابق جستجو یافت نشد.
                </div>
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
                    className="w-full text-right px-3.5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/80 transition-colors cursor-pointer flex items-center justify-between gap-2"
                  >
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                      {item.label}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                      {item.groupLabel}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Contextual Breadcrumb + Active Context Summary (Clean Unboxed Typography) */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 border-t border-slate-200/80 dark:border-slate-800 pt-3">
        <nav aria-label="مسیر فعلی" className="flex items-center flex-wrap gap-1.5 min-w-0">
          {breadcrumbParts.map((part, idx) => (
            <React.Fragment key={`${part}-${idx}`}>
              {idx > 0 && <span aria-hidden="true" className="text-slate-400 dark:text-slate-600">/</span>}
              <span
                className={
                  idx === breadcrumbParts.length - 1
                    ? 'font-bold text-slate-900 dark:text-slate-100'
                    : 'text-slate-500 dark:text-slate-400'
                }
              >
                {part}
              </span>
            </React.Fragment>
          ))}
        </nav>

        <div className="flex items-center flex-wrap gap-3 text-[11px] tabular-nums">
          <span>
            ماه انتخابی:{' '}
            <strong className="text-slate-800 dark:text-slate-200">
              {curMonthName} {toPersianDigits(calcYear)}
            </strong>
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
          <span>
            پرسنل دوره: <strong className="text-slate-800 dark:text-slate-200">{toPersianDigits(personnelCount)} نفر</strong>
          </span>
          {isMonthLocked && (
            <>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
              <span className="inline-flex items-center gap-1 font-bold text-amber-700 dark:text-amber-300">
                <Lock className="w-3 h-3" />
                سند ماه قفل است
              </span>
            </>
          )}
          {perfIncompleteCount > 0 && activeGroup === 'monthly' && (
            <>
              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
              <span className="inline-flex items-center gap-1 font-bold text-amber-700 dark:text-amber-300">
                <AlertTriangle className="w-3 h-3" />
                {toPersianDigits(perfIncompleteCount)} پرسنل با تردد ناقص
              </span>
            </>
          )}
        </div>
      </div>

      {/* Row 3: Contextual Sub-Navigation (1 Level Only — Stepper or Flat Hub) */}
      {activeGroup === 'monthly' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 p-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
              مسیر گام‌به‌گام عملیات حقوق ماهانه —{' '}
              <span className="font-normal text-slate-500 dark:text-slate-400">
                {MONTHLY_STEPS[Math.max(0, activeMonthlyStepIndex)]?.hint}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={activeMonthlyStepIndex <= 0}
                onClick={() => handleStepSelect(activeMonthlyStepIndex - 1)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors whitespace-nowrap"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                <span>گام قبل</span>
              </button>
              <button
                type="button"
                disabled={activeMonthlyStepIndex >= MONTHLY_STEPS.length - 1}
                onClick={() => handleStepSelect(activeMonthlyStepIndex + 1)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 dark:bg-rose-600 text-white hover:bg-slate-800 dark:hover:bg-rose-500 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors whitespace-nowrap"
              >
                <span>گام بعد</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
            {MONTHLY_STEPS.map((step, idx) => {
              const isCurrent = idx === activeMonthlyStepIndex;
              const isCompleted = idx < activeMonthlyStepIndex;
              return (
                <li key={step.id}>
                  <button
                    type="button"
                    onClick={() => handleStepSelect(idx)}
                    aria-current={isCurrent ? 'step' : undefined}
                    className={`w-full text-right px-3 py-2.5 rounded-xl border transition-colors cursor-pointer flex items-center gap-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 ${
                      isCurrent
                        ? 'bg-rose-600 border-rose-600 text-white shadow-sm'
                        : isCompleted
                          ? 'bg-white dark:bg-slate-900 border-emerald-200 dark:border-emerald-800/70 text-slate-800 dark:text-slate-100 hover:border-emerald-400'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <span
                      className={`w-6 h-6 rounded-lg text-xs font-black tabular-nums flex items-center justify-center shrink-0 ${
                        isCurrent
                          ? 'bg-white/20 text-white'
                          : isCompleted
                            ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {toPersianDigits(step.stepNo)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-extrabold truncate">{step.shortLabel}</div>
                    </div>
                    <span className={isCurrent ? 'text-white/90' : 'text-slate-400 dark:text-slate-500'}>
                      {step.icon}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {activeGroup === 'hr' && (
        <div className="flex flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar items-center gap-2 pt-0.5">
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
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                item.active
                  ? 'bg-slate-900 dark:bg-rose-600 border-slate-900 dark:border-rose-600 text-white'
                  : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
              {typeof item.count === 'number' && (
                <span className="text-[11px] opacity-75 tabular-nums">({toPersianDigits(item.count)})</span>
              )}
            </button>
          ))}
        </div>
      )}

      {activeGroup === 'settings' && (
        <div className="flex flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar items-center gap-2 pt-0.5">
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
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                item.active
                  ? 'bg-slate-900 dark:bg-rose-600 border-slate-900 dark:border-rose-600 text-white'
                  : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
              {typeof item.count === 'number' && (
                <span className="text-[11px] opacity-75 tabular-nums">({toPersianDigits(item.count)})</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
