/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ERP Sub-Module: End-of-Day Surplus Registration & Supervisor Returned Production Waste
 * (ثبت مازاد پایان روز قبل و تأیید سرپرست به‌عنوان ضایعات برگشتی به دپارتمان تولید)
 *
 * Features:
 *  - Dedicated Fast-Entry Modal («افزودن ثبت مازاد پایان روز») with continuous hardware
 *    barcode scanning (auto-add & auto-merge without confirmation prompts) + manual product entry
 *  - Multi-pack count breakdown per product (e.g., 2-pack, 3-pack, 4-pack, custom N-pack)
 *    with aggregated totals in tables/reports and on-screen «مشاهده تفکیک» button (never printed)
 *  - Pre-approval edit & delete for staff; post-approval Revert / Edit / Delete gated by
 *    RBAC permission `production_planning:eod_surplus_manage_approved`
 *  - 80mm thermal receipt print (`printThermalReceipt`) + A4 print + Excel export
 *  - Crash-proof local ErrorBoundary + hardened barcode parsing
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  Package,
  FileSpreadsheet,
  ArrowRight,
  RotateCcw,
  Layers,
  Receipt,
  Printer,
  Boxes,
  Save,
  Zap,
  Coins,
  ChevronDown,
  ChevronLeft,
  FolderTree,
  RefreshCw,
} from 'lucide-react';
import type {
  AppDatabase,
  EndOfDaySurplusBarcodeType,
  EndOfDaySurplusPackBreakdownItem,
  EndOfDaySurplusRecord,
  EndOfDaySurplusStatus,
  Product,
  User,
} from '../types';
import {
  formatWithCommas,
  getRelativeJalaliDate,
  getTodayJalali,
  matchPersianString,
  printElement,
  printThermalReceipt,
  toEnglishDigits,
  toPersianDigits,
} from '../utils/persianUtils';
import { parseScannedBarcode } from '../utils/barcodeParser';
import { getPeriodBarcodeSettings } from '../utils/periodIsolation';
import { nextSimpleId } from '../utils/simpleId';
import { exportRowsToExcel } from '../utils/tableIoUtils';
import {
  deleteSurplusRecordInDb,
  getNowJalaliTimestampStr,
  isGramUnit,
  isKilogramUnit,
  isWeightBasedUnit,
  mergePackBreakdowns,
  normalizeJalaliDateStr,
  postApprovedSurplusToDailyOrders,
  resolveBarcodeQuantityForProduct,
  resolveProductDepartmentForSurplus,
  revertApprovedSurplusRecord,
  roundSurplusQty,
  sumPackBreakdownQty,
  updateSurplusRecordInDb,
} from '../utils/surplusWastePosting';
import { canManageApprovedSurplus } from '../shared/rbac';
import ShamsiDatePicker from './ShamsiDatePicker';
import SearchableSelect from './SearchableSelect';
import { ErpButton, KpiStrip, UnifiedModal } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';

interface EndOfDaySurplusWasteTabProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  activePeriodName?: string;
  currentUser?: User | null;
  currentUserName?: string;
  activeBranchId?: string;
  activeBranchName?: string;
  onNavigateToDailyOrders?: () => void;
}

type SubViewId = 'entry' | 'approval' | 'history';

interface FastEntrySessionItem {
  key: string;
  product: Product;
  departmentId: string;
  departmentName: string;
  unit: string;
  qty: number;
  barcodeType: EndOfDaySurplusBarcodeType;
  rawBarcode?: string;
  packBreakdown: EndOfDaySurplusPackBreakdownItem[];
  note: string;
  scanCount: number;
  lastAddedLabel?: string;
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
    label: 'تأیید و ثبت در گزارش تولید',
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

function getStatusMeta(status?: string) {
  return STATUS_META[status as EndOfDaySurplusStatus] || STATUS_META.pending_approval;
}

function getBarcodeTypeMeta(type?: string) {
  return BARCODE_TYPE_META[type as EndOfDaySurplusBarcodeType] || BARCODE_TYPE_META.manual;
}

function escapeHtml(text?: string | number | null): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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

function getSingleTapDeltaForUnit(unit: string): number {
  if (isKilogramUnit(unit)) return 0.25;
  if (isGramUnit(unit)) return 100;
  return 1;
}

function sumPackBreakdownCount(
  breakdown?: EndOfDaySurplusPackBreakdownItem[] | null
): number {
  if (!Array.isArray(breakdown) || breakdown.length === 0) return 0;
  let total = 0;
  for (const item of breakdown) {
    if (!item) continue;
    const count = Number(item.packCount) || 0;
    if (count > 0) total += count;
  }
  return roundSurplusQty(total, 3);
}

function formatPackSizeLabel(packSize: number, unit: string): string {
  if (isWeightBasedUnit(unit)) {
    return `بسته ${toPersianDigits(formatWithCommas(packSize))} ${unit}`;
  }
  return `بسته ${toPersianDigits(formatWithCommas(packSize))}تایی`;
}

// ============================================================================
// Local ErrorBoundary so hardware scanner anomalies can NEVER white-screen UI
// ============================================================================
class SurplusErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; errorMsg: string }
> {
  declare props: { children: React.ReactNode };
  declare state: { hasError: boolean; errorMsg: string };
  declare setState: (next: { hasError: boolean; errorMsg: string }) => void;

  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMsg: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return {
      hasError: true,
      errorMsg: error?.message || 'خطای غیرمنتظره در پردازش فرم مازاد پایان روز',
    };
  }

  componentDidCatch(error: Error) {
    console.error('[EndOfDaySurplusWasteTab] Caught render error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="p-6 rounded-2xl border border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 text-center space-y-3"
          dir="rtl"
        >
          <AlertTriangle className="w-8 h-8 text-rose-600 mx-auto" />
          <div className="text-sm font-black text-rose-900 dark:text-rose-200">
            خطایی در نمایش بخش مازاد پایان روز رخ داد
          </div>
          <p className="text-xs text-rose-700 dark:text-rose-300 max-w-md mx-auto">
            {this.state.errorMsg}
          </p>
          <ErpButton
            variant="primary"
            size="sm"
            onClick={() => this.setState({ hasError: false, errorMsg: '' })}
            icon={<RotateCcw className="w-3.5 h-3.5" />}
          >
            بارگذاری مجدد بخش
          </ErpButton>
        </div>
      );
    }
    return this.props.children;
  }
}

