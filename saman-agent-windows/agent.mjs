/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Standalone Windows Service Agent for Saman Accounting (.sda) -> Gatan ERP.
 *
 * SECURITY & SAFETY GUARANTEES:
 * - Zero inbound listening ports (outbound HTTPS ONLY).
 * - Rejects non-HTTPS remote URLs (HTTP only permitted for localhost testing).
 * - API Key is stored encrypted via Windows DPAPI (`secrets.dpapi.json` in agent folder,
 *   with backward-compatible fallback to legacy `%ProgramData%\GatanSamanAgent\api-key.dpapi`);
 *   NEVER stored in config.json or printed to logs.
 * - Opens `.sda` strictly READ-ONLY via `saman-reader.ps1`; NEVER modifies/renames/copies `.sda`.
 * - Single-instance lock prevents overlapping syncs.
 * - Remote SHA-256 verified self-update with automatic rollback and fast exit code 42 restart.
 * - Server-side branch binding enforced: never submits arbitrary branchId.
 */

import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEncryptedSamanSecrets } from './dpapi.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const AGENT_VERSION = '1.4.4';
const UPDATABLE_FILES = ['agent.mjs', 'dpapi.mjs', 'setup.mjs', 'saman-reader.ps1', 'secret-dpapi.ps1'];
const CONFIG_PATH = path.join(__dirname, 'config.json');
const LOG_DIR = path.join(__dirname, 'logs');
const STATE_PATH = path.join(__dirname, 'state.json');
const LOCK_PATH = path.join(__dirname, 'agent.lock');
const DAEMON_LOCK_PATH = path.join(__dirname, 'daemon.lock');
const LEGACY_SECRET_PATH = path.join(process.env.ProgramData || __dirname, 'GatanSamanAgent', 'api-key.dpapi');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function writeLog(level, message) {
  try {
    ensureDir(LOG_DIR);
    const ts = new Date().toISOString();
    const safeMsg = String(message || '').replace(/smn_[A-Za-z0-9_-]+/g, 'smn_***REDACTED***');
    const line = `[${ts}] [${level}] ${safeMsg}\n`;
    const logFile = path.join(LOG_DIR, `saman-agent-${ts.slice(0, 10)}.log`);
    fs.appendFileSync(logFile, line, 'utf8');
    console.log(line.trim());
  } catch {
    // ignore logging failure
  }
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function normalizeForHash(filename, rawText) {
  const clean = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  return clean;
}

function computeLocalBuildHash() {
  try {
    const entries = [];
    for (const name of UPDATABLE_FILES) {
      const fullPath = path.join(__dirname, name);
      if (!fs.existsSync(fullPath)) return null;
      const content = normalizeForHash(name, fs.readFileSync(fullPath, 'utf8'));
      entries.push({ name, sha256: sha256Text(content) });
    }
    const canonical = entries
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => `${e.name}:${e.sha256}`)
      .join('\n');
    return sha256Text(canonical).slice(0, 12);
  } catch {
    return null;
  }
}

const LOCAL_BUILD_HASH = computeLocalBuildHash();

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`فایل config.json یافت نشد: ${CONFIG_PATH} — لطفاً ابتدا setup-wizard.bat را اجرا کنید.`);
  }
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
  if (!raw.installationId || !raw.erpBaseUrl || !raw.sdaFilePath) {
    throw new Error('فیلدهای installationId، erpBaseUrl و sdaFilePath در config.json الزامی هستند.');
  }
  if (raw.apiKey) {
    throw new Error('خطای امنیتی: کلید API نباید داخل config.json نوشته شود؛ آن را حذف کرده و از setup-wizard.bat (DPAPI) استفاده کنید.');
  }
  const rawUrl = String(raw.erpBaseUrl).trim();
  const parsedUrl = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  const isLocal = parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1';
  if (parsedUrl.protocol !== 'https:' && !isLocal) {
    throw new Error('خطای امنیتی: آدرس سرور ERP باید حتماً HTTPS باشد.');
  }
  return {
    installationId: String(raw.installationId).trim(),
    erpBaseUrl: parsedUrl.origin,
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
  if (preferred && preferred !== 'powershell.exe' && fs.existsSync(preferred)) {
    return preferred;
  }
  return 'powershell.exe';
}

