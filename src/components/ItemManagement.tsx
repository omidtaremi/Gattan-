/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useRef, useCallback } from 'react';
import { 
  AppDatabase, Item, ItemCategory, Supplier, PurchaseInvoice, 
  StockCountAudit, StockCount, StockCountUnitMode, PurchaseInvoiceItem, UnitOfMeasurement 
} from '../types';
import { 
  toPersianDigits, toEnglishDigits, formatWithCommas, parseNumber, downloadCSV, printElement, getTodayJalali, matchPersianString,
  getMaterialFormulaKey, doesIngredientMatchMaterial
} from '../utils/persianUtils';
import { decodeFileBuffer, parseCSVText } from '../utils/csvUtils';
import { 
  Plus, Search, Edit2, Edit3, Trash2, CheckCircle, XCircle, FileSpreadsheet, 
  Printer, ArrowRight, Save, Calendar, FileText, Check, AlertTriangle, RefreshCw, Download, Upload,
  Ruler, Scale, Folder, Layers, Tag, ChevronDown, ChevronUp, Eye, Filter, Settings, X, Package, 
  SlidersHorizontal, ArrowUpDown, Sparkles, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight,
  ScanLine, Building2, CheckSquare, Box, History
} from 'lucide-react';
import SearchableSelect from './SearchableSelect';
import ShamsiDatePicker from './ShamsiDatePicker';
import { generateCode128SvgString, generateNextSystemBarcode } from '../utils/barcodeSvg';
import {
  allocateNextDocNumber,
  buildNextDocNumberSync,
  loadDocNumberingConfigsCached,
  previewNextDocNumber,
} from '../services/documentNumberingClient';
import { nextSimpleId, createSimpleIdGenerator } from '../utils/simpleId';
import { isSepidarTaggedRecord } from '../shared/treasuryReceipt';
import {
  checkItemCategoryUsage,
  checkItemUsage,
  checkUnitUsage,
  checkWarehouseUsage,
} from '../utils/entityUsageGuard';
import {
  ModuleHeader,
  ModulePrimaryTabs,
  ErpButton,
  ERP_BUTTON_LABELS,
  KpiStrip,
  UnifiedToolbar,
  UnifiedFilterBar,
  UNIFIED_FILTER_SELECT_CLASS,
  UNIFIED_FILTER_LABEL_CLASS,
} from './ui/UnifiedErpUi';
import {
  exportRowsToExcel,
  downloadTemplateExcel,
  readSpreadsheetRows,
  pickRowField,
} from '../utils/tableIoUtils';
import CopyFromPeriodModal from './ui/CopyFromPeriodModal';
import { CopySectionKey } from '../utils/periodCopyEngine';
import { useErpFeedback } from './ui/ToastContext';
import { ItemExtendedSpecsFields } from './ItemExtendedSpecsFields';
import { PurchasePriceHistorySection } from './saman/PurchasePriceHistorySection';
import { PurchaseInvoiceWorkspace } from './erp/PurchaseInvoiceWorkspace';
import { InventoryWasteCogsPanel } from './accounting/InventoryWasteCogsPanel';
import { ItemHierarchyAndConversionPanel } from './erp/ItemHierarchyAndConversionPanel';
import { hasSubItems } from '../shared/itemHierarchy';
import { postUnitStockCountApi } from '../services/erpSuiteService';
import {
  GENERAL_WAREHOUSE_CODE,
  ensureGeneralWarehouseInList,
  isGeneralWarehouse,
} from '../shared/erpSuite';
import {
  DEFAULT_PACKAGE_TYPES,
  DEFAULT_PURCHASE_UNITS,
  calculateAutoRecipeConsumptionFactor,
  calculateItemPackageTotalWeight,
  calculateStockCountQuantity,
  countItemExtendedSpecs,
  formatShelfLifeLabel,
  formatStockCountUnitModeLabel,
  getAllergenLabel,
  isCountableUnit,
  isPackageTypeDef,
  isPrimaryUnitDef,
  isPurchaseUnitDef,
  isWeightKgUnit,
  parseAllergensFromExcel,
  parseRecipeUnitFromExcel,
  parseShelfLifeFromExcel,
  parseStockCountUnitModeFromExcel,
  parseStorageTypeFromExcel,
  resolveItemPackWeight,
} from '../shared/itemSpecs';

// Utility to round numbers to at most 2 decimal places
export function roundTo2Decimals(val: number | undefined | null): number {
  if (val === undefined || val === null || isNaN(val)) return 0;
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

// Intelligent item code generator aligned with central Unique Document Numbering settings
export function generateNextItemCode(existingItems: Item[], periodId?: string): string {
  const resolvedPeriodId = periodId || existingItems[0]?.periodId || 'default';
  return buildNextDocNumberSync(
    'item_catalog',
    resolvedPeriodId,
    (existingItems || []).map((i) => i.code)
  );
}

// Reusable Persian Pagination Bar Component
interface PaginationControlProps {
  currentPage: number;
  totalItems: number;
  pageSize: number | 'all';
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number | 'all') => void;
  pageSizeOptions?: number[];
  itemName?: string;
}

function PaginationControl({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [25, 50, 100, 200, 500],
  itemName = 'مورد'
}: PaginationControlProps) {
  if (totalItems === 0) return null;

  const isAll = pageSize === 'all';
  const numericPageSize = isAll ? totalItems : pageSize;
  const totalPages = isAll ? 1 : Math.max(1, Math.ceil(totalItems / numericPageSize));
  const safeCurrentPage = Math.min(Math.max(1, currentPage), totalPages);

  const startRecord = isAll ? 1 : (safeCurrentPage - 1) * numericPageSize + 1;
  const endRecord = isAll ? totalItems : Math.min(safeCurrentPage * numericPageSize, totalItems);

  // Generate visible page numbers
  const getPageNumbers = () => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const pages: (number | string)[] = [];
    if (safeCurrentPage <= 4) {
      pages.push(1, 2, 3, 4, 5, '...', totalPages);
    } else if (safeCurrentPage >= totalPages - 3) {
      pages.push(1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages);
    } else {
      pages.push(1, '...', safeCurrentPage - 1, safeCurrentPage, safeCurrentPage + 1, '...', totalPages);
    }
    return pages;
  };

  return (
    <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 bg-zinc-950/90 border-t border-zinc-850 rounded-b-2xl text-xs text-zinc-400">
      {/* Right side: item counts & page size selector */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 font-bold text-zinc-300">
          <span>نمایش</span>
          <span className="font-mono text-rose-400 font-bold">{toPersianDigits(startRecord)}</span>
          <span>تا</span>
          <span className="font-mono text-rose-400 font-bold">{toPersianDigits(endRecord)}</span>
          <span>از مجموع</span>
          <span className="font-mono text-zinc-100 font-extrabold">{toPersianDigits(totalItems)}</span>
          <span>{itemName}</span>
        </div>

        <div className="flex items-center gap-1.5 text-zinc-400">
          <span className="text-[11px] font-bold">تعداد در صفحه:</span>
          <select
            className="px-2.5 py-1 text-xs bg-zinc-900 border border-zinc-800 rounded-lg text-rose-350 focus:outline-none focus:border-rose-500 cursor-pointer font-bold font-mono"
            value={isAll ? 'all' : pageSize}
            onChange={(e) => {
              const val = e.target.value === 'all' ? 'all' : parseInt(e.target.value, 10);
              onPageSizeChange(val);
              onPageChange(1);
            }}
          >
            {pageSizeOptions.map(opt => (
              <option key={opt} value={opt}>
                {toPersianDigits(opt)} {opt === 100 ? '(پیش‌فرض)' : ''}
              </option>
            ))}
            <option value="all">همه موارد</option>
          </select>
        </div>
      </div>

      {/* Left side: Page Navigation */}
      {!isAll && totalPages > 1 && (
        <div className="flex items-center gap-1">
          {/* First page */}
          <button
            type="button"
            onClick={() => onPageChange(1)}
            disabled={safeCurrentPage === 1}
            className="p-1 px-1.5 rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-white hover:bg-zinc-800 disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer"
            title="صفحه اول"
          >
            <ChevronsRight className="h-3.5 w-3.5" />
          </button>

          {/* Prev page */}
          <button
            type="button"
            onClick={() => onPageChange(safeCurrentPage - 1)}
            disabled={safeCurrentPage === 1}
            className="p-1 px-2 rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-white hover:bg-zinc-800 disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer flex items-center gap-1"
            title="صفحه قبلی"
          >
            <ChevronRight className="h-3.5 w-3.5" />
            <span className="text-[11px] hidden sm:inline">قبلی</span>
          </button>

          {/* Page numbers */}
          <div className="flex items-center gap-1">
            {getPageNumbers().map((p, idx) => {
              if (p === '...') {
                return (
                  <span key={`dots-${idx}`} className="px-1 text-zinc-600 font-mono">...</span>
                );
              }
              const pageNum = p as number;
              const isActive = pageNum === safeCurrentPage;
              return (
                <button
                  key={pageNum}
                  type="button"
                  onClick={() => onPageChange(pageNum)}
                  className={`w-7 h-7 rounded-lg text-xs font-bold font-mono transition-all cursor-pointer flex items-center justify-center ${
                    isActive
                      ? 'bg-rose-600 text-white shadow-xs'
                      : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800 border border-zinc-800 hover:text-white'
                  }`}
                >
                  {toPersianDigits(pageNum)}
                </button>
              );
            })}
          </div>

          {/* Next page */}
          <button
            type="button"
            onClick={() => onPageChange(safeCurrentPage + 1)}
            disabled={safeCurrentPage === totalPages}
            className="p-1 px-2 rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-white hover:bg-zinc-800 disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer flex items-center gap-1"
            title="صفحه بعدی"
          >
            <span className="text-[11px] hidden sm:inline">بعدی</span>
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>

          {/* Last page */}
          <button
            type="button"
            onClick={() => onPageChange(totalPages)}
            disabled={safeCurrentPage === totalPages}
            className="p-1 px-1.5 rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-white hover:bg-zinc-800 disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer"
            title="صفحه آخر"
          >
            <ChevronsLeft className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

interface ItemManagementProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  activeBranchId?: string;
}

export default function ItemManagement({ db, onUpdateDb, activePeriodId, activeBranchId }: ItemManagementProps) {
  const { toast } = useErpFeedback();
  // Navigation tabs under Item Management
  const [activeTab, setActiveTab] = useState<'items' | 'sub_items' | 'categories' | 'units' | 'purchases' | 'kardex_ops' | 'inventory' | 'warehouses'>('items');
  const [showLegacyPurchases, setShowLegacyPurchases] = useState(false);
  const [officialPurchaseStats, setOfficialPurchaseStats] = useState<{ count: number; totalRial: number } | null>(null);
  const erpWarehouses = useMemo(
    () =>
      db.warehouses && db.warehouses.length > 0
        ? db.warehouses.map((w) => ({ id: w.id, name: w.name }))
        : [
            { id: 'wh_raw', name: 'انبار مواد اولیه' },
            { id: 'wh_finished', name: 'انبار محصول نهایی' },
            { id: 'wh_pos', name: 'انبار فروش / فروشگاه' },
          ],
    [db.warehouses]
  );
  const [officialCountWarehouseId, setOfficialCountWarehouseId] = useState<string>(
    db.warehouses?.[0]?.id || 'wh_raw'
  );
  const [officialCountPostToGl, setOfficialCountPostToGl] = useState<boolean>(true);
  const [officialCountBusy, setOfficialCountBusy] = useState<boolean>(false);
  const [officialCountReport, setOfficialCountReport] = useState<{
    total: number;
    adjusted: number;
    unchanged: number;
    failed: number;
    errors: string[];
  } | null>(null);
  const [copySection, setCopySection] = useState<CopySectionKey | null>(null);

  // Custom confirmation modal state
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);

  const askConfirm = (title: string, message: string, action: () => void) => {
    setConfirmModal({
      title,
      message,
      onConfirm: action
    });
  };

  // --- Common Helper: Auto-select text on entering any textbox ---
  const justFocusedTextElRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const justFocusedTimerRef = useRef<number | null>(null);

  const isAutoSelectableTextField = (
    el: EventTarget | null
  ): el is HTMLInputElement | HTMLTextAreaElement => {
    if (!el || !(el instanceof HTMLElement)) return false;
    if (el instanceof HTMLTextAreaElement) {
      return !el.disabled;
    }
    if (el instanceof HTMLInputElement) {
      if (el.disabled) return false;
      const t = (el.type || 'text').toLowerCase();
      return ['text', 'number', 'search', 'tel', 'email', 'url', 'password'].includes(t);
    }
    return false;
  };

  const handleContainerFocusCapture = (e: React.FocusEvent<HTMLDivElement>) => {
    if (!isAutoSelectableTextField(e.target)) return;
    const el = e.target;
    justFocusedTextElRef.current = el;
    if (justFocusedTimerRef.current !== null) {
      window.clearTimeout(justFocusedTimerRef.current);
    }
    justFocusedTimerRef.current = window.setTimeout(() => {
      if (justFocusedTextElRef.current === el) {
        justFocusedTextElRef.current = null;
      }
    }, 450);
    try {
      el.select();
    } catch {
      // Ignore non-selectable input edge cases
    }
  };

  const handleContainerMouseUpCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (justFocusedTextElRef.current && e.target === justFocusedTextElRef.current) {
      const el = justFocusedTextElRef.current;
      justFocusedTextElRef.current = null;
      if (justFocusedTimerRef.current !== null) {
        window.clearTimeout(justFocusedTimerRef.current);
        justFocusedTimerRef.current = null;
      }
      e.preventDefault();
      try {
        el.select();
      } catch {
        // Ignore
      }
    }
  };

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    e.target.select();
  };

  // Filter lists scoped with activePeriodId
  const items = useMemo(() => {
    const list = db.items.filter(i => i.periodId === activePeriodId);
    const seen = new Set<string>();
    return list.filter(i => {
      const id = String(i.id || '');
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [db.items, activePeriodId]);
  const normCat = (s?: string): string =>
    String(s || '').trim().replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ');

  const categories = useMemo(() => {
    const list = db.itemCategories.filter(c => c.periodId === activePeriodId);
    const seen = new Set<string>();
    return list.filter(c => {
      const n = normCat(c.name);
      const dup = seen.has(`id:${c.id}`) || (Boolean(n) && seen.has(`name:${n}`));
      seen.add(`id:${c.id}`);
      if (n) seen.add(`name:${n}`);
      return !dup;
    });
  }, [db.itemCategories, activePeriodId]);
  const suppliers = useMemo(() => db.suppliers.filter(s => s.periodId === activePeriodId && s.isActive), [db.suppliers, activePeriodId]);
  const purchases = useMemo(() => db.purchaseInvoices.filter(p => p.periodId === activePeriodId), [db.purchaseInvoices, activePeriodId]);
  const audits = useMemo(() => db.stockCountAudits.filter(a => a.periodId === activePeriodId), [db.stockCountAudits, activePeriodId]);
  const counts = useMemo(() => {
    const list = db.stockCounts.filter(c => c.periodId === activePeriodId);
    const seen = new Set<string>();
    return list.map((c, idx) => {
      const id = String(c.id || '');
      if (!id || seen.has(id)) {
        const uniqueId = `sc-dup-${idx + 1}`;
        seen.add(uniqueId);
        return { ...c, id: uniqueId };
      }
      seen.add(id);
      return c;
    });
  }, [db.stockCounts, activePeriodId]);

  // Map category names
  const categoryMap = useMemo(() => {
    const map: Record<string, string> = {};
    categories.forEach(c => map[c.id] = c.name);
    return map;
  }, [categories]);

  // Map item details (strictly isolated to active period)
  const itemMap = useMemo(() => {
    const map: Record<string, Item> = {};
    items.forEach(i => {
      map[i.id] = i;
      if (i.accountId) {
        map[i.accountId.trim()] = i;
        map[i.accountId.trim().toLowerCase()] = i;
      }
      if (i.code) {
        map[i.code.trim()] = i;
        map[i.code.trim().toLowerCase()] = i;
      }
    });
    return map;
  }, [items]);

  // Active items mapping for selectors (only active items displayed in purchases/counts)
  const activeItemsList = useMemo(() => items.filter(i => i.isActive), [items]);


  // ==========================================
  // TAB 1: DEFINING ITEMS (تعریف کالا)
  // ==========================================
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [itemCategoryFilter, setItemCategoryFilter] = useState<string>('all');
  const [itemWarehouseFilter, setItemWarehouseFilter] = useState<string>('all');
  const [itemViewGroupMode, setItemViewGroupMode] = useState<'flat' | 'grouped' | 'warehouse'>('flat');
  const [catalogPageSize, setCatalogPageSize] = useState<number | 'all'>(100);
  const [catalogPage, setCatalogPage] = useState<number>(1);

  // Bulk Edit States for Selected Items
  const [bulkEditWarehouse, setBulkEditWarehouse] = useState<string>('__keep__');
  const [bulkEditCategoryId, setBulkEditCategoryId] = useState<string>('__keep__');
  const [bulkEditUnit, setBulkEditUnit] = useState<string>('__keep__');
  const [bulkEditFeedback, setBulkEditFeedback] = useState<string>('');

  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [isItemFormOpen, setIsItemFormOpen] = useState<boolean>(false);
  const [isPurchaseFormOpen, setIsPurchaseFormOpen] = useState<boolean>(false);
  const [itemBarcodeScanValue, setItemBarcodeScanValue] = useState<string>('');
  const [itemBarcodeScanFeedback, setItemBarcodeScanFeedback] = useState<{ type: 'warning'; text: string } | null>(null);
  const itemBarcodeScanInputRef = React.useRef<HTMLInputElement>(null);
  const itemNameInputRef = React.useRef<HTMLInputElement>(null);
  const itemBarcodeScanDebounceRef = React.useRef<number | null>(null);
  const [showExtendedSpecsInForm, setShowExtendedSpecsInForm] = useState(false);
  const [specsModalItem, setSpecsModalItem] = useState<Item | null>(null);
  const [specsModalDraft, setSpecsModalDraft] = useState<Partial<Item>>({});
  const [priceHistoryModalItem, setPriceHistoryModalItem] = useState<Item | null>(null);
  const [newItem, setNewItem] = useState<Partial<Item>>({
    code: '',
    accountId: '',
    name: '',
    categoryId: categories[0]?.id || '',
    unit: 'کیلوگرم' as any,
    purchaseUnit: '',
    purchaseConversionFactor: 1,
    barcode: '',
    systemBarcode: '',
    packageType: 'کارتن',
    qtyPerPackage: 1,
    weightPerPackage: 1,
    packWeight: 1,
    reorderThreshold: 10,
    price: 0,
    isActive: true,
    warehouse: '',
    brandName: '',
    containerWeightGrams: 0,
    storageType: '',
    shelfLifePreset: '',
    shelfLifeCustomDays: undefined,
    isAllergenic: false,
    allergens: [],
    technicalSpecs: '',
    usableInRecipe: true,
    standardWastePercent: 0,
    recipeConsumptionUnit: undefined,
    recipeConsumptionFactor: 1,
    vatStatus: 'exempt',
    vatSpecialRatePercent: undefined
  });

  const focusItemBarcodeScannerInput = React.useCallback(() => {
    window.setTimeout(() => {
      if (itemBarcodeScanInputRef.current) {
        itemBarcodeScanInputRef.current.focus();
        itemBarcodeScanInputRef.current.select();
      }
    }, 80);
  }, []);

  React.useEffect(() => {
    if (activeTab === 'items' && isItemFormOpen) {
      focusItemBarcodeScannerInput();
    }
    return () => {
      if (itemBarcodeScanDebounceRef.current) {
        window.clearTimeout(itemBarcodeScanDebounceRef.current);
        itemBarcodeScanDebounceRef.current = null;
      }
    };
  }, [activeTab, isItemFormOpen, focusItemBarcodeScannerInput]);

  const openScannedItemForEdit = (matched: Item) => {
    if (itemBarcodeScanDebounceRef.current) {
      window.clearTimeout(itemBarcodeScanDebounceRef.current);
      itemBarcodeScanDebounceRef.current = null;
    }
    setEditingItem(matched);
    setIsItemFormOpen(true);
    setItemBarcodeScanValue('');
    setItemBarcodeScanFeedback(null);
    window.setTimeout(() => {
      if (itemNameInputRef.current) {
        itemNameInputRef.current.focus();
        itemNameInputRef.current.select();
      }
    }, 90);
  };

  const handleItemBarcodeScanSubmit = (rawOverride?: string) => {
    if (itemBarcodeScanDebounceRef.current) {
      window.clearTimeout(itemBarcodeScanDebounceRef.current);
      itemBarcodeScanDebounceRef.current = null;
    }
    const raw = rawOverride !== undefined ? rawOverride : itemBarcodeScanValue;
    const normalized = toEnglishDigits(raw || '').trim();
    if (!normalized) {
      focusItemBarcodeScannerInput();
      return;
    }

    const lower = normalized.toLowerCase();
    let matched =
      items.find(i => toEnglishDigits(i.systemBarcode || '').trim().toLowerCase() === lower) ||
      items.find(i => toEnglishDigits(i.barcode || '').trim().toLowerCase() === lower) ||
      items.find(i => toEnglishDigits(i.code || '').trim().toLowerCase() === lower);

    if (!matched) {
      const partials = items.filter(i =>
        toEnglishDigits(i.systemBarcode || '').trim().toLowerCase().includes(lower) ||
        toEnglishDigits(i.barcode || '').trim().toLowerCase().includes(lower)
      );
      if (partials.length === 1) {
        matched = partials[0];
      }
    }

    if (matched) {
      openScannedItemForEdit(matched);
    } else {
      setEditingItem(null);
      setNewItem({
        code: generateNextItemCode(items),
        accountId: '',
        name: '',
        categoryId: categories[0]?.id || '',
        unit: 'کیلویی',
        purchaseUnit: '',
        purchaseConversionFactor: 1,
        barcode: normalized,
        systemBarcode: '',
        packageType: 'کارتن',
        qtyPerPackage: 1,
        weightPerPackage: 1,
        packWeight: 1,
        reorderThreshold: 10,
        price: 0,
        isActive: true,
        warehouse: '',
        brandName: '',
        containerWeightGrams: 0,
        storageType: '',
        shelfLifePreset: '',
        shelfLifeCustomDays: undefined,
        isAllergenic: false,
        allergens: [],
        technicalSpecs: '',
        usableInRecipe: true,
        standardWastePercent: 0,
        recipeConsumptionUnit: undefined,
        recipeConsumptionFactor: 1
      });
      setItemBarcodeScanValue('');
      setItemBarcodeScanFeedback({
        type: 'warning',
        text: `کالایی با بارکد «${toPersianDigits(normalized)}» یافت نشد — فرم در حالت تعریف کالای جدید آماده و بارکد ثبت شد.`
      });
      window.setTimeout(() => {
        if (itemNameInputRef.current) {
          itemNameInputRef.current.focus();
          itemNameInputRef.current.select();
        }
      }, 90);
    }
  };

  const handleItemBarcodeInputChange = (rawVal: string) => {
    setItemBarcodeScanValue(rawVal);
    if (itemBarcodeScanFeedback) setItemBarcodeScanFeedback(null);

    if (itemBarcodeScanDebounceRef.current) {
      window.clearTimeout(itemBarcodeScanDebounceRef.current);
      itemBarcodeScanDebounceRef.current = null;
    }

    const normalized = toEnglishDigits(rawVal || '').trim();
    if (!normalized) return;

    const lower = normalized.toLowerCase();
    const exactBarcodeMatch =
      items.find(i => toEnglishDigits(i.systemBarcode || '').trim().toLowerCase() === lower) ||
      items.find(i => toEnglishDigits(i.barcode || '').trim().toLowerCase() === lower);

    if (exactBarcodeMatch) {
      const hasLongerPrefixCollision = items.some(i => {
        if (i.id === exactBarcodeMatch.id) return false;
        const sys = toEnglishDigits(i.systemBarcode || '').trim().toLowerCase();
        const bar = toEnglishDigits(i.barcode || '').trim().toLowerCase();
        return (sys.length > lower.length && sys.startsWith(lower)) || (bar.length > lower.length && bar.startsWith(lower));
      });
      if (!hasLongerPrefixCollision) {
        openScannedItemForEdit(exactBarcodeMatch);
        return;
      }
    }

    itemBarcodeScanDebounceRef.current = window.setTimeout(() => {
      handleItemBarcodeScanSubmit(rawVal);
    }, 450);
  };

  // Keep newItem.categoryId synced when categories or activePeriodId change
  React.useEffect(() => {
    if (!editingItem) {
      setNewItem(prev => {
        const isValid = Boolean(prev.categoryId) && categories.some(c => c.id === prev.categoryId);
        if (isValid) return prev;
        return { ...prev, categoryId: categories[0]?.id || '' };
      });
    }
  }, [categories, activePeriodId, editingItem]);

  // Auto-fill suggested code when adding a new item if code is not set
  React.useEffect(() => {
    void loadDocNumberingConfigsCached(activePeriodId);
  }, [activePeriodId]);

  React.useEffect(() => {
    if (!editingItem && (!newItem.code || newItem.code.trim() === '')) {
      const suggested = generateNextItemCode(items, activePeriodId);
      setNewItem(prev => ({ ...prev, code: suggested }));
      void previewNextDocNumber('item_catalog', activePeriodId, items.map(i => i.code)).then((previewCode) => {
        setNewItem(prev => (!prev.code || prev.code === suggested ? { ...prev, code: previewCode } : prev));
      });
    }
  }, [items, editingItem, activePeriodId]);

  // Real-time check for duplicate item code
  const activeItemCode = (editingItem ? editingItem.code : newItem.code) || '';
  const isCurrentCodeDuplicate = useMemo(() => {
    const trimmed = activeItemCode.trim().toLowerCase();
    if (!trimmed) return false;
    return items.some(i => 
      (!editingItem || i.id !== editingItem.id) && 
      (i.code || '').trim().toLowerCase() === trimmed
    );
  }, [activeItemCode, items, editingItem]);

  // Reset pagination page on search or category/warehouse filter change
  React.useEffect(() => {
    setCatalogPage(1);
  }, [itemSearch, itemCategoryFilter, itemWarehouseFilter]);

  // Units of Measurement list state (strictly isolated by activePeriodId, separated into primary, purchase & package types)
  const unitsOfMeasurementList = useMemo(() => {
    return (db.unitsOfMeasurement || []).filter(u => u.periodId === activePeriodId);
  }, [db.unitsOfMeasurement, activePeriodId]);

  const primaryUnitsList = useMemo(() => {
    return unitsOfMeasurementList.filter(isPrimaryUnitDef);
  }, [unitsOfMeasurementList]);

  const purchaseUnitsList = useMemo(() => {
    return unitsOfMeasurementList.filter(u => isPurchaseUnitDef(u) || isPackageTypeDef(u));
  }, [unitsOfMeasurementList]);

  const effectivePackageTypeOptions = useMemo(() => {
    const names = purchaseUnitsList.map(p => p.name).filter(Boolean);
    if (names.length > 0) return Array.from(new Set(names));
    return ['کارتن', 'گونی', 'سطل', 'حلب'];
  }, [purchaseUnitsList]);

  const [unitSubTab, setUnitSubTab] = useState<'primary' | 'purchase'>('primary');
  const [unitSearch, setUnitSearch] = useState('');
  const [editingUnit, setEditingUnit] = useState<UnitOfMeasurement | null>(null);
  const [newUnit, setNewUnit] = useState<{ name: string; symbol: string; description: string }>({
    name: '',
    symbol: '',
    description: ''
  });

  const activeUnitsList =
    unitSubTab === 'purchase'
      ? purchaseUnitsList
      : primaryUnitsList;

  const searchedUnits = useMemo(() => {
    if (!unitSearch) return activeUnitsList;
    return activeUnitsList.filter(u =>
      matchPersianString(u.name, unitSearch) ||
      (u.symbol && matchPersianString(u.symbol, unitSearch)) ||
      (u.description && matchPersianString(u.description, unitSearch))
    );
  }, [activeUnitsList, unitSearch]);

  const getUnitTypeLabel = (t?: 'primary' | 'purchase' | 'package') =>
    t === 'purchase' || t === 'package' ? 'واحد خرید کالا' : 'واحد سنجش اصلی';

  const handleAddOrUpdateUnit = (e: React.FormEvent) => {
    e.preventDefault();
    const activeLabel = getUnitTypeLabel(unitSubTab);
    const rawName = (editingUnit ? editingUnit.name : newUnit.name).trim();
    if (!rawName) {
      toast(`لطفاً عنوان ${activeLabel} را وارد کنید.`, 'error');
      return;
    }

    const duplicate = activeUnitsList.some(
      u => (!editingUnit || u.id !== editingUnit.id) && u.name.trim().toLowerCase() === rawName.toLowerCase()
    );
    if (duplicate) {
      toast(`${activeLabel} «${rawName}» قبلاً در این دوره ثبت شده است.`, 'error');
      return;
    }

    const allUnits = db.unitsOfMeasurement || [];
    let updatedUnits = [...allUnits];
    if (editingUnit) {
      updatedUnits = updatedUnits.map(u =>
        u.id === editingUnit.id
          ? {
              ...editingUnit,
              periodId: activePeriodId,
              name: rawName,
              unitType: unitSubTab,
            }
          : u
      );
      setEditingUnit(null);
    } else {
      const idPrefix = unitSubTab === 'purchase' ? 'punit' : 'unit';
      const defaultDesc =
        unitSubTab === 'purchase'
          ? 'واحد خرید و بسته‌بندی تحویلی کالا'
          : 'واحد سنجش اصلی انبار';
      const newObj: UnitOfMeasurement = {
        id: nextSimpleId(allUnits, idPrefix),
        periodId: activePeriodId,
        name: rawName,
        symbol: newUnit.symbol.trim() || (unitSubTab === 'purchase' ? 'pkg' : 'واحد'),
        description: newUnit.description.trim() || defaultDesc,
        isActive: true,
        unitType: unitSubTab,
      };
      updatedUnits.push(newObj);
      setNewUnit({ name: '', symbol: '', description: '' });
    }

    onUpdateDb({ ...db, unitsOfMeasurement: updatedUnits });
    setIsUnitFormOpen(false);
    toast(`اطلاعات ${activeLabel} با موفقیت ذخیره شد.`, 'success');
  };

  const handleDeleteUnit = (unitId: string) => {
    const targetUnit = unitsOfMeasurementList.find(u => u.id === unitId);
    if (!targetUnit) return;
    const usage = checkUnitUsage(db, targetUnit.name, activePeriodId);
    if (usage.inUse) {
      toast(usage.message, 'error');
      return;
    }
    const label = getUnitTypeLabel(targetUnit.unitType);
    askConfirm(
      `حذف ${label}`,
      `آیا از حذف ${label} "${targetUnit.name}" اطمینان دارید؟`,
      () => {
        const updated = (db.unitsOfMeasurement || []).filter(u => u.id !== unitId);
        onUpdateDb({ ...db, unitsOfMeasurement: updated });
        toast(`${label} با موفقیت حذف شد.`, 'info');
      }
    );
  };

  const handleResetDefaultUnits = () => {
    const isPurchase = unitSubTab === 'purchase';
    const confirmTitle = isPurchase
      ? 'ایجاد واحدهای خرید استاندارد در این دوره'
      : 'ایجاد واحدهای سنجش استاندارد در این دوره';
    const confirmMessage = isPurchase
      ? 'آیا مایل به بازنشانی واحدهای خرید کالا (کارتن، گونی، سطل، حلب، جعبه، بطری و...) در این دوره هستید؟ سایر بخش‌ها بدون تغییر می‌مانند.'
      : 'آیا مایل به بازنشانی واحدهای سنجش اصلی این دوره به حالت استاندارد هستید؟ سایر بخش‌ها بدون تغییر می‌مانند.';

    askConfirm(confirmTitle, confirmMessage, () => {
      const preserved = (db.unitsOfMeasurement || []).filter(u => {
        if (u.periodId !== activePeriodId) return true;
        if (isPurchase) return !(isPurchaseUnitDef(u) || isPackageTypeDef(u));
        return !isPrimaryUnitDef(u);
      });
      const idPrefix = isPurchase ? 'punit' : 'unit';
      const genUnitId = createSimpleIdGenerator(preserved, idPrefix);
      const mergedPurchaseDefaults = [
        ...DEFAULT_PACKAGE_TYPES,
        ...DEFAULT_PURCHASE_UNITS.filter(
          pu => !DEFAULT_PACKAGE_TYPES.some(pt => pt.name === pu.name)
        ),
      ];
      const defaults: UnitOfMeasurement[] = isPurchase
        ? mergedPurchaseDefaults.map(u => ({
            id: genUnitId(),
            periodId: activePeriodId,
            name: u.name,
            symbol: u.symbol,
            description: u.description,
            isActive: true,
            unitType: 'purchase',
          }))
        : [
            { id: genUnitId(), periodId: activePeriodId, name: 'کیلوگرم', symbol: 'kg', description: 'واحد سنجش وزنی اصلی انبار', isActive: true, unitType: 'primary' },
            { id: genUnitId(), periodId: activePeriodId, name: 'عدد', symbol: 'pcs', description: 'واحد شمارش عددی محصولات و کالاها', isActive: true, unitType: 'primary' },
            { id: genUnitId(), periodId: activePeriodId, name: 'لیتر', symbol: 'L', description: 'واحد سنجش حجم مایعات روغن و اسانس', isActive: true, unitType: 'primary' },
            { id: genUnitId(), periodId: activePeriodId, name: 'بسته', symbol: 'pack', description: 'بسته‌بندی‌های چندتایی و پک', isActive: true, unitType: 'primary' },
            { id: genUnitId(), periodId: activePeriodId, name: 'گرم', symbol: 'g', description: 'واحد مصرفی جزئی فرمولاسیون تولید', isActive: true, unitType: 'primary' },
            { id: genUnitId(), periodId: activePeriodId, name: 'متر', symbol: 'm', description: 'طول نایلون و لفاف', isActive: true, unitType: 'primary' },
          ];
      onUpdateDb({ ...db, unitsOfMeasurement: [...preserved, ...defaults] });
      toast(
        isPurchase
          ? 'واحدهای خرید استاندارد کالا در این دوره ثبت شدند.'
          : 'واحدهای سنجش اصلی استاندارد در این دوره ثبت شدند.',
        'success'
      );
    });
  };

  const handleBatchDeleteItems = () => {
    if (selectedItemIds.length === 0) {
      alert('لطفاً ابتدا حداقل یک کالا را برای حذف انتخاب کنید.');
      return;
    }
    askConfirm(
      'حذف گروهی کالاها',
      `آیا از حذف گروهی ${toPersianDigits(selectedItemIds.length)} کالا اطمینان دارید؟ تمامی سوابق خرید و فروش پیشین پابرجا می‌مانند اما نام این کالاها از فرآیندهای آتی کسر می‌گردد.`,
      () => {
        onUpdateDb({
          ...db,
          items: db.items.filter(i => !selectedItemIds.includes(i.id))
        });
        setSelectedItemIds([]);
        alert('کالاهای انتخاب شده با موفقیت حذف شدند.');
      }
    );
  };

  const itemsMissingSystemBarcodeCount = useMemo(() => {
    return items.filter(i => !(i.systemBarcode || '').trim()).length;
  }, [items]);

  const itemWarehouseOptions = useMemo(() => {
    const names = new Set<string>();
    (db.warehouses || [])
      .filter(w => w.periodId === activePeriodId)
      .forEach(w => {
        if (w.name?.trim()) names.add(w.name.trim());
      });
    items.forEach(i => {
      if (i.warehouse?.trim()) names.add(i.warehouse.trim());
    });
    return Array.from(names);
  }, [db.warehouses, activePeriodId, items]);

  const handleAssignMissingSystemBarcodes = () => {
    if (itemsMissingSystemBarcodeCount === 0) {
      setBulkEditFeedback('تمامی کالاهای این دوره دارای بارکد شناسه سیستمی هستند.');
      setTimeout(() => setBulkEditFeedback(''), 3500);
      return;
    }

    const newlyAssigned = new Set<string>();
    let assignedCount = 0;

    const updatedItems = db.items.map(item => {
      if (item.periodId !== activePeriodId) return item;
      if ((item.systemBarcode || '').trim()) return item;
      const nextCode = generateNextSystemBarcode(db.items, newlyAssigned);
      newlyAssigned.add(nextCode);
      assignedCount += 1;
      return {
        ...item,
        systemBarcode: nextCode
      };
    });

    if (assignedCount > 0) {
      onUpdateDb({ ...db, items: updatedItems });
      setBulkEditFeedback(`بارکد شناسه سیستمی یکتا با موفقیت برای ${toPersianDigits(assignedCount)} کالا تخصیص داده شد.`);
      setTimeout(() => setBulkEditFeedback(''), 5000);
    }
  };

  const handleApplyBulkEditItems = () => {
    if (selectedItemIds.length === 0) return;
    if (bulkEditWarehouse === '__keep__' && bulkEditCategoryId === '__keep__' && bulkEditUnit === '__keep__') {
      setBulkEditFeedback('لطفاً حداقل یکی از فیلدهای انبار، دسته‌بندی یا واحد سنجش را جهت اعمال تغییر دسته‌ای انتخاب کنید.');
      setTimeout(() => setBulkEditFeedback(''), 4000);
      return;
    }

    const selectedSet = new Set(selectedItemIds);
    const updatedItems = db.items.map(item => {
      if (!selectedSet.has(item.id)) return item;
      const next: Item = { ...item };
      if (bulkEditWarehouse !== '__keep__') {
        next.warehouse = bulkEditWarehouse === '__clear__' ? '' : bulkEditWarehouse;
      }
      if (bulkEditCategoryId !== '__keep__') {
        next.categoryId = bulkEditCategoryId;
      }
      if (bulkEditUnit !== '__keep__') {
        next.unit = bulkEditUnit as any;
      }
      return next;
    });

    onUpdateDb({ ...db, items: updatedItems });
    const count = selectedItemIds.length;
    setBulkEditWarehouse('__keep__');
    setBulkEditCategoryId('__keep__');
    setBulkEditUnit('__keep__');
    setSelectedItemIds([]);
    setBulkEditFeedback(`تغییرات دسته‌ای با موفقیت بر روی ${toPersianDigits(count)} کالا اعمال گردید.`);
    setTimeout(() => setBulkEditFeedback(''), 5000);
  };

  const searchedItems = useMemo(() => {
    let list = items;
    if (itemCategoryFilter && itemCategoryFilter !== 'all') {
      list = list.filter(i => i.categoryId === itemCategoryFilter);
    }
    if (itemWarehouseFilter && itemWarehouseFilter !== 'all') {
      if (itemWarehouseFilter === 'none') {
        list = list.filter(i => !(i.warehouse || '').trim());
      } else {
        list = list.filter(i => (i.warehouse || '').trim() === itemWarehouseFilter);
      }
    }
    if (itemSearch) {
      list = list.filter(i =>
        matchPersianString(i.name, itemSearch) ||
        matchPersianString(i.accountId, itemSearch) ||
        matchPersianString(i.code, itemSearch) ||
        matchPersianString(i.barcode, itemSearch) ||
        matchPersianString(i.systemBarcode || '', itemSearch) ||
        matchPersianString(i.warehouse || '', itemSearch) ||
        matchPersianString(i.brandName || '', itemSearch) ||
        matchPersianString(i.purchaseUnit || '', itemSearch)
      );
    }
    return list;
  }, [items, itemSearch, itemCategoryFilter, itemWarehouseFilter]);

  // Paginated items for catalog table
  const paginatedSearchedItems = useMemo(() => {
    if (catalogPageSize === 'all') return searchedItems;
    const start = (catalogPage - 1) * catalogPageSize;
    return searchedItems.slice(start, start + catalogPageSize);
  }, [searchedItems, catalogPage, catalogPageSize]);

  const handleCreateOrUpdateItem = async (e: React.FormEvent) => {
    e.preventDefault();
    const isEdit = !!editingItem;
    const stableId = isEdit 
      ? editingItem.id 
      : nextSimpleId(db.items, 'item');
    const rawCatId = isEdit ? editingItem!.categoryId : newItem.categoryId;
    const hasValidCat = Boolean(rawCatId) && categories.some(c => c.id === rawCatId);
    if (isEdit && categories.length > 0 && !hasValidCat) {
      alert('لطفاً دسته‌بندی کالا را از فهرست انتخاب نمایید.');
      return;
    }
    const resolvedCategoryId = hasValidCat ? String(rawCatId) : (categories[0]?.id || '');
    const rawSystemBarcode = toEnglishDigits((isEdit ? editingItem!.systemBarcode : newItem.systemBarcode) || '').trim();
    const rawTarget = isEdit ? editingItem! : newItem;
    const cleanContainerWeight = Math.max(0, Number(rawTarget.containerWeightGrams || 0));
    const cleanWaste = Math.min(95, Math.max(0, Number(rawTarget.standardWastePercent || 0)));
    const cleanIsAllergenic = Boolean(rawTarget.isAllergenic);
    const cleanShelfPreset = rawTarget.shelfLifePreset || '';
    const cleanRecipeFactor =
      rawTarget.recipeConsumptionFactor !== undefined &&
      Number(rawTarget.recipeConsumptionFactor) > 0
        ? Number(rawTarget.recipeConsumptionFactor)
        : rawTarget.recipeConsumptionUnit
        ? calculateAutoRecipeConsumptionFactor(String(rawTarget.unit || ''), rawTarget.recipeConsumptionUnit)
        : 1;

    const cleanPackWeight =
      rawTarget.packWeight !== undefined && Number(rawTarget.packWeight) > 0
        ? Number(rawTarget.packWeight)
        : 1;

    const normalizedExtendedFields: Partial<Item> = {
      purchaseUnit: undefined,
      purchaseConversionFactor: undefined,
      packWeight: cleanPackWeight,
      brandName: String(rawTarget.brandName || '').trim() || undefined,
      containerWeightGrams: cleanContainerWeight,
      storageType: rawTarget.storageType || '',
      shelfLifePreset: cleanShelfPreset,
      shelfLifeCustomDays:
        cleanShelfPreset === 'custom' && Number(rawTarget.shelfLifeCustomDays || 0) > 0
          ? Math.round(Number(rawTarget.shelfLifeCustomDays))
          : undefined,
      isAllergenic: cleanIsAllergenic,
      allergens: cleanIsAllergenic && Array.isArray(rawTarget.allergens) ? rawTarget.allergens : [],
      technicalSpecs: String(rawTarget.technicalSpecs || '').trim() || undefined,
      usableInRecipe: rawTarget.usableInRecipe !== false,
      standardWastePercent: cleanWaste,
      recipeConsumptionUnit: rawTarget.recipeConsumptionUnit || undefined,
      recipeConsumptionFactor: cleanRecipeFactor,
      vatStatus: rawTarget.vatStatus || 'exempt',
      vatSpecialRatePercent:
        rawTarget.vatStatus === 'special_rate' && Number(rawTarget.vatSpecialRatePercent || 0) >= 0
          ? Number(rawTarget.vatSpecialRatePercent)
          : undefined,
    };

    const suggestedPreviewCode = !isEdit ? generateNextItemCode(items, activePeriodId) : '';
    const rawInputCode = (rawTarget.code || '').trim();
    const resolvedItemCode = isEdit
      ? rawInputCode
      : !rawInputCode || rawInputCode === suggestedPreviewCode
        ? await allocateNextDocNumber('item_catalog', activePeriodId, items.map(i => i.code))
        : rawInputCode;

    const targetItem = isEdit
      ? {
          ...editingItem!,
          ...normalizedExtendedFields,
          categoryId: resolvedCategoryId,
          systemBarcode: rawSystemBarcode || undefined,
        }
      : ({
          ...newItem,
          ...normalizedExtendedFields,
          code: resolvedItemCode,
          categoryId: resolvedCategoryId,
          systemBarcode: rawSystemBarcode || undefined,
          id: stableId,
          periodId: activePeriodId,
        } as Item);

    const currentCode = (targetItem.code || '').trim();
    // Validate required fields
    if (!targetItem.name || !currentCode) {
      alert('لطفا فیلدهای کد کالا و نام کالا را به صورت کامل تکمیل کنید.');
      return;
    }

    // Check duplicate product code
    const isDuplicate = items.some(i => 
      (!isEdit || i.id !== editingItem?.id) && 
      (i.code || '').trim().toLowerCase() === currentCode.toLowerCase()
    );

    if (isDuplicate) {
      alert(`کد اختصاصی کالا "${currentCode}" تکراری است و قبلاً برای کالای دیگری ثبت شده است.\nلطفاً یک کد اختصاصی یکتا وارد کنید یا از دکمه «کد پیشنهادی سیستم» استفاده فرمایید.`);
      return;
    }

    if (rawSystemBarcode) {
      const isSysBarcodeDuplicate = items.some(i =>
        (!isEdit || i.id !== editingItem?.id) &&
        toEnglishDigits(i.systemBarcode || '').trim().toLowerCase() === rawSystemBarcode.toLowerCase()
      );
      if (isSysBarcodeDuplicate) {
        alert(`بارکد شناسه سیستمی "${rawSystemBarcode}" تکراری است و قبلاً به کالای دیگری اختصاص داده شده است.`);
        return;
      }
    }

    let updatedItems = [...db.items];
    let updatedStockCounts = db.stockCounts;
    let updatedFormulas = db.productFormulas;
    if (isEdit) {
      const prevItem = db.items.find(i => i.id === editingItem.id);
      updatedItems = updatedItems.map(i => i.id === editingItem.id ? targetItem : i);
      if (prevItem) {
        const oldKey = getMaterialFormulaKey(prevItem);
        const newKey = getMaterialFormulaKey(targetItem);
        if (newKey && oldKey !== newKey && Array.isArray(db.productFormulas)) {
          updatedFormulas = db.productFormulas.map(f => {
            if (f.periodId !== activePeriodId) return f;
            let changed = false;
            const nextIngs = (f.ingredients || []).map(ing => {
              if (doesIngredientMatchMaterial(ing.rawMaterialId, prevItem)) {
                changed = true;
                return { ...ing, rawMaterialId: newKey };
              }
              return ing;
            });
            let nextBatchSpec = f.batchSpec;
            if (f.batchSpec && Array.isArray(f.batchSpec.ingredients)) {
              let batchChanged = false;
              const nextBatchIngs = f.batchSpec.ingredients.map(ing => {
                if (doesIngredientMatchMaterial(ing.rawMaterialId, prevItem)) {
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
            return changed ? { ...f, ingredients: nextIngs, batchSpec: nextBatchSpec } : f;
          });
        }
      }
      updatedStockCounts = db.stockCounts.map(c => {
        if (c.itemId === targetItem.id) {
          const newQty = calculateStockCountQuantity(targetItem, c.fullPackages || 0, c.looseQty || 0, c.countUnitMode || 'purchase');
          const newVal = roundTo2Decimals(newQty * (targetItem.price || 0));
          return {
            ...c,
            totalCalculatedQty: newQty,
            value: newVal
          };
        }
        return c;
      });
      setEditingItem(null);
    } else {
      updatedItems.push(targetItem);
      // Reset builder with newly computed next available code
      const nextSuggestedCode = generateNextItemCode(updatedItems, activePeriodId);
      setNewItem({
        code: nextSuggestedCode,
        accountId: '',
        name: '',
        categoryId: categories[0]?.id || '',
        unit: 'کیلویی',
        purchaseUnit: '',
        purchaseConversionFactor: 1,
        barcode: '',
        systemBarcode: '',
        packageType: 'کارتن',
        qtyPerPackage: 1,
        weightPerPackage: 1,
        packWeight: 1,
        reorderThreshold: 10,
        price: 0,
        isActive: true,
        warehouse: '',
        brandName: '',
        containerWeightGrams: 0,
        storageType: '',
        shelfLifePreset: '',
        shelfLifeCustomDays: undefined,
        isAllergenic: false,
        allergens: [],
        technicalSpecs: '',
        usableInRecipe: true,
        standardWastePercent: 0,
        recipeConsumptionUnit: undefined,
        recipeConsumptionFactor: 1,
        vatStatus: 'exempt',
        vatSpecialRatePercent: undefined
      });
    }

    onUpdateDb({ ...db, items: updatedItems, stockCounts: updatedStockCounts, productFormulas: updatedFormulas });
    setItemBarcodeScanValue('');
    setItemBarcodeScanFeedback(null);
    setShowExtendedSpecsInForm(false);
    setIsItemFormOpen(false);
  };

  const openQuickSpecsModal = (item: Item) => {
    setSpecsModalItem(item);
    setSpecsModalDraft({
      brandName: item.brandName || '',
      containerWeightGrams: item.containerWeightGrams ?? 0,
      storageType: item.storageType || '',
      shelfLifePreset: item.shelfLifePreset || '',
      shelfLifeCustomDays: item.shelfLifeCustomDays,
      isAllergenic: Boolean(item.isAllergenic),
      allergens: Array.isArray(item.allergens) ? [...item.allergens] : [],
      technicalSpecs: item.technicalSpecs || '',
      usableInRecipe: item.usableInRecipe !== false,
      standardWastePercent: item.standardWastePercent ?? 0,
      recipeConsumptionUnit: item.recipeConsumptionUnit,
      recipeConsumptionFactor: item.recipeConsumptionFactor ?? 1,
    });
  };

  const handleSaveSpecsModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!specsModalItem) return;
    const cleanShelfPreset = specsModalDraft.shelfLifePreset || '';
    const cleanIsAllergenic = Boolean(specsModalDraft.isAllergenic);
    const cleanWaste = Math.min(95, Math.max(0, Number(specsModalDraft.standardWastePercent || 0)));
    const cleanRecipeFactor =
      specsModalDraft.recipeConsumptionFactor !== undefined &&
      Number(specsModalDraft.recipeConsumptionFactor) > 0
        ? Number(specsModalDraft.recipeConsumptionFactor)
        : specsModalDraft.recipeConsumptionUnit
        ? calculateAutoRecipeConsumptionFactor(String(specsModalItem.unit || ''), specsModalDraft.recipeConsumptionUnit)
        : 1;

    const updatedItems = db.items.map((it) =>
      it.id === specsModalItem.id
        ? {
            ...it,
            brandName: String(specsModalDraft.brandName || '').trim() || undefined,
            containerWeightGrams: Math.max(0, Number(specsModalDraft.containerWeightGrams || 0)),
            storageType: specsModalDraft.storageType || '',
            shelfLifePreset: cleanShelfPreset,
            shelfLifeCustomDays:
              cleanShelfPreset === 'custom' && Number(specsModalDraft.shelfLifeCustomDays || 0) > 0
                ? Math.round(Number(specsModalDraft.shelfLifeCustomDays))
                : undefined,
            isAllergenic: cleanIsAllergenic,
            allergens:
              cleanIsAllergenic && Array.isArray(specsModalDraft.allergens)
                ? specsModalDraft.allergens
                : [],
            technicalSpecs: String(specsModalDraft.technicalSpecs || '').trim() || undefined,
            usableInRecipe: specsModalDraft.usableInRecipe !== false,
            standardWastePercent: cleanWaste,
            recipeConsumptionUnit: specsModalDraft.recipeConsumptionUnit || undefined,
            recipeConsumptionFactor: cleanRecipeFactor,
          }
        : it
    );
    onUpdateDb({ ...db, items: updatedItems });
    toast(`مشخصات تکمیلی کالای «${specsModalItem.name}» ذخیره شد.`, 'success');
    setSpecsModalItem(null);
  };

  const deleteItem = (id: string) => {
    const usage = checkItemUsage(db, id, activePeriodId);
    if (usage.inUse) {
      toast(usage.message, 'error');
      return;
    }
    askConfirm(
      'حذف کالا',
      'آیا از حذف این کالا اطمینان دارید؟',
      () => {
        onUpdateDb({
          ...db,
          items: db.items.filter(i => i.id !== id)
        });
        toast('کالا با موفقیت حذف شد.', 'info');
      }
    );
  };

  const exportItemsCSV = () => {
    exportRowsToExcel(
      items.map((i) => ({
        'کد کالا': i.code,
        'کد حسابداری': i.accountId,
        'نام کالا': i.name,
        'دسته‌بندی': categoryMap[i.categoryId] || 'مشترک',
        'واحد سنجش': i.unit,
        'واحد خرید کالا': i.packageType,
        'ضریب تبدیل واحد خرید کالا (وزن کالا)': i.weightPerPackage,
        'تعداد / وزن در بسته': i.qtyPerPackage,
        'وزن هر بسته': i.packWeight ?? 1,
        'شناسه بارکد کالا': i.barcode,
        'بارکد شناسه سیستمی': i.systemBarcode || '',
        'آستانه هشدار موجودی': i.reorderThreshold,
        'قیمت ریالی': i.price,
        'وضعیت فعال': i.isActive ? 'فعال' : 'غیرفعال',
        'انبار': i.warehouse || '',
        'نام برند': i.brandName || '',
        'وزن ظرف/بسته‌بندی (گرم)': i.containerWeightGrams ?? 0,
        'نوع نگهداری': i.storageType || 'تعیین نشده',
        'مدت تاریخ انقضا': formatShelfLifeLabel(i.shelfLifePreset, i.shelfLifeCustomDays),
        'حساسیت‌زا': i.isAllergenic ? 'بله' : 'خیر',
        'انواع حساسیت‌زا': (i.allergens || []).map(getAllergenLabel).join('، '),
        'مشخصات فنی': i.technicalSpecs || '',
        'قابل مصرف در دستور تولید': i.usableInRecipe === false ? 'خیر' : 'بله',
        'ضریب پرت استاندارد (%)': i.standardWastePercent ?? 0,
        'واحد مصرف در دستور': i.recipeConsumptionUnit || '',
        'ضریب مصرف در دستور': i.recipeConsumptionFactor ?? 1,
      })),
      'Gatan_Catalog_Items',
      'شناسنامه کالا'
    );
  };

  const importItemsCSV = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const sheetRows = await readSpreadsheetRows(file);
      if (sheetRows.length === 0) {
        toast('فایل اکسل یا CSV خالی است یا سطر معتبری یافت نشد.', 'error');
        return;
      }

      const updatedItems = [...db.items];
      const genItemId = createSimpleIdGenerator(updatedItems, 'item');
      let importCount = 0;
      let updatedCount = 0;

      for (const row of sheetRows) {
        const codeVal = String(pickRowField(row, ['کد کالا', 'کد اختصاصی', 'code']) ?? '').trim();
        const accountIdVal = String(pickRowField(row, ['کد حسابداری', 'کد معین', 'accountId']) ?? '').trim();
        if (!codeVal && !accountIdVal) continue;

        const nameVal = String(pickRowField(row, ['نام کالا', 'شرح کالا', 'عنوان کالا', 'name']) ?? '').trim();
        const catRaw = String(pickRowField(row, ['دسته‌بندی', 'دسته بندی', 'گروه کالا', 'category']) ?? 'مشترک').trim();
        const catName = normCat(catRaw);
        let matchedCat = categories.find(c => normCat(c.name) === catName);
        if (!matchedCat && categories.length > 0) {
          matchedCat = categories[0];
        }

        const unitRaw = String(pickRowField(row, ['واحد سنجش', 'واحد سنجش اصلی', 'واحد اصلی', 'unit']) ?? '').trim();
        const barcodeVal = String(pickRowField(row, ['شناسه بارکد کالا', 'بارکد', 'شناسه بارکد', 'barcode']) ?? '').trim();
        const rawPkgField = String(
          pickRowField(row, ['واحد خرید کالا', 'واحد خرید', 'بسته‌بندی', 'بسته بندی', 'packageType', 'purchaseUnit']) ?? ''
        ).trim();
        const pkgVal = rawPkgField && rawPkgField !== 'تعیین نشده' ? rawPkgField : 'کارتن';
        const qtyPerPkgVal = parseNumber(pickRowField(row, ['تعداد / وزن در بسته', 'تعداد/وزن در بسته', 'تعداد در بسته', 'qtyPerPackage'])) || 1;
        const rawWeightField = pickRowField(row, [
          'ضریب تبدیل واحد خرید کالا (وزن کالا)',
          'ضریب تبدیل واحد خرید',
          'ضریب خرید',
          'weightPerPackage',
          'purchaseConversionFactor',
        ]);
        const parsedWeightPerPkg = rawWeightField !== undefined && parseNumber(rawWeightField) > 0 ? parseNumber(rawWeightField) : undefined;
        const weightPerPkgVal = parsedWeightPerPkg ?? 1;
        const rawPackWeightField = pickRowField(row, [
          'وزن هر بسته',
          'وزن بسته',
          'packWeight',
        ]);
        const parsedPackWeight = rawPackWeightField !== undefined && parseNumber(rawPackWeightField) > 0 ? parseNumber(rawPackWeightField) : undefined;
        const packWeightVal = parsedPackWeight ?? 1;
        const thresholdVal = parseNumber(pickRowField(row, ['آستانه هشدار موجودی', 'حد هشدار', 'reorderThreshold'])) || 10;
        const priceVal = parseNumber(pickRowField(row, ['قیمت ریالی', 'قیمت خرید', 'قیمت پایه', 'price'])) || 0;
        const activeRaw = String(pickRowField(row, ['وضعیت فعال', 'وضعیت', 'isActive']) ?? 'فعال').trim();
        const warehouseVal = String(pickRowField(row, ['انبار', 'محل نگهداری', 'warehouse']) ?? '').trim();
        const systemBarcodeVal = toEnglishDigits(
          String(pickRowField(row, ['بارکد شناسه سیستمی', 'بارکد سیستمی', 'systemBarcode']) ?? '')
        ).trim();

        // Optional extended specifications (100% backward compatible when absent)
        const brandRaw = pickRowField(row, ['نام برند', 'برند', 'brandName']);
        const containerWeightRaw = pickRowField(row, ['وزن ظرف/بسته‌بندی (گرم)', 'وزن ظرف', 'وزن بسته بندی گرم', 'containerWeightGrams']);
        const storageRaw = pickRowField(row, ['نوع نگهداری', 'نگهداری', 'storageType']);
        const shelfLifeRaw = pickRowField(row, ['مدت تاریخ انقضا', 'تاریخ انقضا', 'shelfLife']);
        const allergenicRaw = pickRowField(row, ['حساسیت‌زا', 'حساسیت زا', 'isAllergenic']);
        const allergensListRaw = pickRowField(row, ['انواع حساسیت‌زا', 'حساسیت‌زاها', 'allergens']);
        const techSpecsRaw = pickRowField(row, ['مشخصات فنی', 'technicalSpecs']);
        const usableRecipeRaw = pickRowField(row, ['قابل مصرف در دستور تولید', 'قابلیت مصرف در دستور تولید', 'usableInRecipe']);
        const wasteRaw = pickRowField(row, ['ضریب پرت استاندارد (%)', 'ضریب پرت استاندارد', 'پرت استاندارد', 'standardWastePercent']);
        const recipeUnitRaw = pickRowField(row, ['واحد مصرف در دستور', 'واحد مصرف', 'recipeConsumptionUnit']);
        const recipeFactorRaw = pickRowField(row, ['ضریب مصرف در دستور', 'ضریب مصرف', 'recipeConsumptionFactor']);

        const parsedShelf = shelfLifeRaw !== undefined ? parseShelfLifeFromExcel(shelfLifeRaw) : undefined;
        const parsedAllergens = allergensListRaw !== undefined ? parseAllergensFromExcel(allergensListRaw) : undefined;
        const parsedIsAllergenic =
          allergenicRaw !== undefined
            ? ['بله', 'فعال', 'true', '1', 'yes', 'دارد'].includes(String(allergenicRaw).trim().toLowerCase()) ||
              Boolean(parsedAllergens && parsedAllergens.length > 0)
            : undefined;
        const parsedUsableInRecipe =
          usableRecipeRaw !== undefined
            ? !['خیر', 'غیرفعال', 'false', '0', 'no', 'ندارد'].includes(String(usableRecipeRaw).trim().toLowerCase())
            : undefined;
        const parsedRecipeUnit = recipeUnitRaw !== undefined ? parseRecipeUnitFromExcel(recipeUnitRaw) : undefined;
        const parsedRecipeFactor =
          recipeFactorRaw !== undefined && parseNumber(recipeFactorRaw) > 0
            ? parseNumber(recipeFactorRaw)
            : undefined;

        const duplicateIndex = updatedItems.findIndex(ui =>
          ui.periodId === activePeriodId &&
          (
            (accountIdVal && ui.accountId && ui.accountId.trim() === accountIdVal) ||
            (!accountIdVal && ui.code === codeVal)
          )
        );

        if (duplicateIndex >= 0) {
          const prev = updatedItems[duplicateIndex];
          const nextItem: Item = {
            ...prev,
            price: priceVal,
          };
          if (warehouseVal) nextItem.warehouse = warehouseVal;
          if (systemBarcodeVal && !prev.systemBarcode) nextItem.systemBarcode = systemBarcodeVal;
          if (rawPkgField && rawPkgField !== 'تعیین نشده') nextItem.packageType = rawPkgField;
          if (parsedWeightPerPkg !== undefined) nextItem.weightPerPackage = parsedWeightPerPkg;
          if (parsedPackWeight !== undefined) nextItem.packWeight = parsedPackWeight;
          if (brandRaw !== undefined && String(brandRaw).trim()) nextItem.brandName = String(brandRaw).trim();
          if (containerWeightRaw !== undefined && String(containerWeightRaw).trim() !== '') {
            nextItem.containerWeightGrams = Math.max(0, parseNumber(containerWeightRaw) || 0);
          }
          if (storageRaw !== undefined && String(storageRaw).trim()) {
            nextItem.storageType = parseStorageTypeFromExcel(storageRaw);
          }
          if (parsedShelf && parsedShelf.preset) {
            nextItem.shelfLifePreset = parsedShelf.preset;
            nextItem.shelfLifeCustomDays = parsedShelf.customDays;
          }
          if (parsedIsAllergenic !== undefined) {
            nextItem.isAllergenic = parsedIsAllergenic;
            if (parsedAllergens) nextItem.allergens = parsedIsAllergenic ? parsedAllergens : [];
          }
          if (techSpecsRaw !== undefined && String(techSpecsRaw).trim()) {
            nextItem.technicalSpecs = String(techSpecsRaw).trim();
          }
          if (parsedUsableInRecipe !== undefined) nextItem.usableInRecipe = parsedUsableInRecipe;
          if (wasteRaw !== undefined && String(wasteRaw).trim() !== '') {
            nextItem.standardWastePercent = Math.min(95, Math.max(0, parseNumber(wasteRaw) || 0));
          }
          if (parsedRecipeUnit) nextItem.recipeConsumptionUnit = parsedRecipeUnit;
          if (parsedRecipeFactor !== undefined) nextItem.recipeConsumptionFactor = parsedRecipeFactor;
          updatedItems[duplicateIndex] = nextItem;
          updatedCount++;
        } else {
          const resolvedUnit = unitRaw || 'کیلویی';
          const finalRecipeFactor =
            parsedRecipeFactor ??
            (parsedRecipeUnit ? calculateAutoRecipeConsumptionFactor(resolvedUnit, parsedRecipeUnit) : 1);
          const item: Item = {
            id: genItemId(),
            periodId: activePeriodId,
            code: codeVal,
            accountId: accountIdVal,
            name: nameVal || 'کالای وارداتی',
            categoryId: matchedCat?.id || '',
            unit: resolvedUnit,
            barcode: barcodeVal,
            systemBarcode: systemBarcodeVal || undefined,
            packageType: (pkgVal || 'کارتن') as any,
            qtyPerPackage: qtyPerPkgVal,
            weightPerPackage: weightPerPkgVal,
            packWeight: packWeightVal,
            reorderThreshold: thresholdVal,
            price: priceVal,
            isActive: activeRaw.includes('غیر') ? false : true,
            warehouse: warehouseVal,
            brandName: brandRaw !== undefined ? String(brandRaw).trim() || undefined : undefined,
            containerWeightGrams:
              containerWeightRaw !== undefined ? Math.max(0, parseNumber(containerWeightRaw) || 0) : 0,
            storageType: storageRaw !== undefined ? parseStorageTypeFromExcel(storageRaw) : '',
            shelfLifePreset: parsedShelf?.preset || '',
            shelfLifeCustomDays: parsedShelf?.customDays,
            isAllergenic: parsedIsAllergenic ?? false,
            allergens: parsedIsAllergenic && parsedAllergens ? parsedAllergens : [],
            technicalSpecs: techSpecsRaw !== undefined ? String(techSpecsRaw).trim() || undefined : undefined,
            usableInRecipe: parsedUsableInRecipe ?? true,
            standardWastePercent:
              wasteRaw !== undefined ? Math.min(95, Math.max(0, parseNumber(wasteRaw) || 0)) : 0,
            recipeConsumptionUnit: parsedRecipeUnit,
            recipeConsumptionFactor: finalRecipeFactor,
          };
          updatedItems.push(item);
          importCount++;
        }
      }

      onUpdateDb({ ...db, items: updatedItems });
      toast(
        `بارگذاری انجام شد: ${toPersianDigits(importCount)} کالای جدید افزوده شد و ${toPersianDigits(updatedCount)} کالا به‌روزرسانی گردید.`,
        'success'
      );
    } catch {
      toast('خطا در خواندن فایل اکسل یا CSV شناسنامه کالا.', 'error');
    }
  };

  const downloadSampleItemsCSV = () => {
    downloadTemplateExcel(
      [
        'کد کالا',
        'کد حسابداری',
        'نام کالا',
        'دسته‌بندی',
        'واحد سنجش',
        'واحد خرید کالا',
        'ضریب تبدیل واحد خرید',
        'بارکد',
        'بسته‌بندی',
        'تعداد / وزن در بسته',
        'وزن هر بسته',
        'آستانه هشدار موجودی',
        'قیمت ریالی',
        'وضعیت فعال',
        'انبار',
        'بارکد شناسه سیستمی',
        'نام برند',
        'وزن ظرف/بسته‌بندی (گرم)',
        'نوع نگهداری',
        'مدت تاریخ انقضا',
        'حساسیت‌زا',
        'انواع حساسیت‌زا',
        'مشخصات فنی',
        'قابل مصرف در دستور تولید',
        'ضریب پرت استاندارد (%)',
        'واحد مصرف در دستور',
        'ضریب مصرف در دستور',
      ],
      [
        {
          'کد کالا': 'R-101',
          'کد حسابداری': '102030',
          'نام کالا': 'آرد نول شیرینی',
          'دسته‌بندی': 'آردها',
          'واحد سنجش': 'کیلوگرم',
          'واحد خرید کالا': 'گونی',
          'ضریب تبدیل واحد خرید': 40,
          'بارکد': '100000000001',
          'بسته‌بندی': 'گونی',
          'تعداد / وزن در بسته': 1,
          'وزن هر بسته': 40,
          'آستانه هشدار موجودی': 10,
          'قیمت ریالی': 420000,
          'وضعیت فعال': 'فعال',
          'انبار': 'انبار مرکزی آرد',
          'بارکد شناسه سیستمی': '90000001',
          'نام برند': 'زر',
          'وزن ظرف/بسته‌بندی (گرم)': 150,
          'نوع نگهداری': 'خشک',
          'مدت تاریخ انقضا': '۶ ماه (۱۸۰ روز)',
          'حساسیت‌زا': 'بله',
          'انواع حساسیت‌زا': 'گلوتن (گندم و غلات)',
          'مشخصات فنی': 'پروتئین ۱۱ درصد، ویژه نان و قنادی',
          'قابل مصرف در دستور تولید': 'بله',
          'ضریب پرت استاندارد (%)': 2,
          'واحد مصرف در دستور': 'گرم',
          'ضریب مصرف در دستور': 1000,
        },
        {
          'کد کالا': 'R-102',
          'کد حسابداری': '102031',
          'نام کالا': 'خامه قنادی پرچرب',
          'دسته‌بندی': 'لبنیات',
          'واحد سنجش': 'کیلوگرم',
          'واحد خرید کالا': 'کارتن',
          'ضریب تبدیل واحد خرید': 12,
          'بارکد': '100000000002',
          'بسته‌بندی': 'کارتن',
          'تعداد / وزن در بسته': 12,
          'وزن هر بسته': 12,
          'آستانه هشدار موجودی': 5,
          'قیمت ریالی': 1450000,
          'وضعیت فعال': 'فعال',
          'انبار': 'سردخانه شماره ۱',
          'بارکد شناسه سیستمی': '90000002',
          'نام برند': 'کاله',
          'وزن ظرف/بسته‌بندی (گرم)': 45,
          'نوع نگهداری': 'فریزری',
          'مدت تاریخ انقضا': '۳ ماه (۹۰ روز)',
          'حساسیت‌زا': 'بله',
          'انواع حساسیت‌زا': 'لبنیات (شیر، کره، خامه)',
          'مشخصات فنی': 'چربی ۳۵ درصد',
          'قابل مصرف در دستور تولید': 'بله',
          'ضریب پرت استاندارد (%)': 3,
          'واحد مصرف در دستور': 'گرم',
          'ضریب مصرف در دستور': 1000,
        },
        {
          'کد کالا': 'R-103',
          'کد حسابداری': '102032',
          'نام کالا': 'سلفون بسته‌بندی نهایی',
          'دسته‌بندی': 'لفاف و نایلون',
          'واحد سنجش': 'عدد',
          'واحد خرید کالا': '',
          'ضریب تبدیل واحد خرید': 1,
          'بارکد': '100000000003',
          'بسته‌بندی': 'کارتن',
          'تعداد / وزن در بسته': 1,
          'وزن هر بسته': 1,
          'آستانه هشدار موجودی': 50,
          'قیمت ریالی': 250000,
          'وضعیت فعال': 'فعال',
          'انبار': 'سوله ملزومات',
          'بارکد شناسه سیستمی': '90000003',
          'نام برند': '',
          'وزن ظرف/بسته‌بندی (گرم)': 0,
          'نوع نگهداری': 'تعیین نشده',
          'مدت تاریخ انقضا': 'تعیین نشده',
          'حساسیت‌زا': 'خیر',
          'انواع حساسیت‌زا': '',
          'مشخصات فنی': '',
          'قابل مصرف در دستور تولید': 'خیر',
          'ضریب پرت استاندارد (%)': 0,
          'واحد مصرف در دستور': '',
          'ضریب مصرف در دستور': 1,
        },
      ],
      'شناسنامه کالا',
      'نمونه_شناسنامه_کالا'
    );
  };

  interface PendingPriceUpdateItem {
    id: string;
    accountId: string;
    code: string;
    name: string;
    categoryId: string;
    unit: 'عددی' | 'کیلویی';
    packageType: string;
    qtyPerPackage: number;
    weightPerPackage: number;
    reorderThreshold: number;
    price: number;
    warehouse: string;
  }

  const [unmatchedCatalogPriceItems, setUnmatchedCatalogPriceItems] = useState<PendingPriceUpdateItem[]>([]);

  const handleImportCatalogPrices = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const buffer = event.target?.result as ArrayBuffer;
        if (!buffer) return;

        const XLSX = await import('xlsx');
        const data = new Uint8Array(buffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const worksheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json<any[]>(worksheet, { header: 1 });

        if (rows.length < 2) {
          alert('فایل اکسل تهی است یا سطر داده ندارد.');
          return;
        }

        // Detect column indices based on headers
        const headers = (rows[0] as any[]).map(h => String(h || '').trim().toLowerCase().replace(/\s+/g, ''));
        
        let accountIdIdx = -1;
        let nameIdx = -1;
        let priceIdx = -1;

        headers.forEach((h, idx) => {
          const cleanH = h.replace(/_/, '');
          if (cleanH.includes('حسابداری') || cleanH.includes('معین') || cleanH.includes('account') || cleanH.includes('کدحساب')) {
            accountIdIdx = idx;
          } else if (cleanH.includes('نامکالا') || cleanH.includes('ناممحصول') || cleanH.includes('شرح') || cleanH.includes('عنوان') || cleanH.includes('product') || cleanH === 'نام' || cleanH === 'کالا') {
            if (nameIdx === -1 || cleanH.includes('نامکالا') || cleanH.includes('شرح')) {
              nameIdx = idx;
            }
          } else if (cleanH.includes('قیمت') || cleanH.includes('فی') || cleanH.includes('نرخ') || cleanH.includes('ارزش') || cleanH.includes('مبلغ') || cleanH.includes('price')) {
            if (priceIdx === -1 || cleanH.includes('قیمتواحد') || cleanH.includes('فی') || cleanH.includes('فیخرید') || cleanH.includes('قیمتخرید')) {
              priceIdx = idx;
            }
          }
        });

        // Fallbacks by position
        if (accountIdIdx === -1) accountIdIdx = 0;
        if (nameIdx === -1) nameIdx = 1;
        if (priceIdx === -1) priceIdx = 2;

        let matchedCount = 0;
        const unmatchedList: PendingPriceUpdateItem[] = [];
        const updatedCatalogItems = [...db.items];

        for (let i = 1; i < rows.length; i++) {
          const row = rows[i] as any[];
          if (!row || row.length === 0 || row.every(cell => cell === null || cell === undefined || cell === '')) continue;

          const rawAccountId = (row[accountIdIdx] !== undefined ? String(row[accountIdIdx]).trim() : '');
          const rawName = (row[nameIdx] !== undefined ? String(row[nameIdx]).trim() : '');
          const rawPrice = parseNumber(row[priceIdx]) || 0;

          if (!rawAccountId) continue;

          // Check if an item exists with this accounting code (accountId) in catalog
          const existingItemIndex = updatedCatalogItems.findIndex(item => 
            item.periodId === activePeriodId && 
            item.accountId && 
            item.accountId.trim() === rawAccountId
          );

          if (existingItemIndex >= 0) {
            // Update standard price to the imported price
            updatedCatalogItems[existingItemIndex] = {
              ...updatedCatalogItems[existingItemIndex],
              price: rawPrice
            };
            matchedCount++;
          } else {
            // Unmatched item: "در غیر اینصورت اطلاعات کالای جدید را به کاربر نشان بده"
            unmatchedList.push({
              id: `pending-item-${i}`,
              accountId: rawAccountId,
              code: `R-${rawAccountId}`,
              name: rawName || 'کالای جدید اکسل',
              categoryId: categories[0]?.id || '',
              unit: 'کیلویی',
              packageType: 'کارتن',
              qtyPerPackage: 1,
              weightPerPackage: 1,
              reorderThreshold: 10,
              price: rawPrice,
              warehouse: ''
            });
          }
        }

        if (matchedCount > 0) {
          onUpdateDb({
            ...db,
            items: updatedCatalogItems
          });
        }

        setUnmatchedCatalogPriceItems(unmatchedList);

        if (unmatchedList.length === 0) {
          alert(`بروزرسانی قیمت‌ها پایان یافت:\nتعداد ${toPersianDigits(matchedCount)} کالا با کدهای حسابداری تعریف‌شده تطبیق داده شد و آخرین قیمت خرید مرجع آن‌ها اصلاح گردید.`);
        } else {
          alert(`پردازش اکسل انجام شد:\nتعداد ${toPersianDigits(matchedCount)} کلا بروزرسانی شد.\nتعداد ${toPersianDigits(unmatchedList.length)} کالا در کاتالوگ یافت نشد. مقتضی است اطلاعات کسری آن‌ها را جهت تعریف و درج در کاتالوگ تکمیل کنید.`);
        }

      } catch (err) {
        console.error(err);
        alert('خطایی در پردازش رخ داد. لطفاً فرمت اکسل یا CSV را بازبینی فرمایید.');
      }
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const handleUnmatchedCatalogItemChange = (index: number, key: keyof PendingPriceUpdateItem, value: any) => {
    const updated = [...unmatchedCatalogPriceItems];
    updated[index] = {
      ...updated[index],
      [key]: value
    } as PendingPriceUpdateItem;
    setUnmatchedCatalogPriceItems(updated);
  };

  const handleCreateUnmatchedCatalogItems = () => {
    const hasEmpty = unmatchedCatalogPriceItems.some(item => !item.code.trim() || !item.name.trim());
    if (hasEmpty) {
      alert('وارد کردن کد کالا و نام کالا برای تمامی ردیف‌ها الزامی است.');
      return;
    }

    const genItemId = createSimpleIdGenerator(db.items, 'item');
    const newCatalogList: Item[] = unmatchedCatalogPriceItems.map(item => ({
      id: genItemId(),
      periodId: activePeriodId,
      code: item.code.trim(),
      accountId: item.accountId.trim(),
      name: item.name.trim(),
      categoryId: item.categoryId || categories[0]?.id || '',
      unit: item.unit,
      barcode: '',
      packageType: item.packageType,
      qtyPerPackage: item.qtyPerPackage,
      weightPerPackage: item.weightPerPackage,
      reorderThreshold: item.reorderThreshold,
      price: item.price,
      isActive: true,
      warehouse: item.warehouse || ''
    }));

    onUpdateDb({
      ...db,
      items: [...db.items, ...newCatalogList]
    });

    setUnmatchedCatalogPriceItems([]);
    alert('کالاهای جدید با موفقیت به بخش تعریف کالاها افزوده شدند.');
  };


  // ==========================================
  // TAB 2: PACKAGING / CATEGORIES (دسته‌بندی کالا)
  // ==========================================
  const [catSearch, setCatSearch] = useState('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [catNameInput, setCatNameInput] = useState('');
  const [newCatName, setNewCatName] = useState('');

  const searchedCategories = useMemo(() => {
    if (!catSearch) return categories;
    return categories.filter(c => matchPersianString(c.name, catSearch));
  }, [categories, catSearch]);

  const handleAddCategory = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCatName.trim();
    if (!trimmed) {
      alert('لطفاً نام دسته‌بندی کالا را وارد نمایید.');
      return;
    }
    const normNew = normCat(trimmed);
    if (db.itemCategories.some(c => c.periodId === activePeriodId && normCat(c.name) === normNew)) {
      alert(`دسته‌بندی «${trimmed}» قبلاً در این دوره ثبت شده است.`);
      return;
    }

    const newCatObj: ItemCategory = {
      id: nextSimpleId(db.itemCategories, 'icat'),
      periodId: activePeriodId,
      name: trimmed
    };

    onUpdateDb({
      ...db,
      itemCategories: [...db.itemCategories, newCatObj]
    });
    setNewCatName('');
    setIsCategoryFormOpen(false);
  };

  const saveCategoryEdit = (id: string) => {
    const trimmed = catNameInput.trim();
    if (!trimmed) {
      alert('نام دسته‌بندی نمی‌تواند خالی باشد.');
      return;
    }
    const normEdited = normCat(trimmed);
    if (db.itemCategories.some(c => c.id !== id && c.periodId === activePeriodId && normCat(c.name) === normEdited)) {
      alert(`دسته‌بندی دیگری با نام «${trimmed}» در این دوره وجود دارد.`);
      return;
    }
    onUpdateDb({
      ...db,
      itemCategories: db.itemCategories.map(c => c.id === id ? { ...c, name: trimmed } : c)
    });
    setEditingCatId(null);
  };

  const deleteCategory = (id: string) => {
    const usage = checkItemCategoryUsage(db, id, activePeriodId);
    if (usage.inUse) {
      toast(usage.message, 'error');
      return;
    }
    askConfirm(
      'حذف دسته‌بندی کالا',
      'آیا از حذف این دسته‌بندی کالا اطمینان دارید؟',
      () => {
        const remainingCategories = db.itemCategories.filter(c => c.id !== id);
        onUpdateDb({
          ...db,
          itemCategories: remainingCategories,
        });
        toast('دسته‌بندی کالا حذف شد.', 'info');
      }
    );
  };

  const exportCategoryCSV = () => {
    const headers = ['شناسه ردیف', 'دسته‌بندی مواد اولیه کالا'];
    const rows = categories.map(c => [c.id, c.name]);
    downloadCSV('Gatan_Item_Categories', headers, rows);
  };

  const importCategoryCSV = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const buffer = event.target?.result as ArrayBuffer;
      if (!buffer) return;

      const text = decodeFileBuffer(buffer);
      const rows = parseCSVText(text);
      const updatedCats = [...db.itemCategories];
      const genCatId = createSimpleIdGenerator(updatedCats, 'icat');
      let importCount = 0;

      rows.forEach((row, index) => {
        if (index === 0 || row.length === 0) return;
        const nameVal = String(row[1] || row[0] || '').trim();
        const normName = normCat(nameVal);
        if (!normName) return;

        // Ensure no duplicate name in current period
        if (!updatedCats.some(c => c.periodId === activePeriodId && normCat(c.name) === normName)) {
          updatedCats.push({
            id: genCatId(),
            periodId: activePeriodId,
            name: nameVal
          });
          importCount++;
        }
      });

      onUpdateDb({ ...db, itemCategories: updatedCats });
      alert(`${toPersianDigits(importCount)} دسته‌بندی جدید با موفقیت اضافه شد.`);
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const downloadSampleCategoriesCSV = () => {
    const headers = ['شناسه ردیف', 'دسته‌بندی مواد اولیه کالا'];
    const rows = [
      ['', 'آردها'],
      ['', 'روغن‌ها'],
      ['', 'لفاف و نایلون']
    ];
    downloadCSV('Sample_Gatan_Item_Categories', headers, rows);
  };

  const clearAllItems = () => {
    askConfirm(
      'حذف گروهی کالاها',
      'آیا از حذف کلی تمامی کالاها و مواد اولیه ثبت شده در این دوره مالی گاتان اطمینان کامل دارید؟ این عملیات غیرقابل بازگشت است و تمام رکوردهای کالا پاک می‌گردد.',
      () => {
        const remainingItems = db.items.filter(i => i.periodId !== activePeriodId);
        onUpdateDb({ ...db, items: remainingItems });
      }
    );
  };

  const clearAllCategories = () => {
    askConfirm(
      'حذف کلی دسته‌بندی‌ها',
      'آیا از حذف کلی تمامی دسته‌بندی‌های مواد اولیه ثبت شده در این بازه اطمینان کامل دارید؟ تمام دسته‌های تعریف شده کالا در این دوره حذف خواهند شد.',
      () => {
        const remainingCats = db.itemCategories.filter(c => c.periodId !== activePeriodId);
        const clearedItems = db.items.map(i => i.periodId === activePeriodId ? { ...i, categoryId: '' } : i);
        onUpdateDb({ ...db, itemCategories: remainingCats, items: clearedItems });
      }
    );
  };


  // ==========================================
  // TAB 3: PURCHASE INVOICES (ثبت فاکتور خرید)
  // ==========================================
  const [selectedSupplierId, setSelectedSupplierId] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(getTodayJalali());
  const [invoiceNo, setInvoiceNo] = useState('');
  
  // Builder state for adding items to current active invoice
  const [invoiceItems, setInvoiceItems] = useState<PurchaseInvoiceItem[]>([]);
  const [selectedItemId, setSelectedItemId] = useState('');
  const [invoiceItemQty, setInvoiceItemQty] = useState(1);
  const [invoiceItemPrice, setInvoiceItemPrice] = useState(0);
  const [packCountInput, setPackCountInput] = useState(0);

  interface PendingUnmatchedItem {
    id: string;
    accountId: string;
    code: string;
    name: string;
    categoryId: string;
    unit: 'عددی' | 'کیلویی';
    packageType: string;
    qtyPerPackage: number;
    weightPerPackage: number;
    reorderThreshold: number;
    qty: number;
    price: number;
  }

  const [unmatchedPurchasedItems, setUnmatchedPurchasedItems] = useState<PendingUnmatchedItem[]>([]);

  const handleUnmatchedItemChange = (index: number, key: keyof PendingUnmatchedItem, value: any) => {
    const updated = [...unmatchedPurchasedItems];
    updated[index] = {
      ...updated[index],
      [key]: value
    } as PendingUnmatchedItem;
    setUnmatchedPurchasedItems(updated);
  };

  const handleImportPurchaseInvoiceFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const buffer = event.target?.result as ArrayBuffer;
        if (!buffer) return;

        const XLSX = await import('xlsx');
        const data = new Uint8Array(buffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const worksheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json<any[]>(worksheet, { header: 1 });

        if (rows.length < 2) {
          alert('فایل اکسل تهی است یا سطر داده ندارد.');
          return;
        }

        // Detect column indices based on headers
        const headers = (rows[0] as any[]).map(h => String(h || '').trim().toLowerCase().replace(/\s+/g, ''));
        
        let accountIdIdx = -1;
        let nameIdx = -1;
        let qtyIdx = -1;
        let priceIdx = -1;
        let codeIdx = -1;

        headers.forEach((h, idx) => {
          const cleanH = h.replace(/_/, '');
          if (cleanH.includes('حسابداری') || cleanH.includes('معین') || cleanH.includes('account') || cleanH.includes('کدحساب')) {
            accountIdIdx = idx;
          } else if (cleanH.includes('نامکالا') || cleanH.includes('ناممحصول') || cleanH.includes('شرح') || cleanH.includes('عنوان') || cleanH.includes('product') || cleanH === 'نام' || cleanH === 'کالا') {
            if (nameIdx === -1 || cleanH.includes('نامکالا') || cleanH.includes('شرح')) {
              nameIdx = idx;
            }
          } else if (cleanH.includes('تعداد') || cleanH.includes('مقدار') || cleanH.includes('حجم') || cleanH.includes('وزن') || cleanH.includes('qty') || cleanH.includes('quantity')) {
            qtyIdx = idx;
          } else if (cleanH.includes('قیمت') || cleanH.includes('فی') || cleanH.includes('نرخ') || cleanH.includes('ارزش') || cleanH.includes('مبلغ') || cleanH.includes('price')) {
            if (priceIdx === -1 || cleanH.includes('قیمتواحد') || cleanH.includes('فی')) {
              priceIdx = idx;
            }
          } else if (cleanH.includes('کدکالا') || cleanH.includes('کدمحصول') || cleanH.includes('code') || cleanH === 'کد') {
            codeIdx = idx;
          }
        });

        // Fallbacks by position if headers are not detected
        if (accountIdIdx === -1) accountIdIdx = 0;
        if (nameIdx === -1) nameIdx = 1;
        if (qtyIdx === -1) qtyIdx = 2;
        if (priceIdx === -1) priceIdx = 3;

        let matchedCount = 0;
        const unmatchedList: PendingUnmatchedItem[] = [];
        const updatedCatalogItems = [...db.items];
        const newlyAddedInvoiceItems: PurchaseInvoiceItem[] = [];

        for (let i = 1; i < rows.length; i++) {
          const row = rows[i] as any[];
          if (!row || row.length === 0 || row.every(cell => cell === null || cell === undefined || cell === '')) continue;

          const rawAccountId = (row[accountIdIdx] !== undefined ? String(row[accountIdIdx]).trim() : '');
          const rawName = (row[nameIdx] !== undefined ? String(row[nameIdx]).trim() : '');
          const rawQty = parseNumber(row[qtyIdx]) || 1;
          const rawPrice = parseNumber(row[priceIdx]) || 0;
          const rawCode = (codeIdx !== -1 && row[codeIdx] !== undefined) ? String(row[codeIdx]).trim() : `R-${rawAccountId}`;

          if (!rawAccountId) continue;

          // Check if an item exists with this accounting code (accountId) in catalog
          const existingItemIndex = updatedCatalogItems.findIndex(item => 
            item.periodId === activePeriodId && 
            item.accountId && 
            item.accountId.trim() === rawAccountId
          );

          if (existingItemIndex >= 0) {
            // Update standard price to the imported price: "فقط قیمت خرید را در بخش تعریف کالا اصلاح کن"
            updatedCatalogItems[existingItemIndex] = {
              ...updatedCatalogItems[existingItemIndex],
              price: rawPrice
            };
            matchedCount++;

            // Push to current invoice builder items list
            newlyAddedInvoiceItems.push({
              itemId: updatedCatalogItems[existingItemIndex].id,
              qty: rawQty,
              price: rawPrice,
              packageCount: Math.ceil(rawQty / (updatedCatalogItems[existingItemIndex].qtyPerPackage || 1))
            });
          } else {
            // Unmatched item: "کالای جدید را به کاربر نشان بده و اطلاعات مورد نیاز تعریف کالا را از کاربر بگیر"
            unmatchedList.push({
              id: `pending-pur-${i}`,
              accountId: rawAccountId,
              code: rawCode || `K-${rawAccountId}`,
              name: rawName || 'کالای وارداتی تدارک',
              categoryId: categories[0]?.id || '',
              unit: 'کیلویی',
              packageType: 'کارتن',
              qtyPerPackage: 1,
              weightPerPackage: 1,
              reorderThreshold: 10,
              qty: rawQty,
              price: rawPrice
            });
          }
        }

        if (matchedCount > 0) {
          onUpdateDb({
            ...db,
            items: updatedCatalogItems
          });

          setInvoiceItems(prev => {
            const merged = [...prev];
            newlyAddedInvoiceItems.forEach(newItem => {
              const idx = merged.findIndex(mi => mi.itemId === newItem.itemId);
              if (idx >= 0) {
                merged[idx] = newItem;
              } else {
                merged.push(newItem);
              }
            });
            return merged;
          });
        }

        setUnmatchedPurchasedItems(unmatchedList);

        if (unmatchedList.length === 0) {
          alert(`تعداد ${toPersianDigits(matchedCount)} کالا با کدهای حسابداری تعریف‌شده تطبیق داده شد و قیمت مرجع آن‌ها اصلاح و به فاکتور خرید افزوده شد.`);
        } else {
          alert(`فایل پردازش شد:\nتعداد ${toPersianDigits(matchedCount)} کالا تطبیق داده شد و قیمت آن‌ها اصلاح شد.\nتعداد ${toPersianDigits(unmatchedList.length)} کالا با این کدهای حسابداری یافت نشدند که باید مشخصات آن‌ها را برای ثبت در سامانه تکمیل نمایید.`);
        }

      } catch (err) {
        console.error(err);
        alert('خطایی در پردازش رخ داد. لطفاً فرمت اکسل یا CSV را بازبینی فرمایید.');
      }
    };
    reader.readAsArrayBuffer(file);
    // Reset file input value so same file can be selected again
    e.target.value = '';
  };

  const handleAddUnmatchedItemsToCatalog = () => {
    const hasEmpty = unmatchedPurchasedItems.some(item => !item.code.trim() || !item.name.trim());
    if (hasEmpty) {
      alert('وارد کردن کد کالا و نام کالا برای تمامی ردیف‌ها الزامی است.');
      return;
    }

    const genItemId = createSimpleIdGenerator(db.items, 'item');
    const newPairs = unmatchedPurchasedItems.map(item => {
      const assignedId = genItemId();
      const catalogItem: Item = {
        id: assignedId,
        periodId: activePeriodId,
        code: item.code.trim(),
        accountId: item.accountId.trim(),
        name: item.name.trim(),
        categoryId: item.categoryId,
        unit: item.unit,
        barcode: '',
        packageType: item.packageType,
        qtyPerPackage: item.qtyPerPackage,
        weightPerPackage: item.weightPerPackage,
        reorderThreshold: item.reorderThreshold,
        price: item.price,
        isActive: true,
        warehouse: ''
      };
      const invoiceRow: PurchaseInvoiceItem = {
        itemId: assignedId,
        qty: item.qty,
        price: item.price,
        packageCount: Math.ceil(item.qty / (item.qtyPerPackage || 1))
      };
      return { catalogItem, invoiceRow };
    });

    const updatedItems = [...db.items, ...newPairs.map(p => p.catalogItem)];
    onUpdateDb({
      ...db,
      items: updatedItems
    });

    setInvoiceItems(prev => [...prev, ...newPairs.map(p => p.invoiceRow)]);
    setUnmatchedPurchasedItems([]);
    toast('کالاهای جدید به کاتالوگ افزوده و در فاکتور ثبت شدند.', 'success');
  };

  const selectedItemData = useMemo(() => {
    return activeItemsList.find(i => i.id === selectedItemId);
  }, [activeItemsList, selectedItemId]);

  const handleSupplierChange = (e: any) => {
    setSelectedSupplierId(e.target.value);
    setInvoiceItems([]);
  };

  const handleItemSelectChanges = (id: string) => {
    setSelectedItemId(id);
    const item = activeItemsList.find(i => i.id === id);
    if (item) {
      setInvoiceItemPrice(item.price);
    }
  };

  const addPurchaseItemToCurrentSession = () => {
    if (!selectedItemId) {
      alert('لطفا کالا را انتخاب کنید.');
      return;
    }
    
    const existingIndex = invoiceItems.findIndex(i => i.itemId === selectedItemId);
    const finalPackCount = packCountInput || Math.ceil(invoiceItemQty / (selectedItemData?.qtyPerPackage || 1));
    const newItemRow: PurchaseInvoiceItem = {
      itemId: selectedItemId,
      qty: invoiceItemQty,
      price: invoiceItemPrice,
      packageCount: finalPackCount
    };

    if (existingIndex >= 0) {
      const updated = [...invoiceItems];
      updated[existingIndex] = newItemRow;
      setInvoiceItems(updated);
    } else {
      setInvoiceItems([...invoiceItems, newItemRow]);
    }

    // Reset single row state
    setSelectedItemId('');
    setInvoiceItemQty(1);
    setInvoiceItemPrice(0);
    setPackCountInput(0);
  };

  const saveFullInvoice = async () => {
    if (!selectedSupplierId) {
      alert('انتخاب تامین کننده اجباری است.');
      return;
    }
    if (!invoiceDate.trim()) {
      alert('لطفاً تاریخ ثبت فاکتور خرید را از تقویم شمسی انتخاب نمایید.');
      return;
    }
    if (invoiceItems.length === 0) {
      alert('باید حداقل یک ردیف کالا به صورت خرید در فاکتور ثبت شده باشد.');
      return;
    }

    const allocatedInvoiceNo =
      invoiceNo.trim() ||
      (await allocateNextDocNumber(
        'purchase_invoice',
        activePeriodId,
        purchases.map((p) => p.invoiceNumber)
      ));

    const newInvoice: PurchaseInvoice = {
      id: nextSimpleId(db.purchaseInvoices, 'pinv'),
      periodId: activePeriodId,
      supplierId: selectedSupplierId,
      date: invoiceDate,
      invoiceNumber: allocatedInvoiceNo,
      items: invoiceItems
    };

    // Update standard base pricing for items registered in the invoice
    // "قیمت ریالی" updates to the latest buy price
    const itemUpdates = db.items.map(item => {
      const invoiceRow = invoiceItems.find(i => i.itemId === item.id);
      if (invoiceRow) {
        return { ...item, price: invoiceRow.price };
      }
      return item;
    });

    onUpdateDb({
      ...db,
      purchaseInvoices: [...db.purchaseInvoices, newInvoice],
      items: itemUpdates
    });

    // Clear builder states
    setInvoiceItems([]);
    setInvoiceNo('');
    setIsPurchaseFormOpen(false);
    alert('فاکتور خرید کالا با موفقیت ثبت گردید و آخرین قیمت خرید مرجع کالاها به‌روزرسانی شد.');
  };

  const removeInvoice = (id: string) => {
    askConfirm(
      'حذف فاکتور خرید',
      'آیا از حذف این فاکتور مطمئن هستید؟ این فرآیند رکوردهای این فاکتور فیزیکی را به صورت معکوس از انبار برمی‌گرداند.',
      () => {
        onUpdateDb({
          ...db,
          purchaseInvoices: db.purchaseInvoices.filter(p => p.id !== id)
        });
      }
    );
  };

  const exportPurchasesCSV = () => {
    const headers = ['کد فاکتور', 'تاریخ فاکتور', 'نام تامین کننده', 'کد حسابداری کالا', 'نام کالا', 'تعداد خرید', 'قیمت واحد', 'مجموع ریالی'];
    const rows: any[][] = [];
    
    purchases.forEach(p => {
      const supplierName = db.suppliers.find(s => s.id === p.supplierId)?.name || 'ناشناس';
      p.items.forEach(it => {
        const itemInfo = itemMap[it.itemId];
        if (!itemInfo) return;
        rows.push([
          p.invoiceNumber,
          p.date,
          supplierName,
          itemInfo.accountId,
          itemInfo.name,
          it.qty,
          it.price,
          it.qty * it.price
        ]);
      });
    });

    downloadCSV('Gatan_Purchase_Invoices_Detailed', headers, rows);
  };


  // Table-first form visibility toggles (unified with Customers module)
  const [isCategoryFormOpen, setIsCategoryFormOpen] = useState(false);
  const [isUnitFormOpen, setIsUnitFormOpen] = useState(false);
  const [isWarehouseFormOpen, setIsWarehouseFormOpen] = useState(false);

  // ==========================================
  // TAB 5: WAREHOUSE DEFINITIONS (تعریف انبارها)
  // ==========================================
  const warehouses = useMemo(
    () =>
      ensureGeneralWarehouseInList(
        (db.warehouses || []).filter(w => w.periodId === activePeriodId),
        activePeriodId
      ),
    [db.warehouses, activePeriodId]
  );
  const [newWhName, setNewWhName] = useState('');
  const [newWhCode, setNewWhCode] = useState('');
  const [newWhLocation, setNewWhLocation] = useState('');
  const [whSearch, setWhSearch] = useState('');
  const [editingWhId, setEditingWhId] = useState<string | null>(null);

  const searchedWarehouses = useMemo(() => {
    return warehouses.filter(w => 
      matchPersianString(w.name, whSearch) || 
      matchPersianString(w.code || '', whSearch) || 
      matchPersianString(w.location || '', whSearch)
    );
  }, [warehouses, whSearch]);

  const handleAddOrUpdateWarehouse = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWhName.trim()) {
      alert('لطفاً نام انبار را وارد کنید.');
      return;
    }

    const currentWhs = db.warehouses || [];
    let updatedWhs = [...currentWhs];

    if (editingWhId) {
      const existsInDb = updatedWhs.some(w => w.id === editingWhId);
      if (existsInDb) {
        updatedWhs = updatedWhs.map(w => w.id === editingWhId ? {
          ...w,
          name: newWhName.trim(),
          code: isGeneralWarehouse(w) ? GENERAL_WAREHOUSE_CODE : newWhCode.trim(),
          location: newWhLocation.trim()
        } : w);
      } else {
        updatedWhs.push({
          id: editingWhId,
          periodId: activePeriodId,
          name: newWhName.trim(),
          code: editingWhId === GENERAL_WAREHOUSE_CODE ? GENERAL_WAREHOUSE_CODE : newWhCode.trim(),
          location: newWhLocation.trim(),
          isActive: true,
        });
      }
      setEditingWhId(null);
    } else {
      const codeToUse = newWhCode.trim() || `WH-${warehouses.length + 1}`;
      if (
        codeToUse === GENERAL_WAREHOUSE_CODE ||
        currentWhs.some(w => w.periodId === activePeriodId && w.code?.trim().toLowerCase() === codeToUse.toLowerCase())
      ) {
        toast('کد انبار وارد شده تکراری یا رزرو شده برای انبار عمومی (کد ۰) است.', 'error');
        return;
      }

      const newWh = {
        id: nextSimpleId(currentWhs, 'wh'),
        periodId: activePeriodId,
        name: newWhName.trim(),
        code: codeToUse,
        location: newWhLocation.trim(),
        isActive: true
      };
      updatedWhs.push(newWh);
    }

    onUpdateDb({
      ...db,
      warehouses: updatedWhs
    });

    setNewWhName('');
    setNewWhCode('');
    setNewWhLocation('');
    setIsWarehouseFormOpen(false);
  };

  const handleDeleteWarehouse = (id: string, name: string) => {
    const target = warehouses.find(w => w.id === id);
    if (isGeneralWarehouse(target)) {
      toast('انبار عمومی (کد ۰) انبار پیش‌فرض سیستمی است و قابل حذف نیست.', 'error');
      return;
    }
    const usage = checkWarehouseUsage(db, { id, name, code: target?.code }, activePeriodId);
    if (usage.inUse) {
      toast(usage.message, 'error');
      return;
    }
    askConfirm(
      'حذف انبار',
      `آیا از حذف انبار "${name}" اطمینان دارید؟`,
      () => {
        const currentWhs = db.warehouses || [];
        const updatedWhs = currentWhs.filter(w => w.id !== id);
        onUpdateDb({
          ...db,
          warehouses: updatedWhs
        });
        toast(`انبار «${name}» حذف شد.`, 'info');
      }
    );
  };

  const handleEditWarehouse = (w: any) => {
    setEditingWhId(w.id);
    setNewWhName(w.name);
    setNewWhCode(w.code || '');
    setNewWhLocation(w.location || '');
    setIsWarehouseFormOpen(true);
  };

  const handleCancelWhEdit = () => {
    setEditingWhId(null);
    setNewWhName('');
    setNewWhCode('');
    setNewWhLocation('');
    setIsWarehouseFormOpen(false);
  };


  // ==========================================
  // TAB 4: INVENTORY AUDITS (انبارگردانی و شمارش)
  // ==========================================
  const latestAudit = useMemo(() => {
    if (audits.length === 0) return undefined;
    const normalizeDateKey = (dateStr?: string) => {
      const eng = toEnglishDigits(dateStr || '').trim();
      const parts = eng.split(/[\/\-]/).map(p => p.trim());
      if (parts.length === 3) {
        return `${parts[0].padStart(4, '0')}/${parts[1].padStart(2, '0')}/${parts[2].padStart(2, '0')}`;
      }
      return eng;
    };
    return audits.reduce(
      (best, curr, idx) => {
        const bestKey = normalizeDateKey(best.audit.date);
        const currKey = normalizeDateKey(curr.date);
        if (currKey > bestKey || (currKey === bestKey && idx > best.idx)) {
          return { audit: curr, idx };
        }
        return best;
      },
      { audit: audits[0], idx: 0 }
    ).audit;
  }, [audits]);

  const [selectedAuditId, setSelectedAuditId] = useState(latestAudit?.id || '');
  const [newAuditTitle, setNewAuditTitle] = useState('');
  const [newAuditDate, setNewAuditDate] = useState(getTodayJalali());
  const [newAuditType, setNewAuditType] = useState<'closing' | 'mid_period'>('closing');
  const [newAuditMonth, setNewAuditMonth] = useState<number>(() => {
    const parts = getTodayJalali().split('/');
    return Math.min(12, Math.max(1, Number(parts[1]) || 1));
  });
  const [countEntityKind, setCountEntityKind] = useState<'item' | 'product'>('item');
  const [countOpenRemainderQty, setCountOpenRemainderQty] = useState<number>(0);

  const periodFinishedProducts = useMemo(
    () =>
      (db.products || []).filter(
        (p) => (!p.periodId || p.periodId === activePeriodId) && !p.isWip
      ),
    [db.products, activePeriodId]
  );

  const productCountMap = useMemo(() => {
    const m: Record<string, (typeof periodFinishedProducts)[number]> = {};
    periodFinishedProducts.forEach((p) => {
      m[p.id] = p;
    });
    return m;
  }, [periodFinishedProducts]);

  // Exclude parent items that have sub-items (or pure wrapper parents) so stock is NEVER double-counted
  const countableRawItemsList = useMemo(
    () => activeItemsList.filter((i) => !i.isParentItem && !hasSubItems(activeItemsList, i.id)),
    [activeItemsList]
  );

  // Always default to the latest inventory audit when entering the stock count tab or switching period
  React.useEffect(() => {
    if (activeTab === 'inventory') {
      setSelectedAuditId(latestAudit?.id || '');
    }
  }, [activeTab, activePeriodId, latestAudit?.id]);

  // Input states for counting inside selected audit cycle
  const [countWarehouseFilter, setCountWarehouseFilter] = useState<string>('all');
  const [countingWarehouse, setCountingWarehouse] = useState<string>('all');
  const [countSearchQuery, setCountSearchQuery] = useState<string>('');
  const [countViewMode, setCountViewMode] = useState<'detailed' | 'aggregated'>('detailed');
  const [countPageSize, setCountPageSize] = useState<number | 'all'>(100);
  const [countPage, setCountPage] = useState<number>(1);
  
  // Specific count recording states
  const [countItemId, setCountItemId] = useState('');
  const [countUnitMode, setCountUnitMode] = useState<StockCountUnitMode>('purchase');
  const [countPacks, setCountPacks] = useState(0);
  const [countLoose, setCountLoose] = useState(0);
  const [countRecordWarehouse, setCountRecordWarehouse] = useState<string>('');
  const [countShelfLocation, setCountShelfLocation] = useState<string>('');
  const [countNotes, setCountNotes] = useState<string>('');
  const [editingCountId, setEditingCountId] = useState<string | null>(null);

  // Barcode Scanner Search in Stock Count Tab
  const [barcodeScanValue, setBarcodeScanValue] = useState<string>('');
  const [barcodeScanFeedback, setBarcodeScanFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [blankPrintWarehouse, setBlankPrintWarehouse] = useState<string>('all');
  const barcodeScanInputRef = useRef<HTMLInputElement>(null);
  const countPacksInputRef = useRef<HTMLInputElement>(null);
  const barcodeScanDebounceRef = useRef<number | null>(null);

  // Quick Edit Item Master full-screen view states (in Inventory Audit)
  const [isQuickEditItemModalOpen, setIsQuickEditItemModalOpen] = useState(false);
  const [quickEditItem, setQuickEditItem] = useState<Item | null>(null);
  const [showExtendedSpecsInQuickEdit, setShowExtendedSpecsInQuickEdit] = useState(false);

  const focusBarcodeScannerInput = () => {
    window.setTimeout(() => {
      if (barcodeScanInputRef.current) {
        barcodeScanInputRef.current.focus();
        barcodeScanInputRef.current.select();
      }
    }, 50);
  };

  // Auto-focus barcode search input upon entering inventory tab or switching active audit
  React.useEffect(() => {
    if (activeTab === 'inventory' && selectedAuditId) {
      focusBarcodeScannerInput();
    }
    return () => {
      if (barcodeScanDebounceRef.current) {
        window.clearTimeout(barcodeScanDebounceRef.current);
      }
    };
  }, [activeTab, selectedAuditId]);

  const countableItemsList = useMemo(() => {
    if (countingWarehouse === 'all') return activeItemsList;
    if (countingWarehouse === 'none') return activeItemsList.filter(i => !i.warehouse);
    return activeItemsList.filter(i => i.warehouse === countingWarehouse);
  }, [activeItemsList, countingWarehouse]);

  const activeAuditData = useMemo(() => {
    return audits.find(a => a.id === selectedAuditId);
  }, [audits, selectedAuditId]);

  const activeCounts = useMemo(() => {
    return counts.filter(c => c.auditId === selectedAuditId);
  }, [counts, selectedAuditId]);

  const countedWarehouses = useMemo(() => {
    const set = new Set<string>();
    activeCounts.forEach(c => {
      const raw = itemMap[c.itemId];
      const wh = (c.warehouse || raw?.warehouse || '').trim();
      if (wh) {
        set.add(wh);
      } else {
        set.add('فاقد انبار مشخص');
      }
    });
    return Array.from(set);
  }, [activeCounts, itemMap]);

  // Aggregated counts per item: sums fullPackages, looseQty, totalCalculatedQty, and value into a single row per item
  const aggregatedCounts = useMemo(() => {
    const map = new Map<string, {
      itemId: string;
      itemObj: Item | undefined;
      totalPackages: number;
      totalLooseQty: number;
      totalCalculatedQty: number;
      totalValue: number;
      warehouses: string[];
      recordsCount: number;
      countIds: string[];
    }>();

    activeCounts.forEach(c => {
      const itemObj = itemMap[c.itemId];
      const wh = (c.warehouse || itemObj?.warehouse || 'فاقد انبار مشخص').trim();
      
      const existing = map.get(c.itemId);
      if (existing) {
        existing.totalPackages += (c.fullPackages || 0);
        existing.totalLooseQty += (c.looseQty || 0);
        existing.totalCalculatedQty += (c.totalCalculatedQty || 0);
        existing.totalValue += (c.value || 0);
        if (wh && !existing.warehouses.includes(wh)) {
          existing.warehouses.push(wh);
        }
        existing.recordsCount += 1;
        existing.countIds.push(c.id);
      } else {
        map.set(c.itemId, {
          itemId: c.itemId,
          itemObj,
          totalPackages: c.fullPackages || 0,
          totalLooseQty: c.looseQty || 0,
          totalCalculatedQty: c.totalCalculatedQty || 0,
          totalValue: c.value || 0,
          warehouses: wh ? [wh] : [],
          recordsCount: 1,
          countIds: [c.id]
        });
      }
    });

    const result = Array.from(map.values());
    result.forEach(item => {
      item.totalValue = roundTo2Decimals(item.totalValue);
      item.totalCalculatedQty = roundTo2Decimals(item.totalCalculatedQty);
    });
    return result;
  }, [activeCounts, itemMap]);

  const handleSetAuditStatus = useCallback(
    (nextStatus: 'draft' | 'approved') => {
      if (!activeAuditData) return;
      if (activeAuditData.status === 'adjusted') {
        toast('سند سرک/کسری این انبارگردانی صادر و قفل شده است.', 'warning');
        return;
      }
      if (nextStatus === 'approved' && aggregatedCounts.length === 0) {
        toast('قبل از تأیید انبارگردانی، حداقل یک ردیف شمارش ثبت کنید.', 'warning');
        return;
      }
      const updatedAudits = db.stockCountAudits.map((a) =>
        a.id === activeAuditData.id
          ? {
              ...a,
              status: nextStatus,
              approvedAt: nextStatus === 'approved' ? getTodayJalali() : undefined,
            }
          : a
      );
      onUpdateDb({ ...db, stockCountAudits: updatedAudits });
      toast(
        nextStatus === 'approved'
          ? 'انبارگردانی تأیید شد. اکنون امکان صدور سند سرک/کسری انبار و سند حسابداری فعال است.'
          : 'انبارگردانی به حالت پیش‌نویس بازگردانده شد.',
        'success'
      );
    },
    [activeAuditData, aggregatedCounts.length, db, onUpdateDb, toast]
  );

  const handleSyncAuditToOfficialInventory = useCallback(() => {
    if (!activeAuditData || aggregatedCounts.length === 0 || officialCountBusy) return;
    if (activeAuditData.status !== 'approved') {
      toast(
        activeAuditData.status === 'adjusted'
          ? 'سند سرک و کسری این انبارگردانی قبلاً صادر و قفل شده است.'
          : 'ابتدا باید انبارگردانی را تأیید کنید تا امکان صدور سند سرک/کسری و سند حسابداری فعال شود.',
        'warning'
      );
      return;
    }
    const whObj = erpWarehouses.find((w) => w.id === officialCountWarehouseId);
    const whLabel =
      whObj?.name ||
      (officialCountWarehouseId === 'wh_finished'
        ? 'انبار محصول نهایی'
        : officialCountWarehouseId === 'wh_pos'
          ? 'انبار فروش'
          : 'انبار مواد اولیه');

    askConfirm(
      'صدور سند سرک/کسری انبار و سند حسابداری متناظر',
      `آیا مقادیر تجمیعی ${toPersianDigits(aggregatedCounts.length)} قلم کالا از انبارگردانی تأییدشده «${activeAuditData.title}» به‌عنوان موجودی واقعی در «${whLabel}» اعمال و سند سرک/کسری در کارتکس${officialCountPostToGl ? ' و سند حسابداری تعدیل' : ''} صادر شود؟ پس از صدور، این انبارگردانی قفل خواهد شد.`,
      async () => {
        setOfficialCountBusy(true);
        setOfficialCountReport(null);
        let adjusted = 0;
        let unchanged = 0;
        let failed = 0;
        const errors: string[] = [];

        for (const row of aggregatedCounts) {
          const itemObj = row.itemObj;
          if (!itemObj) {
            failed += 1;
            errors.push(`شناسه کالا یافت نشد (${row.itemId})`);
            continue;
          }
          try {
            const res = await postUnitStockCountApi(
              activePeriodId,
              {
                itemKind: 'item',
                itemId: itemObj.id,
                itemCode: itemObj.code || '',
                itemName: itemObj.name,
                warehouseId: officialCountWarehouseId,
                warehouseName: whLabel,
                enteredQty: row.totalCalculatedQty,
                enteredUnit: itemObj.unit || 'کیلو',
                conversionFactor: 1,
                baseUnit: itemObj.unit || 'کیلو',
                unitCostRial: Math.max(0, Math.round(itemObj.price || 0)),
                effectiveDate: activeAuditData.date || getTodayJalali(),
                reason: `سند سرک/کسری انبارگردانی تأییدشده: ${activeAuditData.title}`,
                postToGl: officialCountPostToGl,
              },
              activeBranchId
            );
            if (Math.abs(res.varianceQty || 0) > 0.0001) {
              adjusted += 1;
            } else {
              unchanged += 1;
            }
          } catch (err: any) {
            failed += 1;
            errors.push(`${itemObj.name}: ${err?.message || 'خطا در ثبت تعدیل'}`);
          }
        }

        const summaryText = `کل ${toPersianDigits(aggregatedCounts.length)} قلم · ${toPersianDigits(adjusted)} تعدیل سرک/کسری · ${toPersianDigits(unchanged)} مطابق سیستم`;
        setOfficialCountReport({
          total: aggregatedCounts.length,
          adjusted,
          unchanged,
          failed,
          errors: errors.slice(0, 8),
        });
        setOfficialCountBusy(false);
        if (failed === 0) {
          const lockedAudits = db.stockCountAudits.map((a) =>
            a.id === activeAuditData.id
              ? {
                  ...a,
                  status: 'adjusted' as const,
                  adjustedAt: getTodayJalali(),
                  adjustedWarehouseId: officialCountWarehouseId,
                  adjustedSummary: summaryText,
                }
              : a
          );
          onUpdateDb({ ...db, stockCountAudits: lockedAudits });
          toast(
            `سند سرک/کسری و تعدیل رسمی صادر و انبارگردانی قفل شد: ${summaryText}`,
            'success'
          );
        } else {
          toast(
            `ثبت تعدیل با ${toPersianDigits(failed)} خطا به پایان رسید (${toPersianDigits(adjusted)} قلم تعدیل شد).`,
            'warning'
          );
        }
      }
    );
  }, [
    activeAuditData,
    activeBranchId,
    activePeriodId,
    aggregatedCounts,
    db,
    erpWarehouses,
    officialCountBusy,
    officialCountPostToGl,
    officialCountWarehouseId,
    onUpdateDb,
    toast,
  ]);

  // Filtered detailed counts for active table view
  const filteredActiveCounts = useMemo(() => {
    let result = activeCounts;

    if (countWarehouseFilter !== 'all') {
      result = result.filter(c => {
        const raw = itemMap[c.itemId];
        const wh = (c.warehouse || raw?.warehouse || 'فاقد انبار مشخص').trim();
        return wh === countWarehouseFilter;
      });
    }

    if (countSearchQuery.trim()) {
      const q = countSearchQuery.trim();
      result = result.filter(c => {
        const isProd = c.entityKind === 'product';
        const raw = isProd ? undefined : itemMap[c.itemId];
        const prod = isProd ? productCountMap[c.itemId] : undefined;
        const wh = c.warehouse || raw?.warehouse || '';
        const cat = raw ? categoryMap[raw.categoryId] || '' : '';
        return (
          matchPersianString(prod?.name || raw?.name || '', q) ||
          matchPersianString(prod?.code || raw?.code || '', q) ||
          matchPersianString(raw?.accountId || '', q) ||
          matchPersianString(raw?.barcode || '', q) ||
          matchPersianString(raw?.systemBarcode || '', q) ||
          matchPersianString(wh, q) ||
          matchPersianString(cat, q) ||
          matchPersianString(c.shelfLocation || '', q) ||
          matchPersianString(c.notes || '', q)
        );
      });
    }

    return result;
  }, [activeCounts, countWarehouseFilter, countSearchQuery, itemMap, categoryMap]);

  // Filtered aggregated counts for aggregated table view
  const filteredAggregatedCounts = useMemo(() => {
    let result = aggregatedCounts;

    if (countWarehouseFilter !== 'all') {
      result = result.filter(item => item.warehouses.includes(countWarehouseFilter));
    }

    if (countSearchQuery.trim()) {
      const q = countSearchQuery.trim();
      result = result.filter(item => {
        const raw = item.itemObj;
        const whStr = item.warehouses.join(' ');
        const cat = raw ? categoryMap[raw.categoryId] || '' : '';
        return (
          matchPersianString(raw?.name || '', q) ||
          matchPersianString(raw?.code || '', q) ||
          matchPersianString(raw?.accountId || '', q) ||
          matchPersianString(raw?.barcode || '', q) ||
          matchPersianString(raw?.systemBarcode || '', q) ||
          matchPersianString(whStr, q) ||
          matchPersianString(cat, q)
        );
      });
    }

    return result;
  }, [aggregatedCounts, countWarehouseFilter, countSearchQuery, categoryMap]);

  // Reset count page on search, view mode or audit change
  React.useEffect(() => {
    setCountPage(1);
  }, [countSearchQuery, countViewMode, selectedAuditId]);

  // Paginated detailed counts
  const paginatedActiveCounts = useMemo(() => {
    if (countPageSize === 'all') return filteredActiveCounts;
    const start = (countPage - 1) * countPageSize;
    return filteredActiveCounts.slice(start, start + countPageSize);
  }, [filteredActiveCounts, countPage, countPageSize]);

  // Paginated aggregated counts
  const paginatedAggregatedCounts = useMemo(() => {
    if (countPageSize === 'all') return filteredAggregatedCounts;
    const start = (countPage - 1) * countPageSize;
    return filteredAggregatedCounts.slice(start, start + countPageSize);
  }, [filteredAggregatedCounts, countPage, countPageSize]);

  const auditValuation = useMemo(() => {
    let tot = 0;
    activeCounts.forEach(c => tot += (c.value || 0));
    return roundTo2Decimals(tot);
  }, [activeCounts]);

  const selectedCountItemData = useMemo(() => {
    if (countEntityKind === 'product') return undefined;
    return activeItemsList.find(i => i.id === countItemId);
  }, [activeItemsList, countItemId, countEntityKind]);

  const selectedCountProductData = useMemo(() => {
    if (countEntityKind !== 'product') return undefined;
    return productCountMap[countItemId];
  }, [productCountMap, countItemId, countEntityKind]);

  const calculatedLiveCountVal = useMemo(() => {
    if (countEntityKind === 'product') {
      if (!selectedCountProductData) return { qty: 0, val: 0 };
      const qty = roundTo2Decimals(Math.max(0, Number(countPacks || 0)) + Math.max(0, Number(countLoose || 0)));
      const unitP = Number(selectedCountProductData.salePrice || selectedCountProductData.approvedPrice || 0);
      return { qty, val: roundTo2Decimals(qty * unitP) };
    }
    if (!selectedCountItemData) return { qty: 0, val: 0 };
    const baseQty = calculateStockCountQuantity(selectedCountItemData, countPacks, countLoose, countUnitMode);
    const openRem = countUnitMode === 'purchase' ? Math.max(0, Number(countOpenRemainderQty || 0)) : 0;
    const roundedQty = roundTo2Decimals(baseQty + openRem);
    const val = roundTo2Decimals(roundedQty * (selectedCountItemData.price || 0));
    return { qty: roundedQty, val };
  }, [countEntityKind, selectedCountProductData, selectedCountItemData, countPacks, countLoose, countUnitMode, countOpenRemainderQty]);

  const createNewAudit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAuditTitle.trim()) return;
    if (!newAuditDate.trim()) {
      toast('لطفاً تاریخ ثبتی انبارگردانی را از تقویم شمسی انتخاب نمایید.', 'warning');
      return;
    }
    const parsedYear = Number(toEnglishDigits(newAuditDate).split('/')[0]) || 1405;
    const allocatedAuditNo = await allocateNextDocNumber(
      'stock_count_audit',
      activePeriodId,
      (db.stockCountAudits || []).filter((a) => a.periodId === activePeriodId).map((a) => a.auditNo)
    );

    const newAuditObj: StockCountAudit = {
      id: nextSimpleId(db.stockCountAudits, 'aud'),
      auditNo: allocatedAuditNo,
      periodId: activePeriodId,
      title: newAuditTitle.trim(),
      date: newAuditDate,
      auditType: newAuditType,
      jalaliYear: newAuditType === 'closing' ? parsedYear : undefined,
      jalaliMonth: newAuditType === 'closing' ? newAuditMonth : undefined,
    };

    onUpdateDb({
      ...db,
      stockCountAudits: [...db.stockCountAudits, newAuditObj]
    });
    setNewAuditTitle('');
    setSelectedAuditId(newAuditObj.id);
  };

  const handleStartEditCount = (count: StockCount) => {
    const isProd = count.entityKind === 'product';
    const raw = isProd ? undefined : itemMap[count.itemId];
    setEditingCountId(count.id);
    setCountEntityKind(isProd ? 'product' : 'item');
    setCountItemId(count.itemId);
    setCountUnitMode(count.countUnitMode || (isProd ? 'primary' : 'purchase'));
    setCountPacks(count.fullPackages || 0);
    setCountLoose(count.looseQty || 0);
    setCountOpenRemainderQty(Number(count.openPackageRemainderQty || 0));
    setCountRecordWarehouse(count.warehouse || raw?.warehouse || '');
    setCountShelfLocation(count.shelfLocation || '');
    setCountNotes(count.notes || '');

    // Scroll smoothly to counting form
    const formCard = document.getElementById('stock-count-form-card');
    if (formCard) {
      formCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  const selectMatchedBarcodeItem = (matched: Item) => {
    if (barcodeScanDebounceRef.current) {
      window.clearTimeout(barcodeScanDebounceRef.current);
      barcodeScanDebounceRef.current = null;
    }
    setCountItemId(matched.id);
    if (matched.warehouse) {
      setCountRecordWarehouse(matched.warehouse);
    }
    setBarcodeScanValue('');
    setBarcodeScanFeedback(null);
    window.setTimeout(() => {
      if (countPacksInputRef.current) {
        countPacksInputRef.current.focus();
        countPacksInputRef.current.select();
      }
    }, 90);
  };

  const handleBarcodeScanSubmit = (rawOverride?: string) => {
    if (barcodeScanDebounceRef.current) {
      window.clearTimeout(barcodeScanDebounceRef.current);
      barcodeScanDebounceRef.current = null;
    }
    const raw = (rawOverride !== undefined ? rawOverride : barcodeScanValue);
    const normalized = toEnglishDigits(raw || '').trim();
    if (!normalized) {
      focusBarcodeScannerInput();
      return;
    }

    const lower = normalized.toLowerCase();
    // Priority match: exact systemBarcode -> exact item barcode -> exact item code
    let matched =
      activeItemsList.find(i => toEnglishDigits(i.systemBarcode || '').trim().toLowerCase() === lower) ||
      activeItemsList.find(i => toEnglishDigits(i.barcode || '').trim().toLowerCase() === lower) ||
      activeItemsList.find(i => toEnglishDigits(i.code || '').trim().toLowerCase() === lower);

    // Fallback: unique partial match on systemBarcode or barcode
    if (!matched) {
      const partials = activeItemsList.filter(i =>
        toEnglishDigits(i.systemBarcode || '').trim().toLowerCase().includes(lower) ||
        toEnglishDigits(i.barcode || '').trim().toLowerCase().includes(lower)
      );
      if (partials.length === 1) {
        matched = partials[0];
      }
    }

    if (matched) {
      selectMatchedBarcodeItem(matched);
    } else {
      setBarcodeScanFeedback({
        type: 'error',
        text: `کالایی با بارکد شناسه سیستمی یا بارکد کالا «${toPersianDigits(normalized)}» یافت نشد.`
      });
      focusBarcodeScannerInput();
    }
  };

  const handleBarcodeInputChange = (rawVal: string) => {
    setBarcodeScanValue(rawVal);
    if (barcodeScanFeedback) setBarcodeScanFeedback(null);

    if (barcodeScanDebounceRef.current) {
      window.clearTimeout(barcodeScanDebounceRef.current);
      barcodeScanDebounceRef.current = null;
    }

    const normalized = toEnglishDigits(rawVal || '').trim();
    if (!normalized) return;

    const lower = normalized.toLowerCase();
    // Immediate auto-selection on exact systemBarcode or barcode match when no longer barcode shares this prefix
    const exactBarcodeMatch =
      activeItemsList.find(i => toEnglishDigits(i.systemBarcode || '').trim().toLowerCase() === lower) ||
      activeItemsList.find(i => toEnglishDigits(i.barcode || '').trim().toLowerCase() === lower);

    if (exactBarcodeMatch) {
      const hasLongerPrefixCollision = activeItemsList.some(i => {
        if (i.id === exactBarcodeMatch.id) return false;
        const sys = toEnglishDigits(i.systemBarcode || '').trim().toLowerCase();
        const bar = toEnglishDigits(i.barcode || '').trim().toLowerCase();
        return (sys.length > lower.length && sys.startsWith(lower)) || (bar.length > lower.length && bar.startsWith(lower));
      });
      if (!hasLongerPrefixCollision) {
        selectMatchedBarcodeItem(exactBarcodeMatch);
        return;
      }
    }

    // Automatically evaluate after short pause (supports scanners without Enter & manual entry without clicking any button)
    barcodeScanDebounceRef.current = window.setTimeout(() => {
      handleBarcodeScanSubmit(rawVal);
    }, 450);
  };

  const handleCancelEditCount = () => {
    setEditingCountId(null);
    setCountItemId('');
    setCountUnitMode('purchase');
    setCountPacks(0);
    setCountLoose(0);
    setCountRecordWarehouse('');
    setCountShelfLocation('');
    setCountNotes('');
    setBarcodeScanValue('');
    setBarcodeScanFeedback(null);
    focusBarcodeScannerInput();
  };

  const handleAddOrUpdateCount = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAuditId) {
      toast('ابتدا یک دوره انبارگردانی معتبر را انتخاب یا ایجاد نمایید.', 'warning');
      return;
    }
    if (activeAuditData?.status === 'approved' || activeAuditData?.status === 'adjusted') {
      toast('این دوره انبارگردانی تأیید/قفل شده است و امکان افزودن یا ویرایش ردیف شمارش وجود ندارد.', 'warning');
      return;
    }
    if (!countItemId) {
      toast('نام کالا را جهت شمارش انتخاب کنید.', 'warning');
      focusBarcodeScannerInput();
      return;
    }

    const { qty, val } = calculatedLiveCountVal;
    const roundedQty = roundTo2Decimals(qty);
    const roundedVal = roundTo2Decimals(val);
    let updatedCounts = [...db.stockCounts];
    const resolvedWarehouse = countRecordWarehouse.trim() || selectedCountItemData?.warehouse || (countingWarehouse !== 'all' && countingWarehouse !== 'none' ? countingWarehouse : '');

    if (editingCountId) {
      // Update specific existing count record
      updatedCounts = updatedCounts.map(c => c.id === editingCountId ? {
        ...c,
        entityKind: countEntityKind,
        itemId: countItemId,
        countUnitMode: countEntityKind === 'product' ? 'primary' : countUnitMode,
        fullPackages: countPacks,
        looseQty: countLoose,
        openPackageRemainderQty: countEntityKind === 'item' && countUnitMode === 'purchase' ? Math.max(0, Number(countOpenRemainderQty || 0)) : 0,
        totalCalculatedQty: roundedQty,
        value: roundedVal,
        warehouse: resolvedWarehouse,
        shelfLocation: countShelfLocation.trim(),
        notes: countNotes.trim()
      } : c);
      setEditingCountId(null);
    } else {
      // Add a distinct record for this count (allows recording same item in different warehouses or locations without overwriting)
      updatedCounts.push({
        id: nextSimpleId(db.stockCounts, 'sc'),
        auditId: selectedAuditId,
        periodId: activePeriodId,
        entityKind: countEntityKind,
        itemId: countItemId,
        countUnitMode: countEntityKind === 'product' ? 'primary' : countUnitMode,
        fullPackages: countPacks,
        looseQty: countLoose,
        openPackageRemainderQty: countEntityKind === 'item' && countUnitMode === 'purchase' ? Math.max(0, Number(countOpenRemainderQty || 0)) : 0,
        totalCalculatedQty: roundedQty,
        value: roundedVal,
        warehouse: resolvedWarehouse,
        shelfLocation: countShelfLocation.trim(),
        notes: countNotes.trim(),
        countDate: getTodayJalali()
      });
    }

    onUpdateDb({ ...db, stockCounts: updatedCounts });
    
    // Clear item selector and inputs, then immediately re-focus barcode scanner input
    setCountItemId('');
    setCountUnitMode(countEntityKind === 'product' ? 'primary' : 'purchase');
    setCountPacks(0);
    setCountLoose(0);
    setCountOpenRemainderQty(0);
    setCountRecordWarehouse('');
    setCountShelfLocation('');
    setCountNotes('');
    setBarcodeScanValue('');
    setBarcodeScanFeedback(null);
    focusBarcodeScannerInput();
  };

  const deleteCount = (id: string) => {
    askConfirm(
      'حذف شمارش کالا',
      'آیا مایل به حذف این رکورد شمارش کالا در انبارگردانی هستید؟',
      () => {
        onUpdateDb({
          ...db,
          stockCounts: db.stockCounts.filter(c => c.id !== id)
        });
        if (editingCountId === id) {
          handleCancelEditCount();
        }
      }
    );
  };

  // Quick edit item master handlers
  const openQuickEditItem = (item: Item) => {
    setQuickEditItem({ ...item });
    setShowExtendedSpecsInQuickEdit(false);
    setIsQuickEditItemModalOpen(true);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const closeQuickEditItem = () => {
    setIsQuickEditItemModalOpen(false);
    setQuickEditItem(null);
    setShowExtendedSpecsInQuickEdit(false);
  };

  const handleSaveQuickEditItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickEditItem) return;
    if (!quickEditItem.name.trim() || !quickEditItem.code.trim()) {
      alert('لطفاً نام کالا و کد سیستم کالا را به طور کامل وارد نمایید.');
      return;
    }

    const updatedItem: Item = {
      ...quickEditItem,
      name: quickEditItem.name.trim(),
      code: quickEditItem.code.trim(),
      accountId: (quickEditItem.accountId || '').trim(),
      barcode: (quickEditItem.barcode || '').trim(),
      systemBarcode: toEnglishDigits(quickEditItem.systemBarcode || '').trim() || undefined,
      qtyPerPackage: Math.max(0.001, parseNumber(quickEditItem.qtyPerPackage) || 1),
      weightPerPackage: Math.max(0.001, parseNumber(quickEditItem.weightPerPackage) || 1),
      packWeight: Math.max(0.001, parseNumber(quickEditItem.packWeight) || 1),
      price: Math.max(0, parseNumber(quickEditItem.price) || 0),
      reorderThreshold: Math.max(0, parseNumber(quickEditItem.reorderThreshold) || 0)
    };

    // 1. Update items in catalog
    const updatedItems = db.items.map(i => i.id === updatedItem.id ? updatedItem : i);

    // 2. Synchronize all existing stock counts for this item so quantities and values update automatically
    const updatedStockCounts = db.stockCounts.map(c => {
      if (c.itemId === updatedItem.id) {
        const newQty = calculateStockCountQuantity(updatedItem, c.fullPackages || 0, c.looseQty || 0, c.countUnitMode || 'purchase');
        const newVal = roundTo2Decimals(newQty * updatedItem.price);
        return {
          ...c,
          totalCalculatedQty: newQty,
          value: newVal
        };
      }
      return c;
    });

    onUpdateDb({
      ...db,
      items: updatedItems,
      stockCounts: updatedStockCounts
    });

    closeQuickEditItem();
  };

  const clearAllPurchases = () => {
    askConfirm(
      'حذف گروهی فاکتورها',
      'آیا از حذف کلی تمامی فاکتورهای خرید ثبت شده در این دوره جاری انبار کالاها اطمینان دارید؟ این فرآیند تمام رکوردهای خرید را پاک می‌کند.',
      () => {
        const remainingPurchases = db.purchaseInvoices.filter(p => p.periodId !== activePeriodId);
        onUpdateDb({ ...db, purchaseInvoices: remainingPurchases });
      }
    );
  };

  const clearAllCounts = () => {
    if (!selectedAuditId) {
      alert('لطفاً ابتدا یک چرخه یا دوره انبارگردانی انتخاب کنید.');
      return;
    }
    askConfirm(
      'حذف همگانی شمارش‌ها',
      'آیا مایلید تمامی رکوردهای شمارش کالا در این چرخه انبارگردانی به صورت یکجا حذف شوند؟',
      () => {
        const remainingCounts = db.stockCounts.filter(c => c.auditId !== selectedAuditId);
        onUpdateDb({ ...db, stockCounts: remainingCounts });
        handleCancelEditCount();
      }
    );
  };

  const clearAllAudits = () => {
    askConfirm(
      'حذف کلی چرخه‌های انبارگردانی',
      'آیا از حذف کلی تمام چرخه‌ها و رکوردهای انبارگردانی و شمارش‌های تابعه آن‌ها در این دوره مالی اطمینان دارید؟',
      () => {
        const remainingAudits = db.stockCountAudits.filter(a => a.periodId !== activePeriodId);
        const remainingCounts = db.stockCounts.filter(c => c.periodId !== activePeriodId);
        onUpdateDb({
          ...db,
          stockCountAudits: remainingAudits,
          stockCounts: remainingCounts
        });
        handleCancelEditCount();
      }
    );
  };

  // Export CSV: aggregates counts for same item across count instances into a single row
  const exportAuditsCSV = () => {
    const headers = ['کد کالا', 'کد حسابداری', 'نام کالا', 'دسته‌بندی', 'دفعات ثبت شمارش', 'نوع بسته‌بندی', 'واحد سنجش', 'جمع بسته‌های کامل', 'جمع مقدار فله', 'مجموع حجم شمارش شده', 'قیمت پایه (ریال)', 'ارزش ریالی نهایی'];
    const rows = aggregatedCounts.map(agg => {
      const itemObj = agg.itemObj || { code: '-', accountId: '-', name: 'ناشناخته', price: 0, packageType: '-', unit: 'عدد', categoryId: '' };
      return [
        itemObj.code,
        itemObj.accountId || '-',
        itemObj.name,
        categoryMap[itemObj.categoryId] || 'مشترک',
        `${agg.recordsCount} نوبت ثبت`,
        itemObj.packageType || 'بسته',
        itemObj.unit || 'عدد',
        agg.totalPackages,
        agg.totalLooseQty,
        roundTo2Decimals(agg.totalCalculatedQty),
        itemObj.price,
        roundTo2Decimals(agg.totalValue || 0)
      ];
    });
    downloadCSV('Gatan_Audit_Report_Aggregated', headers, rows);
  };

  // Export XLSX: native Excel workbook with aggregated values per item
  const exportAuditsXLSX = async () => {
    if (aggregatedCounts.length === 0) {
      alert('هیچ اطلاعات شمارشی جهت خروجی اکسل در این دوره یافت نشد.');
      return;
    }
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const data = aggregatedCounts.map((agg, idx) => {
      const itemObj = agg.itemObj || { code: '-', accountId: '-', name: 'ناشناخته', price: 0, packageType: '-', unit: 'عدد', categoryId: '', warehouse: 'انبار اصلی' };
      return {
        'ردیف': idx + 1,
        'کد کالا': itemObj.code,
        'کد حسابداری': itemObj.accountId || '',
        'نام کالا / مواد اولیه': itemObj.name,
        'دسته‌بندی': categoryMap[itemObj.categoryId] || 'عمومی',
        'انبار': agg.warehouses.length > 0 ? agg.warehouses.join('، ') : (itemObj.warehouse || 'انبار اصلی'),
        'قفسه / جایگاه': '',
        'تعداد بسته‌های کامل': agg.totalPackages,
        'مقدار جزئی / فله': agg.totalLooseQty,
        'مجموع حجم شمارش شده': roundTo2Decimals(agg.totalCalculatedQty),
        'قیمت واحد (ریال)': itemObj.price,
        'ارزش ریالی نهایی': roundTo2Decimals(agg.totalValue),
        'توضیحات': `${agg.recordsCount} نوبت ثبت`
      };
    });
    const ws = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(wb, ws, 'انبارگردانی تجمیعی');
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([wbout], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const todayStr = getTodayJalali().replace(/\//g, '-');
    link.download = `Gatan_Stock_Count_Audit_Aggregated_${todayStr}.xlsx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const auditFileInputRef = React.useRef<HTMLInputElement | null>(null);

  // Export Stock Count Template for Excel
  const exportStockCountTemplateXLSX = async () => {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const periodItems = db.items.filter(i => i.periodId === activePeriodId && i.isActive !== false);
    const data = periodItems.map((item, idx) => ({
      'ردیف': idx + 1,
      'کد کالا': item.code || '',
      'کد حسابداری': item.accountId || '',
      'نام کالا / مواد اولیه': item.name || '',
      'انبار': item.warehouse || '',
      'واحد شمارش': 'واحد خرید',
      'تعداد بسته‌های کامل': 0,
      'مقدار جزئی / فله': 0,
      'قفسه / جایگاه': '',
      'توضیحات': ''
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(wb, ws, 'قالب انبارگردانی');
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([wbout], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Stock_Count_Audit_Template_${activePeriodId}.xlsx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // Import Stock Counts from Excel / CSV
  const importAuditsExcel = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!selectedAuditId) {
      alert('لطفاً ابتدا یک دوره انبارگردانی فعال را انتخاب یا ایجاد نمایید.');
      if (e.target) e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = async (event) => {
      const buffer = event.target?.result as ArrayBuffer;
      if (!buffer) return;

      try {
        const XLSX = await import('xlsx');
        const wb = XLSX.read(buffer, { type: 'array' });
        const sheetName = wb.SheetNames[0];
        if (!sheetName) {
          alert('فایل اکسل فاقد شیت معتبر می‌باشد.');
          return;
        }
        const sheet = wb.Sheets[sheetName];
        const rawRows: any[] = XLSX.utils.sheet_to_json(sheet);
        if (!rawRows || rawRows.length === 0) {
          alert('هیچ سطری در فایل اکسل یافت نشد.');
          return;
        }

        const items = db.items.filter(i => i.periodId === activePeriodId);
        const existingCounts = [...(db.stockCounts || [])];
        const genScId = createSimpleIdGenerator(existingCounts, 'sc');
        let importCount = 0;
        let updateCount = 0;

        rawRows.forEach((r, idx) => {
          const codeVal = String(r['کد کالا'] || r['کد'] || r['code'] || r['itemCode'] || '').trim();
          const accountIdVal = String(r['کد حسابداری'] || r['accountId'] || '').trim();
          const itemNameVal = String(r['نام کالا / مواد اولیه'] || r['نام کالا'] || r['نام'] || r['name'] || '').trim();
          
          if (!codeVal && !accountIdVal && !itemNameVal) return;

          let matchedItem = items.find(i => 
            (codeVal && i.code && toEnglishDigits(i.code).trim() === toEnglishDigits(codeVal).trim()) ||
            (accountIdVal && i.accountId && toEnglishDigits(i.accountId).trim() === toEnglishDigits(accountIdVal).trim())
          );
          if (!matchedItem && itemNameVal) {
            matchedItem = items.find(i => i.name && matchPersianString(i.name, itemNameVal));
          }
          if (!matchedItem) return;

          const rowCountUnitMode = parseStockCountUnitModeFromExcel(
            r['واحد شمارش'] ??
            r['نوع واحد شمارش'] ??
            r['واحد شمارش (خرید/اصلی)'] ??
            r['countUnitMode']
          );

          const fullPacks = parseNumber(
            r['تعداد بسته‌های کامل'] ?? 
            r['جمع بسته‌های کامل'] ?? 
            r['تعداد بسته'] ?? 
            r['تعداد کامل'] ?? 
            r['کیلو کامل'] ?? 
            r['fullPackages'] ?? 
            r['packages'] ?? 
            r['بسته'] ?? 
            0
          );

          const loose = parseNumber(
            r['مقدار جزئی / فله'] ?? 
            r['جمع فله / جزئی'] ?? 
            r['مقدار جزئی'] ?? 
            r['تعداد جزئی'] ?? 
            r['مقدار فله'] ?? 
            r['looseQty'] ?? 
            r['loose'] ?? 
            r['فله'] ?? 
            r['جزئی'] ?? 
            0
          );

          const wh = String(r['انبار'] || r['warehouse'] || matchedItem.warehouse || '').trim();
          const shelf = String(r['قفسه / جایگاه'] || r['shelfLocation'] || r['shelf'] || '').trim();
          const notes = String(r['توضیحات'] || r['notes'] || '').trim();

          const totalCalc = calculateStockCountQuantity(matchedItem, fullPacks, loose, rowCountUnitMode);
          const price = matchedItem.price || 0;
          const val = roundTo2Decimals(totalCalc * price);

          const existingIdx = existingCounts.findIndex(c => c.auditId === selectedAuditId && c.periodId === activePeriodId && c.itemId === matchedItem.id && (!wh || c.warehouse === wh));

          if (existingIdx >= 0) {
            existingCounts[existingIdx] = {
              ...existingCounts[existingIdx],
              countUnitMode: rowCountUnitMode,
              fullPackages: fullPacks,
              looseQty: loose,
              totalCalculatedQty: totalCalc,
              value: val,
              warehouse: wh || existingCounts[existingIdx].warehouse,
              shelfLocation: shelf || existingCounts[existingIdx].shelfLocation,
              notes: notes || existingCounts[existingIdx].notes,
              countDate: getTodayJalali()
            };
            updateCount++;
          } else {
            const newCount: StockCount = {
              id: genScId(),
              auditId: selectedAuditId,
              periodId: activePeriodId,
              itemId: matchedItem.id,
              countUnitMode: rowCountUnitMode,
              fullPackages: fullPacks,
              looseQty: loose,
              totalCalculatedQty: totalCalc,
              value: val,
              warehouse: wh || 'انبار اصلی',
              shelfLocation: shelf,
              countDate: getTodayJalali(),
              notes: notes
            };
            existingCounts.push(newCount);
            importCount++;
          }
        });

        onUpdateDb({
          ...db,
          stockCounts: existingCounts
        });

        alert(`عملیات ورود از اکسل انبارگردانی با موفقیت انجام شد:\n- ${toPersianDigits(importCount)} رکورد شمارش جدید ثبت گردید.\n- ${toPersianDigits(updateCount)} رکورد شمارش موجود به‌روزرسانی شد.`);
        if (auditFileInputRef.current) auditFileInputRef.current.value = '';
      } catch (err) {
        console.error('Error importing stock counts Excel:', err);
        alert('خطا در خواندن فایل اکسل. لطفاً از صحت فرمت فایل اطمینان حاصل فرمایید.');
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // Professional Print Report: aggregates multiple warehouse counts for the same item into ONE single row with scannable system barcode
  const printAuditReport = () => {
    const auditObj = db.stockCountAudits.find(a => a.id === selectedAuditId);
    const auditTitle = auditObj ? auditObj.title : 'گزارش تجمیعی شمارش فیزیکی انبارگردانی';
    const periodObj = db.periods.find(p => p.id === activePeriodId);
    const periodName = periodObj ? periodObj.name : 'دوره جاری';

    // Support printing filtered warehouse or full inventory
    const itemsToPrint = countWarehouseFilter === 'all' ? aggregatedCounts : filteredAggregatedCounts;

    if (itemsToPrint.length === 0) {
      alert('هیچ کالایی برای چاپ بر اساس فیلتر انتخابی در این دوره انبارگردانی ثبت نشده است.');
      return;
    }

    const todayJalali = getTodayJalali();
    const curTime = new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });

    const totalPackagesSum = itemsToPrint.reduce((s, a) => s + (a.totalPackages || 0), 0);
    const totalLooseSum = itemsToPrint.reduce((s, a) => s + (a.totalLooseQty || 0), 0);
    const totalQtySum = roundTo2Decimals(itemsToPrint.reduce((s, a) => s + (a.totalCalculatedQty || 0), 0));
    const totalValSum = roundTo2Decimals(itemsToPrint.reduce((s, a) => s + (a.totalValue || 0), 0));
    const totalRecordsSum = itemsToPrint.reduce((s, a) => s + (a.recordsCount || 0), 0);

    const warehouseLabel = countWarehouseFilter === 'all' 
      ? 'تمامی انبارها (گزارش جامع)' 
      : `انبار: ${countWarehouseFilter}`;

    const rowsHtml = itemsToPrint.map((agg, idx) => {
      const itemObj = agg.itemObj || { code: '-', accountId: '-', name: 'ناشناخته', price: 0, packageType: '-', unit: 'عدد', systemBarcode: '' };
      const warehousesStr = agg.warehouses.length > 0 ? agg.warehouses.join('، ') : 'فاقد انبار';
      const sysBarcode = (itemObj.systemBarcode || '').trim();
      const barcodeCellHtml = sysBarcode
        ? generateCode128SvgString(sysBarcode, { height: 22, moduleWidth: 1.05, quietZoneModules: 6, showText: true, fontSize: 7.5, maxWidthPx: 118 })
        : '<span style="font-size: 7.5pt; color: #94a3b8;">فاقد بارکد</span>';

      return `
        <tr>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 4px; text-align: center; font-size: 8.5pt; font-weight: 600; color: #475569;">${toPersianDigits(idx + 1)}</td>
          <td style="border: 1px solid #94a3b8; padding: 2px 3px; text-align: center; background-color: #ffffff !important;">${barcodeCellHtml}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 4px; text-align: center; font-size: 9pt; font-weight: 800; color: #0f172a;">${toPersianDigits(itemObj.code)}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 4px; text-align: center; font-size: 8.5pt; font-weight: 600; color: #475569;">${toPersianDigits(itemObj.accountId || '-')}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 6px; text-align: right; font-weight: 800; font-size: 9pt; color: #0f172a; line-height: 1.3;">${itemObj.name}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 4px; text-align: center; font-size: 8.5pt; color: #334155;">${warehousesStr}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 3px; text-align: center; font-size: 8.5pt; font-weight: 700; color: #1e293b;">${toPersianDigits(agg.recordsCount)}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 3px; text-align: center; font-size: 8.5pt; color: #334155;">${itemObj.packageType || 'بسته'}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 4px; text-align: center; font-size: 9pt; font-weight: 700; color: #0f172a;">${toPersianDigits(agg.totalPackages)}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 4px; text-align: center; font-size: 9pt; font-weight: 700; color: #0f172a;">${toPersianDigits(agg.totalLooseQty)}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 4px; text-align: center; font-weight: 900; font-size: 9.5pt; color: #991b1b; background-color: #fef2f2 !important;">${toPersianDigits(roundTo2Decimals(agg.totalCalculatedQty))} <span style="font-size: 7.5pt; font-weight: 600; color: #64748b;">${itemObj.unit === 'کیلویی' ? 'کیلو' : 'عدد'}</span></td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 5px; text-align: left; font-size: 8.5pt; font-weight: 600; color: #1e293b;">${formatWithCommas(itemObj.price)}</td>
          <td style="border: 1px solid #94a3b8; padding: 2.5px 5px; text-align: left; font-weight: 900; font-size: 9.5pt; color: #065f46; background-color: #f0fdf4 !important;">${formatWithCommas(roundTo2Decimals(agg.totalValue))}</td>
        </tr>
      `;
    }).join('');

    const printHtml = `
      <!DOCTYPE html>
      <html dir="rtl" lang="fa">
        <head>
          <meta charset="utf-8">
          <title>${auditTitle} - گزارش رسمی تجمیعی انبارگردانی</title>
          <link rel="preconnect" href="https://fonts.googleapis.com">
          <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
          <link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@300;400;500;600;700;800;900&display=swap" rel="stylesheet">
          <style>
            @import url('https://fonts.googleapis.com/css2?family=Vazirmatn:wght@300;400;500;600;700;800;900&display=swap');
            
            @page {
              size: A4 landscape;
              margin: 5mm 6mm 5mm 6mm;
            }
            * {
              box-sizing: border-box;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            body {
              font-family: 'Vazirmatn', 'IRANSans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Tahoma, Arial, sans-serif !important;
              font-feature-settings: "ss05" 1, "locl" 1, "tnum" 1;
              font-variant-numeric: tabular-nums;
              -webkit-font-smoothing: antialiased;
              -moz-osx-font-smoothing: grayscale;
              padding: 0;
              margin: 0;
              color: #0f172a;
              background: #ffffff;
              direction: rtl;
              text-align: right;
              font-size: 8.5pt;
              line-height: 1.3;
            }
            .header-table {
              width: 100%;
              border: 1.5px solid #0f172a;
              margin-bottom: 4px;
              border-collapse: collapse;
              background-color: #ffffff;
            }
            .header-table td {
              padding: 4px 6px;
              border: none;
              vertical-align: middle;
            }
            table.main-table {
              width: 100%;
              border-collapse: collapse;
              margin-top: 2px;
              font-size: 8.5pt;
            }
            table.main-table thead {
              display: table-header-group;
            }
            table.main-table tfoot {
              display: table-footer-group;
            }
            table.main-table th {
              background-color: #f1f5f9 !important;
              border: 1.2px solid #334155;
              padding: 4px 3px;
              font-weight: 800;
              text-align: center;
              color: #0f172a;
              font-size: 8.5pt;
              line-height: 1.2;
            }
            table.main-table td {
              border: 1px solid #94a3b8;
              padding: 2.5px 4px;
              vertical-align: middle;
              font-size: 8.5pt;
            }
            table.main-table tr {
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
            table.main-table tr:nth-child(even) td {
              background-color: #f8fafc !important;
            }
            .total-row td {
              background-color: #e2e8f0 !important;
              font-weight: 900;
              font-size: 9pt;
              border-top: 1.8px solid #0f172a !important;
              border-bottom: 1.8px solid #0f172a !important;
            }
            .sign-table {
              width: 100%;
              border: 1px solid #0f172a;
              margin-top: 5px;
              border-collapse: collapse;
              text-align: center;
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
            .sign-table td {
              width: 33.33%;
              padding: 4px 5px;
              border-left: 1px solid #0f172a;
              height: 40px;
              vertical-align: top;
              font-size: 8.5pt;
            }
            .sign-table td:last-child {
              border-left: none;
            }
          </style>
        </head>
        <body>
          <table class="header-table">
            <tr>
              <td style="width: 33%;">
                <div style="font-size: 12pt; font-weight: 900; color: #b91c1c; letter-spacing: -0.2px;">کارگاه تولیدی صنعتی گاتان</div>
                <div style="font-size: 9.5pt; font-weight: 800; margin-top: 2px; color: #0f172a;">${auditTitle}</div>
                <div style="font-size: 8pt; color: #475569; margin-top: 2px;">دوره مالی: <strong style="color: #0f172a;">${periodName}</strong> | ${warehouseLabel}</div>
              </td>
              <td style="width: 38%; text-align: center;">
                <div style="font-size: 10.5pt; font-weight: 900; color: #0f172a; border-bottom: 2px solid #b91c1c; display: inline-block; padding-bottom: 1px;">گزارش تجمیعی شمارش فیزیکی اقلام انبارگردانی</div>
                <div style="font-size: 8.5pt; color: #334155; margin-top: 3px;">
                  تعداد کل اقلام تجمیعی: <strong style="color: #0f172a;">${toPersianDigits(itemsToPrint.length)} قلم کالا</strong> (${toPersianDigits(totalRecordsSum)} نوبت ثبت)
                </div>
              </td>
              <td style="width: 29%; text-align: left;">
                <div style="font-size: 8pt; color: #475569;">تاریخ چاپ: <strong style="color: #0f172a;">${todayJalali} - ${curTime}</strong></div>
                <div style="font-size: 9.5pt; font-weight: 900; color: #047857; margin-top: 2px;">
                  ارزش کل: <strong style="color: #047857;">${formatWithCommas(totalValSum)} ریال</strong>
                </div>
              </td>
            </tr>
          </table>

          <table class="main-table">
            <thead>
              <tr>
                <th style="width: 24px;">ردیف</th>
                <th style="width: 124px;">بارکد شناسه سیستمی</th>
                <th style="width: 50px;">کد کالا</th>
                <th style="width: 52px;">کد معین</th>
                <th>نام کالا / مواد اولیه</th>
                <th style="width: 74px;">انبار</th>
                <th style="width: 34px;">نوبت</th>
                <th style="width: 46px;">بسته‌بندی</th>
                <th style="width: 48px;">جمع بسته</th>
                <th style="width: 48px;">جمع فله</th>
                <th style="width: 82px;">شمارش نهایی</th>
                <th style="width: 74px;">قیمت واحد (ریال)</th>
                <th style="width: 90px;">ارزش کل ریالی</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
              <tr class="total-row">
                <td colspan="8" style="text-align: right; padding: 5px 8px; font-weight: 900; color: #0f172a; font-size: 9pt;">
                  جمع کل ارقام تجمیعی کارنامه انبارگردانی (${toPersianDigits(itemsToPrint.length)} قلم کالا):
                </td>
                <td style="text-align: center; font-weight: 900; font-size: 9pt; color: #0f172a;">${toPersianDigits(totalPackagesSum)}</td>
                <td style="text-align: center; font-weight: 900; font-size: 9pt; color: #0f172a;">${toPersianDigits(totalLooseSum)}</td>
                <td style="text-align: center; font-weight: 900; color: #991b1b; font-size: 9.5pt; background-color: #fee2e2 !important;">${toPersianDigits(totalQtySum)}</td>
                <td style="text-align: left; font-size: 8pt; font-weight: 900; color: #334155;">جمع ارزش:</td>
                <td style="text-align: left; font-weight: 900; color: #047857; font-size: 9.5pt; background-color: #dcfce7 !important;">${formatWithCommas(roundTo2Decimals(totalValSum))}</td>
              </tr>
            </tbody>
          </table>

          <table class="sign-table">
            <tr>
              <td>
                <div style="font-weight: 800; color: #0f172a;">۱. ناظر امین و مجری انبارگردانی</div>
                <div style="margin-top: 16px; color: #64748b; font-size: 8pt;">امضاء و تاریخ: .................................</div>
              </td>
              <td>
                <div style="font-weight: 800; color: #0f172a;">۲. مدیریت انبارها و لجستیک گاتان</div>
                <div style="margin-top: 16px; color: #64748b; font-size: 8pt;">امضاء و تاریخ: .................................</div>
              </td>
              <td>
                <div style="font-weight: 800; color: #0f172a;">۳. مدیر مالی و تاییدکننده نهایی</div>
                <div style="margin-top: 16px; color: #64748b; font-size: 8pt;">امضاء و تاریخ: .................................</div>
              </td>
            </tr>
          </table>

          <script>
            function triggerPrint() {
              if (document.fonts && document.fonts.ready) {
                document.fonts.ready.then(function() {
                  setTimeout(function() {
                    window.focus();
                    window.print();
                  }, 250);
                });
              } else {
                setTimeout(function() {
                  window.focus();
                  window.print();
                }, 400);
              }
            }
            if (document.readyState === 'complete') {
              triggerPrint();
            } else {
              window.addEventListener('load', triggerPrint);
            }
          </script>
        </body>
      </html>
    `;

    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    document.body.appendChild(printFrame);

    const frameDoc = printFrame.contentWindow?.document || printFrame.contentDocument;
    if (frameDoc) {
      frameDoc.open();
      frameDoc.write(printHtml);
      frameDoc.close();

      setTimeout(() => {
        if (document.body.contains(printFrame)) {
          document.body.removeChild(printFrame);
        }
      }, 60000);
    }
  };

  // Blank A4 Physical Inventory Sheet Print — Grouped by Warehouse for Manual Paper Counting with Scannable System Barcodes
  const printBlankStockCountSheet = (warehouseOverride?: string) => {
    const targetWarehouse = warehouseOverride !== undefined ? warehouseOverride : blankPrintWarehouse;
    const periodObj = db.periods.find(p => p.id === activePeriodId);
    const periodName = periodObj ? periodObj.name : 'دوره جاری';
    const auditObj = db.stockCountAudits.find(a => a.id === selectedAuditId);
    const auditTitle = auditObj ? auditObj.title : 'فرم خام شمارش فیزیکی انبارگردانی';
    const auditDateStr = auditObj?.date || getTodayJalali();
    const todayJalali = getTodayJalali();
    const curTime = new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });

    const candidateItems = activeItemsList.filter(item => {
      const wh = (item.warehouse || '').trim();
      if (targetWarehouse === 'all') return true;
      if (targetWarehouse === 'none') return !wh;
      return wh === targetWarehouse;
    });

    if (candidateItems.length === 0) {
      alert('هیچ کالای فعالی در انبار انتخاب‌شده برای چاپ فرم خام انبارگردانی یافت نشد.');
      return;
    }

    // Group items by warehouse
    const groupsMap = new Map<string, Item[]>();
    candidateItems.forEach(item => {
      const whKey = (item.warehouse || '').trim() || 'فاقد انبار مشخص';
      const arr = groupsMap.get(whKey) || [];
      arr.push(item);
      groupsMap.set(whKey, arr);
    });

    const orderedWarehouses = Array.from(groupsMap.keys()).sort((a, b) => {
      if (a === 'فاقد انبار مشخص') return 1;
      if (b === 'فاقد انبار مشخص') return -1;
      return a.localeCompare(b, 'fa');
    });

    const sectionsHtml = orderedWarehouses.map((whName, sectionIdx) => {
      const whItems = (groupsMap.get(whName) || []).slice().sort((a, b) =>
        (a.code || '').localeCompare(b.code || '', 'fa', { numeric: true })
      );

      const rowsHtml = whItems.map((item, idx) => {
        const sysBarcode = (item.systemBarcode || '').trim();
        const barcodeSvg = sysBarcode
          ? generateCode128SvgString(sysBarcode, { height: 24, moduleWidth: 1.15, quietZoneModules: 7, showText: true, fontSize: 7.5, maxWidthPx: 126 })
          : `<div style="font-size: 7.5pt; color: #94a3b8; padding: 4px 0;">فاقد بارکد سیستمی</div>`;
        const totalPkgWeight = calculateItemPackageTotalWeight(item.qtyPerPackage, resolveItemPackWeight(item), item.unit);
        const weightLabel = `${toPersianDigits(totalPkgWeight)} <span style="font-size: 7pt; color: #475569;">${isCountableUnit(item.unit) ? 'عدد' : (item.unit === 'کیلویی' ? 'کیلو' : item.unit || 'واحد')} / ${item.packageType || 'بسته'}</span>`;

        return `
          <tr>
            <td style="text-align: center; font-weight: 700; color: #334155;">${toPersianDigits(idx + 1)}</td>
            <td style="text-align: center; padding: 2px 3px; background: #ffffff !important;">${barcodeSvg}</td>
            <td style="text-align: right; font-weight: 800; color: #0f172a; font-size: 8.5pt; line-height: 1.3; padding: 3px 6px;">${item.name}</td>
            <td style="text-align: center; font-weight: 700; color: #1e293b; font-size: 8pt;">${weightLabel}</td>
            <td class="write-cell"></td>
            <td class="write-cell"></td>
            <td class="write-cell write-total"></td>
            <td class="write-cell"></td>
          </tr>
        `;
      }).join('');

      return `
        <section class="warehouse-section ${sectionIdx > 0 ? 'page-break' : ''}">
          <table class="header-table">
            <tr>
              <td style="width: 34%;">
                <div style="font-size: 11.5pt; font-weight: 900; color: #b91c1c;">کارگاه تولیدی صنعتی گاتان</div>
                <div style="font-size: 9pt; font-weight: 800; color: #0f172a; margin-top: 1px;">${auditTitle}</div>
                <div style="font-size: 7.5pt; color: #475569; margin-top: 1px;">دوره مالی: <strong style="color: #0f172a;">${periodName}</strong> | تاریخ انبارگردانی: <strong style="color: #0f172a;">${toPersianDigits(auditDateStr)}</strong></div>
              </td>
              <td style="width: 36%; text-align: center;">
                <div style="font-size: 10.5pt; font-weight: 900; color: #0f172a; border-bottom: 2px solid #0f172a; display: inline-block; padding-bottom: 1px;">فرم خام شمارش فیزیکی انبارگردانی</div>
                <div style="font-size: 9.5pt; font-weight: 900; color: #1d4ed8; margin-top: 3px; background: #eff6ff !important; border: 1px solid #93c5fd; border-radius: 4px; padding: 1px 8px; display: inline-block;">
                  انبار: ${whName}
                </div>
              </td>
              <td style="width: 30%; text-align: left;">
                <div style="font-size: 8pt; color: #475569;">تعداد اقلام این انبار: <strong style="color: #0f172a; font-size: 9pt;">${toPersianDigits(whItems.length)} قلم</strong></div>
                <div style="font-size: 7.5pt; color: #475569; margin-top: 2px;">تاریخ چاپ: <strong style="color: #0f172a;">${todayJalali} - ${curTime}</strong></div>
                <div style="font-size: 7.5pt; color: #475569; margin-top: 2px;">شمارشگر: ................................</div>
              </td>
            </tr>
          </table>

          <table class="sheet-table">
            <thead>
              <tr>
                <th style="width: 24px;">ردیف</th>
                <th style="width: 130px;">بارکد شناسه سیستمی</th>
                <th>نام کالا</th>
                <th style="width: 62px;">وزن بسته</th>
                <th style="width: 62px;">تعداد بسته کامل</th>
                <th style="width: 62px;">مقدار جزئی / فله</th>
                <th style="width: 68px;">مجموع شمارش</th>
                <th style="width: 96px;">توضیحات</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>

          <table class="sign-table">
            <tr>
              <td>
                <div style="font-weight: 800; color: #0f172a;">۱. مسئول شمارش (${whName})</div>
                <div style="margin-top: 16px; color: #64748b; font-size: 7.5pt;">نام و امضاء: ................................</div>
              </td>
              <td>
                <div style="font-weight: 800; color: #0f172a;">۲. انباردار / تحویل‌گیرنده</div>
                <div style="margin-top: 16px; color: #64748b; font-size: 7.5pt;">نام و امضاء: ................................</div>
              </td>
              <td>
                <div style="font-weight: 800; color: #0f172a;">۳. ناظر و تاییدکننده انبارگردانی</div>
                <div style="margin-top: 16px; color: #64748b; font-size: 7.5pt;">نام و امضاء: ................................</div>
              </td>
            </tr>
          </table>
        </section>
      `;
    }).join('');

    const printHtml = `
      <!DOCTYPE html>
      <html dir="rtl" lang="fa">
        <head>
          <meta charset="utf-8">
          <title>فرم خام انبارگردانی به تفکیک انبار - ${periodName}</title>
          <link rel="preconnect" href="https://fonts.googleapis.com">
          <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
          <link href="https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;600;700;800;900&display=swap" rel="stylesheet">
          <style>
            @import url('https://fonts.googleapis.com/css2?family=Vazirmatn:wght@400;600;700;800;900&display=swap');
            @page {
              size: A4 portrait;
              margin: 4.5mm 5mm 5mm 5mm;
            }
            * {
              box-sizing: border-box;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            body {
              font-family: 'Vazirmatn', 'IRANSans', Tahoma, Arial, sans-serif !important;
              font-feature-settings: "ss05" 1, "locl" 1, "tnum" 1;
              font-variant-numeric: tabular-nums;
              margin: 0;
              padding: 0;
              color: #0f172a;
              background: #ffffff;
              direction: rtl;
              text-align: right;
              font-size: 8.5pt;
              line-height: 1.25;
            }
            .page-break {
              page-break-before: always;
              break-before: page;
            }
            .header-table {
              width: 100%;
              border: 1.5px solid #0f172a;
              border-collapse: collapse;
              margin-bottom: 4px;
              background: #ffffff;
            }
            .header-table td {
              padding: 4px 6px;
              vertical-align: middle;
              border: none;
            }
            table.sheet-table {
              width: 100%;
              border-collapse: collapse;
              table-layout: fixed;
            }
            table.sheet-table thead {
              display: table-header-group;
            }
            table.sheet-table th {
              background-color: #e2e8f0 !important;
              border: 1.2px solid #1e293b;
              padding: 4px 3px;
              font-weight: 900;
              font-size: 8pt;
              text-align: center;
              color: #0f172a;
              line-height: 1.2;
            }
            table.sheet-table td {
              border: 1px solid #64748b;
              padding: 2.5px 4px;
              vertical-align: middle;
              height: 36px;
              word-wrap: break-word;
            }
            table.sheet-table tr {
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
            table.sheet-table tbody tr:nth-child(even) td:not(.write-cell) {
              background-color: #f8fafc !important;
            }
            td.write-cell {
              background-color: #ffffff !important;
              border: 1px solid #334155 !important;
            }
            td.write-total {
              background-color: #fafafa !important;
              border-right: 1.5px solid #0f172a !important;
            }
            .sign-table {
              width: 100%;
              border: 1.2px solid #0f172a;
              margin-top: 5px;
              border-collapse: collapse;
              text-align: center;
              page-break-inside: avoid !important;
              break-inside: avoid !important;
            }
            .sign-table td {
              width: 33.33%;
              padding: 4px 5px;
              border-left: 1px solid #0f172a;
              height: 40px;
              vertical-align: top;
              font-size: 8pt;
            }
            .sign-table td:last-child {
              border-left: none;
            }
          </style>
        </head>
        <body>
          ${sectionsHtml}
          <script>
            function triggerPrint() {
              if (document.fonts && document.fonts.ready) {
                document.fonts.ready.then(function() {
                  setTimeout(function() {
                    window.focus();
                    window.print();
                  }, 250);
                });
              } else {
                setTimeout(function() {
                  window.focus();
                  window.print();
                }, 400);
              }
            }
            if (document.readyState === 'complete') {
              triggerPrint();
            } else {
              window.addEventListener('load', triggerPrint);
            }
          </script>
        </body>
      </html>
    `;

    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    document.body.appendChild(printFrame);

    const frameDoc = printFrame.contentWindow?.document || printFrame.contentDocument;
    if (frameDoc) {
      frameDoc.open();
      frameDoc.write(printHtml);
      frameDoc.close();

      setTimeout(() => {
        if (document.body.contains(printFrame)) {
          document.body.removeChild(printFrame);
        }
      }, 60000);
    }
  };

  // ==========================================
  // CORE STOCK ALERTS & SUMMARY OF VALUATION
  // ==========================================
  const totalSystemValue = useMemo(() => {
    let sum = 0;
    activeCounts.forEach(c => {
      sum += (c.value || 0);
    });
    return roundTo2Decimals(sum);
  }, [activeCounts]);

  const totalItemStockQtyCount = useMemo(() => {
    return roundTo2Decimals(activeCounts.reduce((acc, current) => acc + (current.totalCalculatedQty || 0), 0));
  }, [activeCounts]);

  const alertItems = useMemo(() => {
    return activeCounts.filter(c => {
      const raw = itemMap[c.itemId];
      return raw ? c.totalCalculatedQty < raw.reorderThreshold : false;
    }).map(c => ({
      countObj: c,
      itemObj: itemMap[c.itemId]!
    }));
  }, [activeCounts, itemMap]);

  const activeItemsCount = useMemo(() => items.filter(i => i.isActive !== false).length, [items]);
  const totalPurchasesAmount = useMemo(
    () => purchases.reduce((sum, p) => sum + p.items.reduce((acc, it) => acc + it.qty * it.price, 0), 0),
    [purchases]
  );

  // Units Excel Template / Import / Export (supports primary & unified purchase/packaging units)
  const downloadSampleUnitsExcel = () => {
    const isPurchase = unitSubTab === 'purchase';
    downloadTemplateExcel(
      [isPurchase ? 'نام واحد خرید کالا' : 'نام واحد سنجش', 'نماد اختصاری', 'توضیحات'],
      isPurchase
        ? [
            { 'نام واحد خرید کالا': 'کارتن', 'نماد اختصاری': 'ctn', 'توضیحات': 'واحد خرید و بسته‌بندی کارتنی' },
            { 'نام واحد خرید کالا': 'گونی', 'نماد اختصاری': 'sack', 'توضیحات': 'واحد خرید گونی و کیسه' },
            { 'نام واحد خرید کالا': 'سطل', 'نماد اختصاری': 'bucket', 'توضیحات': 'واحد خرید سطلی' },
          ]
        : [
            { 'نام واحد سنجش': 'کیلوگرم', 'نماد اختصاری': 'kg', 'توضیحات': 'واحد وزنی پایه' },
            { 'نام واحد سنجش': 'لیتر', 'نماد اختصاری': 'L', 'توضیحات': 'واحد حجم مایعات' },
          ],
      isPurchase ? 'واحدهای خرید' : 'واحدهای سنجش',
      isPurchase ? 'نمونه_واحدهای_خرید_کالا' : 'نمونه_واحدهای_سنجش'
    );
  };

  const exportUnitsExcel = () => {
    const isPurchase = unitSubTab === 'purchase';
    exportRowsToExcel(
      searchedUnits.map((u, idx) => ({
        'ردیف': idx + 1,
        'عنوان': u.name,
        'نماد اختصاری': u.symbol || '',
        'دسته': getUnitTypeLabel(unitSubTab),
        'توضیحات': u.description || '',
      })),
      isPurchase ? 'واحدهای_خرید_کالا' : 'واحدهای_سنجش_اصلی',
      isPurchase ? 'واحدهای خرید' : 'واحدهای سنجش'
    );
  };

  const importUnitsFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rows = await readSpreadsheetRows(file);
      if (rows.length === 0) {
        toast('فایل اکسل خالی است یا سطر معتبری یافت نشد.', 'error');
        return;
      }
      const existing = db.unitsOfMeasurement || [];
      const idPrefix = unitSubTab === 'purchase' ? 'punit' : 'uom';
      const genId = createSimpleIdGenerator(existing, idPrefix);
      const existingNames = new Set(
        activeUnitsList.map(u => u.name.trim().toLowerCase())
      );
      const added: UnitOfMeasurement[] = [];
      for (const row of rows) {
        const name = String(
          pickRowField(row, [
            'نام نوع بسته‌بندی',
            'نام نوع بسته بندی',
            'نوع بسته‌بندی',
            'بسته‌بندی',
            'نام واحد سنجش',
            'نام واحد خرید',
            'نام واحد',
            'عنوان',
            'واحد',
            'name',
          ]) || ''
        ).trim();
        if (!name || existingNames.has(name.toLowerCase())) continue;
        existingNames.add(name.toLowerCase());
        added.push({
          id: genId(),
          periodId: activePeriodId,
          name,
          symbol: String(pickRowField(row, ['نماد اختصاری', 'نماد', 'symbol']) || '').trim(),
          description: String(pickRowField(row, ['توضیحات', 'description']) || '').trim(),
          isActive: true,
          unitType: unitSubTab,
        });
      }
      if (added.length === 0) {
        toast('هیچ مورد جدیدی در فایل یافت نشد.', 'info');
        return;
      }
      onUpdateDb({ ...db, unitsOfMeasurement: [...existing, ...added] });
      toast(`${toPersianDigits(added.length)} ${getUnitTypeLabel(unitSubTab)} جدید وارد شد.`, 'success');
    } catch {
      toast('خطا در خواندن فایل اکسل واحدها.', 'error');
    }
  };

  // Warehouses Excel Template / Import / Export
  const downloadSampleWarehousesExcel = () => {
    downloadTemplateExcel(
      ['کد انبار', 'نام انبار', 'موقعیت فیزیکی'],
      [
        { 'کد انبار': 'WH-101', 'نام انبار': 'انبار مرکزی مواد خشک', 'موقعیت فیزیکی': 'طبقه همکف - سالن ۱' },
        { 'کد انبار': 'WH-102', 'نام انبار': 'سردخانه لبنیات و خامه', 'موقعیت فیزیکی': 'کارگاه قنادی' },
      ],
      'انبارها',
      'نمونه_انبارها'
    );
  };

  const exportWarehousesExcel = () => {
    exportRowsToExcel(
      searchedWarehouses.map((w, idx) => ({
        'ردیف': idx + 1,
        'کد انبار': w.code || '',
        'نام انبار': w.name,
        'موقعیت فیزیکی': w.location || '',
      })),
      'لیست_انبارها',
      'انبارها'
    );
  };

  const importWarehousesFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rows = await readSpreadsheetRows(file);
      if (rows.length === 0) {
        toast('فایل اکسل خالی است.', 'error');
        return;
      }
      const existing = db.warehouses || [];
      const genId = createSimpleIdGenerator(existing, 'wh');
      const existingNames = new Set(existing.filter(w => w.periodId === activePeriodId).map(w => w.name.trim().toLowerCase()));
      const added: any[] = [];
      let nextIdx = existing.filter(w => w.periodId === activePeriodId).length + 1;
      for (const row of rows) {
        const name = String(pickRowField(row, ['نام انبار', 'عنوان انبار', 'انبار', 'name']) || '').trim();
        if (!name || existingNames.has(name.toLowerCase())) continue;
        existingNames.add(name.toLowerCase());
        const code = String(pickRowField(row, ['کد انبار', 'کد', 'code']) || '').trim() || `WH-${100 + nextIdx++}`;
        const location = String(pickRowField(row, ['موقعیت فیزیکی', 'موقعیت', 'آدرس', 'location']) || '').trim();
        added.push({
          id: genId(),
          periodId: activePeriodId,
          name,
          code,
          location,
          isActive: true,
        });
      }
      if (added.length === 0) {
        toast('هیچ انبار جدیدی در فایل یافت نشد.', 'info');
        return;
      }
      onUpdateDb({ ...db, warehouses: [...existing, ...added] });
      toast(`${toPersianDigits(added.length)} انبار جدید با موفقیت وارد شد.`, 'success');
    } catch {
      toast('خطا در خواندن فایل اکسل انبارها.', 'error');
    }
  };

  const isAuditFullScreenItemEditOpen = Boolean(isQuickEditItemModalOpen && quickEditItem);

  return (
    <div
      className="space-y-6 animate-fadeIn pb-12 text-right font-sans"
      dir="rtl"
      onFocusCapture={handleContainerFocusCapture}
      onMouseUpCapture={handleContainerMouseUpCapture}
    >
      {/* Main Module Wrapper (hidden cleanly when full-screen item edit is active so previous state is preserved) */}
      <div className={isAuditFullScreenItemEditOpen ? 'hidden' : 'space-y-6'}>
      {/* Unified Module Header + Primary Tabs */}
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <ModuleHeader
          icon={<Package className="h-5 w-5" />}
          title="مدیریت کالاها، خرید و انبارداری"
          subtitle="تعریف شناسنامه مواد اولیه، دسته‌بندی‌ها، واحدهای سنجش، ثبت فاکتور خرید، انبارگردانی و مدیریت انبارها"
          periodName={db.periods.find(p => p.id === activePeriodId)?.name}
          recordCount={
            activeTab === 'items' ? items.length
              : activeTab === 'categories' ? categories.length
              : activeTab === 'units' ? unitsOfMeasurementList.length
              : activeTab === 'purchases' ? purchases.length
              : activeTab === 'inventory' ? audits.length
              : warehouses.length
          }
          recordLabel={
            activeTab === 'items' ? 'کالا'
              : activeTab === 'categories' ? 'دسته‌بندی'
              : activeTab === 'units' ? 'واحد'
              : activeTab === 'purchases' ? 'فاکتور'
              : activeTab === 'inventory' ? 'دوره انبارگردانی'
              : 'انبار'
          }
          actions={
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => {
                const map: Record<typeof activeTab, CopySectionKey> = {
                  items: 'items',
                  sub_items: 'items',
                  categories: 'itemCategories',
                  units: 'unitsOfMeasurement',
                  purchases: 'purchaseInvoices',
                  kardex_ops: 'items',
                  inventory: 'stockCountAudits',
                  warehouses: 'warehouses',
                };
                setCopySection(map[activeTab]);
              }}
            >
              {ERP_BUTTON_LABELS.copyFromPeriod}
            </ErpButton>
          }
        />

        <ModulePrimaryTabs
          activeId={activeTab}
          onChange={(id) => {
            setActiveTab(id as typeof activeTab);
            setIsItemFormOpen(false);
            setIsPurchaseFormOpen(false);
          }}
          tabs={[
            { id: 'items', label: 'تعریف و شناسنامه کالا', count: items.length },
            { id: 'sub_items', label: 'مدیریت کالا و زیرکالا', count: items.filter((i) => Boolean(i.parentItemId)).length },
            { id: 'categories', label: 'دسته‌بندی مواد اولیه', count: categories.length },
            { id: 'units', label: 'واحدهای سنجش', count: unitsOfMeasurementList.length },
            { id: 'purchases', label: 'فاکتور خرید کالا', count: officialPurchaseStats ? officialPurchaseStats.count : purchases.length },
            { id: 'kardex_ops', label: 'موجودی، کارتکس و ورود/خروج' },
            { id: 'inventory', label: 'انبارگردانی و شمارش', count: audits.length },
            { id: 'warehouses', label: 'مدیریت انبارها', count: warehouses.length },
          ]}
        />
      </div>

      {/* Main Content Card */}
      <div className="bg-slate-900 border border-slate-800 text-slate-100 rounded-2xl sm:rounded-3xl shadow-xl p-3.5 sm:p-6 space-y-5 font-sans text-right" dir="rtl">
        {!(activeTab === 'items' && isItemFormOpen) && !(activeTab === 'purchases' && isPurchaseFormOpen) && (
          <KpiStrip
            items={[
              { label: 'کل مواد اولیه و کالاها', value: toPersianDigits(items.length), sublabel: `${toPersianDigits(activeItemsCount)} قلم فعال`, tone: 'default' },
              { label: 'دسته‌بندی‌ها و انبارها', value: `${toPersianDigits(categories.length)} / ${toPersianDigits(warehouses.length)}`, sublabel: 'گروه / انبار فعال', tone: 'info' },
              {
                label: 'فاکتورهای خرید رسمی دوره',
                value: toPersianDigits(officialPurchaseStats ? officialPurchaseStats.count : purchases.length),
                sublabel: `${formatWithCommas(officialPurchaseStats ? officialPurchaseStats.totalRial : totalPurchasesAmount)} ریال`,
                tone: 'success',
              },
              { label: 'دوره‌های انبارگردانی', value: toPersianDigits(audits.length), sublabel: totalSystemValue > 0 ? `${formatWithCommas(Math.round(totalSystemValue))} ریال ارزش` : 'ثبت شمارش', tone: 'warning' },
            ]}
          />
        )}

      {/* ==================== TAB 1: DEFINE ITEMS ==================== */}
      {activeTab === 'items' && (
        <div className="space-y-6">
          {isItemFormOpen ? (
          /* Form Side - Full Width Toggleable */
          <div className="bg-zinc-900/40 border border-zinc-800 backdrop-blur-md p-6 rounded-2xl space-y-4 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 border-b border-zinc-800 pb-3">
              <h3 className="text-sm font-extrabold text-[#fafafa] flex items-center gap-2">
                {editingItem ? <Edit2 className="h-4.5 w-4.5 text-rose-500 animate-pulse" /> : <Plus className="h-4.5 w-4.5 text-rose-500" />}
                {editingItem ? 'ویرایش شناسنامه کالا' : 'تعریف کالای جدید خط تولید'}
              </h3>
              <ErpButton
                type="button"
                variant="secondary"
                size="sm"
                icon={<ArrowRight className="h-3.5 w-3.5" />}
                onClick={() => {
                  setEditingItem(null);
                  setItemBarcodeScanFeedback(null);
                  setIsItemFormOpen(false);
                }}
              >
                انصراف و بازگشت
              </ErpButton>
            </div>

            {/* Auto-focused Barcode Scanner Search Bar for Item Definition */}
            <div className="bg-sky-950/25 border border-sky-500/35 p-3.5 rounded-xl space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                <label htmlFor="item-barcode-scanner-input" className="text-xs font-extrabold text-sky-300 flex items-center gap-1.5">
                  <ScanLine className="h-4 w-4 text-sky-400" />
                  <span>جستجو و انتخاب سریع با بارکدخوان (بارکد شناسه سیستمی یا بارکد کالا)</span>
                </label>
                <span className="text-[10px] text-sky-400/80 font-medium">
                  در صورت یافتن کالا: حالت ویرایش | در صورت عدم وجود: حالت تعریف کالای جدید
                </span>
              </div>
              <div className="relative">
                <ScanLine className="h-4 w-4 text-sky-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={itemBarcodeScanInputRef}
                  id="item-barcode-scanner-input"
                  type="text"
                  dir="ltr"
                  autoComplete="off"
                  value={itemBarcodeScanValue}
                  onChange={(e) => handleItemBarcodeInputChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (itemBarcodeScanValue.trim()) {
                        handleItemBarcodeScanSubmit();
                      }
                    }
                  }}
                  placeholder="بارکد شناسه سیستمی یا بارکد کالا را اسکن یا وارد نمایید..."
                  className="w-full pr-9 pl-9 py-2.5 bg-zinc-950 border border-sky-500/40 focus:border-sky-400 focus:ring-2 focus:ring-sky-500/25 rounded-xl text-sky-100 text-xs font-mono text-left placeholder:text-right placeholder:text-zinc-500 focus:outline-none transition-all"
                />
                {itemBarcodeScanValue && (
                  <button
                    type="button"
                    onClick={() => {
                      if (itemBarcodeScanDebounceRef.current) {
                        window.clearTimeout(itemBarcodeScanDebounceRef.current);
                        itemBarcodeScanDebounceRef.current = null;
                      }
                      setItemBarcodeScanValue('');
                      setItemBarcodeScanFeedback(null);
                      focusItemBarcodeScannerInput();
                    }}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 p-1 cursor-pointer"
                    title="پاک کردن بارکد"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {itemBarcodeScanFeedback && (
                <div className="text-[11px] font-bold px-3 py-1.5 rounded-lg flex items-center gap-1.5 bg-amber-950/50 text-amber-300 border border-amber-500/30">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>{itemBarcodeScanFeedback.text}</span>
                </div>
              )}
            </div>
            
            <form onSubmit={handleCreateOrUpdateItem} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* 1. Item Code */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="item-code-input" className="block text-[11px] font-bold text-zinc-400">
                      کد اختصاصی کالا <span className="text-rose-500">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const nextCode = generateNextItemCode(items);
                        if (editingItem) {
                          setEditingItem({ ...editingItem, code: nextCode });
                        } else {
                          setNewItem(prev => ({ ...prev, code: nextCode }));
                        }
                      }}
                      className="text-[10px] text-rose-350 hover:text-rose-200 bg-rose-950/40 hover:bg-rose-900/50 px-2 py-0.5 rounded-lg border border-rose-800/60 flex items-center gap-1 font-bold transition-all cursor-pointer shadow-xs"
                      title="تولید خودکار کد پیشنهادی بعدی سیستم (آخرین کد + ۱)"
                    >
                      <Sparkles className="h-3 w-3 text-rose-400" />
                      <span>کد پیشنهادی</span>
                    </button>
                  </div>
                  <input
                    id="item-code-input"
                    type="text"
                    className={`w-full px-3.5 py-2 text-xs bg-zinc-950 border rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 font-mono transition-all ${
                      isCurrentCodeDuplicate 
                        ? 'border-rose-500 focus:ring-rose-500/30 bg-rose-955/10' 
                        : 'border-zinc-800 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700'
                    }`}
                    value={editingItem ? editingItem.code : (newItem.code || '')}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, code: e.target.value}) : setNewItem({...newItem, code: e.target.value})}
                    required
                    placeholder="مثال: 1001 یا R-101"
                  />
                  {isCurrentCodeDuplicate && (
                    <div className="text-[10.5px] text-rose-400 font-bold flex items-center gap-1 mt-1 animate-pulse">
                      <AlertTriangle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                      <span>این کد قبلاً ثبت شده است (تکراری)</span>
                    </div>
                  )}
                  {!isCurrentCodeDuplicate && activeItemCode.trim() && (
                    <div className="text-[10px] text-emerald-400/90 font-medium flex items-center gap-1 mt-1">
                      <Check className="h-3 w-3 shrink-0" />
                      <span>کد یکتا و معتبر است</span>
                    </div>
                  )}
                </div>

                {/* 2. Item Name - Spans 2 cols on lg */}
                <div className="lg:col-span-2">
                  <label htmlFor="item-name-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">
                    نام دقیق کالا / مواد اولیه <span className="text-rose-500">*</span>
                  </label>
                  <input
                    ref={itemNameInputRef}
                    id="item-name-input"
                    type="text"
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all font-medium"
                    value={editingItem ? editingItem.name : newItem.name}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, name: e.target.value}) : setNewItem({...newItem, name: e.target.value})}
                    required
                    placeholder="مثال: شکر گلاسیه گونی ۵۰ کیلویی"
                  />
                </div>

                {/* 3. Accounting ID */}
                <div>
                  <label htmlFor="item-acct-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">کد معین حسابداری (کد حسابداری سامان)</label>
                  <input
                    id="item-acct-input"
                    type="text"
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all font-mono"
                    value={editingItem ? editingItem.accountId : newItem.accountId}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, accountId: e.target.value}) : setNewItem({...newItem, accountId: e.target.value})}
                    placeholder="کد حسابداری سامان / معین کالا"
                  />
                </div>

                {/* 4. Warehouse */}
                <div>
                  <label htmlFor="item-warehouse-select" className="block text-[11px] font-bold text-zinc-400 mb-1.5">انبار (محل دپوی کالا)</label>
                  <select
                    id="item-warehouse-select"
                    className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all cursor-pointer"
                    value={editingItem ? (editingItem.warehouse || '') : (newItem.warehouse || '')}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, warehouse: e.target.value}) : setNewItem({...newItem, warehouse: e.target.value})}
                  >
                    <option value="" className="bg-zinc-950 text-zinc-400">--- فاقد انبار (تعیین نشده) ---</option>
                    {warehouses.map(wh => (
                      <option key={wh.id} value={wh.name} className="bg-zinc-950 text-zinc-100">
                        {wh.name} {wh.code ? `(${wh.code})` : ''}
                      </option>
                    ))}
                  </select>
                  {warehouses.length === 0 && (
                    <div className="text-[10px] text-amber-500 flex items-center gap-1 mt-1 font-bold">
                      ⚠️ هیچ انباری تعریف نشده است. جهت تعریف به تب «تنظیم و مدیریت انبارها» رجوع کنید.
                    </div>
                  )}
                </div>

                {/* 5. Packaging Category */}
                <div>
                  <label htmlFor="item-cat-select" className="block text-[11px] font-bold text-zinc-400 mb-1.5">دسته‌بندی انبار</label>
                  <select
                    id="item-cat-select"
                    className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all cursor-pointer"
                    value={categories.some(c => c.id === (editingItem ? editingItem.categoryId : (newItem.categoryId || ''))) ? (editingItem ? editingItem.categoryId : (newItem.categoryId || '')) : ''}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, categoryId: e.target.value}) : setNewItem({...newItem, categoryId: e.target.value})}
                  >
                    <option value="" className="bg-zinc-950 text-zinc-400">-- انتخاب دسته‌بندی --</option>
                    {categories.map(c => (
                      <option key={c.id} value={c.id} className="bg-zinc-950 text-zinc-100">{c.name}</option>
                    ))}
                  </select>
                </div>

                {/* 6. Reorder Threshold */}
                <div>
                  <label htmlFor="item-threshold-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">حد هشدار کمبود موجودی</label>
                  <input
                    id="item-threshold-input"
                    type="number"
                    onFocus={handleFocus}
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all font-mono"
                    value={editingItem ? editingItem.reorderThreshold : newItem.reorderThreshold}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, reorderThreshold: parseNumber(e.target.value)}) : setNewItem({...newItem, reorderThreshold: parseNumber(e.target.value)})}
                    min={0}
                  />
                </div>

                {/* 7. Purchasing Price */}
                <div>
                  <label htmlFor="item-price-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">قیمت خرید فرضی (ریال)</label>
                  <input
                    id="item-price-input"
                    type="text"
                    onFocus={handleFocus}
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all font-mono"
                    value={formatWithCommas(editingItem ? editingItem.price : newItem.price)}
                    onChange={(e) => {
                      const val = parseNumber(e.target.value);
                      if (editingItem) setEditingItem({...editingItem, price: val});
                      else setNewItem({...newItem, price: val});
                    }}
                  />
                </div>

                {/* 8. Primary Unit */}
                <div>
                  <label htmlFor="item-unit-select" className="block text-[11px] font-bold text-zinc-400 mb-1.5">واحد سنجش اصلی</label>
                  <select
                    id="item-unit-select"
                    className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all cursor-pointer font-bold"
                    value={editingItem ? editingItem.unit : newItem.unit}
                    onChange={(e) => {
                      const nextUnit = e.target.value as any;
                      if (editingItem) {
                        const autoFactor = editingItem.recipeConsumptionUnit
                          ? calculateAutoRecipeConsumptionFactor(nextUnit, editingItem.recipeConsumptionUnit)
                          : editingItem.recipeConsumptionFactor;
                        setEditingItem({ ...editingItem, unit: nextUnit, recipeConsumptionFactor: autoFactor });
                      } else {
                        const autoFactor = newItem.recipeConsumptionUnit
                          ? calculateAutoRecipeConsumptionFactor(nextUnit, newItem.recipeConsumptionUnit)
                          : newItem.recipeConsumptionFactor;
                        setNewItem({ ...newItem, unit: nextUnit, recipeConsumptionFactor: autoFactor });
                      }
                    }}
                  >
                    {primaryUnitsList.map(u => (
                      <option key={u.id} value={u.name} className="bg-zinc-950 text-zinc-100">
                        {u.name} {u.symbol ? `(${u.symbol})` : ''}
                      </option>
                    ))}
                    {!primaryUnitsList.some(u => u.name === 'کیلوگرم') && <option value="کیلوگرم" className="bg-zinc-950 text-zinc-100">کیلوگرم</option>}
                    {!primaryUnitsList.some(u => u.name === 'کیلویی') && (editingItem?.unit === 'کیلویی' || newItem.unit === 'کیلویی') && <option value="کیلویی" className="bg-zinc-950 text-zinc-100">کیلویی</option>}
                    {!primaryUnitsList.some(u => u.name === 'عدد') && <option value="عدد" className="bg-zinc-950 text-zinc-100">عدد</option>}
                    {!primaryUnitsList.some(u => u.name === 'عددی') && (editingItem?.unit === 'عددی' || newItem.unit === 'عددی') && <option value="عددی" className="bg-zinc-950 text-zinc-100">عددی</option>}
                  </select>
                </div>

                {/* 9. Unified Purchase Unit (packageType) */}
                <div>
                  <label htmlFor="item-pkg-select" className="block text-[11px] font-bold text-zinc-400 mb-1.5">واحد خرید کالا</label>
                  <select
                    id="item-pkg-select"
                    className="w-full px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all cursor-pointer"
                    value={editingItem ? editingItem.packageType : newItem.packageType}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, packageType: e.target.value}) : setNewItem({...newItem, packageType: e.target.value})}
                  >
                    {effectivePackageTypeOptions.map(pkgName => (
                      <option key={pkgName} value={pkgName} className="bg-zinc-950 text-zinc-100">{pkgName}</option>
                    ))}
                    {(editingItem ? editingItem.packageType : newItem.packageType) &&
                      !effectivePackageTypeOptions.includes(editingItem ? editingItem.packageType : newItem.packageType) && (
                        <option
                          value={editingItem ? editingItem.packageType : newItem.packageType}
                          className="bg-zinc-950 text-zinc-100"
                        >
                          {editingItem ? editingItem.packageType : newItem.packageType}
                        </option>
                      )}
                  </select>
                </div>

                {/* 10. Unified Purchase Conversion Factor (weightPerPackage) - right next to Purchase Unit */}
                <div>
                  <label htmlFor="item-wpack-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">ضریب تبدیل واحد خرید کالا</label>
                  <input
                    id="item-wpack-input"
                    type="number"
                    step="any"
                    onFocus={handleFocus}
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all font-mono"
                    value={editingItem ? editingItem.weightPerPackage : newItem.weightPerPackage}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, weightPerPackage: parseNumber(e.target.value)}) : setNewItem({...newItem, weightPerPackage: parseNumber(e.target.value)})}
                    min={0.001}
                  />
                  {(() => {
                    const pkgLabel = (editingItem ? editingItem.packageType : newItem.packageType) || 'واحد خرید';
                    const rawUnit = (editingItem ? editingItem.unit : newItem.unit) || 'کیلوگرم';
                    const unitLabel = rawUnit === 'کیلویی' ? 'کیلوگرم' : rawUnit === 'عددی' ? 'عدد' : rawUnit;
                    const factorVal = (editingItem ? editingItem.weightPerPackage : newItem.weightPerPackage) || 1;
                    return (
                      <p className="text-[10px] text-zinc-400 mt-1 leading-relaxed">
                        هر ۱ <strong className="text-zinc-200">{pkgLabel}</strong> معادل{' '}
                        <strong className="text-sky-300 font-mono">{toPersianDigits(factorVal)}</strong>{' '}
                        <strong className="text-zinc-200">{unitLabel}</strong> است (نسبت تبدیل واحد خرید به واحد سنجش اصلی).
                      </p>
                    );
                  })()}
                </div>

                {/* 11. Quantity / Weight Per Package */}
                <div>
                  <label htmlFor="item-qpack-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">تعداد / وزن در بسته</label>
                  <input
                    id="item-qpack-input"
                    type="number"
                    step="any"
                    onFocus={handleFocus}
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all font-mono"
                    value={editingItem ? editingItem.qtyPerPackage : newItem.qtyPerPackage}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, qtyPerPackage: parseNumber(e.target.value)}) : setNewItem({...newItem, qtyPerPackage: parseNumber(e.target.value)})}
                    min={0.001}
                  />
                </div>

                {/* 11b. Pack Weight (Independent field, default 1, for kilogram/weight items) */}
                {isWeightKgUnit(editingItem ? editingItem.unit : newItem.unit) && (
                  <div>
                    <label htmlFor="item-pack-weight-input" className="block text-[11px] font-bold text-amber-300 mb-1.5">
                      وزن هر بسته (کیلوگرم)
                    </label>
                    <input
                      id="item-pack-weight-input"
                      type="number"
                      step="any"
                      onFocus={handleFocus}
                      className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-amber-500/30 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 hover:border-amber-500/50 transition-all font-mono"
                      value={editingItem ? (editingItem.packWeight ?? 1) : (newItem.packWeight ?? 1)}
                      onChange={(e) => {
                        const val = parseNumber(e.target.value);
                        if (editingItem) setEditingItem({ ...editingItem, packWeight: val });
                        else setNewItem({ ...newItem, packWeight: val });
                      }}
                      min={0.001}
                    />
                  </div>
                )}

                {/* 12. Calculated Item Total Weight (kg: qtyPerPackage × packWeight) or Count (countable: qtyPerPackage) */}
                {(() => {
                  const activeQtyPerPkg = (editingItem ? editingItem.qtyPerPackage : newItem.qtyPerPackage) || 1;
                  const activePackWeight = resolveItemPackWeight(editingItem || newItem);
                  const activePkg = (editingItem ? editingItem.packageType : newItem.packageType) || 'بسته';
                  const activeUnit = (editingItem ? editingItem.unit : newItem.unit) || 'کیلوگرم';
                  const activeIsCountable = isCountableUnit(activeUnit);
                  const calculatedItemVal = calculateItemPackageTotalWeight(activeQtyPerPkg, activePackWeight, activeUnit);
                  return (
                    <div>
                      <label htmlFor="item-calc-weight-output" className="block text-[11px] font-bold text-sky-400 mb-1.5">
                        {activeIsCountable
                          ? 'تعداد کالا (تعداد / وزن در بسته)'
                          : 'وزن کالا (تعداد/وزن در بسته × وزن هر بسته)'}
                      </label>
                      <div
                        id="item-calc-weight-output"
                        className="w-full px-3.5 py-2 text-xs bg-sky-950/20 border border-sky-500/35 rounded-xl text-sky-300 font-mono font-extrabold flex items-center justify-between gap-2 tabular-nums"
                      >
                        <span>{toPersianDigits(calculatedItemVal)}</span>
                        <span className="text-[10px] font-sans font-bold text-sky-400/80">
                          {activeIsCountable ? 'عدد' : (activeUnit === 'کیلویی' ? 'کیلوگرم' : activeUnit)} / {activePkg}
                        </span>
                      </div>
                      <div className="text-[10px] text-zinc-500 mt-1 font-mono tabular-nums">
                        {activeIsCountable
                          ? `${toPersianDigits(activeQtyPerPkg)} عدد در هر ${activePkg}`
                          : `${toPersianDigits(activeQtyPerPkg)} × ${toPersianDigits(activePackWeight)} = ${toPersianDigits(calculatedItemVal)} کیلوگرم`}
                      </div>
                    </div>
                  );
                })()}

                {/* 13. Default VAT Status (for Purchase Invoices) */}
                <div>
                  <label htmlFor="item-vat-status-select" className="block text-[11px] font-bold text-zinc-400 mb-1.5">
                    نوع مالیات ارزش افزوده (VAT)
                  </label>
                  <div className="flex items-center gap-2">
                    <select
                      id="item-vat-status-select"
                      className="flex-1 px-3 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all cursor-pointer"
                      value={(editingItem ? editingItem.vatStatus : newItem.vatStatus) || 'exempt'}
                      onChange={(e) => {
                        const v = e.target.value as 'exempt' | 'taxable' | 'special_rate';
                        if (editingItem) setEditingItem({ ...editingItem, vatStatus: v });
                        else setNewItem({ ...newItem, vatStatus: v });
                      }}
                    >
                      <option value="exempt" className="bg-zinc-950 text-zinc-100">معاف از مالیات (۰٪)</option>
                      <option value="taxable" className="bg-zinc-950 text-zinc-100">مشمول نرخ استاندارد دوره</option>
                      <option value="special_rate" className="bg-zinc-950 text-zinc-100">نرخ خاص (درصد دلخواه)</option>
                    </select>
                    {((editingItem ? editingItem.vatStatus : newItem.vatStatus) === 'special_rate') && (
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step="any"
                        placeholder="٪"
                        value={(editingItem ? editingItem.vatSpecialRatePercent : newItem.vatSpecialRatePercent) ?? ''}
                        onChange={(e) => {
                          const num = parseNumber(e.target.value);
                          if (editingItem) setEditingItem({ ...editingItem, vatSpecialRatePercent: num });
                          else setNewItem({ ...newItem, vatSpecialRatePercent: num });
                        }}
                        className="w-20 px-2.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 font-mono text-center"
                      />
                    )}
                  </div>
                </div>
              </div>

              {/* Dedicated Separated Barcodes Section */}
              <div className="p-4 rounded-xl bg-sky-950/15 border border-sky-500/25 space-y-3">
                <div className="flex items-center gap-2 text-[11px] font-extrabold text-sky-300 border-b border-sky-500/15 pb-2">
                  <ScanLine className="h-4 w-4 text-sky-400 shrink-0" />
                  <span>شناسه‌ها و بارکدهای کالا</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Product Barcode */}
                  <div>
                    <label htmlFor="item-barcode-input" className="block text-[11px] font-bold text-zinc-300 mb-1.5">شناسه بارکد کالا</label>
                    <input
                      id="item-barcode-input"
                      type="text"
                      className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 hover:border-zinc-700 transition-all font-mono"
                      value={editingItem ? editingItem.barcode : newItem.barcode}
                      onChange={(e) => editingItem ? setEditingItem({...editingItem, barcode: e.target.value}) : setNewItem({...newItem, barcode: e.target.value})}
                      placeholder="۶۲۶..."
                    />
                  </div>

                  {/* System Barcode */}
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <label htmlFor="item-sysbarcode-input" className="block text-[11px] font-bold text-sky-400">بارکد شناسه سیستمی</label>
                      <button
                        type="button"
                        onClick={() => {
                          const nextSys = generateNextSystemBarcode(db.items);
                          if (editingItem) setEditingItem({ ...editingItem, systemBarcode: nextSys });
                          else setNewItem({ ...newItem, systemBarcode: nextSys });
                        }}
                        className="text-[10px] font-bold text-sky-400 hover:text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 px-1.5 py-0.5 rounded-md cursor-pointer transition-colors"
                        title="تولید خودکار بارکد شناسه سیستمی یکتا"
                      >
                        تولید خودکار
                      </button>
                    </div>
                    <input
                      id="item-sysbarcode-input"
                      type="text"
                      dir="ltr"
                      className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-sky-500/30 rounded-xl text-sky-200 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-500 hover:border-sky-500/50 transition-all font-mono text-left"
                      value={(editingItem ? editingItem.systemBarcode : newItem.systemBarcode) || ''}
                      onChange={(e) => {
                        const val = toEnglishDigits(e.target.value).trim();
                        if (editingItem) setEditingItem({ ...editingItem, systemBarcode: val });
                        else setNewItem({ ...newItem, systemBarcode: val });
                      }}
                      placeholder="90000001"
                    />
                  </div>
                </div>
              </div>

              {/* Collapsible Optional Extended Specifications Toggle */}
              {(() => {
                const activeFormTarget = editingItem || newItem;
                const filledSpecsCount = countItemExtendedSpecs(activeFormTarget);
                return (
                  <div className="space-y-3 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowExtendedSpecsInForm(prev => !prev)}
                      className={`w-full flex items-center justify-between gap-2 px-4 py-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                        showExtendedSpecsInForm
                          ? 'bg-zinc-900 border-rose-500/40 text-zinc-100'
                          : 'bg-zinc-950/70 border-zinc-800 text-zinc-300 hover:border-zinc-700 hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <SlidersHorizontal className="h-4 w-4 text-rose-400" />
                        <span>مشخصات تکمیلی، نگهداری، حساسیت‌زا و دستور تولید (اختیاری)</span>
                        {filledSpecsCount > 0 && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                            {toPersianDigits(filledSpecsCount)} مورد تکمیل‌شده
                          </span>
                        )}
                      </span>
                      {showExtendedSpecsInForm ? (
                        <ChevronUp className="h-4 w-4 text-zinc-400" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-zinc-400" />
                      )}
                    </button>

                    {showExtendedSpecsInForm && (
                      <ItemExtendedSpecsFields
                        value={activeFormTarget}
                        primaryUnit={String(activeFormTarget.unit || '')}
                        onChange={(patch) => {
                          if (editingItem) {
                            setEditingItem({ ...editingItem, ...patch });
                          } else {
                            setNewItem({ ...newItem, ...patch });
                          }
                        }}
                      />
                    )}
                  </div>
                );
              })()}

              {/* Bottom Row: Active Checkbox & Actions */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pt-3 border-t border-zinc-800/80">
                <div className="flex items-center gap-2 select-none">
                  <input
                    id="item-active-checkbox"
                    type="checkbox"
                    className="rounded border-zinc-800 text-rose-600 focus:ring-rose-500/25 h-4 w-4 bg-zinc-950 cursor-pointer focus:ring-offset-zinc-900"
                    checked={editingItem ? editingItem.isActive : newItem.isActive}
                    onChange={(e) => editingItem ? setEditingItem({...editingItem, isActive: e.target.checked}) : setNewItem({...newItem, isActive: e.target.checked})}
                  />
                  <label htmlFor="item-active-checkbox" className="text-xs text-zinc-300 font-medium cursor-pointer leading-tight">
                    کالا فعال و قابل بکارگیری در فاکتورهای تدارکاتی و خرید باشد
                  </label>
                </div>

                <div className="flex items-center gap-2.5 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingItem(null);
                      setItemBarcodeScanFeedback(null);
                      setIsItemFormOpen(false);
                    }}
                    className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-300 text-xs font-semibold rounded-xl transition-all cursor-pointer"
                  >
                    انصراف و بازگشت
                  </button>
                  <button
                    type="submit"
                    className="flex-1 sm:flex-initial px-6 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold py-2.5 rounded-xl shadow-lg hover:shadow-rose-600/10 cursor-pointer flex items-center justify-center gap-1.5 transition-all"
                  >
                    <Save className="h-4 w-4" />
                    {editingItem ? 'اعمال اصلاحات کالا' : 'ثبت و تعریف کالا'}
                  </button>
                </div>
              </div>
            </form>

            {editingItem && (
              <div className="pt-4 border-t border-zinc-800/80">
                <PurchasePriceHistorySection
                  targetType="item"
                  targetId={editingItem.id}
                  targetName={editingItem.name}
                  accountId={editingItem.accountId || editingItem.code}
                  periodId={activePeriodId}
                  branchId={activeBranchId}
                />
              </div>
            )}
          </div>
          ) : (
          /* List Section */
          <div className="space-y-3">
            <UnifiedToolbar
              searchValue={itemSearch}
              onSearchChange={setItemSearch}
              searchPlaceholder="جستجو بر اساس نام، گروه، کد کالا، بارکد..."
              onAdd={() => {
                setEditingItem(null);
                setItemBarcodeScanFeedback(null);
                setIsItemFormOpen(true);
              }}
              addLabel={ERP_BUTTON_LABELS.add}
              hasActiveFilters={Boolean(itemSearch || itemCategoryFilter !== 'all' || itemWarehouseFilter !== 'all' || itemViewGroupMode !== 'flat')}
              onClearFilters={() => {
                setItemSearch('');
                setItemCategoryFilter('all');
                setItemWarehouseFilter('all');
                setItemViewGroupMode('flat');
              }}
              onDownloadTemplate={downloadSampleItemsCSV}
              onImportExcel={importItemsCSV}
              importAccept=".xlsx,.xls,.csv,.txt"
              onExportExcel={exportItemsCSV}
              onPrint={() => printElement('items-printable-section', 'فهرست کالاها و مواد اولیه')}
              extraSecondaryActions={
                <>
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    onClick={handleAssignMissingSystemBarcodes}
                    icon={<ScanLine className="h-3.5 w-3.5 text-sky-400" />}
                    title="تخصیص خودکار بارکد شناسه سیستمی یکتا به تمامی کالاهایی که هنوز بارکد سیستمی ندارند"
                  >
                    بارکد سیستمی{itemsMissingSystemBarcodeCount > 0 ? ` (${toPersianDigits(itemsMissingSystemBarcodeCount)})` : ''}
                  </ErpButton>
                  <label
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 rounded-xl text-[11px] font-bold cursor-pointer transition-all"
                    title="بروزرسانی قیمت‌های خرید و شناسایی ردیف‌های جدید بر اساس فایل اکسل"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-amber-400" />
                    <span>بروزرسانی قیمت (اکسل)</span>
                    <input
                      id="item-price-updater-file"
                      type="file"
                      accept=".xlsx, .xls, .csv"
                      onChange={handleImportCatalogPrices}
                      className="hidden"
                    />
                  </label>
                  <ErpButton
                    variant="danger"
                    size="sm"
                    onClick={clearAllItems}
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    title="حذف کلی تمامی رکوردهای کالا"
                  >
                    حذف کلی
                  </ErpButton>
                  {selectedItemIds.length > 0 && (
                    <ErpButton
                      variant="primary"
                      size="sm"
                      onClick={handleBatchDeleteItems}
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                    >
                      حذف دسته‌ای ({toPersianDigits(selectedItemIds.length)})
                    </ErpButton>
                  )}
                </>
              }
            />

            <UnifiedFilterBar columnsClass="grid-cols-1 sm:grid-cols-3">
              <div>
                <label className={UNIFIED_FILTER_LABEL_CLASS}>دسته‌بندی مواد اولیه</label>
                <select
                  id="item-category-filter-select"
                  value={itemCategoryFilter}
                  onChange={(e) => setItemCategoryFilter(e.target.value)}
                  className={UNIFIED_FILTER_SELECT_CLASS}
                >
                  <option value="all">همه دسته‌بندی‌های مواد اولیه</option>
                  {categories.map(cat => (
                    <option key={cat.id} value={cat.id}>{cat.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className={UNIFIED_FILTER_LABEL_CLASS}>انبار نگهداری</label>
                <select
                  id="item-warehouse-filter-select"
                  value={itemWarehouseFilter}
                  onChange={(e) => setItemWarehouseFilter(e.target.value)}
                  className={UNIFIED_FILTER_SELECT_CLASS}
                >
                  <option value="all">همه انبارها</option>
                  {itemWarehouseOptions.map(wh => (
                    <option key={wh} value={wh}>{wh}</option>
                  ))}
                  <option value="none">فاقد انبار مشخص</option>
                </select>
              </div>

              <div>
                <label className={UNIFIED_FILTER_LABEL_CLASS}>نحوه نمایش جدول</label>
                <select
                  value={itemViewGroupMode}
                  onChange={(e) => setItemViewGroupMode(e.target.value as 'flat' | 'grouped' | 'warehouse')}
                  className={UNIFIED_FILTER_SELECT_CLASS}
                >
                  <option value="flat">نمایش لیستی یکپارچه</option>
                  <option value="grouped">تفکیک بر اساس دسته‌بندی</option>
                  <option value="warehouse">تفکیک بر اساس انبار</option>
                </select>
              </div>
            </UnifiedFilterBar>

              {/* Feedback Toast Banner for System Barcodes & Bulk Edits */}
              {bulkEditFeedback && (
                <div className="bg-emerald-950/40 border border-emerald-500/35 text-emerald-300 px-4 py-2.5 rounded-xl text-xs font-bold flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle className="h-4 w-4 text-emerald-400 shrink-0" />
                    <span>{bulkEditFeedback}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBulkEditFeedback('')}
                    className="text-emerald-400 hover:text-white cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              )}

              {/* Bulk Edit Panel when items are selected */}
              {selectedItemIds.length > 0 && (
                <div className="bg-sky-950/30 border border-sky-500/40 p-4 rounded-2xl shadow-lg space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-500/20 pb-2.5">
                    <div className="flex items-center gap-2 text-sky-300 text-xs font-black">
                      <CheckSquare className="h-4 w-4 text-sky-400" />
                      <span>ویرایش دسته‌ای کالاهای انتخاب‌شده ({toPersianDigits(selectedItemIds.length)} کالا)</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {searchedItems.length > selectedItemIds.length && (
                        <button
                          type="button"
                          onClick={() => setSelectedItemIds(searchedItems.map(i => i.id))}
                          className="text-[11px] font-bold text-sky-300 hover:text-white bg-sky-900/40 hover:bg-sky-800/60 border border-sky-500/30 px-2.5 py-1 rounded-lg cursor-pointer transition-colors"
                        >
                          انتخاب همه نتایج فیلترشده ({toPersianDigits(searchedItems.length)})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSelectedItemIds([])}
                        className="text-[11px] font-bold text-zinc-400 hover:text-white bg-zinc-900 border border-zinc-700 px-2.5 py-1 rounded-lg cursor-pointer transition-colors"
                      >
                        لغو انتخاب
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                    <div>
                      <label className="block text-[11px] font-bold text-zinc-300 mb-1">تغییر انبار کالاهای انتخابی</label>
                      <select
                        value={bulkEditWarehouse}
                        onChange={(e) => setBulkEditWarehouse(e.target.value)}
                        className="w-full bg-zinc-950 border border-zinc-700 text-zinc-100 text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-sky-500 cursor-pointer font-bold"
                      >
                        <option value="__keep__">-- بدون تغییر انبار --</option>
                        <option value="__clear__">حذف انبار (فاقد انبار)</option>
                        {itemWarehouseOptions.map(wh => (
                          <option key={wh} value={wh}>{wh}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-zinc-300 mb-1">تغییر دسته‌بندی کالاهای انتخابی</label>
                      <select
                        value={bulkEditCategoryId}
                        onChange={(e) => setBulkEditCategoryId(e.target.value)}
                        className="w-full bg-zinc-950 border border-zinc-700 text-zinc-100 text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-sky-500 cursor-pointer font-bold"
                      >
                        <option value="__keep__">-- بدون تغییر دسته‌بندی --</option>
                        {categories.map(cat => (
                          <option key={cat.id} value={cat.id}>{cat.name}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-zinc-300 mb-1">تغییر واحد سنجش کالاهای انتخابی</label>
                      <select
                        value={bulkEditUnit}
                        onChange={(e) => setBulkEditUnit(e.target.value)}
                        className="w-full bg-zinc-950 border border-zinc-700 text-zinc-100 text-xs px-3 py-2 rounded-xl focus:outline-none focus:border-sky-500 cursor-pointer font-bold"
                      >
                        <option value="__keep__">-- بدون تغییر واحد سنجش --</option>
                        {primaryUnitsList.map(u => (
                          <option key={u.id} value={u.name}>{u.name} {u.symbol ? `(${u.symbol})` : ''}</option>
                        ))}
                        {!primaryUnitsList.some(u => u.name === 'کیلویی') && <option value="کیلویی">کیلویی</option>}
                        {!primaryUnitsList.some(u => u.name === 'عددی') && <option value="عددی">عددی</option>}
                      </select>
                    </div>

                    <div>
                      <button
                        type="button"
                        onClick={handleApplyBulkEditItems}
                        className="w-full bg-sky-600 hover:bg-sky-500 text-white text-xs font-extrabold py-2.5 px-4 rounded-xl shadow-lg shadow-sky-600/20 flex items-center justify-center gap-1.5 cursor-pointer transition-all"
                      >
                        <Save className="h-4 w-4" />
                        <span>اعمال تغییرات دسته‌ای</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {unmatchedCatalogPriceItems.length > 0 && (
                <div className="bg-amber-950/25 border-2 border-amber-500/30 p-5 rounded-2xl space-y-4 shadow-xl animate-fade-in my-4">
                  <div className="flex items-center gap-2 text-amber-500 border-b border-amber-900 pb-2">
                    <AlertTriangle className="h-5 w-5 text-amber-500 animate-bounce" />
                    <span className="text-xs font-black text-amber-400">تعریف و تنظیم شناسنامه کالاهای جدید شناسایی‌شده در فایل اکسل</span>
                  </div>
                  <p className="text-[11px] text-zinc-300 leading-relaxed">
                    تعداد <strong className="text-amber-300">{toPersianDigits(unmatchedCatalogPriceItems.length)} کالا</strong> با کدهای معین حسابداری زیر در کاتالوگ شما موجود نیستند. لطفاً مشخصات تکمیلی زیر را بررسی یا ثبت کرده تا به عنوان کالا یا مواد اولیه تعریف شوند:
                  </p>

                  <div className="overflow-x-auto border border-amber-500/20 rounded-xl bg-zinc-950/40">
                    <table className="min-w-full text-right text-xs">
                      <thead className="bg-amber-950/30 text-amber-300 border-b border-amber-905/30">
                        <tr>
                          <th className="px-3 py-2 font-bold text-right text-2xs">کد حسابداری</th>
                          <th className="px-3 py-2 font-bold text-right text-2xs text-[#fafafa]">کد کالا <span className="text-rose-500">*</span></th>
                          <th className="px-3 py-2 font-bold text-right text-2xs text-[#fafafa]">نام دقیق کالا <span className="text-rose-500">*</span></th>
                          <th className="px-3 py-2 font-bold text-right text-2xs text-[#fafafa]">گروه / دسته‌بندی</th>
                          <th className="px-1 py-2 font-bold text-center text-2xs text-[#fafafa]">واحد اصلی</th>
                          <th className="px-1 py-2 font-bold text-center text-2xs text-[#fafafa]">بسته‌بندی</th>
                          <th className="px-1 py-2 font-bold text-center text-2xs text-[#fafafa]">تعداد/بسته</th>
                          <th className="px-1 py-2 font-bold text-center text-2xs text-[#fafafa]">وزن/بسته</th>
                          <th className="px-1 py-2 font-bold text-center text-2xs text-[#fafafa]">هشدار کمبود</th>
                          <th className="px-3 py-2 font-bold text-right text-2xs text-[#fafafa]">انبار دپو</th>
                          <th className="px-3 py-2 font-bold text-left text-2xs text-amber-300">قیمت خرید (ریال)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-amber-900/20 text-zinc-300">
                        {unmatchedCatalogPriceItems.map((item, idx) => (
                          <tr key={item.id} className="hover:bg-amber-955/10">
                            <td className="px-3 py-3 font-mono text-amber-200 font-bold">{toPersianDigits(item.accountId)}</td>
                            <td className="px-1 py-2">
                              <input 
                                type="text" 
                                className="w-20 px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-center text-zinc-100 font-mono font-bold focus:outline-none focus:border-amber-500"
                                value={item.code} 
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'code', e.target.value)} 
                              />
                            </td>
                            <td className="px-1 py-2">
                              <input 
                                type="text" 
                                className="w-32 sm:w-48 px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-right text-zinc-100 font-bold focus:outline-none focus:border-amber-500"
                                value={item.name} 
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'name', e.target.value)} 
                              />
                            </td>
                            <td className="px-1 py-2 text-right">
                              <select 
                                className="px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-zinc-100 focus:outline-none focus:border-amber-500 text-[10px]"
                                value={item.categoryId}
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'categoryId', e.target.value)}
                              >
                                <option value="">-- انتخاب گروه --</option>
                                {categories.map(c => (
                                  <option key={c.id} value={c.id}>{c.name}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-1 py-2 text-center">
                              <select 
                                className="px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-zinc-200 focus:outline-none focus:border-amber-500 text-[10px]"
                                value={item.unit}
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'unit', e.target.value as any)}
                              >
                                <option value="کیلویی">کیلویی</option>
                                <option value="عددی">عددی</option>
                              </select>
                            </td>
                            <td className="px-1 py-2 text-center">
                              <select 
                                className="px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-zinc-200 focus:outline-none focus:border-amber-500 text-[10px]"
                                value={item.packageType}
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'packageType', e.target.value)}
                              >
                                {effectivePackageTypeOptions.map(pkgName => (
                                  <option key={pkgName} value={pkgName}>{pkgName}</option>
                                ))}
                                {item.packageType && !effectivePackageTypeOptions.includes(item.packageType) && (
                                  <option value={item.packageType}>{item.packageType}</option>
                                )}
                              </select>
                            </td>
                            <td className="px-1 py-2 text-center">
                              <input 
                                type="number" 
                                className="w-12 px-1 py-1 bg-zinc-900 border border-amber-500/30 rounded text-center text-zinc-100 font-mono focus:outline-none focus:border-amber-500"
                                value={item.qtyPerPackage} 
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'qtyPerPackage', parseNumber(e.target.value) || 1)} 
                              />
                            </td>
                            <td className="px-1 py-2 text-center">
                              <input 
                                type="number" 
                                className="w-12 px-1 py-1 bg-zinc-900 border border-amber-500/30 rounded text-center text-zinc-100 font-mono focus:outline-none focus:border-amber-500"
                                value={item.weightPerPackage} 
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'weightPerPackage', parseNumber(e.target.value) || 1)} 
                              />
                            </td>
                            <td className="px-1 py-2 text-center">
                              <input 
                                type="number" 
                                className="w-12 px-1 py-1 bg-zinc-900 border border-amber-500/30 rounded text-center text-zinc-100 font-mono focus:outline-none focus:border-amber-500"
                                value={item.reorderThreshold} 
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'reorderThreshold', parseNumber(e.target.value) || 10)} 
                              />
                            </td>
                            <td className="px-2 py-2 text-right">
                              <select 
                                className="px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-zinc-200 focus:outline-none focus:border-amber-500 text-[10px]"
                                value={item.warehouse}
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'warehouse', e.target.value)}
                              >
                                <option value="">-- انتخاب انبار دپو --</option>
                                {warehouses.map(wh => (
                                  <option key={wh.id} value={wh.name}>{wh.name}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-3 py-3 font-mono font-bold text-amber-400 text-left">
                              <input 
                                type="text" 
                                className="w-24 px-1 py-1 bg-zinc-900 border border-amber-500/30 rounded text-left text-zinc-100 font-mono focus:outline-none focus:border-amber-500"
                                value={formatWithCommas(item.price)} 
                                onChange={(e) => handleUnmatchedCatalogItemChange(idx, 'price', parseNumber(e.target.value) || 0)} 
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex justify-end gap-3 pt-1">
                    <button
                      type="button"
                      onClick={handleCreateUnmatchedCatalogItems}
                      className="flex items-center gap-1.5 px-5 py-2.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-amber-600/10 cursor-pointer transition-all"
                    >
                      <Check className="h-4 w-4" /> ثبت و تعریف کدهای جدید کاتالوگ و اعمال تغییرات
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        askConfirm(
                          'لغو تعاریف کالاها',
                          'آیا مایل به لغو و عدم ذخیره کدهای کالای جدید اکسل هستید؟',
                          () => setUnmatchedCatalogPriceItems([])
                        );
                      }}
                      className="px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-350 hover:text-white border border-zinc-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
                    >
                      انصراف و پاکسازی
                    </button>
                  </div>
                </div>
              )}

              {/* Items Table & Responsive Mobile List */}
              {(() => {
                const renderCatalogRow = (i: Item, iIdx: number, fallbackCatName?: string) => {
                  const isSelected = selectedItemIds.includes(i.id);
                  const specsCount = countItemExtendedSpecs(i);
                  const catLabel = categoryMap[i.categoryId] || fallbackCatName || 'مشترک';
                  return (
                    <tr
                      key={`${i.id}-${iIdx}`}
                      className={`group transition-colors ${
                        isSelected
                          ? 'bg-sky-50/90 dark:bg-sky-950/25'
                          : 'hover:bg-slate-50/90 dark:hover:bg-zinc-900/40'
                      }`}
                    >
                      <td className="px-1.5 py-2.5 text-center align-middle">
                        <input
                          type="checkbox"
                          className="rounded border-zinc-400 dark:border-zinc-700 text-rose-600 focus:ring-rose-500/25 h-3.5 w-3.5 bg-white dark:bg-zinc-950 cursor-pointer"
                          checked={isSelected}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedItemIds(prev => (prev.includes(i.id) ? prev : [...prev, i.id]));
                            } else {
                              setSelectedItemIds(prev => prev.filter(id => id !== i.id));
                            }
                          }}
                        />
                      </td>

                      {/* Code, Accounting ID & Barcodes Combined */}
                      <td className="px-2 py-2.5 align-middle overflow-hidden">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-rose-500/10 border border-rose-500/20 font-mono font-black text-rose-600 dark:text-rose-400 text-[10.5px] tabular-nums">
                            {i.code}
                          </span>
                          {i.accountId && (
                            <span className="text-[9.5px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums truncate" title={`کد معین: ${i.accountId}`}>
                              ({i.accountId})
                            </span>
                          )}
                        </div>
                        {i.systemBarcode && (
                          <div className="mt-1">
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-sky-500/10 border border-sky-500/25 text-sky-700 dark:text-sky-300 font-mono text-[9.5px] font-bold tabular-nums max-w-full truncate" title={`بارکد سیستمی: ${i.systemBarcode}`}>
                              {toPersianDigits(i.systemBarcode)}
                            </span>
                          </div>
                        )}
                        {i.barcode && (
                          <div className="text-[9.5px] font-mono text-zinc-500 dark:text-zinc-400 mt-0.5 tabular-nums truncate" title={`بارکد کالا: ${i.barcode}`}>
                            کالا: {i.barcode}
                          </div>
                        )}
                      </td>

                      {/* Item Title (عنوان کالا) - Crisp Black in Light Mode + Inline Status */}
                      <td className="px-2.5 py-2.5 align-middle overflow-hidden">
                        <div className="flex items-start gap-1.5">
                          <span
                            className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${i.isActive ? 'bg-emerald-500' : 'bg-zinc-400'}`}
                            title={i.isActive ? 'فعال' : 'غیرفعال'}
                          />
                          <div className="font-extrabold text-[12.5px] leading-snug text-black dark:text-zinc-100 break-words">
                            {i.name}
                          </div>
                        </div>
                        {(i.brandName || i.storageType || i.isAllergenic || !i.isActive) && (
                          <div className="flex flex-wrap items-center gap-1 mt-1 pr-3">
                            {!i.isActive && (
                              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 font-bold">
                                غیرفعال
                              </span>
                            )}
                            {i.brandName && (
                              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800/80 text-zinc-700 dark:text-zinc-300 font-medium truncate max-w-full">
                                برند: {i.brandName}
                              </span>
                            )}
                            {i.storageType && (
                              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-700 dark:text-sky-300 font-medium">
                                {i.storageType}
                              </span>
                            )}
                            {i.isAllergenic && (
                              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold">
                                حساسیت‌زا
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Category & Warehouse */}
                      <td className="px-2 py-2.5 align-middle overflow-hidden">
                        <span className="inline-block max-w-full truncate px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800/90 border border-zinc-200 dark:border-zinc-700/80 text-zinc-800 dark:text-zinc-200 font-bold text-[10px]" title={catLabel}>
                          {catLabel}
                        </span>
                        <div className="flex items-center gap-1 text-[10px] text-zinc-500 dark:text-zinc-400 mt-1 font-medium truncate" title={i.warehouse || 'بدون انبار'}>
                          <Building2 className="h-3 w-3 text-zinc-400 shrink-0" />
                          <span className="truncate">{i.warehouse || 'بدون انبار'}</span>
                        </div>
                      </td>

                      {/* Primary Unit & Purchase Unit / Conversion Factor / Calculated Weight */}
                      <td className="px-2 py-2.5 align-middle overflow-hidden">
                        <div className="font-bold text-[11.5px] text-zinc-800 dark:text-zinc-200 truncate">
                          {i.unit}
                        </div>
                        <div className="inline-flex items-center gap-1 max-w-full text-[9.5px] text-amber-700 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 rounded mt-0.5 font-mono font-bold tabular-nums truncate">
                          <span className="truncate">{i.packageType}</span>
                          <span className="shrink-0">
                            {isCountableUnit(i.unit)
                              ? `(${toPersianDigits(i.qtyPerPackage || 1)})`
                              : `(${toPersianDigits(i.qtyPerPackage || 1)}×${toPersianDigits(resolveItemPackWeight(i))})`}
                          </span>
                        </div>
                        <div className="text-[9.5px] text-sky-700 dark:text-sky-400 font-mono font-bold mt-0.5 tabular-nums truncate">
                          {isCountableUnit(i.unit)
                            ? `تعداد کالا: ${toPersianDigits(calculateItemPackageTotalWeight(i.qtyPerPackage, resolveItemPackWeight(i), i.unit))} عدد`
                            : `وزن کالا: ${toPersianDigits(calculateItemPackageTotalWeight(i.qtyPerPackage, resolveItemPackWeight(i), i.unit))} کیلو`}
                        </div>
                      </td>

                      {/* Base Price */}
                      <td className="px-2 py-2.5 align-middle text-left overflow-hidden">
                        <div className="font-mono font-black text-[12px] text-black dark:text-zinc-100 tabular-nums truncate">
                          {formatWithCommas(i.price)}
                        </div>
                        <div className="text-[9.5px] text-zinc-500 dark:text-zinc-400">ریال</div>
                      </td>

                      {/* Actions */}
                      <td className="px-1.5 py-2.5 align-middle text-center">
                        <div className="inline-flex items-center justify-center gap-1 flex-wrap">
                          <button
                            type="button"
                            onClick={() => openQuickSpecsModal(i)}
                            className={`h-7 px-1.5 border rounded-lg transition-all cursor-pointer inline-flex items-center gap-0.5 text-[10px] font-bold ${
                              specsCount > 0
                                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                                : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                            }`}
                            title="مشاهده و ویرایش مشخصات تکمیلی، نگهداری و دستور تولید"
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                            {specsCount > 0 && <span>{toPersianDigits(specsCount)}</span>}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPriceHistoryModalItem(i)}
                            className="h-7 w-7 inline-flex items-center justify-center border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 rounded-lg transition-all cursor-pointer"
                            title="تاریخچه قیمت خرید کالا (حسابداری سامان)"
                          >
                            <History className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => { setEditingItem(i); setShowExtendedSpecsInForm(false); setIsItemFormOpen(true); }}
                            className="h-7 w-7 inline-flex items-center justify-center border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-sky-50 dark:hover:bg-zinc-800 text-zinc-600 dark:text-zinc-400 hover:text-sky-700 dark:hover:text-white rounded-lg transition-all cursor-pointer"
                            title="ویرایش کالا"
                          >
                            <Edit2 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteItem(i.id)}
                            className="h-7 w-7 inline-flex items-center justify-center border border-rose-200 dark:border-rose-950/50 bg-rose-50/70 dark:bg-rose-950/20 hover:bg-rose-100 dark:hover:bg-rose-900/40 text-rose-600 dark:text-rose-400 rounded-lg transition-all cursor-pointer"
                            title="حذف کالا"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                };

                return (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-2xl bg-white dark:bg-slate-950/80 shadow-sm overflow-hidden">
                    {/* Subtle Table Top Meta Bar */}
                    <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-2 text-zinc-600 dark:text-zinc-400 font-semibold">
                        <span>فهرست شناسنامه کالاها</span>
                        <span className="px-2 py-0.5 rounded-md bg-zinc-200/70 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200 font-mono font-bold">
                          {toPersianDigits(searchedItems.length)} قلم
                        </span>
                        {selectedItemIds.length > 0 && (
                          <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-300 font-bold">
                            {toPersianDigits(selectedItemIds.length)} مورد انتخاب‌شده
                          </span>
                        )}
                      </div>
                      <div className="text-[10.5px] text-zinc-500 dark:text-zinc-400">
                        نمایش:{' '}
                        <strong className="text-zinc-800 dark:text-zinc-200">
                          {itemViewGroupMode === 'grouped'
                            ? 'گروه‌بندی بر اساس دسته‌بندی'
                            : itemViewGroupMode === 'warehouse'
                            ? 'گروه‌بندی بر اساس انبار'
                            : 'جدول یکپارچه'}
                        </strong>
                      </div>
                    </div>

                    {/* Desktop Executive Table — Zero Horizontal Scroll */}
                    <div id="items-printable-section" className="hidden md:block w-full">
                      <table className="w-full table-fixed divide-y divide-slate-200 dark:divide-slate-800 text-right">
                        <thead className="bg-slate-100/90 dark:bg-slate-900/95 sticky top-0 z-10">
                          <tr>
                            <th className="px-1.5 py-2.5 text-center w-9">
                              <input
                                type="checkbox"
                                className="rounded border-zinc-400 dark:border-zinc-700 text-rose-600 focus:ring-rose-500/25 h-3.5 w-3.5 bg-white dark:bg-zinc-950 cursor-pointer"
                                checked={paginatedSearchedItems.length > 0 && paginatedSearchedItems.every(i => selectedItemIds.includes(i.id))}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedItemIds(prev => {
                                      const newIds = [...prev];
                                      paginatedSearchedItems.forEach(i => {
                                        if (!newIds.includes(i.id)) newIds.push(i.id);
                                      });
                                      return newIds;
                                    });
                                  } else {
                                    const pageIds = paginatedSearchedItems.map(i => i.id);
                                    setSelectedItemIds(prev => prev.filter(id => !pageIds.includes(id)));
                                  }
                                }}
                              />
                            </th>
                            <th className="px-2 py-2.5 text-[10.5px] font-extrabold text-zinc-700 dark:text-zinc-300 w-[14%]">کد / بارکد</th>
                            <th className="px-2.5 py-2.5 text-[10.5px] font-extrabold text-zinc-900 dark:text-zinc-100 w-[26%]">عنوان کالا</th>
                            <th className="px-2 py-2.5 text-[10.5px] font-extrabold text-zinc-700 dark:text-zinc-300 w-[15%]">گروه و انبار</th>
                            <th className="px-2 py-2.5 text-[10.5px] font-extrabold text-zinc-700 dark:text-zinc-300 w-[18%]">واحد و بسته‌بندی</th>
                            <th className="px-2 py-2.5 text-[10.5px] font-extrabold text-zinc-700 dark:text-zinc-300 text-left w-[12%]">قیمت پایه</th>
                            <th className="px-1.5 py-2.5 text-[10.5px] font-extrabold text-zinc-700 dark:text-zinc-300 text-center w-[11%]">عملیات</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/80 dark:divide-zinc-800/70 text-xs">
                          {searchedItems.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="px-4 py-14 text-center text-zinc-500">
                                <AlertTriangle className="h-8 w-8 mx-auto text-zinc-400 mb-2.5 opacity-50" />
                                هیچ ردیف کالایی منطبق یافت نشد. از فرم بالا محصول یا ماده خام جدیدی بیافزایید.
                              </td>
                            </tr>
                          ) : itemViewGroupMode === 'grouped' ? (
                            (() => {
                              const categoryGroupMap: Record<string, Item[]> = {};
                              paginatedSearchedItems.forEach(item => {
                                const catKey = item.categoryId || 'uncategorized';
                                if (!categoryGroupMap[catKey]) categoryGroupMap[catKey] = [];
                                categoryGroupMap[catKey].push(item);
                              });

                              return Object.keys(categoryGroupMap).map(catKey => {
                                const catObj = categories.find(c => c.id === catKey);
                                const catName = catObj ? catObj.name : (catKey === 'uncategorized' ? 'بدون دسته‌بندی' : 'سایر');
                                const groupItems = categoryGroupMap[catKey] || [];
                                const totalPrice = groupItems.reduce((sum, item) => sum + (item.price || 0), 0);
                                const allGroupSelected = groupItems.length > 0 && groupItems.every(i => selectedItemIds.includes(i.id));

                                return (
                                  <React.Fragment key={`cat-group-section-${catKey}`}>
                                    <tr className="bg-rose-50/75 dark:bg-rose-950/25 border-y border-rose-200/70 dark:border-rose-900/40">
                                      <td colSpan={7} className="px-4 py-2.5 border-r-4 border-r-rose-500">
                                        <div className="flex items-center justify-between text-xs font-black">
                                          <div className="flex items-center gap-2.5">
                                            <input
                                              type="checkbox"
                                              className="rounded border-zinc-400 dark:border-zinc-700 text-rose-600 focus:ring-rose-500/25 h-3.5 w-3.5 bg-white dark:bg-zinc-950 cursor-pointer"
                                              checked={allGroupSelected}
                                              onChange={(e) => {
                                                const ids = groupItems.map(g => g.id);
                                                if (e.target.checked) {
                                                  setSelectedItemIds(prev => Array.from(new Set([...prev, ...ids])));
                                                } else {
                                                  setSelectedItemIds(prev => prev.filter(id => !ids.includes(id)));
                                                }
                                              }}
                                              title={`انتخاب همه کالاهای گروه ${catName}`}
                                            />
                                            <Folder className="h-4 w-4 text-rose-500 fill-rose-500/20" />
                                            <span className="text-[13px] font-extrabold text-zinc-900 dark:text-white">{catName}</span>
                                            <span className="bg-rose-500/15 text-rose-700 dark:text-rose-200 border border-rose-500/25 text-[10.5px] px-2 py-0.5 rounded-full font-bold">
                                              {toPersianDigits(groupItems.length)} کالا
                                            </span>
                                          </div>
                                          <div className="text-zinc-600 dark:text-zinc-400 text-[11px] font-mono">
                                            مجموع قیمت پایه:{' '}
                                            <span className="font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                                              {formatWithCommas(totalPrice)}
                                            </span>{' '}
                                            ریال
                                          </div>
                                        </div>
                                      </td>
                                    </tr>
                                    {groupItems.map((i, iIdx) => renderCatalogRow(i, iIdx, catName))}
                                  </React.Fragment>
                                );
                              });
                            })()
                          ) : itemViewGroupMode === 'warehouse' ? (
                            (() => {
                              const warehouseGroupMap: Record<string, Item[]> = {};
                              paginatedSearchedItems.forEach(item => {
                                const whKey = (item.warehouse || '').trim() || '__no_warehouse__';
                                if (!warehouseGroupMap[whKey]) warehouseGroupMap[whKey] = [];
                                warehouseGroupMap[whKey].push(item);
                              });

                              const sortedWhKeys = Object.keys(warehouseGroupMap).sort((a, b) => {
                                if (a === '__no_warehouse__') return 1;
                                if (b === '__no_warehouse__') return -1;
                                return a.localeCompare(b, 'fa');
                              });

                              return sortedWhKeys.map(whKey => {
                                const whName = whKey === '__no_warehouse__' ? 'فاقد انبار مشخص' : whKey;
                                const groupItems = warehouseGroupMap[whKey] || [];
                                const totalPrice = groupItems.reduce((sum, item) => sum + (item.price || 0), 0);
                                const allGroupSelected = groupItems.length > 0 && groupItems.every(i => selectedItemIds.includes(i.id));

                                return (
                                  <React.Fragment key={`wh-group-section-${whKey}`}>
                                    <tr className="bg-sky-50/75 dark:bg-sky-950/25 border-y border-sky-200/70 dark:border-sky-900/40">
                                      <td colSpan={7} className="px-4 py-2.5 border-r-4 border-r-sky-500">
                                        <div className="flex items-center justify-between text-xs font-black">
                                          <div className="flex items-center gap-2.5">
                                            <input
                                              type="checkbox"
                                              className="rounded border-zinc-400 dark:border-zinc-700 text-sky-600 focus:ring-sky-500/25 h-3.5 w-3.5 bg-white dark:bg-zinc-950 cursor-pointer"
                                              checked={allGroupSelected}
                                              onChange={(e) => {
                                                const ids = groupItems.map(g => g.id);
                                                if (e.target.checked) {
                                                  setSelectedItemIds(prev => Array.from(new Set([...prev, ...ids])));
                                                } else {
                                                  setSelectedItemIds(prev => prev.filter(id => !ids.includes(id)));
                                                }
                                              }}
                                              title={`انتخاب همه کالاهای انبار ${whName}`}
                                            />
                                            <Building2 className="h-4 w-4 text-sky-500" />
                                            <span className="text-[13px] font-extrabold text-zinc-900 dark:text-white">{whName}</span>
                                            <span className="bg-sky-500/15 text-sky-700 dark:text-sky-200 border border-sky-500/25 text-[10.5px] px-2 py-0.5 rounded-full font-bold">
                                              {toPersianDigits(groupItems.length)} کالا
                                            </span>
                                          </div>
                                          <div className="text-zinc-600 dark:text-zinc-400 text-[11px] font-mono">
                                            مجموع قیمت پایه:{' '}
                                            <span className="font-extrabold text-sky-700 dark:text-sky-300 tabular-nums">
                                              {formatWithCommas(totalPrice)}
                                            </span>{' '}
                                            ریال
                                          </div>
                                        </div>
                                      </td>
                                    </tr>
                                    {groupItems.map((i, iIdx) => renderCatalogRow(i, iIdx))}
                                  </React.Fragment>
                                );
                              });
                            })()
                          ) : (
                            paginatedSearchedItems.map((i, iIdx) => renderCatalogRow(i, iIdx))
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Clean Cards View */}
                    <div className="md:hidden divide-y divide-slate-200 dark:divide-zinc-800">
                      {searchedItems.length === 0 ? (
                        <div className="px-4 py-12 text-center text-zinc-500 text-xs">
                          <AlertTriangle className="h-7 w-7 mx-auto text-zinc-400 mb-2 opacity-50" />
                          هیچ ردیف کالایی منطبق یافت نشد.
                        </div>
                      ) : (
                        paginatedSearchedItems.map((i, idx) => {
                          const isSelected = selectedItemIds.includes(i.id);
                          const specsCount = countItemExtendedSpecs(i);
                          return (
                            <div
                              key={`m-${i.id}-${idx}`}
                              className={`p-3.5 space-y-2.5 ${isSelected ? 'bg-sky-50/70 dark:bg-sky-950/20' : ''}`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-start gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    className="mt-1 rounded border-zinc-400 dark:border-zinc-700 text-rose-600 h-3.5 w-3.5 cursor-pointer"
                                    checked={isSelected}
                                    onChange={(e) => {
                                      if (e.target.checked) setSelectedItemIds(prev => [...prev, i.id]);
                                      else setSelectedItemIds(prev => prev.filter(id => id !== i.id));
                                    }}
                                  />
                                  <div className="min-w-0">
                                    <div className="font-extrabold text-[13px] text-black dark:text-zinc-100 leading-snug">
                                      {i.name}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[10.5px]">
                                      <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-600 dark:text-rose-400 font-mono font-bold">
                                        {i.code}
                                      </span>
                                      {i.systemBarcode && (
                                        <span className="px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-700 dark:text-sky-300 font-mono font-bold">
                                          {toPersianDigits(i.systemBarcode)}
                                        </span>
                                      )}
                                      <span className="px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300">
                                        {categoryMap[i.categoryId] || 'مشترک'}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                                <div className="text-left shrink-0">
                                  <div className="font-mono font-black text-xs text-black dark:text-zinc-100 tabular-nums">
                                    {formatWithCommas(i.price)}
                                  </div>
                                  <div className="text-[10px] text-zinc-500">ریال</div>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-zinc-800/70 text-[11px]">
                                <div className="flex flex-wrap items-center gap-2 text-zinc-600 dark:text-zinc-400">
                                  <span>{i.unit}</span>
                                  <span className="text-amber-700 dark:text-amber-400 font-mono font-bold">
                                    {i.packageType}{' '}
                                    {isCountableUnit(i.unit)
                                      ? `(${toPersianDigits(i.qtyPerPackage || 1)})`
                                      : `(${toPersianDigits(i.qtyPerPackage || 1)}×${toPersianDigits(resolveItemPackWeight(i))})`}
                                  </span>
                                  <span className="text-sky-700 dark:text-sky-400 font-mono font-bold">
                                    {isCountableUnit(i.unit)
                                      ? `تعداد کالا: ${toPersianDigits(calculateItemPackageTotalWeight(i.qtyPerPackage, resolveItemPackWeight(i), i.unit))} عدد`
                                      : `وزن کالا: ${toPersianDigits(calculateItemPackageTotalWeight(i.qtyPerPackage, resolveItemPackWeight(i), i.unit))} کیلو`}
                                  </span>
                                  {i.warehouse && (
                                    <span className="text-zinc-500">({i.warehouse})</span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => openQuickSpecsModal(i)}
                                    className="h-7 px-2 border border-zinc-200 dark:border-zinc-800 rounded-lg text-[10px] font-bold text-zinc-700 dark:text-zinc-300 inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <SlidersHorizontal className="h-3.5 w-3.5" />
                                    {specsCount > 0 && <span>{toPersianDigits(specsCount)}</span>}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPriceHistoryModalItem(i)}
                                    className="h-7 w-7 inline-flex items-center justify-center border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 text-indigo-700 dark:text-indigo-300 rounded-lg cursor-pointer"
                                    title="تاریخچه قیمت خرید کالا"
                                  >
                                    <History className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => { setEditingItem(i); setShowExtendedSpecsInForm(false); setIsItemFormOpen(true); }}
                                    className="h-7 w-7 inline-flex items-center justify-center border border-zinc-200 dark:border-zinc-800 rounded-lg text-zinc-700 dark:text-zinc-300 cursor-pointer"
                                  >
                                    <Edit2 className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => deleteItem(i.id)}
                                    className="h-7 w-7 inline-flex items-center justify-center border border-rose-200 dark:border-rose-900/50 rounded-lg text-rose-600 dark:text-rose-400 cursor-pointer"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    {/* Pagination Controls for Catalog */}
                    <PaginationControl
                      currentPage={catalogPage}
                      totalItems={searchedItems.length}
                      pageSize={catalogPageSize}
                      onPageChange={setCatalogPage}
                      onPageSizeChange={setCatalogPageSize}
                      pageSizeOptions={[25, 50, 100, 200, 500]}
                      itemName="کالا"
                    />
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 2: PACKAGING CATEGORIES ==================== */}
      {activeTab === 'categories' && (
        <div className="space-y-6 animate-fade-in">
          {isCategoryFormOpen ? (
            /* Create Category Form (Table hidden while adding) */
            <div className="max-w-xl mx-auto bg-zinc-900/40 border border-zinc-800 backdrop-blur-md p-6 rounded-2xl space-y-4 shadow-xl">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
                <h3 className="text-xs font-black text-zinc-100 flex items-center gap-2">
                  <Plus className="h-4.5 w-4.5 text-rose-500" />
                  تعریف دسته‌بندی جدید مواد اولیه
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setNewCatName('');
                    setIsCategoryFormOpen(false);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span>بازگشت و انصراف</span>
                </button>
              </div>
              <form onSubmit={handleAddCategory} className="space-y-4">
                <div>
                  <label htmlFor="cat-name-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">عنوان گروه مواد اولیه</label>
                  <input
                    id="cat-name-input"
                    type="text"
                    autoFocus
                    className="w-full px-3.5 py-2.5 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all"
                    placeholder="مثال: آردها، ادویه‌جات، محصولات مایع"
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    required
                  />
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setNewCatName('');
                      setIsCategoryFormOpen(false);
                    }}
                    className="w-1/2 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold py-2.5 rounded-xl transition-all cursor-pointer"
                  >
                    بازگشت و انصراف
                  </button>
                  <button
                    type="submit"
                    className="w-1/2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold py-2.5 rounded-xl shadow-lg transition-all cursor-pointer"
                  >
                    ثبت دسته‌بندی
                  </button>
                </div>
              </form>
            </div>
          ) : (
            /* Categories Table (Default view) */
            <div className="space-y-4">
              <UnifiedToolbar
                searchValue={catSearch}
                onSearchChange={setCatSearch}
                searchPlaceholder="جستجو در دسته‌بندی مواد اولیه..."
                onAdd={() => {
                  setNewCatName('');
                  setIsCategoryFormOpen(true);
                }}
                addLabel="افزودن دسته‌بندی جدید"
                onDownloadTemplate={downloadSampleCategoriesCSV}
                onImportExcel={importCategoryCSV}
                importAccept=".xlsx,.xls,.csv"
                onExportExcel={exportCategoryCSV}
                onPrint={() => printElement('item-categories-printable-section', 'فهرست دسته‌بندی مواد اولیه')}
                extraSecondaryActions={
                  <ErpButton
                    variant="danger"
                    size="sm"
                    onClick={clearAllCategories}
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                  >
                    حذف کلی دسته‌ها
                  </ErpButton>
                }
              />

              <div id="item-categories-printable-section" className="overflow-x-auto border border-slate-800 rounded-2xl bg-slate-950/70 backdrop-blur-md">
                <table className="min-w-full divide-y divide-slate-800 text-right">
                  <thead className="bg-slate-900/90 text-slate-400">
                    <tr>
                      <th className="px-5 py-3.5 text-2xs font-bold tracking-wider text-zinc-400">عنوان دسته‌بندی انبار</th>
                      <th className="px-5 py-3.5 text-2xs font-bold tracking-wider text-zinc-400 text-center">عملیات مدیریت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900/45 text-xs text-zinc-300">
                    {searchedCategories.map(c => (
                      <tr key={c.id} className="hover:bg-zinc-900/10 transition-colors">
                        <td className="px-5 py-4">
                          {editingCatId === c.id ? (
                            <div className="flex gap-2.5">
                              <input
                                id={`cat-edit-input-${c.id}`}
                                type="text"
                                className="border border-zinc-800 rounded-xl px-3 py-1.5 text-xs bg-zinc-950 text-zinc-100 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-500/20"
                                value={catNameInput}
                                onChange={(e) => setCatNameInput(e.target.value)}
                              />
                              <button
                                onClick={() => saveCategoryEdit(c.id)}
                                className="bg-emerald-600 hover:bg-emerald-500 text-white px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all"
                              >
                                ثبت
                              </button>
                              <button
                                onClick={() => setEditingCatId(null)}
                                className="border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 px-3.5 py-1.5 rounded-xl text-xs text-zinc-300 transition-all"
                              >
                                لغو
                              </button>
                            </div>
                          ) : (
                            <span className="font-extrabold text-zinc-100" style={{ color: '#fafafa' }}>{c.name}</span>
                          )}
                        </td>
                        <td className="px-5 py-4 text-center">
                          <div className="flex justify-center gap-2">
                            <button
                              onClick={() => {
                                setEditingCatId(c.id);
                                setCatNameInput(c.name);
                              }}
                              className="text-zinc-400 hover:text-white text-xs border border-zinc-850 bg-zinc-900/50 hover:bg-zinc-800 p-1 px-3 rounded-lg transition-all"
                            >
                              ویرایش
                            </button>
                            <button
                              onClick={() => deleteCategory(c.id)}
                              className="text-rose-450 hover:text-rose-400 text-xs border border-rose-955/20 bg-rose-955/10 p-1 px-3 rounded-lg transition-all"
                            >
                              حذف
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB: UNITS OF MEASUREMENT ==================== */}
      {activeTab === 'units' && (
        <div className="space-y-5 animate-fade-in">
          {/* Segmented Sub-Tabs: Primary Units vs Purchase Units */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-zinc-900/50 border border-zinc-800 rounded-2xl p-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setUnitSubTab('primary');
                  setEditingUnit(null);
                  setIsUnitFormOpen(false);
                  setUnitSearch('');
                }}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  unitSubTab === 'primary'
                    ? 'bg-rose-600 text-white shadow-md'
                    : 'bg-zinc-950 border border-zinc-800 text-zinc-300 hover:text-white hover:bg-zinc-800'
                }`}
              >
                <Scale className="h-3.5 w-3.5" />
                <span>واحدهای سنجش اصلی</span>
                <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-black/25 font-mono">
                  {toPersianDigits(primaryUnitsList.length)}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setUnitSubTab('purchase');
                  setEditingUnit(null);
                  setIsUnitFormOpen(false);
                  setUnitSearch('');
                }}
                className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  unitSubTab === 'purchase'
                    ? 'bg-amber-600 text-white shadow-md'
                    : 'bg-zinc-950 border border-zinc-800 text-zinc-300 hover:text-white hover:bg-zinc-800'
                }`}
              >
                <Package className="h-3.5 w-3.5" />
                <span>واحد خرید کالا (بسته‌بندی)</span>
                <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-black/25 font-mono">
                  {toPersianDigits(purchaseUnitsList.length)}
                </span>
              </button>
            </div>
            <div className="text-[11px] text-zinc-400 px-2">
              {unitSubTab === 'purchase'
                ? 'واحدهای خرید و بسته‌بندی (مانند کارتن، گونی، سطل، حلب، جعبه) در فیلد «واحد خرید کالا» شناسنامه کالا و انبارگردانی نمایش داده می‌شوند.'
                : 'واحدهای سنجش اصلی (مانند کیلوگرم، عدد، لیتر) مبنای نگهداری موجودی و قیمت پایه کالا هستند.'}
            </div>
          </div>

          {isUnitFormOpen ? (
            /* Create/Edit Unit Form (Table hidden while adding/editing) */
            <div className="max-w-xl mx-auto bg-zinc-900/40 border border-zinc-800 backdrop-blur-md p-6 rounded-2xl space-y-4 shadow-xl">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
                <h3 className="text-xs font-black text-zinc-100 flex items-center gap-2">
                  {unitSubTab === 'purchase' ? (
                    <Package className="h-4.5 w-4.5 text-amber-500" />
                  ) : (
                    <Ruler className="h-4.5 w-4.5 text-rose-500" />
                  )}
                  {editingUnit
                    ? unitSubTab === 'purchase'
                      ? 'ویرایش واحد خرید کالا'
                      : 'ویرایش واحد سنجش اصلی'
                    : unitSubTab === 'purchase'
                    ? 'تعریف واحد خرید کالای جدید'
                    : 'تعریف واحد سنجش اصلی جدید'}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setEditingUnit(null);
                    setNewUnit({ name: '', symbol: '', description: '' });
                    setIsUnitFormOpen(false);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span>بازگشت و انصراف</span>
                </button>
              </div>
              <form onSubmit={handleAddOrUpdateUnit} className="space-y-4">
                <div>
                  <label htmlFor="unit-name-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">
                    {unitSubTab === 'purchase'
                      ? 'نام واحد خرید کالا (الزامی)'
                      : 'نام واحد سنجش اصلی (الزامی)'}
                  </label>
                  <input
                    id="unit-name-input"
                    type="text"
                    autoFocus
                    className="w-full px-3.5 py-2.5 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all font-bold"
                    placeholder={
                      unitSubTab === 'purchase'
                        ? 'مثال: کارتن، گونی، سطل، حلب، جعبه، بطری، شانه'
                        : 'مثال: کیلوگرم، عدد، لیتر، گرم'
                    }
                    value={editingUnit ? editingUnit.name : newUnit.name}
                    onChange={(e) => editingUnit ? setEditingUnit({ ...editingUnit, name: e.target.value }) : setNewUnit({ ...newUnit, name: e.target.value })}
                    required
                  />
                </div>

                <div>
                  <label htmlFor="unit-symbol-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">نماد اختصاری لاتین / تجاری</label>
                  <input
                    id="unit-symbol-input"
                    type="text"
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all font-mono"
                    placeholder={
                      unitSubTab === 'purchase'
                        ? 'مثال: ctn, sack, bucket, tin, box'
                        : 'مثال: kg, pcs, L, g'
                    }
                    value={editingUnit ? (editingUnit.symbol || '') : newUnit.symbol}
                    onChange={(e) => editingUnit ? setEditingUnit({ ...editingUnit, symbol: e.target.value }) : setNewUnit({ ...newUnit, symbol: e.target.value })}
                  />
                </div>

                <div>
                  <label htmlFor="unit-desc-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">توضیحات و کاربرد</label>
                  <textarea
                    id="unit-desc-input"
                    rows={3}
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 transition-all"
                    placeholder={
                      unitSubTab === 'purchase'
                        ? 'توضیحات درباره نحوه خرید، بسته‌بندی تحویلی یا کاربرد در انبار...'
                        : 'توضیحات درباره نحوه انبارگردانی یا سنجش مواد اولیه...'
                    }
                    value={editingUnit ? (editingUnit.description || '') : newUnit.description}
                    onChange={(e) => editingUnit ? setEditingUnit({ ...editingUnit, description: e.target.value }) : setNewUnit({ ...newUnit, description: e.target.value })}
                  />
                </div>

                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingUnit(null);
                      setNewUnit({ name: '', symbol: '', description: '' });
                      setIsUnitFormOpen(false);
                    }}
                    className="w-1/2 px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-xl text-xs font-bold transition-all cursor-pointer"
                  >
                    بازگشت و انصراف
                  </button>
                  <button
                    type="submit"
                    className={`w-1/2 text-white text-xs font-bold py-2.5 rounded-xl shadow-lg transition-all cursor-pointer flex items-center justify-center gap-2 ${
                      unitSubTab === 'purchase'
                        ? 'bg-amber-600 hover:bg-amber-500'
                        : 'bg-rose-600 hover:bg-rose-500'
                    }`}
                  >
                    <Save className="h-4 w-4" />
                    {editingUnit
                      ? 'ثبت تغییرات'
                      : unitSubTab === 'purchase'
                      ? 'ثبت واحد خرید جدید'
                      : 'ثبت واحد سنجش جدید'}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            /* Units Table (Default view) */
            <div className="space-y-4">
              <UnifiedToolbar
                searchValue={unitSearch}
                onSearchChange={setUnitSearch}
                searchPlaceholder={
                  unitSubTab === 'purchase'
                    ? 'جستجو در واحدهای خرید کالا...'
                    : 'جستجو در واحدهای سنجش اصلی انبار...'
                }
                onAdd={() => {
                  setEditingUnit(null);
                  setNewUnit({ name: '', symbol: '', description: '' });
                  setIsUnitFormOpen(true);
                }}
                addLabel={unitSubTab === 'purchase' ? 'افزودن واحد خرید جدید' : 'افزودن واحد سنجش جدید'}
                onDownloadTemplate={downloadSampleUnitsExcel}
                onImportExcel={importUnitsFile}
                importAccept=".xlsx,.xls,.csv"
                onExportExcel={exportUnitsExcel}
                onPrint={() =>
                  printElement(
                    'item-units-printable-section',
                    unitSubTab === 'purchase'
                      ? 'فهرست واحدهای خرید کالا'
                      : 'فهرست واحدهای سنجش اصلی انبار'
                  )
                }
                extraSecondaryActions={
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    onClick={handleResetDefaultUnits}
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                  >
                    {unitSubTab === 'purchase' ? 'واحدهای خرید پیش‌فرض' : 'بازنشانی پیش‌فرض'}
                  </ErpButton>
                }
              />

              <div id="item-units-printable-section" className="overflow-x-auto border border-slate-800 rounded-2xl bg-slate-950/70 backdrop-blur-md">
                <table className="min-w-full divide-y divide-slate-800 text-right">
                  <thead className="bg-slate-900/90 text-slate-400">
                    <tr>
                      <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400">
                        {unitSubTab === 'purchase'
                          ? 'نام واحد خرید کالا'
                          : 'نام واحد سنجش اصلی'}
                      </th>
                      <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400">نماد اختصاری</th>
                      <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400">توضیحات و کاربرد</th>
                      <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400 text-center">کالاهای تخصیصی</th>
                      <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400 text-center">عملیات مدیریت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900/45 text-xs text-zinc-300">
                    {searchedUnits.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-zinc-500">
                          {unitSubTab === 'purchase'
                            ? 'هنوز واحد خریدی تعریف نشده است. می‌توانید مورد جدید ثبت کنید یا از دکمه «واحدهای خرید پیش‌فرض» استفاده کنید.'
                            : 'هیچ واحد سنجش اصلی تعریف یا یافت نشده است.'}
                        </td>
                      </tr>
                    ) : (
                      searchedUnits.map(unit => {
                        const linkedItemsCount =
                          unitSubTab === 'purchase'
                            ? items.filter(i => i.packageType === unit.name).length
                            : items.filter(i => i.unit === unit.name).length;
                        return (
                          <tr key={unit.id} className="hover:bg-zinc-900/10 transition-colors">
                            <td className="px-4 py-4 font-bold text-white text-xs flex items-center gap-2">
                              {unitSubTab === 'purchase' ? (
                                <Package className="h-4 w-4 text-amber-500" />
                              ) : (
                                <Scale className="h-4 w-4 text-rose-500" />
                              )}
                              {unit.name}
                            </td>
                            <td
                              className={`px-4 py-4 font-mono text-xs font-semibold ${
                                unitSubTab === 'purchase'
                                  ? 'text-amber-400'
                                  : 'text-rose-400'
                              }`}
                            >
                              {unit.symbol || '-'}
                            </td>
                            <td className="px-4 py-4 text-zinc-400 text-xs max-w-xs truncate">
                              {unit.description || '-'}
                            </td>
                            <td className="px-4 py-4 text-center">
                              <span className="bg-zinc-900 border border-zinc-800 text-zinc-300 text-[11px] px-2.5 py-1 rounded-full font-bold">
                                {toPersianDigits(linkedItemsCount)} کالا
                              </span>
                            </td>
                            <td className="px-4 py-4 text-center">
                              <div className="flex justify-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingUnit(unit);
                                    setIsUnitFormOpen(true);
                                  }}
                                  className="text-zinc-400 hover:text-white text-xs border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 p-1 px-3 rounded-lg transition-all cursor-pointer"
                                  title="ویرایش"
                                >
                                  ویرایش
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteUnit(unit.id)}
                                  className="text-rose-400 hover:text-rose-300 text-xs border border-rose-950/40 bg-rose-950/20 hover:bg-rose-900/30 p-1 px-3 rounded-lg transition-all cursor-pointer"
                                  title="حذف"
                                >
                                  حذف
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3: REGISTER PURCHASE FACTOR ==================== */}
      {activeTab === 'purchases' && (
        <div className="space-y-6 animate-fade-in">
          <PurchaseInvoiceWorkspace
            db={db}
            onUpdateDb={onUpdateDb}
            activeBranchId={activeBranchId || 'main'}
            activePeriodId={activePeriodId}
            canApprove={true}
            onOfficialStatsChange={setOfficialPurchaseStats}
          />

          <div className="border-t border-zinc-800 pt-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-black text-zinc-300">
                  آرشیو خرید دوره‌ای قبلی و ورود گروهی اکسل ({toPersianDigits(purchases.length)} رکورد)
                </div>
                <div className="text-[11px] text-zinc-500">
                  برای ثبت خریدهای رسمی متصل به انبار، مالیات خرید (VAT)، تفصیلی تأمین‌کننده و دفترکل، از سامانه رسمی بالا استفاده کنید.
                </div>
              </div>
              <ErpButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowLegacyPurchases((prev) => !prev)}
              >
                {showLegacyPurchases ? 'بستن آرشیو خرید قبلی' : 'مشاهده آرشیو خرید قبلی / ورود اکسل'}
              </ErpButton>
            </div>
          {showLegacyPurchases && (
          <>
          {isPurchaseFormOpen ? (
          <div className="relative z-20 bg-zinc-900/40 border border-zinc-800 backdrop-blur-md p-6 rounded-2xl space-y-4 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
              <h3 className="text-xs font-black text-zinc-100 flex items-center gap-1.5">
                <Plus className="h-4.5 w-4.5 text-rose-500" />
                ثبت و الحاق فاکتور خرید تدارکات و مواد اولیه
              </h3>
              <ErpButton
                type="button"
                variant="secondary"
                size="sm"
                icon={<ArrowRight className="h-3.5 w-3.5" />}
                onClick={() => setIsPurchaseFormOpen(false)}
              >
                انصراف و بازگشت
              </ErpButton>
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label htmlFor="purch-supplier-select" className="block text-[11px] font-bold text-zinc-400 mb-1.5">انتخاب تامین کننده فعال</label>
                <select
                  id="purch-supplier-select"
                  className="w-full px-3.5 py-2.5 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 cursor-pointer"
                  value={selectedSupplierId}
                  onChange={handleSupplierChange}
                >
                  <option value="" className="bg-zinc-950 text-zinc-400">-- انتخاب شرکت تامین‌کننده کالا --</option>
                  {suppliers.map(s => (
                    <option key={s.id} value={s.id} className="bg-zinc-950 text-zinc-100">{s.name} ({toPersianDigits(s.phone)})</option>
                  ))}
                </select>
              </div>

              <div>
                <ShamsiDatePicker
                  id="purch-date-input"
                  label="تاریخ ثبت فاکتور تدارکات (انتخابگر شمسی)"
                  value={invoiceDate}
                  onChange={setInvoiceDate}
                  labelClassName="block text-[11px] font-bold text-zinc-400"
                  buttonClassName="w-full flex items-center justify-between px-3.5 py-2.5 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs font-bold cursor-pointer hover:bg-zinc-900 transition-all focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                />
              </div>

              <div>
                <label htmlFor="purch-id-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">شماره فاکتور فیزیکی خرید</label>
                <input
                  id="purch-id-input"
                  type="text"
                  className="w-full px-3.5 py-2.5 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs font-mono font-bold placeholder-zinc-600 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                  value={invoiceNo}
                  onChange={(e) => setInvoiceNo(e.target.value)}
                  placeholder="مانند F-4309"
                />
              </div>
            </div>

            {/* In-Factor Item Builder */}
            {selectedSupplierId && (
              <div className="bg-zinc-950/40 p-5 rounded-2xl border border-zinc-850 space-y-4.5 mt-4">
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center border-b border-zinc-850 pb-2.5 mb-1.5 gap-2">
                  <h4 className="text-xs font-extrabold text-[#fafafa] flex items-center gap-1.5">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-500"></span>
                    افزودن اقلام به این فاکتور:
                  </h4>
                  <div className="flex items-center gap-2">
                    <label 
                      htmlFor="purch-excel-import" 
                      className="flex items-center gap-1 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-350 hover:text-white border border-zinc-700 rounded-lg text-3xs sm:text-2xs font-extrabold transition-all cursor-pointer shadow-md"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-500" />
                      بارگذاری اقلام فاکتور از اکسل / CSV
                    </label>
                    <input 
                      id="purch-excel-import" 
                      type="file" 
                      accept=".xlsx, .xls, .csv" 
                      className="hidden" 
                      onChange={handleImportPurchaseInvoiceFile} 
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                  
                  <div className="sm:col-span-2 text-zinc-100">
                    <label htmlFor="purch-item-select" className="block text-[11px] font-bold text-zinc-400 mb-1.5">اکانتینگ و کاتالوگ کالا</label>
                    <SearchableSelect
                      id="purch-item-select"
                      value={selectedItemId}
                      onChange={(val) => handleItemSelectChanges(val)}
                      options={activeItemsList.map(i => ({
                        value: i.id,
                        label: `${i.code} | ${i.name} (آخرین قیمت: ${formatWithCommas(i.price)} ریال)`
                      }))}
                      placeholder="-- جستجو در نام یا کد کالا بابت بارگیری در فاکتور --"
                    />
                  </div>

                  <div>
                    <label htmlFor="purch-item-qty" className="block text-[11px] font-bold text-zinc-400 mb-1.5">مقدار کل خرید (عدد/کیلو)</label>
                    <input
                      id="purch-item-qty"
                      type="number"
                      step="any"
                      onFocus={handleFocus}
                      className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 font-mono focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                      value={invoiceItemQty}
                      onChange={(e) => setInvoiceItemQty(parseNumber(e.target.value))}
                    />
                  </div>

                  <div>
                    <label htmlFor="purch-item-price" className="block text-[11px] font-bold text-zinc-400 mb-1.5">قیمت خرید نهایی بابت هر واحد (ریال)</label>
                    <input
                      id="purch-item-price"
                      type="text"
                      onFocus={handleFocus}
                      className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 font-mono font-bold text-rose-400 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                      value={formatWithCommas(invoiceItemPrice)}
                      onChange={(e) => setInvoiceItemPrice(parseNumber(e.target.value))}
                    />
                  </div>
                </div>

                {selectedItemData && (
                  <div className="text-2xs bg-zinc-950 border border-zinc-850 p-3 rounded-xl grid grid-cols-2 sm:grid-cols-5 gap-2 text-zinc-400">
                    <div>واحد خرید کالا: <strong className="font-semibold text-zinc-200">{selectedItemData.packageType}</strong></div>
                    <div>ضریب تبدیل: <strong className="font-semibold text-zinc-200 font-mono">{toPersianDigits(selectedItemData.weightPerPackage || 1)}</strong></div>
                    <div>تعداد / وزن در بسته: <strong className="font-semibold text-zinc-200 font-mono">{toPersianDigits(selectedItemData.qtyPerPackage || 1)}</strong></div>
                    <div>
                      {isCountableUnit(selectedItemData.unit) ? 'تعداد کالا:' : 'وزن کالا:'}{' '}
                      <strong className="font-semibold text-sky-300 font-mono">
                        {toPersianDigits(calculateItemPackageTotalWeight(selectedItemData.qtyPerPackage, resolveItemPackWeight(selectedItemData), selectedItemData.unit))}{' '}
                        {isCountableUnit(selectedItemData.unit) ? 'عدد' : 'کیلو'}
                      </strong>
                    </div>
                    <div>واحد سنجش کالا: <strong className="font-semibold text-zinc-200">{selectedItemData.unit}</strong></div>
                  </div>
                )}

                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    onClick={addPurchaseItemToCurrentSession}
                    className="px-5 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold rounded-xl border border-zinc-700 hover:shadow-lg transition-all cursor-pointer"
                  >
                    افزودن به لیست فاکتور
                  </button>
                </div>
              </div>
            )}

            {unmatchedPurchasedItems.length > 0 && (
              <div className="bg-amber-950/20 border-2 border-amber-500/30 p-5 rounded-2xl space-y-4 shadow-xl animate-fade-in my-4">
                <div className="flex items-center gap-2 text-amber-500 border-b border-amber-900 pb-2">
                  <AlertTriangle className="h-5 w-5 text-amber-500 animate-bounce" />
                  <span className="text-xs font-black text-amber-400">تعریف و تنظیم کاتالوگ کالاهای جدید شناسایی‌شده در فایل اکسل</span>
                </div>
                <p className="text-[11px] text-zinc-300 leading-relaxed">
                  تعداد <strong className="text-amber-300">{toPersianDigits(unmatchedPurchasedItems.length)} کالا</strong> با کدهای حسابداری زیر در سیستم تعریف نشده‌اند. لطفاً اطلاعات کسری را مشخص ساخته تا کالاها همگی تعریف و همزمان به فاکتور خرید تدارکات جاری پیوست گردند:
                </p>

                <div className="overflow-x-auto border border-amber-500/20 rounded-xl bg-zinc-950/40">
                  <table className="min-w-full text-right text-xs">
                    <thead className="bg-amber-950/30 text-amber-300 border-b border-amber-900/50">
                      <tr>
                        <th className="px-3 py-2 font-bold text-right text-2xs">کد حسابداری</th>
                        <th className="px-3 py-2 font-bold text-right text-2xs text-[#fafafa]">کد کالا <span className="text-rose-500">*</span></th>
                        <th className="px-3 py-2 font-bold text-right text-2xs text-[#fafafa]">نام کالا <span className="text-rose-500">*</span></th>
                        <th className="px-3 py-2 font-bold text-right text-2xs text-[#fafafa]">گروه / دسته‌بندی</th>
                        <th className="px-3 py-2 font-bold text-center text-2xs text-[#fafafa]">واحد</th>
                        <th className="px-3 py-2 font-bold text-center text-2xs text-[#fafafa]">بسته‌بندی</th>
                        <th className="px-3 py-2 font-bold text-center text-2xs text-[#fafafa]">تعداد/بسته</th>
                        <th className="px-3 py-2 font-bold text-center text-2xs text-[#fafafa]">وزن/بسته</th>
                        <th className="px-3 py-2 font-bold text-center text-2xs text-[#fafafa]">هشدار ری‌اوردر</th>
                        <th className="px-3 py-2 font-bold text-left text-2xs text-amber-300">تعداد خرید</th>
                        <th className="px-3 py-2 font-bold text-left text-2xs text-amber-300">فی خرید (ریال)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-900/20 text-zinc-300">
                      {unmatchedPurchasedItems.map((item, idx) => (
                        <tr key={item.id} className="hover:bg-amber-955/10">
                          <td className="px-3 py-3 font-mono text-amber-200 font-bold">{toPersianDigits(item.accountId)}</td>
                          <td className="px-1.5 py-2">
                            <input 
                              type="text" 
                              className="w-20 px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-center text-zinc-100 font-mono font-bold focus:outline-none focus:border-amber-500"
                              value={item.code} 
                              onChange={(e) => handleUnmatchedItemChange(idx, 'code', e.target.value)} 
                            />
                          </td>
                          <td className="px-1.5 py-2">
                            <input 
                              type="text" 
                              className="w-32 sm:w-48 px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-right text-zinc-100 font-bold focus:outline-none focus:border-amber-500"
                              value={item.name} 
                              onChange={(e) => handleUnmatchedItemChange(idx, 'name', e.target.value)} 
                            />
                          </td>
                          <td className="px-1.5 py-2 text-right">
                            <select 
                              className="px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-zinc-100 focus:outline-none focus:border-amber-500 text-[10px]"
                              value={item.categoryId}
                              onChange={(e) => handleUnmatchedItemChange(idx, 'categoryId', e.target.value)}
                            >
                              <option value="">-- انتخاب گروه --</option>
                              {categories.map(c => (
                                <option key={c.id} value={c.id}>{c.name}</option>
                              ))}
                            </select>
                          </td>
                          <td className="px-1.5 py-2 text-center">
                            <select 
                              className="px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-zinc-200 focus:outline-none focus:border-amber-500 text-[10px]"
                              value={item.unit}
                              onChange={(e) => handleUnmatchedItemChange(idx, 'unit', e.target.value as any)}
                            >
                              <option value="کیلویی">کیلویی</option>
                              <option value="عددی">عددی</option>
                            </select>
                          </td>
                          <td className="px-1.5 py-2 text-center">
                            <select 
                              className="px-2 py-1 bg-zinc-900 border border-amber-500/30 rounded text-zinc-200 focus:outline-none focus:border-amber-500 text-[10px]"
                              value={item.packageType}
                              onChange={(e) => handleUnmatchedItemChange(idx, 'packageType', e.target.value)}
                            >
                              {effectivePackageTypeOptions.map(pkgName => (
                                <option key={pkgName} value={pkgName}>{pkgName}</option>
                              ))}
                              {item.packageType && !effectivePackageTypeOptions.includes(item.packageType) && (
                                <option value={item.packageType}>{item.packageType}</option>
                              )}
                            </select>
                          </td>
                          <td className="px-1.5 py-2 text-center">
                            <input 
                              type="number" 
                              className="w-12 px-1 py-1 bg-zinc-900 border border-amber-500/30 rounded text-center text-zinc-100 font-mono focus:outline-none focus:border-amber-500"
                              value={item.qtyPerPackage} 
                              onChange={(e) => handleUnmatchedItemChange(idx, 'qtyPerPackage', parseNumber(e.target.value) || 1)} 
                            />
                          </td>
                          <td className="px-1.5 py-2 text-center">
                            <input 
                              type="number" 
                              className="w-12 px-1 py-1 bg-zinc-900 border border-amber-500/30 rounded text-center text-zinc-100 font-mono focus:outline-none focus:border-amber-500"
                              value={item.weightPerPackage} 
                              onChange={(e) => handleUnmatchedItemChange(idx, 'weightPerPackage', parseNumber(e.target.value) || 1)} 
                            />
                          </td>
                          <td className="px-1.5 py-2 text-center">
                            <input 
                              type="number" 
                              className="w-12 px-1 py-1 bg-zinc-900 border border-amber-500/30 rounded text-center text-zinc-100 font-mono focus:outline-none focus:border-amber-500"
                              value={item.reorderThreshold} 
                              onChange={(e) => handleUnmatchedItemChange(idx, 'reorderThreshold', parseNumber(e.target.value) || 10)} 
                            />
                          </td>
                          <td className="px-3 py-3 font-mono text-zinc-350 text-left">{toPersianDigits(item.qty)}</td>
                          <td className="px-3 py-3 font-mono font-bold text-amber-400 text-left">{formatWithCommas(item.price)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex justify-end gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleAddUnmatchedItemsToCatalog}
                    className="flex items-center gap-1.5 px-5 py-2.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-amber-600/10 cursor-pointer transition-all"
                  >
                    <Check className="h-4 w-4" /> ذخیره کالاها در کاتالوگ و انتقال به فاکتور
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      askConfirm(
                        'لغو تعاریف کالاهای جدید',
                        'آیا مایل به حذف لیست موارد نامشخص اکسل هستید؟ با لغو این بخش، اقلام غیرمتناظر نادیده گرفته می‌شوند.',
                        () => setUnmatchedPurchasedItems([])
                      );
                    }}
                    className="px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-350 hover:text-white border border-zinc-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
                  >
                    لغو و پاکسازی نامشخص‌ها
                  </button>
                </div>
              </div>
            )}

            {/* Current Invoice List of items added */}
            {invoiceItems.length > 0 && (
              <div className="space-y-4 pt-4 border-t border-zinc-850">
                <h4 className="text-xs font-black text-zinc-100 flex items-center gap-1.5 mb-1">اقلام پیش‌نویس فاکتور جاری تدارکات</h4>
                <div className="overflow-x-auto border border-zinc-800 rounded-2xl bg-zinc-950/20">
                  <table className="min-w-full text-right text-xs">
                    <thead className="bg-zinc-900/40 text-zinc-400 border-b border-zinc-800">
                      <tr>
                        <th className="px-4 py-3 text-2xs font-bold border-none text-zinc-405">شرح کاندید کالا</th>
                        <th className="px-4 py-3 text-2xs font-bold text-center text-zinc-405">حجم خرید</th>
                        <th className="px-4 py-3 text-2xs font-bold text-center text-zinc-405">بسته‌بندی کانتینر</th>
                        <th className="px-4 py-3 text-2xs font-bold text-left text-zinc-405">نرخ واحد (ریال)</th>
                        <th className="px-4 py-3 text-2xs font-bold text-left text-zinc-405">مجموع ریالی ردیف</th>
                        <th className="px-4 py-3 text-2xs font-bold text-center text-zinc-405">حذف</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-900 text-zinc-350">
                      {invoiceItems.map((it, idx) => {
                        const raw = itemMap[it.itemId];
                        return (
                          <tr key={idx} className="hover:bg-zinc-900/10">
                            <td className="px-4 py-4.5 font-bold" style={{ color: '#fafafa' }}>{raw?.name} <span className="text-2xs font-mono text-zinc-500">[{raw?.code}]</span></td>
                            <td className="px-4 py-3 text-center font-mono font-medium text-zinc-200">{toPersianDigits(it.qty)} {raw?.unit}</td>
                            <td className="px-4 py-3 text-center font-mono text-zinc-400">{toPersianDigits(it.packageCount)} {raw?.packageType}</td>
                            <td className="px-4 py-3 text-left font-mono">{formatWithCommas(it.price)}</td>
                            <td className="px-4 py-3 text-left font-mono font-black text-[#fafafa]">{formatWithCommas(it.qty * it.price)}</td>
                            <td className="px-4 py-2 text-center">
                              <button
                                type="button"
                                onClick={() => setInvoiceItems(invoiceItems.filter((_, i) => i !== idx))}
                                className="text-rose-450 hover:text-rose-400 text-xs font-bold bg-rose-950/10 border border-rose-950/20 px-2.5 py-1 rounded-lg"
                              >
                                حذف
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="flex justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={saveFullInvoice}
                    className="px-6 py-2.5 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-xl text-xs shadow-lg shadow-rose-600/10 cursor-pointer transition-all"
                  >
                    ثبت نهایی و بستانکاری فاکتور خرید در حساب کاربری
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      askConfirm(
                        'پاکسازی پیش‌نویس فاکتور',
                        'آیا از ریست فاکتور پیش‌نویس اطمینان دارید؟ تمام اقلام اضافه شده موقت شما حذف خواهند شد.',
                        () => setInvoiceItems([])
                      );
                    }}
                    className="px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700 rounded-xl text-xs transition-colors"
                  >
                    انصراف و پاکسازی ردیف‌ها
                  </button>
                </div>
              </div>
            )}
          </div>
          ) : (
          /* List of Registered Purchases in Gatan */
          <div className="space-y-4">
            <UnifiedToolbar
              onAdd={() => setIsPurchaseFormOpen(true)}
              addLabel="ثبت فاکتور خرید جدید"
              onExportExcel={exportPurchasesCSV}
              onPrint={() => printElement('item-purchases-printable-section', 'آرشیو فاکتورهای خرید دوره')}
              extraSecondaryActions={
                <ErpButton
                  variant="danger"
                  size="sm"
                  onClick={clearAllPurchases}
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                >
                  حذف گروهی فاکتورها
                </ErpButton>
              }
            />

            <div id="item-purchases-printable-section" className="overflow-x-auto border border-slate-800 rounded-2xl bg-slate-950/70 backdrop-blur-md">
              <table className="min-w-full divide-y divide-slate-800 text-right text-xs">
                <thead className="bg-slate-900/90 text-slate-400">
                  <tr>
                    <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400">شماره فاکتور خرید</th>
                    <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400">تاریخ ثبتی</th>
                    <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400">تامین کننده کالا</th>
                    <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400 text-center">تعداد اقلام پیوستی</th>
                    <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400 text-left">مجموع ارزش ریالی خرید</th>
                    <th className="px-4 py-3.5 text-2xs font-bold tracking-wider text-zinc-400 text-center">لغو</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-900/50 text-xs text-zinc-300">
                  {purchases.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-12 text-center text-zinc-500">
                        <AlertTriangle className="h-8 w-8 mx-auto text-zinc-650 opacity-40 mb-2.5" />
                        هیچ فاکتور خرید کالا ثبت شده در این دوره وجود ندارد.
                      </td>
                    </tr>
                  ) : (
                    purchases.map(p => {
                      const sup = db.suppliers.find(s => s.id === p.supplierId);
                      const itemsCount = p.items.reduce((acc, curr) => acc + curr.qty, 0);
                      const totalSum = p.items.reduce((acc, curr) => acc + (curr.qty * curr.price), 0);
                      return (
                        <tr key={p.id} className="hover:bg-zinc-900/15 transition-all">
                          <td className="px-4 py-4.5 font-black font-mono text-rose-500">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span>{p.invoiceNumber}</span>
                              {isSepidarTaggedRecord(p) && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded font-sans text-[10px] font-bold bg-cyan-500/15 border border-cyan-500/35 text-cyan-300">
                                  سپیدار
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-zinc-400 font-mono text-xs">{p.date}</td>
                          <td className="px-4 py-3 font-bold text-zinc-200" style={{ color: '#fafafa' }}>{sup?.name || 'تولیدکننده متفرقه'}</td>
                          <td className="px-4 py-3 text-center font-mono text-zinc-400">{toPersianDigits(p.items.length)} ردیف ({toPersianDigits(itemsCount)} کالا)</td>
                          <td className="px-4 py-3 text-left font-mono font-extrabold text-[#fafafa]">{formatWithCommas(totalSum)}</td>
                          <td className="px-4 py-3 text-center">
                            <button
                              onClick={() => removeInvoice(p.id)}
                              className="text-rose-450 hover:text-rose-405 text-2xs font-bold bg-rose-955/10 border border-rose-955/25 px-2.5 py-1 rounded-lg transition-all"
                            >
                              لغو ثبتی خرید
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
          )}
          </>
          )}
          </div>
        </div>
      )}

      {/* ==================== TAB 3.5: LIVE STOCK, KARDEX, INBOUND/OUTBOUND & TRANSFERS ==================== */}
      {activeTab === 'kardex_ops' && (
        <InventoryWasteCogsPanel
          db={db}
          activeBranchId={activeBranchId || 'main'}
          activePeriodId={activePeriodId}
          canApprove={true}
          mode="operations"
        />
      )}

      {/* ==================== TAB 4: STOCK COUNT AUDITING ==================== */}
      {activeTab === 'inventory' && (
        <div className="space-y-6 animate-fade-in">
          {/* Auditing Setup Panel - Full Width on Top */}
          <div className="relative z-20 bg-zinc-900/40 border border-zinc-800 backdrop-blur-md p-3.5 sm:p-6 rounded-2xl shadow-xl space-y-4 max-w-full">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between border-b border-zinc-800 pb-3 gap-2">
              <h3 className="text-sm font-extrabold text-[#fafafa] flex items-center gap-2">
                <Calendar className="h-4.5 w-4.5 text-rose-500 shrink-0" />
                <span>تعریف یا گزینش انبارگردانی فیزیکی</span>
              </h3>
              {selectedAuditId && (
                <div className="w-full sm:w-auto max-w-full text-xs bg-rose-955/20 text-rose-400 px-3 py-1.5 rounded-xl border border-rose-500/20 font-bold flex flex-wrap items-center gap-1.5">
                  <span>انبارگردانی فعال:</span>
                  <strong className="text-rose-300 font-extrabold break-words">{activeAuditData?.title}</strong>
                  <span className="font-mono text-zinc-400">({toPersianDigits(activeAuditData?.date || '')})</span>
                </div>
              )}
            </div>
            
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
              {/* Select Active Audit */}
              <div className="lg:col-span-5 min-w-0 w-full max-w-full space-y-3 bg-zinc-950/40 p-3.5 sm:p-4 rounded-xl border border-zinc-850">
                <label htmlFor="audit-cycle-select" className="block text-[11px] font-bold text-zinc-400">
                  دوره انبارگردانی فعال در سیستم
                </label>
                <div className="flex items-center gap-2 w-full min-w-0 max-w-full">
                  <select
                    id="audit-cycle-select"
                    className="flex-1 min-w-0 w-full max-w-full truncate px-3 py-2.5 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs focus:outline-none focus:ring-2 focus:ring-rose-500/20 cursor-pointer font-bold"
                    value={selectedAuditId}
                    onChange={(e) => setSelectedAuditId(e.target.value)}
                  >
                    <option value="" className="bg-zinc-950 text-zinc-400">-- گزینش انبارگردانی فعال --</option>
                    {audits.map(a => {
                      const typeBadge =
                        a.auditType === 'closing'
                          ? ` [پایان ماه${a.jalaliMonth ? ` ${toPersianDigits(a.jalaliMonth)}` : ''}]`
                          : a.auditType === 'mid_period'
                          ? ' [میان‌دوره]'
                          : '';
                      return (
                        <option key={a.id} value={a.id} className="bg-zinc-950 text-zinc-100">
                          {a.title}{typeBadge} ({toPersianDigits(a.date)})
                        </option>
                      );
                    })}
                  </select>
                  {audits.length > 0 && (
                    <button
                      type="button"
                      onClick={clearAllAudits}
                      className="p-2.5 bg-rose-955/15 text-rose-400 hover:text-rose-300 border border-rose-955/30 hover:bg-rose-955/30 rounded-xl text-xs font-bold transition-all cursor-pointer shrink-0"
                      title="حذف تمامی دوره‌های انبارگردانی"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
                {activeAuditData && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-zinc-400 pt-1">
                    <span className="inline-flex items-center gap-1.5">
                      <span className={`px-2 py-0.5 rounded-md font-bold ${
                        activeAuditData.auditType === 'closing'
                          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                      }`}>
                        {activeAuditData.auditType === 'closing'
                          ? `پایان ماه ${activeAuditData.jalaliMonth ? toPersianDigits(activeAuditData.jalaliMonth) : ''} (مبنای بستن بها و ابتدای ماه بعد)`
                          : 'انبارگردانی میان‌دوره (کنترل داخلی)'}
                      </span>
                      <span>تعداد ردیف: <strong className="text-zinc-200 font-mono font-bold">{toPersianDigits(activeCounts.length)}</strong></span>
                    </span>
                    <span>ارزش لحظه‌ای: <strong className="text-emerald-400 font-mono font-bold">{formatWithCommas(roundTo2Decimals(auditValuation))} ریال</strong></span>
                  </div>
                )}
              </div>

              {/* Create New Audit Inline Form */}
              <div className="lg:col-span-7 min-w-0 w-full max-w-full bg-zinc-950/40 p-3.5 sm:p-4 rounded-xl border border-zinc-850 space-y-3">
                <h4 className="text-[11px] font-extrabold text-zinc-300 flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                  <span>ایجاد انبارگردانی جدید (پایان ماه / میان‌دوره):</span>
                </h4>
                <form onSubmit={createNewAudit} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                  <div className="sm:col-span-4 min-w-0">
                    <label htmlFor="audit-title-input" className="block text-[10px] font-bold text-zinc-400 mb-1">
                      عنوان انبارگردانی <span className="text-rose-500">*</span>
                    </label>
                    <input
                      id="audit-title-input"
                      type="text"
                      className="w-full min-w-0 px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs focus:outline-none focus:ring-2 focus:ring-rose-500/20 placeholder-zinc-650"
                      placeholder="مانند: پایان فروردین یا کنترل میان‌دوره"
                      value={newAuditTitle}
                      onChange={(e) => setNewAuditTitle(e.target.value)}
                      required
                    />
                  </div>
                  <div className="sm:col-span-3 min-w-0">
                    <label className="block text-[10px] font-bold text-zinc-400 mb-1">
                      نوع انبارگردانی
                    </label>
                    <select
                      value={newAuditType}
                      onChange={(e) => setNewAuditType(e.target.value as 'closing' | 'mid_period')}
                      className="w-full px-2.5 py-2 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs font-bold"
                    >
                      <option value="closing">پایان ماه (مبنای بستن بها)</option>
                      <option value="mid_period">میان‌دوره (کنترل داخلی)</option>
                    </select>
                  </div>
                  {newAuditType === 'closing' && (
                    <div className="sm:col-span-2 min-w-0">
                      <label className="block text-[10px] font-bold text-zinc-400 mb-1">
                        ماه شمسی
                      </label>
                      <select
                        value={newAuditMonth}
                        onChange={(e) => setNewAuditMonth(Number(e.target.value) || 1)}
                        className="w-full px-2 py-2 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs font-bold"
                      >
                        {['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'].map((m, idx) => (
                          <option key={idx + 1} value={idx + 1}>{m}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className={newAuditType === 'closing' ? 'sm:col-span-3 min-w-0' : 'sm:col-span-3 min-w-0'}>
                    <ShamsiDatePicker
                      id="audit-date-input"
                      label={
                        <>
                          تاریخ ثبتی <span className="text-rose-500">*</span>
                        </>
                      }
                      value={newAuditDate}
                      onChange={setNewAuditDate}
                      popoverAlign="left"
                      labelClassName="block text-[10px] font-bold text-zinc-400"
                      buttonClassName="w-full flex items-center justify-between px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs font-bold cursor-pointer hover:bg-zinc-900 transition-all focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                    />
                  </div>
                  <div className={newAuditType === 'closing' ? 'sm:col-span-12 flex justify-end' : 'sm:col-span-2 min-w-0'}>
                    <button
                      type="submit"
                      className={`${newAuditType === 'closing' ? 'px-5' : 'w-full'} bg-rose-600 hover:bg-rose-500 text-white font-bold py-2 rounded-xl text-xs transition-all shadow-md shadow-rose-600/10 cursor-pointer flex items-center justify-center gap-1.5`}
                    >
                      <Plus className="h-4 w-4 shrink-0" />
                      <span>ثبت دوره انبارگردانی</span>
                    </button>
                  </div>
                </form>
              </div>
            </div>

            {/* Blank Physical Inventory Sheet Print Panel by Warehouse */}
            <div className="bg-sky-950/25 border border-sky-500/30 p-3.5 rounded-xl flex flex-col md:flex-row items-start md:items-center justify-between gap-3 min-w-0 max-w-full">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="p-2 bg-sky-500/15 border border-sky-500/30 rounded-xl text-sky-400 shrink-0">
                  <Printer className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                  <h4 className="text-xs font-extrabold text-sky-200">
                    چاپ فرم خام انبارگردانی فیزیکی به تفکیک انبار (A4 بهینه با بارکد شناسه سیستمی)
                  </h4>
                  <p className="text-[11px] text-zinc-400 mt-0.5">
                    جهت تکمیل کاغذی توسط تیم شمارش (شامل بارکد سیستمی قابل اسکن، نام کالا، وزن بسته، ستون‌های خالی شمارش و توضیحات)
                  </p>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 w-full md:w-auto min-w-0">
                <select
                  value={blankPrintWarehouse}
                  onChange={(e) => setBlankPrintWarehouse(e.target.value)}
                  className="w-full sm:flex-1 md:flex-initial min-w-0 max-w-full truncate px-3 py-2 bg-zinc-950 border border-sky-500/30 rounded-xl text-xs text-sky-100 font-bold focus:outline-none focus:border-sky-400 cursor-pointer"
                >
                  <option value="all">همه انبارها (هر انبار صفحه مجزا)</option>
                  {itemWarehouseOptions.map(wh => (
                    <option key={wh} value={wh}>انبار: {wh}</option>
                  ))}
                  <option value="none">کالاهای فاقد انبار مشخص</option>
                </select>
                <button
                  type="button"
                  onClick={() => printBlankStockCountSheet()}
                  className="w-full sm:w-auto px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white text-xs font-extrabold rounded-xl shadow-md shadow-sky-600/20 flex items-center justify-center gap-1.5 cursor-pointer transition-all shrink-0"
                >
                  <Printer className="h-4 w-4" />
                  <span>چاپ فرم خام انبارگردانی</span>
                </button>
              </div>
            </div>
          </div>

          {/* Counts Recording and Live calculation */}
          <div className="space-y-6">
              {selectedAuditId ? (
                <div className="bg-zinc-900/40 border border-zinc-800 backdrop-blur-md rounded-2xl p-6 shadow-xl space-y-4">
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between border-b border-zinc-800 pb-3 mb-2 gap-2">
                    <div>
                      <h4 className="text-xs font-black text-[#fafafa] flex items-center gap-1.5">
                        <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-ping"></span>
                        اجرای عملیات شمارش کالا: {activeAuditData?.title} 
                      </h4>
                      <p className="text-2xs text-zinc-500 mt-1 font-mono">تاریخ ثبت تاریخچه فیزیکی: {activeAuditData?.date}</p>
                    </div>
                  </div>

                  <form id="stock-count-form-card" onSubmit={handleAddOrUpdateCount} className={`p-5 rounded-2xl border transition-all ${editingCountId ? 'bg-amber-950/20 border-amber-500/40 ring-1 ring-amber-500/30' : 'bg-zinc-950/40 border-zinc-850'}`}>
                    {/* Auto-focused Barcode Scanner Search Bar (fully automatic without needing a button) */}
                    <div className="mb-4 bg-sky-950/25 border border-sky-500/35 p-3.5 rounded-xl space-y-2">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                        <label htmlFor="cnt-barcode-scanner-input" className="text-xs font-extrabold text-sky-300 flex items-center gap-1.5">
                          <ScanLine className="h-4 w-4 text-sky-400" />
                          <span>جستجو و انتخاب سریع با بارکدخوان (بارکد شناسه سیستمی یا بارکد کالا)</span>
                        </label>
                        <span className="text-[10px] text-sky-400/80 font-medium">
                          انتخاب خودکار بلافاصله پس از ورود یا اسکن بارکد
                        </span>
                      </div>
                      <div className="relative">
                        <ScanLine className="h-4 w-4 text-sky-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          ref={barcodeScanInputRef}
                          id="cnt-barcode-scanner-input"
                          type="text"
                          dir="ltr"
                          autoComplete="off"
                          value={barcodeScanValue}
                          onChange={(e) => handleBarcodeInputChange(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              if (barcodeScanValue.trim()) {
                                handleBarcodeScanSubmit();
                              }
                            }
                          }}
                          placeholder="بارکد شناسه سیستمی (مثلاً 90000001) یا بارکد کالا را اسکن یا وارد نمایید..."
                          className="w-full pr-9 pl-9 py-2.5 bg-zinc-950 border border-sky-500/40 focus:border-sky-400 focus:ring-2 focus:ring-sky-500/25 rounded-xl text-sky-100 text-xs font-mono text-left placeholder:text-right placeholder:text-zinc-500 focus:outline-none transition-all"
                        />
                        {barcodeScanValue && (
                          <button
                            type="button"
                            onClick={() => {
                              if (barcodeScanDebounceRef.current) {
                                window.clearTimeout(barcodeScanDebounceRef.current);
                                barcodeScanDebounceRef.current = null;
                              }
                              setBarcodeScanValue('');
                              setBarcodeScanFeedback(null);
                              focusBarcodeScannerInput();
                            }}
                            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200 p-1 cursor-pointer"
                            title="پاک کردن بارکد"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      {barcodeScanFeedback && (
                        <div
                          className={`text-[11px] font-bold px-3 py-1.5 rounded-lg flex items-center gap-1.5 ${
                            barcodeScanFeedback.type === 'success'
                              ? 'bg-emerald-950/50 text-emerald-300 border border-emerald-500/30'
                              : 'bg-rose-950/50 text-rose-300 border border-rose-500/30'
                          }`}
                        >
                          {barcodeScanFeedback.type === 'success' ? (
                            <CheckCircle className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span>{barcodeScanFeedback.text}</span>
                        </div>
                      )}
                    </div>

                    {/* Notice banner when editing an existing count */}
                    {editingCountId && (
                      <div className="mb-4 bg-amber-500/15 border border-amber-500/30 p-3 rounded-xl flex items-center justify-between flex-wrap gap-2 text-amber-300 text-xs font-bold">
                        <div className="flex items-center gap-2">
                          <Edit2 className="h-4 w-4 text-amber-400 shrink-0" />
                          <span>در حال ویرایش ردیف شمارش: <strong>{selectedCountItemData?.name || 'کالای انتخابی'}</strong> ({selectedCountItemData?.code})</span>
                        </div>
                        <button
                          type="button"
                          onClick={handleCancelEditCount}
                          className="text-[11px] bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-white px-3 py-1 rounded-lg border border-zinc-700 transition-all cursor-pointer flex items-center gap-1"
                        >
                          <X className="h-3.5 w-3.5" />
                          <span>انصراف از ویرایش</span>
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-start">
                      {/* Item / Finished Product Selector + Compact Item Specs */}
                      <div className="sm:col-span-2 text-zinc-100 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <label htmlFor="cnt-item-select" className="block text-[11px] font-bold text-zinc-400">
                            {countEntityKind === 'product'
                              ? 'انتخاب محصول نهایی جهت شمارش پایان ماه'
                              : 'انتخاب زیرکالا / ماده اولیه (کالاهای اصلی دارای زیرکالا جهت جلوگیری از دوباره‌شماری مخفی شده‌اند)'}
                          </label>
                          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-[10px] shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setCountEntityKind('item');
                                setCountItemId('');
                                setCountUnitMode('purchase');
                              }}
                              className={`px-2 py-1 rounded-md font-bold cursor-pointer ${
                                countEntityKind === 'item' ? 'bg-rose-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              مواد و زیرکالاها ({toPersianDigits(countableRawItemsList.length)})
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCountEntityKind('product');
                                setCountItemId('');
                                setCountUnitMode('primary');
                              }}
                              className={`px-2 py-1 rounded-md font-bold cursor-pointer ${
                                countEntityKind === 'product' ? 'bg-emerald-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              محصولات نهایی ({toPersianDigits(periodFinishedProducts.length)})
                            </button>
                          </div>
                        </div>
                        <div>
                          <SearchableSelect
                            id="cnt-item-select"
                            value={countItemId}
                            onChange={(val) => setCountItemId(val)}
                            options={
                              countEntityKind === 'product'
                                ? periodFinishedProducts.map((p) => ({
                                    value: p.id,
                                    label: `[محصول] ${p.code || p.id} | ${p.name} (${p.unit || 'عدد'})`,
                                  }))
                                : countableRawItemsList.map(i => {
                                    const parentName = i.parentItemId ? itemMap[i.parentItemId]?.name : '';
                                    return {
                                      value: i.id,
                                      label: `${parentName ? `[${parentName} ⟵] ` : ''}${i.code} | ${i.name}${i.systemBarcode ? ` [بارکد: ${i.systemBarcode}]` : ''}${i.accountId ? ` (${i.accountId})` : ''}`
                                    };
                                  })
                            }
                            placeholder={
                              countEntityKind === 'product'
                                ? '-- جستجو در نام یا کد محصول نهایی --'
                                : '-- جستجو در نام زیرکالا، کد کالا، بارکد سیستمی یا کد حسابداری --'
                            }
                          />
                        </div>

                        {/* Compact Selected Item Info + Small Edit Button right under the item combo box */}
                        {selectedCountItemData && (() => {
                          const selectedIsCountable = isCountableUnit(selectedCountItemData.unit);
                          const totalPkgVal = calculateItemPackageTotalWeight(
                            selectedCountItemData.qtyPerPackage,
                            resolveItemPackWeight(selectedCountItemData),
                            selectedCountItemData.unit
                          );
                          return (
                            <div className="bg-zinc-950/80 border border-zinc-800/90 px-2.5 py-2 rounded-xl flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[10.5px] text-zinc-400">
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono">
                                <span>کد: <strong className="text-zinc-200">{selectedCountItemData.code}</strong></span>
                                <span className="text-zinc-700">|</span>
                                <span>واحد: <strong className="text-zinc-200 font-sans">{selectedCountItemData.unit}</strong></span>
                                <span className="text-zinc-700">|</span>
                                <span>واحد خرید: <strong className="text-zinc-200 font-sans">{selectedCountItemData.packageType}</strong></span>
                                <span className="text-zinc-700">|</span>
                                <span>تعداد/وزن در بسته: <strong className="text-zinc-200">{toPersianDigits(selectedCountItemData.qtyPerPackage || 1)}</strong></span>
                                {isWeightKgUnit(selectedCountItemData.unit) && (
                                  <>
                                    <span className="text-zinc-700">|</span>
                                    <span>وزن هر بسته: <strong className="text-amber-300">{toPersianDigits(resolveItemPackWeight(selectedCountItemData))} کیلو</strong></span>
                                  </>
                                )}
                                <span className="text-zinc-700">|</span>
                                <span>
                                  {selectedIsCountable ? 'تعداد کالا:' : 'وزن کالا:'}{' '}
                                  <strong className="text-sky-300">
                                    {toPersianDigits(totalPkgVal)}{' '}
                                    {selectedIsCountable ? 'عدد' : (selectedCountItemData.unit === 'کیلویی' ? 'کیلو' : selectedCountItemData.unit)}
                                  </strong>
                                </span>
                                <span className="text-zinc-700">|</span>
                                <span>فی: <strong className="text-emerald-400">{formatWithCommas(selectedCountItemData.price)} ریال</strong></span>
                                <span className="text-zinc-700">|</span>
                                <span>انبار: <strong className="text-amber-300 font-sans">{selectedCountItemData.warehouse || 'تعیین نشده'}</strong></span>
                              </div>

                              <button
                                type="button"
                                onClick={() => openQuickEditItem(selectedCountItemData)}
                                className="px-2 py-1 bg-zinc-900 hover:bg-rose-950/50 text-rose-400 hover:text-rose-300 border border-zinc-700/80 hover:border-rose-500/60 rounded-lg text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer shrink-0"
                                title="ویرایش سریع قیمت، واحد خرید، تعداد/وزن در بسته، وزن هر بسته و مشخصات کالا"
                              >
                                <Edit3 className="h-3 w-3" />
                                <span>ویرایش کالا</span>
                              </button>
                            </div>
                          );
                        })()}
                      </div>

                      {/* Count Unit Mode Selector + Quantity Inputs */}
                      {(() => {
                        const isItemCountable = isCountableUnit(selectedCountItemData?.unit);
                        const primaryUnitLabel = isItemCountable
                          ? 'عدد'
                          : selectedCountItemData?.unit === 'کیلویی'
                          ? 'کیلوگرم'
                          : selectedCountItemData?.unit || 'کیلوگرم';
                        const purchaseUnitLabel = selectedCountItemData?.packageType || 'واحد خرید';
                        const qtyPerPkgVal = selectedCountItemData?.qtyPerPackage || 1;
                        const packWeightVal = resolveItemPackWeight(selectedCountItemData);

                        const fullFieldLabel =
                          countUnitMode === 'primary'
                            ? isItemCountable
                              ? 'تعداد کامل (عدد)'
                              : `کیلو کامل (${primaryUnitLabel})`
                            : `تعداد کامل (${purchaseUnitLabel})`;

                        const looseFieldLabel =
                          countUnitMode === 'primary'
                            ? isItemCountable
                              ? 'تعداد جزئی (عدد)'
                              : `مقدار جزئی (${primaryUnitLabel})`
                            : isItemCountable
                            ? 'مقدار جزئی (عدد)'
                            : `مقدار جزئی (× وزن بسته ${toPersianDigits(packWeightVal)})`;

                        const formulaDescription =
                          countUnitMode === 'primary'
                            ? isItemCountable
                              ? `(${toPersianDigits(countPacks)} تعداد کامل + ${toPersianDigits(countLoose)} تعداد جزئی)`
                              : `(${toPersianDigits(countPacks)} کیلو کامل + ${toPersianDigits(countLoose)} مقدار جزئی)`
                            : isItemCountable
                            ? `(${toPersianDigits(countPacks)} × ${toPersianDigits(qtyPerPkgVal)} در بسته) + ${toPersianDigits(countLoose)}`
                            : `(${toPersianDigits(countPacks)} × ${toPersianDigits(qtyPerPkgVal)} × ${toPersianDigits(packWeightVal)}) + (${toPersianDigits(countLoose)} × ${toPersianDigits(packWeightVal)})`;

                        return (
                          <>
                            <div className="sm:col-span-2 space-y-3">
                              {/* Count Unit Mode Segmented Toggle */}
                              <div>
                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                  <span className="block text-[11px] font-bold text-zinc-400">
                                    واحد شمارش
                                  </span>
                                  {selectedCountItemData && (
                                    <span className="text-[10px] text-zinc-500 font-medium">
                                      {countUnitMode === 'purchase'
                                        ? isItemCountable
                                          ? `مبنا: ${purchaseUnitLabel} (تعداد/وزن در بسته ${toPersianDigits(qtyPerPkgVal)})`
                                          : `مبنا: ${purchaseUnitLabel} (تعداد/وزن در بسته ${toPersianDigits(qtyPerPkgVal)}، وزن بسته ${toPersianDigits(packWeightVal)} کیلو)`
                                        : `مبنا: ${primaryUnitLabel} مستقیم`}
                                    </span>
                                  )}
                                </div>
                                <div className="grid grid-cols-2 gap-1.5 p-1 bg-zinc-950 border border-zinc-800 rounded-xl">
                                  <button
                                    type="button"
                                    onClick={() => setCountUnitMode('purchase')}
                                    className={`px-3 py-1.5 rounded-lg text-[11px] font-extrabold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                                      countUnitMode === 'purchase'
                                        ? 'bg-rose-600 text-white shadow-sm'
                                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                                    }`}
                                  >
                                    <span>واحد شمارش خرید</span>
                                    <span className={`text-[9.5px] px-1.5 py-0.5 rounded font-bold ${countUnitMode === 'purchase' ? 'bg-white/15 text-white' : 'bg-zinc-800 text-zinc-400'}`}>
                                      پیش‌فرض
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setCountUnitMode('primary')}
                                    className={`px-3 py-1.5 rounded-lg text-[11px] font-extrabold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                                      countUnitMode === 'primary'
                                        ? 'bg-sky-600 text-white shadow-sm'
                                        : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900'
                                    }`}
                                  >
                                    <span>واحد شمارش اصلی</span>
                                    {selectedCountItemData && (
                                      <span className={`text-[9.5px] px-1.5 py-0.5 rounded font-bold ${countUnitMode === 'primary' ? 'bg-white/15 text-white' : 'bg-zinc-800 text-zinc-400'}`}>
                                        {primaryUnitLabel}
                                      </span>
                                    )}
                                  </button>
                                </div>
                              </div>

                              {/* Full, Loose & Direct Open-Package Remainder (primary unit) Inputs */}
                              <div className={`grid grid-cols-1 ${countEntityKind === 'item' && countUnitMode === 'purchase' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-3`}>
                                <div>
                                  <label htmlFor="cnt-packs" className="block text-[11px] font-bold text-zinc-400 mb-1.5">
                                    {countEntityKind === 'product' ? 'تعداد / مقدار شمارش' : fullFieldLabel}
                                  </label>
                                  <input
                                    ref={countPacksInputRef}
                                    id="cnt-packs"
                                    type="number"
                                    step="any"
                                    onFocus={handleFocus}
                                    className="w-full px-3.5 py-2 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                                    value={countPacks}
                                    onChange={(e) => setCountPacks(parseNumber(e.target.value))}
                                    min={0}
                                  />
                                </div>

                                <div>
                                  <label htmlFor="cnt-loose" className="block text-[11px] font-bold text-zinc-400 mb-1.5">
                                    {countEntityKind === 'product' ? 'مقدار جزئی اضافه' : looseFieldLabel}
                                  </label>
                                  <input
                                    id="cnt-loose"
                                    type="number"
                                    step="any"
                                    onFocus={handleFocus}
                                    className="w-full px-3.5 py-2 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-rose-500/20"
                                    value={countLoose}
                                    onChange={(e) => setCountLoose(parseNumber(e.target.value))}
                                    min={0}
                                  />
                                </div>

                                {countEntityKind === 'item' && countUnitMode === 'purchase' && (
                                  <div>
                                    <label htmlFor="cnt-open-rem" className="block text-[11px] font-bold text-emerald-400 mb-1.5">
                                      مانده باز بسته ({primaryUnitLabel} مستقیم)
                                    </label>
                                    <input
                                      id="cnt-open-rem"
                                      type="number"
                                      step="any"
                                      onFocus={handleFocus}
                                      placeholder="مثلاً 7 کیلو باز"
                                      className="w-full px-3.5 py-2 bg-zinc-950 border border-emerald-500/40 rounded-xl text-emerald-100 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500/25"
                                      value={countOpenRemainderQty}
                                      onChange={(e) => setCountOpenRemainderQty(parseNumber(e.target.value))}
                                      min={0}
                                    />
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Optional note or shelf/batch */}
                            <div className="sm:col-span-2">
                              <label htmlFor="cnt-shelf-location" className="block text-[11px] font-bold text-zinc-400 mb-1.5">
                                یادداشت یا برچسب نوبت شمارش (اختیاری)
                              </label>
                              <input
                                id="cnt-shelf-location"
                                type="text"
                                className="w-full px-3.5 py-2 bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 text-xs focus:outline-none focus:ring-2 focus:ring-rose-500/20 placeholder-zinc-650"
                                placeholder="مثلاً: پارت ۲، شمارش مجدد، یا توضیحات اختیاری..."
                                value={countShelfLocation}
                                onChange={(e) => setCountShelfLocation(e.target.value)}
                              />
                            </div>

                            {/* Separated Summary Cards: Total Counted Volume & Total Rial Valuation */}
                            {selectedCountItemData && (
                              <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                <div className="bg-rose-950/25 border border-rose-500/35 rounded-xl px-3.5 py-2.5 flex flex-col justify-between">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[10.5px] font-bold text-rose-300/90">
                                      مجموع حجم شمارش شده این ردیف
                                    </span>
                                    <span className={`text-[9.5px] font-bold px-1.5 py-0.5 rounded border ${
                                      countUnitMode === 'primary'
                                        ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                        : 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                    }`}>
                                      {formatStockCountUnitModeLabel(countUnitMode)}
                                    </span>
                                  </div>
                                  <div className="flex flex-wrap items-baseline gap-1.5 mt-1 min-w-0">
                                    <strong className="text-xs sm:text-sm font-black text-white font-mono tabular-nums tracking-tight">
                                      {toPersianDigits(roundTo2Decimals(calculatedLiveCountVal.qty))}
                                    </strong>
                                    <span className="text-[10px] font-bold text-rose-300 shrink-0">
                                      {primaryUnitLabel}
                                    </span>
                                  </div>
                                  <span className="text-[10px] text-zinc-400 font-mono mt-1">
                                    {formulaDescription}
                                  </span>
                                </div>

                                <div className="bg-emerald-950/25 border border-emerald-500/35 rounded-xl px-3.5 py-2.5 flex flex-col justify-between">
                                  <span className="text-[10.5px] font-bold text-emerald-300/90">
                                    ارزش ریالی این ردیف شمارش
                                  </span>
                                  <div className="flex flex-wrap items-baseline gap-1.5 mt-1 min-w-0">
                                    <strong className="text-xs sm:text-sm font-black text-emerald-300 font-mono tabular-nums tracking-tight break-words">
                                      {formatWithCommas(calculatedLiveCountVal.val)}
                                    </strong>
                                    <span className="text-[10px] font-bold text-emerald-400/80 shrink-0">ریال</span>
                                  </div>
                                  <span className="text-[10px] text-zinc-400 font-mono mt-1">
                                    نرخ واحد: {formatWithCommas(selectedCountItemData.price)} ریال
                                  </span>
                                </div>
                              </div>
                            )}
                          </>
                        );
                      })()}

                      {/* Submit and Action Buttons */}
                      <div className="sm:col-span-2 lg:col-span-4 flex justify-end items-center gap-2 pt-2 border-t border-zinc-850/60">
                        <button
                          type="button"
                          onClick={handleCancelEditCount}
                          className="px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-zinc-700 text-xs font-bold rounded-xl transition-all cursor-pointer flex items-center gap-1.5"
                          title="انصراف و پاکسازی فرم شمارش کالا"
                        >
                          <X className="h-4 w-4" />
                          <span>انصراف</span>
                        </button>
                        <button
                          type="submit"
                          className={`px-5 py-2.5 text-white text-xs font-bold rounded-xl shadow-lg transition-all cursor-pointer flex items-center gap-1.5 ${
                            editingCountId 
                              ? 'bg-amber-600 hover:bg-amber-500 shadow-amber-600/20' 
                              : 'bg-rose-600 hover:bg-rose-500 shadow-rose-600/20'
                          }`}
                        >
                          {editingCountId ? (
                            <>
                              <Save className="h-4 w-4" />
                              <span>ذخیره تغییرات ردیف شمارش</span>
                            </>
                          ) : (
                            <>
                              <Plus className="h-4 w-4" />
                              <span>ثبت و ارزش‌گذاری فوری ردیف شمارش</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </form>

                  {/* Live Audit Valuation Banner below Count Submission Form */}
                  <div className="bg-emerald-950/30 text-emerald-400 px-4 py-3 text-xs rounded-xl border border-emerald-900/50 font-bold flex flex-wrap items-center justify-between gap-2">
                    <span className="text-emerald-300/90">ارزش ریالی شمارش در لحظه:</span>
                    <span className="font-mono text-sm font-black text-emerald-300">
                      {formatWithCommas(roundTo2Decimals(auditValuation))} <span className="text-[11px] font-bold text-emerald-400/80">ریال</span>
                    </span>
                  </div>

                  {/* Official ERP Stock Count Approval & Shortage/Overage Voucher Bar */}
                  {activeAuditData && aggregatedCounts.length > 0 && (() => {
                    const auditStatus = activeAuditData.status || 'draft';
                    return (
                      <div className="bg-indigo-950/25 border border-indigo-500/35 rounded-xl p-3.5 space-y-3">
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                          <div className="space-y-1">
                            <div className="text-xs font-extrabold text-indigo-200 flex flex-wrap items-center gap-2">
                              <CheckCircle className="h-4 w-4 text-indigo-400 shrink-0" />
                              <span>چرخه تأیید انبارگردانی و صدور سند سرک/کسری انبار</span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                  auditStatus === 'adjusted'
                                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                    : auditStatus === 'approved'
                                      ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                                      : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                                }`}
                              >
                                {auditStatus === 'adjusted'
                                  ? `تعدیل صادر و قفل شد (${toPersianDigits(activeAuditData.adjustedAt || '')})`
                                  : auditStatus === 'approved'
                                    ? `تأییدشده (${toPersianDigits(activeAuditData.approvedAt || '')}) — آماده صدور سند سرک/کسری`
                                    : 'پیش‌نویس (نیازمند تأیید پیش از صدور سند سرک/کسری)'}
                              </span>
                            </div>
                            <p className="text-[11px] text-zinc-400">
                              {auditStatus === 'draft'
                                ? `ابتدا شمارش ${toPersianDigits(aggregatedCounts.length)} قلم کالا را تأیید نهایی کنید تا امکان صدور سند سرک/کسری انبار و سند حسابداری فعال شود.`
                                : auditStatus === 'approved'
                                  ? `انبارگردانی تأیید شده است. اکنون می‌توانید سند سرک/کسری ${toPersianDigits(aggregatedCounts.length)} قلم کالا و سند تعدیل حسابداری متناظر را صادر کنید.`
                                  : activeAuditData.adjustedSummary || 'سند سرک/کسری و سند حسابداری این دوره انبارگردانی صادر شده و جهت جلوگیری از ثبت مجدد قفل است.'}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {auditStatus === 'draft' && (
                              <button
                                type="button"
                                onClick={() => handleSetAuditStatus('approved')}
                                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-colors"
                              >
                                <CheckCircle className="h-3.5 w-3.5" />
                                <span>تأیید نهایی انبارگردانی</span>
                              </button>
                            )}
                            {auditStatus === 'approved' && (
                              <>
                                <select
                                  value={officialCountWarehouseId}
                                  onChange={(e) => setOfficialCountWarehouseId(e.target.value)}
                                  className="px-2.5 py-2 text-xs bg-zinc-950 border border-indigo-500/40 rounded-xl text-zinc-100 font-bold focus:outline-none"
                                  title="انبار رسمی مقصد برای ثبت سند سرک/کسری"
                                >
                                  {erpWarehouses.map((w) => (
                                    <option key={w.id} value={w.id}>
                                      {w.name}
                                    </option>
                                  ))}
                                </select>
                                <label className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-300 bg-zinc-950/70 border border-zinc-800 px-2.5 py-2 rounded-xl cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={officialCountPostToGl}
                                    onChange={(e) => setOfficialCountPostToGl(e.target.checked)}
                                    className="rounded border-zinc-600"
                                  />
                                  <span>صدور سند حسابداری متناظر</span>
                                </label>
                                <button
                                  type="button"
                                  disabled={officialCountBusy}
                                  onClick={handleSyncAuditToOfficialInventory}
                                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-colors"
                                >
                                  <CheckCircle className="h-3.5 w-3.5" />
                                  <span>
                                    {officialCountBusy
                                      ? 'در حال صدور سند سرک/کسری...'
                                      : 'صدور سند سرک/کسری و سند حسابداری'}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  disabled={officialCountBusy}
                                  onClick={() => handleSetAuditStatus('draft')}
                                  className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-bold cursor-pointer"
                                >
                                  بازگشایی به پیش‌نویس
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        {officialCountReport && (
                          <div className="text-[11px] bg-zinc-950/80 border border-indigo-500/30 rounded-lg px-3 py-2 space-y-1">
                            <div className="flex flex-wrap items-center gap-3 font-bold">
                              <span className="text-zinc-300">کل اقلام: {toPersianDigits(officialCountReport.total)}</span>
                              <span className="text-emerald-400">سند سرک/کسری ثبت‌شده: {toPersianDigits(officialCountReport.adjusted)}</span>
                              <span className="text-sky-400">مطابق سیستم (بدون مغایرت): {toPersianDigits(officialCountReport.unchanged)}</span>
                              {officialCountReport.failed > 0 && (
                                <span className="text-rose-400">ناموفق: {toPersianDigits(officialCountReport.failed)}</span>
                              )}
                            </div>
                            {officialCountReport.errors.length > 0 && (
                              <div className="text-rose-300/90 space-y-0.5 pt-1 border-t border-zinc-800">
                                {officialCountReport.errors.map((er, i) => (
                                  <div key={i}>• {er}</div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* List of counts */}
                  <div className="space-y-3 pt-3">
                    <div className="flex flex-col gap-3 border-b border-zinc-850 pb-3">
                      {/* Top bar: title + warehouse filter + search + view mode switch */}
                      <div className="flex flex-col xl:flex-row items-start xl:items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <h5 className="text-2xs font-bold text-zinc-300 flex items-center gap-1.5">
                            <Layers className="h-4 w-4 text-rose-500" />
                            تاریخچه لیست شمارش شده جاری:
                          </h5>
                          <span className="text-[11px] bg-zinc-800 text-zinc-300 px-2.5 py-0.5 rounded-full font-mono font-bold">
                            {countViewMode === 'detailed' ? `${toPersianDigits(activeCounts.length)} ردیف انبار` : `${toPersianDigits(aggregatedCounts.length)} قلم کالا تجمیعی`}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5 w-full xl:w-auto">
                          {/* Warehouse Filter Dropdown */}
                          <div className="flex items-center gap-1.5 w-full sm:w-auto">
                            <span className="text-2xs font-bold text-zinc-400 whitespace-nowrap">تفکیک انبار:</span>
                            <select
                              id="count-warehouse-filter-select"
                              value={countWarehouseFilter}
                              onChange={(e) => {
                                setCountWarehouseFilter(e.target.value);
                                setCountPage(1);
                              }}
                              className="w-full sm:w-auto px-3 py-1.5 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-rose-350 font-bold focus:outline-none focus:border-rose-500 cursor-pointer"
                            >
                              <option value="all">همه انبارها (نمایش تجمیعی)</option>
                              {warehouses.map(w => (
                                <option key={w.id} value={w.name}>
                                  {w.name} {w.code ? `(${w.code})` : ''}
                                </option>
                              ))}
                              {countedWarehouses.filter(w => w !== 'فاقد انبار مشخص' && !warehouses.some(wh => wh.name === w)).map(w => (
                                <option key={w} value={w}>{w}</option>
                              ))}
                              <option value="فاقد انبار مشخص">فاقد انبار مشخص</option>
                            </select>
                          </div>

                          {/* Search in counted items */}
                          <div className="relative w-full sm:w-56">
                            <Search className="absolute right-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
                            <input
                              type="text"
                              value={countSearchQuery}
                              onChange={(e) => setCountSearchQuery(e.target.value)}
                              placeholder="جستجو در کالاهای شمارش شده..."
                              className="w-full pr-8.5 pl-7 py-1.5 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-rose-500 transition-colors"
                            />
                            {countSearchQuery && (
                              <button
                                type="button"
                                onClick={() => setCountSearchQuery('')}
                                className="absolute left-2.5 top-2 text-zinc-500 hover:text-zinc-300 text-xs cursor-pointer"
                                title="پاک کردن جستجو"
                              >
                                ✕
                              </button>
                            )}
                          </div>

                          {/* View Mode Toggle: Detailed vs Aggregated */}
                          <div className="flex bg-zinc-950 p-1 rounded-xl border border-zinc-800 text-xs">
                            <button
                              type="button"
                              onClick={() => setCountViewMode('detailed')}
                              className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer flex items-center gap-1 ${
                                countViewMode === 'detailed'
                                  ? 'bg-rose-600 text-white shadow-xs'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                              title="نمایش تمامی نوبت‌ها و ردیف‌های ثبت شده شمارش کالاها (امکان ثبت مکرر)"
                            >
                              <span>ریز ردیف‌ها ({toPersianDigits(filteredActiveCounts.length)})</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setCountViewMode('aggregated')}
                              className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer flex items-center gap-1 ${
                                countViewMode === 'aggregated'
                                  ? 'bg-rose-600 text-white shadow-xs'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                              title="نمایش تجمیعی: جمع خودکار مقادیر کالاهای مشابه در تمام نوبت‌های شمارش در یک سطر"
                            >
                              <span>تجمیعی کالاها ({toPersianDigits(filteredAggregatedCounts.length)})</span>
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Secondary toolbar: export buttons */}
                      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 flex-wrap">
                        <div className="text-2xs text-zinc-400 flex items-center gap-2">
                          <span className="inline-block w-2 h-2 rounded-full bg-emerald-500"></span>
                          <span>
                            {countWarehouseFilter === 'all' 
                              ? 'نمایش تمامی انبارها | شمارش آزاد بدون الزام انبار' 
                              : `فیلتر فعال: انبار ${countWarehouseFilter}`}
                          </span>
                        </div>

                        <div className="flex flex-wrap gap-2 w-full sm:w-auto justify-end">
                          <button
                            type="button"
                            onClick={() => printBlankStockCountSheet(countWarehouseFilter === 'فاقد انبار مشخص' ? 'none' : countWarehouseFilter)}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold cursor-pointer transition-all shadow-xs"
                            title="چاپ فرم خام انبارگردانی به تفکیک انبار جهت شمارش کاغذی توسط پرسنل"
                          >
                            <Printer className="h-3.5 w-3.5" />
                            <span>چاپ فرم خام انبارگردانی</span>
                          </button>
                          <button
                            type="button"
                            onClick={printAuditReport}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold cursor-pointer transition-all shadow-xs"
                            title="چاپ بهینه و فشرده گزارش تجمیعی انبارگردانی همراه با بارکد شناسه سیستمی"
                          >
                            <Printer className="h-3.5 w-3.5" />
                            <span>چاپ گزارش تجمیعی (A4 با بارکد)</span>
                          </button>
                          <button
                            type="button"
                            onClick={exportStockCountTemplateXLSX}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-indigo-700 hover:bg-indigo-600 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-xs border border-indigo-600"
                            title="دانلود قالب خالی اکسل جهت درج و ورود اطلاعات انبارگردانی"
                          >
                            <FileSpreadsheet className="h-3.5 w-3.5" />
                            <span>دانلود قالب اکسل</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => auditFileInputRef.current?.click()}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-xs border border-amber-500"
                            title="بارگذاری و ورود اطلاعات شمارش انبارگردانی از فایل اکسل یا CSV"
                          >
                            <Upload className="h-3.5 w-3.5" />
                            <span>ورود از اکسل</span>
                          </button>
                          <input
                            type="file"
                            ref={auditFileInputRef}
                            onChange={importAuditsExcel}
                            accept=".xlsx,.xls,.csv"
                            className="hidden"
                          />
                          <button
                            type="button"
                            onClick={exportAuditsXLSX}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-xs border border-emerald-600"
                            title="دانلود فایل اکسل رسمی (.xlsx) تجمیعی انبارگردانی"
                          >
                            <FileSpreadsheet className="h-3.5 w-3.5" />
                            <span>خروجی Excel (.xlsx)</span>
                          </button>
                          <button
                            type="button"
                            onClick={exportAuditsCSV}
                            className="flex items-center gap-1 px-2.5 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-xl text-xs font-bold transition-all cursor-pointer border border-zinc-700"
                            title="دانلود فایل CSV تجمیعی"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>CSV</span>
                          </button>
                          {activeCounts.length > 0 && (
                            <button
                              type="button"
                              onClick={clearAllCounts}
                              className="flex items-center gap-1 px-2.5 py-1.5 bg-rose-955/15 text-rose-450 border border-rose-900/40 hover:bg-rose-900/30 rounded-xl text-xs font-bold cursor-pointer transition-all"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>حذف کل شمارش‌ها</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Table View */}
                    <div id="inventory-countable-table" className="border border-zinc-800/80 rounded-2xl bg-zinc-950/20 backdrop-blur-md overflow-hidden">
                      <div className="overflow-x-auto">
                        {countViewMode === 'detailed' ? (
                          // DETAILED RECORD VIEW (MULTIPLE COUNTS PER ITEM)
                          <table className="min-w-full text-right text-xs">
                            <thead className="bg-zinc-900/60 text-zinc-400 border-b border-zinc-800">
                              <tr>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400">کالا</th>
                                <th className="px-3 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">انبار</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">شناسه / نوبت ثبت</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">جزئیات بسته‌بندی</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">شمارش فیزیکی ردیف</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">مجموع حجم شمارش شده</th>
                                <th className="px-3.5 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-left">قیمت واحد (ریال)</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-left">ارزش کل شمارش</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center no-print">عملیات</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-zinc-900/40 text-xs text-zinc-300">
                              {filteredActiveCounts.length === 0 ? (
                                <tr>
                                  <td colSpan={9} className="px-4 py-12 text-center text-zinc-500">
                                    <AlertTriangle className="h-8 w-8 mx-auto text-zinc-650 opacity-40 mb-2.5" />
                                    {countSearchQuery ? 'هیچ کالای شمارش شده‌ای با عبارت جستجو مطابقت ندارد.' : 'هیچ رکوردی در این دوره شمارش فیزیکی نشده است.'}
                                  </td>
                                </tr>
                              ) : (
                                paginatedActiveCounts.map((c, idx) => {
                                  const isProd = c.entityKind === 'product';
                                  const raw = isProd ? undefined : itemMap[c.itemId];
                                  const prod = isProd ? productCountMap[c.itemId] : undefined;
                                  const isBeingEdited = editingCountId === c.id;
                                  const overallIdx = countPageSize === 'all' ? idx : (countPage - 1) * countPageSize + idx;
                                  const itemWarehouse = c.warehouse || raw?.warehouse || (isProd ? 'انبار محصول نهایی' : 'فاقد انبار');

                                  return (
                                    <tr key={`${c.id}-${idx}`} className={`hover:bg-zinc-900/10 transition-colors ${isBeingEdited ? 'bg-amber-950/20 border-l-4 border-l-amber-500' : ''}`}>
                                      <td className="px-4 py-4.5 font-bold" style={{ color: '#fafafa' }}>
                                        <div className="font-extrabold text-[#fafafa] flex items-center gap-1.5 flex-wrap">
                                          {isProd && (
                                            <span className="text-[9.5px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded font-bold">محصول نهایی</span>
                                          )}
                                          <span>{prod?.name || raw?.name || 'کالای نامشخص'}</span>
                                          {isBeingEdited && (
                                            <span className="text-[10px] bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded font-mono font-bold">در حال ویرایش</span>
                                          )}
                                        </div>
                                        <div className="text-2xs text-zinc-500 font-mono mt-0.5">
                                          کد: {prod?.code || raw?.code} {raw?.accountId ? `| حسابداری: ${raw.accountId}` : ''}
                                        </div>
                                      </td>
                                      <td className="px-3 py-3 text-center text-xs">
                                        <span className="inline-block px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 font-bold text-zinc-300 text-2xs">
                                          {itemWarehouse}
                                        </span>
                                      </td>
                                      <td className="px-4 py-3 text-center text-xs text-zinc-300">
                                        <span className="inline-block px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 font-bold text-rose-350 font-mono">
                                          نوبت {toPersianDigits(overallIdx + 1)}
                                        </span>
                                        {c.shelfLocation && (
                                          <div className="text-[10px] text-zinc-400 mt-1 font-mono">{c.shelfLocation}</div>
                                        )}
                                      </td>
                                      <td className="px-4 py-3 text-center text-2xs text-zinc-450">
                                        {isProd ? (prod?.unit || 'عدد') : `${raw?.unit} | ${raw?.packageType}`}
                                      </td>
                                      <td className="px-4 py-3 text-center font-mono text-zinc-300">
                                        <div>
                                          {c.countUnitMode === 'primary'
                                            ? isCountableUnit(prod?.unit || raw?.unit)
                                              ? `${toPersianDigits(c.fullPackages)} عدد کامل + ${toPersianDigits(c.looseQty)} جزئی`
                                              : `${toPersianDigits(c.fullPackages)} کیلو کامل + ${toPersianDigits(c.looseQty)} جزئی`
                                            : `${toPersianDigits(c.fullPackages)} ${raw?.packageType || 'بسته'}${c.looseQty ? ` + ${toPersianDigits(c.looseQty)} جزئی` : ''}${c.openPackageRemainderQty ? ` + ${toPersianDigits(c.openPackageRemainderQty)} ${raw?.unit || ''} باز` : ''}`}
                                        </div>
                                        <span className={`inline-block mt-1 px-1.5 py-0.5 rounded text-[9.5px] font-sans font-bold border ${
                                          c.countUnitMode === 'primary'
                                            ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                                            : 'bg-zinc-900 text-zinc-400 border-zinc-800'
                                        }`}>
                                          {formatStockCountUnitModeLabel(c.countUnitMode)}
                                        </span>
                                      </td>
                                      <td className="px-4 py-3 text-center font-bold font-mono text-[#fafafa]">
                                        {toPersianDigits(roundTo2Decimals(c.totalCalculatedQty))} {isCountableUnit(raw?.unit) ? 'عدد' : (raw?.unit === 'کیلویی' ? 'کیلوگرم' : (raw?.unit || 'کیلوگرم'))}
                                      </td>
                                      <td className="px-3.5 py-3 text-left font-mono font-bold text-zinc-300">
                                        {formatWithCommas(raw?.price || 0)}
                                      </td>
                                      <td className="px-4 py-3 text-left font-mono font-extrabold text-emerald-400">
                                        {formatWithCommas(roundTo2Decimals(c.value))}
                                      </td>
                                      <td className="px-4 py-3 text-center no-print">
                                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                                          {/* Edit count quantities */}
                                          <button
                                            type="button"
                                            onClick={() => handleStartEditCount(c)}
                                            className="text-amber-400 hover:text-amber-300 border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 p-1 px-2.5 rounded-lg text-2xs font-bold transition-all cursor-pointer flex items-center gap-1"
                                            title="ویرایش مقادیر این نوبت شمارش"
                                          >
                                            <Edit2 className="h-3 w-3" />
                                            <span>ویرایش شمارش</span>
                                          </button>

                                          {/* Quick edit item master details */}
                                          {raw && (
                                            <button
                                              type="button"
                                              onClick={() => openQuickEditItem(raw)}
                                              className="text-sky-400 hover:text-sky-300 border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 p-1 px-2 rounded-lg text-2xs font-bold transition-all cursor-pointer flex items-center gap-1"
                                              title="ویرایش شناسنامه، بسته‌بندی و قیمت کالا"
                                            >
                                              <Settings className="h-3 w-3" />
                                              <span>شناسنامه</span>
                                            </button>
                                          )}

                                          {/* Delete count */}
                                          <button
                                            type="button"
                                            onClick={() => deleteCount(c.id)}
                                            className="text-rose-450 hover:text-rose-400 border border-rose-955/20 bg-rose-955/10 hover:bg-rose-900/20 p-1 px-2.5 rounded-lg text-2xs font-bold transition-all cursor-pointer"
                                            title="حذف ردیف شمارش"
                                          >
                                            حذف
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })
                              )}
                            </tbody>
                          </table>
                        ) : (
                          // AGGREGATED SINGLE-ROW PER ITEM VIEW
                          <table className="min-w-full text-right text-xs">
                            <thead className="bg-zinc-900/60 text-zinc-400 border-b border-zinc-800">
                              <tr>
                                <th className="px-4 py-3 text-2xs font-bold text-center w-12 text-zinc-400">ردیف</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400">کالا</th>
                                <th className="px-3 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">انبار</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">دفعات ثبت شمارش</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">بسته‌بندی</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">جمع بسته کامل</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">جمع فله</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center">مجموع حجم شمارش شده تجمیعی</th>
                                <th className="px-3.5 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-left">قیمت واحد (ریال)</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-left">ارزش کل تجمیعی</th>
                                <th className="px-4 py-3 text-2xs font-bold tracking-wider text-zinc-400 text-center no-print">عملیات</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-zinc-900/40 text-xs text-zinc-300">
                              {filteredAggregatedCounts.length === 0 ? (
                                <tr>
                                  <td colSpan={11} className="px-4 py-12 text-center text-zinc-500">
                                    <AlertTriangle className="h-8 w-8 mx-auto text-zinc-650 opacity-40 mb-2.5" />
                                    {countSearchQuery ? 'هیچ کالای تجمیعی با عبارت جستجو مطابقت ندارد.' : 'هیچ کالایی در این دوره شمارش نشده است.'}
                                  </td>
                                </tr>
                              ) : (
                                paginatedAggregatedCounts.map((agg, idx) => {
                                  const raw = agg.itemObj;
                                  const overallIdx = countPageSize === 'all' ? idx : (countPage - 1) * countPageSize + idx;
                                  const warehousesStr = agg.warehouses.length > 0 ? agg.warehouses.join('، ') : 'فاقد انبار';

                                  return (
                                    <tr key={`${agg.itemId}-${idx}`} className="hover:bg-zinc-900/10 transition-colors">
                                      <td className="px-4 py-3 text-center font-mono text-zinc-500">
                                        {toPersianDigits(overallIdx + 1)}
                                      </td>
                                      <td className="px-4 py-4 font-bold" style={{ color: '#fafafa' }}>
                                        <div className="font-extrabold text-[#fafafa]">{raw?.name || 'کالای نامشخص'}</div>
                                        <div className="text-2xs text-zinc-500 font-mono mt-0.5">
                                          کد: {raw?.code} {raw?.accountId ? `| حسابداری: ${raw.accountId}` : ''}
                                        </div>
                                      </td>
                                      <td className="px-3 py-3 text-center text-xs">
                                        <span className="inline-block px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 font-bold text-zinc-300 text-2xs">
                                          {warehousesStr}
                                        </span>
                                      </td>
                                      <td className="px-4 py-3 text-center">
                                        <span className="inline-block px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px] font-bold text-rose-350 font-mono">
                                          {toPersianDigits(agg.recordsCount)} نوبت ثبت
                                        </span>
                                      </td>
                                      <td className="px-4 py-3 text-center text-2xs text-zinc-400">
                                        {raw?.packageType || 'بسته'} ({raw?.unit})
                                      </td>
                                      <td className="px-4 py-3 text-center font-mono font-bold text-zinc-200">
                                        {toPersianDigits(agg.totalPackages)}
                                      </td>
                                      <td className="px-4 py-3 text-center font-mono text-zinc-300">
                                        {toPersianDigits(agg.totalLooseQty)}
                                      </td>
                                      <td className="px-4 py-3 text-center font-extrabold font-mono text-[#fafafa]">
                                        {toPersianDigits(roundTo2Decimals(agg.totalCalculatedQty))} {isCountableUnit(raw?.unit) ? 'عدد' : (raw?.unit === 'کیلویی' ? 'کیلوگرم' : (raw?.unit || 'کیلوگرم'))}
                                      </td>
                                      <td className="px-3.5 py-3 text-left font-mono font-bold text-zinc-300">
                                        {formatWithCommas(raw?.price || 0)}
                                      </td>
                                      <td className="px-4 py-3 text-left font-mono font-extrabold text-emerald-400">
                                        {formatWithCommas(roundTo2Decimals(agg.totalValue))}
                                      </td>
                                      <td className="px-4 py-3 text-center no-print">
                                        <div className="flex items-center justify-center gap-1.5">
                                          {raw && (
                                            <button
                                              type="button"
                                              onClick={() => openQuickEditItem(raw)}
                                              className="text-sky-400 hover:text-sky-300 border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 p-1 px-2.5 rounded-lg text-2xs font-bold transition-all cursor-pointer flex items-center gap-1"
                                              title="ویرایش سریع شناسنامه و مشخصات کالا"
                                            >
                                              <Edit3 className="h-3 w-3" />
                                              <span>ویرایش کالا</span>
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setCountSearchQuery(raw?.code || raw?.name || '');
                                              setCountViewMode('detailed');
                                            }}
                                            className="text-zinc-400 hover:text-zinc-200 border border-zinc-700 bg-zinc-900 p-1 px-2.5 rounded-lg text-2xs font-bold transition-all cursor-pointer flex items-center gap-1"
                                            title="مشاهده ریز رکوردهای شمارش این کالا"
                                          >
                                            <Eye className="h-3 w-3" />
                                            <span>ریز ردیف‌ها</span>
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })
                              )}
                            </tbody>
                          </table>
                        )}
                      </div>

                      {/* Pagination Controls for Inventory Stock Counts */}
                      <PaginationControl
                        currentPage={countPage}
                        totalItems={countViewMode === 'detailed' ? filteredActiveCounts.length : filteredAggregatedCounts.length}
                        pageSize={countPageSize}
                        onPageChange={setCountPage}
                        onPageSizeChange={setCountPageSize}
                        pageSizeOptions={[25, 50, 100, 200, 500]}
                        itemName={countViewMode === 'detailed' ? 'ردیف شمارش' : 'قلم کالا'}
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="bg-zinc-950/40 border border-zinc-800 text-zinc-400 p-12 text-center rounded-2xl">
                  <AlertTriangle className="h-10 w-10 mx-auto text-rose-500 mb-2.5" />
                  لطفا ابتدا یک دوره انبارگردانی فعال را انتخاب یا ایجاد نمایید تا شمارش و ارزش‌گذاری فعال شود.
                </div>
              )}
            </div>
        </div>
      )}

      {/* ==================== TAB 1B: SUB-ITEMS, CONVERSION WIZARD & MONTHLY STOCK COUNT ==================== */}
      {activeTab === 'sub_items' && (
        <ItemHierarchyAndConversionPanel
          db={db}
          onUpdateDb={onUpdateDb}
          activeBranchId={activeBranchId || 'main'}
          activePeriodId={activePeriodId}
          currentUserName={db.currentUser?.fullName || db.currentUser?.name || db.currentUser?.username || 'کاربر سیستم'}
        />
      )}

      {/* ==================== TAB 5: WAREHOUSE MANAGEMENT ==================== */}
      {activeTab === 'warehouses' && (
        <div className="space-y-6 animate-fade-in text-right" dir="rtl">
          {isWarehouseFormOpen ? (
            /* Form view (Table hidden while adding/editing) */
            <div className="max-w-xl mx-auto bg-zinc-900/40 border border-zinc-800 backdrop-blur-md p-6 rounded-2xl space-y-4 shadow-xl">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
                <h3 className="text-sm font-extrabold text-[#fafafa] flex items-center gap-2">
                  <Plus className="h-4.5 w-4.5 text-rose-500" />
                  {editingWhId ? 'اصلاح مشخصات انبار' : 'تعریف انبار جدید'}
                </h3>
                <button
                  type="button"
                  onClick={handleCancelWhEdit}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span>بازگشت و انصراف</span>
                </button>
              </div>
              
              <form onSubmit={handleAddOrUpdateWarehouse} className="space-y-4">
                <div>
                  <label htmlFor="wh-name-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">عنوان فارسی انبار</label>
                  <input
                    id="wh-name-input"
                    type="text"
                    autoFocus
                    required
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all"
                    placeholder="مثال: انبار مرکزی / سردخانه گوشت"
                    value={newWhName}
                    onChange={(e) => setNewWhName(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="wh-code-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">کد انبار (اختیاری)</label>
                  <input
                    id="wh-code-input"
                    type="text"
                    disabled={editingWhId === GENERAL_WAREHOUSE_CODE || newWhCode.trim() === GENERAL_WAREHOUSE_CODE && Boolean(editingWhId)}
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all font-mono disabled:opacity-60"
                    placeholder="مثال: WH01 / 101"
                    value={newWhCode}
                    onChange={(e) => setNewWhCode(e.target.value)}
                  />
                </div>

                <div>
                  <label htmlFor="wh-location-input" className="block text-[11px] font-bold text-zinc-400 mb-1.5">موقعیت فیزیکی یا نشانی (اختیاری)</label>
                  <input
                    id="wh-location-input"
                    type="text"
                    className="w-full px-3.5 py-2 text-xs bg-zinc-950 border border-zinc-800 rounded-xl text-zinc-100 placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 hover:border-zinc-700 transition-all"
                    placeholder="مثال: طبقه همکف، انتهای راهرو سمت راست"
                    value={newWhLocation}
                    onChange={(e) => setNewWhLocation(e.target.value)}
                  />
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={handleCancelWhEdit}
                    className="w-1/2 px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                  >
                    بازگشت و انصراف
                  </button>
                  <button
                    type="submit"
                    className="w-1/2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold py-2.5 rounded-xl shadow-lg transition-all cursor-pointer"
                  >
                    {editingWhId ? 'اعمال تغییرات انبار' : 'ثبت انبار جدید'}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            /* Warehouses Table (Default full-width view) */
            <div className="space-y-4">
              <UnifiedToolbar
                searchValue={whSearch}
                onSearchChange={setWhSearch}
                searchPlaceholder="جستجو در انبارها..."
                onAdd={() => {
                  setEditingWhId(null);
                  setNewWhName('');
                  setNewWhCode('');
                  setNewWhLocation('');
                  setIsWarehouseFormOpen(true);
                }}
                addLabel="افزودن انبار جدید"
                onDownloadTemplate={downloadSampleWarehousesExcel}
                onImportExcel={importWarehousesFile}
                importAccept=".xlsx,.xls,.csv"
                onExportExcel={exportWarehousesExcel}
                onPrint={() => printElement('item-warehouses-printable-section', 'فهرست انبارهای فعال دوره')}
              />

              <div id="item-warehouses-printable-section" className="overflow-x-auto border border-slate-800 rounded-2xl bg-slate-950/70 backdrop-blur-md">
                <table className="min-w-full text-right text-xs">
                  <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="px-4 py-3.5 font-bold tracking-wider">کد انبار</th>
                      <th className="px-4 py-3.5 font-bold tracking-wider">نام انبار</th>
                      <th className="px-4 py-3.5 font-bold tracking-wider">موقعیت فیزیکی</th>
                      <th className="px-4 py-3.5 font-bold tracking-wider text-center no-print">عملیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-900/50 text-zinc-350">
                    {searchedWarehouses.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-4 py-12 text-center text-zinc-500">
                          <AlertTriangle className="h-8 w-8 mx-auto text-zinc-650 mb-2.5 opacity-40" />
                          هیچ انباری یافت نشد.
                        </td>
                      </tr>
                    ) : (
                      searchedWarehouses.map(wh => {
                        const isSystemGeneral = isGeneralWarehouse(wh);
                        return (
                          <tr key={wh.id} className="hover:bg-zinc-900/10 transition-colors">
                            <td className="px-4 py-4 font-black font-mono text-rose-500">{toPersianDigits(wh.code || '-')}</td>
                            <td className="px-4 py-4 font-bold text-zinc-200" style={{ color: '#fafafa' }}>
                              <div className="flex items-center gap-2">
                                <span>{wh.name}</span>
                                {isSystemGeneral && (
                                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                                    پیش‌فرض سیستمی
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-4 text-xs text-zinc-400">{wh.location || '-'}</td>
                            <td className="px-4 py-4 text-center no-print">
                              <div className="flex justify-center gap-1.5">
                                <button
                                  onClick={() => handleEditWarehouse(wh)}
                                  className="text-2xs text-zinc-200 border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 p-1 px-2.5 rounded-lg transition-all cursor-pointer"
                                >
                                  ویرایش
                                </button>
                                {!isSystemGeneral && (
                                  <button
                                    onClick={() => handleDeleteWarehouse(wh.id, wh.name)}
                                    className="text-2xs text-rose-450 hover:text-rose-450 border border-rose-955/25 bg-rose-955/15 p-1 px-2.5 rounded-lg transition-all cursor-pointer"
                                  >
                                    حذف
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== BOTTOM SYSTEM HIGHLIGHTS: SUMMARY REPORT ==================== */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-6 border-t border-zinc-800/80 mt-8">
        <div className="p-4.5 bg-zinc-900/40 rounded-2xl border border-zinc-800 backdrop-blur-md shadow-lg min-w-0">
          <span className="block text-[11px] font-bold text-zinc-400">ارزش ریالی موجود در آخرین انبارگردانی فعال</span>
          <strong className="block text-xs sm:text-sm md:text-[15px] font-black text-zinc-100 font-mono tabular-nums tracking-tight mt-1 break-words">{formatWithCommas(totalSystemValue)} <span className="text-[10px] font-sans font-bold text-zinc-400">ریال</span></strong>
        </div>
        
        <div className="p-4.5 bg-zinc-900/40 rounded-2xl border border-zinc-800 backdrop-blur-md shadow-lg min-w-0">
          <span className="block text-[11px] font-bold text-zinc-400">تعداد کل شمارش فیزیکی کالاها</span>
          <strong className="block text-sm sm:text-[15px] font-black text-zinc-100 font-mono tabular-nums tracking-tight mt-1">{toPersianDigits(totalItemStockQtyCount)} <span className="text-[10px] font-sans font-bold text-zinc-400">کالا</span></strong>
        </div>

        <div className="p-4.5 bg-rose-955/15 rounded-2xl border border-rose-500/25 backdrop-blur-md shadow-lg min-w-0">
          <span className="block text-[11px] text-rose-450 flex items-center gap-1.5 font-black">
            <AlertTriangle className="h-4 w-4 text-rose-500 animate-bounce" /> موجودی بحرانی (زیر آستانه هشدار)
          </span>
          <strong className="block text-sm sm:text-[15px] font-black text-rose-400 font-mono tabular-nums tracking-tight mt-1">{toPersianDigits(alertItems.length)} <span className="text-[10px] font-sans font-bold text-rose-300/80">کالا</span></strong>
          
          {alertItems.length > 0 && (
            <div className="mt-2.5 text-2xs border-t border-rose-955/20 pt-2 space-y-1">
              {alertItems.slice(0, 3).map((al, idx) => (
                <div key={idx} className="flex justify-between font-bold text-rose-300">
                  <span>{al.itemObj.name}</span>
                  <span>موجودی: {toPersianDigits(roundTo2Decimals(al.countObj.totalCalculatedQty))} <span className="font-medium text-rose-450">(حد: {toPersianDigits(al.itemObj.reorderThreshold)})</span></span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      </div>
      </div>

      {/* ==================== FULL-SCREEN COMPACT EDIT ITEM VIEW (IN AUDIT) ==================== */}
      {isAuditFullScreenItemEditOpen && quickEditItem && (() => {
        const qeIsCountable = isCountableUnit(quickEditItem.unit);
        const qeIsKg = isWeightKgUnit(quickEditItem.unit);
        const qeTotalVal = calculateItemPackageTotalWeight(
          quickEditItem.qtyPerPackage,
          resolveItemPackWeight(quickEditItem),
          quickEditItem.unit
        );
        const qeFilledSpecsCount = countItemExtendedSpecs(quickEditItem);
        const qePkgLabel = quickEditItem.packageType || 'واحد خرید';
        const qeUnitLabel =
          quickEditItem.unit === 'کیلویی'
            ? 'کیلوگرم'
            : quickEditItem.unit === 'عددی'
            ? 'عدد'
            : quickEditItem.unit || 'کیلوگرم';
        const qeFactorVal = quickEditItem.weightPerPackage || 1;

        return (
          <div className="min-h-[calc(100vh-7rem)] bg-slate-900 border border-slate-800 text-slate-100 rounded-2xl shadow-xl flex flex-col animate-fadeIn" dir="rtl">
            {/* Compact Sticky Header */}
            <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2.5 px-3.5 sm:px-5 py-3 border-b border-zinc-800 bg-zinc-950/95 backdrop-blur-sm rounded-t-2xl">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={closeQuickEditItem}
                  className="px-2.5 py-1.5 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-700/80 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                  title="بازگشت به صفحه انبارگردانی"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                  <span>بازگشت</span>
                </button>
                <div className="p-2 bg-sky-500/10 border border-sky-500/25 rounded-xl text-sky-400 shrink-0 hidden sm:flex">
                  <Edit3 className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-sm font-black text-white truncate">ویرایش اطلاعات کالا</h2>
                    {quickEditItem.code && (
                      <span className="px-2 py-0.5 rounded-md bg-zinc-800 border border-zinc-700 text-[10.5px] font-mono font-bold text-sky-300">
                        {toPersianDigits(quickEditItem.code)}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-zinc-400 truncate mt-0.5">{quickEditItem.name}</p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={closeQuickEditItem}
                  className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold text-xs rounded-xl transition-colors cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  form="audit-quick-edit-item-form"
                  className="px-4 py-1.5 bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs rounded-xl shadow-md shadow-sky-600/20 transition-all cursor-pointer inline-flex items-center gap-1.5"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>ذخیره تغییرات</span>
                </button>
              </div>
            </div>

            {/* Compact Full-Screen Form Body */}
            <form
              id="audit-quick-edit-item-form"
              onSubmit={handleSaveQuickEditItem}
              className="p-3.5 sm:p-5 space-y-4 flex-1"
            >
              {/* Section 1: Core Identity & Pricing */}
              <div className="bg-zinc-950/60 border border-zinc-800/90 rounded-2xl p-3.5 space-y-3">
                <div className="text-[11px] font-extrabold text-zinc-300 border-b border-zinc-800/80 pb-1.5 flex items-center justify-between gap-2">
                  <span>مشخصات اصلی، نرخ پایه و انبار</span>
                  <span className="text-[10px] font-normal text-sky-300/90">
                    تغییرات بلافاصله در شمارش‌های این دوره اعمال می‌شود
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">
                      نام کامل کالا <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                      value={quickEditItem.name}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, name: e.target.value })}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">
                      کد سیستم کالا <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white font-mono placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                      value={quickEditItem.code}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, code: e.target.value })}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">کد حسابداری کالا</label>
                    <input
                      type="text"
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white font-mono placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                      placeholder="اختیاری"
                      value={quickEditItem.accountId || ''}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, accountId: e.target.value })}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">گروه کالا</label>
                    <select
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 cursor-pointer"
                      value={quickEditItem.categoryId}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, categoryId: e.target.value })}
                    >
                      {categories.map(cat => (
                        <option key={cat.id} value={cat.id}>{cat.name}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">انبار پیش‌فرض کالا</label>
                    <select
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 cursor-pointer"
                      value={quickEditItem.warehouse || ''}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, warehouse: e.target.value })}
                    >
                      <option value="">بدون انبار پیش‌فرض</option>
                      {warehouses.map(w => (
                        <option key={w.id} value={w.name}>{w.name} {w.code ? `(${w.code})` : ''}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">قیمت واحد پایه (ریال)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      onFocus={handleFocus}
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-emerald-400 font-mono font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 tabular-nums"
                      placeholder="0"
                      value={quickEditItem.price ? formatWithCommas(quickEditItem.price) : ''}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, price: Math.max(0, parseNumber(e.target.value) || 0) })}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">حد آستانه کسری موجودی</label>
                    <input
                      type="number"
                      min="0"
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                      value={quickEditItem.reorderThreshold}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, reorderThreshold: parseNumber(e.target.value) || 0 })}
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Units, Packaging & Weight */}
              <div className="bg-zinc-950/60 border border-zinc-800/90 rounded-2xl p-3.5 space-y-3">
                <div className="text-[11px] font-extrabold text-zinc-300 border-b border-zinc-800/80 pb-1.5">
                  واحدهای سنجش، بسته‌بندی و وزن
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">واحد سنجش اصلی</label>
                    <select
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 cursor-pointer"
                      value={quickEditItem.unit}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, unit: e.target.value })}
                    >
                      {primaryUnitsList.map(u => (
                        <option key={u.id} value={u.name} className="bg-zinc-950 text-zinc-100">
                          {u.name} {u.symbol ? `(${u.symbol})` : ''}
                        </option>
                      ))}
                      {!primaryUnitsList.some(u => u.name === 'کیلوگرم') && (
                        <option value="کیلوگرم" className="bg-zinc-950 text-zinc-100">کیلوگرم</option>
                      )}
                      {!primaryUnitsList.some(u => u.name === 'عدد') && (
                        <option value="عدد" className="bg-zinc-950 text-zinc-100">عدد</option>
                      )}
                      {quickEditItem.unit &&
                        !primaryUnitsList.some(u => u.name === quickEditItem.unit) &&
                        quickEditItem.unit !== 'کیلوگرم' &&
                        quickEditItem.unit !== 'عدد' && (
                          <option value={quickEditItem.unit} className="bg-zinc-950 text-zinc-100">
                            {quickEditItem.unit}
                          </option>
                        )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">واحد خرید کالا</label>
                    <select
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500 cursor-pointer"
                      value={quickEditItem.packageType}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, packageType: e.target.value })}
                    >
                      {effectivePackageTypeOptions.map(pkgName => (
                        <option key={pkgName} value={pkgName}>{pkgName}</option>
                      ))}
                      {quickEditItem.packageType && !effectivePackageTypeOptions.includes(quickEditItem.packageType) && (
                        <option value={quickEditItem.packageType}>{quickEditItem.packageType}</option>
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">ضریب تبدیل واحد خرید</label>
                    <input
                      type="number"
                      step="any"
                      min="0.001"
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                      value={quickEditItem.weightPerPackage}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, weightPerPackage: parseNumber(e.target.value) })}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">تعداد / وزن در بسته</label>
                    <input
                      type="number"
                      step="any"
                      min="0.001"
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                      value={quickEditItem.qtyPerPackage}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, qtyPerPackage: parseNumber(e.target.value) })}
                    />
                  </div>

                  {qeIsKg && (
                    <div>
                      <label className="block text-[11px] font-bold text-amber-300 mb-1">وزن هر بسته (کیلو)</label>
                      <input
                        type="number"
                        step="any"
                        min="0.001"
                        className="w-full px-2.5 py-1.5 bg-zinc-950 border border-amber-500/35 rounded-lg text-xs text-white font-mono focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
                        value={quickEditItem.packWeight ?? 1}
                        onChange={(e) => setQuickEditItem({ ...quickEditItem, packWeight: parseNumber(e.target.value) })}
                      />
                    </div>
                  )}

                  <div className={qeIsKg ? '' : 'col-span-2 sm:col-span-1 lg:col-span-2'}>
                    <label className="block text-[11px] font-bold text-sky-400 mb-1 truncate">
                      {qeIsCountable ? 'تعداد کالا' : 'وزن کالا'}
                    </label>
                    <div className="w-full px-2.5 py-1.5 bg-sky-950/30 border border-sky-500/35 rounded-lg text-xs text-sky-300 font-mono font-extrabold flex items-center justify-between gap-1.5 tabular-nums">
                      <span>{toPersianDigits(qeTotalVal)}</span>
                      <span className="text-[10px] font-sans font-bold text-sky-400/80 truncate">
                        {qeIsCountable ? 'عدد' : qeUnitLabel}
                      </span>
                    </div>
                  </div>
                </div>

                <p className="text-[10.5px] text-zinc-400 leading-relaxed flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span>
                    تبدیل واحد خرید: هر ۱ <strong className="text-zinc-200">{qePkgLabel}</strong> معادل{' '}
                    <strong className="text-sky-300 font-mono">{toPersianDigits(qeFactorVal)}</strong>{' '}
                    <strong className="text-zinc-200">{qeUnitLabel}</strong> است.
                  </span>
                  <span className="text-zinc-700">|</span>
                  <span>
                    {qeIsCountable
                      ? 'تعداد کالا = تعداد/وزن در بسته'
                      : 'وزن کالا = تعداد/وزن در بسته × وزن هر بسته'}
                  </span>
                </p>
              </div>

              {/* Section 3: Barcodes & Active Status */}
              <div className="bg-zinc-950/60 border border-zinc-800/90 rounded-2xl p-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-end">
                  <div>
                    <label className="block text-[11px] font-bold text-zinc-300 mb-1">شناسه بارکد کالا</label>
                    <input
                      type="text"
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white font-mono placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                      placeholder="اختیاری"
                      value={quickEditItem.barcode || ''}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, barcode: e.target.value })}
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <label className="block text-[11px] font-bold text-sky-300">بارکد شناسه سیستمی</label>
                      <button
                        type="button"
                        onClick={() => setQuickEditItem({ ...quickEditItem, systemBarcode: generateNextSystemBarcode(db.items) })}
                        className="text-[10px] font-bold text-sky-400 hover:text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 px-1.5 py-0.5 rounded-md cursor-pointer"
                      >
                        تولید خودکار
                      </button>
                    </div>
                    <input
                      type="text"
                      dir="ltr"
                      className="w-full px-2.5 py-1.5 bg-zinc-950 border border-sky-500/30 rounded-lg text-xs text-sky-200 font-mono text-left placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
                      placeholder="90000001"
                      value={quickEditItem.systemBarcode || ''}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, systemBarcode: toEnglishDigits(e.target.value).trim() })}
                    />
                  </div>

                  <div className="flex items-center gap-2 py-1.5 px-3 rounded-lg bg-zinc-900/70 border border-zinc-800/90">
                    <input
                      type="checkbox"
                      id="quickEditItemActive"
                      checked={quickEditItem.isActive}
                      onChange={(e) => setQuickEditItem({ ...quickEditItem, isActive: e.target.checked })}
                      className="w-4 h-4 rounded text-sky-600 focus:ring-sky-500 border-zinc-700 bg-zinc-950 cursor-pointer"
                    />
                    <label htmlFor="quickEditItemActive" className="text-[11.5px] font-bold text-zinc-200 cursor-pointer select-none">
                      کالا در چرخه عملیات فعال است
                    </label>
                  </div>
                </div>
              </div>

              {/* Section 4: Collapsible Extended Specifications */}
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => setShowExtendedSpecsInQuickEdit(prev => !prev)}
                  className={`w-full flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                    showExtendedSpecsInQuickEdit
                      ? 'bg-zinc-950 border-sky-500/40 text-zinc-100'
                      : 'bg-zinc-950/60 border-zinc-800 text-zinc-300 hover:border-zinc-700 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-sky-400" />
                    <span>مشخصات تکمیلی، نگهداری، حساسیت‌زا و دستور تولید (اختیاری)</span>
                    {qeFilledSpecsCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                        {toPersianDigits(qeFilledSpecsCount)} مورد تکمیل‌شده
                      </span>
                    )}
                  </span>
                  {showExtendedSpecsInQuickEdit ? (
                    <ChevronUp className="h-4 w-4 text-zinc-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-zinc-400" />
                  )}
                </button>

                {showExtendedSpecsInQuickEdit && (
                  <ItemExtendedSpecsFields
                    value={quickEditItem}
                    primaryUnit={String(quickEditItem.unit || '')}
                    onChange={(patch) => setQuickEditItem(prev => (prev ? { ...prev, ...patch } : prev))}
                  />
                )}
              </div>
            </form>

            {/* Compact Footer Actions */}
            <div className="flex items-center justify-end gap-2.5 px-3.5 sm:px-5 py-3 border-t border-zinc-800 bg-zinc-950/80 rounded-b-2xl">
              <button
                type="button"
                onClick={closeQuickEditItem}
                className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold text-xs rounded-xl transition-colors cursor-pointer"
              >
                انصراف و بازگشت
              </button>
              <button
                type="submit"
                form="audit-quick-edit-item-form"
                className="px-5 py-2 bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs rounded-xl shadow-lg shadow-sky-600/20 transition-all cursor-pointer inline-flex items-center gap-1.5"
              >
                <Check className="h-4 w-4" />
                <span>ذخیره تغییرات شناسنامه کالا</span>
              </button>
            </div>
          </div>
        );
      })()}

      {confirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn animate-duration-200" dir="rtl">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 max-w-sm w-full shadow-2xl text-right animate-scaleIn">
            <div className="flex items-center gap-3 text-rose-500 mb-4">
              <div className="p-2.5 bg-rose-500/10 border border-rose-500/20 rounded-2xl">
                <AlertTriangle className="h-6 w-6 text-rose-500 animate-pulse" />
              </div>
              <h3 className="text-base font-extrabold text-slate-100">{confirmModal.title}</h3>
            </div>
            
            <p className="text-xs text-slate-300 leading-relaxed font-medium mb-6">
              {confirmModal.message}
            </p>
            
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmModal(null)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 font-bold text-xs rounded-xl transition-colors cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={() => {
                  confirmModal.onConfirm();
                  setConfirmModal(null);
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl shadow-lg border border-rose-500/15 transition-all cursor-pointer"
              >
                تایید و حذف دائمی
              </button>
            </div>
          </div>
        </div>
      )}
      {specsModalItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
          dir="rtl"
          onClick={() => setSpecsModalItem(null)}
        >
          <div
            className="bg-zinc-900 border border-zinc-800 rounded-2xl w-full max-w-3xl max-h-[90vh] overflow-y-auto shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-5 py-4 bg-zinc-900/95 backdrop-blur border-b border-zinc-800">
              <div>
                <h3 className="text-sm font-black text-zinc-100 flex items-center gap-2">
                  <SlidersHorizontal className="h-4 w-4 text-rose-400" />
                  <span>مشخصات تکمیلی، نگهداری و دستور تولید کالا</span>
                </h3>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  <strong className="text-zinc-200">{specsModalItem.name}</strong> • کد{' '}
                  <span className="font-mono text-rose-400">{specsModalItem.code}</span> • واحد اصلی:{' '}
                  <span className="text-zinc-200 font-bold">{specsModalItem.unit}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSpecsModalItem(null)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveSpecsModal} className="p-5 space-y-4">
              <ItemExtendedSpecsFields
                value={specsModalDraft}
                primaryUnit={String(specsModalItem.unit || '')}
                onChange={(patch) => setSpecsModalDraft((prev) => ({ ...prev, ...patch }))}
              />

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-zinc-800">
                <button
                  type="button"
                  onClick={() => setSpecsModalItem(null)}
                  className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-bold text-xs rounded-xl transition-colors cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl shadow-lg transition-all cursor-pointer flex items-center gap-1.5"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>ذخیره مشخصات تکمیلی</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {priceHistoryModalItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={() => setPriceHistoryModalItem(null)}
        >
          <div
            className="w-full max-w-4xl max-h-[88vh] overflow-y-auto bg-white dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-5 space-y-4 text-right"
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 dark:border-zinc-800 pb-3">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <History className="h-4 w-4 text-indigo-500" />
                  <span>تاریخچه قیمت خرید کالا: {priceHistoryModalItem.name}</span>
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5 font-mono">
                  کد کالا: {toPersianDigits(priceHistoryModalItem.code || '—')} · کد حسابداری:{' '}
                  {toPersianDigits(priceHistoryModalItem.accountId || '—')} · قیمت جاری:{' '}
                  {toPersianDigits(formatWithCommas(priceHistoryModalItem.price || 0))} ریال
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPriceHistoryModalItem(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-zinc-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <PurchasePriceHistorySection
              targetType="item"
              targetId={priceHistoryModalItem.id}
              targetName={priceHistoryModalItem.name}
              accountId={priceHistoryModalItem.accountId || priceHistoryModalItem.code}
              periodId={activePeriodId}
              branchId={activeBranchId}
            />
          </div>
        </div>
      )}

      {copySection && (
        <CopyFromPeriodModal
          open={true}
          onClose={() => setCopySection(null)}
          db={db}
          targetPeriodId={activePeriodId}
          section={copySection}
          onUpdateDb={onUpdateDb}
        />
      )}
    </div>
  );
}
