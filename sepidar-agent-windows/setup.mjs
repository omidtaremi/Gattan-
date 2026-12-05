/**
 * Interactive Setup & Connection Test Wizard for Gatan Sepidar POS Windows Agent
 *
 * Steps:
 *  1. Collect & test read-only SQL Server connection to Sepidar POS database (default: `Sepidar01` on `PC-5\SEPIDAR`)
 *  2. Collect ERP HTTPS URL, Agent ID & Agent API Key
 *  3. Fetch active ERP Branches via HTTPS (`GET /api/sepidar-agent/branches`)
 *  4. Require explicit user selection & confirmation of ERP Branch ID
 *  5. Optionally select mapped `POS.Stock` and `POS.Cash` entries from Sepidar POS database
 *  6. Register & confirm Branch ID with ERP (`POST /api/sepidar-agent/register-branch`)
 *  7. Store SQL Password & ERP API Key encrypted via Windows DPAPI (`secrets.dpapi.json`)
 *     and write non-secret configuration to `config.json`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';
import sql from 'mssql';
import { loadEncryptedSecrets, saveEncryptedSecrets } from './dpapi.mjs';
import { resolveAllowedSelectColumns } from './allowlist.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_PATH = path.join(__dirname, 'config.json');
const AGENT_VERSION = '1.0.0';
const DEFAULT_SQL_HOST = 'PC-5';
const DEFAULT_SQL_INSTANCE = 'SEPIDAR';
const DEFAULT_DB_NAME = 'Sepidar01';

function validateErpUrl(rawUrl, allowInsecureLocalDev = false) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withScheme);
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(allowInsecureLocalDev && isLocal && parsed.protocol === 'http:')) {
    throw new Error('آدرس سرور ERP در محیط عملیاتی باید با https:// آغاز شود.');
  }
  // All ERP API routes live at the root origin (`/api/sepidar-agent/...`).
  // Strip common SPA paths like `/erp`, `/store`, `/menu`, query strings, or hash fragments
  // so users who paste `https://domain.com/erp` don't hit the SPA HTML fallback (HTTP 200).
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  if (normalizedPath && normalizedPath !== '/') {
    console.log(
      `   ℹ️  مسیر اضافی «${normalizedPath}» از انتهای آدرس حذف شد؛ آدرس API روی ${parsed.origin} تنظیم گردید.`
    );
  }
  return parsed.origin;
}

function jalaliToGregorian(jy, jm, jd) {
  let gy = jy <= 979 ? 621 : 1600;
  let jy2 = jy <= 979 ? jy : jy - 979;
  let days =
    365 * jy2 +
    Math.floor(jy2 / 33) * 8 +
    Math.floor(((jy2 % 33) + 3) / 4) +
    78 +
    jd +
    (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
  gy += 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) {
    gy += 100 * Math.floor(--days / 36524);
    days %= 36524;
    if (days >= 365) days++;
  }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    gy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  let gd = days + 1;
  const isLeap = (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0;
  const salA = [0, 31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 1;
  while (gm <= 12 && gd > salA[gm]) {
    gd -= salA[gm];
    gm++;
  }
  return { gy, gm, gd };
}

function parseStartDateInput(raw) {
  const s = String(raw || '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .trim();
  if (!s) return null;
  const jm = s.match(/^(1[34]\d{2})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (jm) {
    const { gy, gm, gd } = jalaliToGregorian(Number(jm[1]), Number(jm[2]), Number(jm[3]));
    return `${String(gy).padStart(4, '0')}-${String(gm).padStart(2, '0')}-${String(gd).padStart(2, '0')}`;
  }
  const gmMatch = s.match(/^(20\d{2}|19\d{2})[/-](\d{1,2})[/-](\d{1,2})$/);
  if (gmMatch) {
    return `${gmMatch[1]}-${gmMatch[2].padStart(2, '0')}-${gmMatch[3].padStart(2, '0')}`;
  }
  throw new Error('فرمت تاریخ شروع معتبر نیست (مثال شمسی: 1405/01/01 یا میلادی: 2026-03-21).');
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

function buildSqlConfig(cfg, sqlPassword) {
  const { host, instanceName } = parseSqlServerTarget(cfg.sqlServer.host, cfg.sqlServer.instanceName);
  const targetDb = String(cfg.sqlServer.database || DEFAULT_DB_NAME).trim() || DEFAULT_DB_NAME;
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
    requestTimeout: 30000,
  };

  // tedious/mssql forbids setting both `port` and `options.instanceName` simultaneously.
  if (explicitPort) {
    sqlConfig.port = explicitPort;
  } else if (instanceName) {
    sqlConfig.options.instanceName = instanceName;
  } else {
    sqlConfig.port = 1433;
  }
  return sqlConfig;
}

async function testSqlAndDiscover(cfg, sqlPassword) {
  const expectedDb = String(cfg.sqlServer.database || DEFAULT_DB_NAME).trim() || DEFAULT_DB_NAME;
  const pool = await sql.connect(buildSqlConfig(cfg, sqlPassword));
  try {
    const dbCheck = await pool.request().query('SELECT DB_NAME() AS CurrentDb');
    const currentDb = String(dbCheck.recordset?.[0]?.CurrentDb || '');
    if (currentDb.toLowerCase() !== expectedDb.toLowerCase()) {
      throw new Error(`دیتابیس متصل‌شده (${currentDb}) با نام تنظیم‌شده ${expectedDb} مطابقت ندارد.`);
    }

    const stocks = [];
    const stockMeta = await resolveAllowedSelectColumns(pool, 'stock');
    if (stockMeta.exists && stockMeta.columns.length > 0) {
      const sel = stockMeta.columns.map((c) => `[${c}]`).join(', ');
      const res = await pool.request().query(`SELECT ${sel} FROM [POS].[Stock] ORDER BY [${stockMeta.pkCol}] ASC`);
      for (const r of res.recordset || []) {
        stocks.push({
          stockId: String(r.StockID ?? r[stockMeta.pkCol]),
          code: r.Code ? String(r.Code) : '',
          title: String(r.Title || `Stock ${r[stockMeta.pkCol]}`),
        });
      }
    }

    const cashes = [];
    const cashMeta = await resolveAllowedSelectColumns(pool, 'cash');
    if (cashMeta.exists && cashMeta.columns.length > 0) {
      const sel = cashMeta.columns.map((c) => `[${c}]`).join(', ');
      const res = await pool.request().query(`SELECT ${sel} FROM [POS].[Cash] ORDER BY [${cashMeta.pkCol}] ASC`);
      for (const r of res.recordset || []) {
        cashes.push({
          cashId: String(r.CashID ?? r[cashMeta.pkCol]),
          title: String(r.Title || `Cash ${r[cashMeta.pkCol]}`),
        });
      }
    }

    return { currentDb, stocks, cashes };
  } finally {
    await pool.close();
  }
}

async function callErpApi(erpBaseUrl, agentId, apiKey, method, apiPath, body) {
  const fullUrl = `${erpBaseUrl}${apiPath}`;
  const res = await fetch(fullUrl, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Sepidar-Agent-Id': agentId,
      'X-Sepidar-Agent-Key': apiKey,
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
          `   علت‌های رایج:\n` +
          `   1) در انتهای آدرس ERP مسیر /erp وارد شده است (فقط دامنه اصلی مثل https://domain.com وارد شود).\n` +
          `   2) نسخه جدید بک‌اند ERP روی سرور Ubuntu هنوز بیلد/ریستارت نشده یا Nginx مسیر /api/ را به پورت 3000 پروکسی نمی‌کند.\n` +
          `   3) آدرس واردشده مربوط به صفحه لاگین یا پیش‌نمایش موقت است و نه سرور اصلی ERP.`
      );
    }
    const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 140);
    throw new Error(`پاسخ غیرمنتظره از سرور ERP (HTTP ${res.status} | ${contentType || 'unknown'}): ${snippet}`);
  }
  if (!res.ok || !json.ok) {
    throw new Error(json.error || `خطا در ارتباط با ERP (HTTP ${res.status})`);
  }
  return json;
}

async function runTestOnly() {
  if (!fs.existsSync(CONFIG_PATH)) {
    console.error('❌ فایل config.json یافت نشد. ابتدا setup-wizard.bat را اجرا کنید.');
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  const secrets = loadEncryptedSecrets(__dirname);

  const testTarget = parseSqlServerTarget(cfg.sqlServer?.host, cfg.sqlServer?.instanceName);
  const testDb = String(cfg.sqlServer?.database || DEFAULT_DB_NAME).trim() || DEFAULT_DB_NAME;
  const testServerLabel = testTarget.instanceName ? `${testTarget.host}\\${testTarget.instanceName}` : testTarget.host;
  console.log(`1) آزمایش اتصال فقط‌خواندنی به SQL Server (${testServerLabel} / ${testDb})...`);
  const sqlRes = await testSqlAndDiscover(cfg, secrets.sqlPassword);
  console.log(`   ✅ اتصال به ${sqlRes.currentDb} موفق بود (${sqlRes.stocks.length} انبار، ${sqlRes.cashes.length} صندوق).`);

  console.log('2) آزمایش اتصال امن HTTPS به ERP...');
  const erpRes = await callErpApi(cfg.erp.baseUrl, cfg.erp.agentId, secrets.erpApiKey, 'GET', '/api/sepidar-agent/branches');
  console.log(
    `   ✅ اتصال به ERP موفق بود | Agent: ${erpRes.agent.agentId} | شعبه تاییدشده: ${erpRes.agent.branchConfirmed ? erpRes.agent.branchId : 'تایید نشده'}`
  );
}

async function runWizard() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log('==================================================================');
    console.log('   راه‌اندازی اولیه سرویس همگام‌سازی صندوق سپیدار (Gatan ERP)');
    console.log('==================================================================\n');

    const existing = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {};

    // 1) SQL Server Settings (supports both `PC-5\SEPIDAR` and `PC-5/SEPIDAR`)
    const defaultHost = existing.sqlServer?.host || DEFAULT_SQL_HOST;
    const defaultInstance =
      existing.sqlServer?.instanceName !== undefined ? existing.sqlServer.instanceName : DEFAULT_SQL_INSTANCE;
    const defaultServerDisplay = defaultInstance ? `${defaultHost}\\${defaultInstance}` : defaultHost;

    const rawServerInput = (
      await rl.question(`آدرس سرور SQL Server (مثال: PC-5\\SEPIDAR) [${defaultServerDisplay}]: `)
    ).trim();
    const parsedTarget = parseSqlServerTarget(rawServerInput || defaultServerDisplay, '');
    const instanceAns = (
      await rl.question(`نام Instance (برای بدون Instance کاراکتر - وارد کنید) [${parsedTarget.instanceName || '-'}]: `)
    ).trim();
    const sqlInstance =
      instanceAns === '-' || instanceAns.toLowerCase() === 'none'
        ? ''
        : instanceAns || parsedTarget.instanceName;
    const sqlHost = parsedTarget.host;

    const defaultPortPrompt = sqlInstance
      ? existing.sqlServer?.port
        ? String(existing.sqlServer.port)
        : ''
      : String(existing.sqlServer?.port || 1433);
    const sqlPortRaw = (
      await rl.question(
        sqlInstance
          ? `پورت ثابت SQL Server (برای Named Instance مثل ${sqlInstance} خالی بگذارید) [${defaultPortPrompt}]: `
          : `پورت SQL Server [${defaultPortPrompt || '1433'}]: `
      )
    ).trim();
    const sqlPort = sqlPortRaw
      ? Number(sqlPortRaw) || null
      : defaultPortPrompt
      ? Number(defaultPortPrompt) || null
      : null;

    const defaultDb = existing.sqlServer?.database || DEFAULT_DB_NAME;
    const sqlDatabase = (await rl.question(`نام دیتابیس صندوق سپیدار [${defaultDb}]: `)).trim() || defaultDb;
    const sqlUser = (await rl.question(`نام کاربری فقط‌خواندنی SQL Server [${existing.sqlServer?.user || 'sepidar_readonly'}]: `)).trim() || existing.sqlServer?.user || 'sepidar_readonly';
    const sqlPassword = (await rl.question('رمز عبور کاربر SQL Server (با Windows DPAPI رمزنگاری می‌شود): ')).trim();
    const sqlEncryptAnswer = (await rl.question('استفاده از رمزنگاری اتصال SQL (y/N) [N]: ')).trim().toLowerCase();

    const tempCfg = {
      sqlServer: {
        host: sqlHost,
        instanceName: sqlInstance || undefined,
        port: sqlPort,
        database: sqlDatabase,
        user: sqlUser,
        encrypt: sqlEncryptAnswer === 'y' || sqlEncryptAnswer === 'yes',
        trustServerCertificate: true,
      },
    };

    const serverLabel = sqlInstance ? `${sqlHost}\\${sqlInstance}` : `${sqlHost}:${sqlPort || 1433}`;
    console.log(`\nدر حال آزمایش اتصال فقط‌خواندنی به سرور ${serverLabel} و دیتابیس ${sqlDatabase}...`);
    const sqlResult = await testSqlAndDiscover(tempCfg, sqlPassword);
    console.log(`✅ اتصال به SQL Server (${serverLabel} / ${sqlResult.currentDb}) با موفقیت برقرار شد.`);
    console.log(`   تعداد انبارهای یافت‌شده در POS.Stock: ${sqlResult.stocks.length}`);
    console.log(`   تعداد صندوق‌های یافت‌شده در POS.Cash: ${sqlResult.cashes.length}\n`);

    // 2) ERP HTTPS Settings
    const erpUrlRaw =
      (
        await rl.question(
          `آدرس ریشه HTTPS سرور ERP بدون /erp (مثال: https://gattan.ir) [${existing.erp?.baseUrl || ''}]: `
        )
      ).trim() ||
      existing.erp?.baseUrl ||
      '';
    const allowLocalHttp = erpUrlRaw.startsWith('http://localhost') || erpUrlRaw.startsWith('http://127.0.0.1');
    const erpBaseUrl = validateErpUrl(erpUrlRaw, allowLocalHttp);
    const agentId = (await rl.question(`شناسه عامل (Agent ID دریافت‌شده از ERP) [${existing.erp?.agentId || ''}]: `)).trim() || existing.erp?.agentId || '';
    const erpApiKey = (await rl.question('کلید امنیتی عامل (Agent API Key دریافت‌شده از ERP): ')).trim();

    if (!agentId || !erpApiKey) {
      throw new Error('شناسه عامل و کلید امنیتی عامل هر دو الزامی هستند.');
    }

    // 3) Fetch Active ERP Branches
    console.log('\nدر حال دریافت فهرست شعب فعال از سرور ERP...');
    const branchesRes = await callErpApi(erpBaseUrl, agentId, erpApiKey, 'GET', '/api/sepidar-agent/branches');
    const branches = branchesRes.branches || [];
    if (branches.length === 0) {
      throw new Error('هیچ شعبه فعالی در سرور ERP یافت نشد.');
    }

    console.log('\nفهرست شعب تعریف‌شده در ERP:');
    branches.forEach((b, idx) => {
      console.log(`  [${idx + 1}] ${b.name}  (ID: ${b.id} | Code: ${b.code})`);
    });

    const branchChoiceRaw = (await rl.question('\nشماره ردیف شعبه مربوط به این نصب صندوق را وارد کنید: ')).trim();
    const branchIdx = Number(branchChoiceRaw) - 1;
    if (!Number.isInteger(branchIdx) || branchIdx < 0 || branchIdx >= branches.length) {
      throw new Error('انتخاب شعبه نامعتبر است.');
    }
    const selectedBranch = branches[branchIdx];
    const confirmBranch = (await rl.question(`آیا اتصال قطعی این صندوق به شعبه «${selectedBranch.name}» (${selectedBranch.id}) را تایید می‌کنید؟ (yes/no): `)).trim().toLowerCase();
    if (confirmBranch !== 'yes' && confirmBranch !== 'y') {
      throw new Error('انتخاب شعبه تایید نشد. عملیات متوقف گردید.');
    }

    // 4) Optional Stock & Cash Mapping
    let mappedStocks = [];
    if (sqlResult.stocks.length > 0) {
      console.log('\nانبارهای یافت‌شده در صندوق (POS.Stock) [اختیاری]:');
      sqlResult.stocks.forEach((s, i) => console.log(`  [${i + 1}] ${s.title} (StockID=${s.stockId}, Code=${s.code})`));
      const stockAns = (await rl.question('شماره ردیف انبارها را با ویرگول جدا کنید (یا Enter برای همه): ')).trim();
      if (stockAns) {
        mappedStocks = stockAns
          .split(',')
          .map((x) => sqlResult.stocks[Number(x.trim()) - 1])
          .filter(Boolean);
      }
    }

    let mappedCashes = [];
    if (sqlResult.cashes.length > 0) {
      console.log('\nصندوق‌های یافت‌شده در صندوق (POS.Cash) [اختیاری]:');
      sqlResult.cashes.forEach((c, i) => console.log(`  [${i + 1}] ${c.title} (CashID=${c.cashId})`));
      const cashAns = (await rl.question('شماره ردیف صندوق‌ها را با ویرگول جدا کنید (یا Enter برای همه): ')).trim();
      if (cashAns) {
        mappedCashes = cashAns
          .split(',')
          .map((x) => sqlResult.cashes[Number(x.trim()) - 1])
          .filter(Boolean);
      }
    }

    // 4b) Optional document sync start date (Jalali or Gregorian)
    const defaultStart = existing.sync?.startDate || '';
    const startDateRaw = (
      await rl.question(
        `\nتاریخ شروع انتقال اسناد از صندوق (شمسی مثل 1405/01/01 یا میلادی 2026-03-21؛ خالی = بدون محدودیت) [${defaultStart}]: `
      )
    ).trim();
    const syncStartDate = parseStartDateInput(startDateRaw || defaultStart);

    // 5) Confirm branch binding on ERP server
    console.log('\nدر حال ثبت و قفل کردن شعبه انتخاب‌شده در سرور ERP...');
    await callErpApi(erpBaseUrl, agentId, erpApiKey, 'POST', '/api/sepidar-agent/register-branch', {
      branchId: selectedBranch.id,
      sourceDbName: sqlResult.currentDb || sqlDatabase,
      syncStartDate,
      mappedStocks,
      mappedCashes,
      hostname: os.hostname(),
      agentVersion: AGENT_VERSION,
    });

    // 6) Save DPAPI encrypted secrets & clean non-secret config.json
    const dpapiScope = 'LocalMachine';
    saveEncryptedSecrets(__dirname, { sqlPassword, erpApiKey }, dpapiScope);

    const finalConfig = {
      agentVersion: AGENT_VERSION,
      sqlServer: tempCfg.sqlServer,
      erp: {
        baseUrl: erpBaseUrl,
        agentId,
        branchId: selectedBranch.id,
        branchName: selectedBranch.name,
        branchConfirmed: true,
        allowInsecureLocalDev: allowLocalHttp,
      },
      mappedStocks,
      mappedCashes,
      sync: {
        defaultIntervalSec: 120,
        startDate: syncStartDate,
        batchSize: 200,
        maxRetries: 4,
      },
      configuredAt: new Date().toISOString(),
    };
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(finalConfig, null, 2), 'utf8');

    console.log('\n✅ راه‌اندازی با موفقیت تکمیل شد!');
    console.log(`   - شعبه تاییدشده: ${selectedBranch.name} (${selectedBranch.id})`);
    console.log('   - رمز عبور SQL و کلید API با Windows DPAPI در secrets.dpapi.json رمزنگاری شدند.');
    console.log('   - اکنون می‌توانید فایل install-service.bat را با دسترسی Administrator اجرا کنید.');
  } finally {
    rl.close();
  }
}

const isTestOnly = process.argv.includes('--test-only');
(isTestOnly ? runTestOnly() : runWizard()).catch((err) => {
  console.error(`\n❌ خطا: ${err?.message || err}`);
  process.exit(1);
});
