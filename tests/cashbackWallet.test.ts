/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Automated Test Suite for Customer Cashback Campaigns & Wallet Ledger.
 * Covers all 9 core business & concurrency invariants plus Sepidar POS & Cashier Desk flows:
 *   1. Cashback reward calculation with percentage, max reward cap, shipping exclusion & no-stacking
 *   2. Unpaid / failed payment never grants cashback
 *   3. Strict idempotency on repeated payment webhook / duplicate grant + SMS failure isolation
 *   4. Independent grant expiration & wallet/ledger consistency
 *   5. FEFO (earliest-expiring grant consumed first) allocation order
 *   6. Concurrent payment reservation race-condition protection (no double-spend)
 *   7. Reservation release on failed/cancelled payment (including expiry check on release)
 *   8. Permanent consumption on successful payment + ledger verification
 *   9. Final order payable calculation with partial, excess-credit (remainder preserved), and 100% wallet coverage
 *  10. Sepidar POS confirmed/settled invoice auto-cashback & Cashier Desk (no-OTP) redemption
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateCashbackRewardRial,
  formatIsoToIranJalaliDateAndTime,
  parseJalaliDateTimeToIso,
  selectBestCashbackCampaignForOrder,
  type CashbackCampaignRecord,
} from '../src/shared/cashbackWallet.ts';
import { matchPersianString } from '../src/utils/persianUtils.ts';
import {
  awardOrderCashbackIfEligible,
  commitWalletReservationForOrder,
  consumeWalletAtPosDesk,
  evaluateAndAwardSepidarSaleInvoiceCashback,
  expireOverdueWalletGrants,
  getCustomerWalletSummary,
  previewOrderCashbackAndWallet,
  releaseWalletReservationForOrder,
  reserveWalletCreditForOrder,
  resetLocalCashbackStoreForTests,
  upsertCashbackCampaign,
} from '../src/server/cashbackWalletRepo.ts';

const BRANCH_ID = 'test-branch-cashback';
const CUSTOMER_MOBILE = '09121234567';

function isoOffset(msOffset: number, base = Date.now()): string {
  return new Date(base + msOffset).toISOString();
}

async function createActiveCampaign(overrides: {
  name: string;
  productIds: string[];
  cashbackPercent: number;
  maxRewardRial: number;
  validityDays: number;
  channelScope?: 'both' | 'online' | 'pos';
  autoAwardOnSepidarIngest?: boolean;
  priority?: number;
  startsAt?: string;
  endsAt?: string;
}): Promise<CashbackCampaignRecord> {
  return upsertCashbackCampaign(
    BRANCH_ID,
    {
      name: overrides.name,
      description: 'Test campaign',
      productIds: overrides.productIds,
      startsAt: overrides.startsAt || isoOffset(-60 * 60 * 1000),
      endsAt: overrides.endsAt || isoOffset(24 * 60 * 60 * 1000),
      cashbackPercent: overrides.cashbackPercent,
      maxRewardRial: overrides.maxRewardRial,
      validityDays: overrides.validityDays,
      status: 'active',
      channelScope: overrides.channelScope || 'both',
      autoAwardOnSepidarIngest: overrides.autoAwardOnSepidarIngest ?? true,
      priority: overrides.priority ?? 0,
    },
    'test-admin'
  );
}

