/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Digital Workshop Formulation Entry Modal ("ورود سریع فرم کارگاهی / فرمولاسیون چندمرحله‌ای")
 * Mirrors the simplified A4 printable workshop sheet with Progressive Disclosure:
 * - Default view is calm and single-stage.
 * - Advanced features (+ افزودن مرحله دیگر, مقدار خراب‌شده / شکسته, ذخیره به‌عنوان پایه مشترک,
 *   بسته‌بندی مصرف‌شده در بچ, + افزودن از فرمول یا مرحله دیگر) open cleanly on click.
 * - Live transparent preview panel shows input weight, natural baking loss, scrap, material &
 *   packaging cost, section-based labor rate source (with 3-tier fallback warning), and final unit cost.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Trash2,
  Copy,
  Layers,
  AlertTriangle,
  Package,
  Clock,
  Lock,
  Sparkles,
  CheckCircle2,
  Scale,
  Users,
  Edit,
  ChevronDown,
  ChevronLeft,
  Link2,
} from 'lucide-react';
import type {
  AppDatabase,
  Department,
  FormulaLaborMode,
  Item,
  LinkedFormulaPriceBasis,
  Product,
  ProductCategory,
  ProductFormula,
  ProductFormulaItem,
  ProductFormulaStage,
  ProductionSection,
} from '../../types';
import { UnifiedModal, ErpButton } from '../ui/UnifiedErpUi';
import SearchableSelect from '../SearchableSelect';
import { RialInput } from '../ui/RialInput';
import { useErpFeedback } from '../ui/ToastContext';
import { nextSimpleId } from '../../utils/simpleId';
import {
  buildBatchAndTargetFormulaData,
  buildLinkedSubItemKey,
  calculateMultiStageFormula,
  evaluateFormulaItem,
  findConversionForMaterial,
  hasMultiStageConfig,
  isLinkedFormulaItem,
  isLinkedSubItemExcluded,
  resolveFormulaMaterial,
  syncFlatIngredientsFromStages,
  type LaborRateContext,
} from '../../utils/multiStageCogsEngine';
import { resolveItemCogsProfile } from '../../shared/itemSpecs';
import {
  doesFormulaMatchProduct,
  formatWithCommas,
  getMaterialFormulaKey,
  getProductFormulaKey,
  toPersianDigits,
} from '../../utils/persianUtils';
import CopyFormulaOrStageModal from './CopyFormulaOrStageModal';

export interface WorkshopMultiStageFormulaModalProps {
  open: boolean;
  onClose: () => void;
  db: AppDatabase;
  activePeriodId: string;
  selectedYear: number;
  selectedMonth: number;
  isPeriodLocked?: boolean;
  initialProductId?: string;
  payrollPeriodIdsByYearMonth?: Record<string, Set<string>>;
  defaultYear?: number;
  defaultMonth?: number;
  resolveRawPrice?: (rawItem: Item) => number;
  /** Full COGS (materials + labor + overhead) per unit/kg by productId */
  wipCostMap?: Record<string, number>;
  /** Pure material-only cost per unit/kg by productId (default for linked products) */
  wipMaterialCostMap?: Record<string, number>;
  /** Estimated monthly shared labor and overhead per product unit (1 kg or 1 unit) from CogsManagement. */
  estimatedPoolByProductId?: Record<string, { sharedLabor: number; overheadCost: number }>;
  /** Opens the quick inline item & calibration editor modal in CogsManagement. */
  onQuickEditItem?: (item: Item) => void;
  /** Called after quick workshop entry saves data into the product's batchSpec so parent can switch to Batch tab. */
  onSavedToBatch?: (productId: string, formulaId: string) => void;
  onUpdateDb: (updated: AppDatabase) => void;
}

