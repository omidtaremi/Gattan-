import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import type {
  AppDatabase,
  Department,
  Item,
  PayrollItem,
  Personnel,
  PersonnelAllocation,
  Product,
  ProductFormula,
  ProductionSection,
  UnitConversion,
} from '../src/types';
import {
  buildCopiedIngredientsFromSource,
  calculateMultiStageFormula,
  detectWipCycle,
  resolveEffectiveLegacyIngredients,
  resolveSectionLaborRatePerMinute,
  resolveWipTopologicalOrder,
  syncFlatIngredientsFromStages,
  type LaborRateContext,
} from '../src/utils/multiStageCogsEngine';
import { importExcelToDatabase } from '../src/utils/excelService';
import { ALL_OPENING_MASTER_SECTIONS, applyOperationalOpeningImport } from '../src/utils/periodOpeningEngine';

const PERIOD = 'p-1';

const sampleDepts: Department[] = [
  { id: 'dept-pastry', periodId: PERIOD, name: 'قنادی' },
];

const sampleSections: ProductionSection[] = [
  { id: 'sec-dry', periodId: PERIOD, name: 'خشک‌کاری', departmentCategoryId: 'dept-pastry', minStaff: 2 },
  { id: 'sec-wet', periodId: PERIOD, name: 'ترکاری', departmentCategoryId: 'dept-pastry', minStaff: 1 },
  { id: 'sec-empty', periodId: PERIOD, name: 'بخش بدون پرسنل', departmentCategoryId: 'dept-pastry', minStaff: 1 },
];

const sampleItems: Item[] = [
  { id: 'it-flour', periodId: PERIOD, name: 'آرد قنادی', accountId: '101', unit: 'کیلویی', isActive: true, unitPrice: 400000 } as any,
  { id: 'it-butter', periodId: PERIOD, name: 'کره', accountId: '102', unit: 'کیلویی', isActive: true, unitPrice: 2000000 } as any,
  { id: 'it-jam', periodId: PERIOD, name: 'مربای آلبالو', accountId: '103', unit: 'کیلویی', isActive: true, unitPrice: 1200000 } as any,
  { id: 'it-choc', periodId: PERIOD, name: 'شکلات تخته', accountId: '104', unit: 'کیلویی', isActive: true, unitPrice: 1800000 } as any,
  { id: 'it-pistachio', periodId: PERIOD, name: 'پودر پسته', accountId: '105', unit: 'کیلویی', isActive: true, unitPrice: 10000000 } as any,
  { id: 'it-box', periodId: PERIOD, name: 'جعبه شیرینی', accountId: '106', unit: 'عدد', isActive: true, unitPrice: 50000 } as any,
];

const sampleConversions: UnitConversion[] = [];

const resolvePrice = (item: Item) => Number((item as any).unitPrice || 0);

const samplePersonnel: Personnel[] = [
  { id: 'emp-1', periodId: PERIOD, employeeCode: '101', fullName: 'استاد خشک‌کاری', isActive: true } as any,
  { id: 'emp-2', periodId: PERIOD, employeeCode: '102', fullName: 'پرسنل مشترک', isActive: true } as any,
];

const sampleAllocations: PersonnelAllocation[] = [
  { id: 'a1', periodId: PERIOD, employeeCode: '101', departmentCategoryId: 'dept-pastry', productionSectionId: 'sec-dry', sharePercent: 100 },
  { id: 'a2', periodId: PERIOD, employeeCode: '102', departmentCategoryId: 'dept-pastry', productionSectionId: 'sec-dry', sharePercent: 50 },
  { id: 'a3', periodId: PERIOD, employeeCode: '102', departmentCategoryId: 'dept-pastry', productionSectionId: 'sec-wet', sharePercent: 50 },
];

// Required work hours = 100h -> 6000 minutes per month (easy exact arithmetic)
const sampleWorkdaySettings = [
  { id: 'wd-1', periodId: PERIOD, year: 1404, month: 2, requiredWorkHours: 100 } as any,
  { id: 'wd-2', periodId: PERIOD, year: 1404, month: 1, requiredWorkHours: 100 } as any,
];

