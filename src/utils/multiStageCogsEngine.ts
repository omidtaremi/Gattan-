/**
 * Pure calculation & composition engine for Multi-Stage Formulation (BOM),
 * Baking Loss / Scrap tracking, Section-level Direct Labor with 3-tier Fallback,
 * and WIP Copy / Flatten / Cycle Detection.
 *
 * Strictly backward compatible: legacy ProductFormulas without `stages` are left untouched.
 */

import type {
  Department,
  FormulaLaborMode,
  Item,
  LinkedFormulaPriceBasis,
  MonthlyWorkdaySetting,
  PayrollItem,
  Personnel,
  PersonnelAllocation,
  Product,
  ProductFormula,
  ProductFormulaItem,
  ProductFormulaStage,
  ProductionSection,
  UnitConversion,
} from '../types';
import {
  normalizeAccountingCode,
  getProductFormulaKey,
  doesFormulaMatchProduct,
  toEnglishDigits,
} from './persianUtils';
import { resolveItemCogsProfile } from '../shared/itemSpecs';
import { getEffectiveSharePercent } from './orgChartEngine';

const safeNum = (val: unknown): number => {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
};

const roundMoney = (val: number): number => Math.round(safeNum(val));

const normalizeUnitText = (unit?: string): string =>
  String(unit || '')
    .trim()
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\s+/g, ' ');

/**
 * Returns weight multiplier in grams for a given consumption unit name, or null if non-weight (e.g., 'عدد').
 */
export function getUnitWeightGrams(unit?: string): number | null {
  const u = normalizeUnitText(unit);
  if (!u) return null;
  if (u === 'گرم' || u === 'g' || u === 'gr' || u === 'gram') return 1;
  if (u === 'کیلو' || u === 'کیلوگرم' || u === 'کیلویی' || u === 'kg') return 1000;
  if (u === 'میلی‌گرم' || u === 'میلی گرم' || u === 'mg') return 0.001;
  if (u === 'مثقال') return 4.608;
  if (u === 'میلی‌لیتر' || u === 'میلی لیتر' || u === 'ml' || u === 'cc' || u === 'سی‌سی' || u === 'سی سی') return 1;
  if (u === 'لیتر' || u === 'لیتری' || u === 'l' || u === 'liter') return 1000;
  return null;
}

export function getPayrollTotalEmployerCost(pi: PayrollItem): number {
  if (pi.isInsuranceOnly) return 0;
  if (typeof pi.totalPayrollCost === 'number' && Number.isFinite(pi.totalPayrollCost) && pi.totalPayrollCost > 0) {
    return safeNum(pi.totalPayrollCost);
  }
  const ins23 =
    pi.employerInsurance23 !== undefined
      ? safeNum(pi.employerInsurance23)
      : safeNum(pi.employerPensionShare) + safeNum(pi.employerUnemploymentShare);
  return safeNum(pi.payableAmount) + safeNum(pi.workerInsurance7) + safeNum(pi.payrollTax) + ins23;
}

export function hasMultiStageConfig(formula?: ProductFormula | null): boolean {
  return Boolean(formula && Array.isArray(formula.stages) && formula.stages.length > 0);
}

/**
 * Resolves a material key (accountId, id, or code) against items and WIP products in a single period.
 * When `allowAnyProduct` is true (e.g. live-linked formula products), falls back to non-WIP products
 * ONLY after checking all raw items and `isWip` products (100% backward compatible).
 */
export function isLinkedFormulaItem(item?: ProductFormulaItem | null): boolean {
  return Boolean(
    item &&
      (item.linkedPriceBasis ||
        item.linkedSourceStageId ||
        (item.excludedLinkedKeys && item.excludedLinkedKeys.length > 0))
  );
}

export function buildLinkedSubItemKey(
  stageId: string,
  rawMaterialId: string,
  subIdx: number
): string {
  const norm = normalizeAccountingCode(rawMaterialId) || String(rawMaterialId || '').trim();
  return `${stageId}::${subIdx}::${norm}`;
}

export function isLinkedSubItemExcluded(
  excludedKeys: ReadonlyArray<string> | ReadonlySet<string> | undefined,
  stageId: string,
  rawMaterialId: string,
  subIdx: number
): boolean {
  if (!excludedKeys) return false;
  const set = excludedKeys instanceof Set ? excludedKeys : new Set(excludedKeys);
  if (set.size === 0) return false;
  const norm = normalizeAccountingCode(rawMaterialId) || String(rawMaterialId || '').trim();
  return set.has(`${stageId}::${subIdx}::${norm}`) || set.has(`${stageId}::${norm}`);
}

/**
 * Resolves a formula material key against raw Items and Products.
 * When `options.preferProduct` is true (e.g. explicitly linked finished products),
 * Products are checked FIRST so a colliding accounting code in raw Items never shadows the linked product.
 */
export function resolveFormulaMaterial(
  matKey: string,
  items: ReadonlyArray<Item>,
  products: ReadonlyArray<Product>,
  options?: { allowAnyProduct?: boolean; preferProduct?: boolean }
): { item?: Item; wip?: Product; isWip: boolean; isLinkedProduct?: boolean } {
  if (!matKey) return { isWip: false };
  const norm = normalizeAccountingCode(matKey);

  const findAnyProduct = (): Product | undefined => {
    const prodByAcc = norm
      ? products.find((p) => p.accountId && normalizeAccountingCode(p.accountId) === norm)
      : undefined;
    if (prodByAcc) return prodByAcc;
    const prodById = products.find((p) => p.id === matKey);
    if (prodById) return prodById;
    return norm
      ? products.find((p) => p.code && normalizeAccountingCode(p.code) === norm)
      : undefined;
  };

  if (options?.preferProduct) {
    const preferredProd = findAnyProduct();
    if (preferredProd) {
      return { wip: preferredProd, isWip: Boolean(preferredProd.isWip), isLinkedProduct: true };
    }
  }

  const itemByAcc = norm
    ? items.find((i) => i.accountId && normalizeAccountingCode(i.accountId) === norm)
    : undefined;
  if (itemByAcc) return { item: itemByAcc, isWip: false };

  const wipByAcc = norm
    ? products.find((p) => p.isWip && p.accountId && normalizeAccountingCode(p.accountId) === norm)
    : undefined;
  if (wipByAcc) return { wip: wipByAcc, isWip: true };

  const itemById = items.find((i) => i.id === matKey);
  if (itemById) return { item: itemById, isWip: false };

  const wipById = products.find((p) => p.isWip && p.id === matKey);
  if (wipById) return { wip: wipById, isWip: true };

  const itemByCode = norm
    ? items.find((i) => i.code && normalizeAccountingCode(i.code) === norm)
    : undefined;
  if (itemByCode) return { item: itemByCode, isWip: false };

  const wipByCode = norm
    ? products.find((p) => p.isWip && p.code && normalizeAccountingCode(p.code) === norm)
    : undefined;
  if (wipByCode) return { wip: wipByCode, isWip: true };

  if (options?.allowAnyProduct) {
    const fallbackProd = findAnyProduct();
    if (fallbackProd) {
      return { wip: fallbackProd, isWip: Boolean(fallbackProd.isWip), isLinkedProduct: true };
    }
  }

  return { isWip: false };
}

export function findConversionForMaterial(
  matKey: string,
  conversions: ReadonlyArray<UnitConversion>,
  resolvedItem?: Item | null
): UnitConversion | undefined {
  const normKey = normalizeAccountingCode(matKey);
  const itemId = resolvedItem?.id;
  const itemAcc = resolvedItem?.accountId ? normalizeAccountingCode(resolvedItem.accountId) : '';
  return conversions.find((c) => {
    if (!c.rawMaterialId) return false;
    const convNorm = normalizeAccountingCode(c.rawMaterialId);
    if (matKey && (c.rawMaterialId === matKey || (normKey && convNorm === normKey))) return true;
    if (itemId && c.rawMaterialId === itemId) return true;
    if (itemAcc && convNorm === itemAcc) return true;
    return false;
  });
}

export interface FormulaMaterialCostAndWeight {
  weightGrams: number;
  unitPrice: number;
  /** Price per main purchase/product unit (1 kg for weight-based items, 1 unit for countable items). */
  pricePerMainUnit: number;
  mainUnitLabel: string;
  totalCost: number;
  consumptionUnit: string;
  isWip: boolean;
  isLinkedProduct?: boolean;
  linkedProductId?: string;
  linkedPriceBasis?: LinkedFormulaPriceBasis;
  label: string;
}

export interface EvaluateFormulaItemOptions {
  resolveRawPrice?: (rawItem: Item) => number;
  /** Full COGS (materials + labor + overhead) per unit/kg by productId */
  wipCostMap?: Record<string, number>;
  /** Material-only unit cost per unit/kg by productId (used for default 'material_only') */
  wipMaterialCostMap?: Record<string, number>;
  /** Period formulas for recursive fallback evaluation of linked products/stages */
  formulas?: ReadonlyArray<ProductFormula>;
  /** Active periodId for resolving linked formulas */
  periodId?: string;
  /** Internal recursion guard against circular links */
  visitedProductIds?: Set<string>;
}

function getMainUnitLabel(rawUnit: string): string {
  const u = String(rawUnit || '').trim();
  if (u === 'کیلویی' || u === 'کیلوگرم' || u === 'کیلو') return 'کیلو';
  if (u === 'عددی' || u === 'عدد') return 'عدد';
  return u || 'واحد';
}

/**
 * Resolves the effective unit price per 1 kg (or 1 unit) of a linked product / WIP / stage
 * under the chosen 3-tier price basis:
 * - 'material_only' (default): pure raw material cost (zero labor/overhead)
 * - 'full_cogs': material + labor + overhead (`wipCostMap`)
 * - 'sale_price': active product `salePrice`
 */
