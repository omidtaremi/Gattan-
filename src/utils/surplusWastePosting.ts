/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Pure domain utilities for End-of-Day Surplus & Returned Production Waste:
 * - Unit-safe barcode value conversion
 * - Product -> Category -> Department resolution matching DailyDepartmentOrdersTab
 * - Zero-double-counting waste totals computation (workshopWasteQty + returnedWasteQty)
 * - Atomic supervisor approval posting into db.dailyDepartmentOrders
 */

import type {
  AppDatabase,
  DailyDepartmentOrder,
  DailyDepartmentOrderItem,
  DailyDepartmentOrderOverallStatus,
  DailyDepartmentReturnedWasteEntry,
  DailyDepartmentTrackingRecord,
  DailyProductionDeptStatus,
  Department,
  EndOfDaySurplusRecord,
  Product,
  ProductCategory,
} from '../types';
import type { ParsedBarcodeResult } from './barcodeParser';
import { getTodayJalali, toEnglishDigits, toPersianDigits } from './persianUtils';
import { nextSimpleId } from './simpleId';

export const UNASSIGNED_DEPT_ID = 'unassigned';
export const UNASSIGNED_DEPT_NAME = 'دپارتمان تعیین‌نشده';

export function roundSurplusQty(value: number, decimals = 3): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(Math.max(0, value) * factor) / factor;
}

export function normalizeJalaliDateStr(dateStr?: string): string {
  if (!dateStr) return '';
  const en = toEnglishDigits(String(dateStr)).trim();
  const parts = en
    .split(/[\/\-]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 3) {
    return `${parts[0].padStart(4, '0')}/${parts[1].padStart(2, '0')}/${parts[2].padStart(2, '0')}`;
  }
  return en;
}

