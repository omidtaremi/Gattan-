/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import bcrypt from 'bcryptjs';
import {
  CLIENT_ONLY_DB_KEYS,
  DEFAULT_USER_ROLES,
  canApproveMaintenanceAccounting,
  canWriteCollection,
  isAdminUser,
  isFullAccessRole,
  normalizePermissions,
  type AuthUserLike,
  type UserRoleDefinition,
} from '../shared/rbac.ts';
import {
  buildPublicDigitalMenuPayload,
  sanitizeDigitalMenuConfig,
  DEFAULT_DIGITAL_MENU_CONFIG,
  type DigitalMenuConfig,
  type PublicDigitalMenuPayload,
  type ErpPeriodLike,
  type ErpCategoryLike,
  type ErpProductLike,
} from '../shared/digitalMenu.ts';

import {
  DEFAULT_BRANCHES,
  DEFAULT_BRANCH_ID,
  SECOND_BRANCH_ID,
  buildSafeBranchDbName,
  canAccessBranch,
  isValidPgDatabaseName,
  normalizeAllowedBranches,
  normalizeBranchSlug,
  type BranchDefinition,
} from '../shared/branches.ts';
import {
  IMAGE_BEARING_COLLECTIONS,
  offloadEmbeddedImagesInValue,
} from './realtimeHub.ts';

const CHUNK_SIZE = 5000;
const SESSION_TTL_HOURS = 24 * 7; // 7 days
const PUBLIC_MENU_CACHE_TTL_MS = 30_000;
const LIGHT_STATUS_CACHE_TTL_MS = 8_000;
const PUBLIC_MENU_RELEVANT_KEYS = new Set(['periods', 'productCategories', 'products', 'digitalMenu']);

const cachedPublicMenus = new Map<string, { payload: PublicDigitalMenuPayload; expiresAt: number }>();
const cachedLightStatuses = new Map<string, { status: PgDbStatus; expiresAt: number }>();

export function invalidatePublicDigitalMenuCache(branchId?: string): void {
  if (branchId) {
    cachedPublicMenus.delete(branchId);
  } else {
    cachedPublicMenus.clear();
  }
}

function safePgJsonStringify(value: unknown): string {
  const raw = JSON.stringify(value === undefined ? null : value);
  return raw ? raw.replace(/\\u0000/g, '') : 'null';
}

export interface PgUserPublic {
  id: string;
  username: string;
  fullName: string;
  name: string;
  role: string;
  permissions: string[];
  allowedBranches: string[];
  is2FA: boolean;
  isActive: boolean;
  secretCode?: string;
}

export interface PgBranchStatus extends BranchDefinition {
  databaseExists?: boolean;
  dbSizeBytes?: number;
}

export interface PgDbStatus {
  mode: 'postgres' | 'local';
  configured: boolean;
  connected: boolean;
  dbVersion?: string;
  databaseName?: string;
  branchId?: string;
  branchName?: string;
  dbSizeBytes?: number;
  isEmpty?: boolean;
  initializedByUser?: boolean;
  activeSessionsCount?: number;
  usersCount?: number;
  collectionCounts?: Record<string, number>;
  error?: string;
}

export interface AuditLogEntry {
  id: number;
  userId: string | null;
  username: string;
  action: string;
  collectionKey: string | null;
  recordCount: number | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

const DEFAULT_SEED_USERS = [
  {
    id: 'usr-1',
    username: 'admin',
    fullName: 'مدیر کل سامانه گاتان',
    role: 'مدیر ارشد',
    password: '123',
    is2FA: false,
    secretCode: '123456',
    permissions: ['*'],
  },
  {
    id: 'usr-2',
    username: 'acc',
    fullName: 'حسابدار ارشد',
    role: 'حسابدار',
    password: '123',
    is2FA: false,
    secretCode: '654321',
    permissions: ['items', 'sales', 'cogs', 'payroll', 'expenses', 'procurement'],
  },
  {
    id: 'usr-3',
    username: 'store',
    fullName: 'کاربر انبار گاتان',
    role: 'کاربر انبار',
    password: '123',
    is2FA: false,
    secretCode: '111111',
    permissions: ['items'],
  },
];

let pool: Pool | null = null;
let primaryDbName = 'gatan_db';
const branchPools = new Map<string, Pool>();
const branchSchemaReady = new Set<string>();
let isPgConfigured = false;
let isPgReady = false;
let hasEverConnectedToPg = false;
let previewLocalFallback = false;
let lastPgError: string | null = null;
let initPgInFlight: Promise<void> | null = null;
let lastInitAttemptAt = 0;
let pgReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pgReconnectAttempts = 0;
const PG_RECONNECT_THROTTLE_MS = 4_000;
const MAX_BG_RECONNECT_ATTEMPTS = 24;
const isAiStudioDevPreview =
  Boolean(process.env.K_SERVICE) &&
  process.env.NODE_ENV !== 'production' &&
  process.env.APP_ENV !== 'production';

function isPlaceholderValue(val?: string): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  return trimmed === '' || trimmed.includes('CHANGE_ME_');
}

export function hasPostgresEnv(): boolean {
  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (dbUrl && !isPlaceholderValue(dbUrl)) {
    return true;
  }
  const pgHost = (process.env.PGHOST || '').trim();
  const pgDb = (process.env.PGDATABASE || '').trim();
  const pgPass = (process.env.PGPASSWORD || '').trim();
  if (pgHost && pgDb && !isPlaceholderValue(pgHost) && !isPlaceholderValue(pgDb) && !isPlaceholderValue(pgPass)) {
    return true;
  }
  return false;
}

function createPgPool(overrideDbName?: string): Pool {
  const sslEnabled =
    process.env.PGSSLMODE === 'require' || process.env.DATABASE_SSL === 'true';

  if (overrideDbName && !isValidPgDatabaseName(overrideDbName)) {
    throw new Error('نام پایگاه داده شعبه نامعتبر است.');
  }

  const sslConfig = sslEnabled
    ? {
        rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false',
        ca: process.env.PG_SSL_CA || undefined,
      }
    : undefined;

  if (process.env.DATABASE_URL && process.env.DATABASE_URL.trim() !== '') {
    let connStr = process.env.DATABASE_URL.trim();
    if (overrideDbName) {
      const parsed = new URL(connStr);
      parsed.pathname = `/${overrideDbName}`;
      connStr = parsed.toString();
    }
    return new Pool({
      connectionString: connStr,
      max: overrideDbName ? 12 : 20,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 8_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      ssl: sslConfig,
    });
  }

  return new Pool({
    host: process.env.PGHOST || '127.0.0.1',
    port: Number(process.env.PGPORT || 5432),
    user: process.env.PGUSER || 'postgres',
    password: process.env.PGPASSWORD || '',
    database: overrideDbName || process.env.PGDATABASE || 'gatan_db',
    max: overrideDbName ? 12 : 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 8_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    ssl: sslConfig,
  });
}

function mapBranchRow(row: any): BranchDefinition {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    dbName: String(row.db_name),
    isDefault: Boolean(row.is_default),
    isActive: row.is_active !== false,
    address: row.address ? String(row.address) : undefined,
    phone: row.phone ? String(row.phone) : undefined,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : row.created_at
        ? String(row.created_at)
        : undefined,
  };
}

function readSchemaDdl(): string {
  const schemaPath = path.resolve(process.cwd(), 'db', 'schema.sql');
  if (!fs.existsSync(schemaPath)) return '';
  return fs.readFileSync(schemaPath, 'utf8');
}

async function applySchemaDdlIfChanged(client: PoolClient, dbLabel: string): Promise<void> {
  const ddl = readSchemaDdl();
  if (!ddl) return;
  const ddlHash = crypto.createHash('sha256').update(ddl).digest('hex');

  await client.query("SET lock_timeout = '5s'");
  await client.query("SET statement_timeout = '25s'");
  try {
    // Fast path: if app_metadata exists and schema_sql_hash matches, skip re-running 1400+ lines of DDL
    try {
      const { rows } = await client.query<{ h: string | null }>(
        "SELECT meta_value->>'hash' AS h FROM app_metadata WHERE meta_key = 'schema_sql_hash' LIMIT 1"
      );
      if (rows[0]?.h === ddlHash) {
        return;
      }
    } catch {
      // app_metadata does not exist yet on a brand-new database — proceed to apply DDL
    }

    try {
      await client.query('BEGIN');
      await client.query(ddl);
      await client.query(
        `INSERT INTO app_metadata (meta_key, meta_value, updated_at)
         VALUES ('schema_sql_hash', $1::jsonb, NOW())
         ON CONFLICT (meta_key) DO UPDATE SET meta_value = EXCLUDED.meta_value, updated_at = NOW()`,
        [JSON.stringify({ hash: ddlHash, appliedAt: new Date().toISOString() })]
      );
      await client.query('COMMIT');
    } catch (ddlErr: any) {
      await client.query('ROLLBACK').catch(() => {});
      const code = String(ddlErr?.code || '');
      if (code === '55P03' || code === '57014') {
        // Lock or statement timeout during startup migration: if core tables already exist, don't block ERP startup
        const coreCheck = await client
          .query<{ ok: number }>(
            "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('app_users', 'app_collections')"
          )
          .catch(() => ({ rows: [] }));
        if (coreCheck.rows.length >= 2) {
          console.warn(
            `[PostgreSQL:${dbLabel}] Deferred schema.sql DDL because another query held a lock (${ddlErr?.message || code}); continuing with existing schema.`
          );
          return;
        }
      }
      throw ddlErr;
    }
  } finally {
    await client.query("SET lock_timeout = '0'").catch(() => {});
    await client.query("SET statement_timeout = '0'").catch(() => {});
  }
}

async function ensureBranchDatabaseProvisioned(dbName: string): Promise<Pool> {
  if (!pool) throw new Error('پایگاه داده اصلی PostgreSQL متصل نیست.');
  if (!isValidPgDatabaseName(dbName)) {
    throw new Error('نام پایگاه داده شعبه معتبر نیست (فقط حروف کوچک انگلیسی، اعداد و زیرخط مجاز است).');
  }
  if (dbName === primaryDbName) {
    return pool;
  }

  let targetPool = branchPools.get(dbName);
  if (!targetPool) {
    const { rows } = await pool.query<{ exists: number }>(
      'SELECT 1 AS exists FROM pg_database WHERE datname = $1 LIMIT 1',
      [dbName]
    );
    if (rows.length === 0) {
      try {
        // Safe identifier: strictly validated against ^[a-z][a-z0-9_]{1,48}$ above
        await pool.query(`CREATE DATABASE "${dbName}"`);
        console.log(`[PostgreSQL] Created isolated branch database: ${dbName}`);
      } catch (err: any) {
        if (err?.code === '42501') {
          throw new Error(
            `کاربر پایگاه داده مجوز ساخت دیتابیس جدید (CREATEDB) ندارد. روی سرور Ubuntu دستور زیر را اجرا کنید: sudo -u postgres psql -c "ALTER USER ${process.env.PGUSER || 'gatan_user'} CREATEDB;" و یا دیتابیس ${dbName} را بسازید.`
          );
        }
        if (err?.code !== '42P04') {
          throw err;
        }
      }
    }

    targetPool = createPgPool(dbName);
    targetPool.on('error', (poolErr) => {
      console.warn(`[PostgreSQL:${dbName}] Pool background notice:`, poolErr?.message || String(poolErr));
    });
    branchPools.set(dbName, targetPool);
  }

  if (!branchSchemaReady.has(dbName)) {
    const client = await targetPool.connect();
    try {
      await applySchemaDdlIfChanged(client, dbName);
      branchSchemaReady.add(dbName);
    } finally {
      client.release();
    }
  }

  return targetPool;
}

export async function resolveBranchRecord(branchIdOrSlug?: string): Promise<BranchDefinition> {
  if (!pool) {
    return {
      ...DEFAULT_BRANCHES[0],
      dbName: primaryDbName,
    };
  }
  const clean = String(branchIdOrSlug || '').trim();
  if (!clean) {
    const { rows } = await pool.query(
      'SELECT * FROM app_branches WHERE is_default = TRUE ORDER BY created_at ASC LIMIT 1'
    );
    if (rows[0]) return mapBranchRow(rows[0]);
    return { ...DEFAULT_BRANCHES[0], dbName: primaryDbName };
  }

  const { rows } = await pool.query(
    'SELECT * FROM app_branches WHERE id = $1 OR slug = $1 LIMIT 1',
    [clean]
  );
  if (rows[0]) {
    return mapBranchRow(rows[0]);
  }
  if (clean === DEFAULT_BRANCH_ID) {
    return { ...DEFAULT_BRANCHES[0], dbName: primaryDbName };
  }
  throw new Error('شعبه مورد نظر یافت نشد.');
}

export async function getBranchContext(
  branchIdOrSlug?: string
): Promise<{ targetPool: Pool; branch: BranchDefinition }> {
  if (!pool) {
    throw new Error('پایگاه داده PostgreSQL متصل نیست.');
  }
  const branch = await resolveBranchRecord(branchIdOrSlug);
  if (branch.isDefault || branch.dbName === primaryDbName) {
    return { targetPool: pool, branch };
  }
  const targetPool = await ensureBranchDatabaseProvisioned(branch.dbName);
  return { targetPool, branch };
}

const isProductionPgEnv =
  process.env.NODE_ENV === 'production' || process.env.APP_ENV === 'production';

// Ephemeral per-process fallback used ONLY in non-production dev/preview when AUTH_SECRET is unset
const EPHEMERAL_DEV_AUTH_SECRET = crypto.randomBytes(32).toString('hex');

function resolveSessionAuthSecret(): string {
  const configured = String(process.env.AUTH_SECRET || '').trim();
  if (configured && !isPlaceholderValue(configured)) {
    return configured;
  }
  if (isProductionPgEnv) {
    throw new Error(
      'متغیر محیطی AUTH_SECRET در محیط Production تنظیم نشده است. لطفاً یک کلید تصادفی قوی (حداقل ۳۲ کاراکتر) در فایل .env تنظیم کنید.'
    );
  }
  return EPHEMERAL_DEV_AUTH_SECRET;
}

function hashToken(token: string): string {
  const secret = resolveSessionAuthSecret();
  return crypto.createHmac('sha256', secret).update(token).digest('hex');
}

function isBcryptHash(val: string): boolean {
  return /^\$2[aby]\$\d{2}\$/.test(val);
}

function mapUserRow(row: any, includeSecret = false): PgUserPublic {
  const perms = Array.isArray(row.permissions) ? row.permissions : [];
  const normalizedPerms = normalizePermissions(perms);
  const roleStr = String(row.role);
  const mapped: PgUserPublic = {
    id: String(row.id),
    username: String(row.username),
    fullName: String(row.full_name),
    name: String(row.full_name),
    role: roleStr,
    permissions: normalizedPerms,
    allowedBranches: normalizeAllowedBranches(row.allowed_branches, roleStr, normalizedPerms),
    is2FA: Boolean(row.is_2fa),
    isActive: row.is_active !== false,
  };
  if (includeSecret) {
    mapped.secretCode = String(row.secret_code || '');
  }
  return mapped;
}

function mapRoleRow(row: any): UserRoleDefinition {
  const perms = Array.isArray(row.permissions) ? row.permissions : [];
  return {
    id: String(row.id),
    name: String(row.name),
    description: row.description ? String(row.description) : '',
    permissions: normalizePermissions(perms),
    isSystem: Boolean(row.is_system || row.name === 'مدیر ارشد'),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : (row.created_at ? String(row.created_at) : undefined),
  };
}

export function isPostgresModeActive(): boolean {
  return isPgConfigured && isPgReady && pool !== null;
}

export function getLastPostgresError(): string | null {
  return lastPgError;
}

function clearScheduledPgReconnect(): void {
  if (pgReconnectTimer) {
    clearTimeout(pgReconnectTimer);
    pgReconnectTimer = null;
  }
}

function schedulePostgresReconnectRetry(): void {
  if (!isPgConfigured || isPgReady || pgReconnectTimer) return;
  if (pgReconnectAttempts >= MAX_BG_RECONNECT_ATTEMPTS) return;
  pgReconnectAttempts += 1;
  const delayMs = Math.min(3_000 * pgReconnectAttempts, 15_000);
  pgReconnectTimer = setTimeout(() => {
    pgReconnectTimer = null;
    if (!isPgConfigured || isPgReady) return;
    void initPostgres();
  }, delayMs);
  if (typeof pgReconnectTimer.unref === 'function') {
    pgReconnectTimer.unref();
  }
}

export async function ensurePostgresReady(): Promise<boolean> {
  if (isPostgresModeActive()) return true;
  if (!hasPostgresEnv() || previewLocalFallback) {
    isPgConfigured = false;
    return false;
  }
  isPgConfigured = true;
  if (initPgInFlight) {
    await Promise.race([
      initPgInFlight,
      new Promise<void>((resolve) => setTimeout(resolve, 8_000)),
    ]);
    return isPostgresModeActive();
  }
  const now = Date.now();
  if (lastInitAttemptAt > 0 && now - lastInitAttemptAt < PG_RECONNECT_THROTTLE_MS) {
    return isPostgresModeActive();
  }
  await initPostgres();
  return isPostgresModeActive();
}

export function getPgPool(): Pool | null {
  return isPostgresModeActive() ? pool : null;
}

export async function getPgPoolAsync(branchIdOrSlug?: string): Promise<Pool | null> {
  if (!isPostgresModeActive() || !pool) return null;
  if (!branchIdOrSlug || branchIdOrSlug === DEFAULT_BRANCH_ID) return pool;
  try {
    const ctx = await getBranchContext(branchIdOrSlug);
    return ctx.targetPool;
  } catch {
    return null;
  }
}