export function resolveLinkedProductPricePerMainUnit(
  linkedProd: Product,
  basis: LinkedFormulaPriceBasis,
  items: ReadonlyArray<Item>,
  products: ReadonlyArray<Product>,
  conversions: ReadonlyArray<UnitConversion>,
  options?: EvaluateFormulaItemOptions,
  sourceStageId?: string,
  excludedLinkedKeys?: ReadonlyArray<string>
): number {
  const excludedSet =
    excludedLinkedKeys && excludedLinkedKeys.length > 0 ? new Set(excludedLinkedKeys) : undefined;

  if (basis === 'sale_price' && !excludedSet) {
    return Math.max(0, safeNum(linkedProd.salePrice));
  }

  const visited = options?.visitedProductIds ? new Set(options.visitedProductIds) : new Set<string>();
  if (visited.has(linkedProd.id)) {
    return 0;
  }
  visited.add(linkedProd.id);

  const isKg =
    normalizeUnitText(linkedProd.unit) === 'کیلو' ||
    normalizeUnitText(linkedProd.unit) === 'کیلوگرم' ||
    normalizeUnitText(linkedProd.unit) === 'کیلویی';

  const applyExcludedDeduction = (
    baseCost: number,
    unfilteredMatPerUnit: number,
    filteredMatPerUnit: number
  ): number => {
    const deducted = Math.max(0, unfilteredMatPerUnit - filteredMatPerUnit);
    return Math.max(0, baseCost - deducted);
  };

  // If a specific single stage is linked, compute its standalone cost when formulas are available
  if (sourceStageId && options?.formulas && options.formulas.length > 0) {
    const pId = options.periodId || linkedProd.periodId;
    const srcFormula = findActiveFormulaForProduct(linkedProd, options.formulas, pId);
    const srcStage = srcFormula?.stages?.find((s) => s.id === sourceStageId);
    if (srcStage) {
      const nextOpts: EvaluateFormulaItemOptions = { ...options, visitedProductIds: visited };
      let fullStageMatCost = 0;
      let filteredStageMatCost = 0;
      let fullStageWeightGrams = 0;
      (srcStage.ingredients || []).forEach((sIng, sIdx) => {
        const ev = evaluateFormulaItem(sIng, items, products, conversions, nextOpts);
        fullStageMatCost += ev.totalCost;
        fullStageWeightGrams += ev.weightGrams;
        if (!isLinkedSubItemExcluded(excludedSet, srcStage.id, sIng.rawMaterialId, sIdx)) {
          filteredStageMatCost += ev.totalCost;
        }
      });
      const outWeight =
        safeNum(srcStage.outputWeight) > 0
          ? safeNum(srcStage.outputWeight)
          : Math.max(0, fullStageWeightGrams - Math.max(0, safeNum(srcStage.scrapWeight)));
      const fullMatPerUnit = isKg
        ? outWeight > 0
          ? fullStageMatCost / (outWeight / 1000)
          : 0
        : safeNum(srcStage.outputQty) > 0
          ? fullStageMatCost / safeNum(srcStage.outputQty)
          : fullStageMatCost;
      const filteredMatPerUnit = isKg
        ? outWeight > 0
          ? filteredStageMatCost / (outWeight / 1000)
          : 0
        : safeNum(srcStage.outputQty) > 0
          ? filteredStageMatCost / safeNum(srcStage.outputQty)
          : filteredStageMatCost;

      if (basis === 'material_only') {
        return filteredMatPerUnit;
      }
      if (basis === 'sale_price') {
        return applyExcludedDeduction(
          Math.max(0, safeNum(linkedProd.salePrice)),
          fullMatPerUnit,
          filteredMatPerUnit
        );
      }
      // For 'full_cogs' on a single-stage link: keep parent labor/overhead delta if known
      const parentFull = options.wipCostMap?.[linkedProd.id];
      const parentMat = options.wipMaterialCostMap?.[linkedProd.id];
      if (parentFull !== undefined && parentMat !== undefined && parentFull >= parentMat) {
        return filteredMatPerUnit + (parentFull - parentMat);
      }
      return filteredMatPerUnit;
    }
  }

  // Compute filtered vs unfiltered pure material cost when sub-ingredients are excluded for this formula
  if (excludedSet && options?.formulas && options.formulas.length > 0) {
    const pId = options.periodId || linkedProd.periodId;
    const srcFormula = findActiveFormulaForProduct(linkedProd, options.formulas, pId);
    if (srcFormula) {
      const computeFromFormula = (f: ProductFormula): number => {
        const subCalc = calculateMultiStageFormula({
          formula: { ...f, laborAllocationMode: 'none' },
          product: linkedProd,
          items,
          products,
          conversions,
          resolveRawPrice: options.resolveRawPrice,
          wipCostMap: options.wipCostMap,
          wipMaterialCostMap: options.wipMaterialCostMap,
          formulas: options.formulas,
          periodId: pId,
          visitedProductIds: visited,
        });
        return subCalc.unitMaterialCost;
      };
      const filteredFormula: ProductFormula = hasMultiStageConfig(srcFormula)
        ? {
            ...srcFormula,
            stages: (srcFormula.stages || []).map((st) => ({
              ...st,
              ingredients: (st.ingredients || []).filter(
                (sIng, sIdx) => !isLinkedSubItemExcluded(excludedSet, st.id, sIng.rawMaterialId, sIdx)
              ),
            })),
          }
        : {
            ...srcFormula,
            ingredients: (srcFormula.ingredients || []).filter(
              (sIng, sIdx) => !isLinkedSubItemExcluded(excludedSet, 'flat', sIng.rawMaterialId, sIdx)
            ),
          };
      const unfilteredMat = computeFromFormula(srcFormula);
      const filteredMat = computeFromFormula(filteredFormula);

      if (basis === 'material_only') {
        const baseMat =
          options.wipMaterialCostMap && options.wipMaterialCostMap[linkedProd.id] !== undefined
            ? Math.max(0, safeNum(options.wipMaterialCostMap[linkedProd.id]))
            : unfilteredMat;
        return applyExcludedDeduction(baseMat, unfilteredMat, filteredMat);
      }
      if (basis === 'sale_price') {
        return applyExcludedDeduction(
          Math.max(0, safeNum(linkedProd.salePrice)),
          unfilteredMat,
          filteredMat
        );
      }
      const baseFull =
        options.wipCostMap && options.wipCostMap[linkedProd.id] !== undefined
          ? Math.max(0, safeNum(options.wipCostMap[linkedProd.id]))
          : Math.max(0, safeNum(linkedProd.cogsPrice || linkedProd.purchaseCost || unfilteredMat));
      return applyExcludedDeduction(baseFull, unfilteredMat, filteredMat);
    }
  }

  if (basis === 'sale_price') {
    return Math.max(0, safeNum(linkedProd.salePrice));
  }

  if (basis === 'full_cogs') {
    if (options?.wipCostMap && options.wipCostMap[linkedProd.id] !== undefined) {
      return Math.max(0, safeNum(options.wipCostMap[linkedProd.id]));
    }
    return Math.max(0, safeNum(linkedProd.cogsPrice || linkedProd.purchaseCost || 0));
  }

  // Default: 'material_only'
  if (options?.wipMaterialCostMap && options.wipMaterialCostMap[linkedProd.id] !== undefined) {
    return Math.max(0, safeNum(options.wipMaterialCostMap[linkedProd.id]));
  }
  // Cycle guard: if caller explicitly zeroed out wipCostMap[id] to break a cycle, respect 0
  if (options?.wipCostMap && options.wipCostMap[linkedProd.id] === 0 && linkedProd.isWip) {
    return 0;
  }
  // Live recursive calculation from active source formula (pure material cost, NO labor)
  if (options?.formulas && options.formulas.length > 0) {
    const pId = options.periodId || linkedProd.periodId;
    const srcFormula = findActiveFormulaForProduct(linkedProd, options.formulas, pId);
    if (srcFormula) {
      const subCalc = calculateMultiStageFormula({
        formula: { ...srcFormula, laborAllocationMode: 'none' },
        product: linkedProd,
        items,
        products,
        conversions,
        resolveRawPrice: options.resolveRawPrice,
        wipCostMap: options.wipCostMap,
        wipMaterialCostMap: options.wipMaterialCostMap,
        formulas: options.formulas,
        periodId: pId,
        visitedProductIds: visited,
      });
      if (subCalc.unitMaterialCost > 0) {
        return subCalc.unitMaterialCost;
      }
    }
  }
  // Fallback only if material cost map & formulas are unavailable
  if (options?.wipCostMap && options.wipCostMap[linkedProd.id] !== undefined) {
    return Math.max(0, safeNum(options.wipCostMap[linkedProd.id]));
  }
  return Math.max(0, safeNum(linkedProd.cogsPrice || linkedProd.purchaseCost || 0));
}

export function evaluateFormulaItem(
  item: ProductFormulaItem,
  items: ReadonlyArray<Item>,
  products: ReadonlyArray<Product>,
  conversions: ReadonlyArray<UnitConversion>,
  options?: EvaluateFormulaItemOptions
): FormulaMaterialCostAndWeight {
  const qty = safeNum(item.quantity);
  const preferProduct = isLinkedFormulaItem(item);
  const resolved = resolveFormulaMaterial(item.rawMaterialId, items, products, {
    allowAnyProduct: true,
    preferProduct,
  });

  if (qty <= 0) {
    const basis: LinkedFormulaPriceBasis = item.linkedPriceBasis || 'material_only';
    if (resolved.item) {
      const conv = findConversionForMaterial(item.rawMaterialId, conversions, resolved.item);
      const profile = resolveItemCogsProfile(resolved.item, conv);
      const purchasePrice = options?.resolveRawPrice
        ? safeNum(options.resolveRawPrice(resolved.item))
        : safeNum((resolved.item as any).effectivePrice ?? (resolved.item as any).unitPrice ?? (resolved.item as any).price ?? (resolved.item as any).purchasePrice ?? 0);
      return {
        weightGrams: 0,
        unitPrice: 0,
        pricePerMainUnit: purchasePrice * safeNum(profile.wasteMultiplier || 1),
        mainUnitLabel: getMainUnitLabel(resolved.item.unit),
        totalCost: 0,
        consumptionUnit: profile.consumptionUnit || 'گرم',
        isWip: false,
        label: resolved.item.name || resolved.item.accountId || resolved.item.id,
      };
    }
    if (resolved.wip) {
      const isKg =
        normalizeUnitText(resolved.wip.unit) === 'کیلو' ||
        normalizeUnitText(resolved.wip.unit) === 'کیلوگرم' ||
        normalizeUnitText(resolved.wip.unit) === 'کیلویی';
      return {
        weightGrams: 0,
        unitPrice: 0,
        pricePerMainUnit: resolveLinkedProductPricePerMainUnit(
          resolved.wip,
          basis,
          items,
          products,
          conversions,
          options,
          item.linkedSourceStageId
        ),
        mainUnitLabel: isKg ? 'کیلو' : getMainUnitLabel(resolved.wip.unit),
        totalCost: 0,
        consumptionUnit: isKg ? 'گرم' : 'عدد',
        isWip: true,
        isLinkedProduct: Boolean(resolved.isLinkedProduct || item.linkedSourceStageId || item.linkedPriceBasis),
        linkedProductId: resolved.wip.id,
        linkedPriceBasis: basis,
        label: resolved.wip.name || resolved.wip.accountId || resolved.wip.id,
      };
    }
    return {
      weightGrams: 0,
      unitPrice: 0,
      pricePerMainUnit: 0,
      mainUnitLabel: 'کیلو',
      totalCost: 0,
      consumptionUnit: 'گرم',
      isWip: false,
      label: item.rawMaterialId || '',
    };
  }

  if (resolved.item) {
    const raw = resolved.item;
    const conv = findConversionForMaterial(item.rawMaterialId, conversions, raw);
    const profile = resolveItemCogsProfile(raw, conv);
    const factor = safeNum(profile.factor) > 0 ? safeNum(profile.factor) : 1;
    const effectivePurchasePrice = options?.resolveRawPrice
      ? safeNum(options.resolveRawPrice(raw))
      : safeNum((raw as any).effectivePrice ?? (raw as any).unitPrice ?? (raw as any).price ?? (raw as any).purchasePrice ?? 0);
    const wasteMult = safeNum(profile.wasteMultiplier || 1);
    const unitPrice = (effectivePurchasePrice / factor) * wasteMult;
    const pricePerMainUnit = effectivePurchasePrice * wasteMult;

    let weightGrams = 0;
    if (!item.excludeFromBatchWeight) {
      const unitMult = getUnitWeightGrams(profile.consumptionUnit);
      if (unitMult !== null) {
        weightGrams = qty * unitMult;
      } else if (
        normalizeUnitText(raw.unit) === 'کیلویی' ||
        normalizeUnitText(raw.unit) === 'کیلو' ||
        normalizeUnitText(raw.unit) === 'کیلوگرم'
      ) {
        weightGrams = qty * (1000 / factor);
      }
    }

    return {
      weightGrams,
      unitPrice,
      pricePerMainUnit,
      mainUnitLabel: getMainUnitLabel(raw.unit),
      totalCost: qty * unitPrice,
      consumptionUnit: profile.consumptionUnit || 'گرم',
      isWip: false,
      label: raw.name || raw.accountId || raw.id,
    };
  }

  if (resolved.wip) {
    const wip = resolved.wip;
    const basis: LinkedFormulaPriceBasis = item.linkedPriceBasis || 'material_only';
    const isKg =
      normalizeUnitText(wip.unit) === 'کیلو' ||
      normalizeUnitText(wip.unit) === 'کیلوگرم' ||
      normalizeUnitText(wip.unit) === 'کیلویی';
    const wipBaseCost = resolveLinkedProductPricePerMainUnit(
      wip,
      basis,
      items,
      products,
      conversions,
      options,
      item.linkedSourceStageId,
      item.excludedLinkedKeys
    );
    const factor = isKg ? 1000 : 1;
    const unitPrice = factor > 0 ? wipBaseCost / factor : 0;

    let weightGrams = 0;
    if (!item.excludeFromBatchWeight) {
      if (isKg) {
        weightGrams = qty;
      } else if (typeof wip.weight === 'number' && wip.weight > 0) {
        weightGrams = qty * wip.weight;
      }
    }

    return {
      weightGrams,
      unitPrice,
      pricePerMainUnit: wipBaseCost,
      mainUnitLabel: isKg ? 'کیلو' : getMainUnitLabel(wip.unit),
      totalCost: qty * unitPrice,
      consumptionUnit: isKg ? 'گرم' : 'عدد',
      isWip: true,
      isLinkedProduct: Boolean(resolved.isLinkedProduct || item.linkedSourceStageId || item.linkedPriceBasis),
      linkedProductId: wip.id,
      linkedPriceBasis: basis,
      label: wip.name || wip.accountId || wip.id,
    };
  }

  return {
    weightGrams: 0,
    unitPrice: 0,
    pricePerMainUnit: 0,
    mainUnitLabel: 'کیلو',
    totalCost: 0,
    consumptionUnit: 'گرم',
    isWip: false,
    label: item.rawMaterialId || '',
  };
}

