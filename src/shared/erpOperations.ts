/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared Contracts & Pure Financial Engines for ERP Operations:
 * - VAT Item/Category Rules & Line/Header Snapshot Calculation (zero guessing)
 * - Real Payroll Accrual Breakdown from actual `PayrollPeriod` / `PayrollItem`
 * - Unified Inventory Movement Ledger & Weighted-Average Valuation
 * - Waste / Surplus / Production Returns (5-way strict separation)
 * - Fast POS Invoices, Mixed Payments, Credit Limit & Shift Reconciliation
 * - Saman Reference CoA (independent of staging rows & ERP CoA)
 */

import { roundRial } from './accounting.ts';
import type { PayrollItem, PayrollPeriod } from '../types.ts';

// ============================================================================
// 1. VAT RULES & SNAPSHOT CALCULATION
// ============================================================================

export type VatItemStatus = 'taxable' | 'exempt' | 'special_rate' | 'unspecified';
export type VatRuleTargetType = 'product' | 'item' | 'product_category' | 'item_category';

export const VAT_ITEM_STATUS_LABELS_FA: Record<VatItemStatus, string> = {
  taxable: 'مشمول مالیات بر ارزش افزوده',
  exempt: 'معاف از مالیات',
  special_rate: 'دارای نرخ خاص تأییدشده',
  unspecified: 'نامشخص (مسدود تا تعیین صریح)',
};

