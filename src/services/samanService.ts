/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent Frontend API Client for Saman Accounting (.sda) Integration.
 * Strictly isolated from Sepidar POS (`sepidarPosService.ts`).
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import type {
  SamanAccountTreeReportResponse,
  SamanAgentRecord,
  SamanAgentReleaseInfo,
  SamanAuditLogEntry,
  SamanDashboardSummary,
  SamanDateFormatHint,
  SamanDiscoveredAccountSummary,
  SamanIngestBatchPayload,
  SamanKolGroupMapping,
  SamanKolRoleKey,
  SamanKolRoleMappingsResponse,
  SamanKolTransferPreview,
  SamanLedgerApprovePricesResult,
  SamanLedgerDocumentDetail,
  SamanLedgerDocumentsReportResponse,
  SamanLedgerIngestPayload,
  SamanLedgerIngestSummary,
  SamanLedgerPriceWorkspaceResponse,
  SamanMonthlyCogsPriceEntry,
  SamanPersonelReportResponse,
  SamanPriceHistoryRecord,
  SamanPriceProposal,
  SamanRefCategory,
  SamanRefMappingsResponse,
  SamanStagingRow,
  SamanUnifiedReportResponse,
  SamanUnifiedReportType,
} from '../shared/samanAccounting';
import type { Item, Product, ProductCategory, Supplier } from '../types';

export interface SamanOverviewResponse {
  ok: boolean;
  mode: 'postgres' | 'local';
  branchId: string;
  branchName: string;
  periodId: string;
  agents: SamanAgentRecord[];
  counts: {
    total: number;
    purchasesRaw: number;
    purchasesFinished: number;
    expenses: number;
    voucherLines?: number;
    newCount: number;
    updatedCount: number;
    duplicateCount: number;
    needsReviewCount: number;
    approvedCount: number;
    transferredCount: number;
    rejectedCount: number;
    unmatchedEntities: number;
    unmatchedSuppliers: number;
    priceHistoryCount: number;
  };
  serverAgentRelease?: SamanAgentReleaseInfo | null;
}

export interface SamanTransferPreviewResponse {
  phaseStatus: 'staging_preparation_only';
  purchases: {
    totalStagedRows: number;
    approvedRowsCount: number;
    approvedDocumentsCount: number;
    approvedTotalRial: number;
    unmatchedRowsCount: number;
    inventoryImpactNoticeFa: string;
  };
  expenses: {
    totalStagedRows: number;
    approvedRowsCount: number;
    approvedDocumentsCount: number;
    approvedTotalRial: number;
    cogsIsolationNoticeFa: string;
  };
}

function buildHeaders(branchId?: string, withJson = false): Record<string, string> {
  const token = getAuthToken();
  const resolvedBranch = branchId || getSyncBranchId();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (resolvedBranch) headers['X-Branch-Id'] = resolvedBranch;
  if (withJson) headers['Content-Type'] = 'application/json';
  return headers;
}

const RETRY_DELAYS_MS = [1200, 2200, 3200, 4200];

function isHtmlPayload(contentType: string | null, text: string): boolean {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return true;
  const head = text.trimStart().slice(0, 240).toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html') || head.includes('<title>');
}

function isWarmupHtml(text: string): boolean {
  const sample = text.slice(0, 1500).toLowerCase();
  return (
    sample.includes('starting server') ||
    sample.includes('please wait while your application starts') ||
    sample.includes('warmup_start_time')
  );
}

