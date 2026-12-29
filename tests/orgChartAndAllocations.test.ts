import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import type { AppDatabase, OrgPosition } from '../src/types';
import {
  ISOLATED_ARRAY_COLLECTIONS,
  detectLockedPeriodMutations,
} from '../src/utils/periodIsolation';
import { getPrefixForCollection } from '../src/utils/simpleId';
import { canWriteCollection } from '../src/shared/rbac';
import {
  ALL_OPENING_MASTER_SECTIONS,
  applyOperationalOpeningImport,
} from '../src/utils/periodOpeningEngine';
import { importExcelToDatabase } from '../src/utils/excelService';
import {
  assignEmployeeSingleDestination,
  buildOrgTree,
  computeEmployeeAllocationSummary,
  computePositionOccupancyMap,
  computeSectionStaffingMap,
  getPeriodOrgPositions,
  getPositionDeleteProtection,
  normalizeEmployeeAllocationShares,
  reparentChildrenAndRemovePosition,
  replaceEmployeeSplitAllocations,
  unassignEmployeeInPeriod,
  wouldCreateHierarchyCycle,
} from '../src/utils/orgChartEngine';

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
      { id: 'dept-1', periodId: 'p-1', name: 'کارگاه شیرینی' },
      { id: 'dept-2', periodId: 'p-1', name: 'کافه' },
    ],
    productionSections: [
      { id: 'sec-1', periodId: 'p-1', name: 'خشک‌کاری', minStaff: 2, departmentCategoryId: 'dept-1' },
      { id: 'sec-2', periodId: 'p-1', name: 'ترکاری', minStaff: 1, departmentCategoryId: 'dept-1' },
    ],
    products: [],
    salesPeriods: [],
    productSales: [],
    unitConversions: [],
    productFormulas: [],
    personnel: [
      {
        id: 'emp-1',
        periodId: 'p-1',
        employeeCode: '1001',
        fullName: 'رضا محمدی',
        firstName: 'رضا',
        lastName: 'محمدی',
        isActive: true,
        role: 'استادکار خشک‌کاری',
      } as any,
      {
        id: 'emp-2',
        periodId: 'p-1',
        employeeCode: '1002',
        fullName: 'سارا کریمی',
        firstName: 'سارا',
        lastName: 'کریمی',
        isActive: true,
        role: 'کمک‌قناد',
      } as any,
      {
        id: 'emp-3',
        periodId: 'p-1',
        employeeCode: '1003',
        fullName: 'مهدی حسینی',
        firstName: 'مهدی',
        lastName: 'حسینی',
        isActive: false, // inactive employee — must NOT count toward occupancy
        role: 'استادکار خشک‌کاری',
      } as any,
    ],
    personnelContracts: [
      {
        id: 'cnt-1',
        periodId: 'p-1',
        employeeCode: '1001',
        contractStartDate: '1404/01/01',
        contractEndDate: '1404/12/29',
        contractDurationMonths: 12,
        contractBaseSalary: 150000000,
        role: 'استادکار خشک‌کاری',
        positionId: 'posn-2',
        isActive: true,
      },
      {
        id: 'cnt-2',
        periodId: 'p-1',
        employeeCode: '1002',
        contractStartDate: '1404/01/01',
        contractEndDate: '1404/12/29',
        contractDurationMonths: 12,
        contractBaseSalary: 120000000,
        role: 'کمک‌قناد',
        positionId: 'posn-3',
        isActive: true,
      },
      {
        id: 'cnt-3',
        periodId: 'p-1',
        employeeCode: '1003',
        contractStartDate: '1404/01/01',
        contractEndDate: '1404/12/29',
        contractDurationMonths: 12,
        contractBaseSalary: 150000000,
        role: 'استادکار خشک‌کاری',
        positionId: 'posn-2',
        isActive: true,
      },
    ],
    payrollPeriods: [],
    payrollItems: [],
    personnelAllocations: [
      {
        id: 'alloc-1',
        periodId: 'p-1',
        employeeCode: '1001',
        departmentCategoryId: 'dept-1',
        productionSectionId: 'sec-1',
        sharePercent: 60,
      },
      {
        id: 'alloc-2',
        periodId: 'p-1',
        employeeCode: '1001',
        departmentCategoryId: 'dept-1',
        productionSectionId: 'sec-2',
        sharePercent: 40,
      },
      {
        id: 'alloc-3',
        periodId: 'p-2', // different fiscal period
        employeeCode: '1001',
        departmentCategoryId: 'dept-2',
        sharePercent: 100,
      },
    ],
    orgPositions: [
      {
        id: 'posn-1',
        periodId: 'p-1',
        code: 'POS-100',
        title: 'سرپرست تولید',
        departmentId: 'dept-1',
        costType: 'indirect_production',
        headcountCapacity: 1,
        defaultResponsibilityAllowance: 15000000,
        isActive: true,
      },
      {
        id: 'posn-2',
        periodId: 'p-1',
        code: 'POS-101',
        title: 'استادکار خشک‌کاری',
        parentId: 'posn-1',
        departmentId: 'dept-1',
        productionSectionId: 'sec-1',
        costType: 'direct_production',
        headcountCapacity: 1,
        jobSummary: 'مدیریت تولید و پخت شیرینی خشک',
        isActive: true,
      },
      {
        id: 'posn-3',
        periodId: 'p-1',
        code: 'POS-102',
        title: 'کمک‌قناد',
        parentId: 'posn-2',
        departmentId: 'dept-1',
        productionSectionId: 'sec-1',
        costType: 'direct_production',
        headcountCapacity: 2,
        isActive: true,
      },
    ],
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
  };
}