// ================= 3-TIER LABOR RATE RESOLVER =================

export type LaborRateSourceTier =
  | 'section_actual'
  | 'department_fallback'
  | 'previous_month_section'
  | 'previous_month_department'
  | 'manual_fallback'
  | 'none';

export interface ResolvedLaborRate {
  ratePerPersonMinute: number;
  source: LaborRateSourceTier;
  sourceLabel: string;
  warningLevel: 'none' | 'warning' | 'danger';
  warningMessage?: string;
  staffCountUsed: number;
  totalMinutesUsed: number;
  totalPayrollUsed: number;
  matchedMonth?: number;
}

export interface LaborRateContext {
  periodId: string;
  year: number;
  month: number;
  payrollItems: ReadonlyArray<PayrollItem>;
  personnelAllocations: ReadonlyArray<PersonnelAllocation>;
  personnel: ReadonlyArray<Personnel>;
  productionSections: ReadonlyArray<ProductionSection>;
  departments: ReadonlyArray<Department>;
  monthlyWorkdaySettings?: ReadonlyArray<MonthlyWorkdaySetting>;
  manualFallbackRatePerMinute?: number;
  payrollPeriodIdsByYearMonth?: Record<string, Set<string>>;
  defaultYear?: number;
  defaultMonth?: number;
}

function getMonthPayrollItems(ctx: LaborRateContext, targetMonth: number): PayrollItem[] {
  const ppId = `pp-${ctx.periodId}-${ctx.year}-${String(targetMonth).padStart(2, '0')}`;
  const regIds = ctx.payrollPeriodIdsByYearMonth?.[`${ctx.year}-${targetMonth}`];
  const exact = ctx.payrollItems.filter((p) => {
    if (p.periodId !== ctx.periodId) return false;
    if (p.payrollPeriodId === ppId) return true;
    if (p.payrollPeriodId && regIds && regIds.has(p.payrollPeriodId)) return true;
    if (p.month !== undefined && p.year !== undefined) {
      return (
        Number(toEnglishDigits(String(p.year))) === Number(ctx.year) &&
        Number(toEnglishDigits(String(p.month))) === Number(targetMonth)
      );
    }
    return false;
  });
  if (exact.length > 0) return exact;
  if (
    ctx.defaultMonth !== undefined &&
    ctx.defaultYear !== undefined &&
    Number(targetMonth) === Number(ctx.defaultMonth) &&
    Number(ctx.year) === Number(ctx.defaultYear)
  ) {
    return ctx.payrollItems.filter(
      (p) =>
        p.periodId === ctx.periodId &&
        p.month === undefined &&
        p.year === undefined &&
        !p.id?.startsWith('pay-settled-')
    );
  }
  return [];
}

function getDefaultMonthMinutes(ctx: LaborRateContext, targetMonth: number): number {
  const setting = (ctx.monthlyWorkdaySettings || []).find(
    (s) =>
      (!s.periodId || s.periodId === ctx.periodId) &&
      Number(toEnglishDigits(String(s.year ?? ''))) === Number(ctx.year) &&
      Number(toEnglishDigits(String(s.month ?? ''))) === Number(targetMonth)
  );
  const hours = setting ? safeNum(setting.requiredWorkHours) : 192;
  return (hours > 0 ? hours : 192) * 60;
}

function computePoolRateForMonth(
  ctx: LaborRateContext,
  targetMonth: number,
  matcher: (alloc: PersonnelAllocation) => boolean
): { rate: number; staffCount: number; totalMinutes: number; totalPayroll: number } {
  const monthPayItems = getMonthPayrollItems(ctx, targetMonth);
  if (monthPayItems.length === 0) {
    return { rate: 0, staffCount: 0, totalMinutes: 0, totalPayroll: 0 };
  }

  const defaultMinutes = getDefaultMonthMinutes(ctx, targetMonth);
  const activePersonnelCodes = new Set<string>();
  const knownPersonnelCodes = new Set<string>();
  for (const emp of ctx.personnel) {
    if (emp.periodId !== ctx.periodId) continue;
    const code = toEnglishDigits(String(emp.employeeCode || '')).trim();
    if (!code) continue;
    knownPersonnelCodes.add(code);
    if (emp.isActive !== false) {
      activePersonnelCodes.add(code);
    }
  }

  const periodAllocs = ctx.personnelAllocations.filter((a) => a.periodId === ctx.periodId);
  const matchedAllocsByEmp = new Map<string, PersonnelAllocation[]>();
  const allAllocsByEmp = new Map<string, PersonnelAllocation[]>();
  for (const a of periodAllocs) {
    const code = toEnglishDigits(String(a.employeeCode || '')).trim();
    if (!code) continue;
    const allList = allAllocsByEmp.get(code) || [];
    allList.push(a);
    allAllocsByEmp.set(code, allList);
    if (matcher(a)) {
      const mList = matchedAllocsByEmp.get(code) || [];
      mList.push(a);
      matchedAllocsByEmp.set(code, mList);
    }
  }

  let totalPayrollWeighted = 0;
  let totalMinutesWeighted = 0;
  const countedEmp = new Set<string>();

  for (const pi of monthPayItems) {
    const code = toEnglishDigits(String(pi.employeeCode || '')).trim();
    if (!code) continue;
    // Skip explicitly inactive employees if present in personnel list
    if (knownPersonnelCodes.has(code) && !activePersonnelCodes.has(code)) continue;

    const matched = matchedAllocsByEmp.get(code);
    if (!matched || matched.length === 0) continue;

    const empAllAllocs = allAllocsByEmp.get(code) || matched;
    const totalEmpRows = empAllAllocs.length;
    const allMissingShare = empAllAllocs.every((row) => !(Number(row.sharePercent) > 0));
    const shareSum = matched.reduce((acc, a) => {
      const effectivePct =
        allMissingShare && totalEmpRows > 1 ? 100 / totalEmpRows : getEffectiveSharePercent(a);
      return acc + Math.max(0, Math.min(100, effectivePct)) / 100;
    }, 0);
    if (shareSum <= 0) continue;

    const itemCost = getPayrollTotalEmployerCost(pi);
    const empMinutes = safeNum(pi.workedHours) > 0 ? safeNum(pi.workedHours) * 60 : defaultMinutes;
    if (itemCost <= 0 || empMinutes <= 0) continue;

    totalPayrollWeighted += itemCost * shareSum;
    totalMinutesWeighted += empMinutes * shareSum;
    countedEmp.add(code);
  }

  if (totalMinutesWeighted <= 0 || countedEmp.size === 0) {
    return { rate: 0, staffCount: 0, totalMinutes: 0, totalPayroll: 0 };
  }

  return {
    rate: totalPayrollWeighted / totalMinutesWeighted,
    staffCount: countedEmp.size,
    totalMinutes: totalMinutesWeighted,
    totalPayroll: totalPayrollWeighted,
  };
}

/**
 * Resolves rate per person-minute using a 3-tier anti-break fallback chain:
 * 1) Active staff average in the exact `productionSectionId` for the selected month (with `sharePercent`)
 * 2) Parent department average for the selected month (yellow warning)
 * 3) Most recent previous month in the same period (section then dept), else manual rate (red warning)
 */