function formatUnexpectedHtmlError(text: string, status: number): string {
  if (isWarmupHtml(text)) {
    return 'سرور در حال راه‌اندازی مجدد است و هنوز آماده پاسخ‌گویی نیست. لطفاً چند ثانیه صبر کرده و دکمه «بروزرسانی» را بزنید.';
  }
  if (status === 502 || status === 503 || status === 504) {
    return `سرور موقتاً در دسترس نیست (کد ${status}). لطفاً چند ثانیه دیگر دوباره تلاش کنید.`;
  }
  return `پاسخ نامعتبر از سرور دریافت شد (کد ${status}). لطفاً صفحه را تازه‌سازی کرده و دوباره تلاش کنید.`;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function samanFetch<T>(
  url: string,
  options: RequestInit = {},
  branchId?: string
): Promise<T> {
  const hasBody = options.body !== undefined && options.body !== null;
  const method = (options.method || 'GET').toUpperCase();
  const isSafeMethod = method === 'GET' || method === 'HEAD';

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      const res = await fetch(url, {
        ...options,
        headers: {
          ...buildHeaders(branchId, hasBody),
          ...(options.headers || {}),
        },
      });

      const contentType = res.headers.get('content-type');
      const text = await res.text();
      const htmlLike = isHtmlPayload(contentType, text);
      const warmup = htmlLike && isWarmupHtml(text);

      // Retry automatically when the reverse proxy serves a warmup HTML page
      // (request never reached Express) or transient gateway 502/504 on safe requests.
      const shouldRetry =
        attempt < RETRY_DELAYS_MS.length &&
        (warmup || ((res.status === 502 || res.status === 504) && (isSafeMethod || htmlLike)));

      if (shouldRetry) {
        await waitMs(RETRY_DELAYS_MS[attempt]);
        continue;
      }

      if (htmlLike) {
        throw new Error(formatUnexpectedHtmlError(text, res.status));
      }

      let parsed: any = {};
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        parsed = {
          ok: false,
          error: `پاسخ نامعتبر از سرویس Saman دریافت شد (کد ${res.status}).`,
        };
      }

      if (!res.ok || parsed?.ok === false) {
        const rawErr = typeof parsed?.error === 'string' ? parsed.error : '';
        const cleanErr =
          rawErr && isHtmlPayload('', rawErr)
            ? formatUnexpectedHtmlError(rawErr, res.status)
            : rawErr || `خطای ارتباط با سرویس Saman (${res.status})`;
        throw new Error(cleanErr);
      }
      return parsed as T;
    } catch (err: any) {
      const isNetworkErr = err instanceof TypeError;
      if (isNetworkErr && isSafeMethod && attempt < RETRY_DELAYS_MS.length) {
        lastError = err;
        await waitMs(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw err instanceof Error
        ? err
        : new Error(String(err || 'خطای ارتباط با سرویس Saman'));
    }
  }

  throw lastError || new Error('خطای ارتباط با سرویس Saman. لطفاً دوباره تلاش کنید.');
}

export async function fetchSamanOverview(
  periodId: string,
  branchId?: string
): Promise<SamanOverviewResponse> {
  const qs = new URLSearchParams();
  if (periodId) qs.set('periodId', periodId);
  return samanFetch<SamanOverviewResponse>(`/api/saman/admin/overview?${qs.toString()}`, {}, branchId);
}

export async function fetchSamanDashboard(
  params: {
    periodId: string;
    jalaliMonth?: number;
    dateFrom?: string;
    dateTo?: string;
  },
  branchId?: string
): Promise<SamanDashboardSummary> {
  const qs = new URLSearchParams();
  if (params.periodId) qs.set('periodId', params.periodId);
  if (params.jalaliMonth && params.jalaliMonth >= 1 && params.jalaliMonth <= 12) {
    qs.set('jalaliMonth', String(params.jalaliMonth));
  }
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  const res = await samanFetch<{ ok: boolean; dashboard: SamanDashboardSummary }>(
    `/api/saman/admin/dashboard?${qs.toString()}`,
    {},
    branchId
  );
  return res.dashboard;
}

export async function createSamanAgentApi(
  payload: { label: string; sdaFilePath?: string; dateFormatHint?: SamanDateFormatHint },
  branchId?: string
): Promise<{ agent: SamanAgentRecord; rawApiKey: string; notice: string }> {
  return samanFetch(
    '/api/saman/admin/agents',
    { method: 'POST', body: JSON.stringify(payload) },
    branchId
  );
}

export async function rotateSamanAgentKeyApi(
  installationId: string,
  branchId?: string
): Promise<{ agent: SamanAgentRecord; rawApiKey: string; notice: string }> {
  return samanFetch(
    `/api/saman/admin/agents/${encodeURIComponent(installationId)}/rotate-key`,
    { method: 'POST', body: JSON.stringify({}) },
    branchId
  );
}

export async function configureSamanAgentBindingApi(
  installationId: string,
  payload: {
    label?: string;
    branchId: string;
    branchName?: string;
    confirmBranch: boolean;
    periodId: string;
    periodName?: string;
    periodStartDate?: string | null;
    periodEndDate?: string | null;
    sdaFilePath?: string;
    dateFormatHint?: SamanDateFormatHint;
    resetCheckpoints?: boolean;
    triggerSyncNow?: boolean;
  },
  branchId?: string
): Promise<{ agent: SamanAgentRecord }> {
  return samanFetch(
    `/api/saman/admin/agents/${encodeURIComponent(installationId)}/binding`,
    { method: 'PUT', body: JSON.stringify(payload) },
    branchId || payload.branchId
  );
}

