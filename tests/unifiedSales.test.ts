import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSalesProjectionsFromPosInvoices,
  getSourceLabelForSystem,
  parseSaleDateParts,
  parseSaleTimeAndHour,
} from '../src/shared/unifiedSalesProjection.ts';
import { canAccessSubTab, canAccessTab } from '../src/shared/rbac.ts';
import type { PosInvoiceLine, PosInvoiceRecord } from '../src/shared/erpOperations.ts';

function makeLine(overrides: Partial<PosInvoiceLine> & { productId: string; productName: string; qty: number; unitPrice: number }): PosInvoiceLine {
  const lineGross = overrides.lineGross ?? Math.round(overrides.qty * overrides.unitPrice);
  const lineDiscount = overrides.lineDiscount ?? 0;
  const lineNet = overrides.lineNet ?? Math.max(0, lineGross - lineDiscount);
  return {
    lineId: overrides.lineId || 'l1',
    productId: overrides.productId,
    productCode: overrides.productCode || '1001',
    productName: overrides.productName,
    saleMode: overrides.saleMode || 'unit',
    qty: overrides.qty,
    baseStockQty: overrides.baseStockQty ?? overrides.qty,
    unit: overrides.unit || 'عدد',
    unitPrice: overrides.unitPrice,
    packagingCost: overrides.packagingCost ?? 0,
    lineGross,
    lineDiscount,
    allocatedInvoiceDiscount: overrides.allocatedInvoiceDiscount ?? 0,
    totalLineDiscount: overrides.totalLineDiscount ?? lineDiscount,
    vatStatus: overrides.vatStatus || 'exempt',
    vatRatePercent: overrides.vatRatePercent ?? 0,
    taxableBase: overrides.taxableBase ?? 0,
    exemptBase: overrides.exemptBase ?? lineNet,
    vatAmount: overrides.vatAmount ?? 0,
    lineNet,
    unitCogsRial: overrides.unitCogsRial ?? 0,
    lineCogsRial: overrides.lineCogsRial ?? 0,
  };
}

function makeInvoice(overrides: Partial<PosInvoiceRecord>): PosInvoiceRecord {
  return {
    id: overrides.id || 'pos-inv-1',
    invoiceNo: overrides.invoiceNo || 'POS-1404-0001',
    branchId: 'main',
    periodId: 'period-1404',
    status: overrides.status || 'finalized',
    sourceSystem: overrides.sourceSystem || 'erp_pos',
    sourceLabel: overrides.sourceLabel,
    saleDate: overrides.saleDate || '1404/05/12',
    saleTime: overrides.saleTime || '11:30',
    isWalkIn: overrides.isWalkIn ?? true,
    customerName: overrides.customerName || 'مشتری تست',
    cashierName: overrides.cashierName || 'صندوقدار',
    warehouseId: overrides.warehouseId || 'MAIN',
    lines: overrides.lines || [],
    payments: overrides.payments || [],
    grossTotal: overrides.grossTotal ?? 0,
    discountTotal: overrides.discountTotal ?? 0,
    taxableTotal: overrides.taxableTotal ?? 0,
    exemptTotal: overrides.exemptTotal ?? 0,
    vatTotal: overrides.vatTotal ?? 0,
    netTotal: overrides.netTotal ?? 0,
    paidTotal: overrides.paidTotal ?? 0,
    cashReceivedRial: overrides.cashReceivedRial ?? 0,
    changeDueRial: overrides.changeDueRial ?? 0,
    creditBalanceRial: overrides.creditBalanceRial ?? 0,
    totalCogsRial: overrides.totalCogsRial ?? 0,
    vatRateSnapshot: overrides.vatRateSnapshot ?? null,
    sourceKey: overrides.sourceKey || `pos:${overrides.id || 'pos-inv-1'}`,
    history: overrides.history || [],
    createdBy: 'test',
    updatedBy: 'test',
    createdAt: '2025-08-03T08:00:00.000Z',
    updatedAt: '2025-08-03T08:00:00.000Z',
    ...overrides,
  };
}

const SAMPLE_PRODUCTS = [
  { id: 'p-cake', code: '1001', accountId: '1001', name: 'کیک شکلاتی', categoryId: 'cat-cake' },
  { id: 'p-latte', code: '1002', accountId: '1002', name: 'لاته وانیلی', categoryId: 'cat-cafe' },
];

const SAMPLE_CATEGORIES = [
  { id: 'cat-cake', name: 'قنادی و کیک' },
  { id: 'cat-cafe', name: 'کافه بار' },
];