test('orgPositions is registered in ISOLATED_ARRAY_COLLECTIONS, simpleId prefix, RBAC, and isolated per periodId', () => {
  assert.ok(ISOLATED_ARRAY_COLLECTIONS.includes('orgPositions'));
  assert.equal(getPrefixForCollection('orgPositions'), 'posn');
  assert.equal(canWriteCollection({ permissions: ['payroll'] }, 'orgPositions'), true);
  assert.equal(canWriteCollection({ permissions: ['sales'] }, 'orgPositions'), false);

  const db = makeBaseDb();
  assert.equal(getPeriodOrgPositions(db, 'p-1').length, 3);
  assert.equal(getPeriodOrgPositions(db, 'p-2').length, 0);

  // Locked period guard blocks orgPositions and personnelAllocations mutations
  db.periods[0].isLocked = true;
  const mutated: AppDatabase = {
    ...db,
    orgPositions: [
      ...(db.orgPositions || []),
      {
        id: 'posn-99',
        periodId: 'p-1',
        title: 'باریستا',
        costType: 'direct_production',
        headcountCapacity: 1,
        isActive: true,
      },
    ],
  };
  const violations = detectLockedPeriodMutations(db, mutated);
  assert.ok(violations.lockedPeriodIds.includes('p-1'));
  assert.ok(violations.collections.includes('orgPositions'));
});

test('Org chart hierarchy prevents self/descendant cycles and builds clean auto-layout tree', () => {
  const db = makeBaseDb();
  const positions = getPeriodOrgPositions(db, 'p-1');

  assert.equal(wouldCreateHierarchyCycle(positions, 'posn-1', 'posn-1'), true); // self
  assert.equal(wouldCreateHierarchyCycle(positions, 'posn-1', 'posn-2'), true); // direct child
  assert.equal(wouldCreateHierarchyCycle(positions, 'posn-1', 'posn-3'), true); // grandchild
  assert.equal(wouldCreateHierarchyCycle(positions, 'posn-3', 'posn-1'), false); // valid ancestor

  const tree = buildOrgTree(positions);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].position.id, 'posn-1');
  assert.equal(tree[0].children[0].position.id, 'posn-2');
  assert.equal(tree[0].children[0].children[0].position.id, 'posn-3');
});

