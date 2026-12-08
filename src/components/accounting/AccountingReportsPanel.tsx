/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Financial Reports Panel (Computed Strictly from Posted GL):
 * - Journal Book (دفتر روزنامه)
 * - General Ledger (دفتر کل با مانده تجمعی)
 * - 6-Column Trial Balance (تراز آزمایشی)
 * - Financial Statements (سود و زیان، ترازنامه، گردش وجوه نقد)
 * - AR/AP Counterparty Subledger & Aging (معین اشخاص و سن بدهی)
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  FileSpreadsheet,
  RefreshCw,
  BookMarked,
  Scale,
  BarChart3,
  Users,
  ScrollText,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import type { AccAccount, AccSubledger } from '../../shared/accounting';
import {
  fetchCounterpartyReport,
  fetchFinancialStatements,
  fetchGeneralLedger,
  fetchJournalBook,
  fetchTrialBalance,
} from '../../services/accountingService';
import { formatWithCommas, toPersianDigits } from '../../utils/persianUtils';
import { exportRowsToExcel } from '../../utils/tableIoUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import SearchableSelect from '../SearchableSelect';
import { ErpButton } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  subledgers: AccSubledger[];
}

type ReportTab = 'trial_balance' | 'financial_statements' | 'journal_book' | 'general_ledger' | 'counterparties';

