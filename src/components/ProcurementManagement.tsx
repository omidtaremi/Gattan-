/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
  AppDatabase,
  Supplier,
  Item,
  Product,
  ProductConsumerPriceBatch,
  ProcurementOrder,
  ProcurementOrderItem,
  ProcurementItemStatus,
  User
} from '../types';
import { isAdminUser } from '../shared/rbac';
import {
  allocateNextDocNumber,
  buildNextDocNumberSync,
  loadDocNumberingConfigsCached,
} from '../services/documentNumberingClient';
import {
  toPersianDigits,
  toEnglishDigits,
  formatWithCommas,
  parseNumber,
  downloadCSV,
  printElement,
  matchPersianString,
  getTodayJalali
} from '../utils/persianUtils';
import ShamsiDatePicker from './ShamsiDatePicker';
import SearchableSelect from './SearchableSelect';
import { nextSimpleId } from '../utils/simpleId';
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
  useRbacModuleContext,
} from './ui/UnifiedErpUi';
import {
  downloadTemplateExcel,
  readSpreadsheetRows,
  pickRowField,
} from '../utils/tableIoUtils';
import CopyFromPeriodModal from './ui/CopyFromPeriodModal';
import {
  createErpPurchaseInvoiceApi,
  recordErpPurchaseReceiptApi,
} from '../services/erpSuiteService';
import type { PurchaseWorkflowMode } from '../shared/erpSuite';
import {
  FileText,
  Search,
  Plus,
  Trash2,
  Printer,
  CheckCircle,
  Phone,
  MapPin,
  CreditCard,
  Calendar,
  Truck,
  Download,
  Check,
  X,
  ShoppingCart,
  Layers,
  Info,
  Pencil,
  Package,
  ArrowRightLeft,
  ShoppingBag,
  ClipboardCheck,
  AlertTriangle,
  RotateCcw,
  List,
  LayoutGrid,
  UserCheck,
  Lock,
  Unlock,
  ChevronDown,
  Tag
} from 'lucide-react';
import {
  DEFAULT_PACKAGE_TYPES,
  calculateItemPackageTotalWeight,
  calculateOrderWeightKg,
  calculateStockCountQuantity,
  findLinkedResaleProductsForOrderRow,
  getActiveConsumerPriceBatches,
  getLatestConsumerPrice,
  isCountableUnit,
  isPackageTypeDef,
  isPurchaseUnitDef,
  isWeightKgUnit,
  resolveItemPackWeight
} from '../shared/itemSpecs';

function resolveDefaultOrderUnit(catalogUnit?: string, packageType?: string): string {
  const pkg = (packageType || '').trim();
  if (pkg) return pkg;
  const unit = (catalogUnit || '').trim();
  if (unit) return unit;
  return 'کیلو';
}

function computeRowOrderTotal(
  qtyProposed: number,
  orderWeightKg: number | undefined,
  unitCost: number,
  catalogUnit?: string
): number {
  const safeCost = Number.isFinite(unitCost) && unitCost > 0 ? unitCost : 0;
  const safeWeightOrCount =
    orderWeightKg !== undefined && Number.isFinite(orderWeightKg) && orderWeightKg > 0
      ? orderWeightKg
      : isCountableUnit(catalogUnit) && Number.isFinite(qtyProposed) && qtyProposed > 0
      ? qtyProposed
      : 0;
  return safeWeightOrCount > 0 && safeCost > 0 ? Math.round(safeWeightOrCount * safeCost) : 0;
}

interface ProcurementManagementProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  currentUser?: User | null;
  currentUserName?: string;
}

interface LastPriceInfo {
  price: number;
  source: 'invoice' | 'catalog';
  date?: string;
  supplierId?: string;
  supplierName?: string;
}

interface EnrichedReportRow {
  orderId: string;
  orderTitle: string;
  orderDate: string;
  expectedDeliveryDate: string;
  requestedBy: string;
  orderStatus: string;
  isFromPreviousOrder: boolean;
  isOrderActive: boolean;
  orderInactiveReason?: 'new_order' | 'deadline_passed';
  itemIndex: number;
  lineId: string;
  itemId: string;
  isProduct: boolean;
  name: string;
  code: string;
  unit: string;
  orderUnit: string;
  orderWeightKg?: number;
  qtyProposed: number;
  estimatedCostPerUnit: number;
  totalEstimatedCost: number;
  lastPurchasePrice: number;
  lastPurchasePriceSource: 'invoice' | 'catalog';
  lastPurchaseDate?: string;
  supplierId: string;
  supplierName: string;
  supplierPhone: string;
  supplierAddress: string;
  supplierBank?: string;
  itemStatus: ProcurementItemStatus;
  purchasedAt?: string;
  receivedQty?: number;
  receivedBy?: string;
  receivedAt?: string;
  receiptNotes?: string;
  carriedOverFromTitle?: string;
  carriedOverToOrderId?: string;
  qtyPerPackage: number;
  weightPerPackage: number;
  packWeight: number;
  packageType: string;
  estimatedWeightKg: number;
  rawLine: ProcurementOrderItem;
}

interface ReceiptModalState {
  orderId: string;
  itemIndex: number;
  itemName: string;
  unit: string;
  qtyProposed: number;
  orderQtyLabel: string;
  supplierName: string;
  packagingSummary: string;
  receivedQty: string;
  receivedBy: string;
  receivedAt: string;
  receiptNotes: string;
  alreadyReceived: boolean;
  isOrderActive: boolean;
  linkedResaleProducts: Array<{
    id: string;
    name: string;
    salePrice: number;
    latestConsumerPrice?: number;
    activePrices: number[];
  }>;
  consumerPriceStr: string;
  deactivatePreviousConsumerPrices: boolean;
}

function normalizeJalaliSortable(dateStr?: string): string {
  if (!dateStr) return '0000/00/00';
  const en = toEnglishDigits(String(dateStr)).trim();
  const parts = en.split(/[\/\-]/).map(p => p.trim()).filter(Boolean);
  if (parts.length === 3) {
    return `${parts[0].padStart(4, '0')}/${parts[1].padStart(2, '0')}/${parts[2].padStart(2, '0')}`;
  }
  return en;
}

function resolveLineStatus(it: ProcurementOrderItem): ProcurementItemStatus {
  if (it.itemStatus === 'pending' || it.itemStatus === 'purchased' || it.itemStatus === 'received' || it.itemStatus === 'carried_over') {
    return it.itemStatus;
  }
  return it.isReceived ? 'received' : 'pending';
}

function resolveOrderRowSupplierId(order: ProcurementOrder, it: ProcurementOrderItem): string {
  if (it.supplierId) return it.supplierId;
  // Only fall back to order.supplierId for legacy single-supplier orders where no item has its own supplierId
  const hasPerRowSuppliers = (order.items || []).some(line => Boolean(line.supplierId));
  return hasPerRowSuppliers ? '' : (order.supplierId || '');
}

function formatCatalogPackagingSummary(
  packageType?: string,
  qtyPerPackage?: number,
  packWeight?: number,
  primaryUnit?: string
): string {
  const parts: string[] = [];
  if (packageType) parts.push(packageType);
  const safeQty = qtyPerPackage && qtyPerPackage > 0 ? qtyPerPackage : 1;
  const safePackWeight = packWeight && packWeight > 0 ? packWeight : 1;
  const countable = isCountableUnit(primaryUnit);
  const totalVal = calculateItemPackageTotalWeight(safeQty, safePackWeight, primaryUnit);
  if (qtyPerPackage && qtyPerPackage > 0) parts.push(`تعداد/وزن در بسته ${toPersianDigits(qtyPerPackage)}`);
  if (!countable && isWeightKgUnit(primaryUnit)) parts.push(`وزن هر بسته ${toPersianDigits(safePackWeight)} کیلو`);
  if (totalVal > 0) {
    parts.push(
      countable
        ? `تعداد کالا ${toPersianDigits(totalVal)} عدد`
        : `وزن کالا ${toPersianDigits(totalVal)} کیلو`
    );
  }
  return parts.join(' · ');
}

function computeOrderStatus(items: ProcurementOrderItem[]): string {
  if (!items || items.length === 0) return 'ثبت شده';
  const statuses = items.map(resolveLineStatus);
  const activeStatuses = statuses.filter(s => s !== 'carried_over');
  if (activeStatuses.length === 0) return 'منتقل شده';
  if (activeStatuses.every(s => s === 'received')) return 'تکمیل شده';
  if (activeStatuses.some(s => s === 'received')) return 'تحویل جزئی';
  if (activeStatuses.some(s => s === 'purchased')) return 'در حال خرید';
  return 'ثبت شده';
}

let procLineSeq = 0;
function generateLineId(): string {
  procLineSeq += 1;
  return `line-${Date.now()}-${procLineSeq}`;
}

