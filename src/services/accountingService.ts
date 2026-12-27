/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Frontend API Service for ERP Double-Entry Accounting Core & Real Expense Ledger.
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import type {
  AccAccount,
  AccAuditLogEntry,
  AccAuthoritativeSource,
  AccDataMappingMatrixRow,
  AccDocumentFamily,
  AccDuplicateCandidate,
  AccExpensePaymentMode,
  AccExpenseStatus,
  AccExpenseVoucher,
  AccExternalAccountMapping,
  AccHistoryTransferMode,
  AccJournalVoucher,
  AccPeriodControl,
  AccSourceOwnershipRule,
  AccSourceSystem,
  AccSubledger,
  AccSubledgerType,
  AccTransferMode,
  AccVoucherStatus,
  AccVoucherType,
  AccountCategory,
  AccountLevel,
  AccountNature,
  IntentionallyExcludedItem,
  AccBridgeKey,
  AccDepreciationRun,
  AccExternalPostLink,
  AccFixedAsset,
  AccSubsystemBridgeConfig,
  AccTaxSettings,
} from '../shared/accounting';

function buildHeaders(branchId?: string, withJson = false): Record<string, string> {
  const token = getAuthToken();
  const resolvedBranch = branchId || getSyncBranchId();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (resolvedBranch) headers['X-Branch-Id'] = resolvedBranch;
  if (withJson) headers['Content-Type'] = 'application/json';
  return headers;
}

async function apiFetch<T>(
  url: string,
  options: { method?: string; body?: unknown; branchId?: string; signal?: AbortSignal } = {}
): Promise<T> {
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers: buildHeaders(options.branchId, options.body !== undefined),
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
  const data = await res.json().catch(() => ({ ok: false, error: 'پاسخ نامعتبر از سرور' }));
  if (!res.ok || data?.ok === false) {
    throw new Error(data?.error || `خطای سرور (${res.status})`);
  }
  return data as T;
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      sp.set(k, String(v));
    }
  });
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export interface AccountingOverviewResponse {
  ok: boolean;
  mode: 'postgres' | 'local';
  branchId: string;
  periodId: string;
  counts: {
    accountsTotal: number;
    postableAccounts: number;
    subledgersTotal: number;
    vouchersTotal: number;
    vouchersDraft: number;
    vouchersPending: number;
    vouchersPosted: number;
    vouchersReversed: number;
    unbalancedVouchers: number;
    expensesTotal: number;
    expensesPending: number;
    expensesNetTotal: number;
    expensesRemainingTotal: number;
    mappingApproved: number;
    mappingPending: number;
    ownershipApproved: number;
    ownershipTotal: number;
  };
  trialBalance: {
    totalDebit: number;
    totalCredit: number;
    isBalanced: boolean;
  };
  periodControl: AccPeriodControl;
}

export async function fetchAccountingOverview(periodId: string, branchId?: string) {
  return apiFetch<AccountingOverviewResponse>(
    `/api/accounting/overview${qs({ periodId })}`,
    { branchId }
  );
}

export async function fetchAccountingAuditLogs(periodId?: string, branchId?: string, limit = 120) {
  return apiFetch<{ ok: boolean; logs: AccAuditLogEntry[] }>(
    `/api/accounting/audit-logs${qs({ periodId, limit })}`,
    { branchId }
  );
}

// ==================== COA & SUBLEDGERS ====================
export async function fetchAccounts(branchId?: string) {
  return apiFetch<{ ok: boolean; accounts: AccAccount[] }>('/api/accounting/accounts', { branchId });
}

export async function seedDefaultCoa(branchId?: string) {
  return apiFetch<{ ok: boolean; inserted: number; total: number; accounts: AccAccount[] }>(
    '/api/accounting/accounts/seed-default',
    { method: 'POST', body: {}, branchId }
  );
}

export async function createSingleStandardAccount(
  code: string,
  includeParents = true,
  branchId?: string
) {
  return apiFetch<{ ok: boolean; created: AccAccount[]; target: AccAccount; accounts: AccAccount[] }>(
    '/api/accounting/accounts/seed-single',
    { method: 'POST', body: { code, includeParents }, branchId }
  );
}