export function getNowJalaliTimestampStr(): string {
  const today = getTodayJalali();
  const time = new Date().toLocaleTimeString('fa-IR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${today} - ${toEnglishDigits(time)}`;
}

export function isKilogramUnit(unit?: string): boolean {
  const u = (unit || '').trim().toLowerCase();
  return (
    u === 'کیلو' ||
    u === 'کیلوگرم' ||
    u === 'کيلو' ||
    u === 'کيلوگرم' ||
    u === 'kg' ||
    u === 'ک.گ' ||
    u.includes('کیلو') ||
    u.includes('کيلو')
  );
}

export function isGramUnit(unit?: string): boolean {
  const u = (unit || '').trim().toLowerCase();
  if (isKilogramUnit(u)) return false;
  return u === 'گرم' || u === 'g' || u === 'gr' || u === 'gram' || u.includes('گرم');
}

export function isWeightBasedUnit(unit?: string): boolean {
  return isKilogramUnit(unit) || isGramUnit(unit);
}

export interface ConvertedBarcodeQuantity {
  suggestedQty: number;
  unit: string;
  extractedBarcodeValue?: number;
  extractedLabel: string;
  conversionNote?: string;
  warning?: string;
}

/**
 * Converts parsed barcode values (weighted / count / simple) to the product's base unit
 * with clear feedback whenever unit conversion or unit mismatch occurs.
 */
export function resolveBarcodeQuantityForProduct(
  parsed: ParsedBarcodeResult,
  product: Product
): ConvertedBarcodeQuantity {
  const baseUnit = (product.unit || 'عدد').trim() || 'عدد';

  if (parsed.type === 'weighted') {
    const grams = Number(parsed.extractedWeightGram) || 0;
    const kg =
      typeof parsed.extractedWeightKg === 'number' && parsed.extractedWeightKg > 0
        ? parsed.extractedWeightKg
        : roundSurplusQty(grams / 1000, 3);

    const extractedLabel =
      grams >= 1000
        ? `${toPersianDigits(kg)} کیلوگرم (${toPersianDigits(grams)} گرم)`
        : `${toPersianDigits(grams)} گرم (${toPersianDigits(kg)} کیلوگرم)`;

    if (isKilogramUnit(baseUnit)) {
      return {
        suggestedQty: roundSurplusQty(kg, 3),
        unit: baseUnit,
        extractedBarcodeValue: kg,
        extractedLabel,
        conversionNote: `وزن استخراج‌شده از بارکد (${extractedLabel}) به واحد پایه «${baseUnit}» تبدیل شد.`,
      };
    }

    if (isGramUnit(baseUnit)) {
      return {
        suggestedQty: roundSurplusQty(grams, 2),
        unit: baseUnit,
        extractedBarcodeValue: grams,
        extractedLabel,
        conversionNote: `وزن استخراج‌شده از بارکد (${extractedLabel}) بر حسب واحد پایه «${baseUnit}» تنظیم شد.`,
      };
    }

    // Product base unit is count-based (e.g. عدد / بسته) while barcode is weighted
    if (product.weight && product.weight > 0 && grams > 0) {
      const estCount = roundSurplusQty(grams / product.weight, 2);
      return {
        suggestedQty: estCount > 0 ? estCount : 1,
        unit: baseUnit,
        extractedBarcodeValue: grams,
        extractedLabel,
        warning: `بارکد وزنی است (${extractedLabel}) ولی واحد پایه این محصول «${baseUnit}» است. بر اساس وزن اسمی محصول (${toPersianDigits(product.weight)} گرم) معادل ${toPersianDigits(estCount)} ${baseUnit} برآورد شد؛ لطفاً مقدار واقعی را بررسی و در صورت نیاز اصلاح کنید.`,
      };
    }

    return {
      suggestedQty: kg > 0 ? kg : 1,
      unit: baseUnit,
      extractedBarcodeValue: grams,
      extractedLabel,
      warning: `بارکد وزنی است (${extractedLabel}) ولی واحد پایه این محصول «${baseUnit}» است. لطفاً مقدار واقعی برگشتی را بر حسب «${baseUnit}» وارد و تأیید کنید.`,
    };
  }

  if (parsed.type === 'count') {
    const count = Number(parsed.extractedCount) || 1;
    const extractedLabel = `${toPersianDigits(count)} عدد/بسته`;
    if (isWeightBasedUnit(baseUnit)) {
      return {
        suggestedQty: count,
        unit: baseUnit,
        extractedBarcodeValue: count,
        extractedLabel,
        warning: `بارکد تعدادی است (${extractedLabel}) ولی واحد پایه محصول «${baseUnit}» است. لطفاً مقدار واقعی برگشتی به واحد «${baseUnit}» را اصلاح و تأیید کنید.`,
      };
    }
    return {
      suggestedQty: count,
      unit: baseUnit,
      extractedBarcodeValue: count,
      extractedLabel,
      conversionNote: `تعداد درج‌شده در بارکد (${extractedLabel}) خوانده شد؛ در صورت تفاوت می‌توانید مقدار واقعی برگشتی را اصلاح کنید.`,
    };
  }

  // Static / simple barcode
  return {
    suggestedQty: 1,
    unit: baseUnit,
    extractedBarcodeValue: undefined,
    extractedLabel: 'بارکد ثابت کالا',
  };
}

/**
 * Resolves a product's department via Product.categoryId -> ProductCategory.departmentId -> Department.
 * Mirrors DailyDepartmentOrdersTab so returned waste always lands in the exact same department.
 */
export function resolveProductDepartmentForSurplus(
  product: Product | undefined,
  categories: ProductCategory[],
  departments: Department[],
  activePeriodId: string
): { departmentId: string; departmentName: string } {
  const periodCats = (categories || []).filter(
    (c) => c && (!c.periodId || c.periodId === activePeriodId)
  );
  const periodDepts = (departments || []).filter(
    (d) => d && (!d.periodId || d.periodId === activePeriodId)
  );

  if (product?.categoryId) {
    const cat = periodCats.find((c) => c.id === product.categoryId);
    if (cat?.departmentId) {
      const dept = periodDepts.find((d) => d.id === cat.departmentId);
      if (dept) {
        return { departmentId: dept.id, departmentName: dept.name };
      }
    }
  }

  return {
    departmentId: UNASSIGNED_DEPT_ID,
    departmentName: UNASSIGNED_DEPT_NAME,
  };
}

export interface DepartmentWasteTotals {
  workshopWasteQty: number;
  returnedWasteQty: number;
  totalWasteQty: number;
  uniqueReturnedEntries: DailyDepartmentReturnedWasteEntry[];
}

/**
 * Single authoritative waste totals calculator for a department tracking record.
 * Guarantees zero double-counting between workshop waste and returned surplus waste.
 */
export function computeDepartmentWasteTotals(
  tr?: DailyDepartmentTrackingRecord
): DepartmentWasteTotals {
  if (!tr) {
    return {
      workshopWasteQty: 0,
      returnedWasteQty: 0,
      totalWasteQty: 0,
      uniqueReturnedEntries: [],
    };
  }

  // Deduplicate returnedWasteEntries by surplusRecordId
  const seen = new Set<string>();
  const uniqueReturnedEntries: DailyDepartmentReturnedWasteEntry[] = [];
  for (const entry of tr.returnedWasteEntries || []) {
    if (!entry || !entry.surplusRecordId || seen.has(entry.surplusRecordId)) continue;
    seen.add(entry.surplusRecordId);
    uniqueReturnedEntries.push(entry);
  }

  const returnedWasteQty = roundSurplusQty(
    uniqueReturnedEntries.reduce((sum, e) => sum + (Number(e.qty) || 0), 0),
    3
  );

  let workshopWasteQty: number;
  if (typeof tr.workshopWasteQty === 'number' && Number.isFinite(tr.workshopWasteQty)) {
    workshopWasteQty = roundSurplusQty(Math.max(0, tr.workshopWasteQty), 3);
  } else {
    // Legacy record compatibility: derive workshop waste without double-counting returned entries
    const legacyWaste = Math.max(0, Number(tr.wasteQty) || 0);
    workshopWasteQty = roundSurplusQty(Math.max(0, legacyWaste - returnedWasteQty), 3);
  }

  const totalWasteQty = roundSurplusQty(workshopWasteQty + returnedWasteQty, 3);

  return {
    workshopWasteQty,
    returnedWasteQty,
    totalWasteQty,
    uniqueReturnedEntries,
  };
}

/**
 * Returns total returned surplus waste quantity attributed to a specific daily order line.
 */
export function getLineReturnedWasteEntries(
  tr: DailyDepartmentTrackingRecord | undefined,
  lineId: string,
  productId: string
): DailyDepartmentReturnedWasteEntry[] {
  if (!tr?.returnedWasteEntries?.length) return [];
  const { uniqueReturnedEntries } = computeDepartmentWasteTotals(tr);
  return uniqueReturnedEntries.filter((e) =>
    e.lineId ? e.lineId === lineId : e.productId === productId
  );
}

function deriveOverallStatusInternal(
  items: DailyDepartmentOrderItem[],
  departmentTracking: Record<string, DailyDepartmentTrackingRecord>,
  currentStatus?: DailyDepartmentOrderOverallStatus
): DailyDepartmentOrderOverallStatus {
  if (currentStatus === 'cancelled') return 'cancelled';
  const deptIds = Array.from(
    new Set((items || []).map((it) => it.departmentId || UNASSIGNED_DEPT_ID))
  );
  if (deptIds.length === 0) return 'pending';

  const statuses: DailyProductionDeptStatus[] = deptIds.map(
    (deptId) => departmentTracking?.[deptId]?.status || 'pending'
  );

  if (statuses.every((s) => s === 'completed')) return 'completed';
  if (statuses.some((s) => s === 'stopped')) return 'stopped';
  if (statuses.some((s) => s === 'in_production' || s === 'completed')) return 'in_production';
  return 'pending';
}

function generateNextDailyOrderNumber(
  existingOrders: DailyDepartmentOrder[],
  dateStr: string
): string {
  const normDate = normalizeJalaliDateStr(dateStr);
  const compact = normDate.replace(/\//g, '');
  const sameDayCount = existingOrders.filter(
    (o) => normalizeJalaliDateStr(o.date) === normDate
  ).length;
  let seq = sameDayCount + 1;
  let candidate = `DPO-${compact}-${String(seq).padStart(2, '0')}`;
  const usedNumbers = new Set(existingOrders.map((o) => o.orderNumber));
  while (usedNumbers.has(candidate)) {
    seq += 1;
    candidate = `DPO-${compact}-${String(seq).padStart(2, '0')}`;
  }
  return candidate;
}

export interface PostSurplusApprovalParams {
  db: AppDatabase;
  recordId: string;
  approvedQty: number;
  approvalNote?: string;
  approvedBy: string;
  activePeriodId: string;
}

export interface PostSurplusApprovalResult {
  success: boolean;
  alreadyPosted?: boolean;
  error?: string;
  updatedSurplusRecords: EndOfDaySurplusRecord[];
  updatedDailyOrders: DailyDepartmentOrder[];
  linkedOrderId?: string;
  linkedOrderNumber?: string;
  linkedLineId?: string;
  createdNewDailyOrder?: boolean;
}

/**
 * Atomically approves a pending EndOfDaySurplusRecord and posts its approved quantity
 * as Returned Production Waste to the matching productionDate & departmentId in
 * db.dailyDepartmentOrders, with strict idempotency and zero double-counting.
 */
export function postApprovedSurplusToDailyOrders(
  params: PostSurplusApprovalParams
): PostSurplusApprovalResult {
  const { db, recordId, approvedBy, activePeriodId } = params;
  const approvedQty = roundSurplusQty(Number(params.approvedQty) || 0, 3);
  const approvalNote = (params.approvalNote || '').trim() || undefined;

  const surplusList = [...(db.endOfDaySurplusRecords || [])];
  const dailyOrders = [...(db.dailyDepartmentOrders || [])];

  const recIndex = surplusList.findIndex((r) => r.id === recordId);
  if (recIndex === -1) {
    return {
      success: false,
      error: 'رکورد مازاد انتخاب‌شده یافت نشد.',
      updatedSurplusRecords: surplusList,
      updatedDailyOrders: dailyOrders,
    };
  }

  const record = surplusList[recIndex];
  if (record.status === 'approved') {
    return {
      success: false,
      alreadyPosted: true,
      error: 'این رکورد قبلاً تأیید و در ضایعات تولید ثبت شده است و امکان ثبت مجدد ندارد.',
      updatedSurplusRecords: surplusList,
      updatedDailyOrders: dailyOrders,
      linkedOrderId: record.linkedDailyOrderId,
      linkedOrderNumber: record.linkedDailyOrderNumber,
      linkedLineId: record.linkedDailyOrderLineId,
    };
  }

  if (approvedQty <= 0) {
    return {
      success: false,
      error: 'مقدار نهایی تأییدشده باید بزرگ‌تر از صفر باشد.',
      updatedSurplusRecords: surplusList,
      updatedDailyOrders: dailyOrders,
    };
  }

  // Secondary safety check: verify this surplusRecordId is not already embedded in ANY daily order
  for (const existingOrder of dailyOrders) {
    if (!existingOrder?.departmentTracking) continue;
    for (const tr of Object.values(existingOrder.departmentTracking)) {
      if (tr?.returnedWasteEntries?.some((e) => e.surplusRecordId === record.id)) {
        return {
          success: false,
          alreadyPosted: true,
          error: `این رکورد قبلاً در سفارش روزانه «${existingOrder.orderNumber}» به عنوان ضایعات برگشتی ثبت شده است.`,
          updatedSurplusRecords: surplusList,
          updatedDailyOrders: dailyOrders,
          linkedOrderId: existingOrder.id,
          linkedOrderNumber: existingOrder.orderNumber,
        };
      }
    }
  }

  const targetDate = normalizeJalaliDateStr(record.productionDate) || getTodayJalali();
  const targetPeriodId = record.periodId || activePeriodId;
  const targetDeptId = record.departmentId || UNASSIGNED_DEPT_ID;
  const targetDeptName = record.departmentName || UNASSIGNED_DEPT_NAME;
  const nowIso = new Date().toISOString();
  const nowJalaliTs = getNowJalaliTimestampStr();
  const todayJalali = getTodayJalali();

  // Find best active daily order for targetDate in targetPeriodId
  const sameDateOrders = dailyOrders.filter(
    (o) =>
      o &&
      o.periodId === targetPeriodId &&
      o.status !== 'cancelled' &&
      normalizeJalaliDateStr(o.date) === targetDate
  );

  let targetOrder: DailyDepartmentOrder | undefined =
    sameDateOrders.find((o) =>
      (o.items || []).some(
        (it) =>
          it.productId === record.productId &&
          (it.departmentId || UNASSIGNED_DEPT_ID) === targetDeptId
      )
    ) ||
    sameDateOrders.find((o) =>
      (o.items || []).some((it) => (it.departmentId || UNASSIGNED_DEPT_ID) === targetDeptId)
    ) ||
    sameDateOrders[0];

  let createdNewDailyOrder = false;
  let targetOrderIndex = targetOrder
    ? dailyOrders.findIndex((o) => o.id === targetOrder!.id)
    : -1;

  if (!targetOrder) {
    createdNewDailyOrder = true;
    const newOrderId = nextSimpleId(dailyOrders, 'dailyDepartmentOrders');
    const newOrderNumber = generateNextDailyOrderNumber(
      dailyOrders.filter((o) => o.periodId === targetPeriodId),
      targetDate
    );
    targetOrder = {
      id: newOrderId,
      orderNumber: newOrderNumber,
      periodId: targetPeriodId,
      date: targetDate,
      items: [],
      departmentTracking: {},
      status: 'pending',
      notes: 'ایجادشده خودکار جهت ثبت ضایعات برگشتی مازاد پایان روز',
      createdBy: approvedBy,
      createdAt: nowJalaliTs,
      updatedBy: approvedBy,
      updatedAt: nowJalaliTs,
    };
  }

  // Find existing item line for this product & department, or add a dedicated returned-surplus line
  const nextItems = [...(targetOrder.items || [])];
  let matchedLine = nextItems.find(
    (it) =>
      it.productId === record.productId &&
      (it.departmentId || UNASSIGNED_DEPT_ID) === targetDeptId
  );

  if (!matchedLine) {
    const newLineId = `ddl-ret-${record.id}-${Date.now().toString(36)}`;
    matchedLine = {
      lineId: newLineId,
      productId: record.productId,
      productName: record.productName,
      productCode: record.productCode,
      departmentId: targetDeptId,
      departmentName: targetDeptName,
      requiredQty: 0,
      unit: record.unit,
      productionNotes: 'ضایعات برگشتی مازاد پایان روز',
      isReturnedSurplusLine: true,
    };
    nextItems.push(matchedLine);
  }

  // Build updated departmentTracking with ZERO double-counting
  const prevTracking: DailyDepartmentTrackingRecord = targetOrder.departmentTracking?.[
    targetDeptId
  ] || {
    departmentId: targetDeptId,
    departmentName: targetDeptName,
    status: 'pending',
    producedQty: 0,
    wasteQty: 0,
    workshopWasteQty: 0,
    returnedWasteQty: 0,
    returnedWasteEntries: [],
    itemProgress: {},
    notes: '',
    stopReason: '',
  };

  const prevTotals = computeDepartmentWasteTotals(prevTracking);

  const newEntry: DailyDepartmentReturnedWasteEntry = {
    surplusRecordId: record.id,
    productId: record.productId,
    productName: record.productName,
    lineId: matchedLine.lineId,
    qty: approvedQty,
    unit: record.unit,
    recordedBy: record.recordedBy,
    approvedBy,
    approvedAt: nowJalaliTs,
    note: approvalNote || record.notes,
  };

  const nextReturnedEntries = [...prevTotals.uniqueReturnedEntries, newEntry];
  const nextReturnedWasteQty = roundSurplusQty(
    prevTotals.returnedWasteQty + approvedQty,
    3
  );
  const nextTotalWasteQty = roundSurplusQty(
    prevTotals.workshopWasteQty + nextReturnedWasteQty,
    3
  );

  // NOTE: Do NOT add approvedQty into prevTracking.itemProgress[lineId].wasteQty!
  // itemProgress[lineId].wasteQty represents ONLY workshop waste, while returnedWasteEntries
  // holds returned surplus waste. Combining them in wasteQty = workshopWasteQty + returnedWasteQty
  // guarantees complete separation and zero double-counting.
  const nextDeptTracking: DailyDepartmentTrackingRecord = {
    ...prevTracking,
    departmentId: targetDeptId,
    departmentName: targetDeptName || prevTracking.departmentName,
    workshopWasteQty: prevTotals.workshopWasteQty,
    returnedWasteQty: nextReturnedWasteQty,
    returnedWasteEntries: nextReturnedEntries,
    wasteQty: nextTotalWasteQty,
    updatedBy: approvedBy,
    updatedAt: nowJalaliTs,
  };

  const nextTrackingMap: Record<string, DailyDepartmentTrackingRecord> = {
    ...(targetOrder.departmentTracking || {}),
    [targetDeptId]: nextDeptTracking,
  };

  const updatedOrder: DailyDepartmentOrder = {
    ...targetOrder,
    items: nextItems,
    departmentTracking: nextTrackingMap,
    status: deriveOverallStatusInternal(nextItems, nextTrackingMap, targetOrder.status),
    updatedBy: approvedBy,
    updatedAt: nowJalaliTs,
  };

  if (createdNewDailyOrder || targetOrderIndex === -1) {
    dailyOrders.unshift(updatedOrder);
  } else {
    dailyOrders[targetOrderIndex] = updatedOrder;
  }

  const updatedRecord: EndOfDaySurplusRecord = {
    ...record,
    status: 'approved',
    approvedQty,
    approvalNote,
    approvedBy,
    approvedAt: nowIso,
    approvedDateShamsi: todayJalali,
    linkedDailyOrderId: updatedOrder.id,
    linkedDailyOrderNumber: updatedOrder.orderNumber,
    linkedDailyOrderLineId: matchedLine.lineId,
  };
  surplusList[recIndex] = updatedRecord;

  return {
    success: true,
    updatedSurplusRecords: surplusList,
    updatedDailyOrders: dailyOrders,
    linkedOrderId: updatedOrder.id,
    linkedOrderNumber: updatedOrder.orderNumber,
    linkedLineId: matchedLine.lineId,
    createdNewDailyOrder,
  };
}
