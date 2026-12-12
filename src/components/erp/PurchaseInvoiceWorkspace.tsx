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
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Edit2,
  FileText,
  PackageCheck,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Truck,
  UserPlus,
} from 'lucide-react';
import type { AppDatabase, Item, Supplier } from '../../types';
import {
  GENERAL_WAREHOUSE_ID,
  GENERAL_WAREHOUSE_NAME,
  calculatePurchaseInvoiceLines,
  ensureGeneralWarehouseInList,
  resolveItemWarehouseRef,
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
import {
  calculateItemPackageTotalWeight,
  isCountableUnit,
  isPrimaryUnitDef,
  isPurchaseUnitDef,
  resolveItemPackWeight,
} from '../../shared/itemSpecs';
import { getPurchasableItems } from '../../shared/itemHierarchy';
import {
  formatWithCommas,
  getTodayJalali,
  printStandardDocument,
  printThermalReceipt,
  toPersianDigits,
} from '../../utils/persianUtils';
import { nextSimpleId } from '../../utils/simpleId';
import ShamsiDatePicker from '../ShamsiDatePicker';
import SearchableSelect, { normalizePersianQuery } from '../SearchableSelect';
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
  mainQty: string;
  purchaseQty: string;
  conversionFactor: string;
  unitPriceRial: string;
  lineDiscountRial: string;
  weightKg: string;
  vatStatus: 'exempt' | 'taxable' | 'special_rate';
  specialRatePercent: string;
  customVatAmountRial: string; // empty => auto-calculated; non-empty => user override
  isCreditableInput: boolean;
  description: string;
}

const makeEmptyLine = (): DraftPurchaseLine => ({
  lineId: `pl-${Math.random().toString(36).slice(2, 9)}`,
  itemId: '',
  unitMode: 'main',
  mainQty: '1',
  purchaseQty: '1',
  conversionFactor: '1',
  unitPriceRial: '0',
  lineDiscountRial: '0',
  weightKg: '0',
  vatStatus: 'exempt',
  specialRatePercent: '',
  customVatAmountRial: '',
  isCreditableInput: true,
  description: '',
});

const resolveItemPurchaseUnitName = (item?: Item | null): string => {
  if (!item) return 'واحد خرید';
  const pu = String(item.purchaseUnit || item.packageType || '').trim();
  return pu || item.unit || 'کیلوگرم';
};