test('1. Cashback reward calculation: percentage, max cap, shipping/packaging exclusion & no-stacking', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  // Pure BigInt integer Rial math check
  const uncapped = calculateCashbackRewardRial(2_500_000, 10, 500_000);
  assert.equal(uncapped.rawRewardRial, 250_000);
  assert.equal(uncapped.finalRewardRial, 250_000);
  assert.equal(uncapped.cappedByMax, false);

  const capped = calculateCashbackRewardRial(8_000_000, 15, 500_000);
  assert.equal(capped.rawRewardRial, 1_200_000);
  assert.equal(capped.finalRewardRial, 500_000);
  assert.equal(capped.cappedByMax, true);

  // Two overlapping active campaigns on prod-A: must NOT stack — pick single highest reward
  const campLow = await createActiveCampaign({
    name: 'کمپین ۱۰ درصد سقف ۲۰۰ هزار',
    productIds: ['prod-A'],
    cashbackPercent: 10,
    maxRewardRial: 200_000,
    validityDays: 14,
  });
  const campHigh = await createActiveCampaign({
    name: 'کمپین ۲۰ درصد سقف ۳۵۰ هزار',
    productIds: ['prod-A', 'prod-B'],
    cashbackPercent: 20,
    maxRewardRial: 350_000,
    validityDays: 30,
  });

  // Preview with shipping (450,000) & packaging (150,000) + ineligible prod-C (5,000,000)
  // Eligible line is only prod-A (2,000,000) -> 20% = 400,000 -> capped at 350,000
  const preview = await previewOrderCashbackAndWallet({
    branchId: BRANCH_ID,
    customerMobile: CUSTOMER_MOBILE,
    lines: [
      { productId: 'prod-A', netLineRial: 2_000_000 },
      { productId: 'prod-C', netLineRial: 5_000_000 },
    ],
    orderProductsSubtotalRial: 7_000_000,
    deliveryFeeRial: 450_000,
    packagingFeeRial: 150_000,
    promoDiscountRial: 0,
    useWalletCredit: false,
  });

  assert.equal(preview.cashback.matched, true);
  assert.equal(preview.cashback.campaign?.id, campHigh.id);
  assert.notEqual(preview.cashback.campaign?.id, campLow.id);
  assert.equal(preview.cashback.eligibleProductTotalRial, 2_000_000);
  assert.equal(preview.cashback.rawRewardRial, 400_000);
  assert.equal(preview.cashback.finalRewardRial, 350_000);
  assert.equal(preview.cashback.cappedByMax, true);

  // Verify direct selector also never combines campLow + campHigh
  const directEval = selectBestCashbackCampaignForOrder({
    campaigns: [campLow, campHigh],
    lines: [{ productId: 'prod-A', netLineRial: 1_000_000 }],
    channel: 'online',
  });
  assert.equal(directEval.finalRewardRial, 200_000);
  assert.equal(directEval.campaign?.id, campHigh.id);
});

test('2. Unpaid or failed payment does NOT award cashback', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  await createActiveCampaign({
    name: 'کمپین تست پرداخت نشده',
    productIds: ['prod-1'],
    cashbackPercent: 15,
    maxRewardRial: 1_000_000,
    validityDays: 30,
  });

  const unpaidRes = await awardOrderCashbackIfEligible({
    branchId: BRANCH_ID,
    sourceOrderId: 'ord-unpaid-01',
    sourceOrderCode: 'GTN-UNPAID1',
    sourceChannel: 'online',
    customerMobile: CUSTOMER_MOBILE,
    paymentConfirmed: false,
    lines: [{ productId: 'prod-1', netLineRial: 2_000_000 }],
    orderProductsSubtotalRial: 2_000_000,
  });

  assert.equal(unpaidRes.awarded, false);
  assert.equal(unpaidRes.skipReason, 'payment_not_confirmed');
  assert.equal(unpaidRes.grant, null);

  const summary = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE);
  assert.equal(summary.availableRial, 0);
  assert.equal(summary.activeGrants.length, 0);
  assert.equal(summary.recentLedger.length, 0);
});

