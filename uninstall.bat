@echo off
chcp 65001 >nul
setlocal EnableExtensions

echo ===============================================
echo   AI Елка-курсор — деинсталлятор
echo ===============================================
echo.

set "DEFAULT_DIR=%LOCALAPPDATA%\Programs\ai-cursor"
set "TARGET_DIR=%DEFAULT_DIR%"
if exist "%~dp0install.mjs" if exist "%~dp0manifest.json" set "TARGET_DIR=%~dp0"
if "%TARGET_DIR:~-1%"=="\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"

echo Будут выполнены следующие действия:
echo   1. Удаление MCP-сервера "ai-tree-cursor" из %USERPROFILE%\.gemini\config\mcp_config.json
echo      (остальные MCP-серверы не трогаются, создаётся резервная копия .bak)
echo   2. Удаление скиллов mesh-homework и token-efficiency из %USERPROFILE%\.agents\skills
echo   3. При желании — удаление папки проекта: %TARGET_DIR%
echo.

set /p "CONFIRM=Продолжить удаление? (y/N): "
if /i not "%CONFIRM%"=="y" if /i not "%CONFIRM%"=="yes" if /i not "%CONFIRM%"=="д" if /i not "%CONFIRM%"=="да" (
  echo Отменено.
  pause
  exit /b 0
)

echo.
where node >nul 2>&1
if not errorlevel 1 if exist "%TARGET_DIR%\install.mjs" (
  node "%TARGET_DIR%\install.mjs" --uninstall
) else (
  echo [!] Node.js или install.mjs не найден — очищаю конфиг и скиллы через PowerShell...
  powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$cfgPath = Join-Path $env:USERPROFILE '.gemini\config\mcp_config.json';" ^
    "if (Test-Path $cfgPath) {" ^
    "  Copy-Item $cfgPath ($cfgPath + '.bak') -Force;" ^
    "  $j = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json;" ^
    "  if ($j.mcpServers -and $j.mcpServers.PSObject.Properties['ai-tree-cursor']) {" ^
    "    $j.mcpServers.PSObject.Properties.Remove('ai-tree-cursor');" ^
    "    $j | ConvertTo-Json -Depth 10 | Set-Content $cfgPath -Encoding UTF8;" ^
    "    Write-Host '[uninstall] Запись ai-tree-cursor удалена из mcp_config.json';" ^
    "  }" ^
    "}" ^
    "foreach ($s in @('mesh-homework','token-efficiency')) {" ^
    "  $p = Join-Path $env:USERPROFILE ('.agents\skills\' + $s);" ^
    "  if (Test-Path $p) { Remove-Item $p -Recurse -Force; Write-Host ('[uninstall] Удалён скилл ' + $s) }" ^
    "}"
)

echo.
if exist "%TARGET_DIR%" (
  set /p "DEL_DIR=Удалить папку %TARGET_DIR% с диска? (y/N): "
)

if /i "%DEL_DIR%"=="y" goto :delete_folder
if /i "%DEL_DIR%"=="yes" goto :delete_folder
if /i "%DEL_DIR%"=="д" goto :delete_folder
if /i "%DEL_DIR%"=="да" goto :delete_folder

echo.
echo Готово! Папка %TARGET_DIR% оставлена на диске.
echo Не забудь удалить "AI Елка-курсор" в opera://extensions (или chrome://extensions) и перезапустить Antigravity.
pause
exit /b 0

:delete_folder
echo.
echo После нажатия любой клавиши папка %TARGET_DIR% будет удалена.
echo Не забудь также удалить "AI Елка-курсор" в opera://extensions (или chrome://extensions) и перезапустить Antigravity.
pause
cd /d "%TEMP%"
start "" /b cmd /c "ping 127.0.0.1 -n 2 >nul & rmdir /s /q "%TARGET_DIR%""
exit /b 0
