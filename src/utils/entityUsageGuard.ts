/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Central Referential Integrity Guard.
 * Prevents deleting any master entity (item, product, category, unit, warehouse,
 * supplier, customer, customer category, department, etc.) while it is still
 * referenced in another module, and produces a clear Persian report listing
 * the exact sections and sample records so the user can update them first.
 */

import type { AppDatabase, Item } from '../types';
import { doesIngredientMatchMaterial, toPersianDigits } from './persianUtils';

export interface EntityUsageLocation {
  section: string;
  count: number;
  samples: string[];
}

export interface EntityUsageResult {
  inUse: boolean;
  usages: EntityUsageLocation[];
  message: string;
}

function buildUsageResult(entityLabel: string, entityName: string, usages: EntityUsageLocation[]): EntityUsageResult {
  const nonEmpty = usages.filter((u) => u.count > 0);
  if (nonEmpty.length === 0) {
    return { inUse: false, usages: [], message: '' };
  }
  const lines = nonEmpty.map((u) => {
    const sampleStr = u.samples.length > 0 ? ` (${u.samples.slice(0, 3).join('، ')}${u.count > 3 ? ' و ...' : ''})` : '';
    return `• ${u.section}: ${toPersianDigits(u.count)} مورد${sampleStr}`;
  });
  return {
    inUse: true,
    usages: nonEmpty,
    message: `امکان حذف ${entityLabel} «${entityName}» وجود ندارد؛ زیرا در بخش‌های زیر استفاده شده است. ابتدا ارجاع آن را از بخش‌های زیر حذف یا اصلاح کنید:\n${lines.join('\n')}`,
  };
}

export function checkItemUsage(db: AppDatabase, itemId: string, periodId?: string): EntityUsageResult {
  const item = (db.items || []).find((i) => i.id === itemId);
  const name = item?.name || itemId;
  const inPeriod = <T extends { periodId?: string }>(arr?: T[]) =>
    (arr || []).filter((x) => !periodId || !x.periodId || x.periodId === periodId);

  const usages: EntityUsageLocation[] = [];

  // 1. Product Formulas (BOM / Recipes)
  const usedFormulas = inPeriod(db.productFormulas).filter((f) => {
    const list = [...(f.ingredients || []), ...((f as any).batchSpec?.ingredients || [])];
    return list.some((ing) =>
      item ? doesIngredientMatchMaterial(ing.rawMaterialId, item) : ing.rawMaterialId === itemId
    );
  });
  if (usedFormulas.length > 0) {
    const productsById = new Map((db.products || []).map((p) => [p.id, p]));
    usages.push({
      section: 'فرمولاسیون و بهای تمام‌شده (دستور تولید)',
      count: usedFormulas.length,
      samples: usedFormulas.map((f) => productsById.get(f.productId)?.name || f.productId),
    });
  }

  // 2. Legacy Purchase Invoices
  const usedPurchases = inPeriod(db.purchaseInvoices).filter((inv) =>
    (inv.items || []).some((ln) => ln.itemId === itemId)
  );
  if (usedPurchases.length > 0) {
    usages.push({
      section: 'فاکتورهای خرید کالا',
      count: usedPurchases.length,
      samples: usedPurchases.map((inv) => `فاکتور ${inv.invoiceNumber || inv.id}`),
    });
  }

  // 3. Stock Counts
  const usedCounts = inPeriod(db.stockCounts).filter((c) => c.itemId === itemId);
  if (usedCounts.length > 0) {
    usages.push({
      section: 'انبارگردانی و شمارش موجودی',
      count: usedCounts.length,
      samples: usedCounts.map((c) => c.countDate || c.auditId),
    });
  }

  // 4. Procurement Orders
  const usedProc = inPeriod(db.procurementOrders).filter((ord) =>
    (ord.items || []).some((ln) => ln.rawMaterialId === itemId)
  );
  if (usedProc.length > 0) {
    usages.push({
      section: 'تدارکات و سفارش خرید',
      count: usedProc.length,
      samples: usedProc.map((o) => o.orderNo || o.orderDate || o.id),
    });
  }

  // 5. Suppliers suppliedItemIds
  const usedSuppliers = inPeriod(db.suppliers).filter(
    (s) => Array.isArray(s.suppliedItemIds) && s.suppliedItemIds.includes(itemId)
  );
  if (usedSuppliers.length > 0) {
    usages.push({
      section: 'فهرست کالاهای تأمین‌کنندگان',
      count: usedSuppliers.length,
      samples: usedSuppliers.map((s) => s.name),
    });
  }

  // 6. Unit Conversions
  const usedConv = inPeriod(db.unitConversions).filter((u) => u.rawMaterialId === itemId);
  if (usedConv.length > 0) {
    usages.push({
      section: 'تبدیل واحدهای مواد اولیه',
      count: usedConv.length,
      samples: usedConv.map((u) => `${u.purchaseUnit} به ${u.consumptionUnit}`),
    });
  }

  // 7. Dibal PLUs
  const usedPlu = inPeriod(db.dibalPLUs).filter((p) => p.itemId === itemId);
  if (usedPlu.length > 0) {
    usages.push({
      section: 'ترازوی دیبال (PLU)',
      count: usedPlu.length,
      samples: usedPlu.map((p) => p.name || String(p.pluCode)),
    });
  }

  return buildUsageResult('کالا', name, usages);
}

