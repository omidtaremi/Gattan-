/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Typed Frontend Client for ERP Full Operations Suite (`/api/erp-suite/*`).
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import type { InventoryMovementType, WasteSurplusCategory } from '../shared/erpOperations';
import type {
  AccInventoryFifoLayer,
  BulkOperationReport,
  CounterpartySubledgerAuditReport,
  DailyWasteSurplusTreeReport,
  ErpCounterpartyAccountPolicy,
  ErpDocSequenceConfig,
  ErpDocumentType,
  ErpProductionGlBatchRecord,
  ErpProductionOrderRecord,
  ErpPurchaseInvoiceRecord,
  ErpPurchaseReceiptRecord,
  InventoryGlReconciliationSummary,
  InventoryKardexRow,
  ProductionBomLineSnapshot,
  ProductionOrderStatus,
  ProductionSuggestionLine,
  PurchaseAncillaryAllocationBasis,
  PurchaseAncillaryCostLine,
  PurchaseInvoiceLineInput,
  PurchaseWorkflowMode,
} from '../shared/erpSuite';

async function suiteFetch<T>(url: string, options?: RequestInit, branchOverride?: string): Promise<T> {
  const branchId = branchOverride || getSyncBranchId();
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-branch-id': branchId,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, {
    ...options,
    headers: { ...headers, ...(options?.headers as Record<string, string> | undefined) },
  });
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
  },
  branchId?: string
) {
  return suiteFetch<{ ok: boolean; config: ErpDocSequenceConfig }>(
    '/api/erp-suite/doc-sequences',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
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
  return suiteFetch<{
    ok: boolean;
    invoice: ErpPurchaseInvoiceRecord;
    receipt?: ErpPurchaseReceiptRecord | null;
    alreadyExisted: boolean;
  }>(
    '/api/erp-suite/purchases',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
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
  return suiteFetch<{ ok: boolean; receipt: ErpPurchaseReceiptRecord; alreadyExisted: boolean }>(
    '/api/erp-suite/purchase-receipts',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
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
  return suiteFetch<{
    ok: boolean;
    systemQty: number;
    countedBaseQty: number;
    varianceQty: number;
    movement: any;
  }>(
    '/api/erp-suite/inventory/stock-count-unit',
    { method: 'POST', body: JSON.stringify({ ...payload, periodId }) },
    branchId
  );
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
