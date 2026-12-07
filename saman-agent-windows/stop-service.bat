@echo off
chcp 65001 >nul
set "TASK_NAME=GatanSamanAccountingAgent"
echo Stopping %TASK_NAME%...
schtasks /End /TN "%TASK_NAME%" >nul 2>nul
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*saman-agent-windows*agent.mjs*' -or $_.CommandLine -like '*saman-agent-windows*run-loop.bat*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo [OK] Gatan Saman Accounting Agent stopped.
pause
