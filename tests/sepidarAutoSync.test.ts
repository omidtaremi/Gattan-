/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unit tests for Formula-Safe Sepidar Auto-Sync Engine & Composite Treasury Receipts.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  codesMatchIgnoringLeadingZeros,
  computeActiveSepidarPartyIds,
  computeEffectiveSqlDateBounds,
  syncSepidarItemFormulaSafe,
  buildCompositeTreasuryReceiptFromSepidar,
  rebuildSepidarProductSales,
  extractSepidarDocTimeAndHour,
  extractSepidarPartyPhone,
} from '../src/server/sepidarAutoSyncEngine.ts';
import fs from 'node:fs';
import path from 'node:path';
import { upsertExternalPosInvoicesBulk } from '../src/server/erpOperationsRepo.ts';
import {
  getReceiptChannelBreakdown,
  getReceiptCashDrawerInflow,
  getReceiptBankAccountInflow,
  getReceiptPosTerminalStats,
  getReceiptPaymentLines,
  isCompositeReceipt,
  isSepidarTaggedRecord,
} from '../src/shared/treasuryReceipt.ts';
import { DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG, SEPIDAR_ALLOWED_FIELDS } from '../src/shared/sepidarPos.ts';
import type { Product, ProductCategory, ProductSale, SalesTransaction } from '../src/types';

test('Leading-zero product matching preserves accountId, unit, cogsPrice, and formula link while stamping Sepidar metadata', () => {
  const existingProduct: Product = {
    id: 'prod-102',
    periodId: 'p-1405',
    code: '102',
    accountId: '102',
    name: 'کیک شکلاتی',
    categoryId: 'cat-1',
    unit: 'کیلو',
    barcode: '',
    packageType: 'سلفون',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 450000,
    cogsPrice: 280000,
    productSupplyType: 'produced',
    isPurchased: false,
    isWip: false,
  };
  const products: Product[] = [existingProduct];
  const categories: ProductCategory[] = [{ id: 'cat-1', periodId: 'p-1405', name: 'کیک' }];
  const formula = { id: 'f-1', periodId: 'p-1405', productId: '102', ingredients: [] };

  assert.equal(codesMatchIgnoringLeadingZeros('0102', '102'), true);
  assert.equal(codesMatchIgnoringLeadingZeros('۰۰۱۰۲', '102'), true);

  const res = syncSepidarItemFormulaSafe({
    rec: {
      id: 'stg-item-1',
      entityType: 'item',
      sourceId: '501',
      sourceDbName: 'Sepidar01',
      agentId: 'ag-1',
      docDate: null,
      jalaliDate: null,
      jalaliYearMonth: null,
      docNumber: '0102',
      rawStateCode: null,
      isReturn: false,
      isActiveInSource: true,
      totalAmountRial: 0,
      netAmountRial: 0,
      payload: {
        ItemID: 501,
        Code: '0102',
        Title: 'کیک شکلاتی سپیدار',
        SalePrice: 520000,
        UnitTitle: 'عدد',
        Barcode: '6260000102',
      },
      matchStatus: 'new',
      erpEntityType: null,
      erpRecordId: null,
    },
    products,
    productCategories: categories,
    activePeriodId: 'p-1405',
    config: {
      ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG,
      enabled: true,
      updateExistingProductPrices: true,
      updateExistingProductTitles: false,
    },
  });

  assert.equal(res.outcome, 'updated');
  assert.equal(res.erpProductId, 'prod-102');
  // Formula-critical fields strictly preserved!
  assert.equal(products[0].accountId, '102');
  assert.equal(products[0].accountId, formula.productId);
  assert.equal(products[0].unit, 'کیلو');
  assert.equal(products[0].cogsPrice, 280000);
  assert.equal(products[0].productSupplyType, 'produced');
  assert.equal(products[0].name, 'کیک شکلاتی'); // title update disabled
  // Price & barcode updated, Sepidar tag + original leading-zero code recorded
  assert.equal(products[0].salePrice, 520000);
  assert.equal(products[0].barcode, '6260000102');
  assert.equal(products[0].sourceSystem, 'sepidar');
  assert.equal(products[0].sourceLabel, 'سپیدار');
  assert.equal(products[0].sepidarSourceId, '501');
  assert.equal(products[0].sepidarSourceCode, '0102');
  assert.equal(isSepidarTaggedRecord(products[0]), true);
});