function loadApiKeyFromDpapi(cfg) {
  // 1) Primary per-folder secrets.dpapi.json (created by setup-wizard.bat / set-api-key.bat)
  const localSecrets = loadEncryptedSamanSecrets(__dirname);
  if (localSecrets?.erpApiKey) {
    return localSecrets.erpApiKey;
  }

  // 2) Legacy fallback: %ProgramData%\GatanSamanAgent\api-key.dpapi
  const script = path.join(__dirname, 'secret-dpapi.ps1');
  if (fs.existsSync(LEGACY_SECRET_PATH) && fs.existsSync(script)) {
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
        LEGACY_SECRET_PATH,
        '-Scope',
        cfg.dpapiScope,
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    if (res.status === 0 && res.stdout.trim()) {
      return res.stdout.trim();
    }
  }

  throw new Error(
    'کلید API از مخزن امن DPAPI خوانده نشد. لطفاً setup-wizard.bat یا set-api-key.bat را اجرا کنید.'
  );
}

function invokeSdaReader(cfg, mode, lastSerial = '', extra = {}) {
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
  if (extra.syncStartDate) {
    args.push('-SyncStartDate', String(extra.syncStartDate));
  }
  if (extra.syncEndDate) {
    args.push('-SyncEndDate', String(extra.syncEndDate));
  }
  if (extra.includeReferenceTables) {
    args.push('-IncludeReferenceTables');
  }
  if (extra.onlyReferenceTables) {
    args.push('-OnlyReferenceTables');
  }
  if (extra.categoryFilterFile) {
    args.push('-CategoryFilterFile', String(extra.categoryFilterFile));
  }
  if (extra.maxRadifRows) {
    const idx = args.indexOf('-MaxRadifRows');
    if (idx >= 0 && idx + 1 < args.length) {
      args[idx + 1] = String(extra.maxRadifRows);
    }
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
    Accept: 'application/json',
    'X-Saman-Installation-Id': cfg.installationId,
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'User-Agent': `GatanSamanAgent/${AGENT_VERSION}`,
  };
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(120000),
    });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'پاسخ سرور بیش از ۱۲۰ ثانیه طول کشید (Timeout).' : err?.message || String(err);
    throw new Error(`خطای ارتباط با سرور ERP در ${route}: ${reason}`);
  }
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch {
    const looksHtml = /<!doctype\s+html|<html[\s>]/i.test(text);
    json = {
      ok: false,
      error: looksHtml
        ? `سرور به جای JSON صفحه HTML برگرداند (HTTP ${res.status}). بررسی کنید آدرس erpBaseUrl بدون /erp باشد.`
        : text.slice(0, 260),
    };
  }
  if (!res.ok || json.ok === false) {
    if (res.status === 401) {
      throw new Error(
        `${json.error || 'شناسه نصب یا کلید API عامل Saman نامعتبر است.'} [Installation: ${cfg.installationId} | KeyPrefix: ${apiKey.slice(0, 10)}...] — لطفاً setup-wizard.bat را اجرا کرده و کلید جدید (چرخش کلید در ERP) را ثبت کنید.`
      );
    }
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
    agentBuildHash: LOCAL_BUILD_HASH,
    machineName: os.hostname(),
    ...extra,
  });
}