export async function sendSamanAgentCommandApi(
  installationId: string,
  command: 'sync_now' | 'test_connection' | 'pause' | 'resume',
  branchId?: string
): Promise<{ agent: SamanAgentRecord }> {
  return samanFetch(
    `/api/saman/admin/agents/${encodeURIComponent(installationId)}/command`,
    { method: 'POST', body: JSON.stringify({ command }) },
    branchId
  );
}

export async function updateSamanAgentSettingsApi(
  installationId: string,
  payload: {
    syncIntervalSec?: number;
    autoUpdateEnabled?: boolean;
    requestSelfUpdate?: boolean;
    resetCheckpoints?: boolean;
    triggerSyncNow?: boolean;
    periodStartDate?: string | null;
    periodEndDate?: string | null;
  },
  branchId?: string
): Promise<{ agent: SamanAgentRecord }> {
  return samanFetch(
    `/api/saman/admin/agents/${encodeURIComponent(installationId)}/settings`,
    { method: 'PATCH', body: JSON.stringify(payload) },
    branchId
  );
}

export async function deleteSamanAgentApi(
  installationId: string,
  branchId?: string
): Promise<{ ok: true; deletedInstallationId: string; label: string; branchId: string | null }> {
  return samanFetch(
    `/api/saman/admin/agents/${encodeURIComponent(installationId)}`,
    { method: 'DELETE' },
    branchId
  );
}

export async function rematchSamanStagingApi(
  periodId: string,
  fallbackErp?: {
    items?: Item[];
    products?: Product[];
    suppliers?: Supplier[];
    productCategories?: ProductCategory[];
  },
  branchId?: string
): Promise<{
  ok: true;
  totalChecked: number;
  matchedEntitiesCount: number;
  matchedSuppliersCount: number;
  erpItemsLoaded?: number;
  stillUnmatchedEntitiesCount?: number;
  ambiguousItems?: Array<{ samanCode: string; samanName: string; erpNames: string[] }>;
}> {
  return samanFetch(
    '/api/saman/admin/rematch',
    { method: 'POST', body: JSON.stringify({ periodId, fallbackErp }) },
    branchId
  );
}

export async function runSamanTestIngestApi(
  installationId: string,
  payload: SamanIngestBatchPayload,
  fallbackErp?: {
    items?: Item[];
    products?: Product[];
    suppliers?: Supplier[];
    productCategories?: ProductCategory[];
  },
  branchId?: string
): Promise<{ summary: Record<string, any> }> {
  return samanFetch(
    '/api/saman/admin/test-ingest',
    {
      method: 'POST',
      body: JSON.stringify({ installationId, payload, fallbackErp }),
    },
    branchId
  );
}

export async function fetchSamanStagingRows(
  params: {
    periodId?: string;
    entityType?: string;
    status?: string;
    dateFrom?: string;
    dateTo?: string;
    jalaliMonth?: number;
    search?: string;
    onlyUnmatched?: boolean;
    limit?: number;
  },
  branchId?: string
): Promise<SamanStagingRow[]> {
  const qs = new URLSearchParams();
  if (params.periodId) qs.set('periodId', params.periodId);
  if (params.entityType) qs.set('entityType', params.entityType);
  if (params.status) qs.set('status', params.status);
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  if (params.jalaliMonth) qs.set('jalaliMonth', String(params.jalaliMonth));
  if (params.search) qs.set('search', params.search);
  if (params.onlyUnmatched) qs.set('onlyUnmatched', '1');
  if (params.limit) qs.set('limit', String(params.limit));
  const res = await samanFetch<{ ok: boolean; rows: SamanStagingRow[] }>(
    `/api/saman/admin/staging?${qs.toString()}`,
    {},
    branchId
  );
  return res.rows || [];
}

export async function updateSamanStagingStatusApi(
  stagingId: number,
  status: 'approved' | 'rejected' | 'needs_review',
  note?: string,
  branchId?: string,
  confirmNegativeAmount?: boolean
): Promise<SamanStagingRow> {
  const res = await samanFetch<{ ok: boolean; row: SamanStagingRow }>(
    `/api/saman/admin/staging/${stagingId}/status`,
    { method: 'POST', body: JSON.stringify({ status, note, confirmNegativeAmount: Boolean(confirmNegativeAmount) }) },
    branchId
  );
  return res.row;
}

