@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [AI Елка-курсор] Обновление из GitHub...
git pull --ff-only
if errorlevel 1 (
  echo [!] Не удалось выполнить git pull. Проверь подключение и отсутствие локальных конфликтов.
  pause
  exit /b 1
)
node setup.mjs --quiet
echo.
echo Готово! Теперь нажми кнопку "Обновить" на карточке "AI Елка-курсор" в opera://extensions (или chrome://extensions).
pause
