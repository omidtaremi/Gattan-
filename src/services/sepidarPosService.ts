/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Frontend API client for the isolated Sepidar POS (DbDasht_data) integration module.
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import type {
  SepidarAccountReviewReport,
  SepidarAgentCashMapping,
  SepidarAgentReleaseInfo,
  SepidarAgentStockMapping,
  SepidarAgentSummary,
  SepidarAuditLogItem,
  SepidarAutoSyncConfig,
  SepidarAutoSyncRunResult,
  SepidarBackfillRequest,
  SepidarBatchCreateProductsResponse,
  SepidarCashBoxSettingRecord,
  SepidarCheckpointSummary,
  SepidarCustomerOption,
  SepidarCustomerStatementReport,
  SepidarDailyDashboardReport,
  SepidarDocumentTransferPreview,
  SepidarEntityGroup,
  SepidarEntityType,
  SepidarErrorLogItem,
  SepidarImportedDocumentRecord,
  SepidarMappedStatusMeaning,
  SepidarMasterOverrideFields,
  SepidarMonthlyControlFigures,
  SepidarMonthlyReconciliationReport,
  SepidarPeriodPurgeOptions,
  SepidarPeriodPurgePreview,
  SepidarPeriodPurgeResult,
  SepidarPriceHistoryRecord,
  SepidarProductPricingWorkspaceResponse,
  SepidarProductTitleSyncPreview,
  SepidarStagingRecord,
  SepidarStatusCodeGroup,
  SepidarStatusMappingRecord,
  SepidarSyncRunSummary,
  SepidarTransferHistoryItem,
} from '../shared/sepidarPos';

export interface SepidarEntityCountStats {
  total: number;
  pending: number;
  transferred: number;
  needsReview: number;
  minJalaliDate?: string | null;
  maxJalaliDate?: string | null;
  minDocDate?: string | null;
  maxDocDate?: string | null;
}

export interface SepidarOverviewResponse {
  ok: true;
  branchId: string;
  branchName: string;
  agents: SepidarAgentSummary[];
  checkpoints: SepidarCheckpointSummary[];
  countsByStatus: Record<string, number>;
  countsByEntity: Record<string, SepidarEntityCountStats>;
  recentRuns: SepidarSyncRunSummary[];
  unresolvedErrorsCount: number;
  unmappedCodesCount: number;
  serverAgentRelease?: SepidarAgentReleaseInfo | null;
}

export interface SepidarDateFilterParams {
  jalaliDate?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface SepidarErpCandidates {
  products: Array<{
    id: string;
    label: string;
    code?: string;
    accountId?: string;
    barcode?: string;
    periodId?: string;
    periodName?: string;
  }>;
  productCategories?: Array<{
    id: string;
    name: string;
    defaultSupplyType?: 'produced' | 'resale' | 'repackaged';
  }>;
  items: Array<{ id: string; label: string; code?: string; barcode?: string }>;
  customers: Array<{ id: string; label: string; code?: string }>;
  suppliers: Array<{ id: string; label: string }>;
  bankAccounts: Array<{ id: string; label: string }>;
  posTerminals: Array<{ id: string; label: string }>;
  cashDrawers: Array<{ id: string; label: string }>;
  warehouses: Array<{ id: string; label: string }>;
}

export class SepidarApiError extends Error {
  status: number;
  postgresRequired?: boolean;
  constructor(message: string, status: number, postgresRequired?: boolean) {
    super(message);
    this.status = status;
    this.postgresRequired = postgresRequired;
  }
}

async function sepidarFetch<T>(
  path: string,
  options: { method?: string; body?: unknown; branchId?: string } = {}
): Promise<T> {
  const token = getAuthToken();
  const branchId = options.branchId || getSyncBranchId();
  const headers: Record<string, string> = {
    'X-Branch-Id': branchId,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    throw new SepidarApiError(`پاسخ نامعتبر از سرور (HTTP ${res.status})`, res.status);
  }
  if (!res.ok || !json?.ok) {
    throw new SepidarApiError(
      json?.error || `خطای سرور (HTTP ${res.status})`,
      res.status,
      Boolean(json?.postgresRequired)
    );
  }
  return json as T;
}

export async function fetchSepidarOverview(branchId?: string): Promise<SepidarOverviewResponse> {
  return sepidarFetch<SepidarOverviewResponse>('/api/sepidar/overview', { branchId });
}

export async function downloadSepidarAgentPackageZipApi(
  branchId?: string
): Promise<{ filename: string }> {
  const token = getAuthToken();
  const resolvedBranchId = branchId || getSyncBranchId();
  const headers: Record<string, string> = {
    'X-Branch-Id': resolvedBranchId,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch('/api/sepidar/agent-package/download', {
    method: 'GET',
    headers,
  });
  if (!res.ok) {
    let errMsg = `خطا در دانلود بسته سرویس ویندوزی (HTTP ${res.status})`;
    try {
      const json = await res.json();
      if (json?.error) errMsg = String(json.error);
    } catch {
      // ignore non-JSON body
    }
    throw new SepidarApiError(errMsg, res.status);
  }
  const cd = res.headers.get('content-disposition') || '';
  const match = cd.match(/filename="?([^";\r\n]+)"?/i);
  const filename = match?.[1]?.trim() || 'sepidar-agent-windows.zip';
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }
  return { filename };
}