// Month 2 payroll:
// emp-1: 12,000,000 Rials / 6000 min = 2000 Rials/min (100% sec-dry)
// emp-2: 18,000,000 Rials / 6000 min = 3000 Rials/min (50% sec-dry, 50% sec-wet)
// Weighted avg for sec-dry = (12M + 9M) / (6000 + 3000) = 21M / 9000 = 2333.333... Rials/min
// Dept avg = (12M + 18M) / (6000 + 6000) = 30M / 12000 = 2500 Rials/min
const samplePayroll: PayrollItem[] = [
  { id: 'pi-1', periodId: PERIOD, employeeCode: '101', year: 1404, month: 2, payableAmount: 12000000, employerInsurance23: 0 },
  { id: 'pi-2', periodId: PERIOD, employeeCode: '102', year: 1404, month: 2, payableAmount: 18000000, employerInsurance23: 0 },
  // Previous month 1 payroll for Tier 3 test
  { id: 'pi-prev', periodId: PERIOD, employeeCode: '101', year: 1404, month: 1, payableAmount: 6000000, employerInsurance23: 0 },
];

const laborCtxMonth2: LaborRateContext = {
  periodId: PERIOD,
  year: 1404,
  month: 2,
  payrollItems: samplePayroll,
  personnelAllocations: sampleAllocations,
  personnel: samplePersonnel,
  productionSections: sampleSections,
  departments: sampleDepts,
  monthlyWorkdaySettings: sampleWorkdaySettings,
};

test('1) 3-stage product (شیرینی آلمانی): stage baking loss + jam/chocolate + decoration + packaging excludeFromBatchWeight', () => {
  const product: Product = {
    id: 'p-almani',
    periodId: PERIOD,
    name: 'شیرینی آلمانی',
    code: '201',
    accountId: '201',
    barcode: '',
    categoryId: 'cat-1',
    unit: 'کیلو',
    packageType: 'جعبه',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 0,
    cogsPrice: 0,
  };

  const formula: ProductFormula = {
    id: 'f-almani',
    periodId: PERIOD,
    productId: '201',
    ingredients: [],
    laborAllocationMode: 'product',
    productionSectionId: 'sec-dry',
    productLaborStaffCount: 1,
    productLaborMinutes: 90,
    stages: [
      {
        id: 'st-bake',
        name: 'پخت بیسکویت پایه',
        ingredients: [
          { rawMaterialId: '101', quantity: 600 }, // flour: 240,000
          { rawMaterialId: '102', quantity: 400 }, // butter: 800,000
        ],
        outputWeight: 850, // 1000 input -> 50 scrap + 100 natural loss
        scrapWeight: 50,
      },
      {
        id: 'st-jam',
        name: 'مربا و شکلات',
        ingredients: [
          { rawMaterialId: '103', quantity: 200 }, // jam: 240,000
          { rawMaterialId: '104', quantity: 100 }, // choc: 180,000
        ],
        outputWeight: 1120, // 850 + 300 = 1150 input -> 30 natural loss
      },
      {
        id: 'st-decor',
        name: 'تزیین و روکش',
        ingredients: [
          { rawMaterialId: '105', quantity: 50 }, // pistachio: 500,000
        ],
        outputWeight: 1170, // 1120 + 50 = 1170 input -> 0 loss
      },
    ],
    packagingItems: [
      { rawMaterialId: '106', quantity: 2, excludeFromBatchWeight: true }, // 2 boxes = 100,000
    ],
  };

  const res = calculateMultiStageFormula({
    formula,
    product,
    items: sampleItems,
    products: [product],
    conversions: sampleConversions,
    laborContext: laborCtxMonth2,
    fallbackDepartmentId: 'dept-pastry',
    resolveRawPrice: resolvePrice,
  });

  // Stage 1 checks
  assert.equal(res.stages[0].inputWeight, 1000);
  assert.equal(res.stages[0].outputWeight, 850);
  assert.equal(res.stages[0].scrapWeight, 50);
  assert.equal(res.stages[0].naturalLossWeight, 100);
  assert.equal(res.stages[0].naturalLossPercent, 10);
  assert.equal(res.stages[0].scrapPercent, 5);

  // Stage 2 & 3 checks
  assert.equal(res.stages[1].inputWeight, 1150);
  assert.equal(res.stages[1].naturalLossWeight, 30);
  assert.equal(res.stages[2].inputWeight, 1170);
  assert.equal(res.finalOutputWeight, 1170); // packaging MUST NOT affect weight

  // Material + packaging cost
  assert.equal(res.packagingCost, 100000);
  assert.equal(res.totalMaterialCostBatch, 240000 + 800000 + 240000 + 180000 + 500000 + 100000); // 2,060,000

  // Labor cost: 1 * 90 * (21M / 9000) = 210,000
  assert.equal(res.totalLaborCostBatch, 210000);
  assert.equal(res.totalCostBatch, 2270000);
  assert.equal(res.unitTotalCost, Math.round(2270000 / 1.17));

  // Flat sync keeps packaging marked excludeFromBatchWeight
  const flat = syncFlatIngredientsFromStages(formula.stages!, formula.packagingItems!);
  assert.equal(flat.find((i) => i.rawMaterialId === '106')?.excludeFromBatchWeight, true);
});

