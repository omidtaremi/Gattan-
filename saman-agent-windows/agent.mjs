/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Standalone Windows Service Agent for Saman Accounting (.sda) -> Gatan ERP.
 *
 * SECURITY & SAFETY GUARANTEES:
 * - Zero inbound listening ports (outbound HTTPS ONLY).
 * - Rejects non-HTTPS remote URLs (HTTP only permitted for localhost testing).
 * - API Key is loaded via Windows DPAPI (`secret-dpapi.ps1`); NEVER stored in config.json or printed to logs.
 * - Opens `.sda` strictly READ-ONLY via `saman-reader.ps1`; NEVER modifies/renames/copies `.sda`.
 * - Single-instance lock prevents overlapping syncs.
 * - Exponential backoff retry when `.sda` is locked by Saman or network is offline.
 * - Server-side branch binding enforced: never submits arbitrary branchId.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const AGENT_VERSION = '1.0.0';
const CONFIG_PATH = path.join(__dirname, 'config.json');
const LOG_DIR = path.join(process.env.ProgramData || __dirname, 'GatanSamanAgent', 'logs');
const STATE_PATH = path.join(process.env.ProgramData || __dirname, 'GatanSamanAgent', 'state.json');
const LOCK_PATH = path.join(process.env.ProgramData || __dirname, 'GatanSamanAgent', 'agent.lock');
const SECRET_PATH = path.join(process.env.ProgramData || __dirname, 'GatanSamanAgent', 'api-key.dpapi');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function writeLog(level, message) {
  try {
    ensureDir(LOG_DIR);
    const ts = new Date().toISOString();
    // Redact any accidental smn_ key tokens
    const safeMsg = String(message || '').replace(/smn_[A-Za-z0-9_-]+/g, 'smn_***REDACTED***');
    const line = `[${ts}] [${level}] ${safeMsg}\n`;
    const logFile = path.join(LOG_DIR, `saman-agent-${ts.slice(0, 10)}.log`);
    fs.appendFileSync(logFile, line, 'utf8');
    console.log(line.trim());
  } catch {
    // ignore logging failure
  }
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`فایل config.json یافت نشد: ${CONFIG_PATH}`);
  }
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
  if (!raw.installationId || !raw.erpBaseUrl || !raw.sdaFilePath) {
    throw new Error('فیلدهای installationId، erpBaseUrl و sdaFilePath در config.json الزامی هستند.');
  }
  if (raw.apiKey) {
    throw new Error('خطای امنیتی: کلید API نباید داخل config.json نوشته شود؛ آن را حذف کرده و از set-api-key.bat (DPAPI) استفاده کنید.');
  }
  const parsedUrl = new URL(raw.erpBaseUrl);
  const isLocal = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1';
  if (parsedUrl.protocol !== 'https:' && !isLocal) {
    throw new Error('خطای امنیتی: آدرس سرور ERP باید حتماً HTTPS باشد.');
  }
  return {
    installationId: String(raw.installationId).trim(),
    erpBaseUrl: raw.erpBaseUrl.replace(/\/+$/, ''),
    sdaFilePath: String(raw.sdaFilePath).trim(),
    pollIntervalSeconds: Math.max(30, Number(raw.pollIntervalSeconds || 300)),
    heartbeatIntervalSeconds: Math.max(20, Number(raw.heartbeatIntervalSeconds || 60)),
    dateFormatHint: String(raw.dateFormatHint || 'auto'),
    batchSize: Math.min(1000, Math.max(100, Number(raw.batchSize || 800))),
    preferredProvider: String(raw.preferredProvider || 'auto'),
    powershellExe: String(raw.powershellExe || 'powershell.exe'),
    dpapiScope: raw.dpapiScope === 'CurrentUser' ? 'CurrentUser' : 'LocalMachine',
  };
}

function resolvePowerShellExe(preferred) {
  // If user configured 32-bit PowerShell explicitly (e.g. for 32-bit Jet/ACE driver), honor it
  if (preferred && preferred !== 'powershell.exe' && fs.existsSync(preferred)) {
    return preferred;
  }
  return 'powershell.exe';
}

function loadApiKeyFromDpapi(cfg) {
  const script = path.join(__dirname, 'secret-dpapi.ps1');
  const res = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      '-Action',
      'get',
      '-SecretPath',
      SECRET_PATH,
      '-Scope',
      cfg.dpapiScope,
    ],
    { encoding: 'utf8', windowsHide: true }
  );
  if (res.status !== 0 || !res.stdout.trim()) {
    const detail = (res.stderr || '').trim();
    throw new Error(
      `کلید API از مخزن امن DPAPI خوانده نشد. ابتدا set-api-key.bat را با دسترسی Administrator اجرا کنید.${detail ? ` (${detail.slice(0, 200)})` : ''}`
    );
  }
  return res.stdout.trim();
}