test('3. Strict idempotency on duplicate payment events & SMS failure isolation', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  await createActiveCampaign({
    name: 'کمپین ویژه شیرینی',
    productIds: ['prod-1'],
    cashbackPercent: 10,
    maxRewardRial: 500_000,
    validityDays: 20,
  });

  let smsAttempts = 0;
  const failingSmsHandler = async () => {
    smsAttempts += 1;
    throw new Error('Simulated SMS provider timeout');
  };

  // First call: payment confirmed, SMS throws -> grant MUST STILL SUCCEED
  const first = await awardOrderCashbackIfEligible({
    branchId: BRANCH_ID,
    sourceOrderId: 'ord-idem-01',
    sourceOrderCode: 'GTN-IDEM01',
    sourceChannel: 'online',
    customerMobile: CUSTOMER_MOBILE,
    paymentConfirmed: true,
    lines: [{ productId: 'prod-1', netLineRial: 3_000_000 }],
    orderProductsSubtotalRial: 3_000_000,
    notificationHandler: failingSmsHandler,
  });

  assert.equal(first.awarded, true);
  assert.equal(first.alreadyAwarded, false);
  assert.equal(first.grant?.initialRial, 300_000);
  assert.equal(first.notificationAttempted, true);
  assert.equal(first.notificationFailed, true);
  assert.equal(smsAttempts, 1);

  // Repeated webhook / retry calls in parallel & sequentially -> MUST NOT duplicate grant or re-send SMS
  const [dup1, dup2] = await Promise.all([
    awardOrderCashbackIfEligible({
      branchId: BRANCH_ID,
      sourceOrderId: 'ord-idem-01',
      sourceOrderCode: 'GTN-IDEM01',
      sourceChannel: 'online',
      customerMobile: CUSTOMER_MOBILE,
      paymentConfirmed: true,
      lines: [{ productId: 'prod-1', netLineRial: 3_000_000 }],
      orderProductsSubtotalRial: 3_000_000,
      notificationHandler: failingSmsHandler,
    }),
    awardOrderCashbackIfEligible({
      branchId: BRANCH_ID,
      sourceOrderId: 'ord-idem-01',
      sourceOrderCode: 'GTN-IDEM01',
      sourceChannel: 'online',
      customerMobile: CUSTOMER_MOBILE,
      paymentConfirmed: true,
      lines: [{ productId: 'prod-1', netLineRial: 3_000_000 }],
      orderProductsSubtotalRial: 3_000_000,
      notificationHandler: failingSmsHandler,
    }),
  ]);

  assert.equal(dup1.awarded, false);
  assert.equal(dup1.alreadyAwarded, true);
  assert.equal(dup2.awarded, false);
  assert.equal(dup2.alreadyAwarded, true);
  assert.equal(smsAttempts, 1);

  const summary = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE);
  assert.equal(summary.availableRial, 300_000);
  assert.equal(summary.totalEarnedRial, 300_000);
  assert.equal(summary.activeGrants.length, 1);
  assert.equal(summary.recentLedger.filter((l) => l.entryType === 'reward_grant').length, 1);
});

test('4. Credit expiration excludes expired grant from usable balance and logs expire ledger entry', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  const baseTime = new Date('2026-06-01T10:00:00.000Z');
  await createActiveCampaign({
    name: 'کمپین ۷ روزه',
    productIds: ['prod-1'],
    cashbackPercent: 10,
    maxRewardRial: 1_000_000,
    validityDays: 7,
    startsAt: new Date(baseTime.getTime() - 3600_000).toISOString(),
    endsAt: new Date(baseTime.getTime() + 30 * 86400_000).toISOString(),
  });

  const awarded = await awardOrderCashbackIfEligible({
    branchId: BRANCH_ID,
    sourceOrderId: 'ord-exp-01',
    sourceOrderCode: 'GTN-EXP01',
    sourceChannel: 'online',
    customerMobile: CUSTOMER_MOBILE,
    paymentConfirmed: true,
    lines: [{ productId: 'prod-1', netLineRial: 2_000_000 }],
    orderProductsSubtotalRial: 2_000_000,
    orderTimestamp: baseTime,
    grantedAt: baseTime,
    notificationHandler: async () => {},
  });
  assert.equal(awarded.awarded, true);
  assert.equal(awarded.grant?.initialRial, 200_000);

  // Day 6 -> still usable
  const day6 = new Date(baseTime.getTime() + 6 * 86400_000);
  const beforeExp = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE, day6);
  assert.equal(beforeExp.availableRial, 200_000);
  assert.equal(beforeExp.totalExpiredRial, 0);

  // Day 8 -> expired
  const day8 = new Date(baseTime.getTime() + 8 * 86400_000);
  const expiredStats = await expireOverdueWalletGrants(BRANCH_ID, CUSTOMER_MOBILE, day8);
  assert.equal(expiredStats.expiredCount, 1);
  assert.equal(expiredStats.expiredAmountRial, 200_000);

  const afterExp = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE, day8);
  assert.equal(afterExp.availableRial, 0);
  assert.equal(afterExp.totalExpiredRial, 200_000);
  assert.equal(afterExp.activeGrants.length, 0);
  assert.equal(afterExp.recentLedger.some((l) => l.entryType === 'expire' && l.amountRial === 200_000), true);
});