export function checkItemCategoryUsage(db: AppDatabase, categoryId: string, periodId?: string): EntityUsageResult {
  const cat = (db.itemCategories || []).find((c) => c.id === categoryId);
  const name = cat?.name || categoryId;
  const usedItems = (db.items || []).filter(
    (i) => (!periodId || !i.periodId || i.periodId === periodId) && i.categoryId === categoryId
  );
  return buildUsageResult('دسته‌بندی کالا', name, [
    { section: 'کالاها و مواد اولیه', count: usedItems.length, samples: usedItems.map((i) => i.name) },
  ]);
}

export function checkUnitUsage(db: AppDatabase, unitName: string, periodId?: string): EntityUsageResult {
  const norm = String(unitName || '').trim();
  const inPeriod = <T extends { periodId?: string }>(arr?: T[]) =>
    (arr || []).filter((x) => !periodId || !x.periodId || x.periodId === periodId);

  const usedItems = inPeriod(db.items).filter(
    (i: Item) =>
      String(i.unit || '').trim() === norm ||
      String(i.purchaseUnit || '').trim() === norm ||
      String(i.packageType || '').trim() === norm
  );
  const usedProducts = inPeriod(db.products).filter((p) => String(p.unit || '').trim() === norm);
  return buildUsageResult('واحد سنجش', norm, [
    { section: 'کالاها و مواد اولیه', count: usedItems.length, samples: usedItems.map((i) => i.name) },
    { section: 'محصولات فروش', count: usedProducts.length, samples: usedProducts.map((p) => p.name) },
  ]);
}

export function checkWarehouseUsage(
  db: AppDatabase,
  warehouse: { id: string; name: string; code?: string },
  periodId?: string
): EntityUsageResult {
  const inPeriod = <T extends { periodId?: string }>(arr?: T[]) =>
    (arr || []).filter((x) => !periodId || !x.periodId || x.periodId === periodId);
  const matches = (val?: string) => {
    const v = String(val || '').trim();
    return Boolean(v && (v === warehouse.id || v === warehouse.name || (warehouse.code && v === warehouse.code)));
  };
  const usedItems = inPeriod(db.items).filter((i) => matches(i.warehouse));
  const usedCounts = inPeriod(db.stockCounts).filter((c) => matches(c.warehouse));
  return buildUsageResult('انبار', warehouse.name, [
    { section: 'کالاها و مواد اولیه', count: usedItems.length, samples: usedItems.map((i) => i.name) },
    { section: 'ردیف‌های انبارگردانی', count: usedCounts.length, samples: usedCounts.map((c) => c.countDate || c.auditId) },
  ]);
}

export function checkSupplierUsage(db: AppDatabase, supplierId: string, periodId?: string): EntityUsageResult {
  const sup = (db.suppliers || []).find((s) => s.id === supplierId);
  const name = sup?.name || supplierId;
  const inPeriod = <T extends { periodId?: string }>(arr?: T[]) =>
    (arr || []).filter((x) => !periodId || !x.periodId || x.periodId === periodId);

  const usedPurchases = inPeriod(db.purchaseInvoices).filter((inv) => inv.supplierId === supplierId);
  const usedProc = inPeriod(db.procurementOrders).filter(
    (ord) => ord.supplierId === supplierId || (ord.items || []).some((ln) => ln.supplierId === supplierId)
  );
  const usedPayments = inPeriod(db.treasuryPayments).filter(
    (p) => p.beneficiaryType === 'supplier' && p.beneficiaryId === supplierId
  );
  const usedReceipts = inPeriod(db.treasuryReceipts).filter(
    (r) => r.counterpartyType === 'supplier' && r.counterpartyId === supplierId
  );
  const usedSettlements = inPeriod(db.counterpartySettlements).filter(
    (s) => s.partyType === 'supplier' && s.partyId === supplierId
  );

  return buildUsageResult('تأمین‌کننده', name, [
    { section: 'فاکتورهای خرید', count: usedPurchases.length, samples: usedPurchases.map((x) => x.invoiceNumber || x.id) },
    { section: 'سفارشات تدارکات', count: usedProc.length, samples: usedProc.map((x) => x.orderNo || x.orderDate || x.id) },
    { section: 'اسناد پرداخت خزانه‌داری', count: usedPayments.length, samples: usedPayments.map((x) => x.paymentNo || x.id) },
    { section: 'اسناد دریافت خزانه‌داری', count: usedReceipts.length, samples: usedReceipts.map((x) => x.receiptNo || x.id) },
    { section: 'تسویه حساب طرف‌حساب‌ها', count: usedSettlements.length, samples: usedSettlements.map((x) => x.date || x.id) },
  ]);
}