export async function createSepidarAgentApi(params: {
  agentName: string;
  branchId: string;
  branchConfirmed?: boolean;
  sourceDbName?: string;
  syncIntervalSec?: number;
  syncStartDate?: string | null;
  syncEndDate?: string | null;
}): Promise<{ ok: true; agent: SepidarAgentSummary; plainApiKey: string }> {
  return sepidarFetch('/api/sepidar/agents', {
    method: 'POST',
    body: params,
    branchId: params.branchId,
  });
}

export async function rotateSepidarAgentKeyApi(
  agentId: string,
  branchId?: string
): Promise<{ ok: true; agent: SepidarAgentSummary; plainApiKey: string }> {
  return sepidarFetch(`/api/sepidar/agents/${encodeURIComponent(agentId)}/rotate-key`, {
    method: 'POST',
    branchId,
  });
}

export async function updateSepidarAgentApi(
  agentId: string,
  payload: {
    agentName?: string;
    status?: 'active' | 'paused' | 'revoked';
    branchId?: string;
    confirmBranchChange?: boolean;
    syncIntervalSec?: number;
    syncStartDate?: string | null;
    syncEndDate?: string | null;
    resetDocumentCheckpoints?: boolean;
    resetPartyCheckpoint?: boolean;
    resetAllCheckpoints?: boolean;
    resetEntityTypes?: SepidarEntityType[];
    mappedStocks?: SepidarAgentStockMapping[];
    mappedCashes?: SepidarAgentCashMapping[];
    requestManualSync?: boolean;
    autoUpdateEnabled?: boolean;
    requestSelfUpdate?: boolean;
    backfillRequest?: Omit<SepidarBackfillRequest, 'requestedBy' | 'requestedAt' | 'status'> | null;
  },
  branchId?: string
): Promise<{ ok: true; agent: SepidarAgentSummary }> {
  return sepidarFetch(`/api/sepidar/agents/${encodeURIComponent(agentId)}`, {
    method: 'PATCH',
    body: payload,
    branchId,
  });
}

export async function deleteSepidarAgentApi(
  agentId: string,
  branchId?: string
): Promise<{ ok: true; deletedAgentId: string; agentName: string; branchId: string }> {
  return sepidarFetch(`/api/sepidar/agents/${encodeURIComponent(agentId)}`, {
    method: 'DELETE',
    branchId,
  });
}

export async function purgeAndResyncSepidarAgentApi(
  agentId: string,
  payload: {
    includeMasterData: boolean;
    includeImportedDocuments: boolean;
    confirmPurge: boolean;
    confirmImportedDocuments?: boolean;
  },
  branchId?: string
): Promise<{
  ok: true;
  agent: SepidarAgentSummary;
  deletedCounts: {
    stagingDocuments: number;
    stagingMasters: number;
    checkpoints: number;
    importedDocuments: number;
    transferHistory: number;
  };
}> {
  return sepidarFetch(`/api/sepidar/agents/${encodeURIComponent(agentId)}/purge-and-resync`, {
    method: 'POST',
    body: payload,
    branchId,
  });
}

