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
  syncSepidarItemFormulaSafe,
  buildCompositeTreasuryReceiptFromSepidar,
  rebuildSepidarProductSales,
} from '../src/server/sepidarAutoSyncEngine.ts';
import {
  getReceiptChannelBreakdown,
  getReceiptCashDrawerInflow,
  getReceiptBankAccountInflow,
  getReceiptPosTerminalStats,
  getReceiptPaymentLines,
  isCompositeReceipt,
  isSepidarTaggedRecord,
} from '../src/shared/treasuryReceipt.ts';
import { DEFAULT_SEPIDAR_AUTO_SYNC_CONFIG } from '../src/shared/sepidarPos.ts';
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
