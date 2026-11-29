/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Typed API Client for Gatan Online Storefront, Orders, Iranian Payments, Unified CRM & SMS.
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import type {
  CrmAnalyticsSummary,
  CrmCustomerExtension,
  CrmFollowupRecord,
  FulfillmentType,
  OnlineBranchSettings,
  OnlineOrderRecord,
  OnlineOrderStatus,
  OnlinePaymentMethod,
  OnlinePaymentTxRecord,
  OnlineProductInventoryRecord,
  PaymentGatewayProvider,
  PaymentGatewayPublicConfig,
  PublicShopCatalogPayload,
  SmsCampaignRecord,
  SmsLogRecord,
  SmsProviderType,
  SmsPublicConfig,
  SmsTemplateRecord,
  UnifiedCrmCustomerProfile,
} from '../shared/onlineStore';

function buildStaffHeaders(branchOverride?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const branchId = branchOverride || getSyncBranchId();
  if (branchId) headers['X-Branch-Id'] = branchId;
  return headers;
}

async function parseJsonResponse<T>(resp: Response): Promise<T> {
  const data = (await resp.json().catch(() => null)) as any;
  if (!resp.ok || data?.ok === false) {
    throw new Error(data?.error || `خطا در ارتباط با سرور (${resp.status})`);
  }
  return data as T;
}

// ============================================================================
// Public Storefront APIs (/api/shop/*)
// ============================================================================