// ============================================================================
// Pack Breakdown Editor Subcomponent (Reusable in Fast-Entry & Edit Modal)
// ============================================================================
function PackBreakdownEditor({
  breakdown,
  unit,
  onChange,
}: {
  breakdown: EndOfDaySurplusPackBreakdownItem[];
  unit: string;
  onChange: (next: EndOfDaySurplusPackBreakdownItem[]) => void;
}) {
  const [customSize, setCustomSize] = useState<string>('');
  const [customCount, setCustomCount] = useState<string>('1');

  const handleAddCustom = () => {
    const size = roundSurplusQty(
      Number(toEnglishDigits(customSize).replace(/,/g, '')) || 0,
      3
    );
    const count = roundSurplusQty(
      Number(toEnglishDigits(customCount).replace(/,/g, '')) || 0,
      3
    );
    if (size <= 0 || count <= 0) return;
    onChange(mergePackBreakdowns(breakdown, [{ packSize: size, packCount: count }]));
    setCustomSize('');
    setCustomCount('1');
  };

  const handleAdjustPackCount = (packSize: number, delta: number) => {
    const next = breakdown
      .map((item) =>
        item.packSize === packSize
          ? { ...item, packCount: roundSurplusQty(item.packCount + delta, 3) }
          : item
      )
      .filter((item) => item.packCount > 0);
    onChange(next);
  };

  const handleSetPackCount = (packSize: number, raw: string) => {
    const val = roundSurplusQty(Number(toEnglishDigits(raw).replace(/,/g, '')) || 0, 3);
    if (val <= 0) {
      onChange(breakdown.filter((item) => item.packSize !== packSize));
      return;
    }
    onChange(
      breakdown.map((item) =>
        item.packSize === packSize ? { ...item, packCount: val } : item
      )
    );
  };

  const isWeight = isWeightBasedUnit(unit);
  const totalUnits = sumPackBreakdownQty(breakdown);
  const totalPacks = sumPackBreakdownCount(breakdown);

  return (
    <div className="p-3 rounded-xl bg-sky-50/50 dark:bg-sky-950/20 border border-sky-200/80 dark:border-sky-800/60 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px] font-black text-sky-900 dark:text-sky-200 flex items-center gap-1.5">
          <Boxes className="w-3.5 h-3.5 text-sky-600" />
          <span>
            {isWeight
              ? `تفکیک بسته‌بندی وزنی (تعداد بسته × وزن هر بسته بر حسب ${unit})`
              : 'تفکیک بسته‌بندی (تعداد بسته × تعداد در هر بسته)'}
          </span>
        </div>
        {totalUnits > 0 && (
          <span className="text-[11px] font-black text-sky-700 dark:text-sky-300 tabular-nums">
            جمع تفکیک: {toPersianDigits(formatWithCommas(totalPacks))} بسته ·{' '}
            {toPersianDigits(formatWithCommas(totalUnits))} {unit}
          </span>
        )}
      </div>

      {/* Custom Pack Input */}
      <div className="grid grid-cols-12 gap-2 items-center">
        <input
          type="number"
          min={isWeight ? 0.001 : 1}
          step="any"
          value={customSize}
          onChange={(e) => setCustomSize(e.target.value)}
          placeholder={
            isWeight
              ? `وزن هر بسته (${unit} - مثلاً ${isKilogramUnit(unit) ? '۰.۳' : '۳۰۰'})`
              : 'تعداد در بسته (مثلاً ۵)'
          }
          className="col-span-5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none focus:border-sky-500"
        />
        <input
          type="number"
          min={1}
          step="any"
          value={customCount}
          onChange={(e) => setCustomCount(e.target.value)}
          placeholder="تعداد بسته"
          className="col-span-4 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none focus:border-sky-500"
        />
        <button
          type="button"
          onClick={handleAddCustom}
          className="col-span-3 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-black cursor-pointer"
        >
          افزودن
        </button>
      </div>

      {/* Current Pack Rows */}
      {breakdown.length > 0 && (
        <div className="space-y-1.5 pt-1">
          {breakdown.map((item) => {
            const subTotal = roundSurplusQty(item.packSize * item.packCount, 3);
            return (
              <div
                key={item.packSize}
                className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs"
              >
                <div className="font-black text-slate-800 dark:text-slate-100">
                  {formatPackSizeLabel(item.packSize, unit)}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleAdjustPackCount(item.packSize, -1)}
                    className="w-6 h-6 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-rose-100 text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={item.packCount}
                    onChange={(e) => handleSetPackCount(item.packSize, e.target.value)}
                    className="w-14 px-1.5 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-center font-black tabular-nums text-slate-900 dark:text-white outline-none"
                  />
                  <span className="text-[11px] text-slate-500">بسته</span>
                  <button
                    type="button"
                    onClick={() => handleAdjustPackCount(item.packSize, 1)}
                    className="w-6 h-6 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-emerald-100 text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <span className="text-[11px] font-black text-sky-700 dark:text-sky-300 tabular-nums mr-1">
                    = {toPersianDigits(formatWithCommas(subTotal))} {unit}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onChange(breakdown.filter((b) => b.packSize !== item.packSize))
                    }
                    className="p-1 rounded text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                    title={isWeight ? 'حذف این وزن بسته' : 'حذف این سایز بسته'}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function EndOfDaySurplusWasteTabInner({
  db,
  onUpdateDb,
  activePeriodId,
  activePeriodName,
  currentUser = null,
  currentUserName = '',
  activeBranchId = '',
  activeBranchName = '',
  onNavigateToDailyOrders,
}: EndOfDaySurplusWasteTabProps) {
  const toast = useErpFeedback();

  const todayJalali = useMemo(() => getTodayJalali(), []);
  const yesterdayJalali = useMemo(() => getRelativeJalaliDate(-1), []);

  const effectiveUser = currentUser || db.currentUser || null;
  const canManageApproved = useMemo(
    () => canManageApprovedSurplus(effectiveUser),
    [effectiveUser]
  );

  const defaultUserName =
    currentUserName.trim() ||
    effectiveUser?.fullName ||
    effectiveUser?.name ||
    effectiveUser?.username ||
    'کاربر سامانه';

  const [subView, setSubView] = useState<SubViewId>('entry');

  // ==================== MASTER DATA ====================
  const periodProducts = useMemo(
    () =>
      (db.products || [])
        .filter((p) => p && !p.isWip && (!p.periodId || p.periodId === activePeriodId))
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'fa')),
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
      .sort((a, b) => String(b.recordedAt || '').localeCompare(String(a.recordedAt || '')));
  }, [db.endOfDaySurplusRecords, activePeriodId]);

  const pendingRecordsAll = useMemo(
    () => periodRecords.filter((r) => r.status === 'pending_approval'),
    [periodRecords]
  );

  const approvedRecordsAll = useMemo(
    () => periodRecords.filter((r) => r.status === 'approved'),
    [periodRecords]
  );

  // ==================== ENTRY CONTEXT ====================
  const [productionDate, setProductionDate] = useState<string>(yesterdayJalali);
  const [recorderName, setRecorderName] = useState<string>(defaultUserName);
  const normalizedEntryDate = useMemo(
    () => normalizeJalaliDateStr(productionDate),
    [productionDate]
  );

  const entryDateRecords = useMemo(() => {
    return periodRecords.filter(
      (r) => normalizeJalaliDateStr(r.productionDate) === normalizedEntryDate
    );
  }, [periodRecords, normalizedEntryDate]);

  const entryDatePendingRecords = useMemo(
    () => entryDateRecords.filter((r) => r.status === 'pending_approval'),
    [entryDateRecords]
  );

  // ==================== FAST-ENTRY MODAL («افزودن ثبت مازاد پایان روز / ضایعات اتفاقی تولید») ====================
  const [fastEntryOpen, setFastEntryOpen] = useState<boolean>(false);
  const [fastEntryMode, setFastEntryMode] = useState<'eod_surplus' | 'accidental_production_waste'>('eod_surplus');
  const [sessionItems, setSessionItems] = useState<FastEntrySessionItem[]>([]);
  const [fastBarcodeInput, setFastBarcodeInput] = useState<string>('');
  const [lastScanFeedback, setLastScanFeedback] = useState<{
    tone: 'success' | 'warning' | 'error';
    message: string;
    unknownRawBarcode?: string;
  } | null>(null);
  const [expandedPackItemKey, setExpandedPackItemKey] = useState<string | null>(null);

  // Manual add controls inside Fast-Entry Modal
  const [manualProductId, setManualProductId] = useState<string>('');
  const [manualQtyInput, setManualQtyInput] = useState<string>('1');
  const [manualPackSizeInput, setManualPackSizeInput] = useState<string>('');
  const [manualPackCountInput, setManualPackCountInput] = useState<string>('');

  const fastScanInputRef = useRef<HTMLInputElement | null>(null);

  const focusScannerInput = () => {
    window.setTimeout(() => {
      try {
        fastScanInputRef.current?.focus();
      } catch {
        // ignore focus errors
      }
    }, 30);
  };

  useEffect(() => {
    if (fastEntryOpen) {
      focusScannerInput();
    }
  }, [fastEntryOpen]);

  const manualProductOptions = useMemo(
    () =>
      periodProducts.map((p) => {
        const dept = resolveProductDepartmentForSurplus(
          p,
          db.productCategories || [],
          db.departments || [],
          activePeriodId
        );
        const unitLabel = String(p.unit || 'عدد');
        return {
          value: p.id,
          label: `${p.name} (${unitLabel}) — ${dept.departmentName}`,
          searchText: `${p.name || ''} ${p.code || ''} ${p.sku || ''} ${p.barcode || ''} ${p.itemIdentifierCode || ''} ${p.dibalPluCode || ''} ${dept.departmentName}`,
        };
      }),
    [periodProducts, db.productCategories, db.departments, activePeriodId]
  );

  const openFastEntryModal = (mode: 'eod_surplus' | 'accidental_production_waste' = 'eod_surplus') => {
    setFastEntryMode(mode);
    setSessionItems([]);
    setFastBarcodeInput('');
    setLastScanFeedback(null);
    setExpandedPackItemKey(null);
    setManualProductId('');
    setManualQtyInput('1');
    setManualPackSizeInput('');
    setManualPackCountInput('');
    setFastEntryOpen(true);
  };

  const addOrMergeSessionItem = (params: {
    product: Product;
    deltaQty: number;
    unit: string;
    barcodeType: EndOfDaySurplusBarcodeType;
    rawBarcode?: string;
    packToAdd?: EndOfDaySurplusPackBreakdownItem;
    note?: string;
  }) => {
    const { product, deltaQty, unit, barcodeType, rawBarcode, packToAdd, note } = params;
    const safeDelta = roundSurplusQty(deltaQty, 3);
    if (safeDelta <= 0) return;

    const dept = resolveProductDepartmentForSurplus(
      product,
      db.productCategories || [],
      db.departments || [],
      activePeriodId
    );

    let finalTotal = safeDelta;

    setSessionItems((prev) => {
      const idx = prev.findIndex((it) => it.product.id === product.id);
      if (idx !== -1) {
        const existing = prev[idx];
        const nextPackBreakdown = packToAdd
          ? mergePackBreakdowns(existing.packBreakdown, [packToAdd])
          : existing.packBreakdown;
        const nextQty = roundSurplusQty(existing.qty + safeDelta, 3);
        finalTotal = nextQty;
        const updated: FastEntrySessionItem = {
          ...existing,
          qty: nextQty,
          rawBarcode: rawBarcode || existing.rawBarcode,
          packBreakdown: nextPackBreakdown,
          note: note ? [existing.note, note].filter(Boolean).join(' | ') : existing.note,
          scanCount: existing.scanCount + 1,
          lastAddedLabel: `+${toPersianDigits(formatWithCommas(safeDelta))} ${unit}`,
        };
        // Move most recently scanned item to top so operator sees it immediately
        const rest = prev.filter((_, i) => i !== idx);
        return [updated, ...rest];
      }

      const newItem: FastEntrySessionItem = {
        key: `${product.id}-${Date.now().toString(36)}`,
        product,
        departmentId: dept.departmentId,
        departmentName: dept.departmentName,
        unit,
        qty: safeDelta,
        barcodeType,
        rawBarcode,
        packBreakdown: packToAdd ? mergePackBreakdowns([packToAdd]) : [],
        note: note || '',
        scanCount: 1,
        lastAddedLabel: `+${toPersianDigits(formatWithCommas(safeDelta))} ${unit}`,
      };
      return [newItem, ...prev];
    });

    setLastScanFeedback({
      tone: 'success',
      message: `«${product.name}» (+${toPersianDigits(formatWithCommas(safeDelta))} ${unit}${
        packToAdd ? ` · ${formatPackSizeLabel(packToAdd.packSize, unit)}` : ''
      }) به لیست اضافه شد — جمع: ${toPersianDigits(formatWithCommas(finalTotal))} ${unit}`,
    });
  };

  const handleFastBarcodeScanSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = fastBarcodeInput;
    setFastBarcodeInput('');
    focusScannerInput();

    try {
      const normalized = toEnglishDigits(String(raw || ''))
        .replace(/[\x00-\x1F\x7F]/g, '')
        .trim();
      if (!normalized) return;

      const parsed = parseScannedBarcode(normalized, periodProducts, barcodeSettings);

      if (parsed.matchedProduct) {
        const converted = resolveBarcodeQuantityForProduct(parsed, parsed.matchedProduct);
        const barcodeType: EndOfDaySurplusBarcodeType =
          parsed.type === 'weighted'
            ? 'weighted'
            : parsed.type === 'count'
            ? 'count'
            : 'simple';

        const qtyToAdd = converted.suggestedQty > 0 ? converted.suggestedQty : 1;

        // Auto-track packBreakdown for BOTH weighted/kg products (weight per pack × pack count)
        // and count-based composite barcodes (units per pack × pack count)
        let packToAdd: EndOfDaySurplusPackBreakdownItem | undefined;
        if (parsed.type === 'weighted' || isWeightBasedUnit(converted.unit)) {
          if (qtyToAdd > 0) {
            packToAdd = { packSize: qtyToAdd, packCount: 1 };
          }
        } else if (parsed.type === 'count' && qtyToAdd >= 1) {
          packToAdd = { packSize: qtyToAdd, packCount: 1 };
        }

        addOrMergeSessionItem({
          product: parsed.matchedProduct,
          deltaQty: qtyToAdd,
          unit: converted.unit,
          barcodeType,
          rawBarcode: parsed.rawBarcode || normalized,
          packToAdd,
        });

        if (converted.warning) {
          setLastScanFeedback({
            tone: 'warning',
            message: `«${parsed.matchedProduct.name}» اضافه شد — توجه: ${converted.warning}`,
          });
        }
      } else {
        const extractedHint =
          parsed.isVariable && parsed.itemCode
            ? ` (کد کالای استخراج‌شده: ${toPersianDigits(parsed.itemCode)})`
            : '';
        setLastScanFeedback({
          tone: 'error',
          message: `بارکد «${toPersianDigits(normalized)}»${extractedHint} در فهرست محصولات یافت نشد. می‌توانید از بخش افزودن دستی محصول را انتخاب کنید.`,
          unknownRawBarcode: normalized,
        });
      }
    } catch (err: any) {
      console.error('[FastBarcodeScan] Parse error:', err);
      setLastScanFeedback({
        tone: 'error',
        message: 'خطا در خوانش بارکد ورودی. لطفاً مجدداً اسکن کنید یا کالا را دستی انتخاب نمایید.',
      });
    }
  };

  const handleManualAddToSession = () => {
    if (!manualProductId) {
      toast.warning('ابتدا محصول را انتخاب کنید.');
      return;
    }
    const product = periodProducts.find((p) => p.id === manualProductId);
    if (!product) {
      toast.error('محصول انتخاب‌شده یافت نشد.');
      return;
    }
    const unit = String(product.unit || 'عدد').trim() || 'عدد';

    const packSize = roundSurplusQty(
      Number(toEnglishDigits(manualPackSizeInput).replace(/,/g, '')) || 0,
      3
    );
    const rawPackCount = roundSurplusQty(
      Number(toEnglishDigits(manualPackCountInput).replace(/,/g, '')) || 0,
      3
    );
    const packCount =
      rawPackCount > 0
        ? rawPackCount
        : packSize > 0 && !manualPackCountInput.trim()
        ? 1
        : 0;

    let qty = roundSurplusQty(
      Number(toEnglishDigits(manualQtyInput).replace(/,/g, '')) || 0,
      3
    );
    let packToAdd: EndOfDaySurplusPackBreakdownItem | undefined;

    if (packSize > 0 && packCount > 0) {
      packToAdd = { packSize, packCount };
      qty = roundSurplusQty(packSize * packCount, 3);
    }

    if (qty <= 0) {
      toast.error('مقدار باید بزرگ‌تر از صفر باشد.');
      return;
    }

    addOrMergeSessionItem({
      product,
      deltaQty: qty,
      unit,
      barcodeType: 'manual',
      rawBarcode: lastScanFeedback?.unknownRawBarcode || product.barcode || undefined,
      packToAdd,
    });

    setManualProductId('');
    setManualQtyInput('1');
    setManualPackSizeInput('');
    setManualPackCountInput('');
    focusScannerInput();
  };

  const handleUpdateSessionItemPackBreakdown = (
    key: string,
    nextBreakdown: EndOfDaySurplusPackBreakdownItem[]
  ) => {
    setSessionItems((prev) =>
      prev.map((it) => {
        if (it.key !== key) return it;
        const packSum = sumPackBreakdownQty(nextBreakdown);
        return {
          ...it,
          packBreakdown: nextBreakdown,
          qty: packSum > 0 ? packSum : it.qty,
        };
      })
    );
  };

  const handleUpdateSessionItemQty = (key: string, rawVal: string) => {
    const val = roundSurplusQty(Number(toEnglishDigits(rawVal).replace(/,/g, '')) || 0, 3);
    setSessionItems((prev) =>
      prev.map((it) => (it.key === key ? { ...it, qty: val } : it))
    );
  };

  const handleCommitSessionItems = () => {
    const validItems = sessionItems.filter((it) => it.qty > 0);
    if (validItems.length === 0) {
      toast.warning('حداقل یک محصول با مقدار معتبر در لیست وارد کنید.');
      return;
    }

    const cleanRecorder = recorderName.trim() || defaultUserName;
    const targetDate = normalizeJalaliDateStr(productionDate) || yesterdayJalali;
    const nowIso = new Date().toISOString();

    let nextRecords = [...(db.endOfDaySurplusRecords || [])];
    let createdCount = 0;
    let mergedCount = 0;

    for (const item of validItems) {
      // Auto-merge with existing pending_approval record for the SAME product + productionDate + category
      const targetCat = fastEntryMode === 'accidental_production_waste' ? 'accidental_production_waste' : 'eod_surplus';
      const existingIdx = nextRecords.findIndex(
        (r) =>
          r &&
          (!r.periodId || r.periodId === activePeriodId) &&
          r.status === 'pending_approval' &&
          r.productId === item.product.id &&
          normalizeJalaliDateStr(r.productionDate) === targetDate &&
          (r.wasteSurplusCategory || 'eod_surplus') === targetCat
      );

      if (existingIdx !== -1) {
        const prevRec = nextRecords[existingIdx];
        const mergedBreakdown = mergePackBreakdowns(prevRec.packBreakdown, item.packBreakdown);
        const mergedQty = roundSurplusQty((Number(prevRec.recordedQty) || 0) + item.qty, 3);
        const mergedNotes = [prevRec.notes, item.note.trim()].filter(Boolean).join(' | ');
        nextRecords[existingIdx] = {
          ...prevRec,
          recordedQty: mergedQty,
          recordedBy: cleanRecorder,
          recordedAt: nowIso,
          rawBarcode: item.rawBarcode || prevRec.rawBarcode,
          packBreakdown: mergedBreakdown.length > 0 ? mergedBreakdown : undefined,
          notes: mergedNotes || undefined,
          sourceType: prevRec.sourceType || (targetCat === 'accidental_production_waste' ? 'accidental_production_waste' : 'eod_surplus'),
          wasteSurplusCategory: prevRec.wasteSurplusCategory || targetCat,
          dispositionStatus: prevRec.dispositionStatus || 'pending_disposition',
        };
        mergedCount += 1;
      } else {
        const newId = nextSimpleId(nextRecords, 'endOfDaySurplusRecords');
        const cleanBreakdown = mergePackBreakdowns(item.packBreakdown);
        const newRecord: EndOfDaySurplusRecord = {
          id: newId,
          periodId: activePeriodId,
          branchId: activeBranchId || undefined,
          branchName: activeBranchName || undefined,
          productionDate: targetDate,
          recordedDate: todayJalali,
          recordedAt: nowIso,
          recordedBy: cleanRecorder,
          productId: item.product.id,
          productName: item.product.name,
          productCode:
            item.product.code ||
            item.product.itemIdentifierCode ||
            item.product.sku ||
            item.product.barcode ||
            undefined,
          departmentId: item.departmentId,
          departmentName: item.departmentName,
          rawBarcode: item.rawBarcode || undefined,
          barcodeType: item.barcodeType,
          recordedQty: item.qty,
          unit: item.unit,
          packBreakdown: cleanBreakdown.length > 0 ? cleanBreakdown : undefined,
          notes: item.note.trim() || undefined,
          status: 'pending_approval',
          sourceType: targetCat === 'accidental_production_waste' ? 'accidental_production_waste' : 'eod_surplus',
          wasteSurplusCategory: targetCat,
          dispositionStatus: 'pending_disposition',
        };
        nextRecords = [newRecord, ...nextRecords];
        createdCount += 1;
      }
    }

    onUpdateDb({
      ...db,
      endOfDaySurplusRecords: nextRecords,
    });

    setFastEntryOpen(false);
    setSessionItems([]);
    const modeLabel =
      fastEntryMode === 'accidental_production_waste'
        ? 'ضایعات اتفاقی حین تولید'
        : 'مازاد پایان روز';
    toast.success(
      `${toPersianDigits(createdCount + mergedCount)} قلم ${modeLabel} ثبت شد${
        mergedCount > 0 ? ` (${toPersianDigits(mergedCount)} مورد با ثبت قبلی همان روز جمع شد)` : ''
      }.`
    );
  };

  // ==================== PACK BREAKDOWN VIEWER MODAL (On-screen only, never printed) ====================
  const [viewingBreakdownRecord, setViewingBreakdownRecord] =
    useState<EndOfDaySurplusRecord | null>(null);

  // ==================== EDIT RECORD MODAL (Pre-approval OR authorized post-approval) ====================
  const [editingRecord, setEditingRecord] = useState<EndOfDaySurplusRecord | null>(null);
  const [editQty, setEditQty] = useState<string>('');
  const [editApprovedQty, setEditApprovedQty] = useState<string>('');
  const [editDate, setEditDate] = useState<string>('');
  const [editNote, setEditNote] = useState<string>('');
  const [editApprovalNote, setEditApprovalNote] = useState<string>('');
  const [editPackBreakdown, setEditPackBreakdown] = useState<EndOfDaySurplusPackBreakdownItem[]>(
    []
  );

  const openEditRecordModal = (rec: EndOfDaySurplusRecord) => {
    if (rec.status !== 'pending_approval' && !canManageApproved) {
      toast.error('شما مجوز ویرایش رکوردهای تأییدشده یا ردشده را ندارید.');
      return;
    }
    setEditingRecord(rec);
    setEditQty(String(rec.recordedQty));
    setEditApprovedQty(String(rec.approvedQty ?? rec.recordedQty));
    setEditDate(rec.productionDate);
    setEditNote(rec.notes || '');
    setEditApprovalNote(rec.approvalNote || '');
    setEditPackBreakdown(
      Array.isArray(rec.packBreakdown) ? rec.packBreakdown.map((b) => ({ ...b })) : []
    );
  };

  const handleSaveEditModal = () => {
    if (!editingRecord) return;
    const nextRecordedQty = roundSurplusQty(
      Number(toEnglishDigits(editQty).replace(/,/g, '')) || 0,
      3
    );
    const nextApprovedQty =
      editingRecord.status === 'approved'
        ? roundSurplusQty(
            Number(toEnglishDigits(editApprovedQty).replace(/,/g, '')) || 0,
            3
          )
        : undefined;

    const res = updateSurplusRecordInDb({
      db,
      recordId: editingRecord.id,
      recordedQty: nextRecordedQty,
      approvedQty: nextApprovedQty,
      packBreakdown: editPackBreakdown,
      productionDate: editDate,
      notes: editNote,
      approvalNote: editApprovalNote,
      actorName: defaultUserName,
      activePeriodId,
    });

    if (!res.success) {
      toast.error(res.error || 'خطا در ویرایش رکورد مازاد.');
      return;
    }

    onUpdateDb({
      ...db,
      endOfDaySurplusRecords: res.updatedSurplusRecords,
      dailyDepartmentOrders: res.updatedDailyOrders,
    });
    setEditingRecord(null);
    toast.success(`رکورد «${editingRecord.productName}» با موفقیت بروزرسانی شد.`);
  };

  // ==================== REVERT / DELETE CONFIRMATION MODALS ====================
  const [revertingRecord, setRevertingRecord] = useState<EndOfDaySurplusRecord | null>(null);
  const [deletingRecord, setDeletingRecord] = useState<EndOfDaySurplusRecord | null>(null);

  const handleConfirmRevert = () => {
    if (!revertingRecord) return;
    if (!canManageApproved) {
      toast.error('مجوز برگشت از تأیید برای حساب کاربری شما فعال نیست.');
      return;
    }
    const res = revertApprovedSurplusRecord({
      db,
      recordId: revertingRecord.id,
      revertedBy: defaultUserName,
    });
    if (!res.success) {
      toast.error(res.error || 'خطا در برگشت از تأیید.');
      return;
    }
    onUpdateDb({
      ...db,
      endOfDaySurplusRecords: res.updatedSurplusRecords,
      dailyDepartmentOrders: res.updatedDailyOrders,
    });
    toast.success(
      `رکورد «${revertingRecord.productName}» به وضعیت «در انتظار تأیید» بازگردانده شد و آماده ویرایش یا حذف است.`
    );
    setRevertingRecord(null);
  };

  const handleConfirmDelete = () => {
    if (!deletingRecord) return;
    if (deletingRecord.status !== 'pending_approval' && !canManageApproved) {
      toast.error('مجوز حذف رکوردهای تأییدشده برای شما فعال نیست.');
      return;
    }
    const res = deleteSurplusRecordInDb({
      db,
      recordId: deletingRecord.id,
    });
    if (!res.success) {
      toast.error('خطا در حذف رکورد.');
      return;
    }
    onUpdateDb({
      ...db,
      endOfDaySurplusRecords: res.updatedSurplusRecords,
      dailyDepartmentOrders: res.updatedDailyOrders,
    });
    toast.success(`رکورد «${deletingRecord.productName}» به‌طور کامل حذف شد.`);
    setDeletingRecord(null);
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
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'all' | EndOfDaySurplusStatus>(
    'all'
  );
  const [historyDeptFilter, setHistoryDeptFilter] = useState<string>('all');
  const [historySearch, setHistorySearch] = useState<string>('');
  const [historyViewMode, setHistoryViewMode] = useState<'daily_tree' | 'flat_table'>('daily_tree');
  const [expandedHistoryDays, setExpandedHistoryDays] = useState<Set<string>>(new Set());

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

  const surplusProductLookup = useMemo(() => {
    const byId = new Map<string, Product>();
    const byCode = new Map<string, Product>();
    for (const p of db.products || []) {
      if (p.id && !byId.has(p.id)) byId.set(p.id, p);
      const normCode = toEnglishDigits(p.code || '').trim().toLowerCase();
      if (normCode && !byCode.has(normCode)) byCode.set(normCode, p);
    }
    // Prefer active period products over fallback records
    for (const p of periodProducts) {
      if (p.id) byId.set(p.id, p);
      const normCode = toEnglishDigits(p.code || '').trim().toLowerCase();
      if (normCode) byCode.set(normCode, p);
    }
    return { byId, byCode };
  }, [db.products, periodProducts]);

  const computeRecordCogsRial = (r: EndOfDaySurplusRecord) => {
    const prod =
      surplusProductLookup.byId.get(r.productId) ||
      (r.productCode
        ? surplusProductLookup.byCode.get(toEnglishDigits(r.productCode).trim().toLowerCase())
        : undefined);
    const qty = Number(r.approvedQty ?? r.recordedQty) || 0;
    const rawCogs = Number(prod?.cogsPrice || 0);
    const hasFormula = Boolean(
      prod &&
        (db.productFormulas || []).some(
          (f) =>
            (!f.periodId || f.periodId === activePeriodId) &&
            (f.productId === prod.id || (prod.code && f.productId === prod.code)) &&
            Array.isArray(f.ingredients) &&
            f.ingredients.length > 0
        )
    );
    const fallbackSalePrice = Number(prod?.approvedPrice || prod?.salePrice || 0);
    const unitCogs =
      Number.isFinite(rawCogs) && rawCogs > 0 && hasFormula
        ? rawCogs
        : Number.isFinite(rawCogs) && rawCogs > 0
          ? rawCogs
          : fallbackSalePrice;
    const usedSaleFallback = !(Number.isFinite(rawCogs) && rawCogs > 0) && fallbackSalePrice > 0;
    if (qty <= 0) {
      return { amountRial: 0, unitCogs, missingCogs: false, usedSaleFallback };
    }
    if (!Number.isFinite(unitCogs) || unitCogs <= 0) {
      return { amountRial: 0, unitCogs: 0, missingCogs: true, usedSaleFallback: false };
    }
    const recUnit = r.unit || prod?.unit || 'عدد';
    const prodUnit = prod?.unit || recUnit;
    let effectiveQty = qty;
    if (isGramUnit(recUnit) && isKilogramUnit(prodUnit)) {
      effectiveQty = qty / 1000;
    } else if (isKilogramUnit(recUnit) && isGramUnit(prodUnit)) {
      effectiveQty = qty * 1000;
    }
    return {
      amountRial: Math.round(effectiveQty * unitCogs),
      unitCogs,
      missingCogs: false,
      usedSaleFallback,
    };
  };

  /** محاسبه مجدد بهای تمام‌شده برای همه رکوردهای دوره فعال که هنوز سند قطعی تعیین تکلیف ندارند */
  const handleRecalculateUnpostedCosts = () => {
    const nowIso = new Date().toISOString();
    let updatedCount = 0;
    let skippedFinalizedCount = 0;
    let totalRecalcRial = 0;

    const nextRecords = (db.endOfDaySurplusRecords || []).map((rec) => {
      if (!rec || (rec.periodId && rec.periodId !== activePeriodId)) return rec;
      const hasFinalDoc = rec.dispositionStatus === 'disposed' && Boolean(rec.dispositionEntryId);
      if (hasFinalDoc) {
        skippedFinalizedCount += 1;
        return rec;
      }
      const cogs = computeRecordCogsRial(rec);
      updatedCount += 1;
      totalRecalcRial += cogs.amountRial;
      return {
        ...rec,
        unitCostRial: cogs.unitCogs,
        totalCostRial: cogs.amountRial,
        costSource: (cogs.usedSaleFallback ? 'sale_price' : 'formula') as 'sale_price' | 'formula',
        recalculatedAt: nowIso,
      };
    });

    if (updatedCount === 0) {
      toast.warning(
        skippedFinalizedCount > 0
          ? `همه ${toPersianDigits(skippedFinalizedCount)} رکورد این دوره دارای سند قطعی هستند و نیازی به بازمحاسبه ندارند.`
          : 'رکوردی در دوره فعال برای محاسبه مجدد یافت نشد.'
      );
      return;
    }

    onUpdateDb({
      ...db,
      endOfDaySurplusRecords: nextRecords,
    });
    toast.success(
      `بهای تمام‌شده ${toPersianDigits(updatedCount)} رکورد بدون سند قطعی با موفقیت بازمحاسبه شد (جمع: ${toPersianDigits(
        formatWithCommas(totalRecalcRial)
      )} ریال${
        skippedFinalizedCount > 0
          ? ` · ${toPersianDigits(skippedFinalizedCount)} سند قطعی بدون تغییر ماند`
          : ''
      }).`
    );
  };

  const historyDeptSummaries = useMemo(() => {
    const map = new Map<
      string,
      {
        departmentId: string;
        departmentName: string;
        count: number;
        qtyByUnit: Record<string, number>;
        totalCogsRial: number;
        missingCogsCount: number;
      }
    >();
    for (const r of filteredHistoryRecords) {
      if (r.status !== 'approved') continue;
      const g = map.get(r.departmentId) || {
        departmentId: r.departmentId,
        departmentName: r.departmentName,
        count: 0,
        qtyByUnit: {},
        totalCogsRial: 0,
        missingCogsCount: 0,
      };
      g.count += 1;
      const unit = r.unit || 'عدد';
      const qty = Number(r.approvedQty ?? r.recordedQty) || 0;
      g.qtyByUnit[unit] = roundSurplusQty((g.qtyByUnit[unit] || 0) + qty, 3);
      const cogs = computeRecordCogsRial(r);
      g.totalCogsRial += cogs.amountRial;
      if (cogs.missingCogs) g.missingCogsCount += 1;
      map.set(r.departmentId, g);
    }
    return Array.from(map.values()).sort((a, b) => b.totalCogsRial - a.totalCogsRial || b.count - a.count);
  }, [filteredHistoryRecords, surplusProductLookup]);

  const historyApprovedCogsTotals = useMemo(() => {
    let totalCogsRial = 0;
    let approvedCount = 0;
    let missingCogsCount = 0;
    for (const dep of historyDeptSummaries) {
      totalCogsRial += dep.totalCogsRial;
      approvedCount += dep.count;
      missingCogsCount += dep.missingCogsCount;
    }
    return {
      totalCogsRial,
      approvedCount,
      pricedCount: Math.max(0, approvedCount - missingCogsCount),
      missingCogsCount,
      deptCount: historyDeptSummaries.length,
    };
  }, [historyDeptSummaries]);

  const dailyHistoryGroups = useMemo(() => {
    interface DailyHistoryGroup {
      dateKey: string;
      records: EndOfDaySurplusRecord[];
      approvedRecords: EndOfDaySurplusRecord[];
      pendingRecords: EndOfDaySurplusRecord[];
      rejectedRecords: EndOfDaySurplusRecord[];
      departments: string[];
      recordedQtyByUnit: Record<string, number>;
      approvedQtyByUnit: Record<string, number>;
      recordedCogsRial: number;
      approvedWasteCogsRial: number;
      missingCogsCount: number;
      recorders: string[];
      approvers: string[];
    }

    const map = new Map<string, DailyHistoryGroup>();
    for (const r of filteredHistoryRecords) {
      const dateKey = normalizeJalaliDateStr(r.productionDate) || r.productionDate || 'نامشخص';
      let g = map.get(dateKey);
      if (!g) {
        g = {
          dateKey,
          records: [],
          approvedRecords: [],
          pendingRecords: [],
          rejectedRecords: [],
          departments: [],
          recordedQtyByUnit: {},
          approvedQtyByUnit: {},
          recordedCogsRial: 0,
          approvedWasteCogsRial: 0,
          missingCogsCount: 0,
          recorders: [],
          approvers: [],
        };
        map.set(dateKey, g);
      }

      g.records.push(r);
      if (r.departmentName && !g.departments.includes(r.departmentName)) {
        g.departments.push(r.departmentName);
      }
      if (r.recordedBy && !g.recorders.includes(r.recordedBy)) {
        g.recorders.push(r.recordedBy);
      }
      if (r.approvedBy && !g.approvers.includes(r.approvedBy)) {
        g.approvers.push(r.approvedBy);
      }

      const unit = r.unit || 'عدد';
      const recQty = Number(r.recordedQty) || 0;
      const appQty = Number(r.approvedQty ?? r.recordedQty) || 0;

      if (r.status !== 'rejected') {
        g.recordedQtyByUnit[unit] = roundSurplusQty((g.recordedQtyByUnit[unit] || 0) + recQty, 3);
      }

      const cogs = computeRecordCogsRial(r);
      if (cogs.missingCogs && r.status !== 'rejected') {
        g.missingCogsCount += 1;
      }

      if (r.status === 'approved') {
        g.approvedRecords.push(r);
        g.approvedQtyByUnit[unit] = roundSurplusQty((g.approvedQtyByUnit[unit] || 0) + appQty, 3);
        g.approvedWasteCogsRial += cogs.amountRial;
        g.recordedCogsRial += cogs.amountRial;
      } else if (r.status === 'pending_approval') {
        g.pendingRecords.push(r);
        g.recordedCogsRial += cogs.amountRial;
      } else {
        g.rejectedRecords.push(r);
      }
    }

    return Array.from(map.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  }, [filteredHistoryRecords, surplusProductLookup]);

  const toggleHistoryDay = (dateKey: string) => {
    setExpandedHistoryDays((prev) => {
      const next = new Set(prev);
      if (next.has(dateKey)) next.delete(dateKey);
      else next.add(dateKey);
      return next;
    });
  };

  const expandAllHistoryDays = () => {
    setExpandedHistoryDays(new Set(dailyHistoryGroups.map((d) => d.dateKey)));
  };

  const collapseAllHistoryDays = () => {
    setExpandedHistoryDays(new Set());
  };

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

  const kpiSummary = useMemo(() => {
    const todayApproved = approvedRecordsAll.filter(
      (r) => r.approvedDateShamsi === todayJalali
    ).length;

    const unitTotalsPending: Record<string, number> = {};
    for (const r of pendingRecordsAll) {
      const u = r.unit || 'عدد';
      unitTotalsPending[u] = roundSurplusQty(
        (unitTotalsPending[u] || 0) + (Number(r.recordedQty) || 0),
        3
      );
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

  // ==================== APPROVAL HANDLERS ====================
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
      toast.error(res.error || 'خطا در تأیید مازاد پایان روز.');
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
      `مازاد «${rec.productName}» (${toPersianDigits(formatWithCommas(finalQty))} ${rec.unit}) تأیید و در گزارش تولید روزانه (${rec.departmentName}) درج شد.`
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
        `${toPersianDigits(approvedCount)} ردیف مازاد تأیید و در گزارش تولید روزانه ثبت شد.${
          skippedCount > 0 ? ` (${toPersianDigits(skippedCount)} مورد رد شد)` : ''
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
    toast.info(`ردیف «${rec.productName}» رد شد.`);
  };

  // ==================== REPORTS: 80mm THERMAL PRINT, A4 PRINT & EXCEL ====================
  // NOTE: Per user requirement, printed reports show ONLY aggregated totals per product
  // and NEVER include pack breakdown details.
  const buildAggregatedReportGroups = (records: EndOfDaySurplusRecord[]) => {
    const deptMap = new Map<
      string,
      {
        departmentName: string;
        products: Map<
          string,
          { productName: string; unit: string; qty: number; statusLabel: string }
        >;
        qtyByUnit: Record<string, number>;
      }
    >();
    const grandByUnit: Record<string, number> = {};

    for (const r of records) {
      if (r.status === 'rejected') continue;
      const qty = roundSurplusQty(
        Number(r.status === 'approved' ? r.approvedQty ?? r.recordedQty : r.recordedQty) || 0,
        3
      );
      if (qty <= 0) continue;
      const unit = String(r.unit || 'عدد').trim() || 'عدد';
      const dKey = r.departmentId || 'unassigned';
      const dName = r.departmentName || 'دپارتمان تعیین‌نشده';
      const dept = deptMap.get(dKey) || {
        departmentName: dName,
        products: new Map(),
        qtyByUnit: {},
      };
      const pKey = `${r.productId}::${unit}`;
      const existing = dept.products.get(pKey);
      if (existing) {
        existing.qty = roundSurplusQty(existing.qty + qty, 3);
      } else {
        dept.products.set(pKey, {
          productName: r.productName,
          unit,
          qty,
          statusLabel: r.status === 'approved' ? 'تأییدشده' : 'در انتظار',
        });
      }
      dept.qtyByUnit[unit] = roundSurplusQty((dept.qtyByUnit[unit] || 0) + qty, 3);
      grandByUnit[unit] = roundSurplusQty((grandByUnit[unit] || 0) + qty, 3);
      deptMap.set(dKey, dept);
    }

    return {
      groups: Array.from(deptMap.values()).map((g) => ({
        departmentName: g.departmentName,
        products: Array.from(g.products.values()).sort((a, b) =>
          a.productName.localeCompare(b.productName, 'fa')
        ),
        qtyByUnit: g.qtyByUnit,
      })),
      grandByUnit,
    };
  };

  const handlePrintThermalReport = (records: EndOfDaySurplusRecord[], reportDateLabel: string) => {
    const { groups, grandByUnit } = buildAggregatedReportGroups(records);
    if (groups.length === 0) {
      toast.warning('موردی برای چاپ در این فهرست وجود ندارد.');
      return;
    }

    const orgTitle = activeBranchName ? `گاتان — ${activeBranchName}` : 'مجموعه گاتان';
    const nowTs = getNowJalaliTimestampStr();

    const sectionsHtml = groups
      .map((g) => {
        const rowsHtml = g.products
          .map(
            (p, idx) => `
            <tr>
              <td style="text-align:center; width:16px; font-weight:800;">${toPersianDigits(idx + 1)}</td>
              <td style="font-weight:800; font-size:10px;">${escapeHtml(p.productName)}</td>
              <td style="text-align:center; font-weight:900; font-size:10.5px; white-space:nowrap;">
                ${toPersianDigits(formatWithCommas(p.qty))} ${escapeHtml(p.unit)}
              </td>
            </tr>`
          )
          .join('');
        const deptSumStr = Object.entries(g.qtyByUnit)
          .map(([u, q]) => `${toPersianDigits(formatWithCommas(q))} ${escapeHtml(u)}`)
          .join(' · ');
        return `
          <div class="t-avoid-break" style="margin-top:6px;">
            <div class="t-bar" style="font-size:10.5px; display:flex; justify-content:space-between; padding:3px 6px;">
              <span>${escapeHtml(g.departmentName)}</span>
              <span>${toPersianDigits(g.products.length)} قلم</span>
            </div>
            <table class="t-table" style="margin:3px 0 2px 0;">
              <thead>
                <tr>
                  <th style="text-align:center; width:16px;">#</th>
                  <th>نام محصول</th>
                  <th style="text-align:center;">جمع مازاد</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
            <div style="font-size:9px; font-weight:800; text-align:left; margin-top:1px;">
              جمع دپارتمان: ${deptSumStr}
            </div>
          </div>
        `;
      })
      .join('');

    const grandStr = Object.entries(grandByUnit)
      .map(([u, q]) => `${toPersianDigits(formatWithCommas(q))} ${escapeHtml(u)}`)
      .join(' · ');

    const html = `
      <div class="t-center">
        <div style="font-size:13px; font-weight:900;">گاتان · GATTAN</div>
        <div style="font-size:9.5px; font-weight:700;">${escapeHtml(orgTitle)}</div>
      </div>
      <div class="t-bar" style="font-size:11px; margin-top:4px;">گزارش مازاد پایان روز و ضایعات برگشتی</div>
      <div class="t-box" style="margin-top:4px; font-size:9.5px;">
        <div class="t-kv"><span>تاریخ تولید:</span><strong>${escapeHtml(toPersianDigits(reportDateLabel))}</strong></div>
        <div class="t-kv"><span>جمع کل:</span><strong>${grandStr}</strong></div>
        <div class="t-kv"><span>تهیه‌کننده:</span><strong>${escapeHtml(defaultUserName)}</strong></div>
      </div>
      ${sectionsHtml}
      <div class="t-divider-double" style="margin-top:7px;"></div>
      <div class="t-kv" style="font-size:8.8px; margin-top:4px;">
        <span>ثبت‌کننده: ..............</span>
        <span>سرپرست: ..............</span>
      </div>
      <div class="t-center" style="font-size:8px; margin-top:5px;">چاپ: ${toPersianDigits(nowTs)}</div>
    `;

    printThermalReceipt(`فیش مازاد پایان روز — ${toPersianDigits(reportDateLabel)}`, html, 80);
  };

  const handlePrintA4Report = (records: EndOfDaySurplusRecord[], reportDateLabel: string) => {
    const { groups, grandByUnit } = buildAggregatedReportGroups(records);
    if (groups.length === 0) {
      toast.warning('موردی برای چاپ در این فهرست وجود ندارد.');
      return;
    }

    const orgTitle = activeBranchName ? `مجموعه گاتان — ${activeBranchName}` : 'مجموعه گاتان';
    const grandStr = Object.entries(grandByUnit)
      .map(([u, q]) => `${toPersianDigits(formatWithCommas(q))} ${escapeHtml(u)}`)
      .join(' · ');

    const sectionsHtml = groups
      .map((g) => {
        const rowsHtml = g.products
          .map(
            (p, idx) => `
            <tr>
              <td style="text-align:center; width:36px; font-weight:700;">${toPersianDigits(idx + 1)}</td>
              <td style="font-weight:800;">${escapeHtml(p.productName)}</td>
              <td style="text-align:center; font-weight:900;">${toPersianDigits(formatWithCommas(p.qty))} ${escapeHtml(p.unit)}</td>
              <td style="text-align:center; width:90px;">${escapeHtml(p.statusLabel)}</td>
            </tr>`
          )
          .join('');
        const deptSumStr = Object.entries(g.qtyByUnit)
          .map(([u, q]) => `${toPersianDigits(formatWithCommas(q))} ${escapeHtml(u)}`)
          .join(' · ');
        return `
          <div style="margin-bottom:14px; page-break-inside:avoid; border:1px solid #cbd5e1; border-radius:8px; overflow:hidden;">
            <div style="background:#0f172a; color:#fff; padding:6px 10px; display:flex; justify-content:space-between; font-size:11px; font-weight:800;">
              <span>دپارتمان: ${escapeHtml(g.departmentName)}</span>
              <span>جمع: ${deptSumStr}</span>
            </div>
            <table style="margin-bottom:0;">
              <thead>
                <tr>
                  <th style="text-align:center; width:36px;">ردیف</th>
                  <th>نام محصول</th>
                  <th style="text-align:center; width:130px;">جمع کل مازاد</th>
                  <th style="text-align:center; width:90px;">وضعیت</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        `;
      })
      .join('');

    const html = `
      <div style="margin-bottom:12px; padding:10px 12px; border:1.5px solid #0f172a; border-radius:8px; background:#f8fafc;">
        <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px dashed #cbd5e1; padding-bottom:6px; margin-bottom:6px;">
          <div style="font-size:13px; font-weight:900;">${escapeHtml(orgTitle)}</div>
          <div style="font-size:11px; font-weight:800;">گزارش مازاد پایان روز و ضایعات برگشتی</div>
        </div>
        <div style="display:flex; justify-content:space-between; font-size:10.5px;">
          <span>تاریخ تولید: <strong>${escapeHtml(toPersianDigits(reportDateLabel))}</strong></span>
          <span>جمع کل: <strong>${grandStr}</strong></span>
        </div>
      </div>
      ${sectionsHtml}
    `;

    printElement(`گزارش مازاد پایان روز — ${toPersianDigits(reportDateLabel)}`, html);
  };

  const handleExportHistoryExcel = () => {
    const rows = filteredHistoryRecords.map((r, idx) => ({
      'ردیف': idx + 1,
      'تاریخ تولید (روز قبل)': r.productionDate,
      'تاریخ ثبت': r.recordedDate,
      'محصول': r.productName,
      'کد محصول': r.productCode || '',
      'دپارتمان تولید': r.departmentName,
      'نوع بارکد': getBarcodeTypeMeta(r.barcodeType).label,
      'بارکد اسکن‌شده': r.rawBarcode || '',
      'مقدار ثبت پرسنل': r.recordedQty,
      'مقدار تأیید سرپرست': r.approvedQty ?? '',
      'واحد': r.unit,
      'وضعیت': getStatusMeta(r.status).label,
      'ثبت‌کننده': r.recordedBy,
      'تأییدکننده': r.approvedBy || '',
      'تاریخ تأیید': r.approvedDateShamsi || '',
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
            label: 'تأییدشده در دوره (مازاد برگشتی)',
            value: toPersianDigits(kpiSummary.approvedCount),
            sublabel: kpiSummary.approvedUnitSummary,
            tone: 'default',
          },
          {
            label: 'تأییدشده امروز',
            value: toPersianDigits(kpiSummary.todayApproved),
            sublabel: activePeriodName
              ? `دوره: ${activePeriodName}`
              : `امروز: ${toPersianDigits(todayJalali)}`,
            tone: 'success',
          },
        ]}
      />

      {/* Sub-view Switcher */}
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
            <span>تأیید و ثبت مازاد تولید</span>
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
            <span>سوابق و گزارش مازاد</span>
          </button>
        </div>

        {onNavigateToDailyOrders && (
          <ErpButton
            variant="secondary"
            size="sm"
            onClick={onNavigateToDailyOrders}
            icon={<ArrowRight className="w-4 h-4" />}
          >
            مشاهده گزارش سفارش روزانه دپارتمان‌ها
          </ErpButton>
        )}
      </div>

      {/* =================================================================== */}
      {/* SUB-VIEW 1: START-OF-DAY SURPLUS ENTRY                              */}
      {/* =================================================================== */}
      {subView === 'entry' && (
        <div className="space-y-4">
          {/* Context Header */}
          <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
            <div className="md:col-span-6 space-y-1.5">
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
                    دیروز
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

            <div className="md:col-span-6 space-y-1.5">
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
          </div>

          {/* Recorded Items List for Selected Date */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-rose-500" />
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  فهرست مازاد ثبت‌شده برای تاریخ {toPersianDigits(normalizedEntryDate)}
                </h3>
                <span className="px-2 py-0.5 rounded-lg text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 tabular-nums">
                  {toPersianDigits(entryDateRecords.length)} قلم
                </span>
              </div>

              {entryDateRecords.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <ErpButton
                    variant="primary"
                    size="sm"
                    onClick={() => openFastEntryModal('eod_surplus')}
                    icon={<Plus className="w-3.5 h-3.5" />}
                  >
                    افزودن ثبت مازاد پایان روز
                  </ErpButton>
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    onClick={() => openFastEntryModal('accidental_production_waste')}
                    icon={<AlertTriangle className="w-3.5 h-3.5 text-amber-600" />}
                  >
                    ثبت ضایعات اتفاقی حین تولید
                  </ErpButton>
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    onClick={() => handlePrintThermalReport(entryDateRecords, normalizedEntryDate)}
                    icon={<Receipt className="w-3.5 h-3.5" />}
                  >
                    چاپ فیش (۸۰mm)
                  </ErpButton>
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    onClick={() => handlePrintA4Report(entryDateRecords, normalizedEntryDate)}
                    icon={<Printer className="w-3.5 h-3.5" />}
                  >
                    چاپ A4
                  </ErpButton>
                </div>
              )}
            </div>

            {entryDateRecords.length === 0 ? (
              <div className="p-10 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-800 text-center space-y-3">
                <ScanBarcode className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto" />
                <div className="text-sm font-black text-slate-800 dark:text-slate-100">
                  برای تاریخ {toPersianDigits(normalizedEntryDate)} هنوز مازاد یا ضایعاتی ثبت نشده است
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                  دکمه «افزودن ثبت مازاد پایان روز» یا «ثبت ضایعات اتفاقی حین تولید» را بزنید تا با بارکدخوان پیوسته یا انتخاب دستی ثبت کنید.
                </p>
                <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
                  <ErpButton
                    variant="primary"
                    size="md"
                    onClick={() => openFastEntryModal('eod_surplus')}
                    icon={<Plus className="w-4 h-4" />}
                  >
                    افزودن ثبت مازاد پایان روز
                  </ErpButton>
                  <ErpButton
                    variant="secondary"
                    size="md"
                    onClick={() => openFastEntryModal('accidental_production_waste')}
                    icon={<AlertTriangle className="w-4 h-4 text-amber-600" />}
                  >
                    ثبت ضایعات اتفاقی حین تولید
                  </ErpButton>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                {entryDateRecords.map((rec) => {
                  const isPending = rec.status === 'pending_approval';
                  const canEditOrDelete = isPending || canManageApproved;
                  const delta = getSingleTapDeltaForUnit(rec.unit);
                  const statusMeta = getStatusMeta(rec.status);
                  const bcMeta = getBarcodeTypeMeta(rec.barcodeType);
                  const hasBreakdown =
                    Array.isArray(rec.packBreakdown) && rec.packBreakdown.length > 0;
                  const displayQty =
                    rec.status === 'approved' ? rec.approvedQty ?? rec.recordedQty : rec.recordedQty;

                  return (
                    <div
                      key={rec.id}
                      className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-black text-slate-900 dark:text-white">
                            {rec.productName}
                          </span>
                          <span className="px-2 py-0.5 rounded-md text-[10.5px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            {rec.departmentName}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${bcMeta.badgeClass}`}
                          >
                            {bcMeta.label}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black ${statusMeta.badgeClass}`}
                          >
                            {rec.status === 'approved' && <Lock className="w-3 h-3" />}
                            {statusMeta.label}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                          <span>
                            ثبت: <strong className="text-slate-700 dark:text-slate-300">{rec.recordedBy}</strong> (
                            {formatIsoTimeFa(rec.recordedAt)})
                          </span>
                          {rec.approvedBy && (
                            <span>
                              تأیید/بررسی: <strong className="text-slate-700 dark:text-slate-300">{rec.approvedBy}</strong>
                            </span>
                          )}
                          {rec.notes && <span>یادداشت: {rec.notes}</span>}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 shrink-0">
                        {hasBreakdown && (
                          <button
                            type="button"
                            onClick={() => setViewingBreakdownRecord(rec)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30 text-[11px] font-black hover:bg-sky-100 transition-colors cursor-pointer"
                          >
                            <Boxes className="w-3.5 h-3.5" />
                            <span>مشاهده تفکیک</span>
                          </button>
                        )}

                        {isPending ? (
                          <div className="flex items-center gap-1 bg-slate-50 dark:bg-slate-800/70 px-1.5 py-1 rounded-xl border border-slate-200 dark:border-slate-700">
                            <button
                              type="button"
                              onClick={() => handleQuickAdjustPendingRow(rec, -delta)}
                              className="w-7 h-7 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-rose-50 text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="px-2.5 text-sm font-black text-slate-900 dark:text-white tabular-nums">
                              {toPersianDigits(formatWithCommas(rec.recordedQty))} {rec.unit}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleQuickAdjustPendingRow(rec, delta)}
                              className="w-7 h-7 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-emerald-50 text-slate-700 dark:text-slate-200 flex items-center justify-center cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 text-sm font-black text-emerald-800 dark:text-emerald-200 tabular-nums">
                            {toPersianDigits(formatWithCommas(displayQty))} {rec.unit}
                          </div>
                        )}

                        <div className="flex items-center gap-1">
                          {!isPending && canManageApproved && (
                            <button
                              type="button"
                              onClick={() => setRevertingRecord(rec)}
                              title="برگشت از تأیید / بازگردانی به حالت در انتظار"
                              className="p-2 rounded-lg text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                            >
                              <RotateCcw className="w-4 h-4" />
                            </button>
                          )}
                          {canEditOrDelete && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditRecordModal(rec)}
                                title="ویرایش شمارش و تفکیک بسته‌ها"
                                className="p-2 rounded-lg text-slate-500 hover:text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeletingRecord(rec)}
                                title="حذف شمارش"
                                className="p-2 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* SUB-VIEW 2: SUPERVISOR APPROVAL                                     */}
      {/* =================================================================== */}
      {subView === 'approval' && (
        <div className="space-y-4">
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
                <SearchableSelect
                  value={approvalDeptFilter}
                  onChange={setApprovalDeptFilter}
                  options={[
                    { value: 'all', label: 'همه دپارتمان‌ها' },
                    ...departmentFilterOptions.map((d) => ({
                      value: d.id,
                      label: d.name,
                    })),
                  ]}
                  placeholder="همه دپارتمان‌ها"
                  searchPlaceholder="جستجوی دپارتمان..."
                />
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
                    سرپرست: <strong className="text-slate-800 dark:text-slate-200">{defaultUserName}</strong>
                  </span>
                  <button
                    type="button"
                    disabled={selectedCount === 0}
                    onClick={handleApproveSelectedBulk}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:pointer-events-none text-white text-xs font-black shadow-sm transition-colors cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>تأیید گروهی ({toPersianDigits(selectedCount)}) و ثبت در گزارش تولید</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {filteredPendingRecords.length === 0 ? (
            <div className="p-10 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-800 text-center space-y-2">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
              <div className="text-sm font-black text-slate-800 dark:text-slate-100">
                هیچ رکورد مازادی در انتظار تأیید نیست
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredPendingRecords.map((rec) => {
                const draft = getApprovalDraft(rec);
                const draftNum = roundSurplusQty(
                  Number(toEnglishDigits(draft.qty).replace(/,/g, '')) || 0,
                  3
                );
                const isModified = roundSurplusQty(Math.abs(draftNum - rec.recordedQty), 3) > 0;
                const isChecked = Boolean(selectedPendingIds[rec.id]);
                const bcMeta = getBarcodeTypeMeta(rec.barcodeType);
                const hasBreakdown =
                  Array.isArray(rec.packBreakdown) && rec.packBreakdown.length > 0;

                return (
                  <div
                    key={rec.id}
                    className={`p-4 rounded-2xl border transition-all space-y-3.5 ${
                      isChecked
                        ? 'border-emerald-400 dark:border-emerald-500/60 bg-emerald-50/30 dark:bg-emerald-950/15'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                    }`}
                  >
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
                              className={`px-2 py-0.5 rounded-lg text-[10.5px] font-bold ${bcMeta.badgeClass}`}
                            >
                              {bcMeta.label}
                            </span>
                            {hasBreakdown && (
                              <button
                                type="button"
                                onClick={() => setViewingBreakdownRecord(rec)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30 text-[10.5px] font-black cursor-pointer"
                              >
                                <Boxes className="w-3 h-3" />
                                <span>مشاهده تفکیک</span>
                              </button>
                            )}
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
                          </div>
                          {rec.notes && (
                            <div className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1 rounded-lg">
                              یادداشت پرسنل: {rec.notes}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-right">
                          <div className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
                            مقدار ثبت‌شده پرسنل
                          </div>
                          <div className="text-sm font-black text-amber-900 dark:text-amber-200 tabular-nums">
                            {toPersianDigits(formatWithCommas(rec.recordedQty))} {rec.unit}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => openEditRecordModal(rec)}
                          title="ویرایش"
                          className="p-2 rounded-lg text-slate-500 hover:text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingRecord(rec)}
                          title="حذف"
                          className="p-2 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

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
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-center text-sm font-black tabular-nums outline-none focus:border-emerald-500"
                        />
                      </div>

                      <div className="sm:col-span-5">
                        <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                          توضیح سرپرست (اختیاری)
                        </label>
                        <input
                          type="text"
                          value={draft.note}
                          onChange={(e) => setApprovalDraftField(rec, 'note', e.target.value)}
                          placeholder="توضیحات بررسی سرپرست..."
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs outline-none focus:border-emerald-500"
                        />
                      </div>

                      <div className="sm:col-span-4 flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => handleApproveSingle(rec)}
                          className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black shadow-xs transition-colors cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>تأیید و ثبت در گزارش تولید</span>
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

                    {rejectingId === rec.id && (
                      <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <input
                          type="text"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="علت رد کردن این ردیف..."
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
      {/* SUB-VIEW 3: HISTORY & AUDIT REPORT                                  */}
      {/* =================================================================== */}
      {subView === 'history' && (
        <div className="space-y-4">
          <div className="p-3.5 sm:p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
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
                  <option value="approved">تأیید و ثبت در گزارش تولید</option>
                  <option value="pending_approval">در انتظار تأیید</option>
                  <option value="rejected">ردشده</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  دپارتمان
                </label>
                <SearchableSelect
                  value={historyDeptFilter}
                  onChange={setHistoryDeptFilter}
                  options={[
                    { value: 'all', label: 'همه دپارتمان‌ها' },
                    ...departmentFilterOptions.map((d) => ({
                      value: d.id,
                      label: d.name,
                    })),
                  ]}
                  placeholder="همه دپارتمان‌ها"
                  searchPlaceholder="جستجوی دپارتمان..."
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                  جستجو
                </label>
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="محصول، کاربر..."
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>
                  نمایش <strong>{toPersianDigits(dailyHistoryGroups.length)}</strong> روز (
                  <strong>{toPersianDigits(filteredHistoryRecords.length)}</strong> رکورد)
                </span>
                {canManageApproved && (
                  <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold">
                    مجوز برگشت از تأیید / ویرایش / حذف فعال است
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
                  <button
                    type="button"
                    onClick={() => setHistoryViewMode('daily_tree')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors cursor-pointer flex items-center gap-1 ${
                      historyViewMode === 'daily_tree'
                        ? 'bg-rose-600 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <FolderTree className="w-3.5 h-3.5" />
                    <span>نمای درختی روزانه</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistoryViewMode('flat_table')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors cursor-pointer ${
                      historyViewMode === 'flat_table'
                        ? 'bg-rose-600 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    جدول کامل
                  </button>
                </div>
                {historyViewMode === 'daily_tree' && dailyHistoryGroups.length > 0 && (
                  <>
                    <ErpButton variant="secondary" size="sm" onClick={expandAllHistoryDays}>
                      باز کردن همه روزها
                    </ErpButton>
                    <ErpButton variant="secondary" size="sm" onClick={collapseAllHistoryDays}>
                      بستن همه
                    </ErpButton>
                  </>
                )}
                <ErpButton
                  variant="primary"
                  size="sm"
                  onClick={handleRecalculateUnpostedCosts}
                  icon={<RefreshCw className="w-3.5 h-3.5" />}
                >
                  محاسبه مجدد
                </ErpButton>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    handlePrintThermalReport(
                      filteredHistoryRecords,
                      historyDateFilter || activePeriodName || 'کل دوره'
                    )
                  }
                  icon={<Receipt className="w-3.5 h-3.5" />}
                >
                  چاپ فیش (۸۰mm)
                </ErpButton>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    handlePrintA4Report(
                      filteredHistoryRecords,
                      historyDateFilter || activePeriodName || 'کل دوره'
                    )
                  }
                  icon={<Printer className="w-3.5 h-3.5" />}
                >
                  چاپ A4
                </ErpButton>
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

          {/* Grand Total Returned Surplus Value Card (Based on Product COGS) */}
          <div className="p-4 rounded-2xl border border-rose-200/80 dark:border-rose-500/30 bg-gradient-to-l from-rose-50/90 via-white to-white dark:from-rose-950/35 dark:via-slate-950/70 dark:to-slate-950/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-500/20 border border-rose-200 dark:border-rose-500/30 flex items-center justify-center shrink-0">
                <Coins className="w-5 h-5 text-rose-600 dark:text-rose-400" />
              </div>
              <div className="space-y-1">
                <div className="text-xs font-black text-slate-900 dark:text-white">
                  جمع کل مبلغ محصولات مازاد برگشتی (بر اساس قیمت تمام‌شده)
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                  <span>
                    اقلام تأییدشده:{' '}
                    <strong className="text-slate-800 dark:text-slate-200 tabular-nums">
                      {toPersianDigits(historyApprovedCogsTotals.approvedCount)}
                    </strong>{' '}
                    قلم در{' '}
                    <strong className="text-slate-800 dark:text-slate-200 tabular-nums">
                      {toPersianDigits(historyApprovedCogsTotals.deptCount)}
                    </strong>{' '}
                    دپارتمان
                  </span>
                  {historyApprovedCogsTotals.missingCogsCount > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-300 font-bold">
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      {toPersianDigits(historyApprovedCogsTotals.missingCogsCount)} قلم بدون بهای تمام‌شده ثبت‌شده
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-baseline gap-1.5 sm:text-left min-w-0">
              <span dir="ltr" className="text-base sm:text-lg font-black text-rose-700 dark:text-rose-300 tabular-nums font-mono break-words">
                {toPersianDigits(formatWithCommas(historyApprovedCogsTotals.totalCogsRial))}
              </span>
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400 shrink-0">ریال</span>
            </div>
          </div>

          {historyDeptSummaries.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {historyDeptSummaries.map((dep) => (
                <div
                  key={dep.departmentId}
                  className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex flex-col justify-between gap-2"
                >
                  <div className="space-y-1.5">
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
                  <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2">
                    <span className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                      مبلغ تمام‌شده مازاد:
                    </span>
                    <div className="text-left">
                      <span className="text-xs font-black text-emerald-700 dark:text-emerald-300 font-mono tabular-nums">
                        {toPersianDigits(formatWithCommas(dep.totalCogsRial))}
                      </span>{' '}
                      <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">ریال</span>
                    </div>
                  </div>
                  {dep.missingCogsCount > 0 && (
                    <div className="text-[10px] font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      <span>{toPersianDigits(dep.missingCogsCount)} قلم بدون قیمت تمام‌شده</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Daily Expandable Tree View (1 Row Per Day -> Expandable Surplus & Returns/Waste Tree) */}
          {historyViewMode === 'daily_tree' ? (
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="py-3 px-3 text-right">تاریخ روز و دپارتمان‌ها</th>
                      <th className="py-3 px-3 text-center">اقلام روز</th>
                      <th className="py-3 px-3 text-center">سرجمع مقدار مازاد ثبت‌شده</th>
                      <th className="py-3 px-3 text-center">سرجمع مقدار برگشتی / ضایعات تأییدشده</th>
                      <th className="py-3 px-3 text-center">مبلغ برگشتی / ضایعات روز (ریال)</th>
                      <th className="py-3 px-3 text-center">ارزش کل مازاد روز (ریال)</th>
                      <th className="py-3 px-3 text-right">کاربران</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {dailyHistoryGroups.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-slate-400 font-bold">
                          رکوردی مطابق با فیلترهای انتخاب‌شده یافت نشد.
                        </td>
                      </tr>
                    ) : (
                      dailyHistoryGroups.map((day) => {
                        const isExpanded =
                          Boolean(historySearch.trim()) || expandedHistoryDays.has(day.dateKey);
                        const renderTreeItemRow = (rec: EndOfDaySurplusRecord) => {
                          const statusMeta = getStatusMeta(rec.status);
                          const bcMeta = getBarcodeTypeMeta(rec.barcodeType);
                          const cogs = computeRecordCogsRial(rec);
                          const isPending = rec.status === 'pending_approval';
                          const canEditOrDelete = isPending || canManageApproved;
                          const hasBreakdown =
                            Array.isArray(rec.packBreakdown) && rec.packBreakdown.length > 0;
                          return (
                            <div
                              key={rec.id}
                              className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-900/70"
                            >
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span className="font-black text-slate-900 dark:text-white">
                                  {rec.productName}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                                  {rec.departmentName}
                                </span>
                                <span className="text-[10px] text-slate-400">{bcMeta.label}</span>
                                {hasBreakdown && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setViewingBreakdownRecord(rec);
                                    }}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30 text-[10px] font-black cursor-pointer"
                                  >
                                    <Boxes className="w-3 h-3" />
                                    <span>تفکیک بسته‌ها</span>
                                  </button>
                                )}
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-black ${statusMeta.badgeClass}`}
                                >
                                  {rec.status === 'approved' && <Lock className="w-2.5 h-2.5" />}
                                  {statusMeta.label}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-3">
                                <div className="text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                                  ثبت:{' '}
                                  <strong>
                                    {toPersianDigits(formatWithCommas(rec.recordedQty))} {rec.unit}
                                  </strong>
                                  {rec.status === 'approved' && (
                                    <span className="mr-2 text-rose-700 dark:text-rose-300 font-black">
                                      نهایی:{' '}
                                      {toPersianDigits(
                                        formatWithCommas(rec.approvedQty ?? rec.recordedQty)
                                      )}{' '}
                                      {rec.unit}
                                    </span>
                                  )}
                                </div>
                                <div className="font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-300 text-[11px]">
                                  {cogs.amountRial > 0
                                    ? `${toPersianDigits(formatWithCommas(cogs.amountRial))} ریال`
                                    : 'بدون بهای تمام‌شده'}
                                </div>
                                <div className="flex items-center gap-1">
                                  {!isPending && canManageApproved && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setRevertingRecord(rec);
                                      }}
                                      title="برگشت از تأیید"
                                      className="p-1 rounded-lg text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                                    >
                                      <RotateCcw className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {canEditOrDelete && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openEditRecordModal(rec);
                                        }}
                                        title="ویرایش"
                                        className="p-1 rounded-lg text-slate-500 hover:text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                                      >
                                        <Edit3 className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setDeletingRecord(rec);
                                        }}
                                        title="حذف"
                                        className="p-1 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        };

                        return (
                          <React.Fragment key={day.dateKey}>
                            <tr
                              onClick={() => toggleHistoryDay(day.dateKey)}
                              className="cursor-pointer hover:bg-slate-50/90 dark:hover:bg-slate-800/50 transition-colors"
                            >
                              <td className="py-3 px-3">
                                <div className="flex items-center gap-2">
                                  {isExpanded ? (
                                    <ChevronDown className="w-4 h-4 text-rose-600 shrink-0" />
                                  ) : (
                                    <ChevronLeft className="w-4 h-4 text-slate-400 shrink-0" />
                                  )}
                                  <div>
                                    <div className="font-black text-slate-900 dark:text-white font-mono tabular-nums flex items-center gap-2">
                                      <span>{toPersianDigits(day.dateKey)}</span>
                                      <span className="text-[10px] font-sans font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                        {toPersianDigits(day.departments.length)} دپارتمان
                                      </span>
                                    </div>
                                    <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate max-w-[260px]">
                                      {day.departments.join('، ')}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-3 px-3 text-center whitespace-nowrap">
                                <div className="flex flex-wrap items-center justify-center gap-1">
                                  {day.approvedRecords.length > 0 && (
                                    <span className="px-1.5 py-0.5 rounded-md text-[10px] font-black bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
                                      {toPersianDigits(day.approvedRecords.length)} برگشتی/ضایعات
                                    </span>
                                  )}
                                  {day.pendingRecords.length > 0 && (
                                    <span className="px-1.5 py-0.5 rounded-md text-[10px] font-black bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
                                      {toPersianDigits(day.pendingRecords.length)} مازاد در انتظار
                                    </span>
                                  )}
                                  {day.rejectedRecords.length > 0 && (
                                    <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-500">
                                      {toPersianDigits(day.rejectedRecords.length)} ردشده
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="py-3 px-3 text-center">
                                <div className="flex flex-wrap justify-center gap-1">
                                  {(Object.entries(day.recordedQtyByUnit) as [string, number][]).map(
                                    ([u, q]) => (
                                      <span
                                        key={u}
                                        className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200 tabular-nums"
                                      >
                                        {toPersianDigits(formatWithCommas(q))} {u}
                                      </span>
                                    )
                                  )}
                                </div>
                              </td>
                              <td className="py-3 px-3 text-center">
                                {Object.keys(day.approvedQtyByUnit).length > 0 ? (
                                  <div className="flex flex-wrap justify-center gap-1">
                                    {(
                                      Object.entries(day.approvedQtyByUnit) as [string, number][]
                                    ).map(([u, q]) => (
                                      <span
                                        key={u}
                                        className="px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-[11px] font-black text-rose-700 dark:text-rose-300 tabular-nums"
                                      >
                                        {toPersianDigits(formatWithCommas(q))} {u}
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                              <td className="py-3 px-3 text-center whitespace-nowrap">
                                <div className="font-mono font-black text-rose-700 dark:text-rose-300 tabular-nums">
                                  {toPersianDigits(formatWithCommas(day.approvedWasteCogsRial))}
                                </div>
                                {day.missingCogsCount > 0 && (
                                  <div className="text-[10px] text-amber-600 dark:text-amber-400">
                                    {toPersianDigits(day.missingCogsCount)} قلم بدون قیمت
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-3 text-center whitespace-nowrap font-mono font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                                {toPersianDigits(formatWithCommas(day.recordedCogsRial))}
                              </td>
                              <td className="py-3 px-3 text-[11px] text-slate-600 dark:text-slate-300">
                                <div className="truncate max-w-[160px]">
                                  ثبت: <strong>{day.recorders.join('، ') || '—'}</strong>
                                </div>
                                {day.approvers.length > 0 && (
                                  <div className="truncate max-w-[160px] text-emerald-700 dark:text-emerald-400">
                                    تأیید: <strong>{day.approvers.join('، ')}</strong>
                                  </div>
                                )}
                              </td>
                            </tr>

                            {isExpanded && (
                              <tr className="bg-slate-50/70 dark:bg-slate-950/60">
                                <td colSpan={7} className="p-3 pr-8">
                                  <div className="space-y-2.5 border-r-2 border-rose-300 dark:border-rose-700/70 pr-3">
                                    {/* Branch 1: Approved Returned / Waste Items */}
                                    {day.approvedRecords.length > 0 && (
                                      <div className="rounded-xl border border-rose-200/80 dark:border-rose-800/60 overflow-hidden bg-white dark:bg-slate-900">
                                        <div className="px-3 py-2 bg-rose-50/70 dark:bg-rose-950/30 flex flex-wrap items-center justify-between gap-2 border-b border-rose-100 dark:border-rose-900/50">
                                          <div className="flex items-center gap-2 text-xs font-black text-rose-800 dark:text-rose-200">
                                            <span className="px-1.5 py-0.5 rounded bg-rose-600/15 border border-rose-500/30 text-[10px]">
                                              برگشتی / ضایعات تأییدشده
                                            </span>
                                            <span>
                                              ({toPersianDigits(day.approvedRecords.length)} قلم)
                                            </span>
                                          </div>
                                          <span className="text-xs font-mono font-black text-rose-700 dark:text-rose-300 tabular-nums">
                                            جمع روز: {toPersianDigits(formatWithCommas(day.approvedWasteCogsRial))} ریال
                                          </span>
                                        </div>
                                        <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                          {day.approvedRecords.map(renderTreeItemRow)}
                                        </div>
                                      </div>
                                    )}

                                    {/* Branch 2: Pending Surplus Items */}
                                    {day.pendingRecords.length > 0 && (
                                      <div className="rounded-xl border border-amber-200/80 dark:border-amber-800/60 overflow-hidden bg-white dark:bg-slate-900">
                                        <div className="px-3 py-2 bg-amber-50/70 dark:bg-amber-950/30 flex flex-wrap items-center justify-between gap-2 border-b border-amber-100 dark:border-amber-900/50">
                                          <div className="flex items-center gap-2 text-xs font-black text-amber-800 dark:text-amber-200">
                                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[10px]">
                                              مازاد کالاها (در انتظار تأیید سرپرست)
                                            </span>
                                            <span>
                                              ({toPersianDigits(day.pendingRecords.length)} قلم)
                                            </span>
                                          </div>
                                        </div>
                                        <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                          {day.pendingRecords.map(renderTreeItemRow)}
                                        </div>
                                      </div>
                                    )}

                                    {/* Branch 3: Rejected Items */}
                                    {day.rejectedRecords.length > 0 && (
                                      <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
                                        <div className="px-3 py-2 bg-slate-100/80 dark:bg-slate-800/60 flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                                          <span>اقلام ردشده</span>
                                          <span>({toPersianDigits(day.rejectedRecords.length)} قلم)</span>
                                        </div>
                                        <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                          {day.rejectedRecords.map(renderTreeItemRow)}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            /* Full Flat Audit Table */
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="py-3 px-3 text-right">تاریخ تولید</th>
                    <th className="py-3 px-3 text-right">محصول و دپارتمان</th>
                    <th className="py-3 px-3 text-center">جمع ثبت پرسنل</th>
                    <th className="py-3 px-3 text-center">جمع نهایی سرپرست</th>
                    <th className="py-3 px-3 text-right">ثبت‌کننده / تأییدکننده</th>
                    <th className="py-3 px-3 text-center">وضعیت</th>
                    <th className="py-3 px-3 text-center">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredHistoryRecords.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-slate-400 font-bold">
                        رکوردی مطابق با فیلترهای انتخاب‌شده یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    filteredHistoryRecords.map((rec) => {
                      const statusMeta = getStatusMeta(rec.status);
                      const bcMeta = getBarcodeTypeMeta(rec.barcodeType);
                      const isPending = rec.status === 'pending_approval';
                      const canEditOrDelete = isPending || canManageApproved;
                      const hasBreakdown =
                        Array.isArray(rec.packBreakdown) && rec.packBreakdown.length > 0;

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
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-black text-slate-900 dark:text-white">
                                {rec.productName}
                              </span>
                              {hasBreakdown && (
                                <button
                                  type="button"
                                  onClick={() => setViewingBreakdownRecord(rec)}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-500/30 text-[10px] font-black cursor-pointer"
                                >
                                  <Boxes className="w-3 h-3" />
                                  <span>تفکیک بسته‌ها</span>
                                </button>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10.5px] text-slate-500">
                              <span>{rec.departmentName}</span>
                              <span>·</span>
                              <span>{bcMeta.label}</span>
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
                              <span className="font-black text-rose-700 dark:text-rose-300 tabular-nums">
                                {toPersianDigits(
                                  formatWithCommas(rec.approvedQty ?? rec.recordedQty)
                                )}{' '}
                                {rec.unit}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-[11px] text-slate-600 dark:text-slate-300">
                            <div>
                              ثبت: <strong>{rec.recordedBy}</strong>
                            </div>
                            {rec.approvedBy && (
                              <div className="mt-0.5">
                                {rec.status === 'rejected' ? 'رد:' : 'تأیید:'}{' '}
                                <strong>{rec.approvedBy}</strong>
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-center whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-black ${statusMeta.badgeClass}`}
                            >
                              {rec.status === 'approved' && <Lock className="w-3 h-3" />}
                              {statusMeta.label}
                            </span>
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex items-center justify-center gap-1">
                              {!isPending && canManageApproved && (
                                <button
                                  type="button"
                                  onClick={() => setRevertingRecord(rec)}
                                  title="برگشت از تأیید"
                                  className="p-1.5 rounded-lg text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                                >
                                  <RotateCcw className="w-4 h-4" />
                                </button>
                              )}
                              {canEditOrDelete && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => openEditRecordModal(rec)}
                                    title="ویرایش"
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
                                  >
                                    <Edit3 className="w-4 h-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeletingRecord(rec)}
                                    title="حذف"
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </>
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

      {/* =================================================================== */}
      {/* MODAL 1: FAST CONTINUOUS SURPLUS ENTRY («افزودن ثبت مازاد پایان روز») */}
      {/* =================================================================== */}
      <UnifiedModal
        open={fastEntryOpen}
        onClose={() => setFastEntryOpen(false)}
        title={`ثبت سریع مازاد پایان روز — ${toPersianDigits(normalizedEntryDate)}`}
        subtitle="اسکن پیوسته با بارکدخوان بدون نیاز به تأیید هر قلم + ورود دستی و تفکیک بسته‌بندی"
        icon={ScanBarcode}
        maxWidthClass="max-w-4xl"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div className="text-xs font-bold text-slate-600 dark:text-slate-300">
              اقلام آماده ثبت: <strong className="text-rose-600">{toPersianDigits(sessionItems.length)}</strong> محصول
            </div>
            <div className="flex items-center gap-2">
              <ErpButton
                variant="secondary"
                size="sm"
                onClick={() => setFastEntryOpen(false)}
              >
                انصراف
              </ErpButton>
              <ErpButton
                variant="primary"
                size="sm"
                disabled={sessionItems.length === 0}
                onClick={handleCommitSessionItems}
                icon={<Check className="w-4 h-4" />}
              >
                ثبت نهایی اقلام مازاد ({toPersianDigits(sessionItems.length)})
              </ErpButton>
            </div>
          </div>
        }
      >
        <div className="space-y-4 text-right" dir="rtl">
          {/* Hardware Barcode Scanner Box (Auto-add & stay focused!) */}
          <div className="p-3.5 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 border-2 border-emerald-300 dark:border-emerald-700/60 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-black text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                <Zap className="w-4 h-4 text-emerald-600" />
                <span>اسکن پیوسته بارکدخوان (ورود خودکار بدون نیاز به تأیید)</span>
              </label>
              <span className="text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300">
                تکرار اسکن هر کالا به‌صورت خودکار جمع می‌شود
              </span>
            </div>
            <form onSubmit={handleFastBarcodeScanSubmit} className="flex gap-2">
              <input
                ref={fastScanInputRef}
                type="text"
                dir="ltr"
                autoComplete="off"
                value={fastBarcodeInput}
                onChange={(e) => setFastBarcodeInput(e.target.value)}
                placeholder="بارکد را با بارکدخوان اسکن کنید (بلافاصله ثبت و آماده اسکن بعدی می‌شود)..."
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-emerald-400 dark:border-emerald-600 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-sm font-mono font-bold text-left outline-none focus:ring-2 focus:ring-emerald-500/30"
              />
              <ErpButton type="submit" variant="primary" size="md">
                ثبت بارکد
              </ErpButton>
            </form>

            {lastScanFeedback && (
              <div
                className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-2 ${
                  lastScanFeedback.tone === 'success'
                    ? 'bg-emerald-100/80 dark:bg-emerald-900/40 text-emerald-900 dark:text-emerald-200'
                    : lastScanFeedback.tone === 'warning'
                    ? 'bg-amber-100/80 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200'
                    : 'bg-rose-100/80 dark:bg-rose-900/40 text-rose-900 dark:text-rose-200'
                }`}
              >
                {lastScanFeedback.tone === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{lastScanFeedback.message}</span>
              </div>
            )}
          </div>

          {/* Manual Product Entry Bar */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="text-xs font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-slate-500" />
              <span>افزودن دستی محصول (مستقیم یا بر اساس بسته)</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
              <div className="sm:col-span-5">
                <label className="block text-[10.5px] font-bold text-slate-500 mb-1">
                  انتخاب محصول
                </label>
                <SearchableSelect
                  value={manualProductId}
                  onChange={setManualProductId}
                  options={manualProductOptions}
                  placeholder="جستجو و انتخاب محصول..."
                  searchPlaceholder="نام، کد یا PLU محصول..."
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[10.5px] font-bold text-slate-500 mb-1">
                  مقدار کل
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={manualQtyInput}
                  onChange={(e) => setManualQtyInput(e.target.value)}
                  placeholder="تعداد/وزن"
                  className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-black text-center text-slate-900 dark:text-white outline-none"
                />
              </div>
              {(() => {
                const selectedManualProduct = periodProducts.find((p) => p.id === manualProductId);
                const selectedUnit = String(selectedManualProduct?.unit || '').trim();
                const isSelectedWeight = isWeightBasedUnit(selectedUnit);
                return (
                  <div className="sm:col-span-2">
                    <label className="block text-[10.5px] font-bold text-slate-500 mb-1">
                      {isSelectedWeight
                        ? `وزن هر بسته (${selectedUnit})`
                        : 'سایز بسته (اختیاری)'}
                    </label>
                    <input
                      type="number"
                      min={isSelectedWeight ? 0.001 : 1}
                      step="any"
                      value={manualPackSizeInput}
                      onChange={(e) => setManualPackSizeInput(e.target.value)}
                      placeholder={
                        isSelectedWeight
                          ? isKilogramUnit(selectedUnit)
                            ? 'مثلاً ۰.۳ یا ۰.۵'
                            : 'مثلاً ۳۰۰ یا ۵۰۰'
                          : 'مثلاً ۲ یا ۳'
                      }
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-center text-slate-900 dark:text-white outline-none"
                    />
                  </div>
                );
              })()}
              <div className="sm:col-span-1">
                <label className="block text-[10.5px] font-bold text-slate-500 mb-1">
                  تعداد بسته
                </label>
                <input
                  type="number"
                  min={1}
                  step="any"
                  value={manualPackCountInput}
                  onChange={(e) => setManualPackCountInput(e.target.value)}
                  placeholder="۱"
                  className="w-full px-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-center text-slate-900 dark:text-white outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <ErpButton
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleManualAddToSession}
                  icon={<Plus className="w-3.5 h-3.5" />}
                >
                  افزودن
                </ErpButton>
              </div>
            </div>
          </div>

          {/* Session Items List */}
          <div className="space-y-2">
            <div className="text-xs font-black text-slate-800 dark:text-slate-100">
              لیست اقلام مازاد واردشده ({toPersianDigits(sessionItems.length)})
            </div>

            {sessionItems.length === 0 ? (
              <div className="py-8 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-400">
                هنوز کالایی اسکن یا انتخاب نشده است — اولین بارکد را اسکن کنید.
              </div>
            ) : (
              <div className="space-y-2 max-h-[340px] overflow-y-auto pl-1">
                {sessionItems.map((item) => {
                  const isPackOpen = expandedPackItemKey === item.key;
                  const totalSessionPacks = sumPackBreakdownCount(item.packBreakdown);
                  return (
                    <div
                      key={item.key}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2.5"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-white">
                              {item.product.name}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300">
                              {item.departmentName}
                            </span>
                            {item.scanCount > 1 && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-500/15 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                                {toPersianDigits(item.scanCount)} اسکن
                              </span>
                            )}
                            {item.packBreakdown.length > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-500/15 text-[10px] font-bold text-sky-700 dark:text-sky-300">
                                {toPersianDigits(formatWithCommas(totalSessionPacks))} بسته
                                {item.packBreakdown.length > 1
                                  ? ` (${toPersianDigits(item.packBreakdown.length)} ${
                                      isWeightBasedUnit(item.unit) ? 'وزن مختلف' : 'سایز'
                                    })`
                                  : ''}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedPackItemKey(isPackOpen ? null : item.key)
                            }
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-black border cursor-pointer ${
                              isPackOpen || item.packBreakdown.length > 0
                                ? 'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-700'
                                : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            <Boxes className="w-3.5 h-3.5" />
                            <span>تفکیک بسته</span>
                          </button>

                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min={0}
                              step="any"
                              value={item.qty}
                              onChange={(e) =>
                                handleUpdateSessionItemQty(item.key, e.target.value)
                              }
                              className="w-20 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-center text-xs font-black tabular-nums text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                            />
                            <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                              {item.unit}
                            </span>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setSessionItems((prev) =>
                                prev.filter((x) => x.key !== item.key)
                              )
                            }
                            className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                            title="حذف از لیست"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {isPackOpen && (
                        <PackBreakdownEditor
                          breakdown={item.packBreakdown}
                          unit={item.unit}
                          onChange={(next) =>
                            handleUpdateSessionItemPackBreakdown(item.key, next)
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </UnifiedModal>

      {/* =================================================================== */}
      {/* MODAL 2: PACK BREAKDOWN VIEWER (On-Screen Only — Never Printed)     */}
      {/* =================================================================== */}
      <UnifiedModal
        open={Boolean(viewingBreakdownRecord)}
        onClose={() => setViewingBreakdownRecord(null)}
        title={`تفکیک بسته‌بندی مازاد — ${viewingBreakdownRecord?.productName || ''}`}
        subtitle="این تفکیک فقط جهت بررسی درون‌برنامه‌ای است و در گزارش‌های چاپی درج نمی‌شود."
        icon={Boxes}
        maxWidthClass="max-w-md"
        footer={
          <div className="flex justify-end w-full">
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => setViewingBreakdownRecord(null)}
            >
              بستن
            </ErpButton>
          </div>
        }
      >
        {viewingBreakdownRecord && (() => {
          const isWeightRec = isWeightBasedUnit(viewingBreakdownRecord.unit);
          const breakdownList = viewingBreakdownRecord.packBreakdown || [];
          const totalPacks = sumPackBreakdownCount(breakdownList);
          const totalBreakdownQty = sumPackBreakdownQty(breakdownList);
          return (
            <div className="space-y-3 text-right" dir="rtl">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs">
                <span>سرجمع کل مازاد ثبت‌شده:</span>
                <strong className="text-sm font-black text-rose-700 dark:text-rose-300 tabular-nums">
                  {toPersianDigits(
                    formatWithCommas(
                      viewingBreakdownRecord.status === 'approved'
                        ? viewingBreakdownRecord.approvedQty ?? viewingBreakdownRecord.recordedQty
                        : viewingBreakdownRecord.recordedQty
                    )
                  )}{' '}
                  {viewingBreakdownRecord.unit}
                </strong>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="py-2 px-3 text-right">
                        {isWeightRec ? 'وزن هر بسته' : 'نوع بسته‌بندی'}
                      </th>
                      <th className="py-2 px-3 text-center">تعداد بسته</th>
                      <th className="py-2 px-3 text-center">
                        {isWeightRec ? 'وزن کل' : 'جمع عددی'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {breakdownList.map((b) => (
                      <tr key={b.packSize}>
                        <td className="py-2.5 px-3 font-black text-slate-900 dark:text-white">
                          {isWeightRec
                            ? `${toPersianDigits(formatWithCommas(b.packSize))} ${viewingBreakdownRecord.unit}`
                            : formatPackSizeLabel(b.packSize, viewingBreakdownRecord.unit)}
                        </td>
                        <td className="py-2.5 px-3 text-center font-bold tabular-nums">
                          {toPersianDigits(formatWithCommas(b.packCount))} بسته
                        </td>
                        <td className="py-2.5 px-3 text-center font-black text-sky-700 dark:text-sky-300 tabular-nums">
                          {toPersianDigits(
                            formatWithCommas(roundSurplusQty(b.packSize * b.packCount, 3))
                          )}{' '}
                          {viewingBreakdownRecord.unit}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {breakdownList.length > 0 && (
                    <tfoot className="bg-sky-50/70 dark:bg-sky-950/30 border-t border-slate-200 dark:border-slate-700 font-black">
                      <tr>
                        <td className="py-2 px-3 text-slate-700 dark:text-slate-200">
                          جمع کل تفکیک
                        </td>
                        <td className="py-2 px-3 text-center text-sky-800 dark:text-sky-200 tabular-nums">
                          {toPersianDigits(formatWithCommas(totalPacks))} بسته
                        </td>
                        <td className="py-2 px-3 text-center text-sky-700 dark:text-sky-300 tabular-nums">
                          {toPersianDigits(formatWithCommas(totalBreakdownQty))}{' '}
                          {viewingBreakdownRecord.unit}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          );
        })()}
      </UnifiedModal>

      {/* =================================================================== */}
      {/* MODAL 3: EDIT RECORD MODAL (Pre-Approval & Authorized Post-Approval) */}
      {/* =================================================================== */}
      <UnifiedModal
        open={Boolean(editingRecord)}
        onClose={() => setEditingRecord(null)}
        title={`ویرایش شمارش مازاد — ${editingRecord?.productName || ''}`}
        subtitle="ویرایش مقدار، تاریخ، یادداشت و تفکیک بسته‌بندی"
        icon={Edit3}
        maxWidthClass="max-w-xl"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <ErpButton variant="secondary" size="sm" onClick={() => setEditingRecord(null)}>
              انصراف
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              onClick={handleSaveEditModal}
              icon={<Save className="w-3.5 h-3.5" />}
            >
              ذخیره تغییرات
            </ErpButton>
          </div>
        }
      >
        {editingRecord && (
          <div className="space-y-4 text-right" dir="rtl">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  تاریخ تولید
                </label>
                <ShamsiDatePicker value={editDate} onChange={setEditDate} />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  مقدار ثبت پرسنل ({editingRecord.unit})
                </label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={editQty}
                  onChange={(e) => setEditQty(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-black text-center tabular-nums text-slate-900 dark:text-white outline-none focus:border-emerald-500"
                />
              </div>

              {editingRecord.status === 'approved' && (
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-emerald-700 dark:text-emerald-300 mb-1">
                    مقدار نهایی تأییدشده سرپرست ({editingRecord.unit})
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={editApprovedQty}
                    onChange={(e) => setEditApprovedQty(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-emerald-300 dark:border-emerald-700 bg-emerald-50/40 dark:bg-emerald-950/20 text-sm font-black text-center tabular-nums text-emerald-900 dark:text-emerald-200 outline-none"
                  />
                </div>
              )}
            </div>

            <PackBreakdownEditor
              breakdown={editPackBreakdown}
              unit={editingRecord.unit}
              onChange={(next) => {
                setEditPackBreakdown(next);
                const sum = sumPackBreakdownQty(next);
                if (sum > 0) {
                  setEditQty(String(sum));
                  if (editingRecord.status === 'approved') {
                    setEditApprovedQty(String(sum));
                  }
                }
              }}
            />

            <div className="space-y-2">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                  یادداشت پرسنل
                </label>
                <input
                  type="text"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none"
                />
              </div>
              {editingRecord.status !== 'pending_approval' && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    توضیح سرپرست
                  </label>
                  <input
                    type="text"
                    value={editApprovalNote}
                    onChange={(e) => setEditApprovalNote(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white outline-none"
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* =================================================================== */}
      {/* MODAL 4: REVERT APPROVAL CONFIRMATION                               */}
      {/* =================================================================== */}
      <UnifiedModal
        open={Boolean(revertingRecord)}
        onClose={() => setRevertingRecord(null)}
        title="تأیید برگشت از تأیید شمارش مازاد"
        icon={RotateCcw}
        maxWidthClass="max-w-md"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <ErpButton variant="secondary" size="sm" onClick={() => setRevertingRecord(null)}>
              انصراف
            </ErpButton>
            <ErpButton
              variant="primary"
              size="sm"
              onClick={handleConfirmRevert}
              icon={<RotateCcw className="w-3.5 h-3.5" />}
            >
              برگشت به حالت در انتظار تأیید
            </ErpButton>
          </div>
        }
      >
        <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 leading-relaxed text-right" dir="rtl">
          آیا مطمئن هستید که می‌خواهید تأیید رکورد{' '}
          <strong>«{revertingRecord?.productName}»</strong> را برگردانید؟ با این کار، رکورد به وضعیت
          «در انتظار تأیید» برمی‌گردد و امکان ویرایش یا حذف آن فراهم می‌شود.
        </div>
      </UnifiedModal>

      {/* =================================================================== */}
      {/* MODAL 5: DELETE RECORD CONFIRMATION                                 */}
      {/* =================================================================== */}
      <UnifiedModal
        open={Boolean(deletingRecord)}
        onClose={() => setDeletingRecord(null)}
        title="تأیید حذف شمارش مازاد"
        icon={Trash2}
        maxWidthClass="max-w-md"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <ErpButton variant="secondary" size="sm" onClick={() => setDeletingRecord(null)}>
              انصراف
            </ErpButton>
            <ErpButton
              variant="danger"
              size="sm"
              onClick={handleConfirmDelete}
              icon={<Trash2 className="w-3.5 h-3.5" />}
            >
              حذف نهایی
            </ErpButton>
          </div>
        }
      >
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-900 dark:text-rose-200 leading-relaxed text-right" dir="rtl">
          آیا از حذف کامل شمارش مازاد <strong>«{deletingRecord?.productName}»</strong> (تاریخ{' '}
          {toPersianDigits(deletingRecord?.productionDate || '')}) مطمئن هستید؟ این عملیات قابل بازگشت نیست.
        </div>
      </UnifiedModal>
    </div>
  );
}

export default function EndOfDaySurplusWasteTab(props: EndOfDaySurplusWasteTabProps) {
  return (
    <SurplusErrorBoundary>
      <EndOfDaySurplusWasteTabInner {...props} />
    </SurplusErrorBoundary>
  );
}