export async function initPostgres(): Promise<void> {
  if (initPgInFlight) {
    return initPgInFlight;
  }
  const runInit = async (): Promise<void> => {
    lastInitAttemptAt = Date.now();
    isPgConfigured = hasPostgresEnv();
    if (!isPgConfigured) {
      clearScheduledPgReconnect();
      isPgReady = false;
      lastPgError = null;
      console.log(
        '[PostgreSQL] DATABASE_URL / PGHOST is not configured. Running in local browser storage mode.'
      );
      return;
    }

    if (isProductionPgEnv) {
      try {
        // Fail-fast in production if AUTH_SECRET is missing/placeholder, but record error cleanly for status diagnostics
        resolveSessionAuthSecret();
      } catch (authErr: any) {
        isPgReady = false;
        lastPgError = authErr?.message || String(authErr);
        console.error('[PostgreSQL] Configuration error:', lastPgError);
        return;
      }
    }

    const maxStartupAttempts = pgReconnectAttempts === 0 ? 3 : 1;
    for (let attempt = 1; attempt <= maxStartupAttempts; attempt++) {
      try {
        if (pool) {
          await pool.end().catch(() => {});
          pool = null;
        }
        pool = createPgPool();
    pool.on('error', (poolErr) => {
      // Idle client disconnects are normal on VPS/NAT networks; pg.Pool automatically
      // opens fresh connections on the next query. Never flip isPgReady=false here!
      lastPgError = poolErr?.message || String(poolErr);
      console.warn('[PostgreSQL] Idle pool client notice (auto-recovering):', lastPgError);
    });
    const client = await pool.connect();
    try {
      await applySchemaDdlIfChanged(client, 'primary');

      // Seed default users if app_users table is empty
      const { rows: countRows } = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM app_users'
      );
      const usersCount = Number(countRows[0]?.cnt || 0);
      if (usersCount === 0) {
        if (isProductionPgEnv) {
          const initAdminPass = String(process.env.INITIAL_ADMIN_PASSWORD || '').trim();
          const initAdminUser = String(process.env.INITIAL_ADMIN_USERNAME || 'admin').trim() || 'admin';
          if (initAdminPass && !isPlaceholderValue(initAdminPass) && initAdminPass.length >= 8) {
            const pwHash = await bcrypt.hash(initAdminPass, 12);
            const randomMfa = String(crypto.randomInt(100000, 999999));
            await client.query(
              `INSERT INTO app_users (id, username, full_name, role, permissions, password_hash, is_2fa, secret_code, is_active)
               VALUES ($1, $2, $3, $4, $5::jsonb, $6, FALSE, $7, TRUE)
               ON CONFLICT (username) DO NOTHING`,
              ['usr-1', initAdminUser, 'مدیر کل سامانه گاتان', 'مدیر ارشد', JSON.stringify(['*']), pwHash, randomMfa]
            );
            console.log(`[PostgreSQL] Seeded initial production admin user (${initAdminUser}) from INITIAL_ADMIN_PASSWORD.`);
          } else {
            console.warn(
              '[PostgreSQL] app_users is empty in production and INITIAL_ADMIN_PASSWORD (min 8 chars) is not set. Weak default accounts were NOT created.'
            );
          }
        } else {
          for (const u of DEFAULT_SEED_USERS) {
            const pwHash = await bcrypt.hash(u.password, 10);
            await client.query(
              `INSERT INTO app_users (id, username, full_name, role, permissions, password_hash, is_2fa, secret_code, is_active)
               VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, TRUE)
               ON CONFLICT (username) DO NOTHING`,
              [
                u.id,
                u.username,
                u.fullName,
                u.role,
                JSON.stringify(u.permissions),
                pwHash,
                u.is2FA,
                u.secretCode,
              ]
            );
          }
          console.log('[PostgreSQL] Seeded development RBAC users (admin, acc, store).');
        }
      }

      // Seed default roles if app_roles is empty and sync any custom roles already present in app_users
      const { rows: roleCountRows } = await client.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM app_roles'
      );
      const rolesCount = Number(roleCountRows[0]?.cnt || 0);
      if (rolesCount === 0) {
        for (const roleDef of DEFAULT_USER_ROLES) {
          await client.query(
            `INSERT INTO app_roles (id, name, description, permissions, is_system)
             VALUES ($1, $2, $3, $4::jsonb, $5)
             ON CONFLICT (name) DO NOTHING`,
            [
              roleDef.id,
              roleDef.name,
              roleDef.description || '',
              JSON.stringify(roleDef.permissions),
              Boolean(roleDef.isSystem),
            ]
          );
        }
      }
      // Guarantee any existing user roles exist in app_roles as well
      const { rows: distinctUserRoles } = await client.query<{ role: string; permissions: unknown }>(
        `SELECT DISTINCT ON (role) role, permissions
         FROM app_users
         WHERE TRIM(COALESCE(role, '')) <> ''
         ORDER BY role, created_at ASC`
      );
      for (const ur of distinctUserRoles) {
        const rName = String(ur.role || '').trim();
        if (!rName) continue;
        const rPerms = rName === 'مدیر ارشد'
          ? ['*']
          : normalizePermissions(Array.isArray(ur.permissions) ? (ur.permissions as string[]) : []);
        const rId = `role-${crypto.createHash('md5').update(rName).digest('hex').slice(0, 10)}`;
        await client.query(
          `INSERT INTO app_roles (id, name, description, permissions, is_system)
           VALUES ($1, $2, $3, $4::jsonb, $5)
           ON CONFLICT (name) DO NOTHING`,
          [
            rId,
            rName,
            rName === 'مدیر ارشد' ? 'دسترسی کامل به تمامی بخش‌های سامانه' : '',
            JSON.stringify(rPerms),
            rName === 'مدیر ارشد',
          ]
        );
      }

      const { rows: dbNameRows } = await client.query<{ db_name: string }>(
        'SELECT current_database() AS db_name'
      );
      if (dbNameRows[0]?.db_name) {
        primaryDbName = String(dbNameRows[0].db_name);
        branchSchemaReady.add(primaryDbName);
      }

      // Seed default two branches in app_branches (Branch 1 keeps primaryDbName with 0 data loss)
      await client.query(
        `INSERT INTO app_branches (id, slug, name, db_name, is_default, is_active)
         VALUES ($1, $2, $3, $4, TRUE, TRUE)
         ON CONFLICT (id) DO UPDATE
         SET db_name = EXCLUDED.db_name, is_default = TRUE`,
        [DEFAULT_BRANCH_ID, 'branch-1', 'شعبه ۱ (مرکزی)', primaryDbName]
      );
      await client.query(
        `INSERT INTO app_branches (id, slug, name, db_name, is_default, is_active)
         VALUES ($1, $2, $3, $4, FALSE, TRUE)
         ON CONFLICT (id) DO NOTHING`,
        [SECOND_BRANCH_ID, 'branch-2', 'شعبه ۲', 'gatan_branch_2']
      );

      isPgReady = true;
      hasEverConnectedToPg = true;
      lastPgError = null;
      pgReconnectAttempts = 0;
      clearScheduledPgReconnect();
      console.log(`[PostgreSQL] Connected (${primaryDbName}) and schema initialized successfully.`);

      // Opportunistically provision second branch DB if missing (non-blocking if user lacks CREATEDB)
      ensureBranchDatabaseProvisioned('gatan_branch_2').catch((branchErr: any) => {
        console.warn('[PostgreSQL] Notice initializing gatan_branch_2:', branchErr?.message || branchErr);
      });
      return;
    } finally {
      client.release();
    }
  } catch (err: any) {
    isPgReady = false;
    lastPgError = err?.message || String(err);
    const code = err?.code || '';
    if (pool) {
      await pool.end().catch(() => {});
      pool = null;
    }
    const isTransientConnErr =
      code === 'ECONNREFUSED' ||
      code === '57P03' || // the database system is starting up
      code === 'ETIMEDOUT' ||
      code === 'ENOTFOUND' ||
      lastPgError.includes('ECONNREFUSED') ||
      lastPgError.includes('starting up') ||
      lastPgError.includes('timeout');
    if (isTransientConnErr && isAiStudioDevPreview && !hasEverConnectedToPg) {
      // Ephemeral AI Studio dev preview container with no local PostgreSQL daemon on 127.0.0.1:5432
      previewLocalFallback = true;
      isPgConfigured = false;
      console.log(
        '[PostgreSQL] No local PostgreSQL instance detected in AI Studio preview; running in local browser storage mode.'
      );
      return;
    }
    if (isTransientConnErr && attempt < maxStartupAttempts) {
      const retryWait = 1200;
      console.warn(
        `[PostgreSQL] Startup connection attempt ${attempt}/${maxStartupAttempts} failed (${lastPgError}); retrying in ${retryWait}ms...`
      );
      await new Promise((r) => setTimeout(r, retryWait));
      continue;
    }
    // Real VPS / production server: NEVER flip isPgConfigured = false when PostgreSQL env vars are configured;
    // keep mode='postgres' (connected=false) and auto-reconnect in the background.
    if (isTransientConnErr) {
      console.warn(
        `[PostgreSQL] Server temporarily unreachable (${lastPgError}). Scheduling automatic reconnect...`
      );
    } else {
      console.error('[PostgreSQL] Initialization failed:', lastPgError);
    }
    schedulePostgresReconnectRetry();
    return;
  }
    }
  };

  initPgInFlight = runInit().finally(() => {
    initPgInFlight = null;
  });
  return initPgInFlight;
}

export async function closePostgresPools(): Promise<void> {
  clearScheduledPgReconnect();
  const closers: Array<Promise<unknown>> = [];
  for (const [, bp] of branchPools.entries()) {
    closers.push(bp.end().catch(() => {}));
  }
  branchPools.clear();
  if (pool) {
    const p = pool;
    pool = null;
    isPgReady = false;
    closers.push(p.end().catch(() => {}));
  }
  await Promise.allSettled(closers);
}

export async function getPublicBranchesFromPg(): Promise<
  Array<{ id: string; slug: string; name: string; isDefault: boolean; isActive: boolean }>
> {
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT id, slug, name, is_default, is_active
     FROM app_branches
     WHERE is_active = TRUE
     ORDER BY is_default DESC, created_at ASC`
  );
  return rows.map((r) => ({
    id: String(r.id),
    slug: String(r.slug),
    name: String(r.name),
    isDefault: Boolean(r.is_default),
    isActive: r.is_active !== false,
  }));
}

export async function getBranchesWithStatusFromPg(
  actor: AuthUserLike,
  options?: { light?: boolean }
): Promise<PgBranchStatus[]> {
  if (!pool) return [];
  const adminView = isAdminUser(actor);
  const { rows } = await pool.query(
    `SELECT * FROM app_branches
     ORDER BY is_default DESC, created_at ASC`
  );
  const allBranches = rows.map(mapBranchRow);
  const visibleBranches = adminView
    ? allBranches
    : allBranches.filter((b) => b.isActive && canAccessBranch(actor, b.id));

  if (!adminView || visibleBranches.length === 0 || options?.light) {
    return visibleBranches;
  }

  const dbNames = visibleBranches.map((b) => b.dbName);
  const { rows: dbRows } = await pool.query<{ datname: string; size_bytes: string }>(
    `SELECT datname, pg_database_size(datname)::text AS size_bytes
     FROM pg_database
     WHERE datname = ANY($1::text[])`,
    [dbNames]
  );
  const sizeMap = new Map<string, number>();
  for (const r of dbRows) {
    sizeMap.set(String(r.datname), Number(r.size_bytes || 0));
  }

  return visibleBranches.map((b) => ({
    ...b,
    databaseExists: sizeMap.has(b.dbName),
    dbSizeBytes: sizeMap.get(b.dbName) ?? 0,
  }));
}

export async function createBranchAdminInPg(
  actor: AuthUserLike,
  input: {
    name: string;
    slug?: string;
    dbName?: string;
    address?: string;
    phone?: string;
  },
  ipAddress?: string
): Promise<PgBranchStatus> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  const cleanName = String(input.name || '').trim();
  if (!cleanName) throw new Error('نام شعبه الزامی است.');

  const { rows: existingRows } = await pool.query('SELECT id, slug, db_name FROM app_branches');
  let maxNum = 2;
  const usedIds = new Set<string>();
  const usedSlugs = new Set<string>();
  const usedDbNames = new Set<string>();
  for (const r of existingRows) {
    usedIds.add(String(r.id));
    usedSlugs.add(String(r.slug));
    usedDbNames.add(String(r.db_name));
    const m = String(r.id).match(/^branch-(\d+)$/);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }

  let seq = maxNum + 1;
  let newId = `branch-${seq}`;
  while (usedIds.has(newId)) {
    seq++;
    newId = `branch-${seq}`;
  }

  const baseSlug = normalizeBranchSlug(input.slug || '', newId);
  let finalSlug = baseSlug;
  let slugSuffix = 2;
  while (usedSlugs.has(finalSlug)) {
    finalSlug = `${baseSlug}-${slugSuffix++}`;
  }

  let finalDbName = String(input.dbName || '').trim().toLowerCase();
  if (finalDbName) {
    if (!isValidPgDatabaseName(finalDbName)) {
      throw new Error('نام دیتابیس شعبه باید با حرف انگلیسی کوچک شروع شود و فقط شامل حروف کوچک انگلیسی، اعداد و _ باشد.');
    }
    if (usedDbNames.has(finalDbName)) {
      throw new Error('نام دیتابیس انتخاب‌شده قبلاً برای شعبه دیگری ثبت شده است.');
    }
  } else {
    finalDbName = buildSafeBranchDbName(seq);
    while (usedDbNames.has(finalDbName)) {
      seq++;
      finalDbName = buildSafeBranchDbName(seq);
    }
  }

  // Provision physical PostgreSQL database and initialize schema first
  await ensureBranchDatabaseProvisioned(finalDbName);

  const { rows } = await pool.query(
    `INSERT INTO app_branches (id, slug, name, db_name, is_default, is_active, address, phone)
     VALUES ($1, $2, $3, $4, FALSE, TRUE, $5, $6)
     RETURNING *`,
    [
      newId,
      finalSlug,
      cleanName,
      finalDbName,
      input.address ? String(input.address).trim().slice(0, 250) : null,
      input.phone ? String(input.phone).trim().slice(0, 60) : null,
    ]
  );

  await logAuditAction(
    pool,
    actor.id || null,
    actor.username || 'admin',
    'BRANCH_CREATE',
    'branches',
    1,
    { branchId: newId, name: cleanName, dbName: finalDbName, slug: finalSlug },
    ipAddress
  );

  const created = mapBranchRow(rows[0]);
  return { ...created, databaseExists: true, dbSizeBytes: 0 };
}

export async function updateBranchAdminInPg(
  actor: AuthUserLike,
  branchId: string,
  input: {
    name?: string;
    address?: string;
    phone?: string;
    isActive?: boolean;
  },
  ipAddress?: string
): Promise<BranchDefinition> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  const { rows: existingRows } = await pool.query(
    'SELECT * FROM app_branches WHERE id = $1 LIMIT 1',
    [branchId]
  );
  const existing = existingRows[0];
  if (!existing) throw new Error('شعبه مورد نظر یافت نشد.');

  const nextName = input.name !== undefined ? String(input.name).trim() : String(existing.name);
  if (!nextName) throw new Error('نام شعبه نمی‌تواند خالی باشد.');

  const nextActive = input.isActive !== undefined ? Boolean(input.isActive) : existing.is_active !== false;
  if (existing.is_default && !nextActive) {
    throw new Error('شعبه پیش‌فرض (مرکزی) را نمی‌توان غیرفعال کرد.');
  }

  const nextAddress =
    input.address !== undefined
      ? String(input.address).trim().slice(0, 250) || null
      : existing.address;
  const nextPhone =
    input.phone !== undefined
      ? String(input.phone).trim().slice(0, 60) || null
      : existing.phone;

  const { rows } = await pool.query(
    `UPDATE app_branches
     SET name = $1,
         address = $2,
         phone = $3,
         is_active = $4,
         updated_at = NOW()
     WHERE id = $5
     RETURNING *`,
    [nextName, nextAddress, nextPhone, nextActive, branchId]
  );

  await logAuditAction(
    pool,
    actor.id || null,
    actor.username || 'admin',
    'BRANCH_UPDATE',
    'branches',
    1,
    { branchId, name: nextName, isActive: nextActive },
    ipAddress
  );

  invalidatePublicDigitalMenuCache(branchId);
  return mapBranchRow(rows[0]);
}

export async function deleteBranchAdminInPg(
  actor: AuthUserLike,
  branchId: string,
  ipAddress?: string
): Promise<void> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  const { rows: existingRows } = await pool.query(
    'SELECT * FROM app_branches WHERE id = $1 LIMIT 1',
    [branchId]
  );
  const existing = existingRows[0];
  if (!existing) throw new Error('شعبه مورد نظر یافت نشد.');
  if (existing.is_default) {
    throw new Error('شعبه اصلی (مرکزی) قابل حذف نیست.');
  }

  const dbName = String(existing.db_name);
  const existingPool = branchPools.get(dbName);
  if (existingPool) {
    branchPools.delete(dbName);
    branchSchemaReady.delete(dbName);
    await existingPool.end().catch(() => {});
  }

  await pool.query('DELETE FROM app_branches WHERE id = $1', [branchId]);
  invalidatePublicDigitalMenuCache(branchId);

  await logAuditAction(
    pool,
    actor.id || null,
    actor.username || 'admin',
    'BRANCH_DELETE',
    'branches',
    1,
    { branchId, name: existing.name, dbName },
    ipAddress
  );
}

export async function getPostgresStatus(
  branchId?: string,
  options?: { light?: boolean }
): Promise<PgDbStatus> {
  if (!hasPostgresEnv() || previewLocalFallback) {
    isPgConfigured = false;
    return {
      mode: 'local',
      configured: false,
      connected: false,
    };
  }
  isPgConfigured = true;

  if (!pool || !isPgReady) {
    await ensurePostgresReady();
  }

  if (previewLocalFallback) {
    return {
      mode: 'local',
      configured: false,
      connected: false,
    };
  }

  if (!pool) {
    return {
      mode: 'postgres',
      configured: true,
      connected: false,
      error: lastPgError || 'اتصال به پایگاه داده PostgreSQL هنوز برقرار نشده است.',
    };
  }

  const cacheKey = String(branchId || DEFAULT_BRANCH_ID);
  if (options?.light) {
    const cached = cachedLightStatuses.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.status;
    }
  }

  try {
    const { targetPool, branch } = await getBranchContext(branchId);

    if (options?.light) {
      const [collRes, metaRes] = await Promise.all([
        targetPool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM app_collections'),
        targetPool.query<{ meta_value: any }>(
          "SELECT meta_value FROM app_metadata WHERE meta_key = 'seed_state'"
        ),
      ]);
      isPgReady = true;
      lastPgError = null;
      const seedState = metaRes.rows[0]?.meta_value;
      const lightStatus: PgDbStatus = {
        mode: 'postgres',
        configured: true,
        connected: true,
        databaseName: branch.dbName,
        branchId: branch.id,
        branchName: branch.name,
        isEmpty: Number(collRes.rows[0]?.cnt || 0) === 0,
        initializedByUser: Boolean(seedState?.initializedByUser),
      };
      cachedLightStatuses.set(cacheKey, {
        status: lightStatus,
        expiresAt: Date.now() + LIGHT_STATUS_CACHE_TTL_MS,
      });
      return lightStatus;
    }

    const [verRes, sizeRes, sessRes, usersRes, collRes, metaRes] = await Promise.all([
      targetPool.query<{ version: string; db_name: string }>(
        'SELECT version() AS version, current_database() AS db_name'
      ),
      targetPool.query<{ size_bytes: string }>(
        'SELECT pg_database_size(current_database())::text AS size_bytes'
      ),
      pool.query<{ cnt: string }>(
        'SELECT COUNT(*)::text AS cnt FROM app_sessions WHERE expires_at > NOW()'
      ),
      pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM app_users'),
      targetPool.query<{ collection_key: string; item_count: number }>(
        'SELECT collection_key, item_count FROM app_collections'
      ),
      targetPool.query<{ meta_value: any }>(
        "SELECT meta_value FROM app_metadata WHERE meta_key = 'seed_state'"
      ),
    ]);

    isPgReady = true;
    lastPgError = null;

    const collectionCounts: Record<string, number> = {};
    for (const row of collRes.rows) {
      collectionCounts[row.collection_key] = Number(row.item_count || 0);
    }

    const seedState = metaRes.rows[0]?.meta_value;
    return {
      mode: 'postgres',
      configured: true,
      connected: true,
      dbVersion: verRes.rows[0]?.version?.split(' ').slice(0, 2).join(' ') || 'PostgreSQL',
      databaseName: verRes.rows[0]?.db_name,
      branchId: branch.id,
      branchName: branch.name,
      dbSizeBytes: Number(sizeRes.rows[0]?.size_bytes || 0),
      isEmpty: collRes.rows.length === 0,
      initializedByUser: Boolean(seedState?.initializedByUser),
      activeSessionsCount: Number(sessRes.rows[0]?.cnt || 0),
      usersCount: Number(usersRes.rows[0]?.cnt || 0),
      collectionCounts,
    };
  } catch (err: any) {
    const message = err?.message || String(err);
    cachedLightStatuses.delete(cacheKey);
    // Record diagnostic error without flipping global isPgReady=false while pool is alive;
    // pg.Pool auto-reconnects on the next query, so a transient hiccup must not 503 all users.
    lastPgError = message;
    return {
      mode: 'postgres',
      configured: true,
      connected: false,
      error: message || 'Connection check failed',
    };
  }
}

export async function getPublicUsersFromPg(): Promise<
  Array<{ id: string; username: string; fullName: string; role: string; is2FA: boolean; allowedBranches: string[] }>
> {
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT id, username, full_name, role, permissions, allowed_branches, is_2fa
     FROM app_users
     WHERE is_active = TRUE
     ORDER BY CASE WHEN username = 'admin' THEN 0 ELSE 1 END, created_at ASC`
  );
  return rows.map((r) => ({
    id: String(r.id),
    username: String(r.username),
    fullName: String(r.full_name),
    role: String(r.role),
    is2FA: Boolean(r.is_2fa),
    allowedBranches: normalizeAllowedBranches(
      r.allowed_branches,
      String(r.role),
      Array.isArray(r.permissions) ? r.permissions : []
    ),
  }));
}