export async function saveSamanEntityMappingApi(
  payload: {
    samanKind: 'raw_material' | 'purchased_product' | 'supplier';
    samanTafsiliId: string;
    samanCode?: string;
    samanName?: string;
    erpTargetType: 'item' | 'product' | 'supplier';
    erpTargetId: string;
    erpTargetName: string;
    erpAccountCode?: string;
  },
  branchId?: string
): Promise<{ updatedStagingCount: number }> {
  return samanFetch(
    '/api/saman/admin/mappings',
    { method: 'POST', body: JSON.stringify(payload) },
    branchId
  );
}

export async function deleteSamanEntityMappingApi(
  payload: {
    mappingId?: number | null;
    samanKind?: 'raw_material' | 'purchased_product' | 'finished_product' | 'supplier';
    samanTafsiliId?: string;
  },
  branchId?: string
): Promise<{ ok: boolean; deletedCount: number }> {
  return samanFetch(
    '/api/saman/admin/mappings',
    { method: 'DELETE', body: JSON.stringify(payload) },
    branchId
  );
}

export async function fetchSamanPriceProposals(
  periodId: string,
  fallbackErp?: {
    items?: Item[];
    products?: Product[];
    suppliers?: Supplier[];
    productCategories?: ProductCategory[];
  },
  branchId?: string
): Promise<SamanPriceProposal[]> {
  const res = await samanFetch<{ ok: boolean; proposals: SamanPriceProposal[] }>(
    '/api/saman/admin/price-proposals',
    { method: 'POST', body: JSON.stringify({ periodId, fallbackErp }) },
    branchId
  );
  return res.proposals || [];
}

export async function approveSamanPricesApi(
  payload: {
    periodId: string;
    items: Array<{
      stagingId: number;
      applyToCurrentPrice: boolean;
      allowOlderOverride?: boolean;
      allowAmbiguousOverride?: boolean;
      notes?: string;
    }>;
    fallbackErp?: {
      items?: Item[];
      products?: Product[];
      productCategories?: ProductCategory[];
    };
  },
  branchId?: string
): Promise<{
  approvedCount: number;
  historyRecordedCount: number;
  erpPricesUpdated: Array<{
    erpTargetType: 'item' | 'product';
    erpTargetId: string;
    field: 'price' | 'purchaseCost';
    newPriceRial: number;
  }>;
  skipped: Array<{ stagingId: number; reason: string }>;
}> {
  return samanFetch(
    '/api/saman/admin/approve-prices',
    { method: 'POST', body: JSON.stringify(payload) },
    branchId
  );
}

export async function fetchSamanTransferPreview(
  periodId: string,
  branchId?: string
): Promise<SamanTransferPreviewResponse> {
  const qs = new URLSearchParams();
  if (periodId) qs.set('periodId', periodId);
  const res = await samanFetch<{ ok: boolean; preview: SamanTransferPreviewResponse }>(
    `/api/saman/admin/transfer-preview?${qs.toString()}`,
    {},
    branchId
  );
  return res.preview;
}

export async function fetchSamanDiscoveredAccounts(
  periodId: string,
  branchId?: string
): Promise<SamanDiscoveredAccountSummary[]> {
  const qs = new URLSearchParams();
  if (periodId) qs.set('periodId', periodId);
  const res = await samanFetch<{ ok: boolean; accounts: SamanDiscoveredAccountSummary[] }>(
    `/api/saman/admin/discovered-accounts?${qs.toString()}`,
    {},
    branchId
  );
  return res.accounts || [];
}

export async function fetchSamanPurchaseDraftsApi(
  payload: {
    periodId: string;
    installationId?: string;
    erpItems?: Item[];
  },
  branchId?: string
): Promise<import('../shared/erpOperations').SamanPurchaseDraftRow[]> {
  const res = await samanFetch<{ ok: boolean; drafts: import('../shared/erpOperations').SamanPurchaseDraftRow[] }>(
    '/api/saman/admin/purchase-drafts',
    { method: 'POST', body: JSON.stringify(payload) },
    branchId
  );
  return res.drafts || [];
}

