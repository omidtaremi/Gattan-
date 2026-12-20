/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unit tests for Unified Customer Mobile Directory & Channel Aggregation Engine.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateCustomerPhoneDirectory,
  computeSmsPartsInfo,
  normalizeIranMobileStrict,
} from '../src/shared/customerPhoneDirectory.ts';

test('normalizeIranMobileStrict normalizes valid Iranian mobile formats and strictly rejects landlines & invalid numbers', () => {
  // Valid formats -> canonical 09xxxxxxxxx
  assert.equal(normalizeIranMobileStrict('09123456789'), '09123456789');
  assert.equal(normalizeIranMobileStrict('۰۹۱۲ ۳۴۵-۶۷۸۹'), '09123456789');
  assert.equal(normalizeIranMobileStrict('+989123456789'), '09123456789');
  assert.equal(normalizeIranMobileStrict('00989123456789'), '09123456789');
  assert.equal(normalizeIranMobileStrict('989123456789'), '09123456789');
  assert.equal(normalizeIranMobileStrict('9123456789'), '09123456789');

  // Strictly reject landlines (021, 051, 031, etc.), short codes, and dummy sequences
  assert.equal(normalizeIranMobileStrict('02188776655'), null);
  assert.equal(normalizeIranMobileStrict('05138401234'), null);
  assert.equal(normalizeIranMobileStrict('88776655'), null);
  assert.equal(normalizeIranMobileStrict('09000000000'), null);
  assert.equal(normalizeIranMobileStrict('09111111111'), null);
  assert.equal(normalizeIranMobileStrict('1234'), null);
  assert.equal(normalizeIranMobileStrict(''), null);
  assert.equal(normalizeIranMobileStrict(null), null);
});

