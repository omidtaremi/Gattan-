/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Fast Operational POS & Cash Shift Panel (صندوق فروش سریع ERP)
 * - Editable Shamsi invoice date validated against active fiscal period & preserved across suspend/resume
 * - Identical pure calculation engine (`calculatePosInvoiceTotals`) on UI & server
 * - Explicit single-branch / single-warehouse (`posWarehouseId`) stock discipline (never silent fallback)
 * - Stable client idempotency key per invoice attempt
 * - Distinct Cash Assigned vs Cash Tendered vs Change Due (never double-counted)
 * - Full Void, Full Return & Partial Line-Level Return with proportional VAT/COGS/stock reversal
 * - Shift Cash Payouts & automatic carry-forward opening cash hint
 * - Date Range & Jalali Month filters on POS Reports
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RialInput } from './ui/RialInput';
import SearchableSelect from './SearchableSelect';
import {
  ShoppingCart,
  Barcode,
  Plus,
  Trash2,
  PauseCircle,
  PlayCircle,
  CreditCard,
  Printer,
  RotateCcw,
  Lock,
  Unlock,
  BarChart3,
  Receipt,
  AlertTriangle,
  UserCheck,
  RefreshCw,
  Wallet,
  Calendar,
  Phone,
  SlidersHorizontal,
  Star,
  Search,
  X,
  Eye,
  Link2,
  PackageCheck,
  FileCheck2,
  Database,
  ChevronRight,
  ChevronLeft,
} from 'lucide-react';
import type { AppDatabase, EndOfDaySurplusRecord, Product, User } from '../types';
import { nextSimpleId } from '../utils/simpleId';
import { resolveProductDepartmentForSurplus } from '../utils/surplusWastePosting';
import { roundRial } from '../shared/accounting';
import {
  calculatePosInvoiceTotals,
  resolveEffectiveVatRuleByDate,
  type AccInventorySettings,
  type AccVatItemRule,
  type PosInvoiceRecord,
  type PosInvoiceSourceSystem,
  type PosPaymentEntry,
  type PosPaymentMethod,
  type PosQuickItemConfig,
  type PosSaleMode,
  type PosShiftRecord,
  type VatItemStatus,
} from '../shared/erpOperations';
import { canApproveAccountingVouchers, isAdminUser } from '../shared/rbac';
import { fetchTaxSummary } from '../services/accountingService';
import {
  closePosShiftApi,
  fetchInventoryBalances,
  fetchInventorySettings,
  fetchPosInvoiceById,
  fetchPosInvoices,
  fetchPosQuickItems,
  fetchPosReports,
  fetchPosShifts,
  fetchVatItemRules,
  finalizePosInvoiceApi,
  linkInvoiceTreasuryReceiptApi,
  openPosShiftApi,
  postInvoiceSaleVoucherApi,
  postInvoiceWarehouseCogsApi,
  rebuildUnifiedSalesProjectionsApi,
  recordShiftCashPayoutApi,
  reversePosInvoiceApi,
  savePosQuickItemsApi,
  suspendPosInvoiceApi,
} from '../services/erpOperationsService';
import { bulkPosInvoicesApi } from '../services/erpSuiteService';
import { formatWithCommas, getRelativeJalaliDate, getTodayJalali, matchPersianString, toPersianDigits } from '../utils/persianUtils';
import ShamsiDatePicker from './ShamsiDatePicker';
import { ErpButton, KpiStrip, ModuleHeader, ModulePrimaryTabs, UnifiedModal } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';

interface Props {
  db: AppDatabase;
  onUpdateDb?: (updated: AppDatabase) => void;
  currentUser: User | null;
  activeBranchId: string;
  activePeriodId: string;
  embeddedMode?: boolean;
  forcedTab?: PosTab;
  onRequestTabSwitch?: (nextTab: PosTab) => void;
}

interface CartLineDraft {
  lineId: string;
  product: Product;
  saleMode: PosSaleMode;
  qty: number;
  unitPrice: number;
  packagingCost: number;
  lineDiscount: number;
  note: string;
}

type PosTab = 'checkout' | 'invoices' | 'shifts' | 'reports';

const JALALI_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