export function resolveSectionLaborRatePerMinute(
  ctx: LaborRateContext,
  sectionId?: string,
  fallbackDepartmentId?: string
): ResolvedLaborRate {
  const section = sectionId
    ? ctx.productionSections.find((s) => s.periodId === ctx.periodId && s.id === sectionId)
    : undefined;
  const resolvedDeptId = section?.departmentCategoryId || fallbackDepartmentId;
  const dept = resolvedDeptId
    ? ctx.departments.find((d) => d.periodId === ctx.periodId && d.id === resolvedDeptId)
    : undefined;

  // Tier 1: Exact production section in current month
  if (section) {
    const secPool = computePoolRateForMonth(
      ctx,
      ctx.month,
      (a) => a.productionSectionId === section.id
    );
    if (secPool.staffCount > 0 && secPool.rate > 0) {
      return {
        ratePerPersonMinute: secPool.rate,
        source: 'section_actual',
        sourceLabel: `میانگین زیربخش «${section.name}»`,
        warningLevel: 'none',
        staffCountUsed: secPool.staffCount,
        totalMinutesUsed: secPool.totalMinutes,
        totalPayrollUsed: secPool.totalPayroll,
        matchedMonth: ctx.month,
      };
    }
  }

  // Tier 2: Parent department average in current month
  if (resolvedDeptId) {
    const deptPool = computePoolRateForMonth(
      ctx,
      ctx.month,
      (a) => a.departmentCategoryId === resolvedDeptId
    );
    if (deptPool.staffCount > 0 && deptPool.rate > 0) {
      const deptName = dept?.name || 'دپارتمان اصلی';
      return {
        ratePerPersonMinute: deptPool.rate,
        source: 'department_fallback',
        sourceLabel: section
          ? `میانگین دپارتمان «${deptName}» (جایگزین ${section.name})`
          : `میانگین دپارتمان «${deptName}»`,
        warningLevel: section ? 'warning' : 'none',
        warningMessage: section
          ? 'برای این زیربخش در ماه انتخاب‌شده پرسنلی ثبت نشده؛ موقتاً نرخ میانگین دپارتمان اصلی استفاده شد.'
          : undefined,
        staffCountUsed: deptPool.staffCount,
        totalMinutesUsed: deptPool.totalMinutes,
        totalPayrollUsed: deptPool.totalPayroll,
        matchedMonth: ctx.month,
      };
    }
  }

  // Tier 3a: Scan earlier months in the same fiscal period
  for (let m = ctx.month - 1; m >= 1; m--) {
    if (section) {
      const prevSec = computePoolRateForMonth(
        ctx,
        m,
        (a) => a.productionSectionId === section.id
      );
      if (prevSec.staffCount > 0 && prevSec.rate > 0) {
        return {
          ratePerPersonMinute: prevSec.rate,
          source: 'previous_month_section',
          sourceLabel: `آخرین نرخ معتبر «${section.name}» (ماه ${m})`,
          warningLevel: 'warning',
          warningMessage:
            'برای این ماه فیش حقوقی در زیربخش یا دپارتمان ثبت نشده؛ از آخرین نرخ معتبر ماه‌های قبل در همین دوره استفاده شد.',
          staffCountUsed: prevSec.staffCount,
          totalMinutesUsed: prevSec.totalMinutes,
          totalPayrollUsed: prevSec.totalPayroll,
          matchedMonth: m,
        };
      }
    }
    if (resolvedDeptId) {
      const prevDept = computePoolRateForMonth(
        ctx,
        m,
        (a) => a.departmentCategoryId === resolvedDeptId
      );
      if (prevDept.staffCount > 0 && prevDept.rate > 0) {
        const deptName = dept?.name || 'دپارتمان اصلی';
        return {
          ratePerPersonMinute: prevDept.rate,
          source: 'previous_month_department',
          sourceLabel: `آخرین نرخ معتبر «${deptName}» (ماه ${m})`,
          warningLevel: 'danger',
          warningMessage:
            'در ماه انتخاب‌شده فیش حقوقی برای زیربخش و دپارتمان ثبت نشده؛ موقتاً آخرین نرخ معتبر ماه‌های قبل استفاده شد.',
          staffCountUsed: prevDept.staffCount,
          totalMinutesUsed: prevDept.totalMinutes,
          totalPayrollUsed: prevDept.totalPayroll,
          matchedMonth: m,
        };
      }
    }
  }

  // Tier 3b: Manual fallback rate
  const manual = safeNum(ctx.manualFallbackRatePerMinute);
  if (manual > 0) {
    return {
      ratePerPersonMinute: manual,
      source: 'manual_fallback',
      sourceLabel: 'نرخ پیش‌فرض دستی مدیر',
      warningLevel: 'danger',
      warningMessage:
        'برای این زیربخش و دپارتمان فیش حقوقی در دوره یافت نشد؛ از نرخ پیش‌فرض دستی مدیر استفاده شد.',
      staffCountUsed: 0,
      totalMinutesUsed: 0,
      totalPayrollUsed: 0,
    };
  }

  return {
    ratePerPersonMinute: 0,
    source: 'none',
    sourceLabel: 'بدون نرخ حقوق ثبت‌شده',
    warningLevel: section || resolvedDeptId ? 'danger' : 'none',
    warningMessage:
      section || resolvedDeptId
        ? 'در ماه انتخاب‌شده و ماه‌های قبل، فیش حقوقی برای این زیربخش یا دپارتمان ثبت نشده است.'
        : undefined,
    staffCountUsed: 0,
    totalMinutesUsed: 0,
    totalPayrollUsed: 0,
  };
}

// ================= MULTI-STAGE FORMULA CALCULATION =================

export interface StageCalculationResult {
  stageId: string;
  stageName: string;
  previousOutputWeight: number;
  addedIngredientWeight: number;
  inputWeight: number;
  outputWeight: number;
  outputQty: number;
  scrapWeight: number;
  scrapQty: number;
  naturalLossWeight: number;
  naturalLossPercent: number;
  scrapPercent: number;
  addedMaterialCost: number;
  accumulatedMaterialCost: number;
  laborCost: number;
  laborRate?: ResolvedLaborRate;
  staffCount: number;
  minutes: number;
  personMinutes: number;
  itemsBreakdown: Array<{
    item: ProductFormulaItem;
    eval: FormulaMaterialCostAndWeight;
  }>;
}

export interface MultiStageCogsResult {
  isLegacy: boolean;
  isWip: boolean;
  isUnitBased: boolean;
  stages: StageCalculationResult[];
  packagingBreakdown: Array<{
    item: ProductFormulaItem;
    eval: FormulaMaterialCostAndWeight;
  }>;
  packagingCost: number;
  totalMaterialCostBatch: number;
  totalLaborCostBatch: number;
  laborAllocationMode: FormulaLaborMode;
  productLaborRate?: ResolvedLaborRate;
  totalPersonMinutes: number;
  totalCostBatch: number;
  finalOutputWeight: number;
  finalOutputQty: number;
  unitMaterialCost: number; // per kg (weight-based) or per 1 unit (unit-based)
  unitLaborCost: number;
  unitTotalCost: number;
  totalNaturalLossWeight: number;
  totalScrapWeight: number;
  totalScrapQty: number;
  warnings: Array<{ level: 'warning' | 'danger'; message: string; stageName?: string }>;
}

export interface MultiStageCalcInput {
  formula: ProductFormula;
  product: Product;
  items: ReadonlyArray<Item>;
  products: ReadonlyArray<Product>;
  conversions: ReadonlyArray<UnitConversion>;
  laborContext?: LaborRateContext;
  fallbackDepartmentId?: string;
  resolveRawPrice?: (rawItem: Item) => number;
  /** Full COGS (materials + labor + overhead) per unit/kg by productId */
  wipCostMap?: Record<string, number>;
  /** Material-only cost per unit/kg by productId (used for default 'material_only') */
  wipMaterialCostMap?: Record<string, number>;
  /** Period formulas for resolving live-linked products/stages recursively */
  formulas?: ReadonlyArray<ProductFormula>;
  /** Active periodId */
  periodId?: string;
  /** Internal cycle guard */
  visitedProductIds?: Set<string>;
}

/**
 * Computes full stage-by-stage material, natural baking loss, scrap/damaged,
 * packaging (non-weight), and direct labor (finished goods only — WIP strictly 0 labor).
 * Each stage is STANDALONE: `inputWeight` = this stage's ingredients only,
 * `outputWeight` = this stage's healthy output only, and `finalOutputWeight` = sum of all stages' outputs.
 */
