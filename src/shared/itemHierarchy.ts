/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared Parent / Sub-Item Hierarchy, Aggregation, Conversion Impact Preview,
 * and Daily Estimated Production & Theoretical Material Consumption Engine.
 *
 * Pure functions shared across Frontend & Backend (zero duplicate logic):
 * 1. Parent items own BOM formulas & accounting control accounts.
 * 2. Sub-items carry supplier, packaging, conversion factor, barcode, Saman code & purchase history.
 * 3. Aggregated parent stock = own legacy stock (if any) + sum(sub-item stocks), never double-counted.
 * 4. Daily estimated production is strictly derived from finalized POS sales + EOD surplus/returns
 *    (NEVER from Production Planning schedules).
 */

import type {
  AppDatabase,
  EndOfDaySurplusRecord,
  Item,
  ItemConversionMode,
  Product,
  ProductFormula,
} from '../types.ts';
import type {
  InventoryBalanceRow,
  PosInvoiceRecord,
} from './erpOperations.ts';

export function isSubItem(item?: Item | null): boolean {
  return Boolean(item && item.parentItemId && String(item.parentItemId).trim() !== '');
}

export function getSubItemsOf(items: Item[], parentItemId: string): Item[] {
  const pid = String(parentItemId || '').trim();
  if (!pid) return [];
  return (items || []).filter((i) => i && String(i.parentItemId || '').trim() === pid);
}

export function hasSubItems(items: Item[], itemId: string): boolean {
  return getSubItemsOf(items, itemId).length > 0;
}

export function getParentItemOf(items: Item[], item?: Item | null): Item | null {
  if (!item || !item.parentItemId) return null;
  return (items || []).find((i) => i.id === item.parentItemId) || null;
}

/**
 * Only top-level (parent / standalone) items are eligible for BOM Product Formulas.
 */
export function getFormulaEligibleItems(items: Item[]): Item[] {
  return (items || []).filter((i) => i && !isSubItem(i));
}

/**
 * Items eligible for NEW purchases:
 * - Sub-items are always purchasable.
 * - Standalone items with NO sub-items are purchasable.
 * - Parent items that already have sub-items are excluded from new purchase dropdowns
 *   (so buyers pick the exact supplier/package sub-item and never create duplicate parent stock).
 */
export function getPurchasableItems(items: Item[]): Item[] {
  const parentIdsWithChildren = new Set<string>();
  for (const it of items || []) {
    if (it && it.parentItemId) parentIdsWithChildren.add(String(it.parentItemId));
  }
  return (items || []).filter((it) => it && !parentIdsWithChildren.has(it.id));
}

export interface AggregatedParentBalance {
  parentItemId: string;
  parentItemCode: string;
  parentItemName: string;
  unit: string;
  controlAccountId: string;
  hasSubItems: boolean;
  subItemCount: number;
  ownLegacyQty: number;
  ownLegacyValueRial: number;
  subItemsTotalQty: number;
  subItemsTotalValueRial: number;
  totalQty: number;
  totalValueRial: number;
  weightedAvgUnitCostRial: number;
  breakdown: Array<{
    itemId: string;
    itemCode: string;
    itemName: string;
    isLegacyParent: boolean;
    samanAccountingCode?: string;
    supplierId?: string;
    unit: string;
    qty: number;
    valueRial: number;
    weightedAvgUnitCostRial: number;
  }>;
}

/**
 * Aggregates inventory balances by Parent Item:
 *   Total Qty   = ownLegacyQty + sum(subItem.qty)
 *   Total Value = ownLegacyValueRial + sum(subItem.valueRial)
 * Zero double-counting and 100% preservation of pre-existing legacy parent purchases/stock.
 */
