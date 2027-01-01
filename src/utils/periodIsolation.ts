/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  AppDatabase,
  BarcodeSettings,
  PayrollCalculationRules,
  Period,
  ProductionPlanningSettings,
} from '../types';
import {
  COLLECTION_ID_PREFIXES,
  createSimpleIdGenerator,
  getPrefixForCollection,
  isSimpleId,
  nextSimpleId,
} from './simpleId.ts';

/**
 * Every array collection in AppDatabase whose records are strictly isolated per fiscal period.
 * Only users, roles, server/backup settings, and global digitalMenu branding remain system-wide.
 */
export const ISOLATED_ARRAY_COLLECTIONS: ReadonlyArray<keyof AppDatabase> = [
  'itemCategories',
  'warehouses',
  'unitsOfMeasurement',
  'items',
  'purchaseInvoices',
  'stockCountAudits',
  'stockCounts',
  'suppliers',
  'customerCategories',
  'customers',
  'customerProductionOrders',
  'departments',
  'productCategories',
  'packagingTypes',
  'products',
  'salesPeriods',
  'productSales',
  'salesTransactions',
  'unitConversions',
  'productFormulas',
  'dailyProductionSegments',
  'productionPlanningOrders',
  'dailyDepartmentOrders',
  'endOfDaySurplusRecords',
  'wasteConversionStandards',
  'itemConversionAudits',
  'procurementOrders',
  'periodOverheads',
  'bankAccounts',
  'cashDrawers',
  'posTerminals',
  'cashiers',
  'chequeBooks',
  'chequeLeaves',
  'treasuryReceipts',
  'treasuryPayments',
  'barterTransactions',
  'counterpartySettlements',
  'cashierShiftCloseouts',
  'personnelCategories',
  'personnel',
  'personnelContracts',
  'payrollPeriods',
  'payrollItems',
  'personnelAllocations',
  'salaryBaseRates',
  'seniorityRateRules',
  'insuredSalaryItems',
  'leaveBuyoutSalaryItems',
  'eidiSalaryItems',
  'severanceSalaryItems',
  'taxableSalaryItems',
  'taxExemptions',
  'taxBrackets',
  'attendanceRecords',
  'monthlyWorkdaySettings',
  'officialHolidays',
  'payrollSettings',
  'productionSections',
  'shiftAssignments',
  'shiftSchemes',
  'personnelSettlements',
  'orgPositions',
  'dibalScales',
  'dibalPLUs',
  'dibalTickets',
  'maintenanceAssetCategories',
  'maintenanceAssets',
  'maintenanceRequests',
  'maintenanceWorkOrders',
  'maintenancePmPlans',
  'maintenanceSpareParts',
  'maintenancePartMovements',
  'maintenanceVendors',
  'maintenancePurchaseRequests',
];

export const DEFAULT_PAYROLL_CALCULATION_RULES: PayrollCalculationRules = {
  calculateEarlyOvertime: true,
  calculateLateOvertime: true,
  calculateHolidayWork: true,
  calculateFridayWork: true,
  calculateEntryDelayFine: false,
  delayFineRate: 1.0,
  deductClothesChangingTime: false,
  clothesChangingDuration: 15,
};

export function createDefaultBarcodeSettings(): BarcodeSettings {
  return {
    defaultWeightedPrefix: '20',
    defaultCountPrefix: '22',
    defaultSimpleLength: 13,
    autoParseOnScan: true,
    enableSoundOnScan: true,
    profiles: [
      {
        id: 'bp-1',
        name: 'بارکد وزنی استاندارد ترازوی دیبال (پیش‌کد ۲۰)',
        type: 'weighted',
        symbology: 'EAN-13',
        prefix: '20',
        itemCodeLength: 5,
        valueLength: 5,
        hasCheckDigit: true,
        unitMultiplier: 1000,
        description: 'ساختار استاندارد ۱۳ رقمی وزنی: ۲ رقم پیش‌کد + ۵ رقم کد کالا + ۵ رقم وزن به گرم + ۱ رقم کنترلی',
        isDefault: true,
        patternSample: '20CCCCWWWWWC',
      },
      {
        id: 'bp-2',
        name: 'بارکد تعدادی ترازو و بسته‌بندی (پیش‌کد ۲۲)',
        type: 'count',
        symbology: 'EAN-13',
        prefix: '22',
        itemCodeLength: 5,
        valueLength: 5,
        hasCheckDigit: true,
        unitMultiplier: 1,
        description: 'ساختار استاندارد ۱۳ رقمی تعدادی: ۲ رقم پیش‌کد + ۵ رقم کد کالا + ۵ رقم تعداد + ۱ رقم کنترلی',
        isDefault: false,
        patternSample: '22CCCCQQQQQC',
      },
    ],
  };
}

export function createDefaultProductionPlanningSettings(periodId: string): ProductionPlanningSettings {
  return {
    periodId,
    startHour: '06:00',
    endHour: '24:00',
    prepTimeMinutes: 15,
    kneadingTimeMinutes: 20,
    totalRacks: 10,
    tiersPerRack: 16,
    proofingMaxRacks: 6,
    ovens: [],
    trays: [],
    productAssignments: [],
    racks: [],
  };
}

export function getPeriodPayrollRules(db: AppDatabase, periodId: string): PayrollCalculationRules {
  const map = db.payrollCalculationRulesByPeriod;
  if (map && map[periodId]) {
    return map[periodId];
  }
  return { ...DEFAULT_PAYROLL_CALCULATION_RULES };
}

export function setPeriodPayrollRules(
  db: AppDatabase,
  periodId: string,
  rules: PayrollCalculationRules
): AppDatabase {
  return {
    ...db,
    payrollCalculationRules: periodId === db.selectedPeriodId ? rules : db.payrollCalculationRules,
    payrollCalculationRulesByPeriod: {
      ...(db.payrollCalculationRulesByPeriod || {}),
      [periodId]: rules,
    },
  };
}

export function getPeriodBarcodeSettings(db: AppDatabase, periodId: string): BarcodeSettings {
  const map = db.barcodeSettingsByPeriod;
  if (map && map[periodId] && Array.isArray(map[periodId].profiles) && map[periodId].profiles.length > 0) {
    return map[periodId];
  }
  if (db.barcodeSettings && Array.isArray(db.barcodeSettings.profiles) && db.barcodeSettings.profiles.length > 0) {
    return db.barcodeSettings;
  }
  return createDefaultBarcodeSettings();
}

export function setPeriodBarcodeSettings(
  db: AppDatabase,
  periodId: string,
  settings: BarcodeSettings
): AppDatabase {
  return {
    ...db,
    barcodeSettings: periodId === db.selectedPeriodId ? settings : db.barcodeSettings,
    barcodeSettingsByPeriod: {
      ...(db.barcodeSettingsByPeriod || {}),
      [periodId]: settings,
    },
  };
}

export function getPeriodProductionSettings(
  db: AppDatabase,
  periodId: string
): ProductionPlanningSettings {
  const map = db.productionPlanningSettingsByPeriod;
  if (map && map[periodId]) {
    return map[periodId];
  }
  return createDefaultProductionPlanningSettings(periodId);
}

export function setPeriodProductionSettings(
  db: AppDatabase,
  periodId: string,
  settings: ProductionPlanningSettings
): AppDatabase {
  const normalized: ProductionPlanningSettings = { ...settings, periodId };
  return {
    ...db,
    productionPlanningSettings:
      periodId === db.selectedPeriodId ? normalized : db.productionPlanningSettings,
    productionPlanningSettingsByPeriod: {
      ...(db.productionPlanningSettingsByPeriod || {}),
      [periodId]: normalized,
    },
  };
}

export function getPeriodPersonnelCapabilities(
  db: AppDatabase,
  periodId: string
): Record<string, string[]> {
  return db.personnelCapabilitiesByPeriod?.[periodId] || {};
}

export function setPeriodPersonnelCapabilities(
  db: AppDatabase,
  periodId: string,
  capabilities: Record<string, string[]>
): AppDatabase {
  return {
    ...db,
    personnelCapabilities:
      periodId === db.selectedPeriodId ? capabilities : db.personnelCapabilities,
    personnelCapabilitiesByPeriod: {
      ...(db.personnelCapabilitiesByPeriod || {}),
      [periodId]: capabilities,
    },
  };
}

/**
 * Helper to create a brand-new, 100% isolated blank fiscal period with a simple ID (`p-N`).
 * IMPORTANT: Never mutates global `db.selectedPeriodId` when other periods already exist,
 * so other active users/sessions are never pulled into the newly created period.
 */
export function createBlankPeriod(
  db: AppDatabase,
  input: { name: string; startDate?: string; endDate?: string; isDefault?: boolean }
): { updatedDb: AppDatabase; period: Period } {
  const existingPeriods = Array.isArray(db.periods) ? db.periods : [];
  const newId = nextSimpleId(existingPeriods, 'p');
  const shouldBeDefault = Boolean(input.isDefault) || existingPeriods.length === 0;
  const period: Period = {
    id: newId,
    name: input.name.trim(),
    isActive: true,
    isDefault: shouldBeDefault,
    isLocked: false,
    startDate: input.startDate?.trim() || '1405/01/01',
    endDate: input.endDate?.trim() || '1405/12/29',
    createdAt: new Date().toISOString(),
  };

  const nextPeriods = shouldBeDefault
    ? [...existingPeriods.map((p) => ({ ...p, isDefault: false })), period]
    : [...existingPeriods, period];

  const updatedDb: AppDatabase = {
    ...db,
    periods: nextPeriods,
    // Keep existing global selectedPeriodId intact so other logged-in users are unaffected.
    selectedPeriodId: db.selectedPeriodId || newId,
  };

  return { updatedDb, period };
}

