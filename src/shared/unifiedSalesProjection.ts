import type { Product, ProductCategory, ProductSale, SalesTransaction } from '../types.ts';
import type { PosInvoiceRecord, PosInvoiceSourceSystem } from './erpOperations.ts';
import { jalaliToGregorianYmd } from './cashbackWallet.ts';

const PERSIAN_WEEKDAYS = [
  'یکشنبه',
  'دوشنبه',
  'سه‌شنبه',
  'چهارشنبه',
  'پنج‌شنبه',
  'جمعه',
  'شنبه',
];

function toEnDigits(str: string): string {
  return String(str || '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

export function getSourceLabelForSystem(sourceSystem?: PosInvoiceSourceSystem | string | null): string {
  if (sourceSystem === 'sepidar') return 'سپیدار';
  if (sourceSystem === 'online_store') return 'فروشگاه آنلاین';
  return 'صندوق ERP';
}

export function parseSaleDateParts(saleDateRaw: string): {
  dateStr: string;
  year: number;
  month: number;
  day: number;
  weekday: string;
} {
  const cleaned = toEnDigits(String(saleDateRaw || '').trim()).replace(/-/g, '/');
  const m = cleaned.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) {
    return { dateStr: cleaned || '1404/01/01', year: 1404, month: 1, day: 1, weekday: 'شنبه' };
  }
  const year = Number(m[1]);
  const month = Math.min(12, Math.max(1, Number(m[2])));
  const day = Math.min(31, Math.max(1, Number(m[3])));
  const dateStr = `${year}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`;

  let weekday = 'شنبه';
  try {
    const g = jalaliToGregorianYmd(year, month, day);
    const dt = new Date(Date.UTC(g.gy, g.gm - 1, g.gd, 12, 0, 0));
    if (!Number.isNaN(dt.getTime())) {
      weekday = PERSIAN_WEEKDAYS[dt.getUTCDay()] || 'شنبه';
    }
  } catch {
    weekday = 'شنبه';
  }

  return { dateStr, year, month, day, weekday };
}

export function parseSaleTimeAndHour(saleTimeRaw?: string | null): { time: string; hour: number } {
  const cleaned = toEnDigits(String(saleTimeRaw || '').trim());
  const m = cleaned.match(/(\d{1,2}):(\d{1,2})/);
  if (!m) return { time: '12:00', hour: 12 };
  const h = Math.min(23, Math.max(0, Number(m[1])));
  const min = Math.min(59, Math.max(0, Number(m[2])));
  return {
    time: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`,
    hour: h,
  };
}

function roundQty4(val: number): number {
  return Math.round((Number(val) || 0) * 10000) / 10000;
}

function roundRial(val: number): number {
  return Math.round(Number(val) || 0);
}

export type ProjectionProductLite = Pick<Product, 'id' | 'code' | 'accountId' | 'name' | 'categoryId'> & {
  sepidarSourceId?: string;
};

export type ProjectionCategoryLite = Pick<ProductCategory, 'id' | 'name'>;

export interface ProductSalesAggBucket {
  productId: string;
  year: number;
  month: number;
  qtySold: number;
  discount: number;
  netSalesAmount: number;
  hasSepidar: boolean;
  hasNonSepidar: boolean;
}

function normalizeProductCodeKey(raw: unknown): string {
  const s = toEnDigits(String(raw ?? '').trim()).replace(/\s+/g, '').toLowerCase();
  if (!s) return '';
  if (/^\d+$/.test(s)) {
    const stripped = s.replace(/^0+/, '');
    return stripped || '0';
  }
  return s;
}

function normalizeProductNameKey(raw: unknown): string {
  return toEnDigits(String(raw ?? '').trim())
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\u200c\u200f\u00a0]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export interface SalesProjectionContext {
  periodId: string;
  productById: Map<string, ProjectionProductLite>;
  productByCode: Map<string, ProjectionProductLite>;
  productByNormCode: Map<string, ProjectionProductLite>;
  productByNormName: Map<string, ProjectionProductLite>;
  productBySepidarId: Map<string, ProjectionProductLite>;
  catNameById: Map<string, string>;
  productSalesAgg: Map<string, ProductSalesAggBucket>;
}

export function createSalesProjectionContext(params: {
  products: ProjectionProductLite[];
  categories: ProjectionCategoryLite[];
  periodId: string;
}): SalesProjectionContext {
  const { products, categories, periodId } = params;

  const productById = new Map<string, ProjectionProductLite>();
  const productByCode = new Map<string, ProjectionProductLite>();
  const productByNormCode = new Map<string, ProjectionProductLite>();
  const productByNormName = new Map<string, ProjectionProductLite>();
  const productBySepidarId = new Map<string, ProjectionProductLite>();
  const ambiguousNormCodes = new Set<string>();
  const registerNormCode = (key: string, p: ProjectionProductLite) => {
    if (!key) return;
    if (ambiguousNormCodes.has(key)) return;
    const prev = productByNormCode.get(key);
    if (prev && prev.id !== p.id) {
      productByNormCode.delete(key);
      ambiguousNormCodes.add(key);
      return;
    }
    productByNormCode.set(key, p);
  };

  for (const p of products || []) {
    if (!p?.id) continue;
    productById.set(p.id, p);
    if (p.code) {
      const c = String(p.code).trim();
      productByCode.set(c, p);
      registerNormCode(normalizeProductCodeKey(c), p);
    }
    if (p.accountId) {
      const ac = String(p.accountId).trim();
      if (!productByCode.has(ac)) productByCode.set(ac, p);
      registerNormCode(normalizeProductCodeKey(ac), p);
    }
    if (p.sepidarSourceId) {
      const sepId = String(p.sepidarSourceId).trim();
      if (sepId) productBySepidarId.set(sepId, p);
    }
    if (p.name) {
      const nn = normalizeProductNameKey(p.name);
      if (nn && !productByNormName.has(nn)) productByNormName.set(nn, p);
    }
  }

  const catNameById = new Map<string, string>();
  for (const c of categories || []) {
    if (c?.id) catNameById.set(c.id, c.name);
  }

  return {
    periodId,
    productById,
    productByCode,
    productByNormCode,
    productByNormName,
    productBySepidarId,
    catNameById,
    productSalesAgg: new Map<string, ProductSalesAggBucket>(),
  };
}

/**
 * Projects a single batch of `pos_invoices` into `SalesTransaction[]` and folds them
 * into `ctx.productSalesAgg` so large periods can be streamed in constant memory.
 */
export function projectPosInvoicesBatch(
  invoices: PosInvoiceRecord[],
  ctx: SalesProjectionContext
): SalesTransaction[] {
  const {
    periodId,
    productById,
    productByCode,
    productByNormCode,
    productByNormName,
    productBySepidarId,
    catNameById,
    productSalesAgg,
  } = ctx;
  const batchTxs: SalesTransaction[] = [];

  for (const inv of invoices || []) {
    if (!inv || inv.periodId !== periodId) continue;
    if (inv.status === 'suspended' || inv.status === 'voided') continue;

    const isChildPartialReturn = Boolean(inv.originalInvoiceId || inv.parentInvoiceId);
    const isReturnDocument = Boolean(inv.isReturnDoc) || isChildPartialReturn;
    const hasChildReturnDocs = Array.isArray(inv.childReturnIds) && inv.childReturnIds.length > 0;

    // A full-return parent invoice (status === 'returned', NOT itself a return doc, and with no child return docs) nets to 0
    if (inv.status === 'returned' && !isReturnDocument && !hasChildReturnDocs) continue;

    const sign = isReturnDocument ? -1 : 1;
    const sourceSystem: PosInvoiceSourceSystem = inv.sourceSystem || 'erp_pos';
    const sourceLabel = inv.sourceLabel || getSourceLabelForSystem(sourceSystem);

    const { dateStr, year, month, day, weekday } = parseSaleDateParts(inv.saleDate);
    const { time, hour } = parseSaleTimeAndHour(inv.saleTime);

    const lines = Array.isArray(inv.lines) ? inv.lines : [];
    lines.forEach((ln, idx) => {
      if (!ln) return;
      const rawQty = Math.abs(Number(ln.qty ?? ln.baseStockQty ?? 0));
      const rawNet = Math.abs(Number(ln.lineNet ?? ln.lineGross ?? 0));
      const rawGross = Math.abs(Number(ln.lineGross ?? (rawQty * Number(ln.unitPrice || 0))));
      const rawDiscount = Math.abs(
        Number(
          ln.totalLineDiscount !== undefined
            ? ln.totalLineDiscount
            : (Number(ln.lineDiscount || 0) + Number(ln.allocatedInvoiceDiscount || 0))
        )
      );

      if (rawQty === 0 && rawNet === 0 && rawGross === 0) return;

      const rawProdId = ln.productId ? String(ln.productId).trim() : '';
      const rawProdCode = ln.productCode ? String(ln.productCode).trim() : '';
      const rawProdName = ln.productName ? String(ln.productName).trim() : '';
      const sepIdFromFallback = rawProdId.startsWith('sep-item-') ? rawProdId.slice('sep-item-'.length) : '';
      const normCode = normalizeProductCodeKey(rawProdCode);
      const normName = normalizeProductNameKey(rawProdName);

      const resolvedProduct =
        (rawProdId ? productById.get(rawProdId) : undefined) ||
        (sepIdFromFallback ? productBySepidarId.get(sepIdFromFallback) : undefined) ||
        (rawProdCode ? productByCode.get(rawProdCode) : undefined) ||
        (rawProdCode ? productBySepidarId.get(rawProdCode) : undefined) ||
        (normCode ? productByNormCode.get(normCode) : undefined) ||
        (normName ? productByNormName.get(normName) : undefined);

      const qtySold = roundQty4(rawQty * sign);
      const discount = roundRial(rawDiscount * sign);
      const salesAmount = roundRial(rawNet * sign);
      const unitPrice = roundRial(ln.unitPrice || (rawQty > 0 ? rawGross / rawQty : 0));
      const categoryId = resolvedProduct?.categoryId;
      const categoryName = categoryId ? catNameById.get(categoryId) : undefined;
      const resolvedProductId = resolvedProduct?.id || rawProdId || undefined;

      const tx: SalesTransaction = {
        id: `uni-stx-${inv.id}-${ln.lineId || idx + 1}`,
        periodId,
        posInvoiceId: inv.id,
        invoiceNumber: inv.externalSourceCode || inv.invoiceNo,
        customerName: inv.customerName || 'مشتری عمومی',
        customerCode: inv.customerCode || undefined,
        productCode: resolvedProduct?.accountId || resolvedProduct?.code || rawProdCode || 'ITEM',
        dateStr,
        productName: resolvedProduct?.name || ln.productName || 'کالا',
        categoryName,
        qtySold,
        unitPrice,
        discount,
        salesAmount,
        time,
        hour,
        dayOfMonth: day,
        weekday,
        productId: resolvedProductId,
        categoryId,
        month,
        year,
        isReturn: sign < 0,
        sourceSystem: sourceSystem === 'sepidar' ? 'sepidar' : sourceSystem === 'online_store' ? 'erp' : 'erp',
        sourceLabel,
        sepidarSourceId: sourceSystem === 'sepidar' ? (inv.externalSourceId || inv.id) : undefined,
        sepidarSourceCode: sourceSystem === 'sepidar' ? (inv.externalSourceCode || inv.invoiceNo) : undefined,
      };

      batchTxs.push(tx);

      if (tx.productId && tx.month && tx.year) {
        const key = `${tx.year}-${String(tx.month).padStart(2, '0')}::${tx.productId}`;
        const cur = productSalesAgg.get(key) || {
          productId: tx.productId,
          year: tx.year,
          month: tx.month,
          qtySold: 0,
          discount: 0,
          netSalesAmount: 0,
          hasSepidar: false,
          hasNonSepidar: false,
        };
        cur.qtySold += Number(tx.qtySold || 0);
        cur.discount += Number(tx.discount || 0);
        cur.netSalesAmount += Number(tx.salesAmount || 0);
        if (tx.sourceSystem === 'sepidar') cur.hasSepidar = true;
        else cur.hasNonSepidar = true;
        productSalesAgg.set(key, cur);
      }
    });
  }

  return batchTxs;
}

export function finalizeProductSalesFromContext(ctx: SalesProjectionContext): ProductSale[] {
  const { periodId, productSalesAgg } = ctx;
  const productSales: ProductSale[] = [];
  for (const [key, v] of productSalesAgg.entries()) {
    const qty = roundQty4(v.qtySold);
    const discount = roundRial(v.discount);
    const net = roundRial(v.netSalesAmount);
    const pre = roundRial(net + discount);
    const ym = `${v.year}-${String(v.month).padStart(2, '0')}`;
    const isPureSepidar = v.hasSepidar && !v.hasNonSepidar;
    productSales.push({
      id: `uni-psale-${periodId}-${ym}-${v.productId}`,
      salesPeriodId: `uni-sp-${ym}`,
      periodId,
      productId: v.productId,
      qtySold: qty,
      discount,
      preDiscountAmount: pre,
      netSalesAmount: net,
      month: v.month,
      year: v.year,
      sourceSystem: isPureSepidar ? 'sepidar' : 'erp',
      sourceLabel: isPureSepidar ? 'سپیدار' : v.hasSepidar ? 'یکپارچه (ERP + سپیدار)' : 'یکپارچه فروش',
      sepidarSourceId: isPureSepidar ? key : undefined,
    });
  }
  return productSales;
}

/**
 * Pure, deterministic projection engine:
 * Takes ALL `pos_invoices` (ERP POS + Sepidar + Online Store) for a period and builds:
 *   1. `salesTransactions` (line-level facts for Sales Analysis, CRM, SMS, Reconciliation, Online History)
 *   2. `productSales` (monthly per-product aggregates for COGS, Profit/Loss, Performance Comparison)
 *
 * Rules:
 * - `suspended` and `voided` invoices are excluded.
 * - Full-return parent invoices (`status === 'returned'` with no `originalInvoiceId` and not `isReturnDoc`)
 *   have zero net sales impact and are excluded.
 * - Partial-return child invoices (`originalInvoiceId` set) and Sepidar return invoices (`isReturnDoc === true`)
 *   are projected with negative quantities/amounts (`isReturn: true`) so net totals are exact.
 */
export function buildSalesProjectionsFromPosInvoices(params: {
  invoices: PosInvoiceRecord[];
  products: ProjectionProductLite[];
  categories: ProjectionCategoryLite[];
  periodId: string;
}): {
  salesTransactions: SalesTransaction[];
  productSales: ProductSale[];
} {
  const ctx = createSalesProjectionContext({
    products: params.products,
    categories: params.categories,
    periodId: params.periodId,
  });
  const salesTransactions = projectPosInvoicesBatch(params.invoices || [], ctx);
  const productSales = finalizeProductSalesFromContext(ctx);
  return { salesTransactions, productSales };
}
