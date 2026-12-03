/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ERP Sub-Module: End-of-Day Surplus Registration & Supervisor Returned Production Waste
 * (ثبت مازاد پایان روز قبل و تأیید سرپرست به‌عنوان ضایعات برگشتی به دپارتمان تولید)
 *
 * Reuses existing project infrastructure:
 *  - parseScannedBarcode (src/utils/barcodeParser.ts) + period barcodeSettings
 *  - Products (db.products), Categories (db.productCategories), Departments (db.departments)
 *  - Daily Department Orders (db.dailyDepartmentOrders) via surplusWastePosting.ts
 *  - ShamsiDatePicker, UnifiedErpUi, ToastContext, exportRowsToExcel
 */

import React, { useMemo, useRef, useState } from 'react';
import {
  ScanBarcode,
  ClipboardCheck,
  History,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Search,
  Plus,
  Minus,
  Trash2,
  Edit3,
  Check,
  X,
  Lock,
  User as UserIcon,
  Calendar,
  Building2,
  Package,
  Scale,
  Hash,
  FileSpreadsheet,
  ArrowRight,
  RotateCcw,
  Layers,
} from 'lucide-react';
import type {
  AppDatabase,
  EndOfDaySurplusBarcodeType,
  EndOfDaySurplusRecord,
  EndOfDaySurplusStatus,
  Product,
} from '../types';
import {
  formatWithCommas,
  getRelativeJalaliDate,
  getTodayJalali,
  matchPersianString,
  toEnglishDigits,
  toPersianDigits,
} from '../utils/persianUtils';
import { parseScannedBarcode, type ParsedBarcodeResult } from '../utils/barcodeParser';
import { getPeriodBarcodeSettings } from '../utils/periodIsolation';
import { nextSimpleId } from '../utils/simpleId';
import { exportRowsToExcel } from '../utils/tableIoUtils';
import {
  isGramUnit,
  isKilogramUnit,
  normalizeJalaliDateStr,
  postApprovedSurplusToDailyOrders,
  resolveBarcodeQuantityForProduct,
  resolveProductDepartmentForSurplus,
  roundSurplusQty,
} from '../utils/surplusWastePosting';
import ShamsiDatePicker from './ShamsiDatePicker';
import MobileBarcodeCameraScanner from './MobileBarcodeCameraScanner';
import { ErpButton, KpiStrip } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';

interface EndOfDaySurplusWasteTabProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  activePeriodName?: string;
  currentUserName?: string;
  activeBranchId?: string;
  activeBranchName?: string;
  onNavigateToDailyOrders?: () => void;
}

type SubViewId = 'entry' | 'approval' | 'history';

interface ActiveScanDraft {
  source: 'camera' | 'scanner_or_manual' | 'product_search';
  rawBarcode?: string;
  parsed?: ParsedBarcodeResult;
  barcodeType: EndOfDaySurplusBarcodeType;
  product?: Product;
  qtyInput: string;
  unit: string;
  extractedBarcodeValue?: number;
  extractedLabel?: string;
  conversionNote?: string;
  warning?: string;
  error?: string;
  note: string;
}

const STATUS_META: Record<
  EndOfDaySurplusStatus,
  { label: string; badgeClass: string }
> = {
  pending_approval: {
    label: 'در انتظار تأیید سرپرست',
    badgeClass:
      'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-500/30',
  },
  approved: {
    label: 'تأیید و ثبت در ضایعات تولید',
    badgeClass:
      'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30',
  },
  rejected: {
    label: 'ردشده توسط سرپرست',
    badgeClass:
      'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-500/30',
  },
};

const BARCODE_TYPE_META: Record<
  EndOfDaySurplusBarcodeType,
  { label: string; badgeClass: string }
> = {
  simple: {
    label: 'بارکد ثابت',
    badgeClass:
      'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700',
  },
  count: {
    label: 'بارکد تعدادی',
    badgeClass:
      'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30',
  },
  weighted: {
    label: 'بارکد وزنی',
    badgeClass:
      'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30',
  },
  manual: {
    label: 'انتخاب دستی',
    badgeClass:
      'bg-purple-50 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-500/30',
  },
};

