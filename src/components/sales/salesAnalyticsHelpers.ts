import { toPersianDigits } from '../../utils/persianUtils';

export interface SalesAnalyticsTxLike {
  id: string;
  invoiceNumber?: string;
  customerName?: string;
  productId: string;
  productName: string;
  productCode?: string;
  categoryId: string;
  categoryName: string;
  dateStr: string;
  dayOfMonth: number;
  weekday: string;
  hour: number;
  qtySold: number;
  unitPrice?: number;
  discount?: number;
  salesAmount: number;
  month?: number;
  year?: number;
  isReturn?: boolean;
  sourceSystem?: string;
  sourceLabel?: string;
}

export interface MomDeltaResult {
  pct: number | null;
  direction: 'up' | 'down' | 'flat';
  prevValue: number;
}

export function calcMomDelta(current: number, prev: number): MomDeltaResult {
  const curVal = Number.isFinite(current) ? current : 0;
  const prevVal = Number.isFinite(prev) ? prev : 0;
  if (prevVal <= 0) {
    return { pct: null, direction: 'flat', prevValue: prevVal };
  }
  const pct = Math.round(((curVal - prevVal) / prevVal) * 1000) / 10;
  return {
    pct,
    direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat',
    prevValue: prevVal,
  };
}

export type AbcClass = 'A' | 'B' | 'C';

export interface ProductPerformanceRow {
  id: string;
  name: string;
  code: string;
  categoryName: string;
  amount: number;
  qty: number;
  unit: string;
  invoiceCount: number;
  sharePct: number;
  cumSharePct: number;
  abcClass: AbcClass;
  isZeroSale: boolean;
}

export interface AbcClassificationResult {
  ranked: ProductPerformanceRow[];
  bestSellers: ProductPerformanceRow[];
  worstSellers: ProductPerformanceRow[];
  slowMoving: ProductPerformanceRow[];
  counts: { A: number; B: number; C: number; zero: number };
  totalPositiveRevenue: number;
}

