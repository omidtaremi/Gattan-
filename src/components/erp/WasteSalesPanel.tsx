/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Waste Sales Invoice Panel («فروش ضایعات»)
 * Table-first CRUD matching Purchase/Sales invoice standards:
 * - Issues outbound `sale_issue` inventory movements from selected warehouse
 * - Posts balanced double-entry GL voucher (Cash/Bank/AR + COGS vs Waste Revenue + VAT + Inventory)
 * - Realizes exact profit/loss on Option B transferred waste cost
 * - Supports A4 & 80mm thermal receipt printing and full Reversal («برگشت سند»)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RialInput } from '../ui/RialInput';
import SearchableSelect from '../SearchableSelect';
import {
  ArrowRight,
  FileText,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import type {
  InventoryBalanceRow,
  WasteSaleInvoice,
} from '../../shared/erpOperations';
import {
  GENERAL_WAREHOUSE_ID,
  GENERAL_WAREHOUSE_NAME,
} from '../../shared/erpSuite';
import {
  createWasteSaleInvoiceApi,
  fetchInventoryBalances,
  fetchWasteSaleInvoices,
  reverseWasteSaleInvoiceApi,
} from '../../services/erpOperationsService';
import {
  formatWithCommas,
  getTodayJalali,
  printElement,
  printThermalReceipt,
  toEnglishDigits,
  toPersianDigits,
} from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
  activeBranchName?: string;
  canApprove: boolean;
}

interface DraftLine {
  uid: string;
  itemKind: 'product' | 'item';
  itemId: string;
  qty: string;
  unitPriceRial: string;
  lineDiscountRial: string;
  vatRatePercent: string;
}

const PAYMENT_METHOD_LABELS: Record<'cash' | 'pos' | 'bank_transfer' | 'credit', string> = {
  cash: 'نقدی (صندوق)',
  pos: 'کارت‌خوان (POS)',
  bank_transfer: 'واریز / حواله بانکی',
  credit: 'نسیه (حساب دریافتنی)',
};

