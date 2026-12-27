/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Counterparty / Customer Account Review («مرور حساب مشتریان و طرف‌حساب‌ها»)
 * inside Sepidar POS Management («اسناد و گردش‌ها»).
 * Shows total debit, total credit, and closing balance per customer/counterparty
 * in exact Rial parity with «صورت‌حساب مشتری».
 * Double-clicking any row opens that counterparty's full ledger in «صورت‌حساب مشتری».
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpDown,
  ArrowUpRight,
  Download,
  ExternalLink,
  MousePointerClick,
  Phone,
  Printer,
  RefreshCw,
  Scale,
  Users,
} from 'lucide-react';
import {
  matchesSepidarSearchQuery,
  type SepidarAccountReviewReport,
  type SepidarAccountReviewRow,
} from '../../shared/sepidarPos';
import {
  fetchSepidarAccountReviewApi,
  type SepidarDateFilterParams,
} from '../../services/sepidarPosService';
import { ErpButton, UnifiedSearchInput } from '../ui/UnifiedErpUi';
import { SepidarPaginationBar } from './SepidarPaginationBar';

export interface SepidarAccountReviewViewProps {
  branchId: string;
  dateFilter: SepidarDateFilterParams & { label?: string };
  onOpenCustomerStatement: (partySourceId?: string | null, partyName?: string | null) => void;
  onNotify: (text: string, tone?: 'success' | 'error') => void;
}

type BalanceFilterMode = 'active' | 'non_zero' | 'debit' | 'credit' | 'settled' | 'all';
type SortField = 'absBalance' | 'debit' | 'credit' | 'signedBalance' | 'name' | 'docCount' | 'lastDocDate';
type SortDirection = 'asc' | 'desc';

function fmtRialNum(amount: number): string {
  const n = Number(amount || 0);
  return Math.round(n).toLocaleString('fa-IR');
}

function fmtRial(amount: number): string {
  return `${fmtRialNum(amount)} ریال`;
}

function balanceSideShortFa(side: 'debit' | 'credit' | 'settled'): string {
  if (side === 'debit') return 'بد';
  if (side === 'credit') return 'بس';
  return 'تسویه';
}

function balanceSideFullFa(side: 'debit' | 'credit' | 'settled'): string {
  if (side === 'debit') return 'بدهکار (طلب ما)';
  if (side === 'credit') return 'بستانکار (بدهی ما)';
  return 'تسویه';
}