test('5. FEFO consumption: earliest-expiring grant is consumed first', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  const t0 = new Date('2026-07-01T08:00:00.000Z');
  // Grant A: valid 30 days (expires Jul 31)
  await createActiveCampaign({
    name: 'کمپین طولانی ۳۰ روزه',
    productIds: ['prod-long'],
    cashbackPercent: 10,
    maxRewardRial: 1_000_000,
    validityDays: 30,
    startsAt: new Date(t0.getTime() - 3600_000).toISOString(),
    endsAt: new Date(t0.getTime() + 60 * 86400_000).toISOString(),
  });
  // Grant B: valid 5 days (expires Jul 6) — granted LATER, expires SOONER!
  await createActiveCampaign({
    name: 'کمپین کوتاه ۵ روزه',
    productIds: ['prod-short'],
    cashbackPercent: 10,
    maxRewardRial: 1_000_000,
    validityDays: 5,
    startsAt: new Date(t0.getTime() - 3600_000).toISOString(),
    endsAt: new Date(t0.getTime() + 60 * 86400_000).toISOString(),
  });

  const grantLongRes = await awardOrderCashbackIfEligible({
    branchId: BRANCH_ID,
    sourceOrderId: 'ord-long-1',
    sourceOrderCode: 'GTN-LONG1',
    sourceChannel: 'online',
    customerMobile: CUSTOMER_MOBILE,
    paymentConfirmed: true,
    lines: [{ productId: 'prod-long', netLineRial: 3_000_000 }], // 300,000 Rial
    orderProductsSubtotalRial: 3_000_000,
    orderTimestamp: t0,
    grantedAt: t0,
    notificationHandler: async () => {},
  });
  const grantShortRes = await awardOrderCashbackIfEligible({
    branchId: BRANCH_ID,
    sourceOrderId: 'ord-short-1',
    sourceOrderCode: 'GTN-SHORT1',
    sourceChannel: 'online',
    customerMobile: CUSTOMER_MOBILE,
    paymentConfirmed: true,
    lines: [{ productId: 'prod-short', netLineRial: 2_000_000 }], // 200,000 Rial
    orderProductsSubtotalRial: 2_000_000,
    orderTimestamp: new Date(t0.getTime() + 60_000),
    grantedAt: new Date(t0.getTime() + 60_000),
    notificationHandler: async () => {},
  });

  const grantShortId = grantShortRes.grant!.id;
  const grantLongId = grantLongRes.grant!.id;

  // Spend 250,000 Rial -> must take ALL 200,000 from grantShortId first, then 50,000 from grantLongId
  const spendTime = new Date(t0.getTime() + 2 * 86400_000);
  const reserve = await reserveWalletCreditForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-fefo-spend',
    orderCode: 'GTN-FEFO1',
    customerMobile: CUSTOMER_MOBILE,
    requestedAmountRial: 250_000,
    maxPayableRial: 500_000,
    channel: 'online',
    actorName: 'customer',
    now: spendTime,
  });

  assert.equal(reserve.ok, true);
  assert.equal(reserve.reservedRial, 250_000);
  assert.equal(reserve.reservation?.allocations.length, 2);
  assert.equal(reserve.reservation?.allocations[0].grantId, grantShortId);
  assert.equal(reserve.reservation?.allocations[0].amountRial, 200_000);
  assert.equal(reserve.reservation?.allocations[1].grantId, grantLongId);
  assert.equal(reserve.reservation?.allocations[1].amountRial, 50_000);

  const committed = await commitWalletReservationForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-fefo-spend',
    actorName: 'gateway',
    now: spendTime,
  });
  assert.equal(committed.committed, true);
  assert.equal(committed.consumedRial, 250_000);

  const after = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE, spendTime);
  assert.equal(after.availableRial, 250_000);
  assert.equal(after.activeGrants.length, 1);
  assert.equal(after.activeGrants[0].id, grantLongId);
  assert.equal(after.activeGrants[0].remainingRial, 250_000);
});

