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
const AGENT_VERSION = '1.2.0';
const DEFAULT_SQL_HOST = 'PC-5';
const DEFAULT_DB_NAME = 'Sepidar01';

// Hardcoded static allowlist of files eligible for remote update.
// NEVER includes config.json, secrets.dpapi.json, agent.lock, or logs/.
const UPDATABLE_FILES = ['agent.mjs', 'allowlist.mjs', 'dpapi.mjs', 'setup.mjs'];
const UPDATABLE_FILES_SET = new Set(UPDATABLE_FILES);

const MASTER_ENTITIES = ['item', 'party', 'bank', 'bank_account', 'pos', 'cash', 'stock', 'payment_type'];
const DOCUMENT_ENTITIES = ['sale_invoice', 'purchase_invoice', 'receipt', 'payment'];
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

async function fetchJsonWithRetry(cfg, apiKey, method, apiPath, body, maxRetries = 4) {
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
        // Do not retry deterministic 400/401/403 errors
        if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 426) {
          throw Object.assign(new Error(errMsg), { noRetry: true });
        }
        throw new Error(errMsg);
      }
      return json;
    } catch (err) {
      lastError = err;
      if (err?.noRetry || attempt >= maxRetries) throw err;
      const delayMs = Math.min(30000, 1500 * Math.pow(2, attempt));
      logLine('WARN', `تلاش مجدد (${attempt + 1}/${maxRetries}) پس از ${delayMs}ms: ${err.message}`);
      await sleep(delayMs);
      attempt++;
    }
  }
  throw lastError;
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
    requestTimeout: 45000,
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