export async function authenticateUserInPg(
  username: string,
  password: string,
  mfaCode?: string,
  ipAddress?: string,
  userAgent?: string
): Promise<{
  ok: boolean;
  requires2FA?: boolean;
  token?: string;
  user?: PgUserPublic;
  error?: string;
}> {
  if (!pool) return { ok: false, error: 'پایگاه داده PostgreSQL متصل نیست.' };

  const cleanUsername = String(username || '').trim();
  const { rows } = await pool.query(
    'SELECT * FROM app_users WHERE username = $1 LIMIT 1',
    [cleanUsername]
  );

  const row = rows[0];
  if (!row) {
    return { ok: false, error: 'نام کاربری یا رمز عبور اشتباه است.' };
  }
  if (row.is_active === false) {
    return { ok: false, error: 'حساب کاربری شما غیرفعال شده است. با مدیر سیستم تماس بگیرید.' };
  }

  const storedHash = String(row.password_hash || '');
  let passwordMatched = false;
  if (isBcryptHash(storedHash)) {
    passwordMatched = await bcrypt.compare(password, storedHash);
  } else {
    passwordMatched = storedHash === password;
    if (passwordMatched) {
      // Auto-upgrade legacy plaintext password to bcrypt
      const upgraded = await bcrypt.hash(password, 10);
      await pool.query(
        'UPDATE app_users SET password_hash = $1, updated_at = NOW() WHERE id = $2',
        [upgraded, row.id]
      );
    }
  }

  if (!passwordMatched) {
    return { ok: false, error: 'نام کاربری یا رمز عبور اشتباه است.' };
  }

  const safeUser = mapUserRow(row, false);

  if (row.is_2fa) {
    if (!mfaCode || !mfaCode.trim()) {
      return { ok: false, requires2FA: true, user: safeUser };
    }
    if (mfaCode.trim() !== String(row.secret_code || '').trim()) {
      return { ok: false, error: 'کد تایید دو مرحله‌ای وارد شده معتبر نمی‌باشد.' };
    }
  }

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000);
  const cleanUa = userAgent ? String(userAgent).slice(0, 500) : null;

  // Replace previous sessions for the same user on the same browser/device to prevent buildup
  if (cleanUa) {
    await pool
      .query('DELETE FROM app_sessions WHERE user_id = $1 AND user_agent = $2', [row.id, cleanUa])
      .catch(() => {});
  }

  await pool.query(
    `INSERT INTO app_sessions (token_hash, user_id, expires_at, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5)`,
    [tokenHash, row.id, expiresAt, ipAddress || null, cleanUa]
  );

  // Clean up expired sessions and cap any legacy >24h sessions to 1 day
  pool
    .query(
      `DELETE FROM app_sessions WHERE expires_at <= NOW()`
    )
    .catch(() => {});
  pool
    .query(
      `UPDATE app_sessions
       SET expires_at = NOW() + INTERVAL '24 hours'
       WHERE expires_at > NOW() + INTERVAL '24 hours'`
    )
    .catch(() => {});

  await logAuditAction(
    pool,
    row.id,
    row.username,
    'LOGIN',
    null,
    null,
    { role: row.role },
    ipAddress
  );

  return {
    ok: true,
    token: rawToken,
    user: safeUser,
  };
}

export async function getSessionUserFromPg(token: string): Promise<PgUserPublic | null> {
  if (!pool || !token) return null;
  const tokenHash = hashToken(token);
  const { rows } = await pool.query(
    `SELECT u.*
     FROM app_sessions s
     JOIN app_users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE
     LIMIT 1`,
    [tokenHash]
  );
  if (!rows[0]) return null;
  return mapUserRow(rows[0], false);
}

export async function revokeSessionInPg(token: string): Promise<void> {
  if (!pool || !token) return;
  const tokenHash = hashToken(token);
  await pool.query('DELETE FROM app_sessions WHERE token_hash = $1', [tokenHash]);
}

export async function cleanupOldSessionsInPg(keepToken?: string): Promise<{ removed: number; remaining: number }> {
  if (!pool) return { removed: 0, remaining: 0 };
  const keepHash = keepToken ? hashToken(keepToken) : null;
  const delRes = keepHash
    ? await pool.query('DELETE FROM app_sessions WHERE token_hash <> $1', [keepHash])
    : await pool.query('DELETE FROM app_sessions WHERE expires_at <= NOW()');
  const countRes = await pool.query<{ cnt: string }>(
    'SELECT COUNT(*)::text AS cnt FROM app_sessions WHERE expires_at > NOW()'
  );
  return {
    removed: Number(delRes.rowCount || 0),
    remaining: Number(countRes.rows[0]?.cnt || 0),
  };
}

export async function getAllUsersAdminFromPg(): Promise<PgUserPublic[]> {
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT * FROM app_users ORDER BY CASE WHEN username = 'admin' THEN 0 ELSE 1 END, created_at ASC`
  );
  return rows.map((r) => mapUserRow(r, true));
}

export async function createUserAdminInPg(
  actor: AuthUserLike,
  input: {
    id?: string;
    username: string;
    fullName: string;
    role: string;
    permissions: string[];
    allowedBranches?: string[];
    password: string;
    is2FA?: boolean;
    secretCode?: string;
    isActive?: boolean;
  },
  ipAddress?: string
): Promise<PgUserPublic> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');

  const cleanUsername = String(input.username || '').trim();
  if (!cleanUsername) throw new Error('نام کاربری الزامی است.');
  if (!input.password || !input.password.trim()) {
    throw new Error('رمز عبور برای کاربر جدید الزامی است.');
  }

  const id = input.id?.trim() || `usr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const pwHash = await bcrypt.hash(input.password, 10);
  const perms = normalizePermissions(input.permissions);
  const roleName = input.role || 'کاربر انبار';
  const allowedBranches = normalizeAllowedBranches(input.allowedBranches, roleName, perms);

  const { rows } = await pool.query(
    `INSERT INTO app_users (id, username, full_name, role, permissions, allowed_branches, password_hash, is_2fa, secret_code, is_active)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10)
     RETURNING *`,
    [
      id,
      cleanUsername,
      input.fullName.trim() || cleanUsername,
      roleName,
      JSON.stringify(perms),
      JSON.stringify(allowedBranches),
      pwHash,
      Boolean(input.is2FA),
      String(input.secretCode || '123456'),
      input.isActive !== false,
    ]
  );

  await logAuditAction(
    pool,
    actor.id || null,
    actor.username || 'admin',
    'USER_CREATE',
    'users',
    1,
    { targetUsername: cleanUsername, role: roleName, permissions: perms, allowedBranches },
    ipAddress
  );

  return mapUserRow(rows[0], true);
}

export async function updateUserAdminInPg(
  actor: AuthUserLike,
  userId: string,
  input: {
    username?: string;
    fullName?: string;
    role?: string;
    permissions?: string[];
    allowedBranches?: string[];
    password?: string;
    is2FA?: boolean;
    secretCode?: string;
    isActive?: boolean;
  },
  ipAddress?: string
): Promise<PgUserPublic> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');

  const existingRes = await pool.query('SELECT * FROM app_users WHERE id = $1 LIMIT 1', [userId]);
  const existing = existingRes.rows[0];
  if (!existing) throw new Error('کاربر مورد نظر یافت نشد.');

  const nextUsername = input.username !== undefined ? input.username.trim() : existing.username;
  const nextFullName = input.fullName !== undefined ? input.fullName.trim() : existing.full_name;
  const nextRole = input.role !== undefined ? input.role : existing.role;
  const nextPerms =
    input.permissions !== undefined
      ? normalizePermissions(input.permissions)
      : existing.permissions;
  const nextAllowedBranches =
    input.allowedBranches !== undefined
      ? normalizeAllowedBranches(input.allowedBranches, nextRole, nextPerms)
      : normalizeAllowedBranches(existing.allowed_branches, nextRole, nextPerms);
  const nextIs2FA = input.is2FA !== undefined ? Boolean(input.is2FA) : existing.is_2fa;
  const nextSecret = input.secretCode !== undefined ? String(input.secretCode) : existing.secret_code;
  const nextIsActive = input.isActive !== undefined ? Boolean(input.isActive) : existing.is_active;

  let nextPasswordHash = existing.password_hash;
  if (input.password && input.password.trim() !== '') {
    nextPasswordHash = await bcrypt.hash(input.password, 10);
  }

  const { rows } = await pool.query(
    `UPDATE app_users
     SET username = $1,
         full_name = $2,
         role = $3,
         permissions = $4::jsonb,
         allowed_branches = $5::jsonb,
         password_hash = $6,
         is_2fa = $7,
         secret_code = $8,
         is_active = $9,
         updated_at = NOW()
     WHERE id = $10
     RETURNING *`,
    [
      nextUsername,
      nextFullName,
      nextRole,
      JSON.stringify(nextPerms),
      JSON.stringify(nextAllowedBranches),
      nextPasswordHash,
      nextIs2FA,
      nextSecret,
      nextIsActive,
      userId,
    ]
  );

  // If user deactivated, revoke active sessions
  if (!nextIsActive) {
    await pool.query('DELETE FROM app_sessions WHERE user_id = $1', [userId]);
  }

  await logAuditAction(
    pool,
    actor.id || null,
    actor.username || 'admin',
    'USER_UPDATE',
    'users',
    1,
    { targetUserId: userId, targetUsername: nextUsername, role: nextRole, allowedBranches: nextAllowedBranches },
    ipAddress
  );

  return mapUserRow(rows[0], true);
}

export async function deleteUserAdminInPg(
  actor: AuthUserLike,
  userId: string,
  ipAddress?: string
): Promise<void> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  if (actor.id === userId) {
    throw new Error('شما نمی‌توانید حساب کاربری فعلی خودتان را حذف کنید.');
  }
  const { rows } = await pool.query('DELETE FROM app_users WHERE id = $1 RETURNING username', [
    userId,
  ]);
  if (!rows[0]) throw new Error('کاربر مورد نظر یافت نشد.');

  await logAuditAction(
    pool,
    actor.id || null,
    actor.username || 'admin',
    'USER_DELETE',
    'users',
    1,
    { targetUsername: rows[0].username },
    ipAddress
  );
}

export async function getRolesAdminFromPg(): Promise<UserRoleDefinition[]> {
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT * FROM app_roles
     ORDER BY CASE WHEN name = 'مدیر ارشد' THEN 0 WHEN is_system THEN 1 ELSE 2 END, created_at ASC`
  );
  return rows.map((r) => mapRoleRow(r));
}

export async function createRoleAdminInPg(
  actor: AuthUserLike,
  input: {
    id?: string;
    name: string;
    description?: string;
    permissions: string[];
  },
  ipAddress?: string
): Promise<UserRoleDefinition> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');

  const cleanName = String(input.name || '').trim();
  if (!cleanName) throw new Error('نام نقش کاربری الزامی است.');

  const cleanDesc = String(input.description || '').trim();
  const perms = isFullAccessRole({ name: cleanName, permissions: input.permissions })
    ? ['*']
    : normalizePermissions(input.permissions);
  const id = input.id?.trim() || `role-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const { rows } = await pool.query(
    `INSERT INTO app_roles (id, name, description, permissions, is_system)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     RETURNING *`,
    [id, cleanName, cleanDesc, safePgJsonStringify(perms), cleanName === 'مدیر ارشد']
  );

  await logAuditAction(
    pool,
    actor.id || null,
    actor.username || 'admin',
    'ROLE_CREATE',
    'roles',
    1,
    { roleName: cleanName, permissions: perms },
    ipAddress
  );

  return mapRoleRow(rows[0]);
}

