/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Typed API Client for Customer Cashback Campaigns, Customer Wallet,
 * Checkout Cashback/Wallet Preview, and Cashier POS Wallet Desk.
 */

import { getAuthToken, getSyncBranchId } from './postgresSyncService';
import { getShopCustomerToken } from './onlineStoreService';
import type {
  AdminCashbackGrantDirectoryItem,
  AdminWalletDirectoryItem,
  CashbackAdminOverview,
  CashbackCampaignRecord,
  CashbackCampaignStatus,
  CashbackEligibleOrderLine,
  CustomerWalletRecord,
  CustomerWalletReservationRecord,
  CustomerWalletSummaryPayload,
  OrderWalletAndCashbackPreview,
  UpsertCashbackCampaignInput,
} from '../shared/cashbackWallet';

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

function buildCustomerHeaders(includeJson = true): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (includeJson) headers['Content-Type'] = 'application/json';
  const tok = getShopCustomerToken();
  if (tok) headers.Authorization = `Bearer ${tok}`;
  return headers;
}

async function parseJson<T>(resp: Response): Promise<T> {
  const data = (await resp.json().catch(() => null)) as any;
  if (!resp.ok || data?.ok === false) {
    throw new Error(data?.error || `خطا در ارتباط با سرور (${resp.status})`);
  }
  return data as T;
}

// ============================================================================
// Customer Storefront Wallet & Preview APIs
// ============================================================================

export async function fetchCustomerWalletApi(branch?: string): Promise<CustomerWalletSummaryPayload> {
  const qs = branch ? `?branch=${encodeURIComponent(branch)}` : '';
  const resp = await fetch(`/api/shop/customer/wallet${qs}`, {
    method: 'GET',
    headers: buildCustomerHeaders(false),
    credentials: 'include',
  });
  const data = await parseJson<{ ok: true; wallet: CustomerWalletSummaryPayload }>(resp);
  return data.wallet;
}