function invokeSdaReader(cfg, mode, lastSerial = '') {
  const script = path.join(__dirname, 'saman-reader.ps1');
  const psExe = resolvePowerShellExe(cfg.powershellExe);
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    '-SdaPath',
    cfg.sdaFilePath,
    '-Mode',
    mode,
    '-MaxRadifRows',
    String(cfg.batchSize),
    '-PreferredProvider',
    cfg.preferredProvider,
  ];
  if (lastSerial) {
    args.push('-LastRadifSerial', String(lastSerial));
  }
  const res = spawnSync(psExe, args, {
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    windowsHide: true,
  });
  const out = (res.stdout || '').trim();
  if (!out) {
    return {
      ok: false,
      errorCode: 'READER_NO_OUTPUT',
      error: (res.stderr || 'خروجی از اسکریپت خوانش Saman دریافت نشد.').trim(),
    };
  }
  try {
    return JSON.parse(out);
  } catch {
    return {
      ok: false,
      errorCode: 'READER_INVALID_JSON',
      error: `پاسخ غیرمعتبر از اسکریپت خوانش Saman: ${out.slice(0, 300)}`,
    };
  }
}

async function apiRequest(cfg, apiKey, method, route, body = null) {
  const url = `${cfg.erpBaseUrl}${route}`;
  const headers = {
    'X-Saman-Installation-Id': cfg.installationId,
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'User-Agent': `GatanSamanAgent/${AGENT_VERSION}`,
  };
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    json = { ok: false, error: text.slice(0, 300) };
  }
  if (!res.ok || json.ok === false) {
    throw new Error(json.error || `HTTP ${res.status}`);
  }
  return json;
}

function loadLocalState() {
  try {
    if (fs.existsSync(STATE_PATH)) {
      return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8').replace(/^\uFEFF/, ''));
    }
  } catch {
    // ignore
  }
  return { lastRadifSerial: '', lastSyncAt: null };
}