async function performSelfUpdate(cfg, apiKey, force = false) {
  const manifestRes = await apiRequest(cfg, apiKey, 'GET', '/api/saman/agent/release/manifest');
  const manifest = manifestRes.release;
  if (!manifest || !manifest.buildHash) {
    writeLog('WARN', 'مانیفست به‌روزرسانی از سرور دریافت نشد.');
    return false;
  }
  if (!force && LOCAL_BUILD_HASH && manifest.buildHash === LOCAL_BUILD_HASH) {
    writeLog('INFO', `عامل Saman به‌روز است (v${AGENT_VERSION} #${LOCAL_BUILD_HASH}).`);
    return false;
  }

  writeLog('INFO', `در حال دریافت نسخه جدید عامل Saman (v${manifest.version} #${manifest.buildHash})...`);
  await sendHeartbeat(cfg, apiKey, {
    lastUpdateStatus: 'downloading',
    lastUpdateMessage: `در حال دریافت بسته v${manifest.version} (#${manifest.buildHash})...`,
  }).catch(() => {});

  const bundleRes = await apiRequest(cfg, apiKey, 'GET', '/api/saman/agent/release/bundle');
  const bundle = bundleRes.release;
  if (!bundle || !Array.isArray(bundle.files) || bundle.files.length === 0) {
    throw new Error('بسته به‌روزرسانی معتبر از سرور دریافت نشد.');
  }

  const allowedSet = new Set(UPDATABLE_FILES);
  const backups = new Map();
  const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

  try {
    // 1) Verify every file SHA-256 before touching disk
    for (const file of bundle.files) {
      if (!allowedSet.has(file.name)) {
        throw new Error(`فایل غیرمجاز در بسته به‌روزرسانی: ${file.name}`);
      }
      const normContent = normalizeForHash(file.name, String(file.content || ''));
      const actualHash = sha256Text(normContent);
      if (actualHash !== file.sha256) {
        throw new Error(`عدم تطابق امضای SHA-256 برای فایل ${file.name}`);
      }
    }

    // 2) Backup existing files
    for (const file of bundle.files) {
      const target = path.join(__dirname, file.name);
      if (fs.existsSync(target)) {
        backups.set(file.name, fs.readFileSync(target));
      }
    }

    // 3) Atomically write verified files (preserve UTF-8 BOM + CRLF on .ps1 for PowerShell 5.1)
    for (const file of bundle.files) {
      const target = path.join(__dirname, file.name);
      const tmpPath = `${target}.tmp.${Date.now()}`;
      let outBuf;
      if (file.name.endsWith('.ps1')) {
        const clean = String(file.content || '').replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n');
        outBuf = Buffer.concat([UTF8_BOM, Buffer.from(clean, 'utf8')]);
      } else {
        outBuf = Buffer.from(String(file.content || '').replace(/^\uFEFF/, ''), 'utf8');
      }
      fs.writeFileSync(tmpPath, outBuf);
      fs.renameSync(tmpPath, target);
    }

    // Reset local sync checkpoint so the restarted agent cleanly re-syncs all 6 raw tables after upgrade
    saveLocalState({ lastLedgerRadifSerial: '', lastSyncAt: null });

    // Report restarting with current LOCAL_BUILD_HASH (not bundle.buildHash) so the server wipes
    // raw tables exactly ONCE when the newly booted process reports the new version & hash.
    for (let ackTry = 0; ackTry < 2; ackTry++) {
      try {
        await sendHeartbeat(cfg, apiKey, {
          lastUpdateStatus: 'restarting',
          lastUpdateMessage: `نسخه v${bundle.version} (#${bundle.buildHash}) با تأیید SHA-256 نصب شد؛ در حال راه‌اندازی مجدد و همگام‌سازی کامل.`,
          ackCommand: true,
        });
        break;
      } catch {
        if (ackTry === 0) await new Promise((r) => setTimeout(r, 1500));
      }
    }

    writeLog('INFO', `به‌روزرسانی به v${bundle.version} (#${bundle.buildHash}) با موفقیت انجام شد. خروج با کد 42 برای راه‌اندازی مجدد.`);
    return true;
  } catch (err) {
    // Automatic rollback
    for (const [name, originalBuf] of backups.entries()) {
      try {
        fs.writeFileSync(path.join(__dirname, name), originalBuf);
      } catch {
        // ignore rollback error
      }
    }
    const errMsg = err?.message || String(err);
    writeLog('ERROR', `به‌روزرسانی ناموفق بود و نسخه قبلی بازیابی شد: ${errMsg}`);
    await sendHeartbeat(cfg, apiKey, {
      lastUpdateStatus: 'rolled_back',
      lastUpdateMessage: `خطا در به‌روزرسانی و بازگشت خودکار: ${errMsg.slice(0, 220)}`,
      ackCommand: true,
    }).catch(() => {});
    throw err;
  }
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
  const hb = await sendHeartbeat(cfg, apiKey, { driverInfo, ackCommand: true });
  const serverAgent = hb.agent || {};

  if (!serverAgent.branchConfirmed || !serverAgent.branchId || !serverAgent.periodId) {
    writeLog('WARN', 'شعبه یا دوره مالی ERP برای این عامل هنوز در پنل ERP تأیید نشده است؛ ارسال داده متوقف ماند.');
    return { ok: true, skipped: true };
  }
  if (serverAgent.isPaused) {
    writeLog('INFO', 'سرویس دریافت از سمت ERP در وضعیت توقف (Paused) است.');
    return { ok: true, skipped: true };
  }

  // Helper: split a ledger page along voucher (sanad.Code) boundaries so no voucher is ever cut in half
  // and no HTTP POST exceeds safe limits even when sibling expansion pulls many lines.
  const splitLedgerByVoucher = (sanadArr, radifArr, maxSanad = 1200, maxRadif = 3500) => {
    if (sanadArr.length <= maxSanad && radifArr.length <= maxRadif) {
      return [{ sanad: sanadArr, radif: radifArr }];
    }
    const radifByCode = new Map();
    const orderCodes = [];
    for (const r of radifArr) {
      const code = String(r?.Code ?? r?.code ?? '').trim();
      if (!code) continue;
      if (!radifByCode.has(code)) {
        radifByCode.set(code, []);
        orderCodes.push(code);
      }
      radifByCode.get(code).push(r);
    }
    const sanadByCode = new Map();
    for (const s of sanadArr) {
      const code = String(s?.Code ?? s?.code ?? '').trim();
      if (code) sanadByCode.set(code, s);
    }
    const chunks = [];
    let curSanad = [];
    let curRadif = [];
    for (const code of orderCodes) {
      const rows = radifByCode.get(code) || [];
      const header = sanadByCode.get(code);
      const wouldExceed =
        curRadif.length > 0 && (curSanad.length + 1 > maxSanad || curRadif.length + rows.length > maxRadif);
      if (wouldExceed) {
        chunks.push({ sanad: curSanad, radif: curRadif });
        curSanad = [];
        curRadif = [];
      }
      if (header) curSanad.push(header);
      for (const rr of rows) curRadif.push(rr);
    }
    if (curRadif.length > 0 || curSanad.length > 0) {
      chunks.push({ sanad: curSanad, radif: curRadif });
    }
    return chunks.length > 0 ? chunks : [{ sanad: sanadArr, radif: radifArr }];
  };

  try {
    // ==================== UNIFIED FULL LEDGER SYNC (kol, moin, tafsili, personel, sanad, radif) ====================
    const localState = loadLocalState();
    const syncStartDate = serverAgent.syncStartDate || serverAgent.periodStartDate || '';
    const syncEndDate = serverAgent.periodEndDate || '';
    let lastLedgerSerial = localState.lastLedgerRadifSerial || '';
    try {
      const cpRes = await apiRequest(cfg, apiKey, 'GET', '/api/saman/agent/checkpoints');
      if (cpRes && cpRes.ok !== false && Array.isArray(cpRes.checkpoints)) {
        const lcp = cpRes.checkpoints.find((c) => c.entityType === 'ledger_radif');
        if (lcp && lcp.lastRadifSerial) {
          lastLedgerSerial = String(lcp.lastRadifSerial);
        } else {
          if (lastLedgerSerial) {
            writeLog('INFO', 'Checkpoint جداول خام در سمت سرور بازنشانی شده است؛ ارسال مجدد کامل ۶ جدول سامان آغاز می‌شود.');
          }
          lastLedgerSerial = '';
          saveLocalState({ lastLedgerRadifSerial: '', lastSyncAt: localState.lastSyncAt || null });
        }
      }
    } catch {
      // fallback to local checkpoint only on transient network error
    }

    let ledgerBatchesSent = 0;

    // Step 1: Send reference tables (kol, moin, tafsili, personel) in a dedicated lightweight request first
    const refExport = invokeSdaReader(cfg, 'export-ledger', lastLedgerSerial, {
      syncStartDate,
      syncEndDate,
      includeReferenceTables: true,
      onlyReferenceTables: true,
    });
    if (!refExport.ok) {
      writeLog('WARN', `خطا هنگام خواندن جداول پایه سامان (kol/moin/tafsili/personel): ${refExport.error}`);
      await sendHeartbeat(cfg, apiKey, { driverInfo, lastError: refExport.error }).catch(() => {});
      return { ok: false, retryable: refExport.errorCode === 'FILE_LOCKED' };
    }
    if (Array.isArray(refExport.refReadErrors) && refExport.refReadErrors.length > 0) {
      writeLog('WARN', `هشدار خواندن جداول پایه سامان: ${refExport.refReadErrors.join(' | ')}`);
    }
    const rKol = Array.isArray(refExport.kol) ? refExport.kol : [];
    const rMoin = Array.isArray(refExport.moin) ? refExport.moin : [];
    const rTafsili = Array.isArray(refExport.tafsili) ? refExport.tafsili : [];
    const rPersonel = Array.isArray(refExport.personel) ? refExport.personel : [];
    if (rKol.length > 0 || rMoin.length > 0 || rTafsili.length > 0 || rPersonel.length > 0) {
      const refBatchId = `smn-ref-${Date.now()}`;
      const refRes = await apiRequest(cfg, apiKey, 'POST', '/api/saman/agent/ingest-ledger', {
        batchId: refBatchId,
        dateFormatHint: serverAgent.dateFormatHint || cfg.dateFormatHint || 'auto',
        syncStartDate: syncStartDate || null,
        syncEndDate: syncEndDate || null,
        kol: rKol,
        moin: rMoin,
        tafsili: rTafsili,
        personel: rPersonel,
        sanad: [],
        radif: [],
      });
      const rs = refRes.summary || {};
      writeLog(
        'INFO',
        `بسته جداول پایه ${refBatchId} ارسال شد (کل: ${rs.kolUpserted || 0}، معین: ${rs.moinUpserted || 0}، تفصیلی: ${rs.tafsiliUpserted || 0}، پرسنل: ${rs.personelUpserted || 0}).`
      );
      ledgerBatchesSent++;
    }

    // Step 2: Incrementally stream sanad & radif batches (capped primary page size so sibling expansion stays fast)
    const ledgerPageSize = Math.min(500, Math.max(100, Number(cfg.batchSize || 500)));
    let ledgerHasMore = true;
    let pageCounter = 0;
    while (ledgerHasMore && pageCounter < 2000) {
      const ledgerExport = invokeSdaReader(cfg, 'export-ledger', lastLedgerSerial, {
        syncStartDate,
        syncEndDate,
        includeReferenceTables: false,
        maxRadifRows: ledgerPageSize,
      });
      if (!ledgerExport.ok) {
        writeLog('WARN', `خطا هنگام استخراج اسناد و ردیف‌ها از .sda: ${ledgerExport.error}`);
        await sendHeartbeat(cfg, apiKey, { driverInfo, lastError: ledgerExport.error }).catch(() => {});
        return { ok: false, retryable: ledgerExport.errorCode === 'FILE_LOCKED' };
      }

      const lRadif = Array.isArray(ledgerExport.radif) ? ledgerExport.radif : [];
      const lSanad = Array.isArray(ledgerExport.sanad) ? ledgerExport.sanad : [];
      const nextLedgerSerial = ledgerExport.lastRadifSerial || lastLedgerSerial;

      if (lRadif.length === 0 && lSanad.length === 0) {
        if (!ledgerExport.hasMore || nextLedgerSerial === lastLedgerSerial) {
          ledgerHasMore = false;
          break;
        }
        // Page was entirely outside [syncStartDate, syncEndDate]; advance cursor and continue scanning!
        lastLedgerSerial = nextLedgerSerial;
        saveLocalState({
          lastLedgerRadifSerial: lastLedgerSerial,
          lastSyncAt: new Date().toISOString(),
        });
        pageCounter++;
        continue;
      }

      const subBatches = splitLedgerByVoucher(lSanad, lRadif, 1200, 3500);
      for (let subIdx = 0; subIdx < subBatches.length; subIdx++) {
        const sub = subBatches[subIdx];
        const isLastSub = subIdx === subBatches.length - 1;
        const ledgerBatchId = `smn-ledger-${Date.now()}-${pageCounter + 1}${subBatches.length > 1 ? `p${subIdx + 1}` : ''}`;
        const ledgerRes = await apiRequest(cfg, apiKey, 'POST', '/api/saman/agent/ingest-ledger', {
          batchId: ledgerBatchId,
          dateFormatHint: serverAgent.dateFormatHint || cfg.dateFormatHint || 'auto',
          syncStartDate: syncStartDate || null,
          syncEndDate: syncEndDate || null,
          kol: [],
          moin: [],
          tafsili: [],
          personel: [],
          sanad: sub.sanad,
          radif: sub.radif,
          ...(isLastSub
            ? {
                checkpoint: {
                  entityType: 'ledger_radif',
                  lastRadifSerial: nextLedgerSerial,
                },
              }
            : {}),
        });
        const ls = ledgerRes.summary || {};
        const skipped = (ls.radifSkippedBeforeStartDate || 0) + (ls.radifSkippedAfterEndDate || 0);
        writeLog(
          'INFO',
          `بسته اسناد ${ledgerBatchId} ارسال شد (فیلتر: ${ledgerExport.dateFilterMode || 'auto'} | سند: ${ls.sanadUpserted || 0}، ردیف: ${ls.radifUpserted || 0}${skipped > 0 ? `، خارج از بازه: ${skipped}` : ''}).`
        );
        ledgerBatchesSent++;
      }

      if (nextLedgerSerial === lastLedgerSerial && ledgerExport.hasMore) {
        ledgerHasMore = false;
      } else {
        ledgerHasMore = Boolean(ledgerExport.hasMore);
      }
      lastLedgerSerial = nextLedgerSerial;
      saveLocalState({
        lastLedgerRadifSerial: lastLedgerSerial,
        lastSyncAt: new Date().toISOString(),
      });
      pageCounter++;
    }

    await sendHeartbeat(cfg, apiKey, { driverInfo, lastError: null }).catch(() => {});
    return { ok: true, batchesSent: ledgerBatchesSent, ledgerBatchesSent };
  } catch (err) {
    const errMsg = err?.message || String(err);
    writeLog('ERROR', `خطا در ارسال بسته‌های حسابداری سامان به ERP: ${errMsg}`);
    await sendHeartbeat(cfg, apiKey, { driverInfo, lastError: errMsg }).catch(() => {});
    return { ok: false, retryable: false };
  }
}