test('Ambiguous leading-zero product codes go to needs_review without mutating ERP products', () => {
  const products: Product[] = [
    {
      id: 'prod-a',
      periodId: 'p-1405',
      code: '102',
      accountId: '102',
      name: 'محصول الف',
      categoryId: 'cat-1',
      unit: 'عدد',
      barcode: '',
      packageType: 'سلفون',
      qtyPerPackage: 1,
      weightPerPackage: 1,
      salePrice: 100000,
      cogsPrice: 50000,
    },
    {
      id: 'prod-b',
      periodId: 'p-1405',
      code: '0102',
      accountId: '0102',
      name: 'محصول ب',
      categoryId: 'cat-1',
      unit: 'عدد',
      barcode: '',
      packageType: 'سلفون',
      qtyPerPackage: 1,
      weightPerPackage: 1,
      salePrice: 100000,
      cogsPrice: 50000,
    },
  ];
  const res = syncSepidarItemFormulaSafe({
    rec: {
      id: 'stg-item-dup',
      entityType: 'item',
      sourceId: '502',
      sourceDbName: 'Sepidar01',
      agentId: 'ag-1',
      docDate: null,
      jalaliDate: null,
      jalaliYearMonth: null,
      docNumber: '00102',
      rawStateCode: null,
      isReturn: false,
      isActiveInSource: true,
      totalAmountRial: 0,
      netAmountRial: 0,
      payload: { ItemID: 502, Code: '00102', Title: 'تست مبهم', SalePrice: 200000 },
      matchStatus: 'new',
      erpEntityType: null,
      erpRecordId: null,
    },
    products,
    productCategories: [{ id: 'cat-1', periodId: 'p-1405', name: 'عمومی' }],
    activePeriodId: 'p-1405',
    config: { ...DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG, enabled: true },
  });

  assert.equal(res.outcome, 'needs_review');
  assert.equal(res.mutatedProducts, false);
  assert.equal(products.length, 2);
});

