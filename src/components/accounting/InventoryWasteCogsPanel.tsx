/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Unified Inventory Ledger, Kardex, FIFO Layers, Unit-Aware Stock Count,
 * 5-Way Daily Expandable Waste/Surplus Tree & COGS/Production GL Settings Panel.
 * (Phase 9: Saman Reference CoA tab is completely removed from daily ERP Accounting.)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Boxes,
  RefreshCw,
  Plus,
  ArrowLeftRight,
  ClipboardCheck,
  Trash2,
  CheckCircle2,
  Save,
  Layers,
  ChevronDown,
  ChevronLeft,
  Download,
  Printer,
  RotateCcw,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import type { AccAccount } from '../../shared/accounting';
import {
  INVENTORY_MOVEMENT_LABELS_FA,
  WASTE_SURPLUS_CATEGORY_LABELS_FA,
  type AccInventorySettings,
  type AccWasteSurplusEntry,
  type InventoryBalanceRow,
  type InventoryMovementType,
  type WasteSurplusCategory,
} from '../../shared/erpOperations';
import {
  GENERAL_WAREHOUSE_ID,
  PRODUCTION_GL_MODE_LABELS_FA,
  ensureGeneralWarehouseInList,
  type AccInventoryFifoLayer,
  type DailyWasteSurplusDayRow,
  type InventoryKardexRow,
} from '../../shared/erpSuite';

type ProductionGlPostingMode = keyof typeof PRODUCTION_GL_MODE_LABELS_FA;
import {
  approveWasteSurplusApi,
  createWasteSurplusApi,
  fetchInventoryBalances,
  fetchInventorySettings,
  fetchWasteSurplusData,
  postInventoryMovementApi,
  postWarehouseTransferApi,
  saveInventorySettingsApi,
} from '../../services/erpOperationsService';
import {
  bulkInventoryMovementsApi,
  fetchDailyWasteSurplusTree,
  fetchFifoLayers,
  fetchInventoryKardex,
  postUnitStockCountApi,
  recalculateFifoApi,
} from '../../services/erpSuiteService';
import {
  downloadCSV,
  formatWithCommas,
  getTodayJalali,
  printElement,
  toPersianDigits,
} from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { ErpButton, KpiStrip } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  accounts?: AccAccount[];
  activeBranchId: string;
  activePeriodId: string;
  canApprove: boolean;
  mode?: 'full' | 'operations' | 'accounting';
  onChanged?: () => void;
}

type SubTab = 'balances' | 'inbound' | 'outbound' | 'movements' | 'fifo_layers' | 'waste' | 'settings';