export function calculateMultiStageFormula(input: MultiStageCalcInput): MultiStageCogsResult {
  const {
    formula,
    product,
    items,
    products,
    conversions,
    laborContext,
    fallbackDepartmentId,
    resolveRawPrice,
    wipCostMap,
    wipMaterialCostMap,
    formulas,
    periodId,
    visitedProductIds,
  } = input;

  const isWip = Boolean(product.isWip);
  const isUnitBased = normalizeUnitText(product.unit) === 'عدد';
  const nextVisited = visitedProductIds ? new Set(visitedProductIds) : new Set<string>();
  nextVisited.add(product.id);
  const evalOpts: EvaluateFormulaItemOptions = {
    resolveRawPrice,
    wipCostMap,
    wipMaterialCostMap,
    formulas,
    periodId: periodId || product.periodId,
    visitedProductIds: nextVisited,
  };

  // Strict backward compatibility for legacy formulas without `stages`
  if (!hasMultiStageConfig(formula)) {
    const flatBreakdown = (formula.ingredients || []).map((item) => ({
      item,
      eval: evaluateFormulaItem(item, items, products, conversions, evalOpts),
    }));
    const legacyMatCost = flatBreakdown.reduce((s, b) => s + b.eval.totalCost, 0);
    const legacyWeight = flatBreakdown.reduce((s, b) => s + b.eval.weightGrams, 0);
    return {
      isLegacy: true,
      isWip,
      isUnitBased,
      stages: [],
      packagingBreakdown: [],
      packagingCost: 0,
      totalMaterialCostBatch: roundMoney(legacyMatCost),
      totalLaborCostBatch: 0,
      laborAllocationMode: 'none',
      totalPersonMinutes: 0,
      totalCostBatch: roundMoney(legacyMatCost),
      finalOutputWeight: legacyWeight,
      finalOutputQty: isUnitBased ? 1 : 0,
      unitMaterialCost: roundMoney(legacyMatCost),
      unitLaborCost: 0,
      unitTotalCost: roundMoney(legacyMatCost),
      totalNaturalLossWeight: 0,
      totalScrapWeight: 0,
      totalScrapQty: 0,
      warnings: [],
    };
  }

  const rawStages = formula.stages || [];
  const effectiveLaborMode: FormulaLaborMode = isWip
    ? 'none'
    : formula.laborAllocationMode || 'product';

  const stageResults: StageCalculationResult[] = [];
  const warnings: MultiStageCogsResult['warnings'] = [];
  let totalOutputWeight = 0;
  let totalStageOutputQty = 0;
  let prevAccumulatedCost = 0;
  let totalNaturalLossWeight = 0;
  let totalScrapWeight = 0;
  let totalScrapQty = 0;
  let totalStageLaborCost = 0;
  let totalPersonMinutes = 0;

  for (const st of rawStages) {
    const itemsBreakdown = (st.ingredients || []).map((item) => ({
      item,
      eval: evaluateFormulaItem(item, items, products, conversions, evalOpts),
    }));

    const addedIngredientWeight = itemsBreakdown.reduce((s, b) => s + b.eval.weightGrams, 0);
    const addedMaterialCost = itemsBreakdown.reduce((s, b) => s + b.eval.totalCost, 0);
    // Standalone stage math: inputWeight is STRICTLY this stage's own added ingredients
    const inputWeight = addedIngredientWeight;
    const scrapWeight = Math.max(0, safeNum(st.scrapWeight));
    const scrapQty = Math.max(0, safeNum(st.scrapQty));

    const hasExplicitOutWeight =
      st.outputWeight !== undefined && st.outputWeight !== null && safeNum(st.outputWeight) > 0;
    const outputWeight = hasExplicitOutWeight
      ? safeNum(st.outputWeight)
      : Math.max(0, inputWeight - scrapWeight);

    const outputQty = Math.max(0, safeNum(st.outputQty));
    const naturalLossWeight = Math.max(0, inputWeight - (outputWeight + scrapWeight));
    const naturalLossPercent = inputWeight > 0 ? (naturalLossWeight / inputWeight) * 100 : 0;
    const scrapPercent = inputWeight > 0 ? (scrapWeight / inputWeight) * 100 : 0;

    const accumulatedMaterialCost = prevAccumulatedCost + addedMaterialCost;

    let laborCost = 0;
    let laborRate: ResolvedLaborRate | undefined;
    const staffCount = Math.max(0, safeNum(st.laborStaffCount));
    const minutes = Math.max(0, safeNum(st.laborMinutes));
    let personMinutes = 0;

    if (!isWip && effectiveLaborMode === 'per_stage' && staffCount > 0 && minutes > 0) {
      personMinutes = staffCount * minutes;
      totalPersonMinutes += personMinutes;
      if (laborContext) {
        laborRate = resolveSectionLaborRatePerMinute(
          laborContext,
          st.laborSectionId || formula.productionSectionId,
          fallbackDepartmentId
        );
        laborCost = personMinutes * laborRate.ratePerPersonMinute;
        if (laborRate.warningLevel !== 'none' && laborRate.warningMessage) {
          warnings.push({
            level: laborRate.warningLevel,
            message: laborRate.warningMessage,
            stageName: st.name,
          });
        }
      }
      totalStageLaborCost += laborCost;
    }

    stageResults.push({
      stageId: st.id,
      stageName: st.name || 'مرحله',
      previousOutputWeight: 0,
      addedIngredientWeight,
      inputWeight,
      outputWeight,
      outputQty,
      scrapWeight,
      scrapQty,
      naturalLossWeight,
      naturalLossPercent,
      scrapPercent,
      addedMaterialCost,
      accumulatedMaterialCost,
      laborCost,
      laborRate,
      staffCount,
      minutes,
      personMinutes,
      itemsBreakdown,
    });

    totalOutputWeight += outputWeight;
    totalStageOutputQty += outputQty;
    prevAccumulatedCost = accumulatedMaterialCost;
    totalNaturalLossWeight += naturalLossWeight;
    totalScrapWeight += scrapWeight;
    totalScrapQty += scrapQty;
  }

  // Packaging items: ALWAYS zero weight impact, ALWAYS included in total material cost
  const packagingBreakdown = (formula.packagingItems || []).map((item) => {
    const nonWeightItem: ProductFormulaItem = { ...item, excludeFromBatchWeight: true };
    return {
      item: nonWeightItem,
      eval: evaluateFormulaItem(nonWeightItem, items, products, conversions, evalOpts),
    };
  });
  const packagingCost = packagingBreakdown.reduce((s, b) => s + b.eval.totalCost, 0);
  const totalMaterialCostBatch = prevAccumulatedCost + packagingCost;

  // Product-level direct labor (strictly mutually exclusive with per_stage & strictly 0 for WIP)
  let totalLaborCostBatch = totalStageLaborCost;
  let productLaborRate: ResolvedLaborRate | undefined;
  if (!isWip && effectiveLaborMode === 'product') {
    const pStaff = Math.max(0, safeNum(formula.productLaborStaffCount));
    const pMins = Math.max(0, safeNum(formula.productLaborMinutes));
    if (pStaff > 0 && pMins > 0) {
      totalPersonMinutes = pStaff * pMins;
      if (laborContext) {
        productLaborRate = resolveSectionLaborRatePerMinute(
          laborContext,
          formula.productionSectionId,
          fallbackDepartmentId
        );
        totalLaborCostBatch = totalPersonMinutes * productLaborRate.ratePerPersonMinute;
        if (productLaborRate.warningLevel !== 'none' && productLaborRate.warningMessage) {
          warnings.push({
            level: productLaborRate.warningLevel,
            message: productLaborRate.warningMessage,
          });
        }
      }
    }
  }

  const lastStage = stageResults[stageResults.length - 1];
  const finalOutputWeight = totalOutputWeight;
  const rawFinalOutputQty = lastStage && lastStage.outputQty > 0 ? lastStage.outputQty : totalStageOutputQty;
  const unitTargetWeightFallback =
    safeNum(formula.batchSpec?.targetWeight) > 0
      ? safeNum(formula.batchSpec?.targetWeight)
      : safeNum(product.weight);
  const finalOutputQty =
    isUnitBased && rawFinalOutputQty <= 0 && finalOutputWeight > 0 && unitTargetWeightFallback > 0
      ? finalOutputWeight / unitTargetWeightFallback
      : rawFinalOutputQty;
  const totalCostBatch = totalMaterialCostBatch + totalLaborCostBatch;

  let unitMaterialCost = 0;
  let unitLaborCost = 0;
  let unitTotalCost = 0;

  if (isUnitBased) {
    const divisor = finalOutputQty > 0 ? finalOutputQty : 0;
    if (divisor > 0) {
      unitMaterialCost = totalMaterialCostBatch / divisor;
      unitLaborCost = totalLaborCostBatch / divisor;
      unitTotalCost = totalCostBatch / divisor;
    }
  } else {
    const kgOutput = finalOutputWeight > 0 ? finalOutputWeight / 1000 : 0;
    if (kgOutput > 0) {
      unitMaterialCost = totalMaterialCostBatch / kgOutput;
      unitLaborCost = totalLaborCostBatch / kgOutput;
      unitTotalCost = totalCostBatch / kgOutput;
    }
  }

  return {
    isLegacy: false,
    isWip,
    isUnitBased,
    stages: stageResults,
    packagingBreakdown,
    packagingCost: roundMoney(packagingCost),
    totalMaterialCostBatch: roundMoney(totalMaterialCostBatch),
    totalLaborCostBatch: roundMoney(totalLaborCostBatch),
    laborAllocationMode: effectiveLaborMode,
    productLaborRate,
    totalPersonMinutes,
    totalCostBatch: roundMoney(totalCostBatch),
    finalOutputWeight,
    finalOutputQty,
    unitMaterialCost: roundMoney(unitMaterialCost),
    unitLaborCost: roundMoney(unitLaborCost),
    unitTotalCost: roundMoney(unitTotalCost),
    totalNaturalLossWeight,
    totalScrapWeight,
    totalScrapQty,
    warnings,
  };
}

/**
 * Keeps the legacy flat `ingredients` array synchronized with multi-stage `stages` + `packagingItems`
 * so legacy tables, reports, and Excel BOM exports always stay accurate.
 */
export function syncFlatIngredientsFromStages(
  stages: ReadonlyArray<ProductFormulaStage>,
  packagingItems: ReadonlyArray<ProductFormulaItem> = []
): ProductFormulaItem[] {
  const merged = new Map<string, ProductFormulaItem>();

  const pushItem = (item: ProductFormulaItem, forceExclude = false) => {
    const keyId = String(item.rawMaterialId || '').trim();
    const qty = safeNum(item.quantity);
    if (!keyId || qty <= 0) return;
    const excluded = forceExclude || Boolean(item.excludeFromBatchWeight);
    const basisPart = item.linkedPriceBasis || '';
    const stagePart = item.linkedSourceStageId || '';
    const sortedEx =
      item.excludedLinkedKeys && item.excludedLinkedKeys.length > 0
        ? [...item.excludedLinkedKeys].sort()
        : undefined;
    const exKeysPart = sortedEx ? sortedEx.join(',') : '';
    const mapKey = `${normalizeAccountingCode(keyId) || keyId}::${excluded ? 'ex' : 'wt'}::${basisPart}::${stagePart}::${exKeysPart}`;
    const existing = merged.get(mapKey);
    if (existing) {
      existing.quantity = Number((existing.quantity + qty).toFixed(6));
    } else {
      merged.set(mapKey, {
        rawMaterialId: keyId,
        quantity: Number(qty.toFixed(6)),
        ...(excluded ? { excludeFromBatchWeight: true } : {}),
        ...(item.linkedPriceBasis ? { linkedPriceBasis: item.linkedPriceBasis } : {}),
        ...(item.linkedSourceStageId ? { linkedSourceStageId: item.linkedSourceStageId } : {}),
        ...(sortedEx ? { excludedLinkedKeys: sortedEx } : {}),
      });
    }
  };

  for (const st of stages) {
    for (const ing of st.ingredients || []) {
      pushItem(ing, false);
    }
  }
  for (const pkg of packagingItems) {
    pushItem(pkg, true);
  }

  return Array.from(merged.values());
}

// ================= CYCLE DETECTION & COPY / FLATTEN WIP =================

function findActiveFormulaForProduct(
  product: Product,
  formulas: ReadonlyArray<ProductFormula>,
  periodId: string
): ProductFormula | undefined {
  const periodFormulas = formulas.filter(
    (f) => f.periodId === periodId && doesFormulaMatchProduct(f.productId, product)
  );
  if (periodFormulas.length === 0) return undefined;
  return periodFormulas.find((f) => f.isActive) || periodFormulas[0];
}

function getReferencedWipEntriesFromFormula(
  formula: ProductFormula
): Array<{ rawMaterialId: string; isLinkedProduct: boolean }> {
  const entries = new Map<string, boolean>();
  const addItems = (list?: ReadonlyArray<ProductFormulaItem>) => {
    if (!list) return;
    for (const item of list) {
      const k = String(item?.rawMaterialId || '').trim();
      if (!k) continue;
      const linked = isLinkedFormulaItem(item);
      entries.set(k, Boolean(entries.get(k) || linked));
    }
  };
  if (hasMultiStageConfig(formula)) {
    for (const st of formula.stages || []) {
      addItems(st.ingredients);
    }
  } else {
    addItems(formula.ingredients);
  }
  return Array.from(entries.entries()).map(([rawMaterialId, isLinkedProduct]) => ({
    rawMaterialId,
    isLinkedProduct,
  }));
}

/**
 * Checks if adding `candidateWipProductIdOrKey` as a LIVE linked ingredient inside `targetProductId`
 * would create a circular WIP dependency (e.g. A -> B -> A or A -> A).
 */
export function detectWipCycle(
  targetProductId: string,
  candidateWipKey: string,
  formulas: ReadonlyArray<ProductFormula>,
  products: ReadonlyArray<Product>,
  periodId: string
): { hasCycle: boolean; cyclePath: string[] } {
  const periodProducts = products.filter((p) => p.periodId === periodId);
  const targetProduct = periodProducts.find(
    (p) => p.id === targetProductId || doesFormulaMatchProduct(targetProductId, p)
  );
  if (!targetProduct) {
    return { hasCycle: false, cyclePath: [] };
  }

  const candidateWip = resolveFormulaMaterial(candidateWipKey, [], periodProducts, {
    allowAnyProduct: true,
  }).wip;
  if (!candidateWip) {
    // Also check if candidateWipKey literally matches target product
    if (
      candidateWipKey === targetProduct.id ||
      doesFormulaMatchProduct(candidateWipKey, targetProduct)
    ) {
      return { hasCycle: true, cyclePath: [targetProduct.name, targetProduct.name] };
    }
    return { hasCycle: false, cyclePath: [] };
  }

  if (candidateWip.id === targetProduct.id) {
    return { hasCycle: true, cyclePath: [targetProduct.name, candidateWip.name] };
  }

  const visited = new Set<string>();
  const dfs = (current: Product, path: string[]): string[] | null => {
    if (current.id === targetProduct.id) {
      return [...path, current.name];
    }
    if (visited.has(current.id)) return null;
    visited.add(current.id);

    const activeF = findActiveFormulaForProduct(current, formulas, periodId);
    if (!activeF) return null;

    for (const refEntry of getReferencedWipEntriesFromFormula(activeF)) {
      const resolved = resolveFormulaMaterial(refEntry.rawMaterialId, [], periodProducts, {
        allowAnyProduct: true,
        preferProduct: refEntry.isLinkedProduct,
      }).wip;
      const refKey = refEntry.rawMaterialId;
      if (resolved) {
        const found = dfs(resolved, [...path, current.name]);
        if (found) return found;
      } else if (doesFormulaMatchProduct(refKey, targetProduct)) {
        return [...path, current.name, targetProduct.name];
      }
    }
    return null;
  };

  const foundPath = dfs(candidateWip, [targetProduct.name]);
  return {
    hasCycle: Boolean(foundPath),
    cyclePath: foundPath || [],
  };
}

