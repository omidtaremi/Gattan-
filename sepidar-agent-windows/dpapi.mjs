/**
 * Windows DPAPI Secret Storage Helper
 * Encrypts/decrypts sensitive credentials (SQL password, ERP Agent API Key)
 * using Windows Data Protection API via PowerShell over stdin (never CLI args).
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SECRETS_FILE = 'secrets.dpapi.json';

function runPowerShellWithStdin(script, stdinText) {
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    {
      input: stdinText,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    }
  );
  if (result.error) {
    throw new Error(`خطا در اجرای Windows DPAPI PowerShell: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`خطا در رمزنگاری/رمزگشایی DPAPI: ${(result.stderr || '').trim()}`);
  }
  return String(result.stdout || '').trim();
}

export function protectSecretDpapi(plainText, scope = 'LocalMachine') {
  if (!plainText) return '';
  if (process.platform !== 'win32') {
    throw new Error('ذخیره‌سازی امن DPAPI فقط روی سیستم‌عامل ویندوز پشتیبانی می‌شود.');
  }
  const dpapiScope = scope === 'CurrentUser' ? 'CurrentUser' : 'LocalMachine';
  const script = [
    'Add-Type -AssemblyName System.Security;',
    '$raw = [Console]::In.ReadToEnd();',
    '$bytes = [System.Text.Encoding]::UTF8.GetBytes($raw);',
    `$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::${dpapiScope});`,
    '[Console]::Out.Write([Convert]::ToBase64String($enc));',
  ].join(' ');
  return runPowerShellWithStdin(script, String(plainText));
}

export function unprotectSecretDpapi(base64Cipher, scope = 'LocalMachine') {
  if (!base64Cipher) return '';
  if (process.platform !== 'win32') {
    throw new Error('رمزگشایی DPAPI فقط روی سیستم‌عامل ویندوز پشتیبانی می‌شود.');
  }
  const dpapiScope = scope === 'CurrentUser' ? 'CurrentUser' : 'LocalMachine';
  const script = [
    'Add-Type -AssemblyName System.Security;',
    '$b64 = [Console]::In.ReadToEnd().Trim();',
    '$bytes = [Convert]::FromBase64String($b64);',
    `$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::${dpapiScope});`,
    '[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($dec));',
  ].join(' ');
  return runPowerShellWithStdin(script, String(base64Cipher));
}

export function saveEncryptedSecrets(baseDir, secrets, scope = 'LocalMachine') {
  const filePath = path.join(baseDir, SECRETS_FILE);
  const payload = {
    version: 1,
    protection: 'Windows-DPAPI',
    scope,
    updatedAt: new Date().toISOString(),
    sqlPasswordProtected: secrets.sqlPassword ? protectSecretDpapi(secrets.sqlPassword, scope) : '',
    erpApiKeyProtected: secrets.erpApiKey ? protectSecretDpapi(secrets.erpApiKey, scope) : '',
  };
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  return filePath;
}

export function loadEncryptedSecrets(baseDir) {
  const filePath = path.join(baseDir, SECRETS_FILE);
  if (!fs.existsSync(filePath)) {
    throw new Error(`فایل کلیدهای رمزنگاری‌شده (${SECRETS_FILE}) یافت نشد. لطفاً ابتدا setup-wizard.bat را اجرا کنید.`);
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const scope = parsed.scope || 'LocalMachine';
  return {
    sqlPassword: parsed.sqlPasswordProtected ? unprotectSecretDpapi(parsed.sqlPasswordProtected, scope) : '',
    erpApiKey: parsed.erpApiKeyProtected ? unprotectSecretDpapi(parsed.erpApiKeyProtected, scope) : '',
  };
}