function downloadWorkbook(wb: XLSX.WorkBook, filename: string) {
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([out], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}

function formatDocBreakdown(row: SepidarAccountReviewRow): string {
  const parts: string[] = [];
  if (row.invoiceCount > 0) parts.push(`فروش: ${row.invoiceCount.toLocaleString('fa-IR')}`);
  if (row.returnCount > 0) parts.push(`برگشت فروش: ${row.returnCount.toLocaleString('fa-IR')}`);
  if (row.purchaseCount > 0) parts.push(`خرید: ${row.purchaseCount.toLocaleString('fa-IR')}`);
  if (row.purchaseReturnCount > 0) parts.push(`برگشت خرید: ${row.purchaseReturnCount.toLocaleString('fa-IR')}`);
  if (row.receiptCount > 0) parts.push(`دریافت: ${row.receiptCount.toLocaleString('fa-IR')}`);
  if (row.paymentCount > 0) parts.push(`پرداخت: ${row.paymentCount.toLocaleString('fa-IR')}`);
  if ((row.offsettingCount || 0) > 0) parts.push(`تهاتر: ${(row.offsettingCount || 0).toLocaleString('fa-IR')}`);
  if (row.cancelledCount > 0) parts.push(`باطل: ${row.cancelledCount.toLocaleString('fa-IR')}`);
  return parts.join(' · ');
}

export const SepidarAccountReviewView: React.FC<SepidarAccountReviewViewProps> = ({
  branchId,
  dateFilter,
  onOpenCustomerStatement,
  onNotify,
}) => {
  const [report, setReport] = useState<SepidarAccountReviewReport | null>(null);
  const [loading, setLoading] = useState(false);

  const [searchText, setSearchText] = useState('');
  const [balanceFilter, setBalanceFilter] = useState<BalanceFilterMode>('active');
  const [sortField, setSortField] = useState<SortField>('absBalance');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  // Monotonic sequence guard against out-of-order responses when branch/date changes rapidly
  const requestSeqRef = useRef(0);

  const loadReport = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const res = await fetchSepidarAccountReviewApi({
        branchId,
        dateFrom: dateFilter.dateFrom,
        dateTo: dateFilter.dateTo,
        jalaliDate: dateFilter.jalaliDate,
      });
      if (seq !== requestSeqRef.current) return;
      setReport(res.report);
    } catch (err: any) {
      if (seq !== requestSeqRef.current) return;
      onNotify(err?.message || 'خطا در تهیه گزارش مرور حساب مشتریان و طرف‌حساب‌ها', 'error');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [branchId, dateFilter.dateFrom, dateFilter.dateTo, dateFilter.jalaliDate, onNotify]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  useEffect(() => {
    setPage(1);
  }, [branchId, dateFilter.dateFrom, dateFilter.dateTo, dateFilter.jalaliDate, searchText, balanceFilter, sortField, sortDir, pageSize]);

  const handleToggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortField(field);
      setSortDir(field === 'name' ? 'asc' : 'desc');
    }
  };

  // Counts for quick filter tabs (before search/filter applied)
  const filterCounts = useMemo(() => {
    const rows = report?.rows || [];
    let active = 0;
    let nonZero = 0;
    let debit = 0;
    let credit = 0;
    let settled = 0;
    for (const r of rows) {
      const isActive = r.docCount > 0 || r.totalDebitRial > 0 || r.totalCreditRial > 0;
      if (isActive) active += 1;
      if (r.closingBalanceRial !== 0) nonZero += 1;
      if (r.balanceSide === 'debit') debit += 1;
      else if (r.balanceSide === 'credit') credit += 1;
      else if (isActive) settled += 1;
    }
    return {
      all: rows.length,
      active,
      nonZero,
      debit,
      credit,
      settled,
    };
  }, [report]);

  const filteredRows = useMemo(() => {
    const rows = report?.rows || [];
    const filtered = rows.filter((row) => {
      const isActive = row.docCount > 0 || row.totalDebitRial > 0 || row.totalCreditRial > 0;
      if (balanceFilter === 'active' && !isActive) return false;
      if (balanceFilter === 'non_zero' && row.closingBalanceRial === 0) return false;
      if (balanceFilter === 'debit' && row.balanceSide !== 'debit') return false;
      if (balanceFilter === 'credit' && row.balanceSide !== 'credit') return false;
      if (balanceFilter === 'settled' && !(isActive && row.balanceSide === 'settled')) return false;

      if (searchText.trim()) {
        const matched = matchesSepidarSearchQuery(
          searchText,
          [
            row.name,
            row.partyCode,
            row.partySourceId,
            row.phone,
            row.lastJalaliDate,
            row.lastDocDate,
            balanceSideFullFa(row.balanceSide),
          ],
          [
            row.totalDebitRial,
            row.totalCreditRial,
            Math.abs(row.closingBalanceRial),
            row.closingBalanceRial,
          ]
        );
        if (!matched) return false;
      }
      return true;
    });

    const dirMul = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case 'absBalance':
          cmp = Math.abs(a.closingBalanceRial) - Math.abs(b.closingBalanceRial);
          if (cmp === 0) cmp = (a.totalDebitRial + a.totalCreditRial) - (b.totalDebitRial + b.totalCreditRial);
          break;
        case 'debit':
          cmp = a.totalDebitRial - b.totalDebitRial;
          break;
        case 'credit':
          cmp = a.totalCreditRial - b.totalCreditRial;
          break;
        case 'signedBalance':
          cmp = a.closingBalanceRial - b.closingBalanceRial;
          break;
        case 'docCount':
          cmp = a.docCount - b.docCount;
          break;
        case 'lastDocDate':
          cmp = (a.lastDocDate || '').localeCompare(b.lastDocDate || '');
          break;
        case 'name':
          cmp = a.name.localeCompare(b.name, 'fa');
          break;
      }
      if (cmp !== 0) return cmp * dirMul;
      return a.name.localeCompare(b.name, 'fa');
    });
  }, [report, balanceFilter, searchText, sortField, sortDir]);

  // Totals calculated over currently filtered rows so KPI cards & footer match 100%
  const filteredTotals = useMemo(() => {
    let totalDebitRial = 0;
    let totalCreditRial = 0;
    let totalDebitBalancesSumRial = 0;
    let totalCreditBalancesSumRial = 0;
    let debitCount = 0;
    let creditCount = 0;
    let settledCount = 0;
    let totalDocsCount = 0;

    for (const r of filteredRows) {
      totalDebitRial += r.totalDebitRial;
      totalCreditRial += r.totalCreditRial;
      totalDocsCount += r.docCount;
      if (r.balanceSide === 'debit') {
        debitCount += 1;
        totalDebitBalancesSumRial += r.closingBalanceRial;
      } else if (r.balanceSide === 'credit') {
        creditCount += 1;
        totalCreditBalancesSumRial += Math.abs(r.closingBalanceRial);
      } else {
        settledCount += 1;
      }
    }

    const netBalanceRial = Math.round(totalDebitRial - totalCreditRial);
    const netBalanceSide: 'debit' | 'credit' | 'settled' =
      netBalanceRial > 0 ? 'debit' : netBalanceRial < 0 ? 'credit' : 'settled';

    return {
      count: filteredRows.length,
      totalDebitRial: Math.round(totalDebitRial),
      totalCreditRial: Math.round(totalCreditRial),
      netBalanceRial,
      netBalanceSide,
      totalDebitBalancesSumRial: Math.round(totalDebitBalancesSumRial),
      totalCreditBalancesSumRial: Math.round(totalCreditBalancesSumRial),
      debitCount,
      creditCount,
      settledCount,
      totalDocsCount,
    };
  }, [filteredRows]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const paginatedRows = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, currentPage, pageSize]);

  const handleExportExcel = () => {
    if (!report || filteredRows.length === 0) {
      onNotify('ردیفی برای خروجی اکسل وجود ندارد.', 'error');
      return;
    }

    const sheetRows = filteredRows.map((row, idx) => ({
      'ردیف': idx + 1,
      'نام مشتری / طرف‌حساب': row.name,
      'کد طرف‌حساب': row.partyCode || '',
      'مرجع سپیدار': row.partySourceId || '',
      'شماره تماس': row.phone || '',
      'جمع بدهکار (ریال)': Math.round(row.totalDebitRial),
      'جمع بستانکار (ریال)': Math.round(row.totalCreditRial),
      'مانده بدهکار (ریال)': row.closingBalanceRial > 0 ? Math.round(row.closingBalanceRial) : 0,
      'مانده بستانکار (ریال)': row.closingBalanceRial < 0 ? Math.round(Math.abs(row.closingBalanceRial)) : 0,
      'مانده خالص (ریال)': Math.round(row.closingBalanceRial),
      'تشخیص مانده': balanceSideShortFa(row.balanceSide),
      'تعداد کل اسناد': row.docCount,
      'فروش': row.invoiceCount,
      'برگشت فروش': row.returnCount,
      'خرید': row.purchaseCount,
      'برگشت خرید': row.purchaseReturnCount,
      'دریافت': row.receiptCount,
      'پرداخت': row.paymentCount,
      'تهاتر': row.offsettingCount || 0,
      'آخرین تاریخ سند': row.lastJalaliDate || row.lastDocDate || '',
    }));

    sheetRows.push({
      'ردیف': filteredRows.length + 1,
      'نام مشتری / طرف‌حساب': 'جمع کل مرور حساب',
      'کد طرف‌حساب': '',
      'مرجع سپیدار': '',
      'شماره تماس': '',
      'جمع بدهکار (ریال)': filteredTotals.totalDebitRial,
      'جمع بستانکار (ریال)': filteredTotals.totalCreditRial,
      'مانده بدهکار (ریال)': filteredTotals.totalDebitBalancesSumRial,
      'مانده بستانکار (ریال)': filteredTotals.totalCreditBalancesSumRial,
      'مانده خالص (ریال)': filteredTotals.netBalanceRial,
      'تشخیص مانده': balanceSideShortFa(filteredTotals.netBalanceSide),
      'تعداد کل اسناد': filteredTotals.totalDocsCount,
      'فروش': filteredRows.reduce((s, r) => s + r.invoiceCount, 0),
      'برگشت فروش': filteredRows.reduce((s, r) => s + r.returnCount, 0),
      'خرید': filteredRows.reduce((s, r) => s + r.purchaseCount, 0),
      'برگشت خرید': filteredRows.reduce((s, r) => s + r.purchaseReturnCount, 0),
      'دریافت': filteredRows.reduce((s, r) => s + r.receiptCount, 0),
      'پرداخت': filteredRows.reduce((s, r) => s + r.paymentCount, 0),
      'تهاتر': filteredRows.reduce((s, r) => s + (r.offsettingCount || 0), 0),
      'آخرین تاریخ سند': '',
    });

    const ws = XLSX.utils.json_to_sheet(sheetRows);
    ws['!views'] = [{ RTL: true }];
    ws['!cols'] = [
      { wch: 7 },
      { wch: 30 },
      { wch: 14 },
      { wch: 14 },
      { wch: 16 },
      { wch: 20 },
      { wch: 20 },
      { wch: 20 },
      { wch: 20 },
      { wch: 20 },
      { wch: 12 },
      { wch: 13 },
      { wch: 9 },
      { wch: 11 },
      { wch: 9 },
      { wch: 11 },
      { wch: 9 },
      { wch: 9 },
      { wch: 9 },
      { wch: 16 },
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'مرور حساب');

    const dateTag = dateFilter.jalaliDate || dateFilter.dateFrom || new Date().toISOString().slice(0, 10);
    const safeBranch = (report.branchName || branchId || 'branch').replace(/[\\/:*?"<>|]/g, '-');
    downloadWorkbook(wb, `مرور-حساب-${safeBranch}-${dateTag}.xlsx`);
    onNotify(`فایل اکسل مرور حساب با ${filteredRows.length.toLocaleString('fa-IR')} طرف‌حساب ذخیره شد.`);
  };

  const handlePrint = () => {
    window.print();
  };

  const renderSortIndicator = (field: SortField) => {
    if (sortField !== field) {
      return <ArrowUpDown className="w-3 h-3 opacity-35 inline-block mr-1" />;
    }
    return (
      <span className="inline-block mr-1 text-cyan-600 dark:text-cyan-400 font-black">
        {sortDir === 'desc' ? '↓' : '↑'}
      </span>
    );
  };

  const filterChips: { id: BalanceFilterMode; label: string; count: number; tone?: string }[] = [
    { id: 'active', label: 'دارای گردش', count: filterCounts.active },
    { id: 'non_zero', label: 'دارای مانده', count: filterCounts.nonZero },
    { id: 'debit', label: 'بدهکار (طلب ما)', count: filterCounts.debit, tone: 'rose' },
    { id: 'credit', label: 'بستانکار (بدهی ما)', count: filterCounts.credit, tone: 'emerald' },
    { id: 'settled', label: 'تسویه‌شده', count: filterCounts.settled },
    { id: 'all', label: 'همه طرف‌حساب‌ها', count: filterCounts.all },
  ];

  return (
    <div className="space-y-4">
      {/* Print-only Header */}
      <div className="hidden print:block border-b-2 border-slate-800 pb-3 mb-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-black text-slate-900">
              گزارش مرور حساب مشتریان و طرف‌حساب‌ها (تراز آزمایشی اشخاص)
            </h2>
            <div className="text-xs text-slate-600 mt-1">
              شعبه: {report?.branchName || branchId}
              {dateFilter.label ? ` — بازه فیلتر: ${dateFilter.label}` : ''}
            </div>
          </div>
          <div className="text-left text-xs text-slate-600">
            <div>تعداد طرف‌حساب: {filteredTotals.count.toLocaleString('fa-IR')}</div>
            <div>واحد مبالغ: ریال</div>
          </div>
        </div>
      </div>

      {/* Top Controls & Filter Bar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3.5 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-cyan-50 dark:bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 flex items-center justify-center shrink-0">
              <Scale className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
                مرور حساب مشتریان و طرف‌حساب‌ها
              </h3>
              <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                {report?.branchName && <span>شعبه: {report.branchName}</span>}
                {dateFilter.label && (
                  <span className="font-bold text-cyan-700 dark:text-cyan-400">
                    بازه فعال: {dateFilter.label}
                  </span>
                )}
                <span>مبالغ کاملاً به ریال و منطبق با صورت‌حساب مشتری</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ErpButton
              size="sm"
              variant="secondary"
              disabled={loading}
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onClick={loadReport}
            >
              بروزرسانی
            </ErpButton>
            <ErpButton
              size="sm"
              variant="primary"
              disabled={loading || filteredRows.length === 0}
              icon={<Download className="w-3.5 h-3.5" />}
              onClick={handleExportExcel}
            >
              اکسل مرور حساب
            </ErpButton>
            <ErpButton
              size="sm"
              variant="secondary"
              disabled={loading || filteredRows.length === 0}
              icon={<Printer className="w-3.5 h-3.5" />}
              onClick={handlePrint}
            >
              چاپ
            </ErpButton>
          </div>
        </div>

        {/* Search + Sort Row */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex-1 min-w-[240px]">
            <UnifiedSearchInput
              value={searchText}
              onChange={setSearchText}
              placeholder="جستجوی نام مشتری / طرف‌حساب، کد، شماره تماس، مرجع سپیدار یا مبلغ (ریال)..."
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="text-[11px] font-bold text-slate-500 dark:text-slate-400">مرتب‌سازی:</label>
            <select
              value={sortField}
              onChange={(e) => setSortField(e.target.value as SortField)}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 outline-none focus:border-cyan-500"
            >
              <option value="absBalance">بیشترین مانده حساب</option>
              <option value="debit">جمع بدهکار</option>
              <option value="credit">جمع بستانکار</option>
              <option value="signedBalance">مانده علامت‌دار (بدهکار به بستانکار)</option>
              <option value="docCount">تعداد اسناد</option>
              <option value="lastDocDate">آخرین تاریخ گردش</option>
              <option value="name">نام طرف‌حساب (الفبا)</option>
            </select>
            <button
              type="button"
              onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:border-cyan-400 text-xs font-bold text-slate-700 dark:text-slate-200 transition cursor-pointer"
              title="تغییر جهت مرتب‌سازی"
            >
              {sortDir === 'desc' ? 'نزولی ↓' : 'صعودی ↑'}
            </button>
          </div>
        </div>

        {/* Balance Filter Segment Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {filterChips.map((chip) => {
            const active = balanceFilter === chip.id;
            const activeStyle =
              chip.tone === 'rose'
                ? 'bg-rose-600 text-white border-rose-600'
                : chip.tone === 'emerald'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-slate-900 dark:bg-cyan-600 text-white border-slate-900 dark:border-cyan-600';
            return (
              <button
                key={chip.id}
                type="button"
                onClick={() => setBalanceFilter(chip.id)}
                className={`px-3 py-1.5 rounded-xl border text-xs font-bold transition cursor-pointer inline-flex items-center gap-1.5 ${
                  active
                    ? activeStyle
                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-600'
                }`}
              >
                <span>{chip.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {chip.count.toLocaleString('fa-IR')}
                </span>
              </button>
            );
          })}
        </div>

        {/* Double-click & Accounting Rule Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800 pt-2.5 text-[11px] text-slate-500 dark:text-slate-400">
          <div className="inline-flex items-center gap-1.5 font-bold text-cyan-700 dark:text-cyan-400">
            <MousePointerClick className="w-3.5 h-3.5 shrink-0" />
            <span>
              برای مشاهده ریز اسناد و گردش کامل هر مشتری یا طرف‌حساب، روی ردیف آن <strong>دو بار کلیک کنید</strong> تا مستقیم در «صورت‌حساب مشتری» باز شود.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              <strong className="text-rose-600 dark:text-rose-400">بد:</strong> فروش، برگشت خرید، پرداخت
            </span>
            <span>
              <strong className="text-emerald-600 dark:text-emerald-400">بس:</strong> دریافت، خرید، برگشت فروش
            </span>
          </div>
        </div>
      </div>

      {/* Unassigned Receipts / Payments Notice */}
      {report &&
        ((report.summary.unassignedReceiptsCount || 0) > 0 ||
          (report.summary.unassignedPaymentsCount || 0) > 0) && (
          <div className="rounded-2xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/90 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5 print:hidden">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1 leading-6">
              <div className="font-black">
                اسناد دریافت/پرداخت بدون طرف‌حساب مشخص در این بازه شناسایی شد:
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
                {(report.summary.unassignedReceiptsCount || 0) > 0 && (
                  <span>
                    دریافت‌های بدون طرف‌حساب:{' '}
                    <strong className="font-mono">
                      {(report.summary.unassignedReceiptsCount || 0).toLocaleString('fa-IR')} سند
                    </strong>{' '}
                    (جمع <strong className="font-mono">{fmtRial(report.summary.unassignedReceiptsRial || 0)}</strong>)
                  </span>
                )}
                {(report.summary.unassignedPaymentsCount || 0) > 0 && (
                  <span>
                    پرداخت‌های بدون طرف‌حساب:{' '}
                    <strong className="font-mono">
                      {(report.summary.unassignedPaymentsCount || 0).toLocaleString('fa-IR')} سند
                    </strong>{' '}
                    (جمع <strong className="font-mono">{fmtRial(report.summary.unassignedPaymentsRial || 0)}</strong>)
                  </span>
                )}
              </div>
              <div className="text-[11px] text-amber-800/90 dark:text-amber-300/90">
                اگر بخشی از این دریافت‌ها یا پرداخت‌ها در سپیدار از طریق «تسویه طرف‌حساب» به مشتری متصل هستند، سرویس ویندوز سپیدار را بروزرسانی و یک‌بار «بازخوانی کامل (همگام‌سازی مجدد)» اجرا کنید تا ارتباط تسویه آن‌ها وارد سیستم شود.
              </div>
            </div>
          </div>
        )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {/* Total Debit */}
        <div className="rounded-2xl border border-rose-200/70 dark:border-rose-500/25 bg-white dark:bg-slate-900 p-4 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs font-bold text-rose-700 dark:text-rose-400">
            <span className="truncate">جمع کل بدهکار (ریال)</span>
            <ArrowUpRight className="w-4 h-4 shrink-0" />
          </div>
          <div className="flex flex-wrap items-baseline gap-1 min-w-0">
            <span dir="ltr" className="text-sm sm:text-base font-black font-mono tabular-nums break-words text-slate-900 dark:text-white">
              {fmtRialNum(filteredTotals.totalDebitRial)}
            </span>
            <span className="text-[11px] font-sans font-bold text-slate-400 shrink-0">ریال</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
            تعداد حساب‌های بدهکار (طلب ما):{' '}
            <strong dir="ltr" className="text-rose-600 dark:text-rose-400 font-mono tabular-nums inline-block">
              {filteredTotals.debitCount.toLocaleString('fa-IR')}
            </strong>
          </div>
        </div>

        {/* Total Credit */}
        <div className="rounded-2xl border border-emerald-200/70 dark:border-emerald-500/25 bg-white dark:bg-slate-900 p-4 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-400">
            <span className="truncate">جمع کل بستانکار (ریال)</span>
            <ArrowDownLeft className="w-4 h-4 shrink-0" />
          </div>
          <div className="flex flex-wrap items-baseline gap-1 min-w-0">
            <span dir="ltr" className="text-sm sm:text-base font-black font-mono tabular-nums break-words text-slate-900 dark:text-white">
              {fmtRialNum(filteredTotals.totalCreditRial)}
            </span>
            <span className="text-[11px] font-sans font-bold text-slate-400 shrink-0">ریال</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
            تعداد حساب‌های بستانکار (بدهی ما):{' '}
            <strong dir="ltr" className="text-emerald-600 dark:text-emerald-400 font-mono tabular-nums inline-block">
              {filteredTotals.creditCount.toLocaleString('fa-IR')}
            </strong>
          </div>
        </div>

        {/* Open Receivables vs Payables */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-600 dark:text-slate-300">
            <span className="truncate">تفکیک مانده‌های باز</span>
            <Scale className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" />
          </div>
          <div className="space-y-1 pt-0.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-xs min-w-0">
              <span className="text-slate-500 dark:text-slate-400 shrink-0">مطالبات (مانده بد):</span>
              <span dir="ltr" className="font-mono tabular-nums font-black text-rose-700 dark:text-rose-400 break-words">
                {fmtRial(filteredTotals.totalDebitBalancesSumRial)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-xs min-w-0">
              <span className="text-slate-500 dark:text-slate-400 shrink-0">بدهی‌ها (مانده بس):</span>
              <span dir="ltr" className="font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-400 break-words">
                {fmtRial(filteredTotals.totalCreditBalancesSumRial)}
              </span>
            </div>
          </div>
        </div>

        {/* Net Balance & Accounts */}
        <div className="rounded-2xl border border-cyan-200/80 dark:border-cyan-500/30 bg-white dark:bg-slate-900 p-4 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs font-bold text-cyan-700 dark:text-cyan-400">
            <span className="truncate">مانده خالص و پوشش حساب‌ها</span>
            <Users className="w-4 h-4 shrink-0" />
          </div>
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span dir="ltr" className="text-sm sm:text-base font-black font-mono tabular-nums break-words text-slate-900 dark:text-white">
              {fmtRialNum(Math.abs(filteredTotals.netBalanceRial))}
            </span>
            <span
              className={`px-2 py-0.5 rounded-md text-[11px] font-black shrink-0 ${
                filteredTotals.netBalanceSide === 'debit'
                  ? 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300'
                  : filteredTotals.netBalanceSide === 'credit'
                  ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {balanceSideShortFa(filteredTotals.netBalanceSide)}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
            <strong dir="ltr" className="text-slate-700 dark:text-slate-200 font-mono tabular-nums inline-block">
              {filteredTotals.count.toLocaleString('fa-IR')}
            </strong>{' '}
            طرف‌حساب ·{' '}
            <strong dir="ltr" className="text-slate-700 dark:text-slate-200 font-mono tabular-nums inline-block">
              {filteredTotals.totalDocsCount.toLocaleString('fa-IR')}
            </strong>{' '}
            سند مؤثر
          </div>
        </div>
      </div>

      {/* Main Account Review Table */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {loading && !report ? (
          <div className="p-12 text-center text-xs text-slate-400">
            در حال محاسبه و تهیه گزارش مرور حساب مشتریان و طرف‌حساب‌ها...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Users className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto" />
            <div className="text-sm font-black text-slate-700 dark:text-slate-200">
              مشتری یا طرف‌حسابی با فیلتر انتخابی یافت نشد
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              فیلتر وضعیت مانده، بازه تاریخ یا عبارت جستجو را تغییر دهید تا سایر طرف‌حساب‌ها نمایش داده شوند.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-[11px] font-black text-slate-600 dark:text-slate-300">
                    <th className="py-3 px-3 w-12 text-center">#</th>
                    <th
                      className="py-3 px-3 cursor-pointer hover:text-cyan-700 dark:hover:text-cyan-400 select-none"
                      onClick={() => handleToggleSort('name')}
                    >
                      نام مشتری / طرف‌حساب
                      {renderSortIndicator('name')}
                    </th>
                    <th
                      className="py-3 px-3 cursor-pointer hover:text-cyan-700 dark:hover:text-cyan-400 select-none whitespace-nowrap"
                      onClick={() => handleToggleSort('docCount')}
                    >
                      تعداد اسناد / آخرین گردش
                      {renderSortIndicator('docCount')}
                    </th>
                    <th
                      className="py-3 px-3 cursor-pointer hover:text-rose-700 dark:hover:text-rose-400 select-none whitespace-nowrap"
                      onClick={() => handleToggleSort('debit')}
                    >
                      جمع بدهکار (ریال)
                      {renderSortIndicator('debit')}
                    </th>
                    <th
                      className="py-3 px-3 cursor-pointer hover:text-emerald-700 dark:hover:text-emerald-400 select-none whitespace-nowrap"
                      onClick={() => handleToggleSort('credit')}
                    >
                      جمع بستانکار (ریال)
                      {renderSortIndicator('credit')}
                    </th>
                    <th
                      className="py-3 px-3 cursor-pointer hover:text-cyan-700 dark:hover:text-cyan-400 select-none whitespace-nowrap"
                      onClick={() => handleToggleSort('absBalance')}
                    >
                      مانده حساب (ریال)
                      {renderSortIndicator('absBalance')}
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">وضعیت</th>
                    <th className="py-3 px-3 text-center whitespace-nowrap print:hidden">صورت‌حساب</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                  {paginatedRows.map((row, index) => {
                    const rowNumber = (currentPage - 1) * pageSize + index + 1;
                    const breakdown = formatDocBreakdown(row);
                    return (
                      <tr
                        key={row.key}
                        onDoubleClick={() => onOpenCustomerStatement(row.partySourceId, row.name)}
                        title="برای مشاهده گردش حساب این طرف‌حساب در صورت‌حساب مشتری دو بار کلیک کنید"
                        className="cursor-pointer hover:bg-cyan-50/70 dark:hover:bg-cyan-950/30 transition-colors select-none group"
                      >
                        <td className="py-3 px-3 text-center font-mono text-[11px] text-slate-400">
                          {rowNumber.toLocaleString('fa-IR')}
                        </td>

                        <td className="py-3 px-3 min-w-[230px]">
                          <div className="font-black text-slate-900 dark:text-white group-hover:text-cyan-800 dark:group-hover:text-cyan-300 transition-colors">
                            {row.name}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {row.partyCode && <span>کد: {row.partyCode}</span>}
                            {row.partySourceId && <span className="font-mono">#{row.partySourceId}</span>}
                            {row.phone && (
                              <span className="inline-flex items-center gap-0.5 font-mono" dir="ltr">
                                <Phone className="w-2.5 h-2.5" />
                                {row.phone}
                              </span>
                            )}
                          </div>
                          {breakdown && (
                            <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">
                              {breakdown}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-bold text-slate-700 dark:text-slate-200 font-mono tabular-nums">
                            {row.docCount.toLocaleString('fa-IR')}{' '}
                            <span className="font-sans text-[10px] font-normal text-slate-400">سند</span>
                          </div>
                          {(row.lastJalaliDate || row.lastDocDate) && (
                            <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                              {row.lastJalaliDate || row.lastDocDate}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                          {row.totalDebitRial > 0 ? (
                            <span className="font-bold text-rose-700 dark:text-rose-400">
                              {fmtRialNum(row.totalDebitRial)}
                            </span>
                          ) : (
                            <span className="text-slate-300 dark:text-slate-700">۰</span>
                          )}
                        </td>

                        <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap">
                          {row.totalCreditRial > 0 ? (
                            <span className="font-bold text-emerald-700 dark:text-emerald-400">
                              {fmtRialNum(row.totalCreditRial)}
                            </span>
                          ) : (
                            <span className="text-slate-300 dark:text-slate-700">۰</span>
                          )}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5 font-mono tabular-nums">
                            <span
                              className={`font-black ${
                                row.balanceSide === 'debit'
                                  ? 'text-rose-700 dark:text-rose-300'
                                  : row.balanceSide === 'credit'
                                  ? 'text-emerald-700 dark:text-emerald-300'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {fmtRialNum(Math.abs(row.closingBalanceRial))}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-sans font-black ${
                                row.balanceSide === 'debit'
                                  ? 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300'
                                  : row.balanceSide === 'credit'
                                  ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {balanceSideShortFa(row.balanceSide)}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                              row.balanceSide === 'debit'
                                ? 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                : row.balanceSide === 'credit'
                                ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {balanceSideFullFa(row.balanceSide)}
                          </span>
                        </td>

                        <td className="py-3 px-3 text-center whitespace-nowrap print:hidden">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenCustomerStatement(row.partySourceId, row.name);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:border-cyan-500 hover:bg-cyan-50 dark:hover:bg-cyan-500/15 hover:text-cyan-700 dark:hover:text-cyan-300 text-[11px] font-bold text-slate-700 dark:text-slate-200 transition cursor-pointer"
                            title="مشاهده صورت‌حساب و ریز گردش این طرف‌حساب"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>صورت‌حساب</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-50 dark:bg-slate-950/90 border-t-2 border-slate-200 dark:border-slate-700 text-xs font-black">
                  <tr>
                    <td colSpan={2} className="py-3.5 px-3 text-slate-800 dark:text-slate-100">
                      جمع کل ({filteredTotals.count.toLocaleString('fa-IR')} طرف‌حساب)
                    </td>
                    <td className="py-3.5 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                      {filteredTotals.totalDocsCount.toLocaleString('fa-IR')}{' '}
                      <span className="font-sans text-[10px] font-normal text-slate-400">سند</span>
                    </td>
                    <td className="py-3.5 px-3 font-mono tabular-nums text-rose-700 dark:text-rose-400 whitespace-nowrap">
                      {fmtRialNum(filteredTotals.totalDebitRial)}
                    </td>
                    <td className="py-3.5 px-3 font-mono tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                      {fmtRialNum(filteredTotals.totalCreditRial)}
                    </td>
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5 font-mono tabular-nums text-slate-900 dark:text-white">
                        <span>{fmtRialNum(Math.abs(filteredTotals.netBalanceRial))}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-sans font-black ${
                            filteredTotals.netBalanceSide === 'debit'
                              ? 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300'
                              : filteredTotals.netBalanceSide === 'credit'
                              ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {balanceSideShortFa(filteredTotals.netBalanceSide)}
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 px-3 text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {balanceSideFullFa(filteredTotals.netBalanceSide)}
                    </td>
                    <td className="py-3.5 px-3 print:hidden" />
                  </tr>
                </tfoot>
              </table>
            </div>

            <div className="print:hidden">
              <SepidarPaginationBar
                page={currentPage}
                pageSize={pageSize}
                total={filteredRows.length}
                loading={loading}
                itemLabel="طرف‌حساب"
                onPageChange={setPage}
                onPageSizeChange={setPageSize}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
};
