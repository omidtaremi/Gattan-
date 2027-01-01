/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AppDatabase,
  CounterpartySettlement,
  StockCount,
  StockCountAudit,
} from '../types';
import {
  type CopySectionKey,
  type SectionCopyDedupPreview,
  MASTER_DATA_COPY_SECTIONS,
  executeCopyFromPeriod,
  getCopyPreviewItems,
  previewSectionCopyDeduplication,
} from './periodCopyEngine.ts';
import { createSimpleIdGenerator } from './simpleId.ts';
import { normalizePersianString } from './persianUtils.ts';

export interface OpeningMasterGroup {
  id: string;
  title: string;
  sections: CopySectionKey[];
}

/**
 * Curated master-data section groups for the "Opening Period Import" wizard,
 * ordered topologically so dependencies (categories, warehouses, departments, personnel)
 * are always copied before dependent entities (items, formulas, capabilities, POS, contracts).
 */
export const OPENING_MASTER_GROUPS: OpeningMasterGroup[] = [
  {
    id: 'catalog',
    title: 'کالاها، محصولات و فرمولاسیون (BOM)',
    sections: [
      'departments',
      'warehouses',
      'unitsOfMeasurement',
      'itemCategories',
      'productCategories',
      'packagingTypes',
      'items',
      'products',
      'unitConversions',
      'productFormulas',
    ],
  },
  {
    id: 'parties',
    title: 'مشتریان و تأمین‌کنندگان',
    sections: ['customerCategories', 'customers', 'suppliers'],
  },
  {
    id: 'hr',
    title: 'پرسنل، توانمندی‌ها، قراردادها و حقوق',
    sections: [
      'personnelCategories',
      'productionSections',
      'orgPositions',
      'personnel',
      'personnelCapabilities',
      'personnelContracts',
      'personnelAllocations',
      'salaryBaseRates',
      'payrollCalculationRules',
      'taxExemptions',
      'taxBrackets',
      'seniorityRateRules',
      'insuredSalaryItems',
      'leaveBuyoutSalaryItems',
      'eidiSalaryItems',
      'severanceSalaryItems',
      'taxableSalaryItems',
      'monthlyWorkdaySettings',
      'officialHolidays',
      'contractTemplatesByPeriod',
    ],
  },
  {
    id: 'treasury',
    title: 'خزانه، بانک، صندوق و کارتخوان',
    sections: ['bankAccounts', 'cashDrawers', 'posTerminals', 'cashiers'],
  },
  {
    id: 'settings',
    title: 'تنظیمات بارکد، ترازو و منوی دیجیتال',
    sections: ['barcodeSettings', 'dibalScales', 'dibalPLUs', 'digitalMenuByPeriod'],
  },
  {
    id: 'maintenance',
    title: 'تعمیرات و نگهداری (نت / CMMS)',
    sections: [
      'maintenanceAssetCategories',
      'maintenanceVendors',
      'maintenanceAssets',
      'maintenancePmPlans',
      'maintenanceSpareParts',
    ],
  },
];

export const ALL_OPENING_MASTER_SECTIONS: CopySectionKey[] = OPENING_MASTER_GROUPS.flatMap(
  (g) => g.sections
);

export type OpeningFinancialCategory = 'bank' | 'cash' | 'customer' | 'supplier' | 'gl_account';

export interface OpeningFinancialRow {
  rowKey: string;
  category: OpeningFinancialCategory;
  entityId?: string;
  entityCode?: string;
  accountCode: string;
  accountTitle: string;
  subledgerCode?: string;
  subledgerName?: string;
  debit: number; // Integer Rial >= 0
  credit: number; // Integer Rial >= 0
  netBalance: number; // debit - credit
  source: 'gl' | 'operational';
  notes?: string;
}

export interface OpeningInventoryRow {
  rowKey: string;
  entityKind: 'item' | 'product';
  entityId: string;
  code: string;
  name: string;
  unit: string;
  warehouseId?: string;
  warehouseName: string;
  quantity: number;
  unitCost: number; // Integer Rial
  totalValue: number; // Integer Rial
  source: 'ledger' | 'stock_count' | 'purchase_fallback';
}

export interface ExistingOpeningInfo {
  hasFinancialOpening: boolean;
  financialVoucherId?: string;
  financialVoucherNo?: string;
  hasInventoryOpening: boolean;
  inventoryAuditId?: string;
  inventoryMovementCount?: number;
  lastImportedAt?: string;
  lastSourcePeriodId?: string;
  lastSourcePeriodName?: string;
}

export interface OpeningPeriodPreview {
  sourcePeriodId: string;
  sourcePeriodName: string;
  targetPeriodId: string;
  targetPeriodName: string;
  targetStartDate: string;
  masterSections: SectionCopyDedupPreview[];
  totalMasterNew: number;
  totalMasterDuplicates: number;
  financialRows: OpeningFinancialRow[];
  financialSummary: {
    bankTotal: number;
    cashTotal: number;
    customerReceivableTotal: number;
    customerPayableTotal: number;
    supplierPayableTotal: number;
    supplierReceivableTotal: number;
    totalDebit: number;
    totalCredit: number;
    contraEquityDebit: number;
    contraEquityCredit: number;
    balancedTotal: number;
    glRowCount: number;
    operationalRowCount: number;
  };
  inventoryRows: OpeningInventoryRow[];
  inventorySummary: {
    itemCount: number;
    productCount: number;
    totalQuantity: number;
    totalValue: number;
    warehouseCount: number;
  };
  existingOpening: ExistingOpeningInfo;
}

