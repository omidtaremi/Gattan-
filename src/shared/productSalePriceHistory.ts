import type { Product, ProductSalePriceChangeSource, ProductSalePriceHistoryEntry } from '../types.ts';
import { formatIranJalaliDateTime } from './cashbackWallet.ts';

export const PRODUCT_SALE_PRICE_SOURCE_LABELS: Record<ProductSalePriceChangeSource, string> = {
  manual: 'ویرایش دستی محصول',
  excel_import: 'ورود اکسل کاتالوگ',
  cogs_pricing: 'تأیید قیمت مصوب (COGS)',
  sepidar_sync: 'همگام‌سازی قیمت سپیدار',
  initial: 'قیمت پایه اولیه',
};

const MAX_SALE_PRICE_HISTORY_ENTRIES = 200;

function toSafeRial(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n);
}

function makeHistoryId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Pure helper: Computes the next `salePriceHistory` array whenever a Product is created
 * or its `salePrice` changes across ANY channel (manual edit, Excel import, COGS pricing, Sepidar sync).
 *
 * Guarantees:
 * - No duplicate entry when `previousPrice === newPrice`.
 * - If an existing product had a positive `salePrice` with empty history before its first tracked change,
 *   automatically records a baseline initial entry so the first change retains complete audit context.
 * - Caps stored history at 200 newest entries.
 */
export function appendProductSalePriceHistory(params: {
  existingHistory?: ProductSalePriceHistoryEntry[];
  previousPrice?: number | null;
  newPrice: number;
  source: ProductSalePriceChangeSource;
  changedBy?: string;
  note?: string;
  isInitialCreate?: boolean;
  nowIso?: string;
}): ProductSalePriceHistoryEntry[] {
  const existing = Array.isArray(params.existingHistory) ? [...params.existingHistory] : [];
  const nextPrice = toSafeRial(params.newPrice);
  const prevPrice = params.isInitialCreate ? null : toSafeRial(params.previousPrice ?? 0);
  const nowIso = params.nowIso || new Date().toISOString();
  const changedAtJalali = formatIranJalaliDateTime(nowIso);
  const cleanChangedBy = String(params.changedBy || '').trim() || undefined;
  const cleanNote = String(params.note || '').trim() || undefined;

  if (params.isInitialCreate) {
    if (nextPrice <= 0) return existing;
    const entry: ProductSalePriceHistoryEntry = {
      id: makeHistoryId('sph_init'),
      previousPrice: null,
      newPrice: nextPrice,
      priceDiff: 0,
      priceDiffPercent: null,
      changedAtIso: nowIso,
      changedAtJalali,
      source: params.source || 'initial',
      sourceLabel: PRODUCT_SALE_PRICE_SOURCE_LABELS[params.source || 'initial'] || 'ثبت اولیه محصول',
      changedBy: cleanChangedBy,
      note: cleanNote || 'ثبت قیمت فروش اولیه محصول',
    };
    return [...existing, entry].slice(-MAX_SALE_PRICE_HISTORY_ENTRIES);
  }

  // No-op if price did not change
  if (prevPrice === nextPrice) {
    return existing;
  }

  const nextList = [...existing];

  // Seed baseline record if this is the very first tracked change on a product that already had a price
  if (nextList.length === 0 && prevPrice !== null && prevPrice > 0) {
    const baselineIso = new Date(Math.max(0, new Date(nowIso).getTime() - 1000)).toISOString();
    nextList.push({
      id: makeHistoryId('sph_base'),
      previousPrice: null,
      newPrice: prevPrice,
      priceDiff: 0,
      priceDiffPercent: null,
      changedAtIso: baselineIso,
      changedAtJalali: formatIranJalaliDateTime(baselineIso),
      source: 'initial',
      sourceLabel: PRODUCT_SALE_PRICE_SOURCE_LABELS.initial,
      note: 'قیمت فروش پایه پیش از اولین تغییر ثبت‌شده',
    });
  }

  const effectivePrev = prevPrice ?? 0;
  const priceDiff = nextPrice - effectivePrev;
  const priceDiffPercent =
    effectivePrev > 0 ? Number(((priceDiff / effectivePrev) * 100).toFixed(2)) : null;

  nextList.push({
    id: makeHistoryId('sph'),
    previousPrice: prevPrice,
    newPrice: nextPrice,
    priceDiff,
    priceDiffPercent,
    changedAtIso: nowIso,
    changedAtJalali,
    source: params.source,
    sourceLabel: PRODUCT_SALE_PRICE_SOURCE_LABELS[params.source] || 'تغییر قیمت فروش',
    changedBy: cleanChangedBy,
    note: cleanNote,
  });

  return nextList.slice(-MAX_SALE_PRICE_HISTORY_ENTRIES);
}

export interface ProductSalePriceHistoryDisplayRow extends ProductSalePriceHistoryEntry {
  isVirtualBaseline?: boolean;
}

/**
 * Returns display-ready sale price history sorted newest-first.
 * If a product has no recorded history yet but has a positive `salePrice`,
 * includes a virtual baseline record representing its current catalog price.
 */
export function getEffectiveProductSalePriceHistory(
  product: Pick<Product, 'salePrice' | 'salePriceHistory'> | null | undefined
): ProductSalePriceHistoryDisplayRow[] {
  if (!product) return [];
  const raw = Array.isArray(product.salePriceHistory) ? [...product.salePriceHistory] : [];
  if (raw.length > 0) {
    return raw.sort((a, b) => String(b.changedAtIso || '').localeCompare(String(a.changedAtIso || '')));
  }
  const currentPrice = toSafeRial(product.salePrice);
  if (currentPrice <= 0) return [];
  return [
    {
      id: 'virtual-baseline',
      previousPrice: null,
      newPrice: currentPrice,
      priceDiff: 0,
      priceDiffPercent: null,
      changedAtIso: '',
      changedAtJalali: 'ثبت پایه فعلی',
      source: 'initial',
      sourceLabel: PRODUCT_SALE_PRICE_SOURCE_LABELS.initial,
      note: 'قیمت فروش فعلی کاتالوگ (پیش از ثبت اولین تغییر)',
      isVirtualBaseline: true,
    },
  ];
}
