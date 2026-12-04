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
  EndOfDaySurplusPackBreakdownItem,
  EndOfDaySurplusRecord,
  Product,
  ProductCategory,
} from '../types';
import type { ParsedBarcodeResult } from './barcodeParser';
import { getTodayJalali, toEnglishDigits, toPersianDigits } from './persianUtils';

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

/**
 * Normalizes and merges pack breakdowns (e.g., 2-pack x 3 + 2-pack x 1 -> 2-pack x 4).
 */
export function mergePackBreakdowns(
  ...lists: Array<EndOfDaySurplusPackBreakdownItem[] | undefined | null>
): EndOfDaySurplusPackBreakdownItem[] {
  const map = new Map<number, number>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry) continue;
      const packSize = roundSurplusQty(Number(entry.packSize) || 0, 3);
      const packCount = roundSurplusQty(Number(entry.packCount) || 0, 3);
      if (packSize <= 0 || packCount <= 0) continue;
      map.set(packSize, roundSurplusQty((map.get(packSize) || 0) + packCount, 3));
    }
  }
  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([packSize, packCount]) => ({ packSize, packCount }));
}

export function sumPackBreakdownQty(
  breakdown?: EndOfDaySurplusPackBreakdownItem[] | null
): number {
  if (!Array.isArray(breakdown) || breakdown.length === 0) return 0;
  let total = 0;
  for (const item of breakdown) {
    if (!item) continue;
    const size = Number(item.packSize) || 0;
    const count = Number(item.packCount) || 0;
    if (size > 0 && count > 0) {
      total += size * count;
    }
  }
  return roundSurplusQty(total, 3);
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
  const baseUnit = String(product.unit || 'عدد').trim() || 'عدد';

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

    if (product.weight && product.weight > 0 && grams > 0) {
      const estCount = roundSurplusQty(grams / product.weight, 2);
      return {
        suggestedQty: estCount > 0 ? estCount : 1,
        unit: baseUnit,
        extractedBarcodeValue: grams,
        extractedLabel,
        warning: `بارکد وزنی است (${extractedLabel}) ولی واحد پایه این محصول «${baseUnit}» است. بر اساس وزن اسمی محصول (${toPersianDigits(product.weight)} گرم) معادل ${toPersianDigits(estCount)} ${baseUnit} برآورد شد؛ لطفاً مقدار واقعی را بررسی کنید.`,
      };
    }

    return {
      suggestedQty: kg > 0 ? kg : 1,
      unit: baseUnit,
      extractedBarcodeValue: grams,
      extractedLabel,
      warning: `بارکد وزنی است (${extractedLabel}) ولی واحد پایه این محصول «${baseUnit}» است. لطفاً مقدار واقعی برگشتی را بر حسب «${baseUnit}» بررسی کنید.`,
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
        warning: `بارکد تعدادی است (${extractedLabel}) ولی واحد پایه محصول «${baseUnit}» است. لطفاً مقدار واقعی برگشتی به واحد «${baseUnit}» را اصلاح کنید.`,
      };
    }
    return {
      suggestedQty: count,
      unit: baseUnit,
      extractedBarcodeValue: count,
      extractedLabel,
      conversionNote: `تعداد درج‌شده در بارکد (${extractedLabel}) خوانده شد.`,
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
 * Returns total returned surplus waste entries attributed to a specific daily order line.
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

/**
 * Filters out legacy synthetic zero-qty returned-surplus lines from order items.
 */
export function getRealOrderItems(
  items?: DailyDepartmentOrderItem[] | null
): DailyDepartmentOrderItem[] {
  if (!Array.isArray(items)) return [];
  return items.filter(
    (it) => it && !(it.isReturnedSurplusLine && (Number(it.requiredQty) || 0) <= 0)
  );
}

function deriveOverallStatusInternal(
  items: DailyDepartmentOrderItem[],
  departmentTracking: Record<string, DailyDepartmentTrackingRecord>,
  currentStatus?: DailyDepartmentOrderOverallStatus
): DailyDepartmentOrderOverallStatus {
  if (currentStatus === 'cancelled') return 'cancelled';
  const realItems = getRealOrderItems(items);
  const deptIds = Array.from(
    new Set(realItems.map((it) => it.departmentId || UNASSIGNED_DEPT_ID))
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

/**
 * Internal helper: strips a surplusRecordId from returnedWasteEntries and cleans up
 * any legacy isReturnedSurplusLine item (and legacy empty auto-created order) cleanly.
 */
function stripSurplusFromDailyOrders(
  dailyOrders: DailyDepartmentOrder[],
  surplusRecordId: string
): DailyDepartmentOrder[] {
  const result: DailyDepartmentOrder[] = [];

  for (const order of dailyOrders) {
    if (!order) continue;
    let orderTouched = false;

    const prevItems = Array.isArray(order.items) ? order.items : [];
    const nextItems = prevItems.filter((it) => {
      if (
        it?.isReturnedSurplusLine &&
        (it.lineId?.includes(surplusRecordId) || (Number(it.requiredQty) || 0) <= 0)
      ) {
        orderTouched = true;
        return false;
      }
      return true;
    });

    const nextTrackingMap: Record<string, DailyDepartmentTrackingRecord> = {
      ...(order.departmentTracking || {}),
    };

    for (const [deptId, tr] of Object.entries(nextTrackingMap)) {
      if (!tr?.returnedWasteEntries?.length) continue;
      const hasMatch = tr.returnedWasteEntries.some(
        (e) => e && e.surplusRecordId === surplusRecordId
      );
      if (!hasMatch) continue;

      orderTouched = true;
      const filteredEntries = tr.returnedWasteEntries.filter(
        (e) => e && e.surplusRecordId !== surplusRecordId
      );
      const prevTotals = computeDepartmentWasteTotals(tr);
      const nextReturnedQty = roundSurplusQty(
        filteredEntries.reduce((sum, e) => sum + (Number(e.qty) || 0), 0),
        3
      );
      nextTrackingMap[deptId] = {
        ...tr,
        workshopWasteQty: prevTotals.workshopWasteQty,
        returnedWasteEntries: filteredEntries,
        returnedWasteQty: nextReturnedQty,
        wasteQty: roundSurplusQty(prevTotals.workshopWasteQty + nextReturnedQty, 3),
      };
    }

    // Drop legacy phantom auto-created order if it has zero real items left
    const isLegacyAutoPhantom =
      nextItems.length === 0 &&
      (order.notes || '').includes('ایجادشده خودکار جهت ثبت ضایعات برگشتی مازاد');
    if (isLegacyAutoPhantom) {
      continue;
    }

    if (orderTouched) {
      result.push({
        ...order,
        items: nextItems,
        departmentTracking: nextTrackingMap,
        status: deriveOverallStatusInternal(nextItems, nextTrackingMap, order.status),
      });
    } else {
      result.push(order);
    }
  }

  return result;
}

/**
 * Internal helper: attaches an approved surplus record's returnedWasteEntry to an EXISTING
 * non-cancelled DailyDepartmentOrder for that date & department ONLY (never adds zero-qty order lines
 * and never creates phantom empty orders).
 */
function attachSurplusToMatchingDailyOrder(
  dailyOrders: DailyDepartmentOrder[],
  record: EndOfDaySurplusRecord,
  approvedQty: number,
  approvedBy: string,
  approvalNote?: string
): {
  updatedDailyOrders: DailyDepartmentOrder[];
  linkedOrderId?: string;
  linkedOrderNumber?: string;
  linkedLineId?: string;
} {
  const targetDate = normalizeJalaliDateStr(record.productionDate) || getTodayJalali();
  const targetPeriodId = record.periodId;
  const targetDeptId = record.departmentId || UNASSIGNED_DEPT_ID;
  const targetDeptName = record.departmentName || UNASSIGNED_DEPT_NAME;
  const nowJalaliTs = getNowJalaliTimestampStr();

  const orders = [...dailyOrders];

  // Match ONLY an existing active daily order that already has real production items for targetDeptId
  const sameDateOrders = orders.filter(
    (o) =>
      o &&
      (!targetPeriodId || o.periodId === targetPeriodId) &&
      o.status !== 'cancelled' &&
      normalizeJalaliDateStr(o.date) === targetDate &&
      getRealOrderItems(o.items).some(
        (it) => (it.departmentId || UNASSIGNED_DEPT_ID) === targetDeptId
      )
  );

  const targetOrder =
    sameDateOrders.find((o) =>
      getRealOrderItems(o.items).some(
        (it) =>
          it.productId === record.productId &&
          (it.departmentId || UNASSIGNED_DEPT_ID) === targetDeptId
      )
    ) || sameDateOrders[0];

  if (!targetOrder) {
    // No existing daily order for this date/department — do NOT create a phantom order!
    // The approved surplus still shows cleanly in Daily Production Reports via db.endOfDaySurplusRecords.
    return { updatedDailyOrders: orders };
  }

  const targetOrderIndex = orders.findIndex((o) => o.id === targetOrder.id);
  if (targetOrderIndex === -1) {
    return { updatedDailyOrders: orders };
  }

  const realItems = getRealOrderItems(targetOrder.items);
  const matchedRealLine = realItems.find(
    (it) =>
      it.productId === record.productId &&
      (it.departmentId || UNASSIGNED_DEPT_ID) === targetDeptId
  );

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
  const dedupedExisting = prevTotals.uniqueReturnedEntries.filter(
    (e) => e.surplusRecordId !== record.id
  );

  const newEntry: DailyDepartmentReturnedWasteEntry = {
    surplusRecordId: record.id,
    productId: record.productId,
    productName: record.productName,
    lineId: matchedRealLine?.lineId,
    qty: approvedQty,
    unit: record.unit,
    recordedBy: record.recordedBy,
    approvedBy,
    approvedAt: nowJalaliTs,
    note: approvalNote || record.notes,
  };

  const nextReturnedEntries = [...dedupedExisting, newEntry];
  const nextReturnedWasteQty = roundSurplusQty(
    nextReturnedEntries.reduce((s, e) => s + (Number(e.qty) || 0), 0),
    3
  );
  const nextTotalWasteQty = roundSurplusQty(
    prevTotals.workshopWasteQty + nextReturnedWasteQty,
    3
  );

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

  orders[targetOrderIndex] = {
    ...targetOrder,
    departmentTracking: nextTrackingMap,
    updatedBy: approvedBy,
    updatedAt: nowJalaliTs,
  };

  return {
    updatedDailyOrders: orders,
    linkedOrderId: targetOrder.id,
    linkedOrderNumber: targetOrder.orderNumber,
    linkedLineId: matchedRealLine?.lineId,
  };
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
 * Atomically approves a pending EndOfDaySurplusRecord.
 * NEVER creates phantom DailyDepartmentOrders and NEVER inserts zero-qty order lines.
 * Attaches returnedWasteEntries to an existing matching daily order if one exists,
 * and marks the record as approved so it appears in the dedicated Surplus section of Daily Production Reports.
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
      error: 'این رکورد قبلاً تأیید شده است و امکان ثبت مجدد ندارد.',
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

  const nowIso = new Date().toISOString();
  const todayJalali = getTodayJalali();
  const recordWithPeriod: EndOfDaySurplusRecord = {
    ...record,
    periodId: record.periodId || activePeriodId,
  };

  // First ensure no stale returnedWasteEntries exist for this recordId
  const cleanedOrders = stripSurplusFromDailyOrders(dailyOrders, record.id);
  const attachRes = attachSurplusToMatchingDailyOrder(
    cleanedOrders,
    recordWithPeriod,
    approvedQty,
    approvedBy,
    approvalNote
  );

  const updatedRecord: EndOfDaySurplusRecord = {
    ...recordWithPeriod,
    status: 'approved',
    approvedQty,
    approvalNote,
    approvedBy,
    approvedAt: nowIso,
    approvedDateShamsi: todayJalali,
    linkedDailyOrderId: attachRes.linkedOrderId,
    linkedDailyOrderNumber: attachRes.linkedOrderNumber,
    linkedDailyOrderLineId: attachRes.linkedLineId,
  };
  surplusList[recIndex] = updatedRecord;

  return {
    success: true,
    updatedSurplusRecords: surplusList,
    updatedDailyOrders: attachRes.updatedDailyOrders,
    linkedOrderId: attachRes.linkedOrderId,
    linkedOrderNumber: attachRes.linkedOrderNumber,
    linkedLineId: attachRes.linkedLineId,
    createdNewDailyOrder: false,
  };
}

/**
 * Reverts an approved or rejected EndOfDaySurplusRecord back to 'pending_approval',
 * cleanly removing any returnedWasteEntries (and legacy synthetic zero-qty rows) from dailyDepartmentOrders.
 */
export function revertApprovedSurplusRecord(params: {
  db: AppDatabase;
  recordId: string;
  revertedBy: string;
}): {
  success: boolean;
  error?: string;
  updatedSurplusRecords: EndOfDaySurplusRecord[];
  updatedDailyOrders: DailyDepartmentOrder[];
} {
  const { db, recordId, revertedBy } = params;
  const surplusList = [...(db.endOfDaySurplusRecords || [])];
  const dailyOrders = [...(db.dailyDepartmentOrders || [])];

  const idx = surplusList.findIndex((r) => r.id === recordId);
  if (idx === -1) {
    return {
      success: false,
      error: 'رکورد مازاد یافت نشد.',
      updatedSurplusRecords: surplusList,
      updatedDailyOrders: dailyOrders,
    };
  }

  const rec = surplusList[idx];
  const updatedDailyOrders = stripSurplusFromDailyOrders(dailyOrders, rec.id);

  surplusList[idx] = {
    ...rec,
    status: 'pending_approval',
    approvedQty: undefined,
    approvedBy: undefined,
    approvedAt: undefined,
    approvedDateShamsi: undefined,
    linkedDailyOrderId: undefined,
    linkedDailyOrderNumber: undefined,
    linkedDailyOrderLineId: undefined,
    revertedBy,
    revertedAt: new Date().toISOString(),
  };

  return {
    success: true,
    updatedSurplusRecords: surplusList,
    updatedDailyOrders,
  };
}

/**
 * Updates an EndOfDaySurplusRecord (both pending or approved when authorized).
 * If approved, keeps linked daily order waste tracking synchronized.
 */
export function updateSurplusRecordInDb(params: {
  db: AppDatabase;
  recordId: string;
  recordedQty?: number;
  approvedQty?: number;
  packBreakdown?: EndOfDaySurplusPackBreakdownItem[];
  productionDate?: string;
  notes?: string;
  approvalNote?: string;
  actorName: string;
  activePeriodId: string;
}): {
  success: boolean;
  error?: string;
  updatedSurplusRecords: EndOfDaySurplusRecord[];
  updatedDailyOrders: DailyDepartmentOrder[];
} {
  const { db, recordId, actorName, activePeriodId } = params;
  const surplusList = [...(db.endOfDaySurplusRecords || [])];
  let dailyOrders = [...(db.dailyDepartmentOrders || [])];

  const idx = surplusList.findIndex((r) => r.id === recordId);
  if (idx === -1) {
    return {
      success: false,
      error: 'رکورد مازاد یافت نشد.',
      updatedSurplusRecords: surplusList,
      updatedDailyOrders: dailyOrders,
    };
  }

  const prev = surplusList[idx];
  const nextRecordedQty =
    params.recordedQty !== undefined
      ? roundSurplusQty(Number(params.recordedQty) || 0, 3)
      : prev.recordedQty;

  if (nextRecordedQty <= 0) {
    return {
      success: false,
      error: 'مقدار ثبت‌شده باید بزرگ‌تر از صفر باشد.',
      updatedSurplusRecords: surplusList,
      updatedDailyOrders: dailyOrders,
    };
  }

  const nextProductionDate =
    params.productionDate !== undefined
      ? normalizeJalaliDateStr(params.productionDate) || prev.productionDate
      : prev.productionDate;

  const nextPackBreakdown =
    params.packBreakdown !== undefined
      ? mergePackBreakdowns(params.packBreakdown)
      : prev.packBreakdown;

  const nextNotes =
    params.notes !== undefined ? params.notes.trim() || undefined : prev.notes;

  const nextApprovalNote =
    params.approvalNote !== undefined
      ? params.approvalNote.trim() || undefined
      : prev.approvalNote;

  let nextApprovedQty = prev.approvedQty;
  let linkedOrderId = prev.linkedDailyOrderId;
  let linkedOrderNumber = prev.linkedDailyOrderNumber;
  let linkedLineId = prev.linkedDailyOrderLineId;

  if (prev.status === 'approved') {
    nextApprovedQty =
      params.approvedQty !== undefined
        ? roundSurplusQty(Number(params.approvedQty) || 0, 3)
        : nextRecordedQty;

    if (!nextApprovedQty || nextApprovedQty <= 0) {
      return {
        success: false,
        error: 'مقدار نهایی تأییدشده باید بزرگ‌تر از صفر باشد.',
        updatedSurplusRecords: surplusList,
        updatedDailyOrders: dailyOrders,
      };
    }

    // Re-sync dailyOrders returnedWasteEntries cleanly
    dailyOrders = stripSurplusFromDailyOrders(dailyOrders, prev.id);
    const reattached = attachSurplusToMatchingDailyOrder(
      dailyOrders,
      {
        ...prev,
        periodId: prev.periodId || activePeriodId,
        productionDate: nextProductionDate,
        notes: nextNotes,
      },
      nextApprovedQty,
      prev.approvedBy || actorName,
      nextApprovalNote
    );
    dailyOrders = reattached.updatedDailyOrders;
    linkedOrderId = reattached.linkedOrderId;
    linkedOrderNumber = reattached.linkedOrderNumber;
    linkedLineId = reattached.linkedLineId;
  }

  surplusList[idx] = {
    ...prev,
    productionDate: nextProductionDate,
    recordedQty: nextRecordedQty,
    approvedQty: nextApprovedQty,
    packBreakdown:
      nextPackBreakdown && nextPackBreakdown.length > 0 ? nextPackBreakdown : undefined,
    notes: nextNotes,
    approvalNote: nextApprovalNote,
    linkedDailyOrderId: linkedOrderId,
    linkedDailyOrderNumber: linkedOrderNumber,
    linkedDailyOrderLineId: linkedLineId,
  };

  return {
    success: true,
    updatedSurplusRecords: surplusList,
    updatedDailyOrders: dailyOrders,
  };
}

/**
 * Deletes an EndOfDaySurplusRecord and cleans up any linked returnedWasteEntries or legacy
 * synthetic zero-qty order lines from db.dailyDepartmentOrders.
 */
export function deleteSurplusRecordInDb(params: {
  db: AppDatabase;
  recordId: string;
}): {
  success: boolean;
  deletedRecord?: EndOfDaySurplusRecord;
  updatedSurplusRecords: EndOfDaySurplusRecord[];
  updatedDailyOrders: DailyDepartmentOrder[];
} {
  const { db, recordId } = params;
  const surplusList = [...(db.endOfDaySurplusRecords || [])];
  const dailyOrders = [...(db.dailyDepartmentOrders || [])];

  const rec = surplusList.find((r) => r.id === recordId);
  if (!rec) {
    return {
      success: false,
      updatedSurplusRecords: surplusList,
      updatedDailyOrders: dailyOrders,
    };
  }

  const updatedDailyOrders = stripSurplusFromDailyOrders(dailyOrders, rec.id);
  const updatedSurplusRecords = surplusList.filter((r) => r.id !== rec.id);

  return {
    success: true,
    deletedRecord: rec,
    updatedSurplusRecords,
    updatedDailyOrders,
  };
}

export interface AggregatedSurplusProductRow {
  productId: string;
  productName: string;
  productCode?: string;
  departmentId: string;
  departmentName: string;
  unit: string;
  totalQty: number;
  recordsCount: number;
}

export interface AggregatedSurplusDeptGroup {
  departmentId: string;
  departmentName: string;
  products: AggregatedSurplusProductRow[];
  qtyByUnit: Record<string, number>;
  totalRecords: number;
}

/**
 * Aggregates approved EndOfDaySurplusRecords for Daily Production Reports & Prints
 * (grouped by department and product, summing quantities cleanly without pack breakdown).
 */
export function computeApprovedSurplusByDepartment(params: {
  records?: EndOfDaySurplusRecord[] | null;
  periodId: string;
  date?: string;
  departmentId?: string;
}): {
  groups: AggregatedSurplusDeptGroup[];
  totalItemsCount: number;
  totalQtyByUnit: Record<string, number>;
} {
  const { records, periodId, date, departmentId } = params;
  const normDate = date ? normalizeJalaliDateStr(date) : '';
  const safeRecords = Array.isArray(records) ? records : [];

  const deptMap = new Map<
    string,
    {
      departmentId: string;
      departmentName: string;
      productMap: Map<string, AggregatedSurplusProductRow>;
      qtyByUnit: Record<string, number>;
      totalRecords: number;
    }
  >();

  const totalQtyByUnit: Record<string, number> = {};
  let totalItemsCount = 0;

  for (const r of safeRecords) {
    if (!r || r.status !== 'approved') continue;
    if (r.periodId && r.periodId !== periodId) continue;
    if (normDate && normalizeJalaliDateStr(r.productionDate) !== normDate) continue;
    const dId = r.departmentId || UNASSIGNED_DEPT_ID;
    if (departmentId && departmentId !== 'all' && dId !== departmentId) continue;

    const dName = r.departmentName || UNASSIGNED_DEPT_NAME;
    const qty = roundSurplusQty(Number(r.approvedQty ?? r.recordedQty) || 0, 3);
    if (qty <= 0) continue;
    const unit = String(r.unit || 'عدد').trim() || 'عدد';

    let dept = deptMap.get(dId);
    if (!dept) {
      dept = {
        departmentId: dId,
        departmentName: dName,
        productMap: new Map(),
        qtyByUnit: {},
        totalRecords: 0,
      };
      deptMap.set(dId, dept);
    }

    dept.totalRecords += 1;
    dept.qtyByUnit[unit] = roundSurplusQty((dept.qtyByUnit[unit] || 0) + qty, 3);
    totalQtyByUnit[unit] = roundSurplusQty((totalQtyByUnit[unit] || 0) + qty, 3);
    totalItemsCount += 1;

    const prodKey = `${r.productId}::${unit}`;
    const existingProd = dept.productMap.get(prodKey);
    if (existingProd) {
      existingProd.totalQty = roundSurplusQty(existingProd.totalQty + qty, 3);
      existingProd.recordsCount += 1;
    } else {
      dept.productMap.set(prodKey, {
        productId: r.productId,
        productName: r.productName,
        productCode: r.productCode,
        departmentId: dId,
        departmentName: dName,
        unit,
        totalQty: qty,
        recordsCount: 1,
      });
    }
  }

  const groups: AggregatedSurplusDeptGroup[] = Array.from(deptMap.values())
    .map((d) => ({
      departmentId: d.departmentId,
      departmentName: d.departmentName,
      products: Array.from(d.productMap.values()).sort((a, b) =>
        (a.productName || '').localeCompare(b.productName || '', 'fa')
      ),
      qtyByUnit: d.qtyByUnit,
      totalRecords: d.totalRecords,
    }))
    .sort((a, b) => (a.departmentName || '').localeCompare(b.departmentName || '', 'fa'));

  return { groups, totalItemsCount, totalQtyByUnit };
}

