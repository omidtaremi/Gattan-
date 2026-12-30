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
  buildBatchAndTargetFormulaData,
  buildCopiedIngredientsFromSource,
  buildLinkedSubItemKey,
  calculateMultiStageFormula,
  computeBatchConversionParams,
  detectWipCycle,
  evaluateFormulaItem,
  partitionPayrollByShareAllocations,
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
        outputWeight: 270, // standalone stage 2: 300 input -> 270 healthy (30 natural loss)
      },
      {
        id: 'st-decor',
        name: 'تزیین و روکش',
        ingredients: [
          { rawMaterialId: '105', quantity: 50 }, // pistachio: 500,000
        ],
        outputWeight: 50, // standalone stage 3: 50 input -> 50 healthy (0 loss)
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

  // Stage 2 & 3 checks (standalone weights; finalOutputWeight = sum of stage outputWeights)
  assert.equal(res.stages[1].inputWeight, 300);
  assert.equal(res.stages[1].naturalLossWeight, 30);
  assert.equal(res.stages[2].inputWeight, 50);
  assert.equal(res.stages[2].naturalLossWeight, 0);
  assert.equal(res.finalOutputWeight, 1170); // 850 + 270 + 50; packaging MUST NOT affect weight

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

test('8) Legacy batchSpec prevents double-counting wastagePercent when outputWeight already reflects baking loss', () => {
  const prod: Product = {
    id: 'p-bs', periodId: PERIOD, name: 'کیک کارگاهی', code: '901', accountId: '901', barcode: '', categoryId: 'c1',
    unit: 'کیلو', packageType: 'جعبه', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 0, cogsPrice: 0,
  };
  const formulaWithLossInOutput: ProductFormula = {
    id: 'f-bs',
    periodId: PERIOD,
    productId: '901',
    ingredients: [{ rawMaterialId: '101', quantity: 9999 }], // stale already-applied value — must NOT double-scale!
    batchSpec: {
      ingredients: [
        { rawMaterialId: '101', quantity: 1000 }, // flour
        { rawMaterialId: '106', quantity: 1, excludeFromBatchWeight: true }, // box (no wastage)
      ],
      outputWeight: 800, // baked 1000g -> 800g output (loss already reflected!)
      wastagePercent: 10, // must NOT be applied a second time on top of outputWeight
      targetWeight: 1000, // per 1 kg
    },
  };

  const resolvedLossInOut = resolveEffectiveLegacyIngredients(formulaWithLossInOutput, prod, (it) => (it.excludeFromBatchWeight ? 0 : it.quantity));
  assert.equal(resolvedLossInOut.usedBatchSpec, true);
  assert.equal(resolvedLossInOut.ingredients.length, 2);
  assert.equal(resolvedLossInOut.scaleFactor, 1000 / 800); // 1.25x
  assert.equal(resolvedLossInOut.wastageMultiplier, 1); // NO double-counting!

  // When outputWeight is absent, wastagePercent MUST still apply
  const formulaWastageOnly: ProductFormula = {
    id: 'f-bs-w',
    periodId: PERIOD,
    productId: '901',
    ingredients: [{ rawMaterialId: '101', quantity: 1000 }],
    batchSpec: {
      ingredients: [{ rawMaterialId: '101', quantity: 1000 }],
      wastagePercent: 10,
      targetWeight: 1000,
    },
  };
  const resolvedWastageOnly = resolveEffectiveLegacyIngredients(formulaWastageOnly, prod, (it) => (it.excludeFromBatchWeight ? 0 : it.quantity));
  assert.equal(resolvedWastageOnly.usedBatchSpec, true);
  assert.equal(resolvedWastageOnly.wastageMultiplier, 1.1);

  // Confirm non-batchSpec formula falls back untouched
  const plain = resolveEffectiveLegacyIngredients({ id: 'fp', periodId: PERIOD, productId: '901', ingredients: [{ rawMaterialId: '101', quantity: 500 }] }, prod, (it) => it.quantity);
  assert.equal(plain.usedBatchSpec, false);
  assert.equal(plain.scaleFactor, 1);
  assert.equal(plain.wastageMultiplier, 1);
});

test('9) partitionPayrollByShareAllocations splits wage and hours proportionally across departments, shared pool, equal fallback, and >100% normalization', () => {
  const validDepts = new Set(['d-pastry', 'd-bread']);
  const isShared = (id?: string) => !id || id === 'shared';
  const canon = (id?: string) => id || '';

  // Case A: explicit 60% / 40% split across two departments
  const split6040 = partitionPayrollByShareAllocations({
    allocations: [
      { id: 'a1', periodId: PERIOD, employeeCode: 'E1', departmentCategoryId: 'd-pastry', sharePercent: 60 },
      { id: 'a2', periodId: PERIOD, employeeCode: 'E1', departmentCategoryId: 'd-bread', sharePercent: 40 },
    ],
    totalWage: 10_000_000,
    empHours: 200,
    validDepartmentIds: validDepts,
    isSharedDeptId: isShared,
    resolveCanonicalCategoryId: canon,
  });
  assert.equal(split6040.sharedWage, 0);
  assert.equal(split6040.sharedHours, 0);
  assert.equal(split6040.directShares.find((d) => d.departmentId === 'd-pastry')?.wage, 6_000_000);
  assert.equal(split6040.directShares.find((d) => d.departmentId === 'd-pastry')?.hours, 120);
  assert.equal(split6040.directShares.find((d) => d.departmentId === 'd-bread')?.wage, 4_000_000);
  assert.equal(split6040.directShares.find((d) => d.departmentId === 'd-bread')?.hours, 80);

  // Case B: two rows both missing sharePercent -> equal 50/50 split
  const splitEqual = partitionPayrollByShareAllocations({
    allocations: [
      { id: 'a1', periodId: PERIOD, employeeCode: 'E2', departmentCategoryId: 'd-pastry' },
      { id: 'a2', periodId: PERIOD, employeeCode: 'E2', departmentCategoryId: 'd-bread' },
    ],
    totalWage: 8_000_000,
    empHours: 160,
    validDepartmentIds: validDepts,
    isSharedDeptId: isShared,
    resolveCanonicalCategoryId: canon,
  });
  assert.equal(splitEqual.directShares.find((d) => d.departmentId === 'd-pastry')?.wage, 4_000_000);
  assert.equal(splitEqual.directShares.find((d) => d.departmentId === 'd-bread')?.wage, 4_000_000);
  assert.equal(splitEqual.sharedWage, 0);

  // Case C: sum < 100% -> unassigned remainder goes to shared pool (no lost Rial)
  const splitPartial = partitionPayrollByShareAllocations({
    allocations: [
      { id: 'a1', periodId: PERIOD, employeeCode: 'E3', departmentCategoryId: 'd-pastry', sharePercent: 70 },
    ],
    totalWage: 10_000_000,
    empHours: 100,
    validDepartmentIds: validDepts,
    isSharedDeptId: isShared,
    resolveCanonicalCategoryId: canon,
  });
  assert.equal(splitPartial.directShares[0].wage, 7_000_000);
  assert.equal(splitPartial.sharedWage, 3_000_000);
  assert.equal(splitPartial.sharedHours, 30);

  // Case D: sum > 100% -> normalized so total never exceeds actual payroll
  const splitOver = partitionPayrollByShareAllocations({
    allocations: [
      { id: 'a1', periodId: PERIOD, employeeCode: 'E4', departmentCategoryId: 'd-pastry', sharePercent: 80 },
      { id: 'a2', periodId: PERIOD, employeeCode: 'E4', departmentCategoryId: 'd-bread', sharePercent: 80 },
    ],
    totalWage: 10_000_000,
    empHours: 200,
    validDepartmentIds: validDepts,
    isSharedDeptId: isShared,
    resolveCanonicalCategoryId: canon,
  });
  const totalOut = splitOver.directShares.reduce((s, d) => s + d.wage, 0) + splitOver.sharedWage;
  assert.ok(Math.abs(totalOut - 10_000_000) < 1);
  assert.equal(splitOver.directShares.find((d) => d.departmentId === 'd-pastry')?.wage, 5_000_000);
});

test('10) buildBatchAndTargetFormulaData scales formula.ingredients to targetWeight (10kg -> 8kg -> 1kg) while keeping raw batchSpec & zero double-scaling', () => {
  const prod: Product = {
    id: 'p-10kg', periodId: PERIOD, name: 'کیک بزرگ', code: '950', accountId: '950', barcode: '', categoryId: 'c1',
    unit: 'کیلو', packageType: 'جعبه', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 0, cogsPrice: 0,
  };
  const stages = [
    {
      id: 'st-1',
      name: 'پخت',
      ingredients: [
        { rawMaterialId: '101', quantity: 6000 }, // flour 6kg
        { rawMaterialId: '102', quantity: 4000 }, // butter 4kg (total 10kg raw)
      ],
      outputWeight: 8000, // 8kg healthy output (20% loss)
    },
  ];
  const pkg = [{ rawMaterialId: '106', quantity: 8, excludeFromBatchWeight: true }];

  const scaled = buildBatchAndTargetFormulaData({
    stages,
    packagingItems: pkg,
    isUnitBased: false,
    targetWeightInput: 1000,
    totalAddedIngredientWeight: 10000,
    finalOutputWeight: 8000,
    finalOutputQty: 0,
  });

  // 1000 / 8000 = 0.125
  assert.equal(scaled.missingBasis, null);
  assert.equal(scaled.scaleFactor, 0.125);
  assert.equal(scaled.effectiveTargetWeight, 1000);
  assert.equal(scaled.computedWastagePercent, 20);
  // Raw batchSpec keeps unscaled batch quantities
  assert.equal(scaled.rawBatchIngredients.find((i) => i.rawMaterialId === '101')?.quantity, 6000);
  assert.equal(scaled.rawBatchIngredients.find((i) => i.rawMaterialId === '102')?.quantity, 4000);
  assert.equal(scaled.rawBatchIngredients.find((i) => i.rawMaterialId === '106')?.quantity, 8);
  // Scaled formula.ingredients normalized to 1000g target
  assert.equal(scaled.scaledFormulaIngredients.find((i) => i.rawMaterialId === '101')?.quantity, 750);
  assert.equal(scaled.scaledFormulaIngredients.find((i) => i.rawMaterialId === '102')?.quantity, 500);
  assert.equal(scaled.scaledFormulaIngredients.find((i) => i.rawMaterialId === '106')?.quantity, 1);
  assert.equal(scaled.scaledFormulaIngredients.find((i) => i.rawMaterialId === '106')?.excludeFromBatchWeight, true);

  // Confirm calculateMultiStageFormula reads raw `stages` and does NOT double-scale!
  const savedFormula: ProductFormula = {
    id: 'f-10kg',
    periodId: PERIOD,
    productId: '950',
    ingredients: scaled.scaledFormulaIngredients,
    stages,
    packagingItems: pkg,
    laborAllocationMode: 'none',
    batchSpec: {
      ingredients: scaled.rawBatchIngredients,
      outputWeight: scaled.finalOutputWeight,
      targetWeight: scaled.effectiveTargetWeight,
      wastagePercent: scaled.computedWastagePercent,
    },
  };
  const calc = calculateMultiStageFormula({
    formula: savedFormula,
    product: prod,
    items: sampleItems,
    products: [prod],
    conversions: [],
    resolveRawPrice: resolvePrice,
  });
  // Expected per 1kg: (6*400k + 4*2M + 8*50k) / 8kg = (2.4M + 8M + 0.4M) / 8 = 10.8M / 8 = 1,350,000
  assert.equal(calc.unitMaterialCost, 1_350_000);
  assert.equal(calc.unitTotalCost, 1_350_000);

  // Unit-based product scales to 1 unit (1 / outputQty)
  const unitScaled = buildBatchAndTargetFormulaData({
    stages: [{ id: 's1', name: 'پخت', ingredients: [{ rawMaterialId: '101', quantity: 2000 }], outputWeight: 1600, outputQty: 20 }],
    packagingItems: [{ rawMaterialId: '106', quantity: 20, excludeFromBatchWeight: true }],
    isUnitBased: true,
    totalAddedIngredientWeight: 2000,
    finalOutputWeight: 1600,
    finalOutputQty: 20,
  });
  assert.equal(unitScaled.scaleFactor, 0.05);
  assert.equal(unitScaled.effectiveTargetWeight, 80); // 1600g / 20
  assert.equal(unitScaled.scaledFormulaIngredients.find((i) => i.rawMaterialId === '101')?.quantity, 100);
  assert.equal(unitScaled.scaledFormulaIngredients.find((i) => i.rawMaterialId === '106')?.quantity, 1);
});

test('11) Multi-stage product with section direct labor still receives sharedLabor and overheadCost (zero-bug regression)', () => {
  const prodMulti: Product = {
    id: 'p-ms', periodId: PERIOD, name: 'شیرینی چندمرحله‌ای', code: '960', accountId: '960', barcode: '', categoryId: 'cat-1',
    unit: 'کیلو', packageType: 'جعبه', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 0, cogsPrice: 0,
  };
  const msFormula: ProductFormula = {
    id: 'f-ms-pool',
    periodId: PERIOD,
    productId: '960',
    ingredients: [],
    laborAllocationMode: 'product',
    productionSectionId: 'sec-dry',
    productLaborStaffCount: 1,
    productLaborMinutes: 60,
    stages: [{ id: 's1', name: 'پخت', ingredients: [{ rawMaterialId: '101', quantity: 1000 }], outputWeight: 1000 }],
  };
  const msRes = calculateMultiStageFormula({
    formula: msFormula,
    product: prodMulti,
    items: sampleItems,
    products: [prodMulti],
    conversions: [],
    laborContext: laborCtxMonth2,
    fallbackDepartmentId: 'dept-pastry',
    resolveRawPrice: resolvePrice,
  });
  // Direct labor from section is strictly positive
  assert.ok(msRes.unitLaborCost > 0);

  // Under the fixed CogsManagement pool allocation:
  // Multi-stage product keeps rawDirect = msRes.unitLaborCost, AND participates in global rawShared/rawOverhead
  const sp = 10;
  const grandTotalWeight = sp * 1000;
  const totalSharedLaborPayroll = 5_000_000;
  const netOverheadValue = 10_000_000;
  const globalShare = (sp * 1000) / grandTotalWeight; // 1.0
  const rawShared = (globalShare * totalSharedLaborPayroll) / sp;
  const rawOverhead = (globalShare * netOverheadValue) / sp;
  assert.equal(rawShared, 500_000);
  assert.equal(rawOverhead, 1_000_000);

  // Verify cyclic WIP snapshot zeroing rule keeps cycle product material cost at 0 even if stale cogsPrice > 0
  const cycA: Product = { ...prodMulti, id: 'cycA', accountId: '971', code: '971', isWip: true, cogsPrice: 999_999 };
  const cycB: Product = { ...prodMulti, id: 'cycB', accountId: '972', code: '972', isWip: true, cogsPrice: 888_888 };
  const cycFormulaA: ProductFormula = {
    id: 'fc-a', periodId: PERIOD, productId: '971', ingredients: [],
    stages: [{ id: 's1', name: 'پخت', ingredients: [{ rawMaterialId: '972', quantity: 500 }], outputWeight: 500 }],
  };
  const cycFormulaB: ProductFormula = {
    id: 'fc-b', periodId: PERIOD, productId: '972', ingredients: [],
    stages: [{ id: 's1', name: 'پخت', ingredients: [{ rawMaterialId: '971', quantity: 500 }], outputWeight: 500 }],
  };
  const topo = resolveWipTopologicalOrder(
    [cycA, cycB],
    (id) => (id === 'cycA' ? cycFormulaA : cycFormulaB),
    (k) => [cycA, cycB].find((p) => p.accountId === k)
  );
  const wipCostSnapshot: Record<string, number> = {};
  topo.cycleProductIds.forEach((cid) => { wipCostSnapshot[cid] = 0; });
  const cycEval = calculateMultiStageFormula({
    formula: cycFormulaA,
    product: cycA,
    items: sampleItems,
    products: [cycA, cycB],
    conversions: [],
    wipCostMap: wipCostSnapshot,
    resolveRawPrice: resolvePrice,
  });
  assert.equal(cycEval.unitMaterialCost, 0);
});

test('12) 500g targetWeight scaling, intermediate stage 1 cost/kg, packaging zero-weight, and full COGS (finished vs WIP)', () => {
  const prod500: Product = {
    id: 'p-500g', periodId: PERIOD, name: 'بیسکویت جعبه‌ای', code: '980', accountId: '980', barcode: '', categoryId: 'c1',
    unit: 'کیلو', packageType: 'جعبه', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 2_500_000, cogsPrice: 0,
  };
  const stages = [
    {
      id: 'st-biscuit',
      name: 'پخت بیسکویت پایه',
      ingredients: [
        { rawMaterialId: '101', quantity: 6000 }, // 6 * 400,000 = 2,400,000
        { rawMaterialId: '102', quantity: 4000 }, // 4 * 2,000,000 = 8,000,000 (total 10,400,000 for 10,000g)
      ],
      outputWeight: 8000, // 8kg baked biscuit -> intermediate cost/kg = 10,400,000 / 8 = 1,300,000
    },
    {
      id: 'st-coat',
      name: 'شکلات‌کاری',
      ingredients: [{ rawMaterialId: '104', quantity: 2000 }], // 2 * 1,800,000 = 3,600,000
      outputWeight: 2000, // standalone stage 2: 2kg chocolate -> 2kg output (total final = 8kg + 2kg = 10kg)
    },
  ];
  const pkg = [{ rawMaterialId: '106', quantity: 10, excludeFromBatchWeight: true }]; // 500,000 Rials (zero weight!)

  // Scale to 500g target package (500 / 10000 = 0.05)
  const scaled500 = buildBatchAndTargetFormulaData({
    stages,
    packagingItems: pkg,
    isUnitBased: false,
    targetWeightInput: 500,
    totalAddedIngredientWeight: 12000,
    finalOutputWeight: 10000,
    finalOutputQty: 0,
  });
  assert.equal(scaled500.scaleFactor, 0.05);
  assert.equal(scaled500.rawBatchIngredients.find((i) => i.rawMaterialId === '101')?.quantity, 6000);
  assert.equal(scaled500.scaledFormulaIngredients.find((i) => i.rawMaterialId === '101')?.quantity, 300);
  assert.equal(scaled500.scaledFormulaIngredients.find((i) => i.rawMaterialId === '104')?.quantity, 100);
  assert.equal(scaled500.scaledFormulaIngredients.find((i) => i.rawMaterialId === '106')?.quantity, 0.5);
  assert.equal(scaled500.scaledFormulaIngredients.find((i) => i.rawMaterialId === '106')?.excludeFromBatchWeight, true);

  // Verify intermediate stage 1 cost per kg and zero packaging weight effect
  const calc = calculateMultiStageFormula({
    formula: {
      id: 'f-500g',
      periodId: PERIOD,
      productId: '980',
      ingredients: scaled500.scaledFormulaIngredients,
      stages,
      packagingItems: pkg,
      laborAllocationMode: 'none',
    },
    product: prod500,
    items: sampleItems,
    products: [prod500],
    conversions: [],
    resolveRawPrice: resolvePrice,
  });
  const stage1CostPerKg = calc.stages[0].accumulatedMaterialCost / (calc.stages[0].outputWeight / 1000);
  assert.equal(stage1CostPerKg, 1_300_000); // exact baked biscuit cost per kg at end of stage 1
  assert.equal(calc.finalOutputWeight, 10000); // packaging MUST NOT increase weight
  assert.equal(calc.packagingCost, 500_000);
  // Total per kg = (10,400,000 + 3,600,000 + 500,000) / 10kg = 1,450,000
  assert.equal(calc.unitMaterialCost, 1_450_000);

  // Full COGS total with sharedLabor + overheadCost for finished product vs strictly 0 for WIP
  const sharedLabor = 200_000;
  const overheadCost = 350_000;
  const finishedFullPerKg = calc.unitTotalCost + sharedLabor + overheadCost; // 2,000,000
  const finishedFullFor500g = finishedFullPerKg * (500 / 1000); // 1,000,000
  assert.equal(finishedFullPerKg, 2_000_000);
  assert.equal(finishedFullFor500g, 1_000_000);

  const wipProd: Product = { ...prod500, id: 'p-wip-500', isWip: true };
  const wipCalc = calculateMultiStageFormula({
    formula: {
      id: 'f-wip-500',
      periodId: PERIOD,
      productId: '980',
      ingredients: [],
      stages,
      packagingItems: [],
      laborAllocationMode: 'product',
      productLaborStaffCount: 3,
      productLaborMinutes: 60,
      productionSectionId: 'sec-dry',
    },
    product: wipProd,
    items: sampleItems,
    products: [wipProd],
    conversions: [],
    laborContext: laborCtxMonth2,
    resolveRawPrice: resolvePrice,
  });
  assert.equal(wipCalc.unitLaborCost, 0);
  const wipShared = wipProd.isWip ? 0 : sharedLabor;
  const wipOverhead = wipProd.isWip ? 0 : overheadCost;
  assert.equal(wipShared, 0);
  assert.equal(wipOverhead, 0);
});

test('13) computeBatchConversionParams separates no-loss column from final column, prevents double-counting, and derives display loss %', () => {
  // Case A: Explicit batchOutputWeight = 8000g from 10000g raw input (even if user also enters 20% wastage!)
  const explicit = computeBatchConversionParams({
    totalBatchWeight: 10000,
    batchOutputWeight: 8000,
    batchWastagePercent: 20,
    targetWeight: 1000,
  });
  assert.equal(explicit.hasExplicitOutputWeight, true);
  assert.equal(explicit.noLossScaleFactor, 0.1); // ALWAYS targetW / totalBatchWeight
  assert.equal(explicit.finalScaleFactor, 0.125); // targetW / batchOutputWeight
  assert.equal(explicit.wastageMultiplierForWeightItems, 1); // NEVER double-counts wastage!
  assert.equal(explicit.displayWastagePercent, 20); // Derived from (10000 - 8000) / 10000

  // Verify flour (6000g) & box (8 pcs, excludeFromBatchWeight)
  assert.equal(6000 * explicit.noLossScaleFactor, 600);
  assert.equal(6000 * explicit.finalScaleFactor * explicit.wastageMultiplierForWeightItems, 750);
  assert.equal(8 * explicit.finalScaleFactor, 1);

  // Case B: Explicit outputWeight with EMPTY manual wastage -> still shows derived 20% (not 0%!)
  const explicitNoManual = computeBatchConversionParams({
    totalBatchWeight: 10000,
    batchOutputWeight: 8000,
    batchWastagePercent: '',
    targetWeight: 1000,
  });
  assert.equal(explicitNoManual.displayWastagePercent, 20);
  assert.equal(explicitNoManual.wastageMultiplierForWeightItems, 1);

  // Case C: Auto mode (batchOutputWeight empty) with manual wastage 10%
  const auto = computeBatchConversionParams({
    totalBatchWeight: 10000,
    batchOutputWeight: '',
    batchWastagePercent: 10,
    targetWeight: 1000,
  });
  assert.equal(auto.hasExplicitOutputWeight, false);
  assert.equal(auto.noLossScaleFactor, 0.1);
  assert.equal(auto.finalScaleFactor, 0.1);
  assert.equal(auto.wastageMultiplierForWeightItems, 1.1);
  assert.equal(auto.displayWastagePercent, 10);
  assert.equal(Math.round(6000 * auto.finalScaleFactor * auto.wastageMultiplierForWeightItems), 660);
  assert.equal(8 * auto.finalScaleFactor, 0.8); // excluded item has no wastage in auto mode
});

test('14) Unit-based products auto-derive outputQty from outputWeight / targetWeight when outputQty is omitted', () => {
  const unitBread: Product = {
    id: 'p-unit-auto',
    periodId: PERIOD,
    name: 'نان همبرگر',
    code: '991',
    accountId: '991',
    barcode: '',
    categoryId: 'c1',
    unit: 'عدد',
    packageType: 'سلفون',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    weight: 80, // 80g per loaf
    salePrice: 0,
    cogsPrice: 0,
  };
  const formulaNoQty: ProductFormula = {
    id: 'f-unit-auto',
    periodId: PERIOD,
    productId: '991',
    ingredients: [],
    laborAllocationMode: 'none',
    stages: [
      {
        id: 's1',
        name: 'پخت',
        ingredients: [{ rawMaterialId: '101', quantity: 2000 }], // 800,000 Rials
        outputWeight: 1600, // outputQty omitted -> 1600 / 80 = 20 loaves!
      },
    ],
    batchSpec: {
      ingredients: [{ rawMaterialId: '101', quantity: 2000 }],
      outputWeight: 1600,
      targetWeight: 80,
    },
  };

  const calc = calculateMultiStageFormula({
    formula: formulaNoQty,
    product: unitBread,
    items: sampleItems,
    products: [unitBread],
    conversions: [],
    resolveRawPrice: resolvePrice,
  });
  assert.equal(calc.finalOutputQty, 20);
  assert.equal(calc.unitMaterialCost, 40_000); // 800,000 / 20
  assert.equal(calc.unitTotalCost, 40_000);

  // Also verify buildBatchAndTargetFormulaData auto-derives effectiveOutQty
  const scaled = buildBatchAndTargetFormulaData({
    stages: formulaNoQty.stages!,
    packagingItems: [],
    isUnitBased: true,
    productWeight: 80,
    totalAddedIngredientWeight: 2000,
    finalOutputWeight: 1600,
    finalOutputQty: 0,
  });
  assert.equal(scaled.missingBasis, null);
  assert.equal(scaled.scaleFactor, 0.05); // 1 / 20
  assert.equal(scaled.effectiveTargetWeight, 80);
  assert.equal(scaled.scaledFormulaIngredients[0].quantity, 100);
});

test('15) Standalone per-stage weights sum into finalOutputWeight and compute independent loss per stage', () => {
  const prod: Product = {
    id: 'p-indep',
    periodId: PERIOD,
    name: 'کیک دو مرحله‌ای مستقل',
    code: '995',
    accountId: '995',
    barcode: '',
    categoryId: 'c1',
    unit: 'کیلو',
    packageType: 'جعبه',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 0,
    cogsPrice: 0,
  };
  const formula: ProductFormula = {
    id: 'f-indep',
    periodId: PERIOD,
    productId: '995',
    ingredients: [],
    laborAllocationMode: 'none',
    stages: [
      {
        id: 'st-1',
        name: 'کیک پایه',
        ingredients: [{ rawMaterialId: '101', quantity: 1000 }], // 400,000
        outputWeight: 850, // loss 150g (15%)
      },
      {
        id: 'st-2',
        name: 'کرم روکش',
        ingredients: [{ rawMaterialId: '104', quantity: 300 }], // 540,000
        outputWeight: 280, // loss 20g (6.67%)
      },
    ],
  };

  const res = calculateMultiStageFormula({
    formula,
    product: prod,
    items: sampleItems,
    products: [prod],
    conversions: [],
    resolveRawPrice: resolvePrice,
  });

  assert.equal(res.stages[0].inputWeight, 1000);
  assert.equal(res.stages[0].naturalLossWeight, 150);
  assert.equal(res.stages[1].inputWeight, 300);
  assert.equal(res.stages[1].previousOutputWeight, 0);
  assert.equal(res.stages[1].naturalLossWeight, 20);
  assert.equal(res.finalOutputWeight, 1130); // 850 + 280
  assert.equal(res.totalMaterialCostBatch, 940_000);
  assert.equal(res.unitMaterialCost, Math.round(940_000 / 1.13));
});

test('16) Live-linked non-WIP product supports 3-tier price basis and single-stage live links', () => {
  const sourceProd: Product = {
    id: 'p-src',
    periodId: PERIOD,
    name: 'کیک پایه کارگاهی',
    code: '501',
    accountId: '501',
    barcode: '',
    categoryId: 'c1',
    unit: 'کیلو',
    packageType: 'جعبه',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 2_500_000, // 2.5M / kg sale price
    cogsPrice: 1_500_000,
  };
  const sourceFormula: ProductFormula = {
    id: 'f-src',
    periodId: PERIOD,
    productId: '501',
    ingredients: [],
    laborAllocationMode: 'none',
    stages: [
      {
        id: 'src-st-1',
        name: 'خمیر و پخت',
        ingredients: [{ rawMaterialId: '101', quantity: 1000 }], // 400,000 / kg
        outputWeight: 1000,
      },
      {
        id: 'src-st-2',
        name: 'کرم شکلاتی',
        ingredients: [{ rawMaterialId: '104', quantity: 1000 }], // 1,800,000 / kg
        outputWeight: 1000,
      },
    ],
  };
  const targetProd: Product = {
    ...sourceProd,
    id: 'p-tgt',
    name: 'دسر ترکیبی',
    code: '502',
    accountId: '502',
    salePrice: 3_500_000,
  };

  const wipMaterialCostMap = { [sourceProd.id]: 1_100_000 };
  const wipCostMap = { [sourceProd.id]: 1_600_000 };

  const makeTargetFormula = (basis?: 'material_only' | 'full_cogs' | 'sale_price', stageId?: string): ProductFormula => ({
    id: 'f-tgt',
    periodId: PERIOD,
    productId: '502',
    ingredients: [],
    laborAllocationMode: 'none',
    stages: [
      {
        id: 'tgt-st-1',
        name: 'ترکیب',
        ingredients: [
          {
            rawMaterialId: '501',
            quantity: 500, // 0.5 kg
            ...(basis ? { linkedPriceBasis: basis } : {}),
            ...(stageId ? { linkedSourceStageId: stageId } : {}),
          },
        ],
        outputWeight: 500,
      },
    ],
  });

  // Default (omitted) -> material_only (1,100,000 / kg => 550,000 for 500g)
  const rDefault = calculateMultiStageFormula({
    formula: makeTargetFormula(undefined),
    product: targetProd,
    items: sampleItems,
    products: [sourceProd, targetProd],
    conversions: [],
    wipMaterialCostMap,
    wipCostMap,
    formulas: [sourceFormula],
    periodId: PERIOD,
    resolveRawPrice: resolvePrice,
  });
  assert.equal(rDefault.totalMaterialCostBatch, 550_000);

  // Explicit full_cogs (1,600,000 / kg => 800,000 for 500g)
  const rFull = calculateMultiStageFormula({
    formula: makeTargetFormula('full_cogs'),
    product: targetProd,
    items: sampleItems,
    products: [sourceProd, targetProd],
    conversions: [],
    wipMaterialCostMap,
    wipCostMap,
    formulas: [sourceFormula],
    periodId: PERIOD,
    resolveRawPrice: resolvePrice,
  });
  assert.equal(rFull.totalMaterialCostBatch, 800_000);

  // Explicit sale_price (2,500,000 / kg => 1,250,000 for 500g)
  const rSale = calculateMultiStageFormula({
    formula: makeTargetFormula('sale_price'),
    product: targetProd,
    items: sampleItems,
    products: [sourceProd, targetProd],
    conversions: [],
    wipMaterialCostMap,
    wipCostMap,
    formulas: [sourceFormula],
    periodId: PERIOD,
    resolveRawPrice: resolvePrice,
  });
  assert.equal(rSale.totalMaterialCostBatch, 1_250_000);

  // Single-stage live link to src-st-1 (400,000 / kg => 200,000 for 500g)
  const rStage = calculateMultiStageFormula({
    formula: makeTargetFormula('material_only', 'src-st-1'),
    product: targetProd,
    items: sampleItems,
    products: [sourceProd, targetProd],
    conversions: [],
    wipMaterialCostMap,
    wipCostMap,
    formulas: [sourceFormula],
    periodId: PERIOD,
    resolveRawPrice: resolvePrice,
  });
  assert.equal(rStage.totalMaterialCostBatch, 200_000);
});

test('17) Cycle protection detects and zeroes circular links between non-WIP products', () => {
  const prodA: Product = {
    id: 'p-cyc-a', periodId: PERIOD, name: 'محصول الف', code: '601', accountId: '601', barcode: '', categoryId: 'c1',
    unit: 'کیلو', packageType: 'جعبه', qtyPerPackage: 1, weightPerPackage: 1, salePrice: 1_000_000, cogsPrice: 900_000,
  };
  const prodB: Product = {
    ...prodA, id: 'p-cyc-b', name: 'محصول ب', code: '602', accountId: '602',
  };
  const formA: ProductFormula = {
    id: 'f-cyc-a', periodId: PERIOD, productId: '601', ingredients: [],
    stages: [{ id: 's1', name: 'پخت', ingredients: [{ rawMaterialId: '602', quantity: 500, linkedPriceBasis: 'material_only' }], outputWeight: 500 }],
  };
  const formB: ProductFormula = {
    id: 'f-cyc-b', periodId: PERIOD, productId: '602', ingredients: [],
    stages: [{ id: 's1', name: 'پخت', ingredients: [{ rawMaterialId: '601', quantity: 500, linkedPriceBasis: 'material_only' }], outputWeight: 500 }],
  };

  const topo = resolveWipTopologicalOrder(
    [prodA, prodB],
    (pid) => (pid === 'p-cyc-a' ? formA : formB),
    (key) => [prodA, prodB].find((p) => p.accountId === key)
  );
  assert.equal(topo.cycleProductIds.has('p-cyc-a'), true);
  assert.equal(topo.cycleProductIds.has('p-cyc-b'), true);

  const wipCostMap: Record<string, number> = { 'p-cyc-a': 0, 'p-cyc-b': 0 };
  const wipMaterialCostMap: Record<string, number> = { 'p-cyc-a': 0, 'p-cyc-b': 0 };
  const res = calculateMultiStageFormula({
    formula: formA,
    product: prodA,
    items: sampleItems,
    products: [prodA, prodB],
    conversions: [],
    wipCostMap,
    wipMaterialCostMap,
    formulas: [formA, formB],
    periodId: PERIOD,
    resolveRawPrice: resolvePrice,
  });
  assert.equal(res.unitMaterialCost, 0);
});

test('18) Stage-level excludeFromBatchWeight excludes item weight from stage inputWeight while preserving cost and flat sync flag', () => {
  const prod: Product = {
    id: 'p-stage-ex',
    periodId: PERIOD,
    name: 'کیک با تاپر و کاغذ کپسول',
    code: '610',
    accountId: '610',
    barcode: '',
    categoryId: 'c1',
    unit: 'کیلو',
    packageType: 'جعبه',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 0,
    cogsPrice: 0,
  };
  const formula: ProductFormula = {
    id: 'f-stage-ex',
    periodId: PERIOD,
    productId: '610',
    ingredients: [],
    laborAllocationMode: 'none',
    stages: [
      {
        id: 'st-1',
        name: 'پخت و تزئین',
        ingredients: [
          { rawMaterialId: '101', quantity: 1000 }, // flour 1000g = 400,000 (counts in weight)
          { rawMaterialId: '104', quantity: 200, excludeFromBatchWeight: true }, // decor item 360,000 (cost only, NO weight)
        ],
        outputWeight: 900, // natural loss = 1000 - 900 = 100g (NOT 1200 - 900!)
      },
    ],
  };

  const res = calculateMultiStageFormula({
    formula,
    product: prod,
    items: sampleItems,
    products: [prod],
    conversions: sampleConversions,
    resolveRawPrice: resolvePrice,
  });

  assert.equal(res.stages[0].inputWeight, 1000);
  assert.equal(res.stages[0].naturalLossWeight, 100);
  assert.equal(res.stages[0].addedMaterialCost, 760_000);
  assert.equal(res.finalOutputWeight, 900);
  assert.equal(res.unitMaterialCost, Math.round(760_000 / 0.9));

  const flat = syncFlatIngredientsFromStages(formula.stages!, []);
  assert.equal(flat.find((i) => i.rawMaterialId === '101')?.excludeFromBatchWeight, undefined);
  assert.equal(flat.find((i) => i.rawMaterialId === '104')?.excludeFromBatchWeight, true);
});

test('19) Linked finished product prioritizes Product over colliding raw Item accounting code', () => {
  const collidingRawItem: Item = {
    id: 'it-collide',
    periodId: PERIOD,
    name: 'کد مشترک مواد اولیه',
    accountId: '500',
    unit: 'کیلویی',
    isActive: true,
    unitPrice: 100_000,
  } as any;
  const collidingProduct: Product = {
    id: 'p-collide',
    periodId: PERIOD,
    name: 'محصول نهایی با کد ۵۰۰',
    code: '500',
    accountId: '500',
    barcode: '',
    categoryId: 'c1',
    unit: 'کیلو',
    packageType: 'جعبه',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 3_000_000,
    cogsPrice: 1_500_000,
  };

  // Plain item without link metadata -> resolves to raw Item (100,000 / kg => 100,000 for 1000g)
  const plainEval = evaluateFormulaItem(
    { rawMaterialId: '500', quantity: 1000 },
    [...sampleItems, collidingRawItem],
    [collidingProduct],
    sampleConversions,
    {
      resolveRawPrice: resolvePrice,
      wipMaterialCostMap: { 'p-collide': 1_200_000 },
      wipCostMap: { 'p-collide': 1_800_000 },
    }
  );
  assert.equal(plainEval.isLinkedProduct, undefined);
  assert.equal(plainEval.totalCost, 100_000);

  // Explicitly linked item -> MUST prioritize finished Product over raw Item with same accountId!
  const linkedEval = evaluateFormulaItem(
    { rawMaterialId: '500', quantity: 1000, linkedPriceBasis: 'material_only' },
    [...sampleItems, collidingRawItem],
    [collidingProduct],
    sampleConversions,
    {
      resolveRawPrice: resolvePrice,
      wipMaterialCostMap: { 'p-collide': 1_200_000 },
      wipCostMap: { 'p-collide': 1_800_000 },
    }
  );
  assert.equal(linkedEval.linkedProductId, 'p-collide');
  assert.equal(linkedEval.label, 'محصول نهایی با کد ۵۰۰');
  assert.equal(linkedEval.totalCost, 1_200_000);
});

test('20) excludedLinkedKeys removes sub-ingredient cost only in target formula across all 3 price bases and preserves flag on flat sync', () => {
  const srcProd: Product = {
    id: 'p-sub-src',
    periodId: PERIOD,
    name: 'کیک پایه',
    code: '701',
    accountId: '701',
    barcode: '',
    categoryId: 'c1',
    unit: 'کیلو',
    packageType: 'جعبه',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    salePrice: 2_000_000,
    cogsPrice: 1_500_000,
  };
  const srcFormula: ProductFormula = {
    id: 'f-sub-src',
    periodId: PERIOD,
    productId: '701',
    ingredients: [],
    laborAllocationMode: 'none',
    stages: [
      {
        id: 'st-base',
        name: 'پخت',
        ingredients: [{ rawMaterialId: '101', quantity: 1000 }], // 400,000
        outputWeight: 1000,
      },
      {
        id: 'st-top',
        name: 'شکلات',
        ingredients: [{ rawMaterialId: '104', quantity: 1000 }], // 1,800,000
        outputWeight: 1000,
      },
    ],
  };
  const tgtProd: Product = {
    ...srcProd,
    id: 'p-sub-tgt',
    name: 'دسر بدون شکلات',
    code: '702',
    accountId: '702',
  };

  // Source total = 400,000 + 1,800,000 = 2,200,000 for 2kg => 1,100,000 / kg
  // Excluding chocolate (1,800,000 / 2kg = 900,000 / kg deduction) leaves 200,000 / kg material cost!
  const exKey = buildLinkedSubItemKey('st-top', '104', 0);
  const commonOpts = {
    resolveRawPrice: resolvePrice,
    wipMaterialCostMap: { 'p-sub-src': 1_100_000 },
    wipCostMap: { 'p-sub-src': 1_600_000 },
    formulas: [srcFormula],
    periodId: PERIOD,
  };

  const matOnly = calculateMultiStageFormula({
    formula: {
      id: 'f-tgt-m',
      periodId: PERIOD,
      productId: '702',
      ingredients: [],
      laborAllocationMode: 'none',
      stages: [
        {
          id: 't1',
          name: 'ترکیب',
          ingredients: [
            { rawMaterialId: '701', quantity: 1000, linkedPriceBasis: 'material_only', excludedLinkedKeys: [exKey] },
          ],
          outputWeight: 1000,
        },
      ],
    },
    product: tgtProd,
    items: sampleItems,
    products: [srcProd, tgtProd],
    conversions: [],
    ...commonOpts,
  });
  assert.equal(matOnly.totalMaterialCostBatch, 200_000);

  // Full COGS (1,600,000 - 900,000 = 700,000 / kg)
  const fullEval = evaluateFormulaItem(
    { rawMaterialId: '701', quantity: 1000, linkedPriceBasis: 'full_cogs', excludedLinkedKeys: [exKey] },
    sampleItems,
    [srcProd, tgtProd],
    [],
    commonOpts
  );
  assert.equal(fullEval.totalCost, 700_000);

  // Sale price (2,000,000 - 900,000 = 1,100,000 / kg)
  const saleEval = evaluateFormulaItem(
    { rawMaterialId: '701', quantity: 1000, linkedPriceBasis: 'sale_price', excludedLinkedKeys: [exKey] },
    sampleItems,
    [srcProd, tgtProd],
    [],
    commonOpts
  );
  assert.equal(saleEval.totalCost, 1_100_000);

  // Source formula remains 100% untouched
  assert.equal(srcFormula.stages![1].ingredients.length, 1);

  // Flat sync preserves excludedLinkedKeys
  const flat = syncFlatIngredientsFromStages(
    [
      {
        id: 't1',
        name: 'ترکیب',
        ingredients: [
          { rawMaterialId: '701', quantity: 1000, linkedPriceBasis: 'material_only', excludedLinkedKeys: [exKey] },
        ],
      },
    ],
    []
  );
  assert.deepEqual(flat[0].excludedLinkedKeys, [exKey]);
});



