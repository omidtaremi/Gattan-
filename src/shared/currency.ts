/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Centralized currency utilities for Gatan ERP & Online Storefront.
 *
 * Canonical storage unit across PostgreSQL & ERP: Integer Rials (ریال - IRR).
 * Display unit can be Toman (تومان - 1 Toman = 10 Rials) or Rial.
 * Iranian Payment Gateways:
 *  - Zarinpal v4: supports explicit `currency: 'IRR' | 'IRT'` (we send exact integer Rials with 'IRR' to avoid rounding ambiguity).
 *  - IDPay v1.1: strictly requires integer Rials (`IRR`, minimum 1,000 Rials).
 */

export type CurrencyDisplayMode = 'toman' | 'rial';
export type GatewayCurrencyCode = 'IRR' | 'IRT';

/**
 * Normalizes any numeric input into a safe non-negative integer Rial amount.
 */
export function toSafeIntegerRial(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

/**
 * Converts integer Rials to integer Tomans (1 Toman = 10 Rials).
 */
export function rialToToman(amountRial: number): number {
  const safe = toSafeIntegerRial(amountRial);
  return Math.round(safe / 10);
}

/**
 * Converts Tomans to canonical integer Rials.
 */
export function tomanToRial(amountToman: number): number {
  const n = Number(amountToman);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 10);
}

/**
 * Converts canonical Rials into the exact integer amount expected by an Iranian payment gateway.
 */
export function convertRialForGateway(
  amountRial: number,
  gatewayCurrency: GatewayCurrencyCode
): { amount: number; currency: GatewayCurrencyCode; originalRial: number } {
  const safeRial = toSafeIntegerRial(amountRial);
  if (gatewayCurrency === 'IRT') {
    if (safeRial % 10 !== 0) {
      // Fall back to exact rounding only if caller explicitly chose IRT; IRR is preferred.
      return { amount: Math.round(safeRial / 10), currency: 'IRT', originalRial: safeRial };
    }
    return { amount: safeRial / 10, currency: 'IRT', originalRial: safeRial };
  }
  return { amount: safeRial, currency: 'IRR', originalRial: safeRial };
}

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

export function toFaDigits(input: string | number): string {
  return String(input).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)] ?? d);
}

export function formatMoneyFa(
  amountRial: number,
  mode: CurrencyDisplayMode = 'toman',
  includeUnit = true
): string {
  const safeRial = Math.round(Number(amountRial) || 0);
  const displayVal = mode === 'toman' ? Math.round(safeRial / 10) : safeRial;
  const formatted = toFaDigits(displayVal.toLocaleString('en-US'));
  if (!includeUnit) return formatted;
  return `${formatted} ${mode === 'toman' ? 'تومان' : 'ریال'}`;
}