async function runCategoryResyncCycle(cfg, apiKey, serverAgent) {
  const payload = serverAgent.pendingCommandPayload || {};
  const category = String(payload.category || '').trim();
  if (!category) {
    await sendHeartbeat(cfg, apiKey, {
      lastError: 'نوع سند برای بازخوانی انتخابی مشخص نشده است.',
      ackCommand: true,
    }).catch(() => {});
    return { ok: false, retryable: false };
  }

  const syncStartDate = serverAgent.syncStartDate || serverAgent.periodStartDate || '';
  const syncEndDate = serverAgent.periodEndDate || '';
  const tmpFilterPath = path.join(os.tmpdir(), `saman-cat-filter-${Date.now()}.json`);
  try {
    fs.writeFileSync(
      tmpFilterPath,
      JSON.stringify({
        category,
        patternKeys: Array.isArray(payload.patternKeys) ? payload.patternKeys : [],
        excludePatternKeys: Array.isArray(payload.excludePatternKeys) ? payload.excludePatternKeys : [],
        includeEmpty: Boolean(payload.includeEmpty),
      }),
      'utf8'
    );

    const catRes = invokeSdaReader(cfg, 'export-ledger-category', '', {
      syncStartDate,
      syncEndDate,
      categoryFilterFile: tmpFilterPath,
    });
    if (!catRes.ok) {
      writeLog('WARN', `خطا در بازخوانی انتخابی دسته ${category}: ${catRes.error}`);
      await sendHeartbeat(cfg, apiKey, {
        lastError: catRes.error,
        ackCommand: catRes.errorCode !== 'FILE_LOCKED',
      }).catch(() => {});
      return { ok: false, retryable: catRes.errorCode === 'FILE_LOCKED' };
    }

    const sanadArr = Array.isArray(catRes.sanad) ? catRes.sanad : [];
    const radifArr = Array.isArray(catRes.radif) ? catRes.radif : [];
    let batchesSent = 0;

    if (sanadArr.length > 0 || radifArr.length > 0) {
      const radifBySanad = new Map();
      for (const r of radifArr) {
        const sc = String(r.Code || '');
        if (!radifBySanad.has(sc)) radifBySanad.set(sc, []);
        radifBySanad.get(sc).push(r);
      }
      const chunks = [];
      let curSanad = [];
      let curRadif = [];
      for (const s of sanadArr) {
        const sc = String(s.Code || '');
        const lines = radifBySanad.get(sc) || [];
        if (curSanad.length > 0 && (curSanad.length >= 1200 || curRadif.length + lines.length > 3500)) {
          chunks.push({ sanad: curSanad, radif: curRadif });
          curSanad = [];
          curRadif = [];
        }
        curSanad.push(s);
        curRadif.push(...lines);
      }
      if (curSanad.length > 0 || curRadif.length > 0) {
        chunks.push({ sanad: curSanad, radif: curRadif });
      }

      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        const batchId = `smn-cat-${category}-${Date.now()}-${i + 1}`;
        await apiRequest(cfg, apiKey, 'POST', '/api/saman/agent/ingest-ledger', {
          batchId,
          dateFormatHint: serverAgent.dateFormatHint || cfg.dateFormatHint || 'auto',
          syncStartDate: syncStartDate || null,
          syncEndDate: syncEndDate || null,
          kol: [],
          moin: [],
          tafsili: [],
          personel: [],
          sanad: ch.sanad,
          radif: ch.radif,
          preserveCheckpoints: true,
        });
        batchesSent++;
      }
    }

    writeLog(
      'INFO',
      `بازخوانی انتخابی دسته «${payload.categoryLabelFa || category}» انجام شد (${sanadArr.length} سند، ${radifArr.length} ردیف در ${batchesSent} بسته).`
    );
    await sendHeartbeat(cfg, apiKey, {
      driverInfo: `${catRes.provider || ''} (${catRes.bitness || ''})`.trim(),
      lastError: null,
      ackCommand: true,
    }).catch(() => {});
    return { ok: true, batchesSent, sanadCount: sanadArr.length, radifCount: radifArr.length };
  } catch (err) {
    const errMsg = err?.message || String(err);
    writeLog('ERROR', `خطای بازخوانی انتخابی دسته ${category}: ${errMsg}`);
    await sendHeartbeat(cfg, apiKey, { lastError: errMsg, ackCommand: true }).catch(() => {});
    return { ok: false, retryable: false };
  } finally {
    try {
      if (fs.existsSync(tmpFilterPath)) fs.unlinkSync(tmpFilterPath);
    } catch {
      // ignore temp cleanup failure
    }
  }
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

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function acquireDaemonLock() {
  ensureDir(path.dirname(DAEMON_LOCK_PATH));
  try {
    if (fs.existsSync(DAEMON_LOCK_PATH)) {
      const existingPid = Number.parseInt(fs.readFileSync(DAEMON_LOCK_PATH, 'utf8').trim(), 10);
      if (existingPid && existingPid !== process.pid && isProcessAlive(existingPid)) {
        return { acquired: false, existingPid };
      }
    }
    fs.writeFileSync(DAEMON_LOCK_PATH, String(process.pid), 'utf8');
    return { acquired: true, existingPid: null };
  } catch {
    return { acquired: true, existingPid: null };
  }
}