test('parseSaleDateParts & parseSaleTimeAndHour normalize Persian digits and extract hour cleanly', () => {
  const d = parseSaleDateParts('۱۴۰۴/۵/۷');
  assert.equal(d.dateStr, '1404/05/07');
  assert.equal(d.year, 1404);
  assert.equal(d.month, 5);
  assert.equal(d.day, 7);

  const t = parseSaleTimeAndHour('۱۸:۴۵:۱۲');
  assert.equal(t.time, '18:45');
  assert.equal(t.hour, 18);

  assert.equal(getSourceLabelForSystem('sepidar'), 'سپیدار');
  assert.equal(getSourceLabelForSystem('online_store'), 'فروشگاه آنلاین');
  assert.equal(getSourceLabelForSystem('erp_pos'), 'صندوق ERP');
});

test('buildSalesProjectionsFromPosInvoices unifies ERP POS + Sepidar (with time) + Online Store and excludes voided/suspended', () => {
  const invoices: PosInvoiceRecord[] = [
    makeInvoice({
      id: 'inv-erp',
      invoiceNo: 'POS-1',
      saleDate: '1404/05/10',
      saleTime: '10:15',
      sourceSystem: 'erp_pos',
      lines: [
        makeLine({
          productId: 'p-cake',
          productCode: '1001',
          productName: 'کیک شکلاتی',
          qty: 2,
          unitPrice: 500_000,
          lineDiscount: 50_000,
        }),
      ],
    }),
    makeInvoice({
      id: 'inv-sep',
      invoiceNo: 'SEP-4041',
      externalSourceId: 'sep-900',
      externalSourceCode: '4041',
      saleDate: '1404/05/10',
      saleTime: '17:45',
      sourceSystem: 'sepidar',
      lines: [
        makeLine({
          productId: 'p-cake',
          productCode: '1001',
          productName: 'کیک شکلاتی',
          qty: 3,
          unitPrice: 500_000,
        }),
      ],
    }),
    makeInvoice({
      id: 'inv-online',
      invoiceNo: 'ONL-102',
      saleDate: '1404/05/11',
      saleTime: '21:20',
      sourceSystem: 'online_store',
      lines: [
        makeLine({
          productId: 'p-latte',
          productCode: '1002',
          productName: 'لاته وانیلی',
          qty: 4,
          unitPrice: 120_000,
          lineDiscount: 20_000,
        }),
      ],
    }),
    makeInvoice({
      id: 'inv-void',
      status: 'voided',
      lines: [
        makeLine({
          productId: 'p-cake',
          productName: 'کیک شکلاتی',
          qty: 99,
          unitPrice: 500_000,
        }),
      ],
    }),
    makeInvoice({
      id: 'inv-susp',
      status: 'suspended',
      lines: [
        makeLine({
          productId: 'p-latte',
          productName: 'لاته وانیلی',
          qty: 50,
          unitPrice: 120_000,
        }),
      ],
    }),
  ];

  const { salesTransactions, productSales } = buildSalesProjectionsFromPosInvoices({
    invoices,
    products: SAMPLE_PRODUCTS,
    categories: SAMPLE_CATEGORIES,
    periodId: 'period-1404',
  });

  assert.equal(salesTransactions.length, 3);
  const sepTx = salesTransactions.find((t) => t.posInvoiceId === 'inv-sep');
  assert.ok(sepTx);
  assert.equal(sepTx.time, '17:45');
  assert.equal(sepTx.hour, 17);
  assert.equal(sepTx.sourceSystem, 'sepidar');
  assert.equal(sepTx.sourceLabel, 'سپیدار');

  const onlineTx = salesTransactions.find((t) => t.posInvoiceId === 'inv-online');
  assert.ok(onlineTx);
  assert.equal(onlineTx.sourceLabel, 'فروشگاه آنلاین');
  assert.equal(onlineTx.hour, 21);

  const cakeMonthly = productSales.find((ps) => ps.productId === 'p-cake' && ps.month === 5);
  assert.ok(cakeMonthly);
  assert.equal(cakeMonthly.qtySold, 5);
  assert.equal(cakeMonthly.discount, 50_000);
  assert.equal(cakeMonthly.netSalesAmount, 2_450_000);
  assert.equal(cakeMonthly.preDiscountAmount, 2_500_000);

  const latteMonthly = productSales.find((ps) => ps.productId === 'p-latte' && ps.month === 5);
  assert.ok(latteMonthly);
  assert.equal(latteMonthly.qtySold, 4);
  assert.equal(latteMonthly.netSalesAmount, 460_000);
});