test('6. Concurrent payment reservations cannot double-spend wallet balance', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  await createActiveCampaign({
    name: 'کمپین تست همزمانی',
    productIds: ['prod-1'],
    cashbackPercent: 10,
    maxRewardRial: 1_000_000,
    validityDays: 30,
  });

  // Grant exactly 500,000 Rial
  await awardOrderCashbackIfEligible({
    branchId: BRANCH_ID,
    sourceOrderId: 'ord-conc-grant',
    sourceOrderCode: 'GTN-CONC0',
    sourceChannel: 'online',
    customerMobile: CUSTOMER_MOBILE,
    paymentConfirmed: true,
    lines: [{ productId: 'prod-1', netLineRial: 5_000_000 }],
    orderProductsSubtotalRial: 5_000_000,
    notificationHandler: async () => {},
  });

  // Fire 3 concurrent checkout reservations each asking for 400,000 Rial
  const results = await Promise.all([
    reserveWalletCreditForOrder({
      branchId: BRANCH_ID,
      orderId: 'ord-conc-A',
      orderCode: 'GTN-CONCA',
      customerMobile: CUSTOMER_MOBILE,
      requestedAmountRial: 400_000,
      maxPayableRial: 1_000_000,
      channel: 'online',
      actorName: 'customer',
    }),
    reserveWalletCreditForOrder({
      branchId: BRANCH_ID,
      orderId: 'ord-conc-B',
      orderCode: 'GTN-CONCB',
      customerMobile: CUSTOMER_MOBILE,
      requestedAmountRial: 400_000,
      maxPayableRial: 1_000_000,
      channel: 'online',
      actorName: 'customer',
    }),
    reserveWalletCreditForOrder({
      branchId: BRANCH_ID,
      orderId: 'ord-conc-C',
      orderCode: 'GTN-CONCC',
      customerMobile: CUSTOMER_MOBILE,
      requestedAmountRial: 400_000,
      maxPayableRial: 1_000_000,
      channel: 'online',
      actorName: 'customer',
    }),
  ]);

  const totalReserved = results.reduce((sum, r) => sum + (r.ok ? r.reservedRial : 0), 0);
  // Total reserved across all concurrent attempts must NEVER exceed available 500,000 Rial!
  assert.ok(totalReserved <= 500_000, `Expected totalReserved <= 500000, got ${totalReserved}`);
  assert.equal(totalReserved, 500_000); // 400,000 + 100,000 + 0 (or fail)

  const summary = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE);
  assert.equal(summary.availableRial, 0);
  assert.equal(summary.reservedRial, 500_000);
});

