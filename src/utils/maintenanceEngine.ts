/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AppDatabase,
  MaintenanceAsset,
  MaintenanceAssetStatus,
  MaintenanceCriticality,
  MaintenanceCostType,
  MaintenancePartMovement,
  MaintenancePmCadence,
  MaintenancePmPlan,
  MaintenancePurchaseRequest,
  MaintenancePurchaseRequestStatus,
  MaintenancePurchaseSource,
  MaintenanceRequest,
  MaintenanceRequestStatus,
  MaintenanceSparePart,
  MaintenanceUrgency,
  MaintenanceWorkOrder,
  MaintenanceWorkOrderSource,
  MaintenanceWorkOrderStatus,
} from '../types';
import {
  getJalaliDaysDifference,
  getTodayJalali,
  jalaliToDayNumber,
  normalizeJalaliDate,
  toEnglishDigits,
} from './persianUtils';
import { createSimpleIdGenerator } from './simpleId';

// ============================================================================
// Persian Labels & Metadata Maps
// ============================================================================

export const CRITICALITY_LABELS: Record<MaintenanceCriticality, string> = {
  A: 'A — بحرانی',
  B: 'B — مهم',
  C: 'C — عادی',
};

export const ASSET_STATUS_LABELS: Record<MaintenanceAssetStatus, string> = {
  healthy: 'سالم',
  needs_check: 'نیازمند بررسی',
  in_repair: 'در حال تعمیر',
  out_of_service: 'از کار افتاده',
};

export const URGENCY_LABELS: Record<MaintenanceUrgency, string> = {
  critical: 'بحرانی (توقف تولید/فروش)',
  urgent: 'فوری',
  normal: 'معمولی',
};

export const URGENCY_RANK: Record<MaintenanceUrgency, number> = {
  critical: 0,
  urgent: 1,
  normal: 2,
};

export const REQUEST_STATUS_LABELS: Record<MaintenanceRequestStatus, string> = {
  new: 'ثبت‌شده',
  converted: 'تبدیل به دستور کار',
  resolved: 'برطرف‌شده',
  rejected: 'رد شده',
};

export const WO_SOURCE_LABELS: Record<MaintenanceWorkOrderSource, string> = {
  breakdown: 'خرابی',
  pm: 'نگهداری پیشگیرانه (PM)',
  inspection: 'بازدید / بهسازی',
};

export const WO_STATUS_LABELS: Record<MaintenanceWorkOrderStatus, string> = {
  open: 'ثبت‌شده',
  reviewing: 'در حال بررسی',
  waiting_parts: 'منتظر قطعه',
  in_progress: 'در حال انجام',
  awaiting_approval: 'در انتظار تأیید بخش',
  closed: 'بسته‌شده',
  cancelled: 'لغوشده',
};

export const PM_CADENCE_LABELS: Record<MaintenancePmCadence, string> = {
  daily: 'روزانه',
  weekly: 'هفتگی',
  monthly: 'ماهانه',
  quarterly: 'فصلی',
  yearly: 'سالانه',
};

export const PM_CADENCE_DAYS: Record<MaintenancePmCadence, number> = {
  daily: 1,
  weekly: 7,
  monthly: 30,
  quarterly: 90,
  yearly: 365,
};

export const PART_MOVEMENT_LABELS: Record<MaintenancePartMovement['type'], string> = {
  opening: 'موجودی افتتاحیه دوره',
  purchase: 'خرید / ورود به انبار',
  work_order: 'مصرف در دستور کار',
  adjustment_in: 'تعدیل افزایشی',
  adjustment_out: 'تعدیل کاهشی',
};

export const PURCHASE_SOURCE_LABELS: Record<MaintenancePurchaseSource, string> = {
  petty_cash: 'تنخواه فنی‌کار',
  personal_reimbursement: 'پرداخت شخصی فنی‌کار (جهت تسویه)',
  company_procurement: 'خرید تدارکات شرکت',
};

export const PURCHASE_STATUS_LABELS: Record<MaintenancePurchaseRequestStatus, string> = {
  requested: 'درخواست‌شده',
  pending_manager_approval: 'در انتظار تأیید مدیر (عبور از سقف اضطراری)',
  purchased: 'خریداری‌شده',
  pending_accounting: 'در صف بررسی مالی حسابداری',
  accounting_approved: 'تأیید‌شده توسط حسابداری',
  rejected: 'برگشت‌خورده / نیازمند اصلاح',
  settled: 'تسویه‌شده / شارژ تنخواه',
  approved: 'تأیید‌شده',
  ordered: 'سفارش‌داده‌شده',
  received: 'تحویل‌گرفته‌شده',
  cancelled: 'لغوشده',
};

export const COST_TYPE_LABELS: Record<MaintenanceCostType, string> = {
  expense: 'هزینه جاری تعمیرات',
  capital: 'بهسازی / افزایش ارزش دارایی ثابت',
};

/**
 * Default emergency direct purchase limit (20,000,000 Rials = 2,000,000 Tomans).
 * Any direct technician purchase exceeding this amount routes to `pending_manager_approval`
 * unless explicitly pre-approved by a manager/admin.
 */
export const DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL = 20_000_000;

// ============================================================================
// Pure Period Filter Helper (strictly periodId-scoped)
// ============================================================================

export function getPeriodMaintenanceSlice(db: AppDatabase, periodId: string) {
  const pid = String(periodId || '');
  const filterByPeriod = <T extends { periodId?: string }>(arr?: T[]): T[] =>
    (Array.isArray(arr) ? arr : []).filter((r) => r && String(r.periodId || '') === pid);

  return {
    categories: filterByPeriod(db.maintenanceAssetCategories),
    assets: filterByPeriod(db.maintenanceAssets),
    requests: filterByPeriod(db.maintenanceRequests),
    workOrders: filterByPeriod(db.maintenanceWorkOrders),
    pmPlans: filterByPeriod(db.maintenancePmPlans),
    spareParts: filterByPeriod(db.maintenanceSpareParts),
    partMovements: filterByPeriod(db.maintenancePartMovements),
    vendors: filterByPeriod(db.maintenanceVendors),
    purchaseRequests: filterByPeriod(db.maintenancePurchaseRequests),
    departments: filterByPeriod(db.departments),
    personnel: filterByPeriod(db.personnel),
  };
}

// ============================================================================
// QR Code Payload Helpers
// ============================================================================