export function aggregateParentItemBalances(
  items: Item[],
  balances: InventoryBalanceRow[]
): AggregatedParentBalance[] {
  const balByItemId = new Map<string, { qty: number; valueRial: number }>();
  for (const b of balances || []) {
    if (b.itemKind !== 'item') continue;
    const prev = balByItemId.get(b.itemId) || { qty: 0, valueRial: 0 };
    prev.qty += Number(b.endingQty || 0);
    prev.valueRial += Number(b.endingValueRial || 0);
    balByItemId.set(b.itemId, prev);
  }

  const topLevelItems = (items || []).filter((i) => i && !isSubItem(i));
  return topLevelItems.map((parent) => {
    const children = getSubItemsOf(items, parent.id);
    const own = balByItemId.get(parent.id) || { qty: 0, valueRial: 0 };
    let subQty = 0;
    let subVal = 0;

    const breakdown: AggregatedParentBalance['breakdown'] = [];
    if (children.length === 0 || Math.abs(own.qty) > 0.00001 || Math.abs(own.valueRial) > 0.5) {
      breakdown.push({
        itemId: parent.id,
        itemCode: parent.code,
        itemName: children.length > 0 ? `${parent.name} (مانده قبلی کالا اصلی)` : parent.name,
        isLegacyParent: children.length > 0,
        samanAccountingCode: parent.samanAccountingCode,
        supplierId: parent.defaultSupplierId,
        unit: parent.unit || 'کیلوگرم',
        qty: Number(own.qty.toFixed(4)),
        valueRial: Math.round(own.valueRial),
        weightedAvgUnitCostRial: own.qty > 0.00001 ? Math.round(own.valueRial / own.qty) : 0,
      });
    }

    for (const child of children) {
      const cb = balByItemId.get(child.id) || { qty: 0, valueRial: 0 };
      subQty += cb.qty;
      subVal += cb.valueRial;
      breakdown.push({
        itemId: child.id,
        itemCode: child.code,
        itemName: child.name,
        isLegacyParent: false,
        samanAccountingCode: child.samanAccountingCode,
        supplierId: child.defaultSupplierId,
        unit: child.unit || parent.unit || 'کیلوگرم',
        qty: Number(cb.qty.toFixed(4)),
        valueRial: Math.round(cb.valueRial),
        weightedAvgUnitCostRial: cb.qty > 0.00001 ? Math.round(cb.valueRial / cb.qty) : 0,
      });
    }

    const totalQty = Number((own.qty + subQty).toFixed(4));
    const totalValueRial = Math.round(own.valueRial + subVal);
    return {
      parentItemId: parent.id,
      parentItemCode: parent.code,
      parentItemName: parent.name,
      unit: parent.unit || 'کیلوگرم',
      controlAccountId: parent.controlAccountId || parent.accountId || '',
      hasSubItems: children.length > 0,
      subItemCount: children.length,
      ownLegacyQty: Number(own.qty.toFixed(4)),
      ownLegacyValueRial: Math.round(own.valueRial),
      subItemsTotalQty: Number(subQty.toFixed(4)),
      subItemsTotalValueRial: Math.round(subVal),
      totalQty,
      totalValueRial,
      weightedAvgUnitCostRial: totalQty > 0.00001 ? Math.round(totalValueRial / totalQty) : 0,
      breakdown,
    };
  });
}

export interface ItemConversionImpactPreview {
  item: Item;
  mode: ItemConversionMode;
  targetParentItem: Item | null;
  affectedFormulas: Array<{ formulaId: string; productId: string; productName: string; qty: number }>;
  affectedPurchaseInvoiceCount: number;
  affectedStockCountRows: number;
  existingSubItems: Item[];
  currentStockQty: number;
  currentStockValueRial: number;
  hasBarcode: boolean;
  hasSamanCode: boolean;
  blockingReasons: string[];
  warnings: string[];
  requiresStrategyChoice: boolean;
}

/**
 * Computes complete pre-conversion impact preview before converting:
 * - Existing standalone Item -> Sub-item under a Parent Item
 * - Existing Sub-item -> Standalone Item
 * Never deletes or mutates past purchases or inventory movements.
 */