export interface AccVatItemRule {
  id: string;
  branchId: string;
  periodId: string;
  targetType: VatRuleTargetType;
  targetId: string;
  targetCode: string;
  targetName: string;
  vatStatus: VatItemStatus;
  specialRatePercent: number | null;
  isCreditableInput: boolean;
  effectiveFrom?: string | null;
  notes?: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface AccVatChangeAuditEntry {
  id: string;
  batchId: string;
  branchId: string;
  periodId: string;
  targetType: VatRuleTargetType;
  targetId: string;
  targetName: string;
  beforeStatus: VatItemStatus;
  afterStatus: VatItemStatus;
  beforeRate: number | null;
  afterRate: number | null;
  reason: string;
  actorName: string;
  createdAt: string;
}

export interface ComputedVatLine {
  grossAmount: number;
  discountAmount: number;
  netBeforeTax: number;
  vatStatus: VatItemStatus;
  appliedRatePercent: number | null;
  taxableBase: number;
  exemptBase: number;
  vatAmount: number;
  lineTotalWithTax: number;
  isCreditableInput: boolean;
  blockReason: string | null;
}

/**
 * Computes exact Rial VAT for a single invoice line using explicit VAT rules.
 * NEVER guesses rate or assumes `unspecified` is exempt.
 */
export function computeInvoiceLineVat(params: {
  grossAmount: number;
  discountAmount?: number;
  vatStatus: VatItemStatus;
  specialRatePercent?: number | null;
  isCreditableInput?: boolean;
  periodVatApproved: boolean;
  periodVatRatePercent: number | null;
  hasRequiredVatAccount: boolean;
}): ComputedVatLine {
  const gross = Math.max(0, roundRial(params.grossAmount));
  const discount = Math.min(gross, Math.max(0, roundRial(params.discountAmount || 0)));
  const netBeforeTax = Math.max(0, gross - discount);
  const isCreditableInput = params.isCreditableInput !== false;

  if (params.vatStatus === 'unspecified') {
    return {
      grossAmount: gross,
      discountAmount: discount,
      netBeforeTax,
      vatStatus: 'unspecified',
      appliedRatePercent: null,
      taxableBase: 0,
      exemptBase: 0,
      vatAmount: 0,
      lineTotalWithTax: netBeforeTax,
      isCreditableInput,
      blockReason: 'وضعیت مالیاتی کالا/دسته مشخص نشده است؛ فرض خودکار معافیت مجاز نیست.',
    };
  }

  if (params.vatStatus === 'exempt') {
    return {
      grossAmount: gross,
      discountAmount: discount,
      netBeforeTax,
      vatStatus: 'exempt',
      appliedRatePercent: 0,
      taxableBase: 0,
      exemptBase: netBeforeTax,
      vatAmount: 0,
      lineTotalWithTax: netBeforeTax,
      isCreditableInput,
      blockReason: null,
    };
  }

  const effectiveRate =
    params.vatStatus === 'special_rate' ? params.specialRatePercent ?? null : params.periodVatRatePercent;

  if (!params.periodVatApproved || effectiveRate === null || effectiveRate < 0) {
    return {
      grossAmount: gross,
      discountAmount: discount,
      netBeforeTax,
      vatStatus: params.vatStatus,
      appliedRatePercent: null,
      taxableBase: netBeforeTax,
      exemptBase: 0,
      vatAmount: 0,
      lineTotalWithTax: netBeforeTax,
      isCreditableInput,
      blockReason: 'نرخ مالیات بر ارزش افزوده برای این دوره توسط حسابدار تأیید نشده است؛ صدور فاکتور مشمول با نرخ حدسی مجاز نیست.',
    };
  }

  if (!params.hasRequiredVatAccount && effectiveRate > 0) {
    return {
      grossAmount: gross,
      discountAmount: discount,
      netBeforeTax,
      vatStatus: params.vatStatus,
      appliedRatePercent: effectiveRate,
      taxableBase: netBeforeTax,
      exemptBase: 0,
      vatAmount: 0,
      lineTotalWithTax: netBeforeTax,
      isCreditableInput,
      blockReason: 'حساب دفترکل مالیات بر ارزش افزوده (خرید/فروش) در تنظیمات مالیاتی دوره تعیین نشده است.',
    };
  }

  const vatAmount = roundRial((netBeforeTax * effectiveRate) / 100);
  return {
    grossAmount: gross,
    discountAmount: discount,
    netBeforeTax,
    vatStatus: params.vatStatus,
    appliedRatePercent: effectiveRate,
    taxableBase: netBeforeTax,
    exemptBase: 0,
    vatAmount,
    lineTotalWithTax: netBeforeTax + vatAmount,
    isCreditableInput,
    blockReason: null,
  };
}

/**
 * Resolves the effective VAT rule for an item/product on a given Jalali date,
 * respecting rule `effectiveFrom` dates (rules starting after `docDate` are ignored).
 * Exact item/product rule takes precedence over category rule.
 * Default VAT status for items/products without an explicit rule is `exempt`.
 */
export function resolveEffectiveVatRuleByDate(
  rules: AccVatItemRule[],
  targetId: string,
  categoryId: string | undefined,
  isItem: boolean,
  docDate?: string
): { vatStatus: VatItemStatus; specialRatePercent: number | null; isCreditableInput: boolean; ruleId?: string } {
  const targetType: VatRuleTargetType = isItem ? 'item' : 'product';
  const catType: VatRuleTargetType = isItem ? 'item_category' : 'product_category';
  const normDocDate = docDate ? String(docDate).trim() : '';

  const isDateEffective = (r: AccVatItemRule) => {
    const eff = String(r.effectiveFrom || '').trim();
    if (!eff || !normDocDate) return true;
    return eff <= normDocDate;
  };

  const pickBest = (candidates: AccVatItemRule[]): AccVatItemRule | null => {
    const valid = candidates.filter((r) => r.vatStatus !== 'unspecified' && isDateEffective(r));
    if (valid.length === 0) return null;
    valid.sort((a, b) => String(b.effectiveFrom || '').localeCompare(String(a.effectiveFrom || '')));
    return valid[0];
  };

  const exact = pickBest(rules.filter((r) => r.targetType === targetType && r.targetId === targetId));
  if (exact) {
    return {
      vatStatus: exact.vatStatus,
      specialRatePercent: exact.specialRatePercent,
      isCreditableInput: exact.isCreditableInput,
      ruleId: exact.id,
    };
  }
  if (categoryId) {
    const cat = pickBest(rules.filter((r) => r.targetType === catType && r.targetId === categoryId));
    if (cat) {
      return {
        vatStatus: cat.vatStatus,
        specialRatePercent: cat.specialRatePercent,
        isCreditableInput: cat.isCreditableInput,
        ruleId: cat.id,
      };
    }
  }
  return { vatStatus: 'exempt', specialRatePercent: null, isCreditableInput: true };
}

export interface PosLineCalcInput {
  lineId: string;
  productId?: string;
  productName: string;
  qty: number;
  baseStockQty?: number;
  unitPrice: number;
  packagingCost?: number;
  lineDiscount?: number;
  vatStatus: VatItemStatus;
  specialRatePercent?: number | null;
  isCreditableInput?: boolean;
}

export interface PosLineCalcResult extends ComputedVatLine {
  lineId: string;
  productId: string;
  productName: string;
  qty: number;
  baseStockQty: number;
  unitPrice: number;
  packagingCost: number;
  lineGross: number;
  lineDiscount: number;
  lineDiscountOnly: number;
  invoiceDiscountShare: number;
  allocatedInvoiceDiscount: number;
  totalLineDiscount: number;
  vatRatePercent: number | null;
  lineNet: number;
}

export interface PosInvoiceCalcResult {
  lines: PosLineCalcResult[];
  grossTotal: number;
  lineDiscountTotal: number;
  invoiceDiscountTotal: number;
  invoiceDiscountApplied: number;
  discountTotal: number;
  taxableTotal: number;
  exemptTotal: number;
  vatTotal: number;
  netTotal: number;
  blockers: string[];
  blockReason: string | null;
}

/**
 * Single Source of Truth for POS & Invoice Payable Calculation (shared by UI preview & Server).
 * Rules:
 * 1) lineGross = roundRial(qty * unitPrice) + roundRial(packagingCost)
 * 2) lineDiscount capped at lineGross (cannot exceed discountable line gross)
 * 3) invoiceDiscountRial allocated proportionally across lines using exact largest-remainder Rial rounding
 *    so taxable & exempt bases both carry traceable discount shares.
 * 4) VAT computed strictly AFTER lineDiscount + allocated invoiceDiscountShare.
 * 5) netTotal = sum(netBeforeTax) + sum(vatAmount) === sum(lineTotalWithTax).
 */
export function calculatePosInvoiceTotals(params: {
  lines: PosLineCalcInput[];
  invoiceDiscountRial?: number;
  periodVatApproved: boolean;
  periodVatRatePercent: number | null;
  hasRequiredVatAccount: boolean;
}): PosInvoiceCalcResult {
  const blockers: string[] = [];

  const preLines = params.lines.map((ln) => {
    const qty = Math.max(0, Number(ln.qty || 0));
    const baseStockQty = Math.max(0, Number(ln.baseStockQty || qty));
    const unitPrice = Math.max(0, roundRial(ln.unitPrice || 0));
    const packagingCost = Math.max(0, roundRial(ln.packagingCost || 0));
    const lineGross = roundRial(qty * unitPrice) + packagingCost;
    const rawDisc = Math.max(0, roundRial(ln.lineDiscount || 0));
    const lineDiscountOnly = Math.min(lineGross, rawDisc);
    const afterLineDiscount = Math.max(0, lineGross - lineDiscountOnly);
    return {
      ...ln,
      qty,
      baseStockQty,
      unitPrice,
      packagingCost,
      lineGross,
      lineDiscountOnly,
      afterLineDiscount,
    };
  });

  const totalAfterLineDiscount = preLines.reduce((s, l) => s + l.afterLineDiscount, 0);
  const requestedInvDisc = Math.max(0, roundRial(params.invoiceDiscountRial || 0));
  const effectiveInvoiceDiscount = Math.min(totalAfterLineDiscount, requestedInvDisc);

  // Proportional Largest-Remainder allocation of invoiceDiscount across lines
  const shares: number[] = new Array(preLines.length).fill(0);
  if (effectiveInvoiceDiscount > 0 && totalAfterLineDiscount > 0) {
    const remainders: Array<{ idx: number; rem: number; base: number }> = [];
    let allocated = 0;
    for (let i = 0; i < preLines.length; i++) {
      const base = preLines[i].afterLineDiscount;
      if (base <= 0) {
        remainders.push({ idx: i, rem: 0, base: 0 });
        continue;
      }
      const exact = (effectiveInvoiceDiscount * base) / totalAfterLineDiscount;
      const floored = Math.min(base, Math.floor(exact));
      shares[i] = floored;
      allocated += floored;
      remainders.push({ idx: i, rem: exact - floored, base });
    }
    let leftover = effectiveInvoiceDiscount - allocated;
    remainders.sort((a, b) => (b.rem !== a.rem ? b.rem - a.rem : b.base - a.base));
    for (const r of remainders) {
      if (leftover <= 0) break;
      if (shares[r.idx] < preLines[r.idx].afterLineDiscount) {
        shares[r.idx] += 1;
        leftover -= 1;
      }
    }
  }

  const lines: PosLineCalcResult[] = preLines.map((ln, idx) => {
    const invShare = shares[idx];
    const totalLineDiscount = ln.lineDiscountOnly + invShare;
    const vat = computeInvoiceLineVat({
      grossAmount: ln.lineGross,
      discountAmount: totalLineDiscount,
      vatStatus: ln.vatStatus,
      specialRatePercent: ln.specialRatePercent,
      isCreditableInput: ln.isCreditableInput,
      periodVatApproved: params.periodVatApproved,
      periodVatRatePercent: params.periodVatRatePercent,
      hasRequiredVatAccount: params.hasRequiredVatAccount,
    });
    if (vat.blockReason) {
      blockers.push(`${ln.productName}: ${vat.blockReason}`);
    }
    return {
      ...vat,
      lineId: ln.lineId,
      productId: ln.productId || '',
      productName: ln.productName,
      qty: ln.qty,
      baseStockQty: ln.baseStockQty,
      unitPrice: ln.unitPrice,
      packagingCost: ln.packagingCost,
      lineGross: ln.lineGross,
      lineDiscount: ln.lineDiscountOnly,
      lineDiscountOnly: ln.lineDiscountOnly,
      invoiceDiscountShare: invShare,
      allocatedInvoiceDiscount: invShare,
      totalLineDiscount,
      vatRatePercent: vat.appliedRatePercent,
      lineNet: vat.lineTotalWithTax,
    };
  });

  const grossTotal = lines.reduce((s, l) => s + l.grossAmount, 0);
  const lineDiscountTotal = lines.reduce((s, l) => s + l.lineDiscountOnly, 0);
  const invoiceDiscountTotal = lines.reduce((s, l) => s + l.invoiceDiscountShare, 0);
  const discountTotal = lineDiscountTotal + invoiceDiscountTotal;
  const taxableTotal = lines.reduce((s, l) => s + l.taxableBase, 0);
  const exemptTotal = lines.reduce((s, l) => s + l.exemptBase, 0);
  const vatTotal = lines.reduce((s, l) => s + l.vatAmount, 0);
  const netTotal = lines.reduce((s, l) => s + l.lineTotalWithTax, 0);

  return {
    lines,
    grossTotal,
    lineDiscountTotal,
    invoiceDiscountTotal,
    invoiceDiscountApplied: invoiceDiscountTotal,
    discountTotal,
    taxableTotal,
    exemptTotal,
    vatTotal,
    netTotal,
    blockers,
    blockReason: blockers[0] || null,
  };
}

// ============================================================================
// 2. REAL PAYROLL ACCRUAL BREAKDOWN (From Actual PayrollPeriod & PayrollItem)
// ============================================================================

export interface RealPayrollEmployeeLine {
  payrollItemId: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  departmentId?: string | null;
  departmentName?: string | null;
  grossSalary: number;
  employerInsurance23: number;
  workerInsurance7: number;
  payrollTax: number;
  otherDeductions: number;
  netPayable: number;
  isInsuranceOnly?: boolean;
  insuranceReceivableFromEmployee?: number;
  totalInsurance30?: number;
  itemBalanceDiff: number;
}

export interface RealPayrollPeriodSummary {
  payrollPeriodId: string;
  periodId: string;
  title: string;
  month: number;
  year: number;
  status: string;
  isFinalized: boolean;
  employeeCount: number;
  grossTotal: number;            // جمع حقوق و مزایای ناخالص (هزینه حقوق)
  employerInsurance23: number;   // بیمه سهم کارفرما ۲۳٪ (هزینه جداگانه کارفرما، نه کسر از حقوق کارگر)
  workerInsurance7: number;      // بیمه سهم کارگر ۷٪ (کسر از ناخالص -> بدهی تامین اجتماعی)
  payrollTax: number;            // مالیات حقوق (کسر از ناخالص -> بدهی مالیات)
  otherDeductions: number;       // سایر کسورات صریح (بیمه تکمیلی، جریمه تاخیر، کسورات)
  netPayable: number;            // خالص پرداختنی به پرسنل (`payableAmount`)
  insuranceOnlyReceivableTotal: number; // طلب از پرسنل صرفاً بیمه بابت کل حق بیمه ۳۰٪
  totalEmployerCost: number;     // کل هزینه کارفرما = grossTotal + employerInsurance23 (بدون اقلام صرفاً بیمه)
  totalDebit: number;            // grossTotal + employerInsurance23 + insuranceOnlyReceivableTotal
  totalCredit: number;           // netPayable + workerInsurance7 + employerInsurance23 + payrollTax + otherDeductions + insuranceOnlyReceivableTotal
  balanceDiff: number;           // totalDebit - totalCredit (must be 0 for clean posting)
  isBalanced: boolean;
  blockReasons: string[];
  employeeLines: RealPayrollEmployeeLine[];
}

/**
 * Extracts exact double-entry accrual components directly from real stored `PayrollPeriod` and `PayrollItem[]`.
 * NEVER recalculates salary/insurance/tax and NEVER guesses missing deductions (`impliedOther` removed!).
 * If stored `grossSalary` does not reconcile with `payableAmount + workerInsurance7 + payrollTax + explicitOtherDeductions`,
 * posting is STRICTLY BLOCKED with the exact employee-level discrepancy reported for correction in Payroll.
 */
export function computeRealPayrollAccrualSummary(
  payrollPeriod: PayrollPeriod,
  items: PayrollItem[],
  employeeDirectory?: Array<{ id: string; code?: string; fullName?: string; name?: string; departmentId?: string; departmentName?: string }>
): RealPayrollPeriodSummary {
  const status = String(payrollPeriod.status || 'پیش‌نویس');
  const isFinalized = status === 'ثبت شده' || status === 'بسته شده';
  const empById = new Map((employeeDirectory || []).map((e) => [e.id, e]));

  let grossTotal = 0;
  let employerInsurance23 = 0;
  let workerInsurance7 = 0;
  let payrollTax = 0;
  let otherDeductions = 0;
  let netPayable = 0;
  let insuranceOnlyReceivableTotal = 0;
  const employeeLines: RealPayrollEmployeeLine[] = [];
  const itemDiscrepancyMessages: string[] = [];

  for (const it of items) {
    const rawEmpId = String((it as { employeeId?: string }).employeeId || it.employeeCode || it.id);
    const empInfo = empById.get(rawEmpId) || (employeeDirectory || []).find((e) => e.code && e.code === it.employeeCode);
    const employeeCode = String(empInfo?.code || it.employeeCode || rawEmpId);
    const employeeName = String(empInfo?.fullName || empInfo?.name || (it as { employeeName?: string }).employeeName || `پرسنل ${employeeCode}`);

    // Insurance-only personnel (`isInsuranceOnly === true`):
    // Full 30% insurance is recorded as receivable from employee vs SSO payable — zero salary expense / zero COGS.
    if (it.isInsuranceOnly) {
      const emp23Raw = Math.max(
        0,
        roundRial(
          it.employerInsurance23 !== undefined && it.employerInsurance23 !== null
            ? it.employerInsurance23
            : (it.employerPensionShare || 0) + (it.employerUnemploymentShare || 0)
        )
      );
      const wInsRaw = Math.max(0, roundRial(it.workerInsurance7 || 0));
      const totalIns30 = Math.max(
        0,
        roundRial(
          it.insuranceReceivableFromEmployee !== undefined && it.insuranceReceivableFromEmployee !== null && roundRial(it.insuranceReceivableFromEmployee) > 0
            ? it.insuranceReceivableFromEmployee
            : (it.totalInsurance30 !== undefined && it.totalInsurance30 !== null && roundRial(it.totalInsurance30) > 0
                ? it.totalInsurance30
                : wInsRaw + emp23Raw)
        )
      );

      employeeLines.push({
        payrollItemId: it.id,
        employeeId: empInfo?.id || rawEmpId,
        employeeCode,
        employeeName,
        departmentId: empInfo?.departmentId || null,
        departmentName: empInfo?.departmentName || null,
        grossSalary: 0,
        employerInsurance23: 0,
        workerInsurance7: 0,
        payrollTax: 0,
        otherDeductions: 0,
        netPayable: 0,
        isInsuranceOnly: true,
        insuranceReceivableFromEmployee: totalIns30,
        totalInsurance30: totalIns30,
        itemBalanceDiff: 0,
      });

      insuranceOnlyReceivableTotal += totalIns30;
      continue;
    }

    const net = Math.max(0, roundRial(it.payableAmount || 0));
    const wIns = Math.max(0, roundRial(it.workerInsurance7 || 0));
    const pTax = Math.max(0, roundRial(it.payrollTax || 0));
    const emp23 = Math.max(
      0,
      roundRial(
        it.employerInsurance23 !== undefined && it.employerInsurance23 !== null
          ? it.employerInsurance23
          : (it.employerPensionShare || 0) + (it.employerUnemploymentShare || 0)
      )
    );
    // CRITICAL: PayrollItem.deductionsAmount stores TOTAL deductions (workerInsurance7 + payrollTax + supplementaryInsurance + delayFineDeduction).
    // NEVER use deductionsAmount as otherDeductions (causes double counting). Only include explicit non-statutory deduction components.
    const explicitOtherDed = Math.max(
      0,
      roundRial((it.supplementaryInsurance || 0) + (it.delayFineDeduction || 0) + (it.extraInsuranceDeduction || 0))
    );

    const hasStoredGross = it.grossSalary !== undefined && it.grossSalary !== null && roundRial(it.grossSalary) > 0;
    const itemCreditExclEmp23 = net + wIns + pTax + explicitOtherDed;

    if (!hasStoredGross && itemCreditExclEmp23 > 0) {
      itemDiscrepancyMessages.push(
        `${employeeName} (${employeeCode}): فیلد حقوق ناخالص ذخیره‌شده (grossSalary) خالی است؛ سیستم مقدار ناخالص را حدس نمی‌زند.`
      );
    }

    const itemGross = hasStoredGross ? roundRial(it.grossSalary!) : 0;
    const itemBalanceDiff = itemGross - itemCreditExclEmp23;

    // Also verify stored total deductionsAmount (if present) matches wIns + pTax + explicitOtherDed
    const hasStoredTotalDed =
      it.deductionsAmount !== undefined && it.deductionsAmount !== null && roundRial(it.deductionsAmount) > 0;
    const itemizedTotalDed = wIns + pTax + explicitOtherDed;
    if (hasStoredTotalDed && roundRial(it.deductionsAmount!) !== itemizedTotalDed) {
      itemDiscrepancyMessages.push(
        `${employeeName} (${employeeCode}): جمع کل کسورات ذخیره‌شده (${roundRial(it.deductionsAmount!).toLocaleString('en-US')}) با جمع اجزای کسورات (${itemizedTotalDed.toLocaleString('en-US')} = بیمه ۷٪ + مالیات + بیمه تکمیلی/جریمه) برابر نیست.`
      );
    }

    if (hasStoredGross && itemBalanceDiff !== 0) {
      itemDiscrepancyMessages.push(
        `${employeeName} (${employeeCode}): اختلاف ${itemBalanceDiff.toLocaleString('en-US')} ریال بین ناخالص ذخیره‌شده (${itemGross.toLocaleString('en-US')}) و جمع خالص+بیمه+مالیات+سایر کسورات (${itemCreditExclEmp23.toLocaleString('en-US')})`
      );
    }

    employeeLines.push({
      payrollItemId: it.id,
      employeeId: empInfo?.id || rawEmpId,
      employeeCode,
      employeeName,
      departmentId: empInfo?.departmentId || null,
      departmentName: empInfo?.departmentName || null,
      grossSalary: itemGross,
      employerInsurance23: emp23,
      workerInsurance7: wIns,
      payrollTax: pTax,
      otherDeductions: explicitOtherDed,
      netPayable: net,
      itemBalanceDiff: hasStoredGross ? itemBalanceDiff : -itemCreditExclEmp23,
    });

    grossTotal += itemGross;
    employerInsurance23 += emp23;
    workerInsurance7 += wIns;
    payrollTax += pTax;
    otherDeductions += explicitOtherDed;
    netPayable += net;
  }

  const totalEmployerCost = grossTotal + employerInsurance23;
  const totalDebit = grossTotal + employerInsurance23 + insuranceOnlyReceivableTotal;
  const totalCredit = netPayable + workerInsurance7 + employerInsurance23 + payrollTax + otherDeductions + insuranceOnlyReceivableTotal;
  const balanceDiff = totalDebit - totalCredit;
  const hasAnyLineDiff = employeeLines.some((l) => l.itemBalanceDiff !== 0) || itemDiscrepancyMessages.length > 0;
  const isBalanced = totalDebit > 0 && balanceDiff === 0 && !hasAnyLineDiff;

  const blockReasons: string[] = [];
  if (!isFinalized) {
    blockReasons.push(`لیست حقوق در وضعیت «${status}» است؛ فقط لیست ثبت/نهایی‌شده مجاز به انتقال به دفترکل است.`);
  }
  if (items.length === 0) {
    blockReasons.push('هیچ ردیف پرسنلی برای این ماه حقوق یافت نشد.');
  }
  if ((balanceDiff !== 0 || hasAnyLineDiff) && items.length > 0) {
    blockReasons.push(
      `عدم تطابق اجزای ذخیره‌شده لیست حقوق (اختلاف کل ${balanceDiff.toLocaleString('en-US')} ریال)؛ سیستم کسورات یا ناخالص را حدس نمی‌زند. ابتدا در ماژول حقوق اصلاح کنید: ${itemDiscrepancyMessages.slice(0, 3).join(' | ')}`
    );
  }

  return {
    payrollPeriodId: payrollPeriod.id,
    periodId: payrollPeriod.periodId,
    title: payrollPeriod.title || `حقوق ${payrollPeriod.year || ''}/${payrollPeriod.month || ''}`,
    month: Number(payrollPeriod.month || 0),
    year: Number(payrollPeriod.year || 0),
    status,
    isFinalized,
    employeeCount: items.length,
    grossTotal,
    employerInsurance23,
    workerInsurance7,
    payrollTax,
    otherDeductions,
    netPayable,
    insuranceOnlyReceivableTotal,
    totalEmployerCost,
    totalDebit,
    totalCredit,
    balanceDiff,
    isBalanced,
    blockReasons,
    employeeLines,
  };
}

export type PayrollSettlementCategory =
  | 'salary'
  | 'advance'
  | 'loan'
  | 'final_settlement'
  | 'eidi'
  | 'years_benefit'
  | 'leave'
  | 'tax'
  | 'insurance';

export const PAYROLL_SETTLEMENT_CATEGORY_LABELS_FA: Record<PayrollSettlementCategory, string> = {
  salary: 'پرداخت حقوق ماهانه',
  advance: 'مساعده پرسنل',
  loan: 'وام پرسنلی',
  final_settlement: 'تسویه نهایی پرسنل',
  eidi: 'عیدی و پاداش',
  years_benefit: 'سنوات خدمت',
  leave: 'بازخرید مرخصی',
  tax: 'پرداخت مالیات حقوق',
  insurance: 'پرداخت حق بیمه تامین اجتماعی',
};

export interface AccPayrollSettlementLink {
  id: string;
  branchId: string;
  periodId: string;
  payrollPeriodId: string;
  payrollMonth: number;
  payrollYear: number;
  employeeCode?: string | null;
  employeeName?: string | null;
  treasuryPaymentId?: string | null;
  treasuryPaymentNo?: string | null;
  settlementCategory: PayrollSettlementCategory;
  amountRial: number;
  paymentDate: string;
  journalVoucherId?: string | null;
  journalVoucherNo?: string | null;
  status: 'linked' | 'unmatched' | 'reversed';
  sourceKey: string;
  notes?: string | null;
  createdBy: string;
  createdAt: string;
}

// ============================================================================
// 3. UNIFIED INVENTORY LEDGER & VALUATION
// ============================================================================

export type InventoryValuationMethod = 'weighted_average' | 'fifo' | 'standard_cost';

export type InventoryMovementType =
  | 'opening_balance'
  | 'purchase_receipt'
  | 'purchase_return'
  | 'sale_issue'
  | 'sale_return'
  | 'warehouse_transfer_out'
  | 'warehouse_transfer_in'
  | 'production_consumption'
  | 'production_receipt'
  | 'waste_disposal'
  | 'stock_count_shortage'
  | 'stock_count_overage'
  | 'internal_consumption';

export const INVENTORY_MOVEMENT_LABELS_FA: Record<InventoryMovementType, string> = {
  opening_balance: 'موجودی اول دوره',
  purchase_receipt: 'رسید خرید',
  purchase_return: 'برگشت از خرید',
  sale_issue: 'خروج فروش',
  sale_return: 'برگشت از فروش',
  warehouse_transfer_out: 'انتقال انبار (خروج)',
  warehouse_transfer_in: 'انتقال انبار (ورود)',
  production_consumption: 'مصرف تولید',
  production_receipt: 'رسید محصول تولیدشده',
  waste_disposal: 'ضایعات غیرقابل استفاده',
  stock_count_shortage: 'کسری انبارگردانی',
  stock_count_overage: 'اضافه انبارگردانی',
  internal_consumption: 'خروج مصرف داخلی',
};

export interface AccInventorySettings {
  id: string;
  branchId: string;
  periodId: string;
  valuationMethod: InventoryValuationMethod;
  isApproved: boolean;
  posWarehouseId?: string | null;
  allowNegativeStock?: boolean;
  autoPostCogsOnPos?: boolean;
  productionGlMode?: 'per_order' | 'daily_batch' | 'monthly_batch';
  productionCostAllocationBasis?: 'qty' | 'weight' | 'material_cost';
  autoUpdateCatalogPriceOnPurchase?: boolean;
  cogsAccountId: string | null;
  inventoryRawAccountId: string | null;
  inventoryFinishedAccountId: string | null;
  wipAccountId: string | null;
  wasteLossAccountId: string | null;
  shrinkageAccountId: string | null;
  overageAccountId: string | null;
  purchaseFreightAccountId?: string | null;
  purchaseDiscountAccountId?: string | null;
  goodsInTransitAccountId?: string | null;
  productionLaborAppliedAccountId?: string | null;
  productionOverheadAppliedAccountId?: string | null;
  byproductAccountId?: string | null;
  valuationLockedAt?: string | null;
  notes?: string | null;
  approvedBy?: string | null;
  approvedAt?: string | null;
  updatedAt: string;
}

export interface AccInventoryMovement {
  id: string;
  movementNo: string;
  branchId: string;
  periodId: string;
  movementType: InventoryMovementType;
  itemKind: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  warehouseId: string;
  warehouseName: string;
  counterpartWarehouseId?: string | null;
  qtyDelta: number; // positive = in, negative = out
  unit: string;
  enteredUnit?: string | null;
  enteredQty?: number | null;
  conversionFactor: number;
  unitCostRial: number;
  totalCostRial: number;
  fifoAllocations?: Array<{
    layerId: string;
    sourceDocNo: string;
    effectiveDate: string;
    allocatedQty: number;
    unitCostRial: number;
    totalCostRial: number;
  }>;
  negativeOverrideReason?: string | null;
  negativeOverrideBy?: string | null;
  effectiveDate: string;
  sourceType: string;
  sourceId: string;
  sourceKey: string;
  status: 'draft' | 'posted' | 'reversed';
  reversedByMovementId?: string | null;
  journalVoucherId?: string | null;
  journalVoucherNo?: string | null;
  reason?: string | null;
  createdBy: string;
  approvedBy?: string | null;
  createdAt: string;
}

export interface InventoryBalanceRow {
  itemKind: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  warehouseId: string;
  warehouseName: string;
  unit: string;
  openingQty: number;
  inQty: number;
  outQty: number;
  endingQty: number;
  weightedAvgUnitCostRial: number;
  endingValueRial: number;
  movementCount: number;
  lastMovementDate: string | null;
  isNegative: boolean;
}

// ============================================================================
// 4. WASTE, SURPLUS & PRODUCTION RETURNS (5-Way Separation)
// ============================================================================

export type WasteSurplusCategory =
  | 'eod_surplus'
  | 'return_to_production'
  | 'workshop_waste'
  | 'customer_return_waste'
  | 'production_shortage'
  | 'accidental_production_waste';

export const WASTE_SURPLUS_CATEGORY_LABELS_FA: Record<WasteSurplusCategory, string> = {
  eod_surplus: 'محصول اضافه پایان روز',
  return_to_production: 'برگشت محصول به تولید',
  workshop_waste: 'ضایعات کارگاه',
  customer_return_waste: 'ضایعات ناشی از برگشتی مشتری',
  production_shortage: 'کسری تولید',
  accidental_production_waste: 'ضایعات اتفاقی حین تولید',
};

export type WasteSurplusDisposition =
  | 'restock_usable'
  | 'dispose_sellable_waste'
  | 'dispose_waste'
  | 'convert_to_product'
  | 'shortage_writeoff';

export const WASTE_SURPLUS_DISPOSITION_LABELS_FA: Record<WasteSurplusDisposition, string> = {
  restock_usable: 'بازگشت قابل‌استفاده به انبار (بدون زیان)',
  dispose_sellable_waste: 'حذف به صورت ضایعات با قابلیت فروش (تبدیل با ضریب استاندارد)',
  dispose_waste: 'حذف به صورت ضایعات بدون فروش (هزینه ضایعات)',
  convert_to_product: 'تبدیل به محصول دیگر (انتقال بین انبارها)',
  shortage_writeoff: 'ثبت کسری تولید (سند کسری)',
};

export interface AccWasteSurplusEntry {
  id: string;
  docNo: string;
  branchId: string;
  periodId: string;
  category: WasteSurplusCategory;
  disposition: WasteSurplusDisposition;
  itemKind: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  warehouseId: string;
  qty: number;
  unit: string;
  effectiveDate: string;
  shiftName?: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  reason: string;
  valuationMethod: InventoryValuationMethod;
  unitCostRial: number;
  totalValueRial: number;
  /** فیلدهای تبدیل/انتقال (برای ضایعات با قابلیت فروش و تبدیل به محصول دیگر) */
  targetItemKind?: 'item' | 'product' | null;
  targetItemId?: string | null;
  targetItemCode?: string | null;
  targetItemName?: string | null;
  targetWarehouseId?: string | null;
  targetQty?: number | null;
  targetUnit?: string | null;
  conversionFactor?: number | null;
  targetUnitCostRial?: number | null;
  transferInMovementId?: string | null;
  status: 'pending_approval' | 'approved' | 'rejected' | 'reversed';
  sourceKey: string;
  inventoryMovementId?: string | null;
  journalVoucherId?: string | null;
  journalVoucherNo?: string | null;
  reversedBy?: string | null;
  reversedAt?: string | null;
  reversalReason?: string | null;
  reversalJournalVoucherId?: string | null;
  reversalJournalVoucherNo?: string | null;
  recordedBy: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  createdAt: string;
}

export interface WasteSaleInvoiceLine {
  lineId: string;
  itemKind: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  unit: string;
  qty: number;
  unitPriceRial: number;
  lineDiscountRial: number;
  lineGrossRial: number;
  lineNetRial: number;
  vatRatePercent: number;
  vatAmountRial: number;
  lineTotalRial: number;
  unitCogsRial: number;
  lineCogsRial: number;
  inventoryMovementId?: string | null;
}

export interface WasteSaleInvoice {
  id: string;
  invoiceNo: string;
  branchId: string;
  periodId: string;
  saleDate: string;
  customerId?: string | null;
  customerName: string;
  customerPhone?: string | null;
  warehouseId: string;
  warehouseName: string;
  paymentMethod: 'cash' | 'pos' | 'bank_transfer' | 'credit';
  lines: WasteSaleInvoiceLine[];
  grossTotalRial: number;
  discountTotalRial: number;
  netBeforeVatRial: number;
  vatTotalRial: number;
  payableTotalRial: number;
  totalCogsRial: number;
  grossProfitRial: number;
  status: 'finalized' | 'reversed';
  journalVoucherId?: string | null;
  journalVoucherNo?: string | null;
  reversalVoucherId?: string | null;
  reversalVoucherNo?: string | null;
  reversalReason?: string | null;
  reversedBy?: string | null;
  reversedAt?: string | null;
  notes?: string | null;
  createdBy: string;
  createdAt: string;
}

// ============================================================================
// 5. FAST POS INVOICES, MIXED PAYMENTS & SHIFTS
// ============================================================================

export type PosSaleMode = 'unit' | 'package' | 'weight';
export type PosPaymentMethod = 'cash' | 'pos' | 'bank_transfer' | 'cheque' | 'credit';
export type PosInvoiceStatus = 'suspended' | 'finalized' | 'partially_returned' | 'voided' | 'returned';

export interface PosInvoiceLine {
  lineId: string;
  productId: string;
  productCode: string;
  productName: string;
  categoryId?: string;
  categoryName?: string;
  barcode?: string;
  saleMode: PosSaleMode;
  qty: number; // units / packages / kg depending on saleMode
  baseStockQty: number; // exact stock deduction in base product unit
  unit: string;
  unitPrice: number; // Rial per saleMode unit
  packagingCost: number; // Rial
  lineGross: number;
  lineDiscount: number; // line-level discount only
  invoiceDiscountShare?: number; // proportionally allocated share of header invoice discount
  allocatedInvoiceDiscount?: number;
  totalLineDiscount?: number;
  vatStatus: VatItemStatus;
  vatRatePercent: number | null;
  taxableBase: number;
  exemptBase: number;
  vatAmount: number;
  lineNet: number;
  unitCogsRial: number;
  lineCogsRial: number;
  returnedQty?: number; // tracked for partial returns
  note?: string;
}

export interface PosPaymentEntry {
  paymentId: string;
  method: PosPaymentMethod;
  amountRial: number;
  cashDrawerId?: string;
  posTerminalId?: string;
  posTerminalName?: string;
  posTrackingNo?: string;
  bankAccountId?: string;
  bankTransferRef?: string;
  chequeNo?: string;
  chequeSayadNo?: string;
  chequeDueDate?: string;
  chequeBankName?: string;
  chequeDrawerName?: string;
  note?: string;
}

export type PosInvoiceSourceSystem = 'erp_pos' | 'sepidar' | 'online_store';

export interface PosInvoiceRecord {
  id: string;
  invoiceNo: string;
  branchId: string;
  periodId: string;
  shiftId?: string | null;
  status: PosInvoiceStatus;
  sourceSystem?: PosInvoiceSourceSystem;
  sourceLabel?: string;
  externalSourceId?: string | null;
  externalSourceCode?: string | null;
  linkedTreasuryReceiptId?: string | null;
  linkedTreasuryReceiptNo?: string | null;
  warehouseExitPosted?: boolean;
  warehouseExitMovementIds?: string[];
  isReturnDoc?: boolean;
  saleDate: string;
  saleTime: string;
  isWalkIn: boolean;
  customerId?: string | null;
  customerCode?: string | null;
  customerName: string;
  customerPhone?: string | null;
  cashierId?: string | null;
  cashierName: string;
  warehouseId: string;
  lines: PosInvoiceLine[];
  lineCount?: number; // populated when fetched with summaryOnly=true
  isSummary?: boolean; // true when heavy JSONB payloads (lines, returnedQtyMap, childReturnIds) were omitted
  payments: PosPaymentEntry[];
  grossTotal: number;
  invoiceDiscountRial?: number;
  discountTotal: number;
  taxableTotal: number;
  exemptTotal: number;
  vatTotal: number;
  netTotal: number;
  paidTotal: number; // non-credit immediate settlements (cash + pos + bank + cheque)
  cashReceivedRial: number;
  changeDueRial: number;
  creditBalanceRial: number;
  totalCogsRial: number;
  vatRateSnapshot: number | null;
  originalInvoiceId?: string | null;
  parentInvoiceId?: string | null;
  returnType?: 'full' | 'partial' | null;
  returnedQtyMap?: Record<string, number>;
  childReturnIds?: string[];
  reason?: string | null;
  notes?: string | null;
  saleVoucherId?: string | null;
  saleVoucherNo?: string | null;
  cogsVoucherId?: string | null;
  cogsVoucherNo?: string | null;
  receiptVoucherId?: string | null;
  receiptVoucherNo?: string | null;
  sourceKey: string;
  idempotencyKey?: string | null;
  history: Array<{ action: string; actor: string; at: string; reason?: string }>;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface PosShiftCashPayout {
  id: string;
  amountRial: number;
  reason: string;
  recipientName?: string | null;
  payoutDate?: string;
  createdBy?: string;
  createdAt?: string;
  at?: string;
  actor?: string;
}

export interface PosShiftRecord {
  id: string;
  shiftNo: string;
  branchId: string;
  periodId: string;
  cashierId: string;
  cashierName: string;
  cashDrawerId: string;
  cashDrawerName: string;
  shiftDate: string;
  openedAt: string;
  closedAt?: string | null;
  openingCashRial: number;
  openingSource?: 'previous_shift' | 'period_opening' | 'manual' | 'carry_forward';
  previousShiftId?: string | null;
  closingCashCarryForwardRial?: number | null;
  cashSalesRial: number;
  posSalesRial: number;
  bankSalesRial: number;
  chequeSalesRial: number;
  creditSalesRial: number;
  returnsCashRial: number;
  cashPayoutsRial?: number;
  payouts?: PosShiftCashPayout[];
  expectedCashRial: number;
  countedCashRial?: number | null;
  handedOverCashRial?: number | null;
  discrepancyRial?: number | null;
  status: 'open' | 'closed';
  notes?: string | null;
  openedBy: string;
  closedBy?: string | null;
}

export interface PosQuickItemConfig {
  id: string;
  branchId: string;
  productId: string;
  sortOrder: number;
  isPinned: boolean;
  updatedBy: string;
  updatedAt: string;
}

// ============================================================================
// 6. SAMAN REFERENCE COA
// ============================================================================

export interface SamanCoaReferenceEntry {
  id: string;
  branchId: string;
  installationId: string;
  sourceTable: 'gorooh' | 'kol' | 'moin' | 'tafsili' | 'Accounts';
  goroohCode: string;
  kolCode: string;
  moinCode: string;
  tafsiliCode: string;
  title: string;
  parentCode?: string | null;
  isActive?: boolean;
  sourceName?: string | null;
  importBatchId?: string | null;
  extraInfo?: string | Record<string, unknown> | null;
  syncedAt: string;
  mappingStatus?: 'mapped' | 'unmapped';
  mappedErpAccountId?: string | null;
  mappedErpAccountCode?: string | null;
  mappedErpAccountTitle?: string | null;
}

// ============================================================================
// 7. DETAILED PAYROLL GL VOUCHERS, PURCHASE VAT & RECONCILIATION REVIEWS
// ============================================================================

export interface AccPayrollGlVoucherLink {
  id: string;
  branchId: string;
  periodId: string;
  payrollPeriodId: string;
  payrollYear: number;
  payrollMonth: number;
  payrollTitle?: string;
  voucherDate: string;
  journalVoucherId: string;
  journalVoucherNo: string;
  status: 'posted' | 'reversed';
  employeeCount: number;
  totalGrossRial: number;
  totalEmployerInsuranceRial: number;
  totalWorkerInsuranceRial: number;
  totalTaxRial: number;
  totalOtherDeductionsRial: number;
  totalNetPayableRial: number;
  reversalVoucherId?: string | null;
  reversalVoucherNo?: string | null;
  reversalReason?: string | null;
  reversedBy?: string | null;
  reversedAt?: string | null;
  createdBy: string;
  createdAt: string;
}

export interface AccPurchaseVatRecord {
  id: string;
  branchId: string;
  periodId: string;
  purchaseDocId: string;
  purchaseDocNo: string;
  supplierName: string;
  docDate: string;
  taxableBaseRial: number;
  exemptBaseRial: number;
  vatRatePercent: number;
  vatAmountRial: number;
  isCreditable: boolean;
  creditableVatRial: number;
  nonCreditableVatRial: number;
  journalVoucherId?: string | null;
  journalVoucherNo?: string | null;
  notes?: string | null;
  createdBy: string;
  createdAt: string;
}

export type ReconciliationCheckStatus = 'matched' | 'mismatch' | 'incomplete_data' | 'not_comparable';
export type ReconciliationReviewStatus = 'open' | 'investigating' | 'resolved';

export interface ReconciliationReviewRecord {
  id: string;
  branchId: string;
  periodId: string;
  checkKey: string;
  reviewStatus: ReconciliationReviewStatus;
  note?: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface ReconciliationReviewAuditEntry {
  id: string;
  branchId: string;
  periodId: string;
  checkKey: string;
  beforeStatus: string;
  afterStatus: string;
  note?: string | null;
  actorName: string;
  createdAt: string;
}

// ============================================================================
// 8. DAILY PROVISIONAL COGS LEDGER & MONTHLY ACTUAL COGS CLOSEOUT
// ============================================================================

export type DailyCogsStatus = 'provisional' | 'finalized' | 'reversed';

export interface DailyCogsLedgerEntry {
  id: string;
  branchId: string;
  periodId: string;
  jalaliYear: number;
  jalaliMonth: number;
  effectiveDate: string;
  sourceType: 'pos_sale' | 'pos_return' | 'waste_sale' | 'inventory_issue';
  sourceDocId: string;
  sourceDocNo: string;
  sourceMovementId?: string | null;
  itemKind: 'item' | 'product';
  itemId: string;
  itemCode: string;
  itemName: string;
  parentItemId?: string | null;
  unit: string;
  qty: number;
  provisionalUnitCostRial: number;
  provisionalTotalCogsRial: number;
  finalUnitCostRial?: number | null;
  finalTotalCogsRial?: number | null;
  adjustmentDeltaRial: number;
  costingStatus: DailyCogsStatus;
  legacyDailyVoucherId?: string | null;
  legacyDailyVoucherNo?: string | null;
  monthlyCloseId?: string | null;
  monthlyCloseVoucherId?: string | null;
  monthlyCloseVoucherNo?: string | null;
  consumedSubItemsJson?: Array<{
    subItemId: string;
    subItemName: string;
    parentItemId?: string | null;
    qty: number;
    unitCostRial: number;
    totalCostRial: number;
  }>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type MaterialVarianceDisposition =
  | 'pending_review'
  | 'normal_production_variance'
  | 'waste_or_spoilage'
  | 'shortage_or_unrecorded';

export interface MonthlySubItemConsumptionRow {
  itemId: string;
  itemCode: string;
  itemName: string;
  parentItemId: string | null;
  parentItemName: string | null;
  unit: string;
  openingQty: number;
  openingValueRial: number;
  purchaseAndInQty: number;
  purchaseAndInValueRial: number;
  otherOutAndReturnQty: number;
  otherOutAndReturnValueRial: number;
  closingActualQty: number;
  closingBookQty: number;
  stockCountVarianceQty: number;
  actualConsumptionQty: number;
  weightedAvgUnitCostRial: number;
  actualConsumptionValueRial: number;
}

export interface MonthlyParentVarianceRow {
  parentItemId: string;
  parentItemCode: string;
  parentItemName: string;
  unit: string;
  subItemCount: number;
  openingQty: number;
  purchaseAndInQty: number;
  closingActualQty: number;
  actualConsumptionQty: number;
  theoreticalFormulaQty: number;
  varianceQty: number;
  weightedAvgUnitCostRial: number;
  theoreticalCostRial: number;
  actualCostRial: number;
  varianceCostRial: number;
  varianceClassification: MaterialVarianceDisposition;
  reviewNote?: string;
}

export interface MonthlyCogsCloseoutRecord {
  id: string;
  closeNo: string;
  branchId: string;
  periodId: string;
  jalaliYear: number;
  jalaliMonth: number;
  monthLabel: string;
  openingAuditId?: string | null;
  closingAuditId?: string | null;
  status: 'finalized' | 'reversed';
  totalProvisionalCogsRial: number;
  totalFinalStandardCogsRial: number;
  totalVarianceCogsRial: number;
  totalFinalCogsRial: number;
  legacyAlreadyPostedCogsRial: number;
  netPostedMonthlyGlRial: number;
  adjustedDailyRecordCount: number;
  consolidatedVoucherId?: string | null;
  consolidatedVoucherNo?: string | null;
  reversalVoucherId?: string | null;
  reversalVoucherNo?: string | null;
  reversalReason?: string | null;
  subItemBreakdown: MonthlySubItemConsumptionRow[];
  parentVarianceBreakdown: MonthlyParentVarianceRow[];
  notes?: string | null;
  closedBy: string;
  closedAt: string;
  reversedBy?: string | null;
  reversedAt?: string | null;
}

export interface SamanPurchaseDraftRow {
  stagingId: number;
  sourceKey: string;
  installationId: string;
  branchId: string;
  periodId: string;
  sanadCode: string;
  radifSerial: string;
  purchaseDateJalali: string;
  samanTafsiliId: string;
  samanCode: string;
  samanName: string;
  samanUnit: string;
  samanQty: number;
  samanUnitPriceRial: number;
  samanTotalAmountRial: number;
  supplierSamanCode?: string | null;
  supplierName?: string | null;
  mappedErpItemId?: string | null;
  mappedErpItemName?: string | null;
  mappedErpItemUnit?: string | null;
  mappedParentItemId?: string | null;
  mappedParentItemName?: string | null;
  conversionFactor: number;
  convertedErpQty: number;
  convertedErpUnitCostRial: number;
  alreadyImported: boolean;
  importedPurchaseDocNo?: string | null;
  importedPurchaseId?: string | null;
}