test('2) Single-stage unit-based product (نان): cost per 1 unit and scrapQty/scrapWeight separated from natural loss', () => {
  const bread: Product = {
    id: 'p-bread',
    periodId: PERIOD,
    name: 'نان باگت',
    code: '202',
    accountId: '202',
    barcode: '',
    categoryId: 'cat-1',
    unit: 'عدد',
    packageType: 'سلفون',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 0,
    cogsPrice: 0,
  };

  const formula: ProductFormula = {
    id: 'f-bread',
    periodId: PERIOD,
    productId: '202',
    ingredients: [],
    laborAllocationMode: 'none',
    stages: [
      {
        id: 'st-1',
        name: 'پخت نان',
        ingredients: [{ rawMaterialId: '101', quantity: 2000 }], // 800,000
        outputWeight: 1600,
        outputQty: 20, // 20 healthy loaves
        scrapWeight: 160, // 2 burnt loaves
        scrapQty: 2,
      },
    ],
  };

  const res = calculateMultiStageFormula({
    formula,
    product: bread,
    items: sampleItems,
    products: [bread],
    conversions: sampleConversions,
    resolveRawPrice: resolvePrice,
  });

  assert.equal(res.isUnitBased, true);
  assert.equal(res.stages[0].inputWeight, 2000);
  assert.equal(res.stages[0].scrapWeight, 160);
  assert.equal(res.stages[0].scrapQty, 2);
  assert.equal(res.stages[0].naturalLossWeight, 240); // 2000 - (1600 + 160)
  assert.equal(res.finalOutputQty, 20);
  assert.equal(res.unitMaterialCost, 40000); // 800,000 / 20
  assert.equal(res.unitTotalCost, 40000);
});

test('3) Section labor average with sharePercent and 3-tier anti-break fallback (yellow dept, red previous month / manual)', () => {
  // Tier 1: sec-dry actual weighted average with sharePercent
  const t1 = resolveSectionLaborRatePerMinute(laborCtxMonth2, 'sec-dry', 'dept-pastry');
  assert.equal(t1.source, 'section_actual');
  assert.equal(t1.warningLevel, 'none');
  assert.ok(Math.abs(t1.ratePerPersonMinute - 21000000 / 9000) < 0.01);

  // Tier 2: sec-empty has 0 staff -> yellow fallback to parent department avg (2500)
  const t2 = resolveSectionLaborRatePerMinute(laborCtxMonth2, 'sec-empty', 'dept-pastry');
  assert.equal(t2.source, 'department_fallback');
  assert.equal(t2.warningLevel, 'warning');
  assert.equal(t2.ratePerPersonMinute, 2500);
  assert.ok(t2.warningMessage && t2.warningMessage.includes('پرسنلی ثبت نشده'));

  // Tier 3a: month 3 has NO payroll -> falls back to month 2
  const ctxMonth3: LaborRateContext = { ...laborCtxMonth2, month: 3 };
  const t3 = resolveSectionLaborRatePerMinute(ctxMonth3, 'sec-dry', 'dept-pastry');
  assert.equal(t3.source, 'previous_month_section');
  assert.equal(t3.matchedMonth, 2);

  // Tier 3b: empty payroll -> manual fallback with red danger warning
  const ctxEmpty: LaborRateContext = {
    ...laborCtxMonth2,
    payrollItems: [],
    manualFallbackRatePerMinute: 3500,
  };
  const tManual = resolveSectionLaborRatePerMinute(ctxEmpty, 'sec-dry', 'dept-pastry');
  assert.equal(tManual.source, 'manual_fallback');
  assert.equal(tManual.warningLevel, 'danger');
  assert.equal(tManual.ratePerPersonMinute, 3500);
});