export async function updateRoleAdminInPg(
  actor: AuthUserLike,
  roleId: string,
  input: {
    name?: string;
    description?: string;
    permissions?: string[];
    applyToExistingUsers?: boolean;
  },
  ipAddress?: string
): Promise<UserRoleDefinition> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existingRes = await client.query('SELECT * FROM app_roles WHERE id = $1 LIMIT 1', [roleId]);
    const existing = existingRes.rows[0];
    if (!existing) throw new Error('نقش کاربری مورد نظر یافت نشد.');

    const oldName = String(existing.name);
    const isProtectedAdmin = Boolean(existing.is_system) || oldName === 'مدیر ارشد';
    const nextName = input.name !== undefined ? String(input.name).trim() : oldName;
    if (!nextName) throw new Error('نام نقش کاربری نمی‌تواند خالی باشد.');
    if (isProtectedAdmin && nextName !== 'مدیر ارشد') {
      throw new Error('نام نقش سیستمی «مدیر ارشد» قابل تغییر نیست.');
    }

    const nextDesc = input.description !== undefined ? String(input.description).trim() : String(existing.description || '');
    const rawNextPerms = input.permissions !== undefined
      ? input.permissions
      : (Array.isArray(existing.permissions) ? existing.permissions : []);
    const nextPerms = isProtectedAdmin || isFullAccessRole({ name: nextName, permissions: rawNextPerms })
      ? ['*']
      : normalizePermissions(rawNextPerms);

    const { rows } = await client.query(
      `UPDATE app_roles
       SET name = $1,
           description = $2,
           permissions = $3::jsonb,
           updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [nextName, nextDesc, safePgJsonStringify(nextPerms), roleId]
    );

    if (nextName !== oldName) {
      await client.query(
        'UPDATE app_users SET role = $1, updated_at = NOW() WHERE role = $2',
        [nextName, oldName]
      );
    }

    if (input.applyToExistingUsers) {
      await client.query(
        'UPDATE app_users SET permissions = $1::jsonb, updated_at = NOW() WHERE role = $2',
        [safePgJsonStringify(nextPerms), nextName]
      );
    }

    await logAuditAction(
      client,
      actor.id || null,
      actor.username || 'admin',
      'ROLE_UPDATE',
      'roles',
      1,
      { roleId, oldName, nextName, applyToExistingUsers: Boolean(input.applyToExistingUsers) },
      ipAddress
    );

    await client.query('COMMIT');
    return mapRoleRow(rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteRoleAdminInPg(
  actor: AuthUserLike,
  roleId: string,
  ipAddress?: string
): Promise<void> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');

  const existingRes = await pool.query('SELECT * FROM app_roles WHERE id = $1 LIMIT 1', [roleId]);
  const existing = existingRes.rows[0];
  if (!existing) throw new Error('نقش کاربری مورد نظر یافت نشد.');

  if (existing.is_system || existing.name === 'مدیر ارشد') {
    throw new Error('نقش سیستمی «مدیر ارشد» قابل حذف نیست.');
  }

  const { rows: usageRows } = await pool.query<{ cnt: string }>(
    'SELECT COUNT(*)::text AS cnt FROM app_users WHERE role = $1',
    [existing.name]
  );
  const usedCount = Number(usageRows[0]?.cnt || 0);
  if (usedCount > 0) {
    throw new Error(`این نقش هم‌اکنون به ${usedCount} کاربر اختصاص دارد. ابتدا نقش کاربران مرتبط را تغییر دهید.`);
  }

  await pool.query('DELETE FROM app_roles WHERE id = $1', [roleId]);

  await logAuditAction(
    pool,
    actor.id || null,
    actor.username || 'admin',
    'ROLE_DELETE',
    'roles',
    1,
    { roleName: existing.name },
    ipAddress
  );
}

async function logAuditAction(
  executor: Pool | PoolClient,
  userId: string | null,
  username: string,
  action: string,
  collectionKey: string | null,
  recordCount: number | null,
  details: Record<string, unknown> | null,
  ipAddress?: string
): Promise<void> {
  try {
    await executor.query(
      `INSERT INTO app_audit_logs (user_id, username, action, collection_key, record_count, details, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
      [
        userId,
        username,
        action,
        collectionKey,
        recordCount,
        details ? JSON.stringify(details) : null,
        ipAddress || null,
      ]
    );
  } catch (err) {
    console.warn('[PostgreSQL] Audit log write warning:', err);
  }
}

export interface RecordPatchUpsert {
  id: string;
  sortOrder?: number;
  data: Record<string, unknown>;
}

export interface RecordPatchInput {
  upserts?: RecordPatchUpsert[];
  deletes?: string[];
}

const RECORD_STORE_STUB = JSON.stringify({ __recordStore: true });
const RECORD_UPSERT_BATCH_SIZE = 1000;

function isRecordStoreMarker(data: unknown): boolean {
  return Boolean(
    data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      (data as Record<string, unknown>).__recordStore === true
  );
}

function canStoreAsRecords(value: unknown): value is Array<Record<string, unknown>> {
  if (!Array.isArray(value) || value.length === 0) return false;
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const rawId = (item as Record<string, unknown>).id;
    if (typeof rawId !== 'string' || !rawId.trim()) return false;
    const cleanId = rawId.trim();
    if (seen.has(cleanId)) return false;
    seen.add(cleanId);
  }
  return true;
}

async function bulkUpsertRecordsInTx(
  client: PoolClient,
  collectionKey: string,
  entries: Array<{ id: string; sortOrder: number; data: unknown }>,
  recordVersion: number
): Promise<void> {
  if (entries.length === 0) return;
  for (let offset = 0; offset < entries.length; offset += RECORD_UPSERT_BATCH_SIZE) {
    const batch = entries.slice(offset, offset + RECORD_UPSERT_BATCH_SIZE);
    const ids: string[] = new Array(batch.length);
    const orders: number[] = new Array(batch.length);
    const payloads: string[] = new Array(batch.length);
    for (let i = 0; i < batch.length; i++) {
      ids[i] = batch[i].id;
      orders[i] = batch[i].sortOrder;
      payloads[i] = safePgJsonStringify(batch[i].data);
    }
    await client.query(
      `INSERT INTO app_collection_records (collection_key, record_id, sort_order, data, record_version, updated_at)
       SELECT $1, r_id, r_ord, r_data, $5::bigint, NOW()
       FROM UNNEST($2::text[], $3::int[], $4::jsonb[]) AS t(r_id, r_ord, r_data)
       ON CONFLICT (collection_key, record_id) DO UPDATE
       SET data = EXCLUDED.data,
           sort_order = CASE WHEN EXCLUDED.sort_order >= 0 THEN EXCLUDED.sort_order ELSE app_collection_records.sort_order END,
           record_version = EXCLUDED.record_version,
           updated_at = NOW()`,
      [collectionKey, ids, orders, payloads, recordVersion]
    );
  }
}

async function saveCollectionInTx(
  client: PoolClient,
  collectionKey: string,
  rawValue: unknown,
  username: string,
  branchId?: string
): Promise<number> {
  const value = IMAGE_BEARING_COLLECTIONS.has(collectionKey)
    ? offloadEmbeddedImagesInValue(rawValue, branchId)
    : rawValue;

  await client.query('DELETE FROM app_collection_chunks WHERE collection_key = $1', [
    collectionKey,
  ]);
  await client.query('DELETE FROM app_collection_records WHERE collection_key = $1', [
    collectionKey,
  ]);
  await client.query('DELETE FROM app_collection_tombstones WHERE collection_key = $1', [
    collectionKey,
  ]);

  const isArr = Array.isArray(value);
  const itemCount = isArr ? (value as unknown[]).length : value && typeof value === 'object' ? 1 : 0;

  // Store ID-bearing array collections in app_collection_records for instant record-level future edits
  if (canStoreAsRecords(value)) {
    const { rows } = await client.query<{ version: string }>(
      `INSERT INTO app_collections (collection_key, data, item_count, is_chunked, version, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, FALSE, 1, $4, NOW())
       ON CONFLICT (collection_key) DO UPDATE
       SET data = EXCLUDED.data,
           item_count = EXCLUDED.item_count,
           is_chunked = FALSE,
           version = app_collections.version + 1,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()
       RETURNING version::text AS version`,
      [collectionKey, RECORD_STORE_STUB, value.length, username]
    );

    const newVersion = Number(rows[0]?.version || 1);
    await client.query(
      `UPDATE app_collections SET data = $2::jsonb WHERE collection_key = $1`,
      [collectionKey, JSON.stringify({ __recordStore: true, fullResetVersion: newVersion })]
    );

    const entries = value.map((item, idx) => ({
      id: String(item.id).trim(),
      sortOrder: idx,
      data: item,
    }));
    await bulkUpsertRecordsInTx(client, collectionKey, entries, newVersion);
    return newVersion;
  }

  if (isArr && (value as unknown[]).length > CHUNK_SIZE) {
    const arr = value as unknown[];
    const chunkCount = Math.ceil(arr.length / CHUNK_SIZE);
    const stub = { __chunked: true, chunkCount, totalItems: arr.length };

    const { rows } = await client.query<{ version: string }>(
      `INSERT INTO app_collections (collection_key, data, item_count, is_chunked, version, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, TRUE, 1, $4, NOW())
       ON CONFLICT (collection_key) DO UPDATE
       SET data = EXCLUDED.data,
           item_count = EXCLUDED.item_count,
           is_chunked = TRUE,
           version = app_collections.version + 1,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()
       RETURNING version::text AS version`,
      [collectionKey, safePgJsonStringify(stub), arr.length, username]
    );

    const chunkIndices: number[] = [];
    const chunkPayloads: string[] = [];
    for (let c = 0; c < chunkCount; c++) {
      chunkIndices.push(c);
      chunkPayloads.push(safePgJsonStringify(arr.slice(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE)));
    }
    await client.query(
      `INSERT INTO app_collection_chunks (collection_key, chunk_index, data)
       SELECT $1, c_idx, c_data
       FROM UNNEST($2::int[], $3::jsonb[]) AS t(c_idx, c_data)`,
      [collectionKey, chunkIndices, chunkPayloads]
    );

    return Number(rows[0]?.version || 1);
  }

  const serialized = safePgJsonStringify(value);
  const { rows } = await client.query<{ version: string }>(
    `INSERT INTO app_collections (collection_key, data, item_count, is_chunked, version, updated_by, updated_at)
     VALUES ($1, $2::jsonb, $3, FALSE, 1, $4, NOW())
     ON CONFLICT (collection_key) DO UPDATE
     SET data = EXCLUDED.data,
         item_count = EXCLUDED.item_count,
         is_chunked = FALSE,
         version = app_collections.version + 1,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()
     RETURNING version::text AS version`,
    [collectionKey, serialized, itemCount, username]
  );

  return Number(rows[0]?.version || 1);
}

async function applyRecordPatchInTx(
  client: PoolClient,
  collectionKey: string,
  patch: RecordPatchInput,
  username: string,
  branchId?: string
): Promise<{ version: number; itemCount: number; upsertsCount: number; deletesCount: number }> {
  let { rows: metaRows } = await client.query<{ data: unknown; is_chunked: boolean; version: string }>(
    'SELECT data, is_chunked, version::text AS version FROM app_collections WHERE collection_key = $1 FOR UPDATE',
    [collectionKey]
  );

  let currentVersion = Number(metaRows[0]?.version || 0);

  if (metaRows.length === 0) {
    await client.query(
      `INSERT INTO app_collections (collection_key, data, item_count, is_chunked, version, updated_by, updated_at)
       VALUES ($1, $2::jsonb, 0, FALSE, 0, $3, NOW())
       ON CONFLICT (collection_key) DO NOTHING`,
      [collectionKey, JSON.stringify({ __recordStore: true, fullResetVersion: 1 }), username]
    );
    const reloaded = await client.query<{ data: unknown; is_chunked: boolean; version: string }>(
      'SELECT data, is_chunked, version::text AS version FROM app_collections WHERE collection_key = $1 FOR UPDATE',
      [collectionKey]
    );
    metaRows = reloaded.rows;
    currentVersion = Number(metaRows[0]?.version || 0);
  }
  if (metaRows.length > 0 && !isRecordStoreMarker(metaRows[0].data)) {
    // One-time transparent migration of existing collection into app_collection_records
    let legacyItems: unknown[] = [];
    if (metaRows[0].is_chunked) {
      const { rows: chunkRows } = await client.query<{ data: unknown[] }>(
        'SELECT data FROM app_collection_chunks WHERE collection_key = $1 ORDER BY chunk_index ASC',
        [collectionKey]
      );
      for (const ch of chunkRows) {
        if (Array.isArray(ch.data)) {
          for (let i = 0; i < ch.data.length; i++) {
            legacyItems.push(ch.data[i]);
          }
        }
      }
      await client.query('DELETE FROM app_collection_chunks WHERE collection_key = $1', [
        collectionKey,
      ]);
    } else if (Array.isArray(metaRows[0].data)) {
      legacyItems = metaRows[0].data as unknown[];
    }

    await client.query('DELETE FROM app_collection_records WHERE collection_key = $1', [
      collectionKey,
    ]);

    const seenIds = new Set<string>();
    const migratedEntries: Array<{ id: string; sortOrder: number; data: unknown }> = [];
    for (let i = 0; i < legacyItems.length; i++) {
      const item = legacyItems[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rawId = (item as Record<string, unknown>).id;
      const cleanId = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : `${collectionKey}-mig-${i}`;
      if (seenIds.has(cleanId)) continue;
      seenIds.add(cleanId);
      migratedEntries.push({ id: cleanId, sortOrder: i, data: item });
    }
    const migVersion = Math.max(1, currentVersion);
    await bulkUpsertRecordsInTx(client, collectionKey, migratedEntries, migVersion);

    await client.query(
      `UPDATE app_collections
       SET data = $2::jsonb, is_chunked = FALSE
       WHERE collection_key = $1`,
      [collectionKey, JSON.stringify({ __recordStore: true, fullResetVersion: migVersion })]
    );
  }

  const nextVersion = currentVersion + 1;

  const cleanDeletes = Array.isArray(patch.deletes)
    ? Array.from(
        new Set(
          patch.deletes
            .filter((d): d is string => typeof d === 'string' && d.trim() !== '')
            .map((d) => d.trim())
        )
      )
    : [];

  if (cleanDeletes.length > 0) {
    await client.query(
      'DELETE FROM app_collection_records WHERE collection_key = $1 AND record_id = ANY($2::text[])',
      [collectionKey, cleanDeletes]
    );
    await client.query(
      `INSERT INTO app_collection_tombstones (collection_key, record_id, deleted_version, deleted_at)
       SELECT $1, r_id, $3::bigint, NOW()
       FROM UNNEST($2::text[]) AS t(r_id)
       ON CONFLICT (collection_key, record_id) DO UPDATE
       SET deleted_version = EXCLUDED.deleted_version,
           deleted_at = NOW()`,
      [collectionKey, cleanDeletes, nextVersion]
    );
  }

  const offloadImages = IMAGE_BEARING_COLLECTIONS.has(collectionKey);
  const upsertMap = new Map<string, { id: string; sortOrder: number; data: Record<string, unknown> }>();
  if (Array.isArray(patch.upserts)) {
    for (const entry of patch.upserts) {
      if (!entry || typeof entry !== 'object') continue;
      const rawId = typeof entry.id === 'string' ? entry.id.trim() : '';
      const rawDataObj = entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data)
        ? (entry.data as Record<string, unknown>)
        : null;
      const resolvedId = rawId || (rawDataObj && typeof rawDataObj.id === 'string' ? rawDataObj.id.trim() : '');
      if (!resolvedId || !rawDataObj) continue;
      const dataObj = offloadImages
        ? offloadEmbeddedImagesInValue(rawDataObj, branchId)
        : rawDataObj;
      const sortOrder =
        typeof entry.sortOrder === 'number' && Number.isFinite(entry.sortOrder) && entry.sortOrder >= 0
          ? Math.floor(entry.sortOrder)
          : -1;
      upsertMap.set(resolvedId, { id: resolvedId, sortOrder, data: dataObj });
    }
  }

  const upsertEntries = Array.from(upsertMap.values());
  if (upsertEntries.length > 0) {
    await bulkUpsertRecordsInTx(client, collectionKey, upsertEntries, nextVersion);
    const upsertedIds = upsertEntries.map((e) => e.id);
    await client.query(
      'DELETE FROM app_collection_tombstones WHERE collection_key = $1 AND record_id = ANY($2::text[])',
      [collectionKey, upsertedIds]
    );
  }

  const { rows: updatedMeta } = await client.query<{ version: string; item_count: number }>(
    `UPDATE app_collections
     SET item_count = (SELECT COUNT(*)::int FROM app_collection_records WHERE collection_key = $1),
         version = $3::bigint,
         updated_by = $2,
         updated_at = NOW()
     WHERE collection_key = $1
     RETURNING version::text AS version, item_count`,
    [collectionKey, username, nextVersion]
  );

  // Periodically prune tombstones older than 14 days so the tombstone table stays tiny
  if (nextVersion % 25 === 0) {
    await client.query(
      `DELETE FROM app_collection_tombstones WHERE collection_key = $1 AND deleted_at < NOW() - INTERVAL '14 days'`,
      [collectionKey]
    );
  }

  return {
    version: Number(updatedMeta[0]?.version || nextVersion),
    itemCount: Number(updatedMeta[0]?.item_count || 0),
    upsertsCount: upsertEntries.length,
    deletesCount: cleanDeletes.length,
  };
}

export async function getCollectionVersionsFromPg(branchId?: string): Promise<Record<string, number>> {
  if (!pool) return {};
  const { targetPool } = await getBranchContext(branchId);
  const { rows } = await targetPool.query<{ collection_key: string; version: string }>(
    'SELECT collection_key, version::text AS version FROM app_collections'
  );
  const versions: Record<string, number> = {};
  for (const r of rows) {
    versions[r.collection_key] = Number(r.version || 1);
  }
  return versions;
}

export interface CollectionRecordDelta {
  upserts: Array<{ id: string; sortOrder: number; data: Record<string, unknown> }>;
  deletes: string[];
  version: number;
}

export interface PgCollectionManifestItem {
  key: string;
  version: number;
  itemCount: number;
  isChunked: boolean;
  isRecordStore: boolean;
  inlineBytes: number;
}

export async function loadCollectionManifestFromPg(branchId?: string): Promise<{
  branchId: string;
  isEmpty: boolean;
  collections: PgCollectionManifestItem[];
  versions: Record<string, number>;
}> {
  if (!pool) {
    return {
      branchId: String(branchId || DEFAULT_BRANCH_ID),
      isEmpty: true,
      collections: [],
      versions: {},
    };
  }
  const { targetPool, branch } = await getBranchContext(branchId);
  const { rows } = await targetPool.query<{
    collection_key: string;
    item_count: number;
    is_chunked: boolean;
    version: string;
    is_record_store: boolean;
    inline_bytes: string;
  }>(
    `SELECT
       collection_key,
       item_count,
       is_chunked,
       version::text AS version,
       (jsonb_typeof(data) = 'object' AND COALESCE(data->>'__recordStore', '') = 'true') AS is_record_store,
       CASE
         WHEN is_chunked OR (jsonb_typeof(data) = 'object' AND COALESCE(data->>'__recordStore', '') = 'true')
         THEN 0
         ELSE pg_column_size(data)
       END::text AS inline_bytes
     FROM app_collections
     ORDER BY collection_key ASC`
  );

  const versions: Record<string, number> = {};
  const collections: PgCollectionManifestItem[] = rows.map((r) => {
    const key = String(r.collection_key);
    const version = Number(r.version || 1);
    versions[key] = version;
    return {
      key,
      version,
      itemCount: Number(r.item_count || 0),
      isChunked: Boolean(r.is_chunked),
      isRecordStore: Boolean(r.is_record_store),
      inlineBytes: Number(r.inline_bytes || 0),
    };
  });

  return {
    branchId: branch.id,
    isEmpty: collections.length === 0,
    collections,
    versions,
  };
}

