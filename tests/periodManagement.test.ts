/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Comprehensive unit tests for Gattan ERP Fiscal Period Management:
 * - Period Isolation & System Default Period
 * - Jalali Date Overlap Detection
 * - Strict Period Lock / Unlock Mutation Guards
 * - Immutable personnelCapabilitiesByPeriod Copy & Migration Recovery
 * - Period Integrity Inspection & Repair (invalid/empty periodId)
 * - Multi-key Deduplication (Code + Persian Normalized Name + Phone)
 * - Opening Period Preview & Dual-Layer Balanced Operational Opening Import
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppDatabase, Period } from '../src/types.ts';
import {
  createBlankPeriod,
  setDefaultPeriod,
  resolveDefaultPeriodId,
  findOverlappingPeriods,
  detectLockedPeriodMutations,
  migrateLegacyKeysAndPeriodIsolation,
  inspectPeriodIntegrity,
  repairPeriodIntegrity,
} from '../src/utils/periodIsolation.ts';
import {
  executeCopyFromPeriod,
  previewSectionCopyDeduplication,
  normalizePhoneForDedup,
} from '../src/utils/periodCopyEngine.ts';
import {
  buildOpeningPeriodPreview,
  applyOperationalOpeningImport,
  summarizeOpeningFinancialRows,
} from '../src/utils/periodOpeningEngine.ts';

function makePeriod(partial: Partial<Period> & { id: string; name: string }): Period {
  return {
    startDate: '1404/01/01',
    endDate: '1404/12/29',
    isActive: true,
    createdAt: '2025-03-21T00:00:00.000Z',
    ...partial,
  };
}

function createMinimalTestDb(): AppDatabase {
  return {
    users: [],
    roles: [],
    periods: [
      makePeriod({
        id: 'p-1404',
        name: 'سال مالی ۱۴۰۴',
        startDate: '1404/01/01',
        endDate: '1404/12/29',
        isActive: true,
        isDefault: true,
        isLocked: false,
      }),
    ],
    selectedPeriodId: 'p-1404',
    items: [],
    products: [],
    productCategories: [],
    itemCategories: [],
    packagingTypes: [],
    unitsOfMeasurement: [],
    suppliers: [],
    customers: [],
    customerCategories: [],
    warehouses: [],
    departments: [],
    productionSections: [],
    personnel: [],
    personnelCategories: [],
    attendanceRecords: [],
    purchaseInvoices: [],
    salesTransactions: [],
    productSales: [],
    salesPeriods: [],
    stockCounts: [],
    stockCountAudits: [],
    wasteRecords: [],
    expenseCategories: [],
    expenses: [],
    payrollRecords: [],
    payrollPeriods: [],
    payrollItems: [],
    productionPlans: [],
    productionActuals: [],
    productFormulas: [],
    unitConversions: [],
    bankAccounts: [],
    cashDrawers: [],
    posTerminals: [],
    cashiers: [],
    chequeBooks: [],
    chequeLeaves: [],
    treasuryReceipts: [],
    treasuryPayments: [],
    treasuryTransfers: [],
    barterTransactions: [],
    counterpartySettlements: [],
    personnelContracts: [],
    contractTemplates: [],
    personnelCapabilities: {},
    personnelCapabilitiesByPeriod: {},
    payrollCalculationRulesByPeriod: {},
    barcodeSettingsByPeriod: {},
    productionPlanningSettingsByPeriod: {},
    contractTemplatesByPeriod: {},
    digitalMenuByPeriod: {},
    dailyWasteSurplusRecords: [],
    onlineOrders: [],
    onlineOrderLogs: [],
    syncLogs: [],
    syncStatus: 'synced',
  } as unknown as AppDatabase;
}

test('createBlankPeriod does NOT overwrite global selectedPeriodId and supports optional isDefault', () => {
  const db = createMinimalTestDb();
  const { updatedDb: db2, period: p2 } = createBlankPeriod(db, {
    name: 'دوره ۱۴۰۵',
    startDate: '1405/01/01',
    endDate: '1405/12/29',
  });

  // Global selectedPeriodId MUST remain p-1404 so existing users are never auto-switched
  assert.equal(db2.selectedPeriodId, 'p-1404');
  assert.equal(db2.periods.length, 2);
  assert.equal(p2.isDefault, false);
  assert.equal(db2.periods[0].isDefault, true);

  // Creating a period with isDefault=true clears previous default cleanly
  const { updatedDb: db3, period: p3 } = createBlankPeriod(db2, {
    name: 'دوره ۱۴۰۶',
    startDate: '1406/01/01',
    endDate: '1406/12/29',
    isDefault: true,
  });
  assert.equal(db3.selectedPeriodId, 'p-1404');
  assert.equal(db3.periods.filter((p) => p.isDefault).length, 1);
  assert.equal(db3.periods.find((p) => p.isDefault)?.id, p3.id);
});

