/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Typed API Client for Gatan Online Storefront, Orders, Iranian Payments, Unified CRM & SMS.
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import type {
  AutoDeliveryQuote,
  CourierAvailability,
  CourierFinanceSummary,
  CourierSettlementRecord,
  CourierSettlementType,
  CrmAnalyticsSummary,
  CrmCustomerExtension,
  CrmFollowupRecord,
  FulfillmentType,
  OnlineBranchSettings,
  OnlineCourierRecord,
  OnlineDeliveryRecord,
  OnlineOrderRecord,
  OnlineOrderStatus,
  OnlinePaymentMethod,
  OnlinePaymentTxRecord,
  OnlineProductInventoryRecord,
  OnlineProductReviewRecord,
  OnlinePromoCodeRecord,
  PaymentGatewayProvider,
  PaymentGatewayPublicConfig,
  ProductRatingSummary,
  ProductReviewStatus,
  PromoDiscountType,
  PromoValidationResult,
  PublicShopCatalogPayload,
  ShopBranchGeoInfo,
  ShopCustomerAddress,
  ShopCustomerProfile,
  SmsCampaignRecord,
  SmsLogRecord,
  SmsProviderType,
  SmsPublicConfig,
  SmsTemplateRecord,
  UnifiedCrmCustomerProfile,
} from '../shared/onlineStore';

// In-memory customer session token (paired with server HttpOnly cookie — NEVER stored in localStorage)
let inMemoryShopCustomerToken = '';

export function setShopCustomerToken(token: string): void {
  inMemoryShopCustomerToken = String(token || '').trim();
}

export function getShopCustomerToken(): string {
  return inMemoryShopCustomerToken;
}

function buildCustomerHeaders(includeJson = true): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (includeJson) headers['Content-Type'] = 'application/json';
  if (inMemoryShopCustomerToken) {
    headers.Authorization = `Bearer ${inMemoryShopCustomerToken}`;
  }
  return headers;
}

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