const PERIOD_SCOPED_COLLECTION_KEYS = new Set([
  'salesTransactions',
  'treasuryReceipts',
  'treasuryPayments',
  'productSales',
  'attendanceRecords',
  'shiftAssignments',
  'payrollItems',
  'stockCounts',
  'endOfDaySurplusRecords',
  'customerProductionOrders',
  'counterpartySettlements',
  'barterTransactions',
]);

export async function loadCollectionPageFromPg(
  actor: AuthUserLike,
  collectionKey: string,
  branchId?: string,
  options?: {
    limit?: number;
    afterSortOrder?: number;
    afterRecordId?: string;
    afterChunkIndex?: number;
    periodId?: string;
  }
): Promise<{
  branchId: string;
  key: string;
  version: number;
  storageType: 'records' | 'chunks' | 'inline' | 'missing';
  items?: unknown[];
  value?: unknown;
  hasMore: boolean;
  nextCursor: {
    afterSortOrder?: number;
    afterRecordId?: string;
    afterChunkIndex?: number;
  } | null;
}> {
  const cleanKey = String(collectionKey || '').trim();
  if (!cleanKey || cleanKey.length > 120) {
    throw new Error('نام کالکشن نامعتبر است.');
  }
  if (!pool) {
    throw new Error('پایگاه داده PostgreSQL متصل نیست.');
  }

  const { targetPool, branch } = await getBranchContext(branchId);

  if (cleanKey === 'users') {
    const { rows: userRows } = await pool.query(
      `SELECT * FROM app_users ORDER BY CASE WHEN username = 'admin' THEN 0 ELSE 1 END, created_at ASC`
    );
    const adminView = isAdminUser(actor);
    return {
      branchId: branch.id,
      key: 'users',
      version: 1,
      storageType: 'inline',
      value: userRows.map((u) => ({
        ...mapUserRow(u, adminView),
        password: '',
      })),
      hasMore: false,
      nextCursor: null,
    };
  }

  if (cleanKey === 'roles') {
    const roles = await getRolesAdminFromPg();
    return {
      branchId: branch.id,
      key: 'roles',
      version: 1,
      storageType: 'inline',
      value: roles,
      hasMore: false,
      nextCursor: null,
    };
  }

  const { rows: metaRows } = await targetPool.query<{
    is_chunked: boolean;
    version: string;
    is_record_store: boolean;
  }>(
    `SELECT
       is_chunked,
       version::text AS version,
       (jsonb_typeof(data) = 'object' AND COALESCE(data->>'__recordStore', '') = 'true') AS is_record_store
     FROM app_collections
     WHERE collection_key = $1
     LIMIT 1`,
    [cleanKey]
  );

  if (metaRows.length === 0) {
    return {
      branchId: branch.id,
      key: cleanKey,
      version: 1,
      storageType: 'missing',
      value: undefined,
      hasMore: false,
      nextCursor: null,
    };
  }

  const meta = metaRows[0];
  const version = Number(meta.version || 1);

  if (meta.is_record_store) {
    const rawLimit = Number(options?.limit || 2500);
    const limit = Math.max(50, Math.min(3000, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 2500));
    const maxPageBytes = 2_500_000; // ~2.5 MB Postgres column bytes: cuts round-trips while remaining safe with gzip & VPS RAM limits
    const hasCursor =
      typeof options?.afterSortOrder === 'number' &&
      Number.isFinite(options.afterSortOrder) &&
      typeof options?.afterRecordId === 'string' &&
      options.afterRecordId.length > 0;
    const cleanPeriodId = typeof options?.periodId === 'string' ? options.periodId.trim() : '';
    const usePeriodFilter =
      cleanPeriodId.length > 0 &&
      cleanPeriodId.length <= 120 &&
      PERIOD_SCOPED_COLLECTION_KEYS.has(cleanKey);

    const { rows: recRows } = usePeriodFilter
      ? hasCursor
        ? await targetPool.query<{
            record_id: string;
            sort_order: number;
            data: unknown;
            candidate_count: string;
          }>(
            `WITH candidates AS (
               SELECT record_id, sort_order, data, pg_column_size(data)::bigint AS row_bytes
               FROM app_collection_records
               WHERE collection_key = $1
                 AND COALESCE(data->>'periodId', '') = $2
                 AND (sort_order, record_id) > ($3::int, $4::text)
               ORDER BY sort_order ASC, record_id ASC
               LIMIT $5::int
             ),
             budgeted AS (
               SELECT
                 record_id,
                 sort_order,
                 data,
                 SUM(row_bytes) OVER (ORDER BY sort_order ASC, record_id ASC) AS cum_bytes,
                 ROW_NUMBER() OVER (ORDER BY sort_order ASC, record_id ASC) AS rn,
                 COUNT(*) OVER () AS candidate_count
               FROM candidates
             )
             SELECT record_id, sort_order, data, candidate_count::text AS candidate_count
             FROM budgeted
             WHERE rn = 1 OR (rn <= $6::int AND cum_bytes <= $7::bigint)
             ORDER BY sort_order ASC, record_id ASC`,
            [
              cleanKey,
              cleanPeriodId,
              Math.floor(options!.afterSortOrder!),
              options!.afterRecordId!,
              limit + 1,
              limit,
              maxPageBytes,
            ]
          )
        : await targetPool.query<{
            record_id: string;
            sort_order: number;
            data: unknown;
            candidate_count: string;
          }>(
            `WITH candidates AS (
               SELECT record_id, sort_order, data, pg_column_size(data)::bigint AS row_bytes
               FROM app_collection_records
               WHERE collection_key = $1
                 AND COALESCE(data->>'periodId', '') = $2
               ORDER BY sort_order ASC, record_id ASC
               LIMIT $3::int
             ),
             budgeted AS (
               SELECT
                 record_id,
                 sort_order,
                 data,
                 SUM(row_bytes) OVER (ORDER BY sort_order ASC, record_id ASC) AS cum_bytes,
                 ROW_NUMBER() OVER (ORDER BY sort_order ASC, record_id ASC) AS rn,
                 COUNT(*) OVER () AS candidate_count
               FROM candidates
             )
             SELECT record_id, sort_order, data, candidate_count::text AS candidate_count
             FROM budgeted
             WHERE rn = 1 OR (rn <= $4::int AND cum_bytes <= $5::bigint)
             ORDER BY sort_order ASC, record_id ASC`,
            [cleanKey, cleanPeriodId, limit + 1, limit, maxPageBytes]
          )
      : hasCursor
        ? await targetPool.query<{
            record_id: string;
            sort_order: number;
            data: unknown;
            candidate_count: string;
          }>(
            `WITH candidates AS (
               SELECT record_id, sort_order, data, pg_column_size(data)::bigint AS row_bytes
               FROM app_collection_records
               WHERE collection_key = $1
                 AND (sort_order, record_id) > ($2::int, $3::text)
               ORDER BY sort_order ASC, record_id ASC
               LIMIT $4::int
             ),
             budgeted AS (
               SELECT
                 record_id,
                 sort_order,
                 data,
                 SUM(row_bytes) OVER (ORDER BY sort_order ASC, record_id ASC) AS cum_bytes,
                 ROW_NUMBER() OVER (ORDER BY sort_order ASC, record_id ASC) AS rn,
                 COUNT(*) OVER () AS candidate_count
               FROM candidates
             )
             SELECT record_id, sort_order, data, candidate_count::text AS candidate_count
             FROM budgeted
             WHERE rn = 1 OR (rn <= $5::int AND cum_bytes <= $6::bigint)
             ORDER BY sort_order ASC, record_id ASC`,
            [cleanKey, Math.floor(options!.afterSortOrder!), options!.afterRecordId!, limit + 1, limit, maxPageBytes]
          )
        : await targetPool.query<{
            record_id: string;
            sort_order: number;
            data: unknown;
            candidate_count: string;
          }>(
            `WITH candidates AS (
               SELECT record_id, sort_order, data, pg_column_size(data)::bigint AS row_bytes
               FROM app_collection_records
               WHERE collection_key = $1
               ORDER BY sort_order ASC, record_id ASC
               LIMIT $2::int
             ),
             budgeted AS (
               SELECT
                 record_id,
                 sort_order,
                 data,
                 SUM(row_bytes) OVER (ORDER BY sort_order ASC, record_id ASC) AS cum_bytes,
                 ROW_NUMBER() OVER (ORDER BY sort_order ASC, record_id ASC) AS rn,
                 COUNT(*) OVER () AS candidate_count
               FROM candidates
             )
             SELECT record_id, sort_order, data, candidate_count::text AS candidate_count
             FROM budgeted
             WHERE rn = 1 OR (rn <= $3::int AND cum_bytes <= $4::bigint)
             ORDER BY sort_order ASC, record_id ASC`,
            [cleanKey, limit + 1, limit, maxPageBytes]
          );

    const candidateCount = Number(recRows[0]?.candidate_count || 0);
    const hasMore = recRows.length > 0 && (recRows.length < candidateCount || candidateCount > limit);
    const lastRow = recRows[recRows.length - 1];
    return {
      branchId: branch.id,
      key: cleanKey,
      version,
      storageType: 'records',
      items: recRows.map((r) => r.data),
      hasMore,
      nextCursor:
        hasMore && lastRow
          ? {
              afterSortOrder: Number(lastRow.sort_order ?? 0),
              afterRecordId: String(lastRow.record_id),
            }
          : null,
    };
  }

  if (meta.is_chunked) {
    const rawLimit = Number(options?.limit || 2);
    const chunkLimit = Math.max(1, Math.min(4, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 2));
    const afterChunk =
      typeof options?.afterChunkIndex === 'number' && Number.isFinite(options.afterChunkIndex)
        ? Math.floor(options.afterChunkIndex)
        : -1;

    const { rows: chunkRows } = await targetPool.query<{ chunk_index: number; data: unknown[] }>(
      `SELECT chunk_index, data
       FROM app_collection_chunks
       WHERE collection_key = $1 AND chunk_index > $2::int
       ORDER BY chunk_index ASC
       LIMIT $3`,
      [cleanKey, afterChunk, chunkLimit + 1]
    );

    const hasMore = chunkRows.length > chunkLimit;
    const pageChunks = hasMore ? chunkRows.slice(0, chunkLimit) : chunkRows;
    const items: unknown[] = [];
    for (const ch of pageChunks) {
      if (Array.isArray(ch.data)) {
        for (let i = 0; i < ch.data.length; i++) {
          items.push(ch.data[i]);
        }
      }
    }
    const lastChunk = pageChunks[pageChunks.length - 1];
    return {
      branchId: branch.id,
      key: cleanKey,
      version,
      storageType: 'chunks',
      items,
      hasMore,
      nextCursor:
        hasMore && lastChunk
          ? { afterChunkIndex: Number(lastChunk.chunk_index) }
          : null,
    };
  }

  const { rows: inlineRows } = await targetPool.query<{ data: unknown }>(
    'SELECT data FROM app_collections WHERE collection_key = $1 LIMIT 1',
    [cleanKey]
  );
  return {
    branchId: branch.id,
    key: cleanKey,
    version,
    storageType: 'inline',
    value: inlineRows[0]?.data,
    hasMore: false,
    nextCursor: null,
  };
}

/**
 * Incremental Record-Level Delta Pull:
 * Compares client's known collection versions against PostgreSQL WITHOUT reading unchanged JSONB blobs,
 * and returns ONLY records changed/deleted since clientVer for record-backed collections.
 */
export async function loadCollectionDeltasFromPg(
  actor: AuthUserLike,
  clientVersions: Record<string, number>,
  branchId?: string,
  options?: { deferLargeFullKeys?: boolean }
): Promise<{
  branchId?: string;
  recordDeltas: Record<string, CollectionRecordDelta>;
  fullCollections: Record<string, unknown>;
  deferredFullKeys?: PgCollectionManifestItem[];
  versions: Record<string, number>;
}> {
  if (!pool) {
    return { recordDeltas: {}, fullCollections: {}, deferredFullKeys: [], versions: {} };
  }

  const { targetPool, branch } = await getBranchContext(branchId);
  const { rows } = await targetPool.query<{
    collection_key: string;
    item_count: number;
    is_chunked: boolean;
    version: string;
    is_record_store: boolean;
    full_reset_version: string;
    inline_bytes: string;
  }>(
    `SELECT
       collection_key,
       item_count,
       is_chunked,
       version::text AS version,
       (jsonb_typeof(data) = 'object' AND COALESCE(data->>'__recordStore', '') = 'true') AS is_record_store,
       CASE
         WHEN jsonb_typeof(data) = 'object' AND COALESCE(data->>'__recordStore', '') = 'true'
         THEN COALESCE((data->>'fullResetVersion')::bigint, 0)
         ELSE 0
       END::text AS full_reset_version,
       CASE
         WHEN is_chunked OR (jsonb_typeof(data) = 'object' AND COALESCE(data->>'__recordStore', '') = 'true')
         THEN 0
         ELSE pg_column_size(data)
       END::text AS inline_bytes
     FROM app_collections`
  );

  const versions: Record<string, number> = {};
  const recordDeltas: Record<string, CollectionRecordDelta> = {};
  const deltaCandidates: Array<{ key: string; sinceVersion: number; serverVersion: number }> = [];
  const inlineFullKeys: string[] = [];
  const deferredFullKeys: PgCollectionManifestItem[] = [];
  const deferLarge = Boolean(options?.deferLargeFullKeys);

  for (const row of rows) {
    const key = String(row.collection_key);
    const serverVer = Number(row.version || 1);
    versions[key] = serverVer;

    const rawClientVer = clientVersions?.[key];
    const clientVer =
      typeof rawClientVer === 'number' && Number.isFinite(rawClientVer) && rawClientVer > 0
        ? Math.floor(rawClientVer)
        : 0;

    // Only skip when versions match EXACTLY; if clientVer > serverVer (e.g. after restore or stale cache), reload full collection
    if (clientVer === serverVer) continue;

    const isRecordStore = Boolean(row.is_record_store);
    const isChunked = Boolean(row.is_chunked);
    const fullResetVer = Number(row.full_reset_version || 0);
    const itemCount = Number(row.item_count || 0);
    const inlineBytes = Number(row.inline_bytes || 0);

    if (
      isRecordStore &&
      clientVer > 0 &&
      clientVer < serverVer &&
      clientVer >= fullResetVer &&
      serverVer - clientVer <= 300
    ) {
      deltaCandidates.push({ key, sinceVersion: clientVer, serverVersion: serverVer });
    } else if (deferLarge && (isRecordStore || isChunked || inlineBytes > 1_000_000)) {
      deferredFullKeys.push({
        key,
        version: serverVer,
        itemCount,
        isChunked,
        isRecordStore,
        inlineBytes,
      });
    } else {
      inlineFullKeys.push(key);
    }
  }

  // Query incremental record upserts & tombstones for eligible record-backed collections
  if (deltaCandidates.length > 0) {
    await Promise.all(
      deltaCandidates.map(async ({ key, sinceVersion, serverVersion }) => {
        const [upsertsRes, deletesRes] = await Promise.all([
          targetPool.query<{ record_id: string; sort_order: number; data: Record<string, unknown> }>(
            `SELECT record_id, sort_order, data
             FROM app_collection_records
             WHERE collection_key = $1 AND record_version > $2::bigint
             ORDER BY sort_order ASC, record_id ASC`,
            [key, sinceVersion]
          ),
          targetPool.query<{ record_id: string }>(
            `SELECT record_id
             FROM app_collection_tombstones
             WHERE collection_key = $1 AND deleted_version > $2::bigint`,
            [key, sinceVersion]
          ),
        ]);

        recordDeltas[key] = {
          upserts: upsertsRes.rows.map((r) => ({
            id: String(r.record_id),
            sortOrder: Number(r.sort_order ?? 0),
            data: r.data,
          })),
          deletes: deletesRes.rows.map((r) => String(r.record_id)),
          version: serverVersion,
        };
      })
    );
  }

  let fullCollections: Record<string, unknown> = {};
  if (inlineFullKeys.length > 0) {
    const loaded = await loadCollectionsFromPg(actor, inlineFullKeys, branchId);
    fullCollections = loaded.collections;
  }

  return {
    branchId: branch.id,
    recordDeltas,
    fullCollections,
    ...(deferLarge ? { deferredFullKeys } : {}),
    versions,
  };
}