test('Customer activity filter skips zero-balance/zero-turnover parties and includes active or indirect receipt parties', () => {
  const baseRow = {
    sourceDbName: 'Sepidar01',
    agentId: 'ag-1',
    docDate: '2026-04-01T10:00:00',
    jalaliDate: '1405/01/12',
    jalaliYearMonth: '1405-01',
    docNumber: '1',
    rawStateCode: '1',
    isReturn: false,
    isActiveInSource: true,
    totalAmountRial: 100000,
    netAmountRial: 100000,
    matchStatus: 'new',
    erpEntityType: null,
    erpRecordId: null,
  };

  const parties = [
    { ...baseRow, id: 'p1', entityType: 'party' as const, sourceId: '10', payload: { PartyID: 10, Name: 'بی‌گردش', CustomerCredit: 0 } },
    { ...baseRow, id: 'p2', entityType: 'party' as const, sourceId: '20', payload: { PartyID: 20, Name: 'دارای مانده', CustomerCredit: 500000 } },
    { ...baseRow, id: 'p3', entityType: 'party' as const, sourceId: '30', payload: { PartyID: 30, Name: 'دارای فاکتور', CustomerCredit: 0 } },
    { ...baseRow, id: 'p4', entityType: 'party' as const, sourceId: '40', payload: { PartyID: 40, Name: 'دریافت از طریق تسویه', CustomerCredit: 0 } },
    { ...baseRow, id: 'p5', entityType: 'party' as const, sourceId: '50', payload: { PartyID: 50, Name: 'فقط فاکتور باطل‌شده', CustomerCredit: 0 } },
  ];

  const documents = [
    { ...baseRow, id: 's1', entityType: 'sale_invoice' as const, sourceId: '1001', payload: { PartyRef: 30 } },
    { ...baseRow, id: 's2', entityType: 'sale_invoice' as const, sourceId: '1002', rawStateCode: '3', payload: { PartyRef: 50 } }, // cancelled
    { ...baseRow, id: 's3', entityType: 'sale_invoice' as const, sourceId: '1003', rawStateCode: '0', payload: { PartyRef: 40 } }, // draft invoice referenced by receipt settlement
    {
      ...baseRow,
      id: 'r1',
      entityType: 'receipt' as const,
      sourceId: '2001',
      payload: {
        PartyRef: null,
        Settlements: [{ SaleInvoiceRef: 1003 }],
      },
    },
  ];

  const activeIds = computeActiveSepidarPartyIds({
    parties,
    documents,
    statusMap: new Map(),
    autoSyncStartDate: null,
    periodStartJalali: '1405/01/01',
    periodEndJalali: '1405/12/29',
  });

  assert.equal(activeIds.has('10'), false); // zero balance & zero turnover -> skipped
  assert.equal(activeIds.has('20'), true);  // non-zero balance
  assert.equal(activeIds.has('30'), true);  // active sale invoice
  assert.equal(activeIds.has('40'), true);  // linked via receipt -> Settlements -> SaleInvoiceRef
  assert.equal(activeIds.has('50'), false); // only cancelled sale invoice
});

test('Composite TreasuryReceipt builder maps multi-channel Sepidar POS.Receipt 1-to-1 and channel breakdowns sum accurately', () => {
  const receipt = buildCompositeTreasuryReceiptFromSepidar({
    rec: {
      id: 'stg-r-99',
      entityType: 'receipt',
      sourceId: '9901',
      sourceDbName: 'Sepidar01',
      agentId: 'ag-1',
      docDate: '2026-04-05T14:30:00',
      jalaliDate: '1405/01/16',
      jalaliYearMonth: '1405-01',
      docNumber: '4401',
      rawStateCode: '1',
      isReturn: false,
      isActiveInSource: true,
      totalAmountRial: 1000000,
      netAmountRial: 1000000,
      payload: {
        ReceiptID: 9901,
        Number: '4401',
        CashRef: 1,
        CashAmount: 200000,
        PosItems: [
          { ReceiptPOSItemID: 1, POSRef: 11, Amount: 300000, TransactionNumber: 'TRK-111' },
          { ReceiptPOSItemID: 2, POSRef: 12, Amount: 250000, TransactionNumber: 'TRK-222' },
        ],
        BankReceiptItems: [
          { ReceiptBankReceiptItemID: 1, BankAccountRef: 21, Amount: 250000, Number: 'BNK-777' },
        ],
      },
      matchStatus: 'new',
      erpEntityType: null,
      erpRecordId: null,
    },
    activePeriodId: 'p-1405',
    counterpartyId: 'cust-1',
    counterpartyName: 'مشتری نمونه',
    counterpartyType: 'customer',
    cashDrawerIdBySepidarId: new Map([['1', 'cd-1']]),
    posTerminalBySepidarId: new Map([
      ['11', { id: 'pos-1', bankAccountId: 'bank-1' }],
      ['12', { id: 'pos-2', bankAccountId: 'bank-2' }],
    ]),
    bankAccountIdBySepidarId: new Map([['21', 'bank-1']]),
    status: 'confirmed',
  });

  assert.equal(receipt.paymentMethod, 'composite');
  assert.equal(isCompositeReceipt(receipt), true);
  assert.equal(receipt.amount, 1000000);
  assert.equal(getReceiptPaymentLines(receipt).length, 4);
  assert.equal(isSepidarTaggedRecord(receipt), true);

  const bd = getReceiptChannelBreakdown(receipt);
  assert.equal(bd.cashRial, 200000);
  assert.equal(bd.posRial, 550000);
  assert.equal(bd.bankTransferRial, 250000);
  assert.equal(bd.chequeRial, 0);
  assert.equal(bd.totalRial, 1000000);

  assert.equal(getReceiptCashDrawerInflow(receipt, 'cd-1'), 200000);
  assert.equal(getReceiptCashDrawerInflow(receipt, 'cd-2'), 0);

  // bank-1 receives POS-1 (300k) + Bank transfer (250k) = 550k
  assert.equal(getReceiptBankAccountInflow(receipt, 'bank-1'), 550000);
  assert.equal(getReceiptBankAccountInflow(receipt, 'bank-2'), 250000);

  const pos1Stats = getReceiptPosTerminalStats(receipt, 'pos-1');
  assert.equal(pos1Stats.count, 1);
  assert.equal(pos1Stats.total, 300000);
  const pos2Stats = getReceiptPosTerminalStats(receipt, 'pos-2');
  assert.equal(pos2Stats.count, 1);
  assert.equal(pos2Stats.total, 250000);
});