export const AccountingReportsPanel: React.FC<Props> = ({
  activeBranchId,
  activePeriodId,
  accounts,
  subledgers,
}) => {
  const feedback = useErpFeedback();
  const [tab, setTab] = useState<ReportTab>('trial_balance');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [accountId, setAccountId] = useState('');
  const [subledgerId, setSubledgerId] = useState('');
  const [cpType, setCpType] = useState<'all' | 'customer' | 'supplier'>('all');
  const [loading, setLoading] = useState(false);

  const [tbData, setTbData] = useState<any>(null);
  const [fsData, setFsData] = useState<any>(null);
  const [jbData, setJbData] = useState<any>(null);
  const [glData, setGlData] = useState<any>(null);
  const [cpData, setCpData] = useState<any>(null);

  const accountOptions = useMemo(
    () => [
      { value: '', label: 'همه حساب‌ها' },
      ...accounts.filter((a) => a.isPostable).map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` })),
    ],
    [accounts]
  );

  const subOptions = useMemo(
    () => [
      { value: '', label: 'همه تفصیلی‌ها' },
      ...subledgers.map((s) => ({ value: s.id, label: `${s.code} — ${s.title}` })),
    ],
    [subledgers]
  );

  const loadReport = async () => {
    setLoading(true);
    try {
      if (tab === 'trial_balance') {
        setTbData(await fetchTrialBalance(activePeriodId, { dateFrom, dateTo }, activeBranchId));
      } else if (tab === 'financial_statements') {
        setFsData(await fetchFinancialStatements(activePeriodId, { dateFrom, dateTo }, activeBranchId));
      } else if (tab === 'journal_book') {
        setJbData(
          await fetchJournalBook(
            activePeriodId,
            { dateFrom, dateTo, accountId: accountId || undefined, subledgerId: subledgerId || undefined },
            activeBranchId
          )
        );
      } else if (tab === 'general_ledger') {
        setGlData(
          await fetchGeneralLedger(
            activePeriodId,
            { dateFrom, dateTo, accountId: accountId || undefined, subledgerId: subledgerId || undefined },
            activeBranchId
          )
        );
      } else if (tab === 'counterparties') {
        setCpData(
          await fetchCounterpartyReport(
            activePeriodId,
            { subledgerType: cpType, asOfDate: dateTo || undefined },
            activeBranchId
          )
        );
      }
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در بارگذاری گزارش مالی', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadReport();
  }, [tab, activeBranchId, activePeriodId]);

  const handleExport = () => {
    try {
      if (tab === 'trial_balance' && tbData?.rows?.length) {
        exportRowsToExcel(
          tbData.rows.map((r: any) => ({
            'کد حساب': r.code,
            'عنوان حساب': r.title,
            'افتتاحیه بدهکار': r.openingDebit,
            'افتتاحیه بستانکار': r.openingCredit,
            'گردش بدهکار': r.periodDebit,
            'گردش بستانکار': r.periodCredit,
            'مانده بدهکار': r.endingDebit,
            'مانده بستانکار': r.endingCredit,
          })),
          'تراز_آزمایشی',
          'trial_balance.xlsx'
        );
      } else if (tab === 'journal_book' && jbData?.rows?.length) {
        exportRowsToExcel(
          jbData.rows.map((r: any) => ({
            'شماره سند': r.voucherNo,
            'تاریخ مؤثر': r.effectiveDate,
            'کد حساب': r.accountCode,
            'عنوان حساب': r.accountTitle,
            'تفصیلی': r.subledgerTitle || '',
            'شرح': r.description,
            'بدهکار (ریال)': r.debit,
            'بستانکار (ریال)': r.credit,
          })),
          'دفتر_روزنامه',
          'journal_book.xlsx'
        );
      } else if (tab === 'counterparties' && cpData?.items?.length) {
        exportRowsToExcel(
          cpData.items.map((r: any) => ({
            'کد تفصیلی': r.code,
            'عنوان': r.title,
            'بدهکار کل': r.totalDebit,
            'بستانکار کل': r.totalCredit,
            'مانده': r.balance,
            '۰ تا ۳۰ روز': r.aging0to30,
            '۳۱ تا ۶۰ روز': r.aging31to60,
            '۶۱ تا ۹۰ روز': r.aging61to90,
            'بیش از ۹۰ روز': r.agingOver90,
          })),
          'معین_اشخاص',
          'counterparty_aging.xlsx'
        );
      } else {
        feedback.toast('داده‌ای برای خروجی اکسل در این گزارش وجود ندارد.', 'info');
      }
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در خروجی اکسل', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-2 bg-slate-50 dark:bg-slate-950/60 p-2.5 rounded-2xl border border-slate-200 dark:border-slate-800">
        {(
          [
            { id: 'trial_balance', label: 'تراز آزمایشی', icon: <Scale className="w-3.5 h-3.5" /> },
            { id: 'financial_statements', label: 'صورت‌های مالی پایه', icon: <BarChart3 className="w-3.5 h-3.5" /> },
            { id: 'journal_book', label: 'دفتر روزنامه', icon: <ScrollText className="w-3.5 h-3.5" /> },
            { id: 'general_ledger', label: 'دفتر کل و گردش حساب', icon: <BookMarked className="w-3.5 h-3.5" /> },
            { id: 'counterparties', label: 'معین اشخاص و سن بدهی', icon: <Users className="w-3.5 h-3.5" /> },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`px-3 py-2 rounded-xl text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
              tab === item.id
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end bg-white dark:bg-slate-900 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 text-xs">
        <div>
          <label className="block font-bold mb-1 text-[11px]">از تاریخ</label>
          <ShamsiDatePicker value={dateFrom} onChange={setDateFrom} placeholder="ابتدای دوره" />
        </div>
        <div>
          <label className="block font-bold mb-1 text-[11px]">تا تاریخ</label>
          <ShamsiDatePicker value={dateTo} onChange={setDateTo} placeholder="انتهای دوره" />
        </div>
        {(tab === 'journal_book' || tab === 'general_ledger') && (
          <>
            <div>
              <label className="block font-bold mb-1 text-[11px]">حساب</label>
              <SearchableSelect value={accountId} onChange={setAccountId} options={accountOptions} placeholder="همه حساب‌ها" />
            </div>
            <div>
              <label className="block font-bold mb-1 text-[11px]">تفصیلی</label>
              <SearchableSelect value={subledgerId} onChange={setSubledgerId} options={subOptions} placeholder="همه تفصیلی‌ها" />
            </div>
          </>
        )}
        {tab === 'counterparties' && (
          <div>
            <label className="block font-bold mb-1 text-[11px]">نوع طرف‌حساب</label>
            <select
              value={cpType}
              onChange={(e) => setCpType(e.target.value as any)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="all">مشتریان و تأمین‌کنندگان</option>
              <option value="customer">فقط مشتریان</option>
              <option value="supplier">فقط تأمین‌کنندگان</option>
            </select>
          </div>
        )}
        <div className="flex items-center gap-2 lg:col-span-2 justify-end">
          <ErpButton
            variant="primary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={loadReport}
          >
            بروزرسانی گزارش
          </ErpButton>
          {(tab === 'trial_balance' || tab === 'journal_book' || tab === 'counterparties') && (
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />}
              onClick={handleExport}
            >
              خروجی اکسل
            </ErpButton>
          )}
        </div>
      </div>

      {/* Trial Balance */}
      {tab === 'trial_balance' && tbData && (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 text-xs">
            <span className="font-bold">تراز آزمایشی ۶ ستونی (مبنای محاسبه: اسناد قطعی و برگشتی دفترکل)</span>
            {tbData.isBalanced ? (
              <span className="inline-flex items-center gap-1 text-emerald-600 font-black">
                <CheckCircle2 className="w-4 h-4" /> تراز آزمایشی کاملاً متوازن است
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-rose-600 font-black">
                <AlertTriangle className="w-4 h-4" /> عدم توازن در تراز آزمایشی
              </span>
            )}
          </div>
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 text-right">کد</th>
                  <th className="py-2.5 px-3 text-right">عنوان حساب</th>
                  <th className="py-2.5 px-3 text-left">افتتاحیه بد</th>
                  <th className="py-2.5 px-3 text-left">افتتاحیه بس</th>
                  <th className="py-2.5 px-3 text-left">گردش دوره بد</th>
                  <th className="py-2.5 px-3 text-left">گردش دوره بس</th>
                  <th className="py-2.5 px-3 text-left">مانده بد</th>
                  <th className="py-2.5 px-3 text-left">مانده بس</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {tbData.rows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-400">
                      هنوز سند قطعی‌شده‌ای در این بازه ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  tbData.rows.map((r: any) => (
                    <tr key={r.accountId}>
                      <td className="py-2 px-3 font-mono font-bold text-indigo-600 dark:text-indigo-300">{toPersianDigits(r.code)}</td>
                      <td className="py-2 px-3 font-bold">{r.title}</td>
                      <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(r.openingDebit))}</td>
                      <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(r.openingCredit))}</td>
                      <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(r.periodDebit))}</td>
                      <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(r.periodCredit))}</td>
                      <td className="py-2 px-3 text-left font-mono font-bold text-sky-700 dark:text-sky-300">{toPersianDigits(formatWithCommas(r.endingDebit))}</td>
                      <td className="py-2 px-3 text-left font-mono font-bold text-amber-700 dark:text-amber-300">{toPersianDigits(formatWithCommas(r.endingCredit))}</td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot className="bg-slate-100 dark:bg-slate-800/80 font-black">
                <tr>
                  <td colSpan={2} className="py-2.5 px-3">جمع کل (ریال)</td>
                  <td className="py-2.5 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(tbData.totals.openingDebit))}</td>
                  <td className="py-2.5 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(tbData.totals.openingCredit))}</td>
                  <td className="py-2.5 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(tbData.totals.periodDebit))}</td>
                  <td className="py-2.5 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(tbData.totals.periodCredit))}</td>
                  <td className="py-2.5 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(tbData.totals.endingDebit))}</td>
                  <td className="py-2.5 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(tbData.totals.endingCredit))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* Financial Statements */}
      {tab === 'financial_statements' && fsData && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
          {/* P&L */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
            <h4 className="font-black text-sm text-indigo-700 dark:text-indigo-300 border-b border-slate-200 dark:border-slate-800 pb-2">
              صورت سود و زیان (ریال)
            </h4>
            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span>درآمد خالص فروش</span>
                <span className="font-mono font-bold">{toPersianDigits(formatWithCommas(fsData.incomeStatement.netRevenue))}</span>
              </div>
              <div className="flex justify-between text-rose-600">
                <span>کسر: بهای تمام‌شده (COGS)</span>
                <span className="font-mono font-bold">({toPersianDigits(formatWithCommas(fsData.incomeStatement.totalCogs))})</span>
              </div>
              <div className="flex justify-between font-black border-t border-slate-200 dark:border-slate-800 pt-1.5">
                <span>سود ناخالص</span>
                <span className="font-mono">{toPersianDigits(formatWithCommas(fsData.incomeStatement.grossProfit))}</span>
              </div>
              <div className="flex justify-between text-rose-600">
                <span>کسر: هزینه‌های عملیاتی، اداری و مالی</span>
                <span className="font-mono font-bold">({toPersianDigits(formatWithCommas(fsData.incomeStatement.totalExpenses))})</span>
              </div>
              <div className="flex justify-between text-sm font-black border-t-2 border-slate-300 dark:border-slate-700 pt-2 text-emerald-700 dark:text-emerald-300">
                <span>سود (زیان) خالص دوره</span>
                <span className="font-mono">{toPersianDigits(formatWithCommas(fsData.incomeStatement.netIncome))}</span>
              </div>
            </div>
          </div>

          {/* Balance Sheet */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <h4 className="font-black text-sm text-indigo-700 dark:text-indigo-300">ترازنامه (ریال)</h4>
              <span className={`text-[10.5px] font-black ${fsData.balanceSheet.isBalanced ? 'text-emerald-600' : 'text-rose-600'}`}>
                {fsData.balanceSheet.isBalanced ? 'تراز' : 'نامتوازن'}
              </span>
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between font-black">
                <span>جمع کل دارایی‌ها</span>
                <span className="font-mono text-sky-700 dark:text-sky-300">{toPersianDigits(formatWithCommas(fsData.balanceSheet.totalAssets))}</span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-200 dark:border-slate-800">
                <span>جمع بدهی‌ها</span>
                <span className="font-mono font-bold">{toPersianDigits(formatWithCommas(fsData.balanceSheet.totalLiabilities))}</span>
              </div>
              <div className="flex justify-between">
                <span>حقوق صاحبان سهام (پیش از سود دوره)</span>
                <span className="font-mono font-bold">{toPersianDigits(formatWithCommas(fsData.balanceSheet.totalEquityBeforeCurrentIncome))}</span>
              </div>
              <div className="flex justify-between">
                <span>سود (زیان) خالص دوره جاری</span>
                <span className="font-mono font-bold">{toPersianDigits(formatWithCommas(fsData.balanceSheet.currentPeriodNetIncome))}</span>
              </div>
              <div className="flex justify-between text-sm font-black border-t-2 border-slate-300 dark:border-slate-700 pt-2">
                <span>جمع بدهی‌ها و حقوق صاحبان سهام</span>
                <span className="font-mono">{toPersianDigits(formatWithCommas(fsData.balanceSheet.totalLiabilitiesAndEquity))}</span>
              </div>
            </div>
          </div>

          {/* Cash Flow */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
            <h4 className="font-black text-sm text-indigo-700 dark:text-indigo-300 border-b border-slate-200 dark:border-slate-800 pb-2">
              گردش وجوه نقد (از دفترکل نقد و بانک)
            </h4>
            <div className="space-y-1.5">
              <div className="flex justify-between">
                <span>مانده نقد و بانک ابتدای دوره</span>
                <span className="font-mono font-bold">{toPersianDigits(formatWithCommas(fsData.cashFlow.openingCash))}</span>
              </div>
              <div className="flex justify-between text-emerald-600">
                <span>ورود نقد عملیاتی</span>
                <span className="font-mono font-bold">{toPersianDigits(formatWithCommas(fsData.cashFlow.operatingInflow))}</span>
              </div>
              <div className="flex justify-between text-rose-600">
                <span>خروج نقد عملیاتی</span>
                <span className="font-mono font-bold">({toPersianDigits(formatWithCommas(fsData.cashFlow.operatingOutflow))})</span>
              </div>
              <div className="flex justify-between">
                <span>خالص فعالیت‌های سرمایه‌گذاری</span>
                <span className="font-mono font-bold">{toPersianDigits(formatWithCommas(fsData.cashFlow.investingNet))}</span>
              </div>
              <div className="flex justify-between">
                <span>خالص فعالیت‌های تأمین مالی</span>
                <span className="font-mono font-bold">{toPersianDigits(formatWithCommas(fsData.cashFlow.financingNet))}</span>
              </div>
              <div className="flex justify-between text-sm font-black border-t-2 border-slate-300 dark:border-slate-700 pt-2 text-indigo-700 dark:text-indigo-300">
                <span>مانده نقد و بانک پایان دوره</span>
                <span className="font-mono">{toPersianDigits(formatWithCommas(fsData.cashFlow.endingCash))}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Journal Book */}
      {tab === 'journal_book' && jbData && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3 text-right">سند</th>
                <th className="py-2.5 px-3 text-center">تاریخ</th>
                <th className="py-2.5 px-3 text-right">حساب</th>
                <th className="py-2.5 px-3 text-right">تفصیلی</th>
                <th className="py-2.5 px-3 text-right">شرح</th>
                <th className="py-2.5 px-3 text-left">بدهکار (ریال)</th>
                <th className="py-2.5 px-3 text-left">بستانکار (ریال)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {jbData.rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">ردیفی در دفتر روزنامه یافت نشد.</td>
                </tr>
              ) : (
                jbData.rows.map((r: any, i: number) => (
                  <tr key={i}>
                    <td className="py-2 px-3 font-mono font-bold">#{toPersianDigits(r.voucherNo)}</td>
                    <td className="py-2 px-3 text-center font-mono">{toPersianDigits(r.effectiveDate)}</td>
                    <td className="py-2 px-3 font-bold">{toPersianDigits(r.accountCode)} — {r.accountTitle}</td>
                    <td className="py-2 px-3 text-slate-500">{r.subledgerTitle || '—'}</td>
                    <td className="py-2 px-3">{r.description}</td>
                    <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(r.debit))}</td>
                    <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(r.credit))}</td>
                  </tr>
                ))
              )}
            </tbody>
            <tfoot className="bg-slate-100 dark:bg-slate-800/80 font-black">
              <tr>
                <td colSpan={5} className="py-2.5 px-3">جمع کل دفتر روزنامه (ریال)</td>
                <td className="py-2.5 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(jbData.totalDebit))}</td>
                <td className="py-2.5 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(jbData.totalCredit))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {/* General Ledger */}
      {tab === 'general_ledger' && glData && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3 text-right">سند</th>
                <th className="py-2.5 px-3 text-center">تاریخ</th>
                <th className="py-2.5 px-3 text-right">حساب / تفصیلی</th>
                <th className="py-2.5 px-3 text-right">شرح</th>
                <th className="py-2.5 px-3 text-left">بدهکار</th>
                <th className="py-2.5 px-3 text-left">بستانکار</th>
                <th className="py-2.5 px-3 text-left">مانده تجمعی (ریال)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {glData.entries.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">گردشی برای این حساب یافت نشد.</td>
                </tr>
              ) : (
                glData.entries.map((e: any, i: number) => (
                  <tr key={i}>
                    <td className="py-2 px-3 font-mono font-bold">#{toPersianDigits(e.voucherNo)}</td>
                    <td className="py-2 px-3 text-center font-mono">{toPersianDigits(e.effectiveDate)}</td>
                    <td className="py-2 px-3">
                      <div className="font-bold">{toPersianDigits(e.accountCode)} — {e.accountTitle}</div>
                      {e.subledgerTitle && <div className="text-[10.5px] text-slate-500">{e.subledgerTitle}</div>}
                    </td>
                    <td className="py-2 px-3">{e.description}</td>
                    <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(e.debit))}</td>
                    <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(e.credit))}</td>
                    <td className="py-2 px-3 text-left font-mono font-bold">
                      {toPersianDigits(formatWithCommas(e.runningBalance))}{' '}
                      <span className="text-[10px] text-slate-500">
                        {e.runningNature === 'debit' ? 'بد' : e.runningNature === 'credit' ? 'بس' : '—'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Counterparties & Aging */}
      {tab === 'counterparties' && cpData && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-white dark:bg-slate-900">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-3 text-right">تفصیلی طرف‌حساب</th>
                <th className="py-2.5 px-3 text-left">جمع بدهکار</th>
                <th className="py-2.5 px-3 text-left">جمع بستانکار</th>
                <th className="py-2.5 px-3 text-left">مانده نهایی (ریال)</th>
                <th className="py-2.5 px-3 text-left">۰ تا ۳۰ روز</th>
                <th className="py-2.5 px-3 text-left">۳۱ تا ۶۰ روز</th>
                <th className="py-2.5 px-3 text-left">۶۱ تا ۹۰ روز</th>
                <th className="py-2.5 px-3 text-left">بیش از ۹۰ روز</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {cpData.items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">گردش تفصیلی مشتری یا تأمین‌کننده‌ای ثبت نشده است.</td>
                </tr>
              ) : (
                cpData.items.map((c: any) => (
                  <tr key={c.subledgerId}>
                    <td className="py-2 px-3 font-bold">
                      {toPersianDigits(c.code)} — {c.title}
                    </td>
                    <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(c.totalDebit))}</td>
                    <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(c.totalCredit))}</td>
                    <td className="py-2 px-3 text-left font-mono font-black">
                      {toPersianDigits(formatWithCommas(c.balance))}{' '}
                      <span className="text-[10px] text-slate-500">
                        {c.balanceNature === 'debit' ? 'بد' : c.balanceNature === 'credit' ? 'بس' : ''}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(c.aging0to30))}</td>
                    <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(c.aging31to60))}</td>
                    <td className="py-2 px-3 text-left font-mono">{toPersianDigits(formatWithCommas(c.aging61to90))}</td>
                    <td className="py-2 px-3 text-left font-mono text-rose-600">{toPersianDigits(formatWithCommas(c.agingOver90))}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
