@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "TASK_NAME=GatanSamanAccountingAgent"
set "AGENT_DIR=%~dp0"
if "%AGENT_DIR:~-1%"=="\" set "AGENT_DIR=%AGENT_DIR:~0,-1%"

echo ==================================================================
echo   Installing Gatan Saman Accounting (.sda) Agent (Auto-Start)
echo ==================================================================

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js 18+ not found in PATH.
  pause
  exit /b 1
)

echo [1/3] Checking Access Database Engine (Jet/ACE) driver...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$e = New-Object System.Data.OleDb.OleDbEnumerator; $t = $e.GetElements() | Where-Object { $_.SOURCES_NAME -match 'ACE\.OLEDB|Jet\.OLEDB' } | Select-Object -ExpandProperty SOURCES_NAME -Unique; if ($t) { Write-Host ('Detected drivers (' + $(if([Environment]::Is64BitProcess){'64-bit'}else{'32-bit'}) + '): ' + ($t -join ', ')) -ForegroundColor Green } else { Write-Host 'Warning: No Access Database Engine OLEDB driver detected for current bitness.' -ForegroundColor Yellow }"

echo [2/3] Checking config.json and DPAPI secrets...
if not exist "%AGENT_DIR%\config.json" (
  echo [ERROR] config.json not found. Run setup-wizard.bat first!
  pause
  exit /b 1
)
if not exist "%AGENT_DIR%\secrets.dpapi.json" (
  if not exist "%ProgramData%\GatanSamanAgent\api-key.dpapi" (
    echo [ERROR] DPAPI secret file not found. Run setup-wizard.bat or set-api-key.bat first!
    pause
    exit /b 1
  )
)

echo [3/3] Creating hidden auto-restart service task (%TASK_NAME%)...
(
  echo @echo off
  echo cd /d "%AGENT_DIR%"
  echo :loop
  echo node "%AGENT_DIR%\agent.mjs" daemon
  echo if %%errorlevel%% equ 42 ^(
  echo   timeout /t 2 /nobreak ^>nul
  echo ^) else ^(
  echo   timeout /t 15 /nobreak ^>nul
  echo ^)
  echo goto loop
) > "%AGENT_DIR%\run-loop.bat"

(
  echo Set WshShell = CreateObject("WScript.Shell"^)
  echo WshShell.Run chr(34^) ^& "%AGENT_DIR%\run-loop.bat" ^& chr(34^), 0, False
) > "%AGENT_DIR%\run-hidden.vbs"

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
echo [OK] Gatan Saman Accounting Agent installed and started!
echo      Logs folder: "%AGENT_DIR%\logs"
pause
