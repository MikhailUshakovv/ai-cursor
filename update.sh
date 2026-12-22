#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "[AI Ёлка-курсор] Обновление из GitHub..."
git pull --ff-only
node setup.mjs --quiet
echo ""
echo "Готово! Нажми кнопку «Обновить» на карточке «AI Ёлка-курсор» в chrome://extensions (или opera://extensions)."
