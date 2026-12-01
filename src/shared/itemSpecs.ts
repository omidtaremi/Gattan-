/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared domain constants, automatic unit-conversion math, COGS resolution,
 * and Excel parsing helpers for extended Inventory Item specifications.
 */

import type {
  Item,
  ItemRecipeConsumptionUnit,
  ItemShelfLifePreset,
  ItemStorageType,
  UnitConversion,
  UnitOfMeasurement,
} from '../types';

export const ITEM_STORAGE_OPTIONS: Array<{ value: ItemStorageType; label: string }> = [
  { value: '', label: 'تعیین نشده' },
  { value: 'خشک', label: 'خشک' },
  { value: 'یخچالی', label: 'یخچالی' },
  { value: 'فریزری', label: 'فریزری' },
];

export const ITEM_SHELF_LIFE_OPTIONS: Array<{
  value: ItemShelfLifePreset;
  label: string;
  days?: number;
}> = [
  { value: '', label: 'تعیین نشده' },
  { value: '1d', label: '۱ روز (مصرف روزانه)', days: 1 },
  { value: '3d', label: '۲ تا ۳ روز', days: 3 },
  { value: '7d', label: '۱ هفته (۷ روز)', days: 7 },
  { value: '14d', label: '۲ هفته (۱۴ روز)', days: 14 },
  { value: '30d', label: '۱ ماه (۳۰ روز)', days: 30 },
  { value: '90d', label: '۳ ماه (۹۰ روز)', days: 90 },
  { value: '180d', label: '۶ ماه (۱۸۰ روز)', days: 180 },
  { value: '365d', label: '۱ سال (۳۶۵ روز)', days: 365 },
  { value: 'over_365d', label: 'بیش از ۱ سال', days: 540 },
  { value: 'custom', label: 'عدد دلخواه (بر حسب روز)' },
];

export const ITEM_RECIPE_UNIT_OPTIONS: ItemRecipeConsumptionUnit[] = [
  'کیلو',
  'گرم',
  'لیتر',
  'عدد',
];

export const ITEM_ALLERGEN_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'gluten', label: 'گلوتن (گندم و غلات)' },
  { id: 'dairy', label: 'لبنیات (شیر، کره، خامه)' },
  { id: 'eggs', label: 'تخم‌مرغ' },
  { id: 'tree_nuts', label: 'آجیل و مغزها (پسته، بادام، فندق، گردو)' },
  { id: 'peanuts', label: 'بادام‌زمینی' },
  { id: 'sesame', label: 'کنجد و ارده' },
  { id: 'soy', label: 'سویا و لسیتین' },
  { id: 'cocoa', label: 'شکلات / کاکائو' },
  { id: 'honey', label: 'عسل' },
];

export const DEFAULT_PURCHASE_UNITS: Array<{
  name: string;
  symbol: string;
  description: string;
}> = [
  { name: 'کارتن', symbol: 'ctn', description: 'واحد خرید کارتنی / بسته‌بندی مادر' },
  { name: 'گونی', symbol: 'sack', description: 'واحد خرید گونی و کیسه (آرد، شکر و ...)' },
  { name: 'بسته', symbol: 'pack', description: 'واحد خرید بسته‌ای / پک' },
  { name: 'سطل', symbol: 'bucket', description: 'واحد خرید سطلی (روغن، کرمفیل، مارمالاد و ...)' },
  { name: 'حلب', symbol: 'tin', description: 'واحد خرید حلبی (روغن قنادی و ...)' },
  { name: 'بطری', symbol: 'btl', description: 'واحد خرید بطری (شیر، اسانس، شربت و ...)' },
  { name: 'شانه', symbol: 'tray', description: 'واحد خرید شانه‌ای (تخم‌مرغ و ...)' },
  { name: 'باکس', symbol: 'box', description: 'واحد خرید باکس / جعبه عمده' },
  { name: 'رول', symbol: 'roll', description: 'واحد خرید رولی (سلفون، فویل، کاغذ روغنی)' },
];