test('buildSalesProjectionsFromPosInvoices handles full returns, partial-return chains, and Sepidar return docs accurately', () => {
  const invoices: PosInvoiceRecord[] = [
    // 1) Single-step full return (no child return docs) -> excluded completely
    makeInvoice({
      id: 'inv-full-ret',
      status: 'returned',
      lines: [
        makeLine({
          productId: 'p-cake',
          productName: 'کیک شکلاتی',
          qty: 5,
          unitPrice: 100_000,
        }),
      ],
    }),
    // 2) Parent sold 4, then partial returns returned 1 + 3 (flipping parent to 'returned' with childReturnIds) -> nets to 0
    makeInvoice({
      id: 'inv-parent-chain',
      status: 'returned',
      childReturnIds: ['inv-child-1', 'inv-child-2'],
      lines: [
        makeLine({
          productId: 'p-latte',
          productName: 'لاته وانیلی',
          qty: 4,
          unitPrice: 100_000,
        }),
      ],
    }),
    makeInvoice({
      id: 'inv-child-1',
      status: 'returned',
      originalInvoiceId: 'inv-parent-chain',
      lines: [
        makeLine({
          productId: 'p-latte',
          productName: 'لاته وانیلی',
          qty: 1,
          unitPrice: 100_000,
        }),
      ],
    }),
    makeInvoice({
      id: 'inv-child-2',
      status: 'returned',
      originalInvoiceId: 'inv-parent-chain',
      lines: [
        makeLine({
          productId: 'p-latte',
          productName: 'لاته وانیلی',
          qty: 3,
          unitPrice: 100_000,
        }),
      ],
    }),
    // 3) Sepidar normal sale (10) + Sepidar return doc (2) -> nets to 8
    makeInvoice({
      id: 'sep-sale-1',
      sourceSystem: 'sepidar',
      status: 'finalized',
      lines: [
        makeLine({
          productId: 'p-cake',
          productName: 'کیک شکلاتی',
          qty: 10,
          unitPrice: 200_000,
        }),
      ],
    }),
    makeInvoice({
      id: 'sep-ret-1',
      sourceSystem: 'sepidar',
      status: 'returned',
      isReturnDoc: true,
      lines: [
        makeLine({
          productId: 'p-cake',
          productName: 'کیک شکلاتی',
          qty: 2,
          unitPrice: 200_000,
        }),
      ],
    }),
  ];

  const { productSales } = buildSalesProjectionsFromPosInvoices({
    invoices,
    products: SAMPLE_PRODUCTS,
    categories: SAMPLE_CATEGORIES,
    periodId: 'period-1404',
  });

  const latteMonthly = productSales.find((ps) => ps.productId === 'p-latte');
  assert.ok(latteMonthly);
  assert.equal(latteMonthly.qtySold, 0);
  assert.equal(latteMonthly.netSalesAmount, 0);

  const cakeMonthly = productSales.find((ps) => ps.productId === 'p-cake');
  assert.ok(cakeMonthly);
  assert.equal(cakeMonthly.qtySold, 8);
  assert.equal(cakeMonthly.netSalesAmount, 1_600_000);
});

test('RBAC backward compatibility preserves legacy POS and COGS/Sales report permissions in unified Sales module', () => {
  const legacyCashier = {
    role: 'صندوقدار',
    permissions: ['pos:checkout', 'pos:invoices'],
  };

  assert.equal(canAccessTab(legacyCashier, 'sales'), true);
  assert.equal(canAccessSubTab(legacyCashier, 'sales', 'checkout'), true);
  assert.equal(canAccessSubTab(legacyCashier, 'sales', 'invoices'), true);
  assert.equal(canAccessSubTab(legacyCashier, 'sales', 'products'), false);
  assert.equal(canAccessSubTab(legacyCashier, 'sales', 'reports'), false);

  const legacyCogsAnalyst = {
    role: 'تحلیل‌گر بهای تمام‌شده',
    permissions: ['cogs:analytics'],
  };

  assert.equal(canAccessTab(legacyCogsAnalyst, 'sales'), true);
  assert.equal(canAccessSubTab(legacyCogsAnalyst, 'sales', 'reports'), true);
  assert.equal(canAccessSubTab(legacyCogsAnalyst, 'sales', 'checkout'), false);
});