export function buildAssetQrPayload(asset: Pick<MaintenanceAsset, 'assetCode' | 'id' | 'qrPayload'>): string {
  if (asset.qrPayload && asset.qrPayload.trim()) return asset.qrPayload.trim();
  return `gatan:asset:${(asset.assetCode || asset.id).trim()}`;
}

export function buildAssetQrScanUrl(
  asset: Pick<MaintenanceAsset, 'assetCode' | 'id' | 'qrPayload'>,
  origin?: string
): string {
  const baseOrigin =
    origin || (typeof window !== 'undefined' ? window.location.origin : '');
  const code = encodeURIComponent((asset.assetCode || asset.id).trim());
  return baseOrigin ? `${baseOrigin}/?tab=maintenance&maintenanceAsset=${code}` : `/?tab=maintenance&maintenanceAsset=${code}`;
}

export function parseAssetCodeFromQrOrQuery(input: string): string {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (raw.startsWith('gatan:asset:')) {
    return raw.slice('gatan:asset:'.length).trim();
  }
  try {
    if (raw.includes('maintenanceAsset=')) {
      const url = new URL(raw, 'https://local.invalid');
      const param = url.searchParams.get('maintenanceAsset') || url.searchParams.get('asset');
      if (param) return param.trim();
    }
  } catch {
    // ignore malformed URL
  }
  return raw;
}

// ============================================================================
// Warranty Check
// ============================================================================

export interface WarrantyStatus {
  hasWarranty: boolean;
  isActive: boolean;
  warrantyEndDate?: string;
  remainingDays: number;
}

export function checkAssetWarranty(
  asset: Pick<MaintenanceAsset, 'warrantyEndDate'> | undefined | null,
  todayJalali?: string
): WarrantyStatus {
  if (!asset?.warrantyEndDate) {
    return { hasWarranty: false, isActive: false, remainingDays: 0 };
  }
  const normalizedEnd = normalizeJalaliDate(toEnglishDigits(asset.warrantyEndDate));
  if (!normalizedEnd) {
    return { hasWarranty: false, isActive: false, remainingDays: 0 };
  }
  const today = normalizeJalaliDate(toEnglishDigits(todayJalali || getTodayJalali()));
  const remainingDays = getJalaliDaysDifference(normalizedEnd, today);
  return {
    hasWarranty: true,
    isActive: remainingDays >= 0,
    warrantyEndDate: normalizedEnd,
    remainingDays,
  };
}

// ============================================================================
// Jalali PM Date Math & Due Status
// ============================================================================

export function addDaysToJalali(jalaliDate: string, days: number): string {
  const clean = normalizeJalaliDate(toEnglishDigits(jalaliDate));
  const parts = clean.split('/').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) return clean || getTodayJalali();

  let [jy, jm, jd] = parts;
  let remaining = Math.round(days);

  const isLeap = (y: number) => {
    const mod = ((y + 38) * 31) % 128;
    return mod < 31;
  };
  const monthDays = (y: number, m: number) => {
    if (m <= 6) return 31;
    if (m <= 11) return 30;
    return isLeap(y) ? 30 : 29;
  };

  while (remaining > 0) {
    const md = monthDays(jy, jm);
    if (jd + remaining <= md) {
      jd += remaining;
      remaining = 0;
    } else {
      remaining -= md - jd + 1;
      jd = 1;
      jm += 1;
      if (jm > 12) {
        jm = 1;
        jy += 1;
      }
    }
  }
  while (remaining < 0) {
    if (jd + remaining >= 1) {
      jd += remaining;
      remaining = 0;
    } else {
      remaining += jd;
      jm -= 1;
      if (jm < 1) {
        jm = 12;
        jy -= 1;
      }
      jd = monthDays(jy, jm);
    }
  }
  return `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
}

export function advanceJalaliByCadence(jalaliDate: string, cadence: MaintenancePmCadence): string {
  const clean = normalizeJalaliDate(toEnglishDigits(jalaliDate)) || getTodayJalali();
  const parts = clean.split('/').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => isNaN(n))) {
    return addDaysToJalali(clean, PM_CADENCE_DAYS[cadence]);
  }
  let [jy, jm, jd] = parts;
  if (cadence === 'daily') return addDaysToJalali(clean, 1);
  if (cadence === 'weekly') return addDaysToJalali(clean, 7);
  if (cadence === 'monthly') {
    jm += 1;
    if (jm > 12) {
      jm = 1;
      jy += 1;
    }
    const maxD = jm <= 6 ? 31 : jm <= 11 ? 30 : 29;
    if (jd > maxD) jd = maxD;
    return `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
  }
  if (cadence === 'quarterly') {
    jm += 3;
    while (jm > 12) {
      jm -= 12;
      jy += 1;
    }
    const maxD = jm <= 6 ? 31 : jm <= 11 ? 30 : 29;
    if (jd > maxD) jd = maxD;
    return `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
  }
  jy += 1;
  if (jm === 12 && jd === 30) jd = 29;
  return `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
}

export type PmDueState = 'overdue' | 'due_soon' | 'upcoming';

export function getPmDueState(
  plan: Pick<MaintenancePmPlan, 'nextDueDate' | 'isActive'>,
  todayJalali?: string,
  dueSoonDays = 3
): { state: PmDueState; daysUntilDue: number } {
  const today = normalizeJalaliDate(toEnglishDigits(todayJalali || getTodayJalali()));
  const due = normalizeJalaliDate(toEnglishDigits(plan.nextDueDate || today));
  const daysUntilDue = getJalaliDaysDifference(due, today);
  if (daysUntilDue < 0) return { state: 'overdue', daysUntilDue };
  if (daysUntilDue <= dueSoonDays) return { state: 'due_soon', daysUntilDue };
  return { state: 'upcoming', daysUntilDue };
}

export function buildPmCycleKey(plan: Pick<MaintenancePmPlan, 'id' | 'nextDueDate' | 'cadence'>): string {
  const due = normalizeJalaliDate(toEnglishDigits(plan.nextDueDate || getTodayJalali()));
  return `${plan.id}::${plan.cadence}::${due}`;
}

export function hasExistingPmWorkOrder(
  workOrders: MaintenanceWorkOrder[],
  plan: MaintenancePmPlan
): MaintenanceWorkOrder | undefined {
  const cycleKey = buildPmCycleKey(plan);
  return workOrders.find(
    (wo) =>
      wo.periodId === plan.periodId &&
      wo.source === 'pm' &&
      wo.status !== 'cancelled' &&
      wo.pmPlanId === plan.id &&
      (wo.pmCycleKey === cycleKey ||
        (wo.status !== 'closed' && normalizeJalaliDate(wo.scheduledDate) === normalizeJalaliDate(plan.nextDueDate)))
  );
}