export async function deleteAccountsApi(
  payload: { ids?: string[]; deleteAll?: boolean },
  branchId?: string
) {
  return apiFetch<{
    ok: boolean;
    deletedCount: number;
    skipped: Array<{ id: string; code: string; title: string; reason: string }>;
    accounts: AccAccount[];
  }>('/api/accounting/accounts/delete', {
    method: 'POST',
    body: payload,
    branchId,
  });
}

export async function saveAccount(
  payload: {
    id?: string;
    code: string;
    title: string;
    level: AccountLevel;
    parentId?: string | null;
    category: AccountCategory;
    nature: AccountNature;
    isPostable: boolean;
    requiresSubledger?: boolean;
    allowedSubledgerTypes?: AccSubledgerType[];
    requiresCostCenter?: boolean;
    isActive?: boolean;
    description?: string | null;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; account: AccAccount }>('/api/accounting/accounts', {
    method: 'POST',
    body: payload,
    branchId,
  });
}

export async function fetchSubledgers(type?: AccSubledgerType, branchId?: string) {
  return apiFetch<{ ok: boolean; subledgers: AccSubledger[] }>(
    `/api/accounting/subledgers${qs({ type })}`,
    { branchId }
  );
}

export async function saveSubledger(
  payload: {
    id?: string;
    code: string;
    title: string;
    subledgerType: AccSubledgerType;
    erpEntityType?: string | null;
    erpEntityId?: string | null;
    isActive?: boolean;
    notes?: string | null;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; subledger: AccSubledger }>('/api/accounting/subledgers', {
    method: 'POST',
    body: payload,
    branchId,
  });
}

export async function deleteSubledgersApi(
  payload: { ids?: string[]; deleteAll?: boolean },
  branchId?: string
) {
  return apiFetch<{
    ok: boolean;
    deletedCount: number;
    skipped: Array<{ id: string; code: string; title: string; reason: string }>;
    subledgers: AccSubledger[];
  }>('/api/accounting/subledgers/delete', {
    method: 'POST',
    body: payload,
    branchId,
  });
}

export async function syncErpSubledgers(
  entities: Array<{
    erpEntityType: 'customer' | 'supplier' | 'bank' | 'cash' | 'pos' | 'warehouse';
    erpEntityId: string;
    suggestedCode: string;
    title: string;
  }>,
  branchId?: string
) {
  return apiFetch<{ ok: boolean; created: number; skipped: number; subledgers: AccSubledger[] }>(
    '/api/accounting/subledgers/sync-erp',
    { method: 'POST', body: { entities }, branchId }
  );
}

// ==================== PHASE 0: MAPPING & OWNERSHIP ====================
export async function fetchDataMappingMatrix(periodId: string, branchId?: string) {
  return apiFetch<{
    ok: boolean;
    rows: AccDataMappingMatrixRow[];
    excludedData: IntentionallyExcludedItem[];
  }>(`/api/accounting/mapping-matrix${qs({ periodId })}`, { branchId });
}

export async function saveDataMappingRow(
  periodId: string,
  payload: Partial<AccDataMappingMatrixRow> & { changeSummary?: string },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; row: AccDataMappingMatrixRow }>(
    '/api/accounting/mapping-matrix',
    { method: 'POST', body: { ...payload, periodId }, branchId }
  );
}

export async function fetchSourceOwnershipRules(periodId: string, branchId?: string) {
  return apiFetch<{ ok: boolean; rules: AccSourceOwnershipRule[] }>(
    `/api/accounting/source-ownership${qs({ periodId })}`,
    { branchId }
  );
}

export async function saveSourceOwnershipRuleApi(
  periodId: string,
  payload: {
    documentFamily: AccDocumentFamily;
    authoritativeSource: AccAuthoritativeSource;
    transferMode: AccTransferMode;
    allowSecondaryReconciliation?: boolean;
    allowDualPostingOverride?: boolean;
    status?: 'draft' | 'approved';
    notes?: string | null;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; rule: AccSourceOwnershipRule }>(
    '/api/accounting/source-ownership',
    { method: 'POST', body: { ...payload, periodId }, branchId }
  );
}

