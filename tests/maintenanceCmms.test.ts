import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppDatabase, MaintenanceWorkOrder } from '../src/types';
import {
  ISOLATED_ARRAY_COLLECTIONS,
  detectLockedPeriodMutations,
} from '../src/utils/periodIsolation';
import {
  applyOperationalOpeningImport,
  ALL_OPENING_MASTER_SECTIONS,
} from '../src/utils/periodOpeningEngine';
import {
  applyPartMovementToDatabase,
  buildAssetQrPayload,
  buildAssetQrScanUrl,
  buildPmCycleKey,
  checkAssetWarranty,
  computeMaintenanceKpis,
  getLowStockSpareParts,
  getPeriodMaintenanceSlice,
  hasExistingPmWorkOrder,
  parseAssetCodeFromQrOrQuery,
} from '../src/utils/maintenanceEngine';
import {
  DEFAULT_USER_ROLES,
  canWriteCollection,
  getMaintenanceAccessLevel,
} from '../src/shared/rbac';

function makeBaseDb(): AppDatabase {
  return {
    periods: [
      { id: 'p-1', name: 'سال ۱۴۰۴', startDate: '1404/01/01', endDate: '1404/12/29', isActive: true, createdAt: '2025-03-21' },
      { id: 'p-2', name: 'سال ۱۴۰۵', startDate: '1405/01/01', endDate: '1405/12/29', isActive: true, createdAt: '2026-03-21' },
    ],
    selectedPeriodId: 'p-1',
    itemCategories: [],
    items: [],
    suppliers: [],
    productCategories: [],
    departments: [
      { id: 'dept-1', periodId: 'p-1', name: 'کارگاه نان و شیرینی', code: 'D1' },
      { id: 'dept-2', periodId: 'p-1', name: 'کافه', code: 'D2' },
    ],
    products: [],
    salesPeriods: [],
    productSales: [],
    unitConversions: [],
    productFormulas: [],
    personnel: [],
    payrollPeriods: [],
    payrollItems: [],
    personnelAllocations: [],
    periodOverheads: [],
    procurementOrders: [],
    stockCountAudits: [],
    stockCounts: [],
    purchaseInvoices: [],
    users: [],
    currentUser: null,
    googleSheetsUrl: '',
    syncStatus: 'offline',
    lastSyncTime: '',
    maintenanceAssetCategories: [
      { id: 'mcat-1', periodId: 'p-1', code: 'OVN', name: 'فر و تنور' },
    ],
    maintenanceVendors: [
      { id: 'mvn-1', periodId: 'p-1', code: 'VN-1', name: 'سردسازان پارس', specialty: 'برودت', phone: '09121112233', createdAt: '2025-04-01' },
    ],
    maintenanceAssets: [
      {
        id: 'ast-1',
        periodId: 'p-1',
        assetCode: 'EQ-001',
        name: 'فر دوار ۱۶ دیس',
        categoryId: 'mcat-1',
        departmentId: 'dept-1',
        vendorId: 'mvn-1',
        criticality: 'A',
        status: 'healthy',
        warrantyEndDate: '1406/06/01',
        qrPayload: 'gatan:asset:EQ-001',
        createdAt: '2025-04-01',
      },
      {
        id: 'ast-2',
        periodId: 'p-1',
        assetCode: 'EQ-002',
        name: 'اسپرسو ساز لامارزوکو',
        departmentId: 'dept-2',
        criticality: 'A',
        status: 'healthy',
        warrantyEndDate: '1403/01/01',
        createdAt: '2025-04-01',
      },
    ],
    maintenancePmPlans: [
      {
        id: 'mpm-1',
        periodId: 'p-1',
        code: 'PM-OVN',
        title: 'سرویس مشعل فر دوار',
        assetId: 'ast-1',
        departmentId: 'dept-1',
        cadence: 'monthly',
        nextDueDate: '1404/11/15',
        lastCompletedDate: '1404/10/15',
        checklist: [{ id: 'c1', title: 'بررسی شعله مشعل', isCritical: true }],
        isActive: true,
        createdAt: '2025-04-01',
      },
    ],
    maintenanceSpareParts: [
      {
        id: 'msp-1',
        periodId: 'p-1',
        code: 'SP-01',
        name: 'ترموکوپل فر',
        unit: 'عدد',
        currentStock: 5,
        reorderPoint: 2,
        unitCost: 500000,
        createdAt: '2025-04-01',
      },
      {
        id: 'msp-2',
        periodId: 'p-1',
        code: 'SP-02',
        name: 'واشر هدگروپ اسپرسو',
        unit: 'عدد',
        currentStock: 1,
        reorderPoint: 3,
        unitCost: 200000,
        createdAt: '2025-04-01',
      },
    ],
    maintenancePartMovements: [
      {
        id: 'mpmv-1',
        periodId: 'p-1',
        sparePartId: 'msp-1',
        type: 'purchase',
        quantity: 6,
        unitCost: 500000,
        totalCost: 3000000,
        date: '1404/01/10',
        createdAt: '2025-04-01',
      },
      {
        id: 'mpmv-2',
        periodId: 'p-1',
        sparePartId: 'msp-1',
        type: 'work_order',
        quantity: 1,
        unitCost: 500000,
        totalCost: 500000,
        date: '1404/02/10',
        workOrderId: 'mwo-closed',
        createdAt: '2025-05-01',
      },
    ],
    maintenanceRequests: [
      {
        id: 'mreq-open',
        periodId: 'p-1',
        requestNumber: 'REQ-001',
        assetId: 'ast-1',
        description: 'صدای غیرعادی فن',
        urgency: 'urgent',
        reportedAt: '1404/12/20',
        status: 'new',
        createdAt: '2026-03-10',
      },
      {
        id: 'mreq-resolved',
        periodId: 'p-1',
        requestNumber: 'REQ-002',
        assetId: 'ast-2',
        description: 'نشتی برطرف شده',
        urgency: 'normal',
        reportedAt: '1404/05/01',
        status: 'resolved',
        createdAt: '2025-07-23',
      },
    ],
    maintenanceWorkOrders: [
      {
        id: 'mwo-closed',
        periodId: 'p-1',
        workOrderNumber: 'WO-001',
        source: 'breakdown',
        status: 'closed',
        urgency: 'critical',
        assetId: 'ast-1',
        departmentId: 'dept-1',
        vendorId: 'mvn-1',
        title: 'تعویض ترموکوپل فر',
        problemDescription: 'فر خاموش شد',
        downtimeMinutes: 120,
        consumedParts: [],
        partsCost: 500000,
        laborCost: 300000,
        vendorCost: 1200000,
        totalCost: 2000000,
        createdAt: '2025-05-01',
      },
      {
        id: 'mwo-open',
        periodId: 'p-1',
        workOrderNumber: 'WO-002',
        source: 'breakdown',
        status: 'waiting_parts',
        urgency: 'urgent',
        assetId: 'ast-2',
        departmentId: 'dept-2',
        title: 'تعویض واشر اسپرسو',
        problemDescription: 'نشتی هنگام عصاره‌گیری',
        downtimeMinutes: 60,
        consumedParts: [],
        partsCost: 0,
        laborCost: 0,
        vendorCost: 0,
        totalCost: 0,
        createdAt: '2026-03-15',
      },
    ],
    maintenancePurchaseRequests: [],
  };
}