export type CopyFormulaScope = 'full_formula' | 'single_stage';
export type CopyWipMode = 'link_live' | 'flatten_ingredients';

export interface CopyFromFormulaParams {
  sourceProduct: Product;
  sourceFormula?: ProductFormula;
  targetProductId: string;
  scope: CopyFormulaScope;
  stageId?: string;
  scaleFactor?: number;
  targetWeightGrams?: number;
  wipMode: CopyWipMode;
  excludedItemKeys?: ReadonlyArray<string>; // Keys/indices to uncheck before adding (e.g. 'stageId::idx' or rawMaterialId)
  items: ReadonlyArray<Item>;
  products: ReadonlyArray<Product>;
  formulas: ReadonlyArray<ProductFormula>;
  conversions: ReadonlyArray<UnitConversion>;
  periodId: string;
}

export interface CopyFromFormulaResult {
  ok: boolean;
  error?: string;
  copiedItems: ProductFormulaItem[];
  copiedPackagingItems: ProductFormulaItem[];
  effectiveScaleFactor: number;
  sourceReferenceWeightGrams: number;
  copiedStageName?: string;
}

function getItemsTotalWeightGrams(
  list: ReadonlyArray<ProductFormulaItem>,
  items: ReadonlyArray<Item>,
  products: ReadonlyArray<Product>,
  conversions: ReadonlyArray<UnitConversion>
): number {
  return list.reduce(
    (sum, item) => sum + evaluateFormulaItem(item, items, products, conversions).weightGrams,
    0
  );
}

/**
 * Recursively flattens a WIP product's active formula into raw ingredients, scaled to `multiplier`.
 * Protected by `visited` set against malformed existing cycles.
 */
function flattenProductIngredients(
  product: Product,
  multiplier: number,
  items: ReadonlyArray<Item>,
  products: ReadonlyArray<Product>,
  formulas: ReadonlyArray<ProductFormula>,
  conversions: ReadonlyArray<UnitConversion>,
  periodId: string,
  visited: Set<string>
): ProductFormulaItem[] {
  if (visited.has(product.id)) return [];
  visited.add(product.id);

  const formula = findActiveFormulaForProduct(product, formulas, periodId);
  if (!formula) {
    visited.delete(product.id);
    return [];
  }

  const rawList: ProductFormulaItem[] = hasMultiStageConfig(formula)
    ? (formula.stages || []).flatMap((st) => st.ingredients || [])
    : formula.ingredients || [];

  const result: ProductFormulaItem[] = [];
  const periodProducts = products.filter((p) => p.periodId === periodId);

  for (const ing of rawList) {
    const qty = safeNum(ing.quantity) * multiplier;
    if (qty <= 0) continue;
    const resolved = resolveFormulaMaterial(ing.rawMaterialId, items, periodProducts);
    if (resolved.wip && !ing.excludeFromBatchWeight) {
      const wipFormula = findActiveFormulaForProduct(resolved.wip, formulas, periodId);
      if (wipFormula) {
        const wipStages = hasMultiStageConfig(wipFormula) ? wipFormula.stages || [] : [];
        const wipBaseOut =
          wipStages.length > 0 && safeNum(wipStages[wipStages.length - 1].outputWeight) > 0
            ? safeNum(wipStages[wipStages.length - 1].outputWeight)
            : wipStages.length > 0
              ? getItemsTotalWeightGrams(
                  wipStages.flatMap((s) => s.ingredients || []),
                  items,
                  periodProducts,
                  conversions
                )
              : safeNum(wipFormula.batchSpec?.outputWeight) > 0
                ? safeNum(wipFormula.batchSpec?.outputWeight)
                : getItemsTotalWeightGrams(wipFormula.ingredients || [], items, periodProducts, conversions);
        const isKg = normalizeUnitText(resolved.wip.unit) === 'کیلو' || normalizeUnitText(resolved.wip.unit) === 'کیلوگرم';
        const reqGrams = isKg ? qty : qty * (safeNum(resolved.wip.weight) || 1);
        const subMult = wipBaseOut > 0 ? reqGrams / wipBaseOut : 1;
        const expanded = flattenProductIngredients(
          resolved.wip,
          subMult,
          items,
          periodProducts,
          formulas,
          conversions,
          periodId,
          visited
        );
        if (expanded.length > 0) {
          result.push(...expanded);
          continue;
        }
      }
    }
    result.push({
      rawMaterialId: ing.rawMaterialId,
      quantity: Number(qty.toFixed(4)),
      ...(ing.excludeFromBatchWeight ? { excludeFromBatchWeight: true } : {}),
    });
  }

  visited.delete(product.id);
  return result;
}

/**
 * Copies a full formula or a single stage from another product, with optional scaling,
 * item exclusion checklist, live WIP linking (with cycle prevention), or WIP flattening.
 */
export function buildCopiedIngredientsFromSource(
  params: CopyFromFormulaParams
): CopyFromFormulaResult {
  const {
    sourceProduct,
    targetProductId,
    scope,
    stageId,
    scaleFactor,
    targetWeightGrams,
    wipMode,
    excludedItemKeys = [],
    items,
    products,
    formulas,
    conversions,
    periodId,
  } = params;

  const periodProducts = products.filter((p) => p.periodId === periodId);
  const formula =
    params.sourceFormula || findActiveFormulaForProduct(sourceProduct, formulas, periodId);
  const excludedSet = new Set(excludedItemKeys);

  const isSourceMulti = hasMultiStageConfig(formula);
  let sourceStageName: string | undefined;
  let candidateItems: Array<{ key: string; item: ProductFormulaItem }> = [];
  let sourceRefWeight = 0;

  if (formula) {
    if (scope === 'single_stage' && isSourceMulti) {
      const matchedStage = (formula.stages || []).find((s) => s.id === stageId);
      if (!matchedStage) {
        return {
          ok: false,
          error: 'مرحله انتخاب‌شده در فرمول مبدأ یافت نشد.',
          copiedItems: [],
          copiedPackagingItems: [],
          effectiveScaleFactor: 1,
          sourceReferenceWeightGrams: 0,
        };
      }
      sourceStageName = matchedStage.name;
      candidateItems = (matchedStage.ingredients || []).map((item, idx) => ({
        key: `${matchedStage.id}::${idx}`,
        item,
      }));
      const stageOwnWeight = getItemsTotalWeightGrams(
        matchedStage.ingredients || [],
        items,
        periodProducts,
        conversions
      );
      sourceRefWeight =
        stageOwnWeight > 0 ? stageOwnWeight : safeNum(matchedStage.outputWeight);
    } else if (isSourceMulti) {
      const stages = formula.stages || [];
      stages.forEach((st) => {
        if (excludedSet.has(`stage::${st.id}`)) return;
        (st.ingredients || []).forEach((item, idx) => {
          candidateItems.push({ key: `${st.id}::${idx}`, item });
        });
      });
      const lastStage = stages[stages.length - 1];
      sourceRefWeight =
        lastStage && safeNum(lastStage.outputWeight) > 0
          ? safeNum(lastStage.outputWeight)
          : getItemsTotalWeightGrams(
              candidateItems.map((c) => c.item),
              items,
              periodProducts,
              conversions
            );
    } else {
      candidateItems = (formula.ingredients || []).map((item, idx) => ({
        key: `flat::${idx}`,
        item,
      }));
      sourceRefWeight =
        safeNum(formula.batchSpec?.outputWeight) > 0
          ? safeNum(formula.batchSpec?.outputWeight)
          : getItemsTotalWeightGrams(formula.ingredients || [], items, periodProducts, conversions);
    }
  }

  // Determine effective scale factor
  let effectiveScaleFactor = safeNum(scaleFactor) > 0 ? safeNum(scaleFactor) : 1;
  if (safeNum(targetWeightGrams) > 0) {
    if (sourceProduct.isWip && wipMode === 'link_live') {
      const isKg = normalizeUnitText(sourceProduct.unit) === 'کیلو' || normalizeUnitText(sourceProduct.unit) === 'کیلوگرم';
      const wipFormulaKey = getProductFormulaKey(sourceProduct);
      const cycle = detectWipCycle(targetProductId, wipFormulaKey, formulas, periodProducts, periodId);
      if (cycle.hasCycle) {
        return {
          ok: false,
          error: `حلقه وابستگی مجاز نیست: ${cycle.cyclePath.join(' ← ')}`,
          copiedItems: [],
          copiedPackagingItems: [],
          effectiveScaleFactor: 1,
          sourceReferenceWeightGrams: sourceRefWeight,
        };
      }
      const qty = isKg
        ? safeNum(targetWeightGrams)
        : safeNum(sourceProduct.weight) > 0
          ? safeNum(targetWeightGrams) / safeNum(sourceProduct.weight)
          : safeNum(targetWeightGrams);
      return {
        ok: true,
        copiedItems: [{ rawMaterialId: wipFormulaKey, quantity: Number(qty.toFixed(4)) }],
        copiedPackagingItems: [],
        effectiveScaleFactor: sourceRefWeight > 0 ? safeNum(targetWeightGrams) / sourceRefWeight : 1,
        sourceReferenceWeightGrams: sourceRefWeight,
      };
    }
    if (sourceRefWeight > 0) {
      effectiveScaleFactor = safeNum(targetWeightGrams) / sourceRefWeight;
    }
  }

  // Live link mode for WIP source (when scaling by multiplier)
  if (sourceProduct.isWip && wipMode === 'link_live' && scope === 'full_formula') {
    const wipFormulaKey = getProductFormulaKey(sourceProduct);
    const cycle = detectWipCycle(targetProductId, wipFormulaKey, formulas, periodProducts, periodId);
    if (cycle.hasCycle) {
      return {
        ok: false,
        error: `حلقه وابستگی مجاز نیست: ${cycle.cyclePath.join(' ← ')}`,
        copiedItems: [],
        copiedPackagingItems: [],
        effectiveScaleFactor,
        sourceReferenceWeightGrams: sourceRefWeight,
      };
    }
    const isKg = normalizeUnitText(sourceProduct.unit) === 'کیلو' || normalizeUnitText(sourceProduct.unit) === 'کیلوگرم';
    const baseQty = sourceRefWeight > 0 && isKg ? sourceRefWeight : isKg ? 1000 : 1;
    return {
      ok: true,
      copiedItems: [
        {
          rawMaterialId: wipFormulaKey,
          quantity: Number((baseQty * effectiveScaleFactor).toFixed(4)),
        },
      ],
      copiedPackagingItems: [],
      effectiveScaleFactor,
      sourceReferenceWeightGrams: sourceRefWeight,
    };
  }

  // Copy/flatten selected items (checking exclusions + cycle check on live linked nested WIPs)
  const copiedItems: ProductFormulaItem[] = [];
  for (const entry of candidateItems) {
    if (excludedSet.has(entry.key) || excludedSet.has(entry.item.rawMaterialId)) continue;
    const scaledQty = safeNum(entry.item.quantity) * effectiveScaleFactor;
    if (scaledQty <= 0) continue;

    const resolvedWip = resolveFormulaMaterial(entry.item.rawMaterialId, items, periodProducts).wip;
    if (resolvedWip && !entry.item.excludeFromBatchWeight) {
      if (wipMode === 'flatten_ingredients') {
        const wipFormula = findActiveFormulaForProduct(resolvedWip, formulas, periodId);
        if (wipFormula) {
          const wipOut = hasMultiStageConfig(wipFormula)
            ? safeNum(wipFormula.stages![wipFormula.stages!.length - 1].outputWeight) ||
              getItemsTotalWeightGrams(
                wipFormula.stages!.flatMap((s) => s.ingredients || []),
                items,
                periodProducts,
                conversions
              )
            : safeNum(wipFormula.batchSpec?.outputWeight) ||
              getItemsTotalWeightGrams(wipFormula.ingredients || [], items, periodProducts, conversions);
          const isKg = normalizeUnitText(resolvedWip.unit) === 'کیلو' || normalizeUnitText(resolvedWip.unit) === 'کیلوگرم';
          const reqGrams = isKg ? scaledQty : scaledQty * (safeNum(resolvedWip.weight) || 1);
          const subMult = wipOut > 0 ? reqGrams / wipOut : 1;
          const expanded = flattenProductIngredients(
            resolvedWip,
            subMult,
            items,
            periodProducts,
            formulas,
            conversions,
            periodId,
            new Set([sourceProduct.id])
          );
          if (expanded.length > 0) {
            copiedItems.push(...expanded);
            continue;
          }
        }
      } else {
        // link_live: strictly verify no cycle A -> B -> A
        const cycle = detectWipCycle(
          targetProductId,
          entry.item.rawMaterialId,
          formulas,
          periodProducts,
          periodId
        );
        if (cycle.hasCycle) {
          return {
            ok: false,
            error: `حلقه وابستگی مجاز نیست: ${cycle.cyclePath.join(' ← ')}`,
            copiedItems: [],
            copiedPackagingItems: [],
            effectiveScaleFactor,
            sourceReferenceWeightGrams: sourceRefWeight,
          };
        }
      }
    }

    copiedItems.push({
      rawMaterialId: entry.item.rawMaterialId,
      quantity: Number(scaledQty.toFixed(4)),
      ...(entry.item.excludeFromBatchWeight ? { excludeFromBatchWeight: true } : {}),
    });
  }

  // Merge duplicates cleanly (rawMaterialId + excludeFromBatchWeight)
  const merged = new Map<string, ProductFormulaItem>();
  for (const it of copiedItems) {
    const k = `${normalizeAccountingCode(it.rawMaterialId) || it.rawMaterialId}::${it.excludeFromBatchWeight ? 'ex' : 'wt'}`;
    const existing = merged.get(k);
    if (existing) {
      existing.quantity = Number((existing.quantity + it.quantity).toFixed(4));
    } else {
      merged.set(k, { ...it });
    }
  }

  const copiedPackagingItems: ProductFormulaItem[] =
    scope === 'full_formula' && formula?.packagingItems
      ? formula.packagingItems
          .filter((p) => !excludedSet.has(p.rawMaterialId))
          .map((p) => ({
            rawMaterialId: p.rawMaterialId,
            quantity: Number((safeNum(p.quantity) * effectiveScaleFactor).toFixed(4)),
            excludeFromBatchWeight: true,
          }))
          .filter((p) => p.quantity > 0)
      : [];

  return {
    ok: true,
    copiedItems: Array.from(merged.values()),
    copiedPackagingItems,
    effectiveScaleFactor,
    sourceReferenceWeightGrams: sourceRefWeight,
    copiedStageName: sourceStageName,
  };
}