function round2(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

export function computeAbcClassification(
  rows: Array<{
    id: string;
    name: string;
    code: string;
    categoryName: string;
    amount: number;
    qty: number;
    unit: string;
    invoiceCount: number;
  }>,
  slowMovingQtyThreshold = 2
): AbcClassificationResult {
  const sorted = [...rows].sort((a, b) => b.amount - a.amount);
  const totalPositiveRevenue = sorted.reduce(
    (sum, item) => sum + (item.amount > 0 ? item.amount : 0),
    0
  );

  let cumulative = 0;
  const counts = { A: 0, B: 0, C: 0, zero: 0 };

  const ranked: ProductPerformanceRow[] = sorted.map((item) => {
    const isPositive = item.amount > 0;
    const sharePct =
      totalPositiveRevenue > 0 && isPositive
        ? round2((item.amount / totalPositiveRevenue) * 100)
        : 0;

    if (totalPositiveRevenue > 0 && isPositive) {
      const prevCumPct = (cumulative / totalPositiveRevenue) * 100;
      cumulative += item.amount;
      const cumSharePct = round2(Math.min(100, (cumulative / totalPositiveRevenue) * 100));
      let abcClass: AbcClass = 'C';
      if (prevCumPct < 80) abcClass = 'A';
      else if (prevCumPct < 95) abcClass = 'B';
      counts[abcClass] += 1;
      return {
        ...item,
        amount: round2(item.amount),
        qty: round2(item.qty),
        sharePct,
        cumSharePct,
        abcClass,
        isZeroSale: false,
      };
    }

    counts.C += 1;
    if (item.amount === 0 && item.qty === 0) counts.zero += 1;
    return {
      ...item,
      amount: round2(item.amount),
      qty: round2(item.qty),
      sharePct: 0,
      cumSharePct: totalPositiveRevenue > 0 ? 100 : 0,
      abcClass: 'C',
      isZeroSale: item.amount === 0 && item.qty === 0,
    };
  });

  const bestSellers = ranked.filter((p) => p.amount > 0).slice(0, 10);
  const worstSellers = [...ranked].reverse().slice(0, 10);
  const slowMoving = ranked
    .filter((p) => p.amount <= 0 || p.qty <= slowMovingQtyThreshold)
    .sort((a, b) => a.qty - b.qty || a.amount - b.amount);

  return {
    ranked,
    bestSellers,
    worstSellers,
    slowMoving,
    counts,
    totalPositiveRevenue: round2(totalPositiveRevenue),
  };
}

export interface MarketBasketPair {
  key: string;
  productAId: string;
  productAName: string;
  productBId: string;
  productBName: string;
  pairCount: number;
  shareOfMultiItemPct: number;
}

export interface MarketBasketResult {
  pairs: MarketBasketPair[];
  totalInvoices: number;
  multiItemInvoices: number;
}

export function computeMarketBasketPairs(
  txs: SalesAnalyticsTxLike[],
  getCleanInvoiceNumber: (inv?: string) => string | null,
  limit = 12
): MarketBasketResult {
  const invoiceItems = new Map<string, Map<string, string>>();

  for (const tx of txs) {
    if (tx.isReturn || tx.salesAmount < 0 || tx.qtySold <= 0) continue;
    const cleanInv = getCleanInvoiceNumber(tx.invoiceNumber);
    if (!cleanInv) continue;
    const invKey = cleanInv.toLowerCase();
    let productsInInv = invoiceItems.get(invKey);
    if (!productsInInv) {
      productsInInv = new Map<string, string>();
      invoiceItems.set(invKey, productsInInv);
    }
    if (tx.productId && !productsInInv.has(tx.productId)) {
      productsInInv.set(tx.productId, tx.productName || tx.productId);
    }
  }

  let multiItemInvoices = 0;
  const pairCounts = new Map<
    string,
    { aId: string; aName: string; bId: string; bName: string; count: number }
  >();

  invoiceItems.forEach((itemsMap) => {
    if (itemsMap.size < 2) return;
    multiItemInvoices += 1;
    const entries = Array.from(itemsMap.entries()).sort((a, b) =>
      a[0].localeCompare(b[0])
    );
    // Bound huge wholesale invoices to avoid quadratic blowup
    const capped = entries.length > 40 ? entries.slice(0, 40) : entries;
    for (let i = 0; i < capped.length; i += 1) {
      for (let j = i + 1; j < capped.length; j += 1) {
        const [aId, aName] = capped[i];
        const [bId, bName] = capped[j];
        const key = `${aId}__${bId}`;
        const existing = pairCounts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          pairCounts.set(key, { aId, aName, bId, bName, count: 1 });
        }
      }
    }
  });

  const pairs = Array.from(pairCounts.entries())
    .map(([key, item]) => ({
      key,
      productAId: item.aId,
      productAName: item.aName,
      productBId: item.bId,
      productBName: item.bName,
      pairCount: item.count,
      shareOfMultiItemPct:
        multiItemInvoices > 0
          ? round2((item.count / multiItemInvoices) * 100)
          : 0,
    }))
    .sort((a, b) => b.pairCount - a.pairCount || a.productAName.localeCompare(b.productAName))
    .slice(0, limit);

  return {
    pairs,
    totalInvoices: invoiceItems.size,
    multiItemInvoices,
  };
}

export interface ChannelBreakdownRow {
  key: string;
  label: string;
  netSales: number;
  grossSales: number;
  discountTotal: number;
  returnTotal: number;
  returnRowCount: number;
  invoiceCount: number;
  sharePct: number;
}

export interface ChannelBreakdownResult {
  hasSourceMetadata: boolean;
  hasDiscountOrReturnData: boolean;
  rows: ChannelBreakdownRow[];
  totalGrossSales: number;
  totalNetSales: number;
  totalDiscount: number;
  totalReturns: number;
  discountRatioPct: number;
  returnRatioPct: number;
}

function resolveChannelMeta(tx: SalesAnalyticsTxLike): { key: string; label: string; hasMeta: boolean } {
  const sys = String(tx.sourceSystem || '').trim().toLowerCase();
  const lbl = String(tx.sourceLabel || '').trim();

  if (sys === 'sepidar' || lbl.includes('سپیدار')) {
    return { key: 'sepidar', label: 'سپیدار', hasMeta: true };
  }
  if (sys === 'online_store' || lbl.includes('آنلاین') || lbl.includes('سایت')) {
    return { key: 'online_store', label: 'فروشگاه آنلاین', hasMeta: true };
  }
  if (sys === 'erp_pos' || lbl.includes('صندوق') || lbl.includes('POS')) {
    return { key: 'erp_pos', label: 'صندوق فروش (POS)', hasMeta: true };
  }
  if (sys === 'erp') {
    return { key: 'erp', label: lbl || 'ثبت در ERP', hasMeta: true };
  }
  if (lbl) {
    return { key: lbl, label: lbl, hasMeta: true };
  }
  return { key: 'unknown', label: 'نامشخص (داده قدیمی/دستی)', hasMeta: false };
}