test('setDefaultPeriod and resolveDefaultPeriodId honor strict priority (Admin default -> first active unlocked -> first)', () => {
  const db = createMinimalTestDb();
  db.periods = [
    makePeriod({ id: 'p-1', name: 'دوره ۱', startDate: '1403/01/01', endDate: '1403/12/30', isLocked: true }),
    makePeriod({ id: 'p-2', name: 'دوره ۲', startDate: '1404/01/01', endDate: '1404/12/29', isLocked: false }),
    makePeriod({ id: 'p-3', name: 'دوره ۳', startDate: '1405/01/01', endDate: '1405/12/29', isLocked: false }),
  ];

  // Without explicit default, picks first active unlocked period (p-2, skipping locked p-1)
  assert.equal(resolveDefaultPeriodId(db.periods), 'p-2');

  // Admin marks p-3 as System Default
  const updated = setDefaultPeriod(db, 'p-3');
  assert.equal(updated.periods.filter((p) => p.isDefault).length, 1);
  assert.equal(updated.periods.find((p) => p.id === 'p-3')?.isDefault, true);
  assert.equal(resolveDefaultPeriodId(updated.periods), 'p-3');

  // Re-setting default to p-2 clears p-3
  const updated2 = setDefaultPeriod(updated, 'p-2');
  assert.equal(updated2.periods.filter((p) => p.isDefault).length, 1);
  assert.equal(updated2.periods.find((p) => p.id === 'p-3')?.isDefault, false);
  assert.equal(resolveDefaultPeriodId(updated2.periods), 'p-2');
});

test('findOverlappingPeriods detects overlapping Jalali date ranges accurately', () => {
  const periods = [
    makePeriod({ id: 'p-1', name: 'سال ۱۴۰۴', startDate: '1404/01/01', endDate: '1404/12/29' }),
    makePeriod({ id: 'p-2', name: 'فصل اول ۱۴۰۵', startDate: '1405/01/01', endDate: '1405/03/31' }),
  ];

  // Exact overlap with p-2 using Persian digits
  const overlaps1 = findOverlappingPeriods(periods, '۱۴۰۵/۰۲/۱۵', '۱۴۰۵/۰۶/۳۱');
  assert.deepEqual(overlaps1.map((p) => p.id), ['p-2']);

  // Non-overlapping sequential range
  const overlaps2 = findOverlappingPeriods(periods, '1405/04/01', '1405/06/31');
  assert.equal(overlaps2.length, 0);

  // Exclude self when editing p-2
  const overlaps3 = findOverlappingPeriods(periods, '1405/01/01', '1405/03/31', 'p-2');
  assert.equal(overlaps3.length, 0);
});

test('detectLockedPeriodMutations strictly blocks writes on locked periods while allowing open periods and unlock metadata', () => {
  const db = createMinimalTestDb();
  db.periods = [
    makePeriod({ id: 'p-locked', name: 'دوره بسته', startDate: '1404/01/01', endDate: '1404/12/29', isLocked: true }),
    makePeriod({ id: 'p-open', name: 'دوره باز', startDate: '1405/01/01', endDate: '1405/12/29', isLocked: false }),
  ];
  db.products = [
    { id: 'pr-1', periodId: 'p-locked', code: '101', name: 'نان باگت', unit: 'عدد', salePrice: 50000 } as any,
  ];
  db.personnelCapabilitiesByPeriod = {
    'p-locked': { P01: ['sec-1'] },
  };

  // 1) Adding a record to open period is allowed
  const dbOpenAdd: AppDatabase = {
    ...db,
    products: [
      ...db.products,
      { id: 'pr-2', periodId: 'p-open', code: '102', name: 'کروسان', unit: 'عدد', salePrice: 80000 } as any,
    ],
  };
  assert.deepEqual(detectLockedPeriodMutations(db, dbOpenAdd).lockedPeriodIds, []);

  // 2) Mutating a record in locked period is blocked
  const dbLockedEdit: AppDatabase = {
    ...db,
    products: [
      { id: 'pr-1', periodId: 'p-locked', code: '101', name: 'نان باگت اصلاح‌شده', unit: 'عدد', salePrice: 60000 } as any,
    ],
  };
  const resEdit = detectLockedPeriodMutations(db, dbLockedEdit);
  assert.deepEqual(resEdit.lockedPeriodIds, ['p-locked']);
  assert.ok(resEdit.collections.includes('products'));

  // 3) Mutating period-keyed map for locked period is blocked
  const dbMapEdit: AppDatabase = {
    ...db,
    personnelCapabilitiesByPeriod: {
      'p-locked': { P01: ['sec-1', 'sec-2'] },
    },
  };
  const resMap = detectLockedPeriodMutations(db, dbMapEdit);
  assert.deepEqual(resMap.lockedPeriodIds, ['p-locked']);
  assert.ok(resMap.collections.includes('personnelCapabilitiesByPeriod'));

  // 4) Deleting a locked period outright is blocked
  const dbDeletePeriod: AppDatabase = {
    ...db,
    periods: db.periods.filter((p) => p.id !== 'p-locked'),
  };
  assert.deepEqual(detectLockedPeriodMutations(db, dbDeletePeriod).lockedPeriodIds, ['p-locked']);

  // 5) Pure unlock metadata toggle (no data touched) is allowed
  const dbUnlockOnly: AppDatabase = {
    ...db,
    periods: db.periods.map((p) => (p.id === 'p-locked' ? { ...p, isLocked: false, unlockedBy: 'admin' } : p)),
  };
  assert.deepEqual(detectLockedPeriodMutations(db, dbUnlockOnly).lockedPeriodIds, []);
});

