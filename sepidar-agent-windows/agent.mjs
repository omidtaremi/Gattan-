/**
 * Gatan ERP — Sepidar POS (Sepidar01 / PC-5\SEPIDAR) Continuous Read-Only Sync Daemon
 *
 * Guarantees:
 * - Strictly read-only SQL Server access (`ApplicationIntent=ReadOnly`, explicit allowlist columns, ZERO `SELECT *`).
 * - Never sends data before ERP Branch ID is confirmed.
 * - Sends data ONLY to ERP staging (`/api/sepidar-agent/ingest`) over HTTPS.
 * - Incremental watermarks (LastModificationDate / PK / Date), chunked idempotent batches,
 *   exponential backoff retry, pause/resume support, manual sync trigger, and historical date-range backfill.
 * - Single-instance lockfile (`agent.lock`) + daily masked log rotation.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sql from 'mssql';
import { loadEncryptedSecrets } from './dpapi.mjs';
import {
  fetchPaymentAuxChildrenRuntime,
  resolveAllowedSelectColumns,
  sanitizeRowForTransport,
} from './allowlist.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_PATH = path.join(__dirname, 'config.json');
const LOCK_PATH = path.join(__dirname, 'agent.lock');
const LOGS_DIR = path.join(__dirname, 'logs');
const UPDATE_STAGING_DIR = path.join(__dirname, '.update-staging');
const UPDATE_BACKUP_ROOT = path.join(__dirname, '.update-backup');
const UPDATE_STATE_PATH = path.join(__dirname, '.update-state.json');
const UPDATE_ROLLBACK_NOTICE_PATH = path.join(__dirname, '.update-rollback-notice.json');
const UPDATE_RESTART_EXIT_CODE = 42;
const AGENT_VERSION = '1.2.6';
const DEFAULT_SQL_HOST = 'PC-5';
const DEFAULT_DB_NAME = 'Sepidar01';

// Hardcoded static allowlist of files eligible for remote update.
// NEVER includes config.json, secrets.dpapi.json, agent.lock, or logs/.
const UPDATABLE_FILES = ['agent.mjs', 'allowlist.mjs', 'dpapi.mjs', 'setup.mjs'];
const UPDATABLE_FILES_SET = new Set(UPDATABLE_FILES);

const MASTER_ENTITIES = ['item', 'party', 'bank_account', 'pos', 'cash'];
const DOCUMENT_ENTITIES = ['sale_invoice', 'purchase_invoice', 'receipt', 'payment', 'offsetting'];
const ALL_ENTITIES = [...MASTER_ENTITIES, ...DOCUMENT_ENTITIES];

function ensureLogsDir() {
  if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });
}

function logLine(level, message) {
  ensureLogsDir();
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const safeMsg = String(message || '')
    .replace(/sep_live_[a-f0-9]+/gi, 'sep_live_***REDACTED***')
    .replace(/password\s*=\s*[^;\s]+/gi, 'password=***');
  const line = `[${now.toISOString()}] [${level}] ${safeMsg}`;
  console.log(line);
  try {
    fs.appendFileSync(path.join(LOGS_DIR, `sepidar-agent-${day}.log`), `${line}\n`, 'utf8');
  } catch {
    // ignore file write errors
  }
}

function acquireLock() {
  if (fs.existsSync(LOCK_PATH)) {
    try {
      const existingPid = Number(fs.readFileSync(LOCK_PATH, 'utf8').trim());
      if (existingPid && existingPid !== process.pid) {
        try {
          process.kill(existingPid, 0);
          throw new Error(`یک نمونه دیگر از عامل سپیدار در حال اجرا است (PID=${existingPid}).`);
        } catch (err) {
          if (err.code !== 'ESRCH') throw err;
        }
      }
    } catch (err) {
      if (err.message.includes('نمونه دیگر')) throw err;
    }
  }
  fs.writeFileSync(LOCK_PATH, String(process.pid), 'utf8');
}

function releaseLock() {
  try {
    if (fs.existsSync(LOCK_PATH)) fs.unlinkSync(LOCK_PATH);
  } catch {
    // ignore
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256Hex(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function computeBuildHash(entries) {
  const canonical = [...entries]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => `${e.name}:${e.sha256}`)
    .join('\n');
  return sha256Hex(canonical).slice(0, 12);
}

function resolveConfinedPath(baseDir, filename) {
  if (!filename || typeof filename !== 'string' || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    throw new Error(`نام فایل غیرمجاز در بسته به‌روزرسانی: ${String(filename)}`);
  }
  const resolvedBase = path.resolve(baseDir);
  const fullPath = path.resolve(resolvedBase, filename);
  if (!fullPath.startsWith(resolvedBase + path.sep)) {
    throw new Error(`مسیر خارج از پوشه مجاز مسدود شد: ${filename}`);
  }
  return fullPath;
}

function computeLocalBuildHash() {
  try {
    const entries = [];
    for (const name of UPDATABLE_FILES) {
      const fullPath = resolveConfinedPath(__dirname, name);
      if (!fs.existsSync(fullPath)) return null;
      const content = fs.readFileSync(fullPath, 'utf8');
      entries.push({ name, sha256: sha256Hex(content) });
    }
    return computeBuildHash(entries);
  } catch {
    return null;
  }
}

const LOCAL_BUILD_HASH = computeLocalBuildHash();

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function removeFileSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
}

function removeDirSafe(dirPath) {
  try {
    if (fs.existsSync(dirPath)) fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

function restoreFromUpdateBackup(state, reason) {
  if (!state?.backupDir) return false;
  try {
    const backupFolder = resolveConfinedPath(UPDATE_BACKUP_ROOT, state.backupDir);
    if (!fs.existsSync(backupFolder)) return false;
    let restoredCount = 0;
    for (const name of UPDATABLE_FILES) {
      const backupFile = resolveConfinedPath(backupFolder, name);
      if (!fs.existsSync(backupFile)) continue;
      const targetFile = resolveConfinedPath(__dirname, name);
      fs.copyFileSync(backupFile, targetFile);
      restoredCount++;
    }
    removeFileSafe(UPDATE_STATE_PATH);
    fs.writeFileSync(
      UPDATE_ROLLBACK_NOTICE_PATH,
      JSON.stringify(
        {
          rolledBackAt: new Date().toISOString(),
          fromBuildHash: state.toBuildHash || null,
          restoredBuildHash: state.fromBuildHash || null,
          reason: String(reason || 'خطا در راه‌اندازی نسخه جدید').slice(0, 300),
        },
        null,
        2
      ),
      'utf8'
    );
    logLine('WARN', `بازگشت خودکار (Rollback) به نسخه قبلی انجام شد (${restoredCount} فایل بازیابی شد): ${reason}`);
    return restoredCount > 0;
  } catch (err) {
    logLine('ERROR', `خطا در بازگشت خودکار (Rollback): ${err?.message || err}`);
    return false;
  }
}

function pruneOldUpdateBackups(keepCount = 5) {
  try {
    if (!fs.existsSync(UPDATE_BACKUP_ROOT)) return;
    const dirs = fs
      .readdirSync(UPDATE_BACKUP_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const oldDir of dirs.slice(keepCount)) {
      removeDirSafe(resolveConfinedPath(UPDATE_BACKUP_ROOT, oldDir));
    }
  } catch {
    // ignore
  }
}

function checkPendingUpdateBootGuard() {
  const state = readJsonSafe(UPDATE_STATE_PATH);
  if (!state) return;
  const attempts = Number(state.bootAttempts || 0);
  if (attempts >= 2) {
    const restored = restoreFromUpdateBackup(
      state,
      'نسخه جدید پس از ۲ بار تلاش موفق به برقراری اولین ضربان (Heartbeat) با سرور نشد.'
    );
    if (restored) {
      releaseLock();
      process.exit(UPDATE_RESTART_EXIT_CODE);
    }
    return;
  }
  try {
    fs.writeFileSync(
      UPDATE_STATE_PATH,
      JSON.stringify({ ...state, bootAttempts: attempts + 1 }, null, 2),
      'utf8'
    );
  } catch {
    // ignore
  }
}

async function performSelfUpdate(cfg, secrets, sqlStatus, sqlMessage, targetRelease) {
  const targetLabel = `v${targetRelease?.version || '?'} (#${targetRelease?.buildHash || '?'})`;
  logLine('INFO', `شروع دریافت و اعتبارسنجی بسته به‌روزرسانی خودکار ${targetLabel}...`);

  try {
    const bundleRes = await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'GET', '/api/sepidar-agent/release/bundle');
    const release = bundleRes?.release;
    if (!release || !Array.isArray(release.files) || release.files.length !== UPDATABLE_FILES.length) {
      throw new Error('ساختار بسته به‌روزرسانی سرور ناقص است.');
    }

    const seenNames = new Set();
    const verifiedFiles = [];
    for (const f of release.files) {
      const name = String(f?.name || '').trim();
      if (!UPDATABLE_FILES_SET.has(name) || seenNames.has(name)) {
        throw new Error(`فایل غیرمجاز یا تکراری در بسته به‌روزرسانی: ${name}`);
      }
      if (typeof f?.content !== 'string') {
        throw new Error(`محتوای فایل ${name} معتبر نیست.`);
      }
      const actualHash = sha256Hex(f.content);
      if (actualHash !== String(f.sha256 || '').toLowerCase()) {
        throw new Error(`عدم تطابق امضای SHA-256 برای فایل ${name}.`);
      }
      seenNames.add(name);
      verifiedFiles.push({ name, sha256: actualHash, content: f.content });
    }

    if (seenNames.size !== UPDATABLE_FILES.length) {
      throw new Error('تعداد فایل‌های مجاز در بسته به‌روزرسانی کامل نیست.');
    }

    const computedBuildHash = computeBuildHash(verifiedFiles);
    if (computedBuildHash !== String(release.buildHash || '')) {
      throw new Error(`عدم تطابق شناسه ساخت بسته (انتظار ${release.buildHash}، محاسبه ${computedBuildHash}).`);
    }

    if (LOCAL_BUILD_HASH && computedBuildHash === LOCAL_BUILD_HASH) {
      logLine('INFO', `نسخه فعلی (#${LOCAL_BUILD_HASH}) از قبل با سرور همسان است.`);
      await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
        sqlServerStatus: sqlStatus,
        sqlServerMessage: sqlMessage,
        hostname: os.hostname(),
        agentVersion: AGENT_VERSION,
        agentBuildHash: LOCAL_BUILD_HASH,
        clearForceUpdate: true,
        updateStatusReport: {
          status: 'updated',
          message: `سرویس هم‌اکنون روی آخرین نسخه v${AGENT_VERSION} (#${LOCAL_BUILD_HASH}) قرار دارد.`,
        },
      }).catch(() => {});
      return false;
    }

    // 1) Write verified files into isolated staging directory & run syntax validation (`node --check`)
    removeDirSafe(UPDATE_STAGING_DIR);
    fs.mkdirSync(UPDATE_STAGING_DIR, { recursive: true });
    for (const f of verifiedFiles) {
      const stagedPath = resolveConfinedPath(UPDATE_STAGING_DIR, f.name);
      fs.writeFileSync(stagedPath, f.content, 'utf8');
      if (f.name.endsWith('.mjs')) {
        execFileSync(process.execPath, ['--check', stagedPath], {
          shell: false,
          stdio: 'pipe',
          timeout: 15000,
        });
      }
    }

    // 2) Back up current allowlisted files (NEVER touching config.json, secrets.dpapi.json, or logs/)
    const backupDirName = `${Date.now()}_${LOCAL_BUILD_HASH || 'init'}`;
    const backupFolder = resolveConfinedPath(UPDATE_BACKUP_ROOT, backupDirName);
    fs.mkdirSync(backupFolder, { recursive: true });
    for (const name of UPDATABLE_FILES) {
      const currentPath = resolveConfinedPath(__dirname, name);
      if (fs.existsSync(currentPath)) {
        fs.copyFileSync(currentPath, resolveConfinedPath(backupFolder, name));
      }
    }
    pruneOldUpdateBackups(5);

    // 3) Swap staged files into active agent folder
    for (const f of verifiedFiles) {
      const stagedPath = resolveConfinedPath(UPDATE_STAGING_DIR, f.name);
      const targetPath = resolveConfinedPath(__dirname, f.name);
      try {
        fs.renameSync(stagedPath, targetPath);
      } catch {
        fs.copyFileSync(stagedPath, targetPath);
        removeFileSafe(stagedPath);
      }
    }
    removeDirSafe(UPDATE_STAGING_DIR);

    // 4) Record pending update verification state for automatic rollback on startup crash
    fs.writeFileSync(
      UPDATE_STATE_PATH,
      JSON.stringify(
        {
          backupDir: backupDirName,
          fromBuildHash: LOCAL_BUILD_HASH,
          toBuildHash: computedBuildHash,
          toVersion: release.version,
          appliedAt: new Date().toISOString(),
          bootAttempts: 0,
        },
        null,
        2
      ),
      'utf8'
    );

    logLine(
      'INFO',
      `به‌روزرسانی به v${release.version} (#${computedBuildHash}) با موفقیت اعمال شد؛ خروج ایمن برای راه‌اندازی مجدد (کد ${UPDATE_RESTART_EXIT_CODE})...`
    );

    await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
      sqlServerStatus: sqlStatus,
      sqlServerMessage: sqlMessage,
      hostname: os.hostname(),
      agentVersion: AGENT_VERSION,
      agentBuildHash: LOCAL_BUILD_HASH,
      clearForceUpdate: true,
      updateStatusReport: {
        status: 'restarting',
        message: `بسته v${release.version} (#${computedBuildHash}) با SHA-256 تأیید و جایگزین شد؛ در حال راه‌اندازی مجدد سرویس...`,
      },
    }).catch(() => {});

    return true;
  } catch (err) {
    removeDirSafe(UPDATE_STAGING_DIR);
    const errMsg = `خطا در به‌روزرسانی خودکار: ${err?.message || err}`;
    logLine('ERROR', errMsg);
    await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
      sqlServerStatus: sqlStatus,
      sqlServerMessage: sqlMessage,
      hostname: os.hostname(),
      agentVersion: AGENT_VERSION,
      agentBuildHash: LOCAL_BUILD_HASH,
      clearForceUpdate: true,
      updateStatusReport: {
        status: 'failed',
        message: errMsg.slice(0, 380),
      },
    }).catch(() => {});
    return false;
  }
}

function validateConfig(cfg) {
  if (!cfg?.erp?.baseUrl || !cfg?.erp?.agentId) {
    throw new Error('تنظیمات ERP در config.json ناقص است.');
  }
  const parsed = new URL(cfg.erp.baseUrl);
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(cfg.erp.allowInsecureLocalDev && isLocal && parsed.protocol === 'http:')) {
    throw new Error('ارسال داده روی HTTP غیرامن مجاز نیست. از HTTPS استفاده کنید.');
  }
  cfg.erp.baseUrl = parsed.origin;
  if (!cfg.erp.branchConfirmed || !cfg.erp.branchId) {
    throw new Error('شعبه ERP هنوز انتخاب و تایید نشده است. لطفاً setup-wizard.bat را اجرا کنید.');
  }
  const dbName = String(cfg.sqlServer?.database || DEFAULT_DB_NAME).trim();
  if (!dbName) {
    throw new Error('نام دیتابیس مبدأ در config.json مشخص نشده است.');
  }
}

function parseSqlServerTarget(rawHost, rawInstance) {
  const cleaned = String(rawHost || '').trim();
  const explicitInst = String(rawInstance || '').trim();
  const slashMatch = cleaned.match(/^([^\\/]+)[\\/](.+)$/);
  if (slashMatch) {
    return {
      host: slashMatch[1].trim(),
      instanceName: explicitInst || slashMatch[2].trim(),
    };
  }
  return {
    host: cleaned || DEFAULT_SQL_HOST,
    instanceName: explicitInst || '',
  };
}

function resolveSourceDbName(cfg) {
  return String(cfg.sqlServer?.database || DEFAULT_DB_NAME).trim() || DEFAULT_DB_NAME;
}

async function fetchJsonWithRetry(cfg, apiKey, method, apiPath, body, maxRetries = 6) {
  let attempt = 0;
  let lastError;
  while (attempt <= maxRetries) {
    try {
      const fullUrl = `${cfg.erp.baseUrl}${apiPath}`;
      const res = await fetch(fullUrl, {
        method,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Sepidar-Agent-Id': cfg.erp.agentId,
          'X-Sepidar-Agent-Key': apiKey,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const contentType = res.headers.get('content-type') || '';
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(
          `HTTP ${res.status}: پاسخ غیر JSON (${contentType || 'unknown'}) از ${fullUrl}`
        );
      }
      if (!res.ok || !json?.ok) {
        const errMsg = json?.error || `HTTP ${res.status}`;
        // Do not retry deterministic 400/401/403/426 errors
        if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 426) {
          throw Object.assign(new Error(errMsg), { noRetry: true });
        }
        if (res.status === 429) {
          const retryAfterHeader = Number(res.headers.get('retry-after') || '');
          const retryAfterMs =
            Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
              ? Math.min(60000, Math.max(5000, retryAfterHeader * 1000))
              : Math.min(45000, 15000 + attempt * 5000);
          throw Object.assign(new Error(`HTTP 429 (Rate Limit): ${errMsg}`), { retryAfterMs });
        }
        throw new Error(errMsg);
      }
      return json;
    } catch (err) {
      lastError = err;
      if (err?.noRetry || attempt >= maxRetries) throw err;
      const delayMs =
        typeof err?.retryAfterMs === 'number' && err.retryAfterMs > 0
          ? err.retryAfterMs
          : Math.min(30000, 1500 * Math.pow(2, attempt));
      logLine('WARN', `تلاش مجدد (${attempt + 1}/${maxRetries}) پس از ${delayMs}ms: ${err.message}`);
      await sleep(delayMs);
      attempt++;
    }
  }
  throw lastError;
}

function formatSqlIsoDateBound(rawDate, isEndOfDay) {
  const m = String(rawDate || '').trim().match(/^(\d{4}-\d{2}-\d{2})/);
  if (!m) return null;
  return isEndOfDay ? `${m[1]}T23:59:59.997` : `${m[1]}T00:00:00`;
}

async function connectReadOnlySql(cfg, sqlPassword) {
  const { host, instanceName } = parseSqlServerTarget(cfg.sqlServer.host, cfg.sqlServer.instanceName);
  const targetDb = resolveSourceDbName(cfg);
  const rawPort = cfg.sqlServer.port;
  const explicitPort =
    rawPort !== undefined && rawPort !== null && String(rawPort).trim() !== '' && Number(rawPort) > 0
      ? Number(rawPort)
      : undefined;

  const sqlConfig = {
    server: host,
    database: targetDb,
    user: cfg.sqlServer.user,
    password: sqlPassword,
    options: {
      encrypt: Boolean(cfg.sqlServer.encrypt),
      trustServerCertificate: Boolean(cfg.sqlServer.trustServerCertificate ?? true),
      applicationIntent: 'ReadOnly',
      enableArithAbort: true,
    },
    connectionTimeout: 15000,
    requestTimeout: 90000,
  };

  // tedious/mssql forbids setting both `port` and `options.instanceName` simultaneously.
  if (explicitPort) {
    sqlConfig.port = explicitPort;
  } else if (instanceName) {
    sqlConfig.options.instanceName = instanceName;
  } else {
    sqlConfig.port = 1433;
  }

  const pool = await sql.connect(sqlConfig);
  return pool;
}

async function fetchChildRowsByParentIds(pool, childSpecKey, parentIds, entityLabel) {
  const map = new Map();
  if (!parentIds || parentIds.length === 0) return map;
  const meta = await resolveAllowedSelectColumns(pool, childSpecKey);
  if (!meta.exists || !meta.parentFk || meta.columns.length === 0) return map;

  const selectCols = meta.columns.map((c) => `[${c}]`).join(', ');
  const numIds = parentIds.map((x) => Number(x)).filter((n) => Number.isFinite(n));
  if (numIds.length === 0) return map;

  for (let i = 0; i < numIds.length; i += 100) {
    const slice = numIds.slice(i, i + 100);
    const req = pool.request();
    const placeholders = slice.map((id, idx) => {
      const p = `id_${idx}`;
      req.input(p, sql.BigInt, id);
      return `@${p}`;
    });
    const res = await req.query(
      `SELECT ${selectCols} FROM [${meta.schema}].[${meta.table}] WHERE [${meta.parentFk}] IN (${placeholders.join(', ')})`
    );
    for (const row of res.recordset || []) {
      const key = String(row[meta.parentFk]);
      const list = map.get(key) || [];
      list.push(sanitizeRowForTransport(entityLabel, row));
      map.set(key, list);
    }
  }
  return map;
}

async function fetchSettlementLinksForTreasury(pool, docType, docIds) {
  const map = new Map();
  if (!docIds || docIds.length === 0) return map;

  const numIds = docIds.map((x) => Number(x)).filter((n) => Number.isFinite(n));
  if (numIds.length === 0) return map;

  const [itemMeta, headerMeta] = await Promise.all([
    resolveAllowedSelectColumns(pool, 'party_settlement_item'),
    resolveAllowedSelectColumns(pool, 'party_settlement'),
  ]);

  const targetFkLower = docType === 'payment' ? 'paymentref' : 'receiptref';
  const itemDocFk = itemMeta.exists
    ? itemMeta.columns.find((c) => c.toLowerCase() === targetFkLower) || null
    : null;
  const itemSettlementFk = itemMeta.exists
    ? itemMeta.columns.find((c) => c.toLowerCase() === 'partysettlementref') || null
    : null;
  const headerPk = headerMeta.exists ? headerMeta.pkCol : null;
  const headerDocFk = headerMeta.exists
    ? headerMeta.columns.find((c) => c.toLowerCase() === targetFkLower) || null
    : null;

  // Map docId -> Set<settlementId> plus any standalone items without a PartySettlementRef
  const docToSettlementIds = new Map();
  const docStandaloneItems = new Map();
  const allSettlementIds = new Set();
  const headerById = new Map();

  const registerDocSettlement = (docIdStr, settlementIdStr) => {
    if (!docIdStr || !settlementIdStr) return;
    let set = docToSettlementIds.get(docIdStr);
    if (!set) {
      set = new Set();
      docToSettlementIds.set(docIdStr, set);
    }
    set.add(settlementIdStr);
    allSettlementIds.add(settlementIdStr);
  };

  // 1) Query POS.PartySettlementItem by ReceiptRef / PaymentRef
  if (itemMeta.exists && itemDocFk && itemMeta.columns.length > 0) {
    const itemSelectCols = itemMeta.columns.map((c) => `[${c}]`).join(', ');
    for (let i = 0; i < numIds.length; i += 100) {
      const slice = numIds.slice(i, i + 100);
      const req = pool.request();
      const placeholders = slice.map((id, idx) => {
        const p = `tid_${idx}`;
        req.input(p, sql.BigInt, id);
        return `@${p}`;
      });
      const res = await req.query(
        `SELECT ${itemSelectCols} FROM [POS].[PartySettlementItem] WHERE [${itemDocFk}] IN (${placeholders.join(', ')})`
      );
      for (const row of res.recordset || []) {
        const docKey = String(row[itemDocFk]);
        const cleanItem = sanitizeRowForTransport('party_settlement_item', row);
        const sRef =
          itemSettlementFk && row[itemSettlementFk] !== undefined && row[itemSettlementFk] !== null
            ? String(row[itemSettlementFk]).trim()
            : '';
        if (sRef && sRef !== '0') {
          registerDocSettlement(docKey, sRef);
        } else {
          const list = docStandaloneItems.get(docKey) || [];
          list.push(cleanItem);
          docStandaloneItems.set(docKey, list);
        }
      }
    }
  }

  // 2) Query POS.PartySettlement header directly if ReceiptRef / PaymentRef column exists on header
  if (headerMeta.exists && headerPk && headerDocFk && headerMeta.columns.length > 0) {
    const headerSelectCols = headerMeta.columns.map((c) => `[${c}]`).join(', ');
    for (let i = 0; i < numIds.length; i += 100) {
      const slice = numIds.slice(i, i + 100);
      const req = pool.request();
      const placeholders = slice.map((id, idx) => {
        const p = `hd_${idx}`;
        req.input(p, sql.BigInt, id);
        return `@${p}`;
      });
      const res = await req.query(
        `SELECT ${headerSelectCols} FROM [POS].[PartySettlement] WHERE [${headerDocFk}] IN (${placeholders.join(', ')})`
      );
      for (const row of res.recordset || []) {
        const docKey = String(row[headerDocFk]);
        const sId = String(row[headerPk]).trim();
        if (!sId || sId === '0') continue;
        registerDocSettlement(docKey, sId);
        headerById.set(sId, sanitizeRowForTransport('party_settlement', row));
      }
    }
  }

  // 3) Fetch any missing POS.PartySettlement headers (gives PartyRef, SaleInvoiceRef, PurchaseInvoiceRef, etc.)
  const missingHeaderIds = Array.from(allSettlementIds)
    .filter((id) => !headerById.has(id))
    .map((id) => Number(id))
    .filter((n) => Number.isFinite(n));

  if (headerMeta.exists && headerPk && headerMeta.columns.length > 0 && missingHeaderIds.length > 0) {
    const headerSelectCols = headerMeta.columns.map((c) => `[${c}]`).join(', ');
    for (let i = 0; i < missingHeaderIds.length; i += 100) {
      const slice = missingHeaderIds.slice(i, i + 100);
      const req = pool.request();
      const placeholders = slice.map((id, idx) => {
        const p = `sid_${idx}`;
        req.input(p, sql.BigInt, id);
        return `@${p}`;
      });
      const res = await req.query(
        `SELECT ${headerSelectCols} FROM [POS].[PartySettlement] WHERE [${headerPk}] IN (${placeholders.join(', ')})`
      );
      for (const row of res.recordset || []) {
        const sId = String(row[headerPk]).trim();
        if (sId) headerById.set(sId, sanitizeRowForTransport('party_settlement', row));
      }
    }
  }

  // 4) Fetch ALL sibling POS.PartySettlementItem rows for all referenced PartySettlementIDs
  //    so invoice links (SaleInvoiceRef / PurchaseInvoiceRef / VoucherRef) on sibling rows are included too!
  const itemsBySettlementId = new Map();
  const allSettlementNumIds = Array.from(allSettlementIds)
    .map((id) => Number(id))
    .filter((n) => Number.isFinite(n));

  if (itemMeta.exists && itemSettlementFk && itemMeta.columns.length > 0 && allSettlementNumIds.length > 0) {
    const itemSelectCols = itemMeta.columns.map((c) => `[${c}]`).join(', ');
    for (let i = 0; i < allSettlementNumIds.length; i += 100) {
      const slice = allSettlementNumIds.slice(i, i + 100);
      const req = pool.request();
      const placeholders = slice.map((id, idx) => {
        const p = `psid_${idx}`;
        req.input(p, sql.BigInt, id);
        return `@${p}`;
      });
      const res = await req.query(
        `SELECT ${itemSelectCols} FROM [POS].[PartySettlementItem] WHERE [${itemSettlementFk}] IN (${placeholders.join(', ')})`
      );
      for (const row of res.recordset || []) {
        const sId = String(row[itemSettlementFk]).trim();
        if (!sId) continue;
        const list = itemsBySettlementId.get(sId) || [];
        list.push(sanitizeRowForTransport('party_settlement_item', row));
        itemsBySettlementId.set(sId, list);
      }
    }
  }

  // 5) Assemble Settlements array per receipt/payment
  for (const id of numIds) {
    const docKey = String(id);
    const entries = [];
    const sIds = docToSettlementIds.get(docKey);
    if (sIds) {
      for (const sId of sIds) {
        const hdr = headerById.get(sId);
        const siblingItems = itemsBySettlementId.get(sId) || [];
        if (hdr) {
          entries.push({ ...hdr, Items: siblingItems });
        } else {
          entries.push({ PartySettlementID: Number(sId) || sId, Items: siblingItems });
        }
      }
    }
    const standalone = docStandaloneItems.get(docKey);
    if (standalone && standalone.length > 0) {
      entries.push(...standalone);
    }
    if (entries.length > 0) {
      map.set(docKey, entries);
    }
  }

  return map;
}

async function queryEntityRecords(pool, entityType, checkpoint, options = {}) {
  const meta = await resolveAllowedSelectColumns(pool, entityType);
  if (!meta.exists || !meta.pkCol || meta.columns.length === 0) {
    return [];
  }

  const batchLimit = Math.max(50, Math.min(500, Number(options.limit || 200)));
  const selectCols = meta.columns.map((c) => `[${c}]`).join(', ');
  const req = pool.request();
  const whereClauses = [];
  let orderBy = `[${meta.pkCol}] ASC`;

  if (options.backfillFrom && options.backfillTo && meta.dateCol) {
    const fromIso = formatSqlIsoDateBound(options.backfillFrom, false);
    const toIso = formatSqlIsoDateBound(options.backfillTo, true);
    if (fromIso && toIso) {
      req.input('fromDate', sql.NVarChar(30), fromIso);
      req.input('toDate', sql.NVarChar(30), toIso);
      whereClauses.push(
        `[${meta.dateCol}] >= CONVERT(datetime2, @fromDate, 126) AND [${meta.dateCol}] <= CONVERT(datetime2, @toDate, 126)`
      );
    }
    if (options.afterPk) {
      req.input('afterPk', sql.BigInt, Number(options.afterPk));
      whereClauses.push(`[${meta.pkCol}] > @afterPk`);
    }
    orderBy = `[${meta.pkCol}] ASC`;
  } else if (
    options.fullSweep ||
    (options.afterPk !== undefined && options.afterPk !== null && Number.isFinite(Number(options.afterPk)))
  ) {
    // Full sweep (initial sync, reset checkpoints, or purge & resync): iterate strictly by PK ASC
    // so rows with NULL or out-of-order LastModificationDate are NEVER skipped.
    if (options.afterPk !== undefined && options.afterPk !== null && Number.isFinite(Number(options.afterPk)) && Number(options.afterPk) > 0) {
      req.input('afterPk', sql.BigInt, Number(options.afterPk));
      whereClauses.push(`[${meta.pkCol}] > @afterPk`);
    }
    orderBy = `[${meta.pkCol}] ASC`;
  } else if (checkpoint?.lastSourceId && Number.isFinite(Number(checkpoint.lastSourceId))) {
    // Incremental mode: pick up BOTH newly inserted rows (PK > lastPk, even if LastModificationDate IS NULL)
    // AND modified historical rows (LastModificationDate > lastMod).
    req.input('lastPk', sql.BigInt, Number(checkpoint.lastSourceId));
    if (meta.modCol && checkpoint?.lastModDate) {
      req.input('lastMod', sql.DateTime2, new Date(checkpoint.lastModDate));
      let extraModCond = '';
      if (entityType === 'item') {
        const spMeta = await resolveAllowedSelectColumns(pool, 'item_sale_price');
        if (spMeta.exists && spMeta.parentFk && spMeta.modCol) {
          extraModCond = ` OR EXISTS (SELECT 1 FROM [${spMeta.schema}].[${spMeta.table}] sp WHERE sp.[${spMeta.parentFk}] = [${meta.schema}].[${meta.table}].[${meta.pkCol}] AND sp.[${spMeta.modCol}] IS NOT NULL AND sp.[${spMeta.modCol}] > @lastMod)`;
        }
      }
      whereClauses.push(
        `([${meta.pkCol}] > @lastPk OR ([${meta.modCol}] IS NOT NULL AND [${meta.modCol}] > @lastMod)${extraModCond})`
      );
    } else {
      whereClauses.push(`[${meta.pkCol}] > @lastPk`);
    }
    orderBy = `[${meta.pkCol}] ASC`;
  } else if (meta.modCol && checkpoint?.lastModDate) {
    req.input('lastMod', sql.DateTime2, new Date(checkpoint.lastModDate));
    whereClauses.push(`([${meta.modCol}] IS NULL OR [${meta.modCol}] >= @lastMod)`);
    orderBy = `[${meta.pkCol}] ASC`;
  } else {
    orderBy = `[${meta.pkCol}] ASC`;
  }

  // Enforce user-configured document start/end date (YYYY-MM-DD) using unambiguous ISO-8601 (style 126).
  // Master data tables (especially POS.Party) do not have dateCol and remain completely unfiltered by period/date.
  if (!options.backfillFrom && entityType !== 'party' && options.syncStartDate && meta.dateCol) {
    const startIso = formatSqlIsoDateBound(options.syncStartDate, false);
    if (startIso) {
      req.input('syncStartDate', sql.NVarChar(30), startIso);
      whereClauses.push(`[${meta.dateCol}] >= CONVERT(datetime2, @syncStartDate, 126)`);
    }
  }
  if (!options.backfillFrom && entityType !== 'party' && options.syncEndDate && meta.dateCol) {
    const endIso = formatSqlIsoDateBound(options.syncEndDate, true);
    if (endIso) {
      req.input('syncEndDate', sql.NVarChar(30), endIso);
      whereClauses.push(`[${meta.dateCol}] <= CONVERT(datetime2, @syncEndDate, 126)`);
    }
  }

  // Optional Stock/Cash scoping when explicitly configured for this installation
  if (
    Array.isArray(options.mappedStockIds) &&
    options.mappedStockIds.length > 0 &&
    meta.columns.some((c) => c.toLowerCase() === 'stockref')
  ) {
    const stockParams = options.mappedStockIds
      .map((id) => Number(id))
      .filter((n) => Number.isFinite(n))
      .map((n, idx) => {
        req.input(`st_${idx}`, sql.BigInt, n);
        return `@st_${idx}`;
      });
    if (stockParams.length > 0) {
      whereClauses.push(`([StockRef] IS NULL OR [StockRef] IN (${stockParams.join(', ')}))`);
    }
  }
  if (
    Array.isArray(options.mappedCashIds) &&
    options.mappedCashIds.length > 0 &&
    meta.columns.some((c) => c.toLowerCase() === 'cashref')
  ) {
    const cashParams = options.mappedCashIds
      .map((id) => Number(id))
      .filter((n) => Number.isFinite(n))
      .map((n, idx) => {
        req.input(`ca_${idx}`, sql.BigInt, n);
        return `@ca_${idx}`;
      });
    if (cashParams.length > 0) {
      whereClauses.push(`([CashRef] IS NULL OR [CashRef] IN (${cashParams.join(', ')}))`);
    }
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const queryText = `SELECT TOP (${batchLimit + 1}) ${selectCols} FROM [${meta.schema}].[${meta.table}] ${whereSql} ORDER BY ${orderBy}`;
  const res = await req.query(queryText);
  const rawRows = res.recordset || [];
  const hasMore = rawRows.length > batchLimit;
  const rows = (hasMore ? rawRows.slice(0, batchLimit) : rawRows).map((r) => sanitizeRowForTransport(entityType, r));
  if (rows.length === 0) return { rows: [], meta, hasMore: false };

  const ids = rows.map((r) => r[meta.pkCol]).filter((x) => x !== undefined && x !== null);

  // Attach child rows cleanly per entity type
  if (entityType === 'item') {
    const [pricesMap, unitMap, subUnitsMap, groupLinksMap, groupMap] = await Promise.all([
      fetchChildRowsByParentIds(pool, 'item_sale_price', ids, 'item_sale_price').catch((err) => {
        logLine('WARN', `[item] خواندن جدول POS.ItemSalePrice ناموفق بود؛ ارسال کالاها بدون قیمت ادامه می‌یابد: ${err?.message || err}`);
        return new Map();
      }),
      (async () => {
        const uMap = new Map();
        const uMeta = await resolveAllowedSelectColumns(pool, 'unit');
        if (!uMeta.exists || uMeta.columns.length === 0 || !uMeta.pkCol) return uMap;
        const uSelect = uMeta.columns.map((c) => `[${c}]`).join(', ');
        const uRes = await pool.request().query(`SELECT ${uSelect} FROM [${uMeta.schema}].[${uMeta.table}]`);
        for (const row of uRes.recordset || []) {
          const uid = row[uMeta.pkCol];
          if (uid !== undefined && uid !== null) {
            uMap.set(String(uid), String(row.Title || '').trim());
          }
        }
        return uMap;
      })().catch((err) => {
        logLine('WARN', `[item] خواندن جدول POS.Unit ناموفق بود: ${err?.message || err}`);
        return new Map();
      }),
      fetchChildRowsByParentIds(pool, 'item_sub_unit', ids, 'item_sub_unit').catch((err) => {
        logLine('WARN', `[item] خواندن جدول POS.ItemSubUnit ناموفق بود: ${err?.message || err}`);
        return new Map();
      }),
      fetchChildRowsByParentIds(pool, 'item_group_item', ids, 'item_group_item').catch((err) => {
        logLine('WARN', `[item] خواندن جدول POS.ItemGroupItem ناموفق بود: ${err?.message || err}`);
        return new Map();
      }),
      (async () => {
        const gMap = new Map();
        const gMeta = await resolveAllowedSelectColumns(pool, 'item_group');
        if (!gMeta.exists || gMeta.columns.length === 0 || !gMeta.pkCol) return gMap;
        const gSelect = gMeta.columns.map((c) => `[${c}]`).join(', ');
        const gRes = await pool.request().query(`SELECT ${gSelect} FROM [${gMeta.schema}].[${gMeta.table}]`);
        for (const row of gRes.recordset || []) {
          const gid = row[gMeta.pkCol];
          if (gid !== undefined && gid !== null) {
            gMap.set(String(gid), sanitizeRowForTransport('item_group', row));
          }
        }
        return gMap;
      })().catch((err) => {
        logLine('WARN', `[item] خواندن جدول POS.ItemGroup ناموفق بود: ${err?.message || err}`);
        return new Map();
      }),
    ]);

    for (const r of rows) {
      const pkKey = String(r[meta.pkCol]);
      const unitRefKey = r.UnitRef !== undefined && r.UnitRef !== null ? String(r.UnitRef) : '';
      r.UnitTitle = (unitRefKey && unitMap.get(unitRefKey)) || null;

      const rawSubUnits = subUnitsMap.get(pkKey) || [];
      r.SubUnits = rawSubUnits.map((su) => {
        const suRef = su.UnitRef !== undefined && su.UnitRef !== null ? String(su.UnitRef) : '';
        return {
          ...su,
          UnitTitle: (suRef && unitMap.get(suRef)) || null,
        };
      });

      const rawGroupLinks = groupLinksMap.get(pkKey) || [];
      const resolvedGroups = [];
      const seenGroupIds = new Set();
      for (const gl of rawGroupLinks) {
        const gid = gl.ItemGroupRef !== undefined && gl.ItemGroupRef !== null ? String(gl.ItemGroupRef) : '';
        if (!gid || seenGroupIds.has(gid)) continue;
        seenGroupIds.add(gid);
        const grp = groupMap.get(gid);
        if (grp) {
          resolvedGroups.push({
            ItemGroupID: grp.ItemGroupID ?? Number(gid),
            Title: grp.Title || null,
            HierarchyTitle: grp.HierarchyTitle || null,
            Code: grp.Code || null,
            HierarchyCode: grp.HierarchyCode || null,
          });
        }
      }
      r.ItemGroups = resolvedGroups;
      r.ItemGroupRef = resolvedGroups[0]?.ItemGroupID ?? null;
      r.ItemGroupTitle = resolvedGroups[0]?.Title || null;
      r.ItemGroupHierarchyTitle = resolvedGroups[0]?.HierarchyTitle || null;

      const priceRows = pricesMap.get(pkKey) || [];
      r.SalePrices = priceRows;
      if (priceRows.length > 0) {
        const mainUnitRows = priceRows.filter((pr) => pr.ItemSubUnitRef === null || pr.ItemSubUnitRef === undefined);
        const candidates = mainUnitRows.length > 0 ? mainUnitRows : priceRows;
        candidates.sort((a, b) => {
          const ma = a.LastModificationDate ? new Date(a.LastModificationDate).getTime() : 0;
          const mb = b.LastModificationDate ? new Date(b.LastModificationDate).getTime() : 0;
          if (mb !== ma) return mb - ma;
          return Number(b.ItemSalePriceID || 0) - Number(a.ItemSalePriceID || 0);
        });
        const primary = candidates[0];
        const primarySale =
          Number(primary.DefaultPrice) > 0
            ? Number(primary.DefaultPrice)
            : Number(primary.Price0) > 0
            ? Number(primary.Price0)
            : Number(primary.Price1) > 0
            ? Number(primary.Price1)
            : Number(primary.DefaultPrice ?? primary.Price0 ?? 0);
        if (Number.isFinite(primarySale) && primarySale > 0 && !(Number(r.SalePrice) > 0)) {
          r.SalePrice = primarySale;
        }
        if (primary.DefaultPrice !== undefined && primary.DefaultPrice !== null) {
          r.DefaultPrice = Number(primary.DefaultPrice);
        }
        if (primary.Price0 !== undefined && primary.Price0 !== null) {
          r.Price0 = Number(primary.Price0);
        }
        if (primary.Price1 !== undefined && primary.Price1 !== null) {
          r.Price1 = Number(primary.Price1);
        }
        if (
          !(Number(r.PurchasePrice) > 0) &&
          primary.PurchasePrice !== undefined &&
          primary.PurchasePrice !== null &&
          Number(primary.PurchasePrice) > 0
        ) {
          r.PurchasePrice = Number(primary.PurchasePrice);
        }
        let maxPriceModMs = 0;
        for (const pr of priceRows) {
          if (pr.LastModificationDate) {
            const ms = new Date(pr.LastModificationDate).getTime();
            if (Number.isFinite(ms) && ms > maxPriceModMs) maxPriceModMs = ms;
          }
        }
        if (maxPriceModMs > 0) {
          r.PriceLastModificationDate = new Date(maxPriceModMs).toISOString();
        }
      }
    }
  } else if (entityType === 'party') {
    const phonesMap = await fetchChildRowsByParentIds(pool, 'party_phone', ids, 'party_phone');
    for (const r of rows) {
      r.Phones = phonesMap.get(String(r[meta.pkCol])) || [];
    }
  } else if (entityType === 'sale_invoice') {
    const itemsMap = await fetchChildRowsByParentIds(pool, 'sale_invoice_item', ids, 'sale_invoice_item');
    for (const r of rows) {
      r.Items = itemsMap.get(String(r[meta.pkCol])) || [];
    }
  } else if (entityType === 'purchase_invoice') {
    const itemsMap = await fetchChildRowsByParentIds(pool, 'purchase_invoice_item', ids, 'purchase_invoice_item');
    for (const r of rows) {
      r.Items = itemsMap.get(String(r[meta.pkCol])) || [];
    }
  } else if (entityType === 'receipt') {
    const [posMap, bankMap, settleMap] = await Promise.all([
      fetchChildRowsByParentIds(pool, 'receipt_pos_item', ids, 'receipt_pos_item'),
      fetchChildRowsByParentIds(pool, 'receipt_bank_item', ids, 'receipt_bank_item'),
      fetchSettlementLinksForTreasury(pool, 'receipt', ids).catch((err) => {
        logLine('WARN', `[receipt] خواندن ارتباط تسویه (PartySettlement) ناموفق بود؛ ارسال رسیدها بدون تسویه ادامه می‌یابد: ${err?.message || err}`);
        return new Map();
      }),
    ]);
    for (const r of rows) {
      const k = String(r[meta.pkCol]);
      r.PosItems = posMap.get(k) || [];
      r.BankReceiptItems = bankMap.get(k) || [];
      r.Settlements = settleMap.get(k) || [];
    }
  } else if (entityType === 'payment') {
    // Runtime-inspected child tables (no guessed column names!) + PartySettlement links
    const [chequeMap, draftMap, settleMap] = await Promise.all([
      fetchPaymentAuxChildrenRuntime(pool, 'PaymentChequeItem', ids),
      fetchPaymentAuxChildrenRuntime(pool, 'PaymentDraftItem', ids),
      fetchSettlementLinksForTreasury(pool, 'payment', ids).catch((err) => {
        logLine('WARN', `[payment] خواندن ارتباط تسویه (PartySettlement) ناموفق بود؛ ارسال پرداخت‌ها بدون تسویه ادامه می‌یابد: ${err?.message || err}`);
        return new Map();
      }),
    ]);
    for (const r of rows) {
      const k = String(r[meta.pkCol]);
      const cheques = chequeMap.get(k) || [];
      const drafts = draftMap.get(k) || [];
      r.ChequeItems = cheques;
      r.DraftItems = drafts;
      r.Settlements = settleMap.get(k) || [];
      if (cheques.length > 0 || drafts.length > 0) {
        r.HasUnverifiedAuxItems = true;
      }
    }
  }

  return { rows, meta, hasMore };
}

async function runSyncCycle(cfg, secrets, options = {}) {
  const { runOnce = false, forceCliSelfUpdate = false } = options;
  let pool = null;
  let sqlStatus = 'unknown';
  let sqlMessage = '';

  const sourceDbName = resolveSourceDbName(cfg);
  const { host: sqlHost, instanceName: sqlInstance } = parseSqlServerTarget(cfg.sqlServer?.host, cfg.sqlServer?.instanceName);
  const sqlTargetLabel = sqlInstance ? `${sqlHost}\\${sqlInstance}/${sourceDbName}` : `${sqlHost}/${sourceDbName}`;

  if (!forceCliSelfUpdate) {
    try {
      pool = await connectReadOnlySql(cfg, secrets.sqlPassword);
      sqlStatus = 'connected';
      sqlMessage = `متصل به ${sqlTargetLabel} (ReadOnly)`;
    } catch (err) {
      sqlStatus = 'error';
      sqlMessage = `خطای اتصال SQL Server (${sqlTargetLabel}): ${err?.message || err}`;
      logLine('ERROR', sqlMessage);
    }
  }

  // Detect post-update confirmation or post-rollback notice to report on this heartbeat
  const pendingUpdateState = readJsonSafe(UPDATE_STATE_PATH);
  const pendingRollbackNotice = readJsonSafe(UPDATE_ROLLBACK_NOTICE_PATH);
  let updateStatusReport;
  if (pendingRollbackNotice) {
    updateStatusReport = {
      status: 'rolled_back',
      message: `بازگشت خودکار به نسخه پایدار v${AGENT_VERSION} (#${LOCAL_BUILD_HASH || '?'}) انجام شد: ${pendingRollbackNotice.reason || ''}`,
    };
  } else if (pendingUpdateState) {
    updateStatusReport = {
      status: 'updated',
      message: `نسخه v${AGENT_VERSION} (#${LOCAL_BUILD_HASH || '?'}) با موفقیت راه‌اندازی و تأیید شد.`,
    };
  }

  // Heartbeat with ERP first to pull live pause/interval/manual/backfill/auto-update commands & checkpoints
  let serverConfig;
  try {
    const hbRes = await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
      sqlServerStatus: sqlStatus,
      sqlServerMessage: sqlMessage,
      hostname: os.hostname(),
      agentVersion: AGENT_VERSION,
      agentBuildHash: LOCAL_BUILD_HASH || undefined,
      updateStatusReport,
    });
    serverConfig = hbRes.config;
    // First heartbeat succeeded -> confirm update / clear rollback notice!
    if (pendingUpdateState) {
      removeFileSafe(UPDATE_STATE_PATH);
      logLine('INFO', `به‌روزرسانی به v${AGENT_VERSION} (#${LOCAL_BUILD_HASH || '?'}) با موفقیت تأیید شد.`);
    }
    if (pendingRollbackNotice) {
      removeFileSafe(UPDATE_ROLLBACK_NOTICE_PATH);
    }
  } catch (err) {
    logLine('ERROR', `خطا در ضربان (Heartbeat) با سرور ERP: ${err.message}`);
    if (pool) await pool.close();
    return { nextIntervalSec: cfg.sync?.defaultIntervalSec || 120, updatedAndExit: false };
  }

  // Check if a verified self-update should be pulled from ERP server
  const latestRelease = serverConfig?.latestRelease || null;
  const hasNewerBuild = Boolean(
    latestRelease?.buildHash && (!LOCAL_BUILD_HASH || latestRelease.buildHash !== LOCAL_BUILD_HASH)
  );
  const shouldUpdate =
    forceCliSelfUpdate
      ? hasNewerBuild
      : !runOnce &&
        Boolean(serverConfig.autoUpdateEnabled || serverConfig.forceUpdateRequested) &&
        hasNewerBuild;

  if (shouldUpdate) {
    if (pool) {
      await pool.close().catch(() => {});
      pool = null;
    }
    const applied = await performSelfUpdate(cfg, secrets, sqlStatus, sqlMessage, latestRelease);
    if (applied) {
      return { nextIntervalSec: 2, updatedAndExit: true };
    }
    if (forceCliSelfUpdate) {
      return { nextIntervalSec: 0, updatedAndExit: false };
    }
  } else if (serverConfig.forceUpdateRequested && !hasNewerBuild) {
    // Already up to date -> clear the pending force-update request cleanly
    await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
      sqlServerStatus: sqlStatus,
      sqlServerMessage: sqlMessage,
      hostname: os.hostname(),
      agentVersion: AGENT_VERSION,
      agentBuildHash: LOCAL_BUILD_HASH || undefined,
      clearForceUpdate: true,
      updateStatusReport: {
        status: 'updated',
        message: `سرویس هم‌اکنون روی آخرین نسخه v${AGENT_VERSION} (#${LOCAL_BUILD_HASH || '?'}) قرار دارد.`,
      },
    }).catch(() => {});
  }

  if (forceCliSelfUpdate) {
    if (pool) await pool.close().catch(() => {});
    logLine('INFO', `نسخه فعلی v${AGENT_VERSION} (#${LOCAL_BUILD_HASH || '?'}) با سرور همسان است.`);
    return { nextIntervalSec: 0, updatedAndExit: false };
  }

  if (!serverConfig.branchConfirmed) {
    logLine('WARN', 'شعبه این عامل هنوز در ERP تایید نشده است. هیچ داده‌ای ارسال نمی‌شود.');
    if (pool) await pool.close();
    return { nextIntervalSec: serverConfig.syncIntervalSec || 120, updatedAndExit: false };
  }

  if (serverConfig.status === 'paused' || serverConfig.status === 'revoked') {
    logLine('INFO', `عامل در وضعیت ${serverConfig.status} است؛ ارسال داده متوقف می‌باشد.`);
    if (pool) await pool.close();
    return { nextIntervalSec: serverConfig.syncIntervalSec || 120, updatedAndExit: false };
  }

  if (!pool) {
    return { nextIntervalSec: serverConfig.syncIntervalSec || 120, updatedAndExit: false };
  }

  try {
    const checkpointByEntity = new Map();
    for (const cp of serverConfig.checkpoints || []) {
      checkpointByEntity.set(cp.entityType, cp);
    }

    const mappedStockIds = (serverConfig.mappedStocks || []).map((s) => s.stockId).filter(Boolean);
    const mappedCashIds = (serverConfig.mappedCashes || []).map((c) => c.cashId).filter(Boolean);
    const batchSize = Math.max(50, Math.min(500, Number(cfg.sync?.batchSize || 200)));
    const mode = serverConfig.forceSyncRequested ? 'manual' : 'incremental';
    const effectiveSyncStartDate = serverConfig.syncStartDate || cfg.sync?.startDate || null;
    const effectiveSyncEndDate = serverConfig.syncEndDate || cfg.sync?.endDate || null;

    // 1) Full-sweep & incremental sync across all allowlisted entities (isolated per entity so one failure never blocks others)
    for (const entityType of ALL_ENTITIES) {
      try {
        let currentCp = checkpointByEntity.get(entityType) || null;
        // Treat entity as a PK-ordered full sweep whenever there is no checkpoint yet, or an interrupted full sweep
        // where lastModDate has not been finalized yet.
        const isFullSweep = !currentCp?.lastSourceId || !currentCp?.lastModDate;
        let cursorPk =
          isFullSweep && currentCp?.lastSourceId && Number.isFinite(Number(currentCp.lastSourceId))
            ? Number(currentCp.lastSourceId)
            : 0;
        let maxModMs = currentCp?.lastModDate ? new Date(currentCp.lastModDate).getTime() : 0;
        if (!Number.isFinite(maxModMs)) maxModMs = 0;
        let maxPk =
          currentCp?.lastSourceId && Number.isFinite(Number(currentCp.lastSourceId))
            ? Number(currentCp.lastSourceId)
            : 0;
        const maxLoops = isFullSweep ? 2000 : 200;
        let loops = 0;
        while (loops < maxLoops) {
          loops++;
          const fetched = await queryEntityRecords(pool, entityType, currentCp, {
            limit: batchSize,
            fullSweep: isFullSweep,
            afterPk: isFullSweep && cursorPk > 0 ? cursorPk : undefined,
            mappedStockIds,
            mappedCashIds,
            syncStartDate: DOCUMENT_ENTITIES.includes(entityType) ? effectiveSyncStartDate : null,
            syncEndDate: DOCUMENT_ENTITIES.includes(entityType) ? effectiveSyncEndDate : null,
          });
          if (!fetched || !fetched.rows || fetched.rows.length === 0) break;

          const { rows, meta, hasMore } = fetched;
          const lastRow = rows[rows.length - 1];
          const isFinalBatch = !hasMore;

          for (const r of rows) {
            const pkNum = Number(r[meta.pkCol]);
            if (Number.isFinite(pkNum) && pkNum > maxPk) maxPk = pkNum;
            if (meta.modCol && r[meta.modCol]) {
              const ms = new Date(r[meta.modCol]).getTime();
              if (Number.isFinite(ms) && ms > maxModMs) maxModMs = ms;
            }
            if (entityType === 'item' && r.PriceLastModificationDate) {
              const pms = new Date(r.PriceLastModificationDate).getTime();
              if (Number.isFinite(pms) && pms > maxModMs) maxModMs = pms;
            }
          }
          const lastPkNum = Number(lastRow[meta.pkCol]);
          if (isFullSweep && Number.isFinite(lastPkNum)) {
            cursorPk = lastPkNum;
          }

          // During a multi-batch full sweep, keep lastModDate null until the final batch completes
          // so that if a run is interrupted mid-sweep, the next cycle resumes strict PK ASC pagination without gaps.
          const finalizedModDate =
            isFullSweep && !isFinalBatch
              ? null
              : maxModMs > 0
              ? new Date(maxModMs).toISOString()
              : currentCp?.lastModDate || null;

          const nextCheckpoint = {
            lastModDate: finalizedModDate,
            lastSourceId: maxPk > 0 ? String(maxPk) : currentCp?.lastSourceId || null,
            lastDocDate: meta.dateCol && lastRow[meta.dateCol] ? String(lastRow[meta.dateCol]) : currentCp?.lastDocDate || null,
          };
          const batchId = `${cfg.erp.agentId}_${entityType}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

          const res = await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/ingest', {
            branchId: serverConfig.branchId,
            batchId,
            entityType,
            mode,
            sourceDbName,
            records: rows,
            checkpoint: nextCheckpoint,
          });
          logLine(
            'INFO',
            `[${entityType}] ارسال ${rows.length} رکورد => درج: ${res.insertedCount}, بروزرسانی: ${res.updatedCount}, خطا: ${res.errorCount}`
          );
          const prevModIso = currentCp?.lastModDate || null;
          const prevSourceId = currentCp?.lastSourceId || null;
          currentCp = nextCheckpoint;
          if (isFinalBatch) break;
          // Guard against infinite loops on incremental mode when edited older rows do not advance checkpoint
          if (!isFullSweep && nextCheckpoint.lastModDate === prevModIso && nextCheckpoint.lastSourceId === prevSourceId) {
            break;
          }
        }
      } catch (entityErr) {
        logLine(
          'ERROR',
          `[${entityType}] خطا در همگام‌سازی این موجودیت (ادامه با سایر جدول‌ها): ${entityErr?.message || entityErr}`
        );
      }
    }

    // Clear manual sync flag if set
    if (serverConfig.forceSyncRequested) {
      await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
        sqlServerStatus: 'connected',
        sqlServerMessage: sqlMessage,
        clearForceSync: true,
      });
    }

    // 2) Historical date-range backfill if requested from ERP UI
    const bf = serverConfig.backfillRequest;
    if (bf && bf.status === 'pending' && bf.fromDate && bf.toDate) {
      logLine('INFO', `شروع دریافت تاریخی (Backfill) از ${bf.fromDate} تا ${bf.toDate}...`);
      await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
        sqlServerStatus: 'connected',
        sqlServerMessage: sqlMessage,
        backfillStatusUpdate: { status: 'running', message: 'در حال خواندن اسناد تاریخی...' },
      });
      try {
        let totalSent = 0;
        const failedEntities = [];
        const cappedEntities = [];
        const maxBackfillLoops = 2000;
        const targetTypes = (bf.entityTypes || DOCUMENT_ENTITIES).filter((t) => DOCUMENT_ENTITIES.includes(t));
        for (const entityType of targetTypes) {
          try {
            let afterPk = null;
            let loops = 0;
            let reachedEnd = false;
            while (loops < maxBackfillLoops) {
              loops++;
              const fetched = await queryEntityRecords(pool, entityType, null, {
                limit: batchSize,
                backfillFrom: bf.fromDate,
                backfillTo: bf.toDate,
                afterPk,
                mappedStockIds,
                mappedCashIds,
              });
              if (!fetched || !fetched.rows || fetched.rows.length === 0) {
                reachedEnd = true;
                break;
              }
              const { rows, meta, hasMore } = fetched;
              const batchId = `${cfg.erp.agentId}_bf_${entityType}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
              await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/ingest', {
                branchId: serverConfig.branchId,
                batchId,
                entityType,
                mode: 'backfill',
                sourceDbName,
                records: rows,
              });
              totalSent += rows.length;
              afterPk = rows[rows.length - 1][meta.pkCol];
              if (!hasMore) {
                reachedEnd = true;
                break;
              }
            }
            if (!reachedEnd) {
              cappedEntities.push(entityType);
              logLine('WARN', `[backfill:${entityType}] سقف ${maxBackfillLoops} دسته پر شد و ممکن است اسناد بیشتری باقی مانده باشد.`);
            }
          } catch (bfEntityErr) {
            failedEntities.push(`${entityType}: ${bfEntityErr?.message || bfEntityErr}`);
            logLine('ERROR', `[backfill:${entityType}] خطا در دریافت تاریخی این نوع سند: ${bfEntityErr?.message || bfEntityErr}`);
          }
        }
        const notes = [];
        if (cappedEntities.length > 0) notes.push(`سقف دسته برای ${cappedEntities.join(', ')} پر شد`);
        if (failedEntities.length > 0) notes.push(`خطا در ${failedEntities.join(' | ')}`);
        const allFailed = targetTypes.length > 0 && failedEntities.length >= targetTypes.length;
        await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
          sqlServerStatus: 'connected',
          sqlServerMessage: sqlMessage,
          backfillStatusUpdate: {
            status: allFailed ? 'failed' : 'completed',
            message: allFailed
              ? `خطا در دریافت تاریخی: ${failedEntities.join(' | ')}`
              : `دریافت تاریخی انجام شد (${totalSent} سند به staging ارسال گردید)${notes.length > 0 ? ` — ${notes.join('؛ ')}` : ''}.`,
          },
        });
        logLine('INFO', `دریافت تاریخی پایان یافت (${totalSent} سند)${notes.length > 0 ? ` | ${notes.join('; ')}` : ''}.`);
      } catch (bfErr) {
        await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
          sqlServerStatus: 'connected',
          sqlServerMessage: sqlMessage,
          backfillStatusUpdate: {
            status: 'failed',
            message: `خطا در دریافت تاریخی: ${bfErr?.message || bfErr}`,
          },
        });
        logLine('ERROR', `خطا در دریافت تاریخی: ${bfErr?.message || bfErr}`);
      }
    }
  } finally {
    await pool.close();
  }

  return {
    nextIntervalSec: Math.max(30, Number(serverConfig.syncIntervalSec || cfg.sync?.defaultIntervalSec || 120)),
    updatedAndExit: false,
  };
}

async function main() {
  checkPendingUpdateBootGuard();

  if (!fs.existsSync(CONFIG_PATH)) {
    console.error('❌ فایل config.json وجود ندارد. لطفاً ابتدا setup-wizard.bat را اجرا کنید.');
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  validateConfig(cfg);
  const secrets = loadEncryptedSecrets(__dirname);

  const runOnce = process.argv.includes('--once');
  const forceCliSelfUpdate = process.argv.includes('--self-update');

  if (!forceCliSelfUpdate) {
    acquireLock();
  }

  const cleanup = () => {
    logLine('INFO', 'توقف ایمن سرویس همگام‌سازی صندوق سپیدار...');
    if (!forceCliSelfUpdate) releaseLock();
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  if (!forceCliSelfUpdate) {
    process.on('exit', releaseLock);
  }

  const { host: logHost, instanceName: logInstance } = parseSqlServerTarget(cfg.sqlServer?.host, cfg.sqlServer?.instanceName);
  const logDb = resolveSourceDbName(cfg);
  const logServer = logInstance ? `${logHost}\\${logInstance}` : logHost;
  logLine(
    'INFO',
    `شروع عامل همگام‌سازی سپیدار v${AGENT_VERSION} (#${LOCAL_BUILD_HASH || 'dev'}) | Agent=${cfg.erp.agentId} | Branch=${cfg.erp.branchId} | Server=${logServer} | SourceDB=${logDb}`
  );

  while (true) {
    let nextIntervalSec = cfg.sync?.defaultIntervalSec || 120;
    try {
      const cycleResult = await runSyncCycle(cfg, secrets, { runOnce, forceCliSelfUpdate });
      if (cycleResult?.updatedAndExit) {
        if (!forceCliSelfUpdate) releaseLock();
        process.exit(UPDATE_RESTART_EXIT_CODE);
      }
      nextIntervalSec = cycleResult?.nextIntervalSec ?? nextIntervalSec;
    } catch (err) {
      logLine('ERROR', `خطای غیرمنتظره در چرخه همگام‌سازی: ${err?.message || err}`);
    }
    if (runOnce || forceCliSelfUpdate) break;
    await sleep(nextIntervalSec * 1000);
  }

  if (!forceCliSelfUpdate) releaseLock();
}

main().catch((err) => {
  const errMsg = `توقف به دلیل خطای بحرانی: ${err?.message || err}`;
  logLine('ERROR', errMsg);
  const pendingState = readJsonSafe(UPDATE_STATE_PATH);
  if (pendingState) {
    restoreFromUpdateBackup(pendingState, errMsg);
  }
  releaseLock();
  process.exit(1);
});