export async function fetchExternalAccountMappings(source?: 'saman' | 'sepidar', branchId?: string) {
  return apiFetch<{ ok: boolean; mappings: AccExternalAccountMapping[] }>(
    `/api/accounting/external-mappings${qs({ source })}`,
    { branchId }
  );
}

export async function saveExternalAccountMappingApi(
  payload: {
    id?: string;
    sourceSystem: 'saman' | 'sepidar';
    externalGroupCode?: string | null;
    externalKolCode?: string | null;
    externalMoinCode?: string | null;
    externalTafsiliCode?: string | null;
    externalTitle: string;
    erpAccountId: string | null;
    erpSubledgerId?: string | null;
    mappingStatus?: 'pending_review' | 'approved' | 'disabled';
    notes?: string | null;
    reason?: string;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; mapping: AccExternalAccountMapping }>(
    '/api/accounting/external-mappings',
    { method: 'POST', body: payload, branchId }
  );
}

// ==================== JOURNAL VOUCHERS ====================
export async function fetchJournalVouchers(
  periodId: string,
  filters?: {
    status?: AccVoucherStatus | 'all';
    voucherType?: AccVoucherType | 'all';
    sourceSystem?: AccSourceSystem | 'all';
    dateFrom?: string;
    dateTo?: string;
    search?: string;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; vouchers: AccJournalVoucher[] }>(
    `/api/accounting/vouchers${qs({ periodId, ...filters })}`,
    { branchId }
  );
}

export async function saveJournalVoucherApi(
  periodId: string,
  payload: {
    id?: string;
    voucherDate: string;
    effectiveDate?: string;
    voucherType?: AccVoucherType;
    description: string;
    referenceNo?: string | null;
    attachmentName?: string | null;
    submitForApproval?: boolean;
    lines: Array<{
      accountId: string;
      subledgerId?: string | null;
      costCenter?: string | null;
      projectCode?: string | null;
      description?: string;
      debit: number;
      credit: number;
    }>;
  },
  branchId?: string
) {
  return apiFetch<{
    ok: boolean;
    voucher: AccJournalVoucher;
    duplicateCandidates: AccDuplicateCandidate[];
  }>('/api/accounting/vouchers', {
    method: 'POST',
    body: { ...payload, periodId },
    branchId,
  });
}

export async function submitJournalVoucherApi(periodId: string, id: string, branchId?: string) {
  return apiFetch<{ ok: boolean; voucher: AccJournalVoucher }>(
    `/api/accounting/vouchers/${encodeURIComponent(id)}/submit`,
    { method: 'POST', body: { periodId }, branchId }
  );
}

export async function approveJournalVoucherApi(periodId: string, id: string, branchId?: string) {
  return apiFetch<{ ok: boolean; voucher: AccJournalVoucher }>(
    `/api/accounting/vouchers/${encodeURIComponent(id)}/approve`,
    { method: 'POST', body: { periodId }, branchId }
  );
}

export async function rejectJournalVoucherApi(periodId: string, id: string, reason: string, branchId?: string) {
  return apiFetch<{ ok: boolean; voucher: AccJournalVoucher }>(
    `/api/accounting/vouchers/${encodeURIComponent(id)}/reject`,
    { method: 'POST', body: { periodId, reason }, branchId }
  );
}

export async function voidJournalVoucherApi(periodId: string, id: string, reason: string, branchId?: string) {
  return apiFetch<{ ok: boolean; voucher: AccJournalVoucher }>(
    `/api/accounting/vouchers/${encodeURIComponent(id)}/void`,
    { method: 'POST', body: { periodId, reason }, branchId }
  );
}

export async function reverseJournalVoucherApi(
  periodId: string,
  id: string,
  reason: string,
  reversalDate?: string,
  branchId?: string
) {
  return apiFetch<{ ok: boolean; original: AccJournalVoucher; reversal: AccJournalVoucher }>(
    `/api/accounting/vouchers/${encodeURIComponent(id)}/reverse`,
    { method: 'POST', body: { periodId, reason, reversalDate }, branchId }
  );
}