async function fetchSettlementLinksForReceipts(pool, receiptIds) {
  const map = new Map();
  if (!receiptIds || receiptIds.length === 0) return map;
  const itemMeta = await resolveAllowedSelectColumns(pool, 'party_settlement_item');
  if (!itemMeta.exists || itemMeta.columns.length === 0) return map;
  const receiptFk = itemMeta.columns.find((c) => c.toLowerCase() === 'receiptref');
  if (!receiptFk) return map;

  const selectCols = itemMeta.columns.map((c) => `[${c}]`).join(', ');
  const numIds = receiptIds.map((x) => Number(x)).filter((n) => Number.isFinite(n));
  for (let i = 0; i < numIds.length; i += 100) {
    const slice = numIds.slice(i, i + 100);
    const req = pool.request();
    const placeholders = slice.map((id, idx) => {
      const p = `rid_${idx}`;
      req.input(p, sql.BigInt, id);
      return `@${p}`;
    });
    const res = await req.query(
      `SELECT ${selectCols} FROM [POS].[PartySettlementItem] WHERE [${receiptFk}] IN (${placeholders.join(', ')})`
    );
    for (const row of res.recordset || []) {
      const key = String(row[receiptFk]);
      const list = map.get(key) || [];
      list.push(sanitizeRowForTransport('party_settlement_item', row));
      map.set(key, list);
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
    req.input('fromDate', sql.NVarChar(30), options.backfillFrom);
    req.input('toDate', sql.NVarChar(30), `${options.backfillTo} 23:59:59`);
    whereClauses.push(`[${meta.dateCol}] >= @fromDate AND [${meta.dateCol}] <= @toDate`);
    if (options.afterPk) {
      req.input('afterPk', sql.BigInt, Number(options.afterPk));
      whereClauses.push(`[${meta.pkCol}] > @afterPk`);
    }
    orderBy = `[${meta.pkCol}] ASC`;
  } else if (entityType === 'party') {
    // Full POS.Party synchronization from the very beginning of the table regardless of fiscal period or date filters.
    // During an initial/full sweep (options.fullPartySweep or no checkpoint), iterate strictly by PK ASC so rows with
    // NULL LastModificationDate are never skipped. After full sweep completes, incremental runs pick up BOTH newly
    // added parties (PK > lastSourceId, even if LastModificationDate is NULL) AND modified parties (LastModificationDate > lastModDate).
    if (options.afterPk !== undefined && options.afterPk !== null && Number.isFinite(Number(options.afterPk))) {
      req.input('afterPk', sql.BigInt, Number(options.afterPk));
      whereClauses.push(`[${meta.pkCol}] > @afterPk`);
    } else if (checkpoint?.lastSourceId && Number.isFinite(Number(checkpoint.lastSourceId))) {
      req.input('lastPk', sql.BigInt, Number(checkpoint.lastSourceId));
      if (meta.modCol && checkpoint?.lastModDate) {
        req.input('lastMod', sql.DateTime2, new Date(checkpoint.lastModDate));
        whereClauses.push(
          `([${meta.pkCol}] > @lastPk OR ([${meta.modCol}] IS NOT NULL AND [${meta.modCol}] > @lastMod))`
        );
      } else {
        whereClauses.push(`[${meta.pkCol}] > @lastPk`);
      }
    }
    orderBy = `[${meta.pkCol}] ASC`;
  } else if (meta.modCol && checkpoint?.lastModDate) {
    req.input('lastMod', sql.DateTime2, new Date(checkpoint.lastModDate));
    if (checkpoint.lastSourceId && Number.isFinite(Number(checkpoint.lastSourceId))) {
      req.input('lastPk', sql.BigInt, Number(checkpoint.lastSourceId));
      whereClauses.push(
        `([${meta.modCol}] > @lastMod OR ([${meta.modCol}] = @lastMod AND [${meta.pkCol}] > @lastPk))`
      );
    } else {
      whereClauses.push(`[${meta.modCol}] >= @lastMod`);
    }
    orderBy = `[${meta.modCol}] ASC, [${meta.pkCol}] ASC`;
  } else if (checkpoint?.lastSourceId && Number.isFinite(Number(checkpoint.lastSourceId))) {
    req.input('lastPk', sql.BigInt, Number(checkpoint.lastSourceId));
    whereClauses.push(`[${meta.pkCol}] > @lastPk`);
    orderBy = `[${meta.pkCol}] ASC`;
  } else if (meta.modCol) {
    orderBy = `[${meta.modCol}] ASC, [${meta.pkCol}] ASC`;
  }

  // Enforce user-configured document start/end date (YYYY-MM-DD) for incremental/manual sync.
  // Master data tables (especially POS.Party) do not have dateCol and remain completely unfiltered by period/date.
  if (!options.backfillFrom && entityType !== 'party' && options.syncStartDate && meta.dateCol) {
    req.input('syncStartDate', sql.NVarChar(30), options.syncStartDate);
    whereClauses.push(`[${meta.dateCol}] >= @syncStartDate`);
  }
  if (!options.backfillFrom && entityType !== 'party' && options.syncEndDate && meta.dateCol) {
    req.input('syncEndDate', sql.NVarChar(30), `${options.syncEndDate} 23:59:59`);
    whereClauses.push(`[${meta.dateCol}] <= @syncEndDate`);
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
  const queryText = `SELECT TOP (${batchLimit}) ${selectCols} FROM [${meta.schema}].[${meta.table}] ${whereSql} ORDER BY ${orderBy}`;
  const res = await req.query(queryText);
  const rows = (res.recordset || []).map((r) => sanitizeRowForTransport(entityType, r));
  if (rows.length === 0) return [];

  const ids = rows.map((r) => r[meta.pkCol]).filter((x) => x !== undefined && x !== null);

  // Attach child rows cleanly per entity type
  if (entityType === 'party') {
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
      fetchSettlementLinksForReceipts(pool, ids),
    ]);
    for (const r of rows) {
      const k = String(r[meta.pkCol]);
      r.PosItems = posMap.get(k) || [];
      r.BankReceiptItems = bankMap.get(k) || [];
      r.Settlements = settleMap.get(k) || [];
    }
  } else if (entityType === 'payment') {
    // Runtime-inspected child tables (no guessed column names!)
    const [chequeMap, draftMap] = await Promise.all([
      fetchPaymentAuxChildrenRuntime(pool, 'PaymentChequeItem', ids),
      fetchPaymentAuxChildrenRuntime(pool, 'PaymentDraftItem', ids),
    ]);
    for (const r of rows) {
      const k = String(r[meta.pkCol]);
      const cheques = chequeMap.get(k) || [];
      const drafts = draftMap.get(k) || [];
      r.ChequeItems = cheques;
      r.DraftItems = drafts;
      if (cheques.length > 0 || drafts.length > 0) {
        r.HasUnverifiedAuxItems = true;
      }
    }
  }

  return { rows, meta };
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

    // 1) Incremental sync across all allowlisted entities
    for (const entityType of ALL_ENTITIES) {
      let currentCp = checkpointByEntity.get(entityType) || null;
      const isPartyFullSweep = entityType === 'party' && !currentCp?.lastSourceId;
      let partyCursorPk = isPartyFullSweep ? 0 : null;
      let partyMaxModMs = currentCp?.lastModDate ? new Date(currentCp.lastModDate).getTime() : 0;
      if (!Number.isFinite(partyMaxModMs)) partyMaxModMs = 0;
      let partyMaxPk = currentCp?.lastSourceId && Number.isFinite(Number(currentCp.lastSourceId))
        ? Number(currentCp.lastSourceId)
        : 0;
      const maxLoops = entityType === 'party' ? 500 : 25;
      let loops = 0;
      while (loops < maxLoops) {
        loops++;
        const fetched = await queryEntityRecords(pool, entityType, currentCp, {
          limit: batchSize,
          afterPk: isPartyFullSweep && partyCursorPk > 0 ? partyCursorPk : undefined,
          mappedStockIds,
          mappedCashIds,
          syncStartDate: DOCUMENT_ENTITIES.includes(entityType) ? effectiveSyncStartDate : null,
          syncEndDate: DOCUMENT_ENTITIES.includes(entityType) ? effectiveSyncEndDate : null,
        });
        if (!fetched || !fetched.rows || fetched.rows.length === 0) break;

        const { rows, meta } = fetched;
        const lastRow = rows[rows.length - 1];
        let nextCheckpoint;
        if (entityType === 'party') {
          for (const r of rows) {
            const pkNum = Number(r[meta.pkCol]);
            if (Number.isFinite(pkNum) && pkNum > partyMaxPk) partyMaxPk = pkNum;
            if (meta.modCol && r[meta.modCol]) {
              const ms = new Date(r[meta.modCol]).getTime();
              if (Number.isFinite(ms) && ms > partyMaxModMs) partyMaxModMs = ms;
            }
          }
          const lastPkNum = Number(lastRow[meta.pkCol]);
          if (isPartyFullSweep && Number.isFinite(lastPkNum)) {
            partyCursorPk = lastPkNum;
          }
          nextCheckpoint = {
            lastModDate: partyMaxModMs > 0 ? new Date(partyMaxModMs).toISOString() : currentCp?.lastModDate || null,
            lastSourceId: partyMaxPk > 0 ? String(partyMaxPk) : currentCp?.lastSourceId || null,
            lastDocDate: null,
          };
        } else {
          nextCheckpoint = {
            lastModDate: meta.modCol && lastRow[meta.modCol] ? String(lastRow[meta.modCol]) : currentCp?.lastModDate || null,
            lastSourceId: lastRow[meta.pkCol] !== undefined ? String(lastRow[meta.pkCol]) : currentCp?.lastSourceId || null,
            lastDocDate: meta.dateCol && lastRow[meta.dateCol] ? String(lastRow[meta.dateCol]) : currentCp?.lastDocDate || null,
          };
        }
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
        currentCp = nextCheckpoint;
        if (rows.length < batchSize) break;
        // On incremental party mode (when not in full sweep), break if query returned only edited older rows so we don't loop infinitely
        if (entityType === 'party' && !isPartyFullSweep) {
          const prevModIso = checkpointByEntity.get(entityType)?.lastModDate || null;
          if (nextCheckpoint.lastModDate === prevModIso && rows.every((r) => Number(r[meta.pkCol]) <= partyMaxPk)) {
            break;
          }
        }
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
        const targetTypes = (bf.entityTypes || DOCUMENT_ENTITIES).filter((t) => DOCUMENT_ENTITIES.includes(t));
        for (const entityType of targetTypes) {
          let afterPk = null;
          let loops = 0;
          while (loops < 100) {
            loops++;
            const fetched = await queryEntityRecords(pool, entityType, null, {
              limit: batchSize,
              backfillFrom: bf.fromDate,
              backfillTo: bf.toDate,
              afterPk,
              mappedStockIds,
              mappedCashIds,
            });
            if (!fetched || !fetched.rows || fetched.rows.length === 0) break;
            const { rows, meta } = fetched;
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
            if (rows.length < batchSize) break;
          }
        }
        await fetchJsonWithRetry(cfg, secrets.erpApiKey, 'POST', '/api/sepidar-agent/heartbeat', {
          sqlServerStatus: 'connected',
          sqlServerMessage: sqlMessage,
          backfillStatusUpdate: {
            status: 'completed',
            message: `دریافت تاریخی با موفقیت انجام شد (${totalSent} سند به staging ارسال گردید).`,
          },
        });
        logLine('INFO', `دریافت تاریخی تکمیل شد (${totalSent} سند).`);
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
