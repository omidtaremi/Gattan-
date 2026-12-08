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

// ============================================================================
// 2. REAL PAYROLL ACCRUAL BREAKDOWN (From Actual PayrollPeriod & PayrollItem)
// ============================================================================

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
  otherDeductions: number;       // سایر کسورات (بیمه تکمیلی، جریمه تاخیر، کسورات)
  netPayable: number;            // خالص پرداختنی به پرسنل (`payableAmount`)
  totalEmployerCost: number;     // کل هزینه کارفرما = grossTotal + employerInsurance23
  totalDebit: number;            // grossTotal + employerInsurance23
  totalCredit: number;           // netPayable + workerInsurance7 + employerInsurance23 + payrollTax + otherDeductions
  balanceDiff: number;           // totalDebit - totalCredit (must be 0 for clean posting)
  isBalanced: boolean;
  blockReasons: string[];
}

/**
 * Extracts exact double-entry accrual components directly from real `PayrollPeriod` and `PayrollItem[]`.
 * - Employee 7% insurance (`workerInsurance7`), `payrollTax`, and `otherDeductions` are deducted from `grossSalary`.
 * - Employer 23% insurance (`employerInsurance23`) is an ADDITIONAL employer expense + liability (never mixed with 7% worker share).
 * - Only finalized periods (`status === 'ثبت شده' || status === 'بسته شده'`) are eligible for GL posting.
 */
export function computeRealPayrollAccrualSummary(
  payrollPeriod: PayrollPeriod,
  items: PayrollItem[]
): RealPayrollPeriodSummary {
  const status = String(payrollPeriod.status || 'پیش‌نویس');
  const isFinalized = status === 'ثبت شده' || status === 'بسته شده';

  let grossTotal = 0;
  let employerInsurance23 = 0;
  let workerInsurance7 = 0;
  let payrollTax = 0;
  let otherDeductions = 0;
  let netPayable = 0;

  for (const it of items) {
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
    const explicitOtherDed = Math.max(
      0,
      roundRial(
        (it.deductionsAmount || 0) +
          (it.supplementaryInsurance || 0) +
          (it.delayFineDeduction || 0)
      )
    );

    // Derive gross strictly from stored grossSalary; if absent on legacy item, reconcile explicitly from components
    const storedGross = it.grossSalary !== undefined && it.grossSalary !== null ? roundRial(it.grossSalary) : 0;
    const itemGross = storedGross > 0 ? storedGross : net + wIns + pTax + explicitOtherDed;
    // Exact residual check so we never silently invent numbers:
    const impliedOther = Math.max(0, itemGross - net - wIns - pTax);
    const effectiveOther = explicitOtherDed > 0 ? explicitOtherDed : impliedOther;

    grossTotal += itemGross;
    employerInsurance23 += emp23;
    workerInsurance7 += wIns;
    payrollTax += pTax;
    otherDeductions += effectiveOther;
    netPayable += net;
  }

  const totalDebit = grossTotal + employerInsurance23;
  const totalCredit = netPayable + workerInsurance7 + employerInsurance23 + payrollTax + otherDeductions;
  const balanceDiff = totalDebit - totalCredit;
  const isBalanced = totalDebit > 0 && balanceDiff === 0;

  const blockReasons: string[] = [];
  if (!isFinalized) {
    blockReasons.push(`لیست حقوق در وضعیت «${status}» است؛ فقط لیست ثبت/نهایی‌شده مجاز به انتقال به دفترکل است.`);
  }
  if (items.length === 0) {
    blockReasons.push('هیچ ردیف پرسنلی برای این ماه حقوق یافت نشد.');
  }
  if (!isBalanced && items.length > 0) {
    blockReasons.push(
      `عدم توازن اجزای لیست حقوق (بدهکار ${totalDebit} ≠ بستانکار ${totalCredit}، اختلاف ${balanceDiff} ریال)؛ پیش از ثبت، کسورات و ناخالص لیست حقوق را بازبینی کنید.`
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
    totalEmployerCost: totalDebit,
    totalDebit,
    totalCredit,
    balanceDiff,
    isBalanced,
    blockReasons,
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

export type InventoryValuationMethod = 'weighted_average' | 'standard_cost';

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
  cogsAccountId: string | null;
  inventoryRawAccountId: string | null;
  inventoryFinishedAccountId: string | null;
  wipAccountId: string | null;
  wasteLossAccountId: string | null;
  shrinkageAccountId: string | null;
  overageAccountId: string | null;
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
  conversionFactor: number;
  unitCostRial: number;
  totalCostRial: number;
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
  | 'production_shortage';

export const WASTE_SURPLUS_CATEGORY_LABELS_FA: Record<WasteSurplusCategory, string> = {
  eod_surplus: 'محصول اضافه پایان روز',
  return_to_production: 'برگشت محصول به تولید',
  workshop_waste: 'ضایعات کارگاه',
  customer_return_waste: 'ضایعات ناشی از برگشتی مشتری',
  production_shortage: 'کسری تولید',
};

export interface AccWasteSurplusEntry {
  id: string;
  docNo: string;
  branchId: string;
  periodId: string;
  category: WasteSurplusCategory;
  disposition: 'restock_usable' | 'dispose_waste' | 'shortage_writeoff';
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
  status: 'pending_approval' | 'approved' | 'rejected' | 'reversed';
  sourceKey: string;
  inventoryMovementId?: string | null;
  journalVoucherId?: string | null;
  journalVoucherNo?: string | null;
  recordedBy: string;
  approvedBy?: string | null;
  approvedAt?: string | null;
  createdAt: string;
}

// ============================================================================
// 5. FAST POS INVOICES, MIXED PAYMENTS & SHIFTS
// ============================================================================

export type PosSaleMode = 'unit' | 'package' | 'weight';
export type PosPaymentMethod = 'cash' | 'pos' | 'bank_transfer' | 'cheque' | 'credit';
export type PosInvoiceStatus = 'suspended' | 'finalized' | 'voided' | 'returned';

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
  lineDiscount: number;
  vatStatus: VatItemStatus;
  vatRatePercent: number | null;
  taxableBase: number;
  exemptBase: number;
  vatAmount: number;
  lineNet: number;
  unitCogsRial: number;
  lineCogsRial: number;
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
  note?: string;
}

export interface PosInvoiceRecord {
  id: string;
  invoiceNo: string;
  branchId: string;
  periodId: string;
  shiftId?: string | null;
  status: PosInvoiceStatus;
  saleDate: string;
  saleTime: string;
  isWalkIn: boolean;
  customerId?: string | null;
  customerCode?: string | null;
  customerName: string;
  cashierId?: string | null;
  cashierName: string;
  warehouseId: string;
  lines: PosInvoiceLine[];
  payments: PosPaymentEntry[];
  grossTotal: number;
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
  reason?: string | null;
  notes?: string | null;
  saleVoucherId?: string | null;
  saleVoucherNo?: string | null;
  cogsVoucherId?: string | null;
  cogsVoucherNo?: string | null;
  receiptVoucherId?: string | null;
  receiptVoucherNo?: string | null;
  sourceKey: string;
  history: Array<{ action: string; actor: string; at: string; reason?: string }>;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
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
  cashSalesRial: number;
  posSalesRial: number;
  bankSalesRial: number;
  chequeSalesRial: number;
  creditSalesRial: number;
  returnsCashRial: number;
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
  sourceTable: 'kol' | 'moin' | 'tafsili' | 'Accounts';
  goroohCode: string;
  kolCode: string;
  moinCode: string;
  tafsiliCode: string;
  title: string;
  parentCode?: string | null;
  syncedAt: string;
}
