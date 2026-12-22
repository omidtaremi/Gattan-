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
  getMissingCustomerProfileFields,
  isValidGeoCoord,
  isValidIranianMobile,
  isWithinStoreHours,
  normalizeCustomerGender,
  normalizeIranianMobile,
  type AutoDeliveryQuote,
  type CourierAvailability,
  type CourierEmploymentType,
  type CourierFinanceSummary,
  type CourierPayModel,
  type CourierSettlementRecord,
  type CourierSettlementType,
  type CourierVehicleType,
  type CustomerGender,
  type CustomerProfileMissingField,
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
  findCanonicalErpCustomerByMobile,
  getBranchStoreSettings,
  getLocalStore,
  getReadyPool,
  invalidateCustomerReconcileCache,
  listOnlineOrders,
  listSmsTemplates,
  localCustomerOtps,
  localCustomerSessions,
  resolveSmsCredentials,
  resolveTargetPeriodId,
  upsertCanonicalErpCustomerRecord,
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

function isPlaceholderOnlineName(name: string, mobile: string): boolean {
  const clean = String(name || '').trim();
  if (!clean) return true;
  if (normalizeIranianMobile(clean) === mobile) return true;
  if (clean === 'مشتری فروشگاه آنلاین' || clean.startsWith('مشتری آنلاین')) return true;
  return false;
}