test('rebuildSepidarProductSales preserves Excel/manual rows and deterministically aggregates Sepidar sales + negative returns', () => {
  const existingProductSales: ProductSale[] = [
    {
      id: 'ps-excel-1',
      salesPeriodId: 'sp-1405-01',
      periodId: 'p-1405',
      productId: 'prod-1',
      qtySold: 50,
      discount: 0,
      preDiscountAmount: 5000000,
      netSalesAmount: 5000000,
      month: 1,
      year: 1405,
    },
    {
      id: 'sep-ps-p-1405-1405-02-prod-1',
      salesPeriodId: 'sp-1405-02',
      periodId: 'p-1405',
      productId: 'prod-1',
      qtySold: 999, // stale old value that should be replaced
      discount: 0,
      preDiscountAmount: 999000,
      netSalesAmount: 999000,
      month: 2,
      year: 1405,
      sourceSystem: 'sepidar',
      sourceLabel: 'سپیدار',
    },
  ];

  const salesTransactions: SalesTransaction[] = [
    {
      id: 'sep-stx-100-1',
      periodId: 'p-1405',
      dateStr: '1405/02/05',
      year: 1405,
      month: 2,
      dayOfMonth: 5,
      hour: 11,
      weekday: 'شنبه',
      productId: 'prod-1',
      productCode: '102',
      productName: 'کیک',
      categoryId: 'cat-1',
      categoryName: 'کیک',
      qtySold: 10,
      unitPrice: 100000,
      salesAmount: 900000,
      discount: 100000,
      sourceSystem: 'sepidar',
      sourceLabel: 'سپیدار',
    },
    {
      id: 'sep-stx-101-1',
      periodId: 'p-1405',
      dateStr: '1405/02/06',
      year: 1405,
      month: 2,
      dayOfMonth: 6,
      hour: 12,
      weekday: 'یکشنبه',
      productId: 'prod-1',
      productCode: '102',
      productName: 'کیک',
      categoryId: 'cat-1',
      categoryName: 'کیک',
      qtySold: -2,
      unitPrice: 100000,
      salesAmount: -180000,
      discount: -20000,
      sourceSystem: 'sepidar',
      sourceLabel: 'سپیدار',
    },
  ];

  const rebuilt = rebuildSepidarProductSales({
    existingProductSales,
    salesTransactions,
    activePeriodId: 'p-1405',
  });

  // Excel row preserved untouched
  const excelRow = rebuilt.find((r) => r.id === 'ps-excel-1');
  assert.ok(excelRow);
  assert.equal(excelRow.qtySold, 50);

  // Sepidar row deterministically recalculated (10 - 2 = 8, 900k - 180k = 720k)
  const sepRow = rebuilt.find((r) => r.id === 'sep-ps-p-1405-1405-02-prod-1');
  assert.ok(sepRow);
  assert.equal(sepRow.qtySold, 8);
  assert.equal(sepRow.netSalesAmount, 720000);
  assert.equal(sepRow.discount, 80000);
  assert.equal(sepRow.preDiscountAmount, 800000);
  assert.equal(sepRow.sourceLabel, 'سپیدار');
});