test('CMMS collections are registered in ISOLATED_ARRAY_COLLECTIONS and isolated by periodId', () => {
  const expectedKeys: Array<keyof AppDatabase> = [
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
  for (const key of expectedKeys) {
    assert.ok(ISOLATED_ARRAY_COLLECTIONS.includes(key), `Missing ${key} in ISOLATED_ARRAY_COLLECTIONS`);
  }

  const db = makeBaseDb();
  const p2Slice = getPeriodMaintenanceSlice(db, 'p-2');
  assert.equal(p2Slice.assets.length, 0);
  assert.equal(p2Slice.workOrders.length, 0);
  assert.equal(p2Slice.spareParts.length, 0);

  const p1Slice = getPeriodMaintenanceSlice(db, 'p-1');
  assert.equal(p1Slice.assets.length, 2);
});

test('Locked period guard blocks CMMS mutations on locked periods', () => {
  const db = makeBaseDb();
  db.periods[0].isLocked = true;

  const mutated: AppDatabase = {
    ...db,
    maintenanceWorkOrders: [
      ...(db.maintenanceWorkOrders || []),
      {
        ...(db.maintenanceWorkOrders![0]),
        id: 'mwo-new',
        workOrderNumber: 'WO-999',
      },
    ],
  };

  const violations = detectLockedPeriodMutations(db, mutated);
  assert.ok(violations.lockedPeriodIds.includes('p-1'), 'Expected locked period p-1 violation');
  assert.ok(violations.collections.includes('maintenanceWorkOrders'), 'Expected maintenanceWorkOrders violation');
});

test('Opening Period copy transfers CMMS masters, resets PM due date, carries spare parts opening stock, and respects optional open WO checkbox', () => {
  const db = makeBaseDb();
  const masterOnlySections = ALL_OPENING_MASTER_SECTIONS;

  // Without optional open work transfer
  const resDefault = applyOperationalOpeningImport(db, {
    sourcePeriodId: 'p-1',
    targetPeriodId: 'p-2',
    selectedMasterSections: masterOnlySections,
    includeFinancialOpening: false,
    includeInventoryOpening: false,
    includeOpenMaintenanceWork: false,
    financialRows: [],
    inventoryRows: [],
    replaceExistingOpening: false,
  });

  const p2Default = getPeriodMaintenanceSlice(resDefault.updatedDb, 'p-2');
  assert.equal(p2Default.categories.length, 1);
  assert.equal(p2Default.vendors.length, 1);
  assert.equal(p2Default.assets.length, 2);
  assert.equal(p2Default.assets[0].qrPayload, 'gatan:asset:EQ-001');
  assert.equal(p2Default.pmPlans.length, 1);
  assert.equal(p2Default.pmPlans[0].nextDueDate, '1405/01/01'); // auto-reset to target start date
  assert.equal(p2Default.pmPlans[0].lastCompletedDate, undefined);
  // Spare part msp-1 ending stock computed from movements (6 - 1 = 5)
  const sp1Target = p2Default.spareParts.find((p) => p.code === 'SP-01');
  assert.ok(sp1Target);
  assert.equal(sp1Target.currentStock, 5);
  const openingMove = p2Default.partMovements.find((m) => m.sparePartId === sp1Target.id && m.type === 'opening');
  assert.ok(openingMove);
  assert.equal(openingMove.quantity, 5);
  // Closed & open WOs NOT transferred by default
  assert.equal(p2Default.requests.length, 0);
  assert.equal(p2Default.workOrders.length, 0);

  // With explicit Admin checkbox for open maintenance work
  const resWithOpen = applyOperationalOpeningImport(db, {
    sourcePeriodId: 'p-1',
    targetPeriodId: 'p-2',
    selectedMasterSections: masterOnlySections,
    includeFinancialOpening: false,
    includeInventoryOpening: false,
    includeOpenMaintenanceWork: true,
    financialRows: [],
    inventoryRows: [],
    replaceExistingOpening: false,
  });

  const p2WithOpen = getPeriodMaintenanceSlice(resWithOpen.updatedDb, 'p-2');
  assert.equal(p2WithOpen.requests.length, 1);
  assert.equal(p2WithOpen.requests[0].requestNumber, 'REQ-001');
  assert.equal(p2WithOpen.workOrders.length, 1);
  assert.equal(p2WithOpen.workOrders[0].workOrderNumber, 'WO-002');
});

test('QR payload round-trip and warranty active check work accurately', () => {
  const db = makeBaseDb();
  const asset1 = db.maintenanceAssets![0];
  const asset2 = db.maintenanceAssets![1];

  const payload = buildAssetQrPayload(asset1);
  assert.equal(payload, 'gatan:asset:EQ-001');
  assert.equal(parseAssetCodeFromQrOrQuery(payload), 'EQ-001');

  const scanUrl = buildAssetQrScanUrl(asset1, 'https://gattan.ir');
  assert.equal(parseAssetCodeFromQrOrQuery(scanUrl), 'EQ-001');

  assert.equal(checkAssetWarranty(asset1, '1405/01/01').isActive, true);
  assert.equal(checkAssetWarranty(asset2, '1405/01/01').isActive, false);
});

test('PM duplicate work order prevention works for same cycle key', () => {
  const db = makeBaseDb();
  const plan = db.maintenancePmPlans![0];
  const existingWOs: MaintenanceWorkOrder[] = [
    {
      id: 'mwo-pm-1',
      periodId: 'p-1',
      source: 'pm',
      status: 'open',
      urgency: 'normal',
      assetId: 'ast-1',
      pmPlanId: plan.id,
      pmCycleKey: buildPmCycleKey(plan),
      title: plan.title,
      problemDescription: '',
      scheduledDate: plan.nextDueDate,
      consumedParts: [],
      partsCost: 0,
      laborCost: 0,
      vendorCost: 0,
      totalCost: 0,
      createdAt: '2026-02-01',
    },
  ];
  assert.ok(hasExistingPmWorkOrder(existingWOs, plan));
});

test('Spare part movement engine computes weighted average cost, deducts stock, prevents negative stock, and detects low stock', () => {
  const db = makeBaseDb();
  const lowBefore = getLowStockSpareParts(db.maintenanceSpareParts!);
  assert.equal(lowBefore.length, 1);
  assert.equal(lowBefore[0].code, 'SP-02');

  // Inbound purchase: 5 @ 500,000 + 5 @ 700,000 => 10 @ 600,000
  const afterBuy = applyPartMovementToDatabase(db, {
    periodId: 'p-1',
    sparePartId: 'msp-1',
    type: 'purchase',
    quantity: 5,
    unitCost: 700000,
    date: '1404/03/01',
  });
  assert.equal(afterBuy.updatedPart.currentStock, 10);
  assert.equal(afterBuy.updatedPart.unitCost, 600000);

  // Consume 3
  const afterUse = applyPartMovementToDatabase(afterBuy.updatedDb, {
    periodId: 'p-1',
    sparePartId: 'msp-1',
    type: 'work_order',
    quantity: 3,
    workOrderId: 'mwo-open',
    date: '1404/03/02',
  });
  assert.equal(afterUse.updatedPart.currentStock, 7);
  assert.equal(afterUse.movement.totalCost, 1800000);

  // Guard negative stock
  assert.throws(() =>
    applyPartMovementToDatabase(afterUse.updatedDb, {
      periodId: 'p-1',
      sparePartId: 'msp-1',
      type: 'work_order',
      quantity: 99,
    })
  );
});

test('KPI dashboard computes downtime hours, total cost by department, and vendor spend accurately', () => {
  const db = makeBaseDb();
  const kpi = computeMaintenanceKpis(db, 'p-1', '1404/12/01');
  assert.equal(kpi.totalAssets, 2);
  assert.equal(kpi.openWorkOrdersCount, 1);
  assert.equal(kpi.closedWorkOrdersCount, 1);
  assert.equal(kpi.totalDowntimeHours, 3); // 120 + 60 = 180 min = 3 hours
  assert.equal(kpi.totalCost, 2000000);
  assert.equal(kpi.overduePmCount, 1); // 1404/11/15 < 1404/12/01
  assert.equal(kpi.vendorSpend.length, 1);
  assert.equal(kpi.vendorSpend[0].totalCost, 1200000);
});

test('RBAC defines all 3 Maintenance roles with exact permissions and collection write access', () => {
  const reporter = DEFAULT_USER_ROLES.find((r) => r.id === 'role-maintenance-reporter')!;
  const tech = DEFAULT_USER_ROLES.find((r) => r.id === 'role-maintenance-technician')!;
  const manager = DEFAULT_USER_ROLES.find((r) => r.id === 'role-maintenance-manager')!;

  assert.equal(getMaintenanceAccessLevel({ permissions: reporter.permissions }), 'maintenance_reporter');
  assert.equal(getMaintenanceAccessLevel({ permissions: tech.permissions }), 'maintenance_technician');
  assert.equal(getMaintenanceAccessLevel({ permissions: manager.permissions }), 'maintenance_manager');
  assert.equal(getMaintenanceAccessLevel({ permissions: ['sales'] }), 'none');

  assert.equal(canWriteCollection({ permissions: tech.permissions }, 'maintenanceWorkOrders'), true);
  assert.equal(canWriteCollection({ permissions: ['sales'] }, 'maintenanceWorkOrders'), false);
});
