import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RECEIPT_CHANNEL_METHOD,
  buildUnifiedReceiptFieldsFromLines,
  createDefaultPaymentLine,
  getReceiptChannelBreakdown,
  validateReceiptPaymentLines,
} from '../src/shared/treasuryReceipt.ts';
import { buildTreasuryReceiptFromPosInvoice } from '../src/server/erpOperationsRepo.ts';
import { buildCompositeTreasuryReceiptFromSepidar } from '../src/server/sepidarAutoSyncEngine.ts';
import type { PosInvoiceRecord } from '../src/shared/erpOperations.ts';

test('createDefaultPaymentLine defaults to POS and resolves linked bank account', () => {
  assert.equal(DEFAULT_RECEIPT_CHANNEL_METHOD, 'pos');
  const line = createDefaultPaymentLine(
    { amount: 500_000 },
    {
      posTerminals: [{ id: 'pos-1', bankAccountId: 'bank-mellat' }],
      defaultPosTerminalId: 'pos-1',
      defaultBankAccountId: 'bank-fallback',
    }
  );
  assert.equal(line.method, 'pos');
  assert.equal(line.amount, 500_000);
  assert.equal(line.posTerminalId, 'pos-1');
  assert.equal(line.bankAccountId, 'bank-mellat');
});

test('buildUnifiedReceiptFieldsFromLines ALWAYS populates paymentLines even for single-channel receipts', () => {
  const single = buildUnifiedReceiptFieldsFromLines(
    [
      {
        id: 'ln-1',
        method: 'pos',
        amount: 1_250_000,
        posTerminalId: 'pos-1',
        posTrackingNo: '998877',
      },
    ],
    {
      posTerminals: [{ id: 'pos-1', bankAccountId: 'bank-1' }],
    }
  );

  assert.equal(single.paymentMethod, 'pos');
  assert.equal(single.amount, 1_250_000);
  assert.equal(single.paymentLines?.length, 1);
  assert.equal(single.posTerminalId, 'pos-1');
  assert.equal(single.bankAccountId, 'bank-1');
  assert.equal(single.posTrackingNo, '998877');
});

test('buildUnifiedReceiptFieldsFromLines handles multi-channel prepayment (POS + Cash + Bank + Cheque)', () => {
  const multi = buildUnifiedReceiptFieldsFromLines(
    [
      { id: 'l1', method: 'pos', amount: 1_000_000, posTerminalId: 'pos-1' },
      { id: 'l2', method: 'cash', amount: 500_000, cashDrawerId: 'cash-1' },
      { id: 'l3', method: 'bank_transfer', amount: 750_000, bankAccountId: 'bank-2', bankTransferRef: 'TR-55' },
      {
        id: 'l4',
        method: 'cheque',
        amount: 2_000_000,
        chequeDetails: {
          chequeNo: '445566',
          sayadNo: '1234567890123456',
          dueDate: '1405/03/01',
          bankName: 'بانک ملت',
          drawerName: 'آقای رضایی',
          status: 'pending',
        },
      },
    ],
    {
      posTerminals: [{ id: 'pos-1', bankAccountId: 'bank-1' }],
    }
  );

  assert.equal(multi.paymentMethod, 'composite');
  assert.equal(multi.amount, 4_250_000);
  assert.equal(multi.paymentLines?.length, 4);
  assert.equal(multi.chequeDetails?.sayadNo, '1234567890123456');

  const breakdown = getReceiptChannelBreakdown(multi);
  assert.equal(breakdown.posRial, 1_000_000);
  assert.equal(breakdown.cashRial, 500_000);
  assert.equal(breakdown.bankTransferRial, 750_000);
  assert.equal(breakdown.chequeRial, 2_000_000);
  assert.equal(breakdown.totalRial, 4_250_000);
});

test('validateReceiptPaymentLines enforces positive total and cheque identifier', () => {
  const emptyRes = validateReceiptPaymentLines([{ id: '1', method: 'pos', amount: 0 }]);
  assert.equal(emptyRes.ok, false);

  const missingChequeId = validateReceiptPaymentLines([
    {
      id: 'c1',
      method: 'cheque',
      amount: 3_000_000,
      chequeDetails: {
        chequeNo: '',
        sayadNo: '',
        dueDate: '1405/02/10',
        bankName: 'بانک ملی',
        drawerName: 'مشتری',
        status: 'pending',
      },
    },
  ]);
  assert.equal(missingChequeId.ok, false);

  const validCheque = validateReceiptPaymentLines([
    {
      id: 'c2',
      method: 'cheque',
      amount: 3_000_000,
      chequeDetails: {
        chequeNo: '778899',
        sayadNo: '',
        dueDate: '1405/02/10',
        bankName: 'بانک ملی',
        drawerName: 'مشتری',
        status: 'pending',
      },
    },
  ]);
  assert.equal(validCheque.ok, true);
});

