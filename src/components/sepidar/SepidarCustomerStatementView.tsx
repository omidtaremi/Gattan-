/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Customer Debit / Credit Statement (صورت‌حساب مشتری — بدهکار / بستانکار)
 * inside Sepidar POS Management («اسناد و گردش‌ها»).
 * Strictly Rial amounts, chronological running balance, and drill-down into document details.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Download,
  Eye,
  FileText,
  Phone,
  Printer,
  RefreshCw,
  Scale,
  Users,
} from 'lucide-react';
import {
  matchesSepidarSearchQuery,
  type SepidarCustomerOption,
  type SepidarCustomerStatementReport,
  type SepidarCustomerStatementRow,
  type SepidarStagingRecord,
} from '../../shared/sepidarPos';
import {
  fetchSepidarCustomersApi,
  fetchSepidarCustomerStatementApi,
  type SepidarDateFilterParams,
} from '../../services/sepidarPosService';
import { SearchableSelect, type SearchableSelectOption } from '../SearchableSelect';
import { ErpButton, UnifiedSearchInput } from '../ui/UnifiedErpUi';

export interface SepidarCustomerStatementTarget {
  partySourceId?: string | null;
  partyName?: string | null;
}

export interface SepidarCustomerStatementViewProps {
  branchId: string;
  dateFilter: SepidarDateFilterParams & { label?: string };
  initialCustomer?: SepidarCustomerStatementTarget | null;
  onInspectRecord: (record: SepidarStagingRecord) => void;
  onNotify: (text: string, tone?: 'success' | 'error') => void;
}

function fmtRial(amount: number): string {
  const n = Number(amount || 0);
  return `${Math.round(n).toLocaleString('fa-IR')} ریال`;
}

function fmtRialNum(amount: number): string {
  const n = Number(amount || 0);
  return Math.round(n).toLocaleString('fa-IR');
}

function balanceSideLabelFa(side: 'debit' | 'credit' | 'settled'): string {
  if (side === 'debit') return 'بدهکار (طلب ما از مشتری)';
  if (side === 'credit') return 'بستانکار (بدهی ما به مشتری)';
  return 'تسویه';
}

function balanceSideShortFa(side: 'debit' | 'credit' | 'settled'): string {
  if (side === 'debit') return 'بد';
  if (side === 'credit') return 'بس';
  return 'تسویه';
}

