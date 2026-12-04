/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Extended Server Engine for Gatan Online Storefront & Delivery Fleet:
 *  - Customer SMS OTP Registration / Login & Verified Sessions (PostgreSQL + Dev Fallback)
 *  - Customer Profile (Name, Jalali Birthday, Saved Map Addresses, Order History)
 *  - Branch Geo Directory, Nearest Branch Lookup & OpenStreetMap Nominatim Proxy
 *  - Complete Courier Fleet Management, Dispatch Finance, COD Reconciliation & Settlements
 */

import crypto from 'node:crypto';
import {
  DEFAULT_BRANCHES,
  DEFAULT_BRANCH_ID,
} from '../shared/branches.ts';
import { toSafeIntegerRial } from '../shared/currency.ts';
import {
  DEFAULT_SMS_TEMPLATES,
  calculateAutoDeliveryQuote,
  isValidGeoCoord,
  isValidIranianMobile,
  isWithinStoreHours,
  normalizeIranianMobile,
  type AutoDeliveryQuote,
  type CourierAvailability,
  type CourierEmploymentType,
  type CourierFinanceSummary,
  type CourierPayModel,
  type CourierSettlementRecord,
  type CourierSettlementType,
  type CourierVehicleType,
  type OnlineCourierRecord,
  type OnlineDeliveryRecord,
  type OnlineOrderRecord,
  type ShopBranchGeoInfo,
  type ShopCustomerAddress,
  type ShopCustomerProfile,
} from '../shared/onlineStore.ts';
import {
  getPublicBranchesFromPg,
  isPostgresModeActive,
  loadCollectionsFromPg,
  resolveBranchRecord,
  syncCollectionsDeltaToPg,
  type PgUserPublic,
} from './pgDb.ts';
import {
  getBranchStoreSettings,
  getLocalStore,
  getReadyPool,
  invalidateCustomerReconcileCache,
  listOnlineOrders,
  listSmsTemplates,
  localCustomerAccounts,
  localCustomerOtps,
  localCustomerSessions,
  resolveSmsCredentials,
  upsertCanonicalErpCustomer,
} from './onlineStoreRepo.ts';
import {
  hasSmsCredentials,
  renderSmsTemplate,
  sendKavenegarVerifyLookup,
  sendSmsViaProvider,
} from './smsProviders.ts';

const OTP_TTL_MS = 5 * 60_000; // 5 minutes
const OTP_COOLDOWN_MS = 45_000; // 45 seconds between resends
const OTP_MAX_ATTEMPTS = 5;
const CUSTOMER_SESSION_TTL_MS = 30 * 24 * 60 * 60_000; // 30 days

const otpCooldownMap = new Map<string, number>();

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
}

function safeTimingEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function normalizeJalaliBirthday(raw: unknown): string {
  const s = String(raw || '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/-/g, '/');
  if (!s) return '';
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (!m) return '';
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1300 || y > 1420 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${y}/${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
}

function sanitizeSavedAddresses(raw: unknown): ShopCustomerAddress[] {
  if (!Array.isArray(raw)) return [];
  const out: ShopCustomerAddress[] = [];
  for (let i = 0; i < raw.length && out.length < 10; i++) {
    const a = raw[i] as any;
    if (!a || typeof a !== 'object') continue;
    const address = String(a.address || '').trim().slice(0, 350);
    if (!address) continue;
    const lat = Number(a.lat);
    const lng = Number(a.lng);
    if (!isValidGeoCoord(lat, lng)) continue;
    out.push({
      id: String(a.id || `caddr-${Date.now()}-${i}`).trim().slice(0, 64),
      label: String(a.label || 'منزل').trim().slice(0, 60) || 'منزل',
      address,
      plaque: String(a.plaque || '').trim().slice(0, 24) || undefined,
      unit: String(a.unit || '').trim().slice(0, 24) || undefined,
      floor: String(a.floor || '').trim().slice(0, 24) || undefined,
      lat,
      lng,
      isDefault: Boolean(a.isDefault),
    });
  }
  return out;
}

function mapCustomerAccountRow(row: any): ShopCustomerProfile {
  return {
    id: String(row.id),
    mobile: String(row.mobile),
    mobileVerified: Boolean(row.mobile_verified),
    fullName: String(row.full_name || ''),
    birthdayJalali: String(row.birthday_jalali || ''),
    defaultBranchId: row.default_branch_id || undefined,
    savedAddresses: sanitizeSavedAddresses(row.saved_addresses_json),
    marketingSmsOptIn: Boolean(row.marketing_sms_opt_in),
    verifiedAt: row.verified_at ? new Date(row.verified_at).toISOString() : undefined,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : undefined,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

// Customer accounts live centrally in the primary/default branch DB so customers work seamlessly across ALL branches
async function getAuthPool() {
  return getReadyPool(DEFAULT_BRANCH_ID);
}

// ============================================================================
// 1. CUSTOMER SMS OTP AUTHENTICATION & PROFILE MANAGEMENT
// ============================================================================

export async function requestCustomerOtp(params: {
  mobile: string;
  branchId?: string;
  ipAddress?: string;
}): Promise<{
  mobile: string;
  expiresInSeconds: number;
  cooldownSeconds: number;
  smsDelivered: boolean;
  smsMode: 'live_sms' | 'test_unconfigured';
  demoOtpCode?: string;
  isExistingCustomer: boolean;
}> {
  const mobile = normalizeIranianMobile(params.mobile);
  if (!isValidIranianMobile(mobile)) {
    throw new Error('شماره موبایل معتبر نیست (مثال: 09123456789).');
  }

  const now = Date.now();
  const lastSent = otpCooldownMap.get(mobile) || 0;
  const elapsed = now - lastSent;
  if (elapsed < OTP_COOLDOWN_MS) {
    const waitSec = Math.ceil((OTP_COOLDOWN_MS - elapsed) / 1000);
    throw new Error(`لطفاً ${waitSec} ثانیه دیگر برای ارسال مجدد کد تأیید صبر کنید.`);
  }

  const otpCode = String(crypto.randomInt(100000, 999999));
  const otpHash = sha256Hex(`${mobile}:${otpCode}`);
  const otpId = `otp-${crypto.randomUUID()}`;
  const expiresAtIso = new Date(now + OTP_TTL_MS).toISOString();

  const { pool } = await getAuthPool();
  let isExistingCustomer = false;

  if (!pool) {
    const existingAcc = localCustomerAccounts.get(mobile);
    isExistingCustomer = Boolean(existingAcc && existingAcc.fullName.trim().length >= 2);
    localCustomerOtps.set(mobile, {
      id: otpId,
      mobile,
      otpHash,
      attempts: 0,
      expiresAt: now + OTP_TTL_MS,
      createdAt: now,
    });
  } else {
    const accRes = await pool.query(
      `SELECT id, full_name FROM online_customer_accounts WHERE mobile = $1 LIMIT 1`,
      [mobile]
    );
    isExistingCustomer = Boolean(
      accRes.rows[0] && String(accRes.rows[0].full_name || '').trim().length >= 2
    );

    // Invalidate any previous unconsumed OTPs for this mobile
    await pool.query(
      `UPDATE online_customer_otps SET consumed_at = NOW()
       WHERE mobile = $1 AND consumed_at IS NULL`,
      [mobile]
    );
    await pool.query(
      `INSERT INTO online_customer_otps (id, mobile, otp_hash, attempts, expires_at, ip_address)
       VALUES ($1, $2, $3, 0, $4, $5)`,
      [otpId, mobile, otpHash, expiresAtIso, params.ipAddress || null]
    );
  }

  otpCooldownMap.set(mobile, now);
  if (otpCooldownMap.size > 5000) otpCooldownMap.clear();

  // Attempt real SMS dispatch via branch's configured Iranian SMS provider (Kavenegar / Melipayamak)
  const targetBranch = params.branchId || DEFAULT_BRANCH_ID;
  const creds = await resolveSmsCredentials(targetBranch);
  const templates = await listSmsTemplates(targetBranch);
  const otpTpl =
    templates.find((t) => t.eventKey === 'otp_login') ||
    DEFAULT_SMS_TEMPLATES.find((t) => t.eventKey === 'otp_login');

  const smsMessage = renderSmsTemplate(
    otpTpl?.bodyTemplate || 'کد تأیید ورود شما به فروشگاه آنلاین گاتان: {{otpCode}} (اعتبار ۵ دقیقه)',
    { otpCode }
  );

  const smsIsLiveConfigured =
    creds.enabled && creds.provider !== 'none' && hasSmsCredentials(creds);

  const lookupTemplateName =
    creds.provider === 'kavenegar'
      ? String(otpTpl?.providerTemplateName || creds.kavenegarOtpTemplate || '').trim()
      : '';

  let smsDelivered = false;
  if (smsIsLiveConfigured) {
    const sendRes = lookupTemplateName
      ? await sendKavenegarVerifyLookup(creds, mobile, {
          template: lookupTemplateName,
          token: otpCode,
        })
      : await sendSmsViaProvider(creds, mobile, smsMessage);
    smsDelivered = sendRes.ok;

    // Record OTP SMS log (mask OTP code inside logs for security)
    const maskedBody = lookupTemplateName
      ? `[الگوی اعتبارسنجی کاوه‌نگار: ${lookupTemplateName}] کد تأیید ورود: ••••••`
      : smsMessage.replace(otpCode, '••••••');
    const logId = `smslog-${crypto.randomUUID()}`;
    const { pool: logPool } = await getReadyPool(targetBranch);
    if (logPool) {
      await logPool
        .query(
          `INSERT INTO sms_logs (
             id, branch_id, category, provider, recipient_mobile, recipient_name,
             message_body, status, provider_message_id, error_message, actor_name
           ) VALUES ($1,$2,'transactional',$3,$4,'مشتری فروشگاه آنلاین',$5,$6,$7,$8,'otp_auth')`,
          [
            logId,
            targetBranch,
            creds.provider,
            mobile,
            maskedBody,
            sendRes.status,
            sendRes.providerMessageId || null,
            sendRes.error || null,
          ]
        )
        .catch(() => {});
    } else {
      getLocalStore(targetBranch).smsLogs.unshift({
        id: logId,
        branchId: targetBranch,
        category: 'transactional',
        provider: creds.provider,
        recipientMobile: mobile,
        recipientName: 'مشتری فروشگاه آنلاین',
        messageBody: maskedBody,
        status: sendRes.status,
        providerMessageId: sendRes.providerMessageId,
        errorMessage: sendRes.error,
        actorName: 'otp_auth',
        createdAt: new Date().toISOString(),
      });
    }

    if (!sendRes.ok) {
      throw new Error(sendRes.error || 'خطا در ارسال پیامک کد تأیید. لطفاً لحظاتی دیگر تلاش کنید.');
    }

    // NEVER return OTP code when live SMS is active
    return {
      mobile,
      expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
      cooldownSeconds: Math.round(OTP_COOLDOWN_MS / 1000),
      smsDelivered: true,
      smsMode: 'live_sms',
      isExistingCustomer,
    };
  }

  // SMS panel is NOT configured yet — return clearly flagged test code so owner can test before purchasing SMS line
  return {
    mobile,
    expiresInSeconds: Math.round(OTP_TTL_MS / 1000),
    cooldownSeconds: Math.round(OTP_COOLDOWN_MS / 1000),
    smsDelivered: false,
    smsMode: 'test_unconfigured',
    demoOtpCode: otpCode,
    isExistingCustomer,
  };
}

export async function verifyCustomerOtp(params: {
  mobile: string;
  code: string;
  fullName?: string;
  birthdayJalali?: string;
  defaultBranchId?: string;
  marketingSmsOptIn?: boolean;
  ipAddress?: string;
  userAgent?: string;
}): Promise<{
  token: string;
  customer: ShopCustomerProfile;
  needsProfileCompletion: boolean;
}> {
  const mobile = normalizeIranianMobile(params.mobile);
  if (!isValidIranianMobile(mobile)) {
    throw new Error('شماره موبایل معتبر نیست.');
  }
  const cleanCode = String(params.code || '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/\D/g, '');

  if (cleanCode.length !== 6) {
    throw new Error('کد تأیید باید ۶ رقم باشد.');
  }

  const candidateHash = sha256Hex(`${mobile}:${cleanCode}`);
  const { pool } = await getAuthPool();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  if (!pool) {
    const rec = localCustomerOtps.get(mobile);
    if (!rec || rec.consumedAt || rec.expiresAt < now) {
      throw new Error('کد تأیید منقضی شده یا وجود ندارد. لطفاً مجدداً درخواست کد دهید.');
    }
    if (rec.attempts >= OTP_MAX_ATTEMPTS) {
      throw new Error('تعداد تلاش‌های ناموفق بیش از حد مجاز است. لطفاً کد جدید دریافت کنید.');
    }
    if (!safeTimingEqual(candidateHash, rec.otpHash)) {
      rec.attempts += 1;
      throw new Error('کد تأیید واردشده نادرست است.');
    }
    rec.consumedAt = now;

    const existing = localCustomerAccounts.get(mobile);
    const nextName = String(params.fullName || existing?.fullName || '').trim().slice(0, 120);
    const nextBirthday = normalizeJalaliBirthday(params.birthdayJalali) || existing?.birthdayJalali || '';
    const profile: ShopCustomerProfile = {
      id: existing?.id || `custacc-${crypto.randomUUID()}`,
      mobile,
      mobileVerified: true,
      fullName: nextName,
      birthdayJalali: nextBirthday,
      defaultBranchId: params.defaultBranchId || existing?.defaultBranchId,
      savedAddresses: existing?.savedAddresses || [],
      marketingSmsOptIn:
        params.marketingSmsOptIn !== undefined
          ? Boolean(params.marketingSmsOptIn)
          : Boolean(existing?.marketingSmsOptIn),
      verifiedAt: existing?.verifiedAt || nowIso,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };
    localCustomerAccounts.set(mobile, profile);

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    localCustomerSessions.set(tokenHash, {
      tokenHash,
      customerId: profile.id,
      mobile,
      expiresAt: now + CUSTOMER_SESSION_TTL_MS,
    });

    // Also reflect immediately in local CRM extension
    const syncBranchLocal = params.defaultBranchId || DEFAULT_BRANCH_ID;
    const localStore = getLocalStore(syncBranchLocal);
    if (!localStore.crmExtensions.has(mobile)) {
      localStore.crmExtensions.set(mobile, {
        branchId: syncBranchLocal,
        mobile,
        savedAddresses: [],
        tags: [],
        marketingSmsOptIn: profile.marketingSmsOptIn,
        acquisitionChannel: 'online_shop',
        birthdayJalali: profile.birthdayJalali || undefined,
        updatedAt: nowIso,
      });
    }

    return {
      token: rawToken,
      customer: profile,
      needsProfileCompletion: profile.fullName.trim().length < 2,
    };
  }

  // PostgreSQL transactional verification
  const client = await pool.connect();
  let customerProfile: ShopCustomerProfile;
  let rawToken: string;

  try {
    await client.query('BEGIN');
    const otpRes = await client.query(
      `SELECT id, otp_hash, attempts, expires_at, consumed_at
       FROM online_customer_otps
       WHERE mobile = $1 AND consumed_at IS NULL
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [mobile]
    );
    const otpRow = otpRes.rows[0];
    if (!otpRow || new Date(otpRow.expires_at).getTime() < now) {
      throw new Error('کد تأیید منقضی شده یا وجود ندارد. لطفاً مجدداً درخواست کد دهید.');
    }
    if (Number(otpRow.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      throw new Error('تعداد تلاش‌های ناموفق بیش از حد مجاز است. لطفاً کد جدید دریافت کنید.');
    }
    if (!safeTimingEqual(candidateHash, String(otpRow.otp_hash))) {
      await client.query(
        `UPDATE online_customer_otps SET attempts = attempts + 1 WHERE id = $1`,
        [otpRow.id]
      );
      await client.query('COMMIT');
      throw new Error('کد تأیید واردشده نادرست است.');
    }

    await client.query(`UPDATE online_customer_otps SET consumed_at = NOW() WHERE id = $1`, [otpRow.id]);

    const accRes = await client.query(
      `SELECT * FROM online_customer_accounts WHERE mobile = $1 LIMIT 1`,
      [mobile]
    );
    const existing = accRes.rows[0];
    const nextName = String(params.fullName || existing?.full_name || '').trim().slice(0, 120);
    const nextBirthday =
      normalizeJalaliBirthday(params.birthdayJalali) || String(existing?.birthday_jalali || '');
    const nextOptIn =
      params.marketingSmsOptIn !== undefined
        ? Boolean(params.marketingSmsOptIn)
        : Boolean(existing?.marketing_sms_opt_in);
    const accountId = existing?.id || `custacc-${crypto.randomUUID()}`;

    const upserted = await client.query(
      `INSERT INTO online_customer_accounts (
         id, mobile, full_name, birthday_jalali, default_branch_id,
         marketing_sms_opt_in, mobile_verified, verified_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,TRUE,NOW(),NOW())
       ON CONFLICT (mobile) DO UPDATE SET
         full_name = CASE WHEN LENGTH(EXCLUDED.full_name) >= 2 THEN EXCLUDED.full_name ELSE online_customer_accounts.full_name END,
         birthday_jalali = CASE WHEN LENGTH(EXCLUDED.birthday_jalali) >= 8 THEN EXCLUDED.birthday_jalali ELSE online_customer_accounts.birthday_jalali END,
         default_branch_id = COALESCE(EXCLUDED.default_branch_id, online_customer_accounts.default_branch_id),
         marketing_sms_opt_in = EXCLUDED.marketing_sms_opt_in,
         mobile_verified = TRUE,
         verified_at = COALESCE(online_customer_accounts.verified_at, NOW()),
         updated_at = NOW()
       RETURNING *`,
      [
        accountId,
        mobile,
        nextName,
        nextBirthday,
        params.defaultBranchId || existing?.default_branch_id || null,
        nextOptIn,
      ]
    );

    customerProfile = mapCustomerAccountRow(upserted.rows[0]);

    rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(rawToken);
    const sessionExpires = new Date(now + CUSTOMER_SESSION_TTL_MS).toISOString();

    await client.query(
      `INSERT INTO online_customer_sessions (token_hash, customer_id, mobile, expires_at, ip_address, user_agent)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        tokenHash,
        customerProfile.id,
        mobile,
        sessionExpires,
        params.ipAddress || null,
        String(params.userAgent || '').slice(0, 240) || null,
      ]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Immediately sync verified online store customer into canonical ERP customers directory & CRM
  const rawSyncBranch = params.defaultBranchId || customerProfile.defaultBranchId || DEFAULT_BRANCH_ID;
  let syncBranch = rawSyncBranch;
  if (isPostgresModeActive()) {
    try {
      syncBranch = (await resolveBranchRecord(rawSyncBranch)).id;
    } catch {
      syncBranch = DEFAULT_BRANCH_ID;
    }
  }
  try {
    const primaryAddr = customerProfile.savedAddresses.find((a) => a.isDefault) || customerProfile.savedAddresses[0];
    const erpCustomerId = await upsertCanonicalErpCustomer(syncBranch, {
      name: customerProfile.fullName || `مشتری آنلاین ${mobile}`,
      mobile,
      address: primaryAddr?.address || '',
      savedAddresses: customerProfile.savedAddresses,
      source: 'online_store',
      hasOnlineAccount: true,
    });
    invalidateCustomerReconcileCache(syncBranch);

    const { pool: bPool } = await getReadyPool(syncBranch);
    if (bPool) {
      await bPool.query(
        `INSERT INTO crm_customer_extensions (
           branch_id, mobile, customer_id, saved_addresses_json, tags_json,
           marketing_sms_opt_in, marketing_consent_at, marketing_consent_source,
           acquisition_channel, birthday_jalali, updated_at
         ) VALUES ($1,$2,$3,'[]'::jsonb,'[]'::jsonb,$4,NOW(),'otp_signup','online_shop',$5,NOW())
         ON CONFLICT (branch_id, mobile) DO UPDATE SET
           customer_id = COALESCE(EXCLUDED.customer_id, crm_customer_extensions.customer_id),
           birthday_jalali = COALESCE(NULLIF(EXCLUDED.birthday_jalali, ''), crm_customer_extensions.birthday_jalali),
           marketing_sms_opt_in = CASE WHEN EXCLUDED.marketing_sms_opt_in THEN TRUE ELSE crm_customer_extensions.marketing_sms_opt_in END,
           updated_at = NOW()`,
        [
          syncBranch,
          mobile,
          erpCustomerId || null,
          Boolean(customerProfile.marketingSmsOptIn),
          customerProfile.birthdayJalali || null,
        ]
      );
    }
  } catch (err) {
    console.error('[OnlineStore] verifyCustomerOtp ERP customer sync failed:', err);
  }

  return {
    token: rawToken,
    customer: customerProfile,
    needsProfileCompletion: customerProfile.fullName.trim().length < 2,
  };
}

export async function getAuthenticatedCustomerByToken(
  rawToken: string
): Promise<ShopCustomerProfile | null> {
  const token = String(rawToken || '').trim();
  if (!token || token.length < 16) return null;
  const tokenHash = sha256Hex(token);
  const { pool } = await getAuthPool();
  const now = Date.now();

  if (!pool) {
    const sess = localCustomerSessions.get(tokenHash);
    if (!sess || sess.expiresAt < now) {
      if (sess) localCustomerSessions.delete(tokenHash);
      return null;
    }
    return localCustomerAccounts.get(sess.mobile) || null;
  }

  const res = await pool.query(
    `SELECT a.*
     FROM online_customer_sessions s
     JOIN online_customer_accounts a ON a.id = s.customer_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()
     LIMIT 1`,
    [tokenHash]
  );
  if (!res.rows[0]) return null;
  return mapCustomerAccountRow(res.rows[0]);
}

export async function revokeCustomerSession(rawToken: string): Promise<void> {
  const token = String(rawToken || '').trim();
  if (!token) return;
  const tokenHash = sha256Hex(token);
  const { pool } = await getAuthPool();
  if (!pool) {
    localCustomerSessions.delete(tokenHash);
    return;
  }
  await pool.query(`DELETE FROM online_customer_sessions WHERE token_hash = $1`, [tokenHash]);
}

export async function updateCustomerProfile(
  customerId: string,
  mobile: string,
  input: {
    fullName?: string;
    birthdayJalali?: string;
    defaultBranchId?: string;
    savedAddresses?: ShopCustomerAddress[];
    marketingSmsOptIn?: boolean;
  },
  activeBranchId?: string
): Promise<ShopCustomerProfile> {
  const { pool } = await getAuthPool();
  const nowIso = new Date().toISOString();
  const cleanName =
    input.fullName !== undefined ? String(input.fullName || '').trim().slice(0, 120) : undefined;
  if (cleanName !== undefined && cleanName.length < 2) {
    throw new Error('نام و نام خانوادگی باید حداقل ۲ کاراکتر باشد.');
  }
  const cleanBirthday =
    input.birthdayJalali !== undefined
      ? normalizeJalaliBirthday(input.birthdayJalali)
      : undefined;
  const cleanAddresses =
    input.savedAddresses !== undefined ? sanitizeSavedAddresses(input.savedAddresses) : undefined;

  let updated: ShopCustomerProfile;

  if (!pool) {
    const existing = localCustomerAccounts.get(mobile);
    if (!existing) throw new Error('حساب مشتری یافت نشد.');
    updated = {
      ...existing,
      fullName: cleanName !== undefined ? cleanName : existing.fullName,
      birthdayJalali: cleanBirthday !== undefined ? cleanBirthday : existing.birthdayJalali,
      defaultBranchId:
        input.defaultBranchId !== undefined ? input.defaultBranchId : existing.defaultBranchId,
      savedAddresses: cleanAddresses !== undefined ? cleanAddresses : existing.savedAddresses,
      marketingSmsOptIn:
        input.marketingSmsOptIn !== undefined
          ? Boolean(input.marketingSmsOptIn)
          : existing.marketingSmsOptIn,
      updatedAt: nowIso,
    };
    localCustomerAccounts.set(mobile, updated);
  } else {
    const curRes = await pool.query(
      `SELECT * FROM online_customer_accounts WHERE id = $1 LIMIT 1`,
      [customerId]
    );
    if (!curRes.rows[0]) throw new Error('حساب مشتری یافت نشد.');
    const cur = mapCustomerAccountRow(curRes.rows[0]);

    const nextName = cleanName !== undefined ? cleanName : cur.fullName;
    const nextBirthday = cleanBirthday !== undefined ? cleanBirthday : cur.birthdayJalali;
    const nextBranch =
      input.defaultBranchId !== undefined ? input.defaultBranchId : cur.defaultBranchId || null;
    const nextAddresses = cleanAddresses !== undefined ? cleanAddresses : cur.savedAddresses;
    const nextOptIn =
      input.marketingSmsOptIn !== undefined ? Boolean(input.marketingSmsOptIn) : cur.marketingSmsOptIn;

    const upRes = await pool.query(
      `UPDATE online_customer_accounts
       SET full_name = $2,
           birthday_jalali = $3,
           default_branch_id = $4,
           saved_addresses_json = $5::jsonb,
           marketing_sms_opt_in = $6,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [customerId, nextName, nextBirthday, nextBranch, JSON.stringify(nextAddresses), nextOptIn]
    );
    updated = mapCustomerAccountRow(upRes.rows[0]);
  }

  // Sync name, birthday & addresses cleanly into canonical ERP CRM extension for the active branch
  const rawSyncBranch = activeBranchId || updated.defaultBranchId || DEFAULT_BRANCH_ID;
  let syncBranch = rawSyncBranch;
  if (isPostgresModeActive()) {
    try {
      syncBranch = (await resolveBranchRecord(rawSyncBranch)).id;
    } catch {
      syncBranch = DEFAULT_BRANCH_ID;
    }
  }
  try {
    const primaryAddr = updated.savedAddresses.find((a) => a.isDefault) || updated.savedAddresses[0];
    const erpCustomerId = await upsertCanonicalErpCustomer(syncBranch, {
      name: updated.fullName || mobile,
      mobile,
      address: primaryAddr?.address || '',
      savedAddresses: updated.savedAddresses,
      source: 'online_store',
      hasOnlineAccount: true,
    });
    invalidateCustomerReconcileCache(syncBranch);

    const { pool: bPool } = await getReadyPool(syncBranch);
    if (!bPool) {
      const store = getLocalStore(syncBranch);
      const prev = store.crmExtensions.get(mobile);
      store.crmExtensions.set(mobile, {
        branchId: syncBranch,
        mobile,
        customerId: erpCustomerId || prev?.customerId,
        savedAddresses: updated.savedAddresses.map((a) => ({
          id: a.id,
          label: a.label,
          address: a.address,
        })),
        tags: prev?.tags || [],
        marketingSmsOptIn: updated.marketingSmsOptIn,
        marketingConsentAt: nowIso,
        marketingConsentSource: 'customer_profile',
        acquisitionChannel: prev?.acquisitionChannel || 'online_shop',
        birthdayJalali: updated.birthdayJalali || prev?.birthdayJalali,
        notes: prev?.notes,
        updatedAt: nowIso,
      });
    } else {
      await bPool.query(
        `INSERT INTO crm_customer_extensions (
           branch_id, mobile, customer_id, saved_addresses_json,
           marketing_sms_opt_in, marketing_consent_at, marketing_consent_source,
           acquisition_channel, birthday_jalali, updated_at
         ) VALUES ($1,$2,$3,$4::jsonb,$5,NOW(),'customer_profile','online_shop',$6,NOW())
         ON CONFLICT (branch_id, mobile) DO UPDATE SET
           customer_id = COALESCE(EXCLUDED.customer_id, crm_customer_extensions.customer_id),
           saved_addresses_json = EXCLUDED.saved_addresses_json,
           marketing_sms_opt_in = EXCLUDED.marketing_sms_opt_in,
           birthday_jalali = CASE WHEN LENGTH(COALESCE(EXCLUDED.birthday_jalali,'')) >= 8 THEN EXCLUDED.birthday_jalali ELSE crm_customer_extensions.birthday_jalali END,
           updated_at = NOW()`,
        [
          syncBranch,
          mobile,
          erpCustomerId || null,
          JSON.stringify(updated.savedAddresses),
          updated.marketingSmsOptIn,
          updated.birthdayJalali || null,
        ]
      );
    }
  } catch {
    // Non-blocking CRM sync
  }

  return updated;
}

export async function listCustomerOwnOrders(
  mobile: string,
  branchId?: string
): Promise<OnlineOrderRecord[]> {
  const safeMobile = normalizeIranianMobile(mobile);
  const targetBranch = branchId || DEFAULT_BRANCH_ID;
  const all = await listOnlineOrders(targetBranch, { search: safeMobile, limit: 40 });
  return all.filter((o) => normalizeIranianMobile(o.customerMobile) === safeMobile);
}

// ============================================================================
// 2. BRANCH GEO DIRECTORY, AUTOMATIC DELIVERY QUOTE & OSM GEOCODING PROXY
// ============================================================================

export async function listPublicBranchesWithGeo(): Promise<ShopBranchGeoInfo[]> {
  const branches = isPostgresModeActive()
    ? await getPublicBranchesFromPg()
    : DEFAULT_BRANCHES.filter((b) => b.isActive !== false);

  const out: ShopBranchGeoInfo[] = [];
  for (const b of branches) {
    const fallbackAddress = 'address' in b && typeof b.address === 'string' ? b.address : '';
    const fallbackPhone = 'phone' in b && typeof b.phone === 'string' ? b.phone : '';
    try {
      const settings = await getBranchStoreSettings(b.id);
      const withinHours = isWithinStoreHours(settings.openHour, settings.closeHour);
      out.push({
        id: b.id,
        slug: b.slug,
        name: b.name,
        address: settings.pickupAddressFa || fallbackAddress,
        phone: settings.supportPhone || fallbackPhone,
        lat: settings.branchLat ?? null,
        lng: settings.branchLng ?? null,
        maxRadiusKm: settings.deliveryMaxRadiusKm || 15,
        acceptingOrders: settings.enabled && settings.acceptingOrders && withinHours,
        allowDelivery: settings.allowDelivery,
        allowPickup: settings.allowPickup,
      });
    } catch {
      out.push({
        id: b.id,
        slug: b.slug,
        name: b.name,
        address: fallbackAddress,
        phone: fallbackPhone,
        lat: 35.7219,
        lng: 51.3347,
        maxRadiusKm: 15,
        acceptingOrders: true,
        allowDelivery: true,
        allowPickup: true,
      });
    }
  }
  return out;
}

export async function getAutoDeliveryQuoteServer(params: {
  branchIdOrSlug?: string;
  customerLat: number;
  customerLng: number;
  subtotalRial: number;
}): Promise<{ branchId: string; quote: AutoDeliveryQuote }> {
  if (!isValidGeoCoord(params.customerLat, params.customerLng)) {
    throw new Error('مختصات جغرافیایی نامعتبر است.');
  }
  const branch = isPostgresModeActive()
    ? await resolveBranchRecord(params.branchIdOrSlug)
    : { id: params.branchIdOrSlug || DEFAULT_BRANCH_ID };
  const settings = await getBranchStoreSettings(branch.id);
  const quote = calculateAutoDeliveryQuote({
    settings,
    customerLat: Number(params.customerLat),
    customerLng: Number(params.customerLng),
    subtotalRial: toSafeIntegerRial(params.subtotalRial),
  });
  return { branchId: branch.id, quote };
}

export async function reverseGeocodeCoords(
  lat: number,
  lng: number
): Promise<{ displayAddress: string; neighbourhood?: string; road?: string; city?: string }> {
  if (!isValidGeoCoord(lat, lng)) {
    throw new Error('مختصات نامعتبر است.');
  }
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
    lat.toFixed(6)
  )}&lon=${encodeURIComponent(lng.toFixed(6))}&accept-language=fa&zoom=18`;

  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'GatanBakeryStorefront/1.0 (+https://gatan.ir)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as any;
    const addr = data?.address || {};
    const parts = [
      addr.city || addr.town || addr.county || '',
      addr.suburb || addr.neighbourhood || addr.quarter || '',
      addr.road || addr.pedestrian || addr.residential || '',
      addr.house_number ? `پلاک ${addr.house_number}` : '',
    ].filter(Boolean);

    const formatted = parts.length > 0 ? parts.join('، ') : String(data?.display_name || '');
    return {
      displayAddress: formatted || `موقعیت انتخابی (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
      neighbourhood: addr.suburb || addr.neighbourhood || undefined,
      road: addr.road || undefined,
      city: addr.city || addr.town || undefined,
    };
  } catch {
    return {
      displayAddress: `موقعیت ثبت‌شده روی نقشه (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
    };
  }
}

export async function searchAddressNominatim(
  query: string
): Promise<Array<{ label: string; lat: number; lng: number }>> {
  const q = String(query || '').trim().slice(0, 120);
  if (q.length < 2) return [];

  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=ir&limit=5&accept-language=fa&q=${encodeURIComponent(
    q
  )}`;

  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'GatanBakeryStorefront/1.0 (+https://gatan.ir)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) return [];
    const rows = (await resp.json()) as any[];
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => ({
        label: String(r.display_name || '').slice(0, 200),
        lat: Number(r.lat),
        lng: Number(r.lon),
      }))
      .filter((r) => r.label && isValidGeoCoord(r.lat, r.lng));
  } catch {
    return [];
  }
}

// ============================================================================
// 3. COURIER FLEET MANAGEMENT & COURIER FINANCIAL ACCOUNTING
// ============================================================================

function mapCourierRow(row: any): OnlineCourierRecord {
  return {
    id: String(row.id),
    branchId: String(row.branch_id),
    fullName: String(row.full_name),
    mobile: String(row.mobile),
    nationalId: String(row.national_id || ''),
    vehicleType: (row.vehicle_type || 'motor') as CourierVehicleType,
    vehiclePlate: String(row.vehicle_plate || ''),
    employmentType: (row.employment_type || 'inhouse_commission') as CourierEmploymentType,
    payModel: (row.pay_model || 'percent_of_fee') as CourierPayModel,
    fixedTripWageRial: Number(row.fixed_trip_wage_rial || 0),
    commissionPercent: Number(row.commission_percent ?? 80),
    perKmWageRial: Number(row.per_km_wage_rial || 0),
    baseMonthlySalaryRial: Number(row.base_monthly_salary_rial || 0),
    bankName: String(row.bank_name || ''),
    bankCardNo: String(row.bank_card_no || ''),
    bankIban: String(row.bank_iban || ''),
    availability: (row.availability || 'available') as CourierAvailability,
    isActive: row.is_active !== false,
    notes: String(row.notes || ''),
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };
}

function mapSettlementRow(row: any): CourierSettlementRecord {
  return {
    id: String(row.id),
    branchId: String(row.branch_id),
    courierId: String(row.courier_id),
    courierName: String(row.courier_name),
    type: (row.type || 'wage_payout') as CourierSettlementType,
    amountRial: Number(row.amount_rial || 0),
    paymentMethod: (row.payment_method || 'bank_transfer') as CourierSettlementRecord['paymentMethod'],
    referenceNo: String(row.reference_no || ''),
    note: String(row.note || ''),
    linkedOrderIds: Array.isArray(row.linked_order_ids_json) ? row.linked_order_ids_json : [],
    linkedExpenseId: row.linked_expense_id || undefined,
    linkedTreasuryId: row.linked_treasury_id || undefined,
    createdBy: String(row.created_by || 'admin'),
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
  };
}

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

export async function getCourierFinanceOverview(branchId: string): Promise<{
  summary: CourierFinanceSummary;
  couriers: OnlineCourierRecord[];
  deliveries: CourierDeliveryLedgerRow[];
  settlements: CourierSettlementRecord[];
}> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);

  let rawCouriers: OnlineCourierRecord[] = [];
  let deliveries: CourierDeliveryLedgerRow[] = [];
  let settlements: CourierSettlementRecord[] = [];

  if (!pool) {
    const store = getLocalStore(safeBranch);
    rawCouriers = Array.from(store.couriers.values());
    settlements = [...store.courierSettlements].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
    for (const order of store.orders.values()) {
      if (order.fulfillmentType !== 'delivery') continue;
      const d = store.deliveries.get(order.id) || order.delivery;
      if (!d) continue;
      deliveries.push({
        ...d,
        publicOrderCode: order.publicOrderCode,
        orderStatus: order.orderStatus,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        customerName: order.customerName,
        customerMobile: order.customerMobile,
        deliveryAddress: order.deliveryAddress || '',
        orderTotalRial: order.totalRial,
        orderCreatedAt: order.createdAt,
      });
    }
    deliveries.sort((a, b) => b.orderCreatedAt.localeCompare(a.orderCreatedAt));
  } else {
    const [cRes, dRes, sRes] = await Promise.all([
      pool.query(
        `SELECT * FROM online_couriers WHERE branch_id = $1 ORDER BY is_active DESC, created_at DESC`,
        [safeBranch]
      ),
      pool.query(
        `SELECT d.*, o.public_order_code, o.order_status, o.payment_method, o.payment_status,
                o.customer_name, o.customer_mobile, o.delivery_address, o.total_rial AS order_total_rial,
                o.created_at AS order_created_at
         FROM online_deliveries d
         JOIN online_orders o ON o.id = d.order_id
         WHERE d.branch_id = $1
         ORDER BY o.created_at DESC
         LIMIT 300`,
        [safeBranch]
      ),
      pool.query(
        `SELECT * FROM online_courier_settlements WHERE branch_id = $1 ORDER BY created_at DESC LIMIT 200`,
        [safeBranch]
      ),
    ]);

    rawCouriers = cRes.rows.map(mapCourierRow);
    settlements = sRes.rows.map(mapSettlementRow);
    deliveries = dRes.rows.map((r) => ({
      orderId: String(r.order_id),
      branchId: String(r.branch_id),
      courierId: r.courier_id || undefined,
      courierName: String(r.courier_name || ''),
      courierPhone: String(r.courier_phone || ''),
      zoneId: r.zone_id || undefined,
      zoneName: String(r.zone_name || ''),
      feeRial: Number(r.fee_rial || 0),
      distanceKm: r.distance_km !== null && r.distance_km !== undefined ? Number(r.distance_km) : null,
      customerLat: r.customer_lat !== null && r.customer_lat !== undefined ? Number(r.customer_lat) : null,
      customerLng: r.customer_lng !== null && r.customer_lng !== undefined ? Number(r.customer_lng) : null,
      courierWageRial: Number(r.courier_wage_rial || 0),
      courierTipRial: Number(r.courier_tip_rial || 0),
      codExpectedRial: Number(r.cod_expected_rial || 0),
      codCollectedRial: Number(r.cod_collected_rial || 0),
      codMethod: r.cod_method || undefined,
      codSettled: Boolean(r.cod_settled),
      wageSettled: Boolean(r.wage_settled),
      assignedAt: r.assigned_at ? new Date(r.assigned_at).toISOString() : undefined,
      dispatchedAt: r.dispatched_at ? new Date(r.dispatched_at).toISOString() : undefined,
      deliveredAt: r.delivered_at ? new Date(r.delivered_at).toISOString() : undefined,
      deliveryNote: r.delivery_note || undefined,
      publicOrderCode: String(r.public_order_code),
      orderStatus: String(r.order_status),
      paymentMethod: String(r.payment_method),
      paymentStatus: String(r.payment_status),
      customerName: String(r.customer_name),
      customerMobile: String(r.customer_mobile),
      deliveryAddress: String(r.delivery_address || ''),
      orderTotalRial: Number(r.order_total_rial || 0),
      orderCreatedAt: new Date(r.order_created_at).toISOString(),
    }));
  }

  // Compute accurate per-courier & overall financial summaries
  const validDeliveries = deliveries.filter((d) => d.orderStatus !== 'cancelled');

  const couriersWithMetrics: OnlineCourierRecord[] = rawCouriers.map((c) => {
    const cDelivs = validDeliveries.filter(
      (d) => d.courierId === c.id || (!d.courierId && d.courierPhone === c.mobile && c.mobile)
    );
    const cSettles = settlements.filter((s) => s.courierId === c.id);

    const totalTrips = cDelivs.length;
    const deliveredTrips = cDelivs.filter(
      (d) => d.orderStatus === 'delivered' || d.orderStatus === 'completed' || Boolean(d.deliveredAt)
    ).length;
    const activeTrips = cDelivs.filter(
      (d) => d.orderStatus === 'out_for_delivery' || (Boolean(d.assignedAt) && !d.deliveredAt && d.orderStatus !== 'delivered' && d.orderStatus !== 'completed')
    ).length;
    const totalDistanceKm =
      Math.round(cDelivs.reduce((sum, d) => sum + Number(d.distanceKm || 0), 0) * 10) / 10;
    const totalCustomerFeesRial = cDelivs.reduce((sum, d) => sum + Number(d.feeRial || 0), 0);
    const totalEarnedWageRial = cDelivs.reduce((sum, d) => sum + Number(d.courierWageRial || 0), 0);
    const totalTipsRial = cDelivs.reduce((sum, d) => sum + Number(d.courierTipRial || 0), 0);

    const unsettledWageRial = cDelivs
      .filter((d) => !d.wageSettled)
      .reduce((sum, d) => sum + Number(d.courierWageRial || 0) + Number(d.courierTipRial || 0), 0);

    const unsettledCodRial = cDelivs
      .filter((d) => !d.codSettled && (d.codCollectedRial > 0 || (d.codExpectedRial > 0 && d.paymentStatus !== 'paid')))
      .reduce((sum, d) => sum + Number(d.codCollectedRial > 0 ? d.codCollectedRial : d.codExpectedRial), 0);

    const bonusSum = cSettles
      .filter((s) => s.type === 'bonus')
      .reduce((sum, s) => sum + s.amountRial, 0);
    const deductionSum = cSettles
      .filter((s) => s.type === 'deduction' || s.type === 'advance')
      .reduce((sum, s) => sum + s.amountRial, 0);
    const totalPaidOutRial = cSettles
      .filter((s) => s.type === 'wage_payout')
      .reduce((sum, s) => sum + s.amountRial, 0);

    const totalAdjustmentsRial = bonusSum - deductionSum;
    const netPayableRial = unsettledWageRial - unsettledCodRial;

    return {
      ...c,
      metrics: {
        totalTrips,
        deliveredTrips,
        activeTrips,
        totalDistanceKm,
        totalCustomerFeesRial,
        totalEarnedWageRial,
        totalTipsRial,
        unsettledWageRial,
        unsettledCodRial,
        totalAdjustmentsRial,
        totalPaidOutRial,
        netPayableRial,
      },
    };
  });

  const totalTrips = validDeliveries.length;
  const deliveredTrips = validDeliveries.filter(
    (d) => d.orderStatus === 'delivered' || d.orderStatus === 'completed' || Boolean(d.deliveredAt)
  ).length;
  const totalDistanceKm =
    Math.round(validDeliveries.reduce((s, d) => s + Number(d.distanceKm || 0), 0) * 10) / 10;
  const totalCustomerDeliveryFeesRial = validDeliveries.reduce((s, d) => s + Number(d.feeRial || 0), 0);
  const totalCourierWagesRial = validDeliveries.reduce((s, d) => s + Number(d.courierWageRial || 0), 0);
  const totalCourierTipsRial = validDeliveries.reduce((s, d) => s + Number(d.courierTipRial || 0), 0);
  const totalUnsettledWagesRial = validDeliveries
    .filter((d) => !d.wageSettled && d.courierName)
    .reduce((s, d) => s + Number(d.courierWageRial || 0) + Number(d.courierTipRial || 0), 0);
  const totalUnsettledCodRial = validDeliveries
    .filter((d) => !d.codSettled && (d.codCollectedRial > 0 || (d.codExpectedRial > 0 && d.paymentStatus !== 'paid')))
    .reduce((s, d) => s + Number(d.codCollectedRial > 0 ? d.codCollectedRial : d.codExpectedRial), 0);
  const totalSettledPayoutsRial = settlements
    .filter((s) => s.type === 'wage_payout' || s.type === 'bonus' || s.type === 'advance')
    .reduce((s, st) => s + st.amountRial, 0);

  const summary: CourierFinanceSummary = {
    totalCouriers: couriersWithMetrics.length,
    activeCouriers: couriersWithMetrics.filter((c) => c.isActive).length,
    availableCouriers: couriersWithMetrics.filter((c) => c.isActive && c.availability === 'available').length,
    totalTrips,
    deliveredTrips,
    totalDistanceKm,
    avgDistanceKm: totalTrips > 0 ? Math.round((totalDistanceKm / totalTrips) * 10) / 10 : 0,
    totalCustomerDeliveryFeesRial,
    totalCourierWagesRial,
    totalCourierTipsRial,
    deliveryProfitLossRial: totalCustomerDeliveryFeesRial - (totalCourierWagesRial + totalCourierTipsRial),
    totalUnsettledWagesRial,
    totalUnsettledCodRial,
    totalSettledPayoutsRial,
  };

  return {
    summary,
    couriers: couriersWithMetrics,
    deliveries,
    settlements,
  };
}

export async function saveCourierAdmin(
  branchId: string,
  input: Partial<OnlineCourierRecord> & { id?: string }
): Promise<OnlineCourierRecord> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const fullName = String(input.fullName || '').trim().slice(0, 100);
  const mobile = normalizeIranianMobile(input.mobile || '');
  if (fullName.length < 2) throw new Error('نام و نام خانوادگی پیک الزامی است.');
  if (!isValidIranianMobile(mobile)) throw new Error('شماره موبایل پیک معتبر نیست.');

  const nowIso = new Date().toISOString();
  const id = input.id && String(input.id).trim() ? String(input.id).trim() : `cour-${crypto.randomUUID().slice(0, 10)}`;

  const vehicleType: CourierVehicleType =
    input.vehicleType === 'car' || input.vehicleType === 'bike' || input.vehicleType === 'agency'
      ? input.vehicleType
      : 'motor';
  const employmentType: CourierEmploymentType =
    input.employmentType === 'inhouse_salary' ||
    input.employmentType === 'freelance' ||
    input.employmentType === 'agency'
      ? input.employmentType
      : 'inhouse_commission';
  const payModel: CourierPayModel =
    input.payModel === 'fixed_per_trip' ||
    input.payModel === 'base_plus_trip' ||
    input.payModel === 'per_km'
      ? input.payModel
      : 'percent_of_fee';
  const availability: CourierAvailability =
    input.availability === 'busy' || input.availability === 'off_duty'
      ? input.availability
      : 'available';

  const rec: OnlineCourierRecord = {
    id,
    branchId: safeBranch,
    fullName,
    mobile,
    nationalId: String(input.nationalId || '').trim().slice(0, 20),
    vehicleType,
    vehiclePlate: String(input.vehiclePlate || '').trim().slice(0, 40),
    employmentType,
    payModel,
    fixedTripWageRial: toSafeIntegerRial(input.fixedTripWageRial ?? 300_000),
    commissionPercent: Math.max(0, Math.min(100, Number(input.commissionPercent ?? 80))),
    perKmWageRial: toSafeIntegerRial(input.perKmWageRial ?? 80_000),
    baseMonthlySalaryRial: toSafeIntegerRial(input.baseMonthlySalaryRial ?? 0),
    bankName: String(input.bankName || '').trim().slice(0, 60),
    bankCardNo: String(input.bankCardNo || '').trim().slice(0, 30),
    bankIban: String(input.bankIban || '').trim().slice(0, 34),
    availability,
    isActive: input.isActive !== false,
    notes: String(input.notes || '').trim().slice(0, 300),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (!pool) {
    const store = getLocalStore(safeBranch);
    const prev = store.couriers.get(id);
    if (prev) rec.createdAt = prev.createdAt;
    store.couriers.set(id, rec);
    return rec;
  }

  const res = await pool.query(
    `INSERT INTO online_couriers (
       id, branch_id, full_name, mobile, national_id, vehicle_type, vehicle_plate,
       employment_type, pay_model, fixed_trip_wage_rial, commission_percent,
       per_km_wage_rial, base_monthly_salary_rial, bank_name, bank_card_no, bank_iban,
       availability, is_active, notes, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,NOW()
     )
     ON CONFLICT (id) DO UPDATE SET
       full_name = EXCLUDED.full_name,
       mobile = EXCLUDED.mobile,
       national_id = EXCLUDED.national_id,
       vehicle_type = EXCLUDED.vehicle_type,
       vehicle_plate = EXCLUDED.vehicle_plate,
       employment_type = EXCLUDED.employment_type,
       pay_model = EXCLUDED.pay_model,
       fixed_trip_wage_rial = EXCLUDED.fixed_trip_wage_rial,
       commission_percent = EXCLUDED.commission_percent,
       per_km_wage_rial = EXCLUDED.per_km_wage_rial,
       base_monthly_salary_rial = EXCLUDED.base_monthly_salary_rial,
       bank_name = EXCLUDED.bank_name,
       bank_card_no = EXCLUDED.bank_card_no,
       bank_iban = EXCLUDED.bank_iban,
       availability = EXCLUDED.availability,
       is_active = EXCLUDED.is_active,
       notes = EXCLUDED.notes,
       updated_at = NOW()
     RETURNING *`,
    [
      rec.id,
      rec.branchId,
      rec.fullName,
      rec.mobile,
      rec.nationalId,
      rec.vehicleType,
      rec.vehiclePlate,
      rec.employmentType,
      rec.payModel,
      rec.fixedTripWageRial,
      rec.commissionPercent,
      rec.perKmWageRial,
      rec.baseMonthlySalaryRial,
      rec.bankName,
      rec.bankCardNo,
      rec.bankIban,
      rec.availability,
      rec.isActive,
      rec.notes,
    ]
  );

  return mapCourierRow(res.rows[0]);
}

export async function updateCourierAvailabilityAdmin(
  branchId: string,
  courierId: string,
  availability: CourierAvailability
): Promise<OnlineCourierRecord> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const safeAvail: CourierAvailability =
    availability === 'busy' || availability === 'off_duty' ? availability : 'available';

  if (!pool) {
    const c = getLocalStore(safeBranch).couriers.get(courierId);
    if (!c) throw new Error('پیک یافت نشد.');
    c.availability = safeAvail;
    c.updatedAt = new Date().toISOString();
    return c;
  }

  const res = await pool.query(
    `UPDATE online_couriers SET availability = $3, updated_at = NOW()
     WHERE id = $1 AND branch_id = $2 RETURNING *`,
    [courierId, safeBranch, safeAvail]
  );
  if (!res.rows[0]) throw new Error('پیک یافت نشد.');
  return mapCourierRow(res.rows[0]);
}

export async function deleteCourierAdmin(branchId: string, courierId: string): Promise<void> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  if (!pool) {
    getLocalStore(safeBranch).couriers.delete(courierId);
    return;
  }
  await pool.query(`DELETE FROM online_couriers WHERE id = $1 AND branch_id = $2`, [
    courierId,
    safeBranch,
  ]);
}

export async function updateDeliveryFinancialsAdmin(
  branchId: string,
  orderId: string,
  input: {
    courierWageRial?: number;
    courierTipRial?: number;
    codCollectedRial?: number;
    codSettled?: boolean;
    wageSettled?: boolean;
    deliveryNote?: string;
  }
): Promise<OnlineDeliveryRecord> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);

  if (!pool) {
    const store = getLocalStore(safeBranch);
    const d = store.deliveries.get(orderId);
    if (!d) throw new Error('رکورد ارسال یافت نشد.');
    if (input.courierWageRial !== undefined) d.courierWageRial = toSafeIntegerRial(input.courierWageRial);
    if (input.courierTipRial !== undefined) d.courierTipRial = toSafeIntegerRial(input.courierTipRial);
    if (input.codCollectedRial !== undefined) d.codCollectedRial = toSafeIntegerRial(input.codCollectedRial);
    if (input.codSettled !== undefined) d.codSettled = Boolean(input.codSettled);
    if (input.wageSettled !== undefined) d.wageSettled = Boolean(input.wageSettled);
    if (input.deliveryNote !== undefined) d.deliveryNote = String(input.deliveryNote || '').slice(0, 250);
    return d;
  }

  const curRes = await pool.query(
    `SELECT * FROM online_deliveries WHERE order_id = $1 AND branch_id = $2 LIMIT 1`,
    [orderId, safeBranch]
  );
  if (!curRes.rows[0]) throw new Error('رکورد ارسال یافت نشد.');
  const cur = curRes.rows[0];

  const nextWage =
    input.courierWageRial !== undefined ? toSafeIntegerRial(input.courierWageRial) : Number(cur.courier_wage_rial || 0);
  const nextTip =
    input.courierTipRial !== undefined ? toSafeIntegerRial(input.courierTipRial) : Number(cur.courier_tip_rial || 0);
  const nextCodCollected =
    input.codCollectedRial !== undefined ? toSafeIntegerRial(input.codCollectedRial) : Number(cur.cod_collected_rial || 0);
  const nextCodSettled =
    input.codSettled !== undefined ? Boolean(input.codSettled) : Boolean(cur.cod_settled);
  const nextWageSettled =
    input.wageSettled !== undefined ? Boolean(input.wageSettled) : Boolean(cur.wage_settled);
  const nextNote =
    input.deliveryNote !== undefined ? String(input.deliveryNote || '').slice(0, 250) : cur.delivery_note;

  const upd = await pool.query(
    `UPDATE online_deliveries
     SET courier_wage_rial = $3,
         courier_tip_rial = $4,
         cod_collected_rial = $5,
         cod_settled = $6,
         wage_settled = $7,
         delivery_note = $8
     WHERE order_id = $1 AND branch_id = $2
     RETURNING *`,
    [orderId, safeBranch, nextWage, nextTip, nextCodCollected, nextCodSettled, nextWageSettled, nextNote]
  );
  const r = upd.rows[0];
  return {
    orderId: String(r.order_id),
    branchId: String(r.branch_id),
    courierId: r.courier_id || undefined,
    courierName: String(r.courier_name || ''),
    courierPhone: String(r.courier_phone || ''),
    zoneId: r.zone_id || undefined,
    zoneName: String(r.zone_name || ''),
    feeRial: Number(r.fee_rial || 0),
    distanceKm: r.distance_km !== null ? Number(r.distance_km) : null,
    customerLat: r.customer_lat !== null ? Number(r.customer_lat) : null,
    customerLng: r.customer_lng !== null ? Number(r.customer_lng) : null,
    courierWageRial: Number(r.courier_wage_rial || 0),
    courierTipRial: Number(r.courier_tip_rial || 0),
    codExpectedRial: Number(r.cod_expected_rial || 0),
    codCollectedRial: Number(r.cod_collected_rial || 0),
    codMethod: r.cod_method || undefined,
    codSettled: Boolean(r.cod_settled),
    wageSettled: Boolean(r.wage_settled),
    assignedAt: r.assigned_at ? new Date(r.assigned_at).toISOString() : undefined,
    dispatchedAt: r.dispatched_at ? new Date(r.dispatched_at).toISOString() : undefined,
    deliveredAt: r.delivered_at ? new Date(r.delivered_at).toISOString() : undefined,
    deliveryNote: r.delivery_note || undefined,
  };
}

/**
 * Optionally records a courier wage payout directly into ERP Treasury Payments so accounting stays unified.
 */
async function createLinkedTreasuryPaymentForCourier(
  branchId: string,
  settlement: CourierSettlementRecord,
  actorName: string
): Promise<string | undefined> {
  if (!isPostgresModeActive()) return undefined;
  try {
    const systemActor: PgUserPublic = {
      id: 'system-courier-finance',
      username: 'courier_finance',
      fullName: actorName,
      name: actorName,
      role: 'مدیر ارشد',
      permissions: ['*'],
      allowedBranches: ['*'],
      is2FA: false,
      isActive: true,
    };
    const loaded = await loadCollectionsFromPg(systemActor, ['periods', 'treasuryPayments'], branchId);
    const periods = Array.isArray(loaded.collections.periods) ? (loaded.collections.periods as any[]) : [];
    const activePeriod = periods.find((p) => p && p.isActive !== false) || periods[0];
    const activePeriodId = String(activePeriod?.id || 'period-1');

    const now = new Date();
    const jalaliDate = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .format(now)
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));

    const payId = `tpay-cour-${crypto.randomUUID().slice(0, 8)}`;
    const paymentRecord = {
      id: payId,
      periodId: activePeriodId,
      paymentNo: `COUR-${settlement.id.slice(-6).toUpperCase()}`,
      date: jalaliDate,
      counterpartyType: 'other',
      counterpartyName: `پیک: ${settlement.courierName}`,
      paymentMethod: settlement.paymentMethod === 'cash' ? 'cash' : 'bank_transfer',
      amount: settlement.amountRial,
      bankTransferRef: settlement.referenceNo || undefined,
      category: 'هزینه حمل و پیک فروشگاه آنلاین',
      description: settlement.note || `تسویه حساب پیک ${settlement.courierName}`,
      registeredBy: actorName,
      status: 'confirmed',
      createdAt: now.toISOString(),
    };

    await syncCollectionsDeltaToPg(
      systemActor,
      {},
      loaded.versions,
      undefined,
      {
        treasuryPayments: {
          upserts: [{ id: payId, data: paymentRecord }],
          deletes: [],
        },
      },
      branchId
    );
    return payId;
  } catch {
    return undefined;
  }
}

export async function createCourierSettlementAdmin(
  branchId: string,
  input: {
    courierId: string;
    type: CourierSettlementType;
    amountRial: number;
    paymentMethod: 'bank_transfer' | 'cash' | 'pos' | 'offset';
    referenceNo?: string;
    note?: string;
    markAllUnsettledTrips?: boolean;
    recordInTreasury?: boolean;
  },
  actorName: string
): Promise<CourierSettlementRecord> {
  const { pool, branchId: safeBranch } = await getReadyPool(branchId);
  const amountRial = toSafeIntegerRial(input.amountRial);
  if (amountRial <= 0) throw new Error('مبلغ تسویه باید بزرگ‌تر از صفر باشد.');

  const safeType: CourierSettlementType =
    input.type === 'cod_handover' ||
    input.type === 'advance' ||
    input.type === 'bonus' ||
    input.type === 'deduction'
      ? input.type
      : 'wage_payout';
  const safeMethod: CourierSettlementRecord['paymentMethod'] =
    input.paymentMethod === 'cash' || input.paymentMethod === 'pos' || input.paymentMethod === 'offset'
      ? input.paymentMethod
      : 'bank_transfer';

  const settlementId = `cset-${crypto.randomUUID().slice(0, 10)}`;
  const nowIso = new Date().toISOString();

  if (!pool) {
    const store = getLocalStore(safeBranch);
    const courier = store.couriers.get(input.courierId);
    if (!courier) throw new Error('پیک انتخاب‌شده یافت نشد.');
    const linkedOrderIds: string[] = [];
    if (input.markAllUnsettledTrips) {
      for (const d of store.deliveries.values()) {
        if (d.courierId === courier.id || d.courierPhone === courier.mobile) {
          if (safeType === 'wage_payout' && !d.wageSettled) {
            d.wageSettled = true;
            linkedOrderIds.push(d.orderId);
          }
          if (safeType === 'cod_handover' && !d.codSettled) {
            d.codSettled = true;
            linkedOrderIds.push(d.orderId);
          }
        }
      }
    }
    const rec: CourierSettlementRecord = {
      id: settlementId,
      branchId: safeBranch,
      courierId: courier.id,
      courierName: courier.fullName,
      type: safeType,
      amountRial,
      paymentMethod: safeMethod,
      referenceNo: String(input.referenceNo || '').trim().slice(0, 80),
      note: String(input.note || '').trim().slice(0, 300),
      linkedOrderIds,
      createdBy: actorName,
      createdAt: nowIso,
    };
    store.courierSettlements.unshift(rec);
    return rec;
  }

  const client = await pool.connect();
  let created: CourierSettlementRecord;
  try {
    await client.query('BEGIN');
    const cRes = await client.query(
      `SELECT id, full_name, mobile FROM online_couriers WHERE id = $1 AND branch_id = $2 LIMIT 1`,
      [input.courierId, safeBranch]
    );
    if (!cRes.rows[0]) throw new Error('پیک انتخاب‌شده یافت نشد.');
    const courierName = String(cRes.rows[0].full_name);

    const linkedOrderIds: string[] = [];
    if (input.markAllUnsettledTrips) {
      if (safeType === 'wage_payout') {
        const upd = await client.query(
          `UPDATE online_deliveries SET wage_settled = TRUE
           WHERE branch_id = $1 AND courier_id = $2 AND wage_settled = FALSE
           RETURNING order_id`,
          [safeBranch, input.courierId]
        );
        for (const r of upd.rows) linkedOrderIds.push(String(r.order_id));
      } else if (safeType === 'cod_handover') {
        const upd = await client.query(
          `UPDATE online_deliveries SET cod_settled = TRUE
           WHERE branch_id = $1 AND courier_id = $2 AND cod_settled = FALSE
           RETURNING order_id`,
          [safeBranch, input.courierId]
        );
        for (const r of upd.rows) linkedOrderIds.push(String(r.order_id));
      }
    }

    const ins = await client.query(
      `INSERT INTO online_courier_settlements (
         id, branch_id, courier_id, courier_name, type, amount_rial,
         payment_method, reference_no, note, linked_order_ids_json, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
       RETURNING *`,
      [
        settlementId,
        safeBranch,
        input.courierId,
        courierName,
        safeType,
        amountRial,
        safeMethod,
        String(input.referenceNo || '').trim().slice(0, 80),
        String(input.note || '').trim().slice(0, 300),
        JSON.stringify(linkedOrderIds),
        actorName,
      ]
    );
    created = mapSettlementRow(ins.rows[0]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Optional automatic ERP Treasury voucher for payouts
  if (
    input.recordInTreasury &&
    (safeType === 'wage_payout' || safeType === 'advance' || safeType === 'bonus')
  ) {
    const treasuryId = await createLinkedTreasuryPaymentForCourier(safeBranch, created, actorName);
    if (treasuryId) {
      created.linkedTreasuryId = treasuryId;
      await pool
        .query(`UPDATE online_courier_settlements SET linked_treasury_id = $2 WHERE id = $1`, [
          created.id,
          treasuryId,
        ])
        .catch(() => {});
    }
  }

  return created;
}

// ============================================================================
// ADMIN: ONLINE STORE REGISTERED CUSTOMERS DIRECTORY & MANAGEMENT
// ============================================================================

export interface OnlineStoreAdminCustomerRecord extends ShopCustomerProfile {
  ordersCount: number;
  totalSpentRial: number;
  lastOrderAt?: string | null;
  erpCustomerId?: string | null;
  erpCustomerCode?: string | null;
}

export async function listOnlineStoreCustomersAdmin(
  branchId: string,
  options?: { search?: string }
): Promise<OnlineStoreAdminCustomerRecord[]> {
  const safeBranch = isPostgresModeActive()
    ? (await resolveBranchRecord(branchId).catch(() => ({ id: branchId || DEFAULT_BRANCH_ID }))).id
    : branchId || DEFAULT_BRANCH_ID;
  const searchClean = String(options?.search || '').trim().toLowerCase();

  const { pool: authPool } = await getReadyPool(DEFAULT_BRANCH_ID);
  const { pool: branchPool } = await getReadyPool(safeBranch);

  let baseAccounts: ShopCustomerProfile[] = [];
  if (!authPool) {
    baseAccounts = Array.from(localCustomerAccounts.values());
  } else {
    const { rows } = await authPool.query(
      `SELECT * FROM online_customer_accounts ORDER BY created_at DESC LIMIT 2000`
    );
    baseAccounts = rows.map(mapCustomerAccountRow);
  }

  // Order stats by normalized mobile in current branch
  const orderStatsMap = new Map<
    string,
    { ordersCount: number; totalSpentRial: number; lastOrderAt: string | null }
  >();
  if (branchPool) {
    try {
      const { rows: ordStats } = await branchPool.query(
        `SELECT customer_mobile,
                COUNT(*)::int AS orders_count,
                COALESCE(SUM(CASE WHEN order_status <> 'cancelled' THEN total_rial ELSE 0 END), 0)::bigint AS total_spent,
                MAX(created_at) AS last_order_at
         FROM online_orders
         WHERE branch_id = $1
         GROUP BY customer_mobile`,
        [safeBranch]
      );
      for (const r of ordStats) {
        const norm = normalizeIranianMobile(String(r.customer_mobile || ''));
        if (!norm) continue;
        orderStatsMap.set(norm, {
          ordersCount: Number(r.orders_count || 0),
          totalSpentRial: Number(r.total_spent || 0),
          lastOrderAt: r.last_order_at instanceof Date ? r.last_order_at.toISOString() : r.last_order_at ? String(r.last_order_at) : null,
        });
      }
    } catch {
      // non-fatal
    }
  } else {
    const store = getLocalStore(safeBranch);
    for (const ord of store.orders.values()) {
      const norm = normalizeIranianMobile(ord.customerMobile);
      if (!norm) continue;
      const cur = orderStatsMap.get(norm) || { ordersCount: 0, totalSpentRial: 0, lastOrderAt: null };
      cur.ordersCount += 1;
      if (ord.orderStatus !== 'cancelled') cur.totalSpentRial += Number(ord.totalRial || 0);
      if (!cur.lastOrderAt || (ord.createdAt && ord.createdAt > cur.lastOrderAt)) {
        cur.lastOrderAt = ord.createdAt || cur.lastOrderAt;
      }
      orderStatsMap.set(norm, cur);
    }
  }

  // Linked ERP customer lookup
  const erpMap = new Map<string, { id: string; code: string }>();
  if (isPostgresModeActive()) {
    try {
      const systemActor = {
        id: 'system-online-store',
        username: 'online_store',
        fullName: 'فروشگاه آنلاین گاتان',
        name: 'فروشگاه آنلاین گاتان',
        role: 'مدیر ارشد',
        permissions: ['*'],
        allowedBranches: ['*'],
        is2FA: false,
        isActive: true,
      };
      const loaded = await loadCollectionsFromPg(systemActor, ['customers'], safeBranch);
      const erpCustomers = Array.isArray(loaded.collections.customers)
        ? (loaded.collections.customers as any[])
        : [];
      for (const c of erpCustomers) {
        if (!c) continue;
        const norm = normalizeIranianMobile(c.phone);
        if (!norm) continue;
        if (!erpMap.has(norm)) {
          erpMap.set(norm, { id: String(c.id), code: String(c.code || '') });
        }
      }
    } catch {
      // non-fatal
    }
  }

  let results: OnlineStoreAdminCustomerRecord[] = baseAccounts.map((acc) => {
    const norm = normalizeIranianMobile(acc.mobile);
    const stats = orderStatsMap.get(norm);
    const erp = erpMap.get(norm);
    return {
      ...acc,
      ordersCount: stats?.ordersCount || 0,
      totalSpentRial: stats?.totalSpentRial || 0,
      lastOrderAt: stats?.lastOrderAt || null,
      erpCustomerId: erp?.id || null,
      erpCustomerCode: erp?.code || null,
    };
  });

  if (searchClean) {
    results = results.filter((c) => {
      const haystack = [
        c.fullName,
        c.mobile,
        c.erpCustomerCode || '',
        ...(c.savedAddresses || []).map((a) => `${a.label || ''} ${a.address || ''}`),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(searchClean);
    });
  }

  return results;
}

export async function updateOnlineStoreCustomerAdmin(
  branchId: string,
  customerId: string,
  input: {
    fullName?: string;
    birthdayJalali?: string;
    defaultBranchId?: string | null;
    savedAddresses?: ShopCustomerAddress[];
    marketingSmsOptIn?: boolean;
  }
): Promise<ShopCustomerProfile> {
  const { pool: authPool } = await getReadyPool(DEFAULT_BRANCH_ID);
  let targetMobile = '';
  if (!authPool) {
    const found = Array.from(localCustomerAccounts.values()).find((c) => c.id === customerId);
    if (!found) throw new Error('مشتری آنلاین مورد نظر یافت نشد.');
    targetMobile = found.mobile;
  } else {
    const { rows } = await authPool.query(
      `SELECT mobile FROM online_customer_accounts WHERE id = $1 LIMIT 1`,
      [customerId]
    );
    if (!rows[0]) throw new Error('مشتری آنلاین مورد نظر یافت نشد.');
    targetMobile = String(rows[0].mobile);
  }
  return updateCustomerProfile(customerId, targetMobile, input, branchId);
}

export async function deleteOnlineStoreCustomerAdmin(customerId: string): Promise<void> {
  const { pool: authPool } = await getReadyPool(DEFAULT_BRANCH_ID);
  if (!authPool) {
    for (const [mobile, acc] of localCustomerAccounts.entries()) {
      if (acc.id === customerId) {
        localCustomerAccounts.delete(mobile);
        return;
      }
    }
    throw new Error('مشتری آنلاین مورد نظر یافت نشد.');
  }
  const { rowCount } = await authPool.query(
    `DELETE FROM online_customer_accounts WHERE id = $1`,
    [customerId]
  );
  if (!rowCount) {
    throw new Error('مشتری آنلاین مورد نظر یافت نشد.');
  }
}