test('7. Reservation release on failed/cancelled payment restores credit (and expires overdue grants cleanly)', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  const t0 = new Date('2026-08-01T10:00:00.000Z');
  await createActiveCampaign({
    name: 'کمپین آزادسازی',
    productIds: ['prod-1'],
    cashbackPercent: 10,
    maxRewardRial: 1_000_000,
    validityDays: 10,
    startsAt: new Date(t0.getTime() - 3600_000).toISOString(),
    endsAt: new Date(t0.getTime() + 30 * 86400_000).toISOString(),
  });

  await awardOrderCashbackIfEligible({
    branchId: BRANCH_ID,
    sourceOrderId: 'ord-rel-grant',
    sourceOrderCode: 'GTN-REL0',
    sourceChannel: 'online',
    customerMobile: CUSTOMER_MOBILE,
    paymentConfirmed: true,
    lines: [{ productId: 'prod-1', netLineRial: 4_000_000 }], // 400,000 Rial
    orderProductsSubtotalRial: 4_000_000,
    orderTimestamp: t0,
    grantedAt: t0,
    notificationHandler: async () => {},
  });

  // Reserve 300,000 for payment
  const res1 = await reserveWalletCreditForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-fail-pay',
    orderCode: 'GTN-FAIL1',
    customerMobile: CUSTOMER_MOBILE,
    requestedAmountRial: 300_000,
    maxPayableRial: 600_000,
    channel: 'online',
    actorName: 'customer',
    now: t0,
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.reservedRial, 300_000);

  let wallet = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE, t0);
  assert.equal(wallet.availableRial, 100_000);
  assert.equal(wallet.reservedRial, 300_000);

  // Payment fails -> release reservation
  const rel1 = await releaseWalletReservationForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-fail-pay',
    actorName: 'gateway',
    reason: 'پرداخت ناموفق در درگاه',
    now: new Date(t0.getTime() + 10 * 60_000),
  });
  assert.equal(rel1.released, true);
  assert.equal(rel1.releasedRial, 300_000);

  // Idempotent second release does nothing
  const relDup = await releaseWalletReservationForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-fail-pay',
    actorName: 'gateway',
    now: new Date(t0.getTime() + 11 * 60_000),
  });
  assert.equal(relDup.released, false);
  assert.equal(relDup.releasedRial, 0);

  wallet = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE, new Date(t0.getTime() + 12 * 60_000));
  assert.equal(wallet.availableRial, 400_000);
  assert.equal(wallet.reservedRial, 0);
  assert.equal(wallet.recentLedger.some((l) => l.entryType === 'release' && l.amountRial === 300_000), true);

  // Edge case: reserve before expiry, then release AFTER grant has expired -> expired instead of restored
  await reserveWalletCreditForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-late-cancel',
    orderCode: 'GTN-LATE1',
    customerMobile: CUSTOMER_MOBILE,
    requestedAmountRial: 150_000,
    maxPayableRial: 500_000,
    channel: 'online',
    actorName: 'customer',
    now: new Date(t0.getTime() + 9 * 86400_000),
  });
  const afterExpiryDate = new Date(t0.getTime() + 12 * 86400_000);
  await releaseWalletReservationForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-late-cancel',
    actorName: 'system',
    now: afterExpiryDate,
  });
  const finalWallet = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE, afterExpiryDate);
  assert.equal(finalWallet.availableRial, 0);
  assert.equal(finalWallet.reservedRial, 0);
  assert.equal(finalWallet.totalExpiredRial, 400_000);
});

test('8. Permanent consumption on successful payment finalizes reservation & updates ledger', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  await createActiveCampaign({
    name: 'کمپین مصرف قطعی',
    productIds: ['prod-1'],
    cashbackPercent: 10,
    maxRewardRial: 1_000_000,
    validityDays: 30,
  });

  await awardOrderCashbackIfEligible({
    branchId: BRANCH_ID,
    sourceOrderId: 'ord-earn-8',
    sourceOrderCode: 'GTN-EARN8',
    sourceChannel: 'online',
    customerMobile: CUSTOMER_MOBILE,
    paymentConfirmed: true,
    lines: [{ productId: 'prod-1', netLineRial: 5_000_000 }], // 500,000 Rial
    orderProductsSubtotalRial: 5_000_000,
    notificationHandler: async () => {},
  });

  await reserveWalletCreditForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-spend-8',
    orderCode: 'GTN-SPEND8',
    customerMobile: CUSTOMER_MOBILE,
    requestedAmountRial: 350_000,
    maxPayableRial: 1_000_000,
    channel: 'online',
    actorName: 'customer',
  });

  const commit = await commitWalletReservationForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-spend-8',
    actorName: 'zarinpal',
  });
  assert.equal(commit.committed, true);
  assert.equal(commit.consumedRial, 350_000);

  // Repeated commit is strictly idempotent
  const commitDup = await commitWalletReservationForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-spend-8',
    actorName: 'zarinpal',
  });
  assert.equal(commitDup.alreadyCommitted, true);
  assert.equal(commitDup.consumedRial, 350_000);

  const wallet = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE);
  assert.equal(wallet.availableRial, 150_000);
  assert.equal(wallet.reservedRial, 0);
  assert.equal(wallet.totalEarnedRial, 500_000);
  assert.equal(wallet.totalSpentRial, 350_000);
  assert.equal(wallet.recentLedger.filter((l) => l.entryType === 'consume').length, 1);
});