export const SepidarCustomerStatementView: React.FC<SepidarCustomerStatementViewProps> = ({
  branchId,
  dateFilter,
  initialCustomer,
  onInspectRecord,
  onNotify,
}) => {
  const [customers, setCustomers] = useState<SepidarCustomerOption[]>([]);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [customTarget, setCustomTarget] = useState<SepidarCustomerStatementTarget | null>(null);

  const [includeCancelled, setIncludeCancelled] = useState(false);
  const [docTypeFilter, setDocTypeFilter] = useState<'all' | 'sale' | 'return' | 'receipt' | 'payment'>('all');
  const [rowSearch, setRowSearch] = useState('');

  const [report, setReport] = useState<SepidarCustomerStatementReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);

  const loadCustomers = useCallback(async () => {
    setLoadingCustomers(true);
    try {
      const res = await fetchSepidarCustomersApi({ branchId });
      setCustomers(res.customers || []);
    } catch (err: any) {
      onNotify(err?.message || 'خطا در دریافت فهرست مشتریان سپیدار', 'error');
    } finally {
      setLoadingCustomers(false);
    }
  }, [branchId, onNotify]);

  useEffect(() => {
    setSelectedKey('');
    setReport(null);
    loadCustomers();
  }, [loadCustomers]);

  // Sync incoming customer selection (e.g., clicked from Sales or Receipts table)
  useEffect(() => {
    if (!initialCustomer) return;
    if (!initialCustomer.partySourceId && !initialCustomer.partyName) return;
    setCustomTarget(initialCustomer);
    const matched = customers.find((c) => {
      if (initialCustomer.partySourceId && c.partySourceId === initialCustomer.partySourceId) {
        return true;
      }
      if (
        !initialCustomer.partySourceId &&
        initialCustomer.partyName &&
        c.name.trim().toLowerCase() === initialCustomer.partyName.trim().toLowerCase()
      ) {
        return true;
      }
      return false;
    });
    if (matched) {
      setSelectedKey(matched.key);
    }
  }, [initialCustomer, customers]);

  const selectedCustomerObj = useMemo(() => {
    if (!selectedKey) return null;
    return customers.find((c) => c.key === selectedKey) || null;
  }, [customers, selectedKey]);

  const activeTarget = useMemo<SepidarCustomerStatementTarget | null>(() => {
    if (selectedCustomerObj) {
      return {
        partySourceId: selectedCustomerObj.partySourceId,
        partyName: selectedCustomerObj.name,
      };
    }
    if (customTarget && (customTarget.partySourceId || customTarget.partyName)) {
      return customTarget;
    }
    return null;
  }, [selectedCustomerObj, customTarget]);

  const loadStatement = useCallback(async () => {
    if (!activeTarget || (!activeTarget.partySourceId && !activeTarget.partyName)) {
      setReport(null);
      return;
    }
    setLoadingReport(true);
    try {
      const res = await fetchSepidarCustomerStatementApi({
        branchId,
        partySourceId: activeTarget.partySourceId,
        partyName: activeTarget.partyName,
        dateFrom: dateFilter.dateFrom,
        dateTo: dateFilter.dateTo,
        jalaliDate: dateFilter.jalaliDate,
        includeCancelled,
      });
      setReport(res.report);
    } catch (err: any) {
      onNotify(err?.message || 'خطا در تهیه صورت‌حساب مشتری', 'error');
    } finally {
      setLoadingReport(false);
    }
  }, [
    branchId,
    activeTarget,
    dateFilter.dateFrom,
    dateFilter.dateTo,
    dateFilter.jalaliDate,
    includeCancelled,
    onNotify,
  ]);

  useEffect(() => {
    loadStatement();
  }, [loadStatement]);

  const customerOptions: SearchableSelectOption[] = useMemo(() => {
    return customers.map((c) => {
      const metaParts: string[] = [];
      if (c.partyCode) metaParts.push(`کد ${c.partyCode}`);
      else if (c.partySourceId) metaParts.push(`شناسه ${c.partySourceId}`);
      if (c.phone) metaParts.push(c.phone);
      metaParts.push(`${c.docCount.toLocaleString('fa-IR')} سند`);
      return {
        value: c.key,
        label: c.name,
        subLabel: metaParts.join(' · '),
        searchText: [c.name, c.partyCode || '', c.partySourceId || '', c.phone || ''].join(' '),
      };
    });
  }, [customers]);

  const filteredRows: SepidarCustomerStatementRow[] = useMemo(() => {
    if (!report) return [];
    return report.rows.filter((r) => {
      if (docTypeFilter === 'sale' && !(r.entityType === 'sale_invoice' && !r.isReturn)) return false;
      if (docTypeFilter === 'return' && !(r.entityType === 'sale_invoice' && r.isReturn)) return false;
      if (docTypeFilter === 'receipt' && r.entityType !== 'receipt') return false;
      if (docTypeFilter === 'payment' && r.entityType !== 'payment') return false;
      if (rowSearch.trim()) {
        return matchesSepidarSearchQuery(
          rowSearch,
          [r.docNumber, r.entityLabelFa, r.description, r.jalaliDate, r.sourceId],
          [r.debitRial, r.creditRial, r.runningBalanceRial]
        );
      }
      return true;
    });
  }, [report, docTypeFilter, rowSearch]);

  const handleExportExcel = useCallback(() => {
    if (!report) return;
    const sheetRows = filteredRows.map((r, idx) => ({
      ردیف: idx + 1,
      تاریخ: r.jalaliDate || r.docDate?.slice(0, 10) || '—',
      'نوع سند': r.entityLabelFa,
      'شماره سند': r.docNumber,
      وضعیت: r.isCancelled ? 'باطل‌شده (بدون اثر)' : 'معتبر',
      شرح: r.description,
      'بدهکار (ریال)': r.debitRial,
      'بستانکار (ریال)': r.creditRial,
      'مانده تجمعی (ریال)': Math.abs(r.runningBalanceRial),
      تشخیص: balanceSideShortFa(r.balanceSide),
    }));
    sheetRows.push({
      ردیف: filteredRows.length + 1,
      تاریخ: 'جمع کل',
      'نوع سند': '',
      'شماره سند': '',
      وضعیت: '',
      شرح: `مانده نهایی: ${balanceSideLabelFa(report.summary.balanceSide)}`,
      'بدهکار (ریال)': report.summary.totalDebitRial,
      'بستانکار (ریال)': report.summary.totalCreditRial,
      'مانده تجمعی (ریال)': Math.abs(report.summary.closingBalanceRial),
      تشخیص: balanceSideShortFa(report.summary.balanceSide),
    });

    const ws = XLSX.utils.json_to_sheet(sheetRows);
    ws['!views'] = [{ RTL: true }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'صورت‌حساب مشتری');
    const safeName = (report.customer.name || 'customer').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([out], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = `صورت_حساب_مشتری_${safeName}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      onNotify('فایل اکسل صورت‌حساب مشتری دانلود شد.');
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
  }, [report, filteredRows, onNotify]);

  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  return (
    <div className="space-y-4">
      {/* Selector & Controls Bar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 print:hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex-1 min-w-[260px] max-w-xl space-y-1">
            <label className="block text-[11px] font-black text-slate-600 dark:text-slate-300">
              انتخاب مشتری (بر اساس نام، کد یا شماره تماس در صندوق سپیدار)
            </label>
            <SearchableSelect
              options={customerOptions}
              value={selectedKey}
              onChange={(val) => {
                setSelectedKey(val);
                setCustomTarget(null);
              }}
              placeholder={
                loadingCustomers
                  ? 'در حال بارگذاری فهرست مشتریان...'
                  : 'نام مشتری را جستجو و انتخاب کنید...'
              }
              searchPlaceholder="جستجوی نام مشتری، کد یا موبایل..."
              emptyText="مشتری با این مشخصات یافت نشد"
              disabled={loadingCustomers}
              usePortal
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 lg:pt-5">
            <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer select-none px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
              <input
                type="checkbox"
                checked={includeCancelled}
                onChange={(e) => setIncludeCancelled(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>نمایش اسناد باطل‌شده (بدون اثر در مانده)</span>
            </label>

            <ErpButton
              size="sm"
              variant="secondary"
              disabled={loadingCustomers || loadingReport}
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loadingReport ? 'animate-spin' : ''}`} />}
              onClick={() => {
                loadCustomers();
                if (activeTarget) loadStatement();
              }}
            >
              بروزرسانی
            </ErpButton>

            {report && (
              <>
                <ErpButton
                  size="sm"
                  variant="secondary"
                  icon={<Download className="w-3.5 h-3.5" />}
                  onClick={handleExportExcel}
                >
                  خروجی اکسل
                </ErpButton>
                <ErpButton
                  size="sm"
                  variant="secondary"
                  icon={<Printer className="w-3.5 h-3.5" />}
                  onClick={handlePrint}
                >
                  چاپ
                </ErpButton>
              </>
            )}
          </div>
        </div>

        {/* Accounting rule note */}
        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 dark:border-slate-800 pt-2.5">
          <span>
            <strong className="text-rose-600 dark:text-rose-400">بدهکار:</strong> فاکتور فروش و پرداخت/استرداد وجه به مشتری
          </span>
          <span>
            <strong className="text-emerald-600 dark:text-emerald-400">بستانکار:</strong> دریافت وجه از مشتری (نقد/کارت‌خوان/بانک) و برگشت از فروش
          </span>
          {dateFilter.label && (
            <span className="font-bold text-cyan-700 dark:text-cyan-400">
              بازه فیلتر فعال: {dateFilter.label}
            </span>
          )}
        </div>
      </div>

      {/* Empty state before selecting a customer */}
      {!activeTarget && (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-10 text-center space-y-3">
          <Users className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto" />
          <div className="text-sm font-black text-slate-800 dark:text-slate-100">
            برای مشاهده صورت‌حساب بدهکار / بستانکار، یک مشتری را انتخاب کنید
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-6">
            تمامی فاکتورهای فروش، برگشت از فروش، اسناد دریافت و اسناد پرداخت مربوط به مشتری انتخابی به ترتیب تاریخ و همراه با مانده تجمعی نمایش داده می‌شود.
          </p>
          {customers.length > 0 && (
            <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
              {customers
                .filter((c) => c.docCount > 0)
                .slice(0, 8)
                .map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => {
                      setSelectedKey(c.key);
                      setCustomTarget(null);
                    }}
                    className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:border-cyan-400 dark:hover:border-cyan-500 text-xs font-bold text-slate-700 dark:text-slate-200 transition cursor-pointer"
                  >
                    {c.name}{' '}
                    <span className="text-[10px] text-slate-400 mr-1">
                      ({c.docCount.toLocaleString('fa-IR')})
                    </span>
                  </button>
                ))}
            </div>
          )}
        </div>
      )}

      {/* Statement Report View */}
      {activeTarget && (
        <div className="space-y-4">
          {/* Customer Identity Header + KPI Cards */}
          {report && (
            <>
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="w-10 h-10 rounded-xl bg-cyan-50 dark:bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 flex items-center justify-center shrink-0">
                      <FileText className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
                        صورت‌حساب مشتری: {report.customer.name}
                      </h3>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        <span>شعبه: {report.branchName}</span>
                        {report.customer.partyCode && <span>کد مشتری: {report.customer.partyCode}</span>}
                        {report.customer.partySourceId && (
                          <span className="font-mono">مرجع سپیدار: #{report.customer.partySourceId}</span>
                        )}
                        {report.customer.phone && (
                          <span className="inline-flex items-center gap-1" dir="ltr">
                            <Phone className="w-3 h-3" />
                            {report.customer.phone}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div
                    className={`px-3.5 py-2 rounded-xl border text-xs font-black ${
                      report.summary.balanceSide === 'debit'
                        ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
                        : report.summary.balanceSide === 'credit'
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    وضعیت نهایی: {balanceSideLabelFa(report.summary.balanceSide)}
                  </div>
                </div>

                {/* 4 KPI Summary Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="rounded-xl border border-rose-200/80 dark:border-rose-500/25 bg-rose-50/60 dark:bg-rose-950/20 p-3.5">
                    <div className="flex items-center justify-between text-[11px] font-bold text-rose-700 dark:text-rose-300">
                      <span>جمع بدهکار (فروش و پرداخت)</span>
                      <ArrowUpRight className="w-4 h-4" />
                    </div>
                    <div className="text-base sm:text-lg font-black text-rose-800 dark:text-rose-200 tabular-nums mt-1.5">
                      {fmtRial(report.summary.totalDebitRial)}
                    </div>
                    <div className="text-[11px] text-rose-600/80 dark:text-rose-400 mt-1">
                      {report.summary.invoiceCount.toLocaleString('fa-IR')} فاکتور فروش
                      {report.summary.paymentCount > 0
                        ? ` · ${report.summary.paymentCount.toLocaleString('fa-IR')} پرداخت`
                        : ''}
                    </div>
                  </div>

                  <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-500/25 bg-emerald-50/60 dark:bg-emerald-950/20 p-3.5">
                    <div className="flex items-center justify-between text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                      <span>جمع بستانکار (دریافت و مرجوعی)</span>
                      <ArrowDownLeft className="w-4 h-4" />
                    </div>
                    <div className="text-base sm:text-lg font-black text-emerald-800 dark:text-emerald-200 tabular-nums mt-1.5">
                      {fmtRial(report.summary.totalCreditRial)}
                    </div>
                    <div className="text-[11px] text-emerald-600/80 dark:text-emerald-400 mt-1">
                      {report.summary.receiptCount.toLocaleString('fa-IR')} سند دریافت
                      {report.summary.returnCount > 0
                        ? ` · ${report.summary.returnCount.toLocaleString('fa-IR')} مرجوعی`
                        : ''}
                    </div>
                  </div>

                  <div
                    className={`rounded-xl border p-3.5 ${
                      report.summary.balanceSide === 'debit'
                        ? 'border-amber-300/80 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/25'
                        : report.summary.balanceSide === 'credit'
                        ? 'border-cyan-300/80 dark:border-cyan-500/30 bg-cyan-50/70 dark:bg-cyan-950/25'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 dark:text-slate-300">
                      <span>مانده نهایی حساب</span>
                      <Scale className="w-4 h-4" />
                    </div>
                    <div className="text-base sm:text-lg font-black text-slate-900 dark:text-white tabular-nums mt-1.5">
                      {fmtRial(Math.abs(report.summary.closingBalanceRial))}
                    </div>
                    <div className="text-[11px] font-bold mt-1 text-slate-600 dark:text-slate-300">
                      {balanceSideLabelFa(report.summary.balanceSide)}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5">
                    <div className="text-[11px] font-bold text-slate-600 dark:text-slate-400">
                      تعداد گردش‌های این صورت‌حساب
                    </div>
                    <div className="text-base sm:text-lg font-black text-slate-900 dark:text-white tabular-nums mt-1.5">
                      {report.summary.totalRowsCount.toLocaleString('fa-IR')} سند
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      {report.summary.cancelledCount > 0
                        ? includeCancelled
                          ? `${report.summary.cancelledCount.toLocaleString('fa-IR')} سند باطل‌شده نمایش داده شده (بدون اثر)`
                          : `${report.summary.cancelledCount.toLocaleString('fa-IR')} سند باطل‌شده کنار گذاشته شد`
                        : 'بدون سند باطل‌شده در این بازه'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Ledger Table Container */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5 print:hidden">
                  <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                    <div className="w-full sm:w-72">
                      <UnifiedSearchInput
                        value={rowSearch}
                        onChange={setRowSearch}
                        placeholder="جستجو در شماره سند، شرح یا مبلغ (ریال)..."
                      />
                    </div>
                    <select
                      value={docTypeFilter}
                      onChange={(e) => setDocTypeFilter(e.target.value as any)}
                      className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                    >
                      <option value="all">همه گردش‌ها ({report.rows.length.toLocaleString('fa-IR')})</option>
                      <option value="sale">فقط فاکتور فروش</option>
                      <option value="return">فقط برگشت از فروش</option>
                      <option value="receipt">فقط دریافت‌ها</option>
                      <option value="payment">فقط پرداخت‌ها</option>
                    </select>
                  </div>
                  <div className="text-xs font-bold text-slate-500">
                    نمایش {filteredRows.length.toLocaleString('fa-IR')} از{' '}
                    {report.rows.length.toLocaleString('fa-IR')} ردیف
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2.5 px-3 font-bold w-10">#</th>
                        <th className="py-2.5 px-3 font-bold whitespace-nowrap">تاریخ</th>
                        <th className="py-2.5 px-3 font-bold whitespace-nowrap">نوع و شماره سند</th>
                        <th className="py-2.5 px-3 font-bold">شرح گردش / اقلام و پرداخت</th>
                        <th className="py-2.5 px-3 font-bold whitespace-nowrap">بدهکار (ریال)</th>
                        <th className="py-2.5 px-3 font-bold whitespace-nowrap">بستانکار (ریال)</th>
                        <th className="py-2.5 px-3 font-bold whitespace-nowrap">مانده تجمعی (ریال)</th>
                        <th className="py-2.5 px-3 font-bold print:hidden">جزئیات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {loadingReport ? (
                        <tr>
                          <td colSpan={8} className="py-10 text-center text-slate-400">
                            در حال بارگذاری گردش حساب مشتری...
                          </td>
                        </tr>
                      ) : filteredRows.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-10 text-center text-slate-400">
                            هیچ سند یا گردشی مطابق فیلتر برای این مشتری یافت نشد.
                          </td>
                        </tr>
                      ) : (
                        filteredRows.map((row, idx) => (
                          <tr
                            key={row.id}
                            className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top ${
                              row.isCancelled ? 'opacity-60 bg-slate-50/60 dark:bg-slate-950/40 line-through' : ''
                            }`}
                          >
                            <td className="py-2.5 px-3 text-slate-400 tabular-nums">
                              {(idx + 1).toLocaleString('fa-IR')}
                            </td>
                            <td className="py-2.5 px-3 font-mono whitespace-nowrap text-slate-700 dark:text-slate-300">
                              {row.jalaliDate || row.docDate?.slice(0, 10) || '—'}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-black ${
                                    row.entityType === 'sale_invoice' && !row.isReturn
                                      ? 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300'
                                      : row.entityType === 'sale_invoice' && row.isReturn
                                      ? 'bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300'
                                      : row.entityType === 'receipt'
                                      ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                                  }`}
                                >
                                  {row.entityLabelFa}
                                </span>
                                <span className="font-mono font-black text-slate-800 dark:text-slate-100">
                                  #{row.docNumber}
                                </span>
                                {row.isCancelled && (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-[10px] font-bold">
                                    باطل‌شده
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 max-w-md leading-5">
                              {row.description}
                            </td>
                            <td className="py-2.5 px-3 font-mono font-bold tabular-nums whitespace-nowrap text-rose-700 dark:text-rose-400">
                              {row.debitRial > 0 ? fmtRialNum(row.debitRial) : '—'}
                            </td>
                            <td className="py-2.5 px-3 font-mono font-bold tabular-nums whitespace-nowrap text-emerald-700 dark:text-emerald-400">
                              {row.creditRial > 0 ? fmtRialNum(row.creditRial) : '—'}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5 font-mono font-black tabular-nums text-slate-900 dark:text-white">
                                <span>{fmtRialNum(Math.abs(row.runningBalanceRial))}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-sans font-black ${
                                    row.balanceSide === 'debit'
                                      ? 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300'
                                      : row.balanceSide === 'credit'
                                      ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  {balanceSideShortFa(row.balanceSide)}
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 print:hidden">
                              <ErpButton
                                size="sm"
                                variant="ghost"
                                icon={<Eye className="w-3.5 h-3.5" />}
                                onClick={() => onInspectRecord(row.record)}
                              >
                                جزئیات
                              </ErpButton>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    {filteredRows.length > 0 && (
                      <tfoot className="bg-slate-50 dark:bg-slate-950 border-t-2 border-slate-200 dark:border-slate-700 font-black">
                        <tr>
                          <td colSpan={4} className="py-3 px-3 text-slate-700 dark:text-slate-200">
                            جمع کل گردش و مانده نهایی صورت‌حساب
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-rose-700 dark:text-rose-400 whitespace-nowrap">
                            {fmtRialNum(report.summary.totalDebitRial)}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                            {fmtRialNum(report.summary.totalCreditRial)}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5 font-mono tabular-nums text-slate-900 dark:text-white">
                              <span>{fmtRialNum(Math.abs(report.summary.closingBalanceRial))}</span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-sans font-black ${
                                  report.summary.balanceSide === 'debit'
                                    ? 'bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300'
                                    : report.summary.balanceSide === 'credit'
                                    ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                }`}
                              >
                                {balanceSideShortFa(report.summary.balanceSide)}
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-3 print:hidden" />
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>
            </>
          )}

          {!report && loadingReport && (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-xs text-slate-400">
              در حال دریافت صورت‌حساب مشتری...
            </div>
          )}
        </div>
      )}
    </div>
  );
};
