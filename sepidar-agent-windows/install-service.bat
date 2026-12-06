@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "TASK_NAME=GatanSepidarPosAgent"
set "AGENT_DIR=%~dp0"
if "%AGENT_DIR:~-1%"=="\" set "AGENT_DIR=%AGENT_DIR:~0,-1%"

echo ==================================================================
echo   Installing Gatan Sepidar POS Sync Agent (Auto-Start on Reboot)
echo ==================================================================

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js 20+ not found in PATH.
  pause
  exit /b 1
)

if not exist "%AGENT_DIR%\config.json" (
  echo [ERROR] config.json not found. Run setup-wizard.bat first!
  pause
  exit /b 1
)
if not exist "%AGENT_DIR%\secrets.dpapi.json" (
  echo [ERROR] secrets.dpapi.json not found. Run setup-wizard.bat first!
  pause
  exit /b 1
)

if not exist "%AGENT_DIR%\node_modules" (
  echo Installing npm dependencies...
  call npm install --omit=dev
  if %errorlevel% neq 0 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

REM Create hidden launcher runner script (auto-restarts agent; fast 2s restart after self-update exit code 42)
(
  echo @echo off
  echo cd /d "%AGENT_DIR%"
  echo :loop
  echo node "%AGENT_DIR%\agent.mjs"
  echo if %%errorlevel%% equ 42 ^(
  echo   timeout /t 2 /nobreak ^>nul
  echo ^) else ^(
  echo   timeout /t 15 /nobreak ^>nul
  echo ^)
  echo goto loop
) > "%AGENT_DIR%\run-loop.bat"

REM Create hidden VBS wrapper so no console window pops up on POS terminal
(
  echo Set WshShell = CreateObject("WScript.Shell"^)
  echo WshShell.Run chr(34^) ^& "%AGENT_DIR%\run-loop.bat" ^& chr(34^), 0, False
) > "%AGENT_DIR%\run-hidden.vbs"

REM Register Windows Scheduled Task to start automatically at system startup (SYSTEM)
schtasks /Delete /TN "%TASK_NAME%" /F >nul 2>nul
schtasks /Create /TN "%TASK_NAME%" /TR "wscript.exe \"%AGENT_DIR%\run-hidden.vbs\"" /SC ONSTART /RU SYSTEM /RL HIGHEST /F >nul 2>nul
if %errorlevel% neq 0 (
  echo [INFO] SYSTEM startup task requires Administrator rights. Falling back to current user logon task...
  schtasks /Create /TN "%TASK_NAME%" /TR "wscript.exe \"%AGENT_DIR%\run-hidden.vbs\"" /SC ONLOGON /RL HIGHEST /F
  if %errorlevel% neq 0 (
    echo [ERROR] Failed to register Windows Scheduled Task. Please right-click and "Run as administrator".
    pause
    exit /b 1
  )
)

echo Starting %TASK_NAME% now...
schtasks /Run /TN "%TASK_NAME%"
echo.
echo [OK] Gatan Sepidar POS Agent installed and started!
echo      Logs folder: "%AGENT_DIR%\logs"
pause
