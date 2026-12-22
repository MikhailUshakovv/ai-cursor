@echo off
chcp 65001 >nul
setlocal EnableExtensions

echo ===============================================
echo   AI Елка-курсор — единый установщик / апдейтер
echo ===============================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [!] Node.js не найден. Нужен Node.js 22+.
  where winget >nul 2>&1
  if not errorlevel 1 (
    echo Устанавливаю Node.js LTS через winget...
    winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-source-agreements --accept-package-agreements
    echo.
    echo Перезапусти install.bat после завершения установки Node.js!
  ) else (
    echo Скачай и установи Node.js LTS: https://nodejs.org/
  )
  pause
  exit /b 1
)

rem Если install.bat лежит внутри папки проекта — обновляем и настраиваем её же
if exist "%~dp0install.mjs" if exist "%~dp0manifest.json" goto :local_mode

rem Автономный запуск (скачан только один файл install.bat из GitHub Releases)
set "TARGET_DIR=%LOCALAPPDATA%\Programs\ai-cursor"
echo Папка установки: %TARGET_DIR%
echo.

if exist "%TARGET_DIR%\.git" (
  where git >nul 2>&1
  if not errorlevel 1 (
    echo [1/2] Обновляю через git pull...
    git -C "%TARGET_DIR%" pull --ff-only
    if not errorlevel 1 goto :run_setup
  )
)

if not exist "%TARGET_DIR%" (
  where git >nul 2>&1
  if not errorlevel 1 (
    echo [1/2] Клонирую репозиторий с GitHub...
    git clone "https://github.com/MikhailUshakovv/ai-cursor.git" "%TARGET_DIR%"
    if not errorlevel 1 goto :run_setup
  )
)

echo [1/2] Скачиваю архив с GitHub (без Git)...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "$tmp = Join-Path $env:TEMP ('ai-cursor-' + [guid]::NewGuid().ToString('N'));" ^
  "$zip = Join-Path $tmp 'repo.zip';" ^
  "$ext = Join-Path $tmp 'ext';" ^
  "New-Item -ItemType Directory -Force -Path $ext | Out-Null;" ^
  "Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/MikhailUshakovv/ai-cursor/archive/refs/heads/main.zip' -OutFile $zip;" ^
  "Expand-Archive -Path $zip -DestinationPath $ext -Force;" ^
  "$src = (Get-ChildItem -Path $ext -Directory | Select-Object -First 1).FullName;" ^
  "New-Item -ItemType Directory -Force -Path '%TARGET_DIR%' | Out-Null;" ^
  "& robocopy $src '%TARGET_DIR%' /E /XD .git dist node_modules /NFL /NDL /NJH /NJS /NC /NS | Out-Null;" ^
  "$rc = $LASTEXITCODE;" ^
  "Remove-Item -Path $tmp -Recurse -Force;" ^
  "if ($rc -ge 8) { throw ('robocopy failed with exit code ' + $rc) }"
if errorlevel 1 (
  echo [!] Не удалось скачать или распаковать проект с GitHub. Проверь интернет.
  pause
  exit /b 1
)

:run_setup
echo [2/2] Настраиваю MCP-сервер и скиллы Antigravity...
node "%TARGET_DIR%\install.mjs"
if errorlevel 1 (
  echo.
  echo [!] Ошибка настройки.
  pause
  exit /b 1
)
goto :done

:local_mode
set "TARGET_DIR=%~dp0"
if "%TARGET_DIR:~-1%"=="\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"
echo Папка проекта: %TARGET_DIR%
echo.
node "%TARGET_DIR%\install.mjs" --update
if errorlevel 1 (
  echo.
  echo [!] Ошибка установки/обновления.
  pause
  exit /b 1
)

:done
echo|set /p="%TARGET_DIR%"| clip >nul 2>&1
echo.
echo [Скопировано в буфер обмена]: %TARGET_DIR%
echo (Можно просто нажать Ctrl+V при выборе папки расширения!)
echo.
pause