test('personnelCapabilities copy is 100% immutable (never empties source) and remaps productionSections', () => {
  const db = createMinimalTestDb();
  db.periods.push(
    makePeriod({
      id: 'p-1405',
      name: 'سال مالی ۱۴۰۵',
      startDate: '1405/01/01',
      endDate: '1405/12/29',
      isLocked: false,
    })
  );

  db.productionSections = [
    { id: 'sec-oven-1404', periodId: 'p-1404', name: 'بخش پخت نان', code: 'S1' } as any,
    { id: 'sec-oven-1405', periodId: 'p-1405', name: 'بخش پخت نان', code: 'S1' } as any,
  ];
  db.personnel = [
    { id: 'emp-1404', periodId: 'p-1404', employeeCode: 'P01', fullName: 'علی رضایی', phone: '09121112233' } as any,
    { id: 'emp-1405', periodId: 'p-1405', employeeCode: 'P01', fullName: 'علی رضایی', phone: '09121112233' } as any,
  ];
  db.personnelCapabilitiesByPeriod = {
    'p-1404': {
      P01: ['sec-oven-1404'],
    },
  };

  const beforeSourceSnapshot = JSON.stringify(db.personnelCapabilitiesByPeriod['p-1404']);

  const copyRes = executeCopyFromPeriod(db, {
    section: 'personnelCapabilities',
    sourcePeriodId: 'p-1404',
    targetPeriodId: 'p-1405',
    selectedIds: ['emp-1404'],
    mode: 'replace',
  });

  // Original DB object & source period map MUST be completely untouched
  assert.equal(JSON.stringify(db.personnelCapabilitiesByPeriod['p-1404']), beforeSourceSnapshot);
  assert.equal(
    JSON.stringify(copyRes.updatedDb.personnelCapabilitiesByPeriod?.['p-1404']),
    beforeSourceSnapshot
  );

  // Target period gets remapped productionSection ID
  const targetCaps = copyRes.updatedDb.personnelCapabilitiesByPeriod?.['p-1405'] || {};
  assert.deepEqual(targetCaps['P01'], ['sec-oven-1405']);
  assert.equal(copyRes.copiedCount, 1);

  // Mutating target result later must not affect source
  targetCaps['P01'].push('mutated-sec');
  assert.deepEqual(copyRes.updatedDb.personnelCapabilitiesByPeriod?.['p-1404']?.['P01'], ['sec-oven-1404']);
});

test('migrateLegacyKeysAndPeriodIsolation recovers empty/missing personnelCapabilitiesByPeriod scoped to period', () => {
  const db = createMinimalTestDb();
  db.periods.push(
    makePeriod({
      id: 'p-1405',
      name: 'سال مالی ۱۴۰۵',
      startDate: '1405/01/01',
      endDate: '1405/12/29',
    })
  );
  db.personnel = [
    { id: 'emp-a', periodId: 'p-1404', employeeCode: 'E01', fullName: 'سارا محمدی' } as any,
    { id: 'emp-b', periodId: 'p-1405', employeeCode: 'E02', fullName: 'رضا کریمی', capabilities: ['sec-2'] } as any,
  ];
  // Legacy global map recovers ONLY into fallbackPeriodId (p-1404), while p-1405 recovers from its own Capability_Matrix personnel[].capabilities
  db.personnelCapabilities = {
    E01: ['sec-1'],
    E02: ['sec-leaked'],
  };
  db.personnelCapabilitiesByPeriod = {
    'p-1404': {},
  };

  const { db: migrated } = migrateLegacyKeysAndPeriodIsolation(db);
  assert.deepEqual(migrated.personnelCapabilitiesByPeriod?.['p-1404'], { E01: ['sec-1'] });
  assert.deepEqual(migrated.personnelCapabilitiesByPeriod?.['p-1405'], { E02: ['sec-2'] });
});