function releaseDaemonLock() {
  try {
    if (!fs.existsSync(DAEMON_LOCK_PATH)) return;
    const lockedPid = Number.parseInt(fs.readFileSync(DAEMON_LOCK_PATH, 'utf8').trim(), 10);
    if (!lockedPid || lockedPid === process.pid) {
      fs.unlinkSync(DAEMON_LOCK_PATH);
    }
  } catch {
    // ignore
  }
}

async function main() {
  const modeArg = process.argv[2] || 'daemon';
  const cfg = loadConfig();

  if (modeArg === '--self-update') {
    const apiKey = loadApiKeyFromDpapi(cfg);
    const updated = await performSelfUpdate(cfg, apiKey, false);
    process.exit(updated ? 42 : 0);
  }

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

  const daemonLock = acquireDaemonLock();
  if (!daemonLock.acquired) {
    writeLog(
      'WARN',
      `نمونه فعال دیگری از سرویس Saman در حال اجرا است (PID ${daemonLock.existingPid})؛ برای جلوگیری از تداخل و پاکسازی مجدد جداول، این نمونه متوقف شد.`
    );
    process.exit(0);
  }
  process.on('exit', releaseDaemonLock);
  process.on('SIGINT', () => {
    releaseDaemonLock();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    releaseDaemonLock();
    process.exit(0);
  });

  writeLog(
    'INFO',
    `عامل ویندوزی Saman نسخه ${AGENT_VERSION} (#${LOCAL_BUILD_HASH || 'local'}) شروع به کار کرد (Installation: ${cfg.installationId} | PID: ${process.pid}).`
  );
  let retryDelayMs = 15000;
  let lastSyncTs = 0;

  while (true) {
    try {
      const apiKey = loadApiKeyFromDpapi(cfg);
      const hb = await sendHeartbeat(cfg, apiKey);
      const serverAgent = hb.agent || {};
      const pendingCmd = serverAgent.pendingCommand;
      const effectivePollSec = Math.max(30, Number(serverAgent.syncIntervalSec || cfg.pollIntervalSeconds || 300));
      const serverBuildHash = hb.serverRelease?.buildHash || null;

      // Remote secure self-update check (explicit command or autoUpdateEnabled)
      const explicitUpdateRequested = pendingCmd === 'self_update' || Boolean(serverAgent.forceUpdateRequestedAt);
      const autoUpdateNeeded =
        Boolean(serverAgent.autoUpdateEnabled) &&
        Boolean(serverBuildHash) &&
        Boolean(LOCAL_BUILD_HASH) &&
        serverBuildHash !== LOCAL_BUILD_HASH;
      const shouldSelfUpdate = explicitUpdateRequested || autoUpdateNeeded;

      if (shouldSelfUpdate) {
        if (explicitUpdateRequested && serverBuildHash && LOCAL_BUILD_HASH && serverBuildHash === LOCAL_BUILD_HASH) {
          // Already on exact server build: acknowledge command without restarting or wiping
          await sendHeartbeat(cfg, apiKey, {
            lastUpdateStatus: 'updated',
            lastUpdateMessage: `سرویس روی آخرین نسخه سرور (v${AGENT_VERSION} #${LOCAL_BUILD_HASH}) فعال است.`,
            ackCommand: true,
          }).catch(() => {});
        } else {
          const updated = await performSelfUpdate(cfg, apiKey, explicitUpdateRequested);
          if (updated) {
            releaseDaemonLock();
            process.exit(42);
          }
        }
      }

      const dueForSync = Date.now() - lastSyncTs >= effectivePollSec * 1000;
      if (pendingCmd === 'test_connection') {
        const t = invokeSdaReader(cfg, 'test');
        await sendHeartbeat(cfg, apiKey, {
          driverInfo: `${t.provider || ''} (${t.bitness || ''})`.trim(),
          lastError: t.ok ? null : t.error,
          ackCommand: true,
        });
        writeLog('INFO', t.ok ? 'آزمایش اتصال درخواستی ERP موفق بود.' : `آزمایش اتصال خطا داد: ${t.error}`);
      } else if (pendingCmd === 'resync_by_category') {
        if (acquireInstanceLock()) {
          try {
            const catSyncRes = await runCategoryResyncCycle(cfg, apiKey, serverAgent);
            if (catSyncRes.ok) {
              retryDelayMs = 15000;
            } else if (catSyncRes.retryable) {
              writeLog('WARN', `فایل .sda قفل است؛ تلاش مجدد بازخوانی دسته پس از ${Math.round(retryDelayMs / 1000)} ثانیه.`);
              await new Promise((r) => setTimeout(r, retryDelayMs));
              retryDelayMs = Math.min(300000, retryDelayMs * 2);
            }
          } finally {
            releaseInstanceLock();
          }
        }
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