export function computeChannelBreakdown(
  txs: SalesAnalyticsTxLike[],
  getCleanInvoiceNumber: (inv?: string) => string | null
): ChannelBreakdownResult {
  let hasSourceMetadata = false;
  let totalDiscount = 0;
  let totalReturns = 0;
  let totalGrossSales = 0;
  let totalNetSales = 0;

  const buckets = new Map<
    string,
    {
      label: string;
      netSales: number;
      grossSales: number;
      discountTotal: number;
      returnTotal: number;
      returnRowCount: number;
      invoices: Set<string>;
    }
  >();

  for (const tx of txs) {
    const ch = resolveChannelMeta(tx);
    if (ch.hasMeta) hasSourceMetadata = true;

    let bucket = buckets.get(ch.key);
    if (!bucket) {
      bucket = {
        label: ch.label,
        netSales: 0,
        grossSales: 0,
        discountTotal: 0,
        returnTotal: 0,
        returnRowCount: 0,
        invoices: new Set<string>(),
      };
      buckets.set(ch.key, bucket);
    }

    const amount = Number(tx.salesAmount || 0);
    const discount = Number(tx.discount || 0);
    const isReturnRow = Boolean(tx.isReturn) || amount < 0;

    bucket.netSales += amount;
    totalNetSales += amount;

    if (isReturnRow) {
      const absAmt = Math.abs(amount);
      bucket.returnTotal += absAmt;
      bucket.returnRowCount += 1;
      totalReturns += absAmt;
    } else {
      bucket.grossSales += amount + (discount > 0 ? discount : 0);
      totalGrossSales += amount + (discount > 0 ? discount : 0);
    }

    if (discount > 0) {
      bucket.discountTotal += discount;
      totalDiscount += discount;
    }

    const cleanInv = getCleanInvoiceNumber(tx.invoiceNumber);
    const invKey = cleanInv
      ? cleanInv.toLowerCase()
      : `fb-${tx.dateStr}-${tx.hour}-${(tx.customerName || '').trim()}`;
    bucket.invoices.add(invKey);
  }

  const netBasis = Array.from(buckets.values()).reduce(
    (sum, b) => sum + (b.netSales > 0 ? b.netSales : 0),
    0
  );

  const rows: ChannelBreakdownRow[] = Array.from(buckets.entries())
    .map(([key, b]) => ({
      key,
      label: b.label,
      netSales: round2(b.netSales),
      grossSales: round2(b.grossSales),
      discountTotal: round2(b.discountTotal),
      returnTotal: round2(b.returnTotal),
      returnRowCount: b.returnRowCount,
      invoiceCount: b.invoices.size,
      sharePct: netBasis > 0 && b.netSales > 0 ? round2((b.netSales / netBasis) * 100) : 0,
    }))
    .sort((a, b) => b.netSales - a.netSales);

  return {
    hasSourceMetadata,
    hasDiscountOrReturnData: totalDiscount > 0 || totalReturns > 0,
    rows,
    totalGrossSales: round2(totalGrossSales),
    totalNetSales: round2(totalNetSales),
    totalDiscount: round2(totalDiscount),
    totalReturns: round2(totalReturns),
    discountRatioPct: totalGrossSales > 0 ? round2((totalDiscount / totalGrossSales) * 100) : 0,
    returnRatioPct: totalGrossSales > 0 ? round2((totalReturns / totalGrossSales) * 100) : 0,
  };
}

export type SalesExportType = 'transactions' | 'products' | 'categories' | 'heatmap';