export function checkCustomerUsage(db: AppDatabase, customerId: string, periodId?: string): EntityUsageResult {
  const cust = (db.customers || []).find((c) => c.id === customerId);
  const name = cust?.name || customerId;
  const inPeriod = <T extends { periodId?: string }>(arr?: T[]) =>
    (arr || []).filter((x) => !periodId || !x.periodId || x.periodId === periodId);

  const usedOrders = inPeriod(db.customerProductionOrders).filter((o) => o.customerId === customerId);
  const usedReceipts = inPeriod(db.treasuryReceipts).filter(
    (r) => r.counterpartyType === 'customer' && r.counterpartyId === customerId
  );
  const usedPayments = inPeriod(db.treasuryPayments).filter(
    (p) => p.beneficiaryType === 'customer' && p.beneficiaryId === customerId
  );
  const usedSettlements = inPeriod(db.counterpartySettlements).filter(
    (s) => s.partyType === 'customer' && s.partyId === customerId
  );

  return buildUsageResult('مشتری', name, [
    { section: 'سفارشات مشتریان', count: usedOrders.length, samples: usedOrders.map((o) => o.orderNumber || o.id) },
    { section: 'دریافت‌های خزانه‌داری', count: usedReceipts.length, samples: usedReceipts.map((r) => r.receiptNo || r.id) },
    { section: 'پرداخت‌های خزانه‌داری', count: usedPayments.length, samples: usedPayments.map((p) => p.paymentNo || p.id) },
    { section: 'تسویه طرف‌حساب‌ها', count: usedSettlements.length, samples: usedSettlements.map((s) => s.date || s.id) },
  ]);
}

export function checkCustomerCategoryUsage(db: AppDatabase, categoryId: string, periodId?: string): EntityUsageResult {
  const cat = (db.customerCategories || []).find((c) => c.id === categoryId);
  const name = cat?.name || categoryId;
  const usedCustomers = (db.customers || []).filter(
    (c) => (!periodId || !c.periodId || c.periodId === periodId) && c.categoryId === categoryId
  );
  return buildUsageResult('گروه مشتری', name, [
    { section: 'فهرست مشتریان', count: usedCustomers.length, samples: usedCustomers.map((c) => c.name) },
  ]);
}

export function checkProductUsage(db: AppDatabase, productId: string, periodId?: string): EntityUsageResult {
  const prod = (db.products || []).find((p) => p.id === productId);
  const name = prod?.name || productId;
  const inPeriod = <T extends { periodId?: string }>(arr?: T[]) =>
    (arr || []).filter((x) => !periodId || !x.periodId || x.periodId === periodId);

  const usedFormulas = inPeriod(db.productFormulas).filter(
    (f) =>
      f.productId === productId ||
      (prod?.code && f.productId === prod.code) ||
      (f.ingredients || []).some((ing) => ing.rawMaterialId === productId)
  );
  const usedSales = inPeriod(db.productSales).filter((s) => s.productId === productId);
  const usedTx = inPeriod(db.salesTransactions).filter((t) => t.productId === productId);
  const usedOrders = inPeriod(db.customerProductionOrders).filter((o) =>
    (o.items || []).some((it) => it.productId === productId)
  );
  const usedSurplus = inPeriod(db.endOfDaySurplusRecords).filter((r) => r.productId === productId);
  const usedDailyPlan = inPeriod(db.dailyDepartmentOrders).filter((o) =>
    (o.items || []).some((it) => it.productId === productId)
  );

  return buildUsageResult('محصول', name, [
    { section: 'فرمولاسیون و بهای تمام‌شده', count: usedFormulas.length, samples: usedFormulas.map((f) => f.id) },
    { section: 'گزارش فروش محصولات', count: usedSales.length, samples: usedSales.map((s) => s.salesPeriodId || s.id) },
    { section: 'تراکنش‌های فروش', count: usedTx.length, samples: usedTx.map((t) => t.dateStr || t.id) },
    { section: 'سفارشات مشتریان', count: usedOrders.length, samples: usedOrders.map((o) => o.orderNumber || o.id) },
    { section: 'سوابق مازاد و ضایعات', count: usedSurplus.length, samples: usedSurplus.map((r) => r.recordedDate || r.productionDate || r.id) },
    { section: 'برنامه‌ریزی تولید روزانه', count: usedDailyPlan.length, samples: usedDailyPlan.map((o) => o.date || o.id) },
  ]);
}

export function checkProductCategoryUsage(db: AppDatabase, categoryId: string, periodId?: string): EntityUsageResult {
  const cat = (db.productCategories || []).find((c) => c.id === categoryId);
  const name = cat?.name || categoryId;
  const usedProducts = (db.products || []).filter(
    (p) => (!periodId || !p.periodId || p.periodId === periodId) && p.categoryId === categoryId
  );
  return buildUsageResult('گروه محصول', name, [
    { section: 'فهرست محصولات', count: usedProducts.length, samples: usedProducts.map((p) => p.name) },
  ]);
}