export async function approveSamanPurchaseDraftsApi(
  payload: {
    periodId: string;
    warehouseId?: string;
    warehouseName?: string;
    drafts: Array<{
      stagingId?: number | null;
      installationId?: string;
      sanadCode: string;
      radifSerial: string;
      purchaseDateJalali: string;
      samanTafsiliId?: string;
      samanCode: string;
      samanName: string;
      samanUnit: string;
      samanQty: number;
      samanTotalAmountRial: number;
      supplierName?: string | null;
      erpItemId: string;
      erpItemCode?: string;
      erpItemName: string;
      erpItemUnit: string;
      conversionFactor: number;
    }>;
  },
  branchId?: string
): Promise<{
  imported: Array<{ sourceKey: string; docNo: string; invoiceId: string; convertedQty: number }>;
  skipped: Array<{ sourceKey: string; reason: string }>;
}> {
  return samanFetch(
    '/api/saman/admin/purchase-drafts/approve',
    { method: 'POST', body: JSON.stringify(payload) },
    branchId
  );
}

export async function fetchSamanAuditLogs(
  limit = 150,
  branchId?: string
): Promise<SamanAuditLogEntry[]> {
  const res = await samanFetch<{ ok: boolean; logs: SamanAuditLogEntry[] }>(
    `/api/saman/admin/logs?limit=${limit}`,
    {},
    branchId
  );
  return res.logs || [];
}