test('9. Final payable calculation after wallet credit: partial, excess cap (remainder preserved), and 100% coverage', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  await createActiveCampaign({
    name: 'کمپین ۲۰ درصد',
    productIds: ['prod-1'],
    cashbackPercent: 20,
    maxRewardRial: 2_000_000,
    validityDays: 30,
  });

  // Grant 1,000,000 Rial
  await awardOrderCashbackIfEligible({
    branchId: BRANCH_ID,
    sourceOrderId: 'ord-earn-9',
    sourceOrderCode: 'GTN-EARN9',
    sourceChannel: 'online',
    customerMobile: CUSTOMER_MOBILE,
    paymentConfirmed: true,
    lines: [{ productId: 'prod-1', netLineRial: 5_000_000 }],
    orderProductsSubtotalRial: 5_000_000,
    notificationHandler: async () => {},
  });

  // Case A: Partial coverage (Order total 1,600,000 = 1,500,000 items + 100,000 delivery, Wallet 1,000,000)
  const partial = await previewOrderCashbackAndWallet({
    branchId: BRANCH_ID,
    customerMobile: CUSTOMER_MOBILE,
    lines: [{ productId: 'prod-1', netLineRial: 1_500_000 }],
    orderProductsSubtotalRial: 1_500_000,
    deliveryFeeRial: 100_000,
    useWalletCredit: true,
  });
  assert.equal(partial.grossTotalRial, 1_600_000);
  assert.equal(partial.appliedWalletRial, 1_000_000);
  assert.equal(partial.finalPayableRial, 600_000);

  // Case B: Wallet exceeds order total (Order total 650,000, Wallet 1,000,000) -> only 650,000 used, 350,000 remains!
  const excess = await previewOrderCashbackAndWallet({
    branchId: BRANCH_ID,
    customerMobile: CUSTOMER_MOBILE,
    lines: [{ productId: 'prod-1', netLineRial: 600_000 }],
    orderProductsSubtotalRial: 600_000,
    deliveryFeeRial: 50_000,
    useWalletCredit: true,
  });
  assert.equal(excess.grossTotalRial, 650_000);
  assert.equal(excess.usableWalletRial, 650_000);
  assert.equal(excess.appliedWalletRial, 650_000);
  assert.equal(excess.finalPayableRial, 0);
  // Anti-loop: 100% wallet-paid order yields 0 cashback
  assert.equal(excess.cashback.finalRewardRial, 0);

  // Reserve & consume for Case B and verify 350,000 Rial remains intact
  const resExcess = await reserveWalletCreditForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-full-wallet',
    orderCode: 'GTN-FULL1',
    customerMobile: CUSTOMER_MOBILE,
    requestedAmountRial: 1_000_000, // asking full wallet, capped to maxPayableRial
    maxPayableRial: 650_000,
    channel: 'online',
    actorName: 'customer',
  });
  assert.equal(resExcess.ok, true);
  assert.equal(resExcess.reservedRial, 650_000);
  await commitWalletReservationForOrder({
    branchId: BRANCH_ID,
    orderId: 'ord-full-wallet',
    actorName: 'wallet',
  });

  const walletAfter = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE);
  assert.equal(walletAfter.availableRial, 350_000);
  assert.equal(walletAfter.totalSpentRial, 650_000);
});