test('buildTreasuryReceiptFromPosInvoice excludes credit lines and links receiptVoucherId', () => {
  const fakeInvoice = {
    id: 'inv-1001',
    invoiceNo: 'POS-1405-001',
    saleDate: '1405/01/15',
    saleTime: '14:20',
    customerId: 'cust-1',
    customerName: 'شرکت بهار',
    cashierId: 'u-1',
    cashierName: 'صندوقدار ۱',
    receiptVoucherId: 'vch-rcpt-1',
    receiptVoucherNo: 'VCH-100',
    payments: [
      { paymentId: 'p1', method: 'pos', amountRial: 1_500_000, posTerminalId: 'pos-1', posTrackingNo: '1122' },
      { paymentId: 'p2', method: 'cash', amountRial: 500_000, cashDrawerId: 'drawer-1' },
      { paymentId: 'p3', method: 'credit', amountRial: 1_000_000 },
    ],
  } as unknown as PosInvoiceRecord;

  const receipt = buildTreasuryReceiptFromPosInvoice('p-1405', fakeInvoice, [
    { id: 'pos-1', bankAccountId: 'bank-pos-1' },
  ]);

  assert.ok(receipt);
  assert.equal(receipt.id, 'trec-pos-inv-1001');
  assert.equal(receipt.paymentMethod, 'composite');
  assert.equal(receipt.amount, 2_000_000);
  assert.equal(receipt.paymentLines?.length, 2);
  assert.equal(receipt.linkedAccountingVoucherId, 'vch-rcpt-1');
  assert.equal(receipt.bankAccountId, 'bank-pos-1');

  // Credit-only invoice returns null (no treasury inflow)
  const creditOnly = buildTreasuryReceiptFromPosInvoice(
    'p-1405',
    { ...fakeInvoice, payments: [{ paymentId: 'p3', method: 'credit', amountRial: 1_000_000 }] } as PosInvoiceRecord,
    []
  );
  assert.equal(creditOnly, null);
});

test('Sepidar single-channel receipt now also populates canonical paymentLines (length 1)', () => {
  const mapped = buildCompositeTreasuryReceiptFromSepidar({
    rec: {
      id: 'stg-rcpt-991',
      entityType: 'receipt',
      sourceId: '991',
      sourceDbName: 'Sepidar01',
      agentId: 'ag-1',
      docNumber: '5001',
      docDate: '2026-04-01T10:00:00',
      jalaliDate: '1405/01/12',
      jalaliYearMonth: '1405-01',
      rawStateCode: '1',
      isReturn: false,
      isActiveInSource: true,
      totalAmountRial: 800_000,
      netAmountRial: 800_000,
      payload: {
        ReceiptID: 991,
        Number: '5001',
        CashAmount: 0,
        PosItems: [{ ReceiptPOSItemID: 1, POSRef: 10, Amount: 800_000, TransactionNumber: '5511' }],
        BankReceiptItems: [],
      },
      matchStatus: 'new',
      erpEntityType: null,
      erpRecordId: null,
    },
    activePeriodId: 'p-1405',
    counterpartyName: 'مشتری نقدی',
    counterpartyType: 'customer',
    cashDrawerIdBySepidarId: new Map(),
    posTerminalBySepidarId: new Map([['10', { id: 'pos-sep-1', bankAccountId: 'bank-sep-1' }]]),
    bankAccountIdBySepidarId: new Map(),
    status: 'confirmed',
  });

  assert.ok(mapped);
  assert.equal(mapped.paymentMethod, 'pos');
  assert.equal(mapped.amount, 800_000);
  assert.equal(mapped.paymentLines?.length, 1);
  assert.equal(mapped.paymentLines?.[0].method, 'pos');
  assert.equal(mapped.paymentLines?.[0].posTerminalId, 'pos-sep-1');
});
