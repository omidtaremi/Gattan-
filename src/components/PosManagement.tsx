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
import {
  ShoppingCart,
  Barcode,
  Plus,
  Minus,
  Trash2,
  PauseCircle,
  PlayCircle,
  CreditCard,
  Printer,
  RotateCcw,
  Pin,
  Lock,
  Unlock,
  BarChart3,
  Receipt,
  AlertTriangle,
  UserCheck,
  RefreshCw,
  Wallet,
  Calendar,
  Warehouse,
} from 'lucide-react';
import type { AppDatabase, Product, User } from '../types';
import { roundRial } from '../shared/accounting';
import {
  calculatePosInvoiceTotals,
  resolveEffectiveVatRuleByDate,
  type AccInventorySettings,
  type AccVatItemRule,
  type PosInvoiceRecord,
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
  fetchPosInvoices,
  fetchPosQuickItems,
  fetchPosReports,
  fetchPosShifts,
  fetchVatItemRules,
  finalizePosInvoiceApi,
  openPosShiftApi,
  recordShiftCashPayoutApi,
  reversePosInvoiceApi,
  savePosQuickItemsApi,
  suspendPosInvoiceApi,
} from '../services/erpOperationsService';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../utils/persianUtils';
import ShamsiDatePicker from './ShamsiDatePicker';
import { ErpButton, KpiStrip, ModuleHeader, ModulePrimaryTabs, UnifiedModal } from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';

interface Props {
  db: AppDatabase;
  currentUser: User | null;
  activeBranchId: string;
  activePeriodId: string;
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
  const parts = String(dateStr || '').trim().split('/');
  if (parts.length !== 3) return String(dateStr || '').trim();
  return `${parts[0].padStart(4, '0')}/${parts[1].padStart(2, '0')}/${parts[2].padStart(2, '0')}`;
}

