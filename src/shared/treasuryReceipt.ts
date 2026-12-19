/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared helpers for single-channel and multi-line composite TreasuryReceipts
 * (1-to-1 compatible with Sepidar POS.Receipt: Cash + PosItems + BankReceiptItems + Cheque)
 * while maintaining 100% backward compatibility with legacy single-method receipts.
 */

import type { TreasuryReceipt, TreasuryReceiptPaymentLine } from '../types';

export type TreasuryReceiptChannelMethod = 'cash' | 'pos' | 'bank_transfer' | 'cheque';
export type TreasuryReceiptMethod = TreasuryReceiptChannelMethod | 'composite';

export interface TreasuryReceiptChannelBreakdown {
  cashRial: number;
  posRial: number;
  bankTransferRial: number;
  chequeRial: number;
  totalRial: number;
  lineCount: number;
}

function roundRialInt(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n);
}

/**
 * Returns normalized payment lines for any TreasuryReceipt.
 * If the receipt already has `paymentLines`, returns them;
 * otherwise synthesizes a single line from legacy flat fields.
 */
export function getReceiptPaymentLines(
  receipt: Partial<TreasuryReceipt> | null | undefined
): TreasuryReceiptPaymentLine[] {
  if (!receipt) return [];
  if (Array.isArray(receipt.paymentLines) && receipt.paymentLines.length > 0) {
    return receipt.paymentLines
      .filter((ln) => ln && typeof ln === 'object' && roundRialInt(ln.amount) > 0)
      .map((ln, idx) => ({
        id: String(ln.id || `ln-${idx + 1}`),
        method:
          ln.method === 'cash' ||
          ln.method === 'pos' ||
          ln.method === 'bank_transfer' ||
          ln.method === 'cheque'
            ? ln.method
            : 'cash',
        amount: roundRialInt(ln.amount),
        cashDrawerId: ln.cashDrawerId || undefined,
        posTerminalId: ln.posTerminalId || undefined,
        posTrackingNo: ln.posTrackingNo || undefined,
        bankAccountId: ln.bankAccountId || undefined,
        bankTransferRef: ln.bankTransferRef || undefined,
        chequeDetails: ln.chequeDetails || undefined,
        description: ln.description || undefined,
      }));
  }

  const amt = roundRialInt(receipt.amount);
  if (amt <= 0) return [];
  const method: TreasuryReceiptChannelMethod =
    receipt.paymentMethod === 'cash' ||
    receipt.paymentMethod === 'pos' ||
    receipt.paymentMethod === 'bank_transfer' ||
    receipt.paymentMethod === 'cheque'
      ? receipt.paymentMethod
      : 'cash';

  return [
    {
      id: 'legacy-1',
      method,
      amount: amt,
      cashDrawerId: receipt.cashDrawerId,
      posTerminalId: receipt.posTerminalId,
      posTrackingNo: receipt.posTrackingNo,
      bankAccountId: receipt.bankAccountId,
      bankTransferRef: receipt.bankTransferRef,
      chequeDetails: receipt.chequeDetails,
    },
  ];
}

export function isCompositeReceipt(receipt: Partial<TreasuryReceipt> | null | undefined): boolean {
  if (!receipt) return false;
  if (receipt.paymentMethod === 'composite') return true;
  return Array.isArray(receipt.paymentLines) && receipt.paymentLines.length > 1;
}

export function derivePrimaryPaymentMethod(
  lines: TreasuryReceiptPaymentLine[]
): TreasuryReceiptMethod {
  const valid = lines.filter((l) => roundRialInt(l.amount) > 0);
  if (valid.length === 0) return 'cash';
  const distinct = new Set(valid.map((l) => l.method));
  if (distinct.size > 1) return 'composite';
  return valid[0].method;
}

export function getReceiptChannelBreakdown(
  receipt: Partial<TreasuryReceipt> | null | undefined
): TreasuryReceiptChannelBreakdown {
  const lines = getReceiptPaymentLines(receipt);
  let cashRial = 0;
  let posRial = 0;
  let bankTransferRial = 0;
  let chequeRial = 0;

  for (const ln of lines) {
    const amt = roundRialInt(ln.amount);
    if (amt <= 0) continue;
    if (ln.method === 'cash') cashRial += amt;
    else if (ln.method === 'pos') posRial += amt;
    else if (ln.method === 'bank_transfer') bankTransferRial += amt;
    else if (ln.method === 'cheque') chequeRial += amt;
  }

  const totalRial = cashRial + posRial + bankTransferRial + chequeRial;
  return {
    cashRial,
    posRial,
    bankTransferRial,
    chequeRial,
    totalRial,
    lineCount: lines.length,
  };
}

export function receiptMatchesMethodFilter(
  receipt: Partial<TreasuryReceipt>,
  methodFilter: string
): boolean {
  if (!methodFilter || methodFilter === 'all') return true;
  if (methodFilter === 'composite') return isCompositeReceipt(receipt);
  const lines = getReceiptPaymentLines(receipt);
  return lines.some((l) => l.method === methodFilter);
}

export function getReceiptCashDrawerInflow(
  receipt: Partial<TreasuryReceipt>,
  drawerId: string
): number {
  if (!drawerId || receipt.status !== 'confirmed') return 0;
  return getReceiptPaymentLines(receipt)
    .filter((l) => l.method === 'cash' && (l.cashDrawerId || receipt.cashDrawerId) === drawerId)
    .reduce((sum, l) => sum + roundRialInt(l.amount), 0);
}

export function getReceiptBankAccountInflow(
  receipt: Partial<TreasuryReceipt>,
  bankAccountId: string
): number {
  if (!bankAccountId || receipt.status !== 'confirmed') return 0;
  return getReceiptPaymentLines(receipt)
    .filter(
      (l) =>
        (l.method === 'bank_transfer' || l.method === 'pos') &&
        (l.bankAccountId || receipt.bankAccountId) === bankAccountId
    )
    .reduce((sum, l) => sum + roundRialInt(l.amount), 0);
}

export function getReceiptPosTerminalStats(
  receipt: Partial<TreasuryReceipt>,
  posTerminalId: string
): { count: number; total: number } {
  if (!posTerminalId || receipt.status !== 'confirmed') return { count: 0, total: 0 };
  let count = 0;
  let total = 0;
  for (const l of getReceiptPaymentLines(receipt)) {
    if (l.method === 'pos' && (l.posTerminalId || receipt.posTerminalId) === posTerminalId) {
      count += 1;
      total += roundRialInt(l.amount);
    }
  }
  return { count, total };
}

export function formatReceiptMethodLabelFa(method: string): string {
  switch (method) {
    case 'pos':
      return 'کارتخوان (POS)';
    case 'bank_transfer':
      return 'حواله بانکی';
    case 'cash':
      return 'نقدی';
    case 'cheque':
      return 'چک صیادی';
    case 'composite':
      return 'ترکیبی (چندکاناله)';
    default:
      return method || 'نامشخص';
  }
}

export function isSepidarTaggedRecord(
  record:
    | {
        sourceSystem?: string;
        sourceLabel?: string;
        sepidarSourceId?: string;
      }
    | null
    | undefined
): boolean {
  if (!record) return false;
  return (
    record.sourceSystem === 'sepidar' ||
    record.sourceLabel === 'سپیدار' ||
    Boolean(record.sepidarSourceId)
  );
}
