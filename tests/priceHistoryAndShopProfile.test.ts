import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendProductSalePriceHistory,
  getEffectiveProductSalePriceHistory,
} from '../src/shared/productSalePriceHistory.ts';
import { getMissingCustomerProfileFields } from '../src/shared/onlineStore.ts';

test('appendProductSalePriceHistory seeds baseline on first tracked change, skips no-op edits, and records diff/percent accurately', () => {
  // 1) Existing product with salePrice = 400,000 and no prior history -> updated to 500,000
  const afterFirst = appendProductSalePriceHistory({
    existingHistory: undefined,
    previousPrice: 400_000,
    newPrice: 500_000,
    source: 'manual',
    changedBy: 'مدیر فروش',
    note: 'افزایش قیمت فصلی',
    nowIso: '2025-08-03T10:00:00.000Z',
  });

  assert.equal(afterFirst.length, 2);
  assert.equal(afterFirst[0].previousPrice, null);
  assert.equal(afterFirst[0].newPrice, 400_000);
  assert.equal(afterFirst[0].source, 'initial');

  assert.equal(afterFirst[1].previousPrice, 400_000);
  assert.equal(afterFirst[1].newPrice, 500_000);
  assert.equal(afterFirst[1].priceDiff, 100_000);
  assert.equal(afterFirst[1].priceDiffPercent, 25);
  assert.equal(afterFirst[1].source, 'manual');
  assert.equal(afterFirst[1].changedBy, 'مدیر فروش');
  assert.equal(afterFirst[1].note, 'افزایش قیمت فصلی');

  // 2) No-op save with same price -> does NOT duplicate history
  const afterNoOp = appendProductSalePriceHistory({
    existingHistory: afterFirst,
    previousPrice: 500_000,
    newPrice: 500_000,
    source: 'sepidar_sync',
    nowIso: '2025-08-04T10:00:00.000Z',
  });
  assert.equal(afterNoOp.length, 2);

  // 3) Price drop via COGS pricing approval -> negative diff and percent
  const afterDrop = appendProductSalePriceHistory({
    existingHistory: afterNoOp,
    previousPrice: 500_000,
    newPrice: 450_000,
    source: 'cogs_pricing',
    nowIso: '2025-08-05T10:00:00.000Z',
  });
  assert.equal(afterDrop.length, 3);
  assert.equal(afterDrop[2].priceDiff, -50_000);
  assert.equal(afterDrop[2].priceDiffPercent, -10);
  assert.equal(afterDrop[2].source, 'cogs_pricing');

  // 4) Effective display history sorts newest-first
  const display = getEffectiveProductSalePriceHistory({
    salePrice: 450_000,
    salePriceHistory: afterDrop,
  });
  assert.equal(display.length, 3);
  assert.equal(display[0].newPrice, 450_000);
  assert.equal(display[2].previousPrice, null);
});

test('getEffectiveProductSalePriceHistory exposes current price as virtual baseline when no history exists yet', () => {
  const display = getEffectiveProductSalePriceHistory({
    salePrice: 320_000,
    salePriceHistory: undefined,
  });
  assert.equal(display.length, 1);
  assert.equal(display[0].isVirtualBaseline, true);
  assert.equal(display[0].newPrice, 320_000);
  assert.equal(display[0].previousPrice, null);

  const emptyDisplay = getEffectiveProductSalePriceHistory({
    salePrice: 0,
    salePriceHistory: undefined,
  });
  assert.equal(emptyDisplay.length, 0);
});

test('getMissingCustomerProfileFields detects complete profiles, partial profiles, and placeholder names accurately', () => {
  // Complete customer -> no missing fields (direct login)
  assert.deepEqual(
    getMissingCustomerProfileFields({
      fullName: 'سارا محمدی',
      mobile: '09123456789',
      gender: 'زن',
      birthdayJalali: '1374/05/12',
    }),
    []
  );

  // Existing ERP customer with name + gender, missing only birthday
  assert.deepEqual(
    getMissingCustomerProfileFields({
      fullName: 'علی رضایی',
      mobile: '09123456789',
      gender: 'مرد',
      birthdayJalali: '',
    }),
    ['birthdayJalali']
  );

  // Existing customer with name only -> asks ONLY gender & birthday
  assert.deepEqual(
    getMissingCustomerProfileFields({
      fullName: 'مریم کاظمی',
      mobile: '09123456789',
      gender: '',
      birthdayJalali: '',
    }),
    ['gender', 'birthdayJalali']
  );

  // Placeholder name + Persian-digit birthday -> asks fullName & gender only
  assert.deepEqual(
    getMissingCustomerProfileFields({
      fullName: 'مشتری آنلاین 09123456789',
      mobile: '09123456789',
      gender: '',
      birthdayJalali: '۱۳۷۰/۱۱/۲۰',
    }),
    ['fullName', 'gender']
  );

  // Brand-new customer -> all 3 fields required
  assert.deepEqual(
    getMissingCustomerProfileFields({
      fullName: '',
      mobile: '09123456789',
      gender: '',
      birthdayJalali: '',
    }),
    ['fullName', 'gender', 'birthdayJalali']
  );
});
