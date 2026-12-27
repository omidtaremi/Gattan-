/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Typed Frontend Client for ERP Operations Core (`/api/erp-ops/*`).
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import {
  ServerUnavailableError,
  enqueueOfflineErpOp,
  isServerUnreachableError,
} from '../utils/offlineErpQueue';
import type {
  AccInventoryMovement,
  AccInventorySettings,
  AccPayrollGlVoucherLink,
  AccPayrollSettlementLink,
  AccPurchaseVatRecord,
  AccVatChangeAuditEntry,
  AccVatItemRule,
  AccWasteSurplusEntry,
  InventoryBalanceRow,
  InventoryMovementType,
  PayrollSettlementCategory,
  PosInvoiceRecord,
  PosQuickItemConfig,
  PosShiftRecord,
  ReconciliationReviewRecord,
  ReconciliationReviewStatus,
  SamanCoaReferenceEntry,
  VatItemStatus,
  VatRuleTargetType,
  WasteSaleInvoice,
  WasteSurplusCategory,
} from '../shared/erpOperations';

async function opsFetch<T>(url: string, options?: RequestInit, branchOverride?: string): Promise<T> {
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
    if (err?.name === 'AbortError' || options?.signal?.aborted) {
      throw err;
    }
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

// VAT Rules, Purchase VAT Snapshots & Full VAT Report
export const fetchVatItemRules = (
  periodId: string,
  branchId?: string,
  filters?: { targetType?: VatRuleTargetType; vatStatus?: VatItemStatus; search?: string }
) =>
  opsFetch<{ ok: true; rules: AccVatItemRule[] }>(
    `/api/erp-ops/vat/rules${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );

export const saveVatItemRule = (
  periodId: string,
  payload: {
    targetType: VatRuleTargetType;
    targetId: string;
    targetCode?: string;
    targetName: string;
    vatStatus: VatItemStatus;
    specialRatePercent?: number | null;
    isCreditableInput?: boolean;
    effectiveFrom?: string | null;
    notes?: string | null;
    reason?: string;
  },
  branchId?: string
) =>
  opsFetch<{ ok: true; rule: AccVatItemRule }>(
    `/api/erp-ops/vat/rules`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const bulkUpdateVatRulesApi = (
  periodId: string,
  payload: {
    targets: Array<{ targetType: VatRuleTargetType; targetId: string; targetCode?: string; targetName: string }>;
    vatStatus: VatItemStatus;
    specialRatePercent?: number | null;
    isCreditableInput?: boolean;
    effectiveFrom?: string | null;
    reason: string;
    dryRun?: boolean;
  },
  branchId?: string
) =>
  opsFetch<{
    ok: true;
    batchId: string;
    dryRun: boolean;
    affectedCount: number;
    preview: Array<{
      targetType: VatRuleTargetType;
      targetId: string;
      targetName: string;
      beforeStatus: VatItemStatus;
      afterStatus: VatItemStatus;
      beforeRate: number | null;
      afterRate: number | null;
    }>;
  }>(
    `/api/erp-ops/vat/rules/bulk`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const fetchVatAuditLog = (periodId: string, branchId?: string, limit = 100) =>
  opsFetch<{ ok: true; entries: AccVatChangeAuditEntry[] }>(
    `/api/erp-ops/vat/audit${qs({ periodId, limit })}`,
    undefined,
    branchId
  );

export const fetchPurchaseVatSnapshots = (
  periodId: string,
  branchId?: string,
  filters?: { fromDate?: string; toDate?: string; month?: string }
) =>
  opsFetch<{ ok: true; records: AccPurchaseVatRecord[] }>(
    `/api/erp-ops/vat/purchase-snapshots${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );

export const recordPurchaseVatSnapshotApi = (
  periodId: string,
  payload: {
    purchaseDocId: string;
    purchaseDocNo: string;
    supplierName: string;
    docDate: string;
    taxableBaseRial: number;
    exemptBaseRial?: number;
    vatRatePercent?: number | null;
    isCreditable?: boolean;
    postToGl?: boolean;
    counterpartyAccountId?: string | null;
    notes?: string | null;
  },
  branchId?: string
) =>
  opsFetch<{ ok: true; record: AccPurchaseVatRecord; alreadyExisted: boolean }>(
    `/api/erp-ops/vat/purchase-snapshots`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const fetchFullVatReport = (
  periodId: string,
  branchId?: string,
  filters?: { fromDate?: string; toDate?: string; month?: string }
) =>
  opsFetch<{ ok: true; report: any }>(
    `/api/erp-ops/vat/full-report${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );

// Saman Independent Reference CoA
export const fetchSamanCoaReference = (
  params: {
    sourceTable?: string;
    goroohCode?: string;
    search?: string;
    isActive?: boolean;
    mappingStatus?: 'mapped' | 'unmapped';
    page?: number;
    pageSize?: number;
  },
  branchId?: string
) =>
  opsFetch<{
    ok: true;
    items: SamanCoaReferenceEntry[];
    total: number;
    page: number;
    pageSize: number;
    goroohList: string[];
    lastSyncedAt: string | null;
    lastSourceName: string | null;
    stats: {
      totalAll: number;
      mappedCount: number;
      unmappedCount: number;
      byLevel: Record<string, number>;
    };
  }>(`/api/erp-ops/saman-coa${qs(params)}`, undefined, branchId);

export const importSamanCoaReference = (
  entries: Array<{
    sourceTable: 'kol' | 'moin' | 'tafsili' | 'Accounts';
    goroohCode?: string;
    kolCode?: string;
    moinCode?: string;
    tafsiliCode?: string;
    title: string;
    parentCode?: string | null;
    isActive?: boolean;
    extraInfo?: Record<string, unknown>;
  }>,
  options?: { installationId?: string; dryRun?: boolean; sourceName?: string },
  branchId?: string
) =>
  opsFetch<{
    ok: true;
    dryRun: boolean;
    importBatchId: string;
    upserted: number;
    addedCount: number;
    updatedCount: number;
    unchangedCount: number;
    structuralChangeCount: number;
    preview: Array<{
      key: string;
      sourceTable: string;
      goroohCode: string;
      kolCode: string;
      moinCode: string;
      tafsiliCode: string;
      title: string;
      previousTitle: string | null;
      previousParentCode: string | null;
      nextParentCode: string | null;
      changeType: 'added' | 'title_changed' | 'structural_changed' | 'status_changed' | 'unchanged';
    }>;
  }>(
    `/api/erp-ops/saman-coa/import`,
    {
      method: 'POST',
      body: JSON.stringify({
        installationId: options?.installationId || 'default',
        dryRun: Boolean(options?.dryRun),
        sourceName: options?.sourceName,
        entries,
      }),
    },
    branchId
  );

// Payroll Settlements & Detailed Per-Employee Payroll GL
export const fetchPayrollSettlements = (periodId: string, branchId?: string, payrollPeriodId?: string) =>
  opsFetch<{ ok: true; links: AccPayrollSettlementLink[] }>(
    `/api/erp-ops/payroll/settlements${qs({ periodId, payrollPeriodId })}`,
    undefined,
    branchId
  );

export const createPayrollSettlement = (
  periodId: string,
  payload: {
    payrollPeriodId: string;
    payrollMonth: number;
    payrollYear: number;
    employeeCode?: string | null;
    employeeName?: string | null;
    treasuryPaymentId?: string | null;
    treasuryPaymentNo?: string | null;
    settlementCategory: PayrollSettlementCategory;
    amountRial: number;
    paymentDate: string;
    paymentAccountId?: string | null;
    liabilityAccountId?: string | null;
    notes?: string | null;
  },
  branchId?: string
) =>
  opsFetch<{ ok: true; link: AccPayrollSettlementLink; alreadyExisted: boolean }>(
    `/api/erp-ops/payroll/settlements`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const fetchPayrollGlVouchers = (periodId: string, branchId?: string) =>
  opsFetch<{ ok: true; vouchers: AccPayrollGlVoucherLink[] }>(
    `/api/erp-ops/payroll/gl-vouchers${qs({ periodId })}`,
    undefined,
    branchId
  );

export const previewDetailedPayrollGlApi = (
  periodId: string,
  payload: Record<string, unknown>,
  branchId?: string
) =>
  opsFetch<{ ok: true; preview: any }>(
    `/api/erp-ops/payroll/gl-vouchers/preview`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const postDetailedPayrollGlApi = (
  periodId: string,
  payload: Record<string, unknown>,
  branchId?: string
) =>
  opsFetch<{ ok: true; link: AccPayrollGlVoucherLink; preview: any }>(
    `/api/erp-ops/payroll/gl-vouchers/post`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const reverseDetailedPayrollGlApi = (
  periodId: string,
  linkId: string,
  payload: { reason: string; reversalDate?: string },
  branchId?: string
) =>
  opsFetch<{ ok: true; link: AccPayrollGlVoucherLink }>(
    `/api/erp-ops/payroll/gl-vouchers/${encodeURIComponent(linkId)}/reverse`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

// Unified Inventory Ledger
export const fetchInventorySettings = (periodId: string, branchId?: string) =>
  opsFetch<{ ok: true; settings: AccInventorySettings }>(
    `/api/erp-ops/inventory/settings${qs({ periodId })}`,
    undefined,
    branchId
  );

export const saveInventorySettingsApi = (
  periodId: string,
  payload: Partial<AccInventorySettings>,
  branchId?: string
) =>
  opsFetch<{ ok: true; settings: AccInventorySettings }>(
    `/api/erp-ops/inventory/settings`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const fetchInventoryMovements = (
  periodId: string,
  branchId?: string,
  filters?: { itemKind?: 'item' | 'product'; itemId?: string; warehouseId?: string; movementType?: InventoryMovementType; limit?: number }
) =>
  opsFetch<{ ok: true; movements: AccInventoryMovement[] }>(
    `/api/erp-ops/inventory/movements${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );

export const fetchInventoryBalances = (
  periodId: string,
  branchId?: string,
  filters?: { warehouseId?: string; itemKind?: 'item' | 'product'; onlyNegative?: boolean },
  reqOptions?: { signal?: AbortSignal }
) =>
  opsFetch<{ ok: true; rows: InventoryBalanceRow[]; totalInventoryValueRial: number; negativeCount: number; totalMovements: number }>(
    `/api/erp-ops/inventory/balances${qs({ periodId, ...filters })}`,
    reqOptions?.signal ? { signal: reqOptions.signal } : undefined,
    branchId
  );

export const postInventoryMovementApi = async (periodId: string, payload: Record<string, unknown>, branchId?: string) => {
  const body = { periodId, ...payload };
  try {
    return await opsFetch<{ ok: true; movement: AccInventoryMovement; alreadyExisted: boolean; queuedOffline?: boolean }>(
      `/api/erp-ops/inventory/movements`,
      { method: 'POST', body: JSON.stringify(body) },
      branchId
    );
  } catch (err) {
    if (!isServerUnreachableError(err)) throw err;
    const op = await enqueueOfflineErpOp({
      endpoint: '/api/erp-ops/inventory/movements',
      method: 'POST',
      body,
      branchId,
      periodId,
      docTypeLabel: `گردش انبار (${String(payload.itemName || 'کالا')})`,
      tempPrefix: 'MOV',
    });
    return {
      ok: true as const,
      movement: {
        id: op.id,
        movementNo: op.tempDocNo,
        branchId: op.branchId,
        periodId,
        movementType: (payload.movementType as InventoryMovementType) || 'manual_receipt',
        itemKind: (payload.itemKind as 'item' | 'product') || 'item',
        itemId: String(payload.itemId || ''),
        itemCode: String(payload.itemCode || ''),
        itemName: String(payload.itemName || ''),
        warehouseId: String(payload.warehouseId || '0'),
        warehouseName: String(payload.warehouseName || 'انبار عمومی'),
        effectiveDate: String(payload.effectiveDate || ''),
        qtyDelta: Number(payload.qtyDelta || 0),
        unit: String(payload.unit || ''),
        conversionFactor: 1,
        status: 'posted',
        unitCostRial: Number(payload.unitCostRial || 0),
        totalCostRial: Math.round(Math.abs(Number(payload.qtyDelta || 0)) * Number(payload.unitCostRial || 0)),
        valuationMethod: 'weighted_avg',
        runningQtyAfter: 0,
        runningAvgCostAfter: Number(payload.unitCostRial || 0),
        isNegativeOverride: false,
        sourceType: 'offline_queue',
        sourceId: op.id,
        sourceKey: op.idempotencyKey,
        journalVoucherId: null,
        journalVoucherNo: null,
        reason: `${String(payload.reason || '')} [در صف آفلاین]`.trim(),
        createdBy: 'offline',
        approvedBy: null,
        createdAt: op.createdAt,
      } as unknown as AccInventoryMovement,
      alreadyExisted: false,
      queuedOffline: true,
    };
  }
};

export const postWarehouseTransferApi = async (periodId: string, payload: Record<string, unknown>, branchId?: string) => {
  const body = { periodId, ...payload };
  try {
    return await opsFetch<{ ok: true; outMovement: AccInventoryMovement; inMovement: AccInventoryMovement; queuedOffline?: boolean }>(
      `/api/erp-ops/inventory/transfer`,
      { method: 'POST', body: JSON.stringify(body) },
      branchId
    );
  } catch (err) {
    if (!isServerUnreachableError(err)) throw err;
    const op = await enqueueOfflineErpOp({
      endpoint: '/api/erp-ops/inventory/transfer',
      method: 'POST',
      body,
      branchId,
      periodId,
      docTypeLabel: `انتقال بین انبار (${String(payload.itemName || 'کالا')})`,
      tempPrefix: 'TRF',
    });
    const baseMov = {
      id: op.id,
      movementNo: op.tempDocNo,
      branchId: op.branchId,
      periodId,
      itemKind: (payload.itemKind as 'item' | 'product') || 'item',
      itemId: String(payload.itemId || ''),
      itemCode: String(payload.itemCode || ''),
      itemName: String(payload.itemName || ''),
      effectiveDate: String(payload.effectiveDate || ''),
      unit: String(payload.unit || ''),
      conversionFactor: 1,
      status: 'posted',
      unitCostRial: Number(payload.unitCostRial || 0),
      totalCostRial: 0,
      valuationMethod: 'weighted_avg' as const,
      runningQtyAfter: 0,
      runningAvgCostAfter: 0,
      isNegativeOverride: false,
      sourceType: 'offline_queue',
      sourceId: op.id,
      sourceKey: op.idempotencyKey,
      journalVoucherId: null,
      journalVoucherNo: null,
      reason: `${String(payload.reason || '')} [در صف آفلاین]`.trim(),
      createdBy: 'offline',
      approvedBy: null,
      createdAt: op.createdAt,
    };
    return {
      ok: true as const,
      outMovement: { ...baseMov, movementType: 'transfer_out', warehouseId: String(payload.fromWarehouseId || '0'), warehouseName: String(payload.fromWarehouseName || ''), qtyDelta: -Math.abs(Number(payload.qty || 0)) } as unknown as AccInventoryMovement,
      inMovement: { ...baseMov, id: `${op.id}-in`, movementType: 'transfer_in', warehouseId: String(payload.toWarehouseId || '0'), warehouseName: String(payload.toWarehouseName || ''), qtyDelta: Math.abs(Number(payload.qty || 0)) } as unknown as AccInventoryMovement,
      queuedOffline: true,
    };
  }
};

export const postStockCountAdjustApi = (periodId: string, payload: Record<string, unknown>, branchId?: string) =>
  opsFetch<{ ok: true; movement: AccInventoryMovement | null; deltaQty: number; alreadyExisted: boolean }>(
    `/api/erp-ops/inventory/stock-count-adjust`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

// Waste & Surplus
export const fetchWasteSurplusData = (
  periodId: string,
  branchId?: string,
  filters?: { category?: WasteSurplusCategory; status?: string }
) =>
  opsFetch<{ ok: true; entries: AccWasteSurplusEntry[]; reconciliation: any }>(
    `/api/erp-ops/waste-surplus${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );

export const createWasteSurplusApi = async (periodId: string, payload: Record<string, unknown>, branchId?: string) => {
  const body = { periodId, ...payload };
  try {
    return await opsFetch<{ ok: true; entry: AccWasteSurplusEntry; alreadyExisted: boolean; queuedOffline?: boolean }>(
      `/api/erp-ops/waste-surplus`,
      { method: 'POST', body: JSON.stringify(body) },
      branchId
    );
  } catch (err) {
    if (!isServerUnreachableError(err)) throw err;
    const op = await enqueueOfflineErpOp({
      endpoint: '/api/erp-ops/waste-surplus',
      method: 'POST',
      body,
      branchId,
      periodId,
      docTypeLabel: `ضایعات/مازاد (${String(payload.itemName || 'کالا')})`,
      tempPrefix: 'WSP',
    });
    return {
      ok: true as const,
      entry: {
        id: op.id,
        docNo: op.tempDocNo,
        branchId: op.branchId,
        periodId,
        category: (payload.category as WasteSurplusCategory) || 'normal_waste',
        disposition: (payload.disposition as any) || 'discarded',
        itemKind: (payload.itemKind as 'item' | 'product') || 'product',
        itemId: String(payload.itemId || ''),
        itemCode: String(payload.itemCode || ''),
        itemName: String(payload.itemName || ''),
        warehouseId: String(payload.warehouseId || '0'),
        effectiveDate: String(payload.effectiveDate || ''),
        qty: Number(payload.qty || 0),
        unit: String(payload.unit || ''),
        unitCostRial: Number(payload.unitCostRial || 0),
        totalValueRial: Math.round(Number(payload.qty || 0) * Number(payload.unitCostRial || 0)),
        valuationMethod: 'weighted_avg',
        expectedRecoveryRial: Number(payload.expectedRecoveryRial || 0),
        netLossRial: Math.round(Number(payload.qty || 0) * Number(payload.unitCostRial || 0)),
        reason: `${String(payload.reasonText || payload.reason || '')} [در صف آفلاین]`.trim(),
        sourceKey: op.idempotencyKey,
        status: 'draft',
        inventoryMovementId: null,
        journalVoucherId: null,
        journalVoucherNo: null,
        recordedBy: 'offline',
        approvedBy: null,
        approvedAt: null,
        createdAt: op.createdAt,
      } as unknown as AccWasteSurplusEntry,
      alreadyExisted: false,
      queuedOffline: true,
    };
  }
};

export const approveWasteSurplusApi = (periodId: string, entryId: string, branchId?: string) =>
  opsFetch<{ ok: true; entry: AccWasteSurplusEntry }>(
    `/api/erp-ops/waste-surplus/${encodeURIComponent(entryId)}/approve`,
    { method: 'POST', body: JSON.stringify({ periodId }) },
    branchId
  );

export const reverseWasteSurplusApi = (
  periodId: string,
  entryId: string,
  reason: string,
  branchId?: string
) =>
  opsFetch<{ ok: true; entry: AccWasteSurplusEntry }>(
    `/api/erp-ops/waste-surplus/${encodeURIComponent(entryId)}/reverse`,
    { method: 'POST', body: JSON.stringify({ periodId, reason }) },
    branchId
  );

export const fetchWasteSaleInvoices = (periodId: string, branchId?: string) =>
  opsFetch<{ ok: true; invoices: WasteSaleInvoice[] }>(
    `/api/erp-ops/waste-sales${qs({ periodId })}`,
    undefined,
    branchId
  );

export const createWasteSaleInvoiceApi = async (
  periodId: string,
  payload: Record<string, unknown>,
  branchId?: string
) => {
  const body = { periodId, ...payload };
  try {
    return await opsFetch<{ ok: true; invoice: WasteSaleInvoice; queuedOffline?: boolean }>(
      `/api/erp-ops/waste-sales`,
      { method: 'POST', body: JSON.stringify(body) },
      branchId
    );
  } catch (err) {
    if (!isServerUnreachableError(err)) throw err;
    const op = await enqueueOfflineErpOp({
      endpoint: '/api/erp-ops/waste-sales',
      method: 'POST',
      body,
      branchId,
      periodId,
      docTypeLabel: `فاکتور فروش ضایعات (${String(payload.customerName || 'خریدار')})`,
      tempPrefix: 'WSL',
    });
    return {
      ok: true as const,
      invoice: {
        id: op.id,
        invoiceNo: op.tempDocNo,
        branchId: op.branchId,
        periodId,
        saleDate: String(payload.saleDate || ''),
        customerId: (payload.customerId as string) || null,
        customerName: String(payload.customerName || ''),
        customerPhone: (payload.customerPhone as string) || null,
        warehouseId: String(payload.warehouseId || '0'),
        warehouseName: String(payload.warehouseName || 'انبار عمومی'),
        paymentMethod: (payload.paymentMethod as any) || 'cash',
        lines: [],
        grossTotalRial: 0,
        discountTotalRial: 0,
        netBeforeVatRial: 0,
        vatTotalRial: 0,
        payableTotalRial: 0,
        totalCogsRial: 0,
        grossProfitRial: 0,
        status: 'finalized',
        notes: `${String(payload.notes || '')} [در صف آفلاین]`.trim(),
        createdBy: 'offline',
        createdAt: op.createdAt,
      } as WasteSaleInvoice,
      queuedOffline: true,
    };
  }
};

export const reverseWasteSaleInvoiceApi = (
  periodId: string,
  invoiceId: string,
  reason: string,
  branchId?: string
) =>
  opsFetch<{ ok: true; invoice: WasteSaleInvoice }>(
    `/api/erp-ops/waste-sales/${encodeURIComponent(invoiceId)}/reverse`,
    { method: 'POST', body: JSON.stringify({ periodId, reason }) },
    branchId
  );

// Daily Provisional COGS Ledger & Monthly Consolidated Closeout
export const fetchDailyCogsLedger = (
  periodId: string,
  branchId?: string,
  filters?: { jalaliYear?: number; jalaliMonth?: number; costingStatus?: string }
) =>
  opsFetch<{ ok: true; entries: import('../shared/erpOperations').DailyCogsLedgerEntry[] }>(
    `/api/erp-ops/cogs/daily-ledger${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );

export const fetchMonthlyCogsCloseouts = (periodId: string, branchId?: string) =>
  opsFetch<{ ok: true; closeouts: import('../shared/erpOperations').MonthlyCogsCloseoutRecord[] }>(
    `/api/erp-ops/cogs/monthly-closeouts${qs({ periodId })}`,
    undefined,
    branchId
  );

export const executeMonthlyCogsCloseoutApi = (
  periodId: string,
  payload: Record<string, unknown>,
  branchId?: string
) =>
  opsFetch<{ ok: true; closeout: import('../shared/erpOperations').MonthlyCogsCloseoutRecord }>(
    `/api/erp-ops/cogs/monthly-close`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const reverseMonthlyCogsCloseoutApi = (
  periodId: string,
  closeoutId: string,
  reason: string,
  branchId?: string
) =>
  opsFetch<{ ok: true; closeout: import('../shared/erpOperations').MonthlyCogsCloseoutRecord }>(
    `/api/erp-ops/cogs/monthly-closeouts/${encodeURIComponent(closeoutId)}/reverse`,
    { method: 'POST', body: JSON.stringify({ periodId, reason }) },
    branchId
  );

// Item <-> Sub-Item Conversion Audit
export const fetchItemConversionAudits = (periodId: string, branchId?: string) =>
  opsFetch<{ ok: true; audits: import('../types').ItemConversionAuditRecord[] }>(
    `/api/erp-ops/items/conversion-audit${qs({ periodId })}`,
    undefined,
    branchId
  );

export const recordItemConversionAuditApi = (
  periodId: string,
  payload: Record<string, unknown>,
  branchId?: string
) =>
  opsFetch<{ ok: true; audit: import('../types').ItemConversionAuditRecord }>(
    `/api/erp-ops/items/conversion-audit`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

// Fast POS & Shifts
export const fetchPosShifts = (periodId: string, branchId?: string) =>
  opsFetch<{ ok: true; shifts: PosShiftRecord[] }>(
    `/api/erp-ops/pos/shifts${qs({ periodId })}`,
    undefined,
    branchId
  );

export const openPosShiftApi = (periodId: string, payload: Record<string, unknown>, branchId?: string) =>
  opsFetch<{ ok: true; shift: PosShiftRecord }>(
    `/api/erp-ops/pos/shifts/open`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const recordShiftCashPayoutApi = (
  periodId: string,
  shiftId: string,
  payload: { amountRial: number; reason: string; recipientName?: string; payoutDate?: string },
  branchId?: string
) =>
  opsFetch<{ ok: true; shift: PosShiftRecord }>(
    `/api/erp-ops/pos/shifts/${encodeURIComponent(shiftId)}/payout`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const closePosShiftApi = (
  periodId: string,
  shiftId: string,
  payload: { countedCashRial: number; handedOverCashRial: number; notes?: string },
  branchId?: string
) =>
  opsFetch<{ ok: true; shift: PosShiftRecord }>(
    `/api/erp-ops/pos/shifts/${encodeURIComponent(shiftId)}/close`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const fetchPosQuickItems = (branchId?: string) =>
  opsFetch<{ ok: true; items: PosQuickItemConfig[] }>(`/api/erp-ops/pos/quick-items`, undefined, branchId);

export const savePosQuickItemsApi = (
  items: Array<{ productId: string; sortOrder: number; isPinned: boolean }>,
  branchId?: string
) =>
  opsFetch<{ ok: true; items: PosQuickItemConfig[] }>(
    `/api/erp-ops/pos/quick-items`,
    { method: 'POST', body: JSON.stringify({ items }) },
    branchId
  );

type PosInvoicesPageResponse = {
  ok: true;
  invoices: PosInvoiceRecord[];
  totalCount?: number;
  page?: number;
  pageSize?: number;
};

const POS_INVOICES_CACHE_TTL_MS = 45_000;
const POS_INVOICES_CACHE_MAX = 40;
const posInvoicesCache = new Map<string, { expiresAt: number; data: PosInvoicesPageResponse }>();

export function invalidatePosInvoicesCache(): void {
  posInvoicesCache.clear();
}

export const fetchPosInvoices = async (
  periodId: string,
  branchId?: string,
  filters?: {
    status?: string;
    sourceSystem?: string;
    shiftId?: string;
    saleDate?: string;
    fromDate?: string;
    toDate?: string;
    month?: string;
    year?: number | string;
    search?: string;
    page?: number;
    pageSize?: number;
    unlimited?: boolean;
    summaryOnly?: boolean;
    skipCount?: boolean;
  },
  options?: { signal?: AbortSignal; bypassCache?: boolean }
): Promise<PosInvoicesPageResponse> => {
  const queryStr = qs({ periodId, ...filters });
  const cacheKey = `${branchId || getSyncBranchId()}::${queryStr}`;
  const canUseCache = !options?.bypassCache && !filters?.unlimited;

  if (canUseCache) {
    const cached = posInvoicesCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    if (cached) posInvoicesCache.delete(cacheKey);
  }

  const data = await opsFetch<PosInvoicesPageResponse>(
    `/api/erp-ops/pos/invoices${queryStr}`,
    options?.signal ? { signal: options.signal } : undefined,
    branchId
  );

  if (canUseCache && !options?.signal?.aborted) {
    if (posInvoicesCache.size >= POS_INVOICES_CACHE_MAX) {
      const oldestKey = posInvoicesCache.keys().next().value;
      if (oldestKey) posInvoicesCache.delete(oldestKey);
    }
    posInvoicesCache.set(cacheKey, {
      expiresAt: Date.now() + POS_INVOICES_CACHE_TTL_MS,
      data,
    });
  }

  return data;
};

export const fetchPosInvoiceById = (
  periodId: string,
  invoiceId: string,
  branchId?: string,
  options?: { signal?: AbortSignal }
) =>
  opsFetch<{ ok: true; invoice: PosInvoiceRecord }>(
    `/api/erp-ops/pos/invoices/${encodeURIComponent(invoiceId)}${qs({ periodId })}`,
    options?.signal ? { signal: options.signal } : undefined,
    branchId
  );

export const suspendPosInvoiceApi = async (periodId: string, payload: Record<string, unknown>, branchId?: string) => {
  const res = await opsFetch<{ ok: true; invoice: PosInvoiceRecord }>(
    `/api/erp-ops/pos/invoices/suspend`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );
  invalidatePosInvoicesCache();
  return res;
};

export const finalizePosInvoiceApi = async (periodId: string, payload: Record<string, unknown>, branchId?: string) => {
  const body = { periodId, ...payload };
  try {
    const res = await opsFetch<{ ok: true; invoice: PosInvoiceRecord; alreadyExisted: boolean; queuedOffline?: boolean }>(
      `/api/erp-ops/pos/invoices/finalize`,
      { method: 'POST', body: JSON.stringify(body) },
      branchId
    );
    invalidatePosInvoicesCache();
    return res;
  } catch (err) {
    if (!isServerUnreachableError(err)) throw err;
    const op = await enqueueOfflineErpOp({
      endpoint: '/api/erp-ops/pos/invoices/finalize',
      method: 'POST',
      body,
      branchId,
      periodId,
      docTypeLabel: `فاکتور فروش سریع POS (${String(payload.customerName || 'مشتری حضوری')})`,
      tempPrefix: 'POS',
    });
    const rawLines = Array.isArray(payload.lines) ? (payload.lines as any[]) : [];
    const gross = rawLines.reduce((s, l) => s + Number(l.qty || 0) * Number(l.unitPriceRial || 0), 0);
    const synthetic = {
      id: op.id,
      invoiceNo: op.tempDocNo,
      branchId: op.branchId,
      periodId,
      shiftId: String(payload.shiftId || ''),
      invoiceDate: String(payload.invoiceDate || ''),
      status: 'finalized',
      customerId: (payload.customerId as string | null) || null,
      customerName: String(payload.customerName || 'مشتری حضوری'),
      lines: rawLines,
      payments: Array.isArray(payload.payments) ? payload.payments : [],
      grossTotalRial: Math.round(gross),
      discountTotalRial: Number(payload.invoiceDiscountRial || 0),
      vatTotalRial: 0,
      netTotalRial: Math.max(0, Math.round(gross - Number(payload.invoiceDiscountRial || 0))),
      paidTotalRial: Math.max(0, Math.round(gross - Number(payload.invoiceDiscountRial || 0))),
      changeDueRial: 0,
      notes: `${String(payload.notes || '')} [ثبت آفلاین — در انتظار دریافت شماره رسمی]`.trim(),
      createdBy: 'offline',
      createdAt: op.createdAt,
    } as unknown as PosInvoiceRecord;
    return { ok: true as const, invoice: synthetic, alreadyExisted: false, queuedOffline: true };
  }
};

export const reversePosInvoiceApi = async (
  periodId: string,
  invoiceId: string,
  payload: {
    action: 'void' | 'return';
    returnMode?: 'full' | 'partial';
    reason: string;
    reversalDate?: string;
    isDamagedWaste?: boolean;
    refundMethod?: 'cash' | 'bank_transfer' | 'pos' | 'credit_note';
    returnLines?: Array<{ lineId: string; qty: number; isDamagedWaste?: boolean }>;
  },
  branchId?: string
) => {
  const res = await opsFetch<{ ok: true; invoice: PosInvoiceRecord; childReturnInvoice?: PosInvoiceRecord }>(
    `/api/erp-ops/pos/invoices/${encodeURIComponent(invoiceId)}/reverse`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );
  invalidatePosInvoicesCache();
  return res;
};

export const postInvoiceWarehouseCogsApi = async (
  periodId: string,
  invoiceId: string,
  payload: { warehouseId?: string; allowNegativeOverride?: boolean; postCogsGlVoucher?: boolean },
  branchId?: string
) => {
  const res = await opsFetch<{ ok: true; invoice: PosInvoiceRecord; movementIds: string[]; cogsVoucherNo: string | null }>(
    `/api/erp-ops/pos/invoices/${encodeURIComponent(invoiceId)}/post-warehouse-cogs`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );
  invalidatePosInvoicesCache();
  return res;
};

export const postInvoiceSaleVoucherApi = async (
  periodId: string,
  invoiceId: string,
  branchId?: string
) => {
  const res = await opsFetch<{ ok: true; invoice: PosInvoiceRecord; saleVoucherId: string; saleVoucherNo: string }>(
    `/api/erp-ops/pos/invoices/${encodeURIComponent(invoiceId)}/post-sale-voucher`,
    { method: 'POST', body: JSON.stringify({ periodId }) },
    branchId
  );
  invalidatePosInvoicesCache();
  return res;
};

export const linkInvoiceTreasuryReceiptApi = async (
  periodId: string,
  invoiceId: string,
  payload: { treasuryReceiptId: string | null; treasuryReceiptNo?: string | null },
  branchId?: string
) => {
  const res = await opsFetch<{ ok: true; invoice: PosInvoiceRecord }>(
    `/api/erp-ops/pos/invoices/${encodeURIComponent(invoiceId)}/link-receipt`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );
  invalidatePosInvoicesCache();
  return res;
};

export const rebuildUnifiedSalesProjectionsApi = async (
  periodId: string,
  branchId?: string
) => {
  const res = await opsFetch<{
    ok: true;
    salesTransactionsCount: number;
    productSalesCount: number;
    invoiceCount: number;
    linkedReceiptsCount?: number;
    syncedOnlineCount?: number;
  }>(
    `/api/erp-ops/pos/invoices/rebuild-projections`,
    { method: 'POST', body: JSON.stringify({ periodId }) },
    branchId
  );
  invalidatePosInvoicesCache();
  return res;
};

export const fetchPosProductSalesProjection = (
  periodId: string,
  branchId?: string,
  options?: { persist?: boolean; signal?: AbortSignal }
) =>
  opsFetch<{
    ok: true;
    productSales: import('../types').ProductSale[];
    invoiceCount: number;
    persisted: boolean;
  }>(
    `/api/erp-ops/pos/product-sales-projection${qs({ periodId, persist: options?.persist ? '1' : undefined })}`,
    options?.signal ? { signal: options.signal } : undefined,
    branchId
  );

export const fetchPosSalesTransactionsProjection = (
  periodId: string,
  branchId?: string,
  filters?: { year?: number; month?: number | 'ALL' },
  options?: { signal?: AbortSignal }
) =>
  opsFetch<{
    ok: true;
    salesTransactions: import('../types').SalesTransaction[];
    invoiceCount: number;
    truncated: boolean;
  }>(
    `/api/erp-ops/pos/sales-transactions-projection${qs({
      periodId,
      year: filters?.year,
      month: filters?.month,
    })}`,
    options?.signal ? { signal: options.signal } : undefined,
    branchId
  );

export const fetchPosReports = (
  periodId: string,
  branchId?: string,
  filters?: { fromDate?: string; toDate?: string; month?: string },
  options?: { signal?: AbortSignal }
) =>
  opsFetch<{ ok: true; report: any }>(
    `/api/erp-ops/pos/reports${qs({ periodId, ...filters })}`,
    options?.signal ? { signal: options.signal } : undefined,
    branchId
  );

// Comprehensive Same-Basis Reconciliation & Review Status
export const fetchComprehensiveReconciliation = (
  periodId: string,
  erpSnapshot: Record<string, unknown>,
  branchId?: string
) =>
  opsFetch<{ ok: true; report: any }>(
    `/api/erp-ops/reconciliation/comprehensive`,
    { method: 'POST', body: JSON.stringify({ periodId, erpSnapshot }) },
    branchId
  );

export const saveReconciliationReviewApi = (
  periodId: string,
  payload: { checkKey: string; reviewStatus: ReconciliationReviewStatus; note?: string | null },
  branchId?: string
) =>
  opsFetch<{ ok: true; review: ReconciliationReviewRecord }>(
    `/api/erp-ops/reconciliation/review`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );
