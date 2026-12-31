/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure shared helpers for progressive payroll tax calculation,
 * true total employer payroll cost, and insurance-only receivable logic.
 */

export interface PayrollTaxBracketLike {
  fromAmount: number | string;
  toAmount?: number | string | null;
  taxRate: number | string;
}

/**
 * Computes progressive monthly payroll tax identically to the ERP formula.
 * Uses configured fiscal-year brackets when present; otherwise falls back to
 * the standard 4-tier progressive schedule relative to `monthlyExemption`.
 */
export function calculateProgressivePayrollTax(
  taxBase: number,
  monthlyExemption: number,
  yearBrackets: ReadonlyArray<PayrollTaxBracketLike> = []
): number {
  const base = Number(taxBase) || 0;
  const exemption = Number(monthlyExemption) || 0;
  if (base <= exemption) return 0;

  if (yearBrackets && yearBrackets.length > 0) {
    let taxSum = 0;
    for (let i = 0; i < yearBrackets.length; i++) {
      const b = yearBrackets[i];
      const from = Number(b.fromAmount);
      const to =
        b.toAmount !== null && b.toAmount !== undefined && Number(b.toAmount) > 0
          ? Number(b.toAmount)
          : Infinity;
      const rate = Number(b.taxRate) / 100;
      if (base > from) {
        const portion = Math.min(base, to) - from;
        if (portion > 0) {
          taxSum += portion * rate;
        }
      }
    }
    return Math.round(taxSum);
  }

  let taxSum = 0;
  const limit1 = exemption;
  const limit2 = Math.round(exemption * 1.375);
  const limit3 = Math.round(exemption * 2.25);
  const limit4 = Math.round(exemption * 3.3333);

  if (base > limit1) {
    const b1 = Math.min(base, limit2) - limit1;
    if (b1 > 0) taxSum += b1 * 0.10;
  }
  if (base > limit2) {
    const b2 = Math.min(base, limit3) - limit2;
    if (b2 > 0) taxSum += b2 * 0.15;
  }
  if (base > limit3) {
    const b3 = Math.min(base, limit4) - limit3;
    if (b3 > 0) taxSum += b3 * 0.20;
  }
  if (base > limit4) {
    const b4 = base - limit4;
    if (b4 > 0) taxSum += b4 * 0.30;
  }
  return Math.round(taxSum);
}

export interface EmployerPayrollCostInput {
  isInsuranceOnly?: boolean;
  netPayableUser?: number;
  payableAmount?: number;
  workerInsurance7?: number;
  payrollTax?: number;
  employerInsurance20?: number;
  unemploymentInsurance3?: number;
  employerInsurance23?: number;
}

/**
 * Computes the true total cash cost borne by the employer for a payroll item:
 *   normal employee:
 *     netPayable + workerInsurance7 + payrollTax + employerInsurance20 + unemploymentInsurance3
 *   insurance-only employee (`isInsuranceOnly === true`):
 *     0 (full 30% insurance is recorded as a receivable from the employee, never as employer/COGS cost)
 */
export function computeEmployerPayrollCost(input: EmployerPayrollCostInput): number {
  if (input.isInsuranceOnly) {
    return 0;
  }
  const net = Number(input.netPayableUser ?? input.payableAmount ?? 0) || 0;
  const wIns7 = Number(input.workerInsurance7 || 0) || 0;
  const pTax = Number(input.payrollTax || 0) || 0;
  const emp23 =
    input.employerInsurance23 !== undefined && input.employerInsurance23 !== null
      ? Number(input.employerInsurance23) || 0
      : (Number(input.employerInsurance20 || 0) || 0) + (Number(input.unemploymentInsurance3 || 0) || 0);
  return net + wIns7 + pTax + emp23;
}

/**
 * Computes the receivable amount charged to an insurance-only employee (full 30% premium).
 */
export function computeInsuranceReceivableFromEmployee(
  isInsuranceOnly: boolean | undefined,
  totalInsurance30: number
): number {
  if (!isInsuranceOnly) return 0;
  return Math.max(0, Math.round(Number(totalInsurance30) || 0));
}