const norm = (v: unknown) => normalizePersianString(v ?? '');

function roundRial(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round(val);
}

/**
 * Computes operational ending financial balances (banks, cash drawers, customers, suppliers)
 * from `AppDatabase` collections belonging to `sourcePeriodId`.
 */
export function computeOperationalFinancialEndingBalances(
  db: AppDatabase,
  sourcePeriodId: string
): OpeningFinancialRow[] {
  const rows: OpeningFinancialRow[] = [];

  const receipts = (db.treasuryReceipts || []).filter(
    (r) => r && r.periodId === sourcePeriodId && r.status !== 'cancelled'
  );
  const payments = (db.treasuryPayments || []).filter(
    (p) => p && p.periodId === sourcePeriodId && p.status !== 'cancelled'
  );
  const settlements = (db.counterpartySettlements || []).filter(
    (s) => s && s.periodId === sourcePeriodId && (s as any).status !== 'cancelled'
  );
  const barters = (db.barterTransactions || []).filter(
    (b) => b && b.periodId === sourcePeriodId && b.status !== 'cancelled'
  );
  const sales = (db.salesTransactions || []).filter(
    (s) => s && s.periodId === sourcePeriodId && (s as any).status !== 'cancelled'
  );
  const purchases = (db.purchaseInvoices || []).filter(
    (p) => p && p.periodId === sourcePeriodId
  );

  // 1) Bank accounts
  const bankAccounts = (db.bankAccounts || []).filter((b) => b && b.periodId === sourcePeriodId);
  for (const bank of bankAccounts) {
    let balance = roundRial(Number(bank.initialBalance || 0));
    for (const r of receipts) {
      if (r.paymentMethod === 'composite' && Array.isArray(r.paymentLines)) {
        for (const line of r.paymentLines) {
          if (line.bankAccountId === bank.id && (line.method === 'bank_transfer' || line.method === 'pos')) {
            balance += roundRial(Number(line.amount || 0));
          }
        }
      } else if (r.bankAccountId === bank.id && (r.paymentMethod === 'bank_transfer' || r.paymentMethod === 'pos')) {
        balance += roundRial(Number(r.amount || 0));
      }
    }
    for (const p of payments) {
      if (p.bankAccountId === bank.id && (p.paymentMethod === 'bank_transfer' || p.paymentMethod === 'pos')) {
        balance -= roundRial(Number(p.amount || 0));
      }
    }
    for (const st of settlements) {
      if (st.bankAccountId === bank.id && Number(st.bankTransferAmount || 0) > 0) {
        const delta = roundRial(Number(st.bankTransferAmount || 0));
        balance += st.partyType === 'customer' ? delta : -delta;
      }
    }

    if (balance === 0) continue;
    const debit = balance > 0 ? balance : 0;
    const credit = balance < 0 ? Math.abs(balance) : 0;
    rows.push({
      rowKey: `bank:${bank.id}`,
      category: 'bank',
      entityId: bank.id,
      entityCode: bank.accountNo || bank.accountingCode || bank.id,
      accountCode: bank.accountingCode || '1102',
      accountTitle: `${bank.bankName}${bank.branchName ? ` - ${bank.branchName}` : ''}`,
      subledgerCode: bank.accountNo || bank.id,
      subledgerName: `${bank.bankName} (${bank.accountNo || bank.accountHolder})`,
      debit,
      credit,
      netBalance: debit - credit,
      source: 'operational',
      notes: 'مانده پایانی حساب بانکی از خزانه‌داری دوره مبدأ',
    });
  }

  // 2) Cash drawers
  const cashDrawers = (db.cashDrawers || []).filter((c) => c && c.periodId === sourcePeriodId);
  for (const drawer of cashDrawers) {
    let balance = roundRial(Number(drawer.initialBalance || 0));
    for (const r of receipts) {
      if (r.paymentMethod === 'composite' && Array.isArray(r.paymentLines)) {
        for (const line of r.paymentLines) {
          if (line.cashDrawerId === drawer.id && line.method === 'cash') {
            balance += roundRial(Number(line.amount || 0));
          }
        }
      } else if (r.cashDrawerId === drawer.id && r.paymentMethod === 'cash') {
        balance += roundRial(Number(r.amount || 0));
      }
    }
    for (const p of payments) {
      if (p.cashDrawerId === drawer.id && p.paymentMethod === 'cash') {
        balance -= roundRial(Number(p.amount || 0));
      }
    }
    for (const st of settlements) {
      if (st.cashDrawerId === drawer.id && Number(st.cashAmount || 0) > 0) {
        const delta = roundRial(Number(st.cashAmount || 0));
        balance += st.partyType === 'customer' ? delta : -delta;
      }
    }

    if (balance === 0) continue;
    const debit = balance > 0 ? balance : 0;
    const credit = balance < 0 ? Math.abs(balance) : 0;
    rows.push({
      rowKey: `cash:${drawer.id}`,
      category: 'cash',
      entityId: drawer.id,
      entityCode: drawer.code || drawer.accountingCode || drawer.id,
      accountCode: drawer.accountingCode || '1101',
      accountTitle: drawer.name,
      subledgerCode: drawer.code || drawer.id,
      subledgerName: drawer.name,
      debit,
      credit,
      netBalance: debit - credit,
      source: 'operational',
      notes: 'مانده پایانی صندوق نقدی از خزانه‌داری دوره مبدأ',
    });
  }

  // 3) Customers (Receivable = debit > 0, Credit/Advance = credit > 0)
  const customers = (db.customers || []).filter((c) => c && c.periodId === sourcePeriodId);
  for (const cust of customers) {
    let netDebit = 0; // positive => customer owes us (بدهکار)
    for (const s of sales) {
      if ((s as any).customerId === cust.id) {
        netDebit += roundRial(Number((s as any).finalAmount ?? (s as any).totalAmount ?? 0));
      }
    }
    for (const r of receipts) {
      if (r.counterpartyType === 'customer' && r.counterpartyId === cust.id) {
        netDebit -= roundRial(Number(r.amount || 0));
      }
    }
    for (const p of payments) {
      if (p.beneficiaryType === 'customer' && p.beneficiaryId === cust.id) {
        netDebit += roundRial(Number(p.amount || 0));
      }
    }
    for (const st of settlements) {
      if (st.partyType === 'customer' && st.partyId === cust.id) {
        const isOpeningDebit = (st as any).notes?.includes('OPENING_BALANCE_DEBIT');
        const isOpeningCredit = (st as any).notes?.includes('OPENING_BALANCE_CREDIT');
        if (isOpeningDebit) {
          netDebit += roundRial(Number(st.totalSettledAmount || 0));
        } else if (isOpeningCredit) {
          netDebit -= roundRial(Number(st.totalSettledAmount || 0));
        } else {
          netDebit -= roundRial(Number(st.totalSettledAmount || 0) + Number(st.discountAmount || 0));
        }
      }
    }
    for (const b of barters) {
      if (b.partyAType === 'customer' && b.partyAId === cust.id) netDebit -= roundRial(Number(b.amount || 0));
      if (b.partyBType === 'customer' && b.partyBId === cust.id) netDebit += roundRial(Number(b.amount || 0));
    }

    if (netDebit === 0) continue;
    const debit = netDebit > 0 ? netDebit : 0;
    const credit = netDebit < 0 ? Math.abs(netDebit) : 0;
    rows.push({
      rowKey: `customer:${cust.id}`,
      category: 'customer',
      entityId: cust.id,
      entityCode: cust.code || cust.id,
      accountCode: '1103',
      accountTitle: `حساب دریافتنی مشتری — ${cust.name}`,
      subledgerCode: cust.code || cust.id,
      subledgerName: cust.name,
      debit,
      credit,
      netBalance: debit - credit,
      source: 'operational',
      notes: debit > 0 ? 'مانده بدهکار پایانی مشتری' : 'مانده بستانکار/پیش‌دریافت پایانی مشتری',
    });
  }

  // 4) Suppliers (Payable = credit > 0, Prepayment/Debit = debit > 0)
  const suppliers = (db.suppliers || []).filter((s) => s && s.periodId === sourcePeriodId);
  for (const sup of suppliers) {
    let netCredit = 0; // positive => we owe supplier (بستانکار)
    for (const inv of purchases) {
      if (inv.supplierId === sup.id) {
        const invTotal =
          inv.totalAmount !== undefined
            ? Number(inv.totalAmount)
            : (inv.items || []).reduce((acc, it) => acc + Number(it.qty || 0) * Number(it.price || 0), 0);
        netCredit += roundRial(invTotal);
      }
    }
    for (const p of payments) {
      if (p.beneficiaryType === 'supplier' && p.beneficiaryId === sup.id) {
        netCredit -= roundRial(Number(p.amount || 0));
      }
    }
    for (const r of receipts) {
      if (r.counterpartyType === 'supplier' && r.counterpartyId === sup.id) {
        netCredit += roundRial(Number(r.amount || 0));
      }
    }
    for (const st of settlements) {
      if (st.partyType === 'supplier' && st.partyId === sup.id) {
        const isOpeningCredit = (st as any).notes?.includes('OPENING_BALANCE_CREDIT');
        const isOpeningDebit = (st as any).notes?.includes('OPENING_BALANCE_DEBIT');
        if (isOpeningCredit) {
          netCredit += roundRial(Number(st.totalSettledAmount || 0));
        } else if (isOpeningDebit) {
          netCredit -= roundRial(Number(st.totalSettledAmount || 0));
        } else {
          netCredit -= roundRial(Number(st.totalSettledAmount || 0) + Number(st.discountAmount || 0));
        }
      }
    }
    for (const b of barters) {
      if (b.partyAType === 'supplier' && b.partyAId === sup.id) netCredit -= roundRial(Number(b.amount || 0));
      if (b.partyBType === 'supplier' && b.partyBId === sup.id) netCredit += roundRial(Number(b.amount || 0));
    }

    if (netCredit === 0) continue;
    const credit = netCredit > 0 ? netCredit : 0;
    const debit = netCredit < 0 ? Math.abs(netCredit) : 0;
    rows.push({
      rowKey: `supplier:${sup.id}`,
      category: 'supplier',
      entityId: sup.id,
      entityCode: sup.code || sup.accountingCode || sup.id,
      accountCode: '2101',
      accountTitle: `حساب پرداختنی تأمین‌کننده — ${sup.name}`,
      subledgerCode: sup.code || sup.accountingCode || sup.id,
      subledgerName: sup.name,
      debit,
      credit,
      netBalance: debit - credit,
      source: 'operational',
      notes: credit > 0 ? 'مانده بستانکار پایانی تأمین‌کننده' : 'مانده بدهکار/پیش‌پرداخت پایانی تأمین‌کننده',
    });
  }

  return rows;
}

