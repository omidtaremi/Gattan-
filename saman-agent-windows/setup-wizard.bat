@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==================================================================
echo   Gatan ERP - Saman Accounting (.sda) Windows Agent Setup Wizard
echo ==================================================================
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js 18+ not found in PATH. Please install Node.js LTS first.
  pause
  exit /b 1
)
node "%~dp0setup.mjs"
echo.
pause