function createCheckoutIdempotencyKey(): string {
  return `pos-idemp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeJalaliCmp(dateStr: string): string {
  const ascii = String(dateStr || '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/-/g, '/');
  const parts = ascii.split('/');
  if (parts.length !== 3) return ascii;
  return `${parts[0].padStart(4, '0')}/${parts[1].padStart(2, '0')}/${parts[2].padStart(2, '0')}`;
}

function normalizeJalaliInput(dateStr: string): string {
  const ascii = String(dateStr || '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/-/g, '/');
  const m = ascii.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (!m) return '';
  return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
}

type InvoiceDateFilterMode = 'today' | 'current_month' | 'single' | 'range' | 'all';

export default function PosManagement({
  db,
  onUpdateDb,
  currentUser,
  activeBranchId,
  activePeriodId,
  embeddedMode = false,
  forcedTab,
  onRequestTabSwitch,
}: Props) {
  const feedback = useErpFeedback();
  const [internalTab, setInternalTab] = useState<PosTab>(forcedTab || 'checkout');
  const tab: PosTab = forcedTab || internalTab;
  const setTab = useCallback(
    (next: PosTab) => {
      setInternalTab(next);
      onRequestTabSwitch?.(next);
    },
    [onRequestTabSwitch]
  );
  useEffect(() => {
    if (forcedTab) setInternalTab(forcedTab);
  }, [forcedTab]);
  const [loading, setLoading] = useState(false);

  // Server state
  const [shifts, setShifts] = useState<PosShiftRecord[]>([]);
  const [invoices, setInvoices] = useState<PosInvoiceRecord[]>([]);
  const [invoiceTotalCount, setInvoiceTotalCount] = useState<number>(0);
  const [invoicePage, setInvoicePage] = useState<number>(1);
  const INVOICE_PAGE_SIZE = 25;
  const [invoicesLoading, setInvoicesLoading] = useState(false);
  const [reportsLoading, setReportsLoading] = useState(false);
  const invoiceListAbortRef = useRef<AbortController | null>(null);
  const reportsAbortRef = useRef<AbortController | null>(null);
  const baseAbortRef = useRef<AbortController | null>(null);
  const checkoutExtrasAbortRef = useRef<AbortController | null>(null);
  const [invoiceSourceFilter, setInvoiceSourceFilter] = useState<'all' | 'erp' | PosInvoiceSourceSystem>('all');
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState<string>('all');
  const [invoiceDateFilterMode, setInvoiceDateFilterMode] = useState<InvoiceDateFilterMode>('today');
  const [invoiceSingleJalali, setInvoiceSingleJalali] = useState<string>(() => getTodayJalali());
  const [invoiceRangeFrom, setInvoiceRangeFrom] = useState<string>('');
  const [invoiceRangeTo, setInvoiceRangeTo] = useState<string>('');
  const [rebuildingProjections, setRebuildingProjections] = useState(false);
  const [detailInvoice, setDetailInvoice] = useState<PosInvoiceRecord | null>(null);
  const [detailLoadingLines, setDetailLoadingLines] = useState<boolean>(false);
  const [detailWarehouseId, setDetailWarehouseId] = useState<string>('');
  const [detailAllowNegative, setDetailAllowNegative] = useState<boolean>(false);
  const [detailPostCogsGl, setDetailPostCogsGl] = useState<boolean>(true);
  const [detailBusyAction, setDetailBusyAction] = useState<'warehouse' | 'sale' | 'receipt' | null>(null);
  const [detailReceiptSearch, setDetailReceiptSearch] = useState<string>('');
  const [selectedLinkReceiptId, setSelectedLinkReceiptId] = useState<string>('');
  const [quickItems, setQuickItems] = useState<PosQuickItemConfig[]>([]);
  const [vatRules, setVatRules] = useState<AccVatItemRule[]>([]);
  const [invSettings, setInvSettings] = useState<AccInventorySettings | null>(null);
  const [taxSettings, setTaxSettings] = useState<{
    isApproved: boolean;
    vatRatePercent: number | null;
    vatOutputAccountId: string | null;
  }>({
    isApproved: false,
    vatRatePercent: null,
    vatOutputAccountId: null,
  });
  const [stockMap, setStockMap] = useState<Map<string, number>>(new Map());
  const [costMap, setCostMap] = useState<Map<string, number>>(new Map());
  const [posReport, setPosReport] = useState<any>(null);

  // Report date/month filters
  const [reportFromDate, setReportFromDate] = useState('');
  const [reportToDate, setReportToDate] = useState('');
  const [reportMonth, setReportMonth] = useState<number>(0);

  // Checkout state
  const [saleDate, setSaleDate] = useState(getTodayJalali());
  const [checkoutKey, setCheckoutKey] = useState<string>(() => createCheckoutIdempotencyKey());
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileSearchQuery, setMobileSearchQuery] = useState('');
  const [rightPanelTab, setRightPanelTab] = useState<'bestsellers' | 'suspended'>('bestsellers');
  const [cart, setCart] = useState<CartLineDraft[]>([]);
  const [suspendedInvoiceId, setSuspendedInvoiceId] = useState<string | null>(null);
  const [isWalkIn, setIsWalkIn] = useState(true);
  const [customerId, setCustomerId] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [invoiceDiscount, setInvoiceDiscount] = useState(0);
  const [invoiceNotes, setInvoiceNotes] = useState('');
  const [invoiceSearchQuery, setInvoiceSearchQuery] = useState('');
  const [debouncedInvoiceSearchQuery, setDebouncedInvoiceSearchQuery] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedInvoiceSearchQuery(invoiceSearchQuery);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [invoiceSearchQuery]);

  // User-configurable product grid dimensions (persisted in localStorage) + Best-Seller Layout Modal state
  const [gridCols, setGridCols] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('pos_grid_cols') || '2');
      return saved >= 1 && saved <= 4 ? saved : 2;
    } catch {
      return 2;
    }
  });
  const [gridRows, setGridRows] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('pos_grid_rows') || '6');
      return saved >= 2 && saved <= 20 ? saved : 6;
    } catch {
      return 6;
    }
  });
  const [showBestSellerModal, setShowBestSellerModal] = useState(false);
  const [modalCols, setModalCols] = useState<number>(2);
  const [modalRows, setModalRows] = useState<number>(6);
  const [modalSlots, setModalSlots] = useState<Array<string | null>>([]);
  const [activeSlotIdx, setActiveSlotIdx] = useState<number | null>(null);
  const [slotPickerQuery, setSlotPickerQuery] = useState('');
  const [savingBestSellers, setSavingBestSellers] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem('pos_grid_cols', String(gridCols));
      localStorage.setItem('pos_grid_rows', String(gridRows));
    } catch {
      // ignore storage quota errors
    }
  }, [gridCols, gridRows]);

  // Payment modal state
  const [showPayModal, setShowPayModal] = useState(false);
  const [payEntries, setPayEntries] = useState<Array<Omit<PosPaymentEntry, 'paymentId'>>>([]);
  const [cashTendered, setCashTendered] = useState('');
  const [submittingSale, setSubmittingSale] = useState(false);

  // Shift modals
  const [showOpenShiftModal, setShowOpenShiftModal] = useState(false);
  const [openDrawerId, setOpenDrawerId] = useState(db.cashDrawers?.[0]?.id || 'main-drawer');
  const [openingCash, setOpeningCash] = useState('0');
  const [openShiftDate, setOpenShiftDate] = useState(getTodayJalali());
  const [showCloseShiftModal, setShowCloseShiftModal] = useState(false);
  const [countedCash, setCountedCash] = useState('');
  const [handedOverCash, setHandedOverCash] = useState('');
  const [closeShiftNotes, setCloseShiftNotes] = useState('');

  // Shift Cash Payout modal
  const [showPayoutModal, setShowPayoutModal] = useState(false);
  const [payoutAmount, setPayoutAmount] = useState('');
  const [payoutReason, setPayoutReason] = useState('');

  // Receipt & Reverse (Void / Full Return / Partial Return) modals
  const [receiptInvoice, setReceiptInvoice] = useState<PosInvoiceRecord | null>(null);
  const [reverseTarget, setReverseTarget] = useState<PosInvoiceRecord | null>(null);
  const [reverseAction, setReverseAction] = useState<'return' | 'void' | 'partial_return'>('return');
  const [reverseDate, setReverseDate] = useState(getTodayJalali());
  const [reverseReason, setReverseReason] = useState('');
  const [reverseDamaged, setReverseDamaged] = useState(false);
  const [reverseRefundMethod, setReverseRefundMethod] = useState<'auto' | 'cash' | 'bank_transfer' | 'credit_note'>('auto');
  const [selectedPosInvIds, setSelectedPosInvIds] = useState<Set<string>>(new Set());
  const [posBulkBusy, setPosBulkBusy] = useState(false);
  const [posBulkReport, setPosBulkReport] = useState<{ succeeded: number; failed: number; results: Array<{ id: string; docNo?: string; ok: boolean; error?: string }> } | null>(null);
  const [partialQtyMap, setPartialQtyMap] = useState<Record<string, number>>({});

  const searchInputRef = useRef<HTMLInputElement>(null);
  const canManagePos = isAdminUser(currentUser) || canApproveAccountingVouchers(currentUser);
  const activePeriodObj = useMemo(
    () => (db.periods || []).find((p) => p.id === activePeriodId) || null,
    [db.periods, activePeriodId]
  );

  // Sales departments act as sales stock partitioning; silently bind backend warehouse for COGS/inventory posting
  const activeWarehouseId = invSettings?.posWarehouseId || 'sales_dept_default';
  const activeWarehouseName = useMemo(() => {
    if (invSettings?.posWarehouseId) {
      return (db.warehouses || []).find((w) => w.id === invSettings.posWarehouseId)?.name || 'فروشگاه';
    }
    return 'دپارتمان فروش';
  }, [invSettings?.posWarehouseId, db.warehouses]);

  const openShift = useMemo(() => shifts.find((s) => s.status === 'open') || null, [shifts]);
  const suspendedInvoices = useMemo(() => invoices.filter((i) => i.status === 'suspended'), [invoices]);

  // Period date validation for UI immediate feedback (server enforces identically)
  const saleDatePeriodError = useMemo(() => {
    if (!saleDate || !/^\d{4}\/\d{2}\/\d{2}$/.test(saleDate.trim())) {
      return 'تاریخ فاکتور معتبر نیست (فرمت صحیح: YYYY/MM/DD).';
    }
    if (activePeriodObj?.startDate && activePeriodObj?.endDate) {
      const cmp = normalizeJalaliCmp(saleDate);
      const s = normalizeJalaliCmp(activePeriodObj.startDate);
      const e = normalizeJalaliCmp(activePeriodObj.endDate);
      if (cmp < s || cmp > e) {
        return `تاریخ فاکتور (${toPersianDigits(saleDate)}) خارج از بازه دوره مالی فعال (${toPersianDigits(activePeriodObj.startDate)} تا ${toPersianDigits(activePeriodObj.endDate)}) است.`;
      }
    }
    return null;
  }, [saleDate, activePeriodObj]);

  const loadReports = useCallback(
    async (opts?: { fromDate?: string; toDate?: string; month?: number }) => {
      if (!activePeriodId || activePeriodId === 'p-default') return;
      reportsAbortRef.current?.abort();
      const controller = new AbortController();
      reportsAbortRef.current = controller;
      setReportsLoading(true);
      try {
        const fDate = opts?.fromDate ?? reportFromDate;
        const tDate = opts?.toDate ?? reportToDate;
        const m = opts?.month ?? reportMonth;
        const repRes = await fetchPosReports(
          activePeriodId,
          activeBranchId,
          {
            fromDate: fDate || undefined,
            toDate: tDate || undefined,
            month: m > 0 ? String(m).padStart(2, '0') : undefined,
          },
          { signal: controller.signal }
        );
        if (controller.signal.aborted || reportsAbortRef.current !== controller) return;
        setPosReport(repRes.report);
      } catch (err: any) {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        feedback.error(err?.message || 'خطا در دریافت گزارش فروش صندوق');
      } finally {
        if (reportsAbortRef.current === controller) {
          setReportsLoading(false);
        }
      }
    },
    [activeBranchId, activePeriodId, feedback, reportFromDate, reportMonth, reportToDate]
  );

  const activeInvoiceDateFilter = useMemo(() => {
    const todayStr = normalizeJalaliInput(getTodayJalali()) || getTodayJalali();
    if (invoiceDateFilterMode === 'today') {
      return {
        saleDate: todayStr,
        fromDate: undefined as string | undefined,
        toDate: undefined as string | undefined,
        month: undefined as string | undefined,
        label: `امروز (${toPersianDigits(todayStr)})`,
      };
    }
    if (invoiceDateFilterMode === 'current_month') {
      const parts = todayStr.split('/');
      const ym = parts.length >= 2 ? `${parts[0]}/${parts[1].padStart(2, '0')}` : '';
      const monthIdx = parts.length >= 2 ? Number(parts[1]) - 1 : -1;
      const monthName = monthIdx >= 0 && monthIdx < JALALI_MONTHS.length ? JALALI_MONTHS[monthIdx] : '';
      return {
        saleDate: undefined as string | undefined,
        fromDate: undefined as string | undefined,
        toDate: undefined as string | undefined,
        month: ym || undefined,
        label: monthName ? `ماه جاری (${monthName} ${toPersianDigits(parts[0])})` : `ماه جاری (${toPersianDigits(ym)})`,
      };
    }
    if (invoiceDateFilterMode === 'single') {
      const cleanSingle = normalizeJalaliInput(invoiceSingleJalali);
      return {
        saleDate: cleanSingle || undefined,
        fromDate: undefined as string | undefined,
        toDate: undefined as string | undefined,
        month: undefined as string | undefined,
        label: cleanSingle ? `تاریخ ${toPersianDigits(cleanSingle)}` : '',
      };
    }
    if (invoiceDateFilterMode === 'range') {
      const cleanFrom = normalizeJalaliInput(invoiceRangeFrom);
      const cleanTo = normalizeJalaliInput(invoiceRangeTo);
      const label =
        cleanFrom && cleanTo
          ? `از ${toPersianDigits(cleanFrom)} تا ${toPersianDigits(cleanTo)}`
          : cleanFrom
            ? `از ${toPersianDigits(cleanFrom)}`
            : cleanTo
              ? `تا ${toPersianDigits(cleanTo)}`
              : '';
      return {
        saleDate: undefined as string | undefined,
        fromDate: cleanFrom || undefined,
        toDate: cleanTo || undefined,
        month: undefined as string | undefined,
        label,
      };
    }
    return {
      saleDate: undefined as string | undefined,
      fromDate: undefined as string | undefined,
      toDate: undefined as string | undefined,
      month: undefined as string | undefined,
      label: '',
    };
  }, [invoiceDateFilterMode, invoiceSingleJalali, invoiceRangeFrom, invoiceRangeTo]);

  const loadBaseData = useCallback(async () => {
    if (!activePeriodId || activePeriodId === 'p-default') return;
    baseAbortRef.current?.abort();
    const controller = new AbortController();
    baseAbortRef.current = controller;
    setLoading(true);
    try {
      const [shRes, qiRes, vrRes, setRes] = await Promise.all([
        fetchPosShifts(activePeriodId, activeBranchId),
        fetchPosQuickItems(activeBranchId),
        fetchVatItemRules(activePeriodId, activeBranchId),
        fetchInventorySettings(activePeriodId, activeBranchId),
      ]);
      if (controller.signal.aborted || baseAbortRef.current !== controller) return;
      setShifts(shRes.shifts);
      setQuickItems(qiRes.items);
      setVatRules(vrRes.rules);
      setInvSettings(setRes.settings);
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') return;
      feedback.error(err?.message || 'خطا در بارگذاری تنظیمات و شیفت‌های صندوق فروش');
    } finally {
      if (baseAbortRef.current === controller) {
        setLoading(false);
      }
    }
  }, [activeBranchId, activePeriodId, feedback]);

  const loadCheckoutExtras = useCallback(async () => {
    if (!activePeriodId || activePeriodId === 'p-default') return;
    checkoutExtrasAbortRef.current?.abort();
    const controller = new AbortController();
    checkoutExtrasAbortRef.current = controller;
    const whId = invSettings?.posWarehouseId;

    await Promise.all([
      (async () => {
        if (!whId) {
          if (!controller.signal.aborted) {
            setStockMap(new Map());
            setCostMap(new Map());
          }
          return;
        }
        try {
          const balRes = await fetchInventoryBalances(
            activePeriodId,
            activeBranchId,
            {
              warehouseId: whId,
              itemKind: 'product',
            },
            { signal: controller.signal }
          );
          if (controller.signal.aborted || checkoutExtrasAbortRef.current !== controller) return;
          const sm = new Map<string, number>();
          const cm = new Map<string, number>();
          for (const r of balRes.rows) {
            if (r.warehouseId === whId) {
              sm.set(r.itemId, r.endingQty);
              cm.set(r.itemId, roundRial(r.weightedAvgUnitCostRial || 0));
            }
          }
          setStockMap(sm);
          setCostMap(cm);
        } catch {
          // Keep existing stock map on transient failure
        }
      })(),
      (async () => {
        try {
          const txRes = await fetchTaxSummary(activePeriodId, activeBranchId, { signal: controller.signal });
          if (controller.signal.aborted || checkoutExtrasAbortRef.current !== controller) return;
          setTaxSettings({
            isApproved: Boolean(txRes.settings?.isApproved),
            vatRatePercent: txRes.settings?.vatRatePercent ?? null,
            vatOutputAccountId: txRes.settings?.vatOutputAccountId ?? null,
          });
        } catch {
          // Cashier role may not have accounting_core read access; server enforces tax settings strictly
        }
      })(),
    ]);
  }, [activeBranchId, activePeriodId, invSettings?.posWarehouseId]);

  const loadInvoices = useCallback(async () => {
    if (!activePeriodId || activePeriodId === 'p-default') return;
    invoiceListAbortRef.current?.abort();
    const controller = new AbortController();
    invoiceListAbortRef.current = controller;

    setInvoicesLoading(true);
    try {
      const applyInvoiceDateFilters = tab === 'invoices';
      const invRes = await fetchPosInvoices(
        activePeriodId,
        activeBranchId,
        {
          sourceSystem: invoiceSourceFilter !== 'all' ? invoiceSourceFilter : undefined,
          status: invoiceStatusFilter !== 'all' ? invoiceStatusFilter : undefined,
          saleDate: applyInvoiceDateFilters ? activeInvoiceDateFilter.saleDate : undefined,
          fromDate: applyInvoiceDateFilters ? activeInvoiceDateFilter.fromDate : undefined,
          toDate: applyInvoiceDateFilters ? activeInvoiceDateFilter.toDate : undefined,
          month: applyInvoiceDateFilters ? activeInvoiceDateFilter.month : undefined,
          search: debouncedInvoiceSearchQuery.trim() || undefined,
          page: invoicePage,
          pageSize: INVOICE_PAGE_SIZE,
          summaryOnly: tab === 'invoices',
        },
        { signal: controller.signal }
      );
      if (controller.signal.aborted || invoiceListAbortRef.current !== controller) return;
      setInvoices(invRes.invoices);
      setInvoiceTotalCount(invRes.totalCount ?? invRes.invoices.length);
    } catch (err: any) {
      if (controller.signal.aborted || err?.name === 'AbortError') return;
      feedback.error(err?.message || 'خطا در بارگذاری فاکتورهای فروش');
    } finally {
      if (invoiceListAbortRef.current === controller) {
        setInvoicesLoading(false);
      }
    }
  }, [
    activeBranchId,
    activeInvoiceDateFilter.fromDate,
    activeInvoiceDateFilter.month,
    activeInvoiceDateFilter.saleDate,
    activeInvoiceDateFilter.toDate,
    activePeriodId,
    debouncedInvoiceSearchQuery,
    feedback,
    invoicePage,
    invoiceSourceFilter,
    invoiceStatusFilter,
    tab,
  ]);

  const loadAll = useCallback(async () => {
    const tasks: Array<Promise<unknown>> = [loadBaseData()];
    if (tab === 'checkout' || tab === 'invoices') {
      tasks.push(loadInvoices());
    }
    if (tab === 'checkout') {
      tasks.push(loadCheckoutExtras());
    }
    if (tab === 'reports') {
      tasks.push(loadReports());
    }
    await Promise.all(tasks);
  }, [loadBaseData, loadCheckoutExtras, loadInvoices, loadReports, tab]);

  // 1) Base metadata (shifts, quick items, VAT rules, inventory settings) only on branch/period change
  useEffect(() => {
    void loadBaseData();
    return () => {
      baseAbortRef.current?.abort();
    };
  }, [loadBaseData]);

  // 2) Invoice list independently on tab/filter/search/page change (never blocked by reports or base calls)
  useEffect(() => {
    if (tab !== 'checkout' && tab !== 'invoices') return;
    void loadInvoices();
    return () => {
      invoiceListAbortRef.current?.abort();
    };
  }, [loadInvoices, tab]);

  // 3) Stock balances & tax summary only needed on checkout tab
  useEffect(() => {
    if (tab !== 'checkout') return;
    void loadCheckoutExtras();
    return () => {
      checkoutExtrasAbortRef.current?.abort();
    };
  }, [loadCheckoutExtras, tab]);

  // 4) Heavy POS report fetched ONLY when the reports tab is active
  useEffect(() => {
    if (tab !== 'reports') return;
    void loadReports();
    return () => {
      reportsAbortRef.current?.abort();
    };
  }, [loadReports, tab]);

  // Suggest carry-forward opening cash from last closed shift on selected drawer
  const lastClosedShiftOnDrawer = useMemo(() => {
    return (
      shifts.find(
        (s) => s.status === 'closed' && s.cashDrawerId === openDrawerId
      ) || null
    );
  }, [shifts, openDrawerId]);

  const carryForwardHintRial = useMemo(() => {
    if (!lastClosedShiftOnDrawer) return 0;
    if (lastClosedShiftOnDrawer.closingCashCarryForwardRial !== undefined && lastClosedShiftOnDrawer.closingCashCarryForwardRial !== null) {
      return Math.max(0, roundRial(lastClosedShiftOnDrawer.closingCashCarryForwardRial));
    }
    const counted = roundRial(lastClosedShiftOnDrawer.countedCashRial || 0);
    const handed = roundRial(lastClosedShiftOnDrawer.handedOverCashRial || 0);
    return Math.max(0, counted - handed);
  }, [lastClosedShiftOnDrawer]);

  // Restrict POS catalog & best sellers strictly to the active fiscal period
  const periodProducts = useMemo(() => {
    const all = db.products || [];
    if (!activePeriodId) return all;
    return all.filter((p) => p.periodId === activePeriodId);
  }, [db.products, activePeriodId]);

  // Rank products: manager pinned first, then auto-sorted by POS sales volume, then name
  const rankedProducts = useMemo(() => {
    const pinnedMap = new Map(quickItems.filter((q) => q.isPinned).map((q) => [q.productId, q.sortOrder]));
    const freqMap = new Map<string, number>();
    for (const inv of invoices) {
      if (inv.status !== 'finalized' && inv.status !== 'partially_returned') continue;
      for (const ln of inv.lines) {
        freqMap.set(ln.productId, (freqMap.get(ln.productId) || 0) + ln.qty);
      }
    }
    return [...periodProducts].sort((a, b) => {
      const pa: number = pinnedMap.has(a.id) ? Number(pinnedMap.get(a.id)) : 999999;
      const pb: number = pinnedMap.has(b.id) ? Number(pinnedMap.get(b.id)) : 999999;
      if (pa !== pb) return pa - pb;
      const fa = freqMap.get(a.id) || 0;
      const fb = freqMap.get(b.id) || 0;
      if (fa !== fb) return fb - fa;
      return a.name.localeCompare(b.name, 'fa');
    });
  }, [periodProducts, quickItems, invoices]);

  const productById = useMemo(() => {
    const m = new Map<string, Product>();
    for (const p of periodProducts) m.set(p.id, p);
    return m;
  }, [periodProducts]);

  // Best-seller slots ordered by saved sortOrder (1..gridCols*gridRows)
  const configuredBestSellers = useMemo(() => {
    const maxSlots = gridCols * gridRows;
    return [...quickItems]
      .filter((q) => q.isPinned)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((q) => productById.get(q.productId))
      .filter((p): p is Product => Boolean(p))
      .slice(0, maxSlots);
  }, [quickItems, productById, gridCols, gridRows]);

  // Global search across ALL products whenever cashier types in barcode/search box
  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return configuredBestSellers;
    return rankedProducts.filter(
      (p) =>
        matchPersianString(p.name, q) ||
        matchPersianString(p.code, q) ||
        matchPersianString(p.barcode, q)
    );
  }, [rankedProducts, configuredBestSellers, searchQuery]);

  // Products available for assignment inside the Best-Seller Layout Modal (flat list, no department/category split)
  const modalPickerProducts = useMemo(() => {
    const q = slotPickerQuery.trim();
    return rankedProducts.filter((p) => {
      if (!q) return true;
      return (
        matchPersianString(p.name, q) ||
        matchPersianString(p.code, q) ||
        matchPersianString(p.barcode, q)
      );
    });
  }, [rankedProducts, slotPickerQuery]);

  const mobileSearchSuggestions = useMemo(() => {
    const q = mobileSearchQuery.trim();
    if (!q) return [];
    return rankedProducts
      .filter(
        (p) =>
          matchPersianString(p.name, q) ||
          matchPersianString(p.code, q) ||
          matchPersianString(p.barcode, q)
      )
      .slice(0, 8);
  }, [rankedProducts, mobileSearchQuery]);

  const invoiceProductLookup = useMemo(() => {
    const byId = new Map<string, Product>();
    const bySepidarId = new Map<string, Product>();
    const bySepidarCode = new Map<string, Product>();
    for (const p of db.products || []) {
      const isCurrent = p.periodId === activePeriodId;
      if (!byId.has(p.id) || isCurrent) byId.set(p.id, p);
      if (p.sepidarSourceId && (!bySepidarId.has(p.sepidarSourceId) || isCurrent)) {
        bySepidarId.set(p.sepidarSourceId, p);
      }
      if (p.sepidarSourceCode && (!bySepidarCode.has(p.sepidarSourceCode) || isCurrent)) {
        bySepidarCode.set(p.sepidarSourceCode, p);
      }
    }
    return { byId, bySepidarId, bySepidarCode };
  }, [db.products, activePeriodId]);

  const resolveDetailLineProduct = useCallback(
    (ln: PosInvoiceRecord['lines'][number]): { name: string; code: string } => {
      const rawName = String(ln.productName || '').trim();
      const rawCode = String(ln.productCode || '').trim();
      const isPlaceholder = !rawName || rawName === 'کالای سپیدار' || rawName.startsWith('کالای سپیدار ');
      if (!isPlaceholder) {
        return { name: rawName, code: rawCode };
      }
      const pid = String(ln.productId || '').trim();
      const pidMatch = pid.match(/^sep-(?:item|prod)-(.+)$/i);
      const nameMatch = rawName.match(/^کالای سپیدار\s*#?(\S+)$/);
      const sepRef = pidMatch?.[1]?.trim() || nameMatch?.[1]?.trim() || '';
      const matched =
        (pid ? invoiceProductLookup.byId.get(pid) : undefined) ||
        (sepRef ? invoiceProductLookup.bySepidarId.get(sepRef) : undefined) ||
        (rawCode && rawCode !== 'SEP' ? invoiceProductLookup.bySepidarId.get(rawCode) : undefined) ||
        (rawCode && rawCode !== 'SEP' ? invoiceProductLookup.bySepidarCode.get(rawCode) : undefined);
      if (matched && matched.name && !matched.name.startsWith('کالای سپیدار')) {
        return {
          name: matched.name,
          code: !rawCode || rawCode === 'SEP' ? matched.accountId || matched.code || rawCode : rawCode,
        };
      }
      return { name: rawName || 'نامشخص', code: rawCode };
    },
    [invoiceProductLookup]
  );

  const filteredInvoicesList = useMemo(() => {
    let list = invoices;
    if (invoiceSourceFilter !== 'all') {
      if (invoiceSourceFilter === 'erp') {
        list = list.filter((inv) => (inv.sourceSystem || 'erp_pos') !== 'sepidar');
      } else {
        list = list.filter((inv) => (inv.sourceSystem || 'erp_pos') === invoiceSourceFilter);
      }
    }
    if (invoiceStatusFilter !== 'all') {
      list = list.filter((inv) => inv.status === invoiceStatusFilter);
    }
    const q = invoiceSearchQuery.trim();
    if (!q) return list;
    return list.filter(
      (inv) =>
        matchPersianString(inv.invoiceNo, q) ||
        matchPersianString(inv.externalSourceCode || '', q) ||
        matchPersianString(inv.customerName, q) ||
        (inv.customerPhone || '').includes(q) ||
        (inv.saleDate || '').includes(q) ||
        matchPersianString(inv.linkedTreasuryReceiptNo || '', q)
    );
  }, [invoices, invoiceSearchQuery, invoiceSourceFilter, invoiceStatusFilter]);

  const periodTreasuryReceipts = useMemo(() => {
    return (db.treasuryReceipts || [])
      .filter((r) => !r.periodId || r.periodId === activePeriodId)
      .filter((r) => r.status !== 'cancelled')
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [db.treasuryReceipts, activePeriodId]);

  const ensureFullInvoice = useCallback(
    async (inv: PosInvoiceRecord): Promise<PosInvoiceRecord> => {
      const missingLines = Boolean(inv.isSummary) || ((inv.lineCount ?? 0) > 0 && inv.lines.length === 0);
      if (!missingLines) return inv;
      const res = await fetchPosInvoiceById(activePeriodId, inv.id, activeBranchId);
      const full = res.invoice;
      setInvoices((prev) => prev.map((row) => (row.id === full.id ? full : row)));
      return full;
    },
    [activeBranchId, activePeriodId]
  );

  const openInvoiceDetailModal = useCallback(
    (inv: PosInvoiceRecord) => {
      setDetailInvoice(inv);
      setDetailWarehouseId(inv.warehouseId || invSettings?.posWarehouseId || db.warehouses?.[0]?.id || 'MAIN');
      setDetailAllowNegative(false);
      setDetailPostCogsGl(true);
      setDetailReceiptSearch('');
      setSelectedLinkReceiptId(inv.linkedTreasuryReceiptId || '');
      if (inv.isSummary || ((inv.lineCount ?? 0) > 0 && inv.lines.length === 0)) {
        setDetailLoadingLines(true);
        void ensureFullInvoice(inv)
          .then((full) => {
            setDetailInvoice((prev) => (prev?.id === full.id ? full : prev));
            setDetailWarehouseId((prev) => full.warehouseId || prev);
            setSelectedLinkReceiptId((prev) => full.linkedTreasuryReceiptId || prev);
          })
          .catch((err: any) => {
            feedback.error(err?.message || 'خطا در دریافت اقلام کامل فاکتور');
          })
          .finally(() => {
            setDetailLoadingLines(false);
          });
      } else {
        setDetailLoadingLines(false);
      }
    },
    [db.warehouses, ensureFullInvoice, feedback, invSettings?.posWarehouseId]
  );

  const handleRebuildUnifiedProjections = async () => {
    setRebuildingProjections(true);
    try {
      const res = await rebuildUnifiedSalesProjectionsApi(activePeriodId, activeBranchId);
      feedback.success(
        `یکپارچه‌سازی انجام شد: ${toPersianDigits(res.invoiceCount)} فاکتور → ${toPersianDigits(res.salesTransactionsCount)} ردیف فروش و ${toPersianDigits(res.productSalesCount)} جمع ماهانه COGS${res.linkedReceiptsCount ? ` · ${toPersianDigits(res.linkedReceiptsCount)} فاکتور به دریافت متناظر متصل/اصلاح شد` : ''}${res.syncedOnlineCount ? ` (${toPersianDigits(res.syncedOnlineCount)} سفارش آنلاین)` : ''}`
      );
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بازسازی آمار یکپارچه فروش و بهای تمام‌شده');
    } finally {
      setRebuildingProjections(false);
    }
  };

  const handleDetailPostWarehouseCogs = async () => {
    if (!detailInvoice) return;
    setDetailBusyAction('warehouse');
    try {
      const res = await postInvoiceWarehouseCogsApi(
        activePeriodId,
        detailInvoice.id,
        {
          warehouseId: detailWarehouseId,
          allowNegativeOverride: detailAllowNegative,
          postCogsGlVoucher: detailPostCogsGl,
        },
        activeBranchId
      );
      setDetailInvoice(res.invoice);
      feedback.success(
        `سند خروج انبار ثبت شد${res.cogsVoucherNo ? ` و سند بهای تمام‌شده #${toPersianDigits(res.cogsVoucherNo)} صادر گردید.` : '.'}`
      );
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت سند خروج انبار و بهای تمام‌شده');
    } finally {
      setDetailBusyAction(null);
    }
  };

  const handleDetailPostSaleVoucher = async () => {
    if (!detailInvoice) return;
    setDetailBusyAction('sale');
    try {
      const res = await postInvoiceSaleVoucherApi(activePeriodId, detailInvoice.id, activeBranchId);
      setDetailInvoice(res.invoice);
      feedback.success(`سند حسابداری فروش به شماره #${toPersianDigits(res.saleVoucherNo)} با موفقیت صادر و قطعی شد.`);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت سند حسابداری فروش');
    } finally {
      setDetailBusyAction(null);
    }
  };

  const handleDetailSaveReceiptLink = async (nextReceiptId: string | null) => {
    if (!detailInvoice) return;
    setDetailBusyAction('receipt');
    try {
      const matched = nextReceiptId ? periodTreasuryReceipts.find((r) => r.id === nextReceiptId) : undefined;
      const res = await linkInvoiceTreasuryReceiptApi(
        activePeriodId,
        detailInvoice.id,
        {
          treasuryReceiptId: nextReceiptId,
          treasuryReceiptNo: matched?.receiptNo || null,
        },
        activeBranchId
      );
      setDetailInvoice(res.invoice);
      setSelectedLinkReceiptId(res.invoice.linkedTreasuryReceiptId || '');
      feedback.success(
        nextReceiptId
          ? `فاکتور به دریافت خزانه‌داری ${res.invoice.linkedTreasuryReceiptNo || ''} متصل شد.`
          : 'اتصال دریافت خزانه‌داری از فاکتور قطع شد.'
      );
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بروزرسانی لینک دریافت خزانه‌داری');
    } finally {
      setDetailBusyAction(null);
    }
  };

  // Date-aware VAT rule resolver (matches server — defaults to exempt when no explicit rule exists)
  const getProductVatStatus = useCallback(
    (product: Product): { status: VatItemStatus; specialRate: number | null } => {
      const rule = resolveEffectiveVatRuleByDate(vatRules, product.id, product.categoryId, false, saleDate);
      return { status: rule.vatStatus, specialRate: rule.specialRatePercent };
    },
    [vatRules, saleDate]
  );

  // Derive saleMode strictly from product's primary unit (read-only in cart)
  const defaultSaleModeForProduct = (p: Product): PosSaleMode => {
    const u = String(p.unit || '').trim();
    if (u === 'کیلو' || u === 'کیلوگرم' || u === 'گرم') return 'weight';
    if (u === 'بسته' || u === 'کارتن' || u === 'جعبه') return 'package';
    return 'unit';
  };

  const computeBaseStockQty = (p: Product, mode: PosSaleMode, qty: number): number => {
    if (mode === 'package') {
      if (p.unit === 'کیلو' && (p.weightPerPackage || p.packWeight)) {
        return Number((qty * Number(p.weightPerPackage || p.packWeight || 1)).toFixed(4));
      }
      return Number((qty * Number(p.qtyPerPackage || 1)).toFixed(4));
    }
    return Number(qty.toFixed(4));
  };

  const resetCartSession = () => {
    setCart([]);
    setSuspendedInvoiceId(null);
    setGuestPhone('');
    setInvoiceDiscount(0);
    setInvoiceNotes('');
    setCheckoutKey(createCheckoutIdempotencyKey());
  };

  const addProductToCart = (product: Product) => {
    const mode = defaultSaleModeForProduct(product);
    const price = roundRial(product.approvedPrice || product.salePrice || 0);
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.product.id === product.id && c.saleMode === mode);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: Number((next[idx].qty + 1).toFixed(3)) };
        return next;
      }
      return [
        ...prev,
        {
          lineId: `cl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          product,
          saleMode: mode,
          qty: 1,
          unitPrice: price,
          packagingCost: 0,
          lineDiscount: 0,
          note: '',
        },
      ];
    });
  };

  const handleBarcodeEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return;
    const exact = periodProducts.find(
      (p) =>
        String(p.barcode || '').toLowerCase() === q ||
        String(p.code || '').toLowerCase() === q
    );
    const pick = exact || filteredProducts[0];
    if (pick) {
      addProductToCart(pick);
      setSearchQuery('');
    }
  };

  // Unified pure calculation engine — 100% identical to server `finalizePosInvoice`
  const computedCart = useMemo(() => {
    const engineInputLines = cart.map((c) => {
      const { status, specialRate } = getProductVatStatus(c.product);
      return {
        lineId: c.lineId,
        productName: c.product.name,
        qty: c.qty,
        unitPrice: c.unitPrice,
        packagingCost: c.packagingCost,
        lineDiscount: c.lineDiscount,
        vatStatus: status,
        specialRatePercent: specialRate,
      };
    });

    const engineResult = calculatePosInvoiceTotals({
      lines: engineInputLines,
      invoiceDiscountRial: invoiceDiscount,
      periodVatApproved: taxSettings.isApproved,
      periodVatRatePercent: taxSettings.vatRatePercent,
      hasRequiredVatAccount: Boolean(taxSettings.vatOutputAccountId) || taxSettings.isApproved,
    });

    let totalCogs = 0;
    const stockBlockers: string[] = [];

    const lines = cart.map((c, idx) => {
      const calcLine = engineResult.lines[idx];
      const baseStockQty = computeBaseStockQty(c.product, c.saleMode, c.qty);
      const unitCogs = roundRial(costMap.get(c.product.id) || 0);
      const lineCogs = roundRial(baseStockQty * unitCogs);
      totalCogs += lineCogs;

      if (invSettings?.posWarehouseId && !invSettings?.allowNegativeStock) {
        const available = stockMap.get(c.product.id) ?? 0;
        if (baseStockQty > available + 1e-6) {
          stockBlockers.push(
            `موجودی «${c.product.name}» (${toPersianDigits(available)}) کمتر از مقدار فروش (${toPersianDigits(baseStockQty)}) است.`
          );
        }
      }

      return { draft: c, baseStockQty, calcLine, unitCogs, lineCogs };
    });

    const blockers = [...engineResult.blockers, ...stockBlockers];
    if (saleDatePeriodError) blockers.unshift(saleDatePeriodError);

    return {
      lines,
      grossTotal: engineResult.grossTotal,
      lineDiscountTotal: engineResult.lineDiscountTotal,
      invoiceDiscountApplied: engineResult.invoiceDiscountApplied,
      discountTotal: engineResult.discountTotal,
      taxableTotal: engineResult.taxableTotal,
      exemptTotal: engineResult.exemptTotal,
      vatTotal: engineResult.vatTotal,
      netTotal: engineResult.netTotal,
      totalCogs,
      blockers,
    };
  }, [
    cart,
    invoiceDiscount,
    getProductVatStatus,
    taxSettings,
    activeWarehouseId,
    activeWarehouseName,
    invSettings?.allowNegativeStock,
    stockMap,
    costMap,
    saleDatePeriodError,
  ]);

  const selectedCustomer = useMemo(
    () => (db.customers || []).find((c) => c.id === customerId) || null,
    [db.customers, customerId]
  );

  const selectedCustomerOpenCredit = useMemo(() => {
    if (!selectedCustomer) return 0;
    return invoices
      .filter((i) => (i.status === 'finalized' || i.status === 'partially_returned') && i.customerId === selectedCustomer.id)
      .reduce((s, i) => s + i.creditBalanceRial, 0);
  }, [invoices, selectedCustomer]);

  const openBestSellerLayoutModal = () => {
    const cols = gridCols;
    const rows = gridRows;
    const total = cols * rows;
    const slots: Array<string | null> = Array(total).fill(null);
    const sorted = [...quickItems].filter((q) => q.isPinned).sort((a, b) => a.sortOrder - b.sortOrder);
    let fallbackCursor = 0;
    for (const q of sorted) {
      if (!productById.has(q.productId)) continue;
      const preferredIdx = q.sortOrder >= 1 && q.sortOrder <= total ? q.sortOrder - 1 : -1;
      if (preferredIdx >= 0 && !slots[preferredIdx]) {
        slots[preferredIdx] = q.productId;
      } else {
        while (fallbackCursor < total && slots[fallbackCursor]) fallbackCursor++;
        if (fallbackCursor < total) {
          slots[fallbackCursor] = q.productId;
          fallbackCursor++;
        }
      }
    }
    setModalCols(cols);
    setModalRows(rows);
    setModalSlots(slots);
    setActiveSlotIdx(null);
    setSlotPickerQuery('');
    setShowBestSellerModal(true);
  };

  const resizeModalSlots = (nextCols: number, nextRows: number) => {
    const safeCols = Math.min(4, Math.max(1, nextCols));
    const safeRows = Math.min(20, Math.max(2, nextRows));
    const total = safeCols * safeRows;
    setModalCols(safeCols);
    setModalRows(safeRows);
    setModalSlots((prev) => {
      if (prev.length === total) return prev;
      if (prev.length > total) return prev.slice(0, total);
      return [...prev, ...Array(total - prev.length).fill(null)];
    });
    if (activeSlotIdx !== null && activeSlotIdx >= total) {
      setActiveSlotIdx(null);
    }
  };

  const assignProductToModalSlot = (slotIndex: number, productId: string) => {
    setModalSlots((prev) => {
      const next = prev.map((pid, idx) => (pid === productId && idx !== slotIndex ? null : pid));
      next[slotIndex] = productId;
      return next;
    });
    // Auto-advance to the next empty slot for fast batch setup
    setModalSlots((curr) => {
      const nextEmpty = curr.findIndex((pid, idx) => idx > slotIndex && !pid);
      setActiveSlotIdx(nextEmpty >= 0 ? nextEmpty : null);
      return curr;
    });
    setSlotPickerQuery('');
  };

  const handleSaveBestSellerLayout = async () => {
    setSavingBestSellers(true);
    try {
      const currentPeriodProductIds = new Set(periodProducts.map((p) => p.id));
      const otherPeriodQuickItems = quickItems
        .filter((q) => q.isPinned && !currentPeriodProductIds.has(q.productId))
        .map((q) => ({ productId: q.productId, sortOrder: q.sortOrder, isPinned: true }));
      const currentPeriodItemsToSave = modalSlots
        .map((productId, idx) => (productId ? { productId, sortOrder: idx + 1, isPinned: true } : null))
        .filter((x): x is { productId: string; sortOrder: number; isPinned: boolean } => Boolean(x));
      const res = await savePosQuickItemsApi(
        [...currentPeriodItemsToSave, ...otherPeriodQuickItems],
        activeBranchId
      );
      setQuickItems(res.items);
      setGridCols(modalCols);
      setGridRows(modalRows);
      setShowBestSellerModal(false);
      feedback.success(
        `چینش پرفروش‌ها ذخیره شد (${toPersianDigits(modalCols)}×${toPersianDigits(modalRows)} — ${toPersianDigits(currentPeriodItemsToSave.length)} کالا).`
      );
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره چینش پرفروش‌ها');
    } finally {
      setSavingBestSellers(false);
    }
  };

  const handleSuspendCart = async () => {
    if (cart.length === 0) return;
    if (saleDatePeriodError) {
      feedback.error(saleDatePeriodError);
      return;
    }
    try {
      await suspendPosInvoiceApi(
        activePeriodId,
        {
          id: suspendedInvoiceId || undefined,
          shiftId: openShift?.id || null,
          saleDate,
          isWalkIn,
          customerId: isWalkIn ? null : selectedCustomer?.id || null,
          customerName: isWalkIn ? 'مشتری عمومی' : selectedCustomer?.name || 'مشتری',
          customerPhone: isWalkIn ? (guestPhone.trim() || null) : ((selectedCustomer as any)?.phone || (selectedCustomer as any)?.mobile || null),
          warehouseId: activeWarehouseId,
          invoiceDiscountRial: invoiceDiscount,
          notes: invoiceNotes,
          lines: computedCart.lines.map(({ draft, baseStockQty, calcLine, unitCogs, lineCogs }) => ({
            lineId: draft.lineId,
            productId: draft.product.id,
            productCode: draft.product.code || draft.product.id,
            productName: draft.product.name,
            categoryId: draft.product.categoryId,
            saleMode: draft.saleMode,
            qty: draft.qty,
            baseStockQty,
            unit: draft.product.unit || 'عدد',
            unitPrice: draft.unitPrice,
            packagingCost: draft.packagingCost,
            lineGross: calcLine.lineGross,
            lineDiscount: calcLine.lineDiscount,
            allocatedInvoiceDiscount: calcLine.allocatedInvoiceDiscount,
            totalLineDiscount: calcLine.totalLineDiscount,
            vatStatus: calcLine.vatStatus,
            vatRatePercent: calcLine.vatRatePercent,
            taxableBase: calcLine.taxableBase,
            exemptBase: calcLine.exemptBase,
            vatAmount: calcLine.vatAmount,
            lineNet: calcLine.lineNet,
            unitCogsRial: unitCogs,
            lineCogsRial: lineCogs,
          })),
        },
        activeBranchId
      );
      feedback.success('فاکتور جاری با تاریخ و تخفیف انتخاب‌شده معلق شد.');
      resetCartSession();
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در معلق‌سازی فاکتور');
    }
  };

  const handleResumeSuspended = async (inv: PosInvoiceRecord): Promise<boolean> => {
    let target = inv;
    if (inv.isSummary || ((inv.lineCount ?? 0) > 0 && inv.lines.length === 0)) {
      try {
        target = await ensureFullInvoice(inv);
      } catch (err: any) {
        feedback.error(err?.message || 'خطا در دریافت اقلام فاکتور معلق');
        return false;
      }
    }
    const restored: CartLineDraft[] = target.lines.map((ln) => {
      const prod =
        (db.products || []).find((p) => p.id === ln.productId) ||
        ({
          id: ln.productId,
          code: ln.productCode,
          name: ln.productName,
          unit: (ln.unit as any) || 'عدد',
          salePrice: ln.unitPrice,
        } as Product);
      return {
        lineId: ln.lineId,
        product: prod,
        saleMode: ln.saleMode,
        qty: ln.qty,
        unitPrice: ln.unitPrice,
        packagingCost: ln.packagingCost,
        lineDiscount: ln.lineDiscount,
        note: ln.note || '',
      };
    });
    setCart(restored);
    setSuspendedInvoiceId(target.id);
    setSaleDate(target.saleDate || getTodayJalali());
    setIsWalkIn(target.isWalkIn);
    setCustomerId(target.customerId || '');
    setGuestPhone(target.customerPhone || '');
    setInvoiceDiscount(target.invoiceDiscountRial || 0);
    setInvoiceNotes(target.notes || '');
    setCheckoutKey(`pos-resume-${target.id}-${Date.now()}`);
    feedback.success(`فاکتور معلق ${target.invoiceNo} (تاریخ ${toPersianDigits(target.saleDate)}) بازیابی شد.`);
    return true;
  };

  const openPaymentModal = () => {
    if (cart.length === 0) {
      feedback.error('سبد خرید خالی است.');
      return;
    }
    if (saleDatePeriodError) {
      feedback.error(saleDatePeriodError);
      return;
    }
    if (!isWalkIn && !selectedCustomer) {
      feedback.error('لطفاً مشتری تعریف‌شده را انتخاب کنید یا حالت «مشتری عمومی» را بزنید.');
      return;
    }
    const defaultPos = db.posTerminals?.[0];
    setPayEntries([
      {
        method: 'pos',
        amountRial: computedCart.netTotal,
        posTerminalId: defaultPos?.id,
        posTerminalName: defaultPos ? `${defaultPos.pspName} (${defaultPos.terminalId})` : undefined,
        bankAccountId: defaultPos?.bankAccountId || db.bankAccounts?.[0]?.id,
        cashDrawerId: openShift?.cashDrawerId || db.cashDrawers?.[0]?.id || 'main-drawer',
      },
    ]);
    setCashTendered('');
    setShowPayModal(true);
  };

  const payAllocated = payEntries.reduce((s, p) => s + roundRial(p.amountRial || 0), 0);
  const payRemaining = computedCart.netTotal - payAllocated;
  const cashAssigned = payEntries
    .filter((p) => p.method === 'cash')
    .reduce((s, p) => s + roundRial(p.amountRial || 0), 0);
  const cashTenderedRial = cashAssigned > 0 ? roundRial(Number(cashTendered || 0)) : 0;
  const cashInsufficient = cashAssigned > 0 && cashTenderedRial < cashAssigned;
  const changeDue = cashAssigned > 0 ? Math.max(0, cashTenderedRial - cashAssigned) : 0;

  const handleFinalizeSale = async () => {
    if (payRemaining !== 0) {
      feedback.error('مجموع مبالغ روش‌های پرداخت باید دقیقاً برابر مبلغ قابل پرداخت باشد.');
      return;
    }
    const missingPosTerminal = payEntries.find((p) => p.method === 'pos' && roundRial(p.amountRial) > 0 && !p.posTerminalId);
    if (missingPosTerminal) {
      feedback.error('برای ردیف کارت‌خوان، انتخاب دستگاه پوز الزامی است (یا روش پرداخت آن ردیف را تغییر دهید).');
      return;
    }
    const missingChequeNo = payEntries.find((p) => p.method === 'cheque' && roundRial(p.amountRial) > 0 && !String(p.chequeNo || '').trim());
    if (missingChequeNo) {
      feedback.error('برای ردیف چک، وارد کردن شماره چک الزامی است.');
      return;
    }
    if (cashInsufficient) {
      feedback.error('وجه نقد دریافتی از مشتری نمی‌تواند کمتر از سهم پرداخت نقدی باشد.');
      return;
    }
    setSubmittingSale(true);
    try {
      const res = await finalizePosInvoiceApi(
        activePeriodId,
        {
          id: suspendedInvoiceId || undefined,
          idempotencyKey: checkoutKey,
          sourceKey: checkoutKey,
          shiftId: openShift?.id || null,
          saleDate,
          isWalkIn,
          customerId: isWalkIn ? null : selectedCustomer?.id || null,
          customerCode: isWalkIn ? null : selectedCustomer?.code || null,
          customerName: isWalkIn ? 'مشتری عمومی' : selectedCustomer?.name || 'مشتری',
          customerPhone: isWalkIn ? (guestPhone.trim() || null) : ((selectedCustomer as any)?.phone || (selectedCustomer as any)?.mobile || null),
          customerCreditLimit: !isWalkIn && selectedCustomer ? selectedCustomer.creditLimit ?? null : null,
          warehouseId: activeWarehouseId,
          warehouseName: activeWarehouseName,
          invoiceDiscountRial: invoiceDiscount,
          lines: computedCart.lines.map(({ draft, baseStockQty }) => ({
            lineId: draft.lineId,
            productId: draft.product.id,
            productCode: draft.product.code || draft.product.id,
            productName: draft.product.name,
            categoryId: draft.product.categoryId,
            saleMode: draft.saleMode,
            qty: draft.qty,
            baseStockQty,
            unit: draft.product.unit || 'عدد',
            unitPrice: draft.unitPrice,
            packagingCost: draft.packagingCost,
            lineDiscount: draft.lineDiscount,
            note: draft.note,
          })),
          payments: payEntries,
          cashReceivedRial: cashAssigned > 0 ? cashTenderedRial : 0,
          notes: invoiceNotes,
        },
        activeBranchId
      );
      if (res.alreadyExisted) {
        feedback.success(`این فاکتور پیش‌تر با شماره ${res.invoice.invoiceNo} ثبت شده بود (جلوگیری از ثبت تکراری).`);
      } else {
        feedback.success(
          `فاکتور ${res.invoice.invoiceNo} به تاریخ ${toPersianDigits(res.invoice.saleDate)} نهایی شد (سند فروش: ${res.invoice.saleVoucherNo || 'ثبت شد'}).`
        );
      }
      setShowPayModal(false);
      resetCartSession();
      setReceiptInvoice(res.invoice);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در نهایی‌سازی فاکتور فروش');
    } finally {
      setSubmittingSale(false);
    }
  };

  const handleOpenShift = async () => {
    const drawer = (db.cashDrawers || []).find((d) => d.id === openDrawerId);
    try {
      await openPosShiftApi(
        activePeriodId,
        {
          cashierId: currentUser?.id || 'cashier',
          cashierName: currentUser?.fullName || currentUser?.username || 'صندوقدار',
          cashDrawerId: openDrawerId,
          cashDrawerName: drawer?.name || 'صندوق اصلی',
          shiftDate: openShiftDate,
          openingCashRial: openingCash === '' ? undefined : Number(openingCash),
        },
        activeBranchId
      );
      feedback.success('شیفت صندوق با موفقیت باز شد.');
      setShowOpenShiftModal(false);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در باز کردن شیفت');
    }
  };

  const handleRecordShiftPayout = async () => {
    if (!openShift) return;
    try {
      await recordShiftCashPayoutApi(
        activePeriodId,
        openShift.id,
        {
          amountRial: Number(payoutAmount || 0),
          reason: payoutReason.trim(),
        },
        activeBranchId
      );
      feedback.success('برداشت/پرداخت نقدی در شیفت جاری ثبت شد و موجودی مورد انتظار بروزرسانی گردید.');
      setShowPayoutModal(false);
      setPayoutAmount('');
      setPayoutReason('');
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت برداشت نقدی شیفت');
    }
  };

  const handleCloseShift = async () => {
    if (!openShift) return;
    try {
      const res = await closePosShiftApi(
        activePeriodId,
        openShift.id,
        {
          countedCashRial: Number(countedCash || 0),
          handedOverCashRial: Number(handedOverCash || 0),
          notes: closeShiftNotes,
        },
        activeBranchId
      );
      feedback.success(
        `شیفت ${res.shift.shiftNo} بسته شد. اختلاف نقدی: ${formatWithCommas(res.shift.discrepancyRial || 0)} ریال`
      );
      setShowCloseShiftModal(false);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بستن شیفت');
    }
  };

  const openReverseModalFor = (inv: PosInvoiceRecord) => {
    const apply = (target: PosInvoiceRecord) => {
      setReverseTarget(target);
      setReverseAction(target.status === 'partially_returned' ? 'partial_return' : 'return');
      setReverseDate(getTodayJalali());
      setReverseReason('');
      setReverseDamaged(false);
      setReverseRefundMethod('auto');
      const initMap: Record<string, number> = {};
      for (const ln of target.lines) {
        initMap[ln.lineId] = 0;
      }
      setPartialQtyMap(initMap);
    };
    if (inv.isSummary || ((inv.lineCount ?? 0) > 0 && inv.lines.length === 0)) {
      void ensureFullInvoice(inv)
        .then(apply)
        .catch((err: any) => {
          feedback.error(err?.message || 'خطا در دریافت اقلام فاکتور برای مرجوعی/ابطال');
        });
      return;
    }
    apply(inv);
  };

  const handleReverseInvoice = async () => {
    if (!reverseTarget) return;
    try {
      const returnLines =
        reverseAction === 'partial_return'
          ? Object.entries(partialQtyMap)
              .filter(([, q]) => Number(q) > 0)
              .map(([lineId, q]) => ({ lineId, qty: Number(q), isDamagedWaste: reverseDamaged }))
          : undefined;
      if (reverseAction === 'partial_return' && (!returnLines || returnLines.length === 0)) {
        feedback.error('برای مرجوعی جزئی باید حداقل برای یک ردیف مقدار مرجوعی بزرگ‌تر از صفر وارد کنید.');
        return;
      }

      const res = await reversePosInvoiceApi(
        activePeriodId,
        reverseTarget.id,
        {
          action: reverseAction === 'partial_return' ? 'return' : reverseAction,
          returnMode: reverseAction === 'partial_return' ? 'partial' : 'full',
          reason: reverseReason,
          reversalDate: reverseDate,
          isDamagedWaste: reverseDamaged,
          returnLines,
          refundMethod: reverseRefundMethod === 'auto' ? undefined : reverseRefundMethod,
        },
        activeBranchId
      );
      // Automatically enqueue returned items into Daily Waste & Surplus (customer_return_waste, pending disposition)
      if (onUpdateDb && (reverseAction === 'return' || reverseAction === 'partial_return')) {
        const refNo = res.childReturnInvoice?.invoiceNo || reverseTarget.invoiceNo;
        const linesToQueue =
          reverseAction === 'partial_return' && returnLines
            ? returnLines
                .map((rl) => {
                  const orig = reverseTarget.lines.find((l) => l.lineId === rl.lineId);
                  if (!orig) return null;
                  const ratio = orig.qty > 0 ? orig.baseStockQty / orig.qty : 1;
                  return { orig, qty: Number((rl.qty * ratio).toFixed(4)) };
                })
                .filter((x): x is { orig: PosInvoiceRecord['lines'][number]; qty: number } => Boolean(x))
            : reverseTarget.lines.map((orig) => ({ orig, qty: orig.baseStockQty || orig.qty }));

        const nowIso = new Date().toISOString();
        const actorName = currentUser?.fullName || currentUser?.name || currentUser?.username || 'صندوقدار';
        let nextSurplus = [...(db.endOfDaySurplusRecords || [])];
        for (const item of linesToQueue) {
          if (item.qty <= 0) continue;
          const prod = (db.products || []).find((p) => p.id === item.orig.productId);
          const dept = prod
            ? resolveProductDepartmentForSurplus(prod, db.productCategories || [], db.departments || [], activePeriodId)
            : { departmentId: 'dept-general', departmentName: 'فروش / برگشت از فروش' };
          const unitCost = Number(item.orig.unitCogsRial || prod?.cogsPrice || prod?.approvedPrice || prod?.salePrice || 0);
          const newRec: EndOfDaySurplusRecord = {
            id: nextSimpleId(nextSurplus, 'endOfDaySurplusRecords'),
            periodId: activePeriodId,
            branchId: activeBranchId,
            productionDate: reverseDate || getTodayJalali(),
            recordedDate: getTodayJalali(),
            recordedAt: nowIso,
            recordedBy: actorName,
            productId: item.orig.productId,
            productName: item.orig.productName,
            productCode: item.orig.productCode || prod?.code || undefined,
            departmentId: dept.departmentId,
            departmentName: dept.departmentName,
            barcodeType: 'manual',
            recordedQty: item.qty,
            approvedQty: item.qty,
            unit: item.orig.unit || prod?.unit || 'عدد',
            notes: `برگشت از فروش فاکتور ${refNo}${reverseReason ? ` — ${reverseReason}` : ''}`,
            status: 'approved',
            approvedBy: actorName,
            approvedAt: nowIso,
            approvedDateShamsi: getTodayJalali(),
            sourceType: 'pos_return',
            sourceRefNo: refNo,
            sourceInvoiceId: reverseTarget.id,
            unitCostRial: Math.round(unitCost),
            totalCostRial: Math.round(unitCost * item.qty),
            costSource: item.orig.unitCogsRial > 0 ? 'kardex' : 'formula',
            wasteSurplusCategory: 'customer_return_waste',
            dispositionStatus: 'pending_disposition',
          };
          nextSurplus = [newRec, ...nextSurplus];
        }
        onUpdateDb({ ...db, endOfDaySurplusRecords: nextSurplus });
      }
      if (res.childReturnInvoice) {
        feedback.success(
          `مرجوعی جزئی با شماره ${res.childReturnInvoice.invoiceNo} ثبت و جهت تعیین تکلیف به بخش مازاد و ضایعات ارسال شد.`
        );
      } else {
        feedback.success(
          reverseAction === 'return'
            ? `مرجوعی فاکتور ${reverseTarget.invoiceNo} ثبت و کالاها جهت تعیین تکلیف به بخش مازاد و ضایعات اضافه شدند.`
            : `فاکتور ${reverseTarget.invoiceNo} با صدور اسناد برگشتی ابطال شد.`
        );
      }
      setReverseTarget(null);
      setReverseReason('');
      setReverseDamaged(false);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ابطال/مرجوعی فاکتور');
    }
  };

  return (
    <div className="space-y-4 pb-10 text-right font-sans" dir="rtl">
      {/* Header + Shift Status Strip */}
      {!embeddedMode ? (
      <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <ModuleHeader
          icon={<ShoppingCart className="w-5 h-5" />}
          title="صندوق فروش سریع (POS) و مدیریت شیفت"
          subtitle="صدور فاکتور با تاریخ قابل انتخاب در دوره فعال، پرداخت ترکیبی دقیق، انبار مشخص، مرجوعی کامل/جزئی و ثبت هم‌زمان دفترکل"
          periodName={activePeriodObj?.name || activePeriodId}
          recordCount={invoiceTotalCount || posReport?.totals?.finalizedCount || 0}
          recordLabel="فاکتور"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {openShift ? (
                <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs">
                  <Unlock className="w-3.5 h-3.5 text-emerald-500" />
                  <span className="font-bold text-emerald-700 dark:text-emerald-300">
                    شیفت باز: {openShift.shiftNo} ({openShift.cashDrawerName})
                  </span>
                  <span className="font-mono text-slate-600 dark:text-slate-300">
                    نقدی مورد انتظار: {formatWithCommas(openShift.expectedCashRial)}
                  </span>
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    icon={<Wallet className="w-3 h-3" />}
                    onClick={() => setShowPayoutModal(true)}
                  >
                    برداشت نقدی
                  </ErpButton>
                  <ErpButton
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      setCountedCash(String(openShift.expectedCashRial));
                      setHandedOverCash(String(openShift.expectedCashRial));
                      setShowCloseShiftModal(true);
                    }}
                  >
                    بستن شیفت
                  </ErpButton>
                </div>
              ) : (
                <ErpButton
                  variant="primary"
                  size="sm"
                  icon={<Lock className="w-3.5 h-3.5" />}
                  onClick={() => {
                    setOpeningCash(String(carryForwardHintRial));
                    setOpenShiftDate(getTodayJalali());
                    setShowOpenShiftModal(true);
                  }}
                >
                  باز کردن شیفت صندوق
                </ErpButton>
              )}
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
                onClick={() => void loadAll()}
              >
                بروزرسانی
              </ErpButton>
            </div>
          }
        />

        <div className="mt-3">
          <ModulePrimaryTabs
            activeId={tab}
            onChange={(id) => setTab(id as PosTab)}
            tabs={[
              { id: 'checkout', label: 'ثبت فروش سریع', icon: <ShoppingCart className="w-4 h-4" /> },
              {
                id: 'invoices',
                label: 'فاکتورها، مرجوعی و ابطال',
                icon: <Receipt className="w-4 h-4" />,
                badge: suspendedInvoices.length > 0 ? toPersianDigits(suspendedInvoices.length) : undefined,
              },
              { id: 'shifts', label: 'شیفت و بستن صندوق (صندوقدار)', icon: <Lock className="w-4 h-4" /> },
              { id: 'reports', label: 'گزارش‌های تحلیلی فروش', icon: <BarChart3 className="w-4 h-4" /> },
            ]}
          />
        </div>
      </div>
      ) : (tab === 'checkout' || tab === 'shifts') && (
        <div className="bg-white dark:bg-slate-900 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {openShift ? (
              <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs">
                <Unlock className="w-3.5 h-3.5 text-emerald-500" />
                <span className="font-bold text-emerald-700 dark:text-emerald-300">
                  شیفت باز: {openShift.shiftNo} ({openShift.cashDrawerName})
                </span>
                <span className="font-mono text-slate-600 dark:text-slate-300">
                  نقدی مورد انتظار: {formatWithCommas(openShift.expectedCashRial)}
                </span>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<Wallet className="w-3 h-3" />}
                  onClick={() => setShowPayoutModal(true)}
                >
                  برداشت نقدی
                </ErpButton>
                <ErpButton
                  variant="danger"
                  size="sm"
                  onClick={() => {
                    setCountedCash(String(openShift.expectedCashRial));
                    setHandedOverCash(String(openShift.expectedCashRial));
                    setShowCloseShiftModal(true);
                  }}
                >
                  بستن شیفت
                </ErpButton>
              </div>
            ) : (
              <ErpButton
                variant="primary"
                size="sm"
                icon={<Lock className="w-3.5 h-3.5" />}
                onClick={() => {
                  setOpeningCash(String(carryForwardHintRial));
                  setOpenShiftDate(getTodayJalali());
                  setShowOpenShiftModal(true);
                }}
              >
                باز کردن شیفت صندوق
              </ErpButton>
            )}
          </div>
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadAll()}
          >
            بروزرسانی
          </ErpButton>
        </div>
      )}

      {/* TAB 1: FAST CHECKOUT WORKSPACE — RTL: Product Picker on RIGHT (desktop-only, 5 cols, default 2-col grid) + Spacious Invoice Cart on LEFT (7 cols, full width on mobile) */}
      {tab === 'checkout' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* RIGHT PANEL (Desktop-only >= lg): TOP FULL-WIDTH BARCODE INPUT + TABS (BEST-SELLERS / SUSPENDED INVOICES) */}
          <div className="hidden lg:flex lg:flex-col lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-3.5 space-y-3 text-slate-100">
            {/* Full-Width Barcode / Global Product Search Input at the very top */}
            <div className="relative w-full">
              <Barcode className="w-4 h-4 text-sky-400 absolute right-3 top-3 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={handleBarcodeEnter}
                placeholder="اسکن بارکد یا جستجوی کد و نام کالا در کل محصولات (Enter برای افزودن سریع)..."
                className="w-full bg-slate-950 border border-slate-700 focus:border-sky-500 rounded-xl pr-10 pl-9 py-2.5 text-xs font-bold text-white outline-none transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  title="پاک کردن جستجو"
                  className="absolute left-2.5 top-2.5 text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Sub-Tabs Strip: Best-Sellers & Suspended Invoices + Layout Modal Trigger */}
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
              <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800">
                <button
                  type="button"
                  onClick={() => setRightPanelTab('bestsellers')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    rightPanelTab === 'bestsellers'
                      ? 'bg-sky-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Star className={`w-3.5 h-3.5 ${rightPanelTab === 'bestsellers' ? 'fill-amber-300 text-amber-300' : ''}`} />
                  <span>پرفروش‌ها</span>
                  {configuredBestSellers.length > 0 && (
                    <span className="px-1.5 py-0.2 rounded-md text-[10px] font-mono bg-slate-900/60">
                      {toPersianDigits(configuredBestSellers.length)}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setRightPanelTab('suspended')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    rightPanelTab === 'suspended'
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <PauseCircle className="w-3.5 h-3.5" />
                  <span>فاکتورهای معلق</span>
                  {suspendedInvoices.length > 0 && (
                    <span className="px-1.5 py-0.2 rounded-md text-[10px] font-mono bg-slate-950/60 text-amber-200">
                      {toPersianDigits(suspendedInvoices.length)}
                    </span>
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={openBestSellerLayoutModal}
                title="تنظیم تعداد ستون، ردیف و انتساب کالا به هر خانه پرفروش"
                className="h-8 px-2.5 rounded-xl bg-slate-950 border border-slate-700 hover:border-sky-500 text-[11px] font-bold text-slate-200 hover:text-sky-300 inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
                <span>تنظیم پرفروش‌ها</span>
              </button>
            </div>

            {/* Active Search Results Across ALL Products (works immediately regardless of active tab) */}
            {searchQuery.trim() ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-slate-400 px-0.5">
                  <span>نتایج جستجو در کل کالاها ({toPersianDigits(filteredProducts.length)} مورد)</span>
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="text-sky-400 hover:underline font-bold cursor-pointer"
                  >
                    بازگشت به پرفروش‌ها
                  </button>
                </div>
                {filteredProducts.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                    کالایی با این نام، کد یا بارکد یافت نشد.
                  </div>
                ) : (
                  <div
                    className={`grid gap-2 max-h-[64vh] overflow-y-auto pl-0.5 ${
                      gridCols === 1
                        ? 'grid-cols-1'
                        : gridCols === 3
                          ? 'grid-cols-3'
                          : gridCols === 4
                            ? 'grid-cols-4'
                            : 'grid-cols-2'
                    }`}
                  >
                    {filteredProducts.slice(0, 40).map((p) => {
                      const price = roundRial(p.approvedPrice || p.salePrice || 0);
                      return (
                        <button
                          type="button"
                          key={p.id}
                          onClick={() => {
                            addProductToCart(p);
                            setSearchQuery('');
                          }}
                          className="text-right cursor-pointer select-none rounded-xl border p-2.5 transition-all flex flex-col justify-between min-h-[76px] active:scale-[0.98] bg-slate-950/80 border-slate-800 hover:border-sky-500"
                        >
                          <div className="text-xs font-black text-white leading-snug line-clamp-2">{p.name}</div>
                          <div className="pt-2 w-full flex items-baseline justify-between gap-1 text-[11px] tabular-nums">
                            <span className="font-mono font-black text-emerald-300">{formatWithCommas(price)}</span>
                            <span className="text-[10px] text-slate-400 truncate">{p.unit || 'عدد'}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : rightPanelTab === 'bestsellers' ? (
              /* TAB A: CONFIGURED BEST-SELLERS GRID */
              configuredBestSellers.length === 0 ? (
                <div className="py-12 px-4 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-xl space-y-3">
                  <div className="font-bold text-slate-300">هنوز کالای پرفروشی برای این صندوق تنظیم نشده است.</div>
                  <div className="text-[11px] text-slate-500">
                    ابعاد جدول ({toPersianDigits(gridCols)} ستون × {toPersianDigits(gridRows)} ردیف) را تنظیم کرده و کالاهای پرفروش را به هر خانه اختصاص دهید.
                  </div>
                  <ErpButton
                    variant="primary"
                    size="sm"
                    icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                    onClick={openBestSellerLayoutModal}
                  >
                    تنظیم چینش پرفروش‌ها
                  </ErpButton>
                </div>
              ) : (
                <div
                  className={`grid gap-2 max-h-[64vh] overflow-y-auto pl-0.5 ${
                    gridCols === 1
                      ? 'grid-cols-1'
                      : gridCols === 3
                        ? 'grid-cols-3'
                        : gridCols === 4
                          ? 'grid-cols-4'
                          : 'grid-cols-2'
                  }`}
                >
                  {configuredBestSellers.map((p) => {
                    const price = roundRial(p.approvedPrice || p.salePrice || 0);
                    return (
                      <button
                        type="button"
                        key={p.id}
                        onClick={() => addProductToCart(p)}
                        className="text-right cursor-pointer select-none rounded-xl border p-2.5 transition-all flex flex-col justify-between min-h-[78px] active:scale-[0.98] bg-slate-950 border-amber-500/35 hover:border-sky-400"
                      >
                        <div className="flex items-start justify-between gap-1 w-full">
                          <span className="text-xs font-black text-white leading-snug line-clamp-2">{p.name}</span>
                          <Star className="w-3.5 h-3.5 text-amber-400 fill-amber-400 shrink-0 mt-0.5" />
                        </div>
                        <div className="pt-2 w-full flex items-baseline justify-between gap-1 text-[11px] tabular-nums">
                          <span className="font-mono font-black text-emerald-300">{formatWithCommas(price)}</span>
                          <span className="text-[10px] text-slate-400 truncate">{p.unit || 'عدد'}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )
            ) : (
              /* TAB B: SUSPENDED INVOICES WITH ONE-CLICK RESUME */
              <div className="space-y-2 max-h-[64vh] overflow-y-auto pl-0.5">
                {suspendedInvoices.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                    هیچ فاکتور معلقی برای بازگشت وجود ندارد.
                  </div>
                ) : (
                  suspendedInvoices.map((inv) => (
                    <div
                      key={inv.id}
                      className="rounded-xl border border-amber-500/30 bg-slate-950 p-3 flex items-center justify-between gap-2 hover:border-amber-400/60 transition-colors"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-black text-xs text-amber-300">{inv.invoiceNo}</span>
                          <span className="text-[10.5px] text-slate-400">{toPersianDigits(inv.saleDate)}</span>
                        </div>
                        <div className="text-xs font-bold text-white truncate">
                          {inv.customerName}
                          {inv.customerPhone ? (
                            <span className="mr-1.5 text-[11px] font-mono text-emerald-300" dir="ltr">
                              ({toPersianDigits(inv.customerPhone)})
                            </span>
                          ) : null}
                        </div>
                        <div className="text-[11px] text-slate-400 tabular-nums">
                          {toPersianDigits(inv.lineCount ?? inv.lines.length)} قلم · جمع خالص:{' '}
                          <strong className="font-mono text-emerald-300">{formatWithCommas(inv.netTotal)} ریال</strong>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void handleResumeSuspended(inv).then((ok) => {
                            if (ok) setRightPanelTab('bestsellers');
                          });
                        }}
                        className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer transition-colors"
                      >
                        <PlayCircle className="w-3.5 h-3.5" />
                        <span>بازگشت به فاکتور</span>
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>

          {/* LEFT PANEL (Desktop 7 cols, Mobile Full Width): CLEAN & SPACIOUS INVOICE WORKSPACE */}
          <div className="col-span-1 lg:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl p-3.5 sm:p-4 space-y-3 text-slate-100 sticky top-3">
            {/* Mobile-only Fast Barcode & Quick Product Dropdown (since product card grid is desktop-only) */}
            <div className="lg:hidden relative">
              <div className="relative">
                <Search className="w-4 h-4 text-sky-400 absolute right-3 top-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={mobileSearchQuery}
                  onChange={(e) => setMobileSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && mobileSearchSuggestions[0]) {
                      addProductToCart(mobileSearchSuggestions[0]);
                      setMobileSearchQuery('');
                    }
                  }}
                  placeholder="اسکن بارکد یا جستجوی سریع کالا برای افزودن به فاکتور..."
                  className="w-full bg-slate-950 border border-slate-700 focus:border-sky-500 rounded-xl pr-9 pl-8 py-2.5 text-xs text-white outline-none"
                />
                {mobileSearchQuery && (
                  <button
                    type="button"
                    onClick={() => setMobileSearchQuery('')}
                    className="absolute left-2.5 top-2.5 text-slate-400 hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              {mobileSearchSuggestions.length > 0 && (
                <div className="absolute z-30 left-0 right-0 mt-1 rounded-xl bg-slate-950 border border-slate-700 shadow-2xl divide-y divide-slate-800 max-h-60 overflow-y-auto">
                  {mobileSearchSuggestions.map((p) => (
                    <button
                      type="button"
                      key={p.id}
                      onClick={() => {
                        addProductToCart(p);
                        setMobileSearchQuery('');
                      }}
                      className="w-full px-3 py-2.5 flex items-center justify-between gap-2 text-right hover:bg-slate-900 text-xs cursor-pointer"
                    >
                      <span className="font-bold text-white truncate">{p.name}</span>
                      <span className="font-mono font-black text-emerald-300 shrink-0">
                        {formatWithCommas(roundRial(p.approvedPrice || p.salePrice || 0))} ریال
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Compact Single-Bar Invoice Meta: Date + Customer Mode + Optional Guest Mobile */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setIsWalkIn(true);
                      setCustomerId('');
                    }}
                    className={`px-2.5 py-1.5 rounded-lg font-bold cursor-pointer ${
                      isWalkIn ? 'bg-sky-600 text-white' : 'bg-slate-900 text-slate-400 border border-slate-800'
                    }`}
                  >
                    مشتری عمومی
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsWalkIn(false)}
                    className={`px-2.5 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 cursor-pointer ${
                      !isWalkIn ? 'bg-sky-600 text-white' : 'bg-slate-900 text-slate-400 border border-slate-800'
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    مشتری پرونده‌دار
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <div className="w-36">
                    <ShamsiDatePicker value={saleDate} onChange={setSaleDate} />
                  </div>
                </div>
              </div>

              {isWalkIn ? (
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <Phone className="w-3.5 h-3.5 text-emerald-400 absolute right-2.5 top-2.5 pointer-events-none" />
                    <input
                      type="tel"
                      dir="ltr"
                      value={guestPhone}
                      onChange={(e) => setGuestPhone(e.target.value)}
                      placeholder="شماره موبایل مشتری (اختیاری — بدون نیاز به ثبت در لیست مشتریان)"
                      className="w-full bg-slate-900 border border-slate-800 focus:border-sky-500 rounded-lg pr-8 pl-3 py-1.5 text-xs font-mono text-white text-right outline-none placeholder:text-right placeholder:font-sans"
                    />
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <SearchableSelect
                    variant="dark"
                    className="flex-1 min-w-[200px]"
                    value={customerId}
                    onChange={setCustomerId}
                    placeholder="-- انتخاب مشتری تعریف‌شده --"
                    searchPlaceholder="جستجوی نام یا موبایل مشتری..."
                    options={[
                      { value: '', label: '-- انتخاب مشتری تعریف‌شده --' },
                      ...(db.customers || []).map((c) => ({
                        value: c.id,
                        label: `${c.name}${c.creditLimit ? ` (سقف: ${formatWithCommas(c.creditLimit)})` : ''}`,
                        searchText: `${c.name} ${c.phone || ''}`,
                      })),
                    ]}
                  />
                  {selectedCustomer && (
                    <div className="flex items-center gap-3 text-[11px] tabular-nums">
                      <span className="text-slate-400">
                        نسیه باز: <strong className="text-amber-300 font-mono">{formatWithCommas(selectedCustomerOpenCredit)}</strong>
                      </span>
                      <span className="text-slate-400">
                        سقف: <strong className="text-emerald-300 font-mono">{formatWithCommas(selectedCustomer.creditLimit || 0)}</strong>
                      </span>
                    </div>
                  )}
                </div>
              )}

              {saleDatePeriodError && (
                <div className="text-[11px] text-rose-300 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{saleDatePeriodError}</span>
                </div>
              )}
            </div>

            {/* Mobile-only Suspended quick resume bar (Desktop uses the right panel 'فاکتورهای معلق' tab) */}
            {suspendedInvoices.length > 0 && (
              <div className="lg:hidden bg-amber-500/10 border border-amber-500/30 rounded-xl px-2.5 py-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="font-bold text-amber-300">فاکتورهای معلق:</span>
                {suspendedInvoices.map((inv) => (
                  <button
                    key={inv.id}
                    type="button"
                    onClick={() => handleResumeSuspended(inv)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 border border-amber-500/40 text-amber-200 hover:bg-amber-500/20 cursor-pointer"
                  >
                    <PlayCircle className="w-3 h-3" />
                    <span>
                      {inv.invoiceNo} ({inv.customerPhone || inv.customerName})
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* Spacious Professional Invoice Lines Table */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 overflow-hidden">
              <div className="overflow-x-auto max-h-[44vh] overflow-y-auto">
                <table className="w-full text-xs text-right border-collapse tabular-nums">
                  <thead className="bg-slate-950 text-slate-400 border-b border-slate-800 sticky top-0 z-10">
                    <tr>
                      <th className="py-2 px-2.5 w-8 text-center">#</th>
                      <th className="py-2 px-2.5">شرح کالا و فی (ریال)</th>
                      <th className="py-2 px-2.5 text-center">مقدار / واحد</th>
                      <th className="py-2 px-2.5 text-center hidden sm:table-cell">تخفیف / بسته‌بندی</th>
                      <th className="py-2 px-2.5 text-left">جمع خالص (ریال)</th>
                      <th className="py-2 px-2 w-8 text-center"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {computedCart.lines.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-12 text-center text-slate-500">
                          کالا را از لیست سمت راست انتخاب کنید یا بارکد را اسکن نمایید.
                        </td>
                      </tr>
                    ) : (
                      computedCart.lines.map(({ draft, calcLine }, idx) => (
                        <tr key={draft.lineId} className="hover:bg-slate-900/60">
                          <td className="py-2 px-2 text-center font-mono text-slate-500">
                            {toPersianDigits(idx + 1)}
                          </td>
                          <td className="py-2 px-2.5 min-w-[140px]">
                            <div className="font-bold text-white leading-snug">{draft.product.name}</div>
                            <div className="text-[10.5px] text-slate-400 font-mono">
                              فی: {formatWithCommas(draft.unitPrice)}
                              {calcLine.vatAmount > 0 ? ` · VAT: ${formatWithCommas(calcLine.vatAmount)}` : ''}
                            </div>
                            {calcLine.blockReason && (
                              <div className="text-[10px] text-amber-300 flex items-center gap-1 mt-0.5">
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                <span>{calcLine.blockReason}</span>
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2">
                            <div className="flex items-center justify-center gap-1.5">
                              <input
                                type="number"
                                step="0.05"
                                min="0.01"
                                value={draft.qty}
                                onChange={(e) =>
                                  setCart((prev) =>
                                    prev.map((x) =>
                                      x.lineId === draft.lineId
                                        ? { ...x, qty: Math.max(0.01, Number(e.target.value || 0)) }
                                        : x
                                    )
                                  )
                                }
                                className="w-16 text-center bg-slate-900 border border-slate-700 focus:border-sky-500 rounded-lg py-1 font-mono font-bold text-white outline-none"
                              />
                              <span className="px-2 py-1 rounded-lg bg-slate-900/90 border border-slate-800 text-[11px] font-bold text-slate-300 select-none shrink-0">
                                {draft.product.unit || 'عدد'}
                              </span>
                            </div>
                          </td>
                          <td className="py-2 px-2 hidden sm:table-cell">
                            <div className="flex items-center justify-center gap-1">
                              <RialInput
                                hideZero
                                placeholder="تخفیف"
                                title="تخفیف ردیف (ریال)"
                                value={draft.lineDiscount}
                                onValueChange={(num) =>
                                  setCart((prev) =>
                                    prev.map((x) =>
                                      x.lineId === draft.lineId
                                        ? { ...x, lineDiscount: Math.max(0, roundRial(num)) }
                                        : x
                                    )
                                  )
                                }
                                className="w-24 bg-slate-900 border border-slate-800 rounded px-1.5 py-0.5 font-mono text-[11px] text-white text-left"
                              />
                              <RialInput
                                hideZero
                                placeholder="بسته‌بندی"
                                title="هزینه بسته‌بندی (ریال)"
                                value={draft.packagingCost}
                                onValueChange={(num) =>
                                  setCart((prev) =>
                                    prev.map((x) =>
                                      x.lineId === draft.lineId
                                        ? { ...x, packagingCost: Math.max(0, roundRial(num)) }
                                        : x
                                    )
                                  )
                                }
                                className="w-24 bg-slate-900 border border-slate-800 rounded px-1.5 py-0.5 font-mono text-[11px] text-white text-left"
                              />
                            </div>
                          </td>
                          <td className="py-2 px-2.5 text-left font-mono font-black text-emerald-300 whitespace-nowrap">
                            {formatWithCommas(calcLine.lineNet)}
                          </td>
                          <td className="py-2 px-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => setCart((prev) => prev.filter((x) => x.lineId !== draft.lineId))}
                              className="text-rose-400 hover:text-rose-300 p-1 cursor-pointer"
                              title="حذف ردیف"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Clean Totals & Quick Checkout Footer */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2 text-xs tabular-nums">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-center text-[11px] text-slate-400">
                <div className="flex items-center justify-between sm:justify-start gap-2">
                  <span>جمع ناخالص ({toPersianDigits(computedCart.lines.length)} قلم):</span>
                  <strong className="font-mono text-slate-200">{formatWithCommas(computedCart.grossTotal)}</strong>
                </div>
                <div className="flex items-center justify-between sm:justify-center gap-2">
                  <span>تخفیف کل:</span>
                  <RialInput
                    hideZero
                    value={invoiceDiscount}
                    placeholder="0"
                    onValueChange={(num) => setInvoiceDiscount(Math.max(0, roundRial(num)))}
                    className="w-28 text-left bg-slate-900 border border-slate-700 rounded-lg px-2 py-0.5 font-mono text-white"
                  />
                </div>
                <div className="flex items-center justify-between sm:justify-end gap-2">
                  <span>مالیات (VAT):</span>
                  <strong className="font-mono text-amber-300">{formatWithCommas(computedCart.vatTotal)} ریال</strong>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
                <div>
                  <span className="text-[11px] text-slate-400 block">مبلغ قابل پرداخت</span>
                  <span className="text-xl font-black font-mono text-emerald-400">
                    {formatWithCommas(computedCart.netTotal)} <span className="text-xs font-sans font-bold text-slate-400">ریال</span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {cart.length > 0 && (
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      onClick={resetCartSession}
                    >
                      پاک کردن
                    </ErpButton>
                  )}
                  <ErpButton
                    variant="secondary"
                    size="md"
                    icon={<PauseCircle className="w-4 h-4" />}
                    disabled={cart.length === 0 || Boolean(saleDatePeriodError)}
                    onClick={handleSuspendCart}
                  >
                    معلق‌سازی
                  </ErpButton>
                  <ErpButton
                    variant="primary"
                    size="md"
                    icon={<CreditCard className="w-4 h-4" />}
                    disabled={cart.length === 0 || computedCart.blockers.length > 0}
                    onClick={openPaymentModal}
                  >
                    تسویه و ثبت نهایی
                  </ErpButton>
                </div>
              </div>
            </div>

            {computedCart.blockers.length > 0 && (
              <div className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-2.5 space-y-1 text-[11px] text-rose-200">
                {computedCart.blockers.slice(0, 3).map((b, i) => (
                  <div key={i} className="flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                    <span>{b}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: INVOICES LIST, PRINT, VOID & FULL/PARTIAL RETURN */}
      {tab === 'invoices' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden text-slate-100 space-y-2">
          {selectedPosInvIds.size > 0 && canManagePos && (
            <div className="m-3 mb-0 p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/35 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-indigo-200">
                {toPersianDigits(selectedPosInvIds.size)} فاکتور فروش انتخاب شده:
              </span>
              <div className="flex flex-wrap gap-1.5">
                <ErpButton
                  variant="primary"
                  size="sm"
                  disabled={posBulkBusy}
                  onClick={async () => {
                    setPosBulkBusy(true);
                    try {
                      const res = await bulkPosInvoicesApi(
                        activePeriodId,
                        { action: 'post_gl', invoiceIds: Array.from(selectedPosInvIds) },
                        activeBranchId
                      );
                      setPosBulkReport({ succeeded: res.report.succeeded, failed: res.report.failed, results: res.report.results });
                      setSelectedPosInvIds(new Set());
                      feedback.success(`صدور سند دسته‌جمعی: ${toPersianDigits(res.report.succeeded)} موفق · ${toPersianDigits(res.report.failed)} خطا`);
                      await loadAll();
                    } catch (err: any) {
                      feedback.error(err?.message || 'خطا در صدور سند گروهی');
                    } finally {
                      setPosBulkBusy(false);
                    }
                  }}
                >
                  صدور سند حسابداری دسته‌جمعی
                </ErpButton>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  disabled={posBulkBusy}
                  onClick={async () => {
                    setPosBulkBusy(true);
                    try {
                      const res = await bulkPosInvoicesApi(
                        activePeriodId,
                        { action: 'return', invoiceIds: Array.from(selectedPosInvIds), reason: 'برگشت/مرجوعی دسته‌جمعی از جدول فاکتور فروش' },
                        activeBranchId
                      );
                      setPosBulkReport({ succeeded: res.report.succeeded, failed: res.report.failed, results: res.report.results });
                      setSelectedPosInvIds(new Set());
                      feedback.success(`برگشت سند دسته‌جمعی: ${toPersianDigits(res.report.succeeded)} موفق · ${toPersianDigits(res.report.failed)} خطا`);
                      await loadAll();
                    } catch (err: any) {
                      feedback.error(err?.message || 'خطا در برگشت گروهی فاکتورها');
                    } finally {
                      setPosBulkBusy(false);
                    }
                  }}
                >
                  برگشت سند (مرجوعی) دسته‌جمعی
                </ErpButton>
                <ErpButton
                  variant="danger"
                  size="sm"
                  disabled={posBulkBusy}
                  onClick={async () => {
                    setPosBulkBusy(true);
                    try {
                      const res = await bulkPosInvoicesApi(
                        activePeriodId,
                        { action: 'void', invoiceIds: Array.from(selectedPosInvIds), reason: 'ابطال دسته‌جمعی از جدول فاکتور فروش' },
                        activeBranchId
                      );
                      setPosBulkReport({ succeeded: res.report.succeeded, failed: res.report.failed, results: res.report.results });
                      setSelectedPosInvIds(new Set());
                      feedback.success(`ابطال دسته‌جمعی: ${toPersianDigits(res.report.succeeded)} موفق · ${toPersianDigits(res.report.failed)} خطا`);
                      await loadAll();
                    } catch (err: any) {
                      feedback.error(err?.message || 'خطا در ابطال گروهی فاکتورها');
                    } finally {
                      setPosBulkBusy(false);
                    }
                  }}
                >
                  ابطال (حذف حسابداری) دسته‌جمعی
                </ErpButton>
                <ErpButton variant="secondary" size="sm" onClick={() => setSelectedPosInvIds(new Set())}>
                  لغو
                </ErpButton>
              </div>
            </div>
          )}
          {posBulkReport && (
            <div className="mx-3 p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs space-y-1">
              <div className="flex justify-between font-bold text-slate-200">
                <span>
                  نتیجه عملیات گروهی صندوق: {toPersianDigits(posBulkReport.succeeded)} موفق · {toPersianDigits(posBulkReport.failed)} خطا
                </span>
                <button type="button" onClick={() => setPosBulkReport(null)} className="text-slate-400 hover:text-white cursor-pointer">
                  بستن
                </button>
              </div>
              {posBulkReport.results.filter((r) => !r.ok).map((r) => (
                <div key={r.id} className="text-rose-400 text-[11px]">
                  {r.docNo || r.id}: {r.error}
                </div>
              ))}
            </div>
          )}
          <div className="p-3 pb-0 space-y-2.5">
            {/* Multi-Channel Filter Strip + Unified Rebuild Action */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-slate-400 ml-1">منبع:</span>
                {([
                  { id: 'all', label: 'همه' },
                  { id: 'erp', label: 'ERP' },
                  { id: 'sepidar', label: 'سپیدار' },
                  { id: 'erp_pos', label: 'صندوق ERP' },
                  { id: 'online_store', label: 'فروشگاه آنلاین' },
                ] as const).map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      setInvoiceSourceFilter(ch.id);
                      setInvoicePage(1);
                    }}
                    className={`px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-all cursor-pointer ${
                      invoiceSourceFilter === ch.id
                        ? 'bg-sky-600 text-white border-sky-500 shadow-sm'
                        : 'bg-slate-950/70 text-slate-300 border-slate-800 hover:border-slate-600'
                    }`}
                  >
                    {ch.label}
                  </button>
                ))}
                <select
                  value={invoiceStatusFilter}
                  onChange={(e) => {
                    setInvoiceStatusFilter(e.target.value);
                    setInvoicePage(1);
                  }}
                  className="bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-slate-200 outline-none focus:border-sky-500"
                >
                  <option value="all">همه وضعیت‌ها</option>
                  <option value="finalized">نهایی</option>
                  <option value="partially_returned">مرجوعی جزئی</option>
                  <option value="returned">مرجوع‌شده</option>
                  <option value="voided">ابطال‌شده</option>
                  <option value="suspended">معلق</option>
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <ErpButton
                  variant="secondary"
                  size="sm"
                  disabled={rebuildingProjections}
                  icon={<Database className={`w-3.5 h-3.5 ${rebuildingProjections ? 'animate-spin' : ''}`} />}
                  onClick={() => void handleRebuildUnifiedProjections()}
                >
                  {rebuildingProjections ? 'در حال یکپارچه‌سازی...' : 'بازسازی یکپارچه آمار فروش و COGS'}
                </ErpButton>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
                  onClick={() => void loadAll()}
                >
                  بروزرسانی
                </ErpButton>
              </div>
            </div>

            {/* Date Filter Bar (matching Sepidar Documents style: Today default, Current Month, Single Day, Range, All) */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
                  <Calendar className="w-4 h-4 text-sky-400" />
                  <span>فیلتر تاریخ:</span>
                </div>

                <select
                  value={invoiceDateFilterMode}
                  onChange={(e) => {
                    const next = e.target.value as InvoiceDateFilterMode;
                    setInvoiceDateFilterMode(next);
                    setInvoicePage(1);
                    if (next === 'single' && !invoiceSingleJalali) {
                      setInvoiceSingleJalali(getTodayJalali());
                    }
                  }}
                  className="h-9 px-3 rounded-xl border border-slate-700 bg-slate-950 text-xs font-bold text-slate-100 outline-none focus:border-sky-500"
                >
                  <option value="today">امروز</option>
                  <option value="current_month">ماه جاری</option>
                  <option value="single">یک روز مشخص (شمسی)</option>
                  <option value="range">بازه تاریخ (از ... تا ...)</option>
                  <option value="all">همه زمان‌ها</option>
                </select>

                {invoiceDateFilterMode === 'single' && (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      dir="ltr"
                      value={invoiceSingleJalali}
                      onChange={(e) => {
                        setInvoiceSingleJalali(e.target.value);
                        setInvoicePage(1);
                      }}
                      placeholder="1405/01/15"
                      className="h-9 w-28 px-2.5 rounded-xl border border-slate-700 bg-slate-950 text-xs font-mono font-bold text-center text-slate-100 outline-none focus:border-sky-500"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setInvoiceSingleJalali(getTodayJalali());
                        setInvoicePage(1);
                      }}
                      className="h-9 px-2.5 rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-bold text-slate-200 cursor-pointer"
                    >
                      امروز
                    </button>
                  </div>
                )}

                {invoiceDateFilterMode === 'range' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-400">از:</span>
                    <input
                      type="text"
                      dir="ltr"
                      value={invoiceRangeFrom}
                      onChange={(e) => {
                        setInvoiceRangeFrom(e.target.value);
                        setInvoicePage(1);
                      }}
                      placeholder="1405/01/01"
                      className="h-9 w-28 px-2.5 rounded-xl border border-slate-700 bg-slate-950 text-xs font-mono font-bold text-center text-slate-100 outline-none focus:border-sky-500"
                    />
                    <span className="text-[11px] text-slate-400">تا:</span>
                    <input
                      type="text"
                      dir="ltr"
                      value={invoiceRangeTo}
                      onChange={(e) => {
                        setInvoiceRangeTo(e.target.value);
                        setInvoicePage(1);
                      }}
                      placeholder="1405/01/31"
                      className="h-9 w-28 px-2.5 rounded-xl border border-slate-700 bg-slate-950 text-xs font-mono font-bold text-center text-slate-100 outline-none focus:border-sky-500"
                    />
                  </div>
                )}
              </div>

              {invoiceDateFilterMode !== 'all' && (
                <div className="flex items-center gap-2 text-xs">
                  {activeInvoiceDateFilter.label && (
                    <span className="font-bold text-sky-400">
                      بازه فعال: {activeInvoiceDateFilter.label}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setInvoiceDateFilterMode('all');
                      setInvoiceRangeFrom('');
                      setInvoiceRangeTo('');
                      setInvoicePage(1);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-400 hover:text-slate-100 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    نمایش همه
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={invoiceSearchQuery}
                  onChange={(e) => {
                    setInvoiceSearchQuery(e.target.value);
                    setInvoicePage(1);
                  }}
                  placeholder="جستجو با شماره فاکتور، نام مشتری، موبایل یا شماره دریافت..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl pr-8 pl-3 py-1.5 text-xs text-white outline-none focus:border-sky-500"
                />
              </div>
              <span className="text-[11px] text-slate-400 inline-flex items-center gap-2">
                {invoicesLoading && (
                  <RefreshCw className="w-3.5 h-3.5 text-sky-400 animate-spin" />
                )}
                <span>
                  نمایش {toPersianDigits(filteredInvoicesList.length)} از {toPersianDigits(invoiceTotalCount || filteredInvoicesList.length)} فاکتور (صفحه {toPersianDigits(invoicePage)})
                </span>
              </span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse tabular-nums">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3 w-8 text-center">
                    <input
                      type="checkbox"
                      checked={filteredInvoicesList.length > 0 && filteredInvoicesList.every((inv) => selectedPosInvIds.has(inv.id))}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedPosInvIds(new Set(filteredInvoicesList.map((i) => i.id)));
                        else setSelectedPosInvIds(new Set());
                      }}
                    />
                  </th>
                  <th className="p-3">شماره فاکتور / منبع</th>
                  <th className="p-3">تاریخ فروش / ساعت</th>
                  <th className="p-3">مشتری / موبایل</th>
                  <th className="p-3">مبلغ کل (ریال)</th>
                  <th className="p-3">مالیات</th>
                  <th className="p-3">نسیه باز</th>
                  <th className="p-3">اسناد رسمی (فروش / دریافت / COGS / خروج انبار)</th>
                  <th className="p-3">وضعیت</th>
                  <th className="p-3">عملیات</th>
                </tr>
              </thead>
              <tbody className={`divide-y divide-slate-800/70 transition-opacity ${invoicesLoading ? 'opacity-60' : 'opacity-100'}`}>
                {filteredInvoicesList.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="p-8 text-center text-slate-500">
                      هنوز فاکتور فروشی مطابق فیلتر ثبت یا همگام‌سازی نشده است.
                    </td>
                  </tr>
                ) : (
                  filteredInvoicesList.map((inv) => {
                    const src = inv.sourceSystem || 'erp_pos';
                    const srcLabel = inv.sourceLabel || (src === 'sepidar' ? 'سپیدار' : src === 'online_store' ? 'فروشگاه آنلاین' : 'صندوق ERP');
                    const srcBadgeCls =
                      src === 'sepidar'
                        ? 'bg-cyan-500/15 border-cyan-500/35 text-cyan-300'
                        : src === 'online_store'
                          ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                          : 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300';
                    const whPosted = Boolean(inv.warehouseExitPosted);
                    return (
                    <tr key={inv.id} className="hover:bg-slate-800/30">
                      <td className="p-3 text-center">
                        <input
                          type="checkbox"
                          checked={selectedPosInvIds.has(inv.id)}
                          onChange={(e) => {
                            const next = new Set(selectedPosInvIds);
                            if (e.target.checked) next.add(inv.id);
                            else next.delete(inv.id);
                            setSelectedPosInvIds(next);
                          }}
                        />
                      </td>
                      <td className="p-3">
                        <div className="font-mono font-bold text-sky-300">{inv.invoiceNo}</div>
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${srcBadgeCls}`}>
                            {srcLabel}
                          </span>
                          {inv.isReturnDoc && (
                            <span className="px-1.5 py-0.5 rounded border text-[10px] font-bold bg-rose-500/15 border-rose-500/35 text-rose-300">
                              برگشت از فروش
                            </span>
                          )}
                          {inv.parentInvoiceId && (
                            <span className="text-[10px] text-amber-300 font-bold">مرجوعی جزئی</span>
                          )}
                        </div>
                      </td>
                      <td className="p-3">
                        <div className="font-mono">{toPersianDigits(inv.saleDate)}</div>
                        <div className="text-[10.5px] font-mono text-slate-400">{toPersianDigits(inv.saleTime || '—')}</div>
                      </td>
                      <td className="p-3">
                        <div className="font-bold text-white">{inv.customerName}</div>
                        {inv.customerPhone && (
                          <div className="text-[10.5px] font-mono text-emerald-400" dir="ltr">
                            {toPersianDigits(inv.customerPhone)}
                          </div>
                        )}
                      </td>
                      <td className={`p-3 font-mono font-bold ${inv.isReturnDoc ? 'text-rose-300' : 'text-emerald-300'}`}>
                        {inv.isReturnDoc ? '-' : ''}{formatWithCommas(inv.netTotal)}
                      </td>
                      <td className="p-3 font-mono text-amber-300">{formatWithCommas(inv.vatTotal)}</td>
                      <td className="p-3 font-mono text-rose-300">{formatWithCommas(inv.creditBalanceRial)}</td>
                      <td className="p-3">
                        <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                          <span
                            className={`px-1.5 py-0.5 rounded border ${
                              inv.saleVoucherNo
                                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                                : 'bg-slate-800 border-slate-700 text-slate-400'
                            }`}
                          >
                            فروش: {inv.saleVoucherNo || 'ثبت‌نشده'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border ${
                              inv.linkedTreasuryReceiptNo || inv.receiptVoucherNo
                                ? 'bg-sky-500/15 border-sky-500/30 text-sky-300'
                                : 'bg-slate-800 border-slate-700 text-slate-400'
                            }`}
                          >
                            دریافت: {inv.linkedTreasuryReceiptNo || inv.receiptVoucherNo || (inv.creditBalanceRial > 0 ? 'نسیه' : '—')}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border ${
                              inv.cogsVoucherNo
                                ? 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                                : 'bg-slate-800 border-slate-700 text-slate-400'
                            }`}
                          >
                            COGS: {inv.cogsVoucherNo || '—'}
                          </span>
                          {(inv.status === 'finalized' || inv.status === 'partially_returned') && (
                            <span
                              className={`px-1.5 py-0.5 rounded border ${
                                whPosted
                                  ? 'bg-indigo-500/15 border-indigo-500/30 text-indigo-300'
                                  : 'bg-slate-800 border-slate-700 text-slate-400'
                              }`}
                            >
                              خروج انبار: {whPosted ? 'ثبت شد' : 'ثبت‌نشده'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-3 font-bold">
                        {inv.status === 'finalized' ? (
                          <div>
                            <span className="text-emerald-400">نهایی</span>
                            <div className="text-[9.5px] font-normal text-slate-400">
                              {src === 'sepidar' ? 'مرجع: سپیدار' : 'فقط مرجوعی/ابطال مجاز'}
                            </div>
                          </div>
                        ) : inv.status === 'partially_returned' ? (
                          <span className="text-amber-300">مرجوعی جزئی</span>
                        ) : inv.status === 'suspended' ? (
                          <span className="text-sky-300">معلق</span>
                        ) : inv.status === 'voided' ? (
                          <span className="text-rose-400">ابطال‌شده</span>
                        ) : (
                          <span className="text-rose-300">مرجوع‌شده</span>
                        )}
                      </td>
                      <td className="p-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <ErpButton
                            variant="secondary"
                            size="sm"
                            icon={<Eye className="w-3.5 h-3.5" />}
                            onClick={() => openInvoiceDetailModal(inv)}
                          >
                            مشاهده و عملیات
                          </ErpButton>
                          {inv.status === 'suspended' && (
                            <ErpButton
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                void handleResumeSuspended(inv).then((ok) => {
                                  if (ok) setTab('checkout');
                                });
                              }}
                            >
                              ادامه
                            </ErpButton>
                          )}
                          {(inv.status === 'finalized' || inv.status === 'partially_returned') && (
                            <>
                              <ErpButton
                                variant="secondary"
                                size="sm"
                                icon={<Printer className="w-3.5 h-3.5" />}
                                onClick={() => {
                                  void ensureFullInvoice(inv)
                                    .then((full) => setReceiptInvoice(full))
                                    .catch((err: any) =>
                                      feedback.error(err?.message || 'خطا در دریافت جزئیات فاکتور برای چاپ رسید')
                                    );
                                }}
                              >
                                رسید
                              </ErpButton>
                              {canManagePos && !inv.parentInvoiceId && src !== 'sepidar' && (
                                <ErpButton
                                  variant="danger"
                                  size="sm"
                                  icon={<RotateCcw className="w-3.5 h-3.5" />}
                                  onClick={() => openReverseModalFor(inv)}
                                >
                                  مرجوع/ابطال
                                </ErpButton>
                              )}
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
          {invoiceTotalCount > INVOICE_PAGE_SIZE && (
            <div className="p-3 border-t border-slate-800 flex items-center justify-between text-xs">
              <span className="text-slate-400">
                صفحه {toPersianDigits(invoicePage)} از {toPersianDigits(Math.max(1, Math.ceil(invoiceTotalCount / INVOICE_PAGE_SIZE)))} · مجموع {toPersianDigits(invoiceTotalCount)} فاکتور
              </span>
              <div className="flex items-center gap-1.5">
                <ErpButton
                  variant="secondary"
                  size="sm"
                  disabled={invoicePage <= 1 || loading}
                  icon={<ChevronRight className="w-3.5 h-3.5" />}
                  onClick={() => setInvoicePage((p) => Math.max(1, p - 1))}
                >
                  قبلی
                </ErpButton>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  disabled={invoicePage >= Math.ceil(invoiceTotalCount / INVOICE_PAGE_SIZE) || loading}
                  icon={<ChevronLeft className="w-3.5 h-3.5" />}
                  onClick={() => setInvoicePage((p) => p + 1)}
                >
                  بعدی
                </ErpButton>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SHIFTS HISTORY */}
      {tab === 'shifts' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden text-slate-100">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse tabular-nums">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">شماره شیفت</th>
                  <th className="p-3">صندوق / صندوقدار</th>
                  <th className="p-3">موجودی اول شیفت</th>
                  <th className="p-3">فروش نقدی</th>
                  <th className="p-3">مرجوعی / برداشت نقدی</th>
                  <th className="p-3">کارتخوان</th>
                  <th className="p-3">نقدی مورد انتظار</th>
                  <th className="p-3">شمارش‌شده</th>
                  <th className="p-3">اختلاف</th>
                  <th className="p-3">وضعیت</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {shifts.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="p-8 text-center text-slate-500">
                      شیفتی ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  shifts.map((s) => (
                    <tr key={s.id}>
                      <td className="p-3 font-mono font-bold text-sky-300">{s.shiftNo}</td>
                      <td className="p-3">
                        <div className="font-bold text-white">{s.cashDrawerName}</div>
                        <div className="text-[10px] text-slate-400">
                          {s.cashierName} — {toPersianDigits(s.shiftDate)}
                        </div>
                      </td>
                      <td className="p-3 font-mono">{formatWithCommas(s.openingCashRial)}</td>
                      <td className="p-3 font-mono text-emerald-300">{formatWithCommas(s.cashSalesRial)}</td>
                      <td className="p-3 font-mono text-rose-300">
                        {formatWithCommas((s.returnsCashRial || 0) + (s.cashPayoutsRial || 0))}
                      </td>
                      <td className="p-3 font-mono text-sky-300">{formatWithCommas(s.posSalesRial)}</td>
                      <td className="p-3 font-mono font-bold">{formatWithCommas(s.expectedCashRial)}</td>
                      <td className="p-3 font-mono">
                        {s.countedCashRial !== null && s.countedCashRial !== undefined ? formatWithCommas(s.countedCashRial) : '—'}
                      </td>
                      <td className={`p-3 font-mono font-black ${(s.discrepancyRial || 0) === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {s.discrepancyRial !== null && s.discrepancyRial !== undefined ? formatWithCommas(s.discrepancyRial) : '—'}
                      </td>
                      <td className="p-3 font-bold">
                        {s.status === 'open' ? <span className="text-emerald-400">باز</span> : <span className="text-slate-400">بسته</span>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: POS REPORTS WITH DATE RANGE & JALALI MONTH FILTERS */}
      {tab === 'reports' && (
        <div className="space-y-4 text-slate-100">
          {/* Date & Month Filter Strip */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-end gap-3 text-xs">
            <div className="w-40">
              <label className="block text-[11px] text-slate-400 mb-1">از تاریخ (فروش)</label>
              <ShamsiDatePicker value={reportFromDate} onChange={setReportFromDate} />
            </div>
            <div className="w-40">
              <label className="block text-[11px] text-slate-400 mb-1">تا تاریخ (فروش)</label>
              <ShamsiDatePicker value={reportToDate} onChange={setReportToDate} />
            </div>
            <div className="w-40">
              <label className="block text-[11px] text-slate-400 mb-1">فیلتر ماه شمسی</label>
              <select
                value={reportMonth}
                onChange={(e) => setReportMonth(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
              >
                <option value={0}>کل دوره مالی</option>
                {JALALI_MONTHS.map((mName, idx) => (
                  <option key={idx + 1} value={idx + 1}>
                    {toPersianDigits(idx + 1)} — {mName}
                  </option>
                ))}
              </select>
            </div>
            <ErpButton variant="primary" size="sm" onClick={() => void loadReports()}>
              اعمال فیلتر تاریخ
            </ErpButton>
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => {
                setReportFromDate('');
                setReportToDate('');
                setReportMonth(0);
                void loadReports({ fromDate: '', toDate: '', month: 0 });
              }}
            >
              کل دوره
            </ErpButton>
          </div>

          {reportsLoading && !posReport && (
            <div className="p-8 text-center text-xs text-slate-400 bg-slate-900 border border-slate-800 rounded-2xl inline-flex w-full items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 text-sky-400 animate-spin" />
              در حال محاسبه گزارش فروش صندوق...
            </div>
          )}
          {posReport && (
            <>
              <KpiStrip
                items={[
                  {
                    label: 'فروش خالص (پس از کسر مرجوعی جزئی)',
                    value: formatWithCommas(posReport.totals.netSalesRial),
                    sublabel: `مالیات: ${formatWithCommas(posReport.totals.vatTotalRial)} | تخفیف: ${formatWithCommas(posReport.totals.discountTotalRial)}`,
                    tone: 'default',
                  },
                  {
                    label: 'وصولی فوری (نقد/پوز/بانک/چک)',
                    value: formatWithCommas(posReport.totals.collectedRial),
                    sublabel: `نسیه باز: ${formatWithCommas(posReport.totals.openCreditRial)} ریال`,
                    tone: 'success',
                  },
                  {
                    label: 'بهای تمام‌شده (COGS) و سود ناخالص',
                    value: formatWithCommas(posReport.totals.grossProfitRial),
                    sublabel: `COGS: ${formatWithCommas(posReport.totals.totalCogsRial)} ریال`,
                    tone: 'default',
                  },
                  {
                    label: 'مرجوعی و ابطالی',
                    value: formatWithCommas(posReport.totals.returnsAmountRial),
                    sublabel: `${toPersianDigits(posReport.totals.voidedOrReturnedCount)} فاکتور`,
                    tone: posReport.totals.voidedOrReturnedCount > 0 ? 'warning' : 'default',
                  },
                ]}
              />

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2 text-xs">
                  <div className="font-black text-sky-300">تفکیک بر اساس روش پرداخت و دستگاه کارتخوان</div>
                  {(posReport.byPaymentMethod || []).map((m: any) => (
                    <div key={m.method} className="flex justify-between py-1 border-b border-slate-800/70">
                      <span>
                        {m.method} ({toPersianDigits(m.count)} تراکنش)
                      </span>
                      <strong className="font-mono text-emerald-300">{formatWithCommas(m.amountRial)} ریال</strong>
                    </div>
                  ))}
                  {(posReport.byTerminal || []).map((t: any) => (
                    <div key={t.terminalId} className="flex justify-between py-1 text-slate-300">
                      <span>پوز: {t.terminalName}</span>
                      <strong className="font-mono text-sky-300">{formatWithCommas(t.amountRial)} ریال</strong>
                    </div>
                  ))}
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2 text-xs">
                  <div className="font-black text-amber-300">پرفروش‌ترین کالاها</div>
                  {(posReport.byProduct || []).slice(0, 10).map((p: any) => (
                    <div key={p.productId} className="flex justify-between py-1 border-b border-slate-800/70">
                      <span>
                        {p.productName} ({toPersianDigits(p.qty)})
                      </span>
                      <strong className="font-mono text-white">{formatWithCommas(p.netTotal)} ریال</strong>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* UNIFIED MULTI-CHANNEL PAYMENT SETTLEMENT MODAL */}
      {showPayModal && (
        <UnifiedModal isOpen={showPayModal} onClose={() => setShowPayModal(false)} title="دریافت وجه و تسویه فاکتور (تک‌کاناله / چندکاناله)" maxWidthClass="max-w-3xl">
          <div className="space-y-4 text-right text-xs" dir="rtl">
            <div className="bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 tabular-nums">
              <div>
                <div className="text-slate-800 dark:text-slate-300 font-bold">مبلغ قابل پرداخت فاکتور (تاریخ {toPersianDigits(saleDate)}):</div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  انبار: {activeWarehouseName} | مشتری: {isWalkIn ? 'مشتری عمومی' : selectedCustomer?.name}
                </div>
              </div>
              <span className="text-lg font-mono font-black text-emerald-700 dark:text-emerald-400">{formatWithCommas(computedCart.netTotal)} ریال</span>
            </div>

            <div className="space-y-2.5">
              {payEntries.map((p, idx) => (
                <div key={idx} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2.5 shadow-xs dark:shadow-none">
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                    <div className="sm:col-span-4">
                      <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">روش پرداخت (ردیف {toPersianDigits(idx + 1)})</label>
                      <select
                        value={p.method}
                        onChange={(e) => {
                          const m = e.target.value as PosPaymentMethod;
                          const firstPos = db.posTerminals?.[0];
                          const firstBank = db.bankAccounts?.[0];
                          const defaultDrawerId = openShift?.cashDrawerId || db.cashDrawers?.[0]?.id || 'main-drawer';
                          setPayEntries((prev) =>
                            prev.map((x, i) =>
                              i === idx
                                ? {
                                    ...x,
                                    method: m,
                                    posTerminalId: m === 'pos' ? firstPos?.id : undefined,
                                    posTerminalName:
                                      m === 'pos' && firstPos
                                        ? `${firstPos.pspName} (${firstPos.terminalId})`
                                        : undefined,
                                    bankAccountId:
                                      m === 'pos'
                                        ? firstPos?.bankAccountId || firstBank?.id
                                        : m === 'bank_transfer'
                                        ? firstBank?.id
                                        : undefined,
                                    cashDrawerId: m === 'cash' ? defaultDrawerId : undefined,
                                    chequeDueDate: m === 'cheque' ? (x.chequeDueDate || getRelativeJalaliDate(30)) : undefined,
                                    chequeBankName: m === 'cheque' ? (x.chequeBankName || 'بانک ملت') : undefined,
                                    chequeDrawerName:
                                      m === 'cheque'
                                        ? (x.chequeDrawerName || (isWalkIn ? 'مشتری عمومی' : selectedCustomer?.name || ''))
                                        : undefined,
                                  }
                                : x
                            )
                          );
                          if (m === 'cash' && !cashTendered) {
                            setCashTendered(String(p.amountRial || computedCart.netTotal));
                          }
                        }}
                        className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-2 text-slate-900 dark:text-white font-bold"
                      >
                        <option value="pos">کارت‌خوان (POS)</option>
                        <option value="cash">نقدی (صندوق)</option>
                        <option value="bank_transfer">کارت‌به‌کارت / حواله بانکی</option>
                        <option value="cheque">چک صیادی</option>
                        <option value="credit" disabled={isWalkIn}>
                          نسیه (مشتری تعریف‌شده)
                        </option>
                      </select>
                    </div>

                    <div className="sm:col-span-4">
                      <label className="text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1 flex items-center justify-between">
                        <span>سهم این روش (ریال)</span>
                        {payRemaining > 0 && roundRial(p.amountRial) === 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setPayEntries((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, amountRial: payRemaining } : x))
                              )
                            }
                            className="text-[10px] text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer"
                          >
                            تکمیل مانده
                          </button>
                        )}
                      </label>
                      <RialInput
                        value={p.amountRial}
                        onValueChange={(num) =>
                          setPayEntries((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, amountRial: roundRial(num) } : x))
                          )
                        }
                        className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-2 text-emerald-700 dark:text-emerald-400 font-mono font-bold"
                      />
                    </div>

                    <div className="sm:col-span-3">
                      {p.method === 'pos' && (
                        <>
                          <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">دستگاه کارت‌خوان</label>
                          <SearchableSelect
                            value={p.posTerminalId || ''}
                            onChange={(val) => {
                              const term = (db.posTerminals || []).find((t) => t.id === val);
                              setPayEntries((prev) =>
                                prev.map((x, i) =>
                                  i === idx
                                    ? {
                                        ...x,
                                        posTerminalId: val || undefined,
                                        posTerminalName: term ? `${term.pspName} (${term.terminalId})` : val,
                                        bankAccountId: term?.bankAccountId || x.bankAccountId,
                                      }
                                    : x
                                )
                              );
                            }}
                            placeholder="-- انتخاب پوز --"
                            searchPlaceholder="جستجوی نام PSP یا شماره پایانه..."
                            options={[
                              { value: '', label: '-- انتخاب پوز --' },
                              ...(db.posTerminals || []).map((t) => ({
                                value: t.id,
                                label: `${t.pspName} (${t.terminalId})`,
                              })),
                            ]}
                          />
                        </>
                      )}

                      {p.method === 'cash' && (
                        <>
                          <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">صندوق نقدی</label>
                          <SearchableSelect
                            value={p.cashDrawerId || openShift?.cashDrawerId || db.cashDrawers?.[0]?.id || ''}
                            onChange={(val) =>
                              setPayEntries((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, cashDrawerId: val || undefined } : x))
                              )
                            }
                            placeholder="انتخاب صندوق..."
                            searchPlaceholder="جستجوی صندوق..."
                            options={
                              (db.cashDrawers || []).length === 0
                                ? [{ value: 'main-drawer', label: 'صندوق اصلی فروشگاه' }]
                                : (db.cashDrawers || []).map((d) => ({
                                    value: d.id,
                                    label: `${d.name} (${d.code})`,
                                  }))
                            }
                          />
                        </>
                      )}

                      {p.method === 'bank_transfer' && (
                        <>
                          <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">حساب بانکی مقصد</label>
                          <SearchableSelect
                            value={p.bankAccountId || ''}
                            onChange={(val) =>
                              setPayEntries((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, bankAccountId: val || undefined } : x))
                              )
                            }
                            placeholder="-- انتخاب حساب بانکی --"
                            searchPlaceholder="جستجوی بانک یا شماره حساب..."
                            options={[
                              { value: '', label: '-- انتخاب حساب بانکی --' },
                              ...(db.bankAccounts || []).map((b) => ({
                                value: b.id,
                                label: `${b.bankName} - ${b.accountNo}`,
                              })),
                            ]}
                          />
                        </>
                      )}

                      {p.method === 'cheque' && (
                        <>
                          <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">شماره چک</label>
                          <input
                            type="text"
                            dir="ltr"
                            placeholder="شماره برگه چک"
                            value={p.chequeNo || ''}
                            onChange={(e) =>
                              setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, chequeNo: e.target.value } : x)))
                            }
                            className="w-full bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-2 text-slate-900 dark:text-white font-mono text-left"
                          />
                        </>
                      )}

                      {p.method === 'credit' && (
                        <div className="px-2.5 py-2 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/25 text-[10.5px] text-amber-700 dark:text-amber-300 font-bold">
                          ثبت در مانده حساب مشتری
                        </div>
                      )}
                    </div>

                    <div className="sm:col-span-1 flex justify-end">
                      {payEntries.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setPayEntries((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 rounded-lg p-1.5 cursor-pointer"
                          title="حذف ردیف"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Secondary channel fields (RRN / Bank Ref / Cheque details) */}
                  {p.method === 'pos' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                      <div>
                        <label className="block text-[10px] text-slate-600 dark:text-slate-400 mb-1">شماره پیگیری پوز / RRN (اختیاری)</label>
                        <input
                          type="text"
                          dir="ltr"
                          placeholder="RRN"
                          value={p.posTrackingNo || ''}
                          onChange={(e) =>
                            setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, posTrackingNo: e.target.value } : x)))
                          }
                          className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 text-[11px] text-slate-900 dark:text-white font-mono text-left"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-600 dark:text-slate-400 mb-1">حساب بانکی واریز پوز</label>
                        <SearchableSelect
                          value={p.bankAccountId || ''}
                          onChange={(val) =>
                            setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, bankAccountId: val || undefined } : x)))
                          }
                          placeholder="(خودکار از تنظیمات دستگاه پوز)"
                          searchPlaceholder="جستجوی بانک یا شماره حساب..."
                          options={[
                            { value: '', label: '(خودکار از تنظیمات دستگاه پوز)' },
                            ...(db.bankAccounts || []).map((b) => ({
                              value: b.id,
                              label: `${b.bankName} - ${b.accountNo}`,
                            })),
                          ]}
                        />
                      </div>
                    </div>
                  )}

                  {p.method === 'bank_transfer' && (
                    <div className="pt-1">
                      <label className="block text-[10px] text-slate-600 dark:text-slate-400 mb-1">شماره پیگیری کارت‌به‌کارت / فیش بانکی</label>
                      <input
                        type="text"
                        dir="ltr"
                        placeholder="شماره ارجاع واریز"
                        value={p.bankTransferRef || ''}
                        onChange={(e) =>
                          setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, bankTransferRef: e.target.value } : x)))
                        }
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 text-[11px] text-slate-900 dark:text-white font-mono text-left"
                      />
                    </div>
                  )}

                  {p.method === 'cheque' && (
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-1">
                      <div>
                        <label className="block text-[10px] text-slate-600 dark:text-slate-400 mb-1">شناسه صیادی</label>
                        <input
                          type="text"
                          dir="ltr"
                          maxLength={16}
                          placeholder="16 رقم"
                          value={p.chequeSayadNo || ''}
                          onChange={(e) =>
                            setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, chequeSayadNo: e.target.value } : x)))
                          }
                          className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 text-[11px] text-slate-900 dark:text-white font-mono text-left"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-600 dark:text-slate-400 mb-1">تاریخ سررسید</label>
                        <input
                          type="text"
                          dir="ltr"
                          placeholder="1405/02/15"
                          value={p.chequeDueDate || ''}
                          onChange={(e) =>
                            setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, chequeDueDate: e.target.value } : x)))
                          }
                          className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 text-[11px] text-slate-900 dark:text-white font-mono text-left"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-600 dark:text-slate-400 mb-1">بانک صادرکننده</label>
                        <input
                          type="text"
                          placeholder="بانک ملت"
                          value={p.chequeBankName || ''}
                          onChange={(e) =>
                            setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, chequeBankName: e.target.value } : x)))
                          }
                          className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 text-[11px] text-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-600 dark:text-slate-400 mb-1">صاحب حساب</label>
                        <input
                          type="text"
                          placeholder="نام صادرکننده"
                          value={p.chequeDrawerName || ''}
                          onChange={(e) =>
                            setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, chequeDrawerName: e.target.value } : x)))
                          }
                          className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 text-[11px] text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))}

              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => {
                  const used = new Set(payEntries.map((e) => e.method));
                  const nextMethod: PosPaymentMethod =
                    (['pos', 'cash', 'bank_transfer', 'cheque'] as PosPaymentMethod[]).find((m) => !used.has(m)) || 'pos';
                  const firstPos = db.posTerminals?.[0];
                  const firstBank = db.bankAccounts?.[0];
                  const defaultDrawerId = openShift?.cashDrawerId || db.cashDrawers?.[0]?.id || 'main-drawer';
                  const amt = Math.max(0, payRemaining);
                  setPayEntries((prev) => [
                    ...prev,
                    {
                      method: nextMethod,
                      amountRial: amt,
                      posTerminalId: nextMethod === 'pos' ? firstPos?.id : undefined,
                      posTerminalName:
                        nextMethod === 'pos' && firstPos ? `${firstPos.pspName} (${firstPos.terminalId})` : undefined,
                      bankAccountId:
                        nextMethod === 'pos'
                          ? firstPos?.bankAccountId || firstBank?.id
                          : nextMethod === 'bank_transfer'
                          ? firstBank?.id
                          : undefined,
                      cashDrawerId: nextMethod === 'cash' ? defaultDrawerId : undefined,
                      chequeDueDate: nextMethod === 'cheque' ? getRelativeJalaliDate(30) : undefined,
                      chequeBankName: nextMethod === 'cheque' ? 'بانک ملت' : undefined,
                      chequeDrawerName:
                        nextMethod === 'cheque' ? (isWalkIn ? 'مشتری عمومی' : selectedCustomer?.name || '') : undefined,
                    },
                  ]);
                  if (nextMethod === 'cash' && !cashTendered && amt > 0) {
                    setCashTendered(String(amt));
                  }
                }}
              >
                افزودن ردیف پرداخت
              </ErpButton>
            </div>

            {cashAssigned > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-900 border border-slate-800 rounded-xl p-3 tabular-nums">
                <div>
                  <div className="text-[10px] text-slate-400 mb-1">سهم نقدی فاکتور (ثبت در سند)</div>
                  <div className="text-sm font-mono font-bold text-emerald-300">{formatWithCommas(cashAssigned)} ریال</div>
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">وجه نقد دریافتی از مشتری (ریال)</label>
                  <RialInput
                    value={cashTendered}
                    onRawChange={setCashTendered}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 font-mono text-white"
                  />
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 mb-1">پول خرد برگشتی (در سند فروش ثبت نمی‌شود)</div>
                  <strong className={`text-sm font-mono ${cashInsufficient ? 'text-rose-400' : 'text-amber-300'}`}>
                    {cashInsufficient ? 'دریافتی کمتر از سهم نقدی!' : `${formatWithCommas(changeDue)} ریال`}
                  </strong>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-800">
              <div className={payRemaining === 0 && !cashInsufficient ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                {payRemaining !== 0
                  ? `اختلاف تسویه (باید صفر باشد): ${formatWithCommas(payRemaining)} ریال`
                  : cashInsufficient
                    ? 'وجه نقد دریافتی از سهم نقدی کمتر است.'
                    : 'مبالغ پرداختی دقیقاً برابر مبلغ قابل پرداخت است.'}
              </div>
              <div className="flex gap-2">
                <ErpButton variant="secondary" size="sm" onClick={() => setShowPayModal(false)}>
                  انصراف
                </ErpButton>
                <ErpButton
                  variant="primary"
                  size="sm"
                  disabled={submittingSale || payRemaining !== 0 || cashInsufficient}
                  onClick={handleFinalizeSale}
                >
                  {submittingSale ? 'در حال ثبت...' : 'تأیید و ثبت نهایی فاکتور'}
                </ErpButton>
              </div>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* OPEN SHIFT MODAL */}
      {showOpenShiftModal && (
        <UnifiedModal isOpen={showOpenShiftModal} onClose={() => setShowOpenShiftModal(false)} title="باز کردن شیفت جدید صندوق" maxWidthClass="max-w-md">
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">صندوق</label>
              <SearchableSelect
                variant="dark"
                value={openDrawerId}
                onChange={setOpenDrawerId}
                placeholder="انتخاب صندوق..."
                searchPlaceholder="جستجوی صندوق..."
                options={(db.cashDrawers && db.cashDrawers.length > 0
                  ? db.cashDrawers
                  : [{ id: 'main-drawer', name: 'صندوق اصلی' }]
                ).map((d) => ({ value: d.id, label: d.name }))}
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">تاریخ شیفت</label>
              <ShamsiDatePicker value={openShiftDate} onChange={setOpenShiftDate} />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">تنخواه / موجودی نقدی ابتدای شیفت (ریال)</label>
              <RialInput
                value={openingCash}
                onRawChange={setOpeningCash}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono"
              />
              {lastClosedShiftOnDrawer && (
                <div className="text-[10px] text-sky-300 mt-1">
                  مانده انتقالی از آخرین شیفت بسته ({lastClosedShiftOnDrawer.shiftNo}): {formatWithCommas(carryForwardHintRial)} ریال
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowOpenShiftModal(false)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" onClick={handleOpenShift}>
                شروع شیفت
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* SHIFT CASH PAYOUT MODAL */}
      {showPayoutModal && openShift && (
        <UnifiedModal isOpen={showPayoutModal} onClose={() => setShowPayoutModal(false)} title={`ثبت برداشت/پرداخت نقدی از شیفت ${openShift.shiftNo}`} maxWidthClass="max-w-md">
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">مبلغ پرداختی/برداشتی از صندوق (ریال)</label>
              <RialInput
                value={payoutAmount}
                onRawChange={setPayoutAmount}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">علت برداشت/پرداخت (الزامی)</label>
              <input
                type="text"
                value={payoutReason}
                onChange={(e) => setPayoutReason(e.target.value)}
                placeholder="تحویل میانی به خزانه، هزینه پیک..."
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowPayoutModal(false)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" onClick={handleRecordShiftPayout}>
                ثبت برداشت نقدی
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* CLOSE SHIFT MODAL */}
      {showCloseShiftModal && openShift && (
        <UnifiedModal isOpen={showCloseShiftModal} onClose={() => setShowCloseShiftModal(false)} title={`بستن شیفت ${openShift.shiftNo}`} maxWidthClass="max-w-md">
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-1 tabular-nums">
              <div className="flex justify-between">
                <span>موجودی ابتدای شیفت:</span>
                <strong className="font-mono">{formatWithCommas(openShift.openingCashRial)}</strong>
              </div>
              <div className="flex justify-between">
                <span>فروش نقدی شیفت:</span>
                <strong className="font-mono text-emerald-300">{formatWithCommas(openShift.cashSalesRial)}</strong>
              </div>
              <div className="flex justify-between">
                <span>مرجوعی نقدی:</span>
                <strong className="font-mono text-rose-300">{formatWithCommas(openShift.returnsCashRial)}</strong>
              </div>
              <div className="flex justify-between">
                <span>برداشت/پرداخت نقدی شیفت:</span>
                <strong className="font-mono text-rose-300">{formatWithCommas(openShift.cashPayoutsRial || 0)}</strong>
              </div>
              <div className="flex justify-between border-t border-slate-800 pt-1">
                <span>نقدی مورد انتظار:</span>
                <strong className="font-mono text-amber-300">{formatWithCommas(openShift.expectedCashRial)}</strong>
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">موجودی نقدی شمارش‌شده (ریال)</label>
              <RialInput
                value={countedCash}
                onRawChange={setCountedCash}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">وجه تحویل‌شده به خزانه (ریال)</label>
              <RialInput
                value={handedOverCash}
                onRawChange={setHandedOverCash}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">توضیحات</label>
              <input
                type="text"
                value={closeShiftNotes}
                onChange={(e) => setCloseShiftNotes(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowCloseShiftModal(false)}>
                انصراف
              </ErpButton>
              <ErpButton variant="danger" size="sm" onClick={handleCloseShift}>
                تأیید و بستن شیفت
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* REVERSE / VOID / FULL OR PARTIAL RETURN MODAL */}
      {reverseTarget && (
        <UnifiedModal
          isOpen={Boolean(reverseTarget)}
          onClose={() => setReverseTarget(null)}
          title={`ابطال / مرجوعی فاکتور ${reverseTarget.invoiceNo}`}
          maxWidthClass="max-w-xl"
        >
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <p className="text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl p-2.5">
              فاکتور نهایی‌شده هرگز حذف فیزیکی نمی‌شود؛ اصلاح صرفاً از طریق سند برگشتی دفترکل (فروش، VAT، COGS و استرداد) و بازگشت انبار انجام می‌شود.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">نوع عملیات</label>
                <select
                  value={reverseAction}
                  onChange={(e) => setReverseAction(e.target.value as any)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="return" disabled={reverseTarget.status === 'partially_returned'}>
                    مرجوعی کامل فاکتور
                  </option>
                  <option value="void" disabled={reverseTarget.status === 'partially_returned'}>
                    ابطال کامل فاکتور
                  </option>
                  <option value="partial_return">مرجوعی جزئی (انتخاب ردیف‌ها)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">تاریخ سند برگشتی</label>
                <ShamsiDatePicker value={reverseDate} onChange={setReverseDate} />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">روش استرداد وجه</label>
                <select
                  value={reverseRefundMethod}
                  onChange={(e) => setReverseRefundMethod(e.target.value as any)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="auto">خودکار مطابق پرداخت اصلی</option>
                  <option value="cash">استرداد نقدی از صندوق</option>
                  <option value="bank_transfer">استرداد بانکی</option>
                  <option value="credit_note">کسر از مانده نسیه مشتری</option>
                </select>
              </div>
            </div>

            {reverseAction === 'partial_return' && (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-2">
                <div className="font-bold text-sky-300">انتخاب مقدار مرجوعی برای هر ردیف:</div>
                {reverseTarget.lines.map((ln) => {
                  const alreadyReturned = Number(reverseTarget.returnedQtyMap?.[ln.lineId] || 0);
                  const remaining = Math.max(0, Number((ln.qty - alreadyReturned).toFixed(4)));
                  return (
                    <div key={ln.lineId} className="flex items-center justify-between gap-2 py-1 border-b border-slate-800/70">
                      <div>
                        <div className="font-bold text-white">{ln.productName}</div>
                        <div className="text-[10px] text-slate-400">
                          فروش: {toPersianDigits(ln.qty)} | مرجوع قبلی: {toPersianDigits(alreadyReturned)} | قابل مرجوعی: {toPersianDigits(remaining)}
                        </div>
                      </div>
                      <input
                        type="number"
                        min={0}
                        max={remaining}
                        step="0.05"
                        disabled={remaining <= 0}
                        value={partialQtyMap[ln.lineId] ?? 0}
                        onChange={(e) =>
                          setPartialQtyMap((prev) => ({
                            ...prev,
                            [ln.lineId]: Math.min(remaining, Math.max(0, Number(e.target.value || 0))),
                          }))
                        }
                        className="w-24 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-center font-mono text-white"
                      />
                    </div>
                  );
                })}
              </div>
            )}

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">علت (الزامی)</label>
              <textarea
                rows={2}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input type="checkbox" checked={reverseDamaged} onChange={(e) => setReverseDamaged(e.target.checked)} />
              <span>کالای برگشتی غیرقابل فروش است (ثبت در «ضایعات ناشی از برگشتی مشتری»)</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setReverseTarget(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="danger" size="sm" onClick={handleReverseInvoice}>
                ثبت سند برگشتی رسمی
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* RECEIPT PRINT PREVIEW MODAL */}
      {receiptInvoice && (
        <UnifiedModal isOpen={Boolean(receiptInvoice)} onClose={() => setReceiptInvoice(null)} title={`رسید فاکتور ${receiptInvoice.invoiceNo}`} maxWidthClass="max-w-md">
          <div className="space-y-3 text-right text-xs bg-white text-slate-900 p-4 rounded-xl" dir="rtl">
            <div className="text-center border-b border-dashed border-slate-300 pb-2">
              <div className="font-black text-base">رسید فروش صندوق ERP</div>
              <div className="text-[11px] text-slate-600">
                شماره: {receiptInvoice.invoiceNo} | تاریخ فروش: {toPersianDigits(receiptInvoice.saleDate)} {receiptInvoice.saleTime}
              </div>
              <div className="text-[11px] text-slate-600">
                مشتری: {receiptInvoice.customerName}
                {receiptInvoice.customerPhone ? ` · موبایل: ${toPersianDigits(receiptInvoice.customerPhone)}` : ''}
              </div>
            </div>
            <div className="divide-y divide-slate-200 tabular-nums">
              {receiptInvoice.lines.map((l) => (
                <div key={l.lineId} className="py-1.5 flex justify-between">
                  <span>
                    {l.productName} × {toPersianDigits(l.qty)}
                  </span>
                  <strong className="font-mono">{formatWithCommas(l.lineNet)}</strong>
                </div>
              ))}
            </div>
            <div className="border-t border-dashed border-slate-300 pt-2 space-y-1 tabular-nums">
              {receiptInvoice.discountTotal > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>جمع تخفیف:</span>
                  <span className="font-mono">-{formatWithCommas(receiptInvoice.discountTotal)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>مالیات ارزش افزوده:</span>
                <span className="font-mono">{formatWithCommas(receiptInvoice.vatTotal)}</span>
              </div>
              <div className="flex justify-between font-black text-sm">
                <span>جمع کل قابل پرداخت:</span>
                <span className="font-mono">{formatWithCommas(receiptInvoice.netTotal)} ریال</span>
              </div>
              {receiptInvoice.cashReceivedRial > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>نقد دریافتی از مشتری:</span>
                  <span className="font-mono">{formatWithCommas(receiptInvoice.cashReceivedRial)} ریال</span>
                </div>
              )}
              {receiptInvoice.changeDueRial > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>پول خرد عودت‌شده:</span>
                  <span className="font-mono">{formatWithCommas(receiptInvoice.changeDueRial)} ریال</span>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2 print:hidden">
              <ErpButton variant="secondary" size="sm" onClick={() => setReceiptInvoice(null)}>
                بستن
              </ErpButton>
              <ErpButton variant="primary" size="sm" icon={<Printer className="w-3.5 h-3.5" />} onClick={() => window.print()}>
                چاپ رسید
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* BEST-SELLER SLOT-BASED LAYOUT CONFIG MODAL */}
      {showBestSellerModal && (
        <UnifiedModal
          isOpen={showBestSellerModal}
          onClose={() => setShowBestSellerModal(false)}
          title="تنظیم چینش و انتساب کالاهای پرفروش"
          subtitle="ابتدا تعداد ستون و ردیف را مشخص کنید و سپس روی هر خانه کلیک کرده و کالای مورد نظر را به آن اختصاص دهید."
          icon={<SlidersHorizontal className="w-5 h-5" />}
          maxWidthClass="max-w-4xl"
        >
          <div className="space-y-4 text-xs text-right" dir="rtl">
            {/* Dimensions Controls */}
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4">
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400 font-bold">تعداد ستون (عرض):</span>
                  {[1, 2, 3, 4].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => resizeModalSlots(c, modalRows)}
                      className={`w-8 h-8 rounded-lg font-mono font-black cursor-pointer transition-colors ${
                        modalCols === c
                          ? 'bg-sky-600 text-white'
                          : 'bg-slate-900 border border-slate-700 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {toPersianDigits(c)}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400 font-bold">تعداد ردیف (طول):</span>
                  <input
                    type="number"
                    min={2}
                    max={20}
                    value={modalRows}
                    onChange={(e) => resizeModalSlots(modalCols, Number(e.target.value || 6))}
                    className="w-16 h-8 px-2 rounded-lg bg-slate-900 border border-slate-700 text-center font-mono font-bold text-white"
                  />
                </div>
                <span className="text-[11px] font-bold text-sky-300">
                  ظرفیت کل: {toPersianDigits(modalCols * modalRows)} خانه ({toPersianDigits(modalSlots.filter(Boolean).length)} پرشده)
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setModalSlots(Array(modalCols * modalRows).fill(null));
                  setActiveSlotIdx(0);
                }}
                className="text-[11px] font-bold text-rose-400 hover:text-rose-300 cursor-pointer"
              >
                پاک کردن همه خانه‌ها
              </button>
            </div>

            {/* Active Slot Product Assignment Picker */}
            {activeSlotIdx !== null && (
              <div className="p-3 rounded-xl bg-sky-950/35 border border-sky-500/40 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-black text-sky-200">
                    انتخاب کالا برای خانه شماره {toPersianDigits(activeSlotIdx + 1)}:
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveSlotIdx(null)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="relative">
                  <Search className="w-4 h-4 text-sky-400 absolute right-3 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    autoFocus
                    value={slotPickerQuery}
                    onChange={(e) => setSlotPickerQuery(e.target.value)}
                    placeholder="جستجوی نام، کد یا بارکد کالا..."
                    className="w-full bg-slate-950 border border-slate-700 focus:border-sky-500 rounded-xl pr-9 pl-3 py-2 text-xs text-white outline-none"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5 max-h-44 overflow-y-auto pl-0.5">
                  {modalPickerProducts.slice(0, 60).map((p) => {
                    const assignedIdx = modalSlots.indexOf(p.id);
                    const price = roundRial(p.approvedPrice || p.salePrice || 0);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => assignProductToModalSlot(activeSlotIdx, p.id)}
                        className={`text-right px-2.5 py-2 rounded-lg border transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                          assignedIdx === activeSlotIdx
                            ? 'bg-sky-600/30 border-sky-400 text-white'
                            : assignedIdx >= 0
                              ? 'bg-slate-950/70 border-amber-500/40 text-amber-200 hover:border-sky-400'
                              : 'bg-slate-950 border-slate-800 text-slate-100 hover:border-sky-500'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-bold truncate">{p.name}</div>
                          <div className="text-[10px] text-slate-400 font-mono">
                            {formatWithCommas(price)} ریال · {p.unit || 'عدد'}
                          </div>
                        </div>
                        {assignedIdx >= 0 && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 shrink-0">
                            خانه {toPersianDigits(assignedIdx + 1)}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Visual Grid of Numbered Slots */}
            <div
              className={`grid gap-2 max-h-[45vh] overflow-y-auto pl-0.5 ${
                modalCols === 1
                  ? 'grid-cols-1'
                  : modalCols === 3
                    ? 'grid-cols-3'
                    : modalCols === 4
                      ? 'grid-cols-4'
                      : 'grid-cols-2'
              }`}
            >
              {modalSlots.map((productId, idx) => {
                const prod = productId ? productById.get(productId) || null : null;
                const isSelected = activeSlotIdx === idx;
                return (
                  <div
                    key={idx}
                    onClick={() => {
                      setActiveSlotIdx(idx);
                      setSlotPickerQuery('');
                    }}
                    className={`rounded-xl border p-2.5 min-h-[76px] flex flex-col justify-between cursor-pointer transition-all ${
                      isSelected
                        ? 'bg-sky-950/50 border-sky-400 ring-1 ring-sky-400/50'
                        : prod
                          ? 'bg-slate-950 border-amber-500/40 hover:border-sky-400'
                          : 'bg-slate-950/50 border-dashed border-slate-700 hover:border-sky-500'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1">
                      <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-[10px] font-mono text-slate-400">
                        خانه {toPersianDigits(idx + 1)}
                      </span>
                      {prod && (
                        <button
                          type="button"
                          title="حذف کالا از این خانه"
                          onClick={(e) => {
                            e.stopPropagation();
                            setModalSlots((prev) => prev.map((x, i) => (i === idx ? null : x)));
                          }}
                          className="p-0.5 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {prod ? (
                      <div className="pt-1.5">
                        <div className="font-black text-xs text-white line-clamp-1">{prod.name}</div>
                        <div className="flex items-center justify-between text-[10.5px] text-slate-400 mt-0.5 tabular-nums">
                          <span className="font-mono text-emerald-300 font-bold">
                            {formatWithCommas(roundRial(prod.approvedPrice || prod.salePrice || 0))}
                          </span>
                          <span>{prod.unit || 'عدد'}</span>
                        </div>
                      </div>
                    ) : (
                      <div className="pt-2 text-center text-[11px] text-slate-500 font-bold">
                        + کلیک برای انتساب کالا
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowBestSellerModal(false)}>
                انصراف
              </ErpButton>
              <ErpButton
                variant="primary"
                size="sm"
                disabled={savingBestSellers}
                onClick={handleSaveBestSellerLayout}
              >
                {savingBestSellers ? 'در حال ذخیره...' : 'ذخیره چینش پرفروش‌ها'}
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* UNIFIED INVOICE DETAIL & OPERATIONS MODAL (VIEW, WAREHOUSE/COGS, SALE VOUCHER, TREASURY RECEIPT LINK) */}
      {detailInvoice && (
        <UnifiedModal
          open={Boolean(detailInvoice)}
          onClose={() => setDetailInvoice(null)}
          title={`جزئیات و عملیات فاکتور ${detailInvoice.invoiceNo}`}
          subtitle={`${detailInvoice.sourceLabel || 'صندوق ERP'} · تاریخ ${toPersianDigits(detailInvoice.saleDate)} ساعت ${toPersianDigits(detailInvoice.saleTime || '—')}`}
          maxWidthClass="max-w-4xl"
        >
          <div className="space-y-4 text-right text-xs" dir="rtl">
            {/* Summary Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 min-w-0">
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">مشتری</div>
                <div className="font-bold text-slate-900 dark:text-white mt-0.5 truncate">{detailInvoice.customerName}</div>
                {detailInvoice.customerPhone && (
                  <div className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 truncate" dir="ltr">
                    {toPersianDigits(detailInvoice.customerPhone)}
                  </div>
                )}
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 min-w-0">
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">جمع خالص فاکتور</div>
                <div className="flex flex-wrap items-baseline gap-1 mt-0.5 min-w-0">
                  <span dir="ltr" className="font-mono font-black tabular-nums break-words text-emerald-600 dark:text-emerald-300 text-xs sm:text-sm">
                    {formatWithCommas(detailInvoice.netTotal)}
                  </span>
                  <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 break-words">
                  تخفیف: <span dir="ltr" className="font-mono tabular-nums inline-block">{formatWithCommas(detailInvoice.discountTotal)}</span> · مالیات: <span dir="ltr" className="font-mono tabular-nums inline-block">{formatWithCommas(detailInvoice.vatTotal)}</span>
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 min-w-0">
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">بهای تمام‌شده ثبت‌شده</div>
                <div className="flex flex-wrap items-baseline gap-1 mt-0.5 min-w-0">
                  <span dir="ltr" className="font-mono font-bold tabular-nums break-words text-amber-600 dark:text-amber-300 text-xs sm:text-sm">
                    {formatWithCommas(detailInvoice.totalCogsRial || 0)}
                  </span>
                  <span className="text-[10px] text-slate-500 shrink-0">ریال</span>
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                  خروج انبار: {detailInvoice.warehouseExitPosted ? 'ثبت شده' : 'ثبت‌نشده'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 min-w-0">
                <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate">اسناد حسابداری</div>
                <div className="space-y-0.5 mt-0.5 font-mono text-[10.5px]">
                  <div className="text-slate-700 dark:text-slate-200 truncate">فروش: {detailInvoice.saleVoucherNo || 'ثبت‌نشده'}</div>
                  <div className="text-slate-700 dark:text-slate-200 truncate">COGS: {detailInvoice.cogsVoucherNo || 'ثبت‌نشده'}</div>
                </div>
              </div>
            </div>

            {/* Line Items Table */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              <div className="px-3 py-2 bg-slate-100 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 font-bold text-slate-800 dark:text-slate-200 flex items-center justify-between">
                <span>اقلام فاکتور ({toPersianDigits(detailInvoice.lineCount ?? detailInvoice.lines.length)} ردیف)</span>
                {detailLoadingLines && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-normal text-sky-600 dark:text-sky-400">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    در حال بارگذاری اقلام...
                  </span>
                )}
              </div>
              <div className="overflow-x-auto max-h-60">
                <table className="w-full text-xs text-right border-collapse tabular-nums">
                  <thead className="bg-slate-50 dark:bg-slate-900/80 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="p-2">کد</th>
                      <th className="p-2">نام کالا</th>
                      <th className="p-2 text-center">تعداد</th>
                      <th className="p-2 text-left">فی (ریال)</th>
                      <th className="p-2 text-left">تخفیف</th>
                      <th className="p-2 text-left">مالیات</th>
                      <th className="p-2 text-left">جمع خالص</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
                    {detailLoadingLines && detailInvoice.lines.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-6 text-center text-slate-500 dark:text-slate-400">
                          <span className="inline-flex items-center gap-2">
                            <RefreshCw className="w-4 h-4 animate-spin text-sky-500" />
                            در حال دریافت ردیف‌های فاکتور از سرور...
                          </span>
                        </td>
                      </tr>
                    ) : (
                      detailInvoice.lines.map((ln) => {
                        const resolved = resolveDetailLineProduct(ln);
                        return (
                          <tr key={ln.lineId}>
                            <td className="p-2 font-mono text-slate-500 dark:text-slate-400">{toPersianDigits(resolved.code)}</td>
                            <td className="p-2 font-bold text-slate-900 dark:text-slate-100">{resolved.name}</td>
                            <td className="p-2 text-center font-mono">
                              {toPersianDigits(ln.qty)} {ln.unit}
                            </td>
                            <td className="p-2 text-left font-mono">{formatWithCommas(ln.unitPrice)}</td>
                            <td className="p-2 text-left font-mono text-rose-500 dark:text-rose-400">{formatWithCommas(ln.totalLineDiscount ?? ln.lineDiscount)}</td>
                            <td className="p-2 text-left font-mono text-amber-600 dark:text-amber-300">{formatWithCommas(ln.vatAmount)}</td>
                            <td className="p-2 text-left font-mono font-bold text-emerald-600 dark:text-emerald-300">{formatWithCommas(ln.lineNet)}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Linked Treasury Receipt Panel */}
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <Link2 className="w-4 h-4 text-sky-500" />
                  <span>لینک به دریافت متناظر در خزانه‌داری</span>
                </div>
                {detailInvoice.linkedTreasuryReceiptId && (
                  <span className="px-2 py-0.5 rounded-lg bg-sky-500/15 border border-sky-500/35 text-sky-700 dark:text-sky-300 font-mono text-[11px] font-bold">
                    متصل به: {detailInvoice.linkedTreasuryReceiptNo || detailInvoice.linkedTreasuryReceiptId}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                <div className="sm:col-span-4">
                  <input
                    type="text"
                    value={detailReceiptSearch}
                    onChange={(e) => setDetailReceiptSearch(e.target.value)}
                    placeholder="فیلتر شماره دریافت یا مشتری..."
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none focus:border-sky-500"
                  />
                </div>
                <div className="sm:col-span-5">
                  <SearchableSelect
                    value={selectedLinkReceiptId}
                    onChange={setSelectedLinkReceiptId}
                    placeholder="-- انتخاب رسید دریافت خزانه‌داری --"
                    searchPlaceholder="جستجوی شماره رسید، طرف حساب یا تاریخ..."
                    options={[
                      { value: '', label: '-- انتخاب رسید دریافت خزانه‌داری --' },
                      ...periodTreasuryReceipts
                        .filter(
                          (r) =>
                            !detailReceiptSearch.trim() ||
                            matchPersianString(`${r.receiptNo} ${r.counterpartyName} ${r.date} ${r.linkedInvoiceNo || ''}`, detailReceiptSearch)
                        )
                        .slice(0, 150)
                        .map((r) => ({
                          value: r.id,
                          label: `${r.receiptNo} · ${r.counterpartyName} · ${toPersianDigits(r.date)} · ${formatWithCommas(r.amount)} ریال`,
                          searchText: `${r.receiptNo} ${r.counterpartyName} ${r.date} ${r.linkedInvoiceNo || ''}`,
                        })),
                    ]}
                  />
                </div>
                <div className="sm:col-span-3 flex items-center gap-1.5">
                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={!selectedLinkReceiptId || detailBusyAction === 'receipt'}
                    onClick={() => void handleDetailSaveReceiptLink(selectedLinkReceiptId)}
                  >
                    اتصال
                  </ErpButton>
                  {detailInvoice.linkedTreasuryReceiptId && (
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      disabled={detailBusyAction === 'receipt'}
                      onClick={() => void handleDetailSaveReceiptLink(null)}
                    >
                      قطع لینک
                    </ErpButton>
                  )}
                </div>
              </div>
            </div>

            {/* On-Demand Warehouse Outflow + COGS + Sale Accounting Voucher Controls */}
            {canManagePos && detailInvoice.status !== 'voided' && detailInvoice.status !== 'suspended' && (
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <PackageCheck className="w-4 h-4 text-emerald-500" />
                  <span>عملیات اختیاری انبار، بهای تمام‌شده و اسناد حسابداری</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Card 1: Warehouse Outflow & COGS */}
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-800 dark:text-slate-100">۱. سند خروج انبار و بهای تمام‌شده</span>
                      {detailInvoice.warehouseExitPosted && (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10px] font-bold">
                          ثبت شده
                        </span>
                      )}
                    </div>
                    {!detailInvoice.warehouseExitPosted ? (
                      <>
                        <div className="space-y-1.5">
                          <label className="block text-[10.5px] text-slate-500 dark:text-slate-400">انبار خروج کالا</label>
                          <SearchableSelect
                            value={detailWarehouseId}
                            onChange={setDetailWarehouseId}
                            placeholder="انتخاب انبار..."
                            searchPlaceholder="جستجوی انبار..."
                            options={
                              (db.warehouses || []).length > 0
                                ? (db.warehouses || []).map((w) => ({ value: w.id, label: w.name }))
                                : [{ value: 'MAIN', label: 'انبار اصلی فروش' }]
                            }
                          />
                          <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={detailPostCogsGl}
                              onChange={(e) => setDetailPostCogsGl(e.target.checked)}
                            />
                            صدور هم‌زمان سند حسابداری بهای تمام‌شده (COGS)
                          </label>
                          <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={detailAllowNegative}
                              onChange={(e) => setDetailAllowNegative(e.target.checked)}
                            />
                            مجوز عبور از موجودی منفی انبار (مدیر/حسابدار)
                          </label>
                        </div>
                        <ErpButton
                          variant="primary"
                          size="sm"
                          disabled={detailBusyAction === 'warehouse'}
                          icon={<PackageCheck className="w-3.5 h-3.5" />}
                          onClick={() => void handleDetailPostWarehouseCogs()}
                        >
                          {detailBusyAction === 'warehouse' ? 'در حال ثبت...' : 'ثبت سند خروج انبار و بهای تمام‌شده'}
                        </ErpButton>
                      </>
                    ) : (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        خروج انبار ثبت شده است{detailInvoice.cogsVoucherNo ? ` · سند COGS #${toPersianDigits(detailInvoice.cogsVoucherNo)}` : ''}.
                      </p>
                    )}
                  </div>

                  {/* Card 2: Sales Accounting GL Voucher */}
                  <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 flex flex-col justify-between">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-800 dark:text-slate-100">۲. سند حسابداری فروش و مالیات</span>
                        {detailInvoice.saleVoucherNo && (
                          <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10px] font-bold font-mono">
                            سند #{toPersianDigits(detailInvoice.saleVoucherNo)}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {detailInvoice.saleVoucherId
                          ? 'سند حسابداری فروش این فاکتور قبلاً در دفترکل ثبت و قطعی شده است.'
                          : 'صدور سند حسابداری فروش (بدهکار مشتری / بستانکار درآمد فروش و مالیات ارزش افزوده) به‌صورت یکتا و بدون تکرار.'}
                      </p>
                    </div>
                    {!detailInvoice.saleVoucherId && (
                      <ErpButton
                        variant="primary"
                        size="sm"
                        disabled={detailBusyAction === 'sale'}
                        icon={<FileCheck2 className="w-3.5 h-3.5" />}
                        onClick={() => void handleDetailPostSaleVoucher()}
                      >
                        {detailBusyAction === 'sale' ? 'در حال صدور سند...' : 'ثبت سند حسابداری فروش'}
                      </ErpButton>
                    )}
                  </div>
                </div>
              </div>
            )}

            {detailInvoice.notes && (
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
                <strong className="text-slate-800 dark:text-slate-100">توضیحات: </strong>
                {detailInvoice.notes}
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<Printer className="w-3.5 h-3.5" />}
                  onClick={() => {
                    const target = detailInvoice;
                    setDetailInvoice(null);
                    setReceiptInvoice(target);
                  }}
                >
                  چاپ رسید فاکتور
                </ErpButton>
              </div>
              <ErpButton variant="secondary" size="sm" onClick={() => setDetailInvoice(null)}>
                بستن
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
}
