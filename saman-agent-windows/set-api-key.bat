@echo off
chcp 65001 >nul
echo ============================================================
echo   ثبت امن کلید API عامل ویندوزی Saman (با DPAPI ویندوز)
echo ============================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0secret-dpapi.ps1" -Action set -Scope LocalMachine
pause