test('10. Sepidar POS auto-cashback (confirmed + settled, idempotent) & Cashier POS Desk (no-OTP) redemption', async () => {
  resetLocalCashbackStoreForTests(BRANCH_ID);

  await createActiveCampaign({
    name: 'کمپین حضوری و آنلاین',
    productIds: ['erp-prod-cake'],
    cashbackPercent: 10,
    maxRewardRial: 400_000,
    validityDays: 30,
    channelScope: 'both',
    autoAwardOnSepidarIngest: true,
  });

  // Unsettled Sepidar invoice must NOT grant
  const unsettled = await evaluateAndAwardSepidarSaleInvoiceCashback({
    branchId: BRANCH_ID,
    saleInvoiceId: '9001',
    docNumber: 'INV-9001',
    isReturn: false,
    mappedStatus: 'confirmed',
    isSettled: false,
    remainingPriceRial: 500_000,
    customerMobile: CUSTOMER_MOBILE,
    lines: [{ productId: 'erp-prod-cake', netLineRial: 2_000_000 }],
    triggerSource: 'ingest',
  });
  assert.equal(unsettled.awarded, false);
  assert.equal(unsettled.skipReason, 'invoice_unsettled');

  // Settled & confirmed Sepidar invoice grants 200,000 Rial once
  const settled = await evaluateAndAwardSepidarSaleInvoiceCashback({
    branchId: BRANCH_ID,
    saleInvoiceId: '9001',
    docNumber: 'INV-9001',
    isReturn: false,
    mappedStatus: 'confirmed',
    isSettled: true,
    remainingPriceRial: 0,
    customerMobile: CUSTOMER_MOBILE,
    lines: [{ productId: 'erp-prod-cake', netLineRial: 2_000_000 }],
    triggerSource: 'ingest',
  });
  assert.equal(settled.awarded, true);
  assert.equal(settled.rewardRial, 200_000);

  // Re-running on transfer/sync is strictly idempotent
  const transferred = await evaluateAndAwardSepidarSaleInvoiceCashback({
    branchId: BRANCH_ID,
    saleInvoiceId: '9001',
    docNumber: 'INV-9001',
    isReturn: false,
    mappedStatus: 'confirmed',
    isSettled: true,
    remainingPriceRial: 0,
    customerMobile: CUSTOMER_MOBILE,
    lines: [{ productId: 'erp-prod-cake', netLineRial: 2_000_000 }],
    triggerSource: 'transfer',
  });
  assert.equal(transferred.awarded, false);
  assert.equal(transferred.alreadyAwarded, true);

  // Cashier POS Desk 1-click consumption (NO OTP required) for an in-store invoice of 150,000 Rial
  const posConsume = await consumeWalletAtPosDesk(
    BRANCH_ID,
    {
      customerMobile: CUSTOMER_MOBILE,
      invoiceAmountRial: 150_000,
      posInvoiceNumber: 'SEP-1044',
    },
    'صندوقدار شیفت عصر'
  );
  assert.equal(posConsume.ok, true);
  assert.equal(posConsume.consumedRial, 150_000);
  assert.equal(posConsume.payableAfterWalletRial, 0);
  assert.ok(posConsume.reservation?.posReceiptCode?.startsWith('WLT-'));

  const walletAfterPos = await getCustomerWalletSummary(BRANCH_ID, CUSTOMER_MOBILE);
  assert.equal(walletAfterPos.availableRial, 50_000);
  assert.equal(walletAfterPos.totalSpentRial, 150_000);
});

test('11. Jalali datetime round-trip conversion (+03:30) and Persian product search (ک، پ، ژ، چ, Arabic & presentation forms)', () => {
  // 1405/01/01 00:00 Iran (+03:30) === 2026-03-21T00:00:00+03:30 === 2026-03-20T20:30:00.000Z
  const isoStart = parseJalaliDateTimeToIso('۱۴۰۵/۰۱/۰۱', '۰۰:۰۰');
  assert.equal(isoStart, '2026-03-20T20:30:00.000Z');
  const backStart = formatIsoToIranJalaliDateAndTime(isoStart);
  assert.equal(backStart.jalaliDate, '1405/01/01');
  assert.equal(backStart.time, '00:00');

  const isoEnd = parseJalaliDateTimeToIso('1405/01/31', '23:59');
  const backEnd = formatIsoToIranJalaliDateAndTime(isoEnd);
  assert.equal(backEnd.jalaliDate, '1405/01/31');
  assert.equal(backEnd.time, '23:59');
  assert.ok(new Date(isoEnd).getTime() > new Date(isoStart).getTime());

  // Product search with ک، پ، ژ، چ + Arabic ك/ي + Unicode presentation forms + ZWNJ
  assert.equal(matchPersianString('کیک پسته و ژله چاکلت', 'پسته'), true);
  assert.equal(matchPersianString('کیک پسته و ژله چاکلت', 'ژله'), true);
  assert.equal(matchPersianString('کیک پسته و ژله چاکلت', 'چاکلت'), true);
  assert.equal(matchPersianString('كيك پسته', 'کیک پسته'), true);
  assert.equal(matchPersianString('چیز\u200cکیک پسته\u200cای', 'چیزکیک پسته'), true);
  assert.equal(matchPersianString('ﭖسته و ﭺاکلت و ﮊله و ﮎیک', 'پسته چاکلت ژله کیک'), true);
});