test('Position capacity/occupancy counts active personnel accurately and delete protection guards linked positions', () => {
  const db = makeBaseDb();
  const positions = getPeriodOrgPositions(db, 'p-1');
  const occupancy = computePositionOccupancyMap(
    positions,
    db.personnelContracts || [],
    db.personnel || [],
    'p-1'
  );

  // posn-1: capacity 1, active 0 -> understaffed
  assert.equal(occupancy.get('posn-1')!.activeCount, 0);
  assert.equal(occupancy.get('posn-1')!.status, 'understaffed');

  // posn-2: capacity 1, emp-1 active + emp-3 inactive -> activeCount MUST be 1 (filled)
  assert.equal(occupancy.get('posn-2')!.activeCount, 1);
  assert.equal(occupancy.get('posn-2')!.status, 'filled');

  // posn-3: capacity 2, emp-2 active -> 1 / 2 understaffed
  assert.equal(occupancy.get('posn-3')!.activeCount, 1);
  assert.equal(occupancy.get('posn-3')!.status, 'understaffed');

  // Overstaffed test (second distinct active employee assigned to capacity-1 posn-2)
  const extraPersonnel = [
    ...(db.personnel || []),
    {
      id: 'emp-4',
      periodId: 'p-1',
      employeeCode: '1004',
      fullName: 'نگار رضایی',
      firstName: 'نگار',
      lastName: 'رضایی',
      isActive: true,
      role: 'استادکار خشک‌کاری',
    } as any,
  ];
  const extraContracts = [
    ...(db.personnelContracts || []),
    {
      id: 'cnt-extra',
      periodId: 'p-1',
      employeeCode: '1004',
      contractStartDate: '1404/02/01',
      contractEndDate: '1404/12/29',
      contractDurationMonths: 11,
      contractBaseSalary: 140000000,
      role: 'استادکار خشک‌کاری',
      positionId: 'posn-2',
      isActive: true,
    },
  ];
  const overOcc = computePositionOccupancyMap(positions, extraContracts, extraPersonnel, 'p-1');
  assert.equal(overOcc.get('posn-2')!.activeCount, 2);
  assert.equal(overOcc.get('posn-2')!.status, 'overstaffed');

  // Delete protection
  const prot1 = getPositionDeleteProtection(positions, db.personnelContracts || [], 'posn-1', 'p-1');
  assert.equal(prot1.childCount, 1);
  assert.equal(prot1.totalContractCount, 0);
  assert.equal(prot1.canHardDelete, false);

  const prot2 = getPositionDeleteProtection(positions, db.personnelContracts || [], 'posn-2', 'p-1');
  assert.equal(prot2.childCount, 1);
  assert.equal(prot2.activeContractCount, 2);
  assert.equal(prot2.canHardDelete, false);

  // Reparenting children on remove promotes posn-2 to root
  const afterRemove = reparentChildrenAndRemovePosition(positions, 'posn-1', 'p-1', undefined);
  assert.equal(afterRemove.length, 2);
  assert.equal(afterRemove.find((p) => p.id === 'posn-2')!.parentId, undefined);
});

test('Allocation sharePercent validation, normalization to 100%, section staffing, and period isolation work atomically', () => {
  const db = makeBaseDb();

  // Balanced 60 + 40 in p-1
  const s1 = computeEmployeeAllocationSummary('1001', db.personnelAllocations || [], 'p-1');
  assert.equal(s1.isAssigned, true);
  assert.equal(s1.totalSharePercent, 100);
  assert.equal(s1.isBalanced, true);
  assert.equal(s1.isInvalidShare, false);

  // Unassigned emp-2 in p-1
  const s2 = computeEmployeeAllocationSummary('1002', db.personnelAllocations || [], 'p-1');
  assert.equal(s2.isAssigned, false);
  assert.equal(s2.isBalanced, true);

  // Split emp-2 invalidly (30 + 20 = 50)
  const withInvalid = replaceEmployeeSplitAllocations(db.personnelAllocations || [], 'p-1', '1002', [
    { departmentCategoryId: 'dept-1', productionSectionId: 'sec-1', sharePercent: 30 },
    { departmentCategoryId: 'dept-1', productionSectionId: 'sec-2', sharePercent: 20 },
  ]);
  const sInvalid = computeEmployeeAllocationSummary('1002', withInvalid, 'p-1');
  assert.equal(sInvalid.totalSharePercent, 50);
  assert.equal(sInvalid.isInvalidShare, true);

  // Normalize emp-2 to exactly 100%
  const normalized = normalizeEmployeeAllocationShares(withInvalid, '1002', 'p-1');
  const sNorm = computeEmployeeAllocationSummary('1002', normalized, 'p-1');
  assert.equal(sNorm.totalSharePercent, 100);
  assert.equal(sNorm.isBalanced, true);

  // Section staffing stats (sec-1 minStaff 2, has emp-1 + emp-2 -> met)
  const staffing = computeSectionStaffingMap(
    db.productionSections || [],
    normalized,
    new Set(['1001', '1002']),
    'p-1'
  );
  assert.equal(staffing.get('sec-1')!.headcount, 2);
  assert.equal(staffing.get('sec-1')!.isUnderstaffed, false);

  // Moving/unassigning emp-1 in p-1 MUST NOT affect p-2 allocation
  const afterSingleMove = assignEmployeeSingleDestination(normalized, 'p-1', '1001', 'dept-2');
  const p2Alloc = afterSingleMove.find((a) => a.periodId === 'p-2' && a.employeeCode === '1001');
  assert.ok(p2Alloc);
  assert.equal(p2Alloc!.departmentCategoryId, 'dept-2');

  const afterUnassign = unassignEmployeeInPeriod(afterSingleMove, 'p-1', '1001');
  assert.equal(computeEmployeeAllocationSummary('1001', afterUnassign, 'p-1').isAssigned, false);
  assert.equal(computeEmployeeAllocationSummary('1001', afterUnassign, 'p-2').isAssigned, true);
});