export async function downloadSamanAgentZip(
  options?: { installationId?: string; sdaFilePath?: string },
  branchId?: string
): Promise<{ filename: string }> {
  const qs = new URLSearchParams();
  if (options?.installationId) qs.set('installationId', options.installationId);
  if (options?.sdaFilePath) qs.set('sdaFilePath', options.sdaFilePath);
  const query = qs.toString();
  const endpoint = `/api/saman/admin/agent-package.zip${query ? `?${query}` : ''}`;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'GET',
        headers: buildHeaders(branchId, false),
      });
    } catch (err: any) {
      if (attempt < RETRY_DELAYS_MS.length) {
        await waitMs(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw new Error('خطا در اتصال به سرور برای دانلود بسته عامل ویندوزی Saman.');
    }

    const contentType = res.headers.get('content-type') || '';
    const isHtml = contentType.toLowerCase().includes('text/html');

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      const warmup = isHtmlPayload(contentType, txt) && isWarmupHtml(txt);
      if (attempt < RETRY_DELAYS_MS.length && (warmup || res.status === 502 || res.status === 504)) {
        await waitMs(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      if (isHtmlPayload(contentType, txt)) {
        throw new Error(formatUnexpectedHtmlError(txt, res.status));
      }
      let errMsg = `خطا در دانلود بسته عامل ویندوزی Saman (HTTP ${res.status}).`;
      try {
        const json = txt ? JSON.parse(txt) : {};
        if (json?.error) errMsg = String(json.error);
      } catch {
        // ignore non-JSON body
      }
      throw new Error(errMsg);
    }

    const arrBuf = await res.arrayBuffer();
    const bytes = new Uint8Array(arrBuf);
    const isValidZip =
      bytes.length >= 22 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04;

    if (!isValidZip) {
      const textSample = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 2000));
      const warmup = (isHtml || isHtmlPayload(contentType, textSample)) && isWarmupHtml(textSample);
      if (warmup && attempt < RETRY_DELAYS_MS.length) {
        await waitMs(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      if (warmup) {
        throw new Error(formatUnexpectedHtmlError(textSample, res.status));
      }
      throw new Error(
        'پاسخ دریافتی از سرور یک فایل ZIP معتبر نیست. لطفاً مجدداً وارد حساب کاربری شده و دوباره تلاش کنید.'
      );
    }

    const cd = res.headers.get('content-disposition') || '';
    const match = cd.match(/filename="?([^";\r\n]+)"?/i);
    const filename = match?.[1]?.trim() || 'gatan-saman-agent-windows.zip';
    const blob = new Blob([arrBuf], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
    return { filename };
  }

  throw new Error('سرور در حال راه‌اندازی است. لطفاً چند ثانیه دیگر مجدداً تلاش کنید.');
}

export async function fetchSamanPriceHistory(
  params: {
    erpTargetType?: 'item' | 'product';
    erpTargetId?: string;
    erpAccountId?: string;
    linkedItemId?: string;
    periodId?: string;
    limit?: number;
  },
  branchId?: string
): Promise<SamanPriceHistoryRecord[]> {
  const qs = new URLSearchParams();
  if (params.erpTargetType) qs.set('erpTargetType', params.erpTargetType);
  if (params.erpTargetId) qs.set('erpTargetId', params.erpTargetId);
  if (params.erpAccountId) qs.set('erpAccountId', params.erpAccountId);
  if (params.linkedItemId) qs.set('linkedItemId', params.linkedItemId);
  if (params.periodId) qs.set('periodId', params.periodId);
  if (params.limit) qs.set('limit', String(params.limit));
  const res = await samanFetch<{ ok: boolean; history: SamanPriceHistoryRecord[] }>(
    `/api/saman/price-history?${qs.toString()}`,
    {},
    branchId
  );
  return res.history || [];
}

export async function fetchSamanMonthlyCogsPrices(
  params: {
    periodId?: string;
    jalaliYear: number;
    jalaliMonth: number;
  },
  branchId?: string
): Promise<SamanMonthlyCogsPriceEntry[]> {
  const qs = new URLSearchParams({
    jalaliYear: String(params.jalaliYear),
    jalaliMonth: String(params.jalaliMonth),
  });
  if (params.periodId) qs.set('periodId', params.periodId);
  const res = await samanFetch<{ ok: boolean; prices: SamanMonthlyCogsPriceEntry[] }>(
    `/api/saman/cogs/monthly-prices?${qs.toString()}`,
    {},
    branchId
  );
  return res.prices || [];
}

// ==================== FULL LEDGER REPORTS (DOCUMENTS, ACCOUNT TREE, PERSONEL) ====================

export async function runSamanTestIngestLedgerApi(
  installationId: string,
  payload: SamanLedgerIngestPayload,
  branchId?: string
): Promise<{ ok: boolean; summary: SamanLedgerIngestSummary }> {
  return samanFetch(
    '/api/saman/admin/test-ingest-ledger',
    {
      method: 'POST',
      body: JSON.stringify({ installationId, payload }),
    },
    branchId
  );
}

export async function fetchSamanLedgerDocuments(
  params: {
    periodId?: string;
    includeAllPeriods?: boolean;
    includeTemporary?: boolean;
    refCategory?: SamanRefCategory | 'all';
    balanceStatus?: 'all' | 'balanced' | 'error';
    dateFrom?: string;
    dateTo?: string;
    search?: string;
    activeFilter?: 'all' | 'active' | 'disabled';
    page?: number;
    pageSize?: number;
    limit?: number;
  },
  branchId?: string
): Promise<SamanLedgerDocumentsReportResponse> {
  const qs = new URLSearchParams();
  if (params.periodId && !params.includeAllPeriods) qs.set('periodId', params.periodId);
  if (params.includeAllPeriods) qs.set('includeAllPeriods', 'true');
  if (params.includeTemporary) qs.set('includeTemporary', 'true');
  if (params.activeFilter && params.activeFilter !== 'all') qs.set('activeFilter', params.activeFilter);
  if (params.refCategory && params.refCategory !== 'all') qs.set('refCategory', params.refCategory);
  if (params.balanceStatus && params.balanceStatus !== 'all') qs.set('balanceStatus', params.balanceStatus);
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  if (params.search) qs.set('search', params.search);
  if (params.page) qs.set('page', String(params.page));
  if (params.pageSize) qs.set('pageSize', String(params.pageSize));
  if (params.limit) qs.set('limit', String(params.limit));
  return samanFetch<SamanLedgerDocumentsReportResponse & { ok: boolean }>(
    `/api/saman/admin/ledger/documents?${qs.toString()}`,
    {},
    branchId
  );
}

export async function fetchSamanLedgerDocumentDetail(
  sanadCode: string,
  periodId?: string,
  branchId?: string,
  includeAllPeriods?: boolean
): Promise<SamanLedgerDocumentDetail> {
  const qs = new URLSearchParams();
  if (periodId && !includeAllPeriods) qs.set('periodId', periodId);
  if (includeAllPeriods) qs.set('includeAllPeriods', 'true');
  const res = await samanFetch<{ ok: boolean; document: SamanLedgerDocumentDetail }>(
    `/api/saman/admin/ledger/documents/${encodeURIComponent(sanadCode)}?${qs.toString()}`,
    {},
    branchId
  );
  return res.document;
}

export async function setSamanDocumentDisabledApi(params: {
  sanadCode: string;
  disabled: boolean;
  reason?: string;
  periodId?: string;
  includeAllPeriods?: boolean;
  branchId?: string;
}): Promise<{ ok: boolean; sanadCode: string; isDisabled: boolean; disabledReason: string | null }> {
  return samanFetch(
    `/api/saman/admin/ledger/documents/${encodeURIComponent(params.sanadCode)}/status`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        disabled: params.disabled,
        reason: params.reason,
        periodId: params.periodId,
        includeAllPeriods: params.includeAllPeriods,
      }),
    },
    params.branchId
  );
}

