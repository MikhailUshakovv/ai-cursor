# AI Ёлка-курсор — CCS MCP Server

Локальный zero-dependency MCP-сервер (Node.js 22+) для управления браузером напрямую через **Chrome Content Scripts (`ccs-agent.js`)** и **MV3 Service Worker (`background.js`)**.

Без `chrome-devtools-mcp`, без `--remote-debugging-port` и без сторонних пакетов.

## Подключение

Проще всего запустить из корня проекта:
```bash
node install.mjs
```

Или добавить вручную в `~/.gemini/config/mcp_config.json` (на Windows: `%USERPROFILE%\.gemini\config\mcp_config.json`):

```json
"ai-tree-cursor": {
  "command": "node",
  "args": [
    "<АБСОЛЮТНЫЙ_ПУТЬ_К_ПРОЕКТУ>/mcp-server/ccs-mcp.mjs",
    "--port",
    "9333"
  ],
  "disabled": false
}
```

Если пакет опубликован в npm (для автообновления сервера через `npx`):
```json
"ai-tree-cursor": {
  "command": "npx",
  "args": [
    "-y",
    "ai-tree-cursor@latest",
    "--port",
    "9333"
  ],
  "disabled": false
}
```
*(На Windows вместо `"npx"` используйте `"npx.cmd"`.)*

## Флаги
- `--port 9333` — порт локального WebSocket (`127.0.0.1`). Если порт занят вторым окном Antigravity, укажите другой порт и впишите его в попапе расширения.
- `--delay 110` — пауза (мс) перед кликом/наведением, чтобы ёлочка успела подлететь.
- `--orbit 220` — длительность орбиты (мс) перед `ccs_fill` (внутри `ccs_batch` орбита по умолчанию `0`).
- `--debug` — писать диагностический лог в `stderr`.

## Инструменты (13 шт.)
- `ccs_tabs` — список вкладок.
- `ccs_navigate` — переход / новая вкладка.
- `ccs_snapshot` — компактный DOM-слепок с `ref` (`e1`, `e2`…), радио/чекбокс-карточками (`option`), точками-коннекторами (`dot`), слотами (`slot`), видимыми `<img>`/`<canvas>`/`<svg>` и обрезанным текстом.
- `ccs_click` — клик по `ref` или `(x, y)` (включая `<svg>` и `doubleClick`, с защитой от клика по `disabled`-кнопкам).
- `ccs_fill` — ввод текста (совместимо с React `_valueTracker`, Vue и `contenteditable`).
- `ccs_select` — выбор пункта в `<select>` по `value` или `label`.
- `ccs_hover` — наведение.
- `ccs_drag` — одиночное или батч-соединение (`pairs: [...]`) с авто-пересчётом `ref` и золотой нитью.
- `ccs_batch` — выполнение цепочки шагов (`fill`, `click`, `select`, `drag`, `wait` и др.) за **один вызов MCP** + опциональный `snapshotAfter: true`.
- `ccs_scroll` — прокрутка страницы, внутреннего скролл-контейнера или к элементу `ref`.
- `ccs_press_key` — нажатие клавиш.
- `ccs_wait_for` — ожидание текста или CSS-селектора с сонаром `search` → `searchFound`.
- `ccs_screenshot` — скриншот видимой области (`jpeg` q70 по умолчанию), поддерживает авто-кроп картинки/схемы (`cropMedia: true`, `ref`, `selector`) через `OffscreenCanvas`.