// ================= TOPOLOGICAL SORT FOR ARBITRARY WIP DEPTH & CYCLE DETECTION =================

export interface WipCycleWarning {
  productIds: string[];
  productNames: string[];
  message: string;
}

export interface WipTopologicalOrderResult {
  /** Products ordered so every WIP dependency is evaluated BEFORE any product consuming it. */
  orderedProducts: Product[];
  /** Product IDs involved in circular WIP references (stopped cleanly without hanging). */
  cycleProductIds: Set<string>;
  /** Human-readable Persian warnings naming the products in each detected cycle. */
  cycleWarnings: WipCycleWarning[];
}

/**
 * Replaces fixed-pass WIP iteration with exact Topological Sort (DFS post-order).
 * Handles arbitrarily deep chains (depth > 3) in a single pass and detects cycles (A -> B -> A).
 */
export function resolveWipTopologicalOrder(
  products: ReadonlyArray<Product>,
  getRecipe: (productId: string) => ProductFormula | undefined,
  resolveWipByKey: (rawMaterialId: string, meta?: { isLinkedProduct: boolean }) => Product | undefined
): WipTopologicalOrderResult {
  const productById = new Map<string, Product>();
  products.forEach((p) => productById.set(p.id, p));

  const depsByProductId = new Map<string, string[]>();
  for (const p of products) {
    const recipe = getRecipe(p.id);
    if (!recipe) {
      depsByProductId.set(p.id, []);
      continue;
    }
    const entries = getReferencedWipEntriesFromFormula(recipe);
    const depIds = new Set<string>();
    for (const entry of entries) {
      const wip = resolveWipByKey(entry.rawMaterialId, { isLinkedProduct: entry.isLinkedProduct });
      if (wip && productById.has(wip.id)) {
        depIds.add(wip.id);
      }
    }
    depsByProductId.set(p.id, Array.from(depIds));
  }

  // 0 = unvisited, 1 = visiting (on stack), 2 = visited
  const state = new Map<string, 0 | 1 | 2>();
  const orderedProducts: Product[] = [];
  const cycleProductIds = new Set<string>();
  const cycleWarnings: WipCycleWarning[] = [];
  const seenCycleSignatures = new Set<string>();
  const stack: string[] = [];

  const visit = (prodId: string) => {
    const st = state.get(prodId) || 0;
    if (st === 2) return;
    if (st === 1) {
      const cycleStartIdx = stack.indexOf(prodId);
      const rawCycleIds = cycleStartIdx >= 0 ? stack.slice(cycleStartIdx) : [prodId];
      const canonicalSig = [...rawCycleIds].sort().join('|');
      rawCycleIds.forEach((cid) => cycleProductIds.add(cid));
      if (!seenCycleSignatures.has(canonicalSig)) {
        seenCycleSignatures.add(canonicalSig);
        const names = [...rawCycleIds, prodId].map((cid) => productById.get(cid)?.name || cid);
        cycleWarnings.push({
          productIds: rawCycleIds,
          productNames: names,
          message: `حلقه ارجاعی در نیمه‌ساخته‌ها شناسایی و متوقف شد: ${names.join(' ← ')}`,
        });
      }
      return;
    }

    state.set(prodId, 1);
    stack.push(prodId);
    const deps = depsByProductId.get(prodId) || [];
    for (const depId of deps) {
      visit(depId);
    }
    stack.pop();
    state.set(prodId, 2);
    const prod = productById.get(prodId);
    if (prod) orderedProducts.push(prod);
  };

  for (const p of products) {
    if ((state.get(p.id) || 0) === 0) {
      visit(p.id);
    }
  }

  return {
    orderedProducts,
    cycleProductIds,
    cycleWarnings,
  };
}

// ================= LEGACY BATCHSPEC DIRECT MATERIAL SCALING =================

export interface LegacyBatchSpecResolution {
  /** Ingredients to price (raw batch quantities when batchSpec applies, or recipe.ingredients). */
  ingredients: ProductFormulaItem[];
  /** Factor multiplying each item's base cost (targetWeight / outputWeight). */
  scaleFactor: number;
  /** Additional wastage multiplier for weight-bearing items (1 + wastagePercent / 100). */
  wastageMultiplier: number;
  /** True when cost is computed directly from recipe.batchSpec (prevents double-scaling). */
  usedBatchSpec: boolean;
}

/**
 * Resolves exact effective ingredients & baking-loss multipliers for legacy formulas WITHOUT `stages`.
 * When `batchSpec` defines valid `outputWeight` or `wastagePercent`, computes directly from
 * `batchSpec.ingredients` (immutable raw batch inputs) so updating `batchSpec` always updates COGS
 * accurately WITHOUT double-scaling already-applied `recipe.ingredients`.
 */
export function resolveEffectiveLegacyIngredients(
  recipe: ProductFormula,
  product: Product,
  getWeightContributionGrams: (item: ProductFormulaItem) => number
): LegacyBatchSpecResolution {
  const bs = recipe.batchSpec;
  const hasValidOutputWeight = Boolean(bs && Number.isFinite(Number(bs.outputWeight)) && Number(bs.outputWeight) > 0);
  const hasValidWastage = Boolean(bs && Number.isFinite(Number(bs.wastagePercent)) && Number(bs.wastagePercent) > 0);

  if (bs && Array.isArray(bs.ingredients) && bs.ingredients.length > 0 && (hasValidOutputWeight || hasValidWastage)) {
    const totalBatchWeightGrams = bs.ingredients.reduce(
      (sum, item) => sum + safeNum(getWeightContributionGrams(item)),
      0
    );
    const targetW =
      Number.isFinite(Number(bs.targetWeight)) && Number(bs.targetWeight) > 0
        ? Number(bs.targetWeight)
        : normalizeUnitText(product.unit) === 'کیلو' || normalizeUnitText(product.unit) === 'کیلوگرم'
          ? 1000
          : Number(product.weight) > 0
            ? Number(product.weight)
            : 1000;
    const batchOutW = hasValidOutputWeight
      ? Number(bs.outputWeight)
      : totalBatchWeightGrams > 0
        ? totalBatchWeightGrams
        : targetW;
    const wastageP = hasValidWastage ? Math.max(0, Number(bs.wastagePercent)) : 0;
    const outputAlreadyReflectsLoss =
      hasValidOutputWeight && totalBatchWeightGrams > 0 && Number(bs.outputWeight) < totalBatchWeightGrams;
    const wastageMultiplier = outputAlreadyReflectsLoss ? 1 : 1 + wastageP / 100;
    return {
      ingredients: bs.ingredients,
      scaleFactor: batchOutW > 0 ? targetW / batchOutW : 1,
      wastageMultiplier,
      usedBatchSpec: true,
    };
  }

  return {
    ingredients: recipe.ingredients || [],
    scaleFactor: 1,
    wastageMultiplier: 1,
    usedBatchSpec: false,
  };
}

// ================= SHARE-PERCENT PAYROLL PARTITIONING =================