test('4) Copy full formula (excluding decoration), single stage, flatten WIP, and auto scaling', () => {
  const wipBase: Product = {
    id: 'p-wip-cookie',
    periodId: PERIOD,
    name: 'بیسکویت پایه',
    code: '301',
    accountId: '301',
    barcode: '',
    categoryId: 'cat-1',
    unit: 'کیلو',
    packageType: 'سلفون',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 0,
    cogsPrice: 0,
    isWip: true,
  };
  const sourceFinal: Product = {
    id: 'p-src',
    periodId: PERIOD,
    name: 'شیرینی منبع',
    code: '302',
    accountId: '302',
    barcode: '',
    categoryId: 'cat-1',
    unit: 'کیلو',
    packageType: 'جعبه',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 0,
    cogsPrice: 0,
  };

  const wipFormula: ProductFormula = {
    id: 'f-wip',
    periodId: PERIOD,
    productId: '301',
    ingredients: [
      { rawMaterialId: '101', quantity: 600 },
      { rawMaterialId: '102', quantity: 400 },
    ],
    stages: [
      {
        id: 'ws-1',
        name: 'پخت پایه',
        ingredients: [
          { rawMaterialId: '101', quantity: 600 },
          { rawMaterialId: '102', quantity: 400 },
        ],
        outputWeight: 1000,
      },
    ],
  };

  const srcFormula: ProductFormula = {
    id: 'f-src',
    periodId: PERIOD,
    productId: '302',
    ingredients: [],
    stages: [
      {
        id: 's1',
        name: 'خمیر',
        ingredients: [{ rawMaterialId: '301', quantity: 500 }], // links WIP
        outputWeight: 500,
      },
      {
        id: 's2',
        name: 'تزیین',
        ingredients: [{ rawMaterialId: '105', quantity: 100 }],
        outputWeight: 600,
      },
    ],
  };

  // Copy full formula excluding stage s2 (تزیین) & flattening WIP scaled to 2x
  const copyFull = buildCopiedIngredientsFromSource({
    sourceProduct: sourceFinal,
    sourceFormula: srcFormula,
    targetProductId: 'p-target',
    scope: 'full_formula',
    scaleFactor: 2,
    wipMode: 'flatten_ingredients',
    excludedItemKeys: ['stage::s2'],
    items: sampleItems,
    products: [wipBase, sourceFinal],
    formulas: [wipFormula, srcFormula],
    conversions: [],
    periodId: PERIOD,
  });
  assert.equal(copyFull.ok, true);
  assert.equal(copyFull.copiedItems.find((i) => i.rawMaterialId === '101')?.quantity, 600);
  assert.equal(copyFull.copiedItems.find((i) => i.rawMaterialId === '102')?.quantity, 400);
  assert.equal(copyFull.copiedItems.find((i) => i.rawMaterialId === '105'), undefined);

  // Copy single stage (تزیین only) scaled by targetWeightGrams = 300 (3x of 100g)
  const copyStage = buildCopiedIngredientsFromSource({
    sourceProduct: sourceFinal,
    sourceFormula: srcFormula,
    targetProductId: 'p-target',
    scope: 'single_stage',
    stageId: 's2',
    targetWeightGrams: 300,
    wipMode: 'link_live',
    items: sampleItems,
    products: [wipBase, sourceFinal],
    formulas: [wipFormula, srcFormula],
    conversions: [],
    periodId: PERIOD,
  });
  assert.equal(copyStage.ok, true);
  assert.equal(copyStage.copiedStageName, 'تزیین');
  assert.equal(copyStage.copiedItems.length, 1);
  assert.equal(copyStage.copiedItems[0].rawMaterialId, '105');
  assert.equal(copyStage.copiedItems[0].quantity, 300);

  // Golden rule: WIP NEVER gets direct labor even if laborAllocationMode is set
  const wipCalc = calculateMultiStageFormula({
    formula: { ...wipFormula, laborAllocationMode: 'product', productLaborStaffCount: 5, productLaborMinutes: 120, productionSectionId: 'sec-dry' },
    product: wipBase,
    items: sampleItems,
    products: [wipBase],
    conversions: [],
    laborContext: laborCtxMonth2,
    resolveRawPrice: resolvePrice,
  });
  assert.equal(wipCalc.totalLaborCostBatch, 0);
});