/**
 * Computes ending inventory quantities & unit/average costs per warehouse for raw materials & products
 * from `AppDatabase` stock counts (preferring latest closing/approved audit) with weighted-average purchase cost fallback.
 */
export function computeOperationalInventoryEndingBalances(
  db: AppDatabase,
  sourcePeriodId: string
): OpeningInventoryRow[] {
  const warehouses = (db.warehouses || []).filter((w) => w && w.periodId === sourcePeriodId);
  const warehouseById = new Map(warehouses.map((w) => [w.id, w]));
  const items = (db.items || []).filter((i) => i && i.periodId === sourcePeriodId);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const products = (db.products || []).filter((p) => p && p.periodId === sourcePeriodId);
  const productById = new Map(products.map((p) => [p.id, p]));

  // Compute weighted-average purchase price per item in source period
  const avgPriceByItemId = new Map<string, number>();
  const purchaseAgg = new Map<string, { qty: number; cost: number }>();
  for (const inv of db.purchaseInvoices || []) {
    if (!inv || inv.periodId !== sourcePeriodId || !Array.isArray(inv.items)) continue;
    for (const line of inv.items) {
      const q = Number(line.qty || 0);
      const p = Number(line.price || 0);
      if (q <= 0 || p <= 0) continue;
      const cur = purchaseAgg.get(line.itemId) || { qty: 0, cost: 0 };
      cur.qty += q;
      cur.cost += q * p;
      purchaseAgg.set(line.itemId, cur);
    }
  }
  for (const [id, agg] of purchaseAgg.entries()) {
    if (agg.qty > 0) avgPriceByItemId.set(id, roundRial(agg.cost / agg.qty));
  }

  // Pick latest stock count audit in source period (preferring closing/approved/adjusted over draft)
  const audits = (db.stockCountAudits || [])
    .filter((a) => a && a.periodId === sourcePeriodId)
    .sort((a, b) => {
      const score = (x: StockCountAudit) =>
        (x.auditType === 'closing' ? 4 : x.auditType === 'mid_period' || x.auditType === 'interim' ? 2 : 1) +
        (x.status === 'adjusted' || x.status === 'approved' ? 10 : 0);
      const dateCmp = String(b.date || '').localeCompare(String(a.date || ''));
      if (dateCmp !== 0) return dateCmp;
      return score(b) - score(a);
    });

  const latestAudit = audits[0];
  const counts = latestAudit
    ? (db.stockCounts || []).filter((c) => c && c.periodId === sourcePeriodId && c.auditId === latestAudit.id)
    : [];

  const rows: OpeningInventoryRow[] = [];
  const grouped = new Map<string, OpeningInventoryRow>();

  for (const sc of counts) {
    const qty = Number(sc.totalCalculatedQty || 0);
    if (qty <= 0) continue;
    const entityKind: 'item' | 'product' = sc.entityKind === 'product' ? 'product' : 'item';
    const whRef = sc.warehouse || (entityKind === 'item' ? itemById.get(sc.itemId)?.warehouse : undefined) || '';
    const whObj = warehouseById.get(whRef) || warehouses.find((w) => norm(w.name) === norm(whRef));
    const warehouseName = whObj?.name || whRef || 'انبار مرکزی';
    const warehouseId = whObj?.id;

    if (entityKind === 'product') {
      const prod = productById.get(sc.itemId);
      if (!prod) continue;
      const derivedUnitCost =
        sc.value > 0 && qty > 0
          ? roundRial(sc.value / qty)
          : roundRial(Number(prod.salePrice || 0));
      const key = `product:${prod.id}:${norm(warehouseName)}`;
      const existing = grouped.get(key);
      if (existing) {
        const nextQty = existing.quantity + qty;
        const nextVal = existing.totalValue + roundRial(sc.value > 0 ? sc.value : qty * derivedUnitCost);
        existing.quantity = Number(nextQty.toFixed(4));
        existing.totalValue = nextVal;
        existing.unitCost = nextQty > 0 ? roundRial(nextVal / nextQty) : derivedUnitCost;
      } else {
        const totalValue = roundRial(sc.value > 0 ? sc.value : qty * derivedUnitCost);
        grouped.set(key, {
          rowKey: key,
          entityKind: 'product',
          entityId: prod.id,
          code: prod.code || prod.accountId || prod.id,
          name: prod.name,
          unit: prod.unit || 'عدد',
          warehouseId,
          warehouseName,
          quantity: Number(qty.toFixed(4)),
          unitCost: derivedUnitCost,
          totalValue,
          source: 'stock_count',
        });
      }
    } else {
      const item = itemById.get(sc.itemId);
      if (!item) continue;
      const fallbackUnitCost = avgPriceByItemId.get(item.id) || roundRial(Number(item.price || 0));
      const derivedUnitCost = sc.value > 0 && qty > 0 ? roundRial(sc.value / qty) : fallbackUnitCost;
      const key = `item:${item.id}:${norm(warehouseName)}`;
      const existing = grouped.get(key);
      if (existing) {
        const nextQty = existing.quantity + qty;
        const nextVal = existing.totalValue + roundRial(sc.value > 0 ? sc.value : qty * derivedUnitCost);
        existing.quantity = Number(nextQty.toFixed(4));
        existing.totalValue = nextVal;
        existing.unitCost = nextQty > 0 ? roundRial(nextVal / nextQty) : derivedUnitCost;
      } else {
        const totalValue = roundRial(sc.value > 0 ? sc.value : qty * derivedUnitCost);
        grouped.set(key, {
          rowKey: key,
          entityKind: 'item',
          entityId: item.id,
          code: item.code || item.accountId || item.id,
          name: item.name,
          unit: item.unit || 'کیلویی',
          warehouseId,
          warehouseName,
          quantity: Number(qty.toFixed(4)),
          unitCost: derivedUnitCost,
          totalValue,
          source: 'stock_count',
        });
      }
    }
  }

  for (const row of grouped.values()) {
    rows.push(row);
  }

  return rows;
}

