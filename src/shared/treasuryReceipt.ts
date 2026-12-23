/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared helpers for single-channel and multi-line composite TreasuryReceipts
 * (1-to-1 compatible with Sepidar POS.Receipt: Cash + PosItems + BankReceiptItems + Cheque)
 * while maintaining 100% backward compatibility with legacy single-method receipts.
 */

import type { TreasuryReceipt, TreasuryReceiptPaymentLine } from '../types.ts';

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

export const DEFAULT_RECEIPT_CHANNEL_METHOD: TreasuryReceiptChannelMethod = 'pos';

export interface UnifiedReceiptBuildDefaults {
  posTerminals?: Array<{ id: string; bankAccountId?: string }>;
  defaultCashDrawerId?: string;
  defaultBankAccountId?: string;
  defaultPosTerminalId?: string;
  defaultDrawerName?: string;
  defaultDueDate?: string;
}

export function createDefaultPaymentLine(
  overrides: Partial<TreasuryReceiptPaymentLine> = {},
  defaults: UnifiedReceiptBuildDefaults = {}
): TreasuryReceiptPaymentLine {
  const method: TreasuryReceiptChannelMethod = overrides.method || DEFAULT_RECEIPT_CHANNEL_METHOD;
  const resolvedPosId =
    method === 'pos' ? overrides.posTerminalId ?? defaults.defaultPosTerminalId : undefined;
  const posObj = resolvedPosId
    ? defaults.posTerminals?.find((t) => t.id === resolvedPosId)
    : undefined;
  const resolvedBankId =
    method === 'pos'
      ? overrides.bankAccountId ?? posObj?.bankAccountId ?? defaults.defaultBankAccountId
      : method === 'bank_transfer'
      ? overrides.bankAccountId ?? defaults.defaultBankAccountId
      : undefined;

  return {
    id: overrides.id || `ln-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    method,
    amount: Math.max(0, roundRialInt(overrides.amount || 0)),
    cashDrawerId: method === 'cash' ? overrides.cashDrawerId ?? defaults.defaultCashDrawerId : undefined,
    posTerminalId: resolvedPosId,
    posTrackingNo: method === 'pos' ? overrides.posTrackingNo : undefined,
    bankAccountId: resolvedBankId,
    bankTransferRef: method === 'bank_transfer' ? overrides.bankTransferRef : undefined,
    chequeDetails:
      method === 'cheque'
        ? overrides.chequeDetails || {
            chequeNo: '',
            sayadNo: '',
            dueDate: defaults.defaultDueDate || '',
            bankName: 'بانک ملت',
            drawerName: defaults.defaultDrawerName || '',
            status: 'pending',
          }
        : undefined,
    description: overrides.description,
  };
}

/**
 * Normalizes a list of payment lines into the canonical unified TreasuryReceipt fields:
 * - Always stores `paymentLines` (Single Source of Truth, even for 1-line receipts).
 * - Computes exact integer Rial `amount` as sum of lines.
 * - Derives `paymentMethod` (`pos` | `cash` | `bank_transfer` | `cheque` | `composite`).
 * - Populates top-level convenience mirrors from the first matching line.
 */
export function buildUnifiedReceiptFieldsFromLines(
  rawLines: TreasuryReceiptPaymentLine[],
  defaults: UnifiedReceiptBuildDefaults = {}
): Pick<
  TreasuryReceipt,
  | 'paymentMethod'
  | 'paymentLines'
  | 'amount'
  | 'cashDrawerId'
  | 'posTerminalId'
  | 'posTrackingNo'
  | 'bankAccountId'
  | 'bankTransferRef'
  | 'chequeDetails'
> {
  const posList = defaults.posTerminals || [];
  const normalizedLines: TreasuryReceiptPaymentLine[] = (rawLines || [])
    .map((ln, idx) => {
      const amt = Math.max(0, roundRialInt(ln?.amount));
      const method: TreasuryReceiptChannelMethod =
        ln?.method === 'cash' ||
        ln?.method === 'pos' ||
        ln?.method === 'bank_transfer' ||
        ln?.method === 'cheque'
          ? ln.method
          : DEFAULT_RECEIPT_CHANNEL_METHOD;
      const posId = method === 'pos' ? (ln.posTerminalId || defaults.defaultPosTerminalId || undefined) : undefined;
      const matchedPos = posId ? posList.find((t) => t.id === posId) : undefined;
      const bankId =
        method === 'pos'
          ? ln.bankAccountId || matchedPos?.bankAccountId || defaults.defaultBankAccountId || undefined
          : method === 'bank_transfer'
          ? ln.bankAccountId || defaults.defaultBankAccountId || undefined
          : undefined;

      return {
        id: String(ln?.id || `ln-${idx + 1}`),
        method,
        amount: amt,
        cashDrawerId: method === 'cash' ? (ln.cashDrawerId || defaults.defaultCashDrawerId || undefined) : undefined,
        posTerminalId: posId,
        posTrackingNo: method === 'pos' ? (ln.posTrackingNo?.trim() || undefined) : undefined,
        bankAccountId: bankId,
        bankTransferRef: method === 'bank_transfer' ? (ln.bankTransferRef?.trim() || undefined) : undefined,
        chequeDetails:
          method === 'cheque'
            ? {
                chequeNo: String(ln.chequeDetails?.chequeNo || '').trim(),
                sayadNo: String(ln.chequeDetails?.sayadNo || '').trim(),
                dueDate: String(ln.chequeDetails?.dueDate || defaults.defaultDueDate || '').trim(),
                bankName: String(ln.chequeDetails?.bankName || 'بانک ملت').trim(),
                drawerName: String(ln.chequeDetails?.drawerName || defaults.defaultDrawerName || '').trim(),
                branchName: ln.chequeDetails?.branchName?.trim() || undefined,
                isGuaranteed: Boolean(ln.chequeDetails?.isGuaranteed),
                status: ln.chequeDetails?.status || 'pending',
              }
            : undefined,
        description: ln.description?.trim() || undefined,
      };
    })
    .filter((ln) => ln.amount > 0);

  const amount = normalizedLines.reduce((sum, l) => sum + l.amount, 0);
  const paymentMethod = derivePrimaryPaymentMethod(normalizedLines);
  const firstCash = normalizedLines.find((l) => l.method === 'cash');
  const firstPos = normalizedLines.find((l) => l.method === 'pos');
  const firstBank = normalizedLines.find((l) => l.method === 'bank_transfer') || firstPos;
  const firstCheque = normalizedLines.find((l) => l.method === 'cheque');

  return {
    paymentMethod,
    paymentLines: normalizedLines,
    amount,
    cashDrawerId: firstCash?.cashDrawerId,
    posTerminalId: firstPos?.posTerminalId,
    posTrackingNo: firstPos?.posTrackingNo,
    bankAccountId: firstBank?.bankAccountId,
    bankTransferRef: firstBank?.bankTransferRef,
    chequeDetails: firstCheque?.chequeDetails,
  };
}

export function validateReceiptPaymentLines(
  lines: TreasuryReceiptPaymentLine[],
  options: { requireAtLeastOne?: boolean; requireChequeNoOrSayad?: boolean } = {}
): { ok: boolean; totalAmount?: number; error?: string } {
  const { requireAtLeastOne = true, requireChequeNoOrSayad = true } = options;
  const positiveLines = (lines || []).filter((l) => roundRialInt(l.amount) > 0);
  if (requireAtLeastOne && positiveLines.length === 0) {
    return { ok: false, error: 'لطفاً حداقل یک ردیف دریافت وجه با مبلغ معتبر (بزرگ‌تر از صفر) وارد نمایید.' };
  }
  for (let i = 0; i < positiveLines.length; i++) {
    const ln = positiveLines[i];
    if (ln.method === 'cheque' && requireChequeNoOrSayad) {
      const chequeNo = String(ln.chequeDetails?.chequeNo || '').trim();
      const sayadNo = String(ln.chequeDetails?.sayadNo || '').trim();
      if (!chequeNo && !sayadNo) {
        return {
          ok: false,
          error: `در ردیف چک شماره ${i + 1}، وارد کردن شماره چک یا شناسه صیادی الزامی است.`,
        };
      }
    }
  }
  const totalAmount = positiveLines.reduce((s, l) => s + roundRialInt(l.amount), 0);
  return { ok: true, totalAmount };
}