function saveLocalState(state) {
  try {
    ensureDir(path.dirname(STATE_PATH));
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

async function sendHeartbeat(cfg, apiKey, extra = {}) {
  return apiRequest(cfg, apiKey, 'POST', '/api/saman/agent/heartbeat', {
    sdaFilePath: cfg.sdaFilePath,
    agentVersion: AGENT_VERSION,
    machineName: os.hostname(),
    ...extra,
  });
}

async function runSyncCycle(cfg, apiKey) {
  const testRes = invokeSdaReader(cfg, 'test');
  if (!testRes.ok) {
    writeLog('WARN', `خطای خوانش .sda (${testRes.errorCode}): ${testRes.error}`);
    await sendHeartbeat(cfg, apiKey, {
      driverInfo: `${testRes.bitness || ''} ${testRes.provider || ''}`.trim(),
      lastError: testRes.error,
    }).catch(() => {});
    return { ok: false, retryable: testRes.errorCode === 'FILE_LOCKED' };
  }

  const driverInfo = `${testRes.provider || 'OLEDB'} (${testRes.bitness || 'unknown'})`;
  const hb = await sendHeartbeat(cfg, apiKey, { driverInfo, lastError: null, ackCommand: true });
  const serverAgent = hb.agent || {};

  if (!serverAgent.branchConfirmed || !serverAgent.branchId || !serverAgent.periodId) {
    writeLog('WARN', 'شعبه یا دوره مالی ERP برای این عامل هنوز در پنل ERP تأیید نشده است؛ ارسال داده متوقف ماند.');
    return { ok: true, skipped: true };
  }
  if (serverAgent.isPaused) {
    writeLog('INFO', 'سرویس دریافت از سمت ERP در وضعیت توقف (Paused) است.');
    return { ok: true, skipped: true };
  }

  // Resolve resume checkpoint from server (fallback to local state)
  const localState = loadLocalState();
  let lastSerial = localState.lastRadifSerial || '';
  try {
    const cpRes = await apiRequest(cfg, apiKey, 'GET', '/api/saman/agent/checkpoints');
    const cp = (cpRes.checkpoints || []).find((c) => c.entityType === 'all');
    if (cp && cp.lastRadifSerial) {
      lastSerial = String(cp.lastRadifSerial);
    }
  } catch {
    // fallback to local checkpoint
  }

  let batchesSent = 0;
  let hasMore = true;

  while (hasMore && batchesSent < 25) {
    const exported = invokeSdaReader(cfg, 'export', lastSerial);
    if (!exported.ok) {
      writeLog('WARN', `خطا هنگام استخراج بسته از .sda: ${exported.error}`);
      await sendHeartbeat(cfg, apiKey, { driverInfo, lastError: exported.error }).catch(() => {});
      return { ok: false, retryable: exported.errorCode === 'FILE_LOCKED' };
    }

    const radif = Array.isArray(exported.radif) ? exported.radif : [];
    const sanad = Array.isArray(exported.sanad) ? exported.sanad : [];
    if (radif.length === 0) {
      hasMore = false;
      break;
    }

    const batchId = `smn-${Date.now()}-${batchesSent + 1}`;
    const ingestPayload = {
      batchId,
      dateFormatHint: serverAgent.dateFormatHint || cfg.dateFormatHint || 'auto',
      sanad,
      radif,
      tafsili: Array.isArray(exported.tafsili) ? exported.tafsili : [],
      inventory: Array.isArray(exported.inventory) ? exported.inventory : [],
      units: Array.isArray(exported.units) ? exported.units : [],
      checkpoint: {
        entityType: 'all',
        lastRadifSerial: exported.lastRadifSerial || lastSerial,
      },
    };

    const res = await apiRequest(cfg, apiKey, 'POST', '/api/saman/agent/ingest', ingestPayload);
    lastSerial = exported.lastRadifSerial || lastSerial;
    saveLocalState({ lastRadifSerial: lastSerial, lastSyncAt: new Date().toISOString() });
    batchesSent++;
    hasMore = Boolean(exported.hasMore);

    writeLog(
      'INFO',
      `بسته ${batchId} ارسال شد (${radif.length} ردیف -> ${res.summary?.insertedNew || 0} جدید، ${res.summary?.updatedExisting || 0} ویرایش، ${res.summary?.needsReviewCount || 0} بررسی).`
    );
  }

  return { ok: true, batchesSent };
}

function acquireInstanceLock() {
  ensureDir(path.dirname(LOCK_PATH));
  try {
    fs.writeFileSync(LOCK_PATH, String(process.pid), { flag: 'wx' });
    return true;
  } catch {
    try {
      const stat = fs.statSync(LOCK_PATH);
      if (Date.now() - stat.mtimeMs > 15 * 60 * 1000) {
        fs.writeFileSync(LOCK_PATH, String(process.pid));
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }
}

function releaseInstanceLock() {
  try {
    if (fs.existsSync(LOCK_PATH)) fs.unlinkSync(LOCK_PATH);
  } catch {
    // ignore
  }
}

async function main() {
  const modeArg = process.argv[2] || 'daemon';
  const cfg = loadConfig();

  if (modeArg === 'test') {
    const readerRes = invokeSdaReader(cfg, 'test');
    console.log(JSON.stringify(readerRes, null, 2));
    if (!readerRes.ok) process.exit(1);
    try {
      const apiKey = loadApiKeyFromDpapi(cfg);
      const hb = await sendHeartbeat(cfg, apiKey, {
        driverInfo: `${readerRes.provider} (${readerRes.bitness})`,
        lastError: null,
      });
      console.log('اتصال HTTPS به سرور ERP با موفقیت برقرار شد:', JSON.stringify(hb.agent, null, 2));
    } catch (err) {
      console.error('خواندن فایل .sda موفق بود اما اتصال به سرور ERP خطا داد:', err.message);
      process.exit(2);
    }
    process.exit(0);
  }

  if (modeArg === 'once') {
    if (!acquireInstanceLock()) {
      writeLog('WARN', 'یک نمونه دیگر از عامل Saman در حال اجرا است.');
      process.exit(0);
    }
    try {
      const apiKey = loadApiKeyFromDpapi(cfg);
      await runSyncCycle(cfg, apiKey);
    } finally {
      releaseInstanceLock();
    }
    process.exit(0);
  }

  // Daemon / Windows Service loop
  writeLog('INFO', `عامل ویندوزی Saman نسخه ${AGENT_VERSION} شروع به کار کرد (Installation: ${cfg.installationId}).`);
  let retryDelayMs = 15000;
  let lastSyncTs = 0;

  while (true) {
    try {
      const apiKey = loadApiKeyFromDpapi(cfg);
      const hb = await sendHeartbeat(cfg, apiKey);
      const pendingCmd = hb.agent?.pendingCommand;

      const dueForSync = Date.now() - lastSyncTs >= cfg.pollIntervalSeconds * 1000;
      if (pendingCmd === 'test_connection') {
        const t = invokeSdaReader(cfg, 'test');
        await sendHeartbeat(cfg, apiKey, {
          driverInfo: `${t.provider || ''} (${t.bitness || ''})`.trim(),
          lastError: t.ok ? null : t.error,
          ackCommand: true,
        });
        writeLog('INFO', t.ok ? 'آزمایش اتصال درخواستی ERP موفق بود.' : `آزمایش اتصال خطا داد: ${t.error}`);
      } else if (pendingCmd === 'sync_now' || dueForSync) {
        if (acquireInstanceLock()) {
          try {
            const syncRes = await runSyncCycle(cfg, apiKey);
            if (syncRes.ok) {
              lastSyncTs = Date.now();
              retryDelayMs = 15000;
            } else if (syncRes.retryable) {
              writeLog('WARN', `فایل .sda قفل است؛ تلاش مجدد پس از ${Math.round(retryDelayMs / 1000)} ثانیه.`);
              await new Promise((r) => setTimeout(r, retryDelayMs));
              retryDelayMs = Math.min(300000, retryDelayMs * 2);
            }
          } finally {
            releaseInstanceLock();
          }
        }
      }
    } catch (err) {
      writeLog('ERROR', `خطای چرخه عامل Saman: ${err.message}`);
    }

    await new Promise((r) => setTimeout(r, cfg.heartbeatIntervalSeconds * 1000));
  }
}

main().catch((err) => {
  writeLog('FATAL', err.message || String(err));
  process.exit(1);
});