export const InventoryWasteCogsPanel: React.FC<Props> = ({
  db,
  accounts = [],
  activeBranchId,
  activePeriodId,
  canApprove,
  mode = 'full',
  onChanged,
}) => {
  const feedback = useErpFeedback();
  const [subTab, setSubTab] = useState<SubTab>(mode === 'accounting' ? 'fifo_layers' : 'balances');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const [invSettings, setInvSettings] = useState<AccInventorySettings | null>(null);
  const [balances, setBalances] = useState<InventoryBalanceRow[]>([]);
  const [totalInvValue, setTotalInvValue] = useState(0);
  const [negativeCount, setNegativeCount] = useState(0);

  // Full Kardex & filters (Phase 3)
  const [kardexRows, setKardexRows] = useState<InventoryKardexRow[]>([]);
  const [kardexWhFilter, setKardexWhFilter] = useState('');
  const [kardexTypeFilter, setKardexTypeFilter] = useState('');
  const [kardexDocSearch, setKardexDocSearch] = useState('');
  const [kardexDateFrom, setKardexDateFrom] = useState('');
  const [kardexDateTo, setKardexDateTo] = useState('');
  const [selectedMovIds, setSelectedMovIds] = useState<Set<string>>(new Set());
  const [bulkMovReport, setBulkMovReport] = useState<{
    succeeded: number;
    failed: number;
    results: Array<{ id: string; ok: boolean; error?: string }>;
  } | null>(null);

  // FIFO Layers (Phase 5)
  const [fifoLayers, setFifoLayers] = useState<AccInventoryFifoLayer[]>([]);
  const [fifoShowExhausted, setFifoShowExhausted] = useState(false);
  const [fifoRecalcItemId, setFifoRecalcItemId] = useState('');
  const [fifoRecalcReason, setFifoRecalcReason] = useState('');

  // Waste / Surplus + Daily Expandable Tree (Phase 7)
  const [wasteEntries, setWasteEntries] = useState<AccWasteSurplusEntry[]>([]);
  const [wasteRecon, setWasteRecon] = useState<any>(null);
  const [dailyTree, setDailyTree] = useState<DailyWasteSurplusDayRow[]>([]);
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());
  const [treeDateFrom, setTreeDateFrom] = useState('');
  const [treeDateTo, setTreeDateTo] = useState('');
  const [treeCategoryFilter, setTreeCategoryFilter] = useState('');
  const [treeOnlyApproved, setTreeOnlyApproved] = useState(false);

  // New movement form + table-first toggle for inbound/outbound tabs
  const [showInOutForm, setShowInOutForm] = useState(false);
  const [movType, setMovType] = useState<InventoryMovementType>('opening_balance');
  const [movItemKind, setMovItemKind] = useState<'product' | 'item'>('product');
  const [movItemId, setMovItemId] = useState('');
  const [movWarehouseId, setMovWarehouseId] = useState(GENERAL_WAREHOUSE_ID);
  const [movToWarehouseId, setMovToWarehouseId] = useState(db.warehouses?.[0]?.id || GENERAL_WAREHOUSE_ID);
  const [movQty, setMovQty] = useState('1');
  const [movUnitCost, setMovUnitCost] = useState('0');
  const [movDate, setMovDate] = useState(getTodayJalali());
  const [movReason, setMovReason] = useState('');
  const [movPostGl, setMovPostGl] = useState(true);

  // Unit-aware Stock Count adjustment form (Phase 3)
  const [scItemId, setScItemId] = useState('');
  const [scSystemQty, setScSystemQty] = useState('0');
  const [scCountedQty, setScCountedQty] = useState('0');
  const [scUnitMode, setScUnitMode] = useState<'main' | 'purchase'>('main');
  const [scConversionFactor, setScConversionFactor] = useState('1');
  const [scPurchaseUnitName, setScPurchaseUnitName] = useState('کارتن');
  const [scReason, setScReason] = useState('');

  // Waste / Surplus form
  const [wsCategory, setWsCategory] = useState<WasteSurplusCategory>('workshop_waste');
  const [wsDisposition, setWsDisposition] = useState<'restock_usable' | 'dispose_waste' | 'shortage_writeoff'>('dispose_waste');
  const [wsItemId, setWsItemId] = useState('');
  const [wsQty, setWsQty] = useState('1');
  const [wsUnitCost, setWsUnitCost] = useState('0');
  const [wsDate, setWsDate] = useState(getTodayJalali());
  const [wsDept, setWsDept] = useState('');
  const [wsReason, setWsReason] = useState('');

  const postableAccounts = accounts.filter((a) => a.isActive && a.isPostable);
  const warehouses = useMemo(() => {
    const periodWh = (db.warehouses || []).filter((w) => !w.periodId || w.periodId === activePeriodId);
    return ensureGeneralWarehouseInList(periodWh, activePeriodId);
  }, [db.warehouses, activePeriodId]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [setRes, balRes, kardexRes, wsRes, treeRes, fifoRes] = await Promise.all([
        fetchInventorySettings(activePeriodId, activeBranchId),
        fetchInventoryBalances(activePeriodId, activeBranchId),
        fetchInventoryKardex(
          activePeriodId,
          {
            warehouseId: kardexWhFilter || undefined,
            movementType: (kardexTypeFilter || undefined) as InventoryMovementType | undefined,
            dateFrom: kardexDateFrom || undefined,
            dateTo: kardexDateTo || undefined,
            docNo: kardexDocSearch || undefined,
          },
          activeBranchId
        ),
        fetchWasteSurplusData(activePeriodId, activeBranchId),
        fetchDailyWasteSurplusTree(
          activePeriodId,
          {
            dateFrom: treeDateFrom || undefined,
            dateTo: treeDateTo || undefined,
            category: (treeCategoryFilter || undefined) as WasteSurplusCategory | undefined,
            status: treeOnlyApproved ? 'approved' : undefined,
          },
          activeBranchId
        ),
        fetchFifoLayers(activePeriodId, { onlyOpen: !fifoShowExhausted }, activeBranchId),
      ]);
      setInvSettings(setRes.settings);
      setBalances(balRes.rows);
      setTotalInvValue(balRes.totalInventoryValueRial);
      setNegativeCount(balRes.negativeCount);
      setKardexRows(kardexRes.rows || []);
      setWasteEntries(wsRes.entries);
      setWasteRecon(wsRes.reconciliation);
      setDailyTree(treeRes.report?.days || []);
      setFifoLayers(fifoRes.layers || []);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری دفترکل یکپارچه انبار و ضایعات');
    } finally {
      setLoading(false);
    }
  }, [
    activeBranchId,
    activePeriodId,
    feedback,
    fifoShowExhausted,
    kardexDateFrom,
    kardexDateTo,
    kardexDocSearch,
    kardexTypeFilter,
    kardexWhFilter,
    treeCategoryFilter,
    treeDateFrom,
    treeDateTo,
    treeOnlyApproved,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const catalogOptions = useMemo(
    () =>
      movItemKind === 'product'
        ? (db.products || []).map((p) => ({
            id: p.id,
            code: p.code || p.id,
            name: p.name,
            unit: p.unit || 'عدد',
            purchaseUnit: (p as any).purchaseUnit || 'کارتن',
            packFactor: Number((p as any).packWeight || (p as any).conversionFactor || 1) || 1,
            cost: p.cogsPrice || p.purchaseCost || 0,
          }))
        : (db.items || []).map((i) => ({
            id: i.id,
            code: i.code || i.id,
            name: i.name,
            unit: i.unit || 'کیلو',
            purchaseUnit: i.purchaseUnit || 'کیسه',
            packFactor: Number(i.packWeight || i.conversionFactor || 1) || 1,
            cost: i.unitPrice || 0,
          })),
    [db.items, db.products, movItemKind]
  );

  const selectedScItem = catalogOptions.find((x) => x.id === scItemId);
  const scConvertedMainQty = useMemo(() => {
    const entered = Number(scCountedQty || 0);
    const factor = scUnitMode === 'purchase' ? Math.max(0.0001, Number(scConversionFactor || 1)) : 1;
    return Math.round(entered * factor * 10000) / 10000;
  }, [scConversionFactor, scCountedQty, scUnitMode]);

  const handlePostMovement = async () => {
    const item = catalogOptions.find((x) => x.id === movItemId);
    if (!item) {
      feedback.error('لطفاً کالا یا محصول را انتخاب کنید.');
      return;
    }
    const wh = warehouses.find((w) => w.id === movWarehouseId);
    setBusy(true);
    try {
      if (movType === 'warehouse_transfer_out') {
        const toWh = warehouses.find((w) => w.id === movToWarehouseId);
        await postWarehouseTransferApi(
          activePeriodId,
          {
            itemKind: movItemKind,
            itemId: item.id,
            itemCode: item.code,
            itemName: item.name,
            fromWarehouseId: movWarehouseId,
            fromWarehouseName: wh?.name || movWarehouseId,
            toWarehouseId: movToWarehouseId,
            toWarehouseName: toWh?.name || movToWarehouseId,
            qty: Number(movQty),
            unit: item.unit,
            effectiveDate: movDate,
            reason: movReason || 'انتقال بین انبارها',
          },
          activeBranchId
        );
        feedback.success('انتقال بین انبارها با موفقیت ثبت شد.');
      } else {
        await postInventoryMovementApi(
          activePeriodId,
          {
            movementType: movType,
            itemKind: movItemKind,
            itemId: item.id,
            itemCode: item.code,
            itemName: item.name,
            warehouseId: movWarehouseId,
            warehouseName: wh?.name || movWarehouseId,
            qty: Number(movQty),
            unit: item.unit,
            unitCostRial: Number(movUnitCost) || item.cost,
            effectiveDate: movDate,
            sourceType: 'manual_ledger',
            sourceId: `${movType}-${Date.now()}`,
            sourceKey: `manual:${movType}:${item.id}:${movWarehouseId}:${Date.now()}`,
            reason: movReason || INVENTORY_MOVEMENT_LABELS_FA[movType],
            postToGl: movPostGl,
          },
          activeBranchId
        );
        feedback.success('گردش انبار با موفقیت در دفترکل یکپارچه ثبت شد.');
      }
      setMovReason('');
      setShowInOutForm(false);
      await loadData();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت گردش انبار');
    } finally {
      setBusy(false);
    }
  };

  const handleUnitStockCountAdjust = async () => {
    const item = catalogOptions.find((x) => x.id === scItemId);
    if (!item) {
      feedback.error('کالا برای تعدیل انبارگردانی را انتخاب کنید.');
      return;
    }
    const wh = warehouses.find((w) => w.id === movWarehouseId);
    setBusy(true);
    try {
      const res = await postUnitStockCountApi(
        activePeriodId,
        {
          itemKind: movItemKind,
          itemId: item.id,
          itemCode: item.code,
          itemName: item.name,
          warehouseId: movWarehouseId,
          warehouseName: wh?.name || movWarehouseId,
          enteredQty: Number(scCountedQty),
          enteredUnit: scUnitMode === 'purchase' ? scPurchaseUnitName : item.unit,
          conversionFactor: scUnitMode === 'purchase' ? Number(scConversionFactor || 1) : 1,
          baseUnit: item.unit,
          unitCostRial: item.cost,
          effectiveDate: movDate,
          reason: scReason || 'تعدیل تاییدشده انبارگردانی',
          postToGl: canApprove,
        },
        activeBranchId
      );
      if (!res.movement) {
        feedback.success('اختلافی بین موجودی سیستم و شمارش وجود نداشت.');
      } else {
        feedback.success(
          `تعدیل انبارگردانی ثبت شد (${res.movement.journalVoucherNo || res.movement.movementNo}) — معادل واحد اصلی: ${toPersianDigits(res.countedBaseQty)} ${item.unit}.`
        );
      }
      await loadData();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت تعدیل انبارگردانی');
    } finally {
      setBusy(false);
    }
  };

  const handleBulkMovementsAction = async (action: 'post_gl' | 'reverse_gl' | 'reverse') => {
    const ids = Array.from(selectedMovIds) as string[];
    if (ids.length === 0) return;
    setBusy(true);
    try {
      const reasonText =
        action === 'post_gl'
          ? 'صدور دسته‌جمعی سند حسابداری گردش‌های انبار'
          : action === 'reverse_gl'
            ? 'برگشت دسته‌جمعی سند حسابداری گردش‌های انبار'
            : 'برگشت دسته‌جمعی گردش‌ها و سند حسابداری از کاردکس';
      const res = await bulkInventoryMovementsApi(
        activePeriodId,
        { action, movementIds: ids, reason: reasonText },
        activeBranchId
      );
      setBulkMovReport({
        succeeded: res.report.succeeded,
        failed: res.report.failed,
        results: res.report.results,
      });
      setSelectedMovIds(new Set());
      feedback.success(
        `عملیات دسته‌جمعی: ${toPersianDigits(res.report.succeeded)} موفق، ${toPersianDigits(res.report.failed)} خطا.`
      );
      await loadData();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در عملیات دسته‌جمعی گردش‌های انبار');
    } finally {
      setBusy(false);
    }
  };

  const handleRecalculateFifo = async () => {
    if (fifoRecalcReason.trim().length < 5) {
      feedback.warning('لطفاً علت بازمحاسبه FIFO را حداقل در ۵ کاراکتر وارد کنید.');
      return;
    }
    const targetLayer = fifoRecalcItemId
      ? fifoLayers.find((l) => l.itemId === fifoRecalcItemId)
      : fifoLayers[0];
    const targetItemId = fifoRecalcItemId || targetLayer?.itemId;
    if (!targetItemId) {
      feedback.warning('کالای دارای لایه FIFO برای بازمحاسبه انتخاب یا یافت نشد.');
      return;
    }
    setBusy(true);
    try {
      const res = await recalculateFifoApi(
        activePeriodId,
        {
          itemKind: targetLayer?.itemKind || movItemKind,
          itemId: targetItemId,
          warehouseId: targetLayer?.warehouseId || movWarehouseId,
          reason: fifoRecalcReason.trim(),
        },
        activeBranchId
      );
      feedback.success(
        `بازمحاسبه FIFO تکمیل شد: ${toPersianDigits(res.rebuiltLayers)} لایه و ${toPersianDigits(res.rebuiltAllocations)} تخصیص پردازش شد (اختلاف بها: ${formatWithCommas(res.costDeltaRial)} ریال).`
      );
      setFifoRecalcReason('');
      await loadData();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بازمحاسبه لایه‌های FIFO');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateWaste = async () => {
    const prod = (db.products || []).find((p) => p.id === wsItemId);
    if (!prod) {
      feedback.error('لطفاً محصول را انتخاب کنید.');
      return;
    }
    setBusy(true);
    try {
      await createWasteSurplusApi(
        activePeriodId,
        {
          category: wsCategory,
          disposition: wsDisposition,
          itemKind: 'product',
          itemId: prod.id,
          itemCode: prod.code || prod.id,
          itemName: prod.name,
          warehouseId: movWarehouseId,
          qty: Number(wsQty),
          unit: prod.unit || 'عدد',
          effectiveDate: wsDate,
          departmentName: wsDept || undefined,
          reason: wsReason,
          unitCostRial: Number(wsUnitCost) || prod.cogsPrice || prod.purchaseCost || 0,
        },
        activeBranchId
      );
      feedback.success('رکورد مازاد/برگشتی/ضایعات ثبت شد و آماده تأیید مالی است.');
      setWsReason('');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت مازاد/ضایعات');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveWaste = async (id: string) => {
    setBusy(true);
    try {
      const res = await approveWasteSurplusApi(activePeriodId, id, activeBranchId);
      feedback.success(
        res.entry.journalVoucherNo
          ? `تأیید و سند حسابداری ${res.entry.journalVoucherNo} صادر شد.`
          : 'تأیید و در گردش انبار ثبت شد.'
      );
      await loadData();
      onChanged?.();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تأیید مازاد/ضایعات');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!invSettings) return;
    setBusy(true);
    try {
      await saveInventorySettingsApi(activePeriodId, invSettings, activeBranchId);
      feedback.success('تنظیمات ارزش‌گذاری انبار، FIFO/میانگین و حساب‌های تولید/COGS ذخیره شد.');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات انبار');
    } finally {
      setBusy(false);
    }
  };

  const handleExportDailyTreeCsv = () => {
    const header = [
      'تاریخ',
      'مازاد پایان روز (مقدار)',
      'مازاد پایان روز (ریال)',
      'برگشت به تولید (مقدار)',
      'برگشت به تولید (ریال)',
      'ضایعات کارگاهی (مقدار)',
      'ضایعات کارگاهی (ریال)',
      'ضایعات فروشگاهی (مقدار)',
      'ضایعات فروشگاهی (ریال)',
      'کسری تولید (مقدار)',
      'کسری تولید (ریال)',
      'جمع کل ریالی',
    ];
    const rows = dailyTree.map((d) => [
      d.date,
      d.eodSurplus.qty,
      d.eodSurplus.valueRial,
      d.returnToProduction.qty,
      d.returnToProduction.valueRial,
      d.workshopWaste.qty,
      d.workshopWaste.valueRial,
      d.customerReturnWaste.qty,
      d.customerReturnWaste.valueRial,
      d.productionShortage.qty,
      d.productionShortage.valueRial,
      d.totalValueRial,
    ]);
    downloadCSV(`daily_waste_surplus_tree_${activePeriodId}.csv`, header, rows);
  };

  const toggleDayExpand = (date: string) => {
    setExpandedDays((prev) => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  };

  const valuationLabel =
    invSettings?.valuationMethod === 'fifo'
      ? 'FIFO (اولین صادره از اولین وارده)'
      : invSettings?.valuationMethod === 'standard_cost'
      ? 'هزینه استاندارد'
      : 'میانگین موزون';

  return (
    <div className="space-y-5 text-right" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-950/70 p-1 rounded-xl border border-slate-800">
          {[
            ...(mode !== 'accounting'
              ? [
                  { id: 'balances', label: 'موجودی و ارزش لحظه‌ای', icon: <Boxes className="w-3.5 h-3.5" /> },
                  { id: 'inbound', label: 'مدیریت ورود کالا', icon: <Plus className="w-3.5 h-3.5 text-emerald-400" /> },
                  { id: 'outbound', label: 'مدیریت خروج کالا', icon: <ArrowLeftRight className="w-3.5 h-3.5 text-rose-400" /> },
                  { id: 'movements', label: 'کاردکس کامل، انتقال و تعدیل', icon: <ArrowLeftRight className="w-3.5 h-3.5" /> },
                ]
              : []),
            ...(mode !== 'operations'
              ? [
                  { id: 'fifo_layers', label: 'لایه‌های FIFO و بازمحاسبه', icon: <Layers className="w-3.5 h-3.5" /> },
                  { id: 'waste', label: 'گزارش درختی روزانه و مازاد/ضایعات (۵گانه)', icon: <Trash2 className="w-3.5 h-3.5" /> },
                  { id: 'settings', label: 'تنظیمات FIFO، تطبیق دفترکل و COGS', icon: <ClipboardCheck className="w-3.5 h-3.5" /> },
                ]
              : []),
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setSubTab(t.id as SubTab);
                setSelectedMovIds(new Set());
                setShowInOutForm(false);
                if (t.id === 'inbound') setMovType('purchase_receipt');
                if (t.id === 'outbound') setMovType('internal_consumption');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                subTab === t.id
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>
        <ErpButton
          variant="secondary"
          size="sm"
          icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
          onClick={() => void loadData()}
        >
          بروزرسانی
        </ErpButton>
      </div>

      <KpiStrip
        items={[
          {
            label: 'ارزش کل موجودی انبار (دفترکل انبار)',
            value: formatWithCommas(totalInvValue),
            sublabel: `ریال | روش فعال: ${valuationLabel}`,
            tone: 'default',
          },
          {
            label: 'اقلام دارای موجودی منفی',
            value: toPersianDigits(negativeCount),
            sublabel: 'نیازمند بررسی کاردکس یا ثبت رسید',
            tone: negativeCount > 0 ? 'danger' : 'success',
          },
          {
            label: 'زیان ضایعات و کسری تأییدشده',
            value: formatWithCommas(wasteRecon?.totalApprovedWasteLossRial || 0),
            sublabel: 'ریال ثبت‌شده در دفترکل',
            tone: (wasteRecon?.totalApprovedWasteLossRial || 0) > 0 ? 'warning' : 'default',
          },
          {
            label: 'ارزش مازاد/برگشتی قابل استفاده',
            value: formatWithCommas(wasteRecon?.totalRestockedSurplusRial || 0),
            sublabel: 'ریال بازگشت‌یافته به انبار بدون ثبت زیان کاذب',
            tone: 'success',
          },
        ]}
      />

      {/* TAB 1: REAL-TIME BALANCES */}
      {subTab === 'balances' && (
        <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">کالا / محصول</th>
                  <th className="p-3">انبار</th>
                  <th className="p-3">اول دوره</th>
                  <th className="p-3">ورودی</th>
                  <th className="p-3">خروجی</th>
                  <th className="p-3">مانده فعلی</th>
                  <th className="p-3">بهای واحد میانگین (ریال)</th>
                  <th className="p-3">ارزش موجودی (ریال)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 tabular-nums">
                {balances.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-slate-500">
                      هنوز گردشی در دفترکل یکپارچه انبار برای این دوره ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  balances.map((r) => (
                    <tr key={`${r.itemKind}-${r.itemId}-${r.warehouseId}`} className="hover:bg-slate-900/50">
                      <td className="p-3">
                        <div className="font-bold text-white">{r.itemName}</div>
                        <div className="text-[10px] text-slate-400">
                          {r.itemKind === 'product' ? 'محصول' : 'ماده اولیه'} — {toPersianDigits(r.itemCode)}
                        </div>
                      </td>
                      <td className="p-3 text-slate-300">{r.warehouseName}</td>
                      <td className="p-3 font-mono">{toPersianDigits(r.openingQty)}</td>
                      <td className="p-3 font-mono text-emerald-400">+{toPersianDigits(r.inQty)}</td>
                      <td className="p-3 font-mono text-amber-300">-{toPersianDigits(r.outQty)}</td>
                      <td className={`p-3 font-mono font-black ${r.isNegative ? 'text-rose-400' : 'text-white'}`}>
                        {toPersianDigits(r.endingQty)} {r.unit}
                      </td>
                      <td className="p-3 font-mono text-sky-300">{formatWithCommas(r.weightedAvgUnitCostRial)}</td>
                      <td className="p-3 font-mono font-bold text-emerald-300">{formatWithCommas(r.endingValueRial)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* DEDICATED INBOUND & OUTBOUND MANAGEMENT TABLES WITH BULK GL POST / REVERSE */}
      {(subTab === 'inbound' || subTab === 'outbound') && (() => {
        const isInTab = subTab === 'inbound';
        const filteredRows = [...kardexRows]
          .reverse()
          .filter((m) => (isInTab ? m.inQty > 0 : m.outQty > 0));
        const allSelected =
          filteredRows.length > 0 && filteredRows.every((r) => selectedMovIds.has(r.id));

        return (
          <div className="space-y-4 text-xs">
            {/* Table-first vs Form view toggle (consistent with Customers module) */}
            {showInOutForm ? (
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                <h4 className="font-black text-white flex items-center gap-2">
                  {isInTab ? (
                    <Plus className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <ArrowLeftRight className="w-4 h-4 text-rose-400" />
                  )}
                  <span>
                    {isInTab
                      ? 'ثبت ورود کالا به انبار (رسید خرید، تولید، اول دوره، اضافی)'
                      : 'ثبت خروج کالا از انبار (مصرف داخلی، فروش، تولید، ضایعات)'}
                  </span>
                </h4>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<ArrowRight className="w-3.5 h-3.5" />}
                  onClick={() => setShowInOutForm(false)}
                >
                  بازگشت و انصراف
                </ErpButton>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                <select
                  value={movType}
                  onChange={(e) => setMovType(e.target.value as InventoryMovementType)}
                  className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  {isInTab ? (
                    <>
                      <option value="purchase_receipt">رسید خرید کالا</option>
                      <option value="opening_balance">موجودی اول دوره</option>
                      <option value="production_receipt">رسید محصول از تولید</option>
                      <option value="sale_return_in">برگشت از فروش (ورود)</option>
                      <option value="stock_count_overage">اضافی انبارگردانی</option>
                      <option value="surplus_gain">مازاد قابل استفاده</option>
                    </>
                  ) : (
                    <>
                      <option value="internal_consumption">مصرف داخلی / حواله خروج</option>
                      <option value="sale_issue">خروج بابت فروش</option>
                      <option value="production_consumption">مصرف مواد در تولید</option>
                      <option value="waste_loss">خروج ضایعات</option>
                      <option value="stock_count_shortage">کسری انبارگردانی</option>
                    </>
                  )}
                </select>
                <select
                  value={movItemKind}
                  onChange={(e) => {
                    setMovItemKind(e.target.value as 'product' | 'item');
                    setMovItemId('');
                  }}
                  className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="item">ماده اولیه / کالا</option>
                  <option value="product">محصول فروش</option>
                </select>
                <select
                  value={movItemId}
                  onChange={(e) => setMovItemId(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="">-- انتخاب کالا/محصول --</option>
                  {(movItemKind === 'product' ? db.products || [] : db.items || []).map((x: any) => (
                    <option key={x.id} value={x.id}>
                      {x.code} — {x.name}
                    </option>
                  ))}
                </select>
                <select
                  value={movWarehouseId}
                  onChange={(e) => setMovWarehouseId(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="any"
                  value={movQty}
                  onChange={(e) => setMovQty(e.target.value)}
                  placeholder="مقدار"
                  className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                />
                <input
                  type="number"
                  step="any"
                  value={movUnitCost}
                  onChange={(e) => setMovUnitCost(e.target.value)}
                  placeholder="بهای واحد (ریال)"
                  className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                  <ShamsiDatePicker value={movDate} onChange={setMovDate} />
                  <input
                    type="text"
                    value={movReason}
                    onChange={(e) => setMovReason(e.target.value)}
                    placeholder="شرح ورود/خروج..."
                    className="flex-1 min-w-[180px] bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
                  />
                  <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={movPostGl}
                      onChange={(e) => setMovPostGl(e.target.checked)}
                    />
                    <span>صدور همزمان سند حسابداری</span>
                  </label>
                </div>
                <div className="flex items-center gap-2">
                  <ErpButton variant="secondary" size="sm" onClick={() => setShowInOutForm(false)}>
                    بازگشت و انصراف
                  </ErpButton>
                  <ErpButton variant="primary" size="sm" disabled={busy} onClick={() => void handlePostMovement()}>
                    {isInTab ? 'ثبت ورود کالا' : 'ثبت خروج کالا'}
                  </ErpButton>
                </div>
              </div>
            </div>
            ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/60 border border-slate-800 rounded-2xl px-4 py-3">
                <div className="font-black text-white flex items-center gap-2">
                  {isInTab ? (
                    <Plus className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <ArrowLeftRight className="w-4 h-4 text-rose-400" />
                  )}
                  <span>
                    {isInTab ? 'لیست اسناد ورود کالا' : 'لیست اسناد خروج کالا'} ({toPersianDigits(filteredRows.length)} رکورد)
                  </span>
                </div>
                <ErpButton
                  variant="primary"
                  size="sm"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={() => {
                    setMovType(isInTab ? 'purchase_receipt' : 'internal_consumption');
                    setShowInOutForm(true);
                  }}
                >
                  {isInTab ? 'افزودن ورود کالا' : 'افزودن خروج کالا'}
                </ErpButton>
              </div>

            {selectedMovIds.size > 0 && canApprove && (
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/35">
                <span className="font-bold text-indigo-200">
                  {toPersianDigits(selectedMovIds.size)} ردیف {isInTab ? 'ورود کالا' : 'خروج کالا'} انتخاب شده:
                </span>
                <div className="flex flex-wrap gap-2">
                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleBulkMovementsAction('post_gl')}
                  >
                    صدور سند حسابداری دسته‌جمعی
                  </ErpButton>
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleBulkMovementsAction('reverse_gl')}
                  >
                    برگشت/حذف سند حسابداری دسته‌جمعی
                  </ErpButton>
                  <ErpButton
                    variant="danger"
                    size="sm"
                    disabled={busy}
                    icon={<RotateCcw className="w-3.5 h-3.5" />}
                    onClick={() => void handleBulkMovementsAction('reverse')}
                  >
                    برگشت کامل گردش و سند
                  </ErpButton>
                  <ErpButton variant="secondary" size="sm" onClick={() => setSelectedMovIds(new Set())}>
                    لغو
                  </ErpButton>
                </div>
              </div>
            )}

            {bulkMovReport && (
              <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                <div className="flex justify-between font-bold text-slate-200">
                  <span>
                    گزارش عملیات دسته‌جمعی: {toPersianDigits(bulkMovReport.succeeded)} موفق · {toPersianDigits(bulkMovReport.failed)} خطا
                  </span>
                  <button type="button" onClick={() => setBulkMovReport(null)} className="text-slate-400 hover:text-white cursor-pointer">
                    بستن
                  </button>
                </div>
                {bulkMovReport.results.filter((r) => !r.ok).map((r) => (
                  <div key={r.id} className="text-rose-400 text-[11px]">
                    {r.id}: {r.error}
                  </div>
                ))}
              </div>
            )}

            <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right border-collapse">
                  <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="p-2.5 w-8 text-center">
                        <input
                          type="checkbox"
                          checked={allSelected}
                          onChange={(e) => {
                            if (e.target.checked) setSelectedMovIds(new Set(filteredRows.map((r) => r.id)));
                            else setSelectedMovIds(new Set());
                          }}
                        />
                      </th>
                      <th className="p-2.5">شماره / تاریخ</th>
                      <th className="p-2.5">نوع {isInTab ? 'ورود' : 'خروج'}</th>
                      <th className="p-2.5">کالا / انبار</th>
                      <th className="p-2.5">مقدار</th>
                      <th className="p-2.5">بهای واحد / کل (ریال)</th>
                      <th className="p-2.5">سند حسابداری</th>
                      <th className="p-2.5">شرح / مبدأ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 tabular-nums">
                    {filteredRows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-6 text-center text-slate-500">
                          هیچ سندی در جدول {isInTab ? 'ورود کالا' : 'خروج کالا'} ثبت نشده است.
                        </td>
                      </tr>
                    ) : (
                      filteredRows.map((m) => (
                        <tr key={m.id} className="hover:bg-slate-900/50">
                          <td className="p-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={selectedMovIds.has(m.id)}
                              onChange={(e) => {
                                const next = new Set(selectedMovIds);
                                if (e.target.checked) next.add(m.id);
                                else next.delete(m.id);
                                setSelectedMovIds(next);
                              }}
                            />
                          </td>
                          <td className="p-2.5">
                            <div className="font-mono text-sky-300 font-bold">{m.movementNo}</div>
                            <div className="text-[10px] text-slate-400">{toPersianDigits(m.effectiveDate)}</div>
                          </td>
                          <td className="p-2.5 font-bold text-slate-200">{INVENTORY_MOVEMENT_LABELS_FA[m.movementType]}</td>
                          <td className="p-2.5">
                            <div className="font-bold text-white">{m.itemName}</div>
                            <div className="text-[10px] text-slate-400">{m.warehouseName}</div>
                          </td>
                          <td className={`p-2.5 font-mono font-black ${isInTab ? 'text-emerald-400' : 'text-rose-400'}`}>
                            {isInTab ? `+${toPersianDigits(m.inQty)}` : `-${toPersianDigits(m.outQty)}`} {m.unit}
                          </td>
                          <td className="p-2.5 font-mono">
                            <div className="text-amber-300 font-bold">{formatWithCommas(m.totalCostRial)}</div>
                            <div className="text-[10px] text-slate-400">واحد: {formatWithCommas(m.unitCostRial)}</div>
                          </td>
                          <td className="p-2.5 font-mono">
                            {m.journalVoucherNo ? (
                              <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                سند {m.journalVoucherNo}
                              </span>
                            ) : (
                              <span className="text-amber-400 text-[11px]">بدون سند</span>
                            )}
                          </td>
                          <td className="p-2.5 text-slate-400 max-w-[220px] truncate">{m.reason || m.sourceType}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            </div>
            )}
          </div>
        );
      })()}

      {/* TAB 2: COMPLETE KARDEX + MOVEMENT ENTRY + UNIT-AWARE STOCK COUNT */}
      {subTab === 'movements' && (
        <div className="space-y-5">
          {canApprove && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
                <div className="font-black text-sky-300 flex items-center gap-1.5">
                  <Plus className="w-4 h-4" />
                  ثبت گردش انبار یا انتقال بین انبارها (غیرقابل حذف)
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">نوع گردش</label>
                    <select
                      value={movType}
                      onChange={(e) => setMovType(e.target.value as InventoryMovementType)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      {Object.entries(INVENTORY_MOVEMENT_LABELS_FA)
                        .filter(([k]) => k !== 'warehouse_transfer_in')
                        .map(([k, lbl]) => (
                          <option key={k} value={k}>
                            {lbl}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">گروه قلم</label>
                    <select
                      value={movItemKind}
                      onChange={(e) => {
                        setMovItemKind(e.target.value as 'product' | 'item');
                        setMovItemId('');
                        setScItemId('');
                      }}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      <option value="product">محصول نهایی</option>
                      <option value="item">ماده اولیه / کالا</option>
                    </select>
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-slate-400 mb-1">انتخاب کالا / محصول</label>
                    <select
                      value={movItemId}
                      onChange={(e) => {
                        setMovItemId(e.target.value);
                        const found = catalogOptions.find((x) => x.id === e.target.value);
                        if (found) setMovUnitCost(String(found.cost || 0));
                      }}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      <option value="">-- انتخاب کنید --</option>
                      {catalogOptions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">انبار</label>
                    <select
                      value={movWarehouseId}
                      onChange={(e) => setMovWarehouseId(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      {warehouses.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {movType === 'warehouse_transfer_out' ? (
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">انبار مقصد</label>
                      <select
                        value={movToWarehouseId}
                        onChange={(e) => setMovToWarehouseId(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                      >
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">تاریخ مؤثر</label>
                      <ShamsiDatePicker value={movDate} onChange={setMovDate} />
                    </div>
                  )}
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">مقدار</label>
                    <input
                      type="number"
                      step="any"
                      value={movQty}
                      onChange={(e) => setMovQty(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">بهای واحد (ریال)</label>
                    <input
                      type="number"
                      value={movUnitCost}
                      onChange={(e) => setMovUnitCost(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-slate-400 mb-1">شرح / علت</label>
                    <input
                      type="text"
                      value={movReason}
                      onChange={(e) => setMovReason(e.target.value)}
                      placeholder="شرح مستند گردش انبار..."
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between pt-2">
                  <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={movPostGl}
                      onChange={(e) => setMovPostGl(e.target.checked)}
                      className="rounded border-slate-600"
                    />
                    <span>صدور خودکار سند دفترکل (در صورت اثر مالی)</span>
                  </label>
                  <ErpButton variant="primary" size="sm" disabled={busy} onClick={handlePostMovement}>
                    ثبت گردش
                  </ErpButton>
                </div>
              </div>

              {/* Unit-Aware Stock Count Adjustment (Main OR Purchase Unit) */}
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
                <div className="font-black text-amber-300 flex items-center gap-1.5">
                  <ClipboardCheck className="w-4 h-4" />
                  تعدیل رسمی انبارگردانی (شمارش با واحد اصلی یا واحد خرید + ضریب تبدیل دقیق)
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="col-span-2">
                    <label className="block text-[11px] text-slate-400 mb-1">کالا / محصول</label>
                    <select
                      value={scItemId}
                      onChange={(e) => {
                        setScItemId(e.target.value);
                        const b = balances.find((x) => x.itemId === e.target.value && x.warehouseId === movWarehouseId);
                        setScSystemQty(String(b?.endingQty || 0));
                        const found = catalogOptions.find((x) => x.id === e.target.value);
                        if (found) {
                          setScPurchaseUnitName(found.purchaseUnit);
                          setScConversionFactor(String(found.packFactor || 1));
                        }
                      }}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      <option value="">-- انتخاب کالا --</option>
                      {catalogOptions.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">واحد شمارش فیزیکی</label>
                    <select
                      value={scUnitMode}
                      onChange={(e) => setScUnitMode(e.target.value as 'main' | 'purchase')}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    >
                      <option value="main">واحد اصلی ({selectedScItem?.unit || 'اصلی'})</option>
                      <option value="purchase">واحد خرید / بسته ({scPurchaseUnitName})</option>
                    </select>
                  </div>
                  {scUnitMode === 'purchase' ? (
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">ضریب تبدیل به واحد اصلی</label>
                      <input
                        type="number"
                        step="any"
                        value={scConversionFactor}
                        onChange={(e) => setScConversionFactor(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">موجودی سیستم (واحد اصلی)</label>
                      <input
                        type="number"
                        step="any"
                        value={scSystemQty}
                        onChange={(e) => setScSystemQty(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      مقدار شمارش‌شده ({scUnitMode === 'purchase' ? scPurchaseUnitName : selectedScItem?.unit || 'اصلی'})
                    </label>
                    <input
                      type="number"
                      step="any"
                      value={scCountedQty}
                      onChange={(e) => setScCountedQty(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                    />
                  </div>
                  <div className="flex flex-col justify-center bg-slate-900/70 border border-slate-800 rounded-xl px-2.5 py-1.5">
                    <span className="text-[10px] text-slate-400">معادل دقیق به واحد اصلی:</span>
                    <span className="font-mono font-black text-emerald-300">
                      {toPersianDigits(scConvertedMainQty)} {selectedScItem?.unit || ''}
                    </span>
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[11px] text-slate-400 mb-1">علت تعدیل انبارگردانی</label>
                    <input
                      type="text"
                      value={scReason}
                      onChange={(e) => setScReason(e.target.value)}
                      placeholder="گزارش شمارش پایان ماه..."
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                    />
                  </div>
                </div>
                <div className="flex justify-end pt-2">
                  <ErpButton variant="primary" size="sm" disabled={busy} onClick={handleUnitStockCountAdjust}>
                    تأیید و صدور سند تعدیل انبارگردانی
                  </ErpButton>
                </div>
              </div>
            </div>
          )}

          {/* Kardex Filter Bar & Bulk Reverse */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-3.5 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              <select
                value={kardexWhFilter}
                onChange={(e) => setKardexWhFilter(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
              >
                <option value="">همه انبارها</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
              <select
                value={kardexTypeFilter}
                onChange={(e) => setKardexTypeFilter(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
              >
                <option value="">همه انواع گردش</option>
                {Object.entries(INVENTORY_MOVEMENT_LABELS_FA).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={kardexDocSearch}
                onChange={(e) => setKardexDocSearch(e.target.value)}
                placeholder="جستجو شماره گردش / سند..."
                className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
              />
              <ShamsiDatePicker value={kardexDateFrom} onChange={setKardexDateFrom} placeholder="از تاریخ" />
              <ShamsiDatePicker value={kardexDateTo} onChange={setKardexDateTo} placeholder="تا تاریخ" />
            </div>

            {selectedMovIds.size > 0 && canApprove && (
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30">
                <span className="font-bold text-amber-200">
                  {toPersianDigits(selectedMovIds.size)} گردش انتخاب شده:
                </span>
                <div className="flex flex-wrap gap-2">
                  <ErpButton
                    variant="primary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleBulkMovementsAction('post_gl')}
                  >
                    صدور سند دسته‌جمعی
                  </ErpButton>
                  <ErpButton
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleBulkMovementsAction('reverse_gl')}
                  >
                    برگشت سند حسابداری
                  </ErpButton>
                  <ErpButton
                    variant="danger"
                    size="sm"
                    disabled={busy}
                    icon={<RotateCcw className="w-3.5 h-3.5" />}
                    onClick={() => void handleBulkMovementsAction('reverse')}
                  >
                    برگشت کامل گردش‌ها
                  </ErpButton>
                  <ErpButton variant="secondary" size="sm" onClick={() => setSelectedMovIds(new Set())}>
                    لغو
                  </ErpButton>
                </div>
              </div>
            )}

            {bulkMovReport && (
              <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                <div className="flex justify-between font-bold text-slate-200">
                  <span>
                    نتیجه عملیات گروهی کاردکس: {toPersianDigits(bulkMovReport.succeeded)} موفق · {toPersianDigits(bulkMovReport.failed)} خطا
                  </span>
                  <button type="button" onClick={() => setBulkMovReport(null)} className="text-slate-400 hover:text-white cursor-pointer">
                    بستن
                  </button>
                </div>
                {bulkMovReport.results.filter((r) => !r.ok).map((r) => (
                  <div key={r.id} className="text-rose-400 text-[11px]">
                    {r.id}: {r.error}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Complete Kardex Table with Running Balances */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5 w-8 text-center">✓</th>
                    <th className="p-2.5">شماره / تاریخ</th>
                    <th className="p-2.5">نوع گردش</th>
                    <th className="p-2.5">کالا / انبار</th>
                    <th className="p-2.5">مانده قبل</th>
                    <th className="p-2.5">وارده</th>
                    <th className="p-2.5">صادره</th>
                    <th className="p-2.5">مانده بعد</th>
                    <th className="p-2.5">بهای واحد / کل (ریال)</th>
                    <th className="p-2.5">سند دفترکل / FIFO</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums">
                  {kardexRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="p-6 text-center text-slate-500">
                        گردش انباری با این فیلتر یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    [...kardexRows].reverse().map((m) => (
                      <tr key={m.id} className="hover:bg-slate-900/50">
                        <td className="p-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={selectedMovIds.has(m.id)}
                            onChange={(e) => {
                              const next = new Set(selectedMovIds);
                              if (e.target.checked) next.add(m.id);
                              else next.delete(m.id);
                              setSelectedMovIds(next);
                            }}
                          />
                        </td>
                        <td className="p-2.5">
                          <div className="font-mono text-sky-300 font-bold">{m.movementNo}</div>
                          <div className="text-[10px] text-slate-400">{toPersianDigits(m.effectiveDate)}</div>
                        </td>
                        <td className="p-2.5 font-bold text-slate-200">{INVENTORY_MOVEMENT_LABELS_FA[m.movementType]}</td>
                        <td className="p-2.5">
                          <div className="font-bold text-white">{m.itemName}</div>
                          <div className="text-[10px] text-slate-400">{m.warehouseName}</div>
                        </td>
                        <td className="p-2.5 font-mono text-slate-400">{toPersianDigits(m.beforeQty)}</td>
                        <td className="p-2.5 font-mono text-emerald-400">
                          {m.inQty > 0 ? `+${toPersianDigits(m.inQty)}` : '—'}
                        </td>
                        <td className="p-2.5 font-mono text-rose-400">
                          {m.outQty > 0 ? `-${toPersianDigits(m.outQty)}` : '—'}
                        </td>
                        <td className="p-2.5 font-mono font-black text-white">
                          {toPersianDigits(m.afterQty)} {m.unit}
                        </td>
                        <td className="p-2.5 font-mono">
                          <div className="text-amber-300 font-bold">{formatWithCommas(m.totalCostRial)}</div>
                          <div className="text-[10px] text-slate-400">واحد: {formatWithCommas(m.unitCostRial)}</div>
                        </td>
                        <td className="p-2.5 font-mono">
                          <div className="text-emerald-300">{m.journalVoucherNo || '—'}</div>
                          {m.fifoAllocations && m.fifoAllocations.length > 0 && (
                            <div className="text-[10px] text-sky-400">
                              FIFO: {toPersianDigits(m.fifoAllocations.length)} لایه
                            </div>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: FIFO LAYERS & CONTROLLED RECALCULATION (PHASE 5) */}
      {subTab === 'fifo_layers' && (
        <div className="space-y-4 text-xs">
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={fifoShowExhausted}
                onChange={(e) => setFifoShowExhausted(e.target.checked)}
              />
              <span>نمایش لایه‌های مصرف‌شده (مانده صفر)</span>
            </label>
            {canApprove && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={fifoRecalcItemId}
                  onChange={(e) => setFifoRecalcItemId(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-white"
                >
                  <option value="">-- انتخاب کالا از لایه‌ها --</option>
                  {Array.from(new Map<string, AccInventoryFifoLayer>(fifoLayers.map((l) => [l.itemId, l])).values()).map((l) => (
                    <option key={l.itemId} value={l.itemId}>
                      {l.itemName} ({l.warehouseId})
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={fifoRecalcReason}
                  onChange={(e) => setFifoRecalcReason(e.target.value)}
                  placeholder="علت بازمحاسبه کنترل‌شده لایه‌های FIFO..."
                  className="bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 text-white w-56"
                />
                <ErpButton variant="primary" size="sm" disabled={busy} onClick={() => void handleRecalculateFifo()}>
                  بازمحاسبه کنترل‌شده FIFO (با لاگ ممیزی)
                </ErpButton>
              </div>
            )}
          </div>

          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">تاریخ ورود لایه</th>
                    <th className="p-2.5">کالا / انبار</th>
                    <th className="p-2.5">مقدار اولیه</th>
                    <th className="p-2.5">مانده فعلی لایه</th>
                    <th className="p-2.5">بهای واحد لایه (ریال)</th>
                    <th className="p-2.5">ارزش باقی‌مانده (ریال)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums">
                  {fifoLayers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-6 text-center text-slate-500">
                        لایه FIFO فعالی در این دوره ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    fifoLayers.map((l) => (
                      <tr key={l.id} className="hover:bg-slate-900/50">
                        <td className="p-2.5 font-mono text-sky-300">{toPersianDigits(l.layerDate)}</td>
                        <td className="p-2.5">
                          <div className="font-bold text-white">{l.itemName}</div>
                          <div className="text-[10px] text-slate-400">{l.warehouseId}</div>
                        </td>
                        <td className="p-2.5 font-mono">{toPersianDigits(l.originalQty)}</td>
                        <td className={`p-2.5 font-mono font-bold ${l.remainingQty > 0 ? 'text-emerald-400' : 'text-slate-500'}`}>
                          {toPersianDigits(l.remainingQty)}
                        </td>
                        <td className="p-2.5 font-mono">{formatWithCommas(l.unitCostRial)}</td>
                        <td className="p-2.5 font-mono font-bold text-amber-300">
                          {formatWithCommas(Math.round(l.remainingQty * l.unitCostRial))}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: 5-WAY DAILY EXPANDABLE TREE + WASTE/SURPLUS ENTRY (PHASE 7) */}
      {subTab === 'waste' && (
        <div className="space-y-5">
          {/* Phase 7: Daily Expandable Tree Report */}
          <div id="daily-waste-surplus-tree-report" className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-black text-emerald-300 text-sm">
                  گزارش درختی روزانه مازاد پایان روز، برگشتی و ضایعات (تفکیک ۵گانه مقداری و ریالی بدون دوباره‌شماری)
                </div>
                <div className="text-[11px] text-slate-400">
                  هر روز شمسی در یک ردیف خلاصه؛ برای مشاهده ریز محصولات، انبار و سند دفترکل هر روز کلیک کنید.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <ErpButton variant="secondary" size="sm" icon={<Download className="w-3.5 h-3.5" />} onClick={handleExportDailyTreeCsv}>
                  خروجی CSV
                </ErpButton>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<Printer className="w-3.5 h-3.5" />}
                  onClick={() => printElement('daily-waste-surplus-tree-report', 'گزارش درختی روزانه مازاد، برگشتی و ضایعات')}
                >
                  چاپ
                </ErpButton>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <ShamsiDatePicker value={treeDateFrom} onChange={setTreeDateFrom} placeholder="از تاریخ" />
              <ShamsiDatePicker value={treeDateTo} onChange={setTreeDateTo} placeholder="تا تاریخ" />
              <select
                value={treeCategoryFilter}
                onChange={(e) => setTreeCategoryFilter(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
              >
                <option value="">همه دسته‌های ۵گانه</option>
                {Object.entries(WASTE_SURPLUS_CATEGORY_LABELS_FA).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-slate-300 px-2.5 py-2 rounded-xl bg-slate-900 border border-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={treeOnlyApproved}
                  onChange={(e) => setTreeOnlyApproved(e.target.checked)}
                />
                <span>فقط ردیف‌های تأییدشده مالی</span>
              </label>
            </div>

            <div className="overflow-x-auto border border-slate-800 rounded-xl">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">تاریخ شمسی</th>
                    <th className="p-2.5">مازاد پایان روز</th>
                    <th className="p-2.5">برگشت به تولید</th>
                    <th className="p-2.5">ضایعات کارگاهی</th>
                    <th className="p-2.5">ضایعات فروشگاهی</th>
                    <th className="p-2.5">کسری تولید</th>
                    <th className="p-2.5">جمع ریالی روز</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums">
                  {dailyTree.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-500">
                        رکوردی در این بازه برای گزارش درختی روزانه یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    dailyTree.map((day) => {
                      const isOpen = expandedDays.has(day.date);
                      return (
                        <React.Fragment key={day.date}>
                          <tr
                            onClick={() => toggleDayExpand(day.date)}
                            className="hover:bg-slate-900/70 cursor-pointer font-bold"
                          >
                            <td className="p-2.5 text-sky-300 flex items-center gap-1.5">
                              {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
                              <span>{toPersianDigits(day.date)}</span>
                              <span className="text-[10px] text-slate-400 font-normal">
                                ({toPersianDigits(day.entries.length)} ردیف)
                              </span>
                            </td>
                            <td className="p-2.5 text-emerald-300">
                              {toPersianDigits(day.eodSurplus.qty)} / {formatWithCommas(day.eodSurplus.valueRial)}
                            </td>
                            <td className="p-2.5 text-sky-300">
                              {toPersianDigits(day.returnToProduction.qty)} / {formatWithCommas(day.returnToProduction.valueRial)}
                            </td>
                            <td className="p-2.5 text-amber-300">
                              {toPersianDigits(day.workshopWaste.qty)} / {formatWithCommas(day.workshopWaste.valueRial)}
                            </td>
                            <td className="p-2.5 text-rose-300">
                              {toPersianDigits(day.customerReturnWaste.qty)} / {formatWithCommas(day.customerReturnWaste.valueRial)}
                            </td>
                            <td className="p-2.5 text-rose-400">
                              {toPersianDigits(day.productionShortage.qty)} / {formatWithCommas(day.productionShortage.valueRial)}
                            </td>
                            <td className="p-2.5 font-mono text-white">{formatWithCommas(day.totalValueRial)} ریال</td>
                          </tr>
                          {isOpen && (
                            <tr className="bg-slate-900/40">
                              <td colSpan={7} className="p-3">
                                <div className="space-y-1.5 pr-4 border-r-2 border-sky-500/40">
                                  {day.entries.map((it) => (
                                    <div
                                      key={it.id}
                                      className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-lg bg-slate-950/70 border border-slate-800/80 text-[11px]"
                                    >
                                      <div>
                                        <span className="font-bold text-white">{it.itemName}</span>{' '}
                                        <span className="text-sky-300">[{WASTE_SURPLUS_CATEGORY_LABELS_FA[it.category]}]</span>
                                        <span className="text-slate-400 mr-2">{it.departmentName || 'عمومی'} · {it.reason}</span>
                                      </div>
                                      <div className="flex items-center gap-3 font-mono">
                                        <span>{toPersianDigits(it.qty)} {it.unit}</span>
                                        <span className="text-amber-300">{formatWithCommas(it.totalValueRial)} ریال</span>
                                        <span className="text-emerald-300">{it.journalVoucherNo || 'بدون سند'}</span>
                                      </div>
                                    </div>
                                  ))}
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

          {/* Entry Form */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
            <div className="font-black text-white">ثبت تفکیکی مازاد، برگشتی، ضایعات و کسری تولید (۵ دسته مستقل)</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">دسته‌بندی ۵گانه</label>
                <select
                  value={wsCategory}
                  onChange={(e) => {
                    const cat = e.target.value as WasteSurplusCategory;
                    setWsCategory(cat);
                    if (cat === 'eod_surplus' || cat === 'return_to_production') setWsDisposition('restock_usable');
                    else if (cat === 'production_shortage') setWsDisposition('shortage_writeoff');
                    else setWsDisposition('dispose_waste');
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  {Object.entries(WASTE_SURPLUS_CATEGORY_LABELS_FA).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">تعیین تکلیف</label>
                <select
                  value={wsDisposition}
                  onChange={(e) => setWsDisposition(e.target.value as any)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="restock_usable">بازگشت قابل‌استفاده به انبار (بدون زیان)</option>
                  <option value="dispose_waste">حذف ضایعات (ثبت هزینه ضایعات)</option>
                  <option value="shortage_writeoff">ثبت کسری تولید (سند کسری)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">محصول</label>
                <select
                  value={wsItemId}
                  onChange={(e) => {
                    setWsItemId(e.target.value);
                    const p = (db.products || []).find((x) => x.id === e.target.value);
                    if (p) setWsUnitCost(String(p.cogsPrice || p.purchaseCost || 0));
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="">-- انتخاب محصول --</option>
                  {(db.products || []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">تاریخ</label>
                <ShamsiDatePicker value={wsDate} onChange={setWsDate} />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">مقدار</label>
                <input
                  type="number"
                  step="any"
                  value={wsQty}
                  onChange={(e) => setWsQty(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">بهای تمام‌شده واحد (ریال)</label>
                <input
                  type="number"
                  value={wsUnitCost}
                  onChange={(e) => setWsUnitCost(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">دپارتمان / بخش</label>
                <input
                  type="text"
                  value={wsDept}
                  onChange={(e) => setWsDept(e.target.value)}
                  placeholder="شیرینی‌تر، نانوایی..."
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">علت (الزامی)</label>
                <input
                  type="text"
                  value={wsReason}
                  onChange={(e) => setWsReason(e.target.value)}
                  placeholder="توضیح مستند..."
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <ErpButton variant="primary" size="sm" disabled={busy} onClick={handleCreateWaste}>
                ثبت در دفتر مازاد و ضایعات
              </ErpButton>
            </div>
          </div>

          <div className="bg-slate-950/60 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="p-2.5">شماره</th>
                    <th className="p-2.5">دسته ۵گانه</th>
                    <th className="p-2.5">محصول و دپارتمان</th>
                    <th className="p-2.5">مقدار</th>
                    <th className="p-2.5">ارزش بهای تمام‌شده</th>
                    <th className="p-2.5">سند دفترکل</th>
                    <th className="p-2.5">وضعیت / اقدام</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums">
                  {wasteEntries.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-500">
                        رکوردی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    wasteEntries.map((w) => (
                      <tr key={w.id} className="hover:bg-slate-900/50">
                        <td className="p-2.5 font-mono text-sky-300">{w.docNo}</td>
                        <td className="p-2.5 font-bold text-slate-200">{WASTE_SURPLUS_CATEGORY_LABELS_FA[w.category]}</td>
                        <td className="p-2.5">
                          <div className="font-bold text-white">{w.itemName}</div>
                          <div className="text-[10px] text-slate-400">{w.departmentName || 'عمومی'} — {w.reason}</div>
                        </td>
                        <td className="p-2.5 font-mono">{toPersianDigits(w.qty)} {w.unit}</td>
                        <td className="p-2.5 font-mono font-bold text-amber-300">{formatWithCommas(w.totalValueRial)} ریال</td>
                        <td className="p-2.5 font-mono text-emerald-300">{w.journalVoucherNo || '—'}</td>
                        <td className="p-2.5">
                          {w.status === 'approved' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                              <CheckCircle2 className="w-3.5 h-3.5" /> تایید و ثبت‌شده
                            </span>
                          ) : canApprove ? (
                            <ErpButton variant="primary" size="sm" disabled={busy} onClick={() => void handleApproveWaste(w.id)}>
                              تأیید و ثبت مالی
                            </ErpButton>
                          ) : (
                            <span className="text-amber-300">در انتظار تأیید</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: VALUATION (FIFO / WA), PRODUCTION GL MODE & COGS GL SETTINGS */}
      {subTab === 'settings' && invSettings && (
        <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-black text-white">
              تنظیمات روش ارزش‌گذاری انبار (میانگین موزون / FIFO)، نحوه صدور سند تولید و حساب‌های COGS
            </h4>
            <span className={invSettings.isApproved ? 'text-emerald-400 font-bold' : 'text-amber-300 font-bold'}>
              {invSettings.isApproved ? 'تأییدشده توسط حسابدار' : 'در انتظار تأیید'}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">روش ارزش‌گذاری انبار</label>
              <select
                value={invSettings.valuationMethod}
                onChange={(e) => setInvSettings({ ...invSettings, valuationMethod: e.target.value as any })}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              >
                <option value="weighted_average">میانگین موزون (Weighted Average — فعال)</option>
                <option value="fifo">FIFO — اولین صادره از اولین وارده (لایه‌ای)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-emerald-300 font-bold mb-1">
                حالت صدور سند حسابداری تولید (Production GL Mode)
              </label>
              <select
                value={invSettings.productionGlMode || 'per_order'}
                onChange={(e) =>
                  setInvSettings({ ...invSettings, productionGlMode: e.target.value as ProductionGlPostingMode })
                }
                className="w-full bg-slate-900 border border-emerald-500/40 rounded-xl px-3 py-2 text-white"
              >
                {(Object.keys(PRODUCTION_GL_MODE_LABELS_FA) as ProductionGlPostingMode[]).map((m) => (
                  <option key={m} value={m}>
                    {PRODUCTION_GL_MODE_LABELS_FA[m]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-sky-300 font-bold mb-1">
                انبار پیش‌فرض فروش صندوق سریع (POS) — الزامی
              </label>
              <select
                value={invSettings.posWarehouseId || ''}
                onChange={(e) => setInvSettings({ ...invSettings, posWarehouseId: e.target.value || null })}
                className="w-full bg-slate-900 border border-sky-500/50 rounded-xl px-3 py-2 text-white"
              >
                <option value="">-- انتخاب انبار صریح برای صندوق فروش --</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
            {[
              { key: 'cogsAccountId', label: 'حساب بهای تمام‌شده کالای فروش‌رفته (COGS)' },
              { key: 'inventoryFinishedAccountId', label: 'حساب موجودی کالای ساخته/آماده فروش' },
              { key: 'inventoryRawAccountId', label: 'حساب موجودی مواد اولیه' },
              { key: 'wipAccountId', label: 'حساب کالای در جریان ساخت (WIP)' },
              { key: 'wasteLossAccountId', label: 'حساب هزینه ضایعات' },
              { key: 'shrinkageAccountId', label: 'حساب کسری انبارگردانی' },
              { key: 'overageAccountId', label: 'حساب اضافی انبارگردانی' },
              { key: 'purchaseVatAccountId', label: 'حساب مالیات ارزش افزوده خرید قابل‌کسر' },
              { key: 'grniAccountId', label: 'حساب کالای رسیدشده بدون فاکتور (GRNI)' },
              { key: 'directLaborAppliedAccountId', label: 'حساب جذب دستمزد مستقیم تولید' },
              { key: 'overheadAppliedAccountId', label: 'حساب جذب سربار تولید' },
            ].map((field) => (
              <div key={field.key}>
                <label className="block text-[11px] text-slate-400 mb-1">{field.label}</label>
                <select
                  value={(invSettings as any)[field.key] || ''}
                  onChange={(e) => setInvSettings({ ...invSettings, [field.key]: e.target.value || null })}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
                >
                  <option value="">پیش‌فرض کدینگ استاندارد</option>
                  {postableAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} — {a.title}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-slate-800/80">
            <label className="flex items-start gap-2 text-slate-300 cursor-pointer bg-slate-900/60 border border-slate-800 rounded-xl p-3">
              <input
                type="checkbox"
                checked={Boolean(invSettings.allowNegativeStock)}
                onChange={(e) => setInvSettings({ ...invSettings, allowNegativeStock: e.target.checked })}
                className="mt-0.5"
              />
              <span>
                <strong className="text-amber-300 block">اجازه خروج با موجودی منفی (فقط با نقش مجاز)</strong>
                <span className="text-[11px] text-slate-400">
                  در روش FIFO پیش‌فرض مسدود است تا صف لایه‌های بهای تمام‌شده مخدوش نشود.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-slate-300 cursor-pointer bg-slate-900/60 border border-slate-800 rounded-xl p-3">
              <input
                type="checkbox"
                checked={invSettings.autoPostCogsOnPos !== false}
                onChange={(e) => setInvSettings({ ...invSettings, autoPostCogsOnPos: e.target.checked })}
                className="mt-0.5"
              />
              <span>
                <strong className="text-emerald-300 block">صدور خودکار سند COGS هم‌زمان با فاکتور POS</strong>
                <span className="text-[11px] text-slate-400">
                  بهای تمام‌شده (میانگین موزون یا FIFO) هم‌زمان با خروج انبار ثبت می‌شود.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-slate-300 cursor-pointer bg-slate-900/60 border border-slate-800 rounded-xl p-3">
              <input
                type="checkbox"
                checked={Boolean(invSettings.autoUpdateCatalogPriceOnPurchase)}
                onChange={(e) =>
                  setInvSettings({ ...invSettings, autoUpdateCatalogPriceOnPurchase: e.target.checked })
                }
                className="mt-0.5"
              />
              <span>
                <strong className="text-sky-300 block">بروزرسانی پیش‌فرض قیمت کالا پس از فاکتور خرید</strong>
                <span className="text-[11px] text-slate-400">
                  قابل کنترل روی هر فاکتور خرید به‌صورت اختیاری با ثبت تاریخچه قیمت.
                </span>
              </span>
            </label>
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-slate-800">
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={invSettings.isApproved}
                onChange={(e) => setInvSettings({ ...invSettings, isApproved: e.target.checked })}
              />
              <span>تأیید رسمی روش ارزش‌گذاری و حساب‌های انبار/COGS برای این دوره</span>
            </label>
            {canApprove && (
              <ErpButton variant="primary" size="sm" disabled={busy} icon={<Save className="w-4 h-4" />} onClick={handleSaveSettings}>
                ذخیره تنظیمات انبار و COGS
              </ErpButton>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