export function computeItemConversionImpact(
  db: AppDatabase,
  activePeriodId: string,
  itemId: string,
  mode: ItemConversionMode,
  targetParentItemId?: string | null,
  balanceRow?: InventoryBalanceRow | null
): ItemConversionImpactPreview | null {
  const periodItems = (db.items || []).filter((i) => !i.periodId || i.periodId === activePeriodId);
  const item = periodItems.find((i) => i.id === itemId);
  if (!item) return null;

  const targetParentItem =
    mode === 'to_sub_item' && targetParentItemId
      ? periodItems.find((i) => i.id === targetParentItemId) || null
      : null;

  const existingSubItems = getSubItemsOf(periodItems, item.id);
  const periodProducts = (db.products || []).filter((p) => !p.periodId || p.periodId === activePeriodId);
  const prodNameMap = new Map(periodProducts.map((p) => [p.id, p.name]));

  const affectedFormulas: ItemConversionImpactPreview['affectedFormulas'] = [];
  for (const f of db.productFormulas || []) {
    if (f.periodId && f.periodId !== activePeriodId) continue;
    for (const fi of f.ingredients || []) {
      if (fi.rawMaterialId === item.id || (item.accountId && fi.rawMaterialId === item.accountId)) {
        affectedFormulas.push({
          formulaId: f.id,
          productId: f.productId,
          productName: prodNameMap.get(f.productId) || f.productId,
          qty: Number(fi.quantity || 0),
        });
      }
    }
  }

  const affectedPurchaseInvoiceCount = (db.purchaseInvoices || []).filter(
    (p) =>
      (!p.periodId || p.periodId === activePeriodId) &&
      (p.items || []).some((pi) => pi.itemId === item.id)
  ).length;

  const affectedStockCountRows = (db.stockCounts || []).filter(
    (sc) => (!sc.periodId || sc.periodId === activePeriodId) && sc.itemId === item.id
  ).length;

  const currentStockQty = Number(balanceRow?.endingQty || 0);
  const currentStockValueRial = Math.round(Number(balanceRow?.endingValueRial || 0));
  const hasBarcode = Boolean(item.barcode && item.barcode.trim());
  const hasSamanCode = Boolean(item.samanAccountingCode && item.samanAccountingCode.trim());

  const blockingReasons: string[] = [];
  const warnings: string[] = [];

  if (mode === 'to_sub_item') {
    if (!targetParentItem) {
      blockingReasons.push('باید کالای اصلی مقصد را انتخاب کنید.');
    } else if (targetParentItem.id === item.id) {
      blockingReasons.push('کالا نمی‌تواند زیرکالای خودش باشد.');
    } else if (isSubItem(targetParentItem)) {
      blockingReasons.push('کالای مقصد خودش یک زیرکالا است؛ فقط کالای اصلی می‌تواند والد زیرکالا باشد.');
    } else {
      const srcUnit = String(item.unit || 'کیلویی').trim();
      const dstUnit = String(targetParentItem.unit || 'کیلویی').trim();
      if (srcUnit !== dstUnit) {
        blockingReasons.push(
          `واحد سنجش اصلی کالا (${srcUnit}) با واحد اصلی کالای مقصد (${dstUnit}) یکسان نیست؛ فقط کالاهای با واحد اصلی یکسان قابل تجمیع هستند.`
        );
      }
    }
    if (existingSubItems.length > 0) {
      warnings.push(
        `این کالای اصلی دارای ${existingSubItems.length} زیرکالا است. با تأیید عملیات، تمامی زیرکالاهای آن هم‌سطح به کالای اصلی مقصد منتقل می‌شوند، ارجاعات فرمول‌ها به‌روزرسانی می‌گردد و کالای اصلی قبلی حذف خواهد شد.`
      );
    }
    if (affectedFormulas.length > 0) {
      warnings.push(
        `این کالا در ${affectedFormulas.length} فرمول محصول استفاده شده است. ارجاع فرمول‌ها به کالای اصلی مقصد منتقل و نسخه پشتیبان برای بازگشت دقیق ذخیره می‌شود.`
      );
    }
  } else {
    if (!isSubItem(item)) {
      blockingReasons.push('این کالا در حال حاضر یک کالای مستقل است.');
    }
    if (existingSubItems.length > 0) {
      blockingReasons.push('این رکورد دارای زیرکالا است و بدون تعیین تکلیف آن‌ها قابل تبدیل نیست.');
    }
    if (Math.abs(currentStockQty) > 0.0001 || affectedPurchaseInvoiceCount > 0 || affectedStockCountRows > 0) {
      warnings.push(
        'این زیرکالا دارای سابقه خرید/گردش یا موجودی است. تبدیل معکوس فقط با تعیین استراتژی حفظ سابقه یا انتقال موجودی مجاز است و هیچ سند قبلی حذف نمی‌شود.'
      );
    }
  }

  if (affectedPurchaseInvoiceCount > 0) {
    warnings.push(`تعداد ${affectedPurchaseInvoiceCount} سابقه خرید روی این کالا ثبت شده که بدون تغییر و حذف حفظ می‌شوند.`);
  }
  if (hasSamanCode) {
    warnings.push(`کد حسابداری سامان (${item.samanAccountingCode}) روی این کالا حفظ می‌شود و نگاشت سامان دست‌نخورده می‌ماند.`);
  }

  const requiresStrategyChoice =
    (mode === 'to_sub_item' && affectedFormulas.length > 0) ||
    (mode === 'to_standalone' && (Math.abs(currentStockQty) > 0.0001 || affectedPurchaseInvoiceCount > 0));

  return {
    item,
    mode,
    targetParentItem,
    affectedFormulas,
    affectedPurchaseInvoiceCount,
    affectedStockCountRows,
    existingSubItems,
    currentStockQty,
    currentStockValueRial,
    hasBarcode,
    hasSamanCode,
    blockingReasons,
    warnings,
    requiresStrategyChoice,
  };
}

