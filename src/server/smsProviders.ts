/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Production-ready Iranian SMS provider adapters (Server-Side Only):
 *  - Kavenegar (https://api.kavenegar.com)
 *  - Melipayamak (https://rest.payamak-panel.com)
 *
 * SECURITY & COMPLIANCE:
 *  - Disabled / unconfigured by default until real credentials are configured.
 *  - Never simulates fake "sent" success when unconfigured.
 *  - Keeps API keys & passwords strictly server-side.
 */

import { normalizeIranianMobile, isValidIranianMobile, type SmsProviderType } from '../shared/onlineStore.ts';

export interface ResolvedSmsCredentials {
  provider: SmsProviderType;
  enabled: boolean;
  transactionalEnabled: boolean;
  promotionalEnabled: boolean;
  apiKey: string;
  senderLine: string;
  username: string;
  password: string;
  maxBatchSize: number;
  configuredViaEnv: boolean;
  kavenegarOtpTemplate?: string;
}

export interface KavenegarLookupParams {
  template: string;
  token: string;
  token2?: string;
  token3?: string;
  token10?: string;
  token20?: string;
  type?: 'sms' | 'call';
}

export interface SmsSendResult {
  ok: boolean;
  status: 'sent' | 'failed' | 'skipped_unconfigured';
  providerMessageId?: string;
  error?: string;
}

const SMS_TIMEOUT_MS = 12_000;

export function hasSmsCredentials(creds: ResolvedSmsCredentials): boolean {
  if (creds.provider === 'kavenegar') {
    return Boolean(creds.apiKey && creds.apiKey.trim().length >= 8);
  }
  if (creds.provider === 'melipayamak') {
    return Boolean(
      creds.username.trim() &&
      creds.password.trim() &&
      creds.senderLine.trim()
    );
  }
  return false;
}

export function renderSmsTemplate(
  template: string,
  vars: Record<string, string | number | undefined>
): string {
  return String(template || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key) => {
    const val = vars[key];
    return val === undefined || val === null ? '' : String(val);
  });
}

function sanitizeStrictLookupToken(raw: string): string {
  // Kavenegar token / token2 / token3 cannot contain spaces (returns error 431).
  return String(raw || '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 100);
}

function sanitizeSpacedLookupToken(raw: string, maxSpaces: number): string {
  // Kavenegar token10 allows up to 4 spaces; token20 allows up to 8 spaces.
  const parts = String(raw || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length <= maxSpaces + 1) return parts.join(' ').slice(0, 100);
  const head = parts.slice(0, maxSpaces);
  const tail = parts.slice(maxSpaces).join('-');
  return [...head, tail].join(' ').slice(0, 100);
}

export async function sendKavenegarVerifyLookup(
  creds: ResolvedSmsCredentials,
  recipientMobileRaw: string,
  lookup: KavenegarLookupParams
): Promise<SmsSendResult> {
  const mobile = normalizeIranianMobile(recipientMobileRaw);
  if (!isValidIranianMobile(mobile)) {
    return {
      ok: false,
      status: 'failed',
      error: 'شماره موبایل گیرنده معتبر نیست.',
    };
  }

  if (!creds.enabled || creds.provider !== 'kavenegar' || !hasSmsCredentials(creds)) {
    return {
      ok: false,
      status: 'skipped_unconfigured',
      error: 'سرویس کاوه‌نگار هنوز پیکربندی یا فعال نشده است.',
    };
  }

  const templateName = String(lookup.template || '').trim();
  if (!templateName || /\s/.test(templateName)) {
    return {
      ok: false,
      status: 'failed',
      error: 'نام الگوی اعتبارسنجی کاوه‌نگار نامعتبر است (بدون فاصله و مطابق پنل کاوه‌نگار وارد شود).',
    };
  }

  const token = sanitizeStrictLookupToken(lookup.token);
  if (!token) {
    return {
      ok: false,
      status: 'failed',
      error: 'مقدار token برای الگوی اعتبارسنجی کاوه‌نگار خالی است.',
    };
  }

  const endpoint = `https://api.kavenegar.com/v1/${encodeURIComponent(creds.apiKey.trim())}/verify/lookup.json`;
  const params = new URLSearchParams();
  params.set('receptor', mobile);
  params.set('template', templateName);
  params.set('token', token);
  if (lookup.token2 && sanitizeStrictLookupToken(lookup.token2)) {
    params.set('token2', sanitizeStrictLookupToken(lookup.token2));
  }
  if (lookup.token3 && sanitizeStrictLookupToken(lookup.token3)) {
    params.set('token3', sanitizeStrictLookupToken(lookup.token3));
  }
  if (lookup.token10 && sanitizeSpacedLookupToken(lookup.token10, 4)) {
    params.set('token10', sanitizeSpacedLookupToken(lookup.token10, 4));
  }
  if (lookup.token20 && sanitizeSpacedLookupToken(lookup.token20, 8)) {
    params.set('token20', sanitizeSpacedLookupToken(lookup.token20, 8));
  }
  if (lookup.type === 'call') {
    params.set('type', 'call');
  }

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(SMS_TIMEOUT_MS),
    });

    const data = (await resp.json().catch(() => null)) as any;
    const returnStatus = Number(data?.return?.status);
    if (resp.ok && returnStatus === 200) {
      const msgId = String(data?.entries?.[0]?.messageid || '');
      return {
        ok: true,
        status: 'sent',
        providerMessageId: msgId || undefined,
      };
    }

    return {
      ok: false,
      status: 'failed',
      error: String(data?.return?.message || `خطای الگوی اعتبارسنجی کاوه‌نگار (کد ${returnStatus || resp.status})`),
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 'failed',
      error: `عدم ارتباط با کاوه‌نگار (Verify Lookup): ${err?.message || 'Timeout'}`,
    };
  }
}