test('extractSepidarDocTimeAndHour extracts exact local time/hour from CreationDate when Date is midnight, preserves hour 0, and keeps business-date weekday', () => {
  // 1. Standard Sepidar POS.SaleInvoice: Date is date-only midnight, CreationDate holds actual local registration time
  const r1 = extractSepidarDocTimeAndHour({
    docDate: '2026-04-05T00:00:00.000Z', // Sunday -> یکشنبه
    creationDate: '2026-04-05T18:45:12.000Z',
    lastModDate: '2026-04-06T09:10:00.000Z',
  });
  assert.equal(r1.time, '18:45:12');
  assert.equal(r1.shortTime, '18:45');
  assert.equal(r1.hour, 18);
  assert.equal(r1.weekday, 'یکشنبه');

  // 2. Real after-midnight sale (00:25:09) MUST preserve hour 0 (not corrupt to 12!)
  const r2 = extractSepidarDocTimeAndHour({
    docDate: '2026-04-05T00:00:00.000Z',
    creationDate: '2026-04-05T00:25:09.000Z',
  });
  assert.equal(r2.time, '00:25:09');
  assert.equal(r2.shortTime, '00:25');
  assert.equal(r2.hour, 0);

  // 3. Explicit Time column (including Persian digits) takes highest priority
  const r3 = extractSepidarDocTimeAndHour({
    docDate: '2026-04-05T00:00:00.000Z',
    explicitTime: '۰۹:۱۵:۳۰',
    creationDate: '2026-04-05T10:00:00.000Z',
  });
  assert.equal(r3.time, '09:15:30');
  assert.equal(r3.shortTime, '09:15');
  assert.equal(r3.hour, 9);

  // 4. Older staging rows without CreationDate fall back to LastModificationDate while weekday stays on docDate
  const r4 = extractSepidarDocTimeAndHour({
    docDate: '2026-04-05T00:00:00.000Z', // Sunday -> یکشنبه
    lastModDate: '2026-04-07T21:08:44.000Z', // Tuesday (must NOT overwrite weekday)
  });
  assert.equal(r4.time, '21:08:44');
  assert.equal(r4.shortTime, '21:08');
  assert.equal(r4.hour, 21);
  assert.equal(r4.weekday, 'یکشنبه');

  // 5. No non-midnight timestamp anywhere -> safe default 12:00:00 / 12
  const r5 = extractSepidarDocTimeAndHour({
    docDate: '2026-04-05T00:00:00.000Z',
  });
  assert.equal(r5.time, '12:00:00');
  assert.equal(r5.shortTime, '12:00');
  assert.equal(r5.hour, 12);

  // 6. Server ingest allowlist keeps CreationDate, Time, and PartyPhone fields
  assert.ok(SEPIDAR_ALLOWED_FIELDS.sale_invoice.includes('CreationDate'));
  assert.ok(SEPIDAR_ALLOWED_FIELDS.sale_invoice.includes('Time'));
  assert.ok(SEPIDAR_ALLOWED_FIELDS.sale_invoice.includes('PartyPhone'));
  assert.ok(SEPIDAR_ALLOWED_FIELDS.receipt.includes('CreationDate'));
  assert.ok(SEPIDAR_ALLOWED_FIELDS.payment.includes('CreationDate'));
});