// ============================================================================
// Duration & Cost Calculation
// ============================================================================

export function calculateMinutesBetween(startIso?: string, endIso?: string): number {
  if (!startIso || !endIso) return 0;
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (isNaN(s) || isNaN(e) || e <= s) return 0;
  return Math.round((e - s) / 60000);
}

export function computeWorkOrderTotals(wo: {
  consumedParts?: Array<{ totalCost?: number }>;
  laborCost?: number;
  vendorCost?: number;
}) {
  const partsCost = Math.round(
    (wo.consumedParts || []).reduce((sum, p) => sum + Number(p.totalCost || 0), 0)
  );
  const laborCost = Math.max(0, Math.round(Number(wo.laborCost || 0)));
  const vendorCost = Math.max(0, Math.round(Number(wo.vendorCost || 0)));
  const totalCost = partsCost + laborCost + vendorCost;
  return { partsCost, laborCost, vendorCost, totalCost };
}

// ============================================================================
// Spare Parts Stock & Weighted Average Cost Engine
// ============================================================================

export function computeSparePartStockFromMovements(
  movements: MaintenancePartMovement[],
  sparePartId: string,
  periodId: string
): number {
  const relevant = movements.filter(
    (m) => m.periodId === periodId && m.sparePartId === sparePartId
  );
  const raw = relevant.reduce((sum, m) => {
    const qty = Math.max(0, Number(m.quantity || 0));
    if (m.type === 'opening' || m.type === 'purchase' || m.type === 'adjustment_in') {
      return sum + qty;
    }
    if (m.type === 'work_order' || m.type === 'adjustment_out') {
      return sum - qty;
    }
    return sum;
  }, 0);
  return Math.max(0, Math.round(raw * 1000) / 1000);
}

export function applyPartMovementToDatabase(
  db: AppDatabase,
  input: {
    periodId: string;
    sparePartId: string;
    type: MaintenancePartMovement['type'];
    quantity: number;
    unitCost?: number;
    date?: string;
    workOrderId?: string;
    vendorId?: string;
    referenceNo?: string;
    notes?: string;
    createdBy?: string;
  }
): {
  updatedDb: AppDatabase;
  movement: MaintenancePartMovement;
  updatedPart: MaintenanceSparePart;
} {
  const parts = Array.isArray(db.maintenanceSpareParts) ? [...db.maintenanceSpareParts] : [];
  const moves = Array.isArray(db.maintenancePartMovements) ? [...db.maintenancePartMovements] : [];
  const idx = parts.findIndex((p) => p.id === input.sparePartId && p.periodId === input.periodId);
  if (idx === -1) {
    throw new Error('قطعه یدکی در این دوره مالی یافت نشد.');
  }
  const part = parts[idx];
  const qty = Math.max(0, Number(input.quantity || 0));
  if (qty <= 0) {
    throw new Error('مقدار حرکت انبار باید بزرگ‌تر از صفر باشد.');
  }

  const isInbound =
    input.type === 'opening' || input.type === 'purchase' || input.type === 'adjustment_in';
  const prevStock = Math.max(0, Number(part.currentStock || 0));
  const prevUnitCost = Math.max(0, Math.round(Number(part.unitCost || 0)));

  if (!isInbound && qty > prevStock + 1e-6) {
    throw new Error(`موجودی قطعه «${part.name}» کافی نیست (موجودی فعلی: ${prevStock} ${part.unit}).`);
  }

  const moveUnitCost = isInbound
    ? Math.max(0, Math.round(Number(input.unitCost ?? prevUnitCost)))
    : prevUnitCost;
  const totalCost = Math.round(qty * moveUnitCost);

  const nextStock = isInbound
    ? Math.round((prevStock + qty) * 1000) / 1000
    : Math.max(0, Math.round((prevStock - qty) * 1000) / 1000);

  let nextUnitCost = prevUnitCost;
  if (isInbound && nextStock > 0) {
    const prevValue = prevStock * prevUnitCost;
    nextUnitCost = Math.round((prevValue + qty * moveUnitCost) / nextStock);
  }

  const genMoveId = createSimpleIdGenerator(moves, 'mpmv');
  const movement: MaintenancePartMovement = {
    id: genMoveId(),
    periodId: input.periodId,
    sparePartId: part.id,
    type: input.type,
    quantity: qty,
    unitCost: moveUnitCost,
    totalCost,
    date: normalizeJalaliDate(toEnglishDigits(input.date || getTodayJalali())) || getTodayJalali(),
    workOrderId: input.workOrderId,
    vendorId: input.vendorId,
    referenceNo: input.referenceNo,
    notes: input.notes,
    createdBy: input.createdBy,
    createdAt: new Date().toISOString(),
  };

  const updatedPart: MaintenanceSparePart = {
    ...part,
    currentStock: nextStock,
    unitCost: nextUnitCost,
    updatedAt: new Date().toISOString(),
  };
  parts[idx] = updatedPart;
  moves.push(movement);

  return {
    updatedDb: {
      ...db,
      maintenanceSpareParts: parts,
      maintenancePartMovements: moves,
    },
    movement,
    updatedPart,
  };
}

export function getLowStockSpareParts(parts: MaintenanceSparePart[]): MaintenanceSparePart[] {
  return parts.filter(
    (p) => p.isActive !== false && Number(p.currentStock || 0) <= Number(p.reorderPoint || 0)
  );
}

// ============================================================================
// Direct Technician Purchase & Accounting Review Engine (No Auto Vouchers)
// ============================================================================

export interface RecordDirectPurchaseInput {
  periodId: string;
  sparePartId: string;
  quantity: number;
  actualAmount: number; // total invoice amount in Rials
  purchaseSource: MaintenancePurchaseSource;
  vendorName?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  invoiceImageUrl?: string;
  partPhotoUrl?: string;
  workOrderId?: string;
  departmentId?: string;
  urgency?: MaintenanceUrgency;
  reason?: string;
  notes?: string;
  consumeImmediately?: boolean;
  submitForAccounting?: boolean;
  requestedBy?: string;
  emergencyLimitRial?: number;
  preApprovedByManager?: boolean;
  managerApprovedBy?: string;
}

export interface RecordDirectPurchaseResult {
  updatedDb: AppDatabase;
  purchaseRequest: MaintenancePurchaseRequest;
  requiresManagerApproval: boolean;
  inboundMovement?: MaintenancePartMovement;
  outboundMovement?: MaintenancePartMovement;
  updatedWorkOrder?: MaintenanceWorkOrder;
}