test('Opening Period copy remaps orgPositions hierarchy, departmentId, productionSectionId, and contract positionId', () => {
  const db = makeBaseDb();
  const res = applyOperationalOpeningImport(db, {
    sourcePeriodId: 'p-1',
    targetPeriodId: 'p-2',
    selectedMasterSections: ALL_OPENING_MASTER_SECTIONS,
    includeFinancialOpening: false,
    includeInventoryOpening: false,
    financialRows: [],
    inventoryRows: [],
    replaceExistingOpening: false,
  });

  const p2Pos = getPeriodOrgPositions(res.updatedDb, 'p-2');
  assert.equal(p2Pos.length, 3);
  const p2Root = p2Pos.find((p) => p.code === 'POS-100')!;
  const p2Mid = p2Pos.find((p) => p.code === 'POS-101')!;
  const p2Leaf = p2Pos.find((p) => p.code === 'POS-102')!;
  assert.ok(p2Root && p2Mid && p2Leaf);
  assert.equal(p2Root.parentId, undefined);
  assert.equal(p2Mid.parentId, p2Root.id);
  assert.notEqual(p2Mid.parentId, 'posn-1'); // remapped to p-2 ID
  assert.equal(p2Leaf.parentId, p2Mid.id);

  const p2Dept = (res.updatedDb.departments || []).find((d) => d.periodId === 'p-2' && d.name === 'کارگاه شیرینی')!;
  const p2Sec1 = (res.updatedDb.productionSections || []).find((s) => s.periodId === 'p-2' && s.name === 'خشک‌کاری')!;
  assert.equal(p2Mid.departmentId, p2Dept.id);
  assert.equal(p2Mid.productionSectionId, p2Sec1.id);

  // Contract positionId remapped to target period orgPosition ID
  const p2Cnt1 = (res.updatedDb.personnelContracts || []).find((c) => c.periodId === 'p-2' && c.employeeCode === '1001')!;
  assert.ok(p2Cnt1);
  assert.equal(p2Cnt1.positionId, p2Mid.id);
});

test('Excel import preserves Org_Positions, positionId, productionSectionId, sharePercent, and stays compatible with legacy backups', () => {
  const baseDb = makeBaseDb();

  // Modern workbook with Org_Positions & new optional columns
  const wb = XLSX.utils.book_new();
  const orgRows: OrgPosition[] = baseDb.orgPositions || [];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(orgRows.map((p) => ({
    ...p,
    isActive: p.isActive ? 'بله' : 'خیر',
  }))), 'Org_Positions');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    {
      id: 'alloc-1',
      periodId: 'p-1',
      employeeCode: '1001',
      departmentCategoryId: 'dept-1',
      productionSectionId: 'sec-1',
      sharePercent: 70,
      updatedAt: '2026-12-28T10:00:00Z',
    },
  ]), 'Personnel_Allocations');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    {
      id: 'cnt-1',
      employeeCode: '1001',
      periodId: 'p-1',
      contractStartDate: '1404/01/01',
      contractEndDate: '1404/12/29',
      contractDurationMonths: 12,
      contractBaseSalary: 150000000,
      role: 'استادکار خشک‌کاری',
      positionId: 'posn-2',
      isActive: 'بله',
    },
  ]), 'Personnel_Contracts');

  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const imported = importExcelToDatabase(buf, baseDb);
  assert.equal((imported.orgPositions || []).length, 3);
  assert.equal(imported.orgPositions![1].parentId, 'posn-1');
  assert.equal(imported.personnelAllocations![0].productionSectionId, 'sec-1');
  assert.equal(imported.personnelAllocations![0].sharePercent, 70);
  assert.equal(imported.personnelContracts![0].positionId, 'posn-2');

  // Legacy workbook without Org_Positions or new columns
  const legacyWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(legacyWb, XLSX.utils.json_to_sheet([
    {
      id: 'alloc-legacy',
      periodId: 'p-1',
      employeeCode: '1001',
      departmentCategoryId: 'dept-1',
    },
  ]), 'Personnel_Allocations');
  const legacyBuf = XLSX.write(legacyWb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const legacyImported = importExcelToDatabase(legacyBuf, baseDb);
  // Existing orgPositions preserved safely; legacy allocation row loads with undefined optional fields
  assert.equal((legacyImported.orgPositions || []).length, 3);
  assert.equal(legacyImported.personnelAllocations![0].productionSectionId, undefined);
  assert.equal(legacyImported.personnelAllocations![0].sharePercent, undefined);
});
