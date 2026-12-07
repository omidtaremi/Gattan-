@echo off
chcp 65001 >nul
set "TASK_NAME=GatanSamanAccountingAgent"
echo Starting %TASK_NAME%...
schtasks /Run /TN "%TASK_NAME%"
if %errorlevel% neq 0 (
  echo [ERROR] Could not start task %TASK_NAME%. Ensure install-service.bat was executed as Administrator.
) else (
  echo [OK] Saman Windows Agent service started.
)
pause