export async function deleteDraftJournalVoucherApi(
  periodId: string,
  id: string,
  reason?: string,
  branchId?: string
) {
  return apiFetch<{ ok: boolean; deletedId: string; voucherNo: number }>(
    `/api/accounting/vouchers/${encodeURIComponent(id)}${qs({ periodId, reason })}`,
    { method: 'DELETE', body: { periodId, reason }, branchId }
  );
}

export async function bulkProcessJournalVouchersApi(
  periodId: string,
  ids: string[],
  action: 'submit' | 'approve' | 'delete',
  reason?: string,
  branchId?: string
) {
  return apiFetch<{
    ok: boolean;
    report: {
      action: string;
      totalRequested: number;
      succeeded: number;
      failed: number;
      results: Array<{ id: string; docNo?: string; ok: boolean; error?: string }>;
    };
  }>('/api/accounting/vouchers/bulk', {
    method: 'POST',
    body: { periodId, ids, action, reason },
    branchId,
  });
}

// ==================== REPORTS ====================
export async function fetchJournalBook(
  periodId: string,
  filters?: { dateFrom?: string; dateTo?: string; accountId?: string; subledgerId?: string; costCenter?: string; sourceSystem?: string },
  branchId?: string
) {
  return apiFetch<any>(`/api/accounting/reports/journal-book${qs({ periodId, ...filters })}`, { branchId });
}

export async function fetchGeneralLedger(
  periodId: string,
  filters: { accountId?: string; subledgerId?: string; dateFrom?: string; dateTo?: string; costCenter?: string },
  branchId?: string
) {
  return apiFetch<any>(`/api/accounting/reports/general-ledger${qs({ periodId, ...filters })}`, { branchId });
}

export async function fetchTrialBalance(
  periodId: string,
  filters?: { dateFrom?: string; dateTo?: string; costCenter?: string; sourceSystem?: string },
  branchId?: string
) {
  return apiFetch<any>(`/api/accounting/reports/trial-balance${qs({ periodId, ...filters })}`, { branchId });
}

export async function fetchFinancialStatements(
  periodId: string,
  filters?: { dateFrom?: string; dateTo?: string },
  branchId?: string
) {
  return apiFetch<any>(`/api/accounting/reports/financial-statements${qs({ periodId, ...filters })}`, { branchId });
}

export async function fetchCounterpartyReport(
  periodId: string,
  filters?: { subledgerType?: 'customer' | 'supplier' | 'all'; asOfDate?: string },
  branchId?: string
) {
  return apiFetch<any>(`/api/accounting/reports/counterparties${qs({ periodId, ...filters })}`, { branchId });
}

// ==================== PERIOD CONTROL & CLOSING ====================
export async function fetchPeriodCloseChecklist(periodId: string, branchId?: string) {
  return apiFetch<any>(`/api/accounting/period-control${qs({ periodId })}`, { branchId });
}

export async function savePeriodControlApi(
  periodId: string,
  payload: {
    cutoverDate?: string | null;
    historyTransferMode?: AccHistoryTransferMode;
    lockedMonths?: number[];
    strictMakerChecker?: boolean;
    notes?: string | null;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; periodControl: AccPeriodControl }>(
    '/api/accounting/period-control',
    { method: 'POST', body: { ...payload, periodId }, branchId }
  );
}

export async function closePeriodApi(periodId: string, branchId?: string) {
  return apiFetch<{ ok: boolean; periodControl: AccPeriodControl }>(
    '/api/accounting/period-control/close',
    { method: 'POST', body: { periodId }, branchId }
  );
}

export async function reopenPeriodApi(periodId: string, reason: string, branchId?: string) {
  return apiFetch<{ ok: boolean; periodControl: AccPeriodControl }>(
    '/api/accounting/period-control/reopen',
    { method: 'POST', body: { periodId, reason }, branchId }
  );
}

// ==================== PHASE 2: REAL EXPENSE LEDGER ====================
export async function fetchExpenseVouchers(
  periodId: string,
  filters?: { status?: AccExpenseStatus | 'all'; dateFrom?: string; dateTo?: string; search?: string; costCenter?: string; accountId?: string },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; expenses: AccExpenseVoucher[] }>(
    `/api/accounting/expenses${qs({ periodId, ...filters })}`,
    { branchId }
  );
}

