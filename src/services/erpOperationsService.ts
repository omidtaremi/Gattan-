/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Typed Frontend Client for ERP Operations Core (`/api/erp-ops/*`).
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import type {
  AccInventoryMovement,
  AccInventorySettings,
  AccPayrollSettlementLink,
  AccVatChangeAuditEntry,
  AccVatItemRule,
  AccWasteSurplusEntry,
  InventoryBalanceRow,
  InventoryMovementType,
  PayrollSettlementCategory,
  PosInvoiceRecord,
  PosQuickItemConfig,
  PosShiftRecord,
  SamanCoaReferenceEntry,
  VatItemStatus,
  VatRuleTargetType,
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

// VAT Rules & Audit
export const fetchVatItemRules = (periodId: string, branchId?: string, filters?: { targetType?: VatRuleTargetType; vatStatus?: VatItemStatus; search?: string }) =>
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

// Saman Reference CoA
export const fetchSamanCoaReference = (
  params: { sourceTable?: string; goroohCode?: string; search?: string; page?: number; pageSize?: number },
  branchId?: string
) =>
  opsFetch<{
    ok: true;
    items: SamanCoaReferenceEntry[];
    total: number;
    page: number;
    pageSize: number;
    goroohList: string[];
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
  }>,
  installationId = 'default',
  branchId?: string
) =>
  opsFetch<{ ok: true; upserted: number }>(
    `/api/erp-ops/saman-coa/import`,
    { method: 'POST', body: JSON.stringify({ installationId, entries }) },
    branchId
  );

// Payroll Settlements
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
  filters?: { warehouseId?: string; itemKind?: 'item' | 'product'; onlyNegative?: boolean }
) =>
  opsFetch<{ ok: true; rows: InventoryBalanceRow[]; totalInventoryValueRial: number; negativeCount: number; totalMovements: number }>(
    `/api/erp-ops/inventory/balances${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );

export const postInventoryMovementApi = (periodId: string, payload: Record<string, unknown>, branchId?: string) =>
  opsFetch<{ ok: true; movement: AccInventoryMovement; alreadyExisted: boolean }>(
    `/api/erp-ops/inventory/movements`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const postWarehouseTransferApi = (periodId: string, payload: Record<string, unknown>, branchId?: string) =>
  opsFetch<{ ok: true; outMovement: AccInventoryMovement; inMovement: AccInventoryMovement }>(
    `/api/erp-ops/inventory/transfer`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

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

export const createWasteSurplusApi = (periodId: string, payload: Record<string, unknown>, branchId?: string) =>
  opsFetch<{ ok: true; entry: AccWasteSurplusEntry; alreadyExisted: boolean }>(
    `/api/erp-ops/waste-surplus`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const approveWasteSurplusApi = (periodId: string, entryId: string, branchId?: string) =>
  opsFetch<{ ok: true; entry: AccWasteSurplusEntry }>(
    `/api/erp-ops/waste-surplus/${encodeURIComponent(entryId)}/approve`,
    { method: 'POST', body: JSON.stringify({ periodId }) },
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

export const closePosShiftApi = (periodId: string, shiftId: string, payload: { countedCashRial: number; handedOverCashRial: number; notes?: string }, branchId?: string) =>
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

export const fetchPosInvoices = (
  periodId: string,
  branchId?: string,
  filters?: { status?: string; shiftId?: string; saleDate?: string; search?: string }
) =>
  opsFetch<{ ok: true; invoices: PosInvoiceRecord[] }>(
    `/api/erp-ops/pos/invoices${qs({ periodId, ...filters })}`,
    undefined,
    branchId
  );

export const suspendPosInvoiceApi = (periodId: string, payload: Record<string, unknown>, branchId?: string) =>
  opsFetch<{ ok: true; invoice: PosInvoiceRecord }>(
    `/api/erp-ops/pos/invoices/suspend`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const finalizePosInvoiceApi = (periodId: string, payload: Record<string, unknown>, branchId?: string) =>
  opsFetch<{ ok: true; invoice: PosInvoiceRecord; alreadyExisted: boolean }>(
    `/api/erp-ops/pos/invoices/finalize`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const reversePosInvoiceApi = (
  periodId: string,
  invoiceId: string,
  payload: { action: 'void' | 'return'; reason: string; reversalDate?: string; isDamagedWaste?: boolean },
  branchId?: string
) =>
  opsFetch<{ ok: true; invoice: PosInvoiceRecord }>(
    `/api/erp-ops/pos/invoices/${encodeURIComponent(invoiceId)}/reverse`,
    { method: 'POST', body: JSON.stringify({ periodId, ...payload }) },
    branchId
  );

export const fetchPosReports = (periodId: string, branchId?: string) =>
  opsFetch<{ ok: true; report: any }>(`/api/erp-ops/pos/reports${qs({ periodId })}`, undefined, branchId);

// Comprehensive Same-Basis Reconciliation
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