const makeStageId = () => `stg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const makeEmptyStage = (name = 'مرحله اول: آماده‌سازی و پخت'): ProductFormulaStage => ({
  id: makeStageId(),
  name,
  ingredients: [],
});

const PERSIAN_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

export const WorkshopMultiStageFormulaModal: React.FC<WorkshopMultiStageFormulaModalProps> = ({
  open,
  onClose,
  db,
  activePeriodId,
  selectedYear,
  selectedMonth,
  isPeriodLocked = false,
  initialProductId,
  payrollPeriodIdsByYearMonth,
  defaultYear,
  defaultMonth,
  resolveRawPrice,
  wipCostMap,
  wipMaterialCostMap,
  estimatedPoolByProductId,
  onQuickEditItem,
  onSavedToBatch,
  onUpdateDb,
}) => {
  const feedback = useErpFeedback();

  const periodProducts = useMemo(
    () => (db.products || []).filter((p) => p.periodId === activePeriodId),
    [db.products, activePeriodId]
  );
  const periodFormulas = useMemo(
    () => (db.productFormulas || []).filter((f) => f.periodId === activePeriodId),
    [db.productFormulas, activePeriodId]
  );
  const periodItems = useMemo(
    () => (db.items || []).filter((i) => i.periodId === activePeriodId),
    [db.items, activePeriodId]
  );
  const periodConversions = useMemo(
    () => (db.unitConversions || []).filter((c) => c.periodId === activePeriodId),
    [db.unitConversions, activePeriodId]
  );
  const periodDepartments: Department[] = useMemo(
    () => (db.departments || []).filter((d) => d.periodId === activePeriodId),
    [db.departments, activePeriodId]
  );
  const periodCategories: ProductCategory[] = useMemo(
    () => (db.productCategories || []).filter((c) => c.periodId === activePeriodId),
    [db.productCategories, activePeriodId]
  );
  const periodSections: ProductionSection[] = useMemo(
    () => (db.productionSections || []).filter((s) => s.periodId === activePeriodId),
    [db.productionSections, activePeriodId]
  );

  // Form state
  const [targetProductId, setTargetProductId] = useState('');
  const [stages, setStages] = useState<ProductFormulaStage[]>([makeEmptyStage()]);
  const [packagingItems, setPackagingItems] = useState<ProductFormulaItem[]>([]);
  const [showPackaging, setShowPackaging] = useState(false);
  const [expandedScrapStageIds, setExpandedScrapStageIds] = useState<Set<string>>(new Set());
  const [laborMode, setLaborMode] = useState<FormulaLaborMode>('product');
  const [productionSectionId, setProductionSectionId] = useState('');
  const [productStaffCount, setProductStaffCount] = useState<string>('');
  const [productMinutes, setProductMinutes] = useState<string>('');
  const [manualFallbackRate, setManualFallbackRate] = useState<number>(0);
  const [targetWeightInput, setTargetWeightInput] = useState<string>('1000');

  // Quick ingredient picker per stage
  const [draftMatByStage, setDraftMatByStage] = useState<Record<string, string>>({});
  const [draftQtyByStage, setDraftQtyByStage] = useState<Record<string, string>>({});
  const [draftExcludeWeightByStage, setDraftExcludeWeightByStage] = useState<Record<string, boolean>>({});
  const [draftPkgMat, setDraftPkgMat] = useState('');
  const [draftPkgQty, setDraftPkgQty] = useState('');

  // Copy modal state
  const [copyModalTargetStageId, setCopyModalTargetStageId] = useState<string | null>(null);
  // Expand/collapse state for read-only linked formula trees (UI-only)
  const [expandedTreeKeys, setExpandedTreeKeys] = useState<Set<string>>(new Set());

  const toggleTreeExpanded = (rowKey: string) => {
    setExpandedTreeKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  const selectedProduct = useMemo(
    () => periodProducts.find((p) => p.id === targetProductId),
    [periodProducts, targetProductId]
  );
  const isUnitBased = selectedProduct?.unit === 'عدد';
  const isTargetWip = Boolean(selectedProduct?.isWip);

  const targetDeptId = useMemo(() => {
    if (!selectedProduct?.categoryId) return undefined;
    return periodCategories.find((c) => c.id === selectedProduct.categoryId)?.departmentId;
  }, [selectedProduct, periodCategories]);

  // Options
  const productOptions = useMemo(
    () =>
      periodProducts.map((p) => ({
        value: p.id,
        label: p.name,
        subLabel: [
          p.isWip ? 'پایه مشترک / نیمه‌ساخته' : p.unit === 'عدد' ? 'عددی' : 'وزنی (کیلو)',
          p.accountId || p.code,
        ]
          .filter(Boolean)
          .join(' · '),
        searchText: `${p.name} ${p.code || ''} ${p.accountId || ''}`,
      })),
    [periodProducts]
  );

  interface WorkshopMaterialMeta {
    key: string;
    isWip: boolean;
    rawItem?: Item;
    wipProduct?: Product;
    label: string;
    code: string;
    mainUnit: string;
    unitLabel: string;
    consumptionUnit: string;
    factor: number;
    standardWastePercent: number;
    purchasePrice: number;
    unitPricePerConsumption: number;
    packageType?: string;
  }

  const { materialOptions, materialMetaByKey } = useMemo(() => {
    const metaMap: Record<string, WorkshopMaterialMeta> = {};

    const rawOpts = periodItems.map((it) => {
      const key = getMaterialFormulaKey(it);
      const conv = findConversionForMaterial(key, periodConversions, it);
      const profile = resolveItemCogsProfile(it, conv);
      const factor = profile.factor > 0 ? profile.factor : 1;
      const purchasePrice = resolveRawPrice ? Number(resolveRawPrice(it) || 0) : Number(it.price || 0);
      const unitLabel = it.unit === 'کیلویی' ? 'کیلو' : it.unit === 'عددی' ? 'عدد' : it.unit;
      const unitPricePerConsumption =
        (purchasePrice / factor) * (profile.wasteMultiplier && profile.wasteMultiplier > 0 ? profile.wasteMultiplier : 1);

      metaMap[key] = {
        key,
        isWip: false,
        rawItem: it,
        label: it.name,
        code: it.code || '',
        mainUnit: it.unit,
        unitLabel,
        consumptionUnit: profile.consumptionUnit || 'گرم',
        factor,
        standardWastePercent: profile.standardWastePercent || 0,
        purchasePrice,
        unitPricePerConsumption,
        packageType: it.packageType,
      };

      const pricePart = `${formatWithCommas(Math.round(purchasePrice))} ریال / ${unitLabel}`;
      const consumptionPart =
        profile.consumptionUnit && profile.consumptionUnit !== unitLabel
          ? ` (مصرف: ${profile.consumptionUnit})`
          : '';
      return {
        value: key,
        label: it.name,
        subLabel: `ماده اولیه · ${pricePart}${consumptionPart}${it.code ? ` · کد: ${toPersianDigits(it.code)}` : ''}`,
        searchText: `${it.name} ${it.code || ''} ${it.accountId || ''} ${it.unit} ${profile.consumptionUnit || ''}`,
      };
    });

    const wipOpts = periodProducts
      .filter((p) => p.isWip && p.id !== targetProductId)
      .map((w) => {
        const key = getProductFormulaKey(w);
        const wUnitStr = String(w.unit || '').trim();
        const isKg = wUnitStr === 'کیلو' || wUnitStr === 'کیلوگرم' || wUnitStr === 'کیلویی';
        const unitLabel = isKg ? 'کیلو' : w.unit;
        const consumptionUnit = isKg ? 'گرم' : 'عدد';
        const factor = isKg ? 1000 : 1;
        const purchasePrice =
          wipMaterialCostMap && wipMaterialCostMap[w.id] !== undefined
            ? Number(wipMaterialCostMap[w.id] || 0)
            : wipCostMap && wipCostMap[w.id] !== undefined
              ? Number(wipCostMap[w.id] || 0)
              : Number(w.cogsPrice || w.purchaseCost || 0);
        const unitPricePerConsumption = factor > 0 ? purchasePrice / factor : 0;

        metaMap[key] = {
          key,
          isWip: true,
          wipProduct: w,
          label: w.name,
          code: w.code || '',
          mainUnit: w.unit,
          unitLabel,
          consumptionUnit,
          factor,
          standardWastePercent: 0,
          purchasePrice,
          unitPricePerConsumption,
          packageType: w.packageType,
        };

        return {
          value: key,
          label: w.name,
          subLabel: `پایه مشترک · ${formatWithCommas(Math.round(purchasePrice))} ریال / ${unitLabel}${w.code ? ` · کد: ${toPersianDigits(w.code)}` : ''}`,
          searchText: `${w.name} ${w.code || ''} ${w.accountId || ''} ${w.unit}`,
        };
      });

    return {
      materialOptions: [...wipOpts, ...rawOpts],
      materialMetaByKey: metaMap,
    };
  }, [periodItems, periodProducts, periodConversions, targetProductId, resolveRawPrice, wipCostMap, wipMaterialCostMap]);

  const resolveWorkshopMaterialMeta = (
    matKey: string,
    preferProduct = false
  ): WorkshopMaterialMeta | undefined => {
    if (!matKey) return undefined;
    if (!preferProduct && materialMetaByKey[matKey]) return materialMetaByKey[matKey];
    const resolved = resolveFormulaMaterial(matKey, periodItems, periodProducts, {
      allowAnyProduct: true,
      preferProduct,
    });
    if (resolved.item) {
      const it = resolved.item;
      const conv = findConversionForMaterial(matKey, periodConversions, it);
      const profile = resolveItemCogsProfile(it, conv);
      const factor = profile.factor > 0 ? profile.factor : 1;
      const purchasePrice = resolveRawPrice ? Number(resolveRawPrice(it) || 0) : Number(it.price || 0);
      const unitLabel = it.unit === 'کیلویی' ? 'کیلو' : it.unit === 'عددی' ? 'عدد' : it.unit;
      return {
        key: matKey,
        isWip: false,
        rawItem: it,
        label: it.name,
        code: it.code || '',
        mainUnit: it.unit,
        unitLabel,
        consumptionUnit: profile.consumptionUnit || 'گرم',
        factor,
        standardWastePercent: profile.standardWastePercent || 0,
        purchasePrice,
        unitPricePerConsumption:
          (purchasePrice / factor) * (profile.wasteMultiplier && profile.wasteMultiplier > 0 ? profile.wasteMultiplier : 1),
        packageType: it.packageType,
      };
    }
    if (resolved.wip) {
      const w = resolved.wip;
      const wUnitStr = String(w.unit || '').trim();
      const isKg = wUnitStr === 'کیلو' || wUnitStr === 'کیلوگرم' || wUnitStr === 'کیلویی';
      const unitLabel = isKg ? 'کیلو' : w.unit;
      const factor = isKg ? 1000 : 1;
      const purchasePrice =
        wipMaterialCostMap && wipMaterialCostMap[w.id] !== undefined
          ? Number(wipMaterialCostMap[w.id] || 0)
          : wipCostMap && wipCostMap[w.id] !== undefined
            ? Number(wipCostMap[w.id] || 0)
            : Number(w.cogsPrice || w.purchaseCost || 0);
      return {
        key: matKey,
        isWip: true,
        wipProduct: w,
        label: w.name,
        code: w.code || '',
        mainUnit: w.unit,
        unitLabel,
        consumptionUnit: isKg ? 'گرم' : 'عدد',
        factor,
        standardWastePercent: 0,
        purchasePrice,
        unitPricePerConsumption: factor > 0 ? purchasePrice / factor : 0,
        packageType: w.packageType,
      };
    }
    return undefined;
  };

  const renderSelectedMaterialBar = (meta: WorkshopMaterialMeta | undefined) => {
    if (!meta) return null;
    return (
      <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80 px-2.5 py-2 rounded-lg flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[10.5px] text-slate-600 dark:text-slate-300 tabular-nums">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {meta.code && (
            <>
              <span>
                کد: <strong className="text-slate-900 dark:text-slate-100">{toPersianDigits(meta.code)}</strong>
              </span>
              <span className="text-slate-300 dark:text-slate-600">|</span>
            </>
          )}
          <span>
            واحد اصلی: <strong className="text-slate-900 dark:text-slate-100">{meta.mainUnit}</strong>
          </span>
          <span className="text-slate-300 dark:text-slate-600">|</span>
          <span>
            واحد مصرف: <strong className="text-sky-700 dark:text-cyan-300">{meta.consumptionUnit}</strong>
          </span>
          <span className="text-slate-300 dark:text-slate-600">|</span>
          <span>
            قیمت:{' '}
            <strong className="text-emerald-700 dark:text-emerald-400">
              {formatWithCommas(Math.round(meta.purchasePrice))} ریال / {meta.unitLabel}
            </strong>
          </span>
          <span className="text-slate-300 dark:text-slate-600">|</span>
          <span>
            کالیبراسیون:{' '}
            <strong className="text-amber-700 dark:text-amber-400">
              ۱ {meta.unitLabel} = {toPersianDigits(meta.factor)} {meta.consumptionUnit}
            </strong>
          </span>
          {!meta.isWip && meta.rawItem && (
            <>
              <span className="text-slate-300 dark:text-slate-600">|</span>
              <span>
                بسته‌بندی:{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {meta.packageType || '—'}
                  {meta.rawItem.weightPerPackage ? ` (×${toPersianDigits(meta.rawItem.weightPerPackage)})` : ''}
                </strong>
              </span>
            </>
          )}
          {meta.standardWastePercent > 0 && (
            <>
              <span className="text-slate-300 dark:text-slate-600">|</span>
              <span>
                پرت استاندارد:{' '}
                <strong className="text-amber-700 dark:text-amber-400">
                  {toPersianDigits(meta.standardWastePercent)}٪
                </strong>
              </span>
            </>
          )}
        </div>

        {!meta.isWip && meta.rawItem && onQuickEditItem ? (
          <button
            type="button"
            disabled={isPeriodLocked}
            onClick={() => onQuickEditItem(meta.rawItem!)}
            title="ویرایش سریع شناسنامه و کالیبراسیون کالا"
            className="px-2.5 py-1 rounded-lg border border-rose-200 dark:border-rose-500/40 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 text-[10.5px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
          >
            <Edit className="w-3 h-3" />
            <span>ویرایش سریع کالا</span>
          </button>
        ) : meta.isWip ? (
          <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200 dark:border-indigo-500/30 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold shrink-0">
            پایه مشترک / نیمه‌ساخته
          </span>
        ) : null}
      </div>
    );
  };

  const sectionOptions = useMemo(
    () =>
      periodSections.map((s) => {
        const deptName = periodDepartments.find((d) => d.id === s.departmentCategoryId)?.name;
        return {
          value: s.id,
          label: s.name,
          subLabel: deptName,
        };
      }),
    [periodSections, periodDepartments]
  );

  // Hydrate form from selected product's active formula
  const loadProductIntoForm = (prodId: string) => {
    const prod = periodProducts.find((p) => p.id === prodId);
    if (!prod) {
      setStages([makeEmptyStage()]);
      setPackagingItems([]);
      setShowPackaging(false);
      setExpandedScrapStageIds(new Set());
      setLaborMode('product');
      setProductionSectionId('');
      setProductStaffCount('');
      setProductMinutes('');
      setTargetWeightInput('1000');
      return;
    }

    const activeF =
      periodFormulas.find((f) => doesFormulaMatchProduct(f.productId, prod) && f.isActive) ||
      periodFormulas.find((f) => doesFormulaMatchProduct(f.productId, prod));

    if (activeF && hasMultiStageConfig(activeF)) {
      const clonedStages = activeF.stages!.map((s) => ({
        ...s,
        ingredients: (s.ingredients || []).map((i) => ({ ...i })),
      }));
      setStages(clonedStages);
      const scrapIds = new Set<string>();
      clonedStages.forEach((s) => {
        if ((s.scrapWeight || 0) > 0 || (s.scrapQty || 0) > 0) scrapIds.add(s.id);
      });
      setExpandedScrapStageIds(scrapIds);

      const pkgs = (activeF.packagingItems || []).map((i) => ({ ...i, excludeFromBatchWeight: true }));
      setPackagingItems(pkgs);
      setShowPackaging(pkgs.length > 0);
      setLaborMode(prod.isWip ? 'none' : activeF.laborAllocationMode || 'product');
      setProductionSectionId(activeF.productionSectionId || '');
      setProductStaffCount(
        activeF.productLaborStaffCount !== undefined ? String(activeF.productLaborStaffCount) : ''
      );
      setProductMinutes(
        activeF.productLaborMinutes !== undefined ? String(activeF.productLaborMinutes) : ''
      );
      setTargetWeightInput(
        activeF.batchSpec?.targetWeight && activeF.batchSpec.targetWeight > 0
          ? String(activeF.batchSpec.targetWeight)
          : '1000'
      );
    } else if (activeF) {
      // Gently load legacy flat formula into stage 1 WITHOUT modifying original until save
      const regularIngs = (activeF.ingredients || [])
        .filter((i) => !i.excludeFromBatchWeight)
        .map((i) => ({ ...i }));
      const pkgIngs = (activeF.ingredients || [])
        .filter((i) => i.excludeFromBatchWeight)
        .map((i) => ({ ...i, excludeFromBatchWeight: true }));
      const st: ProductFormulaStage = {
        id: makeStageId(),
        name: 'مرحله اول: آماده‌سازی و پخت',
        ingredients: regularIngs,
        outputWeight: activeF.batchSpec?.outputWeight || undefined,
      };
      setStages([st]);
      setPackagingItems(pkgIngs);
      setShowPackaging(pkgIngs.length > 0);
      setExpandedScrapStageIds(new Set());
      setLaborMode(prod.isWip ? 'none' : 'product');
      setProductionSectionId('');
      setProductStaffCount('');
      setProductMinutes('');
      setTargetWeightInput(
        activeF.batchSpec?.targetWeight && activeF.batchSpec.targetWeight > 0
          ? String(activeF.batchSpec.targetWeight)
          : '1000'
      );
    } else {
      setStages([makeEmptyStage()]);
      setPackagingItems([]);
      setShowPackaging(false);
      setExpandedScrapStageIds(new Set());
      setLaborMode(prod.isWip ? 'none' : 'product');
      setProductionSectionId('');
      setProductStaffCount('');
      setProductMinutes('');
      setTargetWeightInput('1000');
    }
  };

  useEffect(() => {
    if (!open) return;
    const initId = initialProductId || '';
    setTargetProductId(initId);
    loadProductIntoForm(initId);
    setDraftMatByStage({});
    setDraftQtyByStage({});
    setDraftExcludeWeightByStage({});
    setDraftPkgMat('');
    setDraftPkgQty('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialProductId]);

  const handleSelectProduct = (prodId: string) => {
    setTargetProductId(prodId);
    loadProductIntoForm(prodId);
  };

  // Labor rate context for live preview
  const laborContext: LaborRateContext = useMemo(
    () => ({
      periodId: activePeriodId,
      year: selectedYear,
      month: selectedMonth,
      payrollItems: db.payrollItems || [],
      personnelAllocations: db.personnelAllocations || [],
      personnel: db.personnel || [],
      productionSections: periodSections,
      departments: periodDepartments,
      monthlyWorkdaySettings: db.monthlyWorkdaySettings || [],
      manualFallbackRatePerMinute: manualFallbackRate > 0 ? manualFallbackRate : undefined,
      payrollPeriodIdsByYearMonth,
      defaultYear,
      defaultMonth,
    }),
    [
      activePeriodId,
      selectedYear,
      selectedMonth,
      db.payrollItems,
      db.personnelAllocations,
      db.personnel,
      db.monthlyWorkdaySettings,
      periodSections,
      periodDepartments,
      manualFallbackRate,
      payrollPeriodIdsByYearMonth,
      defaultYear,
      defaultMonth,
    ]
  );

  // Live preview calculation
  const preview = useMemo(() => {
    const mockProduct: Product =
      selectedProduct ||
      ({
        id: '__preview__',
        periodId: activePeriodId,
        name: 'پیش‌نمایش',
        categoryId: '',
        unit: 'کیلو',
        packageType: 'سلفون',
        qtyPerPackage: 1,
        weightPerPackage: 1,
        salePrice: 0,
        cogsPrice: 0,
      } as Product);
    const mockFormula: ProductFormula = {
      id: '__preview__',
      periodId: activePeriodId,
      productId: mockProduct.id,
      ingredients: syncFlatIngredientsFromStages(stages, packagingItems),
      stages,
      packagingItems,
      laborAllocationMode: isTargetWip ? 'none' : laborMode,
      productionSectionId: productionSectionId || undefined,
      productLaborStaffCount: Number(productStaffCount) || 0,
      productLaborMinutes: Number(productMinutes) || 0,
    };
    return calculateMultiStageFormula({
      formula: mockFormula,
      product: mockProduct,
      items: periodItems,
      products: periodProducts,
      conversions: periodConversions,
      laborContext,
      fallbackDepartmentId: targetDeptId,
      resolveRawPrice,
      wipCostMap,
      wipMaterialCostMap,
      formulas: periodFormulas,
      periodId: activePeriodId,
    });
  }, [
    selectedProduct,
    activePeriodId,
    stages,
    packagingItems,
    isTargetWip,
    laborMode,
    productionSectionId,
    productStaffCount,
    productMinutes,
    periodItems,
    periodProducts,
    periodFormulas,
    periodConversions,
    laborContext,
    targetDeptId,
    resolveRawPrice,
    wipCostMap,
    wipMaterialCostMap,
  ]);

  // Live batch vs target-weight scaling metadata
  const totalAddedIngredientWeight = useMemo(
    () => preview.stages.reduce((s, st) => s + st.addedIngredientWeight, 0),
    [preview.stages]
  );

  const batchTargetMeta = useMemo(
    () =>
      buildBatchAndTargetFormulaData({
        stages,
        packagingItems,
        isUnitBased,
        targetWeightInput: Number(targetWeightInput) || 1000,
        productWeight: selectedProduct?.weight,
        totalAddedIngredientWeight,
        finalOutputWeight: preview.finalOutputWeight,
        finalOutputQty: preview.finalOutputQty,
      }),
    [
      stages,
      packagingItems,
      isUnitBased,
      targetWeightInput,
      selectedProduct?.weight,
      totalAddedIngredientWeight,
      preview.finalOutputWeight,
      preview.finalOutputQty,
    ]
  );

  // Full live COGS estimate (including monthly shared labor & overhead; strictly 0 for WIP)
  const poolEstimate = useMemo(() => {
    if (!selectedProduct || isTargetWip) {
      return { sharedLabor: 0, overheadCost: 0 };
    }
    const entry = estimatedPoolByProductId?.[selectedProduct.id];
    return {
      sharedLabor: Math.max(0, Number(entry?.sharedLabor) || 0),
      overheadCost: Math.max(0, Number(entry?.overheadCost) || 0),
    };
  }, [selectedProduct, isTargetWip, estimatedPoolByProductId]);

  const effectiveTargetWeightGrams = isUnitBased
    ? batchTargetMeta.effectiveTargetWeight || 0
    : Math.max(1, Number(targetWeightInput) || 1000);
  const targetRatioFromUnit = isUnitBased ? 1 : effectiveTargetWeightGrams / 1000;

  const fullUnitCogs = useMemo(
    () => Math.round(preview.unitTotalCost + poolEstimate.sharedLabor + poolEstimate.overheadCost),
    [preview.unitTotalCost, poolEstimate]
  );
  const fullTargetCogs = useMemo(
    () => Math.round(fullUnitCogs * targetRatioFromUnit),
    [fullUnitCogs, targetRatioFromUnit]
  );
  const currentSalePrice = !isTargetWip ? Math.max(0, Number(selectedProduct?.salePrice) || 0) : 0;
  const grossMarginRial = currentSalePrice > 0 ? currentSalePrice - fullUnitCogs : 0;
  const grossMarginPercent = currentSalePrice > 0 ? (grossMarginRial / currentSalePrice) * 100 : 0;

  // Stage mutations
  const updateStage = (stageId: string, patch: Partial<ProductFormulaStage>) => {
    setStages((prev) => prev.map((s) => (s.id === stageId ? { ...s, ...patch } : s)));
  };

  const addStage = () => {
    const nextIdx = stages.length + 1;
    const defaultNames = [
      'مرحله اول: آماده‌سازی و پخت',
      'مرحله دوم: فیلینگ / مربا / شکلات',
      'مرحله سوم: تزیین و روکش',
    ];
    const name = defaultNames[nextIdx - 1] || `مرحله ${toPersianDigits(nextIdx)}`;
    setStages((prev) => [...prev, makeEmptyStage(name)]);
  };

  const removeStage = (stageId: string) => {
    if (stages.length <= 1) return;
    setStages((prev) => prev.filter((s) => s.id !== stageId));
  };

  const addIngredientToStage = (stageId: string) => {
    const matKey = draftMatByStage[stageId] || '';
    const qty = Number(draftQtyByStage[stageId] || 0);
    const excludeWeight = Boolean(draftExcludeWeightByStage[stageId]);
    if (!matKey || !(qty > 0)) {
      feedback.warning('لطفاً ماده اولیه و مقدار مثبت را وارد کنید.');
      return;
    }
    setStages((prev) =>
      prev.map((s) =>
        s.id === stageId
          ? {
              ...s,
              ingredients: [
                ...(s.ingredients || []),
                {
                  rawMaterialId: matKey,
                  quantity: qty,
                  ...(excludeWeight ? { excludeFromBatchWeight: true } : {}),
                },
              ],
            }
          : s
      )
    );
    setDraftMatByStage((p) => ({ ...p, [stageId]: '' }));
    setDraftQtyByStage((p) => ({ ...p, [stageId]: '' }));
    setDraftExcludeWeightByStage((p) => ({ ...p, [stageId]: false }));
  };

  const removeIngredientFromStage = (stageId: string, idx: number) => {
    setStages((prev) =>
      prev.map((s) =>
        s.id === stageId
          ? { ...s, ingredients: (s.ingredients || []).filter((_, i) => i !== idx) }
          : s
      )
    );
  };

  const addPackagingItem = () => {
    const qty = Number(draftPkgQty || 0);
    if (!draftPkgMat || !(qty > 0)) {
      feedback.warning('لطفاً قلم بسته‌بندی و مقدار مصرف را مشخص کنید.');
      return;
    }
    setPackagingItems((prev) => [
      ...prev,
      { rawMaterialId: draftPkgMat, quantity: qty, excludeFromBatchWeight: true },
    ]);
    setDraftPkgMat('');
    setDraftPkgQty('');
  };

  const handleApplyCopy = (res: {
    copiedItems: ProductFormulaItem[];
    copiedPackagingItems: ProductFormulaItem[];
    sourceProductName: string;
    copiedStageName?: string;
    isLiveLinked?: boolean;
  }) => {
    if (!copyModalTargetStageId) return;
    const targetStageId = copyModalTargetStageId;
    const currentStage = stages.find((s) => s.id === targetStageId);
    const startIdx = currentStage?.ingredients?.length || 0;

    setStages((prev) =>
      prev.map((s) =>
        s.id === targetStageId
          ? { ...s, ingredients: [...(s.ingredients || []), ...res.copiedItems] }
          : s
      )
    );
    if (res.isLiveLinked && res.copiedItems.length > 0) {
      setExpandedTreeKeys((prev) => {
        const next = new Set(prev);
        res.copiedItems.forEach((_, idx) => {
          next.add(`${targetStageId}::${startIdx + idx}`);
        });
        return next;
      });
    }
    if (res.copiedPackagingItems.length > 0) {
      setPackagingItems((prev) => [...prev, ...res.copiedPackagingItems]);
      setShowPackaging(true);
    }
    feedback.success(
      res.isLiveLinked
        ? `«${res.sourceProductName}»${res.copiedStageName ? ` (${res.copiedStageName})` : ''} به‌صورت لینک زنده و درختی اضافه شد.`
        : `${toPersianDigits(res.copiedItems.length)} قلم از «${res.sourceProductName}»${
            res.copiedStageName ? ` (${res.copiedStageName})` : ''
          } اضافه شد.`
    );
  };

  // Recursive tree renderer for live-linked products/formulas (supports per-formula exclusion at depth 0 without mutating source)
  const renderLinkedFormulaTree = (
    linkedProduct: Product,
    quantity: number,
    sourceStageId?: string,
    depth = 0,
    visited: Set<string> = new Set(),
    parentExcludedKeys?: ReadonlyArray<string>,
    onToggleExcludeSubItem?: (subKey: string) => void
  ): React.ReactNode => {
    if (depth > 4 || visited.has(linkedProduct.id)) {
      return (
        <div className="text-[10px] text-amber-600 dark:text-amber-400 font-bold py-1">
          {visited.has(linkedProduct.id) ? 'حلقه وابستگی شناسایی شد' : 'حداکثر عمق نمایش درختی'}
        </div>
      );
    }
    const activeF =
      periodFormulas.find((f) => doesFormulaMatchProduct(f.productId, linkedProduct) && f.isActive) ||
      periodFormulas.find((f) => doesFormulaMatchProduct(f.productId, linkedProduct));
    if (!activeF) {
      return (
        <div className="text-[10px] text-slate-500 dark:text-slate-400 py-1">
          برای «{linkedProduct.name}» فرمول فعالی در این دوره ثبت نشده است.
        </div>
      );
    }

    const nextVisited = new Set(visited);
    nextVisited.add(linkedProduct.id);
    const evalOpts = {
      resolveRawPrice,
      wipCostMap,
      wipMaterialCostMap,
      formulas: periodFormulas,
      periodId: activePeriodId,
      visitedProductIds: nextVisited,
    };

    const isMulti = hasMultiStageConfig(activeF);
    const treeStages = isMulti
      ? sourceStageId
        ? (activeF.stages || []).filter((s) => s.id === sourceStageId)
        : activeF.stages || []
      : [{ id: 'flat', name: activeF.name || 'مواد فرمول', ingredients: activeF.ingredients || [], outputWeight: activeF.batchSpec?.outputWeight }];

    const isSrcUnit = String(linkedProduct.unit || '').trim() === 'عدد';
    const srcRefWeightOrQty = (() => {
      if (isMulti) {
        const sumOut = treeStages.reduce((sum, st) => {
          if (st.outputWeight && st.outputWeight > 0) return sum + st.outputWeight;
          const wSum = (st.ingredients || []).reduce(
            (ws, it) => ws + evaluateFormulaItem(it, periodItems, periodProducts, periodConversions, evalOpts).weightGrams,
            0
          );
          return sum + Math.max(0, wSum - Math.max(0, st.scrapWeight || 0));
        }, 0);
        if (isSrcUnit) {
          const lastQ = treeStages[treeStages.length - 1]?.outputQty || 0;
          if (lastQ > 0) return lastQ;
        }
        return sumOut > 0 ? sumOut : isSrcUnit ? 1 : 1000;
      }
      if (isSrcUnit) return 1;
      if (activeF.batchSpec?.outputWeight && activeF.batchSpec.outputWeight > 0) {
        return activeF.batchSpec.outputWeight;
      }
      if (activeF.batchSpec?.targetWeight && activeF.batchSpec.targetWeight > 0) {
        return activeF.batchSpec.targetWeight;
      }
      const flatW = (activeF.ingredients || []).reduce(
        (ws, it) => ws + evaluateFormulaItem(it, periodItems, periodProducts, periodConversions, evalOpts).weightGrams,
        0
      );
      return flatW > 0 ? flatW : 1000;
    })();

    const scaleRatio = srcRefWeightOrQty > 0 && quantity > 0 ? quantity / srcRefWeightOrQty : 1;

    return (
      <div className="space-y-1.5 pr-3 border-r-2 border-indigo-300/80 dark:border-indigo-700/80">
        {treeStages.map((tStage) => (
          <div key={tStage.id} className="space-y-1">
            {isMulti && treeStages.length > 0 && (
              <div className="text-[10.5px] font-black text-indigo-800 dark:text-indigo-200 flex items-center gap-1.5">
                <span>مرحله: {tStage.name}</span>
                {tStage.outputWeight && tStage.outputWeight > 0 && (
                  <span className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                    (خروجی مبدأ: {formatWithCommas(Math.round(tStage.outputWeight))} گرم)
                  </span>
                )}
              </div>
            )}
            {(tStage.ingredients || []).length === 0 ? (
              <div className="text-[10px] text-slate-400 pr-2">بدون ماده اولیه ثبت‌شده</div>
            ) : (
              <div className="space-y-0.5 pr-2">
                {(tStage.ingredients || []).map((subIng, subIdx) => {
                  const subKey = buildLinkedSubItemKey(tStage.id, subIng.rawMaterialId, subIdx);
                  const isExcludedHere =
                    depth === 0 &&
                    isLinkedSubItemExcluded(parentExcludedKeys, tStage.id, subIng.rawMaterialId, subIdx);
                  const subEval = evaluateFormulaItem(
                    subIng,
                    periodItems,
                    periodProducts,
                    periodConversions,
                    evalOpts
                  );
                  const scaledQty = Number((subIng.quantity * scaleRatio).toFixed(2));
                  const scaledCost = Math.round(subEval.totalCost * scaleRatio);
                  const nestedProd = subEval.linkedProductId
                    ? periodProducts.find((p) => p.id === subEval.linkedProductId)
                    : undefined;
                  return (
                    <div key={`${tStage.id}-${subIdx}`} className="space-y-0.5">
                      <div
                        className={`flex flex-wrap items-center justify-between gap-2 text-[11px] py-0.5 px-2 rounded border tabular-nums ${
                          isExcludedHere
                            ? 'bg-rose-50/60 dark:bg-rose-950/20 border-rose-200/70 dark:border-rose-900/60 opacity-75'
                            : 'bg-white/80 dark:bg-slate-900/70 border-slate-200/70 dark:border-slate-800'
                        }`}
                      >
                        <span
                          className={`font-medium flex items-center gap-1.5 min-w-0 ${
                            isExcludedHere
                              ? 'line-through text-slate-400 dark:text-slate-500'
                              : 'text-slate-700 dark:text-slate-200'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              isExcludedHere
                                ? 'bg-rose-400 dark:bg-rose-500'
                                : 'bg-indigo-400 dark:bg-indigo-500'
                            }`}
                          />
                          <span className="truncate">{subEval.label || subIng.rawMaterialId}</span>
                          {nestedProd && (
                            <span className="text-[9.5px] text-indigo-600 dark:text-indigo-400 font-bold shrink-0">
                              (لینک زنده)
                            </span>
                          )}
                          {subIng.excludeFromBatchWeight && (
                            <span className="text-[9.5px] text-amber-700 dark:text-amber-400 font-bold shrink-0">
                              (بدون تأثیر وزن)
                            </span>
                          )}
                          {isExcludedHere && (
                            <span className="text-[9.5px] text-rose-600 dark:text-rose-400 font-bold no-underline shrink-0">
                              (حذف‌شده فقط در این فرمول)
                            </span>
                          )}
                        </span>
                        <div className="flex items-center gap-2.5 shrink-0 text-[10.5px]">
                          <span
                            className={`font-bold ${
                              isExcludedHere
                                ? 'line-through text-slate-400'
                                : 'text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {formatWithCommas(scaledQty)} {subEval.consumptionUnit}
                          </span>
                          <span
                            className={`font-semibold ${
                              isExcludedHere
                                ? 'line-through text-slate-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {formatWithCommas(Math.round(subEval.pricePerMainUnit))} ریال / {subEval.mainUnitLabel}
                          </span>
                          <span
                            className={`font-bold min-w-[68px] text-left ${
                              isExcludedHere
                                ? 'line-through text-slate-400'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {formatWithCommas(scaledCost)} ریال
                          </span>
                          {depth === 0 && onToggleExcludeSubItem && (
                            <button
                              type="button"
                              disabled={isPeriodLocked}
                              onClick={() => onToggleExcludeSubItem(subKey)}
                              title={
                                isExcludedHere
                                  ? 'بازگرداندن این ماده به محاسبه این فرمول'
                                  : 'حذف این ماده از محاسبه فقط در همین فرمول (بدون تغییر محصول مبدأ)'
                              }
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                isExcludedHere
                                  ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-200 dark:hover:bg-emerald-800/60'
                                  : 'text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40'
                              }`}
                            >
                              {isExcludedHere ? 'بازگردانی' : <Trash2 className="w-3 h-3" />}
                            </button>
                          )}
                        </div>
                      </div>
                      {nestedProd && !isExcludedHere && depth < 3 && (
                        <div className="pr-3 pt-0.5">
                          {renderLinkedFormulaTree(
                            nestedProd,
                            scaledQty,
                            subIng.linkedSourceStageId,
                            depth + 1,
                            nextVisited
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  };

  const toggleScrapRow = (stageId: string) => {
    setExpandedScrapStageIds((prev) => {
      const next = new Set(prev);
      if (next.has(stageId)) next.delete(stageId);
      else next.add(stageId);
      return next;
    });
  };

  // Save & convert to Formula + auto-create/update WIP products for stages marked saveAsWip
  const handleSave = () => {
    if (isPeriodLocked) {
      feedback.error('دوره مالی قفل است و امکان ثبت فرمول وجود ندارد.');
      return;
    }
    if (!selectedProduct) {
      feedback.warning('لطفاً ابتدا محصول هدف را انتخاب کنید.');
      return;
    }
    const hasAnyIngredient =
      stages.some((s) => (s.ingredients || []).length > 0) || packagingItems.length > 0;
    if (!hasAnyIngredient) {
      feedback.warning('حداقل یک ماده اولیه در یکی از مراحل وارد کنید.');
      return;
    }

    let nextProducts = [...(db.products || [])];
    let nextFormulas = [...(db.productFormulas || [])];
    const finalizedStages: ProductFormulaStage[] = [];

    for (const st of stages) {
      let linkedWipId = st.linkedWipProductId;
      if (st.saveAsWip && (st.ingredients || []).length > 0) {
        const existingWip = linkedWipId
          ? nextProducts.find((p) => p.periodId === activePeriodId && p.id === linkedWipId)
          : undefined;
        const wipName = `${st.name} (${selectedProduct.name})`;

        if (existingWip) {
          linkedWipId = existingWip.id;
        } else {
          const newWipId = nextSimpleId(nextProducts, 'prod');
          const wipProduct: Product = {
            id: newWipId,
            periodId: activePeriodId,
            name: wipName,
            code: `WIP-${newWipId.toUpperCase()}`,
            accountId: `WIP-${newWipId.toUpperCase()}`,
            barcode: '',
            categoryId: selectedProduct.categoryId,
            unit: 'کیلو',
            packageType: 'سلفون',
            qtyPerPackage: 1,
            weightPerPackage: 1,
            salePrice: 0,
            cogsPrice: 0,
            isWip: true,
          };
          nextProducts.push(wipProduct);
          linkedWipId = newWipId;
        }

        // Upsert pure-material formula for this WIP (strictly NO labor)
        const wipObj = nextProducts.find((p) => p.id === linkedWipId)!;
        const wipKey = getProductFormulaKey(wipObj);
        const existingWipFormulaIdx = nextFormulas.findIndex(
          (f) => f.periodId === activePeriodId && doesFormulaMatchProduct(f.productId, wipObj)
        );
        const wipStageCopy: ProductFormulaStage = {
          id: `${st.id}-wip`,
          name: st.name,
          ingredients: (st.ingredients || []).map((i) => ({ ...i })),
          outputWeight: st.outputWeight,
          outputQty: st.outputQty,
          scrapWeight: st.scrapWeight,
          scrapQty: st.scrapQty,
        };
        const wipFormulaPayload: ProductFormula = {
          id:
            existingWipFormulaIdx >= 0
              ? nextFormulas[existingWipFormulaIdx].id
              : nextSimpleId(nextFormulas, 'frm'),
          periodId: activePeriodId,
          productId: wipKey,
          name: `فرمول نیمه‌ساخته ${st.name}`,
          isActive: true,
          ingredients: syncFlatIngredientsFromStages([wipStageCopy], []),
          stages: [wipStageCopy],
          laborAllocationMode: 'none',
        };
        if (existingWipFormulaIdx >= 0) {
          nextFormulas[existingWipFormulaIdx] = wipFormulaPayload;
        } else {
          nextFormulas.push(wipFormulaPayload);
        }
      }

      finalizedStages.push({
        ...st,
        linkedWipProductId: st.saveAsWip ? linkedWipId : undefined,
      });
    }

    const batchScaled = buildBatchAndTargetFormulaData({
      stages: finalizedStages,
      packagingItems,
      isUnitBased,
      targetWeightInput: Number(targetWeightInput) || 1000,
      productWeight: selectedProduct.weight,
      totalAddedIngredientWeight,
      finalOutputWeight: preview.finalOutputWeight,
      finalOutputQty: preview.finalOutputQty,
    });

    if (batchScaled.missingBasis === 'outputWeight') {
      feedback.warning(
        'وزن واقعی خروجی مرحله آخر ثبت نشده است؛ فعلاً مقادیر بدون مقیاس‌دهی ذخیره می‌شوند. برای محاسبه دقیق‌تر آن را تکمیل کنید.'
      );
    } else if (batchScaled.missingBasis === 'outputQty') {
      feedback.warning(
        'تعداد سالم خروجی مرحله آخر ثبت نشده است؛ برای محاسبه دقیق بهای هر ۱ عدد، آن را وارد کنید.'
      );
    }

    const prodFormulaKey = getProductFormulaKey(selectedProduct);
    const existingIdx = nextFormulas.findIndex(
      (f) =>
        f.periodId === activePeriodId &&
        doesFormulaMatchProduct(f.productId, selectedProduct) &&
        (f.isActive || true)
    );

    const existingFormula = existingIdx >= 0 ? nextFormulas[existingIdx] : undefined;
    const lastStage = finalizedStages[finalizedStages.length - 1];
    const formulaPayload: ProductFormula = {
      id: existingFormula ? existingFormula.id : nextSimpleId(nextFormulas, 'frm'),
      periodId: activePeriodId,
      productId: prodFormulaKey,
      name:
        existingFormula && existingFormula.name
          ? existingFormula.name
          : 'فرمول اصلی',
      isActive: true,
      // Save Quick Workshop Entry ONLY into the Batch table (batchSpec + stages);
      // active BOM `ingredients` are preserved until the user explicitly clicks "انتقال به فرمول فعال".
      ingredients: existingFormula ? existingFormula.ingredients || [] : [],
      stages: finalizedStages,
      packagingItems: packagingItems.map((p) => ({ ...p, excludeFromBatchWeight: true })),
      laborAllocationMode: isTargetWip ? 'none' : laborMode,
      productionSectionId: productionSectionId || undefined,
      productLaborStaffCount: Number(productStaffCount) > 0 ? Number(productStaffCount) : undefined,
      productLaborMinutes: Number(productMinutes) > 0 ? Number(productMinutes) : undefined,
      batchSpec: {
        // Unscaled real full-batch quantities ready inside the Batch tab
        ingredients: batchScaled.rawBatchIngredients,
        outputWeight: batchScaled.finalOutputWeight || lastStage?.outputWeight || undefined,
        targetWeight: batchScaled.effectiveTargetWeight,
        wastagePercent: batchScaled.computedWastagePercent > 0 ? batchScaled.computedWastagePercent : undefined,
        updatedAt: new Date().toISOString(),
      },
    };

    if (existingIdx >= 0) {
      nextFormulas[existingIdx] = formulaPayload;
    } else {
      nextFormulas.push(formulaPayload);
    }

    onUpdateDb({
      ...db,
      products: nextProducts,
      productFormulas: nextFormulas,
    });

    feedback.success(
      `اطلاعات ورود سریع «${selectedProduct.name}» در جدول بچ ثبت شد؛ پس از بررسی، دکمه «انتقال به فرمول فعال» را بزنید تا به فرمول محصول منتقل و بچ ذخیره شود.`
    );
    onSavedToBatch?.(selectedProduct.id, formulaPayload.id);
    onClose();
  };

  return (
    <>
      <UnifiedModal
        open={open}
        onClose={onClose}
        title="ورود سریع فرم کارگاهی و فرمولاسیون چندمرحله‌ای"
        subtitle={`هم‌شکل با برگه چاپی کارگاه — محاسبه نرخ دستمزد بر مبنای ${PERSIAN_MONTHS[selectedMonth - 1]} ${toPersianDigits(selectedYear)}`}
        icon={<Layers className="w-5 h-5" />}
        maxWidthClass="max-w-[96vw] xl:max-w-[1400px]"
        footer={
          <div className="w-full flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-600 dark:text-slate-400 tabular-nums">
              {selectedProduct ? (
                <span>
                  بهای تمام‌شده کامل {isUnitBased ? 'هر ۱ عدد' : 'هر کیلوگرم'}:{' '}
                  <strong className="text-rose-600 dark:text-rose-400 text-sm">
                    {formatWithCommas(fullUnitCogs)} ریال
                  </strong>
                  {!isUnitBased && effectiveTargetWeightGrams !== 1000 && (
                    <span className="mr-2 text-slate-500 dark:text-slate-400">
                      (برای {formatWithCommas(effectiveTargetWeightGrams)} گرم: {formatWithCommas(fullTargetCogs)} ریال)
                    </span>
                  )}
                </span>
              ) : (
                <span>ابتدا محصول مورد نظر را انتخاب کنید</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <ErpButton variant="secondary" onClick={onClose}>
                انصراف
              </ErpButton>
              <ErpButton
                variant="primary"
                icon={<CheckCircle2 className="w-4 h-4" />}
                onClick={handleSave}
                disabled={isPeriodLocked || !selectedProduct}
              >
                ثبت در جدول بچ تولید
              </ErpButton>
            </div>
          </div>
        }
      >
        <div className="space-y-4 text-right" dir="rtl">
          {isPeriodLocked && (
            <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 text-xs font-bold flex items-center gap-2">
              <Lock className="w-4 h-4 shrink-0" />
              <span>این دوره مالی قفل است. نمایش فقط‌خواندنی فعال است و امکان ذخیره وجود ندارد.</span>
            </div>
          )}

          {/* Product Picker */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            {/* Left/Main Form Column */}
            <div className="lg:col-span-8 space-y-4">
              <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div>
                    <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200 mb-1">
                      محصول هدف
                    </label>
                    <SearchableSelect
                      options={productOptions}
                      value={targetProductId}
                      onChange={handleSelectProduct}
                      placeholder="نام یا کد محصول را انتخاب کنید..."
                    />
                  </div>
                  {selectedProduct && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
                        <span>نوع محاسبه:</span>
                        <span className="text-slate-900 dark:text-slate-100 truncate">
                          {isTargetWip
                            ? 'پایه مشترک (بدون دستمزد)'
                            : isUnitBased
                              ? 'عددی'
                              : 'وزنی (کیلو)'}
                        </span>
                      </div>

                      {isUnitBased ? (
                        <div className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2">
                          <span>مبنا: ۱ عدد</span>
                          {batchTargetMeta.effectiveTargetWeight ? (
                            <span className="tabular-nums text-[10px]">
                              ({formatWithCommas(Math.round(batchTargetMeta.effectiveTargetWeight))} گرم/عدد)
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1">
                          <label className="text-[10px] font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            وزن هدف فرمول (گرم):
                          </label>
                          <input
                            type="number"
                            min="1"
                            step="10"
                            value={targetWeightInput}
                            onChange={(e) => setTargetWeightInput(e.target.value)}
                            className="w-20 h-7 px-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-black text-center tabular-nums"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {selectedProduct && batchTargetMeta.missingBasis && totalAddedIngredientWeight > 0 && (
                  <div className="p-2.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/20 text-amber-800 dark:text-amber-200 text-[11px] font-bold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      {batchTargetMeta.missingBasis === 'outputQty'
                        ? 'برای محاسبه دقیق بهای هر ۱ عدد و مقیاس‌دهی خودکار فرمول، لطفاً «تعداد سالم خروجی» مرحله آخر را وارد کنید.'
                        : `برای مقیاس‌دهی دقیق فرمول به ${formatWithCommas(effectiveTargetWeightGrams)} گرم و محاسبه افت پخت، لطفاً «وزن واقعی سالم پس از فر» مرحله آخر را وارد کنید.`}
                    </span>
                  </div>
                )}
              </div>

              {/* Stages (defaults to a single calm stage) */}
              <div className="space-y-3">
                {stages.map((stage, sIdx) => {
                  const stageCalc = preview.stages[sIdx];
                  const showScrap = expandedScrapStageIds.has(stage.id);
                  const isLastStage = sIdx === stages.length - 1;

                  return (
                    <div
                      key={stage.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 space-y-3 shadow-xs"
                    >
                      {/* Stage header */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                          <span className="w-6 h-6 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-xs font-black flex items-center justify-center shrink-0 tabular-nums">
                            {toPersianDigits(sIdx + 1)}
                          </span>
                          <input
                            type="text"
                            value={stage.name}
                            onChange={(e) => updateStage(stage.id, { name: e.target.value })}
                            placeholder="مثلاً: پخت بیسکویت پایه، مربا و شکلات، تزیین"
                            className="flex-1 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800 text-xs font-black text-slate-900 dark:text-slate-100"
                          />
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setCopyModalTargetStageId(stage.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold hover:bg-indigo-100 dark:hover:bg-indigo-950/70 transition-colors cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            <span>+ افزودن از فرمول یا مرحله دیگر</span>
                          </button>

                          {stages.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removeStage(stage.id)}
                              title="حذف مرحله"
                              className="w-8 h-8 rounded-lg text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Ingredients list (reordered: Name | Quantity | Unit Price kg/unit only | Cost | Actions + Read-only Live Tree) */}
                      {(stage.ingredients || []).length > 0 && (
                        <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                          <table className="w-full text-xs">
                            <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
                              <tr>
                                <th className="py-2 px-2.5 text-right font-bold min-w-[190px]">
                                  ماده اولیه / محصول لینک‌شده
                                </th>
                                <th className="py-2 px-2 text-center font-bold w-44">مقدار</th>
                                <th className="py-2 px-2 text-center font-bold w-36">قیمت واحد (کیلو / عدد)</th>
                                <th className="py-2 px-2 text-left font-bold w-32">مبلغ مصرف (ریال)</th>
                                <th className="py-2 px-2 w-16 text-center font-bold">عملیات</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                              {(stage.ingredients || []).map((ing, iIdx) => {
                                const rowKey = `${stage.id}::${iIdx}`;
                                const info = stageCalc?.itemsBreakdown[iIdx]?.eval;
                                const isPreferProd = isLinkedFormulaItem(ing);
                                const matMeta = resolveWorkshopMaterialMeta(ing.rawMaterialId, isPreferProd);
                                const linkedProd =
                                  info?.linkedProductId
                                    ? periodProducts.find((p) => p.id === info.linkedProductId)
                                    : matMeta?.wipProduct;
                                const isLinkedRow = Boolean(
                                  linkedProd ||
                                    info?.isWip ||
                                    info?.isLinkedProduct ||
                                    isPreferProd
                                );
                                const isExpanded = isLinkedRow && expandedTreeKeys.has(rowKey);
                                const activeBasis: LinkedFormulaPriceBasis =
                                  ing.linkedPriceBasis || 'material_only';
                                const displayUnitLabel =
                                  info?.mainUnitLabel || matMeta?.unitLabel || 'کیلو';
                                const consumptionUnitLabel =
                                  info?.consumptionUnit || matMeta?.consumptionUnit || 'گرم';
                                const displayMainUnitPrice =
                                  info?.pricePerMainUnit && info.pricePerMainUnit > 0
                                    ? info.pricePerMainUnit
                                    : matMeta?.purchasePrice || 0;
                                const linkedStageLabel =
                                  linkedProd && ing.linkedSourceStageId
                                    ? periodFormulas
                                        .find(
                                          (f) =>
                                            doesFormulaMatchProduct(f.productId, linkedProd) && f.isActive
                                        )
                                        ?.stages?.find((s) => s.id === ing.linkedSourceStageId)?.name
                                    : undefined;

                                return (
                                  <React.Fragment key={rowKey}>
                                    <tr
                                      className={
                                        isLinkedRow
                                          ? 'bg-indigo-50/40 dark:bg-indigo-950/20'
                                          : undefined
                                      }
                                    >
                                      <td className="py-2 px-2.5 font-medium text-slate-800 dark:text-slate-100">
                                        <div className="space-y-1.5">
                                          <div className="flex items-center gap-1.5 flex-wrap">
                                            {isLinkedRow && (
                                              <button
                                                type="button"
                                                onClick={() => toggleTreeExpanded(rowKey)}
                                                title={
                                                  isExpanded
                                                    ? 'بستن جزئیات درختی'
                                                    : 'نمایش درختی فرمول'
                                                }
                                                className="w-5 h-5 rounded-md bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 inline-flex items-center justify-center shrink-0 hover:bg-indigo-200 dark:hover:bg-indigo-800 transition-colors cursor-pointer"
                                              >
                                                {isExpanded ? (
                                                  <ChevronDown className="w-3.5 h-3.5" />
                                                ) : (
                                                  <ChevronLeft className="w-3.5 h-3.5" />
                                                )}
                                              </button>
                                            )}
                                            <span className="font-bold">
                                              {info?.label || ing.rawMaterialId}
                                            </span>
                                            {isLinkedRow && (
                                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-100/90 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 text-[9.5px] font-bold">
                                                <Link2 className="w-2.5 h-2.5" />
                                                <span>
                                                  {linkedStageLabel
                                                    ? `لینک مرحله: ${linkedStageLabel}`
                                                    : 'لینک زنده درختی'}
                                                </span>
                                              </span>
                                            )}
                                          </div>
                                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                                            {isLinkedRow && (
                                              <div className="flex items-center gap-1.5 pr-6">
                                                <span className="text-[10px] text-slate-500 dark:text-slate-400">
                                                  مبنای قیمت:
                                                </span>
                                                <select
                                                  disabled={isPeriodLocked}
                                                  value={activeBasis}
                                                  onChange={(e) => {
                                                    const nextBasis = e.target
                                                      .value as LinkedFormulaPriceBasis;
                                                    const next = [...(stage.ingredients || [])];
                                                    next[iIdx] = {
                                                      ...next[iIdx],
                                                      linkedPriceBasis: nextBasis,
                                                    };
                                                    updateStage(stage.id, { ingredients: next });
                                                  }}
                                                  className="h-7 px-2 rounded-md border border-indigo-200 dark:border-indigo-700 bg-white dark:bg-slate-900 text-[10.5px] font-bold text-slate-800 dark:text-slate-100 cursor-pointer disabled:opacity-50"
                                                >
                                                  <option value="material_only">
                                                    صرفاً مواد اولیه
                                                  </option>
                                                  <option value="full_cogs">
                                                    مواد + حقوق و سربار
                                                  </option>
                                                  <option value="sale_price">
                                                    قیمت فروش محصول
                                                  </option>
                                                </select>
                                              </div>
                                            )}

                                            <label
                                              className={`inline-flex items-center gap-1.5 text-[10.5px] font-bold cursor-pointer select-none px-1.5 py-0.5 rounded border transition-colors ${
                                                ing.excludeFromBatchWeight
                                                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300'
                                                  : 'bg-transparent border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                                              } ${isPeriodLocked ? 'opacity-50 cursor-not-allowed' : ''}`}
                                              title="در صورت فعال بودن، فقط هزینه ریالی این کالا در فرمول لحاظ می‌شود و به وزن ورودی مرحله اضافه نمی‌شود."
                                            >
                                              <input
                                                type="checkbox"
                                                disabled={isPeriodLocked}
                                                checked={Boolean(ing.excludeFromBatchWeight)}
                                                onChange={(e) => {
                                                  const checked = e.target.checked;
                                                  const next = [...(stage.ingredients || [])];
                                                  const updatedItem: ProductFormulaItem = {
                                                    ...next[iIdx],
                                                  };
                                                  if (checked) {
                                                    updatedItem.excludeFromBatchWeight = true;
                                                  } else {
                                                    delete updatedItem.excludeFromBatchWeight;
                                                  }
                                                  next[iIdx] = updatedItem;
                                                  updateStage(stage.id, { ingredients: next });
                                                }}
                                                className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                                              />
                                              <span>
                                                {ing.excludeFromBatchWeight
                                                  ? 'بدون تأثیر وزن (فقط ریالی)'
                                                  : 'بدون تأثیر وزن'}
                                              </span>
                                            </label>
                                          </div>
                                        </div>
                                      </td>

                                      {/* 2. Quantity (larger input so full number is clearly visible) */}
                                      <td className="py-2 px-2 text-center">
                                        <div className="inline-flex items-center gap-1.5">
                                          <input
                                            type="number"
                                            min="0"
                                            step="any"
                                            value={ing.quantity}
                                            onChange={(e) => {
                                              const next = [...(stage.ingredients || [])];
                                              next[iIdx] = {
                                                ...next[iIdx],
                                                quantity: Number(e.target.value) || 0,
                                              };
                                              updateStage(stage.id, { ingredients: next });
                                            }}
                                            className="w-28 sm:w-32 h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-center text-sm font-black text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-500"
                                          />
                                          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                            {consumptionUnitLabel}
                                          </span>
                                        </div>
                                      </td>

                                      {/* 3. Unit Price (ONLY per kg for weighted items, per unit for countable items — NO per-gram line) */}
                                      <td className="py-2 px-2 text-center whitespace-nowrap">
                                        <div className="font-bold text-emerald-700 dark:text-emerald-400 text-xs">
                                          {formatWithCommas(Math.round(displayMainUnitPrice))}{' '}
                                          <span className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                                            / {displayUnitLabel}
                                          </span>
                                        </div>
                                      </td>

                                      {/* 4. Line Consumption Cost */}
                                      <td className="py-2 px-2 text-left font-black text-slate-800 dark:text-slate-100 whitespace-nowrap">
                                        {formatWithCommas(Math.round(info?.totalCost || 0))}
                                      </td>

                                      {/* 5. Actions */}
                                      <td className="py-2 px-1 text-center">
                                        <div className="inline-flex items-center justify-center gap-1">
                                          {!isLinkedRow &&
                                            !matMeta?.isWip &&
                                            matMeta?.rawItem &&
                                            onQuickEditItem && (
                                              <button
                                                type="button"
                                                disabled={isPeriodLocked}
                                                onClick={() => onQuickEditItem(matMeta.rawItem!)}
                                                title="ویرایش سریع شناسنامه و کالیبراسیون کالا"
                                                className="p-1 rounded-md text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                              >
                                                <Edit className="w-3.5 h-3.5" />
                                              </button>
                                            )}
                                          <button
                                            type="button"
                                            onClick={() => removeIngredientFromStage(stage.id, iIdx)}
                                            title="حذف از مرحله"
                                            className="p-1 rounded-md text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                                          >
                                            <Trash2 className="w-3.5 h-3.5" />
                                          </button>
                                        </div>
                                      </td>
                                    </tr>

                                    {/* Live sub-formula tree row (per-formula exclusion without mutating source) */}
                                    {isLinkedRow && isExpanded && linkedProd && (
                                      <tr className="bg-indigo-50/25 dark:bg-slate-950/50">
                                        <td colSpan={5} className="px-3 py-2.5">
                                          <div className="space-y-1.5">
                                            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                                              <span>
                                                زیرفرمول زنده «{linkedProd.name}» (مقیاس‌شده برای{' '}
                                                {formatWithCommas(ing.quantity)} {consumptionUnitLabel})
                                                {ing.excludedLinkedKeys && ing.excludedLinkedKeys.length > 0 && (
                                                  <span className="mr-1.5 text-rose-600 dark:text-rose-400">
                                                    · {toPersianDigits(ing.excludedLinkedKeys.length)} ردیف حذف‌شده فقط در این فرمول
                                                  </span>
                                                )}
                                              </span>
                                              <span className="text-slate-500 dark:text-slate-400 font-normal">
                                                با دکمه سطل زباله می‌توانید هر ردیف را فقط در همین فرمول حذف کنید (محصول مبدأ تغییر نمی‌کند)
                                              </span>
                                            </div>
                                            {renderLinkedFormulaTree(
                                              linkedProd,
                                              ing.quantity,
                                              ing.linkedSourceStageId,
                                              0,
                                              new Set(),
                                              ing.excludedLinkedKeys,
                                              (subKey) => {
                                                const next = [...(stage.ingredients || [])];
                                                const curKeys = new Set<string>(next[iIdx].excludedLinkedKeys || []);
                                                if (curKeys.has(subKey)) curKeys.delete(subKey);
                                                else curKeys.add(subKey);
                                                const updatedArr: string[] = Array.from(curKeys);
                                                const updatedItem: ProductFormulaItem = { ...next[iIdx] };
                                                if (updatedArr.length > 0) {
                                                  updatedItem.excludedLinkedKeys = updatedArr;
                                                } else {
                                                  delete updatedItem.excludedLinkedKeys;
                                                }
                                                next[iIdx] = updatedItem;
                                                updateStage(stage.id, { ingredients: next });
                                              }
                                            )}
                                          </div>
                                        </td>
                                      </tr>
                                    )}
                                  </React.Fragment>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {/* Quick add ingredient bar + Selected Material Info Strip */}
                      <div className="space-y-2">
                        {(() => {
                          const draftMatKey = draftMatByStage[stage.id] || '';
                          const draftMeta = resolveWorkshopMaterialMeta(draftMatKey);
                          return (
                            <>
                              <div className="grid grid-cols-1 sm:grid-cols-[1fr_155px_auto] gap-2 items-center">
                                <SearchableSelect
                                  options={materialOptions}
                                  value={draftMatKey}
                                  onChange={(val) => setDraftMatByStage((p) => ({ ...p, [stage.id]: val }))}
                                  placeholder="افزودن ماده اولیه یا پایه مشترک..."
                                  searchPlaceholder="جستجو بر اساس نام، کد یا واحد..."
                                />
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  placeholder={`مقدار (${draftMeta?.consumptionUnit || 'گرم'})`}
                                  value={draftQtyByStage[stage.id] || ''}
                                  onChange={(e) => setDraftQtyByStage((p) => ({ ...p, [stage.id]: e.target.value }))}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      addIngredientToStage(stage.id);
                                    }
                                  }}
                                  className="h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-bold text-center tabular-nums"
                                />
                                <ErpButton
                                  variant="secondary"
                                  size="sm"
                                  icon={<Plus className="w-3.5 h-3.5" />}
                                  onClick={() => addIngredientToStage(stage.id)}
                                >
                                  افزودن
                                </ErpButton>
                              </div>
                              <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-700 dark:text-amber-400 cursor-pointer select-none">
                                <input
                                  type="checkbox"
                                  checked={Boolean(draftExcludeWeightByStage[stage.id])}
                                  onChange={(e) =>
                                    setDraftExcludeWeightByStage((p) => ({
                                      ...p,
                                      [stage.id]: e.target.checked,
                                    }))
                                  }
                                  className="rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                                />
                                <span>بدون تأثیر وزن در این مرحله (فقط ریالی — مانند لیبل، خلال، کاغذ کپسول، سلفون میانی و…)</span>
                              </label>
                              {renderSelectedMaterialBar(draftMeta)}
                            </>
                          );
                        })()}
                      </div>

                      {/* Output weight / qty row (STRICTLY standalone for this stage) */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-slate-100 dark:border-slate-800">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                            وزن واقعی سالم پس از فر / این مرحله (گرم) — فقط همین مرحله
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            placeholder={
                              stageCalc && stageCalc.addedIngredientWeight > 0
                                ? `ورودی این مرحله: ${Math.round(stageCalc.addedIngredientWeight)} گرم`
                                : 'مثلاً 850'
                            }
                            value={stage.outputWeight ?? ''}
                            onChange={(e) =>
                              updateStage(stage.id, {
                                outputWeight: e.target.value === '' ? undefined : Number(e.target.value),
                              })
                            }
                            className="w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800 text-xs tabular-nums"
                          />
                        </div>

                        {(isUnitBased || isLastStage) && isUnitBased && (
                          <div>
                            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                              تعداد سالم خروجی (برای کالای عددی)
                            </label>
                            <input
                              type="number"
                              min="0"
                              placeholder="مثلاً 20"
                              value={stage.outputQty ?? ''}
                              onChange={(e) =>
                                updateStage(stage.id, {
                                  outputQty: e.target.value === '' ? undefined : Number(e.target.value),
                                })
                              }
                              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800 text-xs tabular-nums"
                            />
                          </div>
                        )}
                      </div>

                      {/* Progressive Disclosure toggles */}
                      <div className="flex flex-wrap items-center gap-3 text-[11px]">
                        <button
                          type="button"
                          onClick={() => toggleScrapRow(stage.id)}
                          className="font-bold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                        >
                          {showScrap ? 'بستن بخش خراب‌شده / شکسته' : '+ ثبت مقدار خراب‌شده / شکسته'}
                        </button>

                        <label className="inline-flex items-center gap-1.5 font-bold text-indigo-700 dark:text-indigo-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={Boolean(stage.saveAsWip)}
                            onChange={(e) => updateStage(stage.id, { saveAsWip: e.target.checked })}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <span>ذخیره به‌عنوان پایه مشترک / نیمه‌ساخته</span>
                        </label>
                      </div>

                      {showScrap && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-2.5 rounded-lg bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/60">
                          <div>
                            <label className="block text-[11px] font-bold text-amber-800 dark:text-amber-300 mb-1">
                              وزن خراب‌شده / شکسته / سوخته (گرم)
                            </label>
                            <input
                              type="number"
                              min="0"
                              value={stage.scrapWeight ?? ''}
                              onChange={(e) =>
                                updateStage(stage.id, {
                                  scrapWeight: e.target.value === '' ? undefined : Number(e.target.value),
                                })
                              }
                              className="w-full h-8 px-2 rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-xs tabular-nums"
                            />
                          </div>
                          {isUnitBased && (
                            <div>
                              <label className="block text-[11px] font-bold text-amber-800 dark:text-amber-300 mb-1">
                                تعداد خراب‌شده / شکسته
                              </label>
                              <input
                                type="number"
                                min="0"
                                value={stage.scrapQty ?? ''}
                                onChange={(e) =>
                                  updateStage(stage.id, {
                                    scrapQty: e.target.value === '' ? undefined : Number(e.target.value),
                                  })
                                }
                                className="w-full h-8 px-2 rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-xs tabular-nums"
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {/* Per-stage labor inputs (only shown when laborMode === 'per_stage' and NOT WIP) */}
                      {!isTargetWip && laborMode === 'per_stage' && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700">
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500 mb-1">زیربخش تولید</label>
                            <SearchableSelect
                              options={sectionOptions}
                              value={stage.laborSectionId || ''}
                              onChange={(v) => updateStage(stage.id, { laborSectionId: v || undefined })}
                              placeholder="زیربخش..."
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500 mb-1">تعداد نفرات</label>
                            <input
                              type="number"
                              min="0"
                              value={stage.laborStaffCount ?? ''}
                              onChange={(e) =>
                                updateStage(stage.id, {
                                  laborStaffCount: e.target.value === '' ? undefined : Number(e.target.value),
                                })
                              }
                              className="w-full h-10 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-center tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-500 mb-1">مدت زمان (دقیقه)</label>
                            <input
                              type="number"
                              min="0"
                              value={stage.laborMinutes ?? ''}
                              onChange={(e) =>
                                updateStage(stage.id, {
                                  laborMinutes: e.target.value === '' ? undefined : Number(e.target.value),
                                })
                              }
                              className="w-full h-10 px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-center tabular-nums"
                            />
                          </div>
                        </div>
                      )}

                      {/* Live per-stage summary strip */}
                      {stageCalc && (stageCalc.inputWeight > 0 || stageCalc.outputWeight > 0 || stageCalc.addedMaterialCost > 0) && (() => {
                        const excludedCount = (stage.ingredients || []).filter((i) => i.excludeFromBatchWeight).length;
                        const hasOutputOverInput =
                          stage.outputWeight !== undefined &&
                          stage.outputWeight > 0 &&
                          stageCalc.inputWeight > 0 &&
                          stage.outputWeight > stageCalc.inputWeight;
                        const stageCostPerKg =
                          stageCalc.outputWeight > 0
                            ? stageCalc.addedMaterialCost / (stageCalc.outputWeight / 1000)
                            : 0;
                        return (
                          <div className="space-y-1.5 pt-2 border-t border-dashed border-slate-200 dark:border-slate-700">
                            {hasOutputOverInput && (
                              <div className="p-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 text-[11px] font-bold flex items-center gap-1.5">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  وزن خروجی ({formatWithCommas(Math.round(stage.outputWeight || 0))} گرم) بیشتر از وزن ورودی همین مرحله ({formatWithCommas(Math.round(stageCalc.inputWeight))} گرم) است؛ لطفاً مقادیر را بررسی کنید.
                                </span>
                              </div>
                            )}
                            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-1.5 rounded-lg bg-slate-50/90 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 p-2 text-[10px] tabular-nums">
                              <div>
                                <div className="text-slate-500 dark:text-slate-400">وزن ورودی این مرحله</div>
                                <div className="font-black text-slate-800 dark:text-slate-100">
                                  {formatWithCommas(Math.round(stageCalc.inputWeight))} گرم
                                </div>
                                {excludedCount > 0 && (
                                  <div className="text-[9.5px] font-bold text-amber-700 dark:text-amber-400">
                                    ({toPersianDigits(excludedCount)} قلم بدون تأثیر وزن)
                                  </div>
                                )}
                              </div>
                              <div>
                                <div className="text-slate-500 dark:text-slate-400">هزینه مواد مرحله</div>
                                <div className="font-black text-slate-800 dark:text-slate-100">
                                  {formatWithCommas(Math.round(stageCalc.addedMaterialCost))} ریال
                                </div>
                              </div>
                              <div>
                                <div className="text-slate-500 dark:text-slate-400">
                                  {isUnitBased && stageCalc.outputQty > 0 ? 'تعداد / وزن سالم این مرحله' : 'خروجی سالم این مرحله'}
                                </div>
                                <div className="font-black text-emerald-700 dark:text-emerald-400">
                                  {isUnitBased && stageCalc.outputQty > 0
                                    ? `${formatWithCommas(stageCalc.outputQty)} عدد`
                                    : `${formatWithCommas(Math.round(stageCalc.outputWeight))} گرم`}
                                  {isUnitBased && stageCalc.outputQty > 0 && stageCalc.outputWeight > 0 && (
                                    <span className="mr-1 font-bold text-[9px] text-emerald-600/80 dark:text-emerald-300/80">
                                      ({formatWithCommas(Math.round(stageCalc.outputWeight))} گرم)
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div>
                                <div className="text-slate-500 dark:text-slate-400">افت طبیعی پخت</div>
                                <div className="font-black text-sky-700 dark:text-sky-400">
                                  {formatWithCommas(Math.round(stageCalc.naturalLossWeight))} گرم ({toPersianDigits(stageCalc.naturalLossPercent.toFixed(1))}٪)
                                </div>
                              </div>
                              <div>
                                <div className="text-slate-500 dark:text-slate-400">خراب‌شده / شکسته</div>
                                <div className="font-black text-amber-700 dark:text-amber-400">
                                  {isUnitBased && stageCalc.scrapQty > 0
                                    ? `${toPersianDigits(stageCalc.scrapQty)} عدد`
                                    : `${formatWithCommas(Math.round(stageCalc.scrapWeight))} گرم (${toPersianDigits(stageCalc.scrapPercent.toFixed(1))}٪)`}
                                </div>
                              </div>
                              <div>
                                <div className="text-slate-500 dark:text-slate-400">بهای هر کیلو این مرحله</div>
                                <div className="font-black text-rose-700 dark:text-rose-400">
                                  {stageCostPerKg > 0 ? `${formatWithCommas(Math.round(stageCostPerKg))} ریال` : '—'}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  );
                })}

                <div className="flex flex-wrap items-center gap-2">
                  <ErpButton variant="secondary" size="sm" icon={<Plus className="w-3.5 h-3.5" />} onClick={addStage}>
                    + افزودن مرحله دیگر
                  </ErpButton>
                  {!showPackaging && (
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      icon={<Package className="w-3.5 h-3.5" />}
                      onClick={() => setShowPackaging(true)}
                    >
                      + بسته‌بندی مصرف‌شده در بچ
                    </ErpButton>
                  )}
                </div>
              </div>

              {/* Packaging section (Progressive Disclosure — never affects batch weight!) */}
              {showPackaging && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/30 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                      <Package className="w-4 h-4 text-slate-500" />
                      <span>بسته‌بندی مصرف‌شده در همین بچ (فقط ریالی — روی وزن اثر ندارد)</span>
                    </div>
                  </div>
                  {packagingItems.length > 0 && (
                    <div className="space-y-1">
                      {packagingItems.map((pkg, idx) => {
                        const evalInfo = preview.packagingBreakdown[idx]?.eval;
                        const pkgMeta = resolveWorkshopMaterialMeta(pkg.rawMaterialId);
                        return (
                          <div
                            key={idx}
                            className="flex flex-wrap items-center justify-between gap-2 text-xs bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 tabular-nums"
                          >
                            <div className="min-w-0">
                              <div className="font-medium truncate">{evalInfo?.label || pkg.rawMaterialId}</div>
                              {pkgMeta && (
                                <div className="text-[10px] text-emerald-700 dark:text-emerald-400">
                                  {formatWithCommas(Math.round(pkgMeta.purchasePrice))} ریال / {pkgMeta.unitLabel}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-2.5 shrink-0">
                              <span className="text-slate-500">
                                {toPersianDigits(pkg.quantity)} {evalInfo?.consumptionUnit || pkgMeta?.consumptionUnit || 'عدد'}
                              </span>
                              <span className="font-bold">{formatWithCommas(Math.round(evalInfo?.totalCost || 0))} ریال</span>
                              {!pkgMeta?.isWip && pkgMeta?.rawItem && onQuickEditItem && (
                                <button
                                  type="button"
                                  disabled={isPeriodLocked}
                                  onClick={() => onQuickEditItem(pkgMeta.rawItem!)}
                                  title="ویرایش سریع شناسنامه و کالیبراسیون کالا"
                                  className="p-1 rounded-md text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                >
                                  <Edit className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setPackagingItems((prev) => prev.filter((_, i) => i !== idx))}
                                title="حذف قلم بسته‌بندی"
                                className="p-1 rounded-md text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div className="space-y-2">
                    {(() => {
                      const draftPkgMeta = resolveWorkshopMaterialMeta(draftPkgMat);
                      return (
                        <>
                          <div className="grid grid-cols-1 sm:grid-cols-[1fr_155px_auto] gap-2 items-center">
                            <SearchableSelect
                              options={materialOptions}
                              value={draftPkgMat}
                              onChange={setDraftPkgMat}
                              placeholder="جعبه، لیبل، سلفون..."
                              searchPlaceholder="جستجو بر اساس نام، کد یا واحد..."
                            />
                            <input
                              type="number"
                              min="0"
                              step="any"
                              placeholder={`مقدار (${draftPkgMeta?.consumptionUnit || 'عدد'})`}
                              value={draftPkgQty}
                              onChange={(e) => setDraftPkgQty(e.target.value)}
                              className="h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-bold text-center tabular-nums"
                            />
                            <ErpButton variant="secondary" size="sm" icon={<Plus className="w-3.5 h-3.5" />} onClick={addPackagingItem}>
                              افزودن
                            </ErpButton>
                          </div>
                          {renderSelectedMaterialBar(draftPkgMeta)}
                        </>
                      );
                    })()}
                  </div>
                </div>
              )}

              {/* Direct Labor Section (strictly hidden/zero for WIP) */}
              {!isTargetWip && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-rose-500" />
                      <span>دستمزد مستقیم تولید (فقط روی محصول نهایی — بدون دوباره‌شماری)</span>
                    </div>
                    <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px]">
                      {(
                        [
                          { id: 'none', label: 'بدون دستمزد' },
                          { id: 'product', label: 'کلی محصول' },
                          { id: 'per_stage', label: 'تفکیک هر مرحله' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setLaborMode(opt.id)}
                          className={`px-2.5 py-1 rounded-md font-bold cursor-pointer transition-colors ${
                            laborMode === opt.id
                              ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {laborMode === 'product' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          زیربخش تولید
                        </label>
                        <SearchableSelect
                          options={sectionOptions}
                          value={productionSectionId}
                          onChange={setProductionSectionId}
                          placeholder="انتخاب زیربخش (مثلاً خشک‌کاری)..."
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          تعداد نفرات
                        </label>
                        <input
                          type="number"
                          min="0"
                          placeholder="مثلاً 2"
                          value={productStaffCount}
                          onChange={(e) => setProductStaffCount(e.target.value)}
                          className="w-full h-10 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800 text-xs text-center tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          مدت زمان کل بچ (دقیقه)
                        </label>
                        <input
                          type="number"
                          min="0"
                          placeholder="مثلاً 45"
                          value={productMinutes}
                          onChange={(e) => setProductMinutes(e.target.value)}
                          className="w-full h-10 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800 text-xs text-center tabular-nums"
                        />
                      </div>
                    </div>
                  )}

                  {laborMode !== 'none' && preview.warnings.length > 0 && (
                    <div className="space-y-1.5">
                      {preview.warnings.map((w, idx) => (
                        <div
                          key={idx}
                          className={`p-2.5 rounded-lg text-[11px] font-bold flex items-start gap-2 border ${
                            w.level === 'danger'
                              ? 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
                              : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                          }`}
                        >
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>
                            {w.stageName ? `${w.stageName}: ` : ''}
                            {w.message}
                          </span>
                        </div>
                      ))}
                      {preview.warnings.some((w) => w.level === 'danger') && (
                        <div className="flex items-center gap-2 pt-1">
                          <span className="text-[11px] text-slate-600 dark:text-slate-400 whitespace-nowrap">
                            نرخ دستی هر نفر-دقیقه (اختیاری):
                          </span>
                          <div className="w-36">
                            <RialInput
                              value={manualFallbackRate}
                              onValueChange={(num) => setManualFallbackRate(num)}
                              hideZero
                              placeholder="ریال / دقیقه"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right Column: Live Transparent Summary Panel */}
            <aside className="lg:col-span-4 space-y-3 lg:sticky lg:top-0">
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 p-4 space-y-3 tabular-nums">
                <h4 className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-rose-500" />
                  <span>پیش‌نمایش زنده بهای تمام‌شده</span>
                </h4>

                {/* Per-stage breakdown */}
                <div className="space-y-2">
                  {preview.stages.map((st, idx) => (
                    <div
                      key={st.stageId}
                      className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-2.5 text-[11px] space-y-1"
                    >
                      <div className="font-black text-slate-800 dark:text-slate-100 truncate">
                        {toPersianDigits(idx + 1)}. {st.stageName}
                      </div>
                      <div className="flex justify-between text-slate-500 dark:text-slate-400">
                        <span>وزن ورودی:</span>
                        <span>{formatWithCommas(Math.round(st.inputWeight))} گرم</span>
                      </div>
                      <div className="flex justify-between text-slate-500 dark:text-slate-400">
                        <span>خروجی سالم:</span>
                        <span className="font-bold text-emerald-700 dark:text-emerald-400">
                          {formatWithCommas(Math.round(st.outputWeight))} گرم
                        </span>
                      </div>
                      {st.naturalLossWeight > 0 && (
                        <div className="flex justify-between text-sky-700 dark:text-sky-400">
                          <span>افت طبیعی پخت:</span>
                          <span>
                            {formatWithCommas(Math.round(st.naturalLossWeight))} گرم ({toPersianDigits(st.naturalLossPercent.toFixed(1))}٪)
                          </span>
                        </div>
                      )}
                      {st.scrapWeight > 0 && (
                        <div className="flex justify-between text-amber-700 dark:text-amber-400">
                          <span>خراب‌شده / شکسته:</span>
                          <span>
                            {formatWithCommas(Math.round(st.scrapWeight))} گرم ({toPersianDigits(st.scrapPercent.toFixed(1))}٪)
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between text-slate-700 dark:text-slate-200 font-bold pt-1 border-t border-slate-100 dark:border-slate-800">
                        <span>هزینه مواد مرحله:</span>
                        <span>{formatWithCommas(Math.round(st.addedMaterialCost))} ریال</span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Totals (batch & unit breakdown) */}
                <div className="pt-2 border-t border-slate-200 dark:border-slate-700 space-y-1.5 text-xs">
                  <div className="flex justify-between text-slate-600 dark:text-slate-300 font-bold">
                    <span>جمع خروجی سالم مراحل:</span>
                    <span className="text-emerald-700 dark:text-emerald-400">
                      {formatWithCommas(Math.round(preview.finalOutputWeight))} گرم
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-300">
                    <span>جمع مواد اولیه بچ:</span>
                    <span>{formatWithCommas(Math.round(preview.totalMaterialCostBatch - preview.packagingCost))} ریال</span>
                  </div>
                  {preview.packagingCost > 0 && (
                    <div className="flex justify-between text-slate-600 dark:text-slate-300">
                      <span>بسته‌بندی / لیبل (فقط ریالی):</span>
                      <span>{formatWithCommas(Math.round(preview.packagingCost))} ریال</span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-600 dark:text-slate-300">
                    <span className="flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      دستمزد مستقیم بچ:
                    </span>
                    <span>{formatWithCommas(Math.round(preview.totalLaborCostBatch))} ریال</span>
                  </div>
                  {!isTargetWip && preview.productLaborRate && laborMode === 'product' && (
                    <div className="text-[10px] text-slate-500 dark:text-slate-400">
                      منبع نرخ: {preview.productLaborRate.sourceLabel}
                    </div>
                  )}
                  <div className="flex justify-between font-black text-slate-900 dark:text-white pt-1.5 border-t border-slate-200 dark:border-slate-700">
                    <span>جمع مواد و دستمزد مستقیم بچ:</span>
                    <span>{formatWithCommas(Math.round(preview.totalCostBatch))} ریال</span>
                  </div>

                  {/* Per-unit (1 kg or 1 unit) complete COGS components */}
                  <div className="mt-2 pt-2 border-t border-dashed border-slate-300 dark:border-slate-600 space-y-1 text-[11px]">
                    <div className="font-black text-slate-700 dark:text-slate-200 mb-1">
                      ترکیب بهای تمام‌شده ({isUnitBased ? 'هر ۱ عدد' : 'هر کیلوگرم'}):
                    </div>
                    <div className="flex justify-between text-slate-600 dark:text-slate-300">
                      <span>مواد و بسته‌بندی:</span>
                      <span>{formatWithCommas(Math.round(preview.unitMaterialCost))} ریال</span>
                    </div>
                    <div className="flex justify-between text-slate-600 dark:text-slate-300">
                      <span>دستمزد مستقیم:</span>
                      <span>{formatWithCommas(Math.round(isTargetWip ? 0 : preview.unitLaborCost))} ریال</span>
                    </div>
                    <div className="flex justify-between text-slate-600 dark:text-slate-300">
                      <span>حقوق مشترک برآوردی (ماه جاری):</span>
                      <span>{formatWithCommas(Math.round(poolEstimate.sharedLabor))} ریال</span>
                    </div>
                    <div className="flex justify-between text-slate-600 dark:text-slate-300">
                      <span>سربار برآوردی (ماه جاری):</span>
                      <span>{formatWithCommas(Math.round(poolEstimate.overheadCost))} ریال</span>
                    </div>
                  </div>
                </div>

                {/* Highlight final unit cost */}
                <div className="rounded-xl bg-rose-600 text-white p-3 text-center space-y-1">
                  <div className="text-[11px] font-bold opacity-90 flex items-center justify-center gap-1">
                    <Scale className="w-3.5 h-3.5" />
                    <span>
                      بهای تمام‌شده نهایی ({isUnitBased ? 'هر ۱ عدد' : `${formatWithCommas(effectiveTargetWeightGrams)} گرم`})
                    </span>
                  </div>
                  <div className="text-xl font-black">
                    {formatWithCommas(fullTargetCogs)} <span className="text-xs font-bold">ریال</span>
                  </div>
                  {!isUnitBased && effectiveTargetWeightGrams !== 1000 && (
                    <div className="text-[10px] font-bold opacity-90">
                      معادل هر کیلوگرم: {formatWithCommas(fullUnitCogs)} ریال
                    </div>
                  )}
                  <div className="text-[10px] opacity-85">
                    {isUnitBased
                      ? `مبنای تقسیم: ${toPersianDigits(preview.finalOutputQty || 0)} عدد سالم`
                      : `مبنای تقسیم: ${formatWithCommas(Math.round(preview.finalOutputWeight))} گرم سالم`}
                  </div>
                </div>

                {/* Current sale price & gross margin preview */}
                {currentSalePrice > 0 && (
                  <div
                    className={`rounded-xl border p-2.5 text-[11px] space-y-1 ${
                      grossMarginRial >= 0
                        ? 'bg-emerald-50/80 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                        : 'bg-red-50/80 dark:bg-red-950/30 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
                    }`}
                  >
                    <div className="flex justify-between font-bold">
                      <span>قیمت فروش فعلی ({isUnitBased ? 'هر عدد' : 'هر کیلو'}):</span>
                      <span>{formatWithCommas(currentSalePrice)} ریال</span>
                    </div>
                    <div className="flex justify-between font-black">
                      <span>حاشیه سود ناخالص برآوردی:</span>
                      <span>
                        {formatWithCommas(grossMarginRial)} ریال ({toPersianDigits(grossMarginPercent.toFixed(1))}٪)
                      </span>
                    </div>
                  </div>
                )}

                {selectedProduct && !batchTargetMeta.missingBasis && (
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 text-center">
                    {isUnitBased
                      ? `تب فرمول به‌صورت خودکار به ۱ عدد مقیاس‌دهی می‌شود (ضریب ${toPersianDigits(batchTargetMeta.scaleFactor.toFixed(3))}).`
                      : `تب فرمول به ${formatWithCommas(effectiveTargetWeightGrams)} گرم مقیاس‌دهی می‌شود؛ مقادیر واقعی بچ در مشخصات بچ محفوظ می‌ماند.`}
                  </div>
                )}
              </div>
            </aside>
          </div>
        </div>
      </UnifiedModal>

      {/* Nested Copy / Flatten / Scale Modal */}
      <CopyFormulaOrStageModal
        open={Boolean(copyModalTargetStageId)}
        onClose={() => setCopyModalTargetStageId(null)}
        periodId={activePeriodId}
        targetProductId={targetProductId}
        targetProductName={selectedProduct?.name}
        products={periodProducts}
        formulas={periodFormulas}
        items={periodItems}
        conversions={periodConversions}
        resolveRawPrice={resolveRawPrice}
        wipCostMap={wipCostMap}
        wipMaterialCostMap={wipMaterialCostMap}
        onApply={handleApplyCopy}
      />
    </>
  );
};

export default WorkshopMultiStageFormulaModal;