// ============================================================================
// DAILY ESTIMATED PRODUCTION & THEORETICAL MATERIAL CONSUMPTION
// ============================================================================

export interface DailyEstimatedProductionRow {
  date: string;
  productId: string;
  productName: string;
  unit: string;
  netPosSoldQty: number; // finalized sales - returns
  eodUsableSurplusQty: number; // مازاد قابل‌استفاده پایان روز
  returnToProductionQty: number; // برگشت به تولید (جداشده تا دوبار شمرده نشود)
  wasteQty: number; // ضایعات روزانه (باید در مصرف مواد لحاظ شود ولی موجودی سالم نیست)
  estimatedProductionQty: number; // netPosSoldQty + eodUsableSurplusQty + wasteQty - prevDayCarryUsable
  provisionalUnitCogsRial: number;
  provisionalTotalCogsRial: number;
}

export interface TheoreticalMaterialConsumptionRow {
  parentItemId: string;
  parentItemCode: string;
  parentItemName: string;
  unit: string;
  theoreticalConsumedQty: number;
  weightedAvgUnitCostRial: number;
  estimatedCostRial: number;
  openingPlusPurchasesQty: number;
  estimatedRemainingQty: number; // برآوردی (غیرقطعی تا انبارگردانی پایان ماه)
  productBreakdown: Array<{
    productId: string;
    productName: string;
    estimatedProdQty: number;
    bomQtyPerUnit: number;
    consumedQty: number;
  }>;
}

/**
 * Computes estimated daily production & theoretical material consumption strictly from:
 * - Finalized POS sales (and returns)
 * - End-of-day surplus / return / waste records
 * - Product BOM formulas linked to Parent Items
 *
 * Strictly ignores Production Planning schedules!
 */