export async function previewExpenseVoucherApi(payload: any, branchId?: string) {
  return apiFetch<{ ok: boolean; preview: any }>('/api/accounting/expenses/preview', {
    method: 'POST',
    body: payload,
    branchId,
  });
}

export async function saveExpenseVoucherApi(
  periodId: string,
  payload: {
    id?: string;
    invoiceNo?: string | null;
    expenseDate: string;
    effectiveDate?: string;
    counterpartyType: 'supplier' | 'personnel' | 'other';
    counterpartyId?: string | null;
    counterpartyName: string;
    counterpartySubledgerId?: string | null;
    payableAccountId?: string | null;
    paymentAccountId?: string | null;
    paymentSubledgerId?: string | null;
    taxAccountId?: string | null;
    costCenter?: string | null;
    description: string;
    attachmentName?: string | null;
    paymentMode: AccExpensePaymentMode;
    initialPaidAmount?: number;
    submitForApproval?: boolean;
    lines: Array<{
      accountId: string;
      subledgerId?: string | null;
      costCenter?: string | null;
      description?: string;
      grossAmount: number;
      discountAmount?: number;
      taxAmount?: number;
      ancillaryAmount?: number;
    }>;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; expense: AccExpenseVoucher }>('/api/accounting/expenses', {
    method: 'POST',
    body: { ...payload, periodId },
    branchId,
  });
}

export async function approveExpenseVoucherApi(periodId: string, id: string, branchId?: string) {
  return apiFetch<{ ok: boolean; expense: AccExpenseVoucher; journalVoucher: AccJournalVoucher }>(
    `/api/accounting/expenses/${encodeURIComponent(id)}/approve`,
    { method: 'POST', body: { periodId }, branchId }
  );
}

export async function recordExpensePaymentApi(
  periodId: string,
  id: string,
  payment: {
    paymentDate: string;
    amount: number;
    paymentMethod: 'cash' | 'bank' | 'cheque';
    paymentAccountId: string;
    paymentSubledgerId?: string | null;
    treasuryPaymentId?: string | null;
    referenceNo?: string | null;
    note?: string;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; expense: AccExpenseVoucher; settlementVoucher: AccJournalVoucher }>(
    `/api/accounting/expenses/${encodeURIComponent(id)}/payments`,
    { method: 'POST', body: { ...payment, periodId }, branchId }
  );
}

export async function rejectOrVoidExpenseApi(
  periodId: string,
  id: string,
  action: 'reject' | 'void',
  reason: string,
  branchId?: string
) {
  return apiFetch<{ ok: boolean; expense: AccExpenseVoucher }>(
    `/api/accounting/expenses/${encodeURIComponent(id)}/reject-void`,
    { method: 'POST', body: { periodId, action, reason }, branchId }
  );
}

export async function bulkImportExpensesApi(periodId: string, rows: any[], branchId?: string) {
  return apiFetch<{
    ok: boolean;
    importedCount: number;
    errorCount: number;
    errors: Array<{ rowNumber: number; message: string }>;
    imported: AccExpenseVoucher[];
  }>('/api/accounting/expenses/import', {
    method: 'POST',
    body: { periodId, rows },
    branchId,
  });
}

export async function fetchExpenseReports(
  periodId: string,
  filters?: { status?: AccExpenseStatus | 'all'; dateFrom?: string; dateTo?: string; costCenter?: string },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; report: any }>(
    `/api/accounting/expenses/reports${qs({ periodId, ...filters })}`,
    { branchId }
  );
}

// ==================== STAGE 2 (PHASES 3-8): BRIDGES, ASSETS, TAX & RECONCILIATION ====================

export async function fetchBridgeConfigs(periodId: string, branchId?: string) {
  return apiFetch<{ ok: boolean; configs: AccSubsystemBridgeConfig[] }>(
    `/api/accounting/bridges/configs${qs({ periodId })}`,
    { branchId }
  );
}

