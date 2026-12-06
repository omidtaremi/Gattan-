@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==================================================================
echo   Gatan Sepidar POS Agent - Manual Secure Update Check
echo ==================================================================
echo.
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js 20+ not found in PATH.
  pause
  exit /b 1
)
node "%~dp0agent.mjs" --self-update
set "EXIT_CODE=%errorlevel%"
if %EXIT_CODE% equ 42 (
  echo.
  echo [OK] Update downloaded, verified with SHA-256, and applied!
  echo      If the background task is running, it will load the new version automatically.
  schtasks /Query /TN "GatanSepidarPosAgent" >nul 2>nul
  if %errorlevel% equ 0 (
    echo Restarting scheduled task GatanSepidarPosAgent...
    schtasks /End /TN "GatanSepidarPosAgent" >nul 2>nul
    timeout /t 2 /nobreak >nul
    schtasks /Run /TN "GatanSepidarPosAgent" >nul 2>nul
  )
) else if %EXIT_CODE% equ 0 (
  echo.
  echo [OK] Agent is already up to date with the ERP server.
) else (
  echo.
  echo [ERROR] Update check failed (exit code %EXIT_CODE%). See logs folder for details.
)
echo.
pause
