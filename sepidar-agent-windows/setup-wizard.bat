@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==================================================================
echo   Gatan ERP - Sepidar POS Agent Setup Wizard (PC-5\SEPIDAR - Sepidar01)
echo ==================================================================
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js 20+ not found. Please install Node.js LTS first.
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo Installing dependencies...
  call npm install --omit=dev
  if %errorlevel% neq 0 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)
node setup.mjs
pause