function makeEmptyLine(): DraftLine {
  return {
    uid: `wl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    itemKind: 'product',
    itemId: '',
    qty: '1',
    unitPriceRial: '0',
    lineDiscountRial: '0',
    vatRatePercent: '0',
  };
}

export const WasteSalesPanel: React.FC<Props> = ({
  db,
  activeBranchId,
  activePeriodId,
  activeBranchName,
  canApprove,
}) => {
  const feedback = useErpFeedback();
  const [viewMode, setViewMode] = useState<'table' | 'form'>('table');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [invoices, setInvoices] = useState<WasteSaleInvoice[]>([]);
  const [balances, setBalances] = useState<InventoryBalanceRow[]>([]);
  const [search, setSearch] = useState('');

  // Reversal modal
  const [reverseTarget, setReverseTarget] = useState<WasteSaleInvoice | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // Form state
  const [saleDate, setSaleDate] = useState(getTodayJalali());
  const [warehouseId, setWarehouseId] = useState(GENERAL_WAREHOUSE_ID);
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'pos' | 'bank_transfer' | 'credit'>('cash');
  const [customerId, setCustomerId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([makeEmptyLine()]);

  const periodWarehouses = useMemo(() => {
    const list = (db.warehouses || []).filter((w) => !w.periodId || w.periodId === activePeriodId);
    const hasGeneral = list.some((w) => String(w.id) === GENERAL_WAREHOUSE_ID || String(w.code) === '0');
    return hasGeneral
      ? list
      : [{ id: GENERAL_WAREHOUSE_ID, code: '0', name: GENERAL_WAREHOUSE_NAME }, ...list];
  }, [db.warehouses, activePeriodId]);

  const periodProducts = useMemo(
    () => (db.products || []).filter((p) => !p.periodId || p.periodId === activePeriodId),
    [db.products, activePeriodId]
  );

  const periodItems = useMemo(
    () => (db.items || []).filter((i) => !i.periodId || i.periodId === activePeriodId),
    [db.items, activePeriodId]
  );

  const customers = useMemo(
    () => (db.customers || []).filter((c) => c && c.name),
    [db.customers]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [invRes, balRes] = await Promise.all([
        fetchWasteSaleInvoices(activePeriodId, activeBranchId),
        fetchInventoryBalances(activePeriodId, activeBranchId, { warehouseId }),
      ]);
      setInvoices(invRes.invoices || []);
      setBalances(balRes.rows || []);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری فاکتورهای فروش ضایعات');
    } finally {
      setLoading(false);
    }
  }, [activePeriodId, activeBranchId, warehouseId, feedback]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Reload balances whenever warehouse changes in form
  useEffect(() => {
    if (viewMode !== 'form') return;
    fetchInventoryBalances(activePeriodId, activeBranchId, { warehouseId })
      .then((res) => setBalances(res.rows || []))
      .catch(() => {});
  }, [viewMode, warehouseId, activePeriodId, activeBranchId]);

  const balanceMap = useMemo(() => {
    const m = new Map<string, InventoryBalanceRow>();
    for (const b of balances) m.set(`${b.itemKind}:${b.itemId}`, b);
    return m;
  }, [balances]);

  const getCatalogItem = useCallback(
    (kind: 'product' | 'item', id: string) => {
      if (kind === 'product') {
        const p = periodProducts.find((x) => x.id === id);
        if (!p) return null;
        return {
          id: p.id,
          code: p.accountingCode || p.sku || '',
          name: p.name,
          unit: p.unit || 'کیلوگرم',
          fallbackPrice: Number(p.salePrice || p.basePrice || 0),
          fallbackVat: p.vatType === 'exempt' ? 0 : Number(p.vatRate || 0),
        };
      }
      const it = periodItems.find((x) => x.id === id);
      if (!it) return null;
      return {
        id: it.id,
        code: it.accountingCode || it.sku || '',
        name: it.name,
        unit: it.unit || 'کیلوگرم',
        fallbackPrice: Number(it.price || 0),
        fallbackVat: it.vatType === 'exempt' ? 0 : Number(it.vatRate || 0),
      };
    },
    [periodProducts, periodItems]
  );

  // Live computed lines & totals
  const computedLines = useMemo(() => {
    return lines.map((ln) => {
      const cat = getCatalogItem(ln.itemKind, ln.itemId);
      const bal = ln.itemId ? balanceMap.get(`${ln.itemKind}:${ln.itemId}`) : undefined;
      const qty = Math.max(0, Number(toEnglishDigits(ln.qty || '0')) || 0);
      const unitPriceRial = Math.max(0, Math.round(Number(toEnglishDigits(ln.unitPriceRial || '0')) || 0));
      const grossRial = Math.round(qty * unitPriceRial);
      const discountRial = Math.min(
        grossRial,
        Math.max(0, Math.round(Number(toEnglishDigits(ln.lineDiscountRial || '0')) || 0))
      );
      const netRial = Math.max(0, grossRial - discountRial);
      const vatPct = Math.max(0, Number(toEnglishDigits(ln.vatRatePercent || '0')) || 0);
      const vatRial = Math.round((netRial * vatPct) / 100);
      const totalRial = netRial + vatRial;
      const unitCogsRial = Math.round(Number(bal?.weightedAvgUnitCostRial || 0));
      const cogsRial = Math.round(qty * unitCogsRial);
      const profitRial = netRial - cogsRial;
      return {
        ...ln,
        cat,
        stockQty: Number(bal?.qty || 0),
        unitCogsRial,
        qtyNum: qty,
        unitPriceNum: unitPriceRial,
        grossRial,
        discountRial,
        netRial,
        vatPct,
        vatRial,
        totalRial,
        cogsRial,
        profitRial,
      };
    });
  }, [lines, getCatalogItem, balanceMap]);

  const totals = useMemo(() => {
    return computedLines.reduce(
      (acc, l) => {
        acc.gross += l.grossRial;
        acc.discount += l.discountRial;
        acc.net += l.netRial;
        acc.vat += l.vatRial;
        acc.payable += l.totalRial;
        acc.cogs += l.cogsRial;
        acc.profit += l.profitRial;
        return acc;
      },
      { gross: 0, discount: 0, net: 0, vat: 0, payable: 0, cogs: 0, profit: 0 }
    );
  }, [computedLines]);

  const activeInvoices = useMemo(
    () => invoices.filter((inv) => inv.status === 'finalized'),
    [invoices]
  );

  const kpiStats = useMemo(() => {
    let sales = 0;
    let cogs = 0;
    let profit = 0;
    for (const inv of activeInvoices) {
      sales += Number(inv.payableTotalRial || 0);
      cogs += Number(inv.totalCogsRial || 0);
      profit += Number(inv.grossProfitRial || 0);
    }
    return { count: activeInvoices.length, sales, cogs, profit };
  }, [activeInvoices]);

  const filteredInvoices = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return invoices;
    return invoices.filter((inv) => {
      const text = [
        inv.invoiceNo,
        inv.customerName,
        inv.customerPhone || '',
        inv.warehouseName,
        inv.saleDate,
        inv.journalVoucherNo || '',
        ...(inv.lines || []).map((l) => l.itemName),
      ]
        .join(' ')
        .toLowerCase();
      return text.includes(q);
    });
  }, [invoices, search]);

  const resetForm = () => {
    setSaleDate(getTodayJalali());
    setWarehouseId(GENERAL_WAREHOUSE_ID);
    setPaymentMethod('cash');
    setCustomerId('');
    setCustomerName('');
    setCustomerPhone('');
    setNotes('');
    setLines([makeEmptyLine()]);
  };

  const handleOpenForm = () => {
    resetForm();
    setViewMode('form');
  };

  const handleSelectCustomer = (cid: string) => {
    setCustomerId(cid);
    if (!cid) return;
    const c = customers.find((x) => x.id === cid);
    if (c) {
      setCustomerName(c.name);
      setCustomerPhone(c.phone || '');
    }
  };

  const handleLineChange = (uid: string, patch: Partial<DraftLine>) => {
    setLines((prev) =>
      prev.map((ln) => {
        if (ln.uid !== uid) return ln;
        const next = { ...ln, ...patch };
        if (patch.itemKind && patch.itemKind !== ln.itemKind) {
          next.itemId = '';
        }
        if (patch.itemId && patch.itemId !== ln.itemId) {
          const cat = getCatalogItem(next.itemKind, patch.itemId);
          if (cat) {
            if (!Number(toEnglishDigits(next.unitPriceRial || '0')) && cat.fallbackPrice > 0) {
              next.unitPriceRial = String(Math.round(cat.fallbackPrice));
            }
            next.vatRatePercent = String(cat.fallbackVat || 0);
          }
        }
        return next;
      })
    );
  };

  const handleRemoveLine = (uid: string) => {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((l) => l.uid !== uid)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerName.trim()) {
      feedback.error('نام خریدار ضایعات را وارد یا انتخاب کنید.');
      return;
    }
    const validLines = computedLines.filter((l) => l.itemId && l.qtyNum > 0);
    if (validLines.length === 0) {
      feedback.error('حداقل یک ردیف کالای معتبر با مقدار بیشتر از صفر ثبت کنید.');
      return;
    }
    const wh = periodWarehouses.find((w) => w.id === warehouseId);

    setBusy(true);
    try {
      const res = await createWasteSaleInvoiceApi(
        activePeriodId,
        {
          saleDate,
          customerId: customerId || null,
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim() || null,
          warehouseId,
          warehouseName: wh?.name || GENERAL_WAREHOUSE_NAME,
          paymentMethod,
          notes: notes.trim() || null,
          lines: validLines.map((l) => ({
            itemKind: l.itemKind,
            itemId: l.itemId,
            itemCode: l.cat?.code || '',
            itemName: l.cat?.name || l.itemId,
            unit: l.cat?.unit || 'کیلوگرم',
            qty: l.qtyNum,
            unitPriceRial: l.unitPriceNum,
            lineDiscountRial: l.discountRial,
            vatRatePercent: l.vatPct,
            unitCogsRial: l.unitCogsRial,
          })),
        },
        activeBranchId
      );
      feedback.success(
        res.queuedOffline
          ? `فاکتور فروش ضایعات ${res.invoice.invoiceNo} در صف آفلاین ثبت شد.`
          : `فاکتور فروش ضایعات ${res.invoice.invoiceNo} به همراه حواله خروج انبار و سند حسابداری صادر شد.`
      );
      setViewMode('table');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در صدور فاکتور فروش ضایعات');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReverse = async () => {
    if (!reverseTarget) return;
    setBusy(true);
    try {
      await reverseWasteSaleInvoiceApi(
        activePeriodId,
        reverseTarget.id,
        reverseReason.trim() || 'برگشت و اصلاح فاکتور فروش ضایعات',
        activeBranchId
      );
      feedback.success(`فاکتور فروش ضایعات ${reverseTarget.invoiceNo} برگشت خورد و موجودی انبار و سند حسابداری اصلاح شد.`);
      setReverseTarget(null);
      setReverseReason('');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در برگشت فاکتور فروش ضایعات');
    } finally {
      setBusy(false);
    }
  };

  const handlePrintA4 = (inv: WasteSaleInvoice) => {
    const rowsHtml = (inv.lines || [])
      .map(
        (ln, i) => `
      <tr>
        <td style="border:1px solid #cbd5e1;padding:6px;text-align:center">${toPersianDigits(i + 1)}</td>
        <td style="border:1px solid #cbd5e1;padding:6px">${ln.itemName}</td>
        <td style="border:1px solid #cbd5e1;padding:6px;text-align:center">${toPersianDigits(formatWithCommas(ln.qty))} ${ln.unit}</td>
        <td style="border:1px solid #cbd5e1;padding:6px;text-align:left">${toPersianDigits(formatWithCommas(ln.unitPriceRial))}</td>
        <td style="border:1px solid #cbd5e1;padding:6px;text-align:left">${toPersianDigits(formatWithCommas(ln.lineDiscountRial))}</td>
        <td style="border:1px solid #cbd5e1;padding:6px;text-align:left">${toPersianDigits(formatWithCommas(ln.vatAmountRial))}</td>
        <td style="border:1px solid #cbd5e1;padding:6px;text-align:left;font-weight:700">${toPersianDigits(formatWithCommas(ln.lineTotalRial))}</td>
      </tr>`
      )
      .join('');

    const html = `
      <div style="font-family:Vazirmatn,Tahoma,sans-serif;direction:rtl;color:#0f172a;padding:16px">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:10px;margin-bottom:14px">
          <div>
            <h2 style="margin:0;font-size:18px">فاکتور فروش ضایعات و برگ خروج انبار</h2>
            <div style="font-size:12px;color:#475569;margin-top:4px">${activeBranchName || 'شعبه اصلی'}</div>
          </div>
          <div style="text-align:left;font-size:12px;line-height:1.8">
            <div><strong>شماره فاکتور:</strong> ${toPersianDigits(inv.invoiceNo)}</div>
            <div><strong>تاریخ:</strong> ${toPersianDigits(inv.saleDate)}</div>
            ${inv.journalVoucherNo ? `<div><strong>سند حسابداری:</strong> ${toPersianDigits(inv.journalVoucherNo)}</div>` : ''}
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;font-size:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px;margin-bottom:14px">
          <div><strong>خریدار:</strong> ${inv.customerName}</div>
          <div><strong>تلفن:</strong> ${toPersianDigits(inv.customerPhone || '—')}</div>
          <div><strong>انبار خروج:</strong> ${inv.warehouseName}</div>
          <div><strong>نحوه تسویه:</strong> ${PAYMENT_METHOD_LABELS[inv.paymentMethod] || inv.paymentMethod}</div>
          <div style="grid-column:span 2"><strong>توضیحات:</strong> ${inv.notes || '—'}</div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:14px">
          <thead>
            <tr style="background:#f1f5f9">
              <th style="border:1px solid #cbd5e1;padding:6px">ردیف</th>
              <th style="border:1px solid #cbd5e1;padding:6px;text-align:right">شرح کالا / ضایعات</th>
              <th style="border:1px solid #cbd5e1;padding:6px">مقدار / واحد</th>
              <th style="border:1px solid #cbd5e1;padding:6px">فی فروش (ریال)</th>
              <th style="border:1px solid #cbd5e1;padding:6px">تخفیف</th>
              <th style="border:1px solid #cbd5e1;padding:6px">ارزش افزوده</th>
              <th style="border:1px solid #cbd5e1;padding:6px">جمع کل (ریال)</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div style="display:flex;justify-content:flex-end">
          <div style="width:280px;font-size:12px;line-height:2;border:1px solid #cbd5e1;border-radius:8px;padding:10px;background:#f8fafc">
            <div style="display:flex;justify-content:space-between"><span>جمع ناخالص:</span><span>${toPersianDigits(formatWithCommas(inv.grossTotalRial))} ریال</span></div>
            <div style="display:flex;justify-content:space-between"><span>تخفیف:</span><span>${toPersianDigits(formatWithCommas(inv.discountTotalRial))} ریال</span></div>
            <div style="display:flex;justify-content:space-between"><span>ارزش افزوده:</span><span>${toPersianDigits(formatWithCommas(inv.vatTotalRial))} ریال</span></div>
            <div style="display:flex;justify-content:space-between;border-top:1px solid #94a3b8;padding-top:6px;margin-top:4px;font-weight:800;font-size:14px">
              <span>مبلغ قابل پرداخت:</span>
              <span>${toPersianDigits(formatWithCommas(inv.payableTotalRial))} ریال</span>
            </div>
          </div>
        </div>
      </div>`;
    printElement(`فاکتور فروش ضایعات ${inv.invoiceNo}`, html);
  };

  const handlePrintThermal = (inv: WasteSaleInvoice) => {
    const itemsHtml = (inv.lines || [])
      .map(
        (ln) => `
      <div style="border-bottom:1px dashed #94a3b8;padding:4px 0;font-size:11px">
        <div style="font-weight:700">${ln.itemName}</div>
        <div style="display:flex;justify-content:space-between;margin-top:2px">
          <span>${toPersianDigits(formatWithCommas(ln.qty))} ${ln.unit} × ${toPersianDigits(formatWithCommas(ln.unitPriceRial))}</span>
          <strong>${toPersianDigits(formatWithCommas(ln.lineTotalRial))}</strong>
        </div>
      </div>`
      )
      .join('');

    const html = `
      <div style="direction:rtl;font-family:Vazirmatn,Tahoma,sans-serif;font-size:12px">
        <div style="text-align:center;border-bottom:2px solid #000;padding-bottom:6px;margin-bottom:6px">
          <div style="font-weight:800;font-size:14px">فاکتور فروش ضایعات</div>
          <div style="font-size:11px">${activeBranchName || 'شعبه اصلی'}</div>
        </div>
        <div style="font-size:11px;line-height:1.7;margin-bottom:6px">
          <div>شماره: <strong>${toPersianDigits(inv.invoiceNo)}</strong></div>
          <div>تاریخ: ${toPersianDigits(inv.saleDate)}</div>
          <div>خریدار: ${inv.customerName}</div>
          <div>انبار خروج: ${inv.warehouseName}</div>
        </div>
        ${itemsHtml}
        <div style="margin-top:8px;padding-top:6px;border-top:2px solid #000;font-size:12px;line-height:1.8">
          ${inv.discountTotalRial > 0 ? `<div style="display:flex;justify-content:space-between"><span>تخفیف:</span><span>${toPersianDigits(formatWithCommas(inv.discountTotalRial))}</span></div>` : ''}
          ${inv.vatTotalRial > 0 ? `<div style="display:flex;justify-content:space-between"><span>ارزش افزوده:</span><span>${toPersianDigits(formatWithCommas(inv.vatTotalRial))}</span></div>` : ''}
          <div style="display:flex;justify-content:space-between;font-weight:800;font-size:13px">
            <span>قابل پرداخت:</span>
            <span>${toPersianDigits(formatWithCommas(inv.payableTotalRial))} ریال</span>
          </div>
          <div style="font-size:11px;text-align:center;margin-top:6px">تسویه: ${PAYMENT_METHOD_LABELS[inv.paymentMethod] || inv.paymentMethod}</div>
        </div>
      </div>`;
    printThermalReceipt(`فیش فروش ضایعات ${inv.invoiceNo}`, html, 80);
  };

  if (viewMode === 'form') {
    return (
      <form onSubmit={handleSubmit} className="space-y-4 text-right" dir="rtl">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                صدور فاکتور فروش ضایعات (به‌همراه حواله خروج انبار و سند حسابداری)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                بهای تمام‌شده هر ردیف به‌صورت خودکار از میانگین موزون انبار انتخابی (شامل بهای منتقل‌شده از ضایعات تبدیل‌شده) محاسبه می‌شود تا سود یا زیان واقعی فروش مشخص شود.
              </p>
            </div>
            <ErpButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setViewMode('table')}
              icon={<ArrowRight className="h-4 w-4" />}
            >
              بازگشت به جدول / انصراف
            </ErpButton>
          </div>

          {/* Header Fields */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                تاریخ فروش *
              </label>
              <ShamsiDatePicker value={saleDate} onChange={setSaleDate} />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                انبار خروج کالا *
              </label>
              <SearchableSelect
                value={warehouseId}
                onChange={(val) => { if (val) setWarehouseId(val); }}
                placeholder="انتخاب انبار خروج..."
                searchPlaceholder="جستجوی انبار..."
                options={periodWarehouses.map((w) => ({
                  value: w.id,
                  label: `${w.code ? `[${toPersianDigits(w.code)}] ` : ''}${w.name}`,
                  searchText: `${w.code || ''} ${w.name}`,
                }))}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                روش تسویه *
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as any)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                انتخاب از لیست مشتریان (اختیاری)
              </label>
              <SearchableSelect
                value={customerId}
                onChange={(val) => handleSelectCustomer(val)}
                placeholder="-- ورود دستی نام خریدار --"
                searchPlaceholder="جستجوی مشتری یا تلفن..."
                options={customers.map((c) => ({
                  value: c.id,
                  label: `${c.name}${c.phone ? ` (${toPersianDigits(c.phone)})` : ''}`,
                  searchText: `${c.name} ${c.phone || ''}`,
                }))}
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                نام خریدار ضایعات *
              </label>
              <input
                type="text"
                required
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="مثلاً خریدار آرد سوخاری / نان خشک / ضایعات کارگاه..."
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                تلفن خریدار
              </label>
              <input
                type="text"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="۰۹..."
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                توضیحات فاکتور
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="توضیحات تحویل یا وزن‌کشی..."
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          {/* Invoice Lines */}
          <div className="space-y-2.5 pt-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black text-slate-800 dark:text-slate-200">
                اقلام فروش ضایعات ({toPersianDigits(lines.length)} ردیف)
              </h4>
              <ErpButton
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setLines((prev) => [...prev, makeEmptyLine()])}
                icon={<Plus className="h-3.5 w-3.5" />}
              >
                افزودن ردیف کالا
              </ErpButton>
            </div>

            <div className="space-y-3">
              {computedLines.map((ln, idx) => {
                const catalog = ln.itemKind === 'product' ? periodProducts : periodItems;
                return (
                  <div
                    key={ln.uid}
                    className="relative rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 pt-4"
                  >
                    {lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveLine(ln.uid)}
                        title="حذف ردیف"
                        className="absolute top-2 left-2 p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-500 mb-1">
                          ردیف {toPersianDigits(idx + 1)} — نوع
                        </label>
                        <select
                          value={ln.itemKind}
                          onChange={(e) =>
                            handleLineChange(ln.uid, {
                              itemKind: e.target.value as 'product' | 'item',
                            })
                          }
                          className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          <option value="product">محصول / ضایعات قابل‌فروش</option>
                          <option value="item">کالای انبار / ماده اولیه</option>
                        </select>
                      </div>

                      <div className="md:col-span-3">
                        <label className="block text-[11px] font-bold text-slate-500 mb-1">
                          انتخاب کالا *
                        </label>
                        <SearchableSelect
                          value={ln.itemId}
                          onChange={(val) => handleLineChange(ln.uid, { itemId: val })}
                          placeholder="-- انتخاب کالا --"
                          searchPlaceholder="جستجوی کالا..."
                          options={catalog.map((c) => {
                            const b = balanceMap.get(`${ln.itemKind}:${c.id}`);
                            const stockStr = b ? ` [موجودی: ${toPersianDigits(formatWithCommas(b.qty))}]` : '';
                            return {
                              value: c.id,
                              label: `${c.name} (${c.unit || 'کیلوگرم'})${stockStr}`,
                              searchText: c.name,
                            };
                          })}
                        />
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-500 mb-1">
                          مقدار / تعداد ({ln.cat?.unit || 'واحد'})
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0.0001"
                          value={ln.qty}
                          onChange={(e) => handleLineChange(ln.uid, { qty: e.target.value })}
                          className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
                        />
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-500 mb-1">
                          قیمت فروش واحد (ریال)
                        </label>
                        <RialInput
                          value={ln.unitPriceRial}
                          onRawChange={(raw) =>
                            handleLineChange(ln.uid, { unitPriceRial: raw })
                          }
                          className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                        />
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-500 mb-1">
                          تخفیف ردیف (ریال)
                        </label>
                        <RialInput
                          value={ln.lineDiscountRial}
                          onRawChange={(raw) =>
                            handleLineChange(ln.uid, { lineDiscountRial: raw })
                          }
                          className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                        />
                      </div>

                      <div className="md:col-span-1">
                        <label className="block text-[11px] font-bold text-slate-500 mb-1">
                          مالیات %
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="any"
                          value={ln.vatRatePercent}
                          onChange={(e) =>
                            handleLineChange(ln.uid, { vatRatePercent: e.target.value })
                          }
                          className="w-full px-2 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
                        />
                      </div>
                    </div>

                    {ln.itemId && (
                      <div className="mt-2 pt-2 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-[11px] text-slate-600 dark:text-slate-300">
                        <div className="flex flex-wrap items-center gap-4">
                          <span>
                            موجودی انبار:{' '}
                            <strong className={ln.stockQty < ln.qtyNum ? 'text-amber-600' : 'text-emerald-600'}>
                              {toPersianDigits(formatWithCommas(ln.stockQty))} {ln.cat?.unit || ''}
                            </strong>
                          </span>
                          <span>
                            بهای تمام‌شده واحد (انبار):{' '}
                            <strong className="tabular-nums">
                              {toPersianDigits(formatWithCommas(ln.unitCogsRial))} ریال
                            </strong>
                          </span>
                          <span>
                            بهای کل ردیف:{' '}
                            <strong className="tabular-nums">
                              {toPersianDigits(formatWithCommas(ln.cogsRial))} ریال
                            </strong>
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-4">
                          <span>
                            جمع ردیف:{' '}
                            <strong className="text-slate-900 dark:text-white tabular-nums">
                              {toPersianDigits(formatWithCommas(ln.totalRial))} ریال
                            </strong>
                          </span>
                          <span>
                            سود/زیان واقعی:{' '}
                            <strong
                              className={`tabular-nums ${
                                ln.profitRial >= 0 ? 'text-emerald-600' : 'text-rose-600'
                              }`}
                            >
                              {toPersianDigits(formatWithCommas(ln.profitRial))} ریال
                            </strong>
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Summary Bar */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 p-3 border border-slate-200 dark:border-slate-800 min-w-0">
              <div className="text-[11px] text-slate-500 truncate">جمع خالص فروش</div>
              <div className="flex flex-wrap items-baseline gap-1 mt-0.5 min-w-0">
                <span dir="ltr" className="text-xs sm:text-sm font-black font-mono text-slate-900 dark:text-white tabular-nums break-words">
                  {toPersianDigits(formatWithCommas(totals.net))}
                </span>
                <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 p-3 border border-slate-200 dark:border-slate-800 min-w-0">
              <div className="text-[11px] text-slate-500 truncate">ارزش افزوده</div>
              <div className="flex flex-wrap items-baseline gap-1 mt-0.5 min-w-0">
                <span dir="ltr" className="text-xs sm:text-sm font-black font-mono text-slate-900 dark:text-white tabular-nums break-words">
                  {toPersianDigits(formatWithCommas(totals.vat))}
                </span>
                <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
              </div>
            </div>
            <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 p-3 border border-emerald-200 dark:border-emerald-900 min-w-0">
              <div className="text-[11px] text-emerald-700 dark:text-emerald-300 truncate">مبلغ قابل پرداخت</div>
              <div className="flex flex-wrap items-baseline gap-1 mt-0.5 min-w-0">
                <span dir="ltr" className="text-xs sm:text-sm font-black font-mono text-emerald-800 dark:text-emerald-200 tabular-nums break-words">
                  {toPersianDigits(formatWithCommas(totals.payable))}
                </span>
                <span className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80 shrink-0">ریال</span>
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-950 p-3 border border-slate-200 dark:border-slate-800 min-w-0">
              <div className="text-[11px] text-slate-500 truncate">بهای تمام‌شده (COGS)</div>
              <div className="flex flex-wrap items-baseline gap-1 mt-0.5 min-w-0">
                <span dir="ltr" className="text-xs sm:text-sm font-black font-mono text-slate-900 dark:text-white tabular-nums break-words">
                  {toPersianDigits(formatWithCommas(totals.cogs))}
                </span>
                <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
              </div>
            </div>
            <div
              className={`col-span-2 lg:col-span-1 rounded-xl p-3 border min-w-0 ${
                totals.profit >= 0
                  ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900'
                  : 'bg-rose-50/60 dark:bg-rose-950/20 border-rose-200 dark:border-rose-900'
              }`}
            >
              <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">سود / زیان واقعی</div>
              <div className="flex flex-wrap items-baseline gap-1 mt-0.5 min-w-0">
                <span
                  dir="ltr"
                  className={`text-xs sm:text-sm font-black font-mono tabular-nums break-words ${
                    totals.profit >= 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {toPersianDigits(formatWithCommas(totals.profit))}
                </span>
                <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <ErpButton
              type="button"
              variant="secondary"
              onClick={() => setViewMode('table')}
              disabled={busy}
            >
              انصراف
            </ErpButton>
            <ErpButton
              type="submit"
              variant="primary"
              disabled={busy}
              icon={<Save className="h-4 w-4" />}
            >
              {busy ? 'در حال ثبت فاکتور و حواله خروج...' : 'ثبت فاکتور فروش ضایعات و صدور حواله خروج'}
            </ErpButton>
          </div>
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-4 text-right" dir="rtl">
      <KpiStrip
        items={[
          {
            label: 'فاکتورهای فروش ضایعات (قطعی)',
            value: toPersianDigits(kpiStats.count),
            sublabel: 'به‌همراه حواله خروج انبار',
            tone: 'default',
          },
          {
            label: 'جمع فروش ضایعات',
            value: `${toPersianDigits(formatWithCommas(kpiStats.sales))} ریال`,
            sublabel: 'درآمد فروش ضایعات دوره',
            tone: 'info',
          },
          {
            label: 'جمع بهای تمام‌شده (COGS)',
            value: `${toPersianDigits(formatWithCommas(kpiStats.cogs))} ریال`,
            sublabel: 'بهای منتقل‌شده ضایعات فروخته‌شده',
            tone: 'warning',
          },
          {
            label: 'سود / زیان ناخالص واقعی',
            value: `${toPersianDigits(formatWithCommas(kpiStats.profit))} ریال`,
            sublabel: kpiStats.profit >= 0 ? 'سود خالص فروش ضایعات' : 'زیان تحقق‌یافته ضایعات',
            tone: kpiStats.profit >= 0 ? 'success' : 'danger',
          },
        ]}
      />

      {/* Toolbar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="h-4 w-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجو بر اساس شماره فاکتور، خریدار، کالا یا سند..."
              className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="flex items-center gap-2">
            <ErpButton
              type="button"
              variant="secondary"
              size="sm"
              onClick={loadData}
              disabled={loading}
              icon={<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />}
            >
              بروزرسانی
            </ErpButton>
            <ErpButton
              type="button"
              variant="primary"
              size="sm"
              onClick={handleOpenForm}
              icon={<Plus className="h-4 w-4" />}
            >
              ثبت فاکتور فروش ضایعات
            </ErpButton>
          </div>
        </div>

        {/* Invoices Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-3 py-2.5 text-right font-bold">شماره فاکتور</th>
                <th className="px-3 py-2.5 text-right font-bold">تاریخ</th>
                <th className="px-3 py-2.5 text-right font-bold">خریدار</th>
                <th className="px-3 py-2.5 text-right font-bold">انبار خروج / تسویه</th>
                <th className="px-3 py-2.5 text-right font-bold">اقلام</th>
                <th className="px-3 py-2.5 text-left font-bold">مبلغ فروش (ریال)</th>
                <th className="px-3 py-2.5 text-left font-bold">بهای تمام‌شده</th>
                <th className="px-3 py-2.5 text-left font-bold">سود / زیان</th>
                <th className="px-3 py-2.5 text-center font-bold">سند / وضعیت</th>
                <th className="px-3 py-2.5 text-center font-bold">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {filteredInvoices.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-10 text-center text-slate-400">
                    {loading
                      ? 'در حال بارگذاری فاکتورهای فروش ضایعات...'
                      : 'هنوز فاکتور فروش ضایعاتی در این دوره ثبت نشده است.'}
                  </td>
                </tr>
              ) : (
                filteredInvoices.map((inv) => {
                  const isReversed = inv.status === 'reversed';
                  return (
                    <tr
                      key={inv.id}
                      className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition ${
                        isReversed ? 'opacity-60' : ''
                      }`}
                    >
                      <td className="px-3 py-2.5 font-mono font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {toPersianDigits(inv.invoiceNo)}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                        {toPersianDigits(inv.saleDate)}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-bold text-slate-900 dark:text-slate-100">
                          {inv.customerName}
                        </div>
                        {inv.customerPhone && (
                          <div className="text-[11px] text-slate-500">
                            {toPersianDigits(inv.customerPhone)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {inv.warehouseName}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {PAYMENT_METHOD_LABELS[inv.paymentMethod] || inv.paymentMethod}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 max-w-[220px]">
                        <div className="space-y-0.5">
                          {(inv.lines || []).slice(0, 2).map((ln) => (
                            <div key={ln.id} className="truncate text-[11px]">
                              {ln.itemName} ({toPersianDigits(formatWithCommas(ln.qty))} {ln.unit})
                            </div>
                          ))}
                          {(inv.lines || []).length > 2 && (
                            <div className="text-[10px] text-slate-400">
                              + {toPersianDigits(inv.lines.length - 2)} ردیف دیگر
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-left font-bold tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                        {toPersianDigits(formatWithCommas(inv.payableTotalRial))}
                      </td>
                      <td className="px-3 py-2.5 text-left tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {toPersianDigits(formatWithCommas(inv.totalCogsRial))}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-left font-bold tabular-nums whitespace-nowrap ${
                          inv.grossProfitRial >= 0 ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {toPersianDigits(formatWithCommas(inv.grossProfitRial))}
                      </td>
                      <td className="px-3 py-2.5 text-center whitespace-nowrap">
                        <div className="flex flex-col items-center gap-1">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold ${
                              isReversed
                                ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                            }`}
                          >
                            {isReversed ? 'برگشت‌خورده' : 'قطعی + خروج انبار'}
                          </span>
                          {inv.journalVoucherNo && (
                            <span className="text-[10px] font-mono text-slate-500">
                              سند {toPersianDigits(inv.journalVoucherNo)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handlePrintA4(inv)}
                            title="چاپ فاکتور (A4)"
                            className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            <Printer className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePrintThermal(inv)}
                            title="چاپ فیش پرینتر (۸۰mm)"
                            className="p-1.5 rounded-lg text-sky-600 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-950/40"
                          >
                            <Receipt className="h-3.5 w-3.5" />
                          </button>
                          {!isReversed && canApprove && (
                            <button
                              type="button"
                              onClick={() => {
                                setReverseTarget(inv);
                                setReverseReason('');
                              }}
                              title="برگشت فاکتور و اصلاح انبار/سند"
                              className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Reversal Modal */}
      {reverseTarget && (
        <UnifiedModal
          isOpen={Boolean(reverseTarget)}
          onClose={() => setReverseTarget(null)}
          title={`برگشت فاکتور فروش ضایعات ${toPersianDigits(reverseTarget.invoiceNo)}`}
          size="md"
        >
          <div className="space-y-4 text-right" dir="rtl">
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 p-3 text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
              با تأیید این عملیات، سند حسابداری فروش ضایعات به‌صورت خودکار برگشت خورده و موجودی اقلام فروخته‌شده به انبار{' '}
              <strong>{reverseTarget.warehouseName}</strong> بازگردانده می‌شود.
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                علت برگشت فاکتور *
              </label>
              <textarea
                rows={3}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="مثلاً اصلاح وزن واقعی یا لغو تحویل توسط خریدار..."
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <ErpButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setReverseTarget(null)}
                disabled={busy}
              >
                انصراف
              </ErpButton>
              <ErpButton
                type="button"
                variant="danger"
                size="sm"
                onClick={handleConfirmReverse}
                disabled={busy}
                icon={<RotateCcw className="h-4 w-4" />}
              >
                {busy ? 'در حال برگشت سند...' : 'تأیید برگشت فاکتور'}
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};

export default WasteSalesPanel;