/**
 * Sets exactly one fiscal period as the System Default Period (Admin-only operation).
 */
export function setDefaultPeriod(db: AppDatabase, targetPeriodId: string): AppDatabase {
  const periods = Array.isArray(db.periods) ? db.periods : [];
  if (!periods.some((p) => p.id === targetPeriodId)) {
    return db;
  }
  return {
    ...db,
    periods: periods.map((p) => ({
      ...p,
      isDefault: p.id === targetPeriodId,
    })),
  };
}

/**
 * Resolves the system default fiscal period for new users/browsers without a saved local selection:
 * 1) Admin-designated default period (preferring unlocked; falls back to locked default if explicitly set)
 * 2) First active & unlocked period
 * 3) First unlocked period
 * 4) First period overall
 */
export function resolveDefaultPeriodId(periods: Period[] | undefined | null): string {
  const list = Array.isArray(periods) ? periods.filter((p) => p && p.id) : [];
  if (list.length === 0) return '';

  const defaultUnlocked = list.find((p) => p.isDefault && !p.isLocked);
  if (defaultUnlocked) return defaultUnlocked.id;

  const defaultAny = list.find((p) => p.isDefault);
  if (defaultAny) return defaultAny.id;

  const firstActiveUnlocked = list.find((p) => p.isActive !== false && !p.isLocked);
  if (firstActiveUnlocked) return firstActiveUnlocked.id;

  const firstUnlocked = list.find((p) => !p.isLocked);
  if (firstUnlocked) return firstUnlocked.id;

  return list[0].id;
}

/**
 * Normalizes a Jalali date string (Persian/Arabic/English digits, `-` or `/`) to `YYYY/MM/DD` for safe range comparison.
 */
export function normalizeJalaliComparable(dateStr?: string | null): string {
  if (!dateStr) return '';
  const ascii = String(dateStr)
    .replace(/[\u06f0-\u06f9]/g, (w) => String(w.charCodeAt(0) - 1776))
    .replace(/[\u0660-\u0669]/g, (w) => String(w.charCodeAt(0) - 1632))
    .trim()
    .replace(/-/g, '/');
  const m = ascii.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return '';
  const y = m[1];
  const mo = m[2].padStart(2, '0');
  const d = m[3].padStart(2, '0');
  return `${y}/${mo}/${d}`;
}

/**
 * Detects any existing fiscal periods whose Jalali date range overlaps `[startDate, endDate]`.
 */
export function findOverlappingPeriods(
  periods: Period[] | undefined | null,
  startDate?: string,
  endDate?: string,
  excludePeriodId?: string
): Period[] {
  const list = Array.isArray(periods) ? periods : [];
  const startA = normalizeJalaliComparable(startDate);
  const endA = normalizeJalaliComparable(endDate);
  if (!startA || !endA) return [];
  const [normStartA, normEndA] = startA <= endA ? [startA, endA] : [endA, startA];

  return list.filter((p) => {
    if (!p || !p.id || (excludePeriodId && p.id === excludePeriodId)) return false;
    const startB = normalizeJalaliComparable(p.startDate);
    const endB = normalizeJalaliComparable(p.endDate);
    if (!startB || !endB) return false;
    const [normStartB, normEndB] = startB <= endB ? [startB, endB] : [endB, startB];
    return normStartA <= normEndB && normStartB <= normEndA;
  });
}

/**
 * Cleanly deletes a fiscal period and ONLY its own isolated data (zero cross-period leakage or auto-merging).
 */
export function purgePeriodData(
  db: AppDatabase,
  targetPeriodId: string
): { updatedDb: AppDatabase; nextPeriodId: string; removedCount: number } {
  const remainingPeriods = (db.periods || []).filter((p) => p.id !== targetPeriodId);
  const nextPeriodId =
    db.selectedPeriodId === targetPeriodId
      ? remainingPeriods[0]?.id || ''
      : db.selectedPeriodId || remainingPeriods[0]?.id || '';

  const nextDb: any = {
    ...db,
    periods: remainingPeriods,
    selectedPeriodId: nextPeriodId,
  };

  let removedCount = 0;

  for (const key of ISOLATED_ARRAY_COLLECTIONS) {
    const arr = db[key];
    if (!Array.isArray(arr)) continue;
    const filtered = arr.filter((item: any) => item?.periodId !== targetPeriodId);
    removedCount += arr.length - filtered.length;
    nextDb[key] = filtered;
  }

  // Clean period-keyed maps
  const cleanRecordMap = <T,>(rec?: Record<string, T>): Record<string, T> | undefined => {
    if (!rec || typeof rec !== 'object') return rec;
    if (!(targetPeriodId in rec)) return rec;
    const clone = { ...rec };
    delete clone[targetPeriodId];
    return clone;
  };

  if (db.payrollCalculationRulesByPeriod) {
    nextDb.payrollCalculationRulesByPeriod = cleanRecordMap(db.payrollCalculationRulesByPeriod);
  }
  if (db.barcodeSettingsByPeriod) {
    nextDb.barcodeSettingsByPeriod = cleanRecordMap(db.barcodeSettingsByPeriod);
  }
  if (db.productionPlanningSettingsByPeriod) {
    nextDb.productionPlanningSettingsByPeriod = cleanRecordMap(db.productionPlanningSettingsByPeriod);
  }
  if (db.personnelCapabilitiesByPeriod) {
    nextDb.personnelCapabilitiesByPeriod = cleanRecordMap(db.personnelCapabilitiesByPeriod);
  }
  if (db.payrollManualOverrides && typeof db.payrollManualOverrides === 'object') {
    const cleanedOverrides: typeof db.payrollManualOverrides = {};
    for (const [k, v] of Object.entries(db.payrollManualOverrides)) {
      if (!k.startsWith(`${targetPeriodId}_`) && !k.startsWith(`${targetPeriodId}-`) && k !== targetPeriodId) {
        cleanedOverrides[k] = v;
      }
    }
    nextDb.payrollManualOverrides = cleanedOverrides;
  }

  return { updatedDb: nextDb as AppDatabase, nextPeriodId, removedCount };
}

/**
 * Returns summary counts of records inside a given period (for deletion preview & period info).
 */
export function getPeriodRecordCounts(db: AppDatabase, periodId: string) {
  const count = (arr?: any[]) =>
    Array.isArray(arr) ? arr.filter((x) => x && x.periodId === periodId).length : 0;

  return {
    items: count(db.items),
    products: count(db.products),
    formulas: count(db.productFormulas),
    personnel: count(db.personnel),
    customers: count(db.customers),
    suppliers: count(db.suppliers),
    salesTransactions: count(db.salesTransactions) + count(db.productSales),
    purchaseInvoices: count(db.purchaseInvoices),
    treasuryDocs:
      count(db.treasuryReceipts) +
      count(db.treasuryPayments) +
      count(db.barterTransactions) +
      count(db.counterpartySettlements) +
      count(db.cashierShiftCloseouts),
    stockCounts: count(db.stockCounts),
    total: ISOLATED_ARRAY_COLLECTIONS.reduce((sum, key) => sum + count(db[key] as any[]), 0),
  };
}

/**
 * Builds a deterministic remapping table (`oldId -> simpleId`) for a collection.
 * Already-simple unique IDs (`prefix-N`) are preserved untouched so repeated runs are pure no-ops.
 */
function buildCollectionIdMap(
  arr: any[] | undefined,
  prefix: string
): { map: Map<string, string>; changed: boolean; normalized: any[] } {
  if (!Array.isArray(arr) || arr.length === 0) {
    return { map: new Map(), changed: false, normalized: Array.isArray(arr) ? arr : [] };
  }

  // First pass: check if all IDs are already clean, unique simple IDs
  const seenClean = new Set<string>();
  let needsRemap = false;
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (!isSimpleId(rawId, prefix) || seenClean.has(rawId) || rawId !== item.id) {
      needsRemap = true;
      break;
    }
    seenClean.add(rawId);
  }

  if (!needsRemap) {
    return { map: new Map(), changed: false, normalized: arr };
  }

  // Collect all valid unique simple IDs first so we preserve them
  const preservedIds = new Set<string>();
  const keptIndices = new Set<number>();
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (isSimpleId(rawId, prefix) && !preservedIds.has(rawId)) {
      preservedIds.add(rawId);
      keptIndices.add(i);
    }
  }

  const nextId = createSimpleIdGenerator(Array.from(preservedIds), prefix);
  const map = new Map<string, string>();
  const normalized = arr.map((item, idx) => {
    if (!item || typeof item !== 'object') return item;
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (keptIndices.has(idx)) {
      return rawId === item.id ? item : { ...item, id: rawId };
    }
    const newId = nextId();
    if (rawId && !map.has(rawId)) {
      map.set(rawId, newId);
    }
    return { ...item, id: newId };
  });

  return { map, changed: true, normalized };
}