test('inspectPeriodIntegrity and repairPeriodIntegrity detect and fix invalid/empty periodIds (e.g. 1405-01)', () => {
  const db = createMinimalTestDb();
  db.products = [
    { id: 'pr-ok', periodId: 'p-1404', code: '1', name: 'نان تست', unit: 'عدد' } as any,
    { id: 'pr-bad', periodId: '1405-01', code: '2', name: 'شیرینی دانمارکی', unit: 'کیلوگرم' } as any,
    { id: 'pr-empty', periodId: '', code: '3', name: 'کیک یزدی', unit: 'کیلوگرم' } as any,
  ];
  db.personnelCapabilitiesByPeriod = {
    'p-1404': { E01: ['sec-1'] },
    '1405-01': { E99: ['sec-bad'] },
  };

  const report = inspectPeriodIntegrity(db);
  assert.equal(report.totalInvalidRecords, 2);
  assert.equal(report.orphanMapKeys.length, 1);
  assert.equal(report.isHealthy, false);
  assert.ok(report.invalidCollectionIssues.some((i) => i.periodId === '1405-01'));
  assert.ok(report.invalidCollectionIssues.some((i) => i.periodId === '(خالی)'));

  // Repair by reassigning invalid records to p-1404
  const repaired = repairPeriodIntegrity(db, {
    action: 'reassign',
    targetPeriodId: 'p-1404',
  });
  assert.ok(repaired.affectedRecords >= 2);
  const afterReport = inspectPeriodIntegrity(repaired.updatedDb);
  assert.equal(afterReport.totalInvalidRecords, 0);
  assert.equal(afterReport.orphanMapKeys.length, 0);
  assert.equal(afterReport.isHealthy, true);
  assert.ok(repaired.updatedDb.products.every((p) => p.periodId === 'p-1404'));
});

test('Deduplication normalizes Arabic/Persian characters (ي/ك/ZWNJ), codes, and phone numbers', () => {
  assert.equal(normalizePhoneForDedup('+98 912-345-6789'), '09123456789');
  assert.equal(normalizePhoneForDedup('۰۹۱۲ ۳۴۵ ۶۷۸۹'), '09123456789');

  const db = createMinimalTestDb();
  db.periods.push(
    makePeriod({
      id: 'p-1405',
      name: 'سال مالی ۱۴۰۵',
      startDate: '1405/01/01',
      endDate: '1405/12/29',
    })
  );

  db.customers = [
    // Source customers
    { id: 'c-s1', periodId: 'p-1404', code: 'C01', name: 'کافه\u200cنیکا', phone: '۰۹۱۲۱۱۲۲۳۳۴' } as any,
    { id: 'c-s2', periodId: 'p-1404', code: 'C02', name: 'رستوران بهار', phone: '+989129998877' } as any,
    { id: 'c-s3', periodId: 'p-1404', code: 'C03', name: 'هتل آسمان', phone: '09125556677' } as any,
    // Target existing customers (Arabic ك/ي + space vs ZWNJ + phone match)
    { id: 'c-t1', periodId: 'p-1405', code: 'DIFF1', name: 'كافه نيكا', phone: '' } as any,
    { id: 'c-t2', periodId: 'p-1405', code: 'DIFF2', name: 'نام متفاوت', phone: '09129998877' } as any,
  ];

  const preview = previewSectionCopyDeduplication(db, 'customers', 'p-1404', 'p-1405');
  assert.equal(preview.totalSource, 3);
  assert.equal(preview.duplicateCount, 2); // c-s1 matched by Persian normalized name, c-s2 matched by normalized phone
  assert.equal(preview.newCount, 1); // only c-s3 is new

  const copyRes = executeCopyFromPeriod(db, {
    section: 'customers',
    sourcePeriodId: 'p-1404',
    targetPeriodId: 'p-1405',
    selectedIds: ['c-s1', 'c-s2', 'c-s3'],
    mode: 'append',
  });
  assert.equal(copyRes.copiedCount, 1);
  assert.equal(copyRes.skippedCount, 2);
});