export async function fetchSamanAccountTree(
  branchId?: string
): Promise<SamanAccountTreeReportResponse> {
  return samanFetch<SamanAccountTreeReportResponse & { ok: boolean }>(
    '/api/saman/admin/ledger/account-tree',
    {},
    branchId
  );
}

export async function fetchSamanKolGroupMappings(branchId?: string): Promise<SamanKolGroupMapping[]> {
  const res = await samanFetch<{ ok: boolean; mappings: SamanKolGroupMapping[] }>(
    '/api/saman/admin/ledger/kol-mappings',
    {},
    branchId
  );
  return res.mappings || [];
}

export async function saveSamanKolGroupMappingApi(
  payload: {
    samanKolCode: string;
    samanKolTitle?: string | null;
    erpGroupAccountId: string;
    notes?: string | null;
  },
  branchId?: string
): Promise<SamanKolGroupMapping> {
  const res = await samanFetch<{ ok: boolean; mapping: SamanKolGroupMapping }>(
    '/api/saman/admin/ledger/kol-mappings',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    branchId
  );
  return res.mapping;
}

export async function transferSamanKolToErpCoaApi(
  payload: {
    samanKolCode: string;
    dryRun?: boolean;
    confirm?: boolean;
  },
  branchId?: string
): Promise<{ preview: SamanKolTransferPreview; transferred: boolean }> {
  return samanFetch<{ ok: boolean; preview: SamanKolTransferPreview; transferred: boolean }>(
    '/api/saman/admin/ledger/kol-mappings/transfer',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    branchId
  );
}

export async function fetchSamanPersonel(
  params: {
    search?: string;
    statusFilter?: 'all' | 'active' | 'inactive';
  } = {},
  branchId?: string
): Promise<SamanPersonelReportResponse> {
  const qs = new URLSearchParams();
  if (params.search) qs.set('search', params.search);
  if (params.statusFilter && params.statusFilter !== 'all') qs.set('statusFilter', params.statusFilter);
  return samanFetch<SamanPersonelReportResponse & { ok: boolean }>(
    `/api/saman/admin/ledger/personel?${qs.toString()}`,
    {},
    branchId
  );
}

// ==================== UNIFIED MAPPINGS, 7 REPORTS & LEDGER PRICING ====================

export async function fetchSamanRefMappings(
  params: { periodId?: string; includeAllPeriods?: boolean } = {},
  branchId?: string
): Promise<SamanRefMappingsResponse> {
  const qs = new URLSearchParams();
  if (params.periodId && !params.includeAllPeriods) qs.set('periodId', params.periodId);
  if (params.includeAllPeriods) qs.set('includeAllPeriods', 'true');
  return samanFetch<SamanRefMappingsResponse & { ok: boolean }>(
    `/api/saman/admin/ledger/ref-mappings?${qs.toString()}`,
    {},
    branchId
  );
}

export async function saveSamanRefMappingsApi(
  rules: Array<{ patternKey: string; docCategory: SamanRefCategory; labelFa?: string | null }>,
  branchId?: string
): Promise<SamanRefMappingsResponse> {
  return samanFetch<SamanRefMappingsResponse & { ok: boolean }>(
    '/api/saman/admin/ledger/ref-mappings',
    {
      method: 'PUT',
      body: JSON.stringify({ rules }),
    },
    branchId
  );
}

export async function fetchSamanKolRoleMappings(
  branchId?: string
): Promise<SamanKolRoleMappingsResponse> {
  return samanFetch<SamanKolRoleMappingsResponse & { ok: boolean }>(
    '/api/saman/admin/ledger/kol-role-mappings',
    {},
    branchId
  );
}