/**
 * Records a direct technician CMMS purchase strictly separate from `Procurement_Orders`.
 * - If `actualAmount > emergencyLimitRial` and not pre-approved, status becomes
 *   `pending_manager_approval` and no stock movements are recorded yet.
 * - If `submitForAccounting` is true, `invoiceImageUrl` is strictly mandatory.
 * - If `consumeImmediately && workOrderId` is true (and purchase is executed), BOTH inbound
 *   (`purchase`) AND outbound (`work_order`) movements are recorded atomically so net stock
 *   stays exact and cost hits the linked work order / asset / department.
 * - NEVER creates or posts any accounting voucher automatically.
 */
export function recordDirectMaintenancePurchase(
  db: AppDatabase,
  input: RecordDirectPurchaseInput
): RecordDirectPurchaseResult {
  const pid = String(input.periodId || '');
  const parts = Array.isArray(db.maintenanceSpareParts) ? db.maintenanceSpareParts : [];
  const part = parts.find((p) => p.id === input.sparePartId && p.periodId === pid);
  if (!part) {
    throw new Error('قطعه یدکی انتخاب‌شده در این دوره مالی یافت نشد.');
  }

  const qty = Math.max(0, Number(input.quantity || 0));
  if (qty <= 0) {
    throw new Error('تعداد / مقدار خرید باید بزرگ‌تر از صفر باشد.');
  }

  const actualAmount = Math.max(0, Math.round(Number(input.actualAmount || 0)));
  if (actualAmount <= 0) {
    throw new Error('مبلغ واقعی فاکتور باید بزرگ‌تر از صفر باشد.');
  }

  const emergencyLimit =
    typeof input.emergencyLimitRial === 'number' && input.emergencyLimitRial >= 0
      ? Math.round(input.emergencyLimitRial)
      : DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL;

  const exceedsEmergencyLimit =
    input.purchaseSource !== 'company_procurement' &&
    actualAmount > emergencyLimit &&
    !input.preApprovedByManager;

  const invoiceImageUrl = String(input.invoiceImageUrl || '').trim() || undefined;
  const partPhotoUrl = String(input.partPhotoUrl || '').trim() || undefined;

  if (input.submitForAccounting && !exceedsEmergencyLimit && !invoiceImageUrl) {
    throw new Error('برای ارسال خرید جهت بررسی و تسویه مالی حسابداری، بارگذاری تصویر فاکتور الزامی است.');
  }

  const workOrders = Array.isArray(db.maintenanceWorkOrders) ? [...db.maintenanceWorkOrders] : [];
  const assets = Array.isArray(db.maintenanceAssets) ? db.maintenanceAssets : [];
  const linkedWoIdx = input.workOrderId
    ? workOrders.findIndex((w) => w.id === input.workOrderId && w.periodId === pid)
    : -1;
  const linkedWo = linkedWoIdx >= 0 ? workOrders[linkedWoIdx] : undefined;
  const linkedAsset = linkedWo ? assets.find((a) => a.id === linkedWo.assetId && a.periodId === pid) : undefined;
  const resolvedDepartmentId =
    input.departmentId || linkedWo?.departmentId || linkedAsset?.departmentId || undefined;

  const nowIso = new Date().toISOString();
  const invoiceDate =
    normalizeJalaliDate(toEnglishDigits(input.invoiceDate || getTodayJalali())) || getTodayJalali();
  const unitCost = Math.round(actualAmount / qty);

  let workingDb: AppDatabase = { ...db };
  let inboundMovement: MaintenancePartMovement | undefined;
  let outboundMovement: MaintenancePartMovement | undefined;
  let updatedWorkOrder: MaintenanceWorkOrder | undefined;

  const shouldRecordStockMovements = !exceedsEmergencyLimit;
  const shouldConsumeNow = shouldRecordStockMovements && Boolean(input.consumeImmediately && linkedWo);

  if (shouldRecordStockMovements) {
    const inRes = applyPartMovementToDatabase(workingDb, {
      periodId: pid,
      sparePartId: part.id,
      type: 'purchase',
      quantity: qty,
      unitCost,
      date: invoiceDate,
      workOrderId: linkedWo?.id,
      referenceNo: input.invoiceNo,
      notes: input.consumeImmediately
        ? `خرید مستقیم (${PURCHASE_SOURCE_LABELS[input.purchaseSource]}) و مصرف فوری${linkedWo ? ` در دستور کار ${linkedWo.workOrderNumber || linkedWo.id}` : ''}`
        : `خرید مستقیم (${PURCHASE_SOURCE_LABELS[input.purchaseSource]})${input.vendorName ? ` از ${input.vendorName}` : ''}`,
      createdBy: input.requestedBy,
    });
    workingDb = inRes.updatedDb;
    inboundMovement = inRes.movement;

    if (shouldConsumeNow && linkedWo) {
      const outRes = applyPartMovementToDatabase(workingDb, {
        periodId: pid,
        sparePartId: part.id,
        type: 'work_order',
        quantity: qty,
        date: invoiceDate,
        workOrderId: linkedWo.id,
        referenceNo: input.invoiceNo,
        notes: `مصرف فوری از خرید مستقیم${input.invoiceNo ? ` (فاکتور ${input.invoiceNo})` : ''}`,
        createdBy: input.requestedBy,
      });
      workingDb = outRes.updatedDb;
      outboundMovement = outRes.movement;

      const curWos = Array.isArray(workingDb.maintenanceWorkOrders)
        ? [...workingDb.maintenanceWorkOrders]
        : [];
      const wIdx = curWos.findIndex((w) => w.id === linkedWo.id && w.periodId === pid);
      if (wIdx >= 0) {
        const curWo = curWos[wIdx];
        const nextConsumed = [
          ...(curWo.consumedParts || []),
          {
            id: `ln-${outRes.movement.id}`,
            movementId: outRes.movement.id,
            sparePartId: part.id,
            partCode: part.code,
            partName: part.name,
            unit: part.unit,
            quantity: qty,
            unitCost: outRes.movement.unitCost,
            totalCost: outRes.movement.totalCost,
          },
        ];
        const totals = computeWorkOrderTotals({
          consumedParts: nextConsumed,
          laborCost: curWo.laborCost,
          vendorCost: curWo.vendorCost,
        });
        updatedWorkOrder = {
          ...curWo,
          consumedParts: nextConsumed,
          partsCost: totals.partsCost,
          totalCost: totals.totalCost,
          updatedAt: nowIso,
        };
        curWos[wIdx] = updatedWorkOrder;
        workingDb = { ...workingDb, maintenanceWorkOrders: curWos };
      }
    }
  }

  const purchaseList = Array.isArray(workingDb.maintenancePurchaseRequests)
    ? [...workingDb.maintenancePurchaseRequests]
    : [];
  const genPrId = createSimpleIdGenerator(purchaseList, 'mpr');

  let status: MaintenancePurchaseRequestStatus = 'purchased';
  if (exceedsEmergencyLimit) {
    status = 'pending_manager_approval';
  } else if (input.submitForAccounting) {
    status = 'pending_accounting';
  }

  const purchaseRequest: MaintenancePurchaseRequest = {
    id: genPrId(),
    periodId: pid,
    sparePartId: part.id,
    partName: part.name,
    unit: part.unit,
    requestedQty: qty,
    estimatedUnitCost: unitCost,
    urgency: input.urgency || (input.consumeImmediately ? 'urgent' : 'normal'),
    reason: input.reason || (linkedWo ? `مصرف در دستور کار ${linkedWo.workOrderNumber || linkedWo.id}` : 'خرید مستقیم نت'),
    requestedBy: input.requestedBy,
    requestedAt: nowIso,
    status,
    purchaseSource: input.purchaseSource,
    vendorName: String(input.vendorName || '').trim() || undefined,
    invoiceNo: String(input.invoiceNo || '').trim() || undefined,
    invoiceDate,
    actualAmount,
    invoiceImageUrl,
    partPhotoUrl,
    workOrderId: linkedWo?.id,
    consumeImmediately: Boolean(input.consumeImmediately && linkedWo),
    emergencyApprovalRequired: exceedsEmergencyLimit,
    emergencyLimitAtRequest: emergencyLimit,
    managerApprovedBy: input.preApprovedByManager ? input.managerApprovedBy : undefined,
    managerApprovedAt: input.preApprovedByManager ? nowIso : undefined,
    departmentId: resolvedDepartmentId,
    isSettled: false,
    notes: input.notes,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  purchaseList.push(purchaseRequest);
  workingDb = {
    ...workingDb,
    maintenancePurchaseRequests: purchaseList,
  };

  return {
    updatedDb: workingDb,
    purchaseRequest,
    requiresManagerApproval: exceedsEmergencyLimit,
    inboundMovement,
    outboundMovement,
    updatedWorkOrder,
  };
}

export function approveMaintenancePurchaseByManager(
  db: AppDatabase,
  input: {
    periodId: string;
    purchaseRequestId: string;
    approvedBy: string;
    markPurchasedWithMovements?: boolean;
    invoiceImageUrl?: string;
    notes?: string;
  }
): AppDatabase {
  const list = Array.isArray(db.maintenancePurchaseRequests)
    ? [...db.maintenancePurchaseRequests]
    : [];
  const idx = list.findIndex((r) => r.id === input.purchaseRequestId && r.periodId === input.periodId);
  if (idx === -1) {
    throw new Error('درخواست خرید نت در این دوره مالی یافت نشد.');
  }
  const req = list[idx];
  const nowIso = new Date().toISOString();

  let workingDb: AppDatabase = { ...db };
  let nextStatus: MaintenancePurchaseRequestStatus = 'approved';

  if (input.markPurchasedWithMovements && req.status === 'pending_manager_approval') {
    const qty = Math.max(0.001, Number(req.requestedQty || 0));
    const unitCost = Math.round(Number(req.actualAmount || 0) / qty) || Math.round(Number(req.estimatedUnitCost || 0));
    const date = req.invoiceDate || getTodayJalali();
    const inRes = applyPartMovementToDatabase(workingDb, {
      periodId: input.periodId,
      sparePartId: req.sparePartId,
      type: 'purchase',
      quantity: qty,
      unitCost,
      date,
      workOrderId: req.workOrderId,
      referenceNo: req.invoiceNo,
      notes: `خرید پس از تأیید مدیر${req.vendorName ? ` از ${req.vendorName}` : ''}`,
      createdBy: input.approvedBy,
    });
    workingDb = inRes.updatedDb;

    if (req.consumeImmediately && req.workOrderId) {
      const outRes = applyPartMovementToDatabase(workingDb, {
        periodId: input.periodId,
        sparePartId: req.sparePartId,
        type: 'work_order',
        quantity: qty,
        date,
        workOrderId: req.workOrderId,
        referenceNo: req.invoiceNo,
        notes: 'مصرف فوری پس از تأیید مدیر',
        createdBy: input.approvedBy,
      });
      workingDb = outRes.updatedDb;
      const curWos = Array.isArray(workingDb.maintenanceWorkOrders)
        ? [...workingDb.maintenanceWorkOrders]
        : [];
      const wIdx = curWos.findIndex((w) => w.id === req.workOrderId && w.periodId === input.periodId);
      if (wIdx >= 0) {
        const curWo = curWos[wIdx];
        const nextConsumed = [
          ...(curWo.consumedParts || []),
          {
            id: `ln-${outRes.movement.id}`,
            movementId: outRes.movement.id,
            sparePartId: req.sparePartId,
            partCode: (workingDb.maintenanceSpareParts || []).find((p) => p.id === req.sparePartId)?.code,
            partName: req.partName,
            unit: req.unit || '',
            quantity: qty,
            unitCost: outRes.movement.unitCost,
            totalCost: outRes.movement.totalCost,
          },
        ];
        const totals = computeWorkOrderTotals({
          consumedParts: nextConsumed,
          laborCost: curWo.laborCost,
          vendorCost: curWo.vendorCost,
        });
        curWos[wIdx] = {
          ...curWo,
          consumedParts: nextConsumed,
          partsCost: totals.partsCost,
          totalCost: totals.totalCost,
          updatedAt: nowIso,
        };
        workingDb = { ...workingDb, maintenanceWorkOrders: curWos };
      }
    }
    nextStatus = input.invoiceImageUrl || req.invoiceImageUrl ? 'pending_accounting' : 'purchased';
  }

  const nextList = Array.isArray(workingDb.maintenancePurchaseRequests)
    ? [...workingDb.maintenancePurchaseRequests]
    : [];
  const nIdx = nextList.findIndex((r) => r.id === req.id && r.periodId === input.periodId);
  if (nIdx >= 0) {
    nextList[nIdx] = {
      ...nextList[nIdx],
      status: nextStatus,
      emergencyApprovalRequired: false,
      managerApprovedBy: input.approvedBy,
      managerApprovedAt: nowIso,
      invoiceImageUrl: input.invoiceImageUrl || nextList[nIdx].invoiceImageUrl,
      notes: input.notes ?? nextList[nIdx].notes,
      updatedAt: nowIso,
    };
  }

  return { ...workingDb, maintenancePurchaseRequests: nextList };
}

export function submitMaintenancePurchaseForAccounting(
  db: AppDatabase,
  input: {
    periodId: string;
    purchaseRequestId: string;
    invoiceImageUrl?: string;
    partPhotoUrl?: string;
    invoiceNo?: string;
    invoiceDate?: string;
    actualAmount?: number;
    vendorName?: string;
    notes?: string;
  }
): AppDatabase {
  const list = Array.isArray(db.maintenancePurchaseRequests)
    ? [...db.maintenancePurchaseRequests]
    : [];
  const idx = list.findIndex((r) => r.id === input.purchaseRequestId && r.periodId === input.periodId);
  if (idx === -1) {
    throw new Error('درخواست خرید نت در این دوره مالی یافت نشد.');
  }
  const req = list[idx];
  const finalInvoiceImg = String(input.invoiceImageUrl ?? req.invoiceImageUrl ?? '').trim();
  if (!finalInvoiceImg) {
    throw new Error('برای ارسال جهت بررسی و تسویه مالی، تصویر فاکتور الزامی است.');
  }
  list[idx] = {
    ...req,
    status: 'pending_accounting',
    invoiceImageUrl: finalInvoiceImg,
    partPhotoUrl: String(input.partPhotoUrl ?? req.partPhotoUrl ?? '').trim() || undefined,
    invoiceNo: String(input.invoiceNo ?? req.invoiceNo ?? '').trim() || undefined,
    invoiceDate:
      normalizeJalaliDate(toEnglishDigits(input.invoiceDate || req.invoiceDate || getTodayJalali())) ||
      getTodayJalali(),
    actualAmount:
      typeof input.actualAmount === 'number' && input.actualAmount > 0
        ? Math.round(input.actualAmount)
        : req.actualAmount,
    vendorName: String(input.vendorName ?? req.vendorName ?? '').trim() || undefined,
    rejectionReason: undefined,
    notes: input.notes ?? req.notes,
    updatedAt: new Date().toISOString(),
  };
  return { ...db, maintenancePurchaseRequests: list };
}

export function reviewMaintenancePurchaseAccounting(
  db: AppDatabase,
  input: {
    periodId: string;
    purchaseRequestId: string;
    action: 'approve' | 'settle' | 'reject';
    reviewerName: string;
    costType?: MaintenanceCostType;
    departmentId?: string;
    accountingNote?: string;
    rejectionReason?: string;
  }
): AppDatabase {
  const list = Array.isArray(db.maintenancePurchaseRequests)
    ? [...db.maintenancePurchaseRequests]
    : [];
  const idx = list.findIndex((r) => r.id === input.purchaseRequestId && r.periodId === input.periodId);
  if (idx === -1) {
    throw new Error('درخواست خرید نت در این دوره مالی یافت نشد.');
  }
  const req = list[idx];
  const nowIso = new Date().toISOString();

  if (input.action === 'reject') {
    const reason = String(input.rejectionReason || '').trim();
    if (!reason) {
      throw new Error('ثبت دلیل رد / برگشت برای اصلاح توسط فنی‌کار الزامی است.');
    }
    list[idx] = {
      ...req,
      status: 'rejected',
      rejectionReason: reason,
      accountingNote: input.accountingNote ?? req.accountingNote,
      accountingReviewedBy: input.reviewerName,
      accountingReviewedAt: nowIso,
      isSettled: false,
      updatedAt: nowIso,
    };
    return { ...db, maintenancePurchaseRequests: list };
  }

  if (input.action === 'approve') {
    list[idx] = {
      ...req,
      status: 'accounting_approved',
      costType: input.costType || req.costType || 'expense',
      departmentId: input.departmentId ?? req.departmentId,
      accountingNote: input.accountingNote ?? req.accountingNote,
      accountingReviewedBy: input.reviewerName,
      accountingReviewedAt: nowIso,
      rejectionReason: undefined,
      updatedAt: nowIso,
    };
    return { ...db, maintenancePurchaseRequests: list };
  }

  // settle
  list[idx] = {
    ...req,
    status: 'settled',
    costType: input.costType || req.costType || 'expense',
    departmentId: input.departmentId ?? req.departmentId,
    accountingNote: input.accountingNote ?? req.accountingNote,
    accountingReviewedBy: req.accountingReviewedBy || input.reviewerName,
    accountingReviewedAt: req.accountingReviewedAt || nowIso,
    isSettled: true,
    settledAt: nowIso,
    settledBy: input.reviewerName,
    rejectionReason: undefined,
    updatedAt: nowIso,
  };
  return { ...db, maintenancePurchaseRequests: list };
}

// ============================================================================
// Executive KPI Calculator
// ============================================================================

export interface MaintenanceKpiSummary {
  totalAssets: number;
  criticalAssets: number;
  outOfServiceAssets: number;
  openRequestsCount: number;
  criticalOpenRequestsCount: number;
  openWorkOrdersCount: number;
  waitingPartsCount: number;
  awaitingApprovalCount: number;
  closedWorkOrdersCount: number;
  overduePmCount: number;
  dueSoonPmCount: number;
  pmCompliancePercent: number;
  lowStockPartsCount: number;
  totalDowntimeHours: number;
  totalPartsCost: number;
  totalVendorCost: number;
  totalLaborCost: number;
  totalCost: number;
  byDepartment: Array<{
    departmentId: string;
    departmentName: string;
    workOrderCount: number;
    downtimeHours: number;
    partsCost: number;
    vendorCost: number;
    laborCost: number;
    totalCost: number;
  }>;
  topAssetsByCost: Array<{
    assetId: string;
    assetCode: string;
    assetName: string;
    departmentName: string;
    failureCount: number;
    downtimeHours: number;
    totalCost: number;
  }>;
  topAssetsByFailures: Array<{
    assetId: string;
    assetCode: string;
    assetName: string;
    departmentName: string;
    failureCount: number;
    downtimeHours: number;
    totalCost: number;
  }>;
  vendorSpend: Array<{
    vendorId: string;
    vendorName: string;
    specialty: string;
    workOrderCount: number;
    totalCost: number;
  }>;
}

export function computeMaintenanceKpis(
  db: AppDatabase,
  periodId: string,
  todayJalali?: string
): MaintenanceKpiSummary {
  const slice = getPeriodMaintenanceSlice(db, periodId);
  const today = todayJalali || getTodayJalali();
  const deptMap = new Map(slice.departments.map((d) => [d.id, d.name]));
  const assetMap = new Map(slice.assets.map((a) => [a.id, a]));
  const vendorMap = new Map(slice.vendors.map((v) => [v.id, v]));

  const openRequests = slice.requests.filter((r) => r.status === 'new');
  const criticalOpenRequests = openRequests.filter((r) => r.urgency === 'critical');

  const activeWOs = slice.workOrders.filter((w) => w.status !== 'cancelled');
  const openWOs = activeWOs.filter((w) => w.status !== 'closed');
  const waitingPartsWOs = openWOs.filter((w) => w.status === 'waiting_parts');
  const awaitingApprovalWOs = openWOs.filter((w) => w.status === 'awaiting_approval');
  const closedWOs = activeWOs.filter((w) => w.status === 'closed');

  const activePmPlans = slice.pmPlans.filter((p) => p.isActive !== false);
  let overduePmCount = 0;
  let dueSoonPmCount = 0;
  for (const plan of activePmPlans) {
    const dueInfo = getPmDueState(plan, today);
    if (dueInfo.state === 'overdue') overduePmCount += 1;
    else if (dueInfo.state === 'due_soon') dueSoonPmCount += 1;
  }

  const pmWOs = activeWOs.filter((w) => w.source === 'pm');
  const closedPmWOs = pmWOs.filter((w) => w.status === 'closed');
  const pmDenom = pmWOs.length + overduePmCount;
  const pmCompliancePercent =
    pmDenom > 0 ? Math.min(100, Math.round((closedPmWOs.length / pmDenom) * 100)) : 100;

  let totalDowntimeMinutes = 0;
  let totalPartsCost = 0;
  let totalVendorCost = 0;
  let totalLaborCost = 0;

  const deptAcc = new Map<
    string,
    {
      departmentId: string;
      departmentName: string;
      workOrderCount: number;
      downtimeMinutes: number;
      partsCost: number;
      vendorCost: number;
      laborCost: number;
      totalCost: number;
    }
  >();

  const assetAcc = new Map<
    string,
    {
      assetId: string;
      assetCode: string;
      assetName: string;
      departmentName: string;
      failureCount: number;
      downtimeMinutes: number;
      totalCost: number;
    }
  >();

  const vendorAcc = new Map<
    string,
    {
      vendorId: string;
      vendorName: string;
      specialty: string;
      workOrderCount: number;
      totalCost: number;
    }
  >();

  for (const wo of activeWOs) {
    const dt = Math.max(0, Number(wo.downtimeMinutes || 0));
    const partsC = Math.max(0, Math.round(Number(wo.partsCost || 0)));
    const vendorC = Math.max(0, Math.round(Number(wo.vendorCost || 0)));
    const laborC = Math.max(0, Math.round(Number(wo.laborCost || 0)));
    const totC = Math.max(0, Math.round(Number(wo.totalCost ?? partsC + vendorC + laborC)));

    totalDowntimeMinutes += dt;
    totalPartsCost += partsC;
    totalVendorCost += vendorC;
    totalLaborCost += laborC;

    const asset = assetMap.get(wo.assetId);
    const deptId = wo.departmentId || asset?.departmentId || 'unassigned';
    const deptName = deptMap.get(deptId) || 'نامشخص';

    if (!deptAcc.has(deptId)) {
      deptAcc.set(deptId, {
        departmentId: deptId,
        departmentName: deptName,
        workOrderCount: 0,
        downtimeMinutes: 0,
        partsCost: 0,
        vendorCost: 0,
        laborCost: 0,
        totalCost: 0,
      });
    }
    const dEntry = deptAcc.get(deptId)!;
    dEntry.workOrderCount += 1;
    dEntry.downtimeMinutes += dt;
    dEntry.partsCost += partsC;
    dEntry.vendorCost += vendorC;
    dEntry.laborCost += laborC;
    dEntry.totalCost += totC;

    if (wo.assetId) {
      if (!assetAcc.has(wo.assetId)) {
        assetAcc.set(wo.assetId, {
          assetId: wo.assetId,
          assetCode: asset?.assetCode || '—',
          assetName: asset?.name || 'تجهیز حذف‌شده',
          departmentName: deptName,
          failureCount: 0,
          downtimeMinutes: 0,
          totalCost: 0,
        });
      }
      const aEntry = assetAcc.get(wo.assetId)!;
      if (wo.source === 'breakdown') aEntry.failureCount += 1;
      aEntry.downtimeMinutes += dt;
      aEntry.totalCost += totC;
    }

    if (wo.vendorId) {
      const v = vendorMap.get(wo.vendorId);
      if (!vendorAcc.has(wo.vendorId)) {
        vendorAcc.set(wo.vendorId, {
          vendorId: wo.vendorId,
          vendorName: v?.name || wo.vendorName || 'پیمانکار',
          specialty: v?.specialty || 'عمومی',
          workOrderCount: 0,
          totalCost: 0,
        });
      }
      const vEntry = vendorAcc.get(wo.vendorId)!;
      vEntry.workOrderCount += 1;
      vEntry.totalCost += vendorC || totC;
    }
  }

  const byDepartment = Array.from(deptAcc.values())
    .map((d) => ({
      departmentId: d.departmentId,
      departmentName: d.departmentName,
      workOrderCount: d.workOrderCount,
      downtimeHours: Math.round((d.downtimeMinutes / 60) * 10) / 10,
      partsCost: d.partsCost,
      vendorCost: d.vendorCost,
      laborCost: d.laborCost,
      totalCost: d.totalCost,
    }))
    .sort((a, b) => b.totalCost - a.totalCost);

  const assetStats = Array.from(assetAcc.values()).map((a) => ({
    assetId: a.assetId,
    assetCode: a.assetCode,
    assetName: a.assetName,
    departmentName: a.departmentName,
    failureCount: a.failureCount,
    downtimeHours: Math.round((a.downtimeMinutes / 60) * 10) / 10,
    totalCost: a.totalCost,
  }));

  const topAssetsByCost = [...assetStats]
    .filter((a) => a.totalCost > 0)
    .sort((a, b) => b.totalCost - a.totalCost)
    .slice(0, 8);

  const topAssetsByFailures = [...assetStats]
    .filter((a) => a.failureCount > 0)
    .sort((a, b) => b.failureCount - a.failureCount || b.downtimeHours - a.downtimeHours)
    .slice(0, 8);

  const vendorSpend = Array.from(vendorAcc.values()).sort((a, b) => b.totalCost - a.totalCost);

  return {
    totalAssets: slice.assets.filter((a) => a.isActive !== false).length,
    criticalAssets: slice.assets.filter((a) => a.isActive !== false && a.criticality === 'A').length,
    outOfServiceAssets: slice.assets.filter((a) => a.status === 'out_of_service').length,
    openRequestsCount: openRequests.length,
    criticalOpenRequestsCount: criticalOpenRequests.length,
    openWorkOrdersCount: openWOs.length,
    waitingPartsCount: waitingPartsWOs.length,
    awaitingApprovalCount: awaitingApprovalWOs.length,
    closedWorkOrdersCount: closedWOs.length,
    overduePmCount,
    dueSoonPmCount,
    pmCompliancePercent,
    lowStockPartsCount: getLowStockSpareParts(slice.spareParts).length,
    totalDowntimeHours: Math.round((totalDowntimeMinutes / 60) * 10) / 10,
    totalPartsCost,
    totalVendorCost,
    totalLaborCost,
    totalCost: totalPartsCost + totalVendorCost + totalLaborCost,
    byDepartment,
    topAssetsByCost,
    topAssetsByFailures,
    vendorSpend,
  };
}

// ============================================================================
// Starter Templates for Gattan (Bakery, Pastry, Café, Cold Storage, Utilities)
// ============================================================================

export interface PmStarterTemplate {
  code: string;
  title: string;
  cadence: MaintenancePmCadence;
  estimatedMinutes: number;
  checklist: Array<{ title: string; isCritical?: boolean }>;
}

export const GATTAN_PM_STARTER_TEMPLATES: PmStarterTemplate[] = [
  {
    code: 'PM-ESPRESSO-W',
    title: 'رسوب‌زدایی و بک‌واش دستگاه اسپرسو کافه',
    cadence: 'weekly',
    estimatedMinutes: 30,
    checklist: [
      { title: 'بک‌واش هدگروپ‌ها با پودر شوینده مخصوص', isCritical: true },
      { title: 'باز کردن و شست‌وشوی دوش اسکرین و واشر هدگروپ' },
      { title: 'رسوب‌زدایی نازل بخار و بررسی فشار بویلر', isCritical: true },
      { title: 'بررسی فیلتر تصفیه آب و نشتی اتصالات' },
    ],
  },
  {
    code: 'PM-HOOD-M',
    title: 'شست‌وشوی فیلتر هود و کانال تهویه کارگاه',
    cadence: 'monthly',
    estimatedMinutes: 60,
    checklist: [
      { title: 'باز کردن و چربی‌زدایی کامل فیلترهای استیل هود', isCritical: true },
      { title: 'بررسی عملکرد فن مکنده و تسمه پروانه' },
      { title: 'بررسی سینی جمع‌آوری روغن و شست‌وشو' },
      { title: 'اطمینان از نبود صدای غیرعادی یا لرزش موتور' },
    ],
  },
  {
    code: 'PM-COLD-M',
    title: 'سرویس کندانسور و کنترل دمای سردخانه / یخچال‌ها',
    cadence: 'monthly',
    estimatedMinutes: 45,
    checklist: [
      { title: 'تمیز کردن فین‌های کندانسور با باد خشک', isCritical: true },
      { title: 'کالیبراسیون و ثبت دمای ترموستات دیجیتال', isCritical: true },
      { title: 'بررسی سلامت لاستیک دور درب و چفت‌بند' },
      { title: 'بررسی مسیر درین و عدم یخ‌زدگی اواپراتور' },
    ],
  },
  {
    code: 'PM-OVEN-M',
    title: 'سرویس مشعل و ترموکوپل فرهای نان و شیرینی',
    cadence: 'monthly',
    estimatedMinutes: 60,
    checklist: [
      { title: 'بازرسی شعله مشعل و تنظیم هوای احتراق', isCritical: true },
      { title: 'تست سلامت ترموکوپل و شیر اطمینان گاز', isCritical: true },
      { title: 'تمیز کردن شیشه و ریل سینی‌ها و سیستم بخار' },
      { title: 'بررسی نشتی گاز در اتصالات ورودی با کف صابون', isCritical: true },
    ],
  },
  {
    code: 'PM-MIXER-M',
    title: 'روان‌کاری و بازدید تسمه میکسر خمیر و خامه‌زن',
    cadence: 'monthly',
    estimatedMinutes: 30,
    checklist: [
      { title: 'بررسی کشش و سلامت تسمه و پولی انتقال قدرت' },
      { title: 'روان‌کاری گیربکس و بوش‌های محور همزن', isCritical: true },
      { title: 'تست کلید اضطراری (Stop) و حفاظ ایمنی دیگ', isCritical: true },
    ],
  },
  {
    code: 'PM-SCALE-M',
    title: 'کالیبراسیون و تمیزکاری ترازوهای فروشگاهی دیبال',
    cadence: 'monthly',
    estimatedMinutes: 25,
    checklist: [
      { title: 'تراز کردن پایه‌ها و بررسی حباب تراز' },
      { title: 'تست دقت وزن‌کشی با وزنه استاندارد (۱ و ۵ کیلوگرم)', isCritical: true },
      { title: 'تمیز کردن هد پرینتر حرارتی لیبل' },
      { title: 'بررسی پایداری اتصال شبکه (LAN) ترازو' },
    ],
  },
];

export function sortWorkOrdersByPriority(workOrders: MaintenanceWorkOrder[]): MaintenanceWorkOrder[] {
  return [...workOrders].sort((a, b) => {
    const rankA = URGENCY_RANK[a.urgency] ?? 9;
    const rankB = URGENCY_RANK[b.urgency] ?? 9;
    if (rankA !== rankB) return rankA - rankB;
    const dateA = jalaliToDayNumber(a.scheduledDate || '') || 9999999;
    const dateB = jalaliToDayNumber(b.scheduledDate || '') || 9999999;
    if (dateA !== dateB) return dateA - dateB;
    return (b.createdAt || '').localeCompare(a.createdAt || '');
  });
}

export function formatMinutesAsHoursFa(minutes?: number): string {
  const m = Math.max(0, Math.round(Number(minutes || 0)));
  if (m === 0) return '۰ دقیقه';
  if (m < 60) return `${m} دقیقه`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h} ساعت و ${rem} دقیقه` : `${h} ساعت`;
}
