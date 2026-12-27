/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Customer / Counterparty Debit & Credit Statement (صورت‌حساب مشتری / طرف‌حساب — بدهکار / بستانکار)
 * inside Sepidar POS Management («اسناد و گردش‌ها»).
 * Strictly Rial amounts, strict customer isolation (race-condition guarded),
 * includes Sales, Sales Returns, Purchases from Customer, Purchase Returns, Receipts & Payments,
 * plus Summary Excel & Detailed Line-Item Excel exports.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Download,
  Eye,
  FileSpreadsheet,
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
import { SepidarPaginationBar } from './SepidarPaginationBar';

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

type DocTypeFilter =
  | 'all'
  | 'sale'
  | 'sale_return'
  | 'purchase'
  | 'purchase_return'
  | 'receipt'
  | 'payment'
  | 'offsetting';

function fmtRial(amount: number): string {
  const n = Number(amount || 0);
  return `${Math.round(n).toLocaleString('fa-IR')} ریال`;
}

function fmtRialNum(amount: number): string {
  const n = Number(amount || 0);
  return Math.round(n).toLocaleString('fa-IR');
}

function toSafeNum(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function toSafeQty(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? Number(n.toFixed(4)) : 0;
}

function balanceSideLabelFa(side: 'debit' | 'credit' | 'settled'): string {
  if (side === 'debit') return 'بدهکار (طلب ما از طرف‌حساب)';
  if (side === 'credit') return 'بستانکار (بدهی ما به طرف‌حساب)';
  return 'تسویه';
}

function balanceSideShortFa(side: 'debit' | 'credit' | 'settled'): string {
  if (side === 'debit') return 'بد';
  if (side === 'credit') return 'بس';
  return 'تسویه';
}

function extractInvoiceLineItems(record: SepidarStagingRecord): any[] {
  const p = record?.payload && typeof record.payload === 'object' ? (record.payload as any) : {};
  if (Array.isArray(p.Items)) return p.Items;
  if (Array.isArray(p.SaleInvoiceItems)) return p.SaleInvoiceItems;
  if (Array.isArray(p.PurchaseInvoiceItems)) return p.PurchaseInvoiceItems;
  return [];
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
  const [docTypeFilter, setDocTypeFilter] = useState<DocTypeFilter>('all');
  const [rowSearch, setRowSearch] = useState('');

  const [report, setReport] = useState<SepidarCustomerStatementReport | null>(null);
  const [loadingReport, setLoadingReport] = useState(false);

  // Monotonic sequence guard to prevent out-of-order responses mixing customers on rapid selection
  const requestSeqRef = useRef(0);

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
    requestSeqRef.current += 1;
    setSelectedKey('');
    setCustomTarget(null);
    setReport(null);
    loadCustomers();
  }, [loadCustomers]);

  // Sync incoming customer selection (e.g., clicked from Sales, Purchases, Receipts or Payments table)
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
    } else {
      setSelectedKey('');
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
    const seq = ++requestSeqRef.current;
    if (!activeTarget || (!activeTarget.partySourceId && !activeTarget.partyName)) {
      setReport(null);
      setLoadingReport(false);
      return;
    }
    setLoadingReport(true);
    setReport(null);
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
      if (seq !== requestSeqRef.current) return;
      setReport(res.report);
    } catch (err: any) {
      if (seq !== requestSeqRef.current) return;
      onNotify(err?.message || 'خطا در تهیه صورت‌حساب مشتری', 'error');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoadingReport(false);
      }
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
      const docMeta: string[] = [];
      if (c.invoiceCount > 0) docMeta.push(`${c.invoiceCount.toLocaleString('fa-IR')} فروش`);
      if ((c.purchaseCount || 0) > 0) docMeta.push(`${(c.purchaseCount || 0).toLocaleString('fa-IR')} خرید`);
      if (c.receiptCount > 0) docMeta.push(`${c.receiptCount.toLocaleString('fa-IR')} دریافت`);
      if (c.paymentCount > 0) docMeta.push(`${c.paymentCount.toLocaleString('fa-IR')} پرداخت`);
      if ((c.offsettingCount || 0) > 0) docMeta.push(`${(c.offsettingCount || 0).toLocaleString('fa-IR')} تهاتر`);
      if (docMeta.length > 0) metaParts.push(docMeta.join('، '));
      else metaParts.push(`${c.docCount.toLocaleString('fa-IR')} سند`);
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
      if (docTypeFilter === 'sale_return' && !(r.entityType === 'sale_invoice' && r.isReturn)) return false;
      if (docTypeFilter === 'purchase' && !(r.entityType === 'purchase_invoice' && !r.isReturn)) return false;
      if (docTypeFilter === 'purchase_return' && !(r.entityType === 'purchase_invoice' && r.isReturn)) return false;
      if (docTypeFilter === 'receipt' && r.entityType !== 'receipt') return false;
      if (docTypeFilter === 'payment' && r.entityType !== 'payment') return false;
      if (docTypeFilter === 'offsetting' && r.entityType !== 'offsetting') return false;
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

  const [statementPage, setStatementPage] = useState(1);
  const [statementPageSize, setStatementPageSize] = useState(100);

  useEffect(() => {
    setStatementPage(1);
  }, [selectedKey, customTarget, docTypeFilter, rowSearch, includeCancelled, dateFilter.jalaliDate, dateFilter.dateFrom, dateFilter.dateTo, statementPageSize]);

  const statementTotalPages = Math.max(1, Math.ceil(filteredRows.length / statementPageSize));
  const currentStatementPage = Math.min(statementPage, statementTotalPages);
  const statementStartIdx = (currentStatementPage - 1) * statementPageSize;
  const paginatedRows = useMemo(
    () => filteredRows.slice(statementStartIdx, statementStartIdx + statementPageSize),
    [filteredRows, statementStartIdx, statementPageSize]
  );

  const buildSummarySheet = useCallback(
    (rep: SepidarCustomerStatementReport, rowsToExport: SepidarCustomerStatementRow[]) => {
      const filteredDebit = rowsToExport.reduce((s, r) => s + r.debitRial, 0);
      const filteredCredit = rowsToExport.reduce((s, r) => s + r.creditRial, 0);
      const isSubset = rowsToExport.length !== rep.rows.length;

      const aoa: any[][] = [
        ['صورت‌حساب مشتری / طرف‌حساب (صندوق سپیدار)'],
        [
          'نام طرف‌حساب',
          rep.customer.name,
          'شعبه',
          rep.branchName,
          'کد طرف‌حساب',
          rep.customer.partyCode || '—',
          'مرجع سپیدار',
          rep.customer.partySourceId ? `#${rep.customer.partySourceId}` : '—',
          'تلفن',
          rep.customer.phone || '—',
        ],
        [
          'بازه گزارش',
          dateFilter.label ||
            (rep.filters.jalaliDate
              ? rep.filters.jalaliDate
              : rep.filters.dateFrom || rep.filters.dateTo
              ? `${rep.filters.dateFrom || 'ابتدا'} تا ${rep.filters.dateTo || 'انتها'}`
              : 'کل اسناد'),
          'جمع بدهکار کل (ریال)',
          rep.summary.totalDebitRial,
          'جمع بستانکار کل (ریال)',
          rep.summary.totalCreditRial,
          'مانده نهایی (ریال)',
          Math.abs(rep.summary.closingBalanceRial),
          'وضعیت نهایی',
          balanceSideLabelFa(rep.summary.balanceSide),
        ],
        [],
        [
          'ردیف',
          'تاریخ',
          'نوع سند',
          'شماره سند',
          'وضعیت',
          'شرح گردش / اقلام و پرداخت',
          'بدهکار (ریال)',
          'بستانکار (ریال)',
          'مانده تجمعی (ریال)',
          'تشخیص',
        ],
      ];

      rowsToExport.forEach((r, idx) => {
        aoa.push([
          idx + 1,
          r.jalaliDate || r.docDate?.slice(0, 10) || '—',
          r.entityLabelFa,
          r.docNumber,
          r.isCancelled ? 'باطل‌شده (بدون اثر)' : 'معتبر',
          r.description,
          r.debitRial,
          r.creditRial,
          Math.abs(r.runningBalanceRial),
          balanceSideShortFa(r.balanceSide),
        ]);
      });

      aoa.push([
        '',
        isSubset ? 'جمع ردیف‌های فیلترشده' : 'جمع کل صورت‌حساب',
        '',
        '',
        '',
        `مانده نهایی حساب: ${balanceSideLabelFa(rep.summary.balanceSide)}`,
        isSubset ? filteredDebit : rep.summary.totalDebitRial,
        isSubset ? filteredCredit : rep.summary.totalCreditRial,
        Math.abs(rep.summary.closingBalanceRial),
        balanceSideShortFa(rep.summary.balanceSide),
      ]);

      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!views'] = [{ RTL: true }];
      ws['!cols'] = [
        { wch: 7 },
        { wch: 13 },
        { wch: 22 },
        { wch: 14 },
        { wch: 18 },
        { wch: 46 },
        { wch: 18 },
        { wch: 18 },
        { wch: 18 },
        { wch: 10 },
      ];
      return ws;
    },
    [dateFilter.label]
  );

  // Report 1: Document-level Summary Statement Excel
  const handleExportSummaryExcel = useCallback(() => {
    if (!report) return;
    const ws = buildSummarySheet(report, filteredRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'صورت‌حساب مشتری');
    const safeName = (report.customer.name || 'customer').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    downloadWorkbook(wb, `صورت_حساب_${safeName}.xlsx`);
    onNotify('فایل اکسل صورت‌حساب مشتری دانلود شد.');
  }, [report, filteredRows, buildSummarySheet, onNotify]);

  // Report 2: Detailed Statement Excel expanded by Invoice Line Items
  const handleExportDetailedExcel = useCallback(() => {
    if (!report) return;

    const aoa: any[][] = [
      ['صورت‌حساب تفصیلی مشتری / طرف‌حساب به تفکیک ردیف‌های فاکتور (صندوق سپیدار)'],
      [
        'نام طرف‌حساب',
        report.customer.name,
        'شعبه',
        report.branchName,
        'کد طرف‌حساب',
        report.customer.partyCode || '—',
        'مرجع سپیدار',
        report.customer.partySourceId ? `#${report.customer.partySourceId}` : '—',
        'تلفن',
        report.customer.phone || '—',
      ],
      [
        'بازه گزارش',
        dateFilter.label ||
          (report.filters.jalaliDate
            ? report.filters.jalaliDate
            : report.filters.dateFrom || report.filters.dateTo
            ? `${report.filters.dateFrom || 'ابتدا'} تا ${report.filters.dateTo || 'انتها'}`
            : 'کل اسناد'),
        'جمع بدهکار کل (ریال)',
        report.summary.totalDebitRial,
        'جمع بستانکار کل (ریال)',
        report.summary.totalCreditRial,
        'مانده نهایی (ریال)',
        Math.abs(report.summary.closingBalanceRial),
        'وضعیت نهایی',
        balanceSideLabelFa(report.summary.balanceSide),
      ],
      [
        'توضیح حسابداری:',
        'در فاکتورهای چندقلمی، مبالغ بدهکار/بستانکار/مانده کل سند فقط در اولین ردیف همان سند درج شده تا جمع ستون‌ها در اکسل بدون تکرار و دقیقاً منطبق با صورت‌حساب باشد.',
      ],
      [],
      [
        'ردیف',
        'تاریخ',
        'نوع سند',
        'شماره سند',
        'وضعیت',
        'ردیف قلم',
        'کد کالا',
        'نام کالا / شرح گردش',
        'مقدار',
        'فی (ریال)',
        'مبلغ ناخالص قلم (ریال)',
        'تخفیف قلم (ریال)',
        'مالیات و عوارض (ریال)',
        'جمع خالص قلم (ریال)',
        'بدهکار سند (ریال)',
        'بستانکار سند (ریال)',
        'مانده تجمعی سند (ریال)',
        'تشخیص',
      ],
    ];

    let rowIndex = 0;
    let totalItemsNetRial = 0;
    let totalDocDebit = 0;
    let totalDocCredit = 0;

    for (const r of filteredRows) {
      const dateStr = r.jalaliDate || r.docDate?.slice(0, 10) || '—';
      const statusStr = r.isCancelled ? 'باطل‌شده (بدون اثر)' : 'معتبر';
      const isInvoice = r.entityType === 'sale_invoice' || r.entityType === 'purchase_invoice';
      const items = isInvoice ? extractInvoiceLineItems(r.record) : [];

      totalDocDebit += r.debitRial;
      totalDocCredit += r.creditRial;

      if (isInvoice && items.length > 0) {
        items.forEach((it: any, itemIdx: number) => {
          rowIndex += 1;
          const itemCode = String(it?.ItemCode ?? it?.Code ?? it?.ItemRef ?? '').trim() || '—';
          const itemName =
            String(it?.ItemTitle || it?.Title || '').trim() ||
            (it?.ItemCode ? `کالا کد ${it.ItemCode}` : `مرجع کالا #${it?.ItemRef ?? '—'}`);
          const qty = toSafeQty(it?.Quantity);
          const fee = toSafeNum(it?.Fee ?? it?.UnitPrice);
          const gross = toSafeNum(it?.Price ?? (qty && fee ? qty * fee : 0));
          const discount =
            toSafeNum(it?.Discount) + toSafeNum(it?.LoyaltyDiscount) + toSafeNum(it?.CustomerDiscount);
          const taxDuty = toSafeNum(it?.Tax) + toSafeNum(it?.Duty);
          const net = toSafeNum(it?.NetPrice ?? it?.TotalPrice ?? Math.max(0, gross - discount + taxDuty));
          if (!r.isCancelled) {
            totalItemsNetRial += net;
          }

          const isFirstLine = itemIdx === 0;
          aoa.push([
            rowIndex,
            dateStr,
            r.entityLabelFa,
            r.docNumber,
            statusStr,
            itemIdx + 1,
            itemCode,
            itemName,
            qty,
            fee,
            gross,
            discount,
            taxDuty,
            net,
            isFirstLine ? r.debitRial : '',
            isFirstLine ? r.creditRial : '',
            isFirstLine ? Math.abs(r.runningBalanceRial) : '',
            isFirstLine ? balanceSideShortFa(r.balanceSide) : '',
          ]);
        });
      } else {
        rowIndex += 1;
        aoa.push([
          rowIndex,
          dateStr,
          r.entityLabelFa,
          r.docNumber,
          statusStr,
          '—',
          '—',
          r.description,
          '',
          '',
          '',
          '',
          '',
          '',
          r.debitRial,
          r.creditRial,
          Math.abs(r.runningBalanceRial),
          balanceSideShortFa(r.balanceSide),
        ]);
      }
    }

    const isSubset = filteredRows.length !== report.rows.length;
    aoa.push([
      '',
      isSubset ? 'جمع ردیف‌های فیلترشده' : 'جمع کل',
      '',
      '',
      '',
      '',
      '',
      `مانده نهایی حساب: ${balanceSideLabelFa(report.summary.balanceSide)}`,
      '',
      '',
      '',
      '',
      '',
      totalItemsNetRial,
      isSubset ? totalDocDebit : report.summary.totalDebitRial,
      isSubset ? totalDocCredit : report.summary.totalCreditRial,
      Math.abs(report.summary.closingBalanceRial),
      balanceSideShortFa(report.summary.balanceSide),
    ]);

    const wsDetail = XLSX.utils.aoa_to_sheet(aoa);
    wsDetail['!views'] = [{ RTL: true }];
    wsDetail['!cols'] = [
      { wch: 7 },
      { wch: 13 },
      { wch: 22 },
      { wch: 14 },
      { wch: 18 },
      { wch: 9 },
      { wch: 14 },
      { wch: 38 },
      { wch: 10 },
      { wch: 15 },
      { wch: 17 },
      { wch: 15 },
      { wch: 16 },
      { wch: 17 },
      { wch: 18 },
      { wch: 18 },
      { wch: 18 },
      { wch: 10 },
    ];

    const wsSummary = buildSummarySheet(report, filteredRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, wsDetail, 'تفکیک اقلام فاکتور');
    XLSX.utils.book_append_sheet(wb, wsSummary, 'خلاصه صورت‌حساب');

    const safeName = (report.customer.name || 'customer').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    downloadWorkbook(wb, `صورت_حساب_تفکیک_اقلام_${safeName}.xlsx`);
    onNotify('فایل اکسل صورت‌حساب به تفکیک اقلام فاکتور دانلود شد.');
  }, [report, filteredRows, dateFilter.label, buildSummarySheet, onNotify]);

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
              انتخاب مشتری / طرف‌حساب (بر اساس نام، کد یا شماره تماس در صندوق سپیدار)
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
                  : 'نام مشتری یا طرف‌حساب را جستجو و انتخاب کنید...'
              }
              searchPlaceholder="جستجوی نام، کد یا موبایل..."
              emptyText="طرف‌حسابی با این مشخصات یافت نشد"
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
                  onClick={handleExportSummaryExcel}
                >
                  اکسل صورت‌حساب
                </ErpButton>
                <ErpButton
                  size="sm"
                  variant="primary"
                  icon={<FileSpreadsheet className="w-3.5 h-3.5" />}
                  onClick={handleExportDetailedExcel}
                >
                  اکسل به تفکیک اقلام فاکتور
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
            <strong className="text-rose-600 dark:text-rose-400">بدهکار:</strong> فاکتور فروش، برگشت از خرید و پرداخت وجه به طرف‌حساب
          </span>
          <span>
            <strong className="text-emerald-600 dark:text-emerald-400">بستانکار:</strong> دریافت وجه از طرف‌حساب (نقد/کارت‌خوان/بانک)، فاکتور خرید از طرف‌حساب و برگشت از فروش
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
            برای مشاهده صورت‌حساب بدهکار / بستانکار، یک مشتری یا طرف‌حساب را انتخاب کنید
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto leading-6">
            تمامی فاکتورهای فروش، برگشت از فروش، فاکتورهای خرید از مشتری، برگشت از خرید، اسناد دریافت و اسناد پرداخت مربوط به طرف‌حساب انتخابی به‌صورت کاملاً مجزا و به ترتیب تاریخ همراه با مانده تجمعی و خروجی اکسل (خلاصه و به تفکیک ردیف کالا) نمایش داده می‌شود.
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
                        صورت‌حساب طرف‌حساب: {report.customer.name}
                      </h3>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        <span>شعبه: {report.branchName}</span>
                        {report.customer.partyCode && <span>کد طرف‌حساب: {report.customer.partyCode}</span>}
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
                  <div className="rounded-xl border border-rose-200/80 dark:border-rose-500/25 bg-rose-50/60 dark:bg-rose-950/20 p-3.5 min-w-0">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-rose-700 dark:text-rose-300">
                      <span className="truncate">جمع بدهکار (فروش، پرداخت، برگشت خرید)</span>
                      <ArrowUpRight className="w-4 h-4 shrink-0" />
                    </div>
                    <div dir="ltr" className="text-sm sm:text-base font-black font-mono text-rose-800 dark:text-rose-200 tabular-nums break-words text-right mt-1.5">
                      {fmtRial(report.summary.totalDebitRial)}
                    </div>
                    <div className="text-[11px] text-rose-600/80 dark:text-rose-400 mt-1 break-words">
                      {report.summary.invoiceCount.toLocaleString('fa-IR')} فروش
                      {report.summary.paymentCount > 0
                        ? ` · ${report.summary.paymentCount.toLocaleString('fa-IR')} پرداخت`
                        : ''}
                      {(report.summary.purchaseReturnCount || 0) > 0
                        ? ` · ${(report.summary.purchaseReturnCount || 0).toLocaleString('fa-IR')} برگشت خرید`
                        : ''}
                    </div>
                  </div>

                  <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-500/25 bg-emerald-50/60 dark:bg-emerald-950/20 p-3.5 min-w-0">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                      <span className="truncate">جمع بستانکار (دریافت، خرید، برگشت فروش)</span>
                      <ArrowDownLeft className="w-4 h-4 shrink-0" />
                    </div>
                    <div dir="ltr" className="text-sm sm:text-base font-black font-mono text-emerald-800 dark:text-emerald-200 tabular-nums break-words text-right mt-1.5">
                      {fmtRial(report.summary.totalCreditRial)}
                    </div>
                    <div className="text-[11px] text-emerald-600/80 dark:text-emerald-400 mt-1 break-words">
                      {report.summary.receiptCount.toLocaleString('fa-IR')} دریافت
                      {(report.summary.purchaseCount || 0) > 0
                        ? ` · ${(report.summary.purchaseCount || 0).toLocaleString('fa-IR')} خرید`
                        : ''}
                      {report.summary.returnCount > 0
                        ? ` · ${report.summary.returnCount.toLocaleString('fa-IR')} برگشت فروش`
                        : ''}
                    </div>
                  </div>

                  <div
                    className={`rounded-xl border p-3.5 min-w-0 ${
                      report.summary.balanceSide === 'debit'
                        ? 'border-amber-300/80 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/25'
                        : report.summary.balanceSide === 'credit'
                        ? 'border-cyan-300/80 dark:border-cyan-500/30 bg-cyan-50/70 dark:bg-cyan-950/25'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-300">
                      <span className="truncate">مانده نهایی حساب</span>
                      <Scale className="w-4 h-4 shrink-0" />
                    </div>
                    <div dir="ltr" className="text-sm sm:text-base font-black font-mono text-slate-900 dark:text-white tabular-nums break-words text-right mt-1.5">
                      {fmtRial(Math.abs(report.summary.closingBalanceRial))}
                    </div>
                    <div className="text-[11px] font-bold mt-1 text-slate-600 dark:text-slate-300 truncate">
                      {balanceSideLabelFa(report.summary.balanceSide)}
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 p-3.5 min-w-0">
                    <div className="text-[11px] font-bold text-slate-600 dark:text-slate-400 truncate">
                      تعداد گردش‌های این صورت‌حساب
                    </div>
                    <div dir="ltr" className="text-sm sm:text-base font-black font-mono text-slate-900 dark:text-white tabular-nums text-right mt-1.5">
                      {report.summary.totalRowsCount.toLocaleString('fa-IR')} سند
                    </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 break-words">
                      {(report.summary.offsettingCount || 0) > 0 && (
                        <span className="font-bold text-violet-700 dark:text-violet-300">
                          {(report.summary.offsettingCount || 0).toLocaleString('fa-IR')} تهاتر ·{' '}
                        </span>
                      )}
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
                      onChange={(e) => setDocTypeFilter(e.target.value as DocTypeFilter)}
                      className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                    >
                      <option value="all">همه گردش‌ها ({report.rows.length.toLocaleString('fa-IR')})</option>
                      <option value="sale">فقط فاکتور فروش</option>
                      <option value="sale_return">فقط برگشت از فروش</option>
                      <option value="purchase">فقط فاکتور خرید از طرف‌حساب</option>
                      <option value="purchase_return">فقط برگشت از خرید</option>
                      <option value="receipt">فقط دریافت‌ها</option>
                      <option value="payment">فقط پرداخت‌ها</option>
                      <option value="offsetting">فقط تهاتر حساب</option>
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
                            در حال بارگذاری گردش حساب طرف‌حساب...
                          </td>
                        </tr>
                      ) : filteredRows.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-10 text-center text-slate-400">
                            هیچ سند یا گردشی مطابق فیلتر برای این طرف‌حساب یافت نشد.
                          </td>
                        </tr>
                      ) : (
                        paginatedRows.map((row, idx) => (
                          <tr
                            key={row.id}
                            className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top ${
                              row.isCancelled ? 'opacity-60 bg-slate-50/60 dark:bg-slate-950/40 line-through' : ''
                            }`}
                          >
                            <td className="py-2.5 px-3 text-slate-400 tabular-nums">
                              {(statementStartIdx + idx + 1).toLocaleString('fa-IR')}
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
                                      : row.entityType === 'purchase_invoice' && !row.isReturn
                                      ? 'bg-teal-100 dark:bg-teal-500/20 text-teal-800 dark:text-teal-300'
                                      : row.entityType === 'purchase_invoice' && row.isReturn
                                      ? 'bg-orange-100 dark:bg-orange-500/20 text-orange-800 dark:text-orange-300'
                                      : row.entityType === 'receipt'
                                      ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                      : row.entityType === 'offsetting'
                                      ? 'bg-violet-100 dark:bg-violet-500/20 text-violet-700 dark:text-violet-300'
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
                <SepidarPaginationBar
                  page={currentStatementPage}
                  pageSize={statementPageSize}
                  total={filteredRows.length}
                  loading={loadingReport}
                  itemLabel="ردیف"
                  onPageChange={setStatementPage}
                  onPageSizeChange={setStatementPageSize}
                />
              </div>
            </>
          )}

          {!report && loadingReport && (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center text-xs text-slate-400">
              در حال دریافت صورت‌حساب طرف‌حساب...
            </div>
          )}
        </div>
      )}
    </div>
  );
};