test('5) Cycle detection strictly blocks A -> B -> A circular WIP links', () => {
  const wipA: Product = {
    id: 'wA', periodId: PERIOD, name: 'نیمه‌ساخته A', code: '401', accountId: '401', barcode: '', categoryId: 'c1',
    unit: 'کیلو', packageType: 'سلفون', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 0, cogsPrice: 0, isWip: true,
  };
  const wipB: Product = {
    id: 'wB', periodId: PERIOD, name: 'نیمه‌ساخته B', code: '402', accountId: '402', barcode: '', categoryId: 'c1',
    unit: 'کیلو', packageType: 'سلفون', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 0, cogsPrice: 0, isWip: true,
  };
  const fB: ProductFormula = {
    id: 'fB', periodId: PERIOD, productId: '402',
    ingredients: [{ rawMaterialId: '401', quantity: 200 }], // B depends on A
  };

  // Trying to link B inside A -> A -> B -> A cycle!
  const cycleCheck = detectWipCycle('wA', '402', [fB], [wipA, wipB], PERIOD);
  assert.equal(cycleCheck.hasCycle, true);
  assert.ok(cycleCheck.cyclePath.length >= 2);

  // Also rejected by buildCopiedIngredientsFromSource in link_live mode
  const res = buildCopiedIngredientsFromSource({
    sourceProduct: wipB,
    sourceFormula: fB,
    targetProductId: 'wA',
    scope: 'full_formula',
    scaleFactor: 1,
    wipMode: 'link_live',
    items: sampleItems,
    products: [wipA, wipB],
    formulas: [fB],
    conversions: [],
    periodId: PERIOD,
  });
  assert.equal(res.ok, false);
  assert.ok(res.error && res.error.includes('حلقه'));
});