export async function fetchPublicShopCatalog(branch?: string): Promise<{
  mode: 'postgres' | 'local';
  catalog: PublicShopCatalogPayload;
}> {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const resp = await fetch(`/api/shop/catalog${qs}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function submitPublicOnlineOrder(payload: {
  branchId?: string;
  branchSlug?: string;
  idempotencyKey: string;
  customerName: string;
  customerMobile: string;
  fulfillmentType: FulfillmentType;
  paymentMethod: OnlinePaymentMethod;
  deliveryZoneId?: string;
  deliveryAddress?: string;
  deliveryNotes?: string;
  requestedSlot?: string;
  marketingSmsOptIn?: boolean;
  items: Array<{
    productId: string;
    quantity: number;
    selectedOptionIds?: Array<{ groupId: string; choiceId: string }>;
    itemNote?: string;
  }>;
  fallbackErpData?: unknown;
}): Promise<{
  order: OnlineOrderRecord;
  trackingToken: string;
  trackingUrl: string;
  paymentRedirectUrl?: string;
  paymentError?: string;
  replayedIdempotency?: boolean;
}> {
  const resp = await fetch('/api/shop/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function trackPublicOrderApi(params: {
  code: string;
  token?: string;
  mobileLast4?: string;
  branch?: string;
}): Promise<{
  order: Omit<OnlineOrderRecord, 'staffNotes' | 'customerMobile'> & { customerMobileMasked: string };
}> {
  const qs = new URLSearchParams();
  qs.set('code', params.code);
  if (params.token) qs.set('token', params.token);
  if (params.mobileLast4) qs.set('mobileLast4', params.mobileLast4);
  if (params.branch) qs.set('branch', params.branch);
  const resp = await fetch(`/api/shop/orders/track?${qs.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

// ============================================================================
// ERP Online Store Admin APIs (/api/online-store/*)
// ============================================================================

export async function fetchOnlineStoreSettings(): Promise<{ settings: OnlineBranchSettings }> {
  const resp = await fetch('/api/online-store/settings', {
    headers: buildStaffHeaders(),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function saveOnlineStoreSettings(
  settings: Partial<OnlineBranchSettings>
): Promise<{ settings: OnlineBranchSettings }> {
  const resp = await fetch('/api/online-store/settings', {
    method: 'PUT',
    headers: buildStaffHeaders(),
    body: JSON.stringify(settings),
  });
  return parseJsonResponse(resp);
}

export async function fetchOnlineInventory(): Promise<{ items: OnlineProductInventoryRecord[] }> {
  const resp = await fetch('/api/online-store/inventory', {
    headers: buildStaffHeaders(),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function saveOnlineProductInventory(
  productId: string,
  payload: Partial<OnlineProductInventoryRecord>
): Promise<{ item: OnlineProductInventoryRecord }> {
  const resp = await fetch(`/api/online-store/inventory/${encodeURIComponent(productId)}`, {
    method: 'PUT',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function resetDailyInventoryApi(): Promise<{ updatedCount: number }> {
  const resp = await fetch('/api/online-store/inventory/reset-daily', {
    method: 'POST',
    headers: buildStaffHeaders(),
  });
  return parseJsonResponse(resp);
}

export async function fetchOnlineOrdersAdmin(filters?: {
  status?: string;
  paymentStatus?: string;
  search?: string;
}): Promise<{ orders: OnlineOrderRecord[] }> {
  const qs = new URLSearchParams();
  if (filters?.status && filters.status !== 'all') qs.set('status', filters.status);
  if (filters?.paymentStatus && filters.paymentStatus !== 'all') qs.set('paymentStatus', filters.paymentStatus);
  if (filters?.search) qs.set('search', filters.search);
  const resp = await fetch(`/api/online-store/orders?${qs.toString()}`, {
    headers: buildStaffHeaders(),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function fetchOnlineOrderDetailAdmin(orderId: string): Promise<{ order: OnlineOrderRecord }> {
  const resp = await fetch(`/api/online-store/orders/${encodeURIComponent(orderId)}`, {
    headers: buildStaffHeaders(),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function updateOnlineOrderStatusApi(
  orderId: string,
  status: OnlineOrderStatus,
  note?: string
): Promise<{ order: OnlineOrderRecord }> {
  const resp = await fetch(`/api/online-store/orders/${encodeURIComponent(orderId)}/status`, {
    method: 'PATCH',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ status, note }),
  });
  return parseJsonResponse(resp);
}

export async function assignOnlineDeliveryApi(
  orderId: string,
  payload: { courierName: string; courierPhone?: string; deliveryNote?: string; markOutForDelivery?: boolean }
): Promise<{ order: OnlineOrderRecord }> {
  const resp = await fetch(`/api/online-store/orders/${encodeURIComponent(orderId)}/assign-delivery`, {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function confirmPosPaymentApi(
  orderId: string,
  payload: {
    posTerminalId?: string;
    posTerminalName?: string;
    posRrn?: string;
    paymentChannel: 'pos' | 'cash';
    note?: string;
  }
): Promise<{ order: OnlineOrderRecord }> {
  const resp = await fetch(`/api/online-store/orders/${encodeURIComponent(orderId)}/confirm-pos-payment`, {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function linkOrderToProductionApi(
  orderId: string
): Promise<{ order: OnlineOrderRecord; productionOrderId: string }> {
  const resp = await fetch(`/api/online-store/orders/${encodeURIComponent(orderId)}/link-production`, {
    method: 'POST',
    headers: buildStaffHeaders(),
  });
  return parseJsonResponse(resp);
}

export async function enqueueOnlineOrderPrintApi(
  orderId: string,
  kind: 'receipt' | 'workshop'
): Promise<{ job: { id: string; title: string } }> {
  const resp = await fetch(`/api/online-store/orders/${encodeURIComponent(orderId)}/print`, {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ kind }),
  });
  return parseJsonResponse(resp);
}

export async function fetchPaymentGatewaysAdmin(): Promise<{
  gateways: PaymentGatewayPublicConfig[];
  transactions: OnlinePaymentTxRecord[];
}> {
  const resp = await fetch('/api/online-store/payments/gateways', {
    headers: buildStaffHeaders(),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function savePaymentGatewayAdmin(payload: {
  provider: PaymentGatewayProvider;
  enabled: boolean;
  sandbox: boolean;
  merchantId?: string;
  apiKey?: string;
  callbackBaseUrl?: string;
  currency?: 'IRR' | 'IRT';
}): Promise<{ gateways: PaymentGatewayPublicConfig[] }> {
  const resp = await fetch('/api/online-store/payments/gateways', {
    method: 'PUT',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

// ============================================================================
// Unified CRM APIs (/api/crm/*)
// ============================================================================

export async function fetchUnifiedCrmOverview(fallbackErpData?: unknown): Promise<{
  summary: CrmAnalyticsSummary;
  profiles: UnifiedCrmCustomerProfile[];
  followups: CrmFollowupRecord[];
}> {
  const resp = await fetch('/api/crm/overview', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ fallbackErpData }),
  });
  return parseJsonResponse(resp);
}

export async function saveCrmCustomerExtensionApi(
  mobile: string,
  payload: Partial<CrmCustomerExtension>
): Promise<{ extension: CrmCustomerExtension }> {
  const resp = await fetch(`/api/crm/customers/${encodeURIComponent(mobile)}/extension`, {
    method: 'PUT',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function createCrmFollowupApi(payload: {
  customerMobile: string;
  customerName?: string;
  orderId?: string;
  type: 'complaint' | 'followup' | 'vip_note';
  summary: string;
  assignedTo?: string;
}): Promise<{ followup: CrmFollowupRecord }> {
  const resp = await fetch('/api/crm/followups', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function updateCrmFollowupApi(
  id: string,
  status: 'open' | 'in_progress' | 'resolved',
  resolutionNote?: string
): Promise<{ ok: true }> {
  const resp = await fetch(`/api/crm/followups/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ status, resolutionNote }),
  });
  return parseJsonResponse(resp);
}

export async function logCrmExportAuditApi(count: number, segment: string): Promise<void> {
  await fetch('/api/crm/audit-export', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ count, segment }),
  }).catch(() => {});
}

// ============================================================================
// SMS Panel APIs (/api/sms/*)
// ============================================================================

export async function fetchSmsOverviewAdmin(): Promise<{
  config: SmsPublicConfig;
  templates: SmsTemplateRecord[];
  logs: SmsLogRecord[];
  campaigns: SmsCampaignRecord[];
}> {
  const resp = await fetch('/api/sms/overview', {
    headers: buildStaffHeaders(),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function saveSmsConfigAdmin(payload: {
  provider: SmsProviderType;
  enabled: boolean;
  transactionalEnabled: boolean;
  promotionalEnabled: boolean;
  apiKey?: string;
  senderLine?: string;
  username?: string;
  password?: string;
  maxBatchSize?: number;
}): Promise<{ config: SmsPublicConfig }> {
  const resp = await fetch('/api/sms/config', {
    method: 'PUT',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function saveSmsTemplateAdmin(payload: {
  eventKey: SmsTemplateRecord['eventKey'];
  titleFa?: string;
  bodyTemplate: string;
  providerTemplateName?: string;
  enabled: boolean;
}): Promise<{ templates: SmsTemplateRecord[] }> {
  const resp = await fetch('/api/sms/templates', {
    method: 'PUT',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function sendTestSmsAdmin(mobile: string, message: string): Promise<{ ok: boolean; log: SmsLogRecord }> {
  const resp = await fetch('/api/sms/test', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ mobile, message }),
  });
  const data = (await resp.json().catch(() => null)) as any;
  if (!data?.log && !resp.ok) {
    throw new Error(data?.error || 'خطا در ارسال پیامک تست');
  }
  return data;
}

export async function runSmsCampaignAdmin(payload: {
  title: string;
  segment: SmsCampaignRecord['segment'];
  messageBody: string;
  fallbackErpData?: unknown;
}): Promise<{ campaign: SmsCampaignRecord }> {
  const resp = await fetch('/api/sms/campaigns', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}