export const DEFAULT_PACKAGE_TYPES: Array<{
  name: string;
  symbol: string;
  description: string;
}> = [
  { name: 'کارتن', symbol: 'ctn', description: 'بسته‌بندی کارتنی استاندارد انبار' },
  { name: 'گونی', symbol: 'sack', description: 'بسته‌بندی گونی (آرد، شکر، حبوبات و ...)' },
  { name: 'سطل', symbol: 'bucket', description: 'بسته‌بندی سطلی (روغن، کرمفیل، مارمالاد و ...)' },
  { name: 'حلب', symbol: 'tin', description: 'بسته‌بندی حلبی فلزی (روغن قنادی و ...)' },
  { name: 'جعبه', symbol: 'box', description: 'جعبه مقوایی یا پلاستیکی' },
  { name: 'بسته', symbol: 'pack', description: 'بسته‌بندی پک و نایلونی' },
  { name: 'بطری', symbol: 'btl', description: 'بطری شیشه‌ای یا پت (شیر، شربت، اسانس)' },
  { name: 'قوطی', symbol: 'can', description: 'قوطی فلزی یا پلاستیکی (کنسرو، پودر و ...)' },
  { name: 'شانه', symbol: 'tray', description: 'شانه و سینی (تخم‌مرغ و ...)' },
  { name: 'کیسه', symbol: 'bag', description: 'کیسه نایلونی یا کاغذی' },
];

export function isPurchaseUnitDef(unit: Pick<UnitOfMeasurement, 'unitType'>): boolean {
  return unit.unitType === 'purchase';
}

export function isPackageTypeDef(unit: Pick<UnitOfMeasurement, 'unitType'>): boolean {
  return unit.unitType === 'package';
}

export function isPrimaryUnitDef(unit: Pick<UnitOfMeasurement, 'unitType'>): boolean {
  return unit.unitType !== 'purchase' && unit.unitType !== 'package';
}

type CanonicalMeasure = 'kg' | 'g' | 'l' | 'ml' | 'pcs' | 'other';

export function classifyUnitMeasure(rawUnit?: string | null): CanonicalMeasure {
  const s = String(rawUnit || '')
    .trim()
    .toLowerCase()
    .replace(/\u200c/g, ' ')
    .replace(/\s+/g, ' ');
  if (!s) return 'other';
  if (s === 'کیلو' || s === 'کیلوگرم' || s === 'کیلویی' || s === 'kg' || s.includes('کیلو')) {
    return 'kg';
  }
  if (s === 'میلی لیتر' || s === 'میلی‌لیتر' || s === 'سی سی' || s === 'ml' || s === 'cc') {
    return 'ml';
  }
  if (s === 'گرم' || s === 'گرمی' || s === 'g' || s === 'gr') {
    return 'g';
  }
  if (s === 'لیتر' || s === 'لیتری' || s === 'l' || s === 'liter' || s.includes('لیتر')) {
    return 'l';
  }
  if (s === 'عدد' || s === 'عددی' || s === 'pcs' || s === 'pc' || s.includes('عدد')) {
    return 'pcs';
  }
  return 'other';
}

export function inferDefaultRecipeUnit(primaryUnit?: string | null): ItemRecipeConsumptionUnit {
  const kind = classifyUnitMeasure(primaryUnit);
  if (kind === 'kg' || kind === 'g') return 'گرم';
  if (kind === 'l' || kind === 'ml') return 'لیتر';
  return 'عدد';
}

/**
 * Automatically computes how many recipe consumption units equal 1 primary inventory unit.
 * Example: primary="کیلوگرم", recipe="گرم" => 1000 (1 kg = 1000 g).
 * Example: primary="کیلوگرم", recipe="کیلو" => 1.
 * Example: primary="لیتر", recipe="لیتر" => 1.
 * Example: primary="لیتر", recipe="گرم" => 1000 (water/milk density baseline, editable by user).
 * Example: primary="عدد", recipe="عدد" => 1.
 * For non-standard pairs (e.g. عدد -> گرم), defaults to 1 so the user can enter exact weight/count.
 */
export function calculateAutoRecipeConsumptionFactor(
  primaryUnit?: string | null,
  recipeUnit?: ItemRecipeConsumptionUnit | string | null
): number {
  const pKind = classifyUnitMeasure(primaryUnit);
  const rKind = classifyUnitMeasure(recipeUnit);

  if (!recipeUnit || rKind === 'other') return 1;
  if (pKind === rKind) return 1;

  if (pKind === 'kg' && rKind === 'g') return 1000;
  if (pKind === 'g' && rKind === 'kg') return 0.001;
  if (pKind === 'l' && rKind === 'ml') return 1000;
  if (pKind === 'ml' && rKind === 'l') return 0.001;
  if (pKind === 'l' && rKind === 'g') return 1000;
  if (pKind === 'l' && rKind === 'kg') return 1;
  if (pKind === 'kg' && rKind === 'l') return 1;
  if (pKind === 'g' && rKind === 'l') return 0.001;

  return 1;
}

