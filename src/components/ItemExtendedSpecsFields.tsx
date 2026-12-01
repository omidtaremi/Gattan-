/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Reusable optional extended specification fields for Inventory Items:
 *  - Brand, Container/Tare Weight (g), Storage Type, Shelf Life (Preset or Custom Days)
 *  - Allergen flag + Allergen selector, Technical Specs
 *  - Recipe / COGS integration (Usable in Recipe, Standard Waste %, Recipe Consumption Unit & Auto/Editable Factor)
 */

import React from 'react';
import { RefreshCw, ShieldAlert, ChefHat, Snowflake, Info } from 'lucide-react';
import type {
  Item,
  ItemRecipeConsumptionUnit,
  ItemShelfLifePreset,
  ItemStorageType,
} from '../types';
import {
  ITEM_ALLERGEN_OPTIONS,
  ITEM_RECIPE_UNIT_OPTIONS,
  ITEM_SHELF_LIFE_OPTIONS,
  ITEM_STORAGE_OPTIONS,
  calculateAutoRecipeConsumptionFactor,
  inferDefaultRecipeUnit,
} from '../shared/itemSpecs';
import { parseNumber, toPersianDigits } from '../utils/persianUtils';

interface ItemExtendedSpecsFieldsProps {
  value: Partial<Item>;
  onChange: (patch: Partial<Item>) => void;
  primaryUnit: string;
}

