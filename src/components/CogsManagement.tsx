/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo } from 'react';
import { useErpFeedback } from './ui/ToastContext';
import { RialInput } from './ui/RialInput';
import { motion, AnimatePresence } from 'motion/react';
import { 
  AppDatabase, Product, ProductSale, Item, ItemRecipeConsumptionUnit, ProductFormula, ProductFormulaItem, ProductFormulaBatchSpec, UnitConversion, DailyProductionSegment, PayrollItem, PersonnelAllocation, Department, ProductCategory, ProductSupplyType
} from '../types';
import SearchableSelect from './SearchableSelect';
import { 
  toPersianDigits, formatWithCommas, parseNumber, downloadCSV, printElement, matchPersianString, getTodayJalali, getFiscalYearFromPeriod, getDefaultYearMonthFromPeriod, toEnglishDigits,
  normalizeAccountingCode, getProductFormulaKey, getMaterialFormulaKey, doesFormulaMatchProduct, doesIngredientMatchMaterial
} from '../utils/persianUtils';
import { decodeFileBuffer, parseCSVText } from '../utils/csvUtils';
import { 
  Plus, Search, Trash2, Copy, RefreshCcw, HelpCircle, Settings, Calculator, 
  CheckCircle, AlertCircle, Edit, DollarSign, ArrowLeftRight, TrendingUp, 
  TrendingDown, FileSpreadsheet, Percent, Info, Layers, Users, Building, 
  ShieldAlert, Activity, Coffee, ArrowUpRight, Upload, Check, Clock,
  Printer, PieChart, BarChart3, AlertTriangle, Scale, X, Save, CheckSquare,
  ArrowUpDown, ArrowUp, ArrowDown, Calendar, Link2, Package
} from 'lucide-react';
import { nextSimpleId, createSimpleIdGenerator } from '../utils/simpleId';
import { CopySectionKey } from '../utils/periodCopyEngine';
import CopyFromPeriodModal from './ui/CopyFromPeriodModal';
import {
  ModuleHeader,
  ModulePrimaryTabs,
  ErpButton,
  ERP_BUTTON_LABELS,
  KpiStrip,
  UnifiedToolbar,
} from './ui/UnifiedErpUi';
import { downloadTemplateExcel } from '../utils/tableIoUtils';
import {
  resolveItemCogsProfile,
  resolveProductSupplyType,
  isPurchasedSupplyType,
  PRODUCT_SUPPLY_TYPE_LABELS,
  getActiveConsumerPriceBatches,
  ITEM_RECIPE_UNIT_OPTIONS,
  calculateAutoRecipeConsumptionFactor,
  inferDefaultRecipeUnit,
} from '../shared/itemSpecs';
import { fetchSamanMonthlyCogsPrices } from '../services/samanService';
import { fetchPosProductSalesProjection } from '../services/erpOperationsService';
import type { SamanMonthlyCogsPriceEntry } from '../shared/samanAccounting';
import { isSubItem } from '../shared/itemHierarchy';
import { canApproveAccountingVouchers } from '../shared/rbac';
import { appendProductSalePriceHistory } from '../shared/productSalePriceHistory';
import MonthlyCogsCloseoutPanel from './erp/MonthlyCogsCloseoutPanel';
import CogsBlankFormulationPrintModal from './cogs/CogsBlankFormulationPrintModal';
import WorkshopMultiStageFormulaModal from './cogs/WorkshopMultiStageFormulaModal';
import {
  calculateMultiStageFormula,
  computeBatchConversionParams,
  hasMultiStageConfig,
  isLinkedFormulaItem,
  partitionPayrollByShareAllocations,
  resolveEffectiveLegacyIngredients,
  resolveFormulaMaterial,
  resolveLinkedProductPricePerMainUnit,
  resolveWipTopologicalOrder,
  type LaborRateContext,
} from '../utils/multiStageCogsEngine';

interface CogsManagementProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  activeBranchId?: string;
  embeddedReportMode?: 'analytics' | 'comparison';
}

const PERSIAN_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'
];

const UNASSIGNED_DEPT_ID = '__UNASSIGNED__';

const normalizeEmpCode = (code: any): string => toEnglishDigits(String(code ?? '')).trim();
const stripZeroEmpCode = (code: string): string => code.replace(/^0+/, '') || code;
const normalizeCatName = (name?: string): string =>
  String(name || '').trim().replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ');

const getPayrollItemTotalCost = (pi: PayrollItem): number => {
  if (pi.isInsuranceOnly) return 0;
  if (typeof pi.totalPayrollCost === 'number' && Number.isFinite(pi.totalPayrollCost) && pi.totalPayrollCost > 0) {
    return Number(pi.totalPayrollCost);
  }
  const ins23 = pi.employerInsurance23 !== undefined
    ? Number(pi.employerInsurance23 || 0)
    : (Number(pi.employerPensionShare || 0) + Number(pi.employerUnemploymentShare || 0));
  return Number(pi.payableAmount || 0) + Number(pi.workerInsurance7 || 0) + Number(pi.payrollTax || 0) + ins23;
};

export default function CogsManagement({ db, onUpdateDb, activePeriodId, activeBranchId, embeddedReportMode }: CogsManagementProps) {
  const feedback = useErpFeedback();
  const [activeTab, setActiveTab] = useState<'formulas' | 'conversions' | 'timeline' | 'analytics' | 'comparison' | 'pricing' | 'wip' | 'monthly_close'>(
    embeddedReportMode || 'formulas'
  );
  React.useEffect(() => {
    if (embeddedReportMode) {
      setActiveTab(embeddedReportMode);
    }
  }, [embeddedReportMode]);
  const [showCopyModal, setShowCopyModal] = useState(false);
  const [showBlankFormModal, setShowBlankFormModal] = useState(false);
  const [showWorkshopModal, setShowWorkshopModal] = useState(false);

  const activeCopySection: CopySectionKey = useMemo(() => {
    switch (activeTab) {
      case 'conversions': return 'unitConversions';
      case 'timeline': return 'dailyProductionSegments';
      case 'wip': return 'products';
      default: return 'productFormulas';
    }
  }, [activeTab]);

  const activePeriodObj = useMemo(() => db.periods.find(p => p.id === activePeriodId), [db.periods, activePeriodId]);
  const selectedCogsYear = useMemo(() => getFiscalYearFromPeriod(activePeriodObj, activePeriodId), [activePeriodObj, activePeriodId]);

  const defaultPeriodMonthYear = useMemo(() => {
    const ym = getDefaultYearMonthFromPeriod(activePeriodObj, activePeriodId);
    return { defaultYear: ym.year, defaultMonth: ym.month };
  }, [activePeriodId, activePeriodObj]);

  const [selectedCogsMonth, setSelectedCogsMonth] = useState<number>(defaultPeriodMonthYear.defaultMonth);
  const [samanPriceSourceMode, setSamanPriceSourceMode] = useState<'saman_monthly' | 'erp_current'>('saman_monthly');
  const [samanMonthlyPrices, setSamanMonthlyPrices] = useState<SamanMonthlyCogsPriceEntry[]>([]);
  const [samanPricesLoading, setSamanPricesLoading] = useState(false);
  const [showSamanMonthlyDetails, setShowSamanMonthlyDetails] = useState(false);
  const [livePosProductSales, setLivePosProductSales] = useState<ProductSale[] | null>(null);
  const [livePosSalesLoading, setLivePosSalesLoading] = useState(false);
  const [livePosInvoiceCount, setLivePosInvoiceCount] = useState(0);

  const loadLivePosProductSales = React.useCallback(async (forcePersist = false) => {
    if (!activePeriodId || activePeriodId === 'p-default') {
      setLivePosProductSales(null);
      setLivePosInvoiceCount(0);
      return;
    }
    setLivePosSalesLoading(true);
    try {
      const res = await fetchPosProductSalesProjection(activePeriodId, activeBranchId, {
        persist: forcePersist,
      });
      const rows = Array.isArray(res?.productSales) ? res.productSales : [];
      setLivePosProductSales(rows);
      setLivePosInvoiceCount(Number(res?.invoiceCount || 0));
    } catch {
      setLivePosProductSales(null);
    } finally {
      setLivePosSalesLoading(false);
    }
  }, [activePeriodId, activeBranchId]);

  React.useEffect(() => {
    setSelectedCogsMonth(defaultPeriodMonthYear.defaultMonth);
  }, [activePeriodId, defaultPeriodMonthYear.defaultMonth]);

  React.useEffect(() => {
    void loadLivePosProductSales(false);
  }, [loadLivePosProductSales]);

  React.useEffect(() => {
    let cancelled = false;
    setSamanPricesLoading(true);
    fetchSamanMonthlyCogsPrices(
      {
        periodId: activePeriodId,
        jalaliYear: selectedCogsYear,
        jalaliMonth: selectedCogsMonth,
      },
      activeBranchId
    )
      .then((list) => {
        if (!cancelled) setSamanMonthlyPrices(list);
      })
      .catch(() => {
        if (!cancelled) setSamanMonthlyPrices([]);
      })
      .finally(() => {
        if (!cancelled) setSamanPricesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeBranchId, activePeriodId, selectedCogsYear, selectedCogsMonth]);

  const samanMonthlyItemPriceMap = useMemo(() => {
    const map: Record<string, SamanMonthlyCogsPriceEntry> = {};
    for (const entry of samanMonthlyPrices) {
      if (entry.erpTargetType === 'item' && entry.weightedAvgPriceRial > 0) {
        map[entry.erpTargetId] = entry;
      }
    }
    return map;
  }, [samanMonthlyPrices]);

  const samanMonthlyProductPriceMap = useMemo(() => {
    const map: Record<string, SamanMonthlyCogsPriceEntry> = {};
    for (const entry of samanMonthlyPrices) {
      if (entry.erpTargetType === 'product' && entry.weightedAvgPriceRial > 0) {
        map[entry.erpTargetId] = entry;
      }
    }
    return map;
  }, [samanMonthlyPrices]);

  const resolveEffectiveRawPrice = React.useCallback(
    (raw: Item): number => {
      if (samanPriceSourceMode === 'saman_monthly') {
        const entry = samanMonthlyItemPriceMap[raw.id];
        if (entry && entry.weightedAvgPriceRial > 0) {
          return entry.weightedAvgPriceRial;
        }
      }
      return Number(raw.price || 0);
    },
    [samanPriceSourceMode, samanMonthlyItemPriceMap]
  );
  const [showAllocationTableModal, setShowAllocationTableModal] = useState(false);
  const [allocationModalTab, setAllocationModalTab] = useState<'departmental' | 'summary'>('departmental');
  const [allocationSearchQuery, setAllocationSearchQuery] = useState('');
  const [selectedAllocationCatId, setSelectedAllocationCatId] = useState<string>('all');
  const [recalcTrigger, setRecalcTrigger] = useState(0);
  const [recalcFeedback, setRecalcFeedback] = useState<{ total: number; updated: number; time: string } | null>(null);
  const [isEditingPurchaseCost, setIsEditingPurchaseCost] = useState(false);
  const [tempPurchaseCost, setTempPurchaseCost] = useState('');

  const periodDepartmentsList = useMemo(() => {
    const rawDepts = (db.departments || []).filter(d => d.periodId === activePeriodId);
    const source: (Department | ProductCategory)[] = rawDepts.length > 0
      ? rawDepts
      : (db.productCategories || []).filter(c => c.periodId === activePeriodId);
    const seen = new Set<string>();
    return source.filter(d => {
      const normName = normalizeCatName(d.name);
      const duplicate = seen.has(d.id) || (Boolean(normName) && seen.has(`name:${normName}`));
      seen.add(d.id);
      if (normName) seen.add(`name:${normName}`);
      return !duplicate;
    });
  }, [db.departments, db.productCategories, activePeriodId]);

  // Target profit margin & price approval state variables (per production department)
  const [deptMargins, setDeptMargins] = useState<Record<string, number>>(() => {
    const margins: Record<string, number> = {};
    (db.productCategories || []).forEach(cat => {
      if (cat.targetMargin !== undefined) margins[cat.id] = cat.targetMargin;
    });
    (db.departments || []).forEach(dept => {
      if (dept.targetMargin !== undefined) margins[dept.id] = dept.targetMargin;
    });
    return margins;
  });

  React.useEffect(() => {
    const margins: Record<string, number> = {};
    (db.productCategories || []).filter(c => c.periodId === activePeriodId).forEach(cat => {
      if (cat.targetMargin !== undefined) margins[cat.id] = cat.targetMargin;
    });
    periodDepartmentsList.forEach(dept => {
      if (dept.targetMargin !== undefined) margins[dept.id] = dept.targetMargin;
    });
    setDeptMargins(prev => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(margins);
      if (prevKeys.length === nextKeys.length && nextKeys.every(k => prev[k] === margins[k])) {
        return prev;
      }
      return margins;
    });
  }, [periodDepartmentsList, db.productCategories, activePeriodId]);

  const [dateOfChange, setDateOfChange] = useState(() => {
    return `${selectedCogsYear}/${String(defaultPeriodMonthYear.defaultMonth).padStart(2, '0')}/01`;
  });

  React.useEffect(() => {
    setDateOfChange(`${selectedCogsYear}/${String(selectedCogsMonth).padStart(2, '0')}/01`);
  }, [selectedCogsYear, selectedCogsMonth]);

  const [approvedPrices, setApprovedPrices] = useState<Record<string, number>>({});
  const [originalPrices, setOriginalPrices] = useState<Record<string, number>>({});
  const [analyticsSearch, setAnalyticsSearch] = useState('');
  const [analyticsFormulaFilter, setAnalyticsFormulaFilter] = useState<'all' | 'with_formula' | 'without_formula' | 'resale' | 'repackaged'>('all');
  const [analyticsCategoryFilter, setAnalyticsCategoryFilter] = useState<string>('all');
  const [pricingSearch, setPricingSearch] = useState('');
  const [pricingFilterMode, setPricingFilterMode] = useState<'all' | 'approved' | 'hasCost'>('all');
  const [pricingDepartmentFilter, setPricingDepartmentFilter] = useState<string>('all');
  const [pricingFormulaFilter, setPricingFormulaFilter] = useState<'all' | 'with_formula' | 'without_formula'>('all');
  const [pricingGroupByDepartment, setPricingGroupByDepartment] = useState<boolean>(true);

  // Performance comparison tab state variables
  const [comparisonSearch, setComparisonSearch] = useState('');
  const [comparisonCategoryFilter, setComparisonCategoryFilter] = useState<string>('all');
  const [comparisonSortMode, setComparisonSortMode] = useState<'default' | 'growth_desc' | 'growth_asc' | 'rev_growth_desc' | 'rev_growth_asc'>('default');
  const [comparisonGroupByDepartment, setComparisonGroupByDepartment] = useState<boolean>(true);
  const [comparisonGrowthFilter, setComparisonGrowthFilter] = useState<'all' | 'positive_qty' | 'negative_qty' | 'positive_rev' | 'negative_rev'>('all');

  const periodProducts = useMemo(() => {
    return db.products.filter(p => p.periodId === activePeriodId);
  }, [db.products, activePeriodId]);

  const productCategories = useMemo(() => {
    const filtered = (db.productCategories || []).filter(c => c.periodId === activePeriodId);
    const seen = new Set<string>();
    return filtered.filter(c => {
      const normName = normalizeCatName(c.name);
      const duplicate = seen.has(c.id) || (Boolean(normName) && seen.has(`name:${normName}`));
      seen.add(c.id);
      if (normName) seen.add(`name:${normName}`);
      return !duplicate;
    });
  }, [db.productCategories, activePeriodId]);

  const departments = periodDepartmentsList;
  const hasIndependentDepartments = useMemo(
    () => (db.departments || []).some(d => d.periodId === activePeriodId),
    [db.departments, activePeriodId]
  );

  // Normalized department & category lookup maps
  const departmentNameById = useMemo(() => {
    const map: Record<string, string> = {};
    (db.productCategories || []).forEach(c => {
      map[c.id] = normalizeCatName(c.name);
    });
    (db.departments || []).forEach(d => {
      map[d.id] = normalizeCatName(d.name);
    });
    return map;
  }, [db.departments, db.productCategories]);

  const stripDeptPrefix = (name: string): string =>
    normalizeCatName(name).replace(/^(?:دپارتمان\s*خط\s*تولید|دپارتمان\s*تولید|دپارتمان)\s+/, '').trim();

  const isSharedDeptId = React.useCallback((deptId?: string): boolean => {
    if (!deptId) return true;
    const trimmed = String(deptId).trim();
    if (!trimmed || trimmed === UNASSIGNED_DEPT_ID) return false;
    if (trimmed === 'cat-4' || /-cat-4$/.test(trimmed) || /-dept-4$/.test(trimmed)) return true;
    const deptName = departmentNameById[trimmed] || stripDeptPrefix(trimmed);
    if (deptName === 'مشترک' || deptName.includes('کادر مشترک') || deptName.includes('سربار کارگاه')) return true;
    return false;
  }, [departmentNameById]);

  const sharedCanonicalCatId = useMemo(() => {
    const sharedDept = departments.find(d => normalizeCatName(d.name) === 'مشترک' || /-cat-4$/.test(d.id) || /-dept-4$/.test(d.id) || d.id === 'cat-4');
    return sharedDept?.id || 'cat-4';
  }, [departments]);

  const resolveCanonicalCategoryId = React.useCallback((rawDeptId?: string): string => {
    if (!rawDeptId) return sharedCanonicalCatId;
    const trimmed = String(rawDeptId).trim();
    if (trimmed === UNASSIGNED_DEPT_ID) return UNASSIGNED_DEPT_ID;
    if (!trimmed || isSharedDeptId(trimmed)) return sharedCanonicalCatId;
    if (departments.some(d => d.id === trimmed)) return trimmed;

    const rawName = departmentNameById[trimmed] || normalizeCatName(trimmed);
    const stripped = stripDeptPrefix(rawName);
    if (stripped) {
      const byName = departments.find(d => {
        const dn = normalizeCatName(d.name);
        return dn === stripped || stripDeptPrefix(dn) === stripped;
      });
      if (byName) return byName.id;
    }

    const legacyMatch = trimmed.match(/-(?:cat|dept)-(\d+)$/);
    if (legacyMatch) {
      const idx = parseInt(legacyMatch[1], 10);
      const bySuffix = departments.find(d => d.id.endsWith(`-cat-${idx}`) || d.id.endsWith(`-dept-${idx}`));
      if (bySuffix) return bySuffix.id;
      const defaultNames = ['نان', 'قنادی', 'کافه', 'فینگر فود', 'مشترک'];
      if (idx >= 0 && idx < defaultNames.length) {
        const byDefaultName = departments.find(d => normalizeCatName(d.name) === defaultNames[idx]);
        if (byDefaultName) return byDefaultName.id;
      }
    }

    return trimmed;
  }, [departments, departmentNameById, isSharedDeptId, sharedCanonicalCatId]);

  const categoryByIdMap = useMemo(() => {
    const map: Record<string, ProductCategory> = {};
    productCategories.forEach(c => {
      map[c.id] = c;
    });
    return map;
  }, [productCategories]);

  // Effective supply type & purchased classifier:
  // produced -> direct labor + shared labor + overhead (formula-driven)
  // resale -> direct 1:1 linked catalog item cost + shared labor + overhead (NO formula, direct labor = 0)
  // repackaged -> formula-driven (purchased bulk + packaging) + shared labor + overhead (direct labor = 0)
  const getProductSupplyType = React.useCallback((p: Product, hasFormulaOverride?: boolean): ProductSupplyType => {
    const cat = categoryByIdMap[p.categoryId];
    return resolveProductSupplyType(p, cat, hasFormulaOverride);
  }, [categoryByIdMap]);

  const isProductPurchased = React.useCallback((p: Product): boolean => {
    return isPurchasedSupplyType(getProductSupplyType(p));
  }, [getProductSupplyType]);

  const resolveProductDepartmentId = React.useCallback((productCategoryId?: string): string => {
    if (!productCategoryId) return UNASSIGNED_DEPT_ID;
    const cat = categoryByIdMap[productCategoryId];
    if (!cat) {
      if (!hasIndependentDepartments && departments.some(d => d.id === productCategoryId)) {
        return productCategoryId;
      }
      return UNASSIGNED_DEPT_ID;
    }
    if (cat.departmentId) {
      if (departments.some(d => d.id === cat.departmentId)) return cat.departmentId;
      const canon = resolveCanonicalCategoryId(cat.departmentId);
      if (departments.some(d => d.id === canon)) return canon;
      return UNASSIGNED_DEPT_ID;
    }
    if (!hasIndependentDepartments) {
      const canon = resolveCanonicalCategoryId(cat.id);
      if (departments.some(d => d.id === canon)) return canon;
    }
    return UNASSIGNED_DEPT_ID;
  }, [categoryByIdMap, departments, hasIndependentDepartments, resolveCanonicalCategoryId]);

  const unmappedCategoryStats = useMemo(() => {
    const unmappedCategories = productCategories.filter(
      cat => !isSharedDeptId(cat.id) && resolveProductDepartmentId(cat.id) === UNASSIGNED_DEPT_ID
    );
    const unassignedProducts = periodProducts.filter(
      p => resolveProductDepartmentId(p.categoryId) === UNASSIGNED_DEPT_ID
    );
    return {
      unmappedCategories,
      unassignedProductsCount: unassignedProducts.length
    };
  }, [productCategories, periodProducts, isSharedDeptId, resolveProductDepartmentId]);

  const departmentFilterOptions = useMemo(() => {
    if (unmappedCategoryStats.unassignedProductsCount > 0) {
      return [
        ...departments,
        { id: UNASSIGNED_DEPT_ID, periodId: activePeriodId, name: 'تخصیص‌نیافته (بدون دپارتمان)' }
      ];
    }
    return departments;
  }, [departments, unmappedCategoryStats.unassignedProductsCount, activePeriodId]);

  const resolveProductCategoryFilterId = React.useCallback((rawCatId?: string): string => {
    if (!rawCatId) return '';
    if (productCategories.some(c => c.id === rawCatId)) return rawCatId;
    const rawName = departmentNameById[rawCatId] || normalizeCatName(rawCatId);
    const byName = productCategories.find(c => normalizeCatName(c.name) === rawName);
    return byName ? byName.id : rawCatId;
  }, [productCategories, departmentNameById]);

  React.useEffect(() => {
    const approved: Record<string, number> = {};
    const original: Record<string, number> = {};
    periodProducts.forEach(p => {
      approved[p.id] = Number.isFinite(Number(p.approvedPrice)) ? Number(p.approvedPrice) : 0;
      original[p.id] = Number.isFinite(Number(p.salePrice)) ? Number(p.salePrice) : 0;
    });
    setApprovedPrices(prev => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(approved);
      if (prevKeys.length === nextKeys.length && nextKeys.every(k => prev[k] === approved[k])) {
        return prev;
      }
      return approved;
    });
    setOriginalPrices(prev => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(original);
      if (prevKeys.length === nextKeys.length && nextKeys.every(k => prev[k] === original[k])) {
        return prev;
      }
      return original;
    });
  }, [periodProducts]);

  const handleDeptMarginChange = (deptId: string, marginValue: number) => {
    const updated = { ...deptMargins, [deptId]: marginValue };
    setDeptMargins(updated);

    const updatedDepartments = (db.departments || []).map(dept =>
      dept.id === deptId ? { ...dept, targetMargin: marginValue } : dept
    );
    const updatedCategories = (db.productCategories || []).map(cat =>
      cat.id === deptId ? { ...cat, targetMargin: marginValue } : cat
    );

    onUpdateDb({
      ...db,
      departments: updatedDepartments,
      productCategories: updatedCategories
    });
  };

  const selectedSalesPeriodId = activePeriodId;

  // Combine live `pos_invoices` sales projection (ERP POS + Sepidar + Online Store)
  // with any manual/other-period `db.productSales` so COGS always uses live Sales data.
  const effectiveProductSales = useMemo<ProductSale[]>(() => {
    const dbSales = Array.isArray(db.productSales) ? db.productSales : [];
    if (!livePosProductSales || livePosProductSales.length === 0) {
      return dbSales;
    }
    const otherPeriods = dbSales.filter(s => s.periodId !== activePeriodId);
    const liveKeySet = new Set(
      livePosProductSales.map(s => `${s.year ?? ''}-${s.month ?? ''}::${s.productId}`)
    );
    const manualInActivePeriod = dbSales.filter(s => {
      if (s.periodId !== activePeriodId) return false;
      if (String(s.id || '').startsWith('uni-psale-')) return false;
      const k = `${s.year ?? ''}-${s.month ?? ''}::${s.productId}`;
      return !liveKeySet.has(k);
    });
    return [...otherPeriods, ...livePosProductSales, ...manualInActivePeriod];
  }, [db.productSales, livePosProductSales, activePeriodId]);

  const activeSalesRecords = useMemo(() => {
    return effectiveProductSales.filter(s => {
      if (s.periodId !== activePeriodId) return false;
      if (s.month !== undefined && s.year !== undefined) {
        return Number(s.month) === Number(selectedCogsMonth) && Number(s.year) === Number(selectedCogsYear);
      }
      return Number(selectedCogsMonth) === Number(defaultPeriodMonthYear.defaultMonth) &&
             Number(selectedCogsYear) === Number(defaultPeriodMonthYear.defaultYear);
    });
  }, [effectiveProductSales, activePeriodId, selectedCogsMonth, selectedCogsYear, defaultPeriodMonthYear]);

  const totalSalesRevenueNet = useMemo(() => {
    return activeSalesRecords.reduce((acc, current) => acc + current.netSalesAmount, 0);
  }, [activeSalesRecords]);

  // Profit & Loss memos are computed right after fullCalculatedCOGSMap so they always use real-time calculated COGS.

  const comparedPeriodId = useMemo(() => {
    const sorted = [...db.periods].sort((a, b) => a.id.localeCompare(b.id));
    const currentIndex = sorted.findIndex(p => p.id === activePeriodId);
    if (currentIndex > 0) {
      return sorted[currentIndex - 1].id;
    }
    return db.periods.find(p => p.id !== activePeriodId)?.id || '';
  }, [db.periods, activePeriodId]);
  
  const prevMonthHasSalesInPeriod = useMemo(() => {
    if (selectedCogsMonth <= 1) return false;
    const prevM = selectedCogsMonth - 1;
    return effectiveProductSales.some(s => {
      if (s.periodId !== activePeriodId) return false;
      if (s.month !== undefined && s.year !== undefined) {
        return Number(s.month) === prevM && Number(s.year) === Number(selectedCogsYear);
      }
      return prevM === Number(defaultPeriodMonthYear.defaultMonth) && Number(selectedCogsYear) === Number(defaultPeriodMonthYear.defaultYear);
    });
  }, [effectiveProductSales, activePeriodId, selectedCogsMonth, selectedCogsYear, defaultPeriodMonthYear]);

  const comparisonPrevLabel = useMemo(() => {
    if (prevMonthHasSalesInPeriod) {
      return `${PERSIAN_MONTHS[selectedCogsMonth - 2]} ${toPersianDigits(selectedCogsYear)}`;
    }
    return db.periods.find(p => p.id === comparedPeriodId)?.name || comparedPeriodId;
  }, [prevMonthHasSalesInPeriod, selectedCogsMonth, selectedCogsYear, db.periods, comparedPeriodId]);

  const growthComparisonList = useMemo(() => {
    if (!prevMonthHasSalesInPeriod && !comparedPeriodId) return [];

    return activeSalesRecords.map(sale => {
      const prodObj = db.products.find(p => p.id === sale.productId);
      if (!prodObj) return null;

      let compSale: typeof sale | undefined;
      if (prevMonthHasSalesInPeriod) {
        const prevM = selectedCogsMonth - 1;
        compSale = effectiveProductSales.find(s => {
          if (s.periodId !== activePeriodId || s.productId !== prodObj.id) return false;
          if (s.month !== undefined && s.year !== undefined) {
            return Number(s.month) === prevM && Number(s.year) === Number(selectedCogsYear);
          }
          return prevM === Number(defaultPeriodMonthYear.defaultMonth) && Number(selectedCogsYear) === Number(defaultPeriodMonthYear.defaultYear);
        });
      } else {
        const compProd = db.products.find(p => p.periodId === comparedPeriodId && (
          (p.code && p.code === prodObj.code) || 
          (p.name && p.name === prodObj.name)
        ));
        compSale = compProd 
          ? effectiveProductSales.find(s => s.periodId === comparedPeriodId && s.productId === compProd.id)
          : undefined;
      }

      const priorQty = compSale ? compSale.qtySold : 0;
      const priorRevenue = compSale ? compSale.netSalesAmount : 0;

      const currentQty = Math.round(sale.qtySold * 100) / 100;
      const currentRev = Math.round(sale.netSalesAmount * 100) / 100;
      const roundedPriorQty = Math.round(priorQty * 100) / 100;
      const roundedPriorRev = Math.round(priorRevenue * 100) / 100;

      const qtyGrowth = Math.round((currentQty - roundedPriorQty) * 100) / 100;
      const revGrowth = Math.round((currentRev - roundedPriorRev) * 100) / 100;

      const qtyGrowthPct = roundedPriorQty > 0 ? Math.round((qtyGrowth / roundedPriorQty) * 10000) / 100 : 100;
      const revGrowthPct = roundedPriorRev > 0 ? Math.round((revGrowth / roundedPriorRev) * 10000) / 100 : 100;

      return {
        prod: prodObj,
        currentQty,
        currentRev,
        priorQty: roundedPriorQty,
        priorRev: roundedPriorRev,
        qtyGrowth,
        qtyGrowthPct,
        revGrowth,
        revGrowthPct
      };
    }).filter(Boolean) as any[];
  }, [activeSalesRecords, prevMonthHasSalesInPeriod, comparedPeriodId, selectedCogsMonth, selectedCogsYear, activePeriodId, defaultPeriodMonthYear, db.products, effectiveProductSales]);

  const searchedGrowthComparisonList = useMemo(() => {
    let list = growthComparisonList;
    if (analyticsSearch) {
      list = list.filter(g => 
        matchPersianString(g.prod.name, analyticsSearch) || 
        matchPersianString(g.prod.code, analyticsSearch)
      );
    }
    
    if (analyticsFormulaFilter === 'with_formula') {
      list = list.filter(g => {
        const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, g.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
        return getProductSupplyType(g.prod, hasF) === 'produced' && hasF;
      });
    } else if (analyticsFormulaFilter === 'without_formula') {
      list = list.filter(g => {
        const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, g.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
        return getProductSupplyType(g.prod, hasF) === 'produced' && !hasF;
      });
    } else if (analyticsFormulaFilter === 'resale') {
      list = list.filter(g => {
        const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, g.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
        return getProductSupplyType(g.prod, hasF) === 'resale';
      });
    } else if (analyticsFormulaFilter === 'repackaged') {
      list = list.filter(g => {
        const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, g.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
        return getProductSupplyType(g.prod, hasF) === 'repackaged';
      });
    }

    if (analyticsCategoryFilter && analyticsCategoryFilter !== 'all') {
      list = list.filter(g => resolveProductDepartmentId(g.prod.categoryId) === analyticsCategoryFilter);
    }
    
    return list;
  }, [growthComparisonList, analyticsSearch, analyticsFormulaFilter, analyticsCategoryFilter, db.productFormulas, activePeriodId, resolveProductDepartmentId, getProductSupplyType]);

  const searchedGrowthTotals = useMemo(() => {
    let priorRevSum = 0;
    let currentRevSum = 0;
    let revGrowthSum = 0;
    let priorQtySum = 0;
    let currentQtySum = 0;

    searchedGrowthComparisonList.forEach(g => {
      priorRevSum += g.priorRev;
      currentRevSum += g.currentRev;
      revGrowthSum += g.revGrowth;
      priorQtySum += g.priorQty;
      currentQtySum += g.currentQty;
    });

    return {
      priorRevSum,
      currentRevSum,
      revGrowthSum,
      priorQtySum,
      currentQtySum
    };
  }, [searchedGrowthComparisonList]);

  const processedComparisonList = useMemo(() => {
    let list = [...growthComparisonList];

    // Search filter
    if (comparisonSearch) {
      list = list.filter(g => 
        matchPersianString(g.prod.name, comparisonSearch) || 
        matchPersianString(g.prod.code, comparisonSearch)
      );
    }

    // Department filter
    if (comparisonCategoryFilter && comparisonCategoryFilter !== 'all') {
      list = list.filter(g => resolveProductDepartmentId(g.prod.categoryId) === comparisonCategoryFilter);
    }

    // Growth status filter
    if (comparisonGrowthFilter === 'positive_qty') {
      list = list.filter(g => g.qtyGrowth >= 0);
    } else if (comparisonGrowthFilter === 'negative_qty') {
      list = list.filter(g => g.qtyGrowth < 0);
    } else if (comparisonGrowthFilter === 'positive_rev') {
      list = list.filter(g => g.revGrowth >= 0);
    } else if (comparisonGrowthFilter === 'negative_rev') {
      list = list.filter(g => g.revGrowth < 0);
    }

    // Sorting (strictly only for Physical Growth and Revenue Growth)
    if (comparisonSortMode === 'growth_desc') {
      list.sort((a, b) => b.qtyGrowth - a.qtyGrowth);
    } else if (comparisonSortMode === 'growth_asc') {
      list.sort((a, b) => a.qtyGrowth - b.qtyGrowth);
    } else if (comparisonSortMode === 'rev_growth_desc') {
      list.sort((a, b) => b.revGrowth - a.revGrowth);
    } else if (comparisonSortMode === 'rev_growth_asc') {
      list.sort((a, b) => a.revGrowth - b.revGrowth);
    }

    return list;
  }, [growthComparisonList, comparisonSearch, comparisonCategoryFilter, comparisonGrowthFilter, comparisonSortMode, resolveProductDepartmentId]);

  const processedComparisonTotals = useMemo(() => {
    let priorRevSum = 0;
    let currentRevSum = 0;
    let revGrowthSum = 0;
    let priorQtySum = 0;
    let currentQtySum = 0;

    processedComparisonList.forEach(g => {
      priorRevSum += g.priorRev;
      currentRevSum += g.currentRev;
      revGrowthSum += g.revGrowth;
      priorQtySum += g.priorQty;
      currentQtySum += g.currentQty;
    });

    return {
      priorRevSum,
      currentRevSum,
      revGrowthSum,
      priorQtySum,
      currentQtySum
    };
  }, [processedComparisonList]);

  const printComparisonReport = () => {
    const activePeriodName = `${PERSIAN_MONTHS[selectedCogsMonth - 1]} ${toPersianDigits(selectedCogsYear)}`;
    const comparedPeriodName = comparisonPrevLabel;

    let tableContentHtml = '';

    const numberCellStyle = "font-family: 'Vazirmatn', Tahoma, sans-serif; font-variant-numeric: tabular-nums; font-weight: 600; font-size: 11px;";

    if (comparisonGroupByDepartment) {
      departmentFilterOptions.forEach(cat => {
        const catItems = processedComparisonList.filter(g => resolveProductDepartmentId(g.prod.categoryId) === cat.id);
        if (catItems.length === 0) return;

        tableContentHtml += `
          <tr style="background-color: #eef2ff; font-weight: 800;">
            <td colspan="7" style="padding: 10px 12px; border: 1px solid #cbd5e1; text-align: right; color: #1e1b4b; font-size: 12px; font-weight: 800;">
              دپارتمان تولیدی: ${cat.name}
            </td>
          </tr>
        `;

        let catPriorQty = 0;
        let catCurrentQty = 0;
        let catPriorRev = 0;
        let catCurrentRev = 0;
        let catRevGrowth = 0;

        catItems.forEach(g => {
          catPriorQty += g.priorQty;
          catCurrentQty += g.currentQty;
          catPriorRev += g.priorRev;
          catCurrentRev += g.currentRev;
          catRevGrowth += g.revGrowth;

          const growthClass = g.qtyGrowth >= 0 ? 'color: #15803d;' : 'color: #b91c1c;';
          const growthSign = g.qtyGrowth >= 0 ? '+' : '';
          const revClass = g.revGrowth >= 0 ? 'color: #15803d;' : 'color: #b91c1c;';
          const revSign = g.revGrowth >= 0 ? '+' : '';

          tableContentHtml += `
            <tr style="border-bottom: 1px solid #e2e8f0;">
              <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: right; font-weight: 700; color: #1e293b; font-size: 11px;">
                ${g.prod.name} <span style="font-size: 10px; color: #64748b; font-weight: 500;">(${g.prod.code || '-'})</span>
              </td>
              <td style="padding: 9px 8px; border: 1px solid #cbd5e1; text-align: center; ${numberCellStyle} color: #334155;">
                ${formatWithCommas(g.priorQty)} <span style="font-size: 9px; color: #64748b; font-weight: 400;">${g.prod.unit}</span>
              </td>
              <td style="padding: 9px 8px; border: 1px solid #cbd5e1; text-align: center; ${numberCellStyle} color: #334155;">
                ${formatWithCommas(g.currentQty)} <span style="font-size: 9px; color: #64748b; font-weight: 400;">${g.prod.unit}</span>
              </td>
              <td style="padding: 9px 8px; border: 1px solid #cbd5e1; text-align: center; ${numberCellStyle} font-weight: 700; ${growthClass}">
                ${growthSign}${formatWithCommas(g.qtyGrowth)} (${formatWithCommas(g.qtyGrowthPct)}%)
              </td>
              <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: left; ${numberCellStyle} color: #334155;">
                ${formatWithCommas(Math.round(g.priorRev))}
              </td>
              <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: left; ${numberCellStyle} color: #334155;">
                ${formatWithCommas(Math.round(g.currentRev))}
              </td>
              <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: left; ${numberCellStyle} font-weight: 700; ${revClass}">
                ${revSign}${formatWithCommas(Math.round(g.revGrowth))}
              </td>
            </tr>
          `;
        });

        const catQtyGrowth = catCurrentQty - catPriorQty;
        const catQtyGrowthPct = catPriorQty > 0 ? Math.round((catQtyGrowth / catPriorQty) * 10000) / 100 : 100;
        const catQtyClass = catQtyGrowth >= 0 ? 'color: #15803d;' : 'color: #b91c1c;';
        const catQtySign = catQtyGrowth >= 0 ? '+' : '';
        const catRevClass = catRevGrowth >= 0 ? 'color: #15803d;' : 'color: #b91c1c;';
        const catRevSign = catRevGrowth >= 0 ? '+' : '';

        tableContentHtml += `
          <tr style="background-color: #f8fafc; font-weight: 700; border-top: 1.5px solid #cbd5e1;">
            <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: right; color: #334155; font-size: 11px; font-weight: 700;">
              سرجمع دپارتمان ${cat.name}
            </td>
            <td style="padding: 9px 8px; border: 1px solid #cbd5e1; text-align: center; ${numberCellStyle} color: #1e293b;">${formatWithCommas(Number(catPriorQty.toFixed(2)))}</td>
            <td style="padding: 9px 8px; border: 1px solid #cbd5e1; text-align: center; ${numberCellStyle} color: #1e293b;">${formatWithCommas(Number(catCurrentQty.toFixed(2)))}</td>
            <td style="padding: 9px 8px; border: 1px solid #cbd5e1; text-align: center; ${numberCellStyle} ${catQtyClass}">
              ${catQtySign}${formatWithCommas(Number(catQtyGrowth.toFixed(2)))} (${formatWithCommas(catQtyGrowthPct)}%)
            </td>
            <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: left; ${numberCellStyle} color: #1e293b;">${formatWithCommas(Math.round(catPriorRev))}</td>
            <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: left; ${numberCellStyle} color: #1e293b;">${formatWithCommas(Math.round(catCurrentRev))}</td>
            <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: left; ${numberCellStyle} ${catRevClass}">
              ${catRevSign}${formatWithCommas(Math.round(catRevGrowth))}
            </td>
          </tr>
        `;
      });
    } else {
      processedComparisonList.forEach(g => {
        const growthClass = g.qtyGrowth >= 0 ? 'color: #15803d;' : 'color: #b91c1c;';
        const growthSign = g.qtyGrowth >= 0 ? '+' : '';
        const revClass = g.revGrowth >= 0 ? 'color: #15803d;' : 'color: #b91c1c;';
        const revSign = g.revGrowth >= 0 ? '+' : '';

        tableContentHtml += `
          <tr style="border-bottom: 1px solid #e2e8f0;">
            <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: right; font-weight: 700; color: #1e293b; font-size: 11px;">
              ${g.prod.name} <span style="font-size: 10px; color: #64748b; font-weight: 500;">(${g.prod.code || '-'})</span>
            </td>
            <td style="padding: 9px 8px; border: 1px solid #cbd5e1; text-align: center; ${numberCellStyle} color: #334155;">
              ${formatWithCommas(g.priorQty)} <span style="font-size: 9px; color: #64748b; font-weight: 400;">${g.prod.unit}</span>
            </td>
            <td style="padding: 9px 8px; border: 1px solid #cbd5e1; text-align: center; ${numberCellStyle} color: #334155;">
              ${formatWithCommas(g.currentQty)} <span style="font-size: 9px; color: #64748b; font-weight: 400;">${g.prod.unit}</span>
            </td>
            <td style="padding: 9px 8px; border: 1px solid #cbd5e1; text-align: center; ${numberCellStyle} font-weight: 700; ${growthClass}">
              ${growthSign}${formatWithCommas(g.qtyGrowth)} (${formatWithCommas(g.qtyGrowthPct)}%)
            </td>
            <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: left; ${numberCellStyle} color: #334155;">
              ${formatWithCommas(Math.round(g.priorRev))}
            </td>
            <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: left; ${numberCellStyle} color: #334155;">
              ${formatWithCommas(Math.round(g.currentRev))}
            </td>
            <td style="padding: 9px 12px; border: 1px solid #cbd5e1; text-align: left; ${numberCellStyle} font-weight: 700; ${revClass}">
              ${revSign}${formatWithCommas(Math.round(g.revGrowth))}
            </td>
          </tr>
        `;
      });
    }

    const grandQtyGrowth = processedComparisonTotals.currentQtySum - processedComparisonTotals.priorQtySum;
    const grandQtyGrowthPct = processedComparisonTotals.priorQtySum > 0 
      ? Math.round((grandQtyGrowth / processedComparisonTotals.priorQtySum) * 10000) / 100 
      : 100;

    const grandQtyClass = grandQtyGrowth >= 0 ? 'color: #4ade80;' : 'color: #f87171;';
    const grandQtySign = grandQtyGrowth >= 0 ? '+' : '';
    const grandRevClass = processedComparisonTotals.revGrowthSum >= 0 ? 'color: #4ade80;' : 'color: #f87171;';
    const grandRevSign = processedComparisonTotals.revGrowthSum >= 0 ? '+' : '';

    const grandTotalRowHtml = `
      <tr style="background-color: #0f172a; color: #ffffff; font-weight: 800; font-size: 12px; border-top: 2px solid #0f172a;">
        <td style="padding: 12px; border: 1px solid #0f172a; text-align: right; font-weight: 900;">جمع کل نهایی</td>
        <td style="padding: 12px 8px; border: 1px solid #0f172a; text-align: center; ${numberCellStyle} color: #ffffff;">${formatWithCommas(Number(processedComparisonTotals.priorQtySum.toFixed(2)))}</td>
        <td style="padding: 12px 8px; border: 1px solid #0f172a; text-align: center; ${numberCellStyle} color: #ffffff;">${formatWithCommas(Number(processedComparisonTotals.currentQtySum.toFixed(2)))}</td>
        <td style="padding: 12px 8px; border: 1px solid #0f172a; text-align: center; ${numberCellStyle} ${grandQtyClass} font-weight: 800;">
          ${grandQtySign}${formatWithCommas(Number(grandQtyGrowth.toFixed(2)))} (${formatWithCommas(grandQtyGrowthPct)}%)
        </td>
        <td style="padding: 12px; border: 1px solid #0f172a; text-align: left; ${numberCellStyle} color: #ffffff;">${formatWithCommas(Math.round(processedComparisonTotals.priorRevSum))}</td>
        <td style="padding: 12px; border: 1px solid #0f172a; text-align: left; ${numberCellStyle} color: #ffffff;">${formatWithCommas(Math.round(processedComparisonTotals.currentRevSum))}</td>
        <td style="padding: 12px; border: 1px solid #0f172a; text-align: left; ${numberCellStyle} ${grandRevClass} font-weight: 800;">
          ${grandRevSign}${formatWithCommas(Math.round(processedComparisonTotals.revGrowthSum))}
        </td>
      </tr>
    `;

    const printableHtml = `
      <style>
        @import url('https://fonts.googleapis.com/css2?family=Vazirmatn:wght@300;400;500;600;700;800;900&display=swap');
        * {
          font-family: 'Vazirmatn', 'B Yekan', Tahoma, Arial, sans-serif !important;
          box-sizing: border-box;
        }
        body {
          margin: 0;
          padding: 0;
          background-color: #ffffff;
          color: #0f172a;
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }
        .num-val {
          font-variant-numeric: tabular-nums;
        }
      </style>

      <div class="printable" style="direction: rtl; font-family: 'Vazirmatn', Tahoma, Arial, sans-serif; padding: 20px; color: #0f172a; background-color: #ffffff;">
        <!-- Header Container -->
        <div style="border: 2px solid #4338ca; border-radius: 16px; padding: 22px; margin-bottom: 24px; background-color: #fafafa;">
          <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 16px;">
            <div>
              <h1 style="margin: 0; color: #3730a3; font-size: 18px; font-weight: 900; letter-spacing: -0.2px;">گزارش مدیریتی و مقایسه عملکرد دوره‌ای فروش</h1>
              <p style="margin: 6px 0 0 0; color: #475569; font-size: 11px; font-weight: 500;">تحلیل رشد فروش فیزیکی و ریالی فرآورده‌های تولیدی کارگاه</p>
            </div>
            <div style="text-align: left;">
              <div style="font-size: 11px; font-weight: 700; color: #334155;">دوره مالی جاری: <span class="num-val" style="color: #4338ca; font-weight: 800;">${activePeriodName}</span></div>
              <div style="font-size: 11px; font-weight: 700; color: #334155; margin-top: 4px;">دوره مبنای مقایسه: <span class="num-val" style="color: #4338ca; font-weight: 800;">${comparedPeriodName}</span></div>
              <div style="font-size: 10px; color: #64748b; margin-top: 5px; font-weight: 500;">تاریخ تهیه گزارش: ${getTodayJalali()}</div>
            </div>
          </div>

          <!-- KPI Summary Grid -->
          <div style="display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin-top: 16px;">
            <div style="background-color: #ffffff; border: 1px solid #cbd5e1; padding: 12px 8px; border-radius: 12px; text-align: center;">
              <span style="font-size: 10px; color: #64748b; font-weight: 600; display: block; margin-bottom: 4px;">مجموع درآمد دوره قبل</span>
              <strong class="num-val" style="font-size: 12px; color: #0f172a; font-weight: 800;">${formatWithCommas(Math.round(processedComparisonTotals.priorRevSum))} <span style="font-size: 8px; color: #64748b; font-weight: 500;">ریال</span></strong>
            </div>
            <div style="background-color: #ffffff; border: 1px solid #cbd5e1; padding: 12px 8px; border-radius: 12px; text-align: center;">
              <span style="font-size: 10px; color: #64748b; font-weight: 600; display: block; margin-bottom: 4px;">مجموع درآمد ماه جاری</span>
              <strong class="num-val" style="font-size: 12px; color: #0f172a; font-weight: 800;">${formatWithCommas(Math.round(processedComparisonTotals.currentRevSum))} <span style="font-size: 8px; color: #64748b; font-weight: 500;">ریال</span></strong>
            </div>
            <div style="background-color: #ffffff; border: 1px solid #cbd5e1; padding: 12px 8px; border-radius: 12px; text-align: center;">
              <span style="font-size: 10px; color: #64748b; font-weight: 600; display: block; margin-bottom: 4px;">میزان ارتقای کل درآمد</span>
              <strong class="num-val" style="font-size: 12px; ${processedComparisonTotals.revGrowthSum >= 0 ? 'color: #15803d;' : 'color: #b91c1c;'} font-weight: 800;">
                ${processedComparisonTotals.revGrowthSum >= 0 ? '+' : ''}${formatWithCommas(Math.round(processedComparisonTotals.revGrowthSum))} <span style="font-size: 8px; font-weight: 500;">ریال</span>
              </strong>
            </div>
            <div style="background-color: #ffffff; border: 1px solid #cbd5e1; padding: 12px 8px; border-radius: 12px; text-align: center;">
              <span style="font-size: 10px; color: #64748b; font-weight: 600; display: block; margin-bottom: 4px;">درصد ارتقای فروش ریالی</span>
              <strong class="num-val" style="font-size: 12px; ${processedComparisonTotals.revGrowthSum >= 0 ? 'color: #15803d;' : 'color: #b91c1c;'} font-weight: 800;">
                ${processedComparisonTotals.revGrowthSum >= 0 ? '+' : ''}${processedComparisonTotals.priorRevSum > 0 ? (processedComparisonTotals.revGrowthSum / processedComparisonTotals.priorRevSum * 100).toFixed(1) : '100'}%
              </strong>
            </div>
            <div style="background-color: #ffffff; border: 1px solid #cbd5e1; padding: 12px 8px; border-radius: 12px; text-align: center;">
              <span style="font-size: 10px; color: #64748b; font-weight: 600; display: block; margin-bottom: 4px;">نسبت درصد ارتقای فروش تعدادی</span>
              <strong class="num-val" style="font-size: 12px; ${grandQtyGrowth >= 0 ? 'color: #15803d;' : 'color: #b91c1c;'} font-weight: 800;">
                ${grandQtySign}${grandQtyGrowthPct}%
              </strong>
            </div>
          </div>
        </div>

        <!-- Filter Status Bar -->
        <div style="font-size: 11px; margin-bottom: 14px; color: #334155; font-weight: 600; display: flex; justify-content: space-between; background-color: #f8fafc; padding: 10px 14px; border-radius: 8px; border: 1px solid #e2e8f0;">
          <span>دسته‌بندی: <strong style="color: #4338ca; font-weight: 700;">${comparisonGroupByDepartment ? 'به تفکیک دپارتمان‌های تولیدی' : 'کل فرآورده‌ها (یکپارچه)'}</strong></span>
          <span>مرتب‌سازی: <strong style="color: #4338ca; font-weight: 700;">${
            comparisonSortMode === 'growth_desc' ? 'رشد فیزیکی (بیشترین به کمترین)' :
            comparisonSortMode === 'growth_asc' ? 'رشد فیزیکی (کمترین به بیشترین)' :
            comparisonSortMode === 'rev_growth_desc' ? 'ارتقای درآمد (بیشترین به کمترین)' :
            comparisonSortMode === 'rev_growth_asc' ? 'ارتقای درآمد (کمترین به بیشترین)' : 'پیش‌فرض'
          }</strong></span>
        </div>

        <!-- Comparison Table -->
        <table style="width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 11px;">
          <thead>
            <tr style="background-color: #3730a3; color: #ffffff; font-weight: 800;">
              <th style="padding: 10px 12px; border: 1px solid #312e81; text-align: right; font-weight: 800; font-size: 11px;">نام فرآورده نهایی</th>
              <th style="padding: 10px 8px; border: 1px solid #312e81; text-align: center; font-weight: 800; font-size: 11px;">مقدار فروش قبلی (${comparedPeriodName})</th>
              <th style="padding: 10px 8px; border: 1px solid #312e81; text-align: center; font-weight: 800; font-size: 11px;">مقدار فروش جدید (${activePeriodName})</th>
              <th style="padding: 10px 8px; border: 1px solid #312e81; text-align: center; font-weight: 800; font-size: 11px;">رشد فیزیکی فروش</th>
              <th style="padding: 10px 12px; border: 1px solid #312e81; text-align: left; font-weight: 800; font-size: 11px;">فروش مالی قبلی (ریال)</th>
              <th style="padding: 10px 12px; border: 1px solid #312e81; text-align: left; font-weight: 800; font-size: 11px;">فروش مالی جدید (ریال)</th>
              <th style="padding: 10px 12px; border: 1px solid #312e81; text-align: left; font-weight: 800; font-size: 11px; background-color: #312e81;">ارتقای درآمد (ریال)</th>
            </tr>
          </thead>
          <tbody>
            ${tableContentHtml}
            ${grandTotalRowHtml}
          </tbody>
        </table>

        <!-- Signatures -->
        <div style="margin-top: 50px; display: flex; justify-content: space-between; font-size: 11px; font-weight: 700; color: #334155; border-top: 1px dashed #cbd5e1; padding-top: 20px;">
          <div style="text-align: center; width: 30%;">
            <div>تنظیم‌کننده گزارش مالی کارگاه</div>
            <div style="margin-top: 35px; border-bottom: 1px dotted #94a3b8; width: 80%; margin-x: auto;"></div>
          </div>
          <div style="text-align: center; width: 30%;">
            <div>مدیر دپارتمان حسابداری صنعتی</div>
            <div style="margin-top: 35px; border-bottom: 1px dotted #94a3b8; width: 80%; margin-x: auto;"></div>
          </div>
          <div style="text-align: center; width: 30%;">
            <div>تایید مدیریت عامل</div>
            <div style="margin-top: 35px; border-bottom: 1px dotted #94a3b8; width: 80%; margin-x: auto;"></div>
          </div>
        </div>
      </div>
    `;

    printElement('گزارش و مقایسه عملکرد دوره‌ای', printableHtml);
  };

  const printProfitLossReport = () => {
    const el = document.getElementById('sales-profit-loss-table');
    if (el) {
      printElement('گزارش سود و زیان و بررسی قیمت تمام شده محصولات', el.outerHTML);
    }
  };

  // Input states for UX inline material modifier
  const [editingItemInline, setEditingItemInline] = useState<Item | null>(null);
  const [editingMaterialId, setEditingMaterialId] = useState<string | null>(null);
  // Inline table-row editor states for Active BOM (identical UX to Production Batch table)
  const [editingBomMatId, setEditingBomMatId] = useState<string | null>(null);
  const [editingBomSelectedMatId, setEditingBomSelectedMatId] = useState<string>('');
  const [editingBomQty, setEditingBomQty] = useState<number | ''>('');
  const [editingBomExcludeWeight, setEditingBomExcludeWeight] = useState(false);
  // On-demand print container mounting (avoids keeping thousands of hidden print DOM nodes mounted on every render)
  const [pendingPrintTarget, setPendingPrintTarget] = useState<'pricing' | 'formulation' | null>(null);
  // Debounce ref for batch numeric inputs so typing does not trigger full COGS recompute on every keystroke
  const batchSpecDebounceRef = React.useRef<{ timer: number | null; flush: (() => void) | null }>({
    timer: null,
    flush: null,
  });

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    e.target.select();
  };

  // Dataset extraction
  const products = useMemo(() => db.products.filter(p => p.periodId === activePeriodId), [db.products, activePeriodId]);
  const rawItems = useMemo(() => db.items.filter(i => i.periodId === activePeriodId), [db.items, activePeriodId]);
  const activeRawItems = useMemo(() => rawItems.filter(i => i.isActive), [rawItems]);
  const formulas = useMemo(() => db.productFormulas.filter(f => f.periodId === activePeriodId), [db.productFormulas, activePeriodId]);
  const conversions = useMemo(() => db.unitConversions.filter(c => c.periodId === activePeriodId), [db.unitConversions, activePeriodId]);

  // O(P + F) pre-indexed formula metadata map per product (eliminates repeated O(P*F) scans on every render)
  const productFormulaMetaMap = useMemo(() => {
    const byRawKey = new Map<string, ProductFormula[]>();
    const byNormKey = new Map<string, ProductFormula[]>();

    for (let i = 0; i < formulas.length; i++) {
      const f = formulas[i];
      if (!f.productId) continue;
      const rawKey = String(f.productId).trim();
      const normKey = normalizeAccountingCode(rawKey);
      if (rawKey) {
        const arr = byRawKey.get(rawKey);
        if (arr) arr.push(f);
        else byRawKey.set(rawKey, [f]);
      }
      if (normKey) {
        const arr = byNormKey.get(normKey);
        if (arr) arr.push(f);
        else byNormKey.set(normKey, [f]);
      }
    }

    const map: Record<
      string,
      {
        list: ProductFormula[];
        hasFormula: boolean;
        count: number;
        activeRecipe: ProductFormula | undefined;
        supplyType: ProductSupplyType;
      }
    > = {};

    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      const matchedSet = new Set<ProductFormula>();
      const pAcc = normalizeAccountingCode(p.accountId);
      if (pAcc) {
        const accList = byNormKey.get(pAcc);
        if (accList) accList.forEach(f => matchedSet.add(f));
      }
      if (p.id) {
        const rawId = String(p.id).trim();
        const rawList = byRawKey.get(rawId);
        if (rawList) rawList.forEach(f => matchedSet.add(f));
        const normId = normalizeAccountingCode(p.id);
        if (normId) {
          const normList = byNormKey.get(normId);
          if (normList) normList.forEach(f => matchedSet.add(f));
        }
      }

      const list = Array.from(matchedSet);
      const activeRecipe = list.find(f => f.isActive) || list[0];
      const hasFormula = list.some(f => f.ingredients && f.ingredients.length > 0);
      const supplyType = getProductSupplyType(p, hasFormula);
      map[p.id] = {
        list,
        hasFormula,
        count: list.length,
        activeRecipe,
        supplyType,
      };
    }

    return map;
  }, [products, formulas, getProductSupplyType]);
  const sales = activeSalesRecords;

  // Aggregated sales per canonical productId for the selected month
  const salesTotalsByProductId = useMemo(() => {
    const idLookup: Record<string, string> = {};
    products.forEach(p => {
      idLookup[p.id] = p.id;
      if (p.code) idLookup[p.code.trim().toLowerCase()] = p.id;
      if (p.accountId) idLookup[p.accountId.trim().toLowerCase()] = p.id;
    });
    const map: Record<string, { qtySold: number; netSalesAmount: number }> = {};
    sales.forEach(s => {
      const resolvedId = idLookup[s.productId] || idLookup[String(s.productId || '').trim().toLowerCase()] || s.productId;
      if (!map[resolvedId]) {
        map[resolvedId] = { qtySold: 0, netSalesAmount: 0 };
      }
      map[resolvedId].qtySold += Number(s.qtySold || 0);
      map[resolvedId].netSalesAmount += Number(s.netSalesAmount || 0);
    });
    return map;
  }, [sales, products]);

  // Overhead / Expenses strictly for the selected month (with default-month legacy fallback)
  const overhead = useMemo(() => {
    const exactMatch = (db.periodOverheads || []).find(
      o => o.periodId === activePeriodId &&
        Number(toEnglishDigits(String(o.month ?? ''))) === Number(selectedCogsMonth) &&
        Number(toEnglishDigits(String(o.year ?? ''))) === Number(selectedCogsYear)
    );
    if (exactMatch) return exactMatch;
    if (
      Number(selectedCogsMonth) === Number(defaultPeriodMonthYear.defaultMonth) &&
      Number(selectedCogsYear) === Number(defaultPeriodMonthYear.defaultYear)
    ) {
      return (db.periodOverheads || []).find(o => o.periodId === activePeriodId && o.month === undefined);
    }
    return undefined;
  }, [db.periodOverheads, activePeriodId, selectedCogsMonth, selectedCogsYear, defaultPeriodMonthYear]);

  // Helper: map month/year -> matching registered PayrollPeriod IDs in activePeriodId
  const payrollPeriodIdsByYearMonth = useMemo(() => {
    const map: Record<string, Set<string>> = {};
    (db.payrollPeriods || []).forEach(pp => {
      if (pp.periodId !== activePeriodId) return;
      let y = pp.year !== undefined ? Number(toEnglishDigits(String(pp.year))) : NaN;
      let m = pp.month !== undefined ? Number(toEnglishDigits(String(pp.month))) : NaN;
      if ((isNaN(y) || isNaN(m)) && pp.dateRange) {
        const match = toEnglishDigits(pp.dateRange).match(/(1[34]\d{2})\/(\d{1,2})\//);
        if (match) {
          y = parseInt(match[1], 10);
          m = parseInt(match[2], 10);
        }
      }
      if (!isNaN(y) && !isNaN(m) && m >= 1 && m <= 12) {
        const key = `${y}-${m}`;
        if (!map[key]) map[key] = new Set<string>();
        if (pp.id) map[key].add(pp.id);
      }
    });
    return map;
  }, [db.payrollPeriods, activePeriodId]);

  // Monthly Payroll items strictly for the selected month (with default-month legacy fallback)
  const payrollItems = useMemo(() => {
    const targetPayrollPeriodId = `pp-${activePeriodId}-${selectedCogsYear}-${String(selectedCogsMonth).padStart(2, '0')}`;
    const registeredIds = payrollPeriodIdsByYearMonth[`${selectedCogsYear}-${selectedCogsMonth}`];
    const exactMonthItems = (db.payrollItems || []).filter(p => {
      if (p.periodId !== activePeriodId) return false;
      if (p.payrollPeriodId === targetPayrollPeriodId) return true;
      if (p.payrollPeriodId && registeredIds && registeredIds.has(p.payrollPeriodId)) return true;
      if (p.month !== undefined && p.year !== undefined) {
        return Number(toEnglishDigits(String(p.year))) === Number(selectedCogsYear) &&
               Number(toEnglishDigits(String(p.month))) === Number(selectedCogsMonth);
      }
      return false;
    });
    if (exactMonthItems.length > 0) return exactMonthItems;

    if (
      Number(selectedCogsMonth) === Number(defaultPeriodMonthYear.defaultMonth) &&
      Number(selectedCogsYear) === Number(defaultPeriodMonthYear.defaultYear)
    ) {
      return (db.payrollItems || []).filter(
        p => p.periodId === activePeriodId && p.month === undefined && p.year === undefined && !p.id?.startsWith('pay-settled-')
      );
    }
    return [];
  }, [db.payrollItems, activePeriodId, selectedCogsMonth, selectedCogsYear, defaultPeriodMonthYear, payrollPeriodIdsByYearMonth]);

  // Monthly readiness overview for the 12-month selector grid
  const monthlyCogsReadinessStats = useMemo(() => {
    const stats: Record<number, {
      salesCount: number;
      netSales: number;
      payrollCount: number;
      payrollCost: number;
      hasOverhead: boolean;
      overheadNet: number;
    }> = {};
    for (let m = 1; m <= 12; m++) {
      stats[m] = { salesCount: 0, netSales: 0, payrollCount: 0, payrollCost: 0, hasOverhead: false, overheadNet: 0 };
    }

    (effectiveProductSales || []).forEach(s => {
      if (s.periodId !== activePeriodId) return;
      const m = s.month !== undefined ? Number(s.month) : defaultPeriodMonthYear.defaultMonth;
      const y = s.year !== undefined ? Number(s.year) : defaultPeriodMonthYear.defaultYear;
      if (y === selectedCogsYear && m >= 1 && m <= 12) {
        stats[m].salesCount += 1;
        stats[m].netSales += Number(s.netSalesAmount || 0);
      }
    });

    for (let m = 1; m <= 12; m++) {
      const ppId = `pp-${activePeriodId}-${selectedCogsYear}-${String(m).padStart(2, '0')}`;
      const regIds = payrollPeriodIdsByYearMonth[`${selectedCogsYear}-${m}`];
      const mPayItems = (db.payrollItems || []).filter(p => {
        if (p.periodId !== activePeriodId) return false;
        if (p.payrollPeriodId === ppId) return true;
        if (p.payrollPeriodId && regIds && regIds.has(p.payrollPeriodId)) return true;
        if (p.month !== undefined && p.year !== undefined) {
          return Number(toEnglishDigits(String(p.year))) === selectedCogsYear &&
                 Number(toEnglishDigits(String(p.month))) === m;
        }
        return m === defaultPeriodMonthYear.defaultMonth && selectedCogsYear === defaultPeriodMonthYear.defaultYear && !p.id?.startsWith('pay-settled-');
      });
      stats[m].payrollCount = mPayItems.length;
      stats[m].payrollCost = mPayItems.reduce((acc, pi) => acc + getPayrollItemTotalCost(pi), 0);

      const mOvh = (db.periodOverheads || []).find(
        o => o.periodId === activePeriodId &&
          Number(toEnglishDigits(String(o.month ?? ''))) === m &&
          Number(toEnglishDigits(String(o.year ?? ''))) === selectedCogsYear
      ) || (m === defaultPeriodMonthYear.defaultMonth && selectedCogsYear === defaultPeriodMonthYear.defaultYear
        ? (db.periodOverheads || []).find(o => o.periodId === activePeriodId && o.month === undefined)
        : undefined);
      if (mOvh) {
        stats[m].hasOverhead = true;
        stats[m].overheadNet = (mOvh.operational + mOvh.distributionSales + mOvh.administrative + mOvh.financial) - mOvh.returnsOfExpense;
      }
    }

    return stats;
  }, [effectiveProductSales, db.payrollItems, db.periodOverheads, activePeriodId, selectedCogsYear, defaultPeriodMonthYear, payrollPeriodIdsByYearMonth]);

  const allocations = useMemo(() => (db.personnelAllocations || []).filter(a => a.periodId === activePeriodId), [db.personnelAllocations, activePeriodId]);

  const allocationLookupByEmpCode = useMemo(() => {
    const activeExactMap = new Map<string, PersonnelAllocation>();
    const activeStrippedMap = new Map<string, PersonnelAllocation>();
    const activeListExactMap = new Map<string, PersonnelAllocation[]>();
    const activeListStrippedMap = new Map<string, PersonnelAllocation[]>();
    const fallbackExactMap = new Map<string, PersonnelAllocation>();
    const fallbackStrippedMap = new Map<string, PersonnelAllocation>();

    const isDirectAllocEntry = (a?: PersonnelAllocation): boolean => {
      if (!a || !a.departmentCategoryId || isSharedDeptId(a.departmentCategoryId)) return false;
      const canon = resolveCanonicalCategoryId(a.departmentCategoryId);
      return departments.some(d => !isSharedDeptId(d.id) && d.id === canon);
    };

    const allocPriorityScore = (a: PersonnelAllocation): number => {
      if (isDirectAllocEntry(a)) return 3;
      if (a.departmentCategoryId && !isSharedDeptId(a.departmentCategoryId)) return 2;
      return 1;
    };

    const putBest = (map: Map<string, PersonnelAllocation>, key: string, alloc: PersonnelAllocation) => {
      if (!key) return;
      const existing = map.get(key);
      if (!existing || allocPriorityScore(alloc) >= allocPriorityScore(existing)) {
        map.set(key, alloc);
      }
    };

    const pushAllocList = (map: Map<string, PersonnelAllocation[]>, key: string, alloc: PersonnelAllocation) => {
      if (!key) return;
      const list = map.get(key);
      if (!list) {
        map.set(key, [alloc]);
      } else if (!list.some(item => item.id === alloc.id)) {
        list.push(alloc);
      }
    };

    allocations.forEach(a => {
      const c = normalizeEmpCode(a.employeeCode);
      if (!c) return;
      putBest(activeExactMap, c, a);
      putBest(activeStrippedMap, stripZeroEmpCode(c), a);
      pushAllocList(activeListExactMap, c, a);
      pushAllocList(activeListStrippedMap, stripZeroEmpCode(c), a);
    });

    // Strictly isolated to active period (no cross-period allocation or personnel fallback)
    const personByAnyCode = new Map<string, any>();
    (db.personnel || [])
      .filter(p => p.periodId === activePeriodId)
      .forEach(p => {
        [p.employeeCode, p.attendanceCode, p.accountCode, p.id].forEach(codeCandidate => {
          const c = normalizeEmpCode(codeCandidate);
          if (!c) return;
          personByAnyCode.set(c, p);
          personByAnyCode.set(stripZeroEmpCode(c), p);
        });
      });

    // Shift assignment -> production section -> departmentCategoryId fallback (active period only)
    const sectionDeptById = new Map<string, string>();
    (db.productionSections || [])
      .filter(sec => sec.periodId === activePeriodId)
      .forEach(sec => {
        if (sec?.id && sec.departmentCategoryId && !isSharedDeptId(sec.departmentCategoryId)) {
          sectionDeptById.set(sec.id, sec.departmentCategoryId);
        }
      });
    const sectionAllocByEmpCode = new Map<string, PersonnelAllocation>();
    (db.shiftAssignments || []).forEach(sa => {
      if (sa.periodId !== activePeriodId) return;
      if (sa.year !== undefined && sa.month !== undefined) {
        if (Number(sa.year) !== Number(selectedCogsYear) || Number(sa.month) !== Number(selectedCogsMonth)) return;
      }
      const deptId = sa.deptId ? sectionDeptById.get(sa.deptId) : undefined;
      if (!deptId) return;
      const c = normalizeEmpCode(sa.employeeCode);
      if (!c) return;
      const synthetic: PersonnelAllocation = {
        id: `sec-alloc-${c}`,
        periodId: activePeriodId,
        employeeCode: c,
        departmentCategoryId: deptId
      };
      sectionAllocByEmpCode.set(c, synthetic);
      sectionAllocByEmpCode.set(stripZeroEmpCode(c), synthetic);
    });

    const lookupInMaps = (code: any, exact: Map<string, PersonnelAllocation>, stripped: Map<string, PersonnelAllocation>) => {
      const c = normalizeEmpCode(code);
      if (!c) return undefined;
      return exact.get(c) || stripped.get(stripZeroEmpCode(c));
    };

    const get = (empCode: any): PersonnelAllocation | undefined => {
      const c = normalizeEmpCode(empCode);
      if (!c) return undefined;
      const matchedPerson = personByAnyCode.get(c) || personByAnyCode.get(stripZeroEmpCode(c));
      const candidateCodes = matchedPerson
        ? [c, matchedPerson.employeeCode, matchedPerson.attendanceCode, matchedPerson.accountCode, matchedPerson.id]
        : [c];

      let activeSharedFallback: PersonnelAllocation | undefined = undefined;
      for (const cand of candidateCodes) {
        const hit = lookupInMaps(cand, activeExactMap, activeStrippedMap);
        if (hit) {
          if (isDirectAllocEntry(hit)) return hit;
          if (!activeSharedFallback) activeSharedFallback = hit;
        }
      }
      for (const cand of candidateCodes) {
        const hit = lookupInMaps(cand, sectionAllocByEmpCode, sectionAllocByEmpCode);
        if (hit && isDirectAllocEntry(hit)) return hit;
      }
      for (const cand of candidateCodes) {
        const hit = lookupInMaps(cand, fallbackExactMap, fallbackStrippedMap);
        if (hit && isDirectAllocEntry(hit)) return hit;
      }
      if (activeSharedFallback) return activeSharedFallback;
      for (const cand of candidateCodes) {
        const hit = lookupInMaps(cand, fallbackExactMap, fallbackStrippedMap);
        if (hit) return hit;
      }
      for (const cand of candidateCodes) {
        const hit = lookupInMaps(cand, sectionAllocByEmpCode, sectionAllocByEmpCode);
        if (hit) return hit;
      }
      return undefined;
    };

    const getAll = (empCode: any): PersonnelAllocation[] => {
      const c = normalizeEmpCode(empCode);
      if (!c) return [];
      const matchedPerson = personByAnyCode.get(c) || personByAnyCode.get(stripZeroEmpCode(c));
      const candidateCodes = matchedPerson
        ? [c, matchedPerson.employeeCode, matchedPerson.attendanceCode, matchedPerson.accountCode, matchedPerson.id]
        : [c];

      const seenIds = new Set<string>();
      const collected: PersonnelAllocation[] = [];
      for (const cand of candidateCodes) {
        const key = normalizeEmpCode(cand);
        if (!key) continue;
        const hits = activeListExactMap.get(key) || activeListStrippedMap.get(stripZeroEmpCode(key));
        if (hits) {
          for (const h of hits) {
            if (!seenIds.has(h.id)) {
              seenIds.add(h.id);
              collected.push(h);
            }
          }
        }
      }
      if (collected.length > 0) return collected;

      for (const cand of candidateCodes) {
        const hit = lookupInMaps(cand, sectionAllocByEmpCode, sectionAllocByEmpCode);
        if (hit) return [hit];
      }
      return [];
    };

    return { get, getAll };
  }, [allocations, db.personnelAllocations, db.personnel, db.productionSections, db.shiftAssignments, activePeriodId, selectedCogsYear, selectedCogsMonth, departments, isSharedDeptId, resolveCanonicalCategoryId]);

  const isDirectDeptAllocation = React.useCallback((alloc?: PersonnelAllocation): boolean => {
    if (!alloc || !alloc.departmentCategoryId || isSharedDeptId(alloc.departmentCategoryId)) return false;
    const canon = resolveCanonicalCategoryId(alloc.departmentCategoryId);
    return departments.some(dept => !isSharedDeptId(dept.id) && dept.id === canon);
  }, [isSharedDeptId, departments, resolveCanonicalCategoryId]);

  // Timeline Segments
  const periodSegments = useMemo(() => db.dailyProductionSegments?.filter(s => s.periodId === activePeriodId) || [], [db.dailyProductionSegments, activePeriodId]);

  // Time conversion helper
  const parseTimeToMinutes = (t: string): number => {
    if (!t) return 0;
    const parts = t.split(':');
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    return h * 60 + m;
  };

  // 1. Calculate time coefficients (minutes spent per unit)
  const timeCoefficents = useMemo(() => {
    const coeffs: Record<string, number> = {};
    const accumMinutes: Record<string, number> = {};
    const accumProduced: Record<string, number> = {};

    periodSegments.forEach(seg => {
      const minutes = Math.max(0, parseTimeToMinutes(seg.endTime) - parseTimeToMinutes(seg.startTime));
      accumMinutes[seg.productId] = (accumMinutes[seg.productId] || 0) + minutes;
      accumProduced[seg.productId] = (accumProduced[seg.productId] || 0) + (seg.producedQty || 0);
    });

    products.forEach(p => {
      const minutes = accumMinutes[p.id] || 0;
      const qty = accumProduced[p.id] || 0;
      coeffs[p.id] = qty > 0 ? (minutes / qty) : 0;
    });

    return coeffs;
  }, [periodSegments, products]);

  // Fast mapping of raw items (priority: accountId > id > code)
  const rawItemMap = useMemo(() => {
    const map: Record<string, Item> = {};
    rawItems.forEach(i => {
      if (i.code) {
        const c = normalizeAccountingCode(i.code);
        if (c) {
          map[c] = i;
          map[c.toLowerCase()] = i;
        }
        map[i.code.trim()] = i;
      }
    });
    rawItems.forEach(i => {
      map[i.id] = i;
    });
    rawItems.forEach(i => {
      if (i.accountId) {
        const acc = normalizeAccountingCode(i.accountId);
        if (acc) {
          map[acc] = i;
          map[acc.toLowerCase()] = i;
        }
        map[i.accountId.trim()] = i;
      }
    });
    return map;
  }, [rawItems]);

  const productMap = useMemo(() => {
    const map: Record<string, Product> = {};
    products.forEach(p => {
      if (p.code) {
        const c = normalizeAccountingCode(p.code);
        if (c) {
          map[c] = p;
          map[c.toLowerCase()] = p;
        }
        map[p.code.trim()] = p;
      }
    });
    products.forEach(p => {
      map[p.id] = p;
    });
    products.forEach(p => {
      if (p.accountId) {
        const acc = normalizeAccountingCode(p.accountId);
        if (acc) {
          map[acc] = p;
          map[acc.toLowerCase()] = p;
        }
        map[p.accountId.trim()] = p;
      }
    });
    return map;
  }, [products]);

  const resolveProductByFormulaKey = React.useCallback((formulaProdKey: string): Product | undefined => {
    if (!formulaProdKey) return undefined;
    const norm = normalizeAccountingCode(formulaProdKey);
    return (
      (norm ? products.find(p => p.accountId && normalizeAccountingCode(p.accountId) === norm) : undefined) ||
      products.find(p => p.id === formulaProdKey) ||
      (norm ? products.find(p => p.code && normalizeAccountingCode(p.code) === norm) : undefined)
    );
  }, [products]);

  const resolveMaterialByKey = React.useCallback(
    (
      matKey: string,
      options?: { allowAnyProduct?: boolean; preferProduct?: boolean }
    ): { item?: Item; wip?: Product; isWip: boolean; isLinkedProduct?: boolean } => {
      if (!matKey) return { isWip: false };
      if (options?.preferProduct || options?.allowAnyProduct) {
        return resolveFormulaMaterial(matKey, rawItems, products, options);
      }
      const norm = normalizeAccountingCode(matKey);
      const itemByAcc = norm ? rawItems.find(i => i.accountId && normalizeAccountingCode(i.accountId) === norm) : undefined;
      if (itemByAcc) return { item: itemByAcc, isWip: false };
      const wipByAcc = norm ? products.find(p => p.isWip && p.accountId && normalizeAccountingCode(p.accountId) === norm) : undefined;
      if (wipByAcc) return { wip: wipByAcc, isWip: true };

      const itemById = rawItems.find(i => i.id === matKey);
      if (itemById) return { item: itemById, isWip: false };
      const wipById = products.find(p => p.isWip && p.id === matKey);
      if (wipById) return { wip: wipById, isWip: true };

      const itemByCode = norm ? rawItems.find(i => i.code && normalizeAccountingCode(i.code) === norm) : undefined;
      if (itemByCode) return { item: itemByCode, isWip: false };
      const wipByCode = norm ? products.find(p => p.isWip && p.code && normalizeAccountingCode(p.code) === norm) : undefined;
      if (wipByCode) return { wip: wipByCode, isWip: true };

      return { isWip: false };
    },
    [rawItems, products]
  );

  const findMaterialConversion = React.useCallback((matKey: string, resolvedItem?: Item | null): UnitConversion | undefined => {
    const normKey = normalizeAccountingCode(matKey);
    const itemId = resolvedItem?.id;
    const itemAcc = resolvedItem?.accountId ? normalizeAccountingCode(resolvedItem.accountId) : '';
    return conversions.find(c => {
      if (!c.rawMaterialId) return false;
      const convNorm = normalizeAccountingCode(c.rawMaterialId);
      if (matKey && (c.rawMaterialId === matKey || (normKey && convNorm === normKey))) return true;
      if (itemId && c.rawMaterialId === itemId) return true;
      if (itemAcc && convNorm === itemAcc) return true;
      return false;
    });
  }, [conversions]);

  // Validation: If sales are registered
  const isSalesRegistered = useMemo(() => sales.length > 0, [sales]);

  // Total sales volume & net value metrics
  const totalSalesVolumeAndValue = useMemo(() => {
    let qtyTot = 0;
    let netTot = 0;
    sales.forEach(s => {
      qtyTot += s.qtySold;
      netTot += s.netSalesAmount;
    });
    return { qtyTot, netTot };
  }, [sales]);

  // Formula products tabs settings
  const [selectedProductId, setSelectedProductId] = useState(products[0]?.id || '');
  const [formulaSearchQuery, setFormulaSearchQuery] = useState('');
  const [formulaFilter, setFormulaFilter] = useState<'all' | 'has_formula' | 'no_formula' | 'resale' | 'repackaged'>('all');
  const [formulaCategoryFilter, setFormulaCategoryFilter] = useState<string>('all');

  // Timeline Scheduler States
  const [timelineProductId, setTimelineProductId] = useState('');
  const [timelineDuration, setTimelineDuration] = useState(0);
  const [timelineProducedQty, setTimelineProducedQty] = useState(0);
  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [liveSearchQuery, setLiveSearchQuery] = useState('');
  const [onlyOperational, setOnlyOperational] = useState(false);
  const [timelineSearchQuery, setTimelineSearchQuery] = useState('');

  const filteredPeriodSegments = useMemo(() => {
    if (!timelineSearchQuery) return periodSegments;
    return periodSegments.filter(seg => {
      const prod = products.find(p => p.id === seg.productId);
      if (!prod) return false;
      return matchPersianString(prod.name, timelineSearchQuery) || matchPersianString(prod.code, timelineSearchQuery);
    });
  }, [periodSegments, products, timelineSearchQuery]);

  const searchedLiveProducts = useMemo(() => {
    let list = products;
    if (onlyOperational) {
      list = products.filter(p => (timeCoefficents[p.id] || 0) > 0);
    }
    if (!liveSearchQuery) return list;
    return list.filter(p => matchPersianString(p.name, liveSearchQuery) || matchPersianString(p.code, liveSearchQuery));
  }, [products, liveSearchQuery, onlyOperational, timeCoefficents]);

  // Formula Items constructor draft states
  const [draftMaterialId, setDraftMaterialId] = useState('');
  const [draftMaterialQty, setDraftMaterialQty] = useState(0);
  const [draftMaterialExcludeWeight, setDraftMaterialExcludeWeight] = useState(false);
  const [copySourceProductId, setCopySourceProductId] = useState('');
  const [copyBatchSourceProductId, setCopyBatchSourceProductId] = useState('');

  React.useEffect(() => {
    if (batchSpecDebounceRef.current.timer !== null) {
      window.clearTimeout(batchSpecDebounceRef.current.timer);
      batchSpecDebounceRef.current.timer = null;
    }
    if (batchSpecDebounceRef.current.flush) {
      const fn = batchSpecDebounceRef.current.flush;
      batchSpecDebounceRef.current.flush = null;
      fn();
    }
    setCopySourceProductId('');
    setCopyBatchSourceProductId('');
    setShowCopyBatchDrawer(false);
    setIsEditingWeight(false);
    setTempWeight('');
    setDraftMaterialExcludeWeight(false);
    setEditingBomMatId(null);
    setEditingBomSelectedMatId('');
    setEditingBomQty('');
    setEditingBomExcludeWeight(false);
  }, [selectedProductId]);

  React.useEffect(() => {
    setFormulaCategoryFilter('all');
    setAnalyticsCategoryFilter('all');
    setComparisonCategoryFilter('all');
    setSelectedAllocationCatId('all');
  }, [activePeriodId]);

  React.useEffect(() => {
    if (products.length > 0) {
      if (!selectedProductId || !products.some(p => p.id === selectedProductId)) {
        setSelectedProductId(products[0].id);
      }
    } else {
      setSelectedProductId('');
    }
  }, [products, selectedProductId]);

  const selectedProductData = useMemo(() => {
    return products.find(p => p.id === selectedProductId);
  }, [products, selectedProductId]);

  const selectedProductFormulaKey = useMemo(() => {
    return selectedProductData ? getProductFormulaKey(selectedProductData) : selectedProductId;
  }, [selectedProductData, selectedProductId]);

  // Multiple Formulas states
  const [selectedFormulaId, setSelectedFormulaId] = useState<string | null>(null);
  const [isCreatingFormula, setIsCreatingFormula] = useState(false);
  const [newFormulaName, setNewFormulaName] = useState('');
  const [cloneCurrentFormula, setCloneCurrentFormula] = useState(true);
  const [editingFormulaId, setEditingFormulaId] = useState<string | null>(null);
  const [renamingValue, setRenamingValue] = useState('');
  const [isEditingWeight, setIsEditingWeight] = useState(false);
  const [tempWeight, setTempWeight] = useState('');

  // Formulation workspace & Batch workshop calculator states (per-formula persistent batchSpec)
  const [formulaWorkspaceTab, setFormulaWorkspaceTab] = useState<'bom' | 'batch'>('bom');
  const [showCopyFormulaDrawer, setShowCopyFormulaDrawer] = useState(false);
  const [showCopyBatchDrawer, setShowCopyBatchDrawer] = useState(false);
  const [batchOutputWeight, setBatchOutputWeight] = useState<number | ''>('');
  const [batchWastagePercent, setBatchWastagePercent] = useState<number | ''>('');
  const [batchTargetWeight, setBatchTargetWeight] = useState<number | ''>('');
  const [batchIngredients, setBatchIngredients] = useState<ProductFormulaItem[]>([]);
  const [batchDraftMaterialId, setBatchDraftMaterialId] = useState('');
  const [batchDraftQty, setBatchDraftQty] = useState<number | ''>('');
  const [batchDraftExcludeWeight, setBatchDraftExcludeWeight] = useState(false);
  const [batchSearchQuery, setBatchSearchQuery] = useState('');
  const [editingBatchMatId, setEditingBatchMatId] = useState<string | null>(null);
  const [editingBatchMatSelectedId, setEditingBatchMatSelectedId] = useState<string>('');
  const [editingBatchMatQty, setEditingBatchMatQty] = useState<number | ''>('');
  const [editingBatchMatExcludeWeight, setEditingBatchMatExcludeWeight] = useState(false);
  const [batchFeedback, setBatchFeedback] = useState<{ type: 'saved' | 'applied' | 'info'; text: string } | null>(null);

  // WIP (Semi-finished) Products definition states
  const [wipCode, setWipCode] = useState('');
  const [wipAccountId, setWipAccountId] = useState('');
  const [wipName, setWipName] = useState('');
  const [wipCategoryId, setWipCategoryId] = useState('');
  const [wipUnit, setWipUnit] = useState<'عدد' | 'کیلو'>('کیلو');
  const [wipWeight, setWipWeight] = useState<number | ''>('');
  const [wipPackageType, setWipPackageType] = useState<'سلفون' | 'شیرینک' | 'لانچ باکس' | 'جعبه'>('سلفون');
  const [wipBarcode, setWipBarcode] = useState('');
  const [wipQtyPerPackage, setWipQtyPerPackage] = useState<number>(1);
  const [wipWeightPerPackage, setWipWeightPerPackage] = useState<number>(1);
  const [wipEditingId, setWipEditingId] = useState<string | null>(null);

  React.useEffect(() => {
    if (!wipEditingId) {
      setWipCategoryId(prev => {
        if (prev && productCategories.some(c => c.id === prev)) return prev;
        return productCategories.find(c => !isSharedDeptId(c.id))?.id || productCategories[0]?.id || '';
      });
    }
  }, [productCategories, activePeriodId, wipEditingId, isSharedDeptId]);

  const handleSaveWipProduct = (e: React.FormEvent) => {
    e.preventDefault();
    if (!wipCode || !wipName) {
      feedback.warning('لطفا کد و نام کالای در جریان ساخت را تکمیل فرمایید.');
      return;
    }

    const weightNum = wipWeight === '' ? 1000 : Number(wipWeight);
    const defaultWipCatId = productCategories.find(c => !isSharedDeptId(c.id))?.id || productCategories[0]?.id || '';
    const resolvedWipCatId = (wipCategoryId && productCategories.some(c => c.id === wipCategoryId)) ? wipCategoryId : defaultWipCatId;

    const wipId = wipEditingId || nextSimpleId(db.products, 'prod');
    const wipData: Product = {
      id: wipId,
      periodId: activePeriodId,
      code: wipCode.trim(),
      accountId: wipAccountId.trim(),
      name: wipName.trim(),
      categoryId: resolvedWipCatId,
      unit: wipUnit,
      barcode: wipBarcode.trim() || wipId,
      packageType: wipPackageType,
      qtyPerPackage: wipQtyPerPackage || 1,
      weightPerPackage: wipWeightPerPackage || 1,
      salePrice: 0,
      cogsPrice: 0,
      weight: weightNum,
      isWip: true
    };

    let updatedProducts = [...db.products];
    let updatedFormulas = db.productFormulas;
    if (wipEditingId) {
      const oldWip = db.products.find(p => p.id === wipEditingId);
      updatedProducts = updatedProducts.map(p => p.id === wipEditingId ? wipData : p);
      if (oldWip) {
        const oldKey = getProductFormulaKey(oldWip);
        const newKey = getProductFormulaKey(wipData);
        if (oldKey && newKey && oldKey !== newKey && Array.isArray(db.productFormulas)) {
          updatedFormulas = db.productFormulas.map(f => {
            if (f.periodId && f.periodId !== activePeriodId) return f;
            let changed = false;
            let nextProductId = f.productId;
            if (doesFormulaMatchProduct(f.productId, oldWip)) {
              nextProductId = newKey;
              changed = true;
            }
            const nextIngredients = (f.ingredients || []).map(ing => {
              if (doesIngredientMatchMaterial(ing.rawMaterialId, oldWip)) {
                changed = true;
                return { ...ing, rawMaterialId: newKey };
              }
              return ing;
            });
            let nextBatchSpec = f.batchSpec;
            if (f.batchSpec && Array.isArray(f.batchSpec.ingredients)) {
              let batchChanged = false;
              const nextBatchIngs = f.batchSpec.ingredients.map(ing => {
                if (doesIngredientMatchMaterial(ing.rawMaterialId, oldWip)) {
                  batchChanged = true;
                  return { ...ing, rawMaterialId: newKey };
                }
                return ing;
              });
              if (batchChanged) {
                changed = true;
                nextBatchSpec = { ...f.batchSpec, ingredients: nextBatchIngs };
              }
            }
            return changed ? { ...f, productId: nextProductId, ingredients: nextIngredients, batchSpec: nextBatchSpec } : f;
          });
        }
      }
      feedback.success('کالای در جریان ساخت با موفقیت ویرایش شد.');
    } else {
      updatedProducts.push(wipData);
      feedback.success('کالای در جریان ساخت جدید با موفقیت ثبت شد.');
    }

    onUpdateDb({
      ...db,
      products: updatedProducts,
      productFormulas: updatedFormulas
    });

    // Reset Form
    setWipCode('');
    setWipAccountId('');
    setWipName('');
    setWipCategoryId(defaultWipCatId);
    setWipUnit('کیلو');
    setWipWeight('');
    setWipPackageType('سلفون');
    setWipBarcode('');
    setWipQtyPerPackage(1);
    setWipWeightPerPackage(1);
    setWipEditingId(null);
  };

  const handleEditWipProduct = (p: Product) => {
    setWipEditingId(p.id);
    setWipCode(p.code);
    setWipAccountId(p.accountId || '');
    setWipName(p.name);
    setWipCategoryId(p.categoryId);
    setWipUnit(p.unit);
    setWipWeight(p.weight || '');
    setWipPackageType(p.packageType || 'سلفون');
    setWipBarcode(p.barcode || '');
    setWipQtyPerPackage(p.qtyPerPackage || 1);
    setWipWeightPerPackage(p.weightPerPackage || 1);
    
    // Smooth scroll to form
    const element = document.getElementById('wip-form-anchor');
    if (element) {
      element.scrollIntoView({ behavior: 'smooth' });
    }
  };

  const handleDeleteWipProduct = async (id: string) => {
    if (!(await feedback.confirm({ title: 'حذف کالای در جریان ساخت', message: 'آیا از حذف این کالای در جریان ساخت اطمینان دارید؟ ارتباط فرمولاسیون بر اساس کد حسابداری محفوظ خواهد ماند تا در صورت ثبت مجدد بازیابی شود.', confirmLabel: 'حذف', variant: 'danger' }))) {
      return;
    }

    const updatedProducts = db.products.filter(p => p.id !== id);

    onUpdateDb({
      ...db,
      products: updatedProducts
    });

    feedback.info('کالای در جریان ساخت حذف گردید.');
  };

  const exportWipToCSV = () => {
    const headers = [
      'کد کالا',
      'نام کالا',
      'کد حسابداری',
      'دپارتمان',
      'واحد سنجش (عدد یا کیلو)',
      'وزن مبنا (گرم)',
      'نوع بسته‌بندی (سلفون/شیرینک/لانچ باکس/جعبه)',
      'بارکد'
    ];

    const wipProducts = db.products.filter(p => p.isWip && p.periodId === activePeriodId);
    const rows = wipProducts.map(p => {
      const categoryName = productCategories.find(c => c.id === p.categoryId)?.name || '';
      return [
        p.code || '',
        p.name || '',
        p.accountId || '',
        categoryName,
        p.unit || 'کیلو',
        (p.weight || 1000).toString(),
        p.packageType || 'سلفون',
        p.barcode || ''
      ];
    });

    if (rows.length === 0) {
      const sampleRows = [
        ['WIP-101', 'سس مخصوص سیر کارگاهی', '14020101', 'آشپزخانه گرم', 'کیلو', '1000', 'سلفون', 'wip-101'],
        ['WIP-102', 'نان برگر دست‌ساز کنجدی', '14020102', 'نانوایی', 'عدد', '80', 'شیرینک', 'wip-102']
      ];
      downloadCSV('Gatan_Wip_Products_Template', headers, sampleRows);
    } else {
      downloadCSV('Gatan_Wip_Products', headers, rows);
    }
  };

  const handleImportWipCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const buffer = event.target?.result as ArrayBuffer;
        if (!buffer) {
          feedback.error('فایل یا خوانده نشد یا فاقد داده است.');
          return;
        }

        const text = decodeFileBuffer(buffer);
        const rows = parseCSVText(text);
        if (rows.length <= 1) {
          feedback.error('داده‌های معتبری یافت نشد.');
          return;
        }

        let loadedRowsCount = 0;
        let skippedRowsCount = 0;

        const updatedProducts = [...db.products];

        for (let i = 1; i < rows.length; i++) {
          const row = rows[i];
          if (row.length < 2) {
            skippedRowsCount++;
            continue;
          }

          const code = row[0].trim();
          const name = row[1].trim();
          if (!code || !name) {
            skippedRowsCount++;
            continue;
          }

          const accountId = row[2] ? row[2].trim() : '';
          const deptName = row[3] ? row[3].trim() : '';
          let unitRaw = row[4] ? row[4].trim() : 'کیلو';
          let unit: 'عدد' | 'کیلو' = 'کیلو';
          if (unitRaw === 'عدد' || unitRaw.includes('number')) {
            unit = 'عدد';
          }

          const weight = row[5] ? parseNumber(row[5]) : 1000;
          let pkgType: 'سلفون' | 'شیرینک' | 'لانچ باکس' | 'جعبه' = 'سلفون';
          const pkgRaw = row[6] ? row[6].trim() : 'سلفون';
          if (['سلفون', 'شیرینک', 'لانچ باکس', 'جعبه'].includes(pkgRaw)) {
            pkgType = pkgRaw as any;
          }

          // Find department ID by name (strictly active period)
          let categoryId = productCategories[0]?.id || '';
          if (deptName) {
            const matchedCat = productCategories.find(c => matchPersianString(c.name, deptName));
            if (matchedCat) {
              categoryId = matchedCat.id;
            }
          }

          // Check if product with this code already exists as a WIP in the active period
          const existingIdx = updatedProducts.findIndex(p => p.isWip && p.periodId === activePeriodId && p.code.toLowerCase() === code.toLowerCase());
          const nextId = existingIdx !== -1 ? updatedProducts[existingIdx].id : nextSimpleId(updatedProducts, 'prod');
          const barcode = row[7] ? row[7].trim() : nextId;

          const wipData: Product = {
            id: nextId,
            periodId: activePeriodId,
            code,
            accountId,
            name,
            categoryId,
            unit,
            barcode,
            packageType: pkgType,
            qtyPerPackage: 1,
            weightPerPackage: 1,
            salePrice: 0,
            cogsPrice: 0,
            weight: weight || 1000,
            isWip: true
          };

          if (existingIdx !== -1) {
            updatedProducts[existingIdx] = wipData;
          } else {
            updatedProducts.push(wipData);
          }
          loadedRowsCount++;
        }

        onUpdateDb({
          ...db,
          products: updatedProducts
        });

        feedback.success(`عملیات واردسازی با موفقیت انجام شد:\nتعداد ${toPersianDigits(loadedRowsCount)} ردیف کالای نیمه‌ساخته بارگذاری یا به‌روزرسانی شد.\nتعداد ${toPersianDigits(skippedRowsCount)} ردیف نادیده گرفته شد.`);
      } catch (err: any) {
        feedback.error('خطا در پردازش فایل: ' + err.message);
      }
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const getConsumptionUnitWeightMultiplierGrams = React.useCallback((unit?: string): number | null => {
    const normalized = String(unit || '')
      .trim()
      .replace(/ي/g, 'ی')
      .replace(/ك/g, 'ک')
      .replace(/[\u200c\s]+/g, ' ')
      .toLowerCase();
    if (!normalized || normalized === 'گرم/واحد') return 1;
    if (normalized.includes('میلی گرم') || normalized === 'mg') return 0.001;
    if (normalized.includes('کیلو') || normalized === 'kg' || normalized === 'kilogram') return 1000;
    if (normalized.includes('میلی لیتر') || normalized.includes('سی سی') || normalized === 'ml' || normalized === 'cc') return 1;
    if (normalized.includes('لیتر') || normalized === 'l' || normalized === 'liter') return 1000;
    if (normalized.includes('گرم') || normalized === 'g' || normalized === 'gr' || normalized === 'gram') return 1;
    return null;
  }, []);

  const isNonWeightConsumptionUnit = React.useCallback((unit?: string): boolean => {
    return getConsumptionUnitWeightMultiplierGrams(unit) === null;
  }, [getConsumptionUnitWeightMultiplierGrams]);

  const resolveBatchMaterialProfile = React.useCallback((rawMaterialId: string, preferProduct = false) => {
    if (!rawMaterialId) {
      return { consumptionUnit: 'گرم', factor: 1, standardWastePercent: 0, wasteMultiplier: 1, source: 'legacy_default' as const };
    }
    const resolved = resolveMaterialByKey(rawMaterialId, preferProduct ? { allowAnyProduct: true, preferProduct: true } : undefined);
    if (resolved.item) {
      return resolveItemCogsProfile(resolved.item, findMaterialConversion(rawMaterialId, resolved.item));
    }
    if (resolved.wip) {
      const isKg = resolved.wip.unit === 'کیلو';
      return {
        consumptionUnit: isKg ? 'گرم' : 'عدد',
        factor: isKg ? 1000 : 1,
        standardWastePercent: 0,
        wasteMultiplier: 1,
        source: 'legacy_default' as const,
      };
    }
    const matched = findMaterialConversion(rawMaterialId, undefined);
    return {
      consumptionUnit: matched?.consumptionUnit || 'گرم',
      factor: matched ? matched.factor : 1,
      standardWastePercent: 0,
      wasteMultiplier: 1,
      source: matched ? ('manual_conversion' as const) : ('legacy_default' as const),
    };
  }, [resolveMaterialByKey, findMaterialConversion]);

  const getBatchWeightContributionGrams = React.useCallback((item: ProductFormulaItem): number => {
    if (item.excludeFromBatchWeight) return 0;
    const qty = Number(item.quantity) || 0;
    if (qty <= 0) return 0;
    const preferProd = isLinkedFormulaItem(item);
    const profile = resolveBatchMaterialProfile(item.rawMaterialId, preferProd);
    const unitMult = getConsumptionUnitWeightMultiplierGrams(profile.consumptionUnit);
    if (unitMult !== null) {
      return qty * unitMult;
    }
    const resolved = resolveMaterialByKey(item.rawMaterialId, preferProd ? { allowAnyProduct: true, preferProduct: true } : undefined);
    if (resolved.wip && typeof resolved.wip.weight === 'number' && resolved.wip.weight > 0) {
      return qty * resolved.wip.weight;
    }
    if (resolved.item && resolved.item.unit === 'کیلویی' && profile.factor > 0) {
      return qty * (1000 / profile.factor);
    }
    return 0;
  }, [resolveBatchMaterialProfile, getConsumptionUnitWeightMultiplierGrams, resolveMaterialByKey]);

  const formatBatchQtyValue = (val: number): string => {
    if (!Number.isFinite(val)) return toPersianDigits(0);
    const abs = Math.abs(val);
    const rounded = abs > 0 && abs < 1 ? Number(val.toFixed(4)) : Number(val.toFixed(2));
    return toPersianDigits(rounded);
  };

  const buildNormalizedBatchSpec = (
    nextIngredients: ProductFormulaItem[],
    nextOutputWeight: number | '',
    nextWastagePercent: number | '',
    nextTargetWeight: number | ''
  ): ProductFormulaBatchSpec => ({
    ingredients: nextIngredients.map(item => {
      const preferProd = isLinkedFormulaItem(item);
      const resolved = resolveMaterialByKey(item.rawMaterialId, preferProd ? { allowAnyProduct: true, preferProduct: true } : undefined);
      const ent = resolved.item || resolved.wip;
      return {
        rawMaterialId: ent ? getMaterialFormulaKey(ent) : (normalizeAccountingCode(item.rawMaterialId) || item.rawMaterialId),
        quantity: item.quantity,
        ...(item.excludeFromBatchWeight ? { excludeFromBatchWeight: true } : {}),
        ...(item.linkedPriceBasis ? { linkedPriceBasis: item.linkedPriceBasis } : {}),
        ...(item.linkedSourceStageId ? { linkedSourceStageId: item.linkedSourceStageId } : {}),
        ...(item.excludedLinkedKeys && item.excludedLinkedKeys.length > 0
          ? { excludedLinkedKeys: item.excludedLinkedKeys }
          : {}),
      };
    }),
    outputWeight: typeof nextOutputWeight === 'number' && Number.isFinite(nextOutputWeight) && nextOutputWeight > 0 ? nextOutputWeight : undefined,
    wastagePercent: typeof nextWastagePercent === 'number' && Number.isFinite(nextWastagePercent) && nextWastagePercent >= 0 ? nextWastagePercent : undefined,
    targetWeight: typeof nextTargetWeight === 'number' && Number.isFinite(nextTargetWeight) && nextTargetWeight > 0 ? nextTargetWeight : undefined,
    updatedAt: new Date().toISOString()
  });

  // Persist batchSpec strictly to the currently selected formula WITHOUT touching active BOM ingredients
  const persistBatchSpecToFormula = (
    nextIngredients: ProductFormulaItem[],
    nextOutputWeight: number | '',
    nextWastagePercent: number | '',
    nextTargetWeight: number | '',
    feedbackMessage?: string
  ) => {
    if (!selectedProductId) return;
    const nextBatchSpec = buildNormalizedBatchSpec(
      nextIngredients,
      nextOutputWeight,
      nextWastagePercent,
      nextTargetWeight
    );

    let updatedFormulas = [...db.productFormulas];
    const matchedRecipeObj = activeFormulaData;

    if (matchedRecipeObj) {
      updatedFormulas = updatedFormulas.map(f =>
        f.id === matchedRecipeObj.id
          ? { ...f, productId: selectedProductFormulaKey, batchSpec: nextBatchSpec }
          : f
      );
      onUpdateDb({ ...db, productFormulas: updatedFormulas });
    } else if (nextIngredients.length > 0 || nextBatchSpec.outputWeight || nextBatchSpec.targetWeight || nextBatchSpec.wastagePercent !== undefined) {
      const newFormulaId = nextSimpleId(updatedFormulas, 'form');
      updatedFormulas.push({
        id: newFormulaId,
        periodId: activePeriodId,
        productId: selectedProductFormulaKey,
        ingredients: [],
        batchSpec: nextBatchSpec,
        name: 'فرمول اصلی',
        isActive: productFormulas.length === 0
      });
      onUpdateDb({ ...db, productFormulas: updatedFormulas });
      setSelectedFormulaId(newFormulaId);
    }

    if (feedbackMessage) {
      setBatchFeedback({ type: 'saved', text: feedbackMessage });
    }
  };

  const flushPendingBatchSpecSave = () => {
    if (batchSpecDebounceRef.current.timer !== null) {
      window.clearTimeout(batchSpecDebounceRef.current.timer);
      batchSpecDebounceRef.current.timer = null;
    }
    if (batchSpecDebounceRef.current.flush) {
      const fn = batchSpecDebounceRef.current.flush;
      batchSpecDebounceRef.current.flush = null;
      fn();
    }
  };

  // Debounced auto-save for typing inside numeric batch parameters (keeps input silky-fast)
  const schedulePersistBatchSpec = (
    nextIngredients: ProductFormulaItem[],
    nextOutputWeight: number | '',
    nextWastagePercent: number | '',
    nextTargetWeight: number | ''
  ) => {
    if (batchSpecDebounceRef.current.timer !== null) {
      window.clearTimeout(batchSpecDebounceRef.current.timer);
      batchSpecDebounceRef.current.timer = null;
    }
    const snapshotFormulaId = activeFormulaData?.id || null;
    const snapshotProductKey = selectedProductFormulaKey;
    const snapshotPeriodId = activePeriodId;
    const snapshotIsFirst = productFormulas.length === 0;
    const nextBatchSpec = buildNormalizedBatchSpec(
      nextIngredients,
      nextOutputWeight,
      nextWastagePercent,
      nextTargetWeight
    );

    const commit = () => {
      let updatedFormulas = [...db.productFormulas];
      if (snapshotFormulaId) {
        updatedFormulas = updatedFormulas.map(f =>
          f.id === snapshotFormulaId
            ? { ...f, productId: snapshotProductKey, batchSpec: nextBatchSpec }
            : f
        );
        onUpdateDb({ ...db, productFormulas: updatedFormulas });
      } else if (
        nextIngredients.length > 0 ||
        nextBatchSpec.outputWeight ||
        nextBatchSpec.targetWeight ||
        nextBatchSpec.wastagePercent !== undefined
      ) {
        const newFormulaId = nextSimpleId(updatedFormulas, 'form');
        updatedFormulas.push({
          id: newFormulaId,
          periodId: snapshotPeriodId,
          productId: snapshotProductKey,
          ingredients: [],
          batchSpec: nextBatchSpec,
          name: 'فرمول اصلی',
          isActive: snapshotIsFirst
        });
        onUpdateDb({ ...db, productFormulas: updatedFormulas });
        setSelectedFormulaId(newFormulaId);
      }
    };

    batchSpecDebounceRef.current.flush = commit;
    batchSpecDebounceRef.current.timer = window.setTimeout(() => {
      batchSpecDebounceRef.current.timer = null;
      batchSpecDebounceRef.current.flush = null;
      commit();
    }, 350);
  };

  const handleLoadIngredientsFromActive = () => {
    if (!activeFormulaData || activeFormulaData.ingredients.length === 0) {
      setBatchFeedback({ type: 'info', text: 'فرمولاسیون فعال فعلی فاقد ماده اولیه ثبت‌شده است.' });
      return;
    }
    const mapped: ProductFormulaItem[] = activeFormulaData.ingredients.map(item => {
      const resolved = resolveMaterialByKey(item.rawMaterialId);
      const ent = resolved.item || resolved.wip;
      const resolvedKey = ent ? getMaterialFormulaKey(ent) : item.rawMaterialId;
      const prof = resolveBatchMaterialProfile(resolvedKey);
      const excludeWeight =
        item.excludeFromBatchWeight !== undefined
          ? Boolean(item.excludeFromBatchWeight)
          : isNonWeightConsumptionUnit(prof.consumptionUnit);
      return {
        rawMaterialId: resolvedKey,
        quantity: item.quantity,
        ...(excludeWeight ? { excludeFromBatchWeight: true } : {})
      };
    });
    setBatchIngredients(mapped);
    persistBatchSpecToFormula(
      mapped,
      batchOutputWeight,
      batchWastagePercent,
      batchTargetWeight,
      `تعداد ${toPersianDigits(mapped.length)} ماده اولیه از فرمول فعال در بچ تولید بارگذاری و ذخیره شد.`
    );
  };

  const handleAddBatchIngredient = () => {
    if (!batchDraftMaterialId) {
      setBatchFeedback({ type: 'info', text: 'لطفاً ابتدا ماده اولیه یا کالای نیمه‌ساخته را انتخاب کنید.' });
      return;
    }
    const parsedQty = Number(batchDraftQty);
    if (isNaN(parsedQty) || parsedQty <= 0) {
      setBatchFeedback({ type: 'info', text: 'مقدار مصرفی در بچ تولید باید بزرگ‌تر از صفر باشد.' });
      return;
    }

    const existingIdx = batchIngredients.findIndex(item => item.rawMaterialId === batchDraftMaterialId);
    const nextItem: ProductFormulaItem = {
      rawMaterialId: batchDraftMaterialId,
      quantity: parsedQty,
      ...(batchDraftExcludeWeight ? { excludeFromBatchWeight: true } : {})
    };
    const nextList: ProductFormulaItem[] =
      existingIdx >= 0
        ? batchIngredients.map((item, idx) => (idx === existingIdx ? nextItem : item))
        : [...batchIngredients, nextItem];

    setBatchIngredients(nextList);
    persistBatchSpecToFormula(
      nextList,
      batchOutputWeight,
      batchWastagePercent,
      batchTargetWeight,
      'ماده مصرفی در بچ تولید ثبت و به‌صورت خودکار ذخیره شد.'
    );

    setBatchDraftMaterialId('');
    setBatchDraftQty('');
    setBatchDraftExcludeWeight(false);
  };

  const handleRemoveBatchIngredient = (rawMatId: string) => {
    const nextList = batchIngredients.filter(item => item.rawMaterialId !== rawMatId);
    setBatchIngredients(nextList);
    persistBatchSpecToFormula(nextList, batchOutputWeight, batchWastagePercent, batchTargetWeight);
    if (editingBatchMatId === rawMatId) {
      setEditingBatchMatId(null);
      setEditingBatchMatQty('');
      setEditingBatchMatSelectedId('');
      setEditingBatchMatExcludeWeight(false);
    }
  };

  const handleStartInlineEditBatch = (rawMatId: string, currentQty: number, excludeFromBatchWeight?: boolean) => {
    setEditingBatchMatId(rawMatId);
    setEditingBatchMatSelectedId(rawMatId);
    setEditingBatchMatQty(currentQty);
    setEditingBatchMatExcludeWeight(Boolean(excludeFromBatchWeight));
  };

  const handleSaveInlineEditBatch = (originalRawMatId: string) => {
    const parsedQty = Number(editingBatchMatQty);
    if (isNaN(parsedQty) || parsedQty <= 0) {
      setBatchFeedback({ type: 'info', text: 'مقدار مصرفی در بچ باید بزرگ‌تر از صفر باشد.' });
      return;
    }
    if (!editingBatchMatSelectedId) {
      setBatchFeedback({ type: 'info', text: 'لطفاً کالا یا ماده مصرفی مناسب را انتخاب کنید.' });
      return;
    }

    if (editingBatchMatSelectedId !== originalRawMatId) {
      const alreadyExists = batchIngredients.some(item => item.rawMaterialId === editingBatchMatSelectedId);
      if (alreadyExists) {
        setBatchFeedback({ type: 'info', text: 'این کالا قبلاً در لیست مواد بچ تولید ثبت شده است.' });
        return;
      }
    }

    const nextList: ProductFormulaItem[] = batchIngredients.map(item =>
      item.rawMaterialId === originalRawMatId
        ? {
            rawMaterialId: editingBatchMatSelectedId,
            quantity: parsedQty,
            ...(editingBatchMatExcludeWeight ? { excludeFromBatchWeight: true } : {})
          }
        : item
    );
    setBatchIngredients(nextList);
    persistBatchSpecToFormula(
      nextList,
      batchOutputWeight,
      batchWastagePercent,
      batchTargetWeight,
      'تغییرات ردیف بچ تولید ذخیره شد.'
    );
    setEditingBatchMatId(null);
    setEditingBatchMatQty('');
    setEditingBatchMatSelectedId('');
    setEditingBatchMatExcludeWeight(false);
  };

  const handleCancelInlineEditBatch = () => {
    setEditingBatchMatId(null);
    setEditingBatchMatQty('');
    setEditingBatchMatSelectedId('');
    setEditingBatchMatExcludeWeight(false);
  };

  const handleSaveBatchSpecExplicit = () => {
    if (!selectedProductId) return;
    persistBatchSpecToFormula(
      batchIngredients,
      batchOutputWeight,
      batchWastagePercent,
      batchTargetWeight,
      'اطلاعات بچ تولید اختصاصی این فرمول با موفقیت ذخیره شد.'
    );
  };

  const handleClearBatchSpec = () => {
    setBatchIngredients([]);
    setBatchOutputWeight('');
    setBatchWastagePercent('');
    setBatchTargetWeight(selectedProductData?.weight || '');
    setBatchDraftExcludeWeight(false);
    persistBatchSpecToFormula([], '', '', selectedProductData?.weight || '', 'لیست بچ تولید این فرمول پاکسازی و ذخیره شد.');
  };

  const handleApplyBatchToFormula = async () => {
    if (!selectedProductId) return;
    if (batchIngredients.length === 0) {
      setBatchFeedback({ type: 'info', text: 'لطفاً حداقل یک ماده مصرفی در جدول بچ تولید وارد کنید.' });
      return;
    }

    const matchedRecipeObj = activeFormulaData;
    const isMultiStageRecipe = Boolean(matchedRecipeObj && hasMultiStageConfig(matchedRecipeObj));

    const totalBatchWeight = batchIngredients.reduce((sum, item) => sum + getBatchWeightContributionGrams(item), 0);
    const targetW =
      typeof batchTargetWeight === 'number' && batchTargetWeight > 0
        ? batchTargetWeight
        : selectedProductData?.weight || 1000;

    const conv = computeBatchConversionParams({
      totalBatchWeight,
      batchOutputWeight,
      batchWastagePercent,
      targetWeight: targetW,
    });

    // Transfer strictly from the converted column — batchSpec & multi-stage workshop stages remain 100% preserved!
    const finalIngredients: ProductFormulaItem[] = batchIngredients.map(item => {
      const baseQty = item.quantity * conv.finalScaleFactor;
      const quantityWithWastage = item.excludeFromBatchWeight
        ? baseQty
        : baseQty * conv.wastageMultiplierForWeightItems;
      const preferProd = isLinkedFormulaItem(item);
      const resolved = resolveMaterialByKey(
        item.rawMaterialId,
        preferProd ? { allowAnyProduct: true, preferProduct: true } : undefined
      );
      const ent = resolved.item || resolved.wip;
      return {
        rawMaterialId: ent ? getMaterialFormulaKey(ent) : (normalizeAccountingCode(item.rawMaterialId) || item.rawMaterialId),
        quantity: Number(quantityWithWastage.toFixed(4)),
        ...(item.excludeFromBatchWeight ? { excludeFromBatchWeight: true } : {}),
        ...(item.linkedPriceBasis ? { linkedPriceBasis: item.linkedPriceBasis } : {}),
        ...(item.linkedSourceStageId ? { linkedSourceStageId: item.linkedSourceStageId } : {}),
        ...(item.excludedLinkedKeys && item.excludedLinkedKeys.length > 0
          ? { excludedLinkedKeys: item.excludedLinkedKeys }
          : {}),
      };
    });

    const preservedBatchSpec = buildNormalizedBatchSpec(
      batchIngredients,
      batchOutputWeight,
      batchWastagePercent,
      batchTargetWeight
    );

    let updatedFormulas = [...db.productFormulas];

    if (matchedRecipeObj) {
      updatedFormulas = updatedFormulas.map(f =>
        f.id === matchedRecipeObj.id
          ? {
              ...f,
              productId: selectedProductFormulaKey,
              ingredients: finalIngredients,
              batchSpec: preservedBatchSpec,
            }
          : f
      );
      onUpdateDb({ ...db, productFormulas: updatedFormulas });
    } else {
      const newFormulaId = nextSimpleId(updatedFormulas, 'form');
      updatedFormulas.push({
        id: newFormulaId,
        periodId: activePeriodId,
        productId: selectedProductFormulaKey,
        ingredients: finalIngredients,
        batchSpec: preservedBatchSpec,
        name: 'فرمول اصلی',
        isActive: true
      });
      onUpdateDb({ ...db, productFormulas: updatedFormulas });
      setSelectedFormulaId(newFormulaId);
    }

    setBatchFeedback({
      type: 'applied',
      text: `ستون تبدیل‌شده (${toPersianDigits(targetW)} گرم هدف با افت ${toPersianDigits(conv.displayWastagePercent)}٪) با موفقیت به فرمولاسیون فعال منتقل شد و بچ تولید${
        isMultiStageRecipe ? ' و مراحل چندمرحله‌ای' : ''
      } ذخیره و حفظ گردید.`
    });
  };

  const productFormulas = useMemo(() => {
    if (!selectedProductData) return [];
    return productFormulaMetaMap[selectedProductData.id]?.list || [];
  }, [productFormulaMetaMap, selectedProductData]);

  const handleCreateNewFormula = (name: string, shouldCloneCurrent: boolean) => {
    if (!selectedProductId) return;
    const cleanName = name.trim() || `فرمول شماره ${toPersianDigits(productFormulas.length + 1)}`;
    const newFormulaId = nextSimpleId(db.productFormulas, 'form');
    const clonedBatchSpec: ProductFormulaBatchSpec | undefined =
      shouldCloneCurrent && activeFormulaData?.batchSpec
        ? {
            ...activeFormulaData.batchSpec,
            ingredients: (activeFormulaData.batchSpec.ingredients || []).map(i => ({ ...i }))
          }
        : undefined;
    const newFormula: ProductFormula = {
      id: newFormulaId,
      periodId: activePeriodId,
      productId: selectedProductFormulaKey,
      ingredients: shouldCloneCurrent && activeFormulaData ? activeFormulaData.ingredients.map(i => ({ ...i })) : [],
      batchSpec: clonedBatchSpec,
      name: cleanName,
      isActive: productFormulas.length === 0
    };

    const updatedFormulas = [...db.productFormulas, newFormula];
    onUpdateDb({ ...db, productFormulas: updatedFormulas });
    setSelectedFormulaId(newFormulaId);
  };

  const handleSetActiveFormula = (fId: string) => {
    const updatedFormulas = db.productFormulas.map(f => {
      if (selectedProductData ? doesFormulaMatchProduct(f.productId, selectedProductData) : f.productId === selectedProductId) {
        return { ...f, productId: selectedProductFormulaKey, isActive: f.id === fId };
      }
      return f;
    });
    onUpdateDb({ ...db, productFormulas: updatedFormulas });
    setSelectedFormulaId(fId);
  };

  const handleDeleteFormula = async (fId: string) => {
    if (await feedback.confirm({ title: 'حذف فرمول ساخت', message: 'آیا مطمئن هستید که می‌خواهید این فرمول را به طور کامل حذف کنید؟', confirmLabel: 'حذف', variant: 'danger' })) {
      const updatedFormulas = db.productFormulas.filter(f => f.id !== fId);
      
      // Calculate remaining formulas for the current product
      const remainingForProduct = updatedFormulas.filter(f =>
        (selectedProductData ? doesFormulaMatchProduct(f.productId, selectedProductData) : f.productId === selectedProductId) &&
        f.periodId === activePeriodId
      );
      let finalFormulas = updatedFormulas;
      
      if (remainingForProduct.length > 0) {
        const deletedF = db.productFormulas.find(f => f.id === fId);
        if (deletedF?.isActive) {
          // If the deleted formula was the active one, mark the first remaining one as active
          finalFormulas = updatedFormulas.map(f => {
            if (f.id === remainingForProduct[0].id) {
              return { ...f, isActive: true };
            }
            return f;
          });
          setSelectedFormulaId(remainingForProduct[0].id);
        } else {
          setSelectedFormulaId(remainingForProduct[0].id);
        }
      } else {
        setSelectedFormulaId(null);
      }
      
      onUpdateDb({ ...db, productFormulas: finalFormulas });
    }
  };

  const handleRenameFormula = (fId: string, currentName: string) => {
    setEditingFormulaId(fId);
    setRenamingValue(currentName);
  };

  const saveRenameFormula = (fId: string) => {
    const cleanName = renamingValue.trim();
    if (!cleanName) {
      feedback.error('نام فرمول نمی‌تواند خالی باشد.');
      return;
    }
    const updatedFormulas = db.productFormulas.map(f => {
      if (f.id === fId) {
        return { ...f, name: cleanName };
      }
      return f;
    });
    onUpdateDb({ ...db, productFormulas: updatedFormulas });
    setEditingFormulaId(null);
  };

  const handleSaveWeight = () => {
    if (!selectedProductId) return;
    const parsed = parseFloat(tempWeight);
    const finalWeightValue = isNaN(parsed) || parsed < 0 ? 0 : parsed;
    
    const updatedProducts = db.products.map(p => {
      if (p.id === selectedProductId) {
        return {
          ...p,
          weight: finalWeightValue
        };
      }
      return p;
    });
    
    onUpdateDb({ ...db, products: updatedProducts });
    setIsEditingWeight(false);
  };

  const handleSyncBatchTargetWeightToCatalog = (weightValue: number) => {
    if (!selectedProductId || !Number.isFinite(weightValue) || weightValue <= 0) return;
    const updatedProducts = db.products.map(p =>
      p.id === selectedProductId ? { ...p, weight: weightValue } : p
    );
    onUpdateDb({ ...db, products: updatedProducts });
    setBatchFeedback({ type: 'saved', text: `وزن کاتالوگ کالا با ${toPersianDigits(weightValue)} گرم همگام‌سازی شد.` });
  };

  React.useEffect(() => {
    if (!selectedProductId || !selectedProductData) {
      setSelectedFormulaId(null);
      return;
    }
    const pFormulas = formulas.filter(f => doesFormulaMatchProduct(f.productId, selectedProductData));
    if (pFormulas.length === 0) {
      setSelectedFormulaId(null);
    } else {
      setSelectedFormulaId(prev => {
        if (prev && pFormulas.some(f => f.id === prev)) return prev;
        const activeF = pFormulas.find(f => f.isActive) || pFormulas[0];
        return activeF.id;
      });
    }
  }, [selectedProductId, selectedProductData, activePeriodId, formulas]);

  const activeFormulaData = useMemo(() => {
    if (!selectedProductData) return undefined;
    if (selectedFormulaId) {
      const found = formulas.find(f => f.id === selectedFormulaId);
      if (found && doesFormulaMatchProduct(found.productId, selectedProductData)) return found;
    }
    const pFormulas = formulas.filter(f => doesFormulaMatchProduct(f.productId, selectedProductData));
    return pFormulas.find(f => f.isActive) || pFormulas[0];
  }, [formulas, selectedProductData, selectedFormulaId]);

  // Hydrate batch editor strictly from saved formula.batchSpec (never overwrite with active BOM ingredients!)
  React.useEffect(() => {
    const savedBatch = activeFormulaData?.batchSpec;
    if (savedBatch) {
      const mapped: ProductFormulaItem[] = (savedBatch.ingredients || []).map(item => {
        const preferProd = isLinkedFormulaItem(item);
        const resolved = resolveMaterialByKey(
          item.rawMaterialId,
          preferProd ? { allowAnyProduct: true, preferProduct: true } : undefined
        );
        const ent = resolved.item || resolved.wip;
        return {
          rawMaterialId: ent ? getMaterialFormulaKey(ent) : item.rawMaterialId,
          quantity: item.quantity,
          ...(item.excludeFromBatchWeight ? { excludeFromBatchWeight: true } : {}),
          ...(item.linkedPriceBasis ? { linkedPriceBasis: item.linkedPriceBasis } : {}),
          ...(item.linkedSourceStageId ? { linkedSourceStageId: item.linkedSourceStageId } : {}),
          ...(item.excludedLinkedKeys && item.excludedLinkedKeys.length > 0
            ? { excludedLinkedKeys: item.excludedLinkedKeys }
            : {}),
        };
      });
      setBatchIngredients(mapped);
      setBatchOutputWeight(savedBatch.outputWeight && savedBatch.outputWeight > 0 ? savedBatch.outputWeight : '');
      setBatchWastagePercent(
        savedBatch.wastagePercent !== undefined && savedBatch.wastagePercent >= 0 ? savedBatch.wastagePercent : ''
      );
      setBatchTargetWeight(
        savedBatch.targetWeight && savedBatch.targetWeight > 0
          ? savedBatch.targetWeight
          : selectedProductData?.weight || ''
      );
    } else {
      setBatchIngredients([]);
      setBatchOutputWeight('');
      setBatchWastagePercent('');
      setBatchTargetWeight(selectedProductData?.weight || '');
    }
    setBatchDraftQty('');
    setBatchDraftMaterialId('');
    setBatchDraftExcludeWeight(false);
    setBatchSearchQuery('');
    setEditingBatchMatId(null);
    setEditingBatchMatSelectedId('');
    setEditingBatchMatExcludeWeight(false);
    setEditingBomMatId(null);
    setEditingBomSelectedMatId('');
    setEditingBomQty('');
    setEditingBomExcludeWeight(false);
    setDraftMaterialExcludeWeight(false);
    setBatchFeedback(null);
  }, [activeFormulaData?.id, activeFormulaData?.batchSpec?.updatedAt, selectedProductId]);

  const sourceProductsForCopy = useMemo(() => {
    if (!showCopyFormulaDrawer) return [];
    const formulaRawKeys = new Set<string>();
    const formulaNormKeys = new Set<string>();
    for (let i = 0; i < db.productFormulas.length; i++) {
      const f = db.productFormulas[i];
      if (!f.productId || !f.ingredients || f.ingredients.length === 0) continue;
      const rawKey = String(f.productId).trim();
      const normKey = normalizeAccountingCode(rawKey);
      if (rawKey) formulaRawKeys.add(rawKey);
      if (normKey) formulaNormKeys.add(normKey);
    }
    return products.filter(p => {
      if (p.id === selectedProductId) return false;
      const pAcc = normalizeAccountingCode(p.accountId);
      if (pAcc && formulaNormKeys.has(pAcc)) return true;
      const rawId = String(p.id).trim();
      if (formulaRawKeys.has(rawId)) return true;
      const normId = normalizeAccountingCode(p.id);
      return Boolean(normId && formulaNormKeys.has(normId));
    });
  }, [showCopyFormulaDrawer, products, db.productFormulas, selectedProductId]);

  const sourceProductsForBatchCopy = useMemo(() => {
    if (!showCopyBatchDrawer) return [] as Array<{ product: Product; batchCount: number; outputWeight?: number }>;
    const result: Array<{ product: Product; batchCount: number; outputWeight?: number }> = [];
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      if (p.id === selectedProductId) continue;
      const periodMatches = formulas.filter(
        f => doesFormulaMatchProduct(f.productId, p) && f.batchSpec && Array.isArray(f.batchSpec.ingredients) && f.batchSpec.ingredients.length > 0
      );
      const preferred =
        periodMatches.find(f => f.isActive) ||
        periodMatches[0] ||
        db.productFormulas.find(
          f => doesFormulaMatchProduct(f.productId, p) && f.batchSpec && Array.isArray(f.batchSpec.ingredients) && f.batchSpec.ingredients.length > 0
        );
      if (preferred?.batchSpec && preferred.batchSpec.ingredients.length > 0) {
        result.push({
          product: p,
          batchCount: preferred.batchSpec.ingredients.length,
          outputWeight: preferred.batchSpec.outputWeight,
        });
      }
    }
    return result;
  }, [showCopyBatchDrawer, products, formulas, db.productFormulas, selectedProductId]);

  // Calculate matching conversion factors & COGS profile (auto-synced with Item Specs)
  const activeDraftProfile = useMemo(() => {
    if (!draftMaterialId) {
      return { consumptionUnit: 'گرم/واحد', factor: 1, standardWastePercent: 0, wasteMultiplier: 1, source: 'legacy_default' as const };
    }
    const resolved = resolveMaterialByKey(draftMaterialId);
    if (resolved.item) {
      return resolveItemCogsProfile(resolved.item, findMaterialConversion(draftMaterialId, resolved.item));
    }
    if (resolved.wip) {
      const isKg = resolved.wip.unit === 'کیلو';
      return {
        consumptionUnit: isKg ? 'گرم' : 'عدد',
        factor: isKg ? 1000 : 1,
        standardWastePercent: 0,
        wasteMultiplier: 1,
        source: 'legacy_default' as const,
      };
    }
    const matched = findMaterialConversion(draftMaterialId, undefined);
    return {
      consumptionUnit: matched?.consumptionUnit || 'گرم/واحد',
      factor: matched ? matched.factor : 1,
      standardWastePercent: 0,
      wasteMultiplier: 1,
      source: matched ? ('manual_conversion' as const) : ('legacy_default' as const),
    };
  }, [draftMaterialId, resolveMaterialByKey, findMaterialConversion]);

  const activeConversionFactor = activeDraftProfile.factor;

  const activeBatchDraftProfile = useMemo(() => {
    return resolveBatchMaterialProfile(batchDraftMaterialId);
  }, [batchDraftMaterialId, resolveBatchMaterialProfile]);

  const categoryFilteredProducts = useMemo(() => {
    if (formulaCategoryFilter === 'all') return products;
    return products.filter(p => resolveProductCategoryFilterId(p.categoryId) === formulaCategoryFilter);
  }, [products, formulaCategoryFilter, resolveProductCategoryFilterId]);

  const formulaFilterCounts = useMemo(() => {
    let has_formula = 0;
    let no_formula = 0;
    let resale = 0;
    let repackaged = 0;
    for (let i = 0; i < categoryFilteredProducts.length; i++) {
      const p = categoryFilteredProducts[i];
      const meta = productFormulaMetaMap[p.id];
      const hasF = meta?.hasFormula || false;
      const st = meta?.supplyType || getProductSupplyType(p, hasF);
      if (st === 'resale') resale++;
      else if (st === 'repackaged') repackaged++;
      else if (hasF) has_formula++;
      else no_formula++;
    }
    return {
      all: categoryFilteredProducts.length,
      has_formula,
      no_formula,
      resale,
      repackaged,
    };
  }, [categoryFilteredProducts, productFormulaMetaMap, getProductSupplyType]);

  const searchedFormulaProducts = useMemo(() => {
    let list = categoryFilteredProducts;
    if (formulaFilter !== 'all') {
      list = categoryFilteredProducts.filter(p => {
        const meta = productFormulaMetaMap[p.id];
        const hasF = meta?.hasFormula || false;
        const st = meta?.supplyType || getProductSupplyType(p, hasF);
        if (formulaFilter === 'has_formula') return st === 'produced' && hasF;
        if (formulaFilter === 'no_formula') return st === 'produced' && !hasF;
        if (formulaFilter === 'resale') return st === 'resale';
        if (formulaFilter === 'repackaged') return st === 'repackaged';
        return true;
      });
    }

    if (!formulaSearchQuery) return list;
    return list.filter(p => matchPersianString(p.name, formulaSearchQuery) || matchPersianString(p.code, formulaSearchQuery));
  }, [categoryFilteredProducts, productFormulaMetaMap, formulaFilter, formulaSearchQuery, getProductSupplyType]);

  const rawItemById = useMemo(() => {
    const map: Record<string, Item> = {};
    rawItems.forEach(item => {
      map[item.id] = item;
    });
    return map;
  }, [rawItems]);

  // Immutable base purchase cost lookup for purchased goods (products without formula or direct resale)
  // Prevents runaway feedback loops where allocated sharedLabor/overhead saved to p.cogsPrice would be re-added on every render.
  const rawItemByLookupKey = useMemo(() => {
    const map: Record<string, Item> = {};
    rawItems.forEach(item => {
      if (item.accountId) {
        const key = normalizeAccountingCode(item.accountId);
        if (key) map[key] = item;
      }
      if (item.code) {
        const key = normalizeAccountingCode(item.code);
        if (key && !map[key]) map[key] = item;
      }
    });
    return map;
  }, [rawItems]);

  const getPurchasedBaseCost = React.useCallback((p: Product): number => {
    // 0. When Saman monthly approved price mode is active, prioritize monthly weighted-average / carry-forward price
    if (samanPriceSourceMode === 'saman_monthly') {
      const prodSaman = samanMonthlyProductPriceMap[p.id];
      if (prodSaman && prodSaman.weightedAvgPriceRial > 0) {
        return Math.round(prodSaman.weightedAvgPriceRial);
      }
      if (p.linkedItemId) {
        const linkedSaman = samanMonthlyItemPriceMap[p.linkedItemId];
        if (linkedSaman && linkedSaman.weightedAvgPriceRial > 0) {
          return Math.round(linkedSaman.weightedAvgPriceRial);
        }
      }
    }
    // 1. Direct 1:1 link to catalog Item always takes live catalog purchase price for resale products
    if (p.linkedItemId) {
      const linkedRaw = rawItemById[p.linkedItemId];
      if (linkedRaw && Number.isFinite(Number(linkedRaw.price)) && Number(linkedRaw.price) > 0) {
        return Math.round(Number(linkedRaw.price));
      }
    }
    // 2. Explicit stored purchaseCost
    if (p.purchaseCost !== undefined && p.purchaseCost !== null && Number.isFinite(Number(p.purchaseCost))) {
      return Math.max(0, Math.round(Number(p.purchaseCost)));
    }
    // 3. Fallback matching by accounting code or item code
    const accKey = p.accountId ? normalizeAccountingCode(p.accountId) : '';
    const codeKey = p.code ? normalizeAccountingCode(p.code) : '';
    const matchedRaw = (accKey && rawItemByLookupKey[accKey]) || (codeKey && rawItemByLookupKey[codeKey]);
    if (matchedRaw) {
      const eff = resolveEffectiveRawPrice(matchedRaw);
      if (Number.isFinite(eff) && eff > 0) {
        return Math.round(eff);
      }
    }
    const fallback = Number(p.cogsPrice);
    return Number.isFinite(fallback) ? Math.max(0, Math.round(fallback)) : 0;
  }, [rawItemById, rawItemByLookupKey, samanPriceSourceMode, samanMonthlyProductPriceMap, samanMonthlyItemPriceMap, resolveEffectiveRawPrice]);

  // ==========================================
  // REAL-TIME COMPREHENSIVE COGS ESTIMATION MATRIX
  // ==========================================
  const fullCalculatedCOGSMap = useMemo(() => {
    void recalcTrigger;
    const results: Record<string, {
      materialCost: number;
      directLabor: number;
      sharedLabor: number;
      overheadCost: number;
      totalCOGSPrice: number;
    }> = {};

    // Pre-resolve active formula, supply type & purchased status per product once
    const activeRecipeByProductId: Record<string, ProductFormula | undefined> = {};
    const hasFormulaByProductId: Record<string, boolean> = {};
    const supplyTypeByProductId: Record<string, ProductSupplyType> = {};
    const isPurchasedByProductId: Record<string, boolean> = {};
    products.forEach(p => {
      const meta = productFormulaMetaMap[p.id];
      const recipe = meta?.activeRecipe;
      const hasF = Boolean(recipe && recipe.ingredients && recipe.ingredients.length > 0);
      activeRecipeByProductId[p.id] = recipe;
      hasFormulaByProductId[p.id] = hasF;
      const supplyType = getProductSupplyType(p, hasF);
      supplyTypeByProductId[p.id] = supplyType;
      isPurchasedByProductId[p.id] = isPurchasedSupplyType(supplyType);
    });

    // 1. Aggregate monthly sales qty/net-revenue/weight globally (all products) AND per mapped Department (produced products ONLY — strictly excluding purchased goods)
    let totalSalesQtyAll = 0;
    let totalNetSalesAll = 0;
    let grandTotalWeight = 0;
    let allGlobalSoldHaveWeight = true;

    const catProducedSalesQtyMap: Record<string, number> = {};
    const catProducedNetSalesMap: Record<string, number> = {};
    const catProducedWeightMap: Record<string, number> = {};
    const catAllProducedSoldHaveWeightMap: Record<string, boolean> = {};

    products.forEach(p => {
      const pDeptId = resolveProductDepartmentId(p.categoryId);
      const saleAgg = salesTotalsByProductId[p.id];
      const sp = saleAgg ? saleAgg.qtySold : 0;
      const netRev = saleAgg ? saleAgg.netSalesAmount : 0;
      const isPurchased = isPurchasedByProductId[p.id];

      if (sp > 0) {
        totalSalesQtyAll += sp;
        totalNetSalesAll += netRev;

        const prodWeight = p.unit === 'کیلو' ? 1000 : (Number(p.weight) || 0);
        if (prodWeight <= 0) {
          allGlobalSoldHaveWeight = false;
        } else {
          grandTotalWeight += sp * prodWeight;
        }

        // Direct labor denominators include ALL produced goods (formulated + non-formulated produced) and strictly exclude purchased goods
        if (!isPurchased) {
          catProducedSalesQtyMap[pDeptId] = (catProducedSalesQtyMap[pDeptId] || 0) + sp;
          catProducedNetSalesMap[pDeptId] = (catProducedNetSalesMap[pDeptId] || 0) + netRev;
          if (prodWeight <= 0) {
            catAllProducedSoldHaveWeightMap[pDeptId] = false;
          } else {
            if (catAllProducedSoldHaveWeightMap[pDeptId] === undefined) {
              catAllProducedSoldHaveWeightMap[pDeptId] = true;
            }
            catProducedWeightMap[pDeptId] = (catProducedWeightMap[pDeptId] || 0) + (sp * prodWeight);
          }
        }
      }
    });

    // Fallback department & global sales volume across other months in the same period
    const fallbackProducedCategorySalesMap: Record<string, { qty: number; weight: number }> = {};
    let fallbackGlobalSalesQty = 0;
    let fallbackGlobalSalesWeight = 0;
    if (totalSalesQtyAll === 0 || Object.keys(catProducedSalesQtyMap).length === 0) {
      const prodLookup: Record<string, Product> = {};
      products.forEach(p => {
        prodLookup[p.id] = p;
        if (p.code) prodLookup[p.code.trim().toLowerCase()] = p;
        if (p.accountId) prodLookup[p.accountId.trim().toLowerCase()] = p;
      });
      const perMonthProducedCatTotals: Record<string, Record<string, { qty: number; weight: number }>> = {};
      const perMonthGlobalTotals: Record<string, { qty: number; weight: number }> = {};
      (effectiveProductSales || []).forEach(s => {
        if (s.periodId !== activePeriodId || Number(s.qtySold || 0) <= 0) return;
        const prod = prodLookup[s.productId] || prodLookup[String(s.productId || '').trim().toLowerCase()];
        if (!prod) return;
        const pDeptId = resolveProductDepartmentId(prod.categoryId);
        const ymKey = `${s.year || selectedCogsYear}-${s.month || 1}`;
        const q = Number(s.qtySold || 0);
        const pw = prod.unit === 'کیلو' ? 1000 : (Number(prod.weight) || 0);

        if (!perMonthGlobalTotals[ymKey]) perMonthGlobalTotals[ymKey] = { qty: 0, weight: 0 };
        perMonthGlobalTotals[ymKey].qty += q;
        perMonthGlobalTotals[ymKey].weight += pw > 0 ? (q * pw) : 0;

        if (!isPurchasedByProductId[prod.id]) {
          if (!perMonthProducedCatTotals[pDeptId]) perMonthProducedCatTotals[pDeptId] = {};
          if (!perMonthProducedCatTotals[pDeptId][ymKey]) perMonthProducedCatTotals[pDeptId][ymKey] = { qty: 0, weight: 0 };
          perMonthProducedCatTotals[pDeptId][ymKey].qty += q;
          perMonthProducedCatTotals[pDeptId][ymKey].weight += pw > 0 ? (q * pw) : 0;
        }
      });

      const globalMonths = Object.values(perMonthGlobalTotals);
      if (globalMonths.length > 0) {
        fallbackGlobalSalesQty = globalMonths.reduce((s, v) => s + v.qty, 0) / globalMonths.length;
        fallbackGlobalSalesWeight = globalMonths.reduce((s, v) => s + v.weight, 0) / globalMonths.length;
      }

      Object.entries(perMonthProducedCatTotals).forEach(([deptId, monthMap]) => {
        const months = Object.values(monthMap);
        if (months.length > 0) {
          const avgQty = months.reduce((s, v) => s + v.qty, 0) / months.length;
          const avgWeight = months.reduce((s, v) => s + v.weight, 0) / months.length;
          fallbackProducedCategorySalesMap[deptId] = { qty: avgQty, weight: avgWeight };
        }
      });
    }

    const safeNum = (v: unknown): number => {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    };

    // 2. Partition selected month's Payroll AND active person-hours into Direct (by canonical Department) & Shared (مشترک / unallocated); UNASSIGNED always stays 0 direct labor
    const categoryDirectLaborMap: Record<string, number> = { [UNASSIGNED_DEPT_ID]: 0 };
    const categoryDirectHoursMap: Record<string, number> = { [UNASSIGNED_DEPT_ID]: 0 };
    departments.forEach(dept => {
      categoryDirectLaborMap[dept.id] = 0;
      categoryDirectHoursMap[dept.id] = 0;
    });

    // Monthly required work hours for selected COGS month/year (per single person)
    const targetSetting = (db.monthlyWorkdaySettings || []).find(
      s => Number(toEnglishDigits(String(s.year ?? ''))) === Number(selectedCogsYear) &&
           Number(toEnglishDigits(String(s.month ?? ''))) === Number(selectedCogsMonth)
    );
    const rawRequiredHours = targetSetting ? safeNum(targetSetting.requiredWorkHours) : 192;
    const requiredHours = rawRequiredHours > 0 ? rawRequiredHours : 192;

    const validDeptIdSet = new Set<string>(departments.filter(d => !isSharedDeptId(d.id)).map(d => String(d.id)));
    let totalSharedLaborPayroll = 0;
    let totalSharedHours = 0;
    let totalActiveHours = 0;
    payrollItems.forEach(payItem => {
      const totalWage = safeNum(getPayrollItemTotalCost(payItem));
      const empHours = safeNum(payItem.workedHours) > 0 ? safeNum(payItem.workedHours) : requiredHours;
      totalActiveHours += empHours;
      const empAllocs = allocationLookupByEmpCode.getAll(payItem.employeeCode);
      const split = partitionPayrollByShareAllocations({
        allocations: empAllocs,
        totalWage,
        empHours,
        validDepartmentIds: validDeptIdSet,
        isSharedDeptId,
        resolveCanonicalCategoryId,
      });
      split.directShares.forEach(share => {
        categoryDirectLaborMap[share.departmentId] = (categoryDirectLaborMap[share.departmentId] || 0) + share.wage;
        categoryDirectHoursMap[share.departmentId] = (categoryDirectHoursMap[share.departmentId] || 0) + share.hours;
      });
      totalSharedLaborPayroll += split.sharedWage;
      totalSharedHours += split.sharedHours;
    });

    // 3. Aggregate selected month's Overheads (strictly finite to prevent NaN propagation)
    let netOverheadValue = 0;
    if (overhead) {
      netOverheadValue =
        (safeNum(overhead.operational) +
          safeNum(overhead.distributionSales) +
          safeNum(overhead.administrative) +
          safeNum(overhead.financial)) -
        safeNum(overhead.returnsOfExpense);
    }

    const totalActiveSharedHours = totalSharedHours > 0 ? totalSharedHours : (totalActiveHours > 0 ? totalActiveHours : requiredHours);
    const totalActiveOverheadHours = totalActiveHours > 0 ? totalActiveHours : requiredHours;

    // Catalog non-WIP produced product count & weight per mapped Department (for zero-sales formulated fallback)
    const catProducedFinishedStats: Record<string, { count: number; totalWeight: number; allHaveWeight: boolean }> = {};
    products.forEach(p => {
      if (p.isWip || isPurchasedByProductId[p.id]) return;
      const pDeptId = resolveProductDepartmentId(p.categoryId);
      if (!catProducedFinishedStats[pDeptId]) {
        catProducedFinishedStats[pDeptId] = { count: 0, totalWeight: 0, allHaveWeight: true };
      }
      catProducedFinishedStats[pDeptId].count += 1;
      const pw = p.unit === 'کیلو' ? 1000 : (Number(p.weight) || 0);
      if (pw > 0) {
        catProducedFinishedStats[pDeptId].totalWeight += pw;
      } else {
        catProducedFinishedStats[pDeptId].allHaveWeight = false;
      }
    });

    // Multi-stage section-based direct labor pre-pass (prevents double counting with department pool)
    const periodSectionsForCogs = (db.productionSections || []).filter(s => s.periodId === activePeriodId);
    const laborRateCtx: LaborRateContext = {
      periodId: activePeriodId,
      year: selectedCogsYear,
      month: selectedCogsMonth,
      payrollItems: db.payrollItems || [],
      personnelAllocations: db.personnelAllocations || [],
      personnel: db.personnel || [],
      productionSections: periodSectionsForCogs,
      departments,
      monthlyWorkdaySettings: db.monthlyWorkdaySettings || [],
      payrollPeriodIdsByYearMonth,
      defaultYear: defaultPeriodMonthYear.defaultYear,
      defaultMonth: defaultPeriodMonthYear.defaultMonth,
    };
    const multiStageUnitLaborMap: Record<string, number> = {};
    const stageBasedDirectSalesSum: Record<string, number> = {};
    const hasMultiStageLaborByProductId: Record<string, boolean> = {};

    products.forEach(p => {
      if (p.isWip || isPurchasedByProductId[p.id]) return;
      const recipe = activeRecipeByProductId[p.id];
      if (!recipe || !hasMultiStageConfig(recipe)) return;
      const mode = recipe.laborAllocationMode || 'product';
      if (mode === 'none') return;
      const pDeptId = resolveProductDepartmentId(p.categoryId);
      const msRes = calculateMultiStageFormula({
        formula: recipe,
        product: p,
        items: rawItems,
        products,
        conversions,
        laborContext: laborRateCtx,
        fallbackDepartmentId: pDeptId !== UNASSIGNED_DEPT_ID ? pDeptId : undefined,
        formulas,
        periodId: activePeriodId,
        resolveRawPrice: resolveEffectiveRawPrice,
      });
      if (msRes.totalPersonMinutes > 0 && msRes.unitLaborCost > 0) {
        multiStageUnitLaborMap[p.id] = msRes.unitLaborCost;
        hasMultiStageLaborByProductId[p.id] = true;
        const sp = salesTotalsByProductId[p.id]?.qtySold || 0;
        if (sp > 0 && pDeptId !== UNASSIGNED_DEPT_ID) {
          stageBasedDirectSalesSum[pDeptId] = (stageBasedDirectSalesSum[pDeptId] || 0) + (sp * msRes.unitLaborCost);
        }
      }
    });

    // Solve for raw and adjusted direct, shared, and overhead rates for each product (Method 2)
    const rawAllocationsMap: Record<string, { direct: number; shared: number; overhead: number }> = {};
    const catRawDirectSum: Record<string, number> = {};
    let globalRawSharedSum = 0;
    let globalRawOverheadSum = 0;

    products.forEach(p => {
      const hasFormula = hasFormulaByProductId[p.id];
      const isPurchased = isPurchasedByProductId[p.id];
      const pDeptId = resolveProductDepartmentId(p.categoryId);
      const Tsd = (pDeptId === UNASSIGNED_DEPT_ID || isPurchased) ? 0 : (categoryDirectLaborMap[pDeptId] || 0);
      const saleAgg = salesTotalsByProductId[p.id];
      const sp = saleAgg ? saleAgg.qtySold : 0;
      const netRev = saleAgg ? saleAgg.netSalesAmount : 0;
      const pUnitTime = timeCoefficents[p.id] || 0;
      const prodWeight = p.unit === 'کیلو' ? 1000 : (Number(p.weight) || 0);

      let rawDirect = 0;
      let rawShared = 0;
      let rawOverhead = 0;

      if (!isPurchased && hasFormula) {
        const useMultiStageDirect = Boolean(hasMultiStageLaborByProductId[p.id]);
        // Case A: Produced goods WITH formula (multi-stage products keep their section-based direct labor while still receiving shared labor & overhead)
        if (sp > 0) {
          if (pUnitTime > 0) {
            const pUnitTimeInHours = pUnitTime / 60;
            if (useMultiStageDirect) {
              rawDirect = multiStageUnitLaborMap[p.id] || 0;
            } else {
              const deptActiveHours = (categoryDirectHoursMap[pDeptId] || 0) > 0 ? categoryDirectHoursMap[pDeptId] : requiredHours;
              const hourlyWageDirect = deptActiveHours > 0 ? (Tsd / deptActiveHours) : 0;
              rawDirect = pDeptId === UNASSIGNED_DEPT_ID ? 0 : (pUnitTimeInHours * hourlyWageDirect);
            }

            const hourlyWageShared = totalActiveSharedHours > 0 ? (totalSharedLaborPayroll / totalActiveSharedHours) : 0;
            rawShared = pUnitTimeInHours * hourlyWageShared;

            const hourlyWageOverhead = totalActiveOverheadHours > 0 ? (netOverheadValue / totalActiveOverheadHours) : 0;
            rawOverhead = pUnitTimeInHours * hourlyWageOverhead;
          } else {
            if (useMultiStageDirect) {
              rawDirect = multiStageUnitLaborMap[p.id] || 0;
            } else if (pDeptId !== UNASSIGNED_DEPT_ID && Tsd > 0) {
              const catWeight = catProducedWeightMap[pDeptId] || 0;
              const catNetSales = catProducedNetSalesMap[pDeptId] || 0;
              const catQty = catProducedSalesQtyMap[pDeptId] || 0;
              const useCatWeight = catAllProducedSoldHaveWeightMap[pDeptId] === true && catWeight > 0;

              let inCatShare = 0;
              if (useCatWeight) {
                inCatShare = (sp * prodWeight) / catWeight;
              } else if (catNetSales > 0) {
                inCatShare = netRev / catNetSales;
              } else if (catQty > 0) {
                inCatShare = sp / catQty;
              }
              rawDirect = (inCatShare * Tsd) / sp;
            }

            const useGlobalWeight = allGlobalSoldHaveWeight && grandTotalWeight > 0;
            let globalShare = 0;
            if (useGlobalWeight) {
              globalShare = (sp * prodWeight) / grandTotalWeight;
            } else if (totalNetSalesAll > 0) {
              globalShare = netRev / totalNetSalesAll;
            } else if (totalSalesQtyAll > 0) {
              globalShare = sp / totalSalesQtyAll;
            }
            rawShared = (globalShare * totalSharedLaborPayroll) / sp;
            rawOverhead = (globalShare * netOverheadValue) / sp;
          }
        } else if (!p.isWip) {
          // Fallback for zero-sales formulated finished products (WIP stays pure material cost)
          if (pUnitTime > 0) {
            if (useMultiStageDirect) {
              rawDirect = multiStageUnitLaborMap[p.id] || 0;
            } else {
              const deptActiveHours = (categoryDirectHoursMap[pDeptId] || 0) > 0 ? categoryDirectHoursMap[pDeptId] : requiredHours;
              const hourlyWageDirect = deptActiveHours > 0 ? (Tsd / deptActiveHours) : 0;
              rawDirect = pDeptId === UNASSIGNED_DEPT_ID ? 0 : ((pUnitTime / 60) * hourlyWageDirect);
            }
            rawShared = totalActiveSharedHours > 0 ? (pUnitTime / 60) * (totalSharedLaborPayroll / totalActiveSharedHours) : 0;
            rawOverhead = totalActiveOverheadHours > 0 ? (pUnitTime / 60) * (netOverheadValue / totalActiveOverheadHours) : 0;
          } else {
            if (useMultiStageDirect) {
              rawDirect = multiStageUnitLaborMap[p.id] || 0;
            } else if (pDeptId !== UNASSIGNED_DEPT_ID && Tsd > 0) {
              const catWeight = catProducedWeightMap[pDeptId] || 0;
              const catQty = catProducedSalesQtyMap[pDeptId] || 0;
              if (catWeight > 0 && prodWeight > 0) {
                rawDirect = (Tsd / catWeight) * prodWeight;
              } else if (catQty > 0) {
                rawDirect = Tsd / catQty;
              } else if (fallbackProducedCategorySalesMap[pDeptId]) {
                const fb = fallbackProducedCategorySalesMap[pDeptId];
                if (fb.weight > 0 && prodWeight > 0) {
                  rawDirect = (Tsd / fb.weight) * prodWeight;
                } else if (fb.qty > 0) {
                  rawDirect = Tsd / fb.qty;
                }
              } else {
                const catStats = catProducedFinishedStats[pDeptId];
                if (catStats && catStats.count > 0) {
                  if (catStats.allHaveWeight && catStats.totalWeight > 0 && prodWeight > 0) {
                    rawDirect = (Tsd / catStats.totalWeight) * prodWeight;
                  } else {
                    rawDirect = Tsd / catStats.count;
                  }
                }
              }
            }
            if (grandTotalWeight > 0 && prodWeight > 0) {
              rawShared = (totalSharedLaborPayroll / grandTotalWeight) * prodWeight;
              rawOverhead = (netOverheadValue / grandTotalWeight) * prodWeight;
            } else if (totalSalesQtyAll > 0) {
              rawShared = totalSharedLaborPayroll / totalSalesQtyAll;
              rawOverhead = netOverheadValue / totalSalesQtyAll;
            } else if (fallbackGlobalSalesWeight > 0 && prodWeight > 0) {
              rawShared = (totalSharedLaborPayroll / fallbackGlobalSalesWeight) * prodWeight;
              rawOverhead = (netOverheadValue / fallbackGlobalSalesWeight) * prodWeight;
            } else if (fallbackGlobalSalesQty > 0) {
              rawShared = totalSharedLaborPayroll / fallbackGlobalSalesQty;
              rawOverhead = netOverheadValue / fallbackGlobalSalesQty;
            }
          }
        }
      } else if (!isPurchased && !hasFormula) {
        // Case B: Produced goods WITHOUT formula -> Direct labor strictly by net-sales share of produced goods in its department; 0 if zero sales in selected month
        if (sp > 0) {
          if (pDeptId !== UNASSIGNED_DEPT_ID && Tsd > 0) {
            const catNetSales = catProducedNetSalesMap[pDeptId] || 0;
            const catQty = catProducedSalesQtyMap[pDeptId] || 0;
            let inCatShare = 0;
            if (catNetSales > 0) {
              inCatShare = netRev / catNetSales;
            } else if (catQty > 0) {
              inCatShare = sp / catQty;
            }
            rawDirect = (inCatShare * Tsd) / sp;
          }

          const useGlobalWeight = allGlobalSoldHaveWeight && grandTotalWeight > 0;
          let globalShare = 0;
          if (useGlobalWeight) {
            globalShare = (sp * prodWeight) / grandTotalWeight;
          } else if (totalNetSalesAll > 0) {
            globalShare = netRev / totalNetSalesAll;
          } else if (totalSalesQtyAll > 0) {
            globalShare = sp / totalSalesQtyAll;
          }
          rawShared = (globalShare * totalSharedLaborPayroll) / sp;
          rawOverhead = (globalShare * netOverheadValue) / sp;
        } else {
          // Zero sales in selected month -> Direct labor is strictly 0
          rawDirect = 0;
          if (!p.isWip) {
            if (grandTotalWeight > 0 && prodWeight > 0) {
              rawShared = (totalSharedLaborPayroll / grandTotalWeight) * prodWeight;
              rawOverhead = (netOverheadValue / grandTotalWeight) * prodWeight;
            } else if (totalSalesQtyAll > 0) {
              rawShared = totalSharedLaborPayroll / totalSalesQtyAll;
              rawOverhead = netOverheadValue / totalSalesQtyAll;
            } else if (fallbackGlobalSalesWeight > 0 && prodWeight > 0) {
              rawShared = (totalSharedLaborPayroll / fallbackGlobalSalesWeight) * prodWeight;
              rawOverhead = (netOverheadValue / fallbackGlobalSalesWeight) * prodWeight;
            } else if (fallbackGlobalSalesQty > 0) {
              rawShared = totalSharedLaborPayroll / fallbackGlobalSalesQty;
              rawOverhead = netOverheadValue / fallbackGlobalSalesQty;
            }
          }
        }
      } else {
        // Case C: Purchased / Resale goods -> Direct labor is strictly 0
        rawDirect = 0;
        if (sp > 0) {
          const useGlobalWeight = allGlobalSoldHaveWeight && grandTotalWeight > 0;
          let globalShare = 0;
          if (useGlobalWeight) {
            globalShare = (sp * prodWeight) / grandTotalWeight;
          } else if (totalNetSalesAll > 0) {
            globalShare = netRev / totalNetSalesAll;
          } else if (totalSalesQtyAll > 0) {
            globalShare = sp / totalSalesQtyAll;
          }
          rawShared = (globalShare * totalSharedLaborPayroll) / sp;
          rawOverhead = (globalShare * netOverheadValue) / sp;
        } else if (!p.isWip) {
          if (grandTotalWeight > 0 && prodWeight > 0) {
            rawShared = (totalSharedLaborPayroll / grandTotalWeight) * prodWeight;
            rawOverhead = (netOverheadValue / grandTotalWeight) * prodWeight;
          } else if (totalSalesQtyAll > 0) {
            rawShared = totalSharedLaborPayroll / totalSalesQtyAll;
            rawOverhead = netOverheadValue / totalSalesQtyAll;
          } else if (fallbackGlobalSalesWeight > 0 && prodWeight > 0) {
            rawShared = (totalSharedLaborPayroll / fallbackGlobalSalesWeight) * prodWeight;
            rawOverhead = (netOverheadValue / fallbackGlobalSalesWeight) * prodWeight;
          } else if (fallbackGlobalSalesQty > 0) {
            rawShared = totalSharedLaborPayroll / fallbackGlobalSalesQty;
            rawOverhead = netOverheadValue / fallbackGlobalSalesQty;
          }
        }
      }

      rawAllocationsMap[p.id] = { direct: rawDirect, shared: rawShared, overhead: rawOverhead };

      if (sp > 0 && !isPurchased) {
        if (!hasMultiStageLaborByProductId[p.id]) {
          catRawDirectSum[pDeptId] = (catRawDirectSum[pDeptId] || 0) + (sp * rawDirect);
        }
        globalRawSharedSum += (sp * rawShared);
        globalRawOverheadSum += (sp * rawOverhead);
      } else if (sp > 0) {
        globalRawSharedSum += (sp * rawShared);
        globalRawOverheadSum += (sp * rawOverhead);
      }
    });

    // Compute coefficients for Method 2 Adjustment per Department (subtracting exact multi-stage labor to prevent double-counting)
    const coeffDirect: Record<string, number> = { [UNASSIGNED_DEPT_ID]: 1.0 };
    departments.forEach(dept => {
      const Tsd = Math.max(0, (categoryDirectLaborMap[dept.id] || 0) - (stageBasedDirectSalesSum[dept.id] || 0));
      const rawSum = catRawDirectSum[dept.id] || 0;
      coeffDirect[dept.id] = rawSum > 0 ? (Tsd / rawSum) : 1.0;
    });

    const coeffShared = globalRawSharedSum > 0 ? (totalSharedLaborPayroll / globalRawSharedSum) : 1.0;
    const coeffOverhead = globalRawOverheadSum > 0 ? (netOverheadValue / globalRawOverheadSum) : 1.0;

    // Build the final adjusted allocations map
    const adjustedAllocationsMap: Record<string, { direct: number; shared: number; overhead: number }> = {};
    products.forEach(p => {
      const pDeptId = resolveProductDepartmentId(p.categoryId);
      const ra = rawAllocationsMap[p.id];
      const sp = salesTotalsByProductId[p.id]?.qtySold || 0;

      if (sp > 0) {
        const cDirect = hasMultiStageLaborByProductId[p.id]
          ? 1.0
          : (pDeptId === UNASSIGNED_DEPT_ID ? 0 : (coeffDirect[pDeptId] !== undefined ? coeffDirect[pDeptId] : 1.0));
        adjustedAllocationsMap[p.id] = {
          direct: ra.direct * cDirect,
          shared: ra.shared * coeffShared,
          overhead: ra.overhead * coeffOverhead
        };
      } else {
        adjustedAllocationsMap[p.id] = {
          direct: pDeptId === UNASSIGNED_DEPT_ID ? 0 : ra.direct,
          shared: ra.shared,
          overhead: ra.overhead
        };
      }
    });

    // Solve WIP & linked product dependencies via exact Topological Sort (arbitrary depth > 3, stops cycles cleanly)
    const topoOrder = resolveWipTopologicalOrder(
      products,
      (pid) => activeRecipeByProductId[pid],
      (rawMatId, meta) =>
        resolveFormulaMaterial(rawMatId, rawItems, products, {
          allowAnyProduct: true,
          preferProduct: Boolean(meta?.isLinkedProduct),
        }).wip
    );

    topoOrder.orderedProducts.forEach(p => {
      let ingredientsSum = 0;
      const recipe = activeRecipeByProductId[p.id];
      const hasFormula = hasFormulaByProductId[p.id];
      const isResaleDirect = supplyTypeByProductId[p.id] === 'resale';

      if (!isResaleDirect && hasFormula && recipe) {
        if (hasMultiStageConfig(recipe)) {
          const wipCostSnapshot: Record<string, number> = {};
          const wipMaterialCostSnapshot: Record<string, number> = {};
          Object.keys(results).forEach(pid => {
            wipCostSnapshot[pid] = safeNum(results[pid].totalCOGSPrice);
            wipMaterialCostSnapshot[pid] = safeNum(results[pid].materialCost);
          });
          // Explicitly zero out cyclic links so evaluateFormulaItem never falls back to stale cogsPrice
          topoOrder.cycleProductIds.forEach(cid => {
            wipCostSnapshot[cid] = 0;
            wipMaterialCostSnapshot[cid] = 0;
          });
          const msRes = calculateMultiStageFormula({
            formula: recipe,
            product: p,
            items: rawItems,
            products,
            conversions,
            wipCostMap: wipCostSnapshot,
            wipMaterialCostMap: wipMaterialCostSnapshot,
            formulas,
            periodId: activePeriodId,
            resolveRawPrice: resolveEffectiveRawPrice,
          });
          ingredientsSum = Math.round(safeNum(msRes.unitMaterialCost));
        } else {
          const legacyResolved = resolveEffectiveLegacyIngredients(
            recipe,
            p,
            getBatchWeightContributionGrams
          );
          let rawIngSum = 0;
          legacyResolved.ingredients.forEach(ing => {
            const ingQty = safeNum(ing.quantity);
            if (ingQty <= 0) return;
            const itemWasteMult = ing.excludeFromBatchWeight ? 1 : legacyResolved.wastageMultiplier;
            const preferProd = isLinkedFormulaItem(ing);
            const resolved = resolveMaterialByKey(
              ing.rawMaterialId,
              preferProd ? { allowAnyProduct: true, preferProduct: true } : undefined
            );
            if (resolved.item) {
              const raw = resolved.item;
              const profile = resolveItemCogsProfile(raw, findMaterialConversion(ing.rawMaterialId, raw));
              const factor = safeNum(profile.factor);
              const effectivePrice = safeNum(resolveEffectiveRawPrice(raw));
              const unitPrice = factor > 0 ? (effectivePrice / factor) * profile.wasteMultiplier : 0;
              rawIngSum += ingQty * unitPrice * itemWasteMult;
            } else {
              const linkedProduct =
                resolved.wip ||
                resolveFormulaMaterial(ing.rawMaterialId, rawItems, products, {
                  allowAnyProduct: true,
                  preferProduct: preferProd,
                }).wip;
              if (linkedProduct) {
                // Guard cyclic links cleanly: never read uncomputed/stale cyclic values
                const isCycleRef = topoOrder.cycleProductIds.has(p.id) && topoOrder.cycleProductIds.has(linkedProduct.id);
                const basis = ing.linkedPriceBasis || (linkedProduct.isWip ? 'full_cogs' : 'material_only');
                let linkedBaseCost = 0;
                if (isCycleRef) {
                  linkedBaseCost = 0;
                } else if (
                  (ing.excludedLinkedKeys && ing.excludedLinkedKeys.length > 0) ||
                  ing.linkedSourceStageId
                ) {
                  const matMapSnap: Record<string, number> = {};
                  const fullMapSnap: Record<string, number> = {};
                  Object.keys(results).forEach(pid => {
                    matMapSnap[pid] = safeNum(results[pid].materialCost);
                    fullMapSnap[pid] = safeNum(results[pid].totalCOGSPrice);
                  });
                  linkedBaseCost = resolveLinkedProductPricePerMainUnit(
                    linkedProduct,
                    basis,
                    rawItems,
                    products,
                    conversions,
                    {
                      resolveRawPrice: resolveEffectiveRawPrice,
                      wipCostMap: fullMapSnap,
                      wipMaterialCostMap: matMapSnap,
                      formulas,
                      periodId: activePeriodId,
                    },
                    ing.linkedSourceStageId,
                    ing.excludedLinkedKeys
                  );
                } else if (basis === 'sale_price') {
                  linkedBaseCost = safeNum(linkedProduct.salePrice);
                } else if (basis === 'material_only') {
                  linkedBaseCost = results[linkedProduct.id] !== undefined
                    ? safeNum(results[linkedProduct.id].materialCost)
                    : (hasFormulaByProductId[linkedProduct.id] ? 0 : getPurchasedBaseCost(linkedProduct));
                } else {
                  linkedBaseCost = results[linkedProduct.id] !== undefined
                    ? safeNum(results[linkedProduct.id].totalCOGSPrice)
                    : (hasFormulaByProductId[linkedProduct.id] ? 0 : getPurchasedBaseCost(linkedProduct));
                }
                const factor = linkedProduct.unit === 'کیلو' ? 1000 : 1;
                const unitPrice = factor > 0 ? (linkedBaseCost / factor) : 0;
                rawIngSum += ingQty * unitPrice * itemWasteMult;
              }
            }
          });
          ingredientsSum = Math.round(safeNum(rawIngSum * legacyResolved.scaleFactor));
        }
      } else {
        ingredientsSum = getPurchasedBaseCost(p);
      }

      const adj = adjustedAllocationsMap[p.id] || { direct: 0, shared: 0, overhead: 0 };
      const directLaborCost = !isPurchasedByProductId[p.id] && !p.isWip ? safeNum(adj.direct) : 0;
      const sharedLaborCost = !p.isWip ? safeNum(adj.shared) : 0;
      const overheadCostVal = !p.isWip ? safeNum(adj.overhead) : 0;
      const totalCOGS = safeNum(ingredientsSum + directLaborCost + sharedLaborCost + overheadCostVal);

      results[p.id] = {
        materialCost: safeNum(ingredientsSum),
        directLabor: directLaborCost,
        sharedLabor: sharedLaborCost,
        overheadCost: overheadCostVal,
        totalCOGSPrice: totalCOGS
      };
    });

    return results;
  }, [products, formulas, rawItems, conversions, resolveMaterialByKey, findMaterialConversion, getBatchWeightContributionGrams, salesTotalsByProductId, payrollItems, db.payrollItems, db.personnelAllocations, db.personnel, db.productionSections, overhead, timeCoefficents, db.monthlyWorkdaySettings, effectiveProductSales, activePeriodId, selectedCogsYear, selectedCogsMonth, defaultPeriodMonthYear, payrollPeriodIdsByYearMonth, departments, allocationLookupByEmpCode, isSharedDeptId, resolveCanonicalCategoryId, resolveProductDepartmentId, getPurchasedBaseCost, getProductSupplyType, resolveEffectiveRawPrice, recalcTrigger]);

  // Transparent calculation diagnostics: WIP circular links & weight-to-sales fallback warnings
  const cogsCalculationWarnings = useMemo(() => {
    const activeRecipeMap: Record<string, ProductFormula | undefined> = {};
    products.forEach(p => {
      activeRecipeMap[p.id] = productFormulaMetaMap[p.id]?.activeRecipe;
    });
    const topoCheck = resolveWipTopologicalOrder(
      products,
      (pid) => activeRecipeMap[pid],
      (rawMatId, meta) =>
        resolveFormulaMaterial(rawMatId, rawItems, products, {
          allowAnyProduct: true,
          preferProduct: Boolean(meta?.isLinkedProduct),
        }).wip
    );

    const missingWeightByDept: Record<string, Product[]> = {};
    const missingWeightGlobal: Product[] = [];
    let hasGlobalSoldWithoutWeight = false;

    products.forEach(p => {
      const sp = salesTotalsByProductId[p.id]?.qtySold || 0;
      if (sp <= 0) return;
      const prodWeight = p.unit === 'کیلو' ? 1000 : (Number(p.weight) || 0);
      if (prodWeight <= 0) {
        hasGlobalSoldWithoutWeight = true;
        missingWeightGlobal.push(p);
        if (!isProductPurchased(p)) {
          const deptId = resolveProductDepartmentId(p.categoryId);
          if (!missingWeightByDept[deptId]) missingWeightByDept[deptId] = [];
          missingWeightByDept[deptId].push(p);
        }
      }
    });

    const deptFallbacks = Object.entries(missingWeightByDept)
      .filter(([deptId, list]) => deptId !== UNASSIGNED_DEPT_ID && list.length > 0)
      .map(([deptId, list]) => {
        const deptName = departments.find(d => d.id === deptId)?.name || 'دپارتمان';
        return { deptId, deptName, products: list };
      });

    return {
      wipCycles: topoCheck.cycleWarnings,
      deptWeightFallbacks: deptFallbacks,
      globalWeightFallbackProducts: hasGlobalSoldWithoutWeight ? missingWeightGlobal : [],
    };
  }, [products, productFormulaMetaMap, resolveMaterialByKey, salesTotalsByProductId, isProductPurchased, resolveProductDepartmentId, departments]);

  // Real-time Profit & Loss analysis directly synced with fullCalculatedCOGSMap
  const productsWithLossAndProfit = useMemo(() => {
    const prodLookup: Record<string, Product> = {};
    products.forEach(p => {
      prodLookup[p.id] = p;
      if (p.code) prodLookup[p.code.trim().toLowerCase()] = p;
      if (p.accountId) prodLookup[p.accountId.trim().toLowerCase()] = p;
    });

    return activeSalesRecords.map(sale => {
      const prod = prodLookup[sale.productId] || prodLookup[String(sale.productId || '').trim().toLowerCase()];
      if (!prod) return null;

      const calcEntry = fullCalculatedCOGSMap[prod.id];
      const unitCogs = calcEntry !== undefined ? Math.round(calcEntry.totalCOGSPrice) : (prod.cogsPrice || 0);
      const totalCOGS = sale.qtySold * unitCogs;
      const profitValue = sale.netSalesAmount - totalCOGS;
      const isLossMaking = profitValue < 0;

      return {
        sale,
        prod,
        unitCogs,
        totalCOGS,
        profitValue,
        isLossMaking
      };
    }).filter(Boolean) as any[];
  }, [activeSalesRecords, products, fullCalculatedCOGSMap]);

  const lossyProductsList = useMemo(() => {
    return productsWithLossAndProfit.filter(x => x.isLossMaking);
  }, [productsWithLossAndProfit]);

  const searchedLossyProductsList = useMemo(() => {
    let list = lossyProductsList;
    if (analyticsCategoryFilter && analyticsCategoryFilter !== 'all') {
      list = list.filter(x => resolveProductDepartmentId(x.prod.categoryId) === analyticsCategoryFilter);
    }
    return list;
  }, [lossyProductsList, analyticsCategoryFilter, resolveProductDepartmentId]);

  const totalProfitSum = useMemo(() => {
    return productsWithLossAndProfit
      .filter(x => x.profitValue > 0)
      .reduce((acc, curr) => acc + curr.profitValue, 0);
  }, [productsWithLossAndProfit]);

  const totalLossSum = useMemo(() => {
    return productsWithLossAndProfit
      .filter(x => x.profitValue < 0)
      .reduce((acc, curr) => acc + Math.abs(curr.profitValue), 0);
  }, [productsWithLossAndProfit]);

  const searchedProductsWithLossAndProfit = useMemo(() => {
    let list = productsWithLossAndProfit;

    if (analyticsSearch) {
      list = list.filter(x =>
        matchPersianString(x.prod.name, analyticsSearch) ||
        matchPersianString(x.prod.code, analyticsSearch)
      );
    }

    if (analyticsFormulaFilter === 'with_formula') {
      list = list.filter(x => {
        const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, x.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
        return getProductSupplyType(x.prod, hasF) === 'produced' && hasF;
      });
    } else if (analyticsFormulaFilter === 'without_formula') {
      list = list.filter(x => {
        const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, x.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
        return getProductSupplyType(x.prod, hasF) === 'produced' && !hasF;
      });
    } else if (analyticsFormulaFilter === 'resale') {
      list = list.filter(x => {
        const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, x.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
        return getProductSupplyType(x.prod, hasF) === 'resale';
      });
    } else if (analyticsFormulaFilter === 'repackaged') {
      list = list.filter(x => {
        const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, x.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
        return getProductSupplyType(x.prod, hasF) === 'repackaged';
      });
    }

    if (analyticsCategoryFilter && analyticsCategoryFilter !== 'all') {
      list = list.filter(x => resolveProductDepartmentId(x.prod.categoryId) === analyticsCategoryFilter);
    }

    return list;
  }, [productsWithLossAndProfit, analyticsSearch, analyticsFormulaFilter, analyticsCategoryFilter, db.productFormulas, activePeriodId, resolveProductDepartmentId, getProductSupplyType]);

  const searchedTotals = useMemo(() => {
    let netSalesAmountSum = 0;
    let totalCogsSum = 0;
    let profitValueSum = 0;
    let qtySoldSum = 0;

    searchedProductsWithLossAndProfit.forEach(x => {
      netSalesAmountSum += x.sale.netSalesAmount;
      totalCogsSum += x.totalCOGS;
      profitValueSum += x.profitValue;
      qtySoldSum += x.sale.qtySold;
    });

    return {
      netSalesAmountSum,
      totalCogsSum,
      profitValueSum,
      qtySoldSum
    };
  }, [searchedProductsWithLossAndProfit]);

  // Global COGS statistics card widgets
  const globalCOGSStats = useMemo(() => {
    let formulatedCount = 0;
    let totalMarginSum = 0;
    let formulatedWithMarginCount = 0;

    products.forEach(p => {
      const hasF = formulas.some(f => doesFormulaMatchProduct(f.productId, p) && f.ingredients.length > 0);
      if (hasF) formulatedCount++;

      const cogsObj = fullCalculatedCOGSMap[p.id];
      if (cogsObj && cogsObj.totalCOGSPrice > 0 && p.salePrice > 0) {
        const margin = ((p.salePrice - cogsObj.totalCOGSPrice) / p.salePrice) * 100;
        totalMarginSum += margin;
        formulatedWithMarginCount++;
      }
    });

    const averageMargin = formulatedWithMarginCount > 0 ? totalMarginSum / formulatedWithMarginCount : 0;
    
    // Total overhead
    let totalOverheadCost = 0;
    if (overhead) {
      totalOverheadCost = (overhead.operational + overhead.distributionSales + overhead.administrative + overhead.financial) - overhead.returnsOfExpense;
    }

    // Total personnel costs
    let totalPayrollCost = 0;
    payrollItems.forEach(pi => {
      totalPayrollCost += getPayrollItemTotalCost(pi);
    });

    return {
      formulatedCount,
      totalOverheadCost,
      totalPayrollCost,
      averageMargin
    };
  }, [products, formulas, fullCalculatedCOGSMap, overhead, payrollItems]);

  const detailedAllocationData = useMemo(() => {
    // Partition selected month's payroll cleanly between Direct departments & Shared
    const categoryDirectLaborMap: Record<string, number> = { [UNASSIGNED_DEPT_ID]: 0 };
    departments.forEach(dept => {
      categoryDirectLaborMap[dept.id] = 0;
    });

    const validDeptIdSet = new Set<string>(departments.filter(d => !isSharedDeptId(d.id)).map(d => String(d.id)));
    let totalSharedLaborPayroll = 0;
    payrollItems.forEach(payItem => {
      const totalWage = getPayrollItemTotalCost(payItem);
      const split = partitionPayrollByShareAllocations({
        allocations: allocationLookupByEmpCode.getAll(payItem.employeeCode),
        totalWage,
        empHours: 0,
        validDepartmentIds: validDeptIdSet,
        isSharedDeptId,
        resolveCanonicalCategoryId,
      });
      split.directShares.forEach(share => {
        categoryDirectLaborMap[share.departmentId] = (categoryDirectLaborMap[share.departmentId] || 0) + share.wage;
      });
      totalSharedLaborPayroll += split.sharedWage;
    });

    // Aggregate Overheads
    let netOverheadValue = 0;
    if (overhead) {
      netOverheadValue = (overhead.operational + overhead.distributionSales + overhead.administrative + overhead.financial) - overhead.returnsOfExpense;
    }

    // Group products by mapped Department (+ Unassigned group if any exist)
    const categoriesList = departmentFilterOptions.map(dept => {
      const Tsd = dept.id === UNASSIGNED_DEPT_ID ? 0 : (categoryDirectLaborMap[dept.id] || 0);
      const catProducts = products.filter(p => resolveProductDepartmentId(p.categoryId) === dept.id);

      let categoryTotalWeight = 0;
      let categoryTotalNetSales = 0;
      let categoryTotalQty = 0;
      let allCatSoldHaveWeight = true;

      catProducts.forEach(p2 => {
        if (isProductPurchased(p2)) return; // Exclude purchased goods from department produced direct-labor pool
        const saleAgg2 = salesTotalsByProductId[p2.id];
        const sp2 = saleAgg2 ? saleAgg2.qtySold : 0;
        const netRev2 = saleAgg2 ? saleAgg2.netSalesAmount : 0;
        if (sp2 > 0) {
          categoryTotalQty += sp2;
          categoryTotalNetSales += netRev2;
          const prodWeight2 = p2.unit === 'کیلو' ? 1000 : (Number(p2.weight) || 0);
          if (prodWeight2 <= 0) {
            allCatSoldHaveWeight = false;
          } else {
            categoryTotalWeight += sp2 * prodWeight2;
          }
        }
      });

      const productDetails = catProducts.map(p => {
        const saleAgg = salesTotalsByProductId[p.id];
        const sp = saleAgg ? saleAgg.qtySold : 0;
        const netRev = saleAgg ? saleAgg.netSalesAmount : 0;
        const isPurchased = isProductPurchased(p);
        const hasFormula = formulas.some(f => doesFormulaMatchProduct(f.productId, p) && f.ingredients.length > 0);
        const productClass: 'formulated' | 'produced_no_formula' | 'purchased' = isPurchased
          ? 'purchased'
          : (hasFormula ? 'formulated' : 'produced_no_formula');

        const cogsData = fullCalculatedCOGSMap[p.id] || { directLabor: 0, sharedLabor: 0, overheadCost: 0 };
        const directLaborPerUnit = cogsData.directLabor;
        const sharedLaborPerUnit = cogsData.sharedLabor;
        const overheadPerUnit = cogsData.overheadCost;

        const pUnitTime = timeCoefficents[p.id] || 0;
        let allocationMode: 'time' | 'weight' | 'sales_no_formula' | 'purchased' | 'none' = 'none';
        let allocationDetail = '';
        let pctWeightInCategory = 0;

        if (isPurchased) {
          allocationMode = 'purchased';
          allocationDetail = 'کالای خریداری (حقوق مستقیم صفر)';
        } else if (sp > 0) {
          if (!hasFormula) {
            allocationMode = 'sales_no_formula';
            pctWeightInCategory = categoryTotalNetSales > 0 ? (netRev / categoryTotalNetSales) : (categoryTotalQty > 0 ? (sp / categoryTotalQty) : 0);
            allocationDetail = `سهم فروش دپارتمان (${toPersianDigits((pctWeightInCategory * 100).toFixed(1))}٪)`;
          } else if (pUnitTime > 0) {
            allocationMode = 'time';
            allocationDetail = 'زمان‌محور تعدیل‌شده (روش دوم)';
          } else {
            allocationMode = 'weight';
            const prodWeight = p.unit === 'کیلو' ? 1000 : (Number(p.weight) || 0);
            if (allCatSoldHaveWeight && categoryTotalWeight > 0) {
              pctWeightInCategory = (sp * prodWeight) / categoryTotalWeight;
              allocationDetail = 'وزن‌محور تعدیل‌شده (روش دوم)';
            } else if (categoryTotalNetSales > 0) {
              pctWeightInCategory = netRev / categoryTotalNetSales;
              allocationDetail = 'فروش‌محور تعدیل‌شده (بدون وزن)';
            } else if (categoryTotalQty > 0) {
              pctWeightInCategory = sp / categoryTotalQty;
              allocationDetail = 'مقدارمحور تعدیل‌شده (بدون وزن)';
            } else {
              allocationDetail = 'وزن‌محور تعدیل‌شده (روش دوم)';
            }
          }
        } else {
          allocationDetail = hasFormula ? 'فاقد فروش در این ماه' : 'فاقد فروش (حقوق مستقیم صفر)';
        }

        const directLaborTotal = sp * directLaborPerUnit;
        const sharedLaborTotal = sp * sharedLaborPerUnit;
        const overheadTotal = sp * overheadPerUnit;

        return {
          productId: p.id,
          name: p.name,
          code: p.code,
          unit: p.unit,
          weight: p.weight || 0,
          qtySold: sp,
          productClass,
          allocationMode,
          allocationDetail,
          pUnitTime,
          pctWeightInCategory,
          directLaborPerUnit,
          directLaborTotal,
          sharedLaborPerUnit,
          sharedLaborTotal,
          overheadPerUnit,
          overheadTotal,
          totalPerUnit: directLaborPerUnit + sharedLaborPerUnit + overheadPerUnit,
          totalAll: directLaborTotal + sharedLaborTotal + overheadTotal
        };
      });

      const totalDirectAllocated = productDetails.reduce((sum, item) => sum + item.directLaborTotal, 0);
      const totalSharedAllocated = productDetails.reduce((sum, item) => sum + item.sharedLaborTotal, 0);
      const totalOverheadAllocated = productDetails.reduce((sum, item) => sum + item.overheadTotal, 0);

      return {
        categoryId: dept.id,
        categoryName: dept.name,
        directPayrollBooked: Tsd,
        products: productDetails,
        totalDirectAllocated,
        totalSharedAllocated,
        totalOverheadAllocated,
        totalAllocatedSum: totalDirectAllocated + totalSharedAllocated + totalOverheadAllocated
      };
    });

    // Summary calculation
    let totalDirectPayrollBooked = 0;
    departments.forEach(dept => {
      if (!isSharedDeptId(dept.id)) {
        totalDirectPayrollBooked += categoryDirectLaborMap[dept.id] || 0;
      }
    });

    const totalDirectAllocatedSum = categoriesList.reduce((sum, cat) => sum + cat.totalDirectAllocated, 0);
    const totalSharedAllocatedSum = categoriesList.reduce((sum, cat) => sum + cat.totalSharedAllocated, 0);
    const totalOverheadAllocatedSum = categoriesList.reduce((sum, cat) => sum + cat.totalOverheadAllocated, 0);

    return {
      categories: categoriesList,
      summary: {
        direct: {
          booked: totalDirectPayrollBooked,
          allocated: totalDirectAllocatedSum,
          diff: totalDirectPayrollBooked - totalDirectAllocatedSum
        },
        shared: {
          booked: totalSharedLaborPayroll,
          allocated: totalSharedAllocatedSum,
          diff: totalSharedLaborPayroll - totalSharedAllocatedSum
        },
        overhead: {
          booked: netOverheadValue,
          allocated: totalOverheadAllocatedSum,
          diff: netOverheadValue - totalOverheadAllocatedSum
        },
        totals: {
          booked: totalDirectPayrollBooked + totalSharedLaborPayroll + netOverheadValue,
          allocated: totalDirectAllocatedSum + totalSharedAllocatedSum + totalOverheadAllocatedSum,
          diff: (totalDirectPayrollBooked + totalSharedLaborPayroll + netOverheadValue) - (totalDirectAllocatedSum + totalSharedAllocatedSum + totalOverheadAllocatedSum)
        }
      }
    };
  }, [products, departments, departmentFilterOptions, payrollItems, overhead, salesTotalsByProductId, timeCoefficents, fullCalculatedCOGSMap, allocationLookupByEmpCode, isSharedDeptId, resolveCanonicalCategoryId, resolveProductDepartmentId, formulas, isProductPurchased]);

  const selectedDraftMaterial = useMemo(() => {
    if (!draftMaterialId) return undefined;
    const resolved = resolveMaterialByKey(draftMaterialId);
    if (resolved.item) {
      return { ...resolved.item, isWip: false as const, rawItem: resolved.item };
    }
    if (resolved.wip) {
      const pItem = resolved.wip;
      return {
        id: pItem.id,
        accountId: pItem.accountId || '',
        code: pItem.code,
        name: pItem.name,
        unit: pItem.unit === 'کیلو' ? 'کیلویی' : 'عددی',
        price: fullCalculatedCOGSMap[pItem.id]?.totalCOGSPrice || pItem.cogsPrice || 0,
        packageType: 'لانچ باکس' as const,
        isWip: true as const,
        rawItem: undefined
      };
    }
    return undefined;
  }, [draftMaterialId, resolveMaterialByKey, fullCalculatedCOGSMap]);

  const selectedBatchDraftMaterial = useMemo(() => {
    if (!batchDraftMaterialId) return undefined;
    const resolved = resolveMaterialByKey(batchDraftMaterialId);
    if (resolved.item) {
      return { ...resolved.item, isWip: false as const, rawItem: resolved.item };
    }
    if (resolved.wip) {
      const pItem = resolved.wip;
      return {
        id: pItem.id,
        accountId: pItem.accountId || '',
        code: pItem.code,
        name: pItem.name,
        unit: pItem.unit === 'کیلو' ? 'کیلویی' : 'عددی',
        price: fullCalculatedCOGSMap[pItem.id]?.totalCOGSPrice || pItem.cogsPrice || 0,
        packageType: 'لانچ باکس' as const,
        isWip: true as const,
        rawItem: undefined
      };
    }
    return undefined;
  }, [batchDraftMaterialId, resolveMaterialByKey, fullCalculatedCOGSMap]);

  const openInlineItemEditor = (item: Item) => {
    const profile = resolveItemCogsProfile(item, findMaterialConversion(getMaterialFormulaKey(item), item));
    const resolvedRecipeUnit: ItemRecipeConsumptionUnit =
      item.recipeConsumptionUnit ||
      (ITEM_RECIPE_UNIT_OPTIONS.includes(profile.consumptionUnit as ItemRecipeConsumptionUnit)
        ? (profile.consumptionUnit as ItemRecipeConsumptionUnit)
        : inferDefaultRecipeUnit(item.unit));
    const resolvedFactor =
      item.recipeConsumptionFactor !== undefined && item.recipeConsumptionFactor > 0
        ? item.recipeConsumptionFactor
        : profile.factor > 0
        ? profile.factor
        : calculateAutoRecipeConsumptionFactor(item.unit, resolvedRecipeUnit);

    setEditingItemInline({
      ...item,
      recipeConsumptionUnit: resolvedRecipeUnit,
      recipeConsumptionFactor: resolvedFactor,
      standardWastePercent: item.standardWastePercent ?? profile.standardWastePercent ?? 0,
    });
  };

  const baseRawMaterialOptions = useMemo(() => {
    return activeRawItems
      .filter(i => {
        const key = getMaterialFormulaKey(i);
        const isCurrentEditingKey =
          key === draftMaterialId ||
          key === editingMaterialId ||
          key === editingBomSelectedMatId ||
          key === editingBatchMatSelectedId;
        if (isSubItem(i)) return isCurrentEditingKey;
        if (i.usableInRecipe !== false) return true;
        return isCurrentEditingKey;
      })
      .map(i => ({
        value: getMaterialFormulaKey(i),
        label: `[ماده خام] ${i.accountId ? `${i.accountId} | ` : ''}${i.code} | ${i.name}`
      }));
  }, [activeRawItems, draftMaterialId, editingMaterialId, editingBomSelectedMatId, editingBatchMatSelectedId]);

  const wipProductsList = useMemo(() => products.filter(p => p.isWip), [products]);

  const selectableMaterials = useMemo(() => {
    const wipOptions = wipProductsList
      .filter(p => p.id !== selectedProductId)
      .map(w => ({
        value: getMaterialFormulaKey(w),
        label: `[نیمه ساخته] ${w.accountId ? `${w.accountId} | ` : ''}${w.code} | ${w.name}`
      }));

    return [...baseRawMaterialOptions, ...wipOptions];
  }, [baseRawMaterialOptions, wipProductsList, selectedProductId]);


  // ==========================================
  // SUGGESTED SELLING PRICE & SIMULATION MATRIX
  // ==========================================
  const pricingData = useMemo(() => {
    return periodProducts.map(p => {
      const cogsObj = fullCalculatedCOGSMap[p.id] || { totalCOGSPrice: 0 };
      const costPrice = Math.round(cogsObj.totalCOGSPrice);
      
      const pDeptId = resolveProductDepartmentId(p.categoryId);
      const margin = pDeptId !== UNASSIGNED_DEPT_ID
        ? (deptMargins[pDeptId] ?? deptMargins[p.categoryId] ?? 20)
        : 20;
      
      // Calculate suggested selling price: S = C / (1 - P/100)
      let suggestedPrice = 0;
      if (margin >= 100) {
        suggestedPrice = costPrice * (1 + margin / 100);
      } else {
        suggestedPrice = Math.round(costPrice / (1 - margin / 100));
      }

      const activeApprovedPrice = approvedPrices[p.id] || p.approvedPrice || p.salePrice || 0;
      const originalPrice = originalPrices[p.id] ?? p.salePrice ?? 0;

      const dept = pDeptId !== UNASSIGNED_DEPT_ID ? departments.find(d => d.id === pDeptId) : undefined;
      const category = categoryByIdMap[p.categoryId];
      const categoryName = dept
        ? dept.name
        : category
          ? `تخصیص‌نیافته (${category.name})`
          : 'تخصیص‌نیافته (بدون دپارتمان)';

      const meta = productFormulaMetaMap[p.id];
      const activeRecipe = meta?.activeRecipe;
      const hasMultiStage = Boolean(activeRecipe && hasMultiStageConfig(activeRecipe));
      const hasFormula = Boolean(meta?.hasFormula || hasMultiStage);
      const supplyType = meta?.supplyType ?? getProductSupplyType(p, hasFormula);

      return {
        product: p,
        departmentId: pDeptId,
        categoryName,
        hasFormula,
        hasMultiStage,
        supplyType,
        costPrice,
        margin,
        suggestedPrice,
        approvedPrice: activeApprovedPrice,
        originalPrice,
      };
    });
  }, [periodProducts, fullCalculatedCOGSMap, deptMargins, approvedPrices, originalPrices, departments, categoryByIdMap, resolveProductDepartmentId, productFormulaMetaMap, getProductSupplyType]);

  // Per-department summary counts for target margin cards & dropdown filter
  const pricingDepartmentStats = useMemo(() => {
    const map: Record<string, { id: string; name: string; total: number; withFormula: number; withoutFormula: number; margin: number }> = {};
    departments.forEach(d => {
      map[d.id] = {
        id: d.id,
        name: d.name,
        total: 0,
        withFormula: 0,
        withoutFormula: 0,
        margin: deptMargins[d.id] ?? 20,
      };
    });
    pricingData.forEach(item => {
      const key = item.departmentId || UNASSIGNED_DEPT_ID;
      if (!map[key]) {
        map[key] = {
          id: key,
          name: key === UNASSIGNED_DEPT_ID ? 'تخصیص‌نیافته (بدون دپارتمان)' : item.categoryName,
          total: 0,
          withFormula: 0,
          withoutFormula: 0,
          margin: item.margin,
        };
      }
      map[key].total += 1;
      if (item.hasFormula) map[key].withFormula += 1;
      else map[key].withoutFormula += 1;
    });
    return map;
  }, [departments, pricingData, deptMargins]);

  const pricingDeptFilterOptions = useMemo(() => {
    const opts = departments.map(d => ({
      id: d.id,
      name: d.name,
      count: pricingDepartmentStats[d.id]?.total || 0,
    }));
    const unassignedCount = pricingDepartmentStats[UNASSIGNED_DEPT_ID]?.total || 0;
    if (unassignedCount > 0) {
      opts.push({
        id: UNASSIGNED_DEPT_ID,
        name: 'تخصیص‌نیافته (بدون دپارتمان)',
        count: unassignedCount,
      });
    }
    return opts;
  }, [departments, pricingDepartmentStats]);

  // Dataset after department + formula separation (used to keep filter mode counts accurate)
  const pricingScopeData = useMemo(() => {
    let data = pricingData;
    if (pricingDepartmentFilter !== 'all') {
      data = data.filter(item => item.departmentId === pricingDepartmentFilter);
    }
    if (pricingFormulaFilter === 'with_formula') {
      data = data.filter(item => item.hasFormula);
    } else if (pricingFormulaFilter === 'without_formula') {
      data = data.filter(item => !item.hasFormula);
    }
    return data;
  }, [pricingData, pricingDepartmentFilter, pricingFormulaFilter]);

  const filteredPricingData = useMemo(() => {
    let data = pricingScopeData;
    if (pricingSearch) {
      data = data.filter(item =>
        matchPersianString(item.product.name, pricingSearch) ||
        matchPersianString(item.product.code, pricingSearch) ||
        matchPersianString(item.product.accountId || '', pricingSearch)
      );
    }
    if (pricingFilterMode === 'approved') {
      data = data.filter(item => {
        const approvedVal = approvedPrices[item.product.id] || item.product.approvedPrice || 0;
        return approvedVal > 0;
      });
    } else if (pricingFilterMode === 'hasCost') {
      data = data.filter(item => item.costPrice > 0 && item.hasFormula);
    }
    return data;
  }, [pricingScopeData, pricingSearch, pricingFilterMode, approvedPrices]);

  const groupedPricingData = useMemo(() => {
    const groupsMap = new Map<
      string,
      {
        departmentId: string;
        departmentName: string;
        margin: number;
        items: typeof filteredPricingData;
        withFormulaCount: number;
        withoutFormulaCount: number;
        avgActualMargin: number;
        actualMarginSampleCount: number;
      }
    >();

    const ensureGroup = (deptId: string, deptName: string, margin: number) => {
      let g = groupsMap.get(deptId);
      if (!g) {
        g = {
          departmentId: deptId,
          departmentName: deptName,
          margin,
          items: [],
          withFormulaCount: 0,
          withoutFormulaCount: 0,
          avgActualMargin: 0,
          actualMarginSampleCount: 0,
        };
        groupsMap.set(deptId, g);
      }
      return g;
    };

    // Preserve canonical department order
    departments.forEach(d => {
      const hasItems = filteredPricingData.some(it => it.departmentId === d.id);
      if (hasItems) {
        ensureGroup(d.id, d.name, deptMargins[d.id] ?? 20);
      }
    });

    filteredPricingData.forEach(item => {
      const key = item.departmentId || UNASSIGNED_DEPT_ID;
      const g = ensureGroup(
        key,
        key === UNASSIGNED_DEPT_ID ? 'تخصیص‌نیافته (بدون دپارتمان)' : item.categoryName,
        item.margin
      );
      g.items.push(item);
      if (item.hasFormula) g.withFormulaCount += 1;
      else g.withoutFormulaCount += 1;
      const activePrice = approvedPrices[item.product.id] ?? item.product.salePrice ?? 0;
      if (activePrice > 0) {
        const m = ((activePrice - item.costPrice) / activePrice) * 100;
        g.avgActualMargin += m;
        g.actualMarginSampleCount += 1;
      }
    });

    return Array.from(groupsMap.values()).map(g => ({
      ...g,
      avgActualMargin: g.actualMarginSampleCount > 0 ? g.avgActualMargin / g.actualMarginSampleCount : 0,
    }));
  }, [filteredPricingData, departments, deptMargins, approvedPrices]);

  const {
    departmentCostAllocationPivot,
    totalActualDirectLabor,
    totalActualSharedLabor,
    totalActualOverhead,
    totalAllocatedDirectLabor,
    totalAllocatedSharedLabor,
    totalAllocatedOverhead,
    totalAllocatedMaterialCost
  } = useMemo(() => {
    const pivot: Record<string, {
      directLaborAllocated: number;
      sharedLaborAllocated: number;
      overheadAllocated: number;
      materialCostAllocated: number;
      totalAllocated: number;
    }> = {};

    departmentFilterOptions.forEach(dept => {
      pivot[dept.id] = {
        directLaborAllocated: 0,
        sharedLaborAllocated: 0,
        overheadAllocated: 0,
        materialCostAllocated: 0,
        totalAllocated: 0
      };
    });

    products.forEach(p => {
      const pDeptId = resolveProductDepartmentId(p.categoryId);
      const sp = salesTotalsByProductId[p.id]?.qtySold || 0;
      const calc = fullCalculatedCOGSMap[p.id];

      if (sp > 0 && calc && pivot[pDeptId]) {
        const dl = (calc.directLabor || 0) * sp;
        const sl = (calc.sharedLabor || 0) * sp;
        const oh = (calc.overheadCost || 0) * sp;
        const mc = (calc.materialCost || 0) * sp;

        pivot[pDeptId].directLaborAllocated += dl;
        pivot[pDeptId].sharedLaborAllocated += sl;
        pivot[pDeptId].overheadAllocated += oh;
        pivot[pDeptId].materialCostAllocated += mc;
        pivot[pDeptId].totalAllocated += (dl + sl + oh + mc);
      }
    });

    // Aggregated real-ledger values for selected month (respecting multi-row sharePercent)
    const validDeptIdSetForPivot = new Set<string>(departments.filter(d => !isSharedDeptId(d.id)).map(d => String(d.id)));
    let actDirect = 0;
    let actShared = 0;
    payrollItems.forEach(pi => {
      const split = partitionPayrollByShareAllocations({
        allocations: allocationLookupByEmpCode.getAll(pi.employeeCode),
        totalWage: getPayrollItemTotalCost(pi),
        empHours: 0,
        validDepartmentIds: validDeptIdSetForPivot,
        isSharedDeptId,
        resolveCanonicalCategoryId,
      });
      split.directShares.forEach(share => {
        actDirect += share.wage;
      });
      actShared += split.sharedWage;
    });

    let actOverhead = 0;
    if (overhead) {
      actOverhead = (overhead.operational + overhead.distributionSales + overhead.administrative + overhead.financial) - overhead.returnsOfExpense;
    }

    let allocDirect = 0;
    let allocShared = 0;
    let allocOverhead = 0;
    let allocMaterial = 0;

    Object.values(pivot).forEach(val => {
      allocDirect += val.directLaborAllocated;
      allocShared += val.sharedLaborAllocated;
      allocOverhead += val.overheadAllocated;
      allocMaterial += val.materialCostAllocated;
    });

    return {
      departmentCostAllocationPivot: pivot,
      totalActualDirectLabor: actDirect,
      totalActualSharedLabor: actShared,
      totalActualOverhead: actOverhead,
      totalAllocatedDirectLabor: allocDirect,
      totalAllocatedSharedLabor: allocShared,
      totalAllocatedOverhead: allocOverhead,
      totalAllocatedMaterialCost: allocMaterial
    };
  }, [products, salesTotalsByProductId, departmentFilterOptions, fullCalculatedCOGSMap, payrollItems, overhead, allocationLookupByEmpCode, isDirectDeptAllocation, resolveProductDepartmentId]);

  const previousPeriodInfo = useMemo(() => {
    const sorted = [...db.periods].sort((a, b) => a.id.localeCompare(b.id));
    const currentIndex = sorted.findIndex(p => p.id === activePeriodId);
    
    let prevId = '';
    let prevName = '';

    if (currentIndex > 0) {
      prevId = sorted[currentIndex - 1].id;
      prevName = sorted[currentIndex - 1].name;
    } else {
      const fallbackPeriod = db.periods.find(p => p.id !== activePeriodId);
      if (fallbackPeriod) {
        prevId = fallbackPeriod.id;
        prevName = fallbackPeriod.name;
      }
    }

    return { id: prevId, name: prevName };
  }, [db.periods, activePeriodId]);

  const prevPeriodSimulation = useMemo(() => {
    if (!previousPeriodInfo.id) {
      return {
        hasData: false,
        prevPeriodName: '',
        totalQtySold: 0,
        oldSalesRevenue: 0,
        oldSalesCOGS: 0,
        oldProfit: 0,
        newSalesRevenue: 0,
        newSalesCOGS: 0,
        newProfit: 0,
        profitDifference: 0,
        items: []
      };
    }

    const prevSales = db.productSales.filter(s => s.periodId === previousPeriodInfo.id);
    const prevProducts = db.products.filter(p => p.periodId === previousPeriodInfo.id);

    let totalQtySold = 0;
    let oldSalesRevenue = 0;
    let oldSalesCOGS = 0;
    let newSalesRevenue = 0;
    let newSalesCOGS = 0;

    const itemsSimulated: any[] = [];

    prevSales.forEach(sale => {
      const prevProd = prevProducts.find(p => p.id === sale.productId);
      if (!prevProd) return;

      const currentProd = periodProducts.find(p => p.code === prevProd.code || p.name === prevProd.name);
      
      const qty = sale.qtySold;
      totalQtySold += qty;
      
      const prevCogsUnit = prevProd.cogsPrice || 0;
      const oldRev = sale.netSalesAmount;
      oldSalesRevenue += oldRev;
      oldSalesCOGS += qty * prevCogsUnit;

      let approvedPrice = 0;
      let currentCogsPrice = 0;

      if (currentProd) {
        approvedPrice = approvedPrices[currentProd.id] || currentProd.approvedPrice || currentProd.salePrice || prevProd.salePrice || 0;
        currentCogsPrice = (fullCalculatedCOGSMap[currentProd.id]?.totalCOGSPrice) ?? currentProd.cogsPrice ?? prevCogsUnit;
      } else {
        approvedPrice = prevProd.salePrice || 0;
        currentCogsPrice = prevCogsUnit;
      }

      const simulatedRevenue = qty * approvedPrice;
      const simulatedCOGS = qty * currentCogsPrice;

      newSalesRevenue += simulatedRevenue;
      newSalesCOGS += simulatedCOGS;

      const refProdForMeta = currentProd || prevProd;
      const pDeptId = resolveProductDepartmentId(refProdForMeta.categoryId);
      const dept = pDeptId !== UNASSIGNED_DEPT_ID ? departments.find(d => d.id === pDeptId) : undefined;
      const deptName = dept
        ? dept.name
        : 'تخصیص‌نیافته (بدون دپارتمان)';
      const meta = currentProd ? productFormulaMetaMap[currentProd.id] : undefined;
      const activeRec = meta?.activeRecipe;
      const hasFormula = Boolean(meta?.hasFormula || (activeRec && hasMultiStageConfig(activeRec)));

      itemsSimulated.push({
        code: prevProd.code,
        accountId: prevProd.accountId,
        name: prevProd.name,
        unit: prevProd.unit,
        departmentId: pDeptId,
        departmentName: deptName,
        hasFormula,
        qtySold: qty,
        oldSalePrice: prevProd.salePrice,
        oldRevenue: oldRev,
        oldProfit: oldRev - (qty * prevCogsUnit),
        newSalePrice: approvedPrice,
        newRevenue: simulatedRevenue,
        unitCogs: currentCogsPrice,
        newCOGS: simulatedCOGS,
        newProfit: simulatedRevenue - simulatedCOGS
      });
    });

    const oldProfit = oldSalesRevenue - oldSalesCOGS;
    const newProfit = newSalesRevenue - newSalesCOGS;
    const profitDifference = newProfit - oldProfit;

    return {
      hasData: prevSales.length > 0,
      prevPeriodName: previousPeriodInfo.name,
      totalQtySold,
      oldSalesRevenue,
      oldSalesCOGS,
      oldProfit,
      newSalesRevenue,
      newSalesCOGS,
      newProfit,
      profitDifference,
      items: itemsSimulated
    };
  }, [previousPeriodInfo, db.productSales, db.products, periodProducts, approvedPrices, fullCalculatedCOGSMap, resolveProductDepartmentId, departments, productFormulaMetaMap]);

  // Filtered profitability simulation respecting department + formula separation
  const filteredPrevPeriodSimulation = useMemo(() => {
    if (!prevPeriodSimulation.hasData) {
      return {
        ...prevPeriodSimulation,
        departmentBreakdown: [] as Array<{
          departmentId: string;
          departmentName: string;
          count: number;
          withFormulaCount: number;
          oldRevenue: number;
          newRevenue: number;
          oldProfit: number;
          newProfit: number;
          profitDifference: number;
        }>,
      };
    }

    let items = prevPeriodSimulation.items;
    if (pricingDepartmentFilter !== 'all') {
      items = items.filter((it: any) => it.departmentId === pricingDepartmentFilter);
    }
    if (pricingFormulaFilter === 'with_formula') {
      items = items.filter((it: any) => it.hasFormula);
    } else if (pricingFormulaFilter === 'without_formula') {
      items = items.filter((it: any) => !it.hasFormula);
    }

    let totalQtySold = 0;
    let oldSalesRevenue = 0;
    let oldSalesCOGS = 0;
    let oldProfit = 0;
    let newSalesRevenue = 0;
    let newSalesCOGS = 0;
    let newProfit = 0;

    const deptMap = new Map<string, {
      departmentId: string;
      departmentName: string;
      count: number;
      withFormulaCount: number;
      oldRevenue: number;
      newRevenue: number;
      oldProfit: number;
      newProfit: number;
      profitDifference: number;
    }>();

    items.forEach((it: any) => {
      totalQtySold += Number(it.qtySold) || 0;
      oldSalesRevenue += Number(it.oldRevenue) || 0;
      oldProfit += Number(it.oldProfit) || 0;
      newSalesRevenue += Number(it.newRevenue) || 0;
      newSalesCOGS += Number(it.newCOGS) || 0;
      newProfit += Number(it.newProfit) || 0;
      oldSalesCOGS += (Number(it.oldRevenue) || 0) - (Number(it.oldProfit) || 0);

      const dKey = it.departmentId || UNASSIGNED_DEPT_ID;
      let grp = deptMap.get(dKey);
      if (!grp) {
        grp = {
          departmentId: dKey,
          departmentName: it.departmentName || 'تخصیص‌نیافته (بدون دپارتمان)',
          count: 0,
          withFormulaCount: 0,
          oldRevenue: 0,
          newRevenue: 0,
          oldProfit: 0,
          newProfit: 0,
          profitDifference: 0,
        };
        deptMap.set(dKey, grp);
      }
      grp.count += 1;
      if (it.hasFormula) grp.withFormulaCount += 1;
      grp.oldRevenue += Number(it.oldRevenue) || 0;
      grp.newRevenue += Number(it.newRevenue) || 0;
      grp.oldProfit += Number(it.oldProfit) || 0;
      grp.newProfit += Number(it.newProfit) || 0;
      grp.profitDifference = grp.newProfit - grp.oldProfit;
    });

    return {
      hasData: prevPeriodSimulation.hasData,
      prevPeriodName: prevPeriodSimulation.prevPeriodName,
      totalQtySold,
      oldSalesRevenue,
      oldSalesCOGS,
      oldProfit,
      newSalesRevenue,
      newSalesCOGS,
      newProfit,
      profitDifference: newProfit - oldProfit,
      items,
      departmentBreakdown: Array.from(deptMap.values()),
    };
  }, [prevPeriodSimulation, pricingDepartmentFilter, pricingFormulaFilter]);

  const handleSavePricesToDb = () => {
    const nowIso = new Date().toISOString();
    const updatedProducts = db.products.map(p => {
      if (p.periodId === activePeriodId) {
        const approvedVal = approvedPrices[p.id] !== undefined ? approvedPrices[p.id] : (p.approvedPrice || 0);
        if (approvedVal > 0) {
          const nextHistory = appendProductSalePriceHistory({
            existingHistory: p.salePriceHistory,
            previousPrice: p.salePrice,
            newPrice: approvedVal,
            source: 'cogs_pricing',
            note: 'اعمال قیمت فروش مصوب از بخش قیمت‌گذاری بهای تمام‌شده',
            nowIso,
          });
          return { 
            ...p, 
            salePrice: approvedVal,
            approvedPrice: approvedVal,
            salePriceHistory: nextHistory,
          };
        }
      }
      return p;
    });

    onUpdateDb({
      ...db,
      products: updatedProducts
    });
    
    // Update originalPrices
    const syncedOriginals: Record<string, number> = {};
    updatedProducts.filter(p => p.periodId === activePeriodId).forEach(p => {
      syncedOriginals[p.id] = p.salePrice || 0;
    });
    setOriginalPrices(syncedOriginals);

    feedback.success('تمامی مبالغ تایید شده با موفقیت به عنوان قیمت فروش کاتالوگ محصولات ثبت گردید.');
  };

  const exportPricingToExcel = () => {
    const headers = [
      'کد حسابداری',
      'نام کالا',
      'واحد کالا',
      'بهای تمام شده تک واحد (ریال)',
      'سود هدف دپارتمان (%)',
      'قیمت پیشنهادی فروش (ریال)',
      'قیمت قبلی فروش (ریال)',
      'قیمت جدید فروش مصوب (ریال)',
      'تفاضل قیمت (ریال)',
      'تاریخ تغییر مبالغ'
    ];

    const rows = pricingData.map(item => [
      item.product.accountId || '',
      item.product.name,
      item.product.unit,
      item.costPrice.toString(),
      `${item.margin}%`,
      item.suggestedPrice.toString(),
      item.originalPrice.toString(),
      item.approvedPrice.toString(),
      (item.approvedPrice - item.originalPrice).toString(),
      dateOfChange
    ]);

    downloadCSV(`گزارش_پیشنهاد_و_تایید_قیمت_فروش_دوره_${activePeriodId}`, headers, rows);
  };

  React.useEffect(() => {
    if (!pendingPrintTarget) return;
    const rafId = window.requestAnimationFrame(() => {
      if (pendingPrintTarget === 'pricing') {
        const el = document.getElementById('pricing-printable-report-container');
        if (el) {
          printElement('گزارش تغییرات قیمت‌های فروش مصوب و سودآوری', el.outerHTML);
        } else {
          feedback.error('موردی برای چاپ یافت نشد.');
        }
      } else if (pendingPrintTarget === 'formulation') {
        const el = document.getElementById('formulation-printable-report-container');
        if (el) {
          printElement(`شناسنامه فنی و فرمولاسیون ${selectedProductData?.name || ''}`, el.outerHTML);
        } else {
          feedback.error('فرمولی برای چاپ یافت نشد.');
        }
      }
      setPendingPrintTarget(null);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [pendingPrintTarget, selectedProductData?.name]);

  const printPricingReport = () => {
    setPendingPrintTarget('pricing');
  };

  const printFormulationReport = () => {
    if (!selectedProductData || !activeFormulaData) {
      feedback.error('فرمولی برای چاپ یافت نشد.');
      return;
    }
    setPendingPrintTarget('formulation');
  };


  // Copy formulas from previous periods
  const handleCopyFormulasFromPriorPeriod = async () => {
    const otherPeriodFormulas = db.productFormulas.filter(f => f.periodId !== activePeriodId);
    if (otherPeriodFormulas.length === 0) {
      feedback.info('هیچ فرمولی در دوره‌های زمانی دیگر در بانک اطلاعاتی موجود نمی‌باشد.');
      return;
    }

    if (await feedback.confirm({ title: 'انتقال فرمول از دوره‌های قبل', message: `آیا مایل به انتقال تعداد ${otherPeriodFormulas.length} فرمول ساخت از دوره‌های پیشین به این دوره هستید؟`, confirmLabel: 'انتقال', variant: 'primary' })) {
      const freshFormulas = [...db.productFormulas];
      otherPeriodFormulas.forEach(oldF => {
        const oldProductObj = db.products.find(p => doesFormulaMatchProduct(oldF.productId, p));
        const localProduct = oldProductObj
          ? (
              (oldProductObj.accountId && products.find(p => p.accountId && normalizeAccountingCode(p.accountId) === normalizeAccountingCode(oldProductObj.accountId))) ||
              products.find(p => (oldProductObj.code && p.code === oldProductObj.code) || p.name === oldProductObj.name)
            )
          : products.find(p => doesFormulaMatchProduct(oldF.productId, p));

        const targetProdKey = localProduct ? getProductFormulaKey(localProduct) : normalizeAccountingCode(oldF.productId);
        if (!targetProdKey) return;

        const alreadyExists = localProduct
          ? formulas.some(f => doesFormulaMatchProduct(f.productId, localProduct))
          : formulas.some(f => normalizeAccountingCode(f.productId) === targetProdKey);

        if (!alreadyExists) {
          const mappedIngredients = (oldF.ingredients || []).map(ing => {
            const resolvedLocal = resolveMaterialByKey(ing.rawMaterialId);
            const localEnt = resolvedLocal.item || resolvedLocal.wip;
            if (localEnt) {
              return { ...ing, rawMaterialId: getMaterialFormulaKey(localEnt) };
            }
            const oldMat = db.items.find(i => doesIngredientMatchMaterial(ing.rawMaterialId, i))
              || db.products.find(p => p.isWip && doesIngredientMatchMaterial(ing.rawMaterialId, p));
            if (oldMat) {
              const matchedLocal = (oldMat.accountId && (
                rawItems.find(i => i.accountId && normalizeAccountingCode(i.accountId) === normalizeAccountingCode(oldMat.accountId)) ||
                products.find(p => p.isWip && p.accountId && normalizeAccountingCode(p.accountId) === normalizeAccountingCode(oldMat.accountId))
              )) || rawItems.find(i => i.name === oldMat.name) || products.find(p => p.isWip && p.name === oldMat.name);
              if (matchedLocal) {
                return { ...ing, rawMaterialId: getMaterialFormulaKey(matchedLocal) };
              }
              return { ...ing, rawMaterialId: getMaterialFormulaKey(oldMat) };
            }
            return { ...ing };
          });

          freshFormulas.push({
            id: nextSimpleId(freshFormulas, 'form'),
            periodId: activePeriodId,
            productId: targetProdKey,
            name: oldF.name,
            isActive: oldF.isActive,
            ingredients: mappedIngredients
          });
        }
      });

      onUpdateDb({ ...db, productFormulas: freshFormulas });
      feedback.success('فرمول‌های تولید با موفقیت انتقال یافتند، لطفا نرخ‌گذاری قیمت تمام شده را بررسی فرمایید.');
    }
  };



  const handleAddIngredient = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProductId) return;
    if (!draftMaterialId) {
      feedback.info('ابتدا کالا/مواد خام ورودی را انتخاب فرمایید.');
      return;
    }

    if (draftMaterialQty <= 0) {
      feedback.info('مقدار مصرف ماده مصرفی باید بزرگتر از صفر باشد.');
      return;
    }

    const matchedRecipeObj = activeFormulaData;
    let updatedFormulas = [...db.productFormulas];
    const resolvedDraftEnt = selectedDraftMaterial?.rawItem || resolveMaterialByKey(draftMaterialId).wip || resolveMaterialByKey(draftMaterialId).item;
    const matKey = resolvedDraftEnt
      ? getMaterialFormulaKey(resolvedDraftEnt)
      : (normalizeAccountingCode(draftMaterialId) || draftMaterialId);
    const prodKey = selectedProductFormulaKey;

    const newIngredientItem: ProductFormulaItem = {
      rawMaterialId: matKey,
      quantity: draftMaterialQty,
      ...(draftMaterialExcludeWeight ? { excludeFromBatchWeight: true } : {})
    };

    if (matchedRecipeObj) {
      let ingredients = [...matchedRecipeObj.ingredients];
      if (editingMaterialId) {
        const normEdit = normalizeAccountingCode(editingMaterialId);
        ingredients = ingredients.filter(x => x.rawMaterialId !== editingMaterialId && (!normEdit || normalizeAccountingCode(x.rawMaterialId) !== normEdit));
      }
      
      const normMatKey = normalizeAccountingCode(matKey);
      const existsIndex = ingredients.findIndex(x => x.rawMaterialId === matKey || (normMatKey && normalizeAccountingCode(x.rawMaterialId) === normMatKey));
      if (existsIndex >= 0) {
        ingredients[existsIndex] = newIngredientItem;
      } else {
        ingredients.push(newIngredientItem);
      }

      updatedFormulas = updatedFormulas.map(f => f.id === matchedRecipeObj.id ? { ...f, productId: prodKey, ingredients } : f);
    } else {
      updatedFormulas.push({
        id: nextSimpleId(updatedFormulas, 'form'),
        periodId: activePeriodId,
        productId: prodKey,
        ingredients: [newIngredientItem]
      });
    }

    onUpdateDb({ ...db, productFormulas: updatedFormulas });

    // Reset rows
    setDraftMaterialId('');
    setDraftMaterialQty(0);
    setDraftMaterialExcludeWeight(false);
    setEditingMaterialId(null);
  };

  const handleStartInlineEditBom = (
    rawMatId: string,
    canonicalMatKey: string,
    currentQty: number,
    excludeFromBatchWeight?: boolean
  ) => {
    setEditingBomMatId(rawMatId);
    setEditingBomSelectedMatId(canonicalMatKey || rawMatId);
    setEditingBomQty(currentQty);
    setEditingBomExcludeWeight(Boolean(excludeFromBatchWeight));
  };

  const handleCancelInlineEditBom = () => {
    setEditingBomMatId(null);
    setEditingBomSelectedMatId('');
    setEditingBomQty('');
    setEditingBomExcludeWeight(false);
  };

  const handleSaveInlineEditBom = (originalRawMatId: string) => {
    if (!activeFormulaData) return;
    const parsedQty = Number(editingBomQty);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      feedback.info('مقدار مصرف ماده مصرفی باید بزرگتر از صفر باشد.');
      return;
    }
    if (!editingBomSelectedMatId) {
      feedback.warning('لطفاً کالا یا ماده مصرفی را انتخاب فرمایید.');
      return;
    }

    const resolvedEnt =
      resolveMaterialByKey(editingBomSelectedMatId).item ||
      resolveMaterialByKey(editingBomSelectedMatId).wip;
    const nextMatKey = resolvedEnt
      ? getMaterialFormulaKey(resolvedEnt)
      : (normalizeAccountingCode(editingBomSelectedMatId) || editingBomSelectedMatId);

    const normOriginal = normalizeAccountingCode(originalRawMatId);
    const normNext = normalizeAccountingCode(nextMatKey);
    const isSameMaterial =
      originalRawMatId === nextMatKey || (Boolean(normOriginal) && normOriginal === normNext);

    if (!isSameMaterial) {
      const duplicateExists = activeFormulaData.ingredients.some(
        x =>
          x.rawMaterialId !== originalRawMatId &&
          (x.rawMaterialId === nextMatKey || (Boolean(normNext) && normalizeAccountingCode(x.rawMaterialId) === normNext))
      );
      if (duplicateExists) {
        feedback.success('این ماده اولیه قبلاً در ردیف دیگری از فرمول ثبت شده است.');
        return;
      }
    }

    const updatedIngredients: ProductFormulaItem[] = activeFormulaData.ingredients.map(x =>
      x.rawMaterialId === originalRawMatId
        ? {
            rawMaterialId: nextMatKey,
            quantity: parsedQty,
            ...(editingBomExcludeWeight ? { excludeFromBatchWeight: true } : {})
          }
        : x
    );

    const updatedFormulas = db.productFormulas.map(f =>
      f.id === activeFormulaData.id
        ? { ...f, productId: selectedProductFormulaKey, ingredients: updatedIngredients }
        : f
    );

    onUpdateDb({ ...db, productFormulas: updatedFormulas });
    handleCancelInlineEditBom();
  };

  const deleteIngredient = async (rawMatId: string) => {
    if (!activeFormulaData) return;
    if (await feedback.confirm({ title: 'حذف ماده مصرفی', message: 'آیا مایل به حذف این ماده مصرفی از فرمول هستید؟', confirmLabel: 'حذف', variant: 'danger' })) {
      const normDel = normalizeAccountingCode(rawMatId);
      const updatedIngredients = activeFormulaData.ingredients.filter(x =>
        x.rawMaterialId !== rawMatId && (!normDel || normalizeAccountingCode(x.rawMaterialId) !== normDel)
      );
      onUpdateDb({
        ...db,
        productFormulas: db.productFormulas.map(f => f.id === activeFormulaData.id ? { ...f, ingredients: updatedIngredients } : f)
      });
    }
  };

  const handleCopyFormulationFromProduct = async (sourceProductId: string) => {
    if (!selectedProductId) return;
    if (!sourceProductId) {
      feedback.warning('لطفاً ابتدا یک کالا به عنوان منبع انتخاب نمایید.');
      return;
    }

    const sourceProduct = products.find(p => p.id === sourceProductId);

    // Strictly search in the active period's formulas
    const currentPeriodSourceFormulas = formulas.filter(f =>
      sourceProduct ? doesFormulaMatchProduct(f.productId, sourceProduct) : f.productId === sourceProductId
    );
    const sourceFormulaObj = currentPeriodSourceFormulas.find(f => f.isActive && f.ingredients.length > 0)
      || currentPeriodSourceFormulas.find(f => f.ingredients.length > 0)
      || currentPeriodSourceFormulas[0];

    if (!sourceFormulaObj || !sourceFormulaObj.ingredients || sourceFormulaObj.ingredients.length === 0) {
      feedback.error('کالای منبع انتخاب‌شده در دوره فعال فاقد فرمولاسیون یا ماده مصرفی می‌باشد.');
      return;
    }

    const sourceName = sourceProduct ? sourceProduct.name : 'کالای منبع';

    if (await feedback.confirm({ title: 'کپی فرمولاسیون', message: `آیا مایل به کپی کردن فرمول ساخت کالا از "${sourceName}" برای کالای جاری (${selectedProductData?.name || ''}) هستید؟ این عملیات جایگزین مواد مصرفی فعلی کالای جاری خواهد شد.`, confirmLabel: 'کپی و جایگزینی', variant: 'primary' })) {
      const activeFormula = activeFormulaData;
      let updatedFormulas = [...db.productFormulas];

      const duplicatedIngredients = sourceFormulaObj.ingredients.map(ing => {
        const resolved = resolveMaterialByKey(ing.rawMaterialId);
        const ent = resolved.item || resolved.wip;
        return {
          ...ing,
          rawMaterialId: ent ? getMaterialFormulaKey(ent) : ing.rawMaterialId
        };
      });

      const duplicatedBatchSpec: ProductFormulaBatchSpec | undefined = sourceFormulaObj.batchSpec
        ? {
            ...sourceFormulaObj.batchSpec,
            ingredients: (sourceFormulaObj.batchSpec.ingredients || []).map(ing => {
              const resolved = resolveMaterialByKey(ing.rawMaterialId);
              const ent = resolved.item || resolved.wip;
              return {
                ...ing,
                rawMaterialId: ent ? getMaterialFormulaKey(ent) : ing.rawMaterialId
              };
            })
          }
        : undefined;

      if (activeFormula) {
        updatedFormulas = updatedFormulas.map(f => 
          f.id === activeFormula.id
            ? {
                ...f,
                productId: selectedProductFormulaKey,
                ingredients: duplicatedIngredients,
                batchSpec: duplicatedBatchSpec ?? f.batchSpec
              }
            : f
        );
      } else {
        updatedFormulas.push({
          id: nextSimpleId(updatedFormulas, 'form'),
          periodId: activePeriodId,
          productId: selectedProductFormulaKey,
          ingredients: duplicatedIngredients,
          batchSpec: duplicatedBatchSpec,
          name: 'فرمول اصلی',
          isActive: true
        });
      }

      onUpdateDb({ ...db, productFormulas: updatedFormulas });
      setCopySourceProductId('');
      setShowCopyFormulaDrawer(false);
      feedback.success('فرمولاسیون با موفقیت کپی و جایگزین گردید.');
    }
  };

  const handleCopyBatchFromProduct = (sourceProductId: string) => {
    if (!selectedProductId) return;
    if (!sourceProductId) {
      setBatchFeedback({ type: 'info', text: 'لطفاً ابتدا یک کالا به عنوان منبع بچ تولید انتخاب نمایید.' });
      return;
    }

    // Cancel any pending debounced batch save so stale state never overwrites the copied batch
    if (batchSpecDebounceRef.current.timer !== null) {
      window.clearTimeout(batchSpecDebounceRef.current.timer);
      batchSpecDebounceRef.current.timer = null;
      batchSpecDebounceRef.current.flush = null;
    }

    const sourceProduct = products.find(p => p.id === sourceProductId);
    const periodMatches = formulas.filter(
      f =>
        (sourceProduct ? doesFormulaMatchProduct(f.productId, sourceProduct) : f.productId === sourceProductId) &&
        f.batchSpec &&
        Array.isArray(f.batchSpec.ingredients) &&
        f.batchSpec.ingredients.length > 0
    );
    const sourceFormulaObj =
      periodMatches.find(f => f.isActive) ||
      periodMatches[0] ||
      db.productFormulas.find(
        f =>
          (sourceProduct ? doesFormulaMatchProduct(f.productId, sourceProduct) : f.productId === sourceProductId) &&
          f.batchSpec &&
          Array.isArray(f.batchSpec.ingredients) &&
          f.batchSpec.ingredients.length > 0
      );

    const sourceBatchSpec = sourceFormulaObj?.batchSpec;
    if (!sourceBatchSpec || !Array.isArray(sourceBatchSpec.ingredients) || sourceBatchSpec.ingredients.length === 0) {
      setBatchFeedback({ type: 'info', text: 'کالای منبع انتخاب‌شده دارای بچ تولید ثبت‌شده نیست.' });
      return;
    }

    const hadExistingBatch =
      batchIngredients.length > 0 ||
      Boolean(activeFormulaData?.batchSpec?.ingredients && activeFormulaData.batchSpec.ingredients.length > 0);

    const duplicatedBatchIngredients: ProductFormulaItem[] = sourceBatchSpec.ingredients
      .map(ing => {
        const resolved = resolveMaterialByKey(ing.rawMaterialId);
        const ent = resolved.item || resolved.wip;
        return {
          rawMaterialId: ent ? getMaterialFormulaKey(ent) : ing.rawMaterialId,
          quantity: Number(ing.quantity) || 0,
          ...(ing.excludeFromBatchWeight ? { excludeFromBatchWeight: true } : {}),
        };
      })
      .filter(ing => ing.rawMaterialId && ing.quantity > 0);

    if (duplicatedBatchIngredients.length === 0) {
      setBatchFeedback({ type: 'info', text: 'مواد اولیه معتبری در بچ تولید کالای منبع یافت نشد.' });
      return;
    }

    const nextOutputWeight: number | '' =
      typeof sourceBatchSpec.outputWeight === 'number' && sourceBatchSpec.outputWeight > 0
        ? sourceBatchSpec.outputWeight
        : '';
    const nextWastagePercent: number | '' =
      typeof sourceBatchSpec.wastagePercent === 'number' && sourceBatchSpec.wastagePercent >= 0
        ? sourceBatchSpec.wastagePercent
        : '';

    // Preserve target product's own target weight if already defined; otherwise copy source's target weight
    const existingTargetWeight =
      typeof batchTargetWeight === 'number' && batchTargetWeight > 0
        ? batchTargetWeight
        : typeof selectedProductData?.weight === 'number' && selectedProductData.weight > 0
        ? selectedProductData.weight
        : undefined;
    const nextTargetWeight: number | '' =
      existingTargetWeight !== undefined
        ? existingTargetWeight
        : typeof sourceBatchSpec.targetWeight === 'number' && sourceBatchSpec.targetWeight > 0
        ? sourceBatchSpec.targetWeight
        : '';

    // Clear existing batch state first (if any), then populate with the copied batch
    setEditingBatchMatId(null);
    setEditingBatchMatQty('');
    setEditingBatchMatSelectedId('');
    setBatchSearchQuery('');
    setBatchIngredients([]);
    setBatchIngredients(duplicatedBatchIngredients);
    setBatchOutputWeight(nextOutputWeight);
    setBatchWastagePercent(nextWastagePercent);
    setBatchTargetWeight(nextTargetWeight);

    const sourceName = sourceProduct ? sourceProduct.name : 'کالای منبع';
    const message = hadExistingBatch
      ? `بچ تولید قبلی پاکسازی و ${toPersianDigits(duplicatedBatchIngredients.length)} قلم ماده اولیه از بچ «${sourceName}» کپی و ذخیره شد.`
      : `${toPersianDigits(duplicatedBatchIngredients.length)} قلم ماده اولیه از بچ «${sourceName}» با موفقیت کپی و ذخیره شد.`;

    persistBatchSpecToFormula(
      duplicatedBatchIngredients,
      nextOutputWeight,
      nextWastagePercent,
      nextTargetWeight,
      message
    );
    setCopyBatchSourceProductId('');
    setShowCopyBatchDrawer(false);
  };

  const handleAddTimelineNode = (e: React.FormEvent) => {
    e.preventDefault();
    if (!timelineProductId || timelineDuration <= 0 || timelineProducedQty <= 0) {
      feedback.warning('لطفاً مشخصات ردیف تولید را کامل و صحیح وارد نمایید.');
      return;
    }

    const segments = db.dailyProductionSegments || [];
    let updated: DailyProductionSegment[];

    const h = Math.floor(timelineDuration / 60);
    const m = timelineDuration % 60;
    const startTimeStr = "00:00";
    const endTimeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

    if (editingSegmentId) {
      updated = segments.map(s => s.id === editingSegmentId ? {
        ...s,
        productId: timelineProductId,
        startTime: startTimeStr,
        endTime: endTimeStr,
        producedQty: timelineProducedQty
      } : s);
    } else {
      updated = [
        ...segments,
        {
          id: nextSimpleId(segments, 'seg'),
          periodId: activePeriodId,
          productId: timelineProductId,
          startTime: startTimeStr,
          endTime: endTimeStr,
          producedQty: timelineProducedQty
        }
      ];
    }

    onUpdateDb({
      ...db,
      dailyProductionSegments: updated
    });

    // Reset input fields
    setTimelineProductId('');
    setTimelineDuration(0);
    setTimelineProducedQty(0);
    setEditingSegmentId(null);
  };

  const deleteTimelineNode = async (id: string) => {
    if (await feedback.confirm({ title: 'حذف بخش زمانی', message: 'آیا مایل به حذف این بخش زمانی از برنامه تولید هستید؟', confirmLabel: 'حذف', variant: 'danger' })) {
      const segments = db.dailyProductionSegments || [];
      onUpdateDb({
        ...db,
        dailyProductionSegments: segments.filter(s => s.id !== id)
      });
    }
  };

  // Automatic & manual COGS catalog sync — locks purchaseCost for non-formula purchased goods & prevents infinite update loops
  const latestDbRef = React.useRef(db);
  latestDbRef.current = db;
  const onUpdateDbRef = React.useRef(onUpdateDb);
  onUpdateDbRef.current = onUpdateDb;
  const lastAutoSyncSignatureRef = React.useRef<string>('');

  const syncCalculatedCogsToCatalog = React.useCallback((showToast?: boolean, isAutoEffect?: boolean) => {
    if (!activePeriodId) return;
    const currentDb = latestDbRef.current;
    let hasDiff = false;
    let periodCount = 0;
    let updatedCount = 0;
    const sigParts: string[] = [`${activePeriodId}|${selectedCogsYear}|${selectedCogsMonth}`];

    const updatedProducts = (currentDb.products || []).map(p => {
      if (p.periodId !== activePeriodId) return p;
      periodCount++;
      const hasFormula = formulas.some(f => doesFormulaMatchProduct(f.productId, p) && f.ingredients.length > 0);
      const supplyType = getProductSupplyType(p, hasFormula);
      const isDirectResale = supplyType === 'resale';
      const usesBasePurchaseCost = isDirectResale || !hasFormula;
      const calcEntry = fullCalculatedCOGSMap[p.id];
      const currentCogs = Number.isFinite(Number(p.cogsPrice)) ? Math.round(Number(p.cogsPrice)) : 0;
      const nextCogs = calcEntry !== undefined && Number.isFinite(calcEntry.totalCOGSPrice)
        ? Math.round(calcEntry.totalCOGSPrice)
        : currentCogs;

      const hasStoredPurchaseCost =
        p.purchaseCost !== undefined &&
        p.purchaseCost !== null &&
        Number.isFinite(Number(p.purchaseCost));
      const hasLiveLinkedItem = Boolean(isDirectResale && p.linkedItemId && rawItemById[p.linkedItemId]);
      const nextPurchaseCost = usesBasePurchaseCost
        ? (hasLiveLinkedItem
            ? getPurchasedBaseCost(p)
            : (hasStoredPurchaseCost ? Math.max(0, Math.round(Number(p.purchaseCost))) : getPurchasedBaseCost(p)))
        : undefined;

      sigParts.push(`${p.id}:${nextCogs}:${usesBasePurchaseCost ? nextPurchaseCost : '-'}`);

      const cogsChanged = p.cogsPrice !== nextCogs;
      const saleChanged = Boolean(p.isWip) && p.salePrice !== nextCogs;
      const purchaseCostChanged =
        usesBasePurchaseCost &&
        (!hasStoredPurchaseCost || Number(p.purchaseCost) !== nextPurchaseCost);

      if (cogsChanged || saleChanged || purchaseCostChanged) {
        hasDiff = true;
        updatedCount++;
        return {
          ...p,
          ...(usesBasePurchaseCost ? { purchaseCost: nextPurchaseCost } : {}),
          cogsPrice: nextCogs,
          ...(p.isWip ? { salePrice: nextCogs } : {})
        };
      }
      return p;
    });

    const signature = sigParts.join(';');
    if (isAutoEffect && signature === lastAutoSyncSignatureRef.current) {
      return;
    }

    if (hasDiff) {
      lastAutoSyncSignatureRef.current = signature;
      onUpdateDbRef.current({ ...currentDb, products: updatedProducts });
    } else if (isAutoEffect) {
      lastAutoSyncSignatureRef.current = signature;
    }

    if (showToast) {
      const now = new Date();
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
      setRecalcFeedback({ total: periodCount, updated: updatedCount, time: timeStr });
    }
  }, [activePeriodId, selectedCogsYear, selectedCogsMonth, formulas, fullCalculatedCOGSMap, getPurchasedBaseCost, getProductSupplyType, rawItemById]);

  // Push Calculated COGS Price to master Product catalog
  const applyCogsPricesToProductCatalog = () => {
    lastAutoSyncSignatureRef.current = '';
    syncCalculatedCogsToCatalog(true, false);
  };

  // Explicit user-triggered recalculation button handler
  const handleRecalculateCogs = () => {
    lastAutoSyncSignatureRef.current = '';
    setRecalcTrigger(prev => prev + 1);
    syncCalculatedCogsToCatalog(true, false);
  };

  const handleSavePurchaseCost = () => {
    if (!selectedProductId) return;
    const parsed = parseFloat(toEnglishDigits(tempPurchaseCost).replace(/,/g, ''));
    const nextBaseCost = isNaN(parsed) || parsed < 0 ? 0 : Math.round(parsed);
    const updatedProducts = db.products.map(p =>
      p.id === selectedProductId
        ? { ...p, purchaseCost: nextBaseCost }
        : p
    );
    lastAutoSyncSignatureRef.current = '';
    onUpdateDbRef.current({ ...db, products: updatedProducts });
    setIsEditingPurchaseCost(false);
    setRecalcTrigger(prev => prev + 1);
  };

  const handleSetProductSupplyType = (productId: string, nextType: ProductSupplyType) => {
    const nextPurchased = isPurchasedSupplyType(nextType);
    const updatedProducts = db.products.map(p =>
      p.id === productId
        ? {
            ...p,
            productSupplyType: nextType,
            isPurchased: nextPurchased,
            ...(nextType !== 'resale' ? { linkedItemId: undefined } : {}),
          }
        : p
    );
    lastAutoSyncSignatureRef.current = '';
    onUpdateDbRef.current({ ...db, products: updatedProducts });
    setRecalcTrigger(prev => prev + 1);
  };

  const handleLinkResaleCatalogItem = (productId: string, itemId: string) => {
    const picked = itemId ? rawItemById[itemId] : undefined;
    const nextPurchaseCost = picked && Number(picked.price) > 0 ? Math.round(Number(picked.price)) : undefined;
    const updatedProducts = db.products.map(p =>
      p.id === productId
        ? {
            ...p,
            linkedItemId: itemId || undefined,
            ...(nextPurchaseCost !== undefined ? { purchaseCost: nextPurchaseCost } : {}),
          }
        : p
    );
    lastAutoSyncSignatureRef.current = '';
    onUpdateDbRef.current({ ...db, products: updatedProducts });
    setRecalcTrigger(prev => prev + 1);
  };

  React.useEffect(() => {
    setIsEditingPurchaseCost(false);
    setTempPurchaseCost('');
  }, [selectedProductId]);

  React.useEffect(() => {
    syncCalculatedCogsToCatalog(false, true);
  }, [syncCalculatedCogsToCatalog]);


  // ==========================================
  // TAB 2: UNIT CONVERSION MANAGEMENT
  // ==========================================
  const [convSearch, setConvSearch] = useState('');
  const [newConvMatId, setNewConvMatId] = useState('');
  const [newConvPUnit, setNewConvPUnit] = useState('بسته');
  const [newConvCUnit, setNewConvCUnit] = useState('عدد');
  const [newConvFactor, setNewConvFactor] = useState(12);
  const [editingConvId, setEditingConvId] = useState<string | null>(null);

  const searchedConversions = useMemo(() => {
    // Only show number-based conversions to keep user interface clean and avoid showing automatic kg conversions
    const filteredConvs = conversions.filter(c => {
      const r = rawItemMap[c.rawMaterialId];
      return r && r.unit === 'عددی';
    });
    if (!convSearch) return filteredConvs;
    return filteredConvs.filter(c => {
      const r = rawItemMap[c.rawMaterialId];
      return r ? matchPersianString(r.name, convSearch) || matchPersianString(r.code, convSearch) : false;
    });
  }, [conversions, convSearch, rawItemMap]);

  const handleAddConversion = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newConvMatId) {
      feedback.warning('لطفا ابتدا کالا/مواد خام ورودی را انتخاب فرمایید.');
      return;
    }

    if (editingConvId) {
      onUpdateDb({
        ...db,
        unitConversions: db.unitConversions.map(c =>
          c.id === editingConvId
            ? {
                ...c,
                rawMaterialId: newConvMatId,
                purchaseUnit: newConvPUnit,
                consumptionUnit: newConvCUnit,
                factor: newConvFactor
              }
            : c
        )
      });
      setNewConvMatId('');
      setEditingConvId(null);
    } else {
      if (conversions.some(c => c.rawMaterialId === newConvMatId)) {
        feedback.info('ضریب تبدیل واحد برای این ماده خام قبلاً تعریف شده است.');
        return;
      }

      onUpdateDb({
        ...db,
        unitConversions: [...db.unitConversions, {
          id: nextSimpleId(db.unitConversions, 'conv'),
          periodId: activePeriodId,
          rawMaterialId: newConvMatId,
          purchaseUnit: newConvPUnit,
          consumptionUnit: newConvCUnit,
          factor: newConvFactor
        }]
      });
      setNewConvMatId('');
    }
  };

  const startEditConversion = (conv: any) => {
    setEditingConvId(conv.id);
    setNewConvMatId(conv.rawMaterialId);
    setNewConvPUnit(conv.purchaseUnit);
    setNewConvCUnit(conv.consumptionUnit);
    setNewConvFactor(conv.factor);
  };

  const cancelEditConversion = () => {
    setEditingConvId(null);
    setNewConvMatId('');
    setNewConvPUnit('بسته');
    setNewConvCUnit('عدد');
    setNewConvFactor(12);
  };

  const deleteConversion = async (id: string) => {
    if (await feedback.confirm({ title: 'حذف ضریب تبدیل', message: 'آیا مایل به حذف این ضریب تبدیل واحد هستید؟', confirmLabel: 'حذف', variant: 'danger' })) {
      onUpdateDb({
        ...db,
        unitConversions: db.unitConversions.filter(c => c.id !== id)
      });
      if (editingConvId === id) {
        cancelEditConversion();
      }
    }
  };

  const exportConversionsCSV = () => {
    const headers = ['کد ماده اولیه', 'نام کالا', 'واحد خرید', 'واحد فرمول مصرفی', 'ضریب تبدیل'];
    const rows = conversions.map(c => {
      const r = rawItemMap[c.rawMaterialId];
      return [r?.accountId || r?.code || '', r?.name || '', c.purchaseUnit, c.consumptionUnit, c.factor];
    });
    downloadCSV('Gatan_Unit_Conversions', headers, rows);
  };

  const handleImportConversionsCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const buffer = event.target?.result as ArrayBuffer;
        if (!buffer) {
          feedback.error('فایل یا خوانده نشد یا فاقد داده است.');
          return;
        }

        const text = decodeFileBuffer(buffer);
        const rows = parseCSVText(text);
        if (rows.length <= 1) {
          feedback.error('داده‌های ضریب تبدیل معتبری یافت نشد.');
          return;
        }

        const rawItemByAccountId: Record<string, Item> = {};
        const rawItemByCode: Record<string, Item> = {};
        const rawItemByName: Record<string, Item> = {};
        rawItems.forEach(item => {
          if (item.accountId) {
            rawItemByAccountId[item.accountId.trim().toLowerCase()] = item;
          }
          rawItemByCode[item.code.trim().toLowerCase()] = item;
          rawItemByName[item.name.trim().toLowerCase()] = item;
        });

        const newConversions = [...db.unitConversions];
        let loadedRowsCount = 0;
        let skippedRowsCount = 0;

        for (let i = 1; i < rows.length; i++) {
          const row = rows[i];
          if (row.length < 5) {
            skippedRowsCount++;
            continue;
          }

          const matCode = row[0].trim();
          const matName = row[1].trim();
          const pUnit = row[2].trim();
          const cUnit = row[3].trim();
          const factorVal = parseNumber(row[4]);

          if (factorVal <= 0) {
            skippedRowsCount++;
            continue;
          }

          let matchedRaw = rawItemByAccountId[matCode.toLowerCase()];
          if (!matchedRaw) {
            matchedRaw = rawItemByCode[matCode.toLowerCase()];
          }
          if (!matchedRaw) {
            matchedRaw = rawItemByName[matName.toLowerCase()];
          }
          if (!matchedRaw) {
            matchedRaw = rawItemByName[matCode.toLowerCase()];
          }

          if (matchedRaw) {
            const idx = newConversions.findIndex(c => c.periodId === activePeriodId && c.rawMaterialId === matchedRaw.id);
            if (idx >= 0) {
              newConversions.splice(idx, 1);
            }
            newConversions.push({
              id: nextSimpleId(newConversions, 'conv'),
              periodId: activePeriodId,
              rawMaterialId: matchedRaw.id,
              purchaseUnit: pUnit || 'کیلویی',
              consumptionUnit: cUnit || 'گرم',
              factor: factorVal
            });
            loadedRowsCount++;
          } else {
            skippedRowsCount++;
          }
        }

        if (loadedRowsCount === 0) {
          feedback.warning('هیچ سطری از ضریب تبدیل با شناسه یا نام کالا در دیتابیس تطابق نداشت. لطفاً کدهای کالا را کنترل بفرمایید.');
          return;
        }

        onUpdateDb({
          ...db,
          unitConversions: newConversions
        });

        feedback.error(`عملیات با موفقیت پایان یافت!\nتعداد ${loadedRowsCount} ضریب تبدیل واحد ثبت شد.\nتعداد ${skippedRowsCount} رکورد نامعتبر یا نادیده گرفته شد.`);
        e.target.value = '';
      } catch (err: any) {
        console.error(err);
        feedback.error(`خطا در پردازش فایل: ${err.message || err}`);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const exportTimelineCSV = async () => {
    const headers = ['کد محصول', 'نام محصول', 'مدت زمان تولید (دقیقه)', 'تعداد یا وزن تولید'];
    const rows = periodSegments.map(seg => {
      const p = productMap[seg.productId];
      const start = parseTimeToMinutes(seg.startTime);
      const end = parseTimeToMinutes(seg.endTime);
      const minutes = Math.max(0, end - start);
      return [p?.accountId || p?.code || '', p?.name || '', minutes, seg.producedQty];
    });
    
    if (rows.length === 0) {
      if (await feedback.confirm({ title: 'دانلود قالب خالی', message: 'شما هنوز هیچ رکورد تولیدی ثبت نکرده‌اید. مایل به دانلود قالب خالی هستید؟', confirmLabel: 'دانلود قالب', variant: 'primary' })) {
        const sampleRows = [
          ['P-101', 'کلوچه کنجدی مینی', '45', '150'],
          ['P-102', 'بیسکوئیت رژیمی جو', '60', '80']
        ];
        downloadCSV('Gatan_Production_Timeline_Template', headers, sampleRows);
      }
    } else {
      downloadCSV('Gatan_Production_Timeline', headers, rows);
    }
  };

  const handleImportTimelineCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const buffer = event.target?.result as ArrayBuffer;
        if (!buffer) {
          feedback.error('فایل خالی یا فاقد داده است.');
          return;
        }

        const text = decodeFileBuffer(buffer);
        const rows = parseCSVText(text);
        if (rows.length <= 1) {
          feedback.error('داده‌ای در فایل یافت نشد.');
          return;
        }

        const productByAccountId: Record<string, Product> = {};
        const productByCode: Record<string, Product> = {};
        const productByName: Record<string, Product> = {};
        products.forEach(p => {
          if (p.accountId) {
            productByAccountId[p.accountId.trim().toLowerCase()] = p;
          }
          productByCode[p.code.trim().toLowerCase()] = p;
          productByName[p.name.trim().toLowerCase()] = p;
        });

        const segments = db.dailyProductionSegments || [];
        const otherSegments = segments.filter(s => s.periodId !== activePeriodId);
        const importedSegments: DailyProductionSegment[] = [];

        let loadedRowsCount = 0;
        let skippedRowsCount = 0;

        for (let i = 1; i < rows.length; i++) {
          const row = rows[i];
          if (row.length < 4) {
            skippedRowsCount++;
            continue;
          }

          const prodCode = row[0].trim();
          const prodName = row[1].trim();
          const durationVal = parseNumber(row[2]);
          const producedQtyVal = parseNumber(row[3]);

          if (durationVal <= 0 || producedQtyVal <= 0) {
            skippedRowsCount++;
            continue;
          }

          let matchedProduct = productByAccountId[prodCode.toLowerCase()];
          if (!matchedProduct) {
            matchedProduct = productByCode[prodCode.toLowerCase()];
          }
          if (!matchedProduct) {
            matchedProduct = productByName[prodName.toLowerCase()];
          }
          if (!matchedProduct) {
            matchedProduct = productByName[prodCode.toLowerCase()];
          }

          if (matchedProduct) {
            const h = Math.floor(durationVal / 60);
            const m = durationVal % 60;
            const startTimeStr = "00:00";
            const endTimeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

            importedSegments.push({
              id: nextSimpleId([...otherSegments, ...importedSegments], 'seg'),
              periodId: activePeriodId,
              productId: matchedProduct.id,
              startTime: startTimeStr,
              endTime: endTimeStr,
              producedQty: producedQtyVal
            });
            loadedRowsCount++;
          } else {
            skippedRowsCount++;
          }
        }

        if (loadedRowsCount === 0) {
          feedback.warning('هیچ رکوردی با کد یا نام محصول معتبر تطبیق نداشت. لطفاً کد محصولات را کنترل کنید.');
          return;
        }

        onUpdateDb({
          ...db,
          dailyProductionSegments: [...otherSegments, ...importedSegments]
        });

        feedback.success(`عملیات بارگذاری تولید زمان‌محور پایان یافت!\nتعداد ${loadedRowsCount} رکورد با موفقیت وارد گردید.\nتعداد ${skippedRowsCount} سطر نادیده گرفته شد.`);
        e.target.value = '';
      } catch (err: any) {
        console.error(err);
        feedback.error(`خطا در گشایش فایل: ${err.message || err}`);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const exportFormulasCSV = async () => {
    const headers = ['کد حسابداری محصول', 'نام محصول', 'کد معین ماده اولیه', 'نام ماده اولیه', 'حجم مصرفی در فرمول پخت'];
    const rows: any[][] = [];
    formulas.forEach(f => {
      const p = resolveProductByFormulaKey(f.productId);
      const prodCodeOut = p ? getProductFormulaKey(p) : f.productId;
      const prodNameOut = p ? p.name : 'محصول حذف‌شده';
      f.ingredients.forEach(ing => {
        const resolved = resolveMaterialByKey(ing.rawMaterialId);
        const item = resolved.item || resolved.wip;
        rows.push([
          prodCodeOut || '',
          prodNameOut,
          item ? getMaterialFormulaKey(item) : ing.rawMaterialId,
          item?.name || 'ماده اولیه حذف‌شده',
          ing.quantity
        ]);
      });
    });

    if (rows.length === 0) {
      if (await feedback.confirm({ title: 'دانلود الگوی خام', message: 'هیچ فرمول ساخت فعالی در این دوره به ثبت نرسیده است. آیا مایل به بارگیری الگوی خام شیت فرمولاسیون هستید؟', confirmLabel: 'دانلود الگو', variant: 'primary' })) {
        const sampleRows = [
          ['201001', 'کلوچه کنجدی مینی', '102001', 'آرد مرغوب غلات', '120'],
          ['201001', 'کلوچه کنجدی مینی', '102002', 'روغن مارگارین قنادی', '40'],
          ['201002', 'بیسکوئیت رژیمی جو', '102001', 'آرد مرغوب غلات', '90'],
          ['201002', 'بیسکوئیت رژیمی جو', '102003', 'سبوس خام جو دوسر', '60']
        ];
        downloadCSV('Gatan_Formulas_Template', headers, sampleRows);
      }
    } else {
      downloadCSV('Gatan_Formulas_Active_Period', headers, rows);
    }
  };

  const handleImportFormulasCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const buffer = event.target?.result as ArrayBuffer;
        if (!buffer) {
          feedback.error('فایل یا خوانده نشد یا فاقد داده است.');
          return;
        }

        const text = decodeFileBuffer(buffer);
        const rows = parseCSVText(text);
        if (rows.length <= 1) {
          feedback.error('داده‌های فرمول معتبری یافت نشد.');
          return;
        }

        const prodFormMap: Record<string, ProductFormulaItem[]> = {};

        // Build mapping registers
        const productByAccountId: Record<string, Product> = {};
        const productByCode: Record<string, Product> = {};
        const productByName: Record<string, Product> = {};
        products.forEach(p => {
          if (p.accountId) {
            productByAccountId[normalizeAccountingCode(p.accountId).toLowerCase()] = p;
          }
          if (p.code) {
            productByCode[normalizeAccountingCode(p.code).toLowerCase()] = p;
          }
          productByName[p.name.trim().toLowerCase()] = p;
        });

        const matByAccountId: Record<string, Item | Product> = {};
        const matByCode: Record<string, Item | Product> = {};
        const matByName: Record<string, Item | Product> = {};
        rawItems.forEach(item => {
          if (item.accountId) {
            matByAccountId[normalizeAccountingCode(item.accountId).toLowerCase()] = item;
          }
          if (item.code) {
            matByCode[normalizeAccountingCode(item.code).toLowerCase()] = item;
          }
          matByName[item.name.trim().toLowerCase()] = item;
        });
        products.filter(p => p.isWip).forEach(wip => {
          if (wip.accountId && !matByAccountId[normalizeAccountingCode(wip.accountId).toLowerCase()]) {
            matByAccountId[normalizeAccountingCode(wip.accountId).toLowerCase()] = wip;
          }
          if (wip.code && !matByCode[normalizeAccountingCode(wip.code).toLowerCase()]) {
            matByCode[normalizeAccountingCode(wip.code).toLowerCase()] = wip;
          }
          if (!matByName[wip.name.trim().toLowerCase()]) {
            matByName[wip.name.trim().toLowerCase()] = wip;
          }
        });

        let loadedRowsCount = 0;
        let skippedRowsCount = 0;

        for (let i = 1; i < rows.length; i++) {
          const row = rows[i];
          if (row.length < 5) {
            skippedRowsCount++;
            continue;
          }

          const prodCodeRaw = normalizeAccountingCode(row[0]);
          const prodName = row[1].trim();
          const matCodeRaw = normalizeAccountingCode(row[2]);
          const matName = row[3].trim();
          const qtyVal = parseNumber(row[4]);

          if (qtyVal <= 0) {
            skippedRowsCount++;
            continue;
          }

          let matchedProduct = productByAccountId[prodCodeRaw.toLowerCase()];
          if (!matchedProduct) {
            matchedProduct = productByCode[prodCodeRaw.toLowerCase()];
          }
          if (!matchedProduct) {
            matchedProduct = productByName[prodName.toLowerCase()];
          }
          if (!matchedProduct) {
            matchedProduct = productByName[prodCodeRaw.toLowerCase()];
          }

          let matchedMat = matByAccountId[matCodeRaw.toLowerCase()];
          if (!matchedMat) {
            matchedMat = matByCode[matCodeRaw.toLowerCase()];
          }
          if (!matchedMat) {
            matchedMat = matByName[matName.toLowerCase()];
          }
          if (!matchedMat) {
            matchedMat = matByName[matCodeRaw.toLowerCase()];
          }

          const prodKey = matchedProduct ? getProductFormulaKey(matchedProduct) : prodCodeRaw;
          const matKey = matchedMat ? getMaterialFormulaKey(matchedMat) : matCodeRaw;

          if (prodKey && matKey) {
            if (!prodFormMap[prodKey]) {
              prodFormMap[prodKey] = [];
            }
            const existingIdx = prodFormMap[prodKey].findIndex(ing => normalizeAccountingCode(ing.rawMaterialId) === normalizeAccountingCode(matKey));
            if (existingIdx >= 0) {
              prodFormMap[prodKey][existingIdx].quantity = qtyVal;
            } else {
              prodFormMap[prodKey].push({
                rawMaterialId: matKey,
                quantity: qtyVal
              });
            }
            loadedRowsCount++;
          } else {
            skippedRowsCount++;
          }
        }

        if (loadedRowsCount === 0) {
          feedback.warning('هیچ سطری از فرمول با شناسه کالاها یا محصولات موجود در دیتابیس تطابق نداشت. لطفاً کدهای حسابداری کالا و فرآورده را کنترل بفرمایید.');
          return;
        }

        const otherPeriodFormulas = db.productFormulas.filter(f => f.periodId !== activePeriodId);
        const nextImpFormId = createSimpleIdGenerator(otherPeriodFormulas, 'form');
        const importedPeriodFormulas: ProductFormula[] = Object.keys(prodFormMap).map((prodKey) => ({
          id: nextImpFormId(),
          periodId: activePeriodId,
          productId: prodKey,
          ingredients: prodFormMap[prodKey]
        }));

        onUpdateDb({
          ...db,
          productFormulas: [...otherPeriodFormulas, ...importedPeriodFormulas]
        });

        feedback.error(`عملیات با موفقیت پایان یافت!\nتعداد ${loadedRowsCount} متریال به فرمول ساخت محصولات فعال این دوره تخصیص یافت.\nتعداد ${skippedRowsCount} رکورد نامعتبر یا نادیده گرفته شد.`);
        e.target.value = '';
      } catch (err: any) {
        console.error(err);
        feedback.error(`خطا در گشایش دیتای فایل: ${err.message || err}`);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // Inline Modifier Action for raw material catalog (including COGS calibration)
  const handleSaveInlineItemEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItemInline) return;

    const sanitizedFactor =
      Number.isFinite(Number(editingItemInline.recipeConsumptionFactor)) &&
      Number(editingItemInline.recipeConsumptionFactor) > 0
        ? Number(editingItemInline.recipeConsumptionFactor)
        : calculateAutoRecipeConsumptionFactor(
            editingItemInline.unit,
            editingItemInline.recipeConsumptionUnit || inferDefaultRecipeUnit(editingItemInline.unit)
          );
    const sanitizedWaste =
      Number.isFinite(Number(editingItemInline.standardWastePercent)) &&
      Number(editingItemInline.standardWastePercent) >= 0
        ? Math.min(95, Number(editingItemInline.standardWastePercent))
        : 0;

    const updatedItem: Item = {
      ...editingItemInline,
      recipeConsumptionUnit: editingItemInline.recipeConsumptionUnit || inferDefaultRecipeUnit(editingItemInline.unit),
      recipeConsumptionFactor: sanitizedFactor,
      standardWastePercent: sanitizedWaste,
    };

    onUpdateDb({
      ...db,
      items: db.items.map(i => (i.id === updatedItem.id ? updatedItem : i)),
    });
    setEditingItemInline(null);
    feedback.success('اطلاعات و کالیبراسیون ماده اولیه با موفقیت اصلاح شد و محاسبات بهای تولید به‌روزرسانی گردید.');
  };

  // Memoized departmental monthly direct labor wages (for selected month)
  const departmentDirectLaborPayroll = useMemo(() => {
    const map: Record<string, number> = {};
    departments.forEach(dept => {
      map[dept.id] = 0;
    });
    const validDeptIdSet = new Set<string>(departments.filter(d => !isSharedDeptId(d.id)).map(d => String(d.id)));
    payrollItems.forEach(payItem => {
      const split = partitionPayrollByShareAllocations({
        allocations: allocationLookupByEmpCode.getAll(payItem.employeeCode),
        totalWage: getPayrollItemTotalCost(payItem),
        empHours: 0,
        validDepartmentIds: validDeptIdSet,
        isSharedDeptId,
        resolveCanonicalCategoryId,
      });
      split.directShares.forEach(share => {
        map[share.departmentId] = (map[share.departmentId] || 0) + share.wage;
      });
      if (split.sharedWage > 0) {
        map[sharedCanonicalCatId] = (map[sharedCanonicalCatId] || 0) + split.sharedWage;
      }
    });
    return map;
  }, [payrollItems, departments, allocationLookupByEmpCode, isSharedDeptId, resolveCanonicalCategoryId, sharedCanonicalCatId]);


  const downloadSampleFormulasExcel = () => {
    downloadTemplateExcel(
      ['کد محصول', 'نام محصول', 'کد ماده اولیه', 'نام ماده اولیه', 'مقدار مصرف', 'واحد'],
      [
        { 'کد محصول': '1001', 'نام محصول': 'نان باگت فرانسوی', 'کد ماده اولیه': 'M-101', 'نام ماده اولیه': 'آرد نانوایی', 'مقدار مصرف': 0.35, 'واحد': 'کیلوگرم' },
      ],
      'فرمولاسیون',
      'نمونه_فرمولاسیون_محصولات'
    );
  };

  const downloadSampleConversionsExcel = () => {
    downloadTemplateExcel(
      ['نام ماده اولیه', 'واحد خرید', 'واحد مصرف', 'ضریب تبدیل'],
      [
        { 'نام ماده اولیه': 'آرد نانوایی', 'واحد خرید': 'کیسه', 'واحد مصرف': 'کیلوگرم', 'ضریب تبدیل': 40 },
      ],
      'ضرایب تبدیل',
      'نمونه_ضرایب_تبدیل'
    );
  };

  const downloadSampleTimelineExcel = () => {
    downloadTemplateExcel(
      ['تاریخ شروع', 'تاریخ پایان', 'عنوان بازه'],
      [
        { 'تاریخ شروع': '1404/01/01', 'تاریخ پایان': '1404/01/31', 'عنوان بازه': 'بازه اول فروردین' },
      ],
      'تولید زمان‌محور',
      'نمونه_تولید_زمان_محور'
    );
  };

  const downloadSampleWipExcel = () => {
    downloadTemplateExcel(
      ['کد محصول', 'نام نیمه‌ساخته', 'واحد', 'مقدار تولید'],
      [
        { 'کد محصول': 'WIP-101', 'نام نیمه‌ساخته': 'خمیر پایه شیرینی', 'واحد': 'کیلوگرم', 'مقدار تولید': 10 },
      ],
      'WIP',
      'نمونه_نیمه_ساخته_WIP'
    );
  };

  return (
    <div className="space-y-6 animate-fadeIn pb-12 text-right font-sans selection:bg-rose-500 selection:text-white" dir="rtl">
      {!embeddedReportMode && (
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <ModuleHeader
          icon={<Calculator className="w-5 h-5" />}
          title={`کنترل و محاسبات بهای تمام شده کارگاهی (COGS) — ${PERSIAN_MONTHS[selectedCogsMonth - 1]} ${toPersianDigits(selectedCogsYear)}`}
          subtitle="فرآوری آنلاین مواد مصرفی (BOM)، حقوق مستقیم دپارتمانی، سهم حقوق مشترک و سربار تولید بر مبنای دوره فعال (گزارش‌های سود و زیان و مقایسه عملکرد در بخش گزارشات فروش یکپارچه شده‌اند)"
          periodName={activePeriodObj?.name}
          recordCount={globalCOGSStats.formulatedCount}
          recordLabel="فرمول فعال"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <ErpButton
                variant="primary"
                size="sm"
                icon={<Layers className="w-3.5 h-3.5" />}
                onClick={() => setShowWorkshopModal(true)}
                title="ورود سریع فرم کارگاهی، فرمولاسیون چندمرحله‌ای، افت پخت و کپی از فرمول دیگر"
              >
                ورود سریع فرم کارگاهی
              </ErpButton>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Printer className="w-3.5 h-3.5" />}
                onClick={() => setShowBlankFormModal(true)}
                title="پیش‌نمایش و چاپ فرم ساده کارگاهی فرمولاسیون (قطع A4)"
              >
                فرم خام فرمولاسیون (چاپ)
              </ErpButton>
              <ErpButton variant="secondary" size="sm" icon={<Copy className="w-3.5 h-3.5" />} onClick={() => setShowCopyModal(true)}>
                {ERP_BUTTON_LABELS.copyFromPeriod}
              </ErpButton>
            </div>
          }
        />

        <ModulePrimaryTabs
          activeTab={activeTab}
          onChange={(id) => setActiveTab(id as typeof activeTab)}
          tabs={[
            { id: 'formulas', label: 'فرمولاسیون و بهای تمام‌شده', icon: <Calculator className="h-4 w-4" />, count: formulas.length },
            { id: 'timeline', label: 'تولید و تسهیم زمان‌محور', icon: <Clock className="h-4 w-4" />, count: periodSegments.length },
            { id: 'conversions', label: 'ضریب تبدیل واحدها', icon: <ArrowLeftRight className="h-4 w-4" />, count: conversions.length },
            { id: 'pricing', label: 'شبیه‌ساز قیمت‌گذاری', icon: <TrendingUp className="h-4 w-4" /> },
            { id: 'wip', label: 'کالای در جریان ساخت (WIP)', icon: <Layers className="h-4 w-4" />, count: products.filter(p => p.isWip).length },
            { id: 'monthly_close', label: 'بهای برآوردی و بستن ماه', icon: <Scale className="h-4 w-4" /> }
          ]}
        />
      </div>
      )}

      {/* Main Content Card */}
      {activeTab === 'monthly_close' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl sm:rounded-3xl shadow-sm p-4 sm:p-6">
          <MonthlyCogsCloseoutPanel
            db={db}
            activeBranchId={activeBranchId || 'main'}
            activePeriodId={activePeriodId}
            canApprove={canApproveAccountingVouchers(db.currentUser)}
          />
        </div>
      ) : (
      <div className="bg-slate-900 border border-slate-800 text-slate-100 rounded-2xl sm:rounded-3xl shadow-xl p-3.5 sm:p-6 space-y-5 font-sans text-right" dir="rtl">
        <KpiStrip
          items={[
            { label: `سربار تولید (${PERSIAN_MONTHS[selectedCogsMonth - 1]})`, value: formatWithCommas(Math.round(globalCOGSStats.totalOverheadCost)), sublabel: 'ریال', tone: 'info' },
            { label: `حقوق و دستمزد (${PERSIAN_MONTHS[selectedCogsMonth - 1]})`, value: formatWithCommas(Math.round(globalCOGSStats.totalPayrollCost)), sublabel: 'ریال', tone: 'default' },
            { label: 'فرآورده فرموله‌شده', value: `${toPersianDigits(globalCOGSStats.formulatedCount)} / ${toPersianDigits(products.length)}`, sublabel: 'کالاهای دارای فرمول', tone: 'warning' },
            { label: 'میانگین سود ناخالص', value: `${toPersianDigits(globalCOGSStats.averageMargin.toFixed(1))}%`, sublabel: 'حاشیه سود دوره', tone: 'success' },
          ]}
        />

        {cogsCalculationWarnings.wipCycles.length > 0 && (
          <div className="rounded-xl border border-red-500/40 bg-red-950/40 px-4 py-3 text-xs text-red-200 space-y-1">
            <div className="flex items-center gap-2 font-black text-red-300">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>هشدار حلقه ارجاعی در کالاهای نیمه‌ساخته (WIP)</span>
            </div>
            {cogsCalculationWarnings.wipCycles.map((cw, idx) => (
              <div key={idx} className="pr-6 text-[11px] leading-relaxed">
                {cw.message}
              </div>
            ))}
          </div>
        )}

        {(cogsCalculationWarnings.deptWeightFallbacks.length > 0 || cogsCalculationWarnings.globalWeightFallbackProducts.length > 0) && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-950/35 px-4 py-3 text-xs text-amber-100 space-y-1.5">
            <div className="flex items-center gap-2 font-black text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>سوییچ خودکار تسهیم وزنی به تسهیم بر اساس مبلغ فروش (به‌دلیل نداشتن وزن محصول)</span>
            </div>
            {cogsCalculationWarnings.deptWeightFallbacks.map(df => (
              <div key={df.deptId} className="pr-6 text-[11px] leading-relaxed">
                دپارتمان <strong>{df.deptName}</strong>: {toPersianDigits(df.products.length)} محصول فروخته‌شده بدون وزن ({df.products.slice(0, 5).map(p => p.name).join('، ')}{df.products.length > 5 ? ' و ...' : ''}).
              </div>
            ))}
            {cogsCalculationWarnings.globalWeightFallbackProducts.length > 0 && (
              <div className="pr-6 text-[11px] text-amber-200/90 leading-relaxed">
                سربار و دستمزد مشترک کل: به‌علت نبود وزن در {toPersianDigits(cogsCalculationWarnings.globalWeightFallbackProducts.length)} محصول فروخته‌شده ({cogsCalculationWarnings.globalWeightFallbackProducts.slice(0, 5).map(p => p.name).join('، ')}{cogsCalculationWarnings.globalWeightFallbackProducts.length > 5 ? ' و ...' : ''}) بر اساس مبلغ فروش تسهیم شد.
              </div>
            )}
          </div>
        )}

      {/* 0. 12-MONTH COGS SELECTOR HEADER (Positioned directly above the Cost & Payroll Allocation Table button) */}
      <div className="bg-slate-950 border border-slate-800 rounded-3xl p-5 shadow-xl space-y-4 mb-4" dir="rtl">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-rose-500/10 text-rose-500 rounded-2xl shrink-0">
              <Calendar className="h-5 w-5" />
            </div>
            <div className="space-y-0.5 text-right">
              <h4 className="text-sm font-black text-white flex items-center gap-2 flex-wrap">
                <span>انتخاب ماه جهت محاسبه و تحلیل قیمت تمام شده (COGS):</span>
                <span className="text-rose-400 font-extrabold">{PERSIAN_MONTHS[selectedCogsMonth - 1]} {toPersianDigits(selectedCogsYear)}</span>
              </h4>
              <p className="text-[10.5px] text-slate-400">
                با انتخاب هر ماه، تسهیم هزینه‌ها، حقوق مستقیم و مشترک و محاسبات بهای تمام‌شده به‌صورت خودکار بر اساس داده‌های همان ماه انجام و در سیستم اعمال می‌شود
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
            <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 rounded-2xl px-3.5 py-1.5 shadow-inner" title="سال مالی بر اساس دوره فعال در مدیریت دوره‌های زمانی و مالی تعیین شده است">
              <span className="text-[10.5px] text-slate-400 font-bold">سال مالی دوره:</span>
              <span className="text-xs font-black text-rose-400 font-mono">
                {toPersianDigits(selectedCogsYear)}
              </span>
              <span className="text-[9.5px] px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-bold">
                متصل به دوره
              </span>
            </div>
          </div>
        </div>

        {/* 12 Months Selection Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-12 gap-2">
          {PERSIAN_MONTHS.map((mName, idx) => {
            const monthNum = idx + 1;
            const isSelected = selectedCogsMonth === monthNum;
            const mStats = monthlyCogsReadinessStats[monthNum] || {
              salesCount: 0,
              netSales: 0,
              payrollCount: 0,
              payrollCost: 0,
              hasOverhead: false,
              overheadNet: 0
            };
            const isReadyAll = mStats.salesCount > 0 && mStats.payrollCount > 0 && mStats.hasOverhead;
            const hasAnyData = mStats.salesCount > 0 || mStats.payrollCount > 0 || mStats.hasOverhead;

            return (
              <button
                key={monthNum}
                type="button"
                onClick={() => setSelectedCogsMonth(monthNum)}
                className={`p-2.5 rounded-2xl border transition-all text-right flex flex-col justify-between gap-1.5 cursor-pointer relative ${
                  isSelected
                    ? 'bg-rose-950/50 border-rose-500 shadow-md shadow-rose-950/30 ring-2 ring-rose-500/50'
                    : isReadyAll
                      ? 'bg-slate-900/80 border-emerald-500/30 hover:border-emerald-500/60 hover:bg-slate-900'
                      : hasAnyData
                        ? 'bg-slate-900/60 border-amber-500/25 hover:border-amber-500/50 hover:bg-slate-900'
                        : 'bg-slate-900/40 border-slate-800 hover:border-slate-700 hover:bg-slate-900'
                }`}
              >
                <div className="flex items-center justify-between w-full">
                  <span className={`text-[10px] font-mono font-bold ${isSelected ? 'text-rose-400' : 'text-slate-500'}`}>
                    {toPersianDigits(monthNum)}
                  </span>
                  {isReadyAll ? (
                    <span className="w-2 h-2 rounded-full bg-emerald-500 shadow-xs shadow-emerald-500/50" title="تکمیل (فروش + حقوق + هزینه)"></span>
                  ) : hasAnyData ? (
                    <span className="w-2 h-2 rounded-full bg-amber-400 shadow-xs shadow-amber-400/50" title="داده ناقص"></span>
                  ) : (
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-700"></span>
                  )}
                </div>

                <div className="space-y-0.5">
                  <div className={`text-xs font-black truncate ${isSelected ? 'text-white' : 'text-slate-200'}`}>
                    {mName}
                  </div>
                  <div className="text-[9px] font-bold truncate flex items-center gap-1">
                    {mStats.salesCount > 0 ? (
                      <span className="text-emerald-400">فروش✓</span>
                    ) : (
                      <span className="text-slate-600">فروش—</span>
                    )}
                    <span className="text-slate-700">|</span>
                    {mStats.payrollCount > 0 ? (
                      <span className="text-teal-400">حقوق✓</span>
                    ) : (
                      <span className="text-slate-600">حقوق—</span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Saman Monthly Purchase Price Source Control (Weighted Avg + Transparent Carry-Forward) */}
        <div className="bg-slate-900/90 border border-indigo-500/25 rounded-2xl p-3.5 space-y-2.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 text-xs font-black text-indigo-200">
                <span>منبع قیمت خرید مواد اولیه و محصولات خریداری (Saman):</span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                  {samanPricesLoading
                    ? 'در حال بررسی...'
                    : `${toPersianDigits(String(samanMonthlyPrices.filter((e) => e.sourceMode === 'monthly_weighted_avg').length))} قلم میانگین وزنی همین ماه · ${toPersianDigits(String(samanMonthlyPrices.filter((e) => e.sourceMode === 'carried_forward').length))} قلم انتقال از ماه قبل`}
                </span>
              </div>
              <p className="text-[10.5px] text-slate-400">
                فقط خریدهای مستقیم تأییدشده Saman (گروه ۲ / کل ۱۱۲ و ۱۱۴) در میانگین وزنی ماهانه محاسبه می‌شوند؛ هزینه‌های گروه ۱۲ و فرمول/سربار/دستمزد/ضایعات بدون تغییر می‌مانند.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-slate-700 bg-slate-950 p-0.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setSamanPriceSourceMode('saman_monthly')}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                    samanPriceSourceMode === 'saman_monthly'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  میانگین وزنی ماهانه Saman
                </button>
                <button
                  type="button"
                  onClick={() => setSamanPriceSourceMode('erp_current')}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                    samanPriceSourceMode === 'erp_current'
                      ? 'bg-slate-700 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  قیمت جاری ERP
                </button>
              </div>
              {samanMonthlyPrices.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowSamanMonthlyDetails((prev) => !prev)}
                  className="px-2.5 py-1.5 rounded-xl text-[10.5px] font-bold border border-indigo-500/30 bg-indigo-500/10 text-indigo-300 hover:bg-indigo-500/20 cursor-pointer"
                >
                  {showSamanMonthlyDetails ? 'بستن جزئیات قیمت ماه' : 'مشاهده اقلام میانگین ماه و Carry-Forward'}
                </button>
              )}
            </div>
          </div>

          {showSamanMonthlyDetails && samanMonthlyPrices.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/90 max-h-56 overflow-y-auto">
              <table className="w-full text-[11px] text-right border-collapse">
                <thead className="bg-slate-900 text-slate-300 font-bold sticky top-0">
                  <tr>
                    <th className="px-2.5 py-1.5 border-b border-slate-800">کالا / محصول</th>
                    <th className="px-2.5 py-1.5 border-b border-slate-800">قیمت مبنای COGS (ریال)</th>
                    <th className="px-2.5 py-1.5 border-b border-slate-800">مبنای محاسبه</th>
                    <th className="px-2.5 py-1.5 border-b border-slate-800">تعداد خرید / آخرین تاریخ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {samanMonthlyPrices.map((entry) => {
                    const labelName =
                      entry.erpTargetType === 'item'
                        ? rawItemById[entry.erpTargetId]?.name || entry.erpTargetId
                        : products.find((pr) => pr.id === entry.erpTargetId)?.name || entry.erpTargetId;
                    return (
                      <tr key={`${entry.erpTargetType}:${entry.erpTargetId}`}>
                        <td className="px-2.5 py-1.5 font-bold text-slate-200">{labelName}</td>
                        <td className="px-2.5 py-1.5 font-mono font-black text-emerald-400">
                          {formatWithCommas(entry.weightedAvgPriceRial)} ریال
                        </td>
                        <td className="px-2.5 py-1.5">
                          {entry.sourceMode === 'monthly_weighted_avg' ? (
                            <span className="inline-flex px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                              میانگین وزنی خرید همین ماه
                            </span>
                          ) : (
                            <span className="inline-flex px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold">
                              انتقال از ماه قبل (Carry-Forward · {PERSIAN_MONTHS[(entry.sourceJalaliMonth || 1) - 1]} {toPersianDigits(String(entry.sourceJalaliYear || ''))})
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 text-slate-400 font-mono text-[10px]">
                          {toPersianDigits(String(entry.purchaseCount))} خرید · {entry.lastPurchaseDateJalali ? toPersianDigits(entry.lastPurchaseDateJalali) : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Selected Month Readiness & Summary Banner */}
        {(() => {
          const selStats = monthlyCogsReadinessStats[selectedCogsMonth] || {
            salesCount: 0,
            netSales: 0,
            payrollCount: 0,
            payrollCost: 0,
            hasOverhead: false,
            overheadNet: 0
          };
          const isComplete = selStats.salesCount > 0 && selStats.payrollCount > 0 && selStats.hasOverhead;
          return (
            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className={`p-2.5 rounded-xl shrink-0 ${
                    isComplete ? 'bg-emerald-500/10 text-emerald-400' : 'bg-amber-500/10 text-amber-400'
                  }`}>
                    <Calendar className="h-5 w-5" />
                  </div>
                  <div className="space-y-1 text-right">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-black text-white">
                        اطلاعات مبنای محاسبه بهای تمام‌شده ماه {PERSIAN_MONTHS[selectedCogsMonth - 1]} {toPersianDigits(selectedCogsYear)}:
                      </span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                        isComplete
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 font-black'
                          : 'bg-amber-500/10 text-amber-300 border-amber-500/20'
                      }`}>
                        {isComplete ? '✓ تمامی مبانی ماه تکمیل است' : 'داده برخی بخش‌ها در این ماه ناقص است'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-300 flex items-center gap-x-5 gap-y-1 flex-wrap pt-0.5 font-sans">
                      <span>
                        فروش ماه:{' '}
                        {selStats.salesCount > 0 ? (
                          <strong className="text-emerald-400 font-mono">{toPersianDigits(selStats.salesCount)} قلم ({formatWithCommas(Math.round(selStats.netSales))} ریال)</strong>
                        ) : (
                          <strong className="text-slate-500">ثبت نشده</strong>
                        )}
                      </span>
                      <span>
                        حقوق و دستمزد ماه:{' '}
                        {selStats.payrollCount > 0 ? (
                          <strong className="text-teal-400 font-mono">{toPersianDigits(selStats.payrollCount)} نفر ({formatWithCommas(Math.round(selStats.payrollCost))} ریال)</strong>
                        ) : (
                          <strong className="text-slate-500">ثبت نشده</strong>
                        )}
                      </span>
                      <span>
                        هزینه‌ها و سربار ماه:{' '}
                        {selStats.hasOverhead ? (
                          <strong className="text-blue-400 font-mono">{formatWithCommas(Math.round(selStats.overheadNet))} ریال</strong>
                        ) : (
                          <strong className="text-slate-500">ثبت نشده</strong>
                        )}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Allocation Table & Recalculate COGS Buttons directly below the 12-month selector */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-5 mb-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              setShowAllocationTableModal(true);
              setAllocationModalTab('departmental');
            }}
            className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-rose-600 to-pink-500 hover:from-rose-500 hover:to-pink-400 text-white font-black text-xs rounded-xl shadow-lg border border-rose-400/10 select-none cursor-pointer transition-all active:scale-98"
          >
            <FileSpreadsheet className="h-4 w-4 text-rose-100" />
            جدول تسهیم هزینه و حقوق
          </button>

          <button
            type="button"
            onClick={handleRecalculateCogs}
            className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-black text-xs rounded-xl shadow-lg border border-indigo-400/20 select-none cursor-pointer transition-all active:scale-98"
            title="بازمحاسبه کامل بهای تمام‌شده کلیه کالاها و همگام‌سازی کاتالوگ"
          >
            <RefreshCcw className="h-4 w-4 text-indigo-100" />
            محاسبه مجدد بهای تمام شده
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {recalcFeedback && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-950/60 border border-emerald-500/30 text-[11px] font-bold text-emerald-300">
              <CheckCircle className="h-3.5 w-3.5 text-emerald-400" />
              محاسبه مجدد انجام شد ({toPersianDigits(recalcFeedback.total)} کالا • {toPersianDigits(recalcFeedback.updated)} تغییر • {toPersianDigits(recalcFeedback.time)})
            </span>
          )}
          <span className="text-[11px] text-emerald-400/90 font-bold">
            ✓ تسهیم خودکار بهای تمام‌شده برای ماه {PERSIAN_MONTHS[selectedCogsMonth - 1]} {toPersianDigits(selectedCogsYear)} فعال است
          </span>
        </div>
      </div>

      {/* 2. NAVIGATION AND INTERACTIVE CONTROLS */}
      <div className="space-y-3">
        <div className="space-y-3">
          {activeTab === 'formulas' && (
            <UnifiedToolbar
              onDownloadTemplate={downloadSampleFormulasExcel}
              onImportExcel={handleImportFormulasCSV}
              importAccept=".csv,.xlsx,.xls"
              onExportExcel={exportFormulasCSV}
              onPrint={() => printElement('cogs-formulas-printable', `فرمولاسیون و بهای تمام‌شده — ${PERSIAN_MONTHS[selectedCogsMonth - 1]}`)}
              extraSecondaryActions={
                <ErpButton
                  variant="primary"
                  size="sm"
                  onClick={applyCogsPricesToProductCatalog}
                  icon={<Save className="h-3.5 w-3.5" />}
                  title="ثبت بهای تمام شده محاسبه شده بر اساس فرمول در کاتالوگ (کالاهای بدون فرمول بهای صفر می‌گیرند)"
                >
                  ثبت نهایی بهای تمام شده در کاتالوگ
                </ErpButton>
              }
            />
          )}

          {activeTab === 'timeline' && (
            <UnifiedToolbar
              onDownloadTemplate={downloadSampleTimelineExcel}
              onImportExcel={handleImportTimelineCSV}
              importAccept=".csv,.xlsx,.xls"
              onExportExcel={exportTimelineCSV}
              onPrint={() => printElement('cogs-timeline-printable', `برنامه تولید زمان‌محور — ${PERSIAN_MONTHS[selectedCogsMonth - 1]}`)}
            />
          )}

          {activeTab === 'conversions' && (
            <UnifiedToolbar
              onDownloadTemplate={downloadSampleConversionsExcel}
              onImportExcel={handleImportConversionsCSV}
              importAccept=".csv,.xlsx,.xls"
              onExportExcel={exportConversionsCSV}
              onPrint={() => printElement('cogs-conversions-printable', 'ضریب تبدیل واحدها')}
            />
          )}

          {activeTab === 'analytics' && (
            <UnifiedToolbar
              onPrint={() => printElement('cogs-analytics-printable', `تحلیل سود و زیان — ${PERSIAN_MONTHS[selectedCogsMonth - 1]}`)}
            />
          )}

          {activeTab === 'comparison' && (
            <UnifiedToolbar
              onPrint={() => printElement('cogs-comparison-printable', 'مقایسه عملکرد دوره‌ای بهای تمام‌شده')}
            />
          )}

          {activeTab === 'pricing' && (
            <UnifiedToolbar
              onExportExcel={exportPricingToExcel}
              onPrint={printPricingReport}
            />
          )}

          {activeTab === 'wip' && (
            <UnifiedToolbar
              onDownloadTemplate={downloadSampleWipExcel}
              onImportExcel={handleImportWipCSV}
              importAccept=".csv,.xlsx,.xls"
              onExportExcel={exportWipToCSV}
              onPrint={() => printElement('cogs-wip-printable', 'کالای در جریان ساخت (WIP)')}
            />
          )}
        </div>
      </div>

      {/* 3. SALES INPUT & UNMAPPED CATEGORY WARNING GATES */}
      {!isSalesRegistered ? (
        <motion.div 
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-6 p-4 bg-amber-950/20 border border-amber-500/20 rounded-2xl flex flex-col sm:flex-row sm:items-start justify-between gap-3.5 text-amber-200 text-xs leading-relaxed"
        >
          <div className="flex items-start gap-3.5">
            <ShieldAlert className="h-5 w-5 text-amber-500 flex-shrink-0 mt-0.5" />
            <div>
              <strong className="block text-sm font-bold text-amber-400 mb-1">
                {livePosSalesLoading
                  ? 'در حال همگام‌سازی خودکار آمار فروش از فاکتورهای بخش فروش...'
                  : 'پیش‌شرط ناقص: ثبت فروش ماه فعال خالی است!'}
              </strong>
              {livePosSalesLoading ? (
                <span>لطفاً چند لحظه صبر کنید؛ اطلاعات فاکتورهای فروش ثبت‌شده در بخش فروش در حال بارگذاری است.</span>
              ) : (
                <span>
                  جهت تسهیم صحیح حقوق پرسنل بخش مشترک (Wages Matrix) و سربار کارخانه‌ای بر اساس مبالغ فروش محصول نهایی، اطلاعات فروش از فاکتورهای ثبت‌شده در بخش <span className="font-extrabold underline text-amber-400">«فروش»</span> خوانده می‌شود. در ماه انتخاب‌شده ({PERSIAN_MONTHS[selectedCogsMonth - 1]} {toPersianDigits(selectedCogsYear)}) هنوز فروشی یافت نشد{livePosInvoiceCount > 0 ? ` (در کل دوره ${toPersianDigits(livePosInvoiceCount)} فاکتور در ماه‌های دیگر ثبت شده است)` : ''}.
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={livePosSalesLoading}
            onClick={() => void loadLivePosProductSales(true)}
            className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 font-bold text-xs transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCcw className={`h-3.5 w-3.5 ${livePosSalesLoading ? 'animate-spin' : ''}`} />
            بروزرسانی از بخش فروش
          </button>
        </motion.div>
      ) : (
        <div className="mb-6 p-3 bg-emerald-950/20 border border-emerald-500/20 rounded-2xl flex flex-wrap items-center justify-between gap-2.5 text-emerald-300 text-xs text-right">
          <div className="flex items-center gap-2.5">
            <CheckCircle className="h-4 w-4 text-emerald-500 flex-shrink-0" />
            <span>تطبیق اطلاعات فروش دوره‌ای فعال با موفقیت برقرار شد. هزینه‌های حقوق مشترک و سربار کارگاهی به نسبت سهم فروش خالص (مجموع خالص: <strong className="font-sans font-black text-emerald-400 underline">{formatWithCommas(totalSalesVolumeAndValue.netTot)}</strong> ریال) به فرآورده‌ها تخصیص خواهند یافت.</span>
          </div>
          <button
            type="button"
            disabled={livePosSalesLoading}
            onClick={() => void loadLivePosProductSales(true)}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-bold text-[11px] transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCcw className={`h-3 w-3 ${livePosSalesLoading ? 'animate-spin' : ''}`} />
            همگام‌سازی مجدد فروش
          </button>
        </div>
      )}

      {(unmappedCategoryStats.unmappedCategories.length > 0 || unmappedCategoryStats.unassignedProductsCount > 0) && (
        <div className="mb-6 p-4 bg-amber-950/25 border border-amber-500/35 rounded-2xl flex items-start gap-3 text-amber-200 text-xs leading-relaxed">
          <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-black text-amber-300 text-sm">
              هشدار تخصیص دپارتمان: {toPersianDigits(unmappedCategoryStats.unmappedCategories.length)} دسته‌بندی ({unmappedCategoryStats.unassignedProductsCount > 0 ? `${toPersianDigits(unmappedCategoryStats.unassignedProductsCount)} محصول` : 'بدون محصول متصل'}) هنوز به دپارتمان تولیدی متصل نشده‌اند!
            </div>
            <p className="text-[11px] text-amber-200/85">
              تا زمانی که در بخش «فروش ← دسته‌بندی محصولات و دپارتمان‌ها» دپارتمان هر دسته‌بندی مشخص نشود، این کالاها در گروه «تخصیص‌نیافته» قرار می‌گیرند و <strong>حقوق مستقیم دپارتمان آن‌ها صفر ریال</strong> لحاظ می‌شود (حقوق مشترک و سربار همچنان محاسبه می‌شود).
              {unmappedCategoryStats.unmappedCategories.length > 0 && (
                <span className="block mt-1 text-amber-300 font-bold">
                  دسته‌های نیازمند تخصیص: {unmappedCategoryStats.unmappedCategories.map(c => c.name).join('، ')}
                </span>
              )}
            </p>
          </div>
        </div>
      )}


      {/* ======================= TAB 1: FORMULAS AND COGS MATRIX ======================= */}
      {activeTab === 'formulas' && (
        <div id="cogs-formulas-printable" className="space-y-6">
          {/* Formula Excel Export/Import Header Bar */}
          <div className="flex flex-col sm:flex-row justify-between items-center gap-3 bg-slate-950 p-4 rounded-2xl border border-slate-800 shadow-md" dir="rtl">
            <div className="text-right space-y-0.5">
              <h4 className="text-xs font-black text-slate-100 flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-emerald-400" />
                مدیریت و انتقال فایل اکسل فرمول‌های ساخت محصولات (BOM)
              </h4>
              <p className="text-[11px] text-slate-400">
                امکان خروجی گرفتن، ویرایش گروهی مواد اولیه در اکسل و بارگذاری مجدد کامل فرمول‌های ساخت
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  const { exportCogsFormulasToExcel } = await import('../utils/excelService');
                  exportCogsFormulasToExcel(db, activePeriodId);
                }}
                className="text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white p-2 px-3.5 rounded-xl flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
                title="دانلود فایل اکسل فرمول‌های ساخت کالاهای دوره به تفکیک مواد اولیه"
              >
                <FileSpreadsheet className="h-4 w-4" />
                <span>دانلود اکسل فرمول‌ها (.xlsx)</span>
              </button>
              <label className="text-xs font-bold bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 p-2 px-3.5 rounded-xl flex items-center gap-1.5 shadow-sm transition-all cursor-pointer">
                <Upload className="h-4 w-4 text-amber-400" />
                <span>بارگذاری فایل اکسل</span>
                <input
                  type="file"
                  accept=".xlsx, .xls"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = async (evt) => {
                      const buffer = evt.target?.result as ArrayBuffer;
                      if (!buffer) return;
                      try {
                        const { importCogsFormulasFromExcel } = await import('../utils/excelService');
                        const updated = importCogsFormulasFromExcel(buffer, db, activePeriodId);
                        onUpdateDb(updated);
                        feedback.success('فرمول‌های ساخت با موفقیت از اکسل دریافت و به‌روزرسانی شدند.');
                      } catch (err) {
                        feedback.error('خطا در خواندن فایل اکسل فرمول‌ها.');
                      }
                    };
                    reader.readAsArrayBuffer(file);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            
            {/* Left Column: List Sidebar (Interactive Explorer) */}
            <div className="lg:col-span-4 xl:col-span-3 bg-slate-900 p-4 rounded-2xl sm:rounded-3xl border border-slate-800 shadow-xl h-fit space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <span className="text-xs font-black text-slate-100">فرآورده‌های نهایی کارگاه</span>
                <span className="text-[10px] bg-slate-950/80 border border-slate-800 px-2 py-0.5 text-slate-400 rounded-full font-bold">کاتالوگ دوره</span>
              </div>

              {/* Sidebar Search Input */}
              <div className="relative">
                <span className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                  <Search className="h-4 w-4 text-slate-500" />
                </span>
                <input
                  id="formula-p-search-premium"
                  type="text"
                  placeholder="جستجو بر اساس نام یا کد..."
                  className="w-full pl-3 pr-10 py-2 border border-slate-800 rounded-xl text-xs bg-slate-950 text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all font-sans font-medium"
                  value={formulaSearchQuery}
                  onChange={(e) => setFormulaSearchQuery(e.target.value)}
                />
              </div>

              {/* Product Category Filter */}
              <div className="space-y-1">
                <label className="text-[10px] text-slate-400 font-extrabold pr-1">دسته‌بندی محصولات:</label>
                <SearchableSelect
                  variant="dark"
                  value={formulaCategoryFilter}
                  onChange={(val) => setFormulaCategoryFilter(val || 'all')}
                  placeholder="همه دسته‌بندی‌ها"
                  searchPlaceholder="جستجوی دسته‌بندی..."
                  options={[
                    { value: 'all', label: 'همه دسته‌بندی‌ها' },
                    ...productCategories.map(cat => ({ value: cat.id, label: cat.name })),
                  ]}
                />
              </div>

              {/* Filter Toggles (O(1) precomputed counts) */}
              <div className="grid grid-cols-2 gap-1 p-1 bg-slate-950/70 rounded-xl border border-slate-800/80 text-[10px] font-bold select-none">
                <button
                  type="button"
                  onClick={() => setFormulaFilter('all')}
                  className={`col-span-2 py-1.5 px-1.5 rounded-lg transition-all cursor-pointer text-center font-sans ${
                    formulaFilter === 'all'
                      ? 'bg-rose-600 text-white shadow-md font-extrabold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  همه ({toPersianDigits(formulaFilterCounts.all)})
                </button>
                <button
                  type="button"
                  onClick={() => setFormulaFilter('has_formula')}
                  className={`py-1.5 px-1.5 rounded-lg transition-all cursor-pointer text-center flex items-center justify-center gap-1 font-sans ${
                    formulaFilter === 'has_formula'
                      ? 'bg-emerald-600 text-white shadow-md font-extrabold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shrink-0"></span>
                  تولیدی فرمول‌دار ({toPersianDigits(formulaFilterCounts.has_formula)})
                </button>
                <button
                  type="button"
                  onClick={() => setFormulaFilter('no_formula')}
                  className={`py-1.5 px-1.5 rounded-lg transition-all cursor-pointer text-center flex items-center justify-center gap-1 font-sans ${
                    formulaFilter === 'no_formula'
                      ? 'bg-amber-600 text-white shadow-md font-extrabold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0"></span>
                  تولیدی بدون فرمول ({toPersianDigits(formulaFilterCounts.no_formula)})
                </button>
                <button
                  type="button"
                  onClick={() => setFormulaFilter('resale')}
                  className={`py-1.5 px-1.5 rounded-lg transition-all cursor-pointer text-center flex items-center justify-center gap-1 font-sans ${
                    formulaFilter === 'resale'
                      ? 'bg-sky-600 text-white shadow-md font-extrabold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-sky-400 shrink-0"></span>
                  خریداری ({toPersianDigits(formulaFilterCounts.resale)})
                </button>
                <button
                  type="button"
                  onClick={() => setFormulaFilter('repackaged')}
                  className={`py-1.5 px-1.5 rounded-lg transition-all cursor-pointer text-center flex items-center justify-center gap-1 font-sans ${
                    formulaFilter === 'repackaged'
                      ? 'bg-violet-600 text-white shadow-md font-extrabold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-violet-400 shrink-0"></span>
                  خریداری (تبدیلی) ({toPersianDigits(formulaFilterCounts.repackaged)})
                </button>
              </div>

              {/* Sidebar list items (O(1) formula metadata lookup) */}
              <div className="max-h-[38rem] overflow-y-auto divide-y divide-slate-800/60 pr-1 select-none space-y-1 bg-slate-950/70 border border-slate-800/80 rounded-2xl p-1.5">
                {searchedFormulaProducts.map(p => {
                  const compCogs = fullCalculatedCOGSMap[p.id];
                  const isSelected = selectedProductId === p.id;
                  const meta = productFormulaMetaMap[p.id];
                  const hasFormula = meta?.hasFormula || false;
                  const supplyType = meta?.supplyType || getProductSupplyType(p, hasFormula);
                  const pFormulasCount = meta?.count || 0;
                  const cogsVal = compCogs ? compCogs.totalCOGSPrice : 0;
                  const salePrice = p.salePrice || 0;
                  const nominalProfit = salePrice - cogsVal;
                  const marginPct = salePrice > 0 ? (nominalProfit / salePrice) * 100 : 0;
                  const isProfit = nominalProfit >= 0;

                  return (
                    <button
                      key={p.id}
                      onClick={() => setSelectedProductId(p.id)}
                      className={`w-full text-right p-3 rounded-xl flex justify-between items-center transition-colors cursor-pointer group ${
                        isSelected 
                          ? 'bg-rose-950/50 border border-rose-500 text-white' 
                          : 'bg-transparent border border-transparent hover:bg-slate-800/50 text-slate-300'
                      }`}
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="font-extrabold text-xs flex items-center gap-1.5 flex-wrap">
                          {supplyType === 'resale' ? (
                            <span className="h-1.5 w-1.5 bg-sky-400 rounded-full" title="خریداری — بدون فرمول، حقوق مستقیم صفر، متصل به کالا"></span>
                          ) : supplyType === 'repackaged' ? (
                            <span className="h-1.5 w-1.5 bg-violet-400 rounded-full" title="خریداری (تبدیلی) — فرمول‌دار، حقوق مستقیم صفر"></span>
                          ) : hasFormula ? (
                            <span className="h-1.5 w-1.5 bg-emerald-500 rounded-full" title="تولیدی (دارای فرمول ساخت)"></span>
                          ) : (
                            <span className="h-1.5 w-1.5 bg-amber-500 rounded-full" title="تولیدی (بدون فرمول — حقوق مستقیم بر اساس سهم فروش دپارتمان)"></span>
                          )}
                          <span className={`${isSelected ? 'text-white font-black' : 'text-slate-200 group-hover:text-white'}`}>{p.name}</span>
                          {supplyType === 'resale' ? (
                            <span className="bg-sky-500/15 text-sky-300 border border-sky-500/30 text-[8px] px-1.5 py-0.5 rounded font-sans font-bold">
                              خریداری
                            </span>
                          ) : supplyType === 'repackaged' ? (
                            <span className="bg-violet-500/15 text-violet-300 border border-violet-500/30 text-[8px] px-1.5 py-0.5 rounded font-sans font-bold">
                              خریداری (تبدیلی)
                            </span>
                          ) : !hasFormula ? (
                            <span className="bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[8px] px-1.5 py-0.5 rounded font-sans font-bold">
                              تولیدی بدون فرمول
                            </span>
                          ) : null}
                          {p.isWip && (
                            <span className="bg-indigo-500/15 text-indigo-400 border border-indigo-500/30 text-[8px] px-1.5 py-0.5 rounded font-sans font-bold">
                              نیمه‌ساخته
                            </span>
                          )}
                          {pFormulasCount > 1 && (
                            <span className="bg-rose-500/10 text-rose-400 border border-rose-500/20 text-[8px] px-1 rounded-md font-mono font-bold mr-1">
                              {toPersianDigits(pFormulasCount)} فرمول
                            </span>
                          )}
                        </div>
                        <div className="text-[9px] text-slate-500 font-mono">کد: {p.code} | حساب: {p.accountId || 'ثبت‌نشده'}</div>
                      </div>

                      <div className="text-left flex flex-col items-end gap-1 shrink-0 mr-2">
                        <span className={`text-[10px] font-black leading-none ${isProfit ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {isProfit ? 'سود' : 'زیان'}
                        </span>
                        <span
                          className={`inline-flex items-center px-1.5 py-0.5 rounded font-mono text-[9.5px] font-black border whitespace-nowrap ${
                            isProfit
                              ? 'text-emerald-300 bg-emerald-950/40 border-emerald-500/30'
                              : 'text-rose-300 bg-rose-950/40 border-rose-500/30'
                          }`}
                        >
                          <span dir="ltr">
                            {marginPct > 0 ? '+' : marginPct < 0 ? '-' : ''}
                            {toPersianDigits(Math.abs(marginPct).toFixed(1))}٪
                          </span>
                        </span>
                      </div>
                    </button>
                  );
                })}
                {searchedFormulaProducts.length === 0 && (
                  <div className="text-center py-8 text-slate-500 text-xs">
                    محصولی با این کلمه کلیدی یافت نشد.
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Main Pricing breakdowns and calculations (instant in-place switching without unmount animation) */}
            <div className="lg:col-span-8 xl:col-span-9 space-y-6">
              {selectedProductId && selectedProductData ? (
                <div className="bg-slate-900 border border-slate-800 shadow-xl p-4 sm:p-6 rounded-2xl sm:rounded-3xl space-y-5">
                    
                    {/* BLOCK 1: COMPACT PRODUCT HEADER, GROSS MARGIN & PRIMARY ACTIONS + CATALOG WEIGHT */}
                    {(() => {
                      const selHasFormula = Boolean(activeFormulaData && activeFormulaData.ingredients.length > 0);
                      const selSupplyType = getProductSupplyType(selectedProductData, selHasFormula);
                      const isDirectResale = selSupplyType === 'resale';
                      const linkedItem = selectedProductData.linkedItemId ? rawItemById[selectedProductData.linkedItemId] : undefined;
                      const activeBatches = isDirectResale ? getActiveConsumerPriceBatches(selectedProductData) : [];
                      const headerCogs = fullCalculatedCOGSMap[selectedProductId];
                      const headerFinalPrice = headerCogs ? headerCogs.totalCOGSPrice : 0;
                      const headerSalePrice = selectedProductData.salePrice;
                      const headerNominalProfit = headerSalePrice - headerFinalPrice;
                      const headerMarginPct = headerSalePrice > 0 ? (headerNominalProfit / headerSalePrice) * 100 : 0;

                      return (
                        <div className="flex flex-col gap-3.5 border-b border-slate-800 pb-4">
                          {/* Top Row: Product Identity & Primary Actions */}
                          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                            <div className="flex items-center gap-2 flex-wrap min-w-0 flex-1">
                              <Calculator className="h-5 w-5 text-rose-500 shrink-0" />
                              <h2 className="text-base sm:text-lg font-black text-slate-100">{selectedProductData.name}</h2>
                              <span className="text-[10px] bg-slate-950 border border-slate-800 px-2 py-0.5 rounded-md font-mono text-slate-300">
                                کد: {toPersianDigits(selectedProductData.code)}
                              </span>
                              {selectedProductData.accountId ? (
                                <span className="text-[10px] bg-emerald-950/40 border border-emerald-500/30 px-2 py-0.5 rounded-md font-mono text-emerald-300">
                                  معین: {toPersianDigits(selectedProductData.accountId)}
                                </span>
                              ) : (
                                <span className="text-[10px] bg-amber-950/40 border border-amber-500/30 px-2 py-0.5 rounded-md text-amber-300">
                                  بدون کد معین
                                </span>
                              )}
                              <select
                                value={selSupplyType}
                                onChange={(e) => handleSetProductSupplyType(selectedProductData.id, e.target.value as ProductSupplyType)}
                                className="text-[10.5px] px-2.5 py-0.5 rounded-md border border-slate-800 bg-slate-950 hover:bg-slate-800 text-slate-200 font-bold cursor-pointer focus:outline-none focus:border-rose-500 transition-colors"
                                title="تغییر سریع نوع تامین محصول"
                              >
                                <option value="produced">{PRODUCT_SUPPLY_TYPE_LABELS.produced}</option>
                                <option value="resale">{PRODUCT_SUPPLY_TYPE_LABELS.resale}</option>
                                <option value="repackaged">{PRODUCT_SUPPLY_TYPE_LABELS.repackaged}</option>
                              </select>
                              {isDirectResale && linkedItem && (
                                <span className="text-[10px] text-sky-300 font-bold bg-sky-950/30 border border-sky-500/30 px-2 py-0.5 rounded-md">
                                  متصل به: {linkedItem.name}
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap gap-2 w-full sm:w-auto shrink-0">
                              {!isDirectResale && selHasFormula && (
                                <button
                                  type="button"
                                  onClick={printFormulationReport}
                                  className="flex-1 sm:flex-none px-3.5 py-2 bg-slate-950 hover:bg-slate-800 text-slate-200 hover:text-white border border-slate-800 rounded-xl text-[11px] font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                                >
                                  <Printer className="h-4 w-4 text-emerald-400 shrink-0" />
                                  <span>چاپ گزارش</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={applyCogsPricesToProductCatalog}
                                className="flex-1 sm:flex-none px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[11px] font-bold transition-all shadow-md shadow-rose-600/15 flex items-center justify-center gap-1.5 cursor-pointer"
                              >
                                <CheckCircle className="h-4 w-4 shrink-0" />
                                <span>ثبت بها در کاتالوگ</span>
                              </button>
                            </div>
                          </div>

                          {/* Divided Organized Key Metadata Strip: Sale Unit | Approved Price | Approved COGS | Merged Gross Profit & % | Catalog Weight */}
                          <div className="border-t border-slate-800 pt-3 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5">
                            {/* 1. Sale Unit */}
                            <div className="min-w-0 bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1">
                              <span className="text-[10.5px] text-slate-400 font-bold leading-snug">واحد فروش</span>
                              <span className="text-xs font-black text-slate-100 leading-snug">{selectedProductData.unit}</span>
                            </div>

                            {/* 2. Approved Sale Price */}
                            <div className="min-w-0 bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1">
                              <span className="text-[10.5px] text-slate-400 font-bold leading-snug">قیمت فروش مصوب</span>
                              <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono">
                                <strong className="text-xs font-black text-cyan-400 break-all">
                                  {formatWithCommas(selectedProductData.salePrice)}
                                </strong>
                                <span className="text-[9.5px] text-slate-500">ریال</span>
                              </div>
                            </div>

                            {/* 3. Approved COGS (right after Approved Sale Price) */}
                            <div className="min-w-0 bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1">
                              <span className="text-[10.5px] text-slate-100 font-black leading-snug">بهای تمام‌شده مصوب</span>
                              <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono">
                                <strong className="text-xs font-black text-slate-100 break-all">
                                  {formatWithCommas(Math.round(headerFinalPrice))}
                                </strong>
                                <span className="text-[9.5px] text-slate-500">ریال</span>
                              </div>
                            </div>

                            {/* 4. Merged Gross Profit (Rial + %) */}
                            <div className="min-w-0 bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1">
                              <div className="flex items-center justify-between gap-1 flex-wrap">
                                <span className="text-[10.5px] text-slate-400 font-bold leading-snug">سود ناخالص</span>
                                {headerCogs && (
                                  <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md font-mono text-[10px] font-black border ${
                                    headerMarginPct >= 0
                                      ? 'text-emerald-400 bg-emerald-950/40 border-emerald-500/25'
                                      : 'text-rose-400 bg-rose-950/40 border-rose-500/25'
                                  }`}>
                                    {headerMarginPct >= 0 ? (
                                      <TrendingUp className="h-3 w-3 shrink-0" />
                                    ) : (
                                      <TrendingDown className="h-3 w-3 shrink-0" />
                                    )}
                                    <span>{headerMarginPct >= 0 ? '+' : ''}{toPersianDigits(headerMarginPct.toFixed(1))}٪</span>
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono">
                                <strong className={`text-xs font-black break-all ${headerNominalProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                  {headerCogs ? formatWithCommas(Math.round(headerNominalProfit)) : '۰'}
                                </strong>
                                <span className="text-[9.5px] text-slate-500">ریال</span>
                              </div>
                            </div>

                            {/* 5. Catalog Weight (or Consumer Price for Direct Resale) */}
                            {!isDirectResale ? (
                              <div className="col-span-2 sm:col-span-2 xl:col-span-1 min-w-0 bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="text-[10.5px] text-slate-400 font-bold flex items-center gap-1 leading-snug">
                                    <Scale className="h-3 w-3 text-cyan-400 shrink-0" />
                                    <span>وزن کاتالوگ</span>
                                  </span>
                                  {!isEditingWeight && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setTempWeight(selectedProductData.weight ? String(selectedProductData.weight) : '');
                                        setIsEditingWeight(true);
                                      }}
                                      className="p-0.5 hover:bg-slate-800 rounded text-slate-400 hover:text-cyan-300 transition-colors cursor-pointer shrink-0"
                                      title="اصلاح وزن خالص کاتالوگ محصول"
                                    >
                                      <Edit className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                                {isEditingWeight ? (
                                  <div className="flex items-center gap-1">
                                    <input
                                      type="number"
                                      value={tempWeight}
                                      onChange={(e) => setTempWeight(e.target.value)}
                                      className="w-full min-w-0 bg-slate-900 border border-cyan-500/50 rounded px-1.5 py-0.5 text-left font-mono font-bold text-xs text-cyan-300 focus:outline-none"
                                      placeholder="۷۵۰"
                                      autoFocus
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          handleSaveWeight();
                                        } else if (e.key === 'Escape') {
                                          setIsEditingWeight(false);
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      onClick={handleSaveWeight}
                                      className="p-1 hover:bg-slate-800 rounded text-emerald-400 cursor-pointer shrink-0"
                                      title="ذخیره وزن کاتالوگ"
                                    >
                                      <Check className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setIsEditingWeight(false)}
                                      className="p-1 hover:bg-slate-800 rounded text-rose-400 cursor-pointer shrink-0"
                                      title="انصراف"
                                    >
                                      <X className="h-3 w-3" />
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono">
                                    <strong className="text-xs font-black text-cyan-400">
                                      {toPersianDigits(selectedProductData.weight || 0)}
                                    </strong>
                                    <span className="text-[9.5px] text-slate-500">گرم</span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="col-span-2 sm:col-span-2 xl:col-span-1 min-w-0 bg-slate-950/70 border border-slate-800/80 rounded-xl px-3 py-2.5 flex flex-col justify-between gap-1">
                                <span className="text-[10.5px] text-slate-400 font-bold leading-snug">قیمت مصرف‌کننده فعال</span>
                                <span className="text-xs font-black font-mono text-sky-300 break-words leading-snug">
                                  {activeBatches.length > 0
                                    ? `${activeBatches.map(b => formatWithCommas(b.price)).join(' / ')} ریال`
                                    : 'ثبت نشده'}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {/* BLOCK 2: COMPACT COGS BREAKDOWN & VISUAL COST SPLIT */}
                    {fullCalculatedCOGSMap[selectedProductId] && (() => {
                      const cogs = fullCalculatedCOGSMap[selectedProductId];
                      const finalPrice = cogs.totalCOGSPrice;
                      const salePrice = selectedProductData.salePrice;
                      const nominalProfit = salePrice - finalPrice;
                      const marginPct = salePrice > 0 ? (nominalProfit / salePrice) * 100 : 0;

                      const selHasFormula = Boolean(activeFormulaData && activeFormulaData.ingredients.length > 0);
                      const selSupplyType = getProductSupplyType(selectedProductData, selHasFormula);
                      const isDirectResale = selSupplyType === 'resale';
                      const hasLinkedCatalogPrice = Boolean(isDirectResale && selectedProductData.linkedItemId && rawItemById[selectedProductData.linkedItemId]);
                      const canManualEditBase = !hasLinkedCatalogPrice && (isDirectResale || !selHasFormula);

                      const pct = (val: number) => (finalPrice > 0 ? ((val / finalPrice) * 100).toFixed(0) : '0');

                      let badgeColor = 'text-emerald-400 bg-emerald-950/40 border-emerald-500/25';
                      let statusText = `سودآور (${toPersianDigits(marginPct.toFixed(0))}٪)`;
                      if (salePrice <= 0) {
                        badgeColor = 'text-slate-400 bg-slate-800/60 border-slate-700';
                        statusText = 'بدون قیمت فروش';
                      } else if (nominalProfit < 0) {
                        badgeColor = 'text-rose-400 bg-rose-950/40 border-rose-500/25';
                        statusText = 'فروش در زیان';
                      } else if (marginPct < 15) {
                        badgeColor = 'text-amber-400 bg-amber-950/40 border-amber-500/25';
                        statusText = `حاشیه پایین (${toPersianDigits(marginPct.toFixed(0))}٪)`;
                      }

                      const bomTotalWeight = (activeFormulaData?.ingredients || []).reduce(
                        (sum, ing) => sum + getBatchWeightContributionGrams(ing),
                        0
                      );

                      return (
                        <div className="space-y-3">
                          {/* 5-Card COGS Strip (Spacious responsive grid so every label & value fits completely without clipping) */}
                          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5">
                            {/* Card 1: Material / Base Cost */}
                            <div className="min-w-0 p-3 bg-slate-950/70 border border-slate-800/80 rounded-2xl flex flex-col justify-between gap-2 hover:border-slate-700 transition-colors">
                              <div className="space-y-1.5">
                                <div className="flex items-start justify-between gap-1">
                                  <span className="text-[10.5px] text-slate-400 font-bold leading-snug">
                                    {isDirectResale
                                      ? 'بهای خرید کالا'
                                      : selHasFormula
                                        ? selSupplyType === 'repackaged'
                                          ? 'بهای مواد (تبدیلی)'
                                          : 'بهای مواد خام'
                                        : 'بهای پایه کالا'}
                                  </span>
                                  {canManualEditBase && !isEditingPurchaseCost && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setTempPurchaseCost(String(getPurchasedBaseCost(selectedProductData)));
                                        setIsEditingPurchaseCost(true);
                                      }}
                                      className="text-[9.5px] text-cyan-400 hover:text-cyan-300 font-bold cursor-pointer shrink-0"
                                      title="اصلاح بهای پایه کالا"
                                    >
                                      ویرایش
                                    </button>
                                  )}
                                </div>
                                {isEditingPurchaseCost && canManualEditBase ? (
                                  <div className="flex items-center gap-1">
                                    <RialInput
                                      value={tempPurchaseCost}
                                      onRawChange={setTempPurchaseCost}
                                      allowDecimal
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleSavePurchaseCost();
                                        if (e.key === 'Escape') setIsEditingPurchaseCost(false);
                                      }}
                                      className="w-full min-w-0 px-2 py-1 rounded-lg bg-slate-900 border border-cyan-500/60 text-xs font-mono text-white focus:outline-none"
                                      autoFocus
                                    />
                                    <button
                                      type="button"
                                      onClick={handleSavePurchaseCost}
                                      className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[10px] font-bold cursor-pointer shrink-0"
                                    >
                                      ثبت
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono">
                                    <strong className="text-sm font-black text-slate-100 break-all">{formatWithCommas(Math.round(cogs.materialCost))}</strong>
                                    <span className="text-[9.5px] text-slate-500">ریال</span>
                                  </div>
                                )}
                              </div>
                              <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[10px] text-slate-400">
                                <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-indigo-500 shrink-0" />سهم:</span>
                                <span className="font-mono text-slate-200 font-bold">{toPersianDigits(pct(cogs.materialCost))}٪</span>
                              </div>
                            </div>

                            {/* Card 2: Direct Labor */}
                            <div className="min-w-0 p-3 bg-slate-950/70 border border-slate-800/80 rounded-2xl flex flex-col justify-between gap-2 hover:border-slate-700 transition-colors">
                              <div className="space-y-1.5">
                                <span className="block text-[10.5px] text-emerald-400 font-bold leading-snug">حقوق مستقیم دپارتمان</span>
                                <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono">
                                  <strong className="text-sm font-black text-slate-100 break-all">{formatWithCommas(Math.round(cogs.directLabor))}</strong>
                                  <span className="text-[9.5px] text-slate-500">ریال</span>
                                </div>
                              </div>
                              <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[10px] text-slate-400">
                                <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />سهم:</span>
                                <span className="font-mono text-slate-200 font-bold">{toPersianDigits(pct(cogs.directLabor))}٪</span>
                              </div>
                            </div>

                            {/* Card 3: Shared Labor */}
                            <div className="min-w-0 p-3 bg-slate-950/70 border border-slate-800/80 rounded-2xl flex flex-col justify-between gap-2 hover:border-slate-700 transition-colors">
                              <div className="space-y-1.5">
                                <span className="block text-[10.5px] text-cyan-400 font-bold leading-snug">سهم حقوق مشترک</span>
                                <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono">
                                  <strong className="text-sm font-black text-slate-100 break-all">{formatWithCommas(Math.round(cogs.sharedLabor))}</strong>
                                  <span className="text-[9.5px] text-slate-500">ریال</span>
                                </div>
                              </div>
                              <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[10px] text-slate-400">
                                <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-cyan-500 shrink-0" />سهم:</span>
                                <span className="font-mono text-slate-200 font-bold">{toPersianDigits(pct(cogs.sharedLabor))}٪</span>
                              </div>
                            </div>

                            {/* Card 4: Overhead */}
                            <div className="min-w-0 p-3 bg-slate-950/70 border border-slate-800/80 rounded-2xl flex flex-col justify-between gap-2 hover:border-slate-700 transition-colors">
                              <div className="space-y-1.5">
                                <span className="block text-[10.5px] text-amber-400 font-bold leading-snug">سربار تخصیصی</span>
                                <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono">
                                  <strong className="text-sm font-black text-slate-100 break-all">{formatWithCommas(Math.round(cogs.overheadCost))}</strong>
                                  <span className="text-[9.5px] text-slate-500">ریال</span>
                                </div>
                              </div>
                              <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[10px] text-slate-400">
                                <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0" />سهم:</span>
                                <span className="font-mono text-slate-200 font-bold">{toPersianDigits(pct(cogs.overheadCost))}٪</span>
                              </div>
                            </div>

                            {/* Card 5: Final COGS (Retained as requested, same surface & dark-ink text hierarchy as cards 1-4) */}
                            <div className="col-span-2 sm:col-span-2 xl:col-span-1 min-w-0 p-3 bg-slate-950/70 border border-slate-800/80 rounded-2xl flex flex-col justify-between gap-2 hover:border-slate-700 transition-colors">
                              <div className="space-y-1.5">
                                <span className="block text-[10.5px] text-slate-100 font-black leading-snug">بهای تمام‌شده مصوب</span>
                                <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 font-mono">
                                  <strong className="text-sm font-black text-slate-100 break-all">{formatWithCommas(Math.round(finalPrice))}</strong>
                                  <span className="text-[9.5px] text-slate-500">ریال</span>
                                </div>
                              </div>
                              <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between">
                                <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold leading-snug ${badgeColor}`}>{statusText}</span>
                              </div>
                            </div>
                          </div>

                          {/* Slim Visual Cost Split Bar + BOM Weight */}
                          {(finalPrice > 0 || bomTotalWeight > 0) && (
                            <div className="bg-slate-950/70 px-3.5 py-2.5 rounded-2xl border border-slate-800/80 flex flex-col sm:flex-row sm:items-center gap-2.5">
                              {finalPrice > 0 && (
                                <div className="flex-1 h-2 rounded-full overflow-hidden bg-slate-900 flex">
                                  <div style={{ width: `${(cogs.materialCost / finalPrice) * 100}%` }} className="bg-indigo-500 h-full transition-all" title="سهم مواد اولیه" />
                                  <div style={{ width: `${(cogs.directLabor / finalPrice) * 100}%` }} className="bg-emerald-500 h-full transition-all" title="سهم حقوق مستقیم" />
                                  <div style={{ width: `${(cogs.sharedLabor / finalPrice) * 100}%` }} className="bg-cyan-500 h-full transition-all" title="سهم حقوق مشترک" />
                                  <div style={{ width: `${(cogs.overheadCost / finalPrice) * 100}%` }} className="bg-amber-500 h-full transition-all" title="سهم سربار ساخت" />
                                </div>
                              )}
                              {bomTotalWeight > 0 && (
                                <span className="text-[11px] text-slate-400 whitespace-nowrap shrink-0">
                                  وزن کل فرمول (BOM):{' '}
                                  <strong className="font-mono text-rose-400">
                                    {toPersianDigits(bomTotalWeight.toFixed(bomTotalWeight % 1 === 0 ? 0 : 1))} گرم
                                  </strong>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* BLOCK 3: RESALE DIRECT ITEM LINKER vs UNIFIED FORMULATION WORKSPACE */}
                    {(() => {
                      const selHasFormula = Boolean(activeFormulaData && activeFormulaData.ingredients.length > 0);
                      const selSupplyType = getProductSupplyType(selectedProductData, selHasFormula);

                      if (selSupplyType === 'resale') {
                        const linkedItem = selectedProductData.linkedItemId
                          ? rawItemById[selectedProductData.linkedItemId]
                          : undefined;
                        const activeBatches = getActiveConsumerPriceBatches(selectedProductData);
                        return (
                          <div className="bg-sky-950/20 p-5 rounded-2xl border border-sky-500/30 space-y-4">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-sky-500/20">
                              <div className="flex items-center gap-2.5">
                                <div className="p-2 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-300 shrink-0">
                                  <Link2 className="h-4.5 w-4.5" />
                                </div>
                                <div>
                                  <h3 className="text-xs sm:text-sm font-black text-sky-200">
                                    انتخاب کالای خریداری‌شده از بخش کالا (بدون فرمول ساخت)
                                  </h3>
                                  <p className="text-[10.5px] text-slate-400 mt-0.5">
                                    محصولات «خریداری» فرمول ساخت و حقوق مستقیم ندارند؛ بهای تمام‌شده از قیمت خرید کالای متصل + سهم حقوق مشترک + سربار محاسبه می‌شود.
                                  </p>
                                </div>
                              </div>
                              {linkedItem && (
                                <button
                                  type="button"
                                  onClick={() => handleLinkResaleCatalogItem(selectedProductData.id, '')}
                                  className="px-3 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-[11px] font-bold cursor-pointer self-end sm:self-auto shrink-0"
                                >
                                  قطع اتصال کالا
                                </button>
                              )}
                            </div>

                            <div className="space-y-2">
                              <label className="block text-[11px] font-bold text-slate-300">
                                انتخاب کالا از شناسنامه کالاها (رابطه ۱ به ۱)
                              </label>
                              <SearchableSelect
                                id="cogs-resale-linked-item"
                                variant="dark"
                                value={selectedProductData.linkedItemId || ''}
                                onChange={(val) => handleLinkResaleCatalogItem(selectedProductData.id, val)}
                                options={rawItems.map(item => ({
                                  value: item.id,
                                  label: `${item.name} (${item.code || item.accountId || 'بدون کد'}) — ${formatWithCommas(Math.round(item.price || 0))} ریال / ${item.unit}`,
                                  subLabel: item.brandName ? `برند: ${item.brandName}` : undefined,
                                }))}
                                placeholder="جستجو و انتخاب کالای خریداری‌شده از بخش کالا..."
                              />
                            </div>

                            {linkedItem ? (
                              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-slate-950/70 border border-sky-500/25 p-3.5 rounded-xl text-xs">
                                <div>
                                  <span className="block text-[10px] text-slate-400">نام کالای متصل</span>
                                  <span className="font-extrabold text-white mt-0.5 block">{linkedItem.name}</span>
                                </div>
                                <div>
                                  <span className="block text-[10px] text-slate-400">کد کالا / واحد سنجش</span>
                                  <span className="font-mono font-bold text-slate-200 mt-0.5 block">
                                    {toPersianDigits(linkedItem.code || linkedItem.accountId || '—')} · {linkedItem.unit}
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[10px] text-slate-400">قیمت خرید ثبت‌شده در کالا</span>
                                  <span className="font-mono font-black text-emerald-400 mt-0.5 block">
                                    {formatWithCommas(Math.round(linkedItem.price || 0))} ریال
                                  </span>
                                </div>
                                <div>
                                  <span className="block text-[10px] text-slate-400">قیمت مصرف‌کننده فعال</span>
                                  <span className="font-mono font-bold text-sky-300 mt-0.5 block">
                                    {activeBatches.length > 0
                                      ? `${activeBatches.map(b => formatWithCommas(b.price)).join(' / ')} ریال`
                                      : 'ثبت نشده'}
                                  </span>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 p-3 rounded-xl bg-amber-950/30 border border-amber-500/30 text-amber-300 text-[11px] font-bold">
                                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                                <span>هنوز هیچ کالایی از بخش کالا برای این محصول انتخاب نشده است. لطفاً کالای خریداری‌شده متناظر را از لیست بالا انتخاب کنید.</span>
                              </div>
                            )}
                          </div>
                        );
                      }

                      // Batch math helpers (strictly aligned with handleApplyBatchToFormula)
                      const totalBatchWeight = batchIngredients.reduce(
                        (sum, item) => sum + getBatchWeightContributionGrams(item),
                        0
                      );
                      const nonWeightBatchItemsCount = batchIngredients.filter(item => item.excludeFromBatchWeight).length;
                      const effectiveTargetW =
                        typeof batchTargetWeight === 'number' && batchTargetWeight > 0
                          ? batchTargetWeight
                          : selectedProductData?.weight || 1000;
                      const batchConv = computeBatchConversionParams({
                        totalBatchWeight,
                        batchOutputWeight,
                        batchWastagePercent,
                        targetWeight: effectiveTargetW,
                      });
                      const isAutoOutputWeight = !batchConv.hasExplicitOutputWeight;
                      const effectiveBatchBaseW = batchConv.effectiveBatchBaseW;
                      const effectiveWastageP = batchConv.displayWastagePercent;
                      const noLossScaleFactor = batchConv.noLossScaleFactor;
                      const batchScaleFactor = batchConv.finalScaleFactor;
                      const batchWastageMult = batchConv.wastageMultiplierForWeightItems;

                      const filteredBatchIngredients = batchIngredients.filter(item => {
                        if (!batchSearchQuery) return true;
                        const res = resolveMaterialByKey(item.rawMaterialId);
                        const rawMat = res.item || res.wip;
                        if (!rawMat) return matchPersianString(item.rawMaterialId, batchSearchQuery);
                        return (
                          matchPersianString(rawMat.name, batchSearchQuery) ||
                          matchPersianString(rawMat.code || '', batchSearchQuery) ||
                          matchPersianString(rawMat.accountId || '', batchSearchQuery)
                        );
                      });

                      const totalConvertedBaseAll = totalBatchWeight * noLossScaleFactor;
                      const totalConvertedFinalAll = totalBatchWeight * batchScaleFactor * batchWastageMult;
                      const totalBatchRatioPctAll =
                        effectiveBatchBaseW > 0 ? (totalBatchWeight / effectiveBatchBaseW) * 100 : 0;

                      const bomCount = activeFormulaData?.ingredients?.length || 0;
                      const batchCount = batchIngredients.length;

                      return (
                        <div className="space-y-4">
                          {selSupplyType === 'repackaged' && (
                            <div className="bg-violet-950/25 border border-violet-500/30 px-4 py-2.5 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-2 font-extrabold text-violet-300">
                                <Package className="h-4 w-4 text-violet-400 shrink-0" />
                                <span>محصول خریداری (تبدیلی) — فرمول‌دار</span>
                              </div>
                              <span className="text-[11px] text-violet-200/85">
                                مواد خریداری‌شده و اقلام بسته‌بندی در فرمول ثبت می‌شوند؛ حقوق مستقیم صفر است و فقط حقوق مشترک + سربار اضافه می‌گردد.
                              </span>
                            </div>
                          )}

                          {/* UNIFIED FORMULATION WORKSPACE CONTAINER (CustomerManagement color structure) */}
                          <div className="bg-slate-950/40 border border-slate-800 rounded-2xl overflow-hidden">
                            {/* TOP BAR: Parallel Formula Selector + Create & Copy Actions */}
                            <div className="p-4 border-b border-slate-800 space-y-3 bg-slate-950/70">
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                                <div className="flex items-center gap-2">
                                  <Layers className="h-4 w-4 text-rose-500 shrink-0" />
                                  <h3 className="text-xs font-black text-slate-100">فرمول‌های ساخت کالا</h3>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setNewFormulaName(`فرمول شماره ${toPersianDigits(productFormulas.length + 1)}`);
                                      setCloneCurrentFormula(true);
                                      setIsCreatingFormula(prev => !prev);
                                    }}
                                    className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                                      isCreatingFormula
                                        ? 'bg-rose-600 text-white border-rose-500'
                                        : 'bg-rose-600/10 hover:bg-rose-600 text-rose-300 hover:text-white border-rose-500/30'
                                    }`}
                                  >
                                    <Plus className="h-3.5 w-3.5" />
                                    <span>فرمول جدید</span>
                                  </button>
                                </div>
                              </div>

                              {/* Parallel Formulas Chips */}
                              <div className="flex flex-wrap gap-2">
                                {productFormulas.length === 0 ? (
                                  <div className="text-slate-400 text-[11px] py-1 flex items-center gap-1.5">
                                    <Info className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                                    <span>هنوز فرمولی ثبت نشده است. با افزودن اولین ماده در BOM یا بچ تولید، «فرمول اصلی» به‌صورت خودکار ایجاد می‌شود.</span>
                                  </div>
                                ) : (
                                  productFormulas.map((f, idx) => {
                                    const isCurrentSelected = activeFormulaData?.id === f.id;
                                    const isActiveCalculatedBasis = f.isActive || (!productFormulas.some(x => x.isActive) && idx === 0);
                                    const savedBatchCount = f.batchSpec?.ingredients?.length || 0;
                                    return (
                                      <div
                                        key={f.id}
                                        className={`flex items-center rounded-xl p-0.5 border select-none transition-all ${
                                          isCurrentSelected
                                            ? 'bg-rose-950/35 border-rose-500/60 text-white shadow-sm'
                                            : 'bg-slate-900 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                                        }`}
                                      >
                                        <button
                                          type="button"
                                          onClick={() => editingFormulaId !== f.id && setSelectedFormulaId(f.id)}
                                          className={`px-2.5 py-1.5 text-xs font-bold flex items-center gap-1.5 ${editingFormulaId === f.id ? 'cursor-default' : 'cursor-pointer'}`}
                                        >
                                          <Layers className={`h-3.5 w-3.5 ${isCurrentSelected ? 'text-rose-400' : 'text-slate-500'}`} />
                                          {editingFormulaId === f.id ? (
                                            <input
                                              type="text"
                                              value={renamingValue}
                                              onChange={(e) => setRenamingValue(e.target.value)}
                                              className="bg-slate-950 border border-slate-700 text-white rounded px-1.5 py-0.5 text-xs focus:outline-none focus:border-rose-500 w-28 text-right font-medium"
                                              onClick={(e) => e.stopPropagation()}
                                              onMouseDown={(e) => e.stopPropagation()}
                                              onPointerDown={(e) => e.stopPropagation()}
                                              onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                  e.preventDefault();
                                                  saveRenameFormula(f.id);
                                                } else if (e.key === 'Escape') {
                                                  setEditingFormulaId(null);
                                                }
                                              }}
                                              autoFocus
                                            />
                                          ) : (
                                            <span>{f.name || `فرمول شماره ${toPersianDigits(idx + 1)}`}</span>
                                          )}
                                          {isActiveCalculatedBasis && editingFormulaId !== f.id && (
                                            <span className="bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 px-1.5 py-0.5 rounded text-[9px] font-black">
                                              مبنا
                                            </span>
                                          )}
                                          {savedBatchCount > 0 && editingFormulaId !== f.id && (
                                            <span
                                              className="bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 px-1.5 py-0.5 rounded text-[9px] font-bold"
                                              title="دارای فرمول بچ تولید ذخیره‌شده"
                                            >
                                              بچ: {toPersianDigits(savedBatchCount)}
                                            </span>
                                          )}
                                        </button>

                                        <div className="border-r border-slate-800 h-4 mr-0.5 pr-1 flex items-center gap-0.5">
                                          {editingFormulaId === f.id ? (
                                            <>
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  saveRenameFormula(f.id);
                                                }}
                                                title="ذخیره نام"
                                                className="p-1 hover:bg-slate-800 rounded text-emerald-400 cursor-pointer"
                                              >
                                                <Check className="h-3 w-3" />
                                              </button>
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setEditingFormulaId(null);
                                                }}
                                                title="انصراف"
                                                className="p-1 hover:bg-slate-800 rounded text-rose-400 cursor-pointer"
                                              >
                                                <X className="h-3 w-3" />
                                              </button>
                                            </>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                handleRenameFormula(f.id, f.name || `فرمول شماره ${idx + 1}`);
                                              }}
                                              title="ویرایش نام فرمول"
                                              className="p-1 hover:bg-slate-800 rounded text-slate-400 hover:text-amber-400 cursor-pointer"
                                            >
                                              <Edit className="h-3 w-3" />
                                            </button>
                                          )}

                                          {!isActiveCalculatedBasis && editingFormulaId !== f.id && (
                                            <button
                                              type="button"
                                              onClick={() => handleSetActiveFormula(f.id)}
                                              title="فعال‌سازی به عنوان فرمول مبنای محاسبه بهای تمام‌شده"
                                              className="p-1 hover:bg-slate-800 rounded text-slate-400 hover:text-emerald-400 cursor-pointer"
                                            >
                                              <CheckCircle className="h-3 w-3" />
                                            </button>
                                          )}

                                          {productFormulas.length > 1 && editingFormulaId !== f.id && (
                                            <button
                                              type="button"
                                              onClick={() => handleDeleteFormula(f.id)}
                                              title="حذف کامل این فرمول"
                                              className="p-1 hover:bg-slate-800 rounded text-slate-400 hover:text-rose-400 cursor-pointer"
                                            >
                                              <Trash2 className="h-3 w-3" />
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })
                                )}
                              </div>

                              {/* Inline Create New Formula Panel */}
                              {isCreatingFormula && (
                                <div className="bg-slate-900 p-3.5 rounded-xl border border-rose-500/30 space-y-3">
                                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                                    <div className="md:col-span-5">
                                      <label className="text-[10.5px] font-bold text-slate-300 block mb-1">نام فرمول جدید</label>
                                      <input
                                        type="text"
                                        className="w-full px-3 py-2 border border-slate-800 rounded-xl text-xs bg-slate-950 text-white outline-none focus:border-rose-500"
                                        placeholder="مثلاً: فرمول اقتصادی، فرمول پرمیوم"
                                        value={newFormulaName}
                                        onChange={(e) => setNewFormulaName(e.target.value)}
                                      />
                                    </div>
                                    <div className="md:col-span-4 flex items-center h-9">
                                      <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                                        <input
                                          type="checkbox"
                                          checked={cloneCurrentFormula}
                                          onChange={(e) => setCloneCurrentFormula(e.target.checked)}
                                          className="rounded border-slate-700 text-rose-600 focus:ring-rose-500 bg-slate-950 h-4 w-4"
                                        />
                                        <span>کپی مواد و بچ از فرمول فعلی</span>
                                      </label>
                                    </div>
                                    <div className="md:col-span-3 flex gap-2">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          handleCreateNewFormula(newFormulaName, cloneCurrentFormula);
                                          setIsCreatingFormula(false);
                                        }}
                                        className="flex-1 bg-rose-600 hover:bg-rose-700 text-white rounded-xl py-2 text-xs font-bold transition-all cursor-pointer"
                                      >
                                        ثبت
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setIsCreatingFormula(false)}
                                        className="px-3 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl py-2 text-xs font-bold transition-all cursor-pointer"
                                      >
                                        انصراف
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>

                            {/* 2-TAB WORKSPACE SWITCHER: ACTIVE BOM vs PRODUCTION BATCH & CONVERSION */}
                            <div className="grid grid-cols-2 bg-slate-950/90 border-b border-slate-800 p-1.5 gap-1.5">
                              <button
                                type="button"
                                onClick={() => setFormulaWorkspaceTab('bom')}
                                className={`py-2.5 px-3 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 cursor-pointer ${
                                  formulaWorkspaceTab === 'bom'
                                    ? 'bg-rose-600 text-white shadow-md shadow-rose-600/20'
                                    : 'text-slate-400 hover:text-white hover:bg-slate-900'
                                }`}
                              >
                                <Coffee className="h-4 w-4 shrink-0" />
                                <span>فرمولاسیون فعال (BOM)</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] ${
                                    formulaWorkspaceTab === 'bom'
                                      ? 'bg-white/20 text-white'
                                      : 'bg-slate-800 text-slate-300'
                                  }`}
                                >
                                  {toPersianDigits(bomCount)}
                                </span>
                              </button>

                              <button
                                type="button"
                                onClick={() => setFormulaWorkspaceTab('batch')}
                                className={`py-2.5 px-3 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 cursor-pointer ${
                                  formulaWorkspaceTab === 'batch'
                                    ? 'bg-rose-600 text-white shadow-md shadow-rose-600/20'
                                    : 'text-slate-400 hover:text-white hover:bg-slate-900'
                                }`}
                              >
                                <Scale className="h-4 w-4 shrink-0" />
                                <span>بچ تولید و تبدیل به وزن هدف</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded-md font-mono text-[10px] ${
                                    formulaWorkspaceTab === 'batch'
                                      ? 'bg-white/20 text-white'
                                      : 'bg-slate-800 text-slate-300'
                                  }`}
                                >
                                  {toPersianDigits(batchCount)}
                                </span>
                              </button>
                            </div>

                            {/* TAB 1: ACTIVE BOM FORMULATION */}
                            {formulaWorkspaceTab === 'bom' && (
                              <div className="p-4 space-y-4">
                                {/* Quick Action Bar: Copy Formula From Another Product (directly above Add Ingredient) */}
                                <div className="space-y-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/70 border border-slate-800/80 px-3.5 py-2.5 rounded-2xl">
                                    <span className="text-xs font-black text-slate-100 flex items-center gap-1.5">
                                      <Coffee className="h-4 w-4 text-rose-400 shrink-0" />
                                      <span>فرمولاسیون فعال (BOM)</span>
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setShowCopyFormulaDrawer(prev => !prev)}
                                      className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                                        showCopyFormulaDrawer
                                          ? 'bg-cyan-600/20 text-cyan-300 border-cyan-500/40'
                                          : 'bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-800 hover:border-cyan-500/40'
                                      }`}
                                    >
                                      <Copy className="h-3.5 w-3.5 text-cyan-400" />
                                      <span>کپی از کالای دیگر</span>
                                    </button>
                                  </div>

                                  {showCopyFormulaDrawer && (
                                    <div className="bg-slate-900 p-3.5 rounded-xl border border-cyan-500/30 space-y-2.5">
                                      <div className="flex items-center justify-between">
                                        <span className="text-[11px] font-bold text-cyan-300 flex items-center gap-1.5">
                                          <Copy className="h-3.5 w-3.5" />
                                          کپی فرمولاسیون (و اطلاعات بچ ذخیره‌شده) از کالای دیگر
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setShowCopyFormulaDrawer(false)}
                                          className="p-1 text-slate-400 hover:text-white cursor-pointer"
                                        >
                                          <X className="h-3.5 w-3.5" />
                                        </button>
                                      </div>
                                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                                        <div className="flex-1">
                                          <SearchableSelect
                                            id="copy-formula-source-select"
                                            variant="dark"
                                            value={copySourceProductId}
                                            onChange={(val) => setCopySourceProductId(val)}
                                            options={sourceProductsForCopy.map(p => {
                                              const activeF = formulas.find(f => doesFormulaMatchProduct(f.productId, p));
                                              const pFormula = activeF || db.productFormulas.find(f => doesFormulaMatchProduct(f.productId, p) && f.ingredients.length > 0);
                                              const ingCount = pFormula ? pFormula.ingredients.length : 0;
                                              return {
                                                value: p.id,
                                                label: `${p.code} | ${p.name} (${toPersianDigits(ingCount)} ماده مصرفی)`
                                              };
                                            })}
                                            placeholder="-- انتخاب کالای منبع برای الگوبرداری --"
                                            searchPlaceholder="جستجو بر اساس نام یا کد کالا..."
                                          />
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() => handleCopyFormulationFromProduct(copySourceProductId)}
                                          disabled={!copySourceProductId}
                                          className={`px-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shrink-0 ${
                                            copySourceProductId
                                              ? 'bg-cyan-600 hover:bg-cyan-500 text-white cursor-pointer'
                                              : 'bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed'
                                          }`}
                                        >
                                          <Copy className="h-3.5 w-3.5" />
                                          <span>کپی و جایگزینی</span>
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>

                                {/* Add / Edit BOM Ingredient Form */}
                                <form onSubmit={handleAddIngredient} className="bg-slate-950/70 p-3.5 sm:p-4 rounded-2xl border border-slate-800/80 space-y-3">
                                  <div className="w-full text-right space-y-2">
                                    <div>
                                      <label htmlFor="recipe-raw-select-premium" className="text-[11px] font-bold text-slate-300 block mb-1.5">
                                        {editingMaterialId ? 'ویرایش ماده مصرفی در فرمول فعال' : 'افزودن ماده اولیه یا نیمه‌ساخته به فرمول فعال (BOM)'}
                                      </label>
                                      <SearchableSelect
                                        id="recipe-raw-select-premium"
                                        variant="dark"
                                        value={draftMaterialId}
                                        onChange={(val) => {
                                          setDraftMaterialId(val);
                                          if (!val) {
                                            setDraftMaterialExcludeWeight(false);
                                            return;
                                          }
                                          const normVal = normalizeAccountingCode(val);
                                          const existing = activeFormulaData?.ingredients.find(
                                            x => x.rawMaterialId === val || (normVal && normalizeAccountingCode(x.rawMaterialId) === normVal)
                                          );
                                          if (existing && existing.excludeFromBatchWeight !== undefined) {
                                            setDraftMaterialExcludeWeight(Boolean(existing.excludeFromBatchWeight));
                                          } else {
                                            const prof = resolveBatchMaterialProfile(val);
                                            setDraftMaterialExcludeWeight(isNonWeightConsumptionUnit(prof.consumptionUnit));
                                          }
                                        }}
                                        options={selectableMaterials}
                                        placeholder="-- کالا یا ماده مصرفی را انتخاب کنید --"
                                        searchPlaceholder="جستجو بر اساس نام، کد کالا یا کد حسابداری..."
                                      />
                                    </div>

                                    {/* Compact Selected Material Info + Edit Catalog Button (Inventory Audit Style) */}
                                    {selectedDraftMaterial && (
                                      <div className="bg-slate-900/90 border border-slate-800 px-3 py-2 rounded-xl flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[10.5px] text-slate-400">
                                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono">
                                          <span>کد: <strong className="text-slate-200">{toPersianDigits(selectedDraftMaterial.code || '-')}</strong></span>
                                          <span className="text-slate-700">|</span>
                                          <span>واحد اصلی: <strong className="text-slate-200 font-sans">{selectedDraftMaterial.unit}</strong></span>
                                          <span className="text-slate-700">|</span>
                                          <span>واحد مصرف: <strong className="text-cyan-300 font-sans">{activeDraftProfile.consumptionUnit}</strong></span>
                                          <span className="text-slate-700">|</span>
                                          <span>نرخ خرید: <strong className="text-emerald-400">{formatWithCommas(Math.round(selectedDraftMaterial.price))} ریال</strong></span>
                                          <span className="text-slate-700">|</span>
                                          <span>
                                            بسته‌بندی:{' '}
                                            <strong className="text-slate-200 font-sans">
                                              {selectedDraftMaterial.packageType}
                                              {!selectedDraftMaterial.isWip && selectedDraftMaterial.rawItem && (
                                                <span className="text-cyan-400 font-mono mr-1">
                                                  (×{toPersianDigits(selectedDraftMaterial.rawItem.weightPerPackage || 1)})
                                                </span>
                                              )}
                                            </strong>
                                          </span>
                                          <span className="text-slate-700">|</span>
                                          <span>
                                            کالیبراسیون:{' '}
                                            <strong className="text-amber-400 font-sans">
                                              ۱ {selectedDraftMaterial.unit === 'کیلویی' ? 'کیلو' : selectedDraftMaterial.unit} ={' '}
                                              <span className="font-mono">{toPersianDigits(activeConversionFactor)}</span>{' '}
                                              {activeDraftProfile.consumptionUnit}
                                            </strong>
                                          </span>
                                          {activeDraftProfile.standardWastePercent > 0 && (
                                            <>
                                              <span className="text-slate-700">|</span>
                                              <span>پرت استاندارد: <strong className="text-amber-400">{toPersianDigits(activeDraftProfile.standardWastePercent)}٪</strong></span>
                                            </>
                                          )}
                                        </div>

                                        {!selectedDraftMaterial.isWip && selectedDraftMaterial.rawItem ? (
                                          <button
                                            type="button"
                                            onClick={() => openInlineItemEditor(selectedDraftMaterial.rawItem!)}
                                            className="px-2.5 py-1 bg-slate-950 hover:bg-rose-950/50 text-rose-400 hover:text-rose-300 border border-slate-700/80 hover:border-rose-500/60 rounded-lg text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer shrink-0"
                                            title="ویرایش سریع شناسنامه و کالیبراسیون کالا"
                                          >
                                            <Edit className="h-3 w-3" />
                                            <span>ویرایش شناسنامه کالا</span>
                                          </button>
                                        ) : (
                                          <span className="px-2 py-0.5 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-[10px] font-bold shrink-0">
                                            کالای نیمه‌ساخته
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>

                                  {/* Cost-only / Non-weight BOM Toggle */}
                                  <label
                                    htmlFor="bom-exclude-weight-checkbox"
                                    className={`flex items-start gap-2.5 px-3 py-2.5 rounded-xl border transition-colors cursor-pointer select-none ${
                                      draftMaterialExcludeWeight
                                        ? 'bg-amber-950/25 border-amber-500/40 text-amber-200'
                                        : 'bg-slate-900/70 border-slate-800 text-slate-300 hover:border-slate-700'
                                    }`}
                                  >
                                    <input
                                      id="bom-exclude-weight-checkbox"
                                      type="checkbox"
                                      checked={draftMaterialExcludeWeight}
                                      onChange={(e) => setDraftMaterialExcludeWeight(e.target.checked)}
                                      className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-950 text-amber-500 focus:ring-amber-500/30 cursor-pointer shrink-0"
                                    />
                                    <div className="flex-1 text-right">
                                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                                        <span>عدم تأثیر وزنی در وزن فرمول (صرفاً ریالی)</span>
                                        {selectedDraftMaterial &&
                                          draftMaterialExcludeWeight &&
                                          isNonWeightConsumptionUnit(activeDraftProfile.consumptionUnit) && (
                                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[9.5px] font-bold">
                                              تشخیص خودکار برای واحد «{activeDraftProfile.consumptionUnit}»
                                            </span>
                                          )}
                                      </div>
                                      <p className="text-[10px] text-slate-400 mt-0.5 leading-relaxed">
                                        اقلامی مانند لیبل، برچسب یا بسته‌بندی در سرجمع وزن فرمول محصول لحاظ نمی‌شوند و صرفاً بهای ریالی آن‌ها به قیمت تمام‌شده اضافه می‌گردد.
                                      </p>
                                    </div>
                                  </label>

                                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                                    <div className="sm:col-span-7 lg:col-span-8">
                                      <label htmlFor="recipe-consumption-qty-premium" className="text-[11px] font-bold text-slate-300 block mb-1.5">
                                        مقدار مصرف ({selectedDraftMaterial ? activeDraftProfile.consumptionUnit : 'واحد مصرف کالا'})
                                      </label>
                                      <div className="relative">
                                        <input
                                          id="recipe-consumption-qty-premium"
                                          type="number"
                                          step="any"
                                          onFocus={handleFocus}
                                          className="w-full px-3 pl-16 py-2.5 border border-slate-800 rounded-xl text-xs font-mono bg-slate-900 text-white outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 h-10"
                                          placeholder={
                                            selectedDraftMaterial
                                              ? `مقدار مصرف بر حسب ${activeDraftProfile.consumptionUnit}`
                                              : 'مقدار مصرف به واحد کالیبره کالا'
                                          }
                                          value={draftMaterialQty || ''}
                                          onChange={(e) => setDraftMaterialQty(parseNumber(e.target.value))}
                                          min={0.0001}
                                          required
                                        />
                                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-cyan-400 pointer-events-none">
                                          {selectedDraftMaterial ? activeDraftProfile.consumptionUnit : 'واحد'}
                                        </span>
                                      </div>
                                    </div>

                                    <div className="sm:col-span-5 lg:col-span-4">
                                      {editingMaterialId ? (
                                        <div className="flex gap-2">
                                          <button
                                            type="submit"
                                            className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl px-3 text-xs font-bold transition-all cursor-pointer h-10 flex items-center justify-center gap-1.5"
                                          >
                                            <Check className="h-4 w-4" />
                                            <span>ثبت تغییرات</span>
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setEditingMaterialId(null);
                                              setDraftMaterialId('');
                                              setDraftMaterialQty(0);
                                              setDraftMaterialExcludeWeight(false);
                                            }}
                                            className="px-3 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all cursor-pointer h-10"
                                          >
                                            انصراف
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="submit"
                                          className="w-full bg-rose-600 hover:bg-rose-500 text-white rounded-xl px-4 text-xs font-bold transition-all cursor-pointer h-10 flex items-center justify-center gap-1.5"
                                        >
                                          <Plus className="h-4 w-4" />
                                          <span>افزودن به فرمول</span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                </form>

                                {/* BOM LIST TABLE (CustomerManagement table palette + inline row editing matching Batch table) */}
                                <div className="bg-slate-900/90 border border-slate-800 rounded-2xl shadow-lg overflow-x-auto">
                                  <table className="min-w-full text-right text-xs">
                                    <thead className="bg-slate-950/90 text-slate-400 border-b border-slate-800">
                                      <tr>
                                        <th className="px-3.5 py-3 text-[11px] font-bold">کد و نام ماده اولیه / نیمه‌ساخته</th>
                                        <th className="px-3 py-3 text-center text-[11px] font-bold">مقدار مصرف</th>
                                        <th className="px-3 py-3 text-left text-[11px] font-bold">نرخ مرجع (ریال)</th>
                                        <th className="px-3 py-3 text-left text-[11px] font-bold">بهای مصرف ردیف</th>
                                        <th className="px-3 py-3 text-center text-[11px] font-bold">عملیات</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-800/60 font-medium">
                                      {!activeFormulaData || activeFormulaData.ingredients.length === 0 ? (
                                        <tr>
                                          <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                                            هنوز ماده‌ای در فرمول فعال ثبت نشده است. از فرم بالا اضافه کنید یا از تب «بچ تولید و تبدیل به وزن هدف» منتقل نمایید.
                                          </td>
                                        </tr>
                                      ) : (
                                        <>
                                          {activeFormulaData.ingredients.map((ing, index) => {
                                            const isRowEditing = editingBomMatId === ing.rawMaterialId;
                                            const preferProd = !isRowEditing && isLinkedFormulaItem(ing);
                                            const resolved = resolveMaterialByKey(
                                              isRowEditing && editingBomSelectedMatId ? editingBomSelectedMatId : ing.rawMaterialId,
                                              preferProd ? { allowAnyProduct: true, preferProduct: true } : undefined
                                            );
                                            const item = resolved.item || resolved.wip;

                                            if (!item && !isRowEditing) {
                                              return (
                                                <tr key={`${ing.rawMaterialId}-${index}`} className="bg-amber-950/15 hover:bg-amber-950/25 transition-colors">
                                                  <td className="px-3.5 py-2.5">
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                      <span className="font-extrabold text-amber-300">کالا / ماده اولیه یافت نشد (حذف‌شده)</span>
                                                      <span className="bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[8.5px] px-1.5 py-0.5 rounded font-bold">
                                                        منتظر ثبت مجدد با همین کد
                                                      </span>
                                                    </div>
                                                    <div className="text-[9.5px] text-amber-400/80 font-mono">
                                                      کد معین ذخیره‌شده: {toPersianDigits(ing.rawMaterialId)}
                                                    </div>
                                                  </td>
                                                  <td className="px-3.5 py-2.5 text-center font-mono font-black text-rose-400">
                                                    {toPersianDigits(ing.quantity)}
                                                  </td>
                                                  <td className="px-3.5 py-2.5 text-left font-mono text-slate-500">۰</td>
                                                  <td className="px-3.5 py-2.5 text-left font-mono font-black text-slate-500">۰ ریال</td>
                                                  <td className="px-3.5 py-2.5 text-center">
                                                    <div className="flex items-center justify-center gap-1">
                                                      <button
                                                        type="button"
                                                        onClick={() =>
                                                          handleStartInlineEditBom(
                                                            ing.rawMaterialId,
                                                            '',
                                                            ing.quantity,
                                                            ing.excludeFromBatchWeight
                                                          )
                                                        }
                                                        className="p-1.5 bg-slate-800 hover:bg-slate-700 text-amber-400 rounded-lg transition-colors cursor-pointer"
                                                        title="جایگزینی و ویرایش ردیف"
                                                      >
                                                        <Edit className="h-3.5 w-3.5" />
                                                      </button>
                                                      <button
                                                        type="button"
                                                        onClick={() => deleteIngredient(ing.rawMaterialId)}
                                                        className="p-1.5 bg-slate-800 hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 rounded-lg transition-colors cursor-pointer"
                                                        title="حذف ردیف"
                                                      >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                      </button>
                                                    </div>
                                                  </td>
                                                </tr>
                                              );
                                            }

                                            const isWipItem = resolved.isWip;
                                            let itemPrice = 0;
                                            let consumptionUnit = 'گرم/عدد';
                                            let factor = 1;
                                            let wasteMultiplier = 1;
                                            let standardWastePercent = 0;
                                            let displayPricePerUnit = '';

                                            if (isWipItem && resolved.wip) {
                                              itemPrice = fullCalculatedCOGSMap[resolved.wip.id]?.totalCOGSPrice || resolved.wip.cogsPrice || 0;
                                              consumptionUnit = resolved.wip.unit === 'کیلو' ? 'گرم' : 'عدد';
                                              factor = resolved.wip.unit === 'کیلو' ? 1000 : 1;
                                              displayPricePerUnit = `هر ${resolved.wip.unit === 'کیلو' ? 'کیلو' : 'عدد'}`;
                                            } else if (resolved.item) {
                                              itemPrice = resolved.item.price;
                                              const profile = resolveItemCogsProfile(resolved.item, findMaterialConversion(isRowEditing ? editingBomSelectedMatId : ing.rawMaterialId, resolved.item));
                                              factor = profile.factor;
                                              consumptionUnit = profile.consumptionUnit;
                                              wasteMultiplier = profile.wasteMultiplier;
                                              standardWastePercent = profile.standardWastePercent;
                                              displayPricePerUnit = `هر ${resolved.item.unit === 'کیلویی' ? 'کیلو' : resolved.item.unit}`;
                                            }

                                            const displayQty = isRowEditing ? (Number(editingBomQty) || 0) : ing.quantity;
                                            const unitPrice = factor > 0 ? (itemPrice / factor) * wasteMultiplier : 0;
                                            const cost = displayQty * unitPrice;
                                            const canonicalMatKey = item ? getMaterialFormulaKey(item) : ing.rawMaterialId;

                                            const isExcludedFromWeight = Boolean(ing.excludeFromBatchWeight);

                                            return (
                                              <tr
                                                key={`${ing.rawMaterialId}-${index}`}
                                                className={`hover:bg-slate-800/50 transition-colors ${isExcludedFromWeight ? 'bg-amber-950/10' : ''}`}
                                              >
                                                <td className="px-3.5 py-2.5">
                                                  {isRowEditing ? (
                                                    <div className="min-w-[220px] text-right space-y-2" dir="rtl">
                                                      <SearchableSelect
                                                        id={`bom-edit-mat-select-${ing.rawMaterialId}`}
                                                        variant="dark"
                                                        usePortal
                                                        value={editingBomSelectedMatId}
                                                        onChange={(val) => {
                                                          setEditingBomSelectedMatId(val);
                                                          if (val) {
                                                            const prof = resolveBatchMaterialProfile(val);
                                                            setEditingBomExcludeWeight(
                                                              isNonWeightConsumptionUnit(prof.consumptionUnit)
                                                            );
                                                          }
                                                        }}
                                                        options={selectableMaterials}
                                                        placeholder="-- انتخاب ماده مصرفی --"
                                                        searchPlaceholder="جستجو بر اساس نام یا کد..."
                                                      />
                                                      <label className="flex items-center gap-1.5 text-[10px] font-bold text-amber-300 cursor-pointer select-none">
                                                        <input
                                                          type="checkbox"
                                                          checked={editingBomExcludeWeight}
                                                          onChange={(e) => setEditingBomExcludeWeight(e.target.checked)}
                                                          className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-amber-500 cursor-pointer"
                                                        />
                                                        <span>عدم تأثیر وزنی در وزن فرمول (صرفاً ریالی)</span>
                                                      </label>
                                                    </div>
                                                  ) : item ? (
                                                    <>
                                                      <div className="flex items-center gap-1.5 flex-wrap">
                                                        <span className="font-extrabold text-slate-100">{item.name}</span>
                                                        {isWipItem && (
                                                          <span className="bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 text-[8.5px] px-1.5 py-0.5 rounded font-bold">
                                                            نیمه‌ساخته
                                                          </span>
                                                        )}
                                                        {isExcludedFromWeight && (
                                                          <span className="bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[8.5px] px-1.5 py-0.5 rounded font-bold">
                                                            صرفاً ریالی (بدون اثر وزنی)
                                                          </span>
                                                        )}
                                                        {standardWastePercent > 0 && (
                                                          <span className="bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[8.5px] px-1.5 py-0.5 rounded font-bold">
                                                            پرت {toPersianDigits(standardWastePercent)}٪
                                                          </span>
                                                        )}
                                                        {!item.accountId && (
                                                          <span className="bg-amber-500/10 text-amber-300 border border-amber-500/20 text-[8.5px] px-1 rounded font-bold">
                                                            فاقد معین
                                                          </span>
                                                        )}
                                                      </div>
                                                      <div className="text-[9.5px] text-slate-500 font-mono">
                                                        کد: {toPersianDigits(item.code || '-')} | معین: {toPersianDigits(item.accountId || 'ثبت‌نشده')}
                                                      </div>
                                                    </>
                                                  ) : null}
                                                </td>
                                                <td className="px-3 py-2.5 text-center font-mono font-black text-rose-400 whitespace-nowrap">
                                                  {isRowEditing ? (
                                                    <div className="flex items-center justify-center gap-1.5" dir="ltr">
                                                      <span className="text-[10px] text-cyan-400 font-sans font-bold">{consumptionUnit}</span>
                                                      <input
                                                        type="number"
                                                        step="any"
                                                        min={0.0001}
                                                        onFocus={handleFocus}
                                                        className="w-24 py-1 px-2 border border-rose-500 rounded-lg text-xs font-mono bg-slate-950 text-white outline-none text-center"
                                                        value={editingBomQty}
                                                        onChange={(e) => setEditingBomQty(e.target.value === '' ? '' : Math.abs(parseFloat(e.target.value)))}
                                                        autoFocus
                                                        onKeyDown={(e) => {
                                                          if (e.key === 'Enter') {
                                                            e.preventDefault();
                                                            handleSaveInlineEditBom(ing.rawMaterialId);
                                                          } else if (e.key === 'Escape') {
                                                            handleCancelInlineEditBom();
                                                          }
                                                        }}
                                                      />
                                                    </div>
                                                  ) : (
                                                    <>
                                                      {formatBatchQtyValue(ing.quantity)}{' '}
                                                      <span className="font-sans text-[10.5px] font-bold">{consumptionUnit}</span>
                                                    </>
                                                  )}
                                                </td>
                                                <td className="px-3 py-2.5 text-left font-mono text-slate-300 whitespace-nowrap">
                                                  {formatWithCommas(Math.round(itemPrice))}{' '}
                                                  <span className="text-[9.5px] text-slate-500">{displayPricePerUnit}</span>
                                                </td>
                                                <td className="px-3 py-2.5 text-left font-mono font-black text-emerald-400 whitespace-nowrap">
                                                  {formatWithCommas(Math.round(cost))}{' '}
                                                  <span className="text-[9.5px] text-slate-500 font-normal">ریال</span>
                                                </td>
                                                <td className="px-3 py-2.5 text-center whitespace-nowrap">
                                                  {isRowEditing ? (
                                                    <div className="flex items-center justify-center gap-1">
                                                      <button
                                                        type="button"
                                                        onClick={() => handleSaveInlineEditBom(ing.rawMaterialId)}
                                                        className="p-1.5 bg-slate-800 hover:bg-emerald-950 text-emerald-400 rounded-lg transition-colors cursor-pointer"
                                                        title="ذخیره تغییرات ردیف"
                                                      >
                                                        <Check className="h-3.5 w-3.5" />
                                                      </button>
                                                      <button
                                                        type="button"
                                                        onClick={handleCancelInlineEditBom}
                                                        className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-400 rounded-lg transition-colors cursor-pointer"
                                                        title="انصراف"
                                                      >
                                                        <X className="h-3.5 w-3.5" />
                                                      </button>
                                                    </div>
                                                  ) : (
                                                    <div className="flex items-center justify-center gap-1">
                                                      <button
                                                        type="button"
                                                        onClick={() =>
                                                          handleStartInlineEditBom(
                                                            ing.rawMaterialId,
                                                            canonicalMatKey,
                                                            ing.quantity,
                                                            ing.excludeFromBatchWeight
                                                          )
                                                        }
                                                        className="p-1.5 bg-slate-800 hover:bg-slate-700 text-amber-400 rounded-lg transition-colors cursor-pointer"
                                                        title="ویرایش کالا و مقدار مصرف در همین ردیف"
                                                      >
                                                        <Edit className="h-3.5 w-3.5" />
                                                      </button>
                                                      <button
                                                        type="button"
                                                        onClick={() => deleteIngredient(ing.rawMaterialId)}
                                                        className="p-1.5 bg-slate-800 hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 rounded-lg transition-colors cursor-pointer"
                                                        title="حذف ردیف"
                                                      >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                      </button>
                                                    </div>
                                                  )}
                                                </td>
                                              </tr>
                                            );
                                          })}

                                          {/* BOM Summary Total Row */}
                                          {(() => {
                                            const totalWeight = activeFormulaData.ingredients.reduce(
                                              (sum, ing) => sum + getBatchWeightContributionGrams(ing),
                                              0
                                            );
                                            const nonWeightBomCount = activeFormulaData.ingredients.filter(
                                              ing => ing.excludeFromBatchWeight
                                            ).length;

                                            const totalCost = activeFormulaData.ingredients.reduce((sum, ing) => {
                                              const resolved = resolveMaterialByKey(ing.rawMaterialId);
                                              const item = resolved.item || resolved.wip;
                                              if (!item) return sum;
                                              let itemPrice = 0;
                                              let factor = 1;
                                              let wasteMultiplier = 1;
                                              if (resolved.isWip && resolved.wip) {
                                                itemPrice = fullCalculatedCOGSMap[resolved.wip.id]?.totalCOGSPrice || resolved.wip.cogsPrice || 0;
                                                factor = resolved.wip.unit === 'کیلو' ? 1000 : 1;
                                              } else if (resolved.item) {
                                                itemPrice = resolved.item.price;
                                                const profile = resolveItemCogsProfile(resolved.item, findMaterialConversion(ing.rawMaterialId, resolved.item));
                                                factor = profile.factor;
                                                wasteMultiplier = profile.wasteMultiplier;
                                              }
                                              const unitPrice = factor > 0 ? (itemPrice / factor) * wasteMultiplier : 0;
                                              return sum + Math.round(ing.quantity * unitPrice);
                                            }, 0);

                                            return (
                                              <tr className="bg-slate-950/90 font-black border-t border-slate-800">
                                                <td className="px-3.5 py-3 text-slate-200 text-xs">
                                                  <div className="flex flex-wrap items-center gap-2">
                                                    <span>سرجمع فرمول فعال (BOM)</span>
                                                    {nonWeightBomCount > 0 && (
                                                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[9.5px] font-bold">
                                                        + {toPersianDigits(nonWeightBomCount)} قلم صرفاً ریالی
                                                      </span>
                                                    )}
                                                  </div>
                                                </td>
                                                <td className="px-3 py-3 text-center">
                                                  {totalWeight > 0 ? (
                                                    <span className="bg-rose-500/15 text-rose-300 border border-rose-500/30 px-2.5 py-1 rounded-lg font-mono text-xs inline-block">
                                                      {toPersianDigits(totalWeight.toFixed(totalWeight % 1 === 0 ? 0 : 2))} گرم
                                                    </span>
                                                  ) : (
                                                    <span className="text-slate-500 font-mono">-</span>
                                                  )}
                                                </td>
                                                <td className="px-3 py-3 text-left text-slate-500 font-normal">-</td>
                                                <td className="px-3 py-3 text-left">
                                                  <span className="bg-emerald-950/60 border border-emerald-500/30 px-3 py-1 rounded-lg font-mono text-xs text-emerald-300 inline-block">
                                                    {formatWithCommas(Math.round(totalCost))} ریال
                                                  </span>
                                                </td>
                                                <td className="px-3 py-3 text-center text-slate-500 font-normal">-</td>
                                              </tr>
                                            );
                                          })()}
                                        </>
                                      )}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            )}

                            {/* TAB 2: PERSISTENT PRODUCTION BATCH & NON-DESTRUCTIVE CONVERSION */}
                            {formulaWorkspaceTab === 'batch' && (
                              <div className="p-4 space-y-4">
                                {/* Compact Batch Header + Quick Actions */}
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-slate-950/70 border border-slate-800/80 px-3.5 py-2.5 rounded-2xl">
                                  <h4 className="text-xs font-black text-slate-100 flex items-center gap-1.5">
                                    <Scale className="h-4 w-4 text-rose-400 shrink-0" />
                                    <span>فرمول بچ تولید</span>
                                  </h4>

                                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => setShowWorkshopModal(true)}
                                      className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1.5"
                                    >
                                      <Layers className="h-3.5 w-3.5" />
                                      <span>ویرایش / ورود چندمرحله‌ای بچ (تمام‌صفحه)</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={handleSaveBatchSpecExplicit}
                                      className="px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1.5"
                                    >
                                      <Save className="h-3.5 w-3.5" />
                                      <span>ذخیره اطلاعات بچ</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={handleLoadIngredientsFromActive}
                                      className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-cyan-400 border border-slate-800 hover:border-cyan-500/40 rounded-xl text-[11px] font-bold transition-all cursor-pointer"
                                    >
                                      بارگذاری از فرمول فعال
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setShowCopyBatchDrawer(prev => !prev)}
                                      className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1.5 border ${
                                        showCopyBatchDrawer
                                          ? 'bg-cyan-600/20 text-cyan-300 border-cyan-500/40'
                                          : 'bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-800 hover:border-cyan-500/40'
                                      }`}
                                    >
                                      <Copy className="h-3.5 w-3.5 text-cyan-400" />
                                      <span>کپی بچ تولید</span>
                                    </button>
                                    {batchIngredients.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={handleClearBatchSpec}
                                        className="px-3 py-1.5 bg-slate-900 hover:bg-rose-950/50 text-slate-300 hover:text-rose-300 border border-slate-800 hover:border-rose-500/40 rounded-xl text-[11px] font-bold transition-all cursor-pointer"
                                      >
                                        پاکسازی بچ
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {/* Saved Multi-Stage Summary Card (keeps Batch tab and Workshop modal strictly in sync) */}
                                {selectedProductData && activeFormulaData && hasMultiStageConfig(activeFormulaData) && (() => {
                                  const msSummary = calculateMultiStageFormula({
                                    formula: activeFormulaData,
                                    product: selectedProductData,
                                    items: rawItems,
                                    products,
                                    conversions,
                                    wipCostMap: Object.fromEntries(
                                      Object.entries(fullCalculatedCOGSMap).map(([pid, v]) => [pid, (v as { totalCOGSPrice: number }).totalCOGSPrice])
                                    ),
                                    wipMaterialCostMap: Object.fromEntries(
                                      Object.entries(fullCalculatedCOGSMap).map(([pid, v]) => [pid, (v as { materialCost: number }).materialCost])
                                    ),
                                    formulas,
                                    periodId: activePeriodId,
                                    resolveRawPrice: resolveEffectiveRawPrice,
                                  });
                                  const isUnitProd = selectedProductData.unit === 'عدد';
                                  const targetW = activeFormulaData.batchSpec?.targetWeight || 1000;
                                  return (
                                    <div className="rounded-2xl border border-indigo-500/35 bg-indigo-950/25 p-3.5 space-y-3">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                          <Layers className="h-4 w-4 text-indigo-400 shrink-0" />
                                          <div>
                                            <div className="text-xs font-black text-indigo-200">
                                              خلاصه مراحل فرمولاسیون چندمرحله‌ای ({toPersianDigits(msSummary.stages.length)} مرحله)
                                            </div>
                                            <div className="text-[10.5px] text-indigo-300/80 tabular-nums">
                                              {isUnitProd
                                                ? `مبنای فرمول: ۱ عدد · خروجی سالم بچ: ${toPersianDigits(msSummary.finalOutputQty || 0)} عدد`
                                                : `وزن هدف فرمول: ${formatWithCommas(Math.round(targetW))} گرم · خروجی سالم بچ: ${formatWithCommas(Math.round(msSummary.finalOutputWeight))} گرم`}
                                              {msSummary.packagingCost > 0 && (
                                                <> · بسته‌بندی (فقط ریالی): {formatWithCommas(Math.round(msSummary.packagingCost))} ریال</>
                                              )}
                                            </div>
                                          </div>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() => setShowWorkshopModal(true)}
                                          className="px-3 py-1.5 rounded-xl bg-indigo-600/90 hover:bg-indigo-500 text-white text-[11px] font-bold transition-colors cursor-pointer flex items-center gap-1.5"
                                        >
                                          <Edit className="h-3.5 w-3.5" />
                                          <span>ویرایش مراحل در مودال تمام‌صفحه</span>
                                        </button>
                                      </div>

                                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 tabular-nums">
                                        {msSummary.stages.map((st, idx) => (
                                          <div
                                            key={st.stageId}
                                            className="rounded-xl bg-slate-950/70 border border-slate-800/90 p-2.5 text-[11px] space-y-1"
                                          >
                                            <div className="font-black text-slate-100 truncate">
                                              {toPersianDigits(idx + 1)}. {st.stageName}
                                            </div>
                                            <div className="flex justify-between text-slate-400">
                                              <span>ورودی:</span>
                                              <span className="text-slate-200">{formatWithCommas(Math.round(st.inputWeight))} گرم</span>
                                            </div>
                                            <div className="flex justify-between text-slate-400">
                                              <span>خروجی سالم:</span>
                                              <span className="text-emerald-400 font-bold">
                                                {isUnitProd && st.outputQty > 0
                                                  ? `${toPersianDigits(st.outputQty)} عدد (${formatWithCommas(Math.round(st.outputWeight))} گرم)`
                                                  : `${formatWithCommas(Math.round(st.outputWeight))} گرم`}
                                              </span>
                                            </div>
                                            <div className="flex justify-between text-slate-400">
                                              <span>افت طبیعی / ضایعات:</span>
                                              <span className="text-sky-300">
                                                {formatWithCommas(Math.round(st.naturalLossWeight))} گرم ({toPersianDigits(st.naturalLossPercent.toFixed(1))}٪)
                                                {st.scrapWeight > 0 && (
                                                  <span className="text-amber-300">
                                                    {' '}/ {formatWithCommas(Math.round(st.scrapWeight))} گرم
                                                  </span>
                                                )}
                                              </span>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  );
                                })()}

                                {/* Inline Copy Batch From Another Product Drawer */}
                                {showCopyBatchDrawer && (
                                  <div className="bg-slate-900 p-3.5 rounded-xl border border-cyan-500/30 space-y-2.5">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-[11px] font-bold text-cyan-300 flex items-center gap-1.5">
                                        <Copy className="h-3.5 w-3.5" />
                                        کپی بچ تولید از کالای دیگر
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setShowCopyBatchDrawer(false)}
                                        className="p-1 text-slate-400 hover:text-white cursor-pointer"
                                        title="بستن"
                                      >
                                        <X className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                    {batchIngredients.length > 0 && (
                                      <p className="text-[10.5px] text-amber-300/90">
                                        این کالا هم‌اکنون دارای بچ تولید است؛ با اجرای کپی، ابتدا بچ فعلی پاکسازی و سپس بچ انتخاب‌شده جایگزین می‌شود (وزن هدف فعلی حفظ می‌گردد).
                                      </p>
                                    )}
                                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                                      <div className="flex-1">
                                        <SearchableSelect
                                          id="copy-batch-source-select"
                                          variant="dark"
                                          value={copyBatchSourceProductId}
                                          onChange={(val) => setCopyBatchSourceProductId(val)}
                                          options={sourceProductsForBatchCopy.map(({ product: p, batchCount: bCount, outputWeight: outW }) => ({
                                            value: p.id,
                                            label: `${p.code} | ${p.name} (${toPersianDigits(bCount)} ماده در بچ${outW ? ` · خروجی ${toPersianDigits(formatWithCommas(outW))} گرم` : ''})`,
                                          }))}
                                          placeholder={
                                            sourceProductsForBatchCopy.length > 0
                                              ? '-- انتخاب کالای دارای بچ تولید --'
                                              : 'هیچ کالای دیگری دارای بچ تولید ثبت‌شده نیست'
                                          }
                                          searchPlaceholder="جستجو بر اساس نام یا کد کالا..."
                                        />
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => handleCopyBatchFromProduct(copyBatchSourceProductId)}
                                        disabled={!copyBatchSourceProductId}
                                        className={`px-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 shrink-0 ${
                                          copyBatchSourceProductId
                                            ? 'bg-cyan-600 hover:bg-cyan-500 text-white cursor-pointer'
                                            : 'bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed'
                                        }`}
                                      >
                                        <Copy className="h-3.5 w-3.5" />
                                        <span>{batchIngredients.length > 0 ? 'پاکسازی و کپی بچ' : 'کپی بچ تولید'}</span>
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {/* Inline Feedback Banner */}
                                {batchFeedback && (
                                  <div
                                    className={`px-3.5 py-2.5 rounded-xl border text-xs font-bold flex flex-wrap items-center justify-between gap-2 ${
                                      batchFeedback.type === 'applied'
                                        ? 'bg-emerald-950/35 border-emerald-500/40 text-emerald-300'
                                        : batchFeedback.type === 'saved'
                                        ? 'bg-cyan-950/35 border-cyan-500/40 text-cyan-200'
                                        : 'bg-amber-950/35 border-amber-500/40 text-amber-300'
                                    }`}
                                  >
                                    <div className="flex items-center gap-2">
                                      {batchFeedback.type === 'info' ? (
                                        <AlertCircle className="h-4 w-4 shrink-0" />
                                      ) : (
                                        <CheckCircle className="h-4 w-4 shrink-0" />
                                      )}
                                      <span>{batchFeedback.text}</span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      {batchFeedback.type === 'applied' && (
                                        <button
                                          type="button"
                                          onClick={() => setFormulaWorkspaceTab('bom')}
                                          className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer"
                                        >
                                          مشاهده فرمولاسیون فعال
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => setBatchFeedback(null)}
                                        className="p-1 opacity-75 hover:opacity-100 cursor-pointer"
                                        title="بستن"
                                      >
                                        <X className="h-3.5 w-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {/* Conversion Parameters Bar (3 Strictly Aligned Auto-Saving Fields: Output Weight | Wastage % | Target Dough Weight) */}
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-950/70 p-3.5 rounded-2xl border border-slate-800/80 items-start">
                                  {/* Field 1 (Right): Final Batch Output Weight */}
                                  <div className="flex flex-col">
                                    <label className="h-5 flex items-center text-[11px] font-bold text-slate-300 mb-1.5 whitespace-nowrap truncate">
                                      وزن خروجی نهایی بچ (گرم)
                                    </label>
                                    <div className="relative">
                                      <input
                                        type="number"
                                        step="any"
                                        className="w-full h-10 px-3 pl-12 border border-slate-800 rounded-xl text-xs font-mono bg-slate-900 text-white outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                                        placeholder={
                                          totalBatchWeight > 0
                                            ? `خودکار: ${toPersianDigits(totalBatchWeight)}`
                                            : 'خالی = جمع وزن بچ'
                                        }
                                        value={batchOutputWeight}
                                        onChange={(e) => {
                                          const nextVal: number | '' = e.target.value === '' ? '' : Math.abs(parseFloat(e.target.value));
                                          setBatchOutputWeight(nextVal);
                                          schedulePersistBatchSpec(batchIngredients, nextVal, batchWastagePercent, batchTargetWeight);
                                        }}
                                        onBlur={flushPendingBatchSpecSave}
                                      />
                                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-500">گرم</span>
                                    </div>
                                    <p className="text-[9.5px] text-slate-500 mt-1.5 leading-relaxed">
                                      {isAutoOutputWeight
                                        ? `مبنای خودکار: مجموع وزن مؤثر بچ (${toPersianDigits(Number(totalBatchWeight.toFixed(2)))} گرم)`
                                        : 'مبنای خروجی دستی برای محاسبه سهم وزنی و تبدیل'}
                                    </p>
                                  </div>

                                  {/* Field 2 (Middle): Baking Loss / Wastage % */}
                                  <div className="flex flex-col">
                                    <label className="h-5 flex items-center text-[11px] font-bold text-slate-300 mb-1.5 whitespace-nowrap truncate">
                                      درصد افت پخت / ضایعات (%)
                                    </label>
                                    <div className="relative">
                                      <input
                                        type="number"
                                        step="any"
                                        className="w-full h-10 px-3 pl-12 border border-slate-800 rounded-xl text-xs font-mono bg-slate-900 text-white outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                                        placeholder="مثلاً ۱۰ یا ۵"
                                        value={batchWastagePercent}
                                        onChange={(e) => {
                                          const nextVal: number | '' = e.target.value === '' ? '' : Math.abs(parseFloat(e.target.value));
                                          setBatchWastagePercent(nextVal);
                                          schedulePersistBatchSpec(batchIngredients, batchOutputWeight, nextVal, batchTargetWeight);
                                        }}
                                        onBlur={flushPendingBatchSpecSave}
                                      />
                                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-500">درصد</span>
                                    </div>
                                    <p className="text-[9.5px] text-slate-500 mt-1.5 leading-relaxed">
                                      فقط روی اقلام وزنی در ستون نهایی تبدیل‌شده اعمال می‌شود
                                    </p>
                                  </div>

                                  {/* Field 3 (Left): Target / Dough Weight */}
                                  <div className="flex flex-col">
                                    <label className="h-5 flex items-center text-[11px] font-bold text-slate-300 mb-1.5 whitespace-nowrap truncate">
                                      وزن چانه / کالای هدف (گرم)
                                    </label>
                                    <div className="relative">
                                      <input
                                        type="number"
                                        step="any"
                                        className="w-full h-10 px-3 pl-12 border border-emerald-500/40 rounded-xl text-xs font-mono bg-slate-900 text-emerald-300 font-bold outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                                        placeholder={String(selectedProductData?.weight || 1000)}
                                        value={batchTargetWeight}
                                        onChange={(e) => {
                                          const nextVal: number | '' = e.target.value === '' ? '' : Math.abs(parseFloat(e.target.value));
                                          setBatchTargetWeight(nextVal);
                                          schedulePersistBatchSpec(batchIngredients, batchOutputWeight, batchWastagePercent, nextVal);
                                        }}
                                        onBlur={flushPendingBatchSpecSave}
                                      />
                                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-slate-500">گرم</span>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 mt-1.5 text-[9.5px] text-slate-500">
                                      <span>وزن کاتالوگ: {toPersianDigits(selectedProductData?.weight || 0)} گرم</span>
                                      {typeof batchTargetWeight === 'number' &&
                                        batchTargetWeight > 0 &&
                                        batchTargetWeight !== (selectedProductData?.weight || 0) && (
                                          <button
                                            type="button"
                                            onClick={() => handleSyncBatchTargetWeightToCatalog(batchTargetWeight)}
                                            className="text-cyan-400 hover:text-cyan-300 font-bold underline cursor-pointer shrink-0"
                                            title="ذخیره این مقدار به عنوان وزن کاتالوگ محصول"
                                          >
                                            ثبت در کاتالوگ
                                          </button>
                                        )}
                                    </div>
                                  </div>
                                </div>

                                {/* Add Material to Production Batch (Full-width Combobox + Material Info Bar + Qty & Add Button below) */}
                                <div className="space-y-3 bg-slate-950/70 p-3.5 sm:p-4 rounded-2xl border border-slate-800/80">
                                  <div className="w-full text-right space-y-2">
                                    <div>
                                      <label htmlFor="batch-material-select" className="text-[11px] font-bold text-slate-300 block mb-1.5">
                                        انتخاب ماده اولیـه یا کالای نیمه‌ساخته ورودی بچ تولید
                                      </label>
                                      <SearchableSelect
                                        id="batch-material-select"
                                        variant="dark"
                                        value={batchDraftMaterialId}
                                        onChange={(val) => {
                                          setBatchDraftMaterialId(val);
                                          if (!val) {
                                            setBatchDraftExcludeWeight(false);
                                            return;
                                          }
                                          const existing = batchIngredients.find(item => item.rawMaterialId === val);
                                          if (existing) {
                                            setBatchDraftExcludeWeight(Boolean(existing.excludeFromBatchWeight));
                                          } else {
                                            const prof = resolveBatchMaterialProfile(val);
                                            setBatchDraftExcludeWeight(isNonWeightConsumptionUnit(prof.consumptionUnit));
                                          }
                                        }}
                                        options={selectableMaterials}
                                        placeholder="-- کالا یا ماده مصرفی را انتخاب کنید --"
                                        searchPlaceholder="جستجو بر اساس نام، کد کالا یا کد حسابداری..."
                                        className="w-full"
                                      />
                                    </div>

                                    {/* Compact Selected Material Info + Edit Catalog Button (Inventory Audit Style) */}
                                    {selectedBatchDraftMaterial && (
                                      <div className="bg-slate-900/90 border border-slate-800 px-3 py-2 rounded-xl flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[10.5px] text-slate-400">
                                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono">
                                          <span>کد: <strong className="text-slate-200">{toPersianDigits(selectedBatchDraftMaterial.code || '-')}</strong></span>
                                          <span className="text-slate-700">|</span>
                                          <span>واحد اصلی: <strong className="text-slate-200 font-sans">{selectedBatchDraftMaterial.unit}</strong></span>
                                          <span className="text-slate-700">|</span>
                                          <span>واحد مصرف: <strong className="text-cyan-300 font-sans">{activeBatchDraftProfile.consumptionUnit}</strong></span>
                                          <span className="text-slate-700">|</span>
                                          <span>نرخ خرید: <strong className="text-emerald-400">{formatWithCommas(Math.round(selectedBatchDraftMaterial.price))} ریال</strong></span>
                                          <span className="text-slate-700">|</span>
                                          <span>
                                            بسته‌بندی:{' '}
                                            <strong className="text-slate-200 font-sans">
                                              {selectedBatchDraftMaterial.packageType}
                                              {!selectedBatchDraftMaterial.isWip && selectedBatchDraftMaterial.rawItem && (
                                                <span className="text-cyan-400 font-mono mr-1">
                                                  (×{toPersianDigits(selectedBatchDraftMaterial.rawItem.weightPerPackage || 1)})
                                                </span>
                                              )}
                                            </strong>
                                          </span>
                                          <span className="text-slate-700">|</span>
                                          <span>
                                            کالیبراسیون:{' '}
                                            <strong className="text-amber-400 font-sans">
                                              ۱ {selectedBatchDraftMaterial.unit === 'کیلویی' ? 'کیلو' : selectedBatchDraftMaterial.unit} ={' '}
                                              <span className="font-mono">{toPersianDigits(activeBatchDraftProfile.factor)}</span>{' '}
                                              {activeBatchDraftProfile.consumptionUnit}
                                            </strong>
                                          </span>
                                          {activeBatchDraftProfile.standardWastePercent > 0 && (
                                            <>
                                              <span className="text-slate-700">|</span>
                                              <span>پرت استاندارد: <strong className="text-amber-400">{toPersianDigits(activeBatchDraftProfile.standardWastePercent)}٪</strong></span>
                                            </>
                                          )}
                                        </div>

                                        {!selectedBatchDraftMaterial.isWip && selectedBatchDraftMaterial.rawItem ? (
                                          <button
                                            type="button"
                                            onClick={() => openInlineItemEditor(selectedBatchDraftMaterial.rawItem!)}
                                            className="px-2.5 py-1 bg-slate-950 hover:bg-rose-950/50 text-rose-400 hover:text-rose-300 border border-slate-700/80 hover:border-rose-500/60 rounded-lg text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer shrink-0"
                                            title="ویرایش سریع شناسنامه و کالیبراسیون کالا"
                                          >
                                            <Edit className="h-3 w-3" />
                                            <span>ویرایش شناسنامه کالا</span>
                                          </button>
                                        ) : (
                                          <span className="px-2 py-0.5 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-[10px] font-bold shrink-0">
                                            کالای نیمه‌ساخته
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>

                                  {/* Cost-only / Non-weight Batch Toggle */}
                                  <label
                                    htmlFor="batch-exclude-weight-checkbox"
                                    className={`flex items-start gap-2.5 px-3 py-2.5 rounded-xl border transition-colors cursor-pointer select-none ${
                                      batchDraftExcludeWeight
                                        ? 'bg-amber-950/25 border-amber-500/40 text-amber-200'
                                        : 'bg-slate-900/70 border-slate-800 text-slate-300 hover:border-slate-700'
                                    }`}
                                  >
                                    <input
                                      id="batch-exclude-weight-checkbox"
                                      type="checkbox"
                                      checked={batchDraftExcludeWeight}
                                      onChange={(e) => setBatchDraftExcludeWeight(e.target.checked)}
                                      className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-950 text-amber-500 focus:ring-amber-500/30 cursor-pointer shrink-0"
                                    />
                                    <div className="flex-1 text-right">
                                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                                        <span>عدم تأثیر وزنی در وزن بچ تولید (صرفاً ریالی)</span>
                                        {selectedBatchDraftMaterial &&
                                          batchDraftExcludeWeight &&
                                          isNonWeightConsumptionUnit(activeBatchDraftProfile.consumptionUnit) && (
                                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[9.5px] font-bold">
                                              تشخیص خودکار برای واحد «{activeBatchDraftProfile.consumptionUnit}»
                                            </span>
                                          )}
                                      </div>
                                      <p className="text-[10px] text-slate-400 mt-0.5 leading-relaxed">
                                        اقلامی مانند لیبل، برچسب یا بسته‌بندی در جمع وزن بچ و درصد افت پخت لحاظ نمی‌شوند، اما متناسب با نسبت وزن هدف به وزن بچ در بهای تمام‌شده ریالی محاسبه می‌گردند.
                                      </p>
                                    </div>
                                  </label>

                                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                                    <div className="sm:col-span-8 lg:col-span-9 text-right">
                                      <label htmlFor="batch-material-qty-input" className="text-[11px] font-bold text-slate-300 block mb-1.5">
                                        مقدار مصرف واقعی در این بچ ({selectedBatchDraftMaterial ? activeBatchDraftProfile.consumptionUnit : 'واحد مصرف کالا'})
                                      </label>
                                      <div className="relative">
                                        <input
                                          id="batch-material-qty-input"
                                          type="number"
                                          step="any"
                                          className="w-full px-3 pl-16 border border-slate-800 rounded-xl text-xs font-mono bg-slate-900 text-white outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 h-10"
                                          placeholder={
                                            selectedBatchDraftMaterial
                                              ? `مقدار مصرف واقعی در بچ بر حسب ${activeBatchDraftProfile.consumptionUnit}`
                                              : 'مقدار مصرف واقعی در بچ بر حسب واحد مصرف کالا'
                                          }
                                          value={batchDraftQty}
                                          onChange={(e) => setBatchDraftQty(e.target.value === '' ? '' : Math.abs(parseFloat(e.target.value)))}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                              e.preventDefault();
                                              handleAddBatchIngredient();
                                            }
                                          }}
                                        />
                                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[10px] font-bold text-cyan-400 pointer-events-none">
                                          {selectedBatchDraftMaterial ? activeBatchDraftProfile.consumptionUnit : 'واحد'}
                                        </span>
                                      </div>
                                    </div>

                                    <div className="sm:col-span-4 lg:col-span-3">
                                      <button
                                        type="button"
                                        onClick={handleAddBatchIngredient}
                                        className="w-full bg-rose-600 hover:bg-rose-500 text-white rounded-xl px-4 text-xs font-bold transition-all cursor-pointer h-10 flex items-center justify-center gap-1.5 whitespace-nowrap"
                                      >
                                        <Plus className="h-4 w-4 shrink-0" />
                                        <span>
                                          {batchIngredients.some(item => item.rawMaterialId === batchDraftMaterialId)
                                            ? 'به‌روزرسانی مقدار'
                                            : 'افزودن ماده'}
                                        </span>
                                      </button>
                                    </div>
                                  </div>
                                </div>

                                {/* Production Batch & Conversion Table */}
                                {batchIngredients.length === 0 ? (
                                  <div className="text-center p-8 text-slate-400 text-xs border border-dashed border-slate-800 rounded-2xl bg-slate-950/60 space-y-2">
                                    <p>هنوز هیچ ماده‌ای برای بچ تولید این فرمول ثبت نشده است.</p>
                                    <p className="text-[11px] text-slate-500">
                                      مقادیر واقعی مصرفی کارگاه را از فرم بالا اضافه کنید یا از دکمه «بارگذاری از فرمول فعال» استفاده نمایید.
                                    </p>
                                  </div>
                                ) : (
                                  <div className="space-y-3">
                                    {/* Search bar */}
                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-slate-950/70 px-3 py-2 rounded-xl border border-slate-800/80">
                                      <div className="relative flex-1">
                                        <span className="absolute inset-y-0 right-3 flex items-center pointer-events-none">
                                          <Search className="h-3.5 w-3.5 text-slate-400" />
                                        </span>
                                        <input
                                          type="text"
                                          placeholder="جستجو در مواد بچ تولید..."
                                          className="w-full pl-8 pr-9 py-1.5 border border-slate-800 rounded-lg text-xs bg-slate-900 text-white placeholder-slate-500 outline-none focus:border-rose-500"
                                          value={batchSearchQuery}
                                          onChange={(e) => setBatchSearchQuery(e.target.value)}
                                        />
                                        {batchSearchQuery && (
                                          <button
                                            type="button"
                                            onClick={() => setBatchSearchQuery('')}
                                            className="absolute inset-y-0 left-2.5 flex items-center text-slate-400 hover:text-white cursor-pointer"
                                          >
                                            <X className="h-3.5 w-3.5" />
                                          </button>
                                        )}
                                      </div>
                                      <span className="text-[10.5px] text-slate-400 font-bold whitespace-nowrap">
                                        نمایش <span className="font-mono text-white">{toPersianDigits(filteredBatchIngredients.length)}</span> از{' '}
                                        <span className="font-mono text-white">{toPersianDigits(batchIngredients.length)}</span> ماده
                                      </span>
                                    </div>

                                    {filteredBatchIngredients.length === 0 ? (
                                      <div className="text-center p-6 text-slate-500 text-xs border border-dashed border-slate-800 rounded-2xl bg-slate-950/60">
                                        ماده‌ای منطبق با جستجوی شما در لیست بچ یافت نشد.
                                      </div>
                                    ) : (
                                      <div className="bg-slate-900/90 border border-slate-800 rounded-2xl overflow-x-auto shadow-lg">
                                        <table className="min-w-full text-right text-xs">
                                          <thead>
                                            {/* Visual Group Header Row separating Fixed Batch vs Converted Target Columns */}
                                            <tr className="border-b border-slate-800 text-[10px] font-black">
                                              <th colSpan={3} className="px-3.5 py-2 bg-slate-950/90 text-slate-300 border-l border-slate-800 text-right">
                                                فرمول بچ تولید (ثابت)
                                              </th>
                                              <th colSpan={2} className="px-3.5 py-2 bg-emerald-950/35 text-emerald-300 border-l border-slate-800 text-center">
                                                محاسبه تبدیل به وزن هدف ({toPersianDigits(effectiveTargetW)} گرم)
                                              </th>
                                              <th className="px-3 py-2 bg-slate-950/90 text-slate-400 text-center">مدیریت</th>
                                            </tr>
                                            <tr className="bg-slate-950/70 text-slate-400 border-b border-slate-800 text-[10.5px]">
                                              <th className="px-3.5 py-2.5 font-bold">نام ماده اولیه / نیمه‌ساخته</th>
                                              <th className="px-3 py-2.5 text-center font-bold">مصرف بچ تولید (واحد مصرف)</th>
                                              <th className="px-3 py-2.5 text-center font-bold border-l border-slate-800">سهم وزنی (%)</th>
                                              <th className="px-3 py-2.5 text-center font-bold text-slate-300 bg-emerald-950/10">تبدیل بدون افت</th>
                                              <th className="px-3 py-2.5 text-center font-black text-emerald-300 bg-emerald-950/25 border-l border-slate-800">
                                                نهایی با افت ({toPersianDigits(effectiveWastageP)}٪) • مبنای انتقال
                                              </th>
                                              <th className="px-3 py-2.5 text-center font-bold">عملیات</th>
                                            </tr>
                                          </thead>
                                          <tbody className="divide-y divide-slate-800/60 font-medium">
                                            {filteredBatchIngredients.map((item, idx) => {
                                              const preferProd = isLinkedFormulaItem(item);
                                              const res = resolveMaterialByKey(
                                                item.rawMaterialId,
                                                preferProd ? { allowAnyProduct: true, preferProduct: true } : undefined
                                              );
                                              const rawMat = res.item || res.wip;
                                              const rowProfile = resolveBatchMaterialProfile(item.rawMaterialId, preferProd);
                                              const rowUnit = rowProfile.consumptionUnit || 'گرم';
                                              const isExcludedFromWeight = Boolean(item.excludeFromBatchWeight);
                                              const itemWeightGrams = getBatchWeightContributionGrams(item);
                                              const ratioPercent =
                                                !isExcludedFromWeight && effectiveBatchBaseW > 0
                                                  ? (itemWeightGrams / effectiveBatchBaseW) * 100
                                                  : 0;
                                              const convertedBase = item.quantity * noLossScaleFactor;
                                              const convertedFinal = isExcludedFromWeight
                                                ? item.quantity * batchScaleFactor
                                                : item.quantity * batchScaleFactor * batchWastageMult;
                                              const inlineEditUnit =
                                                editingBatchMatId === item.rawMaterialId
                                                  ? resolveBatchMaterialProfile(editingBatchMatSelectedId || item.rawMaterialId).consumptionUnit || 'گرم'
                                                  : rowUnit;

                                              return (
                                                <tr
                                                  key={`${item.rawMaterialId}-${idx}`}
                                                  className={`hover:bg-slate-800/50 transition-colors ${isExcludedFromWeight ? 'bg-amber-950/10' : ''}`}
                                                >
                                                  <td className="px-3.5 py-2.5 font-bold text-slate-100">
                                                    {editingBatchMatId === item.rawMaterialId ? (
                                                      <div className="min-w-[210px] text-right space-y-2" dir="rtl">
                                                        <SearchableSelect
                                                          id={`batch-edit-mat-select-${item.rawMaterialId}`}
                                                          variant="dark"
                                                          usePortal
                                                          value={editingBatchMatSelectedId}
                                                          onChange={(val) => {
                                                            setEditingBatchMatSelectedId(val);
                                                            if (val) {
                                                              const prof = resolveBatchMaterialProfile(val);
                                                              setEditingBatchMatExcludeWeight(
                                                                isNonWeightConsumptionUnit(prof.consumptionUnit)
                                                              );
                                                            }
                                                          }}
                                                          options={selectableMaterials}
                                                          placeholder="-- انتخاب ماده مصرفی --"
                                                        />
                                                        <label className="flex items-center gap-1.5 text-[10px] font-bold text-amber-300 cursor-pointer select-none">
                                                          <input
                                                            type="checkbox"
                                                            checked={editingBatchMatExcludeWeight}
                                                            onChange={(e) => setEditingBatchMatExcludeWeight(e.target.checked)}
                                                            className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 text-amber-500 cursor-pointer"
                                                          />
                                                          <span>عدم تأثیر وزنی در وزن بچ (صرفاً ریالی)</span>
                                                        </label>
                                                      </div>
                                                    ) : (
                                                      <>
                                                        <div className="flex items-center gap-1.5 flex-wrap">
                                                          <span>{rawMat?.name || `ماده اولیه حذف‌شده (${item.rawMaterialId})`}</span>
                                                          {rawMat && 'isWip' in rawMat && rawMat.isWip && (
                                                            <span className="bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 text-[8.5px] px-1.5 py-0.5 rounded font-bold">
                                                              نیمه‌ساخته
                                                            </span>
                                                          )}
                                                          {isExcludedFromWeight && (
                                                            <span className="bg-amber-500/15 text-amber-300 border border-amber-500/35 text-[8.5px] px-1.5 py-0.5 rounded font-bold">
                                                              صرفاً ریالی (بدون اثر وزنی)
                                                            </span>
                                                          )}
                                                        </div>
                                                        <div className="text-[9.5px] text-slate-500 font-mono">
                                                          کد: {toPersianDigits(rawMat?.code || '-')} | معین: {toPersianDigits(rawMat?.accountId || item.rawMaterialId)} | واحد مصرف:{' '}
                                                          <span className="font-sans text-cyan-400/90">{rowUnit}</span>
                                                        </div>
                                                      </>
                                                    )}
                                                  </td>

                                                  <td className="px-3 py-2.5 text-center font-mono text-slate-100 whitespace-nowrap">
                                                    {editingBatchMatId === item.rawMaterialId ? (
                                                      <div className="flex items-center justify-center gap-1.5" dir="ltr">
                                                        <span className="text-[10px] text-cyan-400 font-sans font-bold">{inlineEditUnit}</span>
                                                        <input
                                                          type="number"
                                                          step="any"
                                                          className="w-20 py-1 px-2 border border-rose-500 rounded-lg text-xs font-mono bg-slate-950 text-white outline-none text-center"
                                                          value={editingBatchMatQty}
                                                          onChange={(e) => setEditingBatchMatQty(e.target.value === '' ? '' : Math.abs(parseFloat(e.target.value)))}
                                                          autoFocus
                                                          onKeyDown={(e) => {
                                                            if (e.key === 'Enter') {
                                                              e.preventDefault();
                                                              handleSaveInlineEditBatch(item.rawMaterialId);
                                                            } else if (e.key === 'Escape') {
                                                              handleCancelInlineEditBatch();
                                                            }
                                                          }}
                                                        />
                                                      </div>
                                                    ) : (
                                                      <div className="flex flex-col items-center">
                                                        <span className="font-bold">
                                                          {formatBatchQtyValue(item.quantity)}{' '}
                                                          <span className="font-sans text-[10.5px] text-slate-300 font-semibold">{rowUnit}</span>
                                                        </span>
                                                        {!isExcludedFromWeight && rowUnit !== 'گرم' && itemWeightGrams > 0 && (
                                                          <span className="text-[9px] text-slate-500 font-normal">
                                                            معادل {formatBatchQtyValue(itemWeightGrams)} گرم
                                                          </span>
                                                        )}
                                                      </div>
                                                    )}
                                                  </td>

                                                  <td className="px-3 py-2.5 text-center font-mono text-cyan-400 border-l border-slate-800/80 whitespace-nowrap">
                                                    {isExcludedFromWeight ? (
                                                      <span className="text-[10px] font-sans font-bold text-amber-400/90" title="در وزن بچ محاسبه نمی‌شود">
                                                        بدون وزن
                                                      </span>
                                                    ) : (
                                                      `${toPersianDigits(ratioPercent.toFixed(1))}٪`
                                                    )}
                                                  </td>

                                                  <td className="px-3 py-2.5 text-center font-mono text-slate-300 bg-emerald-950/10 whitespace-nowrap">
                                                    {formatBatchQtyValue(convertedBase)}{' '}
                                                    <span className="font-sans text-[10.5px] text-slate-400">{rowUnit}</span>
                                                  </td>

                                                  <td className="px-3 py-2.5 text-center font-mono font-black text-emerald-300 bg-emerald-950/20 border-l border-slate-800/80 whitespace-nowrap">
                                                    <div className="flex flex-col items-center">
                                                      <span>
                                                        {formatBatchQtyValue(convertedFinal)}{' '}
                                                        <span className="font-sans text-[10.5px] font-bold text-emerald-400/90">{rowUnit}</span>
                                                      </span>
                                                      {isExcludedFromWeight && isAutoOutputWeight && effectiveWastageP > 0 && (
                                                        <span className="text-[9px] font-sans font-semibold text-amber-400/80">
                                                          بدون افت پخت
                                                        </span>
                                                      )}
                                                    </div>
                                                  </td>

                                                  <td className="px-3 py-2.5 text-center whitespace-nowrap">
                                                    {editingBatchMatId === item.rawMaterialId ? (
                                                      <div className="flex items-center justify-center gap-1">
                                                        <button
                                                          type="button"
                                                          onClick={() => handleSaveInlineEditBatch(item.rawMaterialId)}
                                                          className="p-1.5 bg-slate-800 hover:bg-emerald-950 rounded-lg text-emerald-400 cursor-pointer"
                                                          title="ذخیره تغییرات"
                                                        >
                                                          <Check className="h-3.5 w-3.5" />
                                                        </button>
                                                        <button
                                                          type="button"
                                                          onClick={handleCancelInlineEditBatch}
                                                          className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-slate-400 cursor-pointer"
                                                          title="انصراف"
                                                        >
                                                          <X className="h-3.5 w-3.5" />
                                                        </button>
                                                      </div>
                                                    ) : (
                                                      <div className="flex items-center justify-center gap-1">
                                                        <button
                                                          type="button"
                                                          onClick={() =>
                                                            handleStartInlineEditBatch(
                                                              item.rawMaterialId,
                                                              item.quantity,
                                                              item.excludeFromBatchWeight
                                                            )
                                                          }
                                                          className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-amber-400 cursor-pointer"
                                                          title="ویرایش ردیف بچ"
                                                        >
                                                          <Edit className="h-3.5 w-3.5" />
                                                        </button>
                                                        <button
                                                          type="button"
                                                          onClick={() => handleRemoveBatchIngredient(item.rawMaterialId)}
                                                          className="p-1.5 bg-slate-800 hover:bg-rose-950/60 rounded-lg text-slate-400 hover:text-rose-400 cursor-pointer"
                                                          title="حذف از بچ"
                                                        >
                                                          <Trash2 className="h-3.5 w-3.5" />
                                                        </button>
                                                      </div>
                                                    )}
                                                  </td>
                                                </tr>
                                              );
                                            })}
                                          </tbody>

                                          <tfoot className="bg-slate-950/90 border-t border-slate-800 font-black text-xs text-white">
                                            <tr>
                                              <td className="px-3.5 py-3 text-slate-200">
                                                <div className="flex flex-wrap items-center gap-2">
                                                  <span>مجموع وزن مؤثر بچ تولید</span>
                                                  {nonWeightBatchItemsCount > 0 && (
                                                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[9.5px] font-bold">
                                                      + {toPersianDigits(nonWeightBatchItemsCount)} قلم صرفاً ریالی
                                                    </span>
                                                  )}
                                                </div>
                                              </td>
                                              <td className="px-3 py-3 text-center font-mono text-white whitespace-nowrap">
                                                {toPersianDigits(Number(totalBatchWeight.toFixed(2)))}{' '}
                                                <span className="text-[10px] text-slate-400 font-normal">گرم</span>
                                              </td>
                                              <td className="px-3 py-3 text-center font-mono text-cyan-400 border-l border-slate-800 whitespace-nowrap">
                                                {toPersianDigits(totalBatchRatioPctAll.toFixed(1))}٪
                                              </td>
                                              <td className="px-3 py-3 text-center font-mono text-slate-200 bg-emerald-950/15 whitespace-nowrap">
                                                {toPersianDigits(Number(totalConvertedBaseAll.toFixed(2)))}{' '}
                                                <span className="text-[10px] text-slate-400 font-normal">گرم</span>
                                              </td>
                                              <td className="px-3 py-3 text-center font-mono text-emerald-300 bg-emerald-950/30 border-l border-slate-800 whitespace-nowrap">
                                                {toPersianDigits(Number(totalConvertedFinalAll.toFixed(2)))}{' '}
                                                <span className="text-[10px] text-emerald-400/80 font-normal">گرم</span>
                                              </td>
                                              <td className="px-3 py-3 text-center text-slate-500">-</td>
                                            </tr>
                                          </tfoot>
                                        </table>
                                      </div>
                                    )}

                                    {/* Conversion Transfer Footer Bar */}
                                    <div className="bg-slate-950/70 p-4 rounded-2xl border border-emerald-500/30 flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3.5">
                                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-slate-300 font-bold">
                                        <div>
                                          جمع وزن مؤثر بچ:{' '}
                                          <span className="text-white font-mono">{toPersianDigits(Number(totalBatchWeight.toFixed(2)))} گرم</span>
                                          {nonWeightBatchItemsCount > 0 && (
                                            <span className="text-amber-300 text-[10px] mr-1.5">
                                              (+ {toPersianDigits(nonWeightBatchItemsCount)} قلم صرفاً ریالی)
                                            </span>
                                          )}
                                        </div>
                                        <div>
                                          مبنای خروجی:{' '}
                                          <span className="text-cyan-400 font-mono">
                                            {toPersianDigits(Number(effectiveBatchBaseW.toFixed(2)))} گرم
                                            {isAutoOutputWeight ? ' (خودکار)' : ''}
                                          </span>
                                        </div>
                                        <div className="text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-1 rounded-lg">
                                          وزن مؤثر آماده انتقال ({toPersianDigits(effectiveTargetW)} گرم + افت {toPersianDigits(effectiveWastageP)}٪):{' '}
                                          <span className="font-mono font-black mr-1">
                                            {toPersianDigits(Number(totalConvertedFinalAll.toFixed(2)))} گرم
                                          </span>
                                        </div>
                                      </div>

                                      <button
                                        type="button"
                                        onClick={handleApplyBatchToFormula}
                                        className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-black transition-all shadow-md shadow-emerald-600/20 flex items-center justify-center gap-2 cursor-pointer shrink-0"
                                      >
                                        <Check className="h-4 w-4 shrink-0" />
                                        <span>محاسبه و درج خودکار به فرمولاسیون فعال</span>
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                </div>
              ) : (
                <div className="bg-slate-900 p-16 text-center rounded-2xl sm:rounded-3xl text-slate-500 border border-slate-800 shadow-xl flex flex-col items-center justify-center space-y-3 h-[400px]">
                  <Layers className="h-10 w-10 text-slate-700 animate-bounce" />
                  <span className="text-xs font-bold text-slate-400">لطفا یک فرآورده نهایی را جهت نمایش، ترسیم قیمت تمام شده یا تدوین فرمول ساخت مصرفی از منوی پهلو گزینش بفرمایید.</span>
                </div>
              )}
            </div>

          </div>
        </div>
      )}


      {/* ======================= TAB 2: UNIT CONVERSION MANAGEMENT MATRIX ======================= */}
      {activeTab === 'conversions' && (
        <div id="cogs-conversions-printable" className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            
            {/* Left conversion formula addition */}
            <div className="lg:col-span-4 bg-slate-950 p-5 rounded-3xl border border-slate-800 h-fit space-y-4">
              <div className="border-b border-slate-900 pb-2">
                <h3 className="text-xs font-black text-slate-200">
                  {editingConvId ? 'ویرایش کالیبره و ضریب تبدیل' : 'کالیبره و ضریب تبدیل واحد هوشمند'}
                </h3>
                <p className="text-[10px] text-slate-500 mt-1">نرخ‌گذاری پلتفرم بر اساس واحدهای بزرگ خرید (کیلویی/عددي) است اما در دستور پخت از وزن گرم استفاده می‌شود. با ثبت ضرایب، تقسیم آنلاین خودکار صورت می‌پذیرد.</p>
              </div>

              <form onSubmit={handleAddConversion} className="space-y-4">
                <div>
                  <label htmlFor="conv-raw-select-premium" className="block text-[10px] font-bold text-slate-400 mb-1">کالای خام هدف</label>
                  <SearchableSelect
                    id="conv-raw-select-premium"
                    value={newConvMatId}
                    onChange={(val) => setNewConvMatId(val)}
                    options={rawItems.filter(r => r.usableInRecipe !== false && r.unit === 'عددی').map(r => ({
                      value: r.id,
                      label: `${r.name} (${r.code})`
                    }))}
                    placeholder="-- ماده اولیه را برگزینید --"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="conv-punit-premium" className="block text-[10px] font-semibold text-slate-400 mb-1">واحد خرید</label>
                    <SearchableSelect
                      id="conv-punit-premium"
                      variant="dark"
                      value={newConvPUnit}
                      onChange={(val) => { if (val) setNewConvPUnit(val); }}
                      placeholder="انتخاب واحد خرید..."
                      searchPlaceholder="جستجوی واحد..."
                      options={[
                        { value: 'بسته', label: 'بسته' },
                        { value: 'کارتن', label: 'کارتن' },
                        { value: 'جعبه', label: 'جعبه' },
                        { value: 'شیشه', label: 'شیشه' },
                        { value: 'قوطی', label: 'قوطی' },
                        { value: 'شل', label: 'شل' },
                        { value: 'گالن', label: 'گالن' },
                        { value: 'کیلوگرم', label: 'کیلوگرم' },
                        { value: 'عدد', label: 'عدد' },
                      ]}
                    />
                  </div>
                  <div>
                    <label htmlFor="conv-cunit-premium" className="block text-[10px] font-semibold text-slate-400 mb-1">واحد فرمول مصرفی</label>
                    <SearchableSelect
                      id="conv-cunit-premium"
                      variant="dark"
                      value={newConvCUnit}
                      onChange={(val) => { if (val) setNewConvCUnit(val); }}
                      placeholder="انتخاب واحد مصرف..."
                      searchPlaceholder="جستجوی واحد..."
                      options={[
                        { value: 'عدد', label: 'عدد' },
                        { value: 'گرم', label: 'گرم' },
                        { value: 'سی سی', label: 'سی سی' },
                        { value: 'میلی‌لیتر', label: 'میلی‌لیتر' },
                        { value: 'برگ', label: 'برگ' },
                        { value: 'سانتی‌متر', label: 'سانتی‌متر' },
                      ]}
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="conv-factor-premium" className="block text-[10px] font-semibold text-slate-400 mb-1">ضریب کالیبره (نرخ تبدیل در هر واحد بزرگ)</label>
                  <input
                    id="conv-factor-premium"
                    type="number"
                    onFocus={handleFocus}
                    className="w-full p-2.5 border border-slate-800 rounded-xl text-xs bg-slate-950 text-white font-mono outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                    value={newConvFactor}
                    onChange={(e) => setNewConvFactor(parseNumber(e.target.value))}
                    min={1}
                    required
                  />
                  <span className="block text-[8px] text-slate-500 mt-1">مثال: ۱ کیلوگرم آرد نول = ۱۰۰۰ گرم (عدد ۱۰۰۰ درج شود)</span>
                </div>

                <div className="flex gap-2">
                  {editingConvId && (
                    <button
                      type="button"
                      onClick={cancelEditConversion}
                      className="flex-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl py-2.5 text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1"
                    >
                      انصراف
                    </button>
                  )}
                  <button
                    type="submit"
                    className={`${editingConvId ? 'flex-[2] bg-indigo-600 hover:bg-indigo-700' : 'w-full bg-rose-600 hover:bg-rose-700'} text-white rounded-xl py-2.5 text-xs font-bold transition-all shadow-md cursor-pointer flex items-center justify-center gap-1`}
                  >
                    {editingConvId ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                    {editingConvId ? 'ذخیره تغییرات ضریب' : 'ثبت رسمی ضابطه تبدیل واحد'}
                  </button>
                </div>
              </form>
            </div>

            {/* Right side interactive List & spreadsheet view */}
            <div className="lg:col-span-8 space-y-4">
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-950 p-4 rounded-3xl border border-slate-800">
                <div className="relative w-full sm:w-64">
                  <span className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                    <Search className="h-4 w-4 text-slate-500" />
                  </span>
                  <input
                    id="conv-search-inp-premium"
                    type="text"
                    placeholder="جستجو کالا در جدول تبدیل‌ها..."
                    className="w-full pl-3 pr-10 py-1.5 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all font-sans"
                    value={convSearch}
                    onChange={(e) => setConvSearch(e.target.value)}
                  />
                </div>
                
                <button
                  onClick={exportConversionsCSV}
                  className="text-xs bg-emerald-950/30 text-emerald-400 border border-emerald-500/10 px-3 py-1.5 rounded-xl font-bold hover:bg-emerald-900/20 transition-all flex items-center gap-1 cursor-pointer"
                >
                  <FileSpreadsheet className="h-4 w-4" />
                  خروجی اکسل مبدل‌ها (CSV)
                </button>
              </div>

              <div className="border border-slate-800 rounded-3xl overflow-x-auto bg-slate-950">
                <table className="min-w-full text-right text-xs">
                  <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="px-4 py-3 font-bold text-slate-300">ماده خام ورودی</th>
                      <th className="px-4 py-2 text-center text-slate-300">واحد اصلی خرید</th>
                      <th className="px-4 py-2 text-center text-slate-300">واحد خرد مصرفی</th>
                      <th className="px-4 py-2 text-left text-slate-300">تناسب ضریب تبدیل ساخت</th>
                      <th className="px-4 py-2 text-center text-slate-300">مدیریت ضریب</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900">
                    {searchedConversions.map(c => {
                      const r = rawItemMap[c.rawMaterialId];
                      return (
                        <tr key={c.id} className="hover:bg-slate-900/40 transition-all">
                          <td className="px-4 py-3 border-r border-slate-900">
                            <span className="font-extrabold text-slate-200">{r?.name}</span>
                            <span className="text-[9px] text-slate-500 block">شناسه‌کالا: {r?.code}</span>
                          </td>
                          <td className="px-4 py-2 text-center font-extrabold text-rose-400">{c.purchaseUnit}</td>
                          <td className="px-4 py-2 text-center font-extrabold text-indigo-400">{c.consumptionUnit}</td>
                          <td className="px-4 py-2 text-left font-mono font-black text-slate-100">
                            ۱ {c.purchaseUnit} = <span className="text-emerald-400 font-extrabold">{toPersianDigits(c.factor)}</span> {c.consumptionUnit}
                          </td>
                          <td className="px-4 py-2 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                onClick={() => startEditConversion(c)}
                                className="text-amber-500 hover:text-amber-500 hover:bg-amber-500/10 px-2.5 py-1.5 rounded-lg text-[10px] font-bold cursor-pointer transition-all"
                              >
                                ویرایش
                              </button>
                              <button
                                onClick={() => deleteConversion(c.id)}
                                className="text-rose-500 hover:text-rose-400 hover:bg-rose-500/10 px-2.5 py-1.5 rounded-lg text-[10px] font-bold cursor-pointer transition-all"
                              >
                                حذف سرفصل
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {searchedConversions.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-slate-500 animate-pulse">در این دوره مالی هیچ ضابطه یا ضریب کالیبره واحدی به ثبت نرسیده است.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

          </div>
        </div>
      )}


      {/* ===================== TIMELINE-BASED PRODUCTION PLANNER & ALLOCATOR ===================== */}
      {activeTab === 'timeline' && (
        <div id="cogs-timeline-printable" className="space-y-6 animate-fade-in text-right">
          
          <div className="bg-slate-950 p-5 rounded-3xl border border-slate-800">
            <h2 className="text-sm font-black text-rose-400 border-b border-slate-800 pb-3 mb-3 flex items-center gap-2">
              <Clock className="h-5 w-5 text-rose-500" />
              برنامه‌ریزی تولید کارگاهی و جدول تسهیم پیشرفته زمان‌محور
            </h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              با ثبت بازه‌های کارگاهی واقعی هر محصول در طول یک روز کار، نرخ تخصیص زمان ساخت (دقیقه به ازای هر واحد محصول) محاسبه گشته و سهم حقوق مستقیم، فیش بیمه و حتی هزینه‌های سربار متناسب با زمان حقیقی تلف‌شده روی آن فرآورده تسهیم قطعی می‌گردد. این روش نارسایی روش تخصیص ساده حجمی را کاملا مرتفع می‌سازد.
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            
            {/* RIGHT COLUMN: Form and Department Wages */}
            <div className="lg:col-span-4 space-y-6">
              
              {/* Creator Form */}
              <div className="bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4 shadow-xl">
                <h3 className="text-xs font-black text-slate-200 flex items-center gap-1.5 border-b border-slate-800 pb-2">
                  <Plus className="h-4 w-4 text-emerald-400" />
                  {editingSegmentId ? 'ویرایش ردیف زمان‌بندی تولید' : 'ثبت بخش زمانی تولید جدید'}
                </h3>

                <form onSubmit={handleAddTimelineNode} className="space-y-3.5">
                  <div>
                    <label htmlFor="timeline-prod-select" className="block text-[10px] font-bold text-slate-400 mb-1.5">انتخاب فرآورده نهایی</label>
                    <SearchableSelect
                      id="timeline-prod-select"
                      value={timelineProductId}
                      onChange={(val) => setTimelineProductId(val)}
                      options={products.map(p => ({
                        value: p.id,
                        label: `${p.code} | ${p.name}`
                      }))}
                      placeholder="-- محصول را گزینش کنید --"
                    />
                  </div>
                  <div>
                    <label htmlFor="timeline-duration-input" className="block text-[10px] font-bold text-slate-400 mb-1">مدت زمان تولید محصول (دقیقه)</label>
                    <input
                      id="timeline-duration-input"
                      type="number"
                      onFocus={handleFocus}
                      placeholder="مثال: ۴۵"
                      className="w-full p-2.5 bg-slate-900 border border-slate-800 rounded-xl text-xs text-slate-100 font-mono focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 outline-none"
                      value={timelineDuration || ''}
                      onChange={(e) => setTimelineDuration(parseNumber(e.target.value))}
                      min={1}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="timeline-qty-input" className="block text-[10px] font-bold text-slate-400 mb-1">حجم واقعی تولید (تعداد / واحد فیزیکی)</label>
                    <input
                      id="timeline-qty-input"
                      type="number"
                      onFocus={handleFocus}
                      placeholder="مثال: ۱۰۰ عدد"
                      className="w-full p-2.5 bg-slate-900 border border-slate-800 rounded-xl text-xs font-mono text-slate-100 focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 outline-none"
                      value={timelineProducedQty || ''}
                      onChange={(e) => setTimelineProducedQty(parseNumber(e.target.value))}
                      min={1}
                      required
                    />
                  </div>

                  <div className="flex gap-2 pt-2">
                    <button
                      type="submit"
                      className={`flex-grow py-2.5 rounded-xl text-xs font-bold transition-all shadow-md cursor-pointer flex items-center justify-center gap-1 ${
                        editingSegmentId 
                          ? 'bg-amber-600 hover:bg-amber-700 text-white shadow-amber-600/10' 
                          : 'bg-rose-600 hover:bg-rose-700 text-white shadow-rose-600/15'
                      }`}
                    >
                      {editingSegmentId ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                      {editingSegmentId ? 'بروزرسانی تغییرات ردیف' : 'درج در تایم‌لاین تولید'}
                    </button>
                    {editingSegmentId && (
                      <button
                        type="button"
                        onClick={() => {
                          setTimelineProductId('');
                          setTimelineDuration(0);
                          setTimelineProducedQty(0);
                          setEditingSegmentId(null);
                        }}
                        className="px-3 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-extrabold cursor-pointer"
                      >
                        لغو
                      </button>
                    )}
                  </div>
                </form>
              </div>

              {/* Department Labor Budgets (Daily representation) */}
              <div className="bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4">
                <h3 className="text-xs font-black text-slate-200 flex items-center gap-1.5 border-b border-slate-800 pb-2">
                  <Users className="h-4 w-4 text-sky-400" />
                  برآورد حقوق روزانه دپارتمان‌های فعال
                </h3>
                
                <div className="space-y-3">
                  {departments.map(dept => {
                    const monthlyDirect = departmentDirectLaborPayroll[dept.id] || 0;
                    const dailyDirect = monthlyDirect / 30;
                    return (
                      <div key={dept.id} className="p-3 bg-slate-900/60 rounded-2xl border border-slate-800/70 space-y-1.5 hover:border-slate-800 transition-all">
                        <div className="flex justify-between items-center">
                          <span className="text-xs font-black text-white">{dept.name}</span>
                          <span className="text-[9px] text-slate-500">شناسه: {dept.id}</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-[10px] text-slate-400 border-t border-slate-800/40 pt-1.5 font-mono">
                          <div>ماهانه: <strong className="text-slate-300 font-bold">{formatWithCommas(Math.round(monthlyDirect))} ریال</strong></div>
                          <div className="text-left font-bold">روزانه (۳۰ روز): <strong className="text-emerald-400 font-black">{formatWithCommas(Math.round(dailyDirect))} ریال</strong></div>
                        </div>
                      </div>
                    );
                  })}
                  {departments.length === 0 && (
                    <p className="text-[10px] text-slate-500 text-center py-2">هیچ دپارتمان فعالی بارگذاری نشده است.</p>
                  )}
                </div>
              </div>

            </div>

            {/* LEFT COLUMN: Registered Segments and Calculated Coefficients */}
            <div className="lg:col-span-8 space-y-6">
              
              {/* Daily production timeline */}
              <div className="bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-3 shadow-xl font-sans font-medium text-[11px]">
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-b border-slate-800 pb-2">
                  <h3 className="text-xs font-black text-slate-200 flex items-center gap-1.5">
                    <Activity className="h-4.5 w-4.5 text-indigo-400" />
                    برنامه زمانی عملیاتی تولید امروز کارگاه (Timeline)
                  </h3>
                  
                  <div className="relative w-full sm:w-64">
                    <span className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                      <Search className="h-3.5 w-3.5 text-slate-500" />
                    </span>
                    <input
                      id="timeline-search"
                      type="text"
                      placeholder="جستجوی محصول در تایم‌لاین..."
                      className="w-full pl-3 pr-8 py-1.5 border border-slate-800 rounded-lg text-[11px] bg-slate-900 text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all font-sans"
                      value={timelineSearchQuery}
                      onChange={(e) => setTimelineSearchQuery(e.target.value)}
                    />
                  </div>
                </div>
 
                <div className="border border-slate-800 rounded-2xl overflow-x-auto bg-slate-950">
                  <table className="min-w-full text-right text-xs">
                    <thead className="bg-slate-900 text-slate-400 border-b border-slate-800 text-[10px]">
                      <tr>
                        <th className="px-4 py-3 font-bold text-slate-300">فرآورده هدف</th>
                        <th className="px-4 py-2 text-center text-slate-300">مدت زمان تولید (دقیقه)</th>
                        <th className="px-4 py-2 text-center text-slate-300">حجم واقعی تولید (تعداد)</th>
                        <th className="px-4 py-2 text-left text-slate-300">سرعت تولید تک واحد</th>
                        <th className="px-4 py-2 text-center text-slate-300 font-bold">بخش مدیریتی</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-900">
                      {filteredPeriodSegments.map(seg => {
                        const prod = products.find(p => p.id === seg.productId);
                        const durationMins = Math.max(0, parseTimeToMinutes(seg.endTime) - parseTimeToMinutes(seg.startTime));
                        const rate = seg.producedQty > 0 ? (durationMins / seg.producedQty) : 0;
 
                        return (
                          <tr key={seg.id} className="hover:bg-slate-900/50 transition-all">
                            <td className="px-4 py-3 border-r border-slate-900">
                              <span className="font-extrabold text-slate-100">{prod?.name || 'کالای ناشناخته'}</span>
                              <span className="text-[9px] text-slate-500 block">کد کالا: {prod?.code}</span>
                            </td>
                            <td className="px-4 py-2 text-center font-mono font-bold text-slate-300">{toPersianDigits(durationMins)} دقیقه</td>
                            <td className="px-4 py-2 text-center font-mono text-rose-400">{toPersianDigits(seg.producedQty)} عدد</td>
                            <td className="px-4 py-2 text-left font-mono font-black text-emerald-400">
                              {rate.toFixed(1)} <span className="text-[9px] text-slate-500">دقیقه/واحد</span>
                            </td>
                            <td className="px-4 py-2 text-center">
                              <div className="flex items-center justify-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTimelineProductId(seg.productId);
                                    setTimelineDuration(durationMins);
                                    setTimelineProducedQty(seg.producedQty);
                                    setEditingSegmentId(seg.id);
                                  }}
                                  className="text-amber-500 hover:text-amber-400 text-[11px] font-bold px-2 py-0.5 rounded hover:bg-amber-500/10 cursor-pointer transition-all"
                                >
                                  ویرایش
                                </button>
                                <span className="text-slate-800">|</span>
                                <button
                                  type="button"
                                  onClick={() => deleteTimelineNode(seg.id)}
                                  className="text-rose-500 hover:text-rose-400 text-[11px] font-bold px-2 py-0.5 rounded hover:bg-rose-500/10 cursor-pointer transition-all"
                                >
                                  حذف
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {filteredPeriodSegments.length === 0 && (
                        <tr>
                          <td colSpan={5} className="px-4 py-8 text-center text-slate-500 animate-pulse">
                            {timelineSearchQuery ? 'محصولی با این مشخصات در برنامه زمانی امروز یافت نشد.' : 'هنوز هیچ بخشی برای تایم‌لاین تولید امروز ثبت نگردیده است. فرم سمت راست را تکمیل نمایید.'}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Simulation Result Matrices */}
              <div className="bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4">
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-b border-slate-800 pb-3">
                  <h3 className="text-xs font-black text-white flex items-center gap-2">
                    <Percent className="h-4.5 w-4.5 text-emerald-400" />
                    بروزرسانی زنده قیمت تمام شده و سهم تخصیص زمان‌محور (در تک واحد)
                  </h3>
                  
                  <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto justify-end">
                    {/* Filter Toggle */}
                    <label className="inline-flex items-center gap-2 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-[11px] text-slate-300 hover:text-white cursor-pointer transition-all select-none">
                      <input
                        type="checkbox"
                        checked={onlyOperational}
                        onChange={(e) => setOnlyOperational(e.target.checked)}
                        className="rounded border-slate-800 text-rose-500 focus:ring-rose-500/20 bg-slate-950 focus:ring-offset-0 cursor-pointer h-3.5 w-3.5"
                      />
                      <span>فقط فرآورده‌های دارای برنامه زمانی عملیاتی</span>
                    </label>

                    <div className="relative w-full sm:w-64">
                      <span className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                        <Search className="h-3.5 w-3.5 text-slate-500" />
                      </span>
                      <input
                        id="live-update-search"
                        type="text"
                        placeholder="جستجوی محصول..."
                        className="w-full pl-3 pr-8 py-1 border border-slate-800 rounded-lg text-[11px] bg-slate-900 text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all font-sans"
                        value={liveSearchQuery}
                        onChange={(e) => setLiveSearchQuery(e.target.value)}
                      />
                    </div>
                  </div>
                </div>

                <div className="border border-slate-800 rounded-2xl overflow-x-auto bg-slate-950">
                  <table className="min-w-full text-right text-xs">
                    <thead className="bg-slate-900 text-slate-400 border-b border-slate-800 text-[10px]">
                      <tr>
                        <th className="px-4 py-3 font-bold text-slate-300">فرآورده‌های نهایی فعال</th>
                        <th className="px-4 py-2 text-center text-slate-300">ثابت زمان (دقیقه/واحد)</th>
                        <th className="px-4 py-2 text-center text-slate-300">حقوق مستقیم زمان‌محور (ریال)</th>
                        <th className="px-4 py-2 text-center text-slate-300">حقوق مشترک (ریال)</th>
                        <th className="px-4 py-2 text-center text-slate-300">سهم سربار ساخت (ریال)</th>
                        <th className="px-4 py-2 text-left text-slate-200">بهای نهایی COGS تک واحد (ریال)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-900">
                      {searchedLiveProducts.map(p => {
                        const calculated = fullCalculatedCOGSMap[p.id] || { materialCost: 0, directLabor: 0, sharedLabor: 0, overheadCost: 0, totalCOGSPrice: 0 };
                        const unitTime = timeCoefficents[p.id] || 0;

                        return (
                          <tr key={p.id} className="hover:bg-slate-900/40 transition-all font-medium">
                            <td className="px-4 py-3 border-r border-slate-900 font-bold text-slate-300">{p.name}</td>
                            <td className="px-4 py-2 text-center font-mono text-slate-400 font-bold">{toPersianDigits(unitTime.toFixed(unitTime > 0 ? 2 : 0))} دقیقه</td>
                            <td className="px-4 py-2 text-center font-mono text-indigo-400 font-extrabold">{formatWithCommas(Math.round(calculated.directLabor))}</td>
                            <td className="px-4 py-2 text-center font-mono text-sky-500 font-black">{formatWithCommas(Math.round(calculated.sharedLabor))}</td>
                            <td className="px-4 py-2 text-center font-mono text-amber-400 font-bold">{formatWithCommas(Math.round(calculated.overheadCost))}</td>
                            <td className="px-4 py-2 text-left font-mono font-black text-rose-400 text-xs bg-slate-900/10">
                              {formatWithCommas(Math.round(calculated.totalCOGSPrice))} <span className="text-[8px] text-slate-500 font-sans">ریال</span>
                            </td>
                          </tr>
                        );
                      })}
                      {searchedLiveProducts.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-slate-500 animate-pulse">محصولی با این مشخصات یافت نشد.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="p-3 bg-rose-950/10 border border-rose-500/10 rounded-2xl flex flex-col md:flex-row items-center justify-between gap-3 text-right">
                  <span className="text-[10px] text-slate-400">تغییرات فوق بلافاصله در شیت شبیه‌ساز بالا بروزآوری گردیده‌اند. جهت ثبت فیزیکی قطعی این مبالغ در کاتالوگ فروش کالا از دکمه زیر بهره ببرید:</span>
                  <button
                    onClick={applyCogsPricesToProductCatalog}
                    className="bg-rose-600 hover:bg-rose-700 text-white rounded-xl py-1.5 px-4 text-xs font-black transition-all cursor-pointer shadow-lg shadow-rose-600/10"
                  >
                    ثبت تغییرات در کاتالوگ
                  </button>
                </div>
              </div>

            </div>

          </div>

        </div>
      )}


      {/* ================= TAB 4: ADVANCED PROFIT AND ANALYSIS REPORT ================= */}
      {activeTab === 'analytics' && (
        <div id="cogs-analytics-printable" className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <h3 className="text-base font-bold text-white flex items-center gap-1.5">
              <DollarSign className="h-5 w-5 text-rose-500" /> بررسی قیمت تمام شده نسبت به قیمت فروش فرآورده‌ها
            </h3>
            
            <div className="flex flex-wrap items-center gap-2">
              <button onClick={printProfitLossReport} className="text-xs font-bold border border-slate-800 bg-slate-900 p-2 px-4 rounded-xl select-none hover:bg-slate-800 text-slate-200 flex items-center gap-1 cursor-pointer">
                <Printer className="h-4 w-4" /> چاپ گزارش ارزش ریالی
              </button>
            </div>
          </div>

          {/* Search box and Formula/Department filters for Profit/Loss products */}
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 bg-slate-950 p-4 rounded-3xl border border-slate-800">
            <div className="flex flex-col md:flex-row items-stretch md:items-center gap-4 flex-1">
              <div className="relative flex-1 max-w-md">
                <Search className="absolute right-3.5 top-2.5 h-4 w-4 text-slate-500" />
                <input
                  type="text"
                  placeholder="جستجوی نام یا کد فرآورده در جدول سود و زیان..."
                  className="w-full pl-3 pr-10 py-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white placeholder-slate-500 outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 font-sans"
                  value={analyticsSearch}
                  onChange={(e) => setAnalyticsSearch(e.target.value)}
                />
              </div>

              {/* Department filter */}
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-400 font-bold whitespace-nowrap">دپارتمان / گروه:</span>
                <SearchableSelect
                  variant="dark"
                  value={analyticsCategoryFilter}
                  onChange={(val) => setAnalyticsCategoryFilter(val || 'all')}
                  placeholder="همه دپارتمان‌ها"
                  searchPlaceholder="جستجوی دپارتمان..."
                  className="min-w-[180px]"
                  options={[
                    { value: 'all', label: 'همه دپارتمان‌ها' },
                    ...departmentFilterOptions.map(dept => ({ value: dept.id, label: dept.name })),
                  ]}
                />
              </div>

              {/* Formula status split filter */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-400 font-bold">تفکیک فرمول تولید:</span>
                <div className="flex flex-wrap bg-slate-900 p-0.5 rounded-xl border border-slate-800">
                  <button
                    type="button"
                    onClick={() => setAnalyticsFormulaFilter('all')}
                    className={`px-3 py-1.5 text-[11px] font-bold rounded-lg transition-all cursor-pointer ${
                      analyticsFormulaFilter === 'all'
                        ? 'bg-rose-600 text-white shadow'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    همه ({toPersianDigits(productsWithLossAndProfit.length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAnalyticsFormulaFilter('with_formula')}
                    className={`px-3 py-1.5 text-[11px] font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1 ${
                      analyticsFormulaFilter === 'with_formula'
                        ? 'bg-emerald-600 text-white shadow'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    تولیدی فرمول‌دار ({toPersianDigits(productsWithLossAndProfit.filter(x => {
                      const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, x.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
                      return getProductSupplyType(x.prod, hasF) === 'produced' && hasF;
                    }).length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAnalyticsFormulaFilter('without_formula')}
                    className={`px-3 py-1.5 text-[11px] font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1 ${
                      analyticsFormulaFilter === 'without_formula'
                        ? 'bg-amber-600 text-white shadow'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    تولیدی بدون فرمول ({toPersianDigits(productsWithLossAndProfit.filter(x => {
                      const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, x.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
                      return getProductSupplyType(x.prod, hasF) === 'produced' && !hasF;
                    }).length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAnalyticsFormulaFilter('resale')}
                    className={`px-3 py-1.5 text-[11px] font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1 ${
                      analyticsFormulaFilter === 'resale'
                        ? 'bg-sky-600 text-white shadow'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    خریداری ({toPersianDigits(productsWithLossAndProfit.filter(x => {
                      const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, x.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
                      return getProductSupplyType(x.prod, hasF) === 'resale';
                    }).length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAnalyticsFormulaFilter('repackaged')}
                    className={`px-3 py-1.5 text-[11px] font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1 ${
                      analyticsFormulaFilter === 'repackaged'
                        ? 'bg-violet-600 text-white shadow'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    خریداری (تبدیلی) ({toPersianDigits(productsWithLossAndProfit.filter(x => {
                      const hasF = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, x.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
                      return getProductSupplyType(x.prod, hasF) === 'repackaged';
                    }).length)})
                  </button>
                </div>
              </div>
            </div>

            <div className="text-xs text-slate-400">
              نمایش موازنه: <span className="font-bold text-white font-mono">{toPersianDigits(searchedProductsWithLossAndProfit.length)}</span> از <span className="font-bold text-slate-500 font-mono">{toPersianDigits(productsWithLossAndProfit.length)}</span> فرآورده
            </div>
          </div>

          {/* بخش سود و زیان: سرجمع تسهیم مستقیم، مشترک و سربار به تفکیک دپارتمان */}
          <div className="bg-slate-950 p-6 rounded-3xl border border-slate-800 space-y-6">
            <div className="flex items-center gap-2 pb-3 border-b border-slate-900">
              <Layers className="h-5 w-5 text-indigo-400" />
              <h4 className="text-sm font-black text-white">گزارش موازنه تسهیم سرجمع دستمزد مستقیم، مشترک و سربار محاسباتی کارگاه</h4>
            </div>

            <p className="text-xs text-slate-400 leading-relaxed">
              جدول زیر سرجمع تسهیم‌شده هر یک از ارکان سه‌گانه بهای تمام شده (مواد خام مصرفی واقعی، دستمزد مستقیم زمان‌محور، دستمزد مشترک کادر کارگاه، و سربار محاسباتی کارخانه‌ای) را به صورت تجمعی بر اساس حجم کل فروش کالاها به تفکیک دپارتمان محصول شبیه‌سازی کرده و با ارقام ثبت‌شده واقعی دفاتر تطبیق می‌دهد.
            </p>

            {/* Pivot table by department */}
            <div className="border border-slate-800 rounded-2xl overflow-hidden bg-slate-900/50 overflow-x-auto">
              <table className="min-w-full text-right text-xs">
                <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-4 py-3 text-slate-300">نام دپارتمان / گروه کالا</th>
                    <th className="px-4 py-3 text-center text-slate-300">بهای مواد خام فروش‌رفته (ریال)</th>
                    <th className="px-4 py-3 text-center text-slate-300">دستمزد مستقیم تسهیم‌شده (ریال)</th>
                    <th className="px-4 py-3 text-center text-slate-300">دستمزد مشترک تسهیم‌شده (ریال)</th>
                    <th className="px-4 py-3 text-center text-slate-300">سربار محاسباتی تسهیم‌شده (ریال)</th>
                    <th className="px-4 py-3 text-left text-slate-200 bg-slate-950/40">جمع کل تخصیص‌یافته به دپارتمان (ریال)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 font-medium">
                  {departmentFilterOptions.filter(dept => analyticsCategoryFilter === 'all' || dept.id === analyticsCategoryFilter).map(dept => {
                    const data = departmentCostAllocationPivot[dept.id] || { directLaborAllocated: 0, sharedLaborAllocated: 0, overheadAllocated: 0, materialCostAllocated: 0, totalAllocated: 0 };
                    return (
                      <tr key={dept.id} className="hover:bg-slate-900/40 transition-colors">
                        <td className={`px-4 py-3.5 font-extrabold ${dept.id === UNASSIGNED_DEPT_ID ? 'text-amber-300' : 'text-white'}`}>{dept.name}</td>
                        <td className="px-4 py-3.5 text-center font-mono text-emerald-400 font-bold">{formatWithCommas(Math.round(data.materialCostAllocated))}</td>
                        <td className="px-4 py-3.5 text-center font-mono text-indigo-400 font-bold">{formatWithCommas(Math.round(data.directLaborAllocated))}</td>
                        <td className="px-4 py-3.5 text-center font-mono text-sky-500 font-black">{formatWithCommas(Math.round(data.sharedLaborAllocated))}</td>
                        <td className="px-4 py-3.5 text-center font-mono text-amber-400 font-bold">{formatWithCommas(Math.round(data.overheadAllocated))}</td>
                        <td className="px-4 py-3.5 text-left font-mono font-black text-rose-400 bg-slate-950/20">{formatWithCommas(Math.round(data.totalAllocated))}</td>
                      </tr>
                    );
                  })}
                  
                  {/* Row for totals */}
                  <tr className="bg-slate-950 border-t-2 border-slate-800 font-extrabold text-slate-300">
                    <td className="px-4 py-3 text-slate-300">۱. سرجمع تسهیم‌شده سیستم (سیستمی):</td>
                    <td className="px-4 py-3 text-center font-mono text-emerald-400">{formatWithCommas(Math.round(totalAllocatedMaterialCost))}</td>
                    <td className="px-4 py-3 text-center font-mono text-indigo-400">{formatWithCommas(Math.round(totalAllocatedDirectLabor))}</td>
                    <td className="px-4 py-3 text-center font-mono text-sky-500">{formatWithCommas(Math.round(totalAllocatedSharedLabor))}</td>
                    <td className="px-4 py-3 text-center font-mono text-amber-400">{formatWithCommas(Math.round(totalAllocatedOverhead))}</td>
                    <td className="px-4 py-3 text-left font-mono text-rose-400 bg-slate-950/40">{formatWithCommas(Math.round(totalAllocatedMaterialCost + totalAllocatedDirectLabor + totalAllocatedSharedLabor + totalAllocatedOverhead))}</td>
                  </tr>

                  {/* Row for official ledger values */}
                  <tr className="bg-slate-950/80 border-t border-slate-900 text-slate-300">
                    <td className="px-4 py-3 text-indigo-300 font-black">
                      ۲. ثبتی دفاتر حسابداری (دفتر واقعی):
                      <span className="block text-[8px] font-sans font-normal text-indigo-400">بایگانی/انتقالی از سیستم حسابداری</span>
                    </td>
                    <td className="px-4 py-3 text-center font-mono text-indigo-400 font-black bg-indigo-950/15">
                      {formatWithCommas(Math.round(overhead?.transferredAccountingCogs || 0))}
                      <span className="block text-[8px] font-sans font-normal text-slate-500">بهای تمام شده انتقالی</span>
                    </td>
                    <td className="px-4 py-3 text-center font-mono text-indigo-400">
                      {formatWithCommas(Math.round(totalActualDirectLabor))}
                      <span className="block text-[8px] font-sans font-normal text-slate-500">لیست حقوق مستقیم</span>
                    </td>
                    <td className="px-4 py-3 text-center font-mono text-sky-300">
                      {formatWithCommas(Math.round(totalActualSharedLabor))}
                      <span className="block text-[8px] font-sans font-normal text-slate-500">کل کادر ثابت کارگاه</span>
                    </td>
                    <td className="px-4 py-3 text-center font-mono text-amber-400">
                      {formatWithCommas(Math.round(totalActualOverhead))}
                      <span className="block text-[8px] font-sans font-normal text-slate-500">مخارج سربار دفتری</span>
                    </td>
                    <td className="px-4 py-3 text-left font-mono text-indigo-400 bg-slate-950/30 font-black">
                      {formatWithCommas(Math.round((overhead?.transferredAccountingCogs || 0) + totalActualDirectLabor + totalActualSharedLabor + totalActualOverhead))}
                    </td>
                  </tr>

                  {/* Row for differences */}
                  <tr className="bg-slate-950 border-t border-slate-900 border-dashed text-slate-400 font-bold">
                    <td className="px-4 py-3 text-slate-400">
                      ۳. تفاضل و مغایرت نهایی ترازنامه:
                      <span className="block text-[8px] font-sans font-normal text-slate-500">(تسهیم سیستمی - واقعی دفاتر)</span>
                    </td>
                    
                    {/* Material Cost Difference */}
                    <td className={`px-4 py-3 text-center font-mono font-black ${
                      Math.abs(Math.round(totalAllocatedMaterialCost - (overhead?.transferredAccountingCogs || 0))) < 1000 
                        ? 'text-emerald-400' 
                        : 'text-amber-400'
                    }`}>
                      {formatWithCommas(Math.round(totalAllocatedMaterialCost - (overhead?.transferredAccountingCogs || 0)))}
                      <span className="block text-[8px] font-sans font-normal text-slate-500">تفاوت بهای مواد خام</span>
                    </td>

                    {/* Direct Labor Difference */}
                    <td className={`px-4 py-3 text-center font-mono font-black ${
                      Math.abs(Math.round(totalActualDirectLabor - totalAllocatedDirectLabor)) < 1000 
                        ? 'text-emerald-400' 
                        : 'text-amber-400'
                    }`}>
                      {formatWithCommas(Math.round(totalActualDirectLabor - totalAllocatedDirectLabor))}
                      <span className="block text-[8px] font-sans font-normal text-slate-500">جذب‌نشده / مغایرت</span>
                    </td>

                    {/* Shared Labor Difference */}
                    <td className={`px-4 py-3 text-center font-mono font-black ${
                      Math.abs(Math.round(totalActualSharedLabor - totalAllocatedSharedLabor)) < 1000 
                        ? 'text-emerald-400' 
                        : 'text-amber-400'
                    }`}>
                      {formatWithCommas(Math.round(totalActualSharedLabor - totalAllocatedSharedLabor))}
                      <span className="block text-[8px] font-sans font-normal text-slate-500">انحراف کادر ثابت</span>
                    </td>

                    {/* Overhead Difference */}
                    <td className={`px-4 py-3 text-center font-mono font-black ${
                      Math.abs(Math.round(totalActualOverhead - totalAllocatedOverhead)) < 1000 
                        ? 'text-emerald-400' 
                        : 'text-amber-400'
                    }`}>
                      {formatWithCommas(Math.round(totalActualOverhead - totalAllocatedOverhead))}
                      <span className="block text-[8px] font-sans font-normal text-slate-500">انحراف مخارج سربار</span>
                    </td>

                    {/* Grand Total Difference */}
                    <td className="px-4 py-3 text-left font-mono font-black text-rose-500 bg-slate-950/20">
                      {formatWithCommas(Math.round(
                        (totalAllocatedMaterialCost + totalAllocatedDirectLabor + totalAllocatedSharedLabor + totalAllocatedOverhead) -
                        ((overhead?.transferredAccountingCogs || 0) + totalActualDirectLabor + totalActualSharedLabor + totalActualOverhead)
                      ))}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <>
              {/* Loss Making Warnings Section */}
              {searchedLossyProductsList.length > 0 && (
                <div className="p-4 bg-rose-950/20 border border-rose-900/30 rounded-2xl space-y-3">
                  <div className="flex items-center gap-2 text-rose-400 font-bold text-sm">
                    <AlertTriangle className="h-5 w-5 text-rose-500 animate-bounce" />
                    هشدار جدی: سیستم {toPersianDigits(searchedLossyProductsList.length)} محصول زیان‌ده فعال ردیابی کرده است!
                  </div>
                  <p className="text-xs text-rose-300 leading-relaxed">این کالاها با قیمتی تولید می‌شوند که بالاتر از قیمت مصوب فروش نهایی یا خالص دریافتی می‌باشد. لطفا هرچه سریع‌تر قیمت خرید مواد اولیه را کاهش یا قیمت فروش نهایی را افزایش دهید.</p>
                  
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 font-mono">
                    {searchedLossyProductsList.map((x, idx) => (
                      <div key={x.sale?.id || `${x.prod.id}-${idx}`} className="bg-slate-900/80 border border-rose-900/30 p-3 rounded-xl text-xs flex flex-wrap justify-between items-center gap-2 shadow-sm min-w-0">
                        <div className="min-w-0 break-words">
                          <strong className="block text-white font-sans mb-1 truncate">{x.prod.name}</strong>
                          <span className="text-slate-400 break-words">فروش: <span dir="ltr" className="tabular-nums inline-block">{formatWithCommas(x.prod.salePrice)}</span> <span className="text-slate-700 font-normal">| تمام شده: <span dir="ltr" className="tabular-nums inline-block">{formatWithCommas(x.unitCogs ?? x.prod.cogsPrice)}</span></span></span>
                        </div>
                        <div className="text-rose-400 font-bold break-words shrink-0">
                          ضرر: <span dir="ltr" className="tabular-nums inline-block">{formatWithCommas(Math.abs(x.profitValue))}</span> ریال
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Profits Table */}
              <div id="sales-profit-loss-table" className="border border-slate-800 rounded-2xl overflow-hidden bg-slate-900/40 shadow-sm overflow-x-auto">
                <table className="min-w-full text-right text-sm">
                  <thead className="bg-slate-950">
                    <tr>
                      <th className="px-4 py-3 text-xs font-semibold text-slate-400">کد</th>
                      <th className="px-4 py-3 text-xs font-semibold text-slate-400">عنوان فرآورده غدایی نهایی</th>
                      <th className="px-4 py-3 text-xs font-semibold text-slate-400 text-center">حجم کل فروش</th>
                      <th className="px-4 py-3 text-xs font-semibold text-slate-400 text-left">مجموع فاکتور فروش خالص</th>
                      <th className="px-4 py-3 text-xs font-semibold text-slate-400 text-left">مجموع بهای کل تولید (COGS)</th>
                      <th className="px-4 py-3 text-xs font-semibold text-slate-400 text-left">سود ناخالص دوره</th>
                      <th className="px-4 py-3 text-xs font-semibold text-slate-400 text-center font-bold">بازخورد سوددهی</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {searchedProductsWithLossAndProfit.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-slate-500 italic">هیچ موردی منطبق بر فیلتر جستجوی شما یافت نشد یا داده‌ای در این بازه زمانی وجود ندارد.</td>
                      </tr>
                    ) : (
                      <>
                        {searchedProductsWithLossAndProfit.map((x, idx) => {
                          const hasFormula = db.productFormulas.some(f => doesFormulaMatchProduct(f.productId, x.prod) && f.periodId === activePeriodId && f.ingredients.length > 0);
                          const supplyType = getProductSupplyType(x.prod, hasFormula);
                          const pDeptId = resolveProductDepartmentId(x.prod.categoryId);
                          const deptName = pDeptId === UNASSIGNED_DEPT_ID
                            ? `تخصیص‌نیافته (${categoryByIdMap[x.prod.categoryId]?.name || 'نامشخص'})`
                            : (departments.find(d => d.id === pDeptId)?.name || 'نامشخص');
                          return (
                            <tr key={x.sale?.id || `${x.prod.id}-${idx}`} className="hover:bg-slate-900/60 transition-colors">
                              <td className="px-4 py-3.5 font-mono text-slate-500 text-xs">{x.prod.code}</td>
                              <td className="px-4 py-3">
                                <div className="font-bold text-white">{x.prod.name}</div>
                                <div className="flex flex-wrap items-center gap-2 mt-1">
                                  <span className="text-[10px] text-slate-400">قیمت مصوب: {formatWithCommas(Math.round(x.prod.salePrice))}</span>
                                  <span className={`inline-flex items-center text-[9px] font-black px-1 py-0.5 rounded border ${pDeptId === UNASSIGNED_DEPT_ID ? 'bg-amber-500/10 text-amber-300 border-amber-500/30' : 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20'}`}>دپارتمان: {deptName}</span>
                                  {supplyType === 'resale' ? (
                                    <span className="inline-flex items-center text-[9px] font-black bg-sky-500/15 text-sky-300 border border-sky-500/30 px-1.5 py-0.5 rounded">خریداری</span>
                                  ) : supplyType === 'repackaged' ? (
                                    <span className="inline-flex items-center text-[9px] font-black bg-violet-500/15 text-violet-300 border border-violet-500/30 px-1.5 py-0.5 rounded">خریداری (تبدیلی)</span>
                                  ) : hasFormula ? (
                                    <span className="inline-flex items-center text-[9px] font-black bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-1.5 py-0.5 rounded">تولیدی فرمول‌دار</span>
                                  ) : (
                                    <span className="inline-flex items-center text-[9px] font-black bg-amber-500/15 text-amber-300 border border-amber-500/30 px-1.5 py-0.5 rounded">تولیدی بدون فرمول</span>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-center font-mono font-bold text-slate-300">{formatWithCommas(Number(Number(x.sale.qtySold).toFixed(2)))} {x.prod.unit}</td>
                              <td className="px-4 py-3 text-left font-mono text-slate-100">{formatWithCommas(Math.round(x.sale.netSalesAmount))}</td>
                              <td className="px-4 py-3 text-left font-mono text-slate-400">{formatWithCommas(Math.round(x.totalCOGS))}</td>
                              <td className={`px-4 py-3 text-left font-mono font-bold ${x.isLossMaking ? 'text-rose-400' : 'text-emerald-400'}`}>
                                {formatWithCommas(Math.round(x.profitValue))} ریال
                              </td>
                              <td className="px-4 py-3 text-center">
                                {x.isLossMaking ? (
                                  <span className="font-bold text-xs bg-rose-500/10 text-rose-400 p-1 px-3 rounded-full border border-rose-500/20">زیان ده ✖</span>
                                ) : (
                                  <span className="font-bold text-xs bg-emerald-500/10 text-emerald-500 p-1 px-3 rounded-full border border-emerald-500/20">سودآور ✔</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        
                        {/* Row for Grand Totals of Filtered Products */}
                        <tr className="bg-slate-950 border-t-2 border-slate-800 font-extrabold text-slate-200">
                          <td className="px-4 py-3.5 text-xs text-slate-400 font-bold">جمع کل</td>
                          <td className="px-4 py-3.5 font-sans text-right text-xs text-slate-300">
                            {toPersianDigits(searchedProductsWithLossAndProfit.length)} فرآورده فیلتر شده
                          </td>
                          <td className="px-4 py-3.5 text-center font-mono font-bold text-slate-300 text-xs">
                            {formatWithCommas(Number(Number(searchedTotals.qtySoldSum).toFixed(2)))}
                          </td>
                          <td className="px-4 py-3.5 text-left font-mono text-emerald-400 text-xs font-black">
                            {formatWithCommas(Math.round(searchedTotals.netSalesAmountSum))} ریال
                          </td>
                          <td className="px-4 py-3.5 text-left font-mono text-slate-300 text-xs">
                            {formatWithCommas(Math.round(searchedTotals.totalCogsSum))} ریال
                          </td>
                          <td className={`px-4 py-3.5 text-left font-mono text-xs font-black bg-slate-900/20 ${searchedTotals.profitValueSum >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {formatWithCommas(Math.round(searchedTotals.profitValueSum))} ریال
                          </td>
                          <td className="px-4 py-3.5 text-center">
                            {searchedTotals.profitValueSum >= 0 ? (
                              <span className="font-bold text-xs bg-emerald-500/10 text-emerald-400 p-1 px-3 rounded-full border border-emerald-500/20">سود کل دوره ✔</span>
                            ) : (
                              <span className="font-bold text-xs bg-rose-500/10 text-rose-400 p-1 px-3 rounded-full border border-rose-500/20">زیان کل دوره ✖</span>
                            )}
                          </td>
                        </tr>
                      </>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Simple custom SVG visual graphs representing Monthly overall Share of Product categories percentage */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
                <div className="bg-slate-950 border border-slate-800 p-5 rounded-3xl space-y-3">
                  <h4 className="text-xs font-bold text-slate-300 flex items-center gap-1"><PieChart className="h-4 w-4" /> توزیع درصد سهم فروش محصولات نسبت به کل بازار</h4>
                  <p className="text-[10px] text-slate-500">سهم درصدی وزن یا تعداد خالص فروش هر گروه به صورت کیک چارت متناسب</p>
                  
                  <div className="space-y-2 pt-2">
                    {productsWithLossAndProfit.map((x, idx) => {
                      const pct = totalSalesRevenueNet > 0 ? (x.sale.netSalesAmount / totalSalesRevenueNet) * 100 : 0;
                      return (
                        <div key={x.sale?.id || `${x.prod.id}-${idx}`} className="space-y-1">
                          <div className="flex justify-between text-xs font-bold text-slate-300">
                            <span>{x.prod.name}</span>
                            <span>{toPersianDigits(pct.toFixed(1))}% ({formatWithCommas(x.sale.netSalesAmount)} ریال)</span>
                          </div>
                          <div className="w-full bg-slate-900 h-2.5 rounded-full overflow-hidden">
                            <div 
                              className="bg-rose-600 h-full rounded-full transition-all duration-1000" 
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="bg-slate-950 border border-slate-800 p-5 rounded-3xl flex flex-col justify-start space-y-4 md:self-start w-full">
                  <div>
                    <h4 className="text-xs font-bold text-slate-300 flex items-center gap-1">
                      <BarChart3 className="h-4 w-4" /> وضعیت حاشیه سود کل ناخالص دوره فعال
                    </h4>
                    <p className="text-[10px] text-slate-500 mb-4">آمار کلیدی درآمد ماه مالی ثبت شده به تفکیک</p>
                  </div>

                  <div className="grid grid-cols-2 gap-3 mb-2 font-mono text-center">
                    <div className="p-3 bg-slate-900 border border-slate-800 rounded-2xl col-span-2 sm:col-span-1">
                      <span className="block text-[10px] text-slate-400 font-sans">فروش خالص کل دوره</span>
                      <strong className="block text-sm font-bold text-rose-500 mt-1">{formatWithCommas(totalSalesRevenueNet)} ریال</strong>
                    </div>
                    <div className="p-3 bg-slate-900 border border-slate-800 rounded-2xl col-span-2 sm:col-span-1">
                      <span className="block text-[10px] text-slate-400 font-sans">تعداد فرآورده‌ها در تحلیل</span>
                      <strong className="block text-sm font-bold text-slate-200 mt-1">{toPersianDigits(activeSalesRecords.length)} ردیف</strong>
                    </div>
                    
                    {/* Separated profit and loss bento items */}
                    <div className="p-3 bg-emerald-950/30 border border-emerald-900/30 rounded-2xl col-span-2 sm:col-span-1">
                      <span className="block text-[10px] text-emerald-400 font-sans">جمع کل سود (محصولات سودده)</span>
                      <strong className="block text-sm font-bold text-emerald-400 mt-1">{formatWithCommas(totalProfitSum)} ریال</strong>
                    </div>
                    
                    <div className="p-3 bg-rose-950/30 border border-rose-900/30 rounded-2xl col-span-2 sm:col-span-1">
                      <span className="block text-[10px] text-rose-400 font-sans">جمع کل زیان (محصولات زیان‌ده)</span>
                      <strong className="block text-sm font-bold text-rose-400 mt-1">{formatWithCommas(totalLossSum)} ریال</strong>
                    </div>
                  </div>

                  <div className="p-3 bg-rose-950/10 border border-rose-900/20 rounded-2xl flex items-center justify-between text-xs">
                    <span className="text-rose-300 font-bold">جمع زیان کالاهایی که زیان است (مجموع زیان خالص):</span>
                    <strong className="font-bold text-rose-400 font-mono text-xs">{formatWithCommas(totalLossSum)} ریال</strong>
                  </div>

                  <div className={`p-3.5 rounded-2xl flex items-center justify-between border ${
                    (totalProfitSum - totalLossSum) >= 0 
                      ? 'bg-emerald-950/40 text-emerald-200 border-emerald-900/30' 
                      : 'bg-rose-950/40 text-rose-200 border-rose-900/30'
                  }`}>
                    <span className="text-xs font-semibold">حاشیه سودآوری کل فرآورده‌ها (خالص):</span>
                    <strong className="text-sm font-bold font-mono">
                      {formatWithCommas(totalProfitSum - totalLossSum)} ریال
                    </strong>
                  </div>
                </div>
              </div>
            </>
        </div>
      )}


      {/* ================= TAB 4.5: PERIOD PERFORMANCE COMPARISON ================= */}
      {activeTab === 'comparison' && (
        <div id="cogs-comparison-printable" className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-lg font-black text-white flex items-center gap-1.5">
                <Activity className="h-5 w-5 text-indigo-400" /> مقایسه عملکرد دوره قبل نسبت به ماه جاری
              </h3>
              <p className="text-xs text-slate-400 mt-1">تحلیل روند فروش مقداری و ریالی فرآورده‌های نهایی کارگاه به تفکیک دپارتمان‌های تولیدی</p>
            </div>
            
            <div className="flex flex-wrap items-center gap-2">
              <button 
                onClick={printComparisonReport} 
                className="text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white p-2.5 px-5 rounded-xl shadow-lg shadow-indigo-600/10 flex items-center gap-2 transition-all cursor-pointer"
              >
                <Printer className="h-4.5 w-4.5" /> چاپ گزارش مقایسه‌ای پیشرفته
              </button>
            </div>
          </div>

          {/* KPI Dashboard Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5">
            <div className="bg-slate-950 border border-slate-800 p-4 rounded-2xl flex flex-col justify-between min-w-0">
              <span className="text-xs text-slate-400 font-medium">مجموع درآمد دوره قبل ({comparisonPrevLabel})</span>
              <div className="mt-2 flex flex-wrap items-baseline gap-1 min-w-0">
                <span className="text-xs sm:text-sm font-black text-white font-mono tabular-nums tracking-tight break-words">{formatWithCommas(Math.round(processedComparisonTotals.priorRevSum))}</span>
                <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
              </div>
            </div>
            <div className="bg-slate-950 border border-slate-800 p-4 rounded-2xl flex flex-col justify-between min-w-0">
              <span className="text-xs text-slate-400 font-medium">مجموع درآمد ماه جاری ({PERSIAN_MONTHS[selectedCogsMonth - 1]} {toPersianDigits(selectedCogsYear)})</span>
              <div className="mt-2 flex flex-wrap items-baseline gap-1 min-w-0">
                <span className="text-xs sm:text-sm font-black text-white font-mono tabular-nums tracking-tight break-words">{formatWithCommas(Math.round(processedComparisonTotals.currentRevSum))}</span>
                <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
              </div>
            </div>
            <div className="bg-slate-950 border border-slate-800 p-4 rounded-2xl flex flex-col justify-between min-w-0">
              <span className="text-xs text-slate-400 font-medium">تغییر ریالی درآمد کل</span>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                <div className="flex flex-wrap items-baseline gap-1 min-w-0">
                  <span dir="ltr" className={`text-xs sm:text-sm font-black font-mono tabular-nums tracking-tight break-words inline-block ${processedComparisonTotals.revGrowthSum >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {processedComparisonTotals.revGrowthSum >= 0 ? '+' : ''}{formatWithCommas(Math.round(processedComparisonTotals.revGrowthSum))}
                  </span>
                  <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
                </div>
                <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold border shrink-0 ${processedComparisonTotals.revGrowthSum >= 0 ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-rose-500/10 text-rose-400 border-rose-500/20'}`}>
                  {processedComparisonTotals.revGrowthSum >= 0 ? 'رشد' : 'کاهش'}
                </span>
              </div>
            </div>
            <div className="bg-slate-950 border border-slate-800 p-4 rounded-2xl flex flex-col justify-between min-w-0">
              <span className="text-xs text-slate-400 font-medium truncate">نسبت درصد ارتقای فروش ریالی</span>
              <div className="mt-2 flex items-baseline gap-1 min-w-0">
                <span dir="ltr" className={`text-xs sm:text-sm font-black font-mono tabular-nums tracking-tight inline-block ${processedComparisonTotals.revGrowthSum >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {processedComparisonTotals.revGrowthSum >= 0 ? '+' : ''}
                  {processedComparisonTotals.priorRevSum > 0 
                    ? (processedComparisonTotals.revGrowthSum / processedComparisonTotals.priorRevSum * 100).toFixed(1) 
                    : '100'}%
                </span>
              </div>
            </div>
            <div className="bg-slate-950 border border-slate-800 p-4 rounded-2xl flex flex-col justify-between min-w-0">
              <span className="text-xs text-slate-400 font-medium">نسبت درصد ارتقای فروش تعدادی</span>
              <div className="mt-2 flex items-baseline gap-1">
                {(() => {
                  const totalQtyGrowth = processedComparisonTotals.currentQtySum - processedComparisonTotals.priorQtySum;
                  const qtyGrowthPctVal = processedComparisonTotals.priorQtySum > 0 
                    ? ((totalQtyGrowth / processedComparisonTotals.priorQtySum) * 100).toFixed(1) 
                    : (processedComparisonTotals.currentQtySum > 0 ? '100' : '0');
                  return (
                    <span className={`text-xs sm:text-sm font-black font-mono tabular-nums tracking-tight ${totalQtyGrowth >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {totalQtyGrowth >= 0 ? '+' : ''}{qtyGrowthPctVal}%
                    </span>
                  );
                })()}
              </div>
            </div>
          </div>

          {/* Filtering, Grouping and Sorting Control Center */}
          <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="w-full sm:w-56 relative">
                  <Search className="absolute right-3 top-2.5 h-4 w-4 text-slate-500" />
                  <input
                    type="text"
                    placeholder="جستجو در نام فرآورده یا کد..."
                    value={comparisonSearch}
                    onChange={(e) => setComparisonSearch(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 text-slate-200 pl-4 pr-9 py-2 rounded-xl text-xs placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <SearchableSelect
                  variant="dark"
                  value={comparisonCategoryFilter}
                  onChange={(val) => setComparisonCategoryFilter(val || 'all')}
                  placeholder="همه دپارتمان‌ها (کل فرآورده‌ها)"
                  searchPlaceholder="جستجوی دپارتمان..."
                  className="w-full sm:w-64"
                  options={[
                    { value: 'all', label: 'همه دپارتمان‌ها (کل فرآورده‌ها)' },
                    ...departmentFilterOptions.map(dept => ({ value: dept.id, label: dept.name })),
                  ]}
                />

                <select
                  value={comparisonSortMode}
                  onChange={(e) => setComparisonSortMode(e.target.value as any)}
                  className="bg-slate-900 border border-slate-800 text-indigo-400 font-bold px-3 py-1.5 rounded-xl text-xs focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="default">مرتب‌سازی: پیش‌فرض</option>
                  <option value="growth_desc">رشد فیزیکی: بیشترین به کمترین (نزولی)</option>
                  <option value="growth_asc">رشد فیزیکی: کمترین به بیشترین (صعودی)</option>
                  <option value="rev_growth_desc">ارتقای درآمد: بیشترین به کمترین (نزولی)</option>
                  <option value="rev_growth_asc">ارتقای درآمد: کمترین به بیشترین (صعودی)</option>
                </select>
              </div>

              <div className="flex items-center gap-3 border-t border-slate-900 md:border-0 pt-3 md:pt-0">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={comparisonGroupByDepartment}
                    onChange={(e) => setComparisonGroupByDepartment(e.target.checked)}
                    className="rounded border-slate-800 bg-slate-900 text-indigo-600 focus:ring-0 focus:ring-offset-0 h-4 w-4 cursor-pointer"
                  />
                  <span className="text-xs font-bold text-slate-300">دسته‌بندی به تفکیک دپارتمان‌های تولیدی</span>
                </label>
              </div>
            </div>

            {/* Quick Filter Badges for Positive / Negative Growth */}
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-900 text-xs font-bold">
              <span className="text-slate-500 text-[11px] font-medium ml-1">فیلترهای سریع رشد:</span>
              <button
                type="button"
                onClick={() => setComparisonGrowthFilter('all')}
                className={`px-3 py-1 rounded-xl transition-all cursor-pointer ${
                  comparisonGrowthFilter === 'all'
                    ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
                    : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
                }`}
              >
                همه کالاها ({growthComparisonList.length})
              </button>
              <button
                type="button"
                onClick={() => setComparisonGrowthFilter('positive_qty')}
                className={`px-3 py-1 rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
                  comparisonGrowthFilter === 'positive_qty'
                    ? 'bg-emerald-600 text-white shadow-md shadow-emerald-600/20 font-black'
                    : 'bg-emerald-950/30 text-emerald-400 hover:bg-emerald-900/40 border border-emerald-800/40'
                }`}
              >
                <TrendingUp className="h-3.5 w-3.5" />
                کالاهای با رشد مثبت (+تعداد)
              </button>
              <button
                type="button"
                onClick={() => setComparisonGrowthFilter('negative_qty')}
                className={`px-3 py-1 rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
                  comparisonGrowthFilter === 'negative_qty'
                    ? 'bg-rose-600 text-white shadow-md shadow-rose-600/20 font-black'
                    : 'bg-rose-950/30 text-rose-400 hover:bg-rose-900/40 border border-rose-800/40'
                }`}
              >
                <TrendingDown className="h-3.5 w-3.5" />
                کالاهای با رشد منفی (-تعداد)
              </button>
              <button
                type="button"
                onClick={() => setComparisonGrowthFilter('positive_rev')}
                className={`px-3 py-1 rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
                  comparisonGrowthFilter === 'positive_rev'
                    ? 'bg-teal-600 text-white shadow-md shadow-teal-600/20 font-black'
                    : 'bg-teal-950/30 text-teal-300 hover:bg-teal-900/40 border border-teal-800/40'
                }`}
              >
                <TrendingUp className="h-3.5 w-3.5" />
                ارتقای درآمد (+درآمد)
              </button>
              <button
                type="button"
                onClick={() => setComparisonGrowthFilter('negative_rev')}
                className={`px-3 py-1 rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
                  comparisonGrowthFilter === 'negative_rev'
                    ? 'bg-amber-600 text-white shadow-md shadow-amber-600/20 font-black'
                    : 'bg-amber-950/30 text-amber-300 hover:bg-amber-900/40 border border-amber-800/40'
                }`}
              >
                <TrendingDown className="h-3.5 w-3.5" />
                افت درآمد (-درآمد)
              </button>
            </div>
          </div>

          {/* Main Comparison Table */}
          <div className="border border-slate-800 rounded-2xl overflow-hidden bg-slate-900/40 shadow-sm overflow-x-auto">
            <table className="min-w-full text-right text-sm">
              <thead className="bg-slate-950 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3 text-xs font-semibold text-slate-400">فرآورده نهایی</th>
                  <th className="px-4 py-3 text-xs font-semibold text-slate-400 text-center">مقدار فروش قبلی ({comparisonPrevLabel})</th>
                  <th className="px-4 py-3 text-xs font-semibold text-slate-400 text-center">مقدار فروش جدید ({PERSIAN_MONTHS[selectedCogsMonth - 1]} {toPersianDigits(selectedCogsYear)})</th>
                  
                  {/* Quantity Growth Sortable Column Header */}
                  <th 
                    onClick={() => setComparisonSortMode(prev => prev === 'growth_desc' ? 'growth_asc' : 'growth_desc')}
                    className="px-4 py-3 text-xs font-semibold text-slate-300 hover:text-white text-center cursor-pointer select-none transition-colors group"
                    title="کلیک جهت مرتب‌سازی بر اساس رشد فیزیکی"
                  >
                    <div className="flex items-center justify-center gap-1.5">
                      <span>رشد فیزیکی فروش</span>
                      {comparisonSortMode === 'growth_desc' && <ArrowDown className="h-3.5 w-3.5 text-indigo-400 font-bold" />}
                      {comparisonSortMode === 'growth_asc' && <ArrowUp className="h-3.5 w-3.5 text-indigo-400 font-bold" />}
                      {comparisonSortMode !== 'growth_desc' && comparisonSortMode !== 'growth_asc' && (
                        <ArrowUpDown className="h-3.5 w-3.5 text-slate-600 group-hover:text-slate-400 transition-colors" />
                      )}
                    </div>
                  </th>

                  <th className="px-4 py-3 text-xs font-semibold text-slate-400 text-left">فروش مالی قبلی (ریال)</th>
                  <th className="px-4 py-3 text-xs font-semibold text-slate-400 text-left">فروش مالی جدید (ریال)</th>

                  {/* Revenue Growth Sortable Column Header */}
                  <th 
                    onClick={() => setComparisonSortMode(prev => prev === 'rev_growth_desc' ? 'rev_growth_asc' : 'rev_growth_desc')}
                    className="px-4 py-3 text-xs font-semibold text-indigo-400 hover:text-indigo-300 text-left bg-indigo-950/20 font-bold cursor-pointer select-none transition-colors group"
                    title="کلیک جهت مرتب‌سازی بر اساس ارتقای درآمد"
                  >
                    <div className="flex items-center justify-start gap-1.5">
                      <span>ارتقای درآمد (ریال)</span>
                      {comparisonSortMode === 'rev_growth_desc' && <ArrowDown className="h-3.5 w-3.5 text-indigo-400 font-bold" />}
                      {comparisonSortMode === 'rev_growth_asc' && <ArrowUp className="h-3.5 w-3.5 text-indigo-400 font-bold" />}
                      {comparisonSortMode !== 'rev_growth_desc' && comparisonSortMode !== 'rev_growth_asc' && (
                        <ArrowUpDown className="h-3.5 w-3.5 text-indigo-500/60 group-hover:text-indigo-400 transition-colors" />
                      )}
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800 text-xs">
                {comparisonGroupByDepartment ? (
                  departmentFilterOptions.map(cat => {
                    const catItems = processedComparisonList.filter(g => resolveProductDepartmentId(g.prod.categoryId) === cat.id);
                    if (catItems.length === 0) return null;

                    let catPriorQty = 0;
                    let catCurrentQty = 0;
                    let catPriorRev = 0;
                    let catCurrentRev = 0;
                    let catRevGrowth = 0;

                    return (
                      <React.Fragment key={cat.id}>
                        {/* Category Row */}
                        <tr className="bg-slate-900/80 font-bold border-b border-slate-800">
                          <td colSpan={7} className="px-4 py-2.5 text-indigo-300 font-extrabold">
                            دپارتمان: {cat.name}
                          </td>
                        </tr>

                        {/* Category Items */}
                        {catItems.map((g, idx) => {
                          catPriorQty += g.priorQty;
                          catCurrentQty += g.currentQty;
                          catPriorRev += g.priorRev;
                          catCurrentRev += g.currentRev;
                          catRevGrowth += g.revGrowth;

                          return (
                            <tr key={`${cat.id}-${g.prod.id}-${idx}`} className="hover:bg-slate-900/40 transition-colors">
                              <td className="px-4 py-3 font-semibold text-slate-200 pl-8">{g.prod.name} ({g.prod.code || '-'})</td>
                              <td className="px-4 py-3 text-center font-mono text-slate-400">{formatWithCommas(g.priorQty)} <span className="text-[10px] text-slate-600">{g.prod.unit}</span></td>
                              <td className="px-4 py-3 text-center font-mono text-slate-200">{formatWithCommas(g.currentQty)} <span className="text-[10px] text-slate-600">{g.prod.unit}</span></td>
                              <td className="px-4 py-3 text-center">
                                {g.qtyGrowth >= 0 ? (
                                  <span className="inline-flex items-center gap-1 text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full text-[10px] font-bold border border-emerald-500/20">
                                    +{formatWithCommas(g.qtyGrowth)} ({formatWithCommas(g.qtyGrowthPct)}%)
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-rose-400 bg-rose-500/10 px-2 py-0.5 rounded-full text-[10px] font-bold border border-rose-500/20">
                                    {formatWithCommas(g.qtyGrowth)} ({formatWithCommas(g.qtyGrowthPct)}%)
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-left font-mono text-slate-400">{formatWithCommas(Math.round(g.priorRev))}</td>
                              <td className="px-4 py-3 text-left font-mono text-slate-300">{formatWithCommas(Math.round(g.currentRev))}</td>
                              <td className="px-4 py-3 text-left font-mono font-bold bg-indigo-950/5">
                                {g.revGrowth >= 0 ? (
                                  <span className="text-emerald-400">+{formatWithCommas(Math.round(g.revGrowth))}</span>
                                ) : (
                                  <span className="text-rose-400">{formatWithCommas(Math.round(g.revGrowth))}</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}

                        {/* Category Subtotal Row */}
                        <tr className="bg-slate-950/40 font-bold border-b border-slate-800">
                          <td className="px-4 py-2.5 text-slate-300 italic pl-6">سرجمع {cat.name}</td>
                          <td className="px-4 py-2.5 text-center font-mono text-slate-400">{formatWithCommas(Number(catPriorQty.toFixed(2)))}</td>
                          <td className="px-4 py-2.5 text-center font-mono text-slate-300">{formatWithCommas(Number(catCurrentQty.toFixed(2)))}</td>
                          <td className="px-4 py-2.5 text-center">
                            {catCurrentQty - catPriorQty >= 0 ? (
                              <span className="text-emerald-400 text-[10px]">
                                +{formatWithCommas(Number((catCurrentQty - catPriorQty).toFixed(2)))} ({formatWithCommas(catPriorQty > 0 ? Math.round(((catCurrentQty - catPriorQty) / catPriorQty) * 10000) / 100 : 100)}%)
                              </span>
                            ) : (
                              <span className="text-rose-400 text-[10px]">
                                {formatWithCommas(Number((catCurrentQty - catPriorQty).toFixed(2)))} ({formatWithCommas(catPriorQty > 0 ? Math.round(((catCurrentQty - catPriorQty) / catPriorQty) * 10000) / 100 : 100)}%)
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-left font-mono text-slate-400">{formatWithCommas(Math.round(catPriorRev))}</td>
                          <td className="px-4 py-2.5 text-left font-mono text-slate-300">{formatWithCommas(Math.round(catCurrentRev))}</td>
                          <td className="px-4 py-2.5 text-left font-mono bg-indigo-950/10">
                            {catRevGrowth >= 0 ? (
                              <span className="text-emerald-400">+{formatWithCommas(Math.round(catRevGrowth))}</span>
                            ) : (
                              <span className="text-rose-400">{formatWithCommas(Math.round(catRevGrowth))}</span>
                            )}
                          </td>
                        </tr>
                      </React.Fragment>
                    );
                  })
                ) : (
                  processedComparisonList.map((g, idx) => (
                    <tr key={`${g.prod.id}-${idx}`} className="hover:bg-slate-900/40 transition-colors">
                      <td className="px-4 py-3 font-semibold text-slate-200">{g.prod.name} ({g.prod.code || '-'})</td>
                      <td className="px-4 py-3 text-center font-mono text-slate-400">{formatWithCommas(g.priorQty)} <span className="text-[10px] text-slate-600">{g.prod.unit}</span></td>
                      <td className="px-4 py-3 text-center font-mono text-slate-200">{formatWithCommas(g.currentQty)} <span className="text-[10px] text-slate-600">{g.prod.unit}</span></td>
                      <td className="px-4 py-3 text-center">
                        {g.qtyGrowth >= 0 ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full text-[10px] font-bold border border-emerald-500/20">
                            +{formatWithCommas(g.qtyGrowth)} ({formatWithCommas(g.qtyGrowthPct)}%)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-400 bg-rose-500/10 px-2 py-0.5 rounded-full text-[10px] font-bold border border-rose-500/20">
                            {formatWithCommas(g.qtyGrowth)} ({formatWithCommas(g.qtyGrowthPct)}%)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-left font-mono text-slate-400">{formatWithCommas(Math.round(g.priorRev))}</td>
                      <td className="px-4 py-3 text-left font-mono text-slate-300">{formatWithCommas(Math.round(g.currentRev))}</td>
                      <td className="px-4 py-3 text-left font-mono font-bold bg-indigo-950/5">
                        {g.revGrowth >= 0 ? (
                          <span className="text-emerald-400">+{formatWithCommas(Math.round(g.revGrowth))}</span>
                        ) : (
                          <span className="text-rose-400">{formatWithCommas(Math.round(g.revGrowth))}</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}

                {/* Grand Total Row */}
                <tr className="bg-slate-950 border-t-2 border-slate-800 font-extrabold text-slate-200">
                  <td className="px-4 py-3 text-xs font-bold text-slate-400">جمع کل نهایی فرآورده‌ها</td>
                  <td className="px-4 py-3 text-center font-mono text-slate-400">{formatWithCommas(Number(processedComparisonTotals.priorQtySum.toFixed(2)))}</td>
                  <td className="px-4 py-3 text-center font-mono text-slate-200">{formatWithCommas(Number(processedComparisonTotals.currentQtySum.toFixed(2)))}</td>
                  <td className="px-4 py-3 text-center font-mono">-</td>
                  <td className="px-4 py-3 text-left font-mono text-slate-300">{formatWithCommas(Math.round(processedComparisonTotals.priorRevSum))}</td>
                  <td className="px-4 py-3 text-left font-mono text-slate-100">{formatWithCommas(Math.round(processedComparisonTotals.currentRevSum))}</td>
                  <td className="px-4 py-3 text-left font-mono font-black bg-indigo-950/15">
                    {processedComparisonTotals.revGrowthSum >= 0 ? (
                      <span className="text-emerald-400">+{formatWithCommas(Math.round(processedComparisonTotals.revGrowthSum))} ریال</span>
                    ) : (
                      <span className="text-rose-400">{formatWithCommas(Math.round(processedComparisonTotals.revGrowthSum))} ریال</span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}


      {/* ================= TAB 5: SUGGESTED SELLING PRICING & PROFITABILITY MANAGER ================= */}
      {activeTab === 'pricing' && (
        <div className="space-y-6">
          {/* Header Card */}
          <div className="bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-900 pb-4">
              <div>
                <h3 className="text-base font-black text-white flex items-center gap-2">
                  <TrendingUp className="h-5 w-5 text-indigo-400" />
                  شبیه‌ساز و قیمت‌گذاری فروش نهایی کالاها بر اساس حاشیه سود هدف دپارتمان‌ها
                </h3>
                <p className="text-xs text-slate-400 mt-1">تعدیل هدفمند قیمت فروش محصولات با موازنه بهای تمام شده (COGS) و حاشیه سود هدف هر دپارتمان تولیدی</p>
              </div>

              <div className="flex items-center gap-2.5">
                <label htmlFor="price-change-date-picker" className="text-xs text-slate-400 font-bold select-none">تاریخ اعمال تغییرات:</label>
                <input
                  id="price-change-date-picker"
                  type="text"
                  className="p-2 py-1.5 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white font-mono outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 text-center w-36"
                  value={dateOfChange}
                  onChange={(e) => setDateOfChange(e.target.value)}
                  placeholder="مثال: ۱۴۰۵/۰۳/۰۱"
                />
              </div>
            </div>

            {/* Instruction block */}
            <div className="p-3.5 bg-indigo-950/20 border border-indigo-500/15 rounded-2xl flex items-start gap-3">
              <Info className="h-4.5 w-4.5 text-indigo-400 flex-shrink-0 mt-0.5" />
              <div className="text-[11px] text-indigo-200 leading-relaxed md:leading-loose">
                <strong>فرمول حاشیه سود حاصل از فروش (Profit Margin):</strong> در این متدولوژی، درصد سود اعلامی شما برآورده پس از کسر بهای محاسباتی تمام شده از مبلغ نهایی فروش است. فرمول ریاضی حاکم: 
                <code className="mx-2 bg-slate-900 px-1.5 py-0.5 rounded font-mono text-indigo-300">قیمت فروش پیشنهادی = قیمت تمام شده / (۱ - درصد سود)</code>. این بدین معنی است که سود حاصل از هر فروش دقیقاً سهم درصد دلخواه شما از کل نقدینگی فروش نهایی خواهد بود.
              </div>
            </div>

            {/* Unified Department & Formula Separation Bar (controls both Simulator & Pricing Table) */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-900/70 p-3.5 rounded-2xl border border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-black text-slate-300 flex items-center gap-1.5">
                  <Building className="h-3.5 w-3.5 text-emerald-400" />
                  <span>تفکیک دپارتمان:</span>
                </span>
                <select
                  value={pricingDepartmentFilter}
                  onChange={(e) => setPricingDepartmentFilter(e.target.value)}
                  className="h-9 px-3 rounded-xl bg-slate-950 border border-slate-700 text-xs font-bold text-slate-100 outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="all">همه دپارتمان‌ها ({toPersianDigits(pricingData.length)})</option>
                  {pricingDeptFilterOptions.map(opt => (
                    <option key={opt.id} value={opt.id}>
                      {opt.name} ({toPersianDigits(opt.count)})
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => setPricingGroupByDepartment(prev => !prev)}
                  className={`h-9 px-3 rounded-xl text-[11px] font-bold border transition-colors cursor-pointer flex items-center gap-1.5 ${
                    pricingGroupByDepartment
                      ? 'bg-emerald-600/20 border-emerald-500/40 text-emerald-300'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>گروه‌بندی دپارتمانی</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-black text-slate-300">تفکیک فرمول:</span>
                <div className="inline-flex bg-slate-950 border border-slate-800 rounded-xl p-1 gap-1">
                  <button
                    type="button"
                    onClick={() => setPricingFormulaFilter('all')}
                    className={`px-3 py-1 text-[11px] font-bold rounded-lg transition-all cursor-pointer tabular-nums ${
                      pricingFormulaFilter === 'all'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    همه ({toPersianDigits(pricingDepartmentFilter === 'all' ? pricingData.length : pricingData.filter(i => i.departmentId === pricingDepartmentFilter).length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPricingFormulaFilter('with_formula')}
                    className={`px-3 py-1 text-[11px] font-bold rounded-lg transition-all cursor-pointer tabular-nums ${
                      pricingFormulaFilter === 'with_formula'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    دارای فرمول ({toPersianDigits((pricingDepartmentFilter === 'all' ? pricingData : pricingData.filter(i => i.departmentId === pricingDepartmentFilter)).filter(i => i.hasFormula).length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPricingFormulaFilter('without_formula')}
                    className={`px-3 py-1 text-[11px] font-bold rounded-lg transition-all cursor-pointer tabular-nums ${
                      pricingFormulaFilter === 'without_formula'
                        ? 'bg-amber-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    فاقد فرمول ({toPersianDigits((pricingDepartmentFilter === 'all' ? pricingData : pricingData.filter(i => i.departmentId === pricingDepartmentFilter)).filter(i => !i.hasFormula).length)})
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Grid of Department targets and Profitability simulation inside previous period sales volume */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            
            {/* 1. Department margins targets manager (5 cols) */}
            <div className="lg:col-span-5 bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4">
              <div className="border-b border-slate-900 pb-3 flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-black text-white flex items-center gap-1.5">
                    <Building className="h-4 w-4 text-emerald-400" />
                    تعیین درصد سود هدف دپارتمان‌ها (گروه فرآورده‌ها)
                  </h4>
                  <p className="text-[10px] text-slate-500 mt-1">برای فیلتر سریع شبیه‌ساز و جدول قیمت‌گذاری، روی نام دپارتمان کلیک کنید</p>
                </div>
                {pricingDepartmentFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setPricingDepartmentFilter('all')}
                    className="text-[10px] font-bold text-indigo-400 hover:text-indigo-300 cursor-pointer whitespace-nowrap"
                  >
                    نمایش همه
                  </button>
                )}
              </div>

              <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
                {departments.length === 0 ? (
                  <div className="text-xs text-slate-500 italic py-4 text-center">هیچ دپارتمان یا دسته‌بندی فعالی ثبت نشده است.</div>
                ) : (
                  departments.map(dept => {
                    const currentMargin = deptMargins[dept.id] ?? 20;
                    const stat = pricingDepartmentStats[dept.id];
                    const isSelected = pricingDepartmentFilter === dept.id;
                    return (
                      <div
                        key={dept.id}
                        className={`flex items-center justify-between gap-2 p-3 border rounded-2xl transition-all ${
                          isSelected
                            ? 'bg-indigo-950/35 border-indigo-500/60 ring-1 ring-indigo-500/30'
                            : 'bg-slate-900/60 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setPricingDepartmentFilter(prev => (prev === dept.id ? 'all' : dept.id))}
                          className="text-right flex-1 min-w-0 cursor-pointer"
                        >
                          <span className="text-xs font-bold text-slate-100 block truncate">{dept.name}</span>
                          {stat && (
                            <span className="text-[10px] text-slate-400 block mt-0.5 tabular-nums">
                              {toPersianDigits(stat.total)} کالا ·{' '}
                              <span className="text-emerald-400">{toPersianDigits(stat.withFormula)} دارای فرمول</span>
                              {stat.withoutFormula > 0 && (
                                <span className="text-amber-400"> · {toPersianDigits(stat.withoutFormula)} فاقد فرمول</span>
                              )}
                            </span>
                          )}
                        </button>
                        <div className="flex items-center gap-2 shrink-0">
                          <input
                            type="number"
                            min="0"
                            max="99"
                            className="w-14 p-1.5 text-center border border-slate-800 rounded-lg text-xs bg-slate-950 text-emerald-400 font-mono font-bold outline-none focus:ring-1 focus:ring-rose-500"
                            value={currentMargin}
                            onChange={(e) => handleDeptMarginChange(dept.id, Math.min(99, Math.max(0, parseInt(e.target.value) || 0)))}
                          />
                          <span className="text-[11px] text-slate-500 font-bold">% حاشیه سود</span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* 2. Profitability simulation on prior period sales volumes (7 cols) */}
            <div className="lg:col-span-7 bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4">
              <div className="border-b border-slate-900 pb-3 flex justify-between items-center">
                <div>
                  <h4 className="text-xs font-black text-white flex items-center gap-1.5">
                    <Activity className="h-4 w-4 text-rose-400" />
                    شبیه‌ساز تداوم سودآوری کل بر اساس حجم فروش دوره گذشته
                  </h4>
                  <p className="text-[10px] text-slate-500 mt-1">تطبیق فاکتورهای فروش دوره قبل با ساختار مبالغ فروش جدید پیشنهادی جاری</p>
                </div>
                {prevPeriodSimulation.hasData && (
                  <span className="text-[10px] bg-slate-900 border border-slate-800 text-slate-300 px-2 py-1 rounded-md font-bold font-sans animate-pulse">
                    مبنا: دوره {prevPeriodSimulation.prevPeriodName}
                  </span>
                )}
              </div>

              {!filteredPrevPeriodSimulation.hasData ? (
                <div className="flex flex-col items-center justify-center p-8 text-center space-y-2">
                  <AlertCircle className="h-8 w-8 text-slate-500/80" />
                  <p className="text-xs text-slate-500">هیچ سابقه فاکتور یا دوره موازی قبلی برای شبیه‌سازی آماری حجم فروش یافت نشد.</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Stats Grid (reflects active department + formula filter) */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 tabular-nums">
                    <div className="bg-slate-900 p-3 rounded-2xl border border-slate-800 text-center font-mono space-y-1">
                      <span className="text-[10px] text-slate-500 font-sans block">سودآوری واقعی دوره گذشته</span>
                      <strong className="text-xs text-slate-300 font-extrabold block">{formatWithCommas(Math.round(filteredPrevPeriodSimulation.oldProfit * 100) / 100)} ریال</strong>
                      <span className="text-[9px] text-slate-500 font-sans block">فروش: {formatWithCommas(Math.round(filteredPrevPeriodSimulation.oldSalesRevenue * 100) / 100)} ریال</span>
                    </div>

                    <div className="bg-slate-900 p-3 rounded-2xl border border-indigo-950/60 ring-1 ring-indigo-500/10 text-center font-mono space-y-1">
                      <span className="text-[10px] text-indigo-300 font-sans block">سود شبیه‌سازی شده جدید</span>
                      <strong className="text-xs text-indigo-400 font-black block">{formatWithCommas(Math.round(filteredPrevPeriodSimulation.newProfit * 100) / 100)} ریال</strong>
                      <span className="text-[9px] text-slate-500 font-sans block">درآمد فرضی: {formatWithCommas(Math.round(filteredPrevPeriodSimulation.newSalesRevenue * 100) / 100)} ریال</span>
                    </div>

                    <div className={`p-3 rounded-2xl border text-center font-mono flex flex-col justify-center space-y-1 ${
                      filteredPrevPeriodSimulation.profitDifference >= 0 
                        ? 'bg-emerald-950/15 border-emerald-900/30 text-emerald-400 ring-1 ring-emerald-500/15' 
                        : 'bg-rose-950/15 border-rose-900/30 text-rose-400 ring-1 ring-rose-500/15'
                    }`}>
                      <span className="text-[10px] text-slate-400 font-sans block">پیش‌بینی رشد سود ناخالص</span>
                      <strong className="text-xs font-black flex items-center justify-center gap-1">
                        {filteredPrevPeriodSimulation.profitDifference >= 0 ? '+' : ''}{formatWithCommas(Math.round(filteredPrevPeriodSimulation.profitDifference * 100) / 100)}
                      </strong>
                      <span className="text-[8px] font-sans block text-slate-500">
                        {pricingDepartmentFilter === 'all' ? 'مجموعه انتخاب‌شده' : (pricingDepartmentStats[pricingDepartmentFilter]?.name || '')}
                        {pricingFormulaFilter === 'with_formula' ? ' • دارای فرمول' : pricingFormulaFilter === 'without_formula' ? ' • فاقد فرمول' : ''}
                      </span>
                    </div>
                  </div>

                  {/* Profitability progress bar comparison */}
                  <div className="p-3.5 bg-slate-900/50 rounded-2xl border border-slate-800 space-y-2">
                    <div className="flex justify-between text-[11px] font-black text-slate-300">
                      <span>مقایسه نرخ حاشیه سود:</span>
                      <div className="flex gap-4">
                        <span className="text-slate-400">نرخ واقعی قبل: <strong className="text-slate-300 font-mono">{(filteredPrevPeriodSimulation.oldSalesRevenue > 0 ? (filteredPrevPeriodSimulation.oldProfit / filteredPrevPeriodSimulation.oldSalesRevenue * 100) : 0).toFixed(2)}%</strong></span>
                        <span className="text-indigo-400">نرخ فرضی نوین: <strong className="font-mono">{(filteredPrevPeriodSimulation.newSalesRevenue > 0 ? (filteredPrevPeriodSimulation.newProfit / filteredPrevPeriodSimulation.newSalesRevenue * 100) : 0).toFixed(2)}%</strong></span>
                      </div>
                    </div>
                    
                    <div className="w-full bg-slate-950 h-3 rounded-full overflow-hidden flex gap-0.5 p-0.5 border border-slate-800">
                      <div 
                        title="سابقه سود درصد کل"
                        className="bg-slate-700 h-full rounded-l-full transition-all" 
                        style={{ width: `${Math.max(2, Math.min(100, filteredPrevPeriodSimulation.oldSalesRevenue > 0 ? (filteredPrevPeriodSimulation.oldProfit / filteredPrevPeriodSimulation.oldSalesRevenue * 100) : 0))}%` }} 
                      />
                      <div 
                        title="اختلاف سود و فرآوری"
                        className={`h-full rounded-r-full transition-all ${filteredPrevPeriodSimulation.profitDifference >= 0 ? 'bg-indigo-500' : 'bg-rose-700'}`} 
                        style={{ width: `${Math.max(2, Math.min(100, Math.abs(filteredPrevPeriodSimulation.newProfit - filteredPrevPeriodSimulation.oldProfit) / (filteredPrevPeriodSimulation.oldSalesRevenue || 1) * 105))}%` }} 
                      />
                    </div>
                    <span className="text-[9px] text-slate-500 block leading-relaxed font-sans">شبیه‌سازی بر اساس کاتالوگ فروش دوره گذشته شامل {toPersianDigits(filteredPrevPeriodSimulation.items.length)} ردیف کالای منطبق با فیلتر فعال.</span>
                  </div>

                  {/* Per-department simulation breakdown strip */}
                  {pricingGroupByDepartment && filteredPrevPeriodSimulation.departmentBreakdown.length > 1 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2 tabular-nums">
                      {filteredPrevPeriodSimulation.departmentBreakdown.map((dg: any) => (
                        <button
                          key={dg.departmentId}
                          type="button"
                          onClick={() => setPricingDepartmentFilter(prev => (prev === dg.departmentId ? 'all' : dg.departmentId))}
                          className="text-right p-2.5 rounded-xl bg-slate-900/70 hover:bg-slate-900 border border-slate-800 hover:border-indigo-500/40 transition-colors cursor-pointer space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-black text-slate-200 truncate">{dg.departmentName}</span>
                            <span className="text-[9.5px] text-slate-500 shrink-0">{toPersianDigits(dg.count)} کالا</span>
                          </div>
                          <div className="flex justify-between text-[10px]">
                            <span className="text-slate-400">سود جدید:</span>
                            <span className={dg.newProfit >= 0 ? 'text-indigo-400 font-bold' : 'text-rose-400 font-bold'}>
                              {formatWithCommas(Math.round(dg.newProfit))}
                            </span>
                          </div>
                          <div className="flex justify-between text-[10px]">
                            <span className="text-slate-400">تغییر نسبت به قبل:</span>
                            <span className={dg.profitDifference >= 0 ? 'text-emerald-400 font-black' : 'text-rose-400 font-black'}>
                              {dg.profitDifference >= 0 ? '+' : ''}{formatWithCommas(Math.round(dg.profitDifference))}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Detailed Simulated Products Table */}
                  <div className="pt-4 border-t border-slate-900 space-y-3">
                    <h5 className="text-[11px] font-black text-slate-300">جزئیات شبیه‌سازی سودآوری بر تک‌تک محصولات (شامل تفکیک دپارتمان و وضعیت فرمول)</h5>
                    <div className="border border-slate-800 rounded-2xl bg-slate-900/50 max-h-[300px] overflow-auto">
                      <table className="min-w-full text-right text-[10.5px]">
                        <thead className="bg-slate-950 text-slate-400 border-b border-slate-800 sticky top-0 z-10">
                          <tr>
                            <th className="px-3 py-2 text-slate-300">نام فرآورده</th>
                            <th className="px-3 py-2 text-center text-slate-300">دپارتمان</th>
                            <th className="px-3 py-2 text-center text-slate-300">تعداد فروش</th>
                            <th className="px-3 py-2 text-center text-slate-300">قیمت مصوب جدید</th>
                            <th className="px-3 py-2 text-center text-slate-300">درآمد جدید</th>
                            <th className="px-3 py-2 text-center text-slate-300">سود/زیان قبل</th>
                            <th className="px-3 py-2 text-center text-slate-300">سود ناخالص جدید</th>
                            <th className="px-3 py-2 text-left text-slate-300">اختلاف سودآوری</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800 font-medium">
                          {filteredPrevPeriodSimulation.items.length === 0 ? (
                            <tr>
                              <td colSpan={8} className="px-3 py-6 text-center text-slate-500 italic">
                                هیچ کالای فروش‌رفته‌ای در دوره قبل مطابق فیلتر انتخاب‌شده یافت نشد.
                              </td>
                            </tr>
                          ) : (
                            filteredPrevPeriodSimulation.items.map((item: any, idx: number) => {
                              const qtyRounded = Math.round(item.qtySold * 100) / 100;
                              const newSalePriceRounded = Math.round(item.newSalePrice * 100) / 100;
                              const newRevenueRounded = Math.round(item.newRevenue * 100) / 100;
                              const oldProfitRounded = Math.round(item.oldProfit * 100) / 100;
                              const newProfitRounded = Math.round(item.newProfit * 100) / 100;
                              const diffRounded = Math.round((item.newProfit - item.oldProfit) * 100) / 100;
                              return (
                                <tr key={`${item.code || item.name}-${idx}`} className="hover:bg-slate-900/40 transition-colors">
                                  <td className="px-3 py-2 text-white font-bold">
                                    <span>{item.name}</span>
                                    <span className={`mr-1.5 text-[9px] font-bold px-1.5 py-0.5 rounded ${
                                      item.hasFormula
                                        ? 'bg-emerald-950/50 text-emerald-400 border border-emerald-800/60'
                                        : 'bg-amber-950/40 text-amber-400 border border-amber-800/50'
                                    }`}>
                                      {item.hasFormula ? 'دارای فرمول' : 'فاقد فرمول'}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2 text-center text-slate-400">{item.departmentName}</td>
                                  <td className="px-3 py-2 text-center font-mono text-slate-300">{formatWithCommas(qtyRounded)}</td>
                                  <td className="px-3 py-2 text-center font-mono text-zinc-300">{formatWithCommas(newSalePriceRounded)} ریال</td>
                                  <td className="px-3 py-2 text-center font-mono text-slate-400">{formatWithCommas(newRevenueRounded)} ریال</td>
                                  <td className={`px-3 py-2 text-center font-mono ${oldProfitRounded >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                    {formatWithCommas(oldProfitRounded)} ریال
                                  </td>
                                  <td className={`px-3 py-2 text-center font-mono ${newProfitRounded >= 0 ? 'text-indigo-400' : 'text-rose-400'}`}>
                                    {formatWithCommas(newProfitRounded)} ریال
                                  </td>
                                  <td className={`px-3 py-2 text-left font-mono font-black ${diffRounded >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                                    {diffRounded >= 0 ? '+' : ''}{formatWithCommas(diffRounded)} ریال
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                        <tfoot className="bg-slate-950/90 font-black border-t border-slate-800 sticky bottom-0 z-10 text-slate-200 text-xs">
                          <tr>
                            <td colSpan={2} className="px-3 py-2.5 font-extrabold text-slate-300">سرجمع شبیه‌سازی:</td>
                            <td className="px-3 py-2.5 text-center font-mono text-slate-300">{formatWithCommas(Math.round(filteredPrevPeriodSimulation.totalQtySold * 100) / 100)}</td>
                            <td className="px-3 py-2.5 text-center text-slate-500 font-sans">-</td>
                            <td className="px-3 py-2.5 text-center font-mono text-indigo-300">{formatWithCommas(Math.round(filteredPrevPeriodSimulation.newSalesRevenue * 100) / 100)} ریال</td>
                            <td className={`px-3 py-2.5 text-center font-mono ${filteredPrevPeriodSimulation.oldProfit >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {formatWithCommas(Math.round(filteredPrevPeriodSimulation.oldProfit * 100) / 100)} ریال
                            </td>
                            <td className={`px-3 py-2.5 text-center font-mono ${filteredPrevPeriodSimulation.newProfit >= 0 ? 'text-indigo-400' : 'text-rose-400'}`}>
                              {formatWithCommas(Math.round(filteredPrevPeriodSimulation.newProfit * 100) / 100)} ریال
                            </td>
                            <td className={`px-3 py-2.5 text-left font-mono font-black ${filteredPrevPeriodSimulation.profitDifference >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {filteredPrevPeriodSimulation.profitDifference >= 0 ? '+' : ''}{formatWithCommas(Math.round(filteredPrevPeriodSimulation.profitDifference * 100) / 100)} ریال
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Interactive Pricing table Grid list */}
          <div className="bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 border-b border-slate-900 pb-3">
              <div>
                <h3 className="text-xs font-black text-white flex items-center gap-1.5">
                  <Calculator className="h-4.5 w-4.5 text-rose-500" />
                  لیست کنترل نهایی مبالغ فروش جفت شده و قیمت تمام شده کالاها
                </h3>
                <p className="text-[10px] text-slate-500 mt-1">امکان بازبینی پیشنهادات، ویرایش مستقیم دستی قیمت‌ها و تایید دسته‌جمعی مبالغ به تفکیک کالا</p>
              </div>
              <button
                type="button"
                onClick={handleSavePricesToDb}
                className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-extrabold flex items-center gap-1.5 cursor-pointer shadow-md shadow-emerald-950/20 transition-all active:scale-95 whitespace-nowrap"
              >
                <CheckSquare className="h-4 w-4" />
                درج تمامی مبالغ تایید شده به کاتالوگ محصولات
              </button>
            </div>

            {/* Search and Filters Area */}
            <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
              <div className="relative flex-1 max-w-sm">
                <Search className="absolute right-3 top-2.5 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  placeholder="جستجوی نام یا کد فرآورده غدایی..."
                  className="w-full pl-3 pr-9 py-1.5 border border-slate-800 rounded-xl text-xs bg-slate-950 text-white placeholder-slate-500 outline-none focus:ring-1 focus:ring-rose-500"
                  value={pricingSearch}
                  onChange={(e) => setPricingSearch(e.target.value)}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] text-slate-400 font-bold ml-1">فیلتر وضعیت:</span>
                <div className="flex bg-slate-950 border border-slate-800 rounded-xl p-1 gap-1">
                  <button
                    type="button"
                    onClick={() => setPricingFilterMode('all')}
                    className={`px-3 py-1 text-[11px] font-bold rounded-lg transition-all cursor-pointer tabular-nums ${
                      pricingFilterMode === 'all' 
                        ? 'bg-rose-600 text-white' 
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    همه در این فیلتر ({toPersianDigits(pricingScopeData.length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPricingFilterMode('approved')}
                    className={`px-3 py-1 text-[11px] font-bold rounded-lg transition-all cursor-pointer tabular-nums ${
                      pricingFilterMode === 'approved' 
                        ? 'bg-rose-600 text-white' 
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    فقط قیمت‌های تایید شده ({toPersianDigits(pricingScopeData.filter(item => {
                      const approvedVal = approvedPrices[item.product.id] || item.product.approvedPrice || 0;
                      return approvedVal > 0;
                    }).length)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPricingFilterMode('hasCost')}
                    className={`px-3 py-1 text-[11px] font-bold rounded-lg transition-all cursor-pointer tabular-nums ${
                      pricingFilterMode === 'hasCost' 
                        ? 'bg-rose-600 text-white' 
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    دارای بهای تمام شده و فرمول ({toPersianDigits(pricingScopeData.filter(item => item.costPrice > 0 && item.hasFormula).length)})
                  </button>
                </div>
              </div>
            </div>

            {/* Table data (optionally grouped by department) */}
            <div className="border border-slate-800 rounded-2xl overflow-hidden bg-slate-950 overflow-x-auto">
              <table className="min-w-full text-right text-xs">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800 text-[10px] font-bold">
                  <tr>
                    <th className="px-4 py-3 font-semibold text-slate-300">کدهنری</th>
                    <th className="px-4 py-3 font-semibold text-slate-300 border-l border-slate-900">نام فرآورده نهایی موازنه شده</th>
                    <th className="px-4 py-2 font-semibold text-slate-300 text-center">دپارتمان مربوطه</th>
                    <th className="px-4 py-2 font-semibold text-slate-300 text-left">بهای تمام شده (ریال)</th>
                    <th className="px-4 py-3 font-semibold text-slate-300 text-center">% سود دپارتمان</th>
                    <th className="px-4 py-2 font-semibold text-indigo-400 text-left bg-indigo-950/10 font-bold">فی پیشنهادی فروش (ریال)</th>
                    <th className="px-4 py-2 font-semibold text-slate-300 text-center">قیمت قبلی فروش (ریال)</th>
                    <th className="px-4 py-2 font-semibold text-indigo-200 text-right bg-slate-900 font-bold">قیمت فروش تایید شده (ریال)</th>
                    <th className="px-4 py-2 font-semibold text-slate-300 text-center">تایید و بازخورد سوددهی کالا</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900">
                  {filteredPricingData.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-slate-500 italic">هیچ موردی منطبق بر فیلتر جستجو یا معیارهای گزینش شما یافت نشد.</td>
                    </tr>
                  ) : (
                    (pricingGroupByDepartment
                      ? groupedPricingData
                      : [{
                          departmentId: '__flat__',
                          departmentName: '',
                          margin: 0,
                          items: filteredPricingData,
                          withFormulaCount: 0,
                          withoutFormulaCount: 0,
                          avgActualMargin: 0,
                          actualMarginSampleCount: 0,
                        }]
                    ).map(group => (
                      <React.Fragment key={group.departmentId}>
                        {pricingGroupByDepartment && (
                          <tr className="bg-slate-900/90 border-t border-b border-slate-700/80">
                            <td colSpan={9} className="px-4 py-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
                                <div className="flex items-center gap-2">
                                  <Building className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                                  <span className="font-black text-white">{group.departmentName}</span>
                                  <span className="text-slate-400">({toPersianDigits(group.items.length)} کالا)</span>
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-950/60 border border-emerald-800/60 text-emerald-300 text-[10px] font-bold">
                                    {toPersianDigits(group.withFormulaCount)} دارای فرمول
                                  </span>
                                  {group.withoutFormulaCount > 0 && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-950/50 border border-amber-800/50 text-amber-300 text-[10px] font-bold">
                                      {toPersianDigits(group.withoutFormulaCount)} فاقد فرمول
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-3 text-[10.5px]">
                                  <span className="text-emerald-400 font-bold">
                                    سود هدف: {toPersianDigits(group.margin)}٪
                                  </span>
                                  {group.actualMarginSampleCount > 0 && (
                                    <span className="text-slate-300">
                                      میانگین سود مصوب فعلی: <strong className="font-mono text-indigo-300">{toPersianDigits(group.avgActualMargin.toFixed(1))}٪</strong>
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                        {group.items.map((item) => {
                          const currentApprovedPrice = approvedPrices[item.product.id] ?? item.product.salePrice ?? 0;
                          const achievementMargin = currentApprovedPrice > 0 
                            ? ((currentApprovedPrice - item.costPrice) / currentApprovedPrice * 100) 
                            : 0;
                          const isMarginMet = achievementMargin >= item.margin - 0.5;

                          return (
                            <tr key={item.product.id} className="hover:bg-slate-900/40 transition-colors font-medium">
                              <td className="px-4 py-3.5 font-mono text-slate-500 font-bold text-[10px]">{item.product.code}</td>
                              <td className="px-4 py-3 border-l border-slate-900">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-extrabold text-slate-100">{item.product.name}</span>
                                  {item.hasFormula ? (
                                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-950/60 text-emerald-300 border border-emerald-800/60">
                                      {item.hasMultiStage ? 'فرمول چندمرحله‌ای' : 'دارای فرمول'}
                                    </span>
                                  ) : (
                                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-950/50 text-amber-300 border border-amber-800/50">
                                      فاقد فرمول
                                    </span>
                                  )}
                                </div>
                                <span className="text-[9px] text-slate-500 block">کد معین: {item.product.accountId || 'فاقد کد حسابداری'}</span>
                              </td>
                              <td className="px-4 py-2 text-center text-slate-400 font-bold">{item.categoryName}</td>
                              <td className="px-4 py-2 text-left font-mono font-bold text-slate-300">{formatWithCommas(item.costPrice)}</td>
                              <td className="px-4 py-3 text-center font-mono text-emerald-400 font-extrabold">{toPersianDigits(item.margin)}%</td>
                              <td className="px-4 py-2 text-left font-mono font-black text-indigo-400 bg-indigo-950/10">
                                {formatWithCommas(item.suggestedPrice)}
                              </td>
                              <td className="px-4 py-2 text-center font-mono text-slate-400">{formatWithCommas(item.originalPrice)}</td>
                              
                              {/* Live Input editable field */}
                              <td className="px-4 py-2 text-right bg-slate-900/30">
                                <div className="flex items-center justify-end gap-2">
                                  <input
                                    type="text"
                                    onFocus={handleFocus}
                                    className="w-28 p-1.5 border border-slate-800 rounded-lg text-xs bg-slate-950 text-white font-mono font-extrabold text-center outline-none focus:ring-1 focus:ring-rose-500 focus:border-rose-500"
                                    value={formatWithCommas(approvedPrices[item.product.id] ?? 0)}
                                    onChange={(e) => {
                                      const parsed = parseNumber(e.target.value);
                                      setApprovedPrices(prev => ({ ...prev, [item.product.id]: parsed }));
                                    }}
                                    onBlur={() => {
                                      const parsed = approvedPrices[item.product.id] ?? 0;
                                      const updatedProducts = db.products.map(p => {
                                        if (p.id === item.product.id) {
                                          return { ...p, approvedPrice: parsed };
                                        }
                                        return p;
                                      });
                                      onUpdateDb({
                                        ...db,
                                        products: updatedProducts
                                      });
                                    }}
                                  />
                                  <span className="text-[9px] text-slate-500 font-sans">{item.product.unit}</span>
                                </div>
                              </td>

                              {/* Status and Margin indicators only */}
                              <td className="px-4 py-2 text-center">
                                <div className="flex items-center justify-center gap-1.5 font-sans">
                                  {currentApprovedPrice > 0 ? (
                                    <span className={`px-2 py-1 rounded text-[10px] font-sans font-extrabold ${
                                      isMarginMet 
                                        ? 'bg-emerald-900/20 text-emerald-400 border border-emerald-900/30' 
                                        : 'bg-rose-900/20 text-rose-400 border border-rose-900/30'
                                    }`} title={`حاشیه سود فرضی فعال: ${achievementMargin.toFixed(0)}%`}>
                                      {achievementMargin.toFixed(0)}% سود مصوب
                                    </span>
                                  ) : (
                                    <span className="text-[10px] text-slate-500 italic block">منتظر قیمت تایید شده</span>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </React.Fragment>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Prompt for printing report preview */}
            <div className="p-3 bg-slate-900 rounded-2xl flex flex-col md:flex-row items-center justify-between gap-3 mt-4 text-[10px] text-slate-400 border border-slate-800">
              <span>تغییرات قیمت فروش به صورت مستقیم با تغییر فیلد قیمت مصوب جدید اعمال شده و فورا ذخیره و محاسبه می شود. نیاز به استفاده از دکمه مجزا نیست.</span>
            </div>
          </div>

        </div>
      )}


      {/* ================= TAB 6: WIP (SEMI-FINISHED) PRODUCTS MANAGER ================= */}
      {activeTab === 'wip' && (
        <div id="cogs-wip-printable" className="space-y-6 animate-fadeIn">
          {/* Header Card */}
          <div className="bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-900 pb-4">
              <div>
                <h3 className="text-base font-black text-white flex items-center gap-2">
                  <Layers className="h-5 w-5 text-indigo-400" />
                  مدیریت کالاهای در جریان ساخت (WIP - نیمه‌ساخته واسط)
                </h3>
                <p className="text-xs text-slate-400 mt-1">تعریف دسته‌بندی، کدینگ مالکیتی، مشخصات عمومی و محاسب بهای نیمه‌سازه واسط جهت استفاده درخت‌واره در فرمول‌های تابعه</p>
              </div>
            </div>

            <div className="p-3.5 bg-indigo-950/20 border border-indigo-500/15 rounded-2xl flex items-start gap-3">
              <Info className="h-4.5 w-4.5 text-indigo-400 flex-shrink-0 mt-0.5" />
              <div className="text-[11px] text-indigo-200 leading-relaxed md:leading-loose">
                <strong>مکانیسم زنجیره ارزش فرآورده (WIP Integration):</strong> کالاهای در جریان ساخت به فرآورده‌های واسط کارگاهی (مانند سس مادر، مرغ خام طعم‌دار، مایع فلافل، ترشی دست‌ساز و غیره) گفته می‌شود. شما می‌توانید این کالاها را در این قسمت ثبت کنید. بهای تمام‌شده آنها از روی فرمولاسیون خودشان به صورت چندمرحله‌ای (Nested Levels BOM) ارزیابی شده و به عنوان متریال پایه در دستور پخت‌های بالادستی (فرآورده‌های نهایی) تسهیم ارزشی می‌گردد.
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start" id="wip-form-anchor">
            {/* Left Column: Register/Edit Form */}
            <div className="lg:col-span-4 bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4">
              <h4 className="text-xs font-black text-slate-200 border-r-2 border-indigo-500 pr-2 flex items-center gap-1">
                <span>{wipEditingId ? 'ویرایش مشخصات نیمه‌ساخته' : 'تعریف نیمه‌ساخته واسط جدید'}</span>
              </h4>

              <form onSubmit={handleSaveWipProduct} className="space-y-3">
                <div>
                  <label htmlFor="wip-code" className="block text-[10px] font-bold text-slate-400 mb-1">کد شناسایی کالا</label>
                  <input
                    id="wip-code"
                    type="text"
                    className="w-full p-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white font-mono outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="مثال: WIP-101"
                    value={wipCode}
                    onChange={(e) => setWipCode(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <label htmlFor="wip-account-id" className="block text-[10px] font-bold text-slate-400 mb-1">کد حسابداری / معین</label>
                  <input
                    id="wip-account-id"
                    type="text"
                    className="w-full p-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white font-mono outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="مثال: ۱۴۰۲۰۱۰۱"
                    value={wipAccountId}
                    onChange={(e) => setWipAccountId(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="wip-name" className="block text-[10px] font-bold text-slate-400 mb-1">نام یا عنوان فارسی کالای نیمه‌ساخته</label>
                  <input
                    id="wip-name"
                    type="text"
                    className="w-full p-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 font-sans"
                    placeholder="مثال: خمیر پیتزا چوک ایتالیایی"
                    value={wipName}
                    onChange={(e) => setWipName(e.target.value)}
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="wip-category-id" className="block text-[10px] font-bold text-slate-400 mb-1">دپارتمان تولیدی</label>
                    <SearchableSelect
                      id="wip-category-id"
                      variant="dark"
                      value={wipCategoryId}
                      onChange={(val) => setWipCategoryId(val)}
                      placeholder="-- انتخاب دپارتمان --"
                      searchPlaceholder="جستجوی دپارتمان..."
                      options={productCategories.map(cat => ({ value: cat.id, label: cat.name }))}
                    />
                  </div>

                  <div>
                    <label htmlFor="wip-unit" className="block text-[10px] font-bold text-slate-400 mb-1">واحد پایه ارزش‌گذاری</label>
                    <select
                      id="wip-unit"
                      className="w-full p-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white outline-none font-bold focus:border-indigo-500"
                      value={wipUnit}
                      onChange={(e) => setWipUnit(e.target.value as 'عدد' | 'کیلو')}
                    >
                      <option value="کیلو">کیلوگرم</option>
                      <option value="عدد">عدد</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label htmlFor="wip-weight" className="block text-[10px] font-bold text-slate-400 mb-1">وزن مبنای بچ/واحد (گرم)</label>
                    <input
                      id="wip-weight"
                      type="number"
                      className="w-full p-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white font-mono outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                      placeholder="مثال: ۱۰۰۰"
                      value={wipWeight}
                      onChange={(e) => setWipWeight(e.target.value === '' ? '' : Number(e.target.value))}
                    />
                  </div>

                  <div>
                    <label htmlFor="wip-package-type" className="block text-[10px] font-bold text-slate-400 mb-1">نوع بسته‌بندی حفاظتی</label>
                    <select
                      id="wip-package-type"
                      className="w-full p-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white outline-none font-sans focus:border-indigo-500"
                      value={wipPackageType}
                      onChange={(e) => setWipPackageType(e.target.value as any)}
                    >
                      <option value="سلفون">سلفون</option>
                      <option value="شیرینک">شیرینک</option>
                      <option value="لانچ باکس">لانچ باکس</option>
                      <option value="جعبه">جعبه</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="wip-barcode" className="block text-[10px] font-bold text-slate-400 mb-1">بارکد داخلی کالا</label>
                  <input
                    id="wip-barcode"
                    type="text"
                    className="w-full p-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white font-mono outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                    placeholder="امکان اسکن لیبل کارگاهی"
                    value={wipBarcode}
                    onChange={(e) => setWipBarcode(e.target.value)}
                  />
                </div>

                <div className="flex gap-2 pt-3">
                  <button
                    type="submit"
                    className="flex-grow bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black py-2.5 rounded-xl transition-all cursor-pointer shadow-lg shadow-indigo-600/15"
                  >
                    {wipEditingId ? 'ذخیره اصلاحات نیمه‌ساخته' : 'ثبت غرفه‌ای نیمه‌ساخته'}
                  </button>
                  {wipEditingId && (
                    <button
                      type="button"
                      onClick={() => {
                        setWipEditingId(null);
                        setWipCode('');
                        setWipAccountId('');
                        setWipName('');
                        setWipCategoryId(productCategories.find(c => !isSharedDeptId(c.id))?.id || productCategories[0]?.id || '');
                        setWipUnit('کیلو');
                        setWipWeight('');
                        setWipPackageType('سلفون');
                        setWipBarcode('');
                        setWipQtyPerPackage(1);
                        setWipWeightPerPackage(1);
                      }}
                      className="px-3 border border-slate-800 hover:bg-slate-900 text-slate-400 rounded-xl text-xs transition-all cursor-pointer bg-slate-950"
                    >
                      انصراف
                    </button>
                  )}
                </div>
              </form>
            </div>

            {/* Right Column: WIP List */}
            <div className="lg:col-span-8 bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-900 pb-3">
                <h4 className="text-xs font-black text-slate-200 border-r-2 border-indigo-500 pr-2">
                  لیست لوجهای در جریان ساخت ثبت شده فعال
                </h4>
                <div className="text-[10px] text-slate-500">
                  تعداد کل ثبت شده: <span className="font-bold text-slate-300">{toPersianDigits(db.products.filter(p => p.isWip && p.periodId === activePeriodId).length)} ردیف</span>
                </div>
              </div>

              {db.products.filter(p => p.isWip && p.periodId === activePeriodId).length === 0 ? (
                <div className="p-8 text-center bg-slate-900/50 border border-slate-900 rounded-2xl">
                  <Layers className="h-8 w-8 text-slate-600 mx-auto mb-2" />
                  <p className="text-xs text-slate-400">تاکنون محصول نیمه‌ساخته‌ای بابت زنجیره تولید این دوره مالی ارزیابی نگردیده است.</p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-900">
                  <table className="w-full text-xs text-right border-collapse">
                    <thead>
                      <tr className="bg-slate-900 text-slate-300 font-bold border-b border-slate-800">
                        <th className="px-4 py-3 text-center w-12">کد</th>
                        <th className="px-4 py-3">نام و عنوان فرآورده واسط</th>
                        <th className="px-4 py-3 text-center font-bold">دپارتمان</th>
                        <th className="px-4 py-3 text-center font-bold">واحد</th>
                        <th className="px-4 py-3 text-center font-bold">وزن مبنا</th>
                        <th className="px-4 py-3 text-left font-bold">قیمت تمام‌شده (محاسباتی)</th>
                        <th className="px-4 py-3 text-center w-24 font-bold">عملیات ویرایشی</th>
                      </tr>
                    </thead>
                    <tbody>
                      {db.products
                        .filter(p => p.isWip && p.periodId === activePeriodId)
                        .map(p => {
                          const calculatedVal = fullCalculatedCOGSMap[p.id]?.totalCOGSPrice || p.cogsPrice || 0;
                          const categoryName = db.productCategories.find(c => c.id === p.categoryId)?.name || 'طعم‌سازی';
                          
                          return (
                            <tr key={p.id} className="border-b border-slate-900 hover:bg-slate-900/30 transition-all">
                              <td className="px-4 py-3 text-center font-mono font-bold text-indigo-400">{toPersianDigits(p.code)}</td>
                              <td className="px-4 py-3">
                                <div className="font-extrabold text-slate-200">{p.name}</div>
                                <div className="text-[9px] text-slate-500 font-mono">حسابداری: {toPersianDigits(p.accountId || '-')} | بارکد: {toPersianDigits(p.barcode || '-')}</div>
                              </td>
                              <td className="px-4 py-3 text-center">
                                <span className="bg-indigo-500/10 text-indigo-300 font-bold px-2 py-0.5 rounded text-[10px]">
                                  {categoryName}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-center text-slate-400 font-bold">{p.unit}</td>
                              <td className="px-4 py-3 text-center font-mono font-bold text-slate-300">{toPersianDigits(p.weight || 1000)} گرم</td>
                              <td className="px-4 py-3 text-left font-mono font-black text-emerald-400 text-[13px]">
                                {formatWithCommas(Math.round(calculatedVal))} <span className="text-[9px] font-normal text-slate-500">ریال</span>
                              </td>
                              <td className="px-4 py-3 text-center">
                                <div className="flex items-center justify-center gap-2">
                                  <button
                                    onClick={() => handleEditWipProduct(p)}
                                    className="p-1 px-2 border border-slate-800 hover:bg-slate-800 text-slate-400 hover:text-white rounded text-[10px] transition-all flex items-center gap-1 cursor-pointer"
                                    title="ویرایش مشخصات"
                                  >
                                    <Edit className="h-3 w-3" /> ویرایش
                                  </button>
                                  <button
                                    onClick={() => handleDeleteWipProduct(p.id)}
                                    className="p-1 px-2 border border-rose-950/20 hover:bg-rose-900 hover:text-white text-rose-400 rounded text-[10px] transition-all flex items-center gap-1 cursor-pointer"
                                    title="حذف نیمه‌ساخته"
                                  >
                                    <Trash2 className="h-3 w-3" /> حذف
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}


      {/* HIDDEN PRINT CONTAINERS (MOUNTED ON DEMAND ONLY WHEN PRINTING TO KEEP FORM RENDERING INSTANT) */}
      {pendingPrintTarget && (
      <div className="hidden">
        {/* pricing-printable-report-container start */}
        {pendingPrintTarget === 'pricing' && (
        <div id="pricing-printable-report-container" className="bg-white text-black text-right print:p-0" dir="rtl" style={{ fontFamily: '"Vazirmatn", "Tahoma", sans-serif', padding: '0px' }}>
          <style>
            {`
              @import url('https://fonts.googleapis.com/css2?family=Vazirmatn:wght@300;450;600;700;900&family=Libre+Barcode+39&display=swap');
              
              body, html {
                margin: 0 !important;
                padding: 0 !important;
                background-color: white !important;
              }
              #pricing-printable-report-container {
                width: 100% !important;
                max-width: 100% !important;
                box-sizing: border-box !important;
                padding: 0px !important;
                margin: 0px !important;
                background-color: white !important;
              }
              #pricing-printable-report-container table {
                width: 100% !important;
                border-collapse: collapse !important;
                margin-bottom: 24px !important;
              }
              #pricing-printable-report-container th, 
              #pricing-printable-report-container td {
                border: 1px solid #cbd5e1 !important;
                padding: 4px 5px !important;
                vertical-align: middle !important;
                font-size: 10.5px !important;
                color: black !important;
              }
              #pricing-printable-report-container th {
                background-color: #f8fafc !important;
                font-weight: bold !important;
                text-align: center !important;
                color: #1e293b !important;
              }
              #pricing-printable-report-container .text-center {
                text-align: center !important;
              }
              #pricing-printable-report-container .text-right {
                text-align: right !important;
              }
              #pricing-printable-report-container .text-left {
                text-align: left !important;
              }
              #pricing-printable-report-container .font-mono {
                font-family: 'Vazirmatn', 'Tahoma', sans-serif !important;
              }

              @media print {
                @page {
                  size: portrait !important;
                  margin: 0.4cm !important;
                }
                body, html {
                  font-size: 10px !important;
                  font-family: 'Vazirmatn', 'Tahoma', sans-serif !important;
                  color: black !important;
                  background-color: white !important;
                  -webkit-print-color-adjust: exact !important;
                  print-color-adjust: exact !important;
                  padding: 0px !important;
                  margin: 0px !important;
                }
                #pricing-printable-report-container {
                  width: 100% !important;
                  max-width: 100% !important;
                  padding: 0px !important;
                  margin: 0px !important;
                }
                th {
                  background-color: #f8fafc !important;
                  -webkit-print-color-adjust: exact !important;
                  print-color-adjust: exact !important;
                }
              }
            `}
          </style>

          {/* Decorative Document Border Accent */}
          <div style={{ borderBottom: '3px solid #1e293b', paddingBottom: '16px', marginBottom: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ textAlign: 'right' }}>
                <span style={{ fontSize: '11px', color: '#64748b', display: 'block', fontWeight: 'bold' }}>سیستم جامع کنترل بهای تمام شده و فروش (COGS)</span>
                <h1 style={{ fontSize: '17px', fontWeight: '900', color: '#0f172a', marginTop: '4px' }}>ابلاغیه رسمی قیمت فروش مصوب نهایی فرآورده‌ها</h1>
              </div>
              <div style={{ textAlign: 'left', fontSize: '10px', color: '#475569', fontFamily: '"Vazirmatn", sans-serif' }}>
                <div style={{ fontWeight: 'bold' }}>سند ابلاغ تغییر نرخ</div>
                <div>{db.periods.find(p => p.id === activePeriodId)?.name || activePeriodId}</div>
              </div>
            </div>
          </div>

          {/* Document Metadata Table Block */}
          <table style={{ width: '100%', marginBottom: '24px', borderCollapse: 'collapse', fontSize: '10px' }}>
            <tbody>
              <tr>
                <td style={{ border: '1px solid #cbd5e1', padding: '8px', width: '25%', backgroundColor: '#f8fafc', fontWeight: 'bold' }}>دوره مالی فعال:</td>
                <td style={{ border: '1px solid #cbd5e1', padding: '8px', width: '25%', fontFamily: '"Vazirmatn", sans-serif', fontWeight: 'bold' }}>{db.periods.find(p => p.id === activePeriodId)?.name || activePeriodId}</td>
                <td style={{ border: '1px solid #cbd5e1', padding: '8px', width: '25%', backgroundColor: '#f8fafc', fontWeight: 'bold' }}>تاریخ اجرای نرخ مصوب:</td>
                <td style={{ border: '1px solid #cbd5e1', padding: '8px', width: '25%', fontFamily: '"Vazirmatn", sans-serif', fontWeight: 'bold' }}>{toPersianDigits(dateOfChange)}</td>
              </tr>
              <tr>
                <td style={{ border: '1px solid #cbd5e1', padding: '8px', backgroundColor: '#f8fafc', fontWeight: 'bold' }}>تنظیم‌کننده ارزیابی:</td>
                <td style={{ border: '1px solid #cbd5e1', padding: '8px', fontFamily: '"Vazirmatn", sans-serif' }}>مدیریت بهای تمام شده و امور مالی کارگاه</td>
                <td style={{ border: '1px solid #cbd5e1', padding: '8px', backgroundColor: '#f8fafc', fontWeight: 'bold' }}>مستند مرجع ابلاغ:</td>
                <td style={{ border: '1px solid #cbd5e1', padding: '8px', fontFamily: '"Vazirmatn", sans-serif' }}>مصوبه هیئت مدیره کارخانه صنعتی</td>
              </tr>
            </tbody>
          </table>

          {/* Table of products */}
          <div style={{ marginBottom: '24px' }}>
            <table className="w-full text-xs text-right border-collapse border border-slate-300" id="pricing-printable-report-table" style={{ tableLayout: 'fixed', width: '100%' }}>
              <thead>
                <tr style={{ backgroundColor: '#f8fafc', color: '#1e293b', fontWeight: 'bold' }}>
                  <th className="border border-slate-300 px-1 py-2 text-center" style={{ width: '32px', fontSize: '10px' }}>ردیف</th>
                  <th className="border border-slate-300 px-1 py-2 text-center" style={{ width: '68px', fontSize: '10px' }}>کد حسابداری</th>
                  <th className="border border-slate-300 px-2 py-2 text-right" style={{ width: 'auto', fontSize: '11px' }}>نام محصول</th>
                  <th className="border border-slate-300 px-2 py-2 text-center" style={{ width: '115px', fontSize: '10px' }}>بارکد فعال (اسکن خوان)</th>
                  <th className="border border-slate-300 px-2 py-2 text-left" style={{ width: '145px', backgroundColor: '#f1f5f9', fontSize: '11.5px' }}>فی فروش جدید (ریال)</th>
                  <th className="border border-slate-300 px-1 py-2 text-center" style={{ width: '35px', fontSize: '9px', lineHeight: '1.1' }}>ثبت سیستم</th>
                  <th className="border border-slate-300 px-1 py-2 text-center" style={{ width: '35px', fontSize: '9px', lineHeight: '1.1' }}>ثبت ترازو</th>
                  <th className="border border-slate-300 px-1 py-2 text-center" style={{ width: '35px', fontSize: '9px', lineHeight: '1.1' }}>اصلاح لیبل</th>
                </tr>
              </thead>
              <tbody>
                {pricingData
                  .filter(item => {
                    const approvedVal = approvedPrices[item.product.id] ?? 0;
                    return approvedVal > 0;
                  })
                  .map((item, index) => {
                    const approvedVal = approvedPrices[item.product.id] ?? 0;
                    const rawVal = item.product.barcode || item.product.code || "123456";
                    
                    // Normalizing Persian/Arabic numbers to English numbers for Code 39 barcode formatting
                    const normalizedEngDigits = rawVal
                       .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
                       .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
                       
                    const barValUpper = String(normalizedEngDigits).toUpperCase();
                    const safeBarVal = barValUpper.split('').filter(char => "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%".includes(char)).join('') || "123456";

                    return (
                      <tr key={item.product.id} className="border border-slate-300">
                        <td className="border border-slate-300 px-1 py-1.5 text-center" style={{ fontSize: '11px', fontFamily: '"Vazirmatn", sans-serif', fontWeight: 'bold' }}>{toPersianDigits(index + 1)}</td>
                        <td className="border border-slate-300 px-1 py-1.5 text-center" style={{ fontSize: '10px', fontFamily: '"Vazirmatn", sans-serif', fontWeight: 'bold' }}>{toPersianDigits(item.product.accountId || '-')}</td>
                        <td className="border border-slate-300 px-2 py-1.5 text-right" style={{ fontWeight: '700', fontSize: '11px', color: '#0f172a', whiteSpace: 'normal', wordBreak: 'break-word', fontFamily: '"Vazirmatn", sans-serif' }}>{item.product.name}</td>
                        <td className="border border-slate-300 px-1 py-1 text-center" style={{ verticalAlign: 'middle' }}>
                          <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', direction: 'ltr' }}>
                            {/* Extremely high-resolution barcode font readable but nicely compact */}
                            <div style={{ fontFamily: '"Libre Barcode 39", cursive', fontSize: '38px', lineHeight: '0.75', color: 'black', letterSpacing: '0.8px', padding: '4px 0 1px 0' }}>
                              *{safeBarVal}*
                            </div>
                            <span style={{ fontSize: '8px', fontFamily: '"Vazirmatn", sans-serif', fontWeight: 'bold', display: 'block', color: '#475569', marginTop: '-1.5px', letterSpacing: '0.5px' }}>
                              {toPersianDigits(safeBarVal)}
                            </span>
                          </div>
                        </td>
                        <td className="border border-slate-300 px-2 py-1 text-left font-black" style={{ backgroundColor: '#f1f5f9', fontSize: '22px', color: '#000000', fontFamily: '"Vazirmatn", sans-serif', fontWeight: '900', whiteSpace: 'nowrap' }}>
                          {toPersianDigits(formatWithCommas(approvedVal))}
                          <span style={{ fontSize: '10px', fontWeight: 'bold', marginRight: '3px', color: '#475569', fontFamily: '"Vazirmatn", sans-serif' }}> ریال</span>
                        </td>
                        {/* Checkboxes column for register in System */}
                        <td className="border border-slate-300 px-1 py-1.5 text-center" style={{ verticalAlign: 'middle' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <div style={{ width: '13px', height: '13px', border: '1.2px solid #000', borderRadius: '3px', backgroundColor: '#ffffff' }}></div>
                          </div>
                        </td>
                        {/* Checkboxes column for register in Scale */}
                        <td className="border border-slate-300 px-1 py-1.5 text-center" style={{ verticalAlign: 'middle' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <div style={{ width: '13px', height: '13px', border: '1.2px solid #000', borderRadius: '3px', backgroundColor: '#ffffff' }}></div>
                          </div>
                        </td>
                        {/* Checkboxes column for packaging label repair */}
                        <td className="border border-slate-300 px-1 py-1.5 text-center" style={{ verticalAlign: 'middle' }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <div style={{ width: '13px', height: '13px', border: '1.2px solid #000', borderRadius: '3px', backgroundColor: '#ffffff' }}></div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          {/* Informational Footer Note */}
          <div style={{ fontSize: '9px', color: '#475569', lineHeight: '1.6', borderRight: '2px solid #64748b', paddingRight: '10px', marginBottom: '24px' }}>
            <span>همکار گرامی؛ مقتضی است پس از دریافت این برگ ثبتی ابلاغ نرخ، به صورت ترتیبی و گام‌به‌گام اقدامات فوق را برای تک‌تک محصولات علامت‌گذاری نمایید تا مغایرتی در قیمت مصرف‌کننده، فاکتورهای حسابداری فروشگاه و حافظه داخلی ترازوهای دیجیتال پیش نیاید.</span>
          </div>

          {/* Signature Blocks */}
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '24px', marginTop: '32px', textAlign: 'center', fontSize: '11px' }}>
            <div style={{ flex: 1, backgroundColor: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontWeight: 'bold', color: '#1e293b', paddingBottom: '40px', borderBottom: '1px dashed #cbd5e1', marginBottom: '8px' }}>امضا حسابداری صنعتی</div>
              <span style={{ fontSize: '10px', color: '#64748b', display: 'block', fontWeight: '500' }}>بخش بها تمام شده کارگاهی</span>
            </div>
            <div style={{ flex: 1, backgroundColor: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontWeight: 'bold', color: '#1e293b', paddingBottom: '40px', borderBottom: '1px dashed #cbd5e1', marginBottom: '8px' }}>امضا مدیریت دپارتمان مربوطه</div>
              <span style={{ fontSize: '10px', color: '#64748b', display: 'block', fontWeight: '500' }}>سرپرست تولید و ساخت</span>
            </div>
            <div style={{ flex: 1, backgroundColor: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontWeight: 'bold', color: '#1e293b', paddingBottom: '40px', borderBottom: '1px dashed #cbd5e1', marginBottom: '8px' }}>مهر و امضا مدیریت عامل</div>
              <span style={{ fontSize: '10px', color: '#64748b', display: 'block', fontWeight: '500' }}>مصوبه رسمی تایید نرخ هیئت مدیره</span>
            </div>
          </div>
        </div>
        )}
        {/* pricing-printable-report-container end */}

        {/* formulation-printable-report-container start */}
        {pendingPrintTarget === 'formulation' && (
        <div id="formulation-printable-report-container" className="bg-white text-black text-right print:p-0" dir="rtl" style={{ fontFamily: '"Vazirmatn", "Tahoma", sans-serif', padding: '0px' }}>
          {selectedProductData && activeFormulaData && (
            <>
              <style>
                {`
                  @import url('https://fonts.googleapis.com/css2?family=Vazirmatn:wght@300;450;600;700;900&display=swap');
                  
                  #formulation-printable-report-container {
                    width: 100% !important;
                    max-width: 100% !important;
                    box-sizing: border-box !important;
                    padding: 0px !important;
                    margin: 0px !important;
                    background-color: white !important;
                    color: black !important;
                  }
                  #formulation-printable-report-container table {
                    width: 100% !important;
                    border-collapse: collapse !important;
                    margin-bottom: 20px !important;
                  }
                  #formulation-printable-report-container th, 
                  #formulation-printable-report-container td {
                    border: 1px solid #cbd5e1 !important;
                    padding: 6px 8px !important;
                    vertical-align: middle !important;
                    font-size: 11px !important;
                    color: black !important;
                  }
                  #formulation-printable-report-container th {
                    background-color: #f1f5f9 !important;
                    font-weight: bold !important;
                    text-align: center !important;
                    color: #0f172a !important;
                  }
                  @media print {
                    @page {
                      size: portrait !important;
                      margin: 0.5cm !important;
                    }
                    body, html {
                      font-family: 'Vazirmatn', 'Tahoma', sans-serif !important;
                      color: black !important;
                      background-color: white !important;
                      -webkit-print-color-adjust: exact !important;
                      print-color-adjust: exact !important;
                    }
                  }
                `}
              </style>

              {/* Print Letterhead / Title Area */}
              <div style={{ borderBottom: '3px double #0f172a', paddingBottom: '12px', marginBottom: '18px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ textAlign: 'right' }}>
                    <span style={{ fontSize: '10px', color: '#475569', display: 'block', fontWeight: 'bold' }}>سامانه محاسبات بهای تمام شده و مدیریت کارگاه (COGS)</span>
                    <h1 style={{ fontSize: '16px', fontWeight: '900', color: '#0f172a', marginTop: '4px' }}>شناسنامه فنی، فرمولاسیون و بهای تمام‌شده ساخت کالا</h1>
                  </div>
                  <div style={{ textAlign: 'left', fontSize: '9px', color: '#334155' }}>
                    <div style={{ fontWeight: 'bold' }}>برنامه پخت و دستور مصرف (BOM)</div>
                    <div style={{ marginTop: '2px' }}>دوره مالی: {db.periods.find(p => p.id === activePeriodId)?.name || activePeriodId}</div>
                    <div>تاریخ گزارش: {toPersianDigits(getTodayJalali())}</div>
                  </div>
                </div>
              </div>

              {/* Section 1: Product Passport details */}
              <h3 style={{ fontSize: '12px', fontWeight: '900', color: '#0f172a', marginBottom: '8px', borderRight: '3px solid #e11d48', paddingRight: '8px' }}>مشخصات عمومی فرآورده</h3>
              <table style={{ width: '100%', marginBottom: '16px' }}>
                <tbody>
                  <tr>
                    <td style={{ width: '20%', backgroundColor: '#f8fafc', fontWeight: 'bold' }}>نام محصول:</td>
                    <td style={{ width: '30%', fontWeight: '900', color: '#e11d48' }}>{selectedProductData.name}</td>
                    <td style={{ width: '20%', backgroundColor: '#f8fafc', fontWeight: 'bold' }}>کد حسابداری محصول:</td>
                    <td style={{ width: '30%', fontFamily: 'monospace', fontWeight: 'bold' }}>{toPersianDigits(selectedProductData.accountId || selectedProductData.code || '-')}</td>
                  </tr>
                  <tr>
                    <td style={{ backgroundColor: '#f8fafc', fontWeight: 'bold' }}>گروه فرآورده:</td>
                    <td>{(db.productCategories || []).find(c => c.id === selectedProductData.categoryId)?.name || 'دسته عمومی'}</td>
                    <td style={{ backgroundColor: '#f8fafc', fontWeight: 'bold' }}>کد سیستمی کالا:</td>
                    <td style={{ fontFamily: 'monospace' }}>{toPersianDigits(selectedProductData.id)}</td>
                  </tr>
                  <tr>
                    <td style={{ backgroundColor: '#f8fafc', fontWeight: 'bold' }}>وزن چانه / بسته‌بندی:</td>
                    <td style={{ fontWeight: 'bold' }}>
                      {selectedProductData.weight ? `${toPersianDigits(selectedProductData.weight)} گرم` : 'ثبت نشده'}
                    </td>
                    <td style={{ backgroundColor: '#f8fafc', fontWeight: 'bold' }}>واحد قیمت‌گذاری مصوب:</td>
                    <td>{selectedProductData.unit || 'عدد'}</td>
                  </tr>
                  <tr>
                    <td style={{ backgroundColor: '#f8fafc', fontWeight: 'bold' }}>نسخه (نام فرمول ساخت):</td>
                    <td style={{ fontWeight: 'bold', color: '#000000' }}>{activeFormulaData.name || 'فرمول اصلی'}</td>
                    <td style={{ backgroundColor: '#f8fafc', fontWeight: 'bold' }}>وضعیت فرمول کالا:</td>
                    <td style={{ fontWeight: 'bold', color: activeFormulaData.isActive ? '#059669' : '#e11d48' }}>
                      {activeFormulaData.isActive ? 'فرمول فعال و مبنای کل' : 'فرمول جایگزین (آرشیو/غیرفعال)'}
                    </td>
                  </tr>
                  {(() => {
                    const cogsData = fullCalculatedCOGSMap[selectedProductData.id];
                    const approvedPrice = selectedProductData.salePrice || 0;
                    if (!cogsData) return null;
                    const roundedMaterialCost = Math.round(cogsData.materialCost);
                    const roundedLabor = Math.round(cogsData.directLabor + cogsData.sharedLabor);
                    const roundedOverhead = Math.round(cogsData.overheadCost);
                    const totalRoundedCOGS = roundedMaterialCost + roundedLabor + roundedOverhead;
                    const profitMargin = approvedPrice > 0 ? ((approvedPrice - totalRoundedCOGS) / approvedPrice) * 100 : 0;
                    return (
                      <>
                        <tr>
                          <td style={{ backgroundColor: '#f1f5f9', fontWeight: 'bold' }}>قیمت فروش مصوب نهایی:</td>
                          <td style={{ fontWeight: 'bold', fontSize: '12px' }}>{approvedPrice > 0 ? `${formatWithCommas(approvedPrice)} ریال` : 'تعیین نشده'}</td>
                          <td style={{ backgroundColor: '#f1f5f9', fontWeight: 'bold' }}>بهای تمام شده محاسباتی (COGS):</td>
                          <td style={{ fontWeight: 'bold', fontSize: '12px', color: '#059669' }}>{formatWithCommas(totalRoundedCOGS)} ریال</td>
                        </tr>
                        <tr>
                          <td style={{ backgroundColor: '#f8fafc', fontWeight: 'bold' }}>سود ناخالص تک واحد:</td>
                          <td style={{ fontWeight: 'bold' }}>{approvedPrice > 0 ? `${formatWithCommas(Math.round(approvedPrice - totalRoundedCOGS))} ریال` : 'نامشخص'}</td>
                          <td style={{ backgroundColor: '#f8fafc', fontWeight: 'bold' }}>حاشیه سود فرضی (Margin):</td>
                          <td style={{ fontWeight: 'bold', color: profitMargin >= 0 ? '#059669' : '#dc2626' }}>
                            {approvedPrice > 0 ? `${toPersianDigits(profitMargin.toFixed(1))}%` : 'نامشخص'}
                          </td>
                        </tr>
                      </>
                    );
                  })()}
                </tbody>
              </table>

              {/* Section 2: Detailed BOM Ingredients */}
              <h3 style={{ fontSize: '12px', fontWeight: '900', color: '#0f172a', marginBottom: '8px', borderRight: '3px solid #e11d48', paddingRight: '8px' }}>مواد خام مصرفی ریزدستور پخت (Recipe Instructions)</h3>
              <table>
                <thead>
                  <tr>
                    <th style={{ width: '6%', textAlign: 'center' }}>ردیف</th>
                    <th style={{ width: '12%', textAlign: 'center' }}>کد کالا</th>
                    <th style={{ width: '38%', textAlign: 'right' }}>نام ماده مصرفی اولیه</th>
                    <th style={{ width: '14%', textAlign: 'center' }}>حجم در فرمول</th>
                    <th style={{ width: '15%', textAlign: 'left' }}>آخرین فی خرید خام</th>
                    <th style={{ width: '15%', textAlign: 'left', backgroundColor: '#f1f5f9' }}>بهای محاسباتی مصرف</th>
                  </tr>
                </thead>
                <tbody>
                  {activeFormulaData.ingredients.map((ing: any, idx: number) => {
                    const resolved = resolveMaterialByKey(ing.rawMaterialId);
                    const item = resolved.item || resolved.wip;
                    if (!item) {
                      return (
                        <tr key={`${ing.rawMaterialId}-${idx}`}>
                          <td style={{ textAlign: 'center', fontWeight: 'bold' }}>{toPersianDigits(idx + 1)}</td>
                          <td style={{ textAlign: 'center', fontFamily: 'monospace', fontSize: '10px' }}>{toPersianDigits(ing.rawMaterialId)}</td>
                          <td style={{ textAlign: 'right', fontWeight: 'bold', color: '#b45309' }}>
                            کالا / ماده اولیه یافت نشد (حذف‌شده)
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: '900', color: '#b91c1c' }}>
                            {toPersianDigits(ing.quantity)}
                          </td>
                          <td style={{ textAlign: 'left', fontWeight: 'bold' }}>۰</td>
                          <td style={{ textAlign: 'left', fontWeight: 'bold', backgroundColor: '#fafafa', color: '#64748b' }}>۰ ریال</td>
                        </tr>
                      );
                    }
                    const itemPrice = resolved.isWip && resolved.wip
                      ? (fullCalculatedCOGSMap[resolved.wip.id]?.totalCOGSPrice || resolved.wip.cogsPrice || 0)
                      : (resolved.item?.price || 0);
                    const rawProfile = resolved.item
                      ? resolveItemCogsProfile(resolved.item, findMaterialConversion(ing.rawMaterialId, resolved.item))
                      : undefined;
                    const factor = resolved.isWip && resolved.wip
                      ? (resolved.wip.unit === 'کیلو' ? 1000 : 1)
                      : (rawProfile?.factor || 1);
                    const wasteMultiplier = rawProfile?.wasteMultiplier || 1;
                    const standardWastePercent = rawProfile?.standardWastePercent || 0;
                    const unitPrice = factor > 0 ? (itemPrice / factor) * wasteMultiplier : 0;
                    const ingredientCost = ing.quantity * unitPrice;
                    const consumptionUnit = resolved.isWip && resolved.wip
                      ? (resolved.wip.unit === 'کیلو' ? 'گرم' : 'عدد')
                      : (rawProfile?.consumptionUnit || 'عدد');
                    const purchaseUnitLabel = resolved.isWip && resolved.wip
                      ? resolved.wip.unit
                      : (resolved.item?.unit === 'کیلویی' ? 'کیلو' : (resolved.item?.unit || 'عدد'));

                    return (
                      <tr key={`${ing.rawMaterialId}-${idx}`}>
                        <td style={{ textAlign: 'center', fontWeight: 'bold' }}>{toPersianDigits(idx + 1)}</td>
                        <td style={{ textAlign: 'center', fontFamily: 'monospace', fontSize: '10px' }}>{toPersianDigits(item.code)}</td>
                        <td style={{ textAlign: 'right', fontWeight: 'bold' }}>
                          {item.name}
                          {ing.excludeFromBatchWeight ? (
                            <span style={{ fontSize: '9px', color: '#b45309', marginRight: '6px' }}>
                              (صرفاً ریالی • بدون اثر وزنی)
                            </span>
                          ) : null}
                          {standardWastePercent > 0 ? (
                            <span style={{ fontSize: '9px', color: '#b45309', marginRight: '6px' }}>
                              (پرت {toPersianDigits(standardWastePercent)}٪)
                            </span>
                          ) : null}
                          {item.accountId ? <span style={{ fontSize: '9px', color: '#64748b', marginRight: '6px' }}>(حساب: {toPersianDigits(item.accountId)})</span> : null}
                        </td>
                        <td style={{ textAlign: 'center', fontWeight: '900', color: '#b91c1c' }}>
                          {formatBatchQtyValue(ing.quantity)} {consumptionUnit}
                        </td>
                        <td style={{ textAlign: 'left', fontWeight: 'bold' }}>
                          {toPersianDigits(formatWithCommas(Math.round(itemPrice)))} <span style={{ fontSize: '9px', color: '#64748b' }}>({purchaseUnitLabel})</span>
                        </td>
                        <td style={{ textAlign: 'left', fontWeight: 'bold', backgroundColor: '#fafafa', color: '#047857' }}>
                          {formatWithCommas(Math.round(ingredientCost))} ریال
                        </td>
                      </tr>
                    );
                  })}

                  {/* Summary row within ingredients table */}
                  {(() => {
                    const totalWeight = activeFormulaData.ingredients.reduce(
                      (sum, ing) => sum + getBatchWeightContributionGrams(ing),
                      0
                    );
                    const nonWeightPrintCount = activeFormulaData.ingredients.filter(
                      ing => ing.excludeFromBatchWeight
                    ).length;

                    const totalCost = activeFormulaData.ingredients.reduce((sum, ing) => {
                      const resolved = resolveMaterialByKey(ing.rawMaterialId);
                      const item = resolved.item || resolved.wip;
                      if (!item) return sum;
                      const itemPrice = resolved.isWip && resolved.wip
                        ? (fullCalculatedCOGSMap[resolved.wip.id]?.totalCOGSPrice || resolved.wip.cogsPrice || 0)
                        : (resolved.item?.price || 0);
                      let factor = 1;
                      let wasteMultiplier = 1;
                      if (resolved.isWip && resolved.wip) {
                        factor = resolved.wip.unit === 'کیلو' ? 1000 : 1;
                      } else if (resolved.item) {
                        const profile = resolveItemCogsProfile(resolved.item, findMaterialConversion(ing.rawMaterialId, resolved.item));
                        factor = profile.factor;
                        wasteMultiplier = profile.wasteMultiplier;
                      }
                      const unitPrice = factor > 0 ? (itemPrice / factor) * wasteMultiplier : 0;
                      return sum + Math.round(ing.quantity * unitPrice);
                    }, 0);

                    return (
                      <tr style={{ backgroundColor: '#f8fafc', fontWeight: '900' }}>
                        <td colSpan={3} style={{ textAlign: 'right', fontWeight: 'bold', fontSize: '11px' }}>
                          سرجمع مقادیر دستور پخت (BOM Total Sum)
                          {nonWeightPrintCount > 0 ? ` — به‌علاوه ${toPersianDigits(nonWeightPrintCount)} قلم صرفاً ریالی` : ''}:
                        </td>
                        <td style={{ textAlign: 'center', color: '#b91c1c' }}>
                          {totalWeight > 0 ? `${toPersianDigits(totalWeight.toFixed(totalWeight % 1 === 0 ? 0 : 2))} گرم ` : '-'}
                        </td>
                        <td style={{ textAlign: 'left' }}>-</td>
                        <td style={{ textAlign: 'left', color: '#047857', fontSize: '11.5px', backgroundColor: '#ecfdf5' }}>
                          {formatWithCommas(Math.round(totalCost))} ریال
                        </td>
                      </tr>
                    );
                  })()}
                </tbody>
              </table>

              {/* Section 3: Cost allocation breakdown cards */}
              {(() => {
                const cogs = fullCalculatedCOGSMap[selectedProductData.id];
                if (!cogs) return null;
                const roundedMaterialCost = Math.round(cogs.materialCost);
                const roundedLabor = Math.round(cogs.directLabor + cogs.sharedLabor);
                const roundedOverhead = Math.round(cogs.overheadCost);
                const totalRoundedCOGS = roundedMaterialCost + roundedLabor + roundedOverhead;
                return (
                  <div style={{ marginTop: '14px', marginBottom: '22px' }}>
                    <h3 style={{ fontSize: '12px', fontWeight: '900', color: '#0f172a', marginBottom: '8px', borderRight: '3px solid #e11d48', paddingRight: '8px' }}>تسهیم هزینه‌های جاری دوره‌ای بابت تولید کالا</h3>
                    <table style={{ width: '100%' }}>
                      <thead>
                        <tr style={{ backgroundColor: '#f8fafc' }}>
                          <th style={{ width: '25%', fontSize: '10.5px' }}>بهای مواد اولیه (سند پخت)</th>
                          <th style={{ width: '25%', fontSize: '10.5px' }}>حقوق و دستمزد مستقیم</th>
                          <th style={{ width: '25%', fontSize: '10.5px' }}>هزینه سربار مستقیم/غیرمستقیم</th>
                          <th style={{ width: '25%', backgroundColor: '#ecfdf5', color: '#047857', fontSize: '11px' }}>بهای تمام شده کارگاهی</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr style={{ textAlign: 'center', fontWeight: 'bold' }}>
                          <td>{formatWithCommas(roundedMaterialCost)} ریال</td>
                          <td>{formatWithCommas(roundedLabor)} ریال</td>
                          <td>{formatWithCommas(roundedOverhead)} ریال</td>
                          <td style={{ backgroundColor: '#ecfdf5', color: '#047857', fontSize: '13px', fontWeight: '900' }}>
                            {formatWithCommas(totalRoundedCOGS)} ریال
                          </td>
                        </tr>
                        <tr style={{ textAlign: 'center', fontSize: '9px', color: '#64748b' }}>
                          <td>{toPersianDigits((totalRoundedCOGS > 0 ? (roundedMaterialCost / totalRoundedCOGS * 100) : 0).toFixed(1))}% سهم مواد</td>
                          <td>{toPersianDigits((totalRoundedCOGS > 0 ? (roundedLabor / totalRoundedCOGS * 100) : 0).toFixed(1))}% سهم پرسنل</td>
                          <td>{toPersianDigits((totalRoundedCOGS > 0 ? (roundedOverhead / totalRoundedCOGS * 100) : 0).toFixed(1))}% سهم سربارها</td>
                          <td style={{ backgroundColor: '#ecfdf5' }}>سهم سرجمع: ۱۰۰٪</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                );
              })()}

              {/* Industrial Print Notice */}
              <div style={{ fontSize: '9.5px', color: '#475569', lineHeight: '1.6', borderRight: '2px solid #e11d48', paddingRight: '10px', marginBottom: '28px', backgroundColor: '#fffbfb', padding: '6px' }}>
                <span>نکته فنی تولید: اطلاعات فوق به صورت زنده بر اساس فرآیند بچ‌سازی (Batch Processing)، فاکتورهای مواد اولیه کلاود، ضرایب تبدیل کالیبره شده و فرمول‌های ساخت مصوب استخراج گردیده است. مقتضی است پرسنل زحمتکش آشپزخانه و واحد بچینگ طبق مقادیر فوق اقدام به ساخت فرآورده نمایند و کنترل کیفی بر روند مصرف آرا و افزودنی ها نظارت مستقیم داشته باشد.</span>
              </div>

              {/* Standard manufacturing signature list */}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', marginTop: '20px', textAlign: 'center', fontSize: '10.5px' }}>
                <div style={{ flex: 1, backgroundColor: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid #cbd5e1' }}>
                  <div style={{ fontWeight: 'bold', color: '#0f172a', paddingBottom: '35px', borderBottom: '1px dashed #cbd5e1', marginBottom: '6px' }}>تهیه‌کننده (حسابداری صنعتی)</div>
                  <span style={{ fontSize: '9px', color: '#475569', display: 'block' }}>مدیریت بهای تمام شده</span>
                </div>
                <div style={{ flex: 1, backgroundColor: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid #cbd5e1' }}>
                  <div style={{ fontWeight: 'bold', color: '#0f172a', paddingBottom: '35px', borderBottom: '1px dashed #cbd5e1', marginBottom: '6px' }}>مدیر فنی و کنترل کیفی (QA)</div>
                  <span style={{ fontSize: '9px', color: '#475569', display: 'block' }}>انطباق فیزیکی بچ تولیدی</span>
                </div>
                <div style={{ flex: 1, backgroundColor: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid #cbd5e1' }}>
                  <div style={{ fontWeight: 'bold', color: '#0f172a', paddingBottom: '35px', borderBottom: '1px dashed #cbd5e1', marginBottom: '6px' }}>مدیر تولید</div>
                  <span style={{ fontSize: '9px', color: '#475569', display: 'block' }}>تایید فرآیند و تست بچ پخت</span>
                </div>
                <div style={{ flex: 1, backgroundColor: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid #cbd5e1' }}>
                  <div style={{ fontWeight: 'bold', color: '#0f172a', paddingBottom: '35px', borderBottom: '1px dashed #cbd5e1', marginBottom: '6px' }}>تایید نهایی مدیریت کارخانه</div>
                  <span style={{ fontSize: '9px', color: '#475569', display: 'block' }}>ابلاغ رسمی قیمت و دستور ساخت</span>
                </div>
              </div>
            </>
          )}
        </div>
        )}
        {/* formulation-printable-report-container end */}
      </div>
      )}

      {/* ===================== QUICK INLINE ITEM & CALIBRATION EDITOR MODAL ===================== */}
      {editingItemInline && (() => {
        const modalRecipeUnit: ItemRecipeConsumptionUnit =
          editingItemInline.recipeConsumptionUnit || inferDefaultRecipeUnit(editingItemInline.unit);
        const modalFactor =
          editingItemInline.recipeConsumptionFactor !== undefined && editingItemInline.recipeConsumptionFactor > 0
            ? editingItemInline.recipeConsumptionFactor
            : calculateAutoRecipeConsumptionFactor(editingItemInline.unit, modalRecipeUnit);
        const modalUnitLabel = editingItemInline.unit === 'کیلویی' ? 'کیلو' : editingItemInline.unit;

        return (
          <div className="fixed inset-0 overflow-y-auto bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 z-[300] font-sans" dir="rtl">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 max-w-lg w-full shadow-2xl space-y-4 text-right max-h-[92vh] overflow-y-auto"
            >
              <div className="flex justify-between items-center border-b border-slate-800 pb-3">
                <h3 className="text-sm font-black text-slate-100 flex items-center gap-1.5">
                  <Edit className="h-4 w-4 text-rose-500 shrink-0" />
                  <span>ویرایش شناسنامه و کالیبراسیون کالا: {editingItemInline.name}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingItemInline(null)}
                  className="p-1 text-slate-400 hover:text-slate-100 rounded-lg hover:bg-slate-800 cursor-pointer"
                  title="بستن"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleSaveInlineItemEdit} className="space-y-4">
                <div>
                  <label htmlFor="inline-item-name-premium" className="block text-xs font-semibold text-slate-400 mb-1.5">
                    عنوان نام فارسی کالا
                  </label>
                  <input
                    id="inline-item-name-premium"
                    type="text"
                    className="w-full p-2.5 border border-slate-800 rounded-xl text-xs bg-slate-950 text-white outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 font-sans"
                    value={editingItemInline.name}
                    onChange={(e) => setEditingItemInline({ ...editingItemInline, name: e.target.value })}
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="inline-item-price-premium" className="block text-xs font-semibold text-slate-400 mb-1.5">
                      نرخ خرید عمده (ریال)
                    </label>
                    <input
                      id="inline-item-price-premium"
                      type="text"
                      onFocus={handleFocus}
                      className="w-full p-2.5 border border-slate-800 rounded-xl text-xs bg-slate-950 text-white font-mono outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                      value={formatWithCommas(editingItemInline.price)}
                      onChange={(e) => setEditingItemInline({ ...editingItemInline, price: parseNumber(e.target.value) })}
                    />
                  </div>

                  <div>
                    <label htmlFor="inline-item-unit-premium" className="block text-xs font-semibold text-slate-400 mb-1.5">
                      واحد پایه خرید
                    </label>
                    <select
                      id="inline-item-unit-premium"
                      className="w-full p-2.5 border border-slate-800 rounded-xl text-xs bg-slate-950 text-white outline-none font-bold focus:border-rose-500"
                      value={editingItemInline.unit}
                      onChange={(e) => {
                        const nextUnit = e.target.value;
                        const nextRecipeUnit = inferDefaultRecipeUnit(nextUnit);
                        const nextFactor = calculateAutoRecipeConsumptionFactor(nextUnit, nextRecipeUnit);
                        setEditingItemInline({
                          ...editingItemInline,
                          unit: nextUnit as any,
                          recipeConsumptionUnit: nextRecipeUnit,
                          recipeConsumptionFactor: nextFactor,
                        });
                      }}
                    >
                      <option value="کیلویی">کیلویی</option>
                      <option value="عددی">عددی</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="inline-item-qpack-premium" className="block text-xs font-semibold text-slate-400 mb-1.5">
                      تعداد در بسته‌بندی
                    </label>
                    <input
                      id="inline-item-qpack-premium"
                      type="number"
                      onFocus={handleFocus}
                      className="w-full p-2.5 border border-slate-800 rounded-xl text-xs bg-slate-950 text-white font-mono outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                      value={editingItemInline.qtyPerPackage}
                      onChange={(e) => setEditingItemInline({ ...editingItemInline, qtyPerPackage: parseNumber(e.target.value) })}
                    />
                  </div>

                  <div>
                    <label htmlFor="inline-item-wpack-premium" className="block text-xs font-semibold text-slate-400 mb-1.5">
                      وزن خالص در بسته
                    </label>
                    <input
                      id="inline-item-wpack-premium"
                      type="number"
                      step="any"
                      onFocus={handleFocus}
                      className="w-full p-2.5 border border-slate-800 rounded-xl text-xs bg-slate-950 text-white font-mono outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                      value={editingItemInline.weightPerPackage}
                      onChange={(e) => setEditingItemInline({ ...editingItemInline, weightPerPackage: parseNumber(e.target.value) })}
                    />
                  </div>
                </div>

                {/* Calibration Section */}
                <div className="bg-slate-950/70 border border-slate-800/80 rounded-2xl p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black text-amber-400 flex items-center gap-1.5">
                      <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
                      <span>کالیبراسیون مصرف در فرمول</span>
                    </span>
                    <span className="text-[10.5px] font-bold text-slate-300 bg-slate-900 border border-slate-800 px-2 py-0.5 rounded-lg">
                      ۱ {modalUnitLabel} = <span className="font-mono text-amber-400">{toPersianDigits(modalFactor)}</span> {modalRecipeUnit}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <div>
                      <label htmlFor="inline-item-recipe-unit" className="block text-[10.5px] font-semibold text-slate-400 mb-1">
                        واحد مصرف فرمول
                      </label>
                      <SearchableSelect
                        id="inline-item-recipe-unit"
                        variant="dark"
                        value={modalRecipeUnit}
                        onChange={(val) => {
                          if (!val) return;
                          const nextRecipeUnit = val as ItemRecipeConsumptionUnit;
                          const autoFactor = calculateAutoRecipeConsumptionFactor(editingItemInline.unit, nextRecipeUnit);
                          setEditingItemInline({
                            ...editingItemInline,
                            recipeConsumptionUnit: nextRecipeUnit,
                            recipeConsumptionFactor: autoFactor,
                          });
                        }}
                        placeholder="انتخاب واحد مصرف..."
                        searchPlaceholder="جستجوی واحد..."
                        options={ITEM_RECIPE_UNIT_OPTIONS.map(u => ({ value: u, label: u }))}
                      />
                    </div>

                    <div>
                      <label htmlFor="inline-item-recipe-factor" className="block text-[10.5px] font-semibold text-slate-400 mb-1">
                        ضریب تبدیل
                      </label>
                      <input
                        id="inline-item-recipe-factor"
                        type="number"
                        step="any"
                        min={0.0001}
                        onFocus={handleFocus}
                        className="w-full p-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white font-mono outline-none focus:border-amber-500"
                        value={editingItemInline.recipeConsumptionFactor ?? modalFactor}
                        onChange={(e) =>
                          setEditingItemInline({
                            ...editingItemInline,
                            recipeConsumptionFactor: e.target.value === '' ? 0 : Math.abs(parseFloat(e.target.value)),
                          })
                        }
                      />
                    </div>

                    <div>
                      <label htmlFor="inline-item-waste-pct" className="block text-[10.5px] font-semibold text-slate-400 mb-1">
                        پرت استاندارد (%)
                      </label>
                      <input
                        id="inline-item-waste-pct"
                        type="number"
                        step="any"
                        min={0}
                        max={95}
                        onFocus={handleFocus}
                        className="w-full p-2 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white font-mono outline-none focus:border-amber-500"
                        value={editingItemInline.standardWastePercent ?? 0}
                        onChange={(e) =>
                          setEditingItemInline({
                            ...editingItemInline,
                            standardWastePercent: e.target.value === '' ? 0 : Math.min(95, Math.abs(parseFloat(e.target.value))),
                          })
                        }
                      />
                    </div>
                  </div>
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="submit"
                    className="flex-grow bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold py-2.5 rounded-xl transition-all cursor-pointer shadow-lg shadow-rose-600/10"
                  >
                    بروزآوری مشخصات و کالیبراسیون
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingItemInline(null)}
                    className="px-4 border border-slate-800 hover:bg-slate-800 text-slate-300 hover:text-white rounded-xl text-xs cursor-pointer transition-all bg-slate-950"
                  >
                    انصراف
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        );
      })()}

      {/* ===================== WAGES AND OVERHEAD ALLOCATION TABLE MODAL ===================== */}
      {showAllocationTableModal && (
        <div className="fixed inset-0 overflow-y-auto bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4 z-50 font-sans" dir="rtl">
          <motion.div 
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            className="bg-slate-950 border border-slate-800 rounded-3xl max-w-6xl w-full max-h-[90vh] overflow-hidden flex flex-col shadow-2xl text-right"
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-800 p-5 bg-slate-900/50">
              <div className="flex items-center gap-2.5">
                <div className="bg-rose-500/10 text-rose-400 p-2 rounded-xl">
                  <FileSpreadsheet className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-black text-white">جدول تسهیم هزینه و حقوق دوره فعال</h2>
                  <p className="text-[11px] text-slate-400 mt-0.5">جزئیات محاسباتی تخصیص دستمزد مستقیم، حقوق مشترک و هزینه سربار به تفکیک دپارتمان‌ها و محصولات</p>
                </div>
              </div>
              <button
                onClick={() => setShowAllocationTableModal(false)}
                className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:bg-slate-800 text-slate-400 hover:text-white transition-all cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Modal Navigation Tabs & Search/Filters Bar */}
            <div className="border-b border-slate-800 p-4 bg-slate-900/30 flex flex-col md:flex-row md:items-center justify-between gap-3.5">
              {/* Tab Toggles */}
              <div className="flex p-0.5 bg-slate-950 rounded-xl border border-slate-800 w-fit">
                <button
                  onClick={() => setAllocationModalTab('departmental')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                    allocationModalTab === 'departmental'
                      ? 'bg-rose-600 text-white shadow-md'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  تسهیم دپارتمان‌ها و محصولات
                </button>
                <button
                  onClick={() => setAllocationModalTab('summary')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                    allocationModalTab === 'summary'
                      ? 'bg-rose-600 text-white shadow-md'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Calculator className="h-3.5 w-3.5" />
                  خلاصه موازنه کل و انطباق دفاتر
                </button>
              </div>

              {/* Filtering Controls (Only visible in Departmental tab) */}
              {allocationModalTab === 'departmental' && (
                <div className="flex flex-wrap items-center gap-2">
                  {/* Category Filter */}
                  <SearchableSelect
                    variant="dark"
                    value={selectedAllocationCatId}
                    onChange={(val) => setSelectedAllocationCatId(val || 'all')}
                    placeholder="همه دپارتمان‌ها"
                    searchPlaceholder="جستجوی دپارتمان..."
                    className="min-w-[180px]"
                    options={[
                      { value: 'all', label: 'همه دپارتمان‌ها' },
                      ...departmentFilterOptions.map(dept => ({ value: dept.id, label: dept.name })),
                    ]}
                  />

                  {/* Search Bar */}
                  <div className="relative">
                    <input
                      type="text"
                      placeholder="جستجوی کالا..."
                      value={allocationSearchQuery}
                      onChange={(e) => setAllocationSearchQuery(e.target.value)}
                      className="p-2 pr-8 border border-slate-800 rounded-xl text-xs bg-slate-900 text-white outline-none focus:ring-1 focus:ring-rose-500 w-44"
                    />
                    <Search className="absolute right-2.5 top-2.5 h-3.5 w-3.5 text-slate-500" />
                  </div>
                </div>
              )}
            </div>

            {/* Scrollable Content Pane */}
            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {allocationModalTab === 'departmental' ? (
                // 1. Departmental list view
                <div className="space-y-6">
                  {detailedAllocationData.categories
                    .filter(cat => selectedAllocationCatId === 'all' || cat.categoryId === selectedAllocationCatId)
                    .map(cat => {
                      // Filter products inside this category
                      const filteredProducts = cat.products.filter(p => {
                        if (!allocationSearchQuery.trim()) return true;
                        return matchPersianString(p.name, allocationSearchQuery) || matchPersianString(p.code, allocationSearchQuery);
                      });

                      if (filteredProducts.length === 0 && allocationSearchQuery) return null;

                      return (
                        <div key={cat.categoryId} className="bg-slate-900/50 rounded-2xl border border-slate-800 overflow-hidden">
                          {/* Category Header Card */}
                          <div className="p-4 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                            <div>
                              <h3 className="text-xs font-black text-white flex items-center gap-1.5">
                                <span className="h-2 w-2 rounded-full bg-rose-600" />
                                دپارتمان: {cat.categoryName}
                              </h3>
                              <p className="text-[10px] text-slate-400 mt-1">بخش تولید تخصصی محصولات این گروه با موازنه هزینه سالانه</p>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className="text-[10px] bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-800 font-semibold text-slate-300">
                                حقوق مستقیم ثبت شده: <span className="text-rose-400 font-mono font-bold text-xs">{formatWithCommas(cat.directPayrollBooked)}</span> ریال
                              </span>
                              <span className="text-[10px] bg-emerald-950/20 px-2.5 py-1 rounded-lg border border-emerald-500/20 font-semibold text-emerald-400">
                                جمع کل تسهیم‌شده کالاها: <span className="font-mono font-bold text-xs">{formatWithCommas(Math.round(cat.totalAllocatedSum))}</span> ریال
                              </span>
                            </div>
                          </div>

                          {/* Category Products Table */}
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs text-right border-collapse">
                              <thead>
                                <tr className="bg-slate-950 text-slate-400 text-[10px] uppercase tracking-wider border-b border-slate-800">
                                  <th className="py-2.5 px-3 font-bold text-slate-300 text-center">کد</th>
                                  <th className="py-2.5 px-3 font-bold text-slate-300">نام محصول دپارتمان</th>
                                  <th className="py-2.5 px-3 font-bold text-slate-300 text-center">حجم فروش</th>
                                  <th className="py-2.5 px-3 font-bold text-slate-300 text-center">روش تسهیم</th>
                                  <th className="py-2.5 px-3 font-bold text-slate-300 text-center">حقوق مستقیم (واحد / کل)</th>
                                  <th className="py-2.5 px-3 font-bold text-slate-300 text-center">حقوق مشترک (واحد / کل)</th>
                                  <th className="py-2.5 px-3 font-bold text-slate-300 text-center">سربار کارگاهی (واحد / کل)</th>
                                  <th className="py-2.5 px-3 font-bold text-emerald-400 text-center bg-emerald-950/10">جمع کل تسهیمی (واحد / کل)</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-800/50">
                                {filteredProducts.length === 0 ? (
                                  <tr>
                                    <td colSpan={8} className="py-8 text-center text-slate-500 font-bold">
                                      هیچ کالایی در این دپارتمان برای نمایش یافت نشد.
                                    </td>
                                  </tr>
                                ) : (
                                  filteredProducts.map(p => (
                                    <tr key={p.productId} className="hover:bg-slate-800/30 transition-all">
                                      <td className="py-2.5 px-3 text-center font-mono text-[10px] text-slate-400">{toPersianDigits(p.code)}</td>
                                      <td className="py-2.5 px-3 font-bold text-slate-100">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                          <span>{p.name}</span>
                                          <span className="text-[9px] text-slate-400 font-semibold">({p.unit === 'کیلو' ? 'کیلویی' : `${toPersianDigits(p.weight || '')} گرمی`})</span>
                                          {p.productClass === 'purchased' ? (
                                            <span className="text-[8.5px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 font-bold">خریداری</span>
                                          ) : p.productClass === 'formulated' ? (
                                            <span className="text-[8.5px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 font-bold">تولیدی (فرمول‌دار)</span>
                                          ) : (
                                            <span className="text-[8.5px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold">تولیدی (بدون فرمول)</span>
                                          )}
                                        </div>
                                      </td>
                                      <td className="py-2.5 px-3 text-center font-mono font-bold text-slate-300">
                                        {p.qtySold > 0 ? toPersianDigits(formatWithCommas(p.qtySold)) : '—'}
                                      </td>
                                      <td className="py-2.5 px-3 text-center">
                                        {p.allocationMode === 'purchased' ? (
                                          <span className="px-2 py-0.5 rounded text-[9px] font-bold bg-sky-600/15 text-sky-300 border border-sky-500/25">
                                            {p.allocationDetail}
                                          </span>
                                        ) : p.qtySold > 0 ? (
                                          <span className={`px-2 py-0.5 rounded text-[9px] font-bold ${
                                            p.allocationMode === 'time'
                                              ? 'bg-blue-600/10 text-blue-400 border border-blue-500/10'
                                              : p.allocationMode === 'sales_no_formula'
                                                ? 'bg-amber-600/15 text-amber-300 border border-amber-500/30'
                                                : 'bg-emerald-600/10 text-emerald-400 border border-emerald-500/15'
                                          }`}>
                                            {p.allocationDetail}
                                          </span>
                                        ) : (
                                          <span className="text-slate-400 text-[10px]">{p.allocationDetail || '—'}</span>
                                        )}
                                      </td>
                                      <td className="py-2.5 px-3 text-center font-mono">
                                        {p.qtySold > 0 || p.directLaborPerUnit > 0 ? (
                                          <div className="flex flex-col">
                                            <span className="text-slate-200 font-bold">{formatWithCommas(Math.round(p.directLaborPerUnit))}</span>
                                            <span className="text-[10px] text-slate-400 mt-0.5">کل: {formatWithCommas(Math.round(p.directLaborTotal))}</span>
                                          </div>
                                        ) : '—'}
                                      </td>
                                      <td className="py-2.5 px-3 text-center font-mono">
                                        {p.qtySold > 0 || p.sharedLaborPerUnit > 0 ? (
                                          <div className="flex flex-col">
                                            <span className="text-slate-200 font-bold">{formatWithCommas(Math.round(p.sharedLaborPerUnit))}</span>
                                            <span className="text-[10px] text-slate-400 mt-0.5">کل: {formatWithCommas(Math.round(p.sharedLaborTotal))}</span>
                                          </div>
                                        ) : '—'}
                                      </td>
                                      <td className="py-2.5 px-3 text-center font-mono">
                                        {p.qtySold > 0 || p.overheadPerUnit > 0 ? (
                                          <div className="flex flex-col">
                                            <span className="text-slate-200 font-bold">{formatWithCommas(Math.round(p.overheadPerUnit))}</span>
                                            <span className="text-[10px] text-slate-400 mt-0.5">کل: {formatWithCommas(Math.round(p.overheadTotal))}</span>
                                          </div>
                                        ) : '—'}
                                      </td>
                                      <td className="py-2.5 px-3 text-center font-mono bg-emerald-950/5">
                                        {p.qtySold > 0 || p.totalPerUnit > 0 ? (
                                          <div className="flex flex-col">
                                            <span className="text-emerald-400 font-black">{formatWithCommas(Math.round(p.totalPerUnit))}</span>
                                            <span className="text-[10px] text-emerald-500 font-bold mt-0.5">کل: {formatWithCommas(Math.round(p.totalAll))}</span>
                                          </div>
                                        ) : '—'}
                                      </td>
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      );
                    })}
                </div>
              ) : (
                // 2. Summary & Audit comparison view
                <div className="space-y-6">
                  {/* Summary allocation table as requested */}
                  <div className="bg-slate-900/50 rounded-2xl border border-slate-800 p-6 space-y-4">
                    <div>
                      <h3 className="text-xs font-black text-white flex items-center gap-1.5">
                        <Calculator className="h-4 w-4 text-rose-500" />
                        جدول خلاصه تسهیم کل و موازنه دفاتر مالی
                      </h3>
                      <p className="text-[10px] text-slate-400 mt-1">تطبیق سرجمع مبالغ ثبت‌شده در دفاتر حسابداری با مقادیر کل تسهیم‌شده روی بهای تمام‌شده کالاهای به فروش رفته</p>
                    </div>

                    <div className="overflow-x-auto border border-slate-800 rounded-xl overflow-hidden">
                      <table className="w-full text-xs text-right border-collapse">
                        <thead>
                          <tr className="bg-slate-950 text-slate-400 text-[10px] uppercase tracking-wider border-b border-slate-800">
                            <th className="py-3 px-4 font-bold text-slate-300">سرفصل تسهیم و توزیع هزینه</th>
                            <th className="py-3 px-4 font-bold text-slate-300 text-center">هزینه ثبت شده در سیستم (دفاتر)</th>
                            <th className="py-3 px-4 font-bold text-slate-300 text-center">جمع مبالغ تسهیم‌شده به کالاها</th>
                            <th className="py-3 px-4 font-bold text-slate-300 text-center">مغایرت توازن (اختلاف دفتر و تخصیص)</th>
                            <th className="py-3 px-4 font-bold text-slate-300 text-center">وضعیت انطباق</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {/* Direct Labor row */}
                          <tr className="hover:bg-slate-800/10 transition-all font-mono text-slate-200">
                            <td className="py-3.5 px-4 font-bold text-right font-sans text-slate-100">حقوق و دستمزد مستقیم (دپارتمان‌ها)</td>
                            <td className="py-3.5 px-4 text-center">{formatWithCommas(Math.round(detailedAllocationData.summary.direct.booked))} ریال</td>
                            <td className="py-3.5 px-4 text-center text-emerald-400 font-bold">{formatWithCommas(Math.round(detailedAllocationData.summary.direct.allocated))} ریال</td>
                            <td className={`py-3.5 px-4 text-center font-bold ${Math.abs(detailedAllocationData.summary.direct.diff) < 1000 ? 'text-slate-400' : 'text-rose-400'}`}>
                              {formatWithCommas(Math.round(detailedAllocationData.summary.direct.diff))} ریال
                            </td>
                            <td className="py-3.5 px-4 text-center font-sans">
                              {Math.abs(detailedAllocationData.summary.direct.diff) < 1000 ? (
                                <span className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded text-[10px] font-bold">سازگار و تراز</span>
                              ) : (
                                <span className="bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-0.5 rounded text-[10px] font-bold">دارای مغایرت</span>
                              )}
                            </td>
                          </tr>

                          {/* Shared Labor row */}
                          <tr className="hover:bg-slate-800/10 transition-all font-mono text-slate-200">
                            <td className="py-3.5 px-4 font-bold text-right font-sans text-slate-100">حقوق و دستمزد مشترک (پشتیبانی/اداری)</td>
                            <td className="py-3.5 px-4 text-center">{formatWithCommas(Math.round(detailedAllocationData.summary.shared.booked))} ریال</td>
                            <td className="py-3.5 px-4 text-center text-emerald-400 font-bold">{formatWithCommas(Math.round(detailedAllocationData.summary.shared.allocated))} ریال</td>
                            <td className={`py-3.5 px-4 text-center font-bold ${Math.abs(detailedAllocationData.summary.shared.diff) < 1000 ? 'text-slate-400' : 'text-rose-400'}`}>
                              {formatWithCommas(Math.round(detailedAllocationData.summary.shared.diff))} ریال
                            </td>
                            <td className="py-3.5 px-4 text-center font-sans">
                              {Math.abs(detailedAllocationData.summary.shared.diff) < 1000 ? (
                                <span className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded text-[10px] font-bold">سازگار و تراز</span>
                              ) : (
                                <span className="bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-0.5 rounded text-[10px] font-bold">دارای مغایرت</span>
                              )}
                            </td>
                          </tr>

                          {/* Overhead row */}
                          <tr className="hover:bg-slate-800/10 transition-all font-mono text-slate-200">
                            <td className="py-3.5 px-4 font-bold text-right font-sans text-slate-100">هزینه‌های سربار تولید کارگاهی</td>
                            <td className="py-3.5 px-4 text-center">{formatWithCommas(Math.round(detailedAllocationData.summary.overhead.booked))} ریال</td>
                            <td className="py-3.5 px-4 text-center text-emerald-400 font-bold">{formatWithCommas(Math.round(detailedAllocationData.summary.overhead.allocated))} ریال</td>
                            <td className={`py-3.5 px-4 text-center font-bold ${Math.abs(detailedAllocationData.summary.overhead.diff) < 1000 ? 'text-slate-400' : 'text-rose-400'}`}>
                              {formatWithCommas(Math.round(detailedAllocationData.summary.overhead.diff))} ریال
                            </td>
                            <td className="py-3.5 px-4 text-center font-sans">
                              {Math.abs(detailedAllocationData.summary.overhead.diff) < 1000 ? (
                                <span className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded text-[10px] font-bold">سازگار و تراز</span>
                              ) : (
                                <span className="bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-0.5 rounded text-[10px] font-bold">دارای مغایرت</span>
                              )}
                            </td>
                          </tr>

                          {/* Grand total row */}
                          <tr className="bg-slate-900/80 font-mono text-slate-100 font-black border-t-2 border-slate-800">
                            <td className="py-4 px-4 text-right font-sans text-white text-xs">جمع کل موازنه منابع و مخارج</td>
                            <td className="py-4 px-4 text-center text-rose-400 text-xs">{formatWithCommas(Math.round(detailedAllocationData.summary.totals.booked))} ریال</td>
                            <td className="py-4 px-4 text-center text-emerald-400 text-xs">{formatWithCommas(Math.round(detailedAllocationData.summary.totals.allocated))} ریال</td>
                            <td className={`py-4 px-4 text-center text-xs ${Math.abs(detailedAllocationData.summary.totals.diff) < 1000 ? 'text-slate-400' : 'text-rose-400'}`}>
                              {formatWithCommas(Math.round(detailedAllocationData.summary.totals.diff))} ریال
                            </td>
                            <td className="py-4 px-4 text-center font-sans text-xs">
                              {Math.abs(detailedAllocationData.summary.totals.diff) < 1000 ? (
                                <span className="bg-emerald-600 text-white shadow-md shadow-emerald-600/10 px-3 py-1 rounded-lg text-[10px] font-extrabold">موازنه ۱۰۰٪ تراز است</span>
                              ) : (
                                <span className="bg-rose-600 text-white shadow-md shadow-rose-600/10 px-3 py-1 rounded-lg text-[10px] font-extrabold">مغایرت عددی آشکار</span>
                              )}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Audit Guide and Explanation Card */}
                  <div className="bg-slate-900/30 p-5 rounded-2xl border border-slate-800 space-y-3">
                    <h4 className="text-xs font-black text-rose-400 flex items-center gap-1.5">
                      راهنمای تحلیل موازنه و ریشه‌یابی خطاها (Audit Guide):
                    </h4>
                    <ul className="text-[11px] text-slate-400 space-y-2 list-disc list-inside">
                      <li>
                        <strong className="text-slate-200">سازوکار موازنه بی نقص:</strong> موازنه دستمزد و سربار زمانی کاملاً صفر (تراز) می‌گردد که کل حجم فروش دپارتمان‌های فعال دارای مقدار باشد و فرآورده‌ای در حالت بدون فروش باقی نمانده باشد.
                      </li>
                      <li>
                        <strong className="text-slate-200">علت مغایرت جزئی در تسهیم دستمزد مستقیم:</strong> در صورتی که برای گروهی از محصولات، هیچ فروشی (فاکتور فروش) در دوره ثبت نشده باشد، هزینه تخصیص‌یافته به دپارتمان مربوطه موقتاً در دفاتر بدون تسهیم باقی می‌ماند تا بابت بهای موجودی‌های انتهای دوره (WIP یا انبار) ارزیابی گردد.
                      </li>
                      <li>
                        <strong className="text-slate-200">روش تسهیم زمان‌محور در بازه کارگاه:</strong> محصولاتی که دارای بازه زمانی کارگاهی معتبر در بخش تولید ثبت‌شده هستند، هزینه پرسنل را به طور واقعی بر پایه ساعات مشغول به‌کار جذب می‌کنند. مابقی محصولات با روش fallback وزن‌محور (حجمی) توزیع می‌گردد.
                      </li>
                    </ul>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer Controls */}
            <div className="border-t border-slate-800 p-4 bg-slate-900/50 flex items-center justify-end">
              <button
                onClick={() => setShowAllocationTableModal(false)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 font-bold text-xs rounded-xl transition-all cursor-pointer"
              >
                بستن پنجره گزارش
              </button>
            </div>
          </motion.div>
        </div>
      )}

      </div>
      )}

      <CopyFromPeriodModal
        isOpen={showCopyModal}
        onClose={() => setShowCopyModal(false)}
        db={db}
        activePeriodId={activePeriodId}
        sectionKey={activeCopySection}
        onUpdateDb={onUpdateDb}
      />

      <CogsBlankFormulationPrintModal
        isOpen={showBlankFormModal}
        onClose={() => setShowBlankFormModal(false)}
        periodName={activePeriodObj?.name}
        departments={departments}
        productionSections={(db.productionSections || []).filter(s => s.periodId === activePeriodId)}
        selectedProduct={selectedProductData}
        selectedProductCategory={
          selectedProductData
            ? productCategories.find((c) => c.id === selectedProductData.categoryId) || null
            : null
        }
      />

      <WorkshopMultiStageFormulaModal
        open={showWorkshopModal}
        onClose={() => {
          if (editingItemInline) {
            setEditingItemInline(null);
            return;
          }
          setShowWorkshopModal(false);
        }}
        db={db}
        activePeriodId={activePeriodId}
        selectedYear={selectedCogsYear}
        selectedMonth={selectedCogsMonth}
        isPeriodLocked={Boolean(activePeriodObj?.isLocked)}
        initialProductId={selectedProductId || undefined}
        payrollPeriodIdsByYearMonth={payrollPeriodIdsByYearMonth}
        defaultYear={defaultPeriodMonthYear.defaultYear}
        defaultMonth={defaultPeriodMonthYear.defaultMonth}
        resolveRawPrice={resolveEffectiveRawPrice}
        wipCostMap={Object.fromEntries(
          Object.entries(fullCalculatedCOGSMap).map(([pid, v]) => [pid, (v as { totalCOGSPrice: number }).totalCOGSPrice])
        )}
        wipMaterialCostMap={Object.fromEntries(
          Object.entries(fullCalculatedCOGSMap).map(([pid, v]) => [pid, (v as { materialCost: number }).materialCost])
        )}
        estimatedPoolByProductId={Object.fromEntries(
          Object.entries(fullCalculatedCOGSMap).map(([pid, v]) => {
            const entry = v as { sharedLabor: number; overheadCost: number };
            return [pid, { sharedLabor: entry.sharedLabor, overheadCost: entry.overheadCost }];
          })
        )}
        onQuickEditItem={openInlineItemEditor}
        onSavedToBatch={(prodId, formulaId) => {
          setSelectedProductId(prodId);
          setSelectedFormulaId(formulaId);
          setFormulaWorkspaceTab('batch');
          window.setTimeout(() => {
            setBatchFeedback({
              type: 'info',
              text: 'اطلاعات ورود سریع کارگاهی به جدول بچ منتقل شد. پس از بررسی، دکمه «انتقال به فرمول فعال» را بزنید تا به فرمول محصول منتقل و بچ ذخیره شود.',
            });
          }, 0);
        }}
        onUpdateDb={onUpdateDb}
      />

    </div>
  );
}