function remapVal(val: string | undefined, map: Map<string, string>): string | undefined {
  if (!val || map.size === 0) return val;
  return map.get(val) ?? val;
}

function remapList(list: string[] | undefined, map: Map<string, string>): string[] | undefined {
  if (!Array.isArray(list) || map.size === 0) return list;
  let changed = false;
  const next = list.map((id) => {
    const mapped = map.get(id);
    if (mapped && mapped !== id) {
      changed = true;
      return mapped;
    }
    return id;
  });
  return changed ? next : list;
}

/**
 * Lossless, idempotent migration pass:
 * 1. Backfills missing `periodId` on legacy isolated records using the first/selected period so NO existing data is lost.
 * 2. Rebuilds any legacy/complex primary keys (`Date.now()`, random hashes, old formats) to clean `prefix-N` IDs.
 * 3. Atomically updates EVERY foreign-key reference across the entire database so zero links ever break.
 */
export function migrateLegacyKeysAndPeriodIsolation(db: AppDatabase): {
  db: AppDatabase;
  migrated: boolean;
} {
  let working: any = { ...db };
  let migrated = false;

  // ------------------------------------------------------------------
  // STEP 1: Ensure every isolated record has an explicit periodId
  // ------------------------------------------------------------------
  const periods: Period[] = Array.isArray(working.periods) ? working.periods : [];
  const fallbackPeriodId = working.selectedPeriodId || periods[0]?.id || 'p-1';

  // Map chequeBookId -> periodId before backfilling chequeLeaves
  const chequeBookPeriodById = new Map<string, string>();
  if (Array.isArray(working.chequeBooks)) {
    for (const cb of working.chequeBooks) {
      if (cb?.id) {
        chequeBookPeriodById.set(cb.id, cb.periodId || fallbackPeriodId);
      }
    }
  }

  for (const key of ISOLATED_ARRAY_COLLECTIONS) {
    const arr = working[key];
    if (!Array.isArray(arr) || arr.length === 0) continue;
    let needsPeriodBackfill = false;
    for (let i = 0; i < arr.length; i++) {
      const rec = arr[i];
      if (rec && typeof rec === 'object' && (!rec.periodId || !String(rec.periodId).trim())) {
        needsPeriodBackfill = true;
        break;
      }
    }
    if (needsPeriodBackfill) {
      migrated = true;
      working[key] = arr.map((rec: any) => {
        if (!rec || typeof rec !== 'object') return rec;
        if (rec.periodId && String(rec.periodId).trim()) return rec;
        let inferredPeriodId = fallbackPeriodId;
        if (key === 'chequeLeaves' && rec.chequeBookId) {
          inferredPeriodId = chequeBookPeriodById.get(rec.chequeBookId) || fallbackPeriodId;
        }
        return { ...rec, periodId: inferredPeriodId };
      });
    }
  }

  // Backfill period-scoped singleton settings into period maps once (without duplicating across new periods)
  if (!working.payrollCalculationRulesByPeriod && working.payrollCalculationRules) {
    migrated = true;
    working.payrollCalculationRulesByPeriod = {
      [fallbackPeriodId]: working.payrollCalculationRules,
    };
  }
  if (!working.barcodeSettingsByPeriod && working.barcodeSettings) {
    migrated = true;
    working.barcodeSettingsByPeriod = {
      [fallbackPeriodId]: working.barcodeSettings,
    };
  }
  if (!working.productionPlanningSettingsByPeriod && working.productionPlanningSettings) {
    migrated = true;
    const ps = working.productionPlanningSettings;
    const psPeriodId = ps.periodId || fallbackPeriodId;
    working.productionPlanningSettingsByPeriod = {
      [psPeriodId]: { ...ps, periodId: psPeriodId },
    };
  }
  // Recover personnelCapabilitiesByPeriod immutably if missing OR empty for a period
  {
    const existingByPeriodRaw =
      working.personnelCapabilitiesByPeriod && typeof working.personnelCapabilitiesByPeriod === 'object'
        ? working.personnelCapabilitiesByPeriod
        : {};
    const nextByPeriod: Record<string, Record<string, string[]>> = {};
    for (const [pid, capMap] of Object.entries(existingByPeriodRaw as Record<string, Record<string, string[]>>)) {
      if (capMap && typeof capMap === 'object') {
        const clonedPeriodMap: Record<string, string[]> = {};
        for (const [code, list] of Object.entries(capMap)) {
          clonedPeriodMap[code] = Array.isArray(list) ? [...list] : [];
        }
        nextByPeriod[pid] = clonedPeriodMap;
      }
    }

    let capsMigrated = false;

    // 1) Recover legacy flat `personnelCapabilities` into `fallbackPeriodId` if missing or empty
    if (
      working.personnelCapabilities &&
      typeof working.personnelCapabilities === 'object' &&
      Object.keys(working.personnelCapabilities).length > 0
    ) {
      const currentFallbackMap = nextByPeriod[fallbackPeriodId];
      const hasEntriesInFallback =
        currentFallbackMap &&
        Object.values(currentFallbackMap).some((arr) => Array.isArray(arr) && arr.length > 0);
      if (!hasEntriesInFallback) {
        const fallbackPersonnelCodes = new Set(
          (Array.isArray(working.personnel) ? working.personnel : [])
            .filter((p: any) => p && (!p.periodId || p.periodId === fallbackPeriodId) && p.employeeCode)
            .map((p: any) => String(p.employeeCode).trim())
        );
        const recovered: Record<string, string[]> = { ...(currentFallbackMap || {}) };
        for (const [code, list] of Object.entries(working.personnelCapabilities as Record<string, string[]>)) {
          const cleanCode = String(code).trim();
          if (!cleanCode || !Array.isArray(list) || list.length === 0) continue;
          if (fallbackPersonnelCodes.size === 0 || fallbackPersonnelCodes.has(cleanCode)) {
            recovered[cleanCode] = [...list];
          }
        }
        if (Object.keys(recovered).length > 0) {
          nextByPeriod[fallbackPeriodId] = recovered;
          capsMigrated = true;
        }
      }
    }

    // 2) Recover from per-period `personnel[].capabilities` (e.g., imported via Capability_Matrix)
    //    when a period's entry in personnelCapabilitiesByPeriod is missing or empty.
    if (Array.isArray(working.personnel) && working.personnel.length > 0) {
      const periodIdsToCheck = new Set<string>(periods.map((p) => p.id));
      for (const p of working.personnel) {
        if (p?.periodId) periodIdsToCheck.add(String(p.periodId));
      }
      for (const pid of periodIdsToCheck) {
        const existingMap = nextByPeriod[pid] || {};
        const periodPersonnel = working.personnel.filter(
          (p: any) => p && (p.periodId || fallbackPeriodId) === pid && p.employeeCode
        );
        let periodUpdated = false;
        const clonedPeriodMap: Record<string, string[]> = { ...existingMap };
        for (const emp of periodPersonnel) {
          const code = String(emp.employeeCode).trim();
          if (!code) continue;
          const existingList = clonedPeriodMap[code];
          if ((!Array.isArray(existingList) || existingList.length === 0) && Array.isArray(emp.capabilities) && emp.capabilities.length > 0) {
            clonedPeriodMap[code] = [...emp.capabilities];
            periodUpdated = true;
          }
        }
        if (periodUpdated) {
          nextByPeriod[pid] = clonedPeriodMap;
          capsMigrated = true;
        }
      }
    }

    if (capsMigrated || (!working.personnelCapabilitiesByPeriod && Object.keys(nextByPeriod).length > 0)) {
      migrated = true;
      working.personnelCapabilitiesByPeriod = nextByPeriod;
    }
  }

  // ------------------------------------------------------------------
  // STEP 2: Build complete oldId -> simpleId maps for all collections
  // ------------------------------------------------------------------
  const collectionsToMigrate: Array<keyof AppDatabase> = [
    'periods',
    'roles',
    'users',
    ...ISOLATED_ARRAY_COLLECTIONS,
  ];

  const maps = new Map<string, Map<string, string>>();
  let anyIdChanged = false;

  for (const key of collectionsToMigrate) {
    const arr = working[key];
    if (!Array.isArray(arr) || arr.length === 0) continue;
    const prefix = getPrefixForCollection(key);
    const { map, changed, normalized } = buildCollectionIdMap(arr, prefix);
    if (changed) {
      anyIdChanged = true;
      migrated = true;
      working[key] = normalized;
    }
    if (map.size > 0) {
      maps.set(String(key), map);
    }
  }

  // Also simplify nested IDs inside barcodeSettingsByPeriod / productionPlanningSettingsByPeriod
  if (working.barcodeSettingsByPeriod && typeof working.barcodeSettingsByPeriod === 'object') {
    const nextBarcodeMap: Record<string, BarcodeSettings> = {};
    let barcodeChanged = false;
    for (const [pid, cfg] of Object.entries(working.barcodeSettingsByPeriod as Record<string, BarcodeSettings>)) {
      if (cfg && Array.isArray(cfg.profiles)) {
        const res = buildCollectionIdMap(cfg.profiles, COLLECTION_ID_PREFIXES.barcodeProfiles);
        if (res.changed) {
          barcodeChanged = true;
          nextBarcodeMap[pid] = { ...cfg, profiles: res.normalized };
        } else {
          nextBarcodeMap[pid] = cfg;
        }
      } else {
        nextBarcodeMap[pid] = cfg;
      }
    }
    if (barcodeChanged) {
      migrated = true;
      working.barcodeSettingsByPeriod = nextBarcodeMap;
    }
  }

  // ------------------------------------------------------------------
  // STEP 3: Rewrite ALL foreign-key references atomically
  // ------------------------------------------------------------------
  if (anyIdChanged) {
    const getMap = (k: keyof AppDatabase): Map<string, string> => maps.get(String(k)) || new Map();

    const periodMap = getMap('periods');
    const userMap = getMap('users');
    const itemCatMap = getMap('itemCategories');
    const warehouseMap = getMap('warehouses');
    const itemMap = getMap('items');
    const auditMap = getMap('stockCountAudits');
    const supplierMap = getMap('suppliers');
    const custCatMap = getMap('customerCategories');
    const customerMap = getMap('customers');
    const deptMap = getMap('departments');
    const prodCatMap = getMap('productCategories');
    const productMap = getMap('products');
    const salesPeriodMap = getMap('salesPeriods');
    const procOrderMap = getMap('procurementOrders');
    const bankMap = getMap('bankAccounts');
    const cashDrawerMap = getMap('cashDrawers');
    const posMap = getMap('posTerminals');
    const cashierMap = getMap('cashiers');
    const chequeBookMap = getMap('chequeBooks');
    const chequeLeafMap = getMap('chequeLeaves');
    const receiptMap = getMap('treasuryReceipts');
    const paymentMap = getMap('treasuryPayments');
    const persCatMap = getMap('personnelCategories');
    const personnelMap = getMap('personnel');
    const contractMap = getMap('personnelContracts');
    const payrollPeriodMap = getMap('payrollPeriods');
    const sectionMap = getMap('productionSections');
    const orgPosMap = getMap('orgPositions');

    // 3.1 Remap periodId across EVERY isolated collection & selectedPeriodId & period maps
    if (periodMap.size > 0) {
      if (working.selectedPeriodId) {
        working.selectedPeriodId = remapVal(working.selectedPeriodId, periodMap);
      }

      for (const key of ISOLATED_ARRAY_COLLECTIONS) {
        const arr = working[key];
        if (!Array.isArray(arr) || arr.length === 0) continue;
        working[key] = arr.map((rec: any) => {
          if (!rec || typeof rec !== 'object' || !rec.periodId) return rec;
          const mappedPid = periodMap.get(rec.periodId);
          return mappedPid && mappedPid !== rec.periodId ? { ...rec, periodId: mappedPid } : rec;
        });
      }

      const remapPeriodDict = <T,>(dict?: Record<string, T>): Record<string, T> | undefined => {
        if (!dict || typeof dict !== 'object') return dict;
        const out: Record<string, T> = {};
        for (const [k, v] of Object.entries(dict)) {
          const mappedK = periodMap.get(k) || k;
          if (v && typeof v === 'object' && 'periodId' in (v as any)) {
            out[mappedK] = { ...(v as any), periodId: mappedK };
          } else {
            out[mappedK] = v;
          }
        }
        return out;
      };

      working.payrollCalculationRulesByPeriod = remapPeriodDict(working.payrollCalculationRulesByPeriod);
      working.barcodeSettingsByPeriod = remapPeriodDict(working.barcodeSettingsByPeriod);
      working.productionPlanningSettingsByPeriod = remapPeriodDict(working.productionPlanningSettingsByPeriod);
      working.personnelCapabilitiesByPeriod = remapPeriodDict(working.personnelCapabilitiesByPeriod);

      if (working.productionPlanningSettings?.periodId) {
        working.productionPlanningSettings = {
          ...working.productionPlanningSettings,
          periodId: remapVal(working.productionPlanningSettings.periodId, periodMap),
        };
      }

      if (working.payrollManualOverrides && typeof working.payrollManualOverrides === 'object') {
        const nextOverrides: Record<string, any> = {};
        for (const [k, v] of Object.entries(working.payrollManualOverrides)) {
          let newKey = k;
          for (const [oldPid, newPid] of periodMap.entries()) {
            if (k === oldPid) {
              newKey = newPid;
              break;
            }
            if (k.startsWith(`${oldPid}_`)) {
              newKey = `${newPid}_${k.slice(oldPid.length + 1)}`;
              break;
            }
            if (k.startsWith(`${oldPid}-`)) {
              newKey = `${newPid}-${k.slice(oldPid.length + 1)}`;
              break;
            }
          }
          nextOverrides[newKey] = v;
        }
        working.payrollManualOverrides = nextOverrides;
      }

      if (working.digitalMenu?.periodId) {
        working.digitalMenu = {
          ...working.digitalMenu,
          periodId: remapVal(working.digitalMenu.periodId, periodMap),
        };
      }
    }

    // 3.2 currentUser
    if (userMap.size > 0 && working.currentUser?.id) {
      working.currentUser = {
        ...working.currentUser,
        id: remapVal(working.currentUser.id, userMap),
      };
    }

    // 3.3 items -> categoryId, warehouse
    if ((itemCatMap.size > 0 || warehouseMap.size > 0) && Array.isArray(working.items)) {
      working.items = working.items.map((item: any) => ({
        ...item,
        categoryId: remapVal(item.categoryId, itemCatMap) || item.categoryId,
        warehouse: item.warehouse ? remapVal(item.warehouse, warehouseMap) : item.warehouse,
      }));
    }

    // 3.4 suppliers -> suppliedItemIds
    if (itemMap.size > 0 && Array.isArray(working.suppliers)) {
      working.suppliers = working.suppliers.map((sup: any) => ({
        ...sup,
        suppliedItemIds: remapList(sup.suppliedItemIds, itemMap) || sup.suppliedItemIds,
      }));
    }

    // 3.5 purchaseInvoices -> supplierId, items[].itemId
    if ((supplierMap.size > 0 || itemMap.size > 0) && Array.isArray(working.purchaseInvoices)) {
      working.purchaseInvoices = working.purchaseInvoices.map((inv: any) => ({
        ...inv,
        supplierId: remapVal(inv.supplierId, supplierMap) || inv.supplierId,
        items: Array.isArray(inv.items)
          ? inv.items.map((line: any) => ({
              ...line,
              itemId: remapVal(line.itemId, itemMap) || line.itemId,
            }))
          : inv.items,
      }));
    }

    // 3.6 stockCounts -> auditId, itemId, warehouse
    if ((auditMap.size > 0 || itemMap.size > 0 || warehouseMap.size > 0) && Array.isArray(working.stockCounts)) {
      working.stockCounts = working.stockCounts.map((sc: any) => ({
        ...sc,
        auditId: remapVal(sc.auditId, auditMap) || sc.auditId,
        itemId: remapVal(sc.itemId, itemMap) || sc.itemId,
        warehouse: sc.warehouse ? remapVal(sc.warehouse, warehouseMap) : sc.warehouse,
      }));
    }

    // 3.7 productCategories -> departmentId
    if (deptMap.size > 0 && Array.isArray(working.productCategories)) {
      working.productCategories = working.productCategories.map((pc: any) => ({
        ...pc,
        departmentId: pc.departmentId ? remapVal(pc.departmentId, deptMap) : pc.departmentId,
      }));
    }

    // 3.8 products -> categoryId
    if (prodCatMap.size > 0 && Array.isArray(working.products)) {
      working.products = working.products.map((p: any) => ({
        ...p,
        categoryId: remapVal(p.categoryId, prodCatMap) || p.categoryId,
      }));
    }

    // 3.9 productSales -> salesPeriodId, productId
    if ((salesPeriodMap.size > 0 || productMap.size > 0) && Array.isArray(working.productSales)) {
      working.productSales = working.productSales.map((ps: any) => ({
        ...ps,
        salesPeriodId: remapVal(ps.salesPeriodId, salesPeriodMap) || ps.salesPeriodId,
        productId: remapVal(ps.productId, productMap) || ps.productId,
      }));
    }

    // 3.10 salesTransactions -> productId, categoryId
    if ((productMap.size > 0 || prodCatMap.size > 0) && Array.isArray(working.salesTransactions)) {
      working.salesTransactions = working.salesTransactions.map((tx: any) => ({
        ...tx,
        productId: tx.productId ? remapVal(tx.productId, productMap) : tx.productId,
        categoryId: tx.categoryId ? remapVal(tx.categoryId, prodCatMap) : tx.categoryId,
      }));
    }

    // 3.11 unitConversions -> rawMaterialId
    if (itemMap.size > 0 && Array.isArray(working.unitConversions)) {
      working.unitConversions = working.unitConversions.map((uc: any) => ({
        ...uc,
        rawMaterialId: remapVal(uc.rawMaterialId, itemMap) || uc.rawMaterialId,
      }));
    }

    // 3.12 productFormulas -> productId (only if storing old ID rather than accountId), ingredients[].rawMaterialId & batchSpec.ingredients[].rawMaterialId
    if ((productMap.size > 0 || itemMap.size > 0) && Array.isArray(working.productFormulas)) {
      const remapFormulaItems = (list: any[]) =>
        list.map((ing: any) => ({
          ...ing,
          rawMaterialId:
            itemMap.get(ing.rawMaterialId) ||
            productMap.get(ing.rawMaterialId) ||
            ing.rawMaterialId,
        }));
      working.productFormulas = working.productFormulas.map((f: any) => ({
        ...f,
        productId: productMap.get(f.productId) || f.productId,
        ingredients: Array.isArray(f.ingredients) ? remapFormulaItems(f.ingredients) : f.ingredients,
        packagingItems: Array.isArray(f.packagingItems) ? remapFormulaItems(f.packagingItems) : f.packagingItems,
        productionSectionId: f.productionSectionId
          ? sectionMap.get(f.productionSectionId) || f.productionSectionId
          : f.productionSectionId,
        stages: Array.isArray(f.stages)
          ? f.stages.map((st: any) => ({
              ...st,
              ingredients: Array.isArray(st.ingredients) ? remapFormulaItems(st.ingredients) : st.ingredients,
              linkedWipProductId: st.linkedWipProductId
                ? productMap.get(st.linkedWipProductId) || st.linkedWipProductId
                : st.linkedWipProductId,
              laborSectionId: st.laborSectionId
                ? sectionMap.get(st.laborSectionId) || st.laborSectionId
                : st.laborSectionId,
            }))
          : f.stages,
        batchSpec:
          f.batchSpec && Array.isArray(f.batchSpec.ingredients)
            ? {
                ...f.batchSpec,
                ingredients: remapFormulaItems(f.batchSpec.ingredients),
              }
            : f.batchSpec,
      }));
    }

    // 3.13 dailyProductionSegments -> productId
    if (productMap.size > 0 && Array.isArray(working.dailyProductionSegments)) {
      working.dailyProductionSegments = working.dailyProductionSegments.map((seg: any) => ({
        ...seg,
        productId: remapVal(seg.productId, productMap) || seg.productId,
      }));
    }

    // 3.14 productionPlanningSettings & orders -> productId
    if (productMap.size > 0) {
      const remapProdSettings = (ps: any) => {
        if (!ps || !Array.isArray(ps.productAssignments)) return ps;
        return {
          ...ps,
          productAssignments: ps.productAssignments.map((pa: any) => ({
            ...pa,
            productId: remapVal(pa.productId, productMap) || pa.productId,
          })),
        };
      };
      if (working.productionPlanningSettings) {
        working.productionPlanningSettings = remapProdSettings(working.productionPlanningSettings);
      }
      if (working.productionPlanningSettingsByPeriod) {
        const nextMap: Record<string, any> = {};
        for (const [k, v] of Object.entries(working.productionPlanningSettingsByPeriod)) {
          nextMap[k] = remapProdSettings(v);
        }
        working.productionPlanningSettingsByPeriod = nextMap;
      }
      if (Array.isArray(working.productionPlanningOrders)) {
        working.productionPlanningOrders = working.productionPlanningOrders.map((ord: any) => ({
          ...ord,
          items: Array.isArray(ord.items)
            ? ord.items.map((it: any) => ({
                ...it,
                productId: remapVal(it.productId, productMap) || it.productId,
              }))
            : ord.items,
        }));
      }
    }

    // 3.14b dailyDepartmentOrders -> items[].productId, items[].departmentId, departmentTracking keys
    if ((productMap.size > 0 || deptMap.size > 0) && Array.isArray(working.dailyDepartmentOrders)) {
      working.dailyDepartmentOrders = working.dailyDepartmentOrders.map((ord: any) => {
        const nextItems = Array.isArray(ord.items)
          ? ord.items.map((it: any) => ({
              ...it,
              productId: it.productId ? remapVal(it.productId, productMap) : it.productId,
              departmentId: it.departmentId ? remapVal(it.departmentId, deptMap) : it.departmentId,
            }))
          : ord.items;
        let nextTracking = ord.departmentTracking;
        if (deptMap.size > 0 && ord.departmentTracking && typeof ord.departmentTracking === 'object') {
          const remapped: Record<string, any> = {};
          for (const [k, rec] of Object.entries(ord.departmentTracking as Record<string, any>)) {
            const newDeptId = remapVal(k, deptMap) || k;
            remapped[newDeptId] = rec && typeof rec === 'object'
              ? { ...rec, departmentId: newDeptId }
              : rec;
          }
          nextTracking = remapped;
        }
        return {
          ...ord,
          items: nextItems,
          departmentTracking: nextTracking,
        };
      });
    }

    // 3.14c endOfDaySurplusRecords -> productId, departmentId
    if ((productMap.size > 0 || deptMap.size > 0) && Array.isArray(working.endOfDaySurplusRecords)) {
      working.endOfDaySurplusRecords = working.endOfDaySurplusRecords.map((rec: any) => ({
        ...rec,
        productId: rec.productId ? remapVal(rec.productId, productMap) : rec.productId,
        departmentId: rec.departmentId ? remapVal(rec.departmentId, deptMap) : rec.departmentId,
      }));
    }

    // 3.15 procurementOrders -> supplierId, items[].rawMaterialId/productId/supplierId/carriedOver*
    if (
      (supplierMap.size > 0 || itemMap.size > 0 || productMap.size > 0 || procOrderMap.size > 0) &&
      Array.isArray(working.procurementOrders)
    ) {
      working.procurementOrders = working.procurementOrders.map((ord: any) => ({
        ...ord,
        supplierId: ord.supplierId ? remapVal(ord.supplierId, supplierMap) : ord.supplierId,
        items: Array.isArray(ord.items)
          ? ord.items.map((line: any) => ({
              ...line,
              rawMaterialId: line.rawMaterialId ? remapVal(line.rawMaterialId, itemMap) : line.rawMaterialId,
              productId: line.productId ? remapVal(line.productId, productMap) : line.productId,
              supplierId: line.supplierId ? remapVal(line.supplierId, supplierMap) : line.supplierId,
              carriedOverFromOrderId: line.carriedOverFromOrderId
                ? remapVal(line.carriedOverFromOrderId, procOrderMap)
                : line.carriedOverFromOrderId,
              carriedOverToOrderId: line.carriedOverToOrderId
                ? remapVal(line.carriedOverToOrderId, procOrderMap)
                : line.carriedOverToOrderId,
            }))
          : ord.items,
      }));
    }

    // 3.16 customers -> categoryId, preferredProductIds
    if ((custCatMap.size > 0 || productMap.size > 0) && Array.isArray(working.customers)) {
      working.customers = working.customers.map((c: any) => ({
        ...c,
        categoryId: c.categoryId ? remapVal(c.categoryId, custCatMap) : c.categoryId,
        preferredProductIds: remapList(c.preferredProductIds, productMap),
      }));
    }

    // 3.17 customerProductionOrders -> customerId, customerCategoryId, treasuryReceiptId, items[].productId/departmentId
    if (
      (customerMap.size > 0 ||
        custCatMap.size > 0 ||
        receiptMap.size > 0 ||
        productMap.size > 0 ||
        deptMap.size > 0) &&
      Array.isArray(working.customerProductionOrders)
    ) {
      working.customerProductionOrders = working.customerProductionOrders.map((o: any) => ({
        ...o,
        customerId: o.customerId ? remapVal(o.customerId, customerMap) : o.customerId,
        customerCategoryId: o.customerCategoryId ? remapVal(o.customerCategoryId, custCatMap) : o.customerCategoryId,
        treasuryReceiptId: o.treasuryReceiptId ? remapVal(o.treasuryReceiptId, receiptMap) : o.treasuryReceiptId,
        items: Array.isArray(o.items)
          ? o.items.map((it: any) => ({
              ...it,
              productId: it.productId ? remapVal(it.productId, productMap) : it.productId,
              departmentId: it.departmentId ? remapVal(it.departmentId, deptMap) : it.departmentId,
            }))
          : o.items,
      }));
    }

    // 3.18 Treasury entities cross-links
    if (posMap.size > 0 && Array.isArray(working.bankAccounts)) {
      working.bankAccounts = working.bankAccounts.map((b: any) => ({
        ...b,
        posTerminalIds: remapList(b.posTerminalIds, posMap),
      }));
    }
    if (cashierMap.size > 0 && Array.isArray(working.cashDrawers)) {
      working.cashDrawers = working.cashDrawers.map((cd: any) => ({
        ...cd,
        cashierId: cd.cashierId ? remapVal(cd.cashierId, cashierMap) : cd.cashierId,
      }));
    }
    if ((bankMap.size > 0 || cashDrawerMap.size > 0) && Array.isArray(working.posTerminals)) {
      working.posTerminals = working.posTerminals.map((pt: any) => ({
        ...pt,
        bankAccountId: remapVal(pt.bankAccountId, bankMap) || pt.bankAccountId,
        cashDrawerId: pt.cashDrawerId ? remapVal(pt.cashDrawerId, cashDrawerMap) : pt.cashDrawerId,
      }));
    }
    if (cashDrawerMap.size > 0 && Array.isArray(working.cashiers)) {
      working.cashiers = working.cashiers.map((c: any) => ({
        ...c,
        defaultCashDrawerId: c.defaultCashDrawerId
          ? remapVal(c.defaultCashDrawerId, cashDrawerMap)
          : c.defaultCashDrawerId,
      }));
    }
    if (bankMap.size > 0 && Array.isArray(working.chequeBooks)) {
      working.chequeBooks = working.chequeBooks.map((cb: any) => ({
        ...cb,
        bankAccountId: remapVal(cb.bankAccountId, bankMap) || cb.bankAccountId,
      }));
    }
    if (
      (chequeBookMap.size > 0 || bankMap.size > 0 || paymentMap.size > 0 || supplierMap.size > 0 || personnelMap.size > 0) &&
      Array.isArray(working.chequeLeaves)
    ) {
      working.chequeLeaves = working.chequeLeaves.map((leaf: any) => ({
        ...leaf,
        chequeBookId: remapVal(leaf.chequeBookId, chequeBookMap) || leaf.chequeBookId,
        bankAccountId: remapVal(leaf.bankAccountId, bankMap) || leaf.bankAccountId,
        paymentId: leaf.paymentId ? remapVal(leaf.paymentId, paymentMap) : leaf.paymentId,
        beneficiaryId:
          leaf.beneficiaryType === 'supplier'
            ? remapVal(leaf.beneficiaryId, supplierMap)
            : leaf.beneficiaryType === 'personnel'
              ? remapVal(leaf.beneficiaryId, personnelMap)
              : leaf.beneficiaryId,
      }));
    }
    if (
      (customerMap.size > 0 ||
        supplierMap.size > 0 ||
        cashDrawerMap.size > 0 ||
        posMap.size > 0 ||
        bankMap.size > 0 ||
        cashierMap.size > 0) &&
      Array.isArray(working.treasuryReceipts)
    ) {
      working.treasuryReceipts = working.treasuryReceipts.map((r: any) => ({
        ...r,
        counterpartyId:
          r.counterpartyType === 'customer'
            ? remapVal(r.counterpartyId, customerMap)
            : r.counterpartyType === 'supplier'
              ? remapVal(r.counterpartyId, supplierMap)
              : r.counterpartyId,
        cashDrawerId: r.cashDrawerId ? remapVal(r.cashDrawerId, cashDrawerMap) : r.cashDrawerId,
        posTerminalId: r.posTerminalId ? remapVal(r.posTerminalId, posMap) : r.posTerminalId,
        bankAccountId: r.bankAccountId ? remapVal(r.bankAccountId, bankMap) : r.bankAccountId,
        cashierId: r.cashierId ? remapVal(r.cashierId, cashierMap) : r.cashierId,
      }));
    }
    if (
      (supplierMap.size > 0 ||
        customerMap.size > 0 ||
        personnelMap.size > 0 ||
        cashDrawerMap.size > 0 ||
        bankMap.size > 0 ||
        cashierMap.size > 0 ||
        chequeBookMap.size > 0 ||
        chequeLeafMap.size > 0) &&
      Array.isArray(working.treasuryPayments)
    ) {
      working.treasuryPayments = working.treasuryPayments.map((p: any) => ({
        ...p,
        beneficiaryId:
          p.beneficiaryType === 'supplier'
            ? remapVal(p.beneficiaryId, supplierMap)
            : p.beneficiaryType === 'customer'
              ? remapVal(p.beneficiaryId, customerMap)
              : p.beneficiaryType === 'personnel'
                ? remapVal(p.beneficiaryId, personnelMap)
                : p.beneficiaryId,
        cashDrawerId: p.cashDrawerId ? remapVal(p.cashDrawerId, cashDrawerMap) : p.cashDrawerId,
        bankAccountId: p.bankAccountId ? remapVal(p.bankAccountId, bankMap) : p.bankAccountId,
        cashierId: p.cashierId ? remapVal(p.cashierId, cashierMap) : p.cashierId,
        chequeDetails: p.chequeDetails
          ? {
              ...p.chequeDetails,
              chequeBookId: p.chequeDetails.chequeBookId
                ? remapVal(p.chequeDetails.chequeBookId, chequeBookMap)
                : p.chequeDetails.chequeBookId,
              chequeLeafId: p.chequeDetails.chequeLeafId
                ? remapVal(p.chequeDetails.chequeLeafId, chequeLeafMap)
                : p.chequeDetails.chequeLeafId,
            }
          : p.chequeDetails,
      }));
    }
    if ((customerMap.size > 0 || supplierMap.size > 0) && Array.isArray(working.barterTransactions)) {
      working.barterTransactions = working.barterTransactions.map((b: any) => ({
        ...b,
        partyAId:
          b.partyAType === 'customer'
            ? remapVal(b.partyAId, customerMap)
            : b.partyAType === 'supplier'
              ? remapVal(b.partyAId, supplierMap)
              : b.partyAId,
        partyBId:
          b.partyBType === 'customer'
            ? remapVal(b.partyBId, customerMap)
            : b.partyBType === 'supplier'
              ? remapVal(b.partyBId, supplierMap)
              : b.partyBId,
      }));
    }
    if (
      (customerMap.size > 0 || supplierMap.size > 0 || bankMap.size > 0 || cashDrawerMap.size > 0 || posMap.size > 0) &&
      Array.isArray(working.counterpartySettlements)
    ) {
      working.counterpartySettlements = working.counterpartySettlements.map((s: any) => ({
        ...s,
        partyId:
          s.partyType === 'customer'
            ? remapVal(s.partyId, customerMap) || s.partyId
            : remapVal(s.partyId, supplierMap) || s.partyId,
        bankAccountId: s.bankAccountId ? remapVal(s.bankAccountId, bankMap) : s.bankAccountId,
        cashDrawerId: s.cashDrawerId ? remapVal(s.cashDrawerId, cashDrawerMap) : s.cashDrawerId,
        posTerminalId: s.posTerminalId ? remapVal(s.posTerminalId, posMap) : s.posTerminalId,
      }));
    }
    if (
      (cashierMap.size > 0 || cashDrawerMap.size > 0 || bankMap.size > 0) &&
      Array.isArray(working.cashierShiftCloseouts)
    ) {
      working.cashierShiftCloseouts = working.cashierShiftCloseouts.map((c: any) => ({
        ...c,
        cashierId: remapVal(c.cashierId, cashierMap) || c.cashierId,
        cashDrawerId: remapVal(c.cashDrawerId, cashDrawerMap) || c.cashDrawerId,
        bankAccountId: c.bankAccountId ? remapVal(c.bankAccountId, bankMap) : c.bankAccountId,
      }));
    }

    // 3.19 Personnel, Payroll, Attendance & Sections
    if ((persCatMap.size > 0 || sectionMap.size > 0) && Array.isArray(working.personnel)) {
      working.personnel = working.personnel.map((emp: any) => ({
        ...emp,
        personnelCategoryId: emp.personnelCategoryId
          ? remapVal(emp.personnelCategoryId, persCatMap)
          : emp.personnelCategoryId,
        fixedShiftId: emp.fixedShiftId ? remapVal(emp.fixedShiftId, sectionMap) : emp.fixedShiftId,
        capabilities: remapList(emp.capabilities, sectionMap),
      }));
    }
    if (payrollPeriodMap.size > 0 && Array.isArray(working.payrollItems)) {
      working.payrollItems = working.payrollItems.map((pi: any) => ({
        ...pi,
        payrollPeriodId: pi.payrollPeriodId ? remapVal(pi.payrollPeriodId, payrollPeriodMap) : pi.payrollPeriodId,
      }));
    }
    if ((deptMap.size > 0 || prodCatMap.size > 0 || sectionMap.size > 0) && Array.isArray(working.personnelAllocations)) {
      working.personnelAllocations = working.personnelAllocations.map((a: any) => ({
        ...a,
        departmentCategoryId:
          deptMap.get(a.departmentCategoryId) ||
          prodCatMap.get(a.departmentCategoryId) ||
          a.departmentCategoryId,
        productionSectionId: a.productionSectionId
          ? remapVal(a.productionSectionId, sectionMap)
          : a.productionSectionId,
      }));
    }
    if (orgPosMap.size > 0 && Array.isArray(working.personnelContracts)) {
      working.personnelContracts = working.personnelContracts.map((c: any) => ({
        ...c,
        positionId: c.positionId ? remapVal(c.positionId, orgPosMap) : c.positionId,
      }));
    }
    if ((orgPosMap.size > 0 || deptMap.size > 0 || sectionMap.size > 0) && Array.isArray(working.orgPositions)) {
      working.orgPositions = working.orgPositions.map((pos: any) => ({
        ...pos,
        parentId: pos.parentId ? remapVal(pos.parentId, orgPosMap) : pos.parentId,
        departmentId: pos.departmentId ? remapVal(pos.departmentId, deptMap) : pos.departmentId,
        productionSectionId: pos.productionSectionId ? remapVal(pos.productionSectionId, sectionMap) : pos.productionSectionId,
      }));
    }
    if (deptMap.size > 0 && Array.isArray(working.productionSections)) {
      working.productionSections = working.productionSections.map((sec: any) => ({
        ...sec,
        departmentCategoryId: sec.departmentCategoryId
          ? remapVal(sec.departmentCategoryId, deptMap)
          : sec.departmentCategoryId,
      }));
    }
    if ((sectionMap.size > 0 || personnelMap.size > 0) && Array.isArray(working.shiftAssignments)) {
      working.shiftAssignments = working.shiftAssignments.map((sa: any) => ({
        ...sa,
        shiftId: remapVal(sa.shiftId, sectionMap) || sa.shiftId,
        deptId: remapVal(sa.deptId, sectionMap) || sa.deptId,
        employeeId: sa.employeeId ? remapVal(sa.employeeId, personnelMap) : sa.employeeId,
      }));
    }
    if ((personnelMap.size > 0 || sectionMap.size > 0) && Array.isArray(working.attendanceRecords)) {
      working.attendanceRecords = working.attendanceRecords.map((att: any) => ({
        ...att,
        employeeId: att.employeeId ? remapVal(att.employeeId, personnelMap) : att.employeeId,
        shiftId: att.shiftId
          ? sectionMap.get(att.shiftId) || att.shiftId
          : att.shiftId,
      }));
    }
    if (contractMap.size > 0 && Array.isArray(working.personnelSettlements)) {
      working.personnelSettlements = working.personnelSettlements.map((stl: any) => ({
        ...stl,
        contractId: stl.contractId ? remapVal(stl.contractId, contractMap) : stl.contractId,
      }));
    }
    if (sectionMap.size > 0) {
      const remapCapMap = (capMap?: Record<string, string[]>) => {
        if (!capMap || typeof capMap !== 'object') return capMap;
        const out: Record<string, string[]> = {};
        for (const [k, list] of Object.entries(capMap)) {
          out[k] = remapList(list, sectionMap) || [];
        }
        return out;
      };
      if (working.personnelCapabilities) {
        working.personnelCapabilities = remapCapMap(working.personnelCapabilities);
      }
      if (working.personnelCapabilitiesByPeriod) {
        const nextByP: Record<string, Record<string, string[]>> = {};
        for (const [pid, capMap] of Object.entries(working.personnelCapabilitiesByPeriod as Record<string, Record<string, string[]>>)) {
          nextByP[pid] = remapCapMap(capMap) || {};
        }
        working.personnelCapabilitiesByPeriod = nextByP;
      }
    }

    // 3.20 Dibal PLUs -> productId, itemId
    if ((productMap.size > 0 || itemMap.size > 0) && Array.isArray(working.dibalPLUs)) {
      working.dibalPLUs = working.dibalPLUs.map((plu: any) => ({
        ...plu,
        productId: plu.productId ? remapVal(plu.productId, productMap) : plu.productId,
        itemId: plu.itemId ? remapVal(plu.itemId, itemMap) : plu.itemId,
      }));
    }

    // 3.21 Digital menu categorySettings, productSettings, products & collections keys
    if (working.digitalMenu && (prodCatMap.size > 0 || productMap.size > 0)) {
      const dm = { ...working.digitalMenu };
      if (prodCatMap.size > 0 && dm.categorySettings && typeof dm.categorySettings === 'object') {
        const nextCatSettings: Record<string, any> = {};
        for (const [k, v] of Object.entries(dm.categorySettings)) {
          nextCatSettings[prodCatMap.get(k) || k] = v;
        }
        dm.categorySettings = nextCatSettings;
      }
      if (productMap.size > 0 && dm.productSettings && typeof dm.productSettings === 'object') {
        const nextProdSettings: Record<string, any> = {};
        for (const [k, v] of Object.entries(dm.productSettings)) {
          const mapped = productMap.get(k) || k;
          nextProdSettings[mapped] = v;
        }
        dm.productSettings = nextProdSettings;
      }
      if (productMap.size > 0 && dm.products && typeof dm.products === 'object') {
        const nextProducts: Record<string, any> = {};
        for (const [k, v] of Object.entries(dm.products)) {
          const mapped = productMap.get(k) || k;
          nextProducts[mapped] = v && typeof v === 'object' ? { ...v, productId: mapped } : v;
        }
        dm.products = nextProducts;
      }
      if (productMap.size > 0 && Array.isArray(dm.collections)) {
        dm.collections = dm.collections.map((col: any) => ({
          ...col,
          productIds: Array.isArray(col?.productIds)
            ? Array.from(new Set(col.productIds.map((pid: string) => productMap.get(pid) || pid)))
            : [],
        }));
      }
      working.digitalMenu = dm;
    }
  }

  return { db: working as AppDatabase, migrated };
}