test('Windows Sepidar agent allowlist includes SaleInvoice.PartyPhone and extractSepidarPartyPhone prioritizes walk-in phone', () => {
  const allowlistSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'sepidar-agent-windows/allowlist.mjs'),
    'utf8'
  );
  const saleInvoiceBlock = allowlistSrc.slice(
    allowlistSrc.indexOf('sale_invoice:'),
    allowlistSrc.indexOf('sale_invoice_item:')
  );
  assert.ok(saleInvoiceBlock.includes("'PartyPhone'"));
  assert.ok(saleInvoiceBlock.includes("'PartyRealName'"));

  // Walk-in PartyPhone on invoice takes priority over generic master phone & normalizes Persian digits
  assert.equal(
    extractSepidarPartyPhone({ PartyPhone: ' ۰۹۱۲۳۴۵۶۷۸۹ ' }, '02188888888'),
    '09123456789'
  );
  // Empty/placeholder PartyPhone falls back to master phone
  assert.equal(extractSepidarPartyPhone({ PartyPhone: '0000' }, '09120001122'), '09120001122');
  assert.equal(extractSepidarPartyPhone({ PartyPhone: null }, '09120001122'), '09120001122');
  assert.equal(extractSepidarPartyPhone({ PartyPhone: '' }, null), null);
});

test('upsertExternalPosInvoicesBulk idempotently batches external invoices and preserves walk-in customerPhone', async () => {
  const res1 = await upsertExternalPosInvoicesBulk('branch-test-bulk', 'p-1405', [
    {
      sourceSystem: 'sepidar',
      sourceLabel: 'سپیدار',
      externalSourceId: 'inv-501',
      externalSourceCode: '501',
      invoiceNo: 'SEP-501',
      status: 'finalized',
      saleDate: '1405/01/15',
      saleTime: '14:20',
      customerName: 'مشتری متفرقه',
      customerPhone: '09121112233',
      lines: [],
      payments: [],
      grossTotal: 150000,
      discountTotal: 0,
      taxableTotal: 0,
      exemptTotal: 150000,
      vatTotal: 0,
      netTotal: 150000,
      paidTotal: 150000,
      creditBalanceRial: 0,
    },
    // Duplicate externalSourceId in same batch should be deduplicated cleanly
    {
      sourceSystem: 'sepidar',
      sourceLabel: 'سپیدار',
      externalSourceId: 'inv-501',
      externalSourceCode: '501',
      invoiceNo: 'SEP-501',
      status: 'finalized',
      saleDate: '1405/01/15',
      saleTime: '14:25',
      customerName: 'مشتری متفرقه',
      customerPhone: '09129998877',
      lines: [],
      payments: [],
      grossTotal: 150000,
      discountTotal: 0,
      taxableTotal: 0,
      exemptTotal: 150000,
      vatTotal: 0,
      netTotal: 150000,
      paidTotal: 150000,
      creditBalanceRial: 0,
    },
  ]);

  assert.equal(res1.createdCount, 1);
  assert.equal(res1.updatedCount, 0);
  assert.ok(res1.idByExternalSourceId.get('inv-501'));

  // Re-running updates idempotently without creating duplicates
  const res2 = await upsertExternalPosInvoicesBulk('branch-test-bulk', 'p-1405', [
    {
      sourceSystem: 'sepidar',
      sourceLabel: 'سپیدار',
      externalSourceId: 'inv-501',
      externalSourceCode: '501',
      invoiceNo: 'SEP-501',
      status: 'finalized',
      saleDate: '1405/01/15',
      saleTime: '14:30',
      customerName: 'مشتری متفرقه',
      customerPhone: '09129998877',
      lines: [],
      payments: [],
      grossTotal: 150000,
      discountTotal: 0,
      taxableTotal: 0,
      exemptTotal: 150000,
      vatTotal: 0,
      netTotal: 150000,
      paidTotal: 150000,
      creditBalanceRial: 0,
    },
  ]);
  assert.equal(res2.createdCount, 0);
  assert.equal(res2.updatedCount, 1);
  assert.equal(res2.idByExternalSourceId.get('inv-501'), res1.idByExternalSourceId.get('inv-501'));
});

