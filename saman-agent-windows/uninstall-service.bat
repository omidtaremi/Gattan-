@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "TASK_NAME=GatanSamanAccountingAgent"
echo Stopping and uninstalling %TASK_NAME%...
call "%~dp0stop-service.bat" <nul
schtasks /Delete /TN "%TASK_NAME%" /F >nul 2>nul
if exist "%~dp0run-loop.bat" del /f /q "%~dp0run-loop.bat"
if exist "%~dp0run-hidden.vbs" del /f /q "%~dp0run-hidden.vbs"
if exist "%~dp0agent.lock" del /f /q "%~dp0agent.lock"
echo [OK] Saman Windows Service uninstalled. (config.json, secrets.dpapi.json and logs were preserved.)
pause