const PERIOD_KEYED_MAP_FIELDS: ReadonlyArray<keyof AppDatabase> = [
  'payrollCalculationRulesByPeriod',
  'barcodeSettingsByPeriod',
  'productionPlanningSettingsByPeriod',
  'personnelCapabilitiesByPeriod',
  'contractTemplatesByPeriod',
  'digitalMenuByPeriod',
];

function stableJsonForPeriodFilter(val: unknown): string {
  try {
    return JSON.stringify(val ?? null);
  } catch {
    return '';
  }
}

/**
 * Checks whether an `AppDatabase` update (`prevDb -> nextDb`) mutates any isolated collection
 * or period-scoped configuration belonging to a period that is currently locked (`isLocked === true`).
 *
 * Strictly enforces Read-Only on locked periods (even for Admins) until the period is explicitly unlocked.
 */
export function detectLockedPeriodMutations(
  prevDb: AppDatabase,
  nextDb: AppDatabase
): { lockedPeriodIds: string[]; collections: string[] } {
  const prevPeriods = Array.isArray(prevDb?.periods) ? prevDb.periods : [];
  const nextPeriods = Array.isArray(nextDb?.periods) ? nextDb.periods : [];
  const nextPeriodById = new Map(nextPeriods.map((p) => [p.id, p]));

  const lockedIds = prevPeriods
    .filter((p) => {
      if (!p || !p.id || !p.isLocked) return false;
      const nextP = nextPeriodById.get(p.id);
      // If this exact call is performing an explicit unlock (isLocked: true -> false) without touching period data,
      // we still check data below so an unlock request cannot piggyback arbitrary data writes in the same payload.
      return Boolean(p.isLocked || nextP?.isLocked);
    })
    .map((p) => p.id);

  if (lockedIds.length === 0) {
    return { lockedPeriodIds: [], collections: [] };
  }

  const violatedPeriods = new Set<string>();
  const violatedCollections = new Set<string>();

  for (const pid of lockedIds) {
    // Prevent deleting a locked period outright
    if (!nextPeriodById.has(pid)) {
      violatedPeriods.add(pid);
      violatedCollections.add('periods');
      continue;
    }

    for (const key of ISOLATED_ARRAY_COLLECTIONS) {
      const prevArr = Array.isArray((prevDb as any)[key]) ? (prevDb as any)[key] : [];
      const nextArr = Array.isArray((nextDb as any)[key]) ? (nextDb as any)[key] : [];
      const prevSlice = prevArr.filter((r: any) => r && r.periodId === pid);
      const nextSlice = nextArr.filter((r: any) => r && r.periodId === pid);

      if (prevSlice.length !== nextSlice.length) {
        violatedPeriods.add(pid);
        violatedCollections.add(String(key));
        continue;
      }
      if (prevSlice.length > 0 && stableJsonForPeriodFilter(prevSlice) !== stableJsonForPeriodFilter(nextSlice)) {
        violatedPeriods.add(pid);
        violatedCollections.add(String(key));
      }
    }

    for (const mapKey of PERIOD_KEYED_MAP_FIELDS) {
      const prevMap = (prevDb as any)[mapKey];
      const nextMap = (nextDb as any)[mapKey];
      const prevVal = prevMap && typeof prevMap === 'object' ? prevMap[pid] : undefined;
      const nextVal = nextMap && typeof nextMap === 'object' ? nextMap[pid] : undefined;
      if (stableJsonForPeriodFilter(prevVal) !== stableJsonForPeriodFilter(nextVal)) {
        violatedPeriods.add(pid);
        violatedCollections.add(String(mapKey));
      }
    }
  }

  return {
    lockedPeriodIds: Array.from(violatedPeriods),
    collections: Array.from(violatedCollections),
  };
}

