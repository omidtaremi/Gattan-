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
  DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL,
  applyPartMovementToDatabase,
  approveMaintenancePurchaseByManager,
  buildAssetQrPayload,
  buildAssetQrScanUrl,
  buildPmCycleKey,
  checkAssetWarranty,
  computeMaintenanceKpis,
  getLowStockSpareParts,
  getPeriodMaintenanceSlice,
  getPurchaseRequestLines,
  hasExistingPmWorkOrder,
  parseAssetCodeFromQrOrQuery,
  recordDirectMaintenancePurchase,
  reviewMaintenancePurchaseAccounting,
  submitMaintenancePurchaseForAccounting,
} from '../src/utils/maintenanceEngine';
import {
  DEFAULT_USER_ROLES,
  canApproveMaintenanceAccounting,
  canApproveMaintenancePurchaseManager,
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

test('Direct technician purchase updates CMMS stock and stays strictly separate from procurementOrders and financial ledgers', () => {
  const db = makeBaseDb();
  const initialProcurementCount = db.procurementOrders.length;
  const initialPurchaseInvoiceCount = db.purchaseInvoices.length;
  const initialTreasuryPaymentCount = (db.treasuryPayments || []).length;
  const initialOverheadCount = db.periodOverheads.length;

  const res = recordDirectMaintenancePurchase(db, {
    periodId: 'p-1',
    sparePartId: 'msp-2', // stock = 1, unitCost = 200,000
    quantity: 4,
    actualAmount: 1_200_000, // 300,000 each
    purchaseSource: 'petty_cash',
    vendorName: 'لوازم قهوه مرکزی',
    invoiceNo: 'INV-1042',
    invoiceDate: '1404/10/12',
    requestedBy: 'علی رضایی',
  });

  assert.equal(res.requiresManagerApproval, false);
  assert.equal(res.purchaseRequest.status, 'purchased');
  assert.equal(res.purchaseRequest.purchaseSource, 'petty_cash');
  assert.equal(res.purchaseRequest.actualAmount, 1_200_000);
  assert.ok(res.inboundMovement);
  assert.equal(res.outboundMovement, undefined);
  assert.equal(res.updatedDb.procurementOrders.length, initialProcurementCount);
  assert.equal(res.updatedDb.purchaseInvoices.length, initialPurchaseInvoiceCount);
  assert.equal((res.updatedDb.treasuryPayments || []).length, initialTreasuryPaymentCount);
  assert.equal(res.updatedDb.periodOverheads.length, initialOverheadCount);

  const updatedPart = res.updatedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-2')!;
  assert.equal(updatedPart.currentStock, 5);
  assert.equal(updatedPart.unitCost, 280_000); // (1*200k + 4*300k) / 5
});

test('Emergency purchase above limit routes to pending_manager_approval with zero stock movements until manager approval', () => {
  const db = makeBaseDb();
  const movesBefore = db.maintenancePartMovements!.length;
  const stockBefore = db.maintenanceSpareParts!.find((p) => p.id === 'msp-1')!.currentStock;
  const overLimitAmount = DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL + 5_000_000;

  const pendingRes = recordDirectMaintenancePurchase(db, {
    periodId: 'p-1',
    sparePartId: 'msp-1',
    quantity: 2,
    actualAmount: overLimitAmount,
    purchaseSource: 'personal_reimbursement',
    vendorName: 'نمایندگی فر پارس',
    invoiceNo: 'EMG-99',
    workOrderId: 'mwo-open',
    consumeImmediately: true,
    requestedBy: 'تکنسین نت',
  });

  assert.equal(pendingRes.requiresManagerApproval, true);
  assert.equal(pendingRes.purchaseRequest.status, 'pending_manager_approval');
  assert.equal(pendingRes.inboundMovement, undefined);
  assert.equal(pendingRes.outboundMovement, undefined);
  assert.equal(pendingRes.updatedDb.maintenancePartMovements!.length, movesBefore);
  assert.equal(
    pendingRes.updatedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-1')!.currentStock,
    stockBefore
  );

  // Manager approves and records movements atomically (immediate consume on mwo-open)
  const approvedDb = approveMaintenancePurchaseByManager(pendingRes.updatedDb, {
    periodId: 'p-1',
    purchaseRequestId: pendingRes.purchaseRequest.id,
    approvedBy: 'مدیر فنی',
    markPurchasedWithMovements: true,
  });

  const prAfter = approvedDb.maintenancePurchaseRequests!.find((r) => r.id === pendingRes.purchaseRequest.id)!;
  assert.equal(prAfter.status, 'purchased');
  assert.equal(prAfter.emergencyApprovalRequired, false);
  assert.equal(prAfter.managerApprovedBy, 'مدیر فنی');
  assert.equal(approvedDb.maintenancePartMovements!.length, movesBefore + 2);
  assert.equal(
    approvedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-1')!.currentStock,
    stockBefore
  );
  const woAfter = approvedDb.maintenanceWorkOrders!.find((w) => w.id === 'mwo-open')!;
  assert.equal(woAfter.consumedParts.length, 1);
  assert.ok(woAfter.partsCost > 0);
  assert.equal(woAfter.totalCost, woAfter.partsCost + woAfter.laborCost + woAfter.vendorCost);
});

test('Atomic immediate consume records both inbound and outbound movements, keeps net stock delta 0, and updates WO costs', () => {
  const db = makeBaseDb();
  const partBefore = db.maintenanceSpareParts!.find((p) => p.id === 'msp-2')!;
  const movesBefore = db.maintenancePartMovements!.length;

  const res = recordDirectMaintenancePurchase(db, {
    periodId: 'p-1',
    sparePartId: 'msp-2',
    quantity: 2,
    actualAmount: 600_000, // 300,000 each
    purchaseSource: 'personal_reimbursement',
    vendorName: 'پخش قطعات کافه',
    invoiceNo: 'IC-22',
    workOrderId: 'mwo-open',
    consumeImmediately: true,
    requestedBy: 'مسئول نت',
  });

  assert.ok(res.inboundMovement);
  assert.equal(res.inboundMovement!.type, 'purchase');
  assert.ok(res.outboundMovement);
  assert.equal(res.outboundMovement!.type, 'work_order');
  assert.equal(res.updatedDb.maintenancePartMovements!.length, movesBefore + 2);

  const partAfter = res.updatedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-2')!;
  assert.equal(partAfter.currentStock, partBefore.currentStock); // net delta = 0

  assert.ok(res.updatedWorkOrder);
  assert.equal(res.updatedWorkOrder!.consumedParts.length, 1);
  assert.equal(res.updatedWorkOrder!.consumedParts[0].sparePartId, 'msp-2');
  assert.equal(res.updatedWorkOrder!.partsCost, res.outboundMovement!.totalCost);
  assert.equal(res.updatedWorkOrder!.totalCost, res.outboundMovement!.totalCost);
});

test('Submitting direct purchase for accounting requires invoiceImageUrl', () => {
  const db = makeBaseDb();

  // Direct submission without invoiceImageUrl throws
  assert.throws(() =>
    recordDirectMaintenancePurchase(db, {
      periodId: 'p-1',
      sparePartId: 'msp-1',
      quantity: 1,
      actualAmount: 500_000,
      purchaseSource: 'petty_cash',
      submitForAccounting: true,
      requestedBy: 'تکنسین نت',
    })
  );

  // Record purchase without image first, then attempt submit without image -> throws
  const created = recordDirectMaintenancePurchase(db, {
    periodId: 'p-1',
    sparePartId: 'msp-1',
    quantity: 1,
    actualAmount: 500_000,
    purchaseSource: 'petty_cash',
    requestedBy: 'تکنسین نت',
  });
  assert.equal(created.purchaseRequest.status, 'purchased');

  assert.throws(() =>
    submitMaintenancePurchaseForAccounting(created.updatedDb, {
      periodId: 'p-1',
      purchaseRequestId: created.purchaseRequest.id,
    })
  );

  // With invoiceImageUrl -> transitions to pending_accounting
  const submittedDb = submitMaintenancePurchaseForAccounting(created.updatedDb, {
    periodId: 'p-1',
    purchaseRequestId: created.purchaseRequest.id,
    invoiceImageUrl: 'data:image/png;base64,iVBORw0KGgo=',
    invoiceNo: 'F-77',
  });
  const pr = submittedDb.maintenancePurchaseRequests!.find((r) => r.id === created.purchaseRequest.id)!;
  assert.equal(pr.status, 'pending_accounting');
  assert.equal(pr.invoiceImageUrl, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(pr.invoiceNo, 'F-77');
});

test('Accounting review workflow handles reject, approve, and settle without auto-posting accounting vouchers', () => {
  const db = makeBaseDb();
  const created = recordDirectMaintenancePurchase(db, {
    periodId: 'p-1',
    sparePartId: 'msp-1',
    quantity: 1,
    actualAmount: 1_500_000,
    purchaseSource: 'personal_reimbursement',
    invoiceImageUrl: 'data:image/jpeg;base64,/9j/4AAQ=',
    submitForAccounting: true,
    requestedBy: 'تکنسین نت',
  });
  const prId = created.purchaseRequest.id;
  assert.equal(created.purchaseRequest.status, 'pending_accounting');

  // Reject without reason throws
  assert.throws(() =>
    reviewMaintenancePurchaseAccounting(created.updatedDb, {
      periodId: 'p-1',
      purchaseRequestId: prId,
      action: 'reject',
      reviewerName: 'حسابدار ارشد',
    })
  );

  // Reject with reason succeeds
  const rejectedDb = reviewMaintenancePurchaseAccounting(created.updatedDb, {
    periodId: 'p-1',
    purchaseRequestId: prId,
    action: 'reject',
    reviewerName: 'حسابدار ارشد',
    rejectionReason: 'تصویر فاکتور ناخوانا است',
  });
  const rejectedPr = rejectedDb.maintenancePurchaseRequests!.find((r) => r.id === prId)!;
  assert.equal(rejectedPr.status, 'rejected');
  assert.equal(rejectedPr.rejectionReason, 'تصویر فاکتور ناخوانا است');
  assert.equal(rejectedPr.isSettled, false);

  // Resubmit and approve as capital improvement on dept-2
  const resubmittedDb = submitMaintenancePurchaseForAccounting(rejectedDb, {
    periodId: 'p-1',
    purchaseRequestId: prId,
    invoiceImageUrl: 'data:image/jpeg;base64,CLEAR=',
  });
  const approvedDb = reviewMaintenancePurchaseAccounting(resubmittedDb, {
    periodId: 'p-1',
    purchaseRequestId: prId,
    action: 'approve',
    reviewerName: 'حسابدار ارشد',
    costType: 'capital',
    departmentId: 'dept-2',
    accountingNote: 'تأیید بهسازی تجهیز',
  });
  const approvedPr = approvedDb.maintenancePurchaseRequests!.find((r) => r.id === prId)!;
  assert.equal(approvedPr.status, 'accounting_approved');
  assert.equal(approvedPr.costType, 'capital');
  assert.equal(approvedPr.departmentId, 'dept-2');
  assert.equal(approvedPr.rejectionReason, undefined);
  assert.equal(approvedDb.procurementOrders.length, db.procurementOrders.length);
  assert.equal(approvedDb.purchaseInvoices.length, db.purchaseInvoices.length);
  assert.equal((approvedDb.treasuryPayments || []).length, (db.treasuryPayments || []).length);

  // Settle
  const settledDb = reviewMaintenancePurchaseAccounting(approvedDb, {
    periodId: 'p-1',
    purchaseRequestId: prId,
    action: 'settle',
    reviewerName: 'حسابدار ارشد',
    accountingNote: 'تسویه شد با شبا',
  });
  const settledPr = settledDb.maintenancePurchaseRequests!.find((r) => r.id === prId)!;
  assert.equal(settledPr.status, 'settled');
  assert.equal(settledPr.isSettled, true);
  assert.equal(settledPr.settledBy, 'حسابدار ارشد');
  assert.ok(settledPr.settledAt);
  assert.equal(settledDb.procurementOrders.length, db.procurementOrders.length);
  assert.equal(settledDb.purchaseInvoices.length, db.purchaseInvoices.length);
  assert.equal((settledDb.treasuryPayments || []).length, (db.treasuryPayments || []).length);
});

test('Strict per-collection RBAC enforces exact sub-permissions for CMMS roles and accounting queue', () => {
  const reporter = DEFAULT_USER_ROLES.find((r) => r.id === 'role-maintenance-reporter')!;
  const tech = DEFAULT_USER_ROLES.find((r) => r.id === 'role-maintenance-technician')!;
  const manager = DEFAULT_USER_ROLES.find((r) => r.id === 'role-maintenance-manager')!;
  const accountingUser = { permissions: ['accounting'] };

  // Reporter: only maintenanceRequests
  assert.equal(canWriteCollection({ permissions: reporter.permissions }, 'maintenanceRequests'), true);
  for (const denied of [
    'maintenanceAssets',
    'maintenanceAssetCategories',
    'maintenanceVendors',
    'maintenanceSpareParts',
    'maintenancePmPlans',
    'maintenancePurchaseRequests',
  ] as const) {
    assert.equal(canWriteCollection({ permissions: reporter.permissions }, denied), false, `Reporter must not write ${denied}`);
  }

  // Technician: operational collections only, NOT master data
  for (const allowed of [
    'maintenanceRequests',
    'maintenanceWorkOrders',
    'maintenancePmPlans',
    'maintenanceSpareParts',
    'maintenancePartMovements',
    'maintenancePurchaseRequests',
  ] as const) {
    assert.equal(canWriteCollection({ permissions: tech.permissions }, allowed), true, `Tech should write ${allowed}`);
  }
  for (const denied of [
    'maintenanceAssets',
    'maintenanceAssetCategories',
    'maintenanceVendors',
  ] as const) {
    assert.equal(canWriteCollection({ permissions: tech.permissions }, denied), false, `Tech must not write ${denied}`);
  }

  // Manager: all 9 CMMS collections
  for (const allKey of [
    'maintenanceAssetCategories',
    'maintenanceAssets',
    'maintenanceRequests',
    'maintenanceWorkOrders',
    'maintenancePmPlans',
    'maintenanceSpareParts',
    'maintenancePartMovements',
    'maintenanceVendors',
    'maintenancePurchaseRequests',
  ] as const) {
    assert.equal(canWriteCollection({ permissions: manager.permissions }, allKey), true, `Manager should write ${allKey}`);
  }
  assert.equal(canApproveMaintenancePurchaseManager({ permissions: manager.permissions }), true);

  // Accounting approval strictness
  assert.equal(canWriteCollection(accountingUser, 'maintenancePurchaseRequests'), true);
  assert.equal(canApproveMaintenanceAccounting(accountingUser), true);
  assert.equal(canApproveMaintenanceAccounting({ permissions: tech.permissions }), false);
  assert.equal(canApproveMaintenanceAccounting({ permissions: reporter.permissions }), false);
});

test('Multi-line direct purchase supports mixed consumeImmediately/stock lines under one invoice header and photo', () => {
  const db = makeBaseDb();
  const initialProcurementCount = db.procurementOrders.length;
  const part1Before = db.maintenanceSpareParts!.find((p) => p.id === 'msp-1')!; // stock 5, cost 500k
  const part2Before = db.maintenanceSpareParts!.find((p) => p.id === 'msp-2')!; // stock 1, cost 200k
  const movesBefore = db.maintenancePartMovements!.length;

  const res = recordDirectMaintenancePurchase(db, {
    periodId: 'p-1',
    items: [
      {
        sparePartId: 'msp-1',
        quantity: 1,
        totalCost: 1_000_000,
        workOrderId: 'mwo-open',
        consumeImmediately: true,
      },
      {
        sparePartId: 'msp-2',
        quantity: 3,
        totalCost: 900_000, // 300k each -> stays in stock
        consumeImmediately: false,
      },
    ],
    purchaseSource: 'petty_cash',
    vendorName: 'بازار قطعات صنعتی',
    invoiceNo: 'ML-101',
    invoiceDate: '1404/10/15',
    invoiceImageUrl: 'data:image/png;base64,ONE_INVOICE_IMAGE',
    submitForAccounting: true,
    notes: 'یک فاکتور شامل دو ردیف با مصرف متفاوت',
    requestedBy: 'علی رضایی',
  });

  assert.equal(res.requiresManagerApproval, false);
  assert.equal(res.purchaseRequest.status, 'pending_accounting');
  assert.equal(res.purchaseRequest.items?.length, 2);
  assert.equal(res.purchaseRequest.subtotalAmount, 1_900_000);
  assert.equal(res.purchaseRequest.adjustmentAmount, 0);
  assert.equal(res.purchaseRequest.actualAmount, 1_900_000);
  assert.equal(res.purchaseRequest.invoiceImageUrl, 'data:image/png;base64,ONE_INVOICE_IMAGE');
  assert.equal(res.purchaseRequest.notes, 'یک فاکتور شامل دو ردیف با مصرف متفاوت');
  assert.equal(res.inboundMovements.length, 2);
  assert.equal(res.outboundMovements.length, 1);
  assert.equal(res.updatedDb.maintenancePartMovements!.length, movesBefore + 3); // 2 in + 1 out
  assert.equal(res.updatedDb.procurementOrders.length, initialProcurementCount);

  // msp-1 bought 1 and consumed 1 -> net stock unchanged
  const part1After = res.updatedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-1')!;
  assert.equal(part1After.currentStock, part1Before.currentStock);

  // msp-2 bought 3 and kept in stock -> stock +3, weighted avg updated
  const part2After = res.updatedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-2')!;
  assert.equal(part2After.currentStock, part2Before.currentStock + 3);
  assert.equal(part2After.unitCost, 275_000); // (1*200k + 3*300k) / 4

  // WO got only the consumed line (msp-1)
  const woAfter = res.updatedDb.maintenanceWorkOrders!.find((w) => w.id === 'mwo-open')!;
  assert.equal(woAfter.consumedParts.length, 1);
  assert.equal(woAfter.consumedParts[0].sparePartId, 'msp-1');
  assert.equal(woAfter.partsCost, res.outboundMovements[0].totalCost);

  // getPurchaseRequestLines returns exact stored items
  assert.equal(getPurchaseRequestLines(res.purchaseRequest).length, 2);
});

test('Emergency limit is enforced strictly on multi-line grand total even when every individual line is below limit', () => {
  const db = makeBaseDb();
  const halfPlus = Math.floor(DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL * 0.6);
  assert.ok(halfPlus < DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL);
  assert.ok(halfPlus * 2 > DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL);

  const movesBefore = db.maintenancePartMovements!.length;
  const p1Before = db.maintenanceSpareParts!.find((p) => p.id === 'msp-1')!.currentStock;
  const p2Before = db.maintenanceSpareParts!.find((p) => p.id === 'msp-2')!.currentStock;

  const pendingRes = recordDirectMaintenancePurchase(db, {
    periodId: 'p-1',
    items: [
      {
        sparePartId: 'msp-1',
        quantity: 1,
        totalCost: halfPlus,
        workOrderId: 'mwo-open',
        consumeImmediately: true,
      },
      {
        sparePartId: 'msp-2',
        quantity: 2,
        totalCost: halfPlus,
        consumeImmediately: false,
      },
    ],
    purchaseSource: 'personal_reimbursement',
    vendorName: 'پخش قطعات تهران',
    invoiceNo: 'SPLIT-GUARD-1',
    invoiceImageUrl: 'data:image/png;base64,SPLIT_PROOF',
    requestedBy: 'تکنسین نت',
  });

  // MUST block because grand total exceeds limit!
  assert.equal(pendingRes.requiresManagerApproval, true);
  assert.equal(pendingRes.purchaseRequest.status, 'pending_manager_approval');
  assert.equal(pendingRes.inboundMovements.length, 0);
  assert.equal(pendingRes.outboundMovements.length, 0);
  assert.equal(pendingRes.updatedDb.maintenancePartMovements!.length, movesBefore);
  assert.equal(pendingRes.updatedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-1')!.currentStock, p1Before);
  assert.equal(pendingRes.updatedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-2')!.currentStock, p2Before);

  // Manager approves once -> BOTH lines execute atomically and route to pending_accounting (invoice image already attached)
  const approvedDb = approveMaintenancePurchaseByManager(pendingRes.updatedDb, {
    periodId: 'p-1',
    purchaseRequestId: pendingRes.purchaseRequest.id,
    approvedBy: 'مدیر فنی',
    markPurchasedWithMovements: true,
  });

  const prAfter = approvedDb.maintenancePurchaseRequests!.find((r) => r.id === pendingRes.purchaseRequest.id)!;
  assert.equal(prAfter.status, 'pending_accounting');
  assert.equal(prAfter.emergencyApprovalRequired, false);
  assert.ok(prAfter.items![0].inboundMovementId);
  assert.ok(prAfter.items![0].outboundMovementId);
  assert.ok(prAfter.items![1].inboundMovementId);
  assert.equal(prAfter.items![1].outboundMovementId, undefined);
  assert.equal(approvedDb.maintenancePartMovements!.length, movesBefore + 3);
  assert.equal(approvedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-1')!.currentStock, p1Before);
  assert.equal(approvedDb.maintenanceSpareParts!.find((p) => p.id === 'msp-2')!.currentStock, p2Before + 2);
});

test('Header adjustmentAmount (freight/discount) is reflected in grand total, emergency limit check, and unit cost allocation', () => {
  const db = makeBaseDb();
  const limit = DEFAULT_EMERGENCY_PURCHASE_LIMIT_RIAL;

  // Subtotal is below limit (limit - 200,000), freight (+500,000) pushes grand total over limit!
  const pendingRes = recordDirectMaintenancePurchase(db, {
    periodId: 'p-1',
    items: [
      { sparePartId: 'msp-1', quantity: 1, totalCost: Math.floor((limit - 200_000) / 2) },
      { sparePartId: 'msp-2', quantity: 1, totalCost: limit - 200_000 - Math.floor((limit - 200_000) / 2) },
    ],
    adjustmentAmount: 500_000,
    purchaseSource: 'petty_cash',
    vendorName: 'ابزار مرکزی',
    requestedBy: 'تکنسین نت',
  });

  assert.equal(pendingRes.purchaseRequest.subtotalAmount, limit - 200_000);
  assert.equal(pendingRes.purchaseRequest.adjustmentAmount, 500_000);
  assert.equal(pendingRes.purchaseRequest.actualAmount, limit + 300_000);
  assert.equal(pendingRes.requiresManagerApproval, true);
  assert.equal(pendingRes.purchaseRequest.status, 'pending_manager_approval');

  // Below limit with discount: subtotal (limit + 200,000) - discount (400,000) = limit - 200,000 -> executes immediately!
  const discountedRes = recordDirectMaintenancePurchase(db, {
    periodId: 'p-1',
    items: [
      { sparePartId: 'msp-2', quantity: 2, totalCost: limit + 200_000 },
    ],
    adjustmentAmount: -400_000,
    purchaseSource: 'petty_cash',
    vendorName: 'ابزار مرکزی',
    requestedBy: 'تکنسین نت',
  });

  assert.equal(discountedRes.requiresManagerApproval, false);
  assert.equal(discountedRes.purchaseRequest.actualAmount, limit - 200_000);
  assert.equal(discountedRes.inboundMovements[0].unitCost, Math.round((limit - 200_000) / 2));
});