function formatIsoTimeFa(isoStr?: string): string {
  if (!isoStr) return '';
  try {
    const dt = new Date(isoStr);
    if (Number.isNaN(dt.getTime())) return toPersianDigits(isoStr);
    const time = dt.toLocaleTimeString('fa-IR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return toPersianDigits(time);
  } catch {
    return '';
  }
}

function getQuickStepsForUnit(unit: string): number[] {
  if (isKilogramUnit(unit)) return [0.1, 0.25, 0.5, 1];
  if (isGramUnit(unit)) return [50, 100, 250, 500];
  return [1, 2, 5];
}

function getSingleTapDeltaForUnit(unit: string): number {
  if (isKilogramUnit(unit)) return 0.25;
  if (isGramUnit(unit)) return 100;
  return 1;
}

export default function EndOfDaySurplusWasteTab({
  db,
  onUpdateDb,
  activePeriodId,
  activePeriodName,
  currentUserName = '',
  activeBranchId = '',
  activeBranchName = '',
  onNavigateToDailyOrders,
}: EndOfDaySurplusWasteTabProps) {
  const toast = useErpFeedback();

  const todayJalali = useMemo(() => getTodayJalali(), []);
  const yesterdayJalali = useMemo(() => getRelativeJalaliDate(-1), []);

  const defaultUserName =
    currentUserName.trim() ||
    db.currentUser?.fullName ||
    db.currentUser?.name ||
    db.currentUser?.username ||
    'کاربر سامانه';

  const [subView, setSubView] = useState<SubViewId>('entry');

  // ==================== MASTER DATA ====================
  const periodProducts = useMemo(
    () =>
      (db.products || [])
        .filter((p) => p && !p.isWip && (!p.periodId || p.periodId === activePeriodId))
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'fa')),
    [db.products, activePeriodId]
  );

  const periodDepartments = useMemo(
    () => (db.departments || []).filter((d) => d && (!d.periodId || d.periodId === activePeriodId)),
    [db.departments, activePeriodId]
  );

  const barcodeSettings = useMemo(
    () => getPeriodBarcodeSettings(db, activePeriodId),
    [db, activePeriodId]
  );

  const periodRecords = useMemo(() => {
    return (db.endOfDaySurplusRecords || [])
      .filter((r) => r && (!r.periodId || r.periodId === activePeriodId))
      .sort((a, b) => (b.recordedAt || '').localeCompare(a.recordedAt || ''));
  }, [db.endOfDaySurplusRecords, activePeriodId]);

  const pendingRecordsAll = useMemo(
    () => periodRecords.filter((r) => r.status === 'pending_approval'),
    [periodRecords]
  );

  const approvedRecordsAll = useMemo(
    () => periodRecords.filter((r) => r.status === 'approved'),
    [periodRecords]
  );

  // ==================== ENTRY STATE ====================
  const [productionDate, setProductionDate] = useState<string>(yesterdayJalali);
  const [recorderName, setRecorderName] = useState<string>(defaultUserName);
  const [manualBarcodeInput, setManualBarcodeInput] = useState<string>('');
  const [productSearchQuery, setProductSearchQuery] = useState<string>('');
  const [showProductSearchDropdown, setShowProductSearchDropdown] = useState<boolean>(false);
  const [activeScan, setActiveScan] = useState<ActiveScanDraft | null>(null);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editingRowQty, setEditingRowQty] = useState<string>('');
  const [editingRowNote, setEditingRowNote] = useState<string>('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const manualInputRef = useRef<HTMLInputElement | null>(null);

  const normalizedEntryDate = useMemo(
    () => normalizeJalaliDateStr(productionDate),
    [productionDate]
  );

  // Records for currently selected production date in Entry view
  const entryDateRecords = useMemo(() => {
    return periodRecords.filter(
      (r) => normalizeJalaliDateStr(r.productionDate) === normalizedEntryDate
    );
  }, [periodRecords, normalizedEntryDate]);

  const entryDatePendingRecords = useMemo(
    () => entryDateRecords.filter((r) => r.status === 'pending_approval'),
    [entryDateRecords]
  );

  // Duplicate check for active scan against pending records of the SAME productionDate
  const existingDuplicatePending = useMemo(() => {
    if (!activeScan?.product) return null;
    return (
      entryDatePendingRecords.find((r) => r.productId === activeScan.product!.id) || null
    );
  }, [activeScan?.product, entryDatePendingRecords]);

  // Filtered products for manual search fallback
  const filteredManualProducts = useMemo(() => {
    const q = productSearchQuery.trim();
    if (!q) return periodProducts.slice(0, 12);
    return periodProducts
      .filter(
        (p) =>
          matchPersianString(p.name || '', q) ||
          matchPersianString(p.sku || '', q) ||
          matchPersianString(p.barcode || '', q) ||
          (p.dibalPluCode && String(p.dibalPluCode).includes(toEnglishDigits(q)))
      )
      .slice(0, 20);
  }, [periodProducts, productSearchQuery]);

  // ==================== SUPERVISOR APPROVAL STATE ====================
  const [approvalDateFilter, setApprovalDateFilter] = useState<string>('');
  const [approvalDeptFilter, setApprovalDeptFilter] = useState<string>('all');
  const [approvalSearch, setApprovalSearch] = useState<string>('');
  const [approvalDrafts, setApprovalDrafts] = useState<
    Record<string, { qty: string; note: string }>
  >({});
  const [selectedPendingIds, setSelectedPendingIds] = useState<Record<string, boolean>>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('');

  const filteredPendingRecords = useMemo(() => {
    const normFilterDate = approvalDateFilter ? normalizeJalaliDateStr(approvalDateFilter) : '';
    const q = approvalSearch.trim();
    return pendingRecordsAll.filter((r) => {
      if (normFilterDate && normalizeJalaliDateStr(r.productionDate) !== normFilterDate) {
        return false;
      }
      if (approvalDeptFilter !== 'all' && r.departmentId !== approvalDeptFilter) {
        return false;
      }
      if (q) {
        const hit =
          matchPersianString(r.productName || '', q) ||
          matchPersianString(r.productCode || '', q) ||
          matchPersianString(r.departmentName || '', q) ||
          matchPersianString(r.recordedBy || '', q) ||
          matchPersianString(r.rawBarcode || '', q);
        if (!hit) return false;
      }
      return true;
    });
  }, [pendingRecordsAll, approvalDateFilter, approvalDeptFilter, approvalSearch]);

  // ==================== HISTORY / REPORT STATE ====================
  const [historyDateFilter, setHistoryDateFilter] = useState<string>('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'all' | EndOfDaySurplusStatus>('all');
  const [historyDeptFilter, setHistoryDeptFilter] = useState<string>('all');
  const [historySearch, setHistorySearch] = useState<string>('');

  const filteredHistoryRecords = useMemo(() => {
    const normFilterDate = historyDateFilter ? normalizeJalaliDateStr(historyDateFilter) : '';
    const q = historySearch.trim();
    return periodRecords.filter((r) => {
      if (normFilterDate && normalizeJalaliDateStr(r.productionDate) !== normFilterDate) {
        return false;
      }
      if (historyStatusFilter !== 'all' && r.status !== historyStatusFilter) {
        return false;
      }
      if (historyDeptFilter !== 'all' && r.departmentId !== historyDeptFilter) {
        return false;
      }
      if (q) {
        const hit =
          matchPersianString(r.productName || '', q) ||
          matchPersianString(r.productCode || '', q) ||
          matchPersianString(r.departmentName || '', q) ||
          matchPersianString(r.recordedBy || '', q) ||
          matchPersianString(r.approvedBy || '', q) ||
          matchPersianString(r.linkedDailyOrderNumber || '', q);
        if (!hit) return false;
      }
      return true;
    });
  }, [periodRecords, historyDateFilter, historyStatusFilter, historyDeptFilter, historySearch]);

  // Department-level summary of approved returned waste in History view
  const historyDeptSummaries = useMemo(() => {
    const map = new Map<
      string,
      {
        departmentId: string;
        departmentName: string;
        count: number;
        qtyByUnit: Record<string, number>;
      }
    >();
    for (const r of filteredHistoryRecords) {
      if (r.status !== 'approved') continue;
      const g = map.get(r.departmentId) || {
        departmentId: r.departmentId,
        departmentName: r.departmentName,
        count: 0,
        qtyByUnit: {},
      };
      g.count += 1;
      const unit = r.unit || 'عدد';
      const qty = Number(r.approvedQty ?? r.recordedQty) || 0;
      g.qtyByUnit[unit] = roundSurplusQty((g.qtyByUnit[unit] || 0) + qty, 3);
      map.set(r.departmentId, g);
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [filteredHistoryRecords]);

  // Department options for filters
  const departmentFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    periodDepartments.forEach((d) => map.set(d.id, d.name));
    periodRecords.forEach((r) => {
      if (r.departmentId && !map.has(r.departmentId)) {
        map.set(r.departmentId, r.departmentName);
      }
    });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [periodDepartments, periodRecords]);

  // KPI strip summary
  const kpiSummary = useMemo(() => {
    const todayApproved = approvedRecordsAll.filter(
      (r) => r.approvedDateShamsi === todayJalali
    ).length;

    const unitTotalsPending: Record<string, number> = {};
    for (const r of pendingRecordsAll) {
      const u = r.unit || 'عدد';
      unitTotalsPending[u] = roundSurplusQty((unitTotalsPending[u] || 0) + (Number(r.recordedQty) || 0), 3);
    }
    const pendingUnitSummary =
      Object.entries(unitTotalsPending)
        .map(([u, v]) => `${toPersianDigits(formatWithCommas(v))} ${u}`)
        .join(' · ') || 'موردی در انتظار نیست';

    const unitTotalsApproved: Record<string, number> = {};
    for (const r of approvedRecordsAll) {
      const u = r.unit || 'عدد';
      unitTotalsApproved[u] = roundSurplusQty(
        (unitTotalsApproved[u] || 0) + (Number(r.approvedQty ?? r.recordedQty) || 0),
        3
      );
    }
    const approvedUnitSummary =
      Object.entries(unitTotalsApproved)
        .map(([u, v]) => `${toPersianDigits(formatWithCommas(v))} ${u}`)
        .join(' · ') || 'هنوز ثبتی تأیید نشده است';

    return {
      pendingCount: pendingRecordsAll.length,
      pendingUnitSummary,
      approvedCount: approvedRecordsAll.length,
      todayApproved,
      approvedUnitSummary,
      entryDatePendingCount: entryDatePendingRecords.length,
    };
  }, [pendingRecordsAll, approvedRecordsAll, todayJalali, entryDatePendingRecords]);

  // ==================== BARCODE PARSING & ENTRY HANDLERS ====================
  const processBarcodeCode = (rawInput: string, source: 'camera' | 'scanner_or_manual') => {
    const normalized = toEnglishDigits(rawInput).trim();
    if (!normalized) {
      toast.warning('لطفاً بارکد معتبر وارد یا اسکن کنید.');
      return;
    }

    const parsed = parseScannedBarcode(normalized, periodProducts, barcodeSettings);

    if (parsed.matchedProduct) {
      const converted = resolveBarcodeQuantityForProduct(parsed, parsed.matchedProduct);
      const barcodeType: EndOfDaySurplusBarcodeType =
        parsed.type === 'weighted'
          ? 'weighted'
          : parsed.type === 'count'
          ? 'count'
          : 'simple';

      setActiveScan({
        source,
        rawBarcode: parsed.rawBarcode,
        parsed,
        barcodeType,
        product: parsed.matchedProduct,
        qtyInput: String(converted.suggestedQty),
        unit: converted.unit,
        extractedBarcodeValue: converted.extractedBarcodeValue,
        extractedLabel: converted.extractedLabel,
        conversionNote: converted.conversionNote,
        warning: converted.warning,
        note: '',
      });
    } else {
      const variableHint =
        parsed.type === 'weighted'
          ? `الگوی بارکد وزنی تشخیص داده شد (${toPersianDigits(parsed.extractedWeightGram || 0)} گرم، کد کالا: ${toPersianDigits(parsed.itemCode || '')}) اما کالای متناظر در فهرست محصولات یافت نشد.`
          : parsed.type === 'count'
          ? `الگوی بارکد تعدادی تشخیص داده شد (${toPersianDigits(parsed.extractedCount || 0)} عدد، کد کالا: ${toPersianDigits(parsed.itemCode || '')}) اما کالای متناظر در فهرست محصولات یافت نشد.`
          : parsed.error || 'کالایی با این بارکد در سیستم یافت نشد.';

      setActiveScan({
        source,
        rawBarcode: parsed.rawBarcode || normalized,
        parsed,
        barcodeType:
          parsed.type === 'weighted'
            ? 'weighted'
            : parsed.type === 'count'
            ? 'count'
            : 'simple',
        product: undefined,
        qtyInput:
          parsed.type === 'weighted' && parsed.extractedWeightKg
            ? String(parsed.extractedWeightKg)
            : parsed.type === 'count' && parsed.extractedCount
            ? String(parsed.extractedCount)
            : '1',
        unit: 'عدد',
        extractedBarcodeValue:
          parsed.type === 'weighted'
            ? parsed.extractedWeightKg
            : parsed.type === 'count'
            ? parsed.extractedCount
            : undefined,
        error: variableHint,
        note: '',
      });
    }
  };

  const handleManualBarcodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualBarcodeInput.trim()) return;
    processBarcodeCode(manualBarcodeInput, 'scanner_or_manual');
    setManualBarcodeInput('');
  };

  const handleSelectManualProduct = (product: Product, preserveRawBarcode?: string) => {
    const unit = (product.unit || 'عدد').trim() || 'عدد';

    // If attaching a product to an unknown variable barcode, apply conversion automatically!
    if (activeScan && preserveRawBarcode && activeScan.parsed) {
      const converted = resolveBarcodeQuantityForProduct(activeScan.parsed, product);
      setActiveScan({
        ...activeScan,
        product,
        unit: converted.unit,
        qtyInput: String(converted.suggestedQty),
        extractedBarcodeValue: converted.extractedBarcodeValue,
        extractedLabel: converted.extractedLabel,
        conversionNote: converted.conversionNote,
        warning: converted.warning,
        error: undefined,
      });
    } else {
      setActiveScan({
        source: 'product_search',
        rawBarcode: preserveRawBarcode || product.barcode || undefined,
        barcodeType: 'manual',
        product,
        qtyInput: isKilogramUnit(unit) ? '0.5' : isGramUnit(unit) ? '250' : '1',
        unit,
        extractedLabel: 'انتخاب دستی از فهرست کالاها',
        note: '',
      });
    }

    setProductSearchQuery('');
    setShowProductSearchDropdown(false);
  };

  const adjustActiveScanQty = (delta: number) => {
    setActiveScan((prev) => {
      if (!prev) return null;
      const cur = Number(toEnglishDigits(prev.qtyInput).replace(/,/g, '')) || 0;
      const next = roundSurplusQty(Math.max(0, cur + delta), 3);
      return { ...prev, qtyInput: String(next) };
    });
  };

  const commitActiveScan = (mode: 'create' | 'merge' | 'replace') => {
    if (!activeScan?.product) {
      toast.error('ابتدا محصول معتبر را انتخاب کنید.');
      return;
    }
    const parsedQty = roundSurplusQty(
      Number(toEnglishDigits(activeScan.qtyInput).replace(/,/g, '')) || 0,
      3
    );
    if (parsedQty <= 0) {
      toast.error('مقدار برگشتی باید بزرگ‌تر از صفر باشد.');
      return;
    }

    const cleanRecorder = recorderName.trim() || defaultUserName;
    const targetDate = normalizeJalaliDateStr(productionDate) || yesterdayJalali;
    const allSurplus = [...(db.endOfDaySurplusRecords || [])];

    if ((mode === 'merge' || mode === 'replace') && existingDuplicatePending) {
      const idx = allSurplus.findIndex((r) => r.id === existingDuplicatePending.id);
      if (idx !== -1) {
        const prevRec = allSurplus[idx];
        const nextQty =
          mode === 'merge'
            ? roundSurplusQty((Number(prevRec.recordedQty) || 0) + parsedQty, 3)
            : parsedQty;
        const mergedNote = [prevRec.notes, activeScan.note.trim()].filter(Boolean).join(' | ');
        allSurplus[idx] = {
          ...prevRec,
          recordedQty: nextQty,
          recordedBy: cleanRecorder,
          recordedAt: new Date().toISOString(),
          rawBarcode: activeScan.rawBarcode || prevRec.rawBarcode,
          notes: mergedNote || undefined,
        };
        onUpdateDb({
          ...db,
          endOfDaySurplusRecords: allSurplus,
        });
        toast.success(
          mode === 'merge'
            ? `مقدار «${activeScan.product.name}» با ردیف قبلی جمع شد (جمع جدید: ${toPersianDigits(formatWithCommas(nextQty))} ${prevRec.unit}).`
            : `مقدار «${activeScan.product.name}» به ${toPersianDigits(formatWithCommas(nextQty))} ${prevRec.unit} جایگزین شد.`
        );
        setActiveScan(null);
        return;
      }
    }

    // Create new pending record
    const dept = resolveProductDepartmentForSurplus(
      activeScan.product,
      db.productCategories || [],
      db.departments || [],
      activePeriodId
    );
    const newId = nextSimpleId(allSurplus, 'endOfDaySurplusRecords');
    const newRecord: EndOfDaySurplusRecord = {
      id: newId,
      periodId: activePeriodId,
      branchId: activeBranchId || undefined,
      branchName: activeBranchName || undefined,
      productionDate: targetDate,
      recordedDate: todayJalali,
      recordedAt: new Date().toISOString(),
      recordedBy: cleanRecorder,
      productId: activeScan.product.id,
      productName: activeScan.product.name,
      productCode: activeScan.product.sku || activeScan.product.barcode || undefined,
      departmentId: dept.departmentId,
      departmentName: dept.departmentName,
      rawBarcode: activeScan.rawBarcode || undefined,
      barcodeType: activeScan.barcodeType,
      extractedBarcodeValue: activeScan.extractedBarcodeValue,
      recordedQty: parsedQty,
      unit: activeScan.unit || activeScan.product.unit || 'عدد',
      notes: activeScan.note.trim() || undefined,
      status: 'pending_approval',
    };

    onUpdateDb({
      ...db,
      endOfDaySurplusRecords: [newRecord, ...allSurplus],
    });
    toast.success(
      `«${newRecord.productName}» (${toPersianDigits(formatWithCommas(newRecord.recordedQty))} ${newRecord.unit}) به فهرست مازاد اضافه شد.`
    );
    setActiveScan(null);
  };

  // Quick +/- increment on existing pending row
  const handleQuickAdjustPendingRow = (rec: EndOfDaySurplusRecord, delta: number) => {
    if (rec.status !== 'pending_approval') return;
    const nextQty = roundSurplusQty((Number(rec.recordedQty) || 0) + delta, 3);
    if (nextQty <= 0) {
      toast.warning('مقدار نمی‌تواند صفر یا منفی شود. برای حذف از دکمه حذف استفاده کنید.');
      return;
    }
    const updated = (db.endOfDaySurplusRecords || []).map((r) =>
      r.id === rec.id
        ? { ...r, recordedQty: nextQty, recordedAt: new Date().toISOString() }
        : r
    );
    onUpdateDb({ ...db, endOfDaySurplusRecords: updated });
  };

  const handleStartEditRow = (rec: EndOfDaySurplusRecord) => {
    if (rec.status !== 'pending_approval') return;
    setEditingRowId(rec.id);
    setEditingRowQty(String(rec.recordedQty));
    setEditingRowNote(rec.notes || '');
  };

  const handleSaveEditRow = (rec: EndOfDaySurplusRecord) => {
    const nextQty = roundSurplusQty(
      Number(toEnglishDigits(editingRowQty).replace(/,/g, '')) || 0,
      3
    );
    if (nextQty <= 0) {
      toast.error('مقدار باید بزرگ‌تر از صفر باشد.');
      return;
    }
    const updated = (db.endOfDaySurplusRecords || []).map((r) =>
      r.id === rec.id
        ? {
            ...r,
            recordedQty: nextQty,
            notes: editingRowNote.trim() || undefined,
          }
        : r
    );
    onUpdateDb({ ...db, endOfDaySurplusRecords: updated });
    setEditingRowId(null);
    toast.success('ردیف مازاد بروزرسانی شد.');
  };

  const handleDeletePendingRow = (rec: EndOfDaySurplusRecord) => {
    if (rec.status !== 'pending_approval') {
      toast.error('رکورد تأییدشده قابل حذف نیست.');
      return;
    }
    onUpdateDb({
      ...db,
      endOfDaySurplusRecords: (db.endOfDaySurplusRecords || []).filter((r) => r.id !== rec.id),
    });
    setConfirmDeleteId(null);
    toast.success(`ردیف «${rec.productName}» حذف شد.`);
  };

  // ==================== SUPERVISOR APPROVAL HANDLERS ====================
  const getApprovalDraft = (rec: EndOfDaySurplusRecord) => {
    return (
      approvalDrafts[rec.id] || {
        qty: String(rec.recordedQty),
        note: '',
      }
    );
  };

  const setApprovalDraftField = (
    rec: EndOfDaySurplusRecord,
    field: 'qty' | 'note',
    value: string
  ) => {
    setApprovalDrafts((prev) => ({
      ...prev,
      [rec.id]: {
        qty: prev[rec.id]?.qty ?? String(rec.recordedQty),
        note: prev[rec.id]?.note ?? '',
        [field]: value,
      },
    }));
  };

  const handleApproveSingle = (rec: EndOfDaySurplusRecord) => {
    const draft = getApprovalDraft(rec);
    const finalQty = roundSurplusQty(
      Number(toEnglishDigits(draft.qty).replace(/,/g, '')) || 0,
      3
    );
    if (finalQty <= 0) {
      toast.error('مقدار نهایی تأییدشده باید بزرگ‌تر از صفر باشد.');
      return;
    }

    const res = postApprovedSurplusToDailyOrders({
      db,
      recordId: rec.id,
      approvedQty: finalQty,
      approvalNote: draft.note,
      approvedBy: defaultUserName,
      activePeriodId,
    });

    if (!res.success) {
      toast.error(res.error || 'خطا در ثبت ضایعات برگشتی به تولید.');
      return;
    }

    onUpdateDb({
      ...db,
      endOfDaySurplusRecords: res.updatedSurplusRecords,
      dailyDepartmentOrders: res.updatedDailyOrders,
    });

    setSelectedPendingIds((prev) => {
      const next = { ...prev };
      delete next[rec.id];
      return next;
    });

    toast.success(
      `ضایعات برگشتی «${rec.productName}» (${toPersianDigits(formatWithCommas(finalQty))} ${rec.unit}) تأیید و در سفارش روزانه ${toPersianDigits(res.linkedOrderNumber || '')} (دپارتمان ${rec.departmentName}) ثبت شد.`
    );
  };

  const handleApproveSelectedBulk = () => {
    const idsToApprove = filteredPendingRecords
      .filter((r) => selectedPendingIds[r.id])
      .map((r) => r.id);

    if (idsToApprove.length === 0) {
      toast.warning('حداقل یک ردیف در انتظار تأیید را انتخاب کنید.');
      return;
    }

    let workingDb: AppDatabase = db;
    let approvedCount = 0;
    let skippedCount = 0;

    for (const id of idsToApprove) {
      const rec = (workingDb.endOfDaySurplusRecords || []).find((r) => r.id === id);
      if (!rec || rec.status !== 'pending_approval') {
        skippedCount += 1;
        continue;
      }
      const draft = getApprovalDraft(rec);
      const finalQty = roundSurplusQty(
        Number(toEnglishDigits(draft.qty).replace(/,/g, '')) || 0,
        3
      );
      if (finalQty <= 0) {
        skippedCount += 1;
        continue;
      }
      const res = postApprovedSurplusToDailyOrders({
        db: workingDb,
        recordId: rec.id,
        approvedQty: finalQty,
        approvalNote: draft.note,
        approvedBy: defaultUserName,
        activePeriodId,
      });
      if (res.success) {
        workingDb = {
          ...workingDb,
          endOfDaySurplusRecords: res.updatedSurplusRecords,
          dailyDepartmentOrders: res.updatedDailyOrders,
        };
        approvedCount += 1;
      } else {
        skippedCount += 1;
      }
    }

    if (approvedCount > 0) {
      onUpdateDb(workingDb);
      setSelectedPendingIds({});
      toast.success(
        `${toPersianDigits(approvedCount)} ردیف مازاد تأیید و به‌عنوان ضایعات برگشتی به دپارتمان‌های تولید ثبت شد.${
          skippedCount > 0 ? ` (${toPersianDigits(skippedCount)} مورد نامعتبر/تکراری رد شد)` : ''
        }`
      );
    } else {
      toast.error('هیچ‌کدام از ردیف‌های انتخاب‌شده قابل تأیید نبودند.');
    }
  };

  const handleRejectRecord = (rec: EndOfDaySurplusRecord) => {
    if (rec.status !== 'pending_approval') return;
    const updated = (db.endOfDaySurplusRecords || []).map((r) =>
      r.id === rec.id
        ? {
            ...r,
            status: 'rejected' as EndOfDaySurplusStatus,
            approvalNote: rejectReason.trim() || 'ردشده توسط سرپرست',
            approvedBy: defaultUserName,
            approvedAt: new Date().toISOString(),
            approvedDateShamsi: todayJalali,
          }
        : r
    );
    onUpdateDb({ ...db, endOfDaySurplusRecords: updated });
    setRejectingId(null);
    setRejectReason('');
    toast.info(`ردیف «${rec.productName}» رد شد و در ضایعات تولید ثبت نگردید.`);
  };

  const handleExportHistoryExcel = () => {
    const rows = filteredHistoryRecords.map((r, idx) => ({
      'ردیف': idx + 1,
      'تاریخ تولید (روز قبل)': r.productionDate,
      'تاریخ ثبت': r.recordedDate,
      'محصول': r.productName,
      'کد محصول': r.productCode || '',
      'دپارتمان تولید': r.departmentName,
      'نوع بارکد': BARCODE_TYPE_META[r.barcodeType]?.label || r.barcodeType,
      'بارکد اسکن‌شده': r.rawBarcode || '',
      'مقدار ثبت پرسنل': r.recordedQty,
      'مقدار تأیید سرپرست': r.approvedQty ?? '',
      'واحد': r.unit,
      'وضعیت': STATUS_META[r.status]?.label || r.status,
      'ثبت‌کننده': r.recordedBy,
      'تأییدکننده': r.approvedBy || '',
      'تاریخ تأیید': r.approvedDateShamsi || '',
      'شماره سفارش تولید متصل': r.linkedDailyOrderNumber || '',
      'یادداشت پرسنل': r.notes || '',
      'توضیح سرپرست': r.approvalNote || '',
    }));
    exportRowsToExcel(
      rows,
      'ضایعات_برگشتی_مازاد',
      `گزارش_مازاد_پایان_روز_${todayJalali.replace(/\//g, '-')}.xlsx`
    );
    toast.success('فایل اکسل گزارش مازاد و ضایعات برگشتی آماده شد.');
  };

  const selectedCount = useMemo(
    () => filteredPendingRecords.filter((r) => selectedPendingIds[r.id]).length,
    [filteredPendingRecords, selectedPendingIds]
  );

  const allFilteredSelected =
    filteredPendingRecords.length > 0 && selectedCount === filteredPendingRecords.length;

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      setSelectedPendingIds({});
    } else {
      const next: Record<string, boolean> = {};
      filteredPendingRecords.forEach((r) => {
        next[r.id] = true;
      });
      setSelectedPendingIds(next);
    }
  };

  // ==================== RENDER ====================
  return (
    <div
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm p-3.5 sm:p-6 space-y-5 font-sans text-right"
      dir="rtl"
    >
      {/* Top KPI Strip */}
      <KpiStrip
        items={[
          {
            label: 'در انتظار تأیید سرپرست',
            value: toPersianDigits(kpiSummary.pendingCount),
            sublabel: kpiSummary.pendingUnitSummary,
            tone: kpiSummary.pendingCount > 0 ? 'warning' : 'success',
          },
          {
            label: `ثبت‌شده برای ${toPersianDigits(normalizedEntryDate)}`,
            value: toPersianDigits(entryDateRecords.length),
            sublabel: `${toPersianDigits(kpiSummary.entryDatePendingCount)} مورد در انتظار تأیید`,
            tone: 'info',
          },
          {
            label: 'تأییدشده در دوره (ضایعات برگشتی)',
            value: toPersianDigits(kpiSummary.approvedCount),
            sublabel: kpiSummary.approvedUnitSummary,
            tone: 'default',
          },
          {
            label: 'تأییدشده امروز',
            value: toPersianDigits(kpiSummary.todayApproved),
            sublabel: activePeriodName ? `دوره: ${activePeriodName}` : `امروز: ${toPersianDigits(todayJalali)}`,
            tone: 'success',
          },
        ]}
      />

      {/* Sub-view Switcher (3 Clear Workflow Steps) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3.5">
        <div className="grid grid-cols-1 sm:inline-flex gap-2 bg-slate-100 dark:bg-slate-950 p-1.5 rounded-2xl border border-slate-200 dark:border-slate-800">
          <button
            type="button"
            onClick={() => setSubView('entry')}
            className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-[13px] font-black transition-all cursor-pointer ${
              subView === 'entry'
                ? 'bg-white dark:bg-slate-800 text-rose-600 dark:text-rose-400 shadow-xs border border-slate-200 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <ScanBarcode className="w-4 h-4 shrink-0" />
            <span>ثبت مازاد پایان روز قبل</span>
            {entryDatePendingRecords.length > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] rounded-md bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 tabular-nums">
                {toPersianDigits(entryDatePendingRecords.length)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSubView('approval')}
            className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-[13px] font-black transition-all cursor-pointer ${
              subView === 'approval'
                ? 'bg-white dark:bg-slate-800 text-emerald-600 dark:text-emerald-400 shadow-xs border border-slate-200 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <ClipboardCheck className="w-4 h-4 shrink-0" />
            <span>تأیید و ثبت ضایعات تولید</span>
            {pendingRecordsAll.length > 0 && (
              <span className="px-2 py-0.5 text-[10.5px] font-black rounded-md bg-rose-600 text-white tabular-nums">
                {toPersianDigits(pendingRecordsAll.length)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSubView('history')}
            className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-[13px] font-black transition-all cursor-pointer ${
              subView === 'history'
                ? 'bg-white dark:bg-slate-800 text-sky-600 dark:text-sky-400 shadow-xs border border-slate-200 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <History className="w-4 h-4 shrink-0" />
            <span>سوابق و گزارش ضایعات برگشتی</span>
          </button>
        </div>

        {onNavigateToDailyOrders && (
          <ErpButton
            variant="secondary"
            size="sm"
            onClick={onNavigateToDailyOrders}
            icon={<ArrowRight className="w-4 h-4" />}
          >
            مشاهده فرم سفارش روزانه دپارتمان‌ها
          </ErpButton>
        )}
      </div>

      {/* =================================================================== */}
      {/* SUB-VIEW 1: START-OF-DAY SURPLUS ENTRY (ثبت مازاد پایان روز قبل)   */}
      {/* =================================================================== */}
      {subView === 'entry' && (
        <div className="space-y-5">
          {/* Context Header Bar: Production Date + Recorder */}
          <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
            <div className="md:col-span-5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-rose-500" />
                  <span>تاریخ تولید / پایان روز قبل</span>
                </label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setProductionDate(yesterdayJalali)}
                    className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                      normalizedEntryDate === normalizeJalaliDateStr(yesterdayJalali)
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    دیروز ({toPersianDigits(yesterdayJalali)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setProductionDate(todayJalali)}
                    className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                      normalizedEntryDate === normalizeJalaliDateStr(todayJalali)
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    امروز
                  </button>
                </div>
              </div>
              <ShamsiDatePicker value={productionDate} onChange={setProductionDate} />
            </div>

            <div className="md:col-span-4 space-y-1.5">
              <label className="text-xs font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <UserIcon className="w-3.5 h-3.5 text-emerald-500" />
                <span>کاربر ثبت‌کننده مازاد</span>
              </label>
              <input
                type="text"
                value={recorderName}
                onChange={(e) => setRecorderName(e.target.value)}
                placeholder="نام پرسنل ثبت‌کننده..."
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs sm:text-sm font-bold outline-none focus:border-rose-500"
              />
            </div>

            <div className="md:col-span-3 flex flex-col justify-end text-[11px] text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-900 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800">
              <div className="font-bold text-slate-700 dark:text-slate-200">
                {activeBranchName ? `شعبه: ${activeBranchName}` : 'فروشگاه گاتان'}
              </div>
              <div className="mt-0.5">
                تاریخ ثبت امروز: <strong className="tabular-nums">{toPersianDigits(todayJalali)}</strong>
              </div>
            </div>
          </div>

          {/* Main 2-Column Responsive Workspace (Scanner + Active Scan / List) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Right/Top Column (Mobile First): Camera Scanner + Hardware/Manual Input + Active Scan Confirmation */}
            <div className="lg:col-span-6 space-y-4">
              {/* Mobile Camera Barcode Scanner */}
              <MobileBarcodeCameraScanner
                onScan={(code) => processBarcodeCode(code, 'camera')}
                suspendDetection={Boolean(activeScan)}
                defaultSoundEnabled={barcodeSettings?.enableSoundOnScan !== false}
              />

              {/* Hardware Scanner / Manual Barcode Entry + Manual Product Search */}
              <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
                <form onSubmit={handleManualBarcodeSubmit} className="space-y-1.5">
                  <label className="text-xs font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <ScanBarcode className="w-4 h-4 text-rose-500" />
                    <span>ورود دستی بارکد یا اسکن با بارکدخوان سخت‌افزاری</span>
                  </label>
                  <div className="flex gap-2">
                    <input
                      ref={manualInputRef}
                      type="text"
                      dir="ltr"
                      value={manualBarcodeInput}
                      onChange={(e) => setManualBarcodeInput(e.target.value)}
                      placeholder="بارکد ثابت، وزنی (20...) یا تعدادی (22...) را اسکن/تایپ کنید"
                      className="flex-1 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-sm font-mono font-bold text-left outline-none focus:border-rose-500"
                    />
                    <ErpButton type="submit" variant="primary" size="md">
                      بررسی کد
                    </ErpButton>
                  </div>
                </form>

                {/* Manual Product Search Fallback */}
                <div className="relative space-y-1.5 pt-1 border-t border-slate-200/80 dark:border-slate-800">
                  <label className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                    <Search className="w-3.5 h-3.5 text-slate-400" />
                    <span>جستجوی دستی محصول (در صورت نداشتن بارکد یا مخدوش بودن لیبل)</span>
                  </label>
                  <input
                    type="text"
                    value={productSearchQuery}
                    onFocus={() => setShowProductSearchDropdown(true)}
                    onBlur={() => window.setTimeout(() => setShowProductSearchDropdown(false), 180)}
                    onChange={(e) => {
                      setProductSearchQuery(e.target.value);
                      setShowProductSearchDropdown(true);
                    }}
                    placeholder="نام محصول، کد کالا یا کد PLU را جستجو کنید..."
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs sm:text-sm outline-none focus:border-emerald-500"
                  />

                  {showProductSearchDropdown && (
                    <div className="absolute z-30 left-0 right-0 mt-1 max-h-60 overflow-y-auto rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredManualProducts.length === 0 ? (
                        <div className="p-3 text-xs text-slate-500 text-center">
                          محصولی با این عبارت یافت نشد.
                        </div>
                      ) : (
                        filteredManualProducts.map((p) => {
                          const dept = resolveProductDepartmentForSurplus(
                            p,
                            db.productCategories || [],
                            db.departments || [],
                            activePeriodId
                          );
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                handleSelectManualProduct(p);
                              }}
                              className="w-full px-3 py-2.5 text-right hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-between gap-2 cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="text-xs font-black text-slate-900 dark:text-white truncate">
                                  {p.name}
                                </div>
                                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 flex flex-wrap gap-2 mt-0.5">
                                  <span>دپارتمان: {dept.departmentName}</span>
                                  {p.barcode && (
                                    <span className="font-mono">
                                      بارکد: {toPersianDigits(p.barcode)}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                                {p.unit || 'عدد'}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* ACTIVE SCAN CONFIRMATION CARD */}
              {activeScan && (
                <div className="rounded-2xl border-2 border-emerald-500/70 dark:border-emerald-500/50 bg-emerald-50/40 dark:bg-emerald-950/20 p-4 space-y-4 shadow-md">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[11px] font-black ${
                            BARCODE_TYPE_META[activeScan.barcodeType].badgeClass
                          }`}
                        >
                          {BARCODE_TYPE_META[activeScan.barcodeType].label}
                        </span>
                        {activeScan.rawBarcode && (
                          <span
                            className="px-2 py-0.5 rounded-lg text-[11px] font-mono font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                            dir="ltr"
                          >
                            {toPersianDigits(activeScan.rawBarcode)}
                          </span>
                        )}
                      </div>

                      {activeScan.product ? (
                        <h3 className="text-base font-black text-slate-900 dark:text-white">
                          {activeScan.product.name}
                        </h3>
                      ) : (
                        <h3 className="text-sm font-black text-rose-700 dark:text-rose-400 flex items-center gap-1.5">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          <span>بارکد در کاتالوگ محصولات شناسایی نشد</span>
                        </h3>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => setActiveScan(null)}
                      title="بستن و بازگشت به اسکن"
                      className="p-1.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-500 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Unknown barcode error + quick product picker */}
                  {activeScan.error && !activeScan.product && (
                    <div className="space-y-3">
                      <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 leading-relaxed">
                        {activeScan.error}
                      </div>
                      <div className="space-y-1.5">
                        <div className="text-xs font-black text-slate-700 dark:text-slate-200">
                          انتخاب دستی محصول برای همین بارکد اسکن‌شده:
                        </div>
                        <input
                          type="text"
                          value={productSearchQuery}
                          onChange={(e) => setProductSearchQuery(e.target.value)}
                          placeholder="نام محصول را جستجو و انتخاب کنید..."
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-bold outline-none focus:border-rose-500"
                        />
                        <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-100 dark:divide-slate-800">
                          {filteredManualProducts.slice(0, 8).map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => handleSelectManualProduct(p, activeScan.rawBarcode)}
                              className="w-full px-3 py-2 text-right hover:bg-emerald-50 dark:hover:bg-emerald-950/30 flex items-center justify-between text-xs cursor-pointer"
                            >
                              <span className="font-bold text-slate-900 dark:text-white">
                                {p.name}
                              </span>
                              <span className="text-[11px] text-slate-500">{p.unit || 'عدد'}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Matched product confirmation controls */}
                  {activeScan.product && (
                    <div className="space-y-3.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-bold">
                          <Building2 className="w-3.5 h-3.5 text-emerald-500" />
                          دپارتمان:{' '}
                          {
                            resolveProductDepartmentForSurplus(
                              activeScan.product,
                              db.productCategories || [],
                              db.departments || [],
                              activePeriodId
                            ).departmentName
                          }
                        </span>
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-bold">
                          {isKilogramUnit(activeScan.unit) || isGramUnit(activeScan.unit) ? (
                            <Scale className="w-3.5 h-3.5 text-indigo-500" />
                          ) : (
                            <Hash className="w-3.5 h-3.5 text-sky-500" />
                          )}
                          واحد پایه: {activeScan.unit}
                        </span>
                      </div>

                      {activeScan.conversionNote && (
                        <div className="p-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/60 text-[11.5px] font-bold text-sky-800 dark:text-sky-300">
                          {activeScan.conversionNote}
                        </div>
                      )}

                      {activeScan.warning && (
                        <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-600/40 text-[11.5px] font-bold text-amber-800 dark:text-amber-300 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>{activeScan.warning}</span>
                        </div>
                      )}

                      {/* Quantity Input + Large Touch Steppers */}
                      <div className="space-y-2">
                        <label className="block text-xs font-black text-slate-700 dark:text-slate-200">
                          مقدار واقعی برگشتی ({activeScan.unit}) *
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              adjustActiveScanQty(-getSingleTapDeltaForUnit(activeScan.unit))
                            }
                            className="w-11 h-11 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 font-black shrink-0 cursor-pointer"
                          >
                            <Minus className="w-4 h-4" />
                          </button>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            autoFocus
                            value={activeScan.qtyInput}
                            onChange={(e) =>
                              setActiveScan((prev) =>
                                prev ? { ...prev, qtyInput: e.target.value } : null
                              )
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !existingDuplicatePending) {
                                e.preventDefault();
                                commitActiveScan('create');
                              }
                            }}
                            className="flex-1 h-11 px-3 rounded-xl border-2 border-emerald-500 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-center text-lg font-black tabular-nums outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              adjustActiveScanQty(getSingleTapDeltaForUnit(activeScan.unit))
                            }
                            className="w-11 h-11 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200 font-black shrink-0 cursor-pointer"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>

                        {/* Quick increment chips */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                            افزایش سریع:
                          </span>
                          {getQuickStepsForUnit(activeScan.unit).map((step) => (
                            <button
                              key={step}
                              type="button"
                              onClick={() => adjustActiveScanQty(step)}
                              className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 border border-slate-200 dark:border-slate-700 text-xs font-black text-emerald-700 dark:text-emerald-300 tabular-nums cursor-pointer"
                            >
                              +{toPersianDigits(step)}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Optional Note */}
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          یادداشت اختیاری (مانده ویترین، کیفیت، بسته‌بندی...)
                        </label>
                        <input
                          type="text"
                          value={activeScan.note}
                          onChange={(e) =>
                            setActiveScan((prev) =>
                              prev ? { ...prev, note: e.target.value } : null
                            )
                          }
                          placeholder="مثلاً: مانده قفسه پایان شب..."
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs outline-none focus:border-emerald-500"
                        />
                      </div>

                      {/* EXPLICIT DUPLICATE SCAN HANDLER */}
                      {existingDuplicatePending ? (
                        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border-2 border-amber-400 dark:border-amber-500/60 space-y-2.5">
                          <div className="flex items-start gap-2 text-xs font-black text-amber-900 dark:text-amber-200">
                            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                            <div>
                              این محصول قبلاً برای تاریخ {toPersianDigits(normalizedEntryDate)} با مقدار{' '}
                              <span className="underline tabular-nums">
                                {toPersianDigits(formatWithCommas(existingDuplicatePending.recordedQty))}{' '}
                                {existingDuplicatePending.unit}
                              </span>{' '}
                              در فهرست در انتظار تأیید ثبت شده است. چگونه ثبت شود؟
                            </div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => commitActiveScan('merge')}
                              className="px-3 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black transition-colors cursor-pointer"
                            >
                              جمع با ردیف قبلی (
                              {toPersianDigits(
                                formatWithCommas(
                                  roundSurplusQty(
                                    (Number(existingDuplicatePending.recordedQty) || 0) +
                                      (Number(toEnglishDigits(activeScan.qtyInput)) || 0),
                                    3
                                  )
                                )
                              )}{' '}
                              {activeScan.unit})
                            </button>
                            <button
                              type="button"
                              onClick={() => commitActiveScan('replace')}
                              className="px-3 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-black transition-colors cursor-pointer"
                            >
                              جایگزینی مقدار قبلی
                            </button>
                            <button
                              type="button"
                              onClick={() => commitActiveScan('create')}
                              className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-xs font-bold cursor-pointer"
                            >
                              ثبت ردیف مجزا
                            </button>
                            <button
                              type="button"
                              onClick={() => setActiveScan(null)}
                              className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800 text-xs font-bold cursor-pointer"
                            >
                              انصراف
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => commitActiveScan('create')}
                            className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-sm font-black shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            <span>تأیید و افزودن به فهرست مازاد</span>
                          </button>
                          <ErpButton
                            variant="secondary"
                            size="md"
                            onClick={() => setActiveScan(null)}
                          >
                            انصراف
                          </ErpButton>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Left/Bottom Column: Recorded Items List for Selected Production Date */}
            <div className="lg:col-span-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                    <Package className="w-4 h-4 text-rose-500" />
                    <span>فهرست مازاد ثبت‌شده تاریخ {toPersianDigits(normalizedEntryDate)}</span>
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    تمامی اقلام ثبت‌شده به‌صورت خودکار ذخیره و برای بررسی سرپرست ارسال می‌شوند.
                  </p>
                </div>

                {entryDatePendingRecords.length > 0 && (
                  <ErpButton
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setApprovalDateFilter(normalizedEntryDate);
                      setSubView('approval');
                    }}
                    icon={<ClipboardCheck className="w-3.5 h-3.5" />}
                  >
                    رفتن به تأیید سرپرست ({toPersianDigits(entryDatePendingRecords.length)})
                  </ErpButton>
                )}
              </div>

              {entryDateRecords.length === 0 ? (
                <div className="p-8 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-800 text-center space-y-2">
                  <ScanBarcode className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto" />
                  <div className="text-sm font-black text-slate-700 dark:text-slate-300">
                    هنوز کالای مازادی برای تاریخ {toPersianDigits(normalizedEntryDate)} ثبت نشده است
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    دوربین موبایل را فعال کنید، بارکدخوان بزنید یا محصول را از کادر جستجو انتخاب نمایید.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {entryDateRecords.map((rec) => {
                    const isPending = rec.status === 'pending_approval';
                    const isEditing = editingRowId === rec.id;
                    const stepDelta = getSingleTapDeltaForUnit(rec.unit);

                    return (
                      <div
                        key={rec.id}
                        className={`p-3.5 rounded-2xl border transition-all ${
                          isPending
                            ? 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                            : 'bg-slate-50/70 dark:bg-slate-950/50 border-slate-200/80 dark:border-slate-800/80 opacity-90'
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-black text-slate-900 dark:text-white">
                                {rec.productName}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-lg text-[10.5px] font-bold ${
                                  BARCODE_TYPE_META[rec.barcodeType].badgeClass
                                }`}
                              >
                                {BARCODE_TYPE_META[rec.barcodeType].label}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-lg text-[10.5px] font-bold inline-flex items-center gap-1 ${
                                  STATUS_META[rec.status].badgeClass
                                }`}
                              >
                                {rec.status === 'approved' && <Lock className="w-3 h-3" />}
                                {STATUS_META[rec.status].label}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                              <span className="inline-flex items-center gap-1">
                                <Building2 className="w-3 h-3" />
                                {rec.departmentName}
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <UserIcon className="w-3 h-3" />
                                {rec.recordedBy} ({formatIsoTimeFa(rec.recordedAt)})
                              </span>
                              {rec.rawBarcode && (
                                <span className="font-mono" dir="ltr">
                                  #{toPersianDigits(rec.rawBarcode)}
                                </span>
                              )}
                            </div>

                            {rec.notes && !isEditing && (
                              <div className="text-[11px] text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1 rounded-lg">
                                یادداشت: {rec.notes}
                              </div>
                            )}

                            {rec.status === 'approved' && rec.linkedDailyOrderNumber && (
                              <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                                مقدار تأییدشده:{' '}
                                <span className="tabular-nums">
                                  {toPersianDigits(formatWithCommas(rec.approvedQty ?? rec.recordedQty))}{' '}
                                  {rec.unit}
                                </span>{' '}
                                · سفارش تولید:{' '}
                                <span className="font-mono">
                                  {toPersianDigits(rec.linkedDailyOrderNumber)}
                                </span>
                              </div>
                            )}
                          </div>

                          {/* Right Side Quantity & Quick Controls */}
                          {!isEditing && (
                            <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                              {isPending && (
                                <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5">
                                  <button
                                    type="button"
                                    onClick={() => handleQuickAdjustPendingRow(rec, -stepDelta)}
                                    title={`کاهش ${toPersianDigits(stepDelta)}`}
                                    className="w-8 h-8 rounded-lg hover:bg-white dark:hover:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 cursor-pointer"
                                  >
                                    <Minus className="w-3.5 h-3.5" />
                                  </button>
                                  <span className="px-2.5 text-sm font-black text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                                    {toPersianDigits(formatWithCommas(rec.recordedQty))}{' '}
                                    <span className="text-[11px] font-bold text-slate-500">
                                      {rec.unit}
                                    </span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleQuickAdjustPendingRow(rec, stepDelta)}
                                    title={`افزایش ${toPersianDigits(stepDelta)}`}
                                    className="w-8 h-8 rounded-lg hover:bg-white dark:hover:bg-slate-800 flex items-center justify-center text-emerald-600 dark:text-emerald-400 cursor-pointer"
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}

                              {!isPending && (
                                <div className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-sm font-black text-slate-800 dark:text-slate-100 tabular-nums">
                                  {toPersianDigits(
                                    formatWithCommas(rec.approvedQty ?? rec.recordedQty)
                                  )}{' '}
                                  <span className="text-[11px] font-semibold text-slate-500">
                                    {rec.unit}
                                  </span>
                                </div>
                              )}

                              {isPending && (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleStartEditRow(rec)}
                                    title="ویرایش دقیق ردیف"
                                    className="p-2 rounded-lg text-slate-500 hover:text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                                  >
                                    <Edit3 className="w-4 h-4" />
                                  </button>
                                  {confirmDeleteId === rec.id ? (
                                    <div className="flex items-center gap-1 bg-rose-50 dark:bg-rose-950/50 px-1.5 py-1 rounded-lg border border-rose-200 dark:border-rose-800">
                                      <button
                                        type="button"
                                        onClick={() => handleDeletePendingRow(rec)}
                                        className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10.5px] font-black cursor-pointer"
                                      >
                                        حذف
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteId(null)}
                                        className="px-1.5 py-0.5 text-[10.5px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
                                      >
                                        لغو
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(rec.id)}
                                      title="حذف ردیف"
                                      className="p-2 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Inline Row Editor */}
                        {isEditing && (
                          <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                            <div className="sm:col-span-4">
                              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                                مقدار ({rec.unit})
                              </label>
                              <input
                                type="number"
                                min={0}
                                step="any"
                                value={editingRowQty}
                                onChange={(e) => setEditingRowQty(e.target.value)}
                                className="w-full px-3 py-1.5 rounded-xl border border-sky-400 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-sm font-black text-center tabular-nums outline-none"
                              />
                            </div>
                            <div className="sm:col-span-5">
                              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                                یادداشت
                              </label>
                              <input
                                type="text"
                                value={editingRowNote}
                                onChange={(e) => setEditingRowNote(e.target.value)}
                                className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs outline-none"
                              />
                            </div>
                            <div className="sm:col-span-3 flex items-center gap-1.5 justify-end">
                              <ErpButton
                                variant="primary"
                                size="sm"
                                onClick={() => handleSaveEditRow(rec)}
                                icon={<Check className="w-3.5 h-3.5" />}
                              >
                                ذخیره
                              </ErpButton>
                              <ErpButton
                                variant="secondary"
                                size="sm"
                                onClick={() => setEditingRowId(null)}
                              >
                                لغو
                              </ErpButton>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-VIEW 2: SUPERVISOR APPROVAL (تأیید و ثبت ضایعات)              */}
      {/* =================================================================== */}
      {subView === 'approval' && (
        <div className="space-y-4">
          {/* Filters & Bulk Approval Bar */}
          <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    فیلتر تاریخ تولید (اختیاری)
                  </label>
                  {approvalDateFilter && (
                    <button
                      type="button"
                      onClick={() => setApprovalDateFilter('')}
                      className="text-[10.5px] font-bold text-rose-600 hover:underline cursor-pointer"
                    >
                      همه تاریخ‌ها
                    </button>
                  )}
                </div>
                <ShamsiDatePicker
                  value={approvalDateFilter}
                  onChange={setApprovalDateFilter}
                  placeholder="همه تاریخ‌های در انتظار"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  دپارتمان تولید
                </label>
                <select
                  value={approvalDeptFilter}
                  onChange={(e) => setApprovalDeptFilter(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-bold outline-none focus:border-emerald-500"
                >
                  <option value="all">همه دپارتمان‌ها</option>
                  {departmentFilterOptions.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  جستجو در نام محصول، ثبت‌کننده یا بارکد
                </label>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={approvalSearch}
                    onChange={(e) => setApprovalSearch(e.target.value)}
                    placeholder="جستجو..."
                    className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
            </div>

            {filteredPendingRecords.length > 0 && (
              <div className="pt-2.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
                <label className="inline-flex items-center gap-2 text-xs font-black text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    className="w-4 h-4 rounded accent-emerald-600"
                  />
                  <span>
                    انتخاب همه ({toPersianDigits(filteredPendingRecords.length)} مورد در انتظار)
                  </span>
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    سرپرست تأییدکننده: <strong className="text-slate-800 dark:text-slate-200">{defaultUserName}</strong>
                  </span>
                  <button
                    type="button"
                    disabled={selectedCount === 0}
                    onClick={handleApproveSelectedBulk}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:pointer-events-none text-white text-xs font-black shadow-sm transition-colors cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      تأیید گروهی انتخاب‌شده‌ها ({toPersianDigits(selectedCount)}) و ثبت ضایعات تولید
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Pending Records List */}
          {filteredPendingRecords.length === 0 ? (
            <div className="p-10 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-800 text-center space-y-2">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
              <div className="text-sm font-black text-slate-800 dark:text-slate-100">
                هیچ رکورد مازادی در انتظار تأیید نیست
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                اقلام ثبت‌شده توسط پرسنل در بخش «ثبت مازاد پایان روز قبل» برای بررسی و تأیید سرپرست اینجا نمایش داده می‌شوند.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredPendingRecords.map((rec) => {
                const draft = getApprovalDraft(rec);
                const draftNum = roundSurplusQty(
                  Number(toEnglishDigits(draft.qty).replace(/,/g, '')) || 0,
                  3
                );
                const diff = roundSurplusQty(Math.abs(draftNum - rec.recordedQty), 3);
                const isModified = diff > 0;
                const isChecked = Boolean(selectedPendingIds[rec.id]);

                return (
                  <div
                    key={rec.id}
                    className={`p-4 rounded-2xl border transition-all space-y-3.5 ${
                      isChecked
                        ? 'border-emerald-400 dark:border-emerald-500/60 bg-emerald-50/30 dark:bg-emerald-950/15'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                    }`}
                  >
                    {/* Header Row */}
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) =>
                            setSelectedPendingIds((prev) => ({
                              ...prev,
                              [rec.id]: e.target.checked,
                            }))
                          }
                          className="w-4 h-4 mt-1 rounded accent-emerald-600 shrink-0 cursor-pointer"
                        />
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
                              {rec.productName}
                            </span>
                            <span className="px-2 py-0.5 rounded-lg text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                              دپارتمان {rec.departmentName}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-lg text-[10.5px] font-bold ${
                                BARCODE_TYPE_META[rec.barcodeType].badgeClass
                              }`}
                            >
                              {BARCODE_TYPE_META[rec.barcodeType].label}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                            <span>
                              تاریخ تولید:{' '}
                              <strong className="text-slate-800 dark:text-slate-200 tabular-nums">
                                {toPersianDigits(rec.productionDate)}
                              </strong>
                            </span>
                            <span>
                              ثبت‌کننده:{' '}
                              <strong className="text-slate-800 dark:text-slate-200">
                                {rec.recordedBy}
                              </strong>{' '}
                              ({toPersianDigits(rec.recordedDate)} - {formatIsoTimeFa(rec.recordedAt)})
                            </span>
                            {rec.rawBarcode && (
                              <span className="font-mono" dir="ltr">
                                بارکد: {toPersianDigits(rec.rawBarcode)}
                              </span>
                            )}
                          </div>

                          {rec.notes && (
                            <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1 rounded-lg">
                              یادداشت پرسنل: {rec.notes}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-right shrink-0">
                        <div className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
                          مقدار ثبت‌شده پرسنل
                        </div>
                        <div className="text-sm font-black text-amber-900 dark:text-amber-200 tabular-nums">
                          {toPersianDigits(formatWithCommas(rec.recordedQty))} {rec.unit}
                        </div>
                      </div>
                    </div>

                    {/* Supervisor Review Controls */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end pt-2 border-t border-slate-100 dark:border-slate-800">
                      <div className="sm:col-span-3">
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[11px] font-black text-slate-700 dark:text-slate-200">
                            مقدار نهایی تأیید ({rec.unit})
                          </label>
                          {isModified && (
                            <span className="text-[10px] font-black text-amber-600 dark:text-amber-400">
                              اصلاح‌شده
                            </span>
                          )}
                        </div>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={draft.qty}
                          onChange={(e) => setApprovalDraftField(rec, 'qty', e.target.value)}
                          className={`w-full px-3 py-2 rounded-xl border text-center text-sm font-black tabular-nums outline-none ${
                            isModified
                              ? 'border-amber-400 bg-amber-50/40 dark:bg-amber-950/20 text-amber-900 dark:text-amber-200'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white focus:border-emerald-500'
                          }`}
                        />
                      </div>

                      <div className="sm:col-span-5">
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          توضیح یا علت اصلاح سرپرست (اختیاری)
                        </label>
                        <input
                          type="text"
                          value={draft.note}
                          onChange={(e) => setApprovalDraftField(rec, 'note', e.target.value)}
                          placeholder="مثلاً: پس از شمارش مجدد تأیید شد..."
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs outline-none focus:border-emerald-500"
                        />
                      </div>

                      <div className="sm:col-span-4 flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => handleApproveSingle(rec)}
                          className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white text-xs font-black shadow-xs transition-colors cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>تأیید و ثبت ضایعات برگشتی به تولید</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setRejectingId(rejectingId === rec.id ? null : rec.id);
                            setRejectReason('');
                          }}
                          className="inline-flex items-center gap-1 px-3 py-2.5 rounded-xl bg-white dark:bg-slate-950 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800 text-xs font-bold cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>رد</span>
                        </button>
                      </div>
                    </div>

                    {/* Inline Reject Confirmation */}
                    {rejectingId === rec.id && (
                      <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <input
                          type="text"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="علت رد کردن این ردیف (مثلاً: ثبت اشتباه، کالای قابل فروش...)"
                          className="flex-1 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white outline-none"
                        />
                        <div className="flex items-center gap-1.5 justify-end">
                          <ErpButton
                            variant="danger"
                            size="sm"
                            onClick={() => handleRejectRecord(rec)}
                          >
                            تأیید رد کردن
                          </ErpButton>
                          <ErpButton
                            variant="secondary"
                            size="sm"
                            onClick={() => setRejectingId(null)}
                          >
                            انصراف
                          </ErpButton>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-VIEW 3: HISTORY & AUDIT REPORT (سوابق و گزارش ضایعات برگشتی)   */}
      {/* =================================================================== */}
      {subView === 'history' && (
        <div className="space-y-4">
          {/* Filters & Export */}
          <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                    تاریخ تولید
                  </label>
                  {historyDateFilter && (
                    <button
                      type="button"
                      onClick={() => setHistoryDateFilter('')}
                      className="text-[10.5px] font-bold text-rose-600 hover:underline cursor-pointer"
                    >
                      همه
                    </button>
                  )}
                </div>
                <ShamsiDatePicker
                  value={historyDateFilter}
                  onChange={setHistoryDateFilter}
                  placeholder="همه تاریخ‌ها"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  وضعیت
                </label>
                <select
                  value={historyStatusFilter}
                  onChange={(e) =>
                    setHistoryStatusFilter(e.target.value as 'all' | EndOfDaySurplusStatus)
                  }
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-bold outline-none"
                >
                  <option value="all">همه وضعیت‌ها</option>
                  <option value="approved">تأیید و ثبت در ضایعات تولید</option>
                  <option value="pending_approval">در انتظار تأیید</option>
                  <option value="rejected">ردشده</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  دپارتمان
                </label>
                <select
                  value={historyDeptFilter}
                  onChange={(e) => setHistoryDeptFilter(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-bold outline-none"
                >
                  <option value="all">همه دپارتمان‌ها</option>
                  {departmentFilterOptions.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  جستجو
                </label>
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="محصول، کاربر، شماره سفارش..."
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs outline-none"
                />
              </div>

              <div className="flex items-center gap-2 justify-end">
                {(historyDateFilter ||
                  historyStatusFilter !== 'all' ||
                  historyDeptFilter !== 'all' ||
                  historySearch) && (
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setHistoryDateFilter('');
                      setHistoryStatusFilter('all');
                      setHistoryDeptFilter('all');
                      setHistorySearch('');
                    }}
                    icon={<RotateCcw className="w-3.5 h-3.5" />}
                  >
                    پاک‌سازی
                  </ErpButton>
                )}
                <ErpButton
                  variant="secondary"
                  size="sm"
                  onClick={handleExportHistoryExcel}
                  icon={<FileSpreadsheet className="w-4 h-4 text-emerald-600" />}
                >
                  خروجی اکسل
                </ErpButton>
              </div>
            </div>
          </div>

          {/* Department Summary Cards (Approved Returned Waste) */}
          {historyDeptSummaries.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {historyDeptSummaries.map((dep) => (
                <div
                  key={dep.departmentId}
                  className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-rose-500" />
                      {dep.departmentName}
                    </span>
                    <span className="text-[10.5px] font-bold px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 tabular-nums">
                      {toPersianDigits(dep.count)} قلم
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {(Object.entries(dep.qtyByUnit) as [string, number][]).map(([unit, qty]) => (
                      <span
                        key={unit}
                        className="px-2 py-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-black text-rose-700 dark:text-rose-300 tabular-nums"
                      >
                        {toPersianDigits(formatWithCommas(qty))} {unit}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Full Audit Table */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="py-3 px-3 text-right">تاریخ تولید</th>
                    <th className="py-3 px-3 text-right">محصول و دپارتمان</th>
                    <th className="py-3 px-3 text-center">مقدار ثبت پرسنل</th>
                    <th className="py-3 px-3 text-center">مقدار نهایی سرپرست</th>
                    <th className="py-3 px-3 text-right">ثبت‌کننده / تأییدکننده</th>
                    <th className="py-3 px-3 text-center">سفارش تولید متصل</th>
                    <th className="py-3 px-3 text-center">وضعیت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredHistoryRecords.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-10 text-center text-slate-400 font-bold"
                      >
                        رکوردی مطابق با فیلترهای انتخاب‌شده یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    filteredHistoryRecords.map((rec) => {
                      const hasVariance =
                        rec.status === 'approved' &&
                        typeof rec.approvedQty === 'number' &&
                        roundSurplusQty(Math.abs(rec.approvedQty - rec.recordedQty), 3) > 0;
                      return (
                        <tr
                          key={rec.id}
                          className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                        >
                          <td className="py-3 px-3 whitespace-nowrap font-bold text-slate-800 dark:text-slate-200 tabular-nums">
                            <div>{toPersianDigits(rec.productionDate)}</div>
                            <div className="text-[10px] text-slate-400 font-normal">
                              ثبت: {toPersianDigits(rec.recordedDate)}
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="font-black text-slate-900 dark:text-white">
                              {rec.productName}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10.5px] text-slate-500">
                              <span>{rec.departmentName}</span>
                              <span>·</span>
                              <span>{BARCODE_TYPE_META[rec.barcodeType].label}</span>
                              {rec.rawBarcode && (
                                <span className="font-mono" dir="ltr">
                                  ({toPersianDigits(rec.rawBarcode)})
                                </span>
                              )}
                            </div>
                            {(rec.notes || rec.approvalNote) && (
                              <div className="text-[10.5px] text-slate-500 dark:text-slate-400 mt-1 space-y-0.5">
                                {rec.notes && <div>پرسنل: {rec.notes}</div>}
                                {rec.approvalNote && (
                                  <div className="text-emerald-700 dark:text-emerald-400">
                                    سرپرست: {rec.approvalNote}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-center font-bold text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
                            {toPersianDigits(formatWithCommas(rec.recordedQty))} {rec.unit}
                          </td>
                          <td className="py-3 px-3 text-center whitespace-nowrap">
                            {rec.status === 'approved' ? (
                              <div className="space-y-0.5">
                                <span className="font-black text-rose-700 dark:text-rose-300 tabular-nums">
                                  {toPersianDigits(
                                    formatWithCommas(rec.approvedQty ?? rec.recordedQty)
                                  )}{' '}
                                  {rec.unit}
                                </span>
                                {hasVariance && (
                                  <div className="text-[10px] font-bold text-amber-600 dark:text-amber-400">
                                    اصلاح‌شده
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-[11px] text-slate-600 dark:text-slate-300">
                            <div>
                              ثبت: <strong>{rec.recordedBy}</strong>{' '}
                              <span className="text-slate-400">
                                ({formatIsoTimeFa(rec.recordedAt)})
                              </span>
                            </div>
                            {rec.approvedBy && (
                              <div className="mt-0.5">
                                {rec.status === 'rejected' ? 'رد:' : 'تأیید:'}{' '}
                                <strong>{rec.approvedBy}</strong>{' '}
                                <span className="text-slate-400">
                                  ({toPersianDigits(rec.approvedDateShamsi || '')} -{' '}
                                  {formatIsoTimeFa(rec.approvedAt)})
                                </span>
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-center whitespace-nowrap">
                            {rec.linkedDailyOrderNumber ? (
                              <span className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 font-mono text-[11px] font-black text-slate-800 dark:text-slate-200">
                                {toPersianDigits(rec.linkedDailyOrderNumber)}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-center whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10.5px] font-black ${
                                STATUS_META[rec.status].badgeClass
                              }`}
                            >
                              {rec.status === 'approved' && <Lock className="w-3 h-3" />}
                              {STATUS_META[rec.status].label}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