export const ItemExtendedSpecsFields: React.FC<ItemExtendedSpecsFieldsProps> = ({
  value,
  onChange,
  primaryUnit,
}) => {
  const effectiveRecipeUnit: ItemRecipeConsumptionUnit =
    value.recipeConsumptionUnit || inferDefaultRecipeUnit(primaryUnit);
  const autoFactor = calculateAutoRecipeConsumptionFactor(primaryUnit, effectiveRecipeUnit);
  const currentFactor =
    value.recipeConsumptionFactor !== undefined &&
    value.recipeConsumptionFactor !== null &&
    Number(value.recipeConsumptionFactor) > 0
      ? Number(value.recipeConsumptionFactor)
      : value.recipeConsumptionUnit
      ? autoFactor
      : 1;

  const isAllergenic = Boolean(value.isAllergenic);
  const selectedAllergens = Array.isArray(value.allergens) ? value.allergens : [];
  const usableInRecipe = value.usableInRecipe !== false;
  const shelfLifePreset: ItemShelfLifePreset = value.shelfLifePreset || '';
  const storageType: ItemStorageType = value.storageType || '';

  const toggleAllergen = (id: string) => {
    const exists = selectedAllergens.includes(id);
    const next = exists
      ? selectedAllergens.filter((a) => a !== id)
      : [...selectedAllergens, id];
    onChange({ allergens: next });
  };

  const handleRecipeUnitChange = (nextUnitRaw: string) => {
    if (!nextUnitRaw) {
      onChange({
        recipeConsumptionUnit: undefined,
        recipeConsumptionFactor: 1,
      });
      return;
    }
    const nextUnit = nextUnitRaw as ItemRecipeConsumptionUnit;
    const computed = calculateAutoRecipeConsumptionFactor(primaryUnit, nextUnit);
    onChange({
      recipeConsumptionUnit: nextUnit,
      recipeConsumptionFactor: computed,
    });
  };

  return (
    <div className="space-y-4">
      {/* Group 1: Brand, Packaging Tare, Storage, Shelf Life, Allergens & Technical Specs */}
      <div className="rounded-xl border border-zinc-800/90 bg-zinc-950/60 p-4 space-y-3.5">
        <div className="flex items-center gap-2 text-[11px] font-black text-zinc-200 border-b border-zinc-800/80 pb-2">
          <Snowflake className="h-3.5 w-3.5 text-sky-400" />
          <span>اطلاعات تکمیلی، نگهداری و ایمنی کالا</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {/* Brand Name */}
          <div>
            <label className="block text-[11px] font-bold text-zinc-400 mb-1.5">
              نام برند (اختیاری)
            </label>
            <input
              type="text"
              className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-600 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all"
              placeholder="مثلاً کاله، زرماکارون، گلنان..."
              value={value.brandName || ''}
              onChange={(e) => onChange({ brandName: e.target.value })}
            />
          </div>

          {/* Container / Tare Weight (grams) */}
          <div>
            <label className="block text-[11px] font-bold text-zinc-400 mb-1.5">
              وزن ظرف یا بسته‌بندی (گرم)
            </label>
            <input
              type="number"
              min={0}
              step="any"
              className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-600 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all font-mono"
              value={value.containerWeightGrams ?? 0}
              onFocus={(e) => e.target.select()}
              onChange={(e) =>
                onChange({ containerWeightGrams: Math.max(0, parseNumber(e.target.value) || 0) })
              }
            />
          </div>

          {/* Storage Type */}
          <div>
            <label className="block text-[11px] font-bold text-zinc-400 mb-1.5">
              نوع نگهداری
            </label>
            <select
              className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all cursor-pointer"
              value={storageType}
              onChange={(e) => onChange({ storageType: e.target.value as ItemStorageType })}
            >
              {ITEM_STORAGE_OPTIONS.map((opt) => (
                <option key={opt.value || 'unset'} value={opt.value} className="bg-zinc-950 text-zinc-100">
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Shelf Life Preset */}
          <div>
            <label className="block text-[11px] font-bold text-zinc-400 mb-1.5">
              مدت تاریخ انقضا (کنترل ضایعات)
            </label>
            <select
              className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all cursor-pointer"
              value={shelfLifePreset}
              onChange={(e) => {
                const nextPreset = e.target.value as ItemShelfLifePreset;
                onChange({
                  shelfLifePreset: nextPreset,
                  shelfLifeCustomDays:
                    nextPreset === 'custom' ? value.shelfLifeCustomDays || 7 : undefined,
                });
              }}
            >
              {ITEM_SHELF_LIFE_OPTIONS.map((opt) => (
                <option key={opt.value || 'unset'} value={opt.value} className="bg-zinc-950 text-zinc-100">
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Custom Shelf Life Days (conditional) */}
          {shelfLifePreset === 'custom' && (
            <div>
              <label className="block text-[11px] font-bold text-amber-400 mb-1.5">
                تعداد روز انقضای دلخواه
              </label>
              <input
                type="number"
                min={1}
                step={1}
                className="w-full px-3 py-2 text-xs bg-zinc-950 border border-amber-500/40 rounded-xl text-amber-200 focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 transition-all font-mono"
                placeholder="مثلاً 45"
                value={value.shelfLifeCustomDays ?? ''}
                onFocus={(e) => e.target.select()}
                onChange={(e) =>
                  onChange({
                    shelfLifeCustomDays: Math.max(1, Math.round(parseNumber(e.target.value) || 0)) || undefined,
                  })
                }
              />
            </div>
          )}
        </div>

        {/* Allergens Checkbox + Conditional Multi-Select */}
        <div className="pt-1 space-y-2.5">
          <label className="inline-flex items-center gap-2 select-none cursor-pointer">
            <input
              type="checkbox"
              className="rounded border-zinc-700 text-amber-500 focus:ring-amber-500/25 h-4 w-4 bg-zinc-950 cursor-pointer"
              checked={isAllergenic}
              onChange={(e) =>
                onChange({
                  isAllergenic: e.target.checked,
                  allergens: e.target.checked ? selectedAllergens : [],
                })
              }
            />
            <ShieldAlert className={`h-3.5 w-3.5 ${isAllergenic ? 'text-amber-400' : 'text-zinc-500'}`} />
            <span className="text-xs font-bold text-zinc-200">
              کالا جزو مواد حساسیت‌زا (Allergens) است
            </span>
          </label>

          {isAllergenic && (
            <div className="rounded-xl border border-amber-500/25 bg-amber-950/15 p-3 space-y-2">
              <div className="text-[10.5px] font-bold text-amber-300">
                نوع حساسیت‌زا(ها) را انتخاب کنید:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ITEM_ALLERGEN_OPTIONS.map((opt) => {
                  const active = selectedAllergens.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => toggleAllergen(opt.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                        active
                          ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                          : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
                      }`}
                    >
                      {active ? '✓ ' : ''}
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Technical Specs */}
        <div>
          <label className="block text-[11px] font-bold text-zinc-400 mb-1.5">
            مشخصات فنی (ویژه مواد تخصصی مانند خامه، کره، شکلات، آرد و...)
          </label>
          <textarea
            rows={2}
            className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-600 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all"
            placeholder="مثلاً: درصد چربی ۳۵٪، شکلات تلخ ۵۵٪ بلکولاد، آرد نول پروتئین ۱۱٪..."
            value={value.technicalSpecs || ''}
            onChange={(e) => onChange({ technicalSpecs: e.target.value })}
          />
        </div>
      </div>

      {/* Group 2: Recipe / Production & COGS Settings */}
      <div className="rounded-xl border border-zinc-800/90 bg-zinc-950/60 p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 pb-2">
          <div className="flex items-center gap-2 text-[11px] font-black text-zinc-200">
            <ChefHat className="h-3.5 w-3.5 text-emerald-400" />
            <span>تنظیمات مصرف در دستور تولید (Recipe) و بهای تمام‌شده (COGS)</span>
          </div>
          <label className="inline-flex items-center gap-2 select-none cursor-pointer">
            <input
              type="checkbox"
              className="rounded border-zinc-700 text-emerald-500 focus:ring-emerald-500/25 h-4 w-4 bg-zinc-950 cursor-pointer"
              checked={usableInRecipe}
              onChange={(e) => onChange({ usableInRecipe: e.target.checked })}
            />
            <span className="text-xs font-bold text-emerald-300">
              قابلیت مصرف در دستور تولید (Recipe)
            </span>
          </label>
        </div>

        {!usableInRecipe && (
          <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2 text-[11px] text-zinc-400">
            <Info className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <span>
              این کالا در فهرست انتخاب مواد اولیه بخش «دستور تولید و بهای تمام‌شده (COGS)» نمایش داده نمی‌شود.
            </span>
          </div>
        )}

        <div className={`grid grid-cols-1 sm:grid-cols-3 gap-3.5 ${!usableInRecipe ? 'opacity-50 pointer-events-none' : ''}`}>
          {/* Standard Waste % */}
          <div>
            <label className="block text-[11px] font-bold text-zinc-400 mb-1.5">
              ضریب پرت استاندارد (درصد)
            </label>
            <input
              type="number"
              min={0}
              max={95}
              step="any"
              className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all font-mono"
              value={value.standardWastePercent ?? 0}
              onFocus={(e) => e.target.select()}
              onChange={(e) => {
                const n = Math.min(95, Math.max(0, parseNumber(e.target.value) || 0));
                onChange({ standardWastePercent: n });
              }}
            />
            <div className="text-[10px] text-zinc-500 mt-1">
              پرت پیش‌بینی‌شده در آماده‌سازی/پخت (در بهای تمام‌شده لحاظ می‌شود)
            </div>
          </div>

          {/* Recipe Consumption Unit */}
          <div>
            <label className="block text-[11px] font-bold text-zinc-400 mb-1.5">
              واحد مصرف در دستور
            </label>
            <select
              className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all cursor-pointer font-bold"
              value={value.recipeConsumptionUnit || ''}
              onChange={(e) => handleRecipeUnitChange(e.target.value)}
            >
              <option value="" className="bg-zinc-950 text-zinc-400">
                پیش‌فرض خودکار ({effectiveRecipeUnit})
              </option>
              {ITEM_RECIPE_UNIT_OPTIONS.map((u) => (
                <option key={u} value={u} className="bg-zinc-950 text-zinc-100">
                  {u}
                </option>
              ))}
            </select>
          </div>

          {/* Recipe Consumption Factor */}
          <div>
            <div className="flex items-center justify-between gap-1 mb-1.5">
              <label className="block text-[11px] font-bold text-zinc-400">
                ضریب مصرف (نسبت به واحد اصلی)
              </label>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    recipeConsumptionUnit: effectiveRecipeUnit,
                    recipeConsumptionFactor: autoFactor,
                  })
                }
                className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 px-1.5 py-0.5 rounded-md cursor-pointer transition-colors"
                title="محاسبه مجدد ضریب بر اساس واحد سنجش اصلی و واحد مصرف"
              >
                <RefreshCw className="h-2.5 w-2.5" />
                خودکار ({toPersianDigits(autoFactor)})
              </button>
            </div>
            <input
              type="number"
              min={0.0001}
              step="any"
              className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-emerald-300 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 transition-all font-mono font-bold"
              value={currentFactor}
              onFocus={(e) => e.target.select()}
              onChange={(e) => {
                const n = parseNumber(e.target.value);
                onChange({
                  recipeConsumptionUnit: value.recipeConsumptionUnit || effectiveRecipeUnit,
                  recipeConsumptionFactor: n > 0 ? n : 1,
                });
              }}
            />
            <div className="text-[10px] text-zinc-500 mt-1 font-mono">
              هر ۱ {primaryUnit || 'واحد اصلی'} = {toPersianDigits(currentFactor)} {effectiveRecipeUnit}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