export interface InvalidPeriodIssue {
  collection: string;
  periodId: string; // '(خالی)' when missing/empty
  count: number;
  sampleIds: string[];
}

export interface CapabilityHealthIssue {
  periodId: string;
  periodName: string;
  missingInMapCount: number;
  staleSectionRefsCount: number;
}

export interface PeriodIntegrityReport {
  validPeriodIds: string[];
  invalidCollectionIssues: InvalidPeriodIssue[];
  orphanMapKeys: Array<{ mapField: string; periodId: string }>;
  capabilityIssues: CapabilityHealthIssue[];
  totalInvalidRecords: number;
  isHealthy: boolean;
}

/**
 * Scans every isolated collection and period-keyed config map for invalid/empty `periodId` values
 * (e.g. legacy `1405-01` or empty strings) and checks `personnelCapabilitiesByPeriod` consistency.
 */
export function inspectPeriodIntegrity(db: AppDatabase): PeriodIntegrityReport {
  const periods = Array.isArray(db.periods) ? db.periods : [];
  const validSet = new Set(periods.map((p) => p.id));
  const invalidCollectionIssues: InvalidPeriodIssue[] = [];
  let totalInvalidRecords = 0;

  for (const key of ISOLATED_ARRAY_COLLECTIONS) {
    const arr = (db as any)[key];
    if (!Array.isArray(arr) || arr.length === 0) continue;
    const grouped = new Map<string, { count: number; samples: string[] }>();
    for (const rec of arr) {
      if (!rec || typeof rec !== 'object') continue;
      const pid = typeof rec.periodId === 'string' ? rec.periodId.trim() : '';
      if (!pid || !validSet.has(pid)) {
        const bucketKey = pid || '(خالی)';
        const entry = grouped.get(bucketKey) || { count: 0, samples: [] };
        entry.count += 1;
        if (entry.samples.length < 5 && rec.id) {
          entry.samples.push(String(rec.id));
        }
        grouped.set(bucketKey, entry);
        totalInvalidRecords += 1;
      }
    }
    for (const [badPid, info] of grouped.entries()) {
      invalidCollectionIssues.push({
        collection: String(key),
        periodId: badPid,
        count: info.count,
        sampleIds: info.samples,
      });
    }
  }

  const orphanMapKeys: Array<{ mapField: string; periodId: string }> = [];
  for (const mapField of PERIOD_KEYED_MAP_FIELDS) {
    const mapObj = (db as any)[mapField];
    if (!mapObj || typeof mapObj !== 'object') continue;
    for (const pid of Object.keys(mapObj)) {
      if (!pid || !validSet.has(pid)) {
        orphanMapKeys.push({ mapField: String(mapField), periodId: pid || '(خالی)' });
      }
    }
  }

  const capabilityIssues: CapabilityHealthIssue[] = [];
  const capsByPeriod = db.personnelCapabilitiesByPeriod || {};
  for (const p of periods) {
    const periodPersonnel = (db.personnel || []).filter((emp) => emp && emp.periodId === p.id);
    const periodSections = new Set(
      (db.productionSections || []).filter((s) => s && s.periodId === p.id).map((s) => s.id)
    );
    const mapForPeriod = capsByPeriod[p.id] || {};
    let missingInMapCount = 0;
    let staleSectionRefsCount = 0;

    for (const emp of periodPersonnel) {
      const code = String(emp.employeeCode || '').trim();
      if (!code) continue;
      const empCaps = Array.isArray(emp.capabilities) ? emp.capabilities : [];
      const mapCaps = Array.isArray(mapForPeriod[code]) ? mapForPeriod[code] : [];
      if (empCaps.length > 0 && mapCaps.length === 0) {
        missingInMapCount += 1;
      }
      if (periodSections.size > 0) {
        const combined = mapCaps.length > 0 ? mapCaps : empCaps;
        if (combined.some((secId) => secId && !periodSections.has(secId))) {
          staleSectionRefsCount += 1;
        }
      }
    }

    if (missingInMapCount > 0 || staleSectionRefsCount > 0) {
      capabilityIssues.push({
        periodId: p.id,
        periodName: p.name,
        missingInMapCount,
        staleSectionRefsCount,
      });
    }
  }

  return {
    validPeriodIds: Array.from(validSet),
    invalidCollectionIssues,
    orphanMapKeys,
    capabilityIssues,
    totalInvalidRecords,
    isHealthy:
      totalInvalidRecords === 0 &&
      orphanMapKeys.length === 0 &&
      capabilityIssues.length === 0,
  };
}

