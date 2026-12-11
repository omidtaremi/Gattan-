/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Real Production Orders & Execution Workspace (Phase 4).
 * Strictly separated from Daily Production Planning:
 * - Daily Planning holds planned/suggested quantities only (zero stock/GL impact)
 * - This module manages real Production Orders, immutable BOM snapshots, explicit material
 *   consumption & returns, completion (good output, byproduct, normal/abnormal waste, labor/overhead),
 *   Previous-Day Sales-Based Draft Suggestions, and Production GL Batches (per_order / daily / monthly).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Factory,
  Flame,
  Layers,
  PackagePlus,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Scale,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import {
  PRODUCTION_ORDER_STATUS_LABELS_FA,
  roundQtyPrecision,
  type ErpProductionGlBatchRecord,
  type ErpProductionOrderRecord,
  type InventoryGlReconciliationSummary,
  type ProductionBomLineSnapshot,
  type ProductionSuggestionLine,
} from '../../shared/erpSuite';
import {
  completeProductionOrderApi,
  createProductionOrderApi,
  fetchInventoryGlReconciliation,
  fetchProductionGlBatches,
  fetchProductionOrders,
  generateSalesBasedProductionDraftsApi,
  postProductionGlBatchApi,
  previewProductionGlBatchApi,
  recordProductionConsumptionApi,
  recordProductionReturnApi,
  updateProductionOrderStatusApi,
} from '../../services/erpSuiteService';
import { formatWithCommas, getTodayJalali, toPersianDigits } from '../../utils/persianUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
  canApprove: boolean;
}

type SubView = 'orders' | 'suggestions' | 'gl_batches';

