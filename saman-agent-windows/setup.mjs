/**
 * Interactive Setup & Connection Test Wizard for Gatan Saman Accounting (.sda) Windows Agent
 *
 * Steps:
 *  1. Collect & test read-only Jet/ACE OLEDB connection to Saman `.sda` file (never modifies/unlocks/renames `.sda`)
 *  2. Collect ERP HTTPS URL (auto-normalizes origin), Installation ID & API Key
 *  3. Test Installation ID + API Key LIVE against ERP (`GET /api/saman/agent/branches`)
 *  4. Let user select & explicitly confirm ERP Branch ID and Financial Period (`POST /api/saman/agent/register-binding`)
 *  5. Save API Key encrypted via Windows DPAPI inside this folder (`secrets.dpapi.json`)
 *     and write clean non-secret configuration to `config.json`.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';
import { loadEncryptedSamanSecrets, saveEncryptedSamanSecrets } from './dpapi.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_PATH = path.join(__dirname, 'config.json');
const LEGACY_SECRET_PATH = path.join(
  process.env.ProgramData || __dirname,
  'GatanSamanAgent',
  'api-key.dpapi'
);
const AGENT_VERSION = '1.1.0';

export function validateErpUrl(rawUrl, allowInsecureLocalDev = false) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('آدرس سرور ERP وارد نشده است.');
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withScheme);
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(allowInsecureLocalDev && isLocal && parsed.protocol === 'http:')) {
    throw new Error('آدرس سرور ERP در محیط عملیاتی باید با https:// آغاز شود.');
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  if (normalizedPath && normalizedPath !== '/') {
    console.log(
      `   ℹ️  مسیر اضافی «${normalizedPath}» از انتهای آدرس حذف شد؛ آدرس API روی ${parsed.origin} تنظیم گردید.`
    );
  }
  return parsed.origin;
}

function readJsonClean(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

function testSdaReadOnly(sdaFilePath, preferredProvider = 'auto', powershellExe = 'powershell.exe') {
  const script = path.join(__dirname, 'saman-reader.ps1');
  const psExe =
    powershellExe && powershellExe !== 'powershell.exe' && fs.existsSync(powershellExe)
      ? powershellExe
      : 'powershell.exe';
  const res = spawnSync(
    psExe,
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script,
      '-SdaPath',
      sdaFilePath,
      '-Mode',
      'test',
      '-PreferredProvider',
      preferredProvider || 'auto',
    ],
    { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, windowsHide: true }
  );
  const out = (res.stdout || '').trim();
  if (!out) {
    return {
      ok: false,
      error: (res.stderr || 'خروجی از اسکریپت بررسی فایل .sda دریافت نشد.').trim(),
    };
  }
  try {
    return JSON.parse(out);
  } catch {
    return { ok: false, error: `پاسخ غیرمعتبر از saman-reader.ps1: ${out.slice(0, 260)}` };
  }
}

function loadLegacyDpapiKey(scope = 'LocalMachine') {
  if (!fs.existsSync(LEGACY_SECRET_PATH)) return '';
  const script = path.join(__dirname, 'secret-dpapi.ps1');
  if (!fs.existsSync(script)) return '';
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
      scope,
    ],
    { encoding: 'utf8', windowsHide: true }
  );
  if (res.status !== 0) return '';
  return String(res.stdout || '').trim();
}

async function callSamanErpApi(erpBaseUrl, installationId, apiKey, method, apiPath, body) {
  const fullUrl = `${erpBaseUrl}${apiPath}`;
  const res = await fetch(fullUrl, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Saman-Installation-Id': installationId.trim(),
      Authorization: `Bearer ${apiKey.trim()}`,
      'User-Agent': `GatanSamanAgent/${AGENT_VERSION}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const contentType = res.headers.get('content-type') || '';
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    const looksLikeHtml = /<!doctype\s+html|<html[\s>]/i.test(text) || contentType.includes('text/html');
    if (looksLikeHtml) {
      throw new Error(
        `سرور به جای JSON صفحه HTML برگرداند (HTTP ${res.status} | URL: ${fullUrl}).\n` +
          `   1) فقط دامنه ریشه مانند https://gattan.ir وارد شود (بدون /erp).\n` +
          `   2) بررسی کنید بک‌اند ERP روی سرور در حال اجرا باشد.`
      );
    }
    throw new Error(`پاسخ غیرمنتظره از سرور ERP (HTTP ${res.status}): ${text.slice(0, 160)}`);
  }
  if (!res.ok || json.ok === false) {
    if (res.status === 401) {
      throw new Error(
        `${json.error || 'شناسه نصب یا کلید API نامعتبر است.'}\n` +
          `   - Installation ID ارسالی: ${installationId.trim()}\n` +
          `   - پیشوند کلید ارسالی: ${apiKey.trim().slice(0, 12)}...\n` +
          `   لطفاً در ERP بخش «مدیریت اطلاعات Saman» روی «چرخش کلید» بزنید و کلید جدید را دقیقاً در setup-wizard.bat وارد کنید.`
      );
    }
    throw new Error(json.error || `خطا در ارتباط با ERP (HTTP ${res.status})`);
  }
  return json;
}

async function runTestOnly() {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error('❌ فایل config.json یافت نشد. ابتدا setup-wizard.bat را اجرا کنید.');
    process.exit(1);
  }
  const cfg = readJsonClean(CONFIG_PATH);
  const erpBaseUrl = validateErpUrl(cfg.erpBaseUrl, true);
  const installationId = String(cfg.installationId || '').trim();
  const sdaPath = String(cfg.sdaFilePath || '').trim();

  console.log(`1) آزمایش اتصال فقط‌خواندنی به فایل Saman (${sdaPath})...`);
  const sdaRes = testSdaReadOnly(sdaPath, cfg.preferredProvider, cfg.powershellExe);
  if (!sdaRes.ok) {
    console.error(`   ❌ خطای خواندن .sda: ${sdaRes.error}`);
    process.exit(1);
  }
  const tblInfo = sdaRes.detectedTableColumnCounts
    ? Object.entries(sdaRes.detectedTableColumnCounts)
        .map(([k, v]) => `${k}(${v})`)
        .join(', ')
    : '';
  console.log(
    `   ✅ فایل .sda با موفقیت و فقط‌خواندنی باز شد | درایور: ${sdaRes.provider} (${sdaRes.bitness})${tblInfo ? ` | جداول: ${tblInfo}` : ''}`
  );

  let apiKey = '';
  const localSecrets = loadEncryptedSamanSecrets(__dirname);
  if (localSecrets?.erpApiKey) {
    apiKey = localSecrets.erpApiKey;
  } else {
    apiKey = loadLegacyDpapiKey(cfg.dpapiScope || 'LocalMachine');
  }
  if (!apiKey) {
    console.error('❌ کلید API در مخزن امن DPAPI یافت نشد. لطفاً setup-wizard.bat یا set-api-key.bat را اجرا کنید.');
    process.exit(1);
  }

  console.log(`2) آزمایش احراز هویت HTTPS با سرور ERP (${erpBaseUrl}) | Installation: ${installationId}...`);
  const hb = await callSamanErpApi(erpBaseUrl, installationId, apiKey, 'POST', '/api/saman/agent/heartbeat', {
    sdaFilePath: sdaPath,
    driverInfo: `${sdaRes.provider || 'OLEDB'} (${sdaRes.bitness || ''})`.trim(),
    agentVersion: AGENT_VERSION,
    machineName: os.hostname(),
    lastError: null,
  });
  const ag = hb.agent || {};
  console.log(
    `   ✅ اتصال امن HTTPS به ERP موفق بود | برچسب: ${ag.label || installationId} | شعبه: ${ag.branchConfirmed ? `${ag.branchName || ag.branchId} (تأییدشده)` : 'تأیید نشده'} | دوره: ${ag.periodName || ag.periodId || 'انتخاب نشده'}`
  );
}

async function runWizard() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log('==================================================================');
    console.log('   ویزارد راه‌اندازی سرویس ویندوزی حسابداری Saman (.sda) - Gatan ERP');
    console.log('==================================================================\n');

    const existing = fs.existsSync(CONFIG_PATH) ? readJsonClean(CONFIG_PATH) : {};

    // 1) .sda file path & read-only Access/ACE check
    const defaultSdaPath = existing.sdaFilePath || 'C:\\Saman\\Data\\Gattan.sda';
    const rawSdaPath = (
      await rl.question(`مسیر کامل فایل اصلی دیتابیس Saman (.sda) [${defaultSdaPath}]: `)
    )
      .trim()
      .replace(/^"+|"+$/g, '');
    const sdaFilePath = rawSdaPath || defaultSdaPath;

    console.log(`\nدر حال آزمایش اتصال فقط‌خواندنی به فایل ${sdaFilePath}...`);
    const sdaRes = testSdaReadOnly(sdaFilePath, existing.preferredProvider || 'auto', existing.powershellExe || 'powershell.exe');
    if (!sdaRes.ok) {
      throw new Error(`خواندن فایل .sda ناموفق بود: ${sdaRes.error}`);
    }
    const driverInfo = `${sdaRes.provider || 'OLEDB'} (${sdaRes.bitness || ''})`.trim();
    console.log(`✅ اتصال فقط‌خواندنی .sda برقرار شد | درایور: ${driverInfo}`);
    if (sdaRes.detectedTableColumnCounts) {
      console.log('   ستون‌های شناسایی‌شده جداول:', JSON.stringify(sdaRes.detectedTableColumnCounts));
    }

    // 2) ERP HTTPS URL, Installation ID & API Key
    const defaultErpUrl = existing.erpBaseUrl || 'https://gattan.ir';
    const rawErpUrl =
      (
        await rl.question(
          `\nآدرس ریشه HTTPS سرور ERP بدون /erp (مثال: https://gattan.ir) [${defaultErpUrl}]: `
        )
      ).trim() || defaultErpUrl;
    const allowLocalHttp =
      rawErpUrl.startsWith('http://localhost') || rawErpUrl.startsWith('http://127.0.0.1');
    const erpBaseUrl = validateErpUrl(rawErpUrl, allowLocalHttp);

    const installationId =
      (
        await rl.question(
          `شناسه نصب عامل Saman (Installation ID دریافت‌شده از ERP) [${existing.installationId || ''}]: `
        )
      ).trim() ||
      existing.installationId ||
      '';
    if (!installationId) {
      throw new Error('شناسه نصب عامل (Installation ID) الزامی است.');
    }

    const existingSecret = loadEncryptedSamanSecrets(__dirname);
    const keyHint = existingSecret?.erpApiKey ? ` [برای حفظ کلید قبلی (${existingSecret.keyPrefix}...) Enter بزنید]` : '';
    const enteredKey = (await rl.question(`کلید API عامل Saman (دریافت‌شده از ERP)${keyHint}: `)).trim();
    const erpApiKey = enteredKey || existingSecret?.erpApiKey || '';
    if (!erpApiKey) {
      throw new Error('کلید API عامل Saman الزامی است.');
    }

    // 3) Live authentication check & fetch ERP branches/periods
    console.log('\nدر حال بررسی اعتبار شناسه نصب و کلید API و دریافت شعب/دوره‌های ERP...');
    const metaRes = await callSamanErpApi(
      erpBaseUrl,
      installationId,
      erpApiKey,
      'GET',
      '/api/saman/agent/branches'
    );
    const branches = Array.isArray(metaRes.branches) ? metaRes.branches : [];
    const agentInfo = metaRes.agent || {};
    console.log(`✅ احراز هویت با سرور ERP تأیید شد (${agentInfo.label || installationId}).`);

    // 4) Branch selection & explicit confirmation
    let selectedBranch = branches.find((b) => b.id === agentInfo.branchId) || null;
    if (branches.length > 0) {
      console.log('\nفهرست شعب تعریف‌شده در ERP:');
      branches.forEach((b, idx) => {
        const mark = b.id === agentInfo.branchId ? ' [فعلی]' : '';
        console.log(`  [${idx + 1}] ${b.name} (ID: ${b.id})${mark}`);
      });
      const defaultIdx = selectedBranch ? branches.findIndex((b) => b.id === selectedBranch.id) + 1 : 1;
      const choiceRaw = (
        await rl.question(`شماره ردیف شعبه مربوط به این نصب Saman را وارد کنید [${defaultIdx}]: `)
      ).trim();
      const idx = (choiceRaw ? Number(choiceRaw) : defaultIdx) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= branches.length) {
        throw new Error('انتخاب شعبه نامعتبر است.');
      }
      selectedBranch = branches[idx];
    } else if (!selectedBranch) {
      throw new Error('هیچ شعبه فعالی از سرور ERP دریافت نشد.');
    }

    const confirmBranch = (
      await rl.question(
        `آیا اتصال قطعی این فایل Saman به شعبه «${selectedBranch.name}» (${selectedBranch.id}) را تأیید می‌کنید؟ (yes/no): `
      )
    )
      .trim()
      .toLowerCase();
    if (confirmBranch !== 'yes' && confirmBranch !== 'y') {
      throw new Error('انتخاب شعبه تأیید نشد. راه‌اندازی متوقف گردید.');
    }

    // 5) Period selection (from periods attached to branch or existing binding)
    const branchPeriods = Array.isArray(selectedBranch.periods) ? selectedBranch.periods : [];
    let selectedPeriod =
      branchPeriods.find((p) => p.id === agentInfo.periodId) ||
      branchPeriods.find((p) => p.isActive) ||
      branchPeriods[0] ||
      null;

    if (branchPeriods.length > 0) {
      console.log('\nدوره‌های مالی ERP برای این شعبه:');
      branchPeriods.forEach((p, i) => {
        const activeTag = p.isActive ? ' [فعال]' : '';
        console.log(
          `  [${i + 1}] ${p.name} (ID: ${p.id} | ${p.startDate || '?'} تا ${p.endDate || '?'})${activeTag}`
        );
      });
      const defP = selectedPeriod ? branchPeriods.findIndex((p) => p.id === selectedPeriod.id) + 1 : 1;
      const pRaw = (await rl.question(`شماره ردیف دوره مالی ERP را انتخاب کنید [${defP}]: `)).trim();
      const pIdx = (pRaw ? Number(pRaw) : defP) - 1;
      if (!Number.isInteger(pIdx) || pIdx < 0 || pIdx >= branchPeriods.length) {
        throw new Error('انتخاب دوره مالی نامعتبر است.');
      }
      selectedPeriod = branchPeriods[pIdx];
    }

    const intervalRaw = (
      await rl.question(
        `\nبازه همگام‌سازی خودکار به ثانیه (حداقل 30 ثانیه) [${existing.pollIntervalSeconds || agentInfo.syncIntervalSec || 300}]: `
      )
    ).trim();
    const pollIntervalSeconds = Math.max(
      30,
      Math.min(3600, Number(intervalRaw || existing.pollIntervalSeconds || agentInfo.syncIntervalSec || 300) || 300)
    );

    // 6) Register & confirm binding on ERP server
    console.log('\nدر حال ثبت و تأیید شعبه و دوره مالی در سرور ERP...');
    await callSamanErpApi(erpBaseUrl, installationId, erpApiKey, 'POST', '/api/saman/agent/register-binding', {
      branchId: selectedBranch.id,
      branchName: selectedBranch.name,
      periodId: selectedPeriod?.id || agentInfo.periodId || 'p1',
      periodName: selectedPeriod?.name || agentInfo.periodName || null,
      periodStartDate: selectedPeriod?.startDate || agentInfo.periodStartDate || null,
      periodEndDate: selectedPeriod?.endDate || agentInfo.periodEndDate || null,
      sdaFilePath,
      driverInfo,
      syncIntervalSec: pollIntervalSeconds,
      machineName: os.hostname(),
      agentVersion: AGENT_VERSION,
    });

    // 7) Save DPAPI encrypted API key in this folder & clean non-secret config.json
    const dpapiScope = 'LocalMachine';
    saveEncryptedSamanSecrets(__dirname, { installationId, erpApiKey }, dpapiScope);

    const finalConfig = {
      installationId,
      erpBaseUrl,
      sdaFilePath,
      branchId: selectedBranch.id,
      branchName: selectedBranch.name,
      branchConfirmed: true,
      periodId: selectedPeriod?.id || agentInfo.periodId || null,
      periodName: selectedPeriod?.name || agentInfo.periodName || null,
      pollIntervalSeconds,
      heartbeatIntervalSeconds: Number(existing.heartbeatIntervalSeconds || 60),
      dateFormatHint: existing.dateFormatHint || agentInfo.dateFormatHint || 'auto',
      batchSize: Number(existing.batchSize || 800),
      preferredProvider: existing.preferredProvider || 'auto',
      powershellExe: existing.powershellExe || 'powershell.exe',
      dpapiScope,
      configuredAt: new Date().toISOString(),
    };
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(finalConfig, null, 2), 'utf8');

    console.log('\n✅ راه‌اندازی عامل ویندوزی Saman با موفقیت تکمیل شد!');
    console.log(`   - شناسه نصب: ${installationId}`);
    console.log(`   - شعبه تأییدشده: ${selectedBranch.name} (${selectedBranch.id})`);
    if (selectedPeriod) {
      console.log(`   - دوره مالی: ${selectedPeriod.name} (${selectedPeriod.id})`);
    }
    console.log('   - کلید API با Windows DPAPI در فایل secrets.dpapi.json ذخیره و رمزنگاری شد.');
    console.log('   - اکنون می‌توانید install-service.bat را با دسترسی Administrator اجرا کنید.');
  } finally {
    rl.close();
  }
}

const isTestOnly = process.argv.includes('--test-only');
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  (isTestOnly ? runTestOnly() : runWizard()).catch((err) => {
    console.error(`\n❌ خطا: ${err?.message || err}`);
    process.exit(1);
  });
}
