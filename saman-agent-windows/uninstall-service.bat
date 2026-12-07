@echo off
chcp 65001 >nul
echo ============================================================
echo   حذف سرویس خودکار عامل ویندوزی Saman
echo ============================================================

net session >nul 2>&1
if %errorlevel% neq 0 (
  echo [خطا] لطفاً با دسترسی Administrator اجرا کنید.
  pause
  exit /b 1
)

if exist "%~dp0nssm.exe" (
  "%~dp0nssm.exe" stop GatanSamanAccountingAgent >nul 2>&1
  "%~dp0nssm.exe" remove GatanSamanAccountingAgent confirm >nul 2>&1
)

schtasks /End /TN "GatanSamanAccountingAgent" >nul 2>&1
schtasks /Delete /TN "GatanSamanAccountingAgent" /F >nul 2>&1

echo سرویس عامل ویندوزی Saman حذف شد. (فایل .sda و داده‌های ERP دست‌نخورده باقی ماندند.)
pause