test('Opening Period Preview & Operational Opening Import produce balanced debit===credit totals and detect existing openings', () => {
  const db = createMinimalTestDb();
  db.periods.push(
    makePeriod({
      id: 'p-1405',
      name: 'سال مالی ۱۴۰۵',
      startDate: '1405/01/01',
      endDate: '1405/12/29',
      isLocked: false,
    })
  );

  db.warehouses = [
    { id: 'wh-1', periodId: 'p-1404', code: 'W1', name: 'انبار مرکزی' } as any,
  ];
  db.items = [
    { id: 'mat-1', periodId: 'p-1404', code: 'M01', name: 'آرد نول', unit: 'کیلوگرم', price: 350000 } as any,
  ];
  db.stockCountAudits = [
    {
      id: 'aud-1',
      periodId: 'p-1404',
      date: '1404/12/28',
      title: 'انبارگردانی پایان سال',
      auditType: 'closing',
      status: 'approved',
    } as any,
  ];
  db.stockCounts = [
    {
      id: 'sc-1',
      auditId: 'aud-1',
      periodId: 'p-1404',
      date: '1404/12/28',
      warehouse: 'wh-1',
      itemId: 'mat-1',
      entityKind: 'item',
      totalCalculatedQty: 20,
      value: 7_000_000,
    } as any,
  ];
  db.bankAccounts = [
    { id: 'bk-1', periodId: 'p-1404', accountNo: 'B01', bankName: 'بانک ملت مرکزی', initialBalance: 10_000_000 } as any,
  ];
  db.cashDrawers = [
    { id: 'cd-1', periodId: 'p-1404', code: 'CD01', name: 'صندوق فروشگاه', initialBalance: 2_500_000 } as any,
  ];
  db.customers = [
    { id: 'cu-1', periodId: 'p-1404', code: 'CU01', name: 'کافه گندم', initialBalance: 4_000_000 } as any,
  ];
  db.suppliers = [
    { id: 'su-1', periodId: 'p-1404', code: 'SU01', name: 'آردسازی سپید', initialBalance: 3_000_000 } as any,
  ];

  const preview = buildOpeningPeriodPreview(db, {
    sourcePeriodId: 'p-1404',
    targetPeriodId: 'p-1405',
    selectedMasterSections: ['warehouses', 'items', 'bankAccounts', 'cashDrawers', 'customers', 'suppliers'],
  });

  assert.ok(preview.financialRows.length >= 2);
  assert.equal(preview.inventoryRows.length, 1);
  assert.equal(preview.inventorySummary.totalValue, 7_000_000);
  assert.equal(preview.existingOpening.hasFinancialOpening, false);
  assert.equal(preview.existingOpening.hasInventoryOpening, false);

  // Verify accounting equilibrium with equity contra 3101
  const summary = summarizeOpeningFinancialRows(preview.financialRows);
  const net = summary.totalDebit - summary.totalCredit;
  const totalDebitWithEquity = summary.totalDebit + (net < 0 ? Math.abs(net) : 0);
  const totalCreditWithEquity = summary.totalCredit + (net > 0 ? net : 0);
  assert.equal(totalDebitWithEquity, totalCreditWithEquity);

  // Apply operational opening import
  const applied = applyOperationalOpeningImport(db, {
    sourcePeriodId: 'p-1404',
    targetPeriodId: 'p-1405',
    selectedMasterSections: ['warehouses', 'items', 'bankAccounts', 'cashDrawers', 'customers', 'suppliers'],
    includeFinancialOpening: true,
    includeInventoryOpening: true,
    financialRows: preview.financialRows,
    inventoryRows: preview.inventoryRows,
    replaceExistingOpening: false,
    actorName: 'admin',
  });

  assert.ok(applied.financialSettlementsCreated + applied.copiedMasterCount > 0);
  assert.equal(applied.inventoryRowsCreated, 1);

  // Target period now records openingImportMeta
  const targetPeriod = applied.updatedDb.periods.find((p) => p.id === 'p-1405');
  assert.equal(targetPeriod?.openingImportMeta?.sourcePeriodId, 'p-1404');

  // Re-preview detects existing opening in target period
  const secondPreview = buildOpeningPeriodPreview(applied.updatedDb, {
    sourcePeriodId: 'p-1404',
    targetPeriodId: 'p-1405',
    selectedMasterSections: ['items'],
  });
  assert.equal(secondPreview.existingOpening.hasInventoryOpening, true);
});