export interface SalesExportPayload {
  periodId: string;
  monthLabel: string;
  transactions: SalesAnalyticsTxLike[];
  productCodeMap: Record<string, string>;
  productRows: ProductPerformanceRow[];
  categoryRows: Array<{
    name: string;
    qty: number;
    unit: string;
    amount: number;
    percentage: number;
  }>;
  weekdaysOrdered: string[];
  weekdayHourHeatmap: Record<string, Record<number, { amount: number; qty: number }>>;
}

export async function exportSalesWorkbook(
  type: SalesExportType,
  payload: SalesExportPayload
): Promise<void> {
  const XLSX = await import('xlsx');
  let sheetName = 'SalesData';
  let fileName = `فروش_${payload.periodId}.xlsx`;
  let rows: Record<string, string | number>[] = [];

  if (type === 'transactions') {
    sheetName = 'تراکنش‌های فروش';
    fileName = `تراکنش‌های_فروش_${payload.periodId}_${payload.monthLabel}.xlsx`;
    rows = payload.transactions.map((tx) => ({
      'شماره فاکتور': tx.invoiceNumber || `F-${tx.dayOfMonth}-${tx.hour}`,
      'مشتری / خریدار': tx.customerName || 'مشتری عمومی',
      'منبع ثبت': tx.sourceLabel || 'نامشخص',
      'کد کالا': payload.productCodeMap[tx.productId] || tx.productCode || 'ـ',
      'تاریخ': tx.dateStr,
      'روز هفته': tx.weekday,
      'نام کالا': tx.productName,
      'گروه کالا': tx.categoryName,
      'ساعت': tx.hour,
      'تعداد فروش': round2(tx.qtySold),
      'تخفیف (ریال)': round2(tx.discount || 0),
      'مبلغ فروش (ریال)': round2(tx.salesAmount),
      'نوع ردیف': tx.isReturn || tx.salesAmount < 0 ? 'مرجوعی' : 'فروش',
    }));
  } else if (type === 'products') {
    sheetName = 'عملکرد کالاها و ABC';
    fileName = `عملکرد_کالاها_ABC_${payload.periodId}_${payload.monthLabel}.xlsx`;
    rows = payload.productRows.map((p, idx) => ({
      'رتبه': idx + 1,
      'کد کالا': p.code,
      'نام کالا': p.name,
      'دپارتمان': p.categoryName,
      'کلاس ABC': p.abcClass,
      'تعداد فاکتور': p.invoiceCount,
      'تعداد فروش': p.qty,
      'واحد': p.unit,
      'مبلغ فروش (ریال)': p.amount,
      'سهم از فروش (%)': p.sharePct,
      'سهم تجمعی (%)': p.cumSharePct,
    }));
  } else if (type === 'categories') {
    sheetName = 'خلاصه دپارتمان‌ها';
    fileName = `خلاصه_دپارتمان_فروش_${payload.periodId}_${payload.monthLabel}.xlsx`;
    rows = payload.categoryRows.map((c, idx) => ({
      'رتبه': idx + 1,
      'دپارتمان تولیدی': c.name,
      'مقدار فروش': round2(c.qty),
      'واحد': c.unit,
      'مبلغ فروش (ریال)': round2(c.amount),
      'سهم بازاری (%)': round2(c.percentage),
    }));
  } else {
    sheetName = 'هیت‌مپ روز و ساعت';
    fileName = `هیت‌مپ_ساعت_روزهفته_${payload.periodId}_${payload.monthLabel}.xlsx`;
    rows = payload.weekdaysOrdered.map((wd) => {
      const record: Record<string, string | number> = { 'روز هفته': wd };
      for (let h = 0; h < 24; h += 1) {
        const cell = payload.weekdayHourHeatmap[wd]?.[h] || { amount: 0, qty: 0 };
        record[`ساعت ${toPersianDigits(h)}`] = round2(cell.amount);
      }
      return record;
    });
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!views'] = [{ rightToLeft: true }];

  // Auto-size columns reasonably for readability
  if (rows.length > 0) {
    const keys = Object.keys(rows[0]);
    ws['!cols'] = keys.map((k) => {
      const maxLen = Math.max(
        k.length,
        ...rows.slice(0, 200).map((r) => String(r[k] ?? '').length)
      );
      return { wch: Math.min(36, Math.max(10, maxLen + 3)) };
    });
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
  const blob = new Blob([wbout], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.URL.revokeObjectURL(url);
}