function addDaysToJalaliSimple(dateStr: string, days: number): string {
  const en = toEnglishDigits(dateStr);
  const parts = en.split('/').map(n => parseInt(n, 10));
  if (parts.length !== 3 || parts.some(isNaN)) return dateStr;
  let [y, m, d] = parts;
  d += days;
  const maxDay = m <= 6 ? 31 : m <= 11 ? 30 : 29;
  if (d > maxDay) {
    d -= maxDay;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return `${y}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
}

function resolveOrderActiveState(
  order: ProcurementOrder,
  latestOrderId: string | null,
  todayJalali: string
): { isActive: boolean; reason?: 'new_order' | 'deadline_passed' } {
  const deadlinePassed = Boolean(
    order.expectedDeliveryDate &&
      normalizeJalaliSortable(todayJalali) > normalizeJalaliSortable(order.expectedDeliveryDate)
  );
  if (deadlinePassed) {
    return { isActive: false, reason: 'deadline_passed' };
  }
  const superseded = order.isActive === false || (latestOrderId !== null && order.id !== latestOrderId);
  if (superseded) {
    return { isActive: false, reason: order.deactivationReason || 'new_order' };
  }
  return { isActive: true };
}

export default function ProcurementManagement({
  db,
  onUpdateDb,
  activePeriodId,
  currentUser = null,
  currentUserName = ''
}: ProcurementManagementProps) {
  const rbacCtx = useRbacModuleContext();
  const effectiveCurrentUser = currentUser ?? rbacCtx.user ?? null;
  const isAdmin = useMemo(() => isAdminUser(effectiveCurrentUser), [effectiveCurrentUser]);
  const todayJalali = useMemo(() => getTodayJalali(), []);

  // Navigation Tabs (Default: Buyer Workbench)
  const [activeTab, setActiveTab] = useState<'report' | 'backlog' | 'history' | 'create'>('report');
  const [showCopyModal, setShowCopyModal] = useState(false);

  // Notification toast inside module (no window.alert)
  const [toast, setToast] = useState<{ type: 'success' | 'warning' | 'info'; message: string } | null>(null);
  const showToast = useCallback((type: 'success' | 'warning' | 'info', message: string) => {
    setToast({ type, message });
  }, []);

  // Direct Conversion of Procurement Order -> Official ERP Purchase Receipt / Purchase Invoice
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
  const [convertOrderModal, setConvertOrderModal] = useState<{
    order: ProcurementOrder;
    mode: 'invoice' | 'receipt';
    warehouseId: string;
    effectiveDate: string;
    vendorInvoiceNo: string;
    workflowMode: PurchaseWorkflowMode;
    finalizeImmediately: boolean;
    onlyPurchasedOrReceived: boolean;
    busy: boolean;
  } | null>(null);

  const openConvertOrderModal = useCallback(
    (order: ProcurementOrder, mode: 'invoice' | 'receipt') => {
      const defaultWh = erpWarehouses[0]?.id || 'wh_raw';
      const hasAnyPurchasedOrReceived = (order.items || []).some((it) => {
        const st = resolveLineStatus(it);
        return st === 'purchased' || st === 'received';
      });
      setConvertOrderModal({
        order,
        mode,
        warehouseId: defaultWh,
        effectiveDate: todayJalali,
        vendorInvoiceNo: '',
        workflowMode: 'combined',
        finalizeImmediately: true,
        onlyPurchasedOrReceived: hasAnyPurchasedOrReceived,
        busy: false,
      });
    },
    [erpWarehouses, todayJalali]
  );

  const handleConfirmConvertOrder = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!convertOrderModal || convertOrderModal.busy) return;
      const {
        order,
        mode,
        warehouseId,
        effectiveDate,
        vendorInvoiceNo,
        workflowMode,
        finalizeImmediately,
        onlyPurchasedOrReceived,
      } = convertOrderModal;

      const candidateLines = (order.items || []).filter((it) => {
        const st = resolveLineStatus(it);
        if (st === 'carried_over') return false;
        if (onlyPurchasedOrReceived) return st === 'purchased' || st === 'received';
        return true;
      });
      if (candidateLines.length === 0) {
        showToast('warning', 'ردیف معتبری در این سفارش برای تبدیل یافت نشد.');
        return;
      }

      const firstSupplierId =
        candidateLines.map((it) => resolveOrderRowSupplierId(order, it)).find((sid) => Boolean(sid)) || '';
      const supplierObj = firstSupplierId ? (db.suppliers || []).find((s) => s.id === firstSupplierId) : undefined;
      const supplierName = supplierObj?.name || 'تامین‌کننده سفارش تدارکات';
      const whObj = erpWarehouses.find((w) => w.id === warehouseId);
      const warehouseName = whObj?.name || (warehouseId === 'wh_finished' ? 'انبار محصول نهایی' : warehouseId === 'wh_pos' ? 'انبار فروش' : 'انبار مواد اولیه');
      const itemsById = new Map((db.items || []).map((x) => [x.id, x]));
      const productsById = new Map((db.products || []).map((x) => [x.id, x]));

      setConvertOrderModal((prev) => (prev ? { ...prev, busy: true } : null));
      try {
        if (mode === 'receipt') {
          const receiptLines = candidateLines
            .map((it) => {
              const isProduct = !!it.productId;
              const itemId = isProduct ? it.productId! : it.rawMaterialId || '';
              const refObj = isProduct ? productsById.get(itemId) : itemsById.get(itemId);
              const baseUnit = refObj?.unit || 'کیلو';
              const enteredUnit = (it.orderUnit || (!isProduct && refObj ? (refObj as Item).packageType : '') || baseUnit).trim();
              const enteredQty =
                it.receivedQty && it.receivedQty > 0
                  ? it.receivedQty
                  : it.qtyProposed > 0
                    ? it.qtyProposed
                    : 0;
              if (!itemId || enteredQty <= 0) return null;
              const conv =
                enteredUnit === baseUnit
                  ? 1
                  : !isProduct && refObj
                    ? Math.max(0.0001, calculateItemPackageTotalWeight((refObj as Item).qtyPerPackage, resolveItemPackWeight(refObj as Item), baseUnit) || 1)
                    : 1;
              const unitCostRial = Math.max(
                0,
                Math.round(it.estimatedCostPerUnit || it.lastPurchasePrice || (!isProduct && refObj ? (refObj as Item).price || 0 : 0))
              );
              return {
                itemKind: (isProduct ? 'product' : 'item') as 'item' | 'product',
                itemId,
                itemCode: refObj?.code || '',
                itemName: refObj?.name || it.itemName || 'کالا',
                enteredUnit,
                enteredQty,
                conversionFactor: conv,
                baseUnit,
                unitCostRial,
                note: `تبدیل از سفارش تدارکات ${order.title || order.id}`,
              };
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x));

          if (receiptLines.length === 0) {
            showToast('warning', 'هیچ ردیف دارای شناسه و مقدار معتبر برای رسید وجود ندارد.');
            setConvertOrderModal((prev) => (prev ? { ...prev, busy: false } : null));
            return;
          }

          const res = await recordErpPurchaseReceiptApi(activePeriodId, {
            effectiveDate: effectiveDate || todayJalali,
            supplierId: firstSupplierId || null,
            supplierName,
            warehouseId,
            warehouseName,
            description: `رسید انبار از سفارش تدارکات: ${order.title || order.id}`,
            lines: receiptLines,
          });
          showToast(
            res.alreadyExisted ? 'info' : 'success',
            res.alreadyExisted
              ? `رسید انبار ${res.receipt.receiptNo} قبلاً ثبت شده بود.`
              : `رسید انبار رسمی ${res.receipt.receiptNo} با موفقیت ثبت و وارد کارتکس انبار شد.`
          );
          setConvertOrderModal(null);
        } else {
          const invoiceLines = candidateLines
            .map((it) => {
              const isProduct = !!it.productId;
              const itemId = isProduct ? it.productId! : it.rawMaterialId || '';
              const refObj = isProduct ? productsById.get(itemId) : itemsById.get(itemId);
              const baseUnit = refObj?.unit || 'کیلو';
              const enteredUnit = (it.orderUnit || (!isProduct && refObj ? (refObj as Item).packageType : '') || baseUnit).trim();
              const enteredQty =
                it.receivedQty && it.receivedQty > 0
                  ? it.receivedQty
                  : it.qtyProposed > 0
                    ? it.qtyProposed
                    : 0;
              if (!itemId || enteredQty <= 0) return null;
              const conv =
                enteredUnit === baseUnit
                  ? 1
                  : !isProduct && refObj
                    ? Math.max(0.0001, calculateItemPackageTotalWeight((refObj as Item).qtyPerPackage, resolveItemPackWeight(refObj as Item), baseUnit) || 1)
                    : 1;
              const unitPriceBase = Math.max(
                0,
                Math.round(it.estimatedCostPerUnit || it.lastPurchasePrice || (!isProduct && refObj ? (refObj as Item).price || 0 : 0))
              );
              return {
                itemKind: (isProduct ? 'product' : 'item') as 'item' | 'product',
                itemId,
                itemCode: refObj?.code || '',
                itemName: refObj?.name || it.itemName || 'کالا',
                enteredUnit,
                enteredQty,
                conversionFactor: conv,
                baseUnit,
                unitPriceRial: Math.round(unitPriceBase * conv),
                discountRial: 0,
                vatStatus: 'exempt' as const,
                vatRatePercent: 0,
                vatCreditable: true,
                note: `سفارش تدارکات ${order.title || order.id}`,
              };
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x));

          if (invoiceLines.length === 0) {
            showToast('warning', 'هیچ ردیف دارای شناسه و مقدار معتبر برای فاکتور خرید وجود ندارد.');
            setConvertOrderModal((prev) => (prev ? { ...prev, busy: false } : null));
            return;
          }

          const res = await createErpPurchaseInvoiceApi(activePeriodId, {
            vendorInvoiceNo: vendorInvoiceNo.trim() || null,
            effectiveDate: effectiveDate || todayJalali,
            supplierId: firstSupplierId || null,
            supplierName,
            warehouseId,
            warehouseName,
            workflowMode,
            finalizeImmediately,
            description: `فاکتور خرید تبدیل‌شده از سفارش تدارکات: ${order.title || order.id}`,
            lines: invoiceLines,
            sourceKey: `proc_order_inv:${order.id}:${onlyPurchasedOrReceived ? 'recv' : 'all'}`,
          });
          showToast(
            res.alreadyExisted ? 'warning' : 'success',
            res.alreadyExisted
              ? `برای این سفارش قبلاً فاکتور خرید رسمی ${res.invoice.docNo} ثبت شده است (جلوگیری از ثبت تکراری).`
              : `فاکتور خرید رسمی ${res.invoice.docNo}${res.receipt ? ` و رسید ${res.receipt.receiptNo}` : ''} با موفقیت ثبت شد.`
          );
          setConvertOrderModal(null);
        }
      } catch (err: any) {
        showToast('warning', err?.message || 'خطا در تبدیل سفارش تدارکات به سند رسمی.');
        setConvertOrderModal((prev) => (prev ? { ...prev, busy: false } : null));
      }
    },
    [activePeriodId, convertOrderModal, db.items, db.products, db.suppliers, erpWarehouses, showToast, todayJalali]
  );

  // Order Editor State (2-Step Auto-Save Flow)
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [createStep, setCreateStep] = useState<'header' | 'items'>('header');
  const [orderTitle, setOrderTitle] = useState(`سفارش خرید - ${toPersianDigits(todayJalali)}`);
  const [orderDate, setOrderDate] = useState(todayJalali);
  const [expectedDate, setExpectedDate] = useState(() => addDaysToJalaliSimple(todayJalali, 6));
  const [requestedBy, setRequestedBy] = useState(currentUserName);
  const [notes, setNotes] = useState('');
  const [basketItems, setBasketItems] = useState<ProcurementOrderItem[]>([]);

  // Step 2: Single-Item Quick Entry Form State
  const [entryItemQuery, setEntryItemQuery] = useState('');
  const [entryDropdownOpen, setEntryDropdownOpen] = useState(false);
  const [entryHighlightIdx, setEntryHighlightIdx] = useState(0);
  const [entrySelectedItem, setEntrySelectedItem] = useState<{
    id: string;
    isProduct: boolean;
    name: string;
    code: string;
    catalogUnit: string;
    qtyPerPackage: number;
    weightPerPackage: number;
    packWeight: number;
    packageType: string;
  } | null>(null);
  const [entryQtyStr, setEntryQtyStr] = useState('');
  const [entryOrderUnit, setEntryOrderUnit] = useState<string>('کیلو');
  const [entryWeightKgStr, setEntryWeightKgStr] = useState('');
  const [entryWeightManualOverride, setEntryWeightManualOverride] = useState(false);
  const [entrySupplierId, setEntrySupplierId] = useState('');
  const [entryRowNotes, setEntryRowNotes] = useState('');
  const [editingBasketLineId, setEditingBasketLineId] = useState<string | null>(null);
  const [basketFilterQuery, setBasketFilterQuery] = useState('');

  const entryFormRef = useRef<HTMLFormElement | null>(null);
  const itemSearchInputRef = useRef<HTMLInputElement | null>(null);
  const itemComboContainerRef = useRef<HTMLDivElement | null>(null);
  const entryQtyInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!entryDropdownOpen) return;
    const handleOutside = (ev: MouseEvent) => {
      if (itemComboContainerRef.current && !itemComboContainerRef.current.contains(ev.target as Node)) {
        setEntryDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [entryDropdownOpen]);

  const focusItemSearchInput = useCallback((openDropdown = false) => {
    window.setTimeout(() => {
      try {
        itemSearchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        itemSearchInputRef.current?.focus();
        if (openDropdown) setEntryDropdownOpen(true);
      } catch {
        // Ignore focus errors on mobile browsers
      }
    }, 45);
  }, []);

  // Report (Tab 1) Filters & View Mode (Default: Active order, Pending purchase & Grouped by Supplier)
  const [reportOrderFilter, setReportOrderFilter] = useState<string>('ACTIVE');
  const [reportStatusFilter, setReportStatusFilter] = useState<'all' | 'pending' | 'purchased' | 'received'>('pending');
  const [reportSupplierFilter, setReportSupplierFilter] = useState<string>('ALL');
  const [reportSearch, setReportSearch] = useState('');
  const [reportViewMode, setReportViewMode] = useState<'table' | 'bySupplier'>('bySupplier');

  // Backlog (Tab 2) State
  const [backlogScope, setBacklogScope] = useState<'previous' | 'allPending'>('previous');
  const [selectedBacklogKeys, setSelectedBacklogKeys] = useState<Record<string, boolean>>({});

  // History (Tab 3) Search
  const [historySearch, setHistorySearch] = useState('');

  // In-App Modals (Receipt Confirmation, Delete Confirmation, Quick Edit Item Packaging)
  const [receiptModal, setReceiptModal] = useState<ReceiptModalState | null>(null);
  const [deleteTargetOrder, setDeleteTargetOrder] = useState<ProcurementOrder | null>(null);
  const [reopenTargetOrder, setReopenTargetOrder] = useState<{
    order: ProcurementOrder;
    nextExpectedDate: string;
    deadlinePassed: boolean;
  } | null>(null);
  const [quickEditItemModal, setQuickEditItemModal] = useState<{
    id: string;
    isProduct: boolean;
    name: string;
    code: string;
    catalogUnit: string;
    packageType: string;
    weightPerPackage: string;
    qtyPerPackage: string;
    packWeight: string;
  } | null>(null);

  const purchaseUnitOptions = useMemo(() => {
    const periodUnits = (db.unitsOfMeasurement || []).filter(
      u => u.periodId === activePeriodId && (isPurchaseUnitDef(u) || isPackageTypeDef(u))
    );
    const names = periodUnits.map(u => u.name).filter(Boolean);
    if (names.length > 0) return Array.from(new Set(names));
    return DEFAULT_PACKAGE_TYPES.map(p => p.name);
  }, [db.unitsOfMeasurement, activePeriodId]);

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    e.target.select();
  };

  // ==================== MASTER DATA & LOOKUPS ====================
  const activeSuppliers = useMemo(() => {
    return (db.suppliers || []).filter(s => s.periodId === activePeriodId && s.isActive !== false);
  }, [db.suppliers, activePeriodId]);

  const rawItems = useMemo(() => {
    const list = (db.items || []).filter(i => i.periodId === activePeriodId);
    const seen = new Set<string>();
    return list.filter(i => {
      const id = String(i.id || '');
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [db.items, activePeriodId]);

  const supplierMap = useMemo(() => {
    const map: Record<string, Supplier> = {};
    (db.suppliers || [])
      .filter(s => s.periodId === activePeriodId)
      .forEach(s => {
        map[s.id] = s;
      });
    return map;
  }, [db.suppliers, activePeriodId]);

  useEffect(() => {
    void loadDocNumberingConfigsCached(activePeriodId);
  }, [activePeriodId]);

  const rawItemMap = useMemo(() => {
    const map: Record<string, Item> = {};
    rawItems.forEach(i => {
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
  }, [rawItems]);

  const productMap = useMemo(() => {
    const map: Record<string, Product> = {};
    (db.products || [])
      .filter(p => p.periodId === activePeriodId)
      .forEach(p => {
        map[p.id] = p;
        if (p.accountId) {
          map[p.accountId.trim()] = p;
          map[p.accountId.trim().toLowerCase()] = p;
        }
        if (p.code) {
          map[p.code.trim()] = p;
          map[p.code.trim().toLowerCase()] = p;
        }
      });
    return map;
  }, [db.products, activePeriodId]);

  const itemCategoryMap = useMemo(() => {
    const map: Record<string, string> = {};
    (db.itemCategories || [])
      .filter(c => c.periodId === activePeriodId)
      .forEach(c => {
        if (c.id && c.name) map[c.id] = c.name;
      });
    return map;
  }, [db.itemCategories, activePeriodId]);

  // Personnel & Users list for quick picker (Requester & Receiver)
  const personnelNames = useMemo(() => {
    const names = new Set<string>();
    if (currentUserName.trim()) names.add(currentUserName.trim());
    (db.users || []).forEach((u: any) => {
      const n = String(u?.fullName || u?.name || u?.username || '').trim();
      if (n) names.add(n);
    });
    (db.personnel || [])
      .filter(p => p.periodId === activePeriodId)
      .forEach(p => {
        const full = `${p.firstName || ''} ${p.lastName || ''}`.trim() || String((p as any).name || (p as any).fullName || '').trim();
        if (full) names.add(full);
      });
    return Array.from(names);
  }, [db.users, db.personnel, activePeriodId, currentUserName]);

  // ==================== LAST PURCHASE PRICE & MULTI-SUPPLIER ENGINE ====================
  // Strictly isolated to active period's purchase invoices
  const invoiceHistoryIndex = useMemo(() => {
    const allInvoices = [...(db.purchaseInvoices || [])]
      .filter(inv => inv.periodId === activePeriodId)
      .sort((a, b) => {
        const da = normalizeJalaliSortable(a.date);
        const dbStr = normalizeJalaliSortable(b.date);
        if (dbStr !== da) return dbStr.localeCompare(da);
        return String(b.id || '').localeCompare(String(a.id || ''));
      });

    const latestByItem: Record<string, { price: number; date: string; supplierId: string }> = {};
    const latestByItemSupplier: Record<string, { price: number; date: string; supplierId: string }> = {};
    const suppliersByItem: Record<string, Set<string>> = {};

    const registerKey = (key: string, inv: { date: string; supplierId: string }, price: number) => {
      if (!key) return;
      const norm = key.trim().toLowerCase();
      if (!latestByItem[norm] && price > 0) {
        latestByItem[norm] = { price, date: inv.date, supplierId: inv.supplierId };
      }
      if (inv.supplierId) {
        const pairKey = `${norm}::${inv.supplierId}`;
        if (!latestByItemSupplier[pairKey] && price > 0) {
          latestByItemSupplier[pairKey] = { price, date: inv.date, supplierId: inv.supplierId };
        }
        if (!suppliersByItem[norm]) suppliersByItem[norm] = new Set();
        suppliersByItem[norm].add(inv.supplierId);
      }
    };

    allInvoices.forEach(inv => {
      (inv.items || []).forEach(it => {
        const price = Number(it.price) || 0;
        const rawRef = rawItemMap[it.itemId] || rawItemMap[String(it.itemId || '').trim().toLowerCase()];
        const prodRef = productMap[it.itemId] || productMap[String(it.itemId || '').trim().toLowerCase()];
        registerKey(it.itemId, inv, price);
        if (rawRef) {
          registerKey(rawRef.id, inv, price);
          if (rawRef.code) registerKey(rawRef.code, inv, price);
          if (rawRef.accountId) registerKey(rawRef.accountId, inv, price);
        }
        if (prodRef) {
          registerKey(prodRef.id, inv, price);
          if (prodRef.code) registerKey(prodRef.code, inv, price);
          if (prodRef.accountId) registerKey(prodRef.accountId, inv, price);
        }
      });
    });

    return { latestByItem, latestByItemSupplier, suppliersByItem };
  }, [db.purchaseInvoices, rawItemMap, productMap]);

  const getSuggestedSuppliersForItem = useCallback(
    (itemId: string, isProduct: boolean): Supplier[] => {
      const refObj = isProduct ? productMap[itemId] : rawItemMap[itemId];
      const keys = new Set<string>(
        [itemId, refObj?.id, refObj?.code, refObj?.accountId]
          .filter(Boolean)
          .map(k => String(k).trim().toLowerCase())
      );

      const matchedIds = new Set<string>();
      activeSuppliers.forEach(s => {
        const suppliedIds = Array.isArray(s.suppliedItemIds) ? s.suppliedItemIds : [];
        if (suppliedIds.some(sid => keys.has(String(sid).trim().toLowerCase()))) {
          matchedIds.add(s.id);
        }
      });

      keys.forEach(k => {
        const invSups = invoiceHistoryIndex.suppliersByItem[k];
        if (invSups) {
          invSups.forEach(sid => {
            if (activeSuppliers.some(s => s.id === sid)) {
              matchedIds.add(sid);
            }
          });
        }
      });

      return activeSuppliers.filter(s => matchedIds.has(s.id));
    },
    [activeSuppliers, invoiceHistoryIndex, productMap, rawItemMap]
  );

  // Strictly authorized suppliers explicitly assigned to the item in Supplier Management (suppliedItemIds)
  const getAuthorizedSuppliersForItem = useCallback(
    (itemId: string, isProduct: boolean): Supplier[] => {
      const refObj = isProduct ? productMap[itemId] : rawItemMap[itemId];
      const linkedRawItem =
        isProduct && (refObj as Product | undefined)?.linkedItemId
          ? rawItemMap[(refObj as Product).linkedItemId!]
          : undefined;
      const keys = new Set<string>(
        [
          itemId,
          refObj?.id,
          refObj?.code,
          refObj?.accountId,
          linkedRawItem?.id,
          linkedRawItem?.code,
          linkedRawItem?.accountId
        ]
          .filter(Boolean)
          .map(k => String(k).trim().toLowerCase())
      );

      return activeSuppliers.filter(s => {
        const suppliedIds = Array.isArray(s.suppliedItemIds) ? s.suppliedItemIds : [];
        return suppliedIds.some(sid => keys.has(String(sid).trim().toLowerCase()));
      });
    },
    [activeSuppliers, productMap, rawItemMap]
  );

  const getLastPurchaseInfo = useCallback(
    (itemId: string, isProduct: boolean, preferredSupplierId?: string): LastPriceInfo => {
      const refObj = isProduct ? productMap[itemId] : rawItemMap[itemId];
      const keys = [itemId, refObj?.id, refObj?.code, refObj?.accountId]
        .filter(Boolean)
        .map(k => String(k).trim().toLowerCase());

      // 1. Prefer latest invoice from the chosen supplier
      if (preferredSupplierId) {
        for (const k of keys) {
          const hit = invoiceHistoryIndex.latestByItemSupplier[`${k}::${preferredSupplierId}`];
          if (hit && hit.price > 0) {
            return {
              price: hit.price,
              source: 'invoice',
              date: hit.date,
              supplierId: hit.supplierId,
              supplierName: supplierMap[hit.supplierId]?.name
            };
          }
        }
      }

      // 2. Fallback to latest invoice across any supplier
      for (const k of keys) {
        const hit = invoiceHistoryIndex.latestByItem[k];
        if (hit && hit.price > 0) {
          return {
            price: hit.price,
            source: 'invoice',
            date: hit.date,
            supplierId: hit.supplierId,
            supplierName: supplierMap[hit.supplierId]?.name
          };
        }
      }

      // 3. Fallback to catalog price
      const catalogPrice = isProduct
        ? Number((refObj as Product)?.salePrice) || 0
        : Number((refObj as Item)?.price) || 0;
      return {
        price: catalogPrice,
        source: 'catalog'
      };
    },
    [invoiceHistoryIndex, productMap, rawItemMap, supplierMap]
  );

  // ==================== ORDERS HISTORY (NEWEST FIRST) ====================
  const ordersHistory = useMemo(() => {
    return [...(db.procurementOrders || [])]
      .filter(o => o.periodId === activePeriodId)
      .sort((a, b) => {
        const da = normalizeJalaliSortable(a.orderDate);
        const dbStr = normalizeJalaliSortable(b.orderDate);
        if (dbStr !== da) return dbStr.localeCompare(da);
        return String(b.createdAt || b.id).localeCompare(String(a.createdAt || a.id));
      });
  }, [db.procurementOrders, activePeriodId]);

  const latestOrderId = useMemo(() => {
    if (ordersHistory.length === 0) return null;
    const activeCandidates = ordersHistory.filter(o => o.isActive !== false);
    if (activeCandidates.length > 0) {
      const sortedActive = [...activeCandidates].sort((a, b) =>
        String(b.reopenedAt || b.createdAt || b.id).localeCompare(String(a.reopenedAt || a.createdAt || a.id))
      );
      return sortedActive[0].id;
    }
    return ordersHistory[0].id;
  }, [ordersHistory]);

  const orderActiveMap = useMemo(() => {
    const map: Record<string, { isActive: boolean; reason?: 'new_order' | 'deadline_passed' }> = {};
    ordersHistory.forEach(o => {
      map[o.id] = resolveOrderActiveState(o, latestOrderId, todayJalali);
    });
    return map;
  }, [ordersHistory, latestOrderId, todayJalali]);

  const activeWeeklyOrder = useMemo(() => {
    return ordersHistory.find(o => orderActiveMap[o.id]?.isActive) || null;
  }, [ordersHistory, orderActiveMap]);

  // ==================== ALL CATALOG ITEMS (تعریف و شناسنامه کالا) FOR SEARCH COMBOBOX ====================
  const allCatalogEntries = useMemo(() => {
    return [...rawItems]
      .sort((a, b) => {
        const aActive = a.isActive !== false ? 0 : 1;
        const bActive = b.isActive !== false ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        return String(a.name || '').localeCompare(String(b.name || ''), 'fa');
      })
      .map(item => ({
        id: item.id,
        isProduct: false as const,
        name: item.name,
        code: item.code || '',
        accountId: item.accountId || '',
        barcode: item.barcode || '',
        systemBarcode: item.systemBarcode || '',
        brandName: item.brandName || '',
        categoryName: (item.categoryId && itemCategoryMap[item.categoryId]) || '',
        isActive: item.isActive !== false,
        catalogUnit: item.unit || 'واحد',
        qtyPerPackage: item.qtyPerPackage || 0,
        weightPerPackage: item.weightPerPackage || 0,
        packWeight: resolveItemPackWeight(item),
        packageType: item.packageType || '',
        price: Number(item.price) || 0,
        warehouse: item.warehouse || ''
      }));
  }, [rawItems, itemCategoryMap]);

  // Keep currently selected order-entry item synced with live catalog updates
  useEffect(() => {
    if (!entrySelectedItem) return;
    const liveRef = entrySelectedItem.isProduct
      ? productMap[entrySelectedItem.id]
      : rawItemMap[entrySelectedItem.id];
    if (!liveRef) return;
    const nextName = liveRef.name;
    const nextCode = liveRef.code || '';
    const nextUnit = liveRef.unit || 'واحد';
    const nextQtyPerPkg = liveRef.qtyPerPackage && liveRef.qtyPerPackage > 0 ? liveRef.qtyPerPackage : 1;
    const nextWeightPerPkg = liveRef.weightPerPackage && liveRef.weightPerPackage > 0 ? liveRef.weightPerPackage : 1;
    const nextPackWeight = resolveItemPackWeight(liveRef);
    const nextPackageType = liveRef.packageType || '';
    if (
      entrySelectedItem.name !== nextName ||
      entrySelectedItem.code !== nextCode ||
      entrySelectedItem.catalogUnit !== nextUnit ||
      entrySelectedItem.qtyPerPackage !== nextQtyPerPkg ||
      entrySelectedItem.weightPerPackage !== nextWeightPerPkg ||
      entrySelectedItem.packWeight !== nextPackWeight ||
      entrySelectedItem.packageType !== nextPackageType
    ) {
      setEntrySelectedItem({
        ...entrySelectedItem,
        name: nextName,
        code: nextCode,
        catalogUnit: nextUnit,
        qtyPerPackage: nextQtyPerPkg,
        weightPerPackage: nextWeightPerPkg,
        packWeight: nextPackWeight,
        packageType: nextPackageType
      });
    }
  }, [entrySelectedItem, rawItemMap, productMap]);

  const { filteredComboboxItems, totalComboboxMatchCount } = useMemo(() => {
    const q = entryItemQuery.trim();
    const matched = !q
      ? allCatalogEntries
      : allCatalogEntries.filter(
          it =>
            matchPersianString(it.name, q) ||
            matchPersianString(it.code, q) ||
            matchPersianString(it.accountId, q) ||
            matchPersianString(it.barcode, q) ||
            matchPersianString(it.systemBarcode, q) ||
            matchPersianString(it.brandName, q) ||
            matchPersianString(it.categoryName, q) ||
            matchPersianString(it.warehouse, q)
        );
    return {
      filteredComboboxItems: matched.slice(0, 250),
      totalComboboxMatchCount: matched.length
    };
  }, [allCatalogEntries, entryItemQuery]);

  // Live read-only price & calculated total for current entry item
  const entryLastPriceInfo = useMemo<LastPriceInfo>(() => {
    if (!entrySelectedItem) return { price: 0, source: 'catalog' };
    return getLastPurchaseInfo(entrySelectedItem.id, entrySelectedItem.isProduct, entrySupplierId || undefined);
  }, [entrySelectedItem, entrySupplierId, getLastPurchaseInfo]);

  const entryParsedQty = useMemo(() => {
    const t = entryQtyStr.trim();
    if (!t) return 0;
    const n = parseNumber(t);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [entryQtyStr]);

  const entryParsedWeightKg = useMemo<number | undefined>(() => {
    const t = entryWeightKgStr.trim();
    if (!t) return undefined;
    const n = parseNumber(t);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }, [entryWeightKgStr]);

  const entryComputedTotal = useMemo(() => {
    if (!entrySelectedItem) return 0;
    return computeRowOrderTotal(
      entryParsedQty,
      entryParsedWeightKg,
      entryLastPriceInfo.price,
      entrySelectedItem.catalogUnit
    );
  }, [entrySelectedItem, entryParsedQty, entryParsedWeightKg, entryLastPriceInfo.price]);

  const entrySupplierOptions = useMemo(() => {
    const baseOpts: { value: string; label: string; searchText?: string }[] = [
      { value: '', label: 'بدون تامین‌کننده', searchText: 'بدون تامین کننده آزاد بازار' }
    ];
    if (entrySelectedItem) {
      const authorized = getAuthorizedSuppliersForItem(entrySelectedItem.id, entrySelectedItem.isProduct);
      authorized.forEach(s => {
        baseOpts.push({
          value: s.id,
          label: `${s.name} (تامین‌کننده مجاز)`,
          searchText: `${s.name} ${s.phone || ''}`
        });
      });
    }
    return baseOpts;
  }, [entrySelectedItem, getAuthorizedSuppliersForItem]);

  // Ensure selected supplier always remains either empty ("بدون تامین‌کننده") or an authorized supplier
  useEffect(() => {
    if (!entrySupplierId) return;
    if (!entrySupplierOptions.some(opt => opt.value === entrySupplierId)) {
      setEntrySupplierId('');
    }
  }, [entrySupplierId, entrySupplierOptions]);

  // ==================== AUTO-SAVE ORDER ENGINE ====================
  const resetEntryFields = useCallback(() => {
    setEditingBasketLineId(null);
    setEntrySelectedItem(null);
    setEntryItemQuery('');
    setEntryQtyStr('');
    setEntryOrderUnit('کیلو');
    setEntryWeightKgStr('');
    setEntryWeightManualOverride(false);
    setEntrySupplierId('');
    setEntryRowNotes('');
    setEntryDropdownOpen(false);
    setEntryHighlightIdx(0);
  }, []);

  const resetOrderForm = useCallback(() => {
    const today = getTodayJalali();
    setEditingOrderId(null);
    setCreateStep('header');
    setOrderTitle(`سفارش خرید - ${toPersianDigits(today)}`);
    setOrderDate(today);
    setExpectedDate(addDaysToJalaliSimple(today, 6));
    setRequestedBy(currentUserName);
    setNotes('');
    setBasketItems([]);
    setBasketFilterQuery('');
    resetEntryFields();
  }, [currentUserName, resetEntryFields]);

  const markSourceCarryoverLinesInOrders = useCallback(
    (
      orders: ProcurementOrder[],
      targetOrderId: string,
      carriedItems: ProcurementOrderItem[],
      nowIso: string
    ): ProcurementOrder[] => {
      const carryRefs = carriedItems.filter(it => it.carriedOverFromOrderId);
      if (carryRefs.length === 0) return orders;
      return orders.map(prevOrder => {
        if (prevOrder.id === targetOrderId || prevOrder.periodId !== activePeriodId) return prevOrder;
        const matchingRefs = carryRefs.filter(r => r.carriedOverFromOrderId === prevOrder.id);
        if (matchingRefs.length === 0) return prevOrder;
        let touched = false;
        const updatedPrevItems = (prevOrder.items || []).map((oldIt, idx) => {
          const oldLineKey = oldIt.lineId || `idx-${idx}`;
          const matched = matchingRefs.some(
            r =>
              (r.carriedOverFromLineId && r.carriedOverFromLineId === oldLineKey) ||
              (!r.carriedOverFromLineId &&
                ((r.rawMaterialId && r.rawMaterialId === oldIt.rawMaterialId) ||
                  (r.productId && r.productId === oldIt.productId)))
          );
          if (!matched) return oldIt;
          touched = true;
          return {
            ...oldIt,
            itemStatus: 'carried_over' as ProcurementItemStatus,
            isReceived: false,
            carriedOverToOrderId: targetOrderId
          };
        });
        if (!touched) return prevOrder;
        return {
          ...prevOrder,
          items: updatedPrevItems,
          status: computeOrderStatus(updatedPrevItems),
          updatedAt: nowIso
        };
      });
    },
    [activePeriodId]
  );

  const restoreSourceCarryoverLinesInOrders = useCallback(
    (
      orders: ProcurementOrder[],
      sourceTargetOrderId: string,
      revertedLines: ProcurementOrderItem[],
      nowIso: string
    ): ProcurementOrder[] => {
      const carryRefs = revertedLines.filter(it => it.carriedOverFromOrderId);
      if (carryRefs.length === 0) return orders;
      return orders.map(prevOrder => {
        if (prevOrder.id === sourceTargetOrderId || prevOrder.periodId !== activePeriodId) return prevOrder;
        const matchingRefs = carryRefs.filter(r => r.carriedOverFromOrderId === prevOrder.id);
        if (matchingRefs.length === 0) return prevOrder;
        let touched = false;
        const updatedPrevItems = (prevOrder.items || []).map((oldIt, idx) => {
          const oldLineKey = oldIt.lineId || `idx-${idx}`;
          const matched = matchingRefs.some(
            r =>
              (r.carriedOverFromLineId && r.carriedOverFromLineId === oldLineKey) ||
              (!r.carriedOverFromLineId &&
                oldIt.carriedOverToOrderId === sourceTargetOrderId &&
                ((r.rawMaterialId && r.rawMaterialId === oldIt.rawMaterialId) ||
                  (r.productId && r.productId === oldIt.productId)))
          );
          if (!matched) return oldIt;
          touched = true;
          return {
            ...oldIt,
            itemStatus: 'pending' as ProcurementItemStatus,
            isReceived: false,
            carriedOverToOrderId: undefined
          };
        });
        if (!touched) return prevOrder;
        return {
          ...prevOrder,
          items: updatedPrevItems,
          status: computeOrderStatus(updatedPrevItems),
          updatedAt: nowIso
        };
      });
    },
    [activePeriodId]
  );

  const persistOrderDraft = useCallback(
    (
      nextItems: ProcurementOrderItem[],
      headerOverrides?: {
        title?: string;
        orderDate?: string;
        expectedDate?: string;
        requestedBy?: string;
        notes?: string;
      },
      explicitOrderId?: string | null
    ): string | null => {
      const targetOrderId = explicitOrderId !== undefined ? explicitOrderId : editingOrderId;
      const effTitle = (headerOverrides?.title ?? orderTitle).trim() || `سفارش خرید - ${toPersianDigits(headerOverrides?.orderDate ?? orderDate)}`;
      const effOrderDate = headerOverrides?.orderDate ?? orderDate ?? todayJalali;
      const effExpectedDate = headerOverrides?.expectedDate ?? expectedDate ?? addDaysToJalaliSimple(effOrderDate, 6);
      const effRequestedBy = (headerOverrides?.requestedBy ?? requestedBy).trim() || currentUserName || undefined;
      const effNotes = (headerOverrides?.notes ?? notes).trim() || undefined;

      const sanitizedItems: ProcurementOrderItem[] = nextItems.map(b => {
        const status = resolveLineStatus(b);
        const isProduct = !!b.productId;
        const itemId = isProduct ? b.productId! : b.rawMaterialId!;
        const refObj = isProduct ? productMap[itemId] : rawItemMap[itemId];
        const unitCost = b.estimatedCostPerUnit || b.lastPurchasePrice || 0;
        const qtyVal = Number.isFinite(b.qtyProposed) && b.qtyProposed > 0 ? b.qtyProposed : 0;
        const weightVal =
          b.orderWeightKg !== undefined && Number.isFinite(b.orderWeightKg) && b.orderWeightKg > 0
            ? b.orderWeightKg
            : undefined;
        return {
          ...b,
          lineId: b.lineId || generateLineId(),
          qtyProposed: qtyVal,
          orderWeightKg: weightVal,
          estimatedCostPerUnit: unitCost,
          totalEstimatedCost: computeRowOrderTotal(qtyVal, weightVal, unitCost, refObj?.unit),
          itemStatus: status,
          isReceived: status === 'received'
        };
      });

      const allRowsHaveSupplier = sanitizedItems.length > 0 && sanitizedItems.every(i => Boolean(i.supplierId));
      const uniqueSupIds = Array.from(new Set(sanitizedItems.map(i => i.supplierId).filter(Boolean))) as string[];
      const orderSupplierFallback = allRowsHaveSupplier && uniqueSupIds.length === 1 ? uniqueSupIds[0] : undefined;
      const totalBill = sanitizedItems.reduce((sum, it) => sum + it.totalEstimatedCost, 0);
      const computedStatus = computeOrderStatus(sanitizedItems);
      const nowIso = new Date().toISOString();

      const existingOrder = targetOrderId
        ? (db.procurementOrders || []).find(o => o.id === targetOrderId)
        : undefined;

      if (existingOrder) {
        let updatedOrders = (db.procurementOrders || []).map(o => {
          if (o.id !== existingOrder.id) return o;
          return {
            ...o,
            title: effTitle,
            requestedBy: effRequestedBy,
            supplierId: orderSupplierFallback,
            orderDate: effOrderDate,
            expectedDeliveryDate: effExpectedDate,
            items: sanitizedItems,
            totalBill,
            status: computedStatus,
            notes: effNotes,
            updatedAt: nowIso
          };
        });
        updatedOrders = markSourceCarryoverLinesInOrders(
          updatedOrders,
          existingOrder.id,
          sanitizedItems,
          nowIso
        );
        onUpdateDb({
          ...db,
          procurementOrders: updatedOrders
        });
        return existingOrder.id;
      }

      if (activeWeeklyOrder) {
        showToast(
          'warning',
          'در حال حاضر یک سفارش خرید فعال وجود دارد؛ تا پایان مهلت یا حذف آن امکان ثبت سفارش جدید نیست.'
        );
        return activeWeeklyOrder.id;
      }

      if (sanitizedItems.length === 0) {
        return null;
      }

      // First item in a new weekly order -> auto-create order & deactivate previous active orders in this period
      const newOrderId = nextSimpleId(db.procurementOrders || [], 'po');
      const existingOrderNos = (db.procurementOrders || [])
        .filter((o) => o.periodId === activePeriodId)
        .map((o) => o.orderNo);
      const nextOrderNo = buildNextDocNumberSync('procurement_order', activePeriodId, existingOrderNos);
      void allocateNextDocNumber('procurement_order', activePeriodId, existingOrderNos);
      const nextOrder: ProcurementOrder = {
        id: newOrderId,
        orderNo: nextOrderNo,
        periodId: activePeriodId,
        title: effTitle,
        requestedBy: effRequestedBy,
        supplierId: orderSupplierFallback,
        orderDate: effOrderDate,
        expectedDeliveryDate: effExpectedDate,
        items: sanitizedItems,
        totalBill,
        status: computedStatus,
        notes: effNotes,
        isActive: true,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      const deactivatedExistingOrders = (db.procurementOrders || []).map(prevOrder => {
        if (prevOrder.periodId !== activePeriodId) return prevOrder;
        return {
          ...prevOrder,
          isActive: false,
          deactivatedAt: prevOrder.deactivatedAt || todayJalali,
          deactivationReason: prevOrder.deactivationReason || ('new_order' as const),
          updatedAt: nowIso
        };
      });

      const updatedExistingOrders = markSourceCarryoverLinesInOrders(
        deactivatedExistingOrders,
        newOrderId,
        sanitizedItems,
        nowIso
      );

      onUpdateDb({
        ...db,
        procurementOrders: [...updatedExistingOrders, nextOrder]
      });
      setEditingOrderId(newOrderId);
      setReportOrderFilter('ACTIVE');
      return newOrderId;
    },
    [
      editingOrderId,
      orderTitle,
      orderDate,
      expectedDate,
      requestedBy,
      notes,
      todayJalali,
      currentUserName,
      productMap,
      rawItemMap,
      db,
      activePeriodId,
      activeWeeklyOrder,
      markSourceCarryoverLinesInOrders,
      showToast,
      onUpdateDb
    ]
  );

  // Step 1 -> Step 2 transition
  const handleProceedToItemsStep = useCallback(
    (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (!editingOrderId && activeWeeklyOrder) {
        showToast(
          'warning',
          'در حال حاضر یک سفارش خرید فعال وجود دارد و امکان ثبت سفارش جدید نیست.'
        );
        return;
      }
      const safeTitle = orderTitle.trim() || `سفارش خرید - ${toPersianDigits(orderDate || todayJalali)}`;
      if (!orderTitle.trim()) setOrderTitle(safeTitle);
      if (editingOrderId) {
        persistOrderDraft(basketItems, { title: safeTitle });
      }
      setCreateStep('items');
      focusItemSearchInput(false);
    },
    [orderTitle, orderDate, todayJalali, editingOrderId, activeWeeklyOrder, showToast, persistOrderDraft, basketItems, focusItemSearchInput]
  );

  // Select an item from Step 2 searchable combobox
  const handleSelectComboboxItem = useCallback(
    (entry: {
      id: string;
      isProduct: boolean;
      name: string;
      code: string;
      catalogUnit: string;
      qtyPerPackage?: number;
      weightPerPackage?: number;
      packWeight?: number;
      packageType?: string;
    }) => {
      const resolvedPackWeight = entry.packWeight && entry.packWeight > 0 ? entry.packWeight : 1;
      setEntrySelectedItem({
        id: entry.id,
        isProduct: entry.isProduct,
        name: entry.name,
        code: entry.code,
        catalogUnit: entry.catalogUnit,
        qtyPerPackage: entry.qtyPerPackage && entry.qtyPerPackage > 0 ? entry.qtyPerPackage : 1,
        weightPerPackage: entry.weightPerPackage && entry.weightPerPackage > 0 ? entry.weightPerPackage : 1,
        packWeight: resolvedPackWeight,
        packageType: entry.packageType || ''
      });
      setEntryItemQuery(entry.name);
      setEntryDropdownOpen(false);
      setEntryOrderUnit(resolveDefaultOrderUnit(entry.catalogUnit, entry.packageType));
      setEntryWeightManualOverride(false);

      const currentQty = entryQtyStr.trim() ? parseNumber(entryQtyStr.trim()) : 0;
      if (Number.isFinite(currentQty) && currentQty > 0) {
        const autoKg = calculateOrderWeightKg(
          currentQty,
          resolvedPackWeight,
          entry.qtyPerPackage || 1,
          entry.catalogUnit
        );
        setEntryWeightKgStr(autoKg !== undefined ? String(autoKg) : '');
      } else {
        setEntryWeightKgStr('');
      }

      const authorizedSups = getAuthorizedSuppliersForItem(entry.id, entry.isProduct);
      const lastPriceGeneral = getLastPurchaseInfo(entry.id, entry.isProduct);
      const autoSupplierId =
        authorizedSups.length > 0
          ? lastPriceGeneral.supplierId && authorizedSups.some(s => s.id === lastPriceGeneral.supplierId)
            ? lastPriceGeneral.supplierId
            : authorizedSups[0].id
          : '';
      setEntrySupplierId(autoSupplierId);

      window.setTimeout(() => {
        entryQtyInputRef.current?.focus();
      }, 30);
    },
    [entryQtyStr, getAuthorizedSuppliersForItem, getLastPurchaseInfo]
  );

  const handleEntryQtyChange = useCallback(
    (rawVal: string) => {
      setEntryQtyStr(rawVal);
      setEntryWeightManualOverride(false);
      const trimmed = rawVal.trim();
      if (!trimmed) {
        setEntryWeightKgStr('');
        return;
      }
      const parsedQty = parseNumber(trimmed);
      if (entrySelectedItem && Number.isFinite(parsedQty) && parsedQty > 0) {
        const autoKg = calculateOrderWeightKg(
          parsedQty,
          entrySelectedItem.packWeight,
          entrySelectedItem.qtyPerPackage,
          entrySelectedItem.catalogUnit
        );
        setEntryWeightKgStr(autoKg !== undefined ? String(autoKg) : '');
      } else {
        setEntryWeightKgStr('');
      }
    },
    [entrySelectedItem]
  );

  const openQuickEditItemModal = useCallback(
    (itemId: string, isProduct: boolean) => {
      const refObj = isProduct ? productMap[itemId] : rawItemMap[itemId];
      if (!refObj) return;
      setQuickEditItemModal({
        id: refObj.id,
        isProduct,
        name: refObj.name,
        code: refObj.code || '',
        catalogUnit: refObj.unit || 'کیلویی',
        packageType: refObj.packageType || purchaseUnitOptions[0] || 'کارتن',
        weightPerPackage: String(refObj.weightPerPackage && refObj.weightPerPackage > 0 ? refObj.weightPerPackage : 1),
        qtyPerPackage: String(refObj.qtyPerPackage && refObj.qtyPerPackage > 0 ? refObj.qtyPerPackage : 1),
        packWeight: String(resolveItemPackWeight(refObj))
      });
    },
    [productMap, rawItemMap, purchaseUnitOptions]
  );

  const handleSaveQuickEditItem = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!quickEditItemModal) return;

      const nextPackageType = quickEditItemModal.packageType.trim() || purchaseUnitOptions[0] || 'کارتن';
      const parsedFactor = parseNumber(quickEditItemModal.weightPerPackage);
      const nextWeightPerPackage = Number.isFinite(parsedFactor) && parsedFactor > 0 ? parsedFactor : 1;
      const parsedQty = parseNumber(quickEditItemModal.qtyPerPackage);
      const nextQtyPerPackage = Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : 1;
      const parsedPackWeight = parseNumber(quickEditItemModal.packWeight);
      const nextPackWeight = Number.isFinite(parsedPackWeight) && parsedPackWeight > 0 ? parsedPackWeight : 1;

      const updatedItemsList = quickEditItemModal.isProduct
        ? db.items
        : db.items.map(it =>
            it.id === quickEditItemModal.id
              ? {
                  ...it,
                  packageType: nextPackageType,
                  weightPerPackage: nextWeightPerPackage,
                  qtyPerPackage: nextQtyPerPackage,
                  packWeight: nextPackWeight
                }
              : it
          );

      const updatedProductsList = quickEditItemModal.isProduct
        ? db.products.map(p =>
            p.id === quickEditItemModal.id
              ? {
                  ...p,
                  packageType: nextPackageType,
                  weightPerPackage: nextWeightPerPackage,
                  qtyPerPackage: nextQtyPerPackage,
                  packWeight: nextPackWeight
                }
              : p
          )
        : db.products;

      // Also keep inventory audit counts synchronized if a raw catalog item was updated
      const updatedStockCounts = quickEditItemModal.isProduct
        ? db.stockCounts
        : (db.stockCounts || []).map(c => {
            if (c.itemId !== quickEditItemModal.id) return c;
            const rawItem = rawItemMap[quickEditItemModal.id];
            const syncedItem = {
              unit: rawItem?.unit || quickEditItemModal.catalogUnit,
              qtyPerPackage: nextQtyPerPackage,
              weightPerPackage: nextWeightPerPackage,
              packWeight: nextPackWeight
            };
            const newQty = calculateStockCountQuantity(syncedItem, c.fullPackages || 0, c.looseQty || 0, c.countUnitMode || 'purchase');
            const newVal = Math.round(newQty * (rawItem?.price || 0) * 100) / 100;
            return {
              ...c,
              totalCalculatedQty: newQty,
              value: newVal
            };
          });

      // Update matching rows in current order basket so unit & kg stay synchronized immediately
      let basketChanged = false;
      const nextBasketItems = basketItems.map(row => {
        const matches = quickEditItemModal.isProduct
          ? row.productId === quickEditItemModal.id
          : row.rawMaterialId === quickEditItemModal.id;
        if (!matches) return row;
        basketChanged = true;
        const recalculatedKg =
          row.qtyProposed > 0
            ? calculateOrderWeightKg(
                row.qtyProposed,
                nextPackWeight,
                nextQtyPerPackage,
                quickEditItemModal.catalogUnit
              )
            : row.orderWeightKg;
        const unitCost = row.estimatedCostPerUnit || row.lastPurchasePrice || 0;
        return {
          ...row,
          orderUnit: nextPackageType,
          orderWeightKg: recalculatedKg,
          totalEstimatedCost: computeRowOrderTotal(row.qtyProposed, recalculatedKg, unitCost, quickEditItemModal.catalogUnit)
        };
      });

      let updatedOrders = db.procurementOrders || [];
      if (basketChanged) {
        setBasketItems(nextBasketItems);
        if (editingOrderId) {
          const totalBill = nextBasketItems.reduce((sum, it) => sum + it.totalEstimatedCost, 0);
          updatedOrders = updatedOrders.map(o =>
            o.id === editingOrderId
              ? {
                  ...o,
                  items: nextBasketItems,
                  totalBill,
                  status: computeOrderStatus(nextBasketItems),
                  updatedAt: new Date().toISOString()
                }
              : o
          );
        }
      }

      onUpdateDb({
        ...db,
        items: updatedItemsList,
        products: updatedProductsList,
        stockCounts: updatedStockCounts,
        procurementOrders: updatedOrders
      });

      // Immediately refresh active Step 2 selected item state & auto-recalculate order weight kg
      if (
        entrySelectedItem &&
        entrySelectedItem.id === quickEditItemModal.id &&
        entrySelectedItem.isProduct === quickEditItemModal.isProduct
      ) {
        setEntrySelectedItem({
          ...entrySelectedItem,
          packageType: nextPackageType,
          weightPerPackage: nextWeightPerPackage,
          qtyPerPackage: nextQtyPerPackage,
          packWeight: nextPackWeight
        });
        setEntryOrderUnit(nextPackageType);
        setEntryWeightManualOverride(false);
        if (entryParsedQty > 0) {
          const autoKg = calculateOrderWeightKg(
            entryParsedQty,
            nextPackWeight,
            nextQtyPerPackage,
            entrySelectedItem.catalogUnit
          );
          setEntryWeightKgStr(autoKg !== undefined ? String(autoKg) : '');
        }
      }

      const savedName = quickEditItemModal.name;
      setQuickEditItemModal(null);
      showToast('success', `اطلاعات خرید و بسته‌بندی «${savedName}» با موفقیت ذخیره و در سفارش بروزرسانی شد.`);
    },
    [
      quickEditItemModal,
      purchaseUnitOptions,
      db,
      rawItemMap,
      basketItems,
      editingOrderId,
      onUpdateDb,
      entrySelectedItem,
      entryParsedQty,
      showToast
    ]
  );

  // Step 2: Add new item OR update currently edited row & immediately auto-save
  const handleAddEntryItem = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!entrySelectedItem) {
      showToast('warning', 'لطفاً ابتدا نام کالا را از لیست جستجو انتخاب کنید.');
      focusItemSearchInput(true);
      return;
    }

    const priceInfo = entryLastPriceInfo;
    const resolvedOrderUnit = resolveDefaultOrderUnit(
      entrySelectedItem.catalogUnit,
      entrySelectedItem.packageType
    );

    if (editingBasketLineId) {
      const nextItems = basketItems.map(row => {
        if (row.lineId !== editingBasketLineId) return row;
        return {
          ...row,
          rawMaterialId: entrySelectedItem.isProduct ? undefined : entrySelectedItem.id,
          productId: entrySelectedItem.isProduct ? entrySelectedItem.id : undefined,
          supplierId: entrySupplierId || undefined,
          qtyProposed: entryParsedQty,
          orderUnit: resolvedOrderUnit,
          orderWeightKg: entryParsedWeightKg,
          estimatedCostPerUnit: priceInfo.price,
          totalEstimatedCost: entryComputedTotal,
          lastPurchasePrice: priceInfo.price,
          lastPurchasePriceSource: priceInfo.source,
          lastPurchaseDate: priceInfo.date,
          rowNotes: entryRowNotes.trim() || undefined
        };
      });
      setBasketItems(nextItems);
      persistOrderDraft(nextItems);
      const editedName = entrySelectedItem.name;
      resetEntryFields();
      showToast('success', `تغییرات «${editedName}» در جدول سفارشات ذخیره شد.`);
      itemSearchInputRef.current?.focus();
      focusItemSearchInput(false);
      return;
    }

    const newLineId = generateLineId();
    const newRow: ProcurementOrderItem = {
      lineId: newLineId,
      rawMaterialId: entrySelectedItem.isProduct ? undefined : entrySelectedItem.id,
      productId: entrySelectedItem.isProduct ? entrySelectedItem.id : undefined,
      supplierId: entrySupplierId || undefined,
      qtyProposed: entryParsedQty,
      orderUnit: resolvedOrderUnit,
      orderWeightKg: entryParsedWeightKg,
      estimatedCostPerUnit: priceInfo.price,
      totalEstimatedCost: entryComputedTotal,
      lastPurchasePrice: priceInfo.price,
      lastPurchasePriceSource: priceInfo.source,
      lastPurchaseDate: priceInfo.date,
      itemStatus: 'pending',
      isReceived: false,
      rowNotes: entryRowNotes.trim() || undefined
    };

    const nextItems = [...basketItems, newRow];
    setBasketItems(nextItems);
    persistOrderDraft(nextItems);

    const addedName = entrySelectedItem.name;
    resetEntryFields();
    showToast('success', `«${addedName}» به جدول سفارشات اضافه و به‌صورت خودکار ذخیره شد.`);
    // Synchronous focus preserves mobile virtual keyboard open state
    itemSearchInputRef.current?.focus();
    focusItemSearchInput(false);
  };

  const handleStartEditBasketRow = useCallback(
    (entry: {
      lineId: string;
      itemId: string;
      isProduct: boolean;
      name: string;
      code: string;
      unit: string;
      packageType: string;
      qtyPerPackage: number;
      weightPerPackage: number;
      packWeight?: number;
      orderUnit: string;
      orderWeightKg?: number;
      row: ProcurementOrderItem;
    }) => {
      const matchedCatalog = allCatalogEntries.find(
        c => c.id === entry.itemId && c.isProduct === entry.isProduct
      );
      const selectedObj = matchedCatalog || {
        id: entry.itemId,
        isProduct: entry.isProduct,
        name: entry.name,
        code: entry.code === '-' ? '' : entry.code,
        accountId: '',
        catalogUnit: entry.unit || 'واحد',
        qtyPerPackage: entry.qtyPerPackage || 1,
        weightPerPackage: entry.weightPerPackage || 1,
        packWeight: entry.packWeight && entry.packWeight > 0 ? entry.packWeight : 1,
        packageType: entry.packageType || entry.orderUnit || ''
      };

      const qtyVal = entry.row.qtyProposed > 0 ? entry.row.qtyProposed : 0;
      const autoWeight =
        qtyVal > 0
          ? calculateOrderWeightKg(
              qtyVal,
              selectedObj.packWeight,
              selectedObj.qtyPerPackage,
              selectedObj.catalogUnit
            )
          : undefined;
      const existingWeight =
        entry.orderWeightKg !== undefined && entry.orderWeightKg > 0 ? entry.orderWeightKg : undefined;
      const isManualWeight = Boolean(
        existingWeight !== undefined &&
          autoWeight !== undefined &&
          Math.abs(existingWeight - autoWeight) > 0.0001
      );

      setEditingBasketLineId(entry.lineId);
      setEntrySelectedItem(selectedObj);
      setEntryItemQuery(selectedObj.name);
      setEntryOrderUnit(resolveDefaultOrderUnit(selectedObj.catalogUnit, selectedObj.packageType));
      setEntryQtyStr(qtyVal > 0 ? String(qtyVal) : '');
      setEntryWeightKgStr(existingWeight !== undefined ? String(existingWeight) : '');
      setEntryWeightManualOverride(isManualWeight);
      const authorizedSups = getAuthorizedSuppliersForItem(selectedObj.id, selectedObj.isProduct);
      const validSupplierId =
        entry.row.supplierId && authorizedSups.some(s => s.id === entry.row.supplierId)
          ? entry.row.supplierId
          : '';
      setEntrySupplierId(validSupplierId);
      setEntryRowNotes(entry.row.rowNotes || '');
      setEntryDropdownOpen(false);

      window.setTimeout(() => {
        try {
          entryFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          entryQtyInputRef.current?.focus();
          entryQtyInputRef.current?.select();
        } catch {
          // Ignore focus errors
        }
      }, 40);
    },
    [allCatalogEntries, getAuthorizedSuppliersForItem]
  );

  const handleFastEnterSubmit = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleAddEntryItem();
    }
  };

  const hydrateOrderIntoEditor = useCallback(
    (order: ProcurementOrder, options?: { showNotice?: boolean; focusSearch?: boolean }) => {
      setEditingOrderId(order.id);
      setOrderTitle(order.title || `سفارش خرید - ${toPersianDigits(order.orderDate || todayJalali)}`);
      setOrderDate(order.orderDate || todayJalali);
      setExpectedDate(order.expectedDeliveryDate || addDaysToJalaliSimple(order.orderDate || todayJalali, 6));
      setRequestedBy(order.requestedBy || currentUserName);
      setNotes(order.notes || '');
      setBasketFilterQuery('');
      setBasketItems(
        (order.items || []).map(it => {
          const isProduct = !!it.productId;
          const itemId = isProduct ? it.productId! : it.rawMaterialId!;
          const refObj = isProduct ? productMap[itemId] : rawItemMap[itemId];
          const rowSupId = resolveOrderRowSupplierId(order, it);
          const unitCost = it.estimatedCostPerUnit || it.lastPurchasePrice || 0;
          return {
            ...it,
            lineId: it.lineId || generateLineId(),
            supplierId: rowSupId || undefined,
            totalEstimatedCost: computeRowOrderTotal(it.qtyProposed, it.orderWeightKg, unitCost, refObj?.unit),
            itemStatus: resolveLineStatus(it)
          };
        })
      );
      resetEntryFields();
      setCreateStep('items');
      if (options?.showNotice) {
        showToast('info', `در حال ویرایش «${order.title || order.id}» — هر تغییر به‌صورت خودکار ذخیره می‌شود.`);
      }
      if (options?.focusSearch) {
        focusItemSearchInput(false);
      }
    },
    [todayJalali, currentUserName, productMap, rawItemMap, resetEntryFields, showToast, focusItemSearchInput]
  );

  // Automatically open the active weekly order in edit mode whenever the user enters the 'create' tab
  useEffect(() => {
    if (activeTab !== 'create') return;
    if (activeWeeklyOrder && editingOrderId !== activeWeeklyOrder.id) {
      hydrateOrderIntoEditor(activeWeeklyOrder, { showNotice: false, focusSearch: false });
    }
  }, [activeTab, activeWeeklyOrder, editingOrderId, hydrateOrderIntoEditor]);

  const handleHeaderAddClick = useCallback(() => {
    if (activeWeeklyOrder) {
      if (activeTab !== 'create' || editingOrderId !== activeWeeklyOrder.id) {
        hydrateOrderIntoEditor(activeWeeklyOrder, { showNotice: true, focusSearch: true });
        setActiveTab('create');
        return;
      }
      if (createStep === 'header') {
        handleProceedToItemsStep();
        return;
      }
      focusItemSearchInput(true);
      return;
    }

    if (activeTab !== 'create') {
      resetOrderForm();
      setActiveTab('create');
      return;
    }
    if (createStep === 'header') {
      handleProceedToItemsStep();
      return;
    }
    focusItemSearchInput(true);
  }, [
    activeWeeklyOrder,
    activeTab,
    editingOrderId,
    createStep,
    hydrateOrderIntoEditor,
    resetOrderForm,
    handleProceedToItemsStep,
    focusItemSearchInput
  ]);

  // Revert a carried-over leftover item from the active/new order back to its previous order's backlog
  const handleRevertCarriedOverItem = useCallback(
    (targetOrderId: string, lineId: string) => {
      const targetOrder = (db.procurementOrders || []).find(o => o.id === targetOrderId);
      if (!targetOrder) return;

      const targetLine = (targetOrder.items || []).find((it, idx) => (it.lineId || `idx-${idx}`) === lineId);
      if (!targetLine || !targetLine.carriedOverFromOrderId) {
        showToast('warning', 'این ردیف از اقلام جامانده قبلی منتقل نشده است.');
        return;
      }

      const lineStatus = resolveLineStatus(targetLine);
      if (lineStatus !== 'pending') {
        showToast(
          'warning',
          'ابتدا وضعیت این قلم را به «در انتظار خرید» بازگردانید تا امکان برگشت آن به اقلام جامانده فراهم شود.'
        );
        return;
      }

      const nextTargetItems = (targetOrder.items || []).filter(
        (it, idx) => (it.lineId || `idx-${idx}`) !== lineId
      );
      const nowIso = new Date().toISOString();
      const nextTotalBill = nextTargetItems.reduce((sum, it) => sum + (it.totalEstimatedCost || 0), 0);

      let updatedOrders = (db.procurementOrders || []).map(o => {
        if (o.id !== targetOrder.id) return o;
        return {
          ...o,
          items: nextTargetItems,
          totalBill: nextTotalBill,
          status: computeOrderStatus(nextTargetItems),
          updatedAt: nowIso
        };
      });

      updatedOrders = restoreSourceCarryoverLinesInOrders(
        updatedOrders,
        targetOrder.id,
        [targetLine],
        nowIso
      );

      onUpdateDb({
        ...db,
        procurementOrders: updatedOrders
      });

      if (editingOrderId === targetOrder.id) {
        if (editingBasketLineId === lineId) {
          resetEntryFields();
        }
        setBasketItems(nextTargetItems);
      }

      const isProd = !!targetLine.productId;
      const refName = isProd
        ? productMap[targetLine.productId!]?.name
        : rawItemMap[targetLine.rawMaterialId!]?.name;
      showToast(
        'info',
        `قلم «${refName || 'کالا'}» از سفارش جاری حذف و به «اقلام جامانده از قبل» بازگردانده شد.`
      );
    },
    [
      db,
      editingOrderId,
      editingBasketLineId,
      onUpdateDb,
      productMap,
      rawItemMap,
      resetEntryFields,
      restoreSourceCarryoverLinesInOrders,
      showToast
    ]
  );

  // Revert carried-over leftover items from an archived source order (and remove their pending copies from next order)
  const handleRevertArchivedOrderCarryovers = useCallback(
    (sourceOrderId: string, specificSourceLineKey?: string) => {
      const allOrders = db.procurementOrders || [];
      const sourceOrder = allOrders.find(o => o.id === sourceOrderId);
      if (!sourceOrder) return;

      const candidateSourceLines = (sourceOrder.items || [])
        .map((it, idx) => ({
          item: it,
          lineKey: it.lineId || `idx-${idx}`
        }))
        .filter(
          entry =>
            resolveLineStatus(entry.item) === 'carried_over' &&
            (!specificSourceLineKey || entry.lineKey === specificSourceLineKey)
        );

      if (candidateSourceLines.length === 0) {
        showToast('info', 'هیچ قلم منتقل‌شده‌ای در این سفارش برای بازگرداندن وجود ندارد.');
        return;
      }

      const restoredSourceKeys = new Set<string>();
      const removedDestKeysByOrder: Record<string, Set<string>> = {};
      let blockedCount = 0;

      for (const src of candidateSourceLines) {
        const matchedDestEntries: Array<{ orderId: string; lineKey: string; status: ProcurementItemStatus }> = [];

        for (const otherOrder of allOrders) {
          if (otherOrder.id === sourceOrder.id || otherOrder.periodId !== activePeriodId) continue;
          if (src.item.carriedOverToOrderId && otherOrder.id !== src.item.carriedOverToOrderId) {
            // Still inspect if carriedOverFromOrderId explicitly points to sourceOrder
            const hasExplicitRef = (otherOrder.items || []).some(
              dIt => dIt.carriedOverFromOrderId === sourceOrder.id
            );
            if (!hasExplicitRef) continue;
          }

          (otherOrder.items || []).forEach((dIt, dIdx) => {
            if (dIt.carriedOverFromOrderId !== sourceOrder.id) return;
            const dKey = dIt.lineId || `idx-${dIdx}`;
            const isMatch = dIt.carriedOverFromLineId
              ? dIt.carriedOverFromLineId === src.lineKey
              : (Boolean(dIt.rawMaterialId) && dIt.rawMaterialId === src.item.rawMaterialId) ||
                (Boolean(dIt.productId) && dIt.productId === src.item.productId);
            if (isMatch) {
              matchedDestEntries.push({
                orderId: otherOrder.id,
                lineKey: dKey,
                status: resolveLineStatus(dIt)
              });
            }
          });
        }

        const hasLockedDest = matchedDestEntries.some(m => m.status !== 'pending');
        if (hasLockedDest) {
          blockedCount += 1;
          continue;
        }

        restoredSourceKeys.add(src.lineKey);
        matchedDestEntries.forEach(m => {
          if (!removedDestKeysByOrder[m.orderId]) {
            removedDestKeysByOrder[m.orderId] = new Set<string>();
          }
          removedDestKeysByOrder[m.orderId].add(m.lineKey);
        });
      }

      if (restoredSourceKeys.size === 0) {
        showToast(
          'warning',
          'اقلام منتقل‌شده این سفارش در سفارش مقصد خریداری یا تحویل شده‌اند؛ ابتدا وضعیت آن‌ها را به «در انتظار خرید» بازگردانید.'
        );
        return;
      }

      const nowIso = new Date().toISOString();
      let updatedEditingOrderItems: ProcurementOrderItem[] | null = null;
      let editingLineWasRemoved = false;

      const updatedOrders = allOrders.map(o => {
        if (o.id === sourceOrder.id) {
          const nextItems = (o.items || []).map((it, idx) => {
            const k = it.lineId || `idx-${idx}`;
            if (!restoredSourceKeys.has(k)) return it;
            return {
              ...it,
              itemStatus: 'pending' as ProcurementItemStatus,
              isReceived: false,
              carriedOverToOrderId: undefined
            };
          });
          if (editingOrderId === o.id) {
            updatedEditingOrderItems = nextItems;
          }
          return {
            ...o,
            items: nextItems,
            status: computeOrderStatus(nextItems),
            updatedAt: nowIso
          };
        }

        const destRemovals = removedDestKeysByOrder[o.id];
        if (destRemovals && destRemovals.size > 0) {
          const nextItems = (o.items || []).filter((it, idx) => {
            const k = it.lineId || `idx-${idx}`;
            const shouldRemove = destRemovals.has(k);
            if (shouldRemove && editingOrderId === o.id && editingBasketLineId === k) {
              editingLineWasRemoved = true;
            }
            return !shouldRemove;
          });
          const nextTotalBill = nextItems.reduce((sum, it) => sum + (it.totalEstimatedCost || 0), 0);
          if (editingOrderId === o.id) {
            updatedEditingOrderItems = nextItems;
          }
          return {
            ...o,
            items: nextItems,
            totalBill: nextTotalBill,
            status: computeOrderStatus(nextItems),
            updatedAt: nowIso
          };
        }

        return o;
      });

      onUpdateDb({
        ...db,
        procurementOrders: updatedOrders
      });

      if (updatedEditingOrderItems !== null) {
        if (editingLineWasRemoved) {
          resetEntryFields();
        }
        setBasketItems(updatedEditingOrderItems);
      }

      const restoredCountStr = toPersianDigits(restoredSourceKeys.size);
      if (blockedCount > 0) {
        showToast(
          'success',
          `${restoredCountStr} قلم منتقل‌شده به جدول «اقلام جامانده از قبل» بازگردانده شد (${toPersianDigits(blockedCount)} قلم به‌دلیل خریداری یا تحویل‌شدن در سفارش مقصد بدون تغییر ماند).`
        );
      } else {
        showToast(
          'success',
          `${restoredCountStr} قلم منتقل‌شده از سفارش «${sourceOrder.title || sourceOrder.id}» به جدول «اقلام جامانده از قبل» بازگردانده شد.`
        );
      }
    },
    [
      db,
      activePeriodId,
      editingOrderId,
      editingBasketLineId,
      onUpdateDb,
      resetEntryFields,
      showToast
    ]
  );

  const removeBasketRow = (lineId: string) => {
    const targetRow = basketItems.find(x => x.lineId === lineId);
    if (targetRow?.carriedOverFromOrderId && editingOrderId) {
      handleRevertCarriedOverItem(editingOrderId, lineId);
      return;
    }
    if (editingBasketLineId === lineId) {
      resetEntryFields();
    }
    const nextItems = basketItems.filter(x => x.lineId !== lineId);
    setBasketItems(nextItems);
    if (editingOrderId) {
      persistOrderDraft(nextItems);
    }
  };

  // Enriched order rows for Step 3 table/cards (ordered newest-added first)
  const enrichedBasketRows = useMemo(() => {
    return [...basketItems].reverse().map(row => {
      const isProduct = !!row.productId;
      const itemId = isProduct ? row.productId! : row.rawMaterialId!;
      const refObj = isProduct ? productMap[itemId] : rawItemMap[itemId];
      const unit = refObj?.unit || 'واحد';
      const orderUnit =
        (refObj?.packageType || '').trim() || row.orderUnit || resolveDefaultOrderUnit(unit, refObj?.packageType);
      const suggestedSuppliers = getSuggestedSuppliersForItem(itemId, isProduct);
      const otherSuppliers = activeSuppliers.filter(s => !suggestedSuppliers.some(ms => ms.id === s.id));
      const liveLastPrice = getLastPurchaseInfo(itemId, isProduct, row.supplierId);

      return {
        row,
        lineId: row.lineId || itemId,
        isProduct,
        itemId,
        name: refObj?.name || 'کالای نامشخص',
        code: refObj?.code || '-',
        unit,
        isCountable: isCountableUnit(unit),
        packageType: refObj?.packageType || '',
        qtyPerPackage: refObj?.qtyPerPackage || 1,
        weightPerPackage: refObj?.weightPerPackage || 1,
        packWeight: resolveItemPackWeight(refObj),
        orderUnit,
        orderWeightKg: row.orderWeightKg,
        suggestedSuppliers,
        otherSuppliers,
        liveLastPrice,
        status: resolveLineStatus(row)
      };
    });
  }, [basketItems, productMap, rawItemMap, getSuggestedSuppliersForItem, activeSuppliers, getLastPurchaseInfo]);

  const filteredBasketRows = useMemo(() => {
    const q = basketFilterQuery.trim();
    if (!q) return enrichedBasketRows;
    return enrichedBasketRows.filter(r => {
      const supName = r.row.supplierId ? supplierMap[r.row.supplierId]?.name || '' : 'بدون تامین‌کننده';
      return (
        matchPersianString(r.name, q) ||
        matchPersianString(r.code, q) ||
        matchPersianString(supName, q) ||
        matchPersianString(r.row.rowNotes || '', q)
      );
    });
  }, [enrichedBasketRows, basketFilterQuery, supplierMap]);

  const activeEditingOrder = useMemo(
    () => (editingOrderId ? (db.procurementOrders || []).find(o => o.id === editingOrderId) || null : null),
    [db.procurementOrders, editingOrderId]
  );

  const draftTotals = useMemo(() => {
    const totalBill = enrichedBasketRows.reduce((acc, r) => acc + (r.row.totalEstimatedCost || 0), 0);
    const totalWeightKg =
      Math.round(
        enrichedBasketRows.reduce((acc, r) => acc + (!r.isCountable ? (r.orderWeightKg || 0) : 0), 0) * 100
      ) / 100;
    const distinctSuppliers = new Set(enrichedBasketRows.map(r => r.row.supplierId).filter(Boolean)).size;
    return {
      rowCount: enrichedBasketRows.length,
      totalBill,
      totalWeightKg,
      distinctSuppliers
    };
  }, [enrichedBasketRows]);

  // Load existing order into editor for full Edit (blocked if inactive)
  const handleStartEditOrder = (order: ProcurementOrder) => {
    const activeState = orderActiveMap[order.id] || resolveOrderActiveState(order, latestOrderId, todayJalali);
    if (!activeState.isActive) {
      showToast('warning', 'این سفارش خرید غیرفعال (قفل) شده و امکان ویرایش آن وجود ندارد.');
      return;
    }

    hydrateOrderIntoEditor(order, { showNotice: true, focusSearch: true });
    setActiveTab('create');
  };

  // Delete Order (via in-app confirmation modal) — also restores any carried-over lines back to backlog
  const confirmDeleteOrder = () => {
    if (!deleteTargetOrder) return;
    const nowIso = new Date().toISOString();
    const remainingOrders = (db.procurementOrders || []).filter(o => o.id !== deleteTargetOrder.id);
    const restoredOrders = restoreSourceCarryoverLinesInOrders(
      remainingOrders,
      deleteTargetOrder.id,
      deleteTargetOrder.items || [],
      nowIso
    );
    onUpdateDb({
      ...db,
      procurementOrders: restoredOrders
    });
    if (editingOrderId === deleteTargetOrder.id) {
      resetOrderForm();
    }
    if (reportOrderFilter === deleteTargetOrder.id) {
      setReportOrderFilter('ACTIVE');
    }
    showToast('info', `سفارش «${deleteTargetOrder.title || deleteTargetOrder.id}» حذف شد.`);
    setDeleteTargetOrder(null);
  };

  // Admin-only: Revert a read-only archived order back to active/editable state
  const handleOpenReopenOrderModal = (order: ProcurementOrder) => {
    if (!isAdmin) {
      showToast('warning', 'امکان برگشت سفارش از حالت فقط‌خواندنی فقط برای مدیر ارشد فعال است.');
      return;
    }
    const deadlinePassed = Boolean(
      order.expectedDeliveryDate &&
        normalizeJalaliSortable(todayJalali) > normalizeJalaliSortable(order.expectedDeliveryDate)
    );
    const defaultNextDate =
      deadlinePassed || !order.expectedDeliveryDate
        ? addDaysToJalaliSimple(todayJalali, 6)
        : order.expectedDeliveryDate;
    setReopenTargetOrder({
      order,
      nextExpectedDate: defaultNextDate,
      deadlinePassed
    });
  };

  const confirmReopenOrder = () => {
    if (!reopenTargetOrder) return;
    if (!isAdmin) {
      showToast('warning', 'امکان برگشت سفارش از حالت فقط‌خواندنی فقط برای مدیر ارشد فعال است.');
      setReopenTargetOrder(null);
      return;
    }
    const { order, nextExpectedDate } = reopenTargetOrder;
    const cleanedDate = toEnglishDigits(nextExpectedDate || '').trim();
    if (!cleanedDate || normalizeJalaliSortable(todayJalali) > normalizeJalaliSortable(cleanedDate)) {
      showToast('warning', 'تاریخ مهلت تحویل جدید باید امروز یا پس از امروز باشد تا سفارش از حالت فقط‌خواندنی خارج شود.');
      return;
    }

    const nowIso = new Date().toISOString();
    const actorName =
      currentUserName ||
      effectiveCurrentUser?.fullName ||
      effectiveCurrentUser?.name ||
      effectiveCurrentUser?.username ||
      'مدیر ارشد';

    const updatedOrders = (db.procurementOrders || []).map(o => {
      if (o.periodId !== activePeriodId) return o;
      if (o.id === order.id) {
        return {
          ...o,
          isActive: true,
          deactivatedAt: undefined,
          deactivationReason: undefined,
          expectedDeliveryDate: cleanedDate,
          reopenedAt: nowIso,
          reopenedBy: actorName,
          updatedAt: nowIso
        };
      }
      if (o.isActive !== false) {
        return {
          ...o,
          isActive: false,
          deactivatedAt: o.deactivatedAt || todayJalali,
          deactivationReason: o.deactivationReason || ('new_order' as const),
          updatedAt: nowIso
        };
      }
      return o;
    });

    onUpdateDb({
      ...db,
      procurementOrders: updatedOrders
    });

    if (editingOrderId && editingOrderId !== order.id) {
      setEditingOrderId(null);
    }
    setReportOrderFilter('ACTIVE');
    showToast(
      'success',
      `سفارش «${order.title || order.id}» از حالت فقط‌خواندنی خارج شد و اکنون به‌عنوان سفارش فعال قابل ویرایش است.`
    );
    setReopenTargetOrder(null);
  };

  // ==================== FLATTENED REPORT & BACKLOG ENGINE ====================
  const allOrderedItemsReport: EnrichedReportRow[] = useMemo(() => {
    const reportList: EnrichedReportRow[] = [];

    ordersHistory.forEach(order => {
      const isFromPreviousOrder = !!latestOrderId && order.id !== latestOrderId;
      const activeState = orderActiveMap[order.id] || resolveOrderActiveState(order, latestOrderId, todayJalali);

      (order.items || []).forEach((it, idx) => {
        const isProduct = !!it.productId;
        const itemId = isProduct ? it.productId! : it.rawMaterialId!;
        const refObj = isProduct ? productMap[itemId] : rawItemMap[itemId];
        const rowSupId = resolveOrderRowSupplierId(order, it);
        const sup = rowSupId ? supplierMap[rowSupId] : undefined;
        const unit = refObj?.unit || 'واحد';
        const qtyPerPackage = refObj?.qtyPerPackage || 0;
        const weightPerPackage = refObj?.weightPerPackage || 0;
        const packWeight = resolveItemPackWeight(refObj);
        const packageType = refObj?.packageType || '';
        const fallbackPriceInfo = getLastPurchaseInfo(itemId, isProduct, rowSupId || undefined);
        const unitCost = it.estimatedCostPerUnit || it.lastPurchasePrice || fallbackPriceInfo.price || 0;
        const rowWeightKg =
          it.orderWeightKg !== undefined && Number.isFinite(it.orderWeightKg) && it.orderWeightKg > 0
            ? it.orderWeightKg
            : undefined;
        const rowTotalCost = computeRowOrderTotal(it.qtyProposed, rowWeightKg, unitCost, unit);

        reportList.push({
          orderId: order.id,
          orderTitle: order.title || `سفارش ${order.orderDate}`,
          orderDate: order.orderDate,
          expectedDeliveryDate: order.expectedDeliveryDate,
          requestedBy: order.requestedBy || '-',
          orderStatus: order.status,
          isFromPreviousOrder,
          isOrderActive: activeState.isActive,
          orderInactiveReason: activeState.reason,
          itemIndex: idx,
          lineId: it.lineId || `idx-${idx}`,
          itemId,
          isProduct,
          name: refObj?.name || 'کالای نامشخص',
          code: refObj?.code || '-',
          unit,
          orderUnit: it.orderUnit || resolveDefaultOrderUnit(unit, packageType),
          orderWeightKg: rowWeightKg,
          qtyProposed: Number.isFinite(it.qtyProposed) && it.qtyProposed > 0 ? it.qtyProposed : 0,
          estimatedCostPerUnit: unitCost,
          totalEstimatedCost: rowTotalCost,
          lastPurchasePrice: it.lastPurchasePrice ?? fallbackPriceInfo.price,
          lastPurchasePriceSource: it.lastPurchasePriceSource || fallbackPriceInfo.source,
          lastPurchaseDate: it.lastPurchaseDate || fallbackPriceInfo.date,
          supplierId: rowSupId,
          supplierName: sup?.name || 'بدون تامین‌کننده',
          supplierPhone: sup?.phone || 'ثبت نشده',
          supplierAddress: sup?.address || 'ثبت نشده',
          supplierBank: sup?.bankAccounts?.[0]
            ? `${sup.bankAccounts[0].bankName} - ${sup.bankAccounts[0].cardNo || sup.bankAccounts[0].accountNo}`
            : undefined,
          itemStatus: resolveLineStatus(it),
          purchasedAt: it.purchasedAt,
          receivedQty: it.receivedQty,
          receivedBy: it.receivedBy,
          receivedAt: it.receivedAt,
          receiptNotes: it.receiptNotes,
          carriedOverFromTitle: it.carriedOverFromTitle,
          carriedOverToOrderId: it.carriedOverToOrderId,
          qtyPerPackage,
          weightPerPackage,
          packWeight,
          packageType,
          estimatedWeightKg: rowWeightKg || 0,
          rawLine: it
        });
      });
    });

    return reportList;
  }, [ordersHistory, latestOrderId, orderActiveMap, todayJalali, productMap, rawItemMap, supplierMap, getLastPurchaseInfo]);

  // Active (non-carried-over) items for main Buyer Report & KPIs
  const activeReportRows = useMemo(() => {
    return allOrderedItemsReport.filter(r => r.itemStatus !== 'carried_over');
  }, [allOrderedItemsReport]);

  // Unpurchased backlog rows: pending items from inactive/previous orders (deadline passed or superseded)
  const previousBacklogRows = useMemo(() => {
    return allOrderedItemsReport.filter(r => r.itemStatus === 'pending' && !r.isOrderActive);
  }, [allOrderedItemsReport]);

  const allPendingRows = useMemo(() => {
    return allOrderedItemsReport.filter(r => r.itemStatus === 'pending');
  }, [allOrderedItemsReport]);

  // Purchased items from inactive orders that still await staff delivery confirmation
  const inactivePurchasedAwaitingReceipt = useMemo(() => {
    return activeReportRows.filter(r => !r.isOrderActive && r.itemStatus === 'purchased');
  }, [activeReportRows]);

  const displayedBacklogRows = backlogScope === 'previous' ? previousBacklogRows : allPendingRows;

  // Scope rows for Buyer Workbench based on reportOrderFilter
  const scopedReportRows = useMemo(() => {
    if (reportOrderFilter === 'ALL') return activeReportRows;
    if (reportOrderFilter === 'ACTIVE') {
      // Show active weekly order rows + already-purchased items from closed orders awaiting staff receipt confirmation
      return activeReportRows.filter(r => r.isOrderActive || r.itemStatus === 'purchased');
    }
    return activeReportRows.filter(r => r.orderId === reportOrderFilter);
  }, [activeReportRows, reportOrderFilter]);

  // Report KPI stats
  const reportStats = useMemo(() => {
    const scoped = scopedReportRows;

    const totalLines = scoped.length;
    const pendingLines = scoped.filter(r => r.itemStatus === 'pending').length;
    const purchasedLines = scoped.filter(r => r.itemStatus === 'purchased').length;
    const receivedLines = scoped.filter(r => r.itemStatus === 'received').length;
    const totalOrderedCost = scoped.reduce((sum, r) => sum + r.totalEstimatedCost, 0);
    const pendingCost = scoped.filter(r => r.itemStatus === 'pending').reduce((sum, r) => sum + r.totalEstimatedCost, 0);
    const activePendingCount = activeReportRows.filter(r => r.isOrderActive && r.itemStatus === 'pending').length;

    return {
      totalLines,
      pendingLines,
      purchasedLines,
      receivedLines,
      totalOrderedCost,
      pendingCost,
      previousBacklogCount: previousBacklogRows.length,
      allPendingCount: allPendingRows.length,
      activePendingCount
    };
  }, [scopedReportRows, activeReportRows, previousBacklogRows.length, allPendingRows.length]);

  // Filtered report rows
  const filteredReportRows = useMemo(() => {
    return scopedReportRows.filter(row => {
      if (reportStatusFilter !== 'all' && row.itemStatus !== reportStatusFilter) return false;
      if (reportSupplierFilter !== 'ALL') {
        if (reportSupplierFilter === 'OPEN' && row.supplierId) return false;
        if (reportSupplierFilter !== 'OPEN' && row.supplierId !== reportSupplierFilter) return false;
      }
      if (!reportSearch.trim()) return true;
      return (
        matchPersianString(row.name, reportSearch) ||
        matchPersianString(row.code, reportSearch) ||
        matchPersianString(row.supplierName, reportSearch) ||
        matchPersianString(row.orderTitle, reportSearch) ||
        matchPersianString(row.receivedBy || '', reportSearch)
      );
    });
  }, [scopedReportRows, reportStatusFilter, reportSupplierFilter, reportSearch]);

  // Grouped by Supplier view for Buyer
  const groupedReportBySupplier = useMemo(() => {
    const groups: Record<
      string,
      {
        supplierKey: string;
        supplierName: string;
        supplierPhone: string;
        supplierAddress: string;
        supplierBank?: string;
        rows: EnrichedReportRow[];
        totalCost: number;
        totalWeightKg: number;
        pendingCount: number;
      }
    > = {};

    filteredReportRows.forEach(row => {
      const key = row.supplierId || 'OPEN';
      if (!groups[key]) {
        groups[key] = {
          supplierKey: key,
          supplierName: row.supplierName,
          supplierPhone: row.supplierPhone,
          supplierAddress: row.supplierAddress,
          supplierBank: row.supplierBank,
          rows: [],
          totalCost: 0,
          totalWeightKg: 0,
          pendingCount: 0
        };
      }
      groups[key].rows.push(row);
      groups[key].totalCost += row.totalEstimatedCost;
      groups[key].totalWeightKg = Math.round((groups[key].totalWeightKg + row.estimatedWeightKg) * 100) / 100;
      if (row.itemStatus === 'pending') groups[key].pendingCount += 1;
    });

    return Object.values(groups).sort((a, b) => b.pendingCount - a.pendingCount || b.totalCost - a.totalCost);
  }, [filteredReportRows]);

  // ==================== 3-STAGE STATUS TRANSITIONS ====================
  const handleMarkItemPurchased = (orderId: string, itemIdx: number) => {
    const targetOrder = ordersHistory.find(o => o.id === orderId);
    const activeState = targetOrder
      ? orderActiveMap[orderId] || resolveOrderActiveState(targetOrder, latestOrderId, todayJalali)
      : { isActive: false };

    if (!activeState.isActive) {
      showToast('warning', 'این درخواست هفتگی غیرفعال شده است. برای خرید اقلام جامانده آن، ابتدا آن‌ها را به سفارش جدید منتقل کنید.');
      return;
    }

    const updatedOrders = (db.procurementOrders || []).map(o => {
      if (o.id !== orderId) return o;
      const updatedItems = o.items.map((it, idx) => {
        if (idx !== itemIdx) return it;
        return {
          ...it,
          itemStatus: 'purchased' as ProcurementItemStatus,
          isReceived: false,
          purchasedAt: todayJalali,
          purchasedBy: currentUserName || undefined
        };
      });
      return {
        ...o,
        items: updatedItems,
        status: computeOrderStatus(updatedItems),
        updatedAt: new Date().toISOString()
      };
    });

    onUpdateDb({ ...db, procurementOrders: updatedOrders });
    showToast('info', 'وضعیت قلم به «خریداری شده» تغییر یافت و آماده تایید دریافت پرسنل است.');
  };

  const handleRevertItemToPending = (orderId: string, itemIdx: number) => {
    const targetOrder = ordersHistory.find(o => o.id === orderId);
    const activeState = targetOrder
      ? orderActiveMap[orderId] || resolveOrderActiveState(targetOrder, latestOrderId, todayJalali)
      : { isActive: false };

    if (!activeState.isActive) {
      showToast('warning', 'این سفارش غیرفعال است و بازگشت وضعیت به در انتظار خرید مجاز نیست.');
      return;
    }

    const updatedOrders = (db.procurementOrders || []).map(o => {
      if (o.id !== orderId) return o;
      const updatedItems = o.items.map((it, idx) => {
        if (idx !== itemIdx) return it;
        return {
          ...it,
          itemStatus: 'pending' as ProcurementItemStatus,
          isReceived: false,
          purchasedAt: undefined,
          receivedQty: undefined,
          receivedBy: undefined,
          receivedAt: undefined,
          receiptNotes: undefined
        };
      });
      return {
        ...o,
        items: updatedItems,
        status: computeOrderStatus(updatedItems),
        updatedAt: new Date().toISOString()
      };
    });

    onUpdateDb({ ...db, procurementOrders: updatedOrders });
    showToast('info', 'وضعیت قلم به «در انتظار خرید» بازگردانده شد.');
  };

  const openReceiptConfirmationModal = (row: EnrichedReportRow) => {
    // Allow receipt verification for active orders OR already-purchased items from inactive orders
    if (!row.isOrderActive && row.itemStatus !== 'purchased') {
      showToast('warning', 'این سفارش غیرفعال است و تنها اقلام «خریداری شده» آن امکان تایید دریافت دارند.');
      return;
    }

    const useKgAsTarget = row.qtyProposed <= 0 && Boolean(row.orderWeightKg && row.orderWeightKg > 0);
    const targetQty = useKgAsTarget ? (row.orderWeightKg || 0) : row.qtyProposed;
    const targetUnit = useKgAsTarget ? 'کیلو' : row.orderUnit;
    const orderQtyParts: string[] = [];
    if (row.qtyProposed > 0) orderQtyParts.push(`${toPersianDigits(row.qtyProposed)} ${row.orderUnit}`);
    if (row.orderWeightKg && row.orderWeightKg > 0) orderQtyParts.push(`${toPersianDigits(row.orderWeightKg)} کیلو`);

    const periodProds = (db.products || []).filter(p => p.periodId === activePeriodId);
    const periodCats = (db.productCategories || []).filter(c => c.periodId === activePeriodId);
    const linkedResale = findLinkedResaleProductsForOrderRow(periodProds, periodCats, row.rawLine);
    const linkedSummaries = linkedResale.map(p => ({
      id: p.id,
      name: p.name,
      salePrice: p.salePrice || 0,
      latestConsumerPrice: getLatestConsumerPrice(p),
      activePrices: getActiveConsumerPriceBatches(p).map(b => b.price),
    }));
    const prefillConsumerPrice =
      row.rawLine.receivedConsumerPrice ??
      linkedSummaries.find(s => s.latestConsumerPrice && s.latestConsumerPrice > 0)?.latestConsumerPrice;

    setReceiptModal({
      orderId: row.orderId,
      itemIndex: row.itemIndex,
      itemName: row.name,
      unit: targetUnit,
      qtyProposed: targetQty,
      orderQtyLabel: orderQtyParts.length > 0 ? orderQtyParts.join(' · ') : 'ثبت نشده',
      supplierName: row.supplierName,
      packagingSummary: formatCatalogPackagingSummary(row.packageType, row.qtyPerPackage, row.packWeight, row.unit),
      receivedQty: String(row.receivedQty ?? (targetQty > 0 ? targetQty : '')),
      receivedBy: row.receivedBy || currentUserName || '',
      receivedAt: row.receivedAt || todayJalali,
      receiptNotes: row.receiptNotes || '',
      alreadyReceived: row.itemStatus === 'received',
      isOrderActive: row.isOrderActive,
      linkedResaleProducts: linkedSummaries,
      consumerPriceStr: prefillConsumerPrice && prefillConsumerPrice > 0 ? formatWithCommas(prefillConsumerPrice) : '',
      deactivatePreviousConsumerPrices: false,
    });
  };

  const handleConfirmReceiptSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!receiptModal) return;
    const actualQty = parseNumber(receiptModal.receivedQty);
    if (actualQty <= 0) {
      showToast('warning', 'مقدار واقعی تحویل باید بزرگ‌تر از صفر باشد.');
      return;
    }
    if (!receiptModal.receivedBy.trim()) {
      showToast('warning', 'لطفاً نام تحویل‌گیرنده را وارد یا انتخاب کنید.');
      return;
    }

    const hasLinkedResale = receiptModal.linkedResaleProducts.length > 0;
    const enteredConsumerPrice = hasLinkedResale ? Math.round(parseNumber(receiptModal.consumerPriceStr)) : 0;
    if (hasLinkedResale && enteredConsumerPrice <= 0) {
      showToast('warning', 'برای کالای بازرگانی متصل به محصول فروش، ثبت یا تایید قیمت مصرف‌کننده الزامی است.');
      return;
    }

    const prevConsumerPrice = hasLinkedResale
      ? receiptModal.linkedResaleProducts.find(lp => lp.latestConsumerPrice && lp.latestConsumerPrice > 0)?.latestConsumerPrice
      : undefined;
    const consumerPriceChanged = Boolean(
      hasLinkedResale &&
      prevConsumerPrice !== undefined &&
      prevConsumerPrice > 0 &&
      prevConsumerPrice !== enteredConsumerPrice
    );

    const receiptDateStr = receiptModal.receivedAt || todayJalali;
    const receiverName = receiptModal.receivedBy.trim();
    let capturedLineId: string | undefined;

    const updatedOrders = (db.procurementOrders || []).map(o => {
      if (o.id !== receiptModal.orderId) return o;
      const updatedItems = o.items.map((it, idx) => {
        if (idx !== receiptModal.itemIndex) return it;
        capturedLineId = it.lineId;
        return {
          ...it,
          itemStatus: 'received' as ProcurementItemStatus,
          isReceived: true,
          purchasedAt: it.purchasedAt || receiptDateStr,
          receivedQty: actualQty,
          receivedBy: receiverName,
          receivedAt: receiptDateStr,
          receiptNotes: receiptModal.receiptNotes.trim() || undefined,
          ...(hasLinkedResale
            ? {
                receivedConsumerPrice: enteredConsumerPrice,
                previousConsumerPrice: prevConsumerPrice,
                consumerPriceChanged,
              }
            : {}),
        };
      });
      return {
        ...o,
        items: updatedItems,
        status: computeOrderStatus(updatedItems),
        updatedAt: new Date().toISOString()
      };
    });

    // Update linked resale products' consumerPrice & consumerPriceBatches WITHOUT modifying salePrice
    let updatedProducts = db.products;
    if (hasLinkedResale && enteredConsumerPrice > 0) {
      const linkedIds = new Set(receiptModal.linkedResaleProducts.map(lp => lp.id));
      updatedProducts = (db.products || []).map(p => {
        if (!linkedIds.has(p.id)) return p;
        const existingBatches: ProductConsumerPriceBatch[] = Array.isArray(p.consumerPriceBatches)
          ? p.consumerPriceBatches
          : (p.consumerPrice && p.consumerPrice > 0
              ? [{
                  id: `cpb_legacy_${p.id}`,
                  price: p.consumerPrice,
                  recordedAt: receiptDateStr,
                  isActive: true,
                  notes: 'قیمت مصرف‌کننده قبلی',
                }]
              : []);

        const baseBatches = receiptModal.deactivatePreviousConsumerPrices
          ? existingBatches.map(b => ({ ...b, isActive: false }))
          : existingBatches;

        const matchingActiveIdx = baseBatches.findIndex(
          b => b.isActive && Math.round(Number(b.price)) === enteredConsumerPrice
        );

        let nextBatches: ProductConsumerPriceBatch[];
        if (matchingActiveIdx >= 0) {
          nextBatches = baseBatches.map((b, i) =>
            i === matchingActiveIdx
              ? {
                  ...b,
                  recordedAt: receiptDateStr,
                  recordedBy: receiverName,
                  orderId: receiptModal.orderId,
                  orderLineId: capturedLineId,
                  notes: receiptModal.receiptNotes.trim() || b.notes || 'تایید قیمت هنگام تحویل کالا',
                }
              : b
          );
        } else {
          nextBatches = [
            ...baseBatches,
            {
              id: `cpb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              price: enteredConsumerPrice,
              recordedAt: receiptDateStr,
              recordedBy: receiverName,
              orderId: receiptModal.orderId,
              orderLineId: capturedLineId,
              isActive: true,
              notes: receiptModal.receiptNotes.trim() || 'ثبت هنگام تایید تحویل کالا',
            },
          ];
        }

        return {
          ...p,
          consumerPrice: enteredConsumerPrice,
          consumerPriceBatches: nextBatches,
        };
      });
    }

    onUpdateDb({ ...db, procurementOrders: updatedOrders, products: updatedProducts });
    showToast(
      'success',
      hasLinkedResale
        ? `دریافت «${receiptModal.itemName}» ثبت و قیمت مصرف‌کننده ${toPersianDigits(formatWithCommas(enteredConsumerPrice))} ریال ${consumerPriceChanged ? '(پارت جدید)' : '(تایید شد)'} ذخیره گردید.`
        : `دریافت «${receiptModal.itemName}» به مقدار ${toPersianDigits(actualQty)} ${receiptModal.unit} توسط ${receiverName} ثبت شد.`
    );
    setReceiptModal(null);
  };

  // ==================== CARRY OVER BACKLOG ITEMS TO ACTIVE OR NEW WEEKLY ORDER ====================
  const handleTransferBacklogToNewOrder = (rowsToTransfer: EnrichedReportRow[]) => {
    if (rowsToTransfer.length === 0) {
      showToast('warning', 'هیچ قلمی برای انتقال انتخاب نشده است.');
      return;
    }

    const filteredRows = activeWeeklyOrder
      ? rowsToTransfer.filter(r => r.orderId !== activeWeeklyOrder.id)
      : rowsToTransfer;

    if (filteredRows.length === 0) {
      showToast('info', 'اقلام انتخاب‌شده هم‌اکنون در سفارش خرید فعال جاری قرار دارند.');
      return;
    }

    const newLines: ProcurementOrderItem[] = filteredRows.map(r => {
      const latestPrice = getLastPurchaseInfo(r.itemId, r.isProduct, r.supplierId || undefined);
      const unitCost = latestPrice.price > 0 ? latestPrice.price : r.estimatedCostPerUnit;
      return {
        lineId: generateLineId(),
        rawMaterialId: r.isProduct ? undefined : r.itemId,
        productId: r.isProduct ? r.itemId : undefined,
        supplierId: r.supplierId || undefined,
        qtyProposed: r.qtyProposed,
        orderUnit: r.orderUnit || r.unit,
        orderWeightKg: r.orderWeightKg,
        estimatedCostPerUnit: unitCost,
        totalEstimatedCost: computeRowOrderTotal(r.qtyProposed, r.orderWeightKg, unitCost, r.unit),
        lastPurchasePrice: latestPrice.price,
        lastPurchasePriceSource: latestPrice.source,
        lastPurchaseDate: latestPrice.date,
        itemStatus: 'pending',
        isReceived: false,
        carriedOverFromOrderId: r.orderId,
        carriedOverFromLineId: r.lineId,
        carriedOverFromTitle: `${r.orderTitle} (${toPersianDigits(r.orderDate)})`,
        rowNotes: r.rawLine.rowNotes
      };
    });

    if (activeWeeklyOrder) {
      const existingActiveItems = (activeWeeklyOrder.items || []).map(it => ({
        ...it,
        lineId: it.lineId || generateLineId()
      }));
      const existingOriginKeys = new Set(
        existingActiveItems
          .filter(x => x.carriedOverFromOrderId && x.carriedOverFromLineId)
          .map(x => `${x.carriedOverFromOrderId}::${x.carriedOverFromLineId}`)
      );
      const deduped = newLines.filter(
        nl => !existingOriginKeys.has(`${nl.carriedOverFromOrderId}::${nl.carriedOverFromLineId}`)
      );
      if (deduped.length === 0) {
        showToast('info', 'این اقلام قبلاً به سفارش خرید فعال منتقل شده‌اند.');
        return;
      }
      const mergedItems = [...existingActiveItems, ...deduped];
      const activeTitle = activeWeeklyOrder.title || `سفارش خرید - ${toPersianDigits(activeWeeklyOrder.orderDate || todayJalali)}`;
      const activeDate = activeWeeklyOrder.orderDate || todayJalali;
      const activeExpected = activeWeeklyOrder.expectedDeliveryDate || addDaysToJalaliSimple(activeDate, 6);
      const activeRequester = activeWeeklyOrder.requestedBy || currentUserName;
      const activeNotes = activeWeeklyOrder.notes || '';

      setEditingOrderId(activeWeeklyOrder.id);
      setOrderTitle(activeTitle);
      setOrderDate(activeDate);
      setExpectedDate(activeExpected);
      setRequestedBy(activeRequester);
      setNotes(activeNotes);
      setBasketItems(mergedItems);
      persistOrderDraft(
        mergedItems,
        {
          title: activeTitle,
          orderDate: activeDate,
          expectedDate: activeExpected,
          requestedBy: activeRequester,
          notes: activeNotes
        },
        activeWeeklyOrder.id
      );
      setSelectedBacklogKeys({});
      setCreateStep('items');
      setActiveTab('create');
      showToast(
        'success',
        `${toPersianDigits(deduped.length)} قلم جامانده به سفارش خرید فعال اضافه و ذخیره شد.`
      );
      focusItemSearchInput(false);
      return;
    }

    const defaultTitle = `سفارش خرید - ${toPersianDigits(todayJalali)}`;
    const defaultExpected = addDaysToJalaliSimple(todayJalali, 6);
    const defaultNotes = 'شامل اقلام منتقل‌شده از لیست‌های سفارش قبلی';

    const baseItems = editingOrderId ? [] : basketItems;
    const existingOriginKeys = new Set(
      baseItems
        .filter(x => x.carriedOverFromOrderId && x.carriedOverFromLineId)
        .map(x => `${x.carriedOverFromOrderId}::${x.carriedOverFromLineId}`)
    );
    const deduped = newLines.filter(
      nl => !existingOriginKeys.has(`${nl.carriedOverFromOrderId}::${nl.carriedOverFromLineId}`)
    );
    const mergedItems = [...baseItems, ...deduped];

    setOrderTitle(defaultTitle);
    setOrderDate(todayJalali);
    setExpectedDate(defaultExpected);
    setRequestedBy(currentUserName);
    setNotes(defaultNotes);
    setBasketItems(mergedItems);
    persistOrderDraft(
      mergedItems,
      {
        title: defaultTitle,
        orderDate: todayJalali,
        expectedDate: defaultExpected,
        requestedBy: currentUserName,
        notes: defaultNotes
      },
      null
    );
    setSelectedBacklogKeys({});
    setCreateStep('items');
    setActiveTab('create');
    showToast(
      'success',
      `${toPersianDigits(deduped.length)} قلم جامانده به سفارش خرید جدید منتقل و به‌صورت خودکار ذخیره شد.`
    );
    focusItemSearchInput(false);
  };

  // ==================== EXPORTS & OFFICIAL PRINT SHEETS ====================
  const exportOrdersReportCSV = (onlyUnpurchased: boolean) => {
    const listToExport = onlyUnpurchased
      ? filteredReportRows.filter(x => x.itemStatus === 'pending')
      : filteredReportRows;

    if (listToExport.length === 0) {
      showToast('warning', 'ردیفی برای خروجی اکسل با فیلتر فعلی وجود ندارد.');
      return;
    }

    const headers = [
      'عنوان درخواست',
      'تاریخ سفارش',
      'کد کالا',
      'نوع کالا',
      'نام کالا',
      'تامین‌کننده ردیف',
      'تلفن تامین‌کننده',
      'مقدار سفارش',
      'واحد سفارش',
      'کیلو سفارش',
      'واحد کالا',
      'بسته‌بندی',
      'فی آخرین قیمت (ریال)',
      'مبلغ سفارش (ریال)',
      'توضیحات',
      'وضعیت',
      'مقدار واقعی تحویل',
      'نام تحویل‌گیرنده',
      'تاریخ تحویل'
    ];

    const statusLabelMap: Record<ProcurementItemStatus, string> = {
      pending: 'در انتظار خرید',
      purchased: 'خریداری شده (در انتظار تحویل)',
      received: 'تایید دریافت پرسنل',
      carried_over: 'منتقل‌شده به سفارش جدید'
    };

    const rows = listToExport.map(x => [
      x.orderTitle,
      x.orderDate,
      x.code,
      x.isProduct ? 'محصول آماده' : 'ماده اولیه',
      x.name,
      x.supplierName,
      x.supplierPhone,
      x.qtyProposed > 0 ? String(x.qtyProposed) : '',
      x.orderUnit,
      x.orderWeightKg && x.orderWeightKg > 0 ? String(x.orderWeightKg) : '',
      x.unit,
      formatCatalogPackagingSummary(x.packageType, x.qtyPerPackage, x.packWeight, x.unit),
      String(x.estimatedCostPerUnit),
      String(x.totalEstimatedCost),
      x.rawLine.rowNotes || '',
      statusLabelMap[x.itemStatus],
      x.receivedQty !== undefined ? String(x.receivedQty) : '',
      x.receivedBy || '',
      x.receivedAt || ''
    ]);

    downloadCSV(
      onlyUnpurchased ? 'Gatan_Unpurchased_Procurement_Items' : 'Gatan_Weekly_Procurement_Report',
      headers,
      rows
    );
  };

  const printOrderProposalSheet = (order: ProcurementOrder) => {
    let computedOrderTotal = 0;
    let computedOrderWeight = 0;

    const rowsHtml = (order.items || [])
      .map((it, idx) => {
        const isProduct = !!it.productId;
        const itemId = isProduct ? it.productId! : it.rawMaterialId!;
        const refObj = isProduct ? productMap[itemId] : rawItemMap[itemId];
        const supId = resolveOrderRowSupplierId(order, it);
        const sup = supId ? supplierMap[supId] : undefined;
        const unit = refObj?.unit || 'واحد';
        const pkgSummary = formatCatalogPackagingSummary(refObj?.packageType, refObj?.qtyPerPackage, resolveItemPackWeight(refObj), unit);
        const status = resolveLineStatus(it);
        const statusText =
          status === 'received'
            ? `تحویل: ${toPersianDigits(it.receivedQty ?? (it.qtyProposed > 0 ? it.qtyProposed : it.orderWeightKg || 0))} (${it.receivedBy || '-'})`
            : status === 'purchased'
            ? 'خریداری شده'
            : status === 'carried_over'
            ? 'منتقل به سفارش بعدی'
            : 'در انتظار خرید';

        const displayUnit = it.orderUnit || resolveDefaultOrderUnit(unit, refObj?.packageType);
        const qtyDisplay = it.qtyProposed > 0 ? `${toPersianDigits(it.qtyProposed)} ${displayUnit}` : '—';
        const kgVal = it.orderWeightKg && it.orderWeightKg > 0 ? it.orderWeightKg : undefined;
        const kgDisplay = kgVal ? `${toPersianDigits(kgVal)} کیلو` : '—';
        const unitCost = it.estimatedCostPerUnit || it.lastPurchasePrice || 0;
        const rowTotal = computeRowOrderTotal(it.qtyProposed, kgVal, unitCost, unit);
        computedOrderTotal += rowTotal;
        if (kgVal) computedOrderWeight = Math.round((computedOrderWeight + kgVal) * 100) / 100;

        return `
          <tr>
            <td style="padding: 8px; border: 1px solid #cbd5e1; text-align: center;">${toPersianDigits(idx + 1)}</td>
            <td style="padding: 8px; border: 1px solid #cbd5e1;">
              <strong>${refObj?.name || 'کالای نامشخص'}</strong>
              <div style="font-size: 9.5px; color: #475569; margin-top: 2px;">کد: ${refObj?.code || '-'} · واحد کالا: ${unit}${pkgSummary ? ` · ${pkgSummary}` : ''}</div>
              ${it.rowNotes ? `<div style="font-size: 9.5px; color: #334155; margin-top: 2px;">توضیح: ${it.rowNotes}</div>` : ''}
            </td>
            <td style="padding: 8px; border: 1px solid #cbd5e1;">
              <strong>${sup?.name || 'بدون تامین‌کننده'}</strong>
              ${sup?.phone ? `<div style="font-size: 9.5px; color: #475569;">${toPersianDigits(sup.phone)}</div>` : ''}
            </td>
            <td style="padding: 8px; border: 1px solid #cbd5e1; text-align: center; font-weight: bold;">${qtyDisplay}</td>
            <td style="padding: 8px; border: 1px solid #cbd5e1; text-align: center; font-weight: bold;">${kgDisplay}</td>
            <td style="padding: 8px; border: 1px solid #cbd5e1; text-align: left; font-family: monospace;">${toPersianDigits(formatWithCommas(unitCost))}</td>
            <td style="padding: 8px; border: 1px solid #cbd5e1; text-align: left; font-family: monospace; font-weight: bold;">${toPersianDigits(formatWithCommas(rowTotal))}</td>
            <td style="padding: 8px; border: 1px solid #cbd5e1; text-align: center; font-size: 10px;">${statusText}</td>
          </tr>
        `;
      })
      .join('');

    const bodyHtml = `
      <div style="font-family: 'Vazirmatn', Tahoma, sans-serif; direction: rtl; text-align: right; padding: 20px; background: #ffffff; color: #0f172a; max-width: 960px; margin: auto;">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 18px;">
          <div>
            <h1 style="margin: 0; font-size: 18px; font-weight: 800;">برگه درخواست سفارش هفتگی کالا</h1>
            <p style="margin: 4px 0 0 0; font-size: 11px; color: #475569;">${order.title || 'سفارش تدارکات کارگاه'} · تنظیم‌کننده: ${order.requestedBy || '-'}</p>
          </div>
          <div style="text-align: left; font-size: 11px; line-height: 1.7; color: #334155;">
            <div>شماره سند: <strong>${order.id.slice(-8)}</strong></div>
            <div>تاریخ درخواست: <strong>${toPersianDigits(order.orderDate)}</strong></div>
            <div>مهلت تحویل: <strong>${toPersianDigits(order.expectedDeliveryDate)}</strong></div>
          </div>
        </div>

        <table style="width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 18px;">
          <thead>
            <tr style="background: #f1f5f9;">
              <th style="padding: 8px; border: 1px solid #cbd5e1; width: 4%;">#</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1; width: 24%;">شرح کالا</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1; width: 17%;">تامین‌کننده</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1; width: 11%;">مقدار و واحد</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1; width: 10%;">کیلو سفارش</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1; width: 11%;">فی آخرین قیمت</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1; width: 12%;">مبلغ سفارش</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1; width: 11%;">وضعیت / تحویل</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
            <tr style="background: #f8fafc; font-weight: bold;">
              <td colspan="4" style="padding: 10px; border: 1px solid #cbd5e1; text-align: left;">جمع کل سفارش:</td>
              <td style="padding: 10px; border: 1px solid #cbd5e1; text-align: center; font-family: monospace;">${computedOrderWeight > 0 ? `${toPersianDigits(computedOrderWeight)} کیلو` : '—'}</td>
              <td style="padding: 10px; border: 1px solid #cbd5e1;"></td>
              <td colspan="2" style="padding: 10px; border: 1px solid #cbd5e1; text-align: left; font-family: monospace;">${toPersianDigits(formatWithCommas(computedOrderTotal))} ریال</td>
            </tr>
          </tbody>
        </table>

        ${order.notes ? `<div style="padding: 10px 12px; border: 1px solid #cbd5e1; background: #f8fafc; font-size: 11px; margin-bottom: 24px;"><strong>توضیحات:</strong> ${order.notes}</div>` : ''}

        <table style="width: 100%; border-collapse: collapse; margin-top: 32px; font-size: 11px;">
          <tr>
            <td style="width: 33%; text-align: center;">درخواست‌کننده (${order.requestedBy || 'پرسنل'})<br/><br/><br/>امضا: ....................</td>
            <td style="width: 33%; text-align: center;">مسئول خرید و تدارکات<br/><br/><br/>امضا: ....................</td>
            <td style="width: 33%; text-align: center;">تایید تحویل‌گیرنده انبار<br/><br/><br/>امضا: ....................</td>
          </tr>
        </table>
      </div>
    `;

    printElement(`سفارش_کالا_${order.id.slice(-6)}`, bodyHtml);
  };

  const printComprehensiveReport = () => {
    if (filteredReportRows.length === 0) {
      showToast('warning', 'گزارش فعلی خالی است و موردی برای چاپ وجود ندارد.');
      return;
    }

    const statusTextMap: Record<ProcurementItemStatus, string> = {
      pending: 'در انتظار خرید',
      purchased: 'خریداری شده',
      received: 'تایید دریافت',
      carried_over: 'منتقل‌شده'
    };

    const bodyHtml = `
      <div style="font-family: 'Vazirmatn', Tahoma, sans-serif; direction: rtl; text-align: right; padding: 20px; background: #ffffff; color: #0f172a; max-width: 1020px; margin: auto;">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px;">
          <div>
            <h1 style="margin: 0; font-size: 18px; font-weight: 800;">گزارش اجرایی مسئول خرید و وضعیت تحویل اقلام</h1>
            <p style="margin: 4px 0 0 0; font-size: 11px; color: #475569;">تعداد ردیف‌های گزارش: ${toPersianDigits(filteredReportRows.length)} قلم · اقلام جامانده از لیست‌های قبلی: ${toPersianDigits(previousBacklogRows.length)} قلم</p>
          </div>
          <div style="text-align: left; font-size: 11px; color: #334155;">
            <div>تاریخ چاپ: <strong>${toPersianDigits(todayJalali)}</strong></div>
            <div>مجموع برآورد: <strong>${toPersianDigits(formatWithCommas(filteredReportRows.reduce((s, r) => s + r.totalEstimatedCost, 0)))} ریال</strong></div>
          </div>
        </div>

        <table style="width: 100%; border-collapse: collapse; font-size: 10.5px;">
          <thead>
            <tr style="background: #f1f5f9;">
              <th style="padding: 8px; border: 1px solid #cbd5e1;">درخواست / تاریخ</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1;">نام کالا</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1;">تامین‌کننده و تماس</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1;">مقدار و واحد</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1;">کیلو سفارش</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1;">فی / مبلغ سفارش</th>
              <th style="padding: 8px; border: 1px solid #cbd5e1;">وضعیت و تایید تحویل</th>
            </tr>
          </thead>
          <tbody>
            ${filteredReportRows
              .map(row => {
                const pkgSummary = formatCatalogPackagingSummary(row.packageType, row.qtyPerPackage, row.packWeight, row.unit);
                return `
              <tr>
                <td style="padding: 7px; border: 1px solid #cbd5e1;">
                  <strong>${row.orderTitle}</strong>
                  <div style="font-size: 9.5px; color: #475569;">${toPersianDigits(row.orderDate)}</div>
                </td>
                <td style="padding: 7px; border: 1px solid #cbd5e1;">
                  <strong>${row.name}</strong>
                  <div style="font-size: 9.5px; color: #475569;">کد: ${row.code} · واحد کالا: ${row.unit}${pkgSummary ? ` · ${pkgSummary}` : ''}</div>
                  ${row.rawLine.rowNotes ? `<div style="font-size: 9.5px; color: #334155; margin-top: 2px;">توضیح: ${row.rawLine.rowNotes}</div>` : ''}
                </td>
                <td style="padding: 7px; border: 1px solid #cbd5e1;">
                  <strong>${row.supplierName}</strong>
                  ${row.supplierPhone !== 'ثبت نشده' ? `<div style="font-size: 9.5px; color: #475569;">${toPersianDigits(row.supplierPhone)}</div>` : ''}
                </td>
                <td style="padding: 7px; border: 1px solid #cbd5e1; text-align: center; font-weight: bold;">
                  ${row.qtyProposed > 0 ? `${toPersianDigits(row.qtyProposed)} ${row.orderUnit}` : '—'}
                </td>
                <td style="padding: 7px; border: 1px solid #cbd5e1; text-align: center; font-weight: bold;">
                  ${row.orderWeightKg && row.orderWeightKg > 0 ? `${toPersianDigits(row.orderWeightKg)} کیلو` : '—'}
                </td>
                <td style="padding: 7px; border: 1px solid #cbd5e1; text-align: left; font-family: monospace;">
                  <div>${toPersianDigits(formatWithCommas(row.estimatedCostPerUnit))}</div>
                  <div style="font-weight: bold; color: #047857;">کل: ${toPersianDigits(formatWithCommas(row.totalEstimatedCost))}</div>
                </td>
                <td style="padding: 7px; border: 1px solid #cbd5e1; text-align: center;">
                  <strong>${statusTextMap[row.itemStatus]}</strong>
                  ${
                    row.itemStatus === 'received'
                      ? `<div style="font-size: 9.5px; color: #166534;">تحویل: ${toPersianDigits(row.receivedQty ?? (row.qtyProposed > 0 ? row.qtyProposed : row.orderWeightKg || 0))} · ${row.receivedBy || '-'} (${toPersianDigits(row.receivedAt || '')})</div>`
                      : ''
                  }
                </td>
              </tr>
            `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    printElement('گزارش_مسئول_خرید_گاتان', bodyHtml);
  };

  // Filtered History Orders
  const searchedHistory = useMemo(() => {
    if (!historySearch.trim()) return ordersHistory;
    return ordersHistory.filter(o => {
      const titleMatch = matchPersianString(o.title || '', historySearch);
      const idMatch = matchPersianString(o.id, historySearch);
      const notesMatch = matchPersianString(o.notes || '', historySearch);
      const reqMatch = matchPersianString(o.requestedBy || '', historySearch);
      const itemMatch = (o.items || []).some(it => {
        const ref = it.productId ? productMap[it.productId] : rawItemMap[it.rawMaterialId || ''];
        const sup = supplierMap[it.supplierId || o.supplierId || ''];
        return (
          matchPersianString(ref?.name || '', historySearch) ||
          matchPersianString(sup?.name || '', historySearch)
        );
      });
      return titleMatch || idMatch || notesMatch || reqMatch || itemMatch;
    });
  }, [ordersHistory, historySearch, productMap, rawItemMap, supplierMap]);

  // Selected backlog items count
  const selectedBacklogList = useMemo(() => {
    return displayedBacklogRows.filter(r => selectedBacklogKeys[`${r.orderId}::${r.lineId}`]);
  }, [displayedBacklogRows, selectedBacklogKeys]);

  const allDisplayedBacklogSelected =
    displayedBacklogRows.length > 0 && selectedBacklogList.length === displayedBacklogRows.length;

  const toggleAllBacklog = () => {
    if (allDisplayedBacklogSelected) {
      setSelectedBacklogKeys({});
    } else {
      const next: Record<string, boolean> = {};
      displayedBacklogRows.forEach(r => {
        next[`${r.orderId}::${r.lineId}`] = true;
      });
      setSelectedBacklogKeys(next);
    }
  };

  const handleDownloadProcurementTemplate = () => {
    downloadTemplateExcel(
      ['نام کالا', 'نام تامین‌کننده', 'تعداد سفارش', 'واحد', 'توضیحات'],
      [
        { 'نام کالا': 'آرد قنادی', 'نام تامین‌کننده': 'آسیاب گاتان', 'تعداد سفارش': 5, 'واحد': 'کیسه', 'توضیحات': 'تحویل صبح' },
        { 'نام کالا': 'شکر سفید', 'نام تامین‌کننده': 'بازرگانی نمونه', 'تعداد سفارش': 2, 'واحد': 'کیسه', 'توضیحات': '' },
      ],
      'سفارش خرید',
      'نمونه_سفارش_خرید_تدارکات'
    );
  };

  const handleImportProcurementExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rows = await readSpreadsheetRows(file);
      if (rows.length === 0) {
        setToast({ type: 'warning', message: 'فایل اکسل خالی است یا سطر معتبری یافت نشد.' });
        return;
      }
      const addedLines: ProcurementOrderItem[] = [];
      for (const row of rows) {
        const rawItemName = String(pickRowField(row, ['نام کالا', 'کالا', 'محصول', 'item', 'name']) || '').trim();
        if (!rawItemName) continue;
        const matchedRaw = rawItems.find(
          it =>
            matchPersianString(it.name, rawItemName) ||
            it.code === rawItemName ||
            (it.accountId && it.accountId === rawItemName) ||
            (it.barcode && it.barcode === rawItemName) ||
            (it.systemBarcode && it.systemBarcode === rawItemName)
        );
        if (!matchedRaw) continue;
        const rawSupName = String(pickRowField(row, ['نام تامین‌کننده', 'تامین‌کننده', 'فروشنده', 'supplier']) || '').trim();
        const matchedSup = rawSupName ? activeSuppliers.find(s => matchPersianString(s.name, rawSupName)) : undefined;
        const qty = parseNumber(String(pickRowField(row, ['تعداد سفارش', 'تعداد', 'مقدار', 'qty']) || '1')) || 1;
        const note = String(pickRowField(row, ['توضیحات', 'یادداشت', 'note']) || '').trim();
        const targetId = matchedRaw.id;
        const priceInfo = getLastPurchaseInfo(targetId, false, matchedSup?.id);
        addedLines.push({
          lineId: generateLineId(),
          rawMaterialId: targetId,
          productId: undefined,
          supplierId: matchedSup?.id || priceInfo.supplierId || undefined,
          qtyProposed: qty,
          estimatedCostPerUnit: priceInfo.price,
          totalEstimatedCost: computeRowOrderTotal(qty, undefined, priceInfo.price, matchedRaw.unit),
          lastPurchasePrice: priceInfo.price,
          lastPurchasePriceSource: priceInfo.source,
          lastPurchaseDate: priceInfo.date,
          itemStatus: 'pending',
          isReceived: false,
          rowNotes: note || undefined,
        });
      }
      if (addedLines.length === 0) {
        setToast({ type: 'warning', message: 'هیچ ردیف کالای منطبق با تعریف و شناسنامه کالا در فایل یافت نشد.' });
        return;
      }
      if (activeWeeklyOrder && editingOrderId !== activeWeeklyOrder.id) {
        const merged = [...(activeWeeklyOrder.items || []), ...addedLines];
        setEditingOrderId(activeWeeklyOrder.id);
        setOrderTitle(activeWeeklyOrder.title || `سفارش خرید - ${toPersianDigits(activeWeeklyOrder.orderDate || todayJalali)}`);
        setOrderDate(activeWeeklyOrder.orderDate || todayJalali);
        setExpectedDate(activeWeeklyOrder.expectedDeliveryDate || addDaysToJalaliSimple(activeWeeklyOrder.orderDate || todayJalali, 6));
        setRequestedBy(activeWeeklyOrder.requestedBy || currentUserName);
        setNotes(activeWeeklyOrder.notes || '');
        setBasketItems(merged);
        persistOrderDraft(merged, undefined, activeWeeklyOrder.id);
      } else {
        const merged = [...basketItems, ...addedLines];
        setBasketItems(merged);
        persistOrderDraft(merged);
      }
      setCreateStep('items');
      setActiveTab('create');
      setToast({ type: 'success', message: `${toPersianDigits(addedLines.length)} قلم از فایل اکسل به سفارش خرید اضافه و ذخیره شد.` });
    } catch {
      setToast({ type: 'warning', message: 'خطا در خواندن فایل اکسل تدارکات.' });
    }
  };

  // ==================== RENDER ====================
  return (
    <div
      className="space-y-6 animate-fadeIn pb-12 text-right font-sans"
      dir="rtl"
    >
      {/* UNIFIED MODULE HEADER + PRIMARY TABS */}
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <ModuleHeader
          icon={<ShoppingCart className="h-5 w-5" />}
          title="سفارشات هفتگی کالا و کارتابل تدارکات"
          subtitle="ثبت درخواست چندردیفه پرسنل با انتخاب تامین‌کننده هر کالا، پیگیری جاماندگان و تایید تحویل واقعی"
          periodName={db.periods.find(p => p.id === activePeriodId)?.name}
          recordCount={ordersHistory.length}
          recordLabel="سفارش"
          actions={
            <div className="flex items-center gap-2 flex-wrap">
              {previousBacklogRows.length > 0 && activeTab !== 'backlog' && (
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<AlertTriangle className="h-3.5 w-3.5 text-amber-400" />}
                  onClick={() => setActiveTab('backlog')}
                >
                  {toPersianDigits(previousBacklogRows.length)} قلم جامانده
                </ErpButton>
              )}
              <ErpButton variant="secondary" size="sm" onClick={() => setShowCopyModal(true)}>
                {ERP_BUTTON_LABELS.copyFromPeriod}
              </ErpButton>
              <ErpButton
                variant="primary"
                size="sm"
                icon={activeWeeklyOrder && activeTab !== 'create' ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                onClick={handleHeaderAddClick}
              >
                {activeWeeklyOrder
                  ? activeTab === 'create'
                    ? 'افزودن کالا به سفارش'
                    : 'ویرایش سفارش فعال'
                  : ERP_BUTTON_LABELS.add}
              </ErpButton>
            </div>
          }
        />

        <ModulePrimaryTabs
          activeId={activeTab}
          onChange={(id) => {
            if (id === 'report') {
              setReportOrderFilter('ACTIVE');
              setReportStatusFilter('pending');
            } else if (id === 'create') {
              if (activeWeeklyOrder) {
                hydrateOrderIntoEditor(activeWeeklyOrder, { showNotice: false, focusSearch: false });
              } else {
                resetOrderForm();
              }
            }
            setActiveTab(id as typeof activeTab);
          }}
          tabs={[
            { id: 'report', label: 'کارتابل مسئول خرید و تحویل', icon: <ClipboardCheck className="h-4 w-4" />, count: reportStats.activePendingCount },
            { id: 'backlog', label: 'اقلام جامانده از قبل', icon: <ArrowRightLeft className="h-4 w-4" />, count: previousBacklogRows.length },
            { id: 'history', label: 'آرشیو سفارش‌ها', icon: <FileText className="h-4 w-4" />, count: ordersHistory.length },
            { id: 'create', label: 'ثبت سفارش خرید', icon: <Plus className="h-4 w-4" />, count: (activeWeeklyOrder ? activeWeeklyOrder.items.length : basketItems.length) || undefined },
          ]}
        />
      </div>

      {/* Main Content Card */}
      <div className="bg-slate-900 border border-slate-800 text-slate-100 rounded-2xl sm:rounded-3xl shadow-xl p-3.5 sm:p-6 space-y-5 font-sans text-right" dir="rtl">
        {/* INLINE TOAST NOTIFICATION */}
        {toast && (
          <div
            className={`flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl border text-xs font-bold ${
              toast.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                : toast.type === 'warning'
                ? 'bg-amber-50 dark:bg-amber-500/10 border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-300'
                : 'bg-sky-50 dark:bg-sky-500/10 border-sky-200 dark:border-sky-500/30 text-sky-800 dark:text-sky-300'
            }`}
          >
            <div className="flex items-center gap-2">
              {toast.type === 'success' ? (
                <CheckCircle className="h-4 w-4 shrink-0" />
              ) : toast.type === 'warning' ? (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              ) : (
                <Info className="h-4 w-4 shrink-0" />
              )}
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              aria-label="بستن پیام"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {activeTab !== 'create' && (
          <KpiStrip
            items={[
              { label: 'کل اقلام کارتابل فعال', value: toPersianDigits(reportStats.totalLines), sublabel: `${toPersianDigits(ordersHistory.length)} درخواست ثبت‌شده`, tone: 'default' },
              { label: 'در انتظار خرید', value: toPersianDigits(reportStats.pendingLines), sublabel: `${toPersianDigits(previousBacklogRows.length)} قلم جامانده قبلی`, tone: 'warning' },
              { label: 'خریداری‌شده (در مسیر تحویل)', value: toPersianDigits(reportStats.purchasedLines), sublabel: 'منتظر تایید دریافت', tone: 'info' },
              { label: 'تایید دریافت‌شده', value: toPersianDigits(reportStats.receivedLines), sublabel: 'تحویل کامل به انبار', tone: 'success' },
            ]}
          />
        )}

      {/* ==================== TAB 1: CREATE / EDIT MULTI-ITEM WEEKLY ORDER ==================== */}
      {activeTab === 'create' && (
        <div className="space-y-6">
          {/* STEP 1: ORDER HEADER METADATA (HIDDEN AFTER CLICKING "افزودن") */}
          {createStep === 'header' && (
            <form
              onSubmit={handleProceedToItemsStep}
              className="space-y-6"
            >
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight">
                    ۱. مشخصات سربرگ سفارش خرید
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    مشخصات کلی سفارش خرید را تنظیم کنید تا وارد صفحه ثبت و ویرایش ردیف‌های کالا شوید.
                  </p>
                </div>
                {editingOrderId && (
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    سند شماره {toPersianDigits(editingOrderId.slice(-6))}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label htmlFor="order-title-inp" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    عنوان درخواست / هفته *
                  </label>
                  <input
                    id="order-title-inp"
                    type="text"
                    required
                    value={orderTitle}
                    onChange={e => setOrderTitle(e.target.value)}
                    placeholder="مثال: سفارش هفته اول خرداد"
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-rose-500 focus-visible:ring-2 focus-visible:ring-rose-500/25 transition-colors"
                  />
                </div>

                <div>
                  <ShamsiDatePicker
                    id="order-date-picker"
                    label="تاریخ ثبت درخواست"
                    value={orderDate}
                    onChange={setOrderDate}
                  />
                </div>

                <div>
                  <ShamsiDatePicker
                    id="expected-delivery-picker"
                    label="مهلت تامین تا تاریخ"
                    value={expectedDate}
                    onChange={setExpectedDate}
                  />
                </div>

                <div>
                  <label htmlFor="order-requester-inp" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    درخواست‌کننده (پرسنل / سرپرست)
                  </label>
                  <input
                    id="order-requester-inp"
                    type="text"
                    list="procurement-personnel-list"
                    value={requestedBy}
                    onChange={e => setRequestedBy(e.target.value)}
                    placeholder="نام پرسنل درخواست‌کننده..."
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-rose-500 focus-visible:ring-2 focus-visible:ring-rose-500/25 transition-colors"
                  />
                  <datalist id="procurement-personnel-list">
                    {personnelNames.map(name => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </div>

                <div className="sm:col-span-2 lg:col-span-4">
                  <label htmlFor="sec-order-notes" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    توضیحات کلی سفارش (اختیاری)
                  </label>
                  <input
                    id="sec-order-notes"
                    type="text"
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="مثال: تحویل اقلام لبنی صبح سه‌شنبه باشد..."
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-rose-500 focus-visible:ring-2 focus-visible:ring-rose-500/25 transition-colors"
                  />
                </div>
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 pt-4 border-t border-slate-200 dark:border-slate-800">
                {editingOrderId && (
                  <button
                    type="button"
                    onClick={() => {
                      setCreateStep('items');
                      focusItemSearchInput(false);
                    }}
                    className="min-h-[44px] px-5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors"
                  >
                    بازگشت به جدول کالاها
                  </button>
                )}
                <button
                  type="submit"
                  className="w-full sm:w-auto min-h-[44px] px-7 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap transition-colors"
                >
                  <Plus className="h-4 w-4 shrink-0" />
                  <span>{editingOrderId ? 'ذخیره سربرگ و ادامه' : 'افزودن'}</span>
                </button>
              </div>
            </form>
          )}

          {/* STEP 2 + ORDER LEDGER (SHOWN AFTER CLICKING "افزودن" IN STEP 1 OR IN EDIT MODE) */}
          {createStep === 'items' && (
            <>
              {/* Clean Editorial Document Header Bar */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <h3 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight truncate max-w-full">
                      {orderTitle}
                    </h3>
                    {editingOrderId && (
                      <span className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 font-semibold whitespace-nowrap">
                        ذخیره خودکار · #{toPersianDigits(editingOrderId.slice(-6))}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums">ثبت {toPersianDigits(orderDate)}</span>
                    <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">مهلت {toPersianDigits(expectedDate)}</span>
                    {requestedBy.trim() && (
                      <>
                        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                        <span className="text-slate-700 dark:text-slate-300">{requestedBy}</span>
                      </>
                    )}
                    {notes.trim() && (
                      <>
                        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                        <span className="text-slate-500 dark:text-slate-400 truncate max-w-xs">{notes}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {activeEditingOrder && (
                    <button
                      type="button"
                      onClick={() => printOrderProposalSheet(activeEditingOrder)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                    >
                      <Printer className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                      <span>چاپ سفارش</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setCreateStep('header')}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors"
                  >
                    <Pencil className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                    <span>ویرایش سربرگ</span>
                  </button>
                  {!activeWeeklyOrder ? (
                    <button
                      type="button"
                      onClick={resetOrderForm}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors"
                    >
                      سفارش جدید
                    </button>
                  ) : (
                    <span
                      className="min-h-[38px] px-3 py-1.5 rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/70 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
                      title="تا زمان فعال بودن سفارش جاری، امکان ثبت سفارش هفتگی جدید وجود ندارد"
                    >
                      <Lock className="h-3.5 w-3.5 shrink-0" />
                      <span>سفارش فعال جاری</span>
                    </span>
                  )}
                </div>
              </div>

              {/* STEP 2: FOCAL SINGLE-ITEM FAST ENTRY & ROW EDIT WORKBENCH */}
              {(() => {
                const entryIsCountable = entrySelectedItem ? isCountableUnit(entrySelectedItem.catalogUnit) : false;
                return (
              <form
                ref={entryFormRef}
                onSubmit={handleAddEntryItem}
                className={`rounded-2xl p-4 sm:p-5 space-y-4 border transition-colors ${
                  editingBasketLineId
                    ? 'bg-sky-50/70 dark:bg-sky-950/20 border-sky-400 dark:border-sky-500/50'
                    : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white tracking-tight">
                      {editingBasketLineId ? '۲. ویرایش ردیف سفارش' : '۲. افزودن کالا به ردیف‌های سفارش'}
                    </h4>
                    {editingBasketLineId && entrySelectedItem && (
                      <span className="px-2 py-0.5 rounded-lg bg-sky-100 dark:bg-sky-500/20 border border-sky-300 dark:border-sky-500/40 text-[10.5px] font-bold text-sky-800 dark:text-sky-300">
                        در حال ویرایش: {entrySelectedItem.name}
                      </span>
                    )}
                  </div>
                  {editingBasketLineId ? (
                    <button
                      type="button"
                      onClick={() => {
                        resetEntryFields();
                        focusItemSearchInput(false);
                      }}
                      className="px-3 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>انصراف از ویرایش</span>
                    </button>
                  ) : (
                    !entrySelectedItem && (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        با انتخاب کالا و زدن Enter ردیف بلافاصله ذخیره می‌شود
                      </span>
                    )
                  )}
                </div>

                {/* Row 1: Searchable Item Combobox */}
                <div ref={itemComboContainerRef} className="relative">
                  <label htmlFor="entry-item-search" className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    جستجو و انتخاب از تعریف و شناسنامه کالا *
                  </label>
                  <div className="relative">
                    <span className="absolute inset-y-0 right-0 pr-3.5 flex items-center pointer-events-none">
                      <Search className="h-4 w-4 text-slate-400" />
                    </span>
                    <input
                      ref={itemSearchInputRef}
                      id="entry-item-search"
                      type="text"
                      autoComplete="off"
                      enterKeyHint={entrySelectedItem ? 'done' : 'search'}
                      value={entryItemQuery}
                      onFocus={() => setEntryDropdownOpen(true)}
                      onChange={e => {
                        const val = e.target.value;
                        setEntryItemQuery(val);
                        setEntryDropdownOpen(true);
                        setEntryHighlightIdx(0);
                        if (entrySelectedItem && val !== entrySelectedItem.name) {
                          setEntrySelectedItem(null);
                        }
                      }}
                      onKeyDown={e => {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault();
                          setEntryDropdownOpen(true);
                          setEntryHighlightIdx(prev =>
                            filteredComboboxItems.length > 0 ? Math.min(prev + 1, filteredComboboxItems.length - 1) : 0
                          );
                        } else if (e.key === 'ArrowUp') {
                          e.preventDefault();
                          setEntryHighlightIdx(prev => Math.max(prev - 1, 0));
                        } else if (e.key === 'Enter') {
                          e.preventDefault();
                          if (entrySelectedItem) {
                            handleAddEntryItem();
                          } else if (filteredComboboxItems.length > 0) {
                            const target = filteredComboboxItems[entryHighlightIdx] || filteredComboboxItems[0];
                            if (target) handleSelectComboboxItem(target);
                          }
                        } else if (e.key === 'Escape') {
                          setEntryDropdownOpen(false);
                        }
                      }}
                      placeholder="نام کالا، کد کالا، کد حسابداری، بارکد یا گروه کالا را تایپ کنید..."
                      className={`w-full min-h-[46px] pl-16 pr-10 py-2.5 rounded-xl border text-xs sm:text-sm font-bold bg-white dark:bg-slate-900 text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus-visible:ring-2 transition-colors ${
                        entrySelectedItem
                          ? 'border-emerald-500 dark:border-emerald-500/70 focus:border-emerald-500 focus-visible:ring-emerald-500/20'
                          : 'border-slate-300 dark:border-slate-700 focus:border-rose-500 focus-visible:ring-rose-500/25'
                      }`}
                    />
                    <div className="absolute inset-y-0 left-0 pl-2 flex items-center gap-0.5">
                      {entryItemQuery && (
                        <button
                          type="button"
                          onClick={() => {
                            setEntryItemQuery('');
                            setEntrySelectedItem(null);
                            setEntryDropdownOpen(true);
                            setEntryHighlightIdx(0);
                            itemSearchInputRef.current?.focus();
                          }}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          aria-label="پاک کردن جستجوی کالا"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setEntryDropdownOpen(o => !o)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        aria-label="نمایش لیست کالاها"
                      >
                        <ChevronDown className={`h-4 w-4 transition-transform ${entryDropdownOpen ? 'rotate-180' : ''}`} />
                      </button>
                    </div>
                  </div>

                  {entryDropdownOpen && (
                    <div className="absolute z-40 mt-1.5 w-full max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredComboboxItems.length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                          کالایی با این عبارت یافت نشد.
                        </div>
                      ) : (
                        filteredComboboxItems.map((catItem, idx) => {
                          const isHighlighted = idx === entryHighlightIdx;
                          const isSelected =
                            entrySelectedItem?.id === catItem.id && entrySelectedItem?.isProduct === catItem.isProduct;
                          const previewPrice = getLastPurchaseInfo(catItem.id, catItem.isProduct);
                          return (
                            <button
                              key={`${catItem.isProduct ? 'p' : 'r'}-${catItem.id}`}
                              type="button"
                              onMouseDown={ev => {
                                ev.preventDefault();
                                handleSelectComboboxItem(catItem);
                              }}
                              onMouseEnter={() => setEntryHighlightIdx(idx)}
                              className={`w-full text-right px-3.5 py-2.5 transition-colors cursor-pointer flex items-start justify-between gap-3 ${
                                isSelected
                                  ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-900 dark:text-emerald-200'
                                  : isHighlighted
                                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                                  : 'text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-xs sm:text-[13px] font-bold leading-relaxed whitespace-normal break-words flex flex-wrap items-center gap-1.5">
                                  <span>{catItem.name}</span>
                                  {!catItem.isActive && (
                                    <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                                      (غیرفعال در شناسنامه)
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  {catItem.code && <span className="font-mono">{toPersianDigits(catItem.code)}</span>}
                                  <span>{catItem.categoryName || 'شناسنامه کالا'}</span>
                                  {catItem.warehouse && <span>· انبار: <strong className="text-slate-700 dark:text-slate-200">{catItem.warehouse}</strong></span>}
                                  <span>· واحد کالا: <strong className="text-slate-700 dark:text-slate-200">{catItem.catalogUnit}</strong></span>
                                  {catItem.packageType && (
                                    <span>· بسته‌بندی: <strong className="text-slate-700 dark:text-slate-200">{catItem.packageType}</strong></span>
                                  )}
                                </div>
                              </div>
                              {previewPrice.price > 0 && (
                                <div className="shrink-0 text-left font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums pt-0.5">
                                  {toPersianDigits(formatWithCommas(previewPrice.price))}
                                  <span className="block text-[9.5px] font-sans font-normal text-slate-500">ریال</span>
                                </div>
                              )}
                            </button>
                          );
                        })
                      )}
                      {totalComboboxMatchCount > filteredComboboxItems.length && (
                        <div className="px-3.5 py-2 text-center text-[10.5px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/60">
                          نمایش {toPersianDigits(filteredComboboxItems.length)} از {toPersianDigits(totalComboboxMatchCount)} کالا — برای یافتن سریع‌تر نام، کد یا بارکد کالا را تایپ کنید.
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Compact Selected Item Info + Quick Edit Button (matching Inventory Stock Count item strip, live-updated) */}
                {entrySelectedItem && (() => {
                  const liveRawRef = !entrySelectedItem.isProduct ? rawItemMap[entrySelectedItem.id] : undefined;
                  const liveProdRef = entrySelectedItem.isProduct ? productMap[entrySelectedItem.id] : undefined;
                  const liveCode = liveRawRef?.code ?? liveProdRef?.code ?? entrySelectedItem.code;
                  const liveUnit = liveRawRef?.unit ?? liveProdRef?.unit ?? entrySelectedItem.catalogUnit;
                  const livePackageType = liveRawRef?.packageType ?? liveProdRef?.packageType ?? entrySelectedItem.packageType;
                  const liveQtyPerPkg =
                    (liveRawRef?.qtyPerPackage ?? liveProdRef?.qtyPerPackage ?? entrySelectedItem.qtyPerPackage) || 1;
                  const livePackWeight = liveRawRef
                    ? resolveItemPackWeight(liveRawRef)
                    : liveProdRef
                    ? resolveItemPackWeight(liveProdRef)
                    : entrySelectedItem.packWeight || 1;
                  const livePrice = liveRawRef
                    ? Number(liveRawRef.price) || entryLastPriceInfo.price || 0
                    : liveProdRef
                    ? entryLastPriceInfo.price || Number(liveProdRef.purchaseCost ?? liveProdRef.salePrice) || 0
                    : entryLastPriceInfo.price || 0;
                  const liveWarehouse = liveRawRef?.warehouse || '';
                  const selectedIsCountable = isCountableUnit(liveUnit);
                  const totalPkgVal = calculateItemPackageTotalWeight(liveQtyPerPkg, livePackWeight, liveUnit);

                  return (
                    <div className="bg-slate-50/90 dark:bg-zinc-950/80 border border-slate-200 dark:border-zinc-800/90 px-3 py-2 rounded-xl flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[11px] text-slate-600 dark:text-zinc-400">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono">
                        <span>
                          کد:{' '}
                          <strong className="text-slate-900 dark:text-zinc-200">
                            {liveCode ? toPersianDigits(liveCode) : '—'}
                          </strong>
                        </span>
                        <span className="text-slate-300 dark:text-zinc-700">|</span>
                        <span>
                          واحد:{' '}
                          <strong className="text-slate-900 dark:text-zinc-200 font-sans">
                            {liveUnit || '—'}
                          </strong>
                        </span>
                        <span className="text-slate-300 dark:text-zinc-700">|</span>
                        <span>
                          واحد خرید:{' '}
                          <strong className="text-slate-900 dark:text-zinc-200 font-sans">
                            {livePackageType || 'تعیین نشده'}
                          </strong>
                        </span>
                        <span className="text-slate-300 dark:text-zinc-700">|</span>
                        <span>
                          تعداد/وزن در بسته:{' '}
                          <strong className="text-slate-900 dark:text-zinc-200">
                            {toPersianDigits(liveQtyPerPkg)}
                          </strong>
                        </span>
                        {isWeightKgUnit(liveUnit) && (
                          <>
                            <span className="text-slate-300 dark:text-zinc-700">|</span>
                            <span>
                              وزن هر بسته:{' '}
                              <strong className="text-amber-700 dark:text-amber-300">
                                {toPersianDigits(livePackWeight)} کیلو
                              </strong>
                            </span>
                          </>
                        )}
                        <span className="text-slate-300 dark:text-zinc-700">|</span>
                        <span>
                          {selectedIsCountable ? 'تعداد کالا:' : 'وزن کالا:'}{' '}
                          <strong className="text-sky-700 dark:text-sky-300">
                            {toPersianDigits(totalPkgVal)}{' '}
                            {selectedIsCountable ? 'عدد' : (liveUnit === 'کیلویی' ? 'کیلو' : liveUnit)}
                          </strong>
                        </span>
                        <span className="text-slate-300 dark:text-zinc-700">|</span>
                        <span>
                          فی:{' '}
                          <strong className="text-emerald-700 dark:text-emerald-400">
                            {toPersianDigits(formatWithCommas(livePrice))} ریال
                          </strong>
                        </span>
                        <span className="text-slate-300 dark:text-zinc-700">|</span>
                        <span>
                          انبار:{' '}
                          <strong className="text-amber-700 dark:text-amber-300 font-sans">
                            {liveWarehouse || 'تعیین نشده'}
                          </strong>
                        </span>
                      </div>

                      <button
                        type="button"
                        onClick={() => openQuickEditItemModal(entrySelectedItem.id, entrySelectedItem.isProduct)}
                        className="px-2.5 py-1 bg-white dark:bg-zinc-900 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 border border-rose-200 dark:border-zinc-700/80 hover:border-rose-400 dark:hover:border-rose-500/60 rounded-lg text-[10.5px] font-bold flex items-center gap-1 transition-all cursor-pointer shrink-0"
                        title="ویرایش سریع واحد خرید، تعداد/وزن در بسته و وزن هر بسته"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>ویرایش کالا</span>
                      </button>
                    </div>
                  );
                })()}

                {/* Row 2: Quantity, Order Unit (Read-Only Purchase Unit), Order Weight/Count (Auto + Editable), Last Price (RO), Order Total (RO) */}
                <div className="grid grid-cols-2 sm:grid-cols-6 lg:grid-cols-12 gap-3">
                  <div className="col-span-1 sm:col-span-2 lg:col-span-2">
                    <label htmlFor="entry-qty-inp" className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      مقدار سفارش
                    </label>
                    <input
                      ref={entryQtyInputRef}
                      id="entry-qty-inp"
                      type="text"
                      inputMode="decimal"
                      enterKeyHint="done"
                      onFocus={handleFocus}
                      onKeyDown={handleFastEnterSubmit}
                      value={toPersianDigits(entryQtyStr)}
                      onChange={e => handleEntryQtyChange(toEnglishDigits(e.target.value))}
                      placeholder="تعداد واحد خرید"
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono font-bold text-center text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-rose-500 focus-visible:ring-2 focus-visible:ring-rose-500/25 tabular-nums transition-colors"
                    />
                  </div>

                  <div className="col-span-1 sm:col-span-2 lg:col-span-2">
                    <span className="block text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                      واحد سفارش (واحد خرید)
                    </span>
                    <div
                      id="entry-unit-sel"
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/70 text-xs font-extrabold text-slate-800 dark:text-slate-200 flex items-center justify-center text-center select-none"
                      title="بر اساس واحد خرید کالا در شناسنامه (از دکمه ویرایش سریع قابل تغییر است)"
                    >
                      {entrySelectedItem
                        ? resolveDefaultOrderUnit(entrySelectedItem.catalogUnit, entrySelectedItem.packageType)
                        : '—'}
                    </div>
                  </div>

                  <div className="col-span-1 sm:col-span-2 lg:col-span-2">
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <label htmlFor="entry-kg-inp" className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300">
                        {entryIsCountable ? 'تعداد سفارش' : 'کیلو سفارش'}
                      </label>
                      {entrySelectedItem && entryWeightManualOverride && entryParsedQty > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const autoKg = calculateOrderWeightKg(
                              entryParsedQty,
                              entrySelectedItem.packWeight,
                              entrySelectedItem.qtyPerPackage,
                              entrySelectedItem.catalogUnit
                            );
                            setEntryWeightKgStr(autoKg !== undefined ? String(autoKg) : '');
                            setEntryWeightManualOverride(false);
                          }}
                          className="text-[10px] font-bold text-sky-600 dark:text-sky-400 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                          title="بازگردانی به مقدار محاسبه‌شده خودکار"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          <span>محاسبه</span>
                        </button>
                      )}
                    </div>
                    <input
                      id="entry-kg-inp"
                      type="text"
                      inputMode="decimal"
                      enterKeyHint="done"
                      onFocus={handleFocus}
                      onKeyDown={handleFastEnterSubmit}
                      value={toPersianDigits(entryWeightKgStr)}
                      onChange={e => {
                        setEntryWeightKgStr(toEnglishDigits(e.target.value));
                        setEntryWeightManualOverride(true);
                      }}
                      placeholder="محاسبه خودکار"
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono font-bold text-center text-sm text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-rose-500 focus-visible:ring-2 focus-visible:ring-rose-500/25 tabular-nums transition-colors"
                    />
                    {entrySelectedItem && entryParsedQty > 0 && (
                      <div className="text-[9.5px] text-slate-500 dark:text-slate-400 mt-1 text-center font-mono tabular-nums truncate">
                        {entryIsCountable
                          ? `${toPersianDigits(entryParsedQty)} × ${toPersianDigits(entrySelectedItem.qtyPerPackage || 1)} (تعداد / وزن در بسته)`
                          : `${toPersianDigits(entryParsedQty)} × ${toPersianDigits(entrySelectedItem.qtyPerPackage || 1)} × ${toPersianDigits(entrySelectedItem.packWeight || 1)} (وزن بسته)`}
                      </div>
                    )}
                  </div>

                  <div className="col-span-1 sm:col-span-3 lg:col-span-3">
                    <span className="block text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                      فی آخرین قیمت
                    </span>
                    <div className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-mono font-bold text-xs sm:text-[13px] text-emerald-700 dark:text-emerald-400 tabular-nums block">
                          {entrySelectedItem ? toPersianDigits(formatWithCommas(entryLastPriceInfo.price)) : '—'}
                        </span>
                        {entrySelectedItem && (
                          <span className="text-[9.5px] text-slate-500 dark:text-slate-400 leading-none block mt-0.5 truncate">
                            {entryLastPriceInfo.source === 'invoice'
                              ? `فاکتور ${toPersianDigits(entryLastPriceInfo.date || '')}`
                              : 'کاتالوگ'}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
                    </div>
                  </div>

                  <div className="col-span-2 sm:col-span-3 lg:col-span-3">
                    <span className="block text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 mb-1.5">
                      {entryIsCountable ? 'مبلغ سفارش (تعداد × فی)' : 'مبلغ سفارش (کیلو × فی)'}
                    </span>
                    <div className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2">
                      <span className="font-mono font-extrabold text-sm text-slate-900 dark:text-white tabular-nums">
                        {entrySelectedItem ? toPersianDigits(formatWithCommas(entryComputedTotal)) : '—'}
                      </span>
                      <span className="text-[10.5px] text-slate-500 shrink-0">ریال</span>
                    </div>
                  </div>
                </div>

                {/* Row 3: Supplier Combobox, Notes, Primary Add / Save Button */}
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                  <div className="sm:col-span-5 lg:col-span-4">
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <label className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300">
                        تامین‌کننده (فقط مجاز)
                      </label>
                      {entrySelectedItem && (
                        <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                          {entrySupplierOptions.length > 1
                            ? `${toPersianDigits(entrySupplierOptions.length - 1)} مجاز`
                            : 'بدون تامین‌کننده مجاز'}
                        </span>
                      )}
                    </div>
                    <SearchableSelect
                      variant="dark"
                      value={entrySupplierId}
                      onChange={setEntrySupplierId}
                      options={entrySupplierOptions}
                      placeholder="بدون تامین‌کننده"
                      searchPlaceholder="جستجوی تامین‌کننده مجاز..."
                      className="min-h-[44px] rounded-xl text-xs font-bold"
                    />
                  </div>

                  <div className="sm:col-span-7 lg:col-span-6">
                    <label htmlFor="entry-notes-inp" className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      توضیحات
                    </label>
                    <input
                      id="entry-notes-inp"
                      type="text"
                      enterKeyHint="done"
                      onKeyDown={handleFastEnterSubmit}
                      value={entryRowNotes}
                      onChange={e => setEntryRowNotes(e.target.value)}
                      placeholder="برند، کیفیت، تاریخ مصرف یا نکته خرید..."
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-rose-500 focus-visible:ring-2 focus-visible:ring-rose-500/25 transition-colors"
                    />
                  </div>

                  <div className="sm:col-span-12 lg:col-span-2">
                    <button
                      type="submit"
                      className={`w-full min-h-[44px] px-5 py-2.5 rounded-xl text-white text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap transition-colors ${
                        editingBasketLineId
                          ? 'bg-sky-600 hover:bg-sky-500'
                          : 'bg-rose-600 hover:bg-rose-500'
                      }`}
                    >
                      {editingBasketLineId ? (
                        <>
                          <Check className="h-4 w-4 shrink-0" />
                          <span>ذخیره تغییرات</span>
                        </>
                      ) : (
                        <>
                          <Plus className="h-4 w-4 shrink-0" />
                          <span>افزودن</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </form>
                );
              })()}

              {/* ORDER ROWS LEDGER — FLAT, CLEAN, INLINE-EDITABLE, AUTO-SAVED */}
              <div className="space-y-3 pt-1">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h4 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white tracking-tight">
                      جدول سفارشات
                    </h4>
                    <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      {toPersianDigits(enrichedBasketRows.length)} ردیف
                    </span>
                    {enrichedBasketRows.length > 0 && (
                      <>
                        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          تامین‌کننده:{' '}
                          <strong className="font-mono text-slate-800 dark:text-slate-200 tabular-nums">
                            {toPersianDigits(draftTotals.distinctSuppliers)}
                          </strong>
                        </span>
                        {draftTotals.totalWeightKg > 0 && (
                          <>
                            <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              جمع کیلو:{' '}
                              <strong className="font-mono text-slate-800 dark:text-slate-200 tabular-nums">
                                {toPersianDigits(draftTotals.totalWeightKg)}
                              </strong>
                            </span>
                          </>
                        )}
                        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">·</span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          جمع کل:{' '}
                          <strong className="font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                            {toPersianDigits(formatWithCommas(draftTotals.totalBill))} ریال
                          </strong>
                        </span>
                      </>
                    )}
                  </div>

                  {enrichedBasketRows.length >= 4 && (
                    <div className="relative w-full md:w-64 shrink-0">
                      <span className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                        <Search className="h-3.5 w-3.5 text-slate-400 dark:text-slate-500" />
                      </span>
                      <input
                        type="text"
                        value={basketFilterQuery}
                        onChange={e => setBasketFilterQuery(e.target.value)}
                        placeholder="فیلتر سریع در ردیف‌های جدول..."
                        className="w-full min-h-[36px] pl-8 pr-8 py-1.5 rounded-xl border border-slate-300 dark:border-slate-800 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-slate-400 dark:focus:border-slate-600"
                      />
                      {basketFilterQuery && (
                        <button
                          type="button"
                          onClick={() => setBasketFilterQuery('')}
                          className="absolute inset-y-0 left-0 pl-2.5 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                          aria-label="پاک کردن فیلتر جدول"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {enrichedBasketRows.length === 0 ? (
                  <div className="py-12 px-4 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 space-y-1.5">
                    <ShoppingCart className="h-7 w-7 mx-auto text-slate-400 dark:text-slate-600" />
                    <div className="text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-300">
                      هنوز کالایی در این سفارش ثبت نشده است
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      از کادر بالا کالا را جستجو کنید و با زدن «افزودن» یا کلید Enter ردیف‌ها به‌صورت خودکار ثبت می‌شوند.
                    </p>
                  </div>
                ) : filteredBasketRows.length === 0 ? (
                  <div className="py-8 px-4 text-center rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 text-xs text-slate-500 dark:text-slate-400">
                    ردیفی مطابق عبارت «{basketFilterQuery}» در این سفارش یافت نشد.
                  </div>
                ) : (
                  <>
                    {/* Desktop Read-Only Enterprise Ledger Table (Newest First, Edit via Top Form) */}
                    <div className="hidden lg:block overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950">
                      <table className="w-full text-right border-collapse min-w-[980px]">
                        <thead>
                          <tr className="bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-400 text-[11px] font-bold border-b border-slate-200 dark:border-slate-800">
                            <th className="py-3 px-2.5 text-center w-[4%]">#</th>
                            <th className="py-3 px-3 w-[22%]">نام کالا</th>
                            <th className="py-3 px-2 text-center w-[8%]">مقدار</th>
                            <th className="py-3 px-2 text-center w-[8%]">واحد</th>
                            <th className="py-3 px-2 text-center w-[10%]">کیلو / تعداد</th>
                            <th className="py-3 px-3 text-left w-[11%]">فی آخرین قیمت</th>
                            <th className="py-3 px-3 text-left w-[11%]">مبلغ سفارش</th>
                            <th className="py-3 px-2.5 w-[12%]">تامین‌کننده</th>
                            <th className="py-3 px-2.5 w-[8%]">توضیحات</th>
                            <th className="py-3 px-2 text-center w-[6%]">عملیات</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                          {filteredBasketRows.map((entry, idx) => {
                            const supName = entry.row.supplierId
                              ? supplierMap[entry.row.supplierId]?.name || 'بدون تامین‌کننده'
                              : 'بدون تامین‌کننده';
                            const isBeingEdited = editingBasketLineId === entry.lineId;

                            return (
                              <tr
                                key={entry.lineId}
                                className={`transition-colors ${
                                  isBeingEdited
                                    ? 'bg-sky-50/80 dark:bg-sky-950/35'
                                    : 'hover:bg-slate-50 dark:hover:bg-slate-900/60'
                                }`}
                              >
                                <td className="py-2.5 px-2.5 text-center font-mono text-[11px] text-slate-500 tabular-nums">
                                  {toPersianDigits(idx + 1)}
                                </td>

                                <td className="py-2.5 px-3">
                                  <div className="font-bold text-slate-900 dark:text-slate-100 leading-snug whitespace-normal break-words">
                                    {entry.name}
                                  </div>
                                  <div className="text-[10.5px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5">
                                    <span className="font-mono">{toPersianDigits(entry.code)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>
                                      {entry.isCountable
                                        ? `${toPersianDigits(entry.qtyPerPackage)} عدد در بسته`
                                        : `${toPersianDigits(entry.qtyPerPackage)} در بسته × وزن بسته ${toPersianDigits(entry.packWeight)} کیلو`}
                                    </span>
                                    {entry.row.carriedOverFromTitle && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="text-amber-700 dark:text-amber-400 font-semibold">
                                          انتقالی از {entry.row.carriedOverFromTitle}
                                        </span>
                                      </>
                                    )}
                                  </div>
                                </td>

                                <td className="py-2.5 px-2 text-center font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                                  {entry.row.qtyProposed > 0 ? toPersianDigits(entry.row.qtyProposed) : '—'}
                                </td>

                                <td className="py-2.5 px-2 text-center">
                                  <span
                                    className="inline-flex items-center justify-center px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-300"
                                    title="واحد خرید کالا"
                                  >
                                    {entry.orderUnit}
                                  </span>
                                </td>

                                <td className="py-2.5 px-2 text-center font-mono font-bold tabular-nums">
                                  {entry.orderWeightKg !== undefined && entry.orderWeightKg > 0 ? (
                                    <span className="text-sky-700 dark:text-sky-400">
                                      {toPersianDigits(entry.orderWeightKg)}{' '}
                                      <span className="font-sans text-[10px] font-semibold">
                                        {entry.isCountable ? 'عدد' : 'کیلو'}
                                      </span>
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 dark:text-slate-500">—</span>
                                  )}
                                </td>

                                <td className="py-2.5 px-3 text-left font-mono">
                                  <div className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                                    {toPersianDigits(formatWithCommas(entry.liveLastPrice.price))}
                                  </div>
                                  <div className="text-[9.5px] font-sans text-slate-500">
                                    {entry.liveLastPrice.source === 'invoice'
                                      ? `فاکتور ${toPersianDigits(entry.liveLastPrice.date || '')}`
                                      : 'کاتالوگ'}
                                  </div>
                                </td>

                                <td className="py-2.5 px-3 text-left font-mono font-extrabold text-slate-900 dark:text-white tabular-nums">
                                  {toPersianDigits(formatWithCommas(entry.row.totalEstimatedCost))}
                                </td>

                                <td className="py-2.5 px-2.5 text-[11.5px] font-semibold text-slate-800 dark:text-slate-200">
                                  {supName}
                                </td>

                                <td className="py-2.5 px-2.5 text-[11px] text-slate-600 dark:text-slate-400 max-w-[140px] truncate" title={entry.row.rowNotes || ''}>
                                  {entry.row.rowNotes || '—'}
                                </td>

                                <td className="py-2 px-2 text-center">
                                  <div className="inline-flex items-center justify-center gap-1">
                                    {entry.row.carriedOverFromOrderId && entry.status === 'pending' && (editingOrderId || activeWeeklyOrder?.id) && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleRevertCarriedOverItem(
                                            editingOrderId || activeWeeklyOrder!.id,
                                            entry.lineId
                                          )
                                        }
                                        className="px-2 py-1 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-500/35 text-amber-800 dark:text-amber-300 hover:bg-amber-600 hover:text-white text-[10.5px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors"
                                        title="برگشت کالای جامانده به لیست اقلام جامانده قبلی"
                                      >
                                        <RotateCcw className="h-3 w-3 shrink-0" />
                                        <span>برگشت جامانده</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditBasketRow(entry)}
                                      className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                                        isBeingEdited
                                          ? 'bg-sky-600 text-white'
                                          : 'text-slate-500 dark:text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-500/10'
                                      }`}
                                      title="ویرایش ردیف در فرم بالا"
                                      aria-label="ویرایش ردیف"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => removeBasketRow(entry.lineId)}
                                      className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer transition-colors"
                                      title={entry.row.carriedOverFromOrderId ? 'حذف از سفارش و برگشت به جاماندگان' : 'حذف ردیف'}
                                      aria-label="حذف ردیف"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-50 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 text-xs">
                            <td colSpan={4} className="py-3 px-3 text-slate-600 dark:text-slate-400 font-semibold">
                              جمع کل ({toPersianDigits(draftTotals.rowCount)} ردیف)
                            </td>
                            <td className="py-3 px-2 text-center font-mono font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                              {draftTotals.totalWeightKg > 0 ? `${toPersianDigits(draftTotals.totalWeightKg)} کیلو` : '—'}
                            </td>
                            <td className="py-3 px-3" />
                            <td className="py-3 px-3 text-left font-mono font-black text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                              {toPersianDigits(formatWithCommas(draftTotals.totalBill))}{' '}
                              <span className="font-sans text-[10px] font-normal text-slate-500 dark:text-slate-400">ریال</span>
                            </td>
                            <td colSpan={3} className="py-3 px-3" />
                          </tr>
                        </tfoot>
                      </table>
                    </div>

                    {/* Mobile Clean Read-Only Sheet (Newest First, Edit via Top Form) */}
                    <div className="lg:hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
                      {filteredBasketRows.map((entry, idx) => {
                        const supName = entry.row.supplierId
                          ? supplierMap[entry.row.supplierId]?.name || 'بدون تامین‌کننده'
                          : 'بدون تامین‌کننده';
                        const isBeingEdited = editingBasketLineId === entry.lineId;

                        return (
                          <div
                            key={entry.lineId}
                            className={`p-3.5 sm:p-4 space-y-2.5 transition-colors ${
                              isBeingEdited ? 'bg-sky-50/70 dark:bg-sky-950/30' : ''
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="text-[13px] font-extrabold text-slate-900 dark:text-white leading-snug whitespace-normal break-words">
                                  <span className="font-mono text-slate-400 dark:text-slate-500 ml-1.5 text-xs tabular-nums">
                                    {toPersianDigits(idx + 1)}.
                                  </span>
                                  {entry.name}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1.5">
                                  <span className="font-mono">{toPersianDigits(entry.code)}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {entry.isCountable
                                      ? `${toPersianDigits(entry.qtyPerPackage)} عدد در بسته`
                                      : `${toPersianDigits(entry.qtyPerPackage)} در بسته × وزن بسته ${toPersianDigits(entry.packWeight)} کیلو`}
                                  </span>
                                  {entry.row.carriedOverFromTitle && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="text-amber-700 dark:text-amber-400 font-semibold">
                                        انتقالی از {entry.row.carriedOverFromTitle}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {entry.row.carriedOverFromOrderId && entry.status === 'pending' && (editingOrderId || activeWeeklyOrder?.id) && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleRevertCarriedOverItem(
                                        editingOrderId || activeWeeklyOrder!.id,
                                        entry.lineId
                                      )
                                    }
                                    className="p-2 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-500/35 text-amber-700 dark:text-amber-300 hover:bg-amber-600 hover:text-white cursor-pointer transition-colors"
                                    title="برگشت کالای جامانده به لیست قبلی"
                                    aria-label="برگشت جامانده"
                                  >
                                    <RotateCcw className="h-4 w-4" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleStartEditBasketRow(entry)}
                                  className={`p-2 rounded-xl cursor-pointer transition-colors ${
                                    isBeingEdited
                                      ? 'bg-sky-600 text-white'
                                      : 'text-slate-500 dark:text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-500/10'
                                  }`}
                                  title="ویرایش ردیف در فرم بالا"
                                  aria-label="ویرایش ردیف"
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeBasketRow(entry.lineId)}
                                  className="p-2 rounded-xl text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 cursor-pointer transition-colors"
                                  aria-label="حذف ردیف"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-3 gap-2 text-center">
                              <div className="px-2 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                                <span className="block text-[10px] text-slate-500 dark:text-slate-400">مقدار</span>
                                <span className="font-mono font-bold text-xs text-slate-900 dark:text-white tabular-nums">
                                  {entry.row.qtyProposed > 0 ? toPersianDigits(entry.row.qtyProposed) : '—'}
                                </span>
                              </div>
                              <div className="px-2 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                                <span className="block text-[10px] text-slate-500 dark:text-slate-400">واحد خرید</span>
                                <span className="font-bold text-xs text-slate-800 dark:text-slate-200">
                                  {entry.orderUnit}
                                </span>
                              </div>
                              <div className="px-2 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                                <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                                  {entry.isCountable ? 'تعداد سفارش' : 'کیلو سفارش'}
                                </span>
                                <span className="font-mono font-bold text-xs text-sky-700 dark:text-sky-400 tabular-nums">
                                  {entry.orderWeightKg !== undefined && entry.orderWeightKg > 0
                                    ? `${toPersianDigits(entry.orderWeightKg)} ${entry.isCountable ? 'عدد' : 'کیلو'}`
                                    : '—'}
                                </span>
                              </div>
                            </div>

                            <div className="text-[11px] text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span>
                                تامین‌کننده: <strong className="text-slate-900 dark:text-white">{supName}</strong>
                              </span>
                              {entry.row.rowNotes && (
                                <span className="text-slate-500 dark:text-slate-400">· توضیح: {entry.row.rowNotes}</span>
                              )}
                            </div>

                            <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800 text-[11.5px]">
                              <span className="text-slate-500 dark:text-slate-400">
                                فی آخرین قیمت:{' '}
                                <strong className="font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                                  {toPersianDigits(formatWithCommas(entry.liveLastPrice.price))}
                                </strong>
                              </span>
                              <span className="text-slate-600 dark:text-slate-300">
                                مبلغ:{' '}
                                <strong className="font-mono text-slate-900 dark:text-white tabular-nums">
                                  {toPersianDigits(formatWithCommas(entry.row.totalEstimatedCost))} ریال
                                </strong>
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* ==================== TAB 2: BUYER WORKBENCH & RECEIPT VERIFICATION ==================== */}
      {activeTab === 'report' && (
        <div className="space-y-5">
          {/* 5-Metric Executive KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 min-w-0">
              <span className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 block truncate">کل اقلام فعال</span>
              <strong className="text-sm sm:text-[15px] font-mono font-black text-slate-900 dark:text-white block mt-1.5 tabular-nums tracking-tight">
                {toPersianDigits(reportStats.totalLines)} <span className="text-[10px] font-sans font-bold text-slate-500">ردیف</span>
              </strong>
            </div>

            <div className="bg-amber-50/70 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/25 rounded-2xl p-3.5 min-w-0">
              <span className="text-[10.5px] font-bold text-amber-800 dark:text-amber-300 block truncate">در انتظار خرید</span>
              <strong className="text-sm sm:text-[15px] font-mono font-black text-amber-800 dark:text-amber-300 block mt-1.5 tabular-nums tracking-tight">
                {toPersianDigits(reportStats.pendingLines)} <span className="text-[10px] font-sans font-bold">ردیف</span>
              </strong>
            </div>

            <div className="bg-sky-50/70 dark:bg-sky-500/10 border border-sky-200 dark:border-sky-500/25 rounded-2xl p-3.5 min-w-0">
              <span className="text-[10.5px] font-bold text-sky-800 dark:text-sky-300 block truncate">خریداری شده (در انتظار تحویل)</span>
              <strong className="text-sm sm:text-[15px] font-mono font-black text-sky-800 dark:text-sky-300 block mt-1.5 tabular-nums tracking-tight">
                {toPersianDigits(reportStats.purchasedLines)} <span className="text-[10px] font-sans font-bold">ردیف</span>
              </strong>
            </div>

            <div className="bg-emerald-50/70 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/25 rounded-2xl p-3.5 min-w-0">
              <span className="text-[10.5px] font-bold text-emerald-800 dark:text-emerald-300 block truncate">تایید دریافت پرسنل</span>
              <strong className="text-sm sm:text-[15px] font-mono font-black text-emerald-800 dark:text-emerald-300 block mt-1.5 tabular-nums tracking-tight">
                {toPersianDigits(reportStats.receivedLines)}{' '}
                <span className="text-[10px] font-sans font-bold">
                  ({toPersianDigits(reportStats.totalLines > 0 ? Math.round((reportStats.receivedLines / reportStats.totalLines) * 100) : 0)}٪)
                </span>
              </strong>
            </div>

            <div className="col-span-2 sm:col-span-1 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 min-w-0">
              <span className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 block truncate">برآورد کل ریالی</span>
              <strong className="text-xs sm:text-sm font-mono font-black text-rose-700 dark:text-rose-400 block mt-1.5 tabular-nums tracking-tight break-words">
                {toPersianDigits(formatWithCommas(reportStats.totalOrderedCost))} <span className="text-[10px] font-sans">ریال</span>
              </strong>
            </div>
          </div>

          {/* Active Weekly Order Status Notice */}
          {reportOrderFilter === 'ACTIVE' && !activeWeeklyOrder && ordersHistory.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/30 text-xs">
              <div className="flex items-center gap-2 font-bold text-amber-900 dark:text-amber-200">
                <Lock className="h-4 w-4 shrink-0" />
                <span>
                  در حال حاضر درخواست هفتگی فعالی وجود ندارد (مهلت تحویل درخواست قبلی به پایان رسیده است). اقلام خریداری‌نشده در تب «اقلام جامانده از قبل» در دسترس هستند.
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {previousBacklogRows.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('backlog')}
                    className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-500/40 text-amber-800 dark:text-amber-300 font-bold hover:bg-amber-100 cursor-pointer whitespace-nowrap"
                  >
                    مشاهده جاماندگان ({toPersianDigits(previousBacklogRows.length)})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    resetOrderForm();
                    setActiveTab('create');
                  }}
                  className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer whitespace-nowrap"
                >
                  ثبت درخواست هفته جدید
                </button>
              </div>
            </div>
          )}

          {reportOrderFilter === 'ACTIVE' && reportStatusFilter === 'pending' && inactivePurchasedAwaitingReceipt.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-2.5 rounded-2xl bg-sky-50 dark:bg-sky-500/10 border border-sky-200 dark:border-sky-500/30 text-xs">
              <span className="font-bold text-sky-900 dark:text-sky-200">
                {toPersianDigits(inactivePurchasedAwaitingReceipt.length)} قلم خریداری‌شده از درخواست‌های غیرفعال قبلی همچنان منتظر تایید دریافت پرسنل است.
              </span>
              <button
                type="button"
                onClick={() => setReportStatusFilter('purchased')}
                className="self-start sm:self-center px-3 py-1 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold cursor-pointer whitespace-nowrap"
              >
                مشاهده و تایید دریافت
              </button>
            </div>
          )}

          {/* Specific Archived Order Banner (only shown when navigated from History tab) */}
          {reportOrderFilter !== 'ACTIVE' && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-2.5 rounded-2xl bg-slate-100 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs">
              <span className="font-bold text-slate-800 dark:text-slate-200">
                در حال مشاهده گزارش سفارش:{' '}
                <strong className="text-rose-700 dark:text-rose-400">
                  {ordersHistory.find(o => o.id === reportOrderFilter)?.title || 'سفارش انتخابی'}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => {
                  setReportOrderFilter('ACTIVE');
                  setReportStatusFilter('pending');
                }}
                className="self-start sm:self-center px-3 py-1 rounded-xl bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 font-bold cursor-pointer whitespace-nowrap"
              >
                بازگشت به سفارش فعال جاری
              </button>
            </div>
          )}

          {/* Unified Buyer Toolbar & Filter Bar */}
          <div className="space-y-3">
            <UnifiedToolbar
              searchValue={reportSearch}
              onSearchChange={setReportSearch}
              searchPlaceholder="جستجوی نام کالا، تامین‌کننده، عنوان سفارش یا نام تحویل‌گیرنده..."
              hasActiveFilters={Boolean(reportSearch || reportSupplierFilter !== 'ALL' || reportStatusFilter !== 'pending')}
              onClearFilters={() => {
                setReportSearch('');
                setReportSupplierFilter('ALL');
                setReportStatusFilter('pending');
              }}
              onDownloadTemplate={handleDownloadProcurementTemplate}
              onImportExcel={handleImportProcurementExcel}
              importAccept=".xlsx,.xls,.csv"
              onExportExcel={() => exportOrdersReportCSV(false)}
              onPrint={printComprehensiveReport}
              extraSecondaryActions={
                <ErpButton
                  variant="secondary"
                  size="sm"
                  onClick={() => exportOrdersReportCSV(true)}
                  icon={<Download className="h-3.5 w-3.5 text-amber-400" />}
                >
                  اکسل خریداری‌نشده‌ها
                </ErpButton>
              }
              onAdd={
                activeWeeklyOrder
                  ? undefined
                  : () => {
                      resetOrderForm();
                      setActiveTab('create');
                    }
              }
              addLabel="ثبت سفارش خرید جدید"
            />

            <UnifiedFilterBar columnsClass="grid-cols-1 sm:grid-cols-3">
              <div>
                <label className={UNIFIED_FILTER_LABEL_CLASS}>تامین‌کننده</label>
                <select
                  value={reportSupplierFilter}
                  onChange={e => setReportSupplierFilter(e.target.value)}
                  className={UNIFIED_FILTER_SELECT_CLASS}
                >
                  <option value="ALL">همه تامین‌کنندگان</option>
                  <option value="OPEN">فقط اقلام سفارش آزاد (بدون تامین‌کننده)</option>
                  {activeSuppliers.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className={UNIFIED_FILTER_LABEL_CLASS}>وضعیت خرید و تحویل</label>
                <select
                  value={reportStatusFilter}
                  onChange={e => setReportStatusFilter(e.target.value as any)}
                  className={UNIFIED_FILTER_SELECT_CLASS}
                >
                  <option value="pending">در انتظار خرید ({toPersianDigits(reportStats.pendingLines)})</option>
                  <option value="all">همه وضعیت‌ها ({toPersianDigits(reportStats.totalLines)})</option>
                  <option value="purchased">خریداری شده ({toPersianDigits(reportStats.purchasedLines)})</option>
                  <option value="received">تایید دریافت ({toPersianDigits(reportStats.receivedLines)})</option>
                </select>
              </div>

              <div>
                <label className={UNIFIED_FILTER_LABEL_CLASS}>حالت نمایش کارتابل</label>
                <select
                  value={reportViewMode}
                  onChange={e => setReportViewMode(e.target.value as 'bySupplier' | 'table')}
                  className={UNIFIED_FILTER_SELECT_CLASS}
                >
                  <option value="bySupplier">تفکیک بر اساس تامین‌کننده</option>
                  <option value="table">جدول کامل یکپارچه</option>
                </select>
              </div>
            </UnifiedFilterBar>
          </div>

          {/* VIEW MODE A: FULL TABLE (DESKTOP) + CARDS (MOBILE) */}
          {reportViewMode === 'table' && (
            <>
              {filteredReportRows.length === 0 ? (
                <div className="py-12 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs text-slate-500 dark:text-slate-400">
                  موردی مطابق فیلتر انتخاب‌شده یافت نشد.
                </div>
              ) : (
                <>
                  <div className="hidden lg:block border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-slate-900 overflow-x-auto">
                    <table className="w-full text-right border-collapse min-w-[1040px]">
                      <thead>
                        <tr className="bg-slate-100 dark:bg-slate-950 text-slate-700 dark:text-slate-300 text-[11px] font-extrabold border-b border-slate-200 dark:border-slate-800">
                          <th className="p-3 w-[13%]">سفارش / تاریخ</th>
                          <th className="p-3 w-[20%]">کالا و مشخصات</th>
                          <th className="p-3 w-[16%]">تامین‌کننده</th>
                          <th className="p-3 text-center w-[10%]">مقدار و واحد</th>
                          <th className="p-3 text-center w-[9%]">کیلو سفارش</th>
                          <th className="p-3 text-left w-[14%]">فی / مبلغ سفارش</th>
                          <th className="p-3 text-center w-[18%]">چرخه خرید و تایید دریافت</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                        {filteredReportRows.map(row => {
                          const targetQty = row.qtyProposed > 0 ? row.qtyProposed : (row.orderWeightKg || 0);
                          const hasDiscrepancy =
                            row.itemStatus === 'received' &&
                            row.receivedQty !== undefined &&
                            targetQty > 0 &&
                            row.receivedQty !== targetQty;
                          const pkgSummary = formatCatalogPackagingSummary(row.packageType, row.qtyPerPackage, row.packWeight, row.unit);

                          return (
                            <tr key={`${row.orderId}-${row.lineId}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                              <td className="p-3">
                                <div className="font-bold text-slate-900 dark:text-white text-[11.5px]">{row.orderTitle}</div>
                                <div className="text-[10.5px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                                  {toPersianDigits(row.orderDate)}
                                  {row.isFromPreviousOrder && row.itemStatus === 'pending' && (
                                    <span className="font-sans text-amber-700 dark:text-amber-400 font-bold mr-1.5">· جامانده</span>
                                  )}
                                </div>
                              </td>

                              <td className="p-3">
                                <div className="font-black text-slate-900 dark:text-white leading-snug whitespace-normal break-words">{row.name}</div>
                                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1.5">
                                  <span className="font-mono">{row.code}</span>
                                  <span>· واحد کالا: {row.unit}</span>
                                  {pkgSummary && <span>· {pkgSummary}</span>}
                                </div>
                                {row.rawLine.rowNotes && (
                                  <div className="text-[10.5px] text-slate-600 dark:text-slate-300 mt-1">
                                    توضیح: {row.rawLine.rowNotes}
                                  </div>
                                )}
                              </td>

                              <td className="p-3">
                                <div className="font-bold text-slate-900 dark:text-slate-100">{row.supplierName}</div>
                                {row.supplierPhone !== 'ثبت نشده' && (
                                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono mt-0.5 flex items-center gap-1">
                                    <Phone className="h-3 w-3 shrink-0" />
                                    <span>{toPersianDigits(row.supplierPhone)}</span>
                                  </div>
                                )}
                              </td>

                              <td className="p-3 text-center font-mono font-black text-slate-900 dark:text-white tabular-nums">
                                {row.qtyProposed > 0 ? (
                                  <>
                                    {toPersianDigits(row.qtyProposed)}{' '}
                                    <span className="font-sans font-bold text-[10.5px] text-slate-500 dark:text-slate-400">{row.orderUnit}</span>
                                  </>
                                ) : (
                                  <span className="text-slate-400 dark:text-slate-500">—</span>
                                )}
                              </td>

                              <td className="p-3 text-center font-mono font-bold tabular-nums">
                                {row.orderWeightKg && row.orderWeightKg > 0 ? (
                                  <span className="text-sky-700 dark:text-sky-400">
                                    {toPersianDigits(row.orderWeightKg)}{' '}
                                    <span className="font-sans text-[10px]">{isCountableUnit(row.unit) ? 'عدد' : 'کیلو'}</span>
                                  </span>
                                ) : (
                                  <span className="text-slate-400 dark:text-slate-500">—</span>
                                )}
                              </td>

                              <td className="p-3 text-left font-mono tabular-nums">
                                <div className="font-bold text-slate-900 dark:text-white">
                                  {toPersianDigits(formatWithCommas(row.estimatedCostPerUnit))}
                                  <span className="text-[9.5px] font-sans font-normal text-slate-500 mr-1">ریال</span>
                                </div>
                                <div className="text-[10.5px] text-emerald-700 dark:text-emerald-400 font-bold mt-0.5">
                                  مبلغ: {toPersianDigits(formatWithCommas(row.totalEstimatedCost))}
                                </div>
                              </td>

                              <td className="p-3">
                                {row.itemStatus === 'pending' && (
                                  row.isOrderActive ? (
                                    <div className="flex items-center justify-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => handleMarkItemPurchased(row.orderId, row.itemIndex)}
                                        className="flex-1 px-2.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                                      >
                                        <ShoppingBag className="h-3.5 w-3.5 shrink-0" />
                                        <span>ثبت خرید</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => openReceiptConfirmationModal(row)}
                                        className="px-2.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-300 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-600 hover:text-white text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                        title="تایید مستقیم دریافت توسط پرسنل"
                                      >
                                        تحویل
                                      </button>
                                      {row.rawLine.carriedOverFromOrderId && (
                                        <button
                                          type="button"
                                          onClick={() => handleRevertCarriedOverItem(row.orderId, row.lineId)}
                                          className="p-2 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 hover:bg-amber-600 hover:text-white cursor-pointer"
                                          title="برگشت کالای جامانده به لیست اقلام جامانده قبلی"
                                        >
                                          <RotateCcw className="h-3.5 w-3.5" />
                                        </button>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="text-center space-y-1">
                                      <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 flex items-center justify-center gap-1">
                                        <Lock className="h-3 w-3 shrink-0" />
                                        <span>سفارش غیرفعال</span>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => handleTransferBacklogToNewOrder([row])}
                                        className="px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 hover:bg-amber-100 text-[10px] font-bold cursor-pointer whitespace-nowrap"
                                      >
                                        {activeWeeklyOrder ? 'انتقال به سفارش فعال' : 'انتقال به سفارش جدید'}
                                      </button>
                                    </div>
                                  )
                                )}

                                {row.itemStatus === 'purchased' && (
                                  <div className="space-y-1.5">
                                    <div className="text-[10.5px] text-center font-bold text-sky-700 dark:text-sky-400">
                                      خریداری شد {row.purchasedAt ? `(${toPersianDigits(row.purchasedAt)})` : ''}
                                      {!row.isOrderActive && (
                                        <span className="block text-[9.5px] text-amber-700 dark:text-amber-400">
                                          سفارش قبلی · آماده تایید دریافت
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center justify-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => openReceiptConfirmationModal(row)}
                                        className="flex-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                                      >
                                        <UserCheck className="h-3.5 w-3.5 shrink-0" />
                                        <span>تایید دریافت پرسنل</span>
                                      </button>
                                      {row.isOrderActive && (
                                        <button
                                          type="button"
                                          onClick={() => handleRevertItemToPending(row.orderId, row.itemIndex)}
                                          className="p-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-500 hover:text-amber-600 cursor-pointer"
                                          title="بازگشت به در انتظار خرید"
                                        >
                                          <RotateCcw className="h-3.5 w-3.5" />
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                )}

                                {row.itemStatus === 'received' && (() => {
                                  const displayUnit = row.qtyProposed > 0 ? row.orderUnit : (row.orderWeightKg && row.orderWeightKg > 0 ? 'کیلو' : row.unit);
                                  return (
                                  <div className="text-center space-y-1">
                                    <div className="text-[11px] font-extrabold text-emerald-700 dark:text-emerald-400 flex items-center justify-center gap-1">
                                      <Check className="h-3.5 w-3.5 shrink-0" />
                                      <span>
                                        تحویل: {toPersianDigits(row.receivedQty ?? targetQty)} {displayUnit}
                                      </span>
                                    </div>
                                    <div className="text-[10px] text-slate-600 dark:text-slate-400">
                                      تحویل‌گیرنده: <strong>{row.receivedBy || '-'}</strong>
                                      {row.receivedAt ? ` · ${toPersianDigits(row.receivedAt)}` : ''}
                                    </div>
                                    {hasDiscrepancy && (
                                      <div className="text-[10px] font-bold text-rose-700 dark:text-rose-400">
                                        اختلاف با سفارش: {toPersianDigits((row.receivedQty || 0) - targetQty)} {displayUnit}
                                      </div>
                                    )}
                                    {row.rawLine.receivedConsumerPrice && row.rawLine.receivedConsumerPrice > 0 && (
                                      <div className="text-[10px] font-bold text-sky-700 dark:text-sky-300 flex flex-wrap items-center justify-center gap-1">
                                        <span>مصرف‌کننده: <span className="font-mono">{toPersianDigits(formatWithCommas(row.rawLine.receivedConsumerPrice))}</span></span>
                                        {row.rawLine.consumerPriceChanged && (
                                          <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-[9px] font-extrabold">
                                            تغییر قیمت
                                          </span>
                                        )}
                                      </div>
                                    )}
                                    {row.isOrderActive && (
                                      <button
                                        type="button"
                                        onClick={() => openReceiptConfirmationModal(row)}
                                        className="text-[10px] font-bold text-slate-500 hover:text-slate-900 dark:hover:text-white underline cursor-pointer"
                                      >
                                        ویرایش اطلاعات تحویل
                                      </button>
                                    )}
                                  </div>
                                  );
                                })()}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Report Cards */}
                  <div className="lg:hidden space-y-3">
                    {filteredReportRows.map(row => {
                      const pkgSummary = formatCatalogPackagingSummary(row.packageType, row.qtyPerPackage, row.packWeight, row.unit);
                      return (
                      <div
                        key={`${row.orderId}-${row.lineId}`}
                        className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-black text-slate-900 dark:text-white leading-snug whitespace-normal break-words">{row.name}</div>
                            <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                              {row.orderTitle} · {toPersianDigits(row.orderDate)}
                              {!row.isOrderActive && <span className="text-amber-700 dark:text-amber-400 font-bold mr-1">· غیرفعال</span>}
                            </div>
                          </div>
                          <span className="font-mono font-black text-xs text-slate-900 dark:text-white shrink-0 tabular-nums">
                            {row.qtyProposed > 0 ? `${toPersianDigits(row.qtyProposed)} ${row.orderUnit}` : ''}
                            {row.orderWeightKg && row.orderWeightKg > 0
                              ? `${row.qtyProposed > 0 ? ' · ' : ''}${toPersianDigits(row.orderWeightKg)} کیلو`
                              : row.qtyProposed === 0
                              ? '—'
                              : ''}
                          </span>
                        </div>

                        <div className="text-[11px] text-slate-700 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-bold">{row.supplierName}</span>
                          {row.supplierPhone !== 'ثبت نشده' && (
                            <span className="font-mono text-slate-500">· {toPersianDigits(row.supplierPhone)}</span>
                          )}
                          <span className="text-slate-500">
                            · واحد کالا: {row.unit}
                          </span>
                          {pkgSummary && (
                            <span className="text-slate-500">· {pkgSummary}</span>
                          )}
                        </div>

                        {row.rawLine.rowNotes && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-300">
                            توضیح: {row.rawLine.rowNotes}
                          </div>
                        )}

                        <div className="flex items-center justify-between text-[11px] font-mono pt-1.5 border-t border-slate-200 dark:border-slate-800 tabular-nums">
                          <span className="text-slate-500 dark:text-slate-400">
                            فی:{' '}
                            <strong className="text-slate-800 dark:text-slate-200">
                              {toPersianDigits(formatWithCommas(row.estimatedCostPerUnit))}
                            </strong>
                          </span>
                          <span className="text-slate-500 dark:text-slate-400">
                            مبلغ:{' '}
                            <strong className="text-emerald-700 dark:text-emerald-400">
                              {toPersianDigits(formatWithCommas(row.totalEstimatedCost))} ریال
                            </strong>
                          </span>
                        </div>

                        {row.itemStatus === 'pending' && (
                          row.isOrderActive ? (
                            <div className="flex gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => handleMarkItemPurchased(row.orderId, row.itemIndex)}
                                className="flex-1 py-2 rounded-xl bg-sky-600 text-white text-xs font-bold cursor-pointer"
                              >
                                ثبت خرید
                              </button>
                              <button
                                type="button"
                                onClick={() => openReceiptConfirmationModal(row)}
                                className="flex-1 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer"
                              >
                                تایید دریافت
                              </button>
                              {row.rawLine.carriedOverFromOrderId && (
                                <button
                                  type="button"
                                  onClick={() => handleRevertCarriedOverItem(row.orderId, row.lineId)}
                                  className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-500/35 text-amber-800 dark:text-amber-300 text-xs font-bold cursor-pointer"
                                  title="برگشت کالای جامانده به لیست قبلی"
                                >
                                  برگشت جامانده
                                </button>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-2 pt-1">
                              <span className="text-[11px] font-bold text-slate-500 flex items-center gap-1">
                                <Lock className="h-3.5 w-3.5" /> سفارش غیرفعال
                              </span>
                              <button
                                type="button"
                                onClick={() => handleTransferBacklogToNewOrder([row])}
                                className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 text-[11px] font-bold cursor-pointer"
                              >
                                {activeWeeklyOrder ? 'انتقال به سفارش فعال' : 'انتقال به سفارش جدید'}
                              </button>
                            </div>
                          )
                        )}

                        {row.itemStatus === 'purchased' && (
                          <div className="flex gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => openReceiptConfirmationModal(row)}
                              className="flex-1 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold cursor-pointer"
                            >
                              تایید دریافت پرسنل
                            </button>
                            {row.isOrderActive && (
                              <button
                                type="button"
                                onClick={() => handleRevertItemToPending(row.orderId, row.itemIndex)}
                                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-xs font-bold cursor-pointer"
                              >
                                بازگشت
                              </button>
                            )}
                          </div>
                        )}

                        {row.itemStatus === 'received' && (
                          <div className="space-y-1 pt-1">
                            <div className="flex items-center justify-between text-[11px] text-emerald-700 dark:text-emerald-400 font-bold">
                              <span>
                                تحویل: {toPersianDigits(row.receivedQty ?? (row.qtyProposed > 0 ? row.qtyProposed : row.orderWeightKg || 0))}{' '}
                                {row.qtyProposed > 0 ? row.orderUnit : (row.orderWeightKg && row.orderWeightKg > 0 ? 'کیلو' : row.unit)} · {row.receivedBy || '-'}
                              </span>
                              {row.isOrderActive && (
                                <button
                                  type="button"
                                  onClick={() => openReceiptConfirmationModal(row)}
                                  className="underline text-slate-600 dark:text-slate-300 cursor-pointer"
                                >
                                  ویرایش
                                </button>
                              )}
                            </div>
                            {row.rawLine.receivedConsumerPrice && row.rawLine.receivedConsumerPrice > 0 && (
                              <div className="text-[10.5px] font-bold text-sky-700 dark:text-sky-300 flex flex-wrap items-center gap-1.5">
                                <span>قیمت مصرف‌کننده: <span className="font-mono">{toPersianDigits(formatWithCommas(row.rawLine.receivedConsumerPrice))}</span> ریال</span>
                                {row.rawLine.consumerPriceChanged && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 text-[9.5px]">
                                    تغییر قیمت
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}

          {/* VIEW MODE B: GROUPED BY SUPPLIER (BUYER SHOPPING LIST) */}
          {reportViewMode === 'bySupplier' && (
            <div className="space-y-4">
              {groupedReportBySupplier.length === 0 ? (
                <div className="py-12 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs text-slate-500">
                  اقلامی برای نمایش در گروه‌بندی تامین‌کنندگان وجود ندارد.
                </div>
              ) : (
                groupedReportBySupplier.map(group => (
                  <div
                    key={group.supplierKey}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden"
                  >
                    <div className="p-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <Truck className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
                          <h4 className="text-sm font-black text-slate-900 dark:text-white">{group.supplierName}</h4>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            · {toPersianDigits(group.rows.length)} قلم ({toPersianDigits(group.pendingCount)} در انتظار خرید)
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-3 gap-y-1">
                          {group.supplierPhone !== 'ثبت نشده' && (
                            <span className="flex items-center gap-1 font-mono">
                              <Phone className="h-3 w-3" /> {toPersianDigits(group.supplierPhone)}
                            </span>
                          )}
                          {group.supplierAddress !== 'ثبت نشده' && (
                            <span className="flex items-center gap-1">
                              <MapPin className="h-3 w-3" /> {group.supplierAddress}
                            </span>
                          )}
                          {group.supplierBank && (
                            <span className="flex items-center gap-1 font-mono">
                              <CreditCard className="h-3 w-3" /> {group.supplierBank}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="text-left shrink-0">
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400">مجموع برآورد این تامین‌کننده</div>
                        <div className="text-sm font-mono font-black text-emerald-700 dark:text-emerald-400">
                          {toPersianDigits(formatWithCommas(group.totalCost))} ریال
                          {group.totalWeightKg > 0 && (
                            <span className="text-[11px] text-slate-500 mr-2">({toPersianDigits(group.totalWeightKg)} kg)</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="divide-y divide-slate-200 dark:divide-slate-800">
                      {group.rows.map(row => {
                        const pkgSummary = formatCatalogPackagingSummary(row.packageType, row.qtyPerPackage, row.packWeight, row.unit);
                        return (
                        <div
                          key={`${row.orderId}-${row.lineId}`}
                          className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="text-xs font-black text-slate-900 dark:text-white flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="leading-snug whitespace-normal break-words">{row.name}</span>
                              {row.qtyProposed > 0 && (
                                <span className="font-mono font-bold text-rose-700 dark:text-rose-400 tabular-nums">
                                  {toPersianDigits(row.qtyProposed)} {row.orderUnit}
                                </span>
                              )}
                              {row.orderWeightKg && row.orderWeightKg > 0 && (
                                <span className="font-mono font-bold text-sky-700 dark:text-sky-400 tabular-nums">
                                  {toPersianDigits(row.orderWeightKg)} کیلو
                                </span>
                              )}
                            </div>
                            <div className="text-[10.5px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span>{row.orderTitle} ({toPersianDigits(row.orderDate)})</span>
                              <span>· واحد کالا: {row.unit}</span>
                              {pkgSummary && <span>· {pkgSummary}</span>}
                              <span className="font-mono tabular-nums">
                                · فی: {toPersianDigits(formatWithCommas(row.estimatedCostPerUnit))}
                              </span>
                              <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                                · مبلغ: {toPersianDigits(formatWithCommas(row.totalEstimatedCost))} ریال
                              </span>
                            </div>
                            {row.rawLine.rowNotes && (
                              <div className="text-[10.5px] text-slate-600 dark:text-slate-300">
                                توضیح: {row.rawLine.rowNotes}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {row.itemStatus === 'pending' && (
                              row.isOrderActive ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleMarkItemPurchased(row.orderId, row.itemIndex)}
                                    className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold cursor-pointer"
                                  >
                                    ثبت خرید
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openReceiptConfirmationModal(row)}
                                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                                  >
                                    تایید دریافت
                                  </button>
                                  {row.rawLine.carriedOverFromOrderId && (
                                    <button
                                      type="button"
                                      onClick={() => handleRevertCarriedOverItem(row.orderId, row.lineId)}
                                      className="px-2.5 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-500/35 text-amber-800 dark:text-amber-300 hover:bg-amber-600 hover:text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                      title="برگشت کالای جامانده به لیست اقلام جامانده قبلی"
                                    >
                                      <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                                      <span>برگشت جامانده</span>
                                    </button>
                                  )}
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleTransferBacklogToNewOrder([row])}
                                  className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 text-[11px] font-bold cursor-pointer"
                                >
                                  {activeWeeklyOrder ? 'سفارش غیرفعال · انتقال به فعال' : 'سفارش غیرفعال · انتقال به جدید'}
                                </button>
                              )
                            )}
                            {row.itemStatus === 'purchased' && (
                              <button
                                type="button"
                                onClick={() => openReceiptConfirmationModal(row)}
                                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                              >
                                تایید دریافت پرسنل
                              </button>
                            )}
                            {row.itemStatus === 'received' && (
                              <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                                ✓ تحویل {toPersianDigits(row.receivedQty ?? (row.qtyProposed > 0 ? row.qtyProposed : row.orderWeightKg || 0))}{' '}
                                {row.qtyProposed > 0 ? row.orderUnit : (row.orderWeightKg && row.orderWeightKg > 0 ? 'کیلو' : row.unit)} ({row.receivedBy})
                              </span>
                            )}
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3: UNPURCHASED BACKLOG FROM PRIOR REQUESTS ==================== */}
      {activeTab === 'backlog' && (
        <div className="space-y-5">
          <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                <ArrowRightLeft className="h-4.5 w-4.5 text-amber-600 dark:text-amber-400" />
                <span>اقلام خریداری‌نشده و جامانده از لیست‌های درخواست قبلی</span>
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                کالاهایی که در سفارش‌های قبلی هنوز خریداری نشده‌اند اینجا گردآوری می‌شوند تا مسئول خرید آن‌ها را رصد کند یا با یک کلیک به لیست سفارش هفته جدید منتقل نماید.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="flex bg-slate-200/70 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800 gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setBacklogScope('previous');
                    setSelectedBacklogKeys({});
                  }}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer whitespace-nowrap ${
                    backlogScope === 'previous'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  لیست‌های قبلی ({toPersianDigits(previousBacklogRows.length)})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBacklogScope('allPending');
                    setSelectedBacklogKeys({});
                  }}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer whitespace-nowrap ${
                    backlogScope === 'allPending'
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  همه در انتظار خرید ({toPersianDigits(allPendingRows.length)})
                </button>
              </div>

              {displayedBacklogRows.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    handleTransferBacklogToNewOrder(
                      selectedBacklogList.length > 0 ? selectedBacklogList : displayedBacklogRows
                    )
                  }
                  className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer shadow-sm whitespace-nowrap"
                >
                  <ArrowRightLeft className="h-4 w-4 shrink-0" />
                  <span>
                    {selectedBacklogList.length > 0
                      ? `انتقال ${toPersianDigits(selectedBacklogList.length)} قلم انتخابی به ${activeWeeklyOrder ? 'سفارش فعال' : 'سفارش جدید'}`
                      : `انتقال همه (${toPersianDigits(displayedBacklogRows.length)} قلم) به ${activeWeeklyOrder ? 'سفارش فعال جاری' : 'سفارش هفته جدید'}`}
                  </span>
                </button>
              )}
            </div>
          </div>

          {displayedBacklogRows.length === 0 ? (
            <div className="py-14 px-4 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2">
              <CheckCircle className="h-10 w-10 mx-auto text-emerald-500" />
              <div className="text-sm font-black text-slate-800 dark:text-slate-200">
                {backlogScope === 'previous'
                  ? 'هیچ قلم خریداری‌نشده‌ای از لیست‌های درخواست قبلی باقی نمانده است'
                  : 'تمامی اقلام سفارش‌های ثبت‌شده خریداری یا تحویل شده‌اند'}
              </div>
              {backlogScope === 'previous' && allPendingRows.length > 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {toPersianDigits(allPendingRows.length)} قلم در انتظار خرید در جدیدترین سفارش هفته جاری وجود دارد که با انتخاب گزینه «همه در انتظار خرید» قابل مشاهده و انتقال است.
                </p>
              )}
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-slate-900 overflow-x-auto">
              <table className="w-full text-right border-collapse min-w-[900px]">
                <thead>
                  <tr className="bg-slate-100 dark:bg-slate-950 text-slate-700 dark:text-slate-300 text-[11px] font-extrabold border-b border-slate-200 dark:border-slate-800">
                    <th className="p-3 text-center w-[4%]">
                      <input
                        type="checkbox"
                        checked={allDisplayedBacklogSelected}
                        onChange={toggleAllBacklog}
                        className="h-4 w-4 rounded cursor-pointer accent-rose-600"
                        aria-label="انتخاب همه اقلام جامانده"
                      />
                    </th>
                    <th className="p-3 w-[16%]">سفارش مبدا / تاریخ</th>
                    <th className="p-3 w-[22%]">نام کالا</th>
                    <th className="p-3 w-[16%]">تامین‌کننده</th>
                    <th className="p-3 text-center w-[10%]">مقدار و واحد</th>
                    <th className="p-3 text-center w-[9%]">کیلو سفارش</th>
                    <th className="p-3 text-left w-[12%]">فی / مبلغ سفارش</th>
                    <th className="p-3 text-center w-[11%]">اقدام سریع</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                  {displayedBacklogRows.map(row => {
                    const rowKey = `${row.orderId}::${row.lineId}`;
                    const checked = !!selectedBacklogKeys[rowKey];
                    const pkgSummary = formatCatalogPackagingSummary(row.packageType, row.qtyPerPackage, row.packWeight, row.unit);
                    return (
                      <tr
                        key={rowKey}
                        className={`transition-colors ${
                          checked ? 'bg-rose-50/60 dark:bg-rose-500/10' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="p-3 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedBacklogKeys(prev => ({
                                ...prev,
                                [rowKey]: !prev[rowKey]
                              }))
                            }
                            className="h-4 w-4 rounded cursor-pointer accent-rose-600"
                          />
                        </td>
                        <td className="p-3">
                          <div className="font-bold text-slate-900 dark:text-white text-[11.5px]">{row.orderTitle}</div>
                          <div className="text-[10.5px] font-mono text-amber-700 dark:text-amber-400 font-bold mt-0.5">
                            {toPersianDigits(row.orderDate)}
                          </div>
                        </td>
                        <td className="p-3">
                          <div className="font-black text-slate-900 dark:text-white leading-snug whitespace-normal break-words">{row.name}</div>
                          <div className="text-[10.5px] text-slate-500 flex flex-wrap items-center gap-x-1.5 mt-0.5">
                            <span className="font-mono">{row.code}</span>
                            <span>· واحد کالا: {row.unit}</span>
                            {pkgSummary && <span>· {pkgSummary}</span>}
                          </div>
                          {row.rawLine.rowNotes && (
                            <div className="text-[10.5px] text-slate-600 dark:text-slate-300 mt-1">
                              توضیح: {row.rawLine.rowNotes}
                            </div>
                          )}
                        </td>
                        <td className="p-3">
                          <div className="font-bold text-slate-800 dark:text-slate-200">{row.supplierName}</div>
                          {row.supplierPhone !== 'ثبت نشده' && (
                            <div className="text-[10.5px] font-mono text-slate-500">{toPersianDigits(row.supplierPhone)}</div>
                          )}
                        </td>
                        <td className="p-3 text-center font-mono font-black text-slate-900 dark:text-white tabular-nums">
                          {row.qtyProposed > 0 ? (
                            <>
                              {toPersianDigits(row.qtyProposed)}{' '}
                              <span className="font-sans text-[10.5px] font-bold text-slate-500 dark:text-slate-400">{row.orderUnit}</span>
                            </>
                          ) : (
                            <span className="text-slate-400 dark:text-slate-500">—</span>
                          )}
                        </td>
                        <td className="p-3 text-center font-mono font-bold tabular-nums">
                          {row.orderWeightKg && row.orderWeightKg > 0 ? (
                            <span className="text-sky-700 dark:text-sky-400">
                              {toPersianDigits(row.orderWeightKg)} <span className="font-sans text-[10px]">کیلو</span>
                            </span>
                          ) : (
                            <span className="text-slate-400 dark:text-slate-500">—</span>
                          )}
                        </td>
                        <td className="p-3 text-left font-mono tabular-nums">
                          <div className="font-bold text-slate-900 dark:text-white">
                            {toPersianDigits(formatWithCommas(row.estimatedCostPerUnit))}
                          </div>
                          <div className="text-[10.5px] font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                            مبلغ: {toPersianDigits(formatWithCommas(row.totalEstimatedCost))}
                          </div>
                        </td>
                        <td className="p-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleTransferBacklogToNewOrder([row])}
                            className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-rose-600 text-slate-800 dark:text-slate-200 hover:text-white text-[11px] font-bold cursor-pointer whitespace-nowrap transition-colors"
                          >
                            {activeWeeklyOrder ? 'انتقال به فعال' : 'انتقال به جدید'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 4: ARCHIVE & MANAGEMENT OF WEEKLY ORDERS ==================== */}
      {activeTab === 'history' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-slate-50 dark:bg-slate-950 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
            <span className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
              فهرست درخواست‌های سفارش ثبت‌شده (امکان ویرایش کامل، چاپ حواله و حذف)
            </span>
            <div className="relative w-full sm:w-72">
              <span className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                <Search className="h-4 w-4 text-slate-400" />
              </span>
              <input
                type="text"
                placeholder="جستجوی عنوان سفارش، کالا یا تامین‌کننده..."
                value={historySearch}
                onChange={e => setHistorySearch(e.target.value)}
                className="w-full pr-10 pl-3 py-2 border border-slate-300 dark:border-slate-700 rounded-xl text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:border-rose-500"
              />
            </div>
          </div>

          {searchedHistory.length === 0 ? (
            <div className="py-12 text-center bg-slate-50 dark:bg-slate-950 border border-dashed border-slate-300 dark:border-slate-800 rounded-2xl text-slate-500 text-xs">
              هیچ درخواست سفارشی در این دوره ثبت نشده است.
            </div>
          ) : (
            <div className="space-y-4">
              {searchedHistory.map(order => {
                const lines = order.items || [];
                const activeState = orderActiveMap[order.id] || resolveOrderActiveState(order, latestOrderId, todayJalali);
                const pendingCnt = lines.filter(i => resolveLineStatus(i) === 'pending').length;
                const purchasedCnt = lines.filter(i => resolveLineStatus(i) === 'purchased').length;
                const receivedCnt = lines.filter(i => resolveLineStatus(i) === 'received').length;
                const carriedCnt = lines.filter(i => resolveLineStatus(i) === 'carried_over').length;
                const activeCnt = Math.max(1, lines.length - carriedCnt);
                const completionPct = Math.round((receivedCnt / activeCnt) * 100);
                const involvedSupplierNames = Array.from(
                  new Set(
                    lines.map(it => {
                      const sid = resolveOrderRowSupplierId(order, it);
                      return sid && supplierMap[sid] ? supplierMap[sid].name : 'بدون تامین‌کننده';
                    })
                  )
                );
                const computedOrderBill = lines.reduce((sum, it) => {
                  const isProduct = !!it.productId;
                  const refObj = isProduct ? productMap[it.productId!] : rawItemMap[it.rawMaterialId || ''];
                  const unitCost = it.estimatedCostPerUnit || it.lastPurchasePrice || 0;
                  return sum + computeRowOrderTotal(it.qtyProposed, it.orderWeightKg, unitCost, refObj?.unit);
                }, 0);
                const computedOrderWeightKg =
                  Math.round(lines.reduce((sum, it) => sum + (it.orderWeightKg && it.orderWeightKg > 0 ? it.orderWeightKg : 0), 0) * 100) /
                  100;

                return (
                  <div
                    key={order.id}
                    className={`border rounded-2xl p-4 sm:p-5 space-y-4 ${
                      activeState.isActive
                        ? 'bg-slate-50 dark:bg-slate-950 border-emerald-300/70 dark:border-emerald-500/30'
                        : 'bg-slate-50/70 dark:bg-slate-950/70 border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3.5">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-sm font-black text-slate-900 dark:text-white">
                            {order.title || `سفارش تاریخ ${toPersianDigits(order.orderDate)}`}
                          </h4>
                          {activeState.isActive ? (
                            <span className="text-[10.5px] font-extrabold text-emerald-700 dark:text-emerald-400">
                              ● فعال
                            </span>
                          ) : (
                            <span className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1">
                              <Lock className="h-3 w-3 shrink-0" />
                              <span>
                                غیرفعال ({activeState.reason === 'deadline_passed' ? 'پایان مهلت تحویل' : 'ثبت درخواست هفتگی جدید'})
                              </span>
                            </span>
                          )}
                          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                            · وضعیت: <strong className={order.status === 'تکمیل شده' ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}>{order.status}</strong>
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span>تاریخ ثبت: <strong className="font-mono text-slate-700 dark:text-slate-300">{toPersianDigits(order.orderDate)}</strong></span>
                          <span aria-hidden="true">·</span>
                          <span>مهلت تحویل: <strong className="font-mono text-slate-700 dark:text-slate-300">{toPersianDigits(order.expectedDeliveryDate)}</strong></span>
                          {order.requestedBy && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>درخواست‌کننده: <strong className="text-slate-700 dark:text-slate-300">{order.requestedBy}</strong></span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>تامین‌کنندگان: <strong className="text-slate-700 dark:text-slate-300">{involvedSupplierNames.join('، ')}</strong></span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setReportOrderFilter(order.id);
                            setReportStatusFilter(
                              activeState.isActive
                                ? 'pending'
                                : purchasedCnt > 0
                                ? 'purchased'
                                : 'all'
                            );
                            setActiveTab('report');
                          }}
                          className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-bold cursor-pointer"
                        >
                          {activeState.isActive ? 'پیگیری خرید و تحویل' : purchasedCnt > 0 ? 'تایید تحویل اقلام خریداری‌شده' : 'مشاهده گزارش'}
                        </button>
                        {carriedCnt > 0 && (
                          <button
                            type="button"
                            onClick={() => handleRevertArchivedOrderCarryovers(order.id)}
                            className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/35 text-amber-800 dark:text-amber-300 hover:bg-amber-600 hover:text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                            title="بازگرداندن اقلام منتقل‌شده به درخواست بعد و نمایش مجدد در جدول اقلام جامانده از قبل"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>برگشت جاماندگان ({toPersianDigits(carriedCnt)})</span>
                          </button>
                        )}
                        {activeState.isActive ? (
                          <button
                            type="button"
                            onClick={() => handleStartEditOrder(order)}
                            className="px-3 py-2 rounded-xl bg-sky-50 dark:bg-sky-500/10 border border-sky-300 dark:border-sky-500/30 text-sky-800 dark:text-sky-300 hover:bg-sky-600 hover:text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span>ویرایش</span>
                          </button>
                        ) : isAdmin ? (
                          <button
                            type="button"
                            onClick={() => handleOpenReopenOrderModal(order)}
                            className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/35 text-amber-800 dark:text-amber-300 hover:bg-amber-600 hover:text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                            title="بازگرداندن سفارش از حالت فقط‌خواندنی به حالت فعال (ویژه مدیر ارشد)"
                          >
                            <Unlock className="h-3.5 w-3.5" />
                            <span>برگشت از فقط‌خواندنی</span>
                          </button>
                        ) : (
                          <span
                            className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-400 dark:text-slate-500 text-[11px] font-bold flex items-center gap-1"
                            title="سفارش غیرفعال فقط‌خواندنی است"
                          >
                            <Lock className="h-3.5 w-3.5" />
                            <span>فقط‌خواندنی</span>
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => void openConvertOrderModal(order, 'receipt')}
                          className="px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-300 dark:border-emerald-500/35 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-600 hover:text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                          title="ثبت مستقیم رسید انبار رسمی در سیستم یکپارچه انبار و کارتکس"
                        >
                          <ClipboardCheck className="h-3.5 w-3.5" />
                          <span>رسید انبار رسمی</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void openConvertOrderModal(order, 'invoice')}
                          className="px-3 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-300 dark:border-indigo-500/35 text-indigo-800 dark:text-indigo-300 hover:bg-indigo-600 hover:text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                          title="تبدیل سفارش تدارکات به فاکتور خرید رسمی با کلید ضدتکرار و صدور سند حسابداری"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          <span>فاکتور خرید رسمی</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => printOrderProposalSheet(order)}
                          className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Printer className="h-3.5 w-3.5" />
                          <span>چاپ حواله</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTargetOrder(order)}
                          className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-rose-300 dark:border-rose-500/30 text-rose-700 dark:text-rose-400 hover:bg-rose-600 hover:text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
                          title="حذف کامل این سفارش از آرشیو"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>حذف</span>
                        </button>
                      </div>
                    </div>

                    {/* Progress Summary Bar */}
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 gap-2">
                        <div className="flex flex-wrap items-center gap-3 font-bold">
                          <span className="text-emerald-700 dark:text-emerald-400">دریافت‌شده: {toPersianDigits(receivedCnt)}</span>
                          <span className="text-sky-700 dark:text-sky-400">خریداری‌شده: {toPersianDigits(purchasedCnt)}</span>
                          <span className="text-amber-700 dark:text-amber-400">در انتظار: {toPersianDigits(pendingCnt)}</span>
                          {carriedCnt > 0 && <span className="text-slate-500">منتقل‌شده: {toPersianDigits(carriedCnt)}</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-3 font-mono font-black text-slate-900 dark:text-white tabular-nums">
                          {computedOrderWeightKg > 0 && (
                            <span className="text-sky-700 dark:text-sky-400">
                              جمع کیلو: {toPersianDigits(computedOrderWeightKg)}
                            </span>
                          )}
                          <span>
                            جمع کل: {toPersianDigits(formatWithCommas(computedOrderBill))} ریال
                          </span>
                        </div>
                      </div>
                      <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-300"
                          style={{ width: `${Math.min(100, completionPct)}%` }}
                        />
                      </div>
                    </div>

                    {/* Compact Items Table */}
                    <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                      <table className="w-full text-right border-collapse min-w-[780px] text-[11.5px]">
                        <thead>
                          <tr className="bg-slate-100/80 dark:bg-slate-950 text-slate-600 dark:text-slate-400 text-[10.5px] font-bold border-b border-slate-200 dark:border-slate-800">
                            <th className="p-2.5 w-[24%]">کالا</th>
                            <th className="p-2.5 w-[16%]">تامین‌کننده</th>
                            <th className="p-2.5 text-center w-[11%]">مقدار و واحد</th>
                            <th className="p-2.5 text-center w-[10%]">کیلو / تعداد</th>
                            <th className="p-2.5 text-left w-[12%]">فی آخرین قیمت</th>
                            <th className="p-2.5 text-left w-[13%]">مبلغ سفارش</th>
                            <th className="p-2.5 text-center w-[14%]">وضعیت و تحویل</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {lines.map((it, idx) => {
                            const isProduct = !!it.productId;
                            const refObj = isProduct ? productMap[it.productId!] : rawItemMap[it.rawMaterialId || ''];
                            const rowSupId = resolveOrderRowSupplierId(order, it);
                            const sup = rowSupId ? supplierMap[rowSupId] : undefined;
                            const st = resolveLineStatus(it);
                            const unit = refObj?.unit || 'واحد';
                            const displayUnit = it.orderUnit || resolveDefaultOrderUnit(unit, refObj?.packageType);
                            const kgVal = it.orderWeightKg && it.orderWeightKg > 0 ? it.orderWeightKg : undefined;
                            const unitCost = it.estimatedCostPerUnit || it.lastPurchasePrice || 0;
                            const rowTotal = computeRowOrderTotal(it.qtyProposed, kgVal, unitCost, unit);
                            const pkgSummary = formatCatalogPackagingSummary(refObj?.packageType, refObj?.qtyPerPackage, resolveItemPackWeight(refObj), unit);
                            return (
                              <tr key={it.lineId || idx}>
                                <td className="p-2.5">
                                  <div className="font-bold text-slate-900 dark:text-white leading-snug whitespace-normal break-words">
                                    {refObj?.name || 'کالای نامشخص'}
                                  </div>
                                  <div className="text-[10px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-1.5">
                                    <span>واحد کالا: {unit}</span>
                                    {pkgSummary && <span>· {pkgSummary}</span>}
                                  </div>
                                  {it.rowNotes && (
                                    <div className="text-[10px] text-slate-600 dark:text-slate-300 mt-0.5">
                                      توضیح: {it.rowNotes}
                                    </div>
                                  )}
                                </td>
                                <td className="p-2.5 text-slate-700 dark:text-slate-300 font-semibold">
                                  {sup?.name || 'بدون تامین‌کننده'}
                                </td>
                                <td className="p-2.5 text-center font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                                  {it.qtyProposed > 0 ? (
                                    <>
                                      {toPersianDigits(it.qtyProposed)}{' '}
                                      <span className="font-sans text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">{displayUnit}</span>
                                    </>
                                  ) : (
                                    <span className="text-slate-400 dark:text-slate-500">—</span>
                                  )}
                                </td>
                                <td className="p-2.5 text-center font-mono font-bold tabular-nums">
                                  {kgVal ? (
                                    <span className="text-sky-700 dark:text-sky-400">
                                      {toPersianDigits(kgVal)}{' '}
                                      <span className="font-sans text-[10px]">{isCountableUnit(unit) ? 'عدد' : 'کیلو'}</span>
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 dark:text-slate-500">—</span>
                                  )}
                                </td>
                                <td className="p-2.5 text-left font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                                  {toPersianDigits(formatWithCommas(unitCost))}
                                </td>
                                <td className="p-2.5 text-left font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                                  {toPersianDigits(formatWithCommas(rowTotal))} ریال
                                </td>
                                <td className="p-2.5 text-center font-bold">
                                  {st === 'received' && (
                                    <div className="space-y-0.5">
                                      <span className="block text-emerald-700 dark:text-emerald-400">
                                        تحویل {toPersianDigits(it.receivedQty ?? (it.qtyProposed > 0 ? it.qtyProposed : kgVal || 0))} ({it.receivedBy || '-'})
                                      </span>
                                      {it.receivedConsumerPrice && it.receivedConsumerPrice > 0 && (
                                        <span className="block text-[10px] text-sky-700 dark:text-sky-300 font-mono">
                                          مصرف‌کننده: {toPersianDigits(formatWithCommas(it.receivedConsumerPrice))}
                                          {it.consumerPriceChanged ? ' (تغییر)' : ''}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                  {st === 'purchased' && (
                                    <span className="text-sky-700 dark:text-sky-400">خریداری شده</span>
                                  )}
                                  {st === 'pending' && (
                                    <span className="text-amber-700 dark:text-amber-400">در انتظار خرید</span>
                                  )}
                                  {st === 'carried_over' && (
                                    <div className="flex flex-col items-center gap-1">
                                      <span className="text-slate-500">منتقل‌شده به سفارش جدید</span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleRevertArchivedOrderCarryovers(order.id, it.lineId || `idx-${idx}`)
                                        }
                                        className="px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-300/70 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 hover:bg-amber-600 hover:text-white text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors"
                                        title="بازگرداندن این قلم به جدول اقلام جامانده از قبل"
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                        <span>برگشت به جاماندگان</span>
                                      </button>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {order.notes && (
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5">
                        <strong className="text-slate-800 dark:text-slate-200">توضیحات:</strong> {order.notes}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== MODAL 1: STAFF RECEIPT VERIFICATION ==================== */}
      {receiptModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div
            className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4 text-right"
            dir="rtl"
          >
            <div className="flex items-start justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                  <UserCheck className="h-4.5 w-4.5 text-emerald-600 dark:text-emerald-400" />
                  <span>تایید دریافت کالا توسط پرسنل</span>
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {receiptModal.itemName} · {receiptModal.supplierName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceiptModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs flex items-center justify-between gap-2">
              <span className="text-slate-600 dark:text-slate-400">مقدار درخواستی سفارش:</span>
              <strong className="font-mono font-black text-slate-900 dark:text-white tabular-nums">
                {receiptModal.orderQtyLabel}
              </strong>
            </div>

            <form onSubmit={handleConfirmReceiptSubmit} className="space-y-3.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  مقدار واقعی تحویل‌گرفته‌شده ({receiptModal.unit}) *
                </label>
                <input
                  type="number"
                  step="any"
                  min={0.01}
                  required
                  onFocus={handleFocus}
                  value={receiptModal.receivedQty}
                  onChange={e => setReceiptModal({ ...receiptModal, receivedQty: e.target.value })}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono font-black text-center text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
                {(() => {
                  const diff = parseNumber(receiptModal.receivedQty) - receiptModal.qtyProposed;
                  if (diff === 0) {
                    return (
                      <div className="text-[10.5px] font-bold text-emerald-700 dark:text-emerald-400 mt-1">
                        ✓ تطابق کامل با مقدار سفارش داده‌شده
                      </div>
                    );
                  }
                  if (diff < 0) {
                    return (
                      <div className="text-[10.5px] font-bold text-rose-700 dark:text-rose-400 mt-1">
                        کسری تحویل: {toPersianDigits(Math.abs(Math.round(diff * 100) / 100))} {receiptModal.unit} کمتر از سفارش
                      </div>
                    );
                  }
                  return (
                    <div className="text-[10.5px] font-bold text-amber-700 dark:text-amber-400 mt-1">
                      تحویل مازاد: {toPersianDigits(Math.round(diff * 100) / 100)} {receiptModal.unit} بیشتر از سفارش
                    </div>
                  );
                })()}
              </div>

              {receiptModal.linkedResaleProducts.length > 0 && (() => {
                const enteredVal = Math.round(parseNumber(receiptModal.consumerPriceStr));
                const prevPrice = receiptModal.linkedResaleProducts.find(lp => lp.latestConsumerPrice && lp.latestConsumerPrice > 0)?.latestConsumerPrice;
                const allActivePrices: number[] = Array.from(
                  new Set<number>(receiptModal.linkedResaleProducts.flatMap(lp => lp.activePrices))
                );
                return (
                  <div className="p-3.5 rounded-xl bg-sky-50/80 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-500/35 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11.5px] font-black text-sky-900 dark:text-sky-300 flex items-center gap-1.5">
                        <Tag className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                        <span>ثبت / تایید قیمت مصرف‌کننده (محصول بازرگانی)</span>
                      </span>
                    </div>

                    <div className="text-[10.5px] text-slate-700 dark:text-slate-300 space-y-1">
                      <div>
                        محصول متصل:{' '}
                        <strong className="text-slate-900 dark:text-white">
                          {receiptModal.linkedResaleProducts.map(lp => lp.name).join('، ')}
                        </strong>
                      </div>
                      {allActivePrices.length > 0 && (
                        <div>
                          قیمت مصرف‌کننده فعال فعلی:{' '}
                          <strong className="font-mono text-sky-800 dark:text-sky-300">
                            {allActivePrices.map(p => `${toPersianDigits(formatWithCommas(p))} ریال`).join(' / ')}
                          </strong>
                        </div>
                      )}
                      <div>
                        قیمت فروش فعلی سیستم:{' '}
                        <strong className="font-mono text-emerald-700 dark:text-emerald-400">
                          {toPersianDigits(formatWithCommas(receiptModal.linkedResaleProducts[0].salePrice))} ریال
                        </strong>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 mr-1">(به‌صورت خودکار تغییر نمی‌کند)</span>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold text-slate-800 dark:text-slate-200 mb-1">
                        قیمت مصرف‌کننده درج‌شده روی کالا (ریال) *
                      </label>
                      <input
                        type="text"
                        required
                        onFocus={handleFocus}
                        placeholder="مثلاً ۲۵۰,۰۰۰"
                        value={receiptModal.consumerPriceStr}
                        onChange={e => {
                          const raw = parseNumber(e.target.value);
                          setReceiptModal({
                            ...receiptModal,
                            consumerPriceStr: raw > 0 ? formatWithCommas(raw) : '',
                          });
                        }}
                        className="w-full px-3 py-2 rounded-xl border border-sky-300 dark:border-sky-500/40 bg-white dark:bg-slate-950 font-mono font-black text-center text-sm text-sky-900 dark:text-sky-300 focus:outline-none focus:border-sky-500"
                      />
                      {enteredVal > 0 && (
                        <div className="mt-1.5 text-[10.5px] font-bold">
                          {prevPrice && prevPrice > 0 ? (
                            enteredVal === prevPrice ? (
                              <span className="text-emerald-700 dark:text-emerald-400">
                                ✓ تایید قیمت مصرف‌کننده بدون تغییر نسبت به پارت قبلی
                              </span>
                            ) : (
                              <span className="text-amber-700 dark:text-amber-300">
                                تغییر قیمت مصرف‌کننده: {toPersianDigits(formatWithCommas(prevPrice))} ← {toPersianDigits(formatWithCommas(enteredVal))} ریال (پارت جدید ثبت می‌شود)
                              </span>
                            )
                          ) : (
                            <span className="text-sky-700 dark:text-sky-300">
                              ثبت اولیه قیمت مصرف‌کننده در پارت‌های فعال فروشگاه
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {allActivePrices.length > 0 && (
                      <label className="flex items-center gap-2 text-[10.5px] font-semibold text-slate-700 dark:text-slate-300 cursor-pointer select-none pt-0.5">
                        <input
                          type="checkbox"
                          checked={receiptModal.deactivatePreviousConsumerPrices}
                          onChange={e => setReceiptModal({ ...receiptModal, deactivatePreviousConsumerPrices: e.target.checked })}
                          className="rounded border-slate-300 dark:border-slate-700 text-sky-600 h-3.5 w-3.5 cursor-pointer"
                        />
                        <span>موجودی قیمت قبلی در فروشگاه تمام شده است (پارت قبلی غیرفعال شود)</span>
                      </label>
                    )}
                  </div>
                );
              })()}

              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  نام تحویل‌گیرنده (پرسنل انبار / کارگاه) *
                </label>
                <input
                  type="text"
                  required
                  list="procurement-personnel-list"
                  value={receiptModal.receivedBy}
                  onChange={e => setReceiptModal({ ...receiptModal, receivedBy: e.target.value })}
                  placeholder="نام و نام خانوادگی تحویل‌گیرنده..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <ShamsiDatePicker
                  id="receipt-date-picker"
                  label="تاریخ تحویل"
                  value={receiptModal.receivedAt}
                  onChange={val => setReceiptModal({ ...receiptModal, receivedAt: val })}
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 mb-1">
                  توضیحات تحویل / علت مغایرت (اختیاری)
                </label>
                <textarea
                  rows={2}
                  value={receiptModal.receiptNotes}
                  onChange={e => setReceiptModal({ ...receiptModal, receiptNotes: e.target.value })}
                  placeholder="مثال: یک کارتن ناقص تحویل شد یا کیفیت تایید گردید..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                {receiptModal.alreadyReceived && receiptModal.isOrderActive ? (
                  <button
                    type="button"
                    onClick={() => {
                      handleRevertItemToPending(receiptModal.orderId, receiptModal.itemIndex);
                      setReceiptModal(null);
                    }}
                    className="px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs font-bold hover:bg-amber-50 dark:hover:bg-amber-500/10 cursor-pointer"
                  >
                    لغو تایید تحویل
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setReceiptModal(null)}
                    className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    انصراف
                  </button>
                )}

                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer shadow-sm"
                >
                  <CheckCircle className="h-4 w-4" />
                  <span>ثبت تایید دریافت</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL 2: DELETE ORDER CONFIRMATION ==================== */}
      {deleteTargetOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4 text-right"
            dir="rtl"
          >
            <div className="flex items-center gap-2.5 text-rose-600 dark:text-rose-400">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h3 className="text-sm font-black text-slate-900 dark:text-white">حذف درخواست سفارش</h3>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              آیا از حذف کامل سفارش <strong>«{deleteTargetOrder.title || deleteTargetOrder.id}»</strong> شامل{' '}
              <strong>{toPersianDigits((deleteTargetOrder.items || []).length)} ردیف کالا</strong> از آرشیو اطمینان دارید؟ این عملیات قابل بازگشت نیست.
            </p>
            {(deleteTargetOrder.items || []).some(i => resolveLineStatus(i) === 'received') && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-xl px-3 py-2 leading-relaxed">
                توجه: این سفارش دارای اقلام تحویل‌شده است؛ حذف سفارش صرفاً رکورد آن را از آرشیو سفارش‌ها پاک می‌کند و فاکتورهای خرید ثبت‌شده تغییر نمی‌کنند.
              </p>
            )}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setDeleteTargetOrder(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={confirmDeleteOrder}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold cursor-pointer"
              >
                تایید و حذف سفارش
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ==================== MODAL 2.5: ADMIN REOPEN READ-ONLY ORDER ==================== */}
      {reopenTargetOrder && isAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4 text-right"
            dir="rtl"
          >
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-400 shrink-0">
                  <Unlock className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-white">
                    برگشت سفارش از حالت فقط‌خواندنی
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    ویژه مدیر ارشد (Admin)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReopenTargetOrder(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="بستن"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              سفارش <strong>«{reopenTargetOrder.order.title || reopenTargetOrder.order.id}»</strong> شامل{' '}
              <strong>{toPersianDigits((reopenTargetOrder.order.items || []).length)} ردیف کالا</strong> دوباره به حالت{' '}
              <strong className="text-emerald-700 dark:text-emerald-400">فعال و قابل ویرایش</strong> بازمی‌گردد.
            </p>

            {activeWeeklyOrder && activeWeeklyOrder.id !== reopenTargetOrder.order.id && (
              <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-xl px-3 py-2.5 leading-relaxed">
                سفارش فعال فعلی (<strong>{activeWeeklyOrder.title || activeWeeklyOrder.id}</strong>) به‌صورت موقت فقط‌خواندنی می‌شود تا هم‌زمان دو سفارش فعال وجود نداشته باشد؛ هر زمان می‌توانید دوباره آن را نیز از آرشیو فعال کنید.
              </div>
            )}

            <div className="space-y-2">
              <ShamsiDatePicker
                id="reopen-order-deadline"
                label={reopenTargetOrder.deadlinePassed ? 'مهلت تحویل جدید (مهلت قبلی منقضی شده بود)' : 'مهلت تحویل سفارش'}
                value={reopenTargetOrder.nextExpectedDate}
                onChange={val =>
                  setReopenTargetOrder(prev => (prev ? { ...prev, nextExpectedDate: val } : null))
                }
              />
              {reopenTargetOrder.deadlinePassed && (
                <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
                  <span className="text-slate-500 dark:text-slate-400">انتخاب سریع:</span>
                  <button
                    type="button"
                    onClick={() =>
                      setReopenTargetOrder(prev => (prev ? { ...prev, nextExpectedDate: todayJalali } : null))
                    }
                    className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold cursor-pointer"
                  >
                    امروز ({toPersianDigits(todayJalali)})
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setReopenTargetOrder(prev =>
                        prev ? { ...prev, nextExpectedDate: addDaysToJalaliSimple(todayJalali, 6) } : null
                      )
                    }
                    className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold cursor-pointer"
                  >
                    ۶ روز آینده ({toPersianDigits(addDaysToJalaliSimple(todayJalali, 6))})
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setReopenTargetOrder(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={confirmReopenOrder}
                className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
              >
                <Unlock className="h-3.5 w-3.5" />
                <span>تایید و خروج از فقط‌خواندنی</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL 3: QUICK EDIT ITEM PACKAGING ==================== */}
      {quickEditItemModal && (() => {
        const previewQtyPerPkg = parseNumber(quickEditItemModal.qtyPerPackage) || 1;
        const previewPackWeight = parseNumber(quickEditItemModal.packWeight) || 1;
        const qeIsCountable = isCountableUnit(quickEditItemModal.catalogUnit);
        const qeIsKg = isWeightKgUnit(quickEditItemModal.catalogUnit) || !qeIsCountable;
        const previewOrderBasis = qeIsCountable
          ? previewQtyPerPkg
          : Math.round((previewQtyPerPkg * previewPackWeight + Number.EPSILON) * 1000) / 1000;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
            <div
              className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4 text-right"
              dir="rtl"
            >
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-2 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/25 text-rose-600 dark:text-rose-400 shrink-0">
                    <Pencil className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-black text-slate-900 dark:text-white">ویرایش سریع اطلاعات کالا</h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {quickEditItemModal.name} {quickEditItemModal.code ? `(${toPersianDigits(quickEditItemModal.code)})` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setQuickEditItemModal(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="بستن"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <form onSubmit={handleSaveQuickEditItem} className="space-y-3.5">
                <div>
                  <label htmlFor="qe-proc-pkg" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                    واحد خرید کالا
                  </label>
                  <select
                    id="qe-proc-pkg"
                    value={quickEditItemModal.packageType}
                    onChange={e =>
                      setQuickEditItemModal({ ...quickEditItemModal, packageType: e.target.value })
                    }
                    className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-rose-500 cursor-pointer"
                  >
                    {purchaseUnitOptions.map(u => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                    {quickEditItemModal.packageType &&
                      !purchaseUnitOptions.includes(quickEditItemModal.packageType) && (
                        <option value={quickEditItemModal.packageType}>{quickEditItemModal.packageType}</option>
                      )}
                  </select>
                </div>

                <div className={`grid ${qeIsKg ? 'grid-cols-2' : 'grid-cols-1'} gap-3`}>
                  <div>
                    <label htmlFor="qe-proc-qpack" className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                      تعداد / وزن در بسته
                    </label>
                    <input
                      id="qe-proc-qpack"
                      type="text"
                      inputMode="decimal"
                      onFocus={handleFocus}
                      value={toPersianDigits(quickEditItemModal.qtyPerPackage)}
                      onChange={e =>
                        setQuickEditItemModal({ ...quickEditItemModal, qtyPerPackage: toEnglishDigits(e.target.value) })
                      }
                      className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono font-bold text-center text-xs text-slate-900 dark:text-white focus:outline-none focus:border-rose-500"
                      required
                    />
                  </div>

                  {qeIsKg && (
                    <div>
                      <label htmlFor="qe-proc-pack-weight" className="block text-xs font-bold text-amber-700 dark:text-amber-300 mb-1.5">
                        وزن هر بسته
                      </label>
                      <input
                        id="qe-proc-pack-weight"
                        type="text"
                        inputMode="decimal"
                        onFocus={handleFocus}
                        value={toPersianDigits(quickEditItemModal.packWeight)}
                        onChange={e =>
                          setQuickEditItemModal({ ...quickEditItemModal, packWeight: toEnglishDigits(e.target.value) })
                        }
                        className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-500/40 bg-white dark:bg-slate-950 font-mono font-bold text-center text-xs text-slate-900 dark:text-white focus:outline-none focus:border-amber-500"
                        required
                      />
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-sky-200 dark:border-sky-500/30 bg-sky-50 dark:bg-sky-950/30 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-sky-800 dark:text-sky-300">
                    {qeIsCountable ? 'مبنای تعداد سفارش (تعداد / وزن در بسته):' : 'مبنای کیلو سفارش (تعداد / وزن در بسته × وزن بسته):'}
                  </span>
                  <span className="font-mono font-extrabold text-sky-900 dark:text-sky-200 tabular-nums">
                    {toPersianDigits(previewOrderBasis)} {qeIsCountable ? 'عدد' : 'کیلو'} / {quickEditItemModal.packageType || 'بسته'}
                  </span>
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  تغییرات مستقیماً در شناسنامه کالا ذخیره شده و واحد خرید و {qeIsCountable ? 'تعداد سفارش' : 'کیلو سفارش'} در همین فرم به‌صورت آنی بروزرسانی می‌شوند.
                </p>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setQuickEditItemModal(null)}
                    className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    انصراف
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Check className="h-4 w-4" />
                    <span>ذخیره و بروزرسانی</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}
      </div>
      {convertOrderModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                {convertOrderModal.mode === 'receipt' ? (
                  <ClipboardCheck className="h-5 w-5 text-emerald-600" />
                ) : (
                  <FileText className="h-5 w-5 text-indigo-600" />
                )}
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  {convertOrderModal.mode === 'receipt'
                    ? 'تبدیل سفارش تدارکات به رسید انبار رسمی'
                    : 'تبدیل سفارش تدارکات به فاکتور خرید رسمی'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => !convertOrderModal.busy && setConvertOrderModal(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmConvertOrder} className="p-5 space-y-4 text-xs">
              <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-[11px] text-slate-600 dark:text-slate-300">
                سفارش مبدأ: <strong className="text-slate-900 dark:text-white">{convertOrderModal.order.title || convertOrderModal.order.id}</strong>
                {' · '}
                {toPersianDigits((convertOrderModal.order.items || []).length)} قلم
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    انبار مقصد
                  </label>
                  <select
                    value={convertOrderModal.warehouseId}
                    onChange={(e) =>
                      setConvertOrderModal({ ...convertOrderModal, warehouseId: e.target.value })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-bold"
                  >
                    {(erpWarehouses.length > 0
                      ? erpWarehouses
                      : [
                          { id: 'wh_raw', name: 'انبار مواد اولیه' },
                          { id: 'wh_finished', name: 'انبار محصول نهایی' },
                          { id: 'wh_pos', name: 'انبار فروش / فروشگاه' },
                        ]
                    ).map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <ShamsiDatePicker
                    label="تاریخ مؤثر سند"
                    value={convertOrderModal.effectiveDate}
                    onChange={(val) =>
                      setConvertOrderModal({ ...convertOrderModal, effectiveDate: val })
                    }
                  />
                </div>
              </div>

              {convertOrderModal.mode === 'invoice' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      شماره فاکتور فروشنده (اختیاری)
                    </label>
                    <input
                      type="text"
                      value={convertOrderModal.vendorInvoiceNo}
                      onChange={(e) =>
                        setConvertOrderModal({ ...convertOrderModal, vendorInvoiceNo: e.target.value })
                      }
                      placeholder="مثلاً INV-1405-102"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      الگوی ورود به انبار
                    </label>
                    <select
                      value={convertOrderModal.workflowMode}
                      onChange={(e) =>
                        setConvertOrderModal({
                          ...convertOrderModal,
                          workflowMode: e.target.value as PurchaseWorkflowMode,
                        })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-bold"
                    >
                      <option value="combined">فاکتور + رسید انبار همزمان</option>
                      <option value="invoice_only">فقط فاکتور خرید (رسید جداگانه)</option>
                    </select>
                  </div>
                </div>
              )}

              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={convertOrderModal.onlyPurchasedOrReceived}
                    onChange={(e) =>
                      setConvertOrderModal({
                        ...convertOrderModal,
                        onlyPurchasedOrReceived: e.target.checked,
                      })
                    }
                    className="rounded border-slate-400"
                  />
                  <span>فقط اقلام «خریداری‌شده» یا «دریافت‌شده» منتقل شوند</span>
                </label>

                {convertOrderModal.mode === 'invoice' && (
                  <label className="flex items-center gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={convertOrderModal.finalizeImmediately}
                      onChange={(e) =>
                        setConvertOrderModal({
                          ...convertOrderModal,
                          finalizeImmediately: e.target.checked,
                        })
                      }
                      className="rounded border-slate-400"
                    />
                    <span>نهایی‌سازی فوری (صدور خودکار رسید، کارتکس و سند حسابداری)</span>
                  </label>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  disabled={convertOrderModal.busy}
                  onClick={() => setConvertOrderModal(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={convertOrderModal.busy}
                  className={`px-5 py-2 rounded-xl text-white text-xs font-extrabold flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                    convertOrderModal.mode === 'receipt'
                      ? 'bg-emerald-600 hover:bg-emerald-500'
                      : 'bg-indigo-600 hover:bg-indigo-500'
                  }`}
                >
                  <Check className="h-4 w-4" />
                  <span>
                    {convertOrderModal.busy
                      ? 'در حال ثبت...'
                      : convertOrderModal.mode === 'receipt'
                        ? 'ثبت رسید انبار رسمی'
                        : 'ایجاد فاکتور خرید رسمی'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <CopyFromPeriodModal
        open={showCopyModal}
        onClose={() => setShowCopyModal(false)}
        db={db}
        targetPeriodId={activePeriodId}
        section="procurementOrders"
        onUpdateDb={onUpdateDb}
      />
    </div>
  );
}