export async function fetchSepidarStagingRecords(params: {
  branchId?: string;
  entityGroup?: SepidarEntityGroup;
  entityType?: SepidarEntityType;
  entityTypes?: SepidarEntityType[];
  sourceIds?: string[];
  matchStatus?: string;
  titleMismatch?: 'mismatch' | 'matched';
  search?: string;
  month?: string;
  jalaliDate?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  ok: true;
  records: SepidarStagingRecord[];
  total: number;
  titleMismatchCount?: number;
  titleSyncEligibleCount?: number;
}> {
  const q = new URLSearchParams();
  if (params.entityGroup) q.set('entityGroup', params.entityGroup);
  if (params.entityType) q.set('entityType', params.entityType);
  if (params.entityTypes && params.entityTypes.length > 0) {
    q.set('entityTypes', params.entityTypes.join(','));
  }
  if (params.sourceIds && params.sourceIds.length > 0) {
    q.set('sourceIds', params.sourceIds.join(','));
  }
  if (params.matchStatus) q.set('matchStatus', params.matchStatus);
  if (params.titleMismatch) q.set('titleMismatch', params.titleMismatch);
  if (params.search) q.set('search', params.search);
  if (params.month) q.set('month', params.month);
  if (params.jalaliDate) q.set('jalaliDate', params.jalaliDate);
  if (params.dateFrom) q.set('dateFrom', params.dateFrom);
  if (params.dateTo) q.set('dateTo', params.dateTo);
  if (typeof params.limit === 'number') q.set('limit', String(params.limit));
  if (typeof params.offset === 'number') q.set('offset', String(params.offset));
  return sepidarFetch(`/api/sepidar/staging?${q.toString()}`, { branchId: params.branchId });
}

export async function recomputeSepidarMatchesApi(
  branchId?: string
): Promise<{
  ok: true;
  updatedMasterCount: number;
  updatedDocCount: number;
  resetInvalidItemLinksCount?: number;
}> {
  return sepidarFetch('/api/sepidar/staging/recompute-matches', {
    method: 'POST',
    branchId,
  });
}

export async function fetchSepidarErpCandidates(
  branchId?: string
): Promise<{ ok: true; candidates: SepidarErpCandidates }> {
  return sepidarFetch('/api/sepidar/erp-candidates', { branchId });
}

export async function applySepidarMasterDecisionApi(params: {
  stagingId: string;
  action: 'approve_create' | 'approve_update' | 'link_existing' | 'reject' | 'reset_to_review';
  erpRecordId?: string;
  erpEntityType?: string;
  rejectReason?: string;
  overrideFields?: SepidarMasterOverrideFields;
  branchId?: string;
}): Promise<{ ok: true; record: SepidarStagingRecord; erpRecordId?: string; message: string }> {
  return sepidarFetch('/api/sepidar/master/decision', {
    method: 'POST',
    body: {
      stagingId: params.stagingId,
      action: params.action,
      erpRecordId: params.erpRecordId,
      erpEntityType: params.erpEntityType,
      rejectReason: params.rejectReason,
      overrideFields: params.overrideFields,
    },
    branchId: params.branchId,
  });
}

export async function applySepidarBatchMasterLinkApi(params: {
  mode: 'selected' | 'all_matched';
  stagingIds?: string[];
  entityType?: SepidarEntityType | '';
  dryRun?: boolean;
  branchId?: string;
}): Promise<{ ok: true; linkedCount: number; skippedCount: number; linkedIds: string[]; dryRun?: boolean }> {
  return sepidarFetch('/api/sepidar/master/batch-link', {
    method: 'POST',
    body: {
      mode: params.mode,
      stagingIds: params.stagingIds,
      entityType: params.entityType || undefined,
      dryRun: params.dryRun || undefined,
    },
    branchId: params.branchId,
  });
}

export async function batchCreateSepidarProductsApi(params: {
  mode: 'selected' | 'all_unmatched';
  stagingIds?: string[];
  dryRun?: boolean;
  onlyActive?: boolean;
  onlySoldInInvoices?: boolean;
  defaultCategoryId?: string;
  autoCreateCategories?: boolean;
  defaultUnitFallback?: 'عدد' | 'کیلو';
  defaultSupplyType?: 'produced' | 'resale' | 'repackaged';
  perItemOverrides?: Record<string, SepidarMasterOverrideFields>;
  branchId?: string;
}): Promise<{ ok: true } & SepidarBatchCreateProductsResponse> {
  return sepidarFetch('/api/sepidar/master/batch-create-products', {
    method: 'POST',
    body: {
      mode: params.mode,
      stagingIds: params.stagingIds,
      dryRun: params.dryRun || undefined,
      onlyActive: params.onlyActive,
      onlySoldInInvoices: params.onlySoldInInvoices,
      defaultCategoryId: params.defaultCategoryId || undefined,
      autoCreateCategories: params.autoCreateCategories,
      defaultUnitFallback: params.defaultUnitFallback,
      defaultSupplyType: params.defaultSupplyType,
      perItemOverrides: params.perItemOverrides,
    },
    branchId: params.branchId,
  });
}

export async function previewSepidarProductTitleSyncApi(params: {
  mode: 'selected' | 'all_mismatched';
  stagingIds?: string[];
  branchId?: string;
}): Promise<{ ok: true; preview: SepidarProductTitleSyncPreview }> {
  return sepidarFetch('/api/sepidar/master/sync-titles/preview', {
    method: 'POST',
    body: {
      mode: params.mode,
      stagingIds: params.stagingIds,
    },
    branchId: params.branchId,
  });
}

export async function applySepidarProductTitleSyncApi(params: {
  mode: 'selected' | 'all_mismatched';
  stagingIds?: string[];
  branchId?: string;
}): Promise<{ ok: true; updatedCount: number; skippedCount: number; updatedProductIds: string[] }> {
  return sepidarFetch('/api/sepidar/master/sync-titles/apply', {
    method: 'POST',
    body: {
      mode: params.mode,
      stagingIds: params.stagingIds,
    },
    branchId: params.branchId,
  });
}

export async function remapSepidarMergedProductsApi(params: {
  survivorProductId: string;
  survivorProductName: string;
  survivorAccountId: string;
  survivorBarcode?: string;
  removedProductIds: string[];
  branchId?: string;
}): Promise<{ ok: true; remappedCount: number; refreshedSurvivorCount: number }> {
  return sepidarFetch('/api/sepidar/products/remap-merged', {
    method: 'POST',
    body: {
      survivorProductId: params.survivorProductId,
      survivorProductName: params.survivorProductName,
      survivorAccountId: params.survivorAccountId,
      survivorBarcode: params.survivorBarcode,
      removedProductIds: params.removedProductIds,
    },
    branchId: params.branchId,
  });
}

export async function previewSepidarDocumentTransferApi(
  stagingIds: string[],
  branchId?: string
): Promise<{ ok: true; preview: SepidarDocumentTransferPreview }> {
  return sepidarFetch('/api/sepidar/documents/preview', {
    method: 'POST',
    body: { stagingIds },
    branchId,
  });
}

export async function approveSepidarDocumentTransferApi(params: {
  stagingIds: string[];
  allowDuplicateWarnings?: boolean;
  notes?: string;
  branchId?: string;
}): Promise<{
  ok: true;
  transferBatchId: string;
  transferredCount: number;
  skippedCount: number;
  totalNetRial: number;
  message: string;
}> {
  return sepidarFetch('/api/sepidar/documents/approve-transfer', {
    method: 'POST',
    body: {
      stagingIds: params.stagingIds,
      allowDuplicateWarnings: params.allowDuplicateWarnings,
      notes: params.notes,
    },
    branchId: params.branchId,
  });
}

export async function rejectSepidarStagingRecordApi(
  stagingId: string,
  reason: string,
  branchId?: string
): Promise<{ ok: true; record: SepidarStagingRecord }> {
  return sepidarFetch(`/api/sepidar/staging/${encodeURIComponent(stagingId)}/reject`, {
    method: 'POST',
    body: { reason },
    branchId,
  });
}

export async function fetchSepidarStatusMappings(
  branchId?: string
): Promise<{ ok: true; mappings: SepidarStatusMappingRecord[] }> {
  return sepidarFetch('/api/sepidar/status-mappings', { branchId });
}

export async function saveSepidarStatusMappingApi(params: {
  codeGroup: SepidarStatusCodeGroup;
  rawCode: string;
  mappedMeaning: SepidarMappedStatusMeaning;
  labelFa?: string;
  isConfirmed: boolean;
  branchId?: string;
}): Promise<{ ok: true; mapping: SepidarStatusMappingRecord }> {
  return sepidarFetch('/api/sepidar/status-mappings', {
    method: 'PUT',
    body: {
      codeGroup: params.codeGroup,
      rawCode: params.rawCode,
      mappedMeaning: params.mappedMeaning,
      labelFa: params.labelFa,
      isConfirmed: params.isConfirmed,
    },
    branchId: params.branchId,
  });
}

export async function fetchSepidarMonthlyReconciliation(
  month?: string,
  branchId?: string,
  dateFilter?: SepidarDateFilterParams
): Promise<{ ok: true; report: SepidarMonthlyReconciliationReport }> {
  const q = new URLSearchParams();
  if (month) q.set('month', month);
  if (dateFilter?.jalaliDate) q.set('jalaliDate', dateFilter.jalaliDate);
  if (dateFilter?.dateFrom) q.set('dateFrom', dateFilter.dateFrom);
  if (dateFilter?.dateTo) q.set('dateTo', dateFilter.dateTo);
  const qs = q.toString();
  return sepidarFetch(`/api/sepidar/monthly-reconciliation${qs ? `?${qs}` : ''}`, { branchId });
}

export async function saveSepidarMonthlyControlFiguresApi(params: {
  jalaliYearMonth: string;
  figures: Partial<SepidarMonthlyControlFigures>;
  branchId?: string;
}): Promise<{ ok: true; report: SepidarMonthlyReconciliationReport }> {
  return sepidarFetch('/api/sepidar/monthly-reconciliation/control', {
    method: 'PUT',
    body: {
      jalaliYearMonth: params.jalaliYearMonth,
      figures: params.figures,
    },
    branchId: params.branchId,
  });
}

export async function fetchSepidarSyncRuns(
  branchId?: string,
  dateFilter?: SepidarDateFilterParams,
  pagination?: { limit?: number; offset?: number }
): Promise<{ ok: true; runs: SepidarSyncRunSummary[]; total: number }> {
  const q = new URLSearchParams();
  if (dateFilter?.jalaliDate) q.set('jalaliDate', dateFilter.jalaliDate);
  if (dateFilter?.dateFrom) q.set('dateFrom', dateFilter.dateFrom);
  if (dateFilter?.dateTo) q.set('dateTo', dateFilter.dateTo);
  if (typeof pagination?.limit === 'number') q.set('limit', String(pagination.limit));
  if (typeof pagination?.offset === 'number') q.set('offset', String(pagination.offset));
  const qs = q.toString();
  return sepidarFetch(`/api/sepidar/sync-runs${qs ? `?${qs}` : ''}`, { branchId });
}

export async function fetchSepidarErrors(
  branchId?: string,
  dateFilter?: SepidarDateFilterParams,
  options?: { limit?: number; offset?: number; search?: string }
): Promise<{ ok: true; errors: SepidarErrorLogItem[]; total: number }> {
  const q = new URLSearchParams();
  if (dateFilter?.jalaliDate) q.set('jalaliDate', dateFilter.jalaliDate);
  if (dateFilter?.dateFrom) q.set('dateFrom', dateFilter.dateFrom);
  if (dateFilter?.dateTo) q.set('dateTo', dateFilter.dateTo);
  if (typeof options?.limit === 'number') q.set('limit', String(options.limit));
  if (typeof options?.offset === 'number') q.set('offset', String(options.offset));
  if (options?.search?.trim()) q.set('search', options.search.trim());
  const qs = q.toString();
  return sepidarFetch(`/api/sepidar/errors${qs ? `?${qs}` : ''}`, { branchId });
}

export async function resolveSepidarErrorApi(
  errorId: number,
  branchId?: string
): Promise<{ ok: true }> {
  return sepidarFetch(`/api/sepidar/errors/${errorId}/resolve`, {
    method: 'POST',
    branchId,
  });
}

export async function fetchSepidarTransferHistory(
  branchId?: string,
  dateFilter?: SepidarDateFilterParams,
  pagination?: {
    historyLimit?: number;
    historyOffset?: number;
    docsLimit?: number;
    docsOffset?: number;
    auditLimit?: number;
    auditOffset?: number;
    search?: string;
  }
): Promise<{
  ok: true;
  history: SepidarTransferHistoryItem[];
  historyTotal: number;
  importedDocuments: SepidarImportedDocumentRecord[];
  importedDocumentsTotal: number;
  auditLogs: SepidarAuditLogItem[];
  auditLogsTotal: number;
}> {
  const q = new URLSearchParams();
  if (dateFilter?.jalaliDate) q.set('jalaliDate', dateFilter.jalaliDate);
  if (dateFilter?.dateFrom) q.set('dateFrom', dateFilter.dateFrom);
  if (dateFilter?.dateTo) q.set('dateTo', dateFilter.dateTo);
  if (typeof pagination?.historyLimit === 'number') q.set('historyLimit', String(pagination.historyLimit));
  if (typeof pagination?.historyOffset === 'number') q.set('historyOffset', String(pagination.historyOffset));
  if (typeof pagination?.docsLimit === 'number') q.set('docsLimit', String(pagination.docsLimit));
  if (typeof pagination?.docsOffset === 'number') q.set('docsOffset', String(pagination.docsOffset));
  if (typeof pagination?.auditLimit === 'number') q.set('auditLimit', String(pagination.auditLimit));
  if (typeof pagination?.auditOffset === 'number') q.set('auditOffset', String(pagination.auditOffset));
  if (pagination?.search?.trim()) q.set('search', pagination.search.trim());
  const qs = q.toString();
  return sepidarFetch(`/api/sepidar/transfer-history${qs ? `?${qs}` : ''}`, { branchId });
}

export async function fetchSepidarOperationHistory(
  branchId?: string,
  dateFilter?: SepidarDateFilterParams,
  options?: { limit?: number; offset?: number; search?: string }
): Promise<{ ok: true; logs: SepidarAuditLogItem[]; total: number }> {
  const q = new URLSearchParams();
  if (dateFilter?.jalaliDate) q.set('jalaliDate', dateFilter.jalaliDate);
  if (dateFilter?.dateFrom) q.set('dateFrom', dateFilter.dateFrom);
  if (dateFilter?.dateTo) q.set('dateTo', dateFilter.dateTo);
  if (typeof options?.limit === 'number') q.set('limit', String(options.limit));
  if (typeof options?.offset === 'number') q.set('offset', String(options.offset));
  if (options?.search?.trim()) q.set('search', options.search.trim());
  const qs = q.toString();
  return sepidarFetch(`/api/sepidar/operation-history${qs ? `?${qs}` : ''}`, { branchId });
}

export async function fetchSepidarDailyDashboard(params: {
  date?: string;
  cashId?: string;
  branchId?: string;
} = {}): Promise<{ ok: true; report: SepidarDailyDashboardReport }> {
  const q = new URLSearchParams();
  if (params.date) q.set('date', params.date);
  if (params.cashId && params.cashId !== 'all') q.set('cashId', params.cashId);
  const qs = q.toString();
  return sepidarFetch(`/api/sepidar/daily-dashboard${qs ? `?${qs}` : ''}`, {
    branchId: params.branchId,
  });
}

export async function saveSepidarCashBoxSettingApi(params: {
  cashSourceId: string;
  cashTitle?: string;
  openingBalanceRial: number;
  openingBalanceDate: string;
  notes?: string;
  branchId?: string;
}): Promise<{ ok: true; setting: SepidarCashBoxSettingRecord }> {
  return sepidarFetch('/api/sepidar/daily-dashboard/cash-settings', {
    method: 'PUT',
    body: {
      cashSourceId: params.cashSourceId,
      cashTitle: params.cashTitle,
      openingBalanceRial: params.openingBalanceRial,
      openingBalanceDate: params.openingBalanceDate,
      notes: params.notes,
    },
    branchId: params.branchId,
  });
}

export async function saveSepidarDailyCashEntryApi(params: {
  cashSourceId: string;
  entryDate: string;
  handedOverRial: number;
  actualCountRial: number | null;
  notes?: string;
  filterCashId?: string;
  branchId?: string;
}): Promise<{ ok: true; report: SepidarDailyDashboardReport }> {
  return sepidarFetch('/api/sepidar/daily-dashboard/cash-entry', {
    method: 'PUT',
    body: {
      cashSourceId: params.cashSourceId,
      entryDate: params.entryDate,
      handedOverRial: params.handedOverRial,
      actualCountRial: params.actualCountRial,
      notes: params.notes,
      filterCashId: params.filterCashId,
    },
    branchId: params.branchId,
  });
}

export async function saveSepidarDailyReconciliationApi(params: {
  entryDate: string;
  posActuals: Record<string, { actualAmountRial: number | null; notes?: string } | number | null>;
  bankTransferActualRial?: number | null;
  cashEntries?: Array<{
    cashSourceId: string;
    handedOverRial: number;
    actualCountRial: number | null;
    notes?: string;
  }>;
  notes?: string;
  filterCashId?: string;
  branchId?: string;
}): Promise<{ ok: true; report: SepidarDailyDashboardReport }> {
  return sepidarFetch('/api/sepidar/daily-dashboard/reconciliation', {
    method: 'PUT',
    body: {
      entryDate: params.entryDate,
      posActuals: params.posActuals,
      bankTransferActualRial: params.bankTransferActualRial,
      cashEntries: params.cashEntries,
      notes: params.notes,
      filterCashId: params.filterCashId,
    },
    branchId: params.branchId,
  });
}

export async function setSepidarDailyReconciliationLockApi(params: {
  entryDate: string;
  locked: boolean;
  lockNotes?: string;
  filterCashId?: string;
  branchId?: string;
}): Promise<{ ok: true; report: SepidarDailyDashboardReport }> {
  return sepidarFetch('/api/sepidar/daily-dashboard/reconciliation/lock', {
    method: 'POST',
    body: {
      entryDate: params.entryDate,
      locked: params.locked,
      lockNotes: params.lockNotes,
      filterCashId: params.filterCashId,
    },
    branchId: params.branchId,
  });
}

export async function fetchSepidarCustomersApi(params: {
  branchId?: string;
  search?: string;
} = {}): Promise<{ ok: true; customers: SepidarCustomerOption[] }> {
  const q = new URLSearchParams();
  if (params.search && params.search.trim()) q.set('search', params.search.trim());
  const qs = q.toString();
  return sepidarFetch(`/api/sepidar/customers${qs ? `?${qs}` : ''}`, {
    branchId: params.branchId,
  });
}

export async function fetchSepidarCustomerStatementApi(params: {
  branchId?: string;
  partySourceId?: string | null;
  partyName?: string | null;
  dateFrom?: string;
  dateTo?: string;
  jalaliDate?: string;
  includeCancelled?: boolean;
}): Promise<{ ok: true; report: SepidarCustomerStatementReport }> {
  const q = new URLSearchParams();
  if (params.partySourceId) q.set('partySourceId', params.partySourceId);
  if (params.partyName) q.set('partyName', params.partyName);
  if (params.dateFrom) q.set('dateFrom', params.dateFrom);
  if (params.dateTo) q.set('dateTo', params.dateTo);
  if (params.jalaliDate) q.set('jalaliDate', params.jalaliDate);
  if (params.includeCancelled) q.set('includeCancelled', '1');
  return sepidarFetch(`/api/sepidar/customer-statement?${q.toString()}`, {
    branchId: params.branchId,
  });
}

export async function fetchSepidarAccountReviewApi(params: {
  branchId?: string;
  dateFrom?: string;
  dateTo?: string;
  jalaliDate?: string;
} = {}): Promise<{ ok: true; report: SepidarAccountReviewReport }> {
  const q = new URLSearchParams();
  if (params.dateFrom) q.set('dateFrom', params.dateFrom);
  if (params.dateTo) q.set('dateTo', params.dateTo);
  if (params.jalaliDate) q.set('jalaliDate', params.jalaliDate);
  const qs = q.toString();
  return sepidarFetch(`/api/sepidar/account-review${qs ? `?${qs}` : ''}`, {
    branchId: params.branchId,
  });
}

export async function fetchSepidarPricingWorkspaceApi(
  branchId?: string
): Promise<{ ok: true; workspace: SepidarProductPricingWorkspaceResponse }> {
  return sepidarFetch('/api/sepidar/pricing/workspace', { branchId });
}

export async function approveSepidarProductPricesApi(params: {
  branchId?: string;
  items: Array<{ stagingId: string; erpProductId: string }>;
  notes?: string;
}): Promise<{
  ok: true;
  batchId: string;
  updatedCount: number;
  skippedCount: number;
  updatedProductIds: string[];
}> {
  return sepidarFetch('/api/sepidar/pricing/approve', {
    method: 'POST',
    body: {
      items: params.items,
      notes: params.notes,
    },
    branchId: params.branchId,
  });
}

export async function fetchSepidarPriceHistoryApi(
  branchId?: string,
  limit = 200
): Promise<{ ok: true; history: SepidarPriceHistoryRecord[] }> {
  return sepidarFetch(`/api/sepidar/pricing/history?limit=${encodeURIComponent(String(limit))}`, {
    branchId,
  });
}

export async function getSepidarAutoSyncConfigApi(
  branchId?: string
): Promise<{ ok: true; config: SepidarAutoSyncConfig }> {
  return sepidarFetch('/api/sepidar/auto-sync/config', { branchId });
}

export async function saveSepidarAutoSyncConfigApi(
  patch: Partial<SepidarAutoSyncConfig>,
  branchId?: string
): Promise<{ ok: true; config: SepidarAutoSyncConfig }> {
  return sepidarFetch('/api/sepidar/auto-sync/config', {
    method: 'PUT',
    body: patch,
    branchId,
  });
}

export interface SepidarAutoSyncJobStatus {
  jobId: string;
  branchId: string;
  status: 'idle' | 'running' | 'completed' | 'failed';
  startedAt: string | null;
  finishedAt: string | null;
  progressLabel: string;
  result: SepidarAutoSyncRunResult | null;
  error: string | null;
}

export async function getSepidarAutoSyncStatusApi(
  branchId?: string
): Promise<{ ok: true; job: SepidarAutoSyncJobStatus }> {
  return sepidarFetch('/api/sepidar/auto-sync/status', { branchId });
}

export async function pollSepidarAutoSyncJobApi(
  branchId?: string,
  options?: {
    onProgress?: (label: string) => void;
    pollIntervalMs?: number;
    maxWaitMs?: number;
  }
): Promise<{ ok: true; result: SepidarAutoSyncRunResult }> {
  const intervalMs = options?.pollIntervalMs ?? 1200;
  const maxWaitMs = options?.maxWaitMs ?? 10 * 60 * 1000;
  const startedAt = Date.now();
  let consecutiveTransientErrors = 0;
  let consecutiveIdlePolls = 0;

  while (Date.now() - startedAt < maxWaitMs) {
    try {
      const statusRes = await getSepidarAutoSyncStatusApi(branchId);
      consecutiveTransientErrors = 0;
      const job = statusRes.job;
      if (job.progressLabel && options?.onProgress) {
        options.onProgress(job.progressLabel);
      }
      if (job.status === 'completed' && job.result) {
        return { ok: true, result: job.result };
      }
      if (job.status === 'failed') {
        throw new SepidarApiError(job.error || 'خطا در اجرای همگام‌سازی خودکار سپیدار', 400);
      }
      if (job.status === 'idle') {
        consecutiveIdlePolls++;
        if (consecutiveIdlePolls >= 3) {
          throw new SepidarApiError('فرآیند همگام‌سازی خودکار متوقف شده است. لطفاً مجدداً تلاش کنید.', 400);
        }
      } else {
        consecutiveIdlePolls = 0;
      }
    } catch (err: any) {
      const status = Number(err?.status || 0);
      const isTransient = status === 0 || status === 502 || status === 503 || status === 504;
      if (isTransient && consecutiveTransientErrors < 5) {
        consecutiveTransientErrors++;
        await new Promise((resolve) => setTimeout(resolve, intervalMs * 2));
        continue;
      }
      throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new SepidarApiError('زمان انتظار برای تکمیل همگام‌سازی به پایان رسید (پردازش ممکن است همچنان در سرور ادامه داشته باشد).', 408);
}

export async function runSepidarAutoSyncApi(
  branchId?: string,
  options?: { onProgress?: (label: string) => void; fullResync?: boolean }
): Promise<{ ok: true; result: SepidarAutoSyncRunResult }> {
  const res = await sepidarFetch<{
    ok: true;
    async?: boolean;
    started?: boolean;
    job?: SepidarAutoSyncJobStatus;
    result?: SepidarAutoSyncRunResult;
  }>('/api/sepidar/auto-sync/run', {
    method: 'POST',
    body: { async: true, fullResync: Boolean(options?.fullResync) },
    branchId,
  });

  if (res.result) {
    return { ok: true, result: res.result };
  }
  if (res.job?.progressLabel && options?.onProgress) {
    options.onProgress(res.job.progressLabel);
  }
  if (res.job?.status === 'completed' && res.job.result) {
    return { ok: true, result: res.job.result };
  }
  if (res.job?.status === 'failed') {
    throw new SepidarApiError(res.job.error || 'خطا در اجرای همگام‌سازی خودکار سپیدار', 400);
  }
  return pollSepidarAutoSyncJobApi(branchId, { onProgress: options?.onProgress });
}

export async function previewSepidarPeriodPurgeApi(
  options: SepidarPeriodPurgeOptions,
  branchId?: string
): Promise<{ ok: true; preview: SepidarPeriodPurgePreview }> {
  return sepidarFetch('/api/sepidar/period-purge/preview', {
    method: 'POST',
    body: options,
    branchId,
  });
}

export async function executeSepidarPeriodPurgeApi(
  params: SepidarPeriodPurgeOptions & { confirmPurge: boolean; confirmPhrase?: string },
  branchId?: string
): Promise<{ ok: true; result: SepidarPeriodPurgeResult }> {
  return sepidarFetch('/api/sepidar/period-purge/execute', {
    method: 'POST',
    body: params,
    branchId,
  });
}