const formatCleanDecimal = (val: number): string => {
  if (!Number.isFinite(val)) return '0';
  const rounded = roundQtyPrecision(val, 4);
  return String(rounded);
};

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

  // Filters & view mode (Table-first: starts closed like Customers tab)
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [showComposer, setShowComposer] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Composer form
  const [effectiveDate, setEffectiveDate] = useState(getTodayJalali());
  const [vendorInvoiceNo, setVendorInvoiceNo] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [workflowMode, setWorkflowMode] = useState<PurchaseWorkflowMode>('combined');
  const [description, setDescription] = useState('');
  const [customSummary, setCustomSummary] = useState('');
  const [updateCatalogPrice, setUpdateCatalogPrice] = useState(false);
  const [ancillaryBasis, setAncillaryBasis] = useState<PurchaseAncillaryAllocationBasis>('amount');
  const [ancillaryCosts, setAncillaryCosts] = useState<PurchaseAncillaryCostLine[]>([]);
  const [lines, setLines] = useState<DraftPurchaseLine[]>([makeEmptyLine()]);

  // Quick Supplier Definition Modal
  const [showQuickSupplierModal, setShowQuickSupplierModal] = useState(false);
  const [quickSupName, setQuickSupName] = useState('');
  const [quickSupPhone, setQuickSupPhone] = useState('');
  const [quickSupAddress, setQuickSupAddress] = useState('');
  const [quickSupAccountingCode, setQuickSupAccountingCode] = useState('');

  // Quick Item Edit Modal (triggered from invoice line)
  const [editingItemModalId, setEditingItemModalId] = useState<string | null>(null);
  const [editItemLineIndex, setEditItemLineIndex] = useState<number | null>(null);
  const [editItemForm, setEditItemForm] = useState<{
    name: string;
    code: string;
    categoryId: string;
    unit: string;
    purchaseUnit: string;
    purchaseConversionFactor: string;
    qtyPerPackage: string;
    packWeight: string;
    price: string;
    warehouse: string;
    barcode: string;
    vatStatus: 'exempt' | 'taxable' | 'special_rate';
    vatSpecialRatePercent: string;
  } | null>(null);

  // Print format modal
  const [printModalInv, setPrintModalInv] = useState<ErpPurchaseInvoiceRecord | null>(null);

  // Partial receipt modal
  const [receiptModalInv, setReceiptModalInv] = useState<ErpPurchaseInvoiceRecord | null>(null);
  const [receiptDate, setReceiptDate] = useState(getTodayJalali());
  const [receiptDesc, setReceiptDesc] = useState('');
  const [receiptQtyMap, setReceiptQtyMap] = useState<Record<string, string>>({});

  // Reversal modal
  const [reverseModalInv, setReverseModalInv] = useState<ErpPurchaseInvoiceRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseDate, setReverseDate] = useState(getTodayJalali());

  const warehouses = useMemo(() => {
    const periodWh = (db.warehouses || []).filter((w) => !w.periodId || w.periodId === activePeriodId);
    return ensureGeneralWarehouseInList(periodWh, activePeriodId);
  }, [db.warehouses, activePeriodId]);

  const periodItems = useMemo(
    () =>
      getPurchasableItems(
        (db.items || []).filter(
          (i) => (!i.periodId || i.periodId === activePeriodId) && i.isActive !== false
        )
      ),
    [db.items, activePeriodId]
  );

  const periodCategories = useMemo(
    () => (db.itemCategories || []).filter((c) => !c.periodId || c.periodId === activePeriodId),
    [db.itemCategories, activePeriodId]
  );

  const periodPrimaryUnits = useMemo(
    () =>
      (db.unitsOfMeasurement || []).filter(
        (u) => (!u.periodId || u.periodId === activePeriodId) && isPrimaryUnitDef(u)
      ),
    [db.unitsOfMeasurement, activePeriodId]
  );

  const periodPurchaseUnits = useMemo(
    () =>
      (db.unitsOfMeasurement || []).filter(
        (u) => (!u.periodId || u.periodId === activePeriodId) && isPurchaseUnitDef(u)
      ),
    [db.unitsOfMeasurement, activePeriodId]
  );

  const periodSuppliers = useMemo(
    () => (db.suppliers || []).filter((s) => !s.periodId || s.periodId === activePeriodId),
    [db.suppliers, activePeriodId]
  );

  const similarSuppliers = useMemo(() => {
    const qName = normalizePersianQuery(quickSupName);
    const qPhone = quickSupPhone.replace(/[^0-9۰-۹]/g, '').trim();
    if (qName.length < 2 && qPhone.length < 4) return [];
    const tokens = qName.split(' ').filter((t) => t.length >= 2);
    return periodSuppliers
      .filter((s) => {
        const sName = normalizePersianQuery(s.name || '');
        const sPhone = String(s.phone || '').replace(/[^0-9۰-۹]/g, '');
        if (qName.length >= 2 && (sName.includes(qName) || qName.includes(sName))) return true;
        if (tokens.length > 0 && tokens.some((tok) => sName.includes(tok))) return true;
        if (qPhone.length >= 4 && sPhone && sPhone.includes(qPhone)) return true;
        return false;
      })
      .slice(0, 6);
  }, [periodSuppliers, quickSupName, quickSupPhone]);

  const resolveItemPurchaseFactor = useCallback((item?: Item | null): number => {
    if (!item) return 1;
    const explicitConv = Number(item.purchaseConversionFactor);
    if (Number.isFinite(explicitConv) && explicitConv > 0 && explicitConv !== 1) {
      return explicitConv;
    }
    const totalPkg = Number(item.weightPerPackage);
    if (Number.isFinite(totalPkg) && totalPkg > 0) {
      return totalPkg;
    }
    const computed = calculateItemPackageTotalWeight(item.qtyPerPackage, item.packWeight, item.unit);
    return computed > 0 ? computed : resolveItemPackWeight(item) || 1;
  }, []);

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
      { value: '', label: '— انتخاب تأمین‌کننده —' },
      ...periodSuppliers.map((s) => ({
        value: s.id,
        label: `${s.name}${s.phone ? ` (${toPersianDigits(s.phone)})` : ''}`,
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

  // Build calculation input for live preview (factor strictly derived from item specs; warehouse auto-tagged per item with code 0 fallback)
  const calcInputs: PurchaseInvoiceLineInput[] = useMemo(
    () =>
      lines
        .filter((l) => l.itemId)
        .map((l) => {
          const item = itemsMap.get(l.itemId);
          const baseUnit = item?.unit || 'کیلوگرم';
          const purchaseUnit = resolveItemPurchaseUnitName(item);
          const enteredUnit = l.unitMode === 'purchase' ? purchaseUnit : baseUnit;
          const itemPackFactor = resolveItemPurchaseFactor(item);
          const factor = l.unitMode === 'main' ? 1 : itemPackFactor;
          const enteredQty = l.unitMode === 'purchase' ? Number(l.purchaseQty || 0) : Number(l.mainQty || 0);
          const whRef = resolveItemWarehouseRef(item?.warehouse, warehouses);
          const trimmedCustomVat = l.customVatAmountRial.trim();
          const parsedCustomVat =
            l.vatStatus !== 'exempt' && trimmedCustomVat !== '' && Number.isFinite(Number(trimmedCustomVat))
              ? Math.max(0, Math.round(Number(trimmedCustomVat)))
              : null;
          return {
            lineId: l.lineId,
            itemKind: 'item',
            itemId: l.itemId,
            itemCode: item?.code || '',
            itemName: item?.name || '',
            warehouseId: whRef.warehouseId,
            warehouseName: whRef.warehouseName,
            unitMode: l.unitMode,
            enteredUnit,
            enteredQty,
            conversionFactor: factor,
            baseUnit,
            unitPriceRial: Number(l.unitPriceRial || 0),
            lineDiscountRial: Number(l.lineDiscountRial || 0),
            weightKg: Number(l.weightKg || 0),
            vatStatus: l.vatStatus,
            specialRatePercent: l.vatStatus === 'special_rate' ? Number(l.specialRatePercent || 0) : null,
            customVatAmountRial: parsedCustomVat,
            isCreditableInput: l.isCreditableInput,
            description: l.description,
          };
        }),
    [lines, itemsMap, resolveItemPurchaseFactor, warehouses]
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
            const conv = resolveItemPurchaseFactor(it) || 1;
            const itemBasePrice = Number(it.price || (it as any).unitPrice || 0);
            const curMain = Number(next.mainQty || 0);
            next.unitMode = 'main';
            next.conversionFactor = String(conv);
            next.purchaseQty = conv > 0 ? formatCleanDecimal(curMain / conv) : next.mainQty;
            next.unitPriceRial = String(Math.round(itemBasePrice));
            next.vatStatus = it.vatStatus || 'exempt';
            next.specialRatePercent =
              it.vatStatus === 'special_rate' && it.vatSpecialRatePercent != null
                ? String(it.vatSpecialRatePercent)
                : '';
            next.customVatAmountRial = '';
          }
        }
        if (patch.mainQty !== undefined) {
          const it = itemsMap.get(next.itemId);
          const conv = resolveItemPurchaseFactor(it) || 1;
          const m = Number(patch.mainQty);
          next.purchaseQty =
            patch.mainQty.trim() === '' || !Number.isFinite(m) ? '' : formatCleanDecimal(m / conv);
          next.customVatAmountRial = '';
        }
        if (patch.purchaseQty !== undefined) {
          const it = itemsMap.get(next.itemId);
          const conv = resolveItemPurchaseFactor(it) || 1;
          const p = Number(patch.purchaseQty);
          next.mainQty =
            patch.purchaseQty.trim() === '' || !Number.isFinite(p) ? '' : formatCleanDecimal(p * conv);
          next.customVatAmountRial = '';
        }
        if (patch.unitMode !== undefined && patch.unitMode !== ln.unitMode) {
          const it = itemsMap.get(next.itemId);
          const conv = resolveItemPurchaseFactor(it) || 1;
          const curPrice = Number(ln.unitPriceRial || 0);
          if (patch.unitMode === 'main') {
            next.conversionFactor = '1';
            if (curPrice > 0 && conv > 0) next.unitPriceRial = String(Math.round(curPrice / conv));
          } else {
            next.conversionFactor = String(conv);
            if (curPrice > 0 && conv > 0) next.unitPriceRial = String(Math.round(curPrice * conv));
          }
          next.customVatAmountRial = '';
        }
        if (
          patch.unitPriceRial !== undefined ||
          patch.lineDiscountRial !== undefined ||
          patch.vatStatus !== undefined ||
          patch.specialRatePercent !== undefined
        ) {
          if (patch.customVatAmountRial === undefined) {
            next.customVatAmountRial = '';
          }
        }
        return next;
      })
    );
  };

  const resetComposerAndClose = () => {
    setVendorInvoiceNo('');
    setSupplierId('');
    setDescription('');
    setCustomSummary('');
    setAncillaryCosts([]);
    setLines([makeEmptyLine()]);
    setShowAdvanced(false);
    setShowComposer(false);
  };

  const handleCreateQuickSupplier = () => {
    const cleanName = quickSupName.trim();
    if (!cleanName) {
      feedback.error('وارد کردن نام تأمین‌کننده الزامی است.');
      return;
    }
    const exactDup = periodSuppliers.find(
      (s) => normalizePersianQuery(s.name) === normalizePersianQuery(cleanName)
    );
    if (exactDup) {
      feedback.warning(`تأمین‌کننده «${exactDup.name}» قبلاً ثبت شده است؛ همان انتخاب شد.`);
      setSupplierId(exactDup.id);
      setShowQuickSupplierModal(false);
      return;
    }
    const newSup: Supplier = {
      id: nextSimpleId(db.suppliers || [], 'sup'),
      periodId: activePeriodId,
      accountingCode: quickSupAccountingCode.trim() || undefined,
      name: cleanName,
      phone: quickSupPhone.trim(),
      address: quickSupAddress.trim(),
      bankAccounts: [],
      isActive: true,
      suppliedItemIds: [],
    };
    if (onUpdateDb) {
      onUpdateDb({ ...db, suppliers: [...(db.suppliers || []), newSup] });
    }
    setSupplierId(newSup.id);
    setQuickSupName('');
    setQuickSupPhone('');
    setQuickSupAddress('');
    setQuickSupAccountingCode('');
    setShowQuickSupplierModal(false);
    feedback.success(`تأمین‌کننده «${newSup.name}» ثبت و انتخاب شد.`);
  };

  const openEditItemModal = (item: Item, lineIdx: number) => {
    setEditingItemModalId(item.id);
    setEditItemLineIndex(lineIdx);
    setEditItemForm({
      name: item.name || '',
      code: item.code || '',
      categoryId: item.categoryId || '',
      unit: item.unit || 'کیلویی',
      purchaseUnit: item.purchaseUnit || item.packageType || '',
      purchaseConversionFactor: String(resolveItemPurchaseFactor(item)),
      qtyPerPackage: String(item.qtyPerPackage || 1),
      packWeight: String(item.packWeight ?? 1),
      price: String(Math.round(Number(item.price || (item as any).unitPrice || 0))),
      warehouse: item.warehouse || GENERAL_WAREHOUSE_NAME,
      barcode: item.barcode || '',
      vatStatus: item.vatStatus || 'exempt',
      vatSpecialRatePercent:
        item.vatSpecialRatePercent != null ? String(item.vatSpecialRatePercent) : '',
    });
  };

  const handleSaveEditedItem = () => {
    if (!editingItemModalId || !editItemForm) return;
    const cleanName = editItemForm.name.trim();
    if (!cleanName) {
      feedback.error('نام کالا الزامی است.');
      return;
    }
    const qtyPerPkg = Math.max(0.0001, Number(editItemForm.qtyPerPackage || 1));
    const packWt = Math.max(0.0001, Number(editItemForm.packWeight || 1));
    const explicitFactor = Number(editItemForm.purchaseConversionFactor || 0);
    const computedWeightPerPkg =
      explicitFactor > 0
        ? explicitFactor
        : calculateItemPackageTotalWeight(qtyPerPkg, packWt, editItemForm.unit);
    const numericPrice = Math.max(0, Number(editItemForm.price || 0));
    const cleanPurchaseUnit = editItemForm.purchaseUnit.trim();

    if (onUpdateDb) {
      const updatedItems = (db.items || []).map((it) => {
        if (it.id !== editingItemModalId) return it;
        return {
          ...it,
          name: cleanName,
          code: editItemForm.code.trim() || it.code,
          categoryId: editItemForm.categoryId || it.categoryId,
          unit: editItemForm.unit.trim() || it.unit,
          purchaseUnit: cleanPurchaseUnit || undefined,
          packageType: cleanPurchaseUnit || it.packageType,
          purchaseConversionFactor: computedWeightPerPkg,
          qtyPerPackage: qtyPerPkg,
          packWeight: packWt,
          weightPerPackage: computedWeightPerPkg,
          price: numericPrice,
          warehouse: editItemForm.warehouse.trim() || GENERAL_WAREHOUSE_NAME,
          barcode: editItemForm.barcode.trim(),
          vatStatus: editItemForm.vatStatus,
          vatSpecialRatePercent:
            editItemForm.vatStatus === 'special_rate' && editItemForm.vatSpecialRatePercent.trim() !== ''
              ? Number(editItemForm.vatSpecialRatePercent)
              : undefined,
        };
      });
      onUpdateDb({ ...db, items: updatedItems });
    }

    // Sync active line's conversion factor, dual quantities, VAT, and unit price
    if (editItemLineIndex !== null) {
      setLines((prev) =>
        prev.map((ln, i) => {
          if (i !== editItemLineIndex && ln.itemId !== editingItemModalId) return ln;
          const nextFactor = ln.unitMode === 'purchase' ? computedWeightPerPkg : 1;
          const curMain = Number(ln.mainQty || 0);
          return {
            ...ln,
            conversionFactor: String(nextFactor),
            purchaseQty: computedWeightPerPkg > 0 ? formatCleanDecimal(curMain / computedWeightPerPkg) : ln.purchaseQty,
            unitPriceRial:
              numericPrice > 0
                ? String(Math.round(ln.unitMode === 'purchase' ? numericPrice * computedWeightPerPkg : numericPrice))
                : ln.unitPriceRial,
            vatStatus: editItemForm.vatStatus,
            specialRatePercent:
              editItemForm.vatStatus === 'special_rate' ? editItemForm.vatSpecialRatePercent : '',
            customVatAmountRial: '',
          };
        })
      );
    }

    feedback.success(`اطلاعات کالای «${cleanName}» بروزرسانی شد.`);
    setEditingItemModalId(null);
    setEditItemLineIndex(null);
    setEditItemForm(null);
  };

  const handlePrintPurchaseInvoice = (inv: ErpPurchaseInvoiceRecord, format: 'thermal80' | 'A5' | 'A4') => {
    const storeTitle = db.settings?.storeName || 'فروشگاه';
    const vatTotal = (inv.creditableVatRial || 0) + (inv.nonCreditableVatRial || 0);
    if (format === 'thermal80') {
      const rowsHtml = inv.lines
        .map(
          (ln, i) => `
          <div style="border-bottom:1px dashed #999;padding:4px 0;font-size:11px;">
            <div style="font-weight:800;">${toPersianDigits(i + 1)}. ${ln.itemName}</div>
            <div style="display:flex;justify-content:space-between;margin-top:2px;">
              <span>${toPersianDigits(ln.enteredQty)} ${ln.enteredUnit}${ln.enteredUnit !== ln.baseUnit ? ` (${toPersianDigits(ln.baseQty)} ${ln.baseUnit})` : ''}</span>
              <span style="font-weight:700;">${formatWithCommas(ln.linePayableTotalRial)} ریال</span>
            </div>
            ${ln.vatAmountRial > 0 ? `<div style="font-size:10px;color:#444;">مالیات: ${formatWithCommas(ln.vatAmountRial)} ریال</div>` : ''}
          </div>`
        )
        .join('');
      const bodyHtml = `
        <div style="text-align:center;border-bottom:2px solid #000;padding-bottom:6px;margin-bottom:6px;">
          <div style="font-size:14px;font-weight:900;">${storeTitle}</div>
          <div style="font-size:12px;font-weight:800;margin-top:2px;">فاکتور خرید رسمی</div>
        </div>
        <div style="font-size:11px;line-height:1.7;border-bottom:1px solid #000;padding-bottom:5px;margin-bottom:6px;">
          <div><strong>شماره فاکتور:</strong> ${toPersianDigits(inv.docNo)}</div>
          ${inv.vendorInvoiceNo ? `<div><strong>شماره فروشنده:</strong> ${toPersianDigits(inv.vendorInvoiceNo)}</div>` : ''}
          <div><strong>تاریخ مؤثر:</strong> ${toPersianDigits(inv.effectiveDate)}</div>
          <div><strong>تأمین‌کننده:</strong> ${inv.supplierName}</div>
          ${inv.description ? `<div><strong>شرح:</strong> ${inv.description}</div>` : ''}
        </div>
        <div>${rowsHtml}</div>
        <div style="margin-top:8px;border-top:2px solid #000;padding-top:6px;font-size:11px;line-height:1.8;">
          <div style="display:flex;justify-content:space-between;"><span>جمع ناخالص:</span><span>${formatWithCommas(inv.grossTotalRial)} ریال</span></div>
          ${inv.discountTotalRial > 0 ? `<div style="display:flex;justify-content:space-between;"><span>تخفیف:</span><span>${formatWithCommas(inv.discountTotalRial)} ریال</span></div>` : ''}
          ${vatTotal > 0 ? `<div style="display:flex;justify-content:space-between;"><span>مالیات ارزش افزوده:</span><span>${formatWithCommas(vatTotal)} ریال</span></div>` : ''}
          ${inv.ancillaryTotalRial > 0 ? `<div style="display:flex;justify-content:space-between;"><span>هزینه‌های جانبی:</span><span>${formatWithCommas(inv.ancillaryTotalRial)} ریال</span></div>` : ''}
          <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:900;border-top:1px dashed #000;margin-top:4px;padding-top:4px;">
            <span>قابل پرداخت:</span><span>${formatWithCommas(inv.netPayableRial)} ریال</span>
          </div>
        </div>
      `;
      printThermalReceipt(`فاکتور خرید ${inv.docNo}`, bodyHtml, 80);
    } else {
      const rowsHtml = inv.lines
        .map(
          (ln, i) => `
          <tr>
            <td style="text-align:center;">${toPersianDigits(i + 1)}</td>
            <td><strong>${ln.itemName}</strong>${ln.itemCode ? `<div style="font-size:9px;color:#64748b;">کد: ${toPersianDigits(ln.itemCode)}</div>` : ''}${ln.description ? `<div style="font-size:9px;color:#475569;">${ln.description}</div>` : ''}</td>
            <td class="num">${toPersianDigits(ln.enteredQty)} ${ln.enteredUnit}</td>
            <td class="num">${toPersianDigits(ln.baseQty)} ${ln.baseUnit}</td>
            <td class="num">${formatWithCommas(ln.unitPriceRial)}</td>
            <td class="num">${formatWithCommas(ln.lineDiscountRial)}</td>
            <td class="num">${formatWithCommas(ln.vatAmountRial)}</td>
            <td class="num"><strong>${formatWithCommas(ln.linePayableTotalRial)}</strong></td>
          </tr>`
        )
        .join('');
      const bodyHtml = `
        <div class="header-box">
          <div>
            <div style="font-size:16px;font-weight:900;">${storeTitle}</div>
            <div style="font-size:12px;color:#334155;font-weight:700;">فاکتور خرید کالا</div>
          </div>
          <div style="text-align:left;font-size:11px;">
            <div><strong>شماره ERP:</strong> ${toPersianDigits(inv.docNo)}</div>
            ${inv.vendorInvoiceNo ? `<div><strong>شماره فروشنده:</strong> ${toPersianDigits(inv.vendorInvoiceNo)}</div>` : ''}
            <div><strong>تاریخ مؤثر:</strong> ${toPersianDigits(inv.effectiveDate)}</div>
          </div>
        </div>
        <div class="meta-grid">
          <div><strong>تأمین‌کننده:</strong> ${inv.supplierName}</div>
          <div><strong>وضعیت سند:</strong> ${inv.status === 'finalized' ? 'قطعی‌شده' : inv.status === 'reversed' ? 'برگشت‌خورده' : 'پیش‌نویس'}${inv.journalVoucherNo ? ` (سند #${toPersianDigits(inv.journalVoucherNo)})` : ''}</div>
          <div><strong>شرح فاکتور:</strong> ${inv.description || inv.autoSummary || '—'}</div>
          <div><strong>وضعیت رسید انبار:</strong> ${inv.receiptStatus === 'received' ? 'تحویل کامل' : inv.receiptStatus === 'partial' ? 'تحویل جزئی' : 'در انتظار رسید'}</div>
        </div>
        <table>
          <thead>
            <tr>
              <th style="width:32px;text-align:center;">#</th>
              <th>شرح کالا</th>
              <th>مقدار ورود</th>
              <th>معادل پایه</th>
              <th>فی واحد (ریال)</th>
              <th>تخفیف</th>
              <th>مالیات VAT</th>
              <th>جمع کل (ریال)</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="totals-box">
          <div class="totals-row"><span>جمع ناخالص:</span><span class="num">${formatWithCommas(inv.grossTotalRial)} ریال</span></div>
          <div class="totals-row"><span>تخفیف کل:</span><span class="num">${formatWithCommas(inv.discountTotalRial)} ریال</span></div>
          <div class="totals-row"><span>مالیات ارزش افزوده:</span><span class="num">${formatWithCommas(vatTotal)} ریال</span></div>
          ${inv.ancillaryTotalRial > 0 ? `<div class="totals-row"><span>هزینه‌های جانبی:</span><span class="num">${formatWithCommas(inv.ancillaryTotalRial)} ریال</span></div>` : ''}
          <div class="totals-row"><span>بهای تمام‌شده انبار:</span><span class="num">${formatWithCommas(inv.inventoryCostTotalRial)} ریال</span></div>
          <div class="totals-row totals-final"><span>مبلغ قابل پرداخت:</span><span class="num">${formatWithCommas(inv.netPayableRial)} ریال</span></div>
        </div>
        <div class="sig-row">
          <div class="sig-box">تنظیم‌کننده / تدارکات</div>
          <div class="sig-box">انباردار / تحویل‌گیرنده</div>
          <div class="sig-box">تأیید مدیریت / حسابداری</div>
        </div>
      `;
      printStandardDocument(`فاکتور خرید ${inv.docNo}`, bodyHtml, format);
    }
    setPrintModalInv(null);
  };

  const handleSubmitInvoice = async (finalizeImmediately: boolean) => {
    const sup = (db.suppliers || []).find((s) => s.id === supplierId);
    const resolvedSupplierName = sup?.name?.trim() || '';
    if (!resolvedSupplierName) {
      feedback.error('لطفاً تأمین‌کننده را انتخاب یا از طریق دکمه «تعریف تأمین‌کننده» ثبت کنید.');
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
          warehouseId: GENERAL_WAREHOUSE_ID,
          warehouseName: GENERAL_WAREHOUSE_NAME,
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
            price: hit.landedBaseUnitCostRial,
            priceHistory: [
              ...((it as any).priceHistory || []),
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
      resetComposerAndClose();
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
          {showComposer ? (
            <ErpButton variant="secondary" size="sm" onClick={resetComposerAndClose}>
              <ArrowRight className="w-4 h-4" />
              بازگشت و انصراف
            </ErpButton>
          ) : (
            <ErpButton variant="primary" size="sm" onClick={() => setShowComposer(true)}>
              <Plus className="w-4 h-4" />
              افزودن فاکتور خرید جدید
            </ErpButton>
          )}
          <ErpButton variant="secondary" size="sm" onClick={() => void loadData()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </ErpButton>
        </div>
      </div>

      {/* Purchase Composer */}
      {showComposer && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-emerald-200/80 dark:border-emerald-900/50 p-4 space-y-4">
          {/* Header Fields Row 1: Effective Date, Vendor Invoice No, Workflow Mode */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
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
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                فرآیند رسید و فاکتور
              </label>
              <select
                value={workflowMode}
                onChange={(e) => setWorkflowMode(e.target.value as PurchaseWorkflowMode)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              >
                <option value="combined">هم‌زمان (فاکتور + ورود فوری به انبار)</option>
                <option value="invoice_only">فقط فاکتور (رسید فیزیکی جدا / چندمرحله‌ای)</option>
              </select>
            </div>
          </div>

          {/* Header Fields Row 2: Wide Supplier Selector right under Effective Date */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-9">
              <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                تأمین‌کننده
              </label>
              <SearchableSelect
                options={supplierOptions}
                value={supplierId}
                onChange={(v) => setSupplierId(String(v || ''))}
                placeholder="جستجو و انتخاب تأمین‌کننده..."
                usePortal
              />
            </div>
            <div className="md:col-span-3">
              <ErpButton
                type="button"
                variant="secondary"
                size="sm"
                className="w-full h-10 justify-center"
                onClick={() => {
                  setQuickSupName('');
                  setQuickSupPhone('');
                  setQuickSupAddress('');
                  setQuickSupAccountingCode('');
                  setShowQuickSupplierModal(true);
                }}
              >
                <UserPlus className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>تعریف تأمین‌کننده جدید</span>
              </ErpButton>
            </div>
          </div>

          {/* General Description & Auto Summary — above Item Lines */}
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
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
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
                placeholder="پس از انتخاب کالاها به‌صورت خودکار تکمیل می‌شود..."
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
          </div>

          {/* Lines Section — NO vertical scroll clipping, Portal comboboxes, aligned inputs */}
          <div className="overflow-visible border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-200 dark:divide-slate-800">
            <div className="bg-slate-50 dark:bg-slate-800/70 px-3 py-2 flex items-center justify-between text-xs font-bold text-slate-600 dark:text-slate-300 rounded-t-xl">
              <span>ردیف‌های کالای فاکتور خرید ({toPersianDigits(lines.length)} ردیف)</span>
              <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
                تبدیل دوطرفه واحد اصلی و واحد خرید به‌صورت خودکار انجام می‌شود
              </span>
            </div>

            {lines.map((ln, idx) => {
              const item = itemsMap.get(ln.itemId);
              const baseUnit = item?.unit || 'کیلوگرم';
              const purUnit = resolveItemPurchaseUnitName(item);
              const catalogFactor = resolveItemPurchaseFactor(item) || 1;
              const countable = isCountableUnit(baseUnit);
              const qtyLabel = countable ? 'تعداد' : 'مقدار';
              const snap = preview.lines.find((p) => p.lineId === ln.lineId);

              return (
                <div
                  key={ln.lineId}
                  className="p-3.5 bg-white dark:bg-slate-900/60 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors space-y-3 overflow-visible"
                >
                  {/* Row Top Bar: Row index on right, Delete Row button on top-left corner */}
                  <div className="flex items-center justify-between gap-2 pb-1 border-b border-slate-100 dark:border-slate-800/70">
                    <span className="text-[11px] font-extrabold text-slate-700 dark:text-slate-200">
                      ردیف {toPersianDigits(idx + 1)}
                      {item ? ` — ${item.name}` : ''}
                    </span>
                    {lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-50 dark:bg-rose-500/10 text-[11px] text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-500/20 font-bold cursor-pointer transition-colors"
                        title="حذف این ردیف"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>حذف ردیف</span>
                      </button>
                    )}
                  </div>

                  {/* Primary Row Fields: Item + Dual Main/Purchase Qty + Unit Price (all uniformly aligned) */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
                    {/* Item Selector + Edit Item Info Button */}
                    <div className="md:col-span-4 space-y-1.5">
                      <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400">
                        انتخاب کالا
                      </label>
                      <SearchableSelect
                        options={itemOptions}
                        value={ln.itemId}
                        onChange={(v) => updateLine(idx, { itemId: String(v || '') })}
                        placeholder="انتخاب کالا..."
                        usePortal
                      />
                      {item && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => openEditItemModal(item, idx)}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-sky-600 dark:text-sky-400 hover:text-sky-700 dark:hover:text-sky-300 cursor-pointer"
                          >
                            <Edit2 className="w-3 h-3" />
                            <span>ویرایش اطلاعات کالا</span>
                          </button>
                          <span className="text-[10px] text-slate-400">
                            انبار: {resolveItemWarehouseRef(item.warehouse, warehouses).warehouseName}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Dual Side-by-Side Qty Inputs: Primary Unit & Purchase Unit with read-only unit suffixes */}
                    <div className="md:col-span-5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {/* Box 1: Primary Unit */}
                        <div>
                          <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1.5">
                            {qtyLabel} (واحد اصلی)
                          </label>
                          <div className="flex items-stretch h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden focus-within:ring-2 focus-within:ring-emerald-500/30 focus-within:border-emerald-500">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              value={ln.mainQty}
                              onChange={(e) => updateLine(idx, { mainQty: e.target.value })}
                              className="w-full min-w-0 px-2.5 bg-transparent text-center text-xs font-mono focus:outline-none"
                            />
                            <span className="px-2.5 bg-slate-100 dark:bg-slate-800 border-r border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center shrink-0 select-none">
                              {baseUnit}
                            </span>
                          </div>
                        </div>

                        {/* Box 2: Purchase Unit */}
                        <div>
                          <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1.5">
                            {qtyLabel} (واحد خرید)
                          </label>
                          <div className="flex items-stretch h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden focus-within:ring-2 focus-within:ring-indigo-500/30 focus-within:border-indigo-500">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              value={ln.purchaseQty}
                              onChange={(e) => updateLine(idx, { purchaseQty: e.target.value })}
                              className="w-full min-w-0 px-2.5 bg-transparent text-center text-xs font-mono focus:outline-none"
                            />
                            <span className="px-2.5 bg-indigo-50 dark:bg-indigo-950/60 border-r border-slate-200 dark:border-slate-700 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 flex items-center shrink-0 select-none">
                              {purUnit}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Friendly Conversion Equivalent Note right below the Purchase Unit box */}
                      {item && (
                        <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                          {toPersianDigits(1)} {purUnit} {item.name} ={' '}
                          <strong className="font-mono text-slate-700 dark:text-slate-200">
                            {toPersianDigits(catalogFactor)}
                          </strong>{' '}
                          {baseUnit}
                        </div>
                      )}
                    </div>

                    {/* Unit Price with Price-Unit Basis Switcher */}
                    <div className="md:col-span-3">
                      <div className="flex items-center justify-between gap-1 mb-1.5">
                        <label className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                          قیمت هر {ln.unitMode === 'purchase' ? purUnit : baseUnit} (ریال)
                        </label>
                        {item && purUnit !== baseUnit && (
                          <button
                            type="button"
                            onClick={() =>
                              updateLine(idx, { unitMode: ln.unitMode === 'main' ? 'purchase' : 'main' })
                            }
                            className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                            title="تغییر مبنای قیمت بین واحد اصلی و واحد خرید"
                          >
                            بر مبنای {ln.unitMode === 'main' ? purUnit : baseUnit}
                          </button>
                        )}
                      </div>
                      <input
                        type="number"
                        min="0"
                        value={ln.unitPriceRial}
                        onChange={(e) => updateLine(idx, { unitPriceRial: e.target.value })}
                        className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-left text-xs font-mono"
                      />
                    </div>
                  </div>

                  {/* Second clean aligned sub-row: Discount, VAT (+ editable VAT amount), Line Description, Line Total */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-12 gap-2.5 items-end pt-1">
                    <div className="md:col-span-2">
                      <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                        تخفیف ردیف (ریال)
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={ln.lineDiscountRial}
                        onChange={(e) => updateLine(idx, { lineDiscountRial: e.target.value })}
                        className="w-full h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-left text-xs font-mono"
                      />
                    </div>

                    <div className="md:col-span-5 flex flex-wrap items-end gap-2">
                      <div className="flex-1 min-w-[115px]">
                        <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                          نوع مالیات (VAT)
                        </label>
                        <select
                          value={ln.vatStatus}
                          onChange={(e) =>
                            updateLine(idx, { vatStatus: e.target.value as 'exempt' | 'taxable' | 'special_rate' })
                          }
                          className="w-full h-9 px-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                        >
                          <option value="exempt">معاف (۰٪)</option>
                          <option value="taxable">مشمول ({periodVatRate ?? 'نرخ دوره'}٪)</option>
                          <option value="special_rate">نرخ خاص</option>
                        </select>
                      </div>
                      {ln.vatStatus === 'special_rate' && (
                        <div className="w-16">
                          <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                            درصد ٪
                          </label>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="any"
                            placeholder="٪"
                            value={ln.specialRatePercent}
                            onChange={(e) => updateLine(idx, { specialRatePercent: e.target.value })}
                            className="w-full h-9 px-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center text-xs font-mono"
                          />
                        </div>
                      )}
                      {ln.vatStatus !== 'exempt' && (
                        <>
                          <div className="flex-1 min-w-[120px]">
                            <label className="block text-[10px] font-bold text-indigo-600 dark:text-indigo-400 mb-1">
                              مبلغ ارزش افزوده (ریال)
                            </label>
                            <input
                              type="number"
                              min="0"
                              value={
                                ln.customVatAmountRial !== ''
                                  ? ln.customVatAmountRial
                                  : String(snap?.vatAmountRial ?? 0)
                              }
                              onChange={(e) =>
                                updateLine(idx, { customVatAmountRial: e.target.value })
                              }
                              className="w-full h-9 px-2.5 rounded-xl border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-950 text-left text-xs font-mono"
                            />
                          </div>
                          <label className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 h-9">
                            <input
                              type="checkbox"
                              checked={ln.isCreditableInput}
                              onChange={(e) => updateLine(idx, { isCreditableInput: e.target.checked })}
                            />
                            قابل اعتبار
                          </label>
                        </>
                      )}
                    </div>

                    <div className="md:col-span-3">
                      <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                        شرح ردیف (اختیاری)
                      </label>
                      <input
                        type="text"
                        placeholder="توضیح ردیف..."
                        value={ln.description}
                        onChange={(e) => updateLine(idx, { description: e.target.value })}
                        className="w-full h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                      />
                    </div>

                    <div className="md:col-span-2 h-9 flex items-center justify-between md:justify-end gap-2 bg-slate-50 dark:bg-slate-950/60 px-3 rounded-xl border border-slate-200/70 dark:border-slate-800">
                      <span className="text-[10px] text-slate-500">جمع:</span>
                      <span className="font-mono font-black text-slate-900 dark:text-white text-xs whitespace-nowrap">
                        {formatWithCommas(snap?.linePayableTotalRial || 0)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ErpButton
                size="sm"
                variant="primary"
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
                {showAdvanced ? 'بستن هزینه‌های جانبی' : 'کرایه حمل و هزینه‌های جانبی'}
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
            <div className="flex flex-wrap items-center gap-2">
              <ErpButton
                variant="ghost"
                disabled={submitting}
                onClick={resetComposerAndClose}
              >
                بازگشت و انصراف
              </ErpButton>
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

      {/* Official Purchase Invoices List (hidden while composer is open) */}
      {!showComposer && (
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
                        <button
                          type="button"
                          onClick={() => setPrintModalInv(inv)}
                          className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                          title="چاپ فاکتور خرید (فیش‌پرینتر / A5 / A4)"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          چاپ
                        </button>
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
      )}

      {/* Quick Supplier Creation Modal with Live Duplicate Suggestions */}
      {showQuickSupplierModal && (
        <UnifiedModal
          isOpen={showQuickSupplierModal}
          onClose={() => setShowQuickSupplierModal(false)}
          title="تعریف سریع تأمین‌کننده جدید"
        >
          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                نام تأمین‌کننده / شرکت *
              </label>
              <input
                type="text"
                autoFocus
                placeholder="نام تأمین‌کننده را وارد کنید..."
                value={quickSupName}
                onChange={(e) => setQuickSupName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            {similarSuppliers.length > 0 && (
              <div className="rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 p-3 space-y-2">
                <div className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300 font-bold text-[11px]">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>تأمین‌کنندگان مشابه قبلاً ثبت شده‌اند (برای جلوگیری از ثبت تکراری بررسی کنید):</span>
                </div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {similarSuppliers.map((sup) => (
                    <div
                      key={sup.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-slate-900/80 border border-amber-200/80 dark:border-amber-500/20"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 dark:text-white truncate">{sup.name}</div>
                        {sup.phone && (
                          <div className="text-[10px] text-slate-500 font-mono">
                            {toPersianDigits(sup.phone)}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSupplierId(sup.id);
                          setShowQuickSupplierModal(false);
                          feedback.success(`تأمین‌کننده «${sup.name}» انتخاب شد.`);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-bold shrink-0 cursor-pointer"
                      >
                        انتخاب
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                  شماره تماس (اختیاری)
                </label>
                <input
                  type="text"
                  dir="ltr"
                  placeholder="0912..."
                  value={quickSupPhone}
                  onChange={(e) => setQuickSupPhone(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-left"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                  کد تفصیلی / حسابداری (اختیاری)
                </label>
                <input
                  type="text"
                  dir="ltr"
                  placeholder="اختیاری"
                  value={quickSupAccountingCode}
                  onChange={(e) => setQuickSupAccountingCode(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-left"
                />
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                آدرس (اختیاری)
              </label>
              <input
                type="text"
                placeholder="نشانی تأمین‌کننده..."
                value={quickSupAddress}
                onChange={(e) => setQuickSupAddress(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <ErpButton variant="secondary" onClick={() => setShowQuickSupplierModal(false)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" onClick={handleCreateQuickSupplier}>
                <UserPlus className="w-4 h-4" />
                ثبت و انتخاب تأمین‌کننده
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* Edit Item Info Modal (opened directly from Purchase Invoice line) */}
      {editingItemModalId && editItemForm && (
        <UnifiedModal
          isOpen={Boolean(editingItemModalId)}
          onClose={() => {
            setEditingItemModalId(null);
            setEditItemLineIndex(null);
            setEditItemForm(null);
          }}
          title="ویرایش اطلاعات کالا"
        >
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">نام کالا *</label>
                <input
                  type="text"
                  value={editItemForm.name}
                  onChange={(e) => setEditItemForm({ ...editItemForm, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">کد کالا</label>
                <input
                  type="text"
                  dir="ltr"
                  value={editItemForm.code}
                  onChange={(e) => setEditItemForm({ ...editItemForm, code: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-left"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">دسته‌بندی</label>
                <select
                  value={editItemForm.categoryId}
                  onChange={(e) => setEditItemForm({ ...editItemForm, categoryId: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">بدون دسته‌بندی</option>
                  {periodCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">انبار کاردکس کالا</label>
                <select
                  value={editItemForm.warehouse}
                  onChange={(e) => setEditItemForm({ ...editItemForm, warehouse: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.name}>
                      {w.code ? `[${toPersianDigits(w.code)}] ` : ''}{w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">واحد سنجش اصلی</label>
                {periodPrimaryUnits.length > 0 ? (
                  <select
                    value={editItemForm.unit}
                    onChange={(e) => setEditItemForm({ ...editItemForm, unit: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {!periodPrimaryUnits.some((u) => u.name === editItemForm.unit) && editItemForm.unit && (
                      <option value={editItemForm.unit}>{editItemForm.unit}</option>
                    )}
                    {periodPrimaryUnits.map((u) => (
                      <option key={u.id} value={u.name}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={editItemForm.unit}
                    onChange={(e) => setEditItemForm({ ...editItemForm, unit: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                )}
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">واحد خرید کالا</label>
                {periodPurchaseUnits.length > 0 ? (
                  <select
                    value={editItemForm.purchaseUnit}
                    onChange={(e) => setEditItemForm({ ...editItemForm, purchaseUnit: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">هم‌سان با واحد اصلی</option>
                    {editItemForm.purchaseUnit &&
                      !periodPurchaseUnits.some((u) => u.name === editItemForm.purchaseUnit) && (
                        <option value={editItemForm.purchaseUnit}>{editItemForm.purchaseUnit}</option>
                      )}
                    {periodPurchaseUnits.map((u) => (
                      <option key={u.id} value={u.name}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    placeholder="مثلاً کارتن، گونی..."
                    value={editItemForm.purchaseUnit}
                    onChange={(e) => setEditItemForm({ ...editItemForm, purchaseUnit: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                )}
              </div>
              <div>
                <label className="block font-bold text-indigo-600 dark:text-indigo-400 mb-1">
                  ضریب تبدیل واحد خرید به واحد اصلی
                </label>
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  value={editItemForm.purchaseConversionFactor}
                  onChange={(e) =>
                    setEditItemForm({ ...editItemForm, purchaseConversionFactor: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-950 font-mono text-center"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                  قیمت مرجع هر {editItemForm.unit || 'واحد اصلی'} (ریال)
                </label>
                <input
                  type="number"
                  min="0"
                  value={editItemForm.price}
                  onChange={(e) => setEditItemForm({ ...editItemForm, price: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-left"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">تعداد در بسته</label>
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  value={editItemForm.qtyPerPackage}
                  onChange={(e) => setEditItemForm({ ...editItemForm, qtyPerPackage: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">وزن هر بسته</label>
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  value={editItemForm.packWeight}
                  onChange={(e) => setEditItemForm({ ...editItemForm, packWeight: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-700 dark:text-slate-200 mb-1">
                  نوع مالیات ارزش افزوده پیش‌فرض کالا (VAT)
                </label>
                <div className="flex items-center gap-2">
                  <select
                    value={editItemForm.vatStatus}
                    onChange={(e) =>
                      setEditItemForm({
                        ...editItemForm,
                        vatStatus: e.target.value as 'exempt' | 'taxable' | 'special_rate',
                      })
                    }
                    className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="exempt">معاف (۰٪)</option>
                    <option value="taxable">مشمول نرخ استاندارد دوره</option>
                    <option value="special_rate">نرخ خاص</option>
                  </select>
                  {editItemForm.vatStatus === 'special_rate' && (
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      placeholder="درصد ٪"
                      value={editItemForm.vatSpecialRatePercent}
                      onChange={(e) =>
                        setEditItemForm({ ...editItemForm, vatSpecialRatePercent: e.target.value })
                      }
                      className="w-24 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                    />
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <ErpButton
                variant="secondary"
                onClick={() => {
                  setEditingItemModalId(null);
                  setEditItemLineIndex(null);
                  setEditItemForm(null);
                }}
              >
                انصراف
              </ErpButton>
              <ErpButton variant="primary" onClick={handleSaveEditedItem}>
                <CheckCircle2 className="w-4 h-4" />
                ذخیره اطلاعات کالا و اعمال در فاکتور
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* Print Format Selection Modal */}
      {printModalInv && (
        <UnifiedModal
          isOpen={Boolean(printModalInv)}
          onClose={() => setPrintModalInv(null)}
          title={`چاپ فاکتور خرید ${printModalInv.docNo}`}
        >
          <div className="space-y-4 text-xs">
            <p className="text-slate-600 dark:text-slate-300">
              تأمین‌کننده: <strong>{printModalInv.supplierName}</strong> — جمع قابل پرداخت:{' '}
              <strong className="font-mono">{formatWithCommas(printModalInv.netPayableRial)} ریال</strong>
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => handlePrintPurchaseInvoice(printModalInv, 'thermal80')}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-emerald-500 hover:bg-emerald-50/50 dark:hover:bg-emerald-950/30 transition-all text-center space-y-1 cursor-pointer"
              >
                <Printer className="w-5 h-5 mx-auto text-emerald-600" />
                <div className="font-black text-slate-900 dark:text-white">فیش‌پرینتر حرارتی</div>
                <div className="text-[10px] text-slate-500">رول ۸۰ میلی‌متر</div>
              </button>
              <button
                type="button"
                onClick={() => handlePrintPurchaseInvoice(printModalInv, 'A5')}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-indigo-500 hover:bg-indigo-50/50 dark:hover:bg-indigo-950/30 transition-all text-center space-y-1 cursor-pointer"
              >
                <FileText className="w-5 h-5 mx-auto text-indigo-600" />
                <div className="font-black text-slate-900 dark:text-white">کاغذ A5</div>
                <div className="text-[10px] text-slate-500">فاکتور نیم‌برگ رسمی</div>
              </button>
              <button
                type="button"
                onClick={() => handlePrintPurchaseInvoice(printModalInv, 'A4')}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-sky-500 hover:bg-sky-50/50 dark:hover:bg-sky-950/30 transition-all text-center space-y-1 cursor-pointer"
              >
                <FileText className="w-5 h-5 mx-auto text-sky-600" />
                <div className="font-black text-slate-900 dark:text-white">کاغذ A4</div>
                <div className="text-[10px] text-slate-500">فاکتور کامل با جدول و امضا</div>
              </button>
            </div>
            <div className="flex justify-end">
              <ErpButton variant="secondary" onClick={() => setPrintModalInv(null)}>
                بستن
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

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