test('6) Legacy formulas without stages remain unchanged, plus Excel round-trip & Opening Period copy remapping', () => {
  const legacyProduct: Product = {
    id: 'p-leg', periodId: PERIOD, name: 'کیک ساده قدیمی', code: '501', accountId: '501', barcode: '', categoryId: 'c1',
    unit: 'کیلو', packageType: 'سلفون', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 0, cogsPrice: 0,
  };
  const legacyFormula: ProductFormula = {
    id: 'f-leg', periodId: PERIOD, productId: '501',
    ingredients: [{ rawMaterialId: '101', quantity: 1000 }], // 400,000
  };
  const legRes = calculateMultiStageFormula({
    formula: legacyFormula,
    product: legacyProduct,
    items: sampleItems,
    products: [legacyProduct],
    conversions: [],
    resolveRawPrice: resolvePrice,
  });
  assert.equal(legRes.isLegacy, true);
  assert.equal(legRes.unitMaterialCost, 400000);

  // Excel round-trip with multi-stage fields + legacy compatibility
  const multiFormula: ProductFormula = {
    id: 'f-ms',
    periodId: PERIOD,
    productId: '501',
    ingredients: [{ rawMaterialId: '101', quantity: 500 }],
    stages: [{ id: 'st-x', name: 'پخت', ingredients: [{ rawMaterialId: '101', quantity: 500 }], outputWeight: 450, scrapWeight: 20 }],
    laborAllocationMode: 'product',
    productionSectionId: 'sec-dry',
    productLaborStaffCount: 2,
    productLaborMinutes: 30,
    packagingItems: [{ rawMaterialId: '106', quantity: 1, excludeFromBatchWeight: true }],
  };

  const wb = XLSX.utils.book_new();
  const sheetData = [
    {
      id: multiFormula.id,
      periodId: multiFormula.periodId,
      productId: multiFormula.productId,
      ingredients: JSON.stringify(multiFormula.ingredients),
      stages: JSON.stringify(multiFormula.stages),
      laborAllocationMode: multiFormula.laborAllocationMode,
      productionSectionId: multiFormula.productionSectionId,
      productLaborStaffCount: multiFormula.productLaborStaffCount,
      productLaborMinutes: multiFormula.productLaborMinutes,
      packagingItems: JSON.stringify(multiFormula.packagingItems),
      name: 'اصلی',
      isActive: true,
    },
    {
      id: legacyFormula.id,
      periodId: legacyFormula.periodId,
      productId: legacyFormula.productId,
      ingredients: JSON.stringify(legacyFormula.ingredients),
      // No multi-stage columns (legacy row)
    },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetData), 'Product_Formulas');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

  const baseDb: AppDatabase = {
    periods: [
      { id: PERIOD, name: '۱۴۰۴', startDate: '1404/01/01', endDate: '1404/12/29', isActive: true, createdAt: '' },
      { id: 'p-2', name: '۱۴۰۵', startDate: '1405/01/01', endDate: '1405/12/29', isActive: true, createdAt: '' },
    ],
    selectedPeriodId: PERIOD,
    itemCategories: [],
    items: sampleItems,
    suppliers: [],
    productCategories: [],
    departments: sampleDepts,
    productionSections: sampleSections,
    products: [legacyProduct],
    salesPeriods: [],
    productSales: [],
    unitConversions: [],
    productFormulas: [],
    personnel: [],
    personnelContracts: [],
    personnelItems: [],
    payrollPeriods: [],
    payrollItems: [],
    personnelAllocations: [],
    periodOverheads: [],
    procurementOrders: [],
    stockCountAudits: [],
    stockCounts: [],
  } as unknown as AppDatabase;

  const imported = importExcelToDatabase(buf, baseDb);
  const impMs = imported.productFormulas.find((f) => f.id === 'f-ms');
  const impLeg = imported.productFormulas.find((f) => f.id === 'f-leg');
  assert.ok(impMs && impMs.stages && impMs.stages[0].outputWeight === 450);
  assert.equal(impMs.laborAllocationMode, 'product');
  assert.equal(impMs.productionSectionId, 'sec-dry');
  assert.equal(impMs.packagingItems?.[0].excludeFromBatchWeight, true);
  assert.ok(impLeg && impLeg.stages === undefined);

  // Opening Period Copy remaps productionSectionId
  const dbWithFormula: AppDatabase = { ...baseDb, productFormulas: [multiFormula] };
  const copied = applyOperationalOpeningImport(dbWithFormula, {
    sourcePeriodId: PERIOD,
    targetPeriodId: 'p-2',
    selectedMasterSections: ALL_OPENING_MASTER_SECTIONS,
    includeFinancialOpening: false,
    includeInventoryOpening: false,
    financialRows: [],
    inventoryRows: [],
    replaceExistingOpening: false,
  });
  const p2Formula = copied.updatedDb.productFormulas.find((f) => f.periodId === 'p-2');
  const p2Dry = (copied.updatedDb.productionSections || []).find((s) => s.periodId === 'p-2' && s.name === 'خشک‌کاری');
  assert.ok(p2Formula && p2Dry);
  assert.equal(p2Formula.productionSectionId, p2Dry.id);
  assert.ok(p2Formula.stages && p2Formula.stages[0].outputWeight === 450);
});