/**
 * Safely repairs invalid/empty `periodId` records (either reassigning to a chosen open period or purging)
 * and synchronizes `personnelCapabilitiesByPeriod` without cross-period mutation.
 */
export function repairPeriodIntegrity(
  db: AppDatabase,
  options: {
    action: 'reassign' | 'purge';
    targetPeriodId?: string;
    repairCapabilities?: boolean;
  }
): { updatedDb: AppDatabase; affectedRecords: number; repairedCapabilities: number } {
  const periods = Array.isArray(db.periods) ? db.periods : [];
  const validSet = new Set(periods.map((p) => p.id));
  const targetPeriod = options.targetPeriodId
    ? periods.find((p) => p.id === options.targetPeriodId)
    : undefined;

  if (options.action === 'reassign' && (!targetPeriod || targetPeriod.isLocked)) {
    return { updatedDb: db, affectedRecords: 0, repairedCapabilities: 0 };
  }

  const nextDb: any = { ...db };
  let affectedRecords = 0;

  for (const key of ISOLATED_ARRAY_COLLECTIONS) {
    const arr = db[key];
    if (!Array.isArray(arr) || arr.length === 0) continue;
    let changed = false;
    if (options.action === 'purge') {
      const kept = arr.filter((rec: any) => {
        const pid = typeof rec?.periodId === 'string' ? rec.periodId.trim() : '';
        const ok = Boolean(pid && validSet.has(pid));
        if (!ok) {
          changed = true;
          affectedRecords += 1;
        }
        return ok;
      });
      if (changed) nextDb[key] = kept;
    } else if (targetPeriod) {
      const remapped = arr.map((rec: any) => {
        if (!rec || typeof rec !== 'object') return rec;
        const pid = typeof rec.periodId === 'string' ? rec.periodId.trim() : '';
        if (!pid || !validSet.has(pid)) {
          changed = true;
          affectedRecords += 1;
          return { ...rec, periodId: targetPeriod.id };
        }
        return rec;
      });
      if (changed) nextDb[key] = remapped;
    }
  }

  for (const mapField of PERIOD_KEYED_MAP_FIELDS) {
    const mapObj = (db as any)[mapField];
    if (!mapObj || typeof mapObj !== 'object') continue;
    const keys = Object.keys(mapObj);
    const hasOrphan = keys.some((k) => !k || !validSet.has(k));
    if (!hasOrphan) continue;
    const cleaned: Record<string, any> = {};
    for (const [k, v] of Object.entries(mapObj)) {
      if (k && validSet.has(k)) {
        cleaned[k] = v;
      } else {
        affectedRecords += 1;
      }
    }
    nextDb[mapField] = cleaned;
  }

  let repairedCapabilities = 0;
  if (options.repairCapabilities !== false) {
    const existingCapsByPeriod = nextDb.personnelCapabilitiesByPeriod || {};
    const clonedCapsByPeriod: Record<string, Record<string, string[]>> = {};
    for (const [pid, m] of Object.entries(existingCapsByPeriod as Record<string, Record<string, string[]>>)) {
      if (!validSet.has(pid) || !m || typeof m !== 'object') continue;
      const inner: Record<string, string[]> = {};
      for (const [code, list] of Object.entries(m)) {
        inner[code] = Array.isArray(list) ? [...list] : [];
      }
      clonedCapsByPeriod[pid] = inner;
    }

    const allSections = Array.isArray(nextDb.productionSections) ? nextDb.productionSections : [];
    const sectionById = new Map<string, any>(allSections.map((s: any) => [s.id, s]));

    if (Array.isArray(nextDb.personnel)) {
      nextDb.personnel = nextDb.personnel.map((emp: any) => {
        if (!emp || !emp.periodId || !validSet.has(emp.periodId)) return emp;
        const periodObj = periods.find((p) => p.id === emp.periodId);
        if (periodObj?.isLocked) return emp; // never touch locked periods

        const code = String(emp.employeeCode || '').trim();
        if (!code) return emp;

        const periodSections = allSections.filter((s: any) => s && s.periodId === emp.periodId);
        const periodSectionIdSet = new Set(periodSections.map((s: any) => s.id));
        const periodSectionByName = new Map(
          periodSections.map((s: any) => [String(s.name || '').trim().toLowerCase(), s.id])
        );

        const rawMapCaps = clonedCapsByPeriod[emp.periodId]?.[code];
        const rawEmpCaps = Array.isArray(emp.capabilities) ? emp.capabilities : [];
        const sourceList = Array.isArray(rawMapCaps) && rawMapCaps.length > 0 ? rawMapCaps : rawEmpCaps;

        const remappedList: string[] = [];
        for (const secId of sourceList) {
          if (periodSectionIdSet.has(secId)) {
            if (!remappedList.includes(secId)) remappedList.push(secId);
          } else if (periodSections.length > 0) {
            const oldSec = sectionById.get(secId);
            const matchedId = oldSec
              ? (periodSectionByName.get(String(oldSec.name || '').trim().toLowerCase()) as string | undefined)
              : undefined;
            if (typeof matchedId === 'string' && matchedId && !remappedList.includes(matchedId)) {
              remappedList.push(matchedId);
            }
          } else {
            if (!remappedList.includes(secId)) remappedList.push(secId);
          }
        }

        const prevMapJson = JSON.stringify(rawMapCaps || []);
        const prevEmpJson = JSON.stringify(rawEmpCaps);
        const nextJson = JSON.stringify(remappedList);
        if (prevMapJson !== nextJson || prevEmpJson !== nextJson) {
          repairedCapabilities += 1;
          if (!clonedCapsByPeriod[emp.periodId]) clonedCapsByPeriod[emp.periodId] = {};
          clonedCapsByPeriod[emp.periodId][code] = [...remappedList];
          return { ...emp, capabilities: [...remappedList] };
        }
        return emp;
      });
    }
    nextDb.personnelCapabilitiesByPeriod = clonedCapsByPeriod;
  }

  return { updatedDb: nextDb as AppDatabase, affectedRecords, repairedCapabilities };
}

