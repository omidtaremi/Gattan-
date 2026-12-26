/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Production-ready Iranian Payment Gateway adapters (Server-Side Only):
 *  - Zarinpal v4 (https://payment.zarinpal.com / https://sandbox.zarinpal.com)
 *  - IDPay v1.1  (https://api.idpay.ir)
 *
 * SECURITY & INTEGRITY RULES:
 *  - Never simulates or fakes a successful payment when credentials are missing.
 *  - Canonical amount input is ALWAYS integer Rials (IRR).
 *  - Uses centralized Rial -> Gateway currency conversion.
 *  - Performs strict server-to-server verification matching exact stored order amount.
 */

import { convertRialForGateway, type GatewayCurrencyCode } from '../shared/currency.ts';
import type { PaymentGatewayProvider } from '../shared/onlineStore.ts';

export interface ResolvedGatewayCredentials {
  provider: PaymentGatewayProvider;
  enabled: boolean;
  sandbox: boolean;
  merchantId: string; // Zarinpal Merchant ID (36-char UUID)
  apiKey: string; // IDPay X-API-KEY
  callbackBaseUrl: string;
  currency: GatewayCurrencyCode;
  configuredViaEnv: boolean;
}

export interface GatewayInitRequest {
  orderId: string;
  publicOrderCode: string;
  amountRial: number;
  description: string;
  callbackUrl: string;
  customerName?: string;
  customerMobile?: string;
}

export interface GatewayInitResponse {
  ok: boolean;
  authority?: string;
  paymentUrl?: string;
  gatewayCurrency: GatewayCurrencyCode;
  raw?: unknown;
  error?: string;
}

export interface GatewayVerifyRequest {
  orderId: string;
  publicOrderCode: string;
  amountRial: number;
  authority: string; // Zarinpal Authority or IDPay id
  gatewayCurrency?: GatewayCurrencyCode;
}

export interface GatewayVerifyResponse {
  ok: boolean;
  verified: boolean;
  alreadyVerified?: boolean;
  refId?: string;
  cardPanMasked?: string;
  raw?: unknown;
  error?: string;
}

const REQUEST_TIMEOUT_MS = 15_000;

export function hasGatewayCredentials(creds: ResolvedGatewayCredentials): boolean {
  if (creds.provider === 'zarinpal') {
    return Boolean(creds.merchantId && creds.merchantId.trim().length >= 8);
  }
  if (creds.provider === 'idpay') {
    return Boolean(creds.apiKey && creds.apiKey.trim().length >= 8);
  }
  return false;
}

export async function initiateGatewayPayment(
  creds: ResolvedGatewayCredentials,
  req: GatewayInitRequest
): Promise<GatewayInitResponse> {
  if (!creds.enabled || !hasGatewayCredentials(creds)) {
    return {
      ok: false,
      gatewayCurrency: creds.currency,
      error: `درگاه ${creds.provider === 'zarinpal' ? 'زرین‌پال' : 'آیدی‌پی'} هنوز پیکربندی یا فعال نشده است.`,
    };
  }

  if (!Number.isInteger(req.amountRial) || req.amountRial < 10_000) {
    return {
      ok: false,
      gatewayCurrency: creds.currency,
      error: 'مبلغ سفارش برای پرداخت آنلاین معتبر نیست (حداقل ۱,۰۰۰ تومان / ۱۰,۰۰۰ ریال).',
    };
  }

  if (creds.provider === 'zarinpal') {
    return initiateZarinpal(creds, req);
  }
  return initiateIdpay(creds, req);
}

export async function verifyGatewayPayment(
  creds: ResolvedGatewayCredentials,
  req: GatewayVerifyRequest
): Promise<GatewayVerifyResponse> {
  if (!hasGatewayCredentials(creds)) {
    return {
      ok: false,
      verified: false,
      error: 'کلیدهای درگاه پرداخت روی سرور پیکربندی نشده است.',
    };
  }
  if (creds.provider === 'zarinpal') {
    return verifyZarinpal(creds, req);
  }
  return verifyIdpay(creds, req);
}

// ---------------------------------------------------------------------------
// Zarinpal v4 Adapter
// ---------------------------------------------------------------------------

async function initiateZarinpal(
  creds: ResolvedGatewayCredentials,
  req: GatewayInitRequest
): Promise<GatewayInitResponse> {
  const baseHost = creds.sandbox
    ? 'https://sandbox.zarinpal.com'
    : 'https://payment.zarinpal.com';
  const converted = convertRialForGateway(req.amountRial, creds.currency || 'IRR');

  const body = {
    merchant_id: creds.merchantId.trim(),
    amount: converted.amount,
    currency: converted.currency,
    description: req.description.slice(0, 250),
    callback_url: req.callbackUrl,
    metadata: {
      mobile: req.customerMobile || undefined,
      order_id: req.publicOrderCode,
    },
  };

  try {
    const resp = await fetch(`${baseHost}/pg/v4/payment/request.json`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const data = (await resp.json().catch(() => null)) as any;
    const code = Number(data?.data?.code);
    const authority = String(data?.data?.authority || '').trim();

    if (resp.ok && code === 100 && authority) {
      return {
        ok: true,
        authority,
        paymentUrl: `${baseHost}/pg/StartPay/${encodeURIComponent(authority)}`,
        gatewayCurrency: converted.currency,
        raw: data,
      };
    }

    const errMsg =
      data?.errors?.message ||
      (Array.isArray(data?.errors) && data.errors[0]?.message) ||
      `خطای درگاه زرین‌پال (کد ${code || resp.status})`;

    return {
      ok: false,
      gatewayCurrency: converted.currency,
      raw: data,
      error: String(errMsg),
    };
  } catch (err: any) {
    return {
      ok: false,
      gatewayCurrency: converted.currency,
      error: `عدم ارتباط با درگاه زرین‌پال: ${err?.message || 'Timeout'}`,
    };
  }
}

async function verifyZarinpal(
  creds: ResolvedGatewayCredentials,
  req: GatewayVerifyRequest
): Promise<GatewayVerifyResponse> {
  const baseHost = creds.sandbox
    ? 'https://sandbox.zarinpal.com'
    : 'https://payment.zarinpal.com';
  const converted = convertRialForGateway(req.amountRial, req.gatewayCurrency || creds.currency || 'IRR');

  try {
    const resp = await fetch(`${baseHost}/pg/v4/payment/verify.json`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        merchant_id: creds.merchantId.trim(),
        amount: converted.amount,
        authority: req.authority.trim(),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const data = (await resp.json().catch(() => null)) as any;
    const code = Number(data?.data?.code);

    // 100 = freshly verified, 101 = already verified previously
    if (resp.ok && (code === 100 || code === 101)) {
      return {
        ok: true,
        verified: true,
        alreadyVerified: code === 101,
        refId: String(data?.data?.ref_id || ''),
        cardPanMasked: String(data?.data?.card_pan || ''),
        raw: data,
      };
    }

    const errMsg =
      data?.errors?.message ||
      `تأیید تراکنش در زرین‌پال ناموفق بود (کد ${code || resp.status})`;

    return {
      ok: false,
      verified: false,
      raw: data,
      error: String(errMsg),
    };
  } catch (err: any) {
    return {
      ok: false,
      verified: false,
      error: `خطای شبکه در تأیید زرین‌پال: ${err?.message || 'Timeout'}`,
    };
  }
}

// ---------------------------------------------------------------------------
// IDPay v1.1 Adapter (strictly IRR / Rial)
// ---------------------------------------------------------------------------

async function initiateIdpay(
  creds: ResolvedGatewayCredentials,
  req: GatewayInitRequest
): Promise<GatewayInitResponse> {
  const converted = convertRialForGateway(req.amountRial, 'IRR');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-API-KEY': creds.apiKey.trim(),
  };
  if (creds.sandbox) {
    headers['X-SANDBOX'] = '1';
  }

  try {
    const resp = await fetch('https://api.idpay.ir/v1.1/payment', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        order_id: req.publicOrderCode,
        amount: converted.amount,
        name: req.customerName || '',
        phone: req.customerMobile || '',
        desc: req.description.slice(0, 250),
        callback: req.callbackUrl,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const data = (await resp.json().catch(() => null)) as any;
    const authority = String(data?.id || '').trim();
    const link = String(data?.link || '').trim();

    if (resp.ok && authority && link) {
      return {
        ok: true,
        authority,
        paymentUrl: link,
        gatewayCurrency: 'IRR',
        raw: data,
      };
    }

    return {
      ok: false,
      gatewayCurrency: 'IRR',
      raw: data,
      error: String(data?.error_message || `خطای درگاه آیدی‌پی (کد ${data?.error_code || resp.status})`),
    };
  } catch (err: any) {
    return {
      ok: false,
      gatewayCurrency: 'IRR',
      error: `عدم ارتباط با درگاه آیدی‌پی: ${err?.message || 'Timeout'}`,
    };
  }
}

async function verifyIdpay(
  creds: ResolvedGatewayCredentials,
  req: GatewayVerifyRequest
): Promise<GatewayVerifyResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-API-KEY': creds.apiKey.trim(),
  };
  if (creds.sandbox) {
    headers['X-SANDBOX'] = '1';
  }

  try {
    const resp = await fetch('https://api.idpay.ir/v1.1/payment/verify', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        id: req.authority.trim(),
        order_id: req.publicOrderCode,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const data = (await resp.json().catch(() => null)) as any;
    const status = Number(data?.status);
    const verifiedAmount = Number(data?.amount || 0);

    // 100 = verified, 101 = already verified
    if (resp.ok && (status === 100 || status === 101)) {
      if (!Number.isFinite(verifiedAmount) || verifiedAmount <= 0 || verifiedAmount !== req.amountRial) {
        return {
          ok: false,
          verified: false,
          raw: data,
          error: 'مبلغ تأییدشده توسط درگاه آیدی‌پی نامعتبر است یا با مبلغ سفارش مطابقت ندارد.',
        };
      }
      return {
        ok: true,
        verified: true,
        alreadyVerified: status === 101,
        refId: String(data?.track_id || data?.payment?.track_id || ''),
        cardPanMasked: String(data?.payment?.card_no || ''),
        raw: data,
      };
    }

    return {
      ok: false,
      verified: false,
      raw: data,
      error: String(data?.error_message || `تأیید تراکنش آیدی‌پی ناموفق بود (وضعیت ${status || resp.status})`),
    };
  } catch (err: any) {
    return {
      ok: false,
      verified: false,
      error: `خطای شبکه در تأیید آیدی‌پی: ${err?.message || 'Timeout'}`,
    };
  }
}