export async function saveBridgeConfigApi(
  periodId: string,
  payload: {
    bridgeKey: AccBridgeKey;
    isEnabled: boolean;
    debitAccountId?: string | null;
    creditAccountId?: string | null;
    secondaryAccountId?: string | null;
    tertiaryAccountId?: string | null;
    quaternaryAccountId?: string | null;
    notes?: string | null;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; config: AccSubsystemBridgeConfig }>(
    '/api/accounting/bridges/configs',
    { method: 'POST', body: { ...payload, periodId }, branchId }
  );
}

export async function fetchSamanBridgePreview(periodId: string, branchId?: string) {
  return apiFetch<{
    ok: boolean;
    excludedProductionCount: number;
    ownershipRuleStatus: string;
    vouchers: any[];
  }>(`/api/accounting/bridges/saman/preview${qs({ periodId })}`, { branchId });
}

export async function postSamanVoucherApi(
  periodId: string,
  sanadCode: string,
  options?: { allowRepostAfterReverse?: boolean; repostReason?: string },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; journalVoucherId: string; journalVoucherNo: string; link: AccExternalPostLink }>(
    '/api/accounting/bridges/saman/post',
    { method: 'POST', body: { periodId, sanadCode, ...options }, branchId }
  );
}

export type SepidarGlBridgeKind =
  | 'sepidar_sales'
  | 'sepidar_receipts'
  | 'sepidar_purchases'
  | 'sepidar_payments';

export async function fetchSepidarBridgePreview(
  periodId: string,
  docKind: SepidarGlBridgeKind,
  branchId?: string
) {
  return apiFetch<{
    ok: boolean;
    bridgeEnabled: boolean;
    ownershipAllowed: boolean;
    quarantinedUnknownStatusCount: number;
    candidates: any[];
  }>(`/api/accounting/bridges/sepidar/preview${qs({ periodId, docKind })}`, { branchId });
}

export async function postSepidarDocumentApi(
  periodId: string,
  docKind: SepidarGlBridgeKind,
  sourceId: string,
  options?: { allowRepostAfterReverse?: boolean; repostReason?: string },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; journalVoucherId: string; journalVoucherNo: string; link: AccExternalPostLink }>(
    '/api/accounting/bridges/sepidar/post',
    { method: 'POST', body: { periodId, docKind, sourceId, ...options }, branchId }
  );
}

export async function previewErpBridgeApi(
  periodId: string,
  bridgeKey: AccBridgeKey,
  records: any[],
  branchId?: string
) {
  return apiFetch<{ ok: boolean; bridgeEnabled: boolean; config: AccSubsystemBridgeConfig; items: any[] }>(
    '/api/accounting/bridges/erp/preview',
    { method: 'POST', body: { periodId, bridgeKey, records }, branchId }
  );
}

export async function postErpBridgeBatchApi(
  periodId: string,
  bridgeKey: AccBridgeKey,
  records: any[],
  branchId?: string
) {
  return apiFetch<{
    ok: boolean;
    postedCount: number;
    skippedCount: number;
    errors: Array<{ recordId: string; message: string }>;
    vouchers: Array<{ recordId: string; journalVoucherId: string; journalVoucherNo: string }>;
  }>('/api/accounting/bridges/erp/post', {
    method: 'POST',
    body: { periodId, bridgeKey, records },
    branchId,
  });
}

export interface FixedAssetsQueryFilters {
  categoryId?: string;
  status?: string;
  costScope?: string;
  departmentId?: string;
  search?: string;
}

export async function fetchFixedAssetCategories(branchId?: string) {
  return apiFetch<{ ok: boolean; categories: import('../shared/accounting').AccFixedAssetCategory[] }>(
    '/api/accounting/assets/categories',
    { branchId }
  );
}

export async function saveFixedAssetCategoryApi(payload: any, branchId?: string) {
  return apiFetch<{ ok: boolean; category: import('../shared/accounting').AccFixedAssetCategory }>(
    '/api/accounting/assets/categories',
    { method: 'POST', body: payload, branchId }
  );
}

export async function seedDefaultFixedAssetCategoriesApi(branchId?: string) {
  return apiFetch<{
    ok: boolean;
    categories: import('../shared/accounting').AccFixedAssetCategory[];
    createdCount: number;
  }>('/api/accounting/assets/categories/seed-defaults', { method: 'POST', branchId });
}