function mapErpCustomerToShopProfile(customer: any, fallbackBranchId?: string): ShopCustomerProfile {
  const mobile = normalizeIranianMobile(String(customer?.phone || customer?.tel || ''));
  const rawName = String(customer?.name || '').trim();
  const fullName = isPlaceholderOnlineName(rawName, mobile) ? '' : rawName;
  const gender = normalizeCustomerGender(customer?.gender);
  return {
    id: String(customer?.id || ''),
    mobile,
    mobileVerified: Boolean(customer?.mobileVerified ?? customer?.hasOnlineAccount ?? true),
    fullName,
    gender,
    birthdayJalali: String(customer?.birthdayJalali || ''),
    defaultBranchId: customer?.defaultBranchId || fallbackBranchId || undefined,
    savedAddresses: sanitizeSavedAddresses(customer?.addresses),
    marketingSmsOptIn: Boolean(customer?.marketingSmsOptIn),
    verifiedAt: customer?.verifiedAt ? String(customer.verifiedAt) : undefined,
    createdAt: customer?.createdAt ? String(customer.createdAt) : undefined,
    updatedAt: customer?.updatedAt ? String(customer.updatedAt) : undefined,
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
  const targetBranchForLookup = params.branchId || DEFAULT_BRANCH_ID;
  const existingErp = await findCanonicalErpCustomerByMobile(mobile, targetBranchForLookup);
  const existingName = String(existingErp?.customer?.name || '').trim();
  const isExistingCustomer = Boolean(
    existingErp && existingName.length >= 2 && !isPlaceholderOnlineName(existingName, mobile)
  );

  if (!pool) {
    localCustomerOtps.set(mobile, {
      id: otpId,
      mobile,
      otpHash,
      attempts: 0,
      expiresAt: now + OTP_TTL_MS,
      createdAt: now,
    });
  } else {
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

  // In production, never return demo OTP codes in HTTP responses
  const isProdRuntime =
    process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';
  if (isProdRuntime) {
    throw new Error('سامانه پیامک فروشگاه هنوز پیکربندی نشده است. لطفاً با مدیریت تماس بگیرید.');
  }

  // Non-production dev/preview fallback so owner can test before configuring an SMS line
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
  gender?: string;
  birthdayJalali?: string;
  defaultBranchId?: string;
  marketingSmsOptIn?: boolean;
  ipAddress?: string;
  userAgent?: string;
}): Promise<{
  token: string;
  customer: ShopCustomerProfile;
  isExistingCustomer: boolean;
  needsProfileCompletion: boolean;
  missingProfileFields: CustomerProfileMissingField[];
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

  const rawSyncBranch = params.defaultBranchId || DEFAULT_BRANCH_ID;
  let syncBranch = rawSyncBranch;
  if (isPostgresModeActive()) {
    try {
      syncBranch = (await resolveBranchRecord(rawSyncBranch)).id;
    } catch {
      syncBranch = DEFAULT_BRANCH_ID;
    }
  }

  // 1) Verify & consume OTP atomically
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
  } else {
    const client = await pool.connect();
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
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // 2) Deduplicate strictly by normalized mobile across ALL branches/periods:
  //    - If customer already exists -> sign straight into existing account (NEVER create duplicate)
  //    - If brand-new mobile and fullName not yet entered -> issue verified session and defer ERP creation
  //      until user completes name + gender + birthday so no "مشتری آنلاین + موبایل" placeholder is created
  const existingMatch = await findCanonicalErpCustomerByMobile(mobile, syncBranch);
  const targetBranch = existingMatch?.branchId || syncBranch;
  const cleanIncomingName = String(params.fullName || '').trim().slice(0, 120);
  const cleanIncomingGender = normalizeCustomerGender(params.gender);
  const cleanIncomingBirthday = normalizeJalaliBirthday(params.birthdayJalali);

  let customerProfile: ShopCustomerProfile;
  let isExistingCustomer = false;

  if (existingMatch) {
    const existingName = String(existingMatch.customer?.name || '').trim();
    isExistingCustomer = existingName.length >= 2 && !isPlaceholderOnlineName(existingName, mobile);
    const savedErpCustomer = await upsertCanonicalErpCustomerRecord(targetBranch, {
      mobile,
      name: cleanIncomingName.length >= 2 ? cleanIncomingName : undefined,
      forceNameUpdate: cleanIncomingName.length >= 2,
      ...(cleanIncomingGender ? { gender: cleanIncomingGender } : {}),
      source: 'online_store',
      hasOnlineAccount: true,
      mobileVerified: true,
      verifiedAt: existingMatch.customer?.verifiedAt || nowIso,
      ...(cleanIncomingBirthday ? { birthdayJalali: cleanIncomingBirthday } : {}),
      ...(params.marketingSmsOptIn !== undefined
        ? { marketingSmsOptIn: Boolean(params.marketingSmsOptIn) }
        : {}),
      defaultBranchId: params.defaultBranchId || existingMatch.customer?.defaultBranchId || targetBranch,
    });
    if (!savedErpCustomer) {
      throw new Error('خطا در بازیابی حساب مشتری. لطفاً مجدداً تلاش کنید.');
    }
    customerProfile = mapErpCustomerToShopProfile(savedErpCustomer, targetBranch);
  } else if (cleanIncomingName.length >= 2) {
    const savedErpCustomer = await upsertCanonicalErpCustomerRecord(targetBranch, {
      mobile,
      name: cleanIncomingName,
      forceNameUpdate: true,
      ...(cleanIncomingGender ? { gender: cleanIncomingGender } : {}),
      source: 'online_store',
      hasOnlineAccount: true,
      mobileVerified: true,
      verifiedAt: nowIso,
      ...(cleanIncomingBirthday ? { birthdayJalali: cleanIncomingBirthday } : {}),
      ...(params.marketingSmsOptIn !== undefined
        ? { marketingSmsOptIn: Boolean(params.marketingSmsOptIn) }
        : {}),
      defaultBranchId: params.defaultBranchId || targetBranch,
    });
    if (!savedErpCustomer) {
      throw new Error('خطا در ثبت اطلاعات مشتری در سامانه. لطفاً مجدداً تلاش کنید.');
    }
    customerProfile = mapErpCustomerToShopProfile(savedErpCustomer, targetBranch);
  } else {
    // Brand-new mobile verified via SMS; wait for complete_profile submission before inserting ERP customer
    customerProfile = {
      id: '',
      mobile,
      mobileVerified: true,
      fullName: '',
      gender: cleanIncomingGender,
      birthdayJalali: cleanIncomingBirthday,
      defaultBranchId: params.defaultBranchId || targetBranch,
      savedAddresses: [],
      marketingSmsOptIn: params.marketingSmsOptIn !== undefined ? Boolean(params.marketingSmsOptIn) : true,
      verifiedAt: nowIso,
    };
  }

  // 3) Create secure session token bound to canonical ERP customer ID (or pending-profile) & verified mobile
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);
  const sessionExpires = new Date(now + CUSTOMER_SESSION_TTL_MS).toISOString();
  const sessionCustomerId = customerProfile.id || 'pending-profile';

  if (!pool) {
    localCustomerSessions.set(tokenHash, {
      tokenHash,
      customerId: sessionCustomerId,
      mobile,
      expiresAt: now + CUSTOMER_SESSION_TTL_MS,
    });
  } else {
    await pool.query(
      `INSERT INTO online_customer_sessions (token_hash, customer_id, mobile, expires_at, ip_address, user_agent)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        tokenHash,
        sessionCustomerId,
        mobile,
        sessionExpires,
        params.ipAddress || null,
        String(params.userAgent || '').slice(0, 240) || null,
      ]
    );
  }

  // 4) Keep CRM extension in sync & hydrate any previously stored gender/birthday before checking completion
  if (customerProfile.id || mobile) {
    try {
      const { pool: bPool } = await getReadyPool(targetBranch);
      if (!bPool) {
        const localStore = getLocalStore(targetBranch);
        const prev = localStore.crmExtensions.get(mobile);
        if (!customerProfile.birthdayJalali && prev?.birthdayJalali) {
          customerProfile = { ...customerProfile, birthdayJalali: prev.birthdayJalali };
        }
        if (customerProfile.id) {
          invalidateCustomerReconcileCache(targetBranch);
          localStore.crmExtensions.set(mobile, {
            branchId: targetBranch,
            mobile,
            customerId: customerProfile.id,
            savedAddresses: prev?.savedAddresses || [],
            tags: prev?.tags || [],
            marketingSmsOptIn: customerProfile.marketingSmsOptIn,
            acquisitionChannel: prev?.acquisitionChannel || 'online_shop',
            birthdayJalali: customerProfile.birthdayJalali || prev?.birthdayJalali,
            notes: prev?.notes,
            updatedAt: nowIso,
          });
        }
      } else {
        if (!customerProfile.gender || !customerProfile.birthdayJalali) {
          const extRes = await bPool.query(
            `SELECT gender, birthday_jalali
             FROM crm_customer_extensions
             WHERE mobile = $1 AND (NULLIF(gender, '') IS NOT NULL OR NULLIF(birthday_jalali, '') IS NOT NULL)
             ORDER BY updated_at DESC
             LIMIT 1`,
            [mobile]
          );
          const extRow = extRes.rows[0];
          if (extRow) {
            const hydratedGender = customerProfile.gender || normalizeCustomerGender(extRow.gender);
            const hydratedBirthday = customerProfile.birthdayJalali || normalizeJalaliBirthday(extRow.birthday_jalali);
            customerProfile = {
              ...customerProfile,
              gender: hydratedGender,
              birthdayJalali: hydratedBirthday,
            };
          }
        }
        if (customerProfile.id) {
          invalidateCustomerReconcileCache(targetBranch);
          await bPool.query(
            `INSERT INTO crm_customer_extensions (
               branch_id, mobile, customer_id, saved_addresses_json, tags_json,
               marketing_sms_opt_in, marketing_consent_at, marketing_consent_source,
               acquisition_channel, birthday_jalali, gender, updated_at
             ) VALUES ($1,$2,$3,'[]'::jsonb,'[]'::jsonb,$4,NOW(),'otp_signup','online_shop',$5,$6,NOW())
             ON CONFLICT (branch_id, mobile) DO UPDATE SET
               customer_id = COALESCE(EXCLUDED.customer_id, crm_customer_extensions.customer_id),
               birthday_jalali = COALESCE(NULLIF(EXCLUDED.birthday_jalali, ''), crm_customer_extensions.birthday_jalali),
               gender = COALESCE(NULLIF(EXCLUDED.gender, ''), crm_customer_extensions.gender),
               marketing_sms_opt_in = CASE WHEN EXCLUDED.marketing_sms_opt_in THEN TRUE ELSE crm_customer_extensions.marketing_sms_opt_in END,
               updated_at = NOW()`,
            [
              targetBranch,
              mobile,
              customerProfile.id || null,
              Boolean(customerProfile.marketingSmsOptIn),
              customerProfile.birthdayJalali || null,
              customerProfile.gender || null,
            ]
          );
        }
      }
    } catch (err) {
      console.error('[OnlineStore] verifyCustomerOtp CRM sync failed:', err);
    }
  }

  const missingProfileFields = getMissingCustomerProfileFields(customerProfile);

  return {
    token: rawToken,
    customer: customerProfile,
    isExistingCustomer,
    needsProfileCompletion: missingProfileFields.length > 0,
    missingProfileFields,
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

  let sessionMobile = '';
  if (!pool) {
    const sess = localCustomerSessions.get(tokenHash);
    if (!sess || sess.expiresAt < now) {
      if (sess) localCustomerSessions.delete(tokenHash);
      return null;
    }
    sessionMobile = sess.mobile;
  } else {
    const res = await pool.query(
      `SELECT customer_id, mobile
       FROM online_customer_sessions
       WHERE token_hash = $1 AND expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );
    if (!res.rows[0]) return null;
    sessionMobile = String(res.rows[0].mobile || '');
  }

  const found = await findCanonicalErpCustomerByMobile(sessionMobile);
  if (!found) {
    // Verified OTP session awaiting initial profile completion
    return {
      id: '',
      mobile: normalizeIranianMobile(sessionMobile),
      mobileVerified: true,
      fullName: '',
      gender: '',
      birthdayJalali: '',
      savedAddresses: [],
      marketingSmsOptIn: true,
    };
  }
  let profile = mapErpCustomerToShopProfile(found.customer, found.branchId);
  if ((!profile.gender || !profile.birthdayJalali) && pool) {
    try {
      const extRes = await pool.query(
        `SELECT gender, birthday_jalali
         FROM crm_customer_extensions
         WHERE mobile = $1 AND (NULLIF(gender, '') IS NOT NULL OR NULLIF(birthday_jalali, '') IS NOT NULL)
         ORDER BY updated_at DESC
         LIMIT 1`,
        [profile.mobile]
      );
      const extRow = extRes.rows[0];
      if (extRow) {
        profile = {
          ...profile,
          gender: profile.gender || normalizeCustomerGender(extRow.gender),
          birthdayJalali: profile.birthdayJalali || normalizeJalaliBirthday(extRow.birthday_jalali),
        };
      }
    } catch {
      // Non-fatal hydration fallback
    }
  }
  return profile;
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
  _customerId: string,
  mobileRaw: string,
  input: {
    fullName?: string;
    gender?: CustomerGender | '' | string;
    birthdayJalali?: string;
    defaultBranchId?: string;
    savedAddresses?: ShopCustomerAddress[];
    marketingSmsOptIn?: boolean;
  },
  activeBranchId?: string
): Promise<ShopCustomerProfile> {
  const mobile = normalizeIranianMobile(mobileRaw);
  if (!isValidIranianMobile(mobile)) {
    throw new Error('شماره موبایل مشتری معتبر نیست.');
  }

  const nowIso = new Date().toISOString();
  const cleanName =
    input.fullName !== undefined ? String(input.fullName || '').trim().slice(0, 120) : undefined;
  if (cleanName !== undefined && cleanName.length < 2) {
    throw new Error('نام و نام خانوادگی باید حداقل ۲ کاراکتر باشد.');
  }
  const cleanGender =
    input.gender !== undefined ? normalizeCustomerGender(input.gender) : undefined;
  const cleanBirthday =
    input.birthdayJalali !== undefined
      ? normalizeJalaliBirthday(input.birthdayJalali)
      : undefined;
  const cleanAddresses =
    input.savedAddresses !== undefined ? sanitizeSavedAddresses(input.savedAddresses) : undefined;

  const requestedBranch = activeBranchId || input.defaultBranchId || DEFAULT_BRANCH_ID;
  const existingMatch = await findCanonicalErpCustomerByMobile(mobile, requestedBranch);
  if (!existingMatch && (!cleanName || cleanName.length < 2)) {
    throw new Error('برای تکمیل ثبت‌نام، وارد کردن نام و نام خانوادگی الزامی است.');
  }

  let targetBranch = existingMatch?.branchId || requestedBranch;
  if (!existingMatch && isPostgresModeActive()) {
    try {
      targetBranch = (await resolveBranchRecord(requestedBranch)).id;
    } catch {
      targetBranch = DEFAULT_BRANCH_ID;
    }
  }
  // Preserve any ERP-entered manual addresses that lack map coordinates so storefront edits never erase them
  let mergedSavedAddresses: Array<Record<string, any>> | undefined;
  if (cleanAddresses !== undefined) {
    const existingRawAddresses = Array.isArray(existingMatch?.customer?.addresses)
      ? existingMatch.customer.addresses
      : [];
    const nonGeoErpAddresses = existingRawAddresses.filter(
      (a: any) => a && typeof a === 'object' && !isValidGeoCoord(a.lat, a.lng)
    );
    mergedSavedAddresses = [...cleanAddresses, ...nonGeoErpAddresses];
  }

  const primaryAddr =
    cleanAddresses?.find((a) => a.isDefault) || cleanAddresses?.[0];

  // Strict allowlist: storefront customers can ONLY update their own profile fields (never credit/payment/discount/status)
  const savedErpCustomer = await upsertCanonicalErpCustomerRecord(targetBranch, {
    mobile,
    ...(cleanName !== undefined ? { name: cleanName, forceNameUpdate: true } : {}),
    ...(cleanGender !== undefined ? { gender: cleanGender } : {}),
    ...(cleanBirthday !== undefined ? { birthdayJalali: cleanBirthday } : {}),
    ...(input.defaultBranchId !== undefined ? { defaultBranchId: input.defaultBranchId } : {}),
    ...(mergedSavedAddresses !== undefined
      ? {
          savedAddresses: mergedSavedAddresses,
          replaceAddresses: true,
          address: primaryAddr?.address || '',
        }
      : {}),
    ...(input.marketingSmsOptIn !== undefined
      ? { marketingSmsOptIn: Boolean(input.marketingSmsOptIn) }
      : {}),
    source: 'online_store',
    hasOnlineAccount: true,
    mobileVerified: true,
    verifiedAt: existingMatch?.customer?.verifiedAt || nowIso,
  });

  if (!savedErpCustomer) {
    throw new Error('ذخیره تغییرات پروفایل مشتری با خطا مواجه شد.');
  }

  const updated = mapErpCustomerToShopProfile(savedErpCustomer, targetBranch);

  // Bind any pending OTP sessions for this mobile to the newly created canonical ERP customer ID
  if (!existingMatch && updated.id) {
    try {
      const { pool: authPool } = await getAuthPool();
      if (authPool) {
        await authPool.query(
          `UPDATE online_customer_sessions SET customer_id = $1 WHERE mobile = $2 AND customer_id = 'pending-profile'`,
          [updated.id, mobile]
        );
      } else {
        for (const sess of localCustomerSessions.values()) {
          if (sess.mobile === mobile && sess.customerId === 'pending-profile') {
            sess.customerId = updated.id;
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  // Sync CRM extension cleanly for the active/customer branch
  try {
    invalidateCustomerReconcileCache(targetBranch);
    const { pool: bPool } = await getReadyPool(targetBranch);
    if (!bPool) {
      const store = getLocalStore(targetBranch);
      const prev = store.crmExtensions.get(mobile);
      store.crmExtensions.set(mobile, {
        branchId: targetBranch,
        mobile,
        customerId: updated.id || prev?.customerId,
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
           acquisition_channel, birthday_jalali, gender, updated_at
         ) VALUES ($1,$2,$3,$4::jsonb,$5,NOW(),'customer_profile','online_shop',$6,$7,NOW())
         ON CONFLICT (branch_id, mobile) DO UPDATE SET
           customer_id = COALESCE(EXCLUDED.customer_id, crm_customer_extensions.customer_id),
           saved_addresses_json = EXCLUDED.saved_addresses_json,
           marketing_sms_opt_in = EXCLUDED.marketing_sms_opt_in,
           birthday_jalali = CASE WHEN LENGTH(COALESCE(EXCLUDED.birthday_jalali,'')) >= 8 THEN EXCLUDED.birthday_jalali ELSE crm_customer_extensions.birthday_jalali END,
           gender = COALESCE(NULLIF(EXCLUDED.gender, ''), crm_customer_extensions.gender),
           updated_at = NOW()`,
        [
          targetBranch,
          mobile,
          updated.id || null,
          JSON.stringify(updated.savedAddresses),
          updated.marketingSmsOptIn,
          updated.birthdayJalali || null,
          updated.gender || null,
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
    const activePeriodId = resolveTargetPeriodId(periods, undefined, settlement.createdAt || undefined);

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

