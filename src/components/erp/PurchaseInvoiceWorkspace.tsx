/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Official Server-Backed Purchase Invoice & Physical Goods Receipt Workspace (Phase 1).
 * Integrated inside ItemManagement -> Purchases sub-tab while preserving legacy archive & Excel import.
 *
 * Guarantees:
 * - Manual Shamsi effective date validated on server against active fiscal period & month lock
 * - Main Unit OR Purchase Unit entry with immutable conversion snapshot & price-unit clarity
 * - Header + per-line descriptions & editable auto-summary
 * - Creditable vs Non-Creditable VAT & Allocatable Ancillary/Freight Costs (Amount / Qty / Weight)
 * - Combined (simultaneous receipt+invoice) OR Separate Physical Goods Receipts (partial/multi-stage)
 * - Atomic ERP numbering separated from Vendor Invoice No
 * - Immutable finalized invoices (reverse-only) + draft-only delete
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  PackageCheck,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Truck,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import {
  calculatePurchaseInvoiceLines,
  roundQtyPrecision,
  type ErpPurchaseInvoiceRecord,
  type ErpPurchaseReceiptRecord,
  type PurchaseAncillaryAllocationBasis,
  type PurchaseAncillaryCostLine,
  type PurchaseInvoiceLineInput,
  type PurchaseWorkflowMode,
} from '../../shared/erpSuite';
import {
  bulkPurchaseInvoicesApi,
  createErpPurchaseInvoiceApi,
  deleteDraftPurchaseInvoiceApi,
  fetchErpPurchaseInvoices,
  fetchErpPurchaseReceipts,
  recordErpPurchaseReceiptApi,
  reversePurchaseInvoiceApi,
} from '../../services/erpSuiteService';
import { fetchAccounts, fetchTaxSummary } from '../../services/accountingService';
import { resolveItemPackWeight } from '../../shared/itemSpecs';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  onUpdateDb?: (updated: AppDatabase) => void;
  activeBranchId: string;
  activePeriodId: string;
  canApprove: boolean;
  onOfficialStatsChange?: (stats: { count: number; totalRial: number }) => void;
}

interface DraftPurchaseLine {
  lineId: string;
  itemId: string;
  unitMode: 'main' | 'purchase';
  enteredQty: string;
  conversionFactor: string;
  unitPriceRial: string;
  lineDiscountRial: string;
  weightKg: string;
  vatStatus: 'exempt' | 'taxable' | 'special_rate';
  specialRatePercent: string;
  isCreditableInput: boolean;
  description: string;
}

const makeEmptyLine = (): DraftPurchaseLine => ({
  lineId: `pl-${Math.random().toString(36).slice(2, 9)}`,
  itemId: '',
  unitMode: 'main',
  enteredQty: '1',
  conversionFactor: '1',
  unitPriceRial: '0',
  lineDiscountRial: '0',
  weightKg: '0',
  vatStatus: 'exempt',
  specialRatePercent: '',
  isCreditableInput: true,
  description: '',
});