export interface ResolvedItemCogsProfile {
  consumptionUnit: string;
  factor: number;
  standardWastePercent: number;
  wasteMultiplier: number;
  source: 'item_spec' | 'manual_conversion' | 'legacy_default';
}

/**
 * Resolves effective COGS consumption unit, conversion factor, and standard waste multiplier
 * for an Inventory Item while staying 100% backward compatible with existing manual UnitConversions
 * and legacy items whose extended specs have not been touched yet.
 */
export function resolveItemCogsProfile(
  item: Item,
  manualConversion?: UnitConversion
): ResolvedItemCogsProfile {
  const rawWaste = Number(item.standardWastePercent ?? 0);
  const standardWastePercent =
    Number.isFinite(rawWaste) && rawWaste > 0 ? Math.min(95, Math.max(0, rawWaste)) : 0;
  const wasteMultiplier =
    standardWastePercent > 0 ? 1 / (1 - standardWastePercent / 100) : 1;

  const hasExplicitItemRecipeUnit = Boolean(item.recipeConsumptionUnit);
  const explicitItemFactor =
    item.recipeConsumptionFactor !== undefined &&
    item.recipeConsumptionFactor !== null &&
    Number.isFinite(Number(item.recipeConsumptionFactor)) &&
    Number(item.recipeConsumptionFactor) > 0
      ? Number(item.recipeConsumptionFactor)
      : undefined;

  if (hasExplicitItemRecipeUnit || explicitItemFactor !== undefined) {
    const cUnit = item.recipeConsumptionUnit || inferDefaultRecipeUnit(item.unit);
    const factor =
      explicitItemFactor ?? calculateAutoRecipeConsumptionFactor(item.unit, cUnit);
    return {
      consumptionUnit: cUnit,
      factor: factor > 0 ? factor : 1,
      standardWastePercent,
      wasteMultiplier,
      source: 'item_spec',
    };
  }

  // Legacy fallback: preserve exact prior COGS behavior for untouched items
  if (classifyUnitMeasure(item.unit) === 'kg') {
    return {
      consumptionUnit: 'گرم',
      factor: 1000,
      standardWastePercent,
      wasteMultiplier,
      source: 'legacy_default',
    };
  }

  if (manualConversion && Number(manualConversion.factor) > 0) {
    return {
      consumptionUnit: manualConversion.consumptionUnit || 'عدد',
      factor: Number(manualConversion.factor),
      standardWastePercent,
      wasteMultiplier,
      source: 'manual_conversion',
    };
  }

  return {
    consumptionUnit: inferDefaultRecipeUnit(item.unit),
    factor: 1,
    standardWastePercent,
    wasteMultiplier,
    source: 'legacy_default',
  };
}

export function computeIngredientWeightGrams(qty: number, consumptionUnit?: string | null): number {
  const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0;
  if (safeQty <= 0) return 0;
  const kind = classifyUnitMeasure(consumptionUnit);
  if (kind === 'kg' || kind === 'l') return safeQty * 1000;
  if (kind === 'g' || kind === 'ml') return safeQty;
  return 0;
}

export function formatShelfLifeLabel(
  preset?: ItemShelfLifePreset,
  customDays?: number
): string {
  if (!preset) return 'تعیین نشده';
  if (preset === 'custom') {
    const d = Number(customDays || 0);
    return d > 0 ? `${d} روز` : 'دلخواه (ثبت‌نشده)';
  }
  return ITEM_SHELF_LIFE_OPTIONS.find((o) => o.value === preset)?.label || 'تعیین نشده';
}

export function getAllergenLabel(idOrLabel: string): string {
  const found = ITEM_ALLERGEN_OPTIONS.find((a) => a.id === idOrLabel || a.label === idOrLabel);
  return found ? found.label : idOrLabel;
}