/**
 * Summarizes balanced financial opening lines with contra opening-equity equilibrium (`debit === credit`).
 */
export function summarizeOpeningFinancialRows(rows: OpeningFinancialRow[]) {
  let bankTotal = 0;
  let cashTotal = 0;
  let customerReceivableTotal = 0;
  let customerPayableTotal = 0;
  let supplierPayableTotal = 0;
  let supplierReceivableTotal = 0;
  let totalDebit = 0;
  let totalCredit = 0;
  let glRowCount = 0;
  let operationalRowCount = 0;

  for (const r of rows) {
    const d = roundRial(r.debit);
    const c = roundRial(r.credit);
    totalDebit += d;
    totalCredit += c;
    if (r.source === 'gl') glRowCount += 1;
    else operationalRowCount += 1;

    if (r.category === 'bank') bankTotal += d - c;
    else if (r.category === 'cash') cashTotal += d - c;
    else if (r.category === 'customer') {
      customerReceivableTotal += d;
      customerPayableTotal += c;
    } else if (r.category === 'supplier') {
      supplierPayableTotal += c;
      supplierReceivableTotal += d;
    }
  }

  const diff = totalDebit - totalCredit;
  const contraEquityDebit = diff < 0 ? Math.abs(diff) : 0;
  const contraEquityCredit = diff > 0 ? diff : 0;
  const balancedTotal = totalDebit + contraEquityDebit; // === totalCredit + contraEquityCredit

  return {
    bankTotal,
    cashTotal,
    customerReceivableTotal,
    customerPayableTotal,
    supplierPayableTotal,
    supplierReceivableTotal,
    totalDebit,
    totalCredit,
    contraEquityDebit,
    contraEquityCredit,
    balancedTotal,
    glRowCount,
    operationalRowCount,
  };
}

