@echo off
chcp 65001 >nul
echo ============================================================
echo   نصب و راه‌اندازی خودکار سرویس عامل ویندوزی Saman
echo ============================================================

net session >nul 2>&1
if %errorlevel% neq 0 (
  echo [خطا] لطفاً این فایل را با کلیک راست و گزینه Run as Administrator اجرا کنید.
  pause
  exit /b 1
)

where node >nul 2>&1
if %errorlevel% neq 0 (
  echo [خطا] Node.js نسخه 18 یا بالاتر روی این سیستم نصب نیست.
  pause
  exit /b 1
)

if not exist "%~dp0config.json" (
  echo [خطا] فایل config.json در کنار فایل‌ها یافت نشد. ابتدا config.example.json را کپی و ویرایش کنید.
  pause
  exit /b 1
)

echo [1/3] بررسی درایور Access Database Engine (Jet/ACE) و سازگاری 32/64 بیت...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$e = New-Object System.Data.OleDb.OleDbEnumerator; $t = $e.GetElements() | Where-Object { $_.SOURCES_NAME -match 'ACE\.OLEDB|Jet\.OLEDB' } | Select-Object -ExpandProperty SOURCES_NAME -Unique; if ($t) { Write-Host ('درایورهای شناسایی‌شده (' + $(if([Environment]::Is64BitProcess){'64-bit'}else{'32-bit'}) + '): ' + ($t -join ', ')) -ForegroundColor Green } else { Write-Host 'هشدار: درایور Access Database Engine در معماری فعلی شناسایی نشد. اگر درایور 32-bit دارید مسیر powershellExe را روی SysWOW64 تنظیم کنید یا Microsoft Access Database Engine 2016 متناسب نصب نمایید.' -ForegroundColor Yellow }"

echo [2/3] بررسی وجود کلید رمزنگاری‌شده DPAPI...
if not exist "%ProgramData%\GatanSamanAgent\api-key.dpapi" (
  echo کلید API هنوز ذخیره نشده است؛ در حال اجرای set-api-key...
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0secret-dpapi.ps1" -Action set -Scope LocalMachine
  if errorlevel 1 (
    echo [خطا] ذخیره کلید API در DPAPI ناموفق بود. نصب متوقف شد.
    pause
    exit /b 1
  )
)
if not exist "%ProgramData%\GatanSamanAgent\api-key.dpapi" (
  echo [خطا] فایل کلید رمزنگاری‌شده DPAPI ایجاد نشد. لطفاً ابتدا set-api-key.bat را با دسترسی Administrator اجرا کنید.
  pause
  exit /b 1
)

echo [3/3] ثبت سرویس خودکار پس از راه‌اندازی ویندوز (GatanSamanAccountingAgent)...
for /f "delims=" %%i in ('where node') do set NODE_EXE=%%i

if exist "%~dp0nssm.exe" (
  "%~dp0nssm.exe" install GatanSamanAccountingAgent "%NODE_EXE%" "\"%~dp0agent.mjs\" daemon"
  "%~dp0nssm.exe" set GatanSamanAccountingAgent AppDirectory "%~dp0"
  "%~dp0nssm.exe" set GatanSamanAccountingAgent Start SERVICE_AUTO_START
  "%~dp0nssm.exe" start GatanSamanAccountingAgent
  echo سرویس ویندوزی GatanSamanAccountingAgent از طریق NSSM نصب و اجرا شد.
) else (
  schtasks /Create /TN "GatanSamanAccountingAgent" /SC ONSTART /RU "SYSTEM" /RL HIGHEST /F /TR "\"%NODE_EXE%\" \"%~dp0agent.mjs\" daemon"
  schtasks /Run /TN "GatanSamanAccountingAgent"
  echo سرویس خودکار GatanSamanAccountingAgent ثبت شد و با هر بار روشن شدن ویندوز به صورت خودکار اجرا می‌شود.
)

echo.
echo نصب با موفقیت انجام شد. برای بررسی وضعیت به بخش «مدیریت اطلاعات Saman» در ERP مراجعه کنید.
pause