test('aggregateCustomerPhoneDirectory deduplicates across all channels, excludes landlines, preserves walk-in Sepidar PartyPhone, and resolves best real name', () => {
  const res = aggregateCustomerPhoneDirectory({
    periodId: 'all',
    customers: [
      {
        id: 'cust-1',
        code: 'C001',
        name: 'سارا محمدی',
        phone: '۰۹۱۲۱۱۲۲۳۳۴',
        tel: '02144556677', // Landline must be ignored!
        periodId: 'p-1404',
        customerSource: 'in_store',
      },
      {
        id: 'cust-landline-only',
        code: 'C002',
        name: 'شرکت بدون موبایل',
        phone: '02188990011', // Landline only -> must NOT appear
        periodId: 'p-1404',
      },
    ],
    posInvoices: [
      {
        id: 'pos-1',
        periodId: 'p-1404',
        sourceSystem: 'erp_pos',
        status: 'finalized',
        saleDate: '1404/11/10',
        customerId: 'cust-1',
        customerName: 'مشتری عمومی', // Placeholder must NOT overwrite real name 'سارا محمدی'
        customerPhone: '+989121122334',
        netTotal: 450000,
      },
      {
        id: 'sep-posinv-p-1405-7001',
        periodId: 'p-1405',
        sourceSystem: 'sepidar',
        status: 'finalized',
        isWalkIn: true,
        saleDate: '1405/01/18',
        customerName: 'مشتری نقدی صندوق (سپیدار)',
        customerPhone: '09359876543',
        netTotal: 320000,
      },
    ],
    onlineOrders: [
      {
        id: 'onl-1',
        customerMobile: '09121122334',
        customerName: 'مشتری فروشگاه آنلاین',
        status: 'delivered',
        totalRial: 600000,
        jalaliDate: '1405/01/20',
      },
    ],
    productionOrders: [
      {
        id: 'po-1',
        periodId: 'p-1405',
        customerName: 'علی کریمی',
        customerPhone: '09197776655',
        orderDate: '1405/01/15',
        totalAmount: 1200000,
        status: 'confirmed',
      },
    ],
    sepidarStagingInvoices: [
      // Duplicate of already-synced Sepidar invoice 7001 -> must NOT double-count!
      {
        sourceId: '7001',
        partyRef: null,
        partyName: '',
        partyPhone: '09359876543',
        jalaliDate: '1405/01/18',
        netAmountRial: 320000,
      },
      // Unsynced walk-in Sepidar invoice with PartyPhone -> must be included!
      {
        sourceId: '7002',
        partyRef: null,
        partyName: '',
        partyPhone: '۰۹۳۰۱۲۳۴۵۶۷',
        jalaliDate: '1405/01/22',
        netAmountRial: 210000,
      },
    ],
    optedOutMobiles: ['09197776655'],
  });

  // Exactly 4 unique valid mobiles (landline-only customer excluded)
  assert.equal(res.summary.totalUniqueMobiles, 4);
  assert.equal(res.summary.eligibleForSmsCount, 3);
  assert.equal(res.summary.optedOutCount, 1);

  // Sara Mohammadi: deduplicated into ONE row with 3 channels and best real name preserved
  const sara = res.entries.find((e) => e.mobile === '09121122334');
  assert.ok(sara);
  assert.equal(sara.name, 'سارا محمدی');
  assert.equal(sara.hasCustomerProfile, true);
  assert.deepEqual(sara.channels, ['customer_master', 'erp_pos', 'online_store']);
  assert.equal(sara.invoiceCount, 2); // 1 POS + 1 Online
  assert.equal(sara.totalPurchaseRial, 1050000);
  assert.equal(sara.lastActivityDate, '1405/01/20');

  // Sepidar synced walk-in invoice 7001: NOT double-counted with staging invoice 7001
  const walkin1 = res.entries.find((e) => e.mobile === '09359876543');
  assert.ok(walkin1);
  assert.equal(walkin1.hasCustomerProfile, false);
  assert.ok(walkin1.channels.includes('sepidar_invoice'));
  assert.ok(walkin1.channels.includes('sepidar_walkin'));
  assert.equal(walkin1.invoiceCount, 1);
  assert.equal(walkin1.totalPurchaseRial, 320000);

  // Sepidar staging-only walk-in invoice 7002
  const walkin2 = res.entries.find((e) => e.mobile === '09301234567');
  assert.ok(walkin2);
  assert.equal(walkin2.hasCustomerProfile, false);
  assert.ok(walkin2.channels.includes('sepidar_walkin'));
  assert.equal(walkin2.invoiceCount, 1);

  // Production order customer marked opted-out
  const ali = res.entries.find((e) => e.mobile === '09197776655');
  assert.ok(ali);
  assert.equal(ali.smsOptOut, true);
  assert.equal(ali.canReceivePromoSms, false);
});

test('aggregateCustomerPhoneDirectory restricts accurately when filtered to a single fiscal period', () => {
  const res = aggregateCustomerPhoneDirectory({
    periodId: 'p-1405',
    periodStartJalali: '1405/01/01',
    periodEndJalali: '1405/12/29',
    customers: [
      { id: 'c-old', name: 'مشتری پارسال', phone: '09121110000', periodId: 'p-1404' },
      { id: 'c-new', name: 'مشتری امسال', phone: '09122220000', periodId: 'p-1405' },
    ],
    sepidarStagingInvoices: [
      { sourceId: 's-old', partyPhone: '09351110000', jalaliDate: '1404/10/10', netAmountRial: 100000 },
      { sourceId: 's-new', partyPhone: '09352220000', jalaliDate: '1405/02/15', netAmountRial: 200000 },
    ],
  });

  const mobiles = res.entries.map((e) => e.mobile).sort();
  assert.deepEqual(mobiles, ['09122220000', '09352220000']);
});

test('computeSmsPartsInfo computes Persian UCS-2 and Latin GSM-7 segment counts accurately', () => {
  const fa1 = computeSmsPartsInfo('سلام مشتری عزیز، تخفیف ویژه فعال شد.');
  assert.equal(fa1.isUnicode, true);
  assert.equal(fa1.segments, 1);

  const fa2 = computeSmsPartsInfo('ا'.repeat(135));
  assert.equal(fa2.isUnicode, true);
  assert.equal(fa2.segments, 3); // ceil(135 / 67) = 3

  const en1 = computeSmsPartsInfo('Hello customer');
  assert.equal(en1.isUnicode, false);
  assert.equal(en1.segments, 1);
});
