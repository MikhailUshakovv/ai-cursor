@echo off
chcp 65001 >nul
cd /d "%~dp0"
node update.mjs
if errorlevel 1 (
  echo.
  echo [!] Ошибка обновления. Проверь, что установлен Node.js 22+ и есть доступ к GitHub.
  pause
  exit /b 1
)
echo.
pause
