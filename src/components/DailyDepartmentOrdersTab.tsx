/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ERP Sub-Module: Daily Production Orders & Department Tracking
 * (سفارش روزانه و پیگیری تولید دپارتمان‌ها)
 *
 * Uses existing project definitions for:
 *  - Products (db.products)
 *  - Product Categories & Departments (db.productCategories -> departmentId -> db.departments)
 *  - Active Period (activePeriodId)
 *  - Shamsi Date Picker (ShamsiDatePicker)
 *  - Unified ERP UI (KpiStrip, UnifiedToolbar, UnifiedModal, ErpButton, EmptyPeriodState, ToastContext)
 *  - Print Engine (printElement)
 */

import React, { useMemo, useState, useEffect } from 'react';
import {
  Plus,
  Trash2,
  Edit,
  Eye,
  Printer,
  XCircle,
  CheckCircle2,
  Clock,
  Play,
  AlertOctagon,
  Save,
  Layers,
  Calendar,
  User as UserIcon,
  ClipboardList,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Building2,
  Receipt,
} from 'lucide-react';
import { allocateNextDocNumber, rewindDocSequenceOnDelete } from '../services/documentNumberingClient';
import type {
  AppDatabase,
  DailyDepartmentOrder,
  DailyDepartmentOrderItem,
  DailyDepartmentOrderOverallStatus,
  DailyDepartmentTrackingRecord,
  DailyProductionDeptStatus,
  Product,
} from '../types';
import {
  toPersianDigits,
  toEnglishDigits,
  formatWithCommas,
  getTodayJalali,
  printElement,
  printThermalReceipt,
  matchPersianString,
} from '../utils/persianUtils';
import { nextSimpleId } from '../utils/simpleId';
import ShamsiDatePicker from './ShamsiDatePicker';
import SearchableSelect from './SearchableSelect';
import {
  KpiStrip,
  UnifiedToolbar,
  UnifiedModal,
  ErpButton,
  EmptyPeriodState,
  ERP_BUTTON_LABELS,
} from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';
import {
  computeApprovedSurplusByDepartment,
  computeDepartmentWasteTotals,
  getLineReturnedWasteEntries,
  getRealOrderItems,
  roundSurplusQty,
} from '../utils/surplusWastePosting';

interface DailyDepartmentOrdersTabProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  activePeriodName?: string;
  currentUserName?: string;
  activeBranchName?: string;
  onOpenCopyFromPeriod?: () => void;
}

const UNASSIGNED_DEPT_ID = 'unassigned';
const UNASSIGNED_DEPT_NAME = 'دپارتمان تعیین‌نشده';

const DEPT_STATUS_META: Record<
  DailyProductionDeptStatus,
  {
    label: string;
    badgeClass: string;
    dotClass: string;
    btnActiveClass: string;
  }
> = {
  pending: {
    label: 'در انتظار',
    badgeClass:
      'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-500/30',
    dotClass: 'bg-amber-500',
    btnActiveClass: 'bg-amber-600 text-white border-amber-600 shadow-xs',
  },
  in_production: {
    label: 'در حال تولید',
    badgeClass:
      'bg-sky-50 dark:bg-sky-500/15 text-sky-800 dark:text-sky-300 border border-sky-300 dark:border-sky-500/30',
    dotClass: 'bg-sky-500',
    btnActiveClass: 'bg-sky-600 text-white border-sky-600 shadow-xs',
  },
  completed: {
    label: 'تکمیل‌شده',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30',
    dotClass: 'bg-emerald-500',
    btnActiveClass: 'bg-emerald-600 text-white border-emerald-600 shadow-xs',
  },
  stopped: {
    label: 'متوقف',
    badgeClass:
      'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-500/30',
    dotClass: 'bg-rose-500',
    btnActiveClass: 'bg-rose-600 text-white border-rose-600 shadow-xs',
  },
};

const OVERALL_STATUS_META: Record<
  DailyDepartmentOrderOverallStatus,
  {
    label: string;
    badgeClass: string;
  }
> = {
  pending: {
    label: 'در انتظار',
    badgeClass: DEPT_STATUS_META.pending.badgeClass,
  },
  in_production: {
    label: 'در حال تولید',
    badgeClass: DEPT_STATUS_META.in_production.badgeClass,
  },
  completed: {
    label: 'تکمیل‌شده',
    badgeClass: DEPT_STATUS_META.completed.badgeClass,
  },
  stopped: {
    label: 'متوقف',
    badgeClass: DEPT_STATUS_META.stopped.badgeClass,
  },
  cancelled: {
    label: 'لغوشده',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-300 dark:border-slate-700 line-through',
  },
};

