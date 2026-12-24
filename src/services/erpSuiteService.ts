/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Typed Frontend Client for ERP Full Operations Suite (`/api/erp-suite/*`).
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import {
  ServerUnavailableError,
  enqueueOfflineErpOp,
  isServerUnreachableError,
} from '../utils/offlineErpQueue';
import type { InventoryMovementType, WasteSurplusCategory } from '../shared/erpOperations';
import type {
  BarterTransaction,
  CounterpartySettlement,
  Customer,
  CustomerProductionOrder,
  TreasuryPayment,
  TreasuryReceipt,
} from '../types';
import {
  calculatePurchaseInvoiceLines,
  type AccInventoryFifoLayer,
  type BulkOperationReport,
  type CoaResequenceResult,
  type CoaResequenceTarget,
  type CounterpartySubledgerAuditReport,
  type DailyWasteSurplusTreeReport,
  type ErpCoaNumberingConfig,
  type ErpCounterpartyAccountPolicy,
  type ErpDocSequenceConfig,
  type ErpDocumentType,
  type ErpProductionGlBatchRecord,
  type ErpProductionOrderRecord,
  type ErpPurchaseInvoiceRecord,
  type ErpPurchaseReceiptRecord,
  type ErpResequenceResult,
  type InventoryGlReconciliationSummary,
  type InventoryKardexRow,
  type ProductionBomLineSnapshot,
  type ProductionOrderStatus,
  type ProductionSuggestionLine,
  type PurchaseAncillaryAllocationBasis,
  type PurchaseAncillaryCostLine,
  type PurchaseInvoiceLineInput,
  type PurchaseWorkflowMode,
} from '../shared/erpSuite';

async function suiteFetch<T>(url: string, options?: RequestInit, branchOverride?: string): Promise<T> {
  const branchId = branchOverride || getSyncBranchId();
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-branch-id': branchId,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers: { ...headers, ...(options?.headers as Record<string, string> | undefined) },
    });
  } catch (err: any) {
    throw new ServerUnavailableError(err?.message || 'عدم دسترسی به سرور', 0);
  }
  if ([502, 503, 504].includes(res.status)) {
    throw new ServerUnavailableError(`سرور موقتاً در دسترس نیست (${res.status})`, res.status);
  }
  const data = await res.json().catch(() => ({ ok: false, error: 'پاسخ نامعتبر از سرور' }));
  if (!res.ok || data?.ok === false) {
    throw new Error(data?.error || `خطای سرور (${res.status})`);
  }
  return data as T;
}

const qs = (params: Record<string, string | number | boolean | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
};

// 1. Document Numbering
export async function fetchDocSequenceConfigs(periodId: string, branchId?: string) {
  return suiteFetch<{ ok: boolean; configs: ErpDocSequenceConfig[] }>(
    `/api/erp-suite/doc-sequences${qs({ periodId })}`,
    undefined,
    branchId
  );
}