export async function sendSmsViaProvider(
  creds: ResolvedSmsCredentials,
  recipientMobileRaw: string,
  messageBody: string
): Promise<SmsSendResult> {
  const mobile = normalizeIranianMobile(recipientMobileRaw);
  if (!isValidIranianMobile(mobile)) {
    return {
      ok: false,
      status: 'failed',
      error: 'شماره موبایل گیرنده معتبر نیست.',
    };
  }

  if (!creds.enabled || creds.provider === 'none' || !hasSmsCredentials(creds)) {
    return {
      ok: false,
      status: 'skipped_unconfigured',
      error: 'پنل پیامک هنوز پیکربندی یا فعال نشده است.',
    };
  }

  const body = String(messageBody || '').trim();
  if (!body) {
    return {
      ok: false,
      status: 'failed',
      error: 'متن پیامک خالی است.',
    };
  }

  if (creds.provider === 'kavenegar') {
    return sendKavenegar(creds, mobile, body);
  }
  if (creds.provider === 'melipayamak') {
    return sendMelipayamak(creds, mobile, body);
  }

  return {
    ok: false,
    status: 'skipped_unconfigured',
    error: 'سرویس‌دهنده پیامک انتخاب نشده است.',
  };
}

async function sendKavenegar(
  creds: ResolvedSmsCredentials,
  mobile: string,
  message: string
): Promise<SmsSendResult> {
  const endpoint = `https://api.kavenegar.com/v1/${encodeURIComponent(creds.apiKey.trim())}/sms/send.json`;
  const params = new URLSearchParams();
  params.set('receptor', mobile);
  params.set('message', message);
  if (creds.senderLine.trim()) {
    params.set('sender', creds.senderLine.trim());
  }

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(SMS_TIMEOUT_MS),
    });

    const data = (await resp.json().catch(() => null)) as any;
    const returnStatus = Number(data?.return?.status);
    if (resp.ok && returnStatus === 200) {
      const msgId = String(data?.entries?.[0]?.messageid || '');
      return {
        ok: true,
        status: 'sent',
        providerMessageId: msgId || undefined,
      };
    }

    return {
      ok: false,
      status: 'failed',
      error: String(data?.return?.message || `خطای کاوه‌نگار (کد ${returnStatus || resp.status})`),
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 'failed',
      error: `عدم ارتباط با کاوه‌نگار: ${err?.message || 'Timeout'}`,
    };
  }
}

async function sendMelipayamak(
  creds: ResolvedSmsCredentials,
  mobile: string,
  message: string
): Promise<SmsSendResult> {
  const endpoint = 'https://rest.payamak-panel.com/api/SendSMS/SendSMS';
  const params = new URLSearchParams();
  params.set('username', creds.username.trim());
  params.set('password', creds.password.trim());
  params.set('to', mobile);
  params.set('from', creds.senderLine.trim());
  params.set('text', message);
  params.set('isflash', 'false');

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(SMS_TIMEOUT_MS),
    });

    const data = (await resp.json().catch(() => null)) as any;
    const retStatus = Number(data?.RetStatus);
    if (resp.ok && retStatus === 1) {
      return {
        ok: true,
        status: 'sent',
        providerMessageId: String(data?.Value || '') || undefined,
      };
    }

    return {
      ok: false,
      status: 'failed',
      error: String(data?.StrRetStatus || `خطای ملی‌پیامک (کد ${retStatus || resp.status})`),
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 'failed',
      error: `عدم ارتباط با ملی‌پیامک: ${err?.message || 'Timeout'}`,
    };
  }
}