export interface PayrollAllocationSplit {
  /** Direct allocations mapped to canonical non-shared department IDs. */
  directShares: Array<{ departmentId: string; wage: number; hours: number; ratio: number }>;
  /** Remaining or explicitly shared wage & hours going to the shared pool. */
  sharedWage: number;
  sharedHours: number;
  sharedRatio: number;
}

/**
 * Splits a single payroll item's cost and worked hours across ALL active
 * `PersonnelAllocation` rows for that employee in the active period.
 * - Uses explicit `sharePercent` when present.
 * - Splits equally when all rows for the employee lack a positive `sharePercent`.
 * - Normalizes sums > 100% so no payroll Rial is invented, and sends unassigned
 *   remainders (< 100%) to the shared pool so no payroll Rial is lost.
 */
export function partitionPayrollByShareAllocations(params: {
  allocations: PersonnelAllocation[];
  totalWage: number;
  empHours: number;
  validDepartmentIds: Set<string>;
  isSharedDeptId: (id?: string) => boolean;
  resolveCanonicalCategoryId: (id?: string) => string;
}): PayrollAllocationSplit {
  const {
    allocations,
    totalWage,
    empHours,
    validDepartmentIds,
    isSharedDeptId,
    resolveCanonicalCategoryId,
  } = params;

  const safeWage = safeNum(totalWage);
  const safeHours = safeNum(empHours);

  if (!allocations || allocations.length === 0) {
    return {
      directShares: [],
      sharedWage: safeWage,
      sharedHours: safeHours,
      sharedRatio: 1,
    };
  }

  const allMissingShare = allocations.every((row) => !(Number(row.sharePercent) > 0));
  const rawPcts = allocations.map((a) => {
    const pct = allMissingShare && allocations.length > 1 ? 100 / allocations.length : getEffectiveSharePercent(a);
    return Math.max(0, Math.min(100, safeNum(pct)));
  });

  const sumPct = rawPcts.reduce((s, v) => s + v, 0);
  if (sumPct <= 0) {
    return {
      directShares: [],
      sharedWage: safeWage,
      sharedHours: safeHours,
      sharedRatio: 1,
    };
  }

  const divisor = sumPct > 100 ? sumPct : 100;
  const directByDept = new Map<string, number>();
  let sharedRatio = 0;

  allocations.forEach((alloc, idx) => {
    const ratio = rawPcts[idx] / divisor;
    if (ratio <= 0) return;
    if (!alloc.departmentCategoryId || isSharedDeptId(alloc.departmentCategoryId)) {
      sharedRatio += ratio;
      return;
    }
    const canon = resolveCanonicalCategoryId(alloc.departmentCategoryId);
    if (validDepartmentIds.has(canon)) {
      directByDept.set(canon, (directByDept.get(canon) || 0) + ratio);
    } else {
      sharedRatio += ratio;
    }
  });

  if (sumPct < 100) {
    sharedRatio += (100 - sumPct) / 100;
  }

  const directShares = Array.from(directByDept.entries()).map(([departmentId, ratio]) => ({
    departmentId,
    ratio,
    wage: safeWage * ratio,
    hours: safeHours * ratio,
  }));

  return {
    directShares,
    sharedWage: safeWage * sharedRatio,
    sharedHours: safeHours * sharedRatio,
    sharedRatio,
  };
}

// ================= BATCHSPEC VS TARGET-WEIGHT FORMULA SCALING =================

export interface BatchAndTargetFormulaData {
  /** Unscaled real batch quantities saved into `batchSpec.ingredients`. */
  rawBatchIngredients: ProductFormulaItem[];
  /** Quantities scaled to `targetWeight` (weighted) or `1` unit (unit-based), saved into `formula.ingredients`. */
  scaledFormulaIngredients: ProductFormulaItem[];
  /** Scale multiplier applied to raw batch quantities for `formula.ingredients`. */
  scaleFactor: number;
  /** Target weight (grams) stored in `batchSpec.targetWeight`. */
  effectiveTargetWeight: number | undefined;
  /** Final healthy batch output weight (grams) stored in `batchSpec.outputWeight`. */
  finalOutputWeight: number | undefined;
  /** Computed total loss percent across input weight -> final healthy output weight. */
  computedWastagePercent: number;
  /** Indicates missing output basis needed for exact target-weight scaling. */
  missingBasis: 'outputWeight' | 'outputQty' | null;
}

const roundFormulaQty = (val: number): number => Math.round(safeNum(val) * 10000) / 10000;

/**
 * Separates raw real batch quantities (`batchSpec.ingredients` & `stages`) from
 * target-normalized BOM quantities (`formula.ingredients`) so that:
 * - Weighted products (`کیلو`): `formula.ingredients` is scaled to `targetWeight` (default 1000 g).
 * - Unit-based products (`عدد`): `formula.ingredients` is scaled to 1 unit (`1 / finalOutputQty`).
 * - Packaging items remain marked `excludeFromBatchWeight: true`.
 */
export function buildBatchAndTargetFormulaData(params: {
  stages: ProductFormulaStage[];
  packagingItems: ProductFormulaItem[];
  isUnitBased: boolean;
  targetWeightInput?: number;
  productWeight?: number;
  totalAddedIngredientWeight: number;
  finalOutputWeight: number;
  finalOutputQty: number;
}): BatchAndTargetFormulaData {
  const {
    stages,
    packagingItems,
    isUnitBased,
    targetWeightInput,
    productWeight,
    totalAddedIngredientWeight,
    finalOutputWeight,
    finalOutputQty,
  } = params;

  const rawBatchIngredients = syncFlatIngredientsFromStages(stages, packagingItems);
  const safeOutW = safeNum(finalOutputWeight);
  const safeOutQ = safeNum(finalOutputQty);
  const safeInW = safeNum(totalAddedIngredientWeight);

  let scaleFactor = 1;
  let effectiveTargetWeight: number | undefined;
  let missingBasis: 'outputWeight' | 'outputQty' | null = null;

  if (isUnitBased) {
    const fallbackUnitWeight =
      safeNum(productWeight) > 0
        ? safeNum(productWeight)
        : safeNum(targetWeightInput) > 0
          ? safeNum(targetWeightInput)
          : 0;
    const effectiveOutQty =
      safeOutQ > 0
        ? safeOutQ
        : safeOutW > 0 && fallbackUnitWeight > 0
          ? safeOutW / fallbackUnitWeight
          : 0;
    if (effectiveOutQty > 0) {
      scaleFactor = 1 / effectiveOutQty;
      effectiveTargetWeight =
        safeOutW > 0
          ? Math.round((safeOutW / effectiveOutQty) * 100) / 100
          : fallbackUnitWeight > 0
            ? fallbackUnitWeight
            : undefined;
    } else {
      missingBasis = 'outputQty';
      effectiveTargetWeight = fallbackUnitWeight > 0 ? fallbackUnitWeight : undefined;
    }
  } else {
    const tWeight = safeNum(targetWeightInput) > 0 ? safeNum(targetWeightInput) : 1000;
    effectiveTargetWeight = tWeight;
    if (safeOutW > 0) {
      scaleFactor = tWeight / safeOutW;
    } else {
      missingBasis = 'outputWeight';
    }
  }

  const scaledFormulaIngredients = rawBatchIngredients.map((item) => ({
    ...item,
    quantity: roundFormulaQty(safeNum(item.quantity) * scaleFactor),
    ...(item.excludeFromBatchWeight ? { excludeFromBatchWeight: true } : {}),
  }));

  const computedWastagePercent =
    safeInW > 0 && safeOutW > 0 && safeOutW < safeInW
      ? Math.round(((safeInW - safeOutW) / safeInW) * 10000) / 100
      : 0;

  return {
    rawBatchIngredients,
    scaledFormulaIngredients,
    scaleFactor,
    effectiveTargetWeight,
    finalOutputWeight: safeOutW > 0 ? safeOutW : undefined,
    computedWastagePercent,
    missingBasis,
  };
}

// ================= BATCH TAB CONVERSION MATH (NO DOUBLE-COUNTING) =================

export interface BatchConversionParams {
  hasExplicitOutputWeight: boolean;
  effectiveBatchBaseW: number;
  /** Factor for "تبدیل بدون افت" column: ALWAYS targetWeight / totalBatchWeight. */
  noLossScaleFactor: number;
  /** Factor for "نهایی با افت • مبنای انتقال" column & transfer. */
  finalScaleFactor: number;
  /** Multiplier applied only to weight-bearing items when outputWeight is NOT explicitly provided. */
  wastageMultiplierForWeightItems: number;
  /** Displayed wastage percentage (derived from outputWeight vs totalBatchWeight when explicit). */
  displayWastagePercent: number;
}

/**
 * Pure helper shared by the Batch Production table and `handleApplyBatchToFormula`:
 * - "تبدیل بدون افت" ALWAYS uses raw `totalBatchWeight` (`targetW / totalBatchWeight`).
 * - When explicit `batchOutputWeight > 0` is entered, final values use `targetW / batchOutputWeight`
 *   for ALL items (including `excludeFromBatchWeight: true`) and NEVER multiply by `(1 + wastageP / 100)`
 *   again. Display wastage percent is automatically derived from `(totalBatchWeight - batchOutputWeight) / totalBatchWeight`.
 * - Only when `batchOutputWeight` is empty (auto mode), `(1 + manualWastageP / 100)` is applied to weight-bearing items.
 */
export function computeBatchConversionParams(params: {
  totalBatchWeight: number;
  batchOutputWeight?: number | '';
  batchWastagePercent?: number | '';
  targetWeight: number;
}): BatchConversionParams {
  const safeTotalW = safeNum(params.totalBatchWeight);
  const safeTargetW = safeNum(params.targetWeight) > 0 ? safeNum(params.targetWeight) : 1000;
  const hasExplicitOutputWeight =
    typeof params.batchOutputWeight === 'number' &&
    Number.isFinite(params.batchOutputWeight) &&
    params.batchOutputWeight > 0;
  const manualWastageP =
    typeof params.batchWastagePercent === 'number' &&
    Number.isFinite(params.batchWastagePercent) &&
    params.batchWastagePercent > 0
      ? params.batchWastagePercent
      : 0;

  if (hasExplicitOutputWeight) {
    const outW = Number(params.batchOutputWeight);
    const derivedLossPct =
      safeTotalW > 0 && outW < safeTotalW
        ? Math.round(((safeTotalW - outW) / safeTotalW) * 1000) / 10
        : 0;
    return {
      hasExplicitOutputWeight: true,
      effectiveBatchBaseW: outW,
      noLossScaleFactor: safeTotalW > 0 ? safeTargetW / safeTotalW : safeTargetW / outW,
      finalScaleFactor: safeTargetW / outW,
      wastageMultiplierForWeightItems: 1,
      displayWastagePercent: derivedLossPct,
    };
  }

  const effectiveBase = safeTotalW > 0 ? safeTotalW : safeTargetW;
  const autoScale = safeTotalW > 0 ? safeTargetW / safeTotalW : 0;
  return {
    hasExplicitOutputWeight: false,
    effectiveBatchBaseW: effectiveBase,
    noLossScaleFactor: autoScale,
    finalScaleFactor: autoScale,
    wastageMultiplierForWeightItems: 1 + manualWastageP / 100,
    displayWastagePercent: manualWastageP,
  };
}