/**
 * Builds a complete client/operational preview for the "Opening Period Import" wizard.
 * Can optionally merge server-computed GL financial rows & ledger inventory rows (hybrid strategy).
 */
export function buildOpeningPeriodPreview(
  db: AppDatabase,
  options: {
    sourcePeriodId: string;
    targetPeriodId: string;
    selectedMasterSections: CopySectionKey[];
    serverFinancialRows?: OpeningFinancialRow[];
    serverInventoryRows?: OpeningInventoryRow[];
    serverExistingOpening?: Partial<ExistingOpeningInfo>;
  }
): OpeningPeriodPreview {
  const { sourcePeriodId, targetPeriodId, selectedMasterSections } = options;
  const sourcePeriod = (db.periods || []).find((p) => p.id === sourcePeriodId);
  const targetPeriod = (db.periods || []).find((p) => p.id === targetPeriodId);

  const orderedSections = ALL_OPENING_MASTER_SECTIONS.filter((s) =>
    selectedMasterSections.includes(s)
  );
  const masterSections = orderedSections.map((sec) =>
    previewSectionCopyDeduplication(db, sec, sourcePeriodId, targetPeriodId)
  );
  const totalMasterNew = masterSections.reduce((s, m) => s + m.newCount, 0);
  const totalMasterDuplicates = masterSections.reduce((s, m) => s + m.duplicateCount, 0);

  // Hybrid Financial Rows: prioritize GL rows from server if provided, auto-fallback to operational
  const opFinRows = computeOperationalFinancialEndingBalances(db, sourcePeriodId);
  let financialRows: OpeningFinancialRow[];
  if (Array.isArray(options.serverFinancialRows) && options.serverFinancialRows.length > 0) {
    const glCategories = new Set(options.serverFinancialRows.map((r) => r.category));
    const fallbackOpRows = opFinRows.filter((r) => !glCategories.has(r.category));
    financialRows = [...options.serverFinancialRows, ...fallbackOpRows];
  } else {
    financialRows = opFinRows;
  }
  const financialSummary = summarizeOpeningFinancialRows(financialRows);

  // Hybrid Inventory Rows: prioritize PostgreSQL inventory ledger balances if provided, else operational stock counts
  const opInvRows = computeOperationalInventoryEndingBalances(db, sourcePeriodId);
  const inventoryRows =
    Array.isArray(options.serverInventoryRows) && options.serverInventoryRows.length > 0
      ? options.serverInventoryRows
      : opInvRows;

  const warehouseSet = new Set(inventoryRows.map((r) => r.warehouseName));
  const inventorySummary = {
    itemCount: inventoryRows.filter((r) => r.entityKind === 'item').length,
    productCount: inventoryRows.filter((r) => r.entityKind === 'product').length,
    totalQuantity: Number(inventoryRows.reduce((s, r) => s + Number(r.quantity || 0), 0).toFixed(4)),
    totalValue: roundRial(inventoryRows.reduce((s, r) => s + Number(r.totalValue || 0), 0)),
    warehouseCount: warehouseSet.size,
  };

  // Detect existing opening entries in target period
  const existingOpeningAudit = (db.stockCountAudits || []).find(
    (a) => a && a.periodId === targetPeriodId && a.auditType === 'opening'
  );
  const existingOpeningSettlement = (db.counterpartySettlements || []).some(
    (s) =>
      s &&
      s.periodId === targetPeriodId &&
      String((s as any).notes || '').includes('OPENING_BALANCE_')
  );
  const meta = targetPeriod?.openingImportMeta;

  const existingOpening: ExistingOpeningInfo = {
    hasFinancialOpening: Boolean(
      options.serverExistingOpening?.hasFinancialOpening ||
        meta?.financialVoucherId ||
        existingOpeningSettlement
    ),
    financialVoucherId: options.serverExistingOpening?.financialVoucherId || meta?.financialVoucherId,
    financialVoucherNo: options.serverExistingOpening?.financialVoucherNo || meta?.financialVoucherNo,
    hasInventoryOpening: Boolean(
      options.serverExistingOpening?.hasInventoryOpening ||
        existingOpeningAudit ||
        meta?.inventoryAuditId
    ),
    inventoryAuditId: options.serverExistingOpening?.inventoryAuditId || existingOpeningAudit?.id || meta?.inventoryAuditId,
    inventoryMovementCount: options.serverExistingOpening?.inventoryMovementCount ?? meta?.inventoryMovementCount,
    lastImportedAt: meta?.importedAt,
    lastSourcePeriodId: meta?.sourcePeriodId,
    lastSourcePeriodName: meta?.sourcePeriodName,
  };

  return {
    sourcePeriodId,
    sourcePeriodName: sourcePeriod?.name || sourcePeriodId,
    targetPeriodId,
    targetPeriodName: targetPeriod?.name || targetPeriodId,
    targetStartDate: targetPeriod?.startDate || '1405/01/01',
    masterSections,
    totalMasterNew,
    totalMasterDuplicates,
    financialRows,
    financialSummary,
    inventoryRows,
    inventorySummary,
    existingOpening,
  };
}