test('7) Topological WIP sort resolves 5-level chains (>3 passes) in exact dependency order and catches cycles with Persian names', () => {
  const mkProd = (id: string, name: string, acc: string, isWip = true): Product => ({
    id, periodId: PERIOD, name, code: acc, accountId: acc, barcode: '', categoryId: 'c1',
    unit: 'کیلو', packageType: 'سلفون', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 0, cogsPrice: 0, isWip,
  });

  // Deliberately listed in REVERSE order (Final -> W4 -> W3 -> W2 -> W1)
  const pFinal = mkProd('final', 'شیرینی نهایی', '705', false);
  const w4 = mkProd('w4', 'نیمه‌ساخته ۴', '704');
  const w3 = mkProd('w3', 'نیمه‌ساخته ۳', '703');
  const w2 = mkProd('w2', 'نیمه‌ساخته ۲', '702');
  const w1 = mkProd('w1', 'نیمه‌ساخته ۱', '701');
  const list = [pFinal, w4, w3, w2, w1];

  const recipes: Record<string, ProductFormula> = {
    final: { id: 'ff', periodId: PERIOD, productId: '705', ingredients: [{ rawMaterialId: '704', quantity: 500 }] },
    w4: { id: 'f4', periodId: PERIOD, productId: '704', ingredients: [{ rawMaterialId: '703', quantity: 500 }] },
    w3: { id: 'f3', periodId: PERIOD, productId: '703', ingredients: [{ rawMaterialId: '702', quantity: 500 }] },
    w2: { id: 'f2', periodId: PERIOD, productId: '702', ingredients: [{ rawMaterialId: '701', quantity: 500 }] },
    w1: { id: 'f1', periodId: PERIOD, productId: '701', ingredients: [{ rawMaterialId: '101', quantity: 1000 }] },
  };
  const resolveWip = (k: string) => list.find((p) => p.isWip && p.accountId === k);

  const topo = resolveWipTopologicalOrder(list, (id) => recipes[id], resolveWip);
  assert.equal(topo.cycleWarnings.length, 0);
  assert.deepEqual(topo.orderedProducts.map((p) => p.id), ['w1', 'w2', 'w3', 'w4', 'final']);

  // Cycle detection: A -> B -> A
  const cA = mkProd('cA', 'کرم پایه الف', '801');
  const cB = mkProd('cB', 'خمیر پایه ب', '802');
  const cycRecipes: Record<string, ProductFormula> = {
    cA: { id: 'fcA', periodId: PERIOD, productId: '801', ingredients: [{ rawMaterialId: '802', quantity: 200 }] },
    cB: { id: 'fcB', periodId: PERIOD, productId: '802', ingredients: [{ rawMaterialId: '801', quantity: 200 }] },
  };
  const cycTopo = resolveWipTopologicalOrder([cA, cB], (id) => cycRecipes[id], (k) => [cA, cB].find((p) => p.accountId === k));
  assert.equal(cycTopo.cycleWarnings.length, 1);
  assert.ok(cycTopo.cycleProductIds.has('cA') && cycTopo.cycleProductIds.has('cB'));
  assert.ok(cycTopo.cycleWarnings[0].message.includes('کرم پایه الف'));
  assert.ok(cycTopo.cycleWarnings[0].message.includes('خمیر پایه ب'));
});

test('8) Legacy batchSpec applies outputWeight and wastagePercent directly from batchSpec.ingredients without double-scaling', () => {
  const prod: Product = {
    id: 'p-bs', periodId: PERIOD, name: 'کیک کارگاهی', code: '901', accountId: '901', barcode: '', categoryId: 'c1',
    unit: 'کیلو', packageType: 'جعبه', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 0, cogsPrice: 0,
  };
  const formula: ProductFormula = {
    id: 'f-bs',
    periodId: PERIOD,
    productId: '901',
    ingredients: [{ rawMaterialId: '101', quantity: 9999 }], // stale already-applied value — must NOT double-scale!
    batchSpec: {
      ingredients: [
        { rawMaterialId: '101', quantity: 1000 }, // flour
        { rawMaterialId: '106', quantity: 1, excludeFromBatchWeight: true }, // box (no wastage)
      ],
      outputWeight: 800, // baked 1000g -> 800g output
      wastagePercent: 10, // 10% wastage on weight-bearing items
      targetWeight: 1000, // per 1 kg
    },
  };

  const resolved = resolveEffectiveLegacyIngredients(formula, prod, (it) => (it.excludeFromBatchWeight ? 0 : it.quantity));
  assert.equal(resolved.usedBatchSpec, true);
  assert.equal(resolved.ingredients.length, 2);
  assert.equal(resolved.scaleFactor, 1000 / 800); // 1.25x
  assert.equal(resolved.wastageMultiplier, 1.1);
  // Confirm non-batchSpec formula falls back untouched
  const plain = resolveEffectiveLegacyIngredients({ id: 'fp', periodId: PERIOD, productId: '901', ingredients: [{ rawMaterialId: '101', quantity: 500 }] }, prod, (it) => it.quantity);
  assert.equal(plain.usedBatchSpec, false);
  assert.equal(plain.scaleFactor, 1);
  assert.equal(plain.wastageMultiplier, 1);
});
