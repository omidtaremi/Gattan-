/**
 * Windows DPAPI Secret Storage Helper for Gatan Saman Accounting Agent
 * Encrypts/decrypts the Saman ERP API Key using Windows Data Protection API
 * via PowerShell over stdin (never CLI args, never plaintext in config.json).
 * Stored locally per agent folder (`secrets.dpapi.json`) so multiple installations never collide.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const SECRETS_FILE = 'secrets.dpapi.json';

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

export function saveEncryptedSamanSecrets(baseDir, secrets, scope = 'LocalMachine') {
  const filePath = path.join(baseDir, SECRETS_FILE);
  const cleanKey = String(secrets.erpApiKey || '').trim();
  const payload = {
    version: 1,
    protection: 'Windows-DPAPI',
    scope,
    installationId: secrets.installationId ? String(secrets.installationId).trim() : undefined,
    keyPrefix: cleanKey ? cleanKey.slice(0, 12) : '',
    updatedAt: new Date().toISOString(),
    erpApiKeyProtected: cleanKey ? protectSecretDpapi(cleanKey, scope) : '',
  };
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
  return filePath;
}

export function loadEncryptedSamanSecrets(baseDir) {
  const filePath = path.join(baseDir, SECRETS_FILE);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  const scope = parsed.scope || 'LocalMachine';
  return {
    scope,
    installationId: parsed.installationId || null,
    keyPrefix: parsed.keyPrefix || '',
    erpApiKey: parsed.erpApiKeyProtected
      ? unprotectSecretDpapi(parsed.erpApiKeyProtected, scope).trim()
      : '',
  };
}