export async function previewShopCashbackAndWalletApi(payload: {
  branchId?: string;
  branchSlug?: string;
  lines: CashbackEligibleOrderLine[];
  orderProductsSubtotalRial: number;
  promoDiscountRial?: number;
  deliveryFeeRial?: number;
  packagingFeeRial?: number;
  useWalletCredit?: boolean;
  requestedWalletCreditRial?: number;
}): Promise<OrderWalletAndCashbackPreview> {
  const resp = await fetch('/api/shop/cashback/preview', {
    method: 'POST',
    headers: buildCustomerHeaders(true),
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  const data = await parseJson<{ ok: true; preview: OrderWalletAndCashbackPreview }>(resp);
  return data.preview;
}

// ============================================================================
// Admin Cashback Campaigns & Wallet Directory APIs
// ============================================================================

export async function fetchCashbackOverviewAdminApi(): Promise<CashbackAdminOverview> {
  const resp = await fetch('/api/admin/cashback/overview', {
    method: 'GET',
    headers: buildStaffHeaders(),
  });
  const data = await parseJson<{ ok: true; overview: CashbackAdminOverview }>(resp);
  return data.overview;
}

export async function fetchCashbackCampaignsAdminApi(params?: {
  status?: CashbackCampaignStatus | 'all';
  search?: string;
}): Promise<CashbackCampaignRecord[]> {
  const qs = new URLSearchParams();
  if (params?.status && params.status !== 'all') qs.set('status', params.status);
  if (params?.search) qs.set('search', params.search);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const resp = await fetch(`/api/admin/cashback/campaigns${suffix}`, {
    method: 'GET',
    headers: buildStaffHeaders(),
  });
  const data = await parseJson<{ ok: true; campaigns: CashbackCampaignRecord[] }>(resp);
  return data.campaigns || [];
}

export async function saveCashbackCampaignAdminApi(
  input: UpsertCashbackCampaignInput
): Promise<CashbackCampaignRecord> {
  const isEdit = Boolean(input.id);
  const url = isEdit
    ? `/api/admin/cashback/campaigns/${encodeURIComponent(input.id!)}`
    : '/api/admin/cashback/campaigns';
  const resp = await fetch(url, {
    method: isEdit ? 'PUT' : 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify(input),
  });
  const data = await parseJson<{ ok: true; campaign: CashbackCampaignRecord }>(resp);
  return data.campaign;
}

export async function updateCashbackCampaignStatusAdminApi(
  id: string,
  status: CashbackCampaignStatus
): Promise<CashbackCampaignRecord> {
  const resp = await fetch(`/api/admin/cashback/campaigns/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ status }),
  });
  const data = await parseJson<{ ok: true; campaign: CashbackCampaignRecord }>(resp);
  return data.campaign;
}

export async function deleteCashbackCampaignAdminApi(id: string): Promise<void> {
  const resp = await fetch(`/api/admin/cashback/campaigns/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: buildStaffHeaders(),
  });
  await parseJson<{ ok: true }>(resp);
}

export async function fetchAdminCashbackGrantsApi(params?: {
  search?: string;
  status?: string;
  channel?: string;
}): Promise<AdminCashbackGrantDirectoryItem[]> {
  const qs = new URLSearchParams();
  if (params?.search) qs.set('search', params.search);
  if (params?.status && params.status !== 'all') qs.set('status', params.status);
  if (params?.channel && params.channel !== 'all') qs.set('channel', params.channel);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const resp = await fetch(`/api/admin/cashback/grants${suffix}`, {
    method: 'GET',
    headers: buildStaffHeaders(),
  });
  const data = await parseJson<{ ok: true; grants: AdminCashbackGrantDirectoryItem[] }>(resp);
  return data.grants || [];
}

export async function deleteCustomerCashbackGrantApi(
  grantId: string,
  reason?: string
): Promise<{
  ok: true;
  mode: 'deleted' | 'voided_remaining';
  grantId: string;
  customerMobile: string;
  campaignName: string;
  sourceOrderId: string;
  sourceOrderCode: string;
  removedRial: number;
  wallet: CustomerWalletRecord;
}> {
  const resp = await fetch(`/api/admin/cashback/grants/${encodeURIComponent(grantId)}`, {
    method: 'DELETE',
    headers: buildStaffHeaders(),
    body: JSON.stringify(reason ? { reason } : {}),
  });
  return parseJson(resp);
}

export async function deleteCustomerWalletAllCashbackApi(
  mobile: string,
  reason?: string
): Promise<{
  ok: true;
  customerMobile: string;
  deletedCount: number;
  voidedRemainingCount: number;
  skippedCount: number;
  removedRial: number;
}> {
  const resp = await fetch(`/api/admin/cashback/wallets/${encodeURIComponent(mobile)}/grants`, {
    method: 'DELETE',
    headers: buildStaffHeaders(),
    body: JSON.stringify(reason ? { reason } : {}),
  });
  return parseJson(resp);
}

export async function fetchAdminWalletDirectoryApi(
  search?: string
): Promise<AdminWalletDirectoryItem[]> {
  const qs = search ? `?search=${encodeURIComponent(search)}` : '';
  const resp = await fetch(`/api/admin/cashback/wallets${qs}`, {
    method: 'GET',
    headers: buildStaffHeaders(),
  });
  const data = await parseJson<{ ok: true; wallets: AdminWalletDirectoryItem[] }>(resp);
  return data.wallets || [];
}

export async function fetchCustomerWalletDetailAdminApi(
  mobile: string
): Promise<CustomerWalletSummaryPayload> {
  const resp = await fetch(`/api/admin/cashback/wallets/${encodeURIComponent(mobile)}`, {
    method: 'GET',
    headers: buildStaffHeaders(),
  });
  const data = await parseJson<{ ok: true; wallet: CustomerWalletSummaryPayload }>(resp);
  return data.wallet;
}

// ============================================================================
// Cashier POS Wallet Desk APIs (No OTP — Instant Sepidar Counter Flow)
// ============================================================================

export async function lookupWalletForPosDeskApi(
  mobile: string
): Promise<CustomerWalletSummaryPayload> {
  const resp = await fetch('/api/admin/cashback/pos-desk/lookup', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ mobile }),
  });
  const data = await parseJson<{ ok: true; wallet: CustomerWalletSummaryPayload }>(resp);
  return data.wallet;
}

export async function reserveWalletForPosDeskApi(input: {
  customerMobile: string;
  invoiceAmountRial: number;
  requestedAmountRial?: number;
  posInvoiceNumber?: string;
  ttlMinutes?: number;
}): Promise<{
  ok: true;
  reservedRial: number;
  payableAfterWalletRial: number;
  reservation: CustomerWalletReservationRecord;
}> {
  const resp = await fetch('/api/admin/cashback/pos-desk/reserve', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify(input),
  });
  return parseJson(resp);
}

export async function consumeWalletAtPosDeskApi(input: {
  reservationId?: string;
  orderId?: string;
  customerMobile?: string;
  invoiceAmountRial?: number;
  requestedAmountRial?: number;
  posInvoiceNumber?: string;
  note?: string;
}): Promise<{
  ok: true;
  consumedRial: number;
  payableAfterWalletRial?: number;
  reservation: CustomerWalletReservationRecord;
}> {
  const resp = await fetch('/api/admin/cashback/pos-desk/consume', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify(input),
  });
  return parseJson(resp);
}

export async function releasePosDeskReservationApi(
  reservationId: string,
  reason?: string
): Promise<{ ok: true; releasedRial: number }> {
  const resp = await fetch('/api/admin/cashback/pos-desk/release', {
    method: 'POST',
    headers: buildStaffHeaders(),
    body: JSON.stringify({ reservationId, reason }),
  });
  return parseJson(resp);
}
