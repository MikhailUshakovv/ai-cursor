# AI Ёлка-курсор + CCS MCP

Новогодний пиксель-арт курсор и прямой **Chrome Content Scripts (CCS)** мост для управления Chromium-браузером (Opera, Chrome, Edge, Brave, Яндекс) из Antigravity — без `chrome-devtools-mcp`, без `--remote-debugging-port` и без `npm`-зависимостей.

> 📦 **Скачать готовую версию:** **[GitHub Releases (последний релиз)](https://github.com/MikhailUshakovv/ai-cursor/releases/latest)**

<p align="center">
  <img src="docs/popup-preview.png" alt="Попап AI Ёлка-курсор — статус CCS: подключён" width="290" />
</p>

---

## Быстрая установка

### Способ 1 — Единый установщик для Windows (1 файл, без Git) ⭐
1. Перейди в **[Releases](https://github.com/MikhailUshakovv/ai-cursor/releases/latest)** и скачай **один файл `install.bat`** (или полную папку `ai-cursor-vX.Y.Z.zip`).
2. Запусти **`install.bat`** двойным кликом.  
   Он сам:
   - проверит Node.js 22+ (если нет — установит через `winget`);
   - скачает проект в стандартную папку программ пользователя `%LOCALAPPDATA%\Programs\ai-cursor` (`C:\Users\<Имя>\AppData\Local\Programs\ai-cursor`, как у VS Code / Antigravity / Python — без прав администратора и мусора в корне профиля);
   - пропишет MCP-сервер `ai-tree-cursor` в `~/.gemini/config/mcp_config.json` (с бэкапом `.bak`, не ломая другие MCP);
   - установит скиллы `token-efficiency` и `mesh-homework` в `~/.agents/skills/`;
   - скопирует путь к папке расширения в буфер обмена (`Ctrl+V`).
3. Подключи расширение в браузере (шаг ниже).

### Способ 2 — Через терминал (Windows / macOS / Linux)

Если ещё нет **Node.js 22+** и **Git**, установи их одной командой:
- **Windows (PowerShell / cmd):**
  ```powershell
  winget install --id OpenJS.NodeJS.LTS -e --source winget
  winget install --id Git.Git -e --source winget
  ```
- **macOS:**
  ```bash
  brew install node git
  ```
- **Linux (Ubuntu / Debian):**
  ```bash
  sudo apt update && sudo apt install -y git
  ```
  *(Node.js 22+ скачать с [nodejs.org](https://nodejs.org/) или через `nvm`.)*

Затем скачай и настрой проект:
```bash
git clone https://github.com/MikhailUshakovv/ai-cursor.git
cd ai-cursor
node install.mjs
```

> Дополнительные флаги `install.mjs`: `--no-skills` (не ставить скиллы), `--port 9333` (свой порт), `--npx` (если MCP-сервер опубликован в npm).

### Шаг в браузере (Opera / Chrome / Edge / Brave / Яндекс)
1. Открой `opera://extensions` (или `chrome://extensions`).
2. Включи **Режим разработчика**.
3. Нажми **Загрузить распакованное расширение** и выбери **корневую (главную) папку проекта `ai-cursor`** — ту, в которой прямо лежат `manifest.json`, `background.js`, `assets/`, `mcp-server/`, `scripts/`, `skills/` и т.д. (не заходи внутрь подпапок). *(После `install.bat` нужный путь уже в буфере — просто нажми `Ctrl+V`.)*
4. Перезапусти Antigravity (или обнови MCP-серверы).
5. Открой попап расширения — статус станет **CCS: подключён**.
6. *(Для МЭШ)* Разреши всплывающие окна на `school.mos.ru`, чтобы кнопка «Перейти» открывала тесты в новой вкладке.

---

## Обновление
- **Windows:** просто запусти **`install.bat`** ещё раз (работает и с Git, и без него) → нажми **Обновить** (↻) на карточке расширения в браузере.
- **macOS / Linux:** `node install.mjs --update` → нажми **Обновить** (↻) в браузере.
- **Уведомления в попапе:** расширение раз в 6 часов проверяет свежую версию в `manifest.json` на GitHub и показывает плашку, когда вышло обновление.

## Удаление (деинсталляция)
- **Windows:** запусти **`uninstall.bat`** из папки `%LOCALAPPDATA%\Programs\ai-cursor` — он безопасно удалит запись `ai-tree-cursor` из `mcp_config.json` (не трогая остальные MCP-серверы), удалит скиллы и по подтверждению сотрёт саму папку проекта.
- **macOS / Linux:** `node install.mjs --uninstall` (добавь `--keep-skills`, если хочешь оставить скиллы).
- Затем удали расширение «AI Ёлка-курсор» в `opera://extensions` / `chrome://extensions` и перезапусти Antigravity.

---

## Что умеет
- **Живой курсор-ёлочка (`living` idle):** плавно скользит по элементам страницы, реагирует на наведение, клик, ввод (`orbit` → посимвольный `type`), выбор (`select`), соединение (`drag` с золотой нитью), поиск (`search` → `searchFound`), скриншот (`capture`) и ошибки (`error`).
- **Виден только во время работы ИИ:** сам появляется на активной вкладке, когда агент подключается, и прячется после завершения работы (или при отключении MCP).
- **Экономия токенов:** компактный DOM-слепок (`ccs_snapshot`), пакетные действия (`ccs_batch` с `snapshotAfter`), батч-перетаскивание (`pairs`) и кроп картинок (`cropMedia: true`).
- **Готовые скиллы в комплекте:** `token-efficiency` и `mesh-homework` (алгоритм прохождения ЦДЗ в МЭШ).

## Сборка архива для Chrome Web Store
```bash
npm run pack:extension
```
Создаст чистый `.zip` в `dist/` (только файлы расширения, без MCP-сервера и скриптов).

## Подробнее об MCP-сервере
См. [mcp-server/README.md](mcp-server/README.md).
