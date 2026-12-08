/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Fast Operational POS & Cash Shift Panel (صندوق فروش سریع ERP)
 * - Touch & desktop optimized, uncluttered checkout workspace
 * - Instant barcode/code/name lookup + auto-ranked best-seller & manager-pinned cards
 * - Real unit / package / weight sale modes driven by Product settings
 * - Explicit VAT calculation per line (blocks unspecified/unapproved VAT without guessing)
 * - Suspend / resume multiple invoices
 * - Mixed payments (Cash w/ exact change, POS by terminal, Bank Transfer, Cheque, Credit w/ limit check)
 * - Shift open/close with counted cash, handed-over cash & discrepancy
 * - Receipt print view, permission-gated Void/Return with mandatory reason & history, and POS Reports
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
  Banknote,
  Building,
  FileCheck,
  Printer,
  RotateCcw,
  Pin,
  Lock,
  Unlock,
  BarChart3,
  Receipt,
  AlertTriangle,
  CheckCircle2,
  Search,
  UserCheck,
  RefreshCw,
} from 'lucide-react';
import type { AppDatabase, Product, User } from '../types';
import { roundRial } from '../shared/accounting';
import {
  computeInvoiceLineVat,
  VAT_ITEM_STATUS_LABELS_FA,
  type AccVatItemRule,
  type PosInvoiceLine,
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
  fetchPosInvoices,
  fetchPosQuickItems,
  fetchPosReports,
  fetchPosShifts,
  fetchVatItemRules,
  finalizePosInvoiceApi,
  openPosShiftApi,
  reversePosInvoiceApi,
  savePosQuickItemsApi,
  suspendPosInvoiceApi,
} from '../services/erpOperationsService';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../utils/persianUtils';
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