export async function suggestNextAssetTagApi(categoryId?: string, branchId?: string) {
  return apiFetch<{ ok: boolean; assetTag: string }>(
    `/api/accounting/assets/suggest-tag${qs({ categoryId })}`,
    { branchId }
  );
}

export async function fetchFixedAssets(branchId?: string, filters?: FixedAssetsQueryFilters) {
  return apiFetch<{ ok: boolean; assets: AccFixedAsset[] }>(
    `/api/accounting/assets${qs({
      categoryId: filters?.categoryId,
      status: filters?.status,
      costScope: filters?.costScope,
      departmentId: filters?.departmentId,
      search: filters?.search,
    })}`,
    { branchId }
  );
}

export async function saveFixedAssetApi(payload: any, branchId?: string) {
  return apiFetch<{ ok: boolean; asset: AccFixedAsset; acquisitionVoucherNo?: string | null }>(
    '/api/accounting/assets',
    {
      method: 'POST',
      body: payload,
      branchId,
    }
  );
}

export async function fetchFixedAssetCard(assetId: string, branchId?: string) {
  return apiFetch<{
    ok: boolean;
    asset: AccFixedAsset;
    category: import('../shared/accounting').AccFixedAssetCategory | null;
    events: import('../shared/accounting').AccFixedAssetEvent[];
    depreciationRuns: AccDepreciationRun[];
    depreciableBase: number;
    netBookValue: number;
    remainingDepreciable: number;
  }>(`/api/accounting/assets/${encodeURIComponent(assetId)}/card`, { branchId });
}

export async function recordAssetImprovementApi(
  assetId: string,
  payload: {
    periodId: string;
    eventDate: string;
    amountRial: number;
    counterpartyAccountId: string;
    newUsefulLifeMonths?: number | null;
    description?: string;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; asset: AccFixedAsset; journalVoucherId: string; journalVoucherNo: string }>(
    `/api/accounting/assets/${encodeURIComponent(assetId)}/improvement`,
    { method: 'POST', body: payload, branchId }
  );
}

export async function transferFixedAssetApi(
  assetId: string,
  payload: {
    eventDate: string;
    costScope: import('../shared/accounting').AccAssetCostScope;
    departmentId?: string | null;
    costAllocations?: import('../shared/accounting').AccAssetCostAllocation[];
    locationText?: string | null;
    description?: string;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; asset: AccFixedAsset }>(
    `/api/accounting/assets/${encodeURIComponent(assetId)}/transfer`,
    { method: 'POST', body: payload, branchId }
  );
}

export async function toggleFixedAssetPauseApi(
  assetId: string,
  payload: { paused: boolean; reason?: string; eventDate?: string },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; asset: AccFixedAsset }>(
    `/api/accounting/assets/${encodeURIComponent(assetId)}/toggle-pause`,
    { method: 'POST', body: payload, branchId }
  );
}

export async function disposeFixedAssetApi(
  assetId: string,
  payload: {
    periodId: string;
    disposalDate: string;
    disposalType: import('../shared/accounting').AccAssetDisposalType;
    proceedsRial?: number;
    proceedsAccountId?: string | null;
    gainAccountId?: string | null;
    lossAccountId?: string | null;
    disposalNotes?: string | null;
  },
  branchId?: string
) {
  return apiFetch<{
    ok: boolean;
    asset: AccFixedAsset;
    journalVoucherId: string;
    journalVoucherNo: string;
    netBookValue: number;
    gainLossRial: number;
  }>(`/api/accounting/assets/${encodeURIComponent(assetId)}/dispose`, {
    method: 'POST',
    body: payload,
    branchId,
  });
}

export async function fetchDepreciationData(
  periodId: string,
  jalaliMonth: number,
  branchId?: string,
  jalaliYear?: number
) {
  return apiFetch<{ ok: boolean; runs: AccDepreciationRun[]; preview: any[] }>(
    `/api/accounting/assets/depreciation${qs({ periodId, jalaliMonth, jalaliYear })}`,
    { branchId }
  );
}