export async function requestCustomerOtpApi(payload: {
  mobile: string;
  branchId?: string;
}): Promise<{
  mobile: string;
  expiresInSeconds: number;
  cooldownSeconds: number;
  smsDelivered: boolean;
  smsMode: 'live_sms' | 'test_unconfigured';
  demoOtpCode?: string;
  isExistingCustomer: boolean;
}> {
  const resp = await fetch('/api/shop/auth/request-otp', {
    method: 'POST',
    credentials: 'include',
    headers: buildCustomerHeaders(true),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function verifyCustomerOtpApi(payload: {
  mobile: string;
  code: string;
  fullName?: string;
  birthdayJalali?: string;
  defaultBranchId?: string;
  marketingSmsOptIn?: boolean;
}): Promise<{
  token: string;
  customer: ShopCustomerProfile;
  needsProfileCompletion: boolean;
}> {
  const resp = await fetch('/api/shop/auth/verify-otp', {
    method: 'POST',
    credentials: 'include',
    headers: buildCustomerHeaders(true),
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{
    token: string;
    customer: ShopCustomerProfile;
    needsProfileCompletion: boolean;
  }>(resp);
  if (data.token) setShopCustomerToken(data.token);
  return data;
}

export async function fetchShopCustomerMeApi(): Promise<{
  authenticated: boolean;
  customer: ShopCustomerProfile | null;
}> {
  const resp = await fetch('/api/shop/auth/me', {
    method: 'GET',
    credentials: 'include',
    headers: buildCustomerHeaders(false),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function updateShopCustomerProfileApi(payload: {
  fullName?: string;
  birthdayJalali?: string;
  defaultBranchId?: string;
  savedAddresses?: ShopCustomerAddress[];
  marketingSmsOptIn?: boolean;
  branchId?: string;
}): Promise<{ customer: ShopCustomerProfile }> {
  const resp = await fetch('/api/shop/auth/profile', {
    method: 'PUT',
    credentials: 'include',
    headers: buildCustomerHeaders(true),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function logoutShopCustomerApi(): Promise<void> {
  await fetch('/api/shop/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers: buildCustomerHeaders(false),
  }).catch(() => {});
  setShopCustomerToken('');
}

export async function fetchShopCustomerOrdersApi(branch?: string): Promise<{
  orders: OnlineOrderRecord[];
}> {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const resp = await fetch(`/api/shop/auth/orders${qs}`, {
    method: 'GET',
    credentials: 'include',
    headers: buildCustomerHeaders(false),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function fetchPublicBranchesGeoApi(): Promise<{
  branches: ShopBranchGeoInfo[];
}> {
  const resp = await fetch('/api/shop/branches-geo', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function fetchAutoDeliveryQuoteApi(payload: {
  branchId?: string;
  branchSlug?: string;
  customerLat: number;
  customerLng: number;
  subtotalRial: number;
}): Promise<{ branchId: string; quote: AutoDeliveryQuote }> {
  const resp = await fetch('/api/shop/delivery-quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function reverseGeocodeApi(
  lat: number,
  lng: number
): Promise<{ displayAddress: string; neighbourhood?: string; road?: string; city?: string }> {
  const resp = await fetch(
    `/api/shop/geocode/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`,
    { method: 'GET', headers: { Accept: 'application/json' } }
  );
  return parseJsonResponse(resp);
}

export async function searchGeocodeAddressApi(
  query: string
): Promise<{ results: Array<{ label: string; lat: number; lng: number }> }> {
  const resp = await fetch(`/api/shop/geocode/search?q=${encodeURIComponent(query)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  return parseJsonResponse(resp);
}

export async function submitPublicOnlineOrder(payload: {
  branchId?: string;
  branchSlug?: string;
  idempotencyKey: string;
  customerName: string;
  customerMobile: string;
  customerBirthdayJalali?: string;
  fulfillmentType: FulfillmentType;
  paymentMethod: OnlinePaymentMethod;
  deliveryZoneId?: string;
  deliveryAddress?: string;
  deliveryNotes?: string;
  customerLat?: number | null;
  customerLng?: number | null;
  requestedSlot?: string;
  promoCode?: string;
  marketingSmsOptIn?: boolean;
  items: Array<{
    productId: string;
    quantity: number;
    saleTypeId?: string;
    packagingOptionId?: string;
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
    credentials: 'include',
    headers: buildCustomerHeaders(true),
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

export async function deleteOnlineOrderAdminApi(orderId: string): Promise<{
  deleted: {
    id: string;
    publicOrderCode: string;
    customerName: string;
    totalRial: number;
    restoredStock: boolean;
  };
}> {
  const resp = await fetch(`/api/online-store/orders/${encodeURIComponent(orderId)}`, {
    method: 'DELETE',
    headers: buildStaffHeaders(),
  });
  return parseJsonResponse(resp);
}

export async function assignOnlineDeliveryApi(
  orderId: string,
  payload: {
    courierId?: string;
    courierName: string;
    courierPhone?: string;
    courierWageRial?: number;
    courierTipRial?: number;
    deliveryNote?: string;
    markOutForDelivery?: boolean;
  }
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
  kind: 'receipt' | 'workshop' | 'courier',
  mode: 'enqueue' | 'direct' = 'enqueue'
): Promise<{ job?: { id: string; title: string }; title: string; bodyHtml: string }> {
  const resp = await fetch(`/api/online-store/orders/${encodeURIComponent(orderId)}/print`, {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ kind, mode }),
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
// Courier Fleet & Financial Management APIs (/api/online-store/couriers/*)
// ============================================================================

export interface CourierDeliveryLedgerRow extends OnlineDeliveryRecord {
  publicOrderCode: string;
  orderStatus: string;
  paymentMethod: string;
  paymentStatus: string;
  customerName: string;
  customerMobile: string;
  deliveryAddress: string;
  orderTotalRial: number;
  orderCreatedAt: string;
}

export async function fetchCourierFinanceOverviewApi(): Promise<{
  summary: CourierFinanceSummary;
  couriers: OnlineCourierRecord[];
  deliveries: CourierDeliveryLedgerRow[];
  settlements: CourierSettlementRecord[];
}> {
  const resp = await fetch('/api/online-store/couriers/overview', {
    headers: buildStaffHeaders(),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function saveCourierAdminApi(
  payload: Partial<OnlineCourierRecord> & { id?: string }
): Promise<{ courier: OnlineCourierRecord }> {
  const url = payload.id
    ? `/api/online-store/couriers/${encodeURIComponent(payload.id)}`
    : '/api/online-store/couriers';
  const resp = await fetch(url, {
    method: payload.id ? 'PUT' : 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function updateCourierAvailabilityApi(
  courierId: string,
  availability: CourierAvailability
): Promise<{ courier: OnlineCourierRecord }> {
  const resp = await fetch(`/api/online-store/couriers/${encodeURIComponent(courierId)}/availability`, {
    method: 'PATCH',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ availability }),
  });
  return parseJsonResponse(resp);
}

export async function deleteCourierAdminApi(courierId: string): Promise<{ ok: true }> {
  const resp = await fetch(`/api/online-store/couriers/${encodeURIComponent(courierId)}`, {
    method: 'DELETE',
    headers: buildStaffHeaders(),
  });
  return parseJsonResponse(resp);
}

export async function updateDeliveryFinancialsApi(
  orderId: string,
  payload: {
    courierWageRial?: number;
    courierTipRial?: number;
    codCollectedRial?: number;
    codSettled?: boolean;
    wageSettled?: boolean;
    deliveryNote?: string;
  }
): Promise<{ delivery: OnlineDeliveryRecord }> {
  const resp = await fetch(`/api/online-store/deliveries/${encodeURIComponent(orderId)}/financials`, {
    method: 'PATCH',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function createCourierSettlementApi(payload: {
  courierId: string;
  type: CourierSettlementType;
  amountRial: number;
  paymentMethod: 'bank_transfer' | 'cash' | 'pos' | 'offset';
  referenceNo?: string;
  note?: string;
  markAllUnsettledTrips?: boolean;
  recordInTreasury?: boolean;
}): Promise<{ settlement: CourierSettlementRecord }> {
  const resp = await fetch('/api/online-store/courier-settlements', {
    method: 'POST',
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

export async function sendTestSmsAdmin(
  mobile: string,
  message: string,
  lookupOptions?: {
    lookupTemplateName?: string;
    lookupToken?: string;
    lookupToken2?: string;
    lookupToken10?: string;
  }
): Promise<{ ok: boolean; log: SmsLogRecord }> {
  const resp = await fetch('/api/sms/test', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify({
      mobile,
      message,
      ...(lookupOptions || {}),
    }),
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

// ============================================================================
// Promo Codes, Customer Wishlist & Product Reviews APIs
// ============================================================================

export async function validatePromoCodeApi(payload: {
  branchId?: string;
  branchSlug?: string;
  code: string;
  subtotalRial: number;
  customerMobile?: string;
}): Promise<PromoValidationResult> {
  const resp = await fetch('/api/shop/promo/validate', {
    method: 'POST',
    credentials: 'include',
    headers: buildCustomerHeaders(true),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function fetchCustomerWishlistApi(branch?: string): Promise<{
  authenticated: boolean;
  productIds: string[];
}> {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const resp = await fetch(`/api/shop/wishlist${qs}`, {
    method: 'GET',
    credentials: 'include',
    headers: buildCustomerHeaders(false),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function addCustomerWishlistApi(
  productId: string,
  branchId?: string
): Promise<{ productIds: string[] }> {
  const resp = await fetch('/api/shop/wishlist', {
    method: 'POST',
    credentials: 'include',
    headers: buildCustomerHeaders(true),
    body: JSON.stringify({ productId, branchId }),
  });
  return parseJsonResponse(resp);
}

export async function removeCustomerWishlistApi(
  productId: string,
  branch?: string
): Promise<{ productIds: string[] }> {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const resp = await fetch(`/api/shop/wishlist/${encodeURIComponent(productId)}${qs}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: buildCustomerHeaders(false),
  });
  return parseJsonResponse(resp);
}

export async function mergeCustomerWishlistApi(
  productIds: string[],
  branchId?: string
): Promise<{ productIds: string[] }> {
  const resp = await fetch('/api/shop/wishlist/merge', {
    method: 'POST',
    credentials: 'include',
    headers: buildCustomerHeaders(true),
    body: JSON.stringify({ productIds, branchId }),
  });
  return parseJsonResponse(resp);
}

export async function fetchProductReviewsApi(
  productId: string,
  branch?: string
): Promise<{
  reviews: OnlineProductReviewRecord[];
  summary: ProductRatingSummary;
}> {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const resp = await fetch(`/api/shop/products/${encodeURIComponent(productId)}/reviews${qs}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function fetchFeaturedReviewsApi(
  branch?: string,
  limit = 6
): Promise<{ reviews: OnlineProductReviewRecord[] }> {
  const qs = new URLSearchParams();
  if (branch) qs.set('branch', branch);
  qs.set('limit', String(limit));
  const resp = await fetch(`/api/shop/reviews/featured?${qs.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function submitProductReviewApi(
  productId: string,
  payload: {
    branchId?: string;
    productName?: string;
    authorName: string;
    rating: number;
    comment: string;
  }
): Promise<{ review: OnlineProductReviewRecord; messageFa: string }> {
  const resp = await fetch(`/api/shop/products/${encodeURIComponent(productId)}/reviews`, {
    method: 'POST',
    credentials: 'include',
    headers: buildCustomerHeaders(true),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function fetchPromoCodesAdmin(): Promise<{ promoCodes: OnlinePromoCodeRecord[] }> {
  const resp = await fetch('/api/online-store/promo-codes', {
    method: 'GET',
    headers: buildStaffHeaders(),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function savePromoCodeAdmin(payload: {
  id?: string;
  code: string;
  titleFa?: string;
  discountType: PromoDiscountType;
  discountValue: number;
  maxDiscountRial?: number;
  minOrderRial?: number;
  maxUsesTotal?: number;
  maxUsesPerCustomer?: number;
  startsAt?: string | null;
  expiresAt?: string | null;
  isActive?: boolean;
}): Promise<{ promoCode: OnlinePromoCodeRecord }> {
  const url = payload.id
    ? `/api/online-store/promo-codes/${encodeURIComponent(payload.id)}`
    : '/api/online-store/promo-codes';
  const resp = await fetch(url, {
    method: payload.id ? 'PUT' : 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function deletePromoCodeAdminApi(id: string): Promise<{ ok: boolean }> {
  const resp = await fetch(`/api/online-store/promo-codes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: buildStaffHeaders(),
  });
  return parseJsonResponse(resp);
}

export async function fetchReviewsAdminApi(
  status?: ProductReviewStatus | 'all'
): Promise<{ reviews: OnlineProductReviewRecord[] }> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  const resp = await fetch(`/api/online-store/reviews${qs}`, {
    method: 'GET',
    headers: buildStaffHeaders(),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function moderateReviewAdminApi(
  id: string,
  payload: { status: ProductReviewStatus; adminReply?: string }
): Promise<{ review: OnlineProductReviewRecord }> {
  const resp = await fetch(`/api/online-store/reviews/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: buildStaffHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function deleteReviewAdminApi(id: string): Promise<{ ok: boolean }> {
  const resp = await fetch(`/api/online-store/reviews/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: buildStaffHeaders(),
  });
  return parseJsonResponse(resp);
}

// ============================================================================
// Online Store Registered Customers Admin APIs
// ============================================================================

export interface OnlineStoreAdminCustomerRecord extends ShopCustomerProfile {
  ordersCount: number;
  totalSpentRial: number;
  lastOrderAt?: string | null;
  erpCustomerId?: string | null;
  erpCustomerCode?: string | null;
}

export async function fetchOnlineStoreCustomersApi(
  search?: string,
  branchOverride?: string
): Promise<{ customers: OnlineStoreAdminCustomerRecord[] }> {
  const qs = search && search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
  const resp = await fetch(`/api/online-store/customers${qs}`, {
    method: 'GET',
    headers: buildStaffHeaders(branchOverride),
    cache: 'no-store',
  });
  return parseJsonResponse(resp);
}

export async function updateOnlineStoreCustomerApi(
  customerId: string,
  payload: {
    fullName?: string;
    birthdayJalali?: string;
    defaultBranchId?: string | null;
    savedAddresses?: ShopCustomerAddress[];
    marketingSmsOptIn?: boolean;
  },
  branchOverride?: string
): Promise<{ customer: ShopCustomerProfile }> {
  const resp = await fetch(`/api/online-store/customers/${encodeURIComponent(customerId)}`, {
    method: 'PUT',
    headers: buildStaffHeaders(branchOverride),
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(resp);
}

export async function deleteOnlineStoreCustomerApi(
  customerId: string,
  branchOverride?: string
): Promise<{ ok: boolean }> {
  const resp = await fetch(`/api/online-store/customers/${encodeURIComponent(customerId)}`, {
    method: 'DELETE',
    headers: buildStaffHeaders(branchOverride),
  });
  return parseJsonResponse(resp);
}

export async function syncOnlineStoreCustomersToErpApi(
  periodId?: string,
  branchOverride?: string
): Promise<{ customers: OnlineStoreAdminCustomerRecord[] }> {
  const resp = await fetch('/api/online-store/customers/sync-erp', {
    method: 'POST',
    headers: buildStaffHeaders(branchOverride),
    body: JSON.stringify({ periodId }),
  });
  return parseJsonResponse(resp);
}