export async function saveDocSequenceConfigApi(
  periodId: string,
  payload: {
    docType: ErpDocumentType;
    prefix: string;
    separator?: string;
    padLength: number;
    startNumber: number;
    scopeMode: 'branch_period' | 'branch_global';
    allowReset?: boolean;
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; config: ErpDocSequenceConfig }>(
    '/api/erp-suite/doc-sequences',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function resequenceDocumentsApi(
  periodId: string,
  payload: {
    docType: ErpDocumentType;
    dryRun?: boolean;
    prefix?: string;
    separator?: string;
    padLength?: number;
    startNumber?: number;
    scopeMode?: 'branch_period' | 'branch_global';
  },
  branchId?: string
) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('در حالت آفلاین امکان مرتب‌سازی شماره‌های سرور وجود ندارد. پس از برقراری ارتباط مجدداً تلاش کنید.');
  }
  return suiteFetch<{ ok: boolean; result: ErpResequenceResult }>(
    '/api/erp-suite/doc-sequences/resequence',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function syncClientDocSequenceLastValueApi(
  periodId: string,
  payload: { docType: ErpDocumentType; lastValue: number },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; config: ErpDocSequenceConfig }>(
    '/api/erp-suite/doc-sequences/sync-last-value',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function rewindDocSequenceOnDeleteApi(
  periodId: string,
  payload: { docType: ErpDocumentType; remainingMax: number; deletedSeq?: number },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; config: ErpDocSequenceConfig }>(
    '/api/erp-suite/doc-sequences/rewind-on-delete',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function applyClientDocCascadeApi(
  periodId: string,
  payload: {
    docType: ErpDocumentType;
    changes: Array<{ id: string; oldNo: string; newNo: string }>;
    dryRun?: boolean;
  },
  branchId?: string
) {
  return suiteFetch<{
    ok: boolean;
    result: {
      docType: ErpDocumentType;
      dryRun: boolean;
      cascadedRefsCount: number;
      cascadedTargets: string[];
    };
  }>(
    '/api/erp-suite/doc-sequences/client-cascade',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function syncAllServerDocSequencesFromLiveDataApi(periodId: string, branchId?: string) {
  return suiteFetch<{ ok: boolean; updated: Array<{ docType: ErpDocumentType; lastValue: number }> }>(
    '/api/erp-suite/doc-sequences/sync-all-from-data',
    { method: 'POST', body: JSON.stringify({ periodId }) },
    branchId
  );
}

export async function allocateNextDocumentNumberApi(
  periodId: string,
  docType: ErpDocumentType,
  branchId?: string,
  minFloor?: number
) {
  return suiteFetch<{ ok: boolean; docNo: string; seqNumber: number }>(
    '/api/erp-suite/doc-sequences/next',
    { method: 'POST', body: JSON.stringify({ docType, periodId, minFloor }) },
    branchId
  );
}

// 1b. Chart of Accounts (گروه / کل / معین / تفصیلی) Numbering
export async function fetchCoaNumberingConfigApi(branchId?: string) {
  return suiteFetch<{ ok: boolean; config: ErpCoaNumberingConfig }>(
    '/api/erp-suite/coa-numbering',
    undefined,
    branchId
  );
}

export async function saveCoaNumberingConfigApi(
  payload: Partial<ErpCoaNumberingConfig>,
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; config: ErpCoaNumberingConfig }>(
    '/api/erp-suite/coa-numbering',
    { method: 'POST', body: JSON.stringify(payload) },
    branchId
  );
}

export async function resequenceCoaCodesApi(
  payload: {
    target: CoaResequenceTarget;
    dryRun?: boolean;
    protectSystemAccounts?: boolean;
    protectExternalSaman?: boolean;
    configOverride?: Partial<ErpCoaNumberingConfig>;
  },
  branchId?: string
) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('در حالت آفلاین امکان مرتب‌سازی کدهای سرفصل‌های حسابداری وجود ندارد.');
  }
  return suiteFetch<{ ok: boolean; result: CoaResequenceResult }>(
    '/api/erp-suite/coa-numbering/resequence',
    { method: 'POST', body: JSON.stringify(payload) },
    branchId
  );
}

// 2. Purchase Invoices & Physical Receipts
export async function fetchErpPurchaseInvoices(
  periodId: string,
  filters?: { status?: string; supplierId?: string; dateFrom?: string; dateTo?: string; search?: string },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; invoices: ErpPurchaseInvoiceRecord[] }>(
    `/api/erp-suite/purchases${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );
}

export async function createErpPurchaseInvoiceApi(
  periodId: string,
  payload: {
    vendorInvoiceNo?: string | null;
    effectiveDate: string;
    supplierId?: string | null;
    supplierName: string;
    supplierGroupKey?: string | null;
    supplierNationalId?: string | null;
    warehouseId?: string;
    warehouseName?: string;
    workflowMode?: PurchaseWorkflowMode;
    finalizeImmediately?: boolean;
    description?: string;
    autoSummary?: string;
    lines: PurchaseInvoiceLineInput[];
    ancillaryCosts?: PurchaseAncillaryCostLine[];
    ancillaryAllocationBasis?: PurchaseAncillaryAllocationBasis;
    updateCatalogPrice?: boolean;
    sourceKey?: string;
    legacyPurchaseId?: string | null;
  },
  branchId?: string
) {
  const body = { ...payload, periodId };
  try {
    return await suiteFetch<{
      ok: boolean;
      invoice: ErpPurchaseInvoiceRecord;
      receipt?: ErpPurchaseReceiptRecord | null;
      alreadyExisted: boolean;
      queuedOffline?: boolean;
    }>(
      '/api/erp-suite/purchases',
      { method: 'POST', body: JSON.stringify(body) },
      branchId
    );
  } catch (err) {
    if (!isServerUnreachableError(err)) throw err;
    const op = await enqueueOfflineErpOp({
      endpoint: '/api/erp-suite/purchases',
      method: 'POST',
      body,
      branchId,
      periodId,
      docTypeLabel: `فاکتور خرید (${payload.supplierName || 'تأمین‌کننده'})`,
      tempPrefix: 'PI',
      idempotencyKey: payload.sourceKey,
    });
    const calc = calculatePurchaseInvoiceLines({
      lines: payload.lines || [],
      ancillaryCosts: payload.ancillaryCosts || [],
      ancillaryAllocationBasis: payload.ancillaryAllocationBasis || 'amount',
      periodVatApproved: true,
      periodVatRatePercent: 10,
      hasPurchaseVatAccount: true,
    });
    const nowIso = new Date().toISOString();
    const synthetic: ErpPurchaseInvoiceRecord = {
      id: op.id,
      docNo: op.tempDocNo,
      vendorInvoiceNo: payload.vendorInvoiceNo || null,
      branchId: op.branchId,
      periodId,
      effectiveDate: payload.effectiveDate,
      supplierId: payload.supplierId || null,
      supplierName: payload.supplierName,
      supplierSubledgerId: null,
      warehouseId: payload.warehouseId || '0',
      warehouseName: payload.warehouseName || 'انبار عمومی',
      workflowMode: payload.workflowMode || 'combined',
      status: 'draft',
      receiptStatus: 'pending',
      description: `${payload.description || ''} [در صف همگام‌سازی آفلاین]`.trim(),
      autoSummary: payload.autoSummary || calc.autoSummary,
      lines: calc.lines,
      ancillaryCosts: payload.ancillaryCosts || [],
      ancillaryAllocationBasis: payload.ancillaryAllocationBasis || 'amount',
      grossTotalRial: calc.grossTotalRial,
      discountTotalRial: calc.discountTotalRial,
      taxableTotalRial: calc.taxableTotalRial,
      exemptTotalRial: calc.exemptTotalRial,
      creditableVatRial: calc.creditableVatRial,
      nonCreditableVatRial: calc.nonCreditableVatRial,
      ancillaryTotalRial: calc.ancillaryTotalRial,
      netPayableRial: calc.netPayableRial,
      inventoryCostTotalRial: calc.inventoryCostTotalRial,
      updateCatalogPrice: Boolean(payload.updateCatalogPrice),
      journalVoucherId: null,
      journalVoucherNo: null,
      reversalVoucherId: null,
      reversalVoucherNo: null,
      reversalReason: null,
      reversedBy: null,
      reversedAt: null,
      sourceKey: op.idempotencyKey,
      legacyPurchaseId: payload.legacyPurchaseId || null,
      createdBy: 'offline',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    return { ok: true, invoice: synthetic, receipt: null, alreadyExisted: false, queuedOffline: true };
  }
}

export async function deleteDraftPurchaseInvoiceApi(periodId: string, id: string, branchId?: string) {
  return suiteFetch<{ ok: boolean; deletedId: string; docNo: string }>(
    `/api/erp-suite/purchases/${encodeURIComponent(id)}${qs({ periodId })}`,
    { method: 'DELETE' },
    branchId
  );
}

export async function reversePurchaseInvoiceApi(
  periodId: string,
  id: string,
  reason: string,
  reversalDate?: string,
  branchId?: string
) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('در حالت آفلاین امکان برگشت یا ابطال سند قطعی وجود ندارد. پس از برقراری ارتباط اقدام کنید.');
  }
  return suiteFetch<{ ok: boolean; invoice: ErpPurchaseInvoiceRecord }>(
    `/api/erp-suite/purchases/${encodeURIComponent(id)}/reverse`,
    { method: 'POST', body: JSON.stringify({ periodId, reason, reversalDate }) },
    branchId
  );
}

export async function fetchErpPurchaseReceipts(periodId: string, purchaseInvoiceId?: string, branchId?: string) {
  return suiteFetch<{ ok: boolean; receipts: ErpPurchaseReceiptRecord[] }>(
    `/api/erp-suite/purchase-receipts${qs({ periodId, purchaseInvoiceId })}`,
    undefined,
    branchId
  );
}

export async function recordErpPurchaseReceiptApi(
  periodId: string,
  payload: {
    purchaseInvoiceId?: string | null;
    effectiveDate: string;
    supplierId?: string | null;
    supplierName: string;
    warehouseId: string;
    warehouseName?: string;
    description?: string;
    lines: Array<{
      invoiceLineId?: string | null;
      itemKind?: 'item' | 'product';
      itemId: string;
      itemCode?: string;
      itemName: string;
      enteredUnit: string;
      enteredQty: number;
      conversionFactor?: number;
      baseUnit: string;
      unitCostRial: number;
      note?: string;
    }>;
  },
  branchId?: string
) {
  const body = { ...payload, periodId };
  try {
    return await suiteFetch<{ ok: boolean; receipt: ErpPurchaseReceiptRecord; alreadyExisted: boolean; queuedOffline?: boolean }>(
      '/api/erp-suite/purchase-receipts',
      { method: 'POST', body: JSON.stringify(body) },
      branchId
    );
  } catch (err) {
    if (!isServerUnreachableError(err)) throw err;
    const op = await enqueueOfflineErpOp({
      endpoint: '/api/erp-suite/purchase-receipts',
      method: 'POST',
      body,
      branchId,
      periodId,
      docTypeLabel: `رسید خرید انبار (${payload.supplierName || 'تأمین‌کننده'})`,
      tempPrefix: 'GRN',
    });
    const nowIso = new Date().toISOString();
    const mappedLines = (payload.lines || []).map((l, idx) => {
      const cf = Math.max(0.0001, Number(l.conversionFactor || 1));
      const baseQty = Number(l.enteredQty || 0) * cf;
      return {
        lineId: `${op.id}-l${idx}`,
        invoiceLineId: l.invoiceLineId || null,
        itemKind: l.itemKind || 'item',
        itemId: l.itemId,
        itemCode: l.itemCode || '',
        itemName: l.itemName,
        enteredUnit: l.enteredUnit,
        enteredQty: l.enteredQty,
        conversionFactor: cf,
        baseUnit: l.baseUnit,
        baseQty,
        unitCostRial: l.unitCostRial,
        totalCostRial: Math.round(baseQty * Number(l.unitCostRial || 0)),
        movementId: null,
        note: l.note || '',
      };
    });
    const synthetic: ErpPurchaseReceiptRecord = {
      id: op.id,
      receiptNo: op.tempDocNo,
      branchId: op.branchId,
      periodId,
      purchaseInvoiceId: payload.purchaseInvoiceId || null,
      purchaseInvoiceNo: null,
      effectiveDate: payload.effectiveDate,
      supplierId: payload.supplierId || null,
      supplierName: payload.supplierName,
      warehouseId: payload.warehouseId || '0',
      warehouseName: payload.warehouseName || 'انبار عمومی',
      status: 'posted',
      description: `${payload.description || ''} [در صف همگام‌سازی آفلاین]`.trim(),
      lines: mappedLines,
      totalInventoryCostRial: mappedLines.reduce((s, l) => s + l.totalCostRial, 0),
      movementIds: [],
      journalVoucherId: null,
      journalVoucherNo: null,
      reversalVoucherId: null,
      reversalVoucherNo: null,
      sourceKey: op.idempotencyKey,
      createdBy: 'offline',
      createdAt: nowIso,
    };
    return { ok: true, receipt: synthetic, alreadyExisted: false, queuedOffline: true };
  }
}

// 3. Kardex, FIFO Layers, Stock Count & Bulk Ops
export async function fetchInventoryKardex(
  periodId: string,
  filters?: {
    itemKind?: 'item' | 'product';
    itemId?: string;
    warehouseId?: string;
    movementType?: InventoryMovementType;
    dateFrom?: string;
    dateTo?: string;
    asOfDate?: string;
    docNo?: string;
    createdBy?: string;
  },
  branchId?: string
) {
  return suiteFetch<{
    ok: boolean;
    rows: InventoryKardexRow[];
    totalInQty: number;
    totalOutQty: number;
    totalInValueRial: number;
    totalOutValueRial: number;
  }>(`/api/erp-suite/inventory/kardex${qs({ periodId, ...filters })}`, undefined, branchId);
}

export async function fetchFifoLayers(
  periodId: string,
  filters?: { itemKind?: 'item' | 'product'; itemId?: string; warehouseId?: string; onlyOpen?: boolean },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; layers: AccInventoryFifoLayer[] }>(
    `/api/erp-suite/inventory/fifo-layers${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );
}

export async function recalculateFifoApi(
  periodId: string,
  payload: { itemKind: 'item' | 'product'; itemId: string; warehouseId: string; reason: string },
  branchId?: string
) {
  return suiteFetch<{
    ok: boolean;
    rebuiltLayers: number;
    rebuiltAllocations: number;
    beforeTotalOutCostRial: number;
    afterTotalOutCostRial: number;
    costDeltaRial: number;
  }>(
    '/api/erp-suite/inventory/fifo-recalculate',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function postUnitStockCountApi(
  periodId: string,
  payload: {
    itemKind: 'item' | 'product';
    itemId: string;
    itemCode?: string;
    itemName: string;
    warehouseId: string;
    warehouseName?: string;
    enteredQty: number;
    enteredUnit: string;
    conversionFactor: number;
    baseUnit: string;
    unitCostRial?: number;
    effectiveDate: string;
    reason: string;
    postToGl?: boolean;
  },
  branchId?: string
) {
  const body = { ...payload, periodId };
  try {
    return await suiteFetch<{
      ok: boolean;
      systemQty: number;
      countedBaseQty: number;
      varianceQty: number;
      movement: any;
      queuedOffline?: boolean;
    }>(
      '/api/erp-suite/inventory/stock-count-unit',
      { method: 'POST', body: JSON.stringify(body) },
      branchId
    );
  } catch (err) {
    if (!isServerUnreachableError(err)) throw err;
    const op = await enqueueOfflineErpOp({
      endpoint: '/api/erp-suite/inventory/stock-count-unit',
      method: 'POST',
      body,
      branchId,
      periodId,
      docTypeLabel: `تعدیل انبارگردانی (${payload.itemName})`,
      tempPrefix: 'STK',
    });
    const countedBaseQty = Number(payload.enteredQty || 0) * Number(payload.conversionFactor || 1);
    return {
      ok: true,
      systemQty: 0,
      countedBaseQty,
      varianceQty: countedBaseQty,
      movement: { id: op.id, movementNo: op.tempDocNo, queuedOffline: true },
      queuedOffline: true,
    };
  }
}

export async function bulkInventoryMovementsApi(
  periodId: string,
  payload: { action: 'post_gl' | 'reverse_gl' | 'reverse'; movementIds: string[]; reason?: string; effectiveDate?: string },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; report: BulkOperationReport }>(
    '/api/erp-suite/inventory/bulk',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function bulkPurchaseInvoicesApi(
  periodId: string,
  payload: { action: 'post_gl' | 'reverse' | 'delete_draft'; invoiceIds: string[]; reason?: string; effectiveDate?: string },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; report: BulkOperationReport }>(
    '/api/erp-suite/purchases/bulk',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function bulkPosInvoicesApi(
  periodId: string,
  payload: { action: 'post_gl' | 'void' | 'return'; invoiceIds: string[]; reason?: string; effectiveDate?: string },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; report: BulkOperationReport }>(
    '/api/erp-suite/pos/bulk',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function postPeriodEndCogsAdjustmentApi(
  periodId: string,
  payload: { effectiveDate: string; adjustmentAmountRial: number; description: string },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; voucher: any }>(
    '/api/erp-suite/inventory/cogs-adjustment',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function fetchInventoryGlReconciliation(periodId: string, asOfDate?: string, branchId?: string) {
  return suiteFetch<{ ok: boolean; reconciliation: InventoryGlReconciliationSummary }>(
    `/api/erp-suite/inventory/gl-reconciliation${qs({ periodId, asOfDate })}`,
    undefined,
    branchId
  );
}

// 4. Real Production Orders & Execution
export async function fetchProductionOrders(
  periodId: string,
  filters?: { status?: string; productId?: string; dateFrom?: string; dateTo?: string },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; orders: ErpProductionOrderRecord[] }>(
    `/api/erp-suite/production/orders${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );
}

export async function createProductionOrderApi(
  periodId: string,
  payload: {
    orderType?: 'manual' | 'sales_suggestion' | 'daily_plan_link';
    plannedDate: string;
    productKind?: 'product' | 'wip';
    productId: string;
    productCode?: string;
    productName: string;
    plannedQty: number;
    unit?: string;
    sourceWarehouseId: string;
    sourceWarehouseName?: string;
    destWarehouseId: string;
    destWarehouseName?: string;
    departmentId?: string | null;
    departmentName?: string | null;
    assigneeName?: string | null;
    dailyPlanRefId?: string | null;
    formulaVersionLabel?: string;
    bomSnapshot: ProductionBomLineSnapshot[];
    notes?: string;
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; order: ErpProductionOrderRecord; alreadyExisted: boolean }>(
    '/api/erp-suite/production/orders',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function updateProductionOrderStatusApi(
  periodId: string,
  orderId: string,
  status: ProductionOrderStatus,
  note?: string,
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; order: ErpProductionOrderRecord }>(
    `/api/erp-suite/production/orders/${encodeURIComponent(orderId)}/status`,
    { method: 'POST', body: JSON.stringify({ periodId, status, note }) },
    branchId
  );
}

export async function recordProductionConsumptionApi(
  periodId: string,
  orderId: string,
  payload: {
    effectiveDate: string;
    lines: Array<{
      componentKind: 'item' | 'wip' | 'product';
      componentId: string;
      componentCode?: string;
      componentName: string;
      warehouseId?: string;
      actualQty: number;
      unit: string;
      plannedQty?: number;
      isAbnormalVariance?: boolean;
      varianceReason?: string;
    }>;
    allowNegativeOverride?: boolean;
    negativeOverrideReason?: string;
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; order: ErpProductionOrderRecord }>(
    `/api/erp-suite/production/orders/${encodeURIComponent(orderId)}/consume`,
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function recordProductionReturnApi(
  periodId: string,
  orderId: string,
  payload: {
    effectiveDate: string;
    componentKind: 'item' | 'wip' | 'product';
    componentId: string;
    componentCode?: string;
    componentName: string;
    warehouseId?: string;
    returnQty: number;
    unit: string;
    unitCostRial?: number;
    reason?: string;
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; order: ErpProductionOrderRecord }>(
    `/api/erp-suite/production/orders/${encodeURIComponent(orderId)}/return`,
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function completeProductionOrderApi(
  periodId: string,
  orderId: string,
  payload: {
    actualDate: string;
    goodQty: number;
    byproductQty?: number;
    byproductValueRial?: number;
    normalWasteQty?: number;
    abnormalWasteQty?: number;
    usableSurplusQty?: number;
    directLaborRial?: number;
    productionOverheadRial?: number;
    varianceNote?: string;
    notes?: string;
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; order: ErpProductionOrderRecord }>(
    `/api/erp-suite/production/orders/${encodeURIComponent(orderId)}/complete`,
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function generateSalesBasedProductionDraftsApi(
  periodId: string,
  payload: {
    targetDate: string;
    sourceSalesDate: string;
    sourceWarehouseId: string;
    sourceWarehouseName?: string;
    destWarehouseId: string;
    destWarehouseName?: string;
    seasonWeekdayFactor?: number;
    algoVersion?: string;
    createDraftOrders?: boolean;
    productCatalog: Array<{
      productId: string;
      productCode: string;
      productName: string;
      unit: string;
      safetyStockQty?: number;
      minBatchQty?: number;
      maxBatchQty?: number;
      confirmedCustomerOrdersQty?: number;
      bomSnapshot?: ProductionBomLineSnapshot[];
    }>;
  },
  branchId?: string
) {
  return suiteFetch<{
    ok: boolean;
    alreadyExisted: boolean;
    targetDate: string;
    sourceSalesDate: string;
    lines: ProductionSuggestionLine[];
    createdOrders: ErpProductionOrderRecord[];
  }>(
    '/api/erp-suite/production/suggestions',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function fetchProductionGlBatches(periodId: string, branchId?: string) {
  return suiteFetch<{ ok: boolean; batches: ErpProductionGlBatchRecord[] }>(
    `/api/erp-suite/production/gl-batches${qs({ periodId })}`,
    undefined,
    branchId
  );
}

export async function previewProductionGlBatchApi(
  periodId: string,
  payload: { postingMode: 'daily_batch' | 'monthly_batch'; dateFrom: string; dateTo: string },
  branchId?: string
) {
  return suiteFetch<{
    ok: boolean;
    preview: {
      postingMode: string;
      dateFrom: string;
      dateTo: string;
      orderCount: number;
      orderIds: string[];
      orderNos: string[];
      totalMaterialCostRial: number;
      totalLaborCostRial: number;
      totalOverheadCostRial: number;
      totalFinishedCostRial: number;
      totalDebit: number;
      totalCredit: number;
      isBalanced: boolean;
      errors: string[];
    };
  }>(
    '/api/erp-suite/production/gl-batches/preview',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function postProductionGlBatchApi(
  periodId: string,
  payload: { postingMode: 'daily_batch' | 'monthly_batch'; dateFrom: string; dateTo: string; voucherDate?: string },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; batch: ErpProductionGlBatchRecord }>(
    '/api/erp-suite/production/gl-batches/post',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

// 5. Counterparty Subledger & Control-Account Policies
export async function fetchCounterpartyPolicies(branchId?: string) {
  return suiteFetch<{ ok: boolean; policies: ErpCounterpartyAccountPolicy[] }>(
    '/api/erp-suite/counterparty-policies',
    undefined,
    branchId
  );
}

export async function saveCounterpartyPolicyApi(
  periodId: string,
  payload: {
    counterpartyType: 'customer' | 'supplier';
    groupKey?: string;
    groupLabel?: string;
    controlAccountId: string;
    autoCreateSubledger: boolean;
    codePrefix?: string;
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; policy: ErpCounterpartyAccountPolicy }>(
    '/api/erp-suite/counterparty-policies',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function ensureCounterpartySubledgerApi(
  payload: {
    counterpartyType: 'customer' | 'supplier';
    counterpartyId: string;
    name: string;
    nationalId?: string | null;
    groupKey?: string | null;
    forceCreate?: boolean;
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; subledgerId: string | null; subledgerCode: string | null; created: boolean }>(
    '/api/erp-suite/counterparty-subledger/ensure',
    { method: 'POST', body: JSON.stringify(payload) },
    branchId
  );
}

export async function fetchCounterpartySubledgerAuditApi(
  payload: {
    customers: Array<{ id: string; code?: string; name: string; nationalId?: string; groupName?: string; accountingCode?: string }>;
    suppliers: Array<{ id: string; code?: string; name: string; nationalId?: string; groupName?: string; accountingCode?: string }>;
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; audit: CounterpartySubledgerAuditReport }>(
    '/api/erp-suite/counterparty-subledger/audit',
    { method: 'POST', body: JSON.stringify(payload) },
    branchId
  );
}

// 6. Daily Waste / Surplus / Returns Expandable Tree Report
export async function fetchDailyWasteSurplusTree(
  periodId: string,
  filters?: {
    dateFrom?: string;
    dateTo?: string;
    departmentId?: string;
    itemId?: string;
    status?: string;
    category?: WasteSurplusCategory | '';
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; report: DailyWasteSurplusTreeReport }>(
    `/api/erp-suite/waste-surplus/daily-tree${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );
}

// 7. Full Fiscal Period Cascade Purge (Server PostgreSQL + Local Stores)
export async function purgeServerPeriodDataApi(periodId: string, branchId?: string) {
  return suiteFetch<{ ok: boolean; removedServerRows: number; affectedTables: string[] }>(
    `/api/erp-suite/periods/${encodeURIComponent(periodId)}/purge`,
    { method: 'DELETE' },
    branchId
  );
}

// 8. Customer Duplicate Audit & Atomic Cascade Unification
export interface CustomerMergeCascadePreviewClient {
  branchId: string;
  periodId: string;
  survivorId: string;
  duplicateIds: string[];
  targetMobile: string | null;
  sourceMobilesToMerge: string[];
  counts: {
    posInvoices: number;
    wasteSaleInvoices: number;
    onlineOrders: number;
    crmExtensions: number;
    sepidarStagingParties: number;
    sepidarImportedDocs: number;
    salesTransactions: number;
    productionOrders: number;
    treasuryReceipts: number;
    treasuryPayments: number;
    counterpartySettlements: number;
    barterTransactions: number;
    subledgersToDeactivate: number;
    journalLinesToTransfer: number;
    expenseVouchersToTransfer: number;
    walletCountToMerge: number;
    walletGrantsToTransfer: number;
    walletReservationsToTransfer: number;
    walletAvailableRialToTransfer: number;
    walletReservedRialToTransfer: number;
  };
}

export interface CustomerMergeCascadeResultClient {
  ok: boolean;
  branchId: string;
  periodId: string;
  survivorCustomer: Customer;
  removedCustomerIds: string[];
  versions: Record<string, number>;
  updatedCollections: {
    customers: Customer[];
    customerProductionOrders?: CustomerProductionOrder[];
    treasuryReceipts?: TreasuryReceipt[];
    treasuryPayments?: TreasuryPayment[];
    counterpartySettlements?: CounterpartySettlement[];
    barterTransactions?: BarterTransaction[];
  };
  counts: CustomerMergeCascadePreviewClient['counts'] & {
    subledgerCodeAssigned: string | null;
  };
}

export async function previewCustomerDuplicateMergeApi(
  periodId: string,
  payload: { survivorCustomer: Customer; duplicateIds: string[] },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; preview: CustomerMergeCascadePreviewClient }>(
    '/api/erp-suite/customers/duplicate-merge/preview',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}

export async function executeCustomerDuplicateMergeApi(
  periodId: string,
  payload: {
    survivorCustomer: Customer;
    duplicateIds: string[];
    baseVersions?: Record<string, number>;
  },
  branchId?: string
) {
  return suiteFetch<CustomerMergeCascadeResultClient>(
    '/api/erp-suite/customers/duplicate-merge/execute',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
}