export function computeEstimatedDailyProductionAndConsumption(params: {
  items: Item[];
  products: Product[];
  formulas: ProductFormula[];
  posInvoices: PosInvoiceRecord[];
  eodSurplusRecords: EndOfDaySurplusRecord[];
  aggregatedBalances: AggregatedParentBalance[];
  jalaliYear: number;
  jalaliMonth: number;
}): {
  dailyProductionRows: DailyEstimatedProductionRow[];
  materialConsumptionRows: TheoreticalMaterialConsumptionRow[];
  totalEstimatedPosRevenueRial: number;
  totalEstimatedMaterialCostRial: number;
} {
  const { items, products, formulas, posInvoices, eodSurplusRecords, aggregatedBalances, jalaliYear, jalaliMonth } = params;
  const monthPrefix = `${jalaliYear}/${String(jalaliMonth).padStart(2, '0')}/`;

  const productMap = new Map((products || []).map((p) => [p.id, p]));
  const formulaByProduct = new Map<string, ProductFormula>();
  for (const f of formulas || []) {
    if (f && f.productId) formulaByProduct.set(f.productId, f);
  }
  const aggByParentId = new Map((aggregatedBalances || []).map((a) => [a.parentItemId, a]));

  // Map any sub-item ID in legacy formulas up to its parentItemId cleanly
  const itemById = new Map((items || []).map((i) => [i.id, i]));
  const resolveToParentId = (itemId: string): string => {
    const it = itemById.get(itemId);
    if (it && it.parentItemId) return String(it.parentItemId);
    return itemId;
  };

  // Group POS sales & returns by (date, productId)
  const dayProdMap = new Map<
    string,
    {
      date: string;
      productId: string;
      netPosSoldQty: number;
      eodUsableSurplusQty: number;
      returnToProductionQty: number;
      wasteQty: number;
      posCogsRial: number;
    }
  >();

  let totalEstimatedPosRevenueRial = 0;

  for (const inv of posInvoices || []) {
    if (!inv || !inv.saleDate || !inv.saleDate.startsWith(monthPrefix)) continue;
    if (inv.status === 'suspended' || inv.status === 'voided') continue;

    const isReturnDoc = Boolean(
      inv.originalInvoiceId || inv.returnType === 'full' || inv.returnType === 'partial'
    );
    const sign = isReturnDoc ? -1 : 1;
    totalEstimatedPosRevenueRial += sign * Math.abs(Number(inv.netTotal || 0));

    for (const ln of inv.lines || []) {
      const key = `${inv.saleDate}::${ln.productId}`;
      const cur = dayProdMap.get(key) || {
        date: inv.saleDate,
        productId: ln.productId,
        netPosSoldQty: 0,
        eodUsableSurplusQty: 0,
        returnToProductionQty: 0,
        wasteQty: 0,
        posCogsRial: 0,
      };
      cur.netPosSoldQty += sign * Math.abs(Number(ln.qty || 0));
      cur.posCogsRial += sign * Math.abs(Number(ln.lineCogsRial || 0));
      dayProdMap.set(key, cur);
    }
  }

  // Add EOD surplus / returns / waste (strictly separated so nothing is double-counted)
  for (const rec of eodSurplusRecords || []) {
    if (!rec || rec.status === 'rejected') continue;
    const d = rec.productionDate || rec.recordedDate || '';
    if (!d.startsWith(monthPrefix)) continue;
    const key = `${d}::${rec.productId}`;
    const cur = dayProdMap.get(key) || {
      date: d,
      productId: rec.productId,
      netPosSoldQty: 0,
      eodUsableSurplusQty: 0,
      returnToProductionQty: 0,
      wasteQty: 0,
      posCogsRial: 0,
    };
    const qty = Math.abs(Number(rec.approvedQty ?? rec.recordedQty ?? 0));
    if (rec.wasteSurplusCategory === 'return_to_production') {
      cur.returnToProductionQty += qty;
    } else if (
      rec.wasteSurplusCategory === 'workshop_waste' ||
      rec.wasteSurplusCategory === 'accidental_production_waste' ||
      rec.wasteSurplusCategory === 'customer_return_waste' ||
      rec.wasteSurplusDisposition === 'dispose_waste' ||
      rec.wasteSurplusDisposition === 'dispose_sellable_waste'
    ) {
      cur.wasteQty += qty;
    } else {
      cur.eodUsableSurplusQty += qty;
    }
    dayProdMap.set(key, cur);
  }

  // Sort chronologically so previous day's usable surplus is carried forward cleanly without double-counting
  const sortedEntries = Array.from(dayProdMap.values()).sort((a, b) =>
    a.date === b.date ? a.productId.localeCompare(b.productId) : a.date.localeCompare(b.date)
  );

  const prevUsableSurplusByProduct = new Map<string, number>();
  const dailyProductionRows: DailyEstimatedProductionRow[] = [];
  const totalProdQtyByProduct = new Map<string, number>();

  for (const row of sortedEntries) {
    const prod = productMap.get(row.productId);
    const prevCarry = prevUsableSurplusByProduct.get(row.productId) || 0;
    // Estimated production = Net POS Sales + Today's Usable Surplus + Today's Waste - Yesterday's Usable Surplus Carried In
    // (Return-to-production is tracked separately so it is never double-counted as fresh consumption)
    const rawEst = row.netPosSoldQty + row.eodUsableSurplusQty + row.wasteQty - prevCarry;
    const estimatedProductionQty = Number(Math.max(0, rawEst).toFixed(4));
    prevUsableSurplusByProduct.set(row.productId, row.eodUsableSurplusQty);

    totalProdQtyByProduct.set(
      row.productId,
      Number(((totalProdQtyByProduct.get(row.productId) || 0) + estimatedProductionQty).toFixed(4))
    );

    const provUnit =
      row.netPosSoldQty > 0.0001
        ? Math.round(row.posCogsRial / row.netPosSoldQty)
        : 0;

    dailyProductionRows.push({
      date: row.date,
      productId: row.productId,
      productName: prod?.name || row.productId,
      unit: prod?.unit || 'عدد',
      netPosSoldQty: Number(row.netPosSoldQty.toFixed(4)),
      eodUsableSurplusQty: Number(row.eodUsableSurplusQty.toFixed(4)),
      returnToProductionQty: Number(row.returnToProductionQty.toFixed(4)),
      wasteQty: Number(row.wasteQty.toFixed(4)),
      estimatedProductionQty,
      provisionalUnitCogsRial: provUnit,
      provisionalTotalCogsRial: Math.round(row.posCogsRial),
    });
  }

  // Multiply Product BOM Formula (Parent Items) × Estimated Production Qty
  const matUsageMap = new Map<
    string,
    {
      qty: number;
      breakdown: TheoreticalMaterialConsumptionRow['productBreakdown'];
    }
  >();

  for (const [productId, estProdQty] of totalProdQtyByProduct.entries()) {
    if (estProdQty <= 0) continue;
    const formula = formulaByProduct.get(productId);
    if (!formula || !Array.isArray(formula.ingredients)) continue;
    const prod = productMap.get(productId);

    for (const fi of formula.ingredients) {
      const matchedItem = (items || []).find(
        (i) => i.id === fi.rawMaterialId || (i.accountId && i.accountId === fi.rawMaterialId)
      );
      const parentId = resolveToParentId(matchedItem?.id || fi.rawMaterialId);
      const recipeFactor = Number(matchedItem?.recipeConsumptionFactor || 1);
      const bomPerUnit =
        recipeFactor > 0.0001
          ? Number(fi.quantity || 0) / recipeFactor
          : Number(fi.quantity || 0);
      if (bomPerUnit <= 0) continue;
      const consumed = Number((estProdQty * bomPerUnit).toFixed(4));
      const cur = matUsageMap.get(parentId) || { qty: 0, breakdown: [] };
      cur.qty = Number((cur.qty + consumed).toFixed(4));
      cur.breakdown.push({
        productId,
        productName: prod?.name || productId,
        estimatedProdQty: estProdQty,
        bomQtyPerUnit: Number(bomPerUnit.toFixed(6)),
        consumedQty: consumed,
      });
      matUsageMap.set(parentId, cur);
    }
  }

  const materialConsumptionRows: TheoreticalMaterialConsumptionRow[] = [];
  let totalEstimatedMaterialCostRial = 0;

  const allParentItems = getFormulaEligibleItems(items);
  for (const parent of allParentItems) {
    const usage = matUsageMap.get(parent.id);
    const agg = aggByParentId.get(parent.id);
    if (!usage && (!agg || agg.totalQty === 0)) continue;

    const theoreticalQty = usage ? usage.qty : 0;
    const unitCost = agg ? agg.weightedAvgUnitCostRial : Math.round(Number(parent.price || 0));
    const estimatedCostRial = Math.round(theoreticalQty * unitCost);
    totalEstimatedMaterialCostRial += estimatedCostRial;

    const availQty = agg ? agg.totalQty : 0;
    materialConsumptionRows.push({
      parentItemId: parent.id,
      parentItemCode: parent.code,
      parentItemName: parent.name,
      unit: parent.unit || 'کیلوگرم',
      theoreticalConsumedQty: theoreticalQty,
      weightedAvgUnitCostRial: unitCost,
      estimatedCostRial,
      openingPlusPurchasesQty: Number(availQty.toFixed(4)),
      estimatedRemainingQty: Number((availQty - theoreticalQty).toFixed(4)),
      productBreakdown: usage ? usage.breakdown : [],
    });
  }

  materialConsumptionRows.sort((a, b) => b.estimatedCostRial - a.estimatedCostRial);

  return {
    dailyProductionRows,
    materialConsumptionRows,
    totalEstimatedPosRevenueRial: Math.round(totalEstimatedPosRevenueRial),
    totalEstimatedMaterialCostRial: Math.round(totalEstimatedMaterialCostRial),
  };
}