export async function loadCollectionsFromPg(
  actor: AuthUserLike,
  keys?: string[],
  branchId?: string,
  options?: { periodId?: string }
): Promise<{
  branchId?: string;
  collections: Record<string, unknown>;
  versions: Record<string, number>;
  isEmpty: boolean;
  partialPeriodId?: string;
}> {
  if (!pool) {
    return { collections: {}, versions: {}, isEmpty: true };
  }

  const { targetPool, branch } = await getBranchContext(branchId);
  const filterKeys = Array.isArray(keys) && keys.length > 0 ? keys : null;
  const targetPeriodId = options?.periodId ? String(options.periodId).trim() : '';

  const { rows } = filterKeys
    ? await targetPool.query(
        'SELECT collection_key, data, is_chunked, version::text AS version FROM app_collections WHERE collection_key = ANY($1)',
        [filterKeys]
      )
    : await targetPool.query(
        'SELECT collection_key, data, is_chunked, version::text AS version FROM app_collections'
      );

  const collections: Record<string, unknown> = {};
  const versions: Record<string, number> = {};
  const recordStoreKeys: string[] = [];
  const chunkedKeys: string[] = [];

  for (const row of rows) {
    const key = String(row.collection_key);
    versions[key] = Number(row.version || 1);
    if (isRecordStoreMarker(row.data)) {
      recordStoreKeys.push(key);
      collections[key] = [];
    } else if (row.is_chunked) {
      chunkedKeys.push(key);
      collections[key] = [];
    } else {
      collections[key] = row.data;
    }
  }

  // Batch-load record-backed collections (optionally scoped to Active Period first for instant cold boot)
  if (recordStoreKeys.length > 0) {
    const { rows: recRows } = targetPeriodId
      ? await targetPool.query<{ collection_key: string; data: unknown }>(
          `SELECT collection_key, data
           FROM app_collection_records
           WHERE collection_key = ANY($1::text[])
             AND (
               collection_key = 'periods'
               OR data->>'periodId' IS NULL
               OR data->>'periodId' = ''
               OR data->>'periodId' = $2
             )
           ORDER BY collection_key ASC, sort_order ASC, record_id ASC`,
          [recordStoreKeys, targetPeriodId]
        )
      : await targetPool.query<{ collection_key: string; data: unknown }>(
          `SELECT collection_key, data
           FROM app_collection_records
           WHERE collection_key = ANY($1::text[])
           ORDER BY collection_key ASC, sort_order ASC, record_id ASC`,
          [recordStoreKeys]
        );
    for (const r of recRows) {
      const target = collections[r.collection_key] as unknown[];
      if (target) target.push(r.data);
    }
  }

  // Batch-load any legacy chunked collections in ONE query
  if (chunkedKeys.length > 0) {
    const { rows: chunkRows } = await targetPool.query<{ collection_key: string; data: unknown[] }>(
      `SELECT collection_key, data
       FROM app_collection_chunks
       WHERE collection_key = ANY($1::text[])
       ORDER BY collection_key ASC, chunk_index ASC`,
      [chunkedKeys]
    );
    for (const ch of chunkRows) {
      const target = collections[ch.collection_key] as unknown[];
      if (target && Array.isArray(ch.data)) {
        for (let i = 0; i < ch.data.length; i++) {
          target.push(ch.data[i]);
        }
      }
    }
  }

  // Always inject live sanitized users and roles lists from CENTRAL primary database
  if (!filterKeys || filterKeys.includes('users')) {
    const { rows: userRows } = await pool.query(
      `SELECT * FROM app_users ORDER BY CASE WHEN username = 'admin' THEN 0 ELSE 1 END, created_at ASC`
    );
    const adminView = isAdminUser(actor);
    collections.users = userRows.map((u) => ({
      ...mapUserRow(u, adminView),
      password: '',
    }));
  }

  if (!filterKeys || filterKeys.includes('roles')) {
    collections.roles = await getRolesAdminFromPg();
  }

  // Check if app_collections overall is empty in target branch DB
  let isEmpty = rows.length === 0;
  if (filterKeys) {
    const { rows: totalRows } = await targetPool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM app_collections'
    );
    isEmpty = Number(totalRows[0]?.cnt || 0) === 0;
  }

  return {
    branchId: branch.id,
    collections,
    versions,
    isEmpty,
    ...(targetPeriodId ? { partialPeriodId: targetPeriodId } : {}),
  };
}

export async function loadBranchCopySourceFromPg(
  actor: AuthUserLike,
  sourceBranchId: string
): Promise<{
  branch: BranchDefinition;
  collections: Record<string, unknown>;
  isEmpty: boolean;
}> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  const { branch } = await getBranchContext(sourceBranchId);
  if (!canAccessBranch(actor, branch.id)) {
    throw new Error('شما مجوز دسترسی به داده‌های این شعبه را ندارید.');
  }
  const { collections, isEmpty } = await loadCollectionsFromPg(actor, undefined, branch.id);
  // Strip auth collections from copy payload
  delete collections.users;
  delete collections.roles;
  return { branch, collections, isEmpty };
}

export async function exportFullDatabaseFromPg(
  actor: AuthUserLike,
  ipAddress?: string,
  branchId?: string
): Promise<{
  exportedAt: string;
  branchId: string;
  branchName: string;
  database: Record<string, unknown>;
}> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  if (!isAdminUser(actor)) {
    throw new Error('فقط مدیر ارشد مجاز به دریافت فایل کامل پشتیبان پایگاه داده است.');
  }

  const { targetPool, branch } = await getBranchContext(branchId);
  const { collections } = await loadCollectionsFromPg(actor, undefined, branch.id);
  const { rows: userRows } = await pool.query(
    `SELECT * FROM app_users ORDER BY CASE WHEN username = 'admin' THEN 0 ELSE 1 END, created_at ASC`
  );
  const fullUsers = userRows.map((row) => ({
    ...mapUserRow(row, true),
    password: String(row.password_hash || ''),
  }));
  const roles = await getRolesAdminFromPg();

  const database: Record<string, unknown> = {
    ...collections,
    roles,
    users: fullUsers,
  };

  await logAuditAction(
    targetPool,
    actor.id || null,
    actor.username || 'admin',
    'BACKUP_EXPORT',
    '*',
    Object.keys(database).length,
    { mode: 'postgres_json_backup', branchId: branch.id, dbName: branch.dbName },
    ipAddress
  );

  return {
    exportedAt: new Date().toISOString(),
    branchId: branch.id,
    branchName: branch.name,
    database,
  };
}

/**
 * Constant-memory streaming exporter for branch ERP collections (`app_collections` + `app_collection_records` + `app_collection_chunks`).
 * Streams each collection key one at a time directly as raw JSON text via PostgreSQL server-side cursors (250 rows/FETCH),
 * preventing V8 heap OOM crashes when backing up large branches (e.g. tens of thousands of salesTransactions or image-heavy orders).
 */
export async function streamExportBranchCollectionsFromPg(options: {
  actor: AuthUserLike;
  ipAddress?: string;
  branchId?: string;
  writeJsonText: (chunk: string) => Promise<void>;
  onProgress?: (progress: { index: number; total: number; collectionKey: string; rowsWritten?: number }) => void;
}): Promise<{
  branchId: string;
  branchName: string;
  collectionsCount: number;
  itemsCount: number;
  productsCount: number;
  personnelCount: number;
}> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  if (!isAdminUser(options.actor)) {
    throw new Error('فقط مدیر ارشد مجاز به دریافت فایل کامل پشتیبان پایگاه داده است.');
  }

  const { targetPool, branch } = await getBranchContext(options.branchId);
  const { rows: metaRows } = await targetPool.query<{
    collection_key: string;
    is_chunked: boolean;
    is_record_store: boolean;
  }>(
    `SELECT
       collection_key,
       COALESCE(is_chunked, false) AS is_chunked,
       (jsonb_typeof(data) = 'object' AND COALESCE(data->>'__recordStore', '') = 'true') AS is_record_store
     FROM app_collections
     ORDER BY collection_key ASC`
  );

  const filteredMeta = metaRows.filter(
    (r) => r.collection_key !== 'users' && r.collection_key !== 'roles'
  );
  const totalSteps = filteredMeta.length + 2; // + roles + users
  let writtenKeys = 0;
  let itemsCount = 0;
  let productsCount = 0;
  let personnelCount = 0;

  const trackSpecialCount = (key: string, count: number) => {
    if (key === 'items') itemsCount = count;
    else if (key === 'products') productsCount = count;
    else if (key === 'personnel') personnelCount = count;
  };

  for (let idx = 0; idx < filteredMeta.length; idx++) {
    const meta = filteredMeta[idx];
    const key = String(meta.collection_key);
    options.onProgress?.({ index: idx + 1, total: totalSteps, collectionKey: key });

    const keyPrefix = writtenKeys === 0 ? '' : ',';
    if (meta.is_record_store) {
      await options.writeJsonText(`${keyPrefix}${JSON.stringify(key)}:[`);
      const client = await targetPool.connect();
      let txStarted = false;
      let cursorOpened = false;
      let rowsWritten = 0;
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        txStarted = true;
        await client.query('SET LOCAL statement_timeout = 0');
        await client.query(
          `DECLARE gatan_col_cur NO SCROLL CURSOR FOR
           SELECT data::text AS raw_json
           FROM app_collection_records
           WHERE collection_key = $1
           ORDER BY sort_order ASC, record_id ASC`,
          [key]
        );
        cursorOpened = true;

        while (true) {
          const fetchRes = await client.query<{ raw_json: string }>('FETCH 250 FROM gatan_col_cur');
          const batch = fetchRes.rows;
          if (!batch || batch.length === 0) break;
          const parts: string[] = new Array(batch.length);
          for (let i = 0; i < batch.length; i++) {
            const sep = rowsWritten === 0 ? '' : ',';
            parts[i] = `${sep}${batch[i].raw_json ?? 'null'}`;
            rowsWritten++;
          }
          await options.writeJsonText(parts.join(''));
          if (rowsWritten % 2500 === 0) {
            options.onProgress?.({ index: idx + 1, total: totalSteps, collectionKey: key, rowsWritten });
          }
        }

        await client.query('CLOSE gatan_col_cur');
        cursorOpened = false;
        await client.query('COMMIT');
        txStarted = false;
      } catch (err) {
        if (cursorOpened) await client.query('CLOSE gatan_col_cur').catch(() => {});
        if (txStarted) await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      await options.writeJsonText(']');
      trackSpecialCount(key, rowsWritten);
      writtenKeys++;
    } else if (meta.is_chunked) {
      await options.writeJsonText(`${keyPrefix}${JSON.stringify(key)}:[`);
      const client = await targetPool.connect();
      let txStarted = false;
      let cursorOpened = false;
      let rowsWritten = 0;
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        txStarted = true;
        await client.query('SET LOCAL statement_timeout = 0');
        await client.query(
          `DECLARE gatan_chk_cur NO SCROLL CURSOR FOR
           SELECT data
           FROM app_collection_chunks
           WHERE collection_key = $1
           ORDER BY chunk_index ASC`,
          [key]
        );
        cursorOpened = true;

        while (true) {
          const fetchRes = await client.query<{ data: unknown[] }>('FETCH 4 FROM gatan_chk_cur');
          const chunks = fetchRes.rows;
          if (!chunks || chunks.length === 0) break;
          for (const ch of chunks) {
            if (!Array.isArray(ch.data) || ch.data.length === 0) continue;
            const parts: string[] = new Array(ch.data.length);
            for (let i = 0; i < ch.data.length; i++) {
              const sep = rowsWritten === 0 ? '' : ',';
              parts[i] = `${sep}${JSON.stringify(ch.data[i])}`;
              rowsWritten++;
            }
            await options.writeJsonText(parts.join(''));
          }
        }

        await client.query('CLOSE gatan_chk_cur');
        cursorOpened = false;
        await client.query('COMMIT');
        txStarted = false;
      } catch (err) {
        if (cursorOpened) await client.query('CLOSE gatan_chk_cur').catch(() => {});
        if (txStarted) await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      await options.writeJsonText(']');
      trackSpecialCount(key, rowsWritten);
      writtenKeys++;
    } else {
      const { rows: valRows } = await targetPool.query<{ raw_json: string | null; arr_len: number | null }>(
        `SELECT
           data::text AS raw_json,
           CASE WHEN jsonb_typeof(data) = 'array' THEN jsonb_array_length(data) ELSE NULL END AS arr_len
         FROM app_collections
         WHERE collection_key = $1`,
        [key]
      );
      const rawJson = valRows[0]?.raw_json ?? 'null';
      await options.writeJsonText(`${keyPrefix}${JSON.stringify(key)}:${rawJson}`);
      if (typeof valRows[0]?.arr_len === 'number') {
        trackSpecialCount(key, valRows[0].arr_len);
      }
      writtenKeys++;
    }
  }

  // Emit authoritative roles & users from central primary pool
  options.onProgress?.({ index: filteredMeta.length + 1, total: totalSteps, collectionKey: 'roles' });
  const roles = await getRolesAdminFromPg();
  await options.writeJsonText(`${writtenKeys === 0 ? '' : ','}"roles":${JSON.stringify(roles)}`);
  writtenKeys++;

  options.onProgress?.({ index: filteredMeta.length + 2, total: totalSteps, collectionKey: 'users' });
  const { rows: userRows } = await pool.query(
    `SELECT * FROM app_users ORDER BY CASE WHEN username = 'admin' THEN 0 ELSE 1 END, created_at ASC`
  );
  const fullUsers = userRows.map((row) => ({
    ...mapUserRow(row, true),
    password: String(row.password_hash || ''),
  }));
  await options.writeJsonText(`${writtenKeys === 0 ? '' : ','}"users":${JSON.stringify(fullUsers)}`);
  writtenKeys++;

  await logAuditAction(
    targetPool,
    options.actor.id || null,
    options.actor.username || 'admin',
    'BACKUP_EXPORT',
    '*',
    writtenKeys,
    { mode: 'postgres_streaming_backup', branchId: branch.id, dbName: branch.dbName },
    options.ipAddress
  );

  return {
    branchId: branch.id,
    branchName: branch.name,
    collectionsCount: writtenKeys,
    itemsCount,
    productsCount,
    personnelCount,
  };
}