export const PurchaseInvoiceWorkspace: React.FC<Props> = ({
  db,
  onUpdateDb,
  activeBranchId,
  activePeriodId,
  canApprove,
  onOfficialStatsChange,
}) => {
  const feedback = useErpFeedback();
  const [invoices, setInvoices] = useState<ErpPurchaseInvoiceRecord[]>([]);
  const [receipts, setReceipts] = useState<ErpPurchaseReceiptRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<Set<string>>(new Set());
  const [bulkReport, setBulkReport] = useState<{ succeeded: number; failed: number; results: Array<{ id: string; docNo?: string; ok: boolean; error?: string }> } | null>(null);

  const [periodVatApproved, setPeriodVatApproved] = useState(false);
  const [periodVatRate, setPeriodVatRate] = useState<number | null>(null);
  const [hasPurchaseVatAccount, setHasPurchaseVatAccount] = useState(false);

  // Filters & view mode
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [showComposer, setShowComposer] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Composer form
  const [effectiveDate, setEffectiveDate] = useState(getTodayJalali());
  const [vendorInvoiceNo, setVendorInvoiceNo] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [supplierManualName, setSupplierManualName] = useState('');
  const [warehouseId, setWarehouseId] = useState(db.warehouses?.[0]?.id || 'main');
  const [workflowMode, setWorkflowMode] = useState<PurchaseWorkflowMode>('combined');
  const [description, setDescription] = useState('');
  const [customSummary, setCustomSummary] = useState('');
  const [updateCatalogPrice, setUpdateCatalogPrice] = useState(false);
  const [ancillaryBasis, setAncillaryBasis] = useState<PurchaseAncillaryAllocationBasis>('amount');
  const [ancillaryCosts, setAncillaryCosts] = useState<PurchaseAncillaryCostLine[]>([]);
  const [lines, setLines] = useState<DraftPurchaseLine[]>([makeEmptyLine()]);

  // Partial receipt modal
  const [receiptModalInv, setReceiptModalInv] = useState<ErpPurchaseInvoiceRecord | null>(null);
  const [receiptDate, setReceiptDate] = useState(getTodayJalali());
  const [receiptDesc, setReceiptDesc] = useState('');
  const [receiptQtyMap, setReceiptQtyMap] = useState<Record<string, string>>({});

  // Reversal modal
  const [reverseModalInv, setReverseModalInv] = useState<ErpPurchaseInvoiceRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseDate, setReverseDate] = useState(getTodayJalali());

  const warehouses = useMemo(
    () =>
      db.warehouses && db.warehouses.length > 0
        ? db.warehouses
        : [{ id: 'main', name: 'انبار مرکزی' }],
    [db.warehouses]
  );

  const periodItems = useMemo(
    () =>
      (db.items || []).filter(
        (i) => (!i.periodId || i.periodId === activePeriodId) && i.isActive !== false
      ),
    [db.items, activePeriodId]
  );

  const periodSuppliers = useMemo(
    () => (db.suppliers || []).filter((s) => !s.periodId || s.periodId === activePeriodId),
    [db.suppliers, activePeriodId]
  );

  const itemsMap = useMemo(() => new Map(periodItems.map((i) => [i.id, i])), [periodItems]);
  const itemOptions = useMemo(
    () =>
      periodItems.map((i) => ({
        value: i.id,
        label: `${i.code ? `[${i.code}] ` : ''}${i.name} (${i.unit || 'کیلوگرم'})`,
      })),
    [periodItems]
  );

  const supplierOptions = useMemo(
    () => [
      { value: '', label: '— انتخاب تأمین‌کننده یا ورود دستی —' },
      ...periodSuppliers.map((s) => ({
        value: s.id,
        label: `${s.name}${s.companyName ? ` (${s.companyName})` : ''}`,
      })),
    ],
    [periodSuppliers]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [invRes, recRes, taxRes, accRes] = await Promise.all([
        fetchErpPurchaseInvoices(activePeriodId, undefined, activeBranchId),
        fetchErpPurchaseReceipts(activePeriodId, undefined, activeBranchId),
        fetchTaxSummary(activePeriodId, activeBranchId).catch(() => null),
        fetchAccounts(activeBranchId).catch(() => null),
      ]);
      const list = invRes.invoices || [];
      setInvoices(list);
      setReceipts(recRes.receipts || []);
      onOfficialStatsChange?.({
        count: list.filter((x) => x.status !== 'reversed').length,
        totalRial: list
          .filter((x) => x.status !== 'reversed')
          .reduce((s, x) => s + (x.netPayableRial || 0), 0),
      });
      const hasDefaultVatAcc = Boolean(
        accRes?.accounts?.some((a) => a.isActive && (a.code === '1401' || a.code === '1402'))
      );
      if (taxRes?.settings) {
        setPeriodVatApproved(Boolean(taxRes.settings.isApproved));
        setPeriodVatRate(taxRes.settings.vatRatePercent ?? null);
        setHasPurchaseVatAccount(
          Boolean(
            taxRes.settings.vatInputAccountId ||
              (taxRes.settings as any).vatPurchaseAccountId ||
              hasDefaultVatAcc
          )
        );
      } else {
        setHasPurchaseVatAccount(hasDefaultVatAcc);
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری فاکتورهای خرید رسمی');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback, onOfficialStatsChange]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Build calculation input for live preview
  const calcInputs: PurchaseInvoiceLineInput[] = useMemo(
    () =>
      lines
        .filter((l) => l.itemId)
        .map((l) => {
          const item = itemsMap.get(l.itemId);
          const baseUnit = item?.unit || 'کیلوگرم';
          const purchaseUnit = item?.purchaseUnit || baseUnit;
          const enteredUnit = l.unitMode === 'purchase' ? purchaseUnit : baseUnit;
          const itemPackFactor = item ? resolveItemPackWeight(item) || 1 : 1;
          const factor = l.unitMode === 'main' ? 1 : Number(l.conversionFactor || itemPackFactor || 1);
          return {
            lineId: l.lineId,
            itemKind: 'item',
            itemId: l.itemId,
            itemCode: item?.code || '',
            itemName: item?.name || '',
            unitMode: l.unitMode,
            enteredUnit,
            enteredQty: Number(l.enteredQty || 0),
            conversionFactor: factor,
            baseUnit,
            unitPriceRial: Number(l.unitPriceRial || 0),
            lineDiscountRial: Number(l.lineDiscountRial || 0),
            weightKg: Number(l.weightKg || 0),
            vatStatus: l.vatStatus,
            specialRatePercent: l.vatStatus === 'special_rate' ? Number(l.specialRatePercent || 0) : null,
            isCreditableInput: l.isCreditableInput,
            description: l.description,
          };
        }),
    [lines, itemsMap]
  );

  const preview = useMemo(
    () =>
      calculatePurchaseInvoiceLines({
        lines: calcInputs,
        ancillaryCosts,
        ancillaryAllocationBasis: ancillaryBasis,
        periodVatApproved,
        periodVatRatePercent: periodVatRate,
        hasPurchaseVatAccount,
      }),
    [calcInputs, ancillaryCosts, ancillaryBasis, periodVatApproved, periodVatRate, hasPurchaseVatAccount]
  );

  const updateLine = (idx: number, patch: Partial<DraftPurchaseLine>) => {
    setLines((prev) =>
      prev.map((ln, i) => {
        if (i !== idx) return ln;
        const next = { ...ln, ...patch };
        if (patch.itemId !== undefined) {
          const it = itemsMap.get(patch.itemId);
          if (it) {
            const conv = Number(resolveItemPackWeight(it) || 1);
            next.unitMode = 'main';
            next.conversionFactor = String(conv > 0 ? conv : 1);
            next.unitPriceRial = String(Math.round(it.unitPrice || 0));
          }
        }
        if (patch.unitMode !== undefined) {
          const it = itemsMap.get(next.itemId);
          if (patch.unitMode === 'main') {
            next.conversionFactor = '1';
            if (it?.unitPrice) next.unitPriceRial = String(Math.round(it.unitPrice));
          } else {
            const conv = Number((it ? resolveItemPackWeight(it) : 1) || 1);
            next.conversionFactor = String(conv > 0 ? conv : 1);
            if (it?.unitPrice) next.unitPriceRial = String(Math.round(it.unitPrice * (conv > 0 ? conv : 1)));
          }
        }
        return next;
      })
    );
  };

  const handleSubmitInvoice = async (finalizeImmediately: boolean) => {
    const sup = (db.suppliers || []).find((s) => s.id === supplierId);
    const resolvedSupplierName = sup?.name || supplierManualName.trim();
    if (!resolvedSupplierName) {
      feedback.error('انتخاب یا وارد کردن نام تأمین‌کننده الزامی است.');
      return;
    }
    if (calcInputs.length === 0) {
      feedback.error('حداقل یک ردیف کالا انتخاب کنید.');
      return;
    }
    if (preview.blockers.length > 0) {
      feedback.error(preview.blockers[0]);
      return;
    }
    const wh = warehouses.find((w) => w.id === warehouseId);
    setSubmitting(true);
    try {
      const res = await createErpPurchaseInvoiceApi(
        activePeriodId,
        {
          vendorInvoiceNo: vendorInvoiceNo.trim() || null,
          effectiveDate,
          supplierId: sup?.id || null,
          supplierName: resolvedSupplierName,
          supplierGroupKey: (sup as any)?.category || '__default__',
          supplierNationalId: (sup as any)?.nationalId || null,
          warehouseId,
          warehouseName: wh?.name || warehouseId,
          workflowMode,
          finalizeImmediately,
          description: description.trim() || undefined,
          autoSummary: customSummary.trim() || preview.autoSummary,
          lines: calcInputs,
          ancillaryCosts,
          ancillaryAllocationBasis: ancillaryBasis,
          updateCatalogPrice,
        },
        activeBranchId
      );

      // Optional controlled catalog base-unit price update if explicitly checked & finalized
      if (finalizeImmediately && updateCatalogPrice && onUpdateDb) {
        const updatedItems = (db.items || []).map((it) => {
          const hit = res.invoice.lines.find((l) => l.itemId === it.id);
          if (!hit || !(hit.landedBaseUnitCostRial > 0)) return it;
          return {
            ...it,
            unitPrice: hit.landedBaseUnitCostRial,
            priceHistory: [
              ...(it.priceHistory || []),
              {
                date: effectiveDate,
                price: hit.landedBaseUnitCostRial,
                supplier: resolvedSupplierName,
                note: `بروزرسانی از فاکتور خرید ${res.invoice.docNo}`,
              },
            ],
          };
        });
        onUpdateDb({ ...db, items: updatedItems });
      }

      feedback.success(
        finalizeImmediately
          ? `فاکتور خرید ${res.invoice.docNo} قطعی شد${res.invoice.journalVoucherNo ? ` (سند حسابداری #${toPersianDigits(res.invoice.journalVoucherNo)})` : ''}.`
          : `پیش‌نویس فاکتور خرید ${res.invoice.docNo} ذخیره شد.`
      );
      setVendorInvoiceNo('');
      setDescription('');
      setCustomSummary('');
      setAncillaryCosts([]);
      setLines([makeEmptyLine()]);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت فاکتور خرید');
    } finally {
      setSubmitting(false);
    }
  };

  const openPartialReceiptModal = (inv: ErpPurchaseInvoiceRecord) => {
    const initialMap: Record<string, string> = {};
    for (const ln of inv.lines) {
      const rem = roundQtyPrecision(ln.baseQty - (ln.receivedBaseQty || 0), 4);
      initialMap[ln.lineId] = rem > 0 ? String(rem) : '0';
    }
    setReceiptQtyMap(initialMap);
    setReceiptDate(getTodayJalali());
    setReceiptDesc(`رسید فیزیکی بابت فاکتور خرید ${inv.docNo}`);
    setReceiptModalInv(inv);
  };

  const handleConfirmPartialReceipt = async () => {
    if (!receiptModalInv) return;
    const recLines = receiptModalInv.lines
      .map((ln) => {
        const q = Number(receiptQtyMap[ln.lineId] || 0);
        if (!(q > 0)) return null;
        return {
          invoiceLineId: ln.lineId,
          itemKind: ln.itemKind,
          itemId: ln.itemId,
          itemCode: ln.itemCode,
          itemName: ln.itemName,
          enteredUnit: ln.baseUnit,
          enteredQty: q,
          conversionFactor: 1,
          baseUnit: ln.baseUnit,
          unitCostRial: ln.landedBaseUnitCostRial,
        };
      })
      .filter(Boolean) as any[];

    if (recLines.length === 0) {
      feedback.error('مقدار تحویل حداقل یک قلم باید بزرگ‌تر از صفر باشد.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await recordErpPurchaseReceiptApi(
        activePeriodId,
        {
          purchaseInvoiceId: receiptModalInv.id,
          effectiveDate: receiptDate,
          supplierId: receiptModalInv.supplierId,
          supplierName: receiptModalInv.supplierName,
          warehouseId: receiptModalInv.warehouseId,
          warehouseName: receiptModalInv.warehouseName,
          description: receiptDesc,
          lines: recLines,
        },
        activeBranchId
      );
      feedback.success(`رسید انبار ${res.receipt.receiptNo} با موفقیت ثبت و موجودی انبار بروز شد.`);
      setReceiptModalInv(null);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت رسید انبار');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteDraft = async (inv: ErpPurchaseInvoiceRecord) => {
    try {
      await deleteDraftPurchaseInvoiceApi(activePeriodId, inv.id, activeBranchId);
      feedback.success(`پیش‌نویس ${inv.docNo} حذف شد (شماره سند بازیافت نمی‌شود).`);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در حذف پیش‌نویس');
    }
  };

  const handleConfirmReverse = async () => {
    if (!reverseModalInv || !reverseReason.trim()) {
      feedback.error('وارد کردن علت برگشت فاکتور خرید الزامی است.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await reversePurchaseInvoiceApi(
        activePeriodId,
        reverseModalInv.id,
        reverseReason.trim(),
        reverseDate,
        activeBranchId
      );
      feedback.success(
        `فاکتور خرید ${res.invoice.docNo} برگشت خورد${res.invoice.reversalVoucherNo ? ` (سند برگشتی #${toPersianDigits(res.invoice.reversalVoucherNo)})` : ''}.`
      );
      setReverseModalInv(null);
      setReverseReason('');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در برگشت فاکتور خرید');
    } finally {
      setSubmitting(false);
    }
  };

  const filteredInvoices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (statusFilter && inv.status !== statusFilter) return false;
      if (!q) return true;
      return (
        inv.docNo.toLowerCase().includes(q) ||
        String(inv.vendorInvoiceNo || '').toLowerCase().includes(q) ||
        inv.supplierName.toLowerCase().includes(q) ||
        inv.description.toLowerCase().includes(q) ||
        inv.autoSummary.toLowerCase().includes(q)
      );
    });
  }, [invoices, search, statusFilter]);

  const handleBulkPurchaseAction = async (action: 'post_gl' | 'reverse' | 'delete_draft') => {
    const ids = Array.from(selectedInvoiceIds) as string[];
    if (ids.length === 0) return;
    setSubmitting(true);
    try {
      const res = await bulkPurchaseInvoicesApi(
        activePeriodId,
        {
          action,
          invoiceIds: ids,
          reason: action === 'reverse' ? 'برگشت گروهی فاکتورهای خرید' : undefined,
          effectiveDate: getTodayJalali(),
        },
        activeBranchId
      );
      setBulkReport({
        succeeded: res.report.succeeded,
        failed: res.report.failed,
        results: res.report.results,
      });
      setSelectedInvoiceIds(new Set());
      feedback.success(
        `عملیات گروهی فاکتور خرید: ${toPersianDigits(res.report.succeeded)} موفق · ${toPersianDigits(res.report.failed)} خطا.`
      );
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در عملیات گروهی فاکتور خرید');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
            <FileText className="w-4 h-4 text-emerald-600" />
            فاکتور خرید رسمی و رسید فیزیکی انبار (متصل به انبار، مالیات و دفترکل)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            پشتیبانی از واحد اصلی و واحد خرید با اسنپ‌شات ضریب تبدیل، تاریخ مؤثر شمسی، مالیات قابل/غیرقابل اعتبار، تسهیم کرایه حمل و رسید چندمرحله‌ای.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ErpButton variant="secondary" size="sm" onClick={() => setShowComposer((v) => !v)}>
            {showComposer ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            {showComposer ? 'بستن فرم ثبت' : 'ثبت فاکتور خرید جدید'}
          </ErpButton>
          <ErpButton variant="secondary" size="sm" onClick={() => void loadData()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </ErpButton>
        </div>
      </div>

      {/* Purchase Composer */}
      {showComposer && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-emerald-200/80 dark:border-emerald-900/50 p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                تاریخ مؤثر فاکتور (شمسی)
              </label>
              <ShamsiDatePicker value={effectiveDate} onChange={setEffectiveDate} />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                شماره فاکتور فروشنده (اختیاری)
              </label>
              <input
                type="text"
                dir="ltr"
                placeholder="مثلاً 1405-884"
                value={vendorInvoiceNo}
                onChange={(e) => setVendorInvoiceNo(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                تأمین‌کننده
              </label>
              <SearchableSelect
                options={supplierOptions}
                value={supplierId}
                onChange={(v) => setSupplierId(String(v || ''))}
                placeholder="انتخاب تأمین‌کننده..."
              />
              {!supplierId && (
                <input
                  type="text"
                  placeholder="یا نام تأمین‌کننده را دستی وارد کنید..."
                  value={supplierManualName}
                  onChange={(e) => setSupplierManualName(e.target.value)}
                  className="mt-1.5 w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                />
              )}
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                انبار مقصد
              </label>
              <select
                value={warehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                فرآیند رسید و فاکتور
              </label>
              <select
                value={workflowMode}
                onChange={(e) => setWorkflowMode(e.target.value as PurchaseWorkflowMode)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="combined">هم‌زمان (فاکتور + ورود فوری به انبار)</option>
                <option value="invoice_only">فقط فاکتور (رسید فیزیکی جدا / چندمرحله‌ای)</option>
              </select>
            </div>
          </div>

          {/* Lines Table */}
          <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="py-2 px-2 min-w-[200px]">کالا</th>
                  <th className="py-2 px-2">واحد ورود</th>
                  <th className="py-2 px-2">مقدار</th>
                  <th className="py-2 px-2">ضریب / معادل پایه</th>
                  <th className="py-2 px-2">قیمت هر واحد ورودی (ریال)</th>
                  <th className="py-2 px-2">تخفیف</th>
                  <th className="py-2 px-2">مالیات (VAT)</th>
                  <th className="py-2 px-2">شرح ردیف</th>
                  <th className="py-2 px-2">جمع ردیف</th>
                  <th className="py-2 px-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {lines.map((ln, idx) => {
                  const item = itemsMap.get(ln.itemId);
                  const baseUnit = item?.unit || 'کیلوگرم';
                  const purUnit = item?.purchaseUnit || baseUnit;
                  const factor = ln.unitMode === 'main' ? 1 : Number(ln.conversionFactor || 1);
                  const eqBase = roundQtyPrecision(Number(ln.enteredQty || 0) * factor, 4);
                  const snap = preview.lines.find((p) => p.lineId === ln.lineId);

                  return (
                    <tr key={ln.lineId}>
                      <td className="p-2">
                        <SearchableSelect
                          options={itemOptions}
                          value={ln.itemId}
                          onChange={(v) => updateLine(idx, { itemId: String(v || '') })}
                          placeholder="انتخاب کالا..."
                        />
                      </td>
                      <td className="p-2">
                        <select
                          value={ln.unitMode}
                          onChange={(e) =>
                            updateLine(idx, { unitMode: e.target.value === 'purchase' ? 'purchase' : 'main' })
                          }
                          className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        >
                          <option value="main">اصلی ({baseUnit})</option>
                          <option value="purchase">خرید ({purUnit})</option>
                        </select>
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={ln.enteredQty}
                          onChange={(e) => updateLine(idx, { enteredQty: e.target.value })}
                          className="w-20 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                        />
                      </td>
                      <td className="p-2">
                        {ln.unitMode === 'purchase' ? (
                          <div className="space-y-1">
                            <input
                              type="number"
                              step="any"
                              min="0.0001"
                              value={ln.conversionFactor}
                              onChange={(e) => updateLine(idx, { conversionFactor: e.target.value })}
                              className="w-20 px-2 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-950 text-center"
                            />
                            <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-bold">
                              = {toPersianDigits(eqBase)} {baseUnit}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-500">
                            {toPersianDigits(eqBase)} {baseUnit}
                          </span>
                        )}
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          value={ln.unitPriceRial}
                          onChange={(e) => updateLine(idx, { unitPriceRial: e.target.value })}
                          className="w-28 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-left font-mono"
                        />
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          قیمت هر {ln.unitMode === 'purchase' ? purUnit : baseUnit}
                        </div>
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          min="0"
                          value={ln.lineDiscountRial}
                          onChange={(e) => updateLine(idx, { lineDiscountRial: e.target.value })}
                          className="w-24 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-left font-mono"
                        />
                      </td>
                      <td className="p-2 space-y-1">
                        <select
                          value={ln.vatStatus}
                          onChange={(e) =>
                            updateLine(idx, { vatStatus: e.target.value as 'exempt' | 'taxable' | 'special_rate' })
                          }
                          className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px]"
                        >
                          <option value="exempt">معاف (۰٪)</option>
                          <option value="taxable">مشمول ({periodVatRate ?? 'نرخ دوره'}٪)</option>
                          <option value="special_rate">نرخ خاص</option>
                        </select>
                        {ln.vatStatus !== 'exempt' && (
                          <label className="flex items-center gap-1 text-[10px] text-slate-600 dark:text-slate-300">
                            <input
                              type="checkbox"
                              checked={ln.isCreditableInput}
                              onChange={(e) => updateLine(idx, { isCreditableInput: e.target.checked })}
                            />
                            قابل اعتبار
                          </label>
                        )}
                      </td>
                      <td className="p-2">
                        <input
                          type="text"
                          placeholder="توضیح ردیف..."
                          value={ln.description}
                          onChange={(e) => updateLine(idx, { description: e.target.value })}
                          className="w-28 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        />
                      </td>
                      <td className="p-2 font-mono font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                        {formatWithCommas(snap?.linePayableTotalRial || 0)}
                      </td>
                      <td className="p-2">
                        {lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 text-rose-500 hover:bg-rose-50 rounded-lg"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ErpButton
                size="sm"
                variant="secondary"
                onClick={() => setLines((prev) => [...prev, makeEmptyLine()])}
              >
                <Plus className="w-3.5 h-3.5" />
                افزودن ردیف کالا
              </ErpButton>
              <ErpButton
                size="sm"
                variant="ghost"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                <Truck className="w-3.5 h-3.5" />
                {showAdvanced ? 'بستن هزینه‌های جانبی و شرح' : 'کرایه حمل، شرح و تنظیمات پیشرفته'}
              </ErpButton>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={updateCatalogPrice}
                onChange={(e) => setUpdateCatalogPrice(e.target.checked)}
              />
              بروزرسانی قیمت خرید مرجع کالا در کاتالوگ (با ثبت تاریخچه قیمت)
            </label>
          </div>

          {showAdvanced && (
            <div className="bg-slate-50 dark:bg-slate-800/40 rounded-xl p-3 space-y-3 border border-slate-200/80 dark:border-slate-700/60">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    شرح کلی فاکتور خرید
                  </label>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="شرح سند خرید..."
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    خلاصه خودکار اقلام (قابل ویرایش)
                  </label>
                  <input
                    type="text"
                    value={customSummary || preview.autoSummary}
                    onChange={(e) => setCustomSummary(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    هزینه‌های جانبی (کرایه حمل، باربری، بیمه)
                  </span>
                  <div className="flex items-center gap-2">
                    <select
                      value={ancillaryBasis}
                      onChange={(e) => setAncillaryBasis(e.target.value as PurchaseAncillaryAllocationBasis)}
                      className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-[11px]"
                    >
                      <option value="amount">تسهیم بر اساس مبلغ</option>
                      <option value="qty">تسهیم بر اساس مقدار پایه</option>
                      <option value="weight">تسهیم بر اساس وزن</option>
                    </select>
                    <ErpButton
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        setAncillaryCosts((prev) => [
                          ...prev,
                          {
                            id: `anc-${Date.now()}`,
                            title: 'کرایه حمل خرید',
                            amountRial: 0,
                            allocatableToInventory: true,
                          },
                        ])
                      }
                    >
                      <Plus className="w-3.5 h-3.5" />
                      افزودن هزینه جانبی
                    </ErpButton>
                  </div>
                </div>
                {ancillaryCosts.map((ac, i) => (
                  <div key={ac.id} className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={ac.title}
                      onChange={(e) =>
                        setAncillaryCosts((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, title: e.target.value } : x))
                        )
                      }
                      className="flex-1 min-w-[160px] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    />
                    <input
                      type="number"
                      min="0"
                      value={ac.amountRial}
                      onChange={(e) =>
                        setAncillaryCosts((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, amountRial: Number(e.target.value) } : x))
                        )
                      }
                      className="w-32 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
                    />
                    <label className="flex items-center gap-1 text-[11px]">
                      <input
                        type="checkbox"
                        checked={ac.allocatableToInventory}
                        onChange={(e) =>
                          setAncillaryCosts((prev) =>
                            prev.map((x, idx) =>
                              idx === i ? { ...x, allocatableToInventory: e.target.checked } : x
                            )
                          )
                        }
                      />
                      جذب در بهای موجودی
                    </label>
                    <button
                      type="button"
                      onClick={() => setAncillaryCosts((prev) => prev.filter((_, idx) => idx !== i))}
                      className="text-rose-500 p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Totals & Submit Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <span>
                جمع ناخالص: <strong className="font-mono">{formatWithCommas(preview.grossTotalRial)}</strong>
              </span>
              <span>
                تخفیف: <strong className="font-mono text-amber-600">{formatWithCommas(preview.discountTotalRial)}</strong>
              </span>
              <span>
                مالیات قابل اعتبار: <strong className="font-mono text-indigo-600">{formatWithCommas(preview.creditableVatRial)}</strong>
              </span>
              <span>
                بهای تمام‌شده انبار: <strong className="font-mono text-emerald-700 dark:text-emerald-400">{formatWithCommas(preview.inventoryCostTotalRial)}</strong>
              </span>
              <span className="text-sm font-black text-slate-900 dark:text-white">
                قابل پرداخت به تأمین‌کننده: <span className="font-mono">{formatWithCommas(preview.netPayableRial)} ریال</span>
              </span>
            </div>
            <div className="flex items-center gap-2">
              <ErpButton
                variant="secondary"
                disabled={submitting}
                onClick={() => void handleSubmitInvoice(false)}
              >
                ذخیره پیش‌نویس
              </ErpButton>
              <ErpButton
                variant="primary"
                disabled={submitting}
                onClick={() => void handleSubmitInvoice(true)}
              >
                <CheckCircle2 className="w-4 h-4" />
                ثبت قطعی و ارسال به انبار و دفترکل
              </ErpButton>
            </div>
          </div>
        </div>
      )}

      {/* Official Purchase Invoices List */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-1 min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="جستجو بر اساس شماره فاکتور، شماره فروشنده، تأمین‌کننده یا شرح..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full max-w-md px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            <option value="">همه وضعیت‌ها</option>
            <option value="draft">پیش‌نویس</option>
            <option value="finalized">قطعی‌شده</option>
            <option value="reversed">برگشت‌خورده</option>
          </select>
        </div>

        {selectedInvoiceIds.size > 0 && canApprove && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200 dark:border-indigo-500/30 text-xs">
            <span className="font-bold text-indigo-800 dark:text-indigo-200">
              {toPersianDigits(selectedInvoiceIds.size)} فاکتور خرید انتخاب شده:
            </span>
            <div className="flex flex-wrap gap-1.5">
              <ErpButton variant="primary" size="sm" disabled={submitting} onClick={() => void handleBulkPurchaseAction('post_gl')}>
                صدور سند حسابداری دسته‌جمعی
              </ErpButton>
              <ErpButton variant="secondary" size="sm" disabled={submitting} onClick={() => void handleBulkPurchaseAction('reverse')}>
                برگشت سند دسته‌جمعی
              </ErpButton>
              <ErpButton variant="danger" size="sm" disabled={submitting} onClick={() => void handleBulkPurchaseAction('delete_draft')}>
                حذف پیش‌نویس‌های انتخاب‌شده
              </ErpButton>
              <ErpButton variant="secondary" size="sm" onClick={() => setSelectedInvoiceIds(new Set())}>
                لغو
              </ErpButton>
            </div>
          </div>
        )}

        {bulkReport && (
          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs space-y-1">
            <div className="flex justify-between font-bold">
              <span>
                نتیجه عملیات گروهی: {toPersianDigits(bulkReport.succeeded)} موفق · {toPersianDigits(bulkReport.failed)} خطا
              </span>
              <button type="button" onClick={() => setBulkReport(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                بستن
              </button>
            </div>
            {bulkReport.results.filter((r) => !r.ok).map((r) => (
              <div key={r.id} className="text-rose-600 dark:text-rose-400 text-[11px]">
                {r.docNo || r.id}: {r.error}
              </div>
            ))}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2.5 px-2 w-8 text-center">
                  <input
                    type="checkbox"
                    checked={filteredInvoices.length > 0 && filteredInvoices.every((inv) => selectedInvoiceIds.has(inv.id))}
                    onChange={(e) => {
                      if (e.target.checked) setSelectedInvoiceIds(new Set(filteredInvoices.map((i) => i.id)));
                      else setSelectedInvoiceIds(new Set());
                    }}
                  />
                </th>
                <th className="py-2.5 px-2">شماره ERP</th>
                <th className="py-2.5 px-2">تاریخ مؤثر</th>
                <th className="py-2.5 px-2">تأمین‌کننده</th>
                <th className="py-2.5 px-2">انبار</th>
                <th className="py-2.5 px-2">خلاصه اقلام</th>
                <th className="py-2.5 px-2">جمع کل (ریال)</th>
                <th className="py-2.5 px-2">وضعیت رسید</th>
                <th className="py-2.5 px-2">سند دفترکل</th>
                <th className="py-2.5 px-2 text-center">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredInvoices.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-slate-400">
                    هنوز فاکتور خرید رسمی در این دوره ثبت نشده است.
                  </td>
                </tr>
              ) : (
                filteredInvoices.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-2 text-center">
                      <input
                        type="checkbox"
                        checked={selectedInvoiceIds.has(inv.id)}
                        onChange={(e) => {
                          const next = new Set(selectedInvoiceIds);
                          if (e.target.checked) next.add(inv.id);
                          else next.delete(inv.id);
                          setSelectedInvoiceIds(next);
                        }}
                      />
                    </td>
                    <td className="py-2.5 px-2 font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
                      {inv.docNo}
                      {inv.vendorInvoiceNo && (
                        <div className="text-[10px] text-slate-400">فروشنده: {inv.vendorInvoiceNo}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">{toPersianDigits(inv.effectiveDate)}</td>
                    <td className="py-2.5 px-2 font-bold">{inv.supplierName}</td>
                    <td className="py-2.5 px-2">{inv.warehouseName}</td>
                    <td className="py-2.5 px-2 max-w-[260px] truncate" title={inv.autoSummary || inv.description}>
                      {inv.autoSummary || inv.description}
                    </td>
                    <td className="py-2.5 px-2 font-mono font-bold">{formatWithCommas(inv.netPayableRial)}</td>
                    <td className="py-2.5 px-2">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          inv.receiptStatus === 'received'
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                            : inv.receiptStatus === 'partial'
                              ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {inv.receiptStatus === 'received'
                          ? 'تحویل کامل'
                          : inv.receiptStatus === 'partial'
                            ? 'تحویل جزئی'
                            : 'در انتظار رسید'}
                      </span>
                    </td>
                    <td className="py-2.5 px-2 font-mono">
                      {inv.journalVoucherNo ? (
                        <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                          #{toPersianDigits(inv.journalVoucherNo)}
                        </span>
                      ) : (
                        <span className="text-slate-400">پیش‌نویس</span>
                      )}
                      {inv.reversalVoucherNo && (
                        <div className="text-[10px] text-rose-600">
                          برگشتی #{toPersianDigits(inv.reversalVoucherNo)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-2">
                      <div className="flex items-center justify-center gap-1.5">
                        {inv.status === 'finalized' && inv.receiptStatus !== 'received' && (
                          <button
                            type="button"
                            onClick={() => openPartialReceiptModal(inv)}
                            className="px-2 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 text-[11px] font-bold flex items-center gap-1"
                          >
                            <PackageCheck className="w-3.5 h-3.5" />
                            ثبت رسید
                          </button>
                        )}
                        {inv.status === 'draft' && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteDraft(inv)}
                            className="px-2 py-1 rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 text-[11px] font-bold flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            حذف پیش‌نویس
                          </button>
                        )}
                        {inv.status === 'finalized' && canApprove && (
                          <button
                            type="button"
                            onClick={() => {
                              setReverseModalInv(inv);
                              setReverseDate(getTodayJalali());
                              setReverseReason('');
                            }}
                            className="px-2 py-1 rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 text-[11px] font-bold flex items-center gap-1"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            برگشت
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {receipts.length > 0 && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 flex items-center gap-2">
            <PackageCheck className="w-4 h-4 text-emerald-600" />
            تعداد کل رسیدهای فیزیکی ثبت‌شده در این دوره: <strong>{toPersianDigits(receipts.length)}</strong>
          </div>
        )}
      </div>

      {/* Partial / Physical Receipt Modal */}
      {receiptModalInv && (
        <UnifiedModal
          isOpen={Boolean(receiptModalInv)}
          onClose={() => setReceiptModalInv(null)}
          title={`ثبت رسید فیزیکی انبار برای فاکتور ${receiptModalInv.docNo}`}
        >
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">تاریخ رسید انبار</label>
                <ShamsiDatePicker value={receiptDate} onChange={setReceiptDate} />
              </div>
              <div>
                <label className="block font-bold mb-1">شرح رسید</label>
                <input
                  type="text"
                  value={receiptDesc}
                  onChange={(e) => setReceiptDesc(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
              <table className="w-full text-right">
                <thead className="bg-slate-50 dark:bg-slate-800">
                  <tr>
                    <th className="p-2">کالا</th>
                    <th className="p-2">کل فاکتور</th>
                    <th className="p-2">تحویل‌شده</th>
                    <th className="p-2">مقدار تحویل این رسید</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {receiptModalInv.lines.map((ln) => (
                    <tr key={ln.lineId}>
                      <td className="p-2 font-bold">{ln.itemName}</td>
                      <td className="p-2">
                        {toPersianDigits(ln.baseQty)} {ln.baseUnit}
                      </td>
                      <td className="p-2">
                        {toPersianDigits(ln.receivedBaseQty || 0)} {ln.baseUnit}
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={receiptQtyMap[ln.lineId] || '0'}
                          onChange={(e) =>
                            setReceiptQtyMap((prev) => ({ ...prev, [ln.lineId]: e.target.value }))
                          }
                          className="w-24 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" onClick={() => setReceiptModalInv(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" disabled={submitting} onClick={() => void handleConfirmPartialReceipt()}>
                ثبت رسید و افزایش موجودی انبار
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* Reverse Purchase Invoice Modal */}
      {reverseModalInv && (
        <UnifiedModal
          isOpen={Boolean(reverseModalInv)}
          onClose={() => setReverseModalInv(null)}
          title={`برگشت فاکتور خرید قطعی ${reverseModalInv.docNo}`}
        >
          <div className="space-y-3 text-xs">
            <p className="text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 p-3 rounded-xl">
              فاکتور خرید قطعی حذف فیزیکی نمی‌شود؛ با تأیید این عملیات، گردش برگشت از خرید در انبار و سند برگشتی دقیق در دفترکل ثبت می‌گردد.
            </p>
            <div>
              <label className="block font-bold mb-1">تاریخ برگشت</label>
              <ShamsiDatePicker value={reverseDate} onChange={setReverseDate} />
            </div>
            <div>
              <label className="block font-bold mb-1">علت برگشت (الزامی)</label>
              <textarea
                rows={3}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                placeholder="علت برگشت فاکتور را وارد کنید..."
              />
            </div>
            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" onClick={() => setReverseModalInv(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="danger" disabled={submitting} onClick={() => void handleConfirmReverse()}>
                ثبت سند برگشت فاکتور خرید
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};