export default function PosManagement({ db, currentUser, activeBranchId, activePeriodId }: Props) {
  const feedback = useErpFeedback();
  const [tab, setTab] = useState<PosTab>('checkout');
  const [loading, setLoading] = useState(false);

  // Server state
  const [shifts, setShifts] = useState<PosShiftRecord[]>([]);
  const [invoices, setInvoices] = useState<PosInvoiceRecord[]>([]);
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
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [cart, setCart] = useState<CartLineDraft[]>([]);
  const [suspendedInvoiceId, setSuspendedInvoiceId] = useState<string | null>(null);
  const [isWalkIn, setIsWalkIn] = useState(true);
  const [customerId, setCustomerId] = useState('');
  const [invoiceDiscount, setInvoiceDiscount] = useState(0);
  const [invoiceNotes, setInvoiceNotes] = useState('');
  const [pinEditMode, setPinEditMode] = useState(false);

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
  const [partialQtyMap, setPartialQtyMap] = useState<Record<string, number>>({});

  const searchInputRef = useRef<HTMLInputElement>(null);
  const canManagePos = isAdminUser(currentUser) || canApproveAccountingVouchers(currentUser);
  const activePeriodObj = useMemo(
    () => (db.periods || []).find((p) => p.id === activePeriodId) || null,
    [db.periods, activePeriodId]
  );

  // Explicit single-warehouse binding from Inventory Settings (NEVER fallback to warehouses[0])
  const activeWarehouseId = invSettings?.posWarehouseId || '';
  const activeWarehouseName = useMemo(() => {
    if (!activeWarehouseId) return null;
    return (db.warehouses || []).find((w) => w.id === activeWarehouseId)?.name || activeWarehouseId;
  }, [activeWarehouseId, db.warehouses]);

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
      try {
        const fDate = opts?.fromDate ?? reportFromDate;
        const tDate = opts?.toDate ?? reportToDate;
        const m = opts?.month ?? reportMonth;
        const repRes = await fetchPosReports(activePeriodId, activeBranchId, {
          fromDate: fDate || undefined,
          toDate: tDate || undefined,
          month: m > 0 ? String(m).padStart(2, '0') : undefined,
        });
        setPosReport(repRes.report);
      } catch (err: any) {
        feedback.error(err?.message || 'خطا در دریافت گزارش فروش صندوق');
      }
    },
    [activeBranchId, activePeriodId, feedback, reportFromDate, reportMonth, reportToDate]
  );

  const loadAll = useCallback(async () => {
    if (!activePeriodId || activePeriodId === 'p-default') return;
    setLoading(true);
    try {
      const [shRes, invRes, qiRes, vrRes, setRes, repRes] = await Promise.all([
        fetchPosShifts(activePeriodId, activeBranchId),
        fetchPosInvoices(activePeriodId, activeBranchId),
        fetchPosQuickItems(activeBranchId),
        fetchVatItemRules(activePeriodId, activeBranchId),
        fetchInventorySettings(activePeriodId, activeBranchId),
        fetchPosReports(activePeriodId, activeBranchId, {
          fromDate: reportFromDate || undefined,
          toDate: reportToDate || undefined,
          month: reportMonth > 0 ? String(reportMonth).padStart(2, '0') : undefined,
        }),
      ]);
      setShifts(shRes.shifts);
      setInvoices(invRes.invoices);
      setQuickItems(qiRes.items);
      setVatRules(vrRes.rules);
      setInvSettings(setRes.settings);
      setPosReport(repRes.report);

      // Fetch stock strictly for the configured POS warehouse (single branch + single warehouse)
      const whId = setRes.settings?.posWarehouseId;
      if (whId) {
        const balRes = await fetchInventoryBalances(activePeriodId, activeBranchId, {
          warehouseId: whId,
          itemKind: 'product',
        });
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
      } else {
        setStockMap(new Map());
        setCostMap(new Map());
      }

      try {
        const txRes = await fetchTaxSummary(activePeriodId, activeBranchId);
        setTaxSettings({
          isApproved: Boolean(txRes.settings?.isApproved),
          vatRatePercent: txRes.settings?.vatRatePercent ?? null,
          vatOutputAccountId: txRes.settings?.vatOutputAccountId ?? null,
        });
      } catch {
        // Cashier role may not have accounting_core read access; server enforces tax settings strictly
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری اطلاعات صندوق فروش');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback, reportFromDate, reportMonth, reportToDate]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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
    return [...(db.products || [])].sort((a, b) => {
      const pa: number = pinnedMap.has(a.id) ? Number(pinnedMap.get(a.id)) : 999999;
      const pb: number = pinnedMap.has(b.id) ? Number(pinnedMap.get(b.id)) : 999999;
      if (pa !== pb) return pa - pb;
      const fa = freqMap.get(a.id) || 0;
      const fb = freqMap.get(b.id) || 0;
      if (fa !== fb) return fb - fa;
      return a.name.localeCompare(b.name, 'fa');
    });
  }, [db.products, quickItems, invoices]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rankedProducts.filter((p) => {
      if (selectedCategory !== 'all' && p.categoryId !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        String(p.code || '').toLowerCase().includes(q) ||
        String(p.barcode || '').toLowerCase().includes(q)
      );
    });
  }, [rankedProducts, searchQuery, selectedCategory]);

  // Date-aware VAT rule resolver (matches server — defaults to exempt when no explicit rule exists)
  const getProductVatStatus = useCallback(
    (product: Product): { status: VatItemStatus; specialRate: number | null } => {
      const rule = resolveEffectiveVatRuleByDate(vatRules, product.id, product.categoryId, false, saleDate);
      return { status: rule.vatStatus, specialRate: rule.specialRatePercent };
    },
    [vatRules, saleDate]
  );

  const defaultSaleModeForProduct = (p: Product): PosSaleMode => {
    if (p.unit === 'کیلو') return 'weight';
    if (p.packageType && (p.qtyPerPackage || 0) > 1) return 'package';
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
    const exact = (db.products || []).find(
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

      if (activeWarehouseId && !invSettings?.allowNegativeStock) {
        const available = stockMap.get(c.product.id) ?? 0;
        if (baseStockQty > available + 1e-6) {
          stockBlockers.push(
            `موجودی «${c.product.name}» در ${activeWarehouseName || activeWarehouseId} (${toPersianDigits(available)}) کمتر از مقدار فروش (${toPersianDigits(baseStockQty)}) است.`
          );
        }
      }

      return { draft: c, baseStockQty, calcLine, unitCogs, lineCogs };
    });

    const blockers = [...engineResult.blockers, ...stockBlockers];
    if (saleDatePeriodError) blockers.unshift(saleDatePeriodError);
    if (!activeWarehouseId) {
      blockers.unshift('انبار پیش‌فرض صندوق فروش در تنظیمات انبار و COGS تعیین نشده است.');
    }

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

  const togglePinProduct = async (productId: string) => {
    const isPinned = quickItems.some((q) => q.productId === productId && q.isPinned);
    const next = isPinned
      ? quickItems.filter((q) => q.productId !== productId)
      : [
          ...quickItems,
          {
            id: productId,
            branchId: activeBranchId,
            productId,
            sortOrder: quickItems.length + 1,
            isPinned: true,
            updatedBy: '',
            updatedAt: '',
          },
        ];
    try {
      const res = await savePosQuickItemsApi(
        next.map((q, idx) => ({ productId: q.productId, sortOrder: idx + 1, isPinned: true })),
        activeBranchId
      );
      setQuickItems(res.items);
      feedback.success(isPinned ? 'کالا از پرفروش‌های سنجاق‌شده حذف شد.' : 'کالا در ابتدای کارت‌های پرفروش سنجاق شد.');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره پرفروش‌ها');
    }
  };

  const handleSuspendCart = async () => {
    if (cart.length === 0) return;
    if (saleDatePeriodError) {
      feedback.error(saleDatePeriodError);
      return;
    }
    if (!activeWarehouseId) {
      feedback.error('ابتدا انبار پیش‌فرض صندوق فروش را در تنظیمات انبار و COGS تعیین کنید.');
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

  const handleResumeSuspended = (inv: PosInvoiceRecord) => {
    const restored: CartLineDraft[] = inv.lines.map((ln) => {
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
    setSuspendedInvoiceId(inv.id);
    setSaleDate(inv.saleDate || getTodayJalali());
    setIsWalkIn(inv.isWalkIn);
    setCustomerId(inv.customerId || '');
    setInvoiceDiscount(inv.invoiceDiscountRial || 0);
    setInvoiceNotes(inv.notes || '');
    setCheckoutKey(`pos-resume-${inv.id}-${Date.now()}`);
    feedback.success(`فاکتور معلق ${inv.invoiceNo} (تاریخ ${toPersianDigits(inv.saleDate)}) بازیابی شد.`);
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
    if (!activeWarehouseId) {
      feedback.error('انبار پیش‌فرض صندوق فروش در تنظیمات انبار و COGS مشخص نشده است.');
      return;
    }
    if (!isWalkIn && !selectedCustomer) {
      feedback.error('لطفاً مشتری تعریف‌شده را انتخاب کنید یا حالت «مشتری عمومی» را بزنید.');
      return;
    }
    const defaultPos = db.posTerminals?.[0];
    setPayEntries([
      {
        method: defaultPos ? 'pos' : 'cash',
        amountRial: computedCart.netTotal,
        posTerminalId: defaultPos?.id,
        posTerminalName: defaultPos ? `${defaultPos.pspName} (${defaultPos.terminalId})` : undefined,
        cashDrawerId: openShift?.cashDrawerId || db.cashDrawers?.[0]?.id || 'main-drawer',
      },
    ]);
    setCashTendered(defaultPos ? '' : String(computedCart.netTotal));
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
          customerCreditLimit: !isWalkIn && selectedCustomer ? selectedCustomer.creditLimit ?? null : null,
          warehouseId: activeWarehouseId,
          warehouseName: activeWarehouseName || activeWarehouseId,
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
    setReverseTarget(inv);
    setReverseAction(inv.status === 'partially_returned' ? 'partial_return' : 'return');
    setReverseDate(getTodayJalali());
    setReverseReason('');
    setReverseDamaged(false);
    setReverseRefundMethod('auto');
    const initMap: Record<string, number> = {};
    for (const ln of inv.lines) {
      initMap[ln.lineId] = 0;
    }
    setPartialQtyMap(initMap);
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
      if (res.childReturnInvoice) {
        feedback.success(
          `مرجوعی جزئی با شماره ${res.childReturnInvoice.invoiceNo} و اسناد برگشتی متناسب ثبت شد.`
        );
      } else {
        feedback.success(`فاکتور ${reverseTarget.invoiceNo} با صدور اسناد برگشتی اصلاح شد.`);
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
      <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <ModuleHeader
          icon={<ShoppingCart className="w-5 h-5" />}
          title="صندوق فروش سریع (POS) و مدیریت شیفت"
          subtitle="صدور فاکتور با تاریخ قابل انتخاب در دوره فعال، پرداخت ترکیبی دقیق، انبار مشخص، مرجوعی کامل/جزئی و ثبت هم‌زمان دفترکل"
          periodName={activePeriodObj?.name || activePeriodId}
          recordCount={posReport?.totals?.finalizedCount || 0}
          recordLabel="فاکتور نهایی"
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
              { id: 'shifts', label: 'سوابق شیفت صندوق', icon: <Lock className="w-4 h-4" /> },
              { id: 'reports', label: 'گزارش‌های تحلیلی فروش', icon: <BarChart3 className="w-4 h-4" /> },
            ]}
          />
        </div>
      </div>

      {/* Explicit POS Warehouse Configuration Warning */}
      {!loading && !activeWarehouseId && (
        <div className="bg-amber-500/15 border border-amber-500/40 rounded-2xl p-3.5 flex items-start gap-2.5 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <strong>انبار پیش‌فرض صندوق فروش تعیین نشده است:</strong> برای جلوگیری از کسر موجودی از انبار اشتباه، لطفاً از ماژول «حسابداری ← انبار، ضایعات و COGS ← روش ارزش‌گذاری و حساب‌های COGS»، انبار پیش‌فرض فروش صندوقی (POS) این شعبه را انتخاب و ذخیره کنید.
          </div>
        </div>
      )}

      {/* TAB 1: FAST CHECKOUT WORKSPACE */}
      {tab === 'checkout' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* LEFT / PRODUCT PICKER & QUICK BEST-SELLER CARDS (7 cols) */}
          <div className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 text-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <Barcode className="w-4 h-4 text-sky-400 absolute right-3 top-3" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={handleBarcodeEnter}
                  placeholder="اسکن بارکد، کد یا نام کالا (Enter برای افزودن سریع)..."
                  className="w-full bg-slate-950 border border-slate-700 focus:border-sky-500 rounded-xl pr-10 pl-3 py-2.5 text-sm text-white outline-none"
                />
              </div>
              {activeWarehouseName && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-[11px] text-sky-300 font-bold">
                  <Warehouse className="w-3.5 h-3.5" />
                  <span>انبار فروش: {activeWarehouseName}</span>
                </div>
              )}
              {canManagePos && (
                <ErpButton
                  variant={pinEditMode ? 'primary' : 'secondary'}
                  size="sm"
                  icon={<Pin className="w-3.5 h-3.5" />}
                  onClick={() => setPinEditMode((v) => !v)}
                >
                  {pinEditMode ? 'پایان چینش پرفروش' : 'تنظیم پرفروش‌ها'}
                </ErpButton>
              )}
            </div>

            {/* Category filter strip */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() => setSelectedCategory('all')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 ${
                  selectedCategory === 'all' ? 'bg-sky-600 text-white' : 'bg-slate-950 text-slate-400 border border-slate-800'
                }`}
              >
                همه کالاها
              </button>
              {(db.productCategories || []).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(cat.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 ${
                    selectedCategory === cat.id ? 'bg-sky-600 text-white' : 'bg-slate-950 text-slate-400 border border-slate-800'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>

            {/* Suspended quick resume bar */}
            {suspendedInvoices.length > 0 && (
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-2.5 flex flex-wrap items-center gap-2 text-xs">
                <span className="font-bold text-amber-300">فاکتورهای معلق:</span>
                {suspendedInvoices.map((inv) => (
                  <button
                    key={inv.id}
                    type="button"
                    onClick={() => handleResumeSuspended(inv)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 border border-amber-500/40 text-amber-200 hover:bg-amber-500/20"
                  >
                    <PlayCircle className="w-3.5 h-3.5" />
                    <span>
                      {inv.invoiceNo} ({inv.customerName} — {toPersianDigits(inv.saleDate)})
                    </span>
                  </button>
                ))}
              </div>
            )}

            {/* Touch-friendly large product cards */}
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5 max-h-[62vh] overflow-y-auto pr-0.5">
              {filteredProducts.slice(0, 60).map((p) => {
                const isPinned = quickItems.some((q) => q.productId === p.id && q.isPinned);
                const price = roundRial(p.approvedPrice || p.salePrice || 0);
                const vatSt = getProductVatStatus(p).status;
                const liveStock = activeWarehouseId ? stockMap.get(p.id) ?? 0 : undefined;
                return (
                  <div
                    key={p.id}
                    onClick={() => (pinEditMode ? void togglePinProduct(p.id) : addProductToCart(p))}
                    className={`cursor-pointer select-none rounded-xl border p-3 transition-all flex flex-col justify-between min-h-[104px] ${
                      isPinned
                        ? 'bg-slate-950 border-sky-500/60 hover:border-sky-400'
                        : 'bg-slate-950/70 border-slate-800 hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-1">
                      <div className="text-xs font-black text-white leading-snug line-clamp-2">{p.name}</div>
                      {isPinned && <Pin className="w-3.5 h-3.5 text-sky-400 shrink-0" />}
                    </div>
                    <div className="pt-2 space-y-1">
                      <div className="flex items-center justify-between text-[11px] tabular-nums">
                        <span className="font-mono font-black text-emerald-300">{formatWithCommas(price)}</span>
                        <span className="text-slate-400">{p.unit || 'عدد'}</span>
                      </div>
                      <div className="flex items-center justify-between text-[10px]">
                        <span className={vatSt === 'unspecified' ? 'text-amber-400 font-bold' : 'text-slate-400'}>
                          {vatSt === 'taxable'
                            ? 'مشمول VAT'
                            : vatSt === 'exempt'
                              ? 'معاف'
                              : vatSt === 'special_rate'
                                ? 'نرخ خاص'
                                : 'VAT نامشخص!'}
                        </span>
                        {liveStock !== undefined && (
                          <span className={liveStock <= 0 ? 'text-rose-400 font-mono font-bold' : 'text-slate-400 font-mono'}>
                            موجودی: {toPersianDigits(liveStock)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* RIGHT / LIVE INVOICE CART & SUMMARY (5 cols) */}
          <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 text-slate-100 sticky top-3">
            {/* Invoice Date Picker + Active Period Validation */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-2.5 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <label className="font-bold text-slate-300 flex items-center gap-1.5 shrink-0">
                  <Calendar className="w-3.5 h-3.5 text-sky-400" />
                  <span>تاریخ فاکتور:</span>
                </label>
                <div className="w-44">
                  <ShamsiDatePicker value={saleDate} onChange={setSaleDate} />
                </div>
              </div>
              {saleDatePeriodError && (
                <div className="text-[11px] text-rose-300 flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{saleDatePeriodError}</span>
                </div>
              )}
            </div>

            {/* Customer selector */}
            <div className="flex flex-wrap items-center gap-2 text-xs pb-2 border-b border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setIsWalkIn(true);
                  setCustomerId('');
                }}
                className={`px-3 py-1.5 rounded-lg font-bold ${
                  isWalkIn ? 'bg-sky-600 text-white' : 'bg-slate-950 text-slate-400 border border-slate-800'
                }`}
              >
                مشتری عمومی
              </button>
              <button
                type="button"
                onClick={() => setIsWalkIn(false)}
                className={`px-3 py-1.5 rounded-lg font-bold inline-flex items-center gap-1 ${
                  !isWalkIn ? 'bg-sky-600 text-white' : 'bg-slate-950 text-slate-400 border border-slate-800'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5" />
                مشتری تعریف‌شده / اعتباری
              </button>
              {!isWalkIn && (
                <select
                  value={customerId}
                  onChange={(e) => setCustomerId(e.target.value)}
                  className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white"
                >
                  <option value="">-- انتخاب مشتری --</option>
                  {(db.customers || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.creditLimit ? `(سقف: ${formatWithCommas(c.creditLimit)})` : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {!isWalkIn && selectedCustomer && (
              <div className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 flex items-center justify-between text-[11px] tabular-nums">
                <span className="text-slate-400">
                  مانده نسیه باز: <strong className="text-amber-300 font-mono">{formatWithCommas(selectedCustomerOpenCredit)} ریال</strong>
                </span>
                <span className="text-slate-400">
                  سقف اعتبار: <strong className="text-emerald-300 font-mono">{formatWithCommas(selectedCustomer.creditLimit || 0)} ریال</strong>
                </span>
              </div>
            )}

            {/* Cart Lines */}
            <div className="space-y-2 max-h-[36vh] overflow-y-auto">
              {computedCart.lines.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                  کالا را از کارت‌های سمت راست انتخاب کنید یا بارکد را اسکن نمایید.
                </div>
              ) : (
                computedCart.lines.map(({ draft, calcLine }) => (
                  <div
                    key={draft.lineId}
                    className="bg-slate-950/80 border border-slate-800 rounded-xl p-2.5 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-white">{draft.product.name}</div>
                        <div className="text-[10px] text-slate-400">
                          فی: {formatWithCommas(draft.unitPrice)} ریال
                          {calcLine.allocatedInvoiceDiscount > 0
                            ? ` | سهم تخفیف کل: ${formatWithCommas(calcLine.allocatedInvoiceDiscount)}`
                            : ''}
                          {calcLine.vatAmount > 0 ? ` | مالیات: ${formatWithCommas(calcLine.vatAmount)}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setCart((prev) => prev.filter((x) => x.lineId !== draft.lineId))}
                        className="text-rose-400 hover:text-rose-300 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((x) =>
                                x.lineId === draft.lineId ? { ...x, qty: Math.max(0.1, Number((x.qty - 1).toFixed(3))) } : x
                              )
                            )
                          }
                          className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center justify-center"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="number"
                          step="0.05"
                          value={draft.qty}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((x) =>
                                x.lineId === draft.lineId ? { ...x, qty: Math.max(0.01, Number(e.target.value || 0)) } : x
                              )
                            )
                          }
                          className="w-16 text-center bg-slate-900 border border-slate-700 rounded-lg py-1 font-mono text-white"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((x) =>
                                x.lineId === draft.lineId ? { ...x, qty: Number((x.qty + 1).toFixed(3)) } : x
                              )
                            )
                          }
                          className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center justify-center"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <select
                          value={draft.saleMode}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((x) =>
                                x.lineId === draft.lineId ? { ...x, saleMode: e.target.value as PosSaleMode } : x
                              )
                            )
                          }
                          className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-white"
                        >
                          <option value="unit">تعداد</option>
                          <option value="package">بسته/جعبه</option>
                          <option value="weight">وزنی (کیلو)</option>
                        </select>
                      </div>
                      <div className="font-mono font-black text-emerald-300 tabular-nums">
                        {formatWithCommas(calcLine.lineNet)} ریال
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[10px]">
                      <div className="flex items-center gap-1">
                        <span className="text-slate-400 shrink-0">بسته‌بندی:</span>
                        <input
                          type="number"
                          min={0}
                          value={draft.packagingCost}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((x) =>
                                x.lineId === draft.lineId ? { ...x, packagingCost: Math.max(0, roundRial(Number(e.target.value || 0))) } : x
                              )
                            )
                          }
                          className="w-full bg-slate-900 border border-slate-800 rounded px-1.5 py-0.5 font-mono text-white text-left"
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="text-slate-400 shrink-0">تخفیف ردیف:</span>
                        <input
                          type="number"
                          min={0}
                          value={draft.lineDiscount}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((x) =>
                                x.lineId === draft.lineId ? { ...x, lineDiscount: Math.max(0, roundRial(Number(e.target.value || 0))) } : x
                              )
                            )
                          }
                          className="w-full bg-slate-900 border border-slate-800 rounded px-1.5 py-0.5 font-mono text-white text-left"
                        />
                      </div>
                    </div>
                    {calcLine.blockReason && (
                      <div className="text-[10px] text-amber-300 flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>{calcLine.blockReason}</span>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            {/* Totals Breakdown (100% identical to server) */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1.5 text-xs tabular-nums">
              <div className="flex justify-between text-slate-400">
                <span>جمع ناخالص ردیف‌ها (با بسته‌بندی):</span>
                <span className="font-mono">{formatWithCommas(computedCart.grossTotal)} ریال</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>تخفیف کل فاکتور (تخصیص متناسب پیش از VAT):</span>
                <input
                  type="number"
                  min={0}
                  value={invoiceDiscount}
                  onChange={(e) => setInvoiceDiscount(Math.max(0, roundRial(Number(e.target.value || 0))))}
                  className="w-28 text-left bg-slate-900 border border-slate-700 rounded-lg px-2 py-0.5 font-mono text-white"
                />
              </div>
              {computedCart.discountTotal > 0 && (
                <div className="flex justify-between text-slate-400 text-[11px]">
                  <span>جمع کل تخفیفات (ردیف + فاکتور):</span>
                  <span className="font-mono text-rose-300">-{formatWithCommas(computedCart.discountTotal)} ریال</span>
                </div>
              )}
              <div className="flex justify-between text-slate-400 text-[11px]">
                <span>مشمول VAT / معاف (پس از تخفیف):</span>
                <span className="font-mono">
                  {formatWithCommas(computedCart.taxableTotal)} / {formatWithCommas(computedCart.exemptTotal)}
                </span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>مالیات بر ارزش افزوده:</span>
                <span className="font-mono text-amber-300">{formatWithCommas(computedCart.vatTotal)} ریال</span>
              </div>
              <div className="flex justify-between items-center pt-2 border-t border-slate-800 text-base font-black">
                <span className="text-white">مبلغ قابل پرداخت:</span>
                <span className="font-mono text-emerald-400">{formatWithCommas(computedCart.netTotal)} ریال</span>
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

            {/* Actions */}
            <div className="grid grid-cols-2 gap-2">
              <ErpButton
                variant="secondary"
                size="md"
                icon={<PauseCircle className="w-4 h-4" />}
                disabled={cart.length === 0 || Boolean(saleDatePeriodError) || !activeWarehouseId}
                onClick={handleSuspendCart}
              >
                معلق‌سازی فاکتور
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
      )}

      {/* TAB 2: INVOICES LIST, PRINT, VOID & FULL/PARTIAL RETURN */}
      {tab === 'invoices' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden text-slate-100">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse tabular-nums">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">شماره فاکتور</th>
                  <th className="p-3">تاریخ فروش / ساعت</th>
                  <th className="p-3">مشتری</th>
                  <th className="p-3">مبلغ کل (ریال)</th>
                  <th className="p-3">مالیات</th>
                  <th className="p-3">نسیه باز</th>
                  <th className="p-3">اسناد دفترکل (فروش / COGS)</th>
                  <th className="p-3">وضعیت</th>
                  <th className="p-3">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {invoices.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="p-8 text-center text-slate-500">
                      هنوز فاکتور صندوقی ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  invoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-slate-800/30">
                      <td className="p-3 font-mono font-bold text-sky-300">
                        <div>{inv.invoiceNo}</div>
                        {inv.parentInvoiceId && (
                          <div className="text-[10px] text-amber-300">سند مرجوعی جزئی</div>
                        )}
                      </td>
                      <td className="p-3">
                        {toPersianDigits(inv.saleDate)} {inv.saleTime}
                      </td>
                      <td className="p-3 font-bold text-white">{inv.customerName}</td>
                      <td className="p-3 font-mono font-bold text-emerald-300">{formatWithCommas(inv.netTotal)}</td>
                      <td className="p-3 font-mono text-amber-300">{formatWithCommas(inv.vatTotal)}</td>
                      <td className="p-3 font-mono text-rose-300">{formatWithCommas(inv.creditBalanceRial)}</td>
                      <td className="p-3 font-mono text-[11px] text-slate-300">
                        {inv.saleVoucherNo || '—'} / {inv.cogsVoucherNo || '—'}
                      </td>
                      <td className="p-3 font-bold">
                        {inv.status === 'finalized' ? (
                          <span className="text-emerald-400">نهایی</span>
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
                      <td className="p-3 flex items-center gap-1.5">
                        {inv.status === 'suspended' && (
                          <ErpButton
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              handleResumeSuspended(inv);
                              setTab('checkout');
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
                              onClick={() => setReceiptInvoice(inv)}
                            >
                              رسید
                            </ErpButton>
                            {canManagePos && !inv.parentInvoiceId && (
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
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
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

      {/* MIXED PAYMENT SETTLEMENT MODAL */}
      {showPayModal && (
        <UnifiedModal isOpen={showPayModal} onClose={() => setShowPayModal(false)} title="تسویه فاکتور و پرداخت ترکیبی" maxWidthClass="max-w-2xl">
          <div className="space-y-4 text-right text-xs" dir="rtl">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 tabular-nums">
              <div>
                <div className="text-slate-300 font-bold">مبلغ قابل پرداخت فاکتور (تاریخ {toPersianDigits(saleDate)}):</div>
                <div className="text-[11px] text-slate-400">
                  انبار: {activeWarehouseName} | مشتری: {isWalkIn ? 'مشتری عمومی' : selectedCustomer?.name}
                </div>
              </div>
              <span className="text-lg font-mono font-black text-emerald-400">{formatWithCommas(computedCart.netTotal)} ریال</span>
            </div>

            <div className="space-y-2">
              {payEntries.map((p, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-end bg-slate-900/70 border border-slate-800 rounded-xl p-2.5">
                  <div className="col-span-3">
                    <label className="block text-[10px] text-slate-400 mb-1">روش پرداخت</label>
                    <select
                      value={p.method}
                      onChange={(e) => {
                        const m = e.target.value as PosPaymentMethod;
                        setPayEntries((prev) =>
                          prev.map((x, i) =>
                            i === idx
                              ? {
                                  ...x,
                                  method: m,
                                  posTerminalId: m === 'pos' ? db.posTerminals?.[0]?.id : undefined,
                                  posTerminalName:
                                    m === 'pos' && db.posTerminals?.[0]
                                      ? `${db.posTerminals[0].pspName} (${db.posTerminals[0].terminalId})`
                                      : undefined,
                                }
                              : x
                          )
                        );
                        if (m === 'cash' && !cashTendered) {
                          setCashTendered(String(p.amountRial || computedCart.netTotal));
                        }
                      }}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white"
                    >
                      <option value="cash">نقدی</option>
                      <option value="pos">کارتخوان (POS)</option>
                      <option value="bank_transfer">کارت‌به‌کارت / واریز</option>
                      <option value="cheque">چک</option>
                      <option value="credit" disabled={isWalkIn}>
                        نسیه (مشتری تعریف‌شده)
                      </option>
                    </select>
                  </div>
                  <div className="col-span-4">
                    <label className="block text-[10px] text-slate-400 mb-1">سهم این روش (ریال)</label>
                    <input
                      type="number"
                      value={p.amountRial}
                      onChange={(e) =>
                        setPayEntries((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, amountRial: roundRial(Number(e.target.value || 0)) } : x))
                        )
                      }
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white font-mono"
                    />
                  </div>
                  <div className="col-span-4">
                    {p.method === 'pos' && (
                      <>
                        <label className="block text-[10px] text-slate-400 mb-1">دستگاه کارتخوان</label>
                        <select
                          value={p.posTerminalId || ''}
                          onChange={(e) => {
                            const term = (db.posTerminals || []).find((t) => t.id === e.target.value);
                            setPayEntries((prev) =>
                              prev.map((x, i) =>
                                i === idx
                                  ? {
                                      ...x,
                                      posTerminalId: e.target.value,
                                      posTerminalName: term ? `${term.pspName} (${term.terminalId})` : e.target.value,
                                    }
                                  : x
                              )
                            );
                          }}
                          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white"
                        >
                          <option value="">-- انتخاب پوز --</option>
                          {(db.posTerminals || []).map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.pspName} ({t.terminalId})
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                    {p.method === 'cheque' && (
                      <>
                        <label className="block text-[10px] text-slate-400 mb-1">شماره چک</label>
                        <input
                          type="text"
                          value={p.chequeNo || ''}
                          onChange={(e) =>
                            setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, chequeNo: e.target.value } : x)))
                          }
                          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white font-mono"
                        />
                      </>
                    )}
                    {p.method === 'bank_transfer' && (
                      <>
                        <label className="block text-[10px] text-slate-400 mb-1">شماره پیگیری واریز</label>
                        <input
                          type="text"
                          value={p.bankTransferRef || ''}
                          onChange={(e) =>
                            setPayEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, bankTransferRef: e.target.value } : x)))
                          }
                          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white font-mono"
                        />
                      </>
                    )}
                  </div>
                  <div className="col-span-1 flex justify-end">
                    {payEntries.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPayEntries((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-rose-400 p-1.5"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() =>
                  setPayEntries((prev) => [...prev, { method: 'cash', amountRial: Math.max(0, payRemaining) }])
                }
              >
                افزودن ردیف پرداخت ترکیبی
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
                  <input
                    type="number"
                    value={cashTendered}
                    onChange={(e) => setCashTendered(e.target.value)}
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
              <select
                value={openDrawerId}
                onChange={(e) => setOpenDrawerId(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              >
                {(db.cashDrawers && db.cashDrawers.length > 0 ? db.cashDrawers : [{ id: 'main-drawer', name: 'صندوق اصلی' }]).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">تاریخ شیفت</label>
              <ShamsiDatePicker value={openShiftDate} onChange={setOpenShiftDate} />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">تنخواه / موجودی نقدی ابتدای شیفت (ریال)</label>
              <input
                type="number"
                value={openingCash}
                onChange={(e) => setOpeningCash(e.target.value)}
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
              <input
                type="number"
                min={1}
                value={payoutAmount}
                onChange={(e) => setPayoutAmount(e.target.value)}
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
              <input
                type="number"
                value={countedCash}
                onChange={(e) => setCountedCash(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">وجه تحویل‌شده به خزانه (ریال)</label>
              <input
                type="number"
                value={handedOverCash}
                onChange={(e) => setHandedOverCash(e.target.value)}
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
              <div className="text-[11px] text-slate-600">مشتری: {receiptInvoice.customerName}</div>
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
    </div>
  );
}