export interface OperationalOpeningApplyResult {
  updatedDb: AppDatabase;
  copiedMasterCount: number;
  skippedDuplicateCount: number;
  financialAccountsUpdated: number;
  financialSettlementsCreated: number;
  inventoryAuditId?: string;
  inventoryRowsCreated: number;
}

/**
 * Applies the selected Opening Period Import into the operational `AppDatabase` layer
 * (master data copy with deduplication, bank/cash initial balances, counterparty opening balances,
 * and an opening `StockCountAudit` + `StockCount` rows).
 */
export function applyOperationalOpeningImport(
  db: AppDatabase,
  options: {
    sourcePeriodId: string;
    targetPeriodId: string;
    selectedMasterSections: CopySectionKey[];
    includeFinancialOpening: boolean;
    includeInventoryOpening: boolean;
    includeOpenMaintenanceWork?: boolean;
    financialRows: OpeningFinancialRow[];
    inventoryRows: OpeningInventoryRow[];
    replaceExistingOpening: boolean;
    actorName?: string;
    serverVoucherMeta?: { financialVoucherId?: string; financialVoucherNo?: string; inventoryMovementCount?: number };
  }
): OperationalOpeningApplyResult {
  const targetPeriod = (db.periods || []).find((p) => p.id === options.targetPeriodId);
  const sourcePeriod = (db.periods || []).find((p) => p.id === options.sourcePeriodId);
  if (!targetPeriod || targetPeriod.isLocked) {
    throw new Error('دوره مقصد معتبر نیست یا قفل شده است.');
  }

  let working: AppDatabase = db;
  let copiedMasterCount = 0;
  let skippedDuplicateCount = 0;

  // 1) Master data sections in strict topological order (append + Persian/code/phone dedup)
  const topoIndex = (s: CopySectionKey) => {
    const idx = MASTER_DATA_COPY_SECTIONS.indexOf(s);
    return idx >= 0 ? idx : MASTER_DATA_COPY_SECTIONS.length;
  };
  const orderedSections = ALL_OPENING_MASTER_SECTIONS.filter((s) =>
    options.selectedMasterSections.includes(s)
  ).sort((a, b) => topoIndex(a) - topoIndex(b));
  for (const section of orderedSections) {
    const previewItems = getCopyPreviewItems(working, section, options.sourcePeriodId);
    if (previewItems.length === 0) continue;
    const res = executeCopyFromPeriod(working, {
      section,
      sourcePeriodId: options.sourcePeriodId,
      targetPeriodId: options.targetPeriodId,
      selectedIds: previewItems.map((p) => p.id),
      mode: 'append',
    });
    working = res.updatedDb;
    copiedMasterCount += res.copiedCount;
    skippedDuplicateCount += res.skippedCount;
  }

  // 1b) Optional Admin-explicit transfer of open/unfinished CMMS requests & work orders
  if (options.includeOpenMaintenanceWork) {
    for (const openSec of ['maintenanceRequests', 'maintenanceWorkOrders'] as const) {
      const previewItems = getCopyPreviewItems(working, openSec, options.sourcePeriodId);
      if (previewItems.length === 0) continue;
      const res = executeCopyFromPeriod(working, {
        section: openSec,
        sourcePeriodId: options.sourcePeriodId,
        targetPeriodId: options.targetPeriodId,
        selectedIds: previewItems.map((p) => p.id),
        mode: 'append',
      });
      working = res.updatedDb;
      copiedMasterCount += res.copiedCount;
      skippedDuplicateCount += res.skippedCount;
    }
  }

  const targetStartDate = targetPeriod.startDate || '1405/01/01';
  const sourceLabel = sourcePeriod?.name || options.sourcePeriodId;

  // 2) Financial opening balances (operational layer: bankAccounts, cashDrawers, counterpartySettlements)
  let financialAccountsUpdated = 0;
  let financialSettlementsCreated = 0;

  if (options.includeFinancialOpening && options.financialRows.length > 0) {
    const nextDb: any = { ...working };
    const tgtBanks = (nextDb.bankAccounts || []).map((b: any) => ({ ...b }));
    const tgtCash = (nextDb.cashDrawers || []).map((c: any) => ({ ...c }));
    const tgtCustomers = (nextDb.customers || []).filter((c: any) => c && c.periodId === options.targetPeriodId);
    const tgtSuppliers = (nextDb.suppliers || []).filter((s: any) => s && s.periodId === options.targetPeriodId);

    let nextSettlements: CounterpartySettlement[] = Array.isArray(nextDb.counterpartySettlements)
      ? [...nextDb.counterpartySettlements]
      : [];

    if (options.replaceExistingOpening) {
      nextSettlements = nextSettlements.filter(
        (s) =>
          !(
            s.periodId === options.targetPeriodId &&
            String((s as any).notes || '').includes('OPENING_BALANCE_')
          )
      );
    }

    const nextSettleId = createSimpleIdGenerator(nextSettlements, 'cs');
    let settleSeq = 1;

    for (const row of options.financialRows) {
      const amount = roundRial(row.debit > 0 ? row.debit : row.credit);
      if (amount === 0) continue;

      if (row.category === 'bank') {
        const matchBank = tgtBanks.find(
          (b: any) =>
            b.periodId === options.targetPeriodId &&
            ((row.subledgerCode && norm(b.accountNo) === norm(row.subledgerCode)) ||
              (row.entityCode && norm(b.accountNo) === norm(row.entityCode)) ||
              norm(`${b.bankName} ${b.branchName || ''}`) === norm(row.accountTitle))
        );
        if (matchBank) {
          matchBank.initialBalance = roundRial(row.netBalance);
          matchBank.currentBalance = roundRial(row.netBalance);
          financialAccountsUpdated += 1;
        }
      } else if (row.category === 'cash') {
        const matchDrawer = tgtCash.find(
          (c: any) =>
            c.periodId === options.targetPeriodId &&
            ((row.entityCode && norm(c.code) === norm(row.entityCode)) ||
              norm(c.name) === norm(row.accountTitle))
        );
        if (matchDrawer) {
          matchDrawer.initialBalance = roundRial(row.netBalance);
          matchDrawer.currentBalance = roundRial(row.netBalance);
          financialAccountsUpdated += 1;
        }
      } else if (row.category === 'customer' || row.category === 'supplier') {
        const list = row.category === 'customer' ? tgtCustomers : tgtSuppliers;
        const matchedParty = list.find(
          (p: any) =>
            (row.entityCode && norm(p.code) === norm(row.entityCode)) ||
            (row.subledgerName && norm(p.name) === norm(row.subledgerName))
        );
        const partyId = matchedParty?.id || row.entityId || '';
        const partyName = matchedParty?.name || row.subledgerName || row.accountTitle;
        const directionTag = row.debit > 0 ? 'OPENING_BALANCE_DEBIT' : 'OPENING_BALANCE_CREDIT';
        const directionFa = row.debit > 0 ? 'مانده بدهکار اول دوره' : 'مانده بستانکار اول دوره';

        // Avoid duplicate if not replacing
        const alreadyExists = nextSettlements.some(
          (s) =>
            s.periodId === options.targetPeriodId &&
            s.partyType === row.category &&
            (s.partyId === partyId || norm(s.partyName) === norm(partyName)) &&
            String((s as any).notes || '').includes('OPENING_BALANCE_')
        );
        if (!alreadyExists) {
          nextSettlements.push({
            id: nextSettleId(),
            periodId: options.targetPeriodId,
            settlementNo: `OPN-${options.targetPeriodId}-${String(settleSeq++).padStart(3, '0')}`,
            date: targetStartDate,
            partyType: row.category,
            partyId,
            partyName,
            totalSettledAmount: amount,
            notes: `${directionTag} | ${directionFa} منتقل‌شده از ${sourceLabel} (${options.sourcePeriodId})`,
            registeredBy: options.actorName || 'سیستم',
            createdAt: new Date().toISOString(),
          } as CounterpartySettlement);
          financialSettlementsCreated += 1;
        }
      }
    }

    nextDb.bankAccounts = tgtBanks;
    nextDb.cashDrawers = tgtCash;
    nextDb.counterpartySettlements = nextSettlements;
    working = nextDb as AppDatabase;
  }

  // 3) Inventory opening balances (operational layer: StockCountAudit type='opening' + StockCount rows)
  let inventoryAuditId: string | undefined;
  let inventoryRowsCreated = 0;

  if (options.includeInventoryOpening && options.inventoryRows.length > 0) {
    const nextDb: any = { ...working };
    let nextAudits: StockCountAudit[] = Array.isArray(nextDb.stockCountAudits)
      ? [...nextDb.stockCountAudits]
      : [];
    let nextCounts: StockCount[] = Array.isArray(nextDb.stockCounts) ? [...nextDb.stockCounts] : [];

    if (options.replaceExistingOpening) {
      const oldOpeningAuditIds = new Set(
        nextAudits
          .filter((a) => a && a.periodId === options.targetPeriodId && a.auditType === 'opening')
          .map((a) => a.id)
      );
      if (oldOpeningAuditIds.size > 0) {
        nextAudits = nextAudits.filter((a) => !oldOpeningAuditIds.has(a.id));
        nextCounts = nextCounts.filter((c) => !oldOpeningAuditIds.has(c.auditId));
      }
    }

    const nextAuditIdGen = createSimpleIdGenerator(nextAudits, 'sca');
    const nextCountIdGen = createSimpleIdGenerator(nextCounts, 'sc');
    const auditId = nextAuditIdGen();
    inventoryAuditId = auditId;

    const tgtItems = (nextDb.items || []).filter((i: any) => i && i.periodId === options.targetPeriodId);
    const tgtProducts = (nextDb.products || []).filter((p: any) => p && p.periodId === options.targetPeriodId);
    const tgtWarehouses = (nextDb.warehouses || []).filter((w: any) => w && w.periodId === options.targetPeriodId);

    const newAudit: StockCountAudit = {
      id: auditId,
      auditNo: `OPN-INV-${options.targetPeriodId}`,
      periodId: options.targetPeriodId,
      title: `سند افتتاحیه انبار (انتقال از ${sourceLabel})`,
      date: targetStartDate,
      auditType: 'opening',
      status: 'approved',
      approvedBy: options.actorName || 'ادمین',
      approvedAt: new Date().toISOString(),
      adjustedSummary: `انتقال خودکار موجودی پایانی از دوره ${sourceLabel} (${options.sourcePeriodId})`,
    };
    nextAudits.push(newAudit);

    for (const invRow of options.inventoryRows) {
      if (invRow.quantity <= 0) continue;
      let targetEntityId = invRow.entityId;
      if (invRow.entityKind === 'item') {
        const matched = tgtItems.find(
          (it: any) =>
            (invRow.code && (norm(it.code) === norm(invRow.code) || norm(it.accountId) === norm(invRow.code))) ||
            norm(it.name) === norm(invRow.name)
        );
        if (matched) targetEntityId = matched.id;
      } else {
        const matched = tgtProducts.find(
          (pr: any) =>
            (invRow.code && (norm(pr.code) === norm(invRow.code) || norm(pr.accountId) === norm(invRow.code))) ||
            norm(pr.name) === norm(invRow.name)
        );
        if (matched) targetEntityId = matched.id;
      }

      const matchedWh = tgtWarehouses.find((w: any) => norm(w.name) === norm(invRow.warehouseName));

      nextCounts.push({
        id: nextCountIdGen(),
        auditId,
        periodId: options.targetPeriodId,
        itemId: targetEntityId,
        entityKind: invRow.entityKind,
        countUnitMode: 'primary',
        fullPackages: invRow.quantity,
        looseQty: 0,
        totalCalculatedQty: invRow.quantity,
        value: roundRial(invRow.totalValue),
        warehouse: matchedWh?.id || invRow.warehouseName,
        countDate: targetStartDate,
        notes: `سند افتتاحیه انبار از دوره ${sourceLabel} (بهای واحد: ${roundRial(invRow.unitCost)} ریال)`,
      });
      inventoryRowsCreated += 1;
    }

    nextDb.stockCountAudits = nextAudits;
    nextDb.stockCounts = nextCounts;
    working = nextDb as AppDatabase;
  }

  // 4) Stamp Period.openingImportMeta cleanly on target period
  const nextPeriods = (working.periods || []).map((p) => {
    if (p.id !== options.targetPeriodId) return p;
    return {
      ...p,
      openingImportMeta: {
        sourcePeriodId: options.sourcePeriodId,
        sourcePeriodName: sourceLabel,
        importedAt: new Date().toISOString(),
        importedBy: options.actorName || 'ادمین',
        financialVoucherId: options.serverVoucherMeta?.financialVoucherId ?? p.openingImportMeta?.financialVoucherId,
        financialVoucherNo: options.serverVoucherMeta?.financialVoucherNo ?? p.openingImportMeta?.financialVoucherNo,
        inventoryAuditId: inventoryAuditId ?? p.openingImportMeta?.inventoryAuditId,
        inventoryMovementCount:
          options.serverVoucherMeta?.inventoryMovementCount ??
          (inventoryRowsCreated > 0 ? inventoryRowsCreated : p.openingImportMeta?.inventoryMovementCount),
        mode: options.replaceExistingOpening ? ('replace' as const) : ('merge' as const),
      },
    };
  });

  working = {
    ...working,
    periods: nextPeriods,
  };

  return {
    updatedDb: working,
    copiedMasterCount,
    skippedDuplicateCount,
    financialAccountsUpdated,
    financialSettlementsCreated,
    inventoryAuditId,
    inventoryRowsCreated,
  };
}
