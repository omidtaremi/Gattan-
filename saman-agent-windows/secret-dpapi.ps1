<#
.SYNOPSIS
  Secure Windows DPAPI Secret Storage for Gatan Saman Accounting Agent.
.DESCRIPTION
  Encrypts and decrypts the Saman ERP API Key using Windows Data Protection API (DPAPI).
  The plaintext key is NEVER written to config.json or log files.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('set', 'get', 'clear')]
  [string]$Action,

  [string]$SecretPath = "$env:ProgramData\GatanSamanAgent\api-key.dpapi",

  [ValidateSet('LocalMachine', 'CurrentUser')]
  [string]$Scope = 'LocalMachine'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Security

$dpapiScope = if ($Scope -eq 'CurrentUser') {
  [System.Security.Cryptography.DataProtectionScope]::CurrentUser
} else {
  [System.Security.Cryptography.DataProtectionScope]::LocalMachine
}

if ($Action -eq 'set') {
  $dir = Split-Path -Parent $SecretPath
  if (-not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
  }
  Write-Host 'کلید API اختصاصی عامل Saman را وارد کرده و Enter بزنید (کلید روی صفحه نمایش داده نمی‌شود):' -ForegroundColor Cyan
  $secure = Read-Host -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $plain = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim()
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
  if (-not $plain) {
    throw 'کلید API خالی است.'
  }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($plain)
  $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, $dpapiScope)
  [System.IO.File]::WriteAllText($SecretPath, [Convert]::ToBase64String($encrypted), [System.Text.Encoding]::ASCII)
  Write-Host "کلید API با موفقیت با DPAPI ($Scope) در مسیر $SecretPath رمزنگاری و ذخیره شد." -ForegroundColor Green
  exit 0
}

if ($Action -eq 'get') {
  if (-not (Test-Path -LiteralPath $SecretPath -PathType Leaf)) {
    exit 1
  }
  $b64 = [System.IO.File]::ReadAllText($SecretPath, [System.Text.Encoding]::ASCII).Trim()
  if (-not $b64) { exit 1 }
  $encBytes = [Convert]::FromBase64String($b64)
  $plainBytes = [System.Security.Cryptography.ProtectedData]::Unprotect($encBytes, $null, $dpapiScope)
  [Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($plainBytes))
  exit 0
}

if ($Action -eq 'clear') {
  if (Test-Path -LiteralPath $SecretPath) {
    Remove-Item -LiteralPath $SecretPath -Force
  }
  Write-Host 'کلید DPAPI حذف شد.' -ForegroundColor Yellow
  exit 0
}