test('computeEffectiveSqlDateBounds intersects active fiscal period and autoSyncStartDate accurately', () => {
  // Period only: 1405/01/01 .. 1405/12/29
  const b1 = computeEffectiveSqlDateBounds({
    periodStartJalali: '1405/01/01',
    periodEndJalali: '1405/12/29',
    autoSyncStartDate: null,
  });
  assert.equal(b1.minJalali, '1405/01/01');
  assert.equal(b1.maxJalali, '1405/12/29');
  assert.equal(b1.minIso, '2026-03-21');
  assert.equal(b1.maxIso, '2027-03-20');

  // autoSyncStartDate later than period start narrows the lower bound
  const b2 = computeEffectiveSqlDateBounds({
    periodStartJalali: '1405/01/01',
    periodEndJalali: '1405/12/29',
    autoSyncStartDate: '2026-04-21', // 1405/02/01
  });
  assert.equal(b2.minJalali, '1405/02/01');
  assert.equal(b2.maxJalali, '1405/12/29');
  assert.equal(b2.minIso, '2026-04-21');

  // autoSyncStartDate earlier than period start still keeps active period start
  const b3 = computeEffectiveSqlDateBounds({
    periodStartJalali: '1405/01/01',
    periodEndJalali: '1405/12/29',
    autoSyncStartDate: '2025-03-21', // 1404/01/01
  });
  assert.equal(b3.minJalali, '1405/01/01');
  assert.equal(b3.minIso, '2026-03-21');

  // Persian/Arabic digits in period dates are normalized into exact SQL bounds
  const b4 = computeEffectiveSqlDateBounds({
    periodStartJalali: '۱۴۰۵/۰۱/۰۱',
    periodEndJalali: '۱۴۰۵/۱۲/۲۹',
    autoSyncStartDate: '۲۰۲۶-۰۴-۲۱',
  });
  assert.equal(b4.minJalali, '1405/02/01');
  assert.equal(b4.maxJalali, '1405/12/29');
  assert.equal(b4.minIso, '2026-04-21');
  assert.equal(b4.maxIso, '2027-03-20');
});

test('Sepidar auto-sync SQL ON CONFLICT targets strictly match PostgreSQL UNIQUE / PRIMARY KEY constraints', () => {
  const engineSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/server/sepidarAutoSyncEngine.ts'),
    'utf8'
  );
  const schemaSrc = fs.readFileSync(path.resolve(process.cwd(), 'db/schema.sql'), 'utf8');

  // Verify zero spread-push hazards remain (prevents RangeError: Maximum call stack size exceeded)
  const codeWithoutComments = engineSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.equal(/\.push\(\.\.\./.test(codeWithoutComments), false);

  // Verify sepidar_imported_documents ON CONFLICT matches the exact 5-column UNIQUE constraint in schema.sql
  assert.ok(
    schemaSrc.includes('UNIQUE (branch_id, source_system, source_db_name, doc_type, source_id)'),
    'db/schema.sql must declare the 5-column UNIQUE constraint on sepidar_imported_documents'
  );
  assert.ok(
    engineSrc.includes('ON CONFLICT (branch_id, source_system, source_db_name, doc_type, source_id)'),
    'sepidarAutoSyncEngine.ts must match the exact 5-column UNIQUE constraint on sepidar_imported_documents'
  );
  assert.equal(
    engineSrc.includes('ON CONFLICT (branch_id, doc_type, source_id)'),
    false,
    'Invalid 3-column ON CONFLICT on sepidar_imported_documents must not exist'
  );
  // Verify sepidar_auto_sync_settings ON CONFLICT matches its PRIMARY KEY (branch_id)
  assert.ok(engineSrc.includes('branch_id TEXT PRIMARY KEY'));
  assert.ok(engineSrc.includes('ON CONFLICT (branch_id)'));
});