export async function postMonthlyDepreciationApi(
  periodId: string,
  jalaliMonth: number,
  voucherDate: string,
  branchId?: string,
  jalaliYear?: number
) {
  return apiFetch<{
    ok: boolean;
    postedAssets: number;
    totalAmount: number;
    journalVoucherId?: string;
    journalVoucherNo: string;
  }>('/api/accounting/assets/depreciation/post', {
    method: 'POST',
    body: { periodId, jalaliMonth, voucherDate, jalaliYear },
    branchId,
  });
}

export async function reverseDepreciationVoucherApi(
  periodId: string,
  voucherId: string,
  reason: string,
  reversalDate?: string,
  branchId?: string
) {
  return apiFetch<{ ok: boolean; original: AccJournalVoucher; reversal: AccJournalVoucher }>(
    `/api/accounting/assets/depreciation/${encodeURIComponent(voucherId)}/reverse`,
    { method: 'POST', body: { periodId, reason, reversalDate }, branchId }
  );
}

export async function fetchAnnualDepreciationSchedule(
  periodId: string,
  branchId?: string,
  year?: number
) {
  return apiFetch<{
    ok: boolean;
    year: number;
    rows: Array<{
      assetId: string;
      assetTag: string;
      title: string;
      category: string;
      depreciationMethod: string;
      acquisitionDate: string;
      costScope: import('../shared/accounting').AccAssetCostScope;
      departmentId: string | null;
      acquisitionCost: number;
      accumulatedDepreciation: number;
      netBookValue: number;
      months: Array<{ month: number; amount: number; isActual: boolean; voucherNo?: string | null }>;
      annualTotal: number;
    }>;
    monthlyTotals: number[];
    grandTotal: number;
  }>(`/api/accounting/assets/depreciation/schedule${qs({ periodId, year })}`, { branchId });
}

export async function fetchFixedAssetsRegisterReport(
  periodId: string,
  branchId?: string,
  year?: number
) {
  return apiFetch<{
    ok: boolean;
    year: number;
    kpis: {
      totalAssets: number;
      activeAssets: number;
      totalAcquisitionCost: number;
      totalAccumulatedDepreciation: number;
      totalNetBookValue: number;
      periodPostedDepreciation: number;
    };
    assets: Array<
      AccFixedAsset & {
        depreciableBase: number;
        netBookValue: number;
        remainingDepreciable: number;
      }
    >;
    costAllocationSummary: Array<{
      costCenter: string;
      scope: import('../shared/accounting').AccAssetCostScope;
      departmentId: string | null;
      assetCount: number;
      acquisitionCost: number;
      accumulatedDepreciation: number;
      netBookValue: number;
      postedPeriodDepreciation: number;
      projectedMonthlyDepreciation: number;
    }>;
  }>(`/api/accounting/assets/register-report${qs({ periodId, year })}`, { branchId });
}

export async function fetchTaxSummary(
  periodId: string,
  branchId?: string,
  reqOptions?: { signal?: AbortSignal }
) {
  return apiFetch<{
    ok: boolean;
    settings: AccTaxSettings;
    vatInputTotal: number;
    vatOutputTotal: number;
    netVatPayable: number;
    payrollAndWithholdingPayable: number;
    expenseTaxRecorded: number;
  }>(`/api/accounting/tax${qs({ periodId })}`, { branchId, signal: reqOptions?.signal });
}

export async function saveTaxSettingsApi(periodId: string, payload: any, branchId?: string) {
  return apiFetch<{ ok: boolean; settings: AccTaxSettings }>('/api/accounting/tax/settings', {
    method: 'POST',
    body: { ...payload, periodId },
    branchId,
  });
}

export async function fetchReconciliationDashboard(
  periodId: string,
  erpSnapshot: {
    treasuryCashBalance?: number;
    treasuryBankBalance?: number;
    salesTotalRial?: number;
    purchasesTotalRial?: number;
    payrollTotalRial?: number;
  },
  branchId?: string
) {
  return apiFetch<{ ok: boolean; reconciliation: any }>('/api/accounting/reconciliation', {
    method: 'POST',
    body: { periodId, erpSnapshot },
    branchId,
  });
}