export async function syncCollectionsDeltaToPg(
  actor: AuthUserLike,
  changes: Record<string, unknown>,
  baseVersions: Record<string, number>,
  ipAddress?: string,
  recordPatches?: Record<string, RecordPatchInput>,
  branchId?: string,
  options?: { txClient?: PoolClient }
): Promise<{
  ok: boolean;
  versions: Record<string, number>;
  conflicts: string[];
  mergedKeys?: string[];
  conflictedCollections: Record<string, unknown>;
  error?: string;
  forbiddenKeys?: string[];
}> {
  const externalTxClient = options?.txClient;
  if (!pool && !externalTxClient) {
    return {
      ok: false,
      versions: {},
      conflicts: [],
      conflictedCollections: {},
      error: 'پایگاه داده PostgreSQL متصل نیست.',
    };
  }

  const { targetPool, branch } = await getBranchContext(branchId);
  const safeChanges = changes && typeof changes === 'object' ? changes : {};
  const safePatches = recordPatches && typeof recordPatches === 'object' ? recordPatches : {};

  const candidateKeySet = new Set<string>();
  for (const k of Object.keys(safeChanges)) {
    if (!CLIENT_ONLY_DB_KEYS.has(k) && k !== 'users' && k !== 'roles') {
      candidateKeySet.add(k);
    }
  }
  for (const k of Object.keys(safePatches)) {
    if (!CLIENT_ONLY_DB_KEYS.has(k) && k !== 'users' && k !== 'roles') {
      candidateKeySet.add(k);
    }
  }

  // Sort candidate keys deterministically so FOR UPDATE locks never deadlock across concurrent syncs
  const candidateKeys = Array.from(candidateKeySet).sort();

  if (candidateKeys.length === 0) {
    const versions = externalTxClient
      ? {}
      : await getCollectionVersionsFromPg(branch.id);
    return { ok: true, versions, conflicts: [], mergedKeys: [], conflictedCollections: {} };
  }

  // RBAC check across both full changes and record-level patches
  const forbiddenKeys = candidateKeys.filter((k) => !canWriteCollection(actor, k));
  if (forbiddenKeys.length > 0) {
    return {
      ok: false,
      versions: {},
      conflicts: [],
      conflictedCollections: {},
      forbiddenKeys,
      error: `عدم دسترسی برای ویرایش بخش‌های: ${forbiddenKeys.join(', ')}`,
    };
  }

  // Extra state-transition guard: only accounting/admin actors can mark CMMS purchases as accounting_approved or settled
  if (
    candidateKeySet.has('maintenancePurchaseRequests') &&
    !canApproveMaintenanceAccounting(actor)
  ) {
    const incomingFull = safeChanges.maintenancePurchaseRequests;
    const incomingPatch = safePatches.maintenancePurchaseRequests;
    let existingById = new Map<string, any>();
    if (Array.isArray(incomingFull) || Array.isArray(incomingPatch?.upserts)) {
      const { rows: curRows } = await targetPool.query<{ data: any; is_chunked: boolean }>(
        `SELECT data, is_chunked FROM app_collections WHERE collection_key = 'maintenancePurchaseRequests' LIMIT 1`
      );
      let curList: any[] = [];
      if (curRows.length > 0) {
        const meta = curRows[0];
        if (isRecordStoreMarker(meta.data)) {
          const { rows: recRows } = await targetPool.query<{ data: any }>(
            `SELECT data FROM app_collection_records WHERE collection_key = 'maintenancePurchaseRequests'`
          );
          curList = recRows.map((r) => r.data);
        } else if (meta.is_chunked) {
          const { rows: chRows } = await targetPool.query<{ data: any[] }>(
            `SELECT data FROM app_collection_chunks WHERE collection_key = 'maintenancePurchaseRequests' ORDER BY chunk_index ASC`
          );
          for (const ch of chRows) {
            if (Array.isArray(ch.data)) curList.push(...ch.data);
          }
        } else if (Array.isArray(meta.data)) {
          curList = meta.data;
        }
      }
      existingById = new Map(curList.map((r: any) => [String(r?.id ?? ''), r]));
    }
    const isUnauthorizedTransition = (row: any): boolean => {
      if (!row || (row.status !== 'accounting_approved' && row.status !== 'settled')) return false;
      const prev = existingById.get(String(row.id ?? ''));
      // Allow keeping an already-approved/settled record unchanged (e.g. non-financial client round-trip)
      return !prev || prev.status !== row.status;
    };
    const blockedFull = Array.isArray(incomingFull) && incomingFull.some(isUnauthorizedTransition);
    const blockedPatch =
      Array.isArray(incomingPatch?.upserts) && incomingPatch.upserts.some(isUnauthorizedTransition);
    if (blockedFull || blockedPatch) {
      return {
        ok: false,
        versions: {},
        conflicts: [],
        conflictedCollections: {},
        forbiddenKeys: ['maintenancePurchaseRequests'],
        error: 'تأیید مالی و تسویه درخواست‌های خرید نت فقط توسط واحد حسابداری یا مدیر سیستم مجاز است.',
      };
    }
  }

  const isTransientPgError = (err: any): boolean => {
    const code = String(err?.code || '');
    const msg = String(err?.message || '').toLowerCase();
    return (
      code === '40P01' || // deadlock_detected
      code === '40001' || // serialization_failure
      code === '57P01' || // admin_shutdown
      code === '57P03' || // cannot_connect_now
      code === '08006' || // connection_failure
      code === '08003' || // connection_does_not_exist
      msg.includes('connection terminated') ||
      msg.includes('econnreset') ||
      msg.includes('etimedout') ||
      msg.includes('deadlock')
    );
  };

  let lastTxErr: any = null;
  const maxAttempts = externalTxClient ? 1 : 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const client = externalTxClient || (await targetPool.connect());
    try {
      if (!externalTxClient) {
        await client.query('BEGIN');
      }

      const { rows: existingRows } = await client.query<{
        collection_key: string;
        version: string;
      }>(
        'SELECT collection_key, version::text AS version FROM app_collections WHERE collection_key = ANY($1) ORDER BY collection_key ASC FOR UPDATE',
        [candidateKeys]
      );

    const serverVersions = new Map<string, number>();
    for (const r of existingRows) {
      serverVersions.set(r.collection_key, Number(r.version || 1));
    }

    const updatedVersions: Record<string, number> = {};
    const conflicts: string[] = [];
    const mergedKeys: string[] = [];

    for (const key of candidateKeys) {
      const serverVer = serverVersions.get(key) || 0;
      const clientBaseVer = baseVersions?.[key];
      const hasRecordPatch = Boolean(Object.prototype.hasOwnProperty.call(safePatches, key) && safePatches[key]);
      const isBehindServer =
        typeof clientBaseVer === 'number' &&
        clientBaseVer > 0 &&
        serverVer > clientBaseVer;

      // Record-level auto-merge: if client sent record patches (even while offline or concurrent),
      // safely merge them on top of latest server records so NO user's offline records are ever lost!
      if (hasRecordPatch) {
        const patchResult = await applyRecordPatchInTx(
          client,
          key,
          safePatches[key],
          actor.username || 'unknown',
          branch.id
        );
        updatedVersions[key] = patchResult.version;
        if (isBehindServer) {
          mergedKeys.push(key);
        }

        await logAuditAction(
          client,
          actor.id || null,
          actor.username || 'unknown',
          isBehindServer ? 'SYNC_MERGE' : 'SYNC_PATCH',
          key,
          patchResult.itemCount,
          {
            newVersion: patchResult.version,
            upserts: patchResult.upsertsCount,
            deletes: patchResult.deletesCount,
            mergedFromBaseVersion: isBehindServer ? clientBaseVer : undefined,
          },
          ipAddress
        );
      } else if (isBehindServer) {
        // Non-record-patch full collection blob collision -> return 409 for safe reconciliation
        conflicts.push(key);
        updatedVersions[key] = serverVer;
        continue;
      } else {
        const rawVal = safeChanges[key];
        const val = key === 'digitalMenu' ? sanitizeDigitalMenuConfig(rawVal) : rawVal;
        const newVer = await saveCollectionInTx(
          client,
          key,
          val,
          actor.username || 'unknown',
          branch.id
        );
        updatedVersions[key] = newVer;

        const count = Array.isArray(val) ? val.length : 1;
        await logAuditAction(
          client,
          actor.id || null,
          actor.username || 'unknown',
          'SYNC',
          key,
          count,
          { newVersion: newVer },
          ipAddress
        );
      }
    }

    await client.query(
      `INSERT INTO app_metadata (meta_key, meta_value, updated_at)
       VALUES ('seed_state', $1::jsonb, NOW())
       ON CONFLICT (meta_key) DO UPDATE
       SET meta_value = EXCLUDED.meta_value, updated_at = NOW()`,
      [JSON.stringify({ initializedByUser: true, updatedAt: new Date().toISOString() })]
    );

    if (!externalTxClient) {
      await client.query('COMMIT');
    }

    cachedLightStatuses.delete(branch.id);
    if (candidateKeys.some((k) => PUBLIC_MENU_RELEVANT_KEYS.has(k))) {
      invalidatePublicDigitalMenuCache(branch.id);
    }

    // Fetch latest data for any conflicted keys so the client can auto-reconcile
    let conflictedCollections: Record<string, unknown> = {};
    if (conflicts.length > 0 && !externalTxClient) {
      const loaded = await loadCollectionsFromPg(actor, conflicts, branch.id);
      conflictedCollections = loaded.collections;
    }

    const allVersions = externalTxClient
      ? {}
      : await getCollectionVersionsFromPg(branch.id);
      return {
        ok: conflicts.length === 0,
        versions: { ...allVersions, ...updatedVersions },
        conflicts,
        mergedKeys,
        conflictedCollections,
      };
    } catch (err: any) {
      if (!externalTxClient) {
        await client.query('ROLLBACK').catch(() => {});
      }
      lastTxErr = err;
      if (!externalTxClient && attempt < 2 && isTransientPgError(err)) {
        const delayMs = 80 * (attempt + 1) + Math.floor(Math.random() * 80);
        console.warn(`[PostgreSQL] Transient sync error (${err?.code || err?.message}), retrying attempt ${attempt + 2}...`);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    } finally {
      if (!externalTxClient) {
        client.release();
      }
    }
  }
  throw lastTxErr || new Error('خطا در همگام‌سازی پایگاه داده');
}