export async function saveSamanKolRoleMappingsApi(
  mappings: Partial<Record<SamanKolRoleKey, string[]>>,
  branchId?: string
): Promise<SamanKolRoleMappingsResponse> {
  return samanFetch<SamanKolRoleMappingsResponse & { ok: boolean }>(
    '/api/saman/admin/ledger/kol-role-mappings',
    {
      method: 'PUT',
      body: JSON.stringify({ mappings }),
    },
    branchId
  );
}

export async function fetchSamanUnifiedReport(
  params: {
    reportType: SamanUnifiedReportType;
    periodId?: string;
    includeAllPeriods?: boolean;
    subFilter?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
    limit?: number;
  },
  branchId?: string
): Promise<SamanUnifiedReportResponse> {
  const qs = new URLSearchParams();
  qs.set('reportType', params.reportType);
  if (params.periodId && !params.includeAllPeriods) qs.set('periodId', params.periodId);
  if (params.includeAllPeriods) qs.set('includeAllPeriods', 'true');
  if (params.subFilter && params.subFilter !== 'all') qs.set('subFilter', params.subFilter);
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  if (params.search) qs.set('search', params.search);
  if (params.limit) qs.set('limit', String(params.limit));
  return samanFetch<SamanUnifiedReportResponse & { ok: boolean }>(
    `/api/saman/admin/ledger/unified-report?${qs.toString()}`,
    {},
    branchId
  );
}

export async function fetchSamanLedgerPriceWorkspace(
  params: { periodId?: string; includeAllPeriods?: boolean } = {},
  branchId?: string
): Promise<SamanLedgerPriceWorkspaceResponse> {
  const qs = new URLSearchParams();
  if (params.periodId && !params.includeAllPeriods) qs.set('periodId', params.periodId);
  if (params.includeAllPeriods) qs.set('includeAllPeriods', 'true');
  return samanFetch<SamanLedgerPriceWorkspaceResponse & { ok: boolean }>(
    `/api/saman/admin/ledger/price-workspace?${qs.toString()}`,
    {},
    branchId
  );
}

export async function approveSamanLedgerPricesApi(
  payload: {
    periodId: string;
    rowKeys: string[];
    allowOlderPriceOverwrite?: boolean;
  },
  branchId?: string
): Promise<SamanLedgerApprovePricesResult> {
  return samanFetch<SamanLedgerApprovePricesResult & { ok: boolean }>(
    '/api/saman/admin/ledger/approve-prices',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    branchId
  );
}

export async function rematchSamanLedgerMappingsApi(
  payload: {
    periodId?: string;
    includeAllPeriods?: boolean;
    installationId?: string;
    purgeMismatched?: boolean;
  } = {},
  branchId?: string
): Promise<{
  ok: boolean;
  totalCandidates: number;
  matchedCandidates: number;
  unmatchedCandidates: number;
  mismatchedCandidates?: number;
  suggestedCandidates?: number;
  newlyPersistedCount: number;
  purgedCount?: number;
  stagingRematchedCount: number;
}> {
  return samanFetch(
    '/api/saman/admin/ledger/rematch',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    branchId
  );
}

export async function fetchSamanPayrollLedgerSummary(
  params: {
    periodId?: string;
    includeAllPeriods?: boolean;
    year: number;
    month: number;
  },
  branchId?: string
): Promise<import('../shared/samanPayrollCompare').SamanPayrollLedgerSummaryResponse> {
  const qs = new URLSearchParams();
  if (params.periodId && !params.includeAllPeriods) qs.set('periodId', params.periodId);
  if (params.includeAllPeriods) qs.set('includeAllPeriods', 'true');
  qs.set('year', String(params.year));
  qs.set('month', String(params.month));
  return samanFetch<
    import('../shared/samanPayrollCompare').SamanPayrollLedgerSummaryResponse & { ok: boolean }
  >(`/api/saman/admin/ledger/payroll-summary?${qs.toString()}`, {}, branchId);
}

export async function resyncSamanCategoryApi(
  payload: {
    category: SamanRefCategory;
    periodId?: string;
    includeAllPeriods?: boolean;
    installationId?: string;
  },
  branchId?: string
): Promise<{
  ok: boolean;
  category: SamanRefCategory;
  categoryLabelFa: string;
  deletedSanadCount: number;
  deletedRadifCount: number;
  queuedAgentsCount: number;
  patternKeys: string[];
  excludePatternKeys: string[];
  includeEmpty: boolean;
}> {
  return samanFetch(
    '/api/saman/admin/ledger/resync-category',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    branchId
  );
}