export const ProductionExecutionPanel: React.FC<Props> = ({
  db,
  activeBranchId,
  activePeriodId,
  canApprove,
}) => {
  const feedback = useErpFeedback();
  const [subView, setSubView] = useState<SubView>('orders');
  const [orders, setOrders] = useState<ErpProductionOrderRecord[]>([]);
  const [batches, setBatches] = useState<ErpProductionGlBatchRecord[]>([]);
  const [recon, setRecon] = useState<InventoryGlReconciliationSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const warehouses = useMemo(
    () =>
      db.warehouses && db.warehouses.length > 0
        ? db.warehouses
        : [
            { id: 'main', name: 'انبار مرکزی مواد اولیه' },
            { id: 'finished', name: 'انبار محصول نهایی' },
          ],
    [db.warehouses]
  );

  // Create order form
  const [showCreate, setShowCreate] = useState(false);
  const [plannedDate, setPlannedDate] = useState(getTodayJalali());
  const [productId, setProductId] = useState('');
  const [plannedQty, setPlannedQty] = useState('10');
  const [sourceWarehouseId, setSourceWarehouseId] = useState(warehouses[0]?.id || 'main');
  const [destWarehouseId, setDestWarehouseId] = useState(warehouses[1]?.id || warehouses[0]?.id || 'main');
  const [departmentId, setDepartmentId] = useState('');
  const [assigneeName, setAssigneeName] = useState('');
  const [notes, setNotes] = useState('');

  // Return unused material modal (iFrame-safe, no window.prompt)
  const [returnModal, setReturnModal] = useState<{
    order: ErpProductionOrderRecord;
    compId: string;
    compName: string;
    unit: string;
    qty: string;
  } | null>(null);

  // Material consumption modal
  const [consumeOrder, setConsumeOrder] = useState<ErpProductionOrderRecord | null>(null);
  const [consumeDate, setConsumeDate] = useState(getTodayJalali());
  const [consumeQtyMap, setConsumeQtyMap] = useState<Record<string, string>>({});
  const [consumeReasonMap, setConsumeReasonMap] = useState<Record<string, string>>({});

  // Complete order modal
  const [completeOrder, setCompleteOrder] = useState<ErpProductionOrderRecord | null>(null);
  const [completeDate, setCompleteDate] = useState(getTodayJalali());
  const [goodQty, setGoodQty] = useState('');
  const [byproductQty, setByproductQty] = useState('0');
  const [byproductVal, setByproductVal] = useState('0');
  const [normalWasteQty, setNormalWasteQty] = useState('0');
  const [abnormalWasteQty, setAbnormalWasteQty] = useState('0');
  const [usableSurplusQty, setUsableSurplusQty] = useState('0');
  const [directLaborRial, setDirectLaborRial] = useState('0');
  const [overheadRial, setOverheadRial] = useState('0');
  const [varianceNote, setVarianceNote] = useState('');

  // Sales-based suggestions state
  const [sugTargetDate, setSugTargetDate] = useState(getTodayJalali());
  const [sugSalesDate, setSugSalesDate] = useState(getTodayJalali());
  const [sugFactor, setSugFactor] = useState('1');
  const [sugLines, setSugLines] = useState<ProductionSuggestionLine[]>([]);

  // GL Batch state
  const [batchMode, setBatchMode] = useState<'daily_batch' | 'monthly_batch'>('daily_batch');
  const [batchFrom, setBatchFrom] = useState(getTodayJalali());
  const [batchTo, setBatchTo] = useState(getTodayJalali());
  const [batchPreview, setBatchPreview] = useState<any>(null);

  const productOptions = useMemo(
    () =>
      (db.products || []).map((p) => ({
        value: p.id,
        label: `${p.code ? `[${p.code}] ` : ''}${p.name} (${p.unit || 'عدد'})`,
      })),
    [db.products]
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ordRes, batRes, recRes] = await Promise.all([
        fetchProductionOrders(activePeriodId, undefined, activeBranchId),
        fetchProductionGlBatches(activePeriodId, activeBranchId),
        fetchInventoryGlReconciliation(activePeriodId, undefined, activeBranchId).catch(() => null),
      ]);
      setOrders(ordRes.orders || []);
      setBatches(batRes.batches || []);
      if (recRes?.reconciliation) setRecon(recRes.reconciliation);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری سفارش‌های تولید واقعی');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Build immutable BOM snapshot from productFormulas (including nested WIP expansion)
  const buildBomSnapshotForProduct = useCallback(
    (prodId: string, qty: number): ProductionBomLineSnapshot[] => {
      const formula = (db.productFormulas || []).find(
        (f) => f.productId === prodId && (!f.periodId || f.periodId === activePeriodId)
      );
      if (!formula || !Array.isArray(formula.ingredients)) return [];
      const itemsMap = new Map<string, any>((db.items || []).map((i) => [i.id, i]));
      const prodsMap = new Map<string, any>((db.products || []).map((p) => [p.id, p]));
      const out: ProductionBomLineSnapshot[] = [];

      for (const ing of formula.ingredients as any[]) {
        const compId = ing.itemId || ing.subProductId || ing.componentId;
        if (!compId) continue;
        const isSubProd = Boolean(ing.subProductId || ing.type === 'product' || ing.type === 'wip');
        const perUnit = Number(ing.quantity || ing.amount || 0) / Math.max(1, Number((formula as any).batchSize || 1));
        if (!(perUnit > 0)) continue;
        if (isSubProd) {
          const sp = prodsMap.get(compId);
          const cost = sp?.cogsPrice || sp?.purchaseCost || 0;
          out.push({
            lineId: `bom-${compId}-${out.length}`,
            componentKind: 'wip',
            componentId: compId,
            componentCode: sp?.code || '',
            componentName: sp?.name || ing.name || compId,
            plannedQtyPerUnit: roundQtyPrecision(perUnit, 4),
            totalPlannedQty: roundQtyPrecision(perUnit * qty, 4),
            unit: ing.unit || sp?.unit || 'کیلوگرم',
            estimatedUnitCostRial: Math.round(cost),
            estimatedTotalCostRial: Math.round(cost * perUnit * qty),
          });
        } else {
          const it = itemsMap.get(compId);
          const cost = it?.unitPrice || 0;
          out.push({
            lineId: `bom-${compId}-${out.length}`,
            componentKind: 'item',
            componentId: compId,
            componentCode: it?.code || '',
            componentName: it?.name || ing.name || compId,
            plannedQtyPerUnit: roundQtyPrecision(perUnit, 4),
            totalPlannedQty: roundQtyPrecision(perUnit * qty, 4),
            unit: ing.unit || it?.unit || 'کیلوگرم',
            estimatedUnitCostRial: Math.round(cost),
            estimatedTotalCostRial: Math.round(cost * perUnit * qty),
          });
        }
      }
      return out;
    },
    [db.productFormulas, db.items, db.products, activePeriodId]
  );

  const handleCreateOrder = async () => {
    const prod = (db.products || []).find((p) => p.id === productId);
    if (!prod) {
      feedback.error('لطفاً محصول یا نیمه‌ساخته را انتخاب کنید.');
      return;
    }
    const qty = Number(plannedQty || 0);
    if (!(qty > 0)) {
      feedback.error('مقدار تولید باید بزرگ‌تر از صفر باشد.');
      return;
    }
    const srcWh = warehouses.find((w) => w.id === sourceWarehouseId);
    const dstWh = warehouses.find((w) => w.id === destWarehouseId);
    const dept = (db.departments || []).find((d) => d.id === departmentId);

    setBusy(true);
    try {
      const res = await createProductionOrderApi(
        activePeriodId,
        {
          orderType: 'manual',
          plannedDate,
          productKind: (prod as any).isWip ? 'wip' : 'product',
          productId: prod.id,
          productCode: prod.code || '',
          productName: prod.name,
          plannedQty: qty,
          unit: prod.unit || 'عدد',
          sourceWarehouseId,
          sourceWarehouseName: srcWh?.name || sourceWarehouseId,
          destWarehouseId,
          destWarehouseName: dstWh?.name || destWarehouseId,
          departmentId: dept?.id || null,
          departmentName: dept?.name || null,
          assigneeName: assigneeName.trim() || null,
          formulaVersionLabel: `BOM-${activePeriodId}`,
          bomSnapshot: buildBomSnapshotForProduct(prod.id, qty),
          notes: notes.trim(),
        },
        activeBranchId
      );
      feedback.success(`سفارش تولید ${res.order.orderNo} در وضعیت پیش‌نویس ایجاد شد (بدون تغییر موجودی انبار).`);
      setShowCreate(false);
      setNotes('');
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ایجاد سفارش تولید');
    } finally {
      setBusy(false);
    }
  };

  const handleStatusChange = async (order: ErpProductionOrderRecord, nextStatus: ErpProductionOrderRecord['status']) => {
    setBusy(true);
    try {
      await updateProductionOrderStatusApi(activePeriodId, order.id, nextStatus, undefined, activeBranchId);
      feedback.success(
        `وضعیت سفارش ${order.orderNo} به «${PRODUCTION_ORDER_STATUS_LABELS_FA[nextStatus]}» تغییر یافت.`
      );
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تغییر وضعیت سفارش تولید');
    } finally {
      setBusy(false);
    }
  };

  const openConsumeModal = (order: ErpProductionOrderRecord) => {
    const qtyInit: Record<string, string> = {};
    for (const b of order.bomSnapshot) {
      qtyInit[b.componentId] = String(b.totalPlannedQty);
    }
    setConsumeQtyMap(qtyInit);
    setConsumeReasonMap({});
    setConsumeDate(getTodayJalali());
    setConsumeOrder(order);
  };

  const handleConfirmConsume = async () => {
    if (!consumeOrder) return;
    const lines = consumeOrder.bomSnapshot
      .map((b) => {
        const q = Number(consumeQtyMap[b.componentId] || 0);
        if (!(q > 0)) return null;
        return {
          componentKind: b.componentKind,
          componentId: b.componentId,
          componentCode: b.componentCode,
          componentName: b.componentName,
          warehouseId: consumeOrder.sourceWarehouseId,
          actualQty: q,
          unit: b.unit,
          plannedQty: b.totalPlannedQty,
          isAbnormalVariance: Math.abs(q - b.totalPlannedQty) > b.totalPlannedQty * 0.15,
          varianceReason: consumeReasonMap[b.componentId] || undefined,
        };
      })
      .filter(Boolean) as any[];

    if (lines.length === 0) {
      feedback.error('حداقل یک ماده اولیه با مقدار بیشتر از صفر ثبت کنید.');
      return;
    }
    setBusy(true);
    try {
      const res = await recordProductionConsumptionApi(
        activePeriodId,
        consumeOrder.id,
        { effectiveDate: consumeDate, lines },
        activeBranchId
      );
      feedback.success(
        `مصرف مواد برای سفارش ${res.order.orderNo} از انبار کسر شد (بهای مواد: ${formatWithCommas(res.order.actualMaterialCostRial)} ریال).`
      );
      setConsumeOrder(null);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت مصرف مواد');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickReturnMaterial = (order: ErpProductionOrderRecord, compId: string) => {
    const c = order.actualConsumptions.find((x) => x.componentId === compId);
    if (!c) return;
    setReturnModal({
      order,
      compId: c.componentId,
      compName: c.componentName,
      unit: c.unit,
      qty: '1',
    });
  };

  const handleConfirmReturnMaterial = async () => {
    if (!returnModal) return;
    const c = returnModal.order.actualConsumptions.find((x) => x.componentId === returnModal.compId);
    const retQty = Number(returnModal.qty || 0);
    if (!c || !(retQty > 0)) {
      feedback.error('لطفاً مقدار برگشتی معتبر (بزرگ‌تر از صفر) وارد کنید.');
      return;
    }
    setBusy(true);
    try {
      await recordProductionReturnApi(
        activePeriodId,
        returnModal.order.id,
        {
          effectiveDate: getTodayJalali(),
          componentKind: c.componentKind,
          componentId: c.componentId,
          componentCode: c.componentCode,
          componentName: c.componentName,
          returnQty: retQty,
          unit: c.unit,
          unitCostRial: c.unitCostRial,
          reason: 'برگشت مواد مصرف‌نشده از خط تولید',
        },
        activeBranchId
      );
      feedback.success('مواد مصرف‌نشده به انبار برگشت داده شد.');
      setReturnModal(null);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در برگشت مواد');
    } finally {
      setBusy(false);
    }
  };

  const openCompleteModal = (order: ErpProductionOrderRecord) => {
    setCompleteDate(getTodayJalali());
    setGoodQty(String(order.plannedQty));
    setByproductQty('0');
    setByproductVal('0');
    setNormalWasteQty('0');
    setAbnormalWasteQty('0');
    setUsableSurplusQty('0');
    setDirectLaborRial('0');
    setOverheadRial('0');
    setVarianceNote('');
    setCompleteOrder(order);
  };

  const handleConfirmComplete = async () => {
    if (!completeOrder) return;
    setBusy(true);
    try {
      const res = await completeProductionOrderApi(
        activePeriodId,
        completeOrder.id,
        {
          actualDate: completeDate,
          goodQty: Number(goodQty || 0),
          byproductQty: Number(byproductQty || 0),
          byproductValueRial: Number(byproductVal || 0),
          normalWasteQty: Number(normalWasteQty || 0),
          abnormalWasteQty: Number(abnormalWasteQty || 0),
          usableSurplusQty: Number(usableSurplusQty || 0),
          directLaborRial: Number(directLaborRial || 0),
          productionOverheadRial: Number(overheadRial || 0),
          varianceNote: varianceNote.trim() || undefined,
        },
        activeBranchId
      );
      feedback.success(
        `سفارش تولید ${res.order.orderNo} تکمیل شد و محصول سالم وارد انبار مقصد گردید (بهای واحد: ${formatWithCommas(res.order.unitProductionCostRial)} ریال).`
      );
      setCompleteOrder(null);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تکمیل سفارش تولید');
    } finally {
      setBusy(false);
    }
  };

  const handleRunSuggestions = async (createDraftOrders: boolean) => {
    const srcWh = warehouses.find((w) => w.id === sourceWarehouseId);
    const dstWh = warehouses.find((w) => w.id === destWarehouseId);
    setBusy(true);
    try {
      const res = await generateSalesBasedProductionDraftsApi(
        activePeriodId,
        {
          targetDate: sugTargetDate,
          sourceSalesDate: sugSalesDate,
          sourceWarehouseId,
          sourceWarehouseName: srcWh?.name || sourceWarehouseId,
          destWarehouseId,
          destWarehouseName: dstWh?.name || destWarehouseId,
          seasonWeekdayFactor: Number(sugFactor || 1),
          createDraftOrders,
          productCatalog: (db.products || []).map((p) => ({
            productId: p.id,
            productCode: p.code || '',
            productName: p.name,
            unit: p.unit || 'عدد',
            bomSnapshot: buildBomSnapshotForProduct(p.id, 1),
          })),
        },
        activeBranchId
      );
      setSugLines(res.lines || []);
      if (createDraftOrders) {
        feedback.success(
          res.alreadyExisted
            ? 'پیشنهاد تولید این تاریخ قبلاً ایجاد شده بود (جلوگیری از تکرار).'
            : `${toPersianDigits(res.createdOrders.length)} پیش‌نویس سفارش تولید از فروش قطعی روز قبل ایجاد شد (بدون اثر روی موجودی/حسابداری).`
        );
        await loadAll();
      } else {
        feedback.success(`پیش‌نمایش پیشنهاد تولید برای ${toPersianDigits(res.lines.length)} محصول محاسبه شد.`);
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در محاسبه پیشنهاد تولید');
    } finally {
      setBusy(false);
    }
  };

  const handlePreviewBatch = async () => {
    setBusy(true);
    try {
      const res = await previewProductionGlBatchApi(
        activePeriodId,
        { postingMode: batchMode, dateFrom: batchFrom, dateTo: batchTo },
        activeBranchId
      );
      setBatchPreview(res.preview);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در پیش‌نمایش سند تجمیعی تولید');
    } finally {
      setBusy(false);
    }
  };

  const handlePostBatch = async () => {
    setBusy(true);
    try {
      const res = await postProductionGlBatchApi(
        activePeriodId,
        { postingMode: batchMode, dateFrom: batchFrom, dateTo: batchTo, voucherDate: batchTo },
        activeBranchId
      );
      feedback.success(
        `سند تجمیعی تولید ${res.batch.batchNo} با سند حسابداری #${toPersianDigits(res.batch.journalVoucherNo)} ثبت شد.`
      );
      setBatchPreview(null);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت سند تجمیعی تولید');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header & Sub-Navigation */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
            <Factory className="w-4 h-4 text-indigo-600" />
            ثبت تولید واقعی، سفارش‌های تولید و بهای تمام‌شده (جدا از برنامه‌ریزی روزانه)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            تأیید سفارش تولید موجودی را کسر نمی‌کند؛ خروج مواد و ورود محصول فقط با ثبت عملیات واقعی و اسنپ‌شات فرمول انجام می‌شود.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'orders', label: 'سفارش‌ها و اجرای تولید', icon: Factory },
              { id: 'suggestions', label: 'پیشنهاد تولید از فروش روز قبل', icon: Sparkles },
              { id: 'gl_batches', label: 'سند تجمیعی تولید و تطبیق GL', icon: Scale },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubView(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition ${
                  subView === tab.id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
          <ErpButton variant="secondary" size="sm" onClick={() => void loadAll()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </ErpButton>
        </div>
      </div>

      {/* SUBVIEW 1: ORDERS & EXECUTION */}
      {subView === 'orders' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <ErpButton variant="primary" size="sm" onClick={() => setShowCreate((v) => !v)}>
              <Plus className="w-4 h-4" />
              ایجاد سفارش تولید دستی جدید
            </ErpButton>
          </div>

          {showCreate && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-indigo-200 dark:border-indigo-900/60 p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block font-bold mb-1">تاریخ برنامه‌ریزی تولید</label>
                  <ShamsiDatePicker value={plannedDate} onChange={setPlannedDate} />
                </div>
                <div>
                  <label className="block font-bold mb-1">محصول یا نیمه‌ساخته (WIP)</label>
                  <SearchableSelect
                    options={productOptions}
                    value={productId}
                    onChange={(v) => setProductId(String(v || ''))}
                    placeholder="انتخاب محصول..."
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">مقدار تولید هدف</label>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    value={plannedQty}
                    onChange={(e) => setPlannedQty(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">دپارتمان / واحد تولید</label>
                  <select
                    value={departmentId}
                    onChange={(e) => setDepartmentId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">— انتخاب دپارتمان —</option>
                    {(db.departments || []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold mb-1">انبار مواد اولیه (مبدا)</label>
                  <select
                    value={sourceWarehouseId}
                    onChange={(e) => setSourceWarehouseId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold mb-1">انبار محصول نهایی (مقصد)</label>
                  <select
                    value={destWarehouseId}
                    onChange={(e) => setDestWarehouseId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold mb-1">مسئول تولید</label>
                  <input
                    type="text"
                    value={assigneeName}
                    onChange={(e) => setAssigneeName(e.target.value)}
                    placeholder="نام سرپرست / قناد..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block font-bold mb-1">توضیحات</label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <ErpButton variant="secondary" size="sm" onClick={() => setShowCreate(false)}>
                  انصراف
                </ErpButton>
                <ErpButton variant="primary" size="sm" disabled={busy} onClick={() => void handleCreateOrder()}>
                  ایجاد سفارش تولید (پیش‌نویس)
                </ErpButton>
              </div>
            </div>
          )}

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-2">شماره سفارش</th>
                  <th className="py-2.5 px-2">تاریخ</th>
                  <th className="py-2.5 px-2">محصول</th>
                  <th className="py-2.5 px-2">برنامه / تولید سالم</th>
                  <th className="py-2.5 px-2">بهای مواد مصرفی</th>
                  <th className="py-2.5 px-2">بهای کل / واحد</th>
                  <th className="py-2.5 px-2">وضعیت</th>
                  <th className="py-2.5 px-2">سند GL</th>
                  <th className="py-2.5 px-2 text-center">عملیات اجرایی</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {orders.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-slate-400">
                      هنوز سفارش تولید واقعی در این دوره ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  orders.map((o) => (
                    <tr key={o.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-2 font-mono font-bold">
                        {o.orderNo}
                        <div className="text-[10px] text-slate-400">
                          {o.orderType === 'sales_suggestion' ? 'پیشنهاد فروش' : 'دستی'}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap">{toPersianDigits(o.actualDate || o.plannedDate)}</td>
                      <td className="py-2.5 px-2 font-bold">
                        {o.productName}
                        <div className="text-[10px] text-slate-400">
                          {o.sourceWarehouseName} ← {o.destWarehouseName}
                        </div>
                      </td>
                      <td className="py-2.5 px-2">
                        {toPersianDigits(o.plannedQty)} /{' '}
                        <strong className="text-emerald-700 dark:text-emerald-400">
                          {toPersianDigits(o.output?.goodQty || 0)}
                        </strong>{' '}
                        {o.unit}
                      </td>
                      <td className="py-2.5 px-2 font-mono">{formatWithCommas(o.actualMaterialCostRial)}</td>
                      <td className="py-2.5 px-2 font-mono">
                        <div>{formatWithCommas(o.totalProductionCostRial)}</div>
                        {o.unitProductionCostRial > 0 && (
                          <div className="text-[10px] text-slate-400">
                            واحد: {formatWithCommas(o.unitProductionCostRial)}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2">
                        <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                          {PRODUCTION_ORDER_STATUS_LABELS_FA[o.status]}
                        </span>
                      </td>
                      <td className="py-2.5 px-2 font-mono text-[11px]">
                        {o.completionVoucherNo ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                            #{toPersianDigits(o.completionVoucherNo)}
                          </span>
                        ) : o.glPostingStatus === 'pending' && o.status === 'completed' ? (
                          <span className="text-amber-600">در انتظار سند تجمیعی</span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex flex-wrap items-center justify-center gap-1">
                          {o.status === 'draft' && (
                            <button
                              type="button"
                              onClick={() => void handleStatusChange(o, 'approved')}
                              className="px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700 text-[11px] font-bold flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              تأیید سفارش
                            </button>
                          )}
                          {['approved', 'ready', 'in_progress'].includes(o.status) && (
                            <>
                              <button
                                type="button"
                                onClick={() => openConsumeModal(o)}
                                className="px-2 py-1 rounded-lg bg-amber-50 text-amber-700 text-[11px] font-bold flex items-center gap-1"
                              >
                                <Flame className="w-3.5 h-3.5" />
                                خروج مواد
                              </button>
                              {o.actualConsumptions.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleQuickReturnMaterial(o, o.actualConsumptions[0].componentId)
                                  }
                                  className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-bold flex items-center gap-1"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  برگشت مواد
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openCompleteModal(o)}
                                className="px-2 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold flex items-center gap-1"
                              >
                                <PackagePlus className="w-3.5 h-3.5" />
                                تکمیل و رسید محصول
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUBVIEW 2: SALES-BASED SUGGESTIONS */}
      {subView === 'suggestions' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div>
              <label className="block font-bold mb-1">تاریخ فروش مبنا (روز قبل)</label>
              <ShamsiDatePicker value={sugSalesDate} onChange={setSugSalesDate} />
            </div>
            <div>
              <label className="block font-bold mb-1">تاریخ تولید هدف</label>
              <ShamsiDatePicker value={sugTargetDate} onChange={setSugTargetDate} />
            </div>
            <div>
              <label className="block font-bold mb-1">ضریب روز هفته / فصل</label>
              <input
                type="number"
                step="0.05"
                min="0.1"
                value={sugFactor}
                onChange={(e) => setSugFactor(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <ErpButton variant="secondary" disabled={busy} onClick={() => void handleRunSuggestions(false)}>
              <Play className="w-3.5 h-3.5" />
              محاسبه پیش‌نمایش
            </ErpButton>
            <ErpButton variant="primary" disabled={busy} onClick={() => void handleRunSuggestions(true)}>
              <Sparkles className="w-3.5 h-3.5" />
              تولید پیش‌نویس سفارش‌ها
            </ErpButton>
          </div>
          <p className="text-[11px] text-slate-500">
            منبع محاسبه صرفاً فاکتورهای فروش قطعی POS منهای مرجوعی/ابطالی است و موجودی فعلی انبار محصول و سفارش‌های تولید باز از آن کسر می‌شود. خروجی فقط پیش‌نویس قابل ویرایش است و هیچ اثری روی موجودی یا دفترکل ندارد.
          </p>
          {sugLines.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-right">
                <thead className="bg-slate-50 dark:bg-slate-800">
                  <tr>
                    <th className="p-2">محصول</th>
                    <th className="p-2">فروش خالص روز قبل</th>
                    <th className="p-2">موجودی فعلی</th>
                    <th className="p-2">تولید باز</th>
                    <th className="p-2">پیشنهاد تولید</th>
                    <th className="p-2">توضیح فرمول</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {sugLines.map((s) => (
                    <tr key={s.productId}>
                      <td className="p-2 font-bold">{s.productName}</td>
                      <td className="p-2">{toPersianDigits(s.previousDayNetSoldQty)}</td>
                      <td className="p-2">{toPersianDigits(s.currentFinishedStockQty)}</td>
                      <td className="p-2">{toPersianDigits(s.openProductionOrdersQty)}</td>
                      <td className="p-2 font-black text-indigo-700 dark:text-indigo-400">
                        {toPersianDigits(s.suggestedQty)} {s.unit}
                      </td>
                      <td className="p-2 text-[11px] text-slate-500">{s.explanation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUBVIEW 3: PRODUCTION GL BATCHES & RECONCILIATION */}
      {subView === 'gl_batches' && (
        <div className="space-y-4 text-xs">
          {recon && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <div className="text-slate-500">ارزش دفتر انبار (مواد + محصول)</div>
                <div className="text-sm font-black font-mono mt-1">
                  {formatWithCommas(recon.inventoryLedgerTotalValueRial)} ریال
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                <div className="text-slate-500">مانده دفترکل (مواد + WIP + محصول)</div>
                <div className="text-sm font-black font-mono mt-1">
                  {formatWithCommas(recon.glTotalInventoryBalanceRial)} ریال
                </div>
              </div>
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/10">
                <div className="text-amber-700 dark:text-amber-300">اختلاف زمانی (تولید در انتظار سند تجمیعی)</div>
                <div className="text-sm font-black font-mono mt-1">
                  {toPersianDigits(recon.pendingProductionGlCount)} سفارش ({formatWithCommas(recon.pendingProductionGlValueRial)} ریال)
                </div>
              </div>
              <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-500/10">
                <div className="text-indigo-700 dark:text-indigo-300">اختلاف خالص پس از لحاظ زمان‌بندی</div>
                <div className="text-sm font-black font-mono mt-1">
                  {formatWithCommas(recon.timingAdjustedDifferenceRial)} ریال
                </div>
              </div>
            </div>
          )}

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <h4 className="font-black text-slate-900 dark:text-white flex items-center gap-2">
              <Layers className="w-4 h-4 text-indigo-600" />
              پیش‌نمایش و ثبت سند تجمیعی تولید (روزانه / ماهانه)
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
              <div>
                <label className="block font-bold mb-1">حالت تجمیع</label>
                <select
                  value={batchMode}
                  onChange={(e) =>
                    setBatchMode(e.target.value === 'monthly_batch' ? 'monthly_batch' : 'daily_batch')
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="daily_batch">سند تجمیعی روزانه</option>
                  <option value="monthly_batch">سند تجمیعی ماهانه</option>
                </select>
              </div>
              <div>
                <label className="block font-bold mb-1">از تاریخ</label>
                <ShamsiDatePicker value={batchFrom} onChange={setBatchFrom} />
              </div>
              <div>
                <label className="block font-bold mb-1">تا تاریخ</label>
                <ShamsiDatePicker value={batchTo} onChange={setBatchTo} />
              </div>
              <ErpButton variant="secondary" disabled={busy} onClick={() => void handlePreviewBatch()}>
                پیش‌نمایش تجمیع
              </ErpButton>
              {canApprove && (
                <ErpButton
                  variant="primary"
                  disabled={busy || !batchPreview || batchPreview.errors?.length > 0}
                  onClick={() => void handlePostBatch()}
                >
                  ثبت قطعی سند تجمیعی
                </ErpButton>
              )}
            </div>

            {batchPreview && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2">
                {batchPreview.errors?.length > 0 ? (
                  <div className="text-rose-600 font-bold">{batchPreview.errors.join(' | ')}</div>
                ) : (
                  <div className="flex flex-wrap gap-4">
                    <span>تعداد سفارش مشمول: <strong>{toPersianDigits(batchPreview.orderCount)}</strong></span>
                    <span>جمع مواد: <strong className="font-mono">{formatWithCommas(batchPreview.totalMaterialCostRial)}</strong></span>
                    <span>دستمزد مستقیم: <strong className="font-mono">{formatWithCommas(batchPreview.totalLaborCostRial)}</strong></span>
                    <span>سربار تولید: <strong className="font-mono">{formatWithCommas(batchPreview.totalOverheadCostRial)}</strong></span>
                    <span>جمع بدهکار/بستانکار: <strong className="font-mono text-emerald-700">{formatWithCommas(batchPreview.totalDebit)} ریال (تراز)</strong></span>
                  </div>
                )}
              </div>
            )}

            {batches.length > 0 && (
              <div className="overflow-x-auto pt-2">
                <table className="w-full text-right">
                  <thead className="bg-slate-50 dark:bg-slate-800">
                    <tr>
                      <th className="p-2">شماره دسته</th>
                      <th className="p-2">بازه</th>
                      <th className="p-2">تعداد سفارش</th>
                      <th className="p-2">جمع بهای تولید (ریال)</th>
                      <th className="p-2">سند حسابداری</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {batches.map((b) => (
                      <tr key={b.id}>
                        <td className="p-2 font-mono font-bold">{b.batchNo}</td>
                        <td className="p-2">
                          {toPersianDigits(b.dateFrom)} تا {toPersianDigits(b.dateTo)}
                        </td>
                        <td className="p-2">{toPersianDigits(b.orderCount)}</td>
                        <td className="p-2 font-mono">{formatWithCommas(b.totalFinishedCostRial)}</td>
                        <td className="p-2 font-mono font-bold text-emerald-700">
                          #{toPersianDigits(b.journalVoucherNo)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Material Consumption Modal */}
      {consumeOrder && (
        <UnifiedModal
          isOpen={Boolean(consumeOrder)}
          onClose={() => setConsumeOrder(null)}
          title={`ثبت مصرف واقعی مواد اولیه — سفارش ${consumeOrder.orderNo} (${consumeOrder.productName})`}
        >
          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-bold mb-1">تاریخ خروج مواد از انبار</label>
              <ShamsiDatePicker value={consumeDate} onChange={setConsumeDate} />
            </div>
            {consumeOrder.bomSnapshot.length === 0 ? (
              <div className="p-3 rounded-xl bg-amber-50 text-amber-800">
                برای این محصول فرمولاسیون (BOM) تعریف نشده است؛ لطفاً ابتدا در بخش COGS فرمول محصول را ثبت کنید.
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
                <table className="w-full text-right">
                  <thead className="bg-slate-50 dark:bg-slate-800">
                    <tr>
                      <th className="p-2">ماده اولیه</th>
                      <th className="p-2">مصرف استاندارد</th>
                      <th className="p-2">مصرف واقعی</th>
                      <th className="p-2">توضیح انحراف (در صورت وجود)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {consumeOrder.bomSnapshot.map((b) => (
                      <tr key={b.lineId}>
                        <td className="p-2 font-bold">{b.componentName}</td>
                        <td className="p-2">
                          {toPersianDigits(b.totalPlannedQty)} {b.unit}
                        </td>
                        <td className="p-2">
                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={consumeQtyMap[b.componentId] || '0'}
                            onChange={(e) =>
                              setConsumeQtyMap((prev) => ({ ...prev, [b.componentId]: e.target.value }))
                            }
                            className="w-24 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                          />
                        </td>
                        <td className="p-2">
                          <input
                            type="text"
                            value={consumeReasonMap[b.componentId] || ''}
                            onChange={(e) =>
                              setConsumeReasonMap((prev) => ({ ...prev, [b.componentId]: e.target.value }))
                            }
                            placeholder="علت انحراف..."
                            className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" onClick={() => setConsumeOrder(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" disabled={busy} onClick={() => void handleConfirmConsume()}>
                ثبت خروج مواد از انبار
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* Completion Modal */}
      {completeOrder && (
        <UnifiedModal
          isOpen={Boolean(completeOrder)}
          onClose={() => setCompleteOrder(null)}
          title={`تکمیل تولید و رسید محصول — سفارش ${completeOrder.orderNo}`}
        >
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold mb-1">تاریخ تکمیل و ورود به انبار</label>
                <ShamsiDatePicker value={completeDate} onChange={setCompleteDate} />
              </div>
              <div>
                <label className="block font-bold mb-1">مقدار محصول سالم ({completeOrder.unit})</label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  value={goodQty}
                  onChange={(e) => setGoodQty(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-emerald-300 bg-white dark:bg-slate-950 font-bold"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">ضایعات عادی (جذب در بها)</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={normalWasteQty}
                  onChange={(e) => setNormalWasteQty(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">ضایعات غیرعادی (تفکیک به هزینه ضایعات)</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={abnormalWasteQty}
                  onChange={(e) => setAbnormalWasteQty(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">دستمزد مستقیم قابل‌تخصیص تولید (ریال)</label>
                <input
                  type="number"
                  min="0"
                  value={directLaborRial}
                  onChange={(e) => setDirectLaborRial(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">سربار تولید قابل‌تخصیص (ریال، بدون فروش/اداری)</label>
                <input
                  type="number"
                  min="0"
                  value={overheadRial}
                  onChange={(e) => setOverheadRial(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                />
              </div>
              <div>
                <label className="block font-bold mb-1">محصول فرعی (مقدار / ارزش ریالی)</label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min="0"
                    value={byproductQty}
                    onChange={(e) => setByproductQty(e.target.value)}
                    placeholder="مقدار"
                    className="w-1/2 px-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <input
                    type="number"
                    min="0"
                    value={byproductVal}
                    onChange={(e) => setByproductVal(e.target.value)}
                    placeholder="ارزش ریالی"
                    className="w-1/2 px-2 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold mb-1">مازاد قابل‌مصرف</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={usableSurplusQty}
                  onChange={(e) => setUsableSurplusQty(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            </div>
            <div>
              <label className="block font-bold mb-1">توضیح انحراف تولید</label>
              <input
                type="text"
                value={varianceNote}
                onChange={(e) => setVarianceNote(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" onClick={() => setCompleteOrder(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" disabled={busy} onClick={() => void handleConfirmComplete()}>
                تکمیل تولید و ورود محصول به انبار
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* Return Unused Material Modal */}
      {returnModal && (
        <UnifiedModal
          open={Boolean(returnModal)}
          onClose={() => setReturnModal(null)}
          title={`برگشت مواد مصرف‌نشده به انبار — ${returnModal.order.orderNo}`}
          maxWidthClass="max-w-md"
        >
          <div className="space-y-4 text-xs text-right" dir="rtl">
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
              قلم: <strong className="text-slate-900 dark:text-white">{returnModal.compName}</strong> ({returnModal.unit})
            </div>
            <div>
              <label className="block font-bold mb-1">مقدار برگشتی به انبار ({returnModal.unit})</label>
              <input
                type="number"
                step="any"
                min="0"
                value={returnModal.qty}
                onChange={(e) => setReturnModal({ ...returnModal, qty: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setReturnModal(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" disabled={busy} onClick={() => void handleConfirmReturnMaterial()}>
                ثبت برگشت به انبار
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};