export default function PosManagement({ db, currentUser, activeBranchId, activePeriodId }: Props) {
  const feedback = useErpFeedback();
  const [tab, setTab] = useState<PosTab>('checkout');
  const [loading, setLoading] = useState(false);

  // Server state
  const [shifts, setShifts] = useState<PosShiftRecord[]>([]);
  const [invoices, setInvoices] = useState<PosInvoiceRecord[]>([]);
  const [quickItems, setQuickItems] = useState<PosQuickItemConfig[]>([]);
  const [vatRules, setVatRules] = useState<AccVatItemRule[]>([]);
  const [taxSettings, setTaxSettings] = useState<{ isApproved: boolean; vatRatePercent: number | null; vatOutputAccountId: string | null }>({
    isApproved: false,
    vatRatePercent: null,
    vatOutputAccountId: null,
  });
  const [stockMap, setStockMap] = useState<Map<string, number>>(new Map());
  const [posReport, setPosReport] = useState<any>(null);

  // Checkout state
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
  const [showCloseShiftModal, setShowCloseShiftModal] = useState(false);
  const [countedCash, setCountedCash] = useState('');
  const [handedOverCash, setHandedOverCash] = useState('');
  const [closeShiftNotes, setCloseShiftNotes] = useState('');

  // Receipt & Reverse modals
  const [receiptInvoice, setReceiptInvoice] = useState<PosInvoiceRecord | null>(null);
  const [reverseTarget, setReverseTarget] = useState<PosInvoiceRecord | null>(null);
  const [reverseAction, setReverseAction] = useState<'return' | 'void'>('return');
  const [reverseReason, setReverseReason] = useState('');
  const [reverseDamaged, setReverseDamaged] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const canManagePos = isAdminUser(currentUser) || canApproveAccountingVouchers(currentUser);
  const activeWarehouseId = db.warehouses?.[0]?.id || 'main';
  const activePeriodObj = db.periods.find((p) => p.id === activePeriodId);
  const openShift = useMemo(() => shifts.find((s) => s.status === 'open') || null, [shifts]);
  const suspendedInvoices = useMemo(() => invoices.filter((i) => i.status === 'suspended'), [invoices]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [shRes, invRes, qiRes, vrRes, balRes, repRes] = await Promise.all([
        fetchPosShifts(activePeriodId, activeBranchId),
        fetchPosInvoices(activePeriodId, activeBranchId),
        fetchPosQuickItems(activeBranchId),
        fetchVatItemRules(activePeriodId, activeBranchId),
        fetchInventoryBalances(activePeriodId, activeBranchId, { itemKind: 'product' }),
        fetchPosReports(activePeriodId, activeBranchId),
      ]);
      setShifts(shRes.shifts);
      setInvoices(invRes.invoices);
      setQuickItems(qiRes.items);
      setVatRules(vrRes.rules);
      setPosReport(repRes.report);
      const sm = new Map<string, number>();
      for (const r of balRes.rows) sm.set(r.itemId, (sm.get(r.itemId) || 0) + r.endingQty);
      setStockMap(sm);
      try {
        const txRes = await fetchTaxSummary(activePeriodId, activeBranchId);
        setTaxSettings({
          isApproved: Boolean(txRes.settings?.isApproved),
          vatRatePercent: txRes.settings?.vatRatePercent ?? null,
          vatOutputAccountId: txRes.settings?.vatOutputAccountId ?? null,
        });
      } catch {
        // Non-accounting cashier may not have accounting core permission; backend still enforces strictly
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری اطلاعات صندوق فروش');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Rank products: manager pinned first, then auto-sorted by POS sales volume, then name
  const rankedProducts = useMemo(() => {
    const pinnedMap = new Map(quickItems.filter((q) => q.isPinned).map((q) => [q.productId, q.sortOrder]));
    const freqMap = new Map<string, number>();
    for (const inv of invoices) {
      if (inv.status !== 'finalized') continue;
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

  const getProductVatStatus = useCallback(
    (product: Product): { status: VatItemStatus; specialRate: number | null } => {
      const exact = vatRules.find((r) => r.targetType === 'product' && r.targetId === product.id);
      if (exact && exact.vatStatus !== 'unspecified') {
        return { status: exact.vatStatus, specialRate: exact.specialRatePercent };
      }
      if (product.categoryId) {
        const cat = vatRules.find((r) => r.targetType === 'product_category' && r.targetId === product.categoryId);
        if (cat && cat.vatStatus !== 'unspecified') {
          return { status: cat.vatStatus, specialRate: cat.specialRatePercent };
        }
      }
      return { status: 'unspecified', specialRate: null };
    },
    [vatRules]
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

  // Compute live cart totals with explicit VAT snapshot
  const computedCart = useMemo(() => {
    let grossTotal = 0;
    let lineDiscountSum = 0;
    let taxableTotal = 0;
    let exemptTotal = 0;
    let vatTotal = 0;
    let totalCogs = 0;
    const blockers: string[] = [];

    const lines = cart.map((c) => {
      const baseStockQty = computeBaseStockQty(c.product, c.saleMode, c.qty);
      const lineGross = roundRial(c.qty * c.unitPrice) + roundRial(c.packagingCost);
      const { status, specialRate } = getProductVatStatus(c.product);
      const vat = computeInvoiceLineVat({
        grossAmount: lineGross,
        discountAmount: c.lineDiscount,
        vatStatus: status,
        specialRatePercent: specialRate,
        periodVatApproved: taxSettings.isApproved,
        periodVatRatePercent: taxSettings.vatRatePercent,
        hasRequiredVatAccount: Boolean(taxSettings.vatOutputAccountId) || taxSettings.isApproved,
      });
      if (vat.blockReason) blockers.push(`${c.product.name}: ${vat.blockReason}`);
      const unitCogs = roundRial(c.product.cogsPrice || c.product.purchaseCost || 0);
      const lineCogs = roundRial(baseStockQty * unitCogs);
      grossTotal += lineGross;
      lineDiscountSum += vat.discountAmount;
      taxableTotal += vat.taxableBase;
      exemptTotal += vat.exemptBase;
      vatTotal += vat.vatAmount;
      totalCogs += lineCogs;
      return { draft: c, baseStockQty, vat, unitCogs, lineCogs };
    });

    const discountTotal = Math.min(grossTotal, lineDiscountSum + Math.max(0, roundRial(invoiceDiscount)));
    const netTotal = Math.max(0, taxableTotal + exemptTotal - Math.max(0, roundRial(invoiceDiscount)) + vatTotal);
    return { lines, grossTotal, discountTotal, taxableTotal, exemptTotal, vatTotal, netTotal, totalCogs, blockers };
  }, [cart, invoiceDiscount, getProductVatStatus, taxSettings]);

  const selectedCustomer = useMemo(
    () => (db.customers || []).find((c) => c.id === customerId) || null,
    [db.customers, customerId]
  );

  const selectedCustomerOpenCredit = useMemo(() => {
    if (!selectedCustomer) return 0;
    return invoices
      .filter((i) => i.status === 'finalized' && i.customerId === selectedCustomer.id)
      .reduce((s, i) => s + i.creditBalanceRial, 0);
  }, [invoices, selectedCustomer]);

  const togglePinProduct = async (productId: string) => {
    const isPinned = quickItems.some((q) => q.productId === productId && q.isPinned);
    const next = isPinned
      ? quickItems.filter((q) => q.productId !== productId)
      : [...quickItems, { id: productId, branchId: activeBranchId, productId, sortOrder: quickItems.length + 1, isPinned: true, updatedBy: '', updatedAt: '' }];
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
    try {
      await suspendPosInvoiceApi(
        activePeriodId,
        {
          id: suspendedInvoiceId || undefined,
          shiftId: openShift?.id || null,
          saleDate: getTodayJalali(),
          isWalkIn,
          customerId: isWalkIn ? null : selectedCustomer?.id || null,
          customerName: isWalkIn ? 'مشتری عمومی' : selectedCustomer?.name || 'مشتری',
          warehouseId: activeWarehouseId,
          notes: invoiceNotes,
          lines: computedCart.lines.map(({ draft, baseStockQty, vat, unitCogs, lineCogs }) => ({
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
            lineGross: vat.grossAmount,
            lineDiscount: vat.discountAmount,
            vatStatus: vat.vatStatus,
            vatRatePercent: vat.appliedRatePercent,
            taxableBase: vat.taxableBase,
            exemptBase: vat.exemptBase,
            vatAmount: vat.vatAmount,
            lineNet: vat.lineTotalWithTax,
            unitCogsRial: unitCogs,
            lineCogsRial: lineCogs,
          })),
        },
        activeBranchId
      );
      feedback.success('فاکتور جاری معلق شد و می‌توانید مشتری بعدی را ثبت کنید.');
      setCart([]);
      setSuspendedInvoiceId(null);
      setInvoiceDiscount(0);
      setInvoiceNotes('');
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در معلق‌سازی فاکتور');
    }
  };

  const handleResumeSuspended = (inv: PosInvoiceRecord) => {
    const restored: CartLineDraft[] = inv.lines.map((ln) => {
      const prod = (db.products || []).find((p) => p.id === ln.productId) || {
        id: ln.productId,
        code: ln.productCode,
        name: ln.productName,
        unit: (ln.unit as any) || 'عدد',
        salePrice: ln.unitPrice,
      } as Product;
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
    setIsWalkIn(inv.isWalkIn);
    setCustomerId(inv.customerId || '');
    setInvoiceNotes(inv.notes || '');
    feedback.success(`فاکتور معلق ${inv.invoiceNo} بازیابی شد.`);
  };

  const openPaymentModal = () => {
    if (cart.length === 0) {
      feedback.error('سبد خرید خالی است.');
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
    setCashTendered(String(computedCart.netTotal));
    setShowPayModal(true);
  };

  const payAllocated = payEntries.reduce((s, p) => s + roundRial(p.amountRial || 0), 0);
  const payRemaining = computedCart.netTotal - payAllocated;
  const cashAssigned = payEntries.filter((p) => p.method === 'cash').reduce((s, p) => s + roundRial(p.amountRial || 0), 0);
  const changeDue = Math.max(0, roundRial(Number(cashTendered || 0)) - cashAssigned);

  const handleFinalizeSale = async () => {
    setSubmittingSale(true);
    try {
      const res = await finalizePosInvoiceApi(
        activePeriodId,
        {
          id: suspendedInvoiceId || undefined,
          shiftId: openShift?.id || null,
          saleDate: getTodayJalali(),
          isWalkIn,
          customerId: isWalkIn ? null : selectedCustomer?.id || null,
          customerCode: isWalkIn ? null : selectedCustomer?.code || null,
          customerName: isWalkIn ? 'مشتری عمومی' : selectedCustomer?.name || 'مشتری',
          customerCreditLimit: !isWalkIn && selectedCustomer ? selectedCustomer.creditLimit ?? null : null,
          warehouseId: activeWarehouseId,
          invoiceDiscountRial: invoiceDiscount,
          lines: computedCart.lines.map(({ draft, baseStockQty, unitCogs }) => ({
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
            unitCogsRial: unitCogs,
            note: draft.note,
          })),
          payments: payEntries,
          cashReceivedRial: cashAssigned > 0 ? Math.max(cashAssigned, roundRial(Number(cashTendered || cashAssigned))) : 0,
          notes: invoiceNotes,
        },
        activeBranchId
      );
      feedback.success(
        `فاکتور ${res.invoice.invoiceNo} با موفقیت نهایی شد (سند فروش: ${res.invoice.saleVoucherNo || 'ثبت شد'}).`
      );
      setShowPayModal(false);
      setCart([]);
      setSuspendedInvoiceId(null);
      setInvoiceDiscount(0);
      setInvoiceNotes('');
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
          shiftDate: getTodayJalali(),
          openingCashRial: Number(openingCash || 0),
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

  const handleReverseInvoice = async () => {
    if (!reverseTarget) return;
    try {
      await reversePosInvoiceApi(
        activePeriodId,
        reverseTarget.id,
        {
          action: reverseAction,
          reason: reverseReason,
          reversalDate: getTodayJalali(),
          isDamagedWaste: reverseDamaged,
        },
        activeBranchId
      );
      feedback.success(`فاکتور ${reverseTarget.invoiceNo} با صدور اسناد برگشتی اصلاح شد.`);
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
          subtitle="صدور سریع فاکتور با بارکد و لمسی، پرداخت ترکیبی، کنترل سقف اعتبار و ثبت هم‌زمان انبار، COGS، ارزش افزوده و دفترکل"
          periodName={activePeriodObj?.name || activePeriodId}
          recordCount={posReport?.totals?.finalizedCount || 0}
          recordLabel="فاکتور نهایی"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {openShift ? (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs">
                  <Unlock className="w-3.5 h-3.5 text-emerald-500" />
                  <span className="font-bold text-emerald-700 dark:text-emerald-300">
                    شیفت باز: {openShift.shiftNo} ({openShift.cashDrawerName})
                  </span>
                  <span className="font-mono text-slate-600 dark:text-slate-300">
                    نقدی مورد انتظار: {formatWithCommas(openShift.expectedCashRial)}
                  </span>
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
                  onClick={() => setShowOpenShiftModal(true)}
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
                    <span>{inv.invoiceNo} ({inv.customerName})</span>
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
                const liveStock = stockMap.get(p.id);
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
                          {vatSt === 'taxable' ? 'مشمول VAT' : vatSt === 'exempt' ? 'معاف' : vatSt === 'special_rate' ? 'نرخ خاص' : 'VAT نامشخص!'}
                        </span>
                        {liveStock !== undefined && (
                          <span className={liveStock <= 0 ? 'text-rose-400 font-mono' : 'text-slate-400 font-mono'}>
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
            <div className="space-y-2 max-h-[38vh] overflow-y-auto">
              {computedCart.lines.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                  کالا را از کارت‌های سمت راست انتخاب کنید یا بارکد را اسکن نمایید.
                </div>
              ) : (
                computedCart.lines.map(({ draft, vat }) => (
                  <div
                    key={draft.lineId}
                    className="bg-slate-950/80 border border-slate-800 rounded-xl p-2.5 space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-white">{draft.product.name}</div>
                        <div className="text-[10px] text-slate-400">
                          فی: {formatWithCommas(draft.unitPrice)} ریال
                          {vat.vatAmount > 0 ? ` | مالیات: ${formatWithCommas(vat.vatAmount)}` : ''}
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
                        {formatWithCommas(vat.lineTotalWithTax)} ریال
                      </div>
                    </div>
                    {vat.blockReason && (
                      <div className="text-[10px] text-amber-300 flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>{vat.blockReason}</span>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            {/* Totals Breakdown */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1.5 text-xs tabular-nums">
              <div className="flex justify-between text-slate-400">
                <span>جمع ناخالص ردیف‌ها:</span>
                <span className="font-mono">{formatWithCommas(computedCart.grossTotal)} ریال</span>
              </div>
              <div className="flex items-center justify-between text-slate-400">
                <span>تخفیف فاکتور (ریال):</span>
                <input
                  type="number"
                  min={0}
                  value={invoiceDiscount}
                  onChange={(e) => setInvoiceDiscount(Math.max(0, Number(e.target.value || 0)))}
                  className="w-28 text-left bg-slate-900 border border-slate-700 rounded-lg px-2 py-0.5 font-mono text-white"
                />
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

            {/* Actions */}
            <div className="grid grid-cols-2 gap-2">
              <ErpButton
                variant="secondary"
                size="md"
                icon={<PauseCircle className="w-4 h-4" />}
                disabled={cart.length === 0}
                onClick={handleSuspendCart}
              >
                معلق‌سازی فاکتور
              </ErpButton>
              <ErpButton
                variant="primary"
                size="md"
                icon={<CreditCard className="w-4 h-4" />}
                disabled={cart.length === 0}
                onClick={openPaymentModal}
              >
                تسویه و ثبت نهایی
              </ErpButton>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: INVOICES LIST, PRINT, VOID & RETURN */}
      {tab === 'invoices' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden text-slate-100">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse tabular-nums">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">شماره فاکتور</th>
                  <th className="p-3">تاریخ / ساعت</th>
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
                      <td className="p-3 font-mono font-bold text-sky-300">{inv.invoiceNo}</td>
                      <td className="p-3">{toPersianDigits(inv.saleDate)} {inv.saleTime}</td>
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
                        ) : inv.status === 'suspended' ? (
                          <span className="text-amber-300">معلق</span>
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
                        {inv.status === 'finalized' && (
                          <>
                            <ErpButton
                              variant="secondary"
                              size="sm"
                              icon={<Printer className="w-3.5 h-3.5" />}
                              onClick={() => setReceiptInvoice(inv)}
                            >
                              رسید
                            </ErpButton>
                            {canManagePos && (
                              <ErpButton
                                variant="danger"
                                size="sm"
                                icon={<RotateCcw className="w-3.5 h-3.5" />}
                                onClick={() => setReverseTarget(inv)}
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
                    <td colSpan={9} className="p-8 text-center text-slate-500">
                      شیفتی ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  shifts.map((s) => (
                    <tr key={s.id}>
                      <td className="p-3 font-mono font-bold text-sky-300">{s.shiftNo}</td>
                      <td className="p-3">
                        <div className="font-bold text-white">{s.cashDrawerName}</div>
                        <div className="text-[10px] text-slate-400">{s.cashierName} — {toPersianDigits(s.shiftDate)}</div>
                      </td>
                      <td className="p-3 font-mono">{formatWithCommas(s.openingCashRial)}</td>
                      <td className="p-3 font-mono text-emerald-300">{formatWithCommas(s.cashSalesRial)}</td>
                      <td className="p-3 font-mono text-sky-300">{formatWithCommas(s.posSalesRial)}</td>
                      <td className="p-3 font-mono font-bold">{formatWithCommas(s.expectedCashRial)}</td>
                      <td className="p-3 font-mono">{s.countedCashRial !== null && s.countedCashRial !== undefined ? formatWithCommas(s.countedCashRial) : '—'}</td>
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

      {/* TAB 4: POS REPORTS */}
      {tab === 'reports' && posReport && (
        <div className="space-y-4 text-slate-100">
          <KpiStrip
            items={[
              {
                label: 'فروش خالص (با مالیات)',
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
                  <span>{m.method} ({toPersianDigits(m.count)} تراکنش)</span>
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
                  <span>{p.productName} ({toPersianDigits(p.qty)})</span>
                  <strong className="font-mono text-white">{formatWithCommas(p.netTotal)} ریال</strong>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* MIXED PAYMENT SETTLEMENT MODAL */}
      {showPayModal && (
        <UnifiedModal isOpen={showPayModal} onClose={() => setShowPayModal(false)} title="تسویه فاکتور و پرداخت ترکیبی" maxWidthClass="max-w-2xl">
          <div className="space-y-4 text-right text-xs" dir="rtl">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 flex items-center justify-between tabular-nums">
              <span className="text-slate-300 font-bold">مبلغ قابل پرداخت فاکتور:</span>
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
                                  posTerminalName: m === 'pos' && db.posTerminals?.[0] ? `${db.posTerminals[0].pspName} (${db.posTerminals[0].terminalId})` : undefined,
                                }
                              : x
                          )
                        );
                      }}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white"
                    >
                      <option value="cash">نقدی</option>
                      <option value="pos">کارتخوان (POS)</option>
                      <option value="bank_transfer">کارت‌به‌کارت / واریز</option>
                      <option value="cheque">چک</option>
                      <option value="credit" disabled={isWalkIn}>نسیه (مشتری تعریف‌شده)</option>
                    </select>
                  </div>
                  <div className="col-span-4">
                    <label className="block text-[10px] text-slate-400 mb-1">مبلغ (ریال)</label>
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
              <div className="grid grid-cols-2 gap-3 bg-slate-900 border border-slate-800 rounded-xl p-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">وجه نقد دریافتی از مشتری (ریال)</label>
                  <input
                    type="number"
                    value={cashTendered}
                    onChange={(e) => setCashTendered(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 font-mono text-white"
                  />
                </div>
                <div className="flex flex-col justify-center">
                  <span className="text-[11px] text-slate-400">باقی‌مانده قابل عودت به مشتری:</span>
                  <strong className="text-base font-mono text-amber-300">{formatWithCommas(changeDue)} ریال</strong>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-800">
              <div className={payRemaining === 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                {payRemaining === 0
                  ? 'مبالغ پرداختی دقیقاً برابر فاکتور است.'
                  : `مانده تسویه‌نشده: ${formatWithCommas(payRemaining)} ریال`}
              </div>
              <div className="flex gap-2">
                <ErpButton variant="secondary" size="sm" onClick={() => setShowPayModal(false)}>
                  انصراف
                </ErpButton>
                <ErpButton
                  variant="primary"
                  size="sm"
                  disabled={submittingSale || payRemaining !== 0}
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
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">تنخواه / موجودی نقدی ابتدای شیفت (ریال)</label>
              <input
                type="number"
                value={openingCash}
                onChange={(e) => setOpeningCash(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowOpenShiftModal(false)}>انصراف</ErpButton>
              <ErpButton variant="primary" size="sm" onClick={handleOpenShift}>شروع شیفت</ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* CLOSE SHIFT MODAL */}
      {showCloseShiftModal && openShift && (
        <UnifiedModal isOpen={showCloseShiftModal} onClose={() => setShowCloseShiftModal(false)} title={`بستن شیفت ${openShift.shiftNo}`} maxWidthClass="max-w-md">
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-1 tabular-nums">
              <div className="flex justify-between"><span>موجودی ابتدای شیفت:</span><strong className="font-mono">{formatWithCommas(openShift.openingCashRial)}</strong></div>
              <div className="flex justify-between"><span>فروش نقدی شیفت:</span><strong className="font-mono text-emerald-300">{formatWithCommas(openShift.cashSalesRial)}</strong></div>
              <div className="flex justify-between"><span>مرجوعی نقدی:</span><strong className="font-mono text-rose-300">{formatWithCommas(openShift.returnsCashRial)}</strong></div>
              <div className="flex justify-between border-t border-slate-800 pt-1"><span>نقدی مورد انتظار:</span><strong className="font-mono text-amber-300">{formatWithCommas(openShift.expectedCashRial)}</strong></div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">موجودی نقدی شمارش‌شده (ریال)</label>
              <input type="number" value={countedCash} onChange={(e) => setCountedCash(e.target.value)} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">وجه تحویل‌شده به خزانه (ریال)</label>
              <input type="number" value={handedOverCash} onChange={(e) => setHandedOverCash(e.target.value)} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">توضیحات</label>
              <input type="text" value={closeShiftNotes} onChange={(e) => setCloseShiftNotes(e.target.value)} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowCloseShiftModal(false)}>انصراف</ErpButton>
              <ErpButton variant="danger" size="sm" onClick={handleCloseShift}>تأیید و بستن شیفت</ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* REVERSE / VOID / RETURN MODAL */}
      {reverseTarget && (
        <UnifiedModal isOpen={Boolean(reverseTarget)} onClose={() => setReverseTarget(null)} title={`ابطال / مرجوعی فاکتور ${reverseTarget.invoiceNo}`} maxWidthClass="max-w-md">
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <p className="text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl p-2.5">
              فاکتور نهایی‌شده حذف فیزیکی نمی‌شود؛ با صدور اسناد برگشتی دفترکل (فروش، مالیات، COGS و دریافت) و بازگشت انبار اصلاح خواهد شد.
            </p>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">نوع عملیات</label>
              <select value={reverseAction} onChange={(e) => setReverseAction(e.target.value as any)} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white">
                <option value="return">مرجوعی از فروش</option>
                <option value="void">ابطال فاکتور</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">علت (الزامی)</label>
              <textarea rows={2} value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white" />
            </div>
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input type="checkbox" checked={reverseDamaged} onChange={(e) => setReverseDamaged(e.target.checked)} />
              <span>کالای برگشتی غیرقابل فروش است (ثبت در «ضایعات ناشی از برگشتی مشتری»)</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setReverseTarget(null)}>انصراف</ErpButton>
              <ErpButton variant="danger" size="sm" onClick={handleReverseInvoice}>ثبت برگشتی رسمی</ErpButton>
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
                شماره: {receiptInvoice.invoiceNo} | تاریخ: {toPersianDigits(receiptInvoice.saleDate)} {receiptInvoice.saleTime}
              </div>
              <div className="text-[11px] text-slate-600">مشتری: {receiptInvoice.customerName}</div>
            </div>
            <div className="divide-y divide-slate-200 tabular-nums">
              {receiptInvoice.lines.map((l) => (
                <div key={l.lineId} className="py-1.5 flex justify-between">
                  <span>{l.productName} × {toPersianDigits(l.qty)}</span>
                  <strong className="font-mono">{formatWithCommas(l.lineNet)}</strong>
                </div>
              ))}
            </div>
            <div className="border-t border-dashed border-slate-300 pt-2 space-y-1 tabular-nums">
              <div className="flex justify-between"><span>مالیات ارزش افزوده:</span><span className="font-mono">{formatWithCommas(receiptInvoice.vatTotal)}</span></div>
              <div className="flex justify-between font-black text-sm"><span>جمع کل:</span><span className="font-mono">{formatWithCommas(receiptInvoice.netTotal)} ریال</span></div>
              {receiptInvoice.changeDueRial > 0 && (
                <div className="flex justify-between text-slate-600"><span>باقی‌مانده نقدی:</span><span className="font-mono">{formatWithCommas(receiptInvoice.changeDueRial)} ریال</span></div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2 print:hidden">
              <ErpButton variant="secondary" size="sm" onClick={() => setReceiptInvoice(null)}>بستن</ErpButton>
              <ErpButton variant="primary" size="sm" icon={<Printer className="w-3.5 h-3.5" />} onClick={() => window.print()}>چاپ رسید</ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
}