/**
 * Counts how many optional/non-default extended specification fields are filled on an item,
 * used to display a subtle badge on the collapsible details button.
 */
export function countItemExtendedSpecs(item: Partial<Item> | null | undefined): number {
  if (!item) return 0;
  let count = 0;
  if (String(item.brandName || '').trim()) count++;
  if (Number(item.containerWeightGrams || 0) > 0) count++;
  if (item.storageType) count++;
  if (item.shelfLifePreset) count++;
  if (item.isAllergenic) count++;
  if (String(item.technicalSpecs || '').trim()) count++;
  if (item.usableInRecipe === false) count++;
  if (Number(item.standardWastePercent || 0) > 0) count++;
  if (item.recipeConsumptionUnit) count++;
  if (
    item.recipeConsumptionFactor !== undefined &&
    item.recipeConsumptionFactor !== null &&
    Number(item.recipeConsumptionFactor) !== 1 &&
    Number(item.recipeConsumptionFactor) > 0
  ) {
    count++;
  }
  return count;
}

export function parseStorageTypeFromExcel(raw: unknown): ItemStorageType {
  const s = String(raw || '').trim();
  if (!s || s === 'تعیین نشده' || s === '-') return '';
  if (s.includes('یخچال')) return 'یخچالی';
  if (s.includes('فریزر') || s.includes('منجمد')) return 'فریزری';
  if (s.includes('خشک')) return 'خشک';
  return '';
}

export function parseShelfLifeFromExcel(raw: unknown): {
  preset: ItemShelfLifePreset;
  customDays?: number;
} {
  const s = String(raw || '').trim();
  if (!s || s === 'تعیین نشده' || s === '-') return { preset: '' };

  const exactOption = ITEM_SHELF_LIFE_OPTIONS.find(
    (o) => o.value === s || o.label === s
  );
  if (exactOption && exactOption.value !== 'custom') {
    return { preset: exactOption.value };
  }

  // Try matching standard numbers of days or Persian descriptions
  const englishDigits = s.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  const numMatch = englishDigits.match(/(\d+)/);
  if (s.includes('بیش از') || s.includes('over_365')) return { preset: 'over_365d' };
  if (numMatch) {
    const n = parseInt(numMatch[1], 10);
    if (s.includes('سال')) return n > 1 ? { preset: 'over_365d' } : { preset: '365d' };
    if (s.includes('ماه')) {
      if (n === 1) return { preset: '30d' };
      if (n === 3) return { preset: '90d' };
      if (n === 6) return { preset: '180d' };
      return { preset: 'custom', customDays: n * 30 };
    }
    if (s.includes('هفته')) {
      if (n === 1) return { preset: '7d' };
      if (n === 2) return { preset: '14d' };
      return { preset: 'custom', customDays: n * 7 };
    }
    if (n === 1) return { preset: '1d' };
    if (n === 3) return { preset: '3d' };
    if (n === 7) return { preset: '7d' };
    if (n === 14) return { preset: '14d' };
    if (n === 30) return { preset: '30d' };
    if (n === 90) return { preset: '90d' };
    if (n === 180) return { preset: '180d' };
    if (n === 365) return { preset: '365d' };
    if (n > 0) return { preset: 'custom', customDays: n };
  }
  return { preset: '' };
}

export function parseRecipeUnitFromExcel(raw: unknown): ItemRecipeConsumptionUnit | undefined {
  const s = String(raw || '').trim();
  if (!s || s === 'تعیین نشده' || s === '-') return undefined;
  const kind = classifyUnitMeasure(s);
  if (kind === 'kg') return 'کیلو';
  if (kind === 'g') return 'گرم';
  if (kind === 'l') return 'لیتر';
  if (kind === 'pcs') return 'عدد';
  return undefined;
}

export function parseAllergensFromExcel(raw: unknown): string[] {
  const s = String(raw || '').trim();
  if (!s || s === '-' || s === 'ندارد') return [];
  const tokens = s
    .split(/[،,;|/]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const result = new Set<string>();
  for (const tok of tokens) {
    const matched = ITEM_ALLERGEN_OPTIONS.find(
      (a) => a.id === tok || a.label === tok || a.label.includes(tok) || tok.includes(a.label.split(' ')[0])
    );
    result.add(matched ? matched.id : tok);
  }
  return Array.from(result);
}