function escapeHtml(text?: string | number | null): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getNowJalaliTimestamp(): string {
  const today = getTodayJalali();
  const time = new Date().toLocaleTimeString('fa-IR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `${today} - ${toEnglishDigits(time)}`;
}

function normalizeJalaliDate(dateStr?: string): string {
  if (!dateStr) return '';
  const en = toEnglishDigits(String(dateStr)).trim();
  const parts = en.split(/[\/\-]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 3) {
    return `${parts[0].padStart(4, '0')}/${parts[1].padStart(2, '0')}/${parts[2].padStart(2, '0')}`;
  }
  return en;
}

/**
 * Automatically derives the overall order status from the independent department tracking statuses.
 */
export function deriveDailyOrderOverallStatus(
  items: DailyDepartmentOrderItem[],
  departmentTracking: Record<string, DailyDepartmentTrackingRecord>,
  currentStatus?: DailyDepartmentOrderOverallStatus
): DailyDepartmentOrderOverallStatus {
  if (currentStatus === 'cancelled') return 'cancelled';
  const deptIds = Array.from(new Set((items || []).map((it) => it.departmentId || UNASSIGNED_DEPT_ID)));
  if (deptIds.length === 0) return 'pending';

  const statuses: DailyProductionDeptStatus[] = deptIds.map(
    (deptId) => departmentTracking?.[deptId]?.status || 'pending'
  );

  if (statuses.every((s) => s === 'completed')) return 'completed';
  if (statuses.some((s) => s === 'stopped')) return 'stopped';
  if (statuses.some((s) => s === 'in_production' || s === 'completed')) return 'in_production';
  return 'pending';
}

/**
 * Keeps departmentTracking strictly synchronized with the departments present in items.
 */
function syncDepartmentTracking(
  items: DailyDepartmentOrderItem[],
  existing?: Record<string, DailyDepartmentTrackingRecord>
): Record<string, DailyDepartmentTrackingRecord> {
  const next: Record<string, DailyDepartmentTrackingRecord> = {};
  const validLineIdsByDept = new Map<string, Set<string>>();

  for (const it of items) {
    const deptId = it.departmentId || UNASSIGNED_DEPT_ID;
    if (!validLineIdsByDept.has(deptId)) {
      validLineIdsByDept.set(deptId, new Set());
    }
    validLineIdsByDept.get(deptId)!.add(it.lineId);

    if (!next[deptId]) {
      const prev = existing?.[deptId];
      if (prev) {
        const totals = computeDepartmentWasteTotals(prev);
        next[deptId] = {
          ...prev,
          departmentId: deptId,
          departmentName: it.departmentName || prev.departmentName || UNASSIGNED_DEPT_NAME,
          workshopWasteQty: totals.workshopWasteQty,
          returnedWasteQty: totals.returnedWasteQty,
          returnedWasteEntries: totals.uniqueReturnedEntries,
          wasteQty: totals.totalWasteQty,
        };
      } else {
        next[deptId] = {
          departmentId: deptId,
          departmentName: it.departmentName || UNASSIGNED_DEPT_NAME,
          status: 'pending',
          producedQty: 0,
          wasteQty: 0,
          workshopWasteQty: 0,
          returnedWasteQty: 0,
          returnedWasteEntries: [],
          itemProgress: {},
          notes: '',
          stopReason: '',
        };
      }
    }
  }

  // Clean up any stale lineIds inside itemProgress
  for (const [deptId, rec] of Object.entries(next)) {
    const validSet = validLineIdsByDept.get(deptId);
    if (rec.itemProgress && validSet) {
      const cleaned: Record<string, { producedQty: number; wasteQty: number }> = {};
      for (const [lineId, val] of Object.entries(rec.itemProgress)) {
        if (validSet.has(lineId)) {
          cleaned[lineId] = val;
        }
      }
      rec.itemProgress = cleaned;
    }
  }

  return next;
}

interface DraftOrderRow {
  lineId: string;
  productId: string;
  departmentIdOverride?: string;
  requiredQty: string;
  productionNotes: string;
  searchQuery?: string;
}

let draftLineSeq = 1;
function makeLineId(): string {
  draftLineSeq += 1;
  return `ddl-${Date.now().toString(36)}-${draftLineSeq}`;
}

export default function DailyDepartmentOrdersTab({
  db,
  onUpdateDb,
  activePeriodId,
  activePeriodName,
  currentUserName = '',
  activeBranchName = '',
  onOpenCopyFromPeriod,
}: DailyDepartmentOrdersTabProps) {
  const toast = useErpFeedback();
  const todayJalali = useMemo(() => getTodayJalali(), []);
  const resolvedUserName =
    currentUserName.trim() ||
    db.currentUser?.fullName ||
    db.currentUser?.name ||
    db.currentUser?.username ||
    'کاربر سامانه';

  // ==================== MASTER DATA FROM EXISTING PROJECT DEFINITIONS ====================
  const periodDepartments = useMemo(
    () => (db.departments || []).filter((d) => d && (!d.periodId || d.periodId === activePeriodId)),
    [db.departments, activePeriodId]
  );

  const periodCategories = useMemo(
    () => (db.productCategories || []).filter((c) => c && (!c.periodId || c.periodId === activePeriodId)),
    [db.productCategories, activePeriodId]
  );

  const periodProducts = useMemo(
    () =>
      (db.products || [])
        .filter((p) => p && !p.isWip && (!p.periodId || p.periodId === activePeriodId))
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'fa')),
    [db.products, activePeriodId]
  );

  const departmentMap = useMemo(() => {
    const map = new Map<string, string>();
    periodDepartments.forEach((d) => map.set(d.id, d.name));
    return map;
  }, [periodDepartments]);

  const categoryMap = useMemo(() => {
    const map = new Map<string, { name: string; departmentId?: string }>();
    periodCategories.forEach((c) => map.set(c.id, { name: c.name, departmentId: c.departmentId }));
    return map;
  }, [periodCategories]);

  const productMap = useMemo(() => {
    const map = new Map<string, Product>();
    periodProducts.forEach((p) => map.set(p.id, p));
    return map;
  }, [periodProducts]);

  /**
   * Resolves a product's department using existing project links:
   * Product.categoryId -> ProductCategory.departmentId -> Department
   */
  const resolveProductDepartment = (
    product: Product | undefined,
    overrideDeptId?: string
  ): { departmentId: string; departmentName: string; isMappedFromCategory: boolean } => {
    if (product?.categoryId) {
      const cat = categoryMap.get(product.categoryId);
      if (cat?.departmentId) {
        const deptName = departmentMap.get(cat.departmentId);
        if (deptName) {
          return { departmentId: cat.departmentId, departmentName: deptName, isMappedFromCategory: true };
        }
      }
    }
    if (overrideDeptId && overrideDeptId !== UNASSIGNED_DEPT_ID) {
      const overrideName = departmentMap.get(overrideDeptId);
      if (overrideName) {
        return { departmentId: overrideDeptId, departmentName: overrideName, isMappedFromCategory: false };
      }
    }
    return {
      departmentId: UNASSIGNED_DEPT_ID,
      departmentName: UNASSIGNED_DEPT_NAME,
      isMappedFromCategory: false,
    };
  };

  // ==================== ORDERS & FILTERS ====================
  const [selectedDate, setSelectedDate] = useState<string>(todayJalali);
  const [dateScope, setDateScope] = useState<'day' | 'all'>('day');
  const [statusFilter, setStatusFilter] = useState<'all' | DailyDepartmentOrderOverallStatus>('all');
  const [departmentFilter, setDepartmentFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);

  const periodOrders = useMemo(() => {
    return (db.dailyDepartmentOrders || [])
      .filter((o) => {
        if (!o || o.periodId !== activePeriodId) return false;
        const realItems = getRealOrderItems(o.items);
        // Hide legacy phantom orders that ONLY contained synthetic zero-qty returned-surplus lines
        if (realItems.length === 0 && (o.items || []).some((it) => it?.isReturnedSurplusLine)) {
          return false;
        }
        return true;
      })
      .map((o) => {
        const realItems = getRealOrderItems(o.items);
        const syncedTracking = syncDepartmentTracking(realItems, o.departmentTracking);
        const derivedStatus = deriveDailyOrderOverallStatus(realItems, syncedTracking, o.status);
        return {
          ...o,
          items: realItems,
          departmentTracking: syncedTracking,
          status: derivedStatus,
        };
      })
      .sort((a, b) => {
        const da = normalizeJalaliDate(a.date);
        const dbDate = normalizeJalaliDate(b.date);
        if (da !== dbDate) return dbDate.localeCompare(da);
        return (b.orderNumber || b.id).localeCompare(a.orderNumber || a.id);
      });
  }, [db.dailyDepartmentOrders, activePeriodId]);

  // Approved End-of-Day Surplus for the active date scope & department filter (shown as separate report section, never as zero-qty order line)
  const dailyApprovedSurplus = useMemo(
    () =>
      computeApprovedSurplusByDepartment({
        records: db.endOfDaySurplusRecords,
        periodId: activePeriodId,
        date: dateScope === 'day' ? selectedDate : undefined,
        departmentId: departmentFilter,
      }),
    [db.endOfDaySurplusRecords, activePeriodId, dateScope, selectedDate, departmentFilter]
  );

  const filterDepartmentOptions = useMemo(() => {
    const map = new Map<string, string>();
    periodDepartments.forEach((d) => map.set(d.id, d.name));
    periodOrders.forEach((o) =>
      (o.items || []).forEach((it) => {
        if (it.departmentId && !map.has(it.departmentId)) {
          map.set(it.departmentId, it.departmentName || UNASSIGNED_DEPT_NAME);
        }
      })
    );
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [periodDepartments, periodOrders]);

  const dateScopedOrders = useMemo(() => {
    if (dateScope === 'all') return periodOrders;
    const normSel = normalizeJalaliDate(selectedDate);
    return periodOrders.filter((o) => normalizeJalaliDate(o.date) === normSel);
  }, [periodOrders, dateScope, selectedDate]);

  const filteredOrders = useMemo(() => {
    return dateScopedOrders.filter((o) => {
      if (statusFilter !== 'all' && o.status !== statusFilter) return false;
      if (
        departmentFilter !== 'all' &&
        !(o.items || []).some((it) => (it.departmentId || UNASSIGNED_DEPT_ID) === departmentFilter)
      ) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim();
        const hitOrder =
          matchPersianString(o.orderNumber || '', q) ||
          matchPersianString(o.notes || '', q) ||
          matchPersianString(o.date || '', q);
        const hitItem = (o.items || []).some(
          (it) =>
            matchPersianString(it.productName || '', q) ||
            matchPersianString(it.productCode || '', q) ||
            matchPersianString(it.departmentName || '', q) ||
            matchPersianString(it.productionNotes || '', q)
        );
        if (!hitOrder && !hitItem) return false;
      }
      return true;
    });
  }, [dateScopedOrders, statusFilter, departmentFilter, searchQuery]);

  // Daily summary metrics (across active non-cancelled orders in current date scope)
  const dailySummary = useMemo(() => {
    const activeOrders = dateScopedOrders.filter((o) => o.status !== 'cancelled');
    let pendingDepts = 0;
    let inProductionDepts = 0;
    let completedDepts = 0;
    let stoppedDepts = 0;
    let totalPlannedQty = 0;
    let totalProducedQty = 0;
    let totalWasteQty = 0;

    const perDeptMap = new Map<
      string,
      {
        departmentId: string;
        departmentName: string;
        ordersCount: number;
        itemsCount: number;
        plannedQty: number;
        producedQty: number;
        wasteQty: number;
        pending: number;
        in_production: number;
        completed: number;
        stopped: number;
      }
    >();

    for (const order of activeOrders) {
      const deptGroups = new Map<string, { name: string; planned: number; itemsCount: number }>();
      for (const item of order.items || []) {
        const dId = item.departmentId || UNASSIGNED_DEPT_ID;
        const g = deptGroups.get(dId) || {
          name: item.departmentName || UNASSIGNED_DEPT_NAME,
          planned: 0,
          itemsCount: 0,
        };
        g.planned += Number(item.requiredQty) || 0;
        g.itemsCount += 1;
        deptGroups.set(dId, g);
      }

      for (const [deptId, g] of deptGroups.entries()) {
        const tr = order.departmentTracking?.[deptId];
        const st: DailyProductionDeptStatus = tr?.status || 'pending';
        const produced = Number(tr?.producedQty) || 0;
        const waste = computeDepartmentWasteTotals(tr).totalWasteQty;

        totalPlannedQty += g.planned;
        totalProducedQty += produced;
        totalWasteQty = roundSurplusQty(totalWasteQty + waste, 3);

        if (st === 'pending') pendingDepts += 1;
        else if (st === 'in_production') inProductionDepts += 1;
        else if (st === 'completed') completedDepts += 1;
        else if (st === 'stopped') stoppedDepts += 1;

        const agg = perDeptMap.get(deptId) || {
          departmentId: deptId,
          departmentName: g.name,
          ordersCount: 0,
          itemsCount: 0,
          plannedQty: 0,
          producedQty: 0,
          wasteQty: 0,
          pending: 0,
          in_production: 0,
          completed: 0,
          stopped: 0,
        };
        agg.ordersCount += 1;
        agg.itemsCount += g.itemsCount;
        agg.plannedQty += g.planned;
        agg.producedQty += produced;
        agg.wasteQty += waste;
        agg[st] += 1;
        perDeptMap.set(deptId, agg);
      }
    }

    return {
      activeOrdersCount: activeOrders.length,
      cancelledOrdersCount: dateScopedOrders.length - activeOrders.length,
      pendingDepts,
      inProductionDepts,
      completedDepts,
      stoppedDepts,
      totalPlannedQty,
      totalProducedQty,
      totalWasteQty,
      perDepartment: Array.from(perDeptMap.values()).sort((a, b) =>
        a.departmentName.localeCompare(b.departmentName, 'fa')
      ),
    };
  }, [dateScopedOrders]);

  // ==================== CREATE / EDIT ORDER MODAL STATE ====================
  const [formOpen, setFormOpen] = useState(false);
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [formDate, setFormDate] = useState<string>(todayJalali);
  const [formNotes, setFormNotes] = useState<string>('');
  const [formRows, setFormRows] = useState<DraftOrderRow[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const productSelectOptions = useMemo(
    () =>
      periodProducts.map((prod) => {
        const dInfo = resolveProductDepartment(prod);
        const codePart = prod.code ? ` · کد ${toPersianDigits(prod.code)}` : '';
        const unitPart = prod.unit ? ` (${prod.unit})` : '';
        return {
          value: prod.id,
          label: `${prod.name}${unitPart} — ${dInfo.departmentName}`,
          searchText: `${prod.name} ${prod.code || ''} ${dInfo.departmentName} ${prod.unit || ''} ${codePart}`,
        };
      }),
    [periodProducts, categoryMap, departmentMap]
  );

  const departmentFilterSelectOptions = useMemo(
    () => [
      { value: 'all', label: 'همه دپارتمان‌ها', searchText: 'همه دپارتمان ها کل all' },
      ...filterDepartmentOptions.map((d) => ({
        value: d.id,
        label: d.name,
        searchText: d.name,
      })),
    ],
    [filterDepartmentOptions]
  );

  const overrideDepartmentSelectOptions = useMemo(
    () => [
      { value: UNASSIGNED_DEPT_ID, label: UNASSIGNED_DEPT_NAME, searchText: UNASSIGNED_DEPT_NAME },
      ...periodDepartments.map((d) => ({
        value: d.id,
        label: d.name,
        searchText: d.name,
      })),
    ],
    [periodDepartments]
  );

  const openCreateModal = () => {
    setEditingOrderId(null);
    setFormDate(selectedDate || todayJalali);
    setFormNotes('');
    setFormRows([{ lineId: makeLineId(), productId: '', requiredQty: '', productionNotes: '', searchQuery: '' }]);
    setFormError(null);
    setFormOpen(true);
  };

  const openEditModal = (order: DailyDepartmentOrder) => {
    if (order.status === 'cancelled') {
      toast.warning('سفارش لغوشده قابل ویرایش نیست.');
      return;
    }
    setEditingOrderId(order.id);
    setFormDate(order.date || todayJalali);
    setFormNotes(order.notes || '');
    setFormRows(
      getRealOrderItems(order.items).map((it) => ({
        lineId: it.lineId || makeLineId(),
        productId: it.productId,
        departmentIdOverride: it.departmentId,
        requiredQty: String(it.requiredQty),
        productionNotes: it.productionNotes || '',
        searchQuery: it.productName || '',
      }))
    );
    setFormError(null);
    setFormOpen(true);
  };

  const handleAddFormRow = () => {
    setFormRows((prev) => [
      ...prev,
      { lineId: makeLineId(), productId: '', requiredQty: '', productionNotes: '', searchQuery: '' },
    ]);
  };

  const handleRemoveFormRow = (lineId: string) => {
    setFormRows((prev) => (prev.length > 1 ? prev.filter((r) => r.lineId !== lineId) : prev));
  };

  const updateFormRow = (lineId: string, patch: Partial<DraftOrderRow>) => {
    setFormRows((prev) => prev.map((r) => (r.lineId === lineId ? { ...r, ...patch } : r)));
  };

  const generateNextOrderNumber = (dateStr: string): string => {
    const cleanDate = normalizeJalaliDate(dateStr).replace(/\//g, '');
    const prefix = `DPO-${cleanDate}-`;
    const sameDateOrders = (db.dailyDepartmentOrders || []).filter(
      (o) => o && o.periodId === activePeriodId && String(o.orderNumber || '').startsWith(prefix)
    );
    let maxSeq = 0;
    for (const o of sameDateOrders) {
      const tail = String(o.orderNumber || '').slice(prefix.length);
      const n = parseInt(toEnglishDigits(tail), 10);
      if (!isNaN(n) && n > maxSeq) maxSeq = n;
    }
    return `${prefix}${String(maxSeq + 1).padStart(2, '0')}`;
  };

  const handleSaveOrder = async () => {
    const cleanDate = normalizeJalaliDate(formDate);
    if (!cleanDate) {
      setFormError('انتخاب تاریخ سفارش الزامی است.');
      return;
    }
    if (formRows.length === 0) {
      setFormError('حداقل یک ردیف محصول باید برای سفارش ثبت شود.');
      return;
    }

    const builtItems: DailyDepartmentOrderItem[] = [];
    for (let i = 0; i < formRows.length; i++) {
      const row = formRows[i];
      if (!row.productId) {
        setFormError(`در ردیف ${toPersianDigits(i + 1)} انتخاب محصول الزامی است.`);
        return;
      }
      const product = productMap.get(row.productId);
      const qtyNum = Number(toEnglishDigits(row.requiredQty).replace(/,/g, ''));
      if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
        setFormError(`در ردیف ${toPersianDigits(i + 1)} تعداد موردنیاز باید عددی بزرگ‌تر از صفر باشد.`);
        return;
      }

      const resolvedDept = resolveProductDepartment(product, row.departmentIdOverride);
      builtItems.push({
        lineId: row.lineId,
        productId: row.productId,
        productName: product?.name || row.searchQuery || 'محصول',
        productCode: product?.code || '',
        departmentId: resolvedDept.departmentId,
        departmentName: resolvedDept.departmentName,
        requiredQty: qtyNum,
        unit: product?.unit ? String(product.unit) : undefined,
        productionNotes: row.productionNotes.trim() || undefined,
      });
    }

    const nowTs = getNowJalaliTimestamp();
    const allOrders = db.dailyDepartmentOrders || [];

    if (editingOrderId) {
      const existing = allOrders.find((o) => o.id === editingOrderId);
      if (!existing) return;
      const syncedTracking = syncDepartmentTracking(builtItems, existing.departmentTracking);
      const overallStatus = deriveDailyOrderOverallStatus(builtItems, syncedTracking, existing.status);
      const updatedOrder: DailyDepartmentOrder = {
        ...existing,
        date: cleanDate,
        items: builtItems,
        departmentTracking: syncedTracking,
        status: overallStatus,
        notes: formNotes.trim() || undefined,
        updatedBy: resolvedUserName,
        updatedAt: nowTs,
      };
      onUpdateDb({
        ...db,
        dailyDepartmentOrders: allOrders.map((o) => (o.id === editingOrderId ? updatedOrder : o)),
      });
      setSelectedDate(cleanDate);
      setExpandedOrderId(updatedOrder.id);
      setFormOpen(false);
      toast.success(`سفارش روزانه ${toPersianDigits(updatedOrder.orderNumber)} با موفقیت ویرایش شد.`);
    } else {
      const newId = nextSimpleId(allOrders, 'ddo');
      const orderNumber = await allocateNextDocNumber(
        'daily_production_order',
        activePeriodId,
        allOrders.map((o) => o.orderNumber)
      );
      const syncedTracking = syncDepartmentTracking(builtItems, {});
      const newOrder: DailyDepartmentOrder = {
        id: newId,
        orderNumber,
        periodId: activePeriodId,
        date: cleanDate,
        items: builtItems,
        departmentTracking: syncedTracking,
        status: 'pending',
        notes: formNotes.trim() || undefined,
        createdBy: resolvedUserName,
        createdAt: nowTs,
        updatedBy: resolvedUserName,
        updatedAt: nowTs,
      };
      onUpdateDb({
        ...db,
        dailyDepartmentOrders: [newOrder, ...allOrders],
      });
      setSelectedDate(cleanDate);
      setExpandedOrderId(newOrder.id);
      setFormOpen(false);
      toast.success(`سفارش روزانه ${toPersianDigits(orderNumber)} ثبت شد.`);
    }
  };

  // ==================== CANCEL ORDER MODAL STATE ====================
  const [cancelTarget, setCancelTarget] = useState<DailyDepartmentOrder | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('');

  const handleConfirmCancelOrder = () => {
    if (!cancelTarget) return;
    const nowTs = getNowJalaliTimestamp();
    const updatedList = (db.dailyDepartmentOrders || []).map((o) =>
      o.id === cancelTarget.id
        ? {
            ...o,
            status: 'cancelled' as DailyDepartmentOrderOverallStatus,
            cancelReason: cancelReason.trim() || undefined,
            cancelledBy: resolvedUserName,
            cancelledAt: nowTs,
            updatedBy: resolvedUserName,
            updatedAt: nowTs,
          }
        : o
    );
    onUpdateDb({
      ...db,
      dailyDepartmentOrders: updatedList,
    });
    toast.info(`سفارش ${toPersianDigits(cancelTarget.orderNumber)} لغو شد.`);
    setCancelTarget(null);
    setCancelReason('');
  };

  // ==================== DELETE ORDER MODAL STATE ====================
  const [deleteTarget, setDeleteTarget] = useState<DailyDepartmentOrder | null>(null);

  const deleteTargetLinkedSurplusCount = useMemo(() => {
    if (!deleteTarget) return 0;
    return (db.endOfDaySurplusRecords || []).filter(
      (r) => r && r.linkedDailyOrderId === deleteTarget.id
    ).length;
  }, [deleteTarget, db.endOfDaySurplusRecords]);

  const handleConfirmDeleteOrder = () => {
    if (!deleteTarget) return;
    const remainingOrders = (db.dailyDepartmentOrders || []).filter(
      (o) => o.id !== deleteTarget.id
    );
    const updatedSurplusRecords = deleteTargetLinkedSurplusCount > 0
      ? (db.endOfDaySurplusRecords || []).map((r) =>
          r && r.linkedDailyOrderId === deleteTarget.id
            ? { ...r, linkedDailyOrderId: undefined }
            : r
        )
      : db.endOfDaySurplusRecords;

    onUpdateDb({
      ...db,
      dailyDepartmentOrders: remainingOrders,
      ...(deleteTargetLinkedSurplusCount > 0
        ? { endOfDaySurplusRecords: updatedSurplusRecords }
        : {}),
    });

    const remainingPeriodNos = remainingOrders
      .filter((o) => o.periodId === activePeriodId)
      .map((o) => o.orderNumber);
    void rewindDocSequenceOnDelete(
      'daily_production_order',
      activePeriodId,
      deleteTarget.orderNumber,
      remainingPeriodNos
    );

    if (expandedOrderId === deleteTarget.id) {
      setExpandedOrderId(null);
    }
    toast.success(`سفارش تولید ${toPersianDigits(deleteTarget.orderNumber)} با موفقیت حذف شد.`);
    setDeleteTarget(null);
  };

  // ==================== DEPARTMENT TRACKING EDITOR STATE ====================
  // Draft state keyed by `${orderId}::${deptId}` so multiple department cards stay snappy & independent
  const [deptDrafts, setDeptDrafts] = useState<Record<string, DailyDepartmentTrackingRecord>>({});

  // Sync draft when expanding an order
  useEffect(() => {
    if (!expandedOrderId) return;
    const ord = periodOrders.find((o) => o.id === expandedOrderId);
    if (!ord) return;
    setDeptDrafts((prev) => {
      const next = { ...prev };
      const trackingEntries = Object.entries(
        (ord.departmentTracking || {}) as Record<string, DailyDepartmentTrackingRecord>
      );
      for (const [deptId, rec] of trackingEntries) {
        const key = `${ord.id}::${deptId}`;
        if (!next[key]) {
          next[key] = { ...rec, itemProgress: { ...(rec.itemProgress || {}) } };
        }
      }
      return next;
    });
  }, [expandedOrderId, periodOrders]);

  const getDeptDraft = (order: DailyDepartmentOrder, deptId: string): DailyDepartmentTrackingRecord => {
    const key = `${order.id}::${deptId}`;
    if (deptDrafts[key]) return deptDrafts[key];
    return (
      order.departmentTracking?.[deptId] || {
        departmentId: deptId,
        departmentName:
          order.items.find((i) => i.departmentId === deptId)?.departmentName || UNASSIGNED_DEPT_NAME,
        status: 'pending',
        producedQty: 0,
        wasteQty: 0,
        itemProgress: {},
        notes: '',
        stopReason: '',
      }
    );
  };

  const patchDeptDraft = (
    order: DailyDepartmentOrder,
    deptId: string,
    patch: Partial<DailyDepartmentTrackingRecord>
  ) => {
    const key = `${order.id}::${deptId}`;
    const base = getDeptDraft(order, deptId);
    setDeptDrafts((prev) => ({
      ...prev,
      [key]: { ...base, ...patch },
    }));
  };

  const patchItemProgressDraft = (
    order: DailyDepartmentOrder,
    deptId: string,
    lineId: string,
    field: 'producedQty' | 'wasteQty',
    rawVal: string
  ) => {
    const base = getDeptDraft(order, deptId);
    const numVal = Math.max(0, Number(toEnglishDigits(rawVal).replace(/,/g, '')) || 0);
    const nextItemProgress = {
      ...(base.itemProgress || {}),
      [lineId]: {
        producedQty: base.itemProgress?.[lineId]?.producedQty || 0,
        wasteQty: base.itemProgress?.[lineId]?.wasteQty || 0,
        [field]: numVal,
      },
    };
    const deptItems = order.items.filter((i) => (i.departmentId || UNASSIGNED_DEPT_ID) === deptId);
    let sumProduced = 0;
    let sumWorkshopWaste = 0;
    for (const item of deptItems) {
      sumProduced += Number(nextItemProgress[item.lineId]?.producedQty) || 0;
      sumWorkshopWaste += Number(nextItemProgress[item.lineId]?.wasteQty) || 0;
    }
    const baseWasteTotals = computeDepartmentWasteTotals(base);
    const workshopWasteQty = roundSurplusQty(sumWorkshopWaste, 3);
    const returnedWasteQty = baseWasteTotals.returnedWasteQty;
    patchDeptDraft(order, deptId, {
      itemProgress: nextItemProgress,
      producedQty: roundSurplusQty(sumProduced, 3),
      workshopWasteQty,
      returnedWasteQty,
      returnedWasteEntries: baseWasteTotals.uniqueReturnedEntries,
      wasteQty: roundSurplusQty(workshopWasteQty + returnedWasteQty, 3),
    });
  };

  const handleSaveDepartmentTracking = (order: DailyDepartmentOrder, deptId: string) => {
    if (order.status === 'cancelled') {
      toast.warning('برای سفارش لغوشده امکان ثبت وضعیت تولید وجود ندارد.');
      return;
    }
    const draft = getDeptDraft(order, deptId);
    if (draft.status === 'stopped' && !String(draft.stopReason || '').trim()) {
      toast.error('برای وضعیت «متوقف»، ثبت علت توقف الزامی است.');
      return;
    }
    const producedQty = roundSurplusQty(Math.max(0, Number(draft.producedQty) || 0), 3);
    const wasteTotals = computeDepartmentWasteTotals(draft);
    const nowTs = getNowJalaliTimestamp();

    const savedRec: DailyDepartmentTrackingRecord = {
      ...draft,
      departmentId: deptId,
      producedQty,
      workshopWasteQty: wasteTotals.workshopWasteQty,
      returnedWasteQty: wasteTotals.returnedWasteQty,
      returnedWasteEntries: wasteTotals.uniqueReturnedEntries,
      wasteQty: wasteTotals.totalWasteQty,
      notes: draft.notes?.trim() || undefined,
      stopReason: draft.status === 'stopped' ? draft.stopReason?.trim() : undefined,
      updatedBy: resolvedUserName,
      updatedAt: nowTs,
    };

    const nextTrackingMap: Record<string, DailyDepartmentTrackingRecord> = {
      ...(order.departmentTracking || {}),
      [deptId]: savedRec,
    };
    const nextOverallStatus = deriveDailyOrderOverallStatus(order.items, nextTrackingMap, order.status);

    const updatedOrder: DailyDepartmentOrder = {
      ...order,
      departmentTracking: nextTrackingMap,
      status: nextOverallStatus,
      updatedBy: resolvedUserName,
      updatedAt: nowTs,
    };

    onUpdateDb({
      ...db,
      dailyDepartmentOrders: (db.dailyDepartmentOrders || []).map((o) =>
        o.id === order.id ? updatedOrder : o
      ),
    });

    const key = `${order.id}::${deptId}`;
    setDeptDrafts((prev) => ({ ...prev, [key]: savedRec }));
    toast.success(
      `وضعیت دپارتمان «${savedRec.departmentName}» (${DEPT_STATUS_META[savedRec.status].label}) ثبت شد.`
    );
  };

  // ==================== PRINT GENERATORS (USING EXISTING printElement) ====================
  const organizationTitle = activeBranchName
    ? `مجموعه گاتان — ${activeBranchName}`
    : 'مجموعه نان، شیرینی، فینگرفود و کافه گاتان';

  const groupOrderItemsByDepartment = (order: DailyDepartmentOrder) => {
    const groups = new Map<
      string,
      {
        departmentId: string;
        departmentName: string;
        items: DailyDepartmentOrderItem[];
        plannedTotal: number;
      }
    >();
    for (const item of getRealOrderItems(order.items)) {
      const deptId = item.departmentId || UNASSIGNED_DEPT_ID;
      const g = groups.get(deptId) || {
        departmentId: deptId,
        departmentName: item.departmentName || UNASSIGNED_DEPT_NAME,
        items: [],
        plannedTotal: 0,
      };
      g.items.push(item);
      g.plannedTotal += Number(item.requiredQty) || 0;
      groups.set(deptId, g);
    }
    return Array.from(groups.values());
  };

  // Helper to build dedicated Approved Surplus HTML for A4 production reports (NO pack breakdown)
  const buildA4SurplusSectionHtml = (dateStr: string, deptId?: string): string => {
    const agg = computeApprovedSurplusByDepartment({
      records: db.endOfDaySurplusRecords,
      periodId: activePeriodId,
      date: dateStr,
      departmentId: deptId,
    });
    if (agg.groups.length === 0) return '';

    const rowsHtml = agg.groups
      .flatMap((g) =>
        g.products.map(
          (p) => `
          <tr>
            <td style="font-weight:800;">${escapeHtml(p.productName)}</td>
            <td style="text-align:center;">${escapeHtml(g.departmentName)}</td>
            <td style="text-align:center; font-weight:900; color:#be123c; white-space:nowrap;">
              ${toPersianDigits(formatWithCommas(p.totalQty))} ${escapeHtml(p.unit)}
            </td>
          </tr>`
        )
      )
      .join('');

    const totalStr = Object.entries(agg.totalQtyByUnit)
      .map(([u, q]) => `${toPersianDigits(formatWithCommas(q))} ${escapeHtml(u)}`)
      .join(' · ');

    return `
      <div style="margin-top:14px; page-break-inside:avoid; border:1.5px solid #be123c; border-radius:8px; overflow:hidden;">
        <div style="background:#fff1f2; color:#9f1239; padding:6px 10px; display:flex; justify-content:space-between; align-items:center; font-size:11px; font-weight:900; border-bottom:1px solid #fecdd3;">
          <span>مازاد برگشتی پایان روز (${toPersianDigits(dateStr)})</span>
          <span>جمع کل مازاد: ${totalStr}</span>
        </div>
        <table style="margin-bottom:0;">
          <thead>
            <tr>
              <th>نام محصول</th>
              <th style="text-align:center; width:140px;">دپارتمان</th>
              <th style="text-align:center; width:120px;">جمع مازاد برگشتی</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;
  };

  // Helper to build dedicated Approved Surplus HTML for 80mm thermal production tickets (NO pack breakdown)
  const buildThermalSurplusSectionHtml = (dateStr: string, deptId?: string): string => {
    const agg = computeApprovedSurplusByDepartment({
      records: db.endOfDaySurplusRecords,
      periodId: activePeriodId,
      date: dateStr,
      departmentId: deptId,
    });
    if (agg.groups.length === 0) return '';

    const rowsHtml = agg.groups
      .flatMap((g) =>
        g.products.map(
          (p) => `
          <tr>
            <td style="font-weight:800; font-size:9.5px;">${escapeHtml(p.productName)}${!deptId ? ` <span style="font-size:8px; font-weight:600;">(${escapeHtml(g.departmentName)})</span>` : ''}</td>
            <td style="text-align:center; font-weight:900; font-size:10px; white-space:nowrap;">
              ${toPersianDigits(formatWithCommas(p.totalQty))} ${escapeHtml(p.unit)}
            </td>
          </tr>`
        )
      )
      .join('');

    const totalStr = Object.entries(agg.totalQtyByUnit)
      .map(([u, q]) => `${toPersianDigits(formatWithCommas(q))} ${escapeHtml(u)}`)
      .join(' · ');

    return `
      <div class="t-avoid-break" style="margin-top:6px;">
        <div class="t-bar" style="font-size:10px; padding:3px 6px;">مازاد برگشتی پایان روز (${toPersianDigits(dateStr)})</div>
        <table class="t-table" style="margin:3px 0 2px 0;">
          <thead>
            <tr>
              <th>محصول</th>
              <th style="text-align:center;">جمع مازاد</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div style="font-size:9px; font-weight:800; text-align:left;">جمع مازاد: ${totalStr}</div>
      </div>
    `;
  };

  // 1) Print Full Daily Order Summary (All products & all departments)
  const handlePrintFullOrderSummary = (order: DailyDepartmentOrder) => {
    const deptGroups = groupOrderItemsByDepartment(order);
    const overallLabel = OVERALL_STATUS_META[order.status]?.label || order.status;
    const totalPlannedAll = order.items.reduce((s, i) => s + (Number(i.requiredQty) || 0), 0);

    const sectionsHtml = deptGroups
      .map((group) => {
        const tr = order.departmentTracking?.[group.departmentId];
        const trWasteTotals = computeDepartmentWasteTotals(tr);
        const deptStatusLabel = DEPT_STATUS_META[tr?.status || 'pending'].label;
        const rowsHtml = group.items
          .map((item, idx) => {
            const lineProg = tr?.itemProgress?.[item.lineId];
            const lineRetEntries = getLineReturnedWasteEntries(tr, item.lineId, item.productId);
            const lineRetQty = roundSurplusQty(
              lineRetEntries.reduce((s, e) => s + (Number(e.qty) || 0), 0),
              3
            );
            const actualText =
              lineProg && lineProg.producedQty > 0 ? toPersianDigits(formatWithCommas(lineProg.producedQty)) : '';
            const workshopWastePart =
              lineProg && lineProg.wasteQty > 0 ? toPersianDigits(formatWithCommas(lineProg.wasteQty)) : '';
            const retWastePart =
              lineRetQty > 0
                ? `<div style="font-size:8.5px; color:#be123c; font-weight:700;">برگشتی مازاد: ${toPersianDigits(formatWithCommas(lineRetQty))}</div>`
                : '';
            return `
              <tr>
                <td style="text-align:center; width:34px; font-weight:700;">${toPersianDigits(idx + 1)}</td>
                <td style="font-weight:800;">
                  ${escapeHtml(item.productName)}
                  ${item.isReturnedSurplusLine ? `<span style="font-size:8.5px; color:#be123c; background:#fff1f2; border:1px solid #fecdd3; border-radius:4px; padding:1px 4px; margin-right:4px;">برگشتی مازاد پایان روز</span>` : ''}
                  ${item.productCode ? `<div style="font-size:9px; color:#64748b;">کد: ${escapeHtml(toPersianDigits(item.productCode))}</div>` : ''}
                </td>
                <td style="text-align:center; font-weight:900; white-space:nowrap;">
                  ${toPersianDigits(formatWithCommas(item.requiredQty))}${item.unit ? ` ${escapeHtml(item.unit)}` : ''}
                </td>
                <td>${escapeHtml(item.productionNotes || '—')}</td>
                <td style="text-align:center; width:78px; background:#ffffff;">${actualText}</td>
                <td style="text-align:center; width:76px; background:#ffffff;">${workshopWastePart}${retWastePart}</td>
                <td style="text-align:center; width:76px; font-size:9.5px;">${escapeHtml(deptStatusLabel)}</td>
              </tr>
            `;
          })
          .join('');

        return `
          <div style="margin-bottom:14px; page-break-inside:avoid; border:1px solid #cbd5e1; border-radius:8px; overflow:hidden;">
            <div style="background:#0f172a; color:#ffffff; padding:6px 10px; display:flex; justify-content:space-between; align-items:center; font-size:11px; font-weight:800;">
              <span>دپارتمان: ${escapeHtml(group.departmentName)} (${toPersianDigits(group.items.length)} قلم — جمع برنامه‌ریزی: ${toPersianDigits(formatWithCommas(group.plannedTotal))})</span>
              <span>وضعیت: ${escapeHtml(deptStatusLabel)}</span>
            </div>
            <table style="margin-bottom:0;">
              <thead>
                <tr>
                  <th style="text-align:center; width:34px;">ردیف</th>
                  <th>نام محصول</th>
                  <th style="text-align:center; width:95px;">تعداد برنامه‌ریزی‌شده</th>
                  <th>توضیحات / نکته تولید</th>
                  <th style="text-align:center; width:78px;">مقدار واقعی</th>
                  <th style="text-align:center; width:76px;">ضایعات</th>
                  <th style="text-align:center; width:76px;">وضعیت</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
            <div style="padding:6px 10px; background:#f8fafc; border-top:1px solid #e2e8f0; display:flex; flex-wrap:wrap; justify-content:space-between; gap:8px; font-size:10px;">
              <span>جمع تولید واقعی دپارتمان: <strong>${tr?.producedQty ? toPersianDigits(formatWithCommas(tr.producedQty)) : '...............'}</strong></span>
              <span>جمع کل ضایعات: <strong>${trWasteTotals.totalWasteQty ? toPersianDigits(formatWithCommas(trWasteTotals.totalWasteQty)) : '...............'}</strong>${trWasteTotals.returnedWasteQty > 0 ? ` <span style="color:#be123c;">(کارگاه: ${toPersianDigits(formatWithCommas(trWasteTotals.workshopWasteQty))} + برگشتی مازاد: ${toPersianDigits(formatWithCommas(trWasteTotals.returnedWasteQty))})</span>` : ''}</span>
              <span>توضیحات / علت توقف: <strong>${escapeHtml(tr?.stopReason ? `علت توقف: ${tr.stopReason}` : tr?.notes || '........................................')}</strong></span>
              <span>امضاء مسئول دپارتمان: <strong>........................</strong></span>
            </div>
          </div>
        `;
      })
      .join('');

    const html = `
      <div style="margin-bottom:12px; padding:10px 12px; border:1.5px solid #0f172a; border-radius:8px; background:#f8fafc;">
        <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px dashed #cbd5e1; padding-bottom:6px; margin-bottom:6px;">
          <div style="font-size:13px; font-weight:900; color:#0f172a;">${escapeHtml(organizationTitle)}</div>
          <div style="font-size:11px; font-weight:800; color:#0f172a;">شماره سفارش: <span style="font-family:monospace;">${escapeHtml(toPersianDigits(order.orderNumber))}</span></div>
        </div>
        <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:8px; font-size:10.5px;">
          <div>تاریخ سفارش: <strong>${toPersianDigits(order.date)}</strong></div>
          <div>دوره مالی: <strong>${escapeHtml(activePeriodName || activePeriodId)}</strong></div>
          <div>تعداد دپارتمان / قلم: <strong>${toPersianDigits(deptGroups.length)} / ${toPersianDigits(order.items.length)}</strong></div>
          <div>وضعیت کلی: <strong>${escapeHtml(overallLabel)}</strong></div>
        </div>
        <div style="display:flex; justify-content:space-between; margin-top:6px; font-size:10px; color:#475569;">
          <span>ثبت‌کننده: <strong>${escapeHtml(order.createdBy || '—')}</strong></span>
          <span>جمع کل تعداد برنامه‌ریزی‌شده: <strong>${toPersianDigits(formatWithCommas(totalPlannedAll))}</strong></span>
        </div>
        ${
          order.notes
            ? `<div style="margin-top:6px; padding-top:5px; border-top:1px dashed #cbd5e1; font-size:10.5px;"><strong>توضیحات کلی سفارش:</strong> ${escapeHtml(order.notes)}</div>`
            : ''
        }
      </div>

      ${sectionsHtml}

      ${buildA4SurplusSectionHtml(order.date)}

      <div style="margin-top:14px; display:grid; grid-template-columns:repeat(3, 1fr); gap:10px; page-break-inside:avoid;">
        <div style="border:1px solid #94a3b8; border-radius:6px; padding:8px; min-height:68px; text-align:center;">
          <div style="font-weight:800; font-size:10px;">تنظیم‌کننده سفارش روزانه</div>
          <div style="font-size:9px; color:#64748b; margin-top:26px;">نام و امضاء</div>
        </div>
        <div style="border:1px solid #94a3b8; border-radius:6px; padding:8px; min-height:68px; text-align:center;">
          <div style="font-weight:800; font-size:10px;">سرپرست برنامه‌ریزی تولید</div>
          <div style="font-size:9px; color:#64748b; margin-top:26px;">تایید و امضاء</div>
        </div>
        <div style="border:1px solid #94a3b8; border-radius:6px; padding:8px; min-height:68px; text-align:center;">
          <div style="font-weight:800; font-size:10px;">مدیریت کارگاه / کنترل نهایی</div>
          <div style="font-size:9px; color:#64748b; margin-top:26px;">مهر و امضاء</div>
        </div>
      </div>
    `;

    printElement(`خلاصه سفارش روزانه تولید — ${toPersianDigits(order.orderNumber)}`, html);
  };

  // 2) Print Dedicated Single Department Production Sheet
  const handlePrintDepartmentSheet = (order: DailyDepartmentOrder, deptId: string) => {
    const deptItems = (order.items || []).filter((it) => (it.departmentId || UNASSIGNED_DEPT_ID) === deptId);
    if (deptItems.length === 0) return;

    const deptName = deptItems[0].departmentName || UNASSIGNED_DEPT_NAME;
    const tr = order.departmentTracking?.[deptId];
    const trWasteTotals = computeDepartmentWasteTotals(tr);
    const deptStatusLabel = DEPT_STATUS_META[tr?.status || 'pending'].label;
    const totalPlanned = deptItems.reduce((s, i) => s + (Number(i.requiredQty) || 0), 0);

    const rowsHtml = deptItems
      .map((item, idx) => {
        const lineProg = tr?.itemProgress?.[item.lineId];
        const lineRetEntries = getLineReturnedWasteEntries(tr, item.lineId, item.productId);
        const lineRetQty = roundSurplusQty(
          lineRetEntries.reduce((s, e) => s + (Number(e.qty) || 0), 0),
          3
        );
        const actualText =
          lineProg && lineProg.producedQty > 0 ? toPersianDigits(formatWithCommas(lineProg.producedQty)) : '';
        const wasteText =
          lineProg && lineProg.wasteQty > 0 ? toPersianDigits(formatWithCommas(lineProg.wasteQty)) : '';
        const retWasteHtml =
          lineRetQty > 0
            ? `<div style="font-size:8.5px; color:#be123c; font-weight:700;">برگشتی مازاد: ${toPersianDigits(formatWithCommas(lineRetQty))}</div>`
            : '';
        return `
          <tr>
            <td style="text-align:center; width:36px; font-weight:800;">${toPersianDigits(idx + 1)}</td>
            <td style="font-weight:800; font-size:11.5px;">
              ${escapeHtml(item.productName)}
              ${item.isReturnedSurplusLine ? `<span style="font-size:8.5px; color:#be123c; background:#fff1f2; border:1px solid #fecdd3; border-radius:4px; padding:1px 4px; margin-right:4px;">برگشتی مازاد پایان روز</span>` : ''}
              ${item.productCode ? `<div style="font-size:9px; color:#64748b;">کد محصول: ${escapeHtml(toPersianDigits(item.productCode))}</div>` : ''}
            </td>
            <td style="text-align:center; font-weight:900; font-size:12px; white-space:nowrap;">
              ${toPersianDigits(formatWithCommas(item.requiredQty))}${item.unit ? ` ${escapeHtml(item.unit)}` : ''}
            </td>
            <td style="font-size:10.5px;">${escapeHtml(item.productionNotes || '—')}</td>
            <td style="text-align:center; width:88px; height:32px; background:#ffffff;">${actualText}</td>
            <td style="text-align:center; width:84px; height:32px; background:#ffffff;">${wasteText}${retWasteHtml}</td>
            <td style="text-align:center; width:92px; font-size:9.5px; background:#ffffff;">☐ انجام شد</td>
          </tr>
        `;
      })
      .join('');

    const html = `
      <div style="margin-bottom:14px; padding:12px 14px; border:2px solid #0f172a; border-radius:8px; background:#f8fafc;">
        <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1.5px solid #cbd5e1; padding-bottom:8px; margin-bottom:8px;">
          <div>
            <div style="font-size:14px; font-weight:900; color:#0f172a;">${escapeHtml(organizationTitle)}</div>
            <div style="font-size:12px; font-weight:900; color:#0f172a; margin-top:3px;">برگه تولید اختصاصی دپارتمان: ${escapeHtml(deptName)}</div>
          </div>
          <div style="text-align:left; font-size:10.5px;">
            <div>شماره سفارش: <strong style="font-family:monospace; font-size:12px;">${escapeHtml(toPersianDigits(order.orderNumber))}</strong></div>
            <div>تاریخ سفارش: <strong>${toPersianDigits(order.date)}</strong></div>
          </div>
        </div>
        <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:8px; font-size:10.5px;">
          <div>تعداد اقلام دپارتمان: <strong>${toPersianDigits(deptItems.length)} قلم</strong></div>
          <div>جمع تعداد برنامه‌ریزی‌شده: <strong>${toPersianDigits(formatWithCommas(totalPlanned))}</strong></div>
          <div>وضعیت فعلی در سیستم: <strong>${escapeHtml(deptStatusLabel)}</strong></div>
        </div>
        ${
          order.notes
            ? `<div style="margin-top:7px; padding-top:6px; border-top:1px dashed #cbd5e1; font-size:10.5px;"><strong>توضیحات کلی سفارش:</strong> ${escapeHtml(order.notes)}</div>`
            : ''
        }
      </div>

      <table>
        <thead>
          <tr>
            <th style="text-align:center; width:36px;">ردیف</th>
            <th>نام محصول</th>
            <th style="text-align:center; width:105px;">تعداد برنامه‌ریزی‌شده</th>
            <th>توضیحات و نکته تولید</th>
            <th style="text-align:center; width:88px;">مقدار واقعی</th>
            <th style="text-align:center; width:76px;">مقدار ضایعات</th>
            <th style="text-align:center; width:92px;">وضعیت / تیک</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>

      <div style="margin-top:12px; border:1px solid #94a3b8; border-radius:8px; padding:10px 12px; page-break-inside:avoid;">
        <div style="font-weight:900; font-size:11px; margin-bottom:8px; border-bottom:1px dashed #cbd5e1; padding-bottom:4px;">
          گزارش نهایی اجرای دپارتمان ${escapeHtml(deptName)}
        </div>
        <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:10px; font-size:10.5px; margin-bottom:10px;">
          <div>جمع مقدار واقعی تولیدشده: <strong>${tr?.producedQty ? toPersianDigits(formatWithCommas(tr.producedQty)) : '.....................'}</strong></div>
          <div>جمع کل ضایعات: <strong>${trWasteTotals.totalWasteQty ? toPersianDigits(formatWithCommas(trWasteTotals.totalWasteQty)) : '.....................'}</strong>${trWasteTotals.returnedWasteQty > 0 ? `<div style="font-size:9px; color:#be123c;">کارگاه: ${toPersianDigits(formatWithCommas(trWasteTotals.workshopWasteQty))} + برگشتی مازاد: ${toPersianDigits(formatWithCommas(trWasteTotals.returnedWasteQty))}</div>` : ''}</div>
          <div>وضعیت نهایی: <strong>☐ تکمیل‌شده &nbsp; ☐ در حال تولید &nbsp; ☐ متوقف</strong></div>
        </div>
        <div style="font-size:10.5px; line-height:2;">
          <div>توضیحات دپارتمان / علت توقف (در صورت توقف): ${escapeHtml(tr?.stopReason || tr?.notes || '........................................................................................................................................')}</div>
          ${
            tr?.updatedBy
              ? `<div style="font-size:9.5px; color:#64748b;">آخرین ثبت سیستمی: ${escapeHtml(tr.updatedBy)} — ${toPersianDigits(tr.updatedAt || '')}</div>`
              : ''
          }
        </div>
      </div>

      ${buildA4SurplusSectionHtml(order.date, deptId)}

      <div style="margin-top:16px; display:grid; grid-template-columns:repeat(3, 1fr); gap:12px; page-break-inside:avoid;">
        <div style="border:1px solid #94a3b8; border-radius:6px; padding:10px; min-height:74px; text-align:center;">
          <div style="font-weight:800; font-size:10px;">مسئول دپارتمان ${escapeHtml(deptName)}</div>
          <div style="font-size:9px; color:#64748b; margin-top:28px;">نام، تاریخ و امضاء</div>
        </div>
        <div style="border:1px solid #94a3b8; border-radius:6px; padding:10px; min-height:74px; text-align:center;">
          <div style="font-weight:800; font-size:10px;">کنترل کیفیت / تحویل‌گیرنده</div>
          <div style="font-size:9px; color:#64748b; margin-top:28px;">نام و امضاء</div>
        </div>
        <div style="border:1px solid #94a3b8; border-radius:6px; padding:10px; min-height:74px; text-align:center;">
          <div style="font-weight:800; font-size:10px;">سرپرست تولید / مدیریت کارگاه</div>
          <div style="font-size:9px; color:#64748b; margin-top:28px;">تایید و امضاء</div>
        </div>
      </div>
    `;

    printElement(`برگه تولید دپارتمان ${deptName} — ${toPersianDigits(order.orderNumber)}`, html);
  };

  // 3) Print Full Daily Order Summary for 80mm Thermal Receipt Printer (72mm printable width)
  const handlePrintFullOrderThermal = (order: DailyDepartmentOrder) => {
    const deptGroups = groupOrderItemsByDepartment(order);
    const overallLabel = OVERALL_STATUS_META[order.status]?.label || order.status;
    const totalPlannedAll = order.items.reduce((s, i) => s + (Number(i.requiredQty) || 0), 0);
    const nowPrintTs = getNowJalaliTimestamp();

    const sectionsHtml = deptGroups
      .map((group) => {
        const tr = order.departmentTracking?.[group.departmentId];
        const trWasteTotals = computeDepartmentWasteTotals(tr);
        const deptStatusLabel = DEPT_STATUS_META[tr?.status || 'pending'].label;

        const rowsHtml = group.items
          .map((item, idx) => {
            const lineProg = tr?.itemProgress?.[item.lineId];
            const lineRetEntries = getLineReturnedWasteEntries(tr, item.lineId, item.productId);
            const lineRetQty = roundSurplusQty(
              lineRetEntries.reduce((s, e) => s + (Number(e.qty) || 0), 0),
              3
            );
            const actualCell =
              lineProg && lineProg.producedQty > 0
                ? toPersianDigits(formatWithCommas(lineProg.producedQty))
                : '___';
            const wasteVal =
              lineProg && lineProg.wasteQty > 0
                ? toPersianDigits(formatWithCommas(lineProg.wasteQty))
                : '___';
            const subNotes: string[] = [];
            if (item.productionNotes) subNotes.push(`نکته: ${escapeHtml(item.productionNotes)}`);
            if (item.isReturnedSurplusLine) subNotes.push('برگشتی مازاد پایان روز');
            if (lineRetQty > 0) {
              subNotes.push(`برگشتی مازاد: ${toPersianDigits(formatWithCommas(lineRetQty))}`);
            }

            return `
              <tr>
                <td style="text-align:center; width:14px; font-weight:800;">${toPersianDigits(idx + 1)}</td>
                <td>
                  <div style="font-weight:800; font-size:10px; line-height:1.35;">${escapeHtml(item.productName)}</div>
                  ${subNotes.length > 0 ? `<div style="font-size:8.2px; font-weight:700; margin-top:1px;">${subNotes.join(' · ')}</div>` : ''}
                </td>
                <td style="text-align:center; font-weight:900; font-size:10.5px; white-space:nowrap;">
                  ${toPersianDigits(formatWithCommas(item.requiredQty))}${item.unit ? `<div style="font-size:7.8px; font-weight:700;">${escapeHtml(item.unit)}</div>` : ''}
                </td>
                <td style="text-align:center; font-size:9px; white-space:nowrap;">${actualCell}</td>
                <td style="text-align:center; font-size:9px; white-space:nowrap;">${wasteVal}</td>
              </tr>
            `;
          })
          .join('');

        return `
          <div class="t-avoid-break" style="margin-top:6px;">
            <div class="t-bar" style="font-size:10.5px; display:flex; justify-content:space-between; padding:3.5px 6px;">
              <span>${escapeHtml(group.departmentName)}</span>
              <span>${toPersianDigits(group.items.length)} قلم · ${escapeHtml(deptStatusLabel)}</span>
            </div>
            <table class="t-table" style="margin:3px 0 2px 0;">
              <thead>
                <tr>
                  <th style="text-align:center; width:14px;">#</th>
                  <th>محصول</th>
                  <th style="text-align:center;">برنامه</th>
                  <th style="text-align:center;">واقعی</th>
                  <th style="text-align:center;">ضایعات</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
            <div class="t-kv" style="font-size:9px; margin-top:2px;">
              <span>جمع برنامه: <strong>${toPersianDigits(formatWithCommas(group.plannedTotal))}</strong></span>
              <span>واقعی: <strong>${tr?.producedQty ? toPersianDigits(formatWithCommas(tr.producedQty)) : '.....'}</strong> | ضایعات: <strong>${trWasteTotals.totalWasteQty ? toPersianDigits(formatWithCommas(trWasteTotals.totalWasteQty)) : '.....'}</strong></span>
            </div>
            ${
              tr?.stopReason
                ? `<div class="t-box-dashed" style="font-size:8.8px; font-weight:800; margin-top:2px;">علت توقف: ${escapeHtml(tr.stopReason)}</div>`
                : tr?.notes
                ? `<div style="font-size:8.5px; margin-top:1px;">توضیح: ${escapeHtml(tr.notes)}</div>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    const thermalHtml = `
      <div class="t-center">
        <div style="font-size:13px; font-weight:900; letter-spacing:0.3px;">گاتان · GATTAN</div>
        <div style="font-size:9.5px; font-weight:700; margin-top:1px;">${escapeHtml(organizationTitle)}</div>
      </div>
      <div class="t-bar" style="font-size:11px; margin-top:5px;">گزارش کامل سفارش روزانه تولید</div>

      <div class="t-box" style="margin-top:4px; font-size:9.5px;">
        <div class="t-kv"><span>شماره سفارش:</span><strong class="t-mono" style="font-size:10.5px;">${escapeHtml(toPersianDigits(order.orderNumber))}</strong></div>
        <div class="t-kv"><span>تاریخ سفارش:</span><strong>${toPersianDigits(order.date)}</strong></div>
        <div class="t-kv"><span>وضعیت کلی:</span><strong>${escapeHtml(overallLabel)}</strong></div>
        <div class="t-kv"><span>دپارتمان / اقلام:</span><strong>${toPersianDigits(deptGroups.length)} دپارتمان · ${toPersianDigits(order.items.length)} قلم</strong></div>
        <div class="t-kv"><span>جمع کل برنامه:</span><strong style="font-size:10.5px;">${toPersianDigits(formatWithCommas(totalPlannedAll))}</strong></div>
        ${order.createdBy ? `<div class="t-kv"><span>ثبت‌کننده:</span><strong>${escapeHtml(order.createdBy)}</strong></div>` : ''}
      </div>

      ${
        order.notes
          ? `<div class="t-box-dashed" style="margin-top:4px; font-size:9.2px;"><strong>توضیحات سفارش:</strong> ${escapeHtml(order.notes)}</div>`
          : ''
      }

      ${sectionsHtml}

      ${buildThermalSurplusSectionHtml(order.date)}

      <div class="t-divider-double" style="margin-top:7px;"></div>
      <div class="t-kv" style="font-size:9px; margin-top:4px;">
        <span>سرپرست تولید: ..............</span>
        <span>مدیریت کارگاه: ..............</span>
      </div>
      <div class="t-center" style="font-size:8.2px; margin-top:5px;">
        چاپ: ${toPersianDigits(nowPrintTs)}
      </div>
    `;

    printThermalReceipt(`فیش سفارش روزانه — ${toPersianDigits(order.orderNumber)}`, thermalHtml, 80);
  };

  // 4) Print Dedicated Single Department Workshop Ticket for 80mm Thermal Printer
  const handlePrintDepartmentThermal = (order: DailyDepartmentOrder, deptId: string) => {
    const deptItems = (order.items || []).filter((it) => (it.departmentId || UNASSIGNED_DEPT_ID) === deptId);
    if (deptItems.length === 0) return;

    const deptName = deptItems[0].departmentName || UNASSIGNED_DEPT_NAME;
    const tr = order.departmentTracking?.[deptId];
    const trWasteTotals = computeDepartmentWasteTotals(tr);
    const deptStatusLabel = DEPT_STATUS_META[tr?.status || 'pending'].label;
    const totalPlanned = deptItems.reduce((s, i) => s + (Number(i.requiredQty) || 0), 0);
    const nowPrintTs = getNowJalaliTimestamp();

    const rowsHtml = deptItems
      .map((item, idx) => {
        const lineProg = tr?.itemProgress?.[item.lineId];
        const lineRetEntries = getLineReturnedWasteEntries(tr, item.lineId, item.productId);
        const lineRetQty = roundSurplusQty(
          lineRetEntries.reduce((s, e) => s + (Number(e.qty) || 0), 0),
          3
        );
        const actualText =
          lineProg && lineProg.producedQty > 0 ? toPersianDigits(formatWithCommas(lineProg.producedQty)) : '';
        const wasteText =
          lineProg && lineProg.wasteQty > 0 ? toPersianDigits(formatWithCommas(lineProg.wasteQty)) : '';

        return `
          <tr>
            <td style="text-align:center; width:16px; font-weight:900; font-size:10px;">☐</td>
            <td>
              <div style="font-weight:900; font-size:10.5px; line-height:1.35;">${toPersianDigits(idx + 1)}. ${escapeHtml(item.productName)}</div>
              ${item.productCode ? `<div style="font-size:8px; font-weight:700;">کد: ${escapeHtml(toPersianDigits(item.productCode))}</div>` : ''}
              ${item.productionNotes ? `<div style="font-size:8.6px; font-weight:800; margin-top:1px;">▸ ${escapeHtml(item.productionNotes)}</div>` : ''}
              ${item.isReturnedSurplusLine ? `<div style="font-size:8.2px; font-weight:800;">★ برگشتی مازاد پایان روز</div>` : ''}
              ${lineRetQty > 0 ? `<div style="font-size:8.2px; font-weight:800;">برگشتی مازاد: ${toPersianDigits(formatWithCommas(lineRetQty))}</div>` : ''}
            </td>
            <td style="text-align:center; font-weight:900; font-size:12px; white-space:nowrap;">
              ${toPersianDigits(formatWithCommas(item.requiredQty))}${item.unit ? `<div style="font-size:8px; font-weight:700;">${escapeHtml(item.unit)}</div>` : ''}
            </td>
            <td style="text-align:center; width:34px; font-size:9px;">${actualText || '&nbsp;'}</td>
            <td style="text-align:center; width:32px; font-size:9px;">${wasteText || '&nbsp;'}</td>
          </tr>
        `;
      })
      .join('');

    const thermalHtml = `
      <div class="t-center">
        <div style="font-size:12.5px; font-weight:900;">گاتان · فیش تولید دپارتمان</div>
        <div style="font-size:9px; font-weight:700;">${escapeHtml(organizationTitle)}</div>
      </div>

      <div class="t-bar" style="font-size:12.5px; padding:5px 6px; margin-top:4px;">
        دپارتمان: ${escapeHtml(deptName)}
      </div>

      <div class="t-box" style="margin-top:4px; font-size:9.5px;">
        <div class="t-kv"><span>شماره سفارش:</span><strong class="t-mono" style="font-size:10.5px;">${escapeHtml(toPersianDigits(order.orderNumber))}</strong></div>
        <div class="t-kv"><span>تاریخ تولید:</span><strong style="font-size:10.5px;">${toPersianDigits(order.date)}</strong></div>
        <div class="t-kv"><span>تعداد اقلام / جمع:</span><strong>${toPersianDigits(deptItems.length)} قلم · ${toPersianDigits(formatWithCommas(totalPlanned))}</strong></div>
        <div class="t-kv"><span>وضعیت فعلی:</span><strong>${escapeHtml(deptStatusLabel)}</strong></div>
      </div>

      ${
        order.notes
          ? `<div class="t-box-dashed" style="margin-top:4px; font-size:9.2px;"><strong>یادداشت سفارش:</strong> ${escapeHtml(order.notes)}</div>`
          : ''
      }

      <table class="t-table" style="margin-top:5px;">
        <thead>
          <tr>
            <th style="text-align:center; width:16px;">تیک</th>
            <th>نام محصول و نکته تولید</th>
            <th style="text-align:center;">تعداد</th>
            <th style="text-align:center; width:34px;">واقعی</th>
            <th style="text-align:center; width:32px;">ضایعات</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>

      <div class="t-box" style="margin-top:5px; font-size:9.2px;">
        <div class="t-kv"><span>جمع واقعی تولید:</span><strong>${tr?.producedQty ? toPersianDigits(formatWithCommas(tr.producedQty)) : '...............'}</strong></div>
        <div class="t-kv"><span>جمع ضایعات:</span><strong>${trWasteTotals.totalWasteQty ? toPersianDigits(formatWithCommas(trWasteTotals.totalWasteQty)) : '...............'}</strong></div>
        <div style="margin-top:3px; font-weight:800; text-align:center;">☐ تکمیل شد &nbsp;&nbsp; ☐ در حال تولید &nbsp;&nbsp; ☐ متوقف</div>
        ${
          tr?.stopReason || tr?.notes
            ? `<div style="margin-top:3px; border-top:1px dashed #000; padding-top:2px;">توضیح: ${escapeHtml(tr.stopReason || tr.notes || '')}</div>`
            : `<div style="margin-top:4px; border-top:1px dashed #000; padding-top:3px;">یادداشت مسئول: .................................</div>`
        }
      </div>

      ${buildThermalSurplusSectionHtml(order.date, deptId)}

      <div class="t-kv" style="font-size:8.8px; margin-top:6px;">
        <span>مسئول ${escapeHtml(deptName)}: ............</span>
        <span>کنترل کیفیت: ............</span>
      </div>
      <div class="t-center" style="font-size:8px; margin-top:5px;">
        چاپ: ${toPersianDigits(nowPrintTs)}
      </div>
    `;

    printThermalReceipt(`فیش تولید ${deptName} — ${toPersianDigits(order.orderNumber)}`, thermalHtml, 80);
  };

  // ==================== RENDER ====================
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm p-4 sm:p-6 space-y-5 font-sans text-right" dir="rtl">
      {/* KPI Strip */}
      <KpiStrip
        items={[
          {
            label: dateScope === 'day' ? `سفارش‌های تاریخ ${toPersianDigits(selectedDate)}` : 'سفارش‌های فعال دوره',
            value: toPersianDigits(dailySummary.activeOrdersCount),
            sublabel: `جمع برنامه‌ریزی: ${toPersianDigits(formatWithCommas(dailySummary.totalPlannedQty))}`,
            tone: 'default',
          },
          {
            label: 'دپارتمان‌های در انتظار / در تولید',
            value: `${toPersianDigits(dailySummary.pendingDepts)} / ${toPersianDigits(dailySummary.inProductionDepts)}`,
            sublabel: 'در انتظار · در حال تولید',
            tone: dailySummary.inProductionDepts > 0 ? 'info' : 'warning',
          },
          {
            label: 'دپارتمان‌های تکمیل‌شده',
            value: toPersianDigits(dailySummary.completedDepts),
            sublabel: `تولید ثبت‌شده: ${toPersianDigits(formatWithCommas(dailySummary.totalProducedQty))}`,
            tone: 'success',
          },
          {
            label: 'دپارتمان‌های متوقف / ضایعات',
            value: toPersianDigits(dailySummary.stoppedDepts),
            sublabel: `جمع ضایعات: ${toPersianDigits(formatWithCommas(dailySummary.totalWasteQty))}`,
            tone: dailySummary.stoppedDepts > 0 ? 'danger' : 'default',
          },
        ]}
      />

      {/* Daily Date Selector + Scope + Filters */}
      <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-2.5">
            <div className="w-full sm:w-56">
              <ShamsiDatePicker
                id="daily-orders-filter-date"
                label="تاریخ روزانه (شمسی)"
                value={selectedDate}
                onChange={(val) => {
                  setSelectedDate(val);
                  setDateScope('day');
                }}
              />
            </div>

            <div className="flex items-center gap-1.5">
              <ErpButton
                variant={dateScope === 'day' && selectedDate === todayJalali ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => {
                  setSelectedDate(todayJalali);
                  setDateScope('day');
                }}
                icon={<Calendar className="w-3.5 h-3.5" />}
              >
                امروز
              </ErpButton>
              <ErpButton
                variant={dateScope === 'all' ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => setDateScope((prev) => (prev === 'all' ? 'day' : 'all'))}
              >
                {dateScope === 'all' ? 'نمایش کل دوره (فعال)' : 'همه تاریخ‌های دوره'}
              </ErpButton>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[190px]">
              <SearchableSelect
                value={departmentFilter}
                onChange={setDepartmentFilter}
                options={departmentFilterSelectOptions}
                placeholder="همه دپارتمان‌ها"
                searchPlaceholder="جستجوی دپارتمان..."
                emptyText="دپارتمانی یافت نشد."
                className="h-9 text-xs"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 outline-none focus:border-emerald-500"
            >
              <option value="all">همه وضعیت‌ها</option>
              <option value="pending">در انتظار</option>
              <option value="in_production">در حال تولید</option>
              <option value="completed">تکمیل‌شده</option>
              <option value="stopped">متوقف</option>
              <option value="cancelled">لغوشده</option>
            </select>
          </div>
        </div>

        <UnifiedToolbar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="جستجو بر اساس شماره سفارش، محصول، دپارتمان یا توضیحات..."
          hasActiveFilters={
            Boolean(searchQuery.trim()) || statusFilter !== 'all' || departmentFilter !== 'all'
          }
          onClearFilters={() => {
            setSearchQuery('');
            setStatusFilter('all');
            setDepartmentFilter('all');
          }}
          onAdd={openCreateModal}
          addLabel="ثبت سفارش روزانه جدید"
        />
      </div>

      {/* Daily Department Status Board (Shows per-department daily status summary at a glance) */}
      {dailySummary.perDepartment.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>
                خلاصه وضعیت دپارتمان‌ها {dateScope === 'day' ? `در تاریخ ${toPersianDigits(selectedDate)}` : 'در کل دوره'}
              </span>
            </h3>
            {departmentFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setDepartmentFilter('all')}
                className="text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
              >
                حذف فیلتر دپارتمان
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {dailySummary.perDepartment.map((dept) => {
              const isSelected = departmentFilter === dept.departmentId;
              return (
                <button
                  key={dept.departmentId}
                  type="button"
                  onClick={() =>
                    setDepartmentFilter(isSelected ? 'all' : dept.departmentId)
                  }
                  className={`text-right p-3 rounded-xl border transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-50/70 dark:bg-emerald-500/10 border-emerald-400 dark:border-emerald-500/50 shadow-xs'
                      : 'bg-white dark:bg-slate-950/50 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="text-xs font-black text-slate-900 dark:text-white truncate">
                      {dept.departmentName}
                    </span>
                    <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
                      {toPersianDigits(dept.ordersCount)} سفارش · {toPersianDigits(dept.itemsCount)} قلم
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-[10px] font-bold mb-2">
                    {dept.pending > 0 && (
                      <span className={`px-1.5 py-0.5 rounded-md ${DEPT_STATUS_META.pending.badgeClass}`}>
                        در انتظار: {toPersianDigits(dept.pending)}
                      </span>
                    )}
                    {dept.in_production > 0 && (
                      <span className={`px-1.5 py-0.5 rounded-md ${DEPT_STATUS_META.in_production.badgeClass}`}>
                        در تولید: {toPersianDigits(dept.in_production)}
                      </span>
                    )}
                    {dept.completed > 0 && (
                      <span className={`px-1.5 py-0.5 rounded-md ${DEPT_STATUS_META.completed.badgeClass}`}>
                        تکمیل: {toPersianDigits(dept.completed)}
                      </span>
                    )}
                    {dept.stopped > 0 && (
                      <span className={`px-1.5 py-0.5 rounded-md ${DEPT_STATUS_META.stopped.badgeClass}`}>
                        متوقف: {toPersianDigits(dept.stopped)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[10.5px] text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-1.5 tabular-nums">
                    <span>برنامه: <strong className="text-slate-800 dark:text-slate-200">{toPersianDigits(formatWithCommas(dept.plannedQty))}</strong></span>
                    <span>تولید: <strong className="text-emerald-600 dark:text-emerald-400">{toPersianDigits(formatWithCommas(dept.producedQty))}</strong></span>
                    <span>ضایعات: <strong className={dept.wasteQty > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500'}>{toPersianDigits(formatWithCommas(dept.wasteQty))}</strong></span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Dedicated End-of-Day Returned Surplus Summary Section (Never mixed as zero-qty orders) */}
      {dailyApprovedSurplus.groups.length > 0 && (
        <div className="p-3.5 sm:p-4 rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/40 dark:bg-rose-950/15 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
              <h3 className="text-xs sm:text-sm font-black text-rose-900 dark:text-rose-200">
                مازاد برگشتی پایان روز ({dateScope === 'day' ? `تاریخ ${toPersianDigits(selectedDate)}` : 'کل دوره'})
              </h3>
              <span className="px-2 py-0.5 rounded-md bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[10.5px] font-black tabular-nums">
                {(Object.entries(dailyApprovedSurplus.totalQtyByUnit) as [string, number][])
                  .map(([u, q]) => `${toPersianDigits(formatWithCommas(q))} ${u}`)
                  .join(' · ')}
              </span>
            </div>
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => {
                const label = dateScope === 'day' ? selectedDate : activePeriodName || 'کل دوره';
                const body = `
                  <div class="t-center">
                    <div style="font-size:12.5px; font-weight:900;">گاتان · مازاد برگشتی تولید</div>
                    <div style="font-size:9px; font-weight:700;">${escapeHtml(organizationTitle)}</div>
                  </div>
                  ${buildThermalSurplusSectionHtml(
                    dateScope === 'day' ? selectedDate : '',
                    departmentFilter !== 'all' ? departmentFilter : undefined
                  )}
                  <div class="t-center" style="font-size:8px; margin-top:6px;">چاپ: ${toPersianDigits(getNowJalaliTimestamp())}</div>
                `;
                printThermalReceipt(`فیش مازاد تولید — ${toPersianDigits(label)}`, body, 80);
              }}
              icon={<Receipt className="w-3.5 h-3.5" />}
            >
              چاپ فیش مازاد (۸۰mm)
            </ErpButton>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {dailyApprovedSurplus.groups.map((grp) => (
              <div
                key={grp.departmentId}
                className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-rose-200/70 dark:border-rose-800/40 space-y-2"
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-1.5">
                  <span className="text-xs font-black text-slate-900 dark:text-white">
                    دپارتمان {grp.departmentName}
                  </span>
                  <span className="text-[10.5px] font-black text-rose-700 dark:text-rose-300 tabular-nums">
                    {(Object.entries(grp.qtyByUnit) as [string, number][])
                      .map(([u, q]) => `${toPersianDigits(formatWithCommas(q))} ${u}`)
                      .join(' · ')}
                  </span>
                </div>
                <div className="space-y-1">
                  {grp.products.map((p) => (
                    <div
                      key={`${p.productId}-${p.unit}`}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="font-bold text-slate-700 dark:text-slate-200 truncate">
                        {p.productName}
                      </span>
                      <span className="font-black text-rose-600 dark:text-rose-400 tabular-nums shrink-0">
                        {toPersianDigits(formatWithCommas(p.totalQty))} {p.unit}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Orders List & Expandable Department Production Tracking */}
      {filteredOrders.length === 0 ? (
        <EmptyPeriodState
          icon={<ClipboardList className="w-5 h-5" />}
          title={
            periodOrders.length === 0
              ? 'هنوز سفارش روزانه‌ای در این دوره ثبت نشده است'
              : 'سفارش روزانه‌ای مطابق فیلترهای انتخابی یافت نشد'
          }
          description={
            periodOrders.length === 0
              ? 'برای شروع برنامه‌ریزی روزانه دپارتمان‌ها، یک سفارش جدید با محصولات موردنیاز ثبت کنید.'
              : 'تاریخ یا فیلتر وضعیت و دپارتمان را تغییر دهید یا سفارش روزانه جدیدی برای این تاریخ ثبت کنید.'
          }
          onAdd={openCreateModal}
          addLabel="ثبت سفارش روزانه جدید"
          onCopyFromPeriod={periodOrders.length === 0 ? onOpenCopyFromPeriod : undefined}
        />
      ) : (
        <div className="space-y-3">
          {filteredOrders.map((order) => {
            const isExpanded = expandedOrderId === order.id;
            const deptGroups = groupOrderItemsByDepartment(order);
            const totalPlanned = order.items.reduce((s, i) => s + (Number(i.requiredQty) || 0), 0);
            const trackingValues = Object.values(
              (order.departmentTracking || {}) as Record<string, DailyDepartmentTrackingRecord>
            );
            const totalProduced = trackingValues.reduce(
              (s, tr) => s + (Number(tr.producedQty) || 0),
              0
            );
            const totalWaste = trackingValues.reduce(
              (s, tr) => s + (Number(tr.wasteQty) || 0),
              0
            );
            const overallMeta = OVERALL_STATUS_META[order.status] || OVERALL_STATUS_META.pending;

            return (
              <div
                key={order.id}
                className={`rounded-2xl border transition-all overflow-hidden ${
                  order.status === 'cancelled'
                    ? 'bg-slate-50/70 dark:bg-slate-950/40 border-slate-200 dark:border-slate-800/70 opacity-80'
                    : order.status === 'stopped'
                    ? 'bg-white dark:bg-slate-900 border-rose-300 dark:border-rose-500/40 shadow-xs'
                    : isExpanded
                    ? 'bg-white dark:bg-slate-900 border-emerald-400 dark:border-emerald-500/50 shadow-md'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                {/* Order Summary Row */}
                <div className="p-4 flex flex-col gap-3">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                        className="inline-flex items-center gap-1.5 text-sm font-black text-slate-900 dark:text-white hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer"
                      >
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                        )}
                        <span className="font-mono">{toPersianDigits(order.orderNumber)}</span>
                      </button>

                      <span className={`px-2.5 py-0.5 rounded-lg text-[11px] font-extrabold ${overallMeta.badgeClass}`}>
                        {overallMeta.label}
                      </span>

                      <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 rounded-lg">
                        <Calendar className="w-3.5 h-3.5 text-slate-400" />
                        {toPersianDigits(order.date)}
                      </span>

                      <span className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold">
                        {toPersianDigits(deptGroups.length)} دپارتمان · {toPersianDigits(order.items.length)} قلم · جمع برنامه:{' '}
                        <strong className="text-slate-800 dark:text-slate-200 tabular-nums">
                          {toPersianDigits(formatWithCommas(totalPlanned))}
                        </strong>
                      </span>
                    </div>

                    {/* Order Actions */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ErpButton
                        variant={isExpanded ? 'primary' : 'secondary'}
                        size="sm"
                        onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                        icon={<Eye className="w-3.5 h-3.5" />}
                      >
                        {isExpanded ? 'بستن پیگیری' : 'مشاهده و پیگیری دپارتمان‌ها'}
                      </ErpButton>
                      <ErpButton
                        variant="secondary"
                        size="sm"
                        onClick={() => handlePrintFullOrderThermal(order)}
                        icon={<Receipt className="w-3.5 h-3.5" />}
                        title="چاپ فیش کامل سفارش روی فیش‌پرینتر ۸۰ میلیمتری"
                      >
                        چاپ فیش (۸۰mm)
                      </ErpButton>
                      <ErpButton
                        variant="secondary"
                        size="sm"
                        onClick={() => handlePrintFullOrderSummary(order)}
                        icon={<Printer className="w-3.5 h-3.5" />}
                        title="چاپ کامل سفارش در قالب A4"
                      >
                        چاپ A4
                      </ErpButton>
                      {order.status !== 'cancelled' && (
                        <>
                          <ErpButton
                            variant="secondary"
                            size="sm"
                            onClick={() => openEditModal(order)}
                            icon={<Edit className="w-3.5 h-3.5" />}
                            title="ویرایش سفارش"
                          >
                            ویرایش
                          </ErpButton>
                          <ErpButton
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              setCancelTarget(order);
                              setCancelReason('');
                            }}
                            icon={<XCircle className="w-3.5 h-3.5" />}
                            title="لغو سفارش"
                          >
                            لغو
                          </ErpButton>
                        </>
                      )}
                      <ErpButton
                        variant="danger"
                        size="sm"
                        onClick={() => setDeleteTarget(order)}
                        icon={<Trash2 className="w-3.5 h-3.5" />}
                        title="حذف سفارش تولید"
                      >
                        حذف
                      </ErpButton>
                    </div>
                  </div>

                  {/* Independent Department Status Chips Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {deptGroups.map((g) => {
                        const tr = order.departmentTracking?.[g.departmentId];
                        const st: DailyProductionDeptStatus = tr?.status || 'pending';
                        const meta = DEPT_STATUS_META[st];
                        return (
                          <button
                            key={g.departmentId}
                            type="button"
                            onClick={() => setExpandedOrderId(order.id)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-opacity hover:opacity-85 ${meta.badgeClass}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
                            <span>{g.departmentName}:</span>
                            <span className="font-black">{meta.label}</span>
                            <span className="opacity-75 text-[10px]">
                              ({toPersianDigits(g.items.length)} قلم)
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      <span>
                        تولیدشده:{' '}
                        <strong className="text-emerald-600 dark:text-emerald-400">
                          {toPersianDigits(formatWithCommas(totalProduced))}
                        </strong>
                      </span>
                      <span>
                        ضایعات:{' '}
                        <strong className={totalWaste > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-600 dark:text-slate-300'}>
                          {toPersianDigits(formatWithCommas(totalWaste))}
                        </strong>
                      </span>
                      {order.createdBy && (
                        <span className="inline-flex items-center gap-1">
                          <UserIcon className="w-3 h-3" />
                          ثبت: {order.createdBy}
                        </span>
                      )}
                    </div>
                  </div>

                  {order.notes && (
                    <div className="text-[11px] text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/50 rounded-lg px-3 py-1.5 border border-slate-100 dark:border-slate-800">
                      <strong className="text-slate-700 dark:text-slate-200">توضیحات سفارش: </strong>
                      {order.notes}
                    </div>
                  )}

                  {order.status === 'cancelled' && (
                    <div className="text-[11px] text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/30 rounded-lg px-3 py-1.5 border border-rose-200 dark:border-rose-800/50">
                      <strong>سفارش لغو شده است</strong>
                      {order.cancelReason ? ` — علت لغو: ${order.cancelReason}` : ''}
                      {order.cancelledBy ? ` (توسط ${order.cancelledBy} در ${toPersianDigits(order.cancelledAt || '')})` : ''}
                    </div>
                  )}
                </div>

                {/* Expanded Department-by-Department Tracking Panel */}
                {isExpanded && (
                  <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-xs font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                        <Layers className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        <span>پیگیری تولید به تفکیک دپارتمان‌ها (وضعیت هر دپارتمان مستقل است)</span>
                      </div>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        وضعیت کلی سفارش به‌صورت خودکار از وضعیت دپارتمان‌ها محاسبه می‌شود.
                      </span>
                    </div>

                    <div className="space-y-4">
                      {deptGroups.map((group) => {
                        const savedTrack = order.departmentTracking?.[group.departmentId];
                        const draft = getDeptDraft(order, group.departmentId);
                        const savedMeta = DEPT_STATUS_META[savedTrack?.status || 'pending'];
                        const progressPct =
                          group.plannedTotal > 0
                            ? Math.min(100, Math.round(((Number(draft.producedQty) || 0) / group.plannedTotal) * 100))
                            : 0;
                        const isCancelled = order.status === 'cancelled';

                        return (
                          <div
                            key={group.departmentId}
                            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs"
                          >
                            {/* Department Card Header */}
                            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-black text-slate-900 dark:text-white">
                                  دپارتمان {group.departmentName}
                                </span>
                                <span className={`px-2 py-0.5 rounded-lg text-[11px] font-extrabold ${savedMeta.badgeClass}`}>
                                  {savedMeta.label}
                                </span>
                                <span className="text-[11px] text-slate-500 dark:text-slate-400 font-semibold tabular-nums">
                                  ({toPersianDigits(group.items.length)} قلم · جمع موردنیاز: {toPersianDigits(formatWithCommas(group.plannedTotal))})
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                <ErpButton
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => handlePrintDepartmentThermal(order, group.departmentId)}
                                  icon={<Receipt className="w-3.5 h-3.5" />}
                                  title="چاپ فیش اختصاصی این دپارتمان برای فیش‌پرینتر ۸۰ میلیمتری"
                                >
                                  چاپ فیش دپارتمان (۸۰mm)
                                </ErpButton>
                                <ErpButton
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => handlePrintDepartmentSheet(order, group.departmentId)}
                                  icon={<Printer className="w-3.5 h-3.5" />}
                                  title="چاپ برگه این دپارتمان در قالب A4"
                                >
                                  برگه A4
                                </ErpButton>
                              </div>
                            </div>

                            {/* Department Items Table */}
                            <div className="overflow-x-auto">
                              <table className="w-full text-xs">
                                <thead className="bg-slate-50/80 dark:bg-slate-800/30 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                                  <tr>
                                    <th className="py-2.5 px-3 text-center w-10">#</th>
                                    <th className="py-2.5 px-3 text-right">محصول</th>
                                    <th className="py-2.5 px-3 text-center">تعداد موردنیاز</th>
                                    <th className="py-2.5 px-3 text-right">توضیحات / نکته تولید</th>
                                    <th className="py-2.5 px-3 text-center w-28">تولیدشده ردیف</th>
                                    <th className="py-2.5 px-3 text-center w-28">ضایعات ردیف</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                  {group.items.map((item, idx) => {
                                    const lineProg = draft.itemProgress?.[item.lineId];
                                    const lineReturnedEntries = getLineReturnedWasteEntries(
                                      draft,
                                      item.lineId,
                                      item.productId
                                    );
                                    const lineReturnedQty = roundSurplusQty(
                                      lineReturnedEntries.reduce((s, e) => s + (Number(e.qty) || 0), 0),
                                      3
                                    );
                                    return (
                                      <tr key={item.lineId} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/20">
                                        <td className="py-2.5 px-3 text-center text-slate-400 font-bold tabular-nums">
                                          {toPersianDigits(idx + 1)}
                                        </td>
                                        <td className="py-2.5 px-3">
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="font-bold text-slate-900 dark:text-slate-100">
                                              {item.productName}
                                            </span>
                                            {item.isReturnedSurplusLine && (
                                              <span className="px-1.5 py-0.5 rounded-md text-[10px] font-black bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
                                                برگشتی مازاد پایان روز
                                              </span>
                                            )}
                                          </div>
                                          {item.productCode && (
                                            <div className="text-[10.5px] text-slate-400 font-mono">
                                              کد: {toPersianDigits(item.productCode)}
                                            </div>
                                          )}
                                        </td>
                                        <td className="py-2.5 px-3 text-center font-black text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                          {toPersianDigits(formatWithCommas(item.requiredQty))}
                                          {item.unit && (
                                            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mr-1">
                                              {item.unit}
                                            </span>
                                          )}
                                        </td>
                                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                                          {item.productionNotes || <span className="text-slate-400">—</span>}
                                        </td>
                                        <td className="py-2 px-3 text-center">
                                          <input
                                            type="number"
                                            min={0}
                                            step="any"
                                            disabled={isCancelled}
                                            value={lineProg?.producedQty ?? ''}
                                            placeholder="0"
                                            onChange={(e) =>
                                              patchItemProgressDraft(
                                                order,
                                                group.departmentId,
                                                item.lineId,
                                                'producedQty',
                                                e.target.value
                                              )
                                            }
                                            className="w-20 px-2 py-1 text-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white font-bold tabular-nums outline-none focus:border-emerald-500 disabled:opacity-50"
                                          />
                                        </td>
                                        <td className="py-2 px-3 text-center">
                                          <input
                                            type="number"
                                            min={0}
                                            step="any"
                                            disabled={isCancelled}
                                            value={lineProg?.wasteQty ?? ''}
                                            placeholder="0"
                                            onChange={(e) =>
                                              patchItemProgressDraft(
                                                order,
                                                group.departmentId,
                                                item.lineId,
                                                'wasteQty',
                                                e.target.value
                                              )
                                            }
                                            className="w-20 px-2 py-1 text-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-rose-700 dark:text-rose-300 font-bold tabular-nums outline-none focus:border-rose-500 disabled:opacity-50"
                                          />
                                          {lineReturnedQty > 0 && (
                                            <div
                                              title={lineReturnedEntries
                                                .map(
                                                  (e) =>
                                                    `برگشتی مازاد: ${e.qty} ${e.unit} (ثبت: ${e.recordedBy} · تأیید: ${e.approvedBy})`
                                                )
                                                .join('\n')}
                                              className="mt-1 inline-block px-1.5 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-[10px] font-black text-rose-700 dark:text-rose-300 tabular-nums whitespace-nowrap"
                                            >
                                              + برگشتی مازاد: {toPersianDigits(formatWithCommas(lineReturnedQty))}
                                            </div>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>

                            {/* Department Tracking Controls */}
                            <div className="p-4 bg-slate-50/50 dark:bg-slate-950/40 border-t border-slate-200 dark:border-slate-800 space-y-3">
                              {/* Progress Bar */}
                              <div className="flex items-center gap-3">
                                <div className="flex-1 h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                                  <div
                                    className={`h-full transition-all ${
                                      draft.status === 'stopped'
                                        ? 'bg-rose-500'
                                        : draft.status === 'completed'
                                        ? 'bg-emerald-500'
                                        : 'bg-sky-500'
                                    }`}
                                    style={{ width: `${progressPct}%` }}
                                  />
                                </div>
                                <span className="text-[11px] font-black text-slate-600 dark:text-slate-300 tabular-nums shrink-0">
                                  پیشرفت: {toPersianDigits(progressPct)}٪
                                </span>
                              </div>

                              {/* Status Selector Buttons */}
                              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 ml-1">
                                    وضعیت دپارتمان:
                                  </span>
                                  {(
                                    [
                                      { id: 'pending', label: 'در انتظار', icon: Clock },
                                      { id: 'in_production', label: 'در حال تولید', icon: Play },
                                      { id: 'completed', label: 'تکمیل‌شده', icon: CheckCircle2 },
                                      { id: 'stopped', label: 'متوقف', icon: AlertOctagon },
                                    ] as const
                                  ).map(({ id, label, icon: Icon }) => {
                                    const active = draft.status === id;
                                    return (
                                      <button
                                        key={id}
                                        type="button"
                                        disabled={isCancelled}
                                        onClick={() => patchDeptDraft(order, group.departmentId, { status: id })}
                                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer disabled:opacity-50 ${
                                          active
                                            ? DEPT_STATUS_META[id].btnActiveClass
                                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                        }`}
                                      >
                                        <Icon className="w-3.5 h-3.5" />
                                        <span>{label}</span>
                                      </button>
                                    );
                                  })}
                                </div>

                                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                                  {savedTrack?.updatedBy ? (
                                    <>
                                      <span className="inline-flex items-center gap-1">
                                        <UserIcon className="w-3.5 h-3.5" />
                                        مسئول آخرین تغییر:{' '}
                                        <strong className="text-slate-800 dark:text-slate-200">
                                          {savedTrack.updatedBy}
                                        </strong>
                                      </span>
                                      <span>·</span>
                                      <span className="tabular-nums">
                                        زمان: <strong className="text-slate-700 dark:text-slate-300">{toPersianDigits(savedTrack.updatedAt || '')}</strong>
                                      </span>
                                    </>
                                  ) : (
                                    <span>هنوز تغییری برای این دپارتمان ثبت نشده است</span>
                                  )}
                                </div>
                              </div>

                              {/* Totals + Stop Reason + Notes */}
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                                <div>
                                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                                    جمع مقدار تولیدشده
                                  </label>
                                  <input
                                    type="number"
                                    min={0}
                                    step="any"
                                    disabled={isCancelled}
                                    value={draft.producedQty}
                                    onChange={(e) =>
                                      patchDeptDraft(order, group.departmentId, {
                                        producedQty: Math.max(0, Number(e.target.value) || 0),
                                      })
                                    }
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-bold tabular-nums outline-none focus:border-emerald-500 disabled:opacity-50"
                                  />
                                </div>

                                {(() => {
                                  const draftWasteTotals = computeDepartmentWasteTotals(draft);
                                  return (
                                    <div>
                                      <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                                        {draftWasteTotals.returnedWasteQty > 0
                                          ? 'ضایعات تولید کارگاه'
                                          : 'جمع مقدار ضایعات'}
                                      </label>
                                      <input
                                        type="number"
                                        min={0}
                                        step="any"
                                        disabled={isCancelled}
                                        value={draftWasteTotals.workshopWasteQty}
                                        onChange={(e) => {
                                          const nextWorkshop = roundSurplusQty(
                                            Math.max(0, Number(e.target.value) || 0),
                                            3
                                          );
                                          patchDeptDraft(order, group.departmentId, {
                                            workshopWasteQty: nextWorkshop,
                                            returnedWasteQty: draftWasteTotals.returnedWasteQty,
                                            returnedWasteEntries:
                                              draftWasteTotals.uniqueReturnedEntries,
                                            wasteQty: roundSurplusQty(
                                              nextWorkshop + draftWasteTotals.returnedWasteQty,
                                              3
                                            ),
                                          });
                                        }}
                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-rose-700 dark:text-rose-300 font-bold tabular-nums outline-none focus:border-rose-500 disabled:opacity-50"
                                      />
                                      {draftWasteTotals.returnedWasteQty > 0 && (
                                        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10.5px] px-2 py-1 rounded-lg bg-rose-50/80 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300">
                                          <span className="font-bold">
                                            برگشتی مازاد پایان روز:{' '}
                                            <strong className="tabular-nums">
                                              {toPersianDigits(
                                                formatWithCommas(draftWasteTotals.returnedWasteQty)
                                              )}
                                            </strong>{' '}
                                            ({toPersianDigits(draftWasteTotals.uniqueReturnedEntries.length)} مورد)
                                          </span>
                                          <span className="font-black tabular-nums">
                                            جمع کل: {toPersianDigits(formatWithCommas(draftWasteTotals.totalWasteQty))}
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()}

                                <div className={draft.status === 'stopped' ? 'sm:col-span-2' : 'sm:col-span-2'}>
                                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                                    توضیحات دپارتمان
                                  </label>
                                  <input
                                    type="text"
                                    disabled={isCancelled}
                                    value={draft.notes || ''}
                                    onChange={(e) =>
                                      patchDeptDraft(order, group.departmentId, { notes: e.target.value })
                                    }
                                    placeholder="یادداشت اجرای تولید، شیفت یا کیفیت..."
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white outline-none focus:border-emerald-500 disabled:opacity-50"
                                  />
                                </div>

                                {draft.status === 'stopped' && (
                                  <div className="sm:col-span-2 lg:col-span-4">
                                    <label className="block text-[11px] font-extrabold text-rose-700 dark:text-rose-400 mb-1">
                                      علت توقف تولید (الزامی) *
                                    </label>
                                    <input
                                      type="text"
                                      disabled={isCancelled}
                                      value={draft.stopReason || ''}
                                      onChange={(e) =>
                                        patchDeptDraft(order, group.departmentId, { stopReason: e.target.value })
                                      }
                                      placeholder="مثلاً: کمبود مواد اولیه، خرابی فر/تجهیزات، تغییر اولویت..."
                                      className="w-full px-3 py-2 rounded-xl border-2 border-rose-300 dark:border-rose-500/60 bg-rose-50/40 dark:bg-rose-950/20 text-slate-900 dark:text-white font-semibold outline-none focus:border-rose-500 disabled:opacity-50"
                                    />
                                  </div>
                                )}
                              </div>

                              {!isCancelled && (
                                <div className="flex justify-end pt-1">
                                  <ErpButton
                                    variant="primary"
                                    size="sm"
                                    onClick={() => handleSaveDepartmentTracking(order, group.departmentId)}
                                    icon={<Save className="w-3.5 h-3.5" />}
                                  >
                                    ثبت وضعیت دپارتمان {group.departmentName}
                                  </ErpButton>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ==================== CREATE / EDIT DAILY ORDER MODAL ==================== */}
      <UnifiedModal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editingOrderId ? 'ویرایش سفارش روزانه تولید' : 'ثبت سفارش روزانه تولید جدید'}
        subtitle="محصولات انتخاب‌شده به‌صورت خودکار بر اساس دپارتمان متناظر در سامانه گروه‌بندی می‌شوند."
        icon={<ClipboardList className="w-5 h-5" />}
        maxWidthClass="max-w-4xl"
        onSave={handleSaveOrder}
        saveLabel={editingOrderId ? 'ذخیره تغییرات سفارش' : 'ثبت سفارش روزانه'}
        cancelLabel={ERP_BUTTON_LABELS.cancel}
      >
        <div className="space-y-4">
          {formError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {periodProducts.length === 0 && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
              در دوره مالی فعلی هنوز محصولی در بخش «فروش ← تعریف محصولات نهایی» تعریف نشده است.
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <ShamsiDatePicker
                id="daily-order-form-date"
                label="تاریخ سفارش (الزامی) *"
                value={formDate}
                onChange={(val) => {
                  setFormDate(val);
                  setFormError(null);
                }}
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-extrabold text-slate-700 dark:text-slate-200 mb-1.5">
                توضیحات کلی سفارش (اختیاری)
              </label>
              <input
                type="text"
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                placeholder="مثلاً: سفارش ویترین صبح، آماده تا ساعت ۸:۳۰..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          {/* Items Editor */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black text-slate-800 dark:text-slate-100">
                اقلام سفارش ({toPersianDigits(formRows.length)} ردیف)
              </h4>
              <ErpButton
                variant="secondary"
                size="sm"
                onClick={handleAddFormRow}
                icon={<Plus className="w-3.5 h-3.5" />}
              >
                افزودن ردیف محصول
              </ErpButton>
            </div>

            <div className="space-y-2.5">
              {formRows.map((row, idx) => {
                const selectedProduct = row.productId ? productMap.get(row.productId) : undefined;
                const resolvedDept = resolveProductDepartment(selectedProduct, row.departmentIdOverride);

                return (
                  <div
                    key={row.lineId}
                    className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-black text-slate-500 dark:text-slate-400">
                        ردیف {toPersianDigits(idx + 1)}
                      </span>
                      {formRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveFormRow(row.lineId)}
                          className="text-rose-500 hover:text-rose-700 p-1 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                          title="حذف ردیف"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-start">
                      {/* Searchable Product Selector (Persian RTL Combobox) */}
                      <div className="sm:col-span-5">
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          محصول *
                        </label>
                        <SearchableSelect
                          value={row.productId}
                          onChange={(val) => {
                            const prod = productMap.get(val);
                            const dInfo = resolveProductDepartment(prod);
                            updateFormRow(row.lineId, {
                              productId: val,
                              searchQuery: prod?.name || '',
                              departmentIdOverride: prod ? dInfo.departmentId : undefined,
                            });
                            setFormError(null);
                          }}
                          options={productSelectOptions}
                          placeholder="جستجو و انتخاب محصول..."
                          searchPlaceholder="جستجوی نام، کد یا دپارتمان محصول..."
                          emptyText="محصولی با این مشخصات یافت نشد."
                          usePortal
                        />
                      </div>

                      {/* Resolved Department */}
                      <div className="sm:col-span-3">
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          دپارتمان متناظر
                        </label>
                        {!selectedProduct || resolvedDept.isMappedFromCategory ? (
                          <div className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-900/70 text-xs font-bold text-slate-700 dark:text-slate-200 truncate">
                            {selectedProduct ? resolvedDept.departmentName : 'خودکار پس از انتخاب محصول'}
                          </div>
                        ) : (
                          <SearchableSelect
                            value={row.departmentIdOverride || UNASSIGNED_DEPT_ID}
                            onChange={(val) =>
                              updateFormRow(row.lineId, { departmentIdOverride: val })
                            }
                            options={overrideDepartmentSelectOptions}
                            placeholder={UNASSIGNED_DEPT_NAME}
                            searchPlaceholder="جستجوی دپارتمان..."
                            emptyText="دپارتمانی یافت نشد."
                            usePortal
                          />
                        )}
                      </div>

                      {/* Required Quantity + Unit */}
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          تعداد موردنیاز *
                        </label>
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min={0.01}
                            step="any"
                            value={row.requiredQty}
                            onChange={(e) => {
                              updateFormRow(row.lineId, { requiredQty: e.target.value });
                              setFormError(null);
                            }}
                            placeholder="مثلاً 20"
                            className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-black text-center text-slate-900 dark:text-white tabular-nums outline-none focus:border-emerald-500"
                          />
                          {selectedProduct?.unit && (
                            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
                              {selectedProduct.unit}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Production Notes */}
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          نکته تولید
                        </label>
                        <input
                          type="text"
                          value={row.productionNotes}
                          onChange={(e) =>
                            updateFormRow(row.lineId, { productionNotes: e.target.value })
                          }
                          placeholder="توضیحات..."
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </UnifiedModal>

      {/* ==================== CANCEL ORDER CONFIRMATION MODAL ==================== */}
      <UnifiedModal
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title="لغو سفارش روزانه تولید"
        subtitle={
          cancelTarget
            ? `شماره سفارش: ${toPersianDigits(cancelTarget.orderNumber)} — تاریخ ${toPersianDigits(cancelTarget.date)}`
            : undefined
        }
        icon={<XCircle className="w-5 h-5 text-rose-500" />}
        maxWidthClass="max-w-md"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <ErpButton variant="secondary" size="sm" onClick={() => setCancelTarget(null)}>
              انصراف
            </ErpButton>
            <ErpButton variant="danger" size="sm" onClick={handleConfirmCancelOrder}>
              تایید لغو سفارش
            </ErpButton>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-slate-600 dark:text-slate-300 leading-6">
            آیا از لغو این سفارش روزانه اطمینان دارید؟ سابقه سفارش برای گزارش‌گیری حفظ می‌شود اما امکان ویرایش یا ثبت تولید جدید روی آن بسته خواهد شد.
          </p>
          <div>
            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
              علت لغو (اختیاری)
            </label>
            <input
              type="text"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="مثلاً: ثبت تکراری یا تغییر برنامه فروش..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white outline-none focus:border-rose-500"
            />
          </div>
        </div>
      </UnifiedModal>

      {/* ==================== DELETE ORDER CONFIRMATION MODAL ==================== */}
      <UnifiedModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="حذف کامل سفارش تولید روزانه"
        subtitle={
          deleteTarget
            ? `شماره سفارش: ${toPersianDigits(deleteTarget.orderNumber)} — تاریخ ${toPersianDigits(deleteTarget.date)}`
            : undefined
        }
        icon={<Trash2 className="w-5 h-5 text-rose-500" />}
        maxWidthClass="max-w-md"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <ErpButton variant="secondary" size="sm" onClick={() => setDeleteTarget(null)}>
              انصراف
            </ErpButton>
            <ErpButton variant="danger" size="sm" onClick={handleConfirmDeleteOrder}>
              تایید و حذف سفارش
            </ErpButton>
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <p className="text-slate-600 dark:text-slate-300 leading-6">
            آیا از حذف کامل این سفارش تولید ({deleteTarget ? toPersianDigits(getRealOrderItems(deleteTarget.items).length) : '۰'} ردیف کالا) اطمینان دارید؟ این عملیات غیرقابل بازگشت است.
          </p>
          {deleteTargetLinkedSurplusCount > 0 && (
            <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200 leading-5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
              <span>
                {toPersianDigits(deleteTargetLinkedSurplusCount)} رکورد مازاد/ضایعات پایان روز به این سفارش متصل است. با حذف سفارش، خود رکوردهای مازاد/ضایعات حفظ می‌شوند اما پیوندشان با این سفارش قطع خواهد شد.
              </span>
            </div>
          )}
        </div>
      </UnifiedModal>
    </div>
  );
}