async function upsertImportedUsersInTx(
  client: PoolClient,
  rawUsers: unknown
): Promise<void> {
  if (!Array.isArray(rawUsers) || rawUsers.length === 0) return;

  for (const rawUser of rawUsers as any[]) {
    if (!rawUser || !rawUser.username) continue;
    const uname = String(rawUser.username).trim();
    if (!uname) continue;

    const perms = normalizePermissions(
      Array.isArray(rawUser.permissions) ? rawUser.permissions : ['*']
    );
    const roleStr = String(rawUser.role || 'کاربر انبار');
    const allowedBranches = normalizeAllowedBranches(rawUser.allowedBranches, roleStr, perms);

    const existingByUsername = await client.query<{ id: string; password_hash: string }>(
      'SELECT id, password_hash FROM app_users WHERE username = $1 LIMIT 1',
      [uname]
    );

    let pwHash = existingByUsername.rows[0]?.password_hash || '';
    const incomingPw = String(rawUser.password || '').trim();
    if (incomingPw !== '') {
      pwHash = isBcryptHash(incomingPw)
        ? incomingPw
        : await bcrypt.hash(incomingPw, 10);
    } else if (!pwHash) {
      pwHash = await bcrypt.hash('123', 10);
    }

    if (existingByUsername.rows[0]) {
      await client.query(
        `UPDATE app_users
         SET full_name = $1,
             role = $2,
             permissions = $3::jsonb,
             allowed_branches = $4::jsonb,
             password_hash = $5,
             is_2fa = $6,
             secret_code = $7,
             is_active = $8,
             updated_at = NOW()
         WHERE username = $9`,
        [
          String(rawUser.fullName || rawUser.name || uname),
          roleStr,
          safePgJsonStringify(perms),
          safePgJsonStringify(allowedBranches),
          pwHash,
          Boolean(rawUser.is2FA),
          String(rawUser.secretCode || '123456'),
          rawUser.isActive !== false,
          uname,
        ]
      );
      continue;
    }

    let candidateId = String(rawUser.id || `usr-${uname}`).trim() || `usr-${uname}`;
    const existingById = await client.query<{ id: string }>(
      'SELECT id FROM app_users WHERE id = $1 LIMIT 1',
      [candidateId]
    );
    if (existingById.rows[0]) {
      candidateId = `usr-${uname}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    }

    await client.query(
      `INSERT INTO app_users (id, username, full_name, role, permissions, allowed_branches, password_hash, is_2fa, secret_code, is_active)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10)`,
      [
        candidateId,
        uname,
        String(rawUser.fullName || rawUser.name || uname),
        roleStr,
        safePgJsonStringify(perms),
        safePgJsonStringify(allowedBranches),
        pwHash,
        Boolean(rawUser.is2FA),
        String(rawUser.secretCode || '123456'),
        rawUser.isActive !== false,
      ]
    );
  }
}

async function upsertImportedRolesInTx(
  client: PoolClient,
  rawRoles: unknown
): Promise<void> {
  if (!Array.isArray(rawRoles) || rawRoles.length === 0) return;

  for (const rawRole of rawRoles as any[]) {
    if (!rawRole || !rawRole.name) continue;
    const rName = String(rawRole.name).trim();
    if (!rName) continue;

    const isSys = Boolean(rawRole.isSystem) || rName === 'مدیر ارشد';
    const perms = isSys || isFullAccessRole({ name: rName, permissions: rawRole.permissions })
      ? ['*']
      : normalizePermissions(Array.isArray(rawRole.permissions) ? rawRole.permissions : []);
    const desc = String(rawRole.description || '').trim();

    const existingByName = await client.query<{ id: string }>(
      'SELECT id FROM app_roles WHERE name = $1 LIMIT 1',
      [rName]
    );
    if (existingByName.rows[0]) {
      await client.query(
        `UPDATE app_roles
         SET description = $1,
             permissions = $2::jsonb,
             is_system = $3,
             updated_at = NOW()
         WHERE name = $4`,
        [desc, safePgJsonStringify(perms), isSys, rName]
      );
      continue;
    }

    let candidateId = String(rawRole.id || `role-${Date.now()}`).trim() || `role-${Date.now()}`;
    const existingById = await client.query<{ id: string }>(
      'SELECT id FROM app_roles WHERE id = $1 LIMIT 1',
      [candidateId]
    );
    if (existingById.rows[0]) {
      candidateId = `role-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    }

    await client.query(
      `INSERT INTO app_roles (id, name, description, permissions, is_system)
       VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [candidateId, rName, desc, safePgJsonStringify(perms), isSys]
    );
  }
}

async function upsertUsersAndRolesCentrally(users: unknown, roles: unknown): Promise<void> {
  if (!pool) return;
  const hasUsers = Array.isArray(users) && users.length > 0;
  const hasRoles = Array.isArray(roles) && roles.length > 0;
  if (!hasUsers && !hasRoles) return;

  const centralClient = await pool.connect();
  try {
    await centralClient.query('BEGIN');
    await upsertImportedRolesInTx(centralClient, roles);
    await upsertImportedUsersInTx(centralClient, users);
    await centralClient.query('COMMIT');
  } catch (err) {
    await centralClient.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    centralClient.release();
  }
}

export async function importFullDatabaseToPg(
  actor: AuthUserLike,
  fullDb: Record<string, unknown>,
  source: string,
  ipAddress?: string,
  branchId?: string
): Promise<{ versions: Record<string, number>; importedCollections: number }> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  if (!isAdminUser(actor)) {
    throw new Error('فقط مدیر ارشد مجاز به انتقال یا بازیابی کامل پایگاه داده است.');
  }

  const { targetPool, branch } = await getBranchContext(branchId);
  const isCentralSameAsBranch = targetPool === pool;

  if (!isCentralSameAsBranch) {
    await upsertUsersAndRolesCentrally(fullDb.users, fullDb.roles);
  }

  const client = await targetPool.connect();
  try {
    await client.query('BEGIN');

    if (isCentralSameAsBranch) {
      await upsertImportedRolesInTx(client, fullDb.roles);
      await upsertImportedUsersInTx(client, fullDb.users);
    }

    const keys = Object.keys(fullDb).filter(
      (k) => !CLIENT_ONLY_DB_KEYS.has(k) && k !== 'users' && k !== 'roles' && fullDb[k] !== undefined
    );

    const versions: Record<string, number> = {};
    for (const key of keys) {
      versions[key] = await saveCollectionInTx(
        client,
        key,
        fullDb[key],
        actor.username || 'admin',
        branch.id
      );
    }

    await client.query(
      `INSERT INTO app_metadata (meta_key, meta_value, updated_at)
       VALUES ('seed_state', $1::jsonb, NOW())
       ON CONFLICT (meta_key) DO UPDATE
       SET meta_value = EXCLUDED.meta_value, updated_at = NOW()`,
      [
        safePgJsonStringify({
          initializedByUser: true,
          source,
          updatedAt: new Date().toISOString(),
        }),
      ]
    );

    await logAuditAction(
      client,
      actor.id || null,
      actor.username || 'admin',
      'IMPORT',
      '*',
      keys.length,
      { source, branchId: branch.id },
      ipAddress
    );

    await client.query('COMMIT');
    invalidatePublicDigitalMenuCache(branch.id);
    return { versions, importedCollections: keys.length };
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Memory-safe streaming restore for ERP collections: reads and imports ONE collection temp file
 * at a time inside a single PostgreSQL transaction so peak RAM stays tiny even on huge backups.
 */
export async function importStreamedCollectionsToPg(
  actor: AuthUserLike,
  collectionFiles: Array<{ key: string; filePath: string }>,
  source: string,
  ipAddress?: string,
  branchId?: string,
  onProgress?: (info: { index: number; total: number; key: string }) => void
): Promise<{ versions: Record<string, number>; importedCollections: number }> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  if (!isAdminUser(actor)) {
    throw new Error('فقط مدیر ارشد مجاز به انتقال یا بازیابی کامل پایگاه داده است.');
  }

  const { targetPool, branch } = await getBranchContext(branchId);
  const isCentralSameAsBranch = targetPool === pool;

  const readJsonFile = async (filePath: string): Promise<unknown> => {
    const raw = await fs.promises.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  };

  const rolesFile = collectionFiles.find((f) => f.key === 'roles');
  const usersFile = collectionFiles.find((f) => f.key === 'users');

  if (!isCentralSameAsBranch && (rolesFile || usersFile)) {
    const rolesVal = rolesFile ? await readJsonFile(rolesFile.filePath) : undefined;
    const usersVal = usersFile ? await readJsonFile(usersFile.filePath) : undefined;
    await upsertUsersAndRolesCentrally(usersVal, rolesVal);
  }

  const dataFiles = collectionFiles.filter(
    (f) => !CLIENT_ONLY_DB_KEYS.has(f.key) && f.key !== 'users' && f.key !== 'roles'
  );

  const client = await targetPool.connect();
  try {
    await client.query('BEGIN');

    if (isCentralSameAsBranch) {
      if (rolesFile) {
        const rolesVal = await readJsonFile(rolesFile.filePath);
        await upsertImportedRolesInTx(client, rolesVal);
      }
      if (usersFile) {
        const usersVal = await readJsonFile(usersFile.filePath);
        await upsertImportedUsersInTx(client, usersVal);
      }
    }

    const versions: Record<string, number> = {};
    for (let idx = 0; idx < dataFiles.length; idx++) {
      const { key, filePath } = dataFiles[idx];
      onProgress?.({ index: idx + 1, total: dataFiles.length, key });
      const parsedVal = await readJsonFile(filePath);
      if (parsedVal === undefined) continue;
      versions[key] = await saveCollectionInTx(
        client,
        key,
        parsedVal,
        actor.username || 'admin',
        branch.id
      );
      // Remove processed temp file early to keep disk footprint low
      await fs.promises.unlink(filePath).catch(() => {});
    }

    await client.query(
      `INSERT INTO app_metadata (meta_key, meta_value, updated_at)
       VALUES ('seed_state', $1::jsonb, NOW())
       ON CONFLICT (meta_key) DO UPDATE
       SET meta_value = EXCLUDED.meta_value, updated_at = NOW()`,
      [
        safePgJsonStringify({
          initializedByUser: true,
          source,
          updatedAt: new Date().toISOString(),
        }),
      ]
    );

    await logAuditAction(
      client,
      actor.id || null,
      actor.username || 'admin',
      'IMPORT',
      '*',
      dataFiles.length,
      { source, branchId: branch.id, streaming: true },
      ipAddress
    );

    await client.query('COMMIT');
    invalidatePublicDigitalMenuCache(branch.id);
    return { versions, importedCollections: dataFiles.length };
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface StagedCollectionChunkInput {
  collectionKey: string;
  chunkIndex: number;
  totalChunks: number;
  data: unknown;
}

export async function stageImportChunksInPg(
  actor: AuthUserLike,
  importId: string,
  chunks: StagedCollectionChunkInput[],
  branchId?: string
): Promise<{ stagedCount: number }> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  if (!isAdminUser(actor)) {
    throw new Error('فقط مدیر ارشد مجاز به انتقال یا بازیابی کامل پایگاه داده است.');
  }
  const cleanImportId = String(importId || '').trim();
  if (!cleanImportId) {
    throw new Error('شناسه عملیات انتقال (importId) نامعتبر است.');
  }
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return { stagedCount: 0 };
  }

  const { targetPool } = await getBranchContext(branchId);
  const client = await targetPool.connect();
  try {
    await client.query('BEGIN');
    // Clean expired staging entries older than 3 hours
    await client.query(
      "DELETE FROM app_import_staging WHERE created_at < NOW() - INTERVAL '3 hours'"
    );

    let stagedCount = 0;
    for (const item of chunks) {
      const key = String(item?.collectionKey || '').trim();
      if (!key || CLIENT_ONLY_DB_KEYS.has(key) || key === 'users' || key === 'roles') continue;
      const chunkIdx = Math.max(0, Number(item.chunkIndex) || 0);
      const totalChunks = Math.max(1, Number(item.totalChunks) || 1);

      await client.query(
        `INSERT INTO app_import_staging (import_id, collection_key, chunk_index, total_chunks, data, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
         ON CONFLICT (import_id, collection_key, chunk_index) DO UPDATE
         SET total_chunks = EXCLUDED.total_chunks,
             data = EXCLUDED.data,
             created_at = NOW()`,
        [cleanImportId, key, chunkIdx, totalChunks, safePgJsonStringify(item.data)]
      );
      stagedCount++;
    }

    await client.query('COMMIT');
    return { stagedCount };
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function commitStagedImportInPg(
  actor: AuthUserLike,
  importId: string,
  source: string,
  users?: unknown,
  ipAddress?: string,
  roles?: unknown,
  branchId?: string
): Promise<{ versions: Record<string, number>; importedCollections: number }> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  if (!isAdminUser(actor)) {
    throw new Error('فقط مدیر ارشد مجاز به انتقال یا بازیابی کامل پایگاه داده است.');
  }
  const cleanImportId = String(importId || '').trim();
  if (!cleanImportId) {
    throw new Error('شناسه عملیات انتقال (importId) نامعتبر است.');
  }

  const { targetPool, branch } = await getBranchContext(branchId);
  const isCentralSameAsBranch = targetPool === pool;

  if (!isCentralSameAsBranch) {
    await upsertUsersAndRolesCentrally(users, roles);
  }

  const client = await targetPool.connect();
  try {
    await client.query('BEGIN');

    if (isCentralSameAsBranch) {
      await upsertImportedRolesInTx(client, roles);
      await upsertImportedUsersInTx(client, users);
    }

    const { rows: stagedKeys } = await client.query<{
      collection_key: string;
      total_chunks: number;
    }>(
      `SELECT collection_key, MAX(total_chunks) AS total_chunks
       FROM app_import_staging
       WHERE import_id = $1
       GROUP BY collection_key
       ORDER BY collection_key ASC`,
      [cleanImportId]
    );

    if (stagedKeys.length === 0) {
      throw new Error('هیچ داده‌ای برای نهایی‌سازی در صف انتقال یافت نشد.');
    }

    const versions: Record<string, number> = {};
    for (const keyRow of stagedKeys) {
      const key = String(keyRow.collection_key);
      if (CLIENT_ONLY_DB_KEYS.has(key) || key === 'users' || key === 'roles') continue;

      const { rows: chunkRows } = await client.query<{
        chunk_index: number;
        total_chunks: number;
        data: unknown;
      }>(
        `SELECT chunk_index, total_chunks, data
         FROM app_import_staging
         WHERE import_id = $1 AND collection_key = $2
         ORDER BY chunk_index ASC`,
        [cleanImportId, key]
      );

      let assembledValue: unknown;
      const isTextPartSeries =
        chunkRows.length > 0 &&
        chunkRows.every(
          (ch) =>
            ch.data &&
            typeof ch.data === 'object' &&
            !Array.isArray(ch.data) &&
            typeof (ch.data as Record<string, unknown>).__textPart === 'string'
        );

      if (isTextPartSeries) {
        let combinedJson = '';
        for (const ch of chunkRows) {
          combinedJson += String((ch.data as Record<string, unknown>).__textPart || '');
          if (combinedJson.length > 150 * 1024 * 1024) {
            throw new Error('حجم داده بازسازی‌شده بیش از سقف مجاز است.');
          }
        }
        try {
          assembledValue = JSON.parse(combinedJson);
        } catch {
          throw new Error(`ساختار JSON بازسازی‌شده برای بخش ${key} نامعتبر است.`);
        }
      } else if (chunkRows.length === 1 && Number(chunkRows[0].total_chunks || 1) <= 1) {
        assembledValue = chunkRows[0].data;
      } else {
        const mergedArr: unknown[] = [];
        for (const ch of chunkRows) {
          if (Array.isArray(ch.data)) {
            for (let i = 0; i < ch.data.length; i++) {
              mergedArr.push(ch.data[i]);
            }
          }
        }
        assembledValue = mergedArr;
      }

      versions[key] = await saveCollectionInTx(
        client,
        key,
        assembledValue,
        actor.username || 'admin',
        branch.id
      );
    }

    await client.query('DELETE FROM app_import_staging WHERE import_id = $1', [cleanImportId]);

    await client.query(
      `INSERT INTO app_metadata (meta_key, meta_value, updated_at)
       VALUES ('seed_state', $1::jsonb, NOW())
       ON CONFLICT (meta_key) DO UPDATE
       SET meta_value = EXCLUDED.meta_value, updated_at = NOW()`,
      [
        safePgJsonStringify({
          initializedByUser: true,
          source,
          updatedAt: new Date().toISOString(),
        }),
      ]
    );

    await logAuditAction(
      client,
      actor.id || null,
      actor.username || 'admin',
      'IMPORT',
      '*',
      stagedKeys.length,
      { source, chunked: true, branchId: branch.id },
      ipAddress
    );

    await client.query('COMMIT');
    invalidatePublicDigitalMenuCache(branch.id);
    return { versions, importedCollections: stagedKeys.length };
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const SYNC_STAGING_KEY = '__sync_payload__';
const VALID_SYNC_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;

function buildScopedSyncId(actor: AuthUserLike, syncId: string): string {
  const cleanId = String(syncId || '').trim();
  if (!VALID_SYNC_ID_RE.test(cleanId)) {
    throw new Error('شناسه همگام‌سازی (syncId) نامعتبر است.');
  }
  const actorScope = String(actor.id || actor.username || 'u')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64);
  return `sync:${actorScope}:${cleanId}`;
}

export async function stageSyncPayloadChunkInPg(
  actor: AuthUserLike,
  syncId: string,
  chunkIndex: number,
  totalChunks: number,
  textPart: string,
  branchId?: string
): Promise<{ stagedChunkIndex: number; totalChunks: number }> {
  if (!pool) throw new Error('پایگاه داده PostgreSQL متصل نیست.');
  const scopedSyncId = buildScopedSyncId(actor, syncId);

  const safeTotal = Math.floor(Number(totalChunks));
  const safeIndex = Math.floor(Number(chunkIndex));
  if (!Number.isFinite(safeTotal) || safeTotal < 1 || safeTotal > 2000) {
    throw new Error('تعداد بسته‌های همگام‌سازی نامعتبر است.');
  }
  if (!Number.isFinite(safeIndex) || safeIndex < 0 || safeIndex >= safeTotal) {
    throw new Error('شماره بسته همگام‌سازی نامعتبر است.');
  }
  if (typeof textPart !== 'string' || textPart.length === 0 || textPart.length > 2_000_000) {
    throw new Error('اندازه بسته همگام‌سازی نامعتبر است.');
  }

  const { targetPool } = await getBranchContext(branchId);
  const client = await targetPool.connect();
  try {
    await client.query('BEGIN');
    // Clean expired staging rows older than 3 hours
    await client.query(
      "DELETE FROM app_import_staging WHERE created_at < NOW() - INTERVAL '3 hours'"
    );
    await client.query(
      `INSERT INTO app_import_staging (import_id, collection_key, chunk_index, total_chunks, data, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
       ON CONFLICT (import_id, collection_key, chunk_index) DO UPDATE
       SET total_chunks = EXCLUDED.total_chunks,
           data = EXCLUDED.data,
           created_at = NOW()`,
      [scopedSyncId, SYNC_STAGING_KEY, safeIndex, safeTotal, safePgJsonStringify({ textPart })]
    );
    await client.query('COMMIT');
    return { stagedChunkIndex: safeIndex, totalChunks: safeTotal };
  } catch (err: any) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function commitStagedSyncPayloadInPg(
  actor: AuthUserLike,
  syncId: string,
  ipAddress?: string,
  branchId?: string
): Promise<{
  ok: boolean;
  versions: Record<string, number>;
  conflicts: string[];
  mergedKeys?: string[];
  conflictedCollections: Record<string, unknown>;
  touchedKeys: string[];
  error?: string;
  forbiddenKeys?: string[];
}> {
  if (!pool) {
    return {
      ok: false,
      versions: {},
      conflicts: [],
      conflictedCollections: {},
      touchedKeys: [],
      error: 'پایگاه داده PostgreSQL متصل نیست.',
    };
  }
  const scopedSyncId = buildScopedSyncId(actor, syncId);
  const { targetPool, branch } = await getBranchContext(branchId);

  const { rows: chunkRows } = await targetPool.query<{
    chunk_index: number;
    total_chunks: number;
    data: { textPart?: string };
  }>(
    `SELECT chunk_index, total_chunks, data
     FROM app_import_staging
     WHERE import_id = $1 AND collection_key = $2
     ORDER BY chunk_index ASC`,
    [scopedSyncId, SYNC_STAGING_KEY]
  );

  // Immediately clean up staged rows once read
  await targetPool
    .query('DELETE FROM app_import_staging WHERE import_id = $1', [scopedSyncId])
    .catch(() => {});

  if (chunkRows.length === 0) {
    throw new Error('بسته‌های همگام‌سازی در سرور یافت نشدند؛ لطفاً دوباره تلاش کنید.');
  }

  const expectedTotal = Number(chunkRows[0].total_chunks || 0);
  if (expectedTotal < 1 || chunkRows.length !== expectedTotal) {
    throw new Error('دریافت بسته‌های همگام‌سازی ناقص بود؛ لطفاً دوباره تلاش کنید.');
  }

  let combinedText = '';
  for (let i = 0; i < chunkRows.length; i++) {
    const row = chunkRows[i];
    if (Number(row.chunk_index) !== i) {
      throw new Error('ترتیب بسته‌های همگام‌سازی ناقص است.');
    }
    const part = typeof row.data?.textPart === 'string' ? row.data.textPart : '';
    combinedText += part;
    if (combinedText.length > 150 * 1024 * 1024) {
      throw new Error('حجم کل بسته همگام‌سازی بیش از سقف مجاز سرور است.');
    }
  }

  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(combinedText);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid');
    }
    parsed = raw as Record<string, unknown>;
  } catch {
    throw new Error('ساختار داده همگام‌سازی پس از تجمیع نامعتبر است.');
  }

  const safeChanges =
    parsed.changes && typeof parsed.changes === 'object' && !Array.isArray(parsed.changes)
      ? (parsed.changes as Record<string, unknown>)
      : {};
  const safePatches =
    parsed.recordPatches &&
    typeof parsed.recordPatches === 'object' &&
    !Array.isArray(parsed.recordPatches)
      ? (parsed.recordPatches as Record<string, RecordPatchInput>)
      : undefined;
  const safeBaseVersions =
    parsed.baseVersions &&
    typeof parsed.baseVersions === 'object' &&
    !Array.isArray(parsed.baseVersions)
      ? (parsed.baseVersions as Record<string, number>)
      : {};

  const { assertSyncPayloadNotMutatingLockedPeriods } = await import('./periodLockGuard.ts');
  await assertSyncPayloadNotMutatingLockedPeriods(
    branch.id,
    safeChanges,
    safePatches,
    actor,
    ipAddress
  );

  const result = await syncCollectionsDeltaToPg(
    actor,
    safeChanges,
    safeBaseVersions,
    ipAddress,
    safePatches,
    branch.id
  );

  const touchedKeys = Array.from(
    new Set([...Object.keys(safeChanges), ...Object.keys(safePatches || {})])
  ).filter((k) => !result.conflicts.includes(k));

  return {
    ...result,
    touchedKeys,
  };
}

export async function getAuditLogsFromPg(limit = 100, branchId?: string): Promise<AuditLogEntry[]> {
  if (!pool) return [];
  const { targetPool } = await getBranchContext(branchId);
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const { rows } = await targetPool.query(
    `SELECT id, user_id, username, action, collection_key, record_count, details, ip_address, created_at
     FROM app_audit_logs
     ORDER BY id DESC
     LIMIT $1`,
    [safeLimit]
  );

  return rows.map((r) => ({
    id: Number(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    username: String(r.username),
    action: String(r.action),
    collectionKey: r.collection_key ? String(r.collection_key) : null,
    recordCount: r.record_count !== null ? Number(r.record_count) : null,
    details: r.details || null,
    ipAddress: r.ip_address ? String(r.ip_address) : null,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

async function readSpecificCollectionsRaw(
  targetPool: Pool,
  keys: string[]
): Promise<Record<string, unknown>> {
  if (!targetPool || keys.length === 0) return {};
  const { rows } = await targetPool.query(
    'SELECT collection_key, data, is_chunked FROM app_collections WHERE collection_key = ANY($1::text[])',
    [keys]
  );

  const result: Record<string, unknown> = {};
  const recordStoreKeys: string[] = [];
  const chunkedKeys: string[] = [];

  for (const row of rows) {
    const key = String(row.collection_key);
    if (isRecordStoreMarker(row.data)) {
      recordStoreKeys.push(key);
      result[key] = [];
    } else if (row.is_chunked) {
      chunkedKeys.push(key);
      result[key] = [];
    } else {
      result[key] = row.data;
    }
  }

  if (recordStoreKeys.length > 0) {
    const { rows: recRows } = await targetPool.query<{ collection_key: string; data: unknown }>(
      `SELECT collection_key, data
       FROM app_collection_records
       WHERE collection_key = ANY($1::text[])
       ORDER BY collection_key ASC, sort_order ASC, record_id ASC`,
      [recordStoreKeys]
    );
    for (const r of recRows) {
      const target = result[r.collection_key] as unknown[];
      if (target) target.push(r.data);
    }
  }

  if (chunkedKeys.length > 0) {
    const { rows: chunkRows } = await targetPool.query<{ collection_key: string; data: unknown[] }>(
      `SELECT collection_key, data
       FROM app_collection_chunks
       WHERE collection_key = ANY($1::text[])
       ORDER BY collection_key ASC, chunk_index ASC`,
      [chunkedKeys]
    );
    for (const ch of chunkRows) {
      const target = result[ch.collection_key] as unknown[];
      if (target && Array.isArray(ch.data)) {
        for (let i = 0; i < ch.data.length; i++) {
          target.push(ch.data[i]);
        }
      }
    }
  }

  return result;
}

/**
 * Strictly read-only, sanitized public digital menu projection from PostgreSQL with per-branch caching.
 * Never reads or exposes sensitive ERP tables (users, suppliers, payroll, COGS, internal notes).
 */
export async function getPublicDigitalMenuFromPg(
  branchIdOrSlug?: string
): Promise<PublicDigitalMenuPayload & { branch?: { id: string; slug: string; name: string } }> {
  if (!pool) {
    return buildPublicDigitalMenuPayload({});
  }

  const { targetPool, branch } = await getBranchContext(branchIdOrSlug);
  const cacheKey = branch.id;
  const now = Date.now();
  const cached = cachedPublicMenus.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return {
      ...cached.payload,
      branch: { id: branch.id, slug: branch.slug, name: branch.name },
    };
  }

  const raw = await readSpecificCollectionsRaw(targetPool, [
    'periods',
    'productCategories',
    'products',
    'digitalMenu',
  ]);

  const payload = buildPublicDigitalMenuPayload({
    periods: Array.isArray(raw.periods) ? (raw.periods as ErpPeriodLike[]) : [],
    productCategories: Array.isArray(raw.productCategories)
      ? (raw.productCategories as ErpCategoryLike[])
      : [],
    products: Array.isArray(raw.products) ? (raw.products as ErpProductLike[]) : [],
    digitalMenu: (raw.digitalMenu as DigitalMenuConfig) || DEFAULT_DIGITAL_MENU_CONFIG,
  });

  cachedPublicMenus.set(cacheKey, {
    payload,
    expiresAt: now + PUBLIC_MENU_CACHE_TTL_MS,
  });

  return {
    ...payload,
    branch: { id: branch.id, slug: branch.slug, name: branch.name },
  };
}

export async function getDigitalMenuConfigAdminFromPg(branchId?: string): Promise<{
  config: DigitalMenuConfig;
  version: number;
}> {
  if (!pool) {
    return { config: sanitizeDigitalMenuConfig(DEFAULT_DIGITAL_MENU_CONFIG), version: 0 };
  }
  const { targetPool } = await getBranchContext(branchId);
  const { rows } = await targetPool.query<{ data: unknown; version: string }>(
    "SELECT data, version::text AS version FROM app_collections WHERE collection_key = 'digitalMenu' LIMIT 1"
  );
  if (!rows[0]) {
    return { config: sanitizeDigitalMenuConfig(DEFAULT_DIGITAL_MENU_CONFIG), version: 0 };
  }
  return {
    config: sanitizeDigitalMenuConfig(rows[0].data),
    version: Number(rows[0].version || 1),
  };
}

export async function saveDigitalMenuConfigInPg(
  actor: AuthUserLike,
  rawConfig: unknown,
  ipAddress?: string,
  branchId?: string
): Promise<{ config: DigitalMenuConfig; version: number }> {
  if (!pool) throw new Error('PostgreSQL متصل نیست.');
  const { targetPool, branch } = await getBranchContext(branchId);

  const sanitized = sanitizeDigitalMenuConfig({
    ...(rawConfig && typeof rawConfig === 'object' ? (rawConfig as Record<string, unknown>) : {}),
    updatedAt: new Date().toISOString(),
  });

  const client = await targetPool.connect();
  try {
    await client.query('BEGIN');
    const version = await saveCollectionInTx(
      client,
      'digitalMenu',
      sanitized,
      actor.username || 'admin'
    );
    await logAuditAction(
      client,
      actor.id || null,
      actor.username || 'admin',
      'DIGITAL_MENU_UPDATE',
      'digitalMenu',
      Object.keys(sanitized.products).length,
      {
        enabled: sanitized.enabled,
        menuCategoriesCount: sanitized.menuCategories.length,
        attributesCount: (sanitized.attributes || []).length,
        collectionsCount: (sanitized.collections || []).length,
        productsConfigured: Object.keys(sanitized.products).length,
        version,
        branchId: branch.id,
      },
      ipAddress
    );
    await client.query('COMMIT');
    invalidatePublicDigitalMenuCache(branch.id);
    return { config: sanitized, version };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

